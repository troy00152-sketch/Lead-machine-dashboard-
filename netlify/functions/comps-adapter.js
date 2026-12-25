// comps-adapter.js — Dec 25 2026 Troy nationwide sold-comps adapter.
// Normalizes every source into Troy's verbatim schema:
// {apn,address,zip,lat,lng,status:'SOLD',propertyType:'SFR',saleDate,
//  salePrice,sqft,beds,baths,yearBuilt,isDistressed,armsLength,
//  source:'jeffco_gis|nc_arcgis|rentcast|csv_sold'}
// County evidence first (free). RentCast OFF completely (Troy Dec 11)
// — config stub only, zero calls, re-enable needs Troy approval.
// Date-cut >365d in deterministic (Stage3 1mi/365d low/manual only,
// never Approved). Adapter
// only feeds it rows with proven distance (null-distance rows held
// out of the pool, counted, never priced).
'use strict';
const evidence = require('./cc-county-evidence');
const { deterministicRefactor } = require('./cc-comps-deterministic');
const num = v => { const n = Number(v); return (v != null && v !== '' && isFinite(n)) ? n : null; };

const RENTCAST_CONFIG = { enabled: false, source: 'rentcast',
  reason: 'RentCast OFF completely (Troy Dec 11, 2026) — stub only, 0 calls, no spend; re-enable needs Troy approval + free/no-overage proof' };
async function rentcastSold() { return { rows: [], calls: 0, config: RENTCAST_CONFIG }; }

function sourceEnum(adapter, source) {
  const s = String(adapter || '') + ' ' + String(source || '');
  if (/jefferson|capture/i.test(s)) return 'jeffco_gis';
  if (/nc-|pitt|onemap|ncpts/i.test(s)) return 'nc_arcgis';
  if (/rentcast/i.test(s)) return 'rentcast';
  return 'csv_sold'; /* other county GIS rows: enum bucket, detail preserved */
}
const INVESTOR_RE=/\b(LLC|TRUST|HOLDINGS|INVESTMENTS?|CAPITAL|HOMES|PROPERTIES)\b/i;
function isInvestorFlipName(name,note){return INVESTOR_RE.test(String(name||''))||/quitclaim/i.test(String(note||''));}
const poolCache=new Map(); /* last valid pool per address/ZIP (process-local) */
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function fetchEvidenceWithRetry(q,opts){
  let lastErr=null,best=null;
  for(let attempt=1;attempt<=3;attempt++){ /* initial + up to 2 retries */
    try{
      const ev=await evidence.evidenceFor(q,opts.fetchFn||null,null,{deadlineMs:opts.deadlineMs||25000});
      const rows=(ev&&ev.anchors||[]).length;
      if(!best||rows>(best.anchors||[]).length)best=ev;
      if(rows>=(opts.minRows||1))return{ev,attempts:attempt};
    }catch(e){lastErr=e;}
    if(attempt<3)await sleep((opts.retryBackoffMs!=null?opts.retryBackoffMs:250)*attempt);
  }
  if(best)return{ev:best,attempts:3};
  throw lastErr||new Error('evidence fetch failed');
}
function normalizeRow(a, ctx) {
  ctx = ctx || {};
  const addr = String(a.address || '').toUpperCase().replace(/\s+/g, ' ').trim();
  const zipM = addr.match(/\b(\d{5})(?:-\d{4})?\b/);
  const distressed = a.distressed === true || a.isDistressed === true ||
    /foreclos|reo|short sale|tax deed|auction/i.test(String(a.why || a.condition || a.note || ''));
  return {
    apn: a.apn || a.parcel || null,
    address: addr.split(',')[0].trim(),
    zip: (a.zip && String(a.zip).slice(0, 5)) || (zipM && zipM[1]) || ctx.zip || null,
    lat: num(a.lat), lng: num(a.lng != null ? a.lng : a.lon),
    status: 'SOLD',
    propertyType: /condo/i.test(String(a.propertyType || '')) ? 'Condo'
      : /town/i.test(String(a.propertyType || '')) ? 'Townhome' : 'SFR',
    saleDate: a.date || a.saleDate || null,
    salePrice: num(a.amount != null ? a.amount : a.salePrice),
    sqft: num(a.sqft), beds: num(a.beds), baths: num(a.baths),
    yearBuilt: num(a.yearBuilt),
    isDistressed: distressed,
    armsLength: a.armsLength != null ? a.armsLength === true : !distressed,
    source: sourceEnum(ctx.adapter, a.source || ctx.source),
    sourceDetail: a.source || ctx.source || null,
    distance: num(a.distance), distanceSource: a.distanceSource || null,
    verified: a.verified === true,
    owner: a.owner||a.buyer||a.grantee||null,
    isInvestorFlip: isInvestorFlipName(a.owner||a.buyer||a.grantee, a.why||a.note||a.deedType),
  };
}
function parseCsvSold(text) {
  const lines = String(text || '').trim().split(/\r?\n/);
  if (lines.length < 2) return [];
  const head = lines[0].split(',').map(h => h.trim());
  return lines.slice(1).map(line => {
    const cells = line.split(',').map(c => c.trim());
    const o = {}; head.forEach((h, i) => { o[h] = cells[i]; });
    return normalizeRow({ apn: o.apn, address: o.address, zip: o.zip,
      lat: o.lat, lng: o.lng, date: o.saleDate, amount: o.salePrice,
      sqft: o.sqft, beds: o.beds, baths: o.baths, yearBuilt: o.yearBuilt,
      distressed: /true|1|yes/i.test(o.isDistressed || ''),
      armsLength: !/false|0|no/i.test(o.armsLength || 'true'),
      distance: o.distance }, { adapter: 'csv' });
  }).filter(r => r.address && r.salePrice > 0);
}
/* Subject + anchor coords: record coords first, free Census
   geocoder fallback (house-number matched in censusGeocode). */
