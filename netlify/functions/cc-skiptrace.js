// Owned skip-tracing module (Troy blueprint Dec 16, 2026).
// $0 budget lock: NO paid APIs, NO PropertyReach API 1,000 credits, NO
// scraping. Sources are modular + legal only: imported traced CSV
// (PropertyReach Core 60K flat trace export / county GIS), existing
// Command Center contacts. Paid sources listed disabled:
// "PAID SOURCE — NOT AUTHORIZED". Never invents a number. VERIFIED
// OWNER MOBILE requires owner-link evidence AND mobile-line evidence.
'use strict';
const ccAuth = require('./cc-auth');
let blobs = null;
try { blobs = require('@netlify/blobs'); } catch (e) { blobs = null; }

const STORE = 'cc-skiptrace';
const ENROLL_STORE = 'cc-enrollments';
const BUDGET_USD = 0;
const CATEGORIES = ['VERIFIED OWNER MOBILE','POSSIBLE OWNER MOBILE','MOBILE — OWNER NOT CONFIRMED','LANDLINE','DISCONNECTED','NO MATCH FOUND','NEEDS REVIEW'];
const SOURCES = [
  { id:'propertyreach-60k-csv', name:'PropertyReach Core 60K traced CSV import', cost:'$0 extra (flat plan)', enabled:true },
  { id:'cc-contacts', name:'Existing Command Center contacts match', cost:'$0', enabled:true },
  { id:'county-gis', name:'County / GIS owner records import', cost:'$0', enabled:true },
  { id:'paid-lookup', name:'Paid phone lookup / carrier line check', cost:'PAID SOURCE — NOT AUTHORIZED', enabled:false },
];

function digits(s){const d=String(s||'').replace(/\D/g,'');return d.length===11&&d[0]==='1'?d.slice(1):d;}
function fmt(d){return d.length===10?'('+d.slice(0,3)+') '+d.slice(3,6)+'-'+d.slice(6):d;}
function norm(s){return String(s||'').toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();}
function truthy(v){return v===true||/^(true|yes|y|1)$/i.test(String(v||'').trim());}
function phoneType(t){const s=String(t||'').toLowerCase();
  if(/mob|cell|wireless/.test(s))return 'Mobile';
  if(/land|residential|home|voip/.test(s))return 'Landline';
  return 'Unknown';}

/* Classify one phone. ev: {type, ownerLink:'strong'|'weak'|'none',
   disconnected, dnc, badNumber, activityScore} */
function classify(p){
  const type=phoneType(p.type);
  if(p.disconnected||p.badNumber) return {category:'DISCONNECTED',confidence:90,type};
  if(type==='Landline') return {category:'LANDLINE',confidence:p.ownerLink==='strong'?85:60,type};
  if(type==='Mobile'&&p.ownerLink==='strong') return {category:'VERIFIED OWNER MOBILE',confidence:95,type};
  if(type==='Mobile'&&p.ownerLink==='weak') return {category:'POSSIBLE OWNER MOBILE',confidence:65,type};
  if(type==='Mobile') return {category:'MOBILE — OWNER NOT CONFIRMED',confidence:40,type};
  // Unknown line type: never verified, never text-eligible.
  if(p.ownerLink==='strong') return {category:'NEEDS REVIEW',confidence:50,type};
  return {category:'NEEDS REVIEW',confidence:30,type};
}

function eligibility(ph){
  if(ph.dnc) return 'DO NOT CONTACT — DNC flag';
  if(ph.category==='DISCONNECTED') return 'DO NOT CONTACT — disconnected/bad';
  if(ph.category==='LANDLINE') return 'Call only — never text lane';
  if(ph.category==='VERIFIED OWNER MOBILE') return 'Text-eligible mobile (consent rules still apply)';
  if(ph.category==='POSSIBLE OWNER MOBILE') return 'Verify owner first — not text-eligible yet';
  return 'Not eligible — verify first';
}

/* Normalize an imported row (already header-mapped by client or tests).
   row: {address,city,state,zip,owner,mailing,parcel,source,phones:[{number,type,dnc,lastSeen,ownerName,disconnected}]} */
