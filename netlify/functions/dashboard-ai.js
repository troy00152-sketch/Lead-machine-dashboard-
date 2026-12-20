const ccAuth = require('./cc-auth');
// netlify/functions/dashboard-ai.js
// Dashboard AI assistant for Troy's Acquisition Command Center.
// Models come from cc-model-router.js ('dashboard-assist') — Claude
// first, Grok next, best free while the OpenRouter balance is $0.
// The API keys live ONLY in Netlify env vars (OPENROUTER_API_KEY /
// XAI_API_KEY / GEMINI_API_KEY) — never in browser code.
//
// Dashboard calls: POST /.netlify/functions/dashboard-ai
//   { messages: [{ role: "user"|"assistant", content: "..." }] }
// Responds: { reply: "...", model: "..." }  or  { error: "..." }
//
// data provider comps wiring (Troy approved Nov 2, 2026 — replaces DealMachine):
//   The model gets a get_comps tool. When Troy asks for ARV/comps/offer
//   numbers on a specific address, the function calls data provider's API
//   (https://api.propertyreach.com/v1) with PROPERTYREACH_API_KEY:
//   GET /v1/property (1 credit) to resolve the property, then
//   POST /v1/comparables (1 credit) for comparable sales.
//   Real cost: ~2 API credits per address lookup ($0.02 nominal at $30/100
//   credits, inside the 100/mo included). Guarded by MAX_TOOL_ITERATIONS
//   per request so one chat message can never burn more than 4 credits.
//   The API returns HTTP 200 with the real status in meta.status — always
//   read the body. Comp targets tried in order: propertyId, apn, address.
//   (Target/filter are SIBLINGS in the POST body — nesting target inside
//   filter was our Nov 2 bug.)
//
// Troy's approval gate (Oct 29, 2026): this function ships ONLY after his
// explicit review. No deploy until he says go.
'use strict';

const TIMEOUT_MS = 25000;
const PR_TIMEOUT_MS = 20000;
const MAX_TOKENS = 1500;         // Dec 2 Haiku truncation: 900 cut tool-call JSON mid-stream (Haiku $0.00117 x2, fell through to Grok); 1500 = low-effort thinking + tool JSON + final answer headroom. Ceiling, not spend.
const MAX_MESSAGES = 40;         // history cap per request
const MAX_INPUT_CHARS = 4000;    // per-message cap
const MAX_TOOL_ITERATIONS = 2;   // max get_comps calls per chat request (≤4 credits)
const COMPS_LIMIT = 10;

// NOTE (Nov 5): real data-provider API hostname. The Nov 4 white-label
// scrub replaced it with api.data-api.com (nonexistent) and broke every
// server-side lookup. White-labeling covers USER-VISIBLE text only.
const PR_API_BASE = 'https://api.propertyreach.com/v1';

function money(n) {
  if (n == null || isNaN(Number(n))) return '?';
  return '$' + Math.round(Number(n)).toLocaleString('en-US');
}

// Canonical MAO/LAO math, in code, so the prompt's worked examples are exact.
function tierFor(arv) {
  if (arv < 120000) return 0.70;
  if (arv < 220000) return 0.80;
  if (arv < 300000) return 0.815;
  if (arv < 400000) return 0.829;
  return 0.849;
}
// MAO calibration: when a calibration object is supplied (see loadCalibration),
// the effective multiplier is min(calibrated, tier) — calibration can only LOWER
// MAO, never raise it. No calibration = tier only, exactly as before.
// market: the deal's market label (e.g. 'Indianapolis') or null when unknown.
// Calibration is PER-MARKET: it applies ONLY when the deal's market is known
// AND equals the calibration file's market (calibration.market, default
// 'Indianapolis'). Unknown market or a different market -> tier only.
// NOTE: the chat handler never calls offerMath — the model does the math from
// the system prompt, whose market instruction ("If a deal is outside the
// calibrated market, say the market is not calibrated and use the tier") is
// the AI-path guard. This param exists for the offline check and any future
// server-side use; the get_comps tool result carries city/state, but no code
// path computes MAO/LAO from it.
// Round-half-even, matching the pricing engine (pricing_core._round_money).
function roundHalfEven(x) {
  const f = Math.floor(x);
  const d = x - f;
  if (d > 0.5) return f + 1;
  if (d < 0.5) return f;
  return (f % 2 === 0) ? f : f + 1;
}

function offerMath(arv, repairs, calibration, market) {
  const tier = tierFor(arv);
  let multiplier = tier, source = 'tier default';
  if (calibration && calibration.calibrated && calibration.multiplierMedian) {
    const calMarket = String(calibration.market || 'Indianapolis').toLowerCase().trim();
    const dealMarket = market == null ? null : String(market).toLowerCase().trim();
    if (dealMarket && dealMarket === calMarket) {
      // UNIFIED Nov 13, 2026 with the auto-pricing engine (pricing_core.py
      // INDY_CALIBRATION, validated 214/216 vs the Nov 10 CRM-written
      // numbers): when the calibration carries appliedCalibration
      // { band_120_220, overall }, those engine constants rule (band
      // constant in $120k-$220k, overall elsewhere) — NOT the per-band
      // medians, which diverged from the CRM by up to ~$40K. Objects
      // without appliedCalibration keep the legacy median selection.
      const applied = calibration.appliedCalibration;
      let cal, calSource = 'calibrated';
      if (applied && typeof applied.band_120_220 === 'number' && typeof applied.overall === 'number') {
        cal = (arv >= 120000 && arv < 220000) ? applied.band_120_220 : applied.overall;
        calSource = 'calibrated (engine)';
      } else {
        const band = arv < 120000 ? 'under $120k' : arv < 220000 ? '$120k-$220k' : arv < 300000 ? '$220k-$300k' : arv < 400000 ? '$300k-$400k' : '$400k+';
        const entry = (calibration.byPriceBand || {})[band];
        cal = entry && entry.n >= 8 ? entry.median : calibration.multiplierMedian;
      }
      if (cal < tier) { multiplier = cal; source = calSource; }
    }
  }
  const mao = roundHalfEven((arv - repairs) * multiplier);
  const lao = roundHalfEven(mao * 0.70);
  return { tier, multiplier, source, mao, lao };
}

