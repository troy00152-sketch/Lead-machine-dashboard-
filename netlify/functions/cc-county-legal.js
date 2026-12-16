// Free county GIS legal/APN for Property Intelligence (Troy Dec 15/16).
// Legal exact from county parcel layer or NOT FOUND — never invented,
// never a wrong-parcel guess: returned house number + street must match.
// GIS is not title proof: verify vs recorded deed/title before contract.
'use strict';
const ccAuth = require('./cc-auth');

const PROVIDERS = {
  jefferson: {
    county: 'Jefferson County, AL', source: 'Jefferson County AL GIS (jccgis.jccal.org) Basemap Parcels',
    url: 'https://jccgis.jccal.org/server/rest/services/Basemap/Parcels/MapServer/0/query',
    outFields: 'ParcelNo,PID,PARCELID,Legal_Desc,OWNERNAME,ADDR_APR,Bldg_Number,Street_Name,Street_Type,Street_Dir,Property_City,ZIP,SUBDIV_NAME,LegalRemarks',
    where: q => [`Bldg_Number='${q.num}' AND UPPER(Street_Name) LIKE '%${q.core}%'`],
    parse: a => ({ apn: clean(a.ParcelNo) || clean(a.PARCELID), legal: clean(a.Legal_Desc),
      owner: clean(a.OWNERNAME), address: clean(a.ADDR_APR), city: clean(a.Property_City), zip: clean(a.ZIP),
      subdivision: clean(a.SUBDIV_NAME), remarks: clean(a.LegalRemarks) }),
  },
  marion: {
    county: 'Marion County, IN', source: 'Marion County IN GIS (gis.indy.gov) MapIndyProperty Parcel',
    url: 'https://gis.indy.gov/server/rest/services/MapIndy/MapIndyProperty/MapServer/10/query',
    outFields: 'STATEPARCELNUMBER,PARCEL_C,LEGAL_DESCRIPTION_,FULLOWNERNAME,OWNERADDRESS,OWNERCITY,OWNERSTATE,OWNERZIP,STNUMBER,FULL_STNAME,CITY,ZIPCODE,LOTNUM,BLOCK',
    where: q => [`STNUMBER='${q.num}' AND UPPER(FULL_STNAME) LIKE '%${q.core}%'`],
    parse: a => ({ apn: clean(a.STATEPARCELNUMBER) || clean(a.PARCEL_C), legal: clean(a.LEGAL_DESCRIPTION_),
      owner: clean(a.FULLOWNERNAME),
      mailing: [clean(a.OWNERADDRESS), clean(a.OWNERCITY), clean(a.OWNERSTATE), clean(a.OWNERZIP)].filter(Boolean).join(', ') || null,
      address: [clean(a.STNUMBER), clean(a.FULL_STNAME)].filter(Boolean).join(' '), city: clean(a.CITY), zip: clean(a.ZIPCODE) }),
  },
  duval: {
    county: 'Duval County, FL', source: 'Duval County / City of Jacksonville GIS (maps.coj.net) CityBiz Parcels',
    url: 'https://maps.coj.net/coj/rest/services/CityBiz/Parcels/MapServer/0/query',
    outFields: 'RE,LEGAL1,LEGAL2,LEGAL3,LEGAL4,LEGAL5,LNAMEOWNER,STREET_NO,ST_NAME,ADDRCITY,ZIPCODE,MAILADDR1,MAILCITY,MAILSTATE,MAILZIP',
    where: q => [`STREET_NO='${q.num}' AND UPPER(ST_NAME) LIKE '%${q.core}%'`,
                 `STREET_NO=${+q.num} AND UPPER(ST_NAME) LIKE '%${q.core}%'`],
    parse: a => ({ apn: clean(a.RE),
      legal: [a.LEGAL1, a.LEGAL2, a.LEGAL3, a.LEGAL4, a.LEGAL5].map(clean).filter(Boolean).join(' ') || null,
      owner: clean(a.LNAMEOWNER),
      mailing: [clean(a.MAILADDR1), clean(a.MAILCITY), clean(a.MAILSTATE), clean(a.MAILZIP)].filter(Boolean).join(', ') || null,
      address: [clean(a.STREET_NO), clean(a.ST_NAME)].filter(Boolean).join(' '), city: clean(a.ADDRCITY), zip: clean(a.ZIPCODE) }),
  },
  beaufort: {
    county: 'Beaufort County, NC', source: 'Beaufort County NC parcels via NC OneMap (services.nconemap.gov) NC1Map_Parcels',
    url: 'https://services.nconemap.gov/secure/rest/services/NC1Map_Parcels/MapServer/1/query',
    outFields: 'parno,legdecfull,ownname,siteadd,mailadd,mcity,mstate,mzip,cntyname',
    where: q => [`cntyname='Beaufort' AND UPPER(siteadd) LIKE '%${q.num}%${q.core}%'`],
    parse: a => ({ apn: clean(a.parno), legal: clean(a.legdecfull), owner: clean(a.ownname),
      mailing: [clean(a.mailadd), clean(a.mcity), clean(a.mstate), clean(a.mzip)].filter(Boolean).join(', ') || null,
      address: clean(a.siteadd) }),
  },
};

