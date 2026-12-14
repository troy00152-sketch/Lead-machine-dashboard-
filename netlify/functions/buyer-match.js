// netlify/functions/buyer-match.js
// Buyer Match Ai — XLeads-style investor matching for the dashboard.
// Ranks the national buyer database (buyers-data.js) against a subject
// property and returns investors with match scores, portfolio
// stats and contacts — same shape as XLeads' Buyer Match Ai tab.
//
// Dashboard calls:
//   POST /.netlify/functions/buyer-match
//   body: { zip, city, state, price, filters: {
//     investorType: 'all'|'flipper'|'landlord',
//     entityType: 'all'|'individual'|'entity',
//     minProps, maxProps, minPortfolio, maxPortfolio, minAvg, maxAvg,
//     excludeHighVolume: bool },
//     offset: 0-based index into the ranked list (default 0),
//     limit: buyers per page, 1-100 (default 100) }
// Pagination (Dec 11, 2026 — Troy: Buyer Match showed "top 100" with
// no way to see the rest of the 1,000+ matches in the Command Center).
// The ranked list is scored + sorted once, then sliced by offset/limit,
// so page 2 (offset 100) is buyers 101-200 in the SAME ranking order —
// no buyer repeats, none is skipped. Callers that send no offset/limit
// get exactly the old top-100 response.
// Response: { total, database, offset, limit, buyers: [ {name, city, state, zip, score,
//   portfolioCount, portfolioValue, avgPurchase, flips, isFlipper,
//   isLandlord, isEntity, highVolume, phones: [{phone,type,dnc}], emails } ] }

const BUYERS = require('./buyers-data.js');

// ---- Location normalization (L15, Nov 28, 2026) ----
// Same helpers as dashboard-ai.js — keep in sync. A malformed state
// ("NC, NC", "Greenville, NC", "North Carolina") collapses to one valid
// 2-letter code, and a bare state code is never treated as a city, so a
// "City, ST" string from any caller (Dashboard AI tool, buyer tab, blast)
// normalizes to the same subject. See dashboard-ai.js for the full
// root-cause note (parseAddress "Greenville, NC" -> city "NC" + the
// substring city match that ranked Winchester/Cincinnati OH above NC).
const US_STATES = new Set(['AL', 'AK', 'AZ', 'AR', 'CA', 'CO', 'CT', 'DE', 'DC', 'FL', 'GA', 'HI', 'ID', 'IL', 'IN', 'IA', 'KS', 'KY', 'LA', 'ME', 'MD', 'MA', 'MI', 'MN', 'MS', 'MO', 'MT', 'NE', 'NV', 'NH', 'NJ', 'NM', 'NY', 'NC', 'ND', 'OH', 'OK', 'OR', 'PA', 'RI', 'SC', 'SD', 'TN', 'TX', 'UT', 'VT', 'VA', 'WA', 'WV', 'WI', 'WY']);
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
function normalizeState(raw) {
  if (raw == null) return '';
  const s = String(raw).trim();
  if (!s) return '';
  const named = US_STATE_NAMES[s.toLowerCase()];
  if (named) return named;
  const found = [];
  s.toUpperCase().split(/[^A-Z]+/).forEach((tok) => {
    if (tok.length === 2 && US_STATES.has(tok) && found.indexOf(tok) === -1) found.push(tok);
  });
  return found.length ? found[0] : '';
}
function normalizeCity(raw, state) {
  let c = String(raw == null ? '' : raw).trim();
  if (!c) return '';
  if (c.indexOf(',') !== -1) c = c.split(',')[0].trim();
  if (/^[A-Za-z]{2}$/.test(c) && US_STATES.has(c.toUpperCase())) return '';
  if (state && c.toUpperCase() === state) return '';
  return c;
}
function normalizeSubject(subj) {
  const s = subj || {};
  let state = normalizeState(s.state || '');
  let city = s.city || '';
  if (!state && typeof city === 'string' && city.indexOf(',') !== -1) {
    state = normalizeState(city.split(',').slice(1).join(','));
  }
  city = normalizeCity(city, state);
  const zip = String(s.zip == null ? '' : s.zip).replace(/\D/g, '').slice(0, 5);
  return { city, state, zip };
}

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

function geoScore(b, subj) {
  // Subject is normalized at the handler, but normalize defensively so a
  // direct caller passing state "NC, NC" or city "NC" gets the same fix.
  const s = normalizeSubject(subj);
  const zip = s.zip || '';
  const city = (s.city || '').toLowerCase().trim();
  const state = s.state || '';
  if (zip && b.z && zip === b.z) return 40;
  // City match is an exact element of the buyer's city list (b.ct is an
  // array of lowercase cities) AND the buyer's state list must contain
  // the deal state. Same-name city in another state earns NO city
  // credit (Dec 14, 2026: Birmingham, MI buyers scored 34 on a
  // Birmingham, AL deal and outranked Alabama buyers at 14/24;
  // Greenville SC/NC and Jacksonville NC/FL are the same trap). It
  // falls through to the state check, which it fails.
  if (city && state && b.ct.includes(city) && b.st.includes(state)) return 38;
  if (state && b.st.includes(state)) {
    if (zip && b.z && zip.slice(0, 3) === b.z.slice(0, 3)) return 24;
    return 14;
  }
  return 0;
}

