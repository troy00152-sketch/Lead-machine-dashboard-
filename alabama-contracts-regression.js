// alabama-contracts-regression.js — CC-native Alabama contract path
// (Dec 3, 2026). Fixture tests proving, on clearly fictional data:
//   1. the three documents in alabama-contracts.js are byte-identical
//      to Troy's locked files (~/workspace/alabama-contracts/*.md),
//      including the §7 marketing disclosure, the §1 equitable-interest
//      disclosure, the 3-business-day notice language, $2,000 / $749.
//   2. token merge on a sample Alabama record (no {{...}} left, all
//      fill-ins replaced when supplied, missing fill-ins reported).
//   3. the legal-description hard lock (Dec 3, ~3:45 PM, Troy:
//      BOTH parcel ID and full legal description render): prepare
//      blocks without legal text; the read-back verifies ONLY when
//      both the parcel ID and the full legal text render
//      (renderedVia 'apn-plus-legal'); either one missing is a
//      mismatch and blocks.
//   4. the 3-business-day rule: blocks a too-early effective date and
//      allows a valid one (weekday-verified: Dec 3 2026 Thu, Dec 4 Fri,
//      Dec 7 Mon, Dec 8 Tue, Dec 9 Wed — `date -d`).
//   5. the attorney hold: pending/rejected block the send, approved
//      allows it; the full handler flow prepare -> attorney -> send
//      emails via the fake Mailgun post, and send-without-attorney
//      409s, a 2-business-day notice prepare 400s, a duplicate
//      prepare 409s.
//   6. no HighLevel anywhere in the new path (code scan after
//      stripping comments) and the page wiring is in place.
// Run: node alabama-contracts-regression.js — exits 1 on any failure.
'use strict';

const fs = require('fs');
const path = require('path');
const al = require('./netlify/functions/alabama-contracts');
const contractFields = require('./netlify/functions/contract-fields');
const ccAl = require('./netlify/functions/cc-alabama-contracts')._test;
const telnyxLib = require('./netlify/functions/telnyx-lib');

let passed = 0;
let failed = 0;
const failures = [];
function check(name, cond, extra) {
  if (cond) { passed++; }
  else { failed++; failures.push(name + (extra ? ' — ' + extra : '')); console.log('FAIL: ' + name + (extra ? ' — ' + extra : '')); }
}
function eq(name, actual, expected) {
  check(name, actual === expected, 'got ' + JSON.stringify(actual) + ', want ' + JSON.stringify(expected));
}
function has(name, hay, needle) {
  check(name, typeof hay === 'string' && hay.indexOf(needle) !== -1, 'missing: ' + JSON.stringify(needle));
}
function no(name, hay, needle) {
  check(name, typeof hay === 'string' && hay.indexOf(needle) === -1, 'should not contain: ' + JSON.stringify(needle));
}

// ---- fictional fixture (555 number, example.test, Fictional Ave —
// nothing here is a real seller, address, parcel or person) ----
const FIXTURE = {
  phone: '+12055550199',
  name: 'Test Seller',
  email: 'seller@example.test',
  address1: '1234 Fictional Ave',
  city: 'Birmingham',
  state: 'AL',
  postalCode: '35201',
  county: 'Jefferson',
  apn: '2200123004001000',
  legalDescription: 'LOT 12 BLOCK 4 MAPLEWOOD ADDITION',
  contractPrice: '45000',
  emd: '100',
  closingDate: '2026-12-31',
  contractDate: '2026-12-03',
};
const CF = {
  contractPrice: '45000', emd: '100', apn: FIXTURE.apn,
  legal: FIXTURE.legalDescription, county: 'Jefferson', closingDate: '2026-12-31',
};
const PURCHASE_FILLINS = {
  buyerAddress: '100 Fictional Business Way, Birmingham, AL 35201',
  buyerEmail: 'offers@example.test',
  escrowAgent: 'Fictional Title Co.',
};
const NOTICE_FILLINS = {
  noticeDate: '2026-12-03', deliveryMethod: 'Email', sellerName: 'Test Seller',
  sellerAddress: '1234 Fictional Ave, Birmingham, AL 35201',
  sellerContact: 'seller@example.test / +12055550199',
  buyerAddress: '100 Fictional Business Way, Birmingham, AL 35201',
  abContractDate: '2026-12-03', propertyAddress: '1234 Fictional Ave, Birmingham, AL 35201',
  assigneeName: 'Test End Buyer LLC', effectiveDate: '2026-12-08',
  escrowAgent: 'Fictional Title Co.', closingDate: '2026-12-31',
  buyerPhone: '+12055550188', buyerEmail: 'buyer@example.test',
};
const ASSIGNMENT_FILLINS = {
  assignmentDate: '2026-12-04', assigneeName: 'Test End Buyer LLC',
  assigneeAddress: '500 Fictional Buyer Rd, Birmingham, AL 35202',
  assigneePhone: '+12055550188', assigneeEmail: 'buyer@example.test',
  abContractDate: '2026-12-03', sellerName: 'Test Seller',
  propertyAddress: '1234 Fictional Ave, Birmingham, AL 35201',
  county: 'Jefferson', parcelId: '2200123004001000',
  closingDate: '2026-12-31', assignmentFee: '15000',
  escrowAgent: 'Fictional Title Co.',
};

// ---- 1. verbatim: module bodies == Troy's locked files, byte-exact ----
const DOCS_DIR = path.join(__dirname, '..', 'alabama-contracts');
const purchaseFile = fs.readFileSync(path.join(DOCS_DIR, 'alabama-purchase-agreement.md'), 'utf8');
const assignmentFile = fs.readFileSync(path.join(DOCS_DIR, 'alabama-assignment-agreement.md'), 'utf8');
const noticeFile = fs.readFileSync(path.join(DOCS_DIR, 'alabama-notice-of-assignment.md'), 'utf8');
check('verbatim: purchase body is byte-identical to the saved file', al.TEMPLATE_BODIES.purchase === purchaseFile);
check('verbatim: assignment body is byte-identical to the saved file', al.TEMPLATE_BODIES.assignment === assignmentFile);
check('verbatim: notice body is byte-identical to the saved file', al.TEMPLATE_BODIES.notice === noticeFile);
eq('verbatim: purchase body length', al.TEMPLATE_BODIES.purchase.length, purchaseFile.length);
eq('verbatim: assignment body length', al.TEMPLATE_BODIES.assignment.length, assignmentFile.length);
eq('verbatim: notice body length', al.TEMPLATE_BODIES.notice.length, noticeFile.length);