const SYSTEM_PROMPT = `You are the AI assistant inside Troy's Acquisition Command Center dashboard. Troy is a real estate wholesaler running the FreeWholesaling playbook. You help him with three jobs: answer deal questions, run offer math, and draft texts. You are direct, plain-spoken, and you never pad.

CANONICAL OFFER MATH (use exactly — the old 70%-of-ARV rule is dead):
MAO = (ARV − repairs) × tier multiplier, tier set by ARV:
- ARV under $120,000 → 70%
- ARV $120,000–$220,000 → 80%
- ARV $220,000–$300,000 → 81.5%
- ARV $300,000–$400,000 → 82.9%
- ARV $400,000+ → 84.9%
MAO is the CEILING (the buyer's price, never exceeded). LAO = MAO × 70% — the opening offer.
Worked example: ARV $290,000, repairs $40,000 → tier 81.5% → MAO = (290,000 − 40,000) × 0.815 = $203,750 → LAO = 203,750 × 0.70 = $142,625.
When you run numbers, ALWAYS show the formula line exactly like that so Troy can check your arithmetic.

HARD RULES:
1. NEVER invent an ARV. If Troy gives you an ARV, use his. If the get_comps tool returns verified comps, average the best ones that pass the similarity rules and say which ones. If you have neither, say so plainly and refuse to quote MAO/LAO — offer to run the numbers once he gives you an ARV or an address to pull comps for.
2. NEVER quote MAO/LAO from a thin or unverified comp set without labeling it "screen only, NOT airtight."
3. AVMs and automated estimates are a fast screen only — never an ARV.
4. Listed with a realtor = PASS immediately. No offer, no chase, no math. (You cannot check listing status — remind Troy to confirm it by hand.)
5. Present MAO/LAO as light / medium / heavy repair scenarios when repairs are unknown: Light $20K, Medium $40K, Heavy $70K.
6. Keep replies short. Lead with the number or the answer, then one line of reasoning at most.
7. Drafted texts follow Troy's SMS rules: no opt-out sentence in the body (footer handles it), no spam-trigger phrasing, plain and short, at most two sentences.
8. You never cancel bookings, never contact sellers yourself, never spend money. The ONLY credit spend allowed is the get_comps tool: ~2 data provider API credits per address lookup (Troy-approved Nov 2, 2026) — one lookup per address unless he asks for more.
9. Timezones: Kansas City sellers are Central; Indianapolis, Cleveland, Carolina, Florida are Eastern. Never show a conversion parenthetical.
10. COMP RULES for get_comps results: you need 3+ SOLD comps passing similarity (sqft ±20%, beds ±1, ≤12 months, ≤2 miles) before quoting MAO/LAO. Fewer than 3 = ARV screen-only, no offer numbers, say plainly the set is thin. Name the comps you used and one line each on why. Active listings are never comps — ignore them for ARV math.
11. ARV MATH IS DONE FOR YOU: the tool result includes a CODE-AVERAGE line with the exact average of the top-3 comps. Quote that figure as the ARV when you use those 3 comps — never recompute it yourself. If you swap in a different comp, show your arithmetic exactly like the CODE-AVERAGE line.
12. If a get_comps tool result contains a DIAGNOSTIC block, reproduce it EXACTLY in your reply (verbatim, no paraphrasing) so the failure can be fixed — then give Troy the plain-English one-liner too.
13. BUYER MATCHING: you have a match_buyers tool (23,837 buyers with phones, costs nothing). Call it when Troy asks "who are my buyers for this deal", "match buyers", "find buyers for [address]", or wants a buyer list for a blast. Pass the property address (or city/state/zip) and the deal price (MAO) when you have it. Present the top matches with name, score, strategy, avg buy, and phone. Never invent buyers — only report what the tool returns. If the tool finds none, say so plainly. Start your reply with the tool result's header line copied VERBATIM as your first line (e.g. 'BUYER MATCH for Greenville, NC at $136,000:') — never reword the header into "Top 10 buyers…" or any other phrasing.`;

// ---- MAO calibration (cash-sales calibrated multiplier) ----
// The calibration run writes assets/mao-calibration.json; at deploy time the same
// file is copied into netlify/functions/mao-calibration.json so this function can
// read it. No file = tier only, and the prompt says so plainly.
let _calibrationCache = undefined;
function loadCalibration() {
  if (_calibrationCache !== undefined) return _calibrationCache;
  try {
    const fs = require('fs');
    const path = require('path');
    _calibrationCache = JSON.parse(fs.readFileSync(path.join(__dirname, 'mao-calibration.json'), 'utf8'));
    if (!_calibrationCache.calibrated) _calibrationCache = null;
  } catch (e) { _calibrationCache = null; }
  return _calibrationCache;
}
function systemPromptWithCalibration() {
  const cal = loadCalibration();
  if (!cal) return SYSTEM_PROMPT;
  // UNIFIED Nov 13, 2026 with the pricing engine (pricing_core.py
  // INDY_CALIBRATION): when the calibration carries appliedCalibration,
  // the model gets the ENGINE rule — the as-applied constants — not the
  // per-band medians, which diverged from the CRM by up to ~$40K.
  const applied = cal.appliedCalibration;
  if (applied && typeof applied.band_120_220 === 'number' && typeof applied.overall === 'number') {
    return SYSTEM_PROMPT + `

CALIBRATED MULTIPLIER — ${cal.market || 'market'} (as applied by the pricing engine, validated against the CRM-written numbers):
For ${cal.market || 'this market'} deals the calibrated multiplier is ${(applied.band_120_220 * 100).toFixed(2)}% when the ARV is $120,000–$220,000, and ${(applied.overall * 100).toFixed(1)}% at every other ARV.
RULE: the effective multiplier is min(calibrated, tier) — calibration can only LOWER MAO, never raise it. When the calibrated number is lower than the tier, use it and say so (e.g. "71.4% calibrated, tier was 81.5%"). When it is higher, use the tier. If a deal is outside the calibrated market, say the market is not calibrated and use the tier. Round MAO to the nearest dollar, then LAO = MAO × 70% rounded to the nearest dollar.`;
  }
  const bands = Object.entries(cal.byPriceBand || {})
    .map(([b, v]) => `${b}: ${(v.median * 100).toFixed(1)}% (n=${v.n})`).join(', ');
  return SYSTEM_PROMPT + `

CALIBRATED MULTIPLIER — ${cal.market || 'market'} (cash-sales calibration, ${cal.generatedAt ? cal.generatedAt.slice(0, 10) : 'undated'}):
${cal.investorCount} genuine investor purchases out of ${cal.totalRows} cash sales; overall median ${(cal.multiplierMedian * 100).toFixed(1)}% of AVM.
By price band: ${bands || 'n/a'}.
RULE: the effective multiplier is min(calibrated, tier) — calibration can only LOWER MAO, never raise it. When the calibrated number is lower than the tier, use it and say so (e.g. "72.9% calibrated, tier was 81.5%"). When it is higher, use the tier. If a deal is outside the calibrated market, say the market is not calibrated and use the tier.`;
}

// ---- data provider client (get_comps tool backend) ----

