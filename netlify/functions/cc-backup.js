// cc-backup.js — Phase 1 Enterprise Data Protection (Troy Dec 19 2026).
// Nightly encrypted backup of every business-critical Blobs store into a
// separate vault store in Troy's own Netlify account + downloadable
// encrypted archive for offline keeping. AES-256-GCM, key ONLY from
// BACKUP_ENCRYPTION_KEY env (never in code/chat). Restore goes ONLY to
// cc-restore-test-* stores — production is never overwritten by a drill.
// Resumable: each run backs up stalest stores within a time budget and
// records a manifest (timestamp, counts, sizes, sha256, status).
'use strict';
const crypto=require('crypto');
const ccAuth=require('./cc-auth');
let blobs=null;try{blobs=require('@netlify/blobs');}catch(e){}

const VAULT='cc-backups-vault';
const RETENTION_DAYS=14;
// Inventory (Dec 19 audit of code): critical = business records whose loss
// hurts; important = config/logs; cache = rebuildable, excluded by design.
const INVENTORY=[
 ['cc-conversations','critical','Seller conversations/threads'],
 ['cc-enrollments','critical','Contacts + workflow enrollments'],
 ['cc-contract-signing','critical','Contracts + signatures'],
 ['closing-tracker','critical','Deals/closing records'],
 ['cc-opportunities','critical','Pipeline opportunities'],
 ['cc-offers','critical','Offers'],
 ['cc-appointments','critical','Appointments'],
 ['deal-rooms','critical','Buyer deal rooms'],
 ['buyer-verified','critical','Verified buyer records'],
 ['buyer-contacted','important','Buyer contact log'],
 ['cc-buyer-blast-log','important','Buyer blast log'],
 ['esign-log','critical','E-sign audit log'],
 ['alabama-contracts','critical','Alabama contract records'],
 ['cc-attorney','critical','AI Attorney records/vault'],
 ['cc-learning','critical','AI memory/feedback/knowledge'],
 ['cc-bot-config','critical','Bot configuration'],
 ['cc-workflows','critical','Workflow definitions/state'],
 ['cc-skiptrace','important','Skip-trace records'],
 ['skiptrace-batch','important','Skip-trace batches'],
 ['seller-photos','important','Seller photos'],
 ['cc-dossier','important','Second Brain dossiers'],
 ['cc-tasks','important','Tasks'],
 ['cc-notifications','important','Notifications'],
 ['cc-user-profiles','important','User profiles'],
 ['cc-frontier','important','Frontier modules'],
 ['direct-mail-templates','important','Direct mail templates'],
 ['direct-mail-log','important','Direct mail log'],
 ['cc-email-loi-log','important','Email LOI log'],
 ['cc-dialer','important','Dialer state'],
 ['cc-snippets','important','Message snippets'],
 ['client-status','important','Resale client status'],
 ['client-brand-overrides','important','Resale branding'],
 ['reliability','important','Reliability/watchdog records'],
 ['cc-legal-cache','cache','Legal research cache — excluded'],
 ['cc-comps-cache','cache','Comps cache — excluded'],
 ['realie-cache','cache','Realie cache — excluded'],
 ['generated-images','cache','Generated images — excluded'],
 ['heygen-videos','cache','HeyGen videos — excluded'],
 ['cc-push-subscriptions','cache','Push subscriptions — excluded'],
 ['cc-hl-sync-queue','cache','Legacy HighLevel queue — excluded'],
 ['cc-bot-retry-queue','cache','Transient retry queue — excluded'],
 ['cc-bot-drafts','cache','Bot drafts — excluded'],
 ['cc-live-call-drafts','cache','Call drafts — excluded'],
 ['cc-missed-call-texter','cache','Missed-call state (OFF) — excluded'],
 ['cc-optout-sweep','cache','Sweep state — excluded'],
 ['cc-pipeline-poller','cache','Poller state — excluded'],
 ['cc-revival-nurture','important','Revival nurture state'],
 ['cc-trigger-links','important','Trigger links'],
 ['cc-deal-stages','critical','Manual pipeline stage overrides'],
 ['cc-calendar','important','Calendar records'],
 ['cc-buyer-activity','important','Buyer activity log'],
 ['cc-sop-kb','important','SOP knowledge base'],
 ['cc-master-brain','important','Master Brain state'],
 ['cc-market-intel','important','Market intelligence state'],
 ['cc-dominance','important','National dominance state'],
];
const PROTECTED=INVENTORY.filter(x=>x[1]!=='cache').map(x=>x[0]);

