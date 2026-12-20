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

const STATES = ['AL','AK','AZ','AR','CA','CO','CT','DE','FL','GA','HI','ID','IL','IN','IA','KS','KY','LA','ME','MD','MA','MI','MN','MS','MO','MT','NE','NV','NH','NJ','NM','NY','NC','ND','OH','OK','OR','PA','RI','SC','SD','TN','TX','UT','VT','VA','WA','WV','WI','WY'];
/* Adapter registry: every state routes somewhere. Wired county
   adapters return evidence; the rest return honest Screen with the
   reason, so a new county adapter plugs in without gate changes. */
const ADAPTERS = {};
for (const s of STATES) ADAPTERS[s] = { kind: 'official-screen', reason: 'wired to best free official source for ' + s + '; Screen where no public sale price — never fake Approved' };
ADAPTERS.NC = { kind: 'nc-onemap-ncpts' };
ADAPTERS.FL = { kind: 'fl-duval-gis' };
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
function finalizeAnchors(list, subjectAddr, nowMs) {
  const subj = String(subjectAddr || '').toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim();
  const seen = new Set(), out = [];
  for (const a of list || []) {
    if (!a || !a.address) continue;
    const key = String(a.address).toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim();
    if (!key || key === subj || seen.has(key)) continue;
    seen.add(key);
    const v = verifyAnchor(a, nowMs);
    out.push(Object.assign({}, a, { date: v.date || a.date || null, verified: v.verified, verifyMissing: v.missing }));
  }
  const fresh = out.filter(a => !a.date || a.date >= new Date((nowMs || Date.now()) - 10 * 365.25 * 864e5).toISOString().slice(0, 10));
  fresh.sort((x, y) => (y.verified - x.verified) || ((x.distance == null ? 99 : x.distance) - (y.distance == null ? 99 : y.distance)) || String(y.date || '').localeCompare(String(x.date || '')));
  return fresh.slice(0, 40);
}
async function arcgisQuery(url, params, fetchFn) {
  const qs = new URLSearchParams(Object.assign({ f: 'json' }, params)).toString();
  let d = await fetchJson(url + '?' + qs, null, fetchFn, 16000);
  if (d && d.error) d = await fetchJson(url + '?' + qs, null, fetchFn, 16000);
  if (!d || d.error) return [];
  return d.features || [];
}

