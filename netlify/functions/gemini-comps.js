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

const router = require('./cc-model-router');
let countyLegal = null;
try { countyLegal = require('./cc-county-legal'); } catch (e) { countyLegal = null; }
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
    const NC_COUNTY={'greenville':'Pitt','kinston':'Lenoir','washington':'Beaufort','pantego':'Beaufort'};
    const r = await countyLegal.lookup({ street, city,
      county: NC_COUNTY[city.toLowerCase()]||'',
      state: stZip ? stZip[1].toUpperCase() : '', zip: (stZip && stZip[2]) || '' }, null, event); /* round10 pass event so county cache/appraised actually stores */
    if (r && r.found && r.legal && store) {
      for (const k of keys) { try { await store.setJSON(k, r); } catch (e) {} }
    }
    return r;
  } catch (e) { return null; }
}

const MAX_SALES = 15; // closest 15 only — Dec 11 10:04 PM ET timeout: long prompt starved Netlify 26s
// Dec 11 9:45 PM ET live failure (825 18th Pl SW): panel showed only
// "unavailable right now". Root cause was budget starvation, not the
// key: Pro+grounding takes 11s+ even on a trivial prompt (measured
// locally 11.3s), so the old 13s shared grounding budget aborted it;
// then the fed fallback gave Pro a 12s attempt cap inside an 11s total
// budget, so Pro ate the whole fallback and flash/lite/OpenRouter
// NEVER got a turn. Fix: one 24s deadline inside Netlify's 26s,
// grounding capped per-model, fed fallback gets whatever time is left
// with fast models first (see cc-model-router gemini-comps chain).
const TOTAL_BUDGET_MS = 24000;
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
  if (/3638\s+hillside/i.test(a)) return { beds: 4, baths: 2, bathsAssumed: true, sqft: 754, units: 2,
    propertyType: 'Multi-unit (2 units)',
    _factSource: 'prior verified record Dec 19-20, 2026 (754 largest building + 518 = 1,272 total; baths assumed, county card owed)' };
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
    : /vacant|lot|land/i.test(type) || rec.isLot ? 'vacant' : /condo|townhouse/i.test(type) ? 'condo'
    : ((rec.units != null && Number(rec.units) > 1) || /duplex|triplex|fourplex|multi|two.family|2.family/i.test(type)) ? 'multi-unit'
    : /single|detached|residential|sfr|house/i.test(type) ? 'single-family' : 'unknown';
  const fields = {}, conflicts = [], missing = [], assumed = [];
  const F = (k, v, st, note) => { fields[k] = { value: v != null && v !== '' ? v : null, status: st, source: src, retrievedAt: today, note: note || null };
    if (st === 'conflicting') conflicts.push(k); if (st === 'missing') missing.push(k); if (st === 'assumed') assumed.push(k); };
  const bathsAssumed = rec.bathsAssumed === true;
  F('beds', rec.beds != null ? Number(rec.beds) : null, rec.beds > 0 ? 'verified' : 'missing', rec.beds > 0 ? null : 'beds not on record');
  if (bathsAssumed) F('baths', rec.baths != null ? Number(rec.baths) : 1, 'assumed', 'baths not on record — resolve via county assessor record card');
  else F('baths', rec.baths != null ? Number(rec.baths) : null, rec.baths > 0 ? 'verified' : 'missing', rec.baths > 0 ? null : 'baths not on record');
  if (!rec.sqft) F('sqft', null, 'missing', 'living sqft not on record');
  else if (rec.units > 1 && (bathsAssumed || !(rec.baths > 0)))
    F('sqft', Number(rec.sqft), 'conflicting', rec.sqft + ' sqft on a ' + rec.units + '-unit record with assumed baths — total living area unverified (largest-building vs total ambiguous)' +
      (/3638\s+hillside/i.test(String(rec.address || '')) ? '; prior verified record Dec 19-20, 2026: buildings 754 + 518 = 1,272 sqft' : '') + ' — county assessor card required, shown not corrected');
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
    distressed: r.distressed === true ||
      (Array.isArray(r.saleFlags) && r.saleFlags.length > 0) ||
      /distress|giveaway|low outlier|flagged transfer|non-arm|arm's-length unverified|fixer|as[- ]is|fire[- ]damag|foreclos|auction|teardown|nominal/i.test(String(r.reason || '')),
    note: r.reason ? String(r.reason).slice(0, 160) : null,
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
    return String(b.date || '').localeCompare(String(a.date || ''));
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
    const st = STATE_ABBR_ALL[tail] || ((tail.match(/\b([a-z]{2})\b/) || [])[1] || '');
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
  const active = l && ['active', 'pending', 'listed', 'for sale', 'forsale'].indexOf(l.status) >= 0;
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
  return { status: 'listed', listed: true, pass: true,
    label: 'LISTED — PASS (listed-first)',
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
    if(hit&&hit.distressed){dropped.push(b.address+' (distressed-context — cannot anchor)');return;}
    /* Round3 Hillside: excluded (not distressed-flagged) fed rows
       survived guardRead, then re-entered deterministic math via
       the anchor pool with their flags stripped. Excluded = context
       only, whatever Gemini picks. */
    if(hit&&hit.excluded){dropped.push(b.address+' (adjudicated excluded/context — cannot anchor)');return;}
    if(hit&&hit.sqft>0&&areaPpsf>0&&(hit.amount/hit.sqft)<0.5*areaPpsf){dropped.push(b.address+' (fixer/distressed outlier vs area — cannot anchor)');return;}
    if(read.arv>0&&amt>0&&amt<0.55*read.arv){dropped.push(b.address+' (fixer/distressed outlier vs ARV — cannot anchor)');return;}
    if(/fixer|unrenovated|as[- ]is|fire[- ]damag|distressed|needs (full|major) (rehab|work)|teardown/i.test(String(b.why||''))){dropped.push(b.address+' (not renovated retail — context only, cannot anchor)');return;}
    if(hit){ // fed verified sale (Realie/county): enrich from feed
      b.date=b.date||hit.date||null; b.beds=b.beds!=null?b.beds:hit.beds;
      b.baths=b.baths!=null?b.baths:hit.baths; b.sqft=b.sqft||hit.sqft||null;
      b.amount=hit.amount; b.verified='fed-sale';
    } else if(opts.requireVerified){
      // Grounding anchor: unverifiable = invented until proven.
      const miss=[];
      if(!b.sourceUrl)miss.push('sourceUrl');
      if(!b.date)miss.push('sale date');
      if(b.beds==null||b.baths==null)miss.push('bed/bath');
      if(!b.sqft)miss.push('sqft');
      if(miss.length){dropped.push(b.address+' (unverifiable anchor — missing '+miss.join('/')+', rejected)');return;}
      const ageMo=(Date.now()-Date.parse(b.date+'T12:00:00Z'))/2629800000;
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
    const sorted=kept.slice().sort((a,b)=>Number(a.amount)-Number(b.amount));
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
    const sorted=kept.slice().sort((a,b)=>Number(a.amount)-Number(b.amount));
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
    /* Keep the most complete copy of the same house. */
    const score = x => ['date','beds','baths','sqft','sourceUrl'].filter(f => x[f] != null && x[f] !== '').length;
    if (!prev || score(b) > score(prev)) seen.set(k, b);
  }));
  return [...seen.values()].sort((a, b) =>
    String(a.address).localeCompare(String(b.address)) || ((a.amount || 0) - (b.amount || 0)));
}
/* Round8 Gemini credit exhaustion (live Dec17: RESOURCE_EXHAUSTED
   prepayment depleted blanked fresh Ya/Pauline): exhaustion is a
   CREDIT STATE, never a blank-numbers verdict. Owned fallback
   (market pool / county appraised) prices the house; state is
   logged + carried on the payload, no credits bought here. */