function keyFromEnv(env){
 const raw=(env||process.env).BACKUP_ENCRYPTION_KEY||'';
 if(!raw)return null;
 const buf=/^[0-9a-f]{64}$/i.test(raw)?Buffer.from(raw,'hex'):Buffer.from(raw,'base64');
 return buf.length===32?buf:null;
}
function encrypt(buf,key){
 const iv=crypto.randomBytes(12);
 const c=crypto.createCipheriv('aes-256-gcm',key,iv);
 const enc=Buffer.concat([c.update(buf),c.final()]);
 return {iv:iv.toString('base64'),tag:c.getAuthTag().toString('base64'),data:enc.toString('base64')};
}
function decrypt(obj,key){
 const d=crypto.createDecipheriv('aes-256-gcm',key,Buffer.from(obj.iv,'base64'));
 d.setAuthTag(Buffer.from(obj.tag,'base64'));
 return Buffer.concat([d.update(Buffer.from(obj.data,'base64')),d.final()]);
}
const sha256=b=>crypto.createHash('sha256').update(b).digest('hex');

// Dec 20, 2026 live bug (r2 Run-now timeout x4, cycle stuck 7/42):
// the 20s budget was checked ONLY between stores, so one huge store
// (cc-conversations ~15.9k records / cc-enrollments ~17.1k, read 10 at
// a time = ~1,600 sequential Blobs batches) started inside the budget
// and ran straight past Netlify's 26s synchronous kill and the page's
// 30s abort. The kill landed before the end-of-run manifest write, so
// even the 7 new stores that DID back up never counted as protected,
// and every retry hit the same stalest huge store first — permanent
// head-of-line blocking, zero advance. Fix: (a) reads run 50-wide,
// (b) every store gets a cooperative deadline checked between read
// chunks — a store that cannot finish in time is DEFERRED (recorded,
// not marked done) and smaller stores behind it still run, (c) the
// manifest + cycle persist after EVERY store, so a platform kill can
// never again erase progress already made, and (d) the full cycle
// runs in cc-backup-run-background.js (15-min background budget)
// where a huge store simply finishes. Sync rounds stay honest partials.
class StoreDeferredError extends Error{
 constructor(name){super('store '+name+' deferred: exceeds this round\'s time budget');this.deferred=true;this.store=name;}
}
async function readStoreRecords(store,deadlineAt,parallelism){
 // Follow list() cursors to the end (sweep E): a single list() page
 // silently truncates large stores (cc-conversations / cc-enrollments),
 // which would make a 'complete' backup quietly incomplete.
 const width=Math.max(1,parallelism||50);
 const keys=await listAllKeys(store,undefined);
 const records=[];
 for(let i=0;i<keys.length;i+=width){
  if(deadlineAt&&Date.now()>deadlineAt)throw new StoreDeferredError('(read)');
  const chunk=keys.slice(i,i+width);
  const got=await Promise.all(chunk.map(async k=>{
   const v=await store.get(k,{type:'arrayBuffer'});
   return {key:k,value:v?Buffer.from(v).toString('base64'):null};
  }));
  records.push(...got.filter(r=>r.value!==null));
 }
 return records;
}

async function backupStore(getStore,name,key,stamp,deadlineAt,parallelism){
 let records;
 try{records=await readStoreRecords(getStore(name),deadlineAt,parallelism);}
 catch(e){if(e&&e.deferred)throw new StoreDeferredError(name);throw e;}
 // Encrypt + vault write of a huge payload is not free either: if the
 // read consumed the budget, defer instead of dying mid-write.
 if(deadlineAt&&Date.now()>deadlineAt)throw new StoreDeferredError(name);
 const plain=Buffer.from(JSON.stringify({store:name,at:stamp,records}),'utf8');
 const enc=encrypt(plain,key);
 const entry={store:name,at:stamp,records:records.length,plainBytes:plain.length,
  sha256:sha256(plain),status:'ok'};
 await getStore(VAULT).setJSON('backup/'+stamp.slice(0,10)+'/'+name,{entry,enc});
 return entry;
}

