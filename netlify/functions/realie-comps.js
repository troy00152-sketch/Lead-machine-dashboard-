// netlify/functions/realie-comps.js
// Property records + verified sold comps via Realie — the Command
// Center's property-data + comp feed (Troy, Nov 19, 2026: "Take
// everything that API has to offer and wire it up into the system").
// Replaces Resideline as the feed the Comps page actually uses:
// Realie returns the subject record (APN, legal description, owner,
// beds/baths/sqft/year, last sale, tax) AND the sold comps in one
// provider, which also fills the APN/legal gap the page had while
// the PropertyReach data-api pool is down. Keeps REALIE_API_KEY
// server-side (Netlify env vars, Functions scope); the key is never
// logged and never reaches the browser.
//
// Dashboard calls (same GET convention as data-api / resideline-comps):
//   GET  /.netlify/functions/realie-comps?address=<url-encoded address>
// Direct calls may instead POST a JSON body:
//   { address, beds?, baths?, sqft?, yearBuilt?, propertyType? }
// Caller facts are used ONLY for the baths rescue below — Realie is
// always queried by address alone, exactly as verified live.
//
// Upstream chain (1 token per successful 200 call; failures unbilled):
//   Step 1 — GET /api/public/property/address?address=<street line 1>
//     &state=<ST>. Returns { property } at the top level: parcelId (APN),
//     legalInformation.legalDescription, currentOwner, roomInformation,
//     buildingInformation (livingArea, actualYearBuilt), coordinates,
//     salesHistory, taxInformation, valuationInformation,
//     realieValuation (vendor values — reference only).
//   Step 2 — GET /api/public/premium/comparables/?latitude&longitude
//     &radius=1&timeFrame=18&maxResults=50&full=true. Returns
//     { comparables: [...] } with transferPrice + transferDateObject per
//     comp, plus per-comp APN / legal / beds / baths / sqft / lat-lng
//     in the full record. Distances are computed here (haversine)
//     from the real coordinates — the selection engine scores on them.
//
// TOKEN DISCIPLINE (free plan, 25 tokens/mo): every completed result
// — matched or insufficient — is cached server-side in Netlify Blobs
// (store 'realie-cache', keyed by the normalized address), so a
// repeat view of an address costs 0 tokens. Errors are never cached.
// There is no bulk or loop path: one address per call, two upstream
// calls maximum.
//
// BATHS QUIRK (verified live Nov 19, 2026): Realie's record for
// 3051 Eastern Ave carries 0 full / 0 half baths where the county
// record says 1. A Realie bath total of 0 is treated as MISSING,
// never as fact. When it is missing and the caller supplied a baths
// value (the page passes the existing property record's facts), the
// existing value is kept and the response flags it
// (bathsFromExisting: true, fieldAudit.baths =
// 'from-existing-record') so the page can disclose it. No other fact
// is ever filled this way, and nothing is ever assumed: sqft, beds,
// year built and type come from Realie or stay blank.
//
// APPRAISER WIDENING (Dec 9, 2026, Troy: "Realie could do the same
// thing... make it happen... still give us our LOA" — after rejecting
// paid backup feeds): exact bed/bath NEVER changes. When the normal
// pool (1 mi / 18 mo / 50) verifies fewer than 3 exact matches, the
// search automatically widens like an appraiser — 2 mi / 24 mo / 100,
// then 3 mi / 36 mo / 100 (radius/timeFrame/maxResults are Realie's
// own comparables params) — merging and de-duping sales, exact
// bed/bath screen untouched, non-exact sales context-only. A widened
// set with 3+ exact matches prices off sqft-adjusted exact sales
// (adjustment = (subject sqft - comp sqft) x 50% of the exact
// candidates' median $/sqft, capped at +/-25% of sale price) and is
// labeled "Appraiser estimate — widened search (X mi / Y months),
// exact <bed/bath>" at MEDIUM (step 2) / LOW (step 3) confidence.
// ALWAYS-LOA FALLBACK (Dec 9, 2026 evening — Troy live test, 229
// Plaza Ave, Waterbury CT, 7bd/2.5ba: "It give me no LOA to work on.
// I always have to have some LOA... I have to lock the deal up when
// I'm on the phone... This system cannot work like that" + "How do I
// widen the search? Like any distance?" — answer: the system widens
// automatically, Troy never manually). Ladder now runs to 15 mi /
// 60 mo for exact matches. Still fewer than 3 exact after the full
// ladder: appraiser fallback — closest bed/bath sales (exact sales
// first when any exist) with explicit bed ($5,000/bed), bath
// ($7,500/bath) and sqft (50% median $/sqft) adjustments, total
// capped +/-25%, labeled LOW confidence / NOT exact, still giving
// ARV/MAO/LOA to work off. Fallback is never presented as exact;
// exact matches still govern whenever 3+ exist; normal houses
// unchanged, no extra token spent. Withheld only when there are no
// usable sales at all — no number is ever invented from nothing.
//
// BED/BATH EXACT MATCH (Dec 5, 2026, Troy's hard lock — 6418 5th Ct S,
// Birmingham, AL: a 2bd/1ba subject listed at $120,000 pulled three
// 3bd/1ba comps and returned ARV $333,600 / MAO $214,379 / LAO
// $150,065 — priced off bigger houses). Comps MUST match the subject
// house EXACTLY on bedrooms AND bathrooms: a 2bd/1ba subject pulls
// ONLY 2bd/1ba comps. No stretching to bigger bedrooms, no backfill
// with mismatched beds/baths, no manual fix — the match is automatic
// in analyzeComps, which both the Comps tab and the in-thread Run
// Comps button share. A comp whose beds/baths can't be verified is
// not a verified match and is excluded, not substituted. Fewer than
// 3 verified exact matches → appraiser fallback (above) prices the
// closest sales LOW confidence. UNKNOWN LEG (Dec 10, 2026 — 3122
// Ruckle St, no baths on record): a subject missing beds and/or
// baths NEVER dead-ends or withholds — close-match fallback on the
// known leg(s) + sqft, adjusted, labeled "Close-match estimate —
// subject bed/bath unknown, LOW confidence", ARV/MAO/LOA always
// shown when usable sales exist. Exact is never claimed for a
// missing leg. Lots skip the screen (sold-lot land math, unchanged).
//
// FIELD AUDIT (Troy's rule): every response carries fieldAudit +
// missingFields for beds, baths, sqft, yearBuilt, propertyType, apn,
// legalDescription, owner, lastSale — missing fields are surfaced,
// never passed over silently.
//
// 3-COMP MINIMUM (unchanged): fewer than 3 sold comps returns
// { error: 'insufficient_comps' } with no comp set and no price
// verdict — but WITH the subject property block, so APN/legal/owner
// still land on the page. Realie's own valuation (realieValuation)
// is a VENDOR value: returned labeled (vendorArv / avm slot) and
// never an ARV — our comp-selection engine below (the same engine
// the Resideline feed used) produces the indication the offer math
// runs on. Non-arm's-length junk is screened by that engine's
// nominal-transfer rule (amount < $5,000 is not sales evidence —
// the Nov 19 Kansas City test set's $2,355 / $2,898 transfers are
// excluded by it) plus its median-outlier rules.
//
// DISTRESSED-ANCHOR SCREEN (Dec 14, 2026 night, Troy live catch —
// 2224 W 44th St Jacksonville: exact 2bd/1ba sales $10,000 /
// $20,100 / $26,100 anchored ARV $19,359 / MAO $0 while retail
// sales sat in the same 47-sale pool): the old outlier median came
// FROM the exact pool, so a mostly-distressed exact pool set a low
// median, retail sales were excluded as "upper pocket" and the
// giveaways anchored. Rick+Zach Ginn framework + Troy rule:
// distressed/non-arm's-length sales NEVER anchor ARV. A house sale
// is distressed-context when its $/sqft is under 50% of the AREA
// median $/sqft (all priced factual sales in the pool, any
// bed/bath — the neighborhood, not the exact subset) or under
// $40/sqft while also under that 50% line, or a <=$10,000 giveaway
// on a real house. Distressed sales stay visible, labeled, as
// as-is context — never in best/candidates. Excluding them drops
// exact candidates under 3, so the widening ladder keeps going
// until 3 RETAIL exact sales exist; only when no retail pool
// exists anywhere does the fallback price off distressed sales,
// labeled LOW / distressed basis, still giving numbers (never a
// blank/$0 verdict). Outlier median now comes from the RETAIL
// exact pool when 3+ retail exact exist.
//
// ARV ACCURACY SCREENS (Nov 19, 2026, Troy's hard lock — born of
// the county audit of this very fixture set): (1) a transfer that
// Realie's own sales history flags distressed (distressedSale:
// true) or non-arm's-length (armsLength: false) is excluded with
// the flag named — the audit found 3220 N Keystone Ave ($96,143,
// county Valid=N) anchoring the best-3 on exactly such a flag;
// (2) a fact-less comp (no sqft AND no beds on record — 3808 E
// 31st St, a parcel with no building facts) may not enter the
// best-3 while 3+ factual candidates survive, and caps the
// confidence at MEDIUM when it has to fill a thin set.
'use strict';
const ccAuth = require('./cc-auth');
const {
  sanitizeAssumedFields,
  evaluateSqftConflict,
  ppsfSanityBand,
  isQuarantined,
} = require('./comps-validation-gates.js');

const SUBJECT_URL = 'https://app.realie.ai/api/public/property/address';
const COMPS_URL = 'https://app.realie.ai/api/public/premium/comparables/';
const TIMEOUT_MS = 7000; /* Dec 19 live-15: 8/15 feed-unavailable — 12s/call x up to 9 serial calls blew the 12s client bound. Per-call 7s + handler deadline below; widening stops with the set in hand. */
const HANDLER_BUDGET_MS = 18000;
const CACHE_STORE = 'realie-cache';

/* ---------------- small numeric / date helpers ---------------- */

function median(nums) {
  if (!nums.length) return null;
  const s = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}
function mean(nums) { return nums.reduce((a, b) => a + b, 0) / nums.length; }
function round1(x) { return Math.round(x * 10) / 10; }
function fmtInt(x) { return Math.round(x).toLocaleString('en-US'); }

function todayParts() {
  const t = new Date();
  return { y: t.getFullYear(), mo: t.getMonth() + 1, d: t.getDate() };
}
function monthsBetween(a, b) { return Math.abs((a.y - b.y) * 12 + (a.mo - b.mo)); }

function isoToParts(iso) {
  if (!iso) return null;
  const m = String(iso).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  return { y: +m[1], mo: +m[2], d: +m[3], iso: m[0] };
}
function isoDateOf(v) {
  if (!v) return null;
  const s = String(v).slice(0, 10);
  return isoToParts(s) ? s : null;
}
function numOrNull(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return isNaN(n) ? null : n;
}

// Great-circle distance in miles between two lat/lng points.
function haversineMiles(lat1, lon1, lat2, lon2) {
  if (lat1 == null || lon1 == null || lat2 == null || lon2 == null) return null;
  const R = 3958.8;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLon = (lon2 - lon1) * Math.PI / 180;
  const a = Math.sin(dLat / 2) * Math.sin(dLat / 2)
    + Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180)
    * Math.sin(dLon / 2) * Math.sin(dLon / 2);
  return 2 * R * Math.asin(Math.sqrt(a));
}

/* ---------------- address parsing (mirrors data-api) ---------------- */

const STATE_NAMES = { alabama:'AL',alaska:'AK',arizona:'AZ',arkansas:'AR',california:'CA',colorado:'CO',connecticut:'CT',delaware:'DE','district of columbia':'DC',florida:'FL',georgia:'GA',hawaii:'HI',idaho:'ID',illinois:'IL',indiana:'IN',iowa:'IA',kansas:'KS',kentucky:'KY',louisiana:'LA',maine:'ME',maryland:'MD',massachusetts:'MA',michigan:'MI',minnesota:'MN',mississippi:'MS',missouri:'MO',montana:'MT',nebraska:'NE',nevada:'NV','new hampshire':'NH','new jersey':'NJ','new mexico':'NM','new york':'NY','north carolina':'NC','north dakota':'ND',ohio:'OH',oklahoma:'OK',oregon:'OR',pennsylvania:'PA','rhode island':'RI','south carolina':'SC','south dakota':'SD',tennessee:'TN',texas:'TX',utah:'UT',vermont:'VT',virginia:'VA',washington:'WA','west virginia':'WV',wisconsin:'WI',wyoming:'WY' };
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
  } else if (head.match(/(?:^|,|\s)(alabama|alaska|arizona|arkansas|california|colorado|connecticut|delaware|district of columbia|florida|georgia|hawaii|idaho|illinois|indiana|iowa|kansas|kentucky|louisiana|maine|maryland|massachusetts|michigan|minnesota|mississippi|missouri|montana|nebraska|nevada|new hampshire|new jersey|new mexico|new york|north carolina|north dakota|ohio|oklahoma|oregon|pennsylvania|rhode island|south carolina|south dakota|tennessee|texas|utah|vermont|virginia|washington|west virginia|wisconsin|wyoming)(?:\s*,?\s*(\d{5})(?:-\d{4})?)?\s*$/i)) {
    /* Dec 20 cert: "2224 W 44th Street, Jacksonville, Florida" (no
       ZIP) parsed city="Florida", state="" -> STATE_REQUIRED dead
       end. Spelled state == code, ZIP optional. */
    const nm = head.match(/(?:^|,|\s)(alabama|alaska|arizona|arkansas|california|colorado|connecticut|delaware|district of columbia|florida|georgia|hawaii|idaho|illinois|indiana|iowa|kansas|kentucky|louisiana|maine|maryland|massachusetts|michigan|minnesota|mississippi|missouri|montana|nebraska|nevada|new hampshire|new jersey|new mexico|new york|north carolina|north dakota|ohio|oklahoma|oregon|pennsylvania|rhode island|south carolina|south dakota|tennessee|texas|utah|vermont|virginia|washington|west virginia|wisconsin|wyoming)(?:\s*,?\s*(\d{5})(?:-\d{4})?)?\s*$/i);
    out.state = STATE_NAMES[nm[1].toLowerCase()];
    out.zip = nm[2] || '';
    head = head.slice(0, nm.index).replace(/,\s*$/, '').trim();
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
  out.street = head;
  return out;
}

/* ---------------- address normalization (mirrors resideline-comps round 5) ----------------
   The Comps page sends addresses exactly as typed, often comma-less
   and lowercase ("229 plaza ave waterbury ct 06710"). normalizeAddress
   rebuilds such an address into the standard "Street, City, ST ZIP"
   form so parseAddress can split street / city / state reliably for
   the Realie call. Already-comma'd input is returned untouched. */

