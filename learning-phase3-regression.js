// Phase 3 self-learning regression — real code, no fake counts.
'use strict';
const assert=require('assert');let n=0;const t=(name,fn)=>{fn();n++;console.log('ok',name);};
const L=require('./netlify/functions/cc-learning');
const M=require('./bot/src/memory');
t('memory extracts price/condition/timeline/motivation',()=>{
 const m=M.extractMemory([{direction:'outbound',body:'What shape is it in?'},{direction:'inbound',body:'Roof old, kitchen needs work. Want 90k, moving next month, inherited it, vacant.'}]);
 assert.strictEqual(m.askingPrice,90000);assert(m.answeredTopics.includes('condition'));
 assert(m.answeredTopics.includes('timeline'));assert.strictEqual(m.occupancy,'vacant');});
t('memory lines forbid re-ask',()=>{
 const s=M.memoryContextLines([{direction:'inbound',body:'I want $85,000, roof is bad'}]);
 assert(/NEVER re-ask/.test(s)&&/85,000/.test(s));});
t('empty history = no invented memory',()=>{assert.strictEqual(M.memoryContextLines([]),'');});
t('analyze hot / not-interested',()=>{
 assert.strictEqual(L.analyzeConversation([{direction:'inbound',body:'Yes call me, want 80000, sell this month'}]).classification,'HOT');
 assert.strictEqual(L.analyzeConversation([{direction:'inbound',body:'No interest'}]).classification,'NOT INTERESTED');});
t('performance: no ratings = no manufactured %',()=>{
 const p=L.performanceCounts({feedback:[],knowledge:[],versions:[],tests:[],outcomes:[]});
 assert.strictEqual(p.answerAccuracyRated,null);assert.strictEqual(p.feedbackTotal,0);});
t('performance rated accuracy real',()=>{
 const p=L.performanceCounts({feedback:[{verdict:'accurate',status:'approved'},{verdict:'inaccurate',status:'pending'}],knowledge:[],versions:[],tests:[],outcomes:[]});
 assert.strictEqual(p.answerAccuracyRated.pct,50);assert.strictEqual(p.correctionsPending,1);});
t('patterns refuse small sample',()=>{
 const r=L.outcomePatterns([{result:'closed'}]);assert.strictEqual(r.patterns.length,0);assert(/Not enough/.test(r.note));});
t('patterns with sample + correlation caveat',()=>{
 const out=Array.from({length:6},(_,i)=>({result:i<4?'closed':'lost',leadSource:'code-violation',estimatedArv:100000,actualResale:105000,assignmentFee:8000}));
 const r=L.outcomePatterns(out);assert(r.patterns.length>=1);assert(/Correlation/.test(r.note));});
t('knowledge retrieval approved only',()=>{
 const docs=[{id:'1',title:'A',body:'wholesaling disclosure rules',status:'approved',version:1},{id:'2',title:'B',body:'wholesaling secrets',status:'pending',version:1}];
 const r=L.retrieveKnowledge(docs,'wholesaling disclosure');assert.strictEqual(r.length,1);assert.strictEqual(r[0].id,'1');});
t('version gate: AI cannot approve, admin can, rollback works',()=>{
 assert.strictEqual(L.transitionVersion({status:'proposed'},'approve','ai'),null);
 assert.strictEqual(L.transitionVersion({status:'proposed'},'approve','admin').status,'approved');
 assert.strictEqual(L.transitionVersion({status:'approved'},'rollback','admin').status,'rolled-back');
 assert.strictEqual(L.transitionVersion({status:'rejected'},'approve','admin'),null);});
t('testing lab all real cases pass',()=>{
 const r=L.runTestLab();assert.strictEqual(r.passed,r.total,JSON.stringify(r.cases.filter(c=>!c.pass)));});
t('automation recs from real gaps only',()=>{
 const r=L.automationRecommendations({feedback:[{status:'pending'}],knowledge:[],versions:[],tests:[],outcomes:[]});
 assert(r.recommendations.length>=3);});
console.log('learning-phase3',n+'/'+n);
