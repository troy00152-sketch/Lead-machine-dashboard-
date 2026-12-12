'use strict';
/* Dec 12, 2026 — HARRIETT LUCAS (Indianapolis) inbound 11:30 AM ET
   "Lose my number OUT" was NOT DNC-sealed: no opt-out pattern covered
   "lose my number", and OUT only sealed as the entire message. Bare
   "OUT" sealed the same window. Fix: lose/delete/remove/erase/drop
   my|this number|info is a hard opt-out in guards + adapter hook +
   revival, with or without trailing OUT/STOP. Benign "don't lose my
   number" / "save my number" stay live. */
const assert = require('node:assert/strict');
const g = require('./bot/src/guards');
const hook = require('./netlify/functions/cc-bot-hook');
const revival = require('./netlify/functions/cc-revival-nurture');
let n = 0;
const t = (name, fn) => { fn(); n++; console.log('ok -', name); };

const COLD = "Hi Harriett, Alex with Direct Property Buyers. I came across your place and wanted to see if you'd be open to a quick chat about it.";
// Real handler history shape: triggering inbound IS the trailing entry.
const histWith = (body) => [
  { direction: 'outbound', body: COLD },
  { direction: 'inbound', body },
];
const histWithout = () => [{ direction: 'outbound', body: COLD }];

const SEAL = [
  'Lose my number OUT', // exact Harriett phrasing
  'lose my number',
  'Lose my number.',
  'lose this number',
  'delete my number',
  'Delete my number STOP',
  'remove my number',
  'remove this number please',
  'erase my info',
  'drop my number',
  'please lose my number, thanks',
  'OUT', // bare keyword still seals
];
for (const body of SEAL) {
  t(`seals (history w/ trigger): "${body}"`, () => {
    assert.equal(g.classifyInbound(body, histWith(body)).verdict, 'silence-dnd');
    assert.equal(g.isOptOut(body), true);
    assert.equal(g.isHardOptOut(body), true);
  });
  t(`seals (history w/o trigger): "${body}"`, () => {
    assert.equal(g.classifyInbound(body, histWithout()).verdict, 'silence-dnd');
  });
  t(`adapter keyword seals: "${body}"`, () => {
    assert.ok(hook._test.optOutKeyword(body), body);
    assert.ok(revival._test.optOutKeyword(body), body);
  });
}

const LIVE = [
  "don't lose my number",
  'do not lose my number',
  "please don't delete my number",
  'save my number',
  'Save my number and call me at 3',
  'my number is the same, call anytime',
];
for (const body of LIVE) {
  t(`stays live: "${body}"`, () => {
    assert.equal(g.isOptOut(body), false);
    assert.equal(g.isHardOptOut(body), false);
    assert.equal(hook._test.optOutKeyword(body), null);
    assert.equal(revival._test.optOutKeyword(body), null);
    assert.notEqual(g.classifyInbound(body, histWith(body)).verdict, 'silence-dnd');
  });
}

console.log(`\n${n}/${n} passed`);