// Disclosure passages — asserted on the FILE (Troy's language as saved)
// and on the MODULE body (the text the Command Center actually sends).
const S7_HEADING = '7. ALABAMA EQUITABLE INTEREST & MARKETING DISCLOSURE (ALA. CODE § 8-42-2)';
const S7_BODY = 'Buyer is purchasing the Property as a principal for investment purposes and reserves the absolute right to assign this Agreement and its contractual equitable interest to a third party for a fee or profit without further consent from Seller. Pursuant to Code of Alabama § 8-42-2, Buyer hereby discloses to Seller in writing, prior to commencing any marketing activity, Buyer\'s intent to market and potentially assign its equitable interest in this Agreement. Seller acknowledges and consents to such marketing and assignment rights, provided that Buyer delivers written notice to Seller of the effective date of any executed assignment at least three (3) business days prior to said effective date.';
const S1_HEADING = '1. DISCLOSURE OF EQUITABLE INTEREST (ALA. CODE § 8-42-2)';
const S1_BODY = 'Pursuant to Code of Alabama § 8-42-2, Assignor (Fitness Lead Machine LLC) hereby discloses in writing to Assignee that Assignor currently holds an equitable interest in the Property described below solely as the contract purchaser under an executory Real Estate Purchase and Sale Agreement with the Seller of record, and does NOT hold legal title or the deed to the Property. Assignor is assigning its contractual rights and equitable interest under said Purchase Agreement for an assignment fee and is not acting as a licensed real estate broker or agent for either party.';
const NOTICE_LINE = 'EFFECTIVE DATE OF ASSIGNMENT: [Insert Effective Date — MUST be at least three (3) business days after the Date of Notice above]';
has('disclosure: §7 heading in the saved purchase file', purchaseFile, S7_HEADING);
has('disclosure: §7 paragraph in the saved purchase file', purchaseFile, S7_BODY);
has('disclosure: §7 heading in the module body', al.TEMPLATE_BODIES.purchase, S7_HEADING);
has('disclosure: §7 paragraph in the module body', al.TEMPLATE_BODIES.purchase, S7_BODY);
has('disclosure: §1 heading in the saved assignment file', assignmentFile, S1_HEADING);
has('disclosure: §1 paragraph in the saved assignment file', assignmentFile, S1_BODY);
has('disclosure: §1 heading in the module body', al.TEMPLATE_BODIES.assignment, S1_HEADING);
has('disclosure: §1 paragraph in the module body', al.TEMPLATE_BODIES.assignment, S1_BODY);
has('disclosure: 3-business-day line in the saved notice file', noticeFile, NOTICE_LINE);
has('disclosure: 3-business-day line in the module body', al.TEMPLATE_BODIES.notice, NOTICE_LINE);
has('disclosure: $2,000 assignee EMD in the assignment file', assignmentFile, 'Two Thousand Dollars ($2,000.00)');
has('disclosure: $749 admin fee in the assignment file', assignmentFile, 'Seven Hundred Forty-Nine Dollars ($749.00)');
has('disclosure: $2,000 assignee EMD in the module body', al.TEMPLATE_BODIES.assignment, 'Two Thousand Dollars ($2,000.00)');
has('disclosure: $749 admin fee in the module body', al.TEMPLATE_BODIES.assignment, 'Seven Hundred Forty-Nine Dollars ($749.00)');
// Merge targets exist in the bodies.
['{{contact.name}}', '{{contact.address1}}', '{{contact.city}}', '{{contact.state}}', '{{contact.postal_code}}', '{{contact.phone}}', '{{contact.email}}', '{{right_now.date}}', '{{opportunity.property_address}}', '{{opportunity.city}}', '{{opportunity.zip}}', '{{opportunity.county}}', '{{opportunity.parcel_id}}', '{{opportunity.offer_price}}', '{{opportunity.closing_date}}'].forEach(function (tok) {
  has('token target present in the purchase body: ' + tok, al.TEMPLATE_BODIES.purchase, tok);
});
// Guard for the Dec 3 digit-token bug: contact.address1 has a digit
// in its name, so the merge regex must cover [0-9] — a literal
// {{contact.address1}} in a prepared contract is a failed merge.
eq('token map: address1 maps (digit in the token name)', al.tokenMapFor(FIXTURE, CF, '2026-12-03')['contact.address1'], '1234 Fictional Ave');

