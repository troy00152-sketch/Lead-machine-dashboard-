// cc-frontier-lib.js — pure logic for the 4 frontier modules (Dec 9, 2026).
// No I/O, no invented data: unknown stays unknown, ceilings are hard.
'use strict';
const num=v=>{const n=Number(v);return Number.isFinite(n)?n:null;};
const zip5=v=>{const m=String(v||'').match(/\b(\d{5})\b/);return m?m[1]:null;};
const median=a=>{if(!a.length)return null;const s=[...a].sort((x,y)=>x-y),m=s.length>>1;return s.length%2?s[m]:(s[m-1]+s[m])/2;};
const round$=v=>v==null?null:Math.round(v);

// 1) Buyer liquidity: closed outcomes + bids + deed cash sales -> ZIP $/sqft calibration.
function liquidityIndex(records, zip){
  const z=zip5(zip); const rows=(records||[]).filter(r=>!z||zip5(r.zip)===z);
  const closed=rows.filter(r=>r.kind==='closed'&&num(r.price)>0&&num(r.sqft)>0);
  const bids=rows.filter(r=>r.kind==='bid'&&num(r.price)>0&&num(r.sqft)>0);
  const deeds=rows.filter(r=>r.kind==='deed'&&num(r.price)>0&&num(r.sqft)>0);
  const ppsf=r=>r.price/r.sqft;
  const closedPpsf=median(closed.map(ppsf)), bidPpsf=median(bids.map(ppsf)), deedPpsf=median(deeds.map(ppsf));
  // Closed outcomes weigh most; bids show appetite, deeds show market clearing.
  const parts=[[closedPpsf,0.5],[deedPpsf,0.3],[bidPpsf,0.2]].filter(p=>p[0]!=null);
  const wsum=parts.reduce((s,p)=>s+p[1],0);
  const calibrated=parts.length?parts.reduce((s,p)=>s+p[0]*p[1],0)/wsum:null;
  const n=closed.length+deeds.length+bids.length;
  return {zip:z,sampleSize:n,closed:closed.length,bids:bids.length,deeds:deeds.length,
    closedPpsf:closedPpsf&&+closedPpsf.toFixed(2),bidPpsf:bidPpsf&&+bidPpsf.toFixed(2),deedPpsf:deedPpsf&&+deedPpsf.toFixed(2),
    calibratedPpsf:calibrated&&+calibrated.toFixed(2),
    confidence:n>=10?'High':n>=4?'Medium':n>0?'Low':'None — no recorded outcomes/bids/deeds for this ZIP yet',
    note:calibrated?'Calibration input only — existing underwriting engine still governs MAO/LAO; exact bed/bath comps first.':'No calibration applied. Record closed outcomes, buyer bids, or deed sales to build this ZIP.'};
}
// Deed-watch: score a deed transfer as cash-buyer signal; blacklist daisy-chain pattern.
function deedWatchSignal(d, history){
  const buyer=String(d&&d.buyer||'').trim(); if(!buyer) return {ok:false,error:'buyer required'};
  const prior=(history||[]).filter(h=>String(h.buyer||'').toLowerCase()===buyer.toLowerCase());
  const flips=prior.filter(h=>h.resoldWithinDays!=null&&h.resoldWithinDays<=45).length;
  const llc=/\b(llc|inc|corp|properties|holdings|capital|investments?|group)\b/i.test(buyer);
  const cash=d.cash===true||/cash|no mortgage|warranty deed/i.test(String(d.deedType||''));
  const daisy=flips>=2||d.assignmentsMarketed>=3;
  return {buyer,llc,cash,priorDeeds:prior.length,quickResales:flips,
    classification:daisy?'BLACKLIST — daisy-chain pattern':(llc&&cash?'Likely cash end buyer — verify buy box + phone before any blast':llc?'Entity buyer — verify end-buyer status':'Individual — verify investor vs homeowner'),
    buyBox:{zips:[...new Set(prior.concat([d]).map(x=>zip5(x.zip)).filter(Boolean))],
      priceBand:prior.length||d.price?{min:Math.min(...prior.concat([d]).map(x=>num(x.price)).filter(Boolean)),max:Math.max(...prior.concat([d]).map(x=>num(x.price)).filter(Boolean))}:null},
    verified:false,note:'Discovery only. Verified end-buyer status requires phone + buy box from deal history; never blast unverified.'};
}
// 2) Sam concession ladder: hard ceiling, trade terms not price.
function samPlan(input){
  const arv=num(input.arv), mao=num(input.mao), lao=num(input.lao), repairs=num(input.repairs)??30000;
  if(!arv||!mao||!lao) return {ok:false,error:'Verified ARV + MAO + LAO required — Sam never invents numbers. Run comps first (exact bed/bath, widen if thin).'};
  if(lao>mao) return {ok:false,error:'LAO above MAO — numbers inconsistent, hold for Troy review.'};
  const opening=round$(lao), ceiling=round$(mao);
  return {ok:true,arv:round$(arv),repairs,opening,ceiling,hardCeiling:ceiling,
    ladder:[
      {step:1,offer:opening,trade:'Cash, as-is, we pay closing costs, close on seller timeline (on/before 30 days after Effective Date).'},
      {step:2,offer:round$(opening+(ceiling-opening)*0.5),trade:'Only if seller counters: faster close or flexible possession date — price moves halfway at most.'},
      {step:3,offer:ceiling,trade:'Safest max. Beyond this: trade timeline/closing-cost coverage only, never price. Walk politely.'}],
    rules:['Never exceed ceiling.','No exploding-offer deadline.','LOI via Amber SMS/email only when verified comps + listing check pass; otherwise draft for Troy review.','Outreach 11 AM–5 PM market-local Mon–Sat, no Sundays.'],
    prompt:'You are Sam. Opening $'+opening.toLocaleString()+', hard ceiling $'+ceiling.toLocaleString()+'. Never state or imply a number above ceiling. Concede timeline/possession/closing-cost coverage before price. If seller demands above ceiling, thank them, leave door open, end politely — do not chase.'};
}
function loiDraft(p){
  if(!p||!p.ok) return null;
  return 'Direct Property Buyers — Letter of Intent\nCash, as-is offer: $'+p.opening.toLocaleString()+'\nBuyer pays closing costs. 15-day due diligence. Closing on or before thirty (30) days after the Effective Date. Clear title required; possession at closing.\nSincerely, Direct Property Buyers\n[DRAFT — Troy review required unless verified-comps + listing-check auto-LOI rules are met]';
}
// 3) Title/municipal pre-clearance: flag known signals, unknown stays unknown.
function titlePreclear(s){
  s=s||{}; const flags=[]; const unknown=[];
  const check=(key,label,sev)=>{ if(s[key]===true)flags.push({issue:label,severity:sev}); else if(s[key]!==false)unknown.push(label); };
  check('codeViolations','Open code enforcement / violations','high');
  check('taxDelinquent','Delinquent property taxes','high');
  check('openPermits','Open / unpermitted work permits','medium');
  check('probate','Probate / heirship — signer authority must be proven','high');
  check('municipalLiens','Municipal liens or fines','high');
  check('redTag','Red-tag / condemnation (hard-lock exclusion)','blocker');
  check('floodZone','FEMA flood zone (hard-lock exclusion)','blocker');
  const blocker=flags.some(f=>f.severity==='blocker');
  return {flags,unknown,clearance:blocker?'WALK — hard-lock exclusion present':flags.length?'PRICE CURATIVE / ATTORNEY REVIEW before LOI':'No known flags — NOT a title clearance; title company search still required',
    unknownNote:unknown.length?('Unknown (not checked / no source): '+unknown.join('; ')+'. Never treat unknown as clear.'):'All tracked signals checked.',
    next:blocker?'Do not offer.':flags.length?'Route to closing attorney/title for curative scope + cost; deduct from offer or walk.':'Proceed to LOI only with legal description rendered + signer proof.'};
}
// 4) Tenant layer: validation + isolation/roles/plans. No provisioning, no billing.
const PLANS={starter:{price:297,seats:3,markets:2},pro:{price:397,seats:10,markets:6},os:{price:497,seats:25,markets:99}};
const ROLES={owner:['*'],admin:['leads','comps','contracts','buyers','settings'],agent:['leads','comps','contracts'],caller:['dialer','leads:read'],viewer:['leads:read','comps:read']};
function tenantPlan(t){
  t=t||{}; const errors=[];
  const slug=String(t.slug||'').toLowerCase();
  if(!/^[a-z0-9][a-z0-9-]{1,30}$/.test(slug))errors.push('slug must be lowercase letters/numbers/hyphens');
  if(slug==='direct-property-buyers'||slug==='leadmachine')errors.push('reserved internal tenant slug');
  const plan=PLANS[t.plan]||null; if(!plan)errors.push('plan must be starter ($297), pro ($397), or os ($497)');
  if(!t.telnyxByo)errors.push('BYO Telnyx sub-account required (tenant brings own numbers/A2P)');
  if(!t.dataKeysByo)errors.push('BYO flat-rate data API keys required (env-var names only, never raw keys)');
  return {ok:!errors.length,errors,slug,plan:t.plan||null,price:plan&&plan.price,
    isolation:{dataStore:'cc-frontier tenant key prefix tenant:'+slug+': (internal tenant data never shared)',secrets:'Netlify env vars referenced by NAME only',telnyx:'BYO sub-account + own A2P campaign',roles:ROLES},
    status:'Architecture/validation only — no tenant provisioned, no billing charged, internal pipeline untouched.'};
}
module.exports={liquidityIndex,deedWatchSignal,samPlan,loiDraft,titlePreclear,tenantPlan,PLANS,ROLES,zip5};