function normalizeRecord(row, now){
  const owner=String(row.owner||'').trim();
  const seen=new Map(); let dupes=0;
  for(const rp of row.phones||[]){
    const d=digits(rp.number||rp.phone);
    if(d.length!==10) continue;
    if(seen.has(d)){dupes++;continue;}
    const linkName=norm(rp.ownerName||owner);
    const ownerWords=norm(owner).split(' ').filter(w=>w.length>2);
    const ownerLink = rp.ownerLink || (!rp.ownerName ? 'strong'
      : (linkName && ownerWords.length && (linkName===norm(owner)||ownerWords.every(w=>linkName.includes(w))) ? 'strong' : 'weak'));
    // Imported traced phone tied to Owner 1/Contact on the row = strong
    // owner link; a differently-named contact = weak (relative/unconfirmed).
    const c=classify({type:rp.type,ownerLink,disconnected:rp.disconnected,badNumber:rp.badNumber});
    const ph={number:fmt(d),digits:d,type:c.type,category:c.category,confidence:c.confidence,
      ownerLink,source:rp.source||row.source||'Imported CSV',
      discoveredAt:rp.lastSeen||now,dnc:truthy(rp.dnc),carrier:rp.carrier||null};
    ph.eligibility=eligibility(ph);
    seen.set(d,ph);
  }
  const phones=[...seen.values()].sort((a,b)=>b.confidence-a.confidence);
  const status = phones.length? phones[0].category : 'NO MATCH FOUND';
  const lat=Number(row.latitude!=null?row.latitude:row.lat),lng=Number(row.longitude!=null?row.longitude:row.lng);
  const coords=(isFinite(lat)&&isFinite(lng)&&lat>=18&&lat<=71.5&&lng>=-180&&lng<=-66)?{latitude:lat,longitude:lng}:{latitude:null,longitude:null};
  const photoUrl=/^https?:\/\//i.test(String(row.photoUrl||row.photo||''))?String(row.photoUrl||row.photo).trim():null;
  return {id:row.id||null,...coords,photoUrl,address:String(row.address||'').trim(),city:String(row.city||'').trim(),
    state:String(row.state||'').trim().toUpperCase(),zip:digits(row.zip).slice(0,5),
    owner,mailing:String(row.mailing||'').trim(),parcel:String(row.parcel||'').trim(),
    source:row.source||'Imported CSV',phones,status,duplicatesRemoved:dupes,
    searchStatus:'searched',searchedAt:now,history:[{at:now,event:'imported+classified',source:row.source||'Imported CSV'}]};
}

function stats(records){
  const s={total:records.length,searched:0,numbers:0,mobiles:0,verified:0,possible:0,
    landlines:0,disconnected:0,noMatch:0,needsReview:0,remaining:0,apiSpendUsd:0,budgetUsd:BUDGET_USD};
  for(const r of records){
    if(r.searchStatus==='searched')s.searched++; else s.remaining++;
    if(!r.phones||!r.phones.length)s.noMatch++;
    for(const p of r.phones||[]){s.numbers++;
      if(p.type==='Mobile')s.mobiles++;
      if(p.category==='VERIFIED OWNER MOBILE')s.verified++;
      if(p.category==='POSSIBLE OWNER MOBILE')s.possible++;
      if(p.category==='LANDLINE')s.landlines++;
      if(p.category==='DISCONNECTED')s.disconnected++;
      if(p.category==='NEEDS REVIEW')s.needsReview++;}
  }
  return s;
}
function filterRecords(records,f){
  f=f||{};
  return records.filter(r=>
    (!f.city||norm(r.city)===norm(f.city)) &&
    (!f.state||r.state===String(f.state).toUpperCase()) &&
    (!f.zip||r.zip===digits(f.zip).slice(0,5)) &&
    (!f.owner||norm(r.owner).includes(norm(f.owner))) &&
    (!f.status||r.status===f.status||(r.phones||[]).some(p=>p.category===f.status)));
}

/* Match existing CC contacts onto records missing phones (free source). */
function matchCcContacts(records,contacts,now){
  let added=0;
  const byAddr=new Map(),byNameZip=new Map();
  for(const c of contacts||[]){
    const a=norm(c.address1||c.address); if(a)byAddr.set(a,c);
    const n=norm(c.name||[c.firstName,c.lastName].filter(Boolean).join(' '));
    const z=digits(c.postalCode||c.zip).slice(0,5); if(n&&z)byNameZip.set(n+'|'+z,c);
  }
  for(const r of records){
    const c=byAddr.get(norm(r.address))||byNameZip.get(norm(r.owner)+'|'+r.zip);
    if(!c)continue;
    const have=new Set((r.phones||[]).map(p=>p.digits));
    const raw=[]; if(c.phone)raw.push({number:c.phone,type:c.phoneType||c.type});
    if(Array.isArray(c.phones))for(const p of c.phones)raw.push(typeof p==='string'?{number:p}:{number:p.phone||p.number,type:p.type||p.phoneType,dnc:p.dnc});
    for(const rp of raw){const d=digits(rp.number);if(d.length!==10||have.has(d))continue;
      const cl=classify({type:rp.type,ownerLink:'strong'});
      const ph={number:fmt(d),digits:d,type:cl.type,category:cl.category,confidence:cl.confidence,
        ownerLink:'strong',source:'Command Center contacts',discoveredAt:now,dnc:truthy(rp.dnc),carrier:null};
      ph.eligibility=eligibility(ph); r.phones.push(ph); have.add(d); added++;}
    r.phones.sort((a,b)=>b.confidence-a.confidence);
    r.status=r.phones.length?r.phones[0].category:'NO MATCH FOUND';
    if(added)r.history.push({at:now,event:'cc-contacts match',source:'Command Center contacts'});
  }
  return added;
}

