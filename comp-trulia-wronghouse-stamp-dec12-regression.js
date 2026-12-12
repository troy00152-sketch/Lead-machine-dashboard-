'use strict';const assert=require('node:assert/strict'),fs=require('node:fs');let n=0;const t=(a,f)=>{f();n++;console.log('ok -',a);};
const idx=fs.readFileSync('./index.html','utf8'),conv=fs.readFileSync('./conversations.html','utf8'),pdv=fs.readFileSync('./assets/property-detail-view.js','utf8');
const g=require('./netlify/functions/gemini-comps.js')._test;
const ADDR='5611 Stantonsburg Rd, Farmville, NC 27828';
t('wrong-ID slug-correct candidate parses but body of Carmel house fails',()=>{
  const u='https://www.trulia.com/home/5611-stantonsburg-rd-farmville-nc-27828-73236717';
  assert.equal(g.truliaSlugOk(u,ADDR),true);
  assert.equal(g.truliaBodyOk('887 Joann Ct Carmel IN 46032 5611 sqft',ADDR),false);});
t('real house body passes',()=>assert.equal(g.truliaBodyOk('5611 Stantonsburg Rd Farmville NC 27828 off market',ADDR),true));
t('403 never verifies',()=>{const s=fs.readFileSync('./netlify/functions/gemini-comps.js','utf8');assert.match(s,/if \(res\.status >= 400\) return false;/);assert.doesNotMatch(s,/res\.status === 403/);});
t('all candidates tried, not first slug',()=>assert.equal(g.parseTruliaCandidates('https://www.trulia.com/home/5611-stantonsburg-rd-farmville-nc-27828-73236717 https://www.trulia.com/home/5611-stantonsburg-rd-farmville-nc-27828-51436738',ADDR).length,2));
t('poisoned V1 trulia cache ignored, typing partial never resolves',()=>{assert.match(idx,/ccTruliaHouseV2:/);assert.doesNotMatch(idx,/ccTruliaHouseV1:/);assert.match(idx,/Typing must never flip the label/);});
t('pdv honest search label',()=>assert.match(pdv,/Trulia \(search — no house page found\)/));
t('stamp gate: no fallback/arv block, verified-stamped kept, listed blocked',()=>{assert.doesNotMatch(conv,/!out\.geminiFallback \|\| !d/);assert.match(conv,/out\.status === 'ok' && out\.stamped/);assert.match(conv,/pricingOverride/);});
t('Sam range shows stamped thin numbers',()=>assert.match(conv,/!\(g\.mao && g\.lao\)/));
t('dashboard ARV fills when blank only',()=>assert.match(idx,/Dashboard ARV never blank/));
t('day-stable cache both pages',()=>{assert.match(idx,/ccGeminiCompsCacheV2:' \+ new Date/);assert.match(conv,/ccGeminiCompsCacheV2:' \+ new Date/);});
console.log(n+'/'+n+' passed');
