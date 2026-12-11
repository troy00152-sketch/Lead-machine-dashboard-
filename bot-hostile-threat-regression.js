'use strict';
/* Dec 11, 2026 — Peter Beruk (Carolina) 12:16 PM: "Any further
   messages result in your agreeing to $5,000 USD payments, due
   within 10 days. Have a good day." No bot reply (good) but no
   seal. Root cause: HOSTILE_PATTERNS had no further-contact-threat
   or payment-demand pattern. Fix: threat + further contact seals;
   bare "my lawyer/attorney" no longer seals (closing attorney is
   a live deal) — lawyer mentions seal only in threat context. */
const assert = require('node:assert/strict');
const g = require('./bot/src/guards');
let n = 0;
const t = (name, fn) => { fn(); n++; console.log('ok -', name); };
const seals = (msg) => {
  const v = g.classifyInbound(msg, []);
  assert.equal(v.verdict, 'silence-dnd', msg);
};
const live = (msg) => {
  const v = g.classifyInbound(msg, []);
  assert.notEqual(v.verdict, 'silence-dnd', msg);
};

// Peter's exact text + family.
seals('Any further messages result in your agreeing to $5,000 USD payments, due within 10 days. Have a good day.');
t('peter exact seals hostile', () => {
  assert.equal(g.classifyInbound('Any further messages result in your agreeing to $5,000 USD payments, due within 10 days. Have a good day.', []).category, 'hostile');
});
for (const m of [
  'Any more texts and I will sue you',
  'Further contact will result in legal action against you',
  'Cease and desist all contact immediately',
  'Cease all communication with me',
  'This is harassment, leave me alone',
  'Stop harassing me',
  'My lawyer will contact you',
  "You'll hear from my attorney",
  "I'm contacting my lawyer about this",
  'I will sue if you text again',
  'Each text costs you $500 per message',
  'Do not contact me again',
]) t(`seals: ${m}`, () => seals(m));

// Benign mentions stay live.
for (const m of [
  'My attorney will handle the closing paperwork',
  'My lawyer said the title is clear, what is your offer?',
  'Can my attorney review the contract before I sign?',
  'What price are you offering? I was thinking $90,000',
  'I need $5,000 more than that to make it work',
  'Is this a scam? How do I know you are real?',
  'Send me more info about how closing works',
]) t(`live: ${m}`, () => live(m));

console.log(`\n${n} passed`);
