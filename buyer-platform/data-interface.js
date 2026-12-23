'use strict';
// Canonical local data interface. Synthetic seed DB ONLY (no live buyer data);
// production adapter swaps seed for canonical store behind same interface.
// Basis: 6,522 live IDs / 24,608 reconciled records (shadow counts).
(function(){
const BP=(typeof module!=='undefined')?require('./buyer-platform.js'):window.BP;
const EN=(typeof module!=='undefined')?require('./engagement.js'):window.EN;
// Synthetic seed records (test fixtures, not results): varied consent/status.
const seed=[
 {canonicalId:'CB-AAA111',status:'live',consent:'proven',dnd:false,purchaseHistory:[{zip:'32209'},{zip:'32210'},{zip:'32209'},{},{}],criteria:{maxPrice:50000,beds:3,baths:1,type:'single-family',locations:[{zip:'32209',city:'Jacksonville',county:'Duval',state:'FL'}]},verification:{status:'verified'},activity:{daysSinceActive:0}},
 {canonicalId:'CB-BBB222',status:'live',consent:'unknown',dnd:false,criteria:{locations:[{state:'FL'}]}},
 {canonicalId:'CB-CCC333',status:'tombstone',consent:'proven',criteria:{locations:[{zip:'32209'}]}},
 {canonicalId:'CB-DDD444',status:'live',consent:'proven',dnd:true,purchaseHistory:[{}],criteria:{maxPrice:90000,locations:[{zip:'32209',city:'Jacksonville',county:'Duval',state:'FL'}]},verification:{status:'verified'},activity:{daysSinceActive:2}},
 {canonicalId:'CB-EEE555',status:'unresolved',consent:'proven',criteria:{locations:[{zip:'32209'}]}},
 {canonicalId:'CB-FFF666',status:'live',consent:'revoked',dnd:false,purchaseHistory:[{},{}],criteria:{maxPrice:60000,beds:3,baths:1,type:'single-family',locations:[{zip:'32209',city:'Jacksonville',county:'Duval',state:'FL'}]},verification:{status:'partial'},activity:{daysSinceActive:30}},
 {canonicalId:'CB-GGG777',status:'live',dnd:false,purchaseHistory:[{}],criteria:{maxPrice:45000,beds:3,locations:[{city:'Jacksonville',county:'Duval',state:'FL'}]},verification:{status:'partial'},activity:{daysSinceActive:90}}
];
const consentRecords={ // actual consent-state records; absent => ineligible
 'CB-AAA111':{state:'proven',source:'synthetic-form',at:'2026-12-22'},
 'CB-FFF666':{state:'revoked',source:'synthetic-optout',at:'2026-12-22'}};
const engagementEvents=[{canonicalId:'CB-AAA111',type:'response'},{canonicalId:'CB-AAA111',type:'interest'}];
function withConsent(p){const r=consentRecords[p.canonicalId];
 return {...p,consent:r?r.state:'unknown'};} // default ineligible
const profiles=()=>seed.map(withConsent);
const DB={
 basis:{liveIds:6522,reconciled:24608,syntheticSeed:seed.length},
 profiles,
 search:q=>BP.searchBuyers(profiles(),q||{}),
 profile:id=>profiles().find(p=>p.canonicalId===id)||null,
 score:(p,prop)=>BP.scoreBuyer(p,prop),
 match:prop=>BP.matchProperty(profiles(),prop),
 distribution:prop=>BP.distributionPrep(profiles(),prop), // send:false always
 consentOf:id=>consentRecords[id]||{state:'unknown'},
 eligible:id=>{const p=DB.profile(id);return !!(p&&p.status==='live'&&p.consent==='proven'&&!p.dnd);},
 engagement:()=>engagementEvents.slice(),
 recordEngagement:e=>EN.recordEngagement(engagementEvents,e),
 analytics:()=>EN.analytics(engagementEvents),
 consentCapture:(id,proof)=>EN.consentCapture({canonicalId:id},proof)
};
if(typeof module!=='undefined')module.exports=DB;
if(typeof window!=='undefined')window.DB=DB;
})();
