'use strict';
/* Dec 11, 2026 — DONNA PARKER (Carolina) 1:12-1:13 PM ET: seller
   disclosed "House is up for public bids at Pitt County Courthouse"
   then "Brother wouldn't agree to selling" — bot continued
   qualifying twice instead of going silent/sealing. Public bids /
   courthouse auction / upset bid / foreclosure sale are
   listed-equivalent; a co-owner/family member who won't agree to
   selling means no sale to qualify. Both seal like listed/sold.
   Benign courthouse/foreclosure/brother mentions stay live. */
const assert = require('node:assert/strict');
const g = require('./bot/src/guards');
let n = 0;
const t = (name, fn) => { fn(); n++; console.log('ok -', name); };
const seals = (msg, category) => {
  const v = g.classifyInbound(msg, []);
  assert.equal(v.verdict, 'silence-dnd', msg);
  if (category) assert.equal(v.category, category, msg);
};
const live = (msg) => {
  assert.notEqual(g.classifyInbound(msg, []).verdict, 'silence-dnd', msg);
};

// Donna's exact phrasings.
t('donna public bids seals auction-sale', () =>
  seals('House is up for public bids at Pitt County Courthouse', 'auction-sale'));
t('donna brother seals co-owner-no-agree', () =>
  seals("Brother wouldn't agree to selling", 'co-owner-no-agree'));

// Auction-equivalent family.
for (const m of [
  'It is up for auction next month',
  'The house goes up for public bidding at the courthouse',
  'There is a courthouse auction on the 20th',
  'It is in the upset bid period now',
  'Someone placed an upset bid on it',
  'The foreclosure sale is scheduled for January',
  'We have a foreclosure auction date already',
  'It is scheduled for foreclosure',
  "There is a sheriff's sale coming up on the property",
  'They are selling it at auction',
]) t(`seals auction: ${m}`, () => seals(m, 'auction-sale'));

// Co-owner / family won't-agree family.
for (const m of [
  "My sister won't agree to sell",
  'My co-owner refuses to sign',
  'The other owner would not agree to selling',
  'My wife said no to selling the house',
  'The heirs cannot agree on selling',
  "We can't agree on selling it",
  "My dad won't let me sell it",
  'My brother refused to sign the papers',
]) t(`seals co-owner: ${m}`, () => seals(m, 'co-owner-no-agree'));

// Established seal: earlier Donna disclosure, any further inbound.
t('established auction disclosure seals next inbound', () => {
  const hist = [
    { direction: 'inbound', body: 'House is up for public bids at Pitt County Courthouse' },
    { direction: 'outbound', body: 'What condition is it in?' },
  ];
  assert.equal(g.establishedListedSeal(hist, 'Hello?'), true);
});
t('established co-owner disclosure seals next inbound', () => {
  const hist = [
    { direction: 'inbound', body: "Brother wouldn't agree to selling" },
    { direction: 'outbound', body: 'What price were you thinking?' },
  ];
  assert.equal(g.establishedListedSeal(hist, 'Ok'), true);
});

// Benign mentions stay live.
for (const m of [
  'I need to check the courthouse records for the deed',
  'The deed is recorded at the courthouse',
  'My brother works at the courthouse',
  'What is an upset bid?',
  'I bought it at a foreclosure sale years ago',
  'We are behind and worried about foreclosure, what can you offer?',
  'The auction was cancelled, so we can sell it ourselves',
  'It is no longer up for auction',
  'My brother is co-owner and agrees to sell',
  'My brother agreed to selling, what is your offer?',
  'I need to talk to my brother first before I decide',
  "My sister hasn't agreed yet, let me ask her",
  'What price are you offering? I was thinking $90,000',
]) t(`live: ${m}`, () => live(m));

console.log(`\n${n} passed`);
