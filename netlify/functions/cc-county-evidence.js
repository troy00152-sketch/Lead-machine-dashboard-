// cc-county-evidence.js — permanent nationwide Approved path (Troy Dec 20, 2026).
// Free county GIS/assessor only. No paid APIs, Realie/RentCast off.
// Subject facts (bed/bath/sqft/year/type/manufactured/units) + nearby
// recorded-sale anchors (price/date/source/record ref). A sale is
// "verified" only with address + price>0 + recorded-sale status +
// non-generic county source + parcel/deed reference + valid date.
// Where a county hides sale prices, anchors stay context and the
// read stays honest Screen — never fake Approved.
'use strict';
const ccAuth = require('./cc-auth');
let countyLegal = null;
try { countyLegal = require('./cc-county-legal'); } catch (e) { countyLegal = null; }
let enrich = null;
try { enrich = require('./cc-property-enrichment'); } catch (e) { enrich = null; }

const STATES = ['AL','AK','AZ','AR','CA','CO','CT','DE','FL','GA','HI','ID','IL','IN','IA','KS','KY','LA','ME','MD','MA','MI','MN','MS','MO','MT','NE','NV','NH','NJ','NM','NY','NC','ND','OH','OK','OR','PA','RI','SC','SD','TN','TX','UT','VT','VA','WA','WV','WI','WY'];
/* Adapter registry: every state routes somewhere. Wired county
   adapters return evidence; the rest return honest Screen with the
   reason, so a new county adapter plugs in without gate changes. */
const ADAPTERS = {};
for (const s of STATES) ADAPTERS[s] = { kind: 'official-screen', reason: 'wired to best free official source for ' + s + '; Screen where no public sale price — never fake Approved' };
ADAPTERS.NC = { kind: 'nc-onemap-ncpts' };
ADAPTERS.FL = { kind: 'fl-duval-broward-gis' };
ADAPTERS.IN = { kind: 'in-marion-gis' };
ADAPTERS.AL = { kind: 'al-jefferson-gis' };

const NC_CITY_COUNTY = { greenville: 'Pitt', kinston: 'Lenoir', washington: 'Beaufort', pantego: 'Beaufort', chocowinity: 'Beaufort', aurora: 'Beaufort', bath: 'Beaufort', belhaven: 'Beaufort' };

function clean(v) { const s = String(v == null ? '' : v).replace(/\s+/g, ' ').trim(); return s || null; }
function num(v) { const n = Number(v); return (v != null && v !== '' && isFinite(n)) ? n : null; }
function escSql(s) { return String(s || '').replace(/'/g, "''").replace(/[%_]/g, ''); }
function parseAddress(address) {
  const parts = String(address || '').split(',').map(x => x.trim()).filter(Boolean);
  const tail = parts.slice(1).join(' ') || String(address || '');
  const _ms = [...tail.matchAll(/\b([A-Z]{2})\b\s*(\d{5})?/gi)];
  const m = _ms.find(x => x[2]) || _ms[_ms.length - 1] || null;
  let street = parts[0] || '', city = parts[1] || '';
  if (parts.length < 2) {
    const mm = String(address || '').match(/^(.+?)\s+([A-Za-z ]+?)\s+([A-Z]{2})\s+(\d{5})\s*$/i);
    if (mm) { street = mm[1].trim(); city = mm[2].trim(); }
  }
  if (city && m && city.toUpperCase() === m[1].toUpperCase()) city = '';
  return { street, city, state: m ? m[1].toUpperCase() : '', zip: (m && m[2]) || '' };
}
/* Reproducibility (Dec 20): county anchor sets changed load-to-load
   when GIS feature order changed — dedupe kept the FIRST copy of a
   house and the 40-cap sort had no total-order tie-break, so equal
   distance/date rows entered/left the cap by fetch order. Total
   order everywhere; most-complete copy wins dedupe. */
function anchorTie(a, b) {
  return String((a && a.address) || '').toLowerCase().localeCompare(String((b && b.address) || '').toLowerCase()) ||
    ((Number(a && a.amount) || 0) - (Number(b && b.amount) || 0)) ||
    String((b && b.date) || '').localeCompare(String((a && a.date) || '')) ||
    String((a && (a.sourceRef || a.apn || a.parcel || a.deedRef || a.source)) || '')
      .localeCompare(String((b && (b.sourceRef || b.apn || b.parcel || b.deedRef || b.source)) || ''));
}
function etDayOf(ms) {
  try { return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms)); }
  catch (e) { return new Date(ms).toISOString().slice(0, 10); }
}
/* Normalized evidence cache key: surface forms of one house
   ('123 Main Street, Greenville, NC 27834' vs '123 MAIN ST
   Greenville NC' vs street/city/state fields) must hit ONE entry,
   or each form re-fetches flaky GIS and re-rolls the anchor set. */
const _SUF = { street:'st', avenue:'ave', road:'rd', drive:'dr', lane:'ln', court:'ct', place:'pl', boulevard:'blvd', circle:'cir', trail:'trl', parkway:'pkwy', highway:'hwy', terrace:'ter', west:'w', east:'e', north:'n', south:'s', northwest:'nw', northeast:'ne', southwest:'sw', southeast:'se' };
function evidenceCacheKey(query) {
  const q = Object.assign({}, query || {});
  if (!q.street && q.address) Object.assign(q, parseAddress(q.address));
  const norm = (x) => String(x || '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter(Boolean)
    .map((t) => _SUF[t] || t.replace(/^(\d+)(?:st|nd|rd|th)$/, '$1')).join('-');
  const street = norm(String(q.street || '').replace(/#.*$/, ' ').replace(/\b(?:apt|unit|ste|suite)\b.*$/i, ' '));
  const city = norm(q.city), state = String(q.state || '').toLowerCase().trim();
  const zip = String(q.zip || '').replace(/\D/g, '').slice(0, 5);
  const county = norm(String(q.county || '').replace(/\bcounty\b/i, ''));
  return 'ev8-density2:' + [street, city, state, zip || 'nozip', county || 'nocounty'].join('-'); /* Dec21: orphan sets enriched under arbitrary cap order */
}
async function fetchJson(url, opts, fetchFn, timeoutMs) {
  const f = fetchFn || fetch;
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs || 9000) : null;
  try {
    const r = await f(url, Object.assign({}, opts || {}, ctrl ? { signal: ctrl.signal } : {}));
    if (timer) clearTimeout(timer);
    if (!r || r.ok === false) return null;
    return await r.json();
  } catch (e) { if (timer) clearTimeout(timer); return null; }
}
async function fetchText(url, opts, fetchFn, timeoutMs) {
  const f = fetchFn || fetch;
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs || 8000) : null;
  try {
    const r = await f(url, Object.assign({ headers: { 'User-Agent': 'Mozilla/5.0 (compatible; CommandCenter/1.0)' } }, opts || {}, ctrl ? { signal: ctrl.signal } : {}));
    if (timer) clearTimeout(timer);
    if (!r || r.ok === false) return null;
    return await r.text();
  } catch (e) { if (timer) clearTimeout(timer); return null; }
}
async function fetchBuffer(url, fetchFn, timeoutMs) {
  const f = fetchFn || fetch;
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs || 9000) : null;
  try {
    const r = await f(url, Object.assign({ headers: { 'User-Agent': 'Mozilla/5.0 (compatible; CommandCenter/1.0)', Referer: 'https://maps.indy.gov/AssessorPropertyCards/index.html' } }, ctrl ? { signal: ctrl.signal } : {}));
    if (timer) clearTimeout(timer);
    if (!r || r.ok === false || !r.arrayBuffer) return null;
    return Buffer.from(await r.arrayBuffer());
  } catch (e) { if (timer) clearTimeout(timer); return null; }
}
function centroidOf(geom) {
  if (geom && isFinite(geom.x) && isFinite(geom.y)) return { lon: geom.x, lat: geom.y };
  const rings = (geom && geom.rings) || [];
  let x = 0, y = 0, n = 0;
  for (const ring of rings) for (const pt of ring) { x += pt[0]; y += pt[1]; n++; }
  return n ? { lon: x / n, lat: y / n } : null;
}
function milesBetween(a, b) {
  if (!a || !b) return null;
  const R = 3958.8, dLat = (b.lat - a.lat) * Math.PI / 180, dLon = (b.lon - a.lon) * Math.PI / 180;
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * Math.PI / 180) * Math.cos(b.lat * Math.PI / 180) * Math.sin(dLon / 2) ** 2;
  return Math.round(2 * R * Math.asin(Math.sqrt(s)) * 100) / 100;
}
function validSaleDate(v, nowMs) {
  if (!v) return null;
  const t = typeof v === 'number' ? v : Date.parse(v);
  if (!isFinite(t)) return null;
  const now = nowMs || Date.now();
  if (t > now + 864e5 || t < Date.parse('1990-01-01')) return null;
  return new Date(t).toISOString().slice(0, 10);
}
/* Verified-anchor gate — mirrors auditSaleEvidence exactly, plus
   date required here (dateless county rows never price). */
function verifyAnchor(a, nowMs) {
  const missing = [];
  if (!a || !a.address) missing.push('property identity');
  /* Dec 20 30-state run: MN anchor "Oxford Street" (no house
     number) verified+selected — a street alone is not a property. */
  else if (!/^\d+\s/.test(String(a.address).trim())) missing.push('property identity (no house number)');
  if (!(num(a && a.amount) > 0)) missing.push('reported sale price');
  const status = String((a && (a.soldStatus || a.status)) || '').toLowerCase();
  if (!(a && a.sold === true) && !/^(sold|closed|sale closed|recorded sale)$/.test(status)) missing.push('actual sold status');
  const generic = /^(verified feed|gemini live search|canonical.*|seed.*|feed|source|source not recorded|not recorded|unavailable|missing|unknown|n\/a)$/i;
  if (!a || !a.source || generic.test(String(a.source).trim())) missing.push('identifiable source name');
  if (!a || !(a.sourceRef || a.apn || a.parcel || a.deedRef)) missing.push('source record/reference');
  const date = validSaleDate(a && a.date, nowMs);
  if (!date) missing.push('valid sale date');
  return { verified: missing.length === 0, missing, date };
}
function finalizeAnchors(list, subjectAddr, nowMs, subjectFacts) {
  const subj = String(subjectAddr || '').toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim();
  const byKey = new Map();
  const completeness = (a) => ['date','beds','baths','sqft','distance','sourceRef','apn','source']
    .filter((f) => a[f] != null && a[f] !== '').length + (verifyAnchor(a, nowMs).verified ? 4 : 0);
  for (const a of list || []) {
    if (!a || !a.address) continue;
    const key = String(a.address).toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim();
    if (!key || key === subj) continue;
    const prev = byKey.get(key);
    if (!prev || completeness(a) > completeness(prev) ||
        (completeness(a) === completeness(prev) && anchorTie(a, prev) < 0)) byKey.set(key, a);
  }
  const out = [...byKey.values()].map((a) => {
    const v = verifyAnchor(a, nowMs);
    const missing = v.missing.slice();
    /* Dec 23 (43 Cherry): a VACANT land sale ($360K, 0 Victoria Dr)
       counted as a verified anchor for a 3bd house. Verified sale
       != qualified house comp: vacant/land anchors never verify
       against a house subject (beds/sqft/SFR on record). Lot
       subjects keep land anchors. */
    const subjHouse = !!(subjectFacts && ((subjectFacts.beds > 0) || (subjectFacts.sqft > 0) ||
      /single family|sfr|residence|dwelling/i.test(String(subjectFacts.propertyType || ''))));
    /* Dec 24 Plainfield flip: Marion type "RES ONE FAMILY PLATTED
       LOT-510" is a HOUSE class (510) — bare "platted lot" substring
       marked every enriched house vacant, verified 5->0 run to run
       depending on enrichment timing. Vacant only on explicit vacant/
       land-only wording or buildings=0 WITH no dwelling specs. */
    const _dwelling = (a.beds > 0) || (a.sqft > 0) ||
      /one family|single family|sfr|residence|dwelling|manufactured|duplex/i.test(String(a.propertyType || ''));
    const anchorVacant = !_dwelling && (/\bvacant\b|land only/i.test(String(a.propertyType || '')) ||
      a.buildings === 0);
    if (subjHouse && anchorVacant) missing.push('vacant/land sale — not a house comp');
    /* Dec25 field-by-field (deep research): provenance per field,
       sqft definition labeled, date basis, distance method,
       joint completeness, qualified-sale flag. No gate change. */
    const _src = String(a.source || '');
    return Object.assign({}, a, { date: v.date || a.date || null,
      verified: missing.length === 0, verifyMissing: missing,
      sqftDefinition: a.sqft > 0 ? (/PAO|PRC|CAPture|NCPTS|assessor|CAMA/i.test(_src)
        ? 'assessor_living_heated_area' : 'assessor_building_area') : null,
      dateBasis: 'recorded_sale_date', retrievedDate: new Date(nowMs || Date.now()).toISOString().slice(0, 10),
      distanceMethod: a.distance != null ? (a.distanceSource || 'parcel_centroid_haversine') : null,
      qualified: missing.length === 0 && num(a.amount) >= 10000,
      completeness: { bed: a.beds != null, bath: a.baths != null, sqft: a.sqft > 0,
        price: num(a.amount) > 0, date: !!v.date, coords: a.distance != null } });
  });
  const fresh = out.filter(a => !a.date || a.date >= new Date((nowMs || Date.now()) - 10 * 365.25 * 864e5).toISOString().slice(0, 10));
  /* Phase10: spec-complete anchors first so the 40-cap cannot crowd
     out qualified comps with nearer spec-less sales (CT condo pool). */
  const specScore = a => (a.beds != null && a.baths != null && a.sqft > 0 ? 2 : (a.sqft > 0 ? 1 : 0));
  /* Dec24 dense: 40-cap sorted distance-before-date, so nearer old
     spec-complete sales could crowd out a proven exact T1 sale
     (exact bed/bath, GLA+-20%, <=12mo, <=1mi, not widened) in a
     dense pool. Retention only — tier gate decides Approved. */
  const exactScore = a => (subjectFacts && subjectFacts.beds > 0 && subjectFacts.baths > 0 &&
    subjectFacts.sqft > 0 && Number(a.beds) === Number(subjectFacts.beds) &&
    Number(a.baths) === Number(subjectFacts.baths) && a.sqft > 0 &&
    Math.abs(a.sqft - subjectFacts.sqft) <= 0.20 * subjectFacts.sqft &&
    a.distance != null && a.distance <= 1 && !a.widenedArea && a.date &&
    (nowMs || Date.now()) - Date.parse(a.date) <= 365 * 864e5 ? 1 : 0);
  const typeScore = a => (subjectFacts && subjectFacts.propertyType && a.propertyType === subjectFacts.propertyType ? 1 : 0); /* Phase11 CT condo pool */
  fresh.sort((x, y) => (y.verified - x.verified) || (exactScore(y) - exactScore(x)) || (typeScore(y) - typeScore(x)) || (specScore(y) - specScore(x)) || ((x.distance == null ? 99 : x.distance) - (y.distance == null ? 99 : y.distance)) || String(y.date || '').localeCompare(String(x.date || '')) || anchorTie(x, y));
  return fresh.slice(0, 60); /* Dec25 density2: 40-cap crowded exact pool */
}
async function arcgisQuery(url, params, fetchFn, timeoutMs, retryMs) {
  const qs = new URLSearchParams(Object.assign({ f: 'json' }, params)).toString();
  let d = await fetchJson(url + '?' + qs, null, fetchFn, timeoutMs || 6500);
  /* Dec 20 30-state run: Pitt/NJ/OH/UT layers socket-closed or
     timed out once and returned 0 facts/anchors with no retry.
     One bounded retry (5s) for CORE sale/fact legs — a second
     failure is honest Screen. Dec 23 Broadway: ENRICHMENT legs
     pass retryMs=0 — an FDOR enrich abort+retry burned 11s for
     specs only, while the verified sales were already in hand. */
  if ((!d || d.error) && retryMs !== 0) d = await fetchJson(url + '?' + qs, null, fetchFn, retryMs || 5000);
  if (!d || d.error) return [];
  return d.features || [];
}

/* ---------- NC: OneMap parcels + NCPTS county assessor API ---------- */
async function ncpts(tenant, path, fetchFn) {
  return fetchJson('https://lrcpwa.ncptscloud.com/api/' + path,
    { headers: { 'X-Tenant': tenant } }, fetchFn, 5000); /* r5: single attempt, parallel fan-out */
}
function ncDetailFacts(d, source) {
  if (!d) return null;
  const b = (d.buildings || [])[0] || {};
  const typeRaw = clean(b.buildingType) || clean(d.landClass);
  const manufactured = /MFG|MANUFACTURED|MOBILE/i.test(String(typeRaw || '') + ' ' + String(b.style || ''));
  return {
    beds: num(b.bedrooms), baths: num(b.bathFull) != null ? num(b.bathFull) + 0.5 * (num(b.bathHalf) || 0) : null,
    sqft: num(b.heatedArea) || num(d.heatedArea), yearBuilt: num(b.yearBuilt),
    propertyType: manufactured ? 'Manufactured home' : (/SINGLE FAMILY/i.test(String(d.landClass || '')) ? 'Single Family Residence' : typeRaw),
    manufactured, units: num(b.units) || 1, lotAcres: num(d.acreage),
    apn: clean(d.formattedPin), legal: clean(d.propertyDescription), owner: clean(d.primaryOwnerName),
    appraisedValue: num(d.totalPropertyValue), _factSource: source, retrievedAt: new Date().toISOString().slice(0, 10),
  };
}
/* Dec25 blocker1: NCPTS has NO lat/lng — anchors shipped
   distance:null, exact tier (proven <=1mi) unreachable. NC OneMap
   parcels carry geometry; parno = '<countyFIPS>_<PIN>' (proven
   live: 37013_5654-54-8024). Batch LIKE by PIN, centroid
   haversine subject->anchor. Census fallback in fillExactDistances
   still covers exact-shape misses. Failure = null, honest. */
