// AI Attorney Assistant (Troy blueprint Dec 16, 2026).
// Legal RESEARCH + document-analysis assistance ONLY. Not a licensed
// attorney, no outcome guarantees, no fabricated laws/statutes/cases,
// never auto-signs or auto-sends. Citations are authoritative-source
// links with jurisdiction + date checked, or marked UNVERIFIED.
// Generated documents come only from existing Troy-approved CC
// templates / Alabama disclosures verbatim — no invented clauses.
'use strict';
const ccAuth=require('./cc-auth');
let blobs=null; try{blobs=require('@netlify/blobs');}catch(e){}
let router=null; try{router=require('./cc-model-router');}catch(e){}
const STORE='cc-attorney';
const DISCLAIMER='Research assistance only — not a licensed attorney, not legal advice, no guarantee of any legal outcome. A licensed attorney in the property state must review before you rely, sign, or send.';
const STATES={
 FL:{name:'Florida',sources:[
  {label:'Florida Statutes (official)',url:'http://www.leg.state.fl.us/statutes/'},
  {label:'Florida DBPR — Real Estate Commission',url:'https://www.myfloridalicense.com/DBPR/real-estate-commission/'},
  {label:'Florida Courts opinions',url:'https://www.floridasupremecourt.org/Opinions'}],
  topics:['Assignment of contract / equitable interest disclosure','Real estate licensing (Ch. 475)','Seller disclosure duties','Earnest money / escrow','Double closing / closing disclosure']},
 IN:{name:'Indiana',sources:[
  {label:'Indiana Code (official IGA)',url:'https://iga.in.gov/laws/'},
  {label:'Indiana Real Estate Commission (PLA)',url:'https://www.in.gov/pla/professions/real-estate-broker-and-salesperson-home/'},
  {label:'Indiana Courts opinions',url:'https://www.in.gov/courts/opinions/'}],
  topics:['Assignment restrictions','Real estate licensing','Seller disclosure (IC 32-21-5)','Earnest money','Advertising / equitable interest']},
 OH:{name:'Ohio',sources:[
  {label:'Ohio Revised Code (official)',url:'https://codes.ohio.gov/ohio-revised-code'},
  {label:'Ohio Division of Real Estate',url:'https://com.ohio.gov/divisions-and-programs/real-estate-and-professional-licensing'},
  {label:'Supreme Court of Ohio opinions',url:'https://www.supremecourt.ohio.gov/rod/docs/'}],
  topics:['Wholesaling / licensing (ORC 4735)','Assignment restrictions','Seller disclosure (ORC 5302.30)','Earnest money','Consumer protection']},
 CT:{name:'Connecticut',sources:[
  {label:'Connecticut General Statutes (official CGA)',url:'https://www.cga.ct.gov/current/pub/titles.htm'},
  {label:'CT Dept. of Consumer Protection — Real Estate',url:'https://portal.ct.gov/DCP/License-Services-Division/Real-Estate-Licensing'},
  {label:'Connecticut Judicial Branch opinions',url:'https://www.jud.ct.gov/external/supapp/'}],
  topics:['Real estate licensing','Assignment restrictions','Seller disclosure','Earnest money','Advertising rules']},
 AL:{name:'Alabama',sources:[
  {label:'Code of Alabama (official Legislature)',url:'https://law.justia.com/codes/alabama/'},
  {label:'Alabama Real Estate Commission',url:'https://arec.alabama.gov/'}],
  topics:['Act 2023-201 wholesaling disclosures (Troy verbatim language in CC templates)','Assignment restrictions','Licensing']},
};
// Nationwide (Troy Dec 19 2026): all 50 states selectable. FL/IN/OH/CT/AL
// above are the verified detailed entries. The other 45 carry official
// state legislature/statute portals only and are marked RESEARCH NEEDED
// for wholesaling specifics — never cross-apply another state's law.
const REST=[
['AK','Alaska','https://www.akleg.gov/basis/statutes.asp'],['AZ','Arizona','https://www.azleg.gov/arsDetail/'],
['AR','Arkansas','https://www.arkleg.state.ar.us/'],['CA','California','https://leginfo.legislature.ca.gov/'],
['CO','Colorado','https://leg.colorado.gov/'],['DE','Delaware','https://delcode.delaware.gov/'],
['GA','Georgia','https://www.legis.ga.gov/'],['HI','Hawaii','https://www.capitol.hawaii.gov/'],
['ID','Idaho','https://legislature.idaho.gov/statutesrules/'],['IL','Illinois','https://www.ilga.gov/legislation/ilcs/ilcs.asp'],
['IA','Iowa','https://www.legis.iowa.gov/law'],['KS','Kansas','https://www.kslegislature.org/li/b2025_26/statute/'],
['KY','Kentucky','https://apps.legislature.ky.gov/law/statutes/'],['LA','Louisiana','https://www.legis.la.gov/legis/Laws.aspx'],
['ME','Maine','https://legislature.maine.gov/statutes/'],['MD','Maryland','https://mgaleg.maryland.gov/mgawebsite/Laws/Statutes'],
['MA','Massachusetts','https://malegislature.gov/Laws/GeneralLaws'],['MI','Michigan','https://www.legislature.mi.gov/Laws/ChapterIndex'],
['MN','Minnesota','https://www.revisor.mn.gov/statutes/'],['MS','Mississippi','https://www.legislature.ms.gov/legislation/statutes/'],
['MO','Missouri','https://revisor.mo.gov/main/Home.aspx'],['MT','Montana','https://leg.mt.gov/bills/mca/'],
['NE','Nebraska','https://nebraskalegislature.gov/laws/laws.php'],['NV','Nevada','https://www.leg.state.nv.us/Law1.cfm'],
['NH','New Hampshire','https://www.nh.gov/nhinfo/statutes.html'],['NJ','New Jersey','https://www.njleg.state.nj.us/statutes'],
['NM','New Mexico','https://www.nmlegis.gov/Legislation/Law'],['NY','New York','https://www.nysenate.gov/legislation/laws'],
['NC','North Carolina','https://www.ncleg.gov/Laws/GeneralStatutes'],['ND','North Dakota','https://www.ndlegis.gov/cencode/'],
['OK','Oklahoma','https://www.oklegislature.gov/'],['OR','Oregon','https://www.oregonlegislature.gov/bills_laws'],
['PA','Pennsylvania','https://www.legis.state.pa.us/cfdocs/legis/LI/cons_index.cfm'],['RI','Rhode Island','https://www.rilegislature.gov/Statutes/'],
['SC','South Carolina','https://www.scstatehouse.gov/code/statmast.php'],['SD','South Dakota','https://sdlegislature.gov/Statutes'],
['TN','Tennessee','https://www.capitol.tn.gov/legislation/publications.html'],['TX','Texas','https://statutes.capitol.texas.gov/'],
['UT','Utah','https://le.utah.gov/xcode/code.html'],['VT','Vermont','https://legislature.vermont.gov/statutes/'],
['VA','Virginia','https://law.lis.virginia.gov/vacode'],['WA','Washington','https://app.leg.wa.gov/rcw/'],
['WV','West Virginia','https://www.wvlegislature.gov/WVCODE/code.cfm'],['WI','Wisconsin','https://docs.legis.wisconsin.gov/statutes/statutes'],
['WY','Wyoming','https://www.wyoleg.gov/statutes']];
for(const [code,name,url] of REST){if(!STATES[code])STATES[code]={name,verified:false,
 sources:[{label:name+' statutes / legislature (official)',url}],
 topics:['RESEARCH NEEDED — '+name+' wholesaling/assignment/licensing specifics not yet verified in CC. Read official source above; licensed '+name+' attorney confirms before relying. Never cross-apply another state.','Assignment restrictions','Real estate licensing','Seller disclosure duties','Earnest money / escrow','Advertising / equitable interest']};}