const STREET_SUFFIXES = new Set([
  'ave', 'avenue', 'st', 'street', 'rd', 'road', 'dr', 'drive', 'ln',
  'lane', 'blvd', 'boulevard', 'ct', 'court', 'pl', 'place', 'way',
  'ter', 'terr', 'terrace', 'cir', 'circle', 'hwy', 'highway',
  'pkwy', 'parkway', 'trl', 'trail', 'aly', 'alley', 'sq', 'square',
  'loop', 'run', 'row', 'pass', 'pt', 'point', 'xing', 'crossing',
]);
const UNIT_DESIGNATORS = new Set(['apt', 'unit', 'ste', 'suite', '#']);
const DIRECTIONAL_TOKENS = new Set(['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw', 'north', 'south', 'east', 'west', 'northeast', 'northwest', 'southeast', 'southwest']);

function titleCaseToken(tok) {
  const lower = tok.toLowerCase();
  const DIR_ABBR = { north:'N', south:'S', east:'E', west:'W', northeast:'NE', northwest:'NW', southeast:'SE', southwest:'SW' };
  if (DIR_ABBR[lower]) return DIR_ABBR[lower];
  if (DIRECTIONAL_TOKENS.has(lower)) return lower.toUpperCase();
  return lower.charAt(0).toUpperCase() + lower.slice(1);
}

function normalizeAddress(addr) {
  if (addr === null || addr === undefined) return addr;
  const original = String(addr);
  const trimmed = original.trim().replace(/\s+/g, ' ');
  if (!trimmed) return original;
  /* Dec 19 live-15 address/ZIP handling: canonicalize EVERY form to
     "Street, City, ST ZIP" (ZIP optional) so cache identity and the
     subject-match gate see one house one way:
       "6418 5th Ct S, Birmingham, AL, 35212" (lead-composed comma ZIP)
       "6418 5th Ct S Birmingham AL 35212"    (post-directional!)
       "3122 Ruckle St, Indianapolis, IN"     (no ZIP)
       "825 18th Pl SW Birmingham AL"         (post-directional, no ZIP)
     Old code: comma form returned raw (cache split), post-directional
     token fell into the CITY ("S Birmingham" / "SW Birmingham") and
     the correct parcel was rejected wrong-parcel, no-ZIP died
     STATE_REQUIRED. */
  if (trimmed.includes(',')) {
    const p = parseAddress(trimmed);
    if (p.street && p.city && p.state) {
      /* Dec 20 cert 0023: "825 18th Place Southwest, Birmingham, AL"
         must be the SAME house/feed/cache as "825 18th Pl SW,
         Birmingham, AL 35211" — spelled suffix/post-directional
         abbreviate to canonical street form before upstream/cache/
         identity. 6418 Court South worked only because south->s
         was mapped in the identity gate; southwest was not. */
      const ABBR = { street:'St', avenue:'Ave', road:'Rd', drive:'Dr', lane:'Ln', boulevard:'Blvd', court:'Ct', place:'Pl', terrace:'Ter', circle:'Cir', trail:'Trl', parkway:'Pkwy', highway:'Hwy', square:'Sq', alley:'Aly', crossing:'Xing', point:'Pt', cove:'Cv', north:'N', south:'S', east:'E', west:'W', northeast:'NE', northwest:'NW', southeast:'SE', southwest:'SW' };
      const street = p.street.split(/\s+/).map(t => ABBR[t.toLowerCase().replace(/\.$/, '')] || t).join(' ');
      return street + ', ' + p.city + ', ' + p.state + (p.zip ? ' ' + p.zip : '');
    }
    return original;
  }
  let m = trimmed.match(/^(.*?)\s+([A-Za-z]{2})(?:\s+(\d{5})(-\d{4})?)?\s*$/);
  if (!m || !US_STATES.has(m[2].toUpperCase())) {
    const nm = trimmed.match(/^(.*?)\s+(alabama|alaska|arizona|arkansas|california|colorado|connecticut|delaware|district of columbia|florida|georgia|hawaii|idaho|illinois|indiana|iowa|kansas|kentucky|louisiana|maine|maryland|massachusetts|michigan|minnesota|mississippi|missouri|montana|nebraska|nevada|new hampshire|new jersey|new mexico|new york|north carolina|north dakota|ohio|oklahoma|oregon|pennsylvania|rhode island|south carolina|south dakota|tennessee|texas|utah|vermont|virginia|washington|west virginia|wisconsin|wyoming)(?:\s+(\d{5})(-\d{4})?)?\s*$/i);
    if (!nm) return original;
    m = [nm[0], nm[1], STATE_NAMES[nm[2].toLowerCase()], nm[3], nm[4]];
  }
  const tokens = m[1].split(/\s+/).filter(Boolean);
  let suffixIdx = -1;
  for (let i = 0; i < tokens.length; i++) {
    if (STREET_SUFFIXES.has(tokens[i].toLowerCase().replace(/\.$/, ''))) suffixIdx = i;
  }
  if (suffixIdx < 0) return original;
  let streetEnd = suffixIdx;
  /* Post-directional belongs to the street: Ct S, Pl SW, St S. */
  const afterSuffix = tokens[streetEnd + 1];
  if (afterSuffix !== undefined
    && DIRECTIONAL_TOKENS.has(afterSuffix.toLowerCase().replace(/\.$/, ''))) {
    streetEnd += 1;
  }
  const next = tokens[streetEnd + 1];
  if (next !== undefined) {
    if (UNIT_DESIGNATORS.has(next.toLowerCase().replace(/\.$/, ''))
      && tokens[streetEnd + 2] !== undefined) {
      streetEnd += 2;
    } else if (next.charAt(0) === '#' && next.length > 1) {
      streetEnd += 1;
    }
  }
  const streetTokens = tokens.slice(0, streetEnd + 1);
  streetTokens[suffixIdx] = streetTokens[suffixIdx].replace(/\.$/, '');
  const cityTokens = tokens.slice(streetEnd + 1);
  if (!cityTokens.length) return original;
  const zip = m[3] ? m[3] + (m[4] || '') : '';
  return streetTokens.map(titleCaseToken).join(' ')
    + ', ' + cityTokens.map(titleCaseToken).join(' ')
    + ', ' + m[2].toUpperCase() + (zip ? ' ' + zip : '');
}
/* ---------------- request shaping ---------------- */

// Normalizes POST JSON and GET query params into one input shape.
// Caller facts are carried for the baths rescue only (see header).
function parseInput(event) {
  let raw = {};
  if (event.httpMethod === 'POST') {
    try { raw = JSON.parse(event.body || '{}'); } catch (e) { return { error: 'bad_json' }; }
  } else {
    raw = event.queryStringParameters || {};
  }
  const pick = (a, c) => (a !== undefined && a !== null && a !== '' ? a : c);
  return {
    address: String(raw.address || '').trim(),
    beds: numOrNull(raw.beds),
    baths: numOrNull(raw.baths),
    sqft: numOrNull(pick(raw.sqft, raw.sqft_size)),
    yearBuilt: numOrNull(pick(raw.yearBuilt, raw.subject_year_built)),
    propertyType: raw.propertyType || raw.property_type || null,
  };
}

/* ---------------- result cache (Netlify Blobs) ----------------
   One entry per normalized address holding the final response body.
   L1 is a module-level Map (warm-invocation repeats); L2 is Blobs
   (survives cold starts). Any cache failure degrades to a live pull —
   the cache must never break a comp run. */

const _memCache = new Map();
let _blobs = null;
try { _blobs = require('@netlify/blobs'); } catch (e) { _blobs = null; }
let _storeOverride = null; // tests only (see _test)

// Cache version: v11 (Dec 14, 2026 night) distressed-anchor screen
// (2224 W 44th $19,359 ARV off $10-26K giveaways) — v10 bodies can
// hold distressed-anchored picks, orphaned. Earlier: v10 (Dec 10, 2026) fallback $/sqft outlier screen
// (renovated-flip picks $188-$305/sqft vs ~$147 sqft-similar median
// inflated live Ruckle reference ARV to $312,621) — v9 bodies can
// hold those picks, orphaned. Earlier: v9 (Dec 10, 2026) close-match/appraiser fallback
// pick quality tightened (sqft-weighted, 1.7x pool-median outlier
// screen when pool >= 5) — v8 bodies can hold the inflated Ruckle
// fallback picks ($410K/$257K), orphaned. Earlier: v8 (Dec 10, 2026) unknown bed/bath leg no longer
// dead-ends — close-match fallback prices it; v7 bodies can hold the
// bed_bath_unknown/thin verdict, orphaned. Earlier: v7 (Dec 9, 2026 evening) always-LOA appraiser
// fallback + ladder to 15mi/60mo — v6 bodies can hold the no-LOA
// thin verdict (229 Plaza Ave), orphaned so each address re-pulls.
// Earlier: v6 (Dec 9, 2026) land auto-detect (zero-count lot
// records read as Vacant Land; sold-lot-only candidates) — v5 bodies
// can hold a lot priced off house sales, orphaned.
// Earlier: v5 (Dec 9, 2026) appraiser widening (radius/time/
// pool steps + sqft-adjusted widened indication + appraiserEstimate
// label) — v4 bodies hold the un-widened thin verdict (825 0 exact,
// withheld), orphaned so each address re-pulls once under widening.
// Earlier: v4 (Dec 9, 2026) comp pool widened maxResults 10 -> 50
// (Troy: exact bed/bath matches outside the closest 10 never appeared —
// 825 18th Pl SW 0 exact, 1109 8th Ave W 2 exact; filters only changed
// the view of the same 10). Same single upstream request/token; v3
// bodies hold the 10-sale pool, orphaned so each address re-pulls once.
// Earlier: v3 (Dec 8, 2026) adds comps.allSales (all comparable
// sales, exact/starred flags) — v2 bodies lack it, so they are orphaned
// and each address re-pulls once. Earlier: (Dec 5, 2026 — 303 Elizabeth St): bumped v1 -> v2
// because v1 entries predate the bed/bath exact-match screen — a
// cached v1 body can hold the unscreened Dec 2 trio (517 McKinley +
// 1211 Fleming + 1303 Colonial for a 3bd/1ba subject) with no
// bedBathMatch, and the cache serves it verbatim on every hit. v1
// entries are orphaned by the bump; every address re-pulls once
// (~$0.15) and is re-cached under the screen-aware shape.
function cacheKeyFor(normalizedAddress) {
  /* Dec 19 live-15: v15 — v13 bodies can hold outlier-mean indication
     + no solidReasons; key is parcel identity street|city|state so
     ZIP/no-ZIP/comma-ZIP forms of one house share one entry. */
  const p = parseAddress(normalizeAddress(normalizedAddress));
  const id = (p.street && p.city && p.state)
    ? (canonAddrToks(p.street).join(' ') + '|' + p.city + '|' + p.state).toLowerCase().replace(/\s+/g, ' ')
    : String(normalizedAddress || '').trim().toLowerCase().replace(/\s+/g, ' ');
  return 'v16:' + id; /* 0027: v15 bodies predate subjectVerification/auditTrail */
}

function legacyCacheKeyFor(normalizedAddress) { return cacheKeyFor(normalizedAddress).replace(/^v16:/, 'v15:'); }
/* 0027: pre-0025 cached bodies carry no subjectVerification/auditTrail
   and served verbatim 30d — gate collapsed INSUFFICIENT live for every
   house. Derive gate from the cached subject record itself (0 tokens,
   no re-pull): statuses honest from evidence, conflicts shown. */
function backfillGate(body) {
  try {
    if (!body || !body.comps || body.comps.subjectVerification) return body;
    const prop = body.property || {};
    const alts = Array.isArray(prop.sqftAlternates) ? prop.sqftAlternates : [];
    const altSum = alts.reduce((a, x) => a + (Number(x && x.sqft) || 0), 0);
    let disc = prop.sqftDiscrepancy || null;
    if (!disc && prop.sqft && alts.length > 1 && altSum > 0 && Math.abs(altSum - Number(prop.sqft)) / Number(prop.sqft) > 0.20)
      disc = 'largest building ' + prop.sqft + ' sqft vs buildings total ' + altSum + ' sqft (' + alts.map(x => x.sqft).join(' + ') + ') — shown, not corrected';
    const assumed = Array.isArray(body.assumedFacts) ? body.assumedFacts : [];
    const subj = { address: prop.address || body.address || null,
      beds: assumed.includes('beds') ? null : prop.beds,
      baths: assumed.includes('baths') ? null : prop.baths,
      sqft: prop.sqft, sqftAlternates: alts, sqftDiscrepancy: disc,
      sqftSource: prop.sqftSource || null, propertyType: prop.propertyType || '',
      units: prop.units != null ? prop.units : null,
      manufactured: /manufactured|mobile|single ?wide|double ?wide/i.test(String(prop.propertyType || '')) ? true : (prop.propertyType ? false : null),
      assumedBathsValue: assumed.includes('baths') ? prop.baths : null,
      factSource: 'county/feed subject record (cached body; gate derived 0027, no re-pull)',
      retrievedAt: body._cachedAt ? new Date(body._cachedAt).toISOString().slice(0, 10) : new Date().toISOString().slice(0, 10) };
    const ver = subjectVerificationFor(subj);
    const out = Object.assign({}, body, { comps: Object.assign({}, body.comps, { subjectVerification: ver }) });
    if (out.comps.accuracy) out.comps.accuracy = Object.assign({}, out.comps.accuracy, { subjectVerification: ver });
    if (!out.comps.auditTrail) {
      const row = (c, d, r) => ({ disposition: d, address: c.address || null, amount: c.amount != null ? c.amount : null,
        date: c.date || null, distance: c.distance != null ? c.distance : null, beds: c.beds != null ? c.beds : null,
        baths: c.baths != null ? c.baths : null, sqft: c.sqft || null, propertyType: c.propertyType || null,
        units: c.units != null ? c.units : null, source: c.source || 'Realie (cached)',
        verificationStatus: c.solidExact ? 'solid-exact' : (c.exactMatch ? 'exact, guard-failed' : 'not exact'),
        reason: r, effectOnArv: d === 'selected' ? 'in best set — drives indication' : 'excluded — no ARV effect' });
      const sel = (out.comps.best || []).map(c => row(c, 'selected', (c.guardReasons && c.guardReasons.length) ? 'best available — ' + c.guardReasons.join('; ') : 'solid exact — passes every guard'));
      const rej = (out.comps.excluded || []).map(c => row(c, 'rejected', c.reason || 'excluded — see guard reasons'));
      out.comps.auditTrail = { version: 'comp-audit-trail-v1-dec20', at: new Date().toISOString(),
        subject: subj.address, selected: sel, rejected: rej, counts: { selected: sel.length, rejected: rej.length } };
    }
    return out;
  } catch (e) { return body; }
}
function getCacheStore(event) {
  if (_storeOverride) return _storeOverride;
  if (!_blobs) return null;
  try {
    if (typeof _blobs.connectLambda === 'function') _blobs.connectLambda(event);
    return _blobs.getStore(CACHE_STORE);
  } catch (e) {
    return null;
  }
}

