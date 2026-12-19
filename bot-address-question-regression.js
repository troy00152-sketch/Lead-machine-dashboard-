'use strict';
/* Dec 12, 2026 — EDITH (Carolina, 642 Second St) 1:29 PM
   "How about I go to your house?" drew Amber: "Haha, I work
   remote so that might be tricky!..." Troy 1:40 PM: seller asks
   address / come to your house / where located -> just company
   + website, that's it. No jokes, no work remote, no address. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const g = require('./bot/src/guards');
let n = 0;
const t = (name, fn) => { fn(); n++; console.log('ok -', name); };

const YES = [
  'How about I go to your house?', // exact Edith
  "what's your address",
  'What is your address?',
  'where are you located',
  'Where are you located?',
  'can I come to your office',
  'Can I come by your office?',
  'where is your office',
  "what's your company address",
  'company address please',
  'where are yall based',
  'do you have an office',
  'can I visit you',
  'what city are you in',
];
for (const body of YES) {
  t(`address question: "${body}"`, () => assert.equal(g.detectAddressQuestion(body), true, body));
}
const NO = [
  'are you local', // Dec 19: local-presence branch, no company/site
  'Are you local?',
  'come to my house',
  'you can come by my house anytime',
  'stop by the house tomorrow',
  'where is the house located',
  'my address is 642 Second St',
  'the house needs a roof',
  'I want $80,000 for it',
  'stop texting me, where are you located',
];
for (const body of NO) {
  t(`not address question: "${body}"`, () => assert.equal(g.detectAddressQuestion(body), false, body));
}
t('reply text company + clickable website only', () => {
  assert.equal(g.COMPANY_WEBSITE_TEXT,
    "We're Direct Property Buyers — you can find us at https://directpropertybuyersllc.com anytime.");
  assert.ok(!/haha|remote|burgundy|middletown/i.test(g.COMPANY_WEBSITE_TEXT));
});
t('handler deterministic, no joke text in handler/prompt', () => {
  const h = fs.readFileSync('./bot/src/handler.js', 'utf8');
  const p = fs.readFileSync('./bot/src/prompt.js', 'utf8');
  assert.ok(h.includes('detectAddressQuestion(inboundText)'));
  assert.ok(h.includes('COMPANY_WEBSITE_TEXT'));
  assert.ok(!/work remote so that might be tricky/i.test(h + p));
  assert.ok(p.includes('No jokes, no "haha", no "work remote"'));
});
console.log(`\n${n}/${n} passed`);
