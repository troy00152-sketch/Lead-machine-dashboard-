// cc-dominance.js — National Dominance Upgrade Phase5-Final (Troy Dec 19 2026).
// Unified layer over EXISTING departments/stores. No duplicate DB/engine, no paid APIs.
// Real records only; missing labeled. Admin full-tier; AI recommends, Troy approves
// offers/financial/legal/prompt/sending/production changes.
'use strict';
const ccAuth=require('./cc-auth');
let blobs=null;try{blobs=require('@netlify/blobs');}catch(e){}
let brain=null,market=null,tower=null,learning=null,engine=null,wfStore=null;
try{brain=require('./cc-master-brain');}catch(e){}
try{market=require('./cc-market-intel');}catch(e){}
try{tower=require('./cc-control-tower');}catch(e){}
try{learning=require('./cc-learning');}catch(e){}
try{engine=require('./cc-workflow-engine');}catch(e){}
try{wfStore=require('./cc-workflows-store');}catch(e){}
const STORE='cc-dominance';
function roleAccess(tier){return tier==='full'?{access:true,controls:true,reason:'full admin'}
 :tier==='irish'?{access:false,controls:false,reason:'Irish dialer-only tier — Dominance restricted'}
 :{access:false,controls:false,reason:'not signed in'};}
// Missing stays missing: Number(null)/Number('')===0 would fake $0 cost/net.
const num=v=>{if(v==null||v===''||typeof v==='boolean')return null;const n=Number(v);return Number.isFinite(n)?n:null;};
// Phase5 Acquisitions: explainable score from seller-stated signals only.
function leadScore(l){l=l||{};let s=0;const why=[];
 const add=(p,c,w)=>{if(c){s+=p;why.push(w+' +'+p);}};
 add(25,!!l.motivation,'motivation stated');add(20,/urgent|asap|soon|30|60/i.test(String(l.timeline||'')),'timeline ≤60d/urgent');
 add(15,!!l.condition,'condition known');add(15,num(l.askingPrice)!=null,'asking price pulled');
 add(15,!!l.appointment,'appointment set');add(10,!!l.replied,'seller replied');
 if(l.sealed||l.dnc||l.optedOut)return{score:0,band:'SEALED — do not contact',why:['DND/opt-out seal overrides score'],next:'No contact. Seal stands.'};
 const band=s>=70?'HOT':s>=45?'WARM':s>=20?'COLD':'UNQUALIFIED — missing signals';
 const missing=['motivation','timeline','condition','askingPrice'].filter(k=>!l[k]);
 return{score:s,band,why,missing,next:l.appointment?'Prep: seller thread → comps → Trulia':missing.length?'Ask next: '+missing[0]+' (one question)':'Run comps, then offer talk'};}
function dedupeKey(r){r=r||{};const a=String(r.address||'').toLowerCase().replace(/[^a-z0-9]/g,'');
 const z=String(r.zip||'').slice(0,5);const p=String(r.phone||'').replace(/\D/g,'').slice(-10);
 return a&&z?'prop:'+a+'|'+z:p?'phone:'+p:null;}
function dedupe(rows){const seen=new Map(),kept=[],dups=[];
 for(const r of rows||[]){const k=dedupeKey(r);if(k&&seen.has(k))dups.push({key:k,row:r});else{if(k)seen.set(k,r);kept.push(r);}}
 return{kept,duplicates:dups,keptCount:kept.length,duplicateCount:dups.length};}
// Offer: reuse Brain dealIntelligence (LAO=70% MAO). Approval required to send.
function offerSummary(d){d=d||{};const base=brain&&brain._test?brain._test.dealIntelligence(d):{};
 const repairs=num(d.repairs),holding=num(d.holdingCosts),closing=num(d.closingCosts);
 const projected=(base.spread!=null)?base.spread-(holding||0)-(closing||0):null;
 return{arv:base.arv??null,mao:base.mao??null,lao:base.lao??null,repairs,holdingCosts:holding,closingCosts:closing,
  projectedProfit:projected,projectedLabel:projected==null?'cannot project — missing inputs':'ESTIMATE only, not collected',
  confidence:base.confidence,missing:base.missing||[],
  pass:base.mao!=null&&num(d.sellerPrice)!=null?num(d.sellerPrice)<=base.mao:null,
  why:base.mao==null?'Fails underwriting: no MAO (need ARV/repairs/sqft)':num(d.sellerPrice)==null?'No seller price yet — pull price first':num(d.sellerPrice)<=base.mao?'Seller price at/under MAO ceiling':'Seller price above MAO ceiling — do not overpay',
  approval:'Troy approval required before sending offer or changing terms. Formula version: brain-v1 LAO=70%MAO.'};}