async function cacheRead(event, key) {
  if (_memCache.has(key)) {
    const v = _memCache.get(key);
    if (v && v._cachedAt && Date.now() - v._cachedAt > 30 * 864e5) { _memCache.delete(key); return null; }
    return v;
  }
  const s = getCacheStore(event);
  if (!s) return null;
  try {
    const v = await s.get(key, { type: 'json' });
    if (v && v._cachedAt && Date.now() - v._cachedAt > 30 * 864e5) return null; /* 30d TTL */
    if (v && typeof v === 'object') {
      _memCache.set(key, v);
      return v;
    }
  } catch (e) { /* cache is best-effort */ }
  return null;
}

async function cacheWrite(event, key, body) {
  if (body && typeof body === 'object' && !body._cachedAt) body._cachedAt = Date.now();
  _memCache.set(key, body);
  const s = getCacheStore(event);
  if (!s) return;
  try {
    await s.set(key, JSON.stringify(body), { contentType: 'application/json' });
  } catch (e) { /* cache is best-effort */ }
}

/* ---------------- upstream calls ---------------- */

function buildSubjectUrl(street, state) {
  return SUBJECT_URL
    + '?address=' + encodeURIComponent(street)
    + '&state=' + encodeURIComponent(state);
}

const WIDEN_STEPS = [
  { radius: 1, timeFrame: 18, maxResults: 50 },
  { radius: 2, timeFrame: 24, maxResults: 100 },
  { radius: 3, timeFrame: 36, maxResults: 100 },
  { radius: 5, timeFrame: 48, maxResults: 100 },
  { radius: 10, timeFrame: 60, maxResults: 100 },
  { radius: 15, timeFrame: 60, maxResults: 100 },
];
function buildCompsUrl(lat, lon, step) {
  const st = step || WIDEN_STEPS[0];
  return COMPS_URL
    + '?latitude=' + encodeURIComponent(lat)
    + '&longitude=' + encodeURIComponent(lon)
    + '&radius=' + st.radius + '&timeFrame=' + st.timeFrame
    + '&maxResults=' + st.maxResults + '&full=true';
}

// One upstream GET with its own timeout. Returns { status, ok, data };
// data is the parsed JSON body or null. Throws only on network /
// timeout failure (the handler maps that to upstream_failed).
async function callUpstream(url, apiKey, budgetMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(1500, Math.min(TIMEOUT_MS, budgetMs == null ? TIMEOUT_MS : budgetMs)));
  try {
    const res = await fetch(url, {
      method: 'GET',
      signal: controller.signal,
      headers: {
        'Authorization': apiKey,
        'Accept': 'application/json',
      },
    });
    const raw = await res.text().catch(() => '');
    let data = null;
    try { data = JSON.parse(raw); } catch (e) { /* mapped by status below */ }
    return { status: res.status, ok: res.ok, data };
  } finally {
    clearTimeout(timer);
  }
}

// Status-driven error mapping; upstream bodies are never forwarded.
function mapUpstreamError(status, data) {
  // Dec 12, 2026 (5611 Stantonsburg Rd): Realie 403 overage_limit_exceeded
  // = spending cap hit, NOT a bad key and NOT a missing house. Surface it
  // as credits_exhausted so the page says feed-capped + Gemini fallback
  // instead of the false "No property record found".
  const code = data && data.error && data.error.code;
  /* Dec 12 polish: live screen still said "(invalid_key)" — Realie's
     cap body does not always nest the code at error.code (string error,
     message-only, detail fields). Scan the whole body for cap wording
     before ever calling a 403 a bad key. */
  const blob = JSON.stringify(data || {}).toLowerCase();
  if (code === 'overage_limit_exceeded' || /overage|spending cap|spend cap|limit exceeded|quota|insufficient credits|out of credits|billing period/.test(blob)) return { statusCode: 402, body: { error: 'credits_exhausted', code: code || 'overage_limit_exceeded' } };
  if (status === 402) return { statusCode: 402, body: { error: 'credits_exhausted' } };
  if (status === 401 || status === 403) return { statusCode: 403, body: { error: 'invalid_key' } };
  if (status === 404) return { statusCode: 404, body: { error: 'not_found' } };
  if (status === 400) return { statusCode: 400, body: { error: 'bad_input' } };
  if (status === 422) return { statusCode: 422, body: { error: 'validation_failed' } };
  return { statusCode: 502, body: { error: 'upstream_error' } };
}

/* ---------------- subject mapping: Realie property -> dashboard shape ---------------- */

// Bath total from a rooms/building pair: full + 0.5 * half. A total of
// exactly 0 is NOT a fact (see the header's baths quirk) — it returns
// null so the audit marks baths missing and the rescue can apply.
function bathTotal(rooms, building) {
  const full = numOrNull(rooms && rooms.fullBathCount != null ? rooms.fullBathCount
    : (building ? building.fullBathrooms : null));
  const half = numOrNull(rooms && rooms.halfBathCount != null ? rooms.halfBathCount
    : (building ? building.halfBathrooms : null));
  if (full == null && half == null) {
    const bc = numOrNull(rooms && rooms.bathCount);
    return bc != null && bc > 0 ? bc : null;
  }
  const total = (full || 0) + 0.5 * (half || 0);
  return total > 0 ? total : null;
}

// Human property-type label from Realie's classification. Only the
// distinctions Realie itself states are mapped; anything else stays
// blank rather than invented.
function realiePropertyType(p) {
  const pc = (p && p.propertyClassification) || {};
  if (pc.condo) return 'Condo';
  if (pc.residential) {
    const units = numOrNull(p.generalInformation && p.generalInformation.numberOfUnits);
    return units != null && units > 1 ? 'Multi-Family' : 'Single Family';
  }
  // Vacant lot (Dec 9, 2026 — 317 Pleasant Valley Dr): Realie carries
  // residential:false, numberOfBuildings:0, bed/bath counts of 0 and
  // real land area. That IS a lot — name it so every downstream screen
  // (gate, analyze, widening, both frontends) auto-detects land with
  // no manual switch.
  const buildings = numOrNull(p.generalInformation && p.generalInformation.numberOfBuildings);
  const landArea = numOrNull(p.landInformation && p.landInformation.totalLandArea);
  if (buildings === 0 && landArea != null && landArea > 0) return 'Vacant Land';
  return '';
}

// Most recent PRICED sale in the subject's sales history. Nominal /
// $0 transfers (deeds into trusts, foreclosure shuffles) are not the
// last sale a buyer means; when no priced sale exists both stay null.
function lastPricedSale(p) {
  const hist = Array.isArray(p && p.salesHistory) ? p.salesHistory : [];
  const priced = hist
    .filter(s => s && numOrNull(s.salePrice) > 0 && isoDateOf(s.saleDate))
    .sort((a, b) => String(b.saleDate).localeCompare(String(a.saleDate)));
  if (!priced.length) return { amount: null, date: null };
  return { amount: numOrNull(priced[0].salePrice), date: isoDateOf(priced[0].saleDate) };
}

// Maps data.property into the dashboard property block (the exact key
// set the Comps page consumes from data-api) plus the engine subject
// and the field-audit inputs. input carries caller facts for the
// beds/baths rescue (Dec 5, 2026 — 303 Elizabeth St: the tab passes
// beds via factParams, but only baths was ever rescued — a beds gap
// skipped the screen even when the caller knew the count).
function mapRealieSubject(p, input, fallbackAddress) {
  /* Dec 10, 2026 (303 Elizabeth 3bd/1,152 vs 2bd/936): buildings[0]
     trusts upstream array order — a parcel with a main house + an
     outbuilding could price off whichever came first. The subject
     building is deterministically the largest living area. */
  const building = ((p.buildingInformation && Array.isArray(p.buildingInformation.buildings))
    ? p.buildingInformation.buildings.slice().sort((a, b) =>
        (numOrNull(b && b.livingArea) || 0) - (numOrNull(a && a.livingArea) || 0))[0]
    : null) || {};
  const rooms = p.roomInformation || {};
  const owner = (p.propertyIdentification && p.propertyIdentification.currentOwner) || {};
  const loc = p.propertyLocation || {};
  const coords = p.coordinates || {};
  const tax = p.taxInformation || {};
  const val = p.valuationInformation || {};
  const land = p.landInformation || {};
  const mortgages = Array.isArray(p.mortgages) ? p.mortgages : [];

  let beds = numOrNull(rooms.bedCount != null ? rooms.bedCount : building.totalBedrooms);
  if (beds != null && beds <= 0) beds = null; // 0 = not on record, same as baths
  let baths = bathTotal(rooms, building);
  let bathsFromExisting = false;
  let bedsFromExisting = false;
  const realieGaps = [];
  if (baths == null) {
    realieGaps.push('baths');
    if (input && input.baths != null) {
      baths = input.baths;
      bathsFromExisting = true;
    }
  }
  if (beds == null) {
    realieGaps.push('beds');
    if (input && input.beds != null) {
      beds = input.beds;
      bedsFromExisting = true;
    }
  }
  const buildingAreas=((p.buildingInformation&&Array.isArray(p.buildingInformation.buildings))?p.buildingInformation.buildings:[]).map(b=>numOrNull(b&&b.livingArea)).filter(v=>v>0);
  const unitCount=numOrNull(p.generalInformation&&p.generalInformation.numberOfUnits);
  /* Dec 19 root-fix (Hillside 754 vs 1,272): multiple buildings are
     units/outbuildings, NOT disagreeing sources. Multi-unit subject
     sqft = TOTAL living area (comp sqft is total); single-family =
     largest building (outbuilding excluded). No false discrepancy. */
  const _isCondoUnit=!!(p.propertyClassification&&p.propertyClassification.condo); const sqft=(!_isCondoUnit&&unitCount>1&&buildingAreas.length>1)?buildingAreas.reduce((a,b)=>a+b,0):numOrNull(building.livingArea); /* condo: unit living area only, never whole-building sum (sel0) */
  const sqftAlternates=buildingAreas.map((v,i)=>({source:'county building livingArea #'+(i+1),sqft:v}));
  const sqftDiscrepancy=null;
  /* County cross-check, real sub-sources: roomInformation vs building
     totals. Both present + disagree = county mismatch guard fires. */
  const countyBeds=(rooms.bedCount!=null&&building.totalBedrooms!=null)?numOrNull(building.totalBedrooms):null;
  const countyBaths=(rooms.fullBathCount!=null&&building.fullBathrooms!=null)?((numOrNull(building.fullBathrooms)||0)+0.5*(numOrNull(building.halfBathrooms)||0))||null:null;
  const yearBuilt = numOrNull(building.actualYearBuilt != null
    ? building.actualYearBuilt : building.effectiveYearBuilt);
  const propertyType = realiePropertyType(p);
  const sale = lastPricedSale(p);
  const lat = numOrNull(coords.latitude != null ? coords.latitude : p.latitude);
  const lon = numOrNull(coords.longitude != null ? coords.longitude : p.longitude);
  const freeAndClear = mortgages.length === 0;
  const m0 = mortgages[0] || null;

  const flags = [];
  const absentee = owner.ownerOccupied === false ? true
    : (owner.ownerOccupied === true ? false : null);
  if (absentee) flags.push('absentee_owner');
  if (freeAndClear) flags.push('free_and_clear');
  else flags.push('mortgage_on_record');
  if (sale.date) {
    const sp = isoToParts(sale.date);
    if (sp && monthsBetween(sp, todayParts()) >= 120) flags.push('long_term_owner');
  }
  if (owner.ownerName2) flags.push('two_owners_on_record');

  const fullAddress = loc.addressFull || fallbackAddress || '';
  /* Dec 8, 2026 (825 18th Pl SW Property Detail): the detail view needs
     city/state/zip/county + a composed mailing address — Realie carries
     them split (propertyLocation / currentOwner.ownerStreet…), and
     dropping them rendered the detail header as just "1 unit" with
     blank owner lines even though the record was found. */
  const mailing = owner.ownerFullAddress
    || ([owner.ownerStreet, owner.ownerCity, owner.ownerState].filter(Boolean).join(', ')
      + (owner.ownerZipCode ? ' ' + owner.ownerZipCode : '')).trim()
    || null;
  const saleHistory = (Array.isArray(p.salesHistory) ? p.salesHistory : [])
    .filter((s) => s && numOrNull(s.salePrice) != null)
    .map((s) => ({ date: isoDateOf(s.saleDate), amount: numOrNull(s.salePrice),
      seller: s.grantor || null, buyer: (s.grantee && s.grantee.length > 1) ? s.grantee : null }));
  const property = {
    owner1: owner.ownerName || null,
    owner2: owner.ownerName2 || null,
    mailingAddress: mailing,
    city: loc.city || (p.propertyIdentification && p.propertyIdentification.city) || null,
    state: loc.state || (p.propertyIdentification && p.propertyIdentification.state) || null,
    zipCode: loc.zipCode || null,
    county: loc.county || (p.propertyIdentification && p.propertyIdentification.county) ||
      ({'indianapolis-in':'MARION','jacksonville-fl':'DUVAL','birmingham-al':'JEFFERSON','washington-nc':'BEAUFORT','aurora-nc':'BEAUFORT','plantation-fl':'BROWARD','waterbury-ct':'NEW HAVEN','cleveland-oh':'CUYAHOGA','kansas-city-mo':'JACKSON','middletown-ct':'MIDDLESEX','greenville-nc':'PITT','kinston-nc':'LENOIR'}[String(loc.city || (p.propertyIdentification && p.propertyIdentification.city) || '').trim().toLowerCase().replace(/[^a-z]+/g,'-') + '-' + String(loc.state || (p.propertyIdentification && p.propertyIdentification.state) || '').trim().toLowerCase()] || null), /* county missing on feed record: known-market county only, never guessed elsewhere */
    units: numOrNull(p.generalInformation && p.generalInformation.numberOfUnits) || null,
    stories: numOrNull(building.stories),
    garage: building.garage === true ? 'Yes' : (building.garage === false ? 'No' : null),
    pool: building.pool === true ? 'Yes' : (building.pool === false ? 'No' : null),
    saleHistory: saleHistory.length ? saleHistory : null,
    assessedYear: numOrNull(val.assessmentYear != null ? val.assessmentYear : val.marketValueYear),
    absentee,
    apn: p.parcelId || null,
    legalDescription: (p.legalInformation && p.legalInformation.legalDescription) || null,
    zoning: (p.zoningInfo && p.zoningInfo.zoningCode) || null,
    propertyType: propertyType || null,
    beds,
    baths,
    sqft,
    sqftSource: sqft?'county building livingArea (largest building)':null,
    sqftAlternates,
    sqftDiscrepancy,
    yearBuilt,
    lotSqft: numOrNull(land.totalLandArea),
    lotAcres: land.acres != null ? Math.round(Number(land.acres) * 1000) / 1000 : null,
    latitude: lat,
    longitude: lon,
    lastSaleAmount: sale.amount,
    lastSaleDate: sale.date,
    assessedValue: numOrNull(val.totalAssessedValue),
    marketValue: numOrNull(val.totalMarketValue),
    taxAmount: numOrNull(tax.taxAmount),
    taxYear: numOrNull(tax.taxYear),
    freeAndClear,
    mortgage: freeAndClear || !m0 ? null : {
      lender: m0.lender || null,
      amount: numOrNull(m0.amount),
      loanType: null,
      termMonths: m0.term != null && String(m0.termUnit || '').toLowerCase().startsWith('month')
        ? numOrNull(m0.term) : null,
      dueDate: isoDateOf(m0.dueDate),
      recordedDate: isoDateOf(m0.recordingDate),
    },
    flags,
    address: fullAddress,
  };
  const subject = {
    address: fullAddress,
    beds,
    baths,
    sqft,
    sqftSource: sqft?((!_isCondoUnit&&unitCount>1&&buildingAreas.length>1)?'county buildings total living area ('+unitCount+' units)':'county building livingArea (largest building)'):null,
    sqftAlternates,
    sqftDiscrepancy,
    countyBeds, countyBaths, units: unitCount || null,
    manufactured: (p.propertyClassification && (p.propertyClassification.manufactured || p.propertyClassification.mobileHome)) ? true : (propertyType ? false : null),
    factSource: 'county building/room record via comp feed', retrievedAt: new Date().toISOString().slice(0,10),
    yearBuilt,
    propertyType: propertyType || '',
    lotSqft: numOrNull(land.totalLandArea),
    lotAcres: land.acres != null ? Number(land.acres) : null,
    marketValue: numOrNull(val.totalMarketValue),
    zoning: (p.zoningInfo && p.zoningInfo.zoningCode) || null,
  };
  return { property, subject, bathsFromExisting, bedsFromExisting, realieGaps, lat, lon };
}

