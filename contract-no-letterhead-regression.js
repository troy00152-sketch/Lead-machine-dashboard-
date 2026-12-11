// contract-no-letterhead-regression.js — Troy, Dec 10, 2026 11:41 PM ET:
// "Want that text letter head off too" (direct yes after the house-logo
// removal verified live the same night). Contracts go to the title
// company and they save these documents — clean paper, centered title
// first, no logo, no text letterhead. App/website/email/LOI branding
// stays. Behavioral where it counts: the real template texts, the real
// Contracts-page title splitter, and a real signing-document creation
// (in-memory store, nothing sent) are exercised, not just grepped.
// Run: node contract-no-letterhead-regression.js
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
const LETTERHEAD = /We Buy Houses — Cash, As-Is|WE BUY HOUSES — CASH, AS-IS|\(203\) 565-7810/;
const OLD_BOLD = '**Direct Property Buyers**\nWe Buy Houses — Cash, As-Is\n(203) 565-7810\n\n';
const OLD_PLAIN = 'Direct Property Buyers\nWe Buy Houses — Cash, As-Is\n(203) 565-7810\n\n';

// ---- real Contracts-page code (pure block + title splitter) ----
const contracts = read('contracts.html');
const ctx = { console };
vm.createContext(ctx);
vm.runInContext(read('assets/contract-templates.js'), ctx);
vm.runInContext(
  contracts.slice(contracts.indexOf('/* ==PURE== */'), contracts.indexOf('/* ==/PURE== */')) +
  contracts.slice(contracts.indexOf('function splitAgreementTitle'), contracts.indexOf('function detailHtml')),
  ctx);

// ---- the two assignment templates that carried the letterhead ----
const texts = ctx.CC_CONTRACT_TEXTS;
t('both assignment templates present',
  Boolean(texts['ASSIGNMENT AGREEMENT TO BUYER'] && texts['ASSIGNMENT AGREEMENT TO BUYER — FINAL']));
