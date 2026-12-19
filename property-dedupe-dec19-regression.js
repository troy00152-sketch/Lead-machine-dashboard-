'use strict';
const assert=require('assert');
const store=require('./netlify/functions/cc-workflows-store');
const engine=require('./netlify/functions/cc-workflow-engine');
class FakeStore{constructor(){this.data=new Map()}async get(k,o){if(!this.data.has(k))return null;const v=this.data.get(k);return o&&o.type==='json'?JSON.parse(v):v}async set(k,v){this.data.set(k,String(v))}async delete(k){this.data.delete(k)}}
const wf=new FakeStore(),en=new FakeStore(),cv=new FakeStore();
store._test.setStoreFactory(()=>wf);
engine._test.setStores({enrollments:en,conversations:cv});
const sent=[];engine._test.setSendSms(async({to,body})=>{sent.push({to,body});return{id:'t'+sent.length,from:'+19045550100'}});
engine._test.setRandom(()=>0);
const MON=Date.UTC(2026,10,16,17,0,0);
let pass=0,fail=0;
async function check(n,fn){try{await fn();pass++;console.log('PASS',n)}catch(e){fail++;console.log('FAIL',n,e.message)}}
const rec=k=>JSON.parse(en.data.get(k));
(async()=>{
 await check('normalize suffix/case/zip+4',async()=>{
  assert.strictEqual(engine._test.propertyKeyOf({address1:'5534 Gable Lane',postalCode:'32209-1234'}),engine._test.propertyKeyOf({address1:'5534 GABLE LN',postalCode:'32209'}));
  assert.strictEqual(engine._test.propertyKeyOf({address1:'5534 Gable Ln'}),null);
 });
 await check('Cheryl: second number same house ended at enroll, one send',async()=>{
  const a=await engine.enroll({phone:'+19049933075',firstName:'Cheryl',address1:'5534 Gable Ln',city:'Jacksonville',postalCode:'32209',tags:['carolina sms','lead - sms']},{});
  const b=await engine.enroll({phone:'+19049932075',firstName:'Cheryl',address1:'5534 Gable Lane',city:'Jacksonville',postalCode:'32209',tags:['carolina sms','lead - sms']},{});
  assert.strictEqual(a.enrollment.stage,'queued');
  assert.strictEqual(b.enrollment.stage,'ended-duplicate-property');
  await engine.tick(MON,{});
  assert.strictEqual(sent.filter(s=>s.body.includes('5534 Gable')).length,1);
 });
 await check('Kinard: co-owners same house, one send',async()=>{
  const a=await engine.enroll({phone:'+19045550111',firstName:'George',address1:'3522 Plum St',city:'Jacksonville',postalCode:'32206',tags:['carolina sms','lead - sms']},{});
  const b=await engine.enroll({phone:'+19045550112',firstName:'Dorothy',address1:'3522 Plum Street',city:'Jacksonville',postalCode:'32206',tags:['carolina sms','lead - sms']},{});
  assert.strictEqual(a.enrollment.stage,'queued');
  assert.strictEqual(b.enrollment.stage,'ended-duplicate-property');
  await engine.tick(MON,{});
  assert.strictEqual(sent.filter(s=>s.body.includes('3522 Plum')).length,1);
 });
 await check('different house same street sends',async()=>{
  const a=await engine.enroll({phone:'+19045550113',firstName:'A',address1:'3524 Plum St',city:'Jacksonville',postalCode:'32206',tags:['carolina sms','lead - sms']},{});
  assert.strictEqual(a.enrollment.stage,'queued');
  await engine.tick(MON,{});
  assert.strictEqual(sent.filter(s=>s.to==='+19045550113').length,1);
 });
 await check('send-time guard ends pre-fix queued duplicate',async()=>{
  // Simulate pre-fix: claim owned by sent Cheryl record, queued dupe inserted directly
  const dupe={key:'19045550114',phone:'+19045550114',name:'Cheryl',firstName:'Cheryl',address1:'5534 Gable Ln',city:'Jacksonville',postalCode:'32209',market:'carolina',tags:['carolina sms','lead - sms'],path:'A',stage:'queued',enrolledAt:Date.now(),sentAt:null};
  en.data.set(dupe.key,JSON.stringify(dupe));
  const idx=JSON.parse(en.data.get('index'));idx.enrollments[dupe.key]={market:'carolina',stage:'queued',enrolledAt:dupe.enrolledAt};en.data.set('index',JSON.stringify(idx));
  await engine.tick(MON,{});
  assert.strictEqual(rec(dupe.key).stage,'ended-duplicate-property');
  assert.strictEqual(sent.filter(s=>s.to===dupe.phone).length,0);
 });
 console.log(pass+'/'+(pass+fail));process.exit(fail?1:0);
})();