for(const k of ['FL','IN','OH','CT','AL'])STATES[k].verified=true;
const COMPLIANCE=['Marketing property vs equitable interest — never market a property you do not own/contract','Assignment restrictions in the underlying contract','Required seller/buyer disclosures for the property state','Licensing requirements — wholesaling activity vs brokerage','Double closing rules + closing disclosure','Earnest money amount, holder, deadline, refund terms','Seller + buyer contract completeness (legal description, price, dates)','Advertising rules — no misleading ownership claims','Consumer protection / solicitation rules','State-specific transaction requirements — never cross-apply another state'];
const SECTIONS12=['Legal Command Dashboard','Ask Legal AI','Contract Analyzer','Contract Generator','National Law Research','Wholesaling Compliance','Legal Risk Center','Legal Updates','Attorney Review Center','Legal Document Vault','Legal Reports','System Settings'];
const STRUCTURES=['Assignment of purchase contract','Double closing','Marketing equitable interest','Cash purchase / resale','Seller finance / subject-to (attorney review)'];
const TEMPLATES=[
 {name:'Purchase agreements (state templates)',where:'/contracts.html',status:'Existing Troy-approved CC templates — big bold numbered look, approved Dec 15 2026'},
 {name:'Assignment agreement',where:'/contracts.html',status:'Existing Troy-approved CC template — total price only, $749 admin line, no seller name to buyer'},
 {name:'Price addendum',where:'/contracts.html',status:'Existing CC addendum send panel — email or text, legal rendered'},
 {name:'Letters of intent',where:'/conversations.html',status:'Existing in-thread LOI flow — Troy sees exact text + go before send'},
 {name:'Alabama disclosures (Act 2023-201)',where:'/contracts.html',status:'Troy verbatim language — formatting only, never rewritten'},
 {name:'Seller / buyer disclosures, notices, closing instructions',where:null,status:'NO attorney-reviewed template on file — ATTORNEY REVIEW REQUIRED before generation. Not invented here.'}];