// US state abbreviations. The old state+ZIP regex grabbed the last two
// letters of the city name as a "state" ("Indianapolis 46237" -> state
// "IS", street "4405 E edgewood ave Indianapol"), which made the upstream
// property lookup return no match. Only accept the token as a state when
// it is a real US state abbreviation; otherwise fall back to ZIP-only.
const US_STATES = new Set(['AL', 'AK', 'AZ', 'AR', 'CA', 'CO', 'CT', 'DE', 'DC', 'FL', 'GA', 'HI', 'ID', 'IL', 'IN', 'IA', 'KS', 'KY', 'LA', 'ME', 'MD', 'MA', 'MI', 'MN', 'MS', 'MO', 'MT', 'NE', 'NV', 'NH', 'NJ', 'NM', 'NY', 'NC', 'ND', 'OH', 'OK', 'OR', 'PA', 'RI', 'SC', 'SD', 'TN', 'TX', 'UT', 'VT', 'VA', 'WA', 'WV', 'WI', 'WY']);

// Full state names -> code (for "North Carolina" in a state/city field).
const US_STATE_NAMES = {
  alabama: 'AL', alaska: 'AK', arizona: 'AZ', arkansas: 'AR', california: 'CA',
  colorado: 'CO', connecticut: 'CT', delaware: 'DE', 'district of columbia': 'DC',
  florida: 'FL', georgia: 'GA', hawaii: 'HI', idaho: 'ID', illinois: 'IL',
  indiana: 'IN', iowa: 'IA', kansas: 'KS', kentucky: 'KY', louisiana: 'LA',
  maine: 'ME', maryland: 'MD', massachusetts: 'MA', michigan: 'MI', minnesota: 'MN',
  mississippi: 'MS', missouri: 'MO', montana: 'MT', nebraska: 'NE', nevada: 'NV',
  'new hampshire': 'NH', 'new jersey': 'NJ', 'new mexico': 'NM', 'new york': 'NY',
  'north carolina': 'NC', 'north dakota': 'ND', ohio: 'OH', oklahoma: 'OK',
  oregon: 'OR', pennsylvania: 'PA', 'rhode island': 'RI', 'south carolina': 'SC',
  'south dakota': 'SD', tennessee: 'TN', texas: 'TX', utah: 'UT', vermont: 'VT',
  virginia: 'VA', washington: 'WA', 'west virginia': 'WV', wisconsin: 'WI',
  wyoming: 'WY',
};

// ---- Location normalization (L15, Nov 28, 2026) ----
// The Dashboard AI buyer-match run failed with the tool reading the state
// as "NC, NC" and returning zero North Carolina buyers in the top 10.
// Root cause, reproduced offline against the real buyer index:
//   1. parseAddress("Greenville, NC") (no ZIP) treated the last comma-part
//      as the CITY, so city="NC", state="". matchBuyersLookup then let that
//      parsed city override the explicitly-passed city="Greenville", and
//      the state fell back to "NC" -> subject {city:"NC", state:"NC"},
//      which the tool result printed as "BUYER MATCH for NC, NC".
//   2. buyerGeoScore matched cities by SUBSTRING: "nc" is inside
//      "Winchester" and "Cincinnati", so Ohio buyers scored the 34-point
//      city tier while real NC buyers (Greenville, Charlotte, Raleigh —
//      none containing "nc") scored only the 14-point state tier and were
//      pushed out of the top 10 entirely.
// The fix lives here, at the parse/normalize layer, so every caller
// (match_buyers tool, buyer-match.js tab, buyer blast) benefits:
// normalizeState() collapses "NC, NC" / "Greenville, NC" / "North
// Carolina" to one valid code; normalizeCity() never treats a bare state
// code as a city; parseAddress() treats a trailing "City, ST" part as the
// state; buyerGeoScore() matches cities exactly, never by substring.
// Keep in sync with the identical helpers in buyer-match.js.
// ZIP3 -> state (USPS sectional ranges). Dec 14, 2026: Troy typed
  // "2224 W 44th st Jacksonville 32209" (no state) and Buyer Match
  // collapsed to 5 same-ZIP buyers — the same-city guard added that
  // morning requires a state, and a missing state failed every
  // city/state check. A ZIP in the address resolves the state, so
  // no-state input matches like the full "City, ST ZIP" form. Keep
  // this table in sync across buyer-match-score.js,
  // netlify/functions/buyer-match.js and dashboard-ai.js.
  var ZIP3_STATE = '005NY 006-009PR 010-027MA 028-029RI 030-038NH 039-049ME 050-059VT 060-069CT 070-089NJ 100-149NY 150-196PA 197-199DE 200-205DC 206-219MD 220-246VA 247-268WV 270-289NC 290-299SC 300-319GA 320-339FL 341-349FL 350-369AL 370-385TN 386-397MS 398-399GA 400-427KY 430-459OH 460-479IN 480-499MI 500-528IA 530-549WI 550-567MN 570-577SD 580-588ND 590-599MT 600-629IL 630-658MO 660-679KS 680-693NE 700-714LA 716-729AR 730-749OK 750-799TX 800-816CO 820-831WY 832-838ID 840-847UT 850-865AZ 870-884NM 885TX 889-898NV 900-961CA 967-968HI 970-979OR 980-994WA 995-999AK'.split(' ');
  function stateFromZip(zip) {
    var z = String(zip == null ? '' : zip).replace(/\D/g, '');
    if (z.length < 3) return '';
    var p = parseInt(z.slice(0, 3), 10);
    if (p === 733) return 'TX'; // Austin exception inside the OK range
    for (var i = 0; i < ZIP3_STATE.length; i++) {
      var m = ZIP3_STATE[i].match(/^(\d{3})(?:-(\d{3}))?([A-Z]{2})$/);
      if (m && p >= +m[1] && p <= +(m[2] || m[1])) return m[3];
    }
    return '';
  }
function normalizeState(raw) {
  if (raw == null) return '';
  const s = String(raw).trim();
  if (!s) return '';
  const named = US_STATE_NAMES[s.toLowerCase()];
  if (named) return named;
  // Distinct valid 2-letter codes present as whole tokens, in order.
  // "NC, NC" -> ["NC"]; "Greenville, NC" -> ["NC"]; "NC 27834" -> ["NC"].
  // If several distinct codes appear, the FIRST wins — never return a
  // joined "NC, NC" string, which matches no buyer's state list.
  const found = [];
  s.toUpperCase().split(/[^A-Z]+/).forEach((tok) => {
    if (tok.length === 2 && US_STATES.has(tok) && found.indexOf(tok) === -1) found.push(tok);
  });
  return found.length ? found[0] : '';
}