/* ---------- NC: OneMap parcels + NCPTS county assessor API ---------- */
async function ncpts(tenant, path, fetchFn) {
  let d = await fetchJson('https://lrcpwa.ncptscloud.com/api/' + path,
    { headers: { 'X-Tenant': tenant } }, fetchFn, 9000);
  if (!d) d = await fetchJson('https://lrcpwa.ncptscloud.com/api/' + path,
    { headers: { 'X-Tenant': tenant } }, fetchFn, 9000);
  return d;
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
async function ncEvidence(q, fetchFn) {
  const county = clean(q.county) || NC_CITY_COUNTY[String(q.city || '').toLowerCase().trim()] || null;
  const ps = countyLegal ? countyLegal.parseStreet(q.street) : { num: '', name: [], core: '' };
  const subseq = (ps.name && ps.name.length ? ps.name[0] : ps.core);
  const where = `UPPER(siteadd) LIKE '${ps.num} %${subseq}%'` + (county ? ` AND UPPER(cntyname)='${escSql(county.toUpperCase())}'` : '');
  const feats = await arcgisQuery('https://services.nconemap.gov/secure/rest/services/NC1Map_Parcels/MapServer/1/query',
    { where, outFields: 'parno,siteadd,scity,szip,cntyname,parval,structyear,legdecfull,ownname', returnGeometry: 'true', outSR: '4326', resultRecordCount: '10' }, fetchFn);
  const subjFeat = feats.find(f => {
    const a = f.attributes || {};
    return countyLegal && countyLegal.exactMatch({ address: a.siteadd, city: a.scity, zip: a.szip }, ps, q);
  }) || null;
  const cnty = county || (subjFeat && clean(subjFeat.attributes.cntyname)) || null;
  const source = (cnty ? cnty + ' County, NC' : 'NC county') + ' assessor (NCPTS) + NC OneMap parcels';
  let subjectFacts = null, subjectReid = null;
  if (cnty) {
    const search = await ncpts(cnty, 'SimpleParcelSearch?query=' + encodeURIComponent(q.street) + '&pageIndex=0&pageSize=5', fetchFn);
    const hit = ((search && search.results) || []).find(r =>
      countyLegal && countyLegal.exactMatch({ address: r.propertyAddress1, city: q.city, zip: q.zip }, ps, Object.assign({}, q, { zip: '' })));
    if (hit) {
      subjectReid = hit.id;
      const detail = await ncpts(cnty, 'getParcelDetails?ParcelId=' + encodeURIComponent(hit.id), fetchFn);
      subjectFacts = ncDetailFacts(detail, source + ' parcel ' + (hit.formattedPin || hit.id));
    }
  }
  if (!subjectFacts && subjFeat) {
    const a = subjFeat.attributes;
    subjectFacts = { beds: null, baths: null, sqft: null, yearBuilt: num(a.structyear), propertyType: null,
      manufactured: null, units: null, apn: clean(String(a.parno || '').replace(/^\d+_/, '')),
      legal: clean(a.legdecfull), owner: clean(a.ownname), appraisedValue: num(a.parval),
      _factSource: source, retrievedAt: new Date().toISOString().slice(0, 10) };
  }
  /* Nearby recorded sales: envelope parcels -> county detail for
     package sale price/date + building facts. Bounded fan-out. */
  const anchors = [];
  const center = subjFeat ? centroidOf(subjFeat.geometry) : null;
  if (center && cnty) {
    const dLat = 0.018, dLon = 0.022;
    const near = await arcgisQuery('https://services.nconemap.gov/secure/rest/services/NC1Map_Parcels/MapServer/1/query',
      { where: `UPPER(cntyname)='${escSql(cnty.toUpperCase())}' AND structyear IS NOT NULL`,
        geometry: [center.lon - dLon, center.lat - dLat, center.lon + dLon, center.lat + dLat].join(','),
        geometryType: 'esriGeometryEnvelope', inSR: '4326', spatialRel: 'esriSpatialRelIntersects',
        outFields: 'parno,siteadd,scity,szip,parval,structyear', returnGeometry: 'true', outSR: '4326', resultRecordCount: '200' }, fetchFn);
    const cands = near.map(f => ({ a: f.attributes || {}, c: centroidOf(f.geometry) }))
      .filter(x => x.a.siteadd && /^\d+\s/.test(x.a.siteadd))
      .map(x => Object.assign(x, { dist: milesBetween(center, x.c) }))
      .filter(x => x.dist != null && x.dist > 0.01 && x.dist <= 3)
      .sort((x, y) => x.dist - y.dist).slice(0, 30);
    const details = [];
    for (let i = 0; i < cands.length; i += 3) {
      const batch = await Promise.all(cands.slice(i, i + 3).map(async cand => {
        const pin = String(cand.a.parno || '').replace(/^\d+_/, '');
        const srch = await ncpts(cnty, 'SimpleParcelSearch?query=' + encodeURIComponent(pin) + '&pageIndex=0&pageSize=3', fetchFn);
        const hit = ((srch && srch.results) || []).find(r => r.formattedPin === pin);
        if (!hit || String(hit.id) === String(subjectReid)) return null;
        const detail = await ncpts(cnty, 'getParcelDetails?ParcelId=' + encodeURIComponent(hit.id), fetchFn);
        return detail ? { cand, hit, detail } : null;
      }));
      details.push(...batch.filter(Boolean));
      if (details.filter(x => num(x.detail.packageSalePrice) > 0 && validSaleDate(x.detail.packageSaleDate)).length >= 8) break;
    }
    for (const { cand, hit, detail } of details) {
      const facts = ncDetailFacts(detail, source);
      const price = num(detail.packageSalePrice), date = validSaleDate(detail.packageSaleDate);
      if (!(price > 0) || !date) continue;
      const deed = (detail.deeds || []).find(x => num(x.salePrice) === price) || {};
      anchors.push({ address: clean(detail.locationAddress) + (q.city ? ', ' + q.city : '') + ', NC' + (q.zip ? ' ' + q.zip : ''),
        amount: price, date, beds: facts.beds, baths: facts.baths, sqft: facts.sqft, yearBuilt: facts.yearBuilt,
        propertyType: facts.propertyType, manufactured: facts.manufactured, distance: cand.dist,
        sold: true, soldStatus: 'recorded sale', source,
        sourceRef: 'PIN ' + (detail.formattedPin || hit.formattedPin || hit.id) + (deed.book ? ' deed ' + deed.book + '/' + (deed.page || '') : ''),
        apn: clean(detail.formattedPin) });
    }
  }
  return { adapter: 'nc-onemap-ncpts', county: cnty ? cnty + ' County, NC' : null, source, subjectFacts, anchors };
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
    outFields: 'STATEPARCELNUMBER,PARCEL_C,LEGAL_DESCRIPTION_,FULLOWNERNAME,STNUMBER,PRE_DIR,STREET_NAME,SUFFIX,SUF_DIR,CITY,ZIPCODE,ASSESSORYEAR_TOTALAV,PROPERTY_SUB_CLASS_DESCRIPTION,ACREAGE',
    where: ps => `STNUMBER='${ps.num}' AND UPPER(STREET_NAME) LIKE '${ps.core}%'`,
    parse: a => ({ address: [clean(a.STNUMBER), clean(a.PRE_DIR), clean(a.STREET_NAME), clean(a.SUFFIX), clean(a.SUF_DIR)].filter(Boolean).join(' '),
      city: clean(a.CITY), zip: clean(a.ZIPCODE), apn: clean(a.STATEPARCELNUMBER) || clean(a.PARCEL_C),
      legal: clean(a.LEGAL_DESCRIPTION_), owner: clean(a.FULLOWNERNAME),
      appraisedValue: num(a.ASSESSORYEAR_TOTALAV), sqft: null, lotAcres: num(a.ACREAGE),
      propertyType: /VACANT/i.test(String(a.PROPERTY_SUB_CLASS_DESCRIPTION || '')) ? null : clean(a.PROPERTY_SUB_CLASS_DESCRIPTION) }) },
  jefferson: { county: 'Jefferson County, AL', source: 'Jefferson County AL GIS (jccgis.jccal.org) Basemap Parcels',
    url: 'https://jccgis.jccal.org/server/rest/services/Basemap/Parcels/MapServer/0/query',
    outFields: 'ParcelNo,PARCELID,Legal_Desc,OWNERNAME,ADDR_APR,Bldg_Number,Street_Name,Street_Type,Street_Dir,Property_City,ZIP,PrevParcelTotal,ACRES_APR,TotalMHValue',
    where: ps => `Bldg_Number=${+ps.num} AND Street_Name LIKE '${ps.core}%'`,
    parse: a => ({ address: clean(a.ADDR_APR) || [clean(a.Bldg_Number), clean(a.Street_Name), clean(a.Street_Type), clean(a.Street_Dir)].filter(Boolean).join(' '),
      city: clean(a.Property_City), zip: clean(a.ZIP), apn: clean(a.ParcelNo) || clean(a.PARCELID),
      legal: clean(a.Legal_Desc), owner: clean(a.OWNERNAME), appraisedValue: num(a.PrevParcelTotal),
      lotAcres: num(a.ACRES_APR), manufactured: num(a.TotalMHValue) > 0 ? true : null,
      propertyType: num(a.TotalMHValue) > 0 ? 'Manufactured home' : null }) },
};
function gisMarketFor(q) {
  const st = String(q.state || '').toUpperCase(), city = String(q.city || '').toLowerCase(), county = String(q.county || '').toLowerCase();
  if (county.includes('duval') || (st === 'FL' && /jacksonville|baldwin/.test(city))) return 'duval';
  if (county.includes('marion') || (st === 'IN' && /indianapolis|beech grove|lawrence|speedway|southport/.test(city))) return 'marion';
  if (county.includes('jefferson') || (st === 'AL' && /birmingham|bessemer|hoover|vestavia|trussville|gardendale|hueytown|fairfield/.test(city))) return 'jefferson';
  return null;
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
    salePrice: num(a.SalesPrice),
    saleDate: /^\d{2}\/\d{4}$/.test(String(a.SalesMonthYear || '')) ? a.SalesMonthYear.slice(3) + '-' + a.SalesMonthYear.slice(0, 2) + '-15' : null,
    deedRef: (clean(a.DeedBook) ? 'deed ' + clean(a.DeedBook) + '/' + (clean(a.DeedPage) || '') : null),
    parcelNum: clean(a.PARCELNUMBER) });
  const subjFeat = feats.find(f => countyLegal.exactMatch(parse(f.attributes || {}), ps, Object.assign({}, q, { zip: '' }))) || null;
  let subjectFacts = null;
  if (subjFeat) {
    const r = parse(subjFeat.attributes || {});
    subjectFacts = { beds: null, baths: null, sqft: r.sqft, yearBuilt: r.yearBuilt, propertyType: r.propertyType,
      manufactured: r.manufactured, units: 1, lotAcres: r.lotAcres, apn: r.apn, legal: r.legal, owner: r.owner,
      appraisedValue: r.appraisedValue, _factSource: source + ' parcel ' + (r.apn || ''),
      retrievedAt: new Date().toISOString().slice(0, 10) };
    const b = await arcgisQuery('https://gis.pittcountync.gov/gis/rest/services/PittOpenData/Tables/MapServer/13/query',
      { where: `PARCEL_NUM='${escSql(String(parseInt(r.parcelNum, 10)))}' OR PARCEL_NUM='${escSql(r.parcelNum || '')}'`,
        outFields: 'PARCEL_NUM,BEDROOM,BATH_DETAIL,YEAR_BUILT', returnGeometry: 'false', resultRecordCount: '5' }, fetchFn);
    const ba = (b[0] && b[0].attributes) || null;
    if (ba) { subjectFacts.beds = num(ba.BEDROOM);
      const bm = String(ba.BATH_DETAIL || '').match(/(\d+)F(?:\s*(\d+)H)?/i);
      if (bm) subjectFacts.baths = +bm[1] + 0.5 * (+(bm[2] || 0)); }
  }
  const anchors = [];
  const center = subjFeat ? centroidOf(subjFeat.geometry) : null;
  if (center) {
    const near = await arcgisQuery(base, { where: 'SalesPrice>0',
      geometry: [center.lon - 0.025, center.lat - 0.02, center.lon + 0.025, center.lat + 0.02].join(','),
      geometryType: 'esriGeometryEnvelope', inSR: '4326', spatialRel: 'esriSpatialRelIntersects',
      outFields: fields, returnGeometry: 'true', outSR: '4326', resultRecordCount: '200' }, fetchFn);
    for (const f of near) {
      const r = parse(f.attributes || {});
      const dist = milesBetween(center, centroidOf(f.geometry));
      if (!r.address || dist == null || dist <= 0.01 || dist > 2 || !(r.salePrice > 0) || !validSaleDate(r.saleDate)) continue;
      anchors.push({ address: r.address + (q.city ? ', ' + q.city : '') + ', NC' + (q.zip ? ' ' + q.zip : ''),
        amount: r.salePrice, date: r.saleDate, beds: null, baths: null, sqft: r.sqft, yearBuilt: r.yearBuilt,
        propertyType: r.propertyType, manufactured: r.manufactured, distance: dist,
        sold: true, soldStatus: 'recorded sale', source,
        sourceRef: 'parcel ' + (r.apn || r.parcelNum || '') + (r.deedRef ? ' ' + r.deedRef : ''), apn: r.apn });
    }
  }
  return { adapter: 'pitt-gis', county: 'Pitt County, NC', source, subjectFacts, anchors };
}
async function gisEvidence(q, fetchFn) {
  const key = gisMarketFor(q);
  if (!key) return { adapter: 'screen', county: null, source: null, subjectFacts: null, anchors: [],
    reason: 'no free county sales adapter wired for this market yet — Screen, never fake Approved' };
  const m = GIS_MARKETS[key];
  const ps = countyLegal.parseStreet(q.street);
  const feats = await arcgisQuery(m.url, { where: m.where(ps), outFields: m.outFields, returnGeometry: 'false', resultRecordCount: '25' }, fetchFn);
  const subjFeat = feats.find(f => countyLegal.exactMatch(m.parse(f.attributes || {}), ps, q)) || null;
  let subjectFacts = null;
  if (subjFeat) {
    const r = m.parse(subjFeat.attributes || {});
    subjectFacts = { beds: r.beds || null, baths: r.baths || null, sqft: r.sqft || null, yearBuilt: r.yearBuilt || null,
      propertyType: r.propertyType || null, manufactured: r.manufactured != null ? r.manufactured : null,
      units: null, lotAcres: r.lotAcres || null, apn: r.apn, legal: r.legal, owner: r.owner,
      appraisedValue: r.appraisedValue, _factSource: m.source + ' parcel ' + (r.apn || ''), retrievedAt: new Date().toISOString().slice(0, 10) };
  }
  if (key === 'duval' && subjectFacts && subjectFacts.apn) {
    const fdor = await arcgisQuery('https://services9.arcgis.com/Gh9awoU677aKree0/arcgis/rest/services/Florida_Statewide_Cadastral/FeatureServer/0/query',
      { where: `CO_NO=26 AND PARCEL_ID LIKE '${escSql(subjectFacts.apn.replace(/-/g, ''))}%'`,
        outFields: 'PARCEL_ID,PHY_ADDR1,ACT_YR_BLT,TOT_LVG_AR,NO_RES_UNT,SALE_PRC1,SALE_YR1,SALE_MO1,OR_BOOK1,OR_PAGE1,JV',
        returnGeometry: 'false', resultRecordCount: '5' }, fetchFn);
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
    f: { addr: 'situsAdd', city: 'sitAddCty', zip: 'sitAddZip', apn: 'parcel_id', owner: 'owner', legal: 'legalDesc', appraised: 'apprValTot', lotAcres: 'landAcres', type: 'landUseDsc', price: 'salePrice', date: 'saleDate' } },
  FL: { source: 'Florida FDOR statewide cadastral (recent-sale window) + Duval PAO/GIS', sales: true, special: 'fl' },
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
  return { address: addr, city: clean(g('city')), zip: clean(g('zip')) ? String(g('zip')).replace(/\.0$/, '').padStart(5, '0') : (q.zip || null),
    apn: clean(g('apn')), legal: clean(g('legal')), owner: clean(g('owner')),
    beds: num(g('beds')), baths: num(g('baths')), sqft: num(g('sqft')), yearBuilt: num(g('year')),
    appraisedValue: num(g('appraised')), lotAcres: num(g('lotAcres')), propertyType: clean(g('type')),
    price: num(g('price')), date: parseSaleDate(g('date')),
    deedRef: clean(g('book')) ? 'deed ' + clean(g('book')) + '/' + (clean(g('page')) || '') : null };
}
async function stateGisEvidence(st, q, fetchFn) {
  const cfg = STATE_GIS[st];
  const ps = countyLegal.parseStreet(q.street);
  const urls = cfg.ms ? ['https://gis.mississippi.edu/server/rest/services/Cadastral/MS_MDEQPARCELS_West_2024/MapServer/0/query',
      'https://gis.mississippi.edu/server/rest/services/Cadastral/MS_MDEQPARCELS_East_2024/MapServer/0/query']
    : cfg.az ? ['https://azwatermaps.azwater.gov/arcgis/rest/services/General/Parcels/MapServer/7/query'] : [cfg.url];
  const addrField = cfg.addrParts ? cfg.addrParts[1] : cfg.f.addr;
  const fields = [...new Set([...Object.values(cfg.f).filter(Boolean), ...(cfg.addrParts || [])])].join(',');
  let subjFeat = null, usedUrl = urls[0];
  for (const url of urls) {
    const where = cfg.addrParts
      ? `anumber=${parseInt(ps.num,10)||0} AND UPPER(${addrField}) LIKE '${ps.core}%'`
      : `UPPER(${addrField}) LIKE '${ps.num} %${ps.core}%'`;
    const feats = await arcgisQuery(url, { where, outFields: fields, returnGeometry: cfg.table ? 'false' : 'true', outSR: '4326', resultRecordCount: '25' }, fetchFn);
    const exacts = feats.filter(f => countyLegal.exactMatch(gisRecord(cfg, f.attributes || {}, q), ps, Object.assign({}, q, { zip: '', city: '' })));
    subjFeat = exacts.find(f => { const r = gisRecord(cfg, f.attributes || {}, q);
      return (!q.zip || !r.zip || String(r.zip) === String(q.zip)) &&
        (!q.city || !r.city || r.city.toUpperCase().includes(String(q.city).toUpperCase()) || String(q.city).toUpperCase().includes(r.city.toUpperCase().replace(/ TWP$/, ''))); }) || exacts[0] || null;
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
  if (cfg.sales && center) {
    const near = await arcgisQuery(usedUrl, { where: `${cfg.f.price}>5000`,
      geometry: [center.lon - 0.025, center.lat - 0.02, center.lon + 0.025, center.lat + 0.02].join(','),
      geometryType: 'esriGeometryEnvelope', inSR: '4326', spatialRel: 'esriSpatialRelIntersects',
      outFields: fields, returnGeometry: 'true', outSR: '4326', resultRecordCount: '200' }, fetchFn);
    let nearList = near;
    if (!nearList.length) nearList = await arcgisQuery(usedUrl, { where: '1=1',
      geometry: [center.lon - 0.025, center.lat - 0.02, center.lon + 0.025, center.lat + 0.02].join(','),
      geometryType: 'esriGeometryEnvelope', inSR: '4326', spatialRel: 'esriSpatialRelIntersects',
      outFields: fields, returnGeometry: 'true', outSR: '4326', resultRecordCount: '200' }, fetchFn);
    for (const f of nearList) {
      const r = gisRecord(cfg, f.attributes || {}, q);
      const dist = milesBetween(center, centroidOf(f.geometry));
      if (!r.address || dist == null || dist <= 0.01 || dist > 2 || !(r.price > 5000) || !r.date) continue;
      anchors.push({ address: r.address + (r.city ? ', ' + r.city : (q.city ? ', ' + q.city : '')) + ', ' + st + (r.zip ? ' ' + r.zip : ''),
        amount: r.price, date: r.date, beds: r.beds, baths: r.baths, sqft: r.sqft, yearBuilt: r.yearBuilt,
        propertyType: r.propertyType, distance: dist, sold: true, soldStatus: 'recorded sale', source: cfg.source,
        sourceRef: 'parcel ' + (r.apn || '') + (r.deedRef ? ' ' + r.deedRef : ''), apn: r.apn });
    }
  }
  return { adapter: st.toLowerCase() + '-statewide-gis', county: null, source: cfg.source, subjectFacts, anchors,
    reason: cfg.sales ? null : (NON_DISCLOSURE[st] || cfg.source + ' — subject facts filled, no official sale price in statewide layer, Screen') };
}
/* FL: FDOR statewide recent sales by envelope + Duval GIS street
   last-sale (CAMA_VAL is last sale price, SALESL* its date; $100
   quit-claims excluded by price floor). */
async function flEvidence(q, fetchFn) {
  const base = await gisEvidence(q, fetchFn).catch(() => null);
  const anchors = [];
  const ps = countyLegal.parseStreet(q.street);
  if (gisMarketFor(q) === 'duval') {
    const feats = await arcgisQuery('https://maps.coj.net/coj/rest/services/CityBiz/Parcels/MapServer/0/query',
      { where: `ST_NAME LIKE '${ps.core}%' AND ZIPCODE=${parseInt(q.zip, 10) || 0}`,
        outFields: 'RE,STREET_NO,ST_DIR,ST_NAME,ST_TYPE,ZIPCODE,CAMA_VAL,SALESLDD,SALESLMM,SALESLYY,LAT,LONG,DESCPU',
        returnGeometry: 'false', resultRecordCount: '200' }, fetchFn);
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
  }
  if (!anchors.length && base && base.subjectFacts) {
    /* FDOR envelope recent sales around subject via Duval LAT/LONG
       is unavailable statewide; use ZIP + recent sale filter. */
    const feats = await arcgisQuery('https://services9.arcgis.com/Gh9awoU677aKree0/arcgis/rest/services/Florida_Statewide_Cadastral/FeatureServer/0/query',
      { where: `PHY_ZIPCD=${parseInt(q.zip, 10) || 0} AND SALE_PRC1>5000`,
        outFields: 'PARCEL_ID,PHY_ADDR1,PHY_CITY,PHY_ZIPCD,SALE_PRC1,SALE_YR1,SALE_MO1,OR_BOOK1,OR_PAGE1,TOT_LVG_AR,ACT_YR_BLT,DOR_UC',
        returnGeometry: 'false', resultRecordCount: '200' }, fetchFn);
    for (const f of feats) {
      const a = f.attributes || {};
      const date = a.SALE_YR1 > 1990 ? validSaleDate(a.SALE_YR1 + '-' + String(parseInt(a.SALE_MO1, 10) || 6).padStart(2, '0') + '-15') : null;
      if (!clean(a.PHY_ADDR1) || !/^\d+\s/.test(a.PHY_ADDR1) || !date) continue;
      anchors.push({ address: clean(a.PHY_ADDR1) + ', ' + (clean(a.PHY_CITY) || q.city || '') + ', FL ' + (a.PHY_ZIPCD || q.zip || ''),
        amount: num(a.SALE_PRC1), date, beds: null, baths: null, sqft: num(a.TOT_LVG_AR), yearBuilt: num(a.ACT_YR_BLT),
        propertyType: clean(a.DOR_UC), distance: null, sold: true, soldStatus: 'recorded sale',
        source: 'Florida FDOR statewide cadastral (recorded sale, recent window)',
        sourceRef: 'parcel ' + clean(a.PARCEL_ID) + (clean(a.OR_BOOK1) ? ' deed ' + clean(a.OR_BOOK1) + '/' + (clean(a.OR_PAGE1) || '') : ''),
        apn: clean(a.PARCEL_ID) });
    }
  }
  return { adapter: 'fl-fdor-duval', county: base ? base.county : null, source: STATE_GIS.FL.source,
    subjectFacts: base ? base.subjectFacts : null, anchors,
    reason: anchors.length ? null : 'Florida FDOR carries only ~2yr sale window and Duval GIS returned no priced nearby sales — Screen' };
}
/* IN: DLGF Gateway Sales Disclosure (statewide, public JSON API).
   Marion county code 49 proven; other counties searched by
   street+ZIP without county filter. */
async function inEvidence(q, fetchFn) {
  const base = await gisEvidence(q, fetchFn).catch(() => null);
  const ps = countyLegal.parseStreet(q.street);
  const anchors = [], seenSdf = new Set();
  const streetQ = (ps.name.join(' ') + ' ' + (ps.suffix || '')).trim();
  const years = [2026, 2025, 2024, 2023];
  for (const year of years) {
    const body = 'searchProperty=' + encodeURIComponent(JSON.stringify({
      Year: String(year), County: gisMarketFor(q) === 'marion' ? '49' : '',
      ParcelNumber: '', ParcelAddress: streetQ, ZipCode: q.zip || '',
      ValidforTrending: 'Selected', PropertyClass: 'Selected' })) + '&draw=1&start=0&length=50';
    const d = await fetchJson('https://gatewaysdf.ifionline.org/api/fileApi/SearchList',
      { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body }, fetchFn, 12000);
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
    if (anchors.length >= 12) break;
  }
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
    const feats = await arcgisQuery(GIS_MARKETS.jefferson.url,
      { where: `Street_Name LIKE '${ps.core}%' AND ZIP=${parseInt(q.zip,10)||0}`, outFields: GIS_MARKETS.jefferson.outFields,
        returnGeometry: 'false', resultRecordCount: '60' }, fetchFn);
    const cands = feats.map(f => GIS_MARKETS.jefferson.parse(f.attributes || {}))
      .filter(r => r.apn && r.address && ps.name.every(t => r.address.toUpperCase().includes(t)) && (!ps.suffix || r.address.toUpperCase().split(/[^A-Z0-9]+/).includes(ps.suffix)) && String(r.zip || q.zip) === String(q.zip || r.zip) && !countyLegal.exactMatch(r, ps, Object.assign({}, q, { zip: '' }))).slice(0, 14);
    for (let i = 0; i < cands.length; i += 4) {
      const batch = await Promise.all(cands.slice(i, i + 4).map(async r => {
        const d = await fetchJson('https://jeffersonexpress.capturecama.com/GetDeedDetail',
          { method: 'POST', headers: { 'Content-Type': 'application/json', 'Referring-Page': 'https://eringcapture.jccal.org/propsearch' },
            body: JSON.stringify({ tenantUrl: 'eringcapture.jccal.org', expressUrl: 'https://jeffersonexpress.capturecama.com', reserved: '', parcelno: r.apn }) }, fetchFn, 10000);
        const deeds = Array.isArray(d) ? d : [];
        const best = deeds.filter(x => num(x.SalePrice) > 5000 && validSaleDate(x.SaleDate))
          .sort((a, b) => String(b.SaleDate).localeCompare(String(a.SaleDate)))[0];
        return best ? { r, best } : null;
      }));
      for (const x of batch.filter(Boolean)) {
        anchors.push({ address: x.r.address + ', ' + (x.r.city || q.city || 'Birmingham') + ', AL ' + (x.r.zip || q.zip || ''),
          amount: num(x.best.SalePrice), date: validSaleDate(x.best.SaleDate), beds: null, baths: null, sqft: null,
          yearBuilt: null, propertyType: x.r.propertyType, distance: null, sold: true, soldStatus: 'recorded sale',
          source: 'Jefferson County AL CAPture assessor deed record',
          sourceRef: 'parcel ' + x.r.apn + (x.best.InstrNum ? ' instrument ' + x.best.InstrNum : ''), apn: x.r.apn });
      }
      if (anchors.length >= 8) break;
    }
  }
  return { adapter: 'al-jefferson-capture', county: base ? base.county : null,
    source: 'Jefferson County AL GIS + CAPture deed records', subjectFacts: base ? base.subjectFacts : null, anchors,
    reason: anchors.length ? null : 'Jefferson CAPture deed coverage sparse/stale on this street — Screen, never fake Approved' };
}

