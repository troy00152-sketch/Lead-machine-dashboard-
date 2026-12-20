// Phase4 National Market & Deal Intelligence regression — pure logic + page parse + nav.
'use strict';const fs=require('fs'),path=require('path');
const M=require('./netlify/functions/cc-market-intel')._test;
let pass=0,fail=0;const t=(n,c)=>{if(c){pass++;console.log('ok',n);}else{fail++;console.log('FAIL',n);}};
t('50 states',M.STATES.length===50&&M.STATES.includes('FL')&&M.STATES.includes('WY'));
t('role gate full/irish/none',M.roleAccess('full').access&&!M.roleAccess('irish').access&&!M.roleAccess(null).access);
t('weights normalize to 100',(()=>{const w=M.normWeights({leadSupply:60,sentActivity:60});return Math.abs(Object.values(w).reduce((a,b)=>a+b,0)-100)<0.6;})());
t('empty market no invented score',(()=>{const s=M.scoreMarket({});return s.score===null&&/Limited data/.test(s.label);})());
t('strong internal market scores high',(()=>{const s=M.scoreMarket({queued:300,sent:5000,endedError:0,verifiedBuyers:5,deals:2});return s.score>=90&&s.coverage===100;})());
t('partial factors lower confidence',(()=>{const s=M.scoreMarket({queued:30});return s.score!==null&&s.coverage<50&&/low/.test(s.confidence);})());
t('ranking order + null last',(()=>{const r=M.rankMarkets([{market:'a',queued:300,sent:5000,endedError:0},{market:'b'}]);return r[0].market==='a'&&r[0].rank===1&&r[1].scoring.score===null;})());
t('state grid 50, inactive limited data',(()=>{const g=M.stateGrid(M.rankMarkets([{market:'jacksonville',queued:100,sent:1000,endedError:0}]));const fl=g.find(x=>x.state==='FL'),tx=g.find(x=>x.state==='TX');return g.length===50&&fl.active&&!tx.active&&/Limited data/.test(tx.indicator);})());
t('expansion missing + approval',(()=>{const e=M.expansionPlan({market:'jacksonville',queued:10,scoring:{score:50,confidence:'medium'}});return e.missing.length>=2&&/Troy approves/.test(e.recommendation)&&e.nextSteps.length>=3;})());
t('buyer demand verified only',(()=>{const b=M.buyerDemand({a:{how:'pof'},b:{how:'confirmed'}},[{state:'FL'}]);return b.verifiedBuyers===2&&b.byHow.pof===1&&b.dealStates.FL===1&&/never invented/.test(b.note);})());
t('deal view golden + estimate labeled',(()=>{const d=M.dealView({address:'2224 W 44th St',arv:110900,mao:56630,sellerPrice:37000});return d.lao===39641&&d.estimatedAssignmentPotential.amount===19630&&/ESTIMATE/.test(d.estimatedAssignmentPotential.label);})());
t('deal view missing not invented',(()=>{const d=M.dealView({});return d.arv===null&&d.missing.includes('comps')&&d.estimatedAssignmentPotential===null;})());
t('learning sample confidence',(()=>{const l=M.learningInsights([{market:'florida',leadSource:'sms',result:'closed'}]);return l.sample===1&&/low/.test(l.byMarket[0].confidence);})());
t('executive recorded vs projected separate',(()=>{const e=M.executiveMetrics({recordedRevenue:3749});return e.recordedAssignmentRevenue===3749&&e.projectedRevenue===null&&/NOT collected/.test(e.revenueNote);})());
const html=fs.readFileSync(path.join(__dirname,'market-intel.html'),'utf8');
t('page script parses',(()=>{const m=html.match(/<script>([\s\S]*)<\/script>/);try{new Function(m[1]);return true;}catch(e){return false;}})());
t('page premium + back nav + honest data',/040b1a/.test(html)&&/← Dashboard/.test(html)&&/cc-market-intel/.test(html)&&/never fabricated/.test(html));
const idx=fs.readFileSync(path.join(__dirname,'index.html'),'utf8');
t('nav link in index',/market-intel\.html/.test(idx));
const fn=fs.readFileSync(path.join(__dirname,'netlify/functions/cc-market-intel.js'),'utf8');
t('admin gate + connectLambda + audit',/roleAccess\(tier\)/.test(fn)&&/connectLambda/.test(fn)&&/audit/.test(fn));
t('no paid provider calls',!/fetch\(|https?:\/\//.test(fn.replace(/\/\/.*/g,'')));
t('buyer entries vs store records labeled',(()=>{const b=M.buyerDemand({a:{how:'pof'},b:{how:'pof'},c:{how:'pof'},d:{how:'pof'},e:{how:'pof'},f:{how:'pof'}},[],1);return b.verifiedBuyers===6&&b.buyerStoreRecords===1&&/correct buyer count is entries/.test(b.countExplanation);})());
t('mobile table scroll wrapper',/tblwrap/.test(html)&&/overflow-x:auto/.test(html)&&/position:sticky/.test(html));
t('page signed-out lockout clears data+controls',/function lockOut/.test(html)&&/e\.status===401\|\|e\.status===403/.test(html)&&/clearInterval\(TIMER\)/.test(html)&&/Sign in to Command Center/.test(html)&&/btn-weights/.test(html));
// Handler-level signed-out / Irish / forged / expired auth (real cc-auth cookies)
process.env.GATE_SECRET='regression-secret';
const crypto=require('crypto');const H=require('./netlify/functions/cc-market-intel').handler;
const hmac=m=>crypto.createHmac('sha256','regression-secret').update(m).digest('hex');
const exp=Math.floor(Date.now()/1000)+3600;
(async()=>{const cases=[
 ['signed-out 401 no data','',401,'NOT_SIGNED_IN'],
 ['irish 403 no data','lm_irish='+exp+'.irish.'+hmac(exp+'.irish'),403,'FORBIDDEN_TIER'],
 ['forged full 401','lm_auth='+exp+'.deadbeef',401,'NOT_SIGNED_IN'],
 ['expired full 401','lm_auth=1000.'+hmac('1000'),401,'NOT_SIGNED_IN']];
 for(const [n,cookie,code,err] of cases){
  const r=await H({httpMethod:'GET',headers:{cookie},queryStringParameters:{action:'home'}});
  const b=JSON.parse(r.body);
  t('handler '+n,r.statusCode===code&&b.code===err&&!b.markets&&!b.executive);}
 const post=await H({httpMethod:'POST',headers:{},queryStringParameters:{action:'weights'},body:JSON.stringify({weights:{},confirm:true})});
 t('handler signed-out POST weights 401',post.statusCode===401);
 console.log(`market-intel-phase4: ${pass}/${pass+fail}`);
 process.exit(fail?1:0);})();
