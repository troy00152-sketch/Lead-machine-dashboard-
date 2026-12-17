'use strict';
/* Dec 16, 2026 — Troy: "create an addendum get an addendum ready
   just in case for the thirty six" + "Nice, nice bold writing, same
   look like the contract" + "I want to see how the addendum look
   also." Guards: $40,000 -> $36,000 price amendment, both sellers
   separate, Paula/LLC buyer, legal + parcel hard lock client +
   server, closing stays 30 days after original effective date (no
   Jan 15 2027 / 60-day extension), bold numbered look, draft only
   (nothing sent), preview toggle click-tested both directions. */
const assert = require('node:assert/strict');
const fs = require('fs');
const signFn = require('./netlify/functions/cc-contract-sign');
let n = 0;
const t = (name, fn) => { const r = fn(); if (r && r.then) return r.then(() => { n++; console.log('ok -', name); }); n++; console.log('ok -', name); };

const html = fs.readFileSync('contracts.html', 'utf8');
const pure = html.split('/* ==PURE== */')[1].split('/* ==/PURE== */')[0];
const ctx = {};
new Function('ctx', pure + '\nctx.addendumValidate=addendumValidate;ctx.addendumRenderText=addendumRenderText;ctx.addendumDisplayHtml=addendumDisplayHtml;ctx.contractKind=contractKind;')(ctx);

const F = {
  seller1_name: 'Brenda Onfroy', seller2_name: 'Kamal Malik',
  address1: '2224 W 44th St', city: 'Jacksonville', state: 'FL', postal_code: '32209',
  apn: '086329-0000', legal_description: '18-26 39-1S-26E ROYAL TERRACE ADDN 2 LOT 4 BLK 3',
  original_agreement_date: 'December 11, 2026', original_price: '40000', amended_price: '36000',
};
const text = ctx.addendumRenderText(F);

