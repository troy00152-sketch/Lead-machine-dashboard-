// cc-market-intel.js — Phase 4 National Market & Deal Intelligence (Troy Dec 19 2026).
// Upgrade over EXISTING stores/departments — no duplicate DB, no paid APIs.
// Every metric source+date+confidence labeled; missing data stays missing, never invented.
// Admin full-tier only (Irish dialer tier denied). AI recommends; Troy approves expansion,
// production, underwriting, legal, prompt, and sending changes.
'use strict';
const ccAuth=require('./cc-auth');
let blobs=null;try{blobs=require('@netlify/blobs');}catch(e){}
let engine=null,wfStore=null,learning=null,brain=null;
try{engine=require('./cc-workflow-engine');}catch(e){}
try{wfStore=require('./cc-workflows-store');}catch(e){}
try{learning=require('./cc-learning');}catch(e){}
try{brain=require('./cc-master-brain');}catch(e){}
const STORE='cc-market-intel';
const STATES=['AL','AK','AZ','AR','CA','CO','CT','DE','FL','GA','HI','ID','IL','IN','IA','KS','KY','LA','ME','MD','MA','MI','MN','MS','MO','MT','NE','NV','NH','NJ','NM','NY','NC','ND','OH','OK','OR','PA','RI','SC','SD','TN','TX','UT','VT','VA','WA','WV','WI','WY'];
// Existing Command Center markets only — expansion states get NO invented data.
const MARKET_STATE={indianapolis:'IN',carolina:'NC',greenville:'NC',alabama:'AL',birmingham:'AL',florida:'FL',jacksonville:'FL',cleveland:'OH',dayton:'OH','kansas city':'MO',kansas_city:'MO',charlotte:'NC'};
const DEFAULT_WEIGHTS={leadSupply:30,sentActivity:20,queueHealth:20,buyerCoverage:15,dealHistory:15};
function roleAccess(tier){return tier==='full'?{access:true,controls:true,reason:'full admin'}
 :tier==='irish'?{access:false,controls:false,reason:'Irish dialer-only tier — Market Intelligence restricted'}
 :{access:false,controls:false,reason:'not signed in'};}
function normWeights(w){const out={};let total=0;
 for(const k of Object.keys(DEFAULT_WEIGHTS)){const v=Number(w&&w[k]);out[k]=Number.isFinite(v)&&v>=0?v:DEFAULT_WEIGHTS[k];total+=out[k];}
 if(!total)return{...DEFAULT_WEIGHTS};
 for(const k of Object.keys(out))out[k]=Math.round(1000*out[k]/total)/10;return out;}
// Transparent scoring: only factors with real inputs count; coverage drives confidence.
// Inputs are Command Center records (enrollment stages, verified buyers, closing deals),
// NOT external market data — population/foreclosure/vacancy etc. are unavailable (no paid feed).
function scoreMarket(m,weights){
 const w=normWeights(weights);const factors=[];let weighted=0,covered=0;
 const add=(key,label,value,detail)=>{if(value===null||value===undefined||!Number.isFinite(value))return;
  const v=Math.max(0,Math.min(100,Math.round(value)));factors.push({key,label,score:v,weight:w[key],detail});
  weighted+=v*w[key];covered+=w[key];};
 const queued=m.queued,sent=m.sent;
 add('leadSupply','Seller lead supply (queued enrollments)',queued==null?null:Math.min(100,queued/3),
  queued==null?'':queued+' queued (100 pts at 300+)');
 add('sentActivity','Outreach activity (sent-stage enrollments)',sent==null?null:Math.min(100,sent/50),
  sent==null?'':sent+' sent-stage (100 pts at 5,000+)');
 if(queued!=null&&sent!=null)add('queueHealth','Queue health (queued vs ended-error)',
  queued===0?0:Math.max(0,100-((m.endedError||0)*100/Math.max(1,queued+sent))),
  (m.endedError||0)+' ended-error');
 add('buyerCoverage','Verified buyer coverage',m.verifiedBuyers==null?null:Math.min(100,m.verifiedBuyers*20),
  m.verifiedBuyers==null?'':m.verifiedBuyers+' verified buyer record(s) attributed');
 add('dealHistory','Recorded deal history (closing tracker)',m.deals==null?null:Math.min(100,m.deals*50),
  m.deals==null?'':m.deals+' deal record(s) in market');
 const score=covered?Math.round(weighted/covered):null;
 const confidence=covered>=80?'high (Command Center records)':covered>=50?'medium — partial factors':'low — limited data';
 const label=score===null?'Limited data — no score':covered<50?'Limited data':score>=65?'Strong opportunity (internal records)':score>=40?'Moderate opportunity (internal records)':'Weak internal signal';
 return{score,confidence,coverage:Math.round(covered),label,factors,weights:w,
  why:factors.length?factors.map(f=>f.label+': '+f.score+'/100 × '+f.weight+'% ('+f.detail+')').join(' · ')
   :'No verified internal data for this market — not ranked as an opportunity.',
  source:'Command Center enrollments/workflows/closing-tracker/buyer-verified',asOf:new Date().toISOString()};}
