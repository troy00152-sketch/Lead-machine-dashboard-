'use strict';
/* Dec 12, 2026 — MATTHEW LOCCI (Carolina) inbound 1:00 PM ET
   "Wrong #" drew no bot reply (good) but was NOT sealed at
   1:02/1:04 PM rechecks. Root cause: every wrong-number pattern
   required "number" spelled out — the # / num abbreviations and
   bare "wrong person" matched nothing in guards, the cc-bot-hook
   adapter, or revival history.
   Fix: wrong #/num/number/person/guy, you have/got the wrong...,
   not/isn't/ain't my #/num/number seal. Bare "wrong number/#"
   keeps the Charday Cooke path (first reply seals; live
   negotiation flags Troy, never seals). Clear "wrong person" /
   "not my number" seal even mid-negotiation. Benign "wrong
   price", "that's wrong", "wrong house?" stay live. */
const assert = require('node:assert/strict');
const g = require('./bot/src/guards');
const hook = require('./netlify/functions/cc-bot-hook');
const revival = require('./netlify/functions/cc-revival-nurture');
let n = 0;
const t = (name, fn) => { fn(); n++; console.log('ok -', name); };

const COLD = "Hi Matthew, Alex. I came across your place and wanted to see if you'd be open to a quick chat about it.";
// Real handler history shape: triggering inbound IS the trailing entry.
const histWith = (body) => [
  { direction: 'outbound', body: COLD },
  { direction: 'inbound', body },
];
const histWithout = () => [{ direction: 'outbound', body: COLD }];
// Live negotiation: prior inbound named a price and a time.
const histNegotiating = (body) => [
  { direction: 'outbound', body: COLD },
  { direction: 'inbound', body: 'I could do $80,000, call me at 5' },
  { direction: 'outbound', body: 'That is above where we can be. What about the roof?' },
  { direction: 'inbound', body },
];

const SEAL = [
  'Wrong #', // exact Matthew phrasing
  'wrong #',
  'Wrong #.',
  'wrong num',
  'wrong number',
  'Wrong person',
  'wrong guy',
  'you have the wrong number',
  'You have the wrong #',
  "you've got the wrong number",
  'you got the wrong num',
  'you have the wrong person',
  'not my number',
  'not my #',
  'not my num',
  "this isn't my number",
  "this is not my #",
];
for (const body of SEAL) {
  t(`seals (history w/ trigger): "${body}"`, () => {
    const v = g.classifyInbound(body, histWith(body));
    assert.equal(v.verdict, 'silence-dnd', body);
    assert.equal(v.category, 'wrong-number-or-not-owner', body);
    assert.equal(g.isNotOwner(body), true, body);
  });
  t(`seals (history w/o trigger): "${body}"`, () => {
    assert.equal(g.classifyInbound(body, histWithout()).verdict, 'silence-dnd', body);
  });
  t(`revival history seals: "${body}"`, () => {
    assert.equal(revival._test.optOutKeyword(body), 'WRONG-NUMBER', body);
  });
}

// Clear wrong-person forms seal at the adapter and even in a live
// negotiation (handler bare-frustration exemption must not apply).
const CLEAR = [
  'Wrong person',
  'wrong guy',
  'you have the wrong person',
  'not my number',
  'not my #',
  "this isn't my number",
];
for (const body of CLEAR) {
  t(`clear seals adapter + negotiation: "${body}"`, () => {
    assert.equal(hook._test.optOutKeyword(body), 'WRONG-NUMBER', body);
    assert.equal(g.isClearWrongPerson(body), true, body);
    assert.equal(g.isBareWrongNumber(body), false, body);
    assert.equal(g.classifyInbound(body, histNegotiating(body)).verdict, 'silence-dnd', body);
  });
}

// Bare wrong number/#: first reply seals (above); in a live
// negotiation the handler flags Troy instead of sealing — assert
// the exact handler combination (classify + bare + negotiation).
const BARE = ['Wrong #', 'wrong num', 'wrong number', 'you have the wrong #'];
for (const body of BARE) {
  t(`bare in negotiation flags, never seals: "${body}"`, () => {
    assert.equal(g.isBareWrongNumber(body), true, body);
    assert.equal(g.isClearWrongPerson(body), false, body);
    assert.equal(g.threadShowsNegotiation(histNegotiating(body)), true, body);
    // Adapter leaves bare forms to the handler negotiation check.
    assert.equal(hook._test.optOutKeyword(body), null, body);
  });
  t(`bare first reply seals: "${body}"`, () => {
    assert.equal(g.threadShowsNegotiation(histWith(body)), false, body);
    assert.equal(g.classifyInbound(body, histWith(body)).verdict, 'silence-dnd', body);
  });
}

// Benign stays live, cold and mid-negotiation.
const LIVE = [
  'wrong price',
  "that's the wrong price",
  "that's wrong",
  'that number is wrong, I want $80,000',
  'wrong house?',
  'is that the wrong house?',
  'my number is the same, call anytime',
];
for (const body of LIVE) {
  t(`stays live: "${body}"`, () => {
    assert.equal(g.classifyInbound(body, histWith(body)).verdict, 'proceed', body);
    assert.equal(g.classifyInbound(body, histNegotiating(body)).verdict, 'proceed', body);
    assert.equal(g.isNotOwner(body), false, body);
    assert.equal(hook._test.optOutKeyword(body), null, body);
    assert.equal(revival._test.optOutKeyword(body), null, body);
  });
}

console.log(`\n${n}/${n} passed`);
