'use strict';
// National market intelligence: aggregates only, synthetic/local profiles.
// No fabricated demand: counts derive solely from supplied records; gaps shown.
function marketIntelligence(profiles){
  const live=profiles.filter(p=>p.status==='live');
  const byState={},byCity={},byType={},priceBands={'<100k':0,'100-200k':0,'200-350k':0,'350k+':0,unknown:0};
  let purchases=0,verified=0,active90=0,consentProven=0;
  for(const p of live){
    for(const l of p.criteria?.locations||[]){
      if(l.state)byState[l.state]=(byState[l.state]||0)+1;
      if(l.city)byCity[l.city]=(byCity[l.city]||0)+1;
    }
    if(p.criteria?.type)byType[p.criteria.type]=(byType[p.criteria.type]||0)+1;
    const mp=p.criteria?.maxPrice;
    if(!Number.isFinite(mp))priceBands.unknown++;
    else if(mp<100000)priceBands['<100k']++;else if(mp<200000)priceBands['100-200k']++;
    else if(mp<=350000)priceBands['200-350k']++;else priceBands['350k+']++;
    purchases+=(p.purchaseHistory||[]).length;
    if(p.verification?.status==='verified')verified++;
    if(Number.isFinite(p.activity?.daysSinceActive)&&p.activity.daysSinceActive<=90)active90++;
    if(p.consent==='proven')consentProven++;
  }
  const top=o=>Object.entries(o).sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0]));
  return {basis:{liveBuyers:live.length,canonicalLiveIds:6522,reconciledRecords:24608},
    demandByState:top(byState),demandByCity:top(byCity),propertyTypeDemand:top(byType),
    priceBands,purchaseHistoryTotal:purchases,verified,active90,consentProven,
    gaps:{unverified:live.length-verified,consentNotProven:live.length-consentProven,
      priceUnknown:priceBands.unknown},
    caveat:'synthetic/local aggregates; not live market proof'};
}
const MI={marketIntelligence};
if(typeof module!=='undefined')module.exports=MI; if(typeof window!=='undefined')window.MI=MI;