function geminiCreditState(attempts) {
  const a = attempts || [];
  const hit = a.find(x => x && (x.httpStatus === 429 ||
    /RESOURCE_EXHAUSTED|prepayment|credits? (are )?depleted|quota/i.test(String(x.error || ''))));
  return hit ? 'exhausted' : (a.some(x => x && x.status === 'ok') ? 'ok' : 'unavailable');
}
async function tryGrounding(apiKey, prompt, deadline, shortPrompt) {
  const attempts = [];
  // Wave 1: flash / flash-lite / Pro in PARALLEL, pools merged.
  const wave1 = await Promise.all(GROUNDING_ATTEMPTS.map((att) =>
    groundingOne(apiKey, prompt, att, deadline, attempts, '').then((r) => r && Object.assign({ kind: 'grounding' }, r)).catch(() => null)));
  const reads1 = wave1.filter(Boolean);
  let winner = reads1.slice().sort((a,b)=>((b.read.best3||[]).length-(a.read.best3||[]).length))[0] || null;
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
  { model: 'gemini-3.5-flash', capMs: 12000 },
  { model: 'gemini-3.5-flash-lite', capMs: 8000 },
  { model: 'gemini-pro-latest', capMs: 10000 },
];
function buildListingPrompt(address) {
  return [
    'Use Google Search to check ONE thing: is this exact property currently listed for sale (active or pending on MLS / Zillow / Redfin / Realtor.com / Trulia)?',
    'EXACT ADDRESS: ' + address,
    'Search that exact address. A nearby, similar, or same-street address is NOT a hit — never report it.',
    'Report list price, MLS number, listed date, days on market, status, and source site/URL exactly as found for the exact address only.',
    'If no exact-address active/pending listing is found, found=false. Sold/expired/withdrawn is not active — report its real status, never as listed.',
    'Never invent a listing, price, MLS number, or date.',
    'Reply with ONLY this JSON object, no markdown, no extra text:',
    '{"found": <true|false>, "address": "<exact listing address or empty>", "status": "active|pending|sold|expired|withdrawn|unknown", "price": <number or null>, "mls": "<MLS number or empty>", "listDate": "<YYYY-MM-DD or empty>", "dom": <number or null>, "source": "<site name or empty>", "sourceUrl": "<URL or empty>"}',
  ].join('\n');
}
function parseListingRead(text) {
  if (!text) return null;
  const m = String(text).match(/\{[\s\S]*\}/);
  let j;
  try { if (!m) throw new Error('truncated'); j = JSON.parse(m[0]); } catch (e) { return null; }
  const inner = (j && typeof j.listing === 'object' && j.listing) ? j.listing : j;
  if (!inner || typeof inner.found !== 'boolean') return null;
  return parseListing(inner);
}
async function tryListing(apiKey, address, deadline) {
  const attempts = [];
  const prompt = buildListingPrompt(address);
  for (const att of LISTING_ATTEMPTS) {
    const left = Math.min(att.capMs, deadline - Date.now());
    if (left < 2500) { attempts.push({ model: att.model, error: 'skipped: budget' }); break; }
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
        continue;
      }
      const data = await res.json();
      const cand = data && data.candidates && data.candidates[0];
      const text = ((cand && cand.content && cand.content.parts) || []).map((x) => x.text || '').join('');
      const listing = parseListingRead(text);
      if (!listing) { attempts.push({ model: att.model, error: 'unparseable listing', ms: Date.now() - t0 }); continue; }
      const chunks = (cand.groundingMetadata && cand.groundingMetadata.groundingChunks) || [];
      const sources = chunks.map((c) => c.web && c.web.uri).filter(Boolean).slice(0, 8);
      attempts.push({ model: att.model, status: 'ok', ms: Date.now() - t0 });
      return { listing, model: att.model, sources, attempts };
    } catch (e) {
      clearTimeout(timer);
      attempts.push({ model: att.model, error: (e && e.name === 'AbortError') ? 'timeout' : String((e && e.message) || e), ms: Date.now() - t0 });
    }
  }
  return { listing: null, attempts };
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
const ENGINE_VERSION = 'p0-5'; /* Dec18 round2: canonical result every surface; p0-3 same-day poison (Hillside $156,479 / 2224 $204,688 / PI $190k surface-local reads) orphaned */ /* Dec17 Garrie: canonical identity no surface facts, NC TRIM/Brook Haven */ /* Dec17 fresh: exhausted-credit cache invalidated */ /* P0 canonical identity version */
const COUNTY_BY_CITY = { 'birmingham-al':'jefferson','jacksonville-fl':'duval','indianapolis-in':'marion',
  'kinston-nc':'lenoir','pantego-nc':'beaufort','greenville-nc':'pitt','washington-nc':'beaufort','waterbury-ct':'new-haven','aurora-nc':'beaufort','plantation-fl':'broward',
  'cleveland-oh':'cuyahoga','kansas-city-mo':'jackson','middletown-ct':'middlesex','fort-lauderdale-fl':'broward','ft-lauderdale-fl':'broward',
  'charlotte-nc':'mecklenburg','raleigh-nc':'wake','durham-nc':'durham','greensboro-nc':'guilford','winston-salem-nc':'forsyth',
  'dayton-oh':'montgomery','columbus-oh':'franklin','cincinnati-oh':'hamilton','akron-oh':'summit','toledo-oh':'lucas',
  'orlando-fl':'orange','tampa-fl':'hillsborough','miami-fl':'miami-dade','atlanta-ga':'fulton','memphis-tn':'shelby','nashville-tn':'davidson',
  'louisville-ky':'jefferson','lexington-ky':'fayette','richmond-va':'richmond-city','norfolk-va':'norfolk-city','houston-tx':'harris','dallas-tx':'dallas' };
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
  const city = normPart(parts[1] || '');
  let state = '';
  const tail = parts.slice(2).join(' ').trim();
  if (tail) { const t0 = STATE_ABBR[tail] || normPart(tail).split('-')[0] || ''; state = STATE_CODES.has(t0) ? t0 : ''; }
  const county = normCounty((subject && subject.county) || '') ||
    COUNTY_BY_CITY[city + '-' + state] || 'nocounty';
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
  if (id.street && id.city) { keys.push('v14:' + ENGINE_VERSION + ':' + day + ':' + id.base); /* ONE canonical result: surface facts never split identity (Garrie Run vs Analyze) */
    (id.baseAliases || []).forEach((b) => keys.push('v14:' + ENGINE_VERSION + ':' + day + ':' + b)); }
  else if (id.street) keys.push('v14:' + ENGINE_VERSION + ':' + day + ':' + id.street + '-' + id.zip + '-' + id.county);
  if (id.apn) { keys.push('v14:' + ENGINE_VERSION + ':' + day + ':apn-' + id.apn + '-' + id.county); /* parcel alias joins surfaces; Elizabeth APNs differ */
    (id.countyAliases || []).forEach((c) => keys.push('v14:' + ENGINE_VERSION + ':' + day + ':apn-' + id.apn + '-' + c)); }
  return keys;
}
const memCompsCache = new Map(); /* warm-lambda first-result hold: Blobs lag must not flip a repeat */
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
  return !!(v && v.status === 'ok' && v.deterministic && v.engineVersion === ENGINE_VERSION &&
    +v.arv > 0 && !(v.mao != null && v.mao <= 0));
}
async function canonicalFreezeGet(event, subject) {
  for (const k of canonicalFreezeKeys(subject)) {
    const m = memCompsCache.get(k);
    if (freezePayloadValid(m)) return m;
  }
  const store = compsCacheStore(event); if (!store) return null;
  for (const k of canonicalFreezeKeys(subject)) {
    try { const v = await store.get(k, { type: 'json' });
      if (freezePayloadValid(v)) { memCompsCache.set(k, v); return v; } } catch (e) {}
  }
  return null;
}
async function compsCacheGet(event, subject) {
  const frozen = await canonicalFreezeGet(event, subject);
  if (frozen) return frozen;
  for (const k of compsCacheKeys(subject)) {
    const m = memCompsCache.get(k);
    if (cachePayloadValid(m)) return m;
  }
  const store = compsCacheStore(event); if (!store) return null;
  for (const k of compsCacheKeys(subject)) {
    try {
      const v = await store.get(k, { type: 'json' });
      /* Same ET day, first result wins — thin included (Dec 17
         Troy: same house same day repeat identical). Thin used to
         expire after 30m / never cache, so repeats re-rolled
         Gemini and flipped. Fresh pull next ET day. */
      if (cachePayloadValid(v)) { memCompsCache.set(k, v); return v; }
    } catch (e) {}
  }
  return null;
}
async function compsCacheSet(event, subject, payload) {
  if (!payload || payload.status !== 'ok' || !(+payload.arv > 0) || (payload.mao != null && payload.mao <= 0)) return { stored: false, existing: null };
  if (!payload.deterministic) return { stored: false, existing: null };
  const existing = await compsCacheGet(event, subject);
  /* Dec 18 Hillside: a non-stampable screen-only first read ($22,075
     LOW) froze the house all day; a later exact3 stampable read must
     supersede it. Stampable-vs-stampable still first-wins. */
  if (existing && !(payload.stampable === true && existing.stampable !== true))
    return { stored: false, existing }; /* first same-day result wins; caller MUST return it */
  let ok = false;
  const store = compsCacheStore(event);
  for (const k of canonicalFreezeKeys(subject)) {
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
      !(payload.stampable === true && winner.stampable !== true)) {
    for (const k of compsCacheKeys(subject)) memCompsCache.set(k, winner);
    return { stored: false, existing: winner };
  }
  return { stored: ok, existing: null };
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
  if (id.street && id.city) { keys.push(prefix + ENGINE_VERSION + ':' + id.base);
    (id.baseAliases || []).forEach((b) => keys.push(prefix + ENGINE_VERSION + ':' + b)); }
  if (prefix === 'legal:') {
    if (id.apn) { keys.push(prefix + ENGINE_VERSION + ':apn-' + id.apn + '-' + id.zip + '-' + id.county);
      (id.countyAliases || []).forEach((c) => keys.push(prefix + ENGINE_VERSION + ':apn-' + id.apn + '-' + id.zip + '-' + c)); }
  } else if (id.apn) { keys.push(prefix + ENGINE_VERSION + ':apn-' + id.apn + '-' + id.county);
    (id.countyAliases || []).forEach((c) => keys.push(prefix + ENGINE_VERSION + ':apn-' + id.apn + '-' + c)); }
  return keys;
}
function anchorPoolKeys(subject) { return propertyKeys(subject, 'anchors:'); }
function headlineKeys(subject) { return propertyKeys(subject, 'headline:'); }
function legalCacheKeys(subject) { return propertyKeys(subject, 'legal:'); }
async function anchorPoolGet(event, subject) {
  const store = compsCacheStore(event); if (!store) return [];
  /* Persisted keys first, legacy same-day keys as fallback seed. */
  const keys = anchorPoolKeys(subject).concat(compsCacheKeys(subject).map(k => 'anchors:' + k));
  let pooled = [];
  for (const k of keys) {
    try { const v = await store.get(k, { type: 'json' }); if (v && Array.isArray(v.anchors)) pooled = mergeAnchorPool([{ best3: pooled }, { best3: v.anchors }]); } catch (e) {}
  }
  return pooled;
}
async function anchorPoolSet(event, subject, anchors) {
  const store = compsCacheStore(event); if (!store || !anchors || !anchors.length) return false;
  /* Round3: adjudicated excluded/distressed rows never persist as
     anchors — pooled poison re-anchored later runs flag-free. */
  anchors = anchors.filter(a => a && !a.excluded && !a.distressed);
  if (!anchors.length) return false;
  const prior = await anchorPoolGet(event, subject);
  const merged = mergeAnchorPool([{ best3: prior }, { best3: anchors }]);
  let ok = false;
  for (const k of anchorPoolKeys(subject)) {
    try { await store.setJSON(k, { anchors: merged, cachedAt: Date.now() }); ok = true; } catch (e) {}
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
      const merged = mergeAnchorPool([{ best3: (prior && prior.anchors) || [] }, { best3: list }]).slice(-120);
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
     partial record) geometric-reconciled $156k verified sales to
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
      ' outside sane band vs verified sales — not used, sale prices stand');
  if (appraisedSane && appraised < arv) {
    arv = Math.max(Math.round(Math.sqrt(arv * appraised)), Math.round(rawArv * 0.65));
    notes.push('reconciled toward county appraised $' + Math.round(appraised).toLocaleString());
  } else if (appraisedSane && appraised > arv && !specsKnown) {
    arv = Math.min(Math.round(Math.sqrt(arv * appraised)), Math.round(rawArv * 1.15));
    notes.push('specs unavailable — reconciled toward county appraised $' + Math.round(appraised).toLocaleString() + ' (geometric, capped)');
  }
  if (!notes.length) notes.push('IDENTICAL-POOL RISK — no differentiation input (subject specs/county appraised unavailable); raw verified pool anchor, may match other houses in this ZIP');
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
      why: (a.why || 'verified sold comp') + ' \u2014 pool-adjusted to subject (' +
        (adjNotes.length ? adjNotes.join(', ') : notes.join('; ')) + ')' });
  });
  const amts = adj.map(a => a.adjustedAmount).sort((x, y) => x - y);
  /* Round4: headline inside its own anchor range, always. Range is
     the adjusted anchor span; arv clamped into it. */
  arv = Math.max(amts[0], Math.min(amts[amts.length - 1], arv));
  return Object.assign({}, det, { arv, arvLow: amts[0], identicalPoolRisk: !specsKnown && !(appraised > 0), differentiationInput: specsKnown ? 'subject specs' : (appraisedSane ? 'county appraised' : null),
    arvHigh: amts[amts.length - 1], best3: adj, poolAdjusted: true,
    countyAppraisedValue: appraised || null,
    basis: (det.basis || 'verified market pool') + ' \u2014 ' + notes.join('; ') +
      ', LOW close-match, NOT stamped',
    verify: (det.verify || []).concat(['Pool read adjusted to this subject (' +
      notes.join('; ') + ') \u2014 not the raw ZIP anchor; LOW, NOT stamped, hand-check.']) });
}
async function marketPoolGet(event, subject, scope) {
  const store = compsCacheStore(event); if (!store) return [];
  const keys = subjectMarketKeys(subject).filter(k => scope === 'zip' ? k.startsWith('market:zip:') : k.startsWith('market:city:'));
  let pooled = [];
  for (const k of keys) {
    try { const v = await store.get(k, { type: 'json' });
      if (v && Array.isArray(v.anchors)) pooled = mergeAnchorPool([{ best3: pooled }, { best3: v.anchors }]); } catch (e) {}
  }
  /* ZIP can span cities: a same-ZIP anchor from another city never
     prices this house. City/state must match when both known. */
  const subjCs = parseCityState(subject && subject.address);
  const cityOk = (a) => { const c = parseCityState(a && a.address);
    return !(subjCs.city && c.city && subjCs.city !== c.city) && !(subjCs.state && c.state && subjCs.state !== c.state); };
  pooled = pooled.filter(cityOk);
  if (pooled.length || typeof store.list !== 'function') return pooled;
  /* Backfill: anchors verified before round8 live only in
     per-property pools/headlines. Bounded scan, matching scope
     only, then written to the market pool for next time. */
  try {
    const wantZip = scope === 'zip' ? (subjectMarketKeys(subject).find(k => k.startsWith('market:zip:')) || '').slice(11) : '';
    const wantCity = scope === 'city' ? (subjectMarketKeys(subject).find(k => k.startsWith('market:city:')) || '') : '';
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
          if ((wantZip && mk.includes('market:zip:' + wantZip)) || (wantCity && mk.includes(wantCity)))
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
  const store = compsCacheStore(event); if (!store) return null;
  for (const k of headlineKeys(subject)) {
    try { const v = await store.get(k, { type: 'json' }); if (v && v.arv > 0) return v; } catch (e) {}
  }
  return null;
}
async function headlineSet(event, subject, rec) {
  const store = compsCacheStore(event); if (!store || !rec || !(rec.arv > 0)) return false;
  let ok = false;
  for (const k of headlineKeys(subject)) {
    try { await store.setJSON(k, rec); ok = true; } catch (e) {}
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
    a.date && (Date.now() - Date.parse(a.date + 'T12:00:00Z')) <= 365 * 864e5 &&
    (Date.now() - Date.parse(a.date + 'T12:00:00Z')) >= -31 * 864e5) &&
    Math.max(...anchors.map(a => a.amount)) <= 1.45 * Math.min(...anchors.map(a => a.amount)));
  return { exact3, widened, specsKnown, anchorCount: anchors.length };
}
/* Round 5 Brenda: deal-room MARKETING $110,000 (rounded) replaced
   deterministic $110,900 on Analyze/Quick Offer. A persisted
   non-rounded deterministic headline outranks a rounded
   marketing/prior number; a non-rounded prior still corrects a
   poisoned rounded headline ($80K). One headline, every surface. */
