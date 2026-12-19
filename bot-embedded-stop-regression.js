'use strict';
/* Dec 19, 2026 — SIETE SANDERS (Birmingham) inbound 1:28 PM ET
   "Dude stop" was NOT DND-sealed through 1:39 PM (composer open,
   no reply sent). Root cause: bare "stop" only sealed as the whole
   message; phrase patterns need stop+text/call/contact. Fix:
   imperative embedded stop seals in guards + bot-hook adapter +
   revival + send-time gate + Sam voice. Benign "stop by",
   "don't stop", "bus stop", "where do we stop" stay live. */
const assert = require('node:assert/strict');
const g = require('./bot/src/guards');
const hook = require('./netlify/functions/cc-bot-hook');
const revival = require('./netlify/functions/cc-revival-nurture');
let n = 0;
const t = (name, fn) => { fn(); n++; console.log('ok -', name); };

const COLD = 'Hi Siete, Alex. I came across your place and wanted to see if you would be open to a quick chat about it. Reply OUT to opt out.';
const histWith = (body) => [
  { direction: 'outbound', body: COLD },
  { direction: 'inbound', body },
];

const SEAL = [
  'Dude stop', // exact Siete phrasing
  'dude stop!',
  'man stop',
  'hey stop',
  'please stop',
  'just stop',
  'please just stop',
  'stop it',
  'stop now',
  'stop please',
  'stop dude',
  'I said stop',
  'you need to stop',
  'no stop',
  'STOP', // bare keyword still seals
];
for (const body of SEAL) {
  t(`seals: ${JSON.stringify(body)}`, () => {
    assert.equal(g.classifyInbound(body, histWith(body)).verdict, 'silence-dnd', body);
    assert.equal(g.isOptOut(body), true, body);
    assert.equal(g.isHardOptOut(body), true, body);
    assert.ok(hook._test.optOutKeyword(body), body);
    assert.ok(revival._test.optOutKeyword(body), body);
  });
}
t('existing phrase still seals in guards: "stop texting me"', () => {
  assert.equal(g.isOptOut('stop texting me'), true);
  assert.equal(g.isHardOptOut('stop texting me'), true);
});
t('embedded keyword is STOP-EMBEDDED at adapter', () => {
  assert.equal(hook._test.optOutKeyword('Dude stop'), 'STOP-EMBEDDED');
  assert.equal(revival._test.optOutKeyword('Dude stop'), 'STOP-EMBEDDED');
});

const LIVE = [
  'stop by Saturday to see it',
  'can you stop by tomorrow',
  "don't stop",
  "please don't stop",
  "won't stop",
  'never stop',
  'bus stop',
  'full stop',
  'next stop',
  'where do we stop',
  'I need to stop by tomorrow',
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

console.log(`\n${n}/${n} embedded-stop regression checks passed`);