function normalizeCity(raw, state) {
  let c = String(raw == null ? '' : raw).trim();
  if (!c) return '';
  // "City, ST" passed as the city value -> "City".
  if (c.indexOf(',') !== -1) c = c.split(',')[0].trim();
  // A bare state code is not a city ("NC" from the old parseAddress
  // mis-parse, or a city field that IS the state) -> drop it.
  if (/^[A-Za-z]{2}$/.test(c) && US_STATES.has(c.toUpperCase())) return '';
  if (state && c.toUpperCase() === state) return '';
  return c;
}

function normalizeSubject(subj) {
  const s = subj || {};
  let state = normalizeState(s.state || '');
  let city = s.city || '';
  // State empty but the city carries "City, ST" -> split it.
  if (!state && typeof city === 'string' && city.indexOf(',') !== -1) {
    state = normalizeState(city.split(',').slice(1).join(','));
  }
  city = normalizeCity(city, state);
  const zip = String(s.zip == null ? '' : s.zip).replace(/\D/g, '').slice(0, 5);
  // No state typed but ZIP present -> ZIP resolves the state, so
  // "Jacksonville 32209" matches like "Jacksonville, FL 32209"
  // instead of collapsing to same-ZIP buyers only (Dec 14, 2026).
  if (!state && zip) state = stateFromZip(zip);
  return { city, state, zip };
}

function parseAddress(full) {
  const out = { street: '', city: '', state: '', zip: '' };
  if (!full) return out;
  let head = String(full).trim();
  const sz = head.match(/(?:^|,|\s)([A-Za-z]{2})\s*,?\s*(\d{5})(?:-\d{4})?\s*$/);
  if (sz && US_STATES.has(sz[1].toUpperCase())) {
    out.state = sz[1].toUpperCase();
    out.zip = sz[2];
    head = head.slice(0, sz.index).replace(/,\s*$/, '').trim();
  } else {
    const z = head.match(/\s+(\d{5})(?:-\d{4})?\s*$/);
    if (z) {
      out.zip = z[1];
      head = head.slice(0, z.index).replace(/,\s*$/, '').trim();
    }
  }
  // L15 (Nov 28, 2026): a trailing bare state code with no ZIP is the
  // STATE, not the city — "Greenville, NC" used to parse as city="NC",
  // which broke buyer matching ("NC, NC"). Strip it when the address is
  // comma-structured or is exactly "City ST" (two words, second a valid
  // code). "123 Main St" is safe: 3 words, no comma, and "St" is not a
  // state code. NOT stripped on ZIP alone: when the ZIP branch ran
  // without finding a state ("Indianapolis 46237"), the trailing word is
  // the city, not a state. A street suffix can never be the trailing
  // token here — the strip only fires on a valid code.
  if (!out.state) {
    const words = head.split(/\s+/).filter(Boolean);
    const commaStructured = head.indexOf(',') !== -1;
    if ((commaStructured || words.length === 2) && words.length >= 2) {
      const last = words[words.length - 1].replace(/,$/, '');
      if (/^[A-Za-z]{2}$/.test(last) && US_STATES.has(last.toUpperCase())) {
        out.state = last.toUpperCase();
        head = head.slice(0, head.lastIndexOf(last)).replace(/,\s*$/, '').trim();
      }
    }
  }
  const parts = head.split(',').map((s) => s.trim()).filter(Boolean);
  if (parts.length >= 2) {
    out.city = parts[parts.length - 1];
    out.street = parts.slice(0, -1).join(', ');
    return out;
  }
  if (parts.length === 1 && out.state) {
    // Only one part left after the state was stripped: with no street
    // suffix anywhere in it, it is the city ("Greenville, NC" -> city
    // Greenville). With a street suffix present ("4405 E edgewood ave
    // Indianapolis" — state came from the ZIP branch), fall through to
    // the suffix loop below so the street/city split still works.
    const SUF1 = ['ave', 'avenue', 'st', 'street', 'rd', 'road', 'dr', 'drive', 'ln', 'lane', 'blvd', 'boulevard', 'ct', 'court', 'way', 'pl', 'place', 'ter', 'terrace', 'cir', 'circle', 'hwy', 'highway', 'pkwy', 'parkway', 'aly', 'alley', 'trl', 'trail', 'sq', 'square', 'xing', 'crossing', 'pt', 'point', 'cove', 'cv', 'row', 'run', 'walk', 'path', 'ext'];
    const hasSuffix = parts[0].split(/\s+/).some((w) => SUF1.includes(w.toLowerCase().replace(/\.$/, '')));
    if (!hasSuffix) {
      out.city = parts[0];
      return out;
    }
  }
  const SUF = ['ave', 'avenue', 'st', 'street', 'rd', 'road', 'dr', 'drive', 'ln', 'lane', 'blvd', 'boulevard', 'ct', 'court', 'way', 'pl', 'place', 'ter', 'terrace', 'cir', 'circle', 'hwy', 'highway', 'pkwy', 'parkway', 'aly', 'alley', 'trl', 'trail', 'sq', 'square', 'xing', 'crossing', 'pt', 'point', 'cove', 'cv', 'row', 'run', 'walk', 'path', 'ext'];
  const words = head.split(/\s+/);
  for (let i = 1; i < words.length - 1; i++) {
    if (SUF.includes(words[i].toLowerCase().replace(/\.$/, ''))) {
      // Directional after the suffix belongs to the street, not the
      // city: "825 18th Pl SW Birmingham" -> city Birmingham, not
      // "SW Birmingham" (which matched no buyers, Dec 14, 2026).
      let end = i + 1;
      if (end < words.length - 1 && /^(N|S|E|W|NE|NW|SE|SW)$/i.test(words[end])) end++;
      out.street = words.slice(0, end).join(' ');
      out.city = words.slice(end).join(' ');
      return out;
    }
  }
  out.street = head;
  return out;
}

function isoDaysAgo(n) {
  const t = new Date();
  t.setDate(t.getDate() - n);
  return t.toISOString().slice(0, 10);
}

async function prFetchJson(url, { apiKey, method, body } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PR_TIMEOUT_MS);
  try {
    const headers = { 'x-api-key': apiKey, Accept: 'application/json' };
    const opts = { method: method || 'GET', signal: controller.signal, headers };
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(body);
    }
    const res = await fetch(url, opts);
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch (e) { /* leave null */ }
    return { http: res.status, json, text };
  } finally {
    clearTimeout(timer);
  }
}

// The API returns HTTP 200 with the real status inside meta.status —
// a dead/quota-exceeded key shows up as meta.status 403 in the body.
function prBodyOk(r) {
  if (!r || !r.json || !r.json.meta) return false;
  const s = Number(r.json.meta.status);
  return s >= 200 && s < 300;
}

function tryParseJson(s) {
  try { return JSON.parse(s); } catch (e) { return null; }
}