function rankMarkets(markets,weights){
 return (markets||[]).map(m=>({...m,scoring:scoreMarket(m,weights)}))
  .sort((a,b)=>(b.scoring.score??-1)-(a.scoring.score??-1))
  .map((m,i)=>({...m,rank:m.scoring.score===null?null:i+1}));}
function stateGrid(ranked){
 const byState={};for(const m of ranked||[]){const st=MARKET_STATE[String(m.market||'').toLowerCase()];
  if(st&&(!byState[st]||(m.scoring.score??-1)>(byState[st].scoring.score??-1)))byState[st]=m;}
 return STATES.map(st=>{const m=byState[st];
  return{state:st,active:!!m,market:m?m.market:null,score:m?m.scoring.score:null,
   indicator:!m?'Limited data — no Command Center market':m.scoring.label,
   detail:m?m.scoring.why:'No internal records and no approved external data feed — values not fabricated.'};});}
function expansionPlan(m){
 if(!m)return{recommendation:'Select a market with data first.',missing:['market selection']};
 const missing=[];
 if(!m.verifiedBuyers)missing.push('verified buyer coverage in market');
 if(m.queued==null)missing.push('lead coverage');
 if(m.deals==null)missing.push('recorded deal history');
 missing.push('external population/foreclosure/vacancy/competition data (no approved feed)');
 return{market:m.market,state:MARKET_STATE[String(m.market||'').toLowerCase()]||null,
  opportunityScore:m.scoring?m.scoring.score:null,confidence:m.scoring?m.scoring.confidence:null,
  buyerCoverage:m.verifiedBuyers??null,leadCoverage:m.queued??null,dealHistory:m.deals??null,
  teamDialerCoverage:'Existing dialers/Amber/Sam cover current markets; new-market numbers/A2P need Troy approval + purchase',
  dataAvailability:'Internal records only; external indicators unavailable without approved provider',
  operatingRequirements:['Quality stacked lead supply before sending','Verified buyers before locking deals','Seller numbers + A2P registration','Title company (wholesale-friendly)','Legal review for state wholesaling rules'],
  risks:['Expanding without buyer coverage strands locked deals','Weak lead quality burns sending reputation','State legal rules unverified until Attorney research'],
  missing,
  nextSteps:['Verify buyer bench in market','Confirm lead source quality (county/GIS free first)','Attorney state check','Troy approves expansion before any spend or sending'],
  recommendation:'Recommend only — Troy approves expansion; AI never expands or spends alone.'};}