function priceScore(b, price) {
  if (!price || !b.ap) return 12;
  const ratio = price / b.ap;
  const dist = Math.abs(Math.log2(ratio));
  return Math.max(0, Math.round(30 * (1 - dist / 2)));
}

function activityScore(b) {
  return Math.min(20, Math.round(6 + b.pc * 0.28));
}

function strategyScore(b) {
  if (b.f && b.l) return 10;
  if (b.f || b.l) return 8;
  return 5;
}

function passesFilters(b, f) {
  if (!f) return true;
  if (f.excludeHighVolume && b.hv) return false;
  if (f.investorType === 'flipper' && !b.f) return false;
  if (f.investorType === 'landlord' && !b.l) return false;
  if (f.entityType === 'individual' && b.e) return false;
  if (f.entityType === 'entity' && !b.e) return false;
  if (f.minProps && b.pc < +f.minProps) return false;
  if (f.maxProps && b.pc > +f.maxProps) return false;
  if (f.minPortfolio && b.pv < +f.minPortfolio) return false;
  if (f.maxPortfolio && b.pv > +f.maxPortfolio) return false;
  if (f.minAvg && b.ap < +f.minAvg) return false;
  if (f.maxAvg && b.ap > +f.maxAvg) return false;
  return true;
}

exports.handler = async (event) => {
  const headers = { 'Content-Type': 'application/json' };
  if (event.httpMethod !== 'POST') {
    return { statusCode: 405, headers, body: JSON.stringify({ error: 'Method Not Allowed' }) };
  }
  let req;
  try { req = JSON.parse(event.body || '{}'); } catch { req = {}; }
  // DNC lookup (Dec 14, 2026): the Text buyer composer asks here for
  // BOTH Buyer Match and Master Buyers, so both modals read the same
  // DNC source (this dataset). Master Buyers' client bundle carries
  // no DNC flag and used to warn on every buyer. Any DNC flag on the
  // number wins (fail closed); unknown number -> dnc: null.
  if (req.dncLookup) {
    const want = digits10(req.dncLookup);
    let found = false;
    let dnc = false;
    if (want.length === 10) {
      for (const b of BUYERS) {
        for (const p of (b.ph || [])) {
          if (digits10(p[0]) === want) { found = true; if (p[2]) dnc = true; }
        }
      }
    }
    return { statusCode: 200, headers, body: JSON.stringify({ found, dnc: found ? dnc : null }) };
  }
  // L15: normalize the subject at the door — "NC, NC" / "Greenville, NC"
  // / "North Carolina" all collapse to state "NC", a bare state code is
  // never a city. Every caller benefits; geoScore normalizes again
  // defensively for direct callers.
  const subj = normalizeSubject({ zip: req.zip || '', city: req.city || '', state: req.state || '' });
  const price = +req.price || 0;
  const filters = req.filters || {};
  // Pagination: offset into the ranked list, limit per page (1-100).
  // Garbage in → first page; a limit over 100 is clamped, never trusted.
  const offset = Math.max(0, Math.floor(+req.offset || 0));
  const limit = Math.min(100, Math.max(1, Math.floor(+req.limit || 100)));
  const vmap = await loadVerifiedMap(event);

  const scored = [];
  for (const b of BUYERS) {
    if (!passesFilters(b, filters)) continue;
    const g = geoScore(b, subj);
    if (g === 0) continue;
    let score = Math.min(99, g + priceScore(b, price) + activityScore(b) + strategyScore(b));
    // Verified buyers rank first (+20) — they close.
    let verified = null;
    for (const p of (b.ph || [])) {
      const rec = vmap[digits10(p[0])];
      if (rec) { verified = rec; break; }
    }
    if (verified) score = Math.min(99, score + 20);
    if (score < 35) continue;
    scored.push({ b, score, verified });
  }
  scored.sort((x, y) => y.score - x.score || y.b.pc - x.b.pc);
  const top = scored.slice(offset, offset + limit).map(({ b, score, verified }) => ({
    name: b.n,
    city: b.ct[0] || '', state: b.st[0] || '', zip: b.z || '',
    areas: b.ct, states: b.st,
    score,
    verified: !!verified, verifiedHow: verified ? verified.how : '',
    portfolioCount: b.pc, portfolioValue: b.pv, avgPurchase: b.ap, flips: b.fl,
    isFlipper: !!b.f, isLandlord: !!b.l, isEntity: !!b.e, highVolume: !!b.hv,
    phones: b.ph.map(p => ({ phone: p[0], type: p[1], dnc: !!p[2] })),
    emails: b.em,
    mailingAddress: b.ma || '',
  }));
  return {
    statusCode: 200, headers,
    body: JSON.stringify({ total: scored.length, database: BUYERS.length, offset, limit, buyers: top }),
  };
};

// Offline checks (no network): node -e "const b=require('./buyer-match.js'); console.log(b._test.normalizeState('NC, NC'))"
exports._test = { geoScore, normalizeState, normalizeCity, normalizeSubject };