async function ncOneMapDistances(subjectPin, anchors, fetchFn) {
  const basePin = p => String(p || '').trim().replace(/\.\d+$/, '');
  const pins = [...new Set([basePin(subjectPin), ...(anchors || []).map(a => basePin(a.apn))]
    .filter(p => /^\d{4}-\d{2}-\d{4}$/.test(p)))];
  if (!pins.length || !basePin(subjectPin)) return anchors;
  const cents = new Map();
  /* Dec 27 daily: OneMap degraded — each pin batch burned its full
     8s abort SEQUENTIALLY (2 batches = 16s), pushing Taylor Rd
     evidence to 25.7s past the handler 21s grace -> whole read
     discarded, insufficient + APN/legal NOT FOUND, while NCPTS
     facts/anchors were in hand at 9.7s. Batches are independent:
     run them parallel so a dead OneMap costs one 8s abort total,
     never 8s x batches. Same queries/data — healthy path identical. */
  const batches = [];
  for (let i = 0; i < pins.length; i += 20) batches.push(pins.slice(i, i + 20));
  /* Troy Dec 27: "Make sure this never happens again." Hard guard:
     distance is enrichment ONLY — it can never hold NCPTS facts/
     anchors/APN/legal hostage. Whole leg capped at 6s; on timeout
     anchors return unchanged (distance honestly null) and evidence
     survives inside handler grace regardless of OneMap health. */
  const batchFeats = await Promise.race([
    Promise.all(batches.map(batch => {
      const where = batch.map(p => `parno LIKE '%_${p}'`).join(' OR ');
      return arcgisQuery('https://services.nconemap.gov/secure/rest/services/NC1Map_Parcels/MapServer/1/query',
        { where, outFields: 'parno,siteadd,cntyname', returnGeometry: 'true', outSR: '4326', resultRecordCount: '100' },
        fetchFn, 8000, 0).catch(() => []);
    })),
    new Promise(r => setTimeout(() => r(null), 6000)),
  ]);
  if (!batchFeats) return anchors;
  for (const feats of batchFeats) for (const f of feats || []) {
    const pin = String((f.attributes || {}).parno || '').split('_').pop();
    const c = centroidOf(f.geometry);
    if (pin && c && !cents.has(pin)) cents.set(pin, c);
  }
  const center = cents.get(basePin(subjectPin));
  if (!center) return anchors;
  return (anchors || []).map(a => {
    if (a.distance != null) return a;
    const c = cents.get(basePin(a.apn));
    const d = c ? milesBetween(center, c) : null;
    return (d != null && d > 0.01)
      ? Object.assign({}, a, { distance: d, distanceSource: 'NC OneMap parcel centroid haversine', lat: c.lat, lng: c.lon })
      : a;
  });
}
async function ncEvidence(q, fetchFn) {
  const county = clean(q.county) || NC_CITY_COUNTY[String(q.city || '').toLowerCase().trim()] || null;
  const ps = countyLegal ? countyLegal.parseStreet(q.street) : { num: '', name: [], core: '' };
  const source = (county ? county + ' County, NC' : 'NC county') + ' assessor (NCPTS) + NC OneMap parcels';
  /* r5 FAST PATH: NC OneMap subject LIKE query measured 8-15s live
     (blew Netlify 26s with retries -> 0 anchors/facts live) while
     NCPTS search+detail is ~1s. County-known: NCPTS subject +
     same-street recorded sales, all parallel. OneMap only as
     fallback when county unknown. */
  if (county) {
    const streetName = (ps.name && ps.name.length ? ps.name.join(' ') : ps.core) || q.street;
    /* Dec 23 (2207 E 3rd St): NCPTS indexes "E THIRD ST" —
       searching "2207 E 3rd St" returns 0. Retry ordinal-word
       forms for subject + street when the first form misses. */
    const ORD_WORD = { '1ST':'FIRST','2ND':'SECOND','3RD':'THIRD','4TH':'FOURTH','5TH':'FIFTH',
      '6TH':'SIXTH','7TH':'SEVENTH','8TH':'EIGHTH','9TH':'NINTH','10TH':'TENTH' };
    const altStreet = String(q.street || '').toUpperCase().replace(/\b(1ST|2ND|3RD|4TH|5TH|6TH|7TH|8TH|9TH|10TH)\b/g, m => ORD_WORD[m]);
    const altName = streetName.toUpperCase().replace(/\b(1ST|2ND|3RD|4TH|5TH|6TH|7TH|8TH|9TH|10TH)\b/g, m => ORD_WORD[m]);
    let [subjSearch, streetSearch] = await Promise.all([
      ncpts(county, 'SimpleParcelSearch?query=' + encodeURIComponent(q.street) + '&pageIndex=0&pageSize=5', fetchFn),
      ncpts(county, 'SimpleParcelSearch?query=' + encodeURIComponent(streetName) + '&pageIndex=0&pageSize=100', fetchFn)]);
    const findHit = (sr) => ((sr && sr.results) || []).find(r =>
      countyLegal && countyLegal.exactMatch({ address: r.propertyAddress1, city: q.city, zip: q.zip }, ps, Object.assign({}, q, { zip: '' })));
    let hit = findHit(subjSearch);
    if (!hit && altStreet !== String(q.street || '').toUpperCase()) {
      const alt = await ncpts(county, 'SimpleParcelSearch?query=' + encodeURIComponent(altStreet) + '&pageIndex=0&pageSize=5', fetchFn);
      hit = findHit(alt);
      if (!hit) { /* house-number + ordinal street name, no directional */
        const alt2 = await ncpts(county, 'SimpleParcelSearch?query=' + encodeURIComponent(ps.num + ' ' + altName) + '&pageIndex=0&pageSize=10', fetchFn);
        hit = findHit(alt2);
      }
      const altStreetSearch = await ncpts(county, 'SimpleParcelSearch?query=' + encodeURIComponent(altName) + '&pageIndex=0&pageSize=100', fetchFn);
      if (altStreetSearch && (altStreetSearch.results || []).length) streetSearch = altStreetSearch;
    }
    let subjectFacts = null;
    if (hit) {
      const detail = await ncpts(county, 'getParcelDetails?ParcelId=' + encodeURIComponent(hit.id), fetchFn);
      subjectFacts = ncDetailFacts(detail, source + ' parcel ' + (hit.formattedPin || hit.id));
    }
    /* Dec24 dense-market: street page-1 arbitrary in dense ZIPs
       (Greenville E Third 158 parcels) — take 30 CLOSEST house
       numbers to subject, deterministic tie by address. */
    /* Dec24 dense: street search page-1 (100) is arbitrary when the
       street/county pool exceeds one page (Pitt THIRD total 427) —
       closest house numbers may sit on page 2. Merge page 2,
       dedupe by parcel id, then closest-30 decides. */
    if (streetSearch && streetSearch.totalCount > 100) {
      const _pg = altName !== streetName.toUpperCase() ? altName : streetName;
      const _pages = await Promise.all([1, 2].map(pi => ncpts(county,
        'SimpleParcelSearch?query=' + encodeURIComponent(_pg) +
        '&pageIndex=' + pi + '&pageSize=100', fetchFn).catch(() => null)));
      const page2 = { results: _pages.flatMap(x => (x && x.results) || []) }; /* Dec25 density2 pages2-3 */
      if (page2 && (page2.results || []).length) {
        const seen = new Set((streetSearch.results || []).map(r => String(r.id)));
        streetSearch = Object.assign({}, streetSearch, { results:
          (streetSearch.results || []).concat(page2.results.filter(r => !seen.has(String(r.id)))) });
      }
    }
    const subjNum = parseInt(ps.num, 10) || 0;
    const cands = ((streetSearch && streetSearch.results) || [])
      .filter(r => r.propertyAddress1 && (!hit || String(r.id) !== String(hit.id)))
      .sort((a,b)=>{const na=parseInt(a.propertyAddress1,10),nb=parseInt(b.propertyAddress1,10);
        return (Math.abs((isFinite(na)?na:99999)-subjNum)-Math.abs((isFinite(nb)?nb:99999)-subjNum)) ||
          String(a.propertyAddress1).localeCompare(String(b.propertyAddress1));})
      .slice(0, 40); /* Dec25 density2 closest-40 (50 timed out NCPTS) */
    /* Dec 24 density: same-street only starved rural NC (Taylor 0
       anchors, Big Hill 4 none exact). ZIP search is free NCPTS;
       widen CANDIDATE generation to same-ZIP parcels — distance
       (Census fill below) + tier gate still decide exact vs
       widened, nothing is labeled exact by search scope. */
    let zipCands = [];
    if (q.zip) {
      const zipSearch = await ncpts(county, 'SimpleParcelSearch?query=' + encodeURIComponent(q.zip) + '&pageIndex=0&pageSize=100', fetchFn).catch(() => null);
      const seenIds = new Set(cands.map(r => String(r.id)));
      if (hit) seenIds.add(String(hit.id));
      /* Dense ZIP (Greenville 27858: 19,710 parcels) page-1 is
         arbitrary citywide — expansion only for small/rural ZIPs
         where the ZIP pool is a real neighborhood pool. */
      if (zipSearch && zipSearch.totalCount > 0 && zipSearch.totalCount <= 200)
        zipCands = (zipSearch.results || [])
          .filter(r => r.propertyAddress1 && !seenIds.has(String(r.id)))
          .slice(0, 40);
    }
    const details = [];
    const allCands = cands.concat(zipCands);
    for (let i = 0; i < allCands.length; i += 15) /* bounded fan-out: 70 parallel details flaked NCPTS subject leg */
      details.push(...await Promise.all(allCands.slice(i, i + 15).map(async r => {
        const detail = await ncpts(county, 'getParcelDetails?ParcelId=' + encodeURIComponent(r.id), fetchFn);
        return detail ? { hit: r, detail } : null;
      })));
    const anchors = [], seenPkg = new Set();
    /* Dec 23 (Greenville 3rd St): NCPTS street search is fuzzy —
       "3RD" returned Sterling Pointe / Kristin Dr sales and they
       were stamped as same-street anchors. Anchor street name
       must match the subject street (ordinal forms equal). */
    const ORD = { FIRST:'1ST', SECOND:'2ND', THIRD:'3RD', FOURTH:'4TH', FIFTH:'5TH',
      SIXTH:'6TH', SEVENTH:'7TH', EIGHTH:'8TH', NINTH:'9TH', TENTH:'10TH' };
    const streetKey = (addr) => String(addr || '').toUpperCase().replace(/[^A-Z0-9 ]+/g, ' ')
      .split(/\s+/).filter(Boolean).slice(1)
      .filter(t => !['N','S','E','W','NE','NW','SE','SW','ST','AVE','RD','DR','LN','PL','CT','BLVD','WAY','TER','CIR'].includes(t))
      .map(t => ORD[t] || t).join('');
    const subjStreetKey = (ps.name || []).map(t => ORD[t] || t).join('');
    const zipIds = new Set(zipCands.map(r => String(r.id)));
    for (const x of details.filter(Boolean)) {
      const { hit: h, detail } = x;
      const sameStreet = !subjStreetKey || streetKey(detail.locationAddress || h.propertyAddress1) === subjStreetKey;
      if (!sameStreet && !zipIds.has(String(h.id))) continue; /* fuzzy street hits still rejected; ZIP candidates kept, distance decides tier */
      if (!sameStreet && q.zip && !String(h.propertyAddress2 || '').includes(String(q.zip))) continue;
      const facts = ncDetailFacts(detail, source);
      const price = num(detail.packageSalePrice), date = validSaleDate(detail.packageSaleDate);
      if (!(price >= 10000) || !date) continue;
      const pkgKey = price + '|' + date;
      if (seenPkg.has(pkgKey)) continue; /* multi-parcel package sale counted once */
      seenPkg.add(pkgKey);
      const deed = (detail.deeds || []).find(d => num(d.salePrice) === price) || {};
      anchors.push({ address: clean(detail.locationAddress) + (q.city ? ', ' + q.city : '') + ', NC' + (q.zip ? ' ' + q.zip : ''),
        amount: price, date, beds: facts.beds, baths: facts.baths, sqft: facts.sqft, yearBuilt: facts.yearBuilt,
        propertyType: facts.propertyType, manufactured: facts.manufactured, lotAcres: facts.lotAcres,
        legal: facts.legal, units: facts.units, distance: null,
        sold: true, soldStatus: 'recorded sale', source,
        sourceRef: 'PIN ' + (detail.formattedPin || h.formattedPin || h.id) + (deed.book ? ' deed ' + deed.book + '/' + (deed.page || '') : ''),
        apn: clean(detail.formattedPin) });
    }
    const distAnchors = await ncOneMapDistances(
      (subjectFacts && subjectFacts.apn) || (hit && hit.formattedPin), anchors, fetchFn).catch(() => anchors);
    return { adapter: 'nc-onemap-ncpts', county: county + ' County, NC', source, subjectFacts, anchors: distAnchors };
  }
  const subseq = (ps.name && ps.name.length ? ps.name[0] : ps.core);
  const where = `UPPER(siteadd) LIKE '${ps.num} %${subseq}%'`;
  const feats = await arcgisQuery('https://services.nconemap.gov/secure/rest/services/NC1Map_Parcels/MapServer/1/query',
    { where, outFields: 'parno,siteadd,scity,szip,cntyname,parval,structyear,legdecfull,ownname', returnGeometry: 'true', outSR: '4326', resultRecordCount: '10' }, fetchFn);
  const subjFeat = feats.find(f => {
    const a = f.attributes || {};
    return countyLegal && countyLegal.exactMatch({ address: a.siteadd, city: a.scity, zip: a.szip }, ps, q);
  }) || null;
  const cnty = subjFeat && clean(subjFeat.attributes.cntyname);
  if (cnty) return ncEvidence(Object.assign({}, q, { county: cnty }), fetchFn);
  return { adapter: 'nc-onemap-ncpts', county: null, source, subjectFacts: null, anchors: [],
    reason: 'NC county not resolved from address — Screen, never fake Approved' };
}
const GIS_MARKETS = {
  duval: { county: 'Duval County, FL', source: 'Duval County / City of Jacksonville GIS (maps.coj.net) CityBiz Parcels',
    url: 'https://maps.coj.net/coj/rest/services/CityBiz/Parcels/MapServer/0/query',
    outFields: 'RE,LEGAL1,LEGAL2,LEGAL3,LEGAL4,LEGAL5,LNAMEOWNER,STREET_NO,ST_DIR,ST_NAME,ST_TYPE,ADDRCITY,ZIPCODE,CAMA_VAL,ACRES,DESCPU',
    where: ps => `STREET_NO='${ps.num}' AND UPPER(ST_NAME) LIKE '${ps.core}%'`,
    parse: a => ({ address: [clean(a.STREET_NO), clean(a.ST_DIR), clean(a.ST_NAME), clean(a.ST_TYPE)].filter(Boolean).join(' '),
      city: clean(a.ADDRCITY), zip: clean(a.ZIPCODE), apn: (clean(a.RE) || '').replace(/^(\d{6})\s+(\d{4})$/, '$1-$2') || null,
      legal: [a.LEGAL1, a.LEGAL2, a.LEGAL3, a.LEGAL4, a.LEGAL5].map(clean).filter(Boolean).join(' ') || null,
      owner: clean(a.LNAMEOWNER), appraisedValue: num(a.CAMA_VAL), lotAcres: num(a.ACRES), propertyType: clean(a.DESCPU) }) },
  marion: { county: 'Marion County, IN', source: 'Marion County IN GIS (gis.indy.gov) MapIndyProperty Parcel',
    url: 'https://gis.indy.gov/server/rest/services/MapIndy/MapIndyProperty/MapServer/10/query',
    outFields: 'STATEPARCELNUMBER,PARCEL_C,LEGAL_DESCRIPTION_,FULLOWNERNAME,STNUMBER,PRE_DIR,STREET_NAME,SUFFIX,SUF_DIR,CITY,ZIPCODE,ASSESSORYEAR_TOTALAV,ASSESSORYEAR_IMPTOTAL,PROPERTY_SUB_CLASS_DESCRIPTION,ACREAGE,ESTSQFT,NEIGHBORHOOD,SUBDIVISION_ID,STATUS,LOTNUM,BLOCK',
    where: ps => `STNUMBER='${ps.num}' AND UPPER(STREET_NAME) LIKE '${ps.core}%'`,
    parse: a => ({ address: [clean(a.STNUMBER), clean(a.PRE_DIR), clean(a.STREET_NAME), clean(a.SUFFIX), clean(a.SUF_DIR)].filter(Boolean).join(' '),
      city: clean(a.CITY), zip: clean(a.ZIPCODE), apn: clean(a.STATEPARCELNUMBER) || clean(a.PARCEL_C),
      legal: clean(a.LEGAL_DESCRIPTION_), owner: clean(a.FULLOWNERNAME),
      appraisedValue: num(a.ASSESSORYEAR_TOTALAV), sqft: null, lotSizeSqft: num(a.ESTSQFT) > 0 ? num(a.ESTSQFT) : null, /* ESTSQFT is LOT sqft (Hillside 9,077 = 0.209ac) — never living sqft */
      neighborhood: clean(a.NEIGHBORHOOD), subdivisionId: clean(a.SUBDIVISION_ID), status: clean(a.STATUS), parcel7: clean(a.PARCEL_C),
      buildings: num(a.ASSESSORYEAR_IMPTOTAL) === 0 ? 0 : null, lotAcres: num(a.ACREAGE),
      /* Dec20 root-cause: vacant identity must survive — nulling it
         hid Hillside's vacant-lot vs duplex conflict. */
      propertyType: clean(a.PROPERTY_SUB_CLASS_DESCRIPTION) }) },
  jefferson: { county: 'Jefferson County, AL', source: 'Jefferson County AL GIS (jccgis.jccal.org) Basemap Parcels',
    url: 'https://jccgis.jccal.org/server/rest/services/Basemap/Parcels/MapServer/0/query',
    outFields: 'ParcelNo,PARCELID,Legal_Desc,OWNERNAME,ADDR_APR,Bldg_Number,Street_Name,Street_Type,Street_Dir,Property_City,ZIP,PrevParcelTotal,ACRES_APR,TotalMHValue,SUBDIV_NAME,NEIGHBOR_N,NbhName,Cls,BLDG_IND,PrevParcelImp',
    where: ps => `Bldg_Number=${+ps.num} AND Street_Name LIKE '${ps.core}%'`,
    parse: a => ({ address: clean(a.ADDR_APR) || [clean(a.Bldg_Number), clean(a.Street_Name), clean(a.Street_Type), clean(a.Street_Dir)].filter(Boolean).join(' '),
      city: clean(a.Property_City), zip: clean(a.ZIP), apn: clean(a.ParcelNo) || clean(a.PARCELID),
      legal: clean(a.Legal_Desc), owner: clean(a.OWNERNAME), appraisedValue: num(a.PrevParcelTotal),
      lotAcres: num(a.ACRES_APR), manufactured: num(a.TotalMHValue) > 0 ? true : null,
      subdivision: clean(a.SUBDIV_NAME), neighborhood: clean(a.NEIGHBOR_N) || clean(a.NbhName),
      buildings: num(a.PrevParcelImp) === 0 ? 0 : null,
      propertyType: num(a.TotalMHValue) > 0 ? 'Manufactured home' : (num(a.PrevParcelImp) === 0 ? 'Vacant land' : clean(a.Cls)) }) },
};
function gisMarketFor(q) {
  const st = String(q.state || '').toUpperCase(), city = String(q.city || '').toLowerCase(), county = String(q.county || '').toLowerCase();
  if (county.includes('duval') || (st === 'FL' && /jacksonville|baldwin/.test(city))) return 'duval';
  if (county.includes('marion') || (st === 'IN' && /indianapolis|beech grove|lawrence|speedway|southport/.test(city))) return 'marion';
  if (county.includes('jefferson') || (st === 'AL' && /birmingham|bessemer|hoover|vestavia|trussville|gardendale|hueytown|fairfield/.test(city))) return 'jefferson';
  return null;
}
/* Dec 23 (5100 Deveron St flip): Pitt UseCode says
   03-MFR-CONST(08-DUPLEX/TRIPLEX) but subjectFacts hardcoded
   units:1; NCPTS said units:2 — subject identity flipped with
   whichever source answered. Derive units from UseCode. */
function unitsFromUseCode(u) {
  const t = String(u || '').toUpperCase();
  if (/QUAD|FOURPLEX|4\s*-?\s*PLEX/.test(t)) return 4;
  if (/DUPLEX|2\s*-?\s*PLEX/.test(t)) return 2; /* Deveron UseCode literally DUPLEX/TRIPLEX — duplex wins */
  if (/TRIPLEX|3\s*-?\s*PLEX/.test(t)) return 3;
  return 1;
}
/* Dec 23 Deveron flip: Pitt GIS partial success (subject facts,
   0 anchors — near-sales leg transient) blocked the NCPTS
   fallback, so the house priced off county appraised $200,165
   one run and 3 widened anchors $110,738 the next. Merge both
   county sources whenever Pitt anchors are thin (<3): anchors
   deduped by address+price+date (most complete wins via
   finalizeAnchors), subject facts fill gaps, units take the
   larger proven count (duplex identity never downgrades). */