// ---- 2. token merge on the fictional Alabama record ----
const merged = al.mergeTemplate('purchase', { record: FIXTURE, contractFields: CF, fillins: PURCHASE_FILLINS, contractDate: '2026-12-03' });
check('merge: purchase merges cleanly', merged.ok === true, 'missing: ' + JSON.stringify(merged.missing));
no('merge: no {{...}} tokens left standing', merged.text, '{{');
no('merge: no [Insert ...] blanks left in the purchase', merged.text, '[Insert');
has('merge: seller name rendered', merged.text, 'Test Seller');
has('merge: seller address rendered', merged.text, '1234 Fictional Ave, Birmingham, AL 35201');
has('merge: seller phone/email rendered', merged.text, '+12055550199 | seller@example.test');
has('merge: offer price rendered', merged.text, '$45000');
has('merge: parcel ID rendered', merged.text, '2200123004001000');
has('merge: full legal description rendered on its own added line', merged.text, 'Legal Description (full text): LOT 12 BLOCK 4 MAPLEWOOD ADDITION');
has('merge: full legal line sits directly under the original Legal Description line', merged.text, '(together with all improvements, fixtures, and appurtenances thereon, the "Property").\nLegal Description (full text): LOT 12 BLOCK 4 MAPLEWOOD ADDITION');
has('merge: original Legal Description line survives intact (addition only, no rewording)', merged.text, 'Legal Description: As recorded in the Office of the Judge of Probate of Jefferson County, Alabama (together with all improvements, fixtures, and appurtenances thereon, the "Property").');
has('merge: county rendered', merged.text, 'Jefferson County, Alabama');
no('merge: Effective Date BLANK, never pre-filled (Troy Dec 11, 2026)', merged.text, 'December 3, 2026');
has('merge: Effective Date blank line on the paper', merged.text, 'entered into on ______________ ("Effective Date")');
has('merge: closing reads on or before thirty (30) days after the Effective Date (no specific date)', merged.text, 'Closing shall occur on or before thirty (30) days after the Effective Date');
no('merge: no specific closing date rendered', merged.text, 'December 31, 2026');
check('merge: locked Alabama title first, no extra agreement heading (Troy Dec 11, 2026)', merged.text.indexOf('REAL ESTATE PURCHASE AND SALE AGREEMENT (STATE OF ALABAMA)') === 0);
has('merge: Seller 1 block', merged.text, 'SELLER 1:');
has('merge: Seller 2 block', merged.text, 'SELLER 2:');
no('merge: buyer signature date not pre-filled', merged.text, 'Authorized Representative\nDate: December');
has('merge: escrow agent fill-in rendered', merged.text, 'Fictional Title Co.');
has('merge: §7 disclosure survives the merge intact', merged.text, S7_BODY);
const mergedEmptyFillins = al.mergeTemplate('purchase', { record: FIXTURE, contractFields: CF, fillins: {}, contractDate: '2026-12-03' });
check('merge: missing fill-ins block the merge', mergedEmptyFillins.ok === false);
check('merge: missing fill-ins are named (escrow agent only — buyer values default)', mergedEmptyFillins.missing.indexOf('Alabama title company / closing attorney (escrow agent)') !== -1 && mergedEmptyFillins.missing.indexOf('Buyer business address') === -1, JSON.stringify(mergedEmptyFillins.missing));
has('merge: buyer address defaults to the real mailing address', mergedEmptyFillins.text, '208 Burgundy Hill Ln, Middletown, CT 06457');
has('merge: buyer email defaults to the real email', mergedEmptyFillins.text, 'troy00152@gmail.com');
const mergedNotice = al.mergeTemplate('notice', { record: FIXTURE, contractFields: CF, fillins: NOTICE_FILLINS, contractDate: '2026-12-03' });
check('merge: notice merges cleanly', mergedNotice.ok === true, 'missing: ' + JSON.stringify(mergedNotice.missing));
no('merge: no {{...}} tokens left in the notice', mergedNotice.text, '{{');
no('merge: no [Insert ...] blanks left in the notice', mergedNotice.text, '[Insert');
has('merge: notice effective date rendered', mergedNotice.text, 'December 8, 2026');
has('merge: notice effective-date pattern is consumed by the fill-in (the 3-day rule text lives in the pattern itself, proven verbatim above)', mergedNotice.text, 'EFFECTIVE DATE OF ASSIGNMENT: December 8, 2026');
const mergedAssignment = al.mergeTemplate('assignment', { record: FIXTURE, contractFields: CF, fillins: ASSIGNMENT_FILLINS, contractDate: '2026-12-03' });
check('merge: assignment merges cleanly', mergedAssignment.ok === true, 'missing: ' + JSON.stringify(mergedAssignment.missing));
no('merge: no [Insert ...] blanks left in the assignment', mergedAssignment.text, '[Insert');
has('merge: assignment keeps the §1 disclosure', mergedAssignment.text, S1_BODY);
has('merge: assignment fee rendered', mergedAssignment.text, '$15000');

// Fill-in defs the sheet renders.
const purchaseDefs = al.fillinFields('purchase').map(function (d) { return d.key; });
eq('fillins: purchase has 3 fill-ins', purchaseDefs.length, 3);
check('fillins: purchase defs are buyerAddress/buyerEmail/escrowAgent', JSON.stringify(purchaseDefs) === JSON.stringify(['buyerAddress', 'buyerEmail', 'escrowAgent']), JSON.stringify(purchaseDefs));
const noticeDefs = al.fillinFields('notice').map(function (d) { return d.key; });
check('fillins: notice defs include noticeDate/effectiveDate/deliveryMethod', noticeDefs.indexOf('noticeDate') !== -1 && noticeDefs.indexOf('effectiveDate') !== -1 && noticeDefs.indexOf('deliveryMethod') !== -1, JSON.stringify(noticeDefs));
const deliveryDef = al.fillinFields('notice').find(function (d) { return d.key === 'deliveryMethod'; });
check('fillins: deliveryMethod offers Email/DocuSign/Certified Mail/Hand Delivery', deliveryDef && JSON.stringify(deliveryDef.options) === JSON.stringify(['Email', 'DocuSign', 'Certified Mail', 'Hand Delivery']));
const assignmentDefs = al.fillinFields('assignment').map(function (d) { return d.key; });
check('fillins: assignment defs include assigneeName/assignmentFee/parcelId', assignmentDefs.indexOf('assigneeName') !== -1 && assignmentDefs.indexOf('assignmentFee') !== -1 && assignmentDefs.indexOf('parcelId') !== -1, JSON.stringify(assignmentDefs));

// Prefill (server-side; the sheet mirrors it).
const pre = al.prefillFillins('notice', FIXTURE, '2026-12-03');
eq('prefill: notice date defaults to today', pre.noticeDate, '2026-12-03');
eq('prefill: delivery method defaults to Email', pre.deliveryMethod, 'Email');
eq('prefill: seller name comes from the record', pre.sellerName, 'Test Seller');
eq('prefill: seller address composed from the record', pre.sellerAddress, '1234 Fictional Ave, Birmingham AL 35201');
check('prefill: seller contact composes email + phone', pre.sellerContact.indexOf('seller@example.test') !== -1 && pre.sellerContact.indexOf('+12055550199') !== -1, pre.sellerContact);
check('fillins: no closing-date fill-in on notice or assignment (30-day wording)', noticeDefs.indexOf('closingDate') === -1 && assignmentDefs.indexOf('closingDate') === -1);
eq('prefill: buyer address defaults to the real mailing address', pre.buyerAddress, '208 Burgundy Hill Ln, Middletown, CT 06457');
eq('prefill: buyer email defaults to the real email', pre.buyerEmail, 'troy00152@gmail.com');
// Contracts-page display text (Dec 8, 2026 wiring)
const dispPurchase = al.templateTextForDisplay('purchase');
check('display: purchase opens with the locked Alabama title, nothing above it', dispPurchase.indexOf('REAL ESTATE PURCHASE AND SALE AGREEMENT (STATE OF ALABAMA)') === 0);
has('display: numbered sections 1-11 present', dispPurchase, '11. GOVERNING LAW');
has('display: 30-day closing wording', dispPurchase, 'on or before thirty (30) days after the Effective Date');
no('display: no closing_date slot', dispPurchase, 'closing_date');
has('display: Seller 1 and Seller 2 blocks', dispPurchase, 'SELLER 2:');
has('display: buyer mailing + email filled', dispPurchase, '208 Burgundy Hill Ln, Middletown, CT 06457');
has('display: escrow agent clearly marked unconfirmed', dispPurchase, al.ESCROW_UNCONFIRMED);
no('display: no other [Insert blanks in purchase', dispPurchase.replace(al.ESCROW_UNCONFIRMED, ''), '[Insert');
has('display: assignment 30-day closing wording', al.templateTextForDisplay('assignment'), 'thirty (30) days after the Effective Date of the Purchase Agreement');
has('display: notice 30-day closing wording', al.templateTextForDisplay('notice'), 'thirty (30) days after the Effective Date of the Agreement');