const CHECKS=[
 {id:'emd',label:'Earnest money provision',re:/earnest money|emd|deposit/i,risk:'MEDIUM',missing:'No earnest money amount/holder/deadline found — flag for attorney review.'},
 {id:'closing',label:'Closing deadline',re:/closing date|close on or before|closing shall/i,risk:'HIGH',missing:'No closing deadline found.'},
 {id:'inspection',label:'Inspection contingency',re:/inspection|due diligence/i,risk:'MEDIUM',missing:'No inspection/due-diligence contingency found.'},
 {id:'termination',label:'Termination provision',re:/terminat|cancel/i,risk:'MEDIUM',missing:'No termination provision found.'},
 {id:'assignment',label:'Assignment rights/restrictions',re:/assign/i,risk:'HIGH',missing:'No assignment language found — wholesaling assignment may be restricted by default law/contract silence. Attorney review.'},
 {id:'disclosure',label:'Seller disclosures',re:/disclos/i,risk:'MEDIUM',missing:'No disclosure language found.'},
 {id:'legal',label:'Legal description / parcel',re:/legal description|parcel|apn|lot \d/i,risk:'HIGH',missing:'No legal description/parcel found — Troy hard lock: no contract out without it rendered.'},
 {id:'price',label:'Purchase price',re:/purchase price|total price|\$\s?[\d,]{4,}/i,risk:'HIGH',missing:'No clear purchase price found.'},
 {id:'as_is',label:'As-is condition',re:/as[- ]is/i,risk:'LOW',missing:'No as-is language found.'},
 {id:'default',label:'Default / remedies',re:/default|remed|liquidated/i,risk:'MEDIUM',missing:'No default/remedies language found.'}];
function snippet(text,re){const m=text.match(re);if(!m)return null;const i=m.index;return text.slice(Math.max(0,i-90),i+180).replace(/\s+/g,' ').trim();}
const DOC_TYPES={purchase:'Purchase agreement',addendum:'Addendum / amendment',assignment:'Assignment agreement'};
// Document type drives which provisions are REQUIRED in THIS document.
// An addendum inherits EMD/inspection/termination/disclosure/default from
// the original agreement it amends — flagging those missing in the
// addendum itself was a false ATTORNEY REVIEW alarm (Brenda $37K addendum,
// Dec 16 2026). An assignment is as-is with no seller disclosure and a
// non-refundable EMD (with title/default exception) as INTENDED terms.
function detectDocType(text){
  const t=String(text||'');let add=0,asg=0,pur=0;
  if(/\b(addendum|amendment)\b/i.test(t))add+=3;
  if(/original (purchase )?(agreement|contract)/i.test(t))add+=2;
  if(/all other terms[^.]{0,80}(unchanged|remain|in full force)/i.test(t))add+=3;
  if(/hereby amended|is amended (to|as follows)|amended (purchase )?price/i.test(t))add+=2;
  if(/assignment (agreement|of contract)/i.test(t))asg+=4;
  if(/\bassignor\b/i.test(t)&&/\bassignee\b/i.test(t))asg+=3;
  if(/assigns? (all )?(of )?(its|his|her|their)? ?(right,? title|interest) in/i.test(t))asg+=2;
  if(/purchase (and sale )?agreement|contract for sale/i.test(t))pur+=3;
  if(/\bseller\b/i.test(t)&&/\bbuyer\b/i.test(t))pur+=1;
  if(add>=3&&add>=asg)return 'addendum';
  if(asg>=4&&asg>add)return 'assignment';
  return 'purchase';}
