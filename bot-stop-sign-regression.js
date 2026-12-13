'use strict';
/* Dec 12, 2026 — NANCY GAGLIANO (Birmingham, 4932 Avenue I) inbound
   6:27 PM ET "I got your Nancy hanging !\n🛑" was NOT sealed at
   6:44 PM (no DNC banner/tag, composer enabled, no bot reply).
   Root cause: every opt-out pattern is word-based; the stop-sign
   emoji matched nothing and bare-keyword stripping left garbled
   words. Fix: 🛑/⛔/🚫 anywhere = hard opt-out in guards + adapter
   hook + revival. Benign emoji and "stop by" stay live. */
const assert = require('node:assert/strict');
const g = require('./bot/src/guards');
const hook = require('./netlify/functions/cc-bot-hook');
const revival = require('./netlify/functions/cc-revival-nurture');
let n = 0;
const t = (name, fn) => { fn(); n++; console.log('ok -', name); };

const COLD = 'Hi Nancy, Alex. I came across 4932 Avenue I and wanted to see if you would be open to a quick chat about it. Reply OUT to opt out.';
const histWith = (body) => [
  { direction: 'outbound', body: COLD },
  { direction: 'inbound', body },
];
const histWithout = () => [{ direction: 'outbound', body: COLD }];

const SEAL = [
  'I got your Nancy hanging !\n🛑', // exact Nancy phrasing, stop sign second line
  '🛑',
  '🛑 stop',
  'no 🛑',
  'leave me alone 🛑',
  '⛔',
  '🚫 do not text',
  'STOP', // bare keyword still seals
];
for (const body of SEAL) {
  t(`seals (history w/ trigger): ${JSON.stringify(body)}`, () => {
    assert.equal(g.classifyInbound(body, histWith(body)).verdict, 'silence-dnd');
    assert.equal(g.isOptOut(body), true);
    assert.equal(g.isHardOptOut(body), true);
  });
  t(`seals (history w/o trigger): ${JSON.stringify(body)}`, () => {
    assert.equal(g.classifyInbound(body, histWithout()).verdict, 'silence-dnd');
  });
  t(`adapter keyword seals: ${JSON.stringify(body)}`, () => {
    assert.ok(hook._test.optOutKeyword(body), body);
    assert.ok(revival._test.optOutKeyword(body), body);
  });
}
t('stop-sign keyword is STOP-SIGN at adapter', () => {
  assert.equal(hook._test.optOutKeyword('I got your Nancy hanging !\n🛑'), 'STOP-SIGN');
  assert.equal(revival._test.optOutKeyword('🛑'), 'STOP-SIGN');
});

const LIVE = [
  '👍 sounds good',
  '🏠 yes I might sell',
  'stop by Saturday to see it',
  'call me at 3',
  "don't call me before eleven",
];
for (const body of LIVE) {
  t(`stays live: ${JSON.stringify(body)}`, () => {
    assert.equal(g.isOptOut(body), false, body);
    assert.equal(g.isHardOptOut(body), false, body);
    assert.notEqual(g.classifyInbound(body, histWith(body)).verdict, 'silence-dnd', body);
    assert.equal(hook._test.optOutKeyword(body), null, body);
    assert.equal(revival._test.optOutKeyword(body), null, body);
  });
}

console.log(`\n${n}/${n} stop-sign regression checks passed`);
