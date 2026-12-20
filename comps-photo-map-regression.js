#!/usr/bin/env node
/* Premium comps photo map regression — Dec 19, 2026 (Troy: actual houses
   on the map, not green price bubbles; clustering; detail card; selection
   panel; existing ARV engine; no generic photos; no paid source). */
const fs=require('fs'),path=require('path');
require('./cc-imagery.js');
let pass=0,fail=0;const check=(n,c,x)=>{c?pass++:(fail++,console.log('FAIL',n,x||''))};
const html=fs.readFileSync(path.join(__dirname,'index.html'),'utf8');
const scripts=[...html.matchAll(/<script(?![^>]*src=)[^>]*>([\s\S]*?)<\/script>/g)].map(m=>m[1]).join('\n');
function extractFn(name){const i=scripts.indexOf('function '+name+'(');if(i<0)return null;let d=0,j=scripts.indexOf('{',i);const st=j;do{if(scripts[j]==='{')d++;else if(scripts[j]==='}')d--;j++}while(d>0&&j<scripts.length);return scripts.slice(i,j)}
// stubs + state
global.window={};global.document={getElementById:()=>null};
global.L={divIcon:o=>o};
let compRows=[],compPicks=[],compExcludedRows=[],compLoadedAddr='1 Subject St',compSubjectLat=39.82,compSubjectLng=-86.12;
let compDetailData=null,compConfidence='HIGH',compSubjectBeds=4,compSubjectBaths=1,compSubjectSqft=1272;
const esc=s=>String(s==null?'':s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/"/g,'&quot;');
const fmtDate=d=>String(d).slice(0,10);
const compPassStatus=()=>false, compCanonicalArvValue=()=>138187, compTier=a=>a<120000?.70:a<220000?.80:.815;
const compRepairsValue=()=>30000;
const compPickedRows=()=>compRows.filter(r=>compPicks.includes(r.address));
const compPickAvg=()=>{const p=compPickedRows();return p.length?Math.round(p.reduce((s,r)=>s+r.amount,0)/p.length):0};
const aerialLinkHtml=()=>'<a>aerial</a>',earthLinkHtml=()=>'',lidarLinkHtml=()=>'',truliaLinkHtml=()=>'',countyGisLinkHtml=()=>'';
let compMapPanelSig='';let toggled=null;const toggleCompPick=i=>{toggled=i};
for(const n of ['geoHasCoords','geoIsUSCoords','countyAerialUrl','esriSnapshotUrl','compPhotoList','compPhotoRegister','compPhotoPopupHtml','compMapThumbUrl','compMapSubjectPhoto','compMapPhotoFor','compPhotoMarkerIcon','compMapTogglePick','compMapDetailHtml','renderCompMapPanel'])
  eval(extractFn(n));
// photo-to-property matching: provider first, own coords aerial, no generic
const r1={address:'10 A St, Indianapolis, IN 46218',amount:120000,date:'2026-10-01',beds:4,baths:1,sqft:1200,distance:.4,latitude:39.823,longitude:-86.124,photoUrl:'https://cdn.example/10a.jpg',ppsf:100};
const r2={address:'20 B St, Indianapolis, IN 46218',amount:130000,date:'2026-11-01',beds:4,baths:1,sqft:1300,distance:.6,latitude:39.825,longitude:-86.126};
const r3={address:'30 C St',amount:90000,latitude:null,longitude:null};
compRows=[r1,r2];compPicks=[r1.address];
check('provider photo wins for its house',compMapPhotoFor(r1.latitude,r1.longitude,r1.photoUrl,r1.address).src===r1.photoUrl);
const aerial=compMapPhotoFor(r2.latitude,r2.longitude,null,r2.address);
check('no provider -> own-coords aerial, labeled',!!aerial&&/aerial|ortho/i.test(aerial.label)&&aerial.src.includes('gis.indy.gov'));
check('no coords -> no photo (placeholder, never generic)',compMapPhotoFor(null,null,null,r3.address)===null);
check('thumb shrinks aerial export',compMapThumbUrl(aerial).includes('size=240,160'));
check('provider thumb untouched',compMapThumbUrl({src:r1.photoUrl})===r1.photoUrl);
// marker icon
const icon=compPhotoMarkerIcon({picked:true,address:r1.address,photo:compMapPhotoFor(r1.latitude,r1.longitude,r1.photoUrl,r1.address),label:'⭐ $120k'});
check('marker shows actual img + price + picked outline',icon.html.includes('<img')&&icon.html.includes(r1.photoUrl)&&icon.html.includes('$120k')&&icon.html.includes('picked'));
check('marker lazy-loads',icon.html.includes('loading="lazy"'));
const none=compPhotoMarkerIcon({address:r3.address,photo:null,label:'$90k'});
check('placeholder labeled unavailable, no img',none.html.includes('Photo unavailable')&&!none.html.includes('<img'));
const subj=compPhotoMarkerIcon({subject:true,address:'S',photo:{src:'x.jpg',label:'Property photo'},label:'SUBJECT $138k'});
check('subject marker distinct',subj.html.includes('subject')&&subj.html.includes('SUBJECT'));
// detail card
const detail=compMapDetailHtml(r1,true,null);
for(const f of ['Sold price','Sold date','Sqft','Beds / Baths','Year built','Lot size','$/sqft','Distance','Status','Selection','Source:','Exclude comp','Full property details'])
  check('detail has '+f,detail.includes(f));
check('detail missing year/lot honest dash',detail.includes('—'));
const excl=compMapDetailHtml({address:'99 X St',amount:50000,latitude:39.83,longitude:-86.13},false,'distressed non-arm’s-length');
check('excluded detail shows why, no select button',excl.includes('Why excluded')&&!excl.includes('Select comp'));
// toggle routes to existing engine
compMapTogglePick(r2.address);check('panel/popup toggle -> toggleCompPick index',toggled===1);
toggled=null;compMapTogglePick('99 X St');check('excluded-feed row not pickable',toggled===null);
// panel: subject, ARV existing math, rows, reasons
let panel={innerHTML:''};global.document={getElementById:id=>id==='compMapPanel'?panel:(id==='compARV'?{value:'138187'}:null)};
compExcludedRows=[{address:'99 X St',amount:50000,reason:'distressed sale',latitude:39.83,longitude:-86.13}];
renderCompMapPanel([r1,r2,compExcludedRows[0]],false);
check('panel subject + comps count',panel.innerHTML.includes('Subject property')&&panel.innerHTML.includes('Comparable sales available'));
check('panel canonical ARV + MAO tier math',panel.innerHTML.includes('$138,187')&&panel.innerHTML.includes('$'+Math.round((138187-30000)*.80).toLocaleString()));
check('panel selected row photo+checkbox',panel.innerHTML.includes(r1.photoUrl)&&panel.innerHTML.includes('⭐ Selected')&&panel.innerHTML.includes('type="checkbox"'));
check('panel excluded reason shown',panel.innerHTML.includes('Why: distressed sale'));
check('panel confidence shown',panel.innerHTML.includes('HIGH'));
// wiring in source
check('clustering enabled >12, street-level reveal',html.includes('useCluster = pinned.length > 12')&&html.includes('disableClusteringAtZoom:15'));
const compMapSrc=html.slice(html.indexOf('function renderCompMap(opts)'),html.indexOf('function toggleCompPick'));check('no green bubble pin renderer for comps',!compMapSrc.includes('priceTagIcon(')&&compMapSrc.includes('compPhotoMarkerIcon({ subject: !!r.subjectSeed'));
check('subject->selected connector',html.includes("dashArray:'6 6'"));
check('panel + layout + mobile stack',html.includes('id="compMapPanel"')&&html.includes('@media(max-width:900px){#compMapLayout{grid-template-columns:1fr}'));
check('zoomend re-spread preserveView',html.includes("compMap.on('zoomend'"));
check('basemap layer switcher kept',html.includes('addBasemapSwitcher(compMap'));
check('no new paid photo API',!/photo.*api.*key|unsplash|pexels|shutterstock/i.test(html.slice(html.indexOf('Premium comps photo map'),html.indexOf('Premium comps photo map')+4000)));
// subject overlap + comp tap detail switch (Dec 19 fix)
check('subject footprint reserved wider/taller than comp',html.includes('const w = subject ? 114 : 92, h = subject ? 104 : 94'));
check('subject rect placed with subject footprint (live + seed)',(html.match(/, 0, 0, true\)\)/g)||[]).length>=2);
check('overlap penalty dominates distance',html.includes('ov * 500'));
check('subject marker always on top',html.includes('zIndexOffset:10000')&&html.includes('r.subjectSeed ? 10000'));
check('focus remembers desired detail + closes current card',html.includes('window._compMapDesiredPopupAddr = address')&&html.includes('compMap.closePopup()'));
check('desired tap intent wins over still-open older card',html.includes('if(!reopenPopupAddr) compMapMarkers.forEach'));
check('rebuilt marker reopens via verified exact-house path, not bare openPopup',html.includes('compMapOpenDetailByAddr(reopenPopupAddr)')&&!html.includes('rm.openPopup()'));
check('zoom re-spread guarded while detail open/desired',html.includes('if(compMapShouldRespread()) renderCompMap({preserveView:true})'));
// ---- BEHAVIORAL: exact comp tap (Dec 19 live fail: wrong comp / no detail).
// Faithful Leaflet semantics: bare openPopup() on a clustered-away marker
// (not on the map) is a NO-OP; zoomToShowLayer makes it visible, then cb.
let compMap=null,compMapCluster=null,compMapMarkers=[];
let timers=[];const flushTimers=()=>{const t=timers;timers=[];t.forEach(f=>f())};
const realSetTimeout=setTimeout;global.setTimeout=(fn)=>{timers.push(fn);return timers.length};
for(const n of ['compMapDetailOpenAddr','compMapShouldRespread','compMapOpenDetailByAddr','compMapFocus','compMapBindDetailTracking'])
  eval(extractFn(n));
