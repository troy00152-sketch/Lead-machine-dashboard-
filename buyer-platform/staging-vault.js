'use strict';
/* NATIONAL BUYER STAGING VAULT (local/synthetic only).
   New-buyer candidates land here FIRST: unscored, no-contact, ineligible.
   Flow: intake -> dedupe-review -> verify-queue -> trace-later.
   Trace-later requires confirmed purchase evidence (address+date+price+source);
   skip trace itself is NOT run here (PropertyReach Core 60K, Troy-approved,
   later). Contact fields are stripped on intake and never stored. No live
   data/import/sending/deploy. Synthetic seed fixtures only. */
(function(){
const STATES=['AL','AK','AZ','AR','CA','CO','CT','DE','DC','FL','GA','HI','ID','IL','IN','IA','KS','KY','LA','ME','MD','MA','MI','MN','MS','MO','MT','NE','NV','NH','NJ','NM','NY','NC','ND','OH','OK','OR','PA','RI','SC','SD','TN','TX','UT','VT','VA','WA','WV','WI','WY'];
const STAGES=['intake','dedupe-review','verify-queue','trace-later','held'];
const NEXT={intake:['dedupe-review','held'],'dedupe-review':['verify-queue','held'],
 'verify-queue':['trace-later','held'],'trace-later':['held'],held:['intake']};
const norm=s=>String(s||'').toUpperCase().replace(/[^A-Z0-9 ]/g,' ')
 .replace(/\b(LLC|INC|CORP|CO|LTD|LP|LLP|TRUST|THE)\b/g,'').replace(/\s+/g,' ').trim();
const normAddr=s=>String(s||'').toUpperCase().replace(/[^A-Z0-9 ]/g,' ')
 .replace(/\b(STREET|ST|AVENUE|AVE|ROAD|RD|DRIVE|DR|LANE|LN|COURT|CT)\b/g,'').replace(/\s+/g,' ').trim();
function confirmedEvidence(e){return !!(e&&e.address&&e.date&&Number.isFinite(e.price)&&e.source);}
function evidenceChecklist(e){e=e||{};return[
 {field:'address',present:!!e.address},{field:'date',present:!!e.date},
 {field:'price',present:Number.isFinite(e.price)&&e.price>0},{field:'source',present:!!e.source}];}
/* Strict separation: a GIS/county sale row makes a CANDIDATE only.
   Complete purchase evidence -> PROBABLE buyer (still unverified).
   CONFIRMED buyer requires explicit manual verification flag, never
   inferred from a sale record, stage, or cash signal. */
function classify(r){
 if(r&&r.verifiedBuyer===true&&confirmedEvidence(r.purchase))return'confirmed-buyer';
 if(r&&confirmedEvidence(r.purchase)&&!r.duplicateOf)return'probable-buyer';
 return'candidate';}
function dedupeKey(r){
 const name=norm(r&&r.name),st=String((r&&r.state)||'').toUpperCase();
 const addr=normAddr(r&&r.purchase&&r.purchase.address);
 return [name,st,addr].join('|');}
function sanitize(r,i){
 // Strip every contact channel: vault is no-contact by construction.
 const {phone,email,phones,emails,contact,...rest}=r||{};
 return {...rest,
  vaultId:(r&&r.vaultId)||('SV-'+String(i+1).padStart(4,'0')),
  name:String((r&&r.name)||'Unknown candidate'),
  state:String((r&&r.state)||'').toUpperCase(),
  county:String((r&&r.county)||'Unknown'),city:String((r&&r.city)||''),
  source:String((r&&r.source)||'unknown'),
  purchase:(r&&r.purchase)||null,
  stage:STAGES.includes(r&&r.stage)?r.stage:'intake',
  score:null,scored:false,contact:null,consent:'unknown',
  eligible:false,send:false,synthetic:true};}
// Synthetic national intake fixtures (labeled; not live buyers).
const seedRaw=[
 {name:'Synthetic Flipper LLC',state:'FL',county:'Duval',city:'Jacksonville',source:'county-cash-sale (synthetic)',purchase:{address:'100 Sample St',date:'2026-11-02',price:42000,source:'county-record (synthetic)'}},
 {name:'Synthetic Flipper',state:'FL',county:'Duval',city:'Jacksonville',source:'county-cash-sale (synthetic)',purchase:{address:'100 Sample Street',date:'2026-11-02',price:42000,source:'county-record (synthetic)'}},
 {name:'Example Homes LLC',state:'IN',county:'Marion',city:'Indianapolis',source:'county-cash-sale (synthetic)',purchase:{address:'200 Demo Ave',date:'2026-10-14',price:38000,source:'county-record (synthetic)'}},
 {name:'Demo Properties LLC',state:'NC',county:'Pitt',city:'Greenville',source:'county-cash-sale (synthetic)',purchase:{address:'300 Fixture Rd'}},
 {name:'Fixture Capital LLC',state:'AL',county:'Jefferson',city:'Birmingham',source:'buyer-hunt (synthetic)'},
 {name:'Placeholder Group LLC',state:'OH',county:'Montgomery',city:'Dayton',source:'county-cash-sale (synthetic)',purchase:{address:'400 Mock Ln',date:'2026-09-01',price:31000,source:'county-record (synthetic)'},stage:'verify-queue'},
 {name:'Sample Estates LLC',state:'GA',county:'Fulton',city:'Atlanta',source:'county-cash-sale (synthetic)',purchase:{address:'500 Test Dr',date:'2026-08-19',price:67000,source:'county-record (synthetic)'},stage:'trace-later'},
 {name:'Mock Holdings LLC',state:'TX',county:'Harris',city:'Houston',source:'buyer-hunt (synthetic)',stage:'held'}];
function createVault(raw){
 let records=(raw||[]).map(sanitize);
 const byKey=new Map();const duplicates=[];
 records.forEach(r=>{const k=dedupeKey(r);
  if(byKey.has(k)){r.stage='dedupe-review';r.duplicateOf=byKey.get(k);
   duplicates.push({vaultId:r.vaultId,duplicateOf:r.duplicateOf,key:k});}
  else byKey.set(k,r.vaultId);});
 const vault={
  stages:STAGES.slice(),states:STATES.slice(),
  records:()=>records.map(r=>({...r})),
  duplicates:()=>duplicates.slice(),
  intake(batch){const before=records.length;let accepted=0,dupes=0;
   (batch||[]).forEach((rawRec,i)=>{const r=sanitize(rawRec,before+i);
    const k=dedupeKey(r);
    if(byKey.has(k)){r.stage='dedupe-review';r.duplicateOf=byKey.get(k);
     duplicates.push({vaultId:r.vaultId,duplicateOf:r.duplicateOf,key:k});dupes++;}
    else{byKey.set(k,r.vaultId);accepted++;}
    records.push(r);});
   return{accepted,duplicates:dupes,total:records.length,send:false};},
  byStage:stage=>records.filter(r=>r.stage===stage).map(r=>({...r})),
  queueByStateCounty(){const out={};
   records.forEach(r=>{const k=r.state+'|'+r.county;
    out[k]=out[k]||{state:r.state,county:r.county,total:0,byStage:{}};
    out[k].total++;out[k].byStage[r.stage]=(out[k].byStage[r.stage]||0)+1;});
   return Object.values(out).sort((a,b)=>a.state.localeCompare(b.state)||a.county.localeCompare(b.county));},
  summary(){const byStage={};STAGES.forEach(s=>byStage[s]=0);
   records.forEach(r=>byStage[r.stage]++);
   return{total:records.length,byStage,duplicates:duplicates.length,
    statesCovered:new Set(records.map(r=>r.state).filter(s=>STATES.includes(s))).size,
    statesTotal:STATES.length,unscored:records.filter(r=>!r.scored).length,
    noContact:records.filter(r=>r.contact===null).length,
    eligible:0,send:false,synthetic:true,
    caveat:'Synthetic staging fixtures only; no live intake, scoring, contact or trace has run.'};},
  advance(vaultId,to){const r=records.find(x=>x.vaultId===vaultId);
   if(!r)return{ok:false,reason:'not_found'};
   if(!(NEXT[r.stage]||[]).includes(to))return{ok:false,reason:'invalid_transition',from:r.stage,to};
   if(to==='trace-later'&&!confirmedEvidence(r.purchase))
    return{ok:false,reason:'confirmed_purchase_evidence_required'};
   if(to==='verify-queue'&&r.duplicateOf)
    return{ok:false,reason:'resolve_duplicate_first',duplicateOf:r.duplicateOf};
   r.stage=to;return{ok:true,vaultId,stage:to,scored:false,eligible:false,send:false};},
  classify:r=>classify(r),
  classificationCounts(){const c={'candidate':0,'probable-buyer':0,'confirmed-buyer':0};
   records.forEach(r=>c[classify(r)]++);return c;},
  reviewCandidate(vaultId){const r=records.find(x=>x.vaultId===vaultId);
   if(!r)return{ok:false,reason:'not_found'};
   return{ok:true,record:{...r},classification:classify(r),
    evidence:evidenceChecklist(r.purchase),
    evidenceConfirmed:confirmedEvidence(r.purchase),
    cashLabel:'not proven cash — GIS/county sale is not proof of cash',
    gates:{scored:false,contact:null,eligible:false,send:false,
     traceAuthorized:false,autoMerge:false}};},
  evidenceQueue(){return records.filter(r=>r.stage==='verify-queue'||r.stage==='trace-later'
     ||(r.stage==='intake'&&r.purchase))
    .map(r=>({...r,classification:classify(r),checklist:evidenceChecklist(r.purchase),
     missing:evidenceChecklist(r.purchase).filter(c=>!c.present).map(c=>c.field),
     evidenceConfirmed:confirmedEvidence(r.purchase)}));},
  duplicateReview(){return duplicates.map(d=>{const r=records.find(x=>x.vaultId===d.vaultId);
   const o=records.find(x=>x.vaultId===d.duplicateOf);
   return{...d,record:r?{...r}:null,original:o?{...o}:null,
    resolution:(r&&r.duplicateResolution)||'unresolved',autoMerge:false,
    options:['keep-separate','hold-duplicate']};});},
  /* Manual resolution only. Never merges identities or deletes records. */
  resolveDuplicate(vaultId,decision){const r=records.find(x=>x.vaultId===vaultId);
   if(!r||!r.duplicateOf)return{ok:false,reason:'not_a_flagged_duplicate'};
   if(decision==='keep-separate'){r.duplicateResolution='kept-separate-manual';
    r.duplicateOf=null;r.stage='intake';
    return{ok:true,vaultId,decision,merged:false,stage:r.stage,send:false};}
   if(decision==='hold-duplicate'){r.duplicateResolution='held-manual';r.stage='held';
    return{ok:true,vaultId,decision,merged:false,stage:r.stage,send:false};}
   return{ok:false,reason:'invalid_decision',options:['keep-separate','hold-duplicate']};},
  traceEligibility(vaultId){const r=records.find(x=>x.vaultId===vaultId);
   if(!r)return{ok:false,reason:'not_found'};
   const checks=[
    {gate:'confirmed purchase evidence (address+date+price+source)',pass:confirmedEvidence(r.purchase)},
    {gate:'duplicate resolved',pass:!r.duplicateOf},
    {gate:'in trace-later queue',pass:r.stage==='trace-later'},
    {gate:'Troy-approved PropertyReach Core 60K batch',pass:false}];
   return{vaultId,classification:classify(r),checks,
    readyPendingAuthorization:checks.slice(0,3).every(c=>c.pass),
    traceAuthorized:false,eligible:false,send:false,
    note:'Trace-later only in Troy-approved batches (e.g. 10,000 at a time); never auto-traced.'};},
  approveTrace(){return{ok:false,reason:'separate_authorization_required',
   traceAuthorized:false,send:false};},
  traceQueue:()=>records.filter(r=>r.stage==='trace-later')
   .map(r=>({...r,traceAuthorized:false,
     note:'Awaiting Troy-approved PropertyReach Core 60K trace; not run.'}))
 };
 return vault;}
const SV={createVault,dedupeKey,confirmedEvidence,evidenceChecklist,classify,STAGES,STATES,
 seed:createVault(seedRaw),send:false,synthetic:true};
if(typeof module!=='undefined')module.exports=SV;
if(typeof window!=='undefined')window.SV=SV;
})();
