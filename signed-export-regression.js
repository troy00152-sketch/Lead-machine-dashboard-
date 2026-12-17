'use strict';
/* Dec 17, 2026 — signed downloads for title showed blank
   Signature/Date lines (purchase/addendum/assignment). Guards:
   signed export renders /s/ name + signed date in every signed
   block + signature record, client download/display/print and
   server completion attachment share it, unsigned stays blank. */
const assert = require('node:assert/strict');
const fs = require('fs');
const signFn = require('./netlify/functions/cc-contract-sign');
let n = 0;
const t = (name, fn) => { fn(); n++; console.log('ok -', name); };

const html = fs.readFileSync('contracts.html', 'utf8');
const pure = html.split('/* ==PURE== */')[1].split('/* ==/PURE== */')[0];
const ctx = {};
new Function('ctx', pure + '\nctx.signedExportText=signedExportText;ctx.contractDownloadText=contractDownloadText;ctx.floridaPurchaseText=floridaPurchaseText;ctx.addendumRenderText=addendumRenderText;ctx.assignmentRenderText=assignmentRenderText;')(ctx);
const templates = fs.readFileSync('assets/contract-templates.js', 'utf8');
const asgTemplate = JSON.parse(templates.match(/"ASSIGNMENT AGREEMENT TO BUYER — FINAL": ("(?:[^"\\]|\\.)*")/)[1]);

const S = (role, label, name, date) => ({ role, label, name, status: 'signed', typedName: name, signedDate: date, signedAt: date + 'T15:00:00.000Z' });
const purchaseText = ctx.floridaPurchaseText({ sellerName: 'Brenda Onfroy', coSellerName: 'Kamal Malik', address: '2224 W 44th St, Jacksonville, FL 32209', legal: '18-26 39-1S-26E ROYAL TERRACE ADDN 2 LOT 4 BLK 3', apn: '086329-0000', county: 'Duval', price: '40000', emd: '100' });
const addendumText = ctx.addendumRenderText({ seller1_name: 'Brenda Onfroy', seller2_name: 'Kamal Malik', address1: '2224 W 44th St', city: 'Jacksonville', state: 'FL', postal_code: '32209', apn: '086329-0000', legal_description: '18-26 39-1S-26E ROYAL TERRACE ADDN 2 LOT 4 BLK 3', original_agreement_date: 'December 11, 2026', original_price: '40000', amended_price: '37000' });
const assignmentText = ctx.assignmentRenderText(asgTemplate, { assignee_name: 'LAX property partners LLC', assignee_signer_name: 'Jakob Mahler', address1: '2224 W 44th St', city: 'Jacksonville', state: 'FL', postal_code: '32209', apn: '086329-0000', legal_description: '18-26 39-1S-26E ROYAL TERRACE ADDN 2 LOT 4 BLK 3', original_agreement_date: 'December 11, 2026', original_closing_date: 'January 5, 2027', assignee_total_price: '40000', assignee_emd: '2000', title_company: 'Mockingbird Title' });

const sellers = [S('seller1', 'Seller 1', 'Brenda Onfroy', '2026-12-11'), S('seller2', 'Seller 2', 'Kamal Malik', '2026-12-11'), S('buyer', 'Buyer — Fitness Lead Machine LLC', 'Paula Thomas', '2026-12-11')];
const addSigners = [S('seller1', 'Seller 1', 'Brenda Onfroy', '2026-12-16'), S('seller2', 'Seller 2', 'Kamal Malik', '2026-12-17'), S('buyer', 'Buyer — Fitness Lead Machine LLC', 'Paula Thomas', '2026-12-17')];
const asgSigners = [S('seller1', 'Assignee', 'Jakob Mahler', '2026-12-17'), S('buyer', 'Assignor — Fitness Lead Machine LLC', 'Paula Thomas', '2026-12-17')];

function assertFullySigned(out, pairs) {
  for (const [name, date] of pairs) {
    assert.ok(out.includes('/s/ ' + name + ' (electronically signed)'), name + ' /s/');
    assert.ok(out.includes('Date: ' + date), name + ' date ' + date);
    assert.ok(out.includes(name + ' — signed ' + date), name + ' record');
  }
  assert.ok(!/Signature:\s*_+/.test(out), 'no blank signature lines');
  assert.ok(!/Date:\s*(_+|\(auto-filled)/.test(out), 'no blank/auto date lines');
  assert.ok(out.includes('ELECTRONIC SIGNATURE RECORD'));
}

t('purchase download shape: all 3 signatures + dates rendered', () => {
  const out = ctx.signedExportText(purchaseText, { id: 'ccsign-p', name: 'AGREEMENT TO PURCHASE REAL ESTATE FLORIDA', nativeSigners: sellers, sellerAddress: '2224 W 44th St' });
  assertFullySigned(out, [['Brenda Onfroy', '2026-12-11'], ['Kamal Malik', '2026-12-11'], ['Paula Thomas', '2026-12-11']]);
  assert.ok(out.includes('$40,000.00') && out.includes('086329-0000'));
});
t('addendum: Brenda 12-16, Kamal + Paula 12-17, $37,000 preserved', () => {
  const out = ctx.signedExportText(addendumText, { id: 'ccsign-a', nativeSigners: addSigners });
  assertFullySigned(out, [['Brenda Onfroy', '2026-12-16'], ['Kamal Malik', '2026-12-17'], ['Paula Thomas', '2026-12-17']]);
  assert.ok(out.includes('$37,000.00'));
});
t('assignment: Jakob + Paula /s/ inserted, dates filled, $40,000 + $749 terms untouched', () => {
  const out = ctx.signedExportText(assignmentText, { id: 'ccsign-j', nativeSigners: asgSigners });
  assertFullySigned(out, [['Jakob Mahler', '2026-12-17'], ['Paula Thomas', '2026-12-17']]);
  assert.ok(out.includes('Total Purchase Price to Assignee: $40,000.00'));
  assert.ok(out.includes('Administrative Transaction Fee (see Section 4): $749.00'));
  assert.ok(!/Brenda|Onfroy|Kamal/.test(out), 'no seller name leaks into assignment export');
});
t('server signedContractText matches: purchase + assignment', () => {
  assertFullySigned(signFn.signedContractText({ id: 'x', templateName: 'FL', contractText: purchaseText, signers: sellers }),
    [['Brenda Onfroy', '2026-12-11'], ['Kamal Malik', '2026-12-11'], ['Paula Thomas', '2026-12-11']]);
  assertFullySigned(signFn.signedContractText({ id: 'y', templateName: 'ASG', contractText: assignmentText, signers: asgSigners }),
    [['Jakob Mahler', '2026-12-17'], ['Paula Thomas', '2026-12-17']]);
});
t('partially signed: signed filled, pending stays blank + named pending', () => {
  const partial = [sellers[0], { role: 'seller2', label: 'Seller 2', name: 'Kamal Malik', status: 'pending', signedDate: '', signedAt: '' }, { role: 'buyer', label: 'Buyer', name: 'Paula Thomas', status: 'reserved', signedDate: '', signedAt: '' }];
  const out = ctx.signedExportText(purchaseText, { nativeSigners: partial });
  assert.ok(out.includes('/s/ Brenda Onfroy'));
  assert.ok(!out.includes('/s/ Kamal Malik') && !out.includes('/s/ Paula Thomas'));
  assert.ok(out.includes('Kamal Malik — pending') && out.includes('Paula Thomas — reserved'));
});
t('unsigned/draft export unchanged — nothing invented', () => {
  const out = ctx.signedExportText(purchaseText, { nativeSigners: sellers.map((s) => ({ ...s, status: 'pending', signedDate: '', signedAt: '' })) });
  assert.equal(out, purchaseText);
});
t('download + display + print wiring uses signed export', () => {
  assert.ok(html.includes('text: signedExportText(ct.text, d)'), 'download');
  assert.ok(html.includes('signedExportText(ct0.text, d)'), 'detail display');
  assert.ok(html.includes('onclick="printCurrentContract()"') && html.includes('Print / Save PDF'), 'print button');
  assert.ok(html.includes('file = contractDownloadText(allDocs[i])'), 'print shares download text');
  assert.ok(!html.includes('date blank until signer enters it'), 'no stale typed-date wording');
});
console.log('\n' + n + '/' + n + ' signed-export tests passed');
t('title print/PDF: BIG BOLD numbered sections, signatures+dates, terms preserved', () => {
  const ctx2 = {};
  new Function('ctx', pure + '\nctx.contractPrintHtml=contractPrintHtml;ctx.signedExportText=signedExportText;')(ctx2);
  const p = ctx2.contractPrintHtml(ctx.signedExportText(purchaseText, { nativeSigners: sellers }), 'purchase');
  assert.ok(p.includes('font-weight:700') && p.includes('font-size:13.5pt'), 'big bold body');
  assert.ok(p.includes('<h1>AGREEMENT TO PURCHASE REAL ESTATE</h1>'));
  for (const h of ['<h2>1. PROPERTY DESCRIPTION:</h2>', '<h2>2. PURCHASE PRICE', '<h2>10. GOVERNING LAW']) assert.ok(p.includes(h), h);
  assert.ok(p.includes('sig-line') && p.includes('/s/ Brenda Onfroy') && p.includes('Date: 2026-12-11'));
  const a = ctx2.contractPrintHtml(ctx.signedExportText(addendumText, { nativeSigners: addSigners }), 'addendum');
  for (const h of ['<h2>1. PROPERTY:</h2>', '<h2>3. AMENDED PURCHASE PRICE:</h2>', '<h2>6. ELECTRONIC SIGNATURES:</h2>']) assert.ok(a.includes(h), h);
  assert.ok(a.includes('/s/ Kamal Malik') && a.includes('Date: 2026-12-17'));
  const j = ctx2.contractPrintHtml(ctx.signedExportText(assignmentText, { nativeSigners: asgSigners }), 'assignment');
  for (const h of ['<h2>1. ASSIGNMENT OF RIGHTS:</h2>', '<h2>2. TOTAL PURCHASE PRICE', '<h2>3. EARNEST MONEY DEPOSIT (EMD):</h2>', '<h2>4. ADMINISTRATIVE FEE:</h2>', '<h2>8. GOVERNING LAW:</h2>']) assert.ok(j.includes(h), h);
  assert.ok(j.includes('/s/ Jakob Mahler') && j.includes('/s/ Paula Thomas'));
  assert.ok(!/<pre>/.test(p + a + j), 'no plain pre print');
  assert.ok(html.includes('contractPrintHtml(file.text, file.filename)'), 'print button uses formatter');
});
console.log('signed-export-regression: ' + n + ' passed');