/* ---------------- field audit (Troy's rule) ---------------- */

const AUDIT_FIELDS = [
  ['beds', 'Beds'],
  ['baths', 'Baths'],
  ['sqft', 'Sq ft'],
  ['yearBuilt', 'Year built'],
  ['propertyType', 'Type'],
  ['apn', 'APN'],
  ['legalDescription', 'Legal description'],
  ['owner', 'Owner'],
  ['lastSale', 'Last sale'],
];

function buildFieldAudit(property, bathsFromExisting, bedsFromExisting) {
  const present = {
    beds: property.beds != null,
    baths: property.baths != null,
    sqft: property.sqft != null,
    yearBuilt: property.yearBuilt != null,
    propertyType: !!property.propertyType,
    apn: !!property.apn,
    legalDescription: !!property.legalDescription,
    owner: !!property.owner1,
    lastSale: property.lastSaleAmount != null && !!property.lastSaleDate,
  };
  const audit = {};
  const missingFields = [];
  for (const [key, label] of AUDIT_FIELDS) {
    if (key === 'baths' && bathsFromExisting) {
      audit.baths = 'from-existing-record';
      continue;
    }
    if (key === 'beds' && bedsFromExisting) {
      audit.beds = 'from-existing-record';
      continue;
    }
    audit[key] = present[key] ? 'ok' : 'missing';
    if (!present[key]) missingFields.push(label);
  }
  return { audit, missingFields };
}

/* ---------------- comp mapping: Realie comparable -> engine row ---------------- */

// The sale that makes a row a comp is the salesHistory entry whose
// date AND price match the transfer (the history also carries older
// sales, whose flags describe THOSE sales, not this one). Realie
// flags the matching entry when the sale was distressed
// (distressedSale: true) or non-arm's-length (armsLength: false).
// A field absent on the matching entry means not flagged.
function saleFlagsFor(c, amount, date) {
  const nested = (c && c.property) || {};
  const hist = Array.isArray(nested.salesHistory) ? nested.salesHistory : [];
  if (amount == null || !date) return [];
  const entry = hist.find(s => s && isoDateOf(s.saleDate) === date && numOrNull(s.salePrice) === amount);
  if (!entry) return [];
  const flags = [];
  if (entry.distressedSale === true) flags.push('distressedSale: true');
  if (entry.armsLength === false) flags.push('armsLength: false');
  return flags;
}

function mapRealieComp(c, subjLat, subjLon) {
  const nested = (c && c.property) || {};
  const nLoc = nested.propertyLocation || {};
  const nRooms = nested.roomInformation || {};
  const nBuilding = (nested.buildingInformation && Array.isArray(nested.buildingInformation.buildings)
    && nested.buildingInformation.buildings[0]) || {};
  const amount = numOrNull(c && c.transferPrice);
  const sqft = numOrNull((c && c.realieSquareFootage) != null
    ? c.realieSquareFootage : nBuilding.livingArea);
  const date = isoDateOf(c && c.transferDateObject);
  const lat = numOrNull(c && c.latitude);
  const lon = numOrNull(c && c.longitude);
  const dist = haversineMiles(subjLat, subjLon, lat, lon);
  let baths = numOrNull(c && c.totalBathrooms);
  if (baths == null) {
    const bt = bathTotal(nRooms, nBuilding);
    if (bt != null) baths = bt;
  }
  const address = nLoc.addressFull
    || [c && c.address, c && c.city, c && c.state].filter(Boolean).join(', ');
  return {
    address,
    amount: amount != null && amount > 0 ? amount : null,
    date,
    dateParts: isoToParts(date),
    ppsf: amount && sqft ? amount / sqft : null,
    sqft,
    beds: numOrNull((c && c.totalBedrooms) != null ? c.totalBedrooms : nRooms.bedCount),
    baths,
    distance: dist != null ? Math.round(dist * 100) / 100 : 99,
    latitude: lat,
    longitude: lon,
    similarityScore: null,
    apn: (c && c.parcelId) || nested.parcelId || null,
    legalDescription: (nested.legalInformation && nested.legalInformation.legalDescription) || null,
    saleFlags: saleFlagsFor(c, amount, date),
    lotAcres: nested.landInformation && nested.landInformation.acres != null
      ? Number(nested.landInformation.acres) : null,
    buildings: numOrNull(nested.generalInformation && nested.generalInformation.numberOfBuildings),
    marketValue: numOrNull(nested.valuationInformation && nested.valuationInformation.totalMarketValue),
    zoning: (nested.zoningInfo && nested.zoningInfo.zoningCode) || null,
    propertyType: realiePropertyType(nested) || null,
  };
}

// A count (beds/baths) is missing when it is absent, blank, or zero —
// a 0-bedroom / 0-bathroom house does not exist in this feed; 0 is the
// feed's way of saying "not on record" (see the baths quirk above).
function isMissingCount(v) {
  return v === null || v === undefined || v === '' || Number(v) <= 0 || isNaN(Number(v));
}

// "2bd/1ba" for exclusion reasons and shortfall messages. A missing
// count renders as "—" so the reason names what was (not) matched.
function bedBathLabel(beds, baths) {
  const b = isMissingCount(beds) ? '—' : String(Number(beds));
  const ba = isMissingCount(baths) ? '—' : String(Number(baths));
  return b + 'bd/' + ba + 'ba';
}

// Lot detection for the bed/bath gate: a parcel with land but no
// building facts at all reads as a lot. A house record that is merely
// missing beds/baths but HAS a living area is not a lot — the gate
// fires on it. The caller-supplied property type (lead / provider
// record) is the disambiguator when the feed's own type is blank.
function isLotForBedBathGate(property, subject, input) {
  const typeStr = String((subject && subject.propertyType) || '')
    + ' ' + String((input && input.propertyType) || '');
  if (/vacant/i.test(typeStr)) return true;
  if (/land/i.test(typeStr) && isMissingCount(subject.beds) && isMissingCount(subject.baths)) return true;
  // The mapped subject carries lotSqft; the raw record carries it as
  // landInformation.totalLandArea. Either one proves land with no
  // building facts at all.
  const lotSqft = (subject && subject.lotSqft != null) ? Number(subject.lotSqft)
    : (property && property.landInformation && property.landInformation.totalLandArea != null
      ? Number(property.landInformation.totalLandArea) : null);
  const noBuilding = (subject.sqft == null || Number(subject.sqft) <= 0)
    && isMissingCount(subject.beds) && isMissingCount(subject.baths);
  if (noBuilding && lotSqft != null && lotSqft > 0) return true;
  return false;
}

/* ---------------- comp filter + scoring (same engine as the previous feeds) ----------------
   Nominal transfers out, median outliers excluded in both directions
   with logged reasons, similarity scoring, hard similarity rules,
   deterministic best-3, plain confidence label. Realie rows are
   recorded sales it selected against the radius/timeframe we sent;
   the amount/outlier filters below are what guard the set. Two
   Realie-only screens sit on top (Nov 19, 2026 ARV accuracy lock):
   transfers Realie itself flags distressed / non-arm's-length are
   excluded before every other screen, and fact-less comps (no sqft
   and no beds) cannot anchor the best-3 while factual candidates
   survive. */