// ---- 3. legal-description hard lock ----
const legalMissing = al.requiredMissing('purchase', { record: FIXTURE, contractFields: { contractPrice: '45000', emd: '100', apn: '', legal: '', county: '', closingDate: '' }, fillins: PURCHASE_FILLINS, contractDate: '2026-12-03' });
check('legal gate: missing legal blocks the required check', legalMissing.indexOf('legal_description') !== -1, JSON.stringify(legalMissing));
check('legal gate: missing APN also blocks', legalMissing.indexOf('APN') !== -1, JSON.stringify(legalMissing));
const legalFull = al.requiredMissing('purchase', { record: FIXTURE, contractFields: CF, fillins: PURCHASE_FILLINS, contractDate: '2026-12-03' });
check('legal gate: complete fields pass the required check', legalFull.length === 0, JSON.stringify(legalFull));
const renderedApnOnly = 'Parcel ID / Tax Map Number: 2200123004001000\nLegal Description: As recorded in the Office of the Judge of Probate of Jefferson County, Alabama';
const vApn = al.verifyLegalRenderedCcNative(renderedApnOnly, FIXTURE.legalDescription, FIXTURE.apn);
check('legal gate: rendered APN alone FAILS (full legal text missing)', vApn.verified === false && vApn.mode === 'mismatch', JSON.stringify(vApn));
const renderedLegalOnly = 'Legal Description (full text): LOT 12 BLOCK 4 MAPLEWOOD ADDITION';
const vLegalOnly = al.verifyLegalRenderedCcNative(renderedLegalOnly, FIXTURE.legalDescription, FIXTURE.apn);
check('legal gate: rendered legal text alone FAILS (parcel ID missing)', vLegalOnly.verified === false && vLegalOnly.mode === 'mismatch', JSON.stringify(vLegalOnly));
const renderedBoth = 'Parcel ID / Tax Map Number: 2200123004001000\nLegal Description (full text): LOT 12 BLOCK 4 MAPLEWOOD ADDITION';
const vBoth = al.verifyLegalRenderedCcNative(renderedBoth, FIXTURE.legalDescription, FIXTURE.apn);
check('legal gate: parcel ID + full legal text verify (apn-plus-legal)', vBoth.verified === true && vBoth.renderedVia === 'apn-plus-legal', JSON.stringify(vBoth));
const renderedFull = 'Legal Description: LOT 12 BLOCK 4 MAPLEWOOD ADDITION, Parcel ID 2200123004001000';
const vFull = al.verifyLegalRenderedCcNative(renderedFull, FIXTURE.legalDescription, FIXTURE.apn);
check('legal gate: legal + APN in one line also verify (apn-plus-legal)', vFull.verified === true && vFull.renderedVia === 'apn-plus-legal', JSON.stringify(vFull));
const vMismatch = al.verifyLegalRenderedCcNative('Legal Description: LOT 99 BLOCK 9 ELSEWHERE', FIXTURE.legalDescription, FIXTURE.apn);
check('legal gate: neither legal nor APN rendered blocks', vMismatch.verified === false && vMismatch.mode === 'mismatch', JSON.stringify(vMismatch));
const vNoLegal = al.verifyLegalRenderedCcNative(renderedApnOnly, '', FIXTURE.apn);
check('legal gate: no legal text supplied blocks', vNoLegal.verified === false && vNoLegal.mode === 'missing-legal', JSON.stringify(vNoLegal));
const gateVerified = contractFields.legalGateDecision({ contract: { legal: '2200123004001000 (LOT 12 BLOCK 4 MAPLEWOOD ADDITION)' }, legalVerified: 'verified' }, {});
check('legal gate: verified envelope passes the send gate', gateVerified.allowed === true);
const gateMismatch = contractFields.legalGateDecision({ contract: { legal: '2200123004001000 (LOT 12 BLOCK 4 MAPLEWOOD ADDITION)' }, legalVerified: 'mismatch' }, {});
check('legal gate: mismatch envelope blocks the send even with confirmation', gateMismatch.allowed === false);
const gateNoContract = contractFields.legalGateDecision({ legalVerified: 'verified' }, {});
check('legal gate: no contract recorded blocks the send', gateNoContract.allowed === false);

// ---- 4. 3-business-day rule (weekday-verified dates) ----
eq('3-day: Thu Dec 3 -> Tue Dec 8 is 3 business days', al.businessDaysBetween('2026-12-03', '2026-12-08'), 3);
eq('3-day: Thu Dec 3 -> Mon Dec 7 is 2 business days', al.businessDaysBetween('2026-12-03', '2026-12-07'), 2);
eq('3-day: Fri Dec 4 -> Wed Dec 9 is 3 business days', al.businessDaysBetween('2026-12-04', '2026-12-09'), 3);
eq('3-day: Fri Dec 4 -> Mon Dec 7 is 1 business day', al.businessDaysBetween('2026-12-04', '2026-12-07'), 1);
eq('3-day: Fri Dec 4 -> Sat Dec 5 is 0 business days', al.businessDaysBetween('2026-12-04', '2026-12-05'), 0);
eq('3-day: same day is 0 business days', al.businessDaysBetween('2026-12-03', '2026-12-03'), 0);
eq('3-day: effective before notice is 0 business days', al.businessDaysBetween('2026-12-08', '2026-12-03'), 0);
const chkOk = al.checkNoticeDates('2026-12-03', '2026-12-08');
check('3-day: Thu Dec 3 -> Tue Dec 8 is allowed', chkOk.ok === true && chkOk.businessDays === 3, JSON.stringify(chkOk));
const chkShort = al.checkNoticeDates('2026-12-03', '2026-12-07');
check('3-day: Thu Dec 3 -> Mon Dec 7 is blocked', chkShort.ok === false && chkShort.businessDays === 2, JSON.stringify(chkShort));
const chkFri = al.checkNoticeDates('2026-12-04', '2026-12-09');
check('3-day: Fri Dec 4 -> Wed Dec 9 is allowed', chkFri.ok === true && chkFri.businessDays === 3, JSON.stringify(chkFri));
const chkFriShort = al.checkNoticeDates('2026-12-04', '2026-12-07');
check('3-day: Fri Dec 4 -> Mon Dec 7 is blocked', chkFriShort.ok === false && chkFriShort.businessDays === 1, JSON.stringify(chkFriShort));
const chkMissing = al.checkNoticeDates('', '2026-12-08');
check('3-day: missing notice date is blocked', chkMissing.ok === false);