async function runBackup(getStore,key,opts){
 opts=opts||{};
 // Sync default returns well inside the 26s platform kill (manifest +
 // retention writes still need room); the background worker passes a
 // 12-minute budget + per-store budget where huge stores finish whole.
 const budgetMs=opts.budgetMs||18000;
 const storeBudgetMs=opts.storeBudgetMs||12000;
 const parallelism=opts.parallelism||50;
 const start=Date.now();
 const stamp=new Date().toISOString();
 const manifestKey='manifest';
 const targets=[...new Set((opts.stores&&opts.stores.length?opts.stores:PROTECTED)
  .filter(n=>PROTECTED.includes(n)))];
 let manifest=[];try{manifest=(await getStore(VAULT).get(manifestKey,{type:'json'}))||[];}catch(e){}
 const lastOk={};for(const m of manifest)for(const e of (m.entries||[]))if(e.status==='ok'&&!lastOk[e.store])lastOk[e.store]=e.at;
 /* Cumulative cycle (Dec 20, 2026 — 35/42, 7 new stores pending first
    backup): completion used to require ALL stores inside ONE 20s
    round, so once the inventory outgrew the budget a run could never
    read complete and the page looped re-backing the stalest stores
    while the 7 never-backed-up stores waited behind them. Now a
    cycle persists in the vault: each round backs up stores not yet
    done IN THIS CYCLE — never-backed-up first, then stalest — and
    done/total/complete are cumulative over the cycle, so repeated
    rounds (page auto-continue or nightly) provably reach 42/42.
    A completed cycle is kept for status; the next run starts fresh. */
 const cycleKey='backup-cycle';
 let cycle=null;try{cycle=await getStore(VAULT).get(cycleKey,{type:'json'});}catch(e){}
 const sameTargets=cycle&&Array.isArray(cycle.targets)&&cycle.targets.length===targets.length
  &&targets.every(t=>cycle.targets.includes(t));
 if(!sameTargets||cycle.complete||!cycle.done||typeof cycle.done!=='object')
  cycle={startedAt:stamp,targets,done:{},complete:false,completedAt:null};
 const pendingBefore=targets.filter(n=>!cycle.done[n]);
 const order=pendingBefore.slice().sort((a,b)=>{
  const an=lastOk[a]?1:0,bn=lastOk[b]?1:0;
  if(an!==bn)return an-bn; // never-backed-up (first backup) first
  return String(lastOk[a]||'').localeCompare(String(lastOk[b]||''));
 });
 const entries=[];
 // The run entry lives in the manifest from the start and is
 // re-persisted after EVERY store (with the cycle): progress already
 // made survives a platform kill mid-next-store, and protectedStores
 // (derived from manifest ok-entries) advances immediately instead of
 // only when a whole round returns.
 const run={at:stamp,entries,complete:false,done:0,total:targets.length,
  roundDone:0,pending:pendingBefore.slice(),deferred:[],
  firstBackupPending:targets.filter(n=>!lastOk[n]),
  protectedStores:targets.filter(n=>lastOk[n]).length,
  cycleStartedAt:cycle.startedAt};
 manifest.unshift(run);manifest=manifest.slice(0,60);
 const refreshRun=()=>{
  const doneCount=targets.filter(n=>cycle.done[n]).length;
  cycle.complete=doneCount>=targets.length;
  if(cycle.complete&&!cycle.completedAt)cycle.completedAt=new Date().toISOString();
  run.complete=cycle.complete;run.done=doneCount;
  run.roundDone=entries.filter(e=>e.status==='ok').length;
  run.pending=targets.filter(n=>!cycle.done[n]);
  run.deferred=entries.filter(e=>e.status==='deferred').map(e=>e.store);
  run.firstBackupPending=targets.filter(n=>!lastOk[n]);
  run.protectedStores=targets.filter(n=>lastOk[n]).length;
 };
 const saveProgress=async()=>{
  refreshRun();
  try{await getStore(VAULT).setJSON(manifestKey,manifest);}catch(e){}
  try{await getStore(VAULT).setJSON(cycleKey,cycle);}catch(e){}
 };
 for(const name of order){
  // Budget gate before EVERY store — including the first. The old
  // `&&entries.length` exemption is what let a huge head store run
  // unbounded; deferral below is what keeps it from blocking others.
  if(Date.now()-start>budgetMs)break;
  const deadlineAt=Math.min(Date.now()+storeBudgetMs,start+budgetMs);
  try{const e=await backupStore(getStore,name,key,stamp,deadlineAt,parallelism);
   entries.push(e);cycle.done[name]=e.at;lastOk[name]=e.at;}
  catch(e){
   if(e&&e.deferred)entries.push({store:name,at:stamp,status:'deferred',
    error:'Too large for this round\'s time budget — finishes in the background backup run.'});
   else entries.push({store:name,at:stamp,status:'failed',error:String(e&&e.message||e).slice(0,200)});
  }
  await saveProgress();
 }
 refreshRun();
 await saveProgress();
 // Retention only with time to spare: listing/deleting vault keys
 // after the budget is spent is how a finished round used to die
 // before answering. Skipped retention is picked up next run.
 if(Date.now()-start<=budgetMs){
  try{
   const vaultKeys=await listAllKeys(getStore(VAULT),'backup/');
   const cutoff=new Date(Date.now()-RETENTION_DAYS*864e5).toISOString().slice(0,10);
   for(const k of vaultKeys){
    if(Date.now()-start>budgetMs)break;
    const day=(k.split('/')[1]||'');
    if(day&&day<cutoff)await getStore(VAULT).delete(k);
   }
  }catch(e){}
 }
 return run;
}