// A comp is fact-less when Realie carries neither a living area nor
// a bed count for the parcel (both missing/zero) — e.g. a land-only
// parcel record with a real sale price but no building facts.
function isFactLessComp(c) {
  return !(Number(c && c.sqft) > 0) && !(Number(c && c.beds) > 0);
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
/* Dec 10, 2026 — context outlier/duplicate screen (Troy's screen:
   a $9.05M sale and five $1.993M copies sitting under a $63,833
   exact ARV). MATH IS UNTOUCHED: best/candidates/indication never
   pass through here. Context only:
   - absurd amount: a context sale over 4x the reference median
     (exact candidates when there are 3+, else all priced sales) is a
     portfolio/bundled/commercial transfer, not neighborhood context
     — dropped from display. Legit upper-pocket sales (2.5-4x) stay.
   - bundled duplicates: 3+ context sales with the identical amount
     AND date are one portfolio sale repeated per parcel — the
     closest one stays, the copies go.
   - same address+amount+date repeats collapse (normalized address). */
function contextReferenceMedian(res) {
  const cand = (res.candidates || []).concat(res.best || []).filter(c => c && c.amount);
  const seen = new Set(); const uniq = [];
  for (const c of cand) { if (!seen.has(c)) { seen.add(c); uniq.push(c); } }
  if (uniq.length >= 3) return median(uniq.map(c => c.amount));
  const all = uniq.concat((res.excluded || []).map(e => e && e.comp).filter(c => c && c.amount));
  return all.length ? median(all.map(c => c.amount)) : null;
}
function screenContextRows(rows, refMed, isProtected) {
  const bundleCount = {};
  for (const r of rows) {
    if (isProtected(r) || !r.amount || !r.date) continue;
    const k = r.amount + '|' + r.date;
    bundleCount[k] = (bundleCount[k] || 0) + 1;
  }
  const bundleKept = {};
  const seenAddr = new Set();
  const dist = r => (r.distance == null || Number(r.distance) >= 99) ? Infinity : Number(r.distance);
  const ordered = rows.slice().sort((a, b) => dist(a) - dist(b));
  const keep = new Set();
  for (const r of ordered) {
    if (isProtected(r)) { keep.add(r); continue; }
    if (refMed && r.amount && r.amount > 4 * refMed) continue;
    const addrKey = String(r.address || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
      + '|' + (r.amount == null ? '' : r.amount) + '|' + (r.date || '');
    if (seenAddr.has(addrKey)) continue;
    seenAddr.add(addrKey);
    if (r.amount && r.date) {
      const k = r.amount + '|' + r.date;
      if (bundleCount[k] >= 3) {
        if (bundleKept[k]) continue;
        bundleKept[k] = true;
      }
    }
    keep.add(r);
  }
  return rows.filter(r => keep.has(r));
}
/* Cached v10 bodies were shaped before this screen — screen them on
   read instead of bumping the cache and re-spending a pull per
   address. Best/indication untouched. */
function screenCachedComps(body) {
  try {
    const c = body && body.comps;
    if (!c || !Array.isArray(c.allSales)) return body;
    const best = (c.best || []).filter(x => x && x.amount);
    const ref = best.length >= 3 ? median(best.map(x => x.amount))
      : (c.allSales.filter(x => x.amount).length ? median(c.allSales.filter(x => x.amount).map(x => x.amount)) : null);
    const prot = r => !!(r.starred || r.inBest || r.disposition === 'best' || r.disposition === 'exact' || r.disposition === 'fallback');
    const out = Object.assign({}, body, { comps: Object.assign({}, c) });
    out.comps.allSales = screenContextRows(c.allSales, ref, prot);
    if (Array.isArray(c.excluded)) out.comps.excluded = screenContextRows(c.excluded, ref, r => /flagged transfer/.test(String(r.reason || '')));
    if (Array.isArray(c.upperPocket)) out.comps.upperPocket = screenContextRows(c.upperPocket, ref, () => false);
    return out;
  } catch (e) { return body; }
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
  const screened = screenContextRows(out, contextReferenceMedian(res),
    r => !!(r.starred || r.disposition === 'exact' || r.disposition === 'fallback'));
  screened.sort((a, b) => (dist(a) - dist(b)) || ((b.starred ? 1 : 0) - (a.starred ? 1 : 0)) ||
    ((b.exactMatch ? 1 : 0) - (a.exactMatch ? 1 : 0)) ||
    ((a.amount || 0) - (b.amount || 0)) || String(a.address).localeCompare(String(b.address)));
  return screened;
}

// Area median $/sqft: every priced factual sale in the pool (any
// bed/bath), so a distressed exact subset cannot drag the
// reference down and legitimize itself.
function areaMedianPpsf(comps) {
  const vals = (comps || []).filter(c => c && c.amount >= 5000 && c.ppsf > 0 && !isFactLessComp(c)
    && !(Array.isArray(c.saleFlags) && c.saleFlags.length)).map(c => c.ppsf);
  return vals.length >= 5 ? median(vals) : null;
}
function distressedReason(c, areaMedPpsf, isVacant) {
  if (isVacant || !c || !c.amount) return null;
  if (c.amount <= 10000 && Number(c.sqft) > 500) {
    return 'distressed/giveaway sale ($' + fmtInt(c.amount) + ' on ' + fmtInt(c.sqft)
      + ' sqft) — as-is context only, never anchors ARV';
  }
  if (areaMedPpsf && c.ppsf > 0 && c.ppsf < 0.5 * areaMedPpsf) {
    return 'distressed/low-tail sale ($' + Math.round(c.ppsf) + '/sqft vs area median $'
      + Math.round(areaMedPpsf) + '/sqft) — as-is context only, never anchors ARV';
  }
  return null;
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
  const assumedBaths = false; /* Rule 4: baths come from county records or are marked unknown, never inferred. */
  const bathsUnknown = cls !== 'vacant' && (subj.bathsAssumed === true || isMissingCount(subj.baths));
  const sqftConflict = evaluateSqftConflict(subj);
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
    if (status === 'missing' || status === 'unknown') missing.push(name);
    if (status === 'assumed') assumed.push(name);
  }
  // beds
  if (isMissingCount(subj.beds)) field('beds', null, cls === 'vacant' ? 'verified' : 'missing', src('beds'), cls === 'vacant' ? 'lot — no beds' : 'beds not on record');
  else if (subj.countyBeds && Number(subj.countyBeds) !== Number(subj.beds)) field('beds', Number(subj.beds), 'conflicting', src('beds'), 'county beds ' + subj.countyBeds + ' vs subject ' + subj.beds + ' — shown, not corrected');
  else field('beds', Number(subj.beds), 'verified', src('beds'));
  // baths (Rule 4: county records or unknown, never inferred)
  if (cls === 'vacant') field('baths', null, 'verified', src('baths'), 'lot — no baths');
  else if (subj.countyBaths && Number(subj.countyBaths) > 0 && isMissingCount(subj.baths)) field('baths', Number(subj.countyBaths), 'verified', 'county record');
  else if (bathsUnknown) field('baths', null, 'unknown', src('baths'), 'baths unknown — must come from county records, never inferred');
  else if (subj.countyBaths && Number(subj.countyBaths) !== Number(subj.baths)) field('baths', Number(subj.baths), 'conflicting', src('baths'), 'county baths ' + subj.countyBaths + ' vs subject ' + subj.baths + ' — shown, not corrected');
  else field('baths', Number(subj.baths), 'verified', src('baths'));
  // sqft (Rule 2: largest discrepancy forces manual review / quarantine, no averaging)
  if (!subj.sqft && !sqftConflict.hasConflict) field('sqft', null, cls === 'vacant' ? 'verified' : 'missing', src('sqft'), cls === 'vacant' ? 'lot — acreage prices land' : 'living sqft not on record');
  else if (sqftConflict.hasConflict) field('sqft', subj.sqft != null ? Number(subj.sqft) : null, 'conflicting', subj.sqftSource || src('sqft'), sqftConflict.reason);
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

function analyzeComps(subj, comps, today, opts) {
  opts = opts || {};
  today = today || todayParts();
  const excluded = [];
  const candidates = [];
  const priced = comps.filter(c => c.amount);
  for(const c of comps) if(!c.dateParts&&c.date)c.dateParts=isoToParts(c.date);
  subj = sanitizeAssumedFields(subj || {});
  const isVacant = String((subj && subj.propertyType) || '').toUpperCase().includes('VACANT');
  const subjectVerification = subjectVerificationFor(subj, today); /* Phase 2: gate BEFORE scoring */
  /* Rule 1: Quarantined properties produce NO ARV — flag and stop, never guess. */
  if (isQuarantined(subjectVerification, subj)) {
    const qResult = {
      candidates: [], best: [], excluded, upperPocket: [], asIsAnchor: null, distressedContext: [],
      indication: null, indicationMethod: null, indicationNote: null,
      rangeLow: null, rangeHigh: null, ppsfCheck: null,
      quarantined: true, quarantineHold: true, manualReviewRequired: true,
      confidence: 'LOW',
      confidenceText: 'QUARANTINED — no ARV produced (' + subjectVerification.reasons.join('; ') + '). Flagged for manual review; never guessed.',
      basis: 'QUARANTINED — no ARV produced; flag and stop, never guess.',
      subjectVerification,
      bedBathMatch: { exactCount: 0, shortfall: true, message: 'QUARANTINED — no ARV produced' },
      accuracy: { subjectVerification, solidEligible: false, quarantined: true },
      solidExactCount: 0,
      areaMedianPpsf: null,
    };
    qResult.auditTrail = buildCompAuditTrail(qResult, subj);
    return qResult;
  }
  /* Rule 3: PPSF sanity band rejects outlier comps BEFORE candidate scoring and ARV math. */
  const _ppsfBand = ppsfSanityBand(comps, { isVacant });
  const _ppsfRejectedMap = new Map(_ppsfBand.rejected.map(x => [x.comp, x.reason]));
  // Dec 9, 2026 (pool widened to 50): the outlier median must come from
  // the EXACT bed/bath pool when the subject legs are known — with 50
  // sales the non-exact majority (bigger houses) would set the median
  // and could screen out true exact matches as outliers. Lots/unknown
  // subject keep the all-priced median (unchanged behavior).
  const exactPriced = (!isVacant && subj && (!isMissingCount(subj.beds) || !isMissingCount(subj.baths)))
    ? priced.filter(c => exactBedBathFor(subj, c, isVacant) === true) : [];
  const areaMedPpsf = isVacant ? null : areaMedianPpsf(comps);
  for (const c of comps) c.distressedReason = distressedReason(c, areaMedPpsf, isVacant);
  const retailExact = exactPriced.filter(c => !c.distressedReason);
  const medPool = retailExact.length >= 3 ? retailExact
    : (exactPriced.length >= 3 ? exactPriced : priced);
  const med = medPool.length ? median(medPool.map(c => c.amount)) : null;

  for (const c of comps) {
    c.exactBedBath = exactBedBathFor(subj, c, isVacant);
    if (Array.isArray(c.saleFlags) && c.saleFlags.length) {
      excluded.push({ comp: c, reason: `flagged transfer (${c.saleFlags.join(' + ')}) — distressed/non-arm's-length sale per Realie sales history, not arm's-length sales evidence` });
      continue;
    }
    if (!c.amount || c.amount < 5000) {
      excluded.push({ comp: c, reason: 'nominal/zero-amount transfer — not sales evidence' });
      continue;
    }
    const _cSqftConflict = evaluateSqftConflict(c);
    if (_cSqftConflict.hasConflict) {
      excluded.push({ comp: c, reason: _cSqftConflict.reason + ' — comp killed, never averaged' });
      continue;
    }
    if (_ppsfRejectedMap.has(c)) {
      excluded.push({ comp: c, reason: _ppsfRejectedMap.get(c) });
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
    // LAND MODE (Dec 9, 2026 — 317 Pleasant Valley Dr): a vacant-lot
    // subject is priced ONLY off sold-lot sales. House sales are
    // context, never math. Lot sales that cannot price this lot are
    // excluded with the reason named: acreage more than 4x (or under
    // 1/4) the subject, or a price over 3x the comp's own county
    // market value (house+lot package / new-build sale whose building
    // is not on the record yet — e.g. 695 Norfolk Dr $355,000 on a
    // 0.37-acre lot the county values at $58,400).
    if (isVacant) {
      const isLotComp = c.buildings === 0 || isFactLessComp(c);
      if (!isLotComp) {
        excluded.push({ comp: c, reason: 'house sale — vacant-lot subject, context only, not used in land math' });
        continue;
      }
      const subjAc = subj && subj.lotAcres != null ? Number(subj.lotAcres) : null;
      const compAc = c.lotAcres != null ? Number(c.lotAcres) : null;
      if (subjAc > 0 && compAc > 0 && (compAc > 4 * subjAc || compAc < subjAc / 4)) {
        excluded.push({ comp: c, reason: 'lot sale acreage ' + compAc.toFixed(2) + ' ac vs subject ' + subjAc.toFixed(2) + ' ac — not comparable land, context only' });
        continue;
      }
      if (/^R/i.test(String(subj && subj.zoning || '')) && /^[BCIM]/i.test(String(c.zoning || ''))) {
        excluded.push({ comp: c, reason: 'lot sale zoning ' + c.zoning + ' vs subject ' + subj.zoning + ' — commercial/industrial land, not residential lot evidence' });
        continue;
      }
      if (c.marketValue > 0 && c.amount > 3 * c.marketValue) {
        excluded.push({ comp: c, reason: 'lot sale $' + fmtInt(c.amount) + ' is over 3x its county market value $' + fmtInt(c.marketValue) + ' — likely house+lot package, not land evidence' });
        continue;
      }
      candidates.push(c);
      continue;
    }
    // BED/BATH EXACT MATCH (Dec 5, 2026, Troy's hard lock): a comp
    // must match the subject EXACTLY on beds AND baths. A leg the
    // subject record doesn't carry is skipped; a leg the comp doesn't
    // carry can't be verified, so the comp is excluded as
    // unverifiable — never silently substituted. Lots skip this
    // screen entirely (no beds/baths to match).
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
      excluded.push({ comp: c, reason: `outlier above pocket (>$${fmtInt(2.5 * med)} = 2.5x median) — likely bundled/new-build sale, kept as upper-pocket note` });
      continue;
    }
    if (med && c.amount < 0.6 * med
        && medPool.filter(x => x.amount && x.amount >= 0.6 * med).length >= 3) {
      excluded.push({ comp: c, reason: `low outlier (<$${fmtInt(0.6 * med)} = 0.6x median) — distressed/low-tail sale, flagged as as-is anchor evidence, not averaged` });
      continue;
    }
    candidates.push(c);
  }

  const candMed = candidates.length ? median(candidates.map(c => c.amount)) : null;

  if (candidates.length === 2) {
    const sorted = [...candidates].sort((a, b) => a.amount - b.amount);
    if (sorted[0].amount < 0.6 * sorted[1].amount) sorted[0].thinLowOutlier = true;
  }

  for (const c of candidates) {
    let score = 0;
    const dev = [];
    score += c.distance * 10;
    if (c.distance >= 99) dev.push('distance unknown');
    else if (c.distance > 1) dev.push(`${c.distance.toFixed(2)} mi (>1 mi rule)`);
    if (candMed && Math.abs(c.amount - candMed) / candMed <= 0.20) {
      score -= 3; // price sits inside the pocket cluster
    }
    if (c.dateParts) {
      const m = monthsBetween(c.dateParts, today);
      score += Math.min(m, 12) * 0.3 + Math.max(0, m - 12) * 0.6;
      if (m > 12) dev.push(`sold ${m} mo ago (>12 mo rule)`);
    } else {
      score += 12;
      dev.push('no sale date');
    }
    const ss = subj ? subj.sqft : null;
    const cs = c.sqft;
    if (ss && cs) {
      if (Math.abs(cs - ss) / ss > 0.20) { score += 15; dev.push('sqft outside +-20%'); }
      else score += (Math.abs(cs - ss) / ss) * 20;
    } else if (subj && subj.propertyType && !isVacant) {
      score += 8;
      dev.push('sqft missing — similarity unverified');
    }
    const sb = subj ? subj.beds : null;
    const cb = c.beds;
    const cbMissing = cb === null || cb === undefined || cb === '' || cb === '0' || cb === 0;
    if (sb && !cbMissing && Math.abs(Number(cb) - Number(sb)) > 1) {
      score += 6;
      dev.push('bed count differs by >1');
    } else if (cbMissing && subj && subj.propertyType && !isVacant) {
      dev.push('beds missing');
    }
    c.score = round1(score);
    c.deviations = dev;
  }

  // Deterministic pick: ties on score break by amount, then address.
  candidates.sort((a, b) => (a.score - b.score) || (a.amount - b.amount) || String(a.address || '').localeCompare(String(b.address || '')));

  const exactPool=candidates.filter(c=>c.exactBedBath===true);
  const exactMed=exactPool.length>=3?median(exactPool.map(c=>c.amount)):null; /* Dec19 live-15 6418: outlier guard must fire on a 3-exact pool, not only 5+ */
  const exactPpsfs=exactPool.filter(c=>c.ppsf>0).map(c=>c.ppsf);
  const exactMedPpsf=exactPpsfs.length>=3?median(exactPpsfs):null;
  function hardFailReasons(c) {
    const reasons = [];
    if (subj && subj.sqft && !c.sqft) reasons.push('sqft missing — size unverified');
    if (subj && subj.sqft && c.sqft && Math.abs(c.sqft - subj.sqft) / subj.sqft > 0.20) reasons.push('sqft outside ±20% ('+c.sqft+' vs subject '+subj.sqft+')');
    const cbMissing = c.beds === null || c.beds === undefined || c.beds === '' || c.beds === '0' || c.beds === 0;
    if (subj && subj.beds && !cbMissing && Math.abs(Number(c.beds) - Number(subj.beds)) > 1) reasons.push('bed count differs by >1');
    if (!c.dateParts) reasons.push('sale date missing — recency unverified');
    if (c.dateParts && monthsBetween(c.dateParts, today) > 12) reasons.push('sold >12 mo ago');
    if (c.distance==null || c.distance>=99) reasons.push('distance unknown');
    else if (c.distance>2) reasons.push('distance >2 mi');
    if (exactMed && c.amount>1.7*exactMed) reasons.push('price outlier >1.7x exact median');
    if (exactMedPpsf && c.ppsf>1.5*exactMedPpsf) reasons.push('$/sqft outlier >1.5x exact median');
    if (c.typeUnverified) reasons.push(c.typeGateReason || 'property type unverified — same-type match not proven');
    if (!isVacant && subjectVerification.verdict !== 'PASS') reasons.push('subject verification ' + subjectVerification.verdict + ' — ' + subjectVerification.reasons.join('; '));
    if (subj && subj.sqftDiscrepancy) reasons.push('subject sqft source discrepancy');
    if (subj && subj.countySqft && subj.sqft && Math.abs(subj.countySqft-subj.sqft)/subj.sqft>0.20) reasons.push('county sqft mismatch ('+subj.countySqft+' county vs '+subj.sqft+' subject)');
    if (subj && subj.countyBeds && subj.beds && Number(subj.countyBeds)!==Number(subj.beds)) reasons.push('county beds mismatch');
    if (subj && subj.countyBaths && subj.baths && Number(subj.countyBaths)!==Number(subj.baths)) reasons.push('county baths mismatch');
    if (!isVacant && subj && !isMissingCount(subj.beds) && isMissingCount(subj.baths)) reasons.push('subject baths assumed 1 — unverified');
    return reasons;
  }
  for(const c of comps){if(c.exactBedBath===undefined)c.exactBedBath=exactBedBathFor(subj,c,isVacant);c.guardReasons=hardFailReasons(c);let acc=100;if(c.exactBedBath!==true)acc-=25;acc-=Math.min(45,(c.guardReasons||[]).length*15);if(c.distance!=null&&c.distance<99)acc-=Math.min(8,c.distance*3);if(c.dateParts)acc-=Math.min(8,monthsBetween(c.dateParts,today)*0.5);if(c.distressedReason)acc-=30;c.accuracyScore=Math.max(0,Math.min(100,Math.round(acc)));c.accuracyGrade=c.accuracyScore>=90?'A':c.accuracyScore>=80?'B':c.accuracyScore>=65?'C':'D';c.solidExact=c.exactBedBath===true&&c.guardReasons.length===0&&c.accuracyScore>=85;}
  const hardPassing = [];
  const hardFailing = [];
  for (const c of candidates) {
    const r = hardFailReasons(c);
    if (r.length) hardFailing.push({ comp: c, reason: 'hard rule: ' + r.join('; ') });
    else hardPassing.push(c);
  }
  // FACT-LESS RULE (Realie feed only, Nov 19, 2026): a comp with no
  // sqft AND no beds on record may not anchor the best-3 while 3+
  // factual candidates survive the screens — it stays a candidate
  // (pocket / as-is evidence) but cannot set the number. With fewer
  // than 3 factual candidates it may fill the set (thin-set
  // behavior), and the confidence cap below then applies.
  const factualCandidates = candidates.filter(c => !isFactLessComp(c));
  let best;
  if (factualCandidates.length >= 3) {
    const factualHard = hardPassing.filter(c => !isFactLessComp(c));
    if (factualHard.length >= 3) {
      best = factualHard.slice(0, 3);
      for (const h of hardFailing) excluded.push(h);
    } else {
      best = factualCandidates.slice(0, 3);
    }
  } else if (hardPassing.length >= 3) {
    best = hardPassing.slice(0, 3);
    for (const h of hardFailing) excluded.push(h);
  } else {
    best = candidates.slice(0, 3);
  }

  const result = { excluded, candidates, best, unverified: [] };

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
    widened: !!opts.widened,
    searchRadiusMi: opts.radiusMi != null ? opts.radiusMi : 1,
    searchMonths: opts.months != null ? opts.months : 18,
    message: null,
  };
  if (result.bedBathMatch.shortfall) {
    const widenNote = opts.widened
      ? ' even after widening the search to ' + opts.radiusMi + ' mi / ' + opts.months + ' months' : '';
    result.bedBathMatch.message = candidates.length === 0
      ? 'No verified ' + bbLabel + ' matches' + widenNote + ' — MAO/LAO withheld (no bigger-house substitutes)'
      : 'Only ' + candidates.length + ' verified ' + bbLabel + ' match' + (candidates.length === 1 ? '' : 'es') + widenNote + ' — need 3 exact matches for MAO/LAO (no bigger-house substitutes)';
  } else if (bbUnknownLegs.length) {
    result.bedBathMatch.message = result.bedBathMatch.assumedBaths
      ? 'Baths not on record — assumed 1 bath (shown assumed); ' + result.bedBathMatch.matched
        + ' exact ' + bedBathLabel(subj && subj.beds, 1) + ' match(es) anchor first, LOW confidence, hand-check baths before offering.'
      : 'Close-match estimate — subject ' + bbUnknownLegs.join(' + ')
        + ' not on record, LOW confidence. ARV/MAO/LOA shown to work off — not exact matches.';
  }

  // ALWAYS-LOA APPRAISER FALLBACK (Dec 9, 2026 evening — 229 Plaza
  // Ave, Waterbury CT, 7bd/2.5ba, 0 exact even widened): when the
  // full ladder still verifies fewer than 3 exact matches, price off
  // the CLOSEST bed/bath sales with explicit adjustments instead of
  // withholding the LOA Troy needs on the phone. Exact sales in hand
  // rank first (diff 0); tiers relax bed/bath distance only as far
  // as needed to reach 3 usable sales. Adjustments: bed $5,000/bed,
  // bath $7,500/bath, sqft at 50% of the fallback pool's median
  // $/sqft; total capped +/-25% of sale price. Labeled LOW / NOT
  // exact everywhere; exactMatch stays false on non-exact picks.
  result.appraiserFallback = null;
  const exactCandsR = candidates.filter(c => c.exactBedBath === true);
  const exactRankedR = exactCandsR.slice().sort((a,b)=>((a.guardReasons||[]).length-(b.guardReasons||[]).length)||(a.score-b.score)||(a.amount-b.amount));
  /* Dec 20, 2026 (3122 Ruckle St REAL pool): the assumed-1-bath
     exact set was exactly 3 — $410K flip at $305/sqft, $380K at
     $172/sqft, $166K at $96/sqft — so the exact>=3 shortcut priced
     it ($272,145 vs the ~$167K benchmark) and the fallback $/sqft
     outlier screen (1.5x the sqft-similar median, ~$145/sqft)
     never ran. An assumed bath is unverified, so its exact picks
     get the SAME outlier screen as the fallback path: a would-be
     pick carrying an existing outlier guard, or over 1.5x the
     sqft-similar median $/sqft, routes the set through the
     screened fallback instead of the shortcut. Clean assumed-
     exact sets keep the shortcut (no fallback, no number move).
     Thresholds unchanged. */
  const assumedSimPpsfsR = comps.filter(c => c.amount >= 5000 && c.ppsf > 0 && subj && subj.sqft && c.sqft
    && Math.abs(c.sqft - subj.sqft) / subj.sqft <= 0.4
    && !(Array.isArray(c.saleFlags) && c.saleFlags.length) && !c.distressedReason
    && !isMissingCount(c.beds) && !isFactLessComp(c) && !compTypeGate(subj, c).mismatch).map(c => c.ppsf);
  const assumedPpsfMedR = assumedSimPpsfsR.length >= 5 ? median(assumedSimPpsfsR) : null;
  const assumedBathOutlierR = !!(result.bedBathMatch.assumedBaths && exactCandsR.length >= 3
    && exactRankedR.slice(0, 3).some(c => (c.guardReasons || []).some(r => /outlier/.test(r))
      || (assumedPpsfMedR && c.ppsf > 1.5 * assumedPpsfMedR)));
  if (!isVacant && exactCandsR.length >= 3) { best=exactRankedR.slice(0,3); result.best=best; result.solidExactCount=exactCandsR.filter(c=>c.solidExact).length; }
  if (opts.allowFallback && !isVacant && (exactCandsR.length < 3 || assumedBathOutlierR) && (candidates.length < 3 || isMissingCount(subj && subj.beds) || isMissingCount(subj && subj.baths))) {
    const bedsKnown = !isMissingCount(subj && subj.beds);
    const bathsKnown = !isMissingCount(subj && subj.baths);
    const eligibleAll = comps.filter(c => c.amount && c.amount >= 5000
      && !(Array.isArray(c.saleFlags) && c.saleFlags.length)
      && (!bedsKnown || !isMissingCount(c.beds))
      && (!bathsKnown || !isMissingCount(c.baths))
      && !isFactLessComp(c) && !compTypeGate(subj, c).mismatch); /* Phase 2: fallback never mixes types */
    // Retail first: distressed sales enter the fallback pool only
    // when fewer than 3 retail sales exist anywhere in the pool.
    const retailEligible = eligibleAll.filter(c => !c.distressedReason);
    const eligible = retailEligible.length >= 3 ? retailEligible : eligibleAll;
    const tiers = [[1, 0.5], [1, 1], [2, 1], [2, 1.5], [99, 99]];
    let pool = [];
    let tierUsed = null;
    for (const [maxBed, maxBath] of tiers) {
      pool = eligible.filter(c => (!bedsKnown || Math.abs(Number(c.beds) - Number(subj.beds)) <= maxBed)
        && (!bathsKnown || Math.abs(Number(c.baths) - Number(subj.baths)) <= maxBath));
      tierUsed = [maxBed, maxBath];
      if (pool.length >= 3) break;
    }
    if (pool.length) {
      const poolMed = median(pool.map(c => c.amount));
      // PICK QUALITY (Dec 10, 2026 — 3122 Ruckle St): unknown-bath
      // fallback picked $410K/$257K/$166K (ARV $253,963 vs exact 2/1
      // ~$167K) because the only price screen was 2.5x pool median
      // and sqft closeness was weighted too lightly. Tighten the
      // FALLBACK pool only (exact/widened/lot paths untouched):
      // high-outlier screen 1.7x pool median when pool >= 5 (2.5x
      // below that), relaxing stepwise only if it would leave
      // fewer than 3 picks — the fallback must still price.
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
        // Sqft closeness weighted HARD (90 vs old 40) with a steep
        // extra penalty past ~40% size difference — a much bigger
        // house is a different pocket, and its price inflates the
        // ARV even after the capped sqft adjustment. Bigger-than-
        // subject counts extra; when a bed/bath leg is unknown,
        // 4+ bed / oversized sales are penalized again (prefer
        // smaller/closer), and distance weight doubles.
        let sqftTerm = sqftRatio * 90 + Math.max(0, sqftRatio - 0.4) * 160;
        if (subj.sqft && c.sqft && c.sqft > subj.sqft) sqftTerm *= 1.25;
        let unknownPenalty = 0;
        if (unknownLeg) {
          if (!bedsKnown && Number(c.beds) >= 4) unknownPenalty += (Number(c.beds) - 3) * 25;
          if (sqftRatio > 0.4) unknownPenalty += 25;
        }
        const pricePenalty = (poolMed && c.amount > 1.4 * poolMed)
          ? (c.amount / poolMed - 1.4) * 40 : 0;
        c.fallbackScore = round1(bedDiff * 20 + bathDiff * 20 + sqftTerm
          + Math.min(c.distance >= 99 ? 15 : c.distance, 15) * 4
          + Math.min(months, 60) * 0.3 + ppsfDev * 30
          + unknownPenalty + pricePenalty);
        c.deviations = c.deviations || [];
      }
      /* EXACT-FIRST (Dec 19 Hillside): exact bed/bath (assumed bath
         shown) anchors first, then exact-bed, then bed/bath distance
         — sqft closeness never lets a 3bd sale jump a 4bd exact-bed
         sale for a 4bd subject. Screens above may not drop exacts.
         Dec 20 Ruckle exception, outlier-routed assumed-bath sets
         only: surviving exact sales still anchor first, but the
         fill pick is the closest screened sale — exact-bed rank
         there forced a 2,128-sqft 4/2 fill (bath mismatch vs the
         assumed 1, ~2x subject size) over close 3/1 sales and the
         median indication landed $127,493, below the benchmark
         range the screen exists to protect. */
      for (const c of pool) if ((c.exactBedBath === true || (bedsKnown && Number(c.beds) === Number(subj.beds))) && !(c.guardReasons&&c.guardReasons.length) && usePool.indexOf(c) < 0) usePool.push(c); /* exact label never bypasses guard */
      const effBathsFb = bathsKnown ? Number(subj.baths) : 1;
      const exactRank = c => c.exactBedBath === true ? 0
        : (!assumedBathOutlierR && bedsKnown && Number(c.beds) === Number(subj.beds)) ? 1 : 2;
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
        c.deviations = ['appraiser fallback pick — ' + bedBathLabel(c.beds, c.baths)
          + ' vs subject ' + bbLabel + ' (not exact), bed/bath + sqft adjusted'];
      }
      best = picks;
      result.best = picks;
      result.appraiserFallback = {
        fallback: true, researchOnly: true, canLockArv: false, canEstablishArv: false,
        closeMatch: (!bedsKnown || !bathsKnown),
        subjectBedBathUnknown: (!bedsKnown || !bathsKnown),
        unknownLegs: [!bedsKnown && 'beds', !bathsKnown && 'baths'].filter(Boolean),
        widened: true,
        radiusMi: opts.radiusMi, months: opts.months,
        exactMatched: candidates.filter(c => c.exactBedBath === true).length,
        assumedBaths: result.bedBathMatch.assumedBaths || null,
        exactLabel: bbLabel,
        tierBedDiff: tierUsed[0] >= 99 ? null : tierUsed[0],
        tierBathDiff: tierUsed[1] >= 99 ? null : tierUsed[1],
        adjustmentRatePerSqft: sqftRate ? Math.round(sqftRate * 100) / 100 : null,
        bedAdjustmentPerBed: 5000,
        bathAdjustmentPerBath: 7500,
        method: 'closest bed/bath sales; bed $5,000/bed + bath $7,500/bath + sqft at 50% of fallback-pool median $/sqft, total capped +/-25% of sale price',
        label: result.bedBathMatch.assumedBaths
          ? 'Close-match estimate \u2014 baths not on record, assumed 1 bath (shown assumed); exact-bed sales anchor first, LOW confidence'
          : (!bedsKnown || !bathsKnown)
          ? 'Close-match estimate \u2014 subject bed/bath unknown ('
            + [!bedsKnown && 'beds', !bathsKnown && 'baths'].filter(Boolean).join(' + ')
            + ' not on record), LOW confidence'
          : 'Appraiser estimate \u2014 closest bed/bath fallback after widening to '
            + opts.radiusMi + ' mi / ' + opts.months + ' months ('
            + candidates.length + ' exact ' + bbLabel + '), bed/bath + sqft adjusted \u2014 NOT exact',
      };
      result.bedBathMatch.fallback = true;
      result.bedBathMatch.unknownLegs = [!bedsKnown && 'beds', !bathsKnown && 'baths'].filter(Boolean);
      result.bedBathMatch.message = result.bedBathMatch.assumedBaths
        ? result.appraiserFallback.label + '. ' + result.bedBathMatch.matched + ' exact match(es) starred first. ARV/MAO/LOA shown to work off.'
        : (!bedsKnown || !bathsKnown)
        ? 'Subject ' + result.bedBathMatch.unknownLegs.join(' + ') + ' not on record — close-match fallback on '
          + (bedsKnown ? 'beds + ' : '') + (bathsKnown ? 'baths + ' : '') + 'sqft, adjusted, LOW confidence. '
          + 'ARV/MAO/LOA shown to work off — not exact matches.'
        : candidates.length + ' verified exact ' + bbLabel
        + ' match' + (candidates.length === 1 ? '' : 'es') + ' even after widening to '
        + opts.radiusMi + ' mi / ' + opts.months + ' months \u2014 appraiser fallback: closest bed/bath sales, adjusted, LOW confidence. ARV/MAO/LOA shown to work off \u2014 not exact matches.';
    }
  }

  // APPRAISER SQFT ADJUSTMENT (widened tier only, Dec 9, 2026): each
  // exact best-3 sale is adjusted to the subject's size at 50% of the
  // exact candidates' median $/sqft (marginal sqft value, not full
  // $/sqft — land/kitchen/bath value doesn't scale with area), capped
  // at +/-25% of the sale price. Normal tier: no adjustment, ever.
  result.appraiserEstimate = null;
  if (opts.widened && best.length === 3 && !result.bedBathMatch.shortfall && !result.appraiserFallback) {
    const candPpsf = candidates.filter(c => c.ppsf).map(c => c.ppsf);
    const rate = candPpsf.length ? 0.5 * median(candPpsf) : null;
    for (const c of best) {
      let adj = 0;
      if (rate && subj && subj.sqft && c.sqft) {
        adj = (Number(subj.sqft) - Number(c.sqft)) * rate;
        const cap = 0.25 * c.amount;
        adj = Math.max(-cap, Math.min(cap, adj));
      }
      c.sqftAdjustment = Math.round(adj);
      c.adjustedAmount = Math.round(c.amount + adj);
    }
    result.appraiserEstimate = {
      widened: true,
      radiusMi: opts.radiusMi, months: opts.months,
      exactLabel: bbLabel,
      adjustmentRatePerSqft: rate ? Math.round(rate * 100) / 100 : null,
      method: 'sqft adjustment at 50% of exact-candidate median $/sqft, capped +/-25% of sale price',
      label: 'Appraiser estimate \u2014 widened search (' + opts.radiusMi + ' mi / ' + opts.months
        + ' months), exact ' + bbLabel + ', sqft-adjusted',
    };
  }
  if (isVacant && candidates.length < 3) {
    // Thin lot set: never price land off 1-2 sales. The numbers Troy
    // gets are the usable lot sales shown, the excluded sales with
    // reasons, and the county market value as the labeled anchor.
    result.indication = null;
    result.best = []; // thin lot set must not surface a screen ARV off 1-2 sales
    result.confidence = 'LOW';
    const anchor = subj && subj.marketValue > 0
      ? ' County market value $' + fmtInt(subj.marketValue)
        + (subj.lotAcres ? ' on ' + Number(subj.lotAcres).toFixed(2) + ' acres' : '') + ' is the anchor — not a comp ARV.'
      : '';
    result.confidenceText = 'LOW — vacant lot: only ' + candidates.length
      + ' usable sold-lot sale' + (candidates.length === 1 ? '' : 's')
      + ' after land screens (need 3); MAO/LAO withheld, house sales are context only.' + anchor;
    result.bedBathMatch.message = result.confidenceText;
  } else if (best.length) {
    if (isVacant) {
      // Land math: each lot sale adjusted to the subject's acreage at
      // its own $/acre before averaging.
      const subjAc = subj && subj.lotAcres != null ? Number(subj.lotAcres) : null;
      for (const c of best) {
        c.adjustedAmount = (subjAc > 0 && c.lotAcres > 0)
          ? Math.round(c.amount / Number(c.lotAcres) * subjAc) : c.amount;
      }
    }
    const prices = (result.appraiserEstimate || result.appraiserFallback)
      ? best.map(c => c.adjustedAmount)
      : (isVacant ? best.map(c => c.adjustedAmount) : best.map(c => c.amount));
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
    if (ppsfs.length && subj && subj.sqft) result.ppsfCheck = mean(ppsfs) * subj.sqft;
    const missing = best.filter(c => c.deviations.length).length;
    const totalDev = best.reduce((s, c) => s + c.deviations.length, 0);
    if (best.length === 3 && missing === 0) {
      result.confidence = 'HIGH';
      result.confidenceText = 'HIGH — 3 comps pass all selection rules';
    } else if (best.length === 3 && totalDev >= 7) {
      result.confidence = 'LOW-MEDIUM';
      result.confidenceText = 'LOW-MEDIUM — 3 comps used but the set is thin (many rule deviations); county verification is required before any number from this set is used';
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
      result.confidenceText = 'LOW \u2014 ' + result.appraiserFallback.label
        + '. Numbers to work off on the call; verify condition/county before locking.';
    } else if (result.appraiserEstimate) {
      const step3 = opts.radiusMi >= 3;
      result.confidence = step3 ? 'LOW' : 'MEDIUM';
      result.confidenceText = result.confidence + ' \u2014 ' + result.appraiserEstimate.label
        + '; exact bed/bath only, non-exact sales are context only. '
        + (step3 ? 'Widest search \u2014 verify against county records before offering.'
                 : 'Verify against county records before offering.');
    }
    // A best set that had to lean on a fact-less comp (no sqft, no
    // beds on record) is never HIGH confidence, however clean the
    // rest of the set looks.
    if (best.some(c => isFactLessComp(c)) && result.confidence === 'HIGH') {
      result.confidence = 'MEDIUM';
      result.confidenceText = 'MEDIUM — best set includes a comp with no sqft/beds on record (fact-less); confidence capped at MEDIUM';
    }
    const candPpsfs = candidates.filter(c => c.ppsf).map(c => c.ppsf);
    if (candPpsfs.length >= 3) {
      const medPpsf = median(candPpsfs);
      const low = candidates.filter(c => c.ppsf)
        .reduce((a, b) => (b.ppsf < a.ppsf ? b : a));
      if (low.ppsf <= 0.7 * medPpsf) result.asIsAnchor = low;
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
  const upper = excluded.filter(e => e.reason.includes('upper-pocket')).map(e => e.comp);
  if (upper.length) result.upperPocket = upper;
  result.distressedContext = excluded
    .filter(e => /distressed|giveaway/.test(e.reason)).map(e => e.comp);
  const bestPpsfs = best.filter(c => c.ppsf > 0).map(c => c.ppsf);
  result.basis = !best.length ? null
    : (best.some(c => c.distressedReason)
      || (bestPpsfs.length && median(bestPpsfs) < 40)) ? 'distressed'
    : result.appraiserFallback ? 'close-match retail'
    : 'renovated retail';
  result.areaMedianPpsf = areaMedPpsf ? Math.round(areaMedPpsf) : null;
  if (result.basis === 'distressed' && result.indication != null) {
    result.confidence = 'LOW';
    result.confidenceText = 'LOW — only distressed/as-is sales exist in the widened pool; '
      + 'ARV is a distressed-basis close-match, verify retail value before offering.';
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

/* ---------------- output shaping (mirrors data-api compOut) ---------------- */

function compOut(c) {
  return {
    address: c.address,
    amount: c.amount != null ? Math.round(c.amount) : null,
    date: c.date || null,
    distance: c.distance != null ? Math.round(c.distance * 100) / 100 : null,
    sqft: c.sqft || null,
    beds: c.beds != null && c.beds !== '' ? c.beds : null,
    baths: c.baths != null && c.baths !== '' ? c.baths : null,
    latitude: c.latitude != null ? c.latitude : null,
    longitude: c.longitude != null ? c.longitude : null,
    ppsf: c.ppsf ? Math.round(c.ppsf * 100) / 100 : null,
    score: c.score != null ? c.score : null,
    deviations: c.deviations || [],
    similarityScore: c.similarityScore != null ? c.similarityScore : null,
    apn: c.apn || null,
    legalDescription: c.legalDescription || null,
    adjustedAmount: c.adjustedAmount != null ? Math.round(c.adjustedAmount) : null,
    sqftAdjustment: c.sqftAdjustment != null ? Math.round(c.sqftAdjustment) : null,
    bedAdjustment: c.bedAdjustment != null ? Math.round(c.bedAdjustment) : null,
    bathAdjustment: c.bathAdjustment != null ? Math.round(c.bathAdjustment) : null,
    fallbackPick: !!c.fallbackPick,
    distressed: !!c.distressedReason,
    lotAcres: c.lotAcres != null ? Math.round(Number(c.lotAcres) * 1000) / 1000 : null,
    buildings: c.buildings != null ? c.buildings : null,
    exactMatch: c.exactBedBath === true,
    solidExact: !!c.solidExact,
    guardReasons: c.guardReasons || [], accuracyScore: c.accuracyScore != null ? c.accuracyScore : null, accuracyGrade: c.accuracyGrade || null,
    exactBedBath: c.exactBedBath != null ? c.exactBedBath : null,
    propertyType: c.propertyType || null, units: c.units != null ? c.units : null,
    propertyClass: classifyPropertyType(c.propertyType, c.units, c.manufactured),
    source: 'Realie',
  };
}

function shapeCompsResult(res, returnedCount) {
  return {
    criteria: 'realie',
    searchCriteria: null,
    returnedCount,
    candidateCount: res.candidates.length,
    indication: res.indication != null ? Math.round(res.indication) : null, indicationMethod: res.indicationMethod || null, indicationNote: res.indicationNote || null,
    range: res.indication != null ? { low: Math.round(res.rangeLow), high: Math.round(res.rangeHigh) } : null,
    ppsfCheck: res.ppsfCheck != null ? Math.round(res.ppsfCheck) : null,
    confidence: res.confidence,
    confidenceText: res.confidenceText, accuracy: res.accuracy || null, solidExactCount: res.solidExactCount || 0,
    best: res.best.map(c => Object.assign({}, compOut(c), { starred: true, inBest: true, disposition: 'best' })),
    allSales: allSalesOut(res),
    excluded: screenContextRows(res.excluded.map(e => Object.assign({}, compOut(e.comp), {
      starred: false,
      reason: e.reason,
    })), contextReferenceMedian(res), r => /flagged transfer/.test(String(r.reason || ''))),
    upperPocket: screenContextRows((res.upperPocket || []).map(c => Object.assign({}, compOut(c), { starred: false, disposition: 'context' })), contextReferenceMedian(res), () => false),
    asIsAnchor: res.asIsAnchor ? Object.assign({}, compOut(res.asIsAnchor), { starred: false, disposition: 'context' }) : null,
    unverified: [],
    quarantined: !!res.quarantined, quarantineHold: !!res.quarantineHold, manualReviewRequired: !!res.manualReviewRequired,
    bedBathMatch: res.bedBathMatch || null, subjectVerification: res.subjectVerification || null, auditTrail: res.auditTrail || null,
    appraiserEstimate: res.appraiserFallback || res.appraiserEstimate || null,
    basis: res.basis || null,
    areaMedianPpsf: res.areaMedianPpsf || null,
    distressedContext: screenContextRows((res.distressedContext || []).map(c => Object.assign({}, compOut(c), {
      starred: false, disposition: 'context',
      reason: c.distressedReason || 'distressed/as-is context — never anchors ARV',
    })), contextReferenceMedian(res), () => false),
  };
}

/* SUBJECT IDENTITY (deep audit Dec 16): upstream lookup is
   street+state only — a same-street house in another city could
   supply subject/legal/APN/comps-center (Brenda wrong-parcel
   class). Returned record must agree on street tokens, city,
   state and ZIP (each when both known) or it is NOT the house:
   never priced, never cached. */
function canonAddrToks(x) {
  const M = { west: 'w', east: 'e', north: 'n', south: 's', northwest: 'nw', northeast: 'ne', southwest: 'sw', southeast: 'se', street: 'st', avenue: 'ave',
    road: 'rd', drive: 'dr', lane: 'ln', place: 'pl', court: 'ct', boulevard: 'blvd',
    terrace: 'ter', circle: 'cir', trail: 'trl', alley: 'aly', parkway: 'pkwy',
    highway: 'hwy', square: 'sq', crossing: 'xing', point: 'pt', cove: 'cv',
    extension: 'ext', first: '1st', second: '2nd', third: '3rd', fourth: '4th',
    fifth: '5th', sixth: '6th', seventh: '7th', eighth: '8th', ninth: '9th', tenth: '10th' };
  let toks = String(x || '').split('#')[0].toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(/\s+/)
    .filter(Boolean).map(t => M[t] || t);
  /* Unit designator + unit number are not parcel identity (2105 N
     Meridian St #100 vs record without unit = same building parcel). */
  const ui = toks.findIndex(t => ['apt', 'unit', 'ste', 'suite'].includes(t));
  if (ui >= 0) toks = toks.slice(0, ui);
  return toks;
}
/* Dec 19 live-15 wrong-parcel x4: identity = house number + street
   tokens + city + state. ZIP mismatch alone NEVER rejects a street+
   city+state-exact record (lead ZIP vs county/mailing ZIP differ at
   boundaries) — it is flagged zipMismatch for disclosure. Directional
   OMISSION in the record is tolerated; directional CONFLICT rejects
   (5th Ct S is not 5th Ct N). City/state/number/street conflict still
   rejects — that is a different parcel, never priced. */
function subjectMatchDetail(property, parsed) {
  const out = { ok: false, zipMismatch: false, reasons: [] };
  if (!property || !parsed) { out.reasons.push('no property/parsed address'); return out; }
  const norm = x => String(x || '').toUpperCase().replace(/[^A-Z ]/g, '').trim();
  if (parsed.state && property.state && norm(parsed.state) !== norm(property.state)) out.reasons.push('state ' + property.state + ' vs input ' + parsed.state);
  const pz = String(parsed.zip || '').replace(/\D/g, '').slice(0, 5);
  const rz = String(property.zipCode || '').replace(/\D/g, '').slice(0, 5);
  if (pz && rz && pz !== rz) out.zipMismatch = true;
  if (parsed.city && property.city && norm(parsed.city) !== norm(property.city)) out.reasons.push('city ' + property.city + ' vs input ' + parsed.city);
  const want = canonAddrToks(parsed.street);
  const got = canonAddrToks(String(property.address || '').split(',')[0]);
  if (want.length && got.length) {
    if (want[0] !== got[0]) out.reasons.push('house number ' + got[0] + ' vs input ' + want[0]);
    const dirs = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'];
    const wd = want.filter(t => dirs.includes(t)), gd = got.filter(t => dirs.includes(t));
    if (wd.length && gd.length && wd.join(' ') !== gd.join(' ')) out.reasons.push('directional ' + gd.join(' ') + ' vs input ' + wd.join(' '));
    const core = want.filter(t => !dirs.includes(t));
    const missing = core.filter(t => !got.includes(t));
    if (missing.length) out.reasons.push('street tokens missing: ' + missing.join(' '));
  } else if (want.length && !got.length) {
    out.reasons.push('record carries no street address');
  }
  out.ok = out.reasons.length === 0;
  return out;
}
function subjectMatchesInput(property, parsed) {
  return subjectMatchDetail(property, parsed).ok;
}
/* ---------------- handler ---------------- */

function json(statusCode, headers, obj) {
  return { statusCode, headers, body: JSON.stringify(obj) };
}

exports.handler = async (event) => {
  if (event.httpMethod !== 'OPTIONS' && !ccAuth.isAdmin(event)) return { statusCode: 401, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }, body: JSON.stringify({ error: 'Not signed in.' }) }; /* raw-401 Dec 20: protected/PII endpoint — 401 JSON signed-out, defense in depth behind gate.ts; signed-in behavior unchanged */
  const corsHeaders = {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  };

  if (event.httpMethod === 'OPTIONS') {
    return { statusCode: 204, headers: corsHeaders, body: '' };
  }
  if (event.httpMethod !== 'GET' && event.httpMethod !== 'POST') {
    return json(405, corsHeaders, { error: 'Method Not Allowed' });
  }
  /* 0028 Troy Dec 20 8:34 AM: Realie DISCONNECTED — dismantled.
     Hard refuse before key/cache/upstream: zero Realie calls, zero
     token/credit spend even if called directly. Env key untouched. */
  return json(200, corsHeaders, { matched: false, disabled: true,
    error: 'realie_disconnected', feedError: 'realie_disconnected',
    message: 'Realie comp feed disconnected by Troy Dec 20, 2026. Owned canonical/county evidence only; honest REVIEW/INSUFFICIENT over stale feed data.',
    tokensSpent: 0 });

  const apiKey = process.env.REALIE_API_KEY;
  if (!apiKey) {
    return json(503, corsHeaders, {
      status: 'not_configured',
      error: 'not_configured',
      setup: 'Add REALIE_API_KEY to this Netlify site\u2019s environment variables (Functions scope), then redeploy.',
    });
  }

  const input = parseInput(event);
  if (input.error === 'bad_json') {
    return json(400, corsHeaders, { error: 'bad_json' });
  }
  if (!input.address) {
    return json(400, corsHeaders, { error: 'missing_address' });
  }

  // Normalize a comma-less address once; the normalized form drives
  // the street/state split, the cache key and the response subject.
  input.address = normalizeAddress(input.address);
  const parsed = parseAddress(input.address);
  if (!parsed.street) {
    return json(400, corsHeaders, { error: 'missing_address' });
  }
  if (!parsed.state) {
    return json(400, corsHeaders, {
      error: 'bad_input',
      code: 'STATE_REQUIRED',
      suggestion: 'Include the 2-letter state in the address (e.g. "3051 Eastern Ave, Indianapolis, IN 46218").',
    });
  }

  const key = cacheKeyFor(input.address) +
    (input.beds != null ? '|beds' + input.beds : '') +
    (input.baths != null ? '|baths' + input.baths : '');
  let cached = await cacheRead(event, key);
  if (!cached) cached = await cacheRead(event, legacyCacheKeyFor(input.address)); /* 0027 migrate v15, backfill gate, 0 tokens */
  if (cached && subjectMatchesInput(cached.property, parsed)) {
    console.log('[realie-comps] cache hit address=' + input.address);
    cached = backfillGate(cached);
    await cacheWrite(event, key, cached);
    return json(200, corsHeaders, Object.assign({}, screenCachedComps(cached), { cached: true, tokensSpent: 0 }));
  }
  if (cached) console.log('[realie-comps] cache REJECTED wrong-parcel address=' + input.address);

  const handlerDeadline = Date.now() + HANDLER_BUDGET_MS;
  const budgetLeft = () => handlerDeadline - Date.now();
  try {
    // ---- Step 1: subject record (1 token on success).
    const s = await callUpstream(buildSubjectUrl(parsed.street, parsed.state), apiKey, budgetLeft());
    if (!s.ok) {
      const mapped = mapUpstreamError(s.status, s.data);
      return json(mapped.statusCode, corsHeaders, Object.assign({ source: 'realie' }, mapped.body));
    }
    let prop = s.data && s.data.property;
    if (!prop) {
      return json(404, corsHeaders, { source: 'realie', error: 'not_found' });
    }
    let mapped = mapRealieSubject(prop, input, input.address);
    let matchDetail = subjectMatchDetail(mapped.property, parsed);
    if (!matchDetail.ok) {
      /* Dec 19 live-15 wrong-parcel x4: upstream lookup is street+state
         only, so a same-street house in another city can answer first.
         Before rejecting, retry city-qualified (then full-address)
         forms — a retry can only rescue a dead end, never replace a
         matched record. Max 2 extra subject calls, mismatch path only. */
      const variants = [];
      if (parsed.city) variants.push(parsed.street + ', ' + parsed.city);
      if (parsed.city && parsed.zip) variants.push(parsed.street + ', ' + parsed.city + ', ' + parsed.state + ' ' + parsed.zip);
      for (const v of variants) {
        try {
          if (budgetLeft() < 4000) break; /* deadline: rejection stands, never hang */
          const r2 = await callUpstream(buildSubjectUrl(v, parsed.state), apiKey, budgetLeft());
          const p2 = r2.ok && r2.data && r2.data.property;
          if (!p2) continue;
          const m2 = mapRealieSubject(p2, input, input.address);
          const d2 = subjectMatchDetail(m2.property, parsed);
          console.log('[realie-comps] subject retry variant=' + v + ' ok=' + d2.ok);
          if (d2.ok) { prop = p2; mapped = m2; matchDetail = d2; break; }
        } catch (e) { /* retry is best-effort; original rejection stands */ }
      }
    }
    if (!matchDetail.ok) {
      console.log('[realie-comps] subject REJECTED wrong-parcel input=' + input.address +
        ' returned=' + (mapped.property.address || '?') + ' ' + (mapped.property.city || '') + ' ' + (mapped.property.zipCode || '') +
        ' reasons=' + matchDetail.reasons.join('; '));
      return json(404, corsHeaders, { source: 'realie', error: 'not_found', code: 'wrong_parcel_rejected', reasons: matchDetail.reasons });
    }
    if (matchDetail.zipMismatch) mapped.property.zipMismatch = true;
    const { property, subject } = mapped;
    const { audit, missingFields } = buildFieldAudit(property, mapped.bathsFromExisting, mapped.bedsFromExisting);
    const vendorVal = (prop.realieValuation && prop.realieValuation.comp) || {};
    const vendorArv = numOrNull(vendorVal.value);
    const vendorInterval = [numOrNull(vendorVal.low), numOrNull(vendorVal.high)];
    console.log('[realie-comps] subject ok apn=' + (property.apn || 'none')
      + ' missing=' + (missingFields.join(',') || 'none') + ' address=' + input.address);

    const base = {
      source: 'realie',
      address: property.address || input.address,
      property,
      avm: vendorArv != null ? {
        value: Math.round(vendorArv),
        low: vendorInterval[0] != null ? Math.round(vendorInterval[0]) : null,
        high: vendorInterval[1] != null ? Math.round(vendorInterval[1]) : null,
        score: null,
        note: 'Realie vendor value — screen only, never ARV',
      } : null,
      vendorArv: vendorArv != null ? Math.round(vendorArv) : null,
      vendorAsIs: null,
      vendorInterval: vendorInterval.map(v => (v != null ? Math.round(v) : null)),
      fieldAudit: audit,
      missingFields,
      bathsFromExisting: mapped.bathsFromExisting,
      bedsFromExisting: mapped.bedsFromExisting,
      realieGaps: mapped.realieGaps,
      linkedProperties: [],
      cached: false,
    };

    // UNKNOWN BED/BATH LEG (Dec 10, 2026 — 3122 Ruckle St, listed
    // 2bd/1ba, Realie record no baths): never dead-end. Caller/listing
    // facts already rescued what they could above; a still-missing leg
    // runs the widening ladder + close-match fallback on the known
    // leg(s) + sqft, LOW confidence, ARV/MAO/LOA always shown.
    const unknownLegs = [];
    if (!isLotForBedBathGate(prop, subject, input)) {
      if (isMissingCount(subject.beds)) unknownLegs.push('beds');
      if (isMissingCount(subject.baths)) unknownLegs.push('baths');
    }
    if (unknownLegs.length) base.unknownBedBathLegs = unknownLegs;

    // No coordinates on the subject record: comps cannot be pulled.
    // The subject block still lands (APN/legal/owner) and the result
    // is cached — the subject token is spent either way.
    if (mapped.lat == null || mapped.lon == null) {
      const body = Object.assign({}, base, {
        matched: false,
        error: 'insufficient_comps',
        compsReturned: 0,
        comps: null,
        tokensSpent: 1,
      });
      /* Dec 19 root-fix: never cache thin/no-coords verdicts 30d —
         Hillside 2-comp set must re-pull, not freeze. */
      return json(200, corsHeaders, body);
    }

    // ---- Step 2: sold comps (1 token per successful call), with
    // APPRAISER WIDENING (Dec 9, 2026): normal pool first; while the
    // verified exact bed/bath candidates are fewer than 3 (and the
    // subject legs are known — lots/unknown never widen), widen
    // radius/time/pool and merge. Exact screen never relaxes. A
    // widened call that errors keeps the set already in hand.
    const isVacantSubject = String(subject.propertyType || '').toUpperCase().includes('VACANT');
    const legsKnown = !isMissingCount(subject.beds) && !isMissingCount(subject.baths);
    let rows = [];
    let tokensSpent = 1;
    let analyzed = null;
    let stepUsed = WIDEN_STEPS[0];
    const seenComp = new Set();
    for (let i = 0; i < WIDEN_STEPS.length; i++) {
      const step = WIDEN_STEPS[i];
      /* Deadline gate: with a usable set in hand, stop widening and
         return it — a slow widen step must never turn a loaded house
         into feed-unavailable (8/15 live). Thin set: one more step
         only while real budget remains. */
      if (i > 0 && budgetLeft() < (rows.length >= 3 ? 6000 : 3000)) {
        console.log('[realie-comps] widening stopped on budget rows=' + rows.length + ' address=' + input.address);
        break;
      }
      let c;
      try { c = await callUpstream(buildCompsUrl(mapped.lat, mapped.lon, step), apiKey, budgetLeft()); }
      catch (e) {
        if (i === 0) {
          /* First comps call timed out: subject record still lands
             (APN/legal/facts) + named feed error — never a bare 502
             that discards a found house. Client retries once. */
          return json(200, corsHeaders, Object.assign({}, base, {
            matched: false, error: 'insufficient_comps', feedError: 'timeout',
            compsReturned: 0, comps: null, allSales: [], tokensSpent }));
        }
        console.log('[realie-comps] widen step ' + i + ' timeout — keeping prior set');
        break;
      }
      if (!c.ok) {
        if (i === 0) {
          const mappedErr = mapUpstreamError(c.status, c.data);
          /* Subject-preserving feed error (cap/key/upstream): the
             house was found; say feed down, keep its record. */
          return json(200, corsHeaders, Object.assign({}, base, {
            matched: false, error: 'insufficient_comps',
            feedError: mappedErr.body.error || 'upstream_error',
            compsReturned: 0, comps: null, allSales: [], tokensSpent }));
        }
        console.log('[realie-comps] widen step ' + i + ' upstream status=' + c.status + ' — keeping prior set');
        break;
      }
      tokensSpent += 1;
      stepUsed = step;
      const rawComps = (c.data && Array.isArray(c.data.comparables))
        ? c.data.comparables : [];
      for (const rc of rawComps) {
        const row = mapRealieComp(rc, mapped.lat, mapped.lon);
        const k = String(row.address || '') + '|' + (row.amount == null ? '' : row.amount) + '|' + (row.date || '');
        if (seenComp.has(k)) continue;
        seenComp.add(k);
        rows.push(row);
      }
      analyzed = analyzeComps(subject, rows, todayParts(),
        { widened: i > 0, radiusMi: step.radius, months: step.timeFrame });
      if (isVacantSubject && analyzed.candidates.length >= 3) break;
      /* Dec 19 accuracy: candidates>=3 is not enough — keep widening
         inside solid-capable range (<=2mi) until 3 SOLID exact, or
         3 exact when baths assumed (solid impossible until verified).
         Beyond 2mi no comp can be solid, so stop with exact set. */
      const solidN=analyzed.solidExactCount||0;
      const exactN=(analyzed.bedBathMatch&&analyzed.bedBathMatch.matched)||0;
      const assumed=!!(analyzed.bedBathMatch&&analyzed.bedBathMatch.assumedBaths);
      if (solidN>=3) break;
      if (assumed && exactN>=3) break;
      if (exactN>=3 && step.radius>=2) break;
      if (!legsKnown && analyzed.candidates.length>=3 && step.radius>=2) break;
      console.log('[realie-comps] exact candidates=' + analyzed.candidates.length
        + ' at ' + step.radius + 'mi/' + step.timeFrame + 'mo — widening address=' + input.address);
    }

    // ALWAYS-LOA FALLBACK: full ladder done, still fewer than 3 exact
    // house matches — re-analyze the merged pool with the closest
    // bed/bath fallback so Troy always has ARV/MAO/LOA to work off.
    if (!isVacantSubject && analyzed && (analyzed.candidates.length < 3 || unknownLegs.length) && rows.length >= 3) {
      analyzed = analyzeComps(subject, rows, todayParts(),
        { widened: true, radiusMi: stepUsed.radius, months: stepUsed.timeFrame, allowFallback: true });
    }

    // 3-COMP MINIMUM: a thin upstream set is not a comp set — no
    // indication, no best picks, no price verdict from this source.
    // The subject block still returns (and is cached).
    if (rows.length < 3) {
      console.log('[realie-comps] insufficient comps=' + rows.length + ' address=' + input.address);
      rows.forEach(c => { c.exactBedBath = exactBedBathFor(subject, c, false); });
      const body = Object.assign({}, base, {
        matched: false,
        error: 'insufficient_comps',
        compsReturned: rows.length,
        comps: null,
        /* All returned sales still show for context (unstarred — fewer
           than 3 returned can never price a deal). */
        allSales: allSalesOut({ best: [], candidates: [], unverified: [],
          excluded: rows.map(c => ({ comp: c, reason: 'fewer than 3 verified sales returned — context only, not used in math' })) }),
        tokensSpent,
      });
      return json(200, corsHeaders, body); /* thin set: no 30d cache */
    }

    const comps = shapeCompsResult(analyzed, rows.length);
    console.log('[realie-comps] raw=' + rows.length + ' candidates=' + analyzed.candidates.length
      + ' best=' + analyzed.best.length + ' radius=' + stepUsed.radius
      + ' months=' + stepUsed.timeFrame + ' tokens=' + tokensSpent
      + ' address=' + input.address);
    const body = Object.assign({}, base, {
      matched: true,
      comps,
      tokensSpent,
    });
    await cacheWrite(event, key, body);
    return json(200, corsHeaders, body);
  } catch (err) {
    console.error('[realie-comps]', err && err.message);
    return json(502, corsHeaders, { source: 'realie', error: 'upstream_failed' });
  }
};

// Offline checks for realie-comps-regression.js (no network).
exports._test = {
  SUBJECT_URL,
  COMPS_URL,
  CACHE_STORE,
  parseAddress,
  normalizeAddress,
  parseInput,
  cacheKeyFor,
  buildSubjectUrl,
  buildCompsUrl,
  haversineMiles,
  bathTotal,
  realiePropertyType,
  lastPricedSale,
  mapRealieSubject,
  buildFieldAudit,
  mapRealieComp,
  saleFlagsFor,
  isFactLessComp,
  isMissingCount,
  bedBathLabel,
  isLotForBedBathGate,
  analyzeComps, subjectVerificationFor, classifyPropertyType, compTypeGate, buildCompAuditTrail,
  areaMedianPpsf,
  distressedReason,
  WIDEN_STEPS,
  shapeCompsResult,
  exactBedBathFor,
  allSalesOut,
  screenContextRows,
  screenCachedComps, backfillGate, legacyCacheKeyFor,
  subjectMatchesInput,
  subjectMatchDetail,
  contextReferenceMedian,
  mapUpstreamError,
  _setStore(store) { _storeOverride = store; },
  _clearMemCache() { _memCache.clear(); },
};
