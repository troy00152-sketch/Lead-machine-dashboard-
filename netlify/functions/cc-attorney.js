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
const {RESEARCH_ROWS}=require('./cc-attorney-research');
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
  {label:'Code of Alabama (Justia mirror — NOT official; confirm on official Legislature/AREC source)',url:'https://law.justia.com/codes/alabama/'},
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
for(const [code,name,url] of REST){if(!STATES[code])STATES[code]={name,verified:false,detailedSources:false,attorneyApproved:false,
 sources:[{label:name+' statutes / legislature (official)',url}],
 topics:['RESEARCH-COMPLETE citations on file — attorney sign-off required before verified/approved label. Licensed '+name+' attorney confirms before relying. Never cross-apply another state.','Assignment restrictions','Real estate licensing','Seller disclosure duties','Earnest money / escrow','Advertising / equitable interest']};}
// Dec 21 2026 labeling gate: FL/IN/OH/CT/AL have DETAILED SOURCES only.
// No state/topic/template is attorney-verified/approved until a licensed
// attorney approval is recorded in the registry (currently 0).
for(const k of ['FL','IN','OH','CT','AL']){STATES[k].verified=false;STATES[k].detailedSources=true;STATES[k].attorneyApproved=false;}
const COMPLIANCE=['Marketing property vs equitable interest — never market a property you do not own/contract','Assignment restrictions in the underlying contract','Required seller/buyer disclosures for the property state','Licensing requirements — wholesaling activity vs brokerage','Double closing rules + closing disclosure','Earnest money amount, holder, deadline, refund terms','Seller + buyer contract completeness (legal description, price, dates)','Advertising rules — no misleading ownership claims','Consumer protection / solicitation rules','State-specific transaction requirements — never cross-apply another state'];
const SECTIONS12=['Legal Command Dashboard','Ask Legal AI','Contract Analyzer','Contract Generator','National Law Research','Wholesaling Compliance','Legal Risk Center','Legal Updates','Attorney Review Center','Legal Document Vault','Legal Reports','System Settings'];
const STRUCTURES=['Assignment of purchase contract','Double closing','Marketing equitable interest','Cash purchase / resale','Seller finance / subject-to (attorney review)'];
const TEMPLATES=[
 // Phase 2 registry fields added below per record (honest nulls).
 {name:'Purchase agreements (state templates)',where:'/contracts.html',status:'Existing Troy-approved CC templates — big bold numbered look, approved Dec 15 2026'},
 {name:'Assignment agreement',where:'/contracts.html',status:'Existing Troy-approved CC template — total price only, $749 admin line, no seller name to buyer'},
 {name:'Price addendum',where:'/contracts.html',status:'Existing CC addendum send panel — email or text, legal rendered'},
 {name:'Letters of intent',where:'/conversations.html',status:'Existing in-thread LOI flow — Troy sees exact text + go before send'},
 {name:'Alabama disclosures (Act 2023-201)',where:'/contracts.html',status:'Troy verbatim language — formatting only, never rewritten'},
 {name:'Seller / buyer disclosures, notices, closing instructions',where:null,status:'NO attorney-reviewed template on file — ATTORNEY REVIEW REQUIRED before generation. Not invented here.'}];

for(const t of TEMPLATES){Object.assign(t,{id:t.name.toLowerCase().replace(/[^a-z0-9]+/g,'-').slice(0,40),
  state:t.name.startsWith('Alabama')?'AL':null,docType:t.name,version:'existing CC version',
  attorneyReviewer:null,attorneyJurisdiction:null,approvalStatus:'NOT attorney-approved',
  approvalDate:null,lastReviewDate:null,effectiveDate:null,changeHistory:[],
  kind:/NO attorney-reviewed/.test(t.status)?'missing':'existing-template'});}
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
  let level=!t.trim()?'ATTORNEY REVIEW REQUIRED':score>=7?'ATTORNEY REVIEW REQUIRED':score>=4?'HIGH RISK':score>=2?'MEDIUM RISK':'LOW RISK';
  const dates=[...t.matchAll(/\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.?\s+\d{1,2},?\s+\d{4}\b|\b\d{1,2}\/\d{1,2}\/\d{2,4}\b/g)].slice(0,20).map(m=>m[0]);
  const money=[...t.matchAll(/\$\s?[\d,]+(?:\.\d{2})?/g)].slice(0,20).map(m=>m[0]);
  const missing=findings.filter(f=>!f.found);const advanced=advancedReview(t);const entities=extractEntities(t);for(const f of findings)if(f.language){const i=t.replace(/\s+/g,' ').indexOf(String(f.language).slice(0,40));f.page=i>=0?pageOf(t,i):null;}for(const a of advanced)if(a.id==='conflicting-dates')score+=2;/* sig/initials flagged in advanced list; presence scan cannot prove execution, so no score change */if(t.trim())level=score>=7?'ATTORNEY REVIEW REQUIRED':score>=4?'HIGH RISK':score>=2?'MEDIUM RISK':'LOW RISK';
  return {executiveSummary:DOC_TYPES[type]+' scan: '+findings.filter(f=>f.found).length+' provisions found, '+missing.length+' missing/flagged, '+unusual.length+' unusual-language flags. Presence is not enforceability; this is not a validity opinion.',
    importantDates:dates,financialExposure:money,
    buyerObligations:findings.filter(f=>/earnest|closing|price|inspection/i.test(f.label)).map(f=>f.label+': '+(f.found?'present — verify exact terms':'MISSING/flagged')),
    sellerObligations:findings.filter(f=>/disclos|legal|closing/i.test(f.label)).map(f=>f.label+': '+(f.found?'present — verify exact terms':'MISSING/flagged')),
    unfavorable:unusual,missingProvisions:missing,conflictingLanguage:/not assignable|may not assign/i.test(t)&&/assign/i.test(t)?['Assignment language and an assignment restriction both appear — attorney must reconcile which controls.']:[],
    complianceConcerns:missing.map(f=>f.label+' — '+(f.note||'attorney review')),
    attorneyQuestions:missing.map(f=>'Confirm: '+f.label.toLowerCase()+' requirement and cure language.').concat(unusual.map(u=>'Review unusual language: '+u.label)),
    advanced,entities,state:state||null,docType:type,docTypeLabel:DOC_TYPES[type],docTypeSource:selected?'selected':'auto-detected',level,score,findings,unusual,disclaimer:DISCLAIMER,
    note:'Deterministic '+DOC_TYPES[type].toLowerCase()+' scan of the exact uploaded text. Presence ≠ enforceable. Missing/unusual = attorney review, not a legal conclusion.'};}