function buyerDemand(verifiedMap,deals,storeRecords){
 const map=verifiedMap&&typeof verifiedMap==='object'?verifiedMap:{};
 const entries=Object.values(map);const byHow={};
 for(const b of entries)byHow[b.how||'unknown']=(byHow[b.how||'unknown']||0)+1;
 const byState={};for(const d of deals||[])if(d.state)byState[d.state]=(byState[d.state]||0)+1;
 return{verifiedBuyers:entries.length,buyerEntries:entries.length,buyerStoreRecords:(storeRecords==null?null:storeRecords),countExplanation:entries.length+' verified buyer entr'+(entries.length===1?'y':'ies')+' stored inside '+(storeRecords==null?'the buyer-verified map record':storeRecords+' buyer-verified store record(s) (one map key holds all entries)')+' — store record count is keys, not buyers; correct buyer count is entries.',byHow,dealStates:byState,
  strongest:Object.entries(byState).sort((a,b)=>b[1]-a[1]).map(([state,deals])=>({state,deals})),
  note:'Verified = confirmed buy box / POF / deal-room offer only. Master buyer database (assets/master-buyers.js) is not aggregated server-side; purchase history/preferences shown only where recorded — never invented, unverified ≠ cash-ready.',
  missing:['Buyer purchase locations/preferences/price ranges beyond recorded deals','Buyer response/engagement aggregation']}; }
function dealView(d){
 const base=brain&&brain._test?brain._test.dealIntelligence(d||{}):{};
 const missing=[...(base.missing||[])];
 for(const k of['address','owner','comps','leadSource','contactHistory','buyerDemand','acquisitionStatus'])
  if(!d||d[k]===undefined||d[k]===null||d[k]==='')missing.push(k);
 return{address:(d&&d.address)||null,owner:(d&&d.owner)||null,leadSource:(d&&d.leadSource)||null,
  comps:(d&&d.comps)||null,arv:base.arv,mao:base.mao,lao:base.lao,spread:base.spread,score:base.score,
  confidence:base.confidence,acquisitionStatus:(d&&d.acquisitionStatus)||null,
  buyerDemand:(d&&d.buyerDemand)||null,
  estimatedAssignmentPotential:base.spread!==null&&base.spread!==undefined?{amount:base.spread,label:'ESTIMATE only (MAO − seller price); not recorded revenue'}:null,
  missing:[...new Set(missing)],
  warnings:['Sold comps only, exact-first; never inflate ARV','MAO is ceiling; no offer without ARV/repairs/sqft','Missing fields stay missing — verify before offer']}; }
function learningInsights(outcomes){
 const out=Array.isArray(outcomes)?outcomes:[];
 const group=k=>{const g={};for(const o of out){const key=o[k]||'unknown';g[key]=g[key]||{total:0,closed:0};g[key].total++;if(o.result==='closed')g[key].closed++;}
  return Object.entries(g).map(([name,v])=>({name,...v,closeRate:v.total?Math.round(100*v.closed/v.total):null,
   confidence:v.total>=5?'sample ≥5':'low — sample <5, do not treat as pattern'}));};
 return{sample:out.length,byMarket:group('market'),byLeadSource:group('leadSource'),
  patterns:learning?learning.outcomePatterns(out):null,
  note:'Verified recorded outcomes only, separated from predictions. Sample sizes shown; AI recommends, never changes workflows/formulas/legal/prompts/sending alone.'};}
function executiveMetrics(d){
 return{activeMarkets:d.activeMarkets??null,qualifiedOpportunities:d.qualified??null,
  qualifiedNote:d.qualified==null?'Not directly countable from store totals — classified list lives in Conversations/Commander':null,
  dealsUnderReview:d.dealsUnderReview??null,appointments:d.appointments??null,
  contracts:d.contracts??null,closedDeals:d.closedDeals??null,
  recordedAssignmentRevenue:d.recordedRevenue??null,
  projectedRevenue:d.projectedRevenue??null,
  revenueNote:'Recorded = closed outcomes only. Projected/expected is NOT collected cash and never merged with recorded.',
  buyerCoverage:d.verifiedBuyers??null,buyerCoverageNote:d.buyerCoverageNote||null,dataFreshness:d.at||null,
  dataQualityWarnings:d.warnings||[]};}