function mergePittNcpts(pitt, fb) {
  if (!fb || (!fb.subjectFacts && !(fb.anchors || []).length)) return pitt;
  const seen = new Set(), anchors = [];
  for (const a of [...(pitt.anchors || []), ...(fb.anchors || [])]) {
    const k = String(a.address || '').toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim() +
      '|' + (a.amount || '') + '|' + (a.date || '');
    if (seen.has(k)) continue; seen.add(k); anchors.push(a);
  }
  let subjectFacts = pitt.subjectFacts || fb.subjectFacts || null;
  if (pitt.subjectFacts && fb.subjectFacts) {
    subjectFacts = Object.assign({}, fb.subjectFacts, pitt.subjectFacts);
    for (const f of ['beds','baths','sqft','yearBuilt','lotAcres','apn','legal','owner','appraisedValue','propertyType'])
      if (subjectFacts[f] == null) subjectFacts[f] = fb.subjectFacts[f];
    subjectFacts.units = Math.max(num(pitt.subjectFacts.units) || 1, num(fb.subjectFacts.units) || 1);
  }
  return Object.assign({}, pitt, { adapter: 'pitt-gis+ncpts-merge', subjectFacts, anchors,
    reason: (subjectFacts ? 'Pitt GIS anchors thin — NCPTS assessor merged (Deveron flip guard)' : (pitt.reason || fb.reason || 'subject parcel not found in Pitt County/NCPTS records — identity unverified, Screen never Approved')) });
}
/* Pitt County NC: full CAMA + priced sales in county ArcGIS. */
async function pittEvidence(q, fetchFn) {
  const source = 'Pitt County, NC GIS assessor (gis.pittcountync.gov) CadastralPitt';
  const ps = countyLegal.parseStreet(q.street);
  const base = 'https://gis.pittcountync.gov/gis/rest/services/PittOpenData/CadastralPitt/MapServer/0/query';
  const fields = 'PARCELNUMBER,NCPIN,LocationNumber,LocationDirection,LocationStreet,LocationType,Municipality,OwnerName,LegalDescription,DeedBook,DeedPage,UseCode,YearBuilt,HeatedSqFt,TotalSqFt,SalesMonthYear,SalesPrice,Acres,CurTaxValue';
  const feats = await arcgisQuery(base, { where: `LocationNumber=${+ps.num} AND UPPER(LocationStreet) LIKE '${ps.core}%'`,
    outFields: fields, returnGeometry: 'true', outSR: '4326', resultRecordCount: '25' }, fetchFn);
  const parse = a => ({ address: [clean(a.LocationNumber), clean(a.LocationDirection), clean(a.LocationStreet), clean(a.LocationType)].filter(Boolean).join(' '),
    city: clean(a.Municipality), zip: q.zip || null, apn: clean(a.NCPIN) || clean(a.PARCELNUMBER),
    legal: clean(a.LegalDescription), owner: clean(a.OwnerName), sqft: num(a.HeatedSqFt),
    yearBuilt: num(a.YearBuilt), lotAcres: num(a.Acres), appraisedValue: num(a.CurTaxValue),
    propertyType: /SFR/i.test(String(a.UseCode || '')) ? 'Single Family Residence' : clean(a.UseCode),
    manufactured: /MFG|MOBILE|MANUFACTURED/i.test(String(a.UseCode || '')) ? true : false,
    units: unitsFromUseCode(a.UseCode),
    salePrice: num(a.SalesPrice),
    saleDate: /^\d{2}\/\d{4}$/.test(String(a.SalesMonthYear || '')) ? a.SalesMonthYear.slice(3) + '-' + a.SalesMonthYear.slice(0, 2) + '-15' : null,
    deedRef: (clean(a.DeedBook) ? 'deed ' + clean(a.DeedBook) + '/' + (clean(a.DeedPage) || '') : null),
    parcelNum: clean(a.PARCELNUMBER) });
  const subjFeat = feats.find(f => countyLegal.exactMatch(parse(f.attributes || {}), ps, Object.assign({}, q, { zip: '' }))) || null;
  let subjectFacts = null;
  if (subjFeat) {
    const r = parse(subjFeat.attributes || {});
    subjectFacts = { beds: null, baths: null, sqft: r.sqft, yearBuilt: r.yearBuilt, propertyType: r.propertyType,
      manufactured: r.manufactured, units: r.units || 1, lotAcres: r.lotAcres, apn: r.apn, legal: r.legal, owner: r.owner,
      appraisedValue: r.appraisedValue, parcelNum: r.parcelNum, _factSource: source + ' parcel ' + (r.apn || ''),
      retrievedAt: new Date().toISOString().slice(0, 10) };
    const b = await arcgisQuery('https://gis.pittcountync.gov/gis/rest/services/PittOpenData/Tables/MapServer/13/query',
      { where: `PARCEL_NUM IN ('${escSql(r.parcelNum || '')}','${escSql(String(parseInt(r.parcelNum, 10)))}','${escSql(String(parseInt(r.parcelNum, 10)).padStart(7, '0'))}')`,
        outFields: 'PARCEL_NUM,BEDROOM,BATH_DETAIL,YEAR_BUILT', returnGeometry: 'false', resultRecordCount: '5' }, fetchFn);
    const ba = (b[0] && b[0].attributes) || null;
    if (ba) { subjectFacts.beds = num(ba.BEDROOM);
      const bm = String(ba.BATH_DETAIL || '').match(/(\d+)F(?:\s*(\d+)H)?/i);
      if (bm) subjectFacts.baths = +bm[1] + 0.5 * (+(bm[2] || 0)); }
  }
  const anchors = [];
  /* Dec24 Greenville identity: 2207 E 3rd St has NO Pitt/NCPTS
     parcel (158 E Third parcels, no 22xx) — subject facts stay
     null honest, but Census-geocoded center still yields real
     distance anchors instead of same-street-only Screen. */
  let center = subjFeat ? centroidOf(subjFeat.geometry) : null;
  if (!center && q.street) center = await censusGeocode(
    q.street + (q.city ? ', ' + q.city : '') + ', NC' + (q.zip ? ' ' + q.zip : ''), fetchFn).catch(() => null);
  if (center) {
    /* Dec24 dense: envelope 500-row cap is arbitrary order — recent
       exact-window sales can be crowded out by old sales. Query the
       current+prior sale years in the same envelope in parallel and
       merge (finalize dedupes); older pool still supplies Screen. */
    const _yr = new Date().getFullYear();
    const _env = { geometry: [center.lon - 0.025, center.lat - 0.02, center.lon + 0.025, center.lat + 0.02].join(','),
      geometryType: 'esriGeometryEnvelope', inSR: '4326', spatialRel: 'esriSpatialRelIntersects',
      outFields: fields, returnGeometry: 'true', outSR: '4326', resultRecordCount: '1000' };
    const [nearRecent, nearAll] = await Promise.all([
      arcgisQuery(base, Object.assign({ where: `SalesPrice>0 AND (SalesMonthYear LIKE '%/${_yr}' OR SalesMonthYear LIKE '%/${_yr - 1}')` }, _env), fetchFn),
      arcgisQuery(base, Object.assign({ where: 'SalesPrice>0' }, _env), fetchFn)]);
    const near = nearRecent.concat(nearAll);
    for (const f of near) {
      const r = parse(f.attributes || {});
      const dist = milesBetween(center, centroidOf(f.geometry));
      if (!r.address || dist == null || dist <= 0.01 || dist > 2 || !(r.salePrice > 0) || !validSaleDate(r.saleDate)) continue;
      anchors.push({ address: r.address + (q.city ? ', ' + q.city : '') + ', NC' + (q.zip ? ' ' + q.zip : ''),
        amount: r.salePrice, date: r.saleDate, beds: null, baths: null, sqft: r.sqft, yearBuilt: r.yearBuilt,
        propertyType: r.propertyType, manufactured: r.manufactured, units: r.units || 1, distance: dist,
        sold: true, soldStatus: 'recorded sale', source,
        sourceRef: 'parcel ' + (r.apn || r.parcelNum || '') + (r.deedRef ? ' ' + r.deedRef : ''), apn: r.apn, parcelNum: r.parcelNum, legal: r.legal, lotAcres: r.lotAcres });
    }
  }
  return { adapter: 'pitt-gis', county: 'Pitt County, NC', source, subjectFacts, anchors,
    reason: subjectFacts ? null : 'subject parcel not found in Pitt County/NCPTS records for this exact address — identity unverified, Screen never Approved' };
}
async function gisEvidence(q, fetchFn) {
  const key = gisMarketFor(q);
  if (!key) return { adapter: 'screen', county: null, source: null, subjectFacts: null, anchors: [],
    reason: 'no free county sales adapter wired for this market yet — Screen, never fake Approved' };
  const m = GIS_MARKETS[key];
  const ps = countyLegal.parseStreet(q.street);
  let feats = await arcgisQuery(m.url, { where: m.where(ps), outFields: m.outFields, returnGeometry: 'false', resultRecordCount: '25' }, fetchFn);
  if (!feats.length) feats = await arcgisQuery(m.url, { where: m.where(ps), outFields: m.outFields, returnGeometry: 'false', resultRecordCount: '25' }, fetchFn); /* r5 flaky GIS retry */
  let subjFeat = feats.find(f => countyLegal.exactMatch(m.parse(f.attributes || {}), ps, q)) || null;
  let relaxedNote = null;
  if (!subjFeat && feats.length) {
    /* Dec 23 (4625 9th Ave N, Birmingham): county parcel reads
       "4625 9TH AVE" ZIP 35224, no directional; lead reads
       9th Ave N 35212. exactMatch rejected the ONLY parcel, so
       subject facts + anchors all came back empty. Legal lookup
       already accepts a stale-ZIP parcel when it is unique
       county-wide (zipMismatchUniqueOk); evidence now does the
       same: same house number + street name + suffix + city,
       exactly ONE candidate in the county query, discrepancy
       disclosed. Multiple candidates (N vs S) = no match. */
    const cands = feats.map(f => ({ f, r: m.parse(f.attributes || {}) })).filter(({ r }) => {
      const toks = String(r.address || '').toUpperCase().replace(/[^A-Z0-9 ]+/g, ' ').split(/\s+/).filter(Boolean);
      if (!toks.length || toks[0] !== ps.num) return false;
      const name = toks.slice(1).filter(t => !['N','S','E','W','NE','NW','SE','SW','ST','AVE','RD','DR','LN','PL','CT','BLVD','WAY','TER','CIR'].includes(t));
      if (name.join('') !== (ps.name || []).join('')) return false;
      if (ps.suffix && !toks.includes(ps.suffix)) return false;
      const qcity = String(q.city || '').toUpperCase().trim();
      const rcity = String(r.city || '').toUpperCase().trim();
      return !qcity || !rcity || qcity === rcity;
    });
    if (cands.length === 1) {
      subjFeat = cands[0].f;
      relaxedNote = 'county parcel ' + cands[0].r.address + ' ' + (cands[0].r.zip || '') +
        ' accepted as the unique county match — lead ZIP/directional differs, verify ZIP on record';
    }
  }
  let subjectFacts = null;
  if (subjFeat) {
    const r = m.parse(subjFeat.attributes || {});
    subjectFacts = { beds: r.beds || null, baths: r.baths || null, sqft: r.sqft || null, yearBuilt: r.yearBuilt || null,
      propertyType: r.propertyType || null, manufactured: r.manufactured != null ? r.manufactured : null,
      units: null, buildings: r.buildings != null ? r.buildings : null,
      subdivision: r.subdivision || null, neighborhood: r.neighborhood || null,
      lotAcres: r.lotAcres || null, apn: r.apn, legal: r.legal, owner: r.owner,
      appraisedValue: r.appraisedValue, zip: r.zip || null,
      _factSource: m.source + ' parcel ' + (r.apn || '') + (relaxedNote ? ' — ' + relaxedNote : ''),
      retrievedAt: new Date().toISOString().slice(0, 10) };
  }
  if (key === 'duval' && subjectFacts && subjectFacts.apn) {
    const fdor = await arcgisQuery('https://services9.arcgis.com/Gh9awoU677aKree0/arcgis/rest/services/Florida_Statewide_Cadastral/FeatureServer/0/query',
      { where: `CO_NO=26 AND PARCEL_ID LIKE '${escSql(subjectFacts.apn.replace(/-/g, ''))}%'`,
        outFields: 'PARCEL_ID,PHY_ADDR1,ACT_YR_BLT,TOT_LVG_AR,NO_RES_UNT,SALE_PRC1,SALE_YR1,SALE_MO1,OR_BOOK1,OR_PAGE1,JV',
        returnGeometry: 'false', resultRecordCount: '5' }, fetchFn, 4000, 0); /* enrich-only: no retry */
    const fa = (fdor[0] && fdor[0].attributes) || null;
    if (fa) { if (num(fa.JV) > 1000) subjectFacts.appraisedValue = num(fa.JV); if (!subjectFacts.sqft && num(fa.TOT_LVG_AR) > 0) subjectFacts.sqft = num(fa.TOT_LVG_AR);
      if (!subjectFacts.yearBuilt && num(fa.ACT_YR_BLT) > 0) subjectFacts.yearBuilt = num(fa.ACT_YR_BLT);
      if (subjectFacts.units == null && num(fa.NO_RES_UNT) > 0) subjectFacts.units = num(fa.NO_RES_UNT);
      subjectFacts._factSource += ' + Florida FDOR statewide cadastral'; }
  }
  return { adapter: key + '-gis', county: m.county, source: m.source, subjectFacts, anchors: [],
    reason: m.county + ' GIS publishes parcel/appraised data but no sale price in the free layer — subject facts filled, sold anchors unverified, Screen until a county sales source verifies 3' };
}


/* ===== 50-state wiring (Troy Dec 20, 2026 evening) =====
   Every state routes to its best free OFFICIAL statewide/county
   parcel+sales source. Sales adapters only where the official layer
   carries recorded price+date. Non-disclosure states (sale price
   legally not public) and states with no queryable official
   statewide REST stay honest Screen with the named reason. */
const NON_DISCLOSURE = {
  TX: 'Texas is a non-disclosure state — sale price is not public record (Tax Code 22.27 / Gov Code 552.149); appraised value only, Screen',
  LA: 'Louisiana is a non-disclosure state — deeds transfer without a public sale price; parish assessor only, Screen',
  MS: 'Mississippi is a non-disclosure state — no public sale price; statewide parcels give value/deed date only, Screen',
  MO: 'Missouri has no statewide sale-price disclosure (only St Louis/St Charles/Jackson Certificates of Value); Screen',
  KS: 'Kansas sale price is on a confidential Sales Validation Questionnaire (K.S.A. 79-1437c), not public; Screen',
  ND: 'North Dakota is a non-disclosure state — no public sale price; tax-roll value only, Screen',
  UT: 'Utah is a full non-disclosure state — no public sale price; market value/sqft only, Screen',
  ID: 'Idaho is a full non-disclosure state — no public sale price; assessed value only, Screen',
  MT: 'Montana realty transfer certificate price is confidential (MCA 15-7-308); assessed value only, Screen',
  WY: 'Wyoming sworn statement price is not a public record (W.S. 34-1-142(e)); actual value only, Screen',
  NM: 'New Mexico transfer affidavit is a confidential record (NMSA 7-38-12.1); no public sale price, Screen',
  AK: 'Alaska is a full non-disclosure state — no public sale price; borough appraised value only, Screen',
};
/* Generic official ArcGIS statewide adapter config.
   f = field map; sale = [priceField, dateField] when official layer
   carries recorded sales. */
const STATE_GIS = {
  CT: { source: 'Connecticut GIS Office CAMA + Parcel Layer (2025, all 169 towns)', sales: true,
    url: 'https://services3.arcgis.com/3FL1kr7L4LvwA2Kb/ArcGIS/rest/services/Connecticut_CAMA_and_Parcel_Layer/FeatureServer/0/query',
    f: { addr: 'Location_1', city: 'Property_City', zip: 'Property_Zip', apn: 'Parcel_ID', owner: 'Owner', beds: 'Number_of_Bedroom', baths: 'Number_of_Baths', sqft: 'Living_Area', year: 'AYB', appraised: 'Appraised_Land', lotAcres: 'Land_Acres', type: 'State_Use_Description', price: 'Sale_Price', date: 'Sale_Date' } },
  NJ: { source: 'NJOGIS Parcels + MOD-IV composite (all 21 counties)', sales: true,
    url: 'https://services2.arcgis.com/XVOqAjTOJ5P6ngMu/arcgis/rest/services/Parcels_Composite_NJ_WM/FeatureServer/0/query',
    f: { addr: 'PROP_LOC', city: 'MUN_NAME', apn: 'PAMS_PIN', year: 'YR_CONSTR', appraised: 'NET_VALUE', lotAcres: 'CALC_ACRE', type: 'PROP_CLASS', price: 'SALE_PRICE', date: 'DEED_DATE', book: 'DEED_BOOK', page: 'DEED_PAGE' } },
  MD: { source: 'Maryland iMAP / SDAT PropertyData (all counties + Baltimore)', sales: true,
    url: 'https://mdgeodata.md.gov/imap/rest/services/PlanningCadastre/MD_PropertyData/MapServer/0/query',
    f: { addr: 'ADDRESS', city: 'CITY', zip: 'ZIPCODE', apn: 'ACCTID', legal: 'LEGAL1', sqft: 'SQFTSTRC', year: 'YEARBLT', appraised: 'NFMTTLVL', lotAcres: 'ACRES', type: 'DESCLU', price: 'CONSIDR1', date: 'TRADATE' } },
  MA: { source: 'MassGIS Level 3 Property Tax Parcels (all 351 towns)', sales: true,
    url: 'https://services1.arcgis.com/hGdibHYSPO59RG1h/arcgis/rest/services/Massachusetts_Property_Tax_Parcels/FeatureServer/0/query',
    f: { addr: 'SITE_ADDR', city: 'CITY', zip: 'ZIP', apn: 'MAP_PAR_ID', sqft: 'RES_AREA', year: 'YEAR_BUILT', appraised: 'TOTAL_VAL', type: 'USE_DESC', price: 'LS_PRICE', date: 'LS_DATE', book: 'LS_BOOK', page: 'LS_PAGE' } },
  MN: { source: 'MnGeo Open Parcels (opt-in counties, metro included)', sales: true,
    url: 'https://enterprise.gisdata.mn.gov/aghost/rest/services/us_mn_state_mngeo/plan_parcels_open/FeatureServer/0/query',
    f: { addr: null, city: 'postcomm', zip: 'zip', apn: 'county_pin', owner: 'owner_name', legal: 'abb_legal', sqft: 'fin_sq_ft', year: 'year_built', appraised: 'emv_total', lotAcres: 'acres_poly', type: 'useclass1', price: 'sale_value', date: 'sale_date' },
    addrParts: ['anumber', 'st_name', 'st_pos_typ'] },
  NE: { source: 'Nebraska OCIO Statewide Parcels (all 93 counties)', sales: true,
    url: 'https://giscat.ne.gov/enterprise/rest/services/StatewideParcelsExternal/FeatureServer/0/query',
    f: { addr: 'Situs_Address', city: 'Ph_City', zip: 'Ph_Zip5', apn: 'State_PID', legal: 'Legal_Description', sqft: 'ImpSF', year: 'BuildingYear', appraised: 'Total_Assessed_Value', lotAcres: 'GIS_Acres', type: 'Property_Parcel_Type', price: 'Sales_Value', date: 'Sales_Date' } },
  CO: { source: 'Colorado OIT Public Parcel Composite (44/64 counties, last sale)', sales: true,
    url: 'https://gis.colorado.gov/public/rest/services/Address_and_Parcel/Colorado_Public_Parcels/FeatureServer/0/query',
    f: { addr: 'situsAdd', city: 'sitAddCty', zip: 'sitAddZip', apn: 'parcel_id', owner: 'owner', legal: 'legalDesc', appraised: 'apprValTot', lotAcres: 'landAcres', type: 'landUseDsc', price: 'salePrice', date: 'saleDate' }, priceWhere: '1=1' /* salePrice is STRING in CO layer; numeric WHERE 400s, client filters >5000 */ },
  FL: { source: 'Florida FDOR statewide cadastral (recent-sale window) + Duval PAO/GIS + Broward BCPA GIS/recinfo', sales: true, special: 'fl' },
  NY: { source: 'NYS ITS Tax Parcel Centroid Points (all 62 counties, assessed/sqft/year, no sale price statewide)', sales: false,
    url: 'https://nysgeohub.ny.gov/arcgis/rest/services/Parcels/NYS_Tax_Parcel_Centroid_Points/FeatureServer/0/query',
    f: { addr: 'PARCEL_ADDR', zip: 'LOC_ZIP', apn: 'PRINT_KEY', beds: 'NBR_BEDROOMS', baths: 'NBR_FULL_BATHS', sqft: 'SQFT_LIVING', year: 'YR_BLT', appraised: 'FULL_MARKET_VAL', lotAcres: 'ACRES', type: 'PROP_CLASS' } },
  WV: { source: 'WV GIS ParcelSummary table (all 55 counties, appraisal, no sale price)', sales: false, table: true,
    url: 'https://services.wvgis.wvu.edu/arcgis/rest/services/Planning_Cadastre/WV_Parcels/MapServer/11/query',
    f: { addr: 'FullPhysicalAddress', apn: 'CleanParcelID', sqft: 'StructureArea', year: 'YearBuilt', appraised: 'TotalAppraisal', type: 'LandUse', book: 'DeedBook', page: 'DeedPage' } },
  VT: { source: 'VCGI standardized parcels + Grand List (assessed value only)', sales: false,
    url: 'https://services1.arcgis.com/BkFxaEFNwHqX3tAw/arcgis/rest/services/FS_VCGI_OPENDATA_Cadastral_VTPARCELS_poly_standardized_parcels_SP_v1/FeatureServer/0/query',
    f: { addr: 'E911ADDR', city: 'TOWN', apn: 'SPAN', appraised: 'REAL_FLV', lotAcres: 'ACRESGL', type: 'CAT' } },
  AR: { source: 'Arkansas AGISO parcel polygon CAMP (all 75 counties, values, no sale price)', sales: false,
    url: 'https://gis.arkansas.gov/arcgis/rest/services/FEATURESERVICES/Planning_Cadastre/FeatureServer/6/query',
    f: { addr: 'adrlabel', city: 'adrcity', zip: 'adrzip5', apn: 'parcelid', legal: 'parcellgl', owner: 'ownername', appraised: 'totalvalue', type: 'parceltype' } },
  WI: { source: 'Wisconsin Statewide Parcels V12 (assessed/est market; sale price in WI DOR RETR, not this layer)', sales: false,
    url: 'https://services3.arcgis.com/n6uYoouQZW75n5WI/arcgis/rest/services/Wisconsin_Statewide_Parcels_DB/FeatureServer/0/query',
    f: { addr: 'SITEADRESS', city: 'PLACENAME', zip: 'ZIPCODE', apn: 'STATEID', owner: 'OWNERNME1', appraised: 'ESTFMKVALUE', lotAcres: 'GISACRES', type: 'PROPCLASS' } },
  UT: { source: 'Utah UGRC statewide parcels (identity; LIR value/sqft per county)', sales: false,
    url: 'https://services1.arcgis.com/99lidPhWCzftIe9K/arcgis/rest/services/UtahStatewideParcels/FeatureServer/0/query',
    f: { addr: 'PARCEL_ADD', city: 'PARCEL_CITY', zip: 'PARCEL_ZIP', apn: 'PARCEL_ID' } },
  WA: { source: 'WaTech Current Parcels (all 39 counties, land/building value, no sale)', sales: false,
    url: 'https://services.arcgis.com/jsIt88o09Q0r1j8h/arcgis/rest/services/Current_Parcels/FeatureServer/0/query',
    f: { addr: 'SITUS_ADDRESS', city: 'SITUS_CITY_NM', zip: 'SITUS_ZIP_NR', apn: 'PARCEL_ID_NR', appraised: null, type: 'LANDUSE_CD' } },
  ID: { source: 'Idaho public parcels (13/44 counties, assessed value)', sales: false,
    url: 'https://services1.arcgis.com/CNPdEkvnGl65jCX8/arcgis/rest/services/Public_Idaho_Parcels_/FeatureServer/7/query',
    f: { addr: 'SITE_ADD', city: 'SITE_CITY', zip: 'SITE_ZIP', apn: 'PARCEL_ID', legal: 'LGL_DESCR', owner: 'OWNER1', appraised: 'VAL_TOTAL', lotAcres: 'ASR_ACRES' } },
  MT: { source: 'Montana MSDI cadastral (all 56 counties, assessed value)', sales: false,
    url: 'https://gisservice.mt.gov/arcgis/rest/services/msdi_cadastral_map_v1/MapServer/1/query',
    f: { addr: 'AddressLine1', apn: 'PARCELID', legal: 'LegalDescriptionShort', owner: 'OwnerName', appraised: 'TotalValue', lotAcres: 'TotalAcres', type: 'PropType' } },
  WY: { source: 'Wyoming DOR parcels (all 23 counties, actual value)', sales: false,
    url: 'https://services3.arcgis.com/r0iJ85SKZ4zAzz3P/arcgis/rest/services/Wyoming_Parcels_for_2026/FeatureServer/0/query',
    f: { addr: 'locationad', apn: 'parcelnb', legal: 'legal', owner: 'ownername1', appraised: 'actualvalu', lotAcres: 'landgrossa' } },
  TN: { source: 'Tennessee Property Boundaries public use (86/95 counties, identity only, no value/sale)', sales: false,
    url: 'https://services1.arcgis.com/YuVBSS7Y1of2Qud1/arcgis/rest/services/Tennessee_Property_Boundaries_Public_Use/FeatureServer/0/query',
    f: { addr: 'ADDRESS', apn: 'PARCELID', owner: 'OWNER', lotAcres: 'DEEDAC' } },
  OH: { source: 'Ohio OGRIP statewide parcels (identity/use only, no value/sale statewide)', sales: false,
    url: 'https://services2.arcgis.com/MlJ0G8iWUyC7jAmu/arcgis/rest/services/OhioStatewidePacels_full_view/FeatureServer/0/query',
    f: { addr: 'SitusAddressAll', apn: 'StateParcelID', type: 'StateLUC' } },
  PA: { source: 'PA DEP parcels (identity/address only, no value/sale statewide)', sales: false,
    url: 'https://gis.dep.pa.gov/depgisprd/rest/services/Parcels/PA_Parcels/MapServer/0/query',
    f: { addr: 'PROPERTY_ADDRESS_1', city: 'CITY', zip: 'ZIP', apn: 'PARCEL_ID', owner: 'OWNER_NAME', lotAcres: 'ACREAGE' } },
  NH: { source: 'NH GRANIT parcel mosaic (identity only, no value/sale)', sales: false,
    url: 'https://nhgeodata.unh.edu/hosting/rest/services/Hosted/CAD_ParcelMosaic/FeatureServer/1/query',
    f: { addr: 'streetaddress', city: 'town', apn: 'pid', type: 'sluc' } },
  ME: { source: 'Maine parcels organized towns (identity; assessor sale table join is town-vintage, not priced here)', sales: false,
    url: 'https://services1.arcgis.com/RbMX0mRVOFNTdLzd/arcgis/rest/services/Maine_Parcels_Organized_Towns/FeatureServer/10/query',
    f: { addr: 'PROP_LOC', city: 'TOWN', apn: 'STATE_ID' } },
  ND: { source: 'ND GIS Hub tax-roll table (value/owner, no sale price)', sales: false, table: true,
    url: 'https://services1.arcgis.com/GOcSXpzwBHyk2nog/arcgis/rest/services/NDGISHUB_Parcels/FeatureServer/1/query',
    f: { addr: 'PropertyAddress', city: 'PropertyCity', zip: 'PropertyZip', apn: 'ParcelID', legal: 'LegalDescription', owner: 'OwnerName', appraised: 'TotalValue', lotAcres: 'DeededAcres', type: 'PrimaryParcelUse' } },
  MS: { source: 'Mississippi MARIS/MDEQ parcels 2024 (value/deed date, no price)', sales: false, ms: true,
    f: { addr: 'SITEADD', city: 'SCITY', zip: 'SZIP', apn: 'PARNO', legal: 'LEGLDESC', owner: 'OWNNAME', appraised: 'TOTVAL', lotAcres: 'TAXACRES' } },
  AZ: { source: 'Arizona ADWR parcels by county layer (identity only; Maricopa layer wired, other counties Screen)', sales: false, az: true,
    f: { addr: 'SITE_ADDRESS', city: 'SITE_CITY', zip: 'SITE_ZIP', apn: 'APN', owner: 'OWNER_NAME', lotAcres: 'ACRES_US' } },
};
/* States with no queryable free official statewide REST (probed
   Dec 20, 2026) — wired routing, named reason, county-by-county. */
