// AI Attorney Phase 2 regression (Troy Dec 19 2026)
const fs=require('fs');const A=require('./netlify/functions/cc-attorney.js');
let pass=0,fail=0;const ok=(n,c)=>{console.log((c?'ok':'FAIL')+' - '+n);c?pass++:fail++;};
// Research DB
const db=A.researchDb();
ok('550 topic rows (50x11)',db.length===550);
ok('verified only with citation+date',db.filter(r=>r.researchStatus==='VERIFIED').every(r=>r.citation&&r.lastVerified&&/^https?:/.test(r.sourceUrl)));
ok('research needed honest',db.filter(r=>r.researchStatus==='RESEARCH NEEDED').every(r=>!r.citation&&/RESEARCH NEEDED/.test(r.summary)));
ok('TX never verified by selectability',db.filter(r=>r.state==='TX').every(r=>r.researchStatus==='RESEARCH NEEDED'));
ok('AL Act 2023-201 verified',db.some(r=>r.state==='AL'&&/2023-201/.test(r.citation||'')));
const qc=A.qcCounts([{extractionStatus:'extracted'},{extractionStatus:'failed'}],[{approvalStatus:'Attorney approved'}]);
ok('QC real counts',qc.statesSelectable===50&&qc.verifiedTopics===9&&qc.researchNeeded===541&&qc.documentsProcessed===1&&qc.documentsFailedExtraction===1&&qc.attorneyApprovedTemplates===1&&qc.outdatedSources===0);
// Registry honest
ok('templates registry fields, no invented approval',A.TEMPLATES.every(t=>t.approvalStatus==='NOT attorney-approved'&&t.attorneyReviewer===null&&Array.isArray(t.changeHistory)));
// Advanced review
let r=A.reviewContract('[Page 1] Purchase price $40,000. Closing date Jan 5, 2027. Closing date Feb 1, 2027. Exhibit A attached. Seller: Brenda Onfroy. 2224 W 44th St. Indemnify and hold harmless.','FL');
ok('conflicting dates flagged',r.advanced.some(a=>a.id==='conflicting-dates'&&!a.found));
ok('missing signatures flagged',r.advanced.some(a=>a.id==='signatures'&&!a.found));
ok('exhibits referenced flagged',r.advanced.some(a=>a.id==='exhibits'));
ok('liability flagged',r.advanced.some(a=>a.id==='liability'));
ok('entities extracted',r.entities.addresses.includes('2224 W 44th St')&&r.entities.prices.length>=1);
r=A.reviewContract('[Page 2] Purchase price $40,000. Legal description Lot 4.','FL');
ok('page reference on finding',r.findings.find(f=>f.id==='price').page===2);
// Deal risk — Brenda fixture: EMD confirmed, closing Jan 5 2027
let d=A.dealRisk({address:'2224 W 44th St',state:'FL',stage:'under-contract',underContract:true,seller:'Brenda Onfroy',buyer:'LAX Property Partners LLC',closingDate:'2027-01-05',emdStatus:'confirmed at title',documents:[{type:'Assignment',risk:'LOW RISK'}]});
ok('Brenda deal LOW/MEDIUM no EMD flag',!d.flags.some(f=>/EMD/.test(f.issue))&&d.level!=='ATTORNEY REVIEW REQUIRED');
d=A.dealRisk({address:'1 Main St',state:'TX',stage:'under-contract',underContract:true});
ok('TX deal flags research+EMD+closing',d.flags.some(f=>/RESEARCH NEEDED/.test(f.issue))&&d.flags.some(f=>/EMD/.test(f.issue))&&d.flags.some(f=>/closing date/i.test(f.issue)));
d=A.dealRisk({});
ok('empty deal honest flags',d.flags.length>=2);
// Client OCR + UI
const html=fs.readFileSync('attorney.html','utf8');
for(const s of ['extractFile','pdf.js','mammoth','Tesseract','Review the extracted text','Extraction failed','Attorney-approved template registry','Record decision','official-source monitor','Check FL','Deal-specific legal risk','legal-review-report.txt','Classification:','Structured research DB','Audit log'])
  ok('page: '+s,html.includes(s));
ok('no OCR-not-built claim',!/OCR extraction is <b>not built<\/b>/.test(html));
// Backend actions
const be=fs.readFileSync('netlify/functions/cc-attorney.js','utf8');
for(const s of ["action==='qc'","action==='registry'","action==='record-approval'","action==='deal-risk'","action==='monitor-check'","action==='audit'",'never auto-modif','approvals are never invented'])
  ok('backend: '+s,be.includes(s));
// Deal board wholesale steps
const idx=fs.readFileSync('index.html','utf8');
ok('deal board Waiting for Close',idx.includes("'Title / EMD','Waiting for Close','Closing'"));
ok('deal board no Inspection/Appraisal steps',!idx.includes("'Under Contract','Inspection','Appraisal','Closing'"));
ok('waitingClose EMD gate',idx.includes("emdStatus==='confirmed at title'"));
console.log(`\n${pass} passed, ${fail} failed`);process.exit(fail?1:0);
