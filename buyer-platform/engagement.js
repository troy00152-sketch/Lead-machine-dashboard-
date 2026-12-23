'use strict';
// Engagement/analytics prep, synthetic/local only. Sending disabled.
function recordEngagement(events,e){if(!e?.canonicalId||!e?.type)return{ok:false};events.push({...e,at:e.at||null});return{ok:true,count:events.length};}
function analytics(events){const by={};for(const e of events)by[e.type]=(by[e.type]||0)+1;return{total:events.length,byType:by,uniqueBuyers:new Set(events.map(e=>e.canonicalId)).size};}
function consentCapture(p,proof){return{canonicalId:p.canonicalId,consent:proof?.source&&proof?.at?'proven':'unknown',send:false,gate:'sending_disabled'};}
const EN={recordEngagement,analytics,consentCapture};
if(typeof module!=='undefined')module.exports=EN; if(typeof window!=='undefined')window.EN=EN;
