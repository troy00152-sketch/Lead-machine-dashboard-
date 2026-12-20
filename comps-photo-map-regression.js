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
for(const n of ['geoHasCoords','geoIsUSCoords','countyAerialUrl','esriSnapshotUrl','compPhotoList','compPhotoRegister','compPhotoPopupHtml','compMapThumbUrl','compMapSvDistanceM','compMapSvHeading','compMapSvPhotoFromMetadata','compMapSvKey','compMapSvRerenderSoon','compMapSvResolve','compMapSvPump','compMapSubjectPhoto','compPhotoNormAddress','compPhotoIntel','compPhotoIntelHtml','compMapStreetFallback','compMapPhotoFor','compHousePhotoList','compMapSvImgFallback','compPhotoCellHtml','compMapPhotoKind','compMapPhotoBadge','compMapPhotoKey','compMapPhotoState','compMapPhotoCoverage','compMapRefreshCoverage','compMapPhotoLoaded','compMapPhotoFailed','compMapPhotoThumbHtml','compPhotoMarkerIcon','compMapTogglePick','compMapDetailHtml','renderCompMapPanel'])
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
check('clustering enabled >12, off at default street-level zoom',html.includes('useCluster = pinned.length > 12')&&html.includes('disableClusteringAtZoom:compMapDefault.zoom'));
const compMapSrc=html.slice(html.indexOf('function renderCompMap(opts)'),html.indexOf('function toggleCompPick'));check('no green bubble pin renderer for comps',!compMapSrc.includes('priceTagIcon(')&&compMapSrc.includes('compPhotoMarkerIcon({ subject: !!r.subjectSeed'));
check('subject->selected connector',html.includes("dashArray:'6 6'"));
check('panel + layout + mobile stack',html.includes('id="compMapPanel"')&&html.includes('@media(max-width:900px){#compMapLayout{grid-template-columns:1fr}'));
check('zoomend re-spread preserveView',html.includes("compMap.on('zoomend'"));
check('basemap layer switcher kept',html.includes('addBasemapSwitcher(compMap'));
check('no new paid photo API',!/photo.*api.*key|unsplash|pexels|shutterstock/i.test(html.slice(html.indexOf('Premium comps photo map'),html.indexOf('Premium comps photo map')+4000)));
// subject overlap + comp tap detail switch (Dec 19 fix)
check('subject footprint reserved wider/taller than comp (desktop + phone)',html.includes('subject ? (phoneCards ? 104 : 128) : (phoneCards ? 84 : 104)')&&html.includes('subject ? (phoneCards ? 104 : 118) : (phoneCards ? 90 : 102)'));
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
for(const n of ['compMapDetailOpenAddr','compMapShouldRespread','compMapOpenDetailByAddr','compMapFocus','compMapBindHouseClick','compMapBindDetailTracking'])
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
let mapZoom=12;const setViewCalls=[];
compMap={closePopup(){compMapMarkers.forEach(x=>{if(x._open){x._open=false;x.fire('popupclose')}})},panTo(){},
  getZoom(){return mapZoom},
  setView(ll,z){setViewCalls.push(z);mapZoom=z;compMapMarkers.forEach(x=>{x._visible=true;x._onMap=true})}};
window._compMapDefaultView={zoom:15};
let zoomCalls=[];
compMapCluster={hasLayer:m=>compMapMarkers.includes(m),
  getVisibleParent:m=>m._visible?m:{cluster:true,spiderfy(){m._visible=true;m._onMap=true}},
  zoomToShowLayer(m,cb){zoomCalls.push(m._compAddr);m._visible=true;m._onMap=true;cb()}};
const A=fakeMarker('10 A St',true,true),B=fakeMarker('20 B St',false,false),C=fakeMarker('30 C St',false,false);
compMapMarkers=[A,B,C];window._compMapMarkerByAddr={'10 A St':A,'20 B St':B,'30 C St':C};
A.openPopup();
check('behavioral: A detail open exact',A.isPopupOpen()&&window._compMapOpenDetailAddr==='10 A St');
check('behavioral: zoom re-spread blocked while detail open',compMapShouldRespread()===false);
compMapFocus('20 B St'); /* panel tap clustered B while A open */
flushTimers();
check('behavioral: clustered B opened zoom-IN only exact house, never zoomToShowLayer away',zoomCalls.length===0&&setViewCalls.join()==='15'&&mapZoom===15&&B.isPopupOpen()&&!A.isPopupOpen());
check('behavioral: desired cleared only after verified B open',window._compMapDesiredPopupAddr===null&&window._compMapOpenDetailAddr==='20 B St');
// re-render rebuilds markers: new clustered B2 replaces B, reopen must hit B2
const B2=fakeMarker('20 B St',false,false);
compMapMarkers=[A,B2,C];window._compMapMarkerByAddr={'10 A St':A,'20 B St':B2,'30 C St':C};
window._compMapDesiredPopupAddr='20 B St';zoomCalls=[];mapZoom=12;setViewCalls.length=0;
compMapOpenDetailByAddr('20 B St');flushTimers();
check('behavioral: rebuilt clustered marker reopened exact zoom-in, not stale/wrong',B2.isPopupOpen()&&!A.isPopupOpen()&&zoomCalls.length===0&&setViewCalls.join()==='15');
// bare-open no-op (off-map, unclustered): desired kept, retry opens exact C
compMapCluster=null;window._compMapMarkerByAddr['30 C St']=C;C._onMap=false;
compMapFocus('30 C St');
check('behavioral: unverified open keeps desired (no silent no-detail)',!C.isPopupOpen()&&window._compMapDesiredPopupAddr==='30 C St');
C._onMap=true;flushTimers();
check('behavioral: retry opens exact C and clears desired',C.isPopupOpen()&&window._compMapDesiredPopupAddr===null&&window._compMapOpenDetailAddr==='30 C St');
compMap.closePopup();
check('behavioral: close clears tracking, zoom re-spread allowed again',window._compMapOpenDetailAddr===null&&compMapShouldRespread()===true);
// REAL Leaflet bindPopup semantics: bindPopup adds a click TOGGLE handler.
// Comp markers bound house-click BEFORE bindPopup live: our handler opened,
// toggle closed, retries autoPan-panned north. Deferred verified open wins.
const D=fakeMarker('40 D St',true,true);
compMapMarkers=[A,B2,C,D];window._compMapMarkerByAddr['40 D St']=D;
compMapBindHouseClick(D); /* bound first, exactly like live comps */
D.on('click',()=>{ if(D._open){D._open=false;D.fire('popupclose')} else D.openPopup(); }); /* Leaflet toggle */
D.fire('click');flushTimers();flushTimers();
check('behavioral: comp tap survives Leaflet popup toggle (detail stays open exact)',D.isPopupOpen()&&window._compMapOpenDetailAddr==='40 D St'&&window._compMapDesiredPopupAddr===null);
D.fire('click');flushTimers();flushTimers();
check('behavioral: second comp tap reopens exact, never pans/closes away',D.isPopupOpen()&&window._compMapOpenDetailAddr==='40 D St');
// Reset: clears desired/open, all-filter, default view set LAST after render
let compMapUserMoved=true;const resetOrder=[];
global.renderCompMap=()=>{resetOrder.push('render')};
eval(extractFn('compMapResetView'));
window._compMapDefaultView={lat:39.8227,lng:-86.1231,zoom:15};window._compMapFilter='selected';
compMap.setView=(ll,z)=>{resetOrder.push('setView:'+z)};compMap.invalidateSize=()=>{};
compMapResetView();
check('behavioral: reset clears detail+filter, view lands last',window._compMapDesiredPopupAddr===null&&!D.isPopupOpen()&&window._compMapFilter==='all'&&resetOrder.join()=== 'render,setView:15');
global.setTimeout=realSetTimeout;

