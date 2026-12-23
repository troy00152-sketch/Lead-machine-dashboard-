'use strict';
/* Durable buyer-platform persistence — LOCAL/SYNTHETIC ONLY by default.
   Architecture: single-writer JSON document store per namespace with
   write-ahead audit log, atomic rename commit, schema migrations,
   in-memory secondary indexes rebuilt on open, all-or-nothing txns.
   Production namespace is REFUSED unless allowProduction===true is
   passed explicitly (separate Troy authorization; never in tests).
   Sending is always disabled here; eligibility is a computed gate. */
const fs=require('fs'),path=require('path'),crypto=require('crypto');
const SCHEMA_VERSION=2;
const TABLES=['buyers','purchase_history','criteria','verification','scores',
 'match_history','consent_records','engagement','analytics_snapshots'];
const BASIS=Object.freeze({liveIds:6522,reconciled:24608});
const hash=s=>crypto.createHash('sha256').update(s).digest('hex');
function emptyDb(ns){const t={};for(const n of TABLES)t[n]={};
 return{schemaVersion:SCHEMA_VERSION,namespace:ns,basis:{...BASIS},tables:t,audit:[]};}
/* Migrations: v1 (buyers only) -> v2 (all tables + audit + basis) */
function migrate(db){
 if(db.schemaVersion===SCHEMA_VERSION)return db;
 if(db.schemaVersion===1){const d=emptyDb(db.namespace);
  d.tables.buyers=db.tables?.buyers||{};d.audit=db.audit||[];
  d.audit.push({seq:d.audit.length+1,op:'migrate',from:1,to:2,at:null});
  d.schemaVersion=2;return d;}
 throw new Error('unsupported_schema_'+db.schemaVersion);}
function open(dir,namespace='synthetic',opts={}){
 if(!['synthetic','production'].includes(namespace))throw new Error('bad_namespace');
 if(namespace==='production'&&opts.allowProduction!==true)
  throw new Error('production_storage_not_authorized');
 fs.mkdirSync(dir,{recursive:true});
 const file=path.join(dir,`buyer-${namespace}.json`);
 const wal=path.join(dir,`buyer-${namespace}.wal.jsonl`);
 let db;
 if(fs.existsSync(file)){db=migrate(JSON.parse(fs.readFileSync(file,'utf8')));}
 else db=emptyDb(namespace);
 if(db.namespace!==namespace)throw new Error('namespace_mismatch');
 // Recovery: replay WAL entries past last committed audit seq (idempotent by seq)
 let recovered=0;
 if(fs.existsSync(wal)){
  for(const line of fs.readFileSync(wal,'utf8').split('\n').filter(Boolean)){
   const e=JSON.parse(line);
   if(e.seq>db.audit.length){applyEntry(db,e);recovered++;}}}
 const store={dir,namespace,file,wal,db,recovered,
  indexes:{},_failNextWrite:false};
 rebuildIndexes(store);
 store.commit=()=>commit(store);
 store.tx=fn=>tx(store,fn);
 store.put=(table,id,row)=>tx(store,()=>putRow(store,table,id,row));
 store.get=(table,id)=>store.db.tables[table][id]||null;
 store.all=table=>Object.values(store.db.tables[table]);
 store.importBuyers=rows=>importBuyers(store,rows);
 store.eligibility=id=>eligibility(store,id);
 store.analytics=()=>analytics(store);
 store.backup=()=>backup(store);
 store.failNextWrite=()=>{store._failNextWrite=true;};
 return store;}
function rebuildIndexes(s){ // secondary indexes, derived only, never identity
 const ix={byZip:{},byCity:{},byCounty:{},byState:{},byPhone:{},byEmail:{},byStatus:{}};
 for(const b of Object.values(s.db.tables.buyers)){
  (ix.byStatus[b.status]=ix.byStatus[b.status]||[]).push(b.canonicalId);
  for(const l of b.criteria?.locations||[]){
   for(const[k,v]of[['byZip',l.zip],['byCity',l.city],['byCounty',l.county],['byState',l.state]])
    if(v)(ix[k][v]=ix[k][v]||[]).push(b.canonicalId);}
  // Shared phone/email indexes to MULTIPLE ids; never a merge key.
  for(const ph of b.phones||[])(ix.byPhone[ph]=ix.byPhone[ph]||[]).push(b.canonicalId);
  for(const em of b.emails||[])(ix.byEmail[em]=ix.byEmail[em]||[]).push(b.canonicalId);}
 s.indexes=ix;return ix;}