async function fillCoords(subjectAddr, rows, fetchFn) {
  const center = await evidence.censusGeocode(subjectAddr, fetchFn).catch(() => null);
  const need = rows.filter(r => r.distance == null && (r.lat == null || r.lng == null)).slice(0, 24);
  if (center && need.length) {
    const pts = await Promise.all(need.map(r =>
      evidence.censusGeocode(r.address + (r.zip ? ' ' + r.zip : ''), fetchFn).catch(() => null)));
    need.forEach((r, i) => { if (pts[i]) { r.lat = pts[i].lat; r.lng = pts[i].lon; } });
  }
  for (const r of rows) {
    if (r.distance == null && center && r.lat != null && r.lng != null) {
      const d = evidence.milesBetween(center, { lat: r.lat, lon: r.lng });
      if (d != null && d > 0.01) { r.distance = d; r.distanceSource = 'US Census geocoder haversine (adapter)'; }
    }
  }
  return center ? { lat: center.lat, lng: center.lon } : null;
}
async function fetchSoldComps(query, opts) {
  opts = opts || {};
  const q = Object.assign({}, query || {});
  if (!q.street && q.address) Object.assign(q, evidence.parseAddress(q.address));
  const subjectAddr = q.address || [q.street, q.city, q.state, q.zip].filter(Boolean).join(', ');
  let ev, attempts=0, staleFallback=false;
  if(opts.evidence){ev=opts.evidence;}
  else{const r=await fetchEvidenceWithRetry(q,opts);ev=r.ev;attempts=r.attempts;}
  const cacheKey=String(subjectAddr||'').toUpperCase()+'|'+(q.zip||'');
  const cached=poolCache.get(cacheKey);
  const newCount=(ev.anchors||[]).length;
  if(cached&&cached.count>0&&newCount<cached.count*0.5){
    ev=cached.ev;staleFallback=true;
    console.log('stale_fallback_truncated_fetch: true '+cacheKey+' new='+newCount+' cached='+cached.count);
  }else if(newCount>0){poolCache.set(cacheKey,{ev,count:newCount});}
  const sf = ev.subjectFacts || {};
  const rows = (ev.anchors || []).map(a => normalizeRow(a,
    { adapter: ev.adapter, source: ev.source, zip: q.zip }));
  const subjectCoords = (sf.lat != null && (sf.lng != null || sf.lon != null))
    ? { lat: num(sf.lat), lng: num(sf.lng != null ? sf.lng : sf.lon) }
    : await fillCoords(subjectAddr, rows, opts.fetchFn);
  if (subjectCoords && rows.some(r => r.distance == null && r.lat != null)) {
    for (const r of rows) if (r.distance == null && r.lat != null && r.lng != null) {
      const d = evidence.milesBetween({ lat: subjectCoords.lat, lon: subjectCoords.lng },
        { lat: r.lat, lon: r.lng });
      if (d != null && d > 0.01) { r.distance = d; r.distanceSource = r.distanceSource || 'parcel centroid haversine (adapter)'; }
    }
  }
  const rc = await rentcastSold();
  const pool = rows.filter(r => r.distance != null);
  const heldNoDistance = rows.length - pool.length;
  const subject = { address: subjectAddr, beds: num(sf.beds), baths: num(sf.baths),
    sqft: num(sf.sqft), yearBuilt: num(sf.yearBuilt), apn: sf.apn || null,
    lat: subjectCoords && subjectCoords.lat, lng: subjectCoords && subjectCoords.lng };
  const det = deterministicRefactor(subject, pool.map(r => Object.assign({}, r, {
    amount: r.salePrice, date: r.saleDate, sold: true, soldStatus: 'recorded sale',
    distressed: r.isDistressed })), opts);
  const byAddr={};rows.forEach(r=>{byAddr[r.address]=r;});
  for(const list of [det.surviving,det.rejected])for(const x of list||[]){
    const m=byAddr[String(x.address||'').toUpperCase().split(',')[0].trim()];
    if(m){x.isInvestorFlip=m.isInvestorFlip;x.owner=m.owner;}
  }
  return { subject, adapter: ev.adapter, county: ev.county || null,
    fetchAttempts:attempts, stale_fallback_truncated_fetch:staleFallback,
    fetched: rows.length, withDistance: pool.length, heldNoDistance,
    verified: ev.verifiedAnchorCount || 0, rows, rentcast: rc,
    deterministic: det,
    /* Approved is the separate exact-3 + listing gate in
       gemini-comps/cc-offer-loi — adapter never stamps it. */
    approved: false, approvedNote: 'NOT APPROVED by adapter — exact-3/listing gate decides' };
}
module.exports = { fetchSoldComps, normalizeRow, parseCsvSold, rentcastSold, RENTCAST_CONFIG, sourceEnum, isInvestorFlipName, fetchEvidenceWithRetry, _poolCache:poolCache };