// Restore drill — RESUMABLE + TIMEBOXED (Dec 19 live bug #5: backup hit
// 35/35 but drill timed out with no progress). Old drill rewrote every
// record of every store sequentially in ONE call, read every record
// back, and saved results only at the very end — a 26s function timeout
// (or the page's 30s abort) lost everything, and the next click restarted
// at store #1 forever. Now: a time budget like runBackup, progress
// persisted to the vault after every chunk (intra-store offset included,
// so one huge store like cc-conversations resumes mid-store), parallel
// chunk writes, and verification by restored-key count + sha256 of the
// decrypted payload + deterministic sample read-back instead of a full
// second pass over every record. Stores already drilled ok against the
// SAME backup entry are skipped; a newer backup re-drills that store.
function latestEntries(manifest){
 const latest={};
 for(const m of manifest||[])for(const e of (m.entries||[]))if(e.status==='ok'&&!latest[e.store])latest[e.store]=e;
 return latest;
}
// Offsite (Dec 19, Troy approved Google Drive): encrypted archive export
// is chunked per store (archive >> one function response), import is
// chunked into vault staging, offsite drill decrypts the STAGED import
// and restores ONLY to cc-restore-test-offsite-* — production untouched.
const IMPORT_ID_RE=/^[A-Za-z0-9_-]{8,64}$/;
async function exportMeta(getStore){
 const manifest=(await getStore(VAULT).get('manifest',{type:'json'}))||[];
 const latest=latestEntries(manifest);
 const stores=PROTECTED.filter(n=>latest[n]).map(n=>({store:n,entry:latest[n]}));
 const pending=PROTECTED.filter(n=>!latest[n]);
 return {format:'cc-encrypted-backup-archive',version:1,exportedAt:new Date().toISOString(),
  stores,totalStores:stores.length,totalProtected:PROTECTED.length,
  pending,firstBackupPending:pending,complete:pending.length===0,
  totalRecords:stores.reduce((a,x)=>a+(x.entry.records||0),0)};
}
async function exportChunk(getStore,store,offset,length){
 if(!PROTECTED.includes(store))throw new Error('Unknown store.');
 const manifest=(await getStore(VAULT).get('manifest',{type:'json'}))||[];
 const e=latestEntries(manifest)[store];
 if(!e)throw new Error('No backup for '+store);
 const saved=await getStore(VAULT).get('backup/'+e.at.slice(0,10)+'/'+store,{type:'json'});
 if(!saved||!saved.enc)throw new Error('backup payload missing in vault');
 const off=Math.max(0,offset|0),len=Math.min(Math.max(1,length|0||800000),1000000);
 const data=saved.enc.data.slice(off,off+len);
 const next=off+data.length<saved.enc.data.length?off+data.length:null;
 return {store,entry:e,iv:saved.enc.iv,tag:saved.enc.tag,offset:off,nextOffset:next,
  totalLength:saved.enc.data.length,data};
}
async function importChunk(getStore,body){
 const {importId,store,offset,data,entry,iv,tag,totalLength}=body||{};
 if(!IMPORT_ID_RE.test(importId||''))throw new Error('Bad importId.');
 if(!PROTECTED.includes(store))throw new Error('Unknown store.');
 if(!Number.isInteger(offset)||offset<0)throw new Error('Bad offset.');
 if(typeof data!=='string'||data.length>1200000)throw new Error('Chunk too large.');
 const vault=getStore(VAULT);
 await vault.set('offsite-import/'+importId+'/'+store+'/chunk-'+String(offset).padStart(12,'0'),data);
 if(entry&&iv&&tag){
  // Per-store meta ONLY — no shared index read-modify-write. Dec 19 live
  // bug #6: every chunk RMW'd one 'index' key; Blobs is eventual-
  // consistency (strong throws in prod, Dec 5 lesson), so stale index
  // reads overwrote stores imported seconds earlier. Archive had 35
  // stores, surviving index had 17, drill falsely completed 17/17.
  // Drill now discovers stores from these meta keys by listing.
  await vault.setJSON('offsite-import/'+importId+'/'+store+'/meta',{store,entry,iv,tag,totalLength});
 }
 return {ok:true,store,offset,bytes:data.length};
}
async function listAllKeys(store,prefix){
 // Follow cursors to the end; dedupe overlapping pages; a repeating
 // cursor is an error, never an infinite loop or a silent truncation
 // (a truncated listing would make a backup/drill falsely complete).
 const keys=[];const seen=new Set();const seenCursors=new Set();let cursor;
 do{
  const opts={};if(prefix)opts.prefix=prefix;if(cursor)opts.cursor=cursor;
  const res=await store.list(opts);
  for(const b of ((res&&res.blobs)||[])){
   const k=typeof b==='string'?b:b&&b.key;
   if(k&&!seen.has(k)){seen.add(k);keys.push(k);}
  }
  cursor=res&&res.cursor?res.cursor:null;
  if(cursor){
   if(seenCursors.has(cursor))throw new Error('Blobs list cursor repeated — refusing a possibly truncated listing.');
   seenCursors.add(cursor);
  }
 }while(cursor);
 return keys;
}
async function discoverImportEntries(getStore,importId){
 // Union of per-store meta keys (authoritative, no RMW) + legacy index
 // (pre-fix imports). Listing can lag under eventual consistency, so
 // callers must treat a short list as pending, never as complete.
 const vault=getStore(VAULT);const latest={};
 try{
  const idx=(await vault.get('offsite-import/'+importId+'/index',{type:'json'}))||[];
  for(const x of idx)if(x&&x.store&&x.entry)latest[x.store]=x.entry;
 }catch(e){}
 const prefix='offsite-import/'+importId+'/';
 let keys=[];try{keys=await listAllKeys(vault,prefix);}catch(e){}
 const metaKeys=keys.filter(k=>k.endsWith('/meta'));
 await Promise.all(metaKeys.map(async k=>{
  const store=k.slice(prefix.length,-'/meta'.length);
  if(!PROTECTED.includes(store))return;
  try{const meta=await vault.get(k,{type:'json'});
   if(meta&&meta.entry)latest[store]=meta.entry;}catch(e){}
 }));
 return latest;
}
async function assembleImport(getStore,importId,store){
 const vault=getStore(VAULT);
 const meta=await vault.get('offsite-import/'+importId+'/'+store+'/meta',{type:'json'});
 if(!meta)throw new Error('import meta missing for '+store);
 const keys=(await listAllKeys(vault,'offsite-import/'+importId+'/'+store+'/chunk-')).sort();
 let data='';
 for(const k of keys){const v=await vault.get(k,{type:'arrayBuffer'});data+=Buffer.from(v).toString('utf8');}
 if(meta.totalLength&&data.length!==meta.totalLength)
  throw new Error('import incomplete for '+store+': '+data.length+'/'+meta.totalLength);
 return {entry:meta.entry,enc:{iv:meta.iv,tag:meta.tag,data}};
}
async function restoreDrill(getStore,key,opts){
 opts=opts||{};const budgetMs=opts.budgetMs||20000;const chunkSize=opts.chunkSize||25;
 const start=Date.now();const over=()=>Date.now()-start>budgetMs;
 const offsite=opts.source==='offsite';
 if(offsite&&!IMPORT_ID_RE.test(opts.importId||''))throw new Error('Bad importId.');
 const progressKey=offsite?'offsite-drill-progress-'+opts.importId:'drill-progress';
 const drillsKey=offsite?'offsite-drills':'drills';
 const targetPrefix=offsite?'cc-restore-test-offsite-':'cc-restore-test-';
 let latest;
 if(offsite){
  latest=await discoverImportEntries(getStore,opts.importId);
 }else{
  const manifest=(await getStore(VAULT).get('manifest',{type:'json'}))||[];
  latest=latestEntries(manifest);
 }
 // Offsite total = the archive's expected store list (page passes it),
 // defaulting to ALL protected stores — never just whatever the import
 // index/listing happens to show yet. A short discovery reads pending,
 // not complete (Dec 19 bug #6: 17/17 false-complete on a 35 archive).
 const expected=Array.isArray(opts.stores)&&opts.stores.length
  ?[...new Set(opts.stores.filter(s=>PROTECTED.includes(s)))]
  :PROTECTED.slice(); // ALL 42: a store with no backup is missing/no-backup and blocks complete — never a 35/35 false-complete
 const names=expected.slice(0,opts.limit||50);
 let state=null;try{state=await getStore(VAULT).get(progressKey,{type:'json'});}catch(e){}
 if(!state||typeof state!=='object'||!state.results)state={startedAt:new Date().toISOString(),results:{},partial:null};
 let progressed=false;
 const save=async()=>{
  const results=names.map(n=>state.results[n]||{store:n,status:'pending'});
  const drill={at:new Date().toISOString(),startedAt:state.startedAt,results,
   passed:results.filter(r=>r.status==='ok').length,total:names.length,
   missing:results.filter(r=>r.status==='no-backup'||r.status==='pending').length,
   complete:names.length>0&&names.length===expected.length&&results.every(r=>r.status==='ok'),
   expectedTotal:expected.length,
   partial:state.partial?{store:state.partial.store,written:state.partial.offset,records:state.partial.total}:null};
  await getStore(VAULT).setJSON(progressKey,state);
  let drills=[];try{drills=(await getStore(VAULT).get(drillsKey,{type:'json'}))||[];}catch(e){}
  // Keep ONE rolling entry for this cycle until it completes, then it
  // becomes history; a fresh cycle (newer backups) starts a new entry.
  if(drills[0]&&drills[0].startedAt===state.startedAt)drills[0]=drill;else drills.unshift(drill);
  await getStore(VAULT).setJSON(drillsKey,drills.slice(0,30));
  if(offsite&&drill.complete){
   try{const os=(await getStore(VAULT).get('offsite-status',{type:'json'}))||{};
    os.drill={passed:drill.passed,total:drill.total,complete:true,at:drill.at,importId:opts.importId,
     records:drill.results.reduce((a,r)=>a+(r.records||0),0)};
    await getStore(VAULT).setJSON('offsite-status',os);}catch(e){}
  }
  return drill;
 };
 for(const name of names){
  const e=latest[name];
  if(!e){state.results[name]={store:name,status:'no-backup'};continue;}
  const prev=state.results[name];
  if(prev&&prev.status==='ok'&&prev.backupAt===e.at&&prev.sha256===e.sha256)continue;
  if(over()&&progressed)break; // always make some progress per call
  try{
   const saved=offsite?await assembleImport(getStore,opts.importId,name)
    :await getStore(VAULT).get('backup/'+e.at.slice(0,10)+'/'+name,{type:'json'});
   if(!saved||!saved.enc)throw new Error('backup payload missing in vault');
   const plain=decrypt(saved.enc,key);
   const shaOk=sha256(plain)===e.sha256;
   const parsed=JSON.parse(plain.toString('utf8'));
   const records=parsed.records||[];
   const target=getStore(targetPrefix+name);
   let offset=(state.partial&&state.partial.store===name&&state.partial.backupAt===e.at&&state.partial.sha256===e.sha256)
    ?Math.min(state.partial.offset||0,records.length):0;
   while(offset<records.length){
    const chunk=records.slice(offset,offset+chunkSize);
    await Promise.all(chunk.map(r=>target.set(r.key,Buffer.from(r.value,'base64'))));
    offset+=chunk.length;progressed=true;
    state.partial={store:name,offset,total:records.length,backupAt:e.at,sha256:e.sha256};
    if(offset<records.length&&over())return save();
   }
   // Verify: restored key count + payload checksum + sample content.
   const restored=(await listAllKeys(target,undefined)).length;
   let sampleOk=true;
   const idx=[...new Set([0,Math.floor(records.length/2),records.length-1].filter(i=>i>=0&&i<records.length))];
   for(const i of idx){
    const v=await target.get(records[i].key,{type:'arrayBuffer'});
    if(!v||Buffer.from(v).toString('base64')!==records[i].value){sampleOk=false;break;}
   }
   const ok=shaOk&&sampleOk&&restored>=records.length;
   state.results[name]={store:name,status:ok?'ok':'mismatch',records:records.length,restored,
    sha256Match:shaOk,sampleMatch:sampleOk,backupAt:e.at,sha256:e.sha256,at:new Date().toISOString()};
   if(state.partial&&state.partial.store===name)state.partial=null;
   await save(); // progress survives a timeout after this store
  }catch(err){
   state.results[name]={store:name,status:'failed',backupAt:e.at,sha256:e.sha256,
    error:String(err&&err.message||err).slice(0,200),at:new Date().toISOString()};
   if(state.partial&&state.partial.store===name)state.partial=null;
   await save();
  }
 }
 return save();
}