function storeFor(event,name){if(!blobs)throw new Error('blobs unavailable');try{blobs.connectLambda&&blobs.connectLambda(event);}catch(e){}return blobs.getStore(name);}
async function listCount(event,name){try{const r=await storeFor(event,name).list();return{store:name,records:((r&&r.blobs)||[]).length,ok:true};}catch(e){return{store:name,records:null,ok:false,error:String(e.message||e).slice(0,140)};}}
async function readJson(event,name,key,def){try{const v=await storeFor(event,name).get(key,{type:'json'});return v&&typeof v==='object'?v:def;}catch(e){return def;}}
async function home(event){
 const started=Date.now();
 const weights=normWeights(await readJson(event,STORE,'weights',DEFAULT_WEIGHTS));
 const history=await readJson(event,STORE,'history',[]);
 const audit=await readJson(event,STORE,'audit',[]);
 let workflows=[],counts={byMarket:{},totals:{},total:0};
 try{const eff=await wfStore.loadEffective(event);workflows=Object.values(eff.map||eff.workflows||{});}catch(e){}
 try{counts=await engine.counts(event);}catch(e){}
 // Closing deals: index + capped reads (paginated, never whole DB)
 const dealIndex=await readJson(event,'closing-tracker','deal:index',{ids:[]});
 const dealIds=(dealIndex.ids||[]).slice(0,50);const deals=[];
 for(const id of dealIds){const d=await readJson(event,'closing-tracker','deal:'+id,null);if(d)deals.push(d);}
 const dealsByMarket={};for(const d of deals){const k=String(d.market||'unknown').toLowerCase();dealsByMarket[k]=(dealsByMarket[k]||0)+1;}
 const verifiedMap=await readJson(event,'buyer-verified','map',{});
 const learn={outcomes:await readJson(event,'cc-learning','outcomes',[])};
 const storeNames=['cc-enrollments','cc-conversations','cc-opportunities','cc-calendar','cc-contract-signing','closing-tracker','buyer-verified','cc-learning','cc-master-brain'];
 const storeCounts={};await Promise.all(storeNames.map(async n=>storeCounts[n]=await listCount(event,n)));
 const seen=new Set();const markets=[];
 for(const w of workflows.filter(x=>x.telnyxMarket||x.market)){
  const market=String(w.telnyxMarket||w.market).toLowerCase();if(seen.has(market))continue;seen.add(market);
  const c=(counts.byMarket||{})[market]||{};
  markets.push({market,name:w.name||market,status:w.status||'published',state:MARKET_STATE[market]||null,
   queued:c.queued||0,sent:c.sent||0,endedError:c['ended-error']||0,stages:c,
   deals:dealsByMarket[market]||0,verifiedBuyers:null,
   source:'cc-workflows + cc-enrollments stage counts',asOf:new Date().toISOString()});}
 // Markets present in engine counts but no workflow row still surface honestly
 for(const [market,c] of Object.entries(counts.byMarket||{})){
  if(seen.has(market)||market==='unknown')continue;
  markets.push({market,name:market,status:'no workflow row',state:MARKET_STATE[market]||null,
   queued:c.queued||0,sent:c.sent||0,endedError:c['ended-error']||0,stages:c,
   deals:dealsByMarket[market]||0,verifiedBuyers:null,source:'cc-enrollments stage counts',asOf:new Date().toISOString()});}
 const ranked=rankMarkets(markets,weights);
 const closedOutcomes=learn.outcomes.filter(o=>o.result==='closed');
 const recordedRevenue=closedOutcomes.length?closedOutcomes.reduce((s,o)=>s+(Number(o.assignmentFee)||0),0):null;
 const warnings=[];
 if(!markets.length)warnings.push('No market workflows/counts returned — check Workflows/engine.');
 if(learn.outcomes.length<5)warnings.push('Only '+learn.outcomes.length+' recorded outcome(s) — market learning patterns not yet supported (need 5+).');
 warnings.push('External population/housing/foreclosure/vacancy/competition data unavailable — no approved provider; not fabricated.');
 const exec=executiveMetrics({activeMarkets:ranked.filter(m=>m.status==='published').length,qualified:null,
  dealsUnderReview:storeCounts['cc-opportunities'].records,appointments:storeCounts['cc-calendar'].records,
  contracts:storeCounts['cc-contract-signing'].records,
  closedDeals:deals.filter(d=>String(d.status||'').toLowerCase()==='closed').length,
  recordedRevenue,projectedRevenue:null,verifiedBuyers:Object.keys(verifiedMap).length,buyerCoverageNote:Object.keys(verifiedMap).length+' buyer entries in '+(storeCounts['buyer-verified'].records??'—')+' store record(s) (map key)',
  at:new Date().toISOString(),warnings});
 return{at:new Date().toISOString(),processingMs:Date.now()-started,
  phase3:{note:'Phase 3 Master AI Brain verified live before Phase 4 (10/10 agents, Eval Lab 19/19, commit ae9e13f) — parent live check Dec 19 2026.'},
  connected:['Property Intelligence','Comps & Underwriting','Deal Commander','Acquisitions Intelligence','Dispositions & Buyer Intelligence','Master AI Brain','Self-Learning AI','Closing Tracker','Workflows/Enrollments'],
  weights,markets:ranked,states:stateGrid(ranked),
  countyZip:{deals:deals.slice(0,50).map(d=>({city:d.city||null,state:d.state||null,zip:d.zip||null,market:d.market||null,status:d.status||null})),
   note:'County/ZIP analysis limited to recorded closing-deal locations; no external county/ZIP feed approved — not fabricated.'},
  buyerDemand:buyerDemand(verifiedMap,deals,storeCounts['buyer-verified'].records),
  expansion:ranked.slice(0,6).map(expansionPlan),
  learning:learningInsights(learn.outcomes),executive:exec,history:history.slice(0,30),
  stores:storeCounts,
  unavailable:['Population/housing indicators','Foreclosure/pre-foreclosure activity','Vacancy/distressed indicators','Equity/ownership aggregates','Competition/investor demand (external)','County/ZIP market feeds','Buyer purchase history beyond recorded deals'],
  security:{role:roleAccess(ccAuth.authTier?ccAuth.authTier(event):'full'),
   rules:['Admin full-tier only; Irish dialer tier denied','Weight changes + snapshots audit-logged','No paid APIs/data providers/skip tracing','AI recommends only; Troy approves expansion/production changes']},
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
  const b=body();const s=storeFor(event,STORE);
  const audit=async entry=>{const log=await readJson(event,STORE,'audit',[]);
   log.unshift({at:new Date().toISOString(),actor:ccAuth.userId?ccAuth.userId(event):'admin',...entry});
   await s.setJSON('audit',log.slice(0,300));};
  if(action==='weights'){if(!b.confirm)return json(400,{error:'Confirmation required for scoring weight change.'});
   const w=normWeights(b.weights);await s.setJSON('weights',w);await audit({action,weights:w});return json(200,{weights:w});}
  if(action==='snapshot'){const h=await home(event);
   const snap={at:h.at,markets:h.markets.map(m=>({market:m.market,queued:m.queued,sent:m.sent,score:m.scoring.score}))};
   const hist=await readJson(event,STORE,'history',[]);hist.unshift(snap);await s.setJSON('history',hist.slice(0,90));
   await audit({action,markets:snap.markets.length});return json(200,snap);}
  if(action==='deal-view')return json(200,dealView(b));
  if(action==='expansion'){const h=await home(event);
   const m=h.markets.find(x=>x.market===String(b.market||'').toLowerCase());
   return json(200,expansionPlan(m||null));}
  return json(400,{error:'unknown action'});
 }catch(e){return json(500,{error:String(e&&e.message||e).slice(0,300)});}
};
exports._test={STATES,MARKET_STATE,DEFAULT_WEIGHTS,roleAccess,normWeights,scoreMarket,rankMarkets,stateGrid,expansionPlan,buyerDemand,dealView,learningInsights,executiveMetrics};
