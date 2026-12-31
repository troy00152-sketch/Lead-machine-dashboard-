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
  /* p0-20: Strip trailing state/ZIP from city when user omitted comma before state ("Birmingham AL" -> "Birmingham", "Greenville NC" -> "Greenville") */
  if (city && m) {
    const _reSt = new RegExp('\\s+' + m[1] + '(?:\\s+\\d{5}(?:-\\d{4})?)?$', 'i');
    city = city.replace(_reSt, '').trim();
    if (city.toUpperCase() === m[1].toUpperCase()) city = '';
  }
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
const EVIDENCE_CACHE_VERSION = 'ev10-p0-23'; /* p0-23: orphan stale/partial caches before deterministic Marion/Jefferson/NC ambiguity fixes */
function evidenceCacheKey(query) {
  const q = Object.assign({}, query || {});
  if (!q.street && q.address) Object.assign(q, parseAddress(q.address));
  const norm = (x) => String(x || '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter(Boolean)
    .map((t) => _SUF[t] || t.replace(/^(\d+)(?:st|nd|rd|th)$/, '$1')).join('-');
  const street = norm(String(q.street || '').replace(/#.*$/, ' ').replace(/\b(?:apt|unit|ste|suite)\b.*$/i, ' '));
  const city = norm(q.city), state = String(q.state || '').toLowerCase().trim();
  const zip = String(q.zip || '').replace(/\D/g, '').slice(0, 5);
  const county = norm(String(q.county || '').replace(/\bcounty\b/i, ''));
  return EVIDENCE_CACHE_VERSION + ':' + [street, city, state, zip || 'nozip', county || 'nocounty'].join('-'); /* p0-15: versioned cache key so stale 7-day Blobs pools never override fresh code */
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
function parcelLatLng(geom) {
  const c = centroidOf(geom);
  if (!c || !isFinite(c.lat) || !isFinite(c.lon)) return {};
  if (Math.abs(c.lat) > 90 || Math.abs(c.lon) > 180 || (c.lat === 0 && c.lon === 0)) return {};
  return { latitude: c.lat, longitude: c.lon };
}
function parcelLatLngOf(c) {
  if (!c || !isFinite(c.lat) || !isFinite(c.lon)) return {};
  if (Math.abs(c.lat) > 90 || Math.abs(c.lon) > 180 || (c.lat === 0 && c.lon === 0)) return {};
  return { latitude: c.lat, longitude: c.lon };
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
  const njPool = fresh.length > 0 && fresh.every(a => /NJOGIS/i.test(String(a.source || '')));
  fresh.sort((x, y) => (y.verified - x.verified) || (exactScore(y) - exactScore(x)) || (typeScore(y) - typeScore(x)) || (specScore(y) - specScore(x)) || (njPool ? String(y.date || '').localeCompare(String(x.date || '')) : 0) || ((x.distance == null ? 99 : x.distance) - (y.distance == null ? 99 : y.distance)) || String(y.date || '').localeCompare(String(x.date || '')) || anchorTie(x, y));
  return fresh.slice(0, 60); /* Dec25 density2: 40-cap crowded exact pool */
}

/* Dec 28 2026: statewide GIS nearby envelopes stopped at the first 1000 rows.
   A dense neighbor town can fill that page (Cherry Hill subject, first page
   all Evesham, exceededTransferLimit true) so the subject's own nearby sales
   never enter the pool. Page with resultOffset until the layer stops or a
   safe bound. Does not change validation thresholds. */
async function arcgisQueryPages(url, params, fetchFn, timeoutMs) {
  const page = 1000;
  const maxRows = 8000;
  const fetchPage = async (offset, order, extra) => {
    const base = Object.assign({}, params, extra || {}, {
      resultRecordCount: String(page),
      resultOffset: String(offset),
    });
    if (extra && extra.resultRecordCount) base.resultRecordCount = String(extra.resultRecordCount);
    if (order) base.orderByFields = order;
    else delete base.orderByFields;
    const qs = new URLSearchParams(Object.assign({ f: 'json' }, base)).toString();
    return fetchJson(url + '?' + qs, null, fetchFn, timeoutMs || 14000);
  };
  const sequential = async () => {
    const all = [];
    let order = 'OBJECTID ASC';
    for (let offset = 0; offset < maxRows; offset += page) {
      let d = await fetchPage(offset, order);
      if ((!d || d.error) && order) {
        order = '';
        d = await fetchPage(offset, order);
      }
      if (!d || d.error) break;
      const feats = d.features || [];
      all.push(...feats);
      if (!feats.length) break;
      if (feats.length < page) break;
    }
    return all;
  };
  /* MassGIS: high resultOffset pages are slow. returnIdsOnly returns the
     envelope ids in one call when the service answers; geometry is then
     loaded by OBJECTID. If ids-only fails, walk OBJECTID > last instead of
     a high offset. Same rows, capped at maxRows, ordered by OBJECTID. */
  if (params.returnGeometry === 'true' && /Massachusetts_Property_Tax_Parcels/.test(String(url))) {
    const loadByIds = async (ids) => {
      ids = [...new Set(ids.map(Number).filter(n => Number.isFinite(n)))].sort((a, b) => a - b);
      if (ids.length > maxRows) ids = ids.slice(0, maxRows);
      if (!ids.length) return [];
      const chunks = [];
      for (let i = 0; i < ids.length; i += 500) chunks.push(ids.slice(i, i + 500));
      const loaded = await Promise.all(chunks.map(async (chunk) => {
        const base = Object.assign({}, params, {
          where: '(' + (params.where || '1=1') + ') AND OBJECTID IN (' + chunk.join(',') + ')',
          resultRecordCount: '2000',
          outFields: (params.outFields && params.outFields !== '*' ? params.outFields + ',OBJECTID' : '*,OBJECTID'),
        });
        delete base.resultOffset;
        delete base.geometry;
        delete base.geometryType;
        delete base.spatialRel;
        delete base.inSR;
        const body = new URLSearchParams(Object.assign({ f: 'json' }, base)).toString();
        return fetchJson(url, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body }, fetchFn, timeoutMs || 14000);
      }));
      if (!loaded.every(d => d && !d.error)) return null;
      const byId = new Map();
      for (const d of loaded) {
        for (const f of d.features || []) {
          const id = f && f.attributes && f.attributes.OBJECTID;
          if (id != null) byId.set(Number(id), f);
        }
      }
      const all = [];
      for (const id of ids) if (byId.has(id)) all.push(byId.get(id));
      return all.length === ids.length ? all : null;
    };
    const idParams = Object.assign({}, params, { returnIdsOnly: 'true', returnGeometry: 'false' });
    delete idParams.outFields;
    delete idParams.outSR;
    delete idParams.resultRecordCount;
    delete idParams.resultOffset;
    const idBody = new URLSearchParams(Object.assign({ f: 'json' }, idParams)).toString();
    const idDoc = await fetchJson(url, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: idBody }, fetchFn, 8000);
    if (idDoc && !idDoc.error && Array.isArray(idDoc.objectIds)) {
      const loaded = await loadByIds(idDoc.objectIds);
      if (loaded) return loaded;
    }
    const keyed = [];
    let last = null;
    let keyOk = true;
    for (let guard = 0; guard < 8 && keyed.length < maxRows; guard++) {
      const where = last == null ? (params.where || '1=1') : '(' + (params.where || '1=1') + ') AND OBJECTID>' + last;
      const pageParams = Object.assign({}, params, {
        where,
        outFields: 'OBJECTID',
        returnGeometry: 'false',
        resultRecordCount: '2000',
        orderByFields: 'OBJECTID ASC',
      });
      delete pageParams.resultOffset;
      const body = new URLSearchParams(Object.assign({ f: 'json' }, pageParams)).toString();
      const d = await fetchJson(url, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body }, fetchFn, 8000);
      if (!d || d.error) { keyOk = false; break; }
      const feats = d.features || [];
      for (const f of feats) {
        const id = f && f.attributes && f.attributes.OBJECTID;
        if (id != null) keyed.push(Number(id));
      }
      if (!feats.length) break;
      last = Math.max(...feats.map(f => Number(f.attributes && f.attributes.OBJECTID)).filter(n => Number.isFinite(n)));
      if (feats.length < 2000 && !d.exceededTransferLimit) break;
    }
    if (keyOk && keyed.length) {
      const loaded = await loadByIds(keyed);
      if (loaded) return loaded;
    }
    if (keyOk && !keyed.length && idDoc && !idDoc.error) return [];
  }
  if (params.returnGeometry === 'true') {
    const idPage = 2000;
    const n = maxRows;
    const offsets = [];
    for (let offset = 0; offset < n; offset += idPage) offsets.push(offset);
    const idPages = await Promise.all(offsets.map(off => fetchPage(off, 'OBJECTID ASC', {
      resultRecordCount: String(idPage),
      outFields: 'OBJECTID',
      returnGeometry: 'false',
    })));
    if (idPages.every(d => d && !d.error)) {
      const ids = [];
      for (const d of idPages) {
        for (const f of d.features || []) {
          const id = f && f.attributes && f.attributes.OBJECTID;
          if (id != null) ids.push(id);
        }
      }
      if (ids.length) {
        const chunks = [];
        for (let i = 0; i < ids.length; i += 500) chunks.push(ids.slice(i, i + 500));
        const loaded = await Promise.all(chunks.map(async (chunk) => {
          const base = Object.assign({}, params, {
            where: '(' + (params.where || '1=1') + ') AND OBJECTID IN (' + chunk.join(',') + ')',
            resultRecordCount: '2000',
            /* NJ and CT omit OBJECTID unless it is requested. Without it the
               id join matches nothing and the same geometry pages are fetched
               again sequentially, which can push county evidence past the 21s grace. */
            outFields: (params.outFields && params.outFields !== '*' && !/(^|,)OBJECTID(,|$)/i.test(params.outFields)) ? params.outFields + ',OBJECTID' : (params.outFields || '*'),
          });
          delete base.resultOffset;
          const body = new URLSearchParams(Object.assign({ f: 'json' }, base)).toString();
          return fetchJson(url, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body }, fetchFn, timeoutMs || 14000);
        }));
        if (loaded.every(d => d && !d.error)) {
          const byId = new Map();
          for (const d of loaded) {
            for (const f of d.features || []) {
              const id = f && f.attributes && f.attributes.OBJECTID;
              if (id != null) byId.set(id, f);
            }
          }
          const all = [];
          for (const id of ids) if (byId.has(id)) all.push(byId.get(id));
          if (all.length === ids.length) return all;
        }
      }
    }
  }
  return sequential();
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
  /* Jefferson "Failed to execute query" is a failed read, not an empty parcel set. One more bounded retry of this same query; do not start a second evidence leg. */
  if (d && d.error && retryMs !== 0 && /jccgis\.jccal\.org/i.test(String(url)) && /failed to execute query/i.test(String((d.error && d.error.message) || ''))) {
    d = await fetchJson(url + '?' + qs, null, fetchFn, 4000);
  }
  if (!d || d.error) { const failed = []; failed.queryFailed = true; return failed; } /* dayton-fix: a failed read is not an empty parcel set */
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
async function ncEvidence(q, fetchFn, deadlineAt) {
  let county = clean(q.county) || NC_CITY_COUNTY[String(q.city || '').toLowerCase().trim()] || null;
  /* Second runs can resend "Beaufort County, NC". Appending again made
     "Beaufort County, NC County, NC" and Comp AI blocked Taylor. */
  if (county) county = String(county).replace(/\s+County\s*,\s*[A-Za-z]{2}\s*$/i, '').replace(/\s+County\s*$/i, '').trim() || county;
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
      ncpts(county, 'SimpleParcelSearch?query=' + encodeURIComponent(q.street) + '&pageIndex=0&pageSize=10', fetchFn),
      ncpts(county, 'SimpleParcelSearch?query=' + encodeURIComponent(streetName) + '&pageIndex=0&pageSize=100', fetchFn)]);
    if (!subjSearch || !Array.isArray(subjSearch.results)) {
      await new Promise(res => setTimeout(res, 250));
      subjSearch = await ncpts(county, 'SimpleParcelSearch?query=' + encodeURIComponent(q.street) + '&pageIndex=0&pageSize=10', fetchFn);
    }
    const findHits = (sr) => {
      const list = ((sr && sr.results) || []).filter(r =>
        countyLegal && countyLegal.exactMatch({ address: r.propertyAddress1, city: q.city, zip: q.zip }, ps, Object.assign({}, q, { zip: '' })));
      const dedup = [...new Map(list.map((r, i) => [String(r.formattedPin || r.id || i), r])).values()];
      dedup.sort((a, b) => String(a.formattedPin || a.id || '').localeCompare(String(b.formattedPin || b.id || '')));
      return dedup;
    };
    let hits = findHits(subjSearch);
    if (!hits.length && altStreet !== String(q.street || '').toUpperCase()) {
      const alt = await ncpts(county, 'SimpleParcelSearch?query=' + encodeURIComponent(altStreet) + '&pageIndex=0&pageSize=10', fetchFn);
      hits = findHits(alt);
      if (!hits.length) { /* house-number + ordinal street name, no directional */
        const alt2 = await ncpts(county, 'SimpleParcelSearch?query=' + encodeURIComponent(ps.num + ' ' + altName) + '&pageIndex=0&pageSize=10', fetchFn);
        hits = findHits(alt2);
      }
      const altStreetSearch = await ncpts(county, 'SimpleParcelSearch?query=' + encodeURIComponent(altName) + '&pageIndex=0&pageSize=100', fetchFn);
      if (altStreetSearch && (altStreetSearch.results || []).length) streetSearch = altStreetSearch;
    }
    const hit = hits[0] || null;
    let subjectFacts = null;
    if (hits.length > 1) {
      const detail = await ncpts(county, 'getParcelDetails?ParcelId=' + encodeURIComponent(hit.id), fetchFn);
      const baseFacts = ncDetailFacts(detail, source + ' (ambiguous ' + hits.length + ' parcels)') || {};
      const candList = hits.map(r => ({
        address: clean(r.propertyAddress1) || q.street,
        apn: clean(r.formattedPin) || String(r.id || ''),
        legal: clean(r.propertyDescription) || null,
        owner: (Array.isArray(r.owners) && r.owners[0] && clean(r.owners[0].completeName)) || null
      }));
      subjectFacts = Object.assign({}, baseFacts, {
        apn: null, legal: null, owner: null,
        legalAmbiguous: true,
        legalCandidates: candList,
        legalStatus: 'AMBIGUOUS — ' + hits.length + ' county parcels match this address (specify unit/owner)'
      });
    } else if (hit) {
      const detail = await ncpts(county, 'getParcelDetails?ParcelId=' + encodeURIComponent(hit.id), fetchFn);
      subjectFacts = ncDetailFacts(detail, source + ' parcel ' + (hit.formattedPin || hit.id));
    }
    /* Unmatched subject in a complete county assessor fabric (e.g. 2207 E 3rd St,
       Greenville, NC): never return street-level anchors as if the parcel existed. */
    if (!subjectFacts) {
      return { adapter: 'nc-onemap-ncpts', county: county + ' County, NC', source, subjectFacts: null, anchors: [],
        reason: 'subject parcel not found in ' + source + ' for this exact address — identity unverified, no ARV/MAO/LAO' };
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
    let detailsIncomplete = false;
    for (let i = 0; i < allCands.length; i += 15) { /* bounded fan-out: 70 parallel details flaked NCPTS subject leg */
      if (deadlineAt && deadlineAt - Date.now() < 1200) { detailsIncomplete = true; break; }
      details.push(...await Promise.all(allCands.slice(i, i + 15).map(async r => {
        const detail = await ncpts(county, 'getParcelDetails?ParcelId=' + encodeURIComponent(r.id), fetchFn);
        return detail ? { hit: r, detail } : null;
      })));
    }
    if (detailsIncomplete) {
      return { adapter: 'nc-onemap-ncpts', county: county + ' County, NC', source, subjectFacts, anchors: [],
        sourceUnavailable: true,
        reason: 'NC county assessor (NCPTS) parcel details did not finish inside the comps deadline — source unavailable; dollars withheld, nothing invented' };
    }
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
  if (cnty) return ncEvidence(Object.assign({}, q, { county: cnty }), fetchFn, deadlineAt);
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
  /* p0-23 (Allister dec31 port): ambiguity is sticky across the merge. An ambiguous
     source leaves apn/legal/owner null on purpose; the gap-fill above used to take
     them from the other source's single parcel. Either source ambiguous => no
     single APN/legal/owner, ever. */
  if (subjectFacts && ((pitt.subjectFacts && pitt.subjectFacts.legalAmbiguous) ||
      (fb.subjectFacts && fb.subjectFacts.legalAmbiguous))) {
    const cand = [];
    const seenCand = new Set();
    for (const src of [pitt.subjectFacts, fb.subjectFacts]) {
      for (const c of ((src && src.legalCandidates) || [])) {
        const k = String((c && (c.apn || c.legal || c.address)) || '');
        if (k && !seenCand.has(k)) { seenCand.add(k); cand.push(c); }
      }
      if (src && src.apn && !seenCand.has(String(src.apn))) {
        seenCand.add(String(src.apn));
        cand.push({ address: null, apn: src.apn, legal: src.legal || null, owner: src.owner || null });
      }
    }
    subjectFacts = Object.assign({}, subjectFacts, {
      legalAmbiguous: true, legalCandidates: cand.length ? cand : (subjectFacts.legalCandidates || null),
      apn: null, legal: null, owner: null,
      legalStatus: (/^AMBIGUOUS/i.test(String(subjectFacts.legalStatus || '')) && subjectFacts.legalStatus) ||
        ('AMBIGUOUS — ' + Math.max(2, cand.length) + ' county parcels match this address (specify unit/owner)'),
    });
  }
  if (!subjectFacts) {
    return Object.assign({}, pitt, { adapter: 'pitt-gis+ncpts-merge', subjectFacts: null, anchors: [],
      reason: 'subject parcel not found in Pitt County/NCPTS records for this exact address — identity unverified, no ARV/MAO/LAO' });
  }
  return Object.assign({}, pitt, { adapter: 'pitt-gis+ncpts-merge', subjectFacts, anchors,
    reason: 'Pitt GIS anchors thin — NCPTS assessor merged (Deveron flip guard)' });
}
/* Pitt County NC: full CAMA + priced sales in county ArcGIS. */
async function pittEvidence(q, fetchFn) {
  const source = 'Pitt County, NC GIS assessor (gis.pittcountync.gov) CadastralPitt';
  const ps = countyLegal.parseStreet(q.street);
  const base = 'https://gis.pittcountync.gov/gis/rest/services/PittOpenData/CadastralPitt/MapServer/0/query';
  const fields = 'PARCELNUMBER,NCPIN,LocationNumber,LocationDirection,LocationStreet,LocationType,Municipality,OwnerName,LegalDescription,DeedBook,DeedPage,UseCode,YearBuilt,HeatedSqFt,TotalSqFt,SalesMonthYear,SalesPrice,Acres,CurTaxValue';
  /* Greenville ordinal streets: the typed form is "3rd", but Pitt GIS
     stores LocationStreet as "THIRD". LIKE '3RD%' returns 0 rows even
     when the parcel exists (2110 E 3rd St). exactMatch already treats
     3RD and THIRD as the same street, so query both spellings. */
  const ORD_WORD_SUBJ = { '1ST':'FIRST','2ND':'SECOND','3RD':'THIRD','4TH':'FOURTH','5TH':'FIFTH','6TH':'SIXTH','7TH':'SEVENTH','8TH':'EIGHTH','9TH':'NINTH','10TH':'TENTH',
    'FIRST':'1ST','SECOND':'2ND','THIRD':'3RD','FOURTH':'4TH','FIFTH':'5TH','SIXTH':'6TH','SEVENTH':'7TH','EIGHTH':'8TH','NINTH':'9TH','TENTH':'10TH' };
  const coreSubj = String(ps.core || '').toUpperCase();
  const altCoreSubj = ORD_WORD_SUBJ[coreSubj] || coreSubj;
  const streetLikes = [...new Set([coreSubj, altCoreSubj].filter(Boolean))]
    .map(n => `UPPER(LocationStreet) LIKE '${escSql(n)}%'`).join(' OR ');
  const feats = await arcgisQuery(base, { where: `LocationNumber=${+ps.num} AND (${streetLikes || "1=0"})`,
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
  let subjFeats = feats.filter(f => countyLegal.exactMatch(parse(f.attributes || {}), ps, Object.assign({}, q, { zip: '' })));
  subjFeats = [...new Map(subjFeats.map((f, i) => [String((f.attributes || {}).PARCELNUMBER || i), f])).values()];
  subjFeats.sort((a, b) => String((a.attributes || {}).PARCELNUMBER || '').localeCompare(String((b.attributes || {}).PARCELNUMBER || '')));
  const typedUnit = /^\s*\d+\s*[- ]?\s*([A-Z])\s+(?=[A-Z0-9])/i.exec(String(q.street || ''));
  if (subjFeats.length > 1 && typedUnit) {
    const one = subjFeats.filter(f => { const m = /^\s*\d+\s*[- ]?\s*([A-Z])\s+/i.exec(String((f.attributes || {}).PhysicalAddress || '')); return m && m[1].toUpperCase() === typedUnit[1].toUpperCase(); });
    if (one.length === 1) subjFeats = one;
  }
  const pittAmbiguous = subjFeats.length > 1;
  const subjFeat = subjFeats[0] || null;
  let subjectFacts = null;
  if (subjFeat) {
    const r = parse(subjFeat.attributes || {});
    const candList = pittAmbiguous ? subjFeats.map(f => {
      const a = f.attributes || {};
      const p = parse(a);
      return { address: clean(a.PhysicalAddress) || p.address, apn: p.apn, legal: p.legal, owner: p.owner };
    }) : null;
    subjectFacts = { beds: null, baths: null, sqft: r.sqft, yearBuilt: r.yearBuilt, propertyType: r.propertyType,
      manufactured: r.manufactured, units: r.units || 1, lotAcres: r.lotAcres,
      apn: pittAmbiguous ? null : r.apn,
      legal: pittAmbiguous ? null : r.legal,
      owner: pittAmbiguous ? null : r.owner,
      legalAmbiguous: pittAmbiguous,
      legalCandidates: candList,
      legalStatus: pittAmbiguous ? ('AMBIGUOUS — ' + subjFeats.length + ' county parcels match this address (specify unit/owner)') : null,
      appraisedValue: r.appraisedValue, parcelNum: r.parcelNum, _factSource: source + (pittAmbiguous ? ' (ambiguous ' + subjFeats.length + ' parcels)' : ' parcel ' + (r.apn || '')),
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
  /* Unmatched subject parcel in Pitt County GIS: do not attach a
     neighbor parcel or price off street-level anchors when the
     address does not exist in the county parcel fabric. */
  if (!subjFeat) {
    return { adapter: 'pitt-gis', county: 'Pitt County, NC', source, subjectFacts: null, anchors: [],
      reason: 'subject parcel not found in Pitt County/NCPTS records for this exact address — identity unverified, no ARV/MAO/LAO' };
  }
  const center = centroidOf(subjFeat.geometry);
  if (subjectFacts && center) Object.assign(subjectFacts, parcelLatLngOf(center));
  if (center) {
    /* Dec24 dense: envelope 500-row cap is arbitrary order — recent
       exact-window sales can be crowded out by old sales. Query the
       current+prior sale years in the same envelope in parallel and
       merge (finalize dedupes); older pool still supplies Screen. */
    const _yr = new Date().getFullYear();
    /* p0-18: Pitt GIS nearAll pulled up to 19 sequential pages (~8,000 full polygons),
       blowing past Netlify's 26s limit on live. Query recent 3 sale years bounded to
       2 pages (7s/page), and only pull 1 older page if recent yields <15 rows. */
    /* p0-19: tighter +-0.018/0.015 envelope + simplified geometry cuts Pitt GIS payload 499KB -> 181KB (4x faster on Lambda). */
    const _env = { geometry: [center.lon - 0.018, center.lat - 0.015, center.lon + 0.018, center.lat + 0.015].join(','),
      geometryType: 'esriGeometryEnvelope', inSR: '4326', spatialRel: 'esriSpatialRelIntersects',
      outFields: fields, returnGeometry: 'true', maxAllowableOffset: '0.001', geometryPrecision: '4', outSR: '4326', orderByFields: 'OBJECTID ASC', resultRecordCount: '1000' };
    const _pittPages = async (where, maxPages) => {
      const out = [];
      for (let pg = 0; pg < maxPages; pg++) {
        const feats = await arcgisQuery(base, Object.assign({ where, resultOffset: String(pg * 1000) }, _env), fetchFn, 7000, 0);
        if (!feats || !feats.length) break;
        out.push(...feats);
        if (feats.length < 1000) break;
      }
      return out;
    };
    const nearRecent = await _pittPages(`SalesPrice>0 AND (SalesMonthYear LIKE '%/${_yr}' OR SalesMonthYear LIKE '%/${_yr - 1}' OR SalesMonthYear LIKE '%/${_yr - 2}')`, 2);
    const nearAll = nearRecent.length >= 15 ? [] : await _pittPages('SalesPrice>0', 1);
    const near = nearRecent.concat(nearAll);
    for (const f of near) {
      const r = parse(f.attributes || {});
      const dist = milesBetween(center, centroidOf(f.geometry));
      if (!r.address || dist == null || dist <= 0.01 || dist > 2 || !(r.salePrice > 0) || !validSaleDate(r.saleDate)) continue;
      anchors.push({ address: r.address + (q.city ? ', ' + q.city : '') + ', NC' + (q.zip ? ' ' + q.zip : ''),
        amount: r.salePrice, date: r.saleDate, beds: null, baths: null, sqft: r.sqft, yearBuilt: r.yearBuilt,
        propertyType: r.propertyType, manufactured: r.manufactured, units: r.units || 1, distance: dist,
        sold: true, soldStatus: 'recorded sale', source,
        sourceRef: 'parcel ' + (r.apn || r.parcelNum || '') + (r.deedRef ? ' ' + r.deedRef : ''), apn: r.apn, parcelNum: r.parcelNum, legal: r.legal, lotAcres: r.lotAcres,
        ...parcelLatLng(f.geometry) });
    }
  }
  anchors.sort(anchorTie);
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
      appraisedValue: r.appraisedValue, zip: r.zip || null, parcel7: r.parcel7 || null,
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
  /* NJ MOD-IV NET_VALUE is a fractional municipal tax assessment (e.g. ~30% of
     market value in Berkeley Heights), NOT 100% market appraised value — never
     map it to appraised or gemini-comps reconciles real sold comps down 35%. */
  NJ: { source: 'NJOGIS Parcels + MOD-IV composite (all 21 counties)', sales: true,
    url: 'https://services2.arcgis.com/XVOqAjTOJ5P6ngMu/arcgis/rest/services/Parcels_Composite_NJ_WM/FeatureServer/0/query',
    f: { addr: 'PROP_LOC', city: 'MUN_NAME', zip: 'ZIP5', apn: 'PAMS_PIN', owner: 'OWNER_NAME', year: 'YR_CONSTR', lotAcres: 'CALC_ACRE', type: 'PROP_CLASS', price: 'SALE_PRICE', date: 'DEED_DATE', book: 'DEED_BOOK', page: 'DEED_PAGE' },
    normalizeType: (t) => {
      const s = String(t || '').trim().toUpperCase();
      if (s === '2') return 'Residential (NJ MOD-IV Class 2)';
      if (s === '1') return 'Vacant Land (NJ MOD-IV Class 1)';
      if (s === '4A') return 'Commercial (NJ MOD-IV Class 4A)';
      if (s === '4B') return 'Industrial (NJ MOD-IV Class 4B)';
      if (s === '4C') return 'Commercial Apartment (NJ MOD-IV Class 4C)';
      return t;
    } },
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
  let addr = cfg.addrParts ? cfg.addrParts.map(k => clean(a[k])).filter(Boolean).join(' ') : clean(g('addr'));
  /* Cuyahoga stores numbered streets bare ("1288 W 108 ST").
     Leads write the ordinal ("1288 W 108th St"). Same street. */
  if (cfg.numericStreetOrdinal && cfg.addrParts) {
    const street = clean(a[cfg.streetField || 'parcel_street']);
    if (street && /^\d+$/.test(street)) {
      const n = +street, suf = (n % 100 >= 11 && n % 100 <= 13) ? 'TH'
        : n % 10 === 1 ? 'ST' : n % 10 === 2 ? 'ND' : n % 10 === 3 ? 'RD' : 'TH';
      addr = cfg.addrParts.map(k => {
        const v = clean(a[k]);
        if (!v) return '';
        return (k === (cfg.streetField || 'parcel_street')) ? v + suf : v;
      }).filter(Boolean).join(' ');
    }
  }
  return { address: addr, city: clean(g('city')), zip: (cfg.f && cfg.f.zip === 'ZIP5' && /NJOGIS/.test(String(cfg.source || ''))) ? null : (() => { const d = clean(g('zip')) ? String(g('zip')).replace(/\.0$/, '').replace(/\D/g, '') : ''; if (!d) return q.zip || null; return (d.length === 8 ? ('0' + d) : d).slice(0, 5).padStart(5, '0'); })(),
    apn: clean(g('apn')), legal: clean(g('legal')), owner: clean(g('owner')),
    beds: num(g('beds')), baths: num(g('baths')),
    sqft: num(g('sqft')) >= 100 ? num(g('sqft')) : null, /* NE ImpSF=1 bogus */
    yearBuilt: num(g('year')) >= 1600 ? num(g('year')) : null,
    appraisedValue: num(g('appraised')), lotAcres: num(g('lotAcres')),
    propertyType: (typeof cfg.normalizeType === 'function' ? cfg.normalizeType(clean(g('type'))) : clean(g('type'))),
    seller: clean(g('seller')), deedType: clean(g('deedType')), saleValidity: clean(g('saleValidity')),
    price: num(g('price')), date: parseSaleDate(g('date')),
    deedRef: clean(g('book')) ? 'deed ' + clean(g('book')) + '/' + (clean(g('page')) || '') : null };
}
const COUNTY_GIS = {
 'tn-davidson': { source:'Davidson County TN Metro cadastral parcels (SalePrice/OwnDate/ValidSale; no bed/bath/living sqft in layer)', sales:true, county:'Davidson County, TN',
  url:'https://maps.nashville.gov/arcgis/rest/services/Cadastral/Parcels/MapServer/0/query',
  f:{addr:'PropAddr',apn:'APN',type:'LUDesc',price:'SalePrice',date:'OwnDate',saleValidity:'ValidSale',lotAcres:'Acres'} },
 'oh-cuyahoga': { source:'Cuyahoga County OH Fiscal Office parcel fabric (transfer price/date, rooms/living area; rooms are NOT bedrooms, no bath field)', sales:true, county:'Cuyahoga County, OH',
  url:'https://gis.cuyahogacounty.gov/server/rest/services/CCFO/Parcel_Fabric_Taxparcels/FeatureServer/0/query',
  f:{addr:null,city:'parcel_city',zip:'parcel_zip',apn:'parcel_id',owner:'grantee',seller:'grantor',sqft:'total_res_liv_area',type:'tax_luc_description',price:'last_sales_amount',date:'last_transfer_date',lotAcres:'parcel_acreage'}, addrParts:['parcel_addr','parcel_predir','parcel_street','parcel_suffix'], streetField:'parcel_street', zipNumeric:true, numericStreetOrdinal:true },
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

async function maPost(url, params, fetchFn, timeoutMs) {
  const body = new URLSearchParams(Object.assign({ f: 'json' }, params)).toString();
  return fetchJson(url, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body }, fetchFn, timeoutMs);
}


async function maNearbySales(url, center, subjectFacts, fields, cfg, q, fetchFn) {
  if (!center || center.lon == null || center.lat == null) return null;
  const outFields = fields.includes('OBJECTID') ? fields : fields + ',OBJECTID';
  const baseWhere = cfg.priceWhere || (cfg.f.price + '>5000');
  const subjType = subjectFacts && subjectFacts.propertyType ? String(subjectFacts.propertyType) : '';
  const typedWhere = (subjType && cfg.f.type) ? (baseWhere + " AND " + cfg.f.type + "='" + escSql(subjType) + "'") : null;
  const subjNorm = String((q && q.street) || '').toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim();
  const cutoff10y = new Date(Date.now() - 10 * 365.25 * 864e5).toISOString().slice(0, 10);

  const queryRadius = async (miles, whereClause, timeoutMs) => {
    const params = {
      where: whereClause,
      geometry: center.lon + ',' + center.lat,
      geometryType: 'esriGeometryPoint',
      inSR: '4326',
      spatialRel: 'esriSpatialRelIntersects',
      distance: String(miles),
      units: 'esriSRUnit_StatuteMile',
      outFields,
      returnGeometry: 'true',
      outSR: '4326',
      resultRecordCount: '2000',
    };
    let d = await maPost(url, params, fetchFn, timeoutMs);
    if (!d || d.error) d = await maPost(url, params, fetchFn, Math.min(timeoutMs, 6000));
    if (!d || d.error) return null;
    const feats = d.features || [];
    return { feats, truncated: !!(d.exceededTransferLimit || feats.length >= 2000) };
  };

  const byOid = new Map();
  let anonKey = 0;
  const merge = (feats) => {
    for (const f of feats || []) {
      const id = f && f.attributes && f.attributes.OBJECTID;
      const k = id != null ? Number(id) : ('_' + (++anonKey));
      if (!byOid.has(k)) byOid.set(k, f);
    }
  };

  /* In MA, beds/baths are null in MassGIS so finalizeAnchors ranks by:
     verified -> typeScore -> specScore (sqft>0) -> distance -> date.
     Once an untruncated radius R holds >=60 distinct fresh verified
     same-type sqft-bearing anchors within R-0.02 mi, no farther parcel
     (in the same or a neighboring town) can displace them. */
  const countTopTier = (maxDist) => {
    const seenAddr = new Set();
    for (const f of byOid.values()) {
      const r = gisRecord(cfg, f.attributes || {}, q);
      if (!r.address || !/^\d+\s/.test(String(r.address).trim())) continue;
      if (!(r.price > 5000) || !r.date || r.date < cutoff10y) continue;
      if (!(r.sqft > 0)) continue;
      if (subjType && r.propertyType !== subjType) continue;
      const dist = milesBetween(center, centroidOf(f.geometry));
      if (dist == null || dist <= 0.01 || dist > maxDist) continue;
      const fullAddr = r.address + (r.city ? ', ' + r.city : (q.city ? ', ' + q.city : '')) + ', MA' + (r.zip ? ' ' + r.zip : '');
      const key = fullAddr.toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim();
      if (!key || key === subjNorm) continue;
      seenAddr.add(key);
    }
    return seenAddr.size;
  };

  const r1 = await queryRadius(0.6, baseWhere, 8000);
  if (r1) {
    merge(r1.feats);
    if (!r1.truncated && countTopTier(0.58) >= 60) return [...byOid.values()];
    if (r1.truncated) {
      const rTight = await queryRadius(0.35, baseWhere, 6500);
      if (rTight) {
        merge(rTight.feats);
        if (!rTight.truncated && countTopTier(0.33) >= 60) return [...byOid.values()];
      }
      if (typedWhere) {
        const rTyped06 = await queryRadius(0.6, typedWhere, 7500);
        if (rTyped06) {
          merge(rTyped06.feats);
          if (!rTyped06.truncated && countTopTier(0.58) >= 60) return [...byOid.values()];
        }
      }
    }
  }

  const r2 = await queryRadius(1.75, typedWhere || baseWhere, 8500);
  if (r2) {
    merge(r2.feats);
    if (!r2.truncated && countTopTier(1.73) >= 60) return [...byOid.values()];
  }

  if (typedWhere) {
    const r3 = await queryRadius(5.0, typedWhere, 8500);
    if (r3) {
      merge(r3.feats);
    } else {
      const r3b = await queryRadius(3.0, typedWhere, 6500);
      if (r3b) merge(r3b.feats);
    }
  }

  return byOid.size ? [...byOid.values()] : null;
}

async function maSubjectByTown(url, q, ps, streetCore, fields, fetchFn) {
  const addr = [q.street, q.city, q.state || 'MA', q.zip].filter(Boolean).join(', ');
  const geo = await censusGeocode(addr, fetchFn).catch(() => null);
  if (!geo) return { feats: [], unavailable: true };
  const near = await maPost(url, {
    geometry: geo.lon + ',' + geo.lat,
    geometryType: 'esriGeometryPoint',
    inSR: '4326',
    spatialRel: 'esriSpatialRelIntersects',
    distance: '120',
    units: 'esriSRUnit_Meter',
    outFields: 'TOWN_ID,CITY,ZIP',
    returnGeometry: 'false',
  }, fetchFn, 6000);
  if (!near || near.error) return { feats: [], unavailable: true };
  const towns = new Map();
  for (const f of near.features || []) {
    const a = f.attributes || {};
    if (a.TOWN_ID == null) continue;
    towns.set(String(a.TOWN_ID), { city: clean(a.CITY), zip: clean(a.ZIP) });
  }
  if (!towns.size) return { feats: [], unavailable: true };
  const wantCity = String(q.city || '').toUpperCase().trim();
  const wantZip = String(q.zip || '').replace(/\D/g, '').slice(0, 5);
  let ids = [...towns.keys()];
  const cityHits = ids.filter(id => {
    const c = String(towns.get(id).city || '').toUpperCase();
    return wantCity && c && (c === wantCity || c.includes(wantCity) || wantCity.includes(c));
  });
  if (cityHits.length) ids = cityHits;
  else if (wantZip) {
    const zipHits = ids.filter(id => String(towns.get(id).zip || '').replace(/\D/g, '').slice(0, 5) === wantZip);
    if (zipHits.length) ids = zipHits;
  }
  if (!ids.length) return { feats: [], unavailable: false };
  const core = escSql(String(streetCore || '').toUpperCase());
  const num = escSql(String(ps.num || ''));
  if (!core || !num) return { feats: [], unavailable: false };
  const feats = [];
  let unavailable = false;
  for (const id of ids) {
    const d = await maPost(url, {
      where: "TOWN_ID=" + Number(id) + " AND ADDR_NUM='" + num + "' AND UPPER(FULL_STR) LIKE '" + core + "%'",
      outFields: fields + ',OBJECTID,TOWN_ID,FULL_STR,ADDR_NUM',
      returnGeometry: 'false',
      resultRecordCount: '100',
    }, fetchFn, 8000);
    if (!d || d.error) { unavailable = true; continue; }
    feats.push(...(d.features || []));
  }
  if (!feats.length && unavailable) return { feats: [], unavailable: true };
  return { feats, unavailable: false };
}

async function stateGisEvidence(st, q, fetchFn, cfgOverride) {
  const cfg = cfgOverride || STATE_GIS[st];
  const ps = countyLegal.parseStreet(q.street);
  /* Cuyahoga parcel_street is "108", not "108TH". Query the stored form. */
  const streetCore = (cfg.numericStreetOrdinal && /^\d+(ST|ND|RD|TH)$/i.test(String(ps.core || '')))
    ? String(ps.core).replace(/(ST|ND|RD|TH)$/i, '') : ps.core;
  const urls = cfg.ms ? ['https://gis.mississippi.edu/server/rest/services/Cadastral/MS_MDEQPARCELS_West_2024/MapServer/0/query',
      'https://gis.mississippi.edu/server/rest/services/Cadastral/MS_MDEQPARCELS_East_2024/MapServer/0/query']
    : cfg.az ? ['https://azwatermaps.azwater.gov/arcgis/rest/services/General/Parcels/MapServer/7/query'] : [cfg.url];
  const addrField = cfg.streetField || (cfg.addrParts ? cfg.addrParts[1] : cfg.f.addr);
  const fields = [...new Set([...Object.values(cfg.f).filter(Boolean), ...(cfg.addrParts || [])])].join(',');
  let subjFeat = null, usedUrl = urls[0];
  let maSubjectUnavailable = false;
  for (const url of urls) {
    /* Dec 20 30-state run: "100 Main St" statewide LIKE returned
       first 25 arbitrary parcels — subject often not among them
       (CO/NJ/OH/UT 0 facts). Narrow by ZIP/city in the query. */
    const zStr = q.zip ? escSql(String(q.zip)) : '';
    const zNoZero = zStr.replace(/^0+/, '');
    const zLike = cfg.zipNumeric && zStr ? `${cfg.f.zip}=${parseInt(zStr, 10) || 0}`
      : zStr ? (zNoZero && zNoZero !== zStr ? `(${cfg.f.zip} LIKE '${zStr}%' OR ${cfg.f.zip} LIKE '${zNoZero}%')` : `${cfg.f.zip} LIKE '${zStr}%'`) : '';
    const ohCountyMap = { dayton: 'Montgomery', columbus: 'Franklin', cincinnati: 'Hamilton', akron: 'Summit', toledo: 'Lucas', canton: 'Stark', youngstown: 'Mahoning', springfield: 'Clark', lorain: 'Lorain', mansfield: 'Richland', newark: 'Licking', lima: 'Allen', marion: 'Marion', findlay: 'Hancock', sandusky: 'Erie', warren: 'Trumbull', elyria: 'Lorain', mentor: 'Lake', zanesville: 'Muskingum' };
    const ohCtyRaw = st === 'OH' && !cfg.county ? (String(q.county || '').replace(/\s+county$/i, '').trim() || ohCountyMap[String(q.city || '').toLowerCase().trim()] || '') : '';
    const ohCtyClause = ohCtyRaw ? ` AND County='${escSql(ohCtyRaw.charAt(0).toUpperCase() + ohCtyRaw.slice(1).toLowerCase())}'` : '';
    const narrow = ohCtyClause ? ohCtyClause
      : cfg.f.zip && zLike ? ` AND ${zLike}`
      : cfg.f.city && q.city ? ` AND UPPER(${cfg.f.city}) LIKE '${escSql(String(q.city).toUpperCase())}%'`
      : q.zip ? ` AND UPPER(${addrField}) LIKE '%${escSql(String(q.zip))}%'` : '';
    let where = (cfg.addrParts
      ? (cfg.addrParts[0] === 'anumber'
        ? `anumber=${parseInt(ps.num,10)||0} AND UPPER(${addrField}) LIKE '%${streetCore}%'`
        : `${cfg.addrParts[0]}='${escSql(ps.num)}' AND UPPER(${addrField}) LIKE '%${streetCore}%'`)
      : `UPPER(${addrField}) LIKE '${ps.num} %${ps.core}%'`) + narrow;
    /* MassGIS ZIP is stored like '01605 2713'. ZIP LIKE plus UPPER(SITE_ADDR)
       LIKE can take 25-36s and miss the handler grace. A SITE_ADDR prefix
       returns the same candidate parcels quickly; exactMatch still requires
       house number, street, suffix, and city/ZIP agreement. */
    if (st === 'MA' && ps.num && streetCore) {
      where = `SITE_ADDR LIKE '${escSql(String(ps.num))} ${escSql(String(streetCore).toUpperCase())}%'`;
    }
    const subjParams = { where, outFields: st === 'MA' ? (fields + ',OBJECTID') : fields, returnGeometry: (cfg.table || st === 'MA') ? 'false' : 'true', outSR: '4326', resultRecordCount: '100' };
    let feats;
    if (st === 'MA') {
      /* SITE_ADDR / ZIP filters are not indexed and often exceed the handler grace.
         TOWN_ID is indexed. Geocode only to learn the town, never to adopt the
         parcel under the geocoded point. exactMatch and city/ZIP checks still decide. */
      const ma = await maSubjectByTown(url, q, ps, streetCore, fields, fetchFn);
      feats = ma.feats;
      if (ma.unavailable) maSubjectUnavailable = true;
    } else {
      feats = await arcgisQuery(url, subjParams, fetchFn);
    }
    if (!feats.length && narrow && st !== 'MA') /* ZIP/city field format mismatch — widen once */
      feats = await arcgisQuery(url, { where: where.slice(0, where.length - narrow.length), outFields: fields, returnGeometry: cfg.table ? 'false' : 'true', outSR: '4326', resultRecordCount: '100' }, fetchFn);
    const exacts = feats.filter(f => countyLegal.exactMatch(gisRecord(cfg, f.attributes || {}, q), ps, Object.assign({}, q, { zip: '', city: '' })));
    /* Dec 20 30-state run: exacts[0] fallback picked WRONG-TOWN
       parcels (100 Main St Natick MA -> Douglas parcel; Flintstone
       MD -> Westernport parcel) and priced off that town's sales
       at fake 0.1mi. No city/zip-consistent parcel = no subject,
       honest Screen — never another town's house. */
    const consistent = exacts.filter(f => { const r = gisRecord(cfg, f.attributes || {}, q);
      const zipOk = !q.zip || !r.zip || String(r.zip) === String(q.zip);
      const cityOk = !q.city || !r.city || r.city.toUpperCase().replace(/ [A-Z]{2}$/,'').includes(String(q.city).toUpperCase()) || String(q.city).toUpperCase().includes(r.city.toUpperCase().replace(/ (TWP|TOWNSHIP)$/, ''));
      return zipOk && cityOk && (String(r.zip || '') === String(q.zip || '') || cityOk); });
    /* NJ: house number + municipality/ZIP must identify one parcel.
       More than one consistent parcel is not a subject match. */
    if (st === 'NJ' && consistent.length > 1) subjFeat = null;
    else subjFeat = consistent[0] || null;
    if (subjFeat) { usedUrl = url; break; }
  }
  if (st === 'MA' && subjFeat && !(subjFeat.geometry && (subjFeat.geometry.rings || subjFeat.geometry.x))) {
    const oid = subjFeat.attributes && subjFeat.attributes.OBJECTID;
    if (oid != null) {
      const geo = await arcgisQuery(usedUrl, { where: 'OBJECTID=' + Number(oid), outFields: 'OBJECTID', returnGeometry: 'true', outSR: '4326', resultRecordCount: '1' }, fetchFn, 8000);
      if (geo && geo[0] && geo[0].geometry) subjFeat.geometry = geo[0].geometry;
    }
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
  if (subjectFacts && center) Object.assign(subjectFacts, parcelLatLngOf(center));
  /* Dec 20 30-state run: sales state but subject parcel not found
     (NE Valley) returned 0 anchors though same-street recorded
     sales exist. Fall back to same-street + same-ZIP (or city)
     priced sales, distance unknown — never another town. */
  if (cfg.sales && !center && !cfg.county && ps.core && st !== 'MA') {
    const zStr2 = q.zip ? escSql(String(q.zip)) : '';
    const zNoZero2 = zStr2.replace(/^0+/, '');
    const zipClause = cfg.zipNumeric && zStr2 ? ` AND ${cfg.f.zip}=${parseInt(zStr2, 10) || 0}`
      : cfg.f.zip && zStr2 ? (zNoZero2 && zNoZero2 !== zStr2 ? ` AND (${cfg.f.zip} LIKE '${zStr2}%' OR ${cfg.f.zip} LIKE '${zNoZero2}%')` : ` AND ${cfg.f.zip} LIKE '${zStr2}%'`) : '';
    const cityClause = !zipClause && cfg.f.city && q.city ? ` AND UPPER(${cfg.f.city}) LIKE '${escSql(String(q.city).toUpperCase())}%'` : '';
    if (zipClause || cityClause) {
      let feats2 = await arcgisQuery(usedUrl, { where: `${cfg.priceWhere || cfg.f.price + '>5000'} AND UPPER(${addrField}) LIKE '%${streetCore}%'${zipClause}${cityClause}`,
        outFields: fields, returnGeometry: 'false', resultRecordCount: '300' }, fetchFn);
      /* Same-street empty (CO Gaylord not in partial statewide composite):
         allow same-ZIP fallback ONLY when a ZIP is present AND this is a
         partial statewide layer (!cfg.county) — never a blind city-wide dump
         (e.g. 123 Main St Cleveland) and never fabricated comps in a complete
         single-county parcel fabric when neither subject nor street exists. */
      let sameStreetOnly = true;
      if (feats2.length) {
        feats2 = feats2.filter(f => {
          const r = gisRecord(cfg, f.attributes || {}, q);
          return r.address && countyLegal.parseStreet(r.address).core === ps.core;
        });
      }
      if (!feats2.length && zipClause && !cfg.county) {
        sameStreetOnly = false;
        feats2 = await arcgisQuery(usedUrl, { where: `${cfg.priceWhere || cfg.f.price + '>5000'}${zipClause}`,
          outFields: fields, returnGeometry: 'false', resultRecordCount: '1000' }, fetchFn);
      }
      for (const f of feats2) {
        const r = gisRecord(cfg, f.attributes || {}, q);
        if (!r.address || !(r.price > 5000) || !r.date) continue;
        if (sameStreetOnly && countyLegal.parseStreet(r.address).core !== ps.core) continue;
        if (countyLegal.exactMatch(r, ps, Object.assign({}, q, { zip: '', city: '' }))) continue; /* subject itself */
        anchors.push({ address: r.address + (r.city ? ', ' + r.city : (q.city ? ', ' + q.city : '')) + ', ' + st + (r.zip ? ' ' + r.zip : ''),
          amount: r.price, date: r.date, beds: r.beds, baths: r.baths, sqft: r.sqft, yearBuilt: r.yearBuilt,
          propertyType: r.propertyType, owner: r.owner || null, seller: r.seller || null, deedType: r.deedType || null, saleValidity: r.saleValidity || null,
          distance: null, sold: true, soldStatus: 'recorded sale', source: cfg.source,
          sourceRef: 'parcel ' + (r.apn || '') + (r.deedRef ? ' ' + r.deedRef : ''), apn: r.apn,
          ...parcelLatLng(f.geometry) });
      }
    }
  }
  if (cfg.sales && center) {
    const nearParams = { where: cfg.priceWhere || `${cfg.f.price}>5000`,
      geometry: [center.lon - 0.025, center.lat - 0.02, center.lon + 0.025, center.lat + 0.02].join(','),
      geometryType: 'esriGeometryEnvelope', inSR: '4326', spatialRel: 'esriSpatialRelIntersects',
      outFields: fields, returnGeometry: 'true', outSR: '4326', resultRecordCount: '1000' /* Dec25 nationwide density */ };
    const typedParams = (subjectFacts && subjectFacts.propertyType && cfg.f.type) ? {
      where: `${cfg.priceWhere || cfg.f.price + '>5000'} AND ${cfg.f.type}='${escSql(subjectFacts.propertyType)}'`,
      geometry: [center.lon - 0.06, center.lat - 0.05, center.lon + 0.06, center.lat + 0.05].join(','),
      geometryType: 'esriGeometryEnvelope', inSR: '4326', spatialRel: 'esriSpatialRelIntersects',
      outFields: fields, returnGeometry: 'true', outSR: '4326', resultRecordCount: '1000' } : null;
    let near, typed = [];
    let maTownRows = null;
    if (st === 'MA' && center) {
      /* Spatial radius query crosses town lines natively and stops once an
         untruncated close radius already fills the 60-anchor top tier. */
      maTownRows = await maNearbySales(usedUrl, center, subjectFacts, fields, cfg, q, fetchFn);
    }
    if (st === 'MA' && maTownRows) {
      near = maTownRows;
      typed = [];
    } else if (st === 'MA' && typedParams) {
      [near, typed] = await Promise.all([
        arcgisQueryPages(usedUrl, nearParams, fetchFn),
        arcgisQueryPages(usedUrl, typedParams, fetchFn),
      ]);
    } else {
      near = await arcgisQueryPages(usedUrl, nearParams, fetchFn);
    }
    let nearList = near;
    /* Phase11 CT: condo subject, envelope pool was SFR from next
       town — type-matched expansion (same authoritative type field,
       wider envelope, disclosed by distance) before qualification.
       Rules unchanged; SFR still rejected for condo. */
    if (typedParams && st !== 'MA') {
      typed = await arcgisQueryPages(usedUrl, typedParams, fetchFn);
    }
    if (typedParams && typed.length) nearList = typed.concat(nearList);
    if (!nearList.length) nearList = await arcgisQueryPages(usedUrl, { where: '1=1',
      geometry: [center.lon - 0.025, center.lat - 0.02, center.lon + 0.025, center.lat + 0.02].join(','),
      geometryType: 'esriGeometryEnvelope', inSR: '4326', spatialRel: 'esriSpatialRelIntersects',
      outFields: fields, returnGeometry: 'true', outSR: '4326', resultRecordCount: '1000' /* Dec25 nationwide density */ }, fetchFn);
    for (const f of nearList) {
      const r = gisRecord(cfg, f.attributes || {}, q);
      const dist = milesBetween(center, centroidOf(f.geometry));
      if (!r.address || dist == null || dist <= 0.01 || dist > ((subjectFacts && r.propertyType === subjectFacts.propertyType) ? 5 : 2) || !(r.price > 5000) || !r.date) continue;
      anchors.push({ address: r.address + (r.city ? ', ' + r.city : (q.city ? ', ' + q.city : '')) + ', ' + st + (r.zip ? ' ' + r.zip : ''),
        amount: r.price, date: r.date, beds: r.beds, baths: r.baths, sqft: r.sqft, yearBuilt: r.yearBuilt,
        propertyType: r.propertyType, owner: r.owner || null, seller: r.seller || null, deedType: r.deedType || null, saleValidity: r.saleValidity || null,
        distance: dist, sold: true, soldStatus: 'recorded sale', source: cfg.source,
        sourceRef: 'parcel ' + (r.apn || '') + (r.deedRef ? ' ' + r.deedRef : ''), apn: r.apn,
        ...parcelLatLng(f.geometry) });
    }
  }
  /* Unmatched subject: do not publish nearby recorded sales as if the subject parcel were verified. */
  if (!subjectFacts) {
    anchors.length = 0;
  }
  return { adapter: cfg.county ? 'county-gis' : st.toLowerCase() + '-statewide-gis', county: cfg.county || null, source: cfg.source, subjectFacts, anchors,
    reason: !cfg.sales ? (NON_DISCLOSURE[st] || cfg.source + ' — subject facts filled, no official sale price in statewide layer, Screen')
      : (!subjectFacts && !anchors.length ? (maSubjectUnavailable
        ? 'subject parcel lookup timed out in ' + cfg.source + ' — not proof the parcel is absent, identity unverified, no ARV/MAO/LAO'
        : 'subject parcel not found in ' + cfg.source + ' — identity unverified, no ARV/MAO/LAO') : null) };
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
        sourceRef: 'RE ' + clean(a.RE), apn: (clean(a.RE) || '').replace(/^(\d{6})\s+(\d{4})$/, '$1-$2') || null, ...parcelLatLngOf({ lat: num(a.LAT), lon: num(a.LONG) }) });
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
          sourceRef: 'RE ' + clean(a.RE), apn: (clean(a.RE) || '').replace(/^(\d{6})\s+(\d{4})$/, '$1-$2') || null, ...parcelLatLngOf({ lat: num(a.LAT), lon: num(a.LONG) }) });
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
async function inSdfSearch(params, fetchFn) {
  const body = 'searchProperty=' + encodeURIComponent(JSON.stringify(params)) + '&draw=1&start=0&length=200';
  const url = 'https://gatewaysdf.ifionline.org/api/fileApi/SearchList';
  const opts = { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body };
  let d = await fetchJson(url, opts, fetchFn, 4000);
  if (!d) d = await fetchJson(url, opts, fetchFn, 4000);
  if (!d) d = await fetchJson(url, opts, fetchFn, 3000);
  return d;
}
async function inEvidence(q, fetchFn) {
  const ps = countyLegal.parseStreet(q.street);
  const anchors = [], seenSdf = new Set();
  const streetQ = (ps.name.join(' ') + ' ' + (ps.suffix || '')).trim();
  const years = [2026, 2025, 2024, 2023];
  const isMarion = gisMarketFor(q) === 'marion';

  // For Marion: fetch subject parcel ONCE (with geometry) instead of twice (gisEvidence + nearStreets),
  // then immediately kick off subject PRC (maps.indy.gov) in parallel with envFeats (gis.indy.gov) + SDF (gatewaysdf).
  let basePromise;
  let nearStreetsPromise;
  if (isMarion) {
    const subjLookup = (async () => {
      const m = GIS_MARKETS.marion;
      const feats = await arcgisQuery(m.url,
        { where: m.where(ps), outFields: m.outFields,
          returnGeometry: 'true', outSR: '4326', resultRecordCount: '10' }, fetchFn).catch(() => []);
      const subjF = (feats || []).find(f => countyLegal.exactMatch(m.parse(f.attributes || {}), ps, q));
      let subjectFacts = null;
      if (subjF) {
        const r = m.parse(subjF.attributes || {});
        subjectFacts = { beds: r.beds || null, baths: r.baths || null, sqft: r.sqft || null, yearBuilt: r.yearBuilt || null,
          propertyType: r.propertyType || null, manufactured: r.manufactured != null ? r.manufactured : null,
          units: null, buildings: r.buildings != null ? r.buildings : null,
          subdivision: r.subdivision || null, neighborhood: r.neighborhood || null,
          lotAcres: r.lotAcres || null, apn: r.apn, legal: r.legal, owner: r.owner,
          appraisedValue: r.appraisedValue, zip: r.zip || null, parcel7: r.parcel7 || null,
          _factSource: m.source + ' parcel ' + (r.apn || ''),
          retrievedAt: new Date().toISOString().slice(0, 10) };
      }
      const center = subjF ? centroidOf(subjF.geometry) : null;
      if (subjectFacts && subjF) Object.assign(subjectFacts, parcelLatLng(subjF.geometry));
      return { county: m.county, source: m.source, subjectFacts, center };
    })();
    basePromise = subjLookup.then(async (s) => {
      if (s.subjectFacts && s.subjectFacts.parcel7 && !/vacant/i.test(String(s.subjectFacts.propertyType || ''))) {
        const subj = Object.assign({ address: q.street + (q.city ? ', ' + q.city : '') + ', IN ' + (q.zip || '') }, s.subjectFacts);
        const arr = await marionPrcEnrich([subj], q, fetchFn, null, Date.now() + 4500);
        if (arr && arr._paoPartial) s._subjectPrcPartial = true;
        else if (arr && arr[0]) s.subjectFacts = arr[0];
      }
      return s;
    }).catch(() => null);
    nearStreetsPromise = q.zip ? subjLookup.then(async (s) => {
      if (!s.center) return { streets: [], envParcels: [] };
      const envFeats = await arcgisQuery(GIS_MARKETS.marion.url,
        { where: `ZIPCODE='${escSql(String(q.zip))}'`,
          geometry: [s.center.lon - 0.0105, s.center.lat - 0.008, s.center.lon + 0.0105, s.center.lat + 0.008].join(','),
          geometryType: 'esriGeometryEnvelope', inSR: '4326', spatialRel: 'esriSpatialRelIntersects',
          outFields: 'STATEPARCELNUMBER,PARCEL_C,STNUMBER,PRE_DIR,STREET_NAME,SUFFIX,SUF_DIR,CITY,ZIPCODE,PROPERTY_SUB_CLASS_DESCRIPTION,ASSESSORYEAR_TOTALAV,ASSESSORYEAR_IMPTOTAL,ACREAGE,ESTSQFT,NEIGHBORHOOD', returnGeometry: 'false',
          orderByFields: 'OBJECTID ASC', resultRecordCount: '300' }, fetchFn).catch(() => []);
      const streetCounts = new Map();
      const envParcels = [];
      for (const f of envFeats || []) {
        const a = f.attributes || {}, name = clean(a.STREET_NAME), suf = clean(a.SUFFIX);
        envParcels.push(Object.assign({}, GIS_MARKETS.marion.parse(a), { state: 'IN', county: 'Marion' }));
        if (!name || name.toUpperCase() === String(ps.name.join(' ')).toUpperCase()) continue;
        const k = name.toUpperCase() + ' ' + (suf || '');
        streetCounts.set(k, (streetCounts.get(k) || 0) + 1);
      }
      return { streets: [...streetCounts.entries()]
        .sort((x, y) => (y[1] - x[1]) || x[0].localeCompare(y[0])).slice(0, 6).map(x => x[0].trim()), envParcels };
    }).catch(() => ({ streets: [], envParcels: [] })) : Promise.resolve({ streets: [], envParcels: [] });
  } else {
    basePromise = gisEvidence(q, fetchFn).catch(() => null);
    nearStreetsPromise = Promise.resolve({ streets: [], envParcels: [] });
  }

  const yearResults = await Promise.all(years.map(year => inSdfSearch({
    Year: String(year), County: isMarion ? '49' : '',
    ParcelNumber: '', ParcelAddress: streetQ, ZipCode: q.zip || '',
    ValidforTrending: 'Selected', PropertyClass: 'Selected' }, fetchFn)));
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
  const nearRes = await nearStreetsPromise;
  const nearStreets = (nearRes && nearRes.streets) || [];
  const envParcels = (nearRes && nearRes.envParcels) || [];
  if (nearStreets.length) {
    const ingestNear = (results) => {
      for (const d of results) {
        for (const r of (d && d.data) || []) {
          const price = num(String(r.salesPrice || '').replace(/,/g, ''));
          const date = validSaleDate(r.saleDate);
          if (!(price > 5000) || price > 2000000 || !date || seenSdf.has(r.sdF_ID)) continue;
          if (num(String(r.avImprovement || '').replace(/,/g, '')) === 0 && String(r.propertyClassCode || '') === '500') continue;
          seenSdf.add(r.sdF_ID);
          anchors.push({ address: clean(String(r.parcelAddress || '').replace(/,,/g, ',')) || (q.street + ', IN'),
            amount: price, date, beds: null, baths: null, sqft: null, yearBuilt: null,
            propertyType: clean(r.propertyClassCode), distance: null, sold: true, soldStatus: 'recorded sale',
            source: 'Indiana DLGF Gateway Sales Disclosure (official SDF, neighboring street)',
            sourceRef: 'SDF ' + r.sdF_ID + ' parcel ' + r.parcelNumber, apn: clean(r.parcelNumber) });
        }
      }
    };
    const runSdfBatch = async (jobs) => {
      const out = [];
      for (let i = 0; i < jobs.length; i += 6) {
        const part = await Promise.all(jobs.slice(i, i + 6).map(j => inSdfSearch(j, fetchFn).catch(() => null)));
        out.push(...part);
      }
      return out;
    };
    for (const year of [2026, 2025, 2024]) {
      const yJobs = nearStreets.map(stName => ({ Year: String(year), County: '49', ParcelNumber: '',
        ParcelAddress: stName, ZipCode: q.zip, ValidforTrending: 'Selected', PropertyClass: 'Selected' }));
      ingestNear(await runSdfBatch(yJobs));
      if (anchors.length >= 15) break;
    }
  }
  anchors.sort(anchorTie); /* Dec24: SDF page order must never decide the set */
  const base = await basePromise;
  return { adapter: 'in-dlgf-sdf', county: base ? base.county : null,
    source: 'Indiana DLGF Gateway Sales Disclosure + Marion GIS', subjectFacts: base ? base.subjectFacts : null, anchors,
    _envParcels: envParcels,
    reason: anchors.length ? null : 'Indiana SDF returned no priced nearby sales for this street/ZIP — Screen' };
}
/* AL: Jefferson CAPture deed detail for nearby GIS parcels. */
async function alEvidence(q, fetchFn) {
  const base = await gisEvidence(q, fetchFn).catch(() => null);
  const anchors = [];
  let alCenterForSubject = null;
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
    alCenterForSubject = alCenter;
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
        { _dist: alCenter ? milesBetween(alCenter, centroidOf(f.geometry)) : null }, parcelLatLng(f.geometry)))
      .filter(r => r.apn && r.address && ps.name.every(t => r.address.toUpperCase().includes(t)) &&
        (!ps.suffix || r.address.toUpperCase().split(/[^A-Z0-9]+/).includes(ps.suffix)) &&
        !(ps.dir && _oppDir[ps.dir] && r.address.toUpperCase().split(/[^A-Z0-9]+/).includes(_oppDir[ps.dir]) &&
          !r.address.toUpperCase().split(/[^A-Z0-9]+/).includes(ps.dir)) &&
        !countyLegal.exactMatch(r, ps, Object.assign({}, q, { zip: '' })));
    let envCands = [];
    if (alCenter) {
      /* Dec 27 Birmingham 1309 1st Ct W: this envelope holds well over
         500 parcels, and the first 500 are an arbitrary OBJECTID slice
         (industrial parcels, not the nearest houses). Nearby recorded
         sales such as 1321 2nd Ave W never entered the candidate set,
         so best3 stayed at one comp. Page the envelope, then the
         nearest-first sort below still keeps 36 deed checks. */
      const envFeats = [];
      for (let offset = 0; offset < 7000; offset += 500) {
        const page = await arcgisQuery(GIS_MARKETS.jefferson.url,
          { where: '1=1', geometry: [alCenter.lon - 0.017, alCenter.lat - 0.0145, alCenter.lon + 0.017, alCenter.lat + 0.0145].join(','),
            geometryType: 'esriGeometryEnvelope', inSR: '4326', spatialRel: 'esriSpatialRelIntersects',
            outFields: GIS_MARKETS.jefferson.outFields, returnGeometry: 'true', outSR: '4326',
            resultRecordCount: '500', resultOffset: String(offset), orderByFields: 'OBJECTID ASC' }, fetchFn);
        envFeats.push(...(page || []));
        if (!page || page.length < 500) break;
      }
      envCands = envFeats.map(f => Object.assign(GIS_MARKETS.jefferson.parse(f.attributes || {}),
          { _dist: milesBetween(alCenter, centroidOf(f.geometry)) }, parcelLatLng(f.geometry)))
        .filter(r => r.apn && r.address && /^\d+\s/.test(r.address) && r._dist != null &&
          r._dist > 0.01 && r._dist <= 1 &&
          !countyLegal.exactMatch(r, ps, Object.assign({}, q, { zip: '' })));
    }
    const _seenApn = new Set(), cands = [];
    const _nonRes = r => (/vacant/i.test(String(r.propertyType || '')) || r.buildings === 0 ||
        (r.propertyType && !/^(R|RES|SINGLE|MANUFACTURED)/i.test(String(r.propertyType).trim()))) ? 1 : 0;
    const _rank = (x, y) => (_nonRes(x) - _nonRes(y)) ||
        ((x._dist == null ? 99 : x._dist) - (y._dist == null ? 99 : y._dist)) ||
        String(x.address).localeCompare(String(y.address));
    /* Dec 28: prioritize improved residential parcels and scan up to 168
       nearest houses so recent neighborhood sales beyond 0.09 mi enter
       the pool without relying on stale 2017 deeds. */
    for (const r of streetCands.concat(envCands).sort(_rank)) {
      if (_seenApn.has(String(r.apn))) continue;
      _seenApn.add(String(r.apn)); cands.push(r);
      if (cands.length >= 168) break;
    }
    for (const r of streetCands.slice().sort(_rank)) {
      if (_seenApn.has(String(r.apn))) continue;
      _seenApn.add(String(r.apn)); cands.push(r);
    }
    for (let i = 0; i < cands.length; i += 24) {
      const batch = await Promise.all(cands.slice(i, i + 24).map(async r => {
        const d = await fetchJson('https://jeffersonexpress.capturecama.com/GetDeedDetail',
          { method: 'POST', headers: { 'Content-Type': 'application/json', 'Referring-Page': 'https://eringcapture.jccal.org/propsearch' },
            body: JSON.stringify({ tenantUrl: 'eringcapture.jccal.org', expressUrl: 'https://jeffersonexpress.capturecama.com', reserved: '', parcelno: r.apn }) }, fetchFn, 7000);
        const deeds = Array.isArray(d) ? d : [];
        const _sameParty = x => {
          const g1 = clean(x.Grantor), g2 = clean(x.Grantee);
          return !!(g1 && g2 && g1.toLowerCase() === g2.toLowerCase());
        };
        const best = deeds.filter(x => num(x.SalePrice) > 5000 && validSaleDate(x.SaleDate) && !_sameParty(x))
          .sort((a, b) => String(b.SaleDate).localeCompare(String(a.SaleDate)) || ((Number(b.SalePrice) || 0) - (Number(a.SalePrice) || 0)) || String(a.InstrNum || '').localeCompare(String(b.InstrNum || '')))[0];
        return best ? { r, best } : null;
      }));
      for (const x of batch.filter(Boolean)) {
        anchors.push({ address: x.r.address + ', ' + (x.r.city || q.city || 'Birmingham') + ', AL ' + (x.r.zip || q.zip || ''),
          amount: num(x.best.SalePrice), date: validSaleDate(x.best.SaleDate), beds: null, baths: null, sqft: null,
          yearBuilt: null, propertyType: x.r.propertyType, owner: clean(x.best.Grantee) || x.r.owner || null, seller: clean(x.best.Grantor) || null,
          subdivision: x.r.subdivision, neighborhood: x.r.neighborhood,
          buildings: x.r.buildings, lotAcres: x.r.lotAcres, legal: x.r.legal,
          distance: x.r._dist != null ? x.r._dist : null,
          latitude: x.r.latitude != null ? x.r.latitude : null,
          longitude: x.r.longitude != null ? x.r.longitude : null,
          distanceSource: x.r._dist != null ? 'Jefferson County GIS parcel geometry' : null,
          sold: true, soldStatus: 'recorded sale',
          source: 'Jefferson County AL CAPture assessor deed record',
          sourceRef: 'parcel ' + x.r.apn + (x.best.InstrNum ? ' instrument ' + x.best.InstrNum : ''), apn: x.r.apn });
      }
      if (anchors.filter(a => a.date >= '2023-01-01').length >= 36 || anchors.length >= 80) break;
    }
  }
  /* Drop multi-parcel bulk transfers (same recorded deed instrument across >=2 distinct parcels). */
  const _instrCnt = new Map();
  for (const a of anchors) {
    const m = String(a.sourceRef || '').match(/instrument\s+(\S+)/i);
    if (m) _instrCnt.set(m[1], (_instrCnt.get(m[1]) || 0) + 1);
  }
  for (let i = anchors.length - 1; i >= 0; i--) {
    const m = String(anchors[i].sourceRef || '').match(/instrument\s+(\S+)/i);
    if (m && (_instrCnt.get(m[1]) || 0) >= 2) anchors.splice(i, 1);
  }
  anchors.sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')) || ((a.distance == null ? 99 : a.distance) - (b.distance == null ? 99 : b.distance)) || anchorTie(a, b));
  if (anchors.length > 48) anchors.length = 48;
  if (base && base.subjectFacts && alCenterForSubject) Object.assign(base.subjectFacts, parcelLatLngOf(alCenterForSubject));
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
async function pittEnrich(records, fetchFn, subjectFacts) {
  /* Dec 28: the 100-parcel building-table cap used query order, then a
     nearest-only order. Nearest-only filled the cap with older close
     sales and left recent similar-size sales, such as 307 Hickory,
     without county beds and baths. Spend the same cap with the
     existing enrich priority: recent, subject-fit, then distance.
     Thresholds unchanged. */
  const pairs = records.map((r, i) => [r, i]);
  const ranked = prioritizeEnrichCandidates(pairs, pairs.length, Date.now(), subjectFacts).map(p => p[0]);
  const nums = [...new Set(ranked.map(r => String(r.parcelNum || '').trim()).filter(Boolean))].slice(0, 100);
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
  const idx = prioritizeEnrichCandidates(out.map((r, i) => [r, i]).filter(([r]) => r.apn), 48, null, subjectFacts); /* include same-street sales appended after the nearest envelope sales */
  let missed = 0;
  /* p0-23: batch 8 at a time so CAPture does not throttle 48 concurrent POSTs and drop yearBuilt on 2025 new-builds (Birmingham $177K vs $74,323). */
  for (let off = 0; off < idx.length; off += 8) {
    await Promise.all(idx.slice(off, off + 8).map(async ([r, j]) => {
      const body = { method: 'POST', headers: { 'Content-Type': 'application/json', 'Referring-Page': 'https://eringcapture.jccal.org/propsearch' },
          body: JSON.stringify({ tenantUrl: 'https://eringcapture.jccal.org', expressUrl: 'https://jeffersonexpress.capturecama.com', reserved: '', parcelno: r.apn, recordyear: 2026 }) };
      let d = await fetchJson('https://jeffersonexpress.capturecama.com/GetBldgDetail', body, fetchFn, 8000);
      if (!Array.isArray(d)) d = await fetchJson('https://jeffersonexpress.capturecama.com/GetBldgDetail', body, fetchFn, 8000);
      if (!Array.isArray(d)) { missed++; return; }
      const b = d[0] || null;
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
  }
  if (missed > 0) {
    /* p0-23 all-or-nothing rule: if ANY CAPture fetch fails after retries, return the exact un-enriched records slice so partial runs are deterministic, never cached, and never approved. */
    const unenriched = records.slice();
    unenriched._paoPartial = true;
    return unenriched;
  }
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
async function fetchMarionPrc(parcel7, fetchFn, maxTries, deadlineAt) {
  const url = 'https://maps.indy.gov/AssessorPropertyCards.Reports.Service/Service.svc/PropertyCard/' + parcel7;
  const tries = maxTries || 2;
  for (let i = 1; i <= tries; i++) {
    if (deadlineAt && deadlineAt - Date.now() < 600) return null;
    const rem = deadlineAt ? Math.max(1000, Math.min(2500, deadlineAt - Date.now() - 250)) : 2500;
    const buf = await fetchBuffer(url, fetchFn, rem);
    if (buf && buf.length > 1000) return buf;
    if (i < tries) await new Promise(res => setTimeout(res, 120 * i));
  }
  return null;
}
async function marionPrcEnrich(records, q, fetchFn, subjectFacts, deadlineAt, preParcels) {
  const out = records.slice();
  if (out.length === 1 && out[0] && out[0].parcel7 && !/vacant/i.test(String(out[0].propertyType || ''))) {
    const r = out[0];
    const buf = await fetchMarionPrc(r.parcel7, fetchFn, 4, deadlineAt);
    const prc = buf ? parseMarionPrc(buf, r.apn, r.parcel7) : null;
    if (!prc) out._paoPartial = true;
    if (prc) {
      const parcel = Object.assign({}, r, prc);
      let rec = enrich.enrichRecord(r, parcel, 'Marion County IN assessor PRC (CAMA) + GIS parcel', 'apn');
      if (prc._bathConflict) rec.enrichmentConflicts = (rec.enrichmentConflicts || []).concat([{ field: 'baths', note: prc._bathConflict }]);
      out[0] = rec;
    }
    return out;
  }
  const fmtStateParcel = (apn) => {
    const d = String(apn || '').replace(/[^0-9]/g, '');
    return d.length === 18 ? d.replace(/^(\d{2})(\d{2})(\d{2})(\d{3})(\d{3})(\d{3})(\d{3})$/, '$1-$2-$3-$4-$5.$6-$7') : null;
  };
  const candPairs = prioritizeEnrichCandidates(out.map((r, j) => [r, j]).filter(([r]) => !/vacant/i.test(String(r.propertyType || ''))), 4, null, subjectFacts)
    .sort((a, b) => String(b[0].date || '').localeCompare(String(a[0].date || '')) || ((a[0].amount || 0) - (b[0].amount || 0)) || String(a[0].apn || '').localeCompare(String(b[0].apn || '')) || String(a[0].address || '').localeCompare(String(b[0].address || '')));
  const parcels = Array.isArray(preParcels) ? preParcels.slice() : [];
  const haveApns = new Set(parcels.map(p => String(p.apn || '').replace(/[^0-9]/g, '')).filter(Boolean));
  const missingStateParcels = [...new Set(candPairs
    .filter(([r]) => !haveApns.has(String(r.apn || '').replace(/[^0-9]/g, '')))
    .map(([r]) => fmtStateParcel(r.apn)).filter(Boolean))];
  /* Start gis.indy.gov lookup for missing comp APNs immediately while we enrich
     any candidates already in preParcels via maps.indy.gov (different hosts). */
  const missingPromise = missingStateParcels.length
    ? arcgisQuery(GIS_MARKETS.marion.url,
        { where: `STATEPARCELNUMBER IN (${missingStateParcels.map(p => `'${escSql(p)}'`).join(',')})`,
          outFields: GIS_MARKETS.marion.outFields, returnGeometry: 'false', resultRecordCount: '50' }, fetchFn, 4500, 2000).catch(() => [])
    : Promise.resolve([]);
  const preDoneIdx = new Set();
  let marionPartial = false;
  if (missingStateParcels.length && parcels.length) {
    for (const [r, j] of candPairs) {
      if (deadlineAt && deadlineAt - Date.now() < 600) { marionPartial = true; break; }
      const m = enrich.matchParcel(r, parcels, { state: 'IN', county: 'Marion', city: q.city, zip: q.zip });
      if (!m.parcel || !m.parcel.parcel7 || /vacant/i.test(String(m.parcel.propertyType || r.propertyType || ''))) continue;
      preDoneIdx.add(j);
      const buf = await fetchMarionPrc(m.parcel.parcel7, fetchFn, 2, deadlineAt);
      const prc = buf ? parseMarionPrc(buf, m.parcel.apn, m.parcel.parcel7) : null;
      if (prc) {
        const merged = Object.assign({}, m.parcel, prc);
        let rec = enrich.enrichRecord(r, merged, 'Marion County IN assessor PRC (CAMA) + GIS parcel', m.method);
        if (prc._bathConflict) rec.enrichmentConflicts = (rec.enrichmentConflicts || []).concat([{ field: 'baths', note: prc._bathConflict }]);
        out[j] = rec;
      } else {
        marionPartial = true;
        out[j] = enrich.enrichRecord(r, m.parcel, 'Marion County IN GIS assessor parcel', m.method);
      }
    }
  }
  const missingFeats = await missingPromise;
  for (const f of missingFeats) parcels.push(Object.assign({}, GIS_MARKETS.marion.parse(f.attributes || {}), { state: 'IN', county: 'Marion' }));
  if (!parcels.length) {
    const ps = countyLegal.parseStreet(q.street);
    const cores = [...new Set([ps.core].concat(candPairs.map(([r]) =>
      countyLegal.parseStreet(String(r.address || '').split(',')[0]).core)).filter(Boolean))].slice(0, 8);
    const feats = await arcgisQuery(GIS_MARKETS.marion.url,
      { where: `(${cores.map(c => `UPPER(STREET_NAME) LIKE '${escSql(c)}%'`).join(' OR ')}) AND ZIPCODE='${escSql(String(q.zip || ''))}'`,
        outFields: GIS_MARKETS.marion.outFields, returnGeometry: 'false', resultRecordCount: '500' }, fetchFn, 6000, 4000);
    for (const f of feats) parcels.push(Object.assign({}, GIS_MARKETS.marion.parse(f.attributes || {}), { state: 'IN', county: 'Marion' }));
  }
  const jobs = [];
  for (const [r, j] of candPairs) {
    if (preDoneIdx.has(j)) continue;
    const m = enrich.matchParcel(r, parcels, { state: 'IN', county: 'Marion', city: q.city, zip: q.zip });
    if (m.parcel && m.parcel.parcel7 && !/vacant/i.test(String(m.parcel.propertyType || r.propertyType || ''))) jobs.push([r, j, m]);
  }
  /* maps.indy.gov (IIS ARR / NetScaler) returns HTTP 400 on concurrent
     PropertyCard bursts; sequential (1 at a time) succeeds reliably (~1.2s/call). */
  const isSingle = jobs.length === 1;
  for (let i = 0; i < jobs.length; i += 1) {
    if (deadlineAt && deadlineAt - Date.now() < 600) { marionPartial = true; break; }
    const [r, j, m] = jobs[i];
    const buf = await fetchMarionPrc(m.parcel.parcel7, fetchFn, isSingle ? 2 : 2, deadlineAt);
    const prc = buf ? parseMarionPrc(buf, r.apn, m.parcel.parcel7) : null;
    if (!prc) marionPartial = true;
    const parcel = Object.assign({}, m.parcel, prc || {});
    let rec = enrich.enrichRecord(r, parcel, 'Marion County IN assessor PRC (CAMA) + GIS parcel', m.method);
    if (prc && prc._bathConflict) rec.enrichmentConflicts = (rec.enrichmentConflicts || []).concat([{ field: 'baths', note: prc._bathConflict }]);
    out[j] = rec;
  }
  if (marionPartial) {
    /* p0-23 all-or-nothing rule: if ANY comp PRC fetch fails after bounded retries, return the exact un-enriched records slice so every partial cold run produces the identical deterministic result, never cached and never approved. */
    const unenriched = records.slice();
    unenriched._paoPartial = true;
    return unenriched;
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
  if (subjectFacts && subjFeat) Object.assign(subjectFacts, parcelLatLng(subjFeat.geometry));
  if (!center && q.street) center = await censusGeocode(
    q.street + (q.city ? ', ' + q.city : '') + ', NC' + (q.zip ? ' ' + q.zip : ''), fetchFn).catch(() => null);
  if (center) {
    const near = await arcgisQueryPages(url, { where: 'SALEPRICE>5000',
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
        sourceRef: 'parcel ' + (r.apn || ''), apn: r.apn,
        ...parcelLatLng(f.geometry) }); }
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
  const runAnchorBranch = async (enrichedSubject) => {
    const sf = enrichedSubject || r.subjectFacts;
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
    else if (r.adapter === 'in-dlgf-sdf') anchors = await marionPrcEnrich(anchors, q, fetchFn, sf, Math.min(deadlineAt - 4000, Date.now() + 5500), r._envParcels);
    else if (r.adapter === 'al-jefferson-capture') anchors = await jeffersonCaptureEnrich(stampSameRecord(anchors, r.source), fetchFn, r.subjectFacts);
    else if (r.adapter === 'pitt-gis' || r.adapter === 'pitt-gis+ncpts-merge') anchors = await pittEnrich(anchors, fetchFn, r.subjectFacts);
    else if (anchors.length) anchors = stampSameRecord(anchors, r.source);
    if (anchors && anchors._paoPartial) partial = true;
    return anchors;
  };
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
      if (!(subjectFacts.beds > 0 && subjectFacts.sqft > 0)) {
        const subj = Object.assign({ address: q.street + (q.city ? ', ' + q.city : '') + ', IN ' + (q.zip || '') }, subjectFacts);
        const arr1 = await marionPrcEnrich([subj], q, fetchFn, null, deadlineAt);
        subjectFacts = arr1[0];
        if (arr1 && arr1._paoPartial) partial = true;
      }
    } else if (subjectFacts && r.adapter === 'al-jefferson-capture') {
      const subj = Object.assign({ address: q.street + (q.city ? ', ' + q.city : '') + ', AL ' + (q.zip || '') }, subjectFacts);
      subjectFacts = (await jeffersonCaptureEnrich([subj], fetchFn))[0];
    } else if (subjectFacts && !(subjectFacts.beds > 0 && subjectFacts.baths > 0) && (r.adapter === 'pitt-gis' || r.adapter === 'pitt-gis+ncpts-merge')) {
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
     starving subject PAO/PRC into partial/null beds.
     Dec 28: start the anchor branch immediately so a hung subject
     PAO/PRC does not serialize a second hung enrichment. Await
     subject first, then anchors. Anchor priority uses the core
     subject facts already in hand, same as the parallel original. */
  let subjectFacts, anchors0;
  if (r.adapter === 'in-dlgf-sdf') {
    /* p0-23: maps.indy.gov returns HTTP 400 on concurrent PRC requests — finish subject PRC before starting anchor PRC. */
    subjectFacts = await bounded(subjectBranch, r.subjectFacts || null);
    if (r._subjectPrcPartial && !(subjectFacts && subjectFacts.beds > 0 && subjectFacts.sqft > 0)) partial = true;
    anchors0 = await bounded(runAnchorBranch(subjectFacts || r.subjectFacts), r.anchors || []);
    if (partial) {
      /* All-or-nothing: if subject OR any comp PRC failed, use the exact un-enriched anchor set so every partial run is 100% identical. */
      anchors0 = (r.anchors || []).slice();
    }
  } else {
    const anchorPromise = runAnchorBranch(r.subjectFacts);
    subjectFacts = await bounded(subjectBranch, r.subjectFacts || null);
    anchors0 = await bounded(anchorPromise, r.anchors || []);
  }
  const anchors = await bounded(fillExactDistances(anchors0, subjectFacts, q, fetchFn), anchors0);
  return Object.assign({}, r, { anchors, subjectFacts, enrichmentPartial: partial || undefined });
}



/* ===== Montgomery County OH (Dayton) — Auditor GIS + mcrealestate.org CAMA =====
   gis.mcohio.org AUDGIS_B1/MapServer/7 gives exact parcel polygon + TAXPINNO in <1s.
   mcrealestate.org PROFILEALL Datalet gives official Auditor CAMA specs (beds, full/half
   baths, sqft, year built, 100% appraised total) and full recorded sales history. */
function parseMcDatalet(html, pin) {
  if (!html || html.length < 2000) return null;
  const txt = String(html)
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ');
  const rms = txt.match(/Total Rms\/Bedrms\/Baths\/Half Baths\s+(\d+)\/(\d+)\/(\d+)\/(\d+)/i);
  const sf = txt.match(/Square Feet of Living Area\s+([\d,]+)/i);
  const yr = txt.match(/Year Built\s+(\d{4})/i);
  const style = txt.match(/Building Style\s+([A-Z0-9 \-]+?)\s+Number of Stories/i);
  const owner = txt.match(/Owner Name\s+([A-Z0-9 ,.&'\-]+?)\s+Mailing Name/i);
  const nbhd = txt.match(/NBHD CODE:\s*([A-Z0-9]+)/i);
  const apprM = txt.match(/Total\s+([\d,]+)\s+([\d,]+)\s+Building/i);
  const beds = rms ? parseInt(rms[2], 10) : null;
  const baths = rms ? (parseInt(rms[3], 10) + parseInt(rms[4], 10) * 0.5) : null;
  const sqft = sf ? parseInt(sf[1].replace(/,/g, ''), 10) : null;
  const yearBuilt = yr ? parseInt(yr[1], 10) : null;
  const appraisedValue = apprM ? parseInt(apprM[2].replace(/,/g, ''), 10) : null;
  const months = { JAN:'01', FEB:'02', MAR:'03', APR:'04', MAY:'05', JUN:'06', JUL:'07', AUG:'08', SEP:'09', OCT:'10', NOV:'11', DEC:'12' };
  const sales = [];
  for (const m of txt.matchAll(/(\d{2})-([A-Z]{3})-(\d{2})\s+\$([\d,]+)(?:\s+([0-9A-Z]{6,20}))?/g)) {
    const yy = parseInt(m[3], 10);
    const yyyy = yy >= 30 ? 1900 + yy : 2000 + yy;
    const mm = months[m[2]];
    const price = parseInt(m[4].replace(/,/g, ''), 10);
    if (mm && price > 5000) sales.push({ date: `${yyyy}-${mm}-${m[1]}`, price, deedRef: m[5] || '' });
  }
  sales.sort((a, b) => b.date.localeCompare(a.date));
  return {
    apn: pin,
    beds: beds > 0 ? beds : null,
    baths: baths > 0 ? baths : null,
    sqft: sqft > 0 ? sqft : null,
    yearBuilt: yearBuilt > 1700 ? yearBuilt : null,
    appraisedValue: appraisedValue > 0 ? appraisedValue : null,
    propertyType: style ? clean(style[1]) : null,
    owner: owner ? clean(owner[1]) : null,
    neighborhood: nbhd ? clean(nbhd[1]) : null,
    latestSale: sales[0] || null,
  };
}
async function fetchMcDatalet(pin, fetchFn, timeoutMs) {
  const url = 'https://www.mcrealestate.org/Datalets/Datalet.aspx?mode=PROFILEALL&UseSearch=no&pin=' + encodeURIComponent(pin);
  const f = fetchFn || globalThis.fetch;
  if (typeof f !== 'function') return null;
  const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
  const t = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs || 5500) : null;
  try {
    const r = await f(url, Object.assign({ headers: { 'User-Agent': 'Mozilla/5.0 (compatible; CommandCenter/1.0)' } }, ctrl ? { signal: ctrl.signal } : {}));
    if (!r || !r.ok) return null;
    const html = await r.text();
    return parseMcDatalet(html, pin);
  } catch { return null; } finally { if (t) clearTimeout(t); }
}
function parseMcInt(v) {
  if (v == null || v === '') return null;
  const n = parseInt(String(v).replace(/[^\d]/g, ''), 10);
  return n > 0 ? n : null;
}
function parseMcDate(s) {
  const m = String(s || '').trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (!m) return null;
  const mm = m[1].padStart(2, '0'), dd = m[2].padStart(2, '0'), yyyy = m[3];
  const yr = parseInt(yyyy, 10);
  if (yr < 1900 || yr > 2100) return null;
  return `${yyyy}-${mm}-${dd}`;
}
function mcLucInfo(luc, cls, style) {
  const code = parseInt(String(luc || '').replace(/[^\d]/g, ''), 10) || 0;
  if (code >= 520 && code <= 529) return { propertyType: 'Res-Two Family', units: 2, manufactured: false };
  if (code >= 530 && code <= 539) return { propertyType: 'Res-Three Family', units: 3, manufactured: false };
  if (code >= 550 && code <= 559) return { propertyType: 'Res-Condo', units: 1, manufactured: false };
  if (code === 519 || /mobile|manufact/i.test(String(style || ''))) {
    return { propertyType: 'Res-Manufactured' + (style ? ' (' + style + ')' : ''), units: 1, manufactured: true };
  }
  if ((code >= 510 && code <= 518) || String(cls || '').toUpperCase() === 'R') {
    return { propertyType: 'Res-Single Family' + (style ? ' (' + style + ')' : ''), units: 1, manufactured: code >= 510 && code <= 518 ? false : null };
  }
  return { propertyType: style || (luc ? 'LUC ' + luc : null), units: null };
}

/* Dec 27 2026: Montgomery nearby sales were capped at the first 200 GIS rows,
   and then at the nearest 40. That left the one-mile envelope incomplete.
   Page until the layer stops, and keep every sale already inside the existing
   distance filter. Does not change validation thresholds. */
/* dayton-fix: limit in-process concurrency to gis.mcohio.org so burst traffic
   (concurrent runs / parallel suites) does not stampede the county server into
   slow responses, while always honoring the caller's remaining deadline. */
const _mcGisLimit = { active: 0, max: 4, queue: [] };
const _mcGisInFlight = new Map();
function fetchMcGisCoalesced(url, fetchFn, timeoutMs, deadlineAt) {
  /* Single-flight coalescing for concurrent identical GETs (never persists past in-flight). */
  if (fetchFn) return withMcGisSlot(deadlineAt, () => fetchJson(url, null, fetchFn, timeoutMs));
  const hit = _mcGisInFlight.get(url);
  if (hit) return hit;
  const p = withMcGisSlot(deadlineAt, () => fetchJson(url, null, null, timeoutMs))
    .finally(() => { if (_mcGisInFlight.get(url) === p) _mcGisInFlight.delete(url); });
  _mcGisInFlight.set(url, p);
  return p;
}
async function withMcGisSlot(deadlineAt, fn) {
  if (_mcGisLimit.active >= _mcGisLimit.max) {
    const ok = await new Promise((resolve) => {
      const rem = Math.max(0, deadlineAt - Date.now() - 800);
      if (rem <= 0) return resolve(false);
      const item = { resolve: null, timer: null };
      item.timer = setTimeout(() => {
        const i = _mcGisLimit.queue.indexOf(item);
        if (i >= 0) _mcGisLimit.queue.splice(i, 1);
        resolve(false);
      }, rem);
      item.resolve = () => { clearTimeout(item.timer); resolve(true); };
      _mcGisLimit.queue.push(item);
    });
    if (!ok) return null;
  }
  _mcGisLimit.active++;
  try { return await fn(); }
  finally {
    _mcGisLimit.active--;
    const next = _mcGisLimit.queue.shift();
    if (next) next.resolve();
  }
}

async function montgomeryNearbySales(url, params, fetchFn, deadlineAt) {
  /* dayton-fix: size every Montgomery GIS page timeout to the remaining
     function budget (26s Netlify limit minus margin for mcrealestate.org
     validity checks), with one retry + backoff and host concurrency cap. */
  const all = [];
  const page = 200;
  const hardEnd = deadlineAt ? Math.min(deadlineAt - 2800, Date.now() + 18500) : (Date.now() + 15200);
  const tEnd = Math.max(Date.now() + 3000, hardEnd);
  let complete = false;
  for (let offset = 0; offset < 800 && Date.now() < tEnd; offset += page) {
    /* dayton-fix: deterministic paging order (unordered resultOffset pages can shift between calls). */
    const qs = new URLSearchParams(Object.assign({ f: 'json', orderByFields: 'SDE.mc_parcel_polygon.TAXPINNO ASC' }, params, {
      resultRecordCount: String(page),
      resultOffset: String(offset),
    })).toString();
    const rem1 = tEnd - Date.now();
    if (rem1 < 1200) break;
    const to1 = Math.min(12000, Math.max(2500, rem1 - 250));
    let d = await fetchMcGisCoalesced(url + '?' + qs, fetchFn, to1, tEnd);
    if ((!d || d.error) && (tEnd - Date.now()) > 2200) {
      await new Promise(r => setTimeout(r, 350));
      const rem2 = tEnd - Date.now();
      if (rem2 > 1400) {
        const to2 = Math.min(9500, Math.max(1800, rem2 - 200));
        d = await fetchMcGisCoalesced(url + '?' + qs, fetchFn, to2, tEnd);
      }
    }
    if (!d || d.error) { all.pageFailed = true; break; }
    const feats = d.features || [];
    all.push(...feats);
    if (!d.exceededTransferLimit || feats.length < page) { complete = true; break; }
  }
  /* dayton-fix: stopping because the time cap or the 800-row cap hit while the layer still had rows is an incomplete read, not a finished nearby set. */
  if (!complete) all.pageFailed = true;
  return all;
}

async function montgomeryOhEvidence(q, fetchFn, deadlineAt) {
  const _dl = deadlineAt || (Date.now() + 18000);
  const source = 'Montgomery County OH Auditor GIS + WEB_CAMA (gis.mcohio.org)';
  const url = 'https://gis.mcohio.org/server/rest/services/VantagePoints/AUDGIS_B1/MapServer/7/query';
  const outFields = [
    'SDE.mc_parcel_polygon.TAXPINNO', 'SDE.mc_parcel_polygon.LOC_NBR', 'SDE.mc_parcel_polygon.LOC_DIR',
    'SDE.mc_parcel_polygon.LOC_STREET', 'SDE.mc_parcel_polygon.LOC_SUFFIX', 'SDE.mc_parcel_polygon.LOC_ZIP',
    'SDE.mc_parcel_polygon.ACREAGE',
    'SDE.WEB_CAMA.DWEL_RMBED', 'SDE.WEB_CAMA.DWEL_FIXBATH', 'SDE.WEB_CAMA.DWEL_FIXHALF',
    'SDE.WEB_CAMA.DWEL_SFLA', 'SDE.WEB_CAMA.DWEL_YRBLT', 'SDE.WEB_CAMA.DWEL_STYLE',
    'SDE.WEB_CAMA.APPRTOTAL', 'SDE.WEB_CAMA.NBHD', 'SDE.WEB_CAMA.OWNER_NAME1',
    'SDE.WEB_CAMA.LEGAL1', 'SDE.WEB_CAMA.CLASS', 'SDE.WEB_CAMA.LUC',
    'SDE.WEB_CAMA.SALE_DATE', 'SDE.WEB_CAMA.SALE_PRICE', 'SDE.WEB_CAMA.SALE_CONVNUM', 'SDE.WEB_CAMA.SALE_OLDOWN'
  ].join(',');
  const ps = countyLegal.parseStreet(q.street);
  const numInt = parseInt(ps.num, 10);
  if (!(numInt > 0) || !ps.core) {
    return { adapter: 'oh-montgomery', county: 'Montgomery County, OH', source, subjectFacts: null, anchors: [], reason: 'invalid street for Montgomery County GIS lookup' };
  }
  const mkAddr = (a) => [a['SDE.mc_parcel_polygon.LOC_NBR'], clean(a['SDE.mc_parcel_polygon.LOC_DIR']), clean(a['SDE.mc_parcel_polygon.LOC_STREET']), clean(a['SDE.mc_parcel_polygon.LOC_SUFFIX'])].filter(Boolean).join(' ').trim();
  const _subjTo1 = Math.min(10000, Math.max(3000, _dl - Date.now() - 5000));
  const _subjTo2 = Math.min(7500, Math.max(2200, _dl - Date.now() - 3500));
  const _subjQs = new URLSearchParams({
    f: 'json',
    where: `SDE.mc_parcel_polygon.LOC_NBR=${numInt} AND UPPER(SDE.mc_parcel_polygon.LOC_STREET) LIKE '%${escSql(ps.core)}%'`,
    outFields, returnGeometry: 'true', outSR: '4326', resultRecordCount: '15'
  }).toString();
  let _subjD = await fetchMcGisCoalesced(url + '?' + _subjQs, fetchFn, _subjTo1, _dl - 3000);
  if ((!_subjD || _subjD.error) && (_dl - Date.now()) > 3500) {
    await new Promise(r => setTimeout(r, 350));
    _subjD = await fetchMcGisCoalesced(url + '?' + _subjQs, fetchFn, _subjTo2, _dl - 2800);
  }
  const _subjRes = (_subjD && !_subjD.error) ? (_subjD.features || []) : null;
  const feats = _subjRes || Object.assign([], { queryFailed: true });
  const subjF = (feats || []).find(f => {
    const a = f.attributes || {};
    const addr = mkAddr(a);
    const z = clean(a['SDE.mc_parcel_polygon.LOC_ZIP']);
    const zipOk = !q.zip || !z || z.slice(0, 5) === String(q.zip).slice(0, 5);
    return zipOk && countyLegal.exactMatch({ address: addr, zip: z }, ps, Object.assign({}, q, { city: '', zip: '' }));
  }) || (feats || []).find(f => countyLegal.exactMatch({ address: mkAddr(f.attributes || {}) }, ps, Object.assign({}, q, { city: '', zip: '' }))) || null;

  if (!subjF) {
    if (feats && feats.queryFailed) {
      return { adapter: 'oh-montgomery', county: 'Montgomery County, OH', source, subjectFacts: null, anchors: [],
        sourceUnavailable: true,
        reason: 'Montgomery County OH Auditor GIS (gis.mcohio.org) did not answer (timeout/blocked/error) — source unavailable, not a missing parcel; no ARV/MAO/LAO' };
    }
    return { adapter: 'oh-montgomery', county: 'Montgomery County, OH', source, subjectFacts: null, anchors: [],
      reason: 'subject parcel not found in Montgomery County OH Auditor GIS — identity unverified, no ARV/MAO/LAO' };
  }
  const sa = subjF.attributes || {};
  const subjPin = clean(sa['SDE.mc_parcel_polygon.TAXPINNO']);
  const subjZip = clean(sa['SDE.mc_parcel_polygon.LOC_ZIP']) || q.zip || '';
  const center = centroidOf(subjF.geometry);

  const y0 = new Date().getFullYear(), y1 = y0 - 1, y2 = y0 - 2;
  const needCardFallback = !(num(sa['SDE.WEB_CAMA.DWEL_SFLA']) > 0);
  const [subjCard, envFeats] = await Promise.all([
    (needCardFallback && subjPin) ? fetchMcDatalet(subjPin, fetchFn, 5500) : Promise.resolve(null),
    center ? montgomeryNearbySales(url, {
      where: `SDE.WEB_CAMA.CLASS='R' AND SDE.WEB_CAMA.DWEL_SFLA > 0 AND (SDE.WEB_CAMA.SALE_DATE LIKE '%/${y0}' OR SDE.WEB_CAMA.SALE_DATE LIKE '%/${y1}' OR SDE.WEB_CAMA.SALE_DATE LIKE '%/${y2}')`,
      geometry: [center.lon - 0.018, center.lat - 0.014, center.lon + 0.018, center.lat + 0.014].join(','),
      geometryType: 'esriGeometryEnvelope', inSR: '4326', spatialRel: 'esriSpatialRelIntersects',
      outFields, returnGeometry: 'true', outSR: '4326', resultRecordCount: '200'
    }, fetchFn, _dl) : Promise.resolve([]),
  ]);

  const sBeds = num(sa['SDE.WEB_CAMA.DWEL_RMBED']) || (subjCard ? subjCard.beds : null);
  const sFullB = num(sa['SDE.WEB_CAMA.DWEL_FIXBATH']);
  const sHalfB = num(sa['SDE.WEB_CAMA.DWEL_FIXHALF']) || 0;
  const sBaths = sFullB != null ? (sFullB + sHalfB * 0.5) : (subjCard ? subjCard.baths : null);
  const sSqft = num(sa['SDE.WEB_CAMA.DWEL_SFLA']) || (subjCard ? subjCard.sqft : null);
  const sYrRaw = num(sa['SDE.WEB_CAMA.DWEL_YRBLT']);
  const sYr = (sYrRaw && sYrRaw > 1700) ? sYrRaw : (subjCard ? subjCard.yearBuilt : null);
  const sLuc = mcLucInfo(sa['SDE.WEB_CAMA.LUC'], sa['SDE.WEB_CAMA.CLASS'], clean(sa['SDE.WEB_CAMA.DWEL_STYLE']) || (subjCard ? subjCard.propertyType : null));

  const subjectFacts = {
    beds: sBeds > 0 ? sBeds : null,
    baths: sBaths > 0 ? sBaths : null,
    sqft: sSqft > 0 ? sSqft : null,
    yearBuilt: sYr,
    propertyType: sLuc.propertyType,
    manufactured: sLuc.manufactured != null ? sLuc.manufactured : null, units: sLuc.units, buildings: 1,
    subdivision: null,
    neighborhood: clean(sa['SDE.WEB_CAMA.NBHD']) || (subjCard ? subjCard.neighborhood : null),
    lotAcres: num(sa['SDE.mc_parcel_polygon.ACREAGE']) || null,
    apn: subjPin,
    legal: clean(sa['SDE.WEB_CAMA.LEGAL1']) || null,
    owner: clean(sa['SDE.WEB_CAMA.OWNER_NAME1']) || (subjCard ? subjCard.owner : null),
    appraisedValue: parseMcInt(sa['SDE.WEB_CAMA.APPRTOTAL']) || (subjCard ? subjCard.appraisedValue : null),
    zip: subjZip || null,
    latitude: center && center.lat != null ? center.lat : null,
    longitude: center && center.lon != null ? center.lon : null,
    _factSource: source + ' parcel ' + (subjPin || ''),
    retrievedAt: new Date().toISOString().slice(0, 10),
  };

  const candMap = new Map();
  const subjAddrKey = mkAddr(sa).toUpperCase();
  for (const f of envFeats || []) {
    const a = f.attributes || {};
    const pin = clean(a['SDE.mc_parcel_polygon.TAXPINNO']);
    const addr = mkAddr(a);
    const addrKey = addr.toUpperCase();
    if (!pin || pin === subjPin || !addr || addrKey === subjAddrKey || candMap.has(addrKey)) continue;
    const price = parseMcInt(a['SDE.WEB_CAMA.SALE_PRICE']);
    const date = parseMcDate(a['SDE.WEB_CAMA.SALE_DATE']);
    if (!(price > 5000) || !date) continue;
    const sqft = num(a['SDE.WEB_CAMA.DWEL_SFLA']);
    const beds = num(a['SDE.WEB_CAMA.DWEL_RMBED']);
    if (!(sqft > 0) && !(beds > 0)) continue;
    const dist = center ? milesBetween(center, centroidOf(f.geometry)) : null;
    if (dist == null || dist <= 0.01 || dist > 1.5) continue;
    const fb = num(a['SDE.WEB_CAMA.DWEL_FIXBATH']);
    const hb = num(a['SDE.WEB_CAMA.DWEL_FIXHALF']) || 0;
    const baths = fb != null ? (fb + hb * 0.5) : null;
    const yrRaw = num(a['SDE.WEB_CAMA.DWEL_YRBLT']);
    const lucInfo = mcLucInfo(a['SDE.WEB_CAMA.LUC'], a['SDE.WEB_CAMA.CLASS'], clean(a['SDE.WEB_CAMA.DWEL_STYLE']));
    if (subjectFacts.units === 1 && lucInfo.units && lucInfo.units !== 1) continue; /* keep SFR comps single-family */
    const convNum = clean(a['SDE.WEB_CAMA.SALE_CONVNUM']);
    const cZip = clean(a['SDE.mc_parcel_polygon.LOC_ZIP']) || subjZip;
    candMap.set(addrKey, {
      address: addr + ', ' + (q.city || 'Dayton') + ', OH' + (cZip ? ' ' + cZip : ''),
      amount: price,
      date,
      beds: beds > 0 ? beds : null,
      baths: baths > 0 ? baths : null,
      sqft: sqft > 0 ? sqft : null,
      yearBuilt: (yrRaw && yrRaw > 1700) ? yrRaw : null,
      propertyType: lucInfo.propertyType || 'Res-Single Family',
      owner: clean(a['SDE.WEB_CAMA.OWNER_NAME1']) || null,
      seller: clean(a['SDE.WEB_CAMA.SALE_OLDOWN']) || null,
      deedType: null,
      saleValidity: null,
      distance: dist,
      latitude: (centroidOf(f.geometry) || {}).lat ?? null,
      longitude: (centroidOf(f.geometry) || {}).lon ?? null,
      sold: true,
      soldStatus: 'recorded sale',
      source,
      sourceRef: 'parcel ' + pin + (convNum ? ' conv ' + convNum : ''),
      apn: pin,
    });
  }
  const anchors = [...candMap.values()].sort((a, b) => (a.distance - b.distance) || String(a.apn || '').localeCompare(String(b.apn || '')) || String(a.address || '').localeCompare(String(b.address || '')));
  /* Live Montgomery County OH Auditor sales detail (Sale Validity + Instrument Type)
     for top candidate comps so non-warranty / non-validated transfers (quitclaim,
     fiduciary, 8-NOT VALIDATED) are screened from live county records. */
  const _mcEntityRe = /\b(llc|l\.l\.c\.?|inc\.?|corp\.?|corporation|l\.?p\.?|llp|lllp|ltd\.?|limited|plc|fannie\s*mae|freddie\s*mac|hud|secretary\s*of\s+(?:housing|veterans)|veterans\s*affairs|sheriff|county\s+auditor|land\s*bank|county\s+of|city\s+of|state\s+of|housing\s+authority|bank\s+n\.?a\.?|national\s+association|mortgage\s+servicing|federal\s+national|federal\s+home\s+loan)\b/i;
  /* Verify live Sale Validity + Instrument Type for non-entity comps in the top 60
     that are either low-PPSF (which can depress the PPSF median or inject distressed
     non-warranty sales) or close same-bed T1/T2 contenders. Bounded to <=28 PINs at
     CONC=6 with a 5.5s total budget so mcrealestate.org never throttles. */
  const _mcCut12 = new Date(Date.now() - 370 * 864e5).toISOString().slice(0, 10);
  const _mcPpsf = (a) => (a.amount > 0 && a.sqft > 0) ? (a.amount / a.sqft) : 0;
  const _mcToVerify = anchors
    .filter(a => a.apn && !(_mcEntityRe.test(String(a.owner || ''))) && a.distance <= 1.05 && String(a.date || '') >= _mcCut12)
    .sort((a, b) => {
      const aT1 = (subjectFacts.beds && a.beds === subjectFacts.beds && subjectFacts.sqft && a.sqft && Math.abs(a.sqft - subjectFacts.sqft) / subjectFacts.sqft <= 0.22) ? 0 : 1;
      const bT1 = (subjectFacts.beds && b.beds === subjectFacts.beds && subjectFacts.sqft && b.sqft && Math.abs(b.sqft - subjectFacts.sqft) / subjectFacts.sqft <= 0.22) ? 0 : 1;
      if (aT1 !== bT1) return aT1 - bT1;
      const aLow = _mcPpsf(a) < 100 ? 0 : 1, bLow = _mcPpsf(b) < 100 ? 0 : 1;
      if (aLow !== bLow) return aLow - bLow;
      return (_mcPpsf(a) - _mcPpsf(b)) || (a.distance - b.distance);
    })
    .slice(0, 14); /* p0-18: cap mcrealestate.org checks to 14 comps (was 32 -> 64 HTTP calls) */
  if (_mcToVerify.length) {
    const _stripMc = (h) => String(h || '').replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ');
    const _fetchSale = async (comp) => {
      const f = fetchFn || globalThis.fetch;
      if (typeof f !== 'function') return;
      const base = 'https://www.mcrealestate.org/Datalets/Datalet.aspx?mode=SALES&UseSearch=no&pin=' + encodeURIComponent(comp.apn);
      const getTxt = async (u) => {
        const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
        const perTo = Math.min(2500, Math.max(1200, _mcDeadline - Date.now()));
        const t = ctrl ? setTimeout(() => ctrl.abort(), perTo) : null;
        try {
          const r = await f(u, Object.assign({ headers: { 'User-Agent': 'Mozilla/5.0 (compatible; CommandCenter/1.0)' } }, ctrl ? { signal: ctrl.signal } : {}));
          if (!r || !r.ok) return null;
          return await r.text();
        } catch { return null; } finally { if (t) clearTimeout(t); }
      };
      let h1 = await getTxt(base);
      if ((!h1 || h1.length < 1000) && Date.now() < _mcDeadline - 400) {
        await new Promise(r => setTimeout(r, 250));
        h1 = await getTxt(base);
      }
      if (!h1 || h1.length < 1000) return;
      let txt = _stripMc(h1);
      const cntM = txt.match(/Sale Details\s+1\s+of\s+(\d+)/i);
      const total = cntM ? parseInt(cntM[1], 10) : 1;
      if (total > 1) {
        const nextM = h1.match(/href=["']?([^"'\s>]*Datalet\.aspx[^"'\s>]*card=\d+[^"'\s>]*)["']?/i);
        const yr = new Date().getFullYear();
        const u2 = nextM
          ? ('https://www.mcrealestate.org/Datalets/' + nextM[1].replace(/^\.\.\/Datalets\//i, '').replace(/&amp;/g, '&').replace(/card=\d+/i, 'card=' + total))
          : (base + '&jur=000&taxyr=' + yr + '&card=' + total + '&item=1&State=1|1&items=1');
        const h2 = await getTxt(u2);
        if (h2 && h2.length > 1000) txt = _stripMc(h2);
      }
      const sdIdx = txt.indexOf('Sale Details');
      if (sdIdx < 0) return;
      const sd = txt.slice(sdIdx);
      const valM = sd.match(/Sale Validity\s+([0-9A-Z \-\/]+?)\s+Sale Type/i);
      const instM = sd.match(/Instrument Type\s+([A-Z0-9 \-\/]+?)\s+(?:Record Navigator|Tax Year|Actions|Data Copyright)/i);
      if (valM) comp.saleValidity = clean(valM[1]);
      if (instM) comp.deedType = clean(instM[1]);
      if (valM || instM) comp._saleChecked = true;
    };
    const WORKERS = 4;
    const _mcBudget = Math.max(2500, Math.min(5000, _dl - Date.now() - 400));
    const _mcDeadline = Date.now() + _mcBudget;
    let _mcIdx = 0;
    const _worker = async () => {
      while (_mcIdx < _mcToVerify.length && Date.now() < _mcDeadline) {
        const comp = _mcToVerify[_mcIdx++];
        await _fetchSale(comp);
      }
    };
    await Promise.race([
      Promise.all(Array.from({ length: Math.min(WORKERS, _mcToVerify.length) }, _worker)),
      new Promise(res => setTimeout(res, _mcBudget + 250))
    ]);
  }
  const nearbyIncomplete = !!(envFeats && envFeats.pageFailed);
  const validityIncomplete = _mcToVerify.some(c => !c._saleChecked);
  for (const c of _mcToVerify) delete c._saleChecked;
  const incomplete = nearbyIncomplete || validityIncomplete;
  return { adapter: 'oh-montgomery', county: 'Montgomery County, OH', source, subjectFacts, anchors,
    sourceUnavailable: incomplete ? true : undefined,
    reason: incomplete
      ? (nearbyIncomplete
        ? 'Montgomery County OH Auditor GIS nearby-sales query failed, timed out, or was incomplete — source unavailable; no ARV/MAO/LAO'
        : 'Montgomery County OH Auditor sales-detail (mcrealestate.org) did not finish for every selected comp — source unavailable; no ARV/MAO/LAO')
      : (anchors.length ? null : 'Montgomery County OH Auditor returned no recent residential sales in nearby envelope — Screen') };
}

/* Dec 28 2026: NJ MOD-IV / NJOGIS parcels carry no living area. The official
   NJ Division of Taxation SR1A sales files carry LIVING-SPACE per recorded sale.
   Statewide county shards (all 21 counties, SR1A 2020-2026 + YTD 2027) live in
   nj-sr1a-living/<county>.txt.gz. On these files the living-area value is the
   last 7 characters of the record; published positions 656-662 do not match the
   district-2001 extract. Fill sqft only from the SR1A record of the SAME sale
   (deed book/page + price) for a comp, and for the subject only when every
   stored SR1A sale of that parcel agrees on one living area. Never fills beds
   or baths (SR1A has none). Does not use the district-2001 parcel-interior
   fallback, which is not the same recorded sale. */
const _njSr1aCounty = new Map();
function njCanonParcel(apn) {
  const raw = String(apn || "").trim().toUpperCase();
  const p = raw.split("_").filter(Boolean);
  if (p.length < 3) return null;
  const norm = (x) => {
    x = String(x || "").trim();
    if (/^[0-9.]+$/.test(x)) {
      if (x.includes(".")) {
        const bits = x.split(".");
        const whole = String(parseInt(bits[0] || "0", 10));
        let frac = bits.slice(1).join("");
        /* keep suffix digits exactly: 519.01 is not 519.1, and 218.04 is not 218.40 */
        return frac ? (whole + "." + frac) : whole;
      }
      return String(parseInt(x, 10));
    }
    return x;
  };
  const parts = [p[0], ...p.slice(1).map(norm)];
  while (parts.length > 3 && /^[A-Z]+$/.test(parts[parts.length - 1])) parts.pop();
  return parts.join("_");
}
function njSr1aKey(apn) { return njCanonParcel(apn); }
function loadNjSr1aCounty(county) {
  county = String(county || "");
  if (!/^\d{2}$/.test(county)) return null;
  if (_njSr1aCounty.has(county)) return _njSr1aCounty.get(county);
  const idx = { byParcel: new Map(), byDeed: new Map() };
  try {
    const fs = require("fs");
    const path = require("path");
    const zlib = require("zlib");
    const fp = path.join(__dirname, "nj-sr1a-living", county + ".txt.gz");
    const txt = zlib.gunzipSync(fs.readFileSync(fp)).toString("utf8");
    for (const line of txt.split("\n")) {
      if (!line) continue;
      const c = line.split("|");
      if (c.length < 5) continue;
      const key = njCanonParcel(c[0]);
      const book = String(c[1] || "");
      const page = String(c[2] || "");
      const price = Math.round(Number(c[3]));
      const living = Math.round(Number(c[4]));
      const dd = String(c[5] || '').trim();
      const un = String(c[6] || '').trim().toUpperCase();
      if (!key) continue;
      const rec = { living: living >= 100 ? living : null, price, date: dd, book, page, un };
      if (!idx.byParcel.has(key)) idx.byParcel.set(key, []);
      idx.byParcel.get(key).push(rec);
      const dk = book + "/" + page + "/" + price;
      if (!idx.byDeed.has(dk)) idx.byDeed.set(dk, []);
      idx.byDeed.get(dk).push({ key, living: rec.living, un });
    }
  } catch (e) { /* missing shard: leave sqft unknown */ }
  _njSr1aCounty.set(county, idx);
  return idx;
}
function applyNjSr1aLiving(ev) {
  try {
    if (!ev || ev.adapter !== "nj-statewide-gis") return ev;
    const SRC = "NJ Division of Taxation SR1A sales file, LIVING-SPACE";
    const sf = ev.subjectFacts;
    const apn0 = (sf && sf.apn) || ((ev.anchors || []).find(a => a && a.apn) || {}).apn || "";
    const county = String(apn0).trim().slice(0, 2);
    const idx = loadNjSr1aCounty(county);
    if (sf && !(sf.sqft > 0) && sf.apn && idx) {
      const recs = idx.byParcel.get(njCanonParcel(sf.apn)) || [];
      const vals = [...new Set(recs.map(v => v && v.living).filter(v => v >= 100))];
      if (recs.length && vals.length === 1) {
        sf.sqft = vals[0];
        sf.sqftBasis = SRC + " (all " + recs.length + " recorded sale(s) of this parcel with living area agree)";
      }
    }
    for (const a of ev.anchors || []) {
      if (!a || a.sqft > 0) continue;
      const m = String(a.sourceRef || "").match(/deed\s+0*(\d+)\/0*(\d+)/i);
      if (!m) continue;
      const book = String(parseInt(m[1], 10));
      const page = String(parseInt(m[2], 10));
      const price = Math.round(Number(a.amount));
      const compCounty = String(a.apn || "").trim().slice(0, 2) || county;
      const compIdx = loadNjSr1aCounty(compCounty);
      const hits = (compIdx && compIdx.byDeed.get(book + "/" + page + "/" + price)) || [];
      if (!hits.length) continue;
      const parcel = a.apn ? njCanonParcel(a.apn) : null;
      const same = parcel ? hits.filter(h => h.key === parcel) : [];
      const use = same.length ? same : hits;
      const vals = [...new Set(use.map(h => h.living).filter(v => v >= 100))];
      const parcels = new Set(use.map(h => h.key));
      if (vals.length === 1 && (same.length || parcels.size === 1)) {
        a.sqft = vals[0];
        a.sqftDefinition = SRC + ", same deed " + m[1] + "/" + m[2];
      }
    }
    const iso = (dd) => {
      const t = String(dd || '');
      if (!/^\d{6}$/.test(t)) return null;
      const yy = parseInt(t.slice(0, 2), 10);
      const yyyy = yy >= 50 ? 1900 + yy : 2000 + yy;
      return yyyy + '-' + t.slice(2, 4) + '-' + t.slice(4, 6);
    };
    const kept = [];
    for (const a of ev.anchors || []) {
      if (!a || !a.apn) { kept.push(a); continue; }
      const compIdx = loadNjSr1aCounty(String(a.apn).trim().slice(0, 2));
      const recs = (compIdx && compIdx.byParcel.get(njCanonParcel(a.apn))) || [];
      if (!recs.length) { kept.push(a); continue; }
      const usable = recs.filter(x => x && x.un === 'U' && x.price > 5000 && iso(x.date));
      const gisDate = a.date ? String(a.date).slice(0, 10) : '';
      const gisMatch = recs.filter(x => x && Math.round(Number(x.price)) === Math.round(Number(a.amount)));
      const gisNonUsable = gisMatch.length > 0 && gisMatch.every(x => x.un === 'N');
      let best = null;
      for (const x of usable) {
        const d = iso(x.date);
        if (!best || d > iso(best.date) || (d === iso(best.date) && x.price > best.price)) best = x;
      }
      if (best) {
        const bd = iso(best.date);
        if (!gisDate || bd > gisDate || gisNonUsable) {
          a.amount = best.price;
          a.date = bd;
          a.sourceRef = 'parcel ' + a.apn + ' deed ' + best.book + '/' + best.page;
          a.saleValidity = 'U';
          if (best.living >= 100) {
            a.sqft = best.living;
            a.sqftDefinition = SRC + ', same deed ' + best.book + '/' + best.page;
          }
        }
      } else if (gisNonUsable) {
        continue;
      }
      kept.push(a);
    }
    ev.anchors = kept;
  } catch (e) { /* never block evidence on the SR1A fill */ }
  return ev;
}

let _evidenceStoreOverride = null; /* tests only */
async function evidenceFor(query, fetchFn, event, opts) {
  /* r5: 7-day Blobs cache — county evidence is slow/flaky live;
     proven anchors/facts must not vanish on a transient timeout. */
  const _cacheKey = evidenceCacheKey(query);
  let _store = _evidenceStoreOverride;
  try { if (!_store && event && !fetchFn) { const _b = require('@netlify/blobs'); if (_b.connectLambda) _b.connectLambda(event); _store = _b.getStore('cc-county-evidence-cache'); } } catch (e) {} /* r7: event.siteID/token never exist — cache silently never worked live */
  let _compAiFresh = false; try { _compAiFresh = !!(opts && opts.bypassCache); } catch (e) {}
  if (_store && !_compAiFresh) { try { const c = await _store.get(_cacheKey, { type: 'json' }); /* p0-17 Comp AI: fresh retry bypasses the evidence cache read */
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
  let _result = await evidenceForUncached(query, fetchFn, opts);
  applyNjSr1aLiving(_result);
  if (_store && _result && _result.verifiedAnchorCount >= 1 && !_result.enrichmentPartial && !_result.sourceUnavailable) { /* dayton-fix: never cache a failed/incomplete county read */ /* Dec23 Deveron + p0-23: facts-only/0-anchor and partial enrichment never cached */
    try { await _store.setJSON(_cacheKey, Object.assign({}, _result, { _cachedAt: Date.now() })); } catch (e) {} }
  /* dayton-fix: durable last-good county record. Keyed WITHOUT the evidence
     version so a version bump (e.g. ev10-p0-23) never orphans it. Written only
     from a complete verified read (>=3 verified anchors, subject parcel found,
     not partial). Served ONLY when the live county source itself failed
     (sourceUnavailable) — never when the county answered and found nothing —
     and only within 30 days. Always SCREEN/REVIEW: never cached as current,
     never Approved. Nothing is invented; it is the earlier verified record. */
  if (_store && _result && _result.adapter) {
    const _lgKey = 'lastgood:' + _cacheKey.slice(_cacheKey.indexOf(':') + 1);
    const _good = _result.verifiedAnchorCount >= 3 && !_result.enrichmentPartial && !_result.sourceUnavailable &&
      _result.subjectFacts && (_result.subjectFacts.apn || _result.subjectFacts.legalAmbiguous);
    if (_good) {
      try { await _store.setJSON(_lgKey, Object.assign({}, _result, { _lastGoodAt: Date.now() })); } catch (e) {}
    } else if (_result.sourceUnavailable) {
      try {
        const lg = await _store.get(_lgKey, { type: 'json' });
        if (lg && lg._lastGoodAt && Date.now() - lg._lastGoodAt < 30 * 864e5 && lg.verifiedAnchorCount >= 3 && !lg.enrichmentPartial) {
          const day = etDayOf(lg._lastGoodAt);
          _result = Object.assign({}, lg, {
            lastGoodFallback: true, lastGoodDate: day, sourceUnavailable: true, enrichmentPartial: undefined,
            liveFailureReason: _result.reason || null,
            status: 'LAST-GOOD county record from ' + day + ' — live county source unavailable (' + (_result.reason || 'source failed') + '); SCREEN/REVIEW only, never Approved',
          });
          delete _result._cachedAt;
        }
      } catch (e) {}
    }
  }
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
  /* Dec 27, 2026 (Troy): non-disclosure states are excluded from comps pulls.
     Sale price is not public there, so do not query a sales source and do not
     produce an ARV. Georgia is a disclosure state and is not excluded. */
  if (NON_DISCLOSURE[st]) {
    return {
      found: false,
      adapter: 'excluded-non-disclosure',
      county: null,
      source: null,
      subjectFacts: null,
      anchors: [],
      verifiedAnchorCount: 0,
      approvedPath: false,
      excluded: true,
      excludedReason: NON_DISCLOSURE[st],
      reason: NON_DISCLOSURE[st],
      status: 'EXCLUDED — ' + NON_DISCLOSURE[st],
      retrievedAt: new Date().toISOString()
    };
  }
  const adapter = ADAPTERS[st] || { kind: 'screen', reason: 'state not recognized — Screen' };
  let r;
  if (st === 'NC' && (String(q.county||'').toLowerCase().includes('pitt') || NC_CITY_COUNTY[String(q.city||'').toLowerCase().trim()] === 'Pitt')) {
    r = await pittEvidence(q, fetchFn);
    /* Dec 23 (2207 E 3rd St, Greenville): Pitt GIS socket-closed,
       returned 0 facts/0 anchors in ~1s and the house screened
       empty with no fallback. NCPTS assessor covers Pitt too —
       fall back to it whenever Pitt GIS yields nothing. */
    /* Also merge NCPTS when the subject parcel is missing. Pitt can
       return 3+ same-street sales while the subject query missed the
       ordinal spelling, and the old anchor-count gate skipped NCPTS. */
    if (!r.subjectFacts || (r.anchors || []).length < 3) {
      const fb = await ncEvidence(Object.assign({}, q, { county: 'Pitt' }), fetchFn, deadlineAt).catch(() => null);
      if (fb) r = mergePittNcpts(r, fb);
    }
  }
  else if (st === 'NC') r = await ncEvidence(q, fetchFn, deadlineAt);
  else if (st === 'FL') r = await flEvidence(q, fetchFn);
  else if (st === 'IN') r = await inEvidence(q, fetchFn);
  else if (st === 'AL') r = await alEvidence(q, fetchFn);
  else if (st === 'OH' && /columbus|franklin/i.test(String(q.city || '') + ' ' + String(q.county || ''))) r = await franklinOhEvidence(q, fetchFn);
  else if (st === 'OH' && (/dayton|montgomery|kettering|huber heights|centerville|miamisburg|vandalia|trotwood|englewood|west carrollton|oakwood|moraine|riverside|clayton|brookville|germantown/i.test(String(q.city||'')+' '+String(q.county||'')) || /^454/.test(String(q.zip||'')))) r = await montgomeryOhEvidence(q, fetchFn, deadlineAt);
  else if (st === 'TN' && /nashville|davidson/i.test(String(q.city||'')+' '+String(q.county||''))) r = await stateGisEvidence(st, q, fetchFn, COUNTY_GIS['tn-davidson']);
  else if (st === 'OH' && (/cleveland|cuyahoga|garfield heights|lakewood|euclid|parma/i.test(String(q.city||'')+' '+String(q.county||'')) || /^441/.test(String(q.zip||'')))) r = await stateGisEvidence(st, q, fetchFn, COUNTY_GIS['oh-cuyahoga']); /* Dec21: ZIP alone hijacked non-OH addresses (precedence) */
  else if (st === 'OH' && (/cincinnati|hamilton/i.test(String(q.city||'')+' '+String(q.county||'')) || /^452/.test(String(q.zip||'')))) r = await stateGisEvidence(st, q, fetchFn, COUNTY_GIS['oh-hamilton']);
  else if (st === 'CA' && /los angeles|pasadena|long beach|glendale|burbank|inglewood|torrance|pomona|palmdale|lancaster/i.test(String(q.city||'')+' '+String(q.county||''))) r = await stateGisEvidence(st, q, fetchFn, COUNTY_GIS['ca-losangeles']);
  else if (st === 'GA' && /decatur|dekalb|stone mountain|lithonia|doraville|chamblee/i.test(String(q.city||'')+' '+String(q.county||''))) r = await stateGisEvidence(st, q, fetchFn, COUNTY_GIS['ga-dekalb']);
  else if (st === 'GA' && /atlanta|fulton|sandy springs|roswell|alpharetta|college park|east point/i.test(String(q.city||'')+' '+String(q.county||''))) r = await stateGisEvidence(st, q, fetchFn, COUNTY_GIS['ga-fulton']);
  else if (STATE_GIS[st]) r = await stateGisEvidence(st, q, fetchFn);
  else r = { adapter: 'screen', county: null, source: null, subjectFacts: null, anchors: [], reason: STATE_SCREEN[st] || adapter.reason };
  r = await enrichEvidence(r, q, fetchFn, deadlineAt);
  applyNjSr1aLiving(r);
  const anchors = finalizeAnchors(r.anchors, q.street, Date.now(), r.subjectFacts);
  const verified = anchors.filter(a => a.verified);
  return { found: !!(r.subjectFacts || anchors.length), adapter: r.adapter, county: r.county || null,
    source: r.source || null, subjectFacts: r.subjectFacts || null, anchors,
    verifiedAnchorCount: verified.length,
    enrichment: enrich ? Object.assign(enrich.coverageStats(anchors, null),
      { sourceNote: enrich.SOURCE_REGISTRY_NOTE }) : null,
    approvedPath: verified.length >= 3,
    enrichmentPartial: !!r.enrichmentPartial,
    sourceUnavailable: r.sourceUnavailable ? true : undefined,
    status: (r.sourceUnavailable
      ? 'Screen — source unavailable (' + (r.reason || 'county source failed or incomplete') + ')'
      : (verified.length >= 3
        ? verified.length + ' county verified recorded-sale anchors — Approved path evidence present (SOLID/readiness gates still decide)' + (!r.subjectFacts && r.reason ? '; ' + r.reason : '')
        : 'Screen — ' + verified.length + '/3 county verified recorded-sale anchors' + (r.reason ? '; ' + r.reason : ''))) +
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
module.exports = { setEvidenceStoreForTest: (st) => { _evidenceStoreOverride = st; }, mergePittNcpts, unitsFromUseCode, evidenceFor, evidenceCacheKey, anchorTie, verifyAnchor, finalizeAnchors, parseAddress, ADAPTERS, STATES, STATE_GIS, STATE_SCREEN, NON_DISCLOSURE, parseSaleDate, enrichEvidence, flEnrich, inEnrich, pittEnrich, stampSameRecord, parseDuvalPao, duvalPaoEnrich, jeffersonCaptureEnrich, parseMarionPrc, marionPrcEnrich, franklinOhEvidence, montgomeryOhEvidence, COUNTY_GIS, stateGisEvidence, prioritizeEnrichCandidates, fillExactDistances, censusGeocode, ncOneMapDistances, milesBetween, centroidOf, isBroward, BROWARD_CITIES, browardEvidence, parseBcpaRecinfo, bcpaRecinfoEnrich, bcpaInfoRecord, handler: exports.handler };
