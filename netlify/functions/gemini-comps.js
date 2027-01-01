// gemini-comps.js — Gemini second reader for Command Center comps.
// Troy order Dec 11, 2026 ~9:29 PM ET: "Build Gemini with the tighter
// handoff so it can actually [pull live data]... test it and watch it
// give you ARV and stuff very, very close." Troy gets better comps in
// standalone Gemini because it pulls live data; he locked up his
// August 2026 Indianapolis closing running comps in Gemini.
//
// How this works (proven Dec 11 night):
//   1. TRY google_search grounding first (live web sales, sources
//      returned) when GEMINI_API_KEY is present. The current API key is
//      FREE tier — grounding answered HTTP 429 RESOURCE_EXHAUSTED on
//      flash/flash-lite, and Troy's Gemini Pro APP subscription does
//      not unlock Pro/grounding on the API key (pro limit 0). So:
//   2. FALL BACK cleanly to fed-sales mode: the live sales the comps
//      engine already pulled (Realie/county) are handed to Gemini
//      flash with the tight prompt below. That handoff tested on
//      825 18th Pl SW gave ARV $65,000 (range $60-72K) vs Command
//      Center $61,807 — ~5% close.
// The mode that ran is ALWAYS labeled in the response. Never blank
// when sales exist, never an invented sale: every best-3 address
// Gemini names is checked against the fed list (fed mode) and dropped
// if it is not in it.
//
// Troy's tier MAO/LAO stays the system of record. This read is shown
// ALONGSIDE the stamped numbers; it never overwrites them. MAO/LAO
// here are computed server-side from Gemini's ARV with Troy's exact
// formula — MAO = (ARV - repairs) x tier, LAO = 70% of MAO, tier
// table identical to index.html compTier / conversations.html
// panelCompsTier — never trusted from the model's own arithmetic.
//
// Read-only: no sends, no stamps, no payments. Key only in Netlify
// env GEMINI_API_KEY, never browser code, never hardcoded.
//
// MLS LISTING READ (Troy, Dec 11, 2026, 11:39 PM ET — approved):
// RentCast is OFF completely (100% allowance used, overage next).
// First fold-in rode the comps race and live verification proved the
// flaw: fed-sales won on both a known-listed and an off-market house
// and listing read "not checked". FIX: dedicated listing call
// (body.mode === 'listing') — short exact-address live-search prompt,
// fast flash grounding, fired by the browser IN PARALLEL with comps.
// Numbers never wait on it; the listing line starts "Checking
// listing…" and updates in place. Exact-address gate server-side
// (gateListing): LISTED only with exact address + active/pending +
// price>0 + MLS#/source. No exact hit = "No listing found — not
// verified clear"; failure = "Listing not checked — hand-check
// before offering". Never fake-clear, never a lookalike. Grounding
// free to 5,000/mo inside Troy's approved $5 prepaid / $20 cap.
'use strict';
const ccAuth = require('./cc-auth');
const {
  sanitizeAssumedFields,
  evaluateSqftConflict,
  ppsfSanityBand,
  isQuarantined,
} = require('./comps-validation-gates.js');

const router = require('./cc-model-router');
let countyLegal = null;
try { countyLegal = require('./cc-county-legal'); } catch (e) { countyLegal = null; }
let countyEvidence = null;
try { countyEvidence = require('./cc-county-evidence'); } catch (e) { countyEvidence = null; }
let compAi = null;
try { compAi = require('../../assets/comp-ai.js'); } catch (e) { compAi = null; } /* p0-17 Comp AI watchdog (shared with index.html) */
/* Subject legal/APN fallback (Dec 17 Kinston): when the paid feed is
   capped the subject record (specs/legal/APN) never arrives. Free
   county GIS fills legal/APN/owner exact-or-NOT-FOUND server-side so
   every surface shows the same pair. Specs are never invented. */
async function subjectCountyLegal(address, event) {
  if (!countyLegal || !countyLegal.lookup) return null;
  const parts = String(address || '').split(',').map(x => x.trim()).filter(Boolean);
  if (!parts.length) return null;
  const tail = parts.slice(1).join(' ');
  const stZip = tail.match(/\b([A-Z]{2})\b\s*(\d{5})?/i);
  /* Legal/APN cache (Dec 17 round 3: NC OneMap aborted, Welverly
     legal flipped FOUND -> NOT FOUND run to run). Once county GIS
     confirms exact legal/APN for a property it is cached per
     property (no day expiry) and served from cache; NOT FOUND is
     never cached, so a transient abort cannot erase a known legal
     and a later successful lookup still fills it. */
  const keys = typeof legalCacheKeys === 'function' ? legalCacheKeys({ address }) : [];
  const store = typeof compsCacheStore === 'function' ? compsCacheStore(event, 'cc-legal-cache') : null;
  if (store) for (const k of keys) {
    try { const v = await store.get(k, { type: 'json' });
      /* Round8: pre-appraised cache entries for IN/AL refetch once so
         the county-appraised owned fallback has its value. */
      if (v && v.found && v.legal && (v.appraisedValue > 0 || !/\b(IN|AL)\b/i.test(address))) return v; } catch (e) {}
  }
  if (process.env.CC_COUNTY_LEGAL_OFF === '1') return null; /* cached owned legal above still serves */
  try {
    let street=parts[0], city=parts[1]||'';
    if(!city){ const m=String(address).match(/^(.+?\b(?:St|Street|Ave|Avenue|Rd|Road|Dr|Drive|Ln|Lane|Ct|Court|Pl|Place|Blvd|Way|Ter|Cir))\s+([A-Za-z ]+?)\s+([A-Z]{2})\b/i);
      if(m){street=m[1];city=m[2].trim();} else { const m2=String(address).match(/^(\d+\s+\S+)\s+([A-Za-z ]+?)\s+(NC|SC|FL|AL|IN)\b/i); if(m2){street=m2[1];city=m2[2].trim();} } }
    const NC_COUNTY={'greenville':'Pitt','kinston':'Lenoir','washington':'Beaufort','pantego':'Beaufort','chocowinity':'Beaufort','aurora':'Beaufort','bath':'Beaufort','belhaven':'Beaufort'};
    /* Dec 24 ROOT CAUSE live blank: NC OneMap lookup is multiple
       WHERE forms x 3 attempts x 8s = 61s measured local. Cache-hit
       legal refresh awaited it unbounded -> Netlify 26s/client 24s
       kill -> blank trio on every previously-run house. Bound EVERY
       legal lookup at 6s here so no caller can hang on GIS. */
    const r = await Promise.race([countyLegal.lookup({ street, city,
      county: NC_COUNTY[city.toLowerCase()]||'',
      state: stZip ? stZip[1].toUpperCase() : '', zip: (stZip && stZip[2]) || '' }, null, event),
      new Promise(res => setTimeout(() => res(null), 6000))]); /* round10 pass event so county cache/appraised actually stores */
    if (r && r.found && r.legal && store) {
      for (const k of keys) { try { await store.setJSON(k, r); } catch (e) {} }
    }
    return r;
  } catch (e) { return null; }
}

const MAX_SALES = 15;
/* Reproducibility (Dec 20): comp sets changed load-to-load from
   input-order tie-breaks (stable sort kept upstream fetch order)
   and continuous Date.now() age weights/boundaries. Every pricing
   sort now ends in a total order (anchorTie), and pricing age is
   measured at the ET effective date (noon UTC of the ET day, the
   same day the shared cache keys on) — same inputs, same set and
   same ARV all day, any surface, any fetch order. Formulas and
   thresholds unchanged. */
function effectiveNowMs() { return Date.parse(etDay() + 'T12:00:00Z'); }
function anchorTie(a, b) {
  return String((a && a.address) || '').toLowerCase().localeCompare(String((b && b.address) || '').toLowerCase()) ||
    ((Number(a && a.amount) || 0) - (Number(b && b.amount) || 0)) ||
    String((b && b.date) || '').localeCompare(String((a && a.date) || '')) ||
    (((a && a.distance) == null ? 999 : Number(a.distance)) - ((b && b.distance) == null ? 999 : Number(b.distance))) ||
    ((Number(a && a.beds) || 0) - (Number(b && b.beds) || 0)) ||
    ((Number(a && a.baths) || 0) - (Number(b && b.baths) || 0)) ||
    ((Number(a && a.sqft) || 0) - (Number(b && b.sqft) || 0)) ||
    String((a && (a.sourceRef || a.sourceRecordId || a.recordId || a.parcel || a.apn || a.mlsId || a.deedRef || a.sourceUrl || a.source)) || '')
      .localeCompare(String((b && (b.sourceRef || b.sourceRecordId || b.recordId || b.parcel || b.apn || b.mlsId || b.deedRef || b.sourceUrl || b.source)) || ''));
}
function stableRowKey(x) {
  return ['address','amount','date','beds','baths','sqft','distance','soldStatus','source','sourceRef','sourceUrl']
    .map((f) => String((x && x[f]) == null ? '' : x[f]).toLowerCase()).join('|');
} // closest 15 only — Dec 11 10:04 PM ET timeout: long prompt starved Netlify 26s
// Dec 11 9:45 PM ET live failure (825 18th Pl SW): panel showed only
// "unavailable right now". Root cause was budget starvation, not the
// key: Pro+grounding takes 11s+ even on a trivial prompt (measured
// locally 11.3s), so the old 13s shared grounding budget aborted it;
// then the fed fallback gave Pro a 12s attempt cap inside an 11s total
// budget, so Pro ate the whole fallback and flash/lite/OpenRouter
// NEVER got a turn. Fix: one 24s deadline inside Netlify's 26s,
// grounding capped per-model, fed fallback gets whatever time is left
// with fast models first (see cc-model-router gemini-comps chain).
const TOTAL_BUDGET_MS = 19000; /* p0-22: finish cleanly inside Netlify 26-30s gateway timeout (prevents Greenville Analyze 504) */
// Dec 11 10:04 PM ET: key valid (no 400) but sequential grounding
// (Pro timeout, flash timeout) ate the whole budget, fed flash aborted.
// Fix: fed-sales flash and Pro grounding RACE in parallel, first ok
// read wins and is labeled. Fed flash tested ~5% close and is fast,
// so a read lands even when live search is slow.
// Dec 12, 2026 Carolyn Doak blank (756 45Th St N, twice): Realie
// capped => NO sales fed => the ONLY racer was one Pro grounding
// attempt; its timeout/unparseable answer = blank ARV/MAO/LAO.
// Aiman worked earlier the same day on the same single attempt —
// luck, not design. Fix: flash + flash-lite + Pro grounding RACE
// in parallel, first parseable read wins; if all fail fast, a
// second short-prompt wave runs inside the same budget.
const GROUNDING_ATTEMPTS = [
  { model: 'gemini-3.5-flash', capMs: 19000 },
  { model: 'gemini-3.5-flash-lite', capMs: 16000 },
  { model: 'gemini-pro-latest', capMs: 22000 },
];
const MAX_TOKENS = 1200;
const GROUNDING_MAX_TOKENS = 2048;

// Troy tier table — identical to compTier (index.html).
function tierFor(arv) {
  if (arv < 120000) return 0.70;
  if (arv < 220000) return 0.80;
  if (arv < 300000) return 0.815;
  if (arv < 400000) return 0.829;
  return 0.849;
}
// Troy Dec 11, 2026: no "70% crap" wording — show MAO ceiling / LAO
// opening / spread only. Tier math stays internal, label is empty.
function tierLabel() { return ''; }

/* 0029 canonical-path subject verification (display/gate only, no
   math change): prior verified facts Dec 19-20 2026 merge under the
   request subject; Hillside QUARANTINE, Hall manufactured unknown. */
function priorVerifiedFacts(address) {
  const a = String(address || '');
  if (/3638\s+hillside/i.test(a)) return { beds: 4, baths: null, bathsAssumed: false, bathsUnknown: true, sqft: 754, units: 2,
    sqftAlternates: [{ source: 'largest building', sqft: 754 }, { source: 'total buildings (754 + 518)', sqft: 1272 }],
    propertyType: 'Multi-unit (2 units)', holdArv: 138187, holdReason: 'county parcel is vacant lot $3,500, house record unconfirmed — quarantined until assessor card resolves sqft/baths',
    _factSource: 'prior verified record Dec 19-20, 2026 (754 largest building vs 1,272 total; baths unknown, county card owed)' };
  if (/317\s+hall/i.test(a)) return { beds: null, baths: null, sqft: null, units: null, propertyType: '',
    _factSource: 'prior county evidence Dec 20, 2026 (singlewide manufactured, assessed $30,713 — parcel-match confirm owed)' };
  return null;
}
function subjectVerificationFor(subject) {
  const prior = priorVerifiedFacts(subject && subject.address);
  const rec = Object.assign({}, prior || {});
  Object.keys(subject || {}).forEach(k => { if (subject[k] != null && subject[k] !== '' && k !== 'units') rec[k] = subject[k];
    if (k === 'units' && Number(subject[k]) > 1) rec.units = Number(subject[k]);
    else if (k === 'units' && rec.units == null && subject[k] != null) rec.units = Number(subject[k]); });
  const today = new Date().toISOString().slice(0, 10);
  const src = rec._factSource || 'canonical subject record (gate derived 0029)';
  const type = String(rec.propertyType || '');
  const cls = /manufactured|mobile|single ?wide|double ?wide/i.test(type) ? 'manufactured'
    : /vacant/i.test(type) || rec.isLot ? 'vacant' : /condo|townhouse/i.test(type) ? 'condo'
    : ((rec.units != null && Number(rec.units) > 1) || /duplex|triplex|fourplex|multi|two.family|2.family/i.test(type)) ? 'multi-unit'
    : /single|detached|residential|sfr|house/i.test(type) ? 'single-family' : 'unknown';
  const fields = {}, conflicts = [], missing = [], assumed = [];
  const F = (k, v, st, note) => { fields[k] = { value: v != null && v !== '' ? v : null, status: st, source: src, retrievedAt: today, note: note || null };
    if (st === 'conflicting') conflicts.push(k); if (st === 'missing' || st === 'unknown') missing.push(k); if (st === 'assumed') assumed.push(k); };
  const bathsAssumed = rec.bathsAssumed === true;
  const countyBathsVal = (rec.countyBaths != null && Number(rec.countyBaths) > 0) ? Number(rec.countyBaths) : null;
  const sqftConflict = evaluateSqftConflict(rec);
  F('beds', rec.beds != null ? Number(rec.beds) : null, rec.beds > 0 ? 'verified' : 'missing', rec.beds > 0 ? null : 'beds not on record');
  /* Rule 4: baths come from county records or are marked unknown (null), never inferred. */
  if (countyBathsVal != null) F('baths', countyBathsVal, 'verified', 'county record');
  else if (bathsAssumed || !(Number(rec.baths) > 0)) F('baths', null, 'unknown', 'baths unknown — must come from county records, never inferred');
  else F('baths', Number(rec.baths), 'verified', null);
  /* Rule 2: square footage conflicts — largest discrepancy forces manual review / quarantine, no averaging. */
  if (!rec.sqft && !sqftConflict.hasConflict) F('sqft', null, 'missing', 'living sqft not on record');
  else if (sqftConflict.hasConflict)
    F('sqft', rec.sqft != null ? Number(rec.sqft) : null, 'conflicting', sqftConflict.reason + ' — county assessor card required, never averaged');
  else if (rec.units > 1 && (bathsAssumed || !(Number(rec.baths) > 0)))
    F('sqft', Number(rec.sqft), 'conflicting', rec.sqft + ' sqft on a ' + rec.units + '-unit record with unknown baths — total living area unverified (largest-building vs total ambiguous)' +
      (/3638\s+hillside/i.test(String(rec.address || '')) ? '; prior verified record Dec 19-20, 2026: buildings 754 + 518 = 1,272 sqft' : '') + ' — county assessor card required, never averaged');
  else F('sqft', Number(rec.sqft), 'verified', null);
  F('propertyType', type || null, cls === 'unknown' ? 'missing' : 'verified', cls === 'unknown' ? 'property type not on record — type compatibility unverified' : 'class: ' + cls);
  F('manufactured', cls === 'unknown' ? null : cls === 'manufactured', cls === 'unknown' ? 'missing' : 'verified',
    cls === 'manufactured' ? 'manufactured/mobile classification on record'
    : cls === 'unknown' ? 'manufactured unknown / county check required — site-built sales excluded/flagged until type verified' : 'not classified manufactured/mobile');
  const units = rec.units != null ? Number(rec.units) : (['single-family','manufactured','condo'].includes(cls) ? 1 : null);
  if (units == null) F('units', null, 'missing', 'unit count not on record');
  else if (units > 1 && cls === 'single-family') F('units', units, 'conflicting', units + ' units on a single-family type record — shown not corrected');
  else F('units', units, 'verified', rec.units != null ? null : 'implied by verified property type (' + cls + ')');
  let verdict; const reasons = [];
  if (cls === 'unknown' || (cls !== 'vacant' && fields.beds.status === 'missing' && fields.baths.status === 'missing')) {
    verdict = 'INSUFFICIENT';
    if (cls === 'unknown') reasons.push('manufactured unknown / county check required before same-type comps can price this house');
    if (fields.beds.status === 'missing' && fields.baths.status === 'missing') reasons.push('subject beds + baths not on record — exact matching impossible');
  } else if (conflicts.length) { verdict = 'QUARANTINE'; reasons.push('conflicting subject facts: ' + conflicts.join(', ') + ' — re-pull/verify county record before underwriting'); }
  else if (assumed.length || missing.length) { verdict = 'REVIEW';
    if (assumed.includes('baths')) reasons.push('subject baths assumed — unverified; resolution: county assessor record card');
    missing.forEach(m => reasons.push('subject ' + m + ' missing — unverified')); }
  else verdict = 'PASS';
  return { version: 'subject-verification-v1-dec20', verdict, reasons, fields, conflicts, missing, assumed,
    propertyClass: cls, retrievedAt: today, solidEligible: verdict === 'PASS' };
}

/* Dec 20 ROOT-CAUSE CORRECTION (Troy): a verified SALE is not a
   qualified COMP. County deed anchors carry price/date/parcel but
   often no specs, and the r5 spec-unproven pass-through let a
   vacant lot, a 2025 new-build and a 5bd/1,375sqft sale select as
   "verified sold (3)" for a 1956 2bd/1ba/888sqft SFR (2224 audit).
   Qualification is now a hard gate in deterministicCompsInner:
   type classes never mix, vacant never comps a house, new-build /
   oversized sales are context only, and unknown subject/comp specs
   can only ever be SCREEN — never qualified, never Approved.
   Formulas/thresholds unchanged. */
function propertyClassOf(rec) {
  rec = rec || {};
  const type = String(rec.propertyType || '').trim();
  const code = type.replace(/[^0-9]/g, '');
  if (rec.isLot === true || rec.vacant === true || /vacant/i.test(type) ||
      (rec.sqft != null && Number(rec.sqft) === 0 && !(rec.beds > 0)) ||
      (rec.buildings != null && Number(rec.buildings) === 0 && !(rec.beds > 0) && !(rec.sqft > 0))) return 'vacant';
  if (rec.manufactured === true || /manufactured|mobile|single ?wide|double ?wide/i.test(type)) return 'manufactured';
  if (/\b(commercial|industrial|office|retail|warehouse|hotel|motel|mixed[- ]?use|shopping|restaurant|mercantile|institutional|exempt|church|hospital|medical|clinic|school|parking|garage|utility|storage|auto[- ]?repair|gas[- ]?station)\b/i.test(type) ||
      /^3[A-Z][0-9A-Z]{0,2}$/i.test(type) || /^[CI][0-9][A-Z0-9]{0,2}$/i.test(type) || /^4[ABC]$/i.test(type)) return 'commercial';
  if (/condo|townhouse|co-?op/i.test(type)) return 'condo';
  /* NJ MOD-IV class 2 covers condos. The parcel qualifier CONDO is the
     recorded distinction. Do not mix those sales into a non-condo subject. */
  if (/_CONDO\b/i.test(String(rec.apn || '') + ' ' + String(rec.sourceRef || ''))) return 'condo';
  if ((rec.units != null && Number(rec.units) > 1) ||
      /duplex|triplex|fourplex|multi|two[ -]?family|2[ -]?family/i.test(type)) return 'multi';
  if (/single|one family|sfr|detached|residential|house|ranch|bungalow/i.test(type) || /[- ]510\b/.test(type)) return 'sfr'; /* Dec24 Marion RES ONE FAMILY PLATTED LOT-510 */
  /* Numeric assessor codes: IN DLGF 500 vacant / 510 SFR / 520+
     multi / 300-499 industrial-commercial; OH LUC 300-499, 600-699
     commercial/industrial/exempt; FL FDOR DOR_UC 000 vacant / 001 SFR /
     002 mfg / 003+008 multi / 004+005 condo / 010-049 commercial-industrial. */
  if (/^\d+$/.test(type)) {
    const numCode = parseInt(code, 10);
    if ((numCode >= 300 && numCode <= 499) || (numCode >= 600 && numCode <= 699) || (type.length === 3 && numCode >= 10 && numCode <= 49)) return 'commercial';
    if (code === '500' || code === '0' || code === '000') return 'vacant';
    if (code === '510' || code === '1' || code === '001') return 'sfr';
    if (code === '2' || code === '002') return 'manufactured';
    if (code === '4' || code === '004' || code === '5' || code === '005') return 'condo';
    if (['520','530','540','550','3','003','8','008'].includes(code)) return 'multi';
  }
  return 'unknown';
}
/* r13 UNIVERSAL NON-SOLD GATE: every status/kind/source label is
   normalized; any non-sold synonym anywhere fails closed, even
   sold=true. Unknown explicit classification rejects; missing
   classification is SCREEN only. */
const NON_SOLD_RE = /\b(active|pending|contingent|listed|listing|for sale|coming soon|under contract|asking|ask price|list price|offer price|apprais\w*|assessed|assessment|tax value|bpo|broker (?:price )?opinion|market value|model value|current value|fair market|fmv|estimat\w*|avm|zestimate|valuation|opinion of value|unknown|unverified|manual|imported|stored|user[- ]entered)\b/i;
function saleClassification(r) {
  r = r || {};
  const fields = [r.soldStatus, r.saleStatus, r.listingStatus, r.status,
    r.valueKind, r.recordType, r.amountKind, r.kind, r.sourceKind,
    r.priceKind, r.classification].filter(v => v != null && String(v).trim() !== '')
    .map(v => String(v).trim().toLowerCase());
  const joined = fields.join(' | ');
  const nonSold = NON_SOLD_RE.test(joined) ||
    /\b(appraised|estimated|asking|assessed|bpo|avm|zestimate)\b/i.test(String(r.source || ''));
  const soldLabel = fields.some(f => /^(sold|closed|closed sale|sale closed|recorded sale|recorded|deed sale|arm'?s[- ]length sale)$/.test(f));
  return { fields, joined, nonSold, soldLabel,
    explicit: fields.length > 0 };
}
function trustedSaleSource(r) {
  const src = String((r && r.source) || '').trim();
  if (!src || AUDIT_GENERIC_SOURCES.test(src)) return false;
  if (/^https?:\/\//i.test(String((r && r.sourceUrl) || ''))) return true;
  return /\b(county|recorder|register of deeds|deed|assessor|property appraiser|appraiser record|mls|dlfg|dlgf|fdor|capture|ncpts|gis|njogis|parcel|parcels|cama|prc|title|closing|settlement|attom|realie|corelogic|public record|sales disclosure|sdf|sdat)\b/i.test(src);
}
function compQualification(subject, r) {
  subject = subject || {}; r = r || {};
  const sCls = propertyClassOf(subject), cCls = propertyClassOf(r);
  const reject = [], screen = [];
  if (sCls === 'commercial')
    reject.push('commercial subject — residential ARV/comps do not apply');
  else if (cCls === 'commercial')
    reject.push('commercial sale — never a residential comparable for a house subject');
  if (cCls === 'vacant' && sCls !== 'vacant')
    reject.push('vacant land — never a residential comparable for a house subject');
  else if (sCls === 'vacant' && cCls !== 'vacant' && cCls !== 'unknown')
    reject.push('improved sale (' + cCls + ') — not comparable to a vacant-land subject');
  else if (sCls !== 'unknown' && cCls !== 'unknown' && sCls !== cCls)
    reject.push('property type mismatch — comp ' + cCls + ' vs subject ' + sCls + ' (SFR/duplex/multi/land/manufactured/condo never mix)');
  /* National non-arm's-length / legal-entity screen using live county record fields
     (owner, deedType, saleValidity) — runs independently before PPSF band without
     altering locked thresholds. Note: excludes documented non-validated/non-warranty
     and corporate/institutional transfers; does not prove renovation condition. */
  const _sv = String(r.saleValidity || '').trim();
  if (_sv && !/^(0-?valid|valid|yes|true|y|u|qualified)\b/i.test(_sv) &&
      /\b(not validated|8-not|invalid|non[- ]?arm|non[- ]?usable|unqualified|foreclos|sheriff|tax\s*sale|nominal|related|gift|estate|probate|no|n|false)\b/i.test(_sv)) {
    reject.push('county sale validity "' + _sv + '" — non-validated / non-arm\'s-length transfer');
  }
  const _dt = String(r.deedType || '').trim();
  if (_dt && /\b(quit\s*claim|quitclaim|qc|fiduciary|sheriff|foreclos|tax\s*deed|executor|administrator|estate|probate|certificate\s*of\s*transfer|affidavit|corrective|gift|divorce|fu|master'?s?\s*deed|referee|marshal|commissioner)\b/i.test(_dt)) {
    reject.push('non-warranty deed ("' + _dt + '") — excluded from retail ARV comps');
  }
  const _own = String(r.owner || '').trim();
  if (_own && /\b(llc|l\.l\.c\.?|inc\.?|corp\.?|corporation|l\.?p\.?|llp|lllp|ltd\.?|limited|plc|fannie\s*mae|freddie\s*mac|hud|secretary\s*of\s+(?:housing|veterans)|veterans\s*affairs|sheriff|county\s+auditor|land\s*bank|county\s+of|city\s+of|state\s+of|housing\s+authority|bank\s+n\.?a\.?|national\s+association|mortgage\s+servicing|federal\s+national|federal\s+home\s+loan)\b/i.test(_own)) {
    reject.push('corporate/institutional buyer ("' + _own + '") — non-retail entity transfer excluded from ARV');
  }
  const sYr = num(subject.yearBuilt), cYr = num(r.yearBuilt != null ? r.yearBuilt : r.year_built);
  if (sYr > 0 && cYr > 0 && cYr >= 2020 && cYr - sYr >= 40)
    reject.push('new-build (' + cYr + ' vs subject ' + sYr + ') — not an equivalent direct comp, ceiling/context only');
  if (subject.beds != null && r.beds != null && Math.abs(Number(r.beds) - Number(subject.beds)) >= 2)
    reject.push('oversized bed count — comp ' + r.beds + 'bd vs subject ' + subject.beds + 'bd (flagged, not a direct comp)');
  const compSqftConflict = evaluateSqftConflict(r);
  if (compSqftConflict.hasConflict)
    reject.push(compSqftConflict.reason + ' — comp killed, never averaged');
  if (subject.sqft > 0 && r.sqft > 0 && Math.abs(r.sqft - subject.sqft) > 0.40 * subject.sqft)
    reject.push('living area mismatch — comp ' + Number(r.sqft).toLocaleString() + 'sqft vs subject ' +
      Number(subject.sqft).toLocaleString() + 'sqft (>40% diff, not a direct comp)');
  if (r.distressed === true) reject.push('distressed/condition-flagged sale — context only, never a retail anchor');
  if (sCls === 'unknown') screen.push('subject property type/specs unknown — qualification unproven, SCREEN only');
  if (cCls === 'unknown') screen.push('comp property type not on record — type compatibility unproven, SCREEN only');
  if (subject.beds == null || subject.baths == null || !(subject.sqft > 0))
    screen.push('subject bed/bath/sqft incomplete — exact qualification unproven, SCREEN only');
  if (r.beds == null || r.baths == null || !(r.sqft > 0))
    screen.push('comp bed/bath/sqft not on record — size/bed/bath qualification unproven, SCREEN only');
  /* Dec 20 P1 SOLD-ONLY (Phase 12 audit): qualification never
     checked sold status — 3 active/pending spec-exact rows priced
     ARV $105,000, qualified 3, stampable. ONLY a verified sold
     transaction (actual sale price + sale date + identifiable
     provenance, auditSaleEvidence) can qualify. Active/pending/
     listed/appraised/estimated/AVM records are REJECTED outright
     (never selected, never qualified ARV/MAO); unknown status or
     incomplete provenance/date is SCREEN only, never qualified. */
  const _cls = saleClassification(r);
  if (_cls.nonSold) {
    reject.push('not a verified sold transaction (' + (_cls.joined || 'non-sold source') +
      ') — active/pending/appraised/assessed/BPO/market/model/estimated/unknown records never qualify or contribute to qualified ARV/MAO, sold=true does not override');
  } else {
    const _ev = auditSaleEvidence(r);
    if (_ev.missing.length) screen.push('sale evidence incomplete (' + _ev.missing.join(', ') +
      ') — only verified sold with actual price, sale date, trusted provenance and property match qualifies; SCREEN only');
  }
  const status = reject.length ? 'rejected' : (screen.length ? 'screen-only' : 'qualified');
  return { status, qualified: status === 'qualified', subjectClass: sCls, compClass: cCls,
    reasons: reject.concat(screen) };
}

function offerMath(arv, repairs) {
  const tier = tierFor(arv);
  // DISPLAY/STAMP CLEANUP (Dec 15): never $0/negative MAO/LAO.
  // Thin/no-prior (521: ARV $0 -> MAO -$21K live) = withheld nulls.
  if (!(arv > 0) || arv <= repairs) return { tier, tierLabel: tierLabel(arv), mao: null, lao: null, spread: null };
  const mao = Math.round((arv - repairs) * tier);
  const lao = Math.round(mao * 0.70);
  return { tier, tierLabel: tierLabel(arv), mao, lao, spread: mao - lao };
}

function num(v) {
  const n = Number(v);
  return (v != null && v !== '' && isFinite(n)) ? n : null;
}
function cleanSale(r) {
  if (!r || !r.address) return null;
  const amount = num(r.amount != null ? r.amount : r.price);
  if (!amount || amount <= 0) return null;
  return {
    address: String(r.address).slice(0, 160),
    amount: Math.round(amount),
    date: r.date ? String(r.date).slice(0, 20) : null,
    beds: num(r.beds), baths: num(r.baths), sqft: num(r.sqft),
    distance: num(r.distance),
    latitude: (num(r.latitude != null ? r.latitude : r.lat) != null && Math.abs(num(r.latitude != null ? r.latitude : r.lat)) <= 90 && !(num(r.latitude != null ? r.latitude : r.lat) === 0 && num(r.longitude != null ? r.longitude : r.lng) === 0)) ? num(r.latitude != null ? r.latitude : r.lat) : null,
    longitude: (num(r.longitude != null ? r.longitude : (r.lng != null ? r.lng : r.lon)) != null && Math.abs(num(r.longitude != null ? r.longitude : (r.lng != null ? r.lng : r.lon))) <= 180 && !(num(r.latitude != null ? r.latitude : r.lat) === 0 && num(r.longitude != null ? r.longitude : (r.lng != null ? r.lng : r.lon)) === 0)) ? num(r.longitude != null ? r.longitude : (r.lng != null ? r.lng : r.lon)) : null,
    exactMatch: r.exactMatch === true || r.starred === true,
    kind: r.kind ? String(r.kind).slice(0, 24) : null,
    /* Dec 18 round3 Hillside: a fed adjustedAmount at distressed
       level ($22,075 on a $138,548 sale) priced canonical below its
       own range. Appraiser adjustments are capped +/-25% upstream;
       anything outside 0.5-1.5x the verified sale price is not an
       adjustment, it is poison re-entry — raw amount anchors. */
    adjustedAmount: (num(r.adjustedAmount) > 0 &&
      num(r.adjustedAmount) >= 0.5 * amount && num(r.adjustedAmount) <= 1.5 * amount)
      ? num(r.adjustedAmount) : null,
    /* Dec 18 Hillside: rows the feed already adjudicated excluded/
       context (upper/anchor/unverified/context) were re-fed without
       their kind and re-anchored server math at distressed levels.
       Adjudicated-excluded never anchors again, whatever the reason
       text says. Exact/best rows still anchor. Round3: PI feeds
       kind:null, so the adjudicated reason text itself must carry
       the exclusion (mismatch/hard-rule/nominal/cannot-confirm). */
    excluded: r.excluded === true ||
      (r.kind && r.kind !== 'best' && r.kind !== 'exact') ||
      /upper-pocket|unverified|as-is anchor|context only|not exact|outlier|excluded|mismatch|hard rule|nominal|not comparable|exact match required|cannot confirm|sqft outside|sold >|distance >/i.test(String(r.reason || '')),
    widenedArea: r.widenedArea === true, widenedTime: r.widenedTime === true,
    source: r.source ? String(r.source).slice(0, 80) : null,
    sourceUrl: /^https?:\/\//.test(String(r.sourceUrl || '')) ? String(r.sourceUrl).slice(0, 400) : '',
    /* 0033: sale-evidence fields survive ingest or verified can
       never be earned through the handler. Bounded, never invented. */
    soldStatus: r.soldStatus || r.saleStatus || r.listingStatus || r.status ? String(r.soldStatus || r.saleStatus || r.listingStatus || r.status).slice(0, 40) : null,
    listingStatus: r.listingStatus ? String(r.listingStatus).slice(0, 40) : null,
    apn: r.apn || r.parcel || null, parcel: r.parcel || r.apn || null,
    sold: r.sold === true,
    sourceRef: r.sourceRef || r.sourceRecordId || r.recordId || r.parcel || r.apn || r.mlsId || r.mlsNumber || r.deedRef
      ? String(r.sourceRef || r.sourceRecordId || r.recordId || r.parcel || r.apn || r.mlsId || r.mlsNumber || r.deedRef).slice(0, 160) : null,
    distressed: r.distressed === true ||
      (Array.isArray(r.saleFlags) && r.saleFlags.length > 0) ||
      /distress|giveaway|low outlier|flagged transfer|non-arm|arm's-length unverified|fixer|as[- ]is|fire[- ]damag|foreclos|auction|teardown|nominal/i.test(String(r.reason || '')),
    note: r.reason ? String(r.reason).slice(0, 160) : null,
    /* Dec 20 national-selection transparency: factor fields survive
       ingest for the audit explanation ONLY. None of these feed
       tierAnchors/anchorWeight/weightedP40 (formulas, thresholds,
       selection outcome and goldens locked). condition is stored as
       conditionText on purpose: r.condition is a tierAnchors
       distress-screen input, so renaming keeps handler selection
       byte-identical to before this change. Bounded, never invented. */
    subdivision: r.subdivision ? String(r.subdivision).slice(0, 80) : null,
    neighborhood: r.neighborhood ? String(r.neighborhood).slice(0, 80) : null,
    yearBuilt: num(r.yearBuilt != null ? r.yearBuilt : r.year_built),
    lotSizeSqft: num(r.lotSizeSqft != null ? r.lotSizeSqft : (r.lotSqft != null ? r.lotSqft : r.lotSize)),
    lotAcres: num(r.lotAcres != null ? r.lotAcres : r.acres),
    propertyType: r.propertyType ? String(r.propertyType).slice(0, 60) : null,
    owner: r.owner ? String(r.owner).slice(0, 120) : null,
    seller: r.seller ? String(r.seller).slice(0, 120) : null,
    deedType: r.deedType ? String(r.deedType).slice(0, 80) : null,
    saleValidity: r.saleValidity ? String(r.saleValidity).slice(0, 80) : null,
    manufactured: r.manufactured === true ? true : (r.manufactured === false ? false : null),
    style: r.style ? String(r.style).slice(0, 60) : null,
    conditionText: (r.conditionText || r.condition) ? String(r.conditionText || r.condition).slice(0, 80) : null,
    renovated: r.renovated === true ? true : (r.renovated === false ? false : null),
    units: num(r.units),
    buildings: num(r.buildings),
    construction: r.construction ? String(r.construction).slice(0, 60) : null,
    enrichment: r.enrichment && typeof r.enrichment === 'object'
      ? { matched: r.enrichment.matched === true, method: r.enrichment.method || null,
          source: r.enrichment.source ? String(r.enrichment.source).slice(0, 100) : null,
          fieldsFilled: Array.isArray(r.enrichment.fieldsFilled) ? r.enrichment.fieldsFilled.slice(0, 16) : [] } : null,
    enrichmentConflicts: Array.isArray(r.enrichmentConflicts) ? r.enrichmentConflicts.slice(0, 6) : null,
    valueKind: (r.valueKind || r.recordType || r.amountKind || r.kind)
      ? String(r.valueKind || r.recordType || r.amountKind || r.kind).slice(0, 40) : null,
    /* r13 sold-only: classification fields saleClassification reads
       must survive ingest — dropping them let a row labeled
       appraisal/active/asking in classification/sourceKind/priceKind
       re-enter as a verified sold comp (probe Dec 20). */
    classification: r.classification ? String(r.classification).slice(0, 40) : null,
    sourceKind: r.sourceKind ? String(r.sourceKind).slice(0, 40) : null,
    priceKind: r.priceKind ? String(r.priceKind).slice(0, 40) : null,
    recordType: r.recordType ? String(r.recordType).slice(0, 40) : null,
    amountKind: r.amountKind ? String(r.amountKind).slice(0, 40) : null,
  };
}

// Closest sales first: exact bed/bath, then distance, then recency.
// Round3 Hillside: adjudicated excluded/distressed exact rows sat
// closest and crowded retail anchors out of the fed 15 entirely —
// clean rows first, context rows only fill leftover slots.
function trimSales(sales) {
  return sales.slice().sort((a, b) => {
    const ctxA = (a.excluded || a.distressed) ? 1 : 0;
    const ctxB = (b.excluded || b.distressed) ? 1 : 0;
    if (ctxA !== ctxB) return ctxA - ctxB;
    if (!!b.exactMatch !== !!a.exactMatch) return b.exactMatch ? 1 : -1;
    const da = a.distance == null ? 999 : a.distance;
    const db = b.distance == null ? 999 : b.distance;
    if (da !== db) return da - db;
    return String(b.date || '').localeCompare(String(a.date || '')) || anchorTie(a, b);
  }).slice(0, MAX_SALES);
}
// First successful racer wins; failures wait for the other racer.
async function firstOk(racers) {
  const pending = new Map(racers.map((r, i) => [i, r.then((v) => ({ i, v }), (e) => ({ i, v: null, error: e }))]));
  const settled = [];
  while (pending.size) {
    const { i, v, error } = await Promise.race(pending.values());
    pending.delete(i);
    settled.push(v || { kind: 'error', error: String((error && error.message) || error || 'failed') });
    if (v && v.read) return { winner: v, settled };
  }
  return { winner: null, settled };
}

// The tight prompt — same rules that tested ~5% close on 825 18th Pl SW.
function buildPrompt(subject, sales, opts) {
  const s = subject || {};
  const repairs = opts.repairs;
  const lines = [];
  lines.push('You are Troy\'s comps reader (wholesaler). Appraiser read, numbers to lock a deal on the phone. Be brief.');
  lines.push('');
  lines.push('SUBJECT: ' + s.address);
  const facts = [];
  if (s.beds != null || s.baths != null) facts.push((s.beds != null ? s.beds : '?') + ' bed / ' + (s.baths != null ? s.baths : '?') + ' bath');
  if (s.sqft) facts.push(Number(s.sqft).toLocaleString() + ' sqft');
  if (s.yearBuilt) facts.push('built ' + s.yearBuilt);
  if (s.propertyType) facts.push(String(s.propertyType));
  if (s.isLot) facts.push('VACANT LOT — land math, repairs $0');
  if (facts.length) lines.push('Subject facts: ' + facts.join(' · '));
  if (opts.askingPrice) lines.push('Seller asking / price being considered: $' + Number(opts.askingPrice).toLocaleString());
  if (opts.systemArv) lines.push('Command Center ARV (for comparison only — do not just copy it): $' + Number(opts.systemArv).toLocaleString());
  lines.push('Repairs figure for offer math: $' + Number(repairs).toLocaleString() + (s.isLot ? ' (lot)' : ' (Troy standard $30,000 houses unless changed)'));
  lines.push('');
  if (opts.grounding) {
    lines.push('Use Google Search: recorded SOLD sales, SAME ZIP/neighborhood as subject, sold last 6 months (widen TIME to 12 months before widening radius; NEVER a better/different neighborhood). County records first. Only sales actually found with a source page. Never invent a sale, price, date, bed/bath, or sqft. Return EXACTLY 6 candidate RENOVATED retail sales in best3 if 6 exist (code picks best 3; fixer/as-is sales get rejected, so do not waste slots on them). Every anchor MUST carry date, beds, baths, sqft, source, sourceUrl — an anchor missing any is rejected by code.');
  } else {
    lines.push('RECORDED SALES handed to you (live sales already pulled by the comps engine — this is your ONLY sales data):');
    sales.forEach((r, i) => {
      const bits = ['$' + r.amount.toLocaleString()];
      if (r.date) bits.push('sold ' + r.date);
      if (r.beds != null || r.baths != null) bits.push((r.beds != null ? r.beds : '?') + 'bd/' + (r.baths != null ? r.baths : '?') + 'ba');
      if (r.sqft) bits.push(Number(r.sqft).toLocaleString() + ' sqft');
      if (r.distance != null) bits.push(Number(r.distance).toFixed(2) + ' mi');
      if (r.exactMatch) bits.push('EXACT bed/bath match');
      if (r.distressed) bits.push('DISTRESSED-CONTEXT — never anchor ARV on this sale');
      if (r.note) bits.push('note: ' + r.note);
      lines.push((i + 1) + '. ' + r.address + ' — ' + bits.join(' · '));
    });
    lines.push('');
    lines.push('Use ONLY the sales above. Never invent a sale, price, date, bed/bath, or sqft that is not in the list. If a fact is missing, say it is missing.');
    lines.push('Listing status is checked by a separate parallel call — do not guess it here.');
  }
  lines.push('');
  lines.push('TROY\'S RULES — follow exactly:');
  lines.push('- Exact bed/bath matches FIRST; never stretch to bigger houses.');
  lines.push('- CONSERVATIVE (Zach Ginn): ARV needs 3 renovated retail anchors — sold 3-6 mo, ~0.5 mi, exact bed/bath, close sqft; widen only labeled. Never anchor on the single highest/top comp alone. ARV sits lower-middle of the renovated cluster (median $/sqft), range around it. A high outlier (>30% over cluster median) is excluded context. Fewer than 3 anchors = LOW confidence, ARV at low end of range. Inflated ARV = dangerous MAO — when unsure, go lower.');
  lines.push('- Stay close on square footage; name sqft adjustments.');
  lines.push('- Exclude distressed / non-arm\'s-length / outliers; name max 4 exclusions + reason.');
  lines.push('- NEVER use the subject property itself as a comp, even if it sold recently. Best-3 = renovated retail sales only; fixer/as-is sales are excluded context, never anchors.');
  lines.push('- ARV ALWAYS comes back with a number: exact, else widen/adjust, else labeled close-match low-confidence. Never blank.');
  lines.push('- Flag asking price unsafe at repairs figure.');
  lines.push('- ARV = after-repair renovated retail value. Distressed/as-is sales are NOT ARV; name separately.');
  lines.push('- Retail vs distressed split: show both, explain gap + any difference from Command Center ARV briefly.');
  lines.push('- LOT AUTO-DETECT (Dec 12, 2026): if the subject is vacant land / a lot with no house, set isLot=true and price off sold-lot land sales only (repairs $0). A house is isLot=false.');
  lines.push('');
  lines.push('Reply with ONLY this JSON object, no markdown, no extra text:');
  lines.push('{"arv": <single number>, "arvLow": <number>, "arvHigh": <number>, "confidence": "high|medium|low", "best3": [{"address": "...", "amount": <number>, "date": "YYYY-MM-DD", "beds": <number>, "baths": <number>, "sqft": <number>, "source": "...", "sourceUrl": "https://...", "why": "one short line"}], "excluded": [{"address": "...", "reason": "one short line"}], "basis": "renovated retail|distressed|mixed", "distressedRead": "<one line: distressed/as-is sales read if different from ARV, else empty>", "unsafe": "<one line if the asking/considered price is unsafe, else empty string>", "verify": ["max 3 short items"], "read": "<1-2 plain sentences>", "isLot": <true if vacant land/no house, else false>}');
  return lines.join('\n');
}

function parseRead(text) {
  if (!text) return null;
  const m = String(text).match(/\{[\s\S]*\}/);
  let j;
  try { if (!m) throw new Error('truncated'); j = JSON.parse(m[0]); } catch (e) {
    // Truncated grounding JSON (token cap mid-object) must not blank
    // the read: salvage the numbers the model already committed to.
    const grab = (k) => { const mm = String(text).match(new RegExp('"' + k + '"\\s*:\\s*([0-9][0-9,]*)')); return mm ? Number(mm[1].replace(/,/g, '')) : null; };
    const arvS = grab('arv');
    if (!arvS || arvS <= 0) return null;
    j = { arv: arvS, arvLow: grab('arvLow'), arvHigh: grab('arvHigh'),
      confidence: 'low', best3: [], excluded: [], basis: 'mixed',
      read: 'Live-search read recovered from a truncated answer — LOW confidence, verify comps before offering.' };
  }
  const arv = num(j.arv);
  if (!arv || arv <= 0) return null;
  const best3 = (Array.isArray(j.best3) ? j.best3 : []).slice(0, 6).map((b) => ({
    address: String((b && b.address) || '').slice(0, 200),
    amount: num(b && b.amount), sqft: num(b && b.sqft),
    beds: num(b && b.beds), baths: num(b && b.baths),
    date: /^\d{4}-\d{2}-\d{2}/.test(String((b && b.date) || '')) ? String(b.date).slice(0, 10) : null,
    source: String((b && b.source) || '').slice(0, 80),
    sourceUrl: /^https?:\/\//.test(String((b && b.sourceUrl) || '')) ? String(b.sourceUrl).slice(0, 400) : '',
    why: String((b && b.why) || '').slice(0, 220),
  })).filter((b) => b.address);
  const excluded = (Array.isArray(j.excluded) ? j.excluded : []).slice(0, 8).map((b) => ({
    address: String((b && b.address) || '').slice(0, 160),
    reason: String((b && b.reason) || '').slice(0, 220),
  })).filter((b) => b.address);
  const conf = ['high', 'medium', 'low'].indexOf(String(j.confidence || '').toLowerCase()) >= 0
    ? String(j.confidence).toLowerCase() : 'low';
  return {
    arv: Math.round(arv),
    arvLow: num(j.arvLow) ? Math.round(num(j.arvLow)) : null,
    arvHigh: num(j.arvHigh) ? Math.round(num(j.arvHigh)) : null,
    confidence: conf,
    best3, excluded,
    basis: String(j.basis || '').slice(0, 60), distressedRead: String(j.distressedRead || '').slice(0, 300), unsafe: String(j.unsafe || '').slice(0, 300),
    verify: (Array.isArray(j.verify) ? j.verify : []).slice(0, 6).map((v) => String(v).slice(0, 200)),
    read: String(j.read || '').slice(0, 900),
    listing: parseListing(j.listing),
    isLot: j.isLot === true,
  };
}


// ---- MLS listing exact-address gate (Dec 11, 2026) ----
// LISTED only when ALL hold: model says found, listing address is an
// exact match for the subject (house number + street + suffix +
// directional; ZIP must match when both carry one), status is active/
// pending, list price > 0, and MLS# or source present. Anything else
// is not-found / not-checked — never fake-clear, never a lookalike.
function parseListing(l) {
  if (!l || typeof l !== 'object') return null;
  return {
    found: l.found === true,
    address: String(l.address || '').slice(0, 200),
    status: String(l.status || 'unknown').toLowerCase().slice(0, 30),
    price: num(l.price) && num(l.price) > 0 ? Math.round(num(l.price)) : null,
    mls: String(l.mls || '').replace(/^#/, '').slice(0, 40),
    listDate: /^\d{4}-\d{2}-\d{2}/.test(String(l.listDate || '')) ? String(l.listDate).slice(0, 10) : '',
    dom: num(l.dom) != null && num(l.dom) >= 0 ? Math.round(num(l.dom)) : null,
    source: String(l.source || '').slice(0, 80),
    sourceUrl: /^https?:\/\//.test(String(l.sourceUrl || '')) ? String(l.sourceUrl).slice(0, 400) : '',
  };
}
const DIR = { west: 'w', east: 'e', north: 'n', south: 's', northwest: 'nw', northeast: 'ne', southwest: 'sw', southeast: 'se' };
const SUFFIX = { street: 'st', st: 'st', avenue: 'ave', ave: 'ave', place: 'pl', pl: 'pl', road: 'rd', rd: 'rd', drive: 'dr', dr: 'dr', lane: 'ln', ln: 'ln', court: 'ct', ct: 'ct', boulevard: 'blvd', blvd: 'blvd', circle: 'cir', cir: 'cir', trail: 'trl', trl: 'trl', parkway: 'pkwy', pkwy: 'pkwy', highway: 'hwy', hwy: 'hwy', terrace: 'ter', ter: 'ter', way: 'way', square: 'sq', sq: 'sq', alley: 'aly', aly: 'aly', crossing: 'xing', xing: 'xing', freeway: 'fwy', fwy: 'fwy', extension: 'ext', ext: 'ext', point: 'pt', pt: 'pt', cove: 'cv', cv: 'cv', landing: 'lndg', lndg: 'lndg', plaza: 'plz', plz: 'plz', ridge: 'rdg', rdg: 'rdg', trace: 'trce', trce: 'trce', hollow: 'holw', holw: 'holw', fort: 'ft', ft: 'ft', saint: 'st', mount: 'mt', mt: 'mt', first:'1',second:'2',third:'3',fourth:'4',fifth:'5',sixth:'6',seventh:'7',eighth:'8',ninth:'9',tenth:'10',eleventh:'11',twelfth:'12',thirteenth:'13',fourteenth:'14',fifteenth:'15',sixteenth:'16',seventeenth:'17',eighteenth:'18',nineteenth:'19',twentieth:'20' };
const STATE_ABBR_ALL = { alabama:'al',alaska:'ak',arizona:'az',arkansas:'ar',california:'ca',colorado:'co',connecticut:'ct',delaware:'de','district of columbia':'dc',florida:'fl',georgia:'ga',hawaii:'hi',idaho:'id',illinois:'il',indiana:'in',iowa:'ia',kansas:'ks',kentucky:'ky',louisiana:'la',maine:'me',maryland:'md',massachusetts:'ma',michigan:'mi',minnesota:'mn',mississippi:'ms',missouri:'mo',montana:'mt',nebraska:'ne',nevada:'nv','new hampshire':'nh','new jersey':'nj','new mexico':'nm','new york':'ny','north carolina':'nc','north dakota':'nd',ohio:'oh',oklahoma:'ok',oregon:'or',pennsylvania:'pa','rhode island':'ri','south carolina':'sc','south dakota':'sd',tennessee:'tn',texas:'tx',utah:'ut',vermont:'vt',virginia:'va',washington:'wa','west virginia':'wv',wisconsin:'wi',wyoming:'wy' };
const STATE_CODES = new Set(Object.values(STATE_ABBR_ALL));
function normAddrTok(t){ const o=String(t||'').replace(/^(\d+)(?:st|nd|rd|th)$/,'$1'); return SUFFIX[o] || DIR[o] || o; }
function stripUnitStreet(x){ return String(x||'').replace(/#.*$/,' ').replace(/\b(?:apt|unit|ste|suite)\b.*$/i,' '); }
function parseCityState(addr) {
  /* City/state from comma OR comma-less form. Post-directional
     streets ('825 18th Pl SW Birmingham AL') must not fold the
     directional into the city ('sw birmingham') — that wrong-city
     identity pooled/priced canonical fallback off another market. */
  const raw = String(addr || '').toLowerCase().replace(/\b\d{5}(?:-\d{4})?\b/g, ' ');
  const parts = raw.split(',').map((x) => x.trim()).filter(Boolean);
  const clean = (x) => String(x || '').replace(/[^a-z ]/g, ' ').split(/\s+/).filter(Boolean).map(normAddrTok).join('-');
  if (parts.length >= 2) {
    const tail = parts.slice(2).join(' ').trim();
    let st = STATE_ABBR_ALL[tail] || ((tail.match(/\b([a-z]{2})\b/) || [])[1] || '');
    if (!STATE_CODES.has(st) && parts.length === 2) {
      const m2 = parts[1].match(/^(.+?)\s+([a-z]{2})$/);
      if (m2 && STATE_CODES.has(m2[2])) {
        return { city: clean(m2[1]), state: m2[2] };
      }
    }
    return { city: clean(parts[1]), state: STATE_CODES.has(st) ? st : '' };
  }
  const m = parts[0] && parts[0].match(/^.+?\b(?:st|street|ave|avenue|rd|road|dr|drive|ln|lane|ct|court|pl|place|blvd|boulevard|way|ter|terrace|cir|circle|trl|trail|pkwy|parkway|hwy|highway|sq|square|aly|alley|xing|crossing|fwy|freeway|ext|extension|pt|point|cv|cove)(?:\s+(?:n|s|e|w|ne|nw|se|sw|north|south|east|west|northeast|northwest|southeast|southwest))?\s+([a-z ]+?)\s+([a-z]{2}|connecticut|indiana|florida|alabama|ohio|georgia|kentucky|tennessee|virginia|texas)$/);
  return m ? { city: clean(m[1]), state: STATE_ABBR_ALL[m[2]] || m[2] } : { city: '', state: '' };
}
function normAddress(addr) {
  const raw = String(addr || '').toLowerCase();
  const zipM = raw.match(/\b(\d{5})(?:-\d{4})?\b/);
  const streetPart = stripUnitStreet(raw.split(',')[0]);
  const toks = streetPart.replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter(Boolean)
    .map(normAddrTok);
  const cs = parseCityState(addr);
  return { key: toks.join(' '), number: toks[0] || '', zip: zipM ? zipM[1] : '', city: cs.city, state: cs.state };
}
function exactAddressMatch(a, b) {
  const x = normAddress(a), y = normAddress(b);
  if (!x.key || !y.key || !/^\d+$/.test(x.number)) return false;
  if (x.key !== y.key) return false;
  if (x.zip && y.zip && x.zip !== y.zip) return false;
  /* Same street, different city = different house (canonical
     fallback wrong-city guard). Unknown city never blocks. */
  if (x.city && y.city && x.city !== y.city) return false;
  if (x.state && y.state && x.state !== y.state) return false;
  return true;
}
function gateListing(listing, subjectAddress, mode) {
  if (mode !== 'grounding' && mode !== 'listing') {
    return { status: 'not-checked', listed: false,
      label: 'Listing not checked — hand-check before offering' };
  }
  const l = listing;
  const active = l && ['active', 'pending', 'contingent', 'listed', 'for sale', 'forsale', 'under contract', 'coming soon'].indexOf(l.status) >= 0; /* r15: contingent/under-contract = listed PASS, never not-found */
  if (!l || !l.found || !active || !exactAddressMatch(l.address, subjectAddress)
      || !l.price || !(l.mls || l.source || l.sourceUrl)) {
    return { status: 'not-found', listed: false,
      label: 'No listing found — not verified clear',
      rejectedAddress: (l && l.found && l.address && !exactAddressMatch(l.address, subjectAddress)) ? l.address : '' };
  }
  let dom = l.dom;
  if (dom == null && l.listDate) {
    const days = Math.floor((Date.now() - Date.parse(l.listDate + 'T12:00:00Z')) / 86400000);
    if (isFinite(days) && days >= 0) dom = days;
  }
  const _stLbl = String(l.status || 'Active').trim().toUpperCase();
  return { status: 'listed', listed: true, pass: true,
    label: 'LISTED ON MARKET (' + (_stLbl === 'FOR SALE' ? 'ACTIVE' : _stLbl) + ') — PASS (listed-first)',
    address: l.address, price: l.price, mls: l.mls, listDate: l.listDate,
    dom, source: l.source, sourceUrl: l.sourceUrl, listingStatus: l.status };
}

// Fed mode honesty gate: a best-3 address Gemini names must be in the
// fed list (street-number + first street word match). Anything else is
// an invented sale and is dropped, never shown.
function streetKey(addr) {
  const m = String(addr || '').toLowerCase().match(/^\s*(\d+)\s+([a-z]+)/);
  return m ? m[1] + ' ' + m[2] : String(addr || '').toLowerCase().trim();
}
/* SUBJECT + FIXER GUARD (Dec 14, 2026 live fail): Quick Offer Gemini
   ARV $135K anchored on the SUBJECT itself ($90K) + a $48K fixer.
   Every mode (grounding/fed/Quick Offer/Conversations/CC fallback)
   passes through guardRead: subject sale never anchors, distressed/
   fixer outliers (<55% of read ARV or <50% area median $/sqft) never
   anchor, ARV recomputes from kept retail best-3, confidence LOW. */
function medianNum(a){const x=a.filter(v=>v>0).sort((p,q)=>p-q);if(!x.length)return 0;const m=Math.floor(x.length/2);return x.length%2?x[m]:(x[m-1]+x[m])/2;}
/* CONSERVATIVE GUARD (Dec 14 late, Zach Ginn): live Gemini ARV
   $149.9K single-anchor 1741 Tyler (JV/prior ~$110K) and 521
   $132,450 off $169.9K+$95K — inflated ARV = dangerous MAO.
   3 retail anchors required for confidence; high outlier >130%
   cluster median (or >140% next-lower anchor) = excluded context;
   ARV = renovated cluster median $/sqft (else lower-middle amount),
   never top comp alone; <3 anchors LOW + low-end ARV; >25% jump
   vs prior verified/deal-room ARV flagged, headline keeps prior. */
function conservativeArv(read, kept, subjectSqft, priorArv, trustedLow){
  /* Dec 15 mismatch: CC sends sqft/prior null, Conversations sends
     facts + stamped prior — guard must NOT price differently by
     surface. Amount-only, prior/sqft ignored for ARV identity.
     3+ anchors: ARV = lowest retail anchor (lower-middle cluster,
     never median/top: 521 129.9/119/115 -> $115K, not $119K). */
  const amts=kept.map(b=>Number(b.amount)).filter(v=>v>0).sort((a,b)=>a-b);
  if(!amts.length)return null;
  if(amts.length>=3)return Math.round(amts[0]); // lowest retail anchor (109/115/122.7 -> 109K; 521 -> <=115K)
  if(amts.length===2)return Math.round(amts[0]+0.35*(amts[1]-amts[0]));
  const amt=amts[0];
  const low=Number(read.arvLow)||0;
  let v=trustedLow?((low>=0.8*amt&&low<amt)?low:0.9*amt):0.75*amt;
  return Math.round(v);
}
function guardRead(read, subjectAddress, sales, opts){
  const dropped=[];
  if(!read||!Array.isArray(read.best3))return dropped;
  opts=opts||{};
  const fed=sales||[];
  const areaPpsf=medianNum(fed.filter(r=>r.sqft>0).map(r=>r.amount/r.sqft));
  let kept=[];
  read.best3.forEach(b=>{
    const amt=Number(b.amount)||0;
    if(subjectAddress&&exactAddressMatch(b.address,subjectAddress)){dropped.push(b.address+' (subject itself — cannot anchor)');return;}
    const hit=fed.find(r=>streetKey(r.address)===streetKey(b.address));
    if(saleClassification(b).nonSold||(hit&&saleClassification(hit).nonSold)){dropped.push(b.address+' (non-sold classification — cannot anchor)');return;}
    if(hit&&hit.distressed){dropped.push(b.address+' (distressed-context — cannot anchor)');return;}
    /* Round3 Hillside: excluded (not distressed-flagged) fed rows
       survived guardRead, then re-entered deterministic math via
       the anchor pool with their flags stripped. Excluded = context
       only, whatever Gemini picks. */
    if(hit&&hit.excluded){dropped.push(b.address+' (adjudicated excluded/context — cannot anchor)');return;}
    if(hit&&hit.sqft>0&&areaPpsf>0&&(hit.amount/hit.sqft)<0.5*areaPpsf){dropped.push(b.address+' (fixer/distressed outlier vs area — cannot anchor)');return;}
    if(read.arv>0&&amt>0&&amt<0.55*read.arv){dropped.push(b.address+' (fixer/distressed outlier vs ARV — cannot anchor)');return;}
    if(/fixer|unrenovated|as[- ]is|fire[- ]damag|distressed|needs (full|major) (rehab|work)|teardown/i.test(String(b.why||''))){dropped.push(b.address+' (not renovated retail — context only, cannot anchor)');return;}
    if(hit){ // fed row: enrich from feed; verified ONLY if the hit
      // itself carries sold status + identifiable source record (0033)
      b.date=b.date||hit.date||null; b.beds=b.beds!=null?b.beds:hit.beds;
      b.baths=b.baths!=null?b.baths:hit.baths; b.sqft=b.sqft||hit.sqft||null;
      b.amount=hit.amount;
      b.soldStatus=b.soldStatus||hit.soldStatus||hit.saleStatus||hit.listingStatus||hit.status||null; b.listingStatus=b.listingStatus||hit.listingStatus||null; b.valueKind=b.valueKind||hit.valueKind||hit.kind||null; b.classification=b.classification||hit.classification||null; b.sourceKind=b.sourceKind||hit.sourceKind||null; b.priceKind=b.priceKind||hit.priceKind||null; b.sold=hit.sold===true;
      b.source=b.source||hit.source||null; b.sourceUrl=b.sourceUrl||hit.sourceUrl||'';
      b.sourceRef=b.sourceRef||hit.sourceRef||hit.sourceRecordId||hit.recordId||hit.parcel||hit.apn||hit.mlsId||hit.deedRef||null;
      b.verified=auditSaleEvidence(b).verified?'fed-sale':'unverified-anchor';
    } else if(opts.requireVerified){
      // Grounding anchor: unverifiable = invented until proven.
      const miss=[];
      if(!b.sourceUrl)miss.push('sourceUrl');
      if(!b.date)miss.push('sale date');
      if(b.beds==null||b.baths==null)miss.push('bed/bath');
      if(!b.sqft)miss.push('sqft');
      if(miss.length){dropped.push(b.address+' (unverifiable anchor — missing '+miss.join('/')+', rejected)');return;}
      const ageMo=(effectiveNowMs()-Date.parse(b.date+'T12:00:00Z'))/2629800000;
      const maxAgeMo=opts.allowWidenedArea?36:12; /* round7 fresh widen labeled to 36mo, same as deterministic widen */ if(!(ageMo>=-1&&ageMo<=maxAgeMo)){dropped.push(b.address+' (sale date outside '+maxAgeMo+' mo — rejected)');return;} if(ageMo>12)b.widenedTime=true;
      if(ageMo>6)b.widenedTime=true;
      const sZip=(String(subjectAddress||'').match(/\b(\d{5})\b/)||[])[1];
      const aZip=(String(b.address||'').match(/\b(\d{5})\b/)||[])[1];
      if(sZip&&aZip&&sZip!==aZip){
        /* WIDENED AREA (Dec 17 Kinston): small markets run out of
           same-ZIP renovated sales. On the widen pass ONLY, a
           same-city anchor in an adjacent ZIP may anchor, labeled
           widened — never silent, never a different city. */
        const cityOf=a=>String(a||'').split(',')[1]||'';
        const normCity=a=>cityOf(a).toLowerCase().replace(/[^a-z ]/g,'').trim();
        if(opts.allowWidenedArea&&normCity(b.address)&&normCity(b.address)===normCity(subjectAddress)){b.widenedArea=true;}
        else{dropped.push(b.address+' (different ZIP/neighborhood — widened-area anchor rejected)');return;}
      }
      if(opts.subjectBeds!=null&&(Number(b.beds)!==Number(opts.subjectBeds)||Number(b.baths)!==Number(opts.subjectBaths))){dropped.push(b.address+' (not exact bed/bath — context only)');return;}
      const sqTol=opts.allowWidenedArea?0.5:0.2; if(opts.subjectSqft>0&&Math.abs(b.sqft-opts.subjectSqft)>sqTol*opts.subjectSqft){dropped.push(b.address+' (sqft outside ±'+Math.round(sqTol*100)+'% — context only)');return;} if(opts.allowWidenedArea&&opts.subjectSqft>0&&Math.abs(b.sqft-opts.subjectSqft)>0.2*opts.subjectSqft)b.widenedSqft=true;
      b.verified='source';
    }
    kept.push(b);
  });
  // Wide-spread screen (Dec 15 live 2224: 151.5/123/79, spread
  // 1.92x — not one cluster): drop farthest-from-median extreme,
  // repeat. Result <3 anchors -> widen, never cache/headline.
  for(let guard=0;guard<3&&kept.length>=3;guard++){
    const sorted=kept.slice().sort((a,b)=>(Number(a.amount)-Number(b.amount))||anchorTie(a,b));
    const lo=Number(sorted[0].amount)||0, hi=Number(sorted[sorted.length-1].amount)||0;
    if(!(lo>0&&hi>1.45*lo))break;
    const med=medianNum(sorted.map(b=>Number(b.amount)));
    if(hi>1.6*lo){ // both extremes out (151.5/123/79 -> widen exact)
      [sorted[0],sorted[sorted.length-1]].forEach((drop,i)=>{
        dropped.push(drop.address+' (wide-spread '+(i?'high':'low')+' outlier vs cluster — context only, cannot anchor)');
        kept=kept.filter(b=>b!==drop);
      });
    }else{
      const drop=(Math.log(hi/med)>Math.log(med/lo))?sorted[sorted.length-1]:sorted[0];
      dropped.push(drop.address+' (wide-spread '+(drop===sorted[0]?'low':'high')+' outlier vs cluster — context only, cannot anchor)');
      kept=kept.filter(b=>b!==drop);
    }
  }
  // High-outlier screen vs renovated cluster (repeat: dropping the
  // top can expose the next).
  for(let guard=0;guard<3&&kept.length>=2;guard++){
    const sorted=kept.slice().sort((a,b)=>(Number(a.amount)-Number(b.amount))||anchorTie(a,b));
    const med=medianNum(sorted.map(b=>Number(b.amount)));
    const top=sorted[sorted.length-1], next=sorted[sorted.length-2];
    const topAmt=Number(top.amount)||0, nextAmt=Number(next.amount)||0;
    if(topAmt>0&&((med>0&&topAmt>1.3*med&&sorted.length>=3)||(nextAmt>0&&topAmt>1.4*nextAmt))){
      dropped.push(top.address+' (high outlier vs renovated cluster — context only, cannot anchor)');
      kept=kept.filter(b=>b!==top);
    }else break;
  }
  if(kept.length){
    const arv=conservativeArv(read,kept,Number(opts.subjectSqft)||0,Number(opts.priorArv)||0,dropped.some(d=>/high outlier/.test(d)));
    if(arv>0){
      read.rawArv=read.arv;
      read.arv=arv;
      const amts=kept.map(b=>Number(b.amount)).filter(v=>v>0);
      read.arvLow=Math.min(arv,...amts);
      read.arvHigh=Math.max(...amts);
    }
  }
  if(kept.length<3)read.confidence='low';
  const prior=Number(opts.priorArv)||0;
  if(prior>0&&read.arv>1.25*prior){
    /* Flag only — prior differs by surface (CC dossier vs stamped
       contact), so it must never rewrite ARV or cache identity. */
    read.flaggedJump=true; read.priorArv=Math.round(prior);
    read.confidence='low';
    read.verify=(read.verify||[]).concat(['ARV jump >25% vs prior verified/deal-room $'+Math.round(prior).toLocaleString()+' — flagged for Troy; conservative anchor ARV stands labeled.']);
  }else if(prior>0){read.priorArv=Math.round(prior);}
  if(dropped.length){
    read.excluded=(read.excluded||[]).concat(dropped.map(d=>({address:d.split(' (')[0],reason:d})));
    if(kept.length<3)read.confidence='low';
  }
  read.best3=kept;
  read.anchorCount=kept.length;
  return dropped;
}
function verifyBest3(read, sales, subjectAddress) {
  const keys = {};
  sales.forEach((r) => { keys[streetKey(r.address)] = r; });
  const kept = [];
  const dropped = [];
  read.best3.forEach((b) => {
    const hit = keys[streetKey(b.address)];
    // Distressed-anchor guard (Dec 14, 2026): a fed sale the engine
    // labeled distressed-context can never be a best-3 anchor, even
    // if the model picks it.
    if (subjectAddress && exactAddressMatch(b.address, subjectAddress)) dropped.push(b.address + ' (subject itself — cannot anchor)');
    else if (hit && hit.distressed) dropped.push(b.address + ' (distressed-context — cannot anchor)');
    else if (hit && hit.excluded) dropped.push(b.address + ' (adjudicated excluded/context — cannot anchor)');
    else if (hit) kept.push({ address: hit.address, amount: hit.amount, why: b.why });
    else dropped.push(b.address);
  });
  if (dropped.length && kept.length < 3 && read.confidence === 'high') read.confidence = 'medium';
  read.best3 = kept;
  return dropped;
}

// Grounding attempt: direct Google call with google_search tool.
// Any failure (429 quota, no key, timeout, unparseable) returns null
// and the caller falls back to fed-sales — labeled, never silent.
async function groundingOne(apiKey, prompt, att, deadline, attempts, tag) {
  const model = att.model;
  const left = Math.min(att.capMs, deadline - Date.now());
  if (left < 2500) { attempts.push({ model: model + tag, error: 'skipped: budget' }); return null; }
  const ctrl = new AbortController();
  const t0 = Date.now();
  const timer = setTimeout(() => ctrl.abort(), left);
  try {
    const res = await fetch(
      'https://generativelanguage.googleapis.com/v1beta/models/' + model + ':generateContent',
      { method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [{ text: prompt }] }],
          tools: [{ google_search: {} }],
          generationConfig: { maxOutputTokens: GROUNDING_MAX_TOKENS, temperature: 0, thinkingConfig: { thinkingLevel: 'low' } },
        }),
        signal: ctrl.signal });
    clearTimeout(timer);
    if (!res.ok) {
      let detail = '';
      try { const e = await res.json(); detail = String((e && e.error && (e.error.status + ': ' + e.error.message)) || '').slice(0, 220); } catch (x) { /* ignore */ }
      attempts.push({ model: model + tag, httpStatus: res.status, error: detail || undefined, ms: Date.now() - t0 });
      return null;
    }
    const data = await res.json();
    const cand = data && data.candidates && data.candidates[0];
    const parts = (cand && cand.content && cand.content.parts) || [];
    const text = parts.map((x) => x.text || '').join('');
    const read = parseRead(text);
    if (!read) { attempts.push({ model: model + tag, error: 'unparseable read', ms: Date.now() - t0 }); return null; }
    const chunks = (cand.groundingMetadata && cand.groundingMetadata.groundingChunks) || [];
    const sources = chunks.map((c) => c.web && c.web.uri).filter(Boolean).slice(0, 8);
    attempts.push({ model: model + tag, status: 'ok', ms: Date.now() - t0 });
    return { read, model, sources };
  } catch (e) {
    clearTimeout(timer);
    attempts.push({ model: model + tag, error: (e && e.name === 'AbortError') ? 'timeout' : String((e && e.message) || e), ms: Date.now() - t0 });
    return null;
  }
}
/* Anchor pool merge (Dec 17 Kinston): each model/wave returned a
   different partial anchor set and only the winner's survived, so
   verified anchors found by the other models were thrown away and
   repeats disagreed. Pool EVERY read's candidates, dedupe by house,
   deterministic order — guard screens the merged pool once. */
function mergeAnchorPool(reads) {
  const seen = new Map();
  (reads || []).forEach(r => ((r && r.best3) || []).forEach(b => {
    if (!b || !b.address) return;
    const k = streetKey(b.address);
    const prev = seen.get(k);
    /* Keep the most complete copy of the same house. B2 pools:
       sale-evidence fields count double — a bare copy of a sale
       must never replace the evidence-carrying copy in any pool. */
    const score = x => ['date','beds','baths','sqft','sourceUrl'].filter(f => x[f] != null && x[f] !== '').length +
      2 * ['soldStatus','source','sourceRef'].filter(f => x[f] != null && x[f] !== '').length;
    if (!prev || score(b) > score(prev) || (score(b) === score(prev) && stableRowKey(b) < stableRowKey(prev))) seen.set(k, b);
  }));
  return [...seen.values()].sort(anchorTie);
}
/* Round8 Gemini credit exhaustion (live Dec17: RESOURCE_EXHAUSTED
   prepayment depleted blanked fresh Ya/Pauline): exhaustion is a
   CREDIT STATE, never a blank-numbers verdict. Owned fallback
   (market pool / county appraised) prices the house; state is
   logged + carried on the payload, no credits bought here. */
function geminiCreditState(attempts) {
  const a = attempts || [];
  const hit = a.find(x => x && (x.httpStatus === 429 || x.httpStatus === 402 ||
    /RESOURCE_EXHAUSTED|prepayment|credits? (are )?depleted|quota/i.test(String(x.error || ''))));
  return hit ? 'exhausted' : (a.some(x => x && x.status === 'ok') ? 'ok' : 'unavailable');
}
async function tryGrounding(apiKey, prompt, deadline, shortPrompt) {
  const attempts = [];
  // Wave 1: flash / flash-lite / Pro in PARALLEL, pools merged.
  const wave1 = await Promise.all(GROUNDING_ATTEMPTS.map((att) =>
    groundingOne(apiKey, prompt, att, deadline, attempts, '').then((r) => r && Object.assign({ kind: 'grounding' }, r)).catch(() => null)));
  const reads1 = wave1.filter(Boolean);
  let winner = reads1.slice().sort((a,b)=>(((b.read.best3||[]).length-(a.read.best3||[]).length)) || String(a.model||'').localeCompare(String(b.model||'')) || stableRowKey((a.read.best3||[])[0]).localeCompare(stableRowKey((b.read.best3||[])[0])))[0] || null;
  let pool = mergeAnchorPool(reads1.map(r => r.read));
  if (winner && pool.length >= 3) return { read: Object.assign({}, winner.read, { best3: pool }), model: winner.model, sources: winner.sources, attempts };
  // Wave 2: short prompt, fast models, whatever budget remains.
  // Round8: credits exhausted = wave 2 only burns budget; skip it
  // and let the owned fallback price the house fast.
  if (shortPrompt && deadline - Date.now() > 4000 && geminiCreditState(attempts) !== 'exhausted') {
    const wave2 = await Promise.all(GROUNDING_ATTEMPTS.slice(0, 2).map((att) =>
      groundingOne(apiKey, shortPrompt, att, deadline, attempts, ' (short retry)').then((r) => r && Object.assign({ kind: 'grounding' }, r)).catch(() => null)));
    const reads2 = wave2.filter(Boolean);
    pool = mergeAnchorPool(reads1.concat(reads2).map(r => r.read));
    if (!winner && reads2.length) winner = reads2[0];
    if (winner && pool.length >= 3) return { read: Object.assign({}, winner.read, { best3: pool }), model: winner.model, sources: winner.sources, attempts };
  }
  if (winner) return { read: Object.assign({}, winner.read, { best3: pool }), model: winner.model, sources: winner.sources, attempts };
  return { read: null, attempts };
}
function buildShortGroundingPrompt(subject, opts) {
  const s = subject || {};
  return [
    'Use Google Search: recorded SOLD sales SAME ZIP/neighborhood as ' + s.address + ', sold last 6 mo (widen time to 12 before radius, never better neighborhood). Only sales found with source page; never invent. Each best3 MUST carry date,beds,baths,sqft,source,sourceUrl or code rejects it.',
    (s.beds != null || s.baths != null) ? 'Subject: ' + (s.beds != null ? s.beds : '?') + ' bed / ' + (s.baths != null ? s.baths : '?') + ' bath' + (s.sqft ? ', ' + s.sqft + ' sqft' : '') + (s.isLot ? ', VACANT LOT' : '') : '',
    'Exact bed/bath first, close sqft, renovated sold 3-6 mo ~0.5 mi (widen labeled), exclude distressed/outliers incl. high outliers. CONSERVATIVE: 3 retail anchors, ARV lower-middle of cluster median, never top comp alone; <3 anchors LOW + low-end ARV. ARV ALWAYS a number.',
    'Reply ONLY this JSON, keep it SHORT: {"arv":<number>,"arvLow":<number>,"arvHigh":<number>,"confidence":"low","best3":[{"address":"...","amount":<number>,"date":"YYYY-MM-DD","beds":<n>,"baths":<n>,"sqft":<n>,"source":"...","sourceUrl":"https://...","why":"short"}],"excluded":[],"basis":"mixed","distressedRead":"","unsafe":"","verify":[],"read":"one sentence","isLot":<true if vacant land/no house, else false>}',
  ].filter(Boolean).join('\n');
}

// ---- Dedicated listing call (parallel with comps, every run) ----
const LISTING_ATTEMPTS = [
  { model: 'gemini-3.5-flash', capMs: 18000 },
  { model: 'gemini-3.5-flash-lite', capMs: 14000 },
  { model: 'gemini-pro-latest', capMs: 16000 },
];
function buildListingPrompt(address) {
  return [
    'Use Google Search to check ONE thing: is this exact property currently listed for sale (active, pending or contingent on MLS / Zillow / Redfin / Realtor.com / Trulia)?',
    'EXACT ADDRESS: ' + address,
    'Search that exact address. A nearby, similar, or same-street address is NOT a hit — never report it.',
    'Report list price, MLS number, listed date, days on market, status, and source site/URL exactly as found for the exact address only.',
    'If no exact-address active/pending/contingent listing is found, found=false. Sold/expired/withdrawn is not active — report its real status, never as listed.',
    'Never invent a listing, price, MLS number, or date.',
    'Reply with ONLY this JSON object, no markdown, no extra text:',
    '{"found": <true|false>, "address": "<exact listing address or empty>", "status": "active|pending|contingent|sold|expired|withdrawn|unknown", "price": <number or null>, "mls": "<MLS number or empty>", "listDate": "<YYYY-MM-DD or empty>", "dom": <number or null>, "source": "<site name or empty>", "sourceUrl": "<URL or empty>"}',
  ].join('\n');
}
function parseListingRead(text) {
  if (!text) return null;
  /* Dec 23: greedy \{[\s\S]*\} broke on any trailing prose/brace and
     found:"false" (string) read unparseable — every attempt failed
     and the house stayed "listing not checked". Balanced-object
     extraction + boolean coercion; gateListing still decides. */
  const str = String(text);
  for (let i = str.indexOf('{'); i >= 0; i = str.indexOf('{', i + 1)) {
    let depth = 0, inStr = false, esc = false;
    for (let j = i; j < str.length; j++) {
      const c = str[j];
      if (esc) { esc = false; continue; }
      if (c === '\\' && inStr) { esc = true; continue; }
      if (c === '"') inStr = !inStr;
      else if (!inStr && c === '{') depth++;
      else if (!inStr && c === '}' && --depth === 0) {
        let j2; try { j2 = JSON.parse(str.slice(i, j + 1)); } catch (e) { break; }
        const inner = (j2 && typeof j2.listing === 'object' && j2.listing) ? j2.listing : j2;
        if (!inner) break;
        if (typeof inner.found === 'string')
          inner.found = /^(true|yes)$/i.test(inner.found.trim());
        if (typeof inner.found !== 'boolean') break;
        return parseListing(inner);
      }
    }
  }
  return null;
}
async function tryListing(apiKey, address, deadline) {
  /* Dec 23: sequential flash(12s)->lite(8s)->pro(10s) outlived the
     Comps-tab 15s client timeout, so listing read "not checked"
     even when the server would have answered. Race flash+lite in
     parallel (first parseable wins, same as grounding/Trulia);
     Pro only if both fail with budget left. Caps fit the 24s
     function budget; exact-address gate unchanged. */
  const attempts = [];
  const prompt = buildListingPrompt(address);
  const one = async (att) => {
    const left = Math.min(att.capMs, deadline - Date.now());
    if (left < 2500) { attempts.push({ model: att.model, error: 'skipped: budget' }); return null; }
    const ctrl = new AbortController();
    const t0 = Date.now();
    const timer = setTimeout(() => ctrl.abort(), left);
    try {
      const res = await fetch(
        'https://generativelanguage.googleapis.com/v1beta/models/' + att.model + ':generateContent',
        { method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
          body: JSON.stringify({
            contents: [{ role: 'user', parts: [{ text: prompt }] }],
            tools: [{ google_search: {} }],
            generationConfig: { maxOutputTokens: 600, temperature: 0.1, thinkingConfig: { thinkingLevel: 'low' } },
          }),
          signal: ctrl.signal });
      clearTimeout(timer);
      if (!res.ok) {
        let detail = '';
        try { const e = await res.json(); detail = String((e && e.error && (e.error.status + ': ' + e.error.message)) || '').slice(0, 220); } catch (x) { /* ignore */ }
        attempts.push({ model: att.model, httpStatus: res.status, error: detail || undefined, ms: Date.now() - t0 });
        return null;
      }
      const data = await res.json();
      const cand = data && data.candidates && data.candidates[0];
      const text = ((cand && cand.content && cand.content.parts) || []).map((x) => x.text || '').join('');
      const listing = parseListingRead(text);
      if (!listing) { attempts.push({ model: att.model, error: 'unparseable listing', ms: Date.now() - t0 }); return null; }
      const chunks = (cand.groundingMetadata && cand.groundingMetadata.groundingChunks) || [];
      const sources = chunks.map((c) => c.web && c.web.uri).filter(Boolean).slice(0, 8);
      attempts.push({ model: att.model, status: 'ok', ms: Date.now() - t0 });
      return { read: listing, listing, model: att.model, sources };
    } catch (e) {
      clearTimeout(timer);
      attempts.push({ model: att.model, error: (e && e.name === 'AbortError') ? 'timeout' : String((e && e.message) || e), ms: Date.now() - t0 });
      return null;
    }
  };
  const { winner } = await firstOk(LISTING_ATTEMPTS.slice(0, 2).map(one));
  if (winner) return { listing: winner.listing, model: winner.model, sources: winner.sources, attempts };
  if (deadline - Date.now() > 4000 && geminiCreditState(attempts) !== 'exhausted') {
    const pro = await one(LISTING_ATTEMPTS[2]);
    if (pro) return { listing: pro.listing, model: pro.model, sources: pro.sources, attempts };
  }
  return { listing: null, attempts };
}
/* Dec 24 Troy: "why triangle if Grok carrying?" Listing fallback:
   Gemini depleted -> Grok web_search (Responses API, server-side
   search + citations). Exact LISTED gate unchanged. No citations =
   search unproven = not-checked, never fake-clear. ~$0.005/search
   + tokens on xAI prepaid. */
async function tryListingGrok(address, deadline, fetchFn) {
  const key = String(process.env.XAI_API_KEY || '').trim().replace(/^["']|["']$/g, '').trim();
  const attempts = [];
  if (!key && !fetchFn) return { listing: null, attempts: [{ model: 'grok', error: 'XAI_API_KEY missing' }] };
  const left = Math.min(20000, deadline - Date.now());
  if (left < 3000) return { listing: null, attempts: [{ model: 'grok', error: 'skipped: budget' }] };
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), left);
  const t0 = Date.now();
  try {
    const res = await (fetchFn || fetch)('https://api.x.ai/v1/responses', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
      body: JSON.stringify({
        model: 'grok-4.20-0309-non-reasoning',
        input: buildListingPrompt(address).replace('Use Google Search', 'Use web search'),
        tools: [{ type: 'web_search' }],
        temperature: 0.1, max_output_tokens: 600,
      }),
      signal: ctrl.signal });
    clearTimeout(timer);
    if (!res.ok) { attempts.push({ model: 'grok-4.20-0309-non-reasoning', httpStatus: res.status, ms: Date.now() - t0 }); return { listing: null, attempts }; }
    const data = await res.json();
    let text = data.output_text || '';
    const sources = [];
    for (const item of data.output || []) {
      for (const c of item.content || []) {
        if (c.text) text += c.text;
        for (const a of c.annotations || []) if (a.url) sources.push(a.url);
      }
      if (item.type === 'web_search_call') sources.push('web_search_call');
    }
    for (const c of data.citations || []) sources.push(typeof c === 'string' ? c : c.url);
    const listing = parseListingRead(text);
    if (!listing) { attempts.push({ model: 'grok', error: 'unparseable listing', ms: Date.now() - t0 }); return { listing: null, attempts }; }
    const searched = sources.filter(Boolean).length > 0;
    if (!searched) { attempts.push({ model: 'grok', error: 'no search citations — unproven', ms: Date.now() - t0 }); return { listing: null, attempts }; }
    attempts.push({ model: 'grok-4.20-0309-non-reasoning', status: 'ok', ms: Date.now() - t0 });
    return { listing, model: 'grok-4.20-0309-non-reasoning (web search)', sources: [...new Set(sources.filter(Boolean))].slice(0, 8), attempts };
  } catch (e) {
    clearTimeout(timer);
    attempts.push({ model: 'grok', error: (e && e.name === 'AbortError') ? 'timeout' : String((e && e.message) || e), ms: Date.now() - t0 });
    return { listing: null, attempts };
  }
}
function grokListingLabel(gated, model) {
  if (gated.listed) return gated;
  return Object.assign({}, gated, { status: 'not-found', checkedBy: model || 'Grok web search',
    label: 'Listing checked by Grok web search — no exact-address listing found (not verified clear)' });
}


// ---- Trulia house-page resolver (Dec 12, 2026 polish) ----
// Trulia button keyword search (/for_sale/<zip>_zip/<street>/) excludes
// OFF-MARKET houses, so 5611 Stantonsburg Rd landed on the ZIP page even
// though its house page exists (/home/<slug>-<id>; the numeric id cannot
// be built from the address). Resolve the exact house URL via live
// search, validate the slug carries this house number + street + ZIP,
// and verify by fetching it (final URL/body must name the house) before
// the client ever points the button at it. No match = keyword search.
function truliaSlugOk(url, address) {
  const m = String(url || '').match(/^https:\/\/www\.trulia\.com\/home\/([a-z0-9-]+)-(\d+)\/?$/i);
  if (!m) return false;
  const slug = m[1].toLowerCase();
  const a = String(address || '').toLowerCase();
  const num = (a.match(/^\s*(\d+)/) || [])[1];
  const zip = (a.match(/\b(\d{5})\b/) || [])[1];
  const streetWord = ((a.split(',')[0].replace(/^\s*\d+\s*/, '').trim().split(/\s+/)[0]) || '');
  return !!(num && slug.indexOf(num + '-') === 0 && (!zip || slug.indexOf(zip) >= 0)
    && (!streetWord || slug.indexOf(streetWord.replace(/[^a-z0-9]/g, '')) >= 0));
}
function parseTruliaRead(text, address) {
  if (!text) return null;
  const m = String(text).match(/https:\/\/www\.trulia\.com\/home\/[a-z0-9-]+-\d+/gi) || [];
  for (const u of m) { if (truliaSlugOk(u, address)) return u; }
  return null;
}
/* Dec 12, 2026 WRONG-HOUSE live fail: Trulia IGNORES the slug — the
   numeric ID alone picks the property. Gemini invented ID 73236717
   under a correct 5611-stantonsburg slug and it landed 887 Joann Ct,
   Carmel IN. Slug match + house-number-anywhere-in-body (or a 403
   bot wall) is NOT verification. House label only when the fetched
   page body itself names this house: number + street + ZIP (city
   too when the address carries one). 403/unreadable = not verified
   = honest search label, never a guessed house. */
function truliaBodyOk(body, address) {
  const b = ' ' + String(body || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ') + ' ';
  const a = String(address || '').toLowerCase();
  const num = (a.match(/^\s*(\d+)/) || [])[1];
  const zip = (a.match(/\b(\d{5})\b/) || [])[1];
  const street = ((a.split(',')[0].replace(/^\s*\d+\s*/, '').trim().split(/\s+/)[0]) || '').replace(/[^a-z0-9]/g, '');
  const city = ((a.split(',')[1] || '').trim().split(/\s+/)[0] || '').replace(/[^a-z0-9]/g, '');
  if (!num || !street || !zip) return false;
  return b.indexOf(' ' + num + ' ') >= 0 && b.indexOf(' ' + street + ' ') >= 0
    && b.indexOf(' ' + zip + ' ') >= 0 && (!city || b.indexOf(' ' + city + ' ') >= 0);
}
function parseTruliaCandidates(text, address) {
  const m = String(text || '').match(/https:\/\/www\.trulia\.com\/home\/[a-z0-9-]+-\d+/gi) || [];
  return [...new Set(m.filter((u) => truliaSlugOk(u, address)))];
}
async function verifyTruliaUrl(url, address) {
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 6000);
    const res = await fetch(url, { method: 'GET', redirect: 'follow', signal: ctrl.signal,
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; CommandCenter/1.0)' } });
    clearTimeout(timer);
    if (res.status >= 400) return false; // bot-walled = unverified, never house label
    const finalUrl = res.url || url;
    if (!truliaSlugOk(finalUrl, address)) return false;
    const body = await res.text().catch(() => '');
    return truliaBodyOk(body, address);
  } catch (e) { return false; }
}
async function tryTrulia(apiKey, address, deadline) {
  const attempts = [];
  const prompt = [
    'Use Google Search to find the exact Trulia house page for this property (off-market pages count):',
    'EXACT ADDRESS: ' + address,
    'Search: site:trulia.com/home ' + address,
    'Reply with ONLY this JSON, no markdown: {"url": "<full https://www.trulia.com/home/... URL for the exact address, or empty if none>"}',
    'Never invent a URL or a nearby address page.',
  ].join('\n');
  // Parallel race (Dec 12 Carolyn/Aiman ZIP-page fail): sequential
  // flash->lite->Pro + verify ate the budget before a house URL landed.
  const truliaOne = async (att) => {
    const left = Math.min(att.capMs, deadline - Date.now());
    if (left < 2500) return null;
    const ctrl = new AbortController();
    const t0 = Date.now();
    const timer = setTimeout(() => ctrl.abort(), left);
    try {
      const res = await fetch(
        'https://generativelanguage.googleapis.com/v1beta/models/' + att.model + ':generateContent',
        { method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
          body: JSON.stringify({
            contents: [{ role: 'user', parts: [{ text: prompt }] }],
            tools: [{ google_search: {} }],
            generationConfig: { maxOutputTokens: 300, temperature: 0, thinkingConfig: { thinkingLevel: 'low' } },
          }),
          signal: ctrl.signal });
      clearTimeout(timer);
      if (!res.ok) { attempts.push({ model: att.model, httpStatus: res.status, ms: Date.now() - t0 }); return null; }
      const data = await res.json();
      const cand = data && data.candidates && data.candidates[0];
      const text = ((cand && cand.content && cand.content.parts) || []).map((x) => x.text || '').join('');
      const chunks = (cand.groundingMetadata && cand.groundingMetadata.groundingChunks) || [];
      const chunkText = chunks.map((c) => (c.web && c.web.uri) || '').join(' ');
      const cands = parseTruliaCandidates(text, address).concat(parseTruliaCandidates(chunkText, address));
      attempts.push({ model: att.model, status: cands.length ? 'ok' : 'no-url', ms: Date.now() - t0 });
      for (const url of [...new Set(cands)]) {
        if (await verifyTruliaUrl(url, address)) return { read: url, url, model: att.model };
      }
      return null;
    } catch (e) {
      clearTimeout(timer);
      attempts.push({ model: att.model, error: String((e && e.message) || e), ms: Date.now() - t0 });
      return null;
    }
  };
  const { winner } = await firstOk(LISTING_ATTEMPTS.map(truliaOne));
  if (winner) return { url: winner.url, model: winner.model, attempts };
  return { url: null, attempts };
}

function diagLine(groundingAttempts, fedAttempts) {
  const fmt = (a) => a.model + (a.httpStatus ? ' HTTP ' + a.httpStatus : '') + (a.error ? ' ' + a.error : '') + (a.ms != null ? ' ' + Math.round(a.ms / 100) / 10 + 's' : '');
  const parts = [];
  if (groundingAttempts && groundingAttempts.length) parts.push('live search: ' + groundingAttempts.map(fmt).join(', '));
  if (fedAttempts && fedAttempts.length) parts.push('fed sales: ' + fedAttempts.map(fmt).join(', '));
  return parts.join(' · ');
}

function json(statusCode, headers, obj) {
  return { statusCode, headers, body: JSON.stringify(obj) };
}


/* SHARED COMPS CACHE (Dec 15, 2026 live mismatch): Deal Sheet 2224
   ARV $95K 0 anchors vs Conversations $115K 3 anchors same house —
   surfaces called Gemini separately, nondeterministic. ONE shared
   Blobs cache keyed normalized address + bed/bath + ET day: every
   surface (Deal Sheet/Conversations/Quick Offer/Comps tab) reads/
   writes the SAME result same day, identical ARV + anchors.
   0-anchor reads are NEVER cached or stamped. */
let blobsMod = null;
try { blobsMod = require('@netlify/blobs'); } catch (e) { blobsMod = null; }
let cacheStoreOverride = null;
function compsCacheStore(event, name) {
  if (cacheStoreOverride) return typeof cacheStoreOverride === 'function' ? cacheStoreOverride(name || 'cc-comps-cache') : (name && name !== 'cc-comps-cache' ? null : cacheStoreOverride);
  if (!blobsMod) return null;
  try { if (typeof blobsMod.connectLambda === 'function' && event) blobsMod.connectLambda(event); } catch (e) {}
  try { return blobsMod.getStore(name || 'cc-comps-cache'); } catch (e) { return null; }
}
function etDay(now) {
  try { return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now || new Date()); }
  catch (e) { return new Date(now || Date.now()).toISOString().slice(0, 10); }
}
function normApn(v) {
  const a = String(v || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return /\d/.test(a) && a.length >= 5 ? a : '';
}
const ENGINE_VERSION = 'p0-15';
const CACHE_EPOCH = 'p0-23'; /* p0-22: orphan same-day caches written before the ambiguous-parcel guard (Greenville Parcel B) */ /* p0-19: bumps Blobs cache keys so all pre-p0-19 freezes/screen-fallbacks are dropped cleanly */ /* Dec28: orphan pre-78c1da1 p0-13 freeze/cache/pool (Birmingham Dec25 $171,403 Redfin freeze) */ /* Dec24: orphan freeze/cache/headline/pool/legal written by unbounded-legal build */ /* r13 underwriting hardening: orphan pre-r13 freeze/cache/headline */ /* Dec20 P1 sold-only: orphan p0-10 freeze/cache (active/pending/appraised qualified) */ /* Dec20 enrichment: assessor characteristics joined APN-first; orphan p0-7 freeze/cache */ /* Dec20 root-cause qualification gate: orphan p0-6 freeze/cache (2224 vacant/new-build/5bd selected set) */ /* r7 live-fix: orphan pre-county freeze/cache/headline keys (2224 verified0 live) */ /* Dec18 round2: canonical result every surface; p0-3 same-day poison (Hillside $156,479 / 2224 $204,688 / PI $190k surface-local reads) orphaned */ /* Dec17 Garrie: canonical identity no surface facts, NC TRIM/Brook Haven */ /* Dec17 fresh: exhausted-credit cache invalidated */ /* P0 canonical identity version */
const COUNTY_BY_CITY = { 'birmingham-al':'jefferson','jacksonville-fl':'duval','indianapolis-in':'marion',
  'kinston-nc':'lenoir','pantego-nc':'beaufort','greenville-nc':'pitt','washington-nc':'beaufort','chocowinity-nc':'beaufort','bath-nc':'beaufort','belhaven-nc':'beaufort','waterbury-ct':'new-haven','aurora-nc':'beaufort','plantation-fl':'broward',
  'cleveland-oh':'cuyahoga','kansas-city-mo':'jackson','middletown-ct':'middlesex','fort-lauderdale-fl':'broward','ft-lauderdale-fl':'broward',
  'charlotte-nc':'mecklenburg','raleigh-nc':'wake','durham-nc':'durham','greensboro-nc':'guilford','winston-salem-nc':'forsyth',
  'dayton-oh':'montgomery','columbus-oh':'franklin','cincinnati-oh':'hamilton','akron-oh':'summit','toledo-oh':'lucas',
  'orlando-fl':'orange','tampa-fl':'hillsborough','miami-fl':'miami-dade','atlanta-ga':'fulton','memphis-tn':'shelby','nashville-tn':'davidson',
  'louisville-ky':'jefferson','lexington-ky':'fayette','richmond-va':'richmond-city','norfolk-va':'norfolk-city','houston-tx':'harris','dallas-tx':'dallas' };
/* Dec 23 Taylor Rd (Chocowinity NC 27817): city missing from the
   county map split canonical/cache/pool identity from Beaufort
   (county 'nocounty', zip+city pool only) — rural thin pool, blank
   panel. ZIP fallback covers Beaufort towns even when the city
   spelling/map misses; city map still wins when present. */
const COUNTY_BY_ZIP = { '27817':'beaufort-nc','27808':'beaufort-nc','27810':'beaufort-nc',
  '27889':'beaufort-nc','27806':'beaufort-nc','27860':'beaufort-nc' };
function countyForCityZip(city, state, zip) {
  return COUNTY_BY_CITY[String(city || '') + '-' + String(state || '')] ||
    (COUNTY_BY_ZIP[String(zip || '').slice(0, 5)] || '').replace(/-[a-z]{2}$/, '') || '';
}
function canonicalIdentity(subject) {
  /* P0: identity = street+city+state+ZIP+county (+APN alias),
     subject facts, engine version, effective date (in cache key).
     ZIP present MUST differentiate (Elizabeth 35218 vs 35211 same
     street name different house/pool); no ZIP-less alias when ZIP
     known. Facts in identity: different bed/bath/sqft = different
     read, never another surface's numbers. */
  const STATE_ABBR = STATE_ABBR_ALL; /* abbreviated vs full state = same canonical house (Waterbury CT vs Connecticut split) */
  const rawAddr = String((subject && subject.address) || '');
  const zip = (rawAddr.match(/\b(\d{5})(?:-\d{4})?\b/) || [])[1] || String((subject && subject.zip) || '').slice(0,5);
  const raw = rawAddr.toLowerCase().replace(/\b\d{5}(?:-\d{4})?\b/g, ' ');
  let parts = raw.split(',').map((x) => x.trim()).filter(Boolean)
    .filter((x) => !/^(usa|united states|united states of america)$/.test(x));
  if (parts.length === 1) { /* no-comma surface form joins comma form */
    const m = parts[0].match(/^(.+?\b(?:st|street|ave|avenue|rd|road|dr|drive|ln|lane|ct|court|pl|place|blvd|boulevard|way|ter|terrace|cir|circle|trl|trail|pkwy|parkway|hwy|highway|sq|square|aly|alley|xing|crossing|fwy|freeway|ext|extension|pt|point|cv|cove)(?:\s+(?:n|s|e|w|ne|nw|se|sw|north|south|east|west|northeast|northwest|southeast|southwest))?)\s+([a-z ]+?)\s+([a-z]{2}|connecticut|indiana|florida|alabama|ohio|georgia|kentucky|tennessee|virginia|texas)$/i); /* post-directional stays street, never city */
    if (m) parts = [m[1], m[2], m[3]];
  }
  const normPart = (x) => String(x||'').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter(Boolean)
    .map(normAddrTok).join('-');
  /* Dec 18 Hillside canonical split: PI sent county 'Marion County, IN'
     and normPart (no lowercase) mangled it to 'arion-ounty', while
     Quick Offer sent no county and derived 'marion' — headline/cache/
     anchor-pool split by surface, so the established $131,100 never
     joined the Quick Offer read. County identity is the bare county
     name; legacy mangled/county-suffixed forms stay as read aliases. */
  const normCounty = (x) => normPart(x).split('-').filter((t) => t && t !== 'county' && t !== 'parish' && t !== 'borough' &&
    !STATE_CODES.has(t) && !Object.prototype.hasOwnProperty.call(STATE_ABBR_ALL, t)).join('-'); /* New Haven County, CT = new-haven, never new-haven-ct */
  const legacyCountyForms = (county, state) => {
    if (!county || county === 'nocounty') return [];
    const cap = county.charAt(0).toUpperCase() + county.slice(1);
    const oldNorm = (x) => String(x).replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter(Boolean)
      .map((t) => SUFFIX[t] || DIR[t] || t).join('-');
    return [...new Set([oldNorm(cap + ' County, ' + String(state || '').toUpperCase()),
      county + '-county', state ? county + '-county-' + state : ''].filter((x) => x && x !== county))];
  };
  const street = normPart(stripUnitStreet(parts[0] || '')); /* #100 / Apt 4 never split canonical identity */
  /* City/state as separate subject fields (contact record shape)
     join the same canonical identity as the comma form — street-only
     address + city/state fields used to key street-only/nozip and
     re-roll its own comp set. Address-embedded values win. */
  const city = normPart(parts[1] || (subject && subject.city) || '');
  let state = '';
  const tail = parts.slice(2).join(' ').trim();
  if (tail) { const t0 = STATE_ABBR[tail] || normPart(tail).split('-')[0] || ''; state = STATE_CODES.has(t0) ? t0 : ''; }
  if (!state && subject && subject.state) {
    const sf = String(subject.state).trim().toLowerCase();
    const t1 = STATE_ABBR[sf] || normPart(sf).split('-')[0] || '';
    state = STATE_CODES.has(t1) ? t1 : '';
  }
  const county = normCounty((subject && subject.county) || '') ||
    countyForCityZip(city, state, zip) || 'nocounty';
  const facts = [subject && subject.beds != null ? subject.beds : '?',
    subject && subject.baths != null ? subject.baths : '?',
    subject && subject.sqft > 0 ? Math.round(subject.sqft) : '?',
    subject && subject.isLot ? 'lot' : 'house'].join('x');
  const apn = normApn(subject && (subject.apn || subject.parcelNumber || subject.parcel_number));
  const baseOf = (c) => [street, city, state, zip || 'nozip', c].filter(Boolean).join('-');
  return { street, city, state, zip: zip || 'nozip', county, facts, apn,
    base: baseOf(county),
    baseAliases: legacyCountyForms(county, state).map(baseOf).concat(county !== 'nocounty' ? [baseOf('nocounty')] : []), /* surface without county joins known-county canonical */
    countyAliases: legacyCountyForms(county, state) };
}
function compsCacheKeys(subject, now) {
  const id = canonicalIdentity(subject || {});
  const day = etDay(now);
  const keys = [];
  const _cv = ENGINE_VERSION + ':' + CACHE_EPOCH;
  if (id.street && id.city) { keys.push('v14:' + _cv + ':' + day + ':' + id.base); /* ONE canonical result: surface facts never split identity (Garrie Run vs Analyze) */
    (id.baseAliases || []).forEach((b) => keys.push('v14:' + _cv + ':' + day + ':' + b)); }
  else if (id.street) keys.push('v14:' + _cv + ':' + day + ':' + id.street + '-' + id.zip + '-' + id.county);
  if (id.apn) { keys.push('v14:' + _cv + ':' + day + ':apn-' + id.apn + '-' + id.county); /* parcel alias joins surfaces; Elizabeth APNs differ */
    (id.countyAliases || []).forEach((c) => keys.push('v14:' + _cv + ':' + day + ':apn-' + id.apn + '-' + c)); }
  return keys;
}
function cachedSubjectMatches(cachedSubject, reqSubject) {
  /* p0-15 Bug 2 guard: an APN-keyed or aliased cache entry must belong to the
     SAME house (street + city + state + ZIP when known). Never serve another
     house (e.g. Dayton $140,900) under a different subject (Greenville). */
  const a = canonicalIdentity(cachedSubject || {});
  const b = canonicalIdentity(reqSubject || {});
  if (!a.street || !b.street) return true;
  if (a.street !== b.street) return false;
  if (a.city && b.city && a.city !== b.city) return false;
  if (a.state && b.state && a.state !== b.state) return false;
  if (a.zip && b.zip && a.zip !== 'nozip' && b.zip !== 'nozip' && a.zip !== b.zip) return false;
  return true;
}
const memCompsCache = new Map(); /* warm-lambda first-result hold: Blobs lag must not flip a repeat */
function payloadAnchorsRevalidate(v) {
  const anchors = (v && v.best3) || [];
  if (anchors.some(a => saleClassification(a).nonSold)) return false;
  if (v && v.stampable === true) {
    if (!exact3EvidenceComplete(anchors, v.subject && v.subject.address)) return false;
    const subj = v.subject || {};
    if (anchors.filter(a => compQualification(subj, a).qualified).length < 3) return false;
  }
  return true;
}
function cachePayloadValid(v) {
  /* Round7: a withheld payload (arv null) is NEVER a valid same-day
     cache hit — it blocked Analyze/in-thread from the established
     headline and froze fresh houses withheld on repeat (Ya Chen).
     Round3 Hillside: an inconsistent payload (ARV $22,075 below its
     own $138,548-$185,830 range, or at a low-tail extreme of a
     wide-spread anchor set) is poison, never a same-day freeze —
     recompute with current math instead of serving it all day. */
  if (!(v && v.status === 'ok' && v.deterministic && v.engineVersion === ENGINE_VERSION && +v.arv > 0 && !(v.mao != null && v.mao <= 0) && v.geminiCreditState !== 'exhausted' && !/credits exhausted/i.test(String(v.basis||'')+' '+((v.verify||[]).join(' '))))) return false;
  if (+v.arvLow > 0 && +v.arvHigh > 0 && (+v.arv < +v.arvLow || +v.arv > +v.arvHigh)) return false;
  const amts = (v.best3 || []).map(a => +a.amount).filter(x => x > 0).sort((x, y) => x - y);
  if (amts.length >= 3 && amts[amts.length - 1] > 1.45 * amts[0] &&
      +v.arv <= amts[0] && amts[0] < 0.5 * medianNum(amts)) return false;
  /* Round4 Hillside: poisoned payload rebuilt its range around
     $22,075 (arvLow=arv) so range check passed, anchors $143-190k.
     ARV below half the anchor-sale median, or any adjustedAmount
     outside 0.5-1.5x its sale, is poison — recompute, never serve. */
  if (amts.length && +v.arv < 0.5 * medianNum(amts)) return false;
  if ((v.best3 || []).some(a => a.adjustedAmount != null && +a.amount > 0 &&
      !(a.adjustedAmount >= 0.5 * a.amount && a.adjustedAmount <= 1.5 * a.amount))) return false;
  if (!payloadAnchorsRevalidate(v)) return false;
  /* p0-18: a spec-less cached payload holding 2020+ new-build comps (e.g. Birmingham $116,935) is poison — reject so county facts recompute. */
  if (v.subject && !(v.subject.beds > 0 || v.subject.sqft > 0 || v.subject.yearBuilt > 0) &&
      (v.best3 || []).some(a => a && Number(a.yearBuilt) >= 2020)) return false; /* r13: cached approval requalifies or recomputes */
  return true;
}
/* 0031 canonical freeze: screen canonicals (Hall withheld->$60,400,
   Plaza $461,012->$184,500, Ruckle $134,700->$109,200 live Dec 20)
   re-rolled every load because cachePayloadValid rejected them /
   identity split, so anchor pool re-priced each time. First
   deterministic arv>0 payload freezes per property (no day in key);
   stampable exact3 supersedes; troyEdit bypasses at handler.
   Change vs prior still disclosed client-side every render. */
function canonicalFreezeKeys(subject) { return propertyKeys(subject, 'canonical-freeze:'); }
function freezePayloadValid(v) {
  /* 0033 B1 freeze-poison: the freeze validator used to check only
     version+ARV, so an inconsistent $22,075 payload (ARV below its
     own $138,548-$185,830 range / anchor median) froze a house and
     first-wins blocked the retail read. Reject the same poison
     shapes cachePayloadValid rejects — ARV outside its own
     arvLow/arvHigh (each bound when present), ARV below half the
     anchor-sale median, adjustedAmount outside 0.5-1.5x its sale —
     WITHOUT blanket cachePayloadValid: screen canonicals
     (Hall/Plaza/Ruckle) that fail other cache checks (exhausted
     credit state, wide-spread low-tail) must still freeze. */
  if (!(v && v.status === 'ok' && v.deterministic && v.engineVersion === ENGINE_VERSION &&
    +v.arv > 0 && !(v.mao != null && v.mao <= 0))) return false;
  if (+v.arvLow > 0 && +v.arv < +v.arvLow) return false;
  if (+v.arvHigh > 0 && +v.arv > +v.arvHigh) return false;
  const amts = (v.best3 || []).map(a => +a.amount).filter(x => x > 0);
  if (amts.length && +v.arv < 0.5 * medianNum(amts)) return false;
  if ((v.best3 || []).some(a => a.adjustedAmount != null && +a.amount > 0 &&
      !(a.adjustedAmount >= 0.5 * a.amount && a.adjustedAmount <= 1.5 * a.amount))) return false;
  if (!payloadAnchorsRevalidate(v)) return false;
  /* p0-18: a spec-less cached payload holding 2020+ new-build comps (e.g. Birmingham $116,935) is poison — reject so county facts recompute. */
  if (v.subject && !(v.subject.beds > 0 || v.subject.sqft > 0 || v.subject.yearBuilt > 0) &&
      (v.best3 || []).some(a => a && Number(a.yearBuilt) >= 2020)) return false; /* r13 freeze revalidation */
  return true;
}
/* p0-19: ONE unified cache validity gate for canonicalFreezeGet, compsCacheGet, and screenFallbackGet.
   Enforces freeze/cachePayloadValid + subject match + no county-appraised reconciliation poison + Comp AI. */
function serverCacheEntryValid(v, subject, isFreeze) {
  if (!v || !cachedSubjectMatches(v.subject, subject)) return false;
  if (isFreeze ? !freezePayloadValid(v) : !cachePayloadValid(v)) return false;
  /* canonical day record: a partial-enrichment Screen (Plainfield $105,000) is the
     first same-day result and must be served back identically; it is never Approved
     (valuationApprovedFor rejects enrichmentPartial). */
  if (v.countyEvidence && v.countyEvidence.lastGoodFallback) return false;
  if (subjectIdentityMissing(v) && +v.arv > 0) return false;
  /* p0-23 (Allister dec31 port): a cached payload flagged ambiguous but carrying one
     guessed APN/legal is poison — recompute, never serve. */
  if (v.subject && v.subject.legalAmbiguous && (v.subject.apn || (v.subject.legal && !/^(NOT FOUND|AMBIGUOUS)/i.test(String(v.subject.legal))))) return false;
  if (v.subject && v.subject.apn && v.countyEvidence && v.countyEvidence.subjectFacts && v.countyEvidence.subjectFacts.legalAmbiguous) return false;
  const _basis = String(v.basis || '') + ' ' + (v.best3 || []).map(a => String((a && (a.why || a.reason)) || '')).join(' ');
  if (/county-appraised reconciliation|reconciled toward county appraised/i.test(_basis)) return false;
  if (compAi && compAi.validate(v, subject).verdict === 'flag') return false;
  return true;
}
async function canonicalFreezeGet(event, subject) {
  if (compAi && compAi.isFreshRun()) return null; /* p0-17 Comp AI fresh retry: bypass cached copies */
  for (const k of canonicalFreezeKeys(subject)) {
    const m = memCompsCache.get(k);
    if (serverCacheEntryValid(m, subject, true)) return m;
  }
  const store = compsCacheStore(event); if (!store) return null;
  for (const k of canonicalFreezeKeys(subject)) {
    try { const v = await store.get(k, { type: 'json' });
      if (serverCacheEntryValid(v, subject, true)) { memCompsCache.set(k, v); return v; } } catch (e) {}
  }
  return null;
}
async function compsCacheGet(event, subject) {
  if (compAi && compAi.isFreshRun()) return null; /* p0-17 Comp AI fresh retry: bypass cached copies */
  const frozen = await canonicalFreezeGet(event, subject);
  if (frozen) return frozen;
  for (const k of compsCacheKeys(subject)) {
    const m = memCompsCache.get(k);
    if (serverCacheEntryValid(m, subject, false)) return m;
  }
  const store = compsCacheStore(event); if (!store) return null;
  for (const k of compsCacheKeys(subject)) {
    try {
      const v = await store.get(k, { type: 'json' });
      if (serverCacheEntryValid(v, subject, false)) { memCompsCache.set(k, v); return v; }
    } catch (e) {}
  }
  return null;
}
async function compsCacheSet(event, subject, payloadIn) {
  let _eligible = false; try { _eligible = valuationApprovedFor(Object.assign({}, payloadIn, { cached: false })) === true; } catch (e) { _eligible = false; }
  const payload = stripValuationApproval(payloadIn); /* approval flag never caches (r14); eligibility recorded separately (p0-22) */
  if (payload && typeof payload === 'object') payload.cachedApprovalEligible = _eligible;
  if (!payload || payload.status !== 'ok' || !(+payload.arv > 0) || (payload.mao != null && payload.mao <= 0)) return { stored: false, existing: null };
  if (!payload.deterministic) return { stored: false, existing: null };
  /* p0-18: never freeze a spec-less new-build read (Birmingham $116,935 vs $74,323 parity).
     Partial-enrichment Screens ARE stored as the same-day canonical record (never Approved). */
  const _partialDay = !!(payload.countyEvidence && payload.countyEvidence.enrichmentPartial);
  if (payload.countyEvidence && payload.countyEvidence.lastGoodFallback) return { stored: false, existing: null };
  if (payload.subject && !(payload.subject.beds > 0 || payload.subject.sqft > 0 || payload.subject.yearBuilt > 0) &&
      (payload.best3 || []).some(a => a && Number(a.yearBuilt) >= 2020)) return { stored: false, existing: null };
  const existing = await compsCacheGet(event, subject);
  /* 0033 B1: an invalid freeze payload is NEVER written (freeze or
     same-day keys), and an invalid existing freeze never first-wins
     blocks — compsCacheGet/canonicalFreezeGet already refuse to
     serve it, so `existing` here is valid-or-null. A valid existing
     freeze still wins over a poison fresh payload: caller serves it. */
  if (!freezePayloadValid(payload)) return { stored: false, existing: existing || null };
  /* Dec 18 Hillside: a non-stampable screen-only first read ($22,075
     LOW) froze the house all day; a later exact3 stampable read must
     supersede it. Stampable-vs-stampable still first-wins. */
  /* Dec 25 live Birmingham: main Screen $80,652 vs Conversations
     $171,403 same morning — verified-count/beds supersede clauses
     let a later Screen read overwrite the first Screen freeze, so
     surfaces disagreed. Troy identical-twice: ONLY a stampable
     (Approved-grade) read supersedes a Screen freeze; a Screen
     re-roll never flips the trio. Facts/anchors still merge via
     lockCachedPayload/overview, numbers stand. */
  const _existingPartial = !!(existing && existing.countyEvidence && existing.countyEvidence.enrichmentPartial);
  if (existing && _existingPartial && !_partialDay) {
    /* complete read replaces a stored partial read for the same day */
  } else if (existing && !_existingPartial && _partialDay) {
    return { stored: false, existing }; /* partial never overwrites a complete read */
  } else if (existing && !(payload.stampable === true && existing.stampable !== true))
    return { stored: false, existing }; /* first result wins; caller MUST return it */
  let ok = false;
  const store = compsCacheStore(event);
  for (const k of (_partialDay ? [] : canonicalFreezeKeys(subject))) { /* partial: same-day keys only, never the no-day freeze */
    memCompsCache.set(k, payload);
    if (store) { try { await store.setJSON(k, payload); ok = true; } catch (e) {} }
  }
  for (const k of compsCacheKeys(subject)) {
    memCompsCache.set(k, payload);
    if (store) { try { await store.setJSON(k, payload); ok = true; } catch (e) {} }
  }
  /* Re-read: a concurrent run may have won in Blobs while this one
     computed — its result, not ours, is the same-day read. */
  const winner = await compsCacheGet(event, subject);
  if (winner && winner !== payload && winner.cachedAt && payload.cachedAt && winner.cachedAt < payload.cachedAt &&
      !(payload.stampable === true && winner.stampable !== true) &&
      !(winner.countyEvidence && winner.countyEvidence.enrichmentPartial && !_partialDay)) {
    for (const k of compsCacheKeys(subject)) memCompsCache.set(k, winner);
    return { stored: false, existing: winner };
  }
  return { stored: ok, existing: null };
}

/* Dec 27 SERVER SCREEN FALLBACK (Troy): ccScreenCacheV1 is browser
   localStorage — a fresh browser/device has no prior Screen, so
   Birmingham/Plainfield/Taylor blanked live Dec 27 10:08 AM even
   though valid Screens existed earlier that day. Last valid Screen
   now also persists server-side in the SAME cc-comps-cache Blobs
   store, keyed by canonical normalized address (propertyKeys).
   Save: arv>0, no LISTED PASS, no quarantine, APN on record
   (missing-APN identity failures like Greenville 2207 never save,
   so they can never restore). Restore: only when the live read is
   empty/insufficient (arv<=0), never over LISTED PASS/quarantine,
   always sanitized REVIEW — NOT APPROVED + staleFallback + cached
   date. A fallback record without APN is rejected on read too. */
function screenFallbackKeys(subject) { return propertyKeys(subject, 'screen-fallback:'); }
function screenFallbackBlocked(p) {
  if (!p || typeof p !== 'object') return true;
  if (p.quarantineHold || p.headlineHeld && p.quarantineHold) return true;
  if (p.subjectVerification && p.subjectVerification.verdict === 'QUARANTINE') return true;
  if (typeof listingBlocksApproval === 'function' && listingBlocksApproval(p.listing)) return true;
  if (p.listing && (p.listing.listed === true || p.listing.pass === true)) return true;
  return false;
}
function screenFallbackRecord(payload) {
  if (!payload || !(+payload.arv > 0) || payload.insufficientReason) return null;
  /* p0-23 (Allister dec31 port): partial-enrichment / ambiguous-parcel reads never
     become the Screen fallback — the record drops countyEvidence, so the partial
     flag would be lost and a flip-prone read restored later. */
  if (payload.countyEvidence && payload.countyEvidence.enrichmentPartial) return null;
  if (payload.countyEvidence && payload.countyEvidence.lastGoodFallback) return null;
  if (subjectIdentityMissing(payload)) return null;
  if (payload.evidencePartial) return null;
  if (payload.subject && payload.subject.legalAmbiguous) return null;
  if (payload.countyEvidence && payload.countyEvidence.subjectFacts && payload.countyEvidence.subjectFacts.legalAmbiguous) return null;
  if (screenFallbackBlocked(payload)) return null;
  const subj = payload.subject || {};
  const apn = normApn(subj.apn || payload.apn);
  if (!apn) return null; /* missing-APN identity failure: never save (Greenville) */
  const math = offerMath(+payload.arv, payload.isLot ? 0 : (num(payload.repairs) != null ? num(payload.repairs) : 30000));
  if (!(math.mao > 0)) return null;
  const det = payload.deterministicRefactor || null;
  const now = Date.now();
  return { v: 1, engineVersion: ENGINE_VERSION, status: 'ok', deterministic: true,
    arv: Math.round(+payload.arv), arvLow: payload.arvLow || null, arvHigh: payload.arvHigh || null,
    mao: math.mao, lao: math.lao, spread: math.spread, tier: math.tier, tierLabel: math.tierLabel,
    repairs: payload.isLot ? 0 : (num(payload.repairs) != null ? num(payload.repairs) : 30000),
    isLot: !!payload.isLot, confidence: payload.confidence || 'low',
    best3: (payload.best3 || []).slice(0, 6), anchorPool: (payload.anchorPool || payload.best3 || []).slice(0, 6),
    anchorCount: payload.anchorCount != null ? payload.anchorCount : (payload.best3 || []).length,
    deterministicRefactor: det ? Object.assign({}, det, {
      surviving: (det.surviving || []).slice(0, 10), rejected: (det.rejected || []).slice(0, 20) }) : null,
    auditTrail: payload.auditTrail || null,
    subject: { address: subj.address || null, beds: subj.beds != null ? subj.beds : null,
      baths: subj.baths != null ? subj.baths : null, sqft: subj.sqft || null,
      propertyType: subj.propertyType || '', apn: subj.apn || apn,
      legal: (subj.legal && subj.legal !== 'NOT FOUND') ? subj.legal : null,
      county: subj.county || null, owner: subj.owner || null },
    basis: payload.basis || null, cachedAt: now, cachedDate: new Date(now).toISOString(),
    approved: false, valuationApproved: false, panelStatus: 'REVIEW — NOT APPROVED' };
}
async function screenFallbackSet(event, subject, payload) {
  const rec = screenFallbackRecord(payload);
  if (!rec) return { stored: false };
  let ok = false;
  const store = compsCacheStore(event); /* cc-comps-cache Blobs */
  for (const k of screenFallbackKeys(subject)) {
    memCompsCache.set(k, rec);
    if (store) { try { await store.setJSON(k, rec); ok = true; } catch (e) {} }
  }
  return { stored: ok, record: rec };
}
async function screenFallbackGet(event, subject) {
  if (compAi && compAi.isFreshRun()) return null; /* p0-17 Comp AI fresh retry: bypass cached copies */
  for (const k of screenFallbackKeys(subject)) {
    const m = memCompsCache.get(k);
    if (m && +m.arv > 0 && normApn(m.subject && m.subject.apn) && !screenFallbackBlocked(m) && serverCacheEntryValid(m, subject, false)) return m;
  }
  const store = compsCacheStore(event); if (!store) return null;
  for (const k of screenFallbackKeys(subject)) {
    try { const v = await store.get(k, { type: 'json' });
      if (v && +v.arv > 0 && normApn(v.subject && v.subject.apn) && !screenFallbackBlocked(v) && serverCacheEntryValid(v, subject, false)) {
        memCompsCache.set(k, v); return v; } } catch (e) {}
  }
  return null;
}
/* Merge last valid Screen into an empty/insufficient live payload.
   Current LISTED/quarantine always wins; Greenville (no APN, never
   saved) has no record and stays withheld. Taylor-style APN leg
   timeout restores APN/legal from the fallback record itself. */
async function applyScreenFallback(event, subject, payload, repairsEff) {
  if (!payload || +payload.arv > 0) return payload;
  if (screenFallbackBlocked(payload)) return payload;
  let fb = await screenFallbackGet(event, subject).catch(() => null);
  if (!fb) { /* seed from a prior valid Screen already in Blobs
       freeze/same-day cache (pre-fallback builds) — same gates. */
    const prior = await compsCacheGet(event, subject).catch(() => null);
    if (prior && +prior.arv > 0) { await screenFallbackSet(event, subject, prior).catch(() => null);
      fb = await screenFallbackGet(event, subject).catch(() => null); } }
  if (!fb) return payload;
  const rep = payload.isLot ? 0 : (repairsEff != null ? repairsEff : fb.repairs);
  const math = offerMath(fb.arv, rep);
  if (!(math.mao > 0)) return payload;
  const out = Object.assign({}, payload, {
    status: 'ok', arv: fb.arv, arvLow: fb.arvLow, arvHigh: fb.arvHigh,
    mao: math.mao, lao: math.lao, spread: math.spread, tier: math.tier, tierLabel: math.tierLabel,
    repairs: rep, best3: (payload.best3 && payload.best3.length) ? payload.best3 : fb.best3,
    anchorPool: (payload.anchorPool && payload.anchorPool.length) ? payload.anchorPool : fb.anchorPool,
    anchorCount: fb.anchorCount, deterministicRefactor: payload.deterministicRefactor || fb.deterministicRefactor,
    auditTrail: payload.auditTrail || fb.auditTrail, confidence: 'low',
    thin: true, doNotStamp: true, stampable: false, headlineProvenance: null,
    cached: true, sharedCache: true, staleFallback: true, screenFallback: true,
    fallbackCachedAt: fb.cachedAt || null, fallbackCachedDate: fb.cachedDate || null,
    cachedAt: fb.cachedAt || null,
    approved: false, valuationApproved: false, panelStatus: 'REVIEW — NOT APPROVED' });
  delete out.insufficientReason; delete out.serverApproved; delete out.underwritingApproved;
  const subj = Object.assign({}, fb.subject || {}, out.subject || {});
  if (!normApn(subj.apn)) subj.apn = fb.subject.apn;
  if (!subj.legal || subj.legal === 'NOT FOUND') subj.legal = fb.subject.legal || subj.legal;
  if (!(subj.beds > 0) && fb.subject.beds > 0) subj.beds = fb.subject.beds;
  if (!(subj.baths > 0) && fb.subject.baths > 0) subj.baths = fb.subject.baths;
  if (!(subj.sqft > 0) && fb.subject.sqft > 0) subj.sqft = fb.subject.sqft;
  out.subject = subj;
  out.verify = (out.verify || []).concat(['Server Screen fallback: live read empty/insufficient — last valid Screen from ' +
    (fb.cachedDate || 'prior run') + ' restored, REVIEW — NOT APPROVED, hand-check before offering.']);
  return out;
}

/* Persisted anchor pool (Dec 17 round 3): verified anchors pool
   PER PROPERTY across days, not same-day only — day-to-day anchor
   churn (Brenda $110,900 -> $80K set, Loviette $74,900 -> $153K
   widened set) flipped ARV because yesterday's anchors vanished.
   Deterministic lowest-cluster pricing over the pooled set is
   stable; stale anchors age out in deterministicComps (>12 mo). */
function propertyKeys(subject, prefix) {
  /* P0 persisted identity: legal = parcel identity only (facts do
     not change legal); headline/anchors = full canonical incl
     ZIP+county+facts+version. Old v7 keys orphaned — they carried
     thin/pool headlines + ZIP-less identity (Elizabeth merge). */
  const id = canonicalIdentity(subject || {});
  const keys = [];
  const _pv = (prefix === 'canonical-freeze:' || prefix === 'screen-fallback:') ? (ENGINE_VERSION + ':' + CACHE_EPOCH) : ENGINE_VERSION;
  if (id.street && id.city) { keys.push(prefix + _pv + ':' + id.base);
    (id.baseAliases || []).forEach((b) => keys.push(prefix + _pv + ':' + b)); }
  if (prefix === 'legal:') {
    if (id.apn) { keys.push(prefix + _pv + ':apn-' + id.apn + '-' + id.zip + '-' + id.county);
      (id.countyAliases || []).forEach((c) => keys.push(prefix + _pv + ':apn-' + id.apn + '-' + id.zip + '-' + c)); }
  } else if (id.apn) { keys.push(prefix + _pv + ':apn-' + id.apn + '-' + id.county);
    (id.countyAliases || []).forEach((c) => keys.push(prefix + _pv + ':apn-' + id.apn + '-' + c)); }
  return keys;
}
function anchorPoolKeys(subject) { return propertyKeys(subject, 'anchors:'); }
function headlineKeys(subject) { return propertyKeys(subject, 'headline:'); }
function legalCacheKeys(subject) { return propertyKeys(subject, 'legal:'); }
async function anchorPoolGet(event, subject) {
  if (compAi && compAi.isFreshRun()) return []; /* p0-17 Comp AI fresh retry: bypass cached copies */
  const store = compsCacheStore(event); if (!store) return [];
  /* Persisted keys first, legacy same-day keys as fallback seed. */
  const keys = anchorPoolKeys(subject).concat(compsCacheKeys(subject).map(k => 'anchors:' + k));
  let pooled = [];
  for (const k of keys) {
    try { const v = await store.get(k, { type: 'json' }); if (v && Array.isArray(v.anchors) && (!v.subjectAddress || cachedSubjectMatches({ address: v.subjectAddress }, subject))) pooled = mergeAnchorPool([{ best3: pooled }, { best3: v.anchors }]); } catch (e) {}
  }
  return pooled;
}
async function anchorPoolSet(event, subject, anchors) {
  const store = compsCacheStore(event); if (!store || !anchors || !anchors.length) return false;
  /* Round3: adjudicated excluded/distressed rows never persist as
     anchors — pooled poison re-anchored later runs flag-free. */
  anchors = anchors.filter(a => a && !a.excluded && !a.distressed);
  if (!anchors.length) return false;
  /* B2 pools: evidence status is recomputed server-side on every
     pooled anchor — a carried/client-asserted verified flag is
     overwritten, never trusted. Unverified pool anchors remain
     screen context; they cannot mint a trusted headline. */
  anchors = anchors.map(a => Object.assign({}, a,
    { evidenceVerified: auditSaleEvidence(a).verified }));
  const prior = await anchorPoolGet(event, subject);
  const merged = mergeAnchorPool([{ best3: prior }, { best3: anchors }])
    .map(a => Object.assign({}, a, { evidenceVerified: auditSaleEvidence(a).verified }));
  let ok = false;
  for (const k of anchorPoolKeys(subject)) {
    try { await store.setJSON(k, { anchors: merged, subjectAddress: (subject && subject.address) || null, cachedAt: Date.now() }); ok = true; } catch (e) {}
  }
  await marketPoolWrite(event, merged); /* round8 owned market pool */
  return ok;
}
/* MARKET ANCHOR POOL (round8 owned/free): every verified anchor
   also pools by its ZIP + city-state, so a FRESH house with no fed
   sales and Gemini credits exhausted still prices off verified
   nearby sales Troy's own system already proved — labeled widened
   close-match, never invented, never stamped. Backfill scans the
   persisted per-property pools/headlines once (bounded). */
function anchorMarketKeys(a) {
  const addr = String((a && a.address) || '');
  const zip = (addr.match(/\b(\d{5})(?:-\d{4})?\b/) || [])[1];
  const cs = parseCityState(addr);
  const city = cs.city;
  const st = cs.state;
  const keys = [];
  if (zip) keys.push('market:zip:' + zip);
  if (city && st) keys.push('market:city:' + city + '-' + st);
  /* Dec 23: county pool — rural Beaufort towns (Chocowinity/Bath/
     Belhaven) share one county evidence pool instead of splitting
     into thin zip/city pools that price nothing. Widened/labeled. */
  const county = countyForCityZip(city, st, zip);
  if (county && st) keys.push('market:county:' + county + '-' + st);
  return keys;
}
function subjectMarketKeys(subject) {
  return anchorMarketKeys({ address: subject && subject.address });
}
async function marketPoolWrite(event, anchors) {
  const store = compsCacheStore(event); if (!store || !anchors || !anchors.length) return;
  const byKey = new Map();
  for (const a of anchors) for (const k of anchorMarketKeys(a)) {
    if (!byKey.has(k)) byKey.set(k, []);
    byKey.get(k).push(a);
  }
  for (const [k, list] of byKey) {
    try {
      const prior = await store.get(k, { type: 'json' }).catch(() => null);
      const merged = mergeAnchorPool([{ best3: (prior && prior.anchors) || [] }, { best3: list }]).slice(-120)
        .map(a => Object.assign({}, a, { evidenceVerified: auditSaleEvidence(a).verified }));
      await store.setJSON(k, { anchors: merged, cachedAt: Date.now() });
    } catch (e) {}
  }
}
/* Round9 pool differentiation: same-ZIP pool priced EVERY fresh
   Birmingham house at the identical lowest anchor ($114,900 live x4).
   Pool anchors are adjusted to THIS subject before pricing: sqft
   ($/sqft blend, capped), bed/bath steps, then reconciled toward
   the subject's own county appraised value when that is lower
   (geometric mean of the two indications — sales pool + county —
   labeled, conservative, never raises above the pool read). */
function adjustPoolAnchor(subject, a) {
  let amt = +a.amount || 0; const notes = [];
  if (subject && subject.sqft > 0 && a.sqft > 0 && Math.abs(a.sqft - subject.sqft) > 0.05 * subject.sqft) {
    const ppsfImplied = (amt / a.sqft) * subject.sqft;
    const blended = 0.5 * amt + 0.5 * ppsfImplied;
    const capped = Math.max(0.65 * amt, Math.min(1.35 * amt, blended));
    notes.push('sqft ' + a.sqft + '\u2192' + subject.sqft + ' adj');
    amt = capped;
  }
  if (subject && subject.beds != null && a.beds != null && Number(subject.beds) !== Number(a.beds)) {
    const d = Math.max(-2, Math.min(2, Number(subject.beds) - Number(a.beds)));
    amt *= (1 + 0.04 * d); notes.push((d > 0 ? '+' : '') + d + 'bd adj');
  }
  if (subject && subject.baths != null && a.baths != null && Number(subject.baths) !== Number(a.baths)) {
    const d = Math.max(-2, Math.min(2, Number(subject.baths) - Number(a.baths)));
    amt *= (1 + 0.03 * d); notes.push((d > 0 ? '+' : '') + d + 'ba adj');
  }
  return { amount: Math.round(amt), notes };
}
function adjustPoolRead(subject, det, appraisedValue, county) {
  if (!det || !(det.arv > 0) || !Array.isArray(det.best3) || !det.best3.length) return det;
  /* Round10: adjustment ALWAYS applied + displayed. Live round9
     Pauline/Marlow/Elizabeth priced identical $114,900 with no adj
     labels because subject specs were missing, county appraised
     never arrived (pre-appraised cache), and no-notes returned the
     raw det unannotated. Now: specs adj, else county-appraised
     geometric reconciliation (either direction when specs missing,
     capped +15% upward, never above pool when specs known), else
     explicit adjusted-check label on every anchor. */
  const appraised = appraisedValue > 0 ? appraisedValue
    : (county && county.appraisedImprovement > 0)
      ? county.appraisedImprovement + (county.appraisedLand || 0) : null;
  const specsKnown = !!(subject && (subject.sqft > 0 || subject.beds != null || subject.baths != null));
  const adj0 = det.best3.map(a => {
    const r = adjustPoolAnchor(subject, a);
    return { a, r };
  });
  const rawArv = weightedP40(adj0.map(x => ({ amount: x.r.amount, beds: x.a.beds, baths: x.a.baths, sqft: x.a.sqft, date: x.a.date, distance: x.a.distance })), subject);
  let arv = rawArv; const notes = [];
  if (adj0.some(x => x.r.amount !== x.a.amount)) notes.push('sqft/bed/bath-adjusted to this house');
  /* Round4 Hillside live $22,075: county appraised ~$3.1k (land/
     partial record) geometric-reconciled $156k selected anchors to
     distressed money and manufactured adjustedAmount at 0.15x
     AFTER the round3 ingest discard. County appraised is not
     market value: it may only nudge inside a sane band vs the
     verified-sale read (0.25-1.5x; Birmingham county reads ~0.44x
     sales legitimately, Hillside poison was 0.02x) and never
     below 0.65x the sale read. Outside the band it is a
     partial/wrong record — ignored, labeled, sales stand. */
  const appraisedSane = appraised > 0 && rawArv > 0 &&
    appraised >= 0.25 * rawArv && appraised <= 1.5 * rawArv;
  if (appraised > 0 && !appraisedSane)
    notes.push('county appraised $' + Math.round(appraised).toLocaleString() +
      ' outside sane band vs selected anchors — not used, reported amounts stand');
  /* r7: county appraised is tax value, not market — when subject
     specs are known it must never drag a verified-sale read
     (Charlie live $80,221 = sqrt($105,813 x $60,819) only when the
     legal cache happened to hit; local legal timeout gave $105,813).
     Appraised reconciles ONLY as identical-pool differentiation
     when specs are missing (825). Deterministic either way. */
  if (appraisedSane && appraised < arv && !specsKnown) {
    arv = Math.max(Math.round(Math.sqrt(arv * appraised)), Math.round(rawArv * 0.65));
    notes.push('reconciled toward county appraised $' + Math.round(appraised).toLocaleString());
  } else if (appraisedSane && appraised > arv && !specsKnown) {
    arv = Math.min(Math.round(Math.sqrt(arv * appraised)), Math.round(rawArv * 1.15));
    notes.push('specs unavailable — reconciled toward county appraised $' + Math.round(appraised).toLocaleString() + ' (geometric, capped)');
  }
  if (!notes.length) notes.push('IDENTICAL-POOL RISK — no differentiation input (subject specs/county appraised unavailable); raw pool anchor (sale unverified unless source record shown), may match other houses in this ZIP');
  const scale = rawArv > 0 ? arv / rawArv : 1;
  const adj = adj0.map(({a, r}) => {
    /* Round4: adjustedAmount manufactured here must obey the same
       0.5-1.5x sale-price band as fed rows — outside it, raw sale. */
    let adjustedAmount = Math.round(r.amount * scale);
    if (!(adjustedAmount >= 0.5 * a.amount && adjustedAmount <= 1.5 * a.amount))
      adjustedAmount = Math.round(a.amount);
    const adjNotes = r.notes.concat(scale !== 1 ? ['county-appraised reconciliation'] : [])
      .concat(!specsKnown && !(appraised > 0) ? ['IDENTICAL-POOL RISK: no differentiation input'] : []);
    return Object.assign({}, a, { adjustedAmount, adjustmentNotes: adjNotes,
      why: (a.why || 'selected anchor — reported amount, sale unverified unless source record shown') + ' \u2014 pool-adjusted to subject (' +
        (adjNotes.length ? adjNotes.join(', ') : notes.join('; ')) + ')' });
  });
  const amts = adj.map(a => a.adjustedAmount).sort((x, y) => x - y);
  /* Round4: headline inside its own anchor range, always. Range is
     the adjusted anchor span; arv clamped into it. */
  arv = Math.max(amts[0], Math.min(amts[amts.length - 1], arv));
  return Object.assign({}, det, { arv, arvLow: amts[0], identicalPoolRisk: !specsKnown && !(appraised > 0), differentiationInput: specsKnown ? 'subject specs' : (appraisedSane ? 'county appraised' : null),
    arvHigh: amts[amts.length - 1], best3: adj, poolAdjusted: true,
    countyAppraisedValue: appraised || null,
    basis: (det.basis || 'market pool anchors') + ' \u2014 ' + notes.join('; ') +
      ', LOW close-match, NOT stamped',
    verify: (det.verify || []).concat(['Pool read adjusted to this subject (' +
      notes.join('; ') + ') \u2014 not the raw ZIP anchor; LOW, NOT stamped, hand-check.']) });
}
async function marketPoolGet(event, subject, scope) {
  const store = compsCacheStore(event); if (!store) return [];
  const keys = subjectMarketKeys(subject).filter(k => scope === 'zip' ? k.startsWith('market:zip:')
    : scope === 'county' ? k.startsWith('market:county:') : k.startsWith('market:city:'));
  let pooled = [];
  for (const k of keys) {
    try { const v = await store.get(k, { type: 'json' });
      if (v && Array.isArray(v.anchors)) pooled = mergeAnchorPool([{ best3: pooled }, { best3: v.anchors }]); } catch (e) {}
  }
  /* ZIP can span cities: a same-ZIP anchor from another city never
     prices this house. City/state must match when both known. */
  const subjCs = parseCityState(subject && subject.address);
  const subjCounty = countyForCityZip(subjCs.city, subjCs.state,
    ((String((subject && subject.address) || '').match(/\b(\d{5})(?:-\d{4})?\b/) || [])[1] || ''));
  const cityOk = (a) => { const c = parseCityState(a && a.address);
    if (subjCs.state && c.state && subjCs.state !== c.state) return false;
    if (scope === 'county') { /* widened county pool: same county, any town in it */
      const az = ((String((a && a.address) || '').match(/\b(\d{5})(?:-\d{4})?\b/) || [])[1] || '');
      const ac = countyForCityZip(c.city, c.state, az);
      return !!(subjCounty && ac && ac === subjCounty);
    }
    return !(subjCs.city && c.city && subjCs.city !== c.city); };
  pooled = pooled.filter(cityOk);
  if (pooled.length || typeof store.list !== 'function') return pooled;
  /* Backfill: anchors verified before round8 live only in
     per-property pools/headlines. Bounded scan, matching scope
     only, then written to the market pool for next time. */
  try {
    const wantZip = scope === 'zip' ? (subjectMarketKeys(subject).find(k => k.startsWith('market:zip:')) || '').slice(11) : '';
    const wantCity = scope === 'city' ? (subjectMarketKeys(subject).find(k => k.startsWith('market:city:')) || '') : '';
    const wantCounty = scope === 'county' ? (subjectMarketKeys(subject).find(k => k.startsWith('market:county:')) || '') : '';
    const listed = await store.list({ prefix: 'anchors:' }).catch(() => null);
    const hListed = await store.list({ prefix: 'headline:' }).catch(() => null);
    const keysAll = (((listed && listed.blobs) || []).concat((hListed && hListed.blobs) || []))
      .map(b => b && b.key).filter(Boolean).slice(0, 400);
    for (const k of keysAll) {
      try {
        const v = await store.get(k, { type: 'json' });
        const anchors = (v && (v.anchors || v.best3)) || [];
        for (const a of anchors) {
          const mk = anchorMarketKeys(a);
          if ((wantZip && mk.includes('market:zip:' + wantZip)) || (wantCity && mk.includes(wantCity)) || (wantCounty && mk.includes(wantCounty)))
            if (cityOk(a)) pooled = mergeAnchorPool([{ best3: pooled }, { best3: [a] }]);
        }
      } catch (e) {}
    }
    if (pooled.length) await marketPoolWrite(event, pooled);
  } catch (e) {}
  return pooled;
}
/* HEADLINE LOCK (Dec 17 round 3, Troy: system must be right, take
   time properly). Established verified/prior/deal-room ARV is
   persisted per property and CANNOT be overwritten/flipped by a
   fresh widened/thin/Gemini set or a materially different anchor
   roll. Supersede only: (a) Troy's explicit edit, or (b) a
   stronger EXACT 3-anchor close set (exact bed/bath, sqft ±20%
   proven, not widened area/time, <=6 mo, tight cluster) landing
   within 3% of the headline — documented in verify/basis.
   Anything else: headline money stands, fresh set is screen-only
   context, doNotStamp. Widened/thin/spec-unproven sets never
   stamp, even with no prior headline. */
async function headlineGet(event, subject) {
  if (compAi && compAi.isFreshRun()) return null; /* p0-17 Comp AI fresh retry: bypass cached copies */
  const store = compsCacheStore(event); if (!store) return null;
  for (const k of headlineKeys(subject)) {
    try {
      const v = await store.get(k, { type: 'json' });
      if (v && v.arv > 0 && (!v.subjectAddress || cachedSubjectMatches({ address: v.subjectAddress }, subject))) return v;
    } catch (e) {}
  }
  return null;
}
async function headlineSet(event, subject, rec) {
  /* B2 defense in depth: only a record that would pass
     headlineTrusted on read-back (Troy edit, or exact3 claim with
     evidence-complete anchors) is ever written as a headline. */
  if (!headlineTrusted(rec)) return false;
  const store = compsCacheStore(event); if (!store || !rec || !(rec.arv > 0)) return false;
  const storedRec = Object.assign({}, rec, { subjectAddress: (subject && subject.address) || rec.subjectAddress || null });
  let ok = false;
  for (const k of headlineKeys(subject)) {
    try { await store.setJSON(k, storedRec); ok = true; } catch (e) {}
  }
  return ok;
}
function anchorSetQuality(subject, det) {
  const anchors = (det && det.best3) || [];
  const widened = det && det.tier != null ? det.tier >= 2 : anchors.some(a => a.widenedArea || a.widenedTime); /* tier-stop truth over pass flags */
  const specsKnown = subject && subject.beds != null && subject.baths != null;
  const exact3 = !!(anchors.length >= 3 && specsKnown && !widened && anchors.every(a =>
    Number(a.beds) === Number(subject.beds) && Number(a.baths) === Number(subject.baths) &&
    (!(subject.sqft > 0) || (a.sqft > 0 && Math.abs(a.sqft - subject.sqft) <= 0.25 * subject.sqft)) &&
    a.date && (effectiveNowMs() - Date.parse(a.date + 'T12:00:00Z')) <= 365 * 864e5 &&
    (effectiveNowMs() - Date.parse(a.date + 'T12:00:00Z')) >= -31 * 864e5) &&
    Math.max(...anchors.map(a => a.amount)) <= 1.45 * Math.min(...anchors.map(a => a.amount)));
  return { exact3, widened, specsKnown, anchorCount: anchors.length };
}
/* Round 5 Brenda: deal-room MARKETING $110,000 (rounded) replaced
   deterministic $110,900 on Analyze/Quick Offer. A persisted
   non-rounded deterministic headline outranks a rounded
   marketing/prior number; a non-rounded prior still corrects a
   poisoned rounded headline ($80K). One headline, every surface. */
/* Round6 deterministic seed: Brenda anchors noted live Dec16-17
   (2245 W43 $110,900 etc) — NO source sale records on file, so the
   anchors are unverified context and the ARV is Screen, not
   approved (0033 provenance audit). Marketing/deal-room/saved-edit
   rounded $110,000 poisoned every surface; seed outranks rounded
   headline/prior/room. Troy explicit edit still supersedes (caller). */
const SEED_HEADLINES=[{match:/2224\s+(w|west)\s+44th/,city:/jacksonville/,arv:110900,range:{low:110900,est:110900,high:125000},
 anchors:[{address:'2245 W 43rd St, Jacksonville, FL 32209',amount:110900,date:'2026-05-15',beds:2,baths:1,sqft:868},
 {address:'3316 Marlo St, Jacksonville, FL 32209',amount:125000,date:'2026-09-16',beds:2,baths:1,sqft:854},
 {address:'1559 W 31st St, Jacksonville, FL 32209',amount:113000,date:'2026-02-11',beds:2,baths:1,sqft:759}],
 source:'seeded headline — Dec 16-17 anchors, source sale records not on file (unverified); Screen ARV — Not Approved — supporting sale evidence unverified'}];
function seedHeadline(subject){const a=String((subject&&subject.address)||subject||'').toLowerCase();
 const s=SEED_HEADLINES.find(x=>x.match.test(a)&&x.city.test(a));return s?Object.assign({},s,{seeded:true}):null;}
/* Round11: pool-derived headlines (owned market-pool / widened
   close-match, NOT exact-anchor established) were persisted and
   headline-locked, so Pauline/Marlow/Elizabeth/Apasra all held the
   identical raw $114,900 pool anchor live round10 and adjustment
   never ran. Pool reads are screen-only close-match — they must
   NEVER become the established headline. Invalidate + recompute
   adjusted every run; exact3/Troy-edit/deal-room headlines stand. */
const TRUSTED_PROVENANCE = ['exact3','troy-edit','seed-exact3','documented-exact-supersede'];
function trustedProvenance(p) { return TRUSTED_PROVENANCE.indexOf(String(p || '')) >= 0; }
/* 0033 B2 legacy trust: pre-0033 'exact3' meant anchor QUALITY only
   (exact bed/bath/sqft), never sale-evidence. A stored label —
   provenance exact3/seed-exact3/documented-exact-supersede, the
   exact3:true flag, or seeded-exact/documented source text — is
   NEVER trusted alone anymore: the stored anchors are re-audited
   and verified exact3 stands only when all 3 pass
   auditSaleEvidence. Troy explicit edit is distinguishable
   (provenance 'troy-edit' or its source stamp) and stands.
   Untrusted legacy records are retained in the store untouched —
   historical/unverified, they simply stop locking new results. */
/* Distinct verified-selected recount: duplicates of one sale, the
   subject itself, and any unverified selected row never count toward
   a verified exact set (slice(0,3) used to hide a 4th unverified row
   and 3 copies of one verified sale passed as an exact set). */
function verifiedSelectedDistinct(anchors, subjectAddr) {
  if (!Array.isArray(anchors)) return 0;
  const subjKey = subjectAddr ? auditAddrKey(subjectAddr) : '';
  const seen = new Set(); let n = 0;
  anchors.forEach(a => {
    if (!a || !a.address || !auditSaleEvidence(a).verified) return;
    const k = auditAddrKey(a.address);
    if (!k || k === subjKey || seen.has(k)) return;
    seen.add(k); n++;
  });
  return n;
}
function distinctAnchors(anchors, subjectAddr) {
  const subjKey = subjectAddr ? auditAddrKey(subjectAddr) : '';
  const seen = new Set(), out = [];
  (anchors || []).forEach(a => {
    if (!a || !a.address) return;
    const k = auditAddrKey(a.address);
    if (!k || k === subjKey || seen.has(k)) return;
    seen.add(k); out.push(a);
  });
  return out;
}
function exact3EvidenceComplete(anchors, subjectAddr) {
  /* P1: actual sale date required — dateless anchor never stamps. */
  return Array.isArray(anchors) && anchors.length >= 3 &&
    anchors.every(a => a && a.date && auditSaleEvidence(a).verified) &&
    verifiedSelectedDistinct(anchors, subjectAddr) >= 3;
}
function isTroyEditRecord(rec) {
  return !!rec && (rec.provenance === 'troy-edit' ||
    /troy explicit edit/i.test(String(rec.source || '')));
}
function headlineTrusted(rec) {
  /* P0+B2: headline ONLY Troy explicit edit, or an exact3 claim
     whose stored anchors re-pass the sale-evidence audit.
     Thin/pool/close-match/appraised/prior records never headline,
     whatever source text they carry. */
  if (!rec || !(rec.arv > 0)) return false;
  /* r13: manual/troy-edit label is an assertion, not sold evidence.
     It locks only when its anchors re-pass verified-sold audit. */
  if (isTroyEditRecord(rec)) return exact3EvidenceComplete(rec.anchors, rec.subjectAddress || rec.subject || null);
  const claimsExact = trustedProvenance(rec.provenance) || rec.exact3 === true ||
    /seeded exact|documented exact supersede/i.test(String(rec.source || ''));
  if (!claimsExact) return false;
  return exact3EvidenceComplete(rec.anchors, rec.subjectAddress || rec.subject || null);
}
/* A client/room provenance CLAIM is trusted only as Troy edit, or
   exact3/documented-supersede WITH anchors that re-pass the audit
   server-side. seed-exact3 is never a client claim — the 2224 seed
   stands only via the server seedHeadline path, Screen-labeled. */
function provenanceClaimTrusted(provenance, anchors, subjectAddr) {
  if (provenance === 'troy-edit') return exact3EvidenceComplete(anchors, subjectAddr);
  if (provenance === 'exact3' || provenance === 'documented-exact-supersede')
    return exact3EvidenceComplete(anchors, subjectAddr);
  return false;
}
function historicalHeadline(rec) {
  if (!rec || !(rec.arv > 0) || headlineTrusted(rec)) return null;
  return { arv: Math.round(rec.arv), provenance: rec.provenance || null,
    exact3: rec.exact3 === true, historical: true, unverified: true, trusted: false,
    label: 'historical/unverified headline — retained for record, does not lock the current result',
    source: rec.source || null, establishedAt: rec.establishedAt || null,
    updatedAt: rec.updatedAt || null };
}
function isPoolDerivedHeadline(rec) {
  if (!rec || !(rec.arv > 0) || rec.exact3) return false;
  if (rec.poolDerived || rec.ownedFallback || rec.poolAdjusted) return true;
  const src = String(rec.source || rec.basis || '');
  return /market pool|owned fallback|pool-adjusted|widened close-match|county appraised value close-match/i.test(src);
}
function establishedFor(headlineRec, systemArv, room, subject, provenance, systemAnchors) {
  /* P0+B2 provenance: a stored headline locks only when
     headlineTrusted re-audits its anchors (or Troy edit). A
     client-asserted systemArvProvenance NEVER independently earns
     server trust — exact3/documented claims must carry anchors
     that re-pass auditSaleEvidence here, seed-exact3 claims are
     dropped (seed stands only via seedHeadline, Screen-labeled),
     troy-edit stands distinguishable. Browser/contact/
     localStorage/pool/thin priors are untrusted re-entry. */
  const seed = seedHeadline(subject);
  if (seed && !(headlineRec && headlineTrusted(headlineRec) &&
      isTroyEditRecord(headlineRec) &&
      Math.round(headlineRec.arv) !== seed.arv)) return seed;
  if (headlineRec && headlineTrusted(headlineRec)) return headlineRec;
  if (systemArv > 0 && provenanceClaimTrusted(provenance, systemAnchors, subject && subject.address))
    return { arv: Math.round(systemArv), provenance,
      anchors: provenance === 'troy-edit' ? (systemAnchors || []) : distinctAnchors(systemAnchors, subject && subject.address).slice(0, 3),
      source: provenance === 'troy-edit' ? 'Troy explicit edit'
        : 'evidence-verified exact3 prior (anchors re-audited server-side)' };
  if (room && num(room.arv) > 0 &&
      provenanceClaimTrusted(room.arvProvenance, room.anchors || room.best3, subject && subject.address))
    return { arv: Math.round(num(room.arv)), provenance: room.arvProvenance,
      anchors: distinctAnchors(room.anchors || room.best3 || [], subject && subject.address).slice(0, 3),
      source: room.arvProvenance === 'troy-edit' ? 'Troy explicit edit'
        : 'deal-room evidence-verified exact3 ARV (anchors re-audited server-side)' };
  return null;
}
function applyHeadlineLock(subject, det, established) {
  if (!det || !(det.arv > 0)) return det;
  const q = anchorSetQuality(subject, det);
  det.widened = q.widened; det.exactSet = q.exact3;
  /* LEGACY-LOCK RELEASE (defense in depth at the lock itself, not
     only in establishedFor): an established record locks ONLY as a
     Troy explicit edit, the 2224 seed on its own subject (Screen),
     or an exact3 claim whose anchors re-pass the sale-evidence audit
     as >=3 distinct non-subject sales. A legacy/provenance-only/
     historical record is retained marked historical/unverified and
     RELEASED — it never holds the fresh result. */
  const seedEst = seedHeadline(subject);
  const seedEstablished = !!(established && seedEst &&
    Math.round(established.arv) === seedEst.arv);
  if (established && established.arv > 0 && !seedEstablished &&
      !exact3EvidenceComplete(established.anchors, subject && subject.address)) {
    det.historicalHeadline = historicalHeadline(established) || {
      arv: Math.round(established.arv), provenance: established.provenance || null,
      historical: true, unverified: true, trusted: false,
      label: 'historical/unverified headline — retained for record, does not lock the current result',
      source: established.source || null };
    det.verify = (det.verify || []).concat(['Legacy headline $' +
      Math.round(established.arv).toLocaleString() +
      ' released: no Troy edit and its anchors do not re-pass the sale-evidence audit — historical/unverified, does not lock the current result.']);
    established = null;
  }
  if (!established || !(established.arv > 0)) {
    /* No headline yet: only a proven exact 3-anchor set stamps.
       Widened/thin/spec-unproven = screen-only, labeled. */
    if (!q.exact3 && !det.doNotStamp) {
      det.doNotStamp = true;
      det.basis = (det.basis || 'selected anchors') + ' — screen-only (' +
        (q.widened ? 'widened set' : !q.specsKnown ? 'subject bed/bath/sqft not proven exact' : 'not an exact close set') +
        '), NOT stamped; money stamps only on an exact 3-anchor close set';
      det.verify = (det.verify || []).concat(['Screen-only read — NOT stamped. Money stamps only on an exact 3-anchor close set (exact bed/bath, sqft ±20%, not widened).']);
    }
    return det;
  }
  const est = Math.round(established.arv);
  if (Math.round(det.arv) === est) { det.headlineArv = est; return det; }
  const change = Math.abs(det.arv - est) / est;
  const estAddrs = new Set((established.anchors || []).map(a => streetKey(a.address)));
  const sameEvidence = estAddrs.size >= 3 && (det.best3 || []).length >= 3 &&
    det.best3.every(a => estAddrs.has(streetKey(a.address)));
  /* Exact-spec quality alone never supersedes: the fresh set must
     also be >=3 distinct evidence-verified non-subject sales. The
     2224 seed (Screen) is never superseded by a comp set — only a
     Troy explicit edit moves it (establishedFor). */
  if (q.exact3 && !seedEstablished && !det.thin && !det.doNotStamp && !sameEvidence &&
      exact3EvidenceComplete(det.best3, subject && subject.address)) { /* P0: fresh verified exact3 is headline-grade; documented supersede, >2% move explained in verify */
    det.supersededHeadline = { from: est, to: Math.round(det.arv),
      reason: 'fresh exact 3-anchor set supersedes established headline' + (change > 0.02 ? ' (move >2% — exact set documented)' : '') };
    det.verify = (det.verify || []).concat(['Headline superseded $' + est.toLocaleString() + ' -> $' +
      Math.round(det.arv).toLocaleString() + ': fresh exact 3-anchor set — documented supersede' + (change > 0.02 ? ', move >2% explained by exact set' : '') + '.']);
    return det;
  }
  /* Hold: established headline money stands on every surface. */
  det.freshArv = Math.round(det.arv);
  det.headlineArv = est; det.headlineHeld = true;
  det.arv = est; det.arvLow = est; det.arvHigh = est;
  det.thin = true; det.doNotStamp = true; det.confidence = 'low';
  det.basis = 'headline lock — established ARV $' + est.toLocaleString() +
    ' stands; fresh $' + det.freshArv.toLocaleString() + ' set is screen-only context, NOT stamped (' +
    (q.widened ? 'widened set never overrides' : change > 0.03 ? 'material change vs established headline' : 'not a stronger exact close set') +
    '; supersede needs Troy edit or fresh exact 3-anchor set)';
  det.verify = (det.verify || []).concat(['Headline lock: established ARV $' + est.toLocaleString() +
    ' stands — fresh $' + det.freshArv.toLocaleString() + ' read did NOT supersede/stamp. Hand-check before offering; Troy edit or fresh exact 3-anchor set required to move the headline.']);
  det.best3 = (det.best3 || []).map(a => Object.assign({}, a,
    { why: (a.why || 'selected anchor — reported amount, sale unverified unless source record shown') + ' — fresh set, did not supersede headline' }));
  return det;
}
/* LISTING CACHE (Dec 15): listing line varied run to run (521
   listed PASS MLS#591387 one run, not-checked next). First gated
   result wins same ET day, every surface identical. */
function listingCacheKeys(subject) { return compsCacheKeys(subject).map(k => 'listing:' + k); }
async function listingCacheGet(event, subject) {
  const store = compsCacheStore(event); if (!store) return null;
  for (const k of listingCacheKeys(subject)) {
    try { const v = await store.get(k, { type: 'json' }); if (v && v.listing) return v; } catch (e) {}
  }
  /* Dec 25 live 2224: Dec 24 proven LISTED (Active $90,000 MLS
     2127173) vanished next day into not-checked because listing
     keys are day-bound and listing legs are credit-depleted.
     A proven LISTED (exact address+price/MLS/source) carries up
     to 7 days until a fresh gated read replaces it; not-checked/
     no-listing NEVER carries (never fake-clear, never stale-clear). */
  for (let d = 1; d <= 7; d++) {
    for (const k of compsCacheKeys(subject, Date.now() - d * 86400000).map(x => 'listing:' + x)) {
      try { const v = await store.get(k, { type: 'json' });
        if (v && v.listing && (v.listing.listed === true || v.listing.status === 'listed')) return v;
      } catch (e) {}
    }
  }
  return null;
}
async function listingCacheSet(event, subject, payload) {
  const store = compsCacheStore(event); if (!store) return false;
  if (await listingCacheGet(event, subject)) return false;
  let ok = false;
  for (const k of listingCacheKeys(subject)) { try { await store.setJSON(k, payload); ok = true; } catch (e) {} }
  return ok;
}
function widenPrompt(subject) {
  const s = subject || {};
  return [
    'Use Google Search: recorded RENOVATED retail SOLD sales near ' + s.address + ' — widen TIME to 12 months and RADIUS to same city/county within ~3 miles (adjacent ZIP in the SAME city allowed, labeled widened; never a different city or better neighborhood), exact bed/bath, sqft ±20%. Only sales found with source page; never invent. Each anchor address MUST include city, state, ZIP and carry date,beds,baths,sqft,source,sourceUrl or code rejects it.',
    (s.beds != null || s.baths != null) ? 'Subject: ' + (s.beds != null ? s.beds : '?') + ' bed / ' + (s.baths != null ? s.baths : '?') + ' bath' + (s.sqft ? ', ' + s.sqft + ' sqft' : '') : '',
    'You MUST return best3 anchors: 3 renovated retail sold comps (name bed/bath + renovated condition in why). Exclude subject itself, distressed/fixer/as-is, high outliers. CONSERVATIVE: ARV lower-middle of cluster, never top comp alone, LOW confidence.',
    'Reply ONLY this JSON, SHORT: {"arv":<number>,"arvLow":<number>,"arvHigh":<number>,"confidence":"low","best3":[{"address":"...","amount":<number>,"date":"YYYY-MM-DD","beds":<n>,"baths":<n>,"sqft":<n>,"source":"...","sourceUrl":"https://...","why":"renovated, short"}],"excluded":[],"basis":"mixed","distressedRead":"","unsafe":"","verify":[],"read":"one sentence, widened search labeled","isLot":false}',
  ].filter(Boolean).join('\n');
}


/* DETERMINISTIC FINAL (Dec 15): Gemini never invents ARV/anchors.
   Anchors ONLY verified fed sales (Realie) or ATTOM sales comps when
   ATTOM_API_KEY env exists in Netlify (absent Dec 15 — key lives only
   in Muse connector, cannot wire server-side until Troy adds env).
   Canonical facts/prior from deal-room record win over surface facts
   (Dashboard 3/2/1248 vs Conversations 2/1/888; poisoned prior $88K).
   No 3 verified anchors = honest thin, headline prior/deal-room ARV,
   doNotStamp, thin state cached v4 identical every surface/repeat. */
function anchorWeight(subject, a) {
  /* Similarity weight: distance, age, GLA, bed/bath closeness.
     Stable, order-independent. */
  let w = 1;
  if (a.distance != null) w *= 1 / (1 + Number(a.distance));
  else w *= 1 / 3;
  if (a.date) { const mo = Math.max(0, (effectiveNowMs() - Date.parse(a.date)) / (30.44 * 864e5)); w *= 1 / (1 + mo / 12); }
  if (subject && subject.sqft > 0) w *= (a.sqft > 0) ? (1 / (1 + Math.abs(a.sqft - subject.sqft) / subject.sqft)) : (1 / 1.4);
  if (subject && subject.beds != null) w *= (a.beds != null) ? (1 / (1 + 0.5 * Math.abs(Number(a.beds) - Number(subject.beds)))) : (1 / 1.75);
  if (subject && subject.baths != null) w *= (a.baths != null) ? (1 / (1 + 0.5 * Math.abs(Number(a.baths) - Number(subject.baths)))) : (1 / 1.75);
  return w;
}
function weightedP40(anchors, subject) {
  /* P0 reconciliation: weighted 40th percentile of adjusted
     prices, clamped in-range. Not lowest anchor, not average.
     Deterministic: sort amount, then address tie-break. */
  const rows = (anchors || []).map(a => ({ amt: Math.round(+((a.adjustedAmount != null && +a.amount > 0 &&
      a.adjustedAmount >= 0.5 * a.amount && a.adjustedAmount <= 1.5 * a.amount)
      ? a.adjustedAmount : a.amount) || 0), /* round4: poisoned adjusted never prices */
      w: anchorWeight(subject, a), addr: String(a.address || '') }))
    .filter(r => r.amt > 0).sort((x, y) => (x.amt - y.amt) || x.addr.localeCompare(y.addr));
  if (!rows.length) return null;
  const total = rows.reduce((t, r) => t + r.w, 0);
  let cum = 0;
  for (const r of rows) { cum += r.w; if (cum / total >= 0.40) return Math.max(rows[0].amt, Math.min(rows[rows.length - 1].amt, r.amt)); }
  return rows[rows.length - 1].amt;
}
const COMP_TIERS = [
  { tier: 0, label: 'T0 ≤0.5mi/6mo exact GLA±15%', maxDist: 0.5, maxMonths: 6, bedTol: 0, bathTol: 0, sqftTol: 0.15 },
  { tier: 1, label: 'T1 ≤1mi/12mo exact GLA±20%', maxDist: 1, maxMonths: 12, bedTol: 0, bathTol: 0, sqftTol: 0.20 },
  { tier: 2, label: 'T2 ≤2mi/12mo bed±1 bath exact GLA±25%', maxDist: 2, maxMonths: 12, bedTol: 1, bathTol: 0, sqftTol: 0.25 },
  { tier: 3, label: 'T3 ≤3mi/18mo bed/bath±1 GLA±30%', maxDist: 3, maxMonths: 18, bedTol: 1, bathTol: 1, sqftTol: 0.30 },
  { tier: 4, label: 'T4 ≤5mi/24mo GLA±40% LOW', maxDist: 5, maxMonths: 24, bedTol: 1, bathTol: 1, sqftTol: 0.40 },
];
function tierAnchors(subject, fed, t, ppsf, now) {
  return fed.filter(r => {
    /* r5: county deed anchors carry no bed/bath — audit-verified
       recorded sales must not be tier-filtered out for missing specs
       (spec-unproven, solidExact stays false, never exact-stamped).
       Dec 23 flip fix (Busac $140K->$213K): missing specs used to
       PASS the exact tiers, so how many anchors happened to get
       bed/bath enrichment that run decided which set locked T0/T1
       and the ARV flipped run to run. Exact tiers (T0/T1) now
       require PROVEN exact specs/GLA/distance; spec-unproven
       verified sales still price in widened tiers (T2+, labeled
       Screen) — enrichment can only promote a sale into exact,
       never silently reprice an exact lock it was never part of. */
    const _evOk = auditSaleEvidence(r).verified;
    const _exactTier = t.tier <= 1;
    if (subject.beds != null && ((r.beds == null && (!_evOk || _exactTier)) || (r.beds != null && Math.abs(Number(r.beds) - Number(subject.beds)) > t.bedTol))) return false;
    if (subject.baths != null && ((r.baths == null && (!_evOk || _exactTier)) || (r.baths != null && Math.abs(Number(r.baths) - Number(subject.baths)) > t.bathTol))) return false;
    if (subject.sqft && ((!(r.sqft > 0) && _exactTier) || (r.sqft && Math.abs(r.sqft - subject.sqft) > t.sqftTol * subject.sqft))) return false;
    if ((r.distance == null && _exactTier) || (r.distance != null && Number(r.distance) > t.maxDist)) return false;
    const tm = r.date ? Date.parse(r.date) : NaN;
    if (!isFinite(tm) || tm > now + 31 * 864e5 || now - tm > t.maxMonths * 30.44 * 864e5) return false;
    if (ppsf > 0 && r.sqft > 0 && r.amount / r.sqft < 0.5 * ppsf) return false;
    if (r.distressed === true || r.excluded === true) return false;
    if (/distress|fixer|as-is|fire|foreclos|auction|low outlier|flagged transfer|non-arm/i.test(String(r.why || r.condition || r.note || r.reason || ''))) return false;
    return true;
  });
}
/* Low-outlier cluster guard: distressed-level sales inside an exact
   tier (or a widened pool) must not tier-stop/lock the read at
   distressed money when a retail cluster exists. Round3 Hillside:
   the old >=4-rows/>=3-kept constraint let an exactly-3 wide-spread
   set ($22,075 / $138,548 / $185,830) lock T1 at the low anchor —
   dropping the low tail to a 2-anchor retail close-match is the
   honest read, never a distressed lock. */
function dropLowOutliers(rows) {
  if (!rows || rows.length < 3) return rows;
  const med = medianNum(rows.map((r) => r.amount));
  if (!(med > 0)) return rows;
  const kept = rows.filter((r) => r.amount >= 0.5 * med);
  return kept.length ? kept : rows;
}
/* Retail-cluster screen (round3 Hillside): a >1.45x gap between
   consecutive sorted sale prices splits distressed/context sales
   from the renovated retail cluster. Keep the larger side; on a
   tie keep the upper side only when the lower side is distressed-
   level (<half the upper median), else keep the lower side
   (conservative, high outlier is context). Tight golden sets
   (spread <=1.45, no gap) pass through untouched. */
function clusterRetail(rows) {
  if (!rows || rows.length < 2) return rows;
  const sorted = rows.slice().sort((a, b) => (a.amount - b.amount) || anchorTie(a, b));
  let gapAt = -1, gapRatio = 1.45;
  for (let i = 1; i < sorted.length; i++) {
    const ratio = sorted[i - 1].amount > 0 ? sorted[i].amount / sorted[i - 1].amount : 0;
    if (ratio > gapRatio) { gapRatio = ratio; gapAt = i; }
  }
  if (gapAt < 0) return rows;
  const lower = sorted.slice(0, gapAt), upper = sorted.slice(gapAt);
  if (upper.length > lower.length) return upper;
  if (lower.length > upper.length) return lower;
  return medianNum(lower.map(r => r.amount)) < 0.5 * medianNum(upper.map(r => r.amount))
    ? upper : lower;
}
function anchorVerifyLine(best3) {
  return 'Anchors: ' + (best3 || []).map(a =>
    a.address + ' $' + Math.round(a.amount).toLocaleString()).join('; ') + '.';
}
/* 0033 CANONICAL AUDIT TRAIL: the live canonical path (this file)
   never built selected/rejected evidence — only the disconnected
   feed engines did, so Hillside/2224 showed "no audit trail" and
   Expand All had no rejected section. Build it here from the exact
   anchors/pool/dropped rows this response used. Honest only:
   missing date/distance/similarity stays null (client labels it
   unavailable); an anchor without verified sold-comp evidence in
   this response is context-only rejected, NEVER a fake verified
   selected sale. No ARV/MAO/LAO math reads this — display/audit
   only, formulas and stamp gates untouched. */
function auditAddrKey(addr) {
  const n = normAddress(addr || '');
  return [n.key, n.city, n.state, n.zip].filter(Boolean).join('|')
    || String(addr || '').toLowerCase().trim();
}
function auditSimilarity(subject, r) {
  if (!subject || !r) return null;
  const bits = [];
  if (subject.beds != null && r.beds != null)
    bits.push(Number(r.beds) === Number(subject.beds) ? 'exact beds' : 'beds ' + r.beds + ' vs subject ' + subject.beds);
  if (subject.baths != null && r.baths != null)
    bits.push(Number(r.baths) === Number(subject.baths) ? 'exact baths' : 'baths ' + r.baths + ' vs subject ' + subject.baths);
  if (subject.sqft > 0 && r.sqft > 0)
    bits.push('sqft ' + Number(r.sqft).toLocaleString() + ' vs subject ' + Number(subject.sqft).toLocaleString()
      + ' (' + Math.round(Math.abs(r.sqft - subject.sqft) / subject.sqft * 100) + '% diff)');
  if (r.distance != null) bits.push(Number(r.distance).toFixed(2) + ' mi');
  return bits.length ? bits.join(' · ') : null;
}
/* EVIDENCE INTEGRITY (0033 review): a date, a source NAME, beds,
   baths and sqft do NOT prove a verified sale. Verified selected
   requires ALL of: property identity (address), actual sold status
   on the record, actual reported sale price > 0, and an identifiable
   source record (named non-generic source PLUS a record reference —
   sourceUrl / sourceRecordId / recordId / parcel / APN / MLS id /
   deed ref). Sale date is shown when available and must not be in
   the future; missing date is labeled unavailable, never invented.
   A 'fed-sale' flag or 'verified sold comp' why-text alone is NOT
   evidence (toBest stamps both on any pool row, seed anchors
   included). Anything short of the rule is Unverified / Context
   only / Needs verification and never counts verified selected. */
const AUDIT_GENERIC_SOURCES = /^(verified feed|gemini live search|canonical.*|seed.*|feed|source|source not recorded|not recorded|unavailable|missing|unknown|n\/a)$/i;
function auditSaleEvidence(r) {
  r = r || {};
  const missing = [];
  if (!r.address) missing.push('property identity');
  else if (!/^\d+\s/.test(String(r.address).trim())) missing.push('property identity (no house number)'); /* Dec 20 30-state: MN "Oxford Street" verified */
  if (!(num(r.amount) > 0)) missing.push('reported sale price');
  const status = String(r.soldStatus || r.saleStatus || r.listingStatus || r.status || '').toLowerCase();
  const cls = saleClassification(r);
  if (cls.nonSold) missing.push('non-sold classification (' + (cls.joined || 'source') + ')');
  /* sold=true is a client assertion, never proof alone: it counts
     only with explicit sold label OR trusted source+ref+date below,
     and never against a conflicting non-sold label. */
  const sold = !cls.nonSold && cls.soldLabel;
  if (!sold && !(r.sold === true && !cls.explicit)) missing.push('actual sold status');
  const sourceName = r.source && !AUDIT_GENERIC_SOURCES.test(String(r.source).trim())
    ? String(r.source).trim() : null;
  const sourceRef = r.sourceRef || r.sourceRecordId || r.recordId || r.parcel || r.apn
    || r.mlsId || r.mlsNumber || r.deedRef || r.sourceUrl || null;
  if (!sourceName) missing.push('identifiable source name');
  else if (!trustedSaleSource(r)) missing.push('trusted sale provenance (county/recorder/MLS/deed/title source)');
  if (!sourceRef) missing.push('source record/reference');
  let date = r.date ? String(r.date).slice(0, 10) : null;
  if (!date) missing.push('actual sale date');
  if (date && !(Date.parse(date + 'T12:00:00Z') <= Date.now() + 864e5)) {
    missing.push('valid sale date (record date is future/invalid)'); date = null;
  }
  return { verified: missing.length === 0, missing, soldStatus: (sold || (r.sold === true && !cls.explicit && missing.length === 0)) ? 'sold' : (status || null),
    sourceName, sourceRef: sourceRef ? String(sourceRef) : null, date };
}

/* Dec 20 NATIONAL SELECTION TRANSPARENCY (explanation only).
   Audit finding: canonical selection scores distance, recency,
   living area and bed/bath (COMP_TIERS + anchorWeight), screens
   distressed condition text and a low-$/sqft tail, and exact
   bed/bath ranks first. Subdivision/neighborhood, year built, lot,
   property type/style and renovation condition are NOT scored by
   this engine, and cleanSale used to drop them at ingest, so the
   audit trail could not even show them. The helpers below surface
   every factor per comp (match/differs/missing + whether selection
   actually scored it), classify evidence so listings / estimates /
   seeds / unverified rows can never read as verified SOLD, and
   explain insufficiency + market context nationally (city/state/ZIP
   from the address itself; rural/urban is never inferred from ZIP;
   no Jacksonville or any-market assumption). NOTHING here feeds
   ARV/MAO/LAO, tiers, weights, thresholds or selection order. */
function compEvidenceClass(r) {
  r = r || {};
  if (auditSaleEvidence(r).verified) return 'verified-sold';
  const status = String(r.soldStatus || r.saleStatus || r.listingStatus || r.status || '').toLowerCase();
  const kind = String(r.valueKind || r.recordType || r.amountKind || r.kind || '').toLowerCase();
  const src = String(r.source || '').toLowerCase();
  const cls = saleClassification(r);
  if (cls.nonSold && /(active|pending|contingent|listed|listing|for sale|asking|list price)/.test(cls.joined))
    return 'listing';
  if (cls.nonSold) return 'estimate';
  if (/seed/.test(kind) || /seed/.test(src)) return 'seed';
  return 'unverified';
}
const COMP_EVIDENCE_LABEL = {
  'verified-sold': 'Verified SOLD comp',
  listing: 'Listing — not a sold comp, never a verified-sale substitute',
  estimate: 'Estimate/appraised value — not a sale, never a verified-sale substitute',
  seed: 'Seed/headline anchor — source sale record not on file, never a verified-sale substitute',
  unverified: 'Unverified — needs verification, never a verified-sale substitute',
};
function compFactorBreakdown(subject, r, poolMedianPpsf) {
  subject = subject || {}; r = r || {};
  const F = [];
  const add = (factor, status, subj, comp, detail, scored, scoringNote) =>
    F.push({ factor, status, subject: subj != null ? subj : null, comp: comp != null ? comp : null,
      detail, scoredInSelection: !!scored, scoringNote });
  const txt = (v) => (v != null && String(v).trim() !== '') ? String(v).trim() : null;
  const sameTxt = (a, b) => a && b && a.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
    === b.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  /* subdivision / neighborhood — shown, NOT scored (gap, labeled) */
  const sSub = txt(subject.subdivision) || txt(subject.neighborhood);
  const cSub = txt(r.subdivision) || txt(r.neighborhood);
  add('subdivision/neighborhood',
    !sSub || !cSub ? 'missing' : (sameTxt(sSub, cSub) ? 'match' : 'differs'), sSub, cSub,
    !cSub ? 'missing — subdivision/neighborhood not on comp record'
      : !sSub ? 'missing — subdivision/neighborhood not on subject record'
      : sameTxt(sSub, cSub) ? 'same subdivision/neighborhood as subject'
      : 'different subdivision/neighborhood (' + cSub + ' vs subject ' + sSub + ')',
    false, 'not scored by canonical selection — distance/ZIP tiers are the location screen; shown so a cross-neighborhood comp is visible');
  /* distance — scored (tier cap + weight) */
  const dist = num(r.distance);
  add('distance', dist == null ? 'missing' : (dist <= 0.5 ? 'close' : dist <= 1 ? 'close' : dist <= 3 ? 'differs' : 'differs'),
    null, dist,
    dist == null ? 'missing — distance not on comp record (tier screen cannot verify proximity)'
      : dist.toFixed(2) + ' mi from subject' + (dist <= 0.5 ? ' (inside T0 0.5mi)' : dist <= 1 ? ' (inside T1 1mi)'
        : dist <= 3 ? ' (widened-tier distance)' : ' (outside T3 3mi — widened/context only)'),
    true, 'scored: COMP_TIERS distance caps + anchorWeight 1/(1+mi)');
  /* recency — scored (tier months + weight) */
  const tm = r.date ? Date.parse(r.date) : NaN;
  const months = isFinite(tm) ? Math.max(0, (Date.now() - tm) / (30.44 * 864e5)) : null;
  add('recency', months == null ? 'missing' : (months <= 6 ? 'close' : months <= 12 ? 'close' : 'differs'),
    null, r.date ? String(r.date).slice(0, 10) : null,
    months == null ? 'missing — sold date not on comp record (recency unverified)'
      : 'sold ' + String(r.date).slice(0, 10) + ' (~' + (Math.round(months * 10) / 10) + ' mo ago)'
        + (months <= 6 ? ' (inside T0 6mo)' : months <= 12 ? ' (inside T1/T2 12mo)' : ' (widened-time tier)'),
    true, 'scored: COMP_TIERS month caps + anchorWeight age decay');
  /* living area — scored (GLA tolerance + weight) */
  const sSf = num(subject.sqft), cSf = num(r.sqft);
  const sfPct = (sSf > 0 && cSf > 0) ? Math.round(Math.abs(cSf - sSf) / sSf * 100) : null;
  add('living area (sqft)', sfPct == null ? 'missing' : (sfPct <= 15 ? 'close' : sfPct <= 20 ? 'close' : 'differs'),
    sSf, cSf,
    cSf == null ? 'missing — living sqft not on comp record'
      : sSf == null ? 'missing — living sqft not on subject record'
      : cSf.toLocaleString() + ' vs subject ' + sSf.toLocaleString() + ' sqft (' + sfPct + '% diff'
        + (sfPct <= 15 ? ', inside T0 GLA ±15%' : sfPct <= 20 ? ', inside T1 GLA ±20%' : ', outside T1 GLA ±20%') + ')',
    true, 'scored: COMP_TIERS GLA tolerance + anchorWeight GLA closeness');
  /* beds / baths — scored (exact-first + tier tolerance + weight) */
  for (const leg of ['beds', 'baths']) {
    const sv = num(subject[leg]), cv = num(r[leg]);
    add(leg, (sv == null || cv == null) ? 'missing' : (Number(cv) === Number(sv) ? 'match' : 'differs'), sv, cv,
      cv == null ? 'missing — ' + leg + ' not on comp record'
        : sv == null ? 'missing — ' + leg + ' not on subject record'
        : Number(cv) === Number(sv) ? 'exact ' + leg + ' match (' + cv + ')'
        : leg + ' ' + cv + ' vs subject ' + sv,
      true, 'scored: exact bed/bath ranks first, COMP_TIERS bed/bath tolerance, anchorWeight');
  }
  /* year built — shown, NOT scored */
  const sYr = num(subject.yearBuilt), cYr = num(r.yearBuilt != null ? r.yearBuilt : r.year_built);
  add('year built', (sYr == null || cYr == null) ? 'missing' : (sYr === cYr ? 'match' : 'reported'), sYr, cYr,
    cYr == null ? 'missing — year built not on comp record'
      : sYr == null ? 'missing — year built not on subject record (comp built ' + cYr + ')'
      : 'built ' + cYr + ' vs subject ' + sYr + ' (' + Math.abs(cYr - sYr) + ' yr difference)',
    false, 'not scored by canonical selection — shown for age/era compatibility review');
  /* lot — shown, NOT scored */
  const lotOf = (x) => num(x.lotSizeSqft != null ? x.lotSizeSqft : (x.lotSqft != null ? x.lotSqft : x.lotSize))
    || (num(x.lotAcres != null ? x.lotAcres : x.acres) != null
      ? Math.round(num(x.lotAcres != null ? x.lotAcres : x.acres) * 43560) : null);
  const sLot = lotOf(subject), cLot = lotOf(r);
  add('lot size', (sLot == null || cLot == null) ? 'missing' : (sLot === cLot ? 'match' : 'reported'), sLot, cLot,
    cLot == null ? 'missing — lot size not on comp record'
      : sLot == null ? 'missing — lot size not on subject record (comp lot ' + cLot.toLocaleString() + ' sqft)'
      : 'lot ' + cLot.toLocaleString() + ' vs subject ' + sLot.toLocaleString() + ' sqft ('
        + Math.round(Math.abs(cLot - sLot) / sLot * 100) + '% diff)',
    false, 'not scored by canonical selection — shown for lot compatibility review (condo/small-lot vs acreage visible)');
  /* property type / style — shown, NOT scored here (subject gate labels type) */
  const sType = txt(subject.propertyType), cType = txt(r.propertyType);
  const sStyle = txt(subject.style), cStyle = txt(r.style);
  add('property type/style',
    (!sType || !cType) ? 'missing' : (sameTxt(sType, cType) ? 'match' : 'differs'),
    sType ? sType + (sStyle ? ' / ' + sStyle : '') : null,
    cType ? cType + (cStyle ? ' / ' + cStyle : '') : null,
    !cType ? 'missing — property type not on comp record (type compatibility unverified)'
      : !sType ? 'missing — property type not on subject record (comp: ' + cType + ')'
      : sameTxt(sType, cType) ? 'same property type (' + cType + ')' + (cStyle ? ', style ' + cStyle : ', style not on record')
      : 'different property type (' + cType + ' vs subject ' + sType + ') — verify same-type pricing',
    false, 'not scored by canonical selection — subject-verification gate labels subject type; shown so condo/multi/manufactured mismatches are visible');
  /* condition / renovation — distress text screened, reno level not scored */
  const cCond = txt(r.conditionText) || txt(r.condition)
    || (r.renovated === true ? 'renovated' : r.renovated === false ? 'not renovated' : null);
  const sCond = txt(subject.conditionText) || txt(subject.condition);
  add('condition/renovation', !cCond ? 'missing' : 'reported', sCond, cCond,
    !cCond ? 'missing — condition/renovation not on comp record (renovated-retail status unverified from this record)'
      : 'comp condition: ' + cCond + (sCond ? ' vs subject condition: ' + sCond : ' (subject condition not on record)'),
    false, 'renovation level not scored; distressed/fixer/as-is condition text is screened out of anchors by tierAnchors');
  /* price / $sqft — low-tail screen only, not a weight */
  const amt = num(r.amount), ppsf = (amt > 0 && cSf > 0) ? Math.round(amt / cSf * 100) / 100 : null;
  const med = num(poolMedianPpsf);
  add('price/$sqft', ppsf == null ? 'missing' : 'reported', med, ppsf,
    ppsf == null ? 'missing — $/sqft cannot be computed (amount or living sqft not on record)'
      : '$' + ppsf.toLocaleString() + '/sqft' + (med > 0
        ? ' vs evaluated-pool median $' + Math.round(med).toLocaleString() + '/sqft ('
          + Math.round(ppsf / med * 100) + '% of median' + (ppsf < 0.5 * med ? ' — below the 0.5x low-outlier screen' : '') + ')'
        : ' (pool median $/sqft unavailable)'),
    false, 'not a similarity weight; only the existing low-outlier screen (<0.5x pool median $/sqft) and retail-cluster guard use price level');
  /* evidence — genuine SOLD priority, stated per comp */
  const cls = compEvidenceClass(r), ev = auditSaleEvidence(r);
  add('evidence (sold status)', cls === 'verified-sold' ? 'match' : 'differs', 'verified SOLD', cls,
    COMP_EVIDENCE_LABEL[cls] + (ev.verified ? '' : ' — missing: ' + ev.missing.join(', ')),
    false, 'evidence gate: only verified-sold counts as a verified selected comp; listings/estimates/seeds/unverified never substitute');
  return F;
}
function compMissingFactors(subject, r, poolMedianPpsf) {
  return compFactorBreakdown(subject, r, poolMedianPpsf)
    .filter(f => f.status === 'missing').map(f => f.factor + ' — missing');
}
function compMarketContext(subject, pool, det) {
  subject = subject || {}; pool = Array.isArray(pool) ? pool : []; det = det || {};
  const n = normAddress(subject.address || '');
  const byClass = { 'verified-sold': 0, listing: 0, estimate: 0, seed: 0, unverified: 0 };
  const distBand = { within05mi: 0, within1mi: 0, within3mi: 0, over3mi: 0, unknown: 0 };
  const recBand = { within6mo: 0, within12mo: 0, within24mo: 0, over24mo: 0, unknown: 0 };
  const factorPresent = {};
  pool.forEach(r => {
    if (!r) return;
    byClass[compEvidenceClass(r)]++;
    const d = num(r.distance);
    if (d == null) distBand.unknown++; else if (d <= 0.5) distBand.within05mi++;
    else if (d <= 1) distBand.within1mi++; else if (d <= 3) distBand.within3mi++; else distBand.over3mi++;
    const tm = r.date ? Date.parse(r.date) : NaN;
    if (!isFinite(tm)) recBand.unknown++;
    else { const mo = (Date.now() - tm) / (30.44 * 864e5);
      if (mo <= 6) recBand.within6mo++; else if (mo <= 12) recBand.within12mo++;
      else if (mo <= 24) recBand.within24mo++; else recBand.over24mo++; }
    compFactorBreakdown(subject, r).forEach(f => {
      if (f.status !== 'missing') factorPresent[f.factor] = (factorPresent[f.factor] || 0) + 1; });
  });
  const factorCoverage = {};
  compFactorBreakdown(subject, {}).forEach(f => {
    factorCoverage[f.factor] = { presentInPool: factorPresent[f.factor] || 0, poolSize: pool.length,
      scoredInSelection: f.scoredInSelection }; });
  const cleanPpsf = pool.filter(r => r && !r.excluded && !r.distressed && num(r.sqft) > 0 && num(r.amount) > 0)
    .map(r => r.amount / r.sqft);
  const density = txtDensity(subject);
  function txtDensity(x) { const v = x.marketDensity || x.density || x.ruralUrban;
    return (v != null && String(v).trim() !== '') ? String(v).trim().slice(0, 40) : null; }
  return {
    version: 'comp-market-context-v1-dec20',
    city: n.city || null, state: n.state ? n.state.toUpperCase() : null, zip: n.zip || null,
    county: subject.county || null,
    marketNote: 'national engine — city/state/ZIP read from this address; locked tiers are the same in every market, widening is labeled, no single-market (e.g. Jacksonville) assumption',
    density: density || 'unknown — rural/urban density not on record and never inferred from ZIP; distance/recency bands below are the spacing evidence',
    poolSize: pool.length,
    evidenceCounts: byClass,
    distressedOrExcludedInPool: pool.filter(r => r && (r.distressed || r.excluded)).length,
    distanceBands: distBand, recencyBands: recBand,
    medianPpsfCleanPool: cleanPpsf.length ? Math.round(medianNum(cleanPpsf)) : null,
    factorCoverage,
    dataAvailability: byClass['verified-sold'] >= 3
      ? 'verified-sold evidence present in evaluated pool (>=3)'
      : 'insufficient verified-sold evidence in evaluated pool (' + byClass['verified-sold']
        + ' verified-sold of ' + pool.length + ' evaluated) — listings/estimates/seeds/unverified do not fill this gap',
    tierLabel: det.tierLabel || null,
  };
}
function compSelectionExplanation(subject, det, pool, verifiedSelectedCount) {
  det = det || {};
  const anchors = Array.isArray(det.best3) ? det.best3 : [];
  const verified = verifiedSelectedCount != null ? verifiedSelectedCount
    : verifiedSelectedDistinct(anchors, subject && subject.address);
  const ctx = compMarketContext(subject, pool && pool.length ? pool : anchors, det);
  const reasons = [];
  if (verified < 3) reasons.push('only ' + verified + ' verified SOLD selected comp(s) — 3 verified-sold anchors are required for a verified exact set; listings/estimates/seeds/unverified never substitute');
  if (anchors.length < 3) reasons.push('only ' + anchors.length + ' selected anchor(s) in the evaluated pool — thin data for this market/property type');
  if (det.thin) reasons.push('read is thin/close-match (widened or fewer than 3 exact anchors) — LOW confidence, not stamped');
  if (det.doNotStamp) reasons.push('not stampable under the locked gates — screen read only');
  if (ctx.evidenceCounts.listing > 0) reasons.push(ctx.evidenceCounts.listing + ' listing record(s) in evaluated pool — context only, not sold evidence');
  if (ctx.evidenceCounts.estimate > 0) reasons.push(ctx.evidenceCounts.estimate + ' estimate/appraised record(s) in evaluated pool — context only, not sold evidence');
  if (ctx.evidenceCounts.seed > 0) reasons.push(ctx.evidenceCounts.seed + ' seed/headline anchor(s) in evaluated pool — source sale record not on file, not verified');
  const sparseFactors = Object.keys(ctx.factorCoverage)
    .filter(k => ctx.poolSize > 0 && ctx.factorCoverage[k].presentInPool === 0);
  if (sparseFactors.length) reasons.push('factor data unavailable in evaluated pool: ' + sparseFactors.join(', ')
    + ' — labeled missing per comp, never invented');
  return {
    version: 'comp-selection-explanation-v1-dec20',
    evidencePriority: 'genuine verified SOLD first — only a record with sold status + reported price + identifiable source record counts as verified selected; listings, estimates/appraised values, seeds and unverified rows are context only and never substitute for verified sold evidence',
    selectedAnchorCount: anchors.length,
    verifiedSelectedCount: verified,
    insufficient: verified < 3 || anchors.length < 3 || !!det.thin,
    insufficientReasons: reasons,
    scoredFactors: ['distance', 'recency', 'living area (sqft)', 'beds', 'baths'],
    screenedFactors: ['condition/renovation (distressed/fixer text screened out)', 'price/$sqft (low-outlier + retail-cluster screens only)'],
    unscoredFactorsShownForReview: ['subdivision/neighborhood', 'year built', 'lot size', 'property type/style', 'condition/renovation level'],
    marketContext: ctx,
    note: 'explanation only — formulas, tier thresholds, weights, selection outcome and goldens unchanged',
  };
}
function auditRow(subject, r, disposition, reason, effect, classification, evaluated, poolMedianPpsf) {
  r = r || {};
  const ev = auditSaleEvidence(r);
  return { id: auditAddrKey(r.address), address: r.address || null, disposition, classification,
    amount: num(r.amount) != null ? Math.round(num(r.amount)) : null,
    adjustedAmount: num(r.adjustedAmount) != null ? Math.round(num(r.adjustedAmount)) : null,
    date: ev.date,
    distance: num(r.distance) != null ? Math.round(num(r.distance) * 100) / 100 : null,
    beds: num(r.beds), baths: num(r.baths), sqft: num(r.sqft),
    propertyType: r.propertyType || null, units: num(r.units),
    subdivision: r.subdivision || null, neighborhood: r.neighborhood || null,
    yearBuilt: num(r.yearBuilt != null ? r.yearBuilt : r.year_built),
    lotSizeSqft: num(r.lotSizeSqft != null ? r.lotSizeSqft : (r.lotSqft != null ? r.lotSqft : r.lotSize)),
    lotAcres: num(r.lotAcres != null ? r.lotAcres : r.acres),
    style: r.style || null,
    condition: r.conditionText || r.condition || null,
    renovated: r.renovated === true ? true : (r.renovated === false ? false : null),
    pricePerSqft: (num(r.amount) > 0 && num(r.sqft) > 0) ? Math.round(num(r.amount) / num(r.sqft) * 100) / 100 : null,
    evidenceClass: compEvidenceClass(r),
    evidenceLabel: COMP_EVIDENCE_LABEL[compEvidenceClass(r)],
    factorBreakdown: compFactorBreakdown(subject, r, poolMedianPpsf),
    missingFactors: compMissingFactors(subject, r, poolMedianPpsf),
    source: ev.sourceName, sourceUrl: r.sourceUrl || '', sourceRef: ev.sourceRef,
    soldStatus: ev.soldStatus,
    verificationStatus: ev.verified ? 'Verified sold comp' : 'Unverified — needs verification',
    verificationMissing: ev.missing,
    evaluated: evaluated !== false,
    evidenceBasis: ev.verified ? 'verified evidence' : 'incomplete record',
    similarity: auditSimilarity(subject, r),
    reason: reason || null, effectOnArv: effect || null };
}
function canonicalAuditTrail(subject, det, pool, dropped) {
  subject = subject || {}; det = det || {};
  const anchors = Array.isArray(det.best3) ? det.best3 : [];
  const arv = num(det.arv);
  const anchorKeys = new Set(anchors.map(a => auditAddrKey(a && a.address)));
  const selected = [], rejected = [], seenSel = new Set(), seenRej = new Set();
  /* Dec 20 transparency: evaluated pool = fed pool + anchors not in
     it (seed/headline anchors), for market context / $/sqft median. */
  const evaluatedPool = (pool || []).filter(r => r && r.address).slice();
  const poolKeys = new Set(evaluatedPool.map(r => auditAddrKey(r.address)));
  anchors.forEach(a => { if (a && a.address && !poolKeys.has(auditAddrKey(a.address))) evaluatedPool.push(a); });
  const poolMedianPpsf = medianNum(evaluatedPool
    .filter(r => !r.excluded && !r.distressed && num(r.sqft) > 0 && num(r.amount) > 0)
    .map(r => r.amount / r.sqft)) || null;
  const pushRej = (row) => {
    if (!row.address || seenRej.has(row.id) || seenSel.has(row.id)) return;
    seenRej.add(row.id); rejected.push(row);
  };
  anchors.forEach(a => {
    if (!a || !a.address) return;
    const k = auditAddrKey(a.address);
    if (seenSel.has(k) || seenRej.has(k)) return;
    const why = String(a.why || '');
    const ev = auditSaleEvidence(a);
    const isSubject = !!(subject.address && auditAddrKey(a.address) === auditAddrKey(subject.address));
    const contextOnly = isSubject || !ev.verified || /context only/i.test(why);
    if (contextOnly) {
      pushRej(auditRow(subject, a, 'rejected',
        isSubject ? 'subject itself — cannot anchor or count as a verified selected comp'
        : 'Unverified — context only, needs verification: missing ' + ev.missing.join(', ')
          + '. Date/source-name/beds/baths/sqft alone do not prove a verified sale'
          + (why ? ' (engine note: ' + why + ')' : ''),
        'not counted as a verified selected sold comp; this label does not change canonical screen ARV math'
          + (arv ? ' (screen ARV $' + Math.round(arv).toLocaleString() + ' unchanged, not approved by this audit)' : ''),
        COMP_EVIDENCE_LABEL[compEvidenceClass(a)] + ' — context only / needs verification (not a verified selected sale)', true, poolMedianPpsf));
      return;
    }
    seenSel.add(k);
    selected.push(auditRow(subject, a, 'selected',
      why || 'selected — verified sold status, reported price and source record on file',
      (/did not supersede/i.test(why)
        ? 'verified anchor in the fresh set; headline ARV' + (arv ? ' $' + Math.round(arv).toLocaleString() : '')
          + ' stands — fresh reconciliation did not supersede, no change to headline math'
        : 'in the canonical anchor set pricing ARV' + (arv ? ' $' + Math.round(arv).toLocaleString() : '')
          + ' via weighted-p40 reconciliation')
        + (a.adjustedAmount != null ? '; adjusted $' + Math.round(a.adjustedAmount).toLocaleString() : ''),
      det.stampable ? 'Verified sold comp — selected' : 'Verified sold comp — screen-only read (not approved)', true, poolMedianPpsf));
  });
  (pool || []).forEach(r => {
    if (!r || !r.address || anchorKeys.has(auditAddrKey(r.address))) return;
    let reason;
    if (subject.address && exactAddressMatch(r.address, subject.address))
      reason = 'subject itself — cannot anchor';
    else if (r.distressed)
      reason = 'distressed/context sale — never anchors ARV' + (r.note ? ': ' + r.note : '');
    else if (r.excluded)
      reason = 'adjudicated excluded/context — cannot anchor' + (r.note ? ': ' + r.note : '');
    else if (r.note || r.reason)
      reason = 'not selected — ' + (r.note || r.reason);
    else {
      const bits = [];
      if (subject.beds != null && r.beds != null && Number(r.beds) !== Number(subject.beds))
        bits.push('beds ' + r.beds + ' vs subject ' + subject.beds);
      if (subject.baths != null && r.baths != null && Number(r.baths) !== Number(subject.baths))
        bits.push('baths ' + r.baths + ' vs subject ' + subject.baths);
      if (subject.sqft > 0 && r.sqft > 0 && Math.abs(r.sqft - subject.sqft) > 0.2 * subject.sqft)
        bits.push('sqft ' + Number(r.sqft).toLocaleString() + ' vs subject ' + Number(subject.sqft).toLocaleString() + ' (outside ±20%)');
      if (!r.date) bits.push('sold date unavailable — recency unverified');
      else if (Date.now() - Date.parse(r.date) > 24 * 30.44 * 864e5) bits.push('sold ' + String(r.date).slice(0, 10) + ' — stale for the locked tier');
      if (r.distance != null && Number(r.distance) > 5) bits.push(Number(r.distance).toFixed(2) + ' mi — outside the locked tier');
      reason = 'not selected — ' + (bits.length ? bits.join('; ')
        : 'ranked below the selected canonical anchors / outside the locked tier for this read');
    }
    const evCls = compEvidenceClass(r);
    if (evCls === 'listing' || evCls === 'estimate' || evCls === 'seed')
      reason = COMP_EVIDENCE_LABEL[evCls] + ' — ' + reason;
    pushRej(auditRow(subject, r, 'rejected', reason,
      'excluded from ARV math — context/rejected only',
      evCls === 'verified-sold' ? 'rejected/excluded — verified sold, not selected'
        : COMP_EVIDENCE_LABEL[evCls] + ' (rejected/excluded)', true, poolMedianPpsf));
  });
  (det.excluded || []).forEach(x => {
    if (x && x.address) pushRej(auditRow(subject, x, 'rejected',
      x.reason || 'excluded by the canonical read',
      'excluded from ARV math — context/rejected only',
      compEvidenceClass(x) === 'verified-sold' ? 'rejected/excluded — verified sold, not selected'
        : COMP_EVIDENCE_LABEL[compEvidenceClass(x)] + ' (rejected/excluded)', true, poolMedianPpsf));
  });
  (dropped || []).forEach(dstr => {
    const s = String(dstr || '');
    const m = s.match(/^(.*?)\s*\((.*)\)\s*$/);
    const addr = m ? m[1] : s, rsn = m ? m[2] : s;
    if (addr) pushRej(auditRow(subject, { address: addr }, 'rejected',
      'anchor rejected: ' + rsn,
      'excluded from ARV math — context/rejected only', 'rejected/excluded', true, poolMedianPpsf));
  });
  const selectionExplanation = compSelectionExplanation(subject, det, evaluatedPool, selected.length);
  return { version: 'comp-audit-trail-v2-canonical-0033', at: new Date().toISOString(),
    subject: subject.address || null, propertyId: auditAddrKey(subject.address),
    source: 'canonical gemini-comps (no Realie/data-api)',
    arv: arv ? Math.round(arv) : null, selected, rejected,
    marketContext: selectionExplanation.marketContext,
    selectionExplanation,
    insufficient: selectionExplanation.insufficient,
    insufficientReasons: selectionExplanation.insufficientReasons,
    counts: { selected: selected.length, verifiedSelected: selected.length, rejected: rejected.length } };
}

/* Task B factor transparency plumbing: cached / headline / seed /
   pool / Gemini-read payloads can carry best3 or audit rows built
   before factorBreakdown existed (or by a path that never attached
   it). Backfill the 12-factor explanation on serve from the row's
   own fields — explanation only, selection/math/goldens untouched.
   Rows already carrying a full breakdown are left byte-identical. */
function attachFactorBreakdowns(payload, subject, pool) {
  if (!payload || typeof payload !== 'object') return payload;
  const subj = {};
  [payload.subject || {}, subject || {}].forEach(src => {
    Object.keys(src).forEach(k => { if (src[k] != null && src[k] !== '') subj[k] = src[k]; });
  });
  if (!subj.address && payload.auditTrail && payload.auditTrail.subject)
    subj.address = payload.auditTrail.subject;
  const poolRows = (Array.isArray(pool) && pool.length) ? pool
    : [].concat(payload.anchorPool || [], payload.best3 || [],
        (payload.auditTrail && payload.auditTrail.selected) || [],
        (payload.auditTrail && payload.auditTrail.rejected) || []);
  const poolMedianPpsf = medianNum(poolRows
    .filter(r => r && !r.excluded && !r.distressed && num(r.sqft) > 0 && num(r.amount) > 0)
    .map(r => r.amount / r.sqft)) || null;
  const fill = (r) => {
    if (!r || typeof r !== 'object' || !r.address) return;
    if (!Array.isArray(r.factorBreakdown) || r.factorBreakdown.length < 12)
      r.factorBreakdown = compFactorBreakdown(subj, r, poolMedianPpsf);
    if (!Array.isArray(r.missingFactors))
      r.missingFactors = r.factorBreakdown.filter(f => f.status === 'missing')
        .map(f => f.factor + ' — missing');
    if (!r.evidenceClass) r.evidenceClass = compEvidenceClass(r);
    if (!r.evidenceLabel) r.evidenceLabel = COMP_EVIDENCE_LABEL[r.evidenceClass];
  };
  (payload.best3 || []).forEach(fill);
  (payload.anchorPool || []).forEach(fill);
  if (payload.auditTrail) {
    (payload.auditTrail.selected || []).forEach(fill);
    (payload.auditTrail.rejected || []).forEach(fill);
  }
  return payload;
}
function ensureCanonicalAudit(payload, subject, pool, dropped) {
  if (!payload || payload.status !== 'ok') return payload;
  const a = payload.auditTrail;
  const subjAddr = (subject && subject.address) || (payload.subject && payload.subject.address) || '';
  /* Saved/cached trail for a DIFFERENT house never serves as this
     house's current audit — rebuild honestly from this payload. */
  const trailSubjectMismatch = !!(a && a.subject && subjAddr &&
    auditAddrKey(a.subject) !== auditAddrKey(subjAddr));
  if (a && !trailSubjectMismatch && Array.isArray(a.selected) && Array.isArray(a.rejected)) {
    /* Re-verify saved trails under the strict rule: a pre-review
       selected row without sold-status/source-record evidence is
       downgraded, never carried as verified. */
    const stillVerified = [], downgraded = [], seenSelKeys = new Set();
    const subjKey = subjAddr ? auditAddrKey(subjAddr) : '';
    a.selected.forEach(r => {
      const k = r && r.address ? auditAddrKey(r.address) : '';
      const keep = !!(r && auditSaleEvidence(r).verified && k && k !== subjKey && !seenSelKeys.has(k));
      if (keep) seenSelKeys.add(k);
      (keep ? stillVerified : downgraded).push(r);
    });
    if (downgraded.length) {
      a.selected = stillVerified;
      downgraded.forEach(r => { const ev = auditSaleEvidence(r);
        a.rejected.push(Object.assign({}, r, { disposition: 'rejected',
          classification: 'Unverified — context only / needs verification (not a verified selected sale)',
          verificationStatus: 'Unverified — needs verification', verificationMissing: ev.missing,
          evidenceBasis: 'incomplete record',
          reason: (subjAddr && r.address && auditAddrKey(r.address) === auditAddrKey(subjAddr))
            ? 'subject itself — cannot anchor or count as a verified selected comp'
            : ev.missing.length ? 'downgraded on evidence review: missing ' + ev.missing.join(', ')
            : 'duplicate selected sale — one property counts once toward verified selected' })); });
    }
    a.counts = { selected: a.selected.length, verifiedSelected: a.selected.length, rejected: a.rejected.length };
    if (!a.propertyId) a.propertyId = auditAddrKey((subject && subject.address) || a.subject);
    /* Dec 20: saved pre-transparency trails gain explanation fields
       on serve (rows/counts/math untouched, trail object kept). */
    if (!a.selectionExplanation) {
      const subjE = subject || { address: (payload.subject && payload.subject.address) || a.subject || '' };
      a.selectionExplanation = compSelectionExplanation(subjE, payload,
        pool || payload.anchorPool || payload.best3 || [], a.selected.length);
      a.marketContext = a.selectionExplanation.marketContext;
      a.insufficient = a.selectionExplanation.insufficient;
      a.insufficientReasons = a.selectionExplanation.insufficientReasons;
    }
    if (!payload.selectionExplanation) payload.selectionExplanation = a.selectionExplanation;
    attachFactorBreakdowns(payload, subject, pool);
    return downgradeServedProvenance(payload);
  }
  /* Pre-0033 cached payload: rebuild from what the payload itself
     carries (anchors/excluded/dropped) — never reconnect a feed. */
  payload.auditTrail = canonicalAuditTrail(
    subject || { address: (payload.subject && payload.subject.address) || '' },
    payload, pool || payload.anchorPool || [], dropped || payload.droppedInvented || []);
  if (!payload.selectionExplanation) payload.selectionExplanation = payload.auditTrail.selectionExplanation;
  attachFactorBreakdowns(payload, subject, pool);
  return downgradeServedProvenance(payload);
}
/* B2 served payload: a legacy exact3/seed-exact3/documented label
   on a served payload whose anchors do not re-pass the evidence
   audit is downgraded before it leaves — stampable math unchanged,
   but no surface can consume it as trusted exact3 provenance.
   Troy-edit stands distinguishable. */
function downgradeServedProvenance(payload) {
  if (!payload) return payload;
  if (payload.stampable === true && !payloadAnchorsRevalidate(payload)) {
    payload.stampable = false; payload.doNotStamp = true;
    payload.headlineProvenance = 'downgraded-unverified-anchors';
    payload.exact3EvidenceComplete = false; payload.headlineProvenanceDowngraded = true;
  }
  /* 2224 seed Screen preserved: seed-exact3 on the actual seed
     subject at the golden ARV stands as a Screen label (evidence
     still incomplete, never verified/Approved). Any other house or
     amount claiming seed-exact3 downgrades like legacy exact3. */
  const seed = seedHeadline(payload.subject && payload.subject.address);
  if (payload.headlineProvenance === 'seed-exact3' && seed &&
      Math.round(payload.arv || 0) === seed.arv) {
    payload.exact3EvidenceComplete = false;
    return payload;
  }
  if (['exact3', 'seed-exact3', 'documented-exact-supersede', 'troy-edit'].indexOf(payload.headlineProvenance) >= 0 &&
      !exact3EvidenceComplete(payload.best3, payload.subject && payload.subject.address)) {
    payload.headlineProvenance = 'exact3-unverified-anchors';
    payload.exact3EvidenceComplete = false;
    payload.headlineProvenanceDowngraded = true;
  }
  return payload;
}
/* r14 containment — canonical server approved flag. valuationApproved
   is emitted ONLY on a fresh payload that meets the same evidence bar
   cc-offer-loi requires for offers (stampable exact3, evidence-complete
   anchors revalidated, >=3 anchors, no screen flags, consistent trio,
   lot = >=3 verified sold land anchors + no residential inheritance,
   not known-listed). Listing not-found remains the separate offer/send
   gate in cc-offer-loi; a known-listed payload never approves. Seed
   (2224), quarantine/headline-held (Hillside), thin/pool/manual reads
   are Screen: flag false. Approval never caches: compsCacheSet stores
   a stripped clone and every cached serve carries flag false. */
const VALUATION_SCREEN_FLAGS = ['doNotStamp', 'thin', 'poolDerived', 'ownedFallback',
  'poolAdjusted', 'closeMatchThin', 'headlineHeld', 'historicalHeadline',
  'quarantineHold', 'noAnchor', 'manualEdit'];
/* r15 LISTING BLOCK (server-side): any known live-listing signal on the
   payload — listed/pass flag, or status/listingStatus active, pending,
   contingent, listed, for-sale, under-contract, coming-soon (sold too:
   seller no longer owns it) — blocks valuation approval outright.
   'checking'/'not-checked'/missing does NOT block this evidence flag:
   the parallel listing leg is still running and every display surface
   (index/PI/conversations) withholds the trio until that leg resolves
   not-found; cc-offer-loi independently requires not-found to offer. */
const LISTING_BLOCK_STATUSES = ['active', 'pending', 'contingent', 'listed',
  'for sale', 'for-sale', 'forsale', 'under contract', 'under-contract',
  'coming soon', 'coming-soon', 'sold'];
function listingBlocksApproval(listing) {
  if (!listing || typeof listing !== 'object') return false;
  if (listing.listed === true || listing.pass === true) return true;
  return [listing.status, listing.listingStatus].some(v =>
    LISTING_BLOCK_STATUSES.indexOf(String(v || '').trim().toLowerCase()) >= 0); /* either field blocks: not-found never shadows active */
}

function subjectIdentityMissing(p) {
  const s = (p && p.subject) || p || {};
  if (!s || s.legalAmbiguous) return false;
  const apn = String(s.apn || '').trim();
  if (apn && apn.toUpperCase() !== 'NOT FOUND') return false;
  return true;
}
function valuationApprovedFor(p) {
  if (!p || p.status !== 'ok' || p.cached === true) return false;
  const arv = Number(p.arv); const mao = Number(p.mao); const lao = Number(p.lao);
  if (!(arv > 0) || !(mao > 0) || !(lao > 0) || lao > mao || mao > arv) return false;
  if (p.stampable !== true || p.headlineProvenance !== 'exact3') return false;
  if (p.exact3EvidenceComplete !== true) return false;
  const anchorCount = Number(p.anchorCount != null ? p.anchorCount
    : (Array.isArray(p.best3) ? p.best3.length : 0));
  if (!(anchorCount >= 3)) return false;
  for (const f of VALUATION_SCREEN_FLAGS) if (p[f]) return false;
  if (p.deterministicRefactor && Number(p.deterministicRefactor.stage) === 3) return false; /* p0-23: Stage 3 / 365d fallback is never Approved */
  if (p.countyEvidence && p.countyEvidence.enrichmentPartial) return false; /* p0-23: partial enrichment is REVIEW only, never Approved */
  if (p.countyEvidence && p.countyEvidence.lastGoodFallback) return false;
  if (subjectIdentityMissing(p)) return false; /* dayton-fix: last-good county record served while live source is down is SCREEN/REVIEW only */
  if (p.subject && p.subject.legalAmbiguous) return false; /* p0-23: ambiguous parcels are never Approved */
  if (typeof p.isLot !== 'boolean') return false;
  if (p.repairs == null || !Number.isFinite(Number(p.repairs)) || Number(p.repairs) < 0) return false;
  if (p.isLot && Number(p.repairs) !== 0) return false;
  const subjAddr = p.subject && p.subject.address;
  if (!subjAddr || !/^\d+\b/.test(String(subjAddr).trim())) return false;
  if (!exact3EvidenceComplete(p.best3, subjAddr)) return false;
  if (listingBlocksApproval(p.listing)) return false; /* r15 server-side: known active/pending/contingent/listed never approves */
  /* Dec27 single source truth: panel REVIEW/withheld can never headline APPROVED (Plantation $515k vs REVIEW). */
  if (p.isCommercial) return false;
  if (p.subjectVerification && p.subjectVerification.verdict !== 'PASS') return false;
  if (p.panelStatus && /review|withheld|insufficient|quarantine/i.test(String(p.panelStatus))) return false;
  if (p.isLot) {
    const subj = p.subject || {};
    if (Number(subj.beds) > 0 || Number(subj.baths) > 0) return false;
    try {
      const land = require('./cc-offer-loi.js').verifiedLandAnchors(p, subjAddr);
      if (!land || land.length < 3) return false;
    } catch (e) { return false; }
  }
  return true;
}
function stripValuationApproval(p) {
  if (!p || typeof p !== 'object') return p;
  const out = Object.assign({}, p);
  delete out.valuationApproved; delete out.serverApproved; delete out.underwritingApproved; if(out.panelStatus==='APPROVED') out.panelStatus='REVIEW — NOT APPROVED';
  return out;
}
/* p0-22: a same-day cached result may keep approval ONLY when the cached
   evidence itself still passes the full fresh approval predicate
   (exact3, stampable, 3 anchors, not listed, subject PASS). The stored
   flag is never trusted (it is stripped before caching); approval is
   recomputed. Stale/screen fallbacks and Troy edits never re-approve. */
function cachedApprovalRevalidated(p) {
  if (!p || typeof p !== 'object') return false;
  if (p.staleFallback || p.screenFallback || p.ownedFallback) return false;
  if (p.headlineProvenance === 'troy-edit' || isTroyEditRecord(p)) return false;
  if (!p.deterministic) return false;
  if (p.cachedApprovalEligible !== true) return false; /* recorded at cache write, before the flag was stripped */
  try {
    const probe = Object.assign({}, p, { cached: false });
    /* stripValuationApproval rewrote a genuine APPROVED panel to REVIEW when caching; eligibility above proves it was APPROVED. */
    if (probe.panelStatus === 'REVIEW — NOT APPROVED') delete probe.panelStatus;
    return valuationApprovedFor(probe) === true;
  } catch (e) { return false; }
}
function deterministicCompsInner(subject, sales, priorArv) {
  /* Deep audit Dec 16: subject itself (any address form), duplicate
     house, missing bed/bath legs, missing/future/stale dates and
     far sales used to anchor. Exact verified only, deterministic
     order (closest, newest, price, address) — same pool, same ARV
     every run, every surface. */
  /* p0-23 pool canonicalization (Allister dec31 port): best-copy dedupe per house
     (_copyScore + stableRowKey tie-break), then a total order before pricing, so
     upstream fetch order can never change which copy or which order is priced. */
  const _dupKey = (r) => String(r.address).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
    .split(/\s+/).filter(t => !/^\d{5}$/.test(t))
    .map(t => ({ west: 'w', east: 'e', north: 'n', south: 's', street: 'st', avenue: 'ave', road: 'rd', drive: 'dr' }[t] || t)).join(' ');
  const _copyScore = (x) => ['date','beds','baths','sqft','distance','sourceUrl'].filter(f => x[f] != null && x[f] !== '').length +
    2 * ['soldStatus','source','sourceRef'].filter(f => x[f] != null && x[f] !== '').length;
  const _byHouse = new Map();
  for (const r of (sales || [])) {
    if (!r || !(r.amount > 0) || !r.address) continue;
    if (streetKey(r.address) === streetKey(subject.address)) continue;
    if (typeof exactAddressMatch === 'function' && exactAddressMatch(r.address, subject.address)) continue;
    const k = _dupKey(r);
    const prev = _byHouse.get(k);
    if (!prev || _copyScore(r) > _copyScore(prev) ||
        (_copyScore(r) === _copyScore(prev) && stableRowKey(r) < stableRowKey(prev))) _byHouse.set(k, r);
  }
  const fed = [..._byHouse.values()]
    .sort((a, b) => stableRowKey(a).localeCompare(stableRowKey(b)) || anchorTie(a, b))
    .map(r => {
    let out = (r.adjustedAmount != null &&
      !(r.adjustedAmount >= 0.5 * r.amount && r.adjustedAmount <= 1.5 * r.amount))
      ? Object.assign({}, r, { adjustedAmount: null }) : r;
    /* r5: verified-but-distressed county sales ($13.5K on 2224,
       prior $110.9K) are context, never selected anchors. */
    if (priorArv > 0 && out.amount < 0.4 * priorArv) out = Object.assign({}, out, { excluded: true });
    /* Dec 20 root-cause: hard qualification gate (supersedes the
       r5 manufactured-only check). Rejected sales are context only
       on every path — tier, exact, verified-rescue and widened —
       because excluded rows never anchor. Screen-only rows may
       bracket a SCREEN read but are labeled unqualified. */
    const _qual = compQualification(subject, out);
    out = Object.assign({}, out, { qualification: _qual,
      compQuality: _qual.status, qualificationReasons: _qual.reasons });
    if (_qual.status === 'rejected')
      out = Object.assign({}, out, { excluded: true,
        note: [out.note, 'REJECTED comp: ' + _qual.reasons.join('; ')].filter(Boolean).join(' — ') });
    return out;
  });
  /* Rule 4: baths come from county records or are marked unknown (null), never inferred. */
  subject = sanitizeAssumedFields(subject);
  /* Rule 3: PPSF sanity band rejects outlier comps BEFORE ARV math. */
  const _ppsfBand = ppsfSanityBand(fed.filter(r => !r.excluded && !r.distressed), { isVacant: subject.isLot === true });
  if (_ppsfBand.rejected.length) {
    const _rejMap = new Map(_ppsfBand.rejected.map(x => [x.comp, x.reason]));
    for (let i = 0; i < fed.length; i++) {
      const whyPpsf = _rejMap.get(fed[i]);
      if (whyPpsf) {
        fed[i] = Object.assign({}, fed[i], {
          excluded: true,
          compQuality: 'rejected',
          qualificationReasons: (fed[i].qualificationReasons || []).concat([whyPpsf]),
          note: [fed[i].note, 'REJECTED comp: ' + whyPpsf].filter(Boolean).join(' — '),
        });
      }
    }
  }
  /* Dec 28 local: a high-side PPSF reject stays rejected unless at least
     two other high-side rejects are similar houses. The 1.75 factor is unchanged.
     A lone high outlier stays out. A supported upper cluster can reach ranking. */
  if (_ppsfBand.rejected.length) {
    const high = _ppsfBand.rejected.filter(x => /above band/.test(String(x.reason || '')));
    const similar = (a, b) => {
      if (!a || !b) return false;
      if (a.beds != null && b.beds != null && Math.abs(Number(a.beds) - Number(b.beds)) > 1) return false;
      if (a.baths != null && b.baths != null && Math.abs(Number(a.baths) - Number(b.baths)) > 1) return false;
      const sa = Number(a.sqft), sb = Number(b.sqft);
      if (sa > 0 && sb > 0 && Math.abs(sa - sb) / Math.min(sa, sb) > 0.25) return false;
      return true;
    };
    const restoreAddr = new Set();
    for (const x of high) {
      const peers = high.filter(y => y !== x && similar(x.comp, y.comp));
      if (peers.length >= 2) restoreAddr.add(String(x.comp && x.comp.address || '').toLowerCase());
    }
    if (restoreAddr.size) {
      for (let i = 0; i < fed.length; i++) {
        const key = String(fed[i] && fed[i].address || '').toLowerCase();
        if (!restoreAddr.has(key)) continue;
        const reasons = fed[i].qualificationReasons || [];
        if (!reasons.some(r => /above band/.test(String(r))) && !/above band/.test(String(fed[i].note || ''))) continue;
        const copy = Object.assign({}, fed[i]);
        copy.excluded = false;
        if (copy.compQuality === 'rejected') copy.compQuality = (copy.qualification && copy.qualification.status) || 'qualified';
        copy.qualificationReasons = reasons.filter(r => !/above band/.test(String(r)));
        fed[i] = copy;
      }
    }
  }
  const cleanFed = fed.filter(r => !r.excluded && !r.distressed);
  const ppsf = _ppsfBand.medianPpsf || medianNum((cleanFed.length ? cleanFed : fed)
    .filter(r => r.sqft > 0).map(r => r.amount / r.sqft));
  const now = effectiveNowMs();
  /* P0 TIER-STOP widening: first tier with >=3 anchors locks;
     wider tiers are context only and never reprice. Unknown
     subject legs: anchors must agree with each other (one
     bed/bath cluster) inside the tier. */
  const clusterOf = (rows) => {
    if (subject.beds != null && subject.baths != null) return rows;
    const groups = new Map();
    rows.forEach(r => {
      const bk = subject.beds != null ? '*' : (r.beds == null ? '?' : r.beds);
      const bak = subject.baths != null ? '*' : (r.baths == null ? '?' : r.baths);
      const k = bk + '/' + bak;
      if (!groups.has(k)) groups.set(k, []); groups.get(k).push(r);
    });
    return [...groups.entries()].sort((a, b) =>
      (b[1].length - a[1].length) || (medianNum(a[1].map(r => r.amount)) - medianNum(b[1].map(r => r.amount))) ||
      String(a[0]).localeCompare(String(b[0])))[0]?.[1] || [];
  };
  /* EXACT-FIRST (Dec 19 Hillside): exact bed/bath (assumed 1 bath
     shown) anchors before exact-bed, before bed/bath distance —
     sqft/distance weight never lets a 3bd sale jump a 4bd sale
     for a 4bd subject. */
  const exactRankG = (r) => {
    if (subject.beds == null || r.beds == null) return 2;
    const bedEq = Number(r.beds) === Number(subject.beds);
    const bathEq = subject.baths != null && r.baths != null && Number(r.baths) === Number(subject.baths);
    return (bedEq && bathEq) ? 0 : bedEq ? 1 : 2;
  };
  const sortAnchors = (rows) => rows.slice().sort((a, b) =>
    ((auditSaleEvidence(b).verified ? 1 : 0) - (auditSaleEvidence(a).verified ? 1 : 0)) ||
    (exactRankG(a) - exactRankG(b)) ||
    ((subject.beds != null ? (a.beds != null ? Math.abs(Number(a.beds) - Number(subject.beds)) : 99) : 0)
      - (subject.beds != null ? (b.beds != null ? Math.abs(Number(b.beds) - Number(subject.beds)) : 99) : 0)) ||
    (anchorWeight(subject, b) - anchorWeight(subject, a)) ||
    (a.amount - b.amount) || anchorTie(a, b));
  /* 0033: pool entry never manufactures verification — fed-sale /
     verified wording ONLY when auditSaleEvidence passes on the row
     itself (sold status + price + identifiable source record). */
  /* Dec 20 30-state run: CO selected 3 units of one condo building
     (65 N Clarkson APT 403/404/605) as the whole comp set. Cap one
     selected per building root first pass; fill only if pool thin. */
  const _bldgRoot = (a) => String(a || '').toUpperCase().replace(/\b(APT|UNIT|STE|SUITE|#)\b.*$/, '').replace(/[^A-Z0-9]+/g, ' ').trim();
  const _pick3 = (rows) => {
    const sorted = sortAnchors(rows), out = [], roots = new Set();
    for (const r of sorted) { if (out.length >= 3) break;
      const root = _bldgRoot(r.address);
      if (roots.has(root)) continue;
      roots.add(root); out.push(r); }
    for (const r of sorted) { if (out.length >= 3) break; if (!out.includes(r)) out.push(r); }
    return out;
  };
  const toBest = (rows, t) => _pick3(rows).map(r => {
    const ev = auditSaleEvidence(r);
    return {
    address: r.address, amount: Math.round(r.amount),
    adjustedAmount: Math.round(r.adjustedAmount != null ? r.adjustedAmount : r.amount),
    adjustmentNotes: r.adjustmentNotes || [ev.verified ? 'no adjustment — verified sold price' : 'no adjustment — reported amount, sale unverified'],
    date: r.date || null, beds: r.beds != null ? r.beds : null,
    baths: r.baths != null ? r.baths : null, sqft: r.sqft || null,
    distance: r.distance != null ? r.distance : null,
    latitude: r.latitude != null ? r.latitude : null, longitude: r.longitude != null ? r.longitude : null,
    source: (r.source && !AUDIT_GENERIC_SOURCES.test(String(r.source).trim())) ? r.source : 'source not recorded', sourceUrl: r.sourceUrl || '',
    sourceRef: r.sourceRef || r.sourceRecordId || r.recordId || r.parcel || r.apn || r.mlsId || r.deedRef || null,
    soldStatus: r.soldStatus || r.saleStatus || r.status || null,
    subdivision: r.subdivision || null, neighborhood: r.neighborhood || null,
    yearBuilt: num(r.yearBuilt != null ? r.yearBuilt : r.year_built),
    lotSizeSqft: num(r.lotSizeSqft != null ? r.lotSizeSqft : (r.lotSqft != null ? r.lotSqft : r.lotSize)),
    lotAcres: num(r.lotAcres != null ? r.lotAcres : r.acres),
    propertyType: r.propertyType || null, style: r.style || null,
    condition: r.conditionText || r.condition || null,
    renovated: r.renovated === true ? true : (r.renovated === false ? false : null),
    units: num(r.units),
    buildings: num(r.buildings),
    construction: r.construction ? String(r.construction).slice(0, 60) : null,
    enrichment: r.enrichment && typeof r.enrichment === 'object'
      ? { matched: r.enrichment.matched === true, method: r.enrichment.method || null,
          source: r.enrichment.source ? String(r.enrichment.source).slice(0, 100) : null,
          fieldsFilled: Array.isArray(r.enrichment.fieldsFilled) ? r.enrichment.fieldsFilled.slice(0, 16) : [] } : null,
    enrichmentConflicts: Array.isArray(r.enrichmentConflicts) ? r.enrichmentConflicts.slice(0, 6) : null, valueKind: r.valueKind || r.recordType || r.amountKind || null, classification: r.classification || null, sourceKind: r.sourceKind || null, priceKind: r.priceKind || null,
    pricePerSqft: (num(r.amount) > 0 && num(r.sqft) > 0) ? Math.round(num(r.amount) / num(r.sqft) * 100) / 100 : null,
    evidenceClass: compEvidenceClass(r), evidenceLabel: COMP_EVIDENCE_LABEL[compEvidenceClass(r)],
    compQuality: (r.qualification || compQualification(subject, r)).status,
    qualificationReasons: (r.qualification || compQualification(subject, r)).reasons,
    factorBreakdown: compFactorBreakdown(subject, r, ppsf || null),
    missingFactors: compMissingFactors(subject, r, ppsf || null),
    tier: t ? t.tier : null,
    solidExact: !!(ev.verified && t && t.tier <= 1 && r.beds === subject.beds && r.baths === subject.baths),
    accuracyScore: ev.verified ? Math.max(0, Math.min(100, 100 - (r.distance || 0) * 10 - ((t && t.tier) || 0) * 10)) : null,
    widenedArea: !!(r.widenedArea || (t && t.tier >= 2)),
    widenedTime: !!(r.widenedTime || (t && t.tier >= 3)),
    verified: ev.verified ? 'fed-sale' : 'unverified-anchor',
    why: (ev.verified ? 'verified sold comp' : 'selected anchor — reported amount, sale unverified') + (t ? ' — ' + t.label : '') +
      ((r.widenedArea || (t && t.tier >= 2)) ? ' — WIDENED area' : '') +
      ((r.widenedTime || (t && t.tier >= 3)) ? ' — widened time' : '') }; });
  let lockedTier = null, lockedRows = [];
  for (const t of COMP_TIERS) {
    const _tierRows = tierAnchors(subject, fed, t, ppsf, now);
    let rows = clusterRetail(dropLowOutliers(clusterOf(_tierRows)));
    /* r5: price-gap cluster must not drop audit-verified county
       sales below 3 selected (825: $30K/$48.9K/$58.5K gap split). */
    const _verTier = _tierRows.filter(r => auditSaleEvidence(r).verified);
    if (_verTier.length >= 3 && rows.filter(r => auditSaleEvidence(r).verified).length < 3) {
      const _med = medianNum(_verTier.map(r => r.amount));
      const _retail = _verTier.filter(r => !(_med > 0) || r.amount >= 0.5 * _med);
      rows = (_retail.length >= 3 ? _retail : _verTier).slice()
        .sort((a,b)=>((a.distance==null?99:a.distance)-(b.distance==null?99:b.distance)) || String(b.date||'').localeCompare(String(a.date||'')) || anchorTie(a,b))
        .slice(0, Math.max(3, rows.length));
    }
    /* Dec 20 30-state: price-gap cluster kept 3 units of one condo
       building and dropped other-root verified sales (CO Clarkson).
       Swap duplicate-root rows for other-root verified in tier. */
    if (rows.length >= 3) {
      const _seenRoots = new Set(), _dedup = [];
      for (const r of rows) { const root = _bldgRoot(r.address);
        if (_seenRoots.has(root)) continue; _seenRoots.add(root); _dedup.push(r); }
      if (_dedup.length < 3) {
        const _others = _verTier.filter(r => !_seenRoots.has(_bldgRoot(r.address)) && !_dedup.includes(r))
          .sort((a,b)=>((a.distance==null?99:a.distance)-(b.distance==null?99:b.distance)) || String(b.date||'').localeCompare(String(a.date||'')) || anchorTie(a,b));
        for (const r of _others) { if (_dedup.length >= 3) break;
          _dedup.push(r); _seenRoots.add(_bldgRoot(r.address)); }
        if (_dedup.length >= 3) rows = _dedup;
      }
    }
    if (rows.length >= 3) { lockedTier = t; lockedRows = rows; break; }
    if (t.tier === 4) { lockedTier = t; lockedRows = rows; }
  }
  let best3 = toBest(lockedRows, lockedTier);
  /* Exact sales anywhere in the fed retail pool anchor before a
     widened-tier bed/bath mismatch locks (Dec 19 Hillside: T3
     locked three 3bd sales while 4bd exact-bed sales sat in the
     pool outside sqft tolerance). Exact widened = labeled thin/
     close-match below via tier, never silently exact-stamped. */
  const exactFed = clusterRetail(dropLowOutliers(fed.filter(r =>
    exactRankG(r) <= 1 && !r.excluded && !r.distressed
    && !(ppsf > 0 && r.sqft > 0 && r.amount / r.sqft < 0.5 * ppsf))));
  if (exactFed.length && best3.some(a => exactRankG(a) === 2) && exactFed.filter(r=>auditSaleEvidence(r).verified).length >= best3.filter(a=>auditSaleEvidence(a).verified).length) {
    const exactBest = toBest(exactFed, lockedTier);
    const fill = best3.filter(a => exactRankG(a) < 2);
    const seenA = new Set(fill.map(a => a.address));
    const _roots = new Set(fill.map(a => _bldgRoot(a.address)));
    for (const a of exactBest.concat(best3)) {
      if (fill.length >= 3) break;
      if (seenA.has(a.address) || _roots.has(_bldgRoot(a.address))) continue;
      fill.push(a); seenA.add(a.address); _roots.add(_bldgRoot(a.address)); }
    for (const a of exactBest.concat(best3)) if (!seenA.has(a.address) && fill.length < 3) { fill.push(a); seenA.add(a.address); }
    best3 = sortAnchors(fill).slice(0, 3);
    if (lockedTier && lockedTier.tier <= 1) lockedTier = COMP_TIERS[2];
  }
  /* r5: unverified seed/exact set must not crowd out verified
     county recorded sales — verified selected wins, headline
     prior money stands (thin, NOT stamped, spec-unproven). */
  if (best3.length >= 3 && best3.filter(a => auditSaleEvidence(a).verified).length < 3) {
    const _verRetail = fed.filter(r => auditSaleEvidence(r).verified && !r.excluded && !r.distressed &&
      !(priorArv > 0 && r.amount < 0.4 * priorArv) &&
      !(priorArv > 0 && r.amount > 2.5 * priorArv));
    if (_verRetail.length >= 3) {
      const _pick = _pick3(_verRetail.slice().sort((a,b) =>
        ((a.distance==null?99:a.distance)-(b.distance==null?99:b.distance)) ||
        String(b.date||'').localeCompare(String(a.date||'')) || anchorTie(a,b)));
      const _amts = _pick.map(r=>r.amount).sort((a,b)=>a-b);
      return { deterministic: true, thin: true, closeMatchThin: true, doNotStamp: true,
        tier: lockedTier ? lockedTier.tier : null, tierLabel: lockedTier ? lockedTier.label : null,
        arv: priorArv > 0 ? Math.round(priorArv) : weightedP40(_pick, subject),
        arvLow: priorArv > 0 ? Math.round(priorArv) : _amts[0],
        arvHigh: priorArv > 0 ? Math.round(priorArv) : _amts[_amts.length-1],
        best3: toBest(_pick, lockedTier), anchorCount: 3, confidence: 'low', priorArv: priorArv || null,
        basis: 'county verified recorded-sale anchors selected (spec-unproven, widened) — headline prior ARV stands, NOT stamped',
        verify: [anchorVerifyLine(_pick), 'Verified county sales selected over unverified seed anchors; bed/bath/sqft of deed anchors unproven — Screen, NOT stamped.'] };
    }
  }
  if (best3.length >= 3) {
    const arv = weightedP40(best3, subject);
    const amts = best3.map(r => r.adjustedAmount).sort((a, b) => a - b);
    const exactTier = lockedTier.tier <= 1;
    return { deterministic: true, thin: !exactTier, closeMatchThin: !exactTier,
      doNotStamp: !exactTier, tier: lockedTier.tier, tierLabel: lockedTier.label,
      arv, arvLow: amts[0], arvHigh: amts[amts.length - 1], best3, anchorCount: 3,
      confidence: exactTier ? 'medium' : 'low',
      basis: 'selected anchors — ' + lockedTier.label + ', weighted p40 reconciliation (sale verification per audit trail)' +
        (exactTier ? '' : ', widened tier LOW close-match, NOT stamped'),
      priorArv: priorArv || null,
      verify: [anchorVerifyLine(best3)].concat(exactTier ? [] : ['Widened tier ' + lockedTier.label + ' — LOW close-match, NOT stamped; headline needs exact T0/T1 set or Troy edit.']) };
  }
  /* FRESH-HOUSE WIDEN (round 5 Donald Joyner withheld, no numbers):
     strict screens (12mo, sqft ±20%, exact legs) zeroed every anchor
     though verified sales existed. Widen labeled: 36mo, sqft ±50%,
     bed/bath cluster, distressed/subject still never anchor.
     Close-match LOW lowest anchor, doNotStamp — never blank. */
  if (fed.length && best3.filter(a=>auditSaleEvidence(a).verified).length < 3 && fed.filter(r=>auditSaleEvidence(r).verified).length >= 3) {
    const _widenedLegConflict = (r) => {
      /* p0-15 Bug 1 guard: a known bed or bath mismatch (e.g. 3bd comp for
         4bd subject) must NEVER be selected via widened/ultra fallback.
         Missing beds/baths (null on county deeds) remains allowed for verified sales. */
      if (subject.beds != null && r.beds != null && Number(r.beds) !== Number(subject.beds)) return true;
      if (subject.baths != null && r.baths != null && Number(r.baths) !== Number(subject.baths)) return true;
      return false;
    };
    const widenedPool = fed.filter(r => {
      const t = r.date ? Date.parse(r.date) : NaN;
      if (!isFinite(t) || t > now + 31 * 864e5 || now - t > 36 * 30.44 * 864e5) return false;
      if (_widenedLegConflict(r)) return false;
      if (subject.sqft && r.sqft && Math.abs(r.sqft - subject.sqft) > 0.5 * subject.sqft) return false;
      if (r.distance != null && Number(r.distance) > 15) return false;
      if (r.distressed === true || r.excluded === true) return false;
      if (/distress|fixer|as-is|fire|foreclos|auction|low outlier|flagged transfer|non-arm/i.test(String(r.why || r.condition || r.note || r.reason || ''))) return false;
      return r.amount >= 5000;
    });
    /* p0-15 Bug 1 guard: cap ultraPool at 60 months (never 120 months / 10 years,
       so stale 2017 sales can never anchor) and enforce _widenedLegConflict so
       known bed/bath mismatches can never be selected through any fallback path. */
    const ultraPool = widenedPool.filter(r => auditSaleEvidence(r).verified).length >= 3 ? widenedPool : fed.filter(r => {
      const t = r.date ? Date.parse(r.date) : NaN;
      if (!isFinite(t) || t > now + 31 * 864e5 || now - t > 60 * 30.44 * 864e5) return false;
      if (_widenedLegConflict(r)) return false;
      if (r.distance != null && Number(r.distance) > 25) return false;
      if (r.distressed === true || r.excluded === true) return false;
      if (/distress|fixer|as-is|fire|foreclos|auction|low outlier|flagged transfer|non-arm/i.test(String(r.why || r.condition || r.note || r.reason || ''))) return false;
      return r.amount >= 5000;
    });
    const groups = new Map();
    ultraPool.forEach(r => { const k = (r.beds == null ? '?' : r.beds) + '/' + (r.baths == null ? '?' : r.baths);
      if (!groups.has(k)) groups.set(k, []); groups.get(k).push(r); });
    const subjKey = (subject.beds != null && subject.baths != null) ? subject.beds + '/' + subject.baths : null;
    const clusterPool = (subjKey && groups.get(subjKey) && groups.get(subjKey).length)
      ? groups.get(subjKey)
      : ([...groups.entries()].sort((a, b) => (b[1].length - a[1].length) ||
          (medianNum(a[1].map(r => r.amount)) - medianNum(b[1].map(r => r.amount))) ||
          String(a[0]).localeCompare(String(b[0])))[0]?.[1] || []);
    /* Round3: widened cluster was anchored on the LOWEST sale
       (<=1.45x low), so a distressed low sale defined the cluster
       and retail sales were the outliers. Retail-gap cluster now. */
    const wCluster = clusterRetail(dropLowOutliers(clusterPool))
      .slice().sort((a, b) => (anchorWeight(subject, b) - anchorWeight(subject, a)) ||
        String(b.date || '').localeCompare(String(a.date || '')) || (a.amount - b.amount) || anchorTie(a, b));
    const _wOldestMo = Math.max.apply(null, wCluster.slice(0, 3)
      .map(r => r.date ? (now - Date.parse(r.date)) / (30.44 * 864e5) : 0).concat([0]));
    const _wLabel = (_wOldestMo > 36 || !widenedPool.length) ? '60mo/any sqft/25mi' : '36mo/sqft \u00b150%';
    if (wCluster.length) {
      const wBest = wCluster.slice(0, 3).map(r => { const ev = auditSaleEvidence(r); return { address: r.address, amount: Math.round(r.amount),
        date: r.date || null, beds: r.beds != null ? r.beds : null, baths: r.baths != null ? r.baths : null,
        sqft: r.sqft || null, source: (r.source && !AUDIT_GENERIC_SOURCES.test(String(r.source).trim())) ? r.source : 'source not recorded', sourceUrl: r.sourceUrl || '',
        sourceRef: r.sourceRef || r.sourceRecordId || r.recordId || r.parcel || r.apn || r.mlsId || r.deedRef || null,
        soldStatus: r.soldStatus || r.saleStatus || r.status || null,
        subdivision: r.subdivision || null, neighborhood: r.neighborhood || null,
        yearBuilt: num(r.yearBuilt != null ? r.yearBuilt : r.year_built),
        lotSizeSqft: num(r.lotSizeSqft != null ? r.lotSizeSqft : (r.lotSqft != null ? r.lotSqft : r.lotSize)),
        lotAcres: num(r.lotAcres != null ? r.lotAcres : r.acres),
        propertyType: r.propertyType || null, style: r.style || null,
        condition: r.conditionText || r.condition || null,
        renovated: r.renovated === true ? true : (r.renovated === false ? false : null),
        units: num(r.units),
    buildings: num(r.buildings),
    construction: r.construction ? String(r.construction).slice(0, 60) : null,
    enrichment: r.enrichment && typeof r.enrichment === 'object'
      ? { matched: r.enrichment.matched === true, method: r.enrichment.method || null,
          source: r.enrichment.source ? String(r.enrichment.source).slice(0, 100) : null,
          fieldsFilled: Array.isArray(r.enrichment.fieldsFilled) ? r.enrichment.fieldsFilled.slice(0, 16) : [] } : null,
    enrichmentConflicts: Array.isArray(r.enrichmentConflicts) ? r.enrichmentConflicts.slice(0, 6) : null, valueKind: r.valueKind || r.recordType || r.amountKind || null, classification: r.classification || null, sourceKind: r.sourceKind || null, priceKind: r.priceKind || null,
        distance: r.distance != null ? r.distance : null,
        latitude: r.latitude != null ? r.latitude : null, longitude: r.longitude != null ? r.longitude : null,
    latitude: r.latitude != null ? r.latitude : null, longitude: r.longitude != null ? r.longitude : null,
        pricePerSqft: (num(r.amount) > 0 && num(r.sqft) > 0) ? Math.round(num(r.amount) / num(r.sqft) * 100) / 100 : null,
        evidenceClass: compEvidenceClass(r), evidenceLabel: COMP_EVIDENCE_LABEL[compEvidenceClass(r)],
        factorBreakdown: compFactorBreakdown(subject, r, ppsf || null),
        missingFactors: compMissingFactors(subject, r, ppsf || null),
        adjustedAmount: Math.round(r.amount), adjustmentNotes: [ev.verified ? 'widened close-match — raw verified price' : 'widened close-match — reported amount, sale unverified'], widenedTime: true, verified: ev.verified ? 'fed-sale' : 'unverified-anchor',
        why: (ev.verified ? 'verified sold comp' : 'selected anchor — reported amount, sale unverified') + ' — WIDENED close-match (' + _wLabel + '), LOW, hand-check' }; });
      const amts = wBest.map(r => r.amount).sort((a, b) => a - b);
      return { deterministic: true, thin: true, closeMatchThin: true, widenedCloseMatch: true,
        noAnchor: false, doNotStamp: true, arv: priorArv > 0 ? Math.round(priorArv) : weightedP40(wBest, subject),
        arvLow: priorArv > 0 ? Math.round(priorArv) : amts[0],
        arvHigh: priorArv > 0 ? Math.round(priorArv) : amts[amts.length - 1], best3: wBest, anchorCount: wBest.length, priorArv: priorArv || null,
        confidence: 'low',
        basis: 'widened close-match (' + _wLabel + ') — ' + wBest.length + ' selected anchor(s) (sale verification per audit trail), LOW confidence, NOT stamped',
        verify: [anchorVerifyLine(wBest), 'Widened close-match (' + _wLabel + ', bed/bath cluster) — LOW, NOT stamped; hand-check before offering. Legal/APN from free county GIS or honest NOT FOUND.'] };
    }
  }
  /* Close-match thin (Dec 17 Kinston): 1-2 verified anchors and no
     prior used to blank ARV/MAO/LAO entirely. Doctrine: widened/
     close-match prices LOW and labeled, never blank for a found
     house. Conservative lowest anchor, doNotStamp, hand-check. */
  if (best3.length >= 1 && !(priorArv > 0)) {
    const amts = best3.map(r => r.amount).sort((a, b) => a - b);
    return { deterministic: true, thin: true, closeMatchThin: true, noAnchor: false, doNotStamp: true,
      arv: weightedP40(best3, subject), arvLow: amts[0], arvHigh: amts[amts.length - 1], best3, anchorCount: best3.length,
      confidence: 'low', basis: 'close-match thin \u2014 ' + best3.length + ' selected anchor(s) (sale verification per audit trail), LOW confidence, NOT stamped',
      priorArv: null,
      verify: [anchorVerifyLine(best3), 'Only ' + best3.length + ' selected anchor(s) even widened \u2014 close-match LOW read (weighted p40 of adjusted anchors), NOT saved/stamped; hand-check before offering.'] };
  }
  return { deterministic: true, thin: true, noAnchor: best3.length === 0, doNotStamp: true, arv: priorArv > 0 ? Math.round(priorArv) : null, arvLow: priorArv || null, arvHigh: priorArv || null, best3, anchorCount: best3.length, confidence: 'low',
    basis: best3.length ? 'thin \u2014 ' + best3.length + ' selected anchor(s), headline prior/deal-room ARV stands' : 'thin \u2014 selected anchors unavailable', priorArv: priorArv || null,
    verify: [best3.length
      ? 'Only ' + best3.length + ' selected anchor(s) \u2014 deterministic anchors shown, headline is prior/deal-room ARV, NOT a new stamped read. Nothing stamped.'
      : 'Paid comp feed disconnected (Troy, Dec 20) — owned canonical/county evidence only; headline is prior/deal-room ARV, NOT a new comp read. Nothing stamped.'] };
}
/* Dec 20 wrapper: attaches selectionExplanation to every
   deterministic read (all branches incl. thin/no-anchor) without
   touching inner selection/math. Explanation pool = fed rows as
   handed in; subject copy mirrors the inner assumed-1-bath rule so
   missing-factor labels match the screen that ran. */
function deterministicComps(subject, sales, priorArv) {
  let subjE = sanitizeAssumedFields(subject || {});
  const _svQ = subjectVerificationFor(subjE);
  const _subjYrE = num(subjE.yearBuilt);
  const poolE = (sales || []).filter(r => {
    if (!r || !r.address || !(num(r.amount) > 0)) return false;
    const _cYr = num(r.yearBuilt);
    if (_cYr && _cYr >= 2020 && _subjYrE && _subjYrE > 1600 && (_subjYrE <= 1985 || (_cYr - _subjYrE) >= 40)) return false;
    return true;
  });
  /* Rule 1: Quarantined properties produce NO ARV — flag and stop, never guess. */
  if (isQuarantined(_svQ, subjE)) {
    const qDet = {
      deterministic: true,
      quarantined: true,
      quarantineHold: true,
      manualReviewRequired: true,
      thin: true,
      noAnchor: true,
      doNotStamp: true,
      stampable: false,
      arv: null,
      arvLow: null,
      arvHigh: null,
      headlineArv: null,
      best3: [],
      anchorCount: 0,
      qualifiedSelectedCount: 0,
      screenOnlySelectedCount: 0,
      confidence: 'low',
      subjectVerification: _svQ,
      expansionDisclosure: {
        searchOrder: 'stopped — subject quarantined before ARV math',
        tierLabel: null,
        farthestSelectedMi: null,
        widenedArea: false,
        widenedTime: false,
        neighborhoodEvidence: [],
      },
      basis: 'QUARANTINED — no ARV produced (' + _svQ.reasons.join('; ') + '). Flagged for manual review; never guessed.',
      insufficientReason: 'QUARANTINED — ' + _svQ.reasons.join('; ') + '. No ARV/MAO/LAO produced.',
      verify: ['QUARANTINED — no ARV produced; flag and stop, never guess. ' + _svQ.reasons.join('; ')],
    };
    qDet.selectionExplanation = compSelectionExplanation(subjE, qDet, poolE);
    return qDet;
  }
  const det = deterministicCompsInner(subjE, sales, priorArv);
  det.selectionExplanation = compSelectionExplanation(subjE, det, poolE.length ? poolE : (det.best3 || []));
  const _sel = det.best3 || [];
  det.qualifiedSelectedCount = _sel.filter(a =>
    (a.compQuality || compQualification(subjE, a).status) === 'qualified').length;
  det.screenOnlySelectedCount = _sel.filter(a =>
    (a.compQuality || compQualification(subjE, a).status) === 'screen-only').length;
  const _dists = _sel.map(a => num(a.distance)).filter(d => d != null);
  det.expansionDisclosure = {
    searchOrder: 'immediate neighborhood first (COMP_TIERS T0→T4); expansion only when qualified sales are insufficient',
    tierLabel: det.tierLabel || null,
    farthestSelectedMi: _dists.length ? Math.max.apply(null, _dists) : null,
    widenedArea: _sel.some(a => a.widenedArea), widenedTime: _sel.some(a => a.widenedTime),
    neighborhoodEvidence: _sel.map(a => a.subdivision || a.neighborhood || 'unknown — not on comp record'),
  };
  det.subjectVerification = _svQ;
  if (_svQ.verdict === 'INSUFFICIENT') {
    det.doNotStamp = true; det.thin = true; det.confidence = 'low';
    det.verify = (det.verify || []).concat(['Subject identity ' + _svQ.verdict +
      ' — no Approved ARV on an unresolved subject; SCREEN/REVIEW only. ' + _svQ.reasons.join('; ')]);
  }
  if (det.qualifiedSelectedCount < 3) {
    det.doNotStamp = true;
    if (!det.thin && _sel.length >= 3) { det.thin = true; det.confidence = 'low'; }
  }
  return det;
}
async function canonicalFromDealRoom(event, address) {
  try {
    const store = compsCacheStore(event, 'deal-rooms'); if (!store) return null;
    const idx = await store.get('deal:index', { type: 'json' });
    const ids = idx && Array.isArray(idx.ids) ? idx.ids.slice(-60) : [];
    for (const id of ids) {
      const d = await store.get('deal:' + id, { type: 'json' });
      if (d && streetKey(d.address) === streetKey(address)) return d;
    }
  } catch (e) {}
  return null;
}
async function attomSales(subject) {
  const key = String(process.env.ATTOM_API_KEY || '').trim(); if (!key) return [];
  try {
    const m = String(subject.address).match(/^(.+?),\s*(.+?),\s*([A-Z]{2})\s*(\d{5})?/i); if (!m) return [];
    const u = 'https://api.gateway.attomdata.com/propertyapi/v1.0.0/sale/snapshot?address1=' + encodeURIComponent(m[1]) + '&address2=' + encodeURIComponent(m[2] + ', ' + m[3] + ' ' + (m[4] || '')) + '&radius=1&minsaleamt=10000';
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 4000); /* canonical never hangs on a feed */
    const res = await fetch(u, { headers: { apikey: key, Accept: 'application/json' }, signal: ctrl.signal })
      .finally(() => clearTimeout(timer));
    if (!res.ok) return [];
    const data = await res.json();
    const rows = (data && data.property) || [];
    return rows.map(r => { const s = r.sale || {}; const b = r.building || {}; const sz = b.size || {}; const rm = b.rooms || {};
      return { address: (r.address && r.address.oneLine) || '', amount: num(s.amount && s.amount.saleamt), date: (s.amount && s.amount.saledate) || null, beds: num(rm.beds), baths: num(rm.bathstotal), sqft: num(sz.livingsize), source: 'ATTOM' }; }).filter(r => r.address && r.amount > 0);
  } catch (e) { return []; }
}

/* CACHE-HIT LOCK (round 4, Brenda live flip after round 3): the
   same-day cache returned BEFORE the headline lock, so a poisoned
   first read today ($80K) served all day and the lock never ran;
   baked-in NOT FOUND legal likewise never refreshed. Every cached
   payload now passes the established-headline lock and a legal
   refresh before it can leave the function. */
async function lockCachedPayload(event, subject, payload, opts, room) {
  if (!payload) return payload;
  let out = payload;
  try {
    const headlineRec = await headlineGet(event, subject);
    /* Prior/deal-room/stamped ARV sent by the surface outranks a
       persisted headline: a poisoned first read can persist itself
       as the headline ($80K Brenda), and the established prior is
       the correction. */
    let established = establishedFor(headlineRec, opts && opts.systemArv, room, subject, opts && opts.systemArvProvenance, opts && opts.systemArvAnchors);
    /* B2: a legacy unverified headline is preserved in the store
       and surfaced marked historical/unverified — it never locks
       the served payload. */
    const hist = historicalHeadline(headlineRec);
    if (hist && !established) out = Object.assign({}, out, { historicalHeadline: hist });
    /* Cached legacy headlineHeld with no trusted established record
       RELEASES on serve: value preserved as historical/screen, lock
       + stamp removed. Troy-edit, true 2224 seed, and evidence-
       complete exact3 cached reads still hold. Fresh verified
       anchors alone never validate a legacy held number. */
    if (!established && out.headlineHeld) {
      const seedC = seedHeadline(subject);
      const holdTrusted = (out.headlineProvenance === 'troy-edit' && exact3EvidenceComplete(out.best3, subject && subject.address)) ||
        !!(seedC && Math.round(out.arv || 0) === seedC.arv) ||
        ((out.headlineProvenance === 'exact3' || out.headlineProvenance === 'documented-exact-supersede') &&
          exact3EvidenceComplete(out.best3, subject && subject.address));
      if (!holdTrusted) out = Object.assign({}, out, { headlineHeld: false,
        stampable: false, doNotStamp: true,
        historicalHeadline: out.historicalHeadline || hist || {
          arv: Math.round(out.arv), provenance: out.headlineProvenance || null,
          historical: true, unverified: true, trusted: false,
          label: 'historical/unverified headline — retained for record, does not lock the current result' } });
    }
    if (established && !(+out.arv > 0)) {
      /* Round7 Loviette/Terry Analyze withheld: in-thread headline
         exists (persisted/contact/deal-room) — Analyze NEVER
         withheld. Headline money + its anchors stand. */
      const pool = await anchorPoolGet(event, subject).catch(() => []);
      const best3 = (out.best3 && out.best3.length) ? out.best3
        : (established.anchors && established.anchors.length) ? established.anchors : pool.slice(0, 3);
      const math0 = offerMath(established.arv, out.repairs != null ? out.repairs : 30000);
      out = Object.assign({}, out, { arv: Math.round(established.arv),
        arvLow: Math.round(established.arv), arvHigh: Math.round(established.arv),
        headlineArv: Math.round(established.arv), headlineHeld: true, thin: true,
        doNotStamp: true, confidence: 'low', best3, anchorCount: best3.length,
        mao: math0.mao, lao: math0.lao, spread: math0.spread, tier: math0.tier, tierLabel: math0.tierLabel,
        modeLabel: 'Headline lock — established in-thread ARV stands in Analyze, nothing stamped',
        basis: 'headline lock — established ARV $' + Math.round(established.arv).toLocaleString() +
          ' (same read as in-thread Run Comps) stands; fresh Analyze anchors unavailable/thin',
        verify: ['Established headline from in-thread/persisted read — Analyze shows the same numbers, never withheld. Hand-check before offering.'] });
    } else if (established && Math.round(out.arv) !== Math.round(established.arv)) {
      const det = applyHeadlineLock(subject, Object.assign({}, out, {
        best3: out.best3 || [], anchorCount: out.anchorCount != null ? out.anchorCount : (out.best3 || []).length,
      }), established);
      if (det.headlineHeld) {
        const math = offerMath(det.arv, out.repairs != null ? out.repairs : 30000);
        out = Object.assign({}, out, det, { mao: math.mao, lao: math.lao, spread: math.spread,
          tier: math.tier, tierLabel: math.tierLabel,
          modeLabel: 'Headline lock — established ARV stands, fresh set screen-only, nothing stamped',
          note: 'Thin read — do not stamp new ARV/MAO.' });
      }
    }
  } catch (e) {}
  try {
    /* Dec24 Troy: NO pool adjustment on cache serve. Fresh run
       already priced/adjusted before caching; re-adjusting on
       cache-hit flipped Plainfield Screen $145,400 -> $124,673.
       Cache-hit returns identical trio/anchors as cached. */
    let _clShared; const _legalOnce = async () => {
      if (_clShared === undefined) _clShared = await subjectCountyLegal(subject.address, event).catch(() => null);
      return _clShared; }; /* Dec24: one bounded legal call, never two sequential */
    const sj = out.subject || {};
    if (!sj.legalAmbiguous && (!sj.legal || /^not found$/i.test(String(sj.legal)) || !sj.apn)) { /* Dec24 APN gains run2 + p0-23: ambiguous never backfills a single APN */
      const cl = await _legalOnce();
      if (cl && cl.ambiguous) {
        out = Object.assign({}, out, { subject: Object.assign({}, sj, {
          legal: 'NOT FOUND', apn: null, owner: null, legalAmbiguous: true,
          legalCandidates: Array.isArray(cl.candidates) ? cl.candidates : (sj.legalCandidates || null),
          legalStatus: cl.status || ('AMBIGUOUS — ' + ((cl.candidates && cl.candidates.length) || 2) + ' county parcels match this address (specify unit/owner)') }) });
      } else {
        if (cl) { if (subject.beds == null && cl.beds > 0) subject.beds = cl.beds;
          if (subject.baths == null && cl.baths > 0) subject.baths = cl.baths;
          if (!(subject.sqft > 0) && cl.sqft > 0) subject.sqft = cl.sqft;
          if (!(subject.appraisedValue > 0) && cl.appraisedValue > 0) subject.appraisedValue = cl.appraisedValue; }
        if (cl && (cl.legal || cl.apn) && !(Number(cl.ambiguous) > 1 || (Array.isArray(cl.candidates) && cl.candidates.length > 1)) &&
          !(out.countyEvidence && out.countyEvidence.subjectFacts && out.countyEvidence.subjectFacts.legalAmbiguous)) {
          out = Object.assign({}, out, { subject: Object.assign({}, sj, {
            legal: (sj.legal && !/^not found$/i.test(String(sj.legal))) ? sj.legal : (cl.legal || sj.legal || 'NOT FOUND'),
            apn: sj.apn || cl.apn || null, county: cl.county || sj.county || null,
            owner: cl.owner || sj.owner || null, legalStatus: sj.legalStatus || cl.status }) });
        }
      }
    }
  } catch (e) {}
  return ensureCanonicalAudit(out, subject);
}

function cleanSubjectAddress(a){
  var s=String(a||'').trim();
  if(/^0+\b/.test(s)){
    var rest=s.replace(/^0+\s+(?:on\s+)?/i,'');
    var m=rest.match(/\b([1-9]\d{0,5}\s+(?:[A-Za-z0-9.'-]+\s+){0,4}?(?:St|Street|Ave|Avenue|Rd|Road|Dr|Drive|Ln|Lane|Ct|Court|Blvd|Boulevard|Way|Ter|Terrace|Pl|Place)\b[^,]*)/i);
    if(m){ var tail=s.slice(s.indexOf(',')>=0?s.indexOf(','):s.length); return (m[1].trim()+tail).trim(); }
  }
  return s;
}
/* Dec 25 Troy: hook AI reader into comps surface (LOCAL, held —
   no deploy without his go). Reader selects fed county sale IDs
   only; code rehydrates facts; gate unchanged. It NEVER overrides
   payload ARV/MAO/LAO/valuationApproved — it attaches an audit
   read (aiReader) beside the deterministic headline. Grok-via-
   OpenRouter existing credit only with env
   CC_COMPS_AI_READER_ALLOW_EXISTING_CREDIT=1 (Troy's call);
   CC_COMPS_AI_READER_OFF=1 kills it. Bounded inside the handler
   time budget; skipped honestly when no time remains. */
async function attachAiReader(payload, subject, sales, opts) {
  opts = opts || {};
  if (process.env.CC_COMPS_AI_READER_OFF === '1' && !opts.force) {
    payload.aiReader = { status: 'off', ai: null, attempts: [] };
    return payload;
  }
  const remaining = opts.deadlineMs ? opts.deadlineMs - Date.now() : 6000;
  if (remaining < 2500 && !opts.completeFn) {
    payload.aiReader = { status: 'skipped-time-budget', ai: null, attempts: [],
      reviewReasons: ['AI reader skipped: ' + Math.max(0, remaining) + 'ms left in comps budget'] };
    return payload;
  }
  try {
    const reader = require('./cc-comps-ai-reader.js');
    const r = await reader.readCompsWithAI({
      subject, sales: (sales || []).slice(0, 30),
      listing: payload.listing, repairs: payload.repairs,
      allowExistingCredit: process.env.CC_COMPS_AI_READER_ALLOW_EXISTING_CREDIT === '1',
      timeoutMs: Math.max(1500, Math.min(6000, remaining - 500)),
      completeFn: opts.completeFn,
    });
    payload.aiReader = { status: r.status, ai: r.ai || null, attempts: r.attempts || [],
      exactBest: r.exactBest != null ? r.exactBest : null,
      exactCount: r.exactCount != null ? r.exactCount : null,
      selected: r.selected || [], excluded: r.excluded || [],
      read: r.read || '', verify: r.verify || [],
      reviewReasons: r.reviewReasons || [], label: r.label || null,
      readerValuationApproved: r.valuationApproved === true };
  } catch (e) {
    payload.aiReader = { status: 'error', ai: null, attempts: [],
      reviewReasons: ['AI reader error: ' + String(e && e.message || e).slice(0, 200)] };
  }
  return payload;
}

exports.handler = async (event) => {
  if (event.httpMethod !== 'OPTIONS' && !ccAuth.isAdmin(event)) return { statusCode: 401, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }, body: JSON.stringify({ error: 'Not signed in.' }) }; /* raw-401 Dec 20: protected/PII endpoint — 401 JSON signed-out, defense in depth behind gate.ts; signed-in behavior unchanged */
  const corsHeaders = {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  };
  if (event.httpMethod === 'OPTIONS') return { statusCode: 204, headers: corsHeaders, body: '' };
  if (event.httpMethod !== 'POST') return json(405, corsHeaders, { status: 'error', error: 'Method Not Allowed' });

  let body;
  try { body = JSON.parse(event.body || '{}'); }
  catch (e) { return json(400, corsHeaders, { status: 'error', error: 'Bad JSON body' }); }

  const subject = (body.subject && typeof body.subject === 'object') ? body.subject : {};
  subject.address = cleanSubjectAddress(String(subject.address || body.address || '').slice(0, 200));
  /* City/state/zip as separate fields (contact-record shape) join
     the address server-side: street-only + city/state used to miss
     county evidence (state unrecognized), legal lookup, and the
     canonical cache identity every other surface keys on. Only
     fills what the address itself lacks; never overrides it. */
  subject.city = String(subject.city || body.city || '').replace(/[^A-Za-z .'-]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60) || null;
  const _stRaw = String(subject.state || body.state || '').trim().toLowerCase();
  subject.state = (STATE_ABBR_ALL[_stRaw] || (STATE_CODES.has(_stRaw) ? _stRaw : '')).toUpperCase() || null;
  subject.zip = String(subject.zip || subject.postalCode || body.zip || body.postalCode || '').replace(/\D/g, '').slice(0, 5) || null;
  if (subject.address && !/,/.test(subject.address) && (subject.city || subject.state)) {
    subject.address = subject.address + (subject.city ? ', ' + subject.city : '') +
      (subject.state ? ', ' + subject.state : '') + (subject.zip ? ' ' + subject.zip : '');
  } else if (subject.address && subject.zip && !/\b\d{5}(?:-\d{4})?\b/.test(subject.address)) {
    subject.address = subject.address + ' ' + subject.zip;
  }
  if (!subject.address) return json(400, corsHeaders, { status: 'error', error: 'Body needs subject.address' });
  subject.beds = num(subject.beds); subject.baths = num(subject.baths);
  subject.sqft = num(subject.sqft); subject.yearBuilt = num(subject.yearBuilt);
  /* Dec 20 transparency-only subject factors (never scored here) */
  subject.subdivision = subject.subdivision ? String(subject.subdivision).slice(0, 80) : null;
  subject.neighborhood = subject.neighborhood ? String(subject.neighborhood).slice(0, 80) : null;
  subject.lotSizeSqft = num(subject.lotSizeSqft != null ? subject.lotSizeSqft : (subject.lotSqft != null ? subject.lotSqft : subject.lotSize));
  subject.lotAcres = num(subject.lotAcres != null ? subject.lotAcres : subject.acres);
  subject.propertyType = subject.propertyType ? String(subject.propertyType).slice(0, 60) : '';
  subject.style = subject.style ? String(subject.style).slice(0, 60) : null;
  subject.conditionText = (subject.conditionText || subject.condition) ? String(subject.conditionText || subject.condition).slice(0, 80) : null;
  subject.units = num(subject.units);
  subject.county = subject.county ? String(subject.county).slice(0, 60) : null;
  subject.marketDensity = (subject.marketDensity || subject.density || subject.ruralUrban)
    ? String(subject.marketDensity || subject.density || subject.ruralUrban).slice(0, 40) : null;
  subject.isLot = subject.isLot === true;
  subject.appraisedValue = num(subject.appraisedValue); /* round10 known county appraised rides subject */
  subject.apn = normApn(subject.apn || subject.parcelNumber || subject.parcel_number || body.apn) || null;
  const sales = trimSales((Array.isArray(body.sales) ? body.sales : []).map(cleanSale).filter(Boolean));
  // Dec 12, 2026 (make-me-an-offer bot): the bot hook budget is 22s
  // end-to-end, so the bot caps this call (body.budgetMs). Clamped so
  // a caller can only shorten, never stretch past the Netlify-safe
  // TOTAL_BUDGET_MS the pages already run on.
  const budgetMs = Math.max(5000, Math.min(TOTAL_BUDGET_MS, num(body.budgetMs) || TOTAL_BUDGET_MS));
  const repairs = subject.isLot ? 0 : (num(body.repairs) != null ? Math.max(0, num(body.repairs)) : 30000);
  /* B2: client-asserted systemArvProvenance never independently
     earns server trust. exact3/documented claims must carry
     systemArvAnchors that re-pass auditSaleEvidence here;
     seed-exact3 claims are dropped (2224 seed stands only via the
     server seedHeadline path); troyEdit stands distinguishable.
     Browser/contact/localStorage/pool/thin re-entry blocked here,
     before any pricing/headline. */
  const clientAnchors = (Array.isArray(body.systemArvAnchors) ? body.systemArvAnchors.slice(0, 6) : [])
    .map(cleanSale).filter(Boolean);
  const clientClaimTrusted = provenanceClaimTrusted(body.troyEdit === true ? 'troy-edit' : body.systemArvProvenance, clientAnchors, subject && subject.address); /* r13 troyEdit assertion alone never trusted */
  const opts = {
    repairs,
    askingPrice: num(body.askingPrice),
    systemArv: clientClaimTrusted ? num(body.systemArv) : null,
    systemArvProvenance: body.troyEdit === true ? 'troy-edit' : (body.systemArvProvenance || null),
    systemArvAnchors: clientAnchors,
    rejectedPriorArv: (num(body.systemArv) > 0 && !clientClaimTrusted)
      ? Math.round(num(body.systemArv)) : null,
  };

  // Trim + strip surrounding quotes: a pasted key with whitespace or
  // quotes is an instant Google 400 API_KEY_INVALID on every model.
  const apiKey = String(process.env.GEMINI_API_KEY || '').trim().replace(/^["']|["']$/g, '').trim();

  if (body.mode === 'trulia') {
    if (!apiKey) return json(200, corsHeaders, { status: 'error', mode: 'trulia', url: null });
    const r = await tryTrulia(apiKey, subject.address, Date.now() + budgetMs);
    return json(200, corsHeaders, { status: r.url ? 'ok' : 'not-found', mode: 'trulia', url: r.url, model: r.model || null, attempts: r.attempts });
  }

  // Dedicated listing mode: browser fires this in parallel with the
  // comps call; it must answer on its own every run.
  if (body.mode === 'listing') {
    const lhit = await listingCacheGet(event, subject);
    if (lhit) return json(200, corsHeaders, Object.assign({}, lhit, { cached: true }));
    /* Dec 24: Gemini-then-Grok sequential each got a FRESH 24s
       deadline (48s total > Netlify 26s/client 25s) — Grok leg died
       with the function, triangle stayed. ONE shared 18s deadline,
       Grok races Gemini in parallel (Troy: Grok carrying). */
    const listingDeadline = Date.now() + Math.min(budgetMs, 18000);
    const [gemR, grokR] = await Promise.all([
      apiKey ? tryListing(apiKey, subject.address, listingDeadline).catch(() => ({ listing: null, attempts: [] }))
             : Promise.resolve({ listing: null, attempts: [] }),
      tryListingGrok(subject.address, listingDeadline).catch(() => ({ listing: null, attempts: [{ model: 'grok', error: 'exception' }] })),
    ]);
    let r = gemR && gemR.listing
      ? { listing: gemR.listing, model: gemR.model, sources: gemR.sources,
          attempts: (gemR.attempts || []).concat(grokR.attempts || []), grok: false }
      : { listing: grokR.listing, model: grokR.model, sources: grokR.sources,
          attempts: (gemR.attempts || []).concat(grokR.attempts || []), grok: !!grokR.listing };
    if (!r.listing) {
      /* Dec 23: Gemini credits depleted must say so — generic
         "not checked" hid the cause on every house. Exact LISTED
         gate unchanged; client falls back to the listing feed. */
      const cs = geminiCreditState(r.attempts);
      try { console.log('listing-check failed', JSON.stringify({ address: subject && subject.address, geminiKeyPresent: !!apiKey, geminiCreditState: cs, attempts: r.attempts, diag: diagLine(r.attempts, []) })); } catch (e) {}
      return json(200, corsHeaders, { status: 'error', mode: 'listing', geminiCreditState: cs,
        listing: { status: 'not-checked', listed: false, verifiedClear: false,
          label: (cs === 'exhausted'
            ? 'No listing found — not verified clear (Gemini credits depleted)'
            : 'No listing found — not verified clear')
            + (() => { const ga = (r.attempts || []).filter(a => /grok/i.test(a.model || ''));
                const ge = ga.length && (ga[ga.length - 1].error || (ga[ga.length - 1].httpStatus ? 'HTTP ' + ga[ga.length - 1].httpStatus : ''));
                return ge ? ' (Grok: ' + ge + (ge === 'HTTP 402' ? ' — xAI prepaid credits depleted / spending limit; top-up needed' : '') + ')' : ''; })() },
        listingAttempts: r.attempts, diag: diagLine(r.attempts, []) });
    }
    const gated = gateListing(r.listing, subject.address, 'listing');
    const lpayload = { status: 'ok', mode: 'listing', model: r.model,
      sources: r.sources, listingAttempts: r.attempts,
      listing: r.grok ? grokListingLabel(gated, r.model) : gated };
    await listingCacheSet(event, subject, lpayload); // first gated result (listed PASS stands) wins today
    return json(200, corsHeaders, lpayload);
  }

  // DETERMINISTIC: fresh/force ignored — canonical deal-room facts/prior win; verified
  // anchors only; thin identical cached. No Gemini ARV/anchors.
  {
    const troyEdit = false; /* r13 manual override cannot bypass sold-only gate; recorded as rejectedPrior/manual reference only */
    const manualEditClaim = body.troyEdit === true && num(body.systemArv) > 0;
    /* Legal lookup starts NOW, in parallel with grounding: NC OneMap
       takes 5-6s+ live and starting it after grounding aborted it
       against the function budget (Welverly NOT FOUND). */
    const legalPromise = subjectCountyLegal(subject.address, event).catch(() => null);
    /* Dec 23 (2175 Broadway Ave blank race): evidence took 18-22s
       (PAO enrichment stragglers) and this 17s race discarded
       anchors/facts already in hand — house blanked 2 of 5 runs.
       Evidence now self-bounds enrichment at 16s and salvages
       partials; if the core legs still run long, grace-wait the
       SAME promise up to 21s total instead of throwing it away
       (a retry would re-pay the whole leg). Sentinel separates
       "timed out" from a legitimately empty/null result. */
    const evidenceStart = Date.now();
    const EVIDENCE_TIMEOUT = { __evidenceTimeout: true };
    /* Dec 25 daily check: Greenville run2 24.5s — evidence grace
       (21s) + legal race (6s) stacked past the main client's 24s
       kill and the daily <20s bound. Evidence salvage stays
       (16s deadline/17s race), grace+legal now land inside
       ~19.5s total on the main surface (budgetMs 14000, client
       24s); default/large budgets keep Dec 23/24 21s grace. */
    const evidenceCapMs = 21000; /* Dec26 daily: main-surface 18.5s cap blanked Birmingham/Taylor main cards while Conversations (21s) showed Screen trio — one cap every surface, inside 24s client kill */
    const rawEvidencePromise = (countyEvidence && process.env.CC_COUNTY_EVIDENCE_OFF !== '1')
      ? countyEvidence.evidenceFor({ address: subject.address, city: subject.city || '', state: subject.state || '', zip: subject.zip || '', county: subject.county || '' }, null, event, { deadlineMs: 18000, bypassCache: !!(compAi && compAi.isFreshRun()) }).catch(() => null)
      : Promise.resolve(null);
    const evidencePromise = Promise.race([rawEvidencePromise,
      new Promise(r => setTimeout(() => r(EVIDENCE_TIMEOUT), 17000))]);
    const room = await canonicalFromDealRoom(event, subject.address);
    if (room && room.address && !/\b\d{5}(?:-\d{4})?\b/.test(subject.address)) {
      const rz = String(room.address).match(/\b(\d{5})(?:-\d{4})?\b/);
      if (rz) subject.address = subject.address + ' ' + rz[1]; /* canonical ZIP from deal room */
    }
    if (room) {
      if (num(room.beds) != null) subject.beds = num(room.beds);
      if (num(room.baths) != null) subject.baths = num(room.baths);
      if (num(room.sqft) != null) subject.sqft = num(room.sqft);
      const _seed=seedHeadline(subject);
      if (_seed) { opts.systemArv = _seed.arv; opts.systemArvProvenance = 'seed-exact3'; }
      else if (num(room.arv) > 0 && !(opts.systemArv > 0) &&
          provenanceClaimTrusted(room.arvProvenance, room.anchors || room.best3, subject && subject.address)) {
        opts.systemArv = num(room.arv); opts.systemArvProvenance = room.arvProvenance;
        opts.systemArvAnchors = distinctAnchors(room.anchors || room.best3 || [], subject.address).slice(0, 3);
      } /* B2: deal-room exact3 label without evidence anchors never prices/headlines */
    }
    /* Round7: persisted headline resolved BEFORE pricing/cache.
       It used to be read after deterministicComps, so a no-anchor
       Analyze det (arv null) never saw the in-thread headline and
       withheld Loviette $153K / Terry $140K even with APN. */
    const _seedFacts = seedHeadline(subject);
    if (_seedFacts) { if (subject.beds == null) subject.beds = 2; if (subject.baths == null) subject.baths = 1;
      if (!(subject.sqft > 0)) subject.sqft = 888; }
    /* Rule 4: baths come from county records or are marked unknown (null), never inferred. */
    Object.assign(subject, sanitizeAssumedFields(subject));
    /* CANONICAL IDENTITY JOIN (Dec 18 round2): a ZIP-less / city-less
       surface form (Conversations contact, Check-a-House typed, PI
       blank ZIP) keyed 'nozip'/street-only and never joined the
       ZIP-known canonical cache/headline — each surface re-rolled
       its own anchors. Resolve identity from free county GIS first
       (only when incomplete; full-address surfaces stay parallel). */
    if (!/\b\d{5}(?:-\d{4})?\b/.test(subject.address) || !/,/.test(subject.address)) {
      const clId = await legalPromise.catch(() => null);
      if (clId) {
        if (clId.zip && !/\b\d{5}(?:-\d{4})?\b/.test(subject.address)) subject.address = subject.address + ' ' + clId.zip;
        if (clId.county && !subject.county) subject.county = clId.county;
        if (clId.apn && !subject.apn) subject.apn = normApn(clId.apn) || null;
        if (subject.beds == null && clId.beds > 0) subject.beds = clId.beds;
        if (subject.baths == null && clId.baths > 0) subject.baths = clId.baths;
        if (!(subject.sqft > 0) && clId.sqft > 0) subject.sqft = clId.sqft;
      }
    }
    const headlineRecEarly = troyEdit ? null : await headlineGet(event, subject).catch(() => null);
    const establishedEarly = troyEdit ? null : establishedFor(headlineRecEarly, opts.systemArv, room, subject, opts.systemArvProvenance, opts.systemArvAnchors);
    if (establishedEarly && establishedEarly.arv > 0 && !(opts.systemArv > 0))
      opts.systemArv = Math.round(establishedEarly.arv);
    let countyEv = await evidencePromise.catch(() => null);
    if (countyEv === EVIDENCE_TIMEOUT) {
      /* Grace-wait the same leg to 21s total (function limit 26s,
         Comps-tab client 24s) — never discard finished evidence. */
      const graceMs = Math.max(0, 21000 - (Date.now() - evidenceStart)); /* Dec26: same grace main + Conversations */
      countyEv = await Promise.race([rawEvidencePromise,
        new Promise(r => setTimeout(() => r(null), graceMs))]).catch(() => null);
    }
    /* Canonical rule (Dec 31): a partial-enrichment read gets ONE more enrichment
       attempt inside the function budget before it is used. */
    if (countyEv && countyEv !== EVIDENCE_TIMEOUT && countyEv.enrichmentPartial && countyEvidence && process.env.CC_COUNTY_EVIDENCE_OFF !== '1') {
      const _spent = Date.now() - evidenceStart;
      const _left = 20000 - _spent;
      if (_left >= 4000) {
        try {
          const _again = await Promise.race([
            countyEvidence.evidenceFor({ address: subject.address, city: subject.city || '', state: subject.state || '', zip: subject.zip || '', county: subject.county || '' }, null, event, { deadlineMs: Math.min(12000, _left - 500), bypassCache: true }).catch(() => null),
            new Promise(r => setTimeout(() => r(null), _left))]);
          if (_again && !_again.enrichmentPartial && !_again.sourceUnavailable && (_again.verifiedAnchorCount >= 3 || _again.subjectFacts)) countyEv = _again;
        } catch (eR) {}
      }
    }
    if (countyEv && countyEv.subjectFacts) {
      const f = countyEv.subjectFacts;
      if (subject.beds == null && f.beds > 0) subject.beds = f.beds;
      if ((subject.baths == null || subject.bathsAssumed || subject.bathsUnknown) && f.baths > 0) { subject.baths = f.baths; subject.bathsAssumed = false; subject.bathsUnknown = false; subject.countyBaths = f.baths; }
      if (!(subject.sqft > 0) && f.sqft > 0) subject.sqft = f.sqft;
      else if (subject.sqft > 0 && f.sqft > 0 && Math.round(Number(subject.sqft)) !== Math.round(Number(f.sqft))) subject.countySqft = f.sqft;
      if (!subject.propertyType && f.propertyType) subject.propertyType = f.propertyType;
      if (subject.units == null && f.units > 0) subject.units = f.units;
      if (!subject.yearBuilt && f.yearBuilt) subject.yearBuilt = f.yearBuilt;
      if (f.legalAmbiguous) {
        subject.apn = null; subject.legal = null; subject.owner = null;
        subject.legalAmbiguous = true;
        subject.legalCandidates = f.legalCandidates || null;
        subject.legalStatus = f.legalStatus || ('AMBIGUOUS — ' + ((f.legalCandidates && f.legalCandidates.length) || 2) + ' county parcels match this address');
      } else {
        if (!subject.apn && f.apn) subject.apn = normApn(f.apn) || null;
      }
      /* Dec 23 (43 Cherry): evidence subjectFacts carried county
         appraised $146,907 but handler never copied it, so the
         appraised fallback depended on the 6s legal race and the
         house blanked when legal lost. Copy it — fallback only. */
      if (!(subject.appraisedValue > 0) && f.appraisedValue > 0) subject.appraisedValue = f.appraisedValue;
      if (!subject.county && countyEv.county) subject.county = countyEv.county;
      if (f._factSource) subject._factSource = f._factSource;
      /* County parcel centroid only. Never a geocode, and never copied
         onto a subject whose county facts have no geometry. */
      if (subject.latitude == null && f.latitude != null && f.longitude != null
          && isFinite(Number(f.latitude)) && isFinite(Number(f.longitude))
          && Math.abs(Number(f.latitude)) <= 90 && Math.abs(Number(f.longitude)) <= 180
          && !(Number(f.latitude) === 0 && Number(f.longitude) === 0)) {
        subject.latitude = Number(f.latitude);
        subject.longitude = Number(f.longitude);
      }
    }
    const countyAnchors = ((countyEv && countyEv.anchors) || []).filter(a => a.verified)
      .map(a => cleanSale(a)).filter(Boolean);
    let hit = troyEdit ? null : await compsCacheGet(event, subject);
    /* Canonical rule: a cached PARTIAL read is not final — recompute so a complete
       read can replace it; compsCacheSet keeps the stored partial if still partial. */
    const _hitPartial = !!(hit && hit.countyEvidence && hit.countyEvidence.enrichmentPartial);
    if (_hitPartial) hit = null;
    /* Non-stampable same-day freeze must not block a surface now
       feeding >=3 exact selected anchors: recompute; a stampable
       result supersedes the cached screen read in compsCacheSet. */
    /* r5: pre-county-evidence same-day freeze must never serve when
       fresh county evidence fills facts / verified anchors the
       frozen payload lacks (live r4: 0 selected, Charlie facts blank). */
    /* r7: a frozen payload with <3 verified selected and no county
       evidence on it is pre-county poison — never serve it just
       because this run's evidence leg timed out (2224 live
       verified0). Recompute; headline lock still holds seed money. */
    /* Dec24 Troy identical-twice: thin hit WITH county evidence on
       it is a real read — serve identical, never re-roll (Plainfield
       $96,991->$88,000). Only pre-county poison (no countyEvidence
       at all, <3 verified) recomputes. */
    if (hit && (hit.best3 || []).filter(a => auditSaleEvidence(a).verified).length < 3 &&
        !hit.countyEvidence &&
        hit.headlineProvenance !== 'troy-edit') hit = null;
    if (hit && ((countyAnchors.length >= 3 &&
          (hit.best3 || []).filter(a => auditSaleEvidence(a).verified).length < 3) ||
        (countyEv && countyEv.subjectFacts && countyEv.subjectFacts.beds > 0 &&
          !(hit.subject && hit.subject.beds > 0)) ||
        (countyEv && countyEv.subjectFacts && countyEv.subjectFacts.yearBuilt > 0 &&
          !(hit.subject && hit.subject.yearBuilt > 0)) || /* p0-18: never serve a spec-less/no-yearBuilt freeze (e.g. Birmingham 2025 new-builds $116,935) once county yearBuilt is known */
        (hit.subject && !(hit.subject.beds > 0 || hit.subject.sqft > 0 || hit.subject.yearBuilt > 0) &&
          (hit.best3 || []).some(a => a && Number(a.yearBuilt) >= 2020)) ||
        (hit.stampable !== true &&
          sales.filter((r) => r.exactMatch && !r.excluded && !r.distressed).length >= 3))) hit = null;
    if (hit) { // same-day first read wins ONLY after headline lock + legal refresh
      let lockedHit = await lockCachedPayload(event, subject, hit, opts, room);
      try { const lc = await listingCacheGet(event, subject);
        if (lc && lc.listing) lockedHit = Object.assign({}, lockedHit, { listing: lc.listing }); } catch (e) {}
      if (!lockedHit.deterministicRefactor) { try { const _a=(lockedHit.best3||[]).concat(lockedHit.anchorPool||[]); lockedHit=Object.assign({},lockedHit,{deterministicRefactor:require('./cc-comps-deterministic.js').deterministicRefactor(subject,_a,{repairs})}); if(lockedHit.deterministicRefactor){lockedHit.deterministicRefactor.engineLabels={headline:'GROUNDING SCREEN (weightedP40)',deterministic:'COUNTY DETERMINISTIC (median PPSF)'};lockedHit.deterministicRefactor.headlineArv=lockedHit.arv||null;} } catch(e){} }
      await screenFallbackSet(event, subject, lockedHit).catch(() => null); /* Dec27 seed server fallback from valid cached Screen */
      const repC = lockedHit.isLot ? 0 : repairs;
      const mathC = offerMath(lockedHit.arv, repC);
      const _reAppr = cachedApprovalRevalidated(lockedHit);
      return json(200, corsHeaders, Object.assign({}, stripValuationApproval(lockedHit), { cached: true, cachedApprovalRevalidated: _reAppr, valuationApproved: _reAppr, panelStatus: _reAppr ? 'APPROVED' : 'REVIEW — NOT APPROVED', sharedCache: true, repairs: repC, mao: mathC.mao, lao: mathC.lao, spread: mathC.spread, tier: mathC.tier, tierLabel: mathC.tierLabel }));
    }
    /* Rule 4: baths come from county records or are marked unknown (null), never inferred. */
    Object.assign(subject, sanitizeAssumedFields(subject));
    let verified = sales.concat(countyAnchors);
    /* Persisted per-property anchor pool merges into every run:
       yesterday's verified anchors still price today, so a fresh
       partial roll cannot flip the cluster (round 3). */
    const pooledPrior = await anchorPoolGet(event, subject);
    if (pooledPrior.length) verified = mergeAnchorPool([{ best3: verified }, { best3: pooledPrior }])
      .map(a => Object.assign({ exactMatch: true }, a));
    if (verified.length < 3 && evidenceStart + 22500 - Date.now() > 4500) verified = verified.concat(await attomSales(subject)); /* Dec25: 4s feed never stacks past total bound */
    const _seedH=seedHeadline(subject);
    if(_seedH) verified=mergeAnchorPool([{best3:verified},{best3:_seedH.anchors}]).map(a=>Object.assign({exactMatch:true},a));
    let det = deterministicComps(subject, verified, opts.systemArv);
    let groundingModel = null, groundingSources = [], groundingDropped = [], groundingAttemptsAll = [];
    /* Lane B Dec 18: canonical latency was grounding-bound (30-60s
       Quick Offer/Verified blanks) — each grounding wave got a
       FRESH budgetMs deadline. Deterministic numbers never wait on
       Gemini: exact3/stampable (not thin) and proven retail
       close-match (>=2 anchors, ARV>0) return fast; grounding only
       hunts anchors when deterministic is truly thin (<2 anchors),
       under ONE shared deadline for both waves. */
    const detSufficient = det.arv > 0 && (det.best3 || []).length >= 2;
    if (det.thin && apiKey && !detSufficient && (evidenceStart + 20000 - Date.now()) > 4000) {
      // Troy Dec 15: Gemini must pull comps. Gemini finds anchors ONLY;
      // guardRead(requireVerified) rejects any anchor without date+
      // bed/bath+sqft+sourceUrl, same ZIP, exact bed/bath, sqft ±20%.
      // ARV is deterministic lowest-anchor math, never Gemini's number.
      /* Cap grounding inside the function budget: a long evidence
         leg (Broadway grace-wait) must not push grounding past
         the 26s limit / 24s client kill. */
      const groundingDeadline = Math.min(Date.now() + Math.max(budgetMs, 20000), evidenceStart + 20000); /* Dec26: main budgetMs 14000 must not starve grounding vs Conversations */ /* Dec24/25: evidence+grounding inside client 24s + daily bound */
      let g = await tryGrounding(apiKey, buildPrompt(subject, verified, Object.assign({ grounding: true }, opts)), groundingDeadline, buildShortGroundingPrompt(subject, opts));
      let widened = false;
      if (!g.read || (g.read.best3 || []).length < 3) {
        const w = await tryGrounding(apiKey, widenPrompt(subject), groundingDeadline, buildShortGroundingPrompt(subject, opts));
        widened = true;
        /* Merge, never replace: anchors from BOTH passes pool together
           (Dec 17 Kinston repeats disagreed because each pass threw
           the other's anchors away). */
        const pool = mergeAnchorPool([g.read, w.read].filter(Boolean));
        if (pool.length) {
          const base = (w.read && (w.read.best3 || []).length >= ((g.read && g.read.best3) || []).length) ? w : g;
          g = { read: Object.assign({}, base.read, { best3: pool }), model: base.model, sources: base.sources, attempts: (g.attempts || []).concat(w.attempts || []) };
        } else if (!g.read) g = w;
      }
      groundingAttemptsAll = g.attempts || [];
      det.groundingDiag = 'Gemini grounding: ' + (g.read ? ((g.read.best3 || []).length + ' anchor(s) returned') : 'no read');
      if (g.read) {
        groundingDropped = guardRead(g.read, subject.address, verified, { priorArv: opts.systemArv, subjectSqft: subject.sqft, subjectBeds: subject.beds, subjectBaths: subject.baths, requireVerified: true, allowWidenedArea: widened });
        const anchors = (g.read.best3 || []).map(b => ({ address: b.address, amount: Number(b.amount), date: b.date, beds: b.beds, baths: b.baths, sqft: b.sqft, source: b.source || 'Gemini live search', sourceUrl: b.sourceUrl, soldStatus: b.soldStatus || b.saleStatus || b.listingStatus || b.status || null, listingStatus: b.listingStatus || null, valueKind: b.valueKind || b.kind || null, classification: b.classification || null, sourceKind: b.sourceKind || null, priceKind: b.priceKind || null, sold: b.sold === true, sourceRef: b.sourceRef || b.sourceUrl || null, widenedArea: !!b.widenedArea, widenedTime: !!b.widenedTime, excluded: b.excluded === true, distressed: b.distressed === true }));
        const pooledAnchors = mergeAnchorPool([{ best3: await anchorPoolGet(event, subject) }, { best3: anchors }]);
        await anchorPoolSet(event, subject, pooledAnchors);
        const detG = deterministicComps(subject, verified.concat(pooledAnchors), opts.systemArv);
        det.verify = (det.verify || []).concat(groundingDropped.map(d => 'Anchor rejected: ' + d));
        if (!detG.thin || detG.closeMatchThin) {
          /* Close-match copy must not contradict itself: drop the
             thin-prior headline line when screen-only numbers exist. */
          const priorVerify = (det.verify || []).filter(v => !(detG.closeMatchThin && /prior\/deal-room ARV|Nothing stamped/i.test(v)));
          det = detG; det.verify = priorVerify.concat(detG.verify || []);
          if (!detG.thin) det.basis = (g.model ? 'Gemini-found anchors, owned deterministic weighted-p40 ARV (sale verification per audit trail)' : 'Owned deterministic anchors, weighted-p40 ARV (sale verification per audit trail)') + (anchors.some(a => a.widenedArea) ? ' — WIDENED same-city area, labeled' : '');
          groundingModel = g.model; groundingSources = g.sources || [];
        }
      }
    }
    /* p0-19: if county evidence already supplied APN + legal (e.g. Pitt County GIS), do not stall 4-6s waiting on NC OneMap. */
    const _evHasLegal = !!(countyEv && countyEv.subjectFacts && countyEv.subjectFacts.apn && countyEv.subjectFacts.legal);
    const cl = await Promise.race([legalPromise, new Promise(r => setTimeout(() => r(null),
      _evHasLegal ? 150 : Math.max(0, Math.min(6000, evidenceStart + 22500 - Date.now()))))]);
    /* p0-23 (Allister dec31 port): county-legal ambiguity is sticky — never fill one APN over an ambiguous record. */
    if (cl && (Number(cl.ambiguous) > 1 || (Array.isArray(cl.candidates) && cl.candidates.length > 1))) {
      subject.legalAmbiguous = true;
      subject.legalCandidates = subject.legalCandidates || cl.candidates || null;
      subject.legalStatus = subject.legalStatus || cl.status ||
        ('AMBIGUOUS — ' + (Number(cl.ambiguous) || cl.candidates.length) + ' county parcels match this address (specify unit/owner)');
      subject.apn = null;
    }
    if (cl && cl.apn && !subject.apn && !subject.legalAmbiguous &&
        !(countyEv && countyEv.subjectFacts && countyEv.subjectFacts.legalAmbiguous)) subject.apn = normApn(cl.apn) || null; /* APN alias keys written below */
    /* ROUND8 OWNED FALLBACK — Gemini credits exhausted / feed capped
       must NEVER blank a found house (fresh Ya Chen + Pauline
       withheld live). Order: same-ZIP market pool anchors ->
       county APPRAISED value (free GIS, conservative) -> same-city
       market pool anchors. All labeled LOW close-match, NOT
       stamped, hand-check. No paid pull, no credits bought. */
    const creditState = geminiCreditState(groundingAttemptsAll);
    if (creditState === 'exhausted')
      console.log('[gemini-comps] Gemini credit state: EXHAUSTED (RESOURCE_EXHAUSTED/prepayment) — owned fallback pricing, no credits bought');
    const poolHeadlineInvalidated = isPoolDerivedHeadline(headlineRecEarly);
    if (cl && cl.appraisedValue > 0 && !(subject.appraisedValue > 0)) subject.appraisedValue = cl.appraisedValue;
    if (cl) { if (subject.beds == null && cl.beds > 0) subject.beds = cl.beds;
      if (subject.baths == null && cl.baths > 0) subject.baths = cl.baths;
      if (!(subject.sqft > 0) && cl.sqft > 0) subject.sqft = cl.sqft; }
    /* Dec 24: prior systemArv sent by surface must NOT skip owned
       fallback — untrusted prior is rejected by headline lock and
       house blanked. Trusted headline still wins after (lock). */
    if (!(det.arv > 0) ||
        (poolHeadlineInvalidated && det.thin && !anchorSetQuality(subject, det).exact3)) {
      const tryPool = async (scope) => {
        const rawPool = await marketPoolGet(event, subject, scope).catch(() => []);
        const _sYr = num(subject.yearBuilt);
        const pool = rawPool.filter(a => {
          const _cYr = num(a && a.yearBuilt);
          if (_cYr && _cYr >= 2020 && (!_sYr || _sYr <= 1985 || (_cYr - _sYr) >= 40)) return false;
          return true;
        });
        if (!pool.length) return null;
        const d = deterministicComps(subject,
          pool.map(a => Object.assign({ widenedArea: scope !== 'zip' }, a)), null);
        return (d.arv > 0) ? d : null;
      };
      let owned = await tryPool('zip');
      if (owned) owned = adjustPoolRead(subject, owned, (cl && cl.appraisedValue) || subject.appraisedValue, cl);
      let ownedKind = owned ? 'same-ZIP market pool anchors' : null;
      /* Sold anchors outrank county appraised (tax value is not
         market): same-city widened pool BEFORE the appraised
         fallback, else a different-ZIP house (2819 Avenue F,
         35218) priced at raw appraised with zero anchors and no
         adjustment transparency while city anchors sat unused. */
      if (!owned) { owned = await tryPool('city'); if (owned) { owned = adjustPoolRead(subject, owned, (cl && cl.appraisedValue) || subject.appraisedValue, cl); ownedKind = 'same-city market pool anchors (WIDENED area)'; } }
      /* Dec 23 Taylor Rd: rural town pools are thin — same-county
         widened pool (Beaufort) before county-appraised fallback. */
      if (!owned) { owned = await tryPool('county'); if (owned) { owned = adjustPoolRead(subject, owned, (cl && cl.appraisedValue) || subject.appraisedValue, cl); ownedKind = 'same-county market pool anchors (WIDENED area)'; } }
      /* County appraised/assessed value is not a sold-comp ARV.
         With zero sold anchors, do not publish appraisal as ARV/MAO/LAO. */
      if (owned) {
        owned.closeMatchThin = true; owned.thin = true; owned.doNotStamp = true; owned.poolDerived = true;
        owned.confidence = 'low'; owned.ownedFallback = ownedKind;
        owned.verify = (owned.verify || []).concat([
          'Owned fallback (' + ownedKind + ') — paid comp feed disconnected (Troy, Dec 20), numbers labeled LOW close-match, NOT stamped; hand-check before offering.']);
        det = owned;
      }
    }
    /* Round11: widened close-match read adjusts to subject on FIRST
       run too — else pool-headline invalidation makes repeat differ. */
    if (det.closeMatchThin && /widened/i.test(det.basis || '') && det.best3 && det.best3.length && !det.poolAdjusted && !(countyEv && countyEv.enrichmentPartial)) {
      det = adjustPoolRead(subject, det, (cl && cl.appraisedValue) || subject.appraisedValue, cl);
      det.poolDerived = true; det.closeMatchThin = true; det.thin = true; det.doNotStamp = true;
    }
    /* HEADLINE LOCK: persisted headline wins; prior/deal-room/
       stamped ARV seeds it. Troy explicit edit is the only manual
       supersede. Fresh widened/thin/material sets never flip it. */
    const headlineRec = await headlineGet(event, subject);
    let established = troyEdit ? null : establishedFor(headlineRec, opts.systemArv, room, subject, opts.systemArvProvenance, opts.systemArvAnchors);
    det = applyHeadlineLock(subject, det, established);
    /* Rule 1: Quarantined properties produce NO ARV — flag and stop, never guess. */
    const _svFinal = subjectVerificationFor(subject);
    const _isQuarantinedFinal = isQuarantined(_svFinal, subject);
    if (_isQuarantinedFinal) {
      det.arv = null; det.arvLow = null; det.arvHigh = null; det.headlineArv = null;
      det.quarantined = true; det.quarantineHold = true; det.manualReviewRequired = true;
      det.headlineHeld = false; det.thin = true; det.doNotStamp = true; det.stampable = false;
      det.confidence = 'low'; det.best3 = []; det.anchorCount = 0;
      det.subjectVerification = _svFinal;
      det.basis = 'QUARANTINED — no ARV produced (' + _svFinal.reasons.join('; ') + '). Flagged for manual review; never guessed.';
      det.insufficientReason = 'QUARANTINED — ' + _svFinal.reasons.join('; ') + '. No ARV/MAO/LAO produced.';
      det.verify = (det.verify || []).concat(['QUARANTINED — no ARV produced; flag and stop, never guess.']);
    }
    if (!_isQuarantinedFinal && !(det.arv > 0) && established && established.arv > 0) {
      const pool0 = await anchorPoolGet(event, subject).catch(() => []);
      det = Object.assign({}, det, { arv: Math.round(established.arv),
        arvLow: Math.round(established.arv), arvHigh: Math.round(established.arv),
        headlineArv: Math.round(established.arv), headlineHeld: true, thin: true,
        doNotStamp: true, confidence: 'low',
        best3: (det.best3 && det.best3.length) ? det.best3
          : (established.anchors && established.anchors.length) ? established.anchors : pool0.slice(0, 3),
        basis: 'headline lock — established ARV $' + Math.round(established.arv).toLocaleString() +
          ' (same read as in-thread Run Comps) stands; fresh anchors unavailable/thin',
        verify: (det.verify || []).concat(['Established headline stands in Analyze — never withheld when an in-thread headline exists.']) });
      det.anchorCount = det.best3.length;
    }
    if (det.best3 && det.best3.length && !det.ownedFallback && !det.poolDerived &&
        anchorSetQuality(subject, det).exact3) await anchorPoolSet(event, subject, det.best3); /* exact3 only: a thin/low set must never poison the per-property pool */
    /* P0 headline persistence ONLY exact3 (>=3 exact T0/T1 anchors)
       or Troy explicit edit. Thin/pool/close-match/appraised/prior
       NEVER headline, NEVER stamp. */
    const qHead = anchorSetQuality(subject, det);
    /* Dec 20 P1 SOLD-ONLY: stampable requires evidence-complete
       verified-sold anchors — unverified exact3 is SCREEN, never
       stampable (Phase 12: stampable was true on unverified). */
    const evidenceComplete = exact3EvidenceComplete(det.best3, subject && subject.address);
    const stampable = !!(det.arv > 0 && ((evidenceComplete && qHead.exact3 && !det.thin && !det.doNotStamp &&
      !det.ownedFallback && !det.poolDerived && !det.poolAdjusted && !det.closeMatchThin)));
    det.stampable = stampable;
    det.exact3EvidenceComplete = evidenceComplete;
    det.headlineProvenance = stampable ? 'exact3' : null;
    if (manualEditClaim) { det.manualEdit = { claimedArv: Math.round(num(body.systemArv)), actor: 'authenticated-session (identity not proven Troy)', evidence: 'none — manual assertion', stampable: false, label: 'MANUAL REFERENCE — not verified sold evidence, SCREEN only' }; det.verify = (det.verify || []).concat([det.manualEdit.label + ': $' + det.manualEdit.claimedArv.toLocaleString() + ' does not stamp or authorize offers without qualified verified-sold comps.']); }
    if (!stampable) det.doNotStamp = true;
    if (stampable && evidenceComplete) {
      await headlineSet(event, subject, { arv: Math.round(det.arv), anchors: det.best3 || [],
        anchorCount: det.anchorCount != null ? det.anchorCount : (det.best3 || []).length,
        exact3: qHead.exact3 && evidenceComplete, widened: qHead.widened, stamped: true,
        provenance: det.headlineProvenance,
        source: det.supersededHeadline ? 'documented exact supersede' : 'exact3 deterministic anchors — verified sold evidence on file',
        establishedAt: (headlineRec && headlineTrusted(headlineRec) && headlineRec.establishedAt) || Date.now(), updatedAt: Date.now() });
    }
    det.best3 = (det.best3 || []).map(a => Object.assign({}, a, { adjustedAmount: Math.round(a.adjustedAmount != null ? a.adjustedAmount : a.amount), adjustmentNotes: a.adjustmentNotes || [auditSaleEvidence(a).verified ? 'verified sold price' : 'reported amount — sale unverified'] }));
    const isLot = subject.isLot === true;
    const repairsEff = isLot ? 0 : repairs;
    const math = offerMath(det.arv, repairsEff);
    let payload = Object.assign({ status: 'ok', mode: det.thin ? 'deterministic-thin' : 'deterministic-anchors',
      modeLabel: det.headlineHeld ? 'Headline lock — established ARV stands, fresh set screen-only, nothing stamped'
         : det.closeMatchThin ? 'Close-match thin — LOW confidence, selected anchor(s) only (sale verification per audit trail), nothing stamped'
         : det.doNotStamp && det.anchorCount >= 3 ? 'Widened/spec-unproven selected anchors — LOW confidence, screen-only, nothing stamped'
         : det.thin ? ((det.anchorCount > 0) ? 'Deterministic selected anchor(s) — headline prior ARV stands, nothing stamped' : 'Selected anchors unavailable — prior/deal-room ARV headline, nothing stamped') : 'Deterministic anchor read — see audit trail for sale verification',
      model: groundingModel, sources: groundingSources, salesFed: verified.length, droppedInvented: groundingDropped,
      subjectVerification: subjectVerificationFor(subject),
      subject: { address: subject.address, latitude: subject.latitude != null ? subject.latitude : null, longitude: subject.longitude != null ? subject.longitude : null, beds: subject.beds, baths: subject.baths, bathsAssumed: !!subject.bathsAssumed, sqft: subject.sqft, units: subject.units != null ? subject.units : null, propertyType: subject.propertyType || '', yearBuilt: subject.yearBuilt != null ? subject.yearBuilt : null, subdivision: subject.subdivision || null, neighborhood: subject.neighborhood || null, lotSizeSqft: subject.lotSizeSqft != null ? subject.lotSizeSqft : null, lotAcres: subject.lotAcres != null ? subject.lotAcres : null, style: subject.style || null, condition: subject.conditionText || null, isLot,
        /* Dec 24: NC legal leg (OneMap) loses 6s race while NCPTS
           county evidence already carries APN/legal/owner/appraised
           — payload ignored it, APN/legal blank live. Evidence facts
           fill when legal leg misses; never invented. */
        legalAmbiguous: !!((cl && cl.ambiguous) || subject.legalAmbiguous || (countyEv && countyEv.subjectFacts && countyEv.subjectFacts.legalAmbiguous)),
        legalCandidates: ((cl && cl.ambiguous && Array.isArray(cl.candidates) && cl.candidates.length) ? cl.candidates
          : ((subject.legalAmbiguous && Array.isArray(subject.legalCandidates) && subject.legalCandidates.length) ? subject.legalCandidates
            : ((countyEv && countyEv.subjectFacts && countyEv.subjectFacts.legalAmbiguous && Array.isArray(countyEv.subjectFacts.legalCandidates)) ? countyEv.subjectFacts.legalCandidates : null))),
        legal: ((cl && cl.ambiguous) || subject.legalAmbiguous || (countyEv && countyEv.subjectFacts && countyEv.subjectFacts.legalAmbiguous)) ? 'NOT FOUND'
          : ((cl && cl.found && cl.legal) ? cl.legal
            : ((countyEv && countyEv.subjectFacts && countyEv.subjectFacts.legal) || 'NOT FOUND')),
        apn: ((cl && cl.ambiguous) || subject.legalAmbiguous || (countyEv && countyEv.subjectFacts && countyEv.subjectFacts.legalAmbiguous)) ? null
          : ((cl && cl.apn) || (countyEv && countyEv.subjectFacts && countyEv.subjectFacts.apn) || subject.apn || null),
        county: (cl && cl.county) || (countyEv && countyEv.county) || subject.county || null,
        owner: ((cl && cl.ambiguous) || subject.legalAmbiguous || (countyEv && countyEv.subjectFacts && countyEv.subjectFacts.legalAmbiguous)) ? null
          : ((cl && cl.owner) || (countyEv && countyEv.subjectFacts && countyEv.subjectFacts.owner) || null),
        legalStatus: ((cl && cl.ambiguous) || subject.legalAmbiguous || (countyEv && countyEv.subjectFacts && countyEv.subjectFacts.legalAmbiguous))
          ? ((cl && cl.ambiguous && cl.status) || subject.legalStatus || (countyEv && countyEv.subjectFacts && countyEv.subjectFacts.legalStatus) || 'AMBIGUOUS — 2 county parcels match this address (specify unit/owner)')
          : ((cl && cl.found && cl.status) ? cl.status
            : ((countyEv && countyEv.subjectFacts && (countyEv.subjectFacts.legal || countyEv.subjectFacts.apn))
              ? 'FOUND — ' + (countyEv.source || 'county assessor') + ' parcel ' + (countyEv.subjectFacts.apn || '') + '; verify vs recorded deed/title before contract (GIS is not title proof)'
              : ((cl && cl.status && /no free county GIS provider wired/i.test(String(cl.status)) && countyEv && /subject parcel not found in /i.test(String(countyEv.status || '')))
                ? 'NOT FOUND in ' + (countyEv.source || 'county GIS') + ' — identity unverified; never invented; pull county assessor/recorder before contract'
                : ((cl && cl.status) || 'NOT FOUND — never invented; pull county assessor/recorder before contract')))),
        appraisedValue: (cl && cl.appraisedValue) || subject.appraisedValue || null },
      isLot, repairs: repairsEff, excluded: [], distressedRead: '', unsafe: '', read: det.headlineHeld ? 'Headline lock: established ARV stands; fresh set shown as screen-only context, nothing stamped.' : det.closeMatchThin ? 'Close-match thin: ' + det.anchorCount + ' selected anchor(s), LOW — numbers to work off, hand-check before offering.' : det.thin ? ((opts.rejectedPriorArv && Math.round(num(det.arv)) !== Math.round(num(opts.rejectedPriorArv))) ? 'Thin: fewer than 3 exact selected anchors — screen read only, prior ARV not used.' : 'Thin: fewer than 3 exact selected anchors — prior ARV stands.') : 'Selected anchors, weighted p40 ARV of adjusted anchors (sale verification per audit trail).',
      listing: { status: 'checking', listed: false, label: 'Checking listing…' },
      mao: math.mao, lao: math.lao, spread: math.spread, tier: math.tier, tierLabel: math.tierLabel,
      note: det.thin ? 'Thin read — do not stamp new ARV/MAO.' : 'Deterministic anchor read — sale verification per audit trail.',
      geminiCreditState: creditState, geminiUsed: !!groundingModel, arvSource: groundingModel ? 'gemini-anchors-owned-math' : (det.ownedFallback ? 'owned-fallback' : 'owned-deterministic'), countyAppraisedValue: (cl && cl.appraisedValue) || null,
      engineVersion: ENGINE_VERSION, cacheEpoch: CACHE_EPOCH, canonicalKey: compsCacheKeys(subject)[0] || null,
      stampable: !!det.stampable, headlineProvenance: det.headlineProvenance || null,
      rejectedPriorArv: opts.rejectedPriorArv || null, llmNumeric: false,
      sharedCache: true, cached: false }, det);
    /* Dec 20 root-cause: a held headline is a historical reference,
       never presented as a verified ARV unless its anchors are
       evidence-complete qualified comps. */
    if (payload.headlineHeld || payload.historicalHeadline || payload.quarantineHold) {
      payload.headlineReference = { arv: Math.round(payload.headlineArv || payload.arv || 0) || null,
        verified: false,
        label: 'UNVERIFIED REFERENCE — historical headline retained for record; not a verified ARV, SCREEN/REVIEW until qualified comps prove it' };
      payload.verify = (payload.verify || []).concat([payload.headlineReference.label + '.']);
    }
    /* p0-23: ambiguous parcels are never Approved; when candidate parcels have DIFFERENT owners (e.g. Taylor Rd), withhold MAO/LAO while keeping SCREEN ARV. */
    if (payload.subject && payload.subject.legalAmbiguous) {
      payload.valuationApproved = false;
      payload.stampable = false;
      payload.doNotStamp = true;
      payload.panelStatus = 'REVIEW — NOT APPROVED';
      const _cands = Array.isArray(payload.subject.legalCandidates) ? payload.subject.legalCandidates : [];
      const _owners = new Set(_cands.map(c => String((c && c.owner) || '').toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim()).filter(Boolean));
      if (_owners.size > 1) {
        payload.mao = null;
        payload.lao = null;
        payload.spread = null;
        payload.maoWithheldReason = 'Ambiguous parcels (different owners) — MAO/LAO withheld until parcel/owner is confirmed';
        payload.verify = (payload.verify || []).concat([payload.maoWithheldReason + '.']);
      }
    }
    if (countyEv && countyEv.sourceUnavailable && !countyEv.lastGoodFallback) {
      /* dayton-fix: live county source failed or was incomplete, and no last-good record exists.
         Do not publish a partial dollar set that can change on the next run. */
      payload.arv = null; payload.mao = null; payload.lao = null; payload.spread = null;
      payload.arvLow = null; payload.arvHigh = null;
      payload.valuationApproved = false;
      payload.stampable = false;
      payload.doNotStamp = true;
      payload.panelStatus = 'REVIEW — NOT APPROVED';
      payload.insufficientReason = 'REVIEW — county source unavailable (' + (countyEv.status || 'live county source failed') + '); dollars withheld, nothing invented';
      payload.verify = (payload.verify || []).concat([payload.insufficientReason + '.']);
    }
    if (payload.subject && subjectIdentityMissing(payload) && !payload.subject.legalAmbiguous) {
      /* 2207 E 3rd: APN NOT FOUND / identity unverified must not show a same-city/ZIP pool fallback. */
      payload.arv = null; payload.mao = null; payload.lao = null; payload.spread = null;
      payload.arvLow = null; payload.arvHigh = null;
      payload.valuationApproved = false;
      payload.stampable = false;
      payload.doNotStamp = true;
      payload.panelStatus = 'REVIEW — NOT APPROVED';
      payload.identityWithheld = true;
      payload.insufficientReason = 'INSUFFICIENT — subject identity unverified (APN NOT FOUND); ARV/MAO/LAO withheld, same-city fallback not used';
      payload.verify = (payload.verify || []).concat([payload.insufficientReason + '.']);
    }
    if (countyEv && countyEv.lastGoodFallback) {
      payload.valuationApproved = false;
      payload.stampable = false;
      payload.doNotStamp = true;
      payload.panelStatus = 'REVIEW — NOT APPROVED';
      payload.verify = (payload.verify || []).concat(['LAST-GOOD county record from ' + (countyEv.lastGoodDate || 'earlier') + ' — live county source unavailable; SCREEN/REVIEW only, never approved.']);
    }
    if (countyEv && countyEv.enrichmentPartial) {
      payload.valuationApproved = false;
      payload.stampable = false;
      payload.doNotStamp = true;
      payload.panelStatus = 'REVIEW — NOT APPROVED';
      payload.verify = (payload.verify || []).concat(['Partial county enrichment (all-or-nothing un-enriched fallback) — SCREEN/REVIEW only, not cached or approved.']);
    }
    /* Dec 23: zero-evidence houses must state the EXACT reason,
       never a generic disconnected/busy line (Taylor Rd). */
    if (countyEv && countyEv.excluded) {
      payload.nonDisclosureExcluded = true;
      payload.excludedReason = countyEv.excludedReason || countyEv.reason || 'non-disclosure state';
      payload.panelStatus = 'EXCLUDED — NON-DISCLOSURE STATE';
      payload.insufficientReason = 'EXCLUDED — ' + payload.excludedReason;
      payload.verify = (payload.verify || []).concat([payload.insufficientReason]);
    } else if (propertyClassOf(subject) === 'commercial') {
      payload.isCommercial = true;
      payload.arv = null; payload.mao = null; payload.lao = null; payload.spread = null;
      payload.panelStatus = 'EXCLUDED — COMMERCIAL PROPERTY';
      payload.insufficientReason = 'COMMERCIAL PROPERTY — county parcel class "' + String(subject.propertyType || 'commercial') + '" is commercial/non-residential; residential ARV/MAO/LAO comps do not apply.';
      payload.verify = (payload.verify || []).concat([payload.insufficientReason]);
    } else if (!(payload.arv > 0)) {
      const reasons = ['0 qualified sold anchors in owned evidence'];
      if (!((cl && cl.appraisedValue > 0) || subject.appraisedValue > 0))
        reasons.push('no county appraised record matched this address');
      reasons.push(creditState === 'exhausted'
        ? 'Gemini credits depleted (live search unavailable)'
        : 'live search returned no usable anchors');
      reasons.push('paid comp feed disconnected (Troy, Dec 20)');
      payload.insufficientReason = 'INSUFFICIENT — ' + reasons.join('; ') +
        '. No ARV/MAO/LAO until evidence exists — hand-check county records.';
      payload.verify = (payload.verify || []).concat([payload.insufficientReason]);
    }
    payload.countyEvidence = countyEv ? { adapter: countyEv.adapter, county: countyEv.county, source: countyEv.source,
      verifiedAnchorCount: countyEv.verifiedAnchorCount, approvedPath: countyEv.approvedPath, status: countyEv.status,
      excluded: !!countyEv.excluded,
      enrichmentPartial: !!countyEv.enrichmentPartial,
      lastGoodFallback: !!countyEv.lastGoodFallback, lastGoodDate: countyEv.lastGoodDate || null,
      sourceUnavailable: !!countyEv.sourceUnavailable,
      subjectFacts: countyEv.subjectFacts } : null;
    payload.auditTrail = canonicalAuditTrail(subject, det, verified, groundingDropped);
    try { payload.deterministicRefactor = require('./cc-comps-deterministic.js')
      .deterministicRefactor(subject, verified, { repairs: repairsEff });
      /* Dec25 single-source audit: headline is GROUNDING SCREEN
         (weightedP40), deterministic is COUNTY DETERMINISTIC
         (median PPSF) — label both, flag >15% divergence, never
         silently present two engines as one. Audit only. */
      if (payload.deterministicRefactor) {
        const _scr = payload.arv > 0 ? payload.arv : null;
        const _det = payload.deterministicRefactor.arv > 0 ? payload.deterministicRefactor.arv : null;
        payload.deterministicRefactor.engineLabels = { headline: 'GROUNDING SCREEN (weightedP40)', deterministic: 'COUNTY DETERMINISTIC (median PPSF)' };
        payload.deterministicRefactor.headlineArv = _scr;
        payload.deterministicRefactor.divergencePct = (_scr && _det) ? Math.round(Math.abs(_scr - _det) / _scr * 1000) / 10 : null;
        payload.deterministicRefactor.divergenceWarning = !!(_scr && _det && Math.abs(_scr - _det) / _scr > 0.15);
      }
    } catch (e) { payload.deterministicRefactor = null; }
    attachFactorBreakdowns(payload, subject, verified);
    payload.selectionExplanation = payload.auditTrail.selectionExplanation;
    payload.marketContext = payload.auditTrail.marketContext;
    /* B2: legacy unverified headline retained + marked, never locks. */
    const histHeadline = historicalHeadline(headlineRec);
    if (histHeadline && !established) payload.historicalHeadline = histHeadline;
    try { const lc = await listingCacheGet(event, subject); if (lc && lc.listing) payload.listing = lc.listing; } catch (e) {}
    payload.cachedAt = Date.now();
    payload.panelStatus = (payload.subjectVerification && payload.subjectVerification.verdict !== 'PASS') ? 'REVIEW — NOT APPROVED' : (valuationApprovedFor(payload) ? 'APPROVED' : 'REVIEW — NOT APPROVED'); payload.valuationApproved = valuationApprovedFor(payload); /* r14 canonical flag, fresh only */
    if (payload.nonDisclosureExcluded) { payload.panelStatus = 'EXCLUDED — NON-DISCLOSURE STATE'; payload.valuationApproved = false; }
    if (payload.isCommercial) { payload.panelStatus = 'EXCLUDED — COMMERCIAL PROPERTY'; payload.valuationApproved = false; }
    await attachAiReader(payload, subject, verified, { deadlineMs: evidenceStart + 22500 }); /* Dec25 AI reader audit, never overrides headline/gate */
    payload.anchorPool = det.best3 || [];
    /* Dec27 server fallback: empty/insufficient live read restores
       last valid Screen from cc-comps-cache Blobs (fresh browser
       included); valid live Screen saves/refreshes that record. */
    if (!(payload.arv > 0) && !payload.isCommercial && !payload.nonDisclosureExcluded && !payload.identityWithheld && !(payload.countyEvidence && payload.countyEvidence.sourceUnavailable && !payload.countyEvidence.lastGoodFallback)) payload = await applyScreenFallback(event, subject, payload, repairsEff);
    else await screenFallbackSet(event, subject, payload).catch(() => null);
    const cacheRes = await compsCacheSet(event, subject, payload);
    if (cacheRes && cacheRes.existing) {
      /* First same-day result wins — return IT, never the repeat's
         freshly rolled different numbers (Welverly flip root). */
      const hit2 = await lockCachedPayload(event, subject, cacheRes.existing, opts, room);
      await screenFallbackSet(event, subject, hit2).catch(() => null);
      const rep2 = hit2.isLot ? 0 : repairs;
      const math2 = offerMath(hit2.arv, rep2);
      const _reAppr = cachedApprovalRevalidated(hit2);
      return json(200, corsHeaders, Object.assign({}, stripValuationApproval(hit2), { cached: true, cachedApprovalRevalidated: _reAppr, valuationApproved: _reAppr, panelStatus: _reAppr ? 'APPROVED' : 'REVIEW — NOT APPROVED', sharedCache: true, repairs: rep2, mao: math2.mao, lao: math2.lao, spread: math2.spread, tier: math2.tier, tierLabel: math2.tierLabel }));
    }
    return json(200, corsHeaders, payload);
  }

  // RACE: fed-sales flash (fast, ~5% close tested) vs Pro grounding
  // (live county/web). First ok read wins, labeled. Sequential order
  // timed out live Dec 11 10:04 PM ET — never again.
  const deadline = Date.now() + budgetMs;
  let mode = null; let read = null; let model = null; let sources = []; let dropped = [];
  let groundingAttempts = []; let fedAttempts = []; let fedResult = null;
  const racers = [];
  if (sales.length) {
    racers.push(router.complete({
      job: 'gemini-comps',
      messages: [
        { role: 'system', content: 'Precise comps reader. Only the JSON requested. Never invent a sale.' },
        { role: 'user', content: buildPrompt(subject, sales, Object.assign({ grounding: false }, opts)) },
      ],
      engine: 'gemini', maxTokens: MAX_TOKENS,
      timeoutMs: budgetMs - 500,
      thinkingLevel: 'low', googleTokenFloor: MAX_TOKENS,
    }).then((result) => {
      fedResult = result; fedAttempts = result.attempts || [];
      if (!result.ok) return { kind: 'fed', read: null, result };
      const r = parseRead(result.content);
      if (!r) return { kind: 'fed', read: null, result, unparseable: true };
      const d = verifyBest3(r, sales, subject.address);
      if (d.length) r.confidence = 'low';
      return { kind: 'fed', read: r, model: result.model, dropped: d, result };
    }));
  }
  if (apiKey) {
    racers.push(tryGrounding(apiKey, buildPrompt(subject, sales, Object.assign({ grounding: true }, opts)), deadline, buildShortGroundingPrompt(subject, opts))
      .then((g) => { groundingAttempts = g.attempts || []; return { kind: 'grounding', read: g.read, model: g.model, sources: g.sources || [] }; }));
  } else {
    groundingAttempts = [{ model: 'grounding', error: 'GEMINI_API_KEY missing in Netlify' }];
  }
  if (!racers.length) {
    return json(200, corsHeaders, { status: 'no_sales', mode: 'none',
      error: 'No recorded sales were handed to Gemini and live search grounding is unavailable — no read invented.' });
  }
  const { winner } = await firstOk(racers);
  if (!winner) {
    if (!sales.length) {
      return json(200, corsHeaders, { status: 'no_sales', mode: 'none',
        error: 'No recorded sales handed in and live search did not answer — no read invented.',
        groundingAttempts, diag: diagLine(groundingAttempts, fedAttempts) });
    }
    const result = fedResult || {};
    const status = result.status === 'not_configured' ? 'not_configured' : (result.quotaHit ? 'quota' : 'error');
    return json(status === 'not_configured' ? 503 : 502, corsHeaders, {
      status, mode: 'fed-sales',
      error: status === 'not_configured'
        ? 'Gemini is not configured — GEMINI_API_KEY is missing in Netlify.'
        : 'Gemini comps read unavailable right now — Command Center numbers above still stand.',
      tried: result.tried, attempts: fedAttempts,
      groundingAttempts, diag: diagLine(groundingAttempts, fedAttempts),
    });
  }
  read = winner.read; model = winner.model;
  dropped = dropped.concat(guardRead(read, subject.address, sales, { priorArv: opts.systemArv, subjectSqft: subject.sqft, subjectBeds: subject.beds, subjectBaths: subject.baths, requireVerified: winner.kind === 'grounding' }));
  if (winner.kind === 'grounding') { mode = 'grounding'; sources = winner.sources || []; }
  else { mode = 'fed-sales'; dropped = winner.dropped || []; }

  /* 0-ANCHOR (Dec 15 live: Deal Sheet $95K, 0 anchors, range only):
     never saved, never headline. Widen search and retry once for
     real anchors; still none = honest no-anchor, prior ARV headline,
     doNotStamp so no surface stamps/saves it. */
  let noAnchor = false;
  const anchorN = () => (read.anchorCount != null ? read.anchorCount : (read.best3 || []).length);
  if (anchorN() < 3 && apiKey && deadline - Date.now() > 6000) {
    const w = await tryGrounding(apiKey, widenPrompt(subject), deadline, null);
    groundingAttempts = groundingAttempts.concat(w.attempts || []);
    if (w.read) {
      const wd = guardRead(w.read, subject.address, sales, { priorArv: opts.systemArv, subjectSqft: subject.sqft, subjectBeds: subject.beds, subjectBaths: subject.baths, requireVerified: true });
      const wn = (w.read.anchorCount != null ? w.read.anchorCount : (w.read.best3 || []).length);
      if (wn > anchorN()) {
        read = w.read; model = w.model; sources = w.sources || []; mode = 'grounding';
        dropped = dropped.concat(wd);
        read.verify = (read.verify || []).concat(['Widened search (12 mo / ~1 mi) — first pass found <3 retail anchors.']);
      }
    }
  }
  if (anchorN() < 3) {
    /* <3 anchors: shown labeled LOW, NEVER cached/stamped/headline
       (Dec 15: CC $86.3K 2-anchor vs Conversations $123K 3-anchor).
       Prior ARV is NOT substituted — surfaces send different priors. */
    noAnchor = true;
    read.confidence = 'low';
    read.thinArv = read.arv;
    if (opts.systemArv > 0) read.arv = Math.round(opts.systemArv); // prior headline, thin read labeled, no stamp
    if (opts.systemArv > 0) read.priorArv = Math.round(opts.systemArv);
    read.verify = (read.verify || []).concat(['Only ' + anchorN() + ' retail anchor(s) even widened — thin read, NOT saved/stamped/cached; hand-check before offering.']);
  }

  // Lot auto-detect: subject hint OR the read itself says vacant
  // land — repairs drop to $0 and MAO/LAO recompute server-side.
  const isLot = subject.isLot === true || read.isLot === true;
  const repairsEff = isLot ? 0 : repairs;
  const math = offerMath(read.arv, repairsEff);
  const listing = gateListing(read.listing, subject.address, mode);
  const payload = {
    status: 'ok',
    mode, // 'grounding' (live web sales) or 'fed-sales' (sales handed in)
    modeLabel: mode === 'grounding'
      ? 'Live web sales (Google Search grounding)'
      : 'Live sales handed in from the comps engine (fed-sales flash — raced live search, answered first)',
    model,
    sources,
    salesFed: sales.length,
    groundingAttempts, diag: diagLine(groundingAttempts, fedAttempts),
    droppedInvented: dropped,
    subjectVerification: subjectVerificationFor(subject),
    subject: { address: subject.address, latitude: subject.latitude != null ? subject.latitude : null, longitude: subject.longitude != null ? subject.longitude : null, beds: subject.beds, baths: subject.baths, bathsAssumed: !!subject.bathsAssumed, sqft: subject.sqft, units: subject.units != null ? subject.units : null, propertyType: subject.propertyType || '', yearBuilt: subject.yearBuilt != null ? subject.yearBuilt : null, subdivision: subject.subdivision || null, neighborhood: subject.neighborhood || null, lotSizeSqft: subject.lotSizeSqft != null ? subject.lotSizeSqft : null, lotAcres: subject.lotAcres != null ? subject.lotAcres : null, style: subject.style || null, condition: subject.conditionText || null, isLot },
    isLot,
    repairs: repairsEff,
    arv: read.arv, arvLow: read.arvLow, arvHigh: read.arvHigh,
    confidence: read.confidence,
    best3: read.best3, excluded: read.excluded, anchorCount: read.anchorCount != null ? read.anchorCount : (read.best3||[]).length, rawArv: read.rawArv || null, priorArv: read.priorArv || null, flaggedJump: !!read.flaggedJump,
    basis: read.basis, distressedRead: read.distressedRead, unsafe: read.unsafe, verify: read.verify, read: read.read,
    listing,
    mao: math.mao, lao: math.lao, spread: math.spread, tier: math.tier, tierLabel: math.tierLabel,
    note: 'Gemini second read — shown alongside Troy\'s stamped tier MAO/LAO, which stays the system of record. Nothing here overwrites stamped numbers.',
    doNotStamp: noAnchor, noAnchor, sharedCache: true, cached: false,
  };
  payload.panelStatus = (payload.subjectVerification && payload.subjectVerification.verdict !== 'PASS') ? 'REVIEW — NOT APPROVED' : (valuationApprovedFor(payload) ? 'APPROVED' : 'REVIEW — NOT APPROVED'); payload.valuationApproved = valuationApprovedFor(payload); /* r14: fed/grounding read is Screen unless evidence bar met */
  payload.auditTrail = canonicalAuditTrail(subject, read, sales, dropped);
  attachFactorBreakdowns(payload, subject, sales);
  payload.selectionExplanation = payload.auditTrail.selectionExplanation;
  payload.marketContext = payload.auditTrail.marketContext;
  if (!noAnchor) await compsCacheSet(event, subject, payload); /* first same-day wins */
  return json(200, corsHeaders, payload);
};


/* p0-17 Comp AI: watchdog on every comps response before it leaves the function.
   Validates subject match, staleness, bed/bath/sqft, distance, versions, ARV/comps.
   On a flag: ONE fresh retry with caches bypassed (only when the first run left
   enough of the time budget). Still flagged -> ARV/MAO/LAO withheld, reasons
   attached in compAi log. Never changes a passing result's numbers. */
const compAiEngineHandler = exports.handler;
const COMP_AI_RETRY_MAX_FIRST_MS = 7000; /* p0-20: never start a 2nd full pass if Pass 1 used >7s (Netlify 30s limit) */
exports.handler = async (event) => {
  const t0 = Date.now();
  let reqBody = {};
  try { reqBody = JSON.parse((event && event.body) || '{}') || {}; } catch (e) { reqBody = {}; }
  const clientFresh = reqBody.compAiFresh === true;
  const res = clientFresh && compAi ? await compAi.runFresh(() => compAiEngineHandler(event)) : await compAiEngineHandler(event);
  try {
    if (!compAi || !res || res.statusCode !== 200 || !event || event.httpMethod !== 'POST') return res;
    if (reqBody.mode === 'listing' || reqBody.mode === 'trulia') return res;
    let payload;
    try { payload = JSON.parse(res.body); } catch (e) { return res; }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return res;
    const subject = (reqBody.subject && typeof reqBody.subject === 'object') ? Object.assign({}, reqBody.subject) : {};
    if (!subject.address) subject.address = String(reqBody.address || '');
    if (!subject.address && !(subject.city || reqBody.city)) return res;
    if (!subject.address && (subject.city || reqBody.city)) subject.address = [subject.city || reqBody.city, subject.state || reqBody.state].filter(Boolean).join(', ');
    const out = await compAi.review(payload, subject, {
      side: 'server',
      alreadyRetried: clientFresh,
      retry: async () => {
        const _elapsed = Date.now() - t0;
        if (_elapsed > COMP_AI_RETRY_MAX_FIRST_MS) return { __compAiRetryDeferred: true };
        const _retryBudget = Math.max(5000, Math.min(11000, 21000 - _elapsed));
        const freshEvent = Object.assign({}, event, { body: JSON.stringify(Object.assign({}, reqBody, { compAiFresh: true, budgetMs: _retryBudget })) });
        const r2 = await compAi.runFresh(() => compAiEngineHandler(freshEvent));
        try { return JSON.parse(r2.body); } catch (e) { return null; }
      },
    });
    return Object.assign({}, res, { body: JSON.stringify(out.result) });
  } catch (e) {
    return res; /* Comp AI must never break a comps response */
  }
};

exports._test = { CACHE_EPOCH, serverCacheEntryValid, compAiEngineHandler, cachedSubjectMatches, attachAiReader, cleanSubjectAddress, valuationApprovedFor, listingBlocksApproval, stripValuationApproval, cachedApprovalRevalidated, anchorTie, effectiveNowMs, stableRowKey, propertyClassOf, compQualification, saleClassification, trustedSaleSource, payloadAnchorsRevalidate, freezePayloadValid, guardRead, verifiedSelectedDistinct, distinctAnchors, attachFactorBreakdowns, canonicalAuditTrail, auditSaleEvidence, compEvidenceClass, compFactorBreakdown, compMissingFactors, compMarketContext, compSelectionExplanation, COMP_EVIDENCE_LABEL, exact3EvidenceComplete, isTroyEditRecord, provenanceClaimTrusted, historicalHeadline, downgradeServedProvenance, ensureCanonicalAudit, auditAddrKey, subjectVerificationFor, priorVerifiedFacts, ENGINE_VERSION, cachePayloadValid, canonicalIdentity, countyForCityZip, COUNTY_BY_ZIP, weightedP40, anchorWeight, COMP_TIERS, trustedProvenance, headlineTrusted, isPoolDerivedHeadline, adjustPoolAnchor, adjustPoolRead, geminiCreditState, anchorMarketKeys, subjectMarketKeys, marketPoolGet, marketPoolWrite, normApn, deterministicComps, establishedFor, seedHeadline, lockCachedPayload, mergeAnchorPool, subjectCountyLegal, canonicalFromDealRoom, compsCacheKeys, compsCacheGet, compsCacheSet, screenFallbackKeys, screenFallbackRecord, screenFallbackSet, screenFallbackGet, applyScreenFallback, screenFallbackBlocked, canonicalFreezeKeys, canonicalFreezeGet, freezePayloadValid, anchorPoolGet, anchorPoolSet, headlineKeys, headlineGet, headlineSet, legalCacheKeys, anchorSetQuality, applyHeadlineLock, etDay, widenPrompt, setCacheStore: (st) => { cacheStoreOverride = st; }, truliaSlugOk, truliaBodyOk, parseTruliaCandidates, parseTruliaRead, buildPrompt, buildShortGroundingPrompt, buildListingPrompt, parseListingRead, tryListing, tryListingGrok, grokListingLabel, tierAnchors, parseRead, parseListing, gateListing, exactAddressMatch, normAddress, parseCityState, verifyBest3, guardRead, conservativeArv, streetKey, offerMath, tierFor, listingCacheKeys, listingCacheGet, listingCacheSet, cleanSale, diagLine, trimSales, firstOk, MAX_SALES, MAX_TOKENS, TOTAL_BUDGET_MS, GROUNDING_ATTEMPTS, LISTING_ATTEMPTS };