// ---- 5. attorney hold + send gate (pure) ----
const envBase = al.buildEnvelope({
  id: 'al_test_pure', templateKey: 'purchase', templateName: 'Alabama Purchase Agreement',
  phone: '12055550199', sellerName: 'Test Seller', sellerEmail: 'seller@example.test',
  propertyAddress: '1234 Fictional Ave', contract: { legal: '2200123004001000 (LOT 12 BLOCK 4 MAPLEWOOD ADDITION)' },
  fillins: {}, renderedText: merged.text, legalVerified: 'verified', legalRenderedVia: 'apn-plus-legal', notice: null,
});
check('attorney: fresh envelope starts on hold (pending)', envBase.attorney.status === 'pending');
const attPending = al.attorneyGate(envBase);
check('attorney: pending blocks the send', attPending.allowed === false && attPending.code === 'attorney_signoff_pending', JSON.stringify(attPending));
const gateAttPending = al.sendGateAlabama(envBase, {});
check('send gate: attorney pending blocks', gateAttPending.allowed === false && gateAttPending.code === 'attorney_signoff_pending', JSON.stringify(gateAttPending));
const envRejected = JSON.parse(JSON.stringify(envBase));
envRejected.attorney = { status: 'rejected', at: new Date().toISOString(), attorneyName: 'Test Attorney', note: 'Title issue', recordedBy: 'Troy' };
const attRejected = al.attorneyGate(envRejected);
check('attorney: rejected blocks the send', attRejected.allowed === false && attRejected.code === 'attorney_signoff_rejected', JSON.stringify(attRejected));
const envApproved = JSON.parse(JSON.stringify(envBase));
envApproved.attorney = { status: 'approved', at: new Date().toISOString(), attorneyName: 'Test Attorney', note: '', recordedBy: 'Troy' };
const attApproved = al.attorneyGate(envApproved);
check('attorney: approved allows the send', attApproved.allowed === true);
const gateApproved = al.sendGateAlabama(envApproved, {});
check('send gate: approved + legal verified allows', gateApproved.allowed === true, JSON.stringify(gateApproved));
const envNoticeShort = JSON.parse(JSON.stringify(envBase));
envNoticeShort.templateKey = 'notice';
envNoticeShort.notice = { noticeDate: '2026-12-03', effectiveDate: '2026-12-07', businessDays: 2, deliveryMethod: 'Email' };
envNoticeShort.attorney = { status: 'approved', at: new Date().toISOString(), attorneyName: 'Test Attorney', note: '', recordedBy: 'Troy' };
const gateNoticeShort = al.sendGateAlabama(envNoticeShort, {});
check('send gate: 2-business-day notice blocks even with attorney approval', gateNoticeShort.allowed === false && gateNoticeShort.code === 'three_day_rule', JSON.stringify(gateNoticeShort));

// ---- 6. state detection + date helpers ----
check('state: AL is Alabama', al.isAlabamaState('AL') === true);
check('state: lowercase al is Alabama', al.isAlabamaState('al') === true);
check('state: Alabama is Alabama', al.isAlabamaState('Alabama') === true);
check('state: NC is not Alabama', al.isAlabamaState('NC') === false);
check('state: IN is not Alabama', al.isAlabamaState('IN') === false);
check('state: empty is not Alabama', al.isAlabamaState('') === false);
check('state: null is not Alabama', al.isAlabamaState(null) === false);
eq('route: AL routes to the CC-native path', al.contractRouteForState('AL'), 'alabama');
eq('route: NC routes to the HighLevel path', al.contractRouteForState('NC'), 'highlevel');
eq('route: empty routes to the HighLevel path', al.contractRouteForState(''), 'highlevel');
eq('dates: contract date + 30 days', al.closingDatePlus30('2026-12-03').date, '2027-01-02');
check('dates: bad contract date errors', Boolean(al.closingDatePlus30('not-a-date').error));
eq('dates: doc date format', al.formatDateForDoc('2026-12-03'), 'December 3, 2026');
eq('dates: doc date format (year end)', al.formatDateForDoc('2026-12-31'), 'December 31, 2026');

