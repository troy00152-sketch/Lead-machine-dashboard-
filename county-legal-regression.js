const CL=require('./netlify/functions/cc-county-legal.js');
const PI=require('./assets/property-intelligence.js');
let p=0,f=0;const t=(n,c)=>{c?p++:(f++,console.log('FAIL',n))};
const mock=attrs=>async()=>({json:async()=>({features:attrs.map(a=>({attributes:a}))})});
(async()=>{
let ps=CL.parseStreet('7122 2nd Ave S');
t('parse-7122',ps.num==='7122'&&ps.core==='2ND'&&ps.dir==='S'&&ps.suffix==='AVE');
ps=CL.parseStreet('2224 W 44th St');
t('parse-brenda',ps.num==='2224'&&ps.core==='44TH'&&ps.dir==='W'&&ps.suffix==='ST');
ps=CL.parseStreet('1622 S State Ave');
t('parse-indy',ps.num==='1622'&&ps.core==='STATE'&&ps.dir==='S'&&ps.suffix==='AVE');
ps=CL.parseStreet('3324 Cherry Run Rd');
t('parse-carolina',ps.num==='3324'&&ps.name.join(' ')==='CHERRY RUN'&&ps.suffix==='RD'&&!ps.dir);
t('route-jefferson',CL.route({city:'Birmingham',state:'AL'})==='jefferson');
t('route-marion',CL.route({city:'Indianapolis',state:'IN'})==='marion');
t('route-duval',CL.route({city:'Jacksonville',state:'FL'})==='duval');
t('route-nc-washington',CL.route({city:'Washington',state:'NC'})==='nc'); /* NC OneMap statewide Dec 17 */
t('route-nc-statewide',CL.route({city:'Greenville',state:'NC'})==='nc'&&CL.route({city:'Kinston',state:'NC'})==='nc');
// 7122 Jefferson exact legal/APN (county-verified Dec 15)
let r=await CL.lookup({street:'7122 2nd Ave S',city:'Birmingham',state:'AL',zip:'35206'},
  mock([{ParcelNo:'23 00 15 4 013 014.000',Legal_Desc:'LOT 6 BLK 2 EAST LAKE',OWNERNAME:'TARTT KELVIN B EUGENIA R',ADDR_APR:'7122 2ND AVE S',Bldg_Number:7122,Street_Name:'2ND',Street_Type:'AVE',Street_Dir:'S',Property_City:'BIRMINGHAM',ZIP:35206}]));
t('7122-found',r.found&&r.legal==='LOT 6 BLK 2 EAST LAKE');
t('7122-apn',r.apn==='23 00 15 4 013 014.000');
t('7122-source',/Jefferson County AL GIS/.test(r.source)&&/not title proof/.test(r.status));
// Wrong parcel returned -> NOT FOUND, never guessed
r=await CL.lookup({street:'7122 2nd Ave S',city:'Birmingham',state:'AL'},
  mock([{ParcelNo:'X',Legal_Desc:'LOT 9',ADDR_APR:'9999 2ND AVE S'}]));
t('wrong-parcel-notfound',!r.found&&r.legal==='NOT FOUND');
// Empty -> NOT FOUND
r=await CL.lookup({street:'7122 2nd Ave S',city:'Birmingham',state:'AL'},mock([]));
t('empty-notfound',!r.found&&r.legal==='NOT FOUND');
// Marion
r=await CL.lookup({street:'1622 S State Ave',city:'Indianapolis',state:'IN'},
  mock([{STATEPARCELNUMBER:'49-10-18-106-043.000-101',LEGAL_DESCRIPTION_:'WRIGHTS & BOWERS SUB HUBBARD ETAL SE ADD L5BLK14',FULLOWNERNAME:'MARTIN, RICHARD A',STNUMBER:'1622',PRE_DIR:'S',STREET_NAME:'STATE',SUFFIX:'AVE',FULL_STNAME:'STATE AVE',CITY:'INDIANAPOLIS',ZIPCODE:'46203'}]));
t('marion-legal',r.found&&r.legal==='WRIGHTS & BOWERS SUB HUBBARD ETAL SE ADD L5BLK14'&&r.apn==='49-10-18-106-043.000-101'&&/gis\.indy\.gov/.test(r.source));
// Duval LEGAL1-5 join (Brenda) — live shape: RE space form, ST_DIR/ST_TYPE split
r=await CL.lookup({street:'2224 W 44th St',city:'Jacksonville',state:'FL',zip:'32209'},
  mock([{RE:'086329 0000',LEGAL1:'18-26    39-1S-26E',LEGAL2:'ROYAL TERRACE ADDN 2',LEGAL3:'LOT 4                        BLK 3',LNAMEOWNER:'ONFROY BRENDA KAY LIFE ESTATE',STREET_NO:'2224',ST_DIR:'W',ST_NAME:'44TH',ST_TYPE:'ST',ADDRCITY:'JACKSONVILLE',ZIPCODE:32209}]));
t('duval-legal',r.found&&r.legal==='18-26 39-1S-26E ROYAL TERRACE ADDN 2 LOT 4 BLK 3'&&r.apn==='086329-0000');
// CRITICAL Brenda wrong-parcel: E 44th / wrong ZIP / 144TH / no-dir must NEVER match W 44th 32209
const wrongBrenda={RE:'023456 0000',LEGAL1:'LOT 6 BLK 8',STREET_NO:'2224',ST_DIR:'E',ST_NAME:'44TH',ST_TYPE:'ST',ADDRCITY:'JACKSONVILLE',ZIPCODE:32209};
r=await CL.lookup({street:'2224 W 44th St',city:'Jacksonville',state:'FL',zip:'32209'},mock([wrongBrenda]));
t('brenda-east-44th-rejected',!r.found&&r.legal==='NOT FOUND'&&r.apn===null);
r=await CL.lookup({street:'2224 W 44th St',city:'Jacksonville',state:'FL',zip:'32209'},
  mock([Object.assign({},wrongBrenda,{ST_DIR:'W',ZIPCODE:32208})]));
t('brenda-wrong-zip-rejected',!r.found&&r.legal==='NOT FOUND');
r=await CL.lookup({street:'2224 W 44th St',city:'Jacksonville',state:'FL',zip:'32209'},
  mock([Object.assign({},wrongBrenda,{ST_DIR:'W',ST_NAME:'144TH'})]));
t('brenda-144th-substring-rejected',!r.found);
r=await CL.lookup({street:'2224 W 44th St',city:'Jacksonville',state:'FL',zip:'32209'},
  mock([Object.assign({},wrongBrenda,{ST_DIR:' '})]));
t('brenda-nodir-record-rejected',!r.found);
// Wrong parcel first in results, correct second -> correct wins (no first-hit guess)
r=await CL.lookup({street:'2224 W 44th St',city:'Jacksonville',state:'FL',zip:'32209'},
  mock([wrongBrenda,{RE:'086329 0000',LEGAL1:'18-26 39-1S-26E',LEGAL2:'ROYAL TERRACE ADDN 2',LEGAL3:'LOT 4 BLK 3',STREET_NO:'2224',ST_DIR:'W',ST_NAME:'44TH',ST_TYPE:'ST',ZIPCODE:32209}]));
t('brenda-correct-beats-wrong-first',r.found&&/ROYAL TERRACE ADDN 2 LOT 4 BLK 3/.test(r.legal)&&r.apn==='086329-0000');
// Beaufort NC OneMap
r=await CL.lookup({street:'3324 Cherry Run Rd',city:'Washington',state:'NC',zip:'27889'},
  mock([{parno:'37013_5668-46-3822',legdecfull:'1 LOT WILLIE BLOUNT',ownname:'GODLEY DEBORAH A',siteadd:'3324 CHERRY RUN RD',cntyname:'Beaufort'}]));
t('beaufort-legal',r.found&&r.apn==='5668-46-3822'&&/NC OneMap/.test(r.source));
// Ambiguous different legals -> NOT FOUND
r=await CL.lookup({street:'7122 2nd Ave S',city:'Birmingham',state:'AL'},
  mock([{ParcelNo:'A',Legal_Desc:'LOT 6',ADDR_APR:'7122 2ND AVE S'},{ParcelNo:'B',Legal_Desc:'LOT 7',ADDR_APR:'7122 2ND AVE S'}]));
t('ambiguous-notfound',!r.found&&r.ambiguous===2);
// PI merge: county wins legal+APN TOGETHER (Brenda wrong pair regression)
let pp=PI.applyCountyLegal({legalDescription:'LOT 6 BLK 8',apn:'023456-0000'},
  {found:true,legal:'18-26 39-1S-26E ROYAL TERRACE ADDN 2 LOT 4 BLK 3',apn:'086329-0000',source:'Duval County GIS',status:'FOUND — Duval'});
t('pi-brenda-county-pair-wins',pp.legalDescription==='18-26 39-1S-26E ROYAL TERRACE ADDN 2 LOT 4 BLK 3'&&pp.apn==='086329-0000'&&pp.legalCountyVerified===true);
pp=PI.applyCountyLegal({legalDescription:'OLD',apn:null},{found:true,legal:'LOT 6 BLK 2 EAST LAKE',apn:'23 00',source:'Jefferson County AL GIS',status:'FOUND — Jefferson'});
t('pi-county-wins',pp.legalDescription==='LOT 6 BLK 2 EAST LAKE'&&pp.apn==='23 00');
// County NOT FOUND: source legal shows only as UNVERIFIED, never FOUND
pp=PI.applyCountyLegal({legalDescription:'LOT 6 BLK 8',apn:'023456-0000'},{found:false,legal:'NOT FOUND',status:'NOT FOUND in county'});
t('pi-notfound-unverified-not-found',pp.legalDescription==='LOT 6 BLK 8'&&/^UNVERIFIED/.test(pp.legalStatus)&&pp.legalCountyVerified===false);
pp=PI.applyCountyLegal({},{found:false,legal:'NOT FOUND',status:'NOT FOUND in county'});
t('pi-notfound-empty',!pp.legalDescription&&PI.legal(pp).text==='NOT FOUND');
t('pi-legal-source-shown',/Jefferson/.test(PI.legal({legalDescription:'LOT 6',legalSource:'Jefferson County AL GIS'}).status));

// DEEP AUDIT Dec 16
const duval=(legal,apn,extra)=>Object.assign({RE:apn,LEGAL1:legal,STREET_NO:'2224',ST_DIR:'W',ST_NAME:'44TH',ST_TYPE:'ST',ADDRCITY:'JACKSONVILLE',ZIPCODE:32209},extra||{});
r=await CL.lookup({street:'2224 W 44th St',city:'Jacksonville',state:'FL',zip:'32209'},
  mock([duval('ROYAL TERRACE LOT 4 BLK 3','086329 0000'),duval('WRONG LOT 6 BLK 8','086329 0000')]));
t('deep-same-apn-diff-legal-ambiguous',!r.found&&r.legal==='NOT FOUND');
r=await CL.lookup({street:'2224 W 44th St',city:'Jacksonville',state:'FL'},
  mock([duval('OTHER CITY LOT','111111 0000',{ADDRCITY:'BALDWIN',ZIPCODE:32234})]));
t('deep-wrong-city-nozip-rejected',!r.found);
r=await CL.lookup({street:'1622 S State Ave',city:'Indianapolis',state:'IN',zip:'46203'},
  mock([{STATEPARCELNUMBER:'X',LEGAL_DESCRIPTION_:'STATE LINE LOT',STNUMBER:'1622',PRE_DIR:'S',STREET_NAME:'STATE LINE',SUFFIX:'AVE',CITY:'INDIANAPOLIS',ZIPCODE:'46203'}]));
t('deep-state-vs-state-line-rejected',!r.found);
r=await CL.lookup({street:'2224 W 44th St',city:'Jacksonville',state:'FL',zip:'32209'},
  mock([duval('AVE LOT','111111 0000',{ST_TYPE:'AVE'})]));
t('deep-suffix-mismatch-rejected',!r.found);

// ELIZABETH WITT 2819 Avenue F (live Jefferson GIS Dec 17, 2026):
// Street_Name='AVENUE F', Street_Type blank, ZIP numeric 35218.
// Quoted ZIP='35218' is a GIS 400; core 'F%' matches only FAIRFAX.
const witt={ParcelNo:'30 00 01 1 032 005.000',Legal_Desc:'LOT 5 BLK 28-F 8TH ADD TO ENSLEY LAND COMPANY',
  OWNERNAME:'WITT ELIZABETH',ADDR_APR:'2819 AVENUE F',Bldg_Number:2819,Street_Name:'AVENUE F',
  Street_Type:'',Street_Dir:'',Property_City:'Birmingham',ZIP:35218,PrevParcelTotal:61000};
const fairfax={ParcelNo:'38 00 02 3 037 015.000',Legal_Desc:'LOT 13 BL 55 BESS',OWNERNAME:'MCCONNICO MARY ANN',
  ADDR_APR:'2819 FAIRFAX AVE',Bldg_Number:2819,Street_Name:'FAIRFAX',Street_Type:'AVE',
  Property_City:'Bessemer',ZIP:35020,PrevParcelTotal:87500};
// Where-aware GIS double: quoted ZIP errors like the real service.
const jeffGis=(extra)=>{let calls=0;const fn=async(url)=>{calls++;
  const where=decodeURIComponent((url.split('where=')[1]||'').split('&')[0]);
  if(/ZIP='\d+'/.test(where))return{ok:true,json:async()=>({error:{code:400,message:'Unable to complete operation.'}})};
  let feats=[];
  if(/AVENUE F/.test(where))feats=[witt].concat(extra||[]);
  else if(/Street_Name LIKE 'F%'/.test(where))feats=[fairfax];
  if(/ZIP=(\d+)/.test(where)){const z=+RegExp.$1;feats=feats.filter(a=>a.ZIP===z);}
  return{ok:true,json:async()=>({features:feats.map(a=>({attributes:a}))})};};
  fn.calls=()=>calls;return fn;};
CL.setLegalStore(()=>({get:async()=>null,setJSON:async()=>{}}));
let wheres=CL.PROVIDERS.jefferson.where(CL.parseStreet('2819 Avenue F'),{zip:'35218'});
t('elizabeth-zip-numeric-not-quoted',wheres.every(w=>!/ZIP='\d+'/.test(w))&&wheres.some(w=>/ZIP=35218/.test(w)));
t('elizabeth-avenue-letter-first',/AVENUE F/.test(wheres[0])&&wheres.some(w=>/AVENUE F/.test(w)&&!/ZIP=/.test(w)));
r=await CL.lookup({street:'2819 Avenue F',city:'Birmingham',state:'AL',zip:'35218'},jeffGis(),null);
t('elizabeth-35218-found',r.found&&r.legal==='LOT 5 BLK 28-F 8TH ADD TO ENSLEY LAND COMPANY'&&r.apn==='30 00 01 1 032 005.000'&&r.owner==='WITT ELIZABETH'&&!r.zipMismatch);
r=await CL.lookup({street:'2819 Avenue F',city:'Birmingham',state:'AL',zip:'35211'},jeffGis(),null);
t('elizabeth-stale-35211-unique-found',r.found&&r.apn==='30 00 01 1 032 005.000'&&r.zipMismatch&&r.zipMismatch.queryZip==='35211'&&r.zipMismatch.countyZip==='35218'&&/county ZIP 35218 differs/.test(r.status));
r=await CL.lookup({street:'2819 F Ave',city:'Birmingham',state:'AL',zip:'35218'},jeffGis(),null);
t('elizabeth-f-ave-form-found',r.found&&r.owner==='WITT ELIZABETH');
// Two exact-street parcels in other ZIPs -> ambiguous, never guessed
r=await CL.lookup({street:'2819 Avenue F',city:'Birmingham',state:'AL',zip:'35211'},
  jeffGis([Object.assign({},witt,{ParcelNo:'99 00 01 1 001 001.000',Legal_Desc:'OTHER LOT',ZIP:35208})]),null);
t('elizabeth-zip-mismatch-ambiguous-notfound',!r.found&&r.legal==='NOT FOUND');
// Wrong city exact street -> never accepted on ZIP mismatch
r=await CL.lookup({street:'2819 Avenue F',city:'Bessemer',state:'AL',zip:'35211'},jeffGis(),null);
t('elizabeth-wrong-city-rejected',!r.found);
// GIS error body is not retried 3x per WHERE (deterministic query error)
let errCalls=0;
r=await CL.lookup({street:'2819 Avenue F',city:'Birmingham',state:'AL',zip:'35218'},
  async()=>{errCalls++;return{ok:true,json:async()=>({error:{code:400,message:'Unable to complete operation.'}})};},null);
t('gis-error-no-retry-storm',!r.found&&errCalls===wheres.length);

console.log(`county-legal ${p}/${p+f} PASS`);process.exit(f?1:0);
})();
