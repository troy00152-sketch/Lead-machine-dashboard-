'use strict';
/* Production-readiness: adapter/store-swap, canonical import, consent.
   LOCAL/SYNTHETIC ONLY. Production adapter refuses without explicit
   authorization flag; no live data, no sending (send:false always). */
const P=require('./persistence.js');
const BASIS=P.BASIS;
// --- Store adapters: same interface, swap behind it ---
function jsonAdapter(dir,namespace='synthetic',opts={}){
  const s=P.open(dir,namespace,opts);
  return{kind:'json',store:s,get:(t,id)=>s.get(t,id),all:t=>s.all(t),
    put:(t,id,r)=>s.put(t,id,r),tx:f=>s.tx(()=>f(s)),commit:()=>s.commit(),
    eligibility:id=>s.eligibility(id)};}
// Netlify Blobs-shaped adapter (mock in tests; real client injected only
// after Troy authorizes production storage — never constructed here).
function blobsAdapter(client,opts={}){
  if(opts.allowProduction!==true)throw new Error('production_storage_not_authorized');
  if(!client||typeof client.get!=='function'||typeof client.set!=='function')
    throw new Error('blobs_client_required');
  const cache={};
  return{kind:'blobs',
    async get(t,id){const v=await client.get(`${t}/${id}`);return v?JSON.parse(v):null;},
    async put(t,id,r){cache[`${t}/${id}`]=r;await client.set(`${t}/${id}`,JSON.stringify(r));return r;},
    send:false};}
function swapAdapter(from,to){ // store-swap: copy all tables, verify counts
  let copied=0;const counts={};
  for(const t of P.TABLES){const rows=from.all(t);counts[t]=rows.length;
    for(const r of rows){const id=r.canonicalId||r.id;to.put(t,id,r);copied++;}}
  const after={};for(const t of P.TABLES)after[t]=to.all(t).length;
  const ok=P.TABLES.every(t=>counts[t]===after[t]);
  return{copied,counts,after,ok};}
// --- Canonical import: validate, dedupe, counts, rollback, reconcile ---
function validateImport(rows,expected=BASIS){
  const errors=[],seen=new Set();let dup=0;
  for(const r of rows){
    if(!r.canonicalId)errors.push('missing_canonicalId');
    else if(seen.has(r.canonicalId))dup++;
    else seen.add(r.canonicalId);
    if(r.status&&!['live','tombstone','unresolved'].includes(r.status))
      errors.push('bad_status:'+r.canonicalId);}
  const live=rows.filter(r=>r.status==='live').length;
  return{rows:rows.length,unique:seen.size,duplicates:dup,live,
    errors,expected,
    countsMatch:live===expected.liveIds};}
function canonicalImport(adapter,rows,expected=BASIS){
  const v=validateImport(rows,expected);
  if(v.errors.length)return{ok:false,stage:'validation',...v,imported:0};
  const before={};for(const t of P.TABLES)before[t]=adapter.all(t).length;
  const snap=JSON.stringify(adapter.store.db);
  try{
    let imported=0,skipped=0;const seen=new Set();
    adapter.tx(()=>{for(const r of rows){
      if(seen.has(r.canonicalId)){skipped++;continue;}seen.add(r.canonicalId);
      if(adapter.get('buyers',r.canonicalId)){skipped++;continue;} // idempotent
      adapter.store.db.tables.buyers[r.canonicalId]=r;imported++;}});
    const after=adapter.all('buyers').length;
    return{ok:true,imported,skipped,duplicates:v.duplicates,
      reconciliation:{before:before.buyers,after,
        expectedLive:expected.liveIds,
        reconciledRecords:expected.reconciled,
        match:after-before.buyers===imported},send:false};
  }catch(e){ // rollback to snapshot
    adapter.store.db=JSON.parse(snap);adapter.commit();
    return{ok:false,stage:'rollback',error:e.message,imported:0};}}
// --- Consent capture / revocation / eligibility ---
function captureConsent(adapter,canonicalId,rec){
  if(!rec||!rec.source||!rec.capturedAt)
    return{ok:false,reason:'source_and_timestamp_required',eligible:false,send:false};
  const row={canonicalId,state:'proven',source:rec.source,
    capturedAt:rec.capturedAt,evidence:rec.evidence||null};
  adapter.put('consent_records',canonicalId,row);
  return{ok:true,...row,eligible:adapter.eligibility(canonicalId).eligible,send:false};}
function revokeConsent(adapter,canonicalId,at){
  adapter.put('consent_records',canonicalId,
    {canonicalId,state:'revoked',revokedAt:at||null});
  return{ok:true,eligible:false,send:false};}
function eligibility(adapter,canonicalId){ // absent = ineligible
  const e=adapter.eligibility(canonicalId);
  return{...e,send:false};}
module.exports={jsonAdapter,blobsAdapter,swapAdapter,validateImport,
  canonicalImport,captureConsent,revokeConsent,eligibility,BASIS};
