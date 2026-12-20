// Phase2 Automation Control Tower: real stores only, admin full tier.
'use strict';
const ccAuth=require('./cc-auth');
let blobs=null;try{blobs=require('@netlify/blobs');}catch(e){}
let wfStore=null,engine=null;try{wfStore=require('./cc-workflows-store');}catch(e){}try{engine=require('./cc-workflow-engine');}catch(e){}
const TOWER='cc-control-tower';
const DEPTS=[
 ['Contacts / imports','cc-enrollments'],['Seller SMS workflows','cc-workflows'],['Inbound conversations','cc-conversations'],
 ['Amber AI','cc-bot-config'],['Sam voice AI','cc-dialer'],['Single-line dialer','cc-dialer'],['Triple-line dialer','cc-dialer'],
 ['Irish dialer','cc-dialer'],['Deal Commander','cc-opportunities'],['AI Attorney','cc-attorney'],['Self-Learning AI','cc-learning'],
 ['Skip tracing','cc-skiptrace'],['County imports','cc-enrollments'],['Contracts / signatures','cc-contract-signing'],
 ['Pipeline / closing','closing-tracker'],['Buyer database','buyer-verified'],['Backup','cc-backups-vault'],['Alerts / watchdog','cc-notifications']];
function storeFor(event,name){if(!blobs)throw new Error('blobs unavailable');try{blobs.connectLambda&&blobs.connectLambda(event);}catch(e){}return blobs.getStore(name);}
async function listCount(event,name){try{const r=await storeFor(event,name).list();return{store:name,records:((r&&r.blobs)||[]).length,ok:true};}catch(e){return{store:name,records:null,ok:false,error:String(e.message||e).slice(0,160)};}}
async function readJson(event,name,key,def){try{const v=await storeFor(event,name).get(key,{type:'json'});return v&&typeof v==='object'?v:def;}catch(e){return def;}}
function windowState(w,now){ // Mon-Sat 11-5 in workflow tz
 const tz=(w&&w.window&&w.window.timezone)||'America/New_York';
 const p=new Intl.DateTimeFormat('en-US',{timeZone:tz,weekday:'short',hour:'numeric',minute:'numeric',hour12:false}).formatToParts(now||new Date());
 const get=t=>p.find(x=>x.type===t).value;const day=get('weekday');let h=+get('hour');if(h===24)h=0;const mins=h*60+(+get('minute'));
 const open=day!=='Sun'&&mins>=660&&mins<1020;
 return{timezone:tz,day,open,minutesLeft:open?1020-mins:0,minutesUntilOpen:open?0:(day==='Sun'||mins>=1020?null:660-mins)};}
function forecastQueue(q){ // q: queued,sentToday?,dripPerDay,window
 const ratePerMin=1; // engine drip 1/min/market (existing)
 const cap=q.dripPerDay||300;const canSendToday=q.window.open?Math.min(q.window.minutesLeft,cap):0;
 const depletionMins=q.queued>0?q.queued/ratePerMin:null;
 const runsDry=q.window.open&&q.queued<q.window.minutesLeft&&q.queued<cap;
 return{queued:q.queued,ratePerMin,canSendRestOfWindow:canSendToday,depletionMinutes:depletionMins,
  forecast:q.queued===0?'EMPTY — no leads waiting':runsDry?'WILL RUN DRY before window close':'Enough queued for rest of window (at 1/min)',
  alertBeforeDry:runsDry||q.queued===0};}
function retryDecision(job){ // idempotency gate
 if(!job)return{allow:false,reason:'no job'};
 if(job.delivered||job.status==='delivered'||job.status==='sent')return{allow:false,reason:'already delivered/sent — duplicate-send protection'};
 if((job.attempts||0)>=3)return{allow:false,reason:'retry limit 3 reached — dead-letter'};
 if(job.sealed||job.dnd||job.optOut)return{allow:false,reason:'sealed/DND/opt-out — never retry'};
 return{allow:true,reason:'failed, undelivered, under retry limit'};}
