const ccAuth = require('./cc-auth');
// netlify/functions/data-api.js
// data provider property records + MLS/public-record comparables via Netlify
// serverless function. Keeps the data API key server-side (Netlify env).
//
// Dashboard calls:
//   GET /.netlify/functions/data-api?address=<url-encoded full address>
//
// Response shape: { matched, address, property, comps } — the shape the
// Comps page consumes (shared with realie-comps.js). The page tries
// Realie for comps first, then this source; this source also supplies
// the subject record. (ATTOM fallback removed Nov 18, 2026; Resideline
// was the comp feed Nov 18–19, replaced by Realie Nov 19, 2026.)
//
// Costs ~2 API credits per address (1 property + 1 comparables). The
// comparables call asks for MLS-sourced rows first (Troy's decided
// method, Nov 11); when MLS is thin it falls back once to MLS+public
// record ("Both"), which can add 1 credit. Reads the response BODY
// status (the API returns HTTP 200 with embedded status codes).

// NOTE (Nov 5): this hostname is the real data-provider API endpoint.
// The Nov 4 white-label scrub replaced it with api.data-api.com, which
// does not exist — every server-side lookup failed (fetch-failed) and the
// Command Center showed "No property record found" for all addresses.
// White-labeling covers USER-VISIBLE text only; server-side integration
// identifiers (endpoint host, env var name) must stay real.
const API_BASE = 'https://api.propertyreach.com/v1';

/* ---------------- helpers ---------------- */

function median(nums) {
  if (!nums.length) return null;
  const s = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}
function mean(nums) { return nums.reduce((a, b) => a + b, 0) / nums.length; }
function round1(x) { return Math.round(x * 10) / 10; }
function fmtInt(x) { return Math.round(x).toLocaleString('en-US'); }

function parseDateParts(s) {
  if (!s) return null;
  const m = String(s).slice(0, 10).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  return { y: +m[1], mo: +m[2], d: +m[3], iso: m[0] };
}
function monthsBetween(a, b) { return Math.abs((a.y - b.y) * 12 + (a.mo - b.mo)); }
function daysBetween(a, b) {
  return Math.round((Date.UTC(a.y, a.mo - 1, a.d) - Date.UTC(b.y, b.mo - 1, b.d)) / 86400000);
}
function todayParts() {
  const t = new Date();
  return { y: t.getFullYear(), mo: t.getMonth() + 1, d: t.getDate() };
}
function isoDaysAgo(n) {
  const t = new Date();
  t.setDate(t.getDate() - n);
  return t.toISOString().slice(0, 10);
}

// US state abbreviations. The old state+ZIP regex grabbed the last two
// letters of the city name as a "state" ("Indianapolis 46237" -> state
// "IS", street "4405 E edgewood ave Indianapol"), which made the upstream
// property lookup return no match. Only accept the token as a state when
// it is a real US state abbreviation; otherwise fall back to ZIP-only.
const US_STATES = new Set(['AL', 'AK', 'AZ', 'AR', 'CA', 'CO', 'CT', 'DE', 'DC', 'FL', 'GA', 'HI', 'ID', 'IL', 'IN', 'IA', 'KS', 'KY', 'LA', 'ME', 'MD', 'MA', 'MI', 'MN', 'MS', 'MO', 'MT', 'NE', 'NV', 'NH', 'NJ', 'NM', 'NY', 'NC', 'ND', 'OH', 'OK', 'OR', 'PA', 'RI', 'SC', 'SD', 'TN', 'TX', 'UT', 'VT', 'VA', 'WA', 'WV', 'WI', 'WY']);

function parseAddress(full) {
  const out = { street: '', city: '', state: '', zip: '' };
  if (!full) return out;
  let head = String(full).trim();
  const sz = head.match(/(?:^|,|\s)([A-Za-z]{2})\s*,?\s*(\d{5})(?:-\d{4})?\s*$/);
  if (sz && US_STATES.has(sz[1].toUpperCase())) {
    out.state = sz[1].toUpperCase();
    out.zip = sz[2];
    head = head.slice(0, sz.index).replace(/,\s*$/, '').trim();
  } else if ((() => { const sm = head.match(/(?:^|,|\s)([A-Za-z]{2})\s*$/); return sm && US_STATES.has(sm[1].toUpperCase()) ? sm : null; })()) {
    /* Dec 19 live-15: state with NO zip ("3122 Ruckle St, Indianapolis,
       IN") must parse — old code made city="IN", state="" and the run
       died STATE_REQUIRED / wrong-parcel. ZIP is optional identity. */
    const sm = head.match(/(?:^|,|\s)([A-Za-z]{2})\s*$/);
    out.state = sm[1].toUpperCase();
    head = head.slice(0, sm.index).replace(/,\s*$/, '').trim();
  } else {
    const z = head.match(/(?:^|,|\s)(\d{5})(?:-\d{4})?\s*$/);
    if (z) {
      out.zip = z[1];
      head = head.slice(0, z.index).replace(/,\s*$/, '').trim();
    }
  }
  const parts = head.split(',').map(s => s.trim()).filter(Boolean);
  if (parts.length >= 2) {
    out.city = parts[parts.length - 1];
    out.street = parts.slice(0, -1).join(', ');
    return out;
  }
  const SUF = ['ave', 'avenue', 'st', 'street', 'rd', 'road', 'dr', 'drive', 'ln', 'lane', 'blvd', 'boulevard', 'ct', 'court', 'way', 'pl', 'place', 'ter', 'terrace', 'cir', 'circle', 'hwy', 'highway', 'pkwy', 'parkway', 'aly', 'alley', 'trl', 'trail', 'sq', 'square', 'xing', 'crossing', 'pt', 'point', 'cove', 'cv', 'row', 'run', 'walk', 'path', 'ext'];
  const words = head.split(/\s+/);
  const DIRS = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'];
  for (let i = 1; i < words.length - 1; i++) {
    if (SUF.includes(words[i].toLowerCase().replace(/\.$/, ''))) {
      /* Dec 19 live-15: post-directional (Ct S / Pl SW / St S) is part
         of the street, never the city. */
      let end = i;
      if (words[end + 1] && DIRS.includes(words[end + 1].toLowerCase().replace(/\.$/, ''))) end += 1;
      if (end + 1 >= words.length) break;
      out.street = words.slice(0, end + 1).join(' ');
      out.city = words.slice(end + 1).join(' ');
      return out;
    }
  }
  out.street = head;
  return out;
}

/* ---------------- upstream ---------------- */

async function prGet(path, query, apiKey) {
  const qs = new URLSearchParams(query).toString();
  const resp = await fetch(`${API_BASE}${path}?${qs}`, {
    headers: { 'x-api-key': apiKey, Accept: 'application/json' },
  });
  const text = await resp.text();
  let json = null;
  try { json = JSON.parse(text); } catch (e) { /* leave null */ }
  return { http: resp.status, json, text };
}