// Dispositions: rank verified buyers only; unverified never cash-ready.
function buyerMatch(deal,buyers){deal=deal||{};const list=(buyers||[]).map(b=>{
 let s=0;const why=[];if(b.verified){s+=40;why.push('verified +40');}
 if(deal.market&&b.markets&&b.markets.includes(deal.market)){s+=30;why.push('market match +30');}
 if(num(deal.price)!=null&&num(b.maxPrice)!=null&&deal.price<=b.maxPrice){s+=20;why.push('price in buy box +20');}
 if(b.closedDeals>0){s+=10;why.push('previously closed +10');}
 return{name:b.name||'unnamed',score:s,why,verified:!!b.verified,cashReady:!!b.verified&&!!b.pof};})
 .sort((a,b)=>b.score-a.score);
 return{matches:list,note:'Only verified buyers ranked as cash-ready candidates; outreach needs opt-in/permission. Blast never shows fee/floor/Troy phone.'};}
function contractToClose(deals,now){now=now||Date.now();return (deals||[]).map(d=>{
 const close=d.closingDate?Date.parse(d.closingDate):null;const days=close?Math.round((close-now)/86400000):null;
 const alerts=[];if(days!=null&&days<=7&&days>=0)alerts.push('closing in '+days+'d');
 if(days!=null&&days<0&&String(d.status||'').toLowerCase()!=='closed')alerts.push('PAST closing date — verify');
 if(!d.emdReceived&&String(d.status||'').toLowerCase().includes('contract'))alerts.push('EMD not recorded received');
 if(!d.titleClear)alerts.push('title not recorded clear');
 return{address:d.address||null,status:d.status||null,closingDate:d.closingDate||null,daysToClose:days,
  emdReceived:!!d.emdReceived,alerts,
  revenue:d.status==='closed'&&num(d.assignmentFee)!=null?d.assignmentFee:null,
  revenueNote:'Revenue counted only on verified closed record.'};});}
// Phase6 Property/Lead: stack signals, normalize, confidence. No invented phones.
const SIGNALS=['foreclosure','preForeclosure','highEquity','freeAndClear','absentee','longTermOwner','vacant','inherited','investorOwned','flipped','zombie','boredInvestor','multiProperty','codeViolation','probate'];
function stackScore(r){r=r||{};const hit=SIGNALS.filter(k=>r[k]);const stack=hit.length;
 return{stack,signals:hit,score:Math.min(100,stack*25+(r.absentee&&r.highEquity?15:0)),
  band:stack>=2?'SUPER STACK — hit hard':stack===1?'single signal':'no signal',
  source:r.source||null,asOf:r.asOf||null,confidence:r.source?'sourced':'unverified — source missing',
  stale:r.asOf?(Date.now()-Date.parse(r.asOf)>180*86400000):null};}
function contactClass(c){c=c||{};
 if(c.dnc||c.optedOut)return'class: suppressed/DNC — never contact';
 if(c.verifiedOwner&&c.type==='mobile')return'VERIFIED OWNER MOBILE';
 if(c.type==='mobile')return'unconfirmed mobile';
 if(c.type==='landline'||c.type==='residential')return'landline — email lane if address exists';
 if(c.disconnected)return'disconnected — bad-number, never re-text';
 return'no match / needs review — never claim owner';}
function normalizeRow(r){r=r||{};return{address:String(r.address||r.Address||'').trim(),
 city:String(r.city||r.City||'').trim(),state:String(r.state||r.State||'').trim().toUpperCase(),
 zip:String(r.zip||r.Zip||r.PostalCode||'').slice(0,5),owner:String(r.owner||r.Owner||'').trim(),
 source:r.source||null,asOf:r.asOf||null};}