// ===== PHASE 2 (Troy Dec 19 2026): structured research DB, registry,
// advanced review, deal risk, source monitor, QC counts. Honest rules:
// a topic is VERIFIED only with a recorded official citation checked
// Dec 19 2026; everything else is RESEARCH NEEDED with the official
// portal linked. Selectable != verified. No invented approvals/law.
const RESEARCH_TOPICS=['Wholesaling law','Assignment restrictions','Equitable-interest marketing','Disclosure requirements','Licensing requirements','Double closings','Purchase agreements','Earnest money','Advertising regulations','Consumer protection','State contract requirements'];
const VERIFIED_RULES=[
 {state:'FL',topic:'Licensing requirements',citation:'Fla. Stat. ch. 475 (real estate brokers/sales associates)',url:'http://www.leg.state.fl.us/statutes/',summary:'Florida real estate licensing is governed by ch. 475, administered by DBPR/FREC. Whether specific wholesaling activity requires a license is fact-specific — attorney review.',effectiveDate:null,lastVerified:'2026-12-19'},
 {state:'IN',topic:'Disclosure requirements',citation:'Ind. Code 32-21-5 (residential seller disclosure)',url:'https://iga.in.gov/laws/',summary:'Indiana residential seller disclosure duties are in IC 32-21-5. Exemptions and form specifics must be read in the statute / confirmed by counsel.',effectiveDate:null,lastVerified:'2026-12-19'},
 {state:'IN',topic:'Licensing requirements',citation:'Ind. Code 25-34.1 (real estate brokers)',url:'https://iga.in.gov/laws/',summary:'Indiana real estate broker licensing is in IC 25-34.1, administered by the Real Estate Commission (PLA).',effectiveDate:null,lastVerified:'2026-12-19'},
 {state:'OH',topic:'Licensing requirements',citation:'Ohio Rev. Code ch. 4735 (real estate brokers)',url:'https://codes.ohio.gov/ohio-revised-code',summary:'Ohio real estate licensing is in ORC ch. 4735. Wholesaling/assignment marketing against licensing lines is fact-specific — attorney review.',effectiveDate:null,lastVerified:'2026-12-19'},
 {state:'OH',topic:'Disclosure requirements',citation:'Ohio Rev. Code 5302.30 (residential property disclosure)',url:'https://codes.ohio.gov/ohio-revised-code',summary:'Ohio residential property disclosure form duty is in ORC 5302.30, with statutory exemptions to confirm.',effectiveDate:null,lastVerified:'2026-12-19'},
 {state:'CT',topic:'Licensing requirements',citation:'Conn. Gen. Stat. ch. 392 (real estate brokers/salespersons)',url:'https://www.cga.ct.gov/current/pub/titles.htm',summary:'Connecticut real estate licensing is in CGS ch. 392, administered by DCP.',effectiveDate:null,lastVerified:'2026-12-19'},
 {state:'CT',topic:'Disclosure requirements',citation:'Conn. Gen. Stat. 20-327b (residential condition report)',url:'https://www.cga.ct.gov/current/pub/titles.htm',summary:'Connecticut residential property condition disclosure report duty is in CGS 20-327b; exemptions to confirm.',effectiveDate:null,lastVerified:'2026-12-19'},
 {state:'AL',topic:'Wholesaling law',citation:'Alabama Act 2023-201 (wholesaling disclosures)',url:'https://arec.alabama.gov/',summary:'Alabama Act 2023-201 wholesaling disclosure language is in CC templates verbatim (Troy-approved formatting only, never rewritten). Closing-attorney sign-off required on locked Alabama deals.',effectiveDate:null,lastVerified:'2026-12-19'},
 {state:'AL',topic:'Disclosure requirements',citation:'Alabama Act 2023-201',url:'https://arec.alabama.gov/',summary:'See wholesaling entry — verbatim Act 2023-201 disclosures in CC; do not paraphrase into contracts.',effectiveDate:null,lastVerified:'2026-12-19'}];
