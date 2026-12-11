// contract-bold-style-regression.js — Troy, Dec 10, 2026 11:56 PM ET,
// voice: "Yeah, that's how it gotta be in all the contracts." "Down to
// the one, two, all that stuff is bold." "And the closing terms on and
// the purchase price, all of those, everywhere you see bold letter,
// bold stuff in that contract in my email, that's how all the contracts
// have to look."
//
// Behavioral: the real shared styler (assets/contract-style.js) renders
// the real text of EVERY contract template (Contracts-page purchase /
// assignment / disclosure / addendum / backup + the three locked
// Alabama documents) and a filled purchase/assignment, and this suite
// proves every numbered heading is bold, the money/labels/signature
// labels are bold, and stripping the markup gives back the exact
// wording (modulo markdown markers and the blank line shown between
// sections — the only two documented display differences). Nothing is
// sent; no store is touched.
// Run: node contract-bold-style-regression.js
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
let pass = 0, fail = 0;
function t(name, cond, extra) {
  if (cond) pass++;
  else { fail++; console.error('FAIL:', name, extra || ''); }
}
function read(p) { return fs.readFileSync(path.join(__dirname, p), 'utf8'); }
const cs = require('./assets/contract-style.js');

function unesc(s) {
  return s.replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}
function strongs(html) {
  return [...html.matchAll(/<strong>([^<]*)<\/strong>/g)].map((x) => unesc(x[1]));
}
function stripTags(html) { return unesc(html.replace(/<[^>]+>/g, '')); }
function norm(s) { return String(s).replace(/\s+/g, ' ').trim(); }
// The two documented display differences, and only those.
function displayWords(s) {
  return norm(String(s).replace(/\*\*/g, '').replace(/^\s*#{1,6}\s+/gm, ''));
}

// ---- real Contracts-page code + real template texts ----
const contracts = read('contracts.html');
const ctx = { console };
vm.createContext(ctx);
vm.runInContext(read('assets/contract-templates.js'), ctx);
vm.runInContext(
  contracts.slice(contracts.indexOf('/* ==PURE== */'), contracts.indexOf('/* ==/PURE== */')) +
  contracts.slice(contracts.indexOf('function splitAgreementTitle'), contracts.indexOf('function detailHtml')),
  ctx);
const templates = {};
// The REAL page path (Dec 11, 2026 live failures): every template
// goes through contractTextForTemplate exactly as the Contracts
// page opens it — raw stored texts bypassed the signer/date fill
// and hid {{user.name}} printing literally on the paper.
for (const n of [...Object.keys(ctx.CC_CONTRACT_TEXTS), ...Object.keys(ctx.CC_PURCHASE_TEXTS),
                 'AGREEMENT TO PURCHASE REAL ESTATE FLORIDA']) {
  templates[n] = ctx.contractTextForTemplate({ name: n }, ctx.CC_CONTRACT_TEXTS).text;
}
const al = require('./netlify/functions/alabama-contracts');
for (const k of ['purchase', 'assignment', 'notice']) templates['ALABAMA ' + k] = al.templateTextForDisplay(k);

// Expected numbered sections per template (enumerated from the real
// texts Dec 10, 2026 — a template gaining/losing a section fails here
// loudly instead of silently shipping an unbolded heading).
const EXPECTED_SECTIONS = {
  'ASSIGNMENT AGREEMENT TO BUYER': 8,
  'ASSIGNMENT AGREEMENT TO BUYER — FINAL': 8,
  'AGREEMENT TO PURCHASE REAL ESTATE IN': 9,
  'AGREEMENT TO PURCHASE REAL ESTATE NC': 7,
  'AGREEMENT TO PURCHASE REAL ESTATE KC': 10,
  'AGREEMENT TO PURCHASE REAL ESTATE OH': 9,
  'WHOLESALER DISCLOSURE STATEMENT OH': 5,
  'BACK UP': 9,
  'REAL ESTATE AGREEMENT ADDENDUM': 3,
  'AGREEMENT TO PURCHASE REAL ESTATE  NC': 7,
  'AGREEMENT TO PURCHASE REAL ESTATE FLORIDA': 10,
  'ALABAMA purchase': 10,
  'ALABAMA assignment': 7,
  'ALABAMA notice': 0, // a notice letter — no numbered sections
};

const counts = {};
for (const [name, text] of Object.entries(templates)) {
  const parts = ctx.splitAgreementTitle(text);
  const html = cs.render(parts.rest);
  const bold = strongs(html);
  const numbered = bold.filter((b) => /^\d{1,2}\.\s/.test(b.trim()));
  counts[name] = numbered.length;

  t(name + ': centered title split by the page', Boolean(parts.title), parts.title);
  t(name + ': wording identical apart from markup',
    norm(stripTags(html)) === displayWords(parts.rest));
  t(name + ': every numbered heading bold (' + EXPECTED_SECTIONS[name] + ')',
    numbered.length === EXPECTED_SECTIONS[name] &&
    numbered.every((b, i) => b.trim().indexOf((i + 1) + '.') === 0),
    numbered.join(' | '));
  t(name + ': no heading swallows body text',
    numbered.every((b) => b.length <= 115 && !/\{\{/.test(b)), numbered.join(' | '));
  t(name + ': no whole paragraph bolded',
    bold.every((b) => b.length <= 120), bold.filter((b) => b.length > 120).join(' | '));
  t(name + ': no logo / letterhead / home address / email introduced',
    !/dpb-logo|We Buy Houses|\(203\) 565-7810|Burgundy Hill|troy00152@gmail\.com/i.test(html));
  t(name + ': no unescaped markup from the text',
    !/<(?!strong>|\/strong>)/.test(html));
  // Every dollar amount in the text is inside a <strong>.
  const money = [...parts.rest.matchAll(/\$\s?\{\{[^}]+\}\}|\$[\d,]+(?:\.\d{2})?/g)].map((x) => x[0]);
  t(name + ': all ' + money.length + ' dollar amounts bold',
    money.every((m) => bold.some((b) => b.includes(m))), money.join(' '));
  if (/Legal Description:/.test(parts.rest)) {
    t(name + ': Legal Description label bold, value still rendered',
      bold.some((b) => b.includes('Legal Description:')) &&
      /legal_description|Legal Description: As recorded/.test(stripTags(html)));
  }
  if (/SIGNATURES & EXECUTION:/.test(parts.rest)) {
    t(name + ': signatures heading bold', bold.includes('SIGNATURES & EXECUTION:'));
  }
  for (const label of ['SELLER 1:', 'SELLER 2:', 'BUYER:', 'ASSIGNOR:', 'ASSIGNEE (END BUYER):', 'ASSIGNEE:', 'SELLER:']) {
    if (new RegExp('(^|\\n)' + label.replace(/[()]/g, '\\$&')).test(parts.rest)) {
      t(name + ': ' + label + ' bold', bold.includes(label), bold.join(' | '));
    }
  }
  t(name + ': blank signature dates untouched',
    !/Date:\s*\d/.test(stripTags(html)) || /Date of Notice/.test(parts.rest));
}
console.log('numbered headings bolded per template:', JSON.stringify(counts));

// ---- the specific things Troy named ----
const fl = cs.render(ctx.splitAgreementTitle(templates['AGREEMENT TO PURCHASE REAL ESTATE FLORIDA']).rest);
t('Florida: run-in bold heading, body same line',
  /<strong>1\. PROPERTY DESCRIPTION:<\/strong> Seller agrees to sell/.test(fl));
t('Florida: purchase price heading + amount bold',
  fl.includes('<strong>2. PURCHASE PRICE &amp; METHOD OF PAYMENT:</strong>') &&
  strongs(fl).some((b) => b.includes('contract_price')));
t('Florida: closing terms bold + 30-day phrase bold',
  fl.includes('<strong>7. CLOSING TERMS &amp; CLOSING COSTS:</strong>') &&
  fl.includes('<strong>on or before thirty (30) days after the Effective Date</strong>'));
t('Florida: inspection period bold',
  strongs(fl).some((b) => /fifteen \(15\) day inspection and due diligence period/.test(b)));
t('Florida: seller name + buyer entity and/or assigns bold at first mention',
  strongs(fl).includes('{{contact.name}}') &&
  strongs(fl).includes('FITNESS LEAD MACHINE LLC and/or assigns'));
t('Florida: property/parcel/legal labels bold, values plain',
  ['Property Address:', 'Parcel ID:', 'Legal Description:'].every((l) => strongs(fl).includes(l)) &&
  !strongs(fl).some((b) => b.includes('full_address') || b.includes('legal_description')));
t('blank line shown between run-on sections',
  /\n\n<strong>2\. EARNEST MONEY DEPOSIT/.test(cs.render(
    ctx.splitAgreementTitle(templates['AGREEMENT TO PURCHASE REAL ESTATE NC']).rest)));

for (const name of ['ASSIGNMENT AGREEMENT TO BUYER', 'ASSIGNMENT AGREEMENT TO BUYER — FINAL']) {
  const html = cs.render(ctx.splitAgreementTitle(templates[name]).rest);
  t(name + ': $749 its own line, fee label + amount bold',
    /<strong>Administrative Transaction Fee \(see Section 4\):<\/strong> <strong>\$749\.00<\/strong>\n/.test(html));
  t(name + ': assignment fee / total price / earnest bold',
    ['Total Purchase Price to Assignee:', 'Assignment Fee Payable to Assignor:'].every((l) => strongs(html).includes(l)) &&
    strongs(html).includes('$2,000.00'));
  t(name + ': assignor/assignee blocks separate, Paula Thomas kept',
    /ASSIGNOR:/.test(stripTags(html)) && /ASSIGNEE \(END BUYER\):/.test(stripTags(html)) &&
    stripTags(html).includes('Paula Thomas'));
}

// Alabama locked language: bold on its own line (lists/party blocks are
// never joined, no colon invented), words verbatim.
const alp = cs.render(ctx.splitAgreementTitle(templates['ALABAMA purchase']).rest);
t('Alabama purchase: § 8-42-2 heading bold verbatim, no invented colon',
  strongs(alp).includes('7. ALABAMA EQUITABLE INTEREST & MARKETING DISCLOSURE (ALA. CODE § 8-42-2)') &&
  !stripTags(alp).includes('8-42-2):'));
t('Alabama purchase: price/earnest/closing/inspection bold',
  strongs(alp).includes('(a) Purchase Price:') && strongs(alp).includes('$100.00') &&
  strongs(alp).includes('3. CLOSING DATE') &&
  strongs(alp).some((b) => /fifteen \(15\) calendar days/.test(b)));
t('Alabama purchase: Seller 1 / Seller 2 / Buyer separate blocks',
  ['SELLER 1:', 'SELLER 2:', 'BUYER:'].every((l) => strongs(alp).includes(l)));
const aln = cs.render(ctx.splitAgreementTitle(templates['ALABAMA notice']).rest);
t('Alabama notice: labels bold, Paula signs, no Troy/860, acknowledgment intact',
  ['TO (SELLER):', 'FROM (BUYER / ASSIGNOR):', 'EFFECTIVE DATE OF ASSIGNMENT:', 'Property Address:']
    .every((l) => strongs(aln).includes(l)) &&
  /Paula Thomas, Authorized Representative\nFitness Lead Machine LLC\n\nACKNOWLEDGMENT OF RECEIPT BY SELLER \(Optional\):/.test(stripTags(aln)) &&
  !/Troy Thomas|860/.test(stripTags(aln)));
t('BACK UP: colon-less caps headings bold, body not swallowed',
  strongs(cs.render(ctx.splitAgreementTitle(templates['BACK UP']).rest))
    .includes('2. PURCHASE PRICE'));

// ---- a FILLED document (what a seller actually sees) ----
const filled = templates['AGREEMENT TO PURCHASE REAL ESTATE FLORIDA']
  .replace(/\{\{\s*contact\.name\s*\}\}/g, 'Jane Q. Seller')
  .replace(/\{\{\s*contact\.contract_price\s*\}\}/g, '40,000')
  .replace(/\{\{\s*contact\.emd_deposit\s*\}\}/g, '100.00')
  .replace(/\{\{\s*contact\.full_address\s*\}\}/g, '123 Test Street, Jacksonville, FL 32206')
  .replace(/\{\{\s*contact\.county\s*\}\}/g, 'Duval')
  .replace(/\{\{\s*contact\.apn\s*\}\}/g, '000000-0000')
  .replace(/\{\{\s*contact\.legal_description\s*\}\}/g, 'LOT 1 BLOCK 2 TEST SUBDIVISION');
const filledHtml = cs.render(cs.splitTitle(filled).rest);
t('filled: seller name bold at first mention', strongs(filledHtml).includes('Jane Q. Seller'));
t('filled: $40,000 and $100.00 bold',
  strongs(filledHtml).includes('$40,000') && strongs(filledHtml).includes('$100.00'));
t('filled: address / parcel / legal values plain but present',
  !strongs(filledHtml).some((b) => /123 Test Street|000000-0000|LOT 1 BLOCK 2/.test(b)) &&
  stripTags(filledHtml).includes('LOT 1 BLOCK 2 TEST SUBDIVISION'));
t('filled: wording identical apart from markup',
  norm(stripTags(filledHtml)) === displayWords(cs.splitTitle(filled).rest));

// ---- injection safety: text is escaped before any bold is wrapped ----
const evil = cs.render('1. PURCHASE PRICE: <script>alert(1)</script> $5,000 <img src=x onerror=y>');
t('injection: script/img escaped, heading + money still bold',
  !/<script|<img/.test(evil) && evil.includes('&lt;script&gt;') &&
  evil.includes('<strong>1. PURCHASE PRICE:</strong>') && evil.includes('<strong>$5,000</strong>'));

// ---- signing-page headings by kind (no PURCHASE CONTRACT over all) ----
const H = (kind, name, text) => cs.headingsFor(kind, name, text);
t('sign purchase: PURCHASE CONTRACT + agreement title',
  H('purchase', 'AGREEMENT TO PURCHASE REAL ESTATE FLORIDA', filled).h1 === 'PURCHASE CONTRACT' &&
  H('purchase', 'AGREEMENT TO PURCHASE REAL ESTATE FLORIDA', filled).h2 === 'AGREEMENT TO PURCHASE REAL ESTATE');
t('sign assignment: its own title, no purchase heading',
  H('assignment', 'ASSIGNMENT AGREEMENT TO BUYER — FINAL', templates['ASSIGNMENT AGREEMENT TO BUYER — FINAL']).h1 ===
    'ASSIGNMENT OF REAL ESTATE PURCHASE AND SALE AGREEMENT');
t('sign notice: title + § 8-42-2 subtitle',
  H('notice', 'ALABAMA NOTICE OF ASSIGNMENT', templates['ALABAMA notice']).h1 === 'NOTICE OF ASSIGNMENT OF EQUITABLE INTEREST' &&
  H('notice', 'ALABAMA NOTICE OF ASSIGNMENT', templates['ALABAMA notice']).h2 === '(PURSUANT TO CODE OF ALABAMA § 8-42-2)');
t('sign disclosure/addendum/backup: own titles',
  /WHOLESALER DISCLOSURE/.test(H('disclosure', 'WHOLESALER DISCLOSURE STATEMENT OH', templates['WHOLESALER DISCLOSURE STATEMENT OH']).h1) &&
  H('addendum', 'REAL ESTATE AGREEMENT ADDENDUM', templates['REAL ESTATE AGREEMENT ADDENDUM']).h1 === 'REAL ESTATE AGREEMENT ADDENDUM' &&
  H('purchase', 'BACK UP', templates['BACK UP']).h1 === 'BACK UP');
t('sign: kind derived from template name when an old document has none',
  H('', 'ASSIGNMENT AGREEMENT TO BUYER', templates['ASSIGNMENT AGREEMENT TO BUYER']).kind === 'assignment');

// ---- every surface wired to the one shared styler ----
const sign = read('sign.html');
const alSheet = read('assets/alabama-contracts.js');
const signFn = read('netlify/functions/cc-contract-sign.js');
t('contracts.html: styler loaded, both render spots white paper + bold body',
  contracts.includes('<script src="/assets/contract-style.js"></script>') &&
  (contracts.match(/cc-contract-paper/g) || []).length >= 2 &&
  (contracts.match(/contractBodyHtml\(parts\.rest\)/g) || []).length === 2);
t('sign.html: styler loaded, headings by kind, plain-text fallback kept',
  sign.includes('<script src="/assets/contract-style.js"></script>') &&
  sign.includes('CCContractStyle.headingsFor(doc.kind, doc.templateName, doc.contractText)') &&
  sign.includes('CCContractStyle.render(heads.rest)') &&
  sign.includes("textContent = stripTitle(doc.contractText)"));
t('signing server: public document carries kind',
  /kind: doc\.kind \|\| templateKind/.test(signFn));
t('alabama sheet: shared styler preview, plain <pre> gone',
  alSheet.includes("cs.src = '/assets/contract-style.js'") &&
  alSheet.includes('contractPreviewHtml(env.renderedText)') &&
  !alSheet.includes('<pre style="white-space:pre-wrap;background:var(--panel2)'));
t('style: clean white page, black Arial, 1.45 line-height, no logo',
  /\.cc-contract-paper\{background:#fff;color:#111/.test(cs.css) &&
  /font-family:Arial,Helvetica,sans-serif;font-size:16px;line-height:1\.45/.test(cs.css) &&
  !/logo|url\(/.test(cs.css));
t('stored text paths untouched: no styler in the signing store / signed copy',
  !signFn.includes('CCContractStyle') && signFn.includes('Content-Type: text/plain'));


// ---- Paula signs, no Troy name/number (Troy, Dec 11, 2026 12:03 AM ET:
// "Take my name off and the number Paula Thomas goes their") ----
const OLD_860 = /(?:\+?1[\s.-]?)?\(?860\)?[\s.-]?452[\s.-]?6497/;
for (const [name, text] of Object.entries(templates)) {
  const shown = stripTags(cs.render(ctx.splitAgreementTitle(text).rest));
  t(name + ': no Troy Thomas signer, no 860 variant rendered',
    !/Troy Thomas, Authorized Representative/.test(shown) && !OLD_860.test(shown) && !OLD_860.test(text));
}
t('Alabama purchase + assignment: Paula Thomas is the signer',
  ['ALABAMA purchase', 'ALABAMA assignment'].every((n) =>
    templates[n].includes('Name: Paula Thomas, Authorized Representative')));
t('Alabama: no buyer-phone default or fill-in left',
  !/452-6497|buyerPhone: '/.test(read('netlify/functions/alabama-contracts.js').replace(/\/\/.*$/gm, '')) &&
  !(al.fillinFields ? al.fillinFields('notice') : []).some((f) => f.key === 'buyerPhone'));
t('display backstop: an old stored notice shows Paula, no number, seller Troy untouched',
  cs.stripTroySigner('Sincerely,\n\n____\nTroy Thomas, Authorized Representative\nFitness Lead Machine LLC\n(860) 452-6497\n\nSeller: Troy Smith') ===
  'Sincerely,\n\n____\nPaula Thomas, Authorized Representative\nFitness Lead Machine LLC\n\nSeller: Troy Smith' &&
  !OLD_860.test(cs.stripTroySigner('x\n+1 860-452-6497\ny')) &&
  !OLD_860.test(cs.stripTroySigner('x\n8604526497\ny')));
t('signing server: same exact backstop at document creation',
  /paperTokens\(stripTroySigner\(stripContractLetterhead\(body && body\.contractText\)\)\)/.test(signFn));

// ---- Indiana cleaned right through (Troy, Dec 11, 2026 12:07 AM ET:
// "that Indianapolis contract ... is horrible ... everything so small") ----
// Root cause was shared, not Indiana-only CSS: 14px Georgia on a dark
// panel + collapsed Dec 7 capture (Indiana 24 lines / 3 blank lines).
const ind = templates['AGREEMENT TO PURCHASE REAL ESTATE IN'];
const indHtml = cs.render(ctx.splitAgreementTitle(ind).rest);
t('Indiana: blank line before every numbered section',
  [1,2,3,4,5,6,7,8,9].every((n) => new RegExp('\\n\\n<strong>' + n + '\\. ').test(indHtml) || n === 1 && /\n\n<strong>1\. /.test(indHtml)));
t('Indiana: property labels on their own lines, bold',
  /\n<strong>County:<\/strong>/.test(indHtml) &&
  /\n<strong>Parcel Identification Number \(PIN\):<\/strong>/.test(indHtml) &&
  /\n<strong>Legal Description:<\/strong> \{\{ contact\.legal_description \}\}/.test(indHtml));
t('Indiana: long-section sub-labels bold',
  ['Legal Representation:', 'Arm’s-Length Transaction:', 'Principal Capacity & Profit Disclosure:', 'Payment Terms:']
    .every((l) => strongs(indHtml).includes(l)));
t('Indiana: §9 names DocuSign-style e-signature, NO HighLevel anywhere',
  ind.includes('via electronic signature (such as DocuSign or similar platforms)') &&
  !/HighLevel|GoHighLevel|leadconnector/i.test(ind));
t('Indiana: no title company name/token to seller, no home address/email, blank dates',
  !/title_company|Burgundy Hill|troy00152@gmail\.com/i.test(ind) &&
  /Date: _{10,}/.test(ind) && !/Date:\s*\d/.test(ind));
t('Indiana: money fields are the contract price + EMD tokens, bold',
  strongs(indHtml).some((b) => b.includes('contact.contract_price')) &&
  strongs(indHtml).some((b) => b.includes('contact.emd_deposit')));
// Known capture gap, reported not guessed: Indiana §1 has County / PIN /
// Legal Description but NO property-address field (every other market
// has {{contact.full_address}}). This assertion fails loudly the day
// the address is added, so the gap can never be silently forgotten.
t('Indiana GAP still open: §1 has no property-address field (reported, not guessed)',
  !/full_address|Property Address:/.test(ind));
t('readable size everywhere: 16px/12pt desktop AND phone, 860px page, no sideways scroll',
  /font-size:16px;line-height:1\.45/.test(cs.css) &&
  /@media\(max-width:640px\)\{.*font-size:16px;line-height:1\.5/.test(cs.css) &&
  /max-width:860px/.test(cs.css) && /overflow-wrap:anywhere/.test(cs.css) &&
  !/font-size:(?:1[0-4](?:\.5)?px)/.test(cs.css));

t('Alabama notice merges complete with NO buyer phone supplied', (() => {
  const r = al.mergeTemplate('notice', { record: {}, fillins: {
    noticeDate: '2026-12-11', deliveryMethod: 'Email', sellerName: 'Jane Seller',
    sellerAddress: '1 Main St', sellerContact: 'jane@example.com', abContractDate: '2026-12-01',
    propertyAddress: '2 Oak St, Birmingham, AL 35212', assigneeName: 'End Buyer LLC',
    effectiveDate: '2026-12-17' } });
  return r.ok === true && r.missing.length === 0 &&
    r.text.includes('Paula Thomas, Authorized Representative') && !OLD_860.test(r.text) &&
    !r.text.includes('[Insert Phone Number]');
})());

// ---- Dec 11, 2026 live-verification failures (all 13 clicked) ----
// 1. {{user.name}} printed literally on IN/NC/KC/OH/disclosure/
// BACK UP/Addendum paper. Trace: fillTokens always filled Paula
// Thomas on the document/send path, but template previews bypassed
// it. Now the page, styler and signing server all fix the token.
for (const [name, text] of Object.entries(templates)) {
  const shown = stripTags(cs.render(ctx.splitAgreementTitle(text).rest));
  t(name + ': NO {{user.name}} / {{right_now.date}} on the paper',
    !/user\.name|right_now/.test(text) && !/user\.name|right_now/.test(shown));
  t(name + ': Paula Thomas is the signer on the paper', shown.includes('Paula Thomas'));
}
t('signer token can NEVER resolve to the logged-in user',
  ctx.paperTokens('Authorized Representative: {{user.name}}') === 'Authorized Representative: Paula Thomas' &&
  cs.paperTokens('{{ user.name }}') === 'Paula Thomas' &&
  !/currentUser|loggedIn|session.*name/i.test(read('contracts.html').slice(read('contracts.html').indexOf('function paperTokens'), read('contracts.html').indexOf('function paperTokens') + 400)));
t('document path: a filled Indiana document reads Paula, blank dates', (() => {
  const d = { name: 'AGREEMENT TO PURCHASE REAL ESTATE IN', sellerAddress: '1 TEST St',
    sellerCounty: 'Marion', contractPrice: '40000', sellerEmd: '100', sellerApn: '000',
    sellerLegal: 'LOT 1 TEST', recipients: [{ contactName: 'Jane Seller' }] };
  const txt = ctx.contractTextForDoc(d, ctx.CC_CONTRACT_TEXTS).text;
  return txt.includes('Authorized Representative: Paula Thomas   Title: Managing Member') &&
    !/user\.name|right_now|Troy Thomas/.test(txt) && /Date: _{10,}/.test(txt);
})());
t('signing server: paperTokens backstop at document creation',
  /function paperTokens/.test(signFn) && signFn.includes("'Paula Thomas'") &&
  /right_now\\\.date/.test(signFn));
// 2. Blank dates: Alabama Effective Date is a blank line in the
// preview AND a prepared merge (it used to pre-fill contract date).
t('Alabama purchase: Effective Date blank line, no token, no date',
  templates['ALABAMA purchase'].includes('entered into on ______________ ("Effective Date")') &&
  !/entered into on (January|February|March|April|May|June|July|August|September|October|November|December)/.test(templates['ALABAMA purchase']));
t('Alabama purchase MERGE: Effective Date stays blank with a contract date supplied', (() => {
  const r = al.mergeTemplate('purchase', { contractDate: '2026-12-11',
    record: { name: 'Jane Seller', address1: '1 Main St', city: 'Birmingham', state: 'AL',
      postalCode: '35212', phone: '2055550100', email: 'jane@example.com' },
    contractFields: { county: 'Jefferson', apn: '000', contractPrice: '40000', legal: 'LOT 1 TEST' },
    fillins: {} });
  return r.text.includes('entered into on ______________ ("Effective Date")') &&
    !/right_now|December 11, 2026/.test(r.text) && !r.missing.includes('right_now.date');
})());
// 3. Florida template paper: Seller 1 / Seller 2 / Buyer separate;
// a real single-seller document keeps NO blank Seller 2.
t('Florida template: Seller 1 / Seller 2 / Buyer blocks on the paper',
  /Seller 1: \{\{contact\.name\}\}[\s\S]*Seller 2: _{10,}[\s\S]*BUYER: FITNESS LEAD MACHINE LLC/.test(templates['AGREEMENT TO PURCHASE REAL ESTATE FLORIDA']));
t('Florida single-seller DOCUMENT: no blank Seller 2 (send logic untouched)',
  !/Seller 2:/.test(ctx.floridaPurchaseText({ sellerName: 'Jane Seller', address: '1 TEST St', legal: 'LOT 1', price: '$40,000', emd: '$100' })) &&
  /Seller 2: John Seller/.test(ctx.floridaPurchaseText({ sellerName: 'Jane Seller', coSellerName: 'John Seller', address: '1 TEST St', legal: 'LOT 1', price: '$40,000', emd: '$100' })));
// 4. $749 its own clear line item on every assignment.
t('Alabama assignment: $749 own line item, (c) sentence word for word',
  templates['ALABAMA assignment'].includes('(c) Administrative Transaction Fee: $749.00\nAssignee shall pay an administrative transaction coordination fee of Seven Hundred Forty-Nine Dollars ($749.00) to Fitness Lead Machine LLC at Closing.') &&
  /<strong>\(c\) Administrative Transaction Fee:<\/strong> <strong>\$749\.00<\/strong>\n/.test(cs.render(ctx.splitAgreementTitle(templates['ALABAMA assignment']).rest)));
t('$749 never on seller-facing paper',
  Object.entries(templates).filter(([n]) => !/assignment/i.test(n)).every(([, x]) => !/749/.test(x)));
// 5. Bold polish + titles.
for (const [name, text] of Object.entries(templates)) {
  const html = cs.render(ctx.splitAgreementTitle(text).rest);
  for (const l of ['Signature:', 'Date:', 'Printed Name:', 'Seller Signature:']) {
    if (stripTags(html).includes(l)) t(name + ': ' + l + ' label bold', strongs(html).some((b) => b.includes(l)));
  }
  t(name + ': Paula Thomas name bold', strongs(html).some((b) => b.includes('Paula Thomas')));
}
t('Addendum: ALL CAPS title, page + signing',
  ctx.splitAgreementTitle(templates['REAL ESTATE AGREEMENT ADDENDUM']).title === 'REAL ESTATE AGREEMENT ADDENDUM' &&
  cs.splitTitle(templates['REAL ESTATE AGREEMENT ADDENDUM']).title === 'REAL ESTATE AGREEMENT ADDENDUM');
t('NC: one agreement title on the paper (no duplicate in the body)',
  (templates['AGREEMENT TO PURCHASE REAL ESTATE NC'].match(/AGREEMENT TO PURCHASE REAL ESTATE/g) || []).length === 1 &&
  !/AGREEMENT TO PURCHASE REAL ESTATE/.test(ctx.splitAgreementTitle(templates['AGREEMENT TO PURCHASE REAL ESTATE NC']).rest));
t('Alabama purchase: locked title first, no extra heading above it',
  templates['ALABAMA purchase'].indexOf('REAL ESTATE PURCHASE AND SALE AGREEMENT (STATE OF ALABAMA)') === 0 &&
  ctx.splitAgreementTitle(templates['ALABAMA purchase']).title === 'REAL ESTATE PURCHASE AND SALE AGREEMENT (STATE OF ALABAMA)' &&
  !/^FITNESS LEAD MACHINE LLC$/m.test(templates['ALABAMA purchase'].split('\n').slice(0, 6).join('\n')));


console.log(`\ncontract-bold-style: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