// Phase7 Underwriting audit
function compAudit(c){c=c||{};const flags=[];
 if(c.sold!==true)flags.push('not SOLD — cannot anchor ARV');
 if(num(c.distanceMi)!=null&&c.distanceMi>1)flags.push('>1 mile');
 if(num(c.monthsAgo)!=null&&c.monthsAgo>6)flags.push('sale >6 months');
 if(c.distressed||c.nonArmsLength)flags.push('distressed/non-arm\u2019s-length — exclude from anchor');
 if(c.luxuryReno)flags.push('unjustified luxury reno — exclude/adjust labeled');
 return{usable:flags.length===0,flags,confidence:flags.length?'low':'exact-first candidate'};}
function compareDeals(deals){return (deals||[]).map(d=>({address:d.address||null,market:d.market||null,...offerSummary(d)}))
 .sort((a,b)=>(b.projectedProfit??-1e18)-(a.projectedProfit??-1e18));}
// Phase9 Finance: actual vs forecast, missing stays null
function finance(d){d=d||{};const div=(a,b)=>num(a)!=null&&num(b)>0?Math.round(100*num(a)/num(b))/100:null;
 const collected=num(d.assignmentCollected),expenses=num(d.expenses);
 return{leads:num(d.leads),marketingCost:num(d.marketingCost),costPerLead:div(d.marketingCost,d.leads),
  qualified:num(d.qualified),appointments:num(d.appointments),offers:num(d.offers),
  contracts:num(d.contracts),closed:num(d.closed),assignmentCollected:collected,
  expenses,netProfit:(collected!=null&&expenses!=null)?collected-expenses:null,
  conversion:{leadToAppt:div(d.appointments,d.leads),apptToContract:div(d.contracts,d.appointments),contractToClose:div(d.closed,d.contracts)},
  forecast:d.forecast??null,note:'Actual = recorded only. Forecast/expected separate, never collected cash. Missing marketing/expense inputs stay missing.'};}
// Phase10 workflow health from Control Tower forecast logic
function workflowHealth(markets){return (markets||[]).map(m=>{
 const win=tower&&tower._test?tower._test.windowState({window:{timezone:m.timezone||'America/New_York'}}):{open:!!m.windowOpen,minutesLeft:360};
 const f=tower&&tower._test?tower._test.forecastQueue({queued:m.queued||0,window:m.windowOpen==null?win:{open:!!m.windowOpen,minutesLeft:360}}):null;
 return{market:m.market,queued:m.queued??null,sent:m.sent??null,endedError:m.endedError??null,forecast:f,
  alert:m.queued===0&&(m.windowOpen==null?win.open:m.windowOpen)?'QUEUE DRY in window — refill quality leads':null};});}
const PHASES=[
 {phase:5,name:'Acquisitions & Dispositions',status:'live-layer',detail:'leadScore/offer/buyerMatch/contractToClose over existing records'},
 {phase:6,name:'Property & Lead Intelligence',status:'live-layer',detail:'stack/dedupe/normalize/contact-class; external feeds unavailable, not fabricated'},
 {phase:7,name:'Underwriting',status:'live-layer',detail:'comp audit + Brain MAO/LAO + deal comparison'},
 {phase:8,name:'Master AI Brain',status:'existing-live',detail:'Phase3 10 agents Eval19/19 reused, no competing engine'},
 {phase:9,name:'Financial/Executive',status:'live-layer',detail:'actual vs forecast from recorded outcomes'},
 {phase:10,name:'Automation',status:'existing-live',detail:'Control Tower Phase2 reused'},
 {phase:11,name:'Market Expansion',status:'existing-live',detail:'Market Intel Phase4 reused'},
 {phase:12,name:'Premium UX + QC Lab',status:'live-layer',detail:'this page + QC registry below'}];