const ADDENDUM_CHECKS=[
 {id:'price',label:'Amended purchase price',re:/amended (purchase )?price|purchase price|total price|\$\s?[\d,]{4,}/i,risk:'HIGH',missing:'No amended price found in the addendum.'},
 {id:'legal',label:'Legal description / parcel (APN)',re:/legal description|parcel|apn|lot \d/i,risk:'HIGH',missing:'No legal description/APN in the addendum — Troy hard lock: no contract out without it rendered.'},
 {id:'closing',label:'Closing deadline',re:/closing date|close on or before|closing shall|closing[^.]{0,60}(unchanged|original)/i,risk:'MEDIUM',missing:'No closing deadline (or unchanged-closing reference) found in the addendum.'},
 {id:'unchanged',label:'Unchanged-terms / original-agreement reference',re:/all other terms[^.]{0,80}(unchanged|remain|in full force)|original (purchase )?(agreement|contract)[^.]{0,80}(unchanged|remains|ratified|in full force)|no other (changes|terms)/i,risk:'HIGH',missing:'No unchanged-terms reference — addendum must state all other original terms remain unchanged, or every original provision is in doubt.'}];
const ASSIGNMENT_CHECKS=[
 {id:'parties',label:'Assignor / assignee',re:/assignor[\s\S]{0,400}assignee|assignee[\s\S]{0,400}assignor/i,risk:'HIGH',missing:'Assignor/assignee not both identified.'},
 {id:'legal',label:'Legal description / parcel (APN)',re:/legal description|parcel|apn|lot \d/i,risk:'HIGH',missing:'No legal description/APN — Troy hard lock.'},
 {id:'price',label:'Total price to assignee',re:/total price|purchase price|assignment (fee|price)|\$\s?[\d,]{4,}/i,risk:'HIGH',missing:'No total price found.'},
 {id:'emd',label:'Earnest money amount / holder / deadline',re:/earnest money|emd/i,risk:'MEDIUM',missing:'No earnest money provision found.'},
 {id:'closing',label:'Closing deadline',re:/closing date|close on or before|closing shall/i,risk:'HIGH',missing:'No closing deadline found.'},
 {id:'assignment',label:'Assignment of interest language',re:/assigns?|assignment/i,risk:'HIGH',missing:'No assignment-of-interest language found.'},
 {id:'as_is',label:'As-is condition',re:/as[- ]is/i,risk:'MEDIUM',missing:'No as-is language — buyer may expect representations/disclosures.'},
 {id:'default',label:'Default / remedies',re:/default|remed|liquidated/i,risk:'MEDIUM',missing:'No default/remedies language found.'}];
