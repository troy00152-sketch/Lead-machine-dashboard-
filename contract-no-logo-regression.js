// contract-no-logo-regression.js — Troy, Dec 10, 2026 ~11:35 PM ET:
// "take the house logo off of those contracts... those going to the
// title company so they save those document." Supersedes the Dec 7/8
// logo-on-purchase-contracts rule. Every contract render path is clean
// paper, centered headings only. App/dashboard/email branding stays.
// Run: node contract-no-logo-regression.js
'use strict';
const fs = require('fs');
const path = require('path');
let pass = 0, fail = 0;
function t(name, cond, extra) {
  if (cond) pass++;
  else { fail++; console.error('FAIL:', name, extra || ''); }
}
function read(p) { return fs.readFileSync(path.join(__dirname, p), 'utf8'); }

// Every contract document/template/signing/generator path.
const docPaths = [
  'contracts.html',                    // template preview + document view + download
  'sign.html',                         // seller signing page
  'assets/contract-templates.js',      // assignment + other stored template bodies
  'assets/alabama-contracts.js',
  'assets/esign.js',
  'netlify/functions/alabama-contracts.js',
  'netlify/functions/cc-alabama-contracts.js',
  'netlify/functions/cc-contract-sign.js', // signing doc + signed copy/email
  'netlify/functions/esign.js',
  'netlify/functions/contract-fields.js',
  'netlify/functions/cc-email-loi-template.js', // LOI: never had the logo
  'netlify/functions/mail-loi-template.js',
];
for (const p of docPaths) {
  const s = read(p);
  t(p + ': no dpb-logo image', !s.includes('dpb-logo'));
  t(p + ': no logo <img>', !/<img[^>]*logo/i.test(s));
}
const contracts = read('contracts.html');
const sign = read('sign.html');
// No document image at all in the contract view; the only <img> left on
// the signing page is the signer's own drawn signature.
t('contracts.html: no <img> anywhere', !contracts.includes('<img'));
t('sign.html: only signature <img> remains',
  (sign.match(/<img/g) || []).length === 1 && sign.includes('<img class="sigimg"'));
// Centered headings intact, both render spots (document + template).
t('contracts: centered PURCHASE CONTRACT x2',
  (contracts.match(/text-align:center;font-size:20px;font-weight:700;margin:6px 0 2px">PURCHASE CONTRACT/g) || []).length === 2);
t('contracts: centered agreement title x2',
  (contracts.match(/text-align:center;font-size:18px;font-weight:700;margin:6px 0 2px/g) || []).length === 2);
t('sign: h1/h2 headings intact',
  sign.includes('<h1>PURCHASE CONTRACT</h1>') &&
  sign.includes('<h2>AGREEMENT TO PURCHASE REAL ESTATE</h2>') &&
  /h1\{text-align:center/.test(sign) && /h2\{text-align:center/.test(sign));
t('sign: Seller 1/Seller 2/Buyer signing intact',
  sign.includes('Seller 1 and Seller 2 each sign on their own line') &&
  sign.includes('reserved for Paula Thomas'));
// Locked wording / money untouched by the logo removal.
const al = read('netlify/functions/alabama-contracts.js');
t('Alabama §8-42-2 disclosure intact', (al.match(/8-42-2/g) || []).length >= 10);
t('Alabama 30-days-after-Effective-Date intact', al.includes('thirty\n// (30) days after the Effective Date') || /thirty \(30\) days after the Effective Date/.test(al));
const tpl = read('assets/contract-templates.js');
t('assignment $749 separate line intact', tpl.includes('Administrative Transaction Fee (see Section 4): $749.00'));
t('assignment templates intact', tpl.includes('ASSIGNMENT OF REAL ESTATE PURCHASE AND SALE AGREEMENT'));
const signFn = read('netlify/functions/cc-contract-sign.js');
t('signed copy is plain text (no image possible)',
  signFn.includes("attachmentName: 'signed-contract-'") && signFn.includes('Content-Type: text/plain'));
// App branding stays (not a contract).
for (const p of ['command-center.html', 'kpi.html']) {
  if (fs.existsSync(path.join(__dirname, p))) {
    t(p + ': app brand logo kept', read(p).includes('dpb-logo.png'));
  }
}
// Same-deploy cosmetic (Dec 10 11:35 PM): Recent Leads ADDED header
// stays one word at phone width, STATUS not re-clipped.
if (fs.existsSync(path.join(__dirname, 'index.html'))) {
  const idx = read('index.html');
  t('recent-leads headers nowrap', /table\.recent-leads th\{white-space:nowrap!important/.test(idx));
  t('recent-leads ADDED column 18%', idx.includes('table.recent-leads th:nth-child(5){width:18%}'));
  t('recent-leads STATUS column 18%', idx.includes('table.recent-leads th:nth-child(4){width:18%}'));
  t('recent-leads fixed layout kept', idx.includes('table.recent-leads{table-layout:fixed!important'));
}
console.log(`contract-no-logo: ${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);
