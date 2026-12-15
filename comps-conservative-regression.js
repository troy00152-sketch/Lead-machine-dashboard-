// Conservative comps regression (Dec 14 late, Zach Ginn).
// Live: 2224 Gemini ARV $149.9K single anchor (prior ~$110K);
// 521 $132,450 off $169.9K+$95K. Inflated ARV = dangerous MAO.
const fs = require('fs'); const path = require('path');
const gem = require('./netlify/functions/gemini-comps.js')._test;
let pass=0, fail=0;
const check=(n,ok)=>{ok?pass++:fail++;console.log((ok?'ok - ':'FAIL - ')+n);};

// 2224 single top comp, prior deal-room $110K
let r={arv:149900,arvLow:120000,arvHigh:149900,confidence:'medium',excluded:[],best3:[{address:'1741 Tyler St, Jacksonville, FL 32209',amount:149900}]};
gem.guardRead(r,'2224 W 44th St, Jacksonville, FL 32209',[],{priorArv:110000});
check('2224 ARV 105-115K not 149.9', r.arv>=105000&&r.arv<=115000);
check('2224 single anchor LOW', r.confidence==='low'&&r.anchorCount===1);
let r0={arv:149900,arvLow:120000,excluded:[],best3:[{address:'1741 Tyler St',amount:149900}]};
gem.guardRead(r0,'2224 W 44th St, Jacksonville, FL 32209',[],{});
check('2224 no-prior single haircut', r0.arv>=105000&&r0.arv<=115000);
// >25% jump flagged, headline prior
let rj={arv:150000,arvLow:140000,excluded:[],best3:[{address:'A St',amount:145000},{address:'B St',amount:150000},{address:'C St',amount:148000}]};
gem.guardRead(rj,'2224 W 44th St, Jacksonville, FL 32209',[],{priorArv:110000});
check('jump flagged headline prior', rj.flaggedJump===true&&rj.arv===110000&&rj.rawArv>137500);
// 521 high outlier dropped
let r5={arv:132450,arvLow:85000,arvHigh:169900,excluded:[],best3:[{address:'High St, Birmingham, AL',amount:169900},{address:'Low St, Birmingham, AL',amount:95000}]};
gem.guardRead(r5,'521 80th St S, Birmingham, AL 35206',[],{});
check('521 ARV 85-95K not 132', r5.arv>=85000&&r5.arv<=95000);
check('521 high outlier excluded', r5.best3.length===1&&r5.excluded.some(e=>/high outlier/.test(e.reason)));
// 3 retail cluster median, top outlier out
let r3={arv:130000,excluded:[],best3:[{address:'A St',amount:102000,sqft:900},{address:'B St',amount:110000,sqft:888},{address:'C St',amount:115000,sqft:910},{address:'D St',amount:160000,sqft:900}]};
r3.best3=r3.best3.slice(0,3); // best3 cap; median check
gem.guardRead(r3,'2224 W 44th St, Jacksonville, FL 32209',[],{subjectSqft:888});
check('2224 cluster median ~108-112K', r3.arv>=105000&&r3.arv<=115000);
let rh={arv:125000,excluded:[],best3:[{address:'A St',amount:100000},{address:'B St',amount:105000},{address:'C St',amount:150000}]};
gem.guardRead(rh,'1 Main St, Jacksonville, FL',[],{});
check('high >130% median excluded', rh.best3.length===2&&rh.arv<110000);
// prompts conservative
const p=gem.buildPrompt({address:'2224 W 44th St'},[],{repairs:30000,grounding:true});
check('prompt conservative Zach', /CONSERVATIVE \(Zach Ginn\)/.test(p)&&/never anchor on the single highest/i.test(p));
check('short prompt conservative', /CONSERVATIVE/.test(gem.buildShortGroundingPrompt({address:'x'},{})));
// address completion 904 + florida
const conv=fs.readFileSync(path.join(__dirname,'conversations.html'),'utf8');
const m=conv.match(/function panelCompleteAddress\(rc\) \{[\s\S]*?\n\}\nfunction panelCompsAddress/);
const panelCompleteAddress=eval('('+m[0].replace(/\nfunction panelCompsAddress$/,'')+')');
let a=panelCompleteAddress({address1:'2224 West 44th Street',city:'',state:'FL',zip:'',market:'florida',phone:'+19045020985'});
check('2224 904 -> Jacksonville FL', a.city==='Jacksonville'&&a.state==='FL');
check('dossier linkage lookup wired', /cc-dossier-api\?address=/.test(conv)&&/priorArv/.test(conv));
check('cache bust conservative', /ccGeminiCompsCacheV3conservative/.test(conv));
const cc=fs.readFileSync(path.join(__dirname,'command-center.html'),'utf8');
check('CC prior ARV + flagged display', /systemArv:priorArv/.test(cc)&&/flagged >25% jump/.test(cc));
const doss=fs.readFileSync(path.join(__dirname,'netlify/functions/cc-dossier-api.js'),'utf8');
check('dossier inflated never headline', /flaggedArv/.test(doss)&&/1\.25 \* dealRoomArv/.test(doss));
console.log(`\n${pass} pass / ${fail} fail`); process.exit(fail?1:0);