function buildAlerts(d){const a=[];
 for(const m of d.markets||[])if(m.forecast.alertBeforeDry)a.push({severity:m.queued===0?'critical':'warning',kind:'queue-dry',title:m.market+' queue '+(m.queued===0?'empty':'will run dry'),detail:m.forecast.forecast+' · queued '+m.queued,action:'Refill quality stacked leads before window; do not bypass DND/window.'});
 for(const f of (d.flags||[]).filter(x=>x.status==='open'||!x.status).slice(0,50))a.push({severity:/stall|stuck|error|fail/i.test(f.type||'')?'critical':'warning',kind:f.type||'flag',title:f.type||'Open flag',detail:String(f.preview||f.detail||f.key||'').slice(0,240),action:'Review in Conversations/Workflows; fix cause, do not blind-retry sends.'});
 if(d.backup&&d.backup.lastRunAgeHours!=null&&d.backup.lastRunAgeHours>30)a.push({severity:'critical',kind:'backup-stale',title:'Backup stale',detail:'Last run '+d.backup.lastRunAgeHours+'h ago',action:'Open Backup & Recovery and run backup.'});
 for(const dep of d.departments||[])if(!dep.ok)a.push({severity:'warning',kind:'store-unavailable',title:dep.name+' store unavailable',detail:dep.error||dep.store,action:'Check Netlify Blobs/function logs.'});
 return a;}
function recommendations(d){const r=[];
 for(const m of d.markets||[]){if(m.forecast.alertBeforeDry)r.push(m.market+': refill before dry — forecast '+m.forecast.forecast);
  if(m.endedError>0)r.push(m.market+': '+m.endedError+' ended-error enrollments — review dead-letter, retry only undelivered under limit.');}
 if((d.flags||[]).some(f=>f.type==='engine-stall'))r.push('Engine stall flagged — watchdog cause on flag; do not republish/enroll blindly.');
 if(!r.length)r.push('No bottleneck detected from live counts. AI recommends only; production changes need Troy.');
 return r;}
async function audit(event,entry){const s=storeFor(event,TOWER);const log=await readJson(event,TOWER,'audit',[]);log.unshift({at:new Date().toISOString(),actor:ccAuth.userId?ccAuth.userId(event):'admin',...entry});await s.setJSON('audit',log.slice(0,300));}
async function home(event){
 const started=Date.now();
 const uniq=[...new Set(DEPTS.map(x=>x[1]))];
 const counts={};await Promise.all(uniq.map(async n=>counts[n]=await listCount(event,n)));
 const departments=DEPTS.map(([name,store])=>({name,store,records:counts[store].records,ok:counts[store].ok,error:counts[store].error||null,
  status:counts[store].ok?'live':'unavailable',note:store==='cc-dialer'?'Shared dialer store (single/triple/Irish/Sam legs)':store==='cc-enrollments'?'Shared contacts/enrollments/county staging store':null}));
 let workflows=[],engineCounts={byMarket:{},totals:{},total:0};
 try{const eff=await wfStore.loadEffective(event);workflows=Object.values(eff.map||eff.workflows||{});}catch(e){}
 try{engineCounts=await engine.counts(event);}catch(e){}
 const markets=workflows.filter(w=>w.telnyxMarket||w.market).map(w=>{
  const market=String(w.telnyxMarket||w.market).toLowerCase();const c=(engineCounts.byMarket||{})[market]||{};
  const queued=c.queued||0;const win=windowState(w);
  return{id:w.id,name:w.name,market,status:w.status||'published',dripPerDay:w.dripPerDay||null,window:win,queued,
   sent:c.sent||0,endedError:c['ended-error']||0,endedDnc:c['ended-dnc']||0,endedBadNumber:c['ended-bad-number']||0,
   stages:c,forecast:forecastQueue({queued,dripPerDay:w.dripPerDay,window:win}),
   dependencies:['cc-enrollments','cc-conversations','Telnyx A2P','cc-workflow-tick (1/min)','watchdog']};});
 const flagsDoc=await readJson(event,'cc-notifications','flags',{flags:[]});
 const flags=Array.isArray(flagsDoc)?flagsDoc:(flagsDoc.flags||[]);
 const manifest=await readJson(event,'cc-backups-vault','manifest',[]);
 const lastRun=Array.isArray(manifest)&&manifest[0]?manifest[0]:null;
 const offsite=await readJson(event,'cc-backups-vault','offsite',null);
 const bot=await readJson(event,'cc-bot-config','config',{});
 const retryQ=await listCount(event,'cc-bot-retry-queue');
 const auditLog=await readJson(event,TOWER,'audit',[]);
 const disabled=await readJson(event,TOWER,'disabled-integrations',[]);
 const automations=[
  {id:'workflow-tick',name:'SMS workflow tick',status:markets.some(m=>m.status==='published')?'running':'paused',lastSuccess:null,next:'every minute (existing scheduler)',processingMs:null,note:'Last/next exact execution not recorded by engine — labeled unverified, not invented.'},
  {id:'watchdog',name:'Watchdog / stall detection',status:'running',lastSuccess:null,next:'with tick',processingMs:null,note:'Flags below are live watchdog output.'},
  {id:'backup-nightly',name:'Nightly backup',status:lastRun?'completed':'unknown',lastSuccess:lastRun?lastRun.at:null,next:'07:00 UTC daily',processingMs:null},
  {id:'bot-retry',name:'Amber retry queue',status:retryQ.ok?'live':'unavailable',queued:retryQ.records,lastSuccess:null,next:'on inbound/tick',processingMs:null}];
 const data={at:new Date().toISOString(),processingMs:Date.now()-started,departments,markets,automations,
  flags:flags.slice(0,100),openFlags:flags.filter(f=>f.status==='open'||!f.status).length,
  bot:{amber:bot.ashley||null,sam:bot.sam||null},backup:{lastRun:lastRun?{at:lastRun.at,done:lastRun.done,total:lastRun.total,complete:lastRun.complete}:null,
   lastRunAgeHours:lastRun?Math.round((Date.now()-new Date(lastRun.at))/36e5):null,offsite:offsite?{stores:offsite.stores,records:offsite.records,drill:offsite.drill||null}:null},
  deadLetter:{endedError:markets.reduce((a,m)=>a+m.endedError,0),retryQueue:retryQ.records,policy:'Retry only failed+undelivered+unsealed, max 3; delivered/sent never re-sent.'},
  disabledIntegrations:disabled,audit:auditLog.slice(0,50),
  unverified:['Exact last/next tick execution timestamps (engine does not record them)','Per-dialer-mode split inside shared cc-dialer store','Delivery status beyond enrollment stage counts']};
 data.alerts=buildAlerts(data);data.recommendations=recommendations(data);return data;}
