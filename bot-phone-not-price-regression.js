'use strict';
/* Dec 13, 2026 — CYNTHIA DICKSON second bug: after the opt-out guard
   fix (842efd5) and unseal, live dry-run on "Why don't you call
   7742006867" returned absurd-price-silent: extractMoneyFigures'
   bare-large-integer pattern read the 10-digit phone as a $7.7B ask.
   Fix: phone sequences masked before money extraction in
   bot/src/wordfilter.js. True absurd asks seal exactly as before. */
const assert = require('node:assert/strict');
const g = require('./bot/src/guards');
const wf = require('./bot/src/wordfilter');
let n = 0;
const t = (name, fn) => { fn(); n++; console.log('ok -', name); };

const PHONES = [
  "Why don't you call 7742006867", // exact Cynthia wording
  'call me at 774-200-6867',
  'call me at (774) 200-6867',
  'call me at +1 774 200 6867',
  'call me at 1-774-200-6867',
  'call 17742006867',
  'text me at 774.200.6867',
  'my number is 7742006867',
];
for (const body of PHONES) {
  t(`phone is not a price: ${JSON.stringify(body)}`, () => {
    assert.deepEqual(wf.extractMoneyFigures(body), [], body);
    assert.equal(g.isAbsurdPrice(body, null), false, body);
    assert.equal(g.isAbsurdPrice(body, 50000), false, body);
    assert.notEqual(g.classifyInbound(body, []).verdict, 'silence-dnd', body);
  });
}
t('Cynthia exact phrase proceeds + sellerAsksCall', () => {
  assert.equal(g.classifyInbound("Why don't you call 7742006867", []).verdict, 'proceed');
  assert.equal(g.sellerAsksCall("Why don't you call 7742006867"), true);
});

const ABSURD = [
  '$600,000',
  '600k',
  'I want 750000 for it',
  '$500K',
  '$500,000 and we have a deal',
  '500,000.00 and it\'s yours',
  '500000',
  'one million',
  'five hundred thousand',
  'call 7742006867, I want $600,000', // phone + real ask: ask still seals
];
for (const body of ABSURD) {
  t(`absurd ask still seals: ${JSON.stringify(body)}`, () => {
    assert.equal(g.isAbsurdPrice(body, null), true, body);
  });
}
t('relative >2x MAO still fires on real figure', () => {
  assert.equal(g.isAbsurdPrice('I want 150000 for it', 50000), true);
  assert.equal(g.isAbsurdPrice('call 7742006867', 50000), false);
});
t('normal asks unaffected', () => {
  assert.deepEqual(wf.extractMoneyFigures('I was thinking $85,000'), [85000, 85000]);
  assert.equal(g.isAbsurdPrice('I was thinking $85,000', null), false);
});
console.log(`\n${n}/${n} passed`);