function reviewContract(text,state,docType){
  const t=String(text||'');const findings=[];let score=0;
  const selected=DOC_TYPES[String(docType||'').toLowerCase()]?String(docType).toLowerCase():null;
  const type=selected||detectDocType(t);
  const checks=type==='addendum'?ADDENDUM_CHECKS:type==='assignment'?ASSIGNMENT_CHECKS:CHECKS;
  for(const c of checks){const s=snippet(t,c.re);
    if(s)findings.push({id:c.id,label:c.label,found:true,status:'found',language:s,risk:'LOW',note:'Provision present — verify terms match the deal.'});
    else{findings.push({id:c.id,label:c.label,found:false,status:'missing',language:null,risk:c.risk,note:c.missing});score+=c.risk==='HIGH'?3:c.risk==='MEDIUM'?2:1;}}
  if(type==='addendum'){
    findings.push({id:'inherited',label:'EMD / inspection / termination / disclosure / as-is / default',found:true,status:'in-original',language:snippet(t,/all other terms|original (purchase )?(agreement|contract)/i),risk:'LOW',
      note:'IN ORIGINAL AGREEMENT — inherited by the unchanged-terms reference, not required to repeat in the addendum. Verify the original agreement actually contains them.'});}
  if(type==='assignment'){
    const disc=snippet(t,/disclos/i),asis=/as[- ]is|no representations/i.test(t);
    if(disc)findings.push({id:'disclosure',label:'Seller disclosures',found:true,status:'found',language:disc,risk:'LOW',note:'Disclosure language present — verify terms match the deal.'});
    else if(asis)findings.push({id:'disclosure',label:'Seller disclosures',found:true,status:'intended',language:snippet(t,/as[- ]is|no representations/i),risk:'LOW',
      note:'INTENDED TERM — assignment is as-is / no representations, no seller disclosure. Confirm buyer understands no disclosure is being made.'});
    else{findings.push({id:'disclosure',label:'Seller disclosures',found:false,status:'missing',language:null,risk:'MEDIUM',note:'No disclosure AND no as-is/no-representations language — buyer expectation gap. Attorney review.'});score+=2;}}
  const unusual=[];
  if(/non-refundable/i.test(t)){
    const exc=snippet(t,/except[^.]{0,120}(title|seller[^.]{0,40}default|owner[^.]{0,40}default)|refund[^.]{0,80}if[^.]{0,80}(title|default)/i);
    if(exc)unusual.push({label:'Non-refundable EMD — INTENDED TERM with exception',language:snippet(t,/non-refundable/i)+' … Exception: '+exc,risk:'LOW',
      note:'Non-refundable except seller title failure / owner default, as written. Confirm buyer accepts before signing.'});
    else{unusual.push({label:'Non-refundable money language — NO exception found',language:snippet(t,/non-refundable/i),risk:'MEDIUM',
      note:'No title/default refund exception found near the non-refundable language — attorney review.'});score+=2;}}
  if(/may not assign|assignment prohibited|not assignable/i.test(t)){
    if(type==='assignment')unusual.push({label:'Further-assignment restriction (intended term — confirm)',language:snippet(t,/may not assign|assignment prohibited|not assignable/i),risk:'LOW',
      note:'Assignment document restricting FURTHER assignment — confirm that is intended, not a bar on this assignment.'});
    else{unusual.push({label:'Assignment PROHIBITED language',language:snippet(t,/may not assign|assignment prohibited|not assignable/i),risk:'HIGH'});score+=3;}}
  if(/time is of the essence/i.test(t)){unusual.push({label:'Time-of-essence deadline',language:snippet(t,/time is of the essence/i),risk:'MEDIUM'});score+=2;}
  if(/waiv/i.test(t)){unusual.push({label:'Waiver language',language:snippet(t,/waiv/i),risk:'MEDIUM'});score+=2;}
  const level=!t.trim()?'ATTORNEY REVIEW REQUIRED':score>=7?'ATTORNEY REVIEW REQUIRED':score>=4?'HIGH RISK':score>=2?'MEDIUM RISK':'LOW RISK';
  const dates=[...t.matchAll(/\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.?\s+\d{1,2},?\s+\d{4}\b|\b\d{1,2}\/\d{1,2}\/\d{2,4}\b/g)].slice(0,20).map(m=>m[0]);
  const money=[...t.matchAll(/\$\s?[\d,]+(?:\.\d{2})?/g)].slice(0,20).map(m=>m[0]);
  const missing=findings.filter(f=>!f.found);
  return {executiveSummary:DOC_TYPES[type]+' scan: '+findings.filter(f=>f.found).length+' provisions found, '+missing.length+' missing/flagged, '+unusual.length+' unusual-language flags. Presence is not enforceability; this is not a validity opinion.',
    importantDates:dates,financialExposure:money,
    buyerObligations:findings.filter(f=>/earnest|closing|price|inspection/i.test(f.label)).map(f=>f.label+': '+(f.found?'present — verify exact terms':'MISSING/flagged')),
    sellerObligations:findings.filter(f=>/disclos|legal|closing/i.test(f.label)).map(f=>f.label+': '+(f.found?'present — verify exact terms':'MISSING/flagged')),
    unfavorable:unusual,missingProvisions:missing,conflictingLanguage:/not assignable|may not assign/i.test(t)&&/assign/i.test(t)?['Assignment language and an assignment restriction both appear — attorney must reconcile which controls.']:[],
    complianceConcerns:missing.map(f=>f.label+' — '+(f.note||'attorney review')),
    attorneyQuestions:missing.map(f=>'Confirm: '+f.label.toLowerCase()+' requirement and cure language.').concat(unusual.map(u=>'Review unusual language: '+u.label)),
    state:state||null,docType:type,docTypeLabel:DOC_TYPES[type],docTypeSource:selected?'selected':'auto-detected',level,score,findings,unusual,disclaimer:DISCLAIMER,
    note:'Deterministic '+DOC_TYPES[type].toLowerCase()+' scan of the exact uploaded text. Presence ≠ enforceable. Missing/unusual = attorney review, not a legal conclusion.'};}
