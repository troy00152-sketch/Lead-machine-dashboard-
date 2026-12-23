'use strict';
/* SINGLE ENTRY — Nationwide Buyer Intelligence Platform (local/synthetic).
   Integrates: search/profiles/matching (BP), engagement/consent (EN),
   data interface (DB), evidence/provenance (E), quality (Q),
   market intelligence (MI); Node-only: import package, persistence,
   production-readiness adapters. Sending DISABLED (send:false always).
   No live data/import/enroll/keys/deploy/spend. Basis 6,522 / 24,608. */
(function(){
const node=typeof module!=='undefined';
const BP=node?require('./buyer-platform.js'):window.BP;
const EN=node?require('./engagement.js'):window.EN;
const DB=node?require('./data-interface.js'):window.DB;
const E=node?require('./evidence.js'):window.E;
const Q=node?require('./quality.js'):window.Q;
const MI=node?require('./market-intelligence.js'):window.MI;
const SV=node?require('./staging-vault.js'):window.SV;
const HUNTER=node?require('./hunter.js'):window.HUNTER;
const IMP=node?require('./import-package.js'):null;
const PR=node?require('./production-readiness.js'):null;
const PLATFORM={
 basis:Object.freeze({liveIds:6522,reconciled:24608}),
 sending:Object.freeze({enabled:false,send:false,gate:'consent_proven_plus_separate_authorization'}),
 // Core workflow PROPERTY -> ANALYZE -> FIND -> MATCH -> RANK -> DISTRIBUTE(disabled) -> TRACK
 search:q=>DB.search(q), profile:id=>DB.profile(id), profiles:()=>DB.profiles(),
 score:(p,prop)=>BP.scoreBuyer(p,prop), evidenceScore:(p,prop)=>E.evidenceScore(p,prop),
 match:prop=>DB.match(prop), distribution:prop=>DB.distribution(prop),
 eligible:id=>DB.eligible(id), consentOf:id=>DB.consentOf(id),
 consentCapture:(id,proof)=>DB.consentCapture(id,proof),
 consentAudit:(records)=>E.consentAudit(records||DB.profiles()),
 engagement:()=>DB.engagement(), recordEngagement:e=>DB.recordEngagement(e),
 analytics:()=>DB.analytics(),
 quality:()=>Q.qualityAudit(DB.profiles()),
 coverage:()=>E.coverage(DB.profiles()),
 market:()=>MI.marketIntelligence(DB.profiles()),
 vault:SV?SV.seed:null, stagingVault:SV, hunter:HUNTER,
 huntPlan:()=>HUNTER?HUNTER.huntPlan():null, huntDryRun:()=>HUNTER?HUNTER.dryRun():null,
 hunterDashboard:()=>HUNTER?{plan:HUNTER.huntPlan(),coverage:HUNTER.coverageMap(),
  history:HUNTER.runHistory(),analytics:HUNTER.discoveryAnalytics(SV?SV.seed:null),
  gates:{liveFetch:false,scheduled:false,productionImport:false,tracing:false,
   messaging:false,deployment:false,send:false}}:null,
 discoveryAnalytics:()=>HUNTER?HUNTER.discoveryAnalytics(SV?SV.seed:null):null,
 vaultReview:id=>SV?SV.seed.reviewCandidate(id):null,
 provenance:p=>E.normalizeProvenance(p),
 purchaseSummary:p=>E.purchaseSummary(p),
 freshness:p=>E.freshness(p),
 importManifest:records=>IMP?IMP.buildManifest(records||DB.profiles())
   :{basis:PLATFORM.basis,note:'import package Node-only; no live import authorized'},
 benchmark:prop=>E.benchmark(DB.profiles(),prop||{}),
 modules:{BP,EN,DB,E,Q,MI,SV,HUNTER,importPackage:IMP,productionReadiness:PR},
 workflow(prop){const ranked=PLATFORM.match(prop);
  return {property:prop,ranked,distribution:PLATFORM.distribution(prop),
   analytics:PLATFORM.analytics(),market:PLATFORM.market(),
   quality:PLATFORM.quality(),send:false};}
};
if(node)module.exports=PLATFORM;
if(typeof window!=='undefined')window.PLATFORM=PLATFORM;
})();
