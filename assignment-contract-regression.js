'use strict';
/* Dec 15, 2026 — Troy pasted the buyer assignment contract and said
   set it up like that. Guards: verbatim template fills, $749 own
   line, buyer never sees seller contract price/fee split, legal
   description hard lock client + server, draft sends nothing. */
const assert = require('node:assert/strict');
const fs = require('fs');
const signFn = require('./netlify/functions/cc-contract-sign');
let n = 0;
const t = (name, fn) => { const r = fn(); if (r && r.then) return r.then(() => { n++; console.log('ok -', name); }); n++; console.log('ok -', name); };

const html = fs.readFileSync('contracts.html', 'utf8');
const pure = html.split('/* ==PURE== */')[1].split('/* ==/PURE== */')[0];
eval(fs.readFileSync('assets/contract-templates.js', 'utf8') + ';global.CC_CONTRACT_TEXTS = CC_CONTRACT_TEXTS;');
const ctx = {};
new Function('ctx', pure + '\nctx.assignmentValidate=assignmentValidate;ctx.assignmentRenderText=assignmentRenderText;ctx.assignmentDisplayHtml=assignmentDisplayHtml;')(ctx);

const F = {
  assignee_name: 'Jet Estate Properties LLC', buyer_email: 'buyer@example.com', buyer_phone: '9045550100',
  first_name: 'Brenda', last_name: 'Onfroy', address1: '2224 W 44th St', city: 'Jacksonville',
  state: 'FL', postal_code: '32209', apn: '086329-0000',
  legal_description: '18-26 39-1S-26E ROYAL TERRACE ADDN 2 LOT 4 BLK 3',
  original_agreement_date: 'December 11, 2026', original_closing_date: 'December 31, 2026',
  assignee_total_price: '49000', assignee_emd: '', title_company: 'Mockingbird Title', market: 'florida',
};
const TEMPLATE = CC_CONTRACT_TEXTS['ASSIGNMENT AGREEMENT TO BUYER — FINAL'];
const text = ctx.assignmentRenderText(TEMPLATE, F);

