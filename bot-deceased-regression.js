'use strict';
/* Dec 12, 2026 — JANE HAPPEL (Indianapolis): son Kevin texted 12:04 PM ET
   "Hi Jordan my name is Kevin I am Jane son I am sorry to tell you that
   my mother has passed so there is need to stop by best regards" — NOT
   sealed, bot replied asking for house pictures. "Has passed" matched
   nothing (only "passed away"/"has died"). Fix: person-subject
   passed/passed on/died + deceased + generic has passed (on) seal in
   guards + adapter hook + revival. Benign stays live: passed
   inspection, time has passed, passed by the house, passed on the
   offer, died laughing. */
const assert = require('node:assert/strict');
const g = require('./bot/src/guards');
const hook = require('./netlify/functions/cc-bot-hook');
const revival = require('./netlify/functions/cc-revival-nurture');
let n = 0;
const t = (name, fn) => { fn(); n++; console.log('ok -', name); };

const COLD = "Hi Jane, Alex with Direct Property Buyers. I came across your place and wanted to see if you'd be open to a quick chat about it.";
// Real handler history shape: triggering inbound IS the trailing entry.
const histWith = (body) => [
  { direction: 'outbound', body: COLD },
  { direction: 'inbound', body },
];
const histWithout = () => [{ direction: 'outbound', body: COLD }];

const SEAL = [
  // exact Jane Happel inbound
  'Hi Jordan my name is Kevin I am Jane son I am sorry to tell you that my mother has passed so there is need to stop by best regards',
  'my mother has passed',
  'my father passed',
  'my dad passed on last year',
  'mother has passed away',
  'the owner has passed',
  'the owner passed',
  'owner is deceased',
  'she has passed',
  'he passed',
  'she passed on',
  'my husband died',
  'my wife has died',
  'dad died in March',
  'Jane has passed',
  'she has passed on',
  'passed away last week',
  'he is deceased',
  'my grandmother is no longer with us',
  'my mother has passed, please stop texting',
];
for (const body of SEAL) {
  t(`seals (history w/ trigger): "${body.slice(0, 60)}"`, () => {
    assert.equal(g.classifyInbound(body, histWith(body)).verdict, 'silence-dnd');
    assert.equal(g.isDeceased(body), true);
  });
  t(`seals (history w/o trigger): "${body.slice(0, 60)}"`, () => {
    assert.equal(g.classifyInbound(body, histWithout()).verdict, 'silence-dnd');
  });
  t(`adapter keyword seals: "${body.slice(0, 60)}"`, () => {
    assert.equal(hook._test.optOutKeyword(body), 'DECEASED');
    assert.equal(revival._test.optOutKeyword(body), 'DECEASED');
  });
}

const LIVE = [
  'the house passed inspection',
  'it passed inspection last week',
  'a lot of time has passed since we talked',
  'time has passed',
  'the deadline has passed but I still want to sell',
  'I passed by the house yesterday',
  'mother passed by the house to check on it',
  'I passed on the offer, it was too low',
  'we passed on that deal',
  'I died laughing at that offer',
  'yes I still own it, roof is new',
];
for (const body of LIVE) {
  t(`stays live: "${body.slice(0, 60)}"`, () => {
    assert.equal(g.isDeceased(body), false);
    assert.notEqual(g.classifyInbound(body, histWith(body)).category, 'deceased');
    assert.equal(hook._test.optOutKeyword(body), null);
    assert.equal(revival._test.optOutKeyword(body), null);
  });
}

console.log(`\nbot-deceased-regression: ${n}/${n} passed`);