function applyEntry(db,e){ // WAL replay: put/delete ops only
 if(e.op==='put')db.tables[e.table][e.id]=e.row;
 if(e.op==='delete')delete db.tables[e.table][e.id];
 db.audit.push(e);}
function commit(s){
 const body=JSON.stringify(s.db);
 const tmp=s.file+'.tmp';
 if(s._failNextWrite){s._failNextWrite=false;
  throw new Error('simulated_write_failure');} // nothing renamed, WAL intact
 fs.writeFileSync(tmp,body);
 fs.renameSync(tmp,s.file); // atomic
 fs.writeFileSync(s.wal,''); // checkpoint: WAL cleared after durable commit
 rebuildIndexes(s);
 return{bytes:body.length,sha256:hash(body)};}
/* Transaction: snapshot, apply, WAL-append, commit; any failure rolls
   back in-memory state to snapshot (file untouched until rename). */
function tx(s,fn){
 if(s._pending)return fn(); // nested tx joins outer (single commit/rollback)
 const snap=JSON.stringify(s.db);const walBefore=fs.existsSync(s.wal)?fs.readFileSync(s.wal,'utf8'):'';
 const pending=[];
 s._pending=pending;
 try{const r=fn();
  for(const e of pending)fs.appendFileSync(s.wal,JSON.stringify(e)+'\n');
  commit(s);s._pending=null;return r;}
 catch(err){s.db=JSON.parse(snap);s._pending=null;
  fs.writeFileSync(s.wal,walBefore);rebuildIndexes(s);throw err;}}
function putRow(s,table,id,row){
 if(!TABLES.includes(table))throw new Error('bad_table_'+table);
 if(!id)throw new Error('missing_id');
 const e={seq:s.db.audit.length+1,op:'put',table,id,row,at:row?.at||null};
 s.db.tables[table][id]=row;s.db.audit.push(e);
 if(s._pending)s._pending.push(e);return row;}
/* Duplicate import: idempotent upsert by canonicalId ONLY.
   Shared phone/email never merges identities. */
function importBuyers(s,rows){
 let inserted=0,updated=0,unchanged=0;
 tx(s,()=>{for(const r of rows){
  if(!/^CB-[A-Z0-9]+$/.test(r.canonicalId||''))throw new Error('bad_canonicalId');
  const prev=s.db.tables.buyers[r.canonicalId];
  if(!prev){putRow(s,'buyers',r.canonicalId,r);inserted++;}
  else if(JSON.stringify(prev)===JSON.stringify(r))unchanged++;
  else{putRow(s,'buyers',r.canonicalId,r);updated++;}}});
 return{inserted,updated,unchanged,total:Object.keys(s.db.tables.buyers).length};}
function eligibility(s,id){ // computed gate; sending ALWAYS disabled
 const b=s.db.tables.buyers[id];
 const c=s.db.tables.consent_records[id];
 const consent=c?.state||'unknown'; // absent = ineligible
 const eligible=!!(b&&b.status==='live'&&consent==='proven'&&!b.dnd);
 return{canonicalId:id,eligible,consent,send:false,gate:'sending_disabled'};}
function analytics(s){
 const eng=Object.values(s.db.tables.engagement);
 const by={};for(const e of eng)by[e.type]=(by[e.type]||0)+1;
 return{buyers:Object.keys(s.db.tables.buyers).length,
  matches:Object.keys(s.db.tables.match_history).length,
  engagement:eng.length,byType:by,
  uniqueBuyers:new Set(eng.map(e=>e.canonicalId)).size};}
function backup(s){const body=JSON.stringify(s.db);
 const f=path.join(s.dir,`buyer-${s.namespace}.backup.json`);
 fs.writeFileSync(f,body);return{file:f,sha256:hash(body),bytes:body.length};}
function restore(dir,namespace='synthetic',opts={}){
 const f=path.join(dir,`buyer-${namespace}.backup.json`);
 const body=fs.readFileSync(f,'utf8');JSON.parse(body); // validate first
 fs.writeFileSync(path.join(dir,`buyer-${namespace}.json`),body);
 fs.writeFileSync(path.join(dir,`buyer-${namespace}.wal.jsonl`),'');
 return open(dir,namespace,opts);}
module.exports={open,restore,migrate,emptyDb,TABLES,SCHEMA_VERSION,BASIS};
