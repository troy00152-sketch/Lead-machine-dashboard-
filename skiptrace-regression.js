'use strict';
const fs=require('fs'),path=require('path');
const st=require('./netlify/functions/cc-skiptrace.js');
let pass=0,fail=0;
const ok=(n,c)=>{if(c){pass++;console.log('ok -',n);}else{fail++;console.log('FAIL -',n);}};
const now='2026-12-16T00:00:00Z';
// Categories both directions
ok('verified needs owner+mobile',st.classify({type:'Mobile',ownerLink:'strong'}).category==='VERIFIED OWNER MOBILE');
ok('mobile alone not verified',st.classify({type:'Mobile',ownerLink:'none'}).category==='MOBILE — OWNER NOT CONFIRMED');
ok('weak link possible',st.classify({type:'Cell',ownerLink:'weak'}).category==='POSSIBLE OWNER MOBILE');
ok('landline',st.classify({type:'Residential',ownerLink:'strong'}).category==='LANDLINE');
ok('disconnected',st.classify({type:'Mobile',ownerLink:'strong',disconnected:true}).category==='DISCONNECTED');
ok('unknown needs review',st.classify({type:'',ownerLink:'strong'}).category==='NEEDS REVIEW');
const r=st.normalizeRecord({address:'2224 W 44th St',city:'Jacksonville',state:'FL',zip:'32209',owner:'Brenda Onfroy',parcel:'086329-0000',source:'test',
 phones:[{number:'904-555-0100',type:'Mobile'},{number:'(904) 555-0100',type:'Mobile'},{number:'904-555-0101',type:'Landline',dnc:'true'}]},now);
ok('dedupe',r.phones.length===2&&r.duplicatesRemoved===1);
ok('source/date kept',r.phones[0].source==='test'&&r.phones[0].discoveredAt===now);
ok('dnc eligibility',r.phones.find(p=>p.dnc).eligibility.includes('DO NOT CONTACT'));
const empty=st.normalizeRecord({address:'1 A St',city:'Jacksonville',state:'FL',zip:'32209',owner:'X',phones:[]},now);
ok('no match',empty.status==='NO MATCH FOUND');
const recs=[r,empty,st.normalizeRecord({address:'2 B St',city:'Birmingham',state:'AL',zip:'35206',owner:'Y',phones:[{number:'205-555-0100',type:'Mobile',ownerName:'Someone Else'}]},now)];
ok('city filter Jacksonville',st.filterRecords(recs,{city:'Jacksonville'}).length===2);
ok('city filter off',st.filterRecords(recs,{}).length===3);
ok('status filter',st.filterRecords(recs,{status:'NO MATCH FOUND'}).length===1);
ok('owner filter',st.filterRecords(recs,{owner:'brenda'}).length===1);
const s=st.stats(recs);
ok('stats $0',s.apiSpendUsd===0&&s.budgetUsd===0&&s.verified===1&&s.noMatch===1);
ok('paid source disabled',st.SOURCES.some(x=>!x.enabled&&x.cost.includes('PAID SOURCE — NOT AUTHORIZED')));
const added=st.matchCcContacts([empty],[{name:'X',address1:'1 A St',city:'Jacksonville',postalCode:'32209',phone:'904-555-0199',phoneType:'Mobile'}],now);
ok('cc contacts match adds',added===1&&empty.status==='VERIFIED OWNER MOBILE');
// Page controls present both directions
const html=fs.readFileSync(path.join(__dirname,'skiptrace.html'),'utf8');
for(const id of ['file','testMode','importBtn','matchBtn','fCity','fState','fZip','fOwner','fStatus','searchBtn','clearBtn','prog'])
  ok('control '+id,html.includes('id="'+id+'"'));
ok('test mode 1000',html.includes('slice(0,1000)'));
ok('batch resumable',html.includes('skiptrace-import-progress'));
const idx=fs.readFileSync(path.join(__dirname,'index.html'),'utf8');
ok('nav link',idx.includes('/skiptrace.html'));
// Neighbors untouched markers
ok('comps untouched marker',fs.existsSync(path.join(__dirname,'assets/property-intelligence.js')));
ok('contracts untouched marker',fs.existsSync(path.join(__dirname,'contracts.html')));

// House picture on side (Troy Dec 16)
const pic=st.normalizeRecord({address:'2224 W 44th St',city:'Jacksonville',state:'FL',zip:'32209',owner:'B',latitude:30.36,longitude:-81.68,photoUrl:'https://example.com/house.jpg',phones:[]},now);
ok('coords+photo stored',pic.latitude===30.36&&pic.longitude===-81.68&&pic.photoUrl.includes('house.jpg'));
const bad=st.normalizeRecord({address:'X',city:'Y',state:'FL',zip:'32209',owner:'B',latitude:999,longitude:999,photoUrl:'javascript:alert(1)',phones:[]},now);
ok('bogus coords/photo rejected',bad.latitude===null&&bad.photoUrl===null);
for(const m of ['cc-imagery.js','house-pic','picSlot','sellerPhotos','streetPhotos','photoList','No house picture available','Never a substitute','Latitude','PhotoUrl'])
  ok('picture marker '+m,html.includes(m));
ok('house column first',html.indexOf('<th>House</th>')<html.indexOf('<th>Property</th>'));

console.log('\n'+pass+' passed, '+fail+' failed');
process.exit(fail?1:0);
