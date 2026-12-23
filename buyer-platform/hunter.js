'use strict';
/* NATIONAL BUYER HUNTER (local only, NOT deployed, NOT scheduled).
   Free county/GIS cash-sale hunting -> auto-stack into staging vault.
   Honesty rules:
   - A GIS sale record is NOT proof of cash. cashSignal is 'confirmed' only
     when the source row itself says no-mortgage/cash; otherwise 'probable'
     (entity buyer, arm's-length price) or 'unknown'. Never upgraded.
   - Candidates land unscored, no-contact, ineligible, send=false.
   - Dedupe flags only, never auto-merge. Trace-later needs confirmed
     purchase evidence (address+date+price+source) and Troy-approved
     PropertyReach Core 60K later; hunter never traces/contacts/spends.
   - Live fetching is OFF by default (enabled:false). Adapters describe the
     verified-free endpoints from gis-deal-source/registry.json (Dec 10);
     a run needs Troy's go + a source fetch outside this module. */
(function(){
const SV=(typeof module!=='undefined')?require('./staging-vault.js')
 :(typeof window!=='undefined'?window.SV:null);
// Verified-free sources (registry.json Dec 10, 2026). Blocked = never hunt.
const SOURCES=[
 {id:'marion-in-sdf',state:'IN',county:'Marion',city:'Indianapolis',kind:'sales-disclosure',
  status:'verified-free',saleFields:true,cashField:false,
  endpoint:'STATS Indiana SDF bulk ZIPs (DLGF, no login)',
  note:'Actual recorded sales: buyer, date, price, ZIP. Cash not stated -> probable at best.'},
 {id:'cuyahoga-oh-parcels',state:'OH',county:'Cuyahoga',city:'Cleveland',kind:'arcgis-parcels',
  status:'verified-free',saleFields:true,cashField:false,
  endpoint:'https://gis.cuyahogacounty.gov/server/rest/services/CCFO/Parcel_Fabric_Taxparcels/FeatureServer/0',
  fields:{name:'parcel_owner',address:'par_addr_all',city:'parcel_city',zip:'parcel_zip',date:'last_transfer_date',price:'last_sales_amount'},
  note:'Last transfer date + amount on parcel layer.'},
 {id:'duval-fl-fdor',state:'FL',county:'Duval',city:'Jacksonville',kind:'arcgis-parcels',
  status:'verified-free',saleFields:true,cashField:false,
  endpoint:'https://services9.arcgis.com/Gh9awoU677aKree0/arcgis/rest/services/Florida_Statewide_Cadastral/FeatureServer/0',
  where:'CO_NO=26',
  fields:{name:'OWN_NAME',address:'PHY_ADDR1',city:'PHY_CITY',zip:'PHY_ZIPCD',price:'SALE_PRC1',saleYear:'SALE_YR1',saleMonth:'SALE_MO1'},
  note:'FDOR annual cadence = stalest; sale year/month only.'},
 {id:'pitt-nc-onemap',state:'NC',county:'Pitt',city:'Greenville',kind:'arcgis-parcels',
  status:'verified-free',saleFields:true,cashField:false,
  endpoint:'https://services.nconemap.gov/secure/rest/services/NC1Map_Parcels/MapServer/1',
  where:"cntyname='Pitt'",
  fields:{name:'ownname',address:'siteadd',city:'scity',zip:'szip',date:'saledate'},
  note:'saledate present but no price on layer -> evidence incomplete, stays intake/verify, never trace-later.'},
 {id:'jefferson-al-parcels',state:'AL',county:'Jefferson',city:'Birmingham',kind:'arcgis-parcels',
  status:'verified-free-no-sale-layer',saleFields:false,cashField:false,
  endpoint:'https://jccgis.jccal.org/server/rest/services/Basemap/Parcels/MapServer/0',
  fields:{name:'OWNERNAME',address:'ADDR_APR',city:'Property_City',zip:'ZIP'},
  note:'No sale date/price fields: holdings proxy only, flagged, never called a purchase.'},
 {id:'jackson-mo-parcels',state:'MO',county:'Jackson',city:'Kansas City',kind:'arcgis-parcels',
  status:'blocked-owner-data',saleFields:false,cashField:false,
  endpoint:'https://jcgis.jacksongov.org/arcgis/rest/services/ParcelViewer/ParcelsAscendRelate/MapServer/1',
  note:'Owner data blocked free (county sells it). Hunter must NOT use unlisted owner layer.'}];
const ENTITY=/\b(LLC|L\.L\.C|INC|CORP|COMPANY|LP|LLP|PLLC|PARTNERSHIP|HOLDINGS|PROPERTIES|INVESTMENTS?|CAPITAL|REALTY|HOMES|GROUP|ENTERPRISES|MANAGEMENT|DEVELOPMENT|RENTALS?|VENTURES|ACQUISITIONS|CONSTRUCTION|BUILDERS?|ESTATES|FUND|REIT|PROPERTY|ASSETS|EQUITY|SOLUTIONS|TRUST)\b/i;
const EXCLUDE=[
 ['gov',/\b(CITY OF|STATE OF|COUNTY OF|UNITED STATES|DEPARTMENT OF|HOUSING AUTHORITY|LAND BANK|FANNIE MAE|FREDDIE MAC)\b/i],
 ['church',/\b(CHURCH|MINISTRIES|TEMPLE|MOSQUE|SYNAGOGUE|DIOCESE|BAPTIST|METHODIST)\b/i],
 ['bank',/\b(BANK|MORTGAGE|CREDIT UNION|TRUST COMPANY)\b/i],
 ['hoa',/\b(HOMEOWNERS|OWNERS ASSOCIATION|HOA|CONDOMINIUM ASSOCIATION)\b/i],
 ['institutional',/\b(PROGRESS RESIDENTIAL|INVITATION HOMES|AMHERST|FIRSTKEY|TRICON|PRETIUM|BLACKSTONE|OPENDOOR|OFFERPAD|ZILLOW|REDFIN)\b/i],
 ['wholesaler',/\b(WHOLESAL\w*|WE BUY|CASH BUYERS)\b/i],
 ['placeholder',/^(OCCUPANT|UNKNOWN|CURRENT OWNER|OWNER|RESIDENT|NONE)$/i]];
const exclusionOf=n=>{for(const[l,rx]of EXCLUDE)if(rx.test(n||''))return l;return null;};
function cashSignal(row){
 if(row&&(row.cash===true||row.noMortgage===true||/cash|no mortgage/i.test(String(row.financing||''))))return'confirmed';
 if(row&&ENTITY.test(row.name||'')&&Number.isFinite(row.purchase&&row.purchase.price)&&row.purchase.price>0)return'probable';
 return'unknown';}
// Normalize one raw source row (already fetched) into a vault candidate.
function normalize(sourceId,attrs){
 const src=SOURCES.find(s=>s.id===sourceId);
 if(!src)return{ok:false,reason:'unknown_source'};
 if(src.status.startsWith('blocked'))return{ok:false,reason:'source_blocked',source:sourceId};
 const a=attrs||{},f=src.fields||{};
 const get=k=>f[k]?a[f[k]]:a[k];
 const name=String(get('name')||a.name||'').trim();
 if(!name)return{ok:false,reason:'no_buyer_name'};
 const ex=exclusionOf(name);if(ex)return{ok:false,reason:'excluded_'+ex,name};
 let date=get('date')||a.date||null;
 if(!date&&get('saleYear'))date=String(get('saleYear'))+'-'+String(get('saleMonth')||1).padStart(2,'0')+'-01';
 if(typeof date==='number')date=new Date(date).toISOString().slice(0,10);
 const price=Number(get('price')!=null?get('price'):a.price);
 const purchase={address:String(get('address')||a.address||'').trim()||null,
  date:date||null,price:Number.isFinite(price)&&price>0?price:null,
  source:src.id+' (free county/GIS)'};
 const rec={name,state:src.state,county:src.county,
  city:String(get('city')||a.city||src.city||''),zip:String(get('zip')||a.zip||''),
  source:'hunter:'+src.id,purchase,
  // contact channels deliberately never carried
  phone:undefined,email:undefined};
 rec.cashSignal=cashSignal({...rec,cash:a.cash,noMortgage:a.noMortgage,financing:a.financing});
 rec.evidenceConfirmed=SV?SV.confirmedEvidence(purchase):false;
 rec.holdingsProxy=!src.saleFields;
 return{ok:true,record:rec};}
/* Auto-stack a hunted batch into a vault. Idempotent: rerunning the same
   batch flags duplicates instead of double-stacking. Confirmed-evidence,
   non-duplicate candidates auto-advance intake->dedupe-review->verify-queue
   (trace-later still manual/Troy-gated). Caps prevent runaway stacking. */
function stack(vault,batch,opts){
 const cap=(opts&&opts.cap)||500;
 const rows=(batch||[]).slice(0,cap);
 const skipped={};const candidates=[];
 rows.forEach(r=>{
  if(!r||r.ok===false){const k=(r&&r.reason)||'invalid';skipped[k]=(skipped[k]||0)+1;return;}
  candidates.push(r.record||r);});
 const before=vault.records().length;
 const res=vault.intake(candidates);
 let advanced=0;
 vault.records().slice(before).forEach(r=>{
  if(r.duplicateOf)return;
  if(SV&&SV.confirmedEvidence(r.purchase)){
   if(vault.advance(r.vaultId,'dedupe-review').ok&&
      vault.advance(r.vaultId,'verify-queue').ok)advanced++;}});
 return{seen:rows.length,stacked:candidates.length,accepted:res.accepted,
  duplicates:res.duplicates,advancedToVerify:advanced,skipped,
  capped:(batch||[]).length>cap,total:vault.summary().total,
  eligible:0,send:false,traced:0,contacted:0};}
function huntPlan(){
 return{enabled:false,mode:'local-dry-run-only',
  schedule:'daily (proposed, not scheduled — needs Troy go)',
  flow:'free county/GIS sale rows -> normalize -> exclude gov/church/bank/HOA/institutional/wholesaler -> dedupe flag -> vault intake -> verify queue -> trace-later (Troy-approved 60K)',
  sources:SOURCES.map(s=>({id:s.id,state:s.state,county:s.county,status:s.status,
   saleFields:s.saleFields,note:s.note})),
  caps:{perRun:500,perCounty:200},spend:0,send:false,
  caveat:'No live fetch, import, trace, contact or deploy has run. Cash is probable/unknown unless source states it.'};}
// Synthetic dry-run fixtures (labeled; proves stacking without live data).
const dryRunRaw=[
 {src:'marion-in-sdf',attrs:{name:'Synthetic Hunter LLC',address:'700 Hunt Sample St',city:'Indianapolis',zip:'46218',date:'2026-11-20',price:46000}},
 {src:'marion-in-sdf',attrs:{name:'Synthetic Hunter',address:'700 Hunt Sample Street',city:'Indianapolis',zip:'46218',date:'2026-11-20',price:46000}},
 {src:'cuyahoga-oh-parcels',attrs:{parcel_owner:'Example Hunter Properties LLC',par_addr_all:'800 Demo Hunt Ave',parcel_city:'Cleveland',parcel_zip:'44105',last_transfer_date:'2026-10-05',last_sales_amount:39000}},
 {src:'duval-fl-fdor',attrs:{OWN_NAME:'Fixture Hunter LLC',PHY_ADDR1:'900 Mock Hunt Rd',PHY_CITY:'Jacksonville',PHY_ZIPCD:'32209',SALE_PRC1:52000,SALE_YR1:2026,SALE_MO1:9}},
 {src:'pitt-nc-onemap',attrs:{ownname:'Placeholder Hunter LLC',siteadd:'1100 Test Hunt Dr',scity:'Greenville',szip:'27834',saledate:'2026-08-15'}},
 {src:'jefferson-al-parcels',attrs:{OWNERNAME:'Sample Hunter Holdings LLC',ADDR_APR:'1200 Proxy Hunt Ln',Property_City:'Birmingham',ZIP:'35206'}},
 {src:'jackson-mo-parcels',attrs:{name:'Blocked Hunter LLC',address:'1 Blocked St'}},
 {src:'marion-in-sdf',attrs:{name:'City of Indianapolis',address:'2 Gov St',date:'2026-11-01',price:1000}}];
function dryRun(vault){
 const v=vault||(SV?SV.createVault([]):null);
 const batch=dryRunRaw.map(r=>normalize(r.src,r.attrs));
 const result=stack(v,batch,{cap:500});
 return{synthetic:true,vault:v,result,summary:v.summary(),plan:huntPlan()};}
/* County/source coverage: honest map data. Only listed counties have a
   source; every other state is 'no-source-yet', never implied covered. */
function coverageMap(){
 const byState={};
 SOURCES.forEach(s=>{(byState[s.state]=byState[s.state]||[]).push(
  {county:s.county,city:s.city,source:s.id,status:s.status,saleFields:s.saleFields,
   kind:s.status.startsWith('blocked')?'blocked':s.saleFields?'verified-free-sale':'proxy-only'});});
 const states=(SV?SV.STATES:[]).map(st=>({state:st,
  kind:byState[st]?(byState[st].some(c=>c.kind==='verified-free-sale')?'verified-free-sale'
    :byState[st].some(c=>c.kind==='proxy-only')?'proxy-only':'blocked'):'no-source-yet',
  counties:byState[st]||[]}));
 return{states,
  summary:{statesWithSaleSource:states.filter(s=>s.kind==='verified-free-sale').length,
   proxyOnly:states.filter(s=>s.kind==='proxy-only').length,
   blocked:states.filter(s=>s.kind==='blocked').length,
   noSourceYet:states.filter(s=>s.kind==='no-source-yet').length,
   counties:SOURCES.length,statesTotal:states.length},
  caveat:'Coverage map shows verified-free source counties only; unlisted states/counties are not covered. GIS sale != proven cash.'};}
/* Discovery history: synthetic dry-runs only. No live run has occurred. */
function runHistory(){
 const d=dryRun();
 return{liveRuns:0,scheduled:false,enabled:false,
  runs:[{id:'dry-run-synthetic-001',mode:'synthetic-dry-run',live:false,
   seen:d.result.seen,stacked:d.result.stacked,accepted:d.result.accepted,
   duplicates:d.result.duplicates,advancedToVerify:d.result.advancedToVerify,
   skipped:d.result.skipped,traced:0,contacted:0,spend:0,send:false}],
  caveat:'History contains labeled synthetic dry-runs only; live fetch/schedule disabled until Troy authorizes.'};}
function discoveryAnalytics(vault){
 const v=vault||(SV?SV.seed:null);const cov=coverageMap();const hist=runHistory();
 const sum=v?v.summary():null;
 const cls=v&&v.classificationCounts?v.classificationCounts():{};
 const ev=v&&v.evidenceQueue?v.evidenceQueue():[];
 return{coverage:cov.summary,
  discovery:{liveRuns:0,dryRuns:hist.runs.length,
   seen:hist.runs[0].seen,stacked:hist.runs[0].stacked,
   duplicatesFlagged:hist.runs[0].duplicates,
   advancedToVerify:hist.runs[0].advancedToVerify,traced:0,contacted:0},
  verification:{vaultTotal:sum?sum.total:0,byStage:sum?sum.byStage:{},
   classifications:cls,evidenceQueue:ev.length,
   evidenceComplete:ev.filter(r=>r.evidenceConfirmed).length,
   evidenceIncomplete:ev.filter(r=>!r.evidenceConfirmed).length,
   duplicatesUnresolved:v?v.duplicateReview().filter(d=>d.resolution==='unresolved').length:0,
   traceLater:sum?sum.byStage['trace-later']:0,traceAuthorized:0},
  gates:{liveFetch:false,scheduled:false,productionImport:false,
   tracing:false,messaging:false,deployment:false,send:false},
  synthetic:true,
  caveat:'Synthetic seed + dry-run only. Candidates are not verified buyers; GIS sales are not proven cash.'};}
const HUNTER={SOURCES,normalize,stack,huntPlan,dryRun,cashSignal,exclusionOf,
 coverageMap,runHistory,discoveryAnalytics,
 enabled:false,send:false,synthetic:true};
if(typeof module!=='undefined')module.exports=HUNTER;
if(typeof window!=='undefined')window.HUNTER=HUNTER;
})();
