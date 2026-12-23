'use strict';
// Local/shadow buyer platform. No production, live data, sending, or persistence.
// Identity safeguards: canonicalId required, tombstone/unresolved excluded from
// matching/distribution, never auto-merge, never invent contact/consent/verification.
const WEIGHTS = Object.freeze({locationHistory:30, price:25, characteristics:15, activity:15, verifiedCapacity:15});
const PROFILE_FIELDS = ['canonicalId','status','purchaseHistory','criteria','verification','activity','consent','dnd'];
function validateProfile(p){
  const errors=[];
  if(!p||typeof p!=='object') return {ok:false,errors:['not_object']};
  if(!/^CB-[A-Z0-9]+$/.test(p.canonicalId||'')) errors.push('canonicalId');
  if(!['live','tombstone','unresolved'].includes(p.status)) errors.push('status');
  if(p.purchaseHistory!==undefined && !Array.isArray(p.purchaseHistory)) errors.push('purchaseHistory');
  if(p.consent!==undefined && !['proven','unknown','revoked'].includes(p.consent)) errors.push('consent');
  return {ok:errors.length===0,errors};
}
const clamp01=v=>Math.max(0,Math.min(1,Number.isFinite(v)?v:0));
// Transparent scoring: missing evidence scores 0 against full denominator (never inflates).
function scoreBuyer(p, property){
  const reasons=[]; let score=0; let evidence=0;
  const hist=Array.isArray(p.purchaseHistory)?p.purchaseHistory:[];
  const locs=p.criteria?.locations||[];
  const locMatch=locs.some(l=>l.zip===property.zip||l.city===property.city||l.county===property.county||l.state===property.state);
  if(locMatch){score+=WEIGHTS.locationHistory*0.6;reasons.push('location_match');evidence++;}
  if(hist.length){score+=WEIGHTS.locationHistory*0.4*Math.min(1,hist.length/5);reasons.push(`purchase_history_${hist.length}`);evidence++;}
  const c=p.criteria||{};
  if(Number.isFinite(c.maxPrice)&&Number.isFinite(property.price)){
    if(property.price<=c.maxPrice){score+=WEIGHTS.price;reasons.push('price_in_criteria');}
    evidence++;
  }
  let charHits=0,charKnown=0;
  for(const k of ['beds','baths','type']){
    if(c[k]!==undefined&&property[k]!==undefined){charKnown++;if(c[k]===property[k])charHits++;}
  }
  if(charKnown){score+=WEIGHTS.characteristics*(charHits/charKnown);reasons.push(`characteristics_${charHits}/${charKnown}`);evidence++;}
  if(Number.isFinite(p.activity?.daysSinceActive)){
    score+=WEIGHTS.activity*clamp01(1-p.activity.daysSinceActive/365);reasons.push('activity_recency');evidence++;
  }
  if(p.verification?.status==='verified'){score+=WEIGHTS.verifiedCapacity;reasons.push('verified');evidence++;}
  else if(p.verification?.status==='partial'){score+=WEIGHTS.verifiedCapacity*0.5;reasons.push('partially_verified');evidence++;}
  return {canonicalId:p.canonicalId,score:Math.round(score*100)/100,maxScore:100,confidence:Math.min(1,evidence/5),reasons};
}
function searchBuyers(profiles,q={}){
  return profiles.filter(p=>p.status==='live').filter(p=>{
    const locs=p.criteria?.locations||[];
    if(q.zip) return locs.some(l=>l.zip===q.zip);
    if(q.city) return locs.some(l=>l.city===q.city);
    if(q.county) return locs.some(l=>l.county===q.county);
    if(q.state) return locs.some(l=>l.state===q.state);
    return true; // nationwide
  }).sort((a,b)=>a.canonicalId.localeCompare(b.canonicalId));
}
function matchProperty(profiles,property){
  return profiles.filter(p=>p.status==='live'&&!p.dnd)
    .map(p=>scoreBuyer(p,property))
    .filter(r=>r.score>0)
    .sort((a,b)=>b.score-a.score||b.confidence-a.confidence||a.canonicalId.localeCompare(b.canonicalId));
}
// Distribution PREP only: returns eligible list, sends nothing.
// Hard gates before ranking: live, consent proven, not DND.
function distributionPrep(profiles,property){
  const eligible=profiles.filter(p=>p.status==='live'&&p.consent==='proven'&&!p.dnd);
  return {send:false,gate:'opt_in_proven_required',ranked:matchProperty(eligible,property),
    excluded:profiles.length-eligible.length};
}
const BP={WEIGHTS,PROFILE_FIELDS,validateProfile,scoreBuyer,searchBuyers,matchProperty,distributionPrep};
if(typeof module!=='undefined')module.exports=BP; if(typeof window!=='undefined')window.BP=BP;