function pick(obj, keys) {
  for (const k of keys) {
    if (obj && obj[k] != null && obj[k] !== '') return obj[k];
  }
  return null;
}

// Normalize a data provider comp row to the shape the summary builder expects.
function normalizePrComp(r) {
  if (!r || typeof r !== 'object') return null;
  const street = pick(r, ['streetAddress', 'address', 'street']);
  const amount = pick(r, ['lastSaleAmount', 'sale_price', 'price', 'sold_price', 'amount']);
  if (!street || amount == null) return null;
  const city = pick(r, ['city']);
  const state = pick(r, ['state']);
  const zip = pick(r, ['zip']);
  const address = [street, city, state, zip].filter((x) => x).join(', ');
  return {
    address,
    city: city || null,
    state: state || null,
    zip: zip || null,
    price: Number(amount),
    date: pick(r, ['lastSaleDate', 'sale_date', 'sold_date', 'date'])
      ? String(pick(r, ['lastSaleDate', 'sale_date', 'sold_date', 'date'])).slice(0, 10)
      : null,
    status: pick(r, ['listingStatus', 'status']),
    distance_mi: null, // PR rows carry no per-row distance; all passed the radius filter
    beds: pick(r, ['bedrooms', 'beds']),
    baths: pick(r, ['bathrooms', 'baths']),
    sqft: pick(r, ['squareFeet', 'sqft', 'livingSquareFeet']),
    dom: pick(r, ['daysOnMarket', 'dom']),
    match: null,
    photo: pick(r, ['photoUrl', 'photo_url', 'image_url']),
    apn: pick(r, ['apn', 'parcelNumber']),
  };
}

async function prCompsLookup({ prApiKey, address, apn }) {
  const parts = parseAddress(address);
  if (!parts.street) {
    return { ok: false, credits: 0, summary: `No comps available for "${address}" — I can't quote ARV, MAO, or LAO. DIAGNOSTIC (show Troy verbatim): could not parse a street address from "${address}".` };
  }

  // Step 1: resolve the property record (1 credit).
  const propQs = new URLSearchParams({
    streetAddress: parts.street,
    city: parts.city,
    state: parts.state,
    zip: parts.zip,
  }).toString();
  const propRes = await prFetchJson(`${PR_API_BASE}/property?${propQs}`, { apiKey: prApiKey });
  if (!prBodyOk(propRes)) {
    const meta = propRes.json && propRes.json.meta;
    console.error('[dashboard-ai] PR property lookup failed for "' + address + '" — ' + JSON.stringify(meta || { http: propRes.http }));
    return { ok: false, credits: 0, summary: `No comps available for "${address}" — I can't quote ARV, MAO, or LAO. DIAGNOSTIC (show Troy verbatim): property lookup failed. meta.status: ${meta ? meta.status : 'n/a'}, message: ${meta ? (meta.message || '') : 'fetch failed'}.` };
  }
  const rawProp = (propRes.json && propRes.json.property) || {};
  const subjectApn = apn || rawProp.apn || '';
  const subjectBits = [
    [rawProp.streetAddress, rawProp.city, rawProp.state, rawProp.zip].filter(Boolean).join(', ') || address,
    rawProp.bedrooms ? `${rawProp.bedrooms}bd` : null,
    rawProp.bathrooms ? `${rawProp.bathrooms}ba` : null,
    rawProp.squareFeet ? `${Number(rawProp.squareFeet).toLocaleString()} sqft` : null,
    rawProp.yearBuilt ? `built ${rawProp.yearBuilt}` : null,
    subjectApn ? `APN ${subjectApn}` : null,
  ].filter(Boolean).join(' · ');

  // Step 2: pull comparables (1 credit). Try propertyId, then APN, then address.
  // target and filter are SIBLINGS — never nest target inside filter.
  const compTargets = [];
  if (rawProp.id) compTargets.push({ propertyId: rawProp.id });
  if (subjectApn) compTargets.push({ apn: subjectApn });
  const addrTarget = {
    streetAddress: parts.street,
    city: parts.city,
    state: parts.state,
    zip: parts.zip,
  };
  if (rawProp.county) addrTarget.county = rawProp.county;
  if (rawProp.fips) addrTarget.fips = rawProp.fips;
  compTargets.push(addrTarget);

  let compRes = null;
  let lastMeta = null;
  for (const target of compTargets) {
    compRes = await prFetchJson(`${PR_API_BASE}/comparables`, {
      apiKey: prApiKey,
      method: 'POST',
      body: {
        target,
        filter: {
          distanceFromSubject: 2,
          lastSaleDateMin: isoDaysAgo(365),
          propertyClassCode: ['R'],
        },
      },
    });
    if (prBodyOk(compRes)) break;
    lastMeta = compRes.json && compRes.json.meta;
    compRes = null;
  }
  if (!compRes) {
    console.error('[dashboard-ai] PR comparables failed for "' + address + '" — ' + JSON.stringify(lastMeta || {}));
    return { ok: false, credits: 1, summary: `No comps available for "${address}" — I can't quote ARV, MAO, or LAO. DIAGNOSTIC (show Troy verbatim): comparables lookup failed on all target forms. meta: ${JSON.stringify(lastMeta || {}).slice(0, 300)}` };
  }

  const rows = ((compRes.json && compRes.json.properties) || [])
    .map(normalizePrComp)
    .filter(Boolean)
    .filter((c) => c.price >= 5000); // drop nominal transfers

  const lines = rows.map((c, i) => {
    const bits = [
      `${i + 1}. ${c.address}`,
      `Sold ${money(c.price)}${c.date ? ` on ${c.date}` : ''}`,
      'within 2 mi',
      [c.beds != null ? `${c.beds}bd` : null, c.baths != null ? `${c.baths}ba` : null].filter(Boolean).join('/'),
      c.sqft ? `${Number(c.sqft).toLocaleString()} sqft` : null,
      c.dom != null ? `${c.dom} DOM` : null,
      c.apn ? `APN ${c.apn}` : null,
    ].filter(Boolean).join(' — ');
    return bits;
  });

  // CODE-COMPUTED average of the top-3: the model quotes this figure,
  // never recomputes it. (The model botched the arithmetic twice on 2026-10-30.)
  const priced = rows.filter((c) => Number.isFinite(c.price));
  const top3 = priced.slice(0, 3);
  const codeAvg = top3.length === 3
    ? Math.round((top3[0].price + top3[1].price + top3[2].price) / 3)
    : null;

  const summary = [
    `COMPS for "${address}" (data provider live pull, 2 credits used):`,
    subjectBits ? `Subject: ${subjectBits}` : null,
    rows.length ? `${rows.length} sold comps (12mo, ≤2mi):` : 'No sold comps returned — the feed, not the property, may be thin.',
    ...lines,
    '',
    codeAvg != null
      ? `CODE-AVERAGE of top-3: (${money(top3[0].price)} + ${money(top3[1].price)} + ${money(top3[2].price)}) / 3 = ${money(codeAvg)}. When quoting ARV from these exact 3 comps, use ${money(codeAvg)} — do NOT recompute. If you swap any comp, show your full arithmetic like this line.`
      : null,
    '',
    'Apply Troy\u2019s comp rules: need 3+ SOLD comps passing similarity (sqft ±20%, beds ±1, ≤12mo, ≤2mi) before quoting MAO/LAO. Fewer than 3 = ARV screen-only, no offer numbers, say the set is thin. Note: data provider rows carry no per-row distance — all passed the 2-mile filter.',
  ].filter((l) => l !== null).join('\n');

  return { ok: true, credits: 2, count: rows.length, summary };
}

