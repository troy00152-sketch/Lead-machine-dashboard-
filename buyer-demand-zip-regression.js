'use strict';
/* Dec 22, 2026 — buyer demand ZIP regression.
   Bug: panelFrontierLoad called panelCompsAddress() with no contact,
   so ZIP was always '' and every market read 0 records / no closings.
   Fix: ZIP from panelCompleteAddress(resolvedThreadContact()).zip. */
const fs = require('fs');
const vm = require('vm');
const conv = fs.readFileSync(__dirname + '/conversations.html', 'utf8');
let p = 0, f = 0;
const t = (n, c) => { c ? p++ : (f++, console.log('FAIL', n)); };

function extract(startMarker, endMarker) {
  const a = conv.indexOf(startMarker);
  const b = conv.indexOf(endMarker, a);
  if (a < 0 || b < 0) throw new Error('extract failed: ' + startMarker);
  return conv.slice(a, b);
}
const src =
  extract('function panelCompleteAddress(rc) {', 'function panelCompsAddress(rc) {') +
  extract('function panelFrontierZip() {', '/* GEMINI SECOND READER');

let currentContact = null;
let box = null;
let fetchUrls = [];
const sb = {
  console,
  resolvedThreadContact: () => currentContact,
  document: { getElementById: () => box },
  esc: (s) => String(s),
  fetch: (url) => {
    fetchUrls.push(url);
    const zip = decodeURIComponent(url.split('zip=')[1] || '');
    return Promise.resolve({ json: () => Promise.resolve({
      liquidity: { zip, calibratedPpsf: 62, sampleSize: 4 },
    }) });
  },
};
vm.createContext(sb);
vm.runInContext(src, sb);

async function runCase(name, contact, expectZip) {
  currentContact = contact;
  box = { textContent: '', innerHTML: '', isConnected: true };
  fetchUrls = [];
  sb.panelFrontierLoad();
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  if (expectZip) {
    t(name + ' passes ZIP ' + expectZip,
      fetchUrls.length === 1 && fetchUrls[0].endsWith('zip=' + expectZip));
    t(name + ' renders demand for ZIP',
      box.innerHTML.includes('ZIP ' + expectZip) && box.innerHTML.includes('4 records'));
  } else {
    t(name + ' no fetch without ZIP', fetchUrls.length === 0);
    t(name + ' honest no-ZIP message', /No ZIP code/.test(box.textContent));
  }
}

(async () => {
  t('no bare panelCompsAddress() call left', !/panelCompsAddress\(\)/.test(conv));
  await runCase('Indianapolis', { address1: '4004 N Illinois St', city: 'Indianapolis', state: 'IN', zip: '46208' }, '46208');
  await runCase('Jacksonville', { address1: '2224 W 44th St', city: 'Jacksonville', state: 'FL', zip: '32209' }, '32209');
  await runCase('Carolina embedded', { address1: '43 Cherry Ln, Chocowinity, NC 27817', city: '', state: '', zip: '' }, '27817');
  await runCase('Birmingham', { address1: '825 18th Pl SW', city: 'Birmingham', state: 'AL', zip: '35211' }, '35211');
  await runCase('5-digit house number', { address1: '12345 Main St', city: 'Jacksonville', state: 'FL', zip: '32209' }, '32209');
  await runCase('no ZIP on record', { address1: '1 Main St', city: 'Jacksonville', state: 'FL', zip: '' }, '');
  console.log(`buyer-demand-zip ${p}/${p + f}`);
  process.exit(f ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