t('template is Troy Dec 15 text (no letterhead/phone/fee split)', () => {
  assert.ok(TEMPLATE.startsWith('ASSIGNMENT OF REAL ESTATE PURCHASE AND SALE AGREEMENT'));
  assert.ok(!/565-7810|Contract Purchase Price \(Original|Assignment Fee Payable/.test(TEMPLATE));
  assert.ok(/delivered directly by Assignor to the designated Closing Agency/.test(TEMPLATE));
});
t('render fills every merge field, EMD defaults $2,000', () => {
  assert.ok(!/\{\{\s*contact\./.test(text));
  assert.ok(text.includes('Jet Estate Properties LLC'));
  assert.ok(text.includes('2224 W 44th St, Jacksonville, FL 32209'));
  assert.ok(text.includes('086329-0000 / 18-26 39-1S-26E ROYAL TERRACE ADDN 2 LOT 4 BLK 3'));
  assert.ok(text.includes('Total Purchase Price to Assignee: $49,000.00'));
  assert.ok(text.includes('agreed amount: $2,000.00'));
  assert.ok(text.includes('Administrative Transaction Fee (see Section 4): $749.00'));
  assert.ok(text.includes('Name: Paula Thomas'));
  assert.ok(!/40,000/.test(text), 'seller contract price never shown');
});
t('validate: complete fields pass, missing legal blocks', () => {
  assert.deepEqual(ctx.assignmentValidate(F), []);
  const errs = ctx.assignmentValidate(Object.assign({}, F, { legal_description: '' }));
  assert.ok(errs.some((e) => /Legal description is required/.test(e)));
});
t('server validate: assignment ok; no legal / unrendered legal blocked', () => {
  const base = { templateName: 'ASSIGNMENT AGREEMENT TO BUYER — FINAL', contractText: text, seller1Name: F.assignee_name, legalDescription: F.legal_description };
  assert.equal(signFn.validateSigningDocument(base).ok, true);
  assert.equal(signFn.validateSigningDocument(Object.assign({}, base, { legalDescription: '' })).ok, false);
  assert.equal(signFn.validateSigningDocument(Object.assign({}, base, { contractText: text.replace(F.legal_description, 'LOT X') })).ok, false);
  assert.equal(signFn.validateSigningDocument(Object.assign({}, base, { contractText: text + '\nContract Purchase Price (Original Agreement): $40,000' })).ok, false);
});
t('signers: Assignee + Paula Assignor reserved', () => {
  const s = signFn.makeSigners({ seller1: F.assignee_name, seller2: '' }, 'assignment');
  assert.equal(s[0].label, 'Assignee');
  assert.equal(s[1].label, 'Assignor — Fitness Lead Machine LLC');
  assert.equal(s[1].name, 'Paula Thomas');
  assert.equal(s[1].status, 'reserved');
});

t('clean display: centered title, bold headings/money, $749 visible, no raw tokens', () => {
  const h = ctx.assignmentDisplayHtml(text);
  assert.ok(h.includes('text-align:center'));
  assert.ok(h.includes('<b>RECITALS</b>') || h.includes('font-weight:700'));
  assert.ok(h.includes('<b>$49,000.00</b>'));
  assert.ok(h.includes('<b>$749.00</b>'));
  assert.ok(!/\{\{/.test(h));
  assert.ok(!/assignment fee payable|contract purchase price \(original/i.test(h));
});

t('buyer signing = seller mechanism: token link, no password, one-tap prefill', () => {
  const sign = fs.readFileSync('sign.html', 'utf8');
  assert.ok(sign.includes("action=document&token="));
  assert.ok(sign.includes("action=sign"));
  assert.ok(!/type="password"/.test(sign));
  assert.ok(sign.includes("doc.kind === 'assignment'"));
  assert.ok(sign.includes('ASSIGNMENT AGREEMENT'));
});
t('signed render-back: legal + $749 present, no fee amount buyer-visible', () => {
  const doc = { contractText: text, templateName: 'ASSIGNMENT AGREEMENT TO BUYER — FINAL', propertyAddress: '2224 W 44th St', id: 'ccsign-test', signers: signFn.makeSigners({ seller1: F.assignee_name, seller2: '' }, 'assignment') };
  doc.signers[0].status = 'signed'; doc.signers[0].signedDate = '2026-12-15'; doc.signers[0].signedAt = '2026-12-15T18:00:00Z';
  const signed = signFn.signedContractText(doc);
  assert.ok(signed.includes(F.legal_description));
  assert.ok(signed.includes('$749.00'));
  assert.ok(!/assignment fee payable|contract purchase price \(original|\$40,000/i.test(signed));
  const pub = signFn.publicDocument(doc);
  assert.ok(!JSON.stringify(pub).includes('assignment_fee'));
});

(async () => {
  await t('draft create: stored, read back, legal rendered, nothing sent', async () => {
    const mem = new Map();
    const store = {
      get: async (k) => mem.get(k) || null,
      set: async (k, v) => { mem.set(k, v); },
      list: async () => ({ blobs: [...mem.keys()].map((key) => ({ key })) }),
    };
    const created = await signFn.createDocument({ headers: { host: 'leadmachineapp.com' } }, store, {
      draft: true, emailLink: false, smsLink: false,
      templateName: 'ASSIGNMENT AGREEMENT TO BUYER — FINAL', contractText: text,
      seller1Name: F.assignee_name, recipientEmail: F.buyer_email, recipientPhone: F.buyer_phone,
      propertyAddress: '2224 W 44th St, Jacksonville, FL 32209', price: '49000',
      legalDescription: F.legal_description, market: 'florida', assignment: F,
    }, {});
    assert.ok(!created.error, JSON.stringify(created.error));
    assert.equal(created.doc.draft, true);
    assert.equal(signFn.documentStatus(created.doc), 'draft');
    assert.equal(created.doc.email, null);
    assert.ok(!created.doc.sms);
    assert.ok(created.url.includes('/sign.html?token='));
    const pub = signFn.publicDocument(created.doc);
    assert.equal(pub.kind, 'assignment');
    assert.ok(!('assignment' in pub) && !('recipientEmail' in pub));
  });
  await t('draft with send flags refused', async () => {
    const mem = new Map();
    const store = { get: async (k) => mem.get(k) || null, set: async (k, v) => mem.set(k, v), list: async () => ({ blobs: [] }) };
    const created = await signFn.createDocument({ headers: { host: 'x' } }, store, {
      draft: true, smsLink: true, templateName: 'ASSIGNMENT AGREEMENT TO BUYER — FINAL',
      contractText: text, seller1Name: F.assignee_name, legalDescription: F.legal_description,
    }, {});
    assert.ok(created.error);
    assert.equal(mem.size, 0);
  });
  console.log(`\n${n} passed, 0 failed`);
})().catch((e) => { console.error(e); process.exit(1); });