// ---- Permanent photo visibility (Dec 19, Troy): badges, loading,
// coverage counts, photos survive every interaction, never bubbles.
check('kind: provider = exterior',compMapPhotoKind({src:'x.jpg',source:'provider',label:'Property photo'})==='exterior');
check('kind: street view = exterior',compMapPhotoKind({src:'x.jpg',sv:true,label:'Street View — front'})==='exterior');
check('kind: county aerial = aerial, never called exterior',compMapPhotoKind(aerial)==='aerial');
check('kind: esri aerial = aerial',compMapPhotoKind({src:'x',source:'esri',label:'Fresh aerial — Esri World Imagery'})==='aerial');
check('kind: none = unavailable',compMapPhotoKind(null)==='unavailable'&&compMapPhotoKind({})==='unavailable');
const loadIcon=compPhotoMarkerIcon({address:'20 B St',photo:aerial,label:'$130k'});
check('marker loading thumbnail, no badge clutter (clean redesign)',loadIcon.html.includes('cpm-loading')&&loadIcon.html.includes('Loading photo')&&!loadIcon.html.includes('cpm-badge'));
check('marker img wired load/fail handlers',loadIcon.html.includes('onload="compMapPhotoLoaded(this)"')&&loadIcon.html.includes('onerror="compMapPhotoFailed(this)"'));
check('unavailable placeholder, no img, no badge',none.html.includes('Photo unavailable')&&!none.html.includes('<img')&&!none.html.includes('cpm-badge'));
check('exterior marker clean after known load, source in detail',(()=>{window._compMapPhotoLoadedKeys=new Set([compMapPhotoKey(r1.address,{src:r1.photoUrl})]);
  const h=compPhotoMarkerIcon({address:r1.address,photo:{src:r1.photoUrl,source:'provider',label:'Property photo'},label:'$120k'}).html;
  return !h.includes('cpm-badge')&&h.includes('cpm-loaded')&&!h.includes('cpm-loading');})());
// coverage counts mutually exclusive, sum = total
window._compMapPhotoLoadedKeys=new Set([compMapPhotoKey('1 A',{src:'a.jpg'}),compMapPhotoKey('2 B',aerial)]);
window._compMapPhotoFailedKeys=new Set([compMapPhotoKey('4 D',{src:'d.jpg'})]);
const cov=compMapPhotoCoverage([
  {address:'1 A',photo:{src:'a.jpg',source:'provider',label:'Property photo'}},
  {address:'2 B',photo:aerial},
  {address:'3 C',photo:{src:'c.jpg',source:'provider',label:'Property photo'}},
  {address:'4 D',photo:{src:'d.jpg',source:'provider',label:'Property photo'}},
  {address:'5 E',photo:null}]);
check('coverage exterior/aerial/loading/unavailable/total',cov.exterior===1&&cov.aerial===1&&cov.loading===1&&cov.unavailable===2&&cov.total===5);
check('coverage categories sum to total',cov.exterior+cov.aerial+cov.loading+cov.unavailable===cov.total);
// behavioral load -> badge flips to kind, coverage recounts; fail -> placeholder
let covEl={innerHTML:''};global.document={getElementById:id=>id==='compMapCoverage'?covEl:null};
window._compMapCoveragePhotos=[{address:'3 C',photo:{src:'c.jpg',source:'provider',label:'Property photo'}},{address:'2 B',photo:aerial}];
window._compMapPhotoLoadedKeys=new Set([compMapPhotoKey('2 B',aerial)]);window._compMapPhotoFailedKeys=new Set();
compMapRefreshCoverage();
check('coverage bar shows all four states + total',covEl.innerHTML.includes('Photo coverage — 2 properties')&&covEl.innerHTML.includes('Verified exterior: 0')&&covEl.innerHTML.includes('Verified aerial: 1')&&covEl.innerHTML.includes('Photo loading: 1')&&covEl.innerHTML.includes('Photo unavailable: 0'));
function fakeWrap(addr,photo){const badge={className:'cpm-badge loading',textContent:'⏳ Loading'};
  const load={remove(){this.removed=true}};
  const wrap={dataset:{photoKey:compMapPhotoKey(addr,photo),photoKind:compMapPhotoKind(photo)},innerHTML:'',
    querySelector:sel=>sel==='.cpm-badge'?badge:load,_badge:badge,_load:load};
  return {wrap,img:{classList:{add(c){this.added=c}},closest:()=>wrap}};}
