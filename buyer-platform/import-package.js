'use strict';
// Canonical import package — LOCAL/SYNTHETIC ONLY. No production import,
// deploy, enroll, keys, live operation, sending, or spending.
// Basis preserved: 6,522 live IDs / 24,608 reconciled records.
// Unknown stays unknown; inferred never verified; send:false always.
const E=require('./evidence.js');
const BASIS=Object.freeze({liveIds:6522,reconciled:24608});
const STATUSES=['live','tombstone','unresolved'];
const isDate=s=>typeof s==='string'&&!isNaN(Date.parse(s));

function validateRecord(r){
  const reasons=[];
  if(!r||typeof r!=='object')return['not_an_object'];
  if(!/^CB-[A-Z0-9]+$/.test(r.canonicalId||''))reasons.push('bad_canonicalId');
  if(r.status&&!STATUSES.includes(r.status))reasons.push('bad_status');
  if(r.phones&&!Array.isArray(r.phones))reasons.push('phones_not_array');
  if(r.emails&&!Array.isArray(r.emails))reasons.push('emails_not_array');
  if(r.purchaseHistory&&!Array.isArray(r.purchaseHistory))reasons.push('purchaseHistory_not_array');
  return reasons;
}

// Dedupe by canonicalId ONLY. Shared phone/email = flag, never merge.
function dedupe(records){
  const seen=new Set(),kept=[],duplicates=[];
  for(const r of records){
    if(seen.has(r.canonicalId)){duplicates.push(r.canonicalId);continue;}
    seen.add(r.canonicalId);kept.push(r);
  }
  const byContact=new Map();
  for(const r of kept)for(const c of [...(r.phones||[]),...(r.emails||[])]){
    if(!byContact.has(c))byContact.set(c,[]);
    byContact.get(c).push(r.canonicalId);
  }
  const sharedContactFlags=[...byContact.entries()]
    .filter(([,ids])=>new Set(ids).size>1)
    .map(([contact,ids])=>({contact,canonicalIds:[...new Set(ids)],autoMerge:false}));
  return{kept,duplicates,sharedContactFlags};
}

function consentAuditReadiness(records,scope='deal-distribution'){
  const counts={proven:0,revoked:0,missing:0,incomplete:0,dnd:0,notLive:0,eligible:0};
  const fieldGaps={source:0,timestamp:0,scope:0,evidence:0};
  for(const r of records){
    const a=E.consentAudit(r,scope);
    if(a.reason==='proven')counts.proven++;
    else if(a.reason==='revoked')counts.revoked++;
    else if(a.reason==='missing_consent_ineligible')counts.missing++;
    else if(a.reason==='incomplete_evidence_ineligible')counts.incomplete++;
    else if(a.reason==='dnd')counts.dnd++;
    else if(a.reason==='not_live')counts.notLive++;
    if(a.eligible)counts.eligible++;
    const c=r.consentRecord;
    if(c){ // evidence-field completeness on records claiming consent
      if(!c.source)fieldGaps.source++;
      if(!isDate(c.timestamp))fieldGaps.timestamp++;
      if(!c.scope)fieldGaps.scope++;
      if(!c.evidence)fieldGaps.evidence++;
    }
  }
  return{scope,counts,fieldGaps,requiredFields:['source','timestamp','scope','evidence'],
    revocationHandling:'revokedAt wins over proven; revoked = ineligible',
    missingConsent:'ineligible',distributionDisabled:true,send:false,
    productionConsentProven:0};
}

function buildManifest(records,opts={}){
  const basis=opts.basis||BASIS;
  const now=opts.now||new Date('2026-12-22T00:00:00Z');
  const input=Array.isArray(records)?records:[];
  const rejected=[],valid=[];
  input.forEach((r,i)=>{
    const reasons=validateRecord(r);
    if(reasons.length)rejected.push({index:i,canonicalId:r&&r.canonicalId||null,reasons});
    else valid.push(r);
  });
  const{kept,duplicates,sharedContactFlags}=dedupe(valid);
  const prepared=kept.map(r=>({...r,provenance:E.normalizeProvenance(r),
    purchaseHistory:(r.purchaseHistory||[]).map(E.classifyPurchase)}));
  const live=prepared.filter(r=>r.status==='live');
  const purchases=prepared.reduce((s,r)=>{const p=E.purchaseSummary(r);
    s.total+=p.total;s.confirmed+=p.confirmed;s.inferred+=p.inferred;return s;},
    {total:0,confirmed:0,inferred:0});
  const freshnessDist={fresh:0,aging:0,stale:0,unknown:0};
  const confidenceDist={high:0,medium:0,low:0,unknown:0};
  for(const r of prepared){
    freshnessDist[E.freshness(r,now).level]++;
    confidenceDist[r.provenance.confidence]++;
  }
  const unknownSource=prepared.filter(r=>r.provenance.source==='unknown').length;
  const manifest={
    kind:'canonical-import-manifest',mode:'local_synthetic_prep_only',
    basis:{liveIds:basis.liveIds,reconciled:basis.reconciled},
    counts:{input:input.length,valid:valid.length,prepared:prepared.length,
      rejected:rejected.length,duplicatesRemoved:duplicates.length,
      live:live.length,tombstone:prepared.filter(r=>r.status==='tombstone').length,
      unresolved:prepared.filter(r=>r.status==='unresolved').length,
      unknownSource,knownSource:prepared.length-unknownSource},
    rejected,duplicates,sharedContactFlags,autoMerge:false,
    provenance:{unknownSource,neverInvented:true,
      fields:['source','sourceDate','importDate','lastVerifiedDate','confidence']},
    purchaseHistory:{...purchases,
      rule:'confirmed requires address+date+price+source; inferred never verified/unscored'},
    freshness:freshnessDist,confidence:confidenceDist,
    coverage:E.coverage(prepared),
    consent:consentAuditReadiness(prepared,opts.scope),
    validation:{
      dedupeByCanonicalIdOnly:true,sharedContactNeverMerges:true,
      unknownLabeledNotInvented:true,inferredNeverVerified:true,
      missingConsentIneligible:true,distributionDisabled:true,send:false,
      basisPreserved:basis.liveIds===6522&&basis.reconciled===24608,
      // Synthetic sample counts are NOT the live basis; reconciliation to
      // 6,522/24,608 can only be proven at authorized production import.
      sampleMatchesLiveBasis:false,
      reconciliationNote:'sample manifest only; live reconciliation requires separate authorization'},
    ready:[
      'canonical import package + manifest generation (local/synthetic)',
      'dedupe by canonicalId only; shared phone/email flagged, never merged',
      'provenance/freshness/confidence labeling, unknown never invented',
      'confirmed vs inferred purchase-history classification',
      'geographic coverage + missing-state gap reporting',
      'consent audit readiness (source/timestamp/scope/evidence/revocation)',
      'distribution hard-disabled, send=false',
      'full local regression suite'],
    requiresSeparateAuthorization:[
      'production canonical import of 6,522 IDs / 24,608 records',
      'production storage activation / live record-shape verification',
      'production consent capture (currently 0 proven)',
      'enrollment / signing-key generation / pin deploy',
      'live window activation (W-4/CW-6/authenticated headers proof)',
      'S25 Chrome-proper benchmark (Troy declined re-run)',
      'any buyer messaging / distribution sending',
      'any further production deployment / spending'],
    send:false,distributionDisabled:true,
  };
  return{manifest,prepared};
}

module.exports={BASIS,validateRecord,dedupe,consentAuditReadiness,buildManifest};