async function evidenceFor(query, fetchFn) {
  const q = Object.assign({}, query || {});
  if (!q.street && q.address) Object.assign(q, parseAddress(q.address));
  const st = String(q.state || '').toUpperCase();
  const adapter = ADAPTERS[st] || { kind: 'screen', reason: 'state not recognized — Screen' };
  let r;
  if (st === 'NC' && (String(q.county||'').toLowerCase().includes('pitt') || NC_CITY_COUNTY[String(q.city||'').toLowerCase().trim()] === 'Pitt')) r = await pittEvidence(q, fetchFn);
  else if (st === 'NC') r = await ncEvidence(q, fetchFn);
  else if (st === 'FL') r = await flEvidence(q, fetchFn);
  else if (st === 'IN') r = await inEvidence(q, fetchFn);
  else if (st === 'AL') r = await alEvidence(q, fetchFn);
  else if (STATE_GIS[st]) r = await stateGisEvidence(st, q, fetchFn);
  else r = { adapter: 'screen', county: null, source: null, subjectFacts: null, anchors: [], reason: STATE_SCREEN[st] || adapter.reason };
  const anchors = finalizeAnchors(r.anchors, q.street, Date.now());
  const verified = anchors.filter(a => a.verified);
  return { found: !!(r.subjectFacts || anchors.length), adapter: r.adapter, county: r.county || null,
    source: r.source || null, subjectFacts: r.subjectFacts || null, anchors,
    verifiedAnchorCount: verified.length,
    approvedPath: verified.length >= 3,
    status: verified.length >= 3
      ? verified.length + ' county verified recorded-sale anchors — Approved path evidence present (SOLID/readiness gates still decide)'
      : 'Screen — ' + verified.length + '/3 county verified recorded-sale anchors' + (r.reason ? '; ' + r.reason : ''),
    retrievedAt: new Date().toISOString() };
}

exports.handler = async (event) => {
  const headers = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' };
  const json = (c, o) => ({ statusCode: c, headers, body: JSON.stringify(o) });
  if (!ccAuth.isAdmin(event)) return json(401, { error: 'Not signed in.' });
  const q = event.queryStringParameters || {};
  if (!q.street && !q.address) return json(400, { error: 'street or address required' });
  try { return json(200, await evidenceFor(q)); }
  catch (e) { return json(200, { found: false, adapter: 'screen', anchors: [], verifiedAnchorCount: 0,
    status: 'Screen — county evidence lookup failed (' + e.message + '), nothing invented' }); }
};
module.exports = { evidenceFor, verifyAnchor, finalizeAnchors, parseAddress, ADAPTERS, STATES, STATE_GIS, STATE_SCREEN, NON_DISCLOSURE, parseSaleDate, handler: exports.handler };