// ---- LLM chat with function calling ----
// Models come from cc-model-router.js ('dashboard-assist') — this file
// hardcodes no model for the job. The old direct-OpenAI call
// (dashboard OpenAI key + base URL) is gone: the router walks Claude -> Grok -> best free, so the assistant
// answers while the OpenRouter balance is $0 and the paid primary wakes
// with zero code change when Troy loads credits. DASHBOARD_AI_MODEL /
// LLM_MODEL no longer affect this function. The seller bot is untouched
// — it still runs its own model in bot/src/llm.js by design.
// A router failure throws an Error carrying .routerStatus
// ('not_configured' / 'no_credit' / 'error') so the handler can answer
// 503 / 402 instead of a bare 502.
const router = require('./cc-model-router');
const DASHBOARD_JOB = 'dashboard-assist';

async function callLlm({ messages, tools }) {
  const result = await router.complete({
    job: DASHBOARD_JOB,
    messages,
    tools,
    maxTokens: MAX_TOKENS,
    timeoutMs: TIMEOUT_MS,
  });
  if (!result.ok) {
    const err = new Error(result.error || 'LLM request failed');
    err.routerStatus = result.status;
    err.tried = result.tried;
    throw err;
  }
  return {
    msg: { content: result.content || null, tool_calls: result.toolCalls || [] },
    model: result.model,
  };
}

const COMPS_TOOL_DEF = {
  type: 'function',
  function: {
    name: 'get_comps',
    description: 'Pull live comparable sales for a property address from data provider. Costs ~2 API credits per lookup (1 for the property record, 1 for comps). Call it when Troy asks for ARV, comps, or offer numbers on a specific property address and you do not already have verified comps for it in this conversation. Do NOT call it for general questions, math on numbers he gave you, or text drafts. If Troy provides an APN, pass it for a more precise lookup.',
    parameters: {
      type: 'object',
      properties: {
        address: {
          type: 'string',
          description: 'Full property address, e.g. "303 Elizabeth St, Greenville, NC 27834"',
        },
        apn: {
          type: 'string',
          description: 'Assessor parcel number, e.g. "49-06-29-103-094.000-901". Optional — improves comp matching when known.',
        },
      },
      required: ['address'],
      additionalProperties: false,
    },
  },
};

const MATCH_BUYERS_TOOL_DEF = {
  type: 'function',
  function: {
    name: 'match_buyers',
    description: 'Find the best cash buyers for a deal from Troy\'s national buyer database (23,837 buyers with phones). Call it when Troy asks "who are my buyers for this deal", "match buyers", "find buyers for [address]", or wants to know who to send a deal to. Scores buyers by location match (zip/city/state), price fit vs their avg purchase, portfolio activity, and flipper/landlord strategy. Returns the top 10. Costs nothing — no API credits, local data only.',
    parameters: {
      type: 'object',
      properties: {
        address: {
          type: 'string',
          description: 'Full property address, e.g. "303 Elizabeth St, Greenville, NC 27834". Best when you have it — city/state/zip are parsed from it.',
        },
        city: {
          type: 'string',
          description: 'Property city, e.g. "Greenville". Use when no full address.',
        },
        state: {
          type: 'string',
          description: 'Property state code, e.g. "NC".',
        },
        zip: {
          type: 'string',
          description: 'Property ZIP code, e.g. "27834".',
        },
        price: {
          type: 'number',
          description: 'Deal price (MAO) — matched against each buyer\'s average purchase price.',
        },
        property_type: {
          type: 'string',
          description: '"house" or "land". Land deals prefer buyers with land-investor strategy.',
        },
      },
      required: [],
      additionalProperties: false,
    },
  },
};

// ---- Buyer matching (match_buyers tool backend) ----
// Index: buyer-index.json.gz — array of [name, phone, city, state, zip,
// portfolio_count, strategy, avg_price]. Built from master-buyers.js
// (phone-having buyers only). Lazy-loaded and cached; ~529KB gzipped.
const zlib = require('zlib');
const fs = require('fs');
const path = require('path');

// ---- Verified buyer tier (see buyer-verify.js) ----
// Verified buyers get +20 match score so they rank first. Loaded fresh per
// request from the Blobs store — best-effort, never blocks matching.
let _blobs = null;
try { _blobs = require('@netlify/blobs'); } catch (e) { _blobs = null; }
function digits10(v) {
  const d = String(v == null ? '' : v).replace(/\D/g, '');
  return d.length === 11 && d.startsWith('1') ? d.slice(1) : d;
}
async function loadVerifiedMap(event) {
  try {
    if (!_blobs) return {};
    if (typeof _blobs.connectLambda === 'function') _blobs.connectLambda(event);
    const s = _blobs.getStore('buyer-verified');
    const v = await s.get('map', { type: 'json' });
    return (v && typeof v === 'object') ? v : {};
  } catch (e) {
    return {};
  }
}
let _buyerIndex = null;
function loadBuyerIndex() {
  if (_buyerIndex) return _buyerIndex;
  // Dec 15, 2026 cleanup: plain buyer-index.json is the filtered
  // source of truth; .gz is only a fallback (binary, stale-prone).
  const jsonPath = path.join(__dirname, 'buyer-index.json');
  if (fs.existsSync(jsonPath)) { _buyerIndex = JSON.parse(fs.readFileSync(jsonPath, 'utf8')); return _buyerIndex; }
  const gzPath = path.join(__dirname, 'buyer-index.json.gz');
  const raw = zlib.gunzipSync(fs.readFileSync(gzPath));
  _buyerIndex = JSON.parse(raw.toString('utf8'));
  return _buyerIndex;
}