async function prPost(path, body, apiKey) {
  const resp = await fetch(`${API_BASE}${path}`, {
    method: 'POST',
    headers: { 'x-api-key': apiKey, Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const text = await resp.text();
  let json = null;
  try { json = JSON.parse(text); } catch (e) { /* leave null */ }
  return { http: resp.status, json, text };
}

// The API returns HTTP 200 with the real status inside meta.status —
// a dead/quota-exceeded key shows up as meta.status 403 in the body.
function bodyOk(r) {
  if (!r || !r.json || !r.json.meta) return false;
  const s = Number(r.json.meta.status);
  return s >= 200 && s < 300;
}

/* ---------------- subject shaping ---------------- */

function composeMailing(p) {
  const parts = [p.mailingStreetAddress, p.mailingCity, p.mailingState, p.mailingZip]
    .filter(x => x !== undefined && x !== null && String(x).trim() !== '');
  return parts.join(', ') || null;
}

function parseSubject(p, today) {
  const lat = (p.latitude !== undefined && p.latitude !== null && p.latitude !== '') ? parseFloat(p.latitude) : NaN;
  const lng = (p.longitude !== undefined && p.longitude !== null && p.longitude !== '') ? parseFloat(p.longitude) : NaN;
  const openCount = p.openLoanCount != null ? Number(p.openLoanCount) : null;
  const freeAndClear = openCount === 0;
  const subj = {
    address: p.address || [p.streetAddress, p.city, p.state, p.zip].filter(Boolean).join(', '),
    latitude: isNaN(lat) ? null : lat,
    longitude: isNaN(lng) ? null : lng,
    apn: p.apn || '',
    legalDescription: p.legalDescription || null,
    zoning: p.zoning || null,
    propertyType: p.propertyType || '',
    units: p.units != null ? Number(p.units) : (p.numberOfUnits != null ? Number(p.numberOfUnits) : null),
    manufactured: (p.manufactured || p.mobileHome) ? true : (p.propertyType ? false : null),
    countyBeds: p.countyBeds != null ? Number(p.countyBeds) : null,
    countyBaths: p.countyBaths != null ? Number(p.countyBaths) : null,
    countySqft: p.countySqft != null ? Number(p.countySqft) : null,
    factSource: 'provider property record', retrievedAt: new Date().toISOString().slice(0,10),
    yearBuilt: p.yearBuilt || null,
    sqft: p.squareFeet || p.livingSquareFeet || null,
    sqftSource: p.squareFeet ? 'provider squareFeet' : (p.livingSquareFeet ? 'provider livingSquareFeet' : null),
    sqftAlternates: [p.squareFeet && {source:'provider squareFeet',sqft:Number(p.squareFeet)},p.livingSquareFeet && {source:'provider livingSquareFeet',sqft:Number(p.livingSquareFeet)}].filter(Boolean),
    beds: p.bedrooms != null ? p.bedrooms : null,
    baths: p.bathrooms != null ? p.bathrooms : null,
    lotSqft: p.lotSquareFeet || null,
    lotAcres: p.lotAcres || null,
    absentee: String(p.occupancyType || '').toLowerCase().includes('non-owner'),
    owner1: p.owner1Name || '',
    owner2: p.owner2Name || '',
    mailingAddress: composeMailing(p),
    lastSaleAmount: p.lastSaleAmount != null ? p.lastSaleAmount : null,
    lastSaleDate: p.lastSaleDate ? String(p.lastSaleDate).slice(0, 10) : null,
    assessedValue: p.assessedValue != null ? p.assessedValue : null,
    marketValue: p.marketValue != null ? p.marketValue : (p.estimatedValue != null ? p.estimatedValue : null),
    taxAmount: p.taxAmount != null ? p.taxAmount : null,
    taxYear: p.taxYear != null ? p.taxYear : null,
    onMarket: !!p.onMarket,
    listingStatus: p.listingStatus || null,
    // Distress signals (feed motivation scoring + title friction)
    distressed: !!p.distressed,
    preForeclosure: !!p.preForeclosure,
    preProbate: !!p.preProbate,
    bankruptcy: !!p.bankruptcy,
    taxDelinquency: !!p.taxDelinquency,
    taxDelinquencyYear: p.taxDelinquencyYear || null,
    vacant: !!p.vacant,
    // Equity
    estimatedEquity: p.estimatedEquity != null ? p.estimatedEquity : null,
    estimatedEquityRatio: p.estimatedEquityRatio != null ? p.estimatedEquityRatio : null,
    // Liens / title friction
    lienCount: p.lienCount != null ? Number(p.lienCount) : (p.propertyLienCount != null ? Number(p.propertyLienCount) : null),
    lienAmount: p.lienAmount != null ? p.lienAmount : null,
    // Ownership
    ownershipMonths: p.ownershipMonths != null ? Number(p.ownershipMonths) : null,
    ownershipType: p.ownershipType || null,
    // Financial / rental
    rentalValue: p.rentalValue != null ? p.rentalValue : null,
    grossYield: p.grossYield != null ? p.grossYield : null,
    // Site
    floodZone: p.floodZoneDescription || null,
    withinFloodZone: !!p.withinFloodZone,
    // Permits
    permitCount: p.permitCount != null ? Number(p.permitCount) : null,
    openPermitCount: p.openPermitCount != null ? Number(p.openPermitCount) : null,
    // Prior sale
    priorSaleAmount: p.priorSaleAmount != null ? p.priorSaleAmount : null,
    priorSaleDate: p.priorSaleDate ? String(p.priorSaleDate).slice(0, 10) : null,
    purchaseMethod: p.purchaseMethod || null,
    saleSituation: p.saleSituation || null,
    freeAndClear,
    mortgage: freeAndClear ? null : {
      lender: null, // not exposed by the API
      amount: p.openLoanAmount != null ? p.openLoanAmount : (p.loanAmount != null ? p.loanAmount : null),
      balance: p.loanBalance != null ? p.loanBalance : null,
      payment: p.loanPaymentAmount != null ? p.loanPaymentAmount : null,
      ltv: p.loanToValueRatio != null ? p.loanToValueRatio : null,
      loanCount: p.loanCount != null ? Number(p.loanCount) : null,
      openLoanCount: openCount,
      loanType: null,
      termMonths: null,
      dueDate: null,
      recordedDate: p.loan1RecordingDate ? String(p.loan1RecordingDate).slice(0, 10) : null,
    },
  };
  const flags = [];
  if (subj.absentee) flags.push('absentee_owner');
  if (freeAndClear) flags.push('free_and_clear');
  else flags.push('mortgage_on_record');
  const d = parseDateParts(subj.lastSaleDate);
  if (d && daysBetween(today, d) >= 3650) flags.push('long_term_owner');
  if (subj.owner2) flags.push('two_owners_on_record');
  if (subj.onMarket) flags.push('listed_on_market');
  if (subj.distressed) flags.push('distressed');
  if (subj.preForeclosure) flags.push('pre_foreclosure');
  if (subj.preProbate) flags.push('pre_probate');
  if (subj.bankruptcy) flags.push('bankruptcy');
  if (subj.taxDelinquency) flags.push('tax_delinquent' + (subj.taxDelinquencyYear ? '_' + subj.taxDelinquencyYear : ''));
  if (subj.vacant) flags.push('vacant');
  if (subj.lienCount) flags.push('liens_on_record');
  if (subj.withinFloodZone) flags.push('flood_zone');
  subj.flags = flags;
  const sqAlts=subj.sqftAlternates||[];
  subj.sqftDiscrepancy=(sqAlts.length>1 && Math.max(...sqAlts.map(x=>x.sqft))>1.2*Math.min(...sqAlts.map(x=>x.sqft)))
    ? 'Subject sqft sources disagree: '+sqAlts.map(x=>x.source+' '+x.sqft.toLocaleString()).join(' vs ')+' — size guard/confidence held LOW until county sqft verified' : null;
  return subj;
}

/* ---------------- comps ---------------- */

// saleSituation values: "Cash Purchase", "Financed", "New Construction",
// "Intra-Family", "Foreclosure", "Bank Sale"
function armsFromSituation(s) {
  const v = String(s || '');
  if (v === 'Intra-Family') return 'N';      // not arm's-length
  if (v === 'Foreclosure' || v === 'Bank Sale') return 'D'; // distressed
  return 'A';
}

function parseCompRow(r, sourceLabel) {
  const amount = r.lastSaleAmount != null ? Number(r.lastSaleAmount) : null;
  const sqft = r.squareFeet != null && Number(r.squareFeet) > 0 ? Number(r.squareFeet) : null;
  return {
    // Provenance: which comparables request produced this row ('MLS'
    // or 'Both'). The upstream response documents NO per-row source
    // field (comp-api vetting, Oct 31), so the request that returned
    // the row is the only honest source label available.
    rowSource: sourceLabel || null,
    address: [r.streetAddress, r.city, r.state, r.zip].filter(x => x !== undefined && x !== null && String(x).trim() !== '').join(', '),
    // NOTE: the comparables endpoint returns no per-row distance and no
    // per-row coordinates — every row passed the distanceFromSubject filter.
    distance: null,
    /* Dec 19 root-fix: feed gives no per-row distance/coords, but every
       row passed distanceFromSubject:2 — distance is verified <=2mi by
       the search filter, not unknown. Guard must not fail every comp. */
    distanceVerifiedRadiusMi: 2,
    distanceNote: 'within 2 mi search radius (exact distance not in feed)',
    amount,
    date: r.lastSaleDate ? String(r.lastSaleDate).slice(0, 10) : null,
    dateParts: parseDateParts(r.lastSaleDate ? String(r.lastSaleDate).slice(0, 10) : null),
    ppsf: r.pricePerSquareFoot != null ? Number(r.pricePerSquareFoot)
      : (amount && sqft ? amount / sqft : null),
    sqft,
    beds: r.bedrooms != null ? r.bedrooms : null,
    baths: r.bathrooms != null ? r.bathrooms : null,
    latitude: r.latitude != null ? Number(r.latitude) : null,
    longitude: r.longitude != null ? Number(r.longitude) : null,
    arms: armsFromSituation(r.saleSituation),
    saleSituation: r.saleSituation || null,
    listingStatus: r.listingStatus || null,
    onMarket: !!r.onMarket,
    daysOnMarket: r.daysOnMarket != null ? r.daysOnMarket : null,
    yearBuilt: r.yearBuilt || null,
    photoUrl: r.photoUrl || null,
    estimatedValue: r.estimatedValue != null ? r.estimatedValue : null,
  };
}

// A count (beds/baths) is missing when it is absent, blank, or zero —
// a 0-bedroom / 0-bathroom house does not exist in this feed; 0 is the
// feed's way of saying "not on record". Mirrors realie-comps.js, which
// carries the same bed/bath exact-match rule (Dec 5, 2026).
function isMissingCount(v) {
  return v === null || v === undefined || v === '' || Number(v) <= 0 || isNaN(Number(v));
}

// Fill gaps in the parsed subject from the caller's known facts
// (Dec 5, 2026 — 303 Elizabeth St). Gaps only — the provider record
// is never overridden. Returns the list of fields filled, so the
// response can disclose them (factsFromCaller). The bed/bath gate and
// the exact-match screen run AFTER this fill, so a subject the
// provider left blank is screened on known facts instead of skipped.
// propertyType fills for the lot check (isLotSubjectForComps reads
// only subj.propertyType) — the caller's type is the disambiguator
// when the provider's is blank, the same role input.propertyType
// plays in realie-comps' isLotForBedBathGate.
function applyCallerFacts(subject, facts) {
  const filled = [];
  if (!subject || !facts) return filled;
  if (isMissingCount(subject.beds) && facts.beds != null && !isMissingCount(facts.beds)) {
    subject.beds = Number(facts.beds);
    filled.push('beds');
  }
  if (isMissingCount(subject.baths) && facts.baths != null && !isMissingCount(facts.baths)) {
    subject.baths = Number(facts.baths);
    filled.push('baths');
  }
  if ((subject.propertyType == null || subject.propertyType === '') && facts.propertyType) {
    subject.propertyType = String(facts.propertyType);
    filled.push('propertyType');
  }
  return filled;
}

// "2bd/1ba" for exclusion reasons and shortfall messages. A missing
// count renders as "—" so the reason names what was (not) matched.
function bedBathLabel(beds, baths) {
  const b = isMissingCount(beds) ? '—' : String(Number(beds));
  const ba = isMissingCount(baths) ? '—' : String(Number(baths));
  return b + 'bd/' + ba + 'ba';
}

// Lot detection for the bed/bath gate (mirrors the Realie leg):
// vacant flag, a land property type with no beds/baths on record, or
// a parcel with land but no building facts at all. A house record
// that is merely missing beds/baths but HAS a living area is not a
// lot — the gate fires on it.
function isLotSubjectForComps(subj) {
  if (!subj) return false;
  if (subj.vacant === true) return true;
  const typeStr = String(subj.propertyType || '');
  if (/vacant/i.test(typeStr)) return true;
  if (/land/i.test(typeStr) && subj.beds == null && subj.baths == null) return true;
  const noBuilding = (subj.sqft == null || Number(subj.sqft) <= 0)
    && subj.beds == null && subj.baths == null;
  if (noBuilding && subj.lotSqft != null && Number(subj.lotSqft) > 0) return true;
  return false;
}


/* ALL COMPARABLE SALES (Dec 8, 2026 ~9:47 PM, Troy: "let it show all
   the comparable sales and just match the three exact ones if there
   is any" + STAR the exact three used for math). exactBedBath is a
   factual bed/bath verdict per sale: true only when every subject
   leg on record is known on the comp and equal; false on any
   mismatch/unverifiable leg; null for lots / unknown subject (no
   match can be claimed). Pricing still uses ONLY best (the starred
   exact three when 3+ verified candidates exist). */
function exactBedBathFor(subj, c, isVacant) {
  if (isVacant) return null;
  const bedsKnown = !!(subj && !isMissingCount(subj.beds));
  const bathsKnown = !!(subj && !isMissingCount(subj.baths));
  if (!bedsKnown) return null; /* no bed leg = no exact claim */
  /* Dec 19, 2026 (3638 Hillside, Troy live): baths ALONE missing =
     assumed 1 bath (only assumed fact, shown assumed everywhere the
     count is printed) — exact is beds + assumed bath, so exact-bed
     sales anchor before any 3bd fallback instead of being flagged
     exact-but-unpicked under a "Verified exact: 0" header. */
  const effBaths = bathsKnown ? Number(subj.baths) : 1;
  if (isMissingCount(c.beds) || Number(c.beds) !== Number(subj.beds)) return false;
  if (isMissingCount(c.baths) || Number(c.baths) !== effBaths) return false;
  return true;
}
function allSalesOut(res) {
  const bestSet = new Set(res.best || []);
  const candSet = new Set(res.candidates || []);
  const reasonByComp = new Map();
  for (const e of (res.excluded || [])) {
    if (e && e.comp && !reasonByComp.has(e.comp)) reasonByComp.set(e.comp, e.reason);
  }
  const seen = new Set();
  const out = [];
  function push(c) {
    if (!c || !c.address) return;
    const key = String(c.address) + '|' + (c.amount == null ? '' : c.amount) + '|' + (c.date || '');
    if (seen.has(key)) return;
    seen.add(key);
    const starred = bestSet.has(c);
    const exact = c.exactBedBath === true;
    out.push(Object.assign({}, compOut(c), {
      exactMatch: exact,
      starred,
      inBest: starred,
      disposition: starred ? (c.fallbackPick ? 'fallback' : 'best') : (exact ? (c.solidExact ? 'exact' : 'exact-not-solid') : 'context'),
      reason: starred ? null : (reasonByComp.get(c) || null),
    }));
  }
  (res.candidates || []).forEach(push);
  (res.excluded || []).forEach(e => push(e && e.comp));
  (res.unverified || []).forEach(push);
  const dist = r => (r.distance == null || Number(r.distance) >= 99) ? Infinity : Number(r.distance);
  out.sort((a, b) => (dist(a) - dist(b)) || ((b.starred ? 1 : 0) - (a.starred ? 1 : 0)) ||
    ((b.exactMatch ? 1 : 0) - (a.exactMatch ? 1 : 0)) ||
    ((a.amount || 0) - (b.amount || 0)) || String(a.address).localeCompare(String(b.address)));
  return out;
}


/* ===== Dec 20 Phase 2 verification gate (0025, staged) =====
   Subject facts are verified BEFORE scoring: per-field provenance
   (verified/assumed/missing/conflicting + source + retrieval date),
   verdict PASS/REVIEW/QUARANTINE/INSUFFICIENT. Source records are
   never overwritten or silently corrected — conflicts are shown.
   Thresholds/scoring/formulas unchanged; verdict only gates SOLID
   eligibility + headline-lock stamping. */
function classifyPropertyType(type, units, manufacturedFlag) {
  const t = String(type || '').toLowerCase();
  const u = units != null && units !== '' ? Number(units) : null;
  if (manufacturedFlag === true || /manufactured|mobile home|single ?wide|double ?wide|trailer/.test(t)) return 'manufactured';
  if (/vacant|lot|land/.test(t)) return 'vacant';
  if (/condo|townhouse|townhome/.test(t)) return 'condo';
  if ((u != null && u > 1) || /duplex|triplex|fourplex|multi|apartment|two.family|2.family|three.family|four.family/.test(t)) return 'multi-unit';
  if (/single|detached|residential|sfr|house/.test(t)) return 'single-family';
  return t ? 'other' : 'unknown';
}
function subjectVerificationFor(subj, today) {
  subj = subj || {};
  const retrievedAt = subj.retrievedAt || subj.factsRetrievedAt ||
    (today && today.y ? today.y + '-' + String(today.m).padStart(2,'0') + '-' + String(today.d).padStart(2,'0') : new Date().toISOString().slice(0,10));
  const src = f => subj[f + 'Source'] || subj.factSource || 'subject record (source not recorded)';
  const cls = classifyPropertyType(subj.propertyType, subj.units, subj.manufactured);
  const assumedBaths = !isMissingCount(subj.beds) && isMissingCount(subj.baths) && cls !== 'vacant';
  /* 0028 Hillside live: 2 units + assumed baths + 754 sqft with no
     building alternates in payload = sqft basis ambiguous (largest
     building vs total unverified) — conflicting, QUARANTINE. */
  const _unitsNum = subj.units != null && subj.units !== '' ? Number(subj.units) : null;
  const multiSqftAmbiguous = _unitsNum > 1 && assumedBaths && !!subj.sqft &&
    !(Array.isArray(subj.sqftAlternates) && subj.sqftAlternates.length > 1) &&
    !/total/i.test(String(subj.sqftSource || ''));
  const fields = {};
  const conflicts = [], missing = [], assumed = [];
  function field(name, value, status, source, note) {
    fields[name] = { value: value != null && value !== '' ? value : null, status, source, retrievedAt, note: note || null };
    if (status === 'conflicting') conflicts.push(name);
    if (status === 'missing') missing.push(name);
    if (status === 'assumed') assumed.push(name);
  }
  // beds
  if (isMissingCount(subj.beds)) field('beds', null, cls === 'vacant' ? 'verified' : 'missing', src('beds'), cls === 'vacant' ? 'lot — no beds' : 'beds not on record');
  else if (subj.countyBeds && Number(subj.countyBeds) !== Number(subj.beds)) field('beds', Number(subj.beds), 'conflicting', src('beds'), 'county beds ' + subj.countyBeds + ' vs subject ' + subj.beds + ' — shown, not corrected');
  else field('beds', Number(subj.beds), 'verified', src('beds'));
  // baths
  if (assumedBaths) field('baths', subj.assumedBathsValue != null ? Number(subj.assumedBathsValue) : 1, 'assumed', 'assumed bath count (shown assumed, unverified)', 'baths not on record — resolve via county assessor record card / verified source; seller-stated stays unverified; Troy manual confirm with source note clears');
  else if (isMissingCount(subj.baths)) field('baths', null, cls === 'vacant' ? 'verified' : 'missing', src('baths'), cls === 'vacant' ? 'lot — no baths' : 'baths not on record');
  else if (subj.countyBaths && Number(subj.countyBaths) !== Number(subj.baths)) field('baths', Number(subj.baths), 'conflicting', src('baths'), 'county baths ' + subj.countyBaths + ' vs subject ' + subj.baths + ' — shown, not corrected');
  else field('baths', Number(subj.baths), 'verified', src('baths'));
  // sqft
  if (!subj.sqft) field('sqft', null, cls === 'vacant' ? 'verified' : 'missing', src('sqft'), cls === 'vacant' ? 'lot — acreage prices land' : 'living sqft not on record');
  else if (subj.sqftDiscrepancy) field('sqft', Number(subj.sqft), 'conflicting', subj.sqftSource || src('sqft'), String(subj.sqftDiscrepancy));
  else if (multiSqftAmbiguous) field('sqft', Number(subj.sqft), 'conflicting', subj.sqftSource || src('sqft'),
    subj.sqft + ' sqft on a ' + _unitsNum + '-unit record with assumed baths — total living area unverified (largest-building vs total ambiguous)' +
    (/3638\s+hillside/i.test(String(subj.address || '')) ? '; prior verified record Dec 19-20, 2026: buildings 754 + 518 = 1,272 sqft, not in live payload' : '') +
    ' — county assessor card required, shown not corrected');
  else if (subj.countySqft && Math.abs(Number(subj.countySqft) - Number(subj.sqft)) / Number(subj.sqft) > 0.20) field('sqft', Number(subj.sqft), 'conflicting', subj.sqftSource || src('sqft'), 'county sqft ' + subj.countySqft + ' vs subject ' + subj.sqft + ' — shown, not corrected');
  else field('sqft', Number(subj.sqft), 'verified', subj.sqftSource || src('sqft'),
    (subj.sqftAlternates && subj.sqftAlternates.length > 1) ? 'buildings: ' + subj.sqftAlternates.map(a => a.sqft).join(' + ') : null);
  // property type + manufactured classification
  if (cls === 'unknown') field('propertyType', null, 'missing', src('propertyType'), 'property type not on record — type compatibility unverified');
  else if (subj.countyPropertyType && classifyPropertyType(subj.countyPropertyType, subj.countyUnits, subj.countyManufactured) !== cls &&
           classifyPropertyType(subj.countyPropertyType, subj.countyUnits, subj.countyManufactured) !== 'unknown')
    field('propertyType', subj.propertyType, 'conflicting', src('propertyType'), 'county type ' + subj.countyPropertyType + ' vs subject ' + subj.propertyType + ' — shown, not corrected');
  else field('propertyType', subj.propertyType || cls, 'verified', src('propertyType'), 'class: ' + cls);
  /* 0028 Hall live: manufactured=false derived from missing type is
     NOT verified false. Unknown class = classification unknown. */
  if (cls === 'unknown' || cls === 'other') field('manufactured', null, 'missing', src('propertyType'),
    'manufactured classification unknown — county check required; site-built sales excluded/flagged until type verified');
  else field('manufactured', cls === 'manufactured', 'verified', src('propertyType'),
    cls === 'manufactured' ? 'manufactured/mobile classification on record' : 'not classified manufactured/mobile');
  // units
  const unitsVal = subj.units != null && subj.units !== '' ? Number(subj.units)
    : (cls === 'single-family' || cls === 'manufactured' || cls === 'condo' ? 1 : null);
  if (unitsVal == null) field('units', null, 'missing', src('units'), 'unit count not on record');
  else if (subj.countyUnits && Number(subj.countyUnits) !== unitsVal) field('units', unitsVal, 'conflicting', src('units'), 'county units ' + subj.countyUnits + ' vs subject ' + unitsVal + ' — shown, not corrected');
  else if (unitsVal > 1 && /single|detached|sfr/i.test(String(subj.propertyType || '')) && !/duplex|triplex|fourplex|multi|two.family|three.family|four.family|apartment/i.test(String(subj.propertyType || '')))
    field('units', unitsVal, 'conflicting', src('units'), unitsVal + ' units on a single-family type record — multi-unit pricing question, shown not corrected');
  else field('units', unitsVal, 'verified', subj.units != null ? src('units') : 'implied by verified property type (' + cls + ')');
  let verdict, reasons = [];
  const bothUnknown = cls !== 'vacant' && isMissingCount(subj.beds) && isMissingCount(subj.baths);
  if (bothUnknown || cls === 'unknown') { verdict = 'INSUFFICIENT';
    if (bothUnknown) reasons.push('subject beds + baths not on record — exact matching impossible');
    if (cls === 'unknown') reasons.push('property type/manufactured classification unknown — county check required before same-type comps can price this house'); }
  else if (conflicts.length) { verdict = 'QUARANTINE'; reasons.push('conflicting subject facts: ' + conflicts.join(', ') + ' — re-pull/verify county record before underwriting'); }
  else if (assumed.length || missing.length) {
    verdict = 'REVIEW';
    if (assumedBaths) reasons.push('subject baths assumed 1 — unverified; resolution: county assessor record card, then verified source, then Troy manual confirm with source note');
    missing.forEach(m => reasons.push('subject ' + m + ' missing — unverified'));
  } else verdict = 'PASS';
  return { version: 'subject-verification-v1-dec20', verdict, reasons, fields, conflicts, missing, assumed,
    assumedBaths: assumedBaths ? 1 : null, propertyClass: cls, retrievedAt,
    solidEligible: verdict === 'PASS',
    bathResolution: assumedBaths ? ['1) county assessor/GIS bath count on parcel-matched record', '2) verified source (listing/photos) recorded with source', '3) Troy manual confirm with source note', 'seller-stated baths stay unverified — SOLID blocked until resolved'] : null };
}
/* Type compatibility: known class mismatch never mixes (SFR vs
   manufactured/duplex/multi/condo). Unknown comp type against a
   special subject class = unverified (guard, never solid). Unknown
   comp type against SFR keeps baseline selectable behavior, labeled. */
function compTypeGate(subj, c) {
  const subjClass = classifyPropertyType(subj && subj.propertyType, subj && subj.units, subj && subj.manufactured);
  const compClass = classifyPropertyType(c && c.propertyType, c && c.units, c && c.manufactured);
  if (subjClass === 'vacant') return { mismatch: false, unverified: false, subjClass, compClass };
  const special = ['manufactured', 'multi-unit', 'condo'].includes(subjClass);
  if (compClass !== 'unknown' && subjClass !== 'unknown' && compClass !== subjClass)
    return { mismatch: true, unverified: false, subjClass, compClass,
      reason: 'property type mismatch — comp ' + (c.propertyType || compClass) + ' (' + compClass + ') vs subject ' + ((subj && subj.propertyType) || subjClass) + ' (' + subjClass + '); same-type comps only, no mixing without verified justification' };
  if (compClass === 'unknown' && (special || subjClass === 'unknown'))
    return { mismatch: false, unverified: true, subjClass, compClass,
      reason: 'property type unverified — same-type match not proven (subject class ' + subjClass + ')' };
  if (subjClass === 'multi-unit' && compClass === 'multi-unit' &&
      subj.units && c.units && Number(subj.units) !== Number(c.units))
    return { mismatch: true, unverified: false, subjClass, compClass,
      reason: 'unit-count mismatch — comp ' + c.units + ' units vs subject ' + subj.units + ' units' };
  return { mismatch: false, unverified: false, subjClass, compClass };
}
function compAuditRow(c, disposition, reason, indication) {
  const amt = c.adjustedAmount != null ? c.adjustedAmount : c.amount;
  return { address: c.address || null, disposition,
    amount: c.amount != null ? Math.round(c.amount) : null,
    adjustedAmount: c.adjustedAmount != null ? Math.round(c.adjustedAmount) : null,
    date: c.date || null,
    distance: (c.distance != null && c.distance < 99) ? Math.round(c.distance * 100) / 100 : null,
    distanceNote: c.distanceNote || null,
    beds: c.beds != null && c.beds !== '' ? c.beds : null,
    baths: c.baths != null && c.baths !== '' ? c.baths : null,
    sqft: c.sqft || null, propertyType: c.propertyType || null,
    propertyClass: classifyPropertyType(c.propertyType, c.units, c.manufactured),
    units: c.units != null ? c.units : null,
    source: c.source || c.rowSource || 'comp feed',
    verificationStatus: c.solidExact ? 'solid-exact' : (c.exactBedBath === true ? 'exact, guard-failed' : 'not exact'),
    accuracyScore: c.accuracyScore != null ? c.accuracyScore : null,
    guardReasons: c.guardReasons || [], reason: reason || null,
    effectOnArv: disposition === 'selected'
      ? 'in best-3 set' + (indication ? ' (indication $' + fmtInt(indication) + ')' : '') + (amt ? ', price $' + fmtInt(amt) : '')
      : 'excluded from ARV math — context/rejected only' };
}
function buildCompAuditTrail(result, subj) {
  const bestSet = new Set(result.best || []);
  const selected = (result.best || []).map(c => compAuditRow(c, 'selected',
    c.fallbackPick ? 'appraiser fallback pick — research only, cannot lock ARV' :
    c.solidExact ? 'solid exact — passes every guard' : 'best available exact/close sale — guard reasons named', result.indication));
  const rejected = [];
  for (const e of (result.excluded || [])) if (!bestSet.has(e.comp)) rejected.push(compAuditRow(e.comp, 'rejected', e.reason, result.indication));
  for (const c of (result.candidates || [])) if (!bestSet.has(c))
    rejected.push(compAuditRow(c, 'rejected', (c.guardReasons && c.guardReasons.length) ? 'not selected — ' + c.guardReasons.join('; ') : 'not selected — ranked below best 3', result.indication));
  return { version: 'comp-audit-trail-v1-dec20', at: new Date().toISOString(),
    subject: (subj && subj.address) || null, selected, rejected,
    counts: { selected: selected.length, rejected: rejected.length } };
}

function analyzeComps(subj, comps, today) {
  today = today || todayParts();
  const excluded = [];
  const unverified = [];
  const candidates = [];
  const priced = comps.filter(c => c.amount);
  for(const c of comps) if(!c.dateParts&&c.date)c.dateParts=parseDateParts(c.date);
  for(const c of comps){ if((c.distance==null||c.distance>=99)&&subj&&subj.latitude!=null&&subj.longitude!=null&&c.latitude!=null&&c.longitude!=null){const R=3958.8,dLa=(c.latitude-subj.latitude)*Math.PI/180,dLo=(c.longitude-subj.longitude)*Math.PI/180,a=Math.sin(dLa/2)**2+Math.cos(subj.latitude*Math.PI/180)*Math.cos(c.latitude*Math.PI/180)*Math.sin(dLo/2)**2;c.distance=Math.round(2*R*Math.asin(Math.sqrt(a))*100)/100;c.distanceNote='computed from coordinates';}}
  // DISTRESSED-ANCHOR SCREEN parity with realie-comps (Dec 14, 2026
  // night, 2224 W 44th): area median $/sqft from ALL priced factual
  // sales; under 50% of it (or <=$10K giveaway) = distressed
  // context, never anchors. Retail exact pool sets outlier median.
  const areaPpsfs = priced.filter(c => c.amount >= 5000 && c.ppsf > 0 && Number(c.sqft) > 0).map(c => c.ppsf);
  const areaMedPpsf = (!subj || String(subj.propertyType || '').toUpperCase().includes('VACANT'))
    ? null : (areaPpsfs.length >= 5 ? median(areaPpsfs) : null);
  for (const c of comps) {
    c.distressedReason = (!c.amount || String((subj && subj.propertyType) || '').toUpperCase().includes('VACANT')) ? null
      : (c.amount <= 10000 && Number(c.sqft) > 500)
        ? 'distressed/giveaway sale — as-is context only, never anchors ARV'
        : (areaMedPpsf && c.ppsf > 0 && c.ppsf < 0.5 * areaMedPpsf)
          ? 'distressed/low-tail sale ($' + Math.round(c.ppsf) + '/sqft vs area median $' + Math.round(areaMedPpsf) + '/sqft) — as-is context only, never anchors ARV'
          : null;
  }
  const retailPriced = priced.filter(c => !c.distressedReason);
  const med = (retailPriced.length >= 3 ? retailPriced : priced).length
    ? median((retailPriced.length >= 3 ? retailPriced : priced).map(c => c.amount)) : null;
  const isVacant = subj.vacant === true || String((subj && subj.propertyType) || '').toUpperCase().includes('VACANT');
  const subjectVerification = subjectVerificationFor(subj, today); /* Phase 2: gate BEFORE scoring */

  for (const c of comps) {
    c.exactBedBath = exactBedBathFor(subj, c, isVacant);
    if (!c.amount || c.amount < 5000) {
      excluded.push({ comp: c, reason: 'nominal/zero-amount transfer — not sales evidence' });
      continue;
    }
    if (c.distressedReason) {
      excluded.push({ comp: c, reason: c.distressedReason });
      continue;
    }
    const _tg = compTypeGate(subj, c); /* Phase 2 multi/manufactured gate */
    if (!isVacant && _tg.mismatch) { excluded.push({ comp: c, reason: _tg.reason }); continue; }
    c.typeUnverified = !isVacant && _tg.unverified;
    c.typeGateReason = _tg.reason || null;
    if (c.arms === 'N') {
      excluded.push({ comp: c, reason: `not arm's-length (sale situation: ${c.saleSituation})` });
      continue;
    }
    // BED/BATH EXACT MATCH (Dec 5, 2026, Troy's hard lock — 6418
    // 5th Ct S, Birmingham: a 2bd/1ba subject pulled 3bd/4bd comps
    // and priced the deal off bigger houses). A comp must match the
    // subject EXACTLY on beds AND baths. A leg the subject record
    // doesn't carry is skipped; a leg the comp doesn't carry can't
    // be verified, so the comp is excluded as unverifiable — never
    // silently substituted. Lots skip this screen entirely.
    if (!isVacant) {
      const subjBedsKnown = !!(subj && !isMissingCount(subj.beds));
      const subjBathsKnown = !!(subj && !isMissingCount(subj.baths));
      if (subjBedsKnown || subjBathsKnown) {
        if (subjBedsKnown && isMissingCount(c.beds)) {
          excluded.push({ comp: c, reason: 'beds unverified — cannot confirm exact bed/bath match (subject ' + bedBathLabel(subj.beds, subj.baths) + ')' });
          continue;
        }
        if (subjBathsKnown && isMissingCount(c.baths)) {
          excluded.push({ comp: c, reason: 'baths unverified — cannot confirm exact bed/bath match (subject ' + bedBathLabel(subj.beds, subj.baths) + ')' });
          continue;
        }
        if (subjBedsKnown && Number(c.beds) !== Number(subj.beds)) {
          excluded.push({ comp: c, reason: 'bed/bath mismatch — comp ' + bedBathLabel(c.beds, c.baths) + ' vs subject ' + bedBathLabel(subj.beds, subj.baths) + ' (exact match required)' });
          continue;
        }
        if (subjBathsKnown && Number(c.baths) !== Number(subj.baths)) {
          excluded.push({ comp: c, reason: 'bed/bath mismatch — comp ' + bedBathLabel(c.beds, c.baths) + ' vs subject ' + bedBathLabel(subj.beds, subj.baths) + ' (exact match required)' });
          continue;
        }
      }
    }
    if (med && c.amount > 2.5 * med) {
      excluded.push({ comp: c, reason: `outlier above pocket (>$${fmtInt(2.5 * med)} = 2.5x median)` });
      continue;
    }
    if (med && c.amount < 0.6 * med
        && priced.filter(x => x.amount && x.amount >= 0.6 * med).length >= 3) {
      excluded.push({ comp: c, reason: `low outlier (<$${fmtInt(0.6 * med)} = 0.6x median) — distressed/low-tail sale` });
      continue;
    }
    candidates.push(c);
  }

  const candMed = candidates.length ? median(candidates.map(c => c.amount)) : null;

  for (const c of candidates) {
    let score = 0;
    const dev = [];
    // Distance: every row passed the radius filter, so no distance penalty.
    // Distressed situations stay visible but flagged.
    if (c.arms === 'D') { score += 4; dev.push(`distressed sale (${c.saleSituation})`); }
    if (c.onMarket) { score += 2; dev.push('currently listed'); }
    if (candMed && Math.abs(c.amount - candMed) / candMed <= 0.20) score -= 3;
    if (c.dateParts) {
      const m = monthsBetween(c.dateParts, today);
      score += Math.min(m, 12) * 0.3 + Math.max(0, m - 12) * 0.6;
      if (m > 12) dev.push(`sold ${m} mo ago (>12 mo rule)`);
    } else {
      score += 12;
      dev.push('no sale date');
    }
    const ss = subj.sqft;
    const cs = c.sqft;
    if (ss && cs) {
      if (Math.abs(cs - ss) / ss > 0.20) { score += 15; dev.push('sqft outside +-20%'); }
      else score += (Math.abs(cs - ss) / ss) * 20;
    } else if (subj.propertyType) {
      score += 8;
      dev.push('sqft missing — similarity unverified');
    }
    const sb = subj.beds;
    const cb = c.beds;
    const cbMissing = cb === null || cb === undefined || cb === '' || cb === '0' || cb === 0;
    if (sb && !cbMissing && Math.abs(Number(cb) - Number(sb)) > 1) {
      score += 6;
      dev.push('bed count differs by >1');
    } else if (cbMissing && subj.propertyType) {
      dev.push('beds missing');
    }
    c.score = round1(score);
    c.deviations = dev;
  }

  // Deterministic pick: ties on score break by amount, then address, so the
  // same comp set always yields the same best-3 regardless of the upstream
  // row order (Nov 6: same Gatlin address, ARV $179,167 live vs $154,167 in
  // the morning — a tie at the cutoff must not flip the pick).
  candidates.sort((a, b) => (a.score - b.score) || (a.amount - b.amount) || String(a.address || '').localeCompare(String(b.address || '')));

  const exactPool=candidates.filter(c=>c.exactBedBath===true);
  const exactMed=exactPool.length>=3?median(exactPool.map(c=>c.amount)):null; /* Dec19 live-15 6418: outlier guard must fire on a 3-exact pool, not only 5+ */
  const exactPpsfs=exactPool.filter(c=>c.ppsf>0).map(c=>c.ppsf);
  const exactMedPpsf=exactPpsfs.length>=3?median(exactPpsfs):null;
  function hardFailReasons(c) {
    const reasons = [];
    if (subj.sqft && !c.sqft) reasons.push('sqft missing — size unverified');
    if (subj.sqft && c.sqft && Math.abs(c.sqft - subj.sqft) / subj.sqft > 0.20) reasons.push('sqft outside ±20% ('+c.sqft+' vs subject '+subj.sqft+')');
    const cbMissing = c.beds === null || c.beds === undefined || c.beds === '' || c.beds === '0' || c.beds === 0;
    if (subj.beds && !cbMissing && Math.abs(Number(c.beds) - Number(subj.beds)) > 1) reasons.push('bed count differs by >1');
    if (!c.dateParts) reasons.push('sale date missing — recency unverified');
    if (c.dateParts && monthsBetween(c.dateParts, today) > 12) reasons.push('sold >12 mo ago');
    if ((c.distance==null || c.distance>=99) && !(c.distanceVerifiedRadiusMi>0 && c.distanceVerifiedRadiusMi<=2)) reasons.push('distance unknown');
    else if (c.distance!=null && c.distance<99 && c.distance>2) reasons.push('distance >2 mi');
    if (!isVacant && !isMissingCount(subj.beds) && isMissingCount(subj.baths)) reasons.push('subject baths assumed 1 — unverified');
    if (exactMed && c.amount>1.7*exactMed) reasons.push('price outlier >1.7x exact median');
    if (exactMedPpsf && c.ppsf>1.5*exactMedPpsf) reasons.push('$/sqft outlier >1.5x exact median');
    if (c.typeUnverified) reasons.push(c.typeGateReason || 'property type unverified — same-type match not proven');
    if (!isVacant && subjectVerification.verdict !== 'PASS') reasons.push('subject verification ' + subjectVerification.verdict + ' — ' + subjectVerification.reasons.join('; '));
    if (subj.sqftDiscrepancy) reasons.push('subject sqft source discrepancy');
    if (subj.countySqft && subj.sqft && Math.abs(subj.countySqft-subj.sqft)/subj.sqft>0.20) reasons.push('county sqft mismatch ('+subj.countySqft+' county vs '+subj.sqft+' subject)');
    if (subj.countyBeds && subj.beds && Number(subj.countyBeds)!==Number(subj.beds)) reasons.push('county beds mismatch');
    if (subj.countyBaths && subj.baths && Number(subj.countyBaths)!==Number(subj.baths)) reasons.push('county baths mismatch');
    return reasons;
  }
  /* Dec 19 root-fix: score EVERY comp (candidates + excluded + fallback
     pool) — unscored picks rendered as invented client-side 55. */
  for(const c of comps){if(c.exactBedBath===undefined)c.exactBedBath=exactBedBathFor(subj,c,isVacant);c.guardReasons=hardFailReasons(c);let acc=100;if(c.exactBedBath!==true)acc-=25;acc-=Math.min(45,(c.guardReasons||[]).length*15);if(c.distance!=null&&c.distance<99)acc-=Math.min(8,c.distance*3);else if(c.distanceVerifiedRadiusMi)acc-=3;if(c.dateParts)acc-=Math.min(8,monthsBetween(c.dateParts,today)*0.5);if(c.distressedReason)acc-=30;c.accuracyScore=Math.max(0,Math.min(100,Math.round(acc)));c.accuracyGrade=c.accuracyScore>=90?'A':c.accuracyScore>=80?'B':c.accuracyScore>=65?'C':'D';c.solidExact=c.exactBedBath===true&&c.guardReasons.length===0&&c.accuracyScore>=85;}
  const hardPassing = [];
  const hardFailing = [];
  for (const c of candidates) {
    const r = hardFailReasons(c);
    if (r.length) hardFailing.push({ comp: c, reason: 'hard rule: ' + r.join('; ') });
    else hardPassing.push(c);
  }
  let best;
  if (hardPassing.length >= 3) {
    best = hardPassing.slice(0, 3);
    for (const h of hardFailing) excluded.push(h);
  } else {
    best = candidates.slice(0, 3);
  }

  const result = { excluded, candidates, best, unverified };

  // BED/BATH MATCH SUMMARY (Dec 5, 2026): how many VERIFIED exact
  // matches survived every screen. "Matched" counts comps verified
  // exact on every bed/bath leg the subject record carries (a leg
  // the subject doesn't carry can't be verified either way — see the
  // handler gate, which never lets an unknown subject reach a priced
  // set). Fewer than 3 verified exact matches means the set is
  // SHORT: MAO/LAO are withheld (the Comps tab thin gate + the Run
  // Comps 'thin' status enforce it) and the confidence text names
  // the shortfall — the set is never topped up with bigger houses.
  const bbSubjectKnown = !isVacant && ( !isMissingCount(subj && subj.beds) || !isMissingCount(subj && subj.baths) );
  const bbBothKnown = !isVacant && !isMissingCount(subj && subj.beds) && !isMissingCount(subj && subj.baths);
  const bbUnknownLegs = isVacant ? [] : [isMissingCount(subj && subj.beds) && 'beds', isMissingCount(subj && subj.baths) && 'baths'].filter(Boolean);
  const bbLabel = bedBathLabel(subj && subj.beds, subj && subj.baths);
  result.bedBathMatch = {
    subjectBeds: subj && subj.beds != null ? Number(subj.beds) : null,
    subjectBaths: subj && subj.baths != null ? Number(subj.baths) : null,
    matched: candidates.filter(c => c.exactBedBath === true).length,
    assumedBaths: (!isVacant && !isMissingCount(subj && subj.beds) && isMissingCount(subj && subj.baths)) ? 1 : null,
    required: 3,
    shortfall: bbBothKnown ? candidates.length < 3 : false,
    unknownLegs: bbUnknownLegs,
    subjectBedBathUnknown: bbUnknownLegs.length > 0,
    skipped: isVacant ? 'lot' : null,
    message: null,
  };
  if (result.bedBathMatch.shortfall) {
    result.bedBathMatch.message = candidates.length === 0
      ? 'No verified ' + bbLabel + ' matches in this set — MAO/LAO withheld (no bigger-house substitutes)'
      : 'Only ' + candidates.length + ' verified ' + bbLabel + ' match' + (candidates.length === 1 ? '' : 'es') + ' — need 3 exact matches for MAO/LAO (no bigger-house substitutes)';
  } else if (bbUnknownLegs.length) {
    result.bedBathMatch.message = result.bedBathMatch.assumedBaths
      ? 'Baths not on record — assumed 1 bath (shown assumed); ' + result.bedBathMatch.matched
        + ' exact ' + bedBathLabel(subj && subj.beds, 1) + ' match(es) anchor first, LOW confidence, hand-check baths before offering.'
      : 'Close-match estimate — subject ' + bbUnknownLegs.join(' + ')
        + ' not on record, LOW confidence. ARV/MAO/LOA shown to work off — not exact matches.';
  }

  // CLOSE-MATCH FALLBACK (Dec 10, 2026 — 3122 Ruckle St): a house
  // subject missing beds and/or baths NEVER dead-ends. Pick the
  // closest sales on the known leg(s) + sqft closeness (mirrors
  // realie-comps), adjust known-leg ($5,000/bed, $7,500/bath) + sqft
  // (50% of pool median $/sqft), total capped +/-25%, labeled
  // close-match / subject bed/bath unknown / LOW. Known-subject
  // exact/thin behavior is untouched.
  result.appraiserFallback = null;
  /* Exact set in hand (incl. assumed-bath exact) = NO fallback:
     best is the exact three, labeled assumed where it applies —
     UNLESS an assumed-bath pick trips the outlier screen below. */
  const exactCands = candidates.filter(c => c.exactBedBath === true);
  const exactRanked = exactCands.slice().sort((a,b)=>((a.guardReasons||[]).length-(b.guardReasons||[]).length)||(a.score-b.score)||(a.amount-b.amount));
  /* Dec 20, 2026 (3122 Ruckle St REAL pool, mirrors realie-comps):
     the assumed-1-bath exact set was exactly 3 — $410K flip at
     $305/sqft, $380K at $172/sqft, $166K at $96/sqft — so the
     exact>=3 shortcut priced it ($318,750 vs the ~$167K
     benchmark) and the fallback $/sqft outlier screen (1.5x the
     sqft-similar median, ~$145/sqft) never ran. An assumed bath
     is unverified, so its exact picks get the SAME outlier
     screen as the fallback path: a would-be pick carrying an
     existing outlier guard, or over 1.5x the sqft-similar median
     $/sqft, routes the set through the screened fallback instead
     of the shortcut. Clean assumed-exact sets keep the shortcut
     (no fallback, no number move). Thresholds unchanged. */
  const assumedSimPpsfs = comps.filter(c => c.amount >= 5000 && c.ppsf > 0 && subj && subj.sqft && c.sqft
    && Math.abs(c.sqft - subj.sqft) / subj.sqft <= 0.4
    && c.arms !== 'N' && !c.distressedReason
    && !isMissingCount(c.beds) && !compTypeGate(subj, c).mismatch).map(c => c.ppsf);
  const assumedPpsfMed = assumedSimPpsfs.length >= 5 ? median(assumedSimPpsfs) : null;
  const assumedBathOutlier = !!(result.bedBathMatch.assumedBaths && exactCands.length >= 3
    && exactRanked.slice(0, 3).some(c => (c.guardReasons || []).some(r => /outlier/.test(r))
      || (assumedPpsfMed && c.ppsf > 1.5 * assumedPpsfMed)));
  if (!isVacant && exactCands.length >= 3) { best=exactRanked.slice(0,3); result.best=best; result.solidExactCount=exactCands.filter(c=>c.solidExact).length; }
  if (!isVacant && bbUnknownLegs.length && (exactCands.length < 3 || assumedBathOutlier)) {
    const bedsKnown = !isMissingCount(subj && subj.beds);
    const bathsKnown = !isMissingCount(subj && subj.baths);
    const eligible = comps.filter(c => c.amount && c.amount >= 5000 && c.arms !== 'N'
      && (!bedsKnown || !isMissingCount(c.beds))
      && (!bathsKnown || !isMissingCount(c.baths))
      && (Number(c.sqft) > 0 || Number(c.beds) > 0) && !compTypeGate(subj, c).mismatch /* Phase 2: fallback never mixes types */);
    const tiers = [[1, 0.5], [1, 1], [2, 1], [2, 1.5], [99, 99]];
    let pool = []; let tierUsed = null;
    for (const [maxBed, maxBath] of tiers) {
      pool = eligible.filter(c => (!bedsKnown || Math.abs(Number(c.beds) - Number(subj.beds)) <= maxBed)
        && (!bathsKnown || Math.abs(Number(c.baths) - Number(subj.baths)) <= maxBath));
      tierUsed = [maxBed, maxBath];
      if (pool.length >= 3) break;
    }
    if (pool.length) {
      const poolMed = median(pool.map(c => c.amount));
      // PICK QUALITY (Dec 10, 2026 — 3122 Ruckle St): mirrors
      // realie-comps. Unknown-bath fallback picked $410K/$257K/$166K
      // (ARV $253,963 vs exact 2/1 ~$167K) under a 2.5x-median-only
      // screen with light sqft weight. Fallback pool only (exact/
      // lot paths untouched): high-outlier screen 1.7x pool median
      // when pool >= 5 (2.5x below that), relaxing stepwise only
      // if it would leave fewer than 3 picks.
      const needPicks = Math.min(3, pool.length);
      const screenPool = (hiMult, loMult) => pool.filter(c => !(poolMed && (c.amount > hiMult * poolMed
        || (c.amount < loMult * poolMed && pool.length >= 5))));
      let screened = screenPool(pool.length >= 5 ? 1.7 : 2.5, 0.5);
      if (screened.length < needPicks) screened = screenPool(2.0, 0.4);
      if (screened.length < needPicks) screened = screenPool(2.5, 0.35);
      let usePool = screened.length >= needPicks ? screened : pool;
      // $/SQFT OUTLIER SCREEN (Dec 10, 2026 live Ruckle, PR #185
      // follow-up): real pool is bimodal — renovated flips at
      // $188-$305/sqft sit closest in sqft/distance while the
      // sqft-similar median is ~$147/sqft (x subject sqft = the
      // ~$167K exact benchmark). Amount screens can't catch them:
      // pool median $257K makes 1.7x = $437K. Screen fallback picks
      // over 1.5x the sqft-similar median $/sqft, relaxing stepwise
      // only if it would leave fewer than 3 picks.
      const simPpsfs = eligible.filter(c => c.ppsf && subj.sqft && c.sqft
        && Math.abs(c.sqft - subj.sqft) / subj.sqft <= 0.4).map(c => c.ppsf);
      const poolPpsfs = pool.filter(c => c.ppsf).map(c => c.ppsf);
      const ppsfMed = simPpsfs.length >= 5 ? median(simPpsfs)
        : (poolPpsfs.length >= 5 ? median(poolPpsfs) : null);
      if (ppsfMed) {
        for (const mult of [1.5, 1.75, 2.0]) {
          const kept = usePool.filter(c => !c.ppsf || c.ppsf <= mult * ppsfMed);
          if (kept.length >= needPicks) { usePool = kept; break; }
        }
      }
      const ppsfPool = usePool.filter(c => c.ppsf).map(c => c.ppsf);
      const medPpsf = ppsfPool.length ? median(ppsfPool) : null;
      const sqftRate = medPpsf ? 0.5 * medPpsf : null;
      const unknownLeg = !bedsKnown || !bathsKnown;
      for (const c of usePool) {
        const bedDiff = bedsKnown ? Math.abs(Number(c.beds) - Number(subj.beds)) : 0;
        const bathDiff = bathsKnown ? Math.abs(Number(c.baths) - Number(subj.baths)) : 0;
        const sqftRatio = (subj.sqft && c.sqft) ? Math.abs(c.sqft - subj.sqft) / subj.sqft : 0.5;
        const ppsfDev = (medPpsf && c.ppsf) ? Math.abs(c.ppsf - medPpsf) / medPpsf : 0.5;
        const months = c.dateParts ? monthsBetween(c.dateParts, today) : 24;
        // Sqft closeness weighted HARD (90 vs old 40), steep extra
        // past ~40% size difference, bigger-than-subject extra;
        // unknown leg: 4+ bed / oversized penalized again (prefer
        // smaller/closer). Distance counts when the row carries it
        // (provider rows normally do not — radius filter only).
        let sqftTerm = sqftRatio * 90 + Math.max(0, sqftRatio - 0.4) * 160;
        if (subj.sqft && c.sqft && c.sqft > subj.sqft) sqftTerm *= 1.25;
        let unknownPenalty = 0;
        if (unknownLeg) {
          if (!bedsKnown && Number(c.beds) >= 4) unknownPenalty += (Number(c.beds) - 3) * 25;
          if (sqftRatio > 0.4) unknownPenalty += 25;
        }
        const pricePenalty = (poolMed && c.amount > 1.4 * poolMed)
          ? (c.amount / poolMed - 1.4) * 40 : 0;
        const distTerm = (c.distance != null && isFinite(Number(c.distance)))
          ? Math.min(Number(c.distance) >= 99 ? 15 : Number(c.distance), 15) * 4 : 0;
        c.fallbackScore = round1(bedDiff * 20 + bathDiff * 20 + sqftTerm
          + distTerm + Math.min(months, 60) * 0.3 + ppsfDev * 30
          + unknownPenalty + pricePenalty);
        c.deviations = c.deviations || [];
      }
      /* EXACT-FIRST (Dec 19 Hillside): exact bed/bath (assumed bath
         shown) anchors first, then exact-bed, then bed/bath distance
         — sqft closeness never lets a 3bd sale jump a 4bd exact-bed
         sale for a 4bd subject. Screens above may not drop exacts.
         Dec 20 Ruckle exception, outlier-routed assumed-bath sets
         only (mirrors realie-comps): surviving exact sales still
         anchor first, but the fill pick is the closest screened
         sale — exact-bed rank there forced a 2,128-sqft 4/2 fill
         (bath mismatch vs the assumed 1, ~2x subject size) over
         close 3/1 sales and the median indication landed
         $129,038, below the benchmark range the screen protects. */
      for (const c of pool) if ((c.exactBedBath === true || (bedsKnown && Number(c.beds) === Number(subj.beds))) && !(c.guardReasons&&c.guardReasons.length) && usePool.indexOf(c) < 0) usePool.push(c); /* exact label never bypasses size/outlier/old/distance guard */
      const effBathsFb = bathsKnown ? Number(subj.baths) : 1;
      const exactRank = c => c.exactBedBath === true ? 0
        : (!assumedBathOutlier && bedsKnown && Number(c.beds) === Number(subj.beds)) ? 1 : 2;
      usePool.sort((a, b) => (exactRank(a) - exactRank(b)) || (((a.guardReasons||[]).length)-((b.guardReasons||[]).length))
        || ((bedsKnown ? Math.abs(Number(a.beds) - Number(subj.beds)) : 0) - (bedsKnown ? Math.abs(Number(b.beds) - Number(subj.beds)) : 0))
        || (Math.abs((Number(a.baths) || effBathsFb) - effBathsFb) - Math.abs((Number(b.baths) || effBathsFb) - effBathsFb))
        || (a.fallbackScore - b.fallbackScore)
        || (a.amount - b.amount) || String(a.address || '').localeCompare(String(b.address || '')));
      const picks = usePool.slice(0, 3);
      for (const c of picks) {
        const bedAdj = bedsKnown ? (Number(subj.beds) - Number(c.beds)) * 5000 : 0;
        const bathAdj = bathsKnown ? (Number(subj.baths) - Number(c.baths)) * 7500 : 0;
        let sqftAdj = 0;
        if (sqftRate && subj.sqft && c.sqft) sqftAdj = (Number(subj.sqft) - Number(c.sqft)) * sqftRate;
        let total = bedAdj + bathAdj + sqftAdj;
        const cap = 0.25 * c.amount;
        total = Math.max(-cap, Math.min(cap, total));
        c.bedAdjustment = Math.round(bedAdj);
        c.bathAdjustment = Math.round(bathAdj);
        c.sqftAdjustment = Math.round(sqftAdj);
        c.adjustedAmount = Math.round(c.amount + total);
        c.fallbackPick = true;
        c.deviations = ['close-match fallback pick — ' + bedBathLabel(c.beds, c.baths)
          + ' vs subject ' + bbLabel + ' (subject ' + bbUnknownLegs.join(' + ')
          + ' not on record, not exact), known-leg + sqft adjusted'];
      }
      best = picks;
      result.best = picks;
      result.appraiserFallback = {
        fallback: true, researchOnly: true, canLockArv: false, canEstablishArv: false, closeMatch: true, subjectBedBathUnknown: true,
        unknownLegs: bbUnknownLegs.slice(),
        exactMatched: exactCands.length, exactLabel: bbLabel,
        tierBedDiff: tierUsed[0] >= 99 ? null : tierUsed[0],
        tierBathDiff: tierUsed[1] >= 99 ? null : tierUsed[1],
        adjustmentRatePerSqft: sqftRate ? Math.round(sqftRate * 100) / 100 : null,
        bedAdjustmentPerBed: 5000, bathAdjustmentPerBath: 7500,
        method: 'closest sales on known leg(s) + sqft; bed $5,000/bed + bath $7,500/bath (known legs only) + sqft at 50% of pool median $/sqft, total capped +/-25% of sale price',
        label: result.bedBathMatch.assumedBaths
          ? 'Close-match estimate \u2014 baths not on record, assumed 1 bath (shown assumed); exact-bed sales anchor first, LOW confidence'
          : 'Close-match estimate \u2014 subject bed/bath unknown ('
            + bbUnknownLegs.join(' + ') + ' not on record), LOW confidence',
      };
      result.bedBathMatch.fallback = true;
      result.bedBathMatch.message = result.appraiserFallback.label
        + '. ' + result.bedBathMatch.matched + ' exact match(es) starred first. ARV/MAO/LOA shown to work off.';
    }
  }

  if (best.length) {
    const prices = result.appraiserFallback ? best.map(c => c.adjustedAmount) : best.map(c => c.amount);
    /* Dec 19 live-15 (6418 outlier indication): a best-set sale over
       1.7x the best-set median may not drag the indication by mean —
       median indication, named. Normal sets keep mean (canonical
       math untouched). */
    const _priceMed = prices.length ? median(prices) : null;
    const _outlierInBest = !!(_priceMed && prices.some(p => p > 1.7 * _priceMed));
    result.indicationMethod = _outlierInBest ? 'median-outlier-screen' : 'mean';
    result.indicationNote = _outlierInBest ? 'Indication is the MEDIAN of the best set — a sale over 1.7x the best-set median was screened out of the average (outlier may not inflate ARV)' : null;
    result.indication = _outlierInBest ? _priceMed : mean(prices);
    result.rangeLow = Math.min(...prices);
    result.rangeHigh = Math.max(...prices);
    const ppsfs = best.filter(c => c.ppsf).map(c => c.ppsf);
    if (ppsfs.length && subj.sqft) result.ppsfCheck = mean(ppsfs) * subj.sqft;
    const totalDev = best.reduce((s, c) => s + c.deviations.length, 0);
    if (best.length === 3 && totalDev === 0) {
      result.confidence = 'HIGH';
      result.confidenceText = 'HIGH — 3 comps pass all selection rules';
    } else if (best.length === 3 && totalDev >= 7) {
      result.confidence = 'LOW-MEDIUM';
      result.confidenceText = 'LOW-MEDIUM — 3 comps used but the set is thin; county verification required before any number from this set is used';
    } else if (best.length === 3) {
      result.confidence = 'MEDIUM';
      result.confidenceText = 'MEDIUM — 3 comps used, deviations noted per comp';
    } else {
      result.confidence = 'LOW';
      result.confidenceText = result.bedBathMatch.shortfall
        ? 'LOW — ' + result.bedBathMatch.message + '; do not lock a number on this set'
        : 'LOW — fewer than 3 usable comps, do not lock a number on this set';
    }
    if (result.appraiserFallback) {
      result.confidence = 'LOW';
      result.confidenceText = 'LOW — ' + result.appraiserFallback.label
        + '. Numbers to work off on the call; verify condition/county before locking.';
    }
  } else {
    result.confidence = 'LOW';
    result.confidenceText = result.bedBathMatch.shortfall
      ? 'LOW — ' + result.bedBathMatch.message
      : 'LOW — no usable comps after filters';
  }
  if(best.length===3 && best.some(c=>(c.guardReasons||[]).length)){result.confidence='LOW';result.confidenceText='LOW — exact bed/bath only, NOT solid: '+best.filter(c=>(c.guardReasons||[]).length).map(c=>c.address+' ('+c.guardReasons.join('; ')+')').join(' | ');}
  else if(best.length===3 && result.bedBathMatch.assumedBaths && !result.appraiserFallback){result.confidence='LOW';result.confidenceText='LOW — baths assumed 1 (not on record); exact-bed set is not solid until baths/county verified';}
  result.solidExactCount=candidates.filter(c=>c.solidExact).length;
  result.distressedContext = excluded.filter(e => /distressed|giveaway/.test(e.reason)).map(e => e.comp);
  const bestPpsfs = best.filter(c => c.ppsf > 0).map(c => c.ppsf);
  result.basis = !best.length ? null
    : (best.some(c => c.distressedReason) || (bestPpsfs.length && median(bestPpsfs) < 40)) ? 'distressed'
    : result.appraiserFallback ? 'close-match retail' : 'renovated retail';
  if (result.basis === 'distressed' && result.indication != null) {
    result.confidence = 'LOW';
    result.confidenceText = 'LOW — only distressed/as-is sales in pool; distressed-basis close-match, verify retail value before offering.';
  }
  const bestAcc=best.length?Math.round(best.reduce((a,c)=>a+(c.accuracyScore||0),0)/best.length):0;
  const bestMed=best.length?median(best.map(c=>c.amount)):0;
  const spreadPct=best.length>1&&bestMed?Math.round((Math.max(...best.map(c=>c.amount))-Math.min(...best.map(c=>c.amount)))/bestMed*100):0;
  const rejectionSummary={};for(const c of candidates)for(const r of (c.guardReasons||[])){const k=/sqft outside|sqft missing/.test(r)?'size':/12 mo|sale date/.test(r)?'recency':/distance/.test(r)?'distance':/outlier/.test(r)?'outlier':/county|discrepancy/.test(r)?'subject-facts':'other';rejectionSummary[k]=(rejectionSummary[k]||0)+1;}
  /* Dec 19 live-15: NOT SOLID must always say why — named reasons for
     every solid gate, not just per-comp guard strings. */
  const solidReasons=[];
  if(best.length<3)solidReasons.push('only '+best.length+' best comp(s) — need 3 solid exact');
  for(const c of best){if(!c.solidExact)solidReasons.push((c.address||'comp')+': '+(((c.guardReasons||[]).length)?c.guardReasons.join('; '):(c.exactBedBath!==true?'not exact bed/bath':'accuracy '+(c.accuracyScore!=null?c.accuracyScore:'unscored')+' below solid floor')));}
  if(result.bedBathMatch&&result.bedBathMatch.assumedBaths)solidReasons.push('subject baths assumed 1 — unverified');
  if(spreadPct>40)solidReasons.push('best-set price spread '+spreadPct+'% over 40% solid gate');
  if(result.appraiserFallback)solidReasons.push('appraiser fallback set — research only, cannot establish/approve/lock ARV');
  if(subjectVerification.verdict!=='PASS')solidReasons.push('subject verification '+subjectVerification.verdict+' — '+subjectVerification.reasons.join('; '));
  if(result.indicationMethod==='median-outlier-screen')solidReasons.push('outlier sale in best set — indication median-screened');
  result.accuracy={version:'accuracy-v1-dec19',verdict:(best.length===3&&best.every(c=>c.solidExact)&&spreadPct<=40&&!result.appraiserFallback&&subjectVerification.verdict==='PASS')?'SOLID':(subjectVerification.verdict==='INSUFFICIENT'?'INSUFFICIENT':'REVIEW'),subjectVerification:subjectVerification,solidReasons:solidReasons,score:bestAcc,grade:bestAcc>=90?'A':bestAcc>=80?'B':bestAcc>=65?'C':'D',solid:best.length===3&&best.every(c=>c.solidExact)&&spreadPct<=40&&!result.appraiserFallback&&subjectVerification.verdict==='PASS'&&!(result.bedBathMatch&&result.bedBathMatch.assumedBaths),spreadPct,solidExactCount:result.solidExactCount,candidateCount:candidates.length,rejectedFromSolid:candidates.filter(c=>!c.solidExact).length,rejectionSummary,gates:{exact:best.length===3&&best.every(c=>c.exactBedBath===true),size:!best.some(c=>(c.guardReasons||[]).some(r=>/sqft/.test(r))),recency:!best.some(c=>(c.guardReasons||[]).some(r=>/12 mo|sale date/.test(r))),distance:!best.some(c=>(c.guardReasons||[]).some(r=>/distance/.test(r))),outlier:!best.some(c=>(c.guardReasons||[]).some(r=>/outlier/.test(r))),countyFacts:!best.some(c=>(c.guardReasons||[]).some(r=>/county|discrepancy/.test(r))),spread:spreadPct<=40},monitor:{alert:!(best.length===3&&best.every(c=>c.solidExact))||bestAcc<80||!!(result.bedBathMatch&&result.bedBathMatch.assumedBaths),reason:best.length<3?'fewer than 3 best':best.some(c=>!c.solidExact)?'best set not solid':bestAcc<80?'accuracy below 80':'ok'},learning:{mode:'record-only — Troy picks/outcomes recorded, formulas never auto-change',requiresApproval:true}};
  result.subjectVerification=subjectVerification;
  result.auditTrail=buildCompAuditTrail(result, subj);
  return result;
}

function compOut(c) {
  return {
    address: c.address,
    amount: c.amount != null ? Math.round(c.amount) : null,
    date: c.date || null,
    distance: c.distance!=null&&c.distance<99?c.distance:null,
    distanceNote: c.distanceNote || 'within search radius',
    solidExact: !!c.solidExact,
    guardReasons: c.guardReasons || [], accuracyScore: c.accuracyScore != null ? c.accuracyScore : null, accuracyGrade: c.accuracyGrade || null,
    sqft: c.sqft || null,
    beds: c.beds != null && c.beds !== '' ? c.beds : null,
    baths: c.baths != null && c.baths !== '' ? c.baths : null,
    latitude: c.latitude != null ? c.latitude : null,
    longitude: c.longitude != null ? c.longitude : null,
    ppsf: c.ppsf ? Math.round(c.ppsf * 100) / 100 : null,
    score: c.score != null ? c.score : null,
    adjustedAmount: c.adjustedAmount != null ? Math.round(c.adjustedAmount) : null,
    sqftAdjustment: c.sqftAdjustment != null ? Math.round(c.sqftAdjustment) : null,
    bedAdjustment: c.bedAdjustment != null ? Math.round(c.bedAdjustment) : null,
    bathAdjustment: c.bathAdjustment != null ? Math.round(c.bathAdjustment) : null,
    fallbackPick: !!c.fallbackPick,
    distressed: !!c.distressedReason,
    deviations: c.deviations || [],
    saleSituation: c.saleSituation || null,
    listingStatus: c.listingStatus || null,
    onMarket: !!c.onMarket,
    daysOnMarket: c.daysOnMarket,
    yearBuilt: c.yearBuilt || null,
    photoUrl: c.photoUrl || null,
    // MLS only when the row provably came from the MLS-filtered
    // request; rows from the "Both" fallback stay the generic label.
    propertyType: c.propertyType || null, units: c.units != null ? c.units : null,
    propertyClass: classifyPropertyType(c.propertyType, c.units, c.manufactured),
    exactMatch: c.exactBedBath === true,
    exactBedBath: c.exactBedBath != null ? c.exactBedBath : null,
    source: c.rowSource === 'MLS' ? 'MLS' : 'data provider',
  };
}

/* ---------------- handler ---------------- */

async function handlerFixture(event) {
  const corsHeaders = {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  };
  if (event.httpMethod === 'OPTIONS') {
    return { statusCode: 204, headers: corsHeaders, body: '' };
  }
  if (event.httpMethod !== 'GET') {
    return { statusCode: 405, headers: corsHeaders, body: JSON.stringify({ error: 'Method Not Allowed' }) };
  }

  const apiKey = process.env.PROPERTYREACH_API_KEY;
  if (!apiKey) {
    return {
      statusCode: 500,
      headers: corsHeaders,
      body: JSON.stringify({ error: 'Data API key is not configured' }),
    };
  }

  const params = event.queryStringParameters || {};
  const parts = parseAddress(params.address || '');
  if (!parts.street) {
    return { statusCode: 400, headers: corsHeaders, body: JSON.stringify({ error: 'Missing address query parameter' }) };
  }
  const fullAddress = (params.address || '').trim();
  const today = todayParts();

  try {
    // --- 1. property record ---
    const propRes = await prGet('/property', {
      streetAddress: parts.street,
      city: parts.city,
      state: parts.state,
      zip: parts.zip,
    }, apiKey).catch(() => null);

    if (!bodyOk(propRes)) {
      const meta = propRes && propRes.json && propRes.json.meta;
      // Key dead / quota exceeded surfaces here (meta.status 403 in body).
      return {
        statusCode: 200,
        headers: corsHeaders,
        body: JSON.stringify({
          matched: false,
          address: fullAddress,
          source: 'data provider',
          upstream: meta ? { status: meta.status, message: meta.message } : { http: propRes ? propRes.http : 'fetch-failed' },
        }),
      };
    }

    const props = propRes.json.property ? [propRes.json.property] : (propRes.json.properties || []);
    // The endpoint returns { property: {...} } for a single match.
    const rawProp = propRes.json.property || props[0];
    if (!rawProp) {
      return {
        statusCode: 200,
        headers: corsHeaders,
        body: JSON.stringify({ matched: false, address: fullAddress, source: 'data provider' }),
      };
    }
    const subject = parseSubject(rawProp, today);

    // CALLER FACTS (Dec 5, 2026 — 303 Elizabeth St): the tab passes its
    // KNOWN subject facts (lead / merged record) so the screen + gate
    // run on known facts instead of skipping silently when the provider
    // record lacks them. Gaps only — the provider record is never
    // overridden. The filled fields are disclosed in factsFromCaller.
    const callerFacts = {
      beds: params.beds != null && params.beds !== '' && !isNaN(Number(params.beds)) ? Number(params.beds) : null,
      baths: params.baths != null && params.baths !== '' && !isNaN(Number(params.baths)) ? Number(params.baths) : null,
      propertyType: params.propertyType || params.property_type || null,
    };
    const factsFromCaller = applyCallerFacts(subject, callerFacts);

    // UNKNOWN LEG (Dec 10, 2026 — 3122 Ruckle St): never dead-end;
    // comparables run screened on the known leg(s) and analyzeComps
    // prices a close-match fallback (LOW confidence) so ARV/MAO/LOA
    // always show when usable sales exist. bedBathUnknown stays
    // false so no surface dead-ends; unknownBedBathLegs +
    // bedBathMessage carry the disclosure. Lots skip this.
    const bedBathUnknown = false;
    const unknownLegs = !isLotSubjectForComps(subject)
      ? [isMissingCount(subject.beds) && 'beds', isMissingCount(subject.baths) && 'baths'].filter(Boolean) : [];
    if (unknownLegs.length) console.log('[data-api] bed/bath leg unknown (' + unknownLegs.join('+') + ') — running comparables on known legs address=' + fullAddress);

    // --- 2. comparables: try propertyId, then APN, then full address ---
    // (all 404 "Subject property not found" so far — trying every target form)
    // SOURCE ORDER (Nov 11, Troy's decided method): MLS-sourced comps
    // first. The endpoint's comparableSource filter takes "MLS",
    // "Public Record" or "Both" (vendor vetting, Oct 25). Per target:
    // request "MLS"; if that call fails OR the merged rows yield fewer
    // than 3 usable comps, fall back ONCE on the same target to "Both"
    // (MLS + public record) and merge, deduped by address+amount+date.
    // The fallback costs one extra credit and fires only when MLS is
    // thin or absent — the public-record path is never lost. The ±20%
    // sqft hard filter, the bed/bath exact-match screen and the
    // 3-comp minimum live in analyzeComps and are untouched; they
    // are what "usable" means in the check below. The bed/bath
    // unknown gate above skips this whole loop when the subject
    // carries no beds/baths, so no comparables credit is spent.
    const compTargets = [];
    if (rawProp.id) compTargets.push({ propertyId: rawProp.id });
    if (rawProp.apn) compTargets.push({ apn: rawProp.apn });
    const addrTarget = { streetAddress: parts.street, city: parts.city, state: parts.state, zip: parts.zip };
    if (rawProp.county) addrTarget.county = rawProp.county;
    if (rawProp.fips) addrTarget.fips = rawProp.fips;
    compTargets.push(addrTarget);
    const COMP_SOURCE_ORDER = ['MLS', 'Both'];
    let compRows = null;
    let compSourceUsed = '';
    for (const target of compTargets) {
      const merged = [];
      const seenKeys = new Set();
      const used = [];
      for (const source of COMP_SOURCE_ORDER) {
        const res = await prPost('/comparables', {
          target,
          filter: {
            distanceFromSubject: 2,
            lastSaleDateMin: isoDaysAgo(365),
            propertyClassCode: ['R'],
            comparableSource: source,
          },
        }, apiKey).catch(() => null);
        if (!bodyOk(res)) {
          const meta = res && res.json && res.json.meta;
          console.log('[data-api] comparables (' + source + ') failed: ' + JSON.stringify(meta || { http: res ? res.http : 'fetch-failed' }));
          continue;
        }
        used.push(source);
        for (const r of (res.json.properties || [])) {
          const row = parseCompRow(r, source);
          const key = row.address + '|' + row.amount + '|' + row.date;
          if (seenKeys.has(key)) continue;
          seenKeys.add(key);
          merged.push(row);
        }
        // Enough usable comps — stop spending credits on this target.
        if (analyzeComps(subject, merged, today).best.length >= 3) break;
      }
      if (used.length) { compRows = merged; compSourceUsed = used.join('+'); break; }
    }

    let comps = null;
    if (compRows) {
      const rows = compRows;
      const res = analyzeComps(subject, rows, today);
      console.log('[data-api] comps source=' + compSourceUsed + ' raw=' + rows.length + ' candidates=' + res.candidates.length + ' best=' + res.best.length);
      comps = {
        criteria: 'data-api-2mi-12mo',
        // Which source priced this set: 'MLS' when the MLS-filtered
        // request alone produced the usable comps, 'MLS+Both' when
        // the public-record fallback had to top the set up, 'Both'
        // when the MLS request failed outright.
        compSource: compSourceUsed,
        returnedCount: rows.length,
        candidateCount: res.candidates.length,
        indication: res.indication != null ? Math.round(res.indication) : null, indicationMethod: res.indicationMethod || null, indicationNote: res.indicationNote || null,
        range: res.indication != null ? { low: Math.round(res.rangeLow), high: Math.round(res.rangeHigh) } : null,
        ppsfCheck: res.ppsfCheck != null ? Math.round(res.ppsfCheck) : null,
        confidence: res.confidence,
        confidenceText: res.confidenceText, accuracy: res.accuracy || null, solidExactCount: res.solidExactCount || 0,
        best: res.best.map(c => Object.assign({}, compOut(c), { starred: true, inBest: true, disposition: c.fallbackPick ? 'fallback' : 'best' })),
        allSales: allSalesOut(res),
        excluded: res.excluded.map(e => Object.assign({}, compOut(e.comp), {
          starred: false,
          reason: e.reason,
        })),
        upperPocket: [],
        asIsAnchor: null,
        unverified: (res.unverified || []).map(compOut),
        bedBathMatch: res.bedBathMatch || null, subjectVerification: res.subjectVerification || null, auditTrail: res.auditTrail || null,
        appraiserEstimate: res.appraiserFallback || null,
        basis: res.basis || null,
        distressedContext: (res.distressedContext || []).map(c => Object.assign({}, compOut(c), {
          starred: false, disposition: 'context',
          reason: c.distressedReason || 'distressed/as-is context — never anchors ARV',
        })),
      };
    }
    // else: comps stays null -> page shows the subject with no comps

    // --- 3. linked properties: other properties owned by the same owner ---
    // (Nov 4, Troy: "some sellers mite have more then one house")
    // POST /v1/linked-properties, 1 credit. Target forms tried in order.
    let linkedProperties = [];
    const linkedTargets = [];
    if (rawProp.id) linkedTargets.push({ propertyId: rawProp.id });
    if (rawProp.apn) linkedTargets.push({ apn: rawProp.apn });
    linkedTargets.push(addrTarget);
    for (const target of linkedTargets) {
      const linkedRes = await prPost('/linked-properties', { target }, apiKey).catch(() => null);
      if (bodyOk(linkedRes) && linkedRes.json.properties) {
        linkedProperties = (linkedRes.json.properties || []).map(p => ({
          address: p.address || [p.streetAddress, p.city, p.state, p.zip].filter(Boolean).join(', '),
          city: p.city || null,
          state: p.state || null,
          zip: p.zip || null,
          propertyType: p.propertyType || null,
          beds: p.bedrooms != null ? p.bedrooms : null,
          baths: p.bathrooms != null ? p.bathrooms : null,
          sqft: p.squareFeet || p.livingSquareFeet || null,
          sqftSource: p.squareFeet ? 'provider squareFeet' : (p.livingSquareFeet ? 'provider livingSquareFeet' : null),
          yearBuilt: p.yearBuilt || null,
          lastSaleAmount: p.lastSaleAmount != null ? p.lastSaleAmount : null,
          lastSaleDate: p.lastSaleDate ? String(p.lastSaleDate).slice(0, 10) : null,
          estimatedValue: p.estimatedValue != null ? p.estimatedValue : (p.marketValue != null ? p.marketValue : null),
        }));
        // Exclude the subject property itself from the list
        const subjAddr = (subject.address || '').toLowerCase().trim();
        linkedProperties = linkedProperties.filter(lp => (lp.address || '').toLowerCase().trim() !== subjAddr);
        break;
      }
    }

    return {
      statusCode: 200,
      headers: corsHeaders,
      body: JSON.stringify({
        matched: true,
        address: subject.address || fullAddress,
        source: 'data provider',
        property: {
          owner1: subject.owner1 || null,
          owner2: subject.owner2 || null,
          mailingAddress: subject.mailingAddress || null,
          absentee: subject.absentee,
          apn: subject.apn || null,
          legalDescription: subject.legalDescription,
          zoning: subject.zoning,
          propertyType: subject.propertyType || null,
          beds: subject.beds,
          baths: subject.baths,
          sqft: subject.sqft,
          sqftSource: subject.sqftSource || null,
          sqftAlternates: subject.sqftAlternates || [],
          sqftDiscrepancy: subject.sqftDiscrepancy || null,
          yearBuilt: subject.yearBuilt,
          lotSqft: subject.lotSqft,
          lotAcres: subject.lotAcres,
          latitude: subject.latitude,
          longitude: subject.longitude,
          lastSaleAmount: subject.lastSaleAmount,
          lastSaleDate: subject.lastSaleDate,
          assessedValue: subject.assessedValue,
          marketValue: subject.marketValue,
          taxAmount: subject.taxAmount,
          taxYear: subject.taxYear,
          onMarket: subject.onMarket,
          listingStatus: subject.listingStatus,
          freeAndClear: subject.freeAndClear,
          mortgage: subject.mortgage,
          flags: subject.flags,
          // Full-field pass-through: distress, equity, title, ownership
          distressed: subject.distressed,
          preForeclosure: subject.preForeclosure,
          preProbate: subject.preProbate,
          bankruptcy: subject.bankruptcy,
          taxDelinquency: subject.taxDelinquency,
          taxDelinquencyYear: subject.taxDelinquencyYear,
          vacant: subject.vacant,
          estimatedEquity: subject.estimatedEquity,
          estimatedEquityRatio: subject.estimatedEquityRatio,
          lienCount: subject.lienCount,
          lienAmount: subject.lienAmount,
          ownershipMonths: subject.ownershipMonths,
          ownershipType: subject.ownershipType,
          rentalValue: subject.rentalValue,
          grossYield: subject.grossYield,
          floodZone: subject.floodZone,
          withinFloodZone: subject.withinFloodZone,
          permitCount: subject.permitCount,
          openPermitCount: subject.openPermitCount,
          priorSaleAmount: subject.priorSaleAmount,
          priorSaleDate: subject.priorSaleDate,
          purchaseMethod: subject.purchaseMethod,
          saleSituation: subject.saleSituation,
        },
        avm: subject.marketValue != null ? {
          value: subject.marketValue, low: null, high: null, score: null, note: 'data provider market value — screen only, never ARV',
        } : null,
        comps,
        bedBathUnknown,
        unknownBedBathLegs: unknownLegs,
        factsFromCaller,
        bedBathMessage: unknownLegs.length
          ? 'Close-match estimate — subject bed/bath unknown (' + unknownLegs.join(' + ')
            + ' not on record), LOW confidence. ARV/MAO/LOA shown to work off — not exact matches.'
          : null,
        linkedProperties,
      }),
    };
  } catch (err) {
    return {
      statusCode: 500,
      headers: corsHeaders,
      body: JSON.stringify({ error: 'Lookup failed', detail: String(err).slice(0, 300) }),
    };
  }
};

exports._test = { parseAddress, parseSubject, parseCompRow, analyzeComps, subjectVerificationFor, classifyPropertyType, compTypeGate, buildCompAuditTrail, exactBedBathFor, allSalesOut, armsFromSituation, bodyOk, isMissingCount, bedBathLabel, isLotSubjectForComps, applyCallerFacts };

/* HARD-DISABLED public handler (sweep E, Dec 20, 2026): banned
   paid-credit pool — never use the API 1,000 at all. Refuse before
   key/cache/upstream. handlerFixture above is retained ONLY so the
   offline MLS-filter regression can exercise the engine with a
   stubbed fetch; it is not reachable over HTTP. */
exports.handler = async (event) => {
  if (event.httpMethod !== 'OPTIONS' && !ccAuth.isAdmin(event)) return { statusCode: 401, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }, body: JSON.stringify({ error: 'Not signed in.' }) }; /* raw-401 Dec 20: protected/PII endpoint — 401 JSON signed-out, defense in depth behind gate.ts; signed-in behavior unchanged */
  const corsHeaders = { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type' };
  if (event.httpMethod === 'OPTIONS') return { statusCode: 204, headers: corsHeaders, body: '' };
  return { statusCode: 200, headers: corsHeaders, body: JSON.stringify({ matched: false, disabled: true, error: 'paid_api_disabled', message: 'Paid API property lookup is disconnected. Owned canonical/county evidence only.' }) };
};
exports._test = Object.assign({}, exports._test || {}, { handlerFixture });