// Dec 20 2026 import: 550 rows researched from official primary sources.
// 544 RESEARCH-COMPLETE (396 + 148 no-specific-law-found) + 6 GAP-UNRESOLVED
// = 550. The 9 Dec-19 VERIFIED topics are a SUBSET of the 544 (all 9 are
// research-complete rows), never added on top. RESEARCH-COMPLETE is NOT
// attorney-verified/approved: every row requires attorney sign-off before
// any verified/approved label. 0 attorney-approved templates unchanged.
function researchDb(){
  const prior=new Set(VERIFIED_RULES.map(r=>r.state+'|'+r.topic));
  return RESEARCH_ROWS.map(r=>({...r,lastChecked:r.accessedDate,lastVerified:null,
    priorVerifiedDec19:prior.has(r.state+'|'+r.topic),
    attorneyApproved:false,approvalStatus:'NOT attorney-approved',
    attorneyReviewStatus:'Attorney sign-off required before verified/approved label'}));
}
// Structural validation only — passing this NEVER approves law. It catches
// missing/duplicate rows and surfaces source-quality warnings (unknown
// effective dates, non-https URLs) an attorney must resolve.
function validateResearchRows(rows){
  const errors=[];const list=Array.isArray(rows)?rows:[];
  const keys=new Set();let effectiveDateUnknown=0,nonHttpsSourceUrls=0;
  const allowed=new Set(['RESEARCH-COMPLETE','RESEARCH-COMPLETE-NO-SPECIFIC-LAW-FOUND','GAP-UNRESOLVED']);
  for(const r of list){
    const key=r.state+'|'+r.topic;
    if(keys.has(key))errors.push('duplicate row '+key);keys.add(key);
    if(!STATES[r.state])errors.push('unknown state '+key);
    if(!RESEARCH_TOPICS.includes(r.topic))errors.push('unknown topic '+key);
    if(!allowed.has(r.researchStatus))errors.push('bad researchStatus '+key+': '+r.researchStatus);
    if(!r.citation||!r.summary||!r.accessedDate)errors.push('missing citation/summary/accessedDate '+key);
    if(!/^https?:\/\//.test(r.sourceUrl||''))errors.push('missing/invalid sourceUrl '+key);
    if(r.attorneyApproved!==false||r.approvalStatus!=='NOT attorney-approved')
      errors.push('row must stay NOT attorney-approved until registry sign-off '+key);
    if(!r.effectiveDate||!/^\d{4}-\d{2}-\d{2}/.test(String(r.effectiveDate)))effectiveDateUnknown++;
    if(/^http:\/\//.test(r.sourceUrl||''))nonHttpsSourceUrls++;
  }
  if(list.length!==550)errors.push('expected 550 rows, got '+list.length);
  return {errors,warnings:{effectiveDateUnknown,nonHttpsSourceUrls},
    rows:list.length,uniqueKeys:keys.size};
}
// An approval counts ONLY as a complete registry record for a known
// template + state + version, and only while it is the NEWEST record for
// that template+state+version (a later rejection revokes it). This still
// does not verify the attorney's license — that check is human/out-of-band.
function validateApprovalRecord(b){
  const r=b||{};const state=String(r.state||'').toUpperCase();
  if(!TEMPLATES.some(t=>t.name===r.template))return {ok:false,error:'Unknown template — approval must name an existing registry template exactly.'};
  if(!STATES[state])return {ok:false,error:'Valid property state is required for an attorney approval.'};
  if(!String(r.version||'').trim())return {ok:false,error:'Template version is required — approval covers one exact version, not a template in general.'};
  if(!String(r.attorneyReviewer||'').trim())return {ok:false,error:'Attorney reviewer name is required.'};
  const juris=String(r.attorneyJurisdiction||'');
  if(!juris.trim()||!(new RegExp('\\b'+state+'\\b','i').test(juris)||juris.toLowerCase().includes(STATES[state].name.toLowerCase())))
    return {ok:false,error:'Attorney jurisdiction must match the approval state ('+state+' / '+STATES[state].name+').'};
  if(!['Attorney approved','Attorney rejected'].includes(r.approvalStatus))
    return {ok:false,error:'Decision must be Attorney approved or Attorney rejected.'};
  return {ok:true};
}
function countAttorneyApprovedTemplates(registry){
  const latest=new Map();
  for(const r of (registry||[])){ // registry is newest-first (unshift)
    const key=[r.template,String(r.state||'').toUpperCase(),r.version||''].join('|');
    if(!latest.has(key))latest.set(key,r);
  }
  let n=0;for(const r of latest.values())
    if(r.approvalStatus==='Attorney approved'&&validateApprovalRecord(r).ok)n++;
  return n;
}
function gapTopicsFor(state){
  return researchDb().filter(r=>r.state===state&&r.researchStatus==='GAP-UNRESOLVED').map(r=>r.topic);
}
function qcCounts(docs,registry){
  const db=researchDb();const verified=db.filter(r=>r.priorVerifiedDec19);
  const researchComplete=db.filter(r=>r.researchStatus.startsWith('RESEARCH-COMPLETE'));
  const gapUnresolved=db.filter(r=>r.researchStatus==='GAP-UNRESOLVED');
  const cutoff=Date.now()-180*864e5;
  const validation=validateResearchRows(db);
  return {statesSelectable:Object.keys(STATES).length,
    statesVerifiedDetail:0,statesAttorneyApproved:0,
    statesDetailedSources:Object.keys(STATES).filter(k=>STATES[k].detailedSources).length,
    topicsTotal:db.length,verifiedTopics:0,attorneyVerifiedTopics:0,
    priorAgentCheckedDec19Topics:verified.length,researchValidation:validation,
    researchComplete:researchComplete.length,
    researchCompleteSpecific:db.filter(r=>r.researchStatus==='RESEARCH-COMPLETE').length,
    researchCompleteNoSpecificLaw:db.filter(r=>r.researchStatus==='RESEARCH-COMPLETE-NO-SPECIFIC-LAW-FOUND').length,
    gapUnresolved:gapUnresolved.length,
    researchNeeded:gapUnresolved.length,
    attorneySignoffRequired:db.length,
    sourcesChecked:new Set(db.map(r=>r.sourceUrl)).size,
    outdatedSources:db.filter(r=>!r.lastChecked||new Date(r.lastChecked).getTime()<cutoff).length,
    templatesTotal:TEMPLATES.length,
    attorneyApprovedTemplates:countAttorneyApprovedTemplates(registry),
    documentsProcessed:(docs||[]).filter(d=>d.extractionStatus==='extracted').length,
    documentsFailedExtraction:(docs||[]).filter(d=>d.extractionStatus==='failed').length,
    documentsInVault:(docs||[]).length};
}
function pageOf(text,index){const before=String(text||'').slice(0,index+60);const m=[...before.matchAll(/\[Page (\d+)\]/g)];return m.length?Number(m[m.length-1][1]):null;}
function advancedReview(text){
  const t=String(text||'');const out=[];
  const sig=/signature|signed:|sign here|\/s\//i.test(t);
  out.push({id:'signatures',label:'Signatures',found:sig,risk:sig?'LOW':'HIGH',language:snippet(t,/signature|signed:|\/s\//i),note:sig?'Signature language present — verify every party actually signed (scan cannot prove a signature).':'No signature language found — missing signatures block closing.'});
  const ini=/initial/i.test(t);
  out.push({id:'initials',label:'Initials',found:ini,risk:ini?'LOW':'MEDIUM',language:snippet(t,/initial/i),note:ini?'Initials language present — verify each page/change initialed.':'No initials language found.'});
  const closingDates=[...t.matchAll(/closing[^.]{0,60}?((?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.?\s+\d{1,2},?\s+\d{4}|\d{1,2}\/\d{1,2}\/\d{2,4})/gi)].map(m=>m[1]);
  const uniq=[...new Set(closingDates)];
  if(uniq.length>1)out.push({id:'conflicting-dates',label:'Conflicting closing dates',found:false,risk:'HIGH',language:uniq.join(' vs '),note:'More than one closing date appears — attorney must reconcile which controls.'});
  const exhibits=[...t.matchAll(/exhibit\s+([A-Z0-9]+)|addendum\s+([A-Z0-9]+)/gi)].map(m=>(m[1]||m[2]));
  if(exhibits.length)out.push({id:'exhibits',label:'Exhibits/addendums referenced',found:true,risk:'MEDIUM',language:'Referenced: '+[...new Set(exhibits)].join(', '),note:'Verify every referenced exhibit/addendum is attached and signed — missing exhibits are a closing risk.'});
  const liab=snippet(t,/indemnif|hold harmless|liable|liability/i);
  if(liab)out.push({id:'liability',label:'Liability / indemnity language',found:true,risk:'MEDIUM',language:liab,note:'Unusual liability provisions need attorney review before signing.'});
  const term=snippet(t,/terminat[^.]{0,120}/i);
  out.push({id:'termination-rights',label:'Termination rights clarity',found:!!term,risk:term?'LOW':'MEDIUM',language:term,note:term?'Termination language present — verify who can terminate, when, and EMD consequence.':'Unclear/absent termination rights.'});
  return out;
}
function extractEntities(text){
  const t=String(text||'');
  return {addresses:[...new Set([...t.matchAll(/\b\d{2,6}\s+[A-Z][A-Za-z0-9. ]{2,40}?\b(?:St|Street|Ave|Avenue|Rd|Road|Ln|Lane|Dr|Drive|Blvd|Ct|Court|Pl|Place)\b/g)].map(m=>m[0].trim()))].slice(0,10),
    prices:[...new Set([...t.matchAll(/\$\s?[\d,]+(?:\.\d{2})?/g)].map(m=>m[0]))].slice(0,15),
    dates:[...new Set([...t.matchAll(/\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.?\s+\d{1,2},?\s+\d{4}\b|\b\d{1,2}\/\d{1,2}\/\d{2,4}\b/g)].map(m=>m[0]))].slice(0,15),
    parties:[...new Set([...t.matchAll(/(?:Seller|Buyer|Assignor|Assignee)\s*[:\-]\s*([A-Z][A-Za-z .,&-]{2,50})/g)].map(m=>m[1].trim()))].slice(0,10)};
}
function dealRisk(deal){
  const d=deal||{};const flags=[];let score=0;
  const add=(risk,issue,why)=>{flags.push({risk,issue,why});score+=risk==='HIGH'?3:risk==='MEDIUM'?2:1;};
  const st=String(d.state||'').toUpperCase();
  if(!STATES[st])add('HIGH','Property state unknown','Legal rules are state-specific; no risk opinion without jurisdiction.');
  else{add('MEDIUM','No attorney-approved template/research for '+STATES[st].name,'Research-complete is not attorney-verified/approved (0 approved). Licensed '+STATES[st].name+' attorney sign-off required before verified/approved reliance; never cross-apply.');
    const gaps=gapTopicsFor(st);
    if(gaps.length)add('HIGH',STATES[st].name+' GAP-UNRESOLVED topics: '+gaps.join(', '),'Official primary text not retrieved for these topics — do not rely until retrieved and attorney-reviewed.');}
  if(!d.address)add('MEDIUM','No property address on deal record','Cannot tie documents/legal description to the property.');
  if(!d.seller)add('MEDIUM','Seller not identified','Authority to sell / signatures cannot be verified.');
  if(d.stage==='under-contract'||d.underContract){
    if(!d.buyer)add('MEDIUM','No buyer/assignee identified','Assignment cannot close without an identified assignee.');
    if(d.emdStatus!=='confirmed at title')add('HIGH','EMD not confirmed at title','EMD status: '+(d.emdStatus||'not recorded')+' — verify amount, holder, deadline, refund terms.');
    if(!d.closingDate)add('HIGH','No closing date recorded','Deadline risk cannot be managed.');
    else{const days=Math.round((new Date(d.closingDate)-Date.now())/864e5);
      if(days<0)add('HIGH','Closing date passed ('+d.closingDate+')','Extension/amendment or termination decision needed now.');
      else if(days<=7)add('MEDIUM','Closing within '+days+' day(s) ('+d.closingDate+')','Title commitment, signatures, funds must be confirmed.');}
    const docs=Array.isArray(d.documents)?d.documents:[];
    if(!docs.length)add('MEDIUM','No contract documents linked in Vault','Run Contract Analyzer on purchase + assignment and save to Vault.');
    for(const doc of docs)if(doc.risk&&/HIGH|ATTORNEY/.test(doc.risk))add('HIGH','Document flagged '+doc.risk+': '+(doc.type||'document'),'Attorney review before closing.');
  }
  const level=score>=7?'ATTORNEY REVIEW REQUIRED':score>=4?'HIGH RISK':score>=2?'MEDIUM RISK':'LOW RISK';
  return {deal:{address:d.address||null,state:st||null,stage:d.stage||null,closingDate:d.closingDate||null,emdStatus:d.emdStatus||null},
    level,score,flags,affectedTemplates:TEMPLATES.filter(t=>!t.state||t.state===st).map(t=>t.name),
    nextSteps:flags.map(f=>f.issue),disclaimer:DISCLAIMER,
    note:'Deterministic deal-record risk scan. Missing data is flagged, never filled in. Not a legal opinion.'};
}
async function monitorCheck(store,codes){
  const prev=(await readJson(store,'monitor'))||{hashes:{},alerts:[]};
  const crypto=require('crypto');const results=[];
  for(const code of codes){
    const st=STATES[code];if(!st){results.push({state:code,status:'unknown-state'});continue;}
    const url=st.sources[0].url;
    try{
      const ctl=new AbortController();const timer=setTimeout(()=>ctl.abort(),8000);
      const r=await fetch(url,{signal:ctl.signal,headers:{'User-Agent':'CommandCenter-LegalMonitor/1.0'}});clearTimeout(timer);
      const body=await r.text();
      const hash=crypto.createHash('sha256').update(body).digest('hex').slice(0,16);
      const before=prev.hashes[code];
      const status=!r.ok?'unreachable':!before?'baseline-recorded':before===hash?'unchanged':'CHANGED — attorney review';
      results.push({state:code,url,httpStatus:r.status,status,checkedAt:new Date().toISOString(),
        affectedTemplates:status.startsWith('CHANGED')?TEMPLATES.filter(t=>!t.state||t.state===code).map(t=>t.name):[]});
      if(r.ok)prev.hashes[code]=hash;
      if(status.startsWith('CHANGED'))prev.alerts.unshift({state:code,url,at:new Date().toISOString(),note:'Official source content changed since last check. Flag templates for attorney review — never auto-modify approved templates.'});
    }catch(e){results.push({state:code,url,status:'unreachable',error:String(e&&e.message||e).slice(0,120),checkedAt:new Date().toISOString(),affectedTemplates:[]});}
  }
  prev.alerts=prev.alerts.slice(0,100);prev.lastCheck=new Date().toISOString();
  await store.setJSON('monitor',prev);
  return {results,alerts:prev.alerts.slice(0,20),lastCheck:prev.lastCheck,
    note:'Manual official-source check (content hash). Automatic scheduled monitoring is NOT configured — run this check; changes flag for attorney review, templates are never auto-modified.'};
}

function makeStore(event){if(!blobs)throw new Error('@netlify/blobs unavailable');try{if(blobs.connectLambda)blobs.connectLambda(event);}catch(e){}return blobs.getStore(STORE);}
async function readJson(s,k){try{const v=await s.get(k,{type:'json'});return v&&typeof v==='object'?v:null;}catch(e){return null;}}
exports.handler=async(event)=>{
  const headers={'Content-Type':'application/json','Cache-Control':'no-store'};
  const json=(c,o)=>({statusCode:c,headers,body:JSON.stringify(o)});
  if(!ccAuth.isAdmin(event))return json(401,{error:'Not signed in.'});
  const q=event.queryStringParameters||{};const action=q.action||'home';const now=new Date().toISOString();
  try{
    if(action==='home'){let homeReg={records:[]},registryUnavailable=false;
      try{homeReg=(await readJson(makeStore(event),'registry'))||{records:[]};}catch(e){registryUnavailable=true;}
      return json(200,{registryUnavailable,disclaimer:DISCLAIMER,states:Object.keys(STATES),compliance:COMPLIANCE,templates:TEMPLATES,
      sections:SECTIONS12,structures:STRUCTURES,verifiedStates:[],detailedSourceStates:Object.keys(STATES).filter(k=>STATES[k].detailedSources),attorneyApprovedStates:[],stateCount:Object.keys(STATES).length,updates:[{title:'No live law-monitoring feed configured',detail:'No paid feed activated. Check official state sources in National Law Research; changes flag templates for attorney review — never silently rewrite approved templates.',attorneyReview:true}],qcCounts:qcCounts([],homeReg.records),researchTopics:RESEARCH_TOPICS,qc:{verified:['All 50 states selectable','544 research-complete topics with official citations (attorney sign-off still required)','FL/IN/OH/CT/AL detailed sources (NOT attorney-approved)','0 attorney-verified topics / 0 attorney-approved templates','Contract scan exact-language flags','No auto-sign / no auto-send'],failed:[],unresolved:['544/550 topics RESEARCH-COMPLETE from official sources Dec 20 2026 — attorney sign-off required before verified/approved label','6 GAP-UNRESOLVED topics (NH purchase/earnest/contract, NM consumer protection, OK advertising/consumer protection)','No attorney approvals recorded in registry yet — AI drafts stay separate, 0 attorney-approved templates','Automatic scheduled law monitoring not configured — manual official-source check in Legal Updates']}});}
    if(action==='research'){const st=STATES[String(q.state||'').toUpperCase()];
      if(!st)return json(400,{error:'Pick a state (all 50 available). Never cross-apply another state.'});
      return json(200,{state:q.state.toUpperCase(),name:st.name,sources:st.sources,topics:st.topics,rules:researchDb().filter(r=>r.state===q.state.toUpperCase()),dateChecked:now.slice(0,10),disclaimer:DISCLAIMER,
        verified:false,attorneyApproved:false,detailedSources:!!st.detailedSources,gapTopics:gapTopicsFor(q.state.toUpperCase()),note:'RESEARCH-COMPLETE rows cite official '+st.name+' sources (accessed 2026-12-20) — attorney sign-off required before verified/approved label; GAP-UNRESOLVED rows are honest gaps. Licensed '+st.name+' attorney review required; never cross-apply another state.'});}
    if(action==='review'&&event.httpMethod==='POST'){const b=JSON.parse(event.body||'{}');
      return json(200,reviewContract(b.text,b.state,b.docType));}
    if(action==='ask'&&event.httpMethod==='POST'){const b=JSON.parse(event.body||'{}');
      const st=String(b.state||'').toUpperCase();if(!STATES[st])return json(400,{error:'State required (all 50 available) — law is state-specific, never cross-applied.'});
      if(!router)return json(200,{answer:'AI engine unavailable. Use State Legal Research sources.',unverified:true,disclaimer:DISCLAIMER});
      const sys=('Research rows for '+STATES[st].name+' are RESEARCH-COMPLETE with official citations but NOT attorney-verified/approved — say so, never state a rule as settled/approved law, direct to cited official source + licensed attorney sign-off. GAP-UNRESOLVED topics: say unresolved. ')+'You are a real-estate legal RESEARCH assistant inside Command Center. You are NOT a licensed attorney. No legal advice, no outcome guarantees. Jurisdiction: '+STATES[st].name+' ONLY — never apply another state law. Never fabricate statutes, cases, or citations. If unsure, say UNVERIFIED and point to official sources: '+STATES[st].sources.map(s=>s.label+' '+s.url).join('; ')+'. Flag when a licensed '+STATES[st].name+' attorney is required. Wholesaling/assignments/double closings context.';
      const r=await router.complete({job:'dashboard-assist',maxTokens:900,messages:[{role:'system',content:sys},{role:'user',content:String(b.question||'').slice(0,4000)}]});
      const text=r&&r.ok?(r.text||r.content||''):null;
      return json(200,{answer:text||'AI engine did not return an answer — treat as UNVERIFIED, use official sources below.',unverified:true,attorneyApproved:false,gapTopics:gapTopicsFor(st),
        jurisdiction:STATES[st].name,state:st,verified:false,detailedSources:!!STATES[st].detailedSources,dateChecked:now.slice(0,10),sources:STATES[st].sources,disclaimer:DISCLAIMER,classification:'RESEARCH-COMPLETE citations on file — AI answer UNVERIFIED, attorney sign-off required before verified/approved label',rules:researchDb().filter(r=>r.state===st),uncertainty:'Research-complete is not attorney-verified. Specific conclusions require reading the cited official source + licensed attorney sign-off.',nextSteps:['Read the official source linked','Confirm effective date','Licensed '+STATES[st].name+' attorney review before relying/signing/sending'],attorneyReviewRecommended:true});}
    if(action==='compliance'){const st=STATES[String(q.state||'').toUpperCase()];if(!st)return json(400,{error:'Pick a state — compliance is state-specific.'});
      return json(200,{state:q.state.toUpperCase(),name:st.name,verified:false,attorneyApproved:false,detailedSources:!!st.detailedSources,gapTopics:gapTopicsFor(q.state.toUpperCase()),structure:q.structure||STRUCTURES[0],checklist:COMPLIANCE.concat(['Attorney sign-off required before verified/approved label — research-complete '+st.name+' citations in National Law Research; licensed attorney review before proceeding']),sources:st.sources,dateChecked:now.slice(0,10),disclaimer:DISCLAIMER});}
    if(action==='generate'&&event.httpMethod==='POST'){const b=JSON.parse(event.body||'{}');
      const gst=String(b.state||'').toUpperCase();
      if(!STATES[gst])return json(400,{error:'Valid property state required — drafts are state-specific, never cross-applied.'});
      const t=TEMPLATES.find(x=>x.name===b.template);
      if(!t)return json(400,{error:'Unknown template — no silent fallback. Pick an existing registry template.'});
      if(t.kind==='missing')return json(400,{error:'ATTORNEY REVIEW REQUIRED — no attorney-reviewed template on file for: '+t.name+'. Nothing generated; do not invent clauses.'});
      const gaps=gapTopicsFor(gst);
      return json(200,{draft:'DRAFT — NOT ATTORNEY-APPROVED\nTemplate: '+t.name+'\nState: '+gst+'\nStatus: '+t.status+'\nAttorney approval: NOT attorney-approved (0 approved) unless a licensed '+STATES[gst].name+' attorney records approval for this exact template+state+version in Attorney Review Center.'+(gaps.length?'\nGAP-UNRESOLVED topics for '+gst+': '+gaps.join(', ')+' — official text not retrieved, do not rely.':'')+'\nRequired fields / deal notes:\n'+String(b.fields||'').slice(0,4000)+'\n\nGenerate the operative document only from the existing Command Center template'+(t.where?' at '+t.where:'')+'. Do not auto-sign, execute, or send.',template:t,state:gst,attorneyApproved:false,gapTopics:gaps,disclaimer:DISCLAIMER});}
    const s={get:(...a)=>makeStore(event).get(...a),setJSON:(...a)=>makeStore(event).setJSON(...a)};

    if(action==='qc'){const idx=(await readJson(s,'index'))||{docs:[]};const reg=(await readJson(s,'registry'))||{records:[]};
      return json(200,{qcCounts:qcCounts(idx.docs,reg.records),disclaimer:DISCLAIMER});}
    if(action==='registry'){const reg=(await readJson(s,'registry'))||{records:[]};
      return json(200,{templates:TEMPLATES,records:reg.records,disclaimer:DISCLAIMER,
        note:'AI-generated drafts are separate from attorney-approved templates. Approval exists only when a licensed attorney record is entered here — never invented.'});}
    if(action==='record-approval'&&event.httpMethod==='POST'){const b=JSON.parse(event.body||'{}');
      const gate=validateApprovalRecord(b);
      if(!gate.ok)return json(400,{error:gate.error+' — approvals are never invented.'});
      const reg=(await readJson(s,'registry'))||{records:[]};
      const rec={template:String(b.template).slice(0,160),state:String(b.state||'').toUpperCase().slice(0,2)||null,
        version:String(b.version).slice(0,40),attorneyReviewer:String(b.attorneyReviewer).slice(0,120),
        attorneyJurisdiction:String(b.attorneyJurisdiction).slice(0,80),approvalStatus:b.approvalStatus,
        approvalDate:now.slice(0,10),lastReviewDate:now.slice(0,10),effectiveDate:b.effectiveDate||null,
        changeHistory:[{at:now,change:'Attorney decision recorded by Troy/admin entry'}]};
      reg.records.unshift(rec);await s.setJSON('registry',reg);
      return json(200,{recorded:rec,note:'Recorded exactly as entered. This module did not approve anything.'});}
    if(action==='deal-risk'&&event.httpMethod==='POST'){const b=JSON.parse(event.body||'{}');
      const idx=(await readJson(s,'index'))||{docs:[]};
      const deal=b.deal||{};if(deal.address&&!Array.isArray(deal.documents))
        deal.documents=idx.docs.filter(d=>d.property&&deal.address.toLowerCase().includes(String(d.property).toLowerCase().slice(0,12)));
      return json(200,dealRisk(deal));}
    if(action==='monitor-check'&&event.httpMethod==='POST'){const b=JSON.parse(event.body||'{}');
      const codes=(Array.isArray(b.states)&&b.states.length?b.states:['FL','IN','OH','CT','AL']).map(x=>String(x).toUpperCase()).slice(0,10);
      return json(200,await monitorCheck(s,codes));}
    if(action==='monitor'){const mon=(await readJson(s,'monitor'))||{hashes:{},alerts:[],lastCheck:null};
      return json(200,{alerts:mon.alerts||[],lastCheck:mon.lastCheck||null,baselines:Object.keys(mon.hashes||{}),
        note:'Manual official-source check only; automatic schedule NOT configured. Changes flag templates for attorney review — never auto-modified.'});}
    if(action==='audit'){const idx=(await readJson(s,'index'))||{docs:[],audit:[]};
      return json(200,{audit:(idx.audit||[]).slice(0,100),disclaimer:DISCLAIMER});}
    if(action==='library'){const idx=(await readJson(s,'index'))||{docs:[]};return json(200,{docs:idx.docs,disclaimer:DISCLAIMER});}
    if(action==='save-doc'&&event.httpMethod==='POST'){const b=JSON.parse(event.body||'{}');
      // Escalation notes never count as approval; registry record-approval is
      // the only approval path. Relabel so the queue cannot read as approved.
      if(/attorney escalation/i.test(String(b.type||''))&&/attorney (approved|rejected)/i.test(String(b.reviewStatus||''))){
        if(!STATES[String(b.state||'').toUpperCase()]||!String(b.text||'').trim())
          return json(400,{error:'Attorney decision note requires the property state and attorney name/jurisdiction text. It still does not count as registry approval.'});
        b.reviewStatus='Escalation note: '+b.reviewStatus+' (NOT registry approval — record via Attorney Review Center registry)';
      }
      const idx=(await readJson(s,'index'))||{docs:[]};
      const doc={id:'doc'+Date.now().toString(36),property:String(b.property||'').slice(0,200),type:String(b.type||'Contract').slice(0,80),
        state:String(b.state||'').toUpperCase().slice(0,2),uploadedAt:now,reviewStatus:b.reviewStatus||'Not reviewed',
        version:(idx.docs.filter(d=>d.property===b.property&&d.type===b.type).length+1),
        attorneyApproval:'NOT attorney-approved — review required',risk:b.risk||null,
        text:String(b.text||'').slice(0,200000),extractionStatus:b.extractionStatus||null,extractionMethod:b.extractionMethod||null,originalName:String(b.originalName||'').slice(0,160)||null,pages:b.pages||null};
      idx.docs.unshift(doc);idx.audit=idx.audit||[];idx.audit.unshift({at:now,action:'save-doc',property:doc.property,type:doc.type,extractionStatus:doc.extractionStatus});idx.audit=idx.audit.slice(0,200);await s.setJSON('index',idx);
      return json(200,{saved:{...doc,text:undefined},note:'Stored in Command Center only. Never auto-signed or auto-sent.'});}
    return json(400,{error:'unknown action'});
  }catch(e){return json(500,{error:'AI Attorney module: '+e.message});}
};
module.exports={reviewContract,detectDocType,DOC_TYPES,STATES,COMPLIANCE,TEMPLATES,SECTIONS12,STRUCTURES,DISCLAIMER,researchDb,qcCounts,validateResearchRows,validateApprovalRecord,countAttorneyApprovedTemplates,gapTopicsFor,advancedReview,extractEntities,dealRisk,RESEARCH_TOPICS,VERIFIED_RULES,handler:exports.handler};