for (const name of Object.keys(texts)) {
  const s = texts[name];
  t(name + ': no letterhead/tagline/buyers phone anywhere', !LETTERHEAD.test(s));
  t(name + ': no Direct Property Buyers header', !s.includes('Direct Property Buyers'));
  t(name + ': starts straight with the agreement title, no blank gap',
    /^(# )?ASSIGNMENT OF REAL ESTATE PURCHASE AND SALE AGREEMENT\n\nTHIS ASSIGNMENT AGREEMENT/.test(s),
    JSON.stringify(s.slice(0, 90)));
  const parts = ctx.splitAgreementTitle(s);
  t(name + ': renderer centers the exact title',
    parts.title === 'ASSIGNMENT OF REAL ESTATE PURCHASE AND SALE AGREEMENT' && !/^\s/.test(parts.rest));
  // Locked money/wording untouched.
  t(name + ': $749 still its own separate line',
    s.includes('Administrative Transaction Fee (see Section 4): $749.00') &&
    s.includes('Administrative Transaction Fee of $749.00 to Assignor'));
  t(name + ': sections 1-8 intact',
    [1, 2, 3, 4, 5, 6, 7, 8].every((n) => new RegExp('(^|\\n)(\\*\\*)?' + n + '\\. ').test(s)));
  t(name + ': legal description line intact', s.includes('Parcel ID / Legal Description:'));
  t(name + ': assignor/assignee signature blocks intact',
    /ASSIGNOR:/.test(s) && /ASSIGNEE \(END BUYER\):/.test(s) && s.includes('Paula Thomas'));
  t(name + ': no home address/email', !/Burgundy Hill|troy00152@gmail\.com/i.test(s));
}

// ---- every other stored contract text: clean + centered title ----
for (const name of Object.keys(ctx.CC_PURCHASE_TEXTS)) {
  const s = ctx.CC_PURCHASE_TEXTS[name];
  t(name + ': no letterhead', !LETTERHEAD.test(s) && !s.includes('Direct Property Buyers'));
  const parts = ctx.splitAgreementTitle(s);
  t(name + ': centered title split, no blank gap', Boolean(parts.title) && !/^\s/.test(parts.rest), parts.title);
  // Addendum title displays ALL CAPS (Troy Dec 11, 2026) — case of
  // that one title only; every other word byte-identical.
  t(name + ': display split loses no words',
    (parts.title + ' ' + (parts.subtitle || '') + ' ' + parts.rest).replace(/\s+/g, ' ').trim() ===
    s.replace(/^# /, '').replace(/^Real Estate Agreement Addendum/, 'REAL ESTATE AGREEMENT ADDENDUM').replace(/\s+/g, ' ').trim());
}
const fl = ctx.contractTextForTemplate({ name: 'AGREEMENT TO PURCHASE REAL ESTATE FLORIDA' }, texts);
t('Florida purchase: no letterhead, title first',
  !LETTERHEAD.test(fl.text) && fl.text.indexOf('AGREEMENT TO PURCHASE REAL ESTATE') === 0);
t('Ohio disclosure: statutory words intact after centered title',
  ctx.splitAgreementTitle(ctx.CC_PURCHASE_TEXTS['WHOLESALER DISCLOSURE STATEMENT OH']).rest
    .indexOf('REQUIRED BY OHIO LAW:') === 0);

// ---- Alabama (locked language; body phone is NOT letterhead) ----
const al = require('./netlify/functions/alabama-contracts');
for (const key of ['purchase', 'assignment', 'notice']) {
  const s = al.templateTextForDisplay(key);
  t('Alabama ' + key + ': no letterhead', !LETTERHEAD.test(s) && !s.includes('Direct Property Buyers'));
  const parts = ctx.splitAgreementTitle(s);
  t('Alabama ' + key + ': centered title split, no blank gap',
    Boolean(parts.title) && !/^\s/.test(parts.rest), parts.title);
}
const notice = ctx.splitAgreementTitle(al.templateTextForDisplay('notice'));
t('Alabama notice: § 8-42-2 subtitle kept, centered under title',
  notice.subtitle === '(PURSUANT TO CODE OF ALABAMA § 8-42-2)');
// SUPERSEDED Dec 11, 2026 12:03 AM ET (Troy, chat + screenshot: "Take
// my name off and the number Paula Thomas goes their") — the phone this
// suite once asserted KEPT is now off, and Paula Thomas signs.
t('Alabama notice: Paula Thomas signs, no Troy name, no 860 number',
  /Paula Thomas, Authorized Representative\nFitness Lead Machine LLC\n\nACKNOWLEDGMENT/.test(al.templateTextForDisplay('notice')) &&
  !/Troy Thomas|452-6497/.test(al.templateTextForDisplay('notice')));
t('Alabama §8-42-2 disclosure intact',
  (al.templateTextForDisplay('purchase').match(/8-42-2/g) || []).length >= 2);

// ---- backstop: older stored / cached text can never show it again ----
t('strip: bold variant removed, title first',
  ctx.stripContractLetterhead(OLD_BOLD + '# ASSIGNMENT X') === '# ASSIGNMENT X');
t('strip: plain variant removed, title first',
  ctx.stripContractLetterhead(OLD_PLAIN + 'ASSIGNMENT X') === 'ASSIGNMENT X');
t('strip: a phone inside the body is untouched',
  ctx.stripContractLetterhead('TITLE\n\nCall (203) 565-7810 about closing.') ===
  'TITLE\n\nCall (203) 565-7810 about closing.');
t('old stored document renders clean on the Contracts page',
  !LETTERHEAD.test(ctx.contractTextForDoc(
    { name: 'ASSIGNMENT AGREEMENT TO BUYER — FINAL', nativeText: OLD_PLAIN + texts['ASSIGNMENT AGREEMENT TO BUYER — FINAL'] },
    texts).text));
t('contracts.html: subtitle centered in both render spots',
  (contracts.match(/text-align:center;font-size:14px;font-weight:700/g) || []).length === 2);
t('contracts.html: centered title in both render spots',
  (contracts.match(/text-align:center;font-size:18px;font-weight:700;margin:6px 0 2px/g) || []).length === 2);

// ---- signing view + signed copy ----
const sign = read('sign.html');
t('sign.html: no letterhead/tagline/phone', !LETTERHEAD.test(sign));
t('sign.html: centered headings intact',
  sign.includes('<h1>PURCHASE CONTRACT</h1>') && /h1\{text-align:center/.test(sign));

(async () => {
  const signFn = require('./netlify/functions/cc-contract-sign');
  t('server strip exported and exact',
    signFn.stripContractLetterhead(OLD_PLAIN + 'ASSIGNMENT X') === 'ASSIGNMENT X' &&
    signFn.stripContractLetterhead(OLD_BOLD + '# ASSIGNMENT X') === '# ASSIGNMENT X');
  // A cached page submits the OLD letterhead text: the created signing
  // document (and therefore the signed copy, which prints contractText
  // verbatim) must still be clean paper. In-memory store; no email/SMS.
  const filled = texts['ASSIGNMENT AGREEMENT TO BUYER — FINAL']
    .replace(/\{\{[^}]+\}\}/g, 'Filled Value');
  const store = { data: {}, async set(k, v) { this.data[k] = v; }, async get(k) { return this.data[k] || null; } };
  const created = await signFn.createDocument({ headers: {} }, store, {
    templateName: 'ASSIGNMENT AGREEMENT TO BUYER — FINAL',
    seller1Name: 'End Buyer LLC',
    contractText: OLD_PLAIN + filled,
    propertyAddress: '1 Clean Paper Way',
  }, {});
  t('signing document created', Boolean(created.doc), JSON.stringify(created.error || '').slice(0, 200));
  if (created.doc) {
    t('stored signing text: no letterhead, title first',
      !LETTERHEAD.test(created.doc.contractText) &&
      created.doc.contractText.indexOf('ASSIGNMENT OF REAL ESTATE') === 0);
    t('signed copy: no letterhead', !LETTERHEAD.test(signFn.signedContractText(created.doc)));
    t('signed copy: $749 separate line intact',
      signFn.signedContractText(created.doc).includes('Administrative Transaction Fee (see Section 4): $749.00'));
  }

  // ---- NOT contracts: branding stays ----
  t('mail LOI letterhead kept', read('netlify/functions/mail-loi-template.js').includes('class="letterhead"'));
  t('email LOI branding kept', read('netlify/functions/cc-email-loi-template.js').includes('WE BUY HOUSES — CASH, AS-IS'));
  if (fs.existsSync(path.join(__dirname, 'command-center.html'))) {
    t('app branding kept', read('command-center.html').includes('dpb-logo.png'));
  }
  // The letterhead strings may appear in contract code ONLY inside the
  // two exact-prefix strip regexes (and this suite).
  for (const p of ['assets/contract-templates.js', 'assets/alabama-contracts.js', 'assets/esign.js',
                   'netlify/functions/alabama-contracts.js', 'netlify/functions/cc-alabama-contracts.js',
                   'netlify/functions/contract-fields.js', 'sign.html']) {
    t(p + ': no letterhead strings at all', !LETTERHEAD.test(read(p)));
  }
  for (const p of ['contracts.html', 'netlify/functions/cc-contract-sign.js']) {
    const hits = read(p).split('\n').filter((l) => LETTERHEAD.test(l));
    t(p + ': letterhead string only in the strip regex',
      hits.length === 1 && hits[0].includes('Direct Property Buyers'), hits.join(' | '));
  }

  console.log(`\ncontract-no-letterhead: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
