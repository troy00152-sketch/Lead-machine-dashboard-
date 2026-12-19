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
 console.log('backup-phase1',n+'/'+n);
})().catch(e=>{console.error(e);process.exit(1);});