function financeLedger(entries){entries=Array.isArray(entries)?entries:[];const ok=entries.filter(e=>e&&num(e.amount)!=null&&['marketing','expense'].includes(e.type));
 const sum=t=>ok.filter(e=>e.type===t).reduce((a,e)=>a+Number(e.amount),0);
 return{entries:ok.slice(0,100),marketingCost:ok.some(e=>e.type==='marketing')?sum('marketing'):null,expenses:ok.some(e=>e.type==='expense')?sum('expense'):null,
 note:'Admin-entered actuals only; missing stays missing, never estimated.'};}
const QC=[
 {area:'Phase2 Control Tower',tests:'15/15',status:'passed Dec19'},
 {area:'Phase3 Master Brain/Eval',tests:'19/19',status:'passed Dec19 live'},
 {area:'Phase4 Market Intel+QC',tests:'27/27',status:'passed Dec19 live'},
 {area:'Backup/offsite restore',tests:'35/35 stores',status:'passed Dec19 live'},
 {area:'Voice gate',tests:'25/25',status:'run before deploy'},
 {area:'Dominance regression',tests:'see file',status:'run before deploy'},
 {area:'Signed-out market-intel',tests:'401 blocked',status:'verified Dec19'},
 {area:'Performance 3-5x volume',tests:'synthetic separate-env Dec19',status:'see hardening report — Blobs scans bottleneck at scale'},
 {area:'Legal 50-state detail',tests:'9/550 topics',status:'541 research-needed — honest limit'}];
function storeFor(event,name){if(!blobs)throw new Error('blobs unavailable');try{blobs.connectLambda&&blobs.connectLambda(event);}catch(e){}return blobs.getStore(name);}
async function listCount(event,name){try{const r=await storeFor(event,name).list();return{store:name,records:((r&&r.blobs)||[]).length,ok:true};}catch(e){return{store:name,records:null,ok:false,error:String(e.message||e).slice(0,120)};}}
async function readJson(event,name,key,def){try{const v=await storeFor(event,name).get(key,{type:'json'});return v&&typeof v==='object'?v:def;}catch(e){return def;}}
async function home(event){const started=Date.now();
 const names=['cc-conversations','cc-enrollments','cc-opportunities','cc-contract-signing','closing-tracker','buyer-verified','cc-learning','cc-calendar','cc-dialer','cc-backups-vault'];
 const stores={};await Promise.all(names.map(async n=>stores[n]=await listCount(event,n)));
 const dealIndex=await readJson(event,'closing-tracker','deal:index',{ids:[]});
 const deals=[];for(const id of (dealIndex.ids||[]).slice(0,50)){const d=await readJson(event,'closing-tracker','deal:'+id,null);if(d)deals.push(d);}
 const verifiedMap=await readJson(event,'buyer-verified','map',{});
 const outcomes=await readJson(event,'cc-learning','outcomes',[]);
 const closed=outcomes.filter(o=>o.result==='closed');
 let counts={byMarket:{}};try{counts=await engine.counts(event);}catch(e){}
 const markets=Object.entries(counts.byMarket||{}).filter(([m])=>m!=='unknown')
  .map(([market,c])=>({market,queued:c.queued||0,sent:c.sent||0,endedError:c['ended-error']||0,windowOpen:null}));
 const audit=await readJson(event,STORE,'audit',[]);const ledger=financeLedger(await readJson(event,STORE,'finance-ledger',[]));
 return{at:new Date().toISOString(),processingMs:Date.now()-started,
  auditBlueprint:{existing:['Amber','Sam','Dialers','Deal Commander','AI Attorney','Self-Learning','Master Brain','Control Tower','Market Intel','Backup+offsite'],
   risks:['Netlify Blobs no indexes/transactions — full scans slow at 3-5x','541/550 legal topics research-needed','External market/property feeds unavailable without approved provider','Tick timestamps/per-dialer split unverified','Mobile wide tables scroll'],
   dependencies:['cc-auth full-tier','existing Blobs stores','Brain dealIntelligence','Control Tower forecast','Market Intel ranking'],
   backup:'Phase1 vault+Drive offsite verified 35/35 Dec19 — no destructive migration in this upgrade'},
  phases:PHASES,qc:QC,stores,
  acquisitions:{opportunities:stores['cc-opportunities'].records,conversations:stores['cc-conversations'].records,
   note:'Score sellers via POST lead-score with stated signals; sealed overrides.'},
  dispositions:buyerMatch({},[])&&{verifiedBuyerEntries:Object.keys(verifiedMap).length,
   note:Object.keys(verifiedMap).length+' entries in buyer-verified map; match via POST buyer-match.'},
  contractToClose:contractToClose(deals),
  finance:finance({leads:stores['cc-enrollments'].records,appointments:stores['cc-calendar'].records,
   contracts:stores['cc-contract-signing'].records,closed:closed.length,
   assignmentCollected:(()=>{const fees=closed.map(o=>num(o.assignmentFee)).filter(v=>v!=null);return fees.length?fees.reduce((s,v)=>s+v,0):null;})(),marketingCost:ledger.marketingCost,expenses:ledger.expenses}),financeLedger:ledger,
  workflows:workflowHealth(markets),
  unavailable:['External foreclosure/vacancy/population/competition feeds','Paid skip-trace/data (not approved)','Buyer purchase history beyond recorded deals'],
  security:{role:roleAccess(ccAuth.authTier?ccAuth.authTier(event):'full'),
   rules:['Admin full-tier only; Irish denied; signed-out 401','Audit log on actions','No paid services','AI recommends; Troy approves material changes']},
  audit:audit.slice(0,50)};}