exports.handler=async(event)=>{
 const headers={'Content-Type':'application/json','Cache-Control':'no-store'};const json=(c,o)=>({statusCode:c,headers,body:JSON.stringify(o)});
 if(!ccAuth.isAdmin(event))return json(401,{error:'Admin sign-in required.'});
 const q=event.queryStringParameters||{};const action=q.action||'home';
 const body=()=>{try{return JSON.parse(event.body||'{}');}catch(e){return{};}};
 try{
  if(action==='home')return json(200,await home(event));
  if(event.httpMethod!=='POST')return json(405,{error:'POST required for controls.'});
  const b=body();
  if(!b.confirm)return json(400,{error:'Confirmation required for live controls.'});
  if(action==='pause'||action==='resume'){
   if(!wfStore)return json(503,{error:'Workflow store unavailable.'});
   const def=await wfStore.setStatus(event,String(b.id||''),action==='pause'?'draft':'published');
   if(!def)return json(404,{error:'Workflow not found.'});
   await audit(event,{action,id:b.id});return json(200,{ok:true,workflow:{id:def.id,status:def.status}});}
  if(action==='retry-preview'||action==='retry'){
   if(!engine)return json(503,{error:'Engine unavailable.'});
   const dry=action==='retry-preview';
   const r=await engine.retryFailedSends(String(b.market||''),event,{dryRun:dry});
   await audit(event,{action,market:b.market,requeued:(r.requeued||[]).length});
   return json(200,{ok:true,dryRun:dry,result:r,note:'Strict engine eligibility: all outbound failed, no inbound, unsealed, bad numbers excluded. Re-queued drip through normal window/cap.'});}
  if(action==='disable-integration'||action==='enable-integration'){
   const name=String(b.name||'').slice(0,80);if(!name)return json(400,{error:'name required'});
   let list=await readJson(event,TOWER,'disabled-integrations',[]);
   list=action==='disable-integration'?[...new Set([...list,name])]:list.filter(x=>x!==name);
   await storeFor(event,TOWER).setJSON('disabled-integrations',list);
   await audit(event,{action,name});
   return json(200,{ok:true,disabledIntegrations:list,note:'Recorded in Control Tower. Underlying provider switch remains in its own department — this flag does not bypass safety rules.'});}
  return json(400,{error:'unknown action'});
 }catch(e){return json(500,{error:String(e&&e.message||e).slice(0,300)});}
};
exports._test={windowState,forecastQueue,retryDecision,buildAlerts,recommendations,DEPTS};