function clean(v) { const s = String(v == null ? '' : v).replace(/\s+/g, ' ').trim(); return s || null; }
function escSql(s) { return String(s || '').replace(/'/g, "''").replace(/[%_]/g, ''); }
/* Street core token for LIKE: first non-directional, non-suffix token.
   "7122 2nd Ave S" -> num 7122 core 2ND ; "2224 W 44th St" -> 44TH */
function parseStreet(street) {
  const toks = String(street || '').toUpperCase().replace(/[^A-Z0-9 ]+/g, ' ').split(/\s+/).filter(Boolean);
  const num = toks.find(t => /^\d+$/.test(t)) || '';
  const skip = new Set(['N','S','E','W','NE','NW','SE','SW','ST','STREET','AVE','AVENUE','RD','ROAD','DR','DRIVE','LN','LANE','PL','PLACE','CT','COURT','BLVD','HWY','CIR','TER','TRL','WAY']);
  const core = toks.find(t => t !== num && !skip.has(t)) || '';
  return { num, core: escSql(core) };
}
function route(q) {
  const st = String(q.state || '').toUpperCase().trim();
  const city = String(q.city || '').toLowerCase(), county = String(q.county || '').toLowerCase();
  if (county.includes('jefferson') || (st === 'AL' && /birmingham|bessemer|hoover|vestavia|mountain brook|trussville|gardendale|hueytown|fairfield/.test(city))) return 'jefferson';
  if (county.includes('marion') || (st === 'IN' && /indianapolis|beech grove|lawrence|speedway|southport/.test(city))) return 'marion';
  if (county.includes('duval') || (st === 'FL' && /jacksonville|baldwin|atlantic beach|neptune beach|jacksonville beach/.test(city))) return 'duval';
  if (county.includes('beaufort') || (st === 'NC' && /washington|belhaven|bath|chocowinity|aurora|pantego/.test(city))) return 'beaufort';
  return null;
}
function normAddr(s) {
  return String(s || '').toUpperCase().replace(/\b(STREET|ST)\b/g, 'ST').replace(/\b(AVENUE|AVE)\b/g, 'AVE')
    .replace(/\b(ROAD|RD)\b/g, 'RD').replace(/[^A-Z0-9]+/g, ' ').trim();
}
function exactMatch(rec, q) {
  const a = normAddr(rec.address), toks = a.split(' ');
  return !!q.num && toks.includes(q.num) && (!q.core || toks.some(t => t.includes(q.core) || q.core.includes(t)));
}

async function lookup(query, fetchFn) {
  const f = fetchFn || fetch;
  const key = route(query || {});
  const ps = parseStreet(query && query.street);
  if (!key) return { found: false, legal: 'NOT FOUND', apn: null, source: null,
    status: 'NOT FOUND — no free county GIS provider wired for this market yet; pull county assessor/recorder, never invented' };
  if (!ps.num || !ps.core) return { found: false, legal: 'NOT FOUND', apn: null, source: PROVIDERS[key].source,
    status: 'NOT FOUND — street number/name required for exact county match' };
  const prov = PROVIDERS[key];
  let features = [], lastErr = null;
  for (const where of prov.where(ps)) {
    const url = prov.url + '?where=' + encodeURIComponent(where) +
      '&outFields=' + encodeURIComponent(prov.outFields) +
      '&returnGeometry=false&f=json&resultRecordCount=10';
    try {
      const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timer = ctrl ? setTimeout(() => ctrl.abort(), 8000) : null;
      const r = await f(url, ctrl ? { signal: ctrl.signal } : undefined);
      if (timer) clearTimeout(timer);
      const d = await r.json();
      if (d && d.error) { lastErr = d.error.message || 'GIS error'; continue; }
      features = (d && d.features) || [];
      if (features.length) break;
    } catch (e) { lastErr = e.message; }
  }
  const recs = features.map(x => prov.parse(x.attributes || {})).filter(r => exactMatch(r, ps));
  const byApn = new Map();
  for (const r of recs) byApn.set(String(r.apn || r.legal || r.address), r);
  const uniq = [...byApn.values()];
  if (!uniq.length) return { found: false, legal: 'NOT FOUND', apn: null, county: prov.county, source: prov.source,
    status: 'NOT FOUND in ' + prov.source + (lastErr ? ' (' + lastErr + ')' : '') + ' — never invented; verify county assessor/recorder before contract' };
  if (uniq.length > 1 && new Set(uniq.map(r => r.legal)).size > 1)
    return { found: false, legal: 'NOT FOUND', apn: null, county: prov.county, source: prov.source, ambiguous: uniq.length,
      status: 'NOT FOUND — ' + uniq.length + ' county parcels match this address with different legals; resolve APN with county/title, never guessed' };
  const r = uniq[0];
  if (!r.legal) return { found: false, legal: 'NOT FOUND', apn: r.apn || null, county: prov.county, source: prov.source,
    owner: r.owner || null, mailing: r.mailing || null,
    status: 'APN found in ' + prov.source + ' but legal field empty — NOT FOUND, never invented' };
  return { found: true, legal: r.legal, apn: r.apn || null, county: prov.county, source: prov.source,
    owner: r.owner || null, mailing: r.mailing || null, address: r.address || null,
    subdivision: r.subdivision || null, retrievedAt: new Date().toISOString(),
    status: 'FOUND — ' + prov.source + '; verify vs recorded deed/title before contract (GIS is not title proof)' };
}

exports.handler = async (event) => {
  const headers = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' };
  const json = (c, o) => ({ statusCode: c, headers, body: JSON.stringify(o) });
  if (!ccAuth.isAdmin(event)) return json(401, { error: 'Not signed in.' });
  const q = event.queryStringParameters || {};
  if (!q.street) return json(400, { error: 'street required' });
  try { return json(200, await lookup(q)); }
  catch (e) { return json(200, { found: false, legal: 'NOT FOUND', apn: null, status: 'NOT FOUND — county GIS lookup failed (' + e.message + '), nothing invented' }); }
};
module.exports = { lookup, route, parseStreet, exactMatch, PROVIDERS, handler: exports.handler };