const STATE_SCREEN = {
  GA: 'Georgia has no statewide parcel layer — 159 county CAMA/GIS only; Screen until county adapter',
  SC: 'South Carolina has no statewide parcel REST — 46 county assessors (qPublic); Screen until county adapter',
  KY: 'Kentucky statewide parcel layer still being assembled (county PVA only); Screen until county adapter',
  RI: 'Rhode Island has no usable statewide parcel dataset (RIGIS unreachable/semi-restricted); Screen',
  VA: 'Virginia VGIN parcels carry ID/geometry only, no address/value/sale; county CAMA only, Screen',
  DE: 'Delaware FirstMap parcels carry PIN/acres only, no address/value/sale; county only, Screen',
  HI: 'Hawaii statewide TMK layer has no address/value/sale (qPublic link only); county only, Screen',
  LA: NON_DISCLOSURE.LA, MO: NON_DISCLOSURE.MO, KS: NON_DISCLOSURE.KS, NM: NON_DISCLOSURE.NM, AK: NON_DISCLOSURE.AK, TX: NON_DISCLOSURE.TX,
  OK: 'Oklahoma statewide parcels are view/WMS-only, download barred; county REST only, Screen',
  IA: 'Iowa has no current official statewide parcel layer (2017 stale only); county/Beacon only, Screen',
  IL: 'Illinois has no statewide parcel REST (sales via PTAX/MyDec, county GIS); Screen until county adapter',
  MI: 'Michigan statewide parcel layer is internal-only; county assessor only, Screen until county adapter',
  SD: 'South Dakota publishes no statewide parcel layer; 66 county assessors only, Screen',
  NV: 'Nevada statewide parcels restricted (NRS 250, 503 live); county assessor only, Screen until county adapter',
  CA: 'California has no open official statewide parcel data (vendor-licensed); county assessor only, Screen until county adapter',
  OR: 'Oregon statewide taxlots are display-only, query unsupported; county/RLIS only, Screen until county adapter',
};
function parseSaleDate(v) {
  if (v == null || v === '') return null;
  if (typeof v === 'number' && v > 1e11) return validSaleDate(v);
  const s = String(v).trim();
  let m = s.match(/^(\d{4})(\d{2})(\d{2})$/); if (m) return validSaleDate(m[1] + '-' + m[2] + '-' + m[3]);
  m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/); if (m) return validSaleDate(m[3] + '-' + m[1].padStart(2, '0') + '-' + m[2].padStart(2, '0'));
  m = s.match(/^(\d{6})$/); if (m) { const y = +s.slice(0, 2); return validSaleDate((y >= 50 ? 1900 + y : 2000 + y) + '-' + s.slice(2, 4) + '-' + s.slice(4, 6)); }
  m = s.match(/^(\d{4})(\d{2})$/); if (m) return validSaleDate(m[1] + '-' + m[2] + '-15');
  return validSaleDate(s);
}
function gisRecord(cfg, a, q) {
  const f = cfg.f, g = k => (f[k] ? a[f[k]] : null);
  const addr = cfg.addrParts ? cfg.addrParts.map(k => clean(a[k])).filter(Boolean).join(' ') : clean(g('addr'));
  return { address: addr, city: clean(g('city')), zip: clean(g('zip')) ? String(g('zip')).replace(/\.0$/, '').replace(/\D/g,'').slice(0,5).padStart(5, '0') : (q.zip || null),
    apn: clean(g('apn')), legal: clean(g('legal')), owner: clean(g('owner')),
    beds: num(g('beds')), baths: num(g('baths')),
    sqft: num(g('sqft')) >= 100 ? num(g('sqft')) : null, /* NE ImpSF=1 bogus */
    yearBuilt: num(g('year')) >= 1600 ? num(g('year')) : null,
    appraisedValue: num(g('appraised')), lotAcres: num(g('lotAcres')), propertyType: clean(g('type')),
    price: num(g('price')), date: parseSaleDate(g('date')),
    deedRef: clean(g('book')) ? 'deed ' + clean(g('book')) + '/' + (clean(g('page')) || '') : null };
}
const COUNTY_GIS = {
 'tn-davidson': { source:'Davidson County TN Metro cadastral parcels (SalePrice/OwnDate/ValidSale; no bed/bath/living sqft in layer)', sales:true, county:'Davidson County, TN',
  url:'https://maps.nashville.gov/arcgis/rest/services/Cadastral/Parcels/MapServer/0/query',
  f:{addr:'PropAddr',apn:'APN',type:'LUDesc',price:'SalePrice',date:'OwnDate',lotAcres:'Acres'} },
 'oh-cuyahoga': { source:'Cuyahoga County OH Fiscal Office parcel fabric (transfer price/date, rooms/living area; rooms are NOT bedrooms, no bath field)', sales:true, county:'Cuyahoga County, OH',
  url:'https://gis.cuyahogacounty.gov/server/rest/services/CCFO/Parcel_Fabric_Taxparcels/FeatureServer/0/query',
  f:{addr:null,city:'parcel_city',zip:'parcel_zip',apn:'parcel_id',sqft:'total_res_liv_area',type:'tax_luc_description',price:'last_sales_amount',date:'last_transfer_date',lotAcres:'parcel_acreage'}, addrParts:['parcel_addr','parcel_predir','parcel_street','parcel_suffix'], streetField:'parcel_street' },
 'oh-hamilton': { source:'Hamilton County OH CAGIS cadastral (sale amount/date/class; no bed/bath/living sqft in layer)', sales:true, county:'Hamilton County, OH',
  url:'https://cagisonline.hamilton-co.org/arcgis/rest/services/HCE/Cadastral/MapServer/0/query',
  f:{addr:null,apn:'PARCELID',type:'CLASS',price:'SALAMT',date:'SALDAT'}, addrParts:['ADDRNO','ADDRST','ADDRSF'], streetField:'ADDRST' },
 'ca-losangeles': { source:'Los Angeles County CA Assessor residential parcels (Bedrooms1/Bathrooms1/SQFTmain1/use; no sale price — enrolled value is NOT a sale)', sales:false, county:'Los Angeles County, CA',
  url:'https://services.arcgis.com/BLN4oKB0N1YSgvY8/ArcGIS/rest/services/LA_Residential_Parcels_ALL/FeatureServer/1/query',
  f:{addr:'SitusAddress',city:'SitusCity',zip:'SitusZIP',apn:'AIN',beds:'Bedrooms1',baths:'Bathrooms1',sqft:'SQFTmain1',year:'YearBuilt1',type:'UseDescription'} },
 'ga-dekalb': { source:'DeKalb County GA GIS parcels (RESFLRAREA/year/use; no beds/baths/sale in REST layer)', sales:false, county:'DeKalb County, GA',
  url:'https://dcgis.dekalbcountyga.gov/hosted/rest/services/Parcels/MapServer/0/query',
  f:{addr:'SITEADDRESS',apn:'PARCELID',sqft:'RESFLRAREA',year:'RESYRBLT',type:'USEDSCRP'} },
 'ga-fulton': { source:'Fulton County GA tax parcels REST (match/type/units only; no beds/baths/sqft/sale in layer)', sales:false, county:'Fulton County, GA',
  url:'https://services1.arcgis.com/AQDHTHDrZzfsFsB5/ArcGIS/rest/services/Tax_Parcels/FeatureServer/0/query',
  f:{addr:'Address',apn:'ParcelID',type:'LUCode',lotAcres:'LandAcres'} },
};
async function stateGisEvidence(st, q, fetchFn, cfgOverride) {
  const cfg = cfgOverride || STATE_GIS[st];
  const ps = countyLegal.parseStreet(q.street);
  const urls = cfg.ms ? ['https://gis.mississippi.edu/server/rest/services/Cadastral/MS_MDEQPARCELS_West_2024/MapServer/0/query',
      'https://gis.mississippi.edu/server/rest/services/Cadastral/MS_MDEQPARCELS_East_2024/MapServer/0/query']
    : cfg.az ? ['https://azwatermaps.azwater.gov/arcgis/rest/services/General/Parcels/MapServer/7/query'] : [cfg.url];
  const addrField = cfg.streetField || (cfg.addrParts ? cfg.addrParts[1] : cfg.f.addr);
  const fields = [...new Set([...Object.values(cfg.f).filter(Boolean), ...(cfg.addrParts || [])])].join(',');
  let subjFeat = null, usedUrl = urls[0];
  for (const url of urls) {
    /* Dec 20 30-state run: "100 Main St" statewide LIKE returned
       first 25 arbitrary parcels — subject often not among them
       (CO/NJ/OH/UT 0 facts). Narrow by ZIP/city in the query. */
    const narrow = cfg.f.zip && q.zip ? ` AND ${cfg.f.zip} LIKE '${escSql(String(q.zip))}%'`
      : cfg.f.city && q.city ? ` AND UPPER(${cfg.f.city}) LIKE '${escSql(String(q.city).toUpperCase())}%'`
      : q.zip ? ` AND UPPER(${addrField}) LIKE '%${escSql(String(q.zip))}%'` : '';
    const where = (cfg.addrParts
      ? (cfg.addrParts[0] === 'anumber'
        ? `anumber=${parseInt(ps.num,10)||0} AND UPPER(${addrField}) LIKE '%${ps.core}%'`
        : `${cfg.addrParts[0]}='${escSql(ps.num)}' AND UPPER(${addrField}) LIKE '%${ps.core}%'`)
      : `UPPER(${addrField}) LIKE '${ps.num} %${ps.core}%'`) + narrow;
    let feats = await arcgisQuery(url, { where, outFields: fields, returnGeometry: cfg.table ? 'false' : 'true', outSR: '4326', resultRecordCount: '100' }, fetchFn);
    if (!feats.length && narrow) /* ZIP/city field format mismatch — widen once */
      feats = await arcgisQuery(url, { where: where.slice(0, where.length - narrow.length), outFields: fields, returnGeometry: cfg.table ? 'false' : 'true', outSR: '4326', resultRecordCount: '100' }, fetchFn);
    const exacts = feats.filter(f => countyLegal.exactMatch(gisRecord(cfg, f.attributes || {}, q), ps, Object.assign({}, q, { zip: '', city: '' })));
    /* Dec 20 30-state run: exacts[0] fallback picked WRONG-TOWN
       parcels (100 Main St Natick MA -> Douglas parcel; Flintstone
       MD -> Westernport parcel) and priced off that town's sales
       at fake 0.1mi. No city/zip-consistent parcel = no subject,
       honest Screen — never another town's house. */
    subjFeat = exacts.find(f => { const r = gisRecord(cfg, f.attributes || {}, q);
      const zipOk = !q.zip || !r.zip || String(r.zip) === String(q.zip);
      const cityOk = !q.city || !r.city || r.city.toUpperCase().replace(/ [A-Z]{2}$/,'').includes(String(q.city).toUpperCase()) || String(q.city).toUpperCase().includes(r.city.toUpperCase().replace(/ (TWP|TOWNSHIP)$/, ''));
      return zipOk && cityOk && (String(r.zip || '') === String(q.zip || '') || cityOk); }) || null;
    if (subjFeat) { usedUrl = url; break; }
  }
  let subjectFacts = null;
  if (subjFeat) {
    const r = gisRecord(cfg, subjFeat.attributes || {}, q);
    subjectFacts = { beds: r.beds, baths: r.baths, sqft: r.sqft, yearBuilt: r.yearBuilt, propertyType: r.propertyType,
      manufactured: /MFG|MANUFACTURED|MOBILE/i.test(String(r.propertyType || '')) ? true : null,
      units: null, lotAcres: r.lotAcres, apn: r.apn, legal: r.legal, owner: r.owner,
      appraisedValue: r.appraisedValue, _factSource: cfg.source + ' parcel ' + (r.apn || ''),
      retrievedAt: new Date().toISOString().slice(0, 10) };
  }
  const anchors = [];
  const center = subjFeat && !cfg.table ? centroidOf(subjFeat.geometry) : null;
  /* Dec 20 30-state run: sales state but subject parcel not found
     (NE Valley) returned 0 anchors though same-street recorded
     sales exist. Fall back to same-street + same-ZIP (or city)
     priced sales, distance unknown — never another town. */
  if (cfg.sales && !center && ps.core) {
    const zipClause = cfg.f.zip && q.zip ? ` AND ${cfg.f.zip}='${escSql(String(q.zip))}'` : '';
    const cityClause = !zipClause && cfg.f.city && q.city ? ` AND UPPER(${cfg.f.city}) LIKE '${escSql(String(q.city).toUpperCase())}%'` : '';
    if (zipClause || cityClause) {
      let feats2 = await arcgisQuery(usedUrl, { where: `${cfg.priceWhere || cfg.f.price + '>5000'} AND UPPER(${addrField}) LIKE '%${ps.core}%'${zipClause}${cityClause}`,
        outFields: fields, returnGeometry: 'false', resultRecordCount: '300' }, fetchFn);
      /* Same-street empty (CO Gaylord not in composite): same-ZIP
         priced sales, distance unknown, tiers label widened. */
      if (!feats2.length)
        feats2 = await arcgisQuery(usedUrl, { where: `${cfg.priceWhere || cfg.f.price + '>5000'}${zipClause}${cityClause}`,
          outFields: fields, returnGeometry: 'false', resultRecordCount: '1000' }, fetchFn);
      for (const f of feats2) {
        const r = gisRecord(cfg, f.attributes || {}, q);
        if (!r.address || !(r.price > 5000) || !r.date) continue;
        if (countyLegal.exactMatch(r, ps, Object.assign({}, q, { zip: '', city: '' }))) continue; /* subject itself */
        anchors.push({ address: r.address + (r.city ? ', ' + r.city : (q.city ? ', ' + q.city : '')) + ', ' + st + (r.zip ? ' ' + r.zip : ''),
          amount: r.price, date: r.date, beds: r.beds, baths: r.baths, sqft: r.sqft, yearBuilt: r.yearBuilt,
          propertyType: r.propertyType, distance: null, sold: true, soldStatus: 'recorded sale', source: cfg.source,
          sourceRef: 'parcel ' + (r.apn || '') + (r.deedRef ? ' ' + r.deedRef : ''), apn: r.apn });
      }
    }
  }
  if (cfg.sales && center) {
    const near = await arcgisQuery(usedUrl, { where: cfg.priceWhere || `${cfg.f.price}>5000`,
      geometry: [center.lon - 0.025, center.lat - 0.02, center.lon + 0.025, center.lat + 0.02].join(','),
      geometryType: 'esriGeometryEnvelope', inSR: '4326', spatialRel: 'esriSpatialRelIntersects',
      outFields: fields, returnGeometry: 'true', outSR: '4326', resultRecordCount: '1000' /* Dec25 nationwide density */ }, fetchFn);
    let nearList = near;
    /* Phase11 CT: condo subject, envelope pool was SFR from next
       town — type-matched expansion (same authoritative type field,
       wider envelope, disclosed by distance) before qualification.
       Rules unchanged; SFR still rejected for condo. */
    if (subjectFacts && subjectFacts.propertyType && cfg.f.type) {
      const typed = await arcgisQuery(usedUrl, { where: `${cfg.priceWhere || cfg.f.price + '>5000'} AND ${cfg.f.type}='${escSql(subjectFacts.propertyType)}'`,
        geometry: [center.lon - 0.06, center.lat - 0.05, center.lon + 0.06, center.lat + 0.05].join(','),
        geometryType: 'esriGeometryEnvelope', inSR: '4326', spatialRel: 'esriSpatialRelIntersects',
        outFields: fields, returnGeometry: 'true', outSR: '4326', resultRecordCount: '1000' /* Dec25 nationwide density */ }, fetchFn);
      if (typed.length) nearList = typed.concat(nearList);
    }
    if (!nearList.length) nearList = await arcgisQuery(usedUrl, { where: '1=1',
      geometry: [center.lon - 0.025, center.lat - 0.02, center.lon + 0.025, center.lat + 0.02].join(','),
      geometryType: 'esriGeometryEnvelope', inSR: '4326', spatialRel: 'esriSpatialRelIntersects',
      outFields: fields, returnGeometry: 'true', outSR: '4326', resultRecordCount: '1000' /* Dec25 nationwide density */ }, fetchFn);
    for (const f of nearList) {
      const r = gisRecord(cfg, f.attributes || {}, q);
      const dist = milesBetween(center, centroidOf(f.geometry));
      if (!r.address || dist == null || dist <= 0.01 || dist > ((subjectFacts && r.propertyType === subjectFacts.propertyType) ? 5 : 2) || !(r.price > 5000) || !r.date) continue;
      anchors.push({ address: r.address + (r.city ? ', ' + r.city : (q.city ? ', ' + q.city : '')) + ', ' + st + (r.zip ? ' ' + r.zip : ''),
        amount: r.price, date: r.date, beds: r.beds, baths: r.baths, sqft: r.sqft, yearBuilt: r.yearBuilt,
        propertyType: r.propertyType, distance: dist, sold: true, soldStatus: 'recorded sale', source: cfg.source,
        sourceRef: 'parcel ' + (r.apn || '') + (r.deedRef ? ' ' + r.deedRef : ''), apn: r.apn });
    }
  }
  return { adapter: cfg.county ? 'county-gis' : st.toLowerCase() + '-statewide-gis', county: cfg.county || null, source: cfg.source, subjectFacts, anchors,
    reason: cfg.sales ? null : (NON_DISCLOSURE[st] || cfg.source + ' — subject facts filled, no official sale price in statewide layer, Screen') };
}
/* ===== Broward County BCPA (Plantation etc, Dec 25, 2026) =====
   Free official Broward County Property Appraiser GIS
   (gisweb-adapters.bcpa.net BCPA_EXTERNAL_JAN26) + bcpa.net
   property record (recinfo). Live-probed Dec 25: layer 16
   Parcels is folio+geometry only; sales layers 17/18/19
   (2026/2025/2024) carry folio + SALE_DATE/SALE_AMOUNT/
   SALE_VER + parcel geometry; table 36 BCPA_INFO carries
   situs address/use/sqft/units/year by folio; table 37
   BCPA_SALES carries 2023-2026 sales by folio. No beds/baths
   in GIS — recinfo Units/Beds/Baths fills them by folio.
   WAF: AND/OR/IN in a query 403s (probed GET+POST) — every
   query below is single-predicate + client-side filtering.
   Joined Sales-Group layers (20/21/22) probed 9-40s/flaky —
   not used. Gate unchanged; nothing labeled exact here. */