exports.handler=async(event)=>{
 const headers={'Content-Type':'application/json','Cache-Control':'no-store'};const json=(c,o)=>({statusCode:c,headers,body:JSON.stringify(o)});
 const tier=ccAuth.authTier?ccAuth.authTier(event):(ccAuth.isAdmin(event)?'full':null);
 if(!roleAccess(tier).access)return json(tier==='irish'?403:401,{error:roleAccess(tier).reason,code:tier==='irish'?'FORBIDDEN_TIER':'NOT_SIGNED_IN'});
 const q=event.queryStringParameters||{};const action=q.action||'home';
 const body=()=>{try{return JSON.parse(event.body||'{}');}catch(e){return{};}};
 try{
  if(action==='home')return json(200,await home(event));
  if(event.httpMethod!=='POST')return json(405,{error:'POST required.'});
  const b=body();
  const audit=async entry=>{try{const s=storeFor(event,STORE);const log=await readJson(event,STORE,'audit',[]);
   log.unshift({at:new Date().toISOString(),actor:ccAuth.userId?ccAuth.userId(event):'admin',...entry});
   await s.setJSON('audit',log.slice(0,300));}catch(e){}};
  const routes={'lead-score':()=>leadScore(b),'offer':()=>offerSummary(b),
   'buyer-match':()=>buyerMatch(b.deal,b.buyers),'stack':()=>stackScore(b),
   'contact-class':()=>({classification:contactClass(b)}),'comp-audit':()=>compAudit(b),
   'compare':()=>({deals:compareDeals(b.deals)}),'dedupe':()=>dedupe((b.rows||[]).map(normalizeRow)),
   'finance':()=>finance(b)};
  if(action==='finance-entry'){const amt=num(b.amount);if(amt==null||amt<0||!['marketing','expense'].includes(b.type))return json(400,{error:'type marketing|expense and amount>=0 required'});
   const s=storeFor(event,STORE);const log=await readJson(event,STORE,'finance-ledger',[]);
   const entry={id:'fin-'+Date.now(),at:new Date().toISOString(),type:b.type,amount:amt,category:String(b.category||'').slice(0,80),market:String(b.market||'').slice(0,40),note:String(b.note||'').slice(0,200)};
   log.unshift(entry);await s.setJSON('finance-ledger',log.slice(0,1000));await audit({action,type:b.type,amount:amt});
   return json(200,{saved:entry,ledger:financeLedger(log)});}
  if(routes[action]){await audit({action});return json(200,routes[action]());}
  return json(400,{error:'unknown action'});
 }catch(e){return json(500,{error:String(e&&e.message||e).slice(0,300)});}
};
exports._test={roleAccess,leadScore,dedupeKey,dedupe,offerSummary,buyerMatch,contractToClose,SIGNALS,stackScore,contactClass,normalizeRow,compAudit,compareDeals,finance,financeLedger,workflowHealth,PHASES,QC};
