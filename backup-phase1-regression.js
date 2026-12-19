'use strict';
const assert=require('assert');const crypto=require('crypto');
const B=require('./netlify/functions/cc-backup');
function fakeStore(){const m=new Map();return{
 async list(o){const p=(o&&o.prefix)||'';return{blobs:[...m.keys()].filter(k=>k.startsWith(p)).map(key=>({key}))};},
 async get(k,o){if(!m.has(k))return null;const v=m.get(k);
  if(o&&o.type==='json')return JSON.parse(Buffer.from(v).toString());
  if(o&&o.type==='arrayBuffer'){const b=Buffer.from(v);return b.buffer.slice(b.byteOffset,b.byteOffset+b.byteLength);}
  return v;},
 async set(k,v){m.set(k,Buffer.isBuffer(v)?v:Buffer.from(String(v)));},
 async setJSON(k,v){m.set(k,Buffer.from(JSON.stringify(v)));},
 async delete(k){m.delete(k);},_m:m};}
(async()=>{
 let n=0;const t=(name,fn)=>{fn();n++;console.log('ok',name);};
 const key=crypto.randomBytes(32);
 t('inventory covers critical stores, caches excluded',()=>{
  for(const s of ['cc-conversations','cc-enrollments','cc-contract-signing','closing-tracker','cc-learning'])assert(B.PROTECTED.includes(s),s);
  assert(!B.PROTECTED.includes('realie-cache'));assert(B.PROTECTED.length>=30);});
 t('encrypt/decrypt roundtrip, tamper fails',()=>{
  const e=B.encrypt(Buffer.from('secret seller data'),key);
  assert(!e.data.includes('secret'));assert.strictEqual(B.decrypt(e,key).toString(),'secret seller data');
  const bad={...e,data:Buffer.from('x'.repeat(20)).toString('base64')};
  assert.throws(()=>B.decrypt(bad,key));});
 t('key parsing: 64-hex ok, missing/short null',()=>{
  assert.strictEqual(B.keyFromEnv({BACKUP_ENCRYPTION_KEY:'a'.repeat(64)}).length,32);
  assert.strictEqual(B.keyFromEnv({}),null);assert.strictEqual(B.keyFromEnv({BACKUP_ENCRYPTION_KEY:'short'}),null);});
 const stores={};const getStore=name=>stores[name]||(stores[name]=fakeStore());
 await getStore('cc-conversations').setJSON('thread:1',{name:'Maria',msgs:['hi']});
 await getStore('cc-enrollments').setJSON('c1',{phone:'3175550100'});
 const run=await B.runBackup(getStore,key,{stores:['cc-conversations','cc-enrollments']});
 t('backup run manifest counts/checksums',()=>{
  assert.strictEqual(run.complete,true);assert.strictEqual(run.done,2);
  assert(run.entries.every(e=>e.records===1&&/^[0-9a-f]{64}$/.test(e.sha256)));});
 const drill=await B.restoreDrill(getStore,key,{});
 t('restore drill into test stores only, counts match',()=>{
  assert.strictEqual(drill.passed,2);assert.strictEqual(drill.total,2);
  assert(stores['cc-restore-test-cc-conversations']._m.has('thread:1'));});
 const restored=await getStore('cc-restore-test-cc-conversations').get('thread:1',{type:'json'});
 t('restored record content identical',()=>assert.deepStrictEqual(restored,{name:'Maria',msgs:['hi']}));
 const manifest=await getStore(B.VAULT).get('manifest',{type:'json'});
 const drills=await getStore(B.VAULT).get('drills',{type:'json'});
 const st=B.statusSummary(manifest,drills,true);
 t('status summary honest counts/RPO/RTO',()=>{
  assert.strictEqual(st.protectedStores,2);assert(st.totalProtected>=30);
  assert(/24h/.test(st.rpo));assert(st.lastDrill.passed===2);});
 // Dec 19 live bug: stores 'Loading forever' — status must time-box vault
 // reads and degrade honestly; page must render error+Retry, never hang.
 const hangStore=()=>({get:()=>new Promise(()=>{})});
 const t0=Date.now();const hs=await B.safeStatus(hangStore,false,150);
 t('status: hanging vault times out, inventory still returned',()=>{
  assert(Date.now()-t0<3000);assert(Array.isArray(hs.inventory)&&hs.inventory.length>=30);
  assert(/timed out/.test(hs.warning));assert.strictEqual(hs.protectedStores,0);});
 const throwStore=()=>({get:async()=>{throw new Error('blobs down');}});
 const ts=await B.safeStatus(throwStore,true,150);
 t('status: vault error degrades to warning, not 500/hang',()=>{
  assert(/blobs down/.test(ts.warning));assert.strictEqual(ts.keyConfigured,true);});
 const html=require('fs').readFileSync(__dirname+'/backup.html','utf8');
 t('page: fetch timeout + error render + retry (no Loading forever)',()=>{
  assert(/AbortController/.test(html));assert(/renderError/.test(html));
  assert(/Retry/.test(html));assert(/Array\.isArray\(d\.inventory\)/.test(html));
  assert(!/const r=await fetch\('\/\.netlify\/functions\/cc-backup\?action=status'\)/.test(html));});
 // Dec 19 live bug #2: stray '}' after load(); made the WHOLE inline script
 // a SyntaxError — load() never ran, page stuck on Loading with no Retry.
 // Static string guards cannot catch that; compile the inline script.
 t('page: inline script parses (no stray brace killing load)',()=>{
  const scripts=[...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m=>m[1]);
  assert(scripts.length>=1);
  for(const s of scripts)new (require('vm').Script)(s); // throws on syntax error
  assert(/\nload\(\);\s*$/.test(scripts[scripts.length-1].trimEnd()+'\n'));});
 // Dec 19 live bug #3: status HTTP 403 — schedule was bound to the API
 // function itself; scheduled functions have no public URL. Schedule
 // must live on the wrapper only, API stays admin-HTTP like cc-learning.
 const toml=require('fs').readFileSync(__dirname+'/netlify.toml','utf8');
 t('toml: schedule on wrapper, NOT on cc-backup API',()=>{
  const api=/\[functions\."cc-backup"\]([^\[]*)/.exec(toml)[1];
  assert(!/schedule/.test(api),'cc-backup must not be scheduled');
  const wrap=/\[functions\."cc-backup-scheduled"\]([^\[]*)/.exec(toml)[1];
  assert(/schedule = "0 7 \* \* \*"/.test(wrap));});
 const unauth=await B.handler({headers:{},queryStringParameters:{action:'status'},body:JSON.stringify({next_run:'x'})});
 t('api: unauth status 401 even with spoofed next_run body',()=>{
  assert.strictEqual(unauth.statusCode,401);});
 const sched=require('./netlify/functions/cc-backup-scheduled');
 const denied=await sched.handler({headers:{}});
 t('wrapper: non-scheduler invocation 403',()=>assert.strictEqual(denied.statusCode,403));
 t('page: fetch sends credentials like other admin pages',()=>{
  assert(/credentials:'include'/.test(html));});
 // Dec 19 live bug #4: "Vault read failed (environment has not been
 // configured to use Netlify Blobs…)" — cc-backup called getStore()
 // without connectLambda(event), unlike every working function.
 // Behavioral: connectLambda must fire with the event BEFORE getStore.
 t('blobs: connectLambda(event) before getStore, both entries wired',()=>{
  const calls=[];const fakeMod={
   connectLambda(ev){calls.push(['connect',ev]);},
   getStore(name){calls.push(['getStore',name]);return fakeStore();}};
  const ev={headers:{'x-nf-event':'schedule'}};
  const gs=B.getStoreFor(ev,fakeMod);gs(B.VAULT);
  assert.deepStrictEqual(calls[0],['connect',ev],'connectLambda first, with event');
  assert.deepStrictEqual(calls[1],['getStore',B.VAULT]);
  const src=require('fs').readFileSync(__dirname+'/netlify/functions/cc-backup.js','utf8');
  assert(/const getStore=getStoreFor\(event\)/.test(src),'HTTP handler connects');
  assert(/runBackup\(getStoreFor\(event\)/.test(src),'nightly connects');
  assert(!/n=>blobs\.getStore\(n\)/.test(src),'no bare getStore left');
  const wrap=require('fs').readFileSync(__dirname+'/netlify/functions/cc-backup-scheduled.js','utf8');
  assert(/runNightlyBackup\(event\)/.test(wrap),'wrapper passes scheduler event');});
 // Dec 19 live bug #5: backup 35/35, drill timed out, NO progress —
 // old drill did every store/record in one call and saved only at the
 // end, so each click restarted at store #1. Drill must be resumable:
 // timeboxed, progress persisted per chunk (intra-store offset), and a
 // later call resumes instead of rewriting from zero.
 const stores2={};let writes=0;
 const getStore2=name=>stores2[name]||(stores2[name]=(()=>{const s=fakeStore();const orig=s.set;
  s.set=async(k,v)=>{if(name.startsWith('cc-restore-test-')){writes++;await new Promise(r=>setTimeout(r,3));}return orig(k,v);};return s;})());
 for(let i=0;i<30;i++)await getStore2('cc-conversations').setJSON('thread:'+i,{i,msgs:['x'.repeat(50)]});
 await getStore2('cc-enrollments').setJSON('c1',{phone:'3175550100'});
 await B.runBackup(getStore2,key,{stores:['cc-conversations','cc-enrollments']});
 const d1=await B.restoreDrill(getStore2,key,{budgetMs:1,chunkSize:5});
 t('drill: timeboxed partial saves progress, total is all stores',()=>{
  assert.strictEqual(d1.complete,false);assert.strictEqual(d1.total,2);
  assert(d1.partial&&d1.partial.store==='cc-conversations'&&d1.partial.written===5,JSON.stringify(d1.partial));});
 const prog=await getStore2(B.VAULT).get('drill-progress',{type:'json'});
 t('drill: progress persisted in vault for resume',()=>{
  assert(prog&&prog.partial&&prog.partial.offset===5);});
 let dLast=d1,rounds=1;
 while(!dLast.complete&&rounds<20){dLast=await B.restoreDrill(getStore2,key,{budgetMs:1,chunkSize:5});rounds++;}
 t('drill: repeated calls resume and complete, no rewrite from zero',()=>{
  assert.strictEqual(dLast.complete,true);assert.strictEqual(dLast.passed,2);
  assert.strictEqual(writes,31,'each record written exactly once across resumes, got '+writes);
  assert(stores2['cc-restore-test-cc-conversations']._m.size===30);});
 const dAgain=await B.restoreDrill(getStore2,key,{budgetMs:1,chunkSize:5});
 t('drill: already-verified stores skipped on re-run',()=>{
  assert.strictEqual(dAgain.complete,true);assert.strictEqual(writes,31);});
 t('page: drill auto-continues rounds until complete',()=>{
  assert(/round<=40/.test(html)&&/d\.drill\.complete/.test(html));});
 // Offsite (Troy approved Google Drive Dec 19): chunked encrypted export,
 // chunked import staging, drill from staged import into
 // cc-restore-test-offsite-* ONLY, offsite status recorded.
 const meta=await B.exportMeta(getStore2);
 t('offsite: export meta lists backed-up stores + records',()=>{
  assert.strictEqual(meta.format,'cc-encrypted-backup-archive');
  assert.strictEqual(meta.totalStores,2);assert.strictEqual(meta.totalRecords,31);});
 const archive={format:meta.format,version:1,exportedAt:meta.exportedAt,stores:{}};
 for(const s of meta.stores){let offset=0,data='',first=null;
  while(offset!==null){const c=await B.exportChunk(getStore2,s.store,offset,64);
   if(!first)first=c;data+=c.data;offset=c.nextOffset;}
  archive.stores[s.store]={entry:first.entry,enc:{iv:first.iv,tag:first.tag,data}};}
 t('offsite: chunked export reassembles, still encrypted',()=>{
  const enc=archive.stores['cc-conversations'].enc;
  assert(!enc.data.includes('thread:1'));
  const plain=JSON.parse(B.decrypt(enc,key).toString());
  assert.strictEqual(plain.records.length,30);});
 await assert.rejects(()=>B.exportChunk(getStore2,'realie-cache',0,10),/Unknown store/);
 n++;console.log('ok offsite: export rejects cache/unknown store');
 const importId='imp-test1234';
 for(const name of Object.keys(archive.stores)){const s=archive.stores[name];
  for(let off=0;off<s.enc.data.length;off+=100)
   await B.importChunk(getStore2,{importId,store:name,offset:off,data:s.enc.data.slice(off,off+100),
    entry:s.entry,iv:s.enc.iv,tag:s.enc.tag,totalLength:s.enc.data.length});}
 const od=await B.restoreDrill(getStore2,key,{source:'offsite',importId,stores:Object.keys(archive.stores)});
 t('offsite: drill from staged import passes, test stores only',()=>{
  assert.strictEqual(od.complete,true);assert.strictEqual(od.passed,2);
  assert(stores2['cc-restore-test-offsite-cc-conversations']._m.size===30);
  assert(stores2['cc-conversations']._m.size===30,'production untouched');});
 const osRec=await getStore2(B.VAULT).get('offsite-status',{type:'json'});
 t('offsite: drill result recorded in offsite status',()=>{
  assert(osRec&&osRec.drill&&osRec.drill.complete===true&&osRec.drill.records===31);});
 const st2=B.statusSummary(manifest,drills,true,{destination:'Google Drive',stores:2,records:31,drill:osRec.drill});
 t('offsite: status summary carries offsite block',()=>{
  assert.strictEqual(st2.offsite.destination,'Google Drive');
  assert.strictEqual(st2.offsite.drill.passed,2);});
 // Tampered import must fail drill, never pass.
 const badId='imp-bad12345';
 for(const name of Object.keys(archive.stores)){const s=archive.stores[name];
  const bad=Buffer.from('x'.repeat(40)).toString('base64');
  await B.importChunk(getStore2,{importId:badId,store:name,offset:0,data:bad,
   entry:s.entry,iv:s.enc.iv,tag:s.enc.tag,totalLength:bad.length});}
 const bd=await B.restoreDrill(getStore2,key,{source:'offsite',importId:badId,stores:Object.keys(archive.stores)});
 t('offsite: tampered archive drill fails honestly',()=>{
  assert.strictEqual(bd.complete,false);assert.strictEqual(bd.passed,0);});
 // Dec 19 live bug #6: offsite drill completed 17/17 on a 35-store
 // archive. importChunk RMW'd one shared 'index' key per chunk; Blobs
 // eventual consistency let stale reads overwrite earlier stores, and
 // drill total came from that shrunken index. Fix: per-store meta only,
 // discovery by listing meta keys, total = archive's expected list.
 const src2=require('fs').readFileSync(__dirname+'/netlify/functions/cc-backup.js','utf8');
 t('offsite bug6: importChunk does no shared-index read-modify-write',()=>{
  const body=/async function importChunk[\s\S]*?\n}/.exec(src2)[0];
  assert(!/\/index'/.test(body),'index RMW must be gone from importChunk');});
 // Simulate the live loss: legacy index holds only ONE of two stores,
 // meta keys hold both — discovery must recover both.
 await getStore2(B.VAULT).setJSON('offsite-import/'+importId+'/index',
  [{store:'cc-conversations',entry:archive.stores['cc-conversations'].entry}]);
 const disc=await B.discoverImportEntries(getStore2,importId);
 t('offsite bug6: discovery recovers stores the stale index lost',()=>{
  assert(disc['cc-conversations']&&disc['cc-enrollments'],Object.keys(disc).join(','));});
 const od2=await B.restoreDrill(getStore2,key,{source:'offsite',importId,stores:Object.keys(archive.stores)});
 t('offsite bug6: drill total is expected list, completes 2/2',()=>{
  assert.strictEqual(od2.total,2);assert.strictEqual(od2.passed,2);assert.strictEqual(od2.complete,true);});
 // Expected store not yet discovered = pending/missing, NEVER complete.
 const od3=await B.restoreDrill(getStore2,key,{source:'offsite',importId:'imp-notyet123',
  stores:['cc-conversations','cc-enrollments','cc-contract-signing']});
 t('offsite bug6: undiscovered expected stores block complete',()=>{
  assert.strictEqual(od3.total,3);assert.strictEqual(od3.complete,false);
  assert.strictEqual(od3.missing,3);});
 t('page: offsite drill passes archive expected store list',()=>{
  assert(/stores='\+encodeURIComponent\(names\.join/.test(html));
  assert(/d\.drill\.missing/.test(html));});
 t('page: offsite export/import/record controls present',()=>{
  assert(/exportArchive/.test(html)&&/importArchive/.test(html)&&/recordOffsite/.test(html));
  assert(/Offsite \(Google Drive\)/.test(html));assert(/offsite-drill/.test(html));});
 console.log('backup-phase1',n+'/'+n);
})().catch(e=>{console.error(e);process.exit(1);});