const BROWARD_CITIES = new Set(['plantation','fort lauderdale','hollywood','pembroke pines',
  'miramar','coral springs','pompano beach','davie','sunrise','weston','tamarac','margate',
  'coconut creek','deerfield beach','hallandale beach','dania beach','cooper city','parkland',
  'lauderdale lakes','lauderhill','oakland park','wilton manors','lighthouse point',
  'sea ranch lakes','hillsboro beach','lazy lake','pembroke park','west park',
  'lauderdale-by-the-sea','north lauderdale','southwest ranches']);
function isBroward(q) {
  if (!q || String(q.state || '').toUpperCase() !== 'FL') return false;
  if (String(q.county || '').toLowerCase().includes('broward')) return true;
  return BROWARD_CITIES.has(String(q.city || '').toLowerCase().trim());
}
/* SITUS_CITY is a 2-letter code. Only codes proven against a
   known record Dec 25 are mapped; unmapped = city omitted,
   ZIP stands — never a guessed city on an anchor address. */
const BCPA_CITY = { PL: 'Plantation', PI: 'Pembroke Pines', CS: 'Coral Springs', LH: 'Lauderhill' };
const BCPA_USE = { '00': 'Vacant land', '01': 'Single Family Residence', '02': 'Manufactured home',
  '03': 'Multifamily (10+ units)', '04': 'Condominium', '05': 'Cooperative',
  '08': 'Multifamily (under 10 units)' };
function bcpaOrdinal(name) {
  const s = clean(name);
  if (!s || !/^\d+$/.test(s)) return s;
  const n = +s, suf = (n % 100 >= 11 && n % 100 <= 13) ? 'TH'
    : n % 10 === 1 ? 'ST' : n % 10 === 2 ? 'ND' : n % 10 === 3 ? 'RD' : 'TH';
  return s + suf; /* BCPA writes NW 7 DR; leads write NW 7th Dr */
}
function bcpaInfoRecord(a) {
  const zip5 = String(a.SITUS_ZIP_CODE || '').replace(/\D/g, '').slice(0, 5) || null;
  const underAir = num(String(a.UNDER_AIR_SQFT || '').replace(/,/g, ''));
  const adj = num(a.BLDG_ADJ_SQ_FOOTAGE);
  const use = clean(a.USE_CODE);
  return { address: [clean(a.SITUS_STREET_NUMBER), clean(a.SITUS_STREET_DIRECTION),
      bcpaOrdinal(a.SITUS_STREET_NAME), clean(a.SITUS_STREET_TYPE)].filter(Boolean).join(' '),
    city: BCPA_CITY[clean(a.SITUS_CITY)] || null, zip: zip5, apn: clean(a.FOLIO_NUMBER),
    owner: clean(a.NAME_LINE_1),
    sqft: underAir >= 100 ? underAir : (adj >= 100 ? adj : null),
    sqftBasis: underAir >= 100 ? 'BCPA under-air sqft' : (adj >= 100 ? 'BCPA adjusted building sqft' : null),
    yearBuilt: num(a.ACTUAL_YEAR_BUILT) >= 1600 ? num(a.ACTUAL_YEAR_BUILT) : null,
    units: num(a.BLDG_UNITS) > 0 ? num(a.BLDG_UNITS) : null,
    propertyType: use ? ((BCPA_USE[use] || 'Residential') + ' (BCPA use ' + use + ')') : null,
    manufactured: use === '02' ? true : null };
}
const BCPA_BASE = 'https://gisweb-adapters.bcpa.net/arcgis/rest/services/BCPA_EXTERNAL_JAN26/MapServer';
const BCPA_INFO_FIELDS = 'FOLIO_NUMBER,SITUS_STREET_NUMBER,SITUS_STREET_DIRECTION,SITUS_STREET_NAME,SITUS_STREET_TYPE,SITUS_CITY,SITUS_ZIP_CODE,USE_CODE,BLDG_ADJ_SQ_FOOTAGE,UNDER_AIR_SQFT,BLDG_UNITS,ACTUAL_YEAR_BUILT,NAME_LINE_1';
async function browardEvidence(q, fetchFn) {
  const source = 'Broward County Property Appraiser (BCPA) GIS recorded sales + parcel record';
  const ps = countyLegal.parseStreet(q.street);
  /* Subject: single-predicate house-number query on BCPA_INFO
     (4841 countywide = 124 rows probed), exactMatch decides. */
  /* Census center in parallel: envelope legs are the long pole
     (1.4-9.9s probed), starting them after subject+geometry
     starved recinfo enrichment past the evidence deadline. */
  const [subjFeats, censusCenter] = await Promise.all([
    ps.num ? arcgisQuery(BCPA_BASE + '/36/query',
      { where: `SITUS_STREET_NUMBER='${escSql(ps.num)}'`, outFields: BCPA_INFO_FIELDS,
        returnGeometry: 'false', orderByFields: 'FOLIO_NUMBER', resultRecordCount: '1000' },
      fetchFn, 8000, 4000) : Promise.resolve([]),
    q.street ? censusGeocode(q.street + (q.city ? ', ' + q.city : '') + ', FL' +
      (q.zip ? ' ' + q.zip : ''), fetchFn).catch(() => null) : Promise.resolve(null)]);
  const subjCands = subjFeats.map(f => bcpaInfoRecord(f.attributes || {}))
    .filter(r => countyLegal.exactMatch(r, ps, q));
  const subj = subjCands[0] || null;
  let subjectFacts = null, center = null;
  if (subj) {
    subjectFacts = { beds: null, baths: null, sqft: subj.sqft, sqftBasis: subj.sqftBasis,
      yearBuilt: subj.yearBuilt, propertyType: subj.propertyType, manufactured: subj.manufactured,
      units: subj.units, apn: subj.apn, legal: null, owner: subj.owner, zip: subj.zip,
      _factSource: source + ' folio ' + (subj.apn || '') +
        (subjCands.length > 1 ? ' — ' + subjCands.length + ' exact-address folios (units), first by folio' : ''),
      retrievedAt: new Date().toISOString().slice(0, 10) };
    center = censusCenter;
    if (!center) {
      const geomFeats = await arcgisQuery(BCPA_BASE + '/16/query',
        { where: `FOLIO='${escSql(subj.apn)}'`, outFields: 'FOLIO',
          returnGeometry: 'true', outSR: '4326', maxAllowableOffset: '0.0002', geometryPrecision: '5' },
        fetchFn, 8000, 4000);
      center = geomFeats.length ? centroidOf(geomFeats[0].geometry) : null;
    }
  }
  if (!center) center = censusCenter;
  const centerSource = censusCenter && center === censusCenter
    ? 'Broward County BCPA GIS parcel geometry (subject center US Census geocoder)'
    : 'Broward County BCPA GIS parcel geometry';
  /* Sales pool: 1mi envelope on the per-year sales layers
     (real parcel-geometry distance, NOT widened) in parallel
     with the subject-section folio-prefix sales table (same-
     street sales beyond the envelope / older years; distance
     null there unless the envelope also caught the parcel). */
  const S = 'SQLGIS02.dbo.BCPA_SALES.';
  const saleFields = [S + 'FOLIO_NUMBER', S + 'SALE_DATE', S + 'SALE_AMOUNT', S + 'SALE_VER', S + 'SALE_YEAR'].join(',');
  const yearLayer = { 2026: 17, 2025: 18, 2024: 19 };
  const yr = new Date().getFullYear();
  /* Current+prior year only: exact tier is <=12mo, older context
     comes from the section-prefix sales table below. Each joined
     layer probed 1.4-9.9s live — bounded 8s, no retry, a timed-out
     year leaves the other year + prefix pool standing. */
  const envJobs = center ? [yr, yr - 1].filter(y => yearLayer[y]).map(y =>
    arcgisQuery(BCPA_BASE + '/' + yearLayer[y] + '/query',
      { where: '1=1', geometry: [center.lon - 0.017, center.lat - 0.0145, center.lon + 0.017, center.lat + 0.0145].join(','),
        geometryType: 'esriGeometryEnvelope', inSR: '4326', spatialRel: 'esriSpatialRelIntersects',
        outFields: saleFields, returnGeometry: 'true', outSR: '4326',
        maxAllowableOffset: '0.0002', geometryPrecision: '5' },
      fetchFn, 7000, 0).catch(() => [])) : [];
  const prefix = subj && subj.apn ? String(subj.apn).slice(0, 6) : null;
  const prefixJob = prefix ? arcgisQuery(BCPA_BASE + '/37/query',
    { where: `FOLIO_NUMBER LIKE '${escSql(prefix)}%'`,
      outFields: 'FOLIO_NUMBER,SALE_DATE,SALE_AMOUNT,SALE_VER,SALE_YEAR',
      returnGeometry: 'false', orderByFields: 'SALE_DATE DESC', resultRecordCount: '500' },
    fetchFn, 8000, 4000).catch(() => []) : Promise.resolve([]);
  const [envResults, prefixFeats] = await Promise.all([Promise.all(envJobs), prefixJob]);
  const pool = new Map(); /* folio|date|amount -> sale, distance copy wins */
  const addSale = (folio, dateMs, amountRaw, ver, dist) => {
    const amount = num(String(amountRaw || '').replace(/[^0-9.]/g, ''));
    const date = validSaleDate(dateMs);
    if (!folio || (subj && folio === subj.apn) || !(amount > 5000) || amount > 2000000 || !date) return;
    if (dist != null && (dist <= 0.01 || dist > 1)) return;
    const k = folio + '|' + date + '|' + amount;
    const prev = pool.get(k);
    if (!prev || (prev.distance == null && dist != null))
      pool.set(k, { folio, amount, date, saleVer: clean(ver), distance: dist });
  };
  for (const feats of envResults) for (const f of feats || []) {
    const a = f.attributes || {};
    addSale(clean(a[S + 'FOLIO_NUMBER']), a[S + 'SALE_DATE'], a[S + 'SALE_AMOUNT'], a[S + 'SALE_VER'],
      center ? milesBetween(center, centroidOf(f.geometry)) : null);
  }
  for (const f of prefixFeats || []) {
    const a = f.attributes || {};
    addSale(clean(a.FOLIO_NUMBER), a.SALE_DATE, a.SALE_AMOUNT, a.SALE_VER, null);
  }
  /* INFO join by section prefix pages (single-predicate LIKE;
     a section is ~1.9K rows probed, 2-3 pages of 1000). */
  /* Join only sales that can survive: recent/near envelope rows
     plus every same-section prefix row (same-street check needs
     INFO). Pages sequential per prefix, stop on a short page. */
  const cut18 = Date.now() - 548 * 864e5;
  const joinPool = [...pool.values()]
    .sort((x, y) => ((Date.parse(x.date) >= cut18 ? 0 : 1) - (Date.parse(y.date) >= cut18 ? 0 : 1)) ||
      ((x.distance == null ? 99 : x.distance) - (y.distance == null ? 99 : y.distance)) ||
      String(y.date).localeCompare(String(x.date)))
    .slice(0, 200);
  const joinFolios = new Set(joinPool.map(s => s.folio));
  const prefixes = [...new Set(joinPool.map(s => String(s.folio).slice(0, 6)))].slice(0, 10);
  const infoByFolio = new Map();
  await Promise.all(prefixes.map(async p => {
    for (const off of [0, 1000, 2000]) {
      const feats = await arcgisQuery(BCPA_BASE + '/36/query',
        { where: `FOLIO_NUMBER LIKE '${escSql(p)}%'`,
          outFields: BCPA_INFO_FIELDS.replace(',NAME_LINE_1', ''),
          returnGeometry: 'false', orderByFields: 'FOLIO_NUMBER',
          resultRecordCount: '1000', resultOffset: String(off) },
        fetchFn, 8000, 0).catch(() => []);
      for (const f of feats || []) {
        const r = bcpaInfoRecord(f.attributes || {});
        if (r.apn && joinFolios.has(r.apn) && !infoByFolio.has(r.apn)) infoByFolio.set(r.apn, r);
      }
      if (!feats || feats.length < 1000) break;
    }
  }));
  const anchors = [];
  for (const s of joinPool) {
    const r = infoByFolio.get(s.folio);
    if (!r || !/^\d+\s/.test(r.address)) continue; /* no situs identity = no anchor */
    /* Prefix-pool sales keep only same-street rows when they
       carry no proven distance (section-wide context would
       flood the pool); envelope rows already distance-proven. */
    if (s.distance == null) {
      const toks = r.address.toUpperCase().split(/[^A-Z0-9]+/).filter(Boolean);
      const sameStreet = ps.name.every(t => toks.includes(t)) &&
        (!ps.dir || toks.includes(ps.dir)) && (!ps.suffix || toks.includes(ps.suffix));
      if (!sameStreet) continue;
    }
    anchors.push({ address: r.address + (r.city ? ', ' + r.city : '') + ', FL' + (r.zip ? ' ' + r.zip : ''),
      amount: s.amount, date: s.date, beds: null, baths: null, sqft: r.sqft, sqftBasis: r.sqftBasis,
      yearBuilt: r.yearBuilt, propertyType: r.propertyType, manufactured: r.manufactured,
      units: r.units, distance: s.distance,
      distanceSource: s.distance != null ? centerSource : null,
      sold: true, soldStatus: 'recorded sale', source,
      sourceRef: 'folio ' + s.folio + (s.saleVer ? ' sale-ver ' + s.saleVer : ''),
      apn: s.folio, saleVer: s.saleVer });
  }
  const cut12 = Date.now() - 365 * 864e5;
  anchors.sort((x, y) => ((Date.parse(x.date) >= cut12 ? 0 : 1) - (Date.parse(y.date) >= cut12 ? 0 : 1)) ||
    ((x.distance == null ? 99 : x.distance) - (y.distance == null ? 99 : y.distance)) ||
    String(y.date).localeCompare(String(x.date)) || anchorTie(x, y));
  return { adapter: 'fl-broward-bcpa', county: 'Broward County, FL', source, subjectFacts,
    anchors: anchors.slice(0, 200),
    reason: subjectFacts ? null
      : 'subject parcel not found in Broward County BCPA records for this exact address — identity unverified, Screen never Approved' };
}
/* BCPA property record by folio: Units/Beds/Baths, adjusted
   building sqft, actual year built, abbreviated legal, use.
   Folio on the page must match the record's folio — a wrong-
   parcel record never merges. */