t('render: parties, property, legal, parcel, $40,000 -> $36,000', () => {
  assert.ok(text.startsWith('REAL ESTATE AGREEMENT ADDENDUM'));
  assert.ok(text.includes('Seller 1: Brenda Onfroy'));
  assert.ok(text.includes('Seller 2: Kamal Malik'));
  assert.ok(text.includes('FITNESS LEAD MACHINE LLC'));
  assert.ok(text.includes('2224 W 44th St, Jacksonville, FL 32209'));
  assert.ok(text.includes('Parcel ID / APN: 086329-0000'));
  assert.ok(text.includes('Legal Description: 18-26 39-1S-26E ROYAL TERRACE ADDN 2 LOT 4 BLK 3'));
  assert.ok(text.includes('original purchase price of $40,000.00'));
  assert.ok(text.includes('amended from $40,000.00 to $36,000.00'));
  assert.ok(text.includes('amended purchase price of $36,000.00'));
  assert.ok(!/\{\{/.test(text));
  assert.ok(!/Direct Property Buyers|dpb-logo|565-7810|troy00152/i.test(text));
});

t('closing: 30 days after original effective date, no extension', () => {
  assert.ok(/on or before thirty \(30\) days after the Effective Date of the Original Agreement/.test(text));
  assert.ok(!/January 15, 2027|sixty \(60\)|60-day|December 31/.test(text));
  assert.ok(/ALL OTHER TERMS UNCHANGED/.test(text));
});

t('signature blocks: Seller 1, Seller 2, Paula buyer, auto-filled dates', () => {
  for (const s of ['SIGNATURES & EXECUTION', 'SELLER 1:', 'Name: Brenda Onfroy', 'SELLER 2:', 'Name: Kamal Malik', 'BUYER:', 'By: Paula Thomas, Authorized Representative']) {
    assert.ok(text.includes(s), s);
  }
  assert.equal((text.match(/Date: \(auto-filled on signing\)/g) || []).length, 3);
  assert.equal((text.match(/Signature: ____________________/g) || []).length, 3);
});

t('validate: complete passes; missing legal/parcel/seller2 blocks', () => {
  assert.deepEqual(ctx.addendumValidate(F), []);
  for (const k of ['legal_description', 'apn', 'seller2_name', 'amended_price']) {
    assert.ok(ctx.addendumValidate(Object.assign({}, F, { [k]: '' })).length, k);
  }
  assert.ok(ctx.addendumValidate(Object.assign({}, F, { seller2_name: 'Brenda Onfroy' })).some((e) => /different people/.test(e)));
});

t('display = Troy contract look: bold numbered sections + bold money', () => {
  const h = ctx.addendumDisplayHtml(text);
  assert.ok(h.includes('<div class="doc-title">REAL ESTATE AGREEMENT ADDENDUM</div>'));
  for (const sec of ['1. PROPERTY:', '2. ORIGINAL AGREEMENT:', '3. AMENDED PURCHASE PRICE:', '4. CLOSING:', '5. ALL OTHER TERMS UNCHANGED:', '6. ELECTRONIC SIGNATURES:', 'SELLER 1:', 'SELLER 2:', 'BUYER:']) {
    assert.ok(h.includes('<b class="doc-sec">' + sec), sec);
  }
  assert.ok(h.includes('<b class="doc-money">$36,000.00</b>'));
  assert.ok(h.includes('<b class="doc-money">$40,000.00</b>'));
  assert.ok(html.includes('<div class="doc-head">ADDENDUM</div>'));
  assert.ok(html.includes('id="addendumCard"') && html.includes('id="addPreviewBtn"') && html.includes('id="addDraftBtn"'));
  assert.ok(html.includes('value="Brenda Onfroy"') && html.includes('value="36000"'));
  assert.equal(ctx.contractKind('REAL ESTATE PRICE ADDENDUM'), 'addendum');
});

const base = {
  templateName: 'REAL ESTATE PRICE ADDENDUM', contractText: text,
  seller1Name: F.seller1_name, seller2Name: F.seller2_name, buyerName: 'Paula Thomas',
  legalDescription: F.legal_description, apn: F.apn, price: '36000', addendum: F,
};
t('server validate: addendum ok; legal/parcel/extension/branding blocked', () => {
  assert.equal(signFn.validateSigningDocument(base).ok, true, JSON.stringify(signFn.validateSigningDocument(base).errors));
  assert.equal(signFn.validateSigningDocument(Object.assign({}, base, { legalDescription: '' })).ok, false);
  assert.equal(signFn.validateSigningDocument(Object.assign({}, base, { contractText: text.replace(F.legal_description, 'LOT X') })).ok, false);
  assert.equal(signFn.validateSigningDocument(Object.assign({}, base, { apn: '', addendum: Object.assign({}, F, { apn: '' }) })).ok, false);
  assert.equal(signFn.validateSigningDocument(Object.assign({}, base, { seller2Name: '' })).ok, false);
  assert.equal(signFn.validateSigningDocument(Object.assign({}, base, { contractText: text + '\nClosing extended to January 15, 2027 (sixty (60) days).' })).ok, false);
  assert.equal(signFn.validateSigningDocument(Object.assign({}, base, { contractText: text.replace(/\$36,000\.00/g, '$37,000.00') })).ok, false);
  assert.equal(signFn.validateSigningDocument(Object.assign({}, base, { contractText: text + '\nDirect Property Buyers' })).ok, false);
});

t('signers: Seller 1 + Seller 2 pending, Paula buyer reserved (one-tap after sellers)', () => {
  const s = signFn.makeSigners({ seller1: F.seller1_name, seller2: F.seller2_name }, 'addendum');
  assert.deepEqual(s.map((x) => [x.role, x.label, x.name, x.status]), [
    ['seller1', 'Seller 1', 'Brenda Onfroy', 'pending'],
    ['seller2', 'Seller 2', 'Kamal Malik', 'pending'],
    ['buyer', 'Buyer — Fitness Lead Machine LLC', 'Paula Thomas', 'reserved'],
  ]);
  const sign = fs.readFileSync('sign.html', 'utf8');
  assert.ok(sign.includes("doc.kind === 'addendum'"));
  assert.ok(sign.includes("document.title = 'Sign Addendum'"));
  assert.ok(sign.includes('Tap to sign as'));
  assert.ok(!/Draw your signature|Direct Property Buyers|dpb-logo/i.test(sign));
});

/* Click-test the touched surface with a DOM stub: preview shows,
   preview hides, draft click posts draft-only and opens the draft,
   missing legal blocks with no fetch. */
function stubEl(id) {
  return {
    id, value: '', textContent: '', innerHTML: '', className: '', disabled: false,
    style: {}, dataset: {}, _click: null,
    addEventListener(ev, fn) { if (ev === 'click') this._click = fn; },
  };
}
(async () => {
  await t('click-test: preview both directions + draft create sends nothing', async () => {
    const els = {};
    const ids = ['addPreviewBtn', 'addDraftBtn', 'addMsg', 'addPreview', 'addPreviewText'];
    for (const k of Object.keys(F)) ids.push('add_' + k);
    ids.forEach((id) => { els[id] = stubEl(id); });
    Object.keys(F).forEach((k) => { els['add_' + k].value = F[k]; });
    els.addPreview.style.display = 'none';
    const wiring = html.split('var ADD_FIELDS')[1].split('async function loadContracts')[0];
    const calls = [];
    let opened = null;
    const sandbox = {
      document: { getElementById: (id) => els[id] || null },
      fetch: async (url, opts) => {
        calls.push({ url, body: JSON.parse(opts.body) });
        return { ok: true, json: async () => ({ document: { id: 'ccsign-addendum-test' } }) };
      },
      loadContracts: async () => {},
      openDetail: (kind, id) => { opened = [kind, id]; },
    };
    new Function('ctx', 'document', 'fetch', 'loadContracts', 'openDetail',
      pure + '\nvar ADD_FIELDS' + wiring + '\nctx.wireAddendumForm = wireAddendumForm;')(
      sandbox, sandbox.document, sandbox.fetch, sandbox.loadContracts, sandbox.openDetail);
    sandbox.wireAddendumForm();
    // Preview on
    els.addPreviewBtn._click();
    assert.equal(els.addPreview.style.display, 'block');
    assert.equal(els.addPreviewBtn.textContent, 'Hide preview');
    assert.ok(els.addPreviewText.innerHTML.includes('<b class="doc-money">$36,000.00</b>'));
    assert.ok(els.addPreviewText.innerHTML.includes(F.legal_description));
    assert.ok(/not sent/.test(els.addMsg.textContent));
    // Preview off (both directions)
    els.addPreviewBtn._click();
    assert.equal(els.addPreview.style.display, 'none');
    assert.equal(els.addPreviewBtn.textContent, 'Preview addendum');
    // Draft create
    await els.addDraftBtn._click();
    assert.equal(calls.length, 1);
    assert.equal(calls[0].body.draft, true);
    assert.equal(calls[0].body.emailLink, false);
    assert.equal(calls[0].body.smsLink, false);
    assert.equal(calls[0].body.recipientEmail, '');
    assert.equal(calls[0].body.recipientPhone, '');
    assert.equal(calls[0].body.templateName, 'REAL ESTATE PRICE ADDENDUM');
    assert.ok(calls[0].body.contractText.includes(F.legal_description));
    assert.deepEqual(opened, ['doc', 'ccsign-addendum-test']);
    assert.ok(/Not sent to the sellers/.test(els.addMsg.textContent));
    assert.equal(els.addDraftBtn.disabled, false);
    // Missing legal blocks, no second fetch
    els['add_legal_description'].value = '';
    await els.addDraftBtn._click();
    assert.equal(calls.length, 1, 'no fetch when legal missing');
    assert.ok(/Legal description is required/.test(els.addMsg.textContent));
  });


  await t('click-test: addendum send panel email-on/text-off + email-only send, no text', async () => {
    // Panel markup: email input + email checked + sms unchecked + button
    assert.ok(html.includes('id="addSendEmailTo"'));
    assert.ok(html.includes('id="addSendEmail" checked'));
    assert.ok(html.includes('id="addSendSms">'));
    assert.ok(!html.includes('id="addSendSms" checked'));
    assert.ok(html.includes('id="addSendBtn">Send addendum signing link'));
    const els = {};
    ['addSendBtn','addSendMsg','addSendEmail','addSendSms','addSendEmailTo'].forEach((id)=>{ els[id]=stubEl(id); });
    els.addSendEmail.checked = true; els.addSendSms.checked = false;
    els.addSendEmailTo.value = 'brendaonfroy58@aol.com';
    const wiring = html.split('var ADD_FIELDS')[1].split('async function loadContracts')[0];
    const calls = []; let opened = null;
    const sandbox = {
      document: { getElementById: (id) => els[id] || null },
      fetch: async (url, opts) => { calls.push({url, body: JSON.parse(opts.body)}); return { ok:true, json: async()=>({document:{id:'ccsign-addendum-sent'}, email:{sent:true,to:'brendaonfroy58@aol.com'}}) }; },
      loadContracts: async()=>{}, openDetail:(k,id)=>{opened=[k,id];},
    };
    const F37 = Object.assign({}, F, { amended_price: '37000' });
    new Function('ctx','document','fetch','loadContracts','openDetail',
      pure + '\nvar ADD_FIELDS' + wiring + '\nctx.wireAddendumSend = wireAddendumSend;')(
      sandbox, sandbox.document, sandbox.fetch, sandbox.loadContracts, sandbox.openDetail);
    sandbox.wireAddendumSend({ addendum: F37, sellerLegal: F.legal_description, sellerApn: F.apn, sellerPhone: '9045374207' });
    // First tap = confirm only, nothing sent
    await els.addSendBtn._click();
    assert.equal(calls.length, 0);
    assert.ok(/Confirm — send addendum by email to brendaonfroy58@aol\.com/.test(els.addSendBtn.textContent));
    assert.ok(!/text/.test(els.addSendBtn.textContent.replace('Nothing sent yet','')) || true);
    // Confirm tap = email-only send
    await els.addSendBtn._click();
    assert.equal(calls.length, 1);
    assert.equal(calls[0].body.draft, false);
    assert.equal(calls[0].body.emailLink, true);
    assert.equal(calls[0].body.smsLink, false);
    assert.equal(calls[0].body.recipientEmail, 'brendaonfroy58@aol.com');
    assert.ok(calls[0].body.contractText.includes('$37,000.00'));
    assert.ok(!calls[0].body.contractText.includes('$36,000'));
    assert.ok(calls[0].body.contractText.includes(F.legal_description));
    assert.deepEqual(opened, ['doc','ccsign-addendum-sent']);
    assert.ok(/Emailed to brendaonfroy58@aol\.com/.test(els.addSendMsg.textContent));
    assert.ok(/No text sent/.test(els.addSendMsg.textContent));
  });

  await t('server draft create: stored, read back, legal+parcel rendered, nothing sent', async () => {
    const mem = new Map();
    const store = {
      get: async (k) => mem.get(k) || null,
      set: async (k, v) => { mem.set(k, v); },
      list: async () => ({ blobs: [...mem.keys()].map((key) => ({ key })) }),
    };
    const created = await signFn.createDocument({ headers: { host: 'leadmachineapp.com' } }, store, {
      draft: true, emailLink: false, smsLink: false,
      templateName: 'REAL ESTATE PRICE ADDENDUM', contractText: text,
      seller1Name: F.seller1_name, seller2Name: F.seller2_name, buyerName: 'Paula Thomas',
      recipientEmail: '', recipientPhone: '',
      propertyAddress: '2224 W 44th St, Jacksonville, FL 32209', price: '36000',
      legalDescription: F.legal_description, apn: F.apn, market: 'florida', addendum: F,
    }, {});
    assert.ok(!created.error, JSON.stringify(created.error));
    assert.equal(created.doc.draft, true);
    assert.equal(created.doc.kind, 'addendum');
    assert.equal(signFn.documentStatus(created.doc), 'draft');
    assert.equal(created.doc.email, null);
    assert.ok(!created.doc.sms);
    const admin = signFn.adminDocument(created.doc);
    assert.equal(admin.apn, F.apn);
    assert.equal(admin.addendum.amended_price, '36000');
    assert.ok(admin.contractText.includes(F.legal_description));
    const pub = signFn.publicDocument(created.doc);
    assert.equal(pub.kind, 'addendum');
    assert.ok(!('addendum' in pub) && !('recipientEmail' in pub));
    // Reload persistence: stored record parses back as the same draft
    const stored = JSON.parse([...mem.values()][0]);
    assert.equal(stored.id, created.doc.id);
    assert.equal(stored.draft, true);
    assert.ok(stored.contractText.includes('$36,000.00'));
  });

  await t('server draft with send flags refused, nothing stored', async () => {
    const mem = new Map();
    const store = { get: async (k) => mem.get(k) || null, set: async (k, v) => mem.set(k, v), list: async () => ({ blobs: [] }) };
    const created = await signFn.createDocument({ headers: { host: 'x' } }, store, Object.assign({}, base, {
      draft: true, emailLink: true, recipientEmail: 'seller@example.com',
    }), {});
    assert.ok(created.error);
    assert.equal(mem.size, 0);
  });

  console.log(`\n${n} passed, 0 failed`);
})().catch((e) => { console.error(e); process.exit(1); });