const f1=fakeWrap('3 C',{src:'c.jpg',source:'provider',label:'Property photo'});
compMapPhotoLoaded(f1.img);
check('behavioral: load flips badge loading->exterior, shimmer removed',f1.wrap._badge.textContent==='🏠 Exterior'&&f1.wrap._load.removed===true&&f1.img.classList.added==='cpm-loaded');
check('behavioral: coverage recounts after load',covEl.innerHTML.includes('Verified exterior: 1')&&covEl.innerHTML.includes('Photo loading: 0'));
const f2=fakeWrap('2 B',aerial);compMapPhotoFailed(f2.img);
check('behavioral: failed image -> labeled unavailable placeholder',f2.wrap.innerHTML.includes('Photo unavailable')&&f2.wrap.innerHTML.includes('🚫 Unavailable'));
check('behavioral: coverage recounts after failure',covEl.innerHTML.includes('Photo unavailable: 1')&&covEl.innerHTML.includes('Verified aerial: 0'));
check('failed house stays unavailable on re-render (no broken img)',compMapPhotoThumbHtml(aerial,'2 B').includes('Photo unavailable')&&!compMapPhotoThumbHtml(aerial,'2 B').includes('<img'));
// interaction persistence wiring
check('coverage element + refresh on render',html.includes('id="compMapCoverage"')&&html.includes('window._compMapCoveragePhotos = coveragePhotos')&&html.includes('compMapRefreshCoverage();'));
check('coverage counts subject + pins + unlocated comps',html.includes("coveragePhotos.push({ address: addr")&&html.includes("coveragePhotos.push({ address: r.address, photo: photo })")&&html.includes('!coveragePhotos.some(c=>c.address===r.address)'));
check('cluster shows own-house photo strip + count',html.includes('comp-cluster-imgs')&&html.includes('getAllChildMarkers')&&html.includes('m._compPhoto'));
check('cluster photo set before cluster add',html.indexOf('m._compPhoto = photo;')<html.indexOf('compMapCluster.addLayer(m)'));
check('pan never re-renders/removes markers (moveend only re-clamps popup)',html.includes("compMap.on('moveend', ()=>{ if(compMap._popup) compMapClampPopup")&&!html.includes("compMap.on('moveend', ()=>renderCompMap")&&html.includes("compMap.on('dragstart'"));
check('layer switch touches tile layer only, markers stay',html.includes('applyBaseKind(compMap, compMapTileLayer')&&html.includes('addBasemapSwitcher(compMap'));
check('select/exclude re-render preserves view + photo markers',html.includes('renderCompMap({preserveView:true});\n  stampLeadCompCount()'));
check('panel thumbs badge/loading via same helper',html.includes('compMapPhotoThumbHtml(photo, r.address)')&&html.includes("compMapPhotoThumbHtml(sPhoto, subjAddr"));
check('detail card names photo kind honestly',html.includes('compMapPhotoBadge(compMapPhotoKind(photo))'));
check('no price-bubble fallback anywhere in marker path',!compMapSrc.includes('priceTagIcon(')&&!html.includes('comp-photo-card')===false);

// default view: many house photos first glance, phone + desktop (Troy Dec 19 night "one picture")
eval(extractFn('compMapDefaultView'));
const dense=[];for(let i=0;i<79;i++){const a=i*2.39996,d=120+ (i%9)*160;dense.push({address:i+' Dense St',latitude:39.8227+Math.cos(a)*d/111320,longitude:-86.1231+Math.sin(a)*d/(111320*0.766)});}
const dvPhone=compMapDefaultView(39.8227,-86.1231,dense,390,520);
check('phone default: street zoom, >=10 comp photos in view',dvPhone.zoom>=14&&dvPhone.visible>=10,JSON.stringify(dvPhone));
const dvDesk=compMapDefaultView(39.8227,-86.1231,dense,900,720);
check('desktop default: street zoom, >=16 comp photos in view',dvDesk.zoom>=14&&dvDesk.visible>=16,JSON.stringify(dvDesk));
const sparse=[0,1,2,3,4].map(i=>({address:i+' Far Rd',latitude:39.8227+i*0.03,longitude:-86.1231+i*0.03}));
const dvSparse=compMapDefaultView(39.8227,-86.1231,sparse,390,520);
check('sparse comps: zooms out until screenful/all visible',dvSparse.zoom<15&&dvSparse.visible>=Math.min(5,dvSparse.target),JSON.stringify(dvSparse));
check('default framing is setView street-level, not whole-circle fitBounds',html.includes('compMap.setView([compMapDefault.lat, compMapDefault.lng], compMapDefault.zoom)')&&!compMapSrc.includes('compMap.fitBounds(bounds'));
check('declutter spread uses default zoom scale',html.includes('zoom = (window._compMapDefaultView && window._compMapDefaultView.zoom) || 14'));
check('phone photo cards shrink so many fit',html.includes('@media(max-width:600px){.comp-photo-card{width:68px}'));
check('note is short clean status, no instruction block',html.includes("' sold comp'")&&!html.includes('house photos around the subject by default'));
check('bell fix preserved (alerts not SMS + SMS sent strip)',html.includes('open alerts — not SMS sent')&&html.includes('SMS sent today'));
check('permanent photo coverage preserved',html.includes('Photo coverage — ')&&html.includes('comp-cluster-imgs'));

