'use strict';
/* Dec 19, 2026 — MARIA LANGSTON (Indianapolis) inbound 3:24 PM ET
   "No interest" was NOT DND-sealed as of 3:34 PM (no reply sent).
   Root cause: rejection family had "not interested" but not the
   noun form "no interest". Fix in guards REJECTION_PATTERNS + Sam
   voice seal. Finance talk ("no interest rate") stays live. */
const assert = require('node:assert/strict');
const g = require('./bot/src/guards');
let n = 0;
const t = (name, fn) => { fn(); n++; console.log('ok -', name); };
const COLD = 'Hi Maria, Alex. I came across your place and wanted to see if you would be open to a quick chat about it. Reply OUT to opt out.';
const histWith = (body) => [
  { direction: 'outbound', body: COLD },
  { direction: 'inbound', body },
];
const SEAL = [
  'No interest', // exact Maria phrasing
  'no interest.',
  'No interest!',
  'No interest in selling',
  'zero interest',
  'I have no interest',
  'we have no interest in selling it',
  'No interest unless you can do 300k', // conditional firm = seal, same as "not interested unless"
  'Not interested', // existing family member unchanged
];
for (const body of SEAL) {
  t(`seals: ${JSON.stringify(body)}`, () => {
    assert.equal(g.classifyInbound(body, histWith(body)).verdict, 'silence-dnd', body);
  });
}
const LIVE = [
  'no interest rate on the loan',
  'is there no interest payment due',
  'interested, what is your offer',
  'yes I am interested',
  'what interest do you have in it',
];
for (const body of LIVE) {
  t(`stays live: ${JSON.stringify(body)}`, () => {
    assert.notEqual(g.classifyInbound(body, histWith(body)).verdict, 'silence-dnd', body);
  });
}
console.log(`\n${n}/${n} no-interest regression checks passed`);

/* Dec 19, 2026 (Troy) are-you-local: honest presence, no company/
   website unless address/site asked. */
const LOCAL_YES = ['Are you local?', 'are you local', 'are yall from around here', 'is this a local company', 'do you live here'];
for (const body of LOCAL_YES) {
  t(`local question: ${JSON.stringify(body)}`, () => {
    assert.equal(g.detectLocalQuestion(body), true, body);
    assert.equal(g.detectAddressQuestion(body), false, body);
  });
}
t('local text honest, no company/site/address', () => {
  assert.ok(/not based right there in town/.test(g.LOCAL_PRESENCE_TEXT));
  assert.ok(!/Direct Property Buyers|directpropertybuyersllc|https?:|burgundy|middletown/i.test(g.LOCAL_PRESENCE_TEXT));
});
t('address asked -> company branch, not local', () => {
  assert.equal(g.detectLocalQuestion("are you local, what's your address"), false);
  assert.equal(g.detectAddressQuestion("are you local, what's your address"), true);
  assert.equal(g.detectLocalQuestion('where are you located'), false);
});
t('handler local branch deterministic', () => {
  const fs = require('node:fs');
  const h = fs.readFileSync('./bot/src/handler.js', 'utf8');
  assert.ok(h.includes('detectLocalQuestion(inboundText)'));
  assert.ok(h.includes('LOCAL_PRESENCE_TEXT'));
});
console.log(`\n${n}/${n} no-interest + local regression checks passed`);
