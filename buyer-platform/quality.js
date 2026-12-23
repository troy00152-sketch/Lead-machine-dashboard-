'use strict';
// Quality/competitive review: measurable local metrics only. No fabricated data.
(function(){
const STATES=['AL','AK','AZ','AR','CA','CO','CT','DE','FL','GA','HI','ID','IL','IN','IA','KS','KY','LA','ME','MD','MA','MI','MN','MS','MO','MT','NE','NV','NH','NJ','NM','NY','NC','ND','OH','OK','OR','PA','RI','SC','SD','TN','TX','UT','VT','VA','WA','WV','WI','WY','DC'];
function qualityAudit(profiles,nowDays){
 const live=profiles.filter(p=>p.status==='live');
 const has=(p,f)=>f(p)!==undefined&&f(p)!==null&&!(Array.isArray(f(p))&&!f(p).length);
 const fields={purchaseHistory:p=>p.purchaseHistory,criteria:p=>p.criteria,locations:p=>p.criteria?.locations,verification:p=>p.verification,activity:p=>p.activity,provenance:p=>p.provenance,freshness:p=>p.freshness};
 const completeness={};for(const[k,f]of Object.entries(fields))completeness[k]=live.length?Math.round(1000*live.filter(p=>has(p,f)).length/live.length)/10:0;
 const covered=new Set();for(const p of live)for(const l of p.criteria?.locations||[])if(l.state)covered.add(l.state);
 const stale=live.filter(p=>Number.isFinite(p.activity?.daysSinceActive)&&p.activity.daysSinceActive>365).length;
 const verified=live.filter(p=>p.verification?.status==='verified').length;
 const consentProven=live.filter(p=>p.consent==='proven').length;
 // duplicate signals: flag only, never merge
 const byKey={};for(const p of live){for(const v of[...(p.phones||[]),...(p.emails||[])]){(byKey[v]=byKey[v]||[]).push(p.canonicalId);}}
 const sharedSignals=Object.values(byKey).filter(a=>new Set(a).size>1).length;
 return {live:live.length,completeness,coverage:{statesCovered:covered.size,statesTotal:STATES.length,missingStates:STATES.filter(s=>!covered.has(s))},
  staleOver365:stale,verified,consentProven,sharedContactSignals:sharedSignals,autoMerge:false,
  caveat:'synthetic/local profiles; live quality unproven until canonical import'};
}
function buildIndex(profiles){const idx={zip:{},city:{},county:{},state:{}};
 for(const p of profiles.filter(x=>x.status==='live'))for(const l of p.criteria?.locations||[])
  for(const k of Object.keys(idx))if(l[k]){(idx[k][l[k]]=idx[k][l[k]]||[]).push(p);}
 return idx;}
function indexedSearch(idx,q){for(const k of['zip','city','county','state'])if(q[k])return (idx[k][q[k]]||[]).slice();return null;}
const Q={qualityAudit,buildIndex,indexedSearch,STATES};
if(typeof module!=='undefined')module.exports=Q;if(typeof window!=='undefined')window.Q=Q;
})();
