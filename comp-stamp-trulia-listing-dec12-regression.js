'use strict';const assert=require('node:assert/strict'),fs=require('node:fs');let n=0;const t=(a,f)=>{f();n++;console.log('ok -',a);};
const conv=fs.readFileSync('./conversations.html','utf8'),idx=fs.readFileSync('./index.html','utf8'),im=fs.readFileSync('./cc-imagery.js','utf8');
t('fallback stamps fields+save',()=>{assert.match(conv,/panelStampGeminiFallback/);assert.match(conv,/getElementById\('pArv'\)/);assert.match(conv,/await savePanelFields\(\)/);});
t('fallback stamp guards listed/verified',()=>assert.match(conv,/out\.status === 'listed' \|\| out\.arv/));
t('Sam range uses fallback numbers',()=>assert.match(conv,/g\.geminiFallback && g\.mao && g\.lao/));
t('Trulia honest label default+reset+imagery',()=>{assert.match(idx,/id="compTruliaLink"[^>]*>🏠 Trulia \(search/);assert.match(im,/Trulia \(search — no house page found\)/);assert.doesNotMatch(idx,/id="compTruliaLink"[^>]*>🏠 Trulia ↗/);});
t('Trulia house label only on /home/',()=>assert.match(idx,/Trulia house ↗/));
t('listing one truth, no clear-to-comp gate',()=>{assert.doesNotMatch(idx,/✓ Not listed — clear to comp\.<\/div>/);assert.match(idx,/not verified clear\. Hand-check/);});
console.log(n+'/'+n+' passed');