function makeStore(event){if(!blobs)throw new Error('@netlify/blobs unavailable');try{if(blobs.connectLambda)blobs.connectLambda(event);}catch(e){}return blobs.getStore(STORE);}
async function readJson(s,k){try{const v=await s.get(k,{type:'json'});return v&&typeof v==='object'?v:null;}catch(e){return null;}}
exports.handler=async(event)=>{
  const headers={'Content-Type':'application/json','Cache-Control':'no-store'};
  const json=(c,o)=>({statusCode:c,headers,body:JSON.stringify(o)});
  if(!ccAuth.isAdmin(event))return json(401,{error:'Not signed in.'});
  const q=event.queryStringParameters||{};const action=q.action||'home';const now=new Date().toISOString();
  try{
    if(action==='home')return json(200,{disclaimer:DISCLAIMER,states:Object.keys(STATES),compliance:COMPLIANCE,templates:TEMPLATES,
      sections:SECTIONS12,structures:STRUCTURES,verifiedStates:Object.keys(STATES).filter(k=>STATES[k].verified),stateCount:Object.keys(STATES).length,updates:[{title:'No live law-monitoring feed configured',detail:'No paid feed activated. Check official state sources in National Law Research; changes flag templates for attorney review — never silently rewrite approved templates.',attorneyReview:true}],qc:{verified:['All 50 states selectable','FL/IN/OH/CT/AL detailed official sources','Contract scan exact-language flags','No auto-sign / no auto-send'],failed:[],unresolved:['45 states wholesaling specifics RESEARCH NEEDED','PDF/DOCX/image OCR extraction not built — paste exact text','No attorney-approved template registry beyond existing CC templates','Live legislative monitoring feed not configured']}});
    if(action==='research'){const st=STATES[String(q.state||'').toUpperCase()];
      if(!st)return json(400,{error:'Pick a state (all 50 available). Never cross-apply another state.'});
      return json(200,{state:q.state.toUpperCase(),name:st.name,sources:st.sources,topics:st.topics,dateChecked:now.slice(0,10),disclaimer:DISCLAIMER,
        verified:!!st.verified,note:st.verified?'Authoritative source links for research. Specific statute conclusions require reading the source / attorney review — unverified until then.':'RESEARCH NEEDED — official '+st.name+' source linked, wholesaling specifics not yet verified in CC. Licensed '+st.name+' attorney review required; never cross-apply another state.'});}
    if(action==='review'&&event.httpMethod==='POST'){const b=JSON.parse(event.body||'{}');
      return json(200,reviewContract(b.text,b.state,b.docType));}
    if(action==='ask'&&event.httpMethod==='POST'){const b=JSON.parse(event.body||'{}');
      const st=String(b.state||'').toUpperCase();if(!STATES[st])return json(400,{error:'State required (all 50 available) — law is state-specific, never cross-applied.'});
      if(!router)return json(200,{answer:'AI engine unavailable. Use State Legal Research sources.',unverified:true,disclaimer:DISCLAIMER});
      const sys=(STATES[st].verified?'':'RESEARCH NEEDED for '+STATES[st].name+': wholesaling specifics are NOT verified in CC — say UNVERIFIED for any specific statute/rule, do not state it as settled law, and direct to the official source + licensed attorney. ')+'You are a real-estate legal RESEARCH assistant inside Command Center. You are NOT a licensed attorney. No legal advice, no outcome guarantees. Jurisdiction: '+STATES[st].name+' ONLY — never apply another state law. Never fabricate statutes, cases, or citations. If unsure, say UNVERIFIED and point to official sources: '+STATES[st].sources.map(s=>s.label+' '+s.url).join('; ')+'. Flag when a licensed '+STATES[st].name+' attorney is required. Wholesaling/assignments/double closings context.';
      const r=await router.complete({job:'dashboard-assist',maxTokens:900,messages:[{role:'system',content:sys},{role:'user',content:String(b.question||'').slice(0,4000)}]});
      const text=r&&r.ok?(r.text||r.content||''):null;
      return json(200,{answer:text||'AI engine did not return an answer — treat as UNVERIFIED, use official sources below.',unverified:!text,
        jurisdiction:STATES[st].name,verified:!!STATES[st].verified,dateChecked:now.slice(0,10),sources:STATES[st].sources,disclaimer:DISCLAIMER});}
    if(action==='compliance'){const st=STATES[String(q.state||'').toUpperCase()];if(!st)return json(400,{error:'Pick a state — compliance is state-specific.'});
      return json(200,{state:q.state.toUpperCase(),name:st.name,verified:!!st.verified,structure:q.structure||STRUCTURES[0],checklist:COMPLIANCE.concat(st.verified?[]:['RESEARCH NEEDED: '+st.name+' wholesaling specifics unverified — licensed attorney review required before proceeding']),sources:st.sources,dateChecked:now.slice(0,10),disclaimer:DISCLAIMER});}
    if(action==='generate'&&event.httpMethod==='POST'){const b=JSON.parse(event.body||'{}');const t=TEMPLATES.find(x=>x.name===b.template)||TEMPLATES[0];
      return json(200,{draft:'DRAFT — NOT ATTORNEY-APPROVED\nTemplate: '+t.name+'\nState: '+(b.state||'REQUIRED')+'\nStatus: '+t.status+'\nAttorney approval: NOT attorney-approved unless a licensed attorney records approval in Attorney Review Center.\nRequired fields / deal notes:\n'+String(b.fields||'').slice(0,4000)+'\n\nGenerate the operative document only from the existing Command Center template'+(t.where?' at '+t.where:'')+'. Do not auto-sign, execute, or send.',template:t,disclaimer:DISCLAIMER});}
    const s=makeStore(event);
    if(action==='library'){const idx=(await readJson(s,'index'))||{docs:[]};return json(200,{docs:idx.docs,disclaimer:DISCLAIMER});}
    if(action==='save-doc'&&event.httpMethod==='POST'){const b=JSON.parse(event.body||'{}');
      const idx=(await readJson(s,'index'))||{docs:[]};
      const doc={id:'doc'+Date.now().toString(36),property:String(b.property||'').slice(0,200),type:String(b.type||'Contract').slice(0,80),
        state:String(b.state||'').toUpperCase().slice(0,2),uploadedAt:now,reviewStatus:b.reviewStatus||'Not reviewed',
        version:(idx.docs.filter(d=>d.property===b.property&&d.type===b.type).length+1),
        attorneyApproval:'NOT attorney-approved — review required',risk:b.risk||null,
        text:String(b.text||'').slice(0,200000)};
      idx.docs.unshift(doc);await s.setJSON('index',idx);
      return json(200,{saved:{...doc,text:undefined},note:'Stored in Command Center only. Never auto-signed or auto-sent.'});}
    return json(400,{error:'unknown action'});
  }catch(e){return json(500,{error:'AI Attorney module: '+e.message});}
};
module.exports={reviewContract,detectDocType,DOC_TYPES,STATES,COMPLIANCE,TEMPLATES,SECTIONS12,STRUCTURES,DISCLAIMER,handler:exports.handler};
