// Dec 25 2026 Troy hard-lock refactor: deterministic filters BEFORE
// Gemini. Sold only, 0.5mi/90d widening to 1mi/180d, sqft ±20%,
// bed/bath ±1, year ±20, exclude distress/outliers, median PPSF
// top 3-5, confidence, MAO spread $10-15K. Pure, no AI, no spend.
// Realie/county rows enter as `sales`; gate/headline unchanged.
'use strict';
const {
  sanitizeAssumedFields,
  evaluateSqftConflict,
  ppsfSanityBand,
  isQuarantined,
} = require('./comps-validation-gates.js');
const num = v => { const n = Number(v); return isFinite(n) ? n : null; };
function median(a){const x=a.filter(v=>v>0).sort((p,q)=>p-q);if(!x.length)return 0;const m=x.length>>1;return x.length%2?x[m]:(x[m-1]+x[m])/2;}
function tierFor(arv){return arv<120000?0.70:arv<220000?0.80:arv<300000?0.815:arv<400000?0.829:0.849;}
const DISTRESS=/distress|fixer|as-is|fire|foreclos|auction|reo|short sale|non-arm|flagged transfer/i;
function reasonsFor(subject,r,stage,now){
  const out=[]; const amt=num(r.amount);
  const status=String(r.soldStatus||r.saleStatus||r.status||'').toLowerCase();
  if(!(amt>=10000))out.push('nominal/no sale price');
  if(/active|pending|contingent|listed|for sale|asking/.test(status))out.push('not sold (listing)');
  else if(!(r.sold===true||/sold|recorded|closed|transfer/.test(status)))out.push('sold status unproven');
  if(r.distressed===true||r.excluded===true||DISTRESS.test(String(r.why||r.condition||r.note||r.reason||'')))out.push('distressed');
  const d=num(r.distance); if(d==null)out.push('distance unproven'); else if(d>stage.maxDist)out.push('>'+stage.maxDist+'mi');
  const t=r.date?Date.parse(r.date):NaN;
  if(!isFinite(t))out.push('sale date missing'); else if(now-t>stage.maxDays*864e5||t>now+31*864e5)out.push('>'+stage.maxDays+'d');
  const compSqftConflict=evaluateSqftConflict(r);
  if(compSqftConflict.hasConflict)out.push(compSqftConflict.reason);
  if(subject.sqft>0){ if(!(r.sqft>0))out.push('sqft missing'); else if(Math.abs(r.sqft-subject.sqft)>0.20*subject.sqft)out.push('sqft outside ±20%'); }
  if(subject.beds!=null){ if(r.beds==null)out.push('beds missing'); else if(Math.abs(r.beds-subject.beds)>1)out.push('beds outside ±1'); }
  if(subject.baths!=null){ if(r.baths==null)out.push('baths missing'); else if(Math.abs(r.baths-subject.baths)>1)out.push('baths outside ±1'); }
  const sy=num(subject.yearBuilt), cy=num(r.yearBuilt!=null?r.yearBuilt:r.year_built);
  if(sy!=null){ if(cy==null)out.push('year missing'); else if(Math.abs(cy-sy)>20)out.push('year outside ±20'); }
  return out;
}
function score(subject,r){
  let s=0;
  if(r.distance!=null)s+=r.distance*2;
  if(subject.sqft>0&&r.sqft>0)s+=Math.abs(r.sqft-subject.sqft)/subject.sqft;
  if(subject.beds!=null&&r.beds!=null)s+=Math.abs(r.beds-subject.beds)*0.25;
  if(subject.baths!=null&&r.baths!=null)s+=Math.abs(r.baths-subject.baths)*0.25;
  return s;
}
function deterministicRefactor(subject,sales,opts){
  opts=opts||{}; const now=opts.now||Date.now();
  subject=sanitizeAssumedFields(subject||{});
  const subjSqftConflict=evaluateSqftConflict(subject);
  /* Rule 1 & Rule 2: Quarantined subject or subject sqft conflict -> no ARV, flag and stop. */
  if(isQuarantined(opts.subjectVerification,subject)||subjSqftConflict.hasConflict){
    const qReason=subjSqftConflict.hasConflict?subjSqftConflict.reason
      :((opts.subjectVerification&&opts.subjectVerification.reasons&&opts.subjectVerification.reasons.join('; '))||'subject quarantined');
    return {deterministicBeforeGemini:true,stage:null,stageLabel:null,quarantined:true,quarantineHold:true,
      manualReviewOnly:true,approvedEligible:false,surviving:[],rejected:[],survivingCount:0,rejectedCount:0,
      dateCutCount:0,medianPpsf:null,arv:null,mao:null,maoSpread:null,confidence:'low',
      basis:'QUARANTINED — no ARV produced ('+qReason+'). Flagged for manual review; never guessed.'};
  }
  const stages=[{num:1,label:'0.5mi/90d',maxDist:0.5,maxDays:90},{num:2,label:'1mi/180d',maxDist:1,maxDays:180},{num:3,label:'1mi/365d',maxDist:1,maxDays:365}];
  // Stage3: date-cut BEFORE pool — >365d (2017-2021 rows)
  // never enter surviving/rejected stage counts; counted separately.
  const pool=[], dateCut=[];
  for(const r of (sales||[])){
    const t=r&&r.date?Date.parse(r.date):NaN;
    if(isFinite(t)&&now-t>365*864e5)dateCut.push(Object.assign({},r,{rejectReasons:['date-cut >365d before pool']}));
    else pool.push(r);
  }
  let stage=stages[2], surviving=[], rejected=[];
  for(const st of stages){
    surviving=[]; rejected=dateCut.slice();
    for(const r of pool){
      const why=reasonsFor(subject,r,st,now);
      (why.length?rejected:surviving).push(why.length?Object.assign({},r,{rejectReasons:why}):r);
    }
    stage=st; if(surviving.length>=3)break;
  }
  // Rule 3: Price-per-square-foot sanity band rejects outlier comps BEFORE bimodal floor and ARV math.
  const _sanity=ppsfSanityBand(surviving,{isVacant:subject.isLot===true});
  if(_sanity.rejected.length){
    for(const item of _sanity.rejected){
      rejected.push(Object.assign({},item.comp,{rejectReasons:[item.reason]}));
    }
    surviving=_sanity.kept;
  }
  // Dec25 bimodal distress floor (Troy): median outlier filter fails
  // when pool splits retail vs distress (Ripley $27/$52 vs $166/$175:
  // median $109, 0.7-1.3x rejects ALL, kept=0, pool kept whole).
  // If max/min PPSF >2.0, drop below max(0.60*max, $75/sqft SFR floor)
  // as implied_distress_low_ppsf BEFORE median PPSF.
  const _ppsfAll=surviving.filter(r=>r.sqft>0&&r.amount>0).map(r=>r.amount/r.sqft);
  if(_ppsfAll.length>=2){
    const _mx=Math.max(..._ppsfAll),_mn=Math.min(..._ppsfAll);
    if(_mn>0&&_mx/_mn>2.0){
      const _floor=Math.max(0.60*_mx,75),_kept=[];
      for(const r of surviving){
        const p=r.sqft>0?r.amount/r.sqft:0;
        if(p>0&&p<_floor)rejected.push(Object.assign({},r,{rejectReasons:['implied_distress_low_ppsf']}));
        else _kept.push(r);
      }
      if(_kept.length)surviving=_kept;
    }
  }
  // Outlier exclusion on PPSF vs median (distress tail + high tail)
  const med0=median(surviving.filter(r=>r.sqft>0).map(r=>r.amount/r.sqft));
  if(med0>0&&surviving.length>=3){
    const kept=[];
    for(const r of surviving){
      const p=r.sqft>0?r.amount/r.sqft:0;
      if(p>0&&(p<0.7*med0||p>1.3*med0))rejected.push(Object.assign({},r,{rejectReasons:['PPSF outlier vs median']}));
      else kept.push(r);
    }
    if(kept.length>=3||kept.length)surviving=kept;
  }
  surviving.sort((a,b)=>(score(subject,a)-score(subject,b))||String(a.address).localeCompare(String(b.address)));
  const top=surviving.slice(0,5);
  const ppsfs=top.filter(r=>r.sqft>0).map(r=>r.amount/r.sqft);
  const medPpsf=median(ppsfs);
  const arv=(medPpsf>0&&subject.sqft>0)?Math.round(medPpsf*subject.sqft):null;
  const repairs=opts.repairs!=null?opts.repairs:30000;
  const mao=arv?Math.round((arv-repairs)*tierFor(arv)):null;
  // MAO spread $10-15K wide, centered on MAO
  const spreadW=mao?(top.length>=5?10000:15000):null;
  const maoSpread=mao?{low:mao-spreadW/2,high:mao+spreadW/2,width:spreadW}:null;
  const spreadPct=ppsfs.length>1?Math.max(...ppsfs)/Math.min(...ppsfs):1;
  const stage3=stage.num===3;
  const confidence=stage3?'low':!arv?'low':(top.length>=5&&stage.maxDist===0.5&&spreadPct<=1.2)?'high'
    :(top.length>=3&&spreadPct<=1.35)?'medium':'low';
  return {deterministicBeforeGemini:true,stage:stage.num,stageLabel:stage.label,manualReviewOnly:stage3,approvedEligible:!stage3,
    surviving:top.map(r=>({address:r.address,amount:Math.round(r.amount),date:r.date||null,
      beds:r.beds!=null?r.beds:null,baths:r.baths!=null?r.baths:null,sqft:r.sqft||null,
      yearBuilt:num(r.yearBuilt!=null?r.yearBuilt:r.year_built),distance:r.distance!=null?r.distance:null,
      pricePerSqft:r.sqft>0?Math.round(r.amount/r.sqft*100)/100:null,source:r.source||null})),
    rejected:rejected.map(r=>({address:r.address||null,amount:num(r.amount),
      reasons:r.rejectReasons||[]})),
    survivingCount:surviving.length,rejectedCount:rejected.length,dateCutCount:dateCut.length,
    medianPpsf:medPpsf?Math.round(medPpsf*100)/100:null,arv,mao,maoSpread,confidence,
    basis:(stage3?'LOW CONF — MANUAL REVIEW (365d fallback); ':'')+'deterministic pre-Gemini: sold only '+stage.label+', sqft±20 bed/bath±1 year±20, distress/outliers excluded, median PPSF top '+top.length};
}
module.exports={deterministicRefactor,median,tierFor};
