'use strict';
// Evidence-backed quality upgrade. Local/synthetic only. Unknown stays unknown.
const STATES=['AL','AK','AZ','AR','CA','CO','CT','DE','FL','GA','HI','ID','IL','IN','IA','KS','KY','LA','ME','MD','MA','MI','MN','MS','MO','MT','NE','NV','NH','NJ','NM','NY','NC','ND','OH','OK','OR','PA','RI','SC','SD','TN','TX','UT','VT','VA','WA','WV','WI','WY','DC'];
const isDate=s=>typeof s==='string'&&!isNaN(Date.parse(s));
// 1 Provenance: never invent; absent -> unknown/unverified labels
function normalizeProvenance(p){
 const pr=p.provenance||{};
 return {source:pr.source||'unknown',sourceDate:isDate(pr.sourceDate)?pr.sourceDate:null,
  importDate:isDate(pr.importDate)?pr.importDate:null,lastVerifiedDate:isDate(pr.lastVerifiedDate)?pr.lastVerifiedDate:null,
  confidence:['high','medium','low'].includes(pr.confidence)?pr.confidence:'unknown',
  verified:!!(pr.source&&isDate(pr.lastVerifiedDate))};
}
function importPrep(records,basis={liveIds:6522,reconciled:24608}){
 const seen=new Set(),dup=[],out=[];
 for(const r of records){if(!/^CB-[A-Z0-9]+$/.test(r.canonicalId||''))continue;
  if(seen.has(r.canonicalId)){dup.push(r.canonicalId);continue;}seen.add(r.canonicalId);
  out.push({...r,provenance:normalizeProvenance(r)});}
 return {prepared:out,duplicates:dup,basis,unknownProvenance:out.filter(r=>r.provenance.source==='unknown').length,
  note:'prep only; no live import without separate authorization'};
}
// 2 Purchase evidence: confirmed requires address+date+price+source; else inferred
function classifyPurchase(h){
 const confirmed=!!(h.address&&isDate(h.date)&&Number.isFinite(h.price)&&h.source);
 return {...h,evidenceClass:confirmed?'confirmed':'inferred',verified:confirmed};
}
function purchaseSummary(p){const hs=(p.purchaseHistory||[]).map(classifyPurchase);
 return {total:hs.length,confirmed:hs.filter(h=>h.verified).length,inferred:hs.filter(h=>!h.verified).length,items:hs};}
// 3 Verification freshness / stale / confidence
function freshness(p,now=new Date()){
 const pr=normalizeProvenance(p);const d=pr.lastVerifiedDate;
 const ageDays=d?Math.floor((now-Date.parse(d))/864e5):null;
 const level=!d?'unknown':ageDays<=90?'fresh':ageDays<=365?'aging':'stale';
 return {ageDays,level,confidence:level==='fresh'?'high':level==='aging'?'medium':level==='stale'?'low':'unknown',
  activeClaim:level==='fresh'||level==='aging'}; // no evidence -> no active claim
}
// 4 Coverage gaps by geo level
function coverage(profiles){
 const live=profiles.filter(p=>p.status==='live');const sets={zip:new Set(),city:new Set(),county:new Set(),state:new Set()};
 for(const p of live)for(const l of p.criteria?.locations||[])for(const k in sets)if(l[k])sets[k].add(l[k]);
 return {zip:sets.zip.size,city:sets.city.size,county:sets.county.size,state:sets.state.size,statesTotal:51,
  missingStates:STATES.filter(s=>!sets.state.has(s)),
  acquisitionOptions:['county/GIS public records (free)','existing reconciled records','lawful public sources; paid per-hit skip trace requires separate approval']};
}
// 5 Consent audit: source+timestamp+scope required; revocation wins; send=false
function consentAudit(p,scope='deal-distribution'){
 const c=p.consentRecord;let eligible=false,reason='missing_consent_ineligible';
 if(c?.revokedAt){reason='revoked';}
 else if(c&&c.source&&isDate(c.timestamp)&&(c.scope||scope)===scope){eligible=true;reason='proven';}
 else if(c)reason='incomplete_evidence_ineligible';
 if(p.dnd){eligible=false;reason='dnd';}
 if(p.status!=='live'){eligible=false;reason='not_live';}
 return {eligible,reason,send:false,scope,source:c?.source||null,timestamp:c?.timestamp||null,revokedAt:c?.revokedAt||null};
}
// 6 Scoring: confirmed history only for history points; missing=0, full denominator
function evidenceScore(p,property,now=new Date()){
 const reasons=[];let score=0;const ps=purchaseSummary(p);const f=freshness(p,now);
 const locs=p.criteria?.locations||[];
 if(locs.some(l=>l.zip===property.zip||l.city===property.city||l.county===property.county||l.state===property.state)){score+=18;reasons.push('geo_match');}
 if(ps.confirmed){score+=12*Math.min(1,ps.confirmed/5);reasons.push(`confirmed_history_${ps.confirmed}`);}
 if(ps.inferred)reasons.push(`inferred_history_${ps.inferred}_unscored`);
 const c=p.criteria||{};
 if(Number.isFinite(c.maxPrice)&&Number.isFinite(property.price)&&property.price<=c.maxPrice){score+=25;reasons.push('price_match');}
 if(c.propertyTypes?.includes(property.propertyType)){score+=15;reasons.push('type_match');}
 if(f.level==='fresh'){score+=15;reasons.push('fresh_verified');}else if(f.level==='aging'){score+=7.5;reasons.push('aging_verified');}
 if(p.verification?.status==='verified'){score+=15;reasons.push('verified');}
 const completeness=[ps.confirmed>0,locs.length>0,Number.isFinite(c.maxPrice),!!c.propertyTypes?.length,f.level!=='unknown',p.verification?.status==='verified'].filter(Boolean).length/6;
 return {score:Math.round(score*10)/10,max:100,reasons,confidence:Math.round(completeness*100)/100,missingInflates:false};
}
// 7 Competitive benchmark: measurable local metrics, competitor = not_measured
function benchmark(profiles,property){
 const live=profiles.filter(p=>p.status==='live');const t0=Date.now();
 const ranked=live.map(p=>evidenceScore(p,property)).sort((a,b)=>b.score-a.score);
 const ms=Date.now()-t0;const cov=coverage(profiles);
 const confirmed=live.reduce((s,p)=>s+purchaseSummary(p).confirmed,0);
 const consent=live.filter(p=>consentAudit(p).eligible).length;
 return {basis:{liveIds:6522,reconciled:24608},sample:live.length,matchMs:ms,topScore:ranked[0]?.score??null,
  coverageStates:cov.state,confirmedPurchases:confirmed,consentEligible:consent,send:false,
  investorBase:'not_measured_no_comparable_evidence',superiorityClaim:false,
  metrics:['data_quality','coverage','history_evidence','search_speed','matching','ranking','distribution_controls','analytics']};
}
const E={normalizeProvenance,importPrep,classifyPurchase,purchaseSummary,freshness,coverage,consentAudit,evidenceScore,benchmark,STATES};
if(typeof module!=='undefined')module.exports=E;if(typeof window!=='undefined')window.E=E;