// ---- Coverage preload (Dec 19 night): clustered/off-screen thumbs never
// enter the DOM, so lazy imgs left coverage at "loading 58" until zoom.
// Preload must resolve EVERY entry to exterior/aerial/unavailable, no zoom.
for(const n of ['compMapPhotoDomSync','compMapPreloadCoveragePhotos']) eval(extractFn(n));
check('preload wired on every map render after panel',html.includes('compMapPreloadCoveragePhotos(coveragePhotos);')&&html.indexOf('renderCompMapPanel(useSeed ? [] : allRows, useSeed);')<html.indexOf('compMapPreloadCoveragePhotos(coveragePhotos);'));
check('preload uses same thumb URL as markers (cache hit)',html.includes('src:compMapThumbUrl(e.photo)'));
let preloadImgs=[];
global.Image=class{constructor(){preloadImgs.push(this)}};
let covEl2={innerHTML:''};global.document={getElementById:id=>id==='compMapCoverage'?covEl2:null,querySelectorAll:()=>[]};
const extPhoto={src:'https://cdn.example/ext.jpg',source:'provider',label:'Property photo'};
const failPhoto={src:'https://cdn.example/dead.jpg',source:'provider',label:'Property photo'};
window._compMapCoveragePhotos=[
  {address:'1 Ext St',photo:extPhoto},
  {address:'2 B',photo:aerial},
  {address:'3 Dead St',photo:failPhoto},
  {address:'4 None St',photo:null},
  {address:'1 Ext St',photo:extPhoto}]; /* duplicate key: preload once */
window._compMapPhotoLoadedKeys=new Set();window._compMapPhotoFailedKeys=new Set();window._compMapPhotoPreloadingKeys=new Set();
compMapRefreshCoverage();
check('coverage starts loading before preload resolves',covEl2.innerHTML.includes('Photo loading: 4'));
const queued=compMapPreloadCoveragePhotos(window._compMapCoveragePhotos);
check('preload queues every unresolved thumb once, skips unavailable',queued===3&&preloadImgs.length===3,queued+'/'+preloadImgs.length);
check('preload srcs are the marker thumb urls',preloadImgs.some(i=>i.src===extPhoto.src)&&preloadImgs.some(i=>i.src===compMapThumbUrl(aerial))&&preloadImgs.some(i=>i.src===failPhoto.src));
compMapPreloadCoveragePhotos(window._compMapCoveragePhotos);
check('re-render preload dedupes in-flight (no double fetch)',preloadImgs.length===3);
preloadImgs.find(i=>i.src===extPhoto.src).onload();
preloadImgs.find(i=>i.src===compMapThumbUrl(aerial)).onload();
preloadImgs.find(i=>i.src===failPhoto.src).onerror();
check('preload resolves coverage: loading 0 without zoom',covEl2.innerHTML.includes('Photo loading: 0')&&covEl2.innerHTML.includes('Verified exterior: 2')&&covEl2.innerHTML.includes('Verified aerial: 1')&&covEl2.innerHTML.includes('Photo unavailable: 2'),covEl2.innerHTML);
check('preloaded houses render loaded immediately, no badge (clustered too)',!compMapPhotoThumbHtml(aerial,'2 B').includes('cpm-badge')&&!compMapPhotoThumbHtml(aerial,'2 B').includes('cpm-loading'));
check('preload-failed house stays unavailable placeholder',compMapPhotoThumbHtml(failPhoto,'3 Dead St').includes('Photo unavailable')&&!compMapPhotoThumbHtml(failPhoto,'3 Dead St').includes('<img'));
// bounded concurrency: 25 pending -> 10 in flight, rest pump as they settle
preloadImgs=[];window._compMapPhotoLoadedKeys=new Set();window._compMapPhotoFailedKeys=new Set();window._compMapPhotoPreloadingKeys=new Set();
const many=Array.from({length:25},(_,i)=>({address:i+' Many St',photo:{src:'https://cdn.example/m'+i+'.jpg',source:'provider',label:'Property photo'}}));
window._compMapCoveragePhotos=many;
compMapPreloadCoveragePhotos(many);
check('preload concurrency bounded at 10',preloadImgs.length===10,preloadImgs.length);
preloadImgs.slice().forEach(i=>i.onload());
check('preload pumps queue as thumbs settle',preloadImgs.length===20,preloadImgs.length);
let guard=0;while(preloadImgs.some(i=>!i._done)&&guard++<10)preloadImgs.filter(i=>!i._done).forEach(i=>{i._done=true;i.onload()});
check('all 25 preloads eventually resolve, loading 0',preloadImgs.length===25&&covEl2.innerHTML.includes('Photo loading: 0')&&covEl2.innerHTML.includes('Verified exterior: 25'),covEl2.innerHTML);
check('hung thumbnail times out to unavailable, never loading forever',html.includes('setTimeout(()=>settle(false), 20000)'));
check('bell + default-view fixes preserved with preload',html.includes('open alerts — not SMS sent')&&html.includes('compMapDefaultView')&&html.includes('Photo coverage — '));