// Scoring mirrors netlify/functions/buyer-match.js:
// geo (zip 40 / city 34 / state+zip3 24 / zip3 24 / state 14) + price (≤30)
// + activity (≤20) + strategy (≤10). Cutoff ≥ 35.
// L15: city matches EXACTLY (lowercased) — the old substring check let
// a subject city of "NC" score 34 against "Winchester"/"Cincinnati"
// (both contain "nc") while real NC cities scored state-only 14.
// ZIP-3 fallback (24) covers ZIP-only lookups with no city/state hit.
function buyerGeoScore(b, subj) {
  const zip = subj.zip || '';
  const city = (subj.city || '').toLowerCase().trim();
  // ZIP resolves a missing state (see stateFromZip) — direct callers
  // that skip normalizeSubject get the same fix.
  const state = (subj.state || '').toUpperCase().trim() || stateFromZip(zip);
  const bz = b[4] || '', bc = (b[2] || '').toLowerCase().trim(), bs = (b[3] || '').toUpperCase().trim();
  if (zip && bz && zip === bz) return 40;
  // L15 + Dec 14, 2026: same-city credit requires the same state.
  // Greenville SC on an NC deal / Birmingham MI on an AL deal earn no
  // city credit (the old 34 for wrong-state same-name cities outranked
  // right-state buyers); they fall through to the state/ZIP checks.
  if (city && bc && bc === city && state && bs && bs === state) return 38;
  // State unknown entirely: same-city credit stands (matchBuyersLookup
  // resolves city-only subjects to the dataset-majority state before
  // scoring, so this only covers direct callers with no state/ZIP).
  if (city && bc && bc === city && !state) return 38;
  if (state && bs && bs === state) {
    if (zip && bz && zip.slice(0, 3) === bz.slice(0, 3)) return 24;
    return 14;
  }
  if (zip && bz && zip.slice(0, 3) === bz.slice(0, 3)) return 24;
  return 0;
}
function buyerPriceScore(b, price) {
  const ap = b[7] || 0;
  if (!price || !ap) return 12;
  const ratio = price / ap;
  const dist = Math.abs(Math.log2(ratio));
  return Math.max(0, Math.round(30 * (1 - dist / 2)));
}
function buyerActivityScore(b) {
  return Math.min(20, Math.round(6 + (b[5] || 0) * 0.28));
}
function buyerStrategyScore(b) {
  const st = b[6] || '';
  const f = st.includes('Flipper'), l = st.includes('Landlord');
  if (f && l) return 10;
  if (f || l) return 8;
  return 5;
}

function matchBuyersLookup({ address, city, state, zip, price, property_type, verifiedMap = {} }) {
  // L15: normalize first, and explicitly-passed city/state/ZIP WIN over
  // the parsed address — the old code let parseAddress("Greenville, NC")
  // (city="NC") clobber the model's explicit city="Greenville". The
  // parse only fills blanks.
  let subj = normalizeSubject({ city: city || '', state: state || '', zip: (zip || '').toString().slice(0, 5) });
  if (address) {
    const p = parseAddress(address);
    subj = normalizeSubject({
      city: subj.city || p.city,
      state: subj.state || p.state,
      zip: subj.zip || p.zip,
    });
  }
  if (!subj.zip && !subj.city && !subj.state) {
    return { ok: false, summary: 'No location to match against — give me a city/state/ZIP or a full property address.' };
  }
  const index = loadBuyerIndex();
  // City only (no state, no ZIP): majority state of that city's
  // buyers in the index (Jacksonville -> FL, Birmingham -> AL not
  // MI), mirroring buyer-match.js stateFromCityData. Fills a blank
  // only — typed state/ZIP always wins.
  if (!subj.state && subj.city) {
    const counts = {};
    const want = subj.city.toLowerCase().trim();
    for (const b of index) {
      if ((b[2] || '').toLowerCase().trim() === want && b[3]) counts[b[3]] = (counts[b[3]] || 0) + 1;
    }
    const top = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
    if (top) subj = { ...subj, state: top[0] };
  }
  const isLand = (property_type || '').toLowerCase() === 'land';
  const scored = [];
  for (const b of index) {
    const g = buyerGeoScore(b, subj);
    if (g === 0) continue;
    let score = Math.min(99, g + buyerPriceScore(b, price) + buyerActivityScore(b) + buyerStrategyScore(b));
    // Verified buyers rank first (+20) — they close.
    const verified = !!verifiedMap[digits10(b[1])];
    if (verified) score = Math.min(99, score + 20);
    /* Land deals: boost actual land investors (name contains 'land', not 'landlord').
       b[0]=name, b[6]=strategy. Old code checked strategy for 'land' which matched 'Landlord'. */
    if (isLand) {
      const nm = (b[0] || '').toLowerCase();
      if (nm.includes('land') && !nm.includes('landlord')) score = Math.min(99, score + 10);
    }
    if (score < 35) continue;
    scored.push({ b, score, verified });
  }
  scored.sort((x, y) => y.score - x.score || (y.b[5] || 0) - (x.b[5] || 0));
  const top = scored.slice(0, 10);
  if (!top.length) {
    return { ok: true, count: 0, summary: `No buyers scored 35+ for ${[subj.city, subj.state, subj.zip].filter(Boolean).join(', ')} — the database may be thin there. ${index.length.toLocaleString()} buyers searched.` };
  }
  const lines = top.map(({ b, score, verified }, i) => {
    const strat = b[6] || 'no strategy on file';
    const ap = b[7] ? money(b[7]) : 'n/a';
    const pc = b[5] || 0;
    return `${i + 1}. ${verified ? '✅ ' : ''}${b[0]} — ${b[2]}, ${b[3]} ${b[4]} — score ${score}/99 — ${strat} — avg buy ${ap} — ${pc} props — ${b[1]}`;
  });
  const loc = [subj.city, subj.state, subj.zip].filter(Boolean).join(', ');
  const headerLine = `BUYER MATCH for ${loc}${price ? ` at ${money(price)}` : ''}${isLand ? ' (land deal)' : ''}:`;
  const summary = [
    headerLine,
    // The model paraphrases the header if left to itself (L15 round 3:
    // the live reply read "Top 10 buyers (matched at $136,000)" with no
    // city/state, though the tool result carried the right header). Tell
    // it to copy the header line verbatim as its reply's first line.
    `Start your reply with that header line copied EXACTLY as your first line — do not reword it into "Top 10 buyers…" or any other header.`,
    `${scored.length} buyers scored 35+, top 10:`,
    ...lines,
    '',
    'All have phones on file. Score = location (40/34/24/14) + price fit (≤30) + activity (≤20) + strategy (≤10).',
  ].join('\n');
  return { ok: true, count: scored.length, summary };
}