function fakeMarker(addr,onMap,visible){
  const m={_compAddr:addr,_onMap:!!onMap,_visible:!!visible,_open:false,_handlers:{},
    on(ev,fn){(m._handlers[ev]=m._handlers[ev]||[]).push(fn);return m},
    fire(ev){(m._handlers[ev]||[]).forEach(f=>f())},
    isPopupOpen(){return m._open},
    getLatLng(){return[39.82,-86.12]},
    openPopup(){ if(!m._onMap) return m; /* Leaflet no-op off-map */
      compMapMarkers.forEach(x=>{if(x!==m&&x._open){x._open=false;x.fire('popupclose')}});
      m._open=true;m.fire('popupopen');return m }};
  return compMapBindDetailTracking(m);
}
compMap={closePopup(){compMapMarkers.forEach(x=>{if(x._open){x._open=false;x.fire('popupclose')}})},panTo(){}};
let zoomCalls=[];
compMapCluster={hasLayer:m=>compMapMarkers.includes(m),
  getVisibleParent:m=>m._visible?m:{cluster:true},
  zoomToShowLayer(m,cb){zoomCalls.push(m._compAddr);m._visible=true;m._onMap=true;cb()}};
const A=fakeMarker('10 A St',true,true),B=fakeMarker('20 B St',false,false),C=fakeMarker('30 C St',false,false);
compMapMarkers=[A,B,C];window._compMapMarkerByAddr={'10 A St':A,'20 B St':B,'30 C St':C};
A.openPopup();
check('behavioral: A detail open exact',A.isPopupOpen()&&window._compMapOpenDetailAddr==='10 A St');
check('behavioral: zoom re-spread blocked while detail open',compMapShouldRespread()===false);
compMapFocus('20 B St'); /* panel tap clustered B while A open */
check('behavioral: clustered B opened via zoomToShowLayer exact house',zoomCalls.join()=== '20 B St'&&B.isPopupOpen()&&!A.isPopupOpen());
check('behavioral: desired cleared only after verified B open',window._compMapDesiredPopupAddr===null&&window._compMapOpenDetailAddr==='20 B St');
// re-render rebuilds markers: new clustered B2 replaces B, reopen must hit B2
const B2=fakeMarker('20 B St',false,false);
compMapMarkers=[A,B2,C];window._compMapMarkerByAddr={'10 A St':A,'20 B St':B2,'30 C St':C};
window._compMapDesiredPopupAddr='20 B St';zoomCalls=[];
compMapOpenDetailByAddr('20 B St');
check('behavioral: rebuilt clustered marker reopened exact, not stale/wrong',B2.isPopupOpen()&&!A.isPopupOpen()&&zoomCalls.join()==='20 B St');
// bare-open no-op (off-map, unclustered): desired kept, retry opens exact C
compMapCluster=null;window._compMapMarkerByAddr['30 C St']=C;C._onMap=false;
compMapFocus('30 C St');
check('behavioral: unverified open keeps desired (no silent no-detail)',!C.isPopupOpen()&&window._compMapDesiredPopupAddr==='30 C St');
C._onMap=true;flushTimers();
check('behavioral: retry opens exact C and clears desired',C.isPopupOpen()&&window._compMapDesiredPopupAddr===null&&window._compMapOpenDetailAddr==='30 C St');
compMap.closePopup();
check('behavioral: close clears tracking, zoom re-spread allowed again',window._compMapOpenDetailAddr===null&&compMapShouldRespread()===true);
global.setTimeout=realSetTimeout;
console.log(`comps-photo-map: ${pass}/${pass+fail} passed`);
process.exit(fail?1:0);