// ---- Build stamp + stale-page auto-refresh (Dec 19 night: Troy's open
// session/bfcache sat on the old Hillside-only build after deploy).
for(const n of ['ccBuildStampOf','ccShouldReloadForBuild']) eval(extractFn(n));
const stampMatch=html.match(/window\.CC_BUILD_STAMP = '([^']+)'/);
check('build stamp present in head (Range fetch can reach it)',!!stampMatch&&html.indexOf('CC_BUILD_STAMP')<8192,stampMatch&&stampMatch[1]);
check('visible build stamp matches code stamp',!!stampMatch&&html.includes('id="ccBuildStamp"')&&html.includes('Build '+stampMatch[1]));
check('stamp parses from fetched head text',ccBuildStampOf("x CC_BUILD_STAMP = '2026-12-19.2212-photo-preload'; y")==='2026-12-19.2212-photo-preload'&&ccBuildStampOf('no stamp here')===null);
check('newer server stamp -> reload once',ccShouldReloadForBuild('old','new',null)===true);
check('same stamp -> no reload',ccShouldReloadForBuild('same','same',null)===false);
check('loop guard: already reloaded for that stamp -> no reload',ccShouldReloadForBuild('old','new','new')===false);
check('missing fetched stamp -> never reload blind',ccShouldReloadForBuild('old',null,null)===false);
check('checker fetches own page no-store, range-limited',html.includes("fetch(location.pathname + '?ccbuild=' + now, { cache:'no-store'")&&html.includes("'Range':'bytes=0-8191'"));
check('checker runs on load, interval, tab return, bfcache restore',html.includes('setTimeout(check, 3000)')&&html.includes('setInterval(check, 120000)')&&html.includes("visibilitychange")&&html.includes('e.persisted'));
check('checker never reloads while typing, loop-guarded in sessionStorage',html.includes('!typing()')&&html.includes("sessionStorage.setItem('ccBuildReloadedFor', fetched)"));
check('preload + bell + map preserved with stamp',html.includes('compMapPreloadCoveragePhotos(coveragePhotos);')&&html.includes('open alerts — not SMS sent')&&html.includes('compMapDefaultView'));


// ---- Street View every comp (Dec 19 night, Troy: aerial = bare land,
// wants the real house like the subject). Same existing key/source,
// correct-house verified, aerial only as fallback.
check('streetview: every comp resolves SV, aerial is fallback only',
  html.includes('compMapSvResolve(lat, lng, address, aerial)')
  && html.includes('radius=50&source=outdoor')
  && html.includes('compMapSvPhotoFromMetadata'));
check('streetview: subject uses same verified path, no fixed north heading',
  html.includes('return compMapPhotoFor(lat, lng, null, address);')
  && !extractFn('compMapSubjectPhoto').includes('compSubjectStreetView'));
check('heading pano->house: north=0 east=90 south=180 west=270',
  compMapSvHeading(39.82,-86.12,39.83,-86.12)===0
  && compMapSvHeading(39.82,-86.12,39.82,-86.11)===90
  && compMapSvHeading(39.82,-86.12,39.81,-86.12)===180
  && compMapSvHeading(39.82,-86.12,39.82,-86.13)===270);
check('distance pano->house metres',Math.abs(compMapSvDistanceM(39.82,-86.12,39.821,-86.12)-111)<3);
global.GOOGLE_MAPS_KEY='TESTKEY';
const svNear=compMapSvPhotoFromMetadata({status:'OK',pano_id:'PANO1',date:'2024-06',location:{lat:39.8248,lng:-86.1262}},39.825,-86.126);
check('metadata pano at house -> exterior, pano pinned, heading aimed at house',
  !!svNear&&svNear.sv===true&&svNear.src.includes('pano=PANO1')&&svNear.heading>0&&svNear.heading<90
  &&svNear.distanceM<=80&&compMapPhotoKind(svNear)==='exterior',JSON.stringify(svNear));
check('metadata pano far from house -> rejected (wrong house)',compMapSvPhotoFromMetadata({status:'OK',pano_id:'FAR',location:{lat:39.84,lng:-86.126}},39.825,-86.126)===null);
check('metadata ZERO_RESULTS -> rejected (aerial fallback)',compMapSvPhotoFromMetadata({status:'ZERO_RESULTS'},39.825,-86.126)===null);
check('streetview thumb shrinks to 320x200',compMapThumbUrl(svNear).includes('size=320x200'));
let fetchUrls=[];
global.fetch=(url)=>{fetchUrls.push(url);
  const loc=decodeURIComponent(url.split('location=')[1].split('&')[0]);
  const body = loc.startsWith('39.825') ? {status:'OK',pano_id:'PANO1',date:'2024-06',location:{lat:39.8248,lng:-86.1262}}
    : loc.startsWith('39.84') ? {status:'OK',pano_id:'FAR',location:{lat:39.855,lng:-86.14}}
    : {status:'ZERO_RESULTS'};
  return Promise.resolve({json:()=>Promise.resolve(body)});};
window._compMapSvCache={};window._compMapSvQueue=[];window._compMapSvActive=0;
const pendingPhoto=compMapPhotoFor(39.825,-86.126,null,'20 B St, Indianapolis, IN 46218');
check('comp pending check: loading thumbnail, never bare-land aerial first',
  pendingPhoto.svPending===true&&compMapPhotoKind(pendingPhoto)==='loading'
  &&compMapPhotoState('20 B St, Indianapolis, IN 46218',pendingPhoto)==='loading'
  &&compMapPhotoThumbHtml(pendingPhoto,'20 B St').includes('Loading photo')
  &&!compMapPhotoThumbHtml(pendingPhoto,'20 B St').includes('<img'));