function makeStore(event,name){
  if(!blobs)throw new Error('@netlify/blobs unavailable');
  try{if(blobs.connectLambda)blobs.connectLambda(event);}catch(e){}
  return blobs.getStore(name||STORE);
}
async function readJson(s,k){try{const v=await s.get(k,{type:'json'});return v&&typeof v==='object'?v:null;}catch(e){return null;}}
async function loadAll(s){
  const idx=(await readJson(s,'index'))||{batches:[]};
  const records=[];
  for(const b of idx.batches){const doc=await readJson(s,'batch/'+b);if(doc&&Array.isArray(doc.records))records.push(...doc.records);}
  return {idx,records};
}

exports.handler=async(event)=>{
  const headers={'Content-Type':'application/json','Cache-Control':'no-store'};
  const json=(c,o)=>({statusCode:c,headers,body:JSON.stringify(o)});
  if(!ccAuth.isAdmin(event))return json(401,{error:'Not signed in.'});
  const q=event.queryStringParameters||{};
  const action=q.action||'stats';
  const now=new Date().toISOString();
  try{
    const s=makeStore(event);
    if(action==='sources')return json(200,{sources:SOURCES,budgetUsd:BUDGET_USD,apiSpendUsd:0,categories:CATEGORIES});
    if(action==='import'&&event.httpMethod==='POST'){
      const body=JSON.parse(event.body||'{}');
      const rows=Array.isArray(body.records)?body.records:[];
      if(!rows.length)return json(400,{error:'records required'});
      if(rows.length>2000)return json(400,{error:'batch cap 2000 — send smaller batches (resumable)'});
      const batchId=body.batchId||('b'+Date.now().toString(36));
      const records=rows.map((r,i)=>normalizeRecord({...r,id:batchId+'-'+i},now));
      await s.setJSON('batch/'+batchId,{batchId,at:now,records});
      const idx=(await readJson(s,'index'))||{batches:[]};
      if(!idx.batches.includes(batchId))idx.batches.push(batchId);
      await s.setJSON('index',idx);
      return json(200,{batchId,imported:records.length,stats:stats(records),
        note:'Stored in Command Center. $0 spend. Paid sources remain PAID SOURCE — NOT AUTHORIZED.'});
    }
    if(action==='match-contacts'&&event.httpMethod==='POST'){
      const {idx,records}=await loadAll(s);
      const es=makeStore(event,ENROLL_STORE);
      const eidx=(await readJson(es,'index'))||{enrollments:{}};
      const keys=Object.keys(eidx.enrollments||{}).slice(0,3000);
      const contacts=[];
      for(let i=0;i<keys.length;i+=20){const recs=await Promise.all(keys.slice(i,i+20).map(k=>readJson(es,k)));for(const r of recs)if(r)contacts.push(r);}
      const added=matchCcContacts(records,contacts,now);
      // Persist per original batch grouping by id prefix.
      const byBatch=new Map();
      for(const r of records){const b=String(r.id||'').split('-')[0]||'misc';if(!byBatch.has(b))byBatch.set(b,[]);byBatch.get(b).push(r);}
      for(const [b,recs] of byBatch)await s.setJSON('batch/'+b,{batchId:b,at:now,records:recs});
      return json(200,{added,scannedContacts:contacts.length,stats:stats(records)});
    }
    const {records}=await loadAll(s);
    if(action==='search'){
      const out=filterRecords(records,q);
      const limit=Math.min(parseInt(q.limit||'200',10)||200,1000);
      return json(200,{total:out.length,records:out.slice(0,limit),stats:stats(records)});
    }
    return json(200,{stats:stats(records),sources:SOURCES,categories:CATEGORIES});
  }catch(e){return json(500,{error:'Skip-trace module: '+e.message});}
};
module.exports={classify,normalizeRecord,stats,filterRecords,matchCcContacts,eligibility,CATEGORIES,SOURCES,BUDGET_USD,handler:exports.handler};