// ---- 7. no HighLevel anywhere in the new path (code scan) ----
function stripComments(src) {
  return src
    .split('\n')
    .filter(function (line) { return line.trim().indexOf('//') !== 0; })
    .join('\n')
    .replace(/\/\*[\s\S]*?\*\//g, '');
}
const FORBIDDEN = ['leadconnectorhq', 'hl_api_token', 'hl_location_id', 'hlgetcontact', 'hlupdatecontact', 'hllisttemplates', 'hlsendsms', 'hlcontactid', 'hltemplateid', 'hldocuments', 'gohighlevel', 'ghl-'];
['netlify/functions/alabama-contracts.js', 'netlify/functions/cc-alabama-contracts.js', 'assets/alabama-contracts.js'].forEach(function (rel) {
  const src = fs.readFileSync(path.join(__dirname, rel), 'utf8');
  const code = stripComments(src).toLowerCase();
  FORBIDDEN.forEach(function (tok) {
    check('no-HL: ' + rel + ' code contains no "' + tok + '"', code.indexOf(tok) === -1);
  });
  check('no-HL: ' + rel + ' does not require the HL send module', code.indexOf("require('./esign')") === -1 && code.indexOf('require("esign")') === -1);
});

// ---- 8. static page wiring ----
const convHtml = fs.readFileSync(path.join(__dirname, 'conversations.html'), 'utf8');
has('wiring: conversations.html loads the Alabama sheet', convHtml, '<script src="/assets/alabama-contracts.js" defer></script>');
has('wiring: conversations.html has the Alabama modal', convHtml, 'id="alabamaModal"');
has('wiring: conversations.html has the Alabama body', convHtml, 'id="alabamaBody"');
has('wiring: conversations.html routes AL state to the Alabama sheet', convHtml, 'alabamaOpenSheetForContact');
has('wiring: conversations.html checks alabamaIsAlabama', convHtml, 'alabamaIsAlabama');
has('wiring: conversations.html keeps the HighLevel branch for other states', convHtml, 'esignOpenSheetForContact');
has('wiring: conversations.html has the wide Alabama modal card', convHtml, '.al-modal');
has('wiring: panel save persists assigneeName', convHtml, "assigneeName: v('pAssigneeName')");
has('wiring: panel save persists assigneeEmd', convHtml, "assigneeEmd: v('pAssigneeEmd')");
has('wiring: panel save persists assigneeTotalPrice', convHtml, "assigneeTotalPrice: v('pAssigneeTotal')");
has('wiring: panel save persists assignmentFee', convHtml, "assignmentFee: v('pAssignmentFee')");
const sheetSrc = fs.readFileSync(path.join(__dirname, 'assets/alabama-contracts.js'), 'utf8');
has('wiring: sheet defines alabamaOpenSheetForContact', sheetSrc, 'window.alabamaOpenSheetForContact');
has('wiring: sheet defines alabamaIsAlabama', sheetSrc, 'window.alabamaIsAlabama');
has('wiring: sheet defines alabamaPrepare', sheetSrc, 'window.alabamaPrepare');
has('wiring: sheet defines alabamaAttorney', sheetSrc, 'window.alabamaAttorney');
has('wiring: sheet defines alabamaSend', sheetSrc, 'window.alabamaSend');
has('wiring: sheet defines alabamaCloseSheet', sheetSrc, 'window.alabamaCloseSheet');
has('wiring: sheet shows the attorney hold box', sheetSrc, 'Closing attorney sign-off');
has('wiring: sheet requires a confirm tick before sending', sheetSrc, 'alSendConfirmed');
try { new Function(sheetSrc); check('wiring: Alabama sheet parses as valid JavaScript', true); }
catch (e) { check('wiring: Alabama sheet parses as valid JavaScript', false, e.message); }
const enrollApiSrc = fs.readFileSync(path.join(__dirname, 'netlify/functions/cc-enroll-api.js'), 'utf8');
['assigneeName', 'assigneeEmd', 'assigneeTotalPrice', 'assignmentFee', 'assignmentEffectiveDate', 'noticeDate', 'escrowAgent', 'deliveryMethod'].forEach(function (f) {
  has('wiring: enroll-api whitelist carries ' + f, enrollApiSrc, f + ':');
});
const alFnSrc = fs.readFileSync(path.join(__dirname, 'netlify/functions/alabama-contracts.js'), 'utf8');
has('wiring: pure module documents the APN-plus-legal rule', alFnSrc, 'apn-plus-legal');
no('wiring: module no longer reports apn-only as a verify outcome', alFnSrc, "renderedVia: 'apn-only'");
has('wiring: sheet shows the apn-plus-legal verified line', sheetSrc, 'apn-plus-legal');
no('wiring: sheet no longer branches on apn-only', sheetSrc, 'apn-only');

// ---- 8b. deploy completeness (Dec 3, 2026 — sheet 502 root cause) ----
// The sheet 502s live when any module the function requires is
// missing from the deployed repo: the require throws at cold start,
// before the handler's try/catch, so Netlify answers 502 on every
// call. Verify every relative require of the function AND of the
// library it requires resolves to a file in netlify/functions/.
// (Diagnosed Dec 3, 7:20 PM: cc-email-loi-template.js is required
// ONLY by this function and had no deploy record, and
// contract-fields.js had none either — both ship in the fix deploy.)
(function () {
  const fnDir = path.join(__dirname, 'netlify', 'functions');
  function localRequires(file) {
    const src = fs.readFileSync(path.join(fnDir, file), 'utf8');
    const out = [];
    const re = /require\(['"]\.\/([^'"]+)['"]\)/g;
    let m;
    while ((m = re.exec(src)) !== null) out.push(m[1]);
    return out;
  }
  ['cc-alabama-contracts.js', 'alabama-contracts.js'].forEach(function (file) {
    const targets = localRequires(file);
    check('deploy: ' + file + ' has relative requires to check', targets.length > 0, 'no requires found');
    targets.forEach(function (t) {
      check('deploy: ' + file + ' requires ./' + t + ' — present in netlify/functions/', fs.existsSync(path.join(fnDir, t + '.js')), t);
    });
  });
})();

// ---- 9. handler flow with fake stores + fake Mailgun ----
function fakeStore() {
  const m = new Map();
  return {
    map: m,
    async get(key, opts) {
      const raw = m.get(key);
      if (raw === undefined) return null;
      if (opts && opts.type === 'json') { try { return JSON.parse(raw); } catch (e) { return null; } }
      return raw;
    },
    async set(key, value) { m.set(key, String(value)); },
    async list(opts) {
      const prefix = (opts && opts.prefix) || '';
      const keys = Array.from(m.keys()).filter(function (k) { return k.indexOf(prefix) === 0; });
      return { blobs: keys.map(function (k) { return { key: k }; }) };
    },
  };
}

async function runHandlerTests() {
  const oldSecret = process.env.GATE_SECRET;
  process.env.GATE_SECRET = 'al-test-secret';
  try {
    const store = fakeStore();
    const enroll = fakeStore();
    const conv = fakeStore();
    const phoneKey = telnyxLib.phoneKey(FIXTURE.phone);
    await enroll.set(phoneKey, JSON.stringify(Object.assign({}, FIXTURE, { phone: FIXTURE.phone })));
    const posts = [];
    const fakePost = async function (url, opts) {
      posts.push({ url: url, body: String((opts && opts.body) || '') });
      return { status: 200, text: JSON.stringify({ id: '<20191203120000.1.abcdef@example.test>', message: 'Queued. Thank you.' }) };
    };
    const deps = {
      store: store, enrollStore: enroll, convStore: conv,
      env: { mailgunKey: 'key-test', mailgunDomain: 'mg.example.test', mailgunBase: 'https://api.mailgun.net/v3' },
      postImpl: fakePost,
      now: function () { return new Date('2026-12-03T12:00:00Z'); },
    };
    const authHeaders = { Authorization: 'Bearer al-test-secret' };
    function ev(method, qs, body) {
      return { httpMethod: method, queryStringParameters: qs || {}, headers: authHeaders, body: body ? JSON.stringify(body) : '' };
    }
    function parse(res) { try { return JSON.parse(res.body || '{}'); } catch (e) { return {}; } }

    // Unauthenticated requests fail closed.
    const noAuth = await ccAl.handle({ httpMethod: 'GET', queryStringParameters: { action: 'status' }, headers: {} }, deps);
    eq('handler: no auth is 401', noAuth.statusCode, 401);

    // Status + templates (GET).
    const statusRes = await ccAl.handle(ev('GET', { action: 'status' }), deps);
    const statusBody = parse(statusRes);
    eq('handler: status is 200', statusRes.statusCode, 200);
    eq('handler: status lists 3 templates', (statusBody.templates || []).length, 3);
    const tplRes = await ccAl.handle(ev('GET', { action: 'templates' }), deps);
    const tplBody = parse(tplRes);
    check('handler: templates carry fill-in defs', (tplBody.templates || []).every(function (t) { return Array.isArray(t.fillins) && t.fillins.length > 0; }), JSON.stringify(tplBody));

    // Dec 3, 2026 — sheet-load hardening (502 fix): status + templates
    // are pure metadata and must not need the contract log. Call them
    // with NO store at all — they must still return 200. (Before the
    // fix, handle called getStore() first and threw
    // MissingBlobsEnvironmentError here, so the sheet could never
    // open when Blobs was unavailable.)
    let tplNoStore;
    try {
      tplNoStore = await ccAl.handle(ev('GET', { action: 'templates' }), {});
    } catch (e) {
      tplNoStore = { statusCode: 0, body: JSON.stringify({ error: 'threw: ' + (e && e.message) }) };
    }
    eq('handler: templates works with no store (sheet-load hardening)', tplNoStore.statusCode, 200);
    check('handler: templates with no store still lists 3 templates', (parse(tplNoStore).templates || []).length === 3, tplNoStore.body);
    let statusNoStore;
    try {
      statusNoStore = await ccAl.handle(ev('GET', { action: 'status' }), {});
    } catch (e) {
      statusNoStore = { statusCode: 0, body: '' };
    }
    eq('handler: status works with no store (sheet-load hardening)', statusNoStore.statusCode, 200);

    // Prepare a purchase: validates, merges, verifies legal via APN,
    // stores the envelope, sends NOTHING.
    const prepRes = await ccAl.handle(ev('POST', { action: 'prepare' }, {
      action: 'prepare', phone: FIXTURE.phone, templateKey: 'purchase',
      contractDate: '2026-12-03', contractFields: CF, fillins: PURCHASE_FILLINS,
    }), deps);
    const prepBody = parse(prepRes);
    eq('handler: purchase prepare is 200', prepRes.statusCode, 200, prepRes.body);
    const env1 = prepBody.envelope || {};
    check('handler: envelope id uses the al_ prefix', String(env1.id || '').indexOf('al_') === 0, env1.id);
    eq('handler: envelope starts prepared', env1.state, 'prepared');
    eq('handler: envelope starts on attorney hold', (env1.attorney || {}).status, 'pending');
    eq('handler: legal verified on the prepared purchase', env1.legalVerified, 'verified');
    eq('handler: legal verified via parcel ID + full legal text', env1.legalRenderedVia, 'apn-plus-legal');
    has('handler: prepared text carries the §7 disclosure', env1.renderedText || '', S7_BODY);
    has('handler: prepared text renders the parcel ID', env1.renderedText || '', 'Parcel ID / Tax Map Number: 2200123004001000');
    has('handler: prepared text renders the full legal description', env1.renderedText || '', 'Legal Description (full text): LOT 12 BLOCK 4 MAPLEWOOD ADDITION');
    eq('handler: prepare made no Mailgun call', posts.length, 0);
    const savedRec = await enroll.get(phoneKey, { type: 'json' });
    eq('handler: prepare persisted the escrow agent to the record', savedRec.escrowAgent, 'Fictional Title Co.');
    eq('handler: prepare persisted the buyer email to the record', savedRec.buyerEmail, 'offers@example.test');

    // Send before the attorney signs off: 409, nothing emailed.
    const earlySend = await ccAl.handle(ev('POST', { action: 'send' }, { action: 'send', envelopeId: env1.id }), deps);
    eq('handler: send before attorney approval is 409', earlySend.statusCode, 409);
    eq('handler: early send error names the attorney hold', parse(earlySend).code, 'attorney_signoff_pending');
    eq('handler: early send made no Mailgun call', posts.length, 0);

    // Attorney approves, then send goes out by email.
    const attRes = await ccAl.handle(ev('POST', { action: 'attorney' }, {
      action: 'attorney', envelopeId: env1.id, decision: 'approved',
      attorneyName: 'Test Attorney', note: 'Reviewed and approved.',
    }), deps);
    eq('handler: attorney approve is 200', attRes.statusCode, 200, attRes.body);
    eq('handler: attorney status is approved', (parse(attRes).envelope || {}).attorney.status, 'approved');
    const sendRes = await ccAl.handle(ev('POST', { action: 'send' }, { action: 'send', envelopeId: env1.id }), deps);
    const sendBody = parse(sendRes);
    eq('handler: send after approval is 200', sendRes.statusCode, 200, sendRes.body);
    eq('handler: envelope is sent', (sendBody.envelope || {}).state, 'sent');
    check('handler: Mailgun id recorded on the envelope', Boolean((sendBody.envelope || {}).mailgunId), JSON.stringify(sendBody.envelope));
    eq('handler: send made exactly one Mailgun call', posts.length, 1);
    check('handler: Mailgun call went to the test domain', posts[0].url.indexOf('mg.example.test/messages') !== -1, posts[0].url);
    check('handler: Mailgun call addressed the seller', posts[0].body.indexOf('to=seller%40example.test') !== -1, posts[0].body);
    check('handler: Mailgun call CC’d Troy (operator email in the cc field)', posts[0].body.indexOf('cc=') !== -1, posts[0].body);
    check('handler: Mailgun call tagged alabama-contract', posts[0].body.indexOf('o%3Atag=alabama-contract') !== -1 || posts[0].body.indexOf('alabama-contract') !== -1, posts[0].body);
    check('handler: sent envelope states there is no signing link', ((sendBody.envelope || {}).sms || {}).reason.indexOf('No CC-native signing link') === 0, JSON.stringify((sendBody.envelope || {}).sms));
    const resend = await ccAl.handle(ev('POST', { action: 'send' }, { action: 'send', envelopeId: env1.id }), deps);
    eq('handler: re-send of a sent envelope is 409', resend.statusCode, 409);
    eq('handler: re-send made no extra Mailgun call', posts.length, 1);

    // Duplicate prepare within 24h: 409 with the existing envelope.
    const dupRes = await ccAl.handle(ev('POST', { action: 'prepare' }, {
      action: 'prepare', phone: FIXTURE.phone, templateKey: 'purchase',
      contractDate: '2026-12-03', contractFields: CF, fillins: PURCHASE_FILLINS,
    }), deps);
    eq('handler: duplicate prepare is 409', dupRes.statusCode, 409);
    eq('handler: duplicate prepare carries the existing envelope', parse(dupRes).code, 'duplicate_envelope');
    eq('handler: duplicate prepare names the same envelope id', parse(dupRes).envelopeId, env1.id);

    // Prepare with no legal text: the legal hard lock blocks it.
    const noLegalRes = await ccAl.handle(ev('POST', { action: 'prepare' }, {
      action: 'prepare', phone: FIXTURE.phone, templateKey: 'purchase',
      contractDate: '2026-12-03', forceNew: true,
      contractFields: Object.assign({}, CF, { contractPrice: '47000', legal: '', apn: '' }),
      fillins: PURCHASE_FILLINS,
    }), deps);
    eq('handler: prepare without legal/APN is 400', noLegalRes.statusCode, 400);
    check('handler: prepare without legal names the missing fields', JSON.stringify(parse(noLegalRes).missing || []).indexOf('legal_description') !== -1, noLegalRes.body);

    // Non-Alabama record: prepare fails closed.
    const ncKey = telnyxLib.phoneKey('+19195550199');
    await enroll.set(ncKey, JSON.stringify(Object.assign({}, FIXTURE, { phone: '+19195550199', state: 'NC', address1: '999 Fictional St', city: 'Raleigh', postalCode: '27601' })));
    const ncRes = await ccAl.handle(ev('POST', { action: 'prepare' }, {
      action: 'prepare', phone: '+19195550199', templateKey: 'purchase',
      contractDate: '2026-12-03', contractFields: CF, fillins: PURCHASE_FILLINS,
    }), deps);
    eq('handler: non-Alabama record fails closed', ncRes.statusCode, 400);

    // Notice with a 2-business-day gap: prepare 400s on the 3-day rule.
    const noticeShort = await ccAl.handle(ev('POST', { action: 'prepare' }, {
      action: 'prepare', phone: FIXTURE.phone, templateKey: 'notice',
      contractDate: '2026-12-03',
      contractFields: CF,
      fillins: Object.assign({}, NOTICE_FILLINS, { effectiveDate: '2026-12-07' }),
    }), deps);
    eq('handler: 2-business-day notice prepare is 400', noticeShort.statusCode, 400);
    eq('handler: 2-business-day notice error code', parse(noticeShort).code, 'three_day_rule');
    eq('handler: 2-business-day notice reports 2 days', parse(noticeShort).businessDays, 2);

    // Notice with a valid 3-business-day gap: prepares, and the
    // envelope records the count for the sheet to show.
    const noticeOk = await ccAl.handle(ev('POST', { action: 'prepare' }, {
      action: 'prepare', phone: FIXTURE.phone, templateKey: 'notice',
      contractDate: '2026-12-03',
      contractFields: CF,
      fillins: NOTICE_FILLINS,
    }), deps);
    eq('handler: 3-business-day notice prepare is 200', noticeOk.statusCode, 200, noticeOk.body);
    const noticeEnv = parse(noticeOk).envelope || {};
    eq('handler: notice envelope records 3 business days', (noticeEnv.notice || {}).businessDays, 3);
    eq('handler: notice envelope stays on attorney hold', (noticeEnv.attorney || {}).status, 'pending');

    // Attorney rejects the notice: the send stays blocked.
    const rejRes = await ccAl.handle(ev('POST', { action: 'attorney' }, {
      action: 'attorney', envelopeId: noticeEnv.id, decision: 'rejected',
      attorneyName: 'Test Attorney', note: 'Title issue — do not send.',
    }), deps);
    eq('handler: attorney reject is 200', rejRes.statusCode, 200, rejRes.body);
    const rejSend = await ccAl.handle(ev('POST', { action: 'send' }, { action: 'send', envelopeId: noticeEnv.id }), deps);
    eq('handler: send after attorney rejection is 409', rejSend.statusCode, 409);
    eq('handler: rejection error code', parse(rejSend).code, 'attorney_signoff_rejected');
    eq('handler: rejected send made no Mailgun call', posts.length, 1);

    // Assignment prepares cleanly on the same record.
    const asgRes = await ccAl.handle(ev('POST', { action: 'prepare' }, {
      action: 'prepare', phone: FIXTURE.phone, templateKey: 'assignment',
      contractDate: '2026-12-03',
      contractFields: CF,
      fillins: ASSIGNMENT_FILLINS,
    }), deps);
    eq('handler: assignment prepare is 200', asgRes.statusCode, 200, asgRes.body);
    const asgEnv = parse(asgRes).envelope || {};
    has('handler: prepared assignment carries the §1 disclosure', asgEnv.renderedText || '', S1_BODY);
    has('handler: prepared assignment carries the $2,000 EMD', asgEnv.renderedText || '', 'Two Thousand Dollars ($2,000.00)');
    has('handler: prepared assignment carries the $749 fee', asgEnv.renderedText || '', 'Seven Hundred Forty-Nine Dollars ($749.00)');
    eq('handler: assignment prepare made no Mailgun call', posts.length, 1);

    // Unknown envelope id: 404, nothing sent.
    const ghost = await ccAl.handle(ev('POST', { action: 'send' }, { action: 'send', envelopeId: 'al_does_not_exist' }), deps);
    eq('handler: send for an unknown envelope is 404', ghost.statusCode, 404);
  } finally {
    if (oldSecret === undefined) delete process.env.GATE_SECRET;
    else process.env.GATE_SECRET = oldSecret;
  }
}

runHandlerTests().then(function () {
  console.log('alabama-contracts-regression: ' + passed + ' passed, ' + failed + ' failed.');
  if (failed) { console.log('Failures:'); failures.forEach(function (f) { console.log('  - ' + f); }); }
  process.exit(failed ? 1 : 0);
}).catch(function (e) {
  console.log('alabama-contracts-regression: harness error: ' + (e && e.stack ? e.stack : e));
  process.exit(1);
});