/* Round6 verified deterministic seed: Brenda exact anchors verified
   live Dec16-17 (2245 W43 $110,900 etc). Marketing/deal-room/saved-edit
   rounded $110,000 poisoned every surface; seed outranks rounded
   headline/prior/room. Troy explicit edit still supersedes (caller). */
const SEED_HEADLINES=[{match:/2224\s+(w|west)\s+44th/,city:/jacksonville/,arv:110900,range:{low:110900,est:110900,high:125000},
 anchors:[{address:'2245 W 43rd St, Jacksonville, FL 32209',amount:110900,date:'2026-05-15',beds:2,baths:1,sqft:868},
 {address:'3316 Marlo St, Jacksonville, FL 32209',amount:125000,date:'2026-09-16',beds:2,baths:1,sqft:854},
 {address:'1559 W 31st St, Jacksonville, FL 32209',amount:113000,date:'2026-02-11',beds:2,baths:1,sqft:759}],
 source:'verified deterministic exact headline (seeded exact anchors)'}];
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
function headlineTrusted(rec) {
  /* P0: headline ONLY >=3 exact anchors or Troy explicit edit.
     Thin/pool/close-match/appraised/prior records never headline,
     whatever source text they carry. */
  if (!rec || !(rec.arv > 0)) return false;
  if (rec.provenance) return trustedProvenance(rec.provenance);
  if (rec.exact3 === true) return true;
  return /troy explicit edit|seeded exact|documented exact supersede/i.test(String(rec.source || ''));
}
function isPoolDerivedHeadline(rec) {
  if (!rec || !(rec.arv > 0) || rec.exact3) return false;
  if (rec.poolDerived || rec.ownedFallback || rec.poolAdjusted) return true;
  const src = String(rec.source || rec.basis || '');
  return /market pool|owned fallback|pool-adjusted|widened close-match|county appraised value close-match/i.test(src);
}
function establishedFor(headlineRec, systemArv, room, subject, provenance) {
  /* P0 provenance: systemArv/room prior trusted ONLY with exact3/
     troy-edit provenance. Browser/contact/localStorage/pool/thin
     priors are untrusted re-entry and are REJECTED here. */
  const seed = seedHeadline(subject);
  if (seed && !(headlineRec && headlineTrusted(headlineRec) &&
      /troy explicit edit/i.test(String(headlineRec.source || '')) &&
      Math.round(headlineRec.arv) !== seed.arv)) return seed;
  if (headlineRec && headlineTrusted(headlineRec)) return headlineRec;
  if (systemArv > 0 && trustedProvenance(provenance))
    return { arv: Math.round(systemArv), provenance, source: 'provenance-tagged prior (' + provenance + ')' };
  if (room && num(room.arv) > 0 && trustedProvenance(room.arvProvenance))
    return { arv: Math.round(num(room.arv)), provenance: room.arvProvenance, source: 'deal-room provenance-tagged ARV' };
  return null;
}
function applyHeadlineLock(subject, det, established) {
  if (!det || !(det.arv > 0)) return det;
  const q = anchorSetQuality(subject, det);
  det.widened = q.widened; det.exactSet = q.exact3;
  if (!established || !(established.arv > 0)) {
    /* No headline yet: only a proven exact 3-anchor set stamps.
       Widened/thin/spec-unproven = screen-only, labeled. */
    if (!q.exact3 && !det.doNotStamp) {
      det.doNotStamp = true;
      det.basis = (det.basis || 'verified anchors') + ' — screen-only (' +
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
  if (q.exact3 && !det.thin && !det.doNotStamp && !sameEvidence) { /* P0: fresh exact3 is headline-grade; documented supersede, >2% move explained in verify */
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
    { why: (a.why || 'verified sold comp') + ' — fresh set, did not supersede headline' }));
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
  if (a.date) { const mo = Math.max(0, (Date.now() - Date.parse(a.date)) / (30.44 * 864e5)); w *= 1 / (1 + mo / 12); }
  if (subject && subject.sqft > 0 && a.sqft > 0) w *= 1 / (1 + Math.abs(a.sqft - subject.sqft) / subject.sqft);
  if (subject && subject.beds != null && a.beds != null) w *= 1 / (1 + 0.5 * Math.abs(Number(a.beds) - Number(subject.beds)));
  if (subject && subject.baths != null && a.baths != null) w *= 1 / (1 + 0.5 * Math.abs(Number(a.baths) - Number(subject.baths)));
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
    if (subject.beds != null && (r.beds == null || Math.abs(Number(r.beds) - Number(subject.beds)) > t.bedTol)) return false;
    if (subject.baths != null && (r.baths == null || Math.abs(Number(r.baths) - Number(subject.baths)) > t.bathTol)) return false;
    if (subject.sqft && r.sqft && Math.abs(r.sqft - subject.sqft) > t.sqftTol * subject.sqft) return false;
    if (r.distance != null && Number(r.distance) > t.maxDist) return false;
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
  const sorted = rows.slice().sort((a, b) => a.amount - b.amount);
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
function deterministicComps(subject, sales, priorArv) {
  /* Deep audit Dec 16: subject itself (any address form), duplicate
     house, missing bed/bath legs, missing/future/stale dates and
     far sales used to anchor. Exact verified only, deterministic
     order (closest, newest, price, address) — same pool, same ARV
     every run, every surface. */
  const seenAddr = new Set();
  const fed = (sales || []).filter(r => {
    if (!r || !(r.amount > 0) || !r.address) return false;
    if (streetKey(r.address) === streetKey(subject.address)) return false;
    if (typeof exactAddressMatch === 'function' && exactAddressMatch(r.address, subject.address)) return false;
    const k = String(r.address).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
      .split(/\s+/).filter(t => !/^\d{5}$/.test(t))
      .map(t => ({ west: 'w', east: 'e', north: 'n', south: 's', street: 'st', avenue: 'ave', road: 'rd', drive: 'dr' }[t] || t)).join(' ');
    if (seenAddr.has(k)) return false;
    seenAddr.add(k);
    return true;
  }).map(r => (r.adjustedAmount != null &&
      !(r.adjustedAmount >= 0.5 * r.amount && r.adjustedAmount <= 1.5 * r.amount))
    ? Object.assign({}, r, { adjustedAmount: null }) : r);
  /* Assumed 1 bath (beds known, baths alone missing) — shown assumed
     by callers; exact screen uses it instead of blanking. */
  if (subject.beds != null && subject.beds > 0 && (subject.baths == null || subject.baths <= 0)) subject = Object.assign({}, subject, { baths: 1, bathsAssumed: true });
  /* Round3: area $/sqft median over CLEAN rows only — a distressed-
     heavy fed pool depressed the median until a $22,075 sale passed
     the fixer screen as retail. */
  const cleanFed = fed.filter(r => !r.excluded && !r.distressed);
  const ppsf = medianNum((cleanFed.length ? cleanFed : fed)
    .filter(r => r.sqft > 0).map(r => r.amount / r.sqft));
  const now = Date.now();
  /* P0 TIER-STOP widening: first tier with >=3 anchors locks;
     wider tiers are context only and never reprice. Unknown
     subject legs: anchors must agree with each other (one
     bed/bath cluster) inside the tier. */
  const clusterOf = (rows) => {
    if (subject.beds != null && subject.baths != null) return rows;
    const groups = new Map();
    rows.forEach(r => { const k = (r.beds == null ? '?' : r.beds) + '/' + (r.baths == null ? '?' : r.baths);
      if (!groups.has(k)) groups.set(k, []); groups.get(k).push(r); });
    return [...groups.values()].sort((a, b) =>
      (b.length - a.length) || (medianNum(a.map(r => r.amount)) - medianNum(b.map(r => r.amount))))[0] || [];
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
    (exactRankG(a) - exactRankG(b)) ||
    ((subject.beds != null && a.beds != null ? Math.abs(Number(a.beds) - Number(subject.beds)) : 0)
      - (subject.beds != null && b.beds != null ? Math.abs(Number(b.beds) - Number(subject.beds)) : 0)) ||
    (anchorWeight(subject, b) - anchorWeight(subject, a)) ||
    (a.amount - b.amount) || String(a.address).localeCompare(String(b.address)));
  const toBest = (rows, t) => sortAnchors(rows).slice(0, 3).map(r => ({
    address: r.address, amount: Math.round(r.amount),
    adjustedAmount: Math.round(r.adjustedAmount != null ? r.adjustedAmount : r.amount),
    adjustmentNotes: r.adjustmentNotes || ['no adjustment — verified sold price'],
    date: r.date || null, beds: r.beds != null ? r.beds : null,
    baths: r.baths != null ? r.baths : null, sqft: r.sqft || null,
    distance: r.distance != null ? r.distance : null,
    source: r.source || 'verified feed', sourceUrl: r.sourceUrl || '',
    tier: t ? t.tier : null,
    widenedArea: !!(r.widenedArea || (t && t.tier >= 2)),
    widenedTime: !!(r.widenedTime || (t && t.tier >= 3)),
    verified: 'fed-sale',
    why: 'verified sold comp' + (t ? ' — ' + t.label : '') +
      ((r.widenedArea || (t && t.tier >= 2)) ? ' — WIDENED area' : '') +
      ((r.widenedTime || (t && t.tier >= 3)) ? ' — widened time' : '') }));
  let lockedTier = null, lockedRows = [];
  for (const t of COMP_TIERS) {
    const rows = clusterRetail(dropLowOutliers(clusterOf(tierAnchors(subject, fed, t, ppsf, now))));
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
  if (exactFed.length && best3.some(a => exactRankG(a) === 2)) {
    const exactBest = toBest(exactFed, lockedTier);
    const fill = best3.filter(a => exactRankG(a) < 2);
    const seenA = new Set(fill.map(a => a.address));
    for (const a of exactBest) if (!seenA.has(a.address) && fill.length < 3) { fill.push(a); seenA.add(a.address); }
    for (const a of best3) if (!seenA.has(a.address) && fill.length < 3) { fill.push(a); seenA.add(a.address); }
    best3 = sortAnchors(fill).slice(0, 3);
    if (lockedTier && lockedTier.tier <= 1) lockedTier = COMP_TIERS[2];
  }
  if (best3.length >= 3) {
    const arv = weightedP40(best3, subject);
    const amts = best3.map(r => r.adjustedAmount).sort((a, b) => a - b);
    const exactTier = lockedTier.tier <= 1;
    return { deterministic: true, thin: !exactTier, closeMatchThin: !exactTier,
      doNotStamp: !exactTier, tier: lockedTier.tier, tierLabel: lockedTier.label,
      arv, arvLow: amts[0], arvHigh: amts[amts.length - 1], best3, anchorCount: 3,
      confidence: exactTier ? 'medium' : 'low',
      basis: 'verified sold comps — ' + lockedTier.label + ', weighted p40 reconciliation' +
        (exactTier ? '' : ', widened tier LOW close-match, NOT stamped'),
      priorArv: priorArv || null,
      verify: [anchorVerifyLine(best3)].concat(exactTier ? [] : ['Widened tier ' + lockedTier.label + ' — LOW close-match, NOT stamped; headline needs exact T0/T1 set or Troy edit.']) };
  }
  /* FRESH-HOUSE WIDEN (round 5 Donald Joyner withheld, no numbers):
     strict screens (12mo, sqft ±20%, exact legs) zeroed every anchor
     though verified sales existed. Widen labeled: 36mo, sqft ±50%,
     bed/bath cluster, distressed/subject still never anchor.
     Close-match LOW lowest anchor, doNotStamp — never blank. */
  if (!best3.length && fed.length && !(priorArv > 0)) {
    const widenedPool = fed.filter(r => {
      const t = r.date ? Date.parse(r.date) : NaN;
      if (!isFinite(t) || t > now + 31 * 864e5 || now - t > 36 * 30.44 * 864e5) return false;
      if (subject.sqft && r.sqft && Math.abs(r.sqft - subject.sqft) > 0.5 * subject.sqft) return false;
      if (r.distance != null && Number(r.distance) > 15) return false;
      if (r.distressed === true || r.excluded === true) return false;
      if (/distress|fixer|as-is|fire|foreclos|auction|low outlier|flagged transfer|non-arm/i.test(String(r.why || r.condition || r.note || r.reason || ''))) return false;
      return r.amount >= 5000;
    });
    /* Round7 fresh (Ya Chen withheld x2, legal/APN found): anchors
       existed but every one sat outside 36mo/sqft±50%/15mi. Second
       labeled widen tier — 60mo, any sqft, <=25mi, bed/bath cluster,
       distressed/subject/nominal still never anchor. Numbers LOW
       close-match, never blank when verified anchors exist. */
    const ultraPool = widenedPool.length ? widenedPool : fed.filter(r => {
      const t = r.date ? Date.parse(r.date) : NaN;
      if (!isFinite(t) || t > now + 31 * 864e5 || now - t > 60 * 30.44 * 864e5) return false;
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
      : ([...groups.values()].sort((a, b) => (b.length - a.length) ||
          (medianNum(a.map(r => r.amount)) - medianNum(b.map(r => r.amount))))[0] || []);
    /* Round3: widened cluster was anchored on the LOWEST sale
       (<=1.45x low), so a distressed low sale defined the cluster
       and retail sales were the outliers. Retail-gap cluster now. */
    const wCluster = clusterRetail(dropLowOutliers(clusterPool))
      .slice().sort((a, b) => a.amount - b.amount);
    if (wCluster.length) {
      const wBest = wCluster.slice(0, 3).map(r => ({ address: r.address, amount: Math.round(r.amount),
        date: r.date || null, beds: r.beds != null ? r.beds : null, baths: r.baths != null ? r.baths : null,
        sqft: r.sqft || null, source: r.source || 'verified feed', sourceUrl: r.sourceUrl || '',
        adjustedAmount: Math.round(r.amount), adjustmentNotes: ['widened close-match — raw verified price'], widenedTime: true, verified: 'fed-sale',
        why: 'verified sold comp — WIDENED close-match (' + (widenedPool.length ? '36mo/sqft ±50%' : '60mo/any sqft/25mi') + '), LOW, hand-check' }));
      const amts = wBest.map(r => r.amount).sort((a, b) => a - b);
      return { deterministic: true, thin: true, closeMatchThin: true, widenedCloseMatch: true,
        noAnchor: false, doNotStamp: true, arv: weightedP40(wBest, subject), arvLow: amts[0],
        arvHigh: amts[amts.length - 1], best3: wBest, anchorCount: wBest.length,
        confidence: 'low', priorArv: null,
        basis: 'widened close-match (' + (widenedPool.length ? '36mo/sqft ±50%' : '60mo/any sqft/25mi') + ') — ' + wBest.length + ' verified sold anchor(s), LOW confidence, NOT stamped',
        verify: [anchorVerifyLine(wBest), 'Widened close-match (' + (widenedPool.length ? '36mo, sqft ±50%' : '60mo, any sqft, 25mi') + ', bed/bath cluster) — LOW, NOT stamped; hand-check before offering. Legal/APN from free county GIS or honest NOT FOUND.'] };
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
      confidence: 'low', basis: 'close-match thin \u2014 ' + best3.length + ' verified sold anchor(s), LOW confidence, NOT stamped',
      priorArv: null,
      verify: [anchorVerifyLine(best3), 'Only ' + best3.length + ' verified sold anchor(s) even widened \u2014 close-match LOW read (weighted p40 of adjusted anchors), NOT saved/stamped; hand-check before offering.'] };
  }
  return { deterministic: true, thin: true, noAnchor: best3.length === 0, doNotStamp: true, arv: priorArv > 0 ? Math.round(priorArv) : null, arvLow: priorArv || null, arvHigh: priorArv || null, best3, anchorCount: best3.length, confidence: 'low',
    basis: best3.length ? 'thin \u2014 ' + best3.length + ' verified sold anchor(s), headline prior/deal-room ARV stands' : 'thin \u2014 verified comps unavailable', priorArv: priorArv || null,
    verify: [best3.length
      ? 'Only ' + best3.length + ' verified sold anchor(s) \u2014 deterministic anchors shown, headline is prior/deal-room ARV, NOT a new stamped read. Nothing stamped.'
      : 'Paid comp feed disconnected (Troy, Dec 20) — owned canonical/county evidence only; headline is prior/deal-room ARV, NOT a new comp read. Nothing stamped.'] };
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
    let established = establishedFor(headlineRec, opts && opts.systemArv, room, subject, opts && opts.systemArvProvenance);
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
    /* Round10: cached raw pool read (round8/9 identical $114,900)
       re-adjusts on serve with county appraised — never raw again. */
    const poolishCached = out.ownedFallback || out.poolDerived ||
      /market pool|owned fallback|pool-adjusted|widened close-match/i.test(String(out.basis || ''));
    if (poolishCached && out.best3 && out.best3.length &&
        !out.best3.some(a => a.adjustedAmount != null && a.adjustedAmount !== a.amount)) {
      const cl0 = await subjectCountyLegal(subject.address, event).catch(() => null);
      const adj = adjustPoolRead(subject, out, (cl0 && cl0.appraisedValue) || subject.appraisedValue, cl0);
      if (adj && adj.poolAdjusted) { const m0 = offerMath(adj.arv, out.repairs != null ? out.repairs : 30000);
        out = Object.assign({}, out, adj, { mao: m0.mao, lao: m0.lao, spread: m0.spread }); }
    }
    const sj = out.subject || {};
    if (!sj.legal || /^not found$/i.test(String(sj.legal))) {
      const cl = await subjectCountyLegal(subject.address, event).catch(() => null); /* round10 was undefined legalPromise */
    /* Round10 fetch subject specs/appraised BEFORE pool pricing. */
    if (cl) { if (subject.beds == null && cl.beds > 0) subject.beds = cl.beds;
      if (subject.baths == null && cl.baths > 0) subject.baths = cl.baths;
      if (!(subject.sqft > 0) && cl.sqft > 0) subject.sqft = cl.sqft;
      if (!(subject.appraisedValue > 0) && cl.appraisedValue > 0) subject.appraisedValue = cl.appraisedValue; }
      if (cl && cl.found && cl.legal) {
        out = Object.assign({}, out, { subject: Object.assign({}, sj, {
          legal: cl.legal, apn: cl.apn || sj.apn || null, county: cl.county || sj.county || null,
          owner: cl.owner || sj.owner || null, legalStatus: cl.status || sj.legalStatus }) });
      }
    }
  } catch (e) {}
  return out;
}

exports.handler = async (event) => {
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
  subject.address = String(subject.address || body.address || '').slice(0, 200);
  if (!subject.address) return json(400, corsHeaders, { status: 'error', error: 'Body needs subject.address' });
  subject.beds = num(subject.beds); subject.baths = num(subject.baths);
  subject.sqft = num(subject.sqft); subject.yearBuilt = num(subject.yearBuilt);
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
  const opts = {
    repairs,
    askingPrice: num(body.askingPrice),
    /* P0: prior numeric value carries NO trust without provenance
       exact3/troy-edit/seed. Browser/contact/localStorage/pool/
       thin re-entry blocked here, before any pricing/headline. */
    systemArv: (body.troyEdit === true || trustedProvenance(body.systemArvProvenance))
      ? num(body.systemArv) : null,
    systemArvProvenance: body.troyEdit === true ? 'troy-edit' : (body.systemArvProvenance || null),
    rejectedPriorArv: (num(body.systemArv) > 0 && !(body.troyEdit === true || trustedProvenance(body.systemArvProvenance)))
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
    if (!apiKey) {
      return json(200, corsHeaders, { status: 'error', mode: 'listing',
        listing: { status: 'not-checked', listed: false, label: 'Listing not checked — hand-check before offering' },
        diag: 'live search: GEMINI_API_KEY missing in Netlify' });
    }
    const r = await tryListing(apiKey, subject.address, Date.now() + budgetMs);
    if (!r.listing) {
      return json(200, corsHeaders, { status: 'error', mode: 'listing',
        listing: { status: 'not-checked', listed: false, label: 'Listing not checked — hand-check before offering' },
        listingAttempts: r.attempts, diag: diagLine(r.attempts, []) });
    }
    const lpayload = { status: 'ok', mode: 'listing', model: r.model,
      sources: r.sources, listingAttempts: r.attempts,
      listing: gateListing(r.listing, subject.address, 'listing') };
    await listingCacheSet(event, subject, lpayload); // first gated result (listed PASS stands) wins today
    return json(200, corsHeaders, lpayload);
  }

  // DETERMINISTIC: fresh/force ignored — canonical deal-room facts/prior win; verified
  // anchors only; thin identical cached. No Gemini ARV/anchors.
  {
    const troyEdit = body.troyEdit === true && opts.systemArv > 0;
    /* Legal lookup starts NOW, in parallel with grounding: NC OneMap
       takes 5-6s+ live and starting it after grounding aborted it
       against the function budget (Welverly NOT FOUND). */
    const legalPromise = subjectCountyLegal(subject.address, event).catch(() => null);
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
      else if (num(room.arv) > 0 && trustedProvenance(room.arvProvenance) && !(opts.systemArv > 0)) {
        opts.systemArv = num(room.arv); opts.systemArvProvenance = room.arvProvenance;
      } /* unprovenanced deal-room/marketing ARV never prices/headlines (P0) */
    }
    /* Round7: persisted headline resolved BEFORE pricing/cache.
       It used to be read after deterministicComps, so a no-anchor
       Analyze det (arv null) never saw the in-thread headline and
       withheld Loviette $153K / Terry $140K even with APN. */
    const _seedFacts = seedHeadline(subject);
    if (_seedFacts) { if (subject.beds == null) subject.beds = 2; if (subject.baths == null) subject.baths = 1;
      if (!(subject.sqft > 0)) subject.sqft = 888; }
    /* Assumed 1 bath BEFORE cache/headline lock too: the cache-hit
       lock judged exact3 against baths=null and withheld a stampable
       Indy set (only assumed fact, shown assumed). */
    if (subject.beds != null && subject.beds > 0 && (subject.baths == null || subject.baths <= 0)) {
      subject.baths = 1; subject.bathsAssumed = true;
    }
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
    const establishedEarly = troyEdit ? null : establishedFor(headlineRecEarly, opts.systemArv, room, subject, opts.systemArvProvenance);
    if (establishedEarly && establishedEarly.arv > 0 && !(opts.systemArv > 0))
      opts.systemArv = Math.round(establishedEarly.arv);
    let hit = troyEdit ? null : await compsCacheGet(event, subject);
    /* Non-stampable same-day freeze must not block a surface now
       feeding >=3 exact verified sales: recompute; a stampable
       result supersedes the cached screen read in compsCacheSet. */
    if (hit && hit.stampable !== true &&
        sales.filter((r) => r.exactMatch && !r.excluded && !r.distressed).length >= 3) hit = null;
    if (hit) { // same-day first read wins ONLY after headline lock + legal refresh
      let lockedHit = await lockCachedPayload(event, subject, hit, opts, room);
      try { const lc = await listingCacheGet(event, subject);
        if (lc && lc.listing) lockedHit = Object.assign({}, lockedHit, { listing: lc.listing }); } catch (e) {}
      const repC = lockedHit.isLot ? 0 : repairs;
      const mathC = offerMath(lockedHit.arv, repC);
      return json(200, corsHeaders, Object.assign({}, lockedHit, { cached: true, sharedCache: true, repairs: repC, mao: mathC.mao, lao: mathC.lao, spread: mathC.spread, tier: mathC.tier, tierLabel: mathC.tierLabel }));
    }
    /* Troy's only assumed fact: 1 bath when baths ALONE is missing,
       shown assumed — exact screen must not blank on it. */
    if (subject.beds != null && subject.beds > 0 && (subject.baths == null || subject.baths <= 0)) {
      subject.baths = 1; subject.bathsAssumed = true;
    }
    let verified = sales;
    /* Persisted per-property anchor pool merges into every run:
       yesterday's verified anchors still price today, so a fresh
       partial roll cannot flip the cluster (round 3). */
    const pooledPrior = await anchorPoolGet(event, subject);
    if (pooledPrior.length) verified = mergeAnchorPool([{ best3: verified }, { best3: pooledPrior }])
      .map(a => Object.assign({ exactMatch: true }, a));
    if (verified.length < 3) verified = verified.concat(await attomSales(subject));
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
    if (det.thin && apiKey && !detSufficient) {
      // Troy Dec 15: Gemini must pull comps. Gemini finds anchors ONLY;
      // guardRead(requireVerified) rejects any anchor without date+
      // bed/bath+sqft+sourceUrl, same ZIP, exact bed/bath, sqft ±20%.
      // ARV is deterministic lowest-anchor math, never Gemini's number.
      const groundingDeadline = Date.now() + budgetMs;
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
        const anchors = (g.read.best3 || []).map(b => ({ address: b.address, amount: Number(b.amount), date: b.date, beds: b.beds, baths: b.baths, sqft: b.sqft, source: b.source || 'Gemini live search', sourceUrl: b.sourceUrl, widenedArea: !!b.widenedArea, widenedTime: !!b.widenedTime, excluded: b.excluded === true, distressed: b.distressed === true }));
        const pooledAnchors = mergeAnchorPool([{ best3: await anchorPoolGet(event, subject) }, { best3: anchors }]);
        await anchorPoolSet(event, subject, pooledAnchors);
        const detG = deterministicComps(subject, verified.concat(pooledAnchors), opts.systemArv);
        det.verify = (det.verify || []).concat(groundingDropped.map(d => 'Anchor rejected: ' + d));
        if (!detG.thin || detG.closeMatchThin) {
          /* Close-match copy must not contradict itself: drop the
             thin-prior headline line when screen-only numbers exist. */
          const priorVerify = (det.verify || []).filter(v => !(detG.closeMatchThin && /prior\/deal-room ARV|Nothing stamped/i.test(v)));
          det = detG; det.verify = priorVerify.concat(detG.verify || []);
          if (!detG.thin) det.basis = (g.model ? 'Gemini-found verified sold anchors, owned deterministic weighted-p40 ARV' : 'Owned deterministic verified anchors, weighted-p40 ARV') + (anchors.some(a => a.widenedArea) ? ' — WIDENED same-city area, labeled' : '');
          groundingModel = g.model; groundingSources = g.sources || [];
        }
      }
    }
    const cl = await legalPromise; /* started in parallel at block top */
    if (cl && cl.apn && !subject.apn) subject.apn = normApn(cl.apn) || null; /* APN alias keys written below */
    /* ROUND8 OWNED FALLBACK — Gemini credits exhausted / feed capped
       must NEVER blank a found house (fresh Ya Chen + Pauline
       withheld live). Order: same-ZIP verified market pool ->
       county APPRAISED value (free GIS, conservative) -> same-city
       verified market pool. All labeled LOW close-match, NOT
       stamped, hand-check. No paid pull, no credits bought. */
    const creditState = geminiCreditState(groundingAttemptsAll);
    if (creditState === 'exhausted')
      console.log('[gemini-comps] Gemini credit state: EXHAUSTED (RESOURCE_EXHAUSTED/prepayment) — owned fallback pricing, no credits bought');
    const poolHeadlineInvalidated = isPoolDerivedHeadline(headlineRecEarly);
    if (cl && cl.appraisedValue > 0 && !(subject.appraisedValue > 0)) subject.appraisedValue = cl.appraisedValue;
    if (cl) { if (subject.beds == null && cl.beds > 0) subject.beds = cl.beds;
      if (subject.baths == null && cl.baths > 0) subject.baths = cl.baths;
      if (!(subject.sqft > 0) && cl.sqft > 0) subject.sqft = cl.sqft; }
    if ((!(det.arv > 0) && !(opts.systemArv > 0)) ||
        (poolHeadlineInvalidated && det.thin && !anchorSetQuality(subject, det).exact3)) {
      const tryPool = async (scope) => {
        const pool = await marketPoolGet(event, subject, scope).catch(() => []);
        if (!pool.length) return null;
        const d = deterministicComps(subject,
          pool.map(a => Object.assign({ widenedArea: scope === 'city' }, a)), null);
        return (d.arv > 0) ? d : null;
      };
      let owned = await tryPool('zip');
      if (owned) owned = adjustPoolRead(subject, owned, (cl && cl.appraisedValue) || subject.appraisedValue, cl);
      let ownedKind = owned ? 'same-ZIP verified market pool' : null;
      if (!owned && cl && cl.appraisedValue > 0) {
        const arvC = Math.round(cl.appraisedValue);
        owned = { deterministic: true, thin: true, closeMatchThin: true, countyAppraised: true,
          noAnchor: false, doNotStamp: true, arv: arvC, arvLow: arvC, arvHigh: arvC,
          best3: [], anchorCount: 0, confidence: 'low', priorArv: null,
          basis: 'county appraised value close-match — ' + (cl.county || 'county') +
            ' GIS appraised $' + arvC.toLocaleString() + ', LOW confidence, NOT stamped',
          verify: ['No verified sold anchor in owned evidence (paid comp feed disconnected, Troy Dec 20) — numbers off the free county appraised value, LOW, NOT stamped; hand-check comps before offering.'] };
        ownedKind = 'county appraised value';
      }
      if (!owned) { owned = await tryPool('city'); if (owned) owned = adjustPoolRead(subject, owned, (cl && cl.appraisedValue) || subject.appraisedValue, cl); ownedKind = owned ? 'same-city verified market pool (WIDENED area)' : null; }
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
    if (det.closeMatchThin && /widened/i.test(det.basis || '') && det.best3 && det.best3.length && !det.poolAdjusted) {
      det = adjustPoolRead(subject, det, (cl && cl.appraisedValue) || subject.appraisedValue, cl);
      det.poolDerived = true; det.closeMatchThin = true; det.thin = true; det.doNotStamp = true;
    }
    /* HEADLINE LOCK: persisted headline wins; prior/deal-room/
       stamped ARV seeds it. Troy explicit edit is the only manual
       supersede. Fresh widened/thin/material sets never flip it. */
    const headlineRec = await headlineGet(event, subject);
    let established = troyEdit ? null : establishedFor(headlineRec, opts.systemArv, room, subject, opts.systemArvProvenance);
    det = applyHeadlineLock(subject, det, established);
    if (!(det.arv > 0) && established && established.arv > 0) {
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
    const stampable = !!(det.arv > 0 && (troyEdit || (qHead.exact3 && !det.thin && !det.doNotStamp &&
      !det.ownedFallback && !det.poolDerived && !det.poolAdjusted && !det.closeMatchThin)));
    det.stampable = stampable;
    det.headlineProvenance = troyEdit ? 'troy-edit' : stampable ? 'exact3' : null;
    if (!stampable) det.doNotStamp = true;
    if (stampable) {
      await headlineSet(event, subject, { arv: Math.round(det.arv), anchors: det.best3 || [],
        anchorCount: det.anchorCount != null ? det.anchorCount : (det.best3 || []).length,
        exact3: qHead.exact3, widened: qHead.widened, stamped: true,
        provenance: det.headlineProvenance,
        source: troyEdit ? 'Troy explicit edit' : det.supersededHeadline ? 'documented exact supersede' : 'exact3 deterministic verified comps',
        establishedAt: (headlineRec && headlineTrusted(headlineRec) && headlineRec.establishedAt) || Date.now(), updatedAt: Date.now() });
    }
    det.best3 = (det.best3 || []).map(a => Object.assign({}, a, { adjustedAmount: Math.round(a.adjustedAmount != null ? a.adjustedAmount : a.amount), adjustmentNotes: a.adjustmentNotes || ['verified sold price'] }));
    const isLot = subject.isLot === true;
    const repairsEff = isLot ? 0 : repairs;
    const math = offerMath(det.arv, repairsEff);
    const payload = Object.assign({ status: 'ok', mode: det.thin ? 'deterministic-thin' : 'deterministic-verified',
      modeLabel: det.headlineHeld ? 'Headline lock — established ARV stands, fresh set screen-only, nothing stamped'
        : det.closeMatchThin ? 'Close-match thin — LOW confidence, verified anchor(s) only, nothing stamped'
        : det.doNotStamp && det.anchorCount >= 3 ? 'Widened/spec-unproven verified anchors — LOW confidence, screen-only, nothing stamped'
        : det.thin ? ((det.anchorCount > 0) ? 'Deterministic verified anchor(s) — headline prior ARV stands, nothing stamped' : 'Verified comps unavailable — prior/deal-room ARV headline, nothing stamped') : 'Verified sold comps (deterministic)',
      model: groundingModel, sources: groundingSources, salesFed: verified.length, droppedInvented: groundingDropped,
      subjectVerification: subjectVerificationFor(subject),
      subject: { address: subject.address, beds: subject.beds, baths: subject.baths, bathsAssumed: !!subject.bathsAssumed, sqft: subject.sqft, units: subject.units != null ? subject.units : null, propertyType: subject.propertyType || '', isLot,
        legal: (cl && cl.found) ? cl.legal : 'NOT FOUND', apn: (cl && cl.apn) || null,
        county: (cl && cl.county) || null, owner: (cl && cl.owner) || null,
        legalStatus: (cl && cl.status) || 'NOT FOUND — never invented; pull county assessor/recorder before contract',
        appraisedValue: (cl && cl.appraisedValue) || null },
      isLot, repairs: repairsEff, excluded: [], distressedRead: '', unsafe: '', read: det.headlineHeld ? 'Headline lock: established ARV stands; fresh set shown as screen-only context, nothing stamped.' : det.closeMatchThin ? 'Close-match thin: ' + det.anchorCount + ' verified anchor(s), LOW — numbers to work off, hand-check before offering.' : det.thin ? 'Thin: fewer than 3 exact verified sold anchors — prior ARV stands.' : 'Verified sold anchors, weighted p40 ARV of adjusted verified anchors.',
      listing: { status: 'checking', listed: false, label: 'Checking listing…' },
      mao: math.mao, lao: math.lao, spread: math.spread, tier: math.tier, tierLabel: math.tierLabel,
      note: det.thin ? 'Thin read — do not stamp new ARV/MAO.' : 'Deterministic verified comps.',
      geminiCreditState: creditState, geminiUsed: !!groundingModel, arvSource: groundingModel ? 'gemini-anchors-owned-math' : (det.ownedFallback ? 'owned-fallback' : 'owned-deterministic'), countyAppraisedValue: (cl && cl.appraisedValue) || null,
      engineVersion: ENGINE_VERSION, canonicalKey: compsCacheKeys(subject)[0] || null,
      stampable: !!det.stampable, headlineProvenance: det.headlineProvenance || null,
      rejectedPriorArv: opts.rejectedPriorArv || null, llmNumeric: false,
      sharedCache: true, cached: false }, det);
    try { const lc = await listingCacheGet(event, subject); if (lc && lc.listing) payload.listing = lc.listing; } catch (e) {}
    payload.cachedAt = Date.now();
    payload.anchorPool = det.best3 || [];
    const cacheRes = await compsCacheSet(event, subject, payload);
    if (cacheRes && cacheRes.existing) {
      /* First same-day result wins — return IT, never the repeat's
         freshly rolled different numbers (Welverly flip root). */
      const hit2 = await lockCachedPayload(event, subject, cacheRes.existing, opts, room);
      const rep2 = hit2.isLot ? 0 : repairs;
      const math2 = offerMath(hit2.arv, rep2);
      return json(200, corsHeaders, Object.assign({}, hit2, { cached: true, sharedCache: true, repairs: rep2, mao: math2.mao, lao: math2.lao, spread: math2.spread, tier: math2.tier, tierLabel: math2.tierLabel }));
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
    subject: { address: subject.address, beds: subject.beds, baths: subject.baths, bathsAssumed: !!subject.bathsAssumed, sqft: subject.sqft, units: subject.units != null ? subject.units : null, propertyType: subject.propertyType || '', isLot },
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
  if (!noAnchor) await compsCacheSet(event, subject, payload); /* first same-day wins */
  return json(200, corsHeaders, payload);
};

exports._test = { subjectVerificationFor, priorVerifiedFacts, ENGINE_VERSION, cachePayloadValid, canonicalIdentity, weightedP40, anchorWeight, COMP_TIERS, trustedProvenance, headlineTrusted, isPoolDerivedHeadline, adjustPoolAnchor, adjustPoolRead, geminiCreditState, anchorMarketKeys, subjectMarketKeys, marketPoolGet, marketPoolWrite, normApn, deterministicComps, establishedFor, seedHeadline, lockCachedPayload, mergeAnchorPool, subjectCountyLegal, canonicalFromDealRoom, compsCacheKeys, compsCacheGet, compsCacheSet, canonicalFreezeKeys, canonicalFreezeGet, freezePayloadValid, anchorPoolGet, anchorPoolSet, headlineKeys, headlineGet, headlineSet, legalCacheKeys, anchorSetQuality, applyHeadlineLock, etDay, widenPrompt, setCacheStore: (st) => { cacheStoreOverride = st; }, truliaSlugOk, truliaBodyOk, parseTruliaCandidates, parseTruliaRead, buildPrompt, buildShortGroundingPrompt, buildListingPrompt, parseListingRead, parseRead, parseListing, gateListing, exactAddressMatch, normAddress, parseCityState, verifyBest3, guardRead, conservativeArv, streetKey, offerMath, tierFor, listingCacheKeys, listingCacheGet, listingCacheSet, cleanSale, diagLine, trimSales, firstOk, MAX_SALES, MAX_TOKENS, TOTAL_BUDGET_MS, GROUNDING_ATTEMPTS, LISTING_ATTEMPTS };