function parseBcpaRecinfo(html, folio) {
  const t = stripTags(String(html || '').replace(/<script[\s\S]*?<\/script>/gi, ' '));
  if (!/Broward County Property Appraiser/i.test(t)) return null;
  const idm = t.match(/ID #\s*([A-Za-z0-9 ]{12,})/);
  const pageFolio = idm ? idm[1].replace(/[^A-Za-z0-9]/g, '').slice(0, 12).toUpperCase() : null;
  const want = String(folio || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  if (!pageFolio || pageFolio !== want) return null; /* condo folios carry letters */
  const ubb = t.match(/Units\/Beds\/Baths\s+([\d.]+)\/([\d.]+)\/([\d.]+)/);
  const adj = t.match(/Adj\. Bldg\. S\.F\.\s*\(\s*Card\s*,\s*Sketch\s*\)\s*([\d,]+)/);
  const yr = t.match(/Eff\.\/Act\. Year Built:\s*(\d{4})\/(\d{4})/);
  const legal = t.match(/Legal Description\s+(.+?)\s+(?:-->|Owner Alert|The just values|Property Assessment Values)/i); /* page splits 'Abbr eviated' */
  const addr = t.match(/Property Address\s+(\d+\s+.+?)\s+Property Owner/i);
  const use = t.match(/\bUse\s+(\d{2})\s*-\s*\d{2}\b/);
  return { apn: folio, address: addr ? clean(addr[1].replace(/,.*$/, '')) : null,
    units: ubb && num(ubb[1]) > 0 ? num(ubb[1]) : null,
    beds: ubb && num(ubb[2]) > 0 ? num(ubb[2]) : null,
    baths: ubb && num(ubb[3]) > 0 ? num(ubb[3]) : null,
    sqft: adj ? num(adj[1].replace(/,/g, '')) : null, /* adjusted building area */
    yearBuilt: yr ? num(yr[2]) : null, /* actual, not effective */
    legal: legal ? clean(legal[1]) : null,
    propertyType: use ? ((BCPA_USE[use[1]] || 'Residential') + ' (BCPA use ' + use[1] + ')') : null };
}
async function bcpaRecinfoEnrich(records, fetchFn, subjectFacts) {
  const out = records.slice();
  const idx = prioritizeEnrichCandidates(out.map((r, i) => [r, i])
    .filter(([r]) => /^[A-Za-z0-9]{12}$/.test(String(r.apn || '')) &&
      /Broward County Property Appraiser/.test(String(r.source || ''))), 16, null, subjectFacts);
  let partial = false;
  const attempt = async (r, j) => {
    const html = await fetchText('https://bcpa.net/recinfo.asp?URL_Folio=' +
      encodeURIComponent(String(r.apn)), null, fetchFn, 3500);
    const parcel = html ? parseBcpaRecinfo(html, r.apn) : null;
    if (parcel) out[j] = enrich.enrichRecord(r, parcel,
      'Broward County Property Appraiser property record (bcpa.net recinfo)', 'apn');
    return !!parcel;
  };
  for (let i = 0; i < idx.length; i += 16) {
    await Promise.all(idx.slice(i, i + 16).map(async ([r, j]) => {
      let okP = await attempt(r, j);
      if (!okP) okP = await attempt(r, j); /* one bounded retry, Duval PAO pattern */
      if (!okP) partial = true;
    }));
  }
  out._paoPartial = partial;
  return out;
}
/* FL: FDOR statewide recent sales by envelope + Duval GIS street
   last-sale (CAMA_VAL is last sale price, SALESL* its date; $100
   quit-claims excluded by price floor). */
async function flEvidence(q, fetchFn) {
  const anchors = [];
  const ps = countyLegal.parseStreet(q.street);
  /* Dec 25 Broward: non-Duval Broward cities (Plantation etc)
     route to the BCPA adapter — FDOR ZIP fallback below only
     merges when the BCPA pool is thin (<12), widened labeled. */
  const broward = (gisMarketFor(q) !== 'duval' && isBroward(q))
    ? await browardEvidence(q, fetchFn).catch(() => null) : null;
  if (broward) anchors.push(...(broward.anchors || []));
  const [base, duvalFeats] = await Promise.all([
    gisEvidence(q, fetchFn).catch(() => null),
    gisMarketFor(q) === 'duval' ? arcgisQuery('https://maps.coj.net/coj/rest/services/CityBiz/Parcels/MapServer/0/query',
      { where: `ST_NAME LIKE '${ps.core}%' AND ZIPCODE=${parseInt(q.zip, 10) || 0}`,
        outFields: 'RE,STREET_NO,ST_DIR,ST_NAME,ST_TYPE,ZIPCODE,CAMA_VAL,SALESLDD,SALESLMM,SALESLYY,LAT,LONG,DESCPU',
        returnGeometry: 'false', resultRecordCount: '200' }, fetchFn) : Promise.resolve([])]);
  if (gisMarketFor(q) === 'duval') {
    let feats = duvalFeats;
    if (!feats.length) feats = await arcgisQuery('https://maps.coj.net/coj/rest/services/CityBiz/Parcels/MapServer/0/query',
      { where: `ST_NAME LIKE '${ps.core}%' AND ZIPCODE=${parseInt(q.zip, 10) || 0}`,
        outFields: 'RE,STREET_NO,ST_DIR,ST_NAME,ST_TYPE,ZIPCODE,CAMA_VAL,SALESLDD,SALESLMM,SALESLYY,LAT,LONG,DESCPU',
        returnGeometry: 'false', resultRecordCount: '200' }, fetchFn); /* r5 Duval flaky 0.8-10s: one retry, then Blobs cache */
    const subj = feats.find(f => String((f.attributes || {}).STREET_NO) === ps.num);
    const sc = subj ? { lat: num(subj.attributes.LAT), lon: num(subj.attributes.LONG) } : null;
    for (const f of feats) {
      const a = f.attributes || {};
      const price = num(a.CAMA_VAL);
      const date = (a.SALESLYY > 1990 && a.SALESLMM >= 1) ? validSaleDate(a.SALESLYY + '-' + String(a.SALESLMM).padStart(2, '0') + '-' + String(a.SALESLDD || 15).padStart(2, '0')) : null;
      if (!(price > 5000) || price > 2000000 || !date || !a.STREET_NO) continue;
      const dist = sc && a.LAT ? milesBetween(sc, { lat: num(a.LAT), lon: num(a.LONG) }) : null;
      if (dist != null && (dist <= 0.01 || dist > 2)) continue;
      const addr = [clean(a.STREET_NO), clean(a.ST_DIR), clean(a.ST_NAME), clean(a.ST_TYPE)].filter(Boolean).join(' ');
      anchors.push({ address: addr + ', Jacksonville, FL ' + (a.ZIPCODE || q.zip || ''), amount: price, date,
        beds: null, baths: null, sqft: null, yearBuilt: null, propertyType: clean(a.DESCPU), distance: dist,
        sold: true, soldStatus: 'recorded sale',
        source: 'Duval County PAO / City of Jacksonville GIS Parcels (last sale price/date)',
        sourceRef: 'RE ' + clean(a.RE), apn: (clean(a.RE) || '').replace(/^(\d{6})\s+(\d{4})$/, '$1-$2') || null });
    }
    /* Dec24 dense (2224: 21 same-street anchors, 0 exact bed/bath —
       exact 2/1 sales sit on neighboring streets, never searched).
       Duval GIS carries LAT/LONG on every parcel: free ~1mi envelope
       of recent recorded sales with REAL distance, NOT widenedArea,
       so exact T0/T1 can qualify on proven distance+specs. Pool
       capped deterministically (non-vacant, newest, nearest) before
       enrichment; tier gate unchanged, nothing labeled exact here. */
    if (sc && sc.lat != null && sc.lon != null) {
      const _yr = new Date().getFullYear();
      const envFeats = await arcgisQuery('https://maps.coj.net/coj/rest/services/CityBiz/Parcels/MapServer/0/query',
        { where: `LAT BETWEEN ${sc.lat - 0.0145} AND ${sc.lat + 0.0145} AND LONG BETWEEN ${sc.lon - 0.017} AND ${sc.lon + 0.017} AND CAMA_VAL>5000 AND CAMA_VAL<=2000000 AND SALESLYY>=${_yr - 1}`,
          outFields: 'RE,STREET_NO,ST_DIR,ST_NAME,ST_TYPE,ZIPCODE,CAMA_VAL,SALESLDD,SALESLMM,SALESLYY,LAT,LONG,DESCPU',
          orderByFields: 'SALESLYY DESC,SALESLMM DESC',
          returnGeometry: 'false', resultRecordCount: '500' }, fetchFn);
      const envRows = [];
      for (const f of envFeats) {
        const a = f.attributes || {};
        const price = num(a.CAMA_VAL);
        const date = (a.SALESLYY > 1990 && a.SALESLMM >= 1) ? validSaleDate(a.SALESLYY + '-' + String(a.SALESLMM).padStart(2, '0') + '-' + String(a.SALESLDD || 15).padStart(2, '0')) : null;
        if (!(price > 5000) || price > 2000000 || !date || !a.STREET_NO || !a.LAT) continue;
        if (subj && String(a.RE) === String(subj.attributes.RE)) continue;
        const dist = milesBetween(sc, { lat: num(a.LAT), lon: num(a.LONG) });
        if (dist == null || dist <= 0.01 || dist > 1) continue;
        const addr = [clean(a.STREET_NO), clean(a.ST_DIR), clean(a.ST_NAME), clean(a.ST_TYPE)].filter(Boolean).join(' ');
        envRows.push({ address: addr + ', Jacksonville, FL ' + (a.ZIPCODE || q.zip || ''), amount: price, date,
          beds: null, baths: null, sqft: null, yearBuilt: null, propertyType: clean(a.DESCPU), distance: dist,
          distanceSource: 'Duval County GIS parcel LAT/LONG',
          sold: true, soldStatus: 'recorded sale',
          source: 'Duval County PAO / City of Jacksonville GIS Parcels (last sale price/date, 1mi envelope)',
          sourceRef: 'RE ' + clean(a.RE), apn: (clean(a.RE) || '').replace(/^(\d{6})\s+(\d{4})$/, '$1-$2') || null });
      }
      const _cut12 = Date.now() - 365 * 864e5;
      envRows.sort((x, y) => ((/vacant/i.test(String(x.propertyType || '')) ? 1 : 0) - (/vacant/i.test(String(y.propertyType || '')) ? 1 : 0)) ||
        ((Date.parse(x.date) >= _cut12 ? 0 : 1) - (Date.parse(y.date) >= _cut12 ? 0 : 1)) ||
        (x.distance - y.distance) || String(y.date).localeCompare(String(x.date)) || anchorTie(x, y));
      anchors.push(...envRows.slice(0, 100));
    }
  }
  /* Dec25: FDOR envelope probed, layer >40s timeout live — removed, ZIP fallback below stands. */
  if (anchors.length < 12 && q.zip) {
    /* Dec 23 (1110 Busac): same-street Duval sales = 1 anchor, and
       the FDOR ZIP fallback only ran at ZERO anchors, so a real
       house priced off one sale while the ZIP held plenty.
       Widen labeled: merge FDOR ZIP recent sales whenever the
       same-street pool is thin (<12); distance unknown = widened
       area, never exact-tier (gemini-comps tier gate). */
    const feats = await arcgisQuery('https://services9.arcgis.com/Gh9awoU677aKree0/arcgis/rest/services/Florida_Statewide_Cadastral/FeatureServer/0/query',
      { where: `PHY_ZIPCD=${parseInt(q.zip, 10) || 0} AND SALE_PRC1>5000 AND SALE_YR1>=2024`,
        outFields: 'PARCEL_ID,PHY_ADDR1,PHY_CITY,PHY_ZIPCD,SALE_PRC1,SALE_YR1,SALE_MO1,OR_BOOK1,OR_PAGE1,TOT_LVG_AR,ACT_YR_BLT,DOR_UC',
        orderByFields: 'SALE_YR1 DESC,SALE_MO1 DESC',
        returnGeometry: 'false', resultRecordCount: '200' }, fetchFn);
    for (const f of feats) {
      const a = f.attributes || {};
      const date = a.SALE_YR1 > 1990 ? validSaleDate(a.SALE_YR1 + '-' + String(parseInt(a.SALE_MO1, 10) || 6).padStart(2, '0') + '-15') : null;
      if (!clean(a.PHY_ADDR1) || !/^\d+\s/.test(a.PHY_ADDR1) || !date) continue;
      anchors.push({ address: clean(a.PHY_ADDR1) + ', ' + (clean(a.PHY_CITY) || q.city || '') + ', FL ' + (a.PHY_ZIPCD || q.zip || ''),
        amount: num(a.SALE_PRC1), date, beds: null, baths: null, sqft: num(a.TOT_LVG_AR), yearBuilt: num(a.ACT_YR_BLT),
        propertyType: clean(a.DOR_UC), distance: null, widenedArea: true, sold: true, soldStatus: 'recorded sale',
        source: 'Florida FDOR statewide cadastral (recorded sale, ZIP widened)',
        sourceRef: 'parcel ' + clean(a.PARCEL_ID) + (clean(a.OR_BOOK1) ? ' deed ' + clean(a.OR_BOOK1) + '/' + (clean(a.OR_PAGE1) || '') : ''),
        apn: clean(a.PARCEL_ID) });
    }
  }
  if (broward) return { adapter: 'fl-broward-bcpa', county: 'Broward County, FL',
    source: broward.source + (anchors.some(a => a.widenedArea) ? ' + Florida FDOR statewide cadastral (ZIP widened)' : ''),
    subjectFacts: broward.subjectFacts || (base ? base.subjectFacts : null), anchors,
    reason: broward.reason || (anchors.length ? null
      : 'Broward County BCPA returned no priced nearby sales — Screen') };
  return { adapter: 'fl-fdor-duval', county: base ? base.county : null, source: STATE_GIS.FL.source,
    subjectFacts: base ? base.subjectFacts : null, anchors,
    reason: anchors.length ? null : 'Florida FDOR carries only ~2yr sale window and Duval GIS returned no priced nearby sales — Screen' };
}
/* IN: DLGF Gateway Sales Disclosure (statewide, public JSON API).
   Marion county code 49 proven; other counties searched by
   street+ZIP without county filter. */
async function inEvidence(q, fetchFn) {
  const basePromise = gisEvidence(q, fetchFn).catch(() => null);
  const ps = countyLegal.parseStreet(q.street);
  const anchors = [], seenSdf = new Set();
  const streetQ = (ps.name.join(' ') + ' ' + (ps.suffix || '')).trim();
  const years = [2026, 2025, 2024, 2023];
  const yearResults = await Promise.all(years.map(year => {
    const body = 'searchProperty=' + encodeURIComponent(JSON.stringify({
      Year: String(year), County: gisMarketFor(q) === 'marion' ? '49' : '',
      ParcelNumber: '', ParcelAddress: streetQ, ZipCode: q.zip || '',
      ValidforTrending: 'Selected', PropertyClass: 'Selected' })) + '&draw=1&start=0&length=200';
    return fetchJson('https://gatewaysdf.ifionline.org/api/fileApi/SearchList',
      { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body }, fetchFn, 8000);
  }));
  for (const d of yearResults) {
    for (const r of (d && d.data) || []) {
      const price = num(String(r.salesPrice || '').replace(/,/g, ''));
      const date = validSaleDate(r.saleDate);
      if (!(price > 5000) || !date || seenSdf.has(r.sdF_ID)) continue;
      if (num(String(r.avImprovement || '').replace(/,/g, '')) === 0 && String(r.propertyClassCode || '') === '500') continue;
      seenSdf.add(r.sdF_ID);
      anchors.push({ address: clean(String(r.parcelAddress || '').replace(/,,/g, ',')) || (q.street + ', IN'),
        amount: price, date, beds: null, baths: null, sqft: null, yearBuilt: null,
        propertyType: clean(r.propertyClassCode), distance: null, sold: true, soldStatus: 'recorded sale',
        source: 'Indiana DLGF Gateway Sales Disclosure (official SDF)',
        sourceRef: 'SDF ' + r.sdF_ID + ' parcel ' + r.parcelNumber, apn: clean(r.parcelNumber) });
    }
  }
  /* Dec24 dense (Plainfield: 5 same-street SDF sales total, 0 exact
     — neighboring-street sales never searched). Marion GIS envelope
     (~0.55mi) names the real neighboring streets; SDF recent years
     for the 6 densest, same official disclosure feed. Distance is
     proven later (GIS parcel match / Census fillExactDistances);
     widenedArea NOT set, tier gate still decides exact. */
  if (gisMarketFor(q) === 'marion' && q.zip) {
    const subjFeats = await arcgisQuery(GIS_MARKETS.marion.url,
      { where: GIS_MARKETS.marion.where(ps), outFields: GIS_MARKETS.marion.outFields,
        returnGeometry: 'true', outSR: '4326', resultRecordCount: '10' }, fetchFn).catch(() => []);
    const subjF = (subjFeats || []).find(f => countyLegal.exactMatch(
      GIS_MARKETS.marion.parse(f.attributes || {}), ps, q));
    const center = subjF ? centroidOf(subjF.geometry) : null;
    if (center) {
      const envFeats = await arcgisQuery(GIS_MARKETS.marion.url,
        { where: `ZIPCODE='${escSql(String(q.zip))}'`,
          geometry: [center.lon - 0.0105, center.lat - 0.008, center.lon + 0.0105, center.lat + 0.008].join(','),
          geometryType: 'esriGeometryEnvelope', inSR: '4326', spatialRel: 'esriSpatialRelIntersects',
          outFields: 'STREET_NAME,SUFFIX,ZIPCODE', returnGeometry: 'false',
          resultRecordCount: '1000' }, fetchFn).catch(() => []);
      const streetCounts = new Map();
      for (const f of envFeats || []) {
        const a = f.attributes || {}, name = clean(a.STREET_NAME), suf = clean(a.SUFFIX);
        if (!name || name.toUpperCase() === String(ps.name.join(' ')).toUpperCase()) continue;
        const k = name.toUpperCase() + ' ' + (suf || '');
        streetCounts.set(k, (streetCounts.get(k) || 0) + 1);
      }
      const nearStreets = [...streetCounts.entries()]
        .sort((x, y) => (y[1] - x[1]) || x[0].localeCompare(y[0])).slice(0, 10).map(x => x[0].trim()); /* Dec25 density2 */
      const sdfJobs = [];
      for (const stName of nearStreets) for (const year of [2026, 2025, 2024]) {
        const body = 'searchProperty=' + encodeURIComponent(JSON.stringify({
          Year: String(year), County: '49', ParcelNumber: '',
          ParcelAddress: stName, ZipCode: q.zip,
          ValidforTrending: 'Selected', PropertyClass: 'Selected' })) + '&draw=1&start=0&length=200';
        sdfJobs.push(fetchJson('https://gatewaysdf.ifionline.org/api/fileApi/SearchList',
          { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body },
          fetchFn, 8000).catch(() => null));
      }
      for (const d of await Promise.all(sdfJobs)) {
        for (const r of (d && d.data) || []) {
          const price = num(String(r.salesPrice || '').replace(/,/g, ''));
          const date = validSaleDate(r.saleDate);
          if (!(price > 5000) || price > 2000000 || !date || seenSdf.has(r.sdF_ID)) continue; /* commercial-corridor multi-parcel sales ($9.95M/$14.3M Minnesota) never house comps */
          if (num(String(r.avImprovement || '').replace(/,/g, '')) === 0 && String(r.propertyClassCode || '') === '500') continue;
          seenSdf.add(r.sdF_ID);
          anchors.push({ address: clean(String(r.parcelAddress || '').replace(/,,/g, ',')) || (q.street + ', IN'),
            amount: price, date, beds: null, baths: null, sqft: null, yearBuilt: null,
            propertyType: clean(r.propertyClassCode), distance: null, sold: true, soldStatus: 'recorded sale',
            source: 'Indiana DLGF Gateway Sales Disclosure (official SDF, neighboring street)',
            sourceRef: 'SDF ' + r.sdF_ID + ' parcel ' + r.parcelNumber, apn: clean(r.parcelNumber) });
        }
      }
    }
  }
  anchors.sort(anchorTie); /* Dec24: SDF page order must never decide the set */
  const base = await basePromise;
  return { adapter: 'in-dlgf-sdf', county: base ? base.county : null,
    source: 'Indiana DLGF Gateway Sales Disclosure + Marion GIS', subjectFacts: base ? base.subjectFacts : null, anchors,
    reason: anchors.length ? null : 'Indiana SDF returned no priced nearby sales for this street/ZIP — Screen' };
}
/* AL: Jefferson CAPture deed detail for nearby GIS parcels. */
async function alEvidence(q, fetchFn) {
  const base = await gisEvidence(q, fetchFn).catch(() => null);
  const anchors = [];
  if (gisMarketFor(q) === 'jefferson') {
    const ps = countyLegal.parseStreet(q.street);
    /* Dec 23: candidate sales were filtered to the LEAD zip; when
       the county parcel ZIP differs (35224 vs lead 35212) every
       same-street sale was excluded. Search the parcel ZIP
       first, lead ZIP as fallback. */
    const effZip = parseInt((base && base.subjectFacts && base.subjectFacts.zip) || q.zip, 10) || 0;
    let feats = await arcgisQuery(GIS_MARKETS.jefferson.url,
      { where: `Street_Name LIKE '${ps.core}%' AND ZIP=${effZip}`, outFields: GIS_MARKETS.jefferson.outFields,
        returnGeometry: 'true', outSR: '4326', resultRecordCount: '60' }, fetchFn);
    if (!feats.length && effZip !== (parseInt(q.zip, 10) || 0)) {
      feats = await arcgisQuery(GIS_MARKETS.jefferson.url,
        { where: `Street_Name LIKE '${ps.core}%' AND ZIP=${parseInt(q.zip,10)||0}`, outFields: GIS_MARKETS.jefferson.outFields,
          returnGeometry: 'true', outSR: '4326', resultRecordCount: '60' }, fetchFn);
    }
    /* Dec 24 density: parcel geometry was discarded, so every AL
       anchor carried distance=null and could never enter T0/T1. */
    let subjFeatAl = feats.find(f => countyLegal.exactMatch(GIS_MARKETS.jefferson.parse(f.attributes || {}), ps, Object.assign({}, q, { zip: '' })));
    if (!subjFeatAl) { /* 60-row street cap can miss the subject parcel itself */
      const sf2 = await arcgisQuery(GIS_MARKETS.jefferson.url,
        { where: `Bldg_Number=${+ps.num} AND Street_Name LIKE '${ps.core}%'`, outFields: GIS_MARKETS.jefferson.outFields,
          returnGeometry: 'true', outSR: '4326', resultRecordCount: '10' }, fetchFn);
      subjFeatAl = sf2.find(f => countyLegal.exactMatch(GIS_MARKETS.jefferson.parse(f.attributes || {}), ps, Object.assign({}, q, { zip: '' })));
    }
    const alCenter = subjFeatAl ? centroidOf(subjFeatAl.geometry) : null;
    /* Dec24 dense: candidates were deed-checked in arbitrary GIS
       order, first 14 only, stopping at 6 anchors — nearest exact
       sales could sit unchecked while far/stale ones filled the set
       (521 80th St S priced off 80TH ST N sales 0.76mi away: the
       opposite directional was never rejected). Now: opposite-
       directional same-street parcels rejected, ~1mi GIS envelope
       parcels merged (real geometry distance, not widened), all
       candidates sorted NEAREST first, deed-check up to 28. */
    const _oppDir = { N: 'S', S: 'N', E: 'W', W: 'E', NE: 'SW', SW: 'NE', NW: 'SE', SE: 'NW' };
    const streetCands = feats.map(f => Object.assign(GIS_MARKETS.jefferson.parse(f.attributes || {}),
        { _dist: alCenter ? milesBetween(alCenter, centroidOf(f.geometry)) : null }))
      .filter(r => r.apn && r.address && ps.name.every(t => r.address.toUpperCase().includes(t)) &&
        (!ps.suffix || r.address.toUpperCase().split(/[^A-Z0-9]+/).includes(ps.suffix)) &&
        !(ps.dir && _oppDir[ps.dir] && r.address.toUpperCase().split(/[^A-Z0-9]+/).includes(_oppDir[ps.dir]) &&
          !r.address.toUpperCase().split(/[^A-Z0-9]+/).includes(ps.dir)) &&
        !countyLegal.exactMatch(r, ps, Object.assign({}, q, { zip: '' })));
    let envCands = [];
    if (alCenter) {
      const envFeats = await arcgisQuery(GIS_MARKETS.jefferson.url,
        { where: '1=1', geometry: [alCenter.lon - 0.017, alCenter.lat - 0.0145, alCenter.lon + 0.017, alCenter.lat + 0.0145].join(','),
          geometryType: 'esriGeometryEnvelope', inSR: '4326', spatialRel: 'esriSpatialRelIntersects',
          outFields: GIS_MARKETS.jefferson.outFields, returnGeometry: 'true', outSR: '4326',
          resultRecordCount: '500' }, fetchFn);
      envCands = envFeats.map(f => Object.assign(GIS_MARKETS.jefferson.parse(f.attributes || {}),
          { _dist: milesBetween(alCenter, centroidOf(f.geometry)) }))
        .filter(r => r.apn && r.address && /^\d+\s/.test(r.address) && r._dist != null &&
          r._dist > 0.01 && r._dist <= 1 &&
          !countyLegal.exactMatch(r, ps, Object.assign({}, q, { zip: '' })));
    }
    const _seenApn = new Set(), cands = [];
    for (const r of streetCands.concat(envCands)
      .sort((x, y) => ((/vacant/i.test(String(x.propertyType || '')) || x.buildings === 0 ? 1 : 0) -
        (/vacant/i.test(String(y.propertyType || '')) || y.buildings === 0 ? 1 : 0)) ||
        ((x._dist == null ? 99 : x._dist) - (y._dist == null ? 99 : y._dist)) ||
        String(x.address).localeCompare(String(y.address)))) {
      if (_seenApn.has(String(r.apn))) continue;
      _seenApn.add(String(r.apn)); cands.push(r);
      if (cands.length >= 36) break; /* Dec25 density2 */
    }
    for (let i = 0; i < cands.length; i += 14) {
      const batch = await Promise.all(cands.slice(i, i + 14).map(async r => {
        const d = await fetchJson('https://jeffersonexpress.capturecama.com/GetDeedDetail',
          { method: 'POST', headers: { 'Content-Type': 'application/json', 'Referring-Page': 'https://eringcapture.jccal.org/propsearch' },
            body: JSON.stringify({ tenantUrl: 'eringcapture.jccal.org', expressUrl: 'https://jeffersonexpress.capturecama.com', reserved: '', parcelno: r.apn }) }, fetchFn, 7000);
        const deeds = Array.isArray(d) ? d : [];
        const best = deeds.filter(x => num(x.SalePrice) > 5000 && validSaleDate(x.SaleDate))
          .sort((a, b) => String(b.SaleDate).localeCompare(String(a.SaleDate)) || ((Number(b.SalePrice) || 0) - (Number(a.SalePrice) || 0)) || String(a.InstrNum || '').localeCompare(String(b.InstrNum || '')))[0];
        return best ? { r, best } : null;
      }));
      for (const x of batch.filter(Boolean)) {
        anchors.push({ address: x.r.address + ', ' + (x.r.city || q.city || 'Birmingham') + ', AL ' + (x.r.zip || q.zip || ''),
          amount: num(x.best.SalePrice), date: validSaleDate(x.best.SaleDate), beds: null, baths: null, sqft: null,
          yearBuilt: null, propertyType: x.r.propertyType, subdivision: x.r.subdivision, neighborhood: x.r.neighborhood,
          buildings: x.r.buildings, lotAcres: x.r.lotAcres, legal: x.r.legal,
          distance: x.r._dist != null ? x.r._dist : null,
          distanceSource: x.r._dist != null ? 'Jefferson County GIS parcel geometry' : null,
          sold: true, soldStatus: 'recorded sale',
          source: 'Jefferson County AL CAPture assessor deed record',
          sourceRef: 'parcel ' + x.r.apn + (x.best.InstrNum ? ' instrument ' + x.best.InstrNum : ''), apn: x.r.apn });
      }
      if (anchors.length >= 20) break; /* Dec25 density2 */
    }
  }
  return { adapter: 'al-jefferson-capture', county: base ? base.county : null,
    source: 'Jefferson County AL GIS + CAPture deed records', subjectFacts: base ? base.subjectFacts : null, anchors,
    reason: anchors.length ? null : 'Jefferson CAPture deed coverage sparse/stale on this street — Screen, never fake Approved' };
}

/* ===== Property-record enrichment joins (Troy Dec 20, 2026) =====
   Deed feeds carry price/date/parcel but often no characteristics.
   Join each sold record to its assessor parcel record — APN first,
   normalized address second, jurisdiction validated — and fill
   beds/baths/sqft/year/type/lot/subdivision with provenance.
   Free official sources only; conflicts preserved, never merged
   on similarity. Feeds the r8 qualification gate unchanged. */
async function flEnrich(records, fetchFn, subjectFacts) {
  /* Dec24 dense: first-40-in-record-order starved recent/near exact
     candidates once the 1mi envelope joined the pool. */
  const ordered = prioritizeEnrichCandidates(records.map((r, i) => [r, i]), records.length, null, subjectFacts)
    .map(([r]) => r);
  const apns = [...new Set(ordered.map(r => String(r.apn || '').replace(/[^0-9]/g, '')).filter(a => a.length >= 6))].slice(0, 80);
  if (!apns.length) return records;
  const where = 'CO_NO=26 AND (' + apns.map(a => `PARCEL_ID LIKE '${a}%'`).join(' OR ') + ')';
  const feats = await arcgisQuery('https://services9.arcgis.com/Gh9awoU677aKree0/arcgis/rest/services/Florida_Statewide_Cadastral/FeatureServer/0/query',
    { where, outFields: 'PARCEL_ID,PHY_ADDR1,PHY_CITY,PHY_ZIPCD,DOR_UC,TOT_LVG_AR,ACT_YR_BLT,NO_RES_UNT,NO_BULDNG,LND_SQFOOT,CONST_CLAS,NBRHD_CD,S_LEGAL,JV',
      returnGeometry: 'false', resultRecordCount: '100' }, fetchFn, 4000, 0); /* enrich-only: no retry (Broadway) */
  const parcels = feats.map(f => { const a = f.attributes || {};
    const buildings = num(a.NO_BULDNG);
    return { address: clean(a.PHY_ADDR1), city: clean(a.PHY_CITY), zip: clean(a.PHY_ZIPCD),
      apn: clean(a.PARCEL_ID), sqft: num(a.TOT_LVG_AR) >= 100 ? num(a.TOT_LVG_AR) : null,
      yearBuilt: num(a.ACT_YR_BLT) >= 1600 ? num(a.ACT_YR_BLT) : null,
      propertyType: buildings === 0 ? 'Vacant land' : clean(a.DOR_UC),
      units: num(a.NO_RES_UNT) > 0 ? num(a.NO_RES_UNT) : null, buildings,
      lotSizeSqft: num(a.LND_SQFOOT) > 0 ? num(a.LND_SQFOOT) : null,
      neighborhood: clean(a.NBRHD_CD) ? 'Duval neighborhood ' + clean(a.NBRHD_CD) : null,
      construction: num(a.CONST_CLAS) != null ? 'FDOR construction class ' + a.CONST_CLAS : null,
      legal: clean(a.S_LEGAL), appraisedValue: num(a.JV) > 1000 ? num(a.JV) : null }; });
  return records.map(r => {
    const m = enrich.matchParcel(r, parcels, { state: 'FL', county: 'Duval' });
    const out = enrich.enrichRecord(r, m.parcel, 'Florida FDOR statewide cadastral (assessor characteristics)', m.method);
    if (m.conflicts.length) out.enrichmentConflicts = (out.enrichmentConflicts || []).concat(m.conflicts.map(c => ({ field: 'match', note: c })));
    return out;
  });
}
async function inEnrich(records, q, fetchFn) {
  if (gisMarketFor(q) !== 'marion') return records;
  const ps = countyLegal.parseStreet(q.street);
  const feats = await arcgisQuery(GIS_MARKETS.marion.url,
    { where: `UPPER(STREET_NAME) LIKE '${ps.core}%' AND ZIPCODE='${escSql(String(q.zip || ''))}'`,
      outFields: GIS_MARKETS.marion.outFields, returnGeometry: 'false', resultRecordCount: '200' }, fetchFn, 6000, 4000); /* Dec24: one retry — 4s no-retry flipped specs/verified run to run */
  const parcels = feats.map(f => { const r = GIS_MARKETS.marion.parse(f.attributes || {});
    return Object.assign({}, r, { state: 'IN', county: 'Marion' }); });
  return records.map(r => {
    const m = enrich.matchParcel(r, parcels, { state: 'IN', county: 'Marion', city: q.city, zip: q.zip });
    const out = enrich.enrichRecord(r, m.parcel, 'Marion County IN GIS assessor parcel (type/neighborhood/lot)', m.method);
    if (m.conflicts.length) out.enrichmentConflicts = (out.enrichmentConflicts || []).concat(m.conflicts.map(c => ({ field: 'match', note: c })));
    return out;
  });
}
async function pittEnrich(records, fetchFn) {
  const nums = [...new Set(records.map(r => String(r.parcelNum || '').trim()).filter(Boolean))].slice(0, 100);
  if (!nums.length) return records;
  const inList = nums.flatMap(n => [`'${escSql(n)}'`, `'${escSql(String(parseInt(n, 10)))}'`, `'${escSql(String(parseInt(n, 10)).padStart(7, '0'))}'`]).join(','); /* PARCEL_NUM zero-padded 7 */
  const feats = await arcgisQuery('https://gis.pittcountync.gov/gis/rest/services/PittOpenData/Tables/MapServer/13/query',
    { where: `PARCEL_NUM IN (${inList})`, outFields: 'PARCEL_NUM,BEDROOM,BATH_DETAIL,YEAR_BUILT',
      returnGeometry: 'false', resultRecordCount: '200' }, fetchFn, 4000, 0); /* enrich-only: no retry (Broadway) */
  const byNum = {};
  for (const f of feats) { const a = f.attributes || {};
    const bm = String(a.BATH_DETAIL || '').match(/(\d+)F(?:\s*(\d+)H)?/i);
    byNum[String(a.PARCEL_NUM)] = { beds: num(a.BEDROOM),
      baths: bm ? +bm[1] + 0.5 * (+(bm[2] || 0)) : null,
      yearBuilt: num(a.YEAR_BUILT) >= 1600 ? num(a.YEAR_BUILT) : null }; }
  return records.map(r => {
    const b = byNum[String(r.parcelNum || '')] || byNum[String(parseInt(r.parcelNum, 10))] || byNum[String(parseInt(r.parcelNum, 10)).padStart(7, '0')];
    if (!b) return enrich.enrichRecord(r, null, 'Pitt County NC assessor building table', null);
    return enrich.enrichRecord(r, Object.assign({ apn: r.apn, address: r.address }, b),
      'Pitt County NC GIS assessor building table (ParcelBuildingPOD)', 'apn');
  });
}
/* Same-record adapters (statewide GIS / NCPTS / Jefferson GIS) already
   carry characteristics on the parcel record itself — stamp match
   provenance + subdivision-from-legal so coverage is honest. */
function stampSameRecord(records, source) {
  return records.map(r => {
    if (r.enrichment) return r;
    const parcel = { apn: r.apn, address: r.address, beds: r.beds, baths: r.baths, sqft: r.sqft,
      yearBuilt: r.yearBuilt, propertyType: r.propertyType, manufactured: r.manufactured,
      units: r.units, buildings: r.buildings, lotAcres: r.lotAcres, subdivision: r.subdivision,
      neighborhood: r.neighborhood, legal: r.legal };
    const bare = Object.assign({}, r, { beds: null, baths: null, sqft: null, yearBuilt: null,
      propertyType: null, manufactured: null, units: null, buildings: null, lotAcres: null,
      subdivision: null, neighborhood: null, legal: null });
    return enrich.enrichRecord(bare, parcel, source || r.source, 'same-parcel-record');
  });
}

/* ===== Phase 10 county CAMA bed/bath adapters (Troy Dec 20, 2026) =====
   Free official county property-record sources only. Parcel-first:
   every fetch is by the sold record's own APN; characteristics fill
   via enrichRecord (provenance + conflicts preserved). Beds/baths
   are never inferred from sqft/rooms/fixtures; lot area is never
   living area; zero-coded baths on a dwelling = missing + conflict. */
function stripTags(h) { return String(h || '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' '); }
/* Dec21 Area1: CAMA fetch caps (Duval/Jefferson 16, Marion 10) were
   spent in distance-only or arbitrary record order, so recent sales
   that could meet exact3 (<=12mo, <=1mi) stayed spec-less/screen-only
   while old sales got beds/baths. Spend the same cap on the sales
   most likely to qualify first. Ordering only — no gate, formula,
   threshold, or fact changes; unenriched sales remain Screen. */
function enrichPriority(a, nowMs, subjectFacts) {
  const now = nowMs || Date.now();
  const t = a && a.date ? Date.parse(a.date) : NaN;
  const ageMo = isFinite(t) ? (now - t) / (30.44 * 864e5) : 999;
  const d = a && a.distance != null && isFinite(Number(a.distance)) ? Number(a.distance) : 99;
  /* Dec24 dense: recent VACANT sales (2224: 1940/1829/1751 W 44th)
     ate the PAO cap first and can never verify as house comps;
     known subject-fit (sqft+-20% / exact bed-bath already on the
     record) is the exact candidate — spend the cap there first.
     Ordering only; unenriched/vacant sales stay honest Screen. */
  const vacant = a && (/vacant|land only/i.test(String(a.propertyType || '')) ||
    (a.buildings === 0 && !(a.beds > 0) && !(a.sqft > 0))) ? 1 : 0;
  const sf = subjectFacts || {};
  const fit = (sf.sqft > 0 && a && a.sqft > 0 && Math.abs(a.sqft - sf.sqft) <= 0.20 * sf.sqft) ||
    (sf.beds > 0 && a && Number(a.beds) === Number(sf.beds) &&
     sf.baths > 0 && Number(a.baths) === Number(sf.baths)) ? 0 : 1;
  return [vacant, ageMo <= 12 ? 0 : ageMo <= 24 ? 1 : 2, fit, d,
    isFinite(t) ? -t : 0]; /* nearest exact candidate before farther-newer */
}
function prioritizeEnrichCandidates(pairs, cap, nowMs, subjectFacts) {
  return pairs.slice().sort((x, y) => {
    const px = enrichPriority(x[0], nowMs, subjectFacts), py = enrichPriority(y[0], nowMs, subjectFacts);
    for (let i = 0; i < px.length; i++) if (px[i] !== py[i]) return px[i] - py[i];
    return anchorTie(x[0], y[0]);
  }).slice(0, cap);
}
/* Duval PAO detail by RE#: beds/baths/heated sqft/year/type/subdiv.
   Daily-updated official record; server-rendered HTML, no auth. */
function parseDuvalPao(html, apn) {
  const t = stripTags(html);
  if (!/Property Detail/i.test(t)) return null;
  const grab = re => { const m = t.match(re); return m ? m[1] : null; };
  const total = t.match(/Total\s+([\d,]+)\s+([\d,]+)\s+([\d,]+)/);
  const beds = num(grab(/Bedrooms\s+([\d.]+)/)), baths = num(grab(/Baths\s+([\d.]+)/));
  return { apn, address: grab(/Property Detail RE # [\d-]+\s+.*?(\d+\s+[A-Z0-9 ]+?)\s+Property Use/i),
    beds: beds > 0 ? beds : null, baths: baths > 0 ? baths : null,
    sqft: total ? num(total[2].replace(/,/g, '')) : null, /* heated area column */
    yearBuilt: num(grab(/Year Built\s+(\d{4})/)),
    propertyType: clean(grab(/Property Use\s+\d+\s+(.+?)\s+# of Buildings/i)),
    buildings: num(grab(/# of Buildings\s+(\d+)/)),
    subdivision: clean(grab(/Subdivision\s+\d+\s+(.+?)\s+Total Area/i)) };
}
async function duvalPaoEnrich(records, fetchFn, subjectFacts) {
  const out = records.slice();
  const idx = prioritizeEnrichCandidates(out.map((r, i) => [r, i])
    .filter(([r]) => String(r.apn || '').replace(/[^0-9]/g, '').length >= 6), 20, null, subjectFacts); /* Dec25 density2 PAO cap (32 partial) */
  /* Dec 23 (2175 Broadway Ave blank race): PAO detail normally
     answers in ~2s, but stragglers hang to the old 8s abort and
     Promise.all held the WHOLE evidence leg hostage — anchors +
     subject facts already in hand were discarded by the handler's
     17s race and the house blanked (evidence 18-22s, core legs
     done in ~2.4s). Cap each PAO fetch at 3.5s: a hung record
     stays spec-less Screen, the other 14 enriched anchors stand.
     A single-record call (the subject) retries once on a failed
     fetch — beds/baths have no other free Duval source. */
  let partial = false;
  const attempt = async (r, j) => {
    const re = String(r.apn).replace(/[^0-9]/g, '');
    const html = await fetchText('https://paopropertysearch.coj.net/Basic/Detail.aspx?RE=' + re, null, fetchFn, 3500);
    const parcel = html ? parseDuvalPao(html, r.apn) : null;
    if (parcel) out[j] = enrich.enrichRecord(r, parcel, 'Duval County PAO property record (CAMA, daily)', 'apn');
    return !!parcel;
  };
  for (let i = 0; i < idx.length; i += 16) {
    await Promise.all(idx.slice(i, i + 16).map(async ([r, j]) => {
      let okP = await attempt(r, j);
      /* Dec24 dense: one PAO flake dropped the only exact anchor
         run-to-run (2224 Bullock). One bounded retry for failed
         records; deadline salvage still bounds the whole leg. */
      if (!okP) okP = await attempt(r, j);
      if (!okP) partial = true;
    }));
  }
  out._paoPartial = partial;
  return out;
}
/* Jefferson CAPture building detail by spaced parcel number:
   NumBedrooms/NumBaths/LivingArea/YrBuilt/BldgTypeDesc. Record-year
   CAMA (2026 current); GIS layer itself has no bed/bath. */
async function jeffersonCaptureEnrich(records, fetchFn, subjectFacts) {
  const out = records.slice();
  const idx = prioritizeEnrichCandidates(out.map((r, i) => [r, i]).filter(([r]) => r.apn), 32, null, subjectFacts); /* Dec25 density2 */
  await Promise.all(idx.map(async ([r, j]) => {
    const d = await fetchJson('https://jeffersonexpress.capturecama.com/GetBldgDetail',
      { method: 'POST', headers: { 'Content-Type': 'application/json', 'Referring-Page': 'https://eringcapture.jccal.org/propsearch' },
        body: JSON.stringify({ tenantUrl: 'https://eringcapture.jccal.org', expressUrl: 'https://jeffersonexpress.capturecama.com', reserved: '', parcelno: r.apn, recordyear: 2026 }) }, fetchFn, 8000);
    const b = Array.isArray(d) ? d[0] : null;
    if (!b) return;
    const parcel = { apn: r.apn, address: r.address,
      beds: num(b.NumBedrooms) > 0 ? num(b.NumBedrooms) : null,
      baths: num(b.NumBaths) > 0 ? num(b.NumBaths) : null,
      sqft: num(b.LivingArea) >= 100 ? num(b.LivingArea) : null, /* living, not HC/adj/total */
      yearBuilt: num(b.YrBuilt) >= 1600 ? num(b.YrBuilt) : null,
      propertyType: clean(b.BldgTypeDesc), buildings: 1,
      units: num(b.NumApts) > 0 ? num(b.NumApts) : null };
    out[j] = enrich.enrichRecord(r, parcel, 'Jefferson County AL CAPture CAMA building record', 'apn');
  }));
  return out;
}
/* Marion PRC PDF by 7-digit parcel (Service.svc): beds, full/half
   baths, Fin.Liv.Area, year. GIS layer has NO characteristics;
   ESTSQFT is lot. Baths coded 0/0 on a dwelling = missing. */
function parseMarionPrc(buf, apn, parcel7) {
  if (!buf || buf.slice(0, 4).toString() !== '%PDF') return null;
  let zlib; try { zlib = require('zlib'); } catch (e) { return null; }
  const parts = [];
  const re = /stream\r?\n([\s\S]*?)endstream/g; let m;
  while ((m = re.exec(buf.toString('latin1')))) {
    try {
      const s = zlib.inflateSync(Buffer.from(m[1], 'latin1')).toString('latin1');
      for (const t of s.match(/\((?:[^()\\]|\\.)*\)/g) || []) parts.push(t.slice(1, -1));
    } catch (e) {}
  }
  const t = parts.join(' | ');
  if (!/PROPERTY RECORD CARD/i.test(t)) return null;
  if (parcel7 && !t.includes(String(parcel7))) return null; /* wrong-parcel PRC never merges */
  const acc = t.match(/Accommodations \| Total # Rooms \| Bedrooms \| Formal Dining Room \| Family Room \| Rec Room \| Type \| Area \| Fireplace \| Stacks \| Openings \| Metal \| (\d+) \| (\d+) \|/);
  const plumb = t.match(/Plumbing\s*\| Full Baths \| Half Baths \| Water Heater \| Kitchen Sink \| # \| (\d+) \| (\d+) \|/);
  const fin = t.match(/Fin\.Liv\.Area \| Value \| ([\d,]+) \|/);
  const yr = t.match(/Dwelling\s+\d+\s+\|\s*[A-Z][+-]?\s*\| (\d{4}) \| \d{4} \|/);
  const full = plumb ? +plumb[1] : null, half = plumb ? +plumb[2] : null;
  const baths = (full != null && (full > 0 || half > 0)) ? full + 0.5 * half : null;
  const out = { apn, beds: acc ? +acc[2] : null, baths,
    sqft: fin ? num(fin[1].replace(/,/g, '')) : null,
    yearBuilt: yr ? +yr[1] : null };
  if (plumb && baths == null && acc) out._bathConflict = 'Marion PRC baths coded 0 full / 0 half on a dwelling — treated missing, never inferred';
  return out;
}
async function marionPrcEnrich(records, q, fetchFn, subjectFacts) {
  /* Resolve 7-digit parcel for each record from Marion GIS (batch,
     street+ZIP), matched APN-first/address-second via enrich.
     Dec24 dense: neighboring-street anchors never matched a parcel
     when only the subject street was queried — query every record
     street core (bounded 12) in the same ZIP. */
  const ps = countyLegal.parseStreet(q.street);
  const cores = [...new Set([ps.core].concat((records || []).map(r =>
    countyLegal.parseStreet(String(r.address || '').split(',')[0]).core)).filter(Boolean))].slice(0, 12);
  const feats = await arcgisQuery(GIS_MARKETS.marion.url,
    { where: `(${cores.map(c => `UPPER(STREET_NAME) LIKE '${escSql(c)}%'`).join(' OR ')}) AND ZIPCODE='${escSql(String(q.zip || ''))}'`,
      outFields: GIS_MARKETS.marion.outFields, returnGeometry: 'false', resultRecordCount: '1000' }, fetchFn, 6000, 4000); /* Dec24: one retry — 4s no-retry flipped specs/verified run to run */
  const parcels = feats.map(f => Object.assign({}, GIS_MARKETS.marion.parse(f.attributes || {}), { state: 'IN', county: 'Marion' }));
  const out = records.slice();
  const jobs = [];
  out.forEach((r, j) => {
    const m = enrich.matchParcel(r, parcels, { state: 'IN', county: 'Marion', city: q.city, zip: q.zip });
    if (m.parcel && m.parcel.parcel7 && !/vacant/i.test(String(m.parcel.propertyType || r.propertyType || ''))) jobs.push([r, j, m]);
  });
  const prioritizedJobs = prioritizeEnrichCandidates(jobs, 16, null, subjectFacts); /* Dec25 density2 */
  for (let i = 0; i < prioritizedJobs.length; i += 12) {
    await Promise.all(prioritizedJobs.slice(i, i + 12).map(async ([r, j, m]) => {
      const buf = await fetchBuffer('https://maps.indy.gov/AssessorPropertyCards.Reports.Service/Service.svc/PropertyCard/' + m.parcel.parcel7, fetchFn, 9000);
      const prc = buf ? parseMarionPrc(buf, r.apn, m.parcel.parcel7) : null;
      const parcel = Object.assign({}, m.parcel, prc || {});
      let rec = enrich.enrichRecord(r, parcel, 'Marion County IN assessor PRC (CAMA) + GIS parcel', m.method);
      if (prc && prc._bathConflict) rec.enrichmentConflicts = (rec.enrichmentConflicts || []).concat([{ field: 'baths', note: prc._bathConflict }]);
      out[j] = rec;
    }));
  }
  return out;
}
/* Franklin County OH (Columbus): live REST with BEDRMS/BATHS/HBATHS
   + sale price/date — county CAMA sales adapter. */
async function franklinOhEvidence(q, fetchFn) {
  const source = 'Franklin County OH Auditor GIS parcel CAMA (BEDRMS/BATHS/HBATHS + recorded sale)';
  const url = 'https://gis.franklincountyohio.gov/hosting/rest/services/ParcelFeatures/PRO_Parcel_Anno/MapServer/0/query';
  const fields = 'PARCELID,SITEADDRESS,SALEDATE,SALEPRICE,BEDRMS,BATHS,HBATHS,RESFLRAREA,RESFLRAREA_AG,RESFLRAREA_BG,RESYRBLT,CLASSDSCRP,RESSTRTYP';
  const ps = countyLegal.parseStreet(q.street);
  const parse = a => ({ address: clean(a.SITEADDRESS), apn: clean(a.PARCELID),
    beds: num(a.BEDRMS) > 0 ? num(a.BEDRMS) : null,
    baths: (num(a.BATHS) > 0 || num(a.HBATHS) > 0) ? (num(a.BATHS) || 0) + 0.5 * (num(a.HBATHS) || 0) : null,
    sqft: num(a.RESFLRAREA) >= 100 ? num(a.RESFLRAREA) : ((num(a.RESFLRAREA_AG) || 0) + (num(a.RESFLRAREA_BG) || 0) >= 100 ? (num(a.RESFLRAREA_AG) || 0) + (num(a.RESFLRAREA_BG) || 0) : null),
    yearBuilt: num(a.RESYRBLT) >= 1600 ? num(a.RESYRBLT) : null,
    propertyType: clean(a.CLASSDSCRP) || clean(a.RESSTRTYP),
    price: num(a.SALEPRICE), date: parseSaleDate(a.SALEDATE) });
  const subjFeats = await arcgisQuery(url, { where: `UPPER(SITEADDRESS) LIKE '${ps.num} %${ps.core}%'`,
    outFields: fields, returnGeometry: 'true', outSR: '4326', resultRecordCount: '25' }, fetchFn);
  const subjFeat = subjFeats.find(f => countyLegal.exactMatch(parse(f.attributes || {}), ps, Object.assign({}, q, { zip: '', city: '' }))) || null;
  let subjectFacts = null;
  if (subjFeat) { const r = parse(subjFeat.attributes || {});
    subjectFacts = { beds: r.beds, baths: r.baths, sqft: r.sqft, yearBuilt: r.yearBuilt,
      propertyType: r.propertyType, manufactured: null, units: null, apn: r.apn,
      _factSource: source + ' parcel ' + (r.apn || ''), retrievedAt: new Date().toISOString().slice(0, 10) }; }
  const anchors = [];
  /* Dec24 Greenville identity: 2207 E 3rd St has NO Pitt/NCPTS
     parcel (158 E Third parcels, no 22xx) — subject facts stay
     null honest, but Census-geocoded center still yields real
     distance anchors instead of same-street-only Screen. */
  let center = subjFeat ? centroidOf(subjFeat.geometry) : null;
  if (!center && q.street) center = await censusGeocode(
    q.street + (q.city ? ', ' + q.city : '') + ', NC' + (q.zip ? ' ' + q.zip : ''), fetchFn).catch(() => null);
  if (center) {
    const near = await arcgisQuery(url, { where: 'SALEPRICE>5000',
      geometry: [center.lon - 0.025, center.lat - 0.02, center.lon + 0.025, center.lat + 0.02].join(','),
      geometryType: 'esriGeometryEnvelope', inSR: '4326', spatialRel: 'esriSpatialRelIntersects',
      outFields: fields, returnGeometry: 'true', outSR: '4326', resultRecordCount: '1000' }, fetchFn);
    for (const f of near) { const r = parse(f.attributes || {});
      const dist = milesBetween(center, centroidOf(f.geometry));
      if (!r.address || dist == null || dist <= 0.01 || dist > 2 || !(r.price > 5000) || !r.date) continue;
      anchors.push({ address: r.address + ', ' + (q.city || 'Columbus') + ', OH ' + (q.zip || ''),
        amount: r.price, date: r.date, beds: r.beds, baths: r.baths, sqft: r.sqft,
        yearBuilt: r.yearBuilt, propertyType: r.propertyType, distance: dist,
        sold: true, soldStatus: 'recorded sale', source,
        sourceRef: 'parcel ' + (r.apn || ''), apn: r.apn }); }
  }
  return { adapter: 'oh-franklin-cama', county: 'Franklin County, OH', source, subjectFacts, anchors,
    reason: anchors.length ? null : 'Franklin County CAMA returned no priced nearby sales — Screen' };
}

/* Dec 24 density: NC/IN (and merged Pitt) anchors carried
   distance=null, and tierAnchors requires proven distance for
   T0/T1 — exact bed/bath/sqft sales could NEVER reach Approved
   no matter how close. Fill distance from the free Census
   geocoder ONLY for anchors otherwise T1-eligible (exact
   bed/bath, sqft ±20%, sold ≤12mo, not widened-flagged).
   Matched address must carry the same house number; failure =
   distance stays null, Screen honest. Gate unchanged. */
async function censusGeocode(address, fetchFn) {
  const url = 'https://geocoding.geo.census.gov/geocoder/locations/onelineaddress?' +
    new URLSearchParams({ address, benchmark: 'Public_AR_Current', format: 'json' }).toString();
  const d = await fetchJson(url, null, fetchFn, 3500);
  const m = d && d.result && (d.result.addressMatches || [])[0];
  if (!m || !m.coordinates) return null;
  const wantNum = (String(address).match(/^\s*(\d+)/) || [])[1];
  const gotNum = (String(m.matchedAddress || '').match(/^\s*(\d+)/) || [])[1];
  if (!wantNum || wantNum !== gotNum) return null;
  const lat = num(m.coordinates.y), lon = num(m.coordinates.x);
  return (lat != null && lon != null) ? { lat, lon } : null;
}
async function fillExactDistances(anchors, subjectFacts, q, fetchFn) {
  const sf0 = subjectFacts || {};
  /* Dec24 Plainfield: Marion PRC baths coded 0/0 = missing.
     Mirror engine assumed-1-bath (shown assumed, gate still
     decides) so exact 3/1 anchors can get proven distance. */
  const sf = (sf0.beds > 0 && (sf0.baths == null || sf0.baths <= 0))
    ? Object.assign({}, sf0, { baths: 1, bathsAssumed: true }) : sf0;
  if (sf.beds == null || sf.baths == null || !(sf.sqft > 0) || !q.street) return anchors;
  const now = Date.now();
  const eligible = (anchors || []).filter(a => a && a.distance == null && !a.widenedArea &&
    Number(a.beds) === Number(sf.beds) && Number(a.baths) === Number(sf.baths) &&
    a.sqft > 0 && Math.abs(a.sqft - sf.sqft) <= 0.20 * sf.sqft &&
    a.date && (now - Date.parse(a.date)) <= 365 * 864e5 && (now - Date.parse(a.date)) >= -31 * 864e5)
    .sort((x, y) => String(y.date).localeCompare(String(x.date)) || anchorTie(x, y)).slice(0, 24);
  if (!eligible.length) return anchors;
  const subjAddr = q.street + (q.city ? ', ' + q.city : '') + (q.state ? ', ' + q.state : '') + (q.zip ? ' ' + q.zip : '');
  const [center, points] = await Promise.all([
    censusGeocode(subjAddr, fetchFn).catch(() => null),
    Promise.all(eligible.map(a => censusGeocode(a.address, fetchFn).catch(() => null)))]);
  if (!center) return anchors;
  const byAddr = new Map();
  eligible.forEach((a, i) => { const d = points[i] ? milesBetween(center, points[i]) : null;
    if (d != null && d > 0.01) byAddr.set(a, d); });
  if (!byAddr.size) return anchors;
  return anchors.map(a => byAddr.has(a)
    ? Object.assign({}, a, { distance: byAddr.get(a), distanceSource: 'US Census geocoder (free)' }) : a);
}
async function enrichEvidence(r, q, fetchFn, deadlineAt) {
  if (!enrich || !r) return r;
  /* Dec 23 (2175 Broadway Ave blank race): anchor enrichment and
     subject enrichment ran SEQUENTIALLY, each with 8s straggler
     aborts — 2.4s of core evidence became 18-22s and the handler
     race discarded everything. Branches now run in parallel and
     each is deadline-bounded: on timeout the UNENRICHED anchors /
     subject facts already in hand are salvaged (verified sales
     stay verified, specs stay honestly missing) instead of the
     house blanking. Partial enrichment is flagged so the cache
     never freezes a spec-less set for 7 days. */
  let partial = false;
  const bounded = (promise, fallback) => {
    const safe = Promise.resolve(promise).catch(() => fallback);
    if (!deadlineAt) return safe;
    const remain = deadlineAt - Date.now();
    if (remain <= 0) { partial = true; return Promise.resolve(fallback); }
    let timer = null;
    const timeout = new Promise(res => { timer = setTimeout(() => { partial = true; res(fallback); }, remain); });
    return Promise.race([safe, timeout]).finally(() => clearTimeout(timer));
  };
  const anchorBranch = (async () => {
    let anchors = r.anchors || [];
    if (r.adapter === 'fl-fdor-duval') anchors = await duvalPaoEnrich(await flEnrich(anchors, fetchFn, r.subjectFacts), fetchFn, r.subjectFacts);
    else if (r.adapter === 'fl-broward-bcpa') {
      /* BCPA anchors get recinfo beds/baths by folio; any FDOR
         ZIP-widened rows merged in keep same-record provenance
         (flEnrich is Duval CO_NO=26 — never run it on Broward). */
      anchors = await bcpaRecinfoEnrich(anchors, fetchFn, r.subjectFacts);
      anchors = anchors.map(a => (a.enrichment || /Broward County Property Appraiser/.test(String(a.source || '')))
        ? a : stampSameRecord([a], a.source)[0]);
    }
    else if (r.adapter === 'in-dlgf-sdf') anchors = await marionPrcEnrich(anchors, q, fetchFn, r.subjectFacts);
    else if (r.adapter === 'al-jefferson-capture') anchors = await jeffersonCaptureEnrich(stampSameRecord(anchors, r.source), fetchFn, r.subjectFacts);
    else if (r.adapter === 'pitt-gis' || r.adapter === 'pitt-gis+ncpts-merge') anchors = await pittEnrich(anchors, fetchFn);
    else if (anchors.length) anchors = stampSameRecord(anchors, r.source);
    if (anchors && anchors._paoPartial) partial = true;
    return anchors;
  })();
  const subjectBranch = (async () => {
    let subjectFacts = r.subjectFacts || null;
    if (subjectFacts && r.adapter === 'fl-fdor-duval') {
      const subj = Object.assign({ address: q.street + (q.city ? ', ' + q.city : '') + ', FL ' + (q.zip || '') }, subjectFacts);
      const arr = await duvalPaoEnrich(await flEnrich([subj], fetchFn), fetchFn);
      if (arr && arr._paoPartial) partial = true;
      subjectFacts = arr[0];
    } else if (subjectFacts && r.adapter === 'fl-broward-bcpa') {
      const subj = Object.assign({ address: q.street + (q.city ? ', ' + q.city : '') + ', FL ' + (q.zip || ''),
        source: r.source }, subjectFacts);
      const arr = await bcpaRecinfoEnrich([subj], fetchFn);
      if (arr && arr._paoPartial) partial = true;
      subjectFacts = arr[0];
    } else if (subjectFacts && r.adapter === 'in-dlgf-sdf') {
      const subj = Object.assign({ address: q.street + (q.city ? ', ' + q.city : '') + ', IN ' + (q.zip || '') }, subjectFacts);
      subjectFacts = (await marionPrcEnrich([subj], q, fetchFn))[0];
      /* Dec24 Plainfield flip: PRC leg flaked beds/sqft null one
         run, 3/816 next — one subject retry, specs never invented. */
      if (!(subjectFacts && subjectFacts.beds > 0 && subjectFacts.sqft > 0))
        subjectFacts = (await marionPrcEnrich([subj], q, fetchFn))[0];
    } else if (subjectFacts && r.adapter === 'al-jefferson-capture') {
      const subj = Object.assign({ address: q.street + (q.city ? ', ' + q.city : '') + ', AL ' + (q.zip || '') }, subjectFacts);
      subjectFacts = (await jeffersonCaptureEnrich([subj], fetchFn))[0];
    } else if (subjectFacts && (r.adapter === 'pitt-gis' || r.adapter === 'pitt-gis+ncpts-merge')) {
      /* Phase10 defect: Pitt subject never got the building-table join */
      const subj = Object.assign({ address: q.street }, subjectFacts,
        { parcelNum: subjectFacts.parcelNum || String(subjectFacts.apn || '').replace(/[^0-9]/g, '') });
      subjectFacts = (await pittEnrich([subj], fetchFn))[0];
    } else if (subjectFacts) {
      subjectFacts = stampSameRecord([Object.assign({ address: q.street }, subjectFacts)], r.source)[0];
    }
    return subjectFacts;
  })();
  /* Dec25: subject facts first (own 9s slice) — anchor fan-out was
     starving subject PAO/PRC into partial/null beds. */
  const subjectFacts = await bounded(subjectBranch, r.subjectFacts || null);
  const anchors0 = await bounded(anchorBranch, r.anchors || []);
  const anchors = await bounded(fillExactDistances(anchors0, subjectFacts, q, fetchFn), anchors0);
  return Object.assign({}, r, { anchors, subjectFacts, enrichmentPartial: partial || undefined });
}


async function evidenceFor(query, fetchFn, event, opts) {
  /* r5: 7-day Blobs cache — county evidence is slow/flaky live;
     proven anchors/facts must not vanish on a transient timeout. */
  const _cacheKey = evidenceCacheKey(query);
  let _store = null;
  try { if (event && !fetchFn) { const _b = require('@netlify/blobs'); if (_b.connectLambda) _b.connectLambda(event); _store = _b.getStore('cc-county-evidence-cache'); } } catch (e) {} /* r7: event.siteID/token never exist — cache silently never worked live */
  if (_store) { try { const c = await _store.get(_cacheKey, { type: 'json' });
    /* >=3 verified: 7-day hold (existing). Thin (1-2 verified or
       facts-only): same-ET-day hold — thin sets used to re-fetch
       flaky GIS every load and flip the comp set intraday. A
       zero-anchor/no-facts result is never served from cache: a
       transient timeout must not freeze a house empty. */
    /* Dec 23 Broadway: a partial-enrichment set (slow PAO leg)
       holds same-day only — never freeze spec-less anchors 7 days. */
    if (c && c.verifiedAnchorCount >= 3 && !c.enrichmentPartial && Date.now() - (c._cachedAt || 0) < 7 * 864e5) return c;
    if (c && c.verifiedAnchorCount >= 1 && c._cachedAt &&
        etDayOf(c._cachedAt) === etDayOf(Date.now())) return c;
  } catch (e) {} }
  const _result = await evidenceForUncached(query, fetchFn, opts);
  if (_store && _result && _result.verifiedAnchorCount >= 1) { /* Dec23 Deveron: facts-only/0-anchor never cached — transient thin leg must retry, not freeze appraised fallback all day */
    try { await _store.setJSON(_cacheKey, Object.assign({}, _result, { _cachedAt: Date.now() })); } catch (e) {} }
  return _result;
}
async function evidenceForUncached(query, fetchFn, opts) {
  /* Deadline bounds ENRICHMENT only: core sale/fact legs always
     finish, then enrichment salvages whatever it has by the
     deadline instead of discarding the whole read (Broadway). */
  const deadlineAt = Date.now() + ((opts && opts.deadlineMs) || 20000);
  const q = Object.assign({}, query || {});
  if (!q.street && q.address) Object.assign(q, parseAddress(q.address));
  const st = String(q.state || '').toUpperCase();
  const adapter = ADAPTERS[st] || { kind: 'screen', reason: 'state not recognized — Screen' };
  let r;
  if (st === 'NC' && (String(q.county||'').toLowerCase().includes('pitt') || NC_CITY_COUNTY[String(q.city||'').toLowerCase().trim()] === 'Pitt')) {
    r = await pittEvidence(q, fetchFn);
    /* Dec 23 (2207 E 3rd St, Greenville): Pitt GIS socket-closed,
       returned 0 facts/0 anchors in ~1s and the house screened
       empty with no fallback. NCPTS assessor covers Pitt too —
       fall back to it whenever Pitt GIS yields nothing. */
    if (!r.subjectFacts || (r.anchors || []).length < 3) {
      const fb = await ncEvidence(Object.assign({}, q, { county: 'Pitt' }), fetchFn).catch(() => null);
      if (fb) r = mergePittNcpts(r, fb);
    }
  }
  else if (st === 'NC') r = await ncEvidence(q, fetchFn);
  else if (st === 'FL') r = await flEvidence(q, fetchFn);
  else if (st === 'IN') r = await inEvidence(q, fetchFn);
  else if (st === 'AL') r = await alEvidence(q, fetchFn);
  else if (st === 'OH' && /columbus|franklin/i.test(String(q.city || '') + ' ' + String(q.county || ''))) r = await franklinOhEvidence(q, fetchFn);
  else if (st === 'TN' && /nashville|davidson/i.test(String(q.city||'')+' '+String(q.county||''))) r = await stateGisEvidence(st, q, fetchFn, COUNTY_GIS['tn-davidson']);
  else if (st === 'OH' && (/cleveland|cuyahoga|garfield heights|lakewood|euclid|parma/i.test(String(q.city||'')+' '+String(q.county||'')) || /^441/.test(String(q.zip||'')))) r = await stateGisEvidence(st, q, fetchFn, COUNTY_GIS['oh-cuyahoga']); /* Dec21: ZIP alone hijacked non-OH addresses (precedence) */
  else if (st === 'OH' && (/cincinnati|hamilton/i.test(String(q.city||'')+' '+String(q.county||'')) || /^452/.test(String(q.zip||'')))) r = await stateGisEvidence(st, q, fetchFn, COUNTY_GIS['oh-hamilton']);
  else if (st === 'CA' && /los angeles|pasadena|long beach|glendale|burbank|inglewood|torrance|pomona|palmdale|lancaster/i.test(String(q.city||'')+' '+String(q.county||''))) r = await stateGisEvidence(st, q, fetchFn, COUNTY_GIS['ca-losangeles']);
  else if (st === 'GA' && /decatur|dekalb|stone mountain|lithonia|doraville|chamblee/i.test(String(q.city||'')+' '+String(q.county||''))) r = await stateGisEvidence(st, q, fetchFn, COUNTY_GIS['ga-dekalb']);
  else if (st === 'GA' && /atlanta|fulton|sandy springs|roswell|alpharetta|college park|east point/i.test(String(q.city||'')+' '+String(q.county||''))) r = await stateGisEvidence(st, q, fetchFn, COUNTY_GIS['ga-fulton']);
  else if (STATE_GIS[st]) r = await stateGisEvidence(st, q, fetchFn);
  else r = { adapter: 'screen', county: null, source: null, subjectFacts: null, anchors: [], reason: STATE_SCREEN[st] || adapter.reason };
  r = await enrichEvidence(r, q, fetchFn, deadlineAt);
  const anchors = finalizeAnchors(r.anchors, q.street, Date.now(), r.subjectFacts);
  const verified = anchors.filter(a => a.verified);
  return { found: !!(r.subjectFacts || anchors.length), adapter: r.adapter, county: r.county || null,
    source: r.source || null, subjectFacts: r.subjectFacts || null, anchors,
    verifiedAnchorCount: verified.length,
    enrichment: enrich ? Object.assign(enrich.coverageStats(anchors, null),
      { sourceNote: enrich.SOURCE_REGISTRY_NOTE }) : null,
    approvedPath: verified.length >= 3,
    enrichmentPartial: !!r.enrichmentPartial,
    status: (verified.length >= 3
      ? verified.length + ' county verified recorded-sale anchors — Approved path evidence present (SOLID/readiness gates still decide)' + (!r.subjectFacts && r.reason ? '; ' + r.reason : '')
      : 'Screen — ' + verified.length + '/3 county verified recorded-sale anchors' + (r.reason ? '; ' + r.reason : '')) +
      (r.enrichmentPartial ? '; enrichment partial (slow county record leg) — specs may fill on a later run' : ''),
    retrievedAt: new Date().toISOString() };
}

exports.handler = async (event) => {
  const headers = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' };
  const json = (c, o) => ({ statusCode: c, headers, body: JSON.stringify(o) });
  if (!ccAuth.isAdmin(event)) return json(401, { error: 'Not signed in.' });
  const q = event.queryStringParameters || {};
  if (!q.street && !q.address) return json(400, { error: 'street or address required' });
  try { return json(200, await evidenceFor(q, null, event, { deadlineMs: 20000 })); } /* event: Blobs cache must engage on this route too */
  catch (e) { return json(200, { found: false, adapter: 'screen', anchors: [], verifiedAnchorCount: 0,
    status: 'Screen — county evidence lookup failed (' + e.message + '), nothing invented' }); }
};
module.exports = { mergePittNcpts, unitsFromUseCode, evidenceFor, evidenceCacheKey, anchorTie, verifyAnchor, finalizeAnchors, parseAddress, ADAPTERS, STATES, STATE_GIS, STATE_SCREEN, NON_DISCLOSURE, parseSaleDate, enrichEvidence, flEnrich, inEnrich, pittEnrich, stampSameRecord, parseDuvalPao, duvalPaoEnrich, jeffersonCaptureEnrich, parseMarionPrc, marionPrcEnrich, franklinOhEvidence, COUNTY_GIS, stateGisEvidence, prioritizeEnrichCandidates, fillExactDistances, censusGeocode, ncOneMapDistances, milesBetween, centroidOf, isBroward, BROWARD_CITIES, browardEvidence, parseBcpaRecinfo, bcpaRecinfoEnrich, bcpaInfoRecord, handler: exports.handler };