function statusSummary(manifest,drills,keyPresent,offsite,cycle){
 const lastOk={};let lastRun=null;
 for(const m of manifest||[]){if(!lastRun)lastRun=m;for(const e of (m.entries||[]))if(e.status==='ok'&&!lastOk[e.store])lastOk[e.store]=e;}
 const protectedCount=PROTECTED.filter(s=>lastOk[s]).length;
 const firstBackupPending=PROTECTED.filter(s=>!lastOk[s]);
 const cycleTargets=cycle&&Array.isArray(cycle.targets)?cycle.targets:null;
 const cycleDone=cycleTargets&&cycle.done?cycleTargets.filter(s=>cycle.done[s]).length:null;
 return {keyConfigured:!!keyPresent,vault:VAULT,retentionDays:RETENTION_DAYS,
  inventory:INVENTORY.map(([store,tier,desc])=>({store,tier,desc,lastBackup:lastOk[store]?lastOk[store].at:null,records:lastOk[store]?lastOk[store].records:null,firstBackupPending:tier!=='cache'&&!lastOk[store]})),
  protectedStores:protectedCount,totalProtected:PROTECTED.length,
  firstBackupPending,needsFirstBackup:firstBackupPending.length,
  firstBackupComplete:firstBackupPending.length===0,
  backupCycle:cycle?{startedAt:cycle.startedAt||null,done:cycleDone,
   total:cycleTargets?cycleTargets.length:null,complete:!!cycle.complete,
   completedAt:cycle.completedAt||null,
   pending:cycleTargets?cycleTargets.filter(s=>!(cycle.done&&cycle.done[s])):[]}:null,
  lastRun:lastRun?{at:lastRun.at,done:lastRun.done,total:lastRun.total,complete:lastRun.complete,
   failed:(lastRun.entries||[]).filter(e=>e.status!=='ok')}:null,
  history:(manifest||[]).slice(0,14).map(m=>({at:m.at,done:m.done,total:m.total,complete:m.complete})),
  lastDrill:(drills&&drills[0])||null,
  offsite:offsite||null,
  rpo:'Up to 24h (nightly; resumable runs finish stalest stores first)',
  rto:'Restore drill target: under 1 hour for critical stores once key + vault access confirmed',
  storageNote:'Encrypted vault in Troy\'s Netlify + independent offsite encrypted archive in Troy\'s Google Drive (private, $0 incremental). No paid service.'};
}