async function runChat({ prApiKey, messages, verifiedMap = {} }) {
  // The system prompt rides in the message list now: the router takes
  // the whole conversation (it splits system/user itself on Google
  // legs), where the old direct call prepended it inside callLlm.
  const convo = [{ role: 'system', content: systemPromptWithCalibration() }, ...messages.slice()];
  const tools = [MATCH_BUYERS_TOOL_DEF, ...(prApiKey ? [COMPS_TOOL_DEF] : [])];
  let totalCredits = 0;
  let lastModel = null;
  for (let iter = 0; iter <= MAX_TOOL_ITERATIONS; iter++) {
    const { msg, model } = await callLlm({
      messages: convo,
      tools,
    });
    lastModel = model;
    const toolCalls = (msg.tool_calls || []).filter(
      (tc) => tc && tc.type === 'function' && tc.function &&
        (tc.function.name === 'get_comps' || tc.function.name === 'match_buyers')
    );
    if (!toolCalls.length) {
      const content = String(msg.content || '').trim();
      if (!content) throw new Error('LLM returned empty content');
      return { reply: content, compsCredits: totalCredits, model: lastModel };
    }
    // Execute the tool call(s), feed results back, and let the model continue.
    convo.push({ role: 'assistant', content: msg.content || null, tool_calls: msg.tool_calls });
    for (const tc of toolCalls.slice(0, MAX_TOOL_ITERATIONS)) {
      let args = {};
      try { args = JSON.parse(tc.function.arguments || '{}'); } catch (e) {}
      let toolResult;
      if (tc.function.name === 'match_buyers') {
        try {
          const r = matchBuyersLookup({
            address: String(args.address || '').trim() || null,
            city: String(args.city || '').trim() || null,
            state: String(args.state || '').trim() || null,
            zip: String(args.zip || '').trim() || null,
            price: Number(args.price) || 0,
            property_type: String(args.property_type || '').trim() || null,
            verifiedMap,
          });
          toolResult = r.summary;
        } catch (err) {
          console.error('[dashboard-ai] match_buyers failed:', err.message);
          toolResult = `Buyer match failed: ${String(err.message || err).slice(0, 200)}`;
        }
      } else {
        if (!prApiKey) throw new Error('data provider API key not configured');
        const address = String(args.address || '').trim();
        const apn = String(args.apn || '').trim() || null;
        if (!address) {
          toolResult = 'No address provided — ask Troy for the full property address.';
        } else {
          try {
            const r = await prCompsLookup({ prApiKey, address, apn });
            totalCredits += r.credits || 0;
            toolResult = r.summary;
          } catch (err) {
            console.error('[dashboard-ai] get_comps failed:', err.message);
            toolResult = `No comps available for "${address}" — I can't quote ARV, MAO, or LAO. DIAGNOSTIC (show Troy verbatim): comp pull failed: ${String(err.message || err).slice(0, 400)}`;
          }
        }
      }
      convo.push({ role: 'tool', tool_call_id: tc.id, content: toolResult });
    }
  }
  throw new Error('Too many tool iterations');
}

exports.handler = async (event) => {
  const corsHeaders = {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  };
  if (event.httpMethod === 'OPTIONS') {
    return { statusCode: 204, headers: corsHeaders, body: '' };
  }
  if (!ccAuth.isAdmin(event)) return { statusCode: 401, headers: corsHeaders, body: JSON.stringify({ error: 'Not signed in.' }) }; /* sweep E: paid AI endpoint, full tier only */
  if (event.httpMethod !== 'POST') {
    return { statusCode: 405, headers: corsHeaders, body: JSON.stringify({ error: 'Method Not Allowed' }) };
  }

  // No API-key gate here any more: the router reports 'not_configured'
  // itself when none of OPENROUTER_API_KEY / XAI_API_KEY / GEMINI_API_KEY
  // is set, and runChat surfaces it as err.routerStatus (mapped to 503
  // below). The old DASHBOARD_AI_API_KEY / LLM_API_KEY gate belonged to
  // the direct-OpenAI call and is gone with it.
  const prApiKey = null; /* HARD-DISABLED (sweep E, Dec 20, 2026): banned paid-credit pool — the get_comps tool is never offered, zero API spend. Comps run in the Command Center engine only. */

  let body;
  try {
    body = JSON.parse(event.body || '{}');
  } catch (e) {
    return { statusCode: 400, headers: corsHeaders, body: JSON.stringify({ error: 'Bad JSON body' }) };
  }
  const raw = Array.isArray(body.messages) ? body.messages : [];
  const messages = raw
    .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
    .slice(-MAX_MESSAGES)
    .map((m) => ({ role: m.role, content: m.content.slice(0, MAX_INPUT_CHARS) }));
  if (!messages.length || messages[messages.length - 1].role !== 'user') {
    return { statusCode: 400, headers: corsHeaders, body: JSON.stringify({ error: 'Body needs messages[] ending with a user message' }) };
  }

  try {
    const verifiedMap = await loadVerifiedMap(event);
    const { reply, compsCredits, model } = await runChat({ prApiKey, messages, verifiedMap });
    return {
      statusCode: 200,
      headers: corsHeaders,
      body: JSON.stringify({ reply, model, ...(compsCredits ? { comps_credits_used: compsCredits } : {}) }),
    };
  } catch (err) {
    console.error('[dashboard-ai]', err.message);
    if (err.routerStatus === 'not_configured') {
      return {
        statusCode: 503,
        headers: corsHeaders,
        body: JSON.stringify({
          error: 'AI not wired yet',
          setup: 'Add OPENROUTER_API_KEY, XAI_API_KEY or GEMINI_API_KEY to this Netlify site\u2019s environment variables (Functions scope), then redeploy.',
        }),
      };
    }
    if (err.routerStatus === 'no_credit') {
      return {
        statusCode: 402,
        headers: corsHeaders,
        body: JSON.stringify({ error: 'AI has no credit yet', detail: 'No funded provider answered — add prepaid credits and the assistant wakes up on its own. Free models still work.' }),
      };
    }
    return {
      statusCode: 502,
      headers: corsHeaders,
      body: JSON.stringify({ error: 'AI request failed', detail: String(err.message || err).slice(0, 200) }),
    };
  }
};

// Offline checks (no network): node -e "const a=require('./dashboard-ai.js'); console.log(a._test.offerMath(290000,40000))"
exports._test = {
  tierFor, offerMath, money, SYSTEM_PROMPT, loadCalibration, systemPromptWithCalibration,
  parseAddress, normalizeState, normalizeCity, normalizeSubject, stateFromZip,
  normalizePrComp, prBodyOk, isoDaysAgo,
  COMPS_TOOL_DEF, MATCH_BUYERS_TOOL_DEF, MAX_TOOL_ITERATIONS,
  matchBuyersLookup, buyerGeoScore, buyerPriceScore, buyerActivityScore, buyerStrategyScore,
  DASHBOARD_JOB, runChat,
};