check('provider photo still wins, no SV lookup spent',compMapPhotoFor(39.825,-86.126,r1.photoUrl,'20 B St').src===r1.photoUrl);
const noCovPending=compMapPhotoFor(39.83,-86.13,null,'99 X St');
const farPending=compMapPhotoFor(39.84,-86.14,null,'77 Far St');
check('metadata checks use free metadata endpoint, bounded queue',fetchUrls.length===3&&fetchUrls.every(u=>u.includes('/streetview/metadata?')));
(async()=>{
  await new Promise(r=>setTimeout(r,30));
  const resolved=compMapPhotoFor(39.825,-86.126,null,'20 B St, Indianapolis, IN 46218');
  check('comp resolves to real Street View exterior of that house',
    resolved.sv===true&&resolved.src.includes('pano=PANO1')&&compMapPhotoKind(resolved)==='exterior',JSON.stringify(resolved));
  const noCov=compMapPhotoFor(39.83,-86.13,null,'99 X St');
  check('no Street View coverage -> own aerial fallback, labeled aerial',
    !!noCov&&compMapPhotoKind(noCov)==='aerial'&&noCov.src.includes('gis.indy.gov'),JSON.stringify(noCov));
  const far=compMapPhotoFor(39.84,-86.14,null,'77 Far St');
  check('pano too far -> aerial fallback, never wrong house',!!far&&compMapPhotoKind(far)==='aerial');
  check('verdict cached: re-render spends no new lookup (extra calls are miss-only KartaView)',fetchUrls.filter(u=>u.includes('/streetview/metadata?')).length===3&&fetchUrls.filter(u=>!u.includes('/streetview/metadata?')).every(u=>u.includes('kartaview')));
  // coverage: exterior counts once the SV thumb loads
  window._compMapPhotoLoadedKeys=new Set([compMapPhotoKey('20 B St, Indianapolis, IN 46218',resolved),compMapPhotoKey('99 X St',noCov)]);
  window._compMapPhotoFailedKeys=new Set();
  const covSv=compMapPhotoCoverage([
    {address:'20 B St, Indianapolis, IN 46218',photo:resolved},
    {address:'99 X St',photo:noCov},
    {address:'55 Pending St',photo:pendingPhoto}]);
  check('coverage exterior/aerial/loading with Street View comps',
    covSv.exterior===1&&covSv.aerial===1&&covSv.loading===1&&covSv.total===3,JSON.stringify(covSv));
  // same ground-level photo on list / panel / detail as the map
  const listCell=compPhotoCellHtml(compHousePhotoList(39.825,-86.126,null,'20 B St, Indianapolis, IN 46218'),'20 B St, Indianapolis, IN 46218');
  check('comp list cell: same Street View exterior + badge, thumb-sized',
    listCell.includes('pano=PANO1')&&listCell.includes('size=320x200')&&listCell.includes('🏠 Exterior'),listCell);
  check('comp list cell pending: loading, no aerial bare land',
    compPhotoCellHtml([pendingPhoto],'55 Pending St').includes('⏳ Loading')
    &&!compPhotoCellHtml([pendingPhoto],'55 Pending St').includes('<img'));
  check('detail card lead = same Street View exterior',
    compMapDetailHtml(r2,false,null).includes('pano=PANO1'));
  compMapPanelSig='';panel={innerHTML:''};
  global.document={getElementById:id=>id==='compMapPanel'?panel:(id==='compARV'?{value:'138187'}:null)};
  renderCompMapPanel([r2],false);
  check('panel row = same Street View exterior',panel.innerHTML.includes('pano=PANO1'));
  check('list/best3/report wired to unified house photo list',
    (html.match(/compHousePhotoList\(r\.latitude/g)||[]).length>=3);
  // SV image load failure -> aerial fallback, not unavailable
  check('SV image failure falls back to aerial',
    compMapSvImgFallback(compMapPhotoKey('20 B St, Indianapolis, IN 46218',resolved))===true
    &&compMapPhotoKind(compMapPhotoFor(39.825,-86.126,null,'20 B St, Indianapolis, IN 46218'))==='aerial');
  check('bell + stamp preserved with streetview comps',
    html.includes('open alerts — not SMS sent')&&html.includes('2026-12-20.0032-evidence-readiness'));
  // ---- Map house click (Dec 19 night, Troy): detail + big photo in
  // place, never zoom away into dots; list lightbox pass preserved.
  check('map click: house tap bound subject+comps, stops map zoom/pan',
    html.includes('function compMapBindHouseClick(m)')
    && (html.match(/compMapBindHouseClick\(m\);/g)||[]).length===2
    && html.includes('L.DomEvent.stopPropagation(e.originalEvent)')
    && html.includes('doubleClickZoom: false'));
  check('map click: no zoom-away paths left (cluster fit / zoomToShowLayer)',
    html.includes('zoomToBoundsOnClick:false')
    && !html.includes('compMapCluster.zoomToShowLayer(m, openExact)')
    && html.includes('const targetZoom = Math.max(curZoom, unclusterZoom)'));
  check('cluster tap zooms in to uncluster zoom or spiderfies in place',
    html.includes("compMapCluster.on('clusterclick'")&&html.includes('layer.spiderfy()'));
  const detailBig=compMapDetailHtml(r2,false,null);
  check('detail card big photo + explicit zoom button to lightbox',
    detailBig.includes('max-width:100%')&&detailBig.includes('aspect-ratio:4/3')
    && detailBig.includes('🔍 Zoom big photo')&&detailBig.includes('openCompLightbox('));
  check('list lightbox pass preserved (cell tap opens same gallery)',
    listCell.includes('openCompLightbox(')&&html.includes("function openCompLightbox(gid, idx)"));
  check('stamp bumped for premium clean build',html.includes('2026-12-20.0032-evidence-readiness'));
  // Premium clean redesign (Dec 19 night): visual only, engine preserved
  check('clean toolbar: street/satellite/selected/all/coverage/reset/zoom',
    ['compMapSetBase(\'street\')','compMapSetBase(\'satellite\')','compMapSetFilter(\'all\')','compMapSetFilter(\'selected\')','compMapToggleCoverage()','compMapResetView()','compMapZoomBy(1)','compMapZoomBy(-1)'].every(x=>html.includes(x)));
  check('coverage collapsible, legend clutter removed',
    html.includes('<details id="compMapCoverageWrap">')&&!html.includes('SUBJECT house</span>')&&!html.includes('Premium Comps Photo Map'));
  check('larger map + panel, subtle street tiles, satellite unfiltered',
    html.includes('#compMap{height:760px')&&html.includes('grid-template-columns:minmax(0,1fr) 400px')
    &&html.includes('#compMap .leaflet-tile-pane{filter:saturate(.5)')&&html.includes('#compMap.satellite .leaflet-tile-pane{filter:none}'));
  check('consistent larger cards, neutral/selected/subject outlines, clean price bar',
    html.includes('.comp-photo-card{width:96px')&&html.includes('.comp-photo-card.subject{width:120px')
    &&html.includes('.comp-photo-card.picked{border-color:#22d3ee')&&html.includes('.comp-photo-card .cpm-price{background:#0b1a36'));
  check('no thumbnail badges anywhere in thumb html',!compMapPhotoThumbHtml(aerial,'2 B').includes('cpm-badge')&&html.includes('.cpm-badge{display:none!important}'));
  check('panel KPI grid ARV/MAO/LAO/confidence + selected comparables',
    panel.innerHTML.includes('cmp-kpis')&&panel.innerHTML.includes('Screen ARV (not approved)')&&!panel.innerHTML.includes('>Approved ARV<')&&panel.innerHTML.includes('Screen MAO (not approved) · ')&&panel.innerHTML.includes('repairs')
    &&panel.innerHTML.includes('Screen LAO (not approved)')&&panel.innerHTML.includes('Comp confidence')&&panel.innerHTML.includes('Selected comparables'));
  check('selected filter markers-only, coverage/panel keep all comps',
    html.includes("window._compMapFilter === 'selected'")&&html.includes('pinnedAll.filter')
    &&html.includes('renderCompMapPanel(useSeed ? [] : allRows, useSeed)'));
  check('mobile stack + no-overflow guards',html.includes('@media(max-width:900px){#compMapLayout{grid-template-columns:1fr}#compMap{height:560px!important}')
    &&html.includes('min-width:0')&&html.includes('@media(max-width:600px){.comp-photo-card{width:76px}'));
  check('comp bindPopup before house-click (subject order) + deferred verified open',html.indexOf('m.bindPopup(compMapDetailHtml')<html.indexOf('compMapBindHouseClick(m); /* after bindPopup')&&html.includes('Defer our verified open'));
  check('popup responsive cap, scrolls, autoPan off (tap never pans)',html.includes('compMapPopupOpts(el.clientWidth, el.clientHeight, window.innerHeight)')&&html.includes('autoPan: false')&&html.includes('keepInView: false')&&!html.includes('autoPan:true'));
  check('map tap cannot close just-opened detail',html.includes('closePopupOnClick: false'));
  check('floating SOP/CEO pills hidden on comps page',html.includes('body.cc-comps-active #sb3Fab{display:none!important}')&&html.includes("classList.toggle('cc-comps-active', name==='comps')"));
  check('80+ markers: clustering + declutter + subject on top preserved',
    html.includes('useCluster = pinned.length > 12')&&html.includes('maxClusterRadius:42')&&html.includes('zIndexOffset:10000'));
  // Mobile popup fit (Dec 19 night, Troy: clipped right, close cut off)
  eval(extractFn('compMapPopupOpts'));eval(extractFn('compMapClampPopup'));
  const poPhone=compMapPopupOpts(340,560,700);
  check('phone popup width capped inside map, height scroll-capped, no autoPan',
    poPhone.maxWidth===284&&poPhone.minWidth===220&&poPhone.maxHeight===440&&poPhone.autoPan===false&&poPhone.closeButton===true,JSON.stringify(poPhone));
  const poNarrow=compMapPopupOpts(280,560,700);
  check('narrow phone popup still fits with close inside',poNarrow.maxWidth===224&&poNarrow.minWidth===220,JSON.stringify(poNarrow));
  const poShort=compMapPopupOpts(390,560,390);
  check('short viewport popup height capped to viewport',poShort.maxHeight===304,JSON.stringify(poShort));
  const poDesk=compMapPopupOpts(900,760,900);
  check('desktop popup keeps 320x440 premium card',poDesk.maxWidth===320&&poDesk.maxHeight===440,JSON.stringify(poDesk));
  check('close button big, inside card, above content',
    html.includes('#compMap .leaflet-popup-close-button{top:6px!important;right:6px!important;width:36px!important;height:36px!important')
    &&html.includes('z-index:20')&&html.includes('@media(max-width:600px){#compMap .leaflet-popup-content{margin:10px 12px'));
  check('popup wrapper/content cannot overflow map or viewport',
    html.includes('#compMap .leaflet-popup{max-width:calc(100% - 16px)}')
    &&html.includes('#compMap .leaflet-popup-content-wrapper{box-sizing:border-box;max-width:100%;overflow:hidden}')
    &&html.includes('max-width:calc(100vw - 56px)')&&html.includes('overflow-x:hidden'));
  check('detail card fluid: no 240px min, grid/buttons wrap inside',
    detailBig.includes('class="comp-detail-card"')&&!detailBig.includes('min-width:240px')
    &&html.includes('.comp-detail-card{box-sizing:border-box;width:100%;min-width:0;max-width:100%')
    &&html.includes('grid-template-columns:minmax(0,1fr) minmax(0,1fr)')
    &&html.includes('.comp-detail-actions button{flex:1 1 150px}'));
  check('title clears close button, scrolled content touch-scrolls',
    html.includes('.comp-detail-title{padding-right:38px')
    &&html.includes('#compMap .leaflet-popup-scrolled .leaflet-popup-content{overflow-y:auto;-webkit-overflow-scrolling:touch}'));
  check('clamp registered on popupopen + resize, tap path unchanged',
    html.includes("compMap.on('popupopen', compMapClampPopup)")
    &&html.includes("compMap.on('resize'")&&html.includes('Defer our verified open'));
  // behavioral clamp: card clipped right+top shifts inside, map unmoved
  const popStyle={transform:'translate3d(100px, 200px, 0px)',setProperty(k,v){this[k]=v}};
  const popEl={style:popStyle,getBoundingClientRect:()=>({left:180,right:372,top:-30,bottom:410,width:192,height:440})};
  compMap={getContainer:()=>({getBoundingClientRect:()=>({left:10,right:350,top:100,bottom:660,width:340,height:560})})};
  compMapClampPopup({popup:{isOpen:()=>true,getElement:()=>popEl}});
  check('behavioral: clipped popup shifted inside map (right+top), tip re-aimed',
    popStyle.transform==='translate3d(100px, 200px, 0px) translate(-30px, 138px)'&&popStyle['--cpm-tip-x']==='30px',
    JSON.stringify(popStyle));
  const popStyle2={setProperty(k,v){this[k]=v}};
  const popEl2={style:popStyle2,getBoundingClientRect:()=>({left:-40,right:240,top:200,bottom:640,width:280,height:440})};
  compMapClampPopup({popup:{isOpen:()=>true,getElement:()=>popEl2}});
  check('behavioral: left-clipped popup shifted right inside map',
    popStyle2.transform===' translate(58px, 0px)',JSON.stringify(popStyle2));


  // top-clipped taller-than-map card: top wins, close reachable; re-clamp idempotent
  const popStyle3={transform:'translate3d(50px, 60px, 0px)',setProperty(k,v){this[k]=v}};
  const popEl3={style:popStyle3,dataset:{},getBoundingClientRect:()=>({left:60,right:340,top:20,bottom:720,width:280,height:700})};
  compMapClampPopup({popup:{isOpen:()=>true,getElement:()=>popEl3}});
  const once3=popStyle3.transform;
  compMapClampPopup({popup:{isOpen:()=>true,getElement:()=>popEl3}});
  check('behavioral: above-map popup translated down, close inside, re-clamp idempotent',
    once3==='translate3d(50px, 60px, 0px) translate(0px, 88px)'&&popStyle3.transform===once3
    &&popEl3.dataset.cpmClampDy==='88',popStyle3.transform);
  check('clamp re-runs on moveend + late photo load (900ms)',
    html.includes("compMap.on('moveend'")&&html.includes('setTimeout(apply, 900)'));
  // Photo intelligence (Dec 19 night, Troy): ladder + intel + analytics
  eval(extractFn('compPhotoNormAddress'));eval(extractFn('compPhotoIntel'));
  eval(extractFn('compPhotoIntelHtml'));eval(extractFn('compMapStreetFallback'));
  check('intel: Street View source/date/confidence/attribution/normalized address',
    (()=>{const i=compPhotoIntel({src:'x',source:'streetview',sv:true,capturedAt:'2024-06',distanceM:12},'3638 Hillside Ave, Indianapolis, IN 46218');
      return i.sourceName==='Google Street View'&&i.confidence===92&&i.capturedAt==='2024-06'
      &&i.attribution.includes('Google')&&i.normalizedAddress==='3638 HILLSIDE AVE INDIANAPOLIS IN 46218';})());
  check('intel: Mapillary pano + KartaView attribution CC BY-SA, MLS highest confidence',
    compPhotoIntel({src:'x',source:'mapillary',isPano:true},'a').confidence===88
    &&compPhotoIntel({src:'x',source:'kartaview'},'a').attribution.includes('CC BY-SA')
    &&compPhotoIntel({src:'x',source:'mls'},'a').confidence===98
    &&compPhotoIntel(null,'a').confidence===0);
  check('kind: mapillary/kartaview/mls are exterior, never aerial',
    compMapPhotoKind({src:'x',source:'mapillary',label:'Street photo — Mapillary'})==='exterior'
    &&compMapPhotoKind({src:'x',source:'kartaview',label:'Street photo — KartaView'})==='exterior'
    &&compMapPhotoKind({src:'x',source:'mls',label:'MLS listing photo'})==='exterior');
  check('ladder: provider beats MLS, MLS beats Street View check',
    compMapPhotoFor(39.8,-86.1,'prov.jpg','a','mls.jpg').source==='provider'
    &&compMapPhotoFor(39.8,-86.1,null,'a','mls.jpg').source==='mls');
  check('ladder: Street View miss runs street fallback before aerial (miss-only)',
    html.includes('compMapStreetFallback(job.lat, job.lng).then(settle)')
    &&html.includes('ccImagery.streetPhotos(lat, lng)'));
  check('no scraping / no paid activation in photo ladder',
    !/zillow\.com\/.*photo|redfin.*photo|realtor.*photo/i.test(html.slice(html.indexOf('Property Photo Intelligence'),html.indexOf('function compMapPhotoFor')))
    &&html.includes('Mapillary: not active — free token needed, no paid API'));
  const covIntel=compMapPhotoCoverage([
    {address:'a',photo:{src:'1',source:'provider'}},
    {address:'b',photo:{src:'2',source:'streetview',sv:true}},
    {address:'c',photo:{src:'3',source:'kartaview',label:'Street photo — KartaView'}},
    {address:'d',photo:{src:'4',source:'esri',label:'Fresh aerial — Esri'}}]);
  // loaded-keys empty in harness: states may read loading; bySource settles live.
  check('analytics: coverage carries bySource + street-level share + mapillary status',
    !!covIntel.bySource&&'streetLevelPct' in covIntel&&covIntel.mapillaryStatus==='no-token'
    &&html.includes('Street-level: ')&&html.includes('Sources — provider '));
  check('detail intel line renders source + confidence + attribution',
    compPhotoIntelHtml({src:'x',source:'kartaview',capturedAt:'2022-05-01',distanceM:40},'a')
      .includes('KartaView street-level')&&compPhotoIntelHtml({src:'x',source:'kartaview'},'a').includes('confidence 78%'));
  check('stamp bumped photo intelligence, mobile popup preserved',
    html.includes('2026-12-20.0032-evidence-readiness')&&html.includes('compMapPopupOpts'));
  console.log(`comps-photo-map: ${pass}/${pass+fail} passed`);
  process.exit(fail?1:0);
})();