function withTimeout(promise,ms,label){
 return Promise.race([promise,new Promise((_,rej)=>setTimeout(()=>rej(new Error((label||'operation')+' timed out after '+ms+'ms')),ms))]);
}
async function safeStatus(getStore,keyPresent,timeoutMs){
 // Status must NEVER hang or 500 the page into 'Loading forever':
 // vault reads are time-boxed and any failure degrades to an honest
 // empty summary + warning the UI renders, inventory still listed.
 const ms=timeoutMs||8000;let warning=null;
 const read=async k=>{try{return (await withTimeout(getStore(VAULT).get(k,{type:'json'}),ms,'vault '+k+' read'))||[];}
  catch(e){warning='Vault read failed ('+String(e&&e.message||e).slice(0,160)+') — showing inventory with no backup history yet.';return[];}};
 const [manifest,drills,offsite,cycle]=await Promise.all([read('manifest'),read('drills'),read('offsite-status'),read('backup-cycle')]);
 const out=statusSummary(Array.isArray(manifest)?manifest:[],Array.isArray(drills)?drills:[],keyPresent,
  offsite&&!Array.isArray(offsite)?offsite:null,
  cycle&&!Array.isArray(cycle)?cycle:null);
 if(warning)out.warning=warning;
 return out;
}
// Blobs context (Dec 19 live bug #4): v1 functions MUST call
// connectLambda(event) before getStore() or getStore throws
// MissingBlobsEnvironmentError ("environment has not been configured
// to use Netlify Blobs") — vault read failed live while every other
// function worked, because they all connect (cc-learning makeStore,
// mail-templates Nov 11 lesson). Applies to BOTH entry points: the
// admin HTTP handler and the scheduled wrapper (cc-missed-call-texter
// / cc-pipeline-poller pass their scheduler event the same way).
function connectBlobs(event,mod){
 const m=mod||blobs;
 if(m&&typeof m.connectLambda==='function'&&event){
  try{m.connectLambda(event);}catch(e){/* best-effort; getStore may still work with ambient context */}
 }
}
function getStoreFor(event,mod){
 const m=mod||blobs;
 connectBlobs(event,m);
 return n=>m.getStore(n);
}
exports.handler=async(event)=>{
 const headers={'Content-Type':'application/json','Cache-Control':'no-store'};
 const json=(c,o)=>({statusCode:c,headers,body:JSON.stringify(o)});
 // HTTP API: full-tier admin only, same as cc-learning/cc-attorney.
 // The nightly schedule lives in cc-backup-scheduled.js — a scheduled
 // function has no public URL (Netlify answers direct HTTP with 403),
 // which is why status 403'd live Dec 19. No next_run auth bypass here:
 // this endpoint IS HTTP-reachable, so a spoofed scheduler body must
 // never skip the admin check.
 if(!ccAuth.isAdmin(event))return json(401,{error:'Not signed in.'});
 if(!blobs)return json(500,{error:'Blobs unavailable.'});
 const getStore=getStoreFor(event);
 const key=keyFromEnv();
 const q=event.queryStringParameters||{};const action=q.action||'status';
 try{
  if(action==='status'){
   return json(200,await safeStatus(getStore,!!key));
  }
  if(!key)return json(200,{error:'BACKUP_ENCRYPTION_KEY not set in Netlify env — backup cannot run. Troy: add a 32-byte key (64 hex chars) in Netlify env vars; never share it in chat.',keyConfigured:false});
  if(action==='run'){
   const run=await runBackup(getStore,key,{});
   return json(200,{run,note:run.complete?('All '+run.total+' protected stores backed up in this cycle and verified by checksum manifest ('+run.done+'/'+run.total+').'):('Partial run (time budget) — '+run.done+'/'+run.total+' done in this cycle, pending: '+(run.pending||[]).join(', ')+((run.deferred||[]).length?'. Deferred (too large for a sync round, finishes in the background run): '+run.deferred.join(', '):'')+'. Progress is saved after every store.')});
  }
  if(action==='drill'){
   const drill=await restoreDrill(getStore,key,{});
   return json(200,{drill,note:drill.complete
    ?'Restore drill complete: every store restored into cc-restore-test-* only, counts + checksums verified. Production untouched.'
    :'Partial drill (time budget) — progress saved in vault; run again to resume where it stopped. Test stores only, production untouched.'});
  }
  if(action==='export-meta')return json(200,await exportMeta(getStore));
  if(action==='export-chunk')
   return json(200,await exportChunk(getStore,q.store,parseInt(q.offset||'0',10),parseInt(q.length||'800000',10)));
  if(action==='import-chunk'){
   let body={};try{body=JSON.parse(event.body||'{}');}catch(e){return json(400,{error:'Bad JSON body.'});}
   return json(200,await importChunk(getStore,body));
  }
  if(action==='offsite-drill'){
   const stores=q.stores?String(q.stores).split(',').map(s=>s.trim()).filter(Boolean):undefined;
   const drill=await restoreDrill(getStore,key,{source:'offsite',importId:q.importId,stores});
   return json(200,{drill,note:drill.complete
    ?'Offsite restore drill complete: archive decrypted, every store restored into cc-restore-test-offsite-* only, counts + checksums verified. Production untouched.'
    :'Partial offsite drill (time budget) — progress saved; run again to resume. Test stores only, production untouched.'});
  }
  if(action==='offsite-record'){
   let body={};try{body=JSON.parse(event.body||'{}');}catch(e){return json(400,{error:'Bad JSON body.'});}
   const prev=(await getStore(VAULT).get('offsite-status',{type:'json'}))||{};
   const rec={...prev,destination:String(body.destination||'Google Drive').slice(0,80),
    fileName:String(body.fileName||'').slice(0,200),fileId:String(body.fileId||'').slice(0,200),
    archiveSha256:/^[0-9a-f]{64}$/i.test(body.archiveSha256||'')?body.archiveSha256:null,
    bytes:Number(body.bytes)||null,stores:Number(body.stores)||null,records:Number(body.records)||null,
    uploadedAt:body.uploadedAt||new Date().toISOString(),verifiedAt:body.verifiedAt||null,
    recordedAt:new Date().toISOString()};
   await getStore(VAULT).setJSON('offsite-status',rec);
   return json(200,{offsite:rec});
  }
  if(action==='download'){
   const manifest=(await getStore(VAULT).get('manifest',{type:'json'}))||[];
   return {statusCode:200,headers:{'Content-Type':'application/json','Content-Disposition':'attachment; filename="cc-backup-manifest.json"'},body:JSON.stringify({exportedAt:new Date().toISOString(),manifest},null,2)};
  }
  return json(400,{error:'Unknown action.'});
 }catch(e){return json(500,{error:String(e&&e.message||e).slice(0,300)});}
};
// Internal nightly entry — called ONLY by cc-backup-scheduled.js after
// it verifies the scheduler shape. Not reachable over HTTP.
async function runNightlyBackup(event){
 if(!blobs)throw new Error('Blobs unavailable.');
 const key=keyFromEnv();
 if(!key)return {ok:false,error:'BACKUP_ENCRYPTION_KEY not set — nightly backup skipped, nothing faked.'};
 const run=await runBackup(getStoreFor(event),key,{});
 return {ok:true,run};
}
module.exports={INVENTORY,PROTECTED,VAULT,encrypt,decrypt,sha256,keyFromEnv,runBackup,restoreDrill,statusSummary,safeStatus,withTimeout,runNightlyBackup,connectBlobs,getStoreFor,latestEntries,exportMeta,exportChunk,importChunk,assembleImport,discoverImportEntries,listAllKeys,readStoreRecords,backupStore,StoreDeferredError,handler:exports.handler};
