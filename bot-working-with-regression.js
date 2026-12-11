'use strict';
/* Dec 11, 2026 — CHRISTOPHER SUK (Birmingham) 1:28-1:29 PM ET:
   "I'm in the process of working with someone" drew THREE bot
   closing replies (two same minute, third answering a Like
   reaction), thread not sealed. Working-with-someone is
   have-offer-equivalent (silence + DND); reactions never get a
   reply (and the handler now honors the 'silence' verdict);
   one closing max — a second different-worded closing to the
   same inbound / within 10 min is blocked. Benign repairs /
   brother-helping / genuine questions stay live. */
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
  assert.equal(g.classifyInbound(msg, []).verdict, 'proceed', msg);
};
const silent = (msg) => {
  const v = g.classifyInbound(msg, []);
  assert.equal(v.verdict, 'silence', msg);
  assert.equal(v.category, 'reaction', msg);
};

// Christopher's exact phrasing.
t('christopher working-with-someone seals', () =>
  seals("I'm in the process of working with someone", 'working-with-someone'));

// Working-with-someone family.
for (const m of [
  'I am already working with a buyer',
  "We're working with another investor on it",
  'Already working with a realtor',
  'Currently working with someone on the sale',
  'I am in process with another buyer',
  'We are in talks with another buyer',
  "I'm talking with someone else about buying it",
  'I already have a buyer lined up',
  "There's already a buyer for it",
  'Someone else is buying it',
  'Another wholesaler is working on it',
  'I signed with a realtor last week',
  'We signed up with someone already',
  'Working with a different agent now',
  "I'm working with them on selling it",
]) t(`seals working-with: ${m}`, () => seals(m, 'working-with-someone'));

// Established seal: earlier disclosure, any further inbound seals;
// no-longer-working carve-out stays live.
t('established working-with seals next inbound', () => {
  const hist = [
    { direction: 'inbound', body: "I'm in the process of working with someone" },
    { direction: 'outbound', body: 'Thanks for letting me know! Good luck.' },
  ];
  assert.equal(g.establishedListedSeal(hist, 'ok thanks'), true);
  assert.equal(g.establishedListedSeal(hist, 'Like'), true);
});
t('no-longer-working carve-out stays live', () => {
  const hist = [
    { direction: 'inbound', body: "I'm in the process of working with someone" },
    { direction: 'outbound', body: 'Thanks for letting me know!' },
  ];
  assert.equal(g.establishedListedSeal(hist, "I'm no longer working with them, deal fell through"), false);
});

// Reactions: never a reply, never a seal.
for (const m of [
  'Like',
  'Liked',
  '👍',
  '❤️',
  '😂',
  '👍🏽',
  'Liked "Thanks for letting me know!"',
  'Liked “Thanks for letting me know!”',
  'Loved "Sounds good"',
  'Laughed at "haha"',
  'Emphasized "2:30 PM"',
  'Liked an image',
  'Reacted 👍 to "Thanks for letting me know!"',
  'Reacted with ❤️',
  '👍 "Thanks"',
]) t(`reaction silent: ${m}`, () => silent(m));

// One closing max.
const NOW = Date.parse('2026-12-11T18:29:00Z');
t('second different closing same minute blocked', () => {
  const hist = [
    { direction: 'inbound', body: "I'm in the process of working with someone" },
    { direction: 'outbound', body: 'Thanks for letting me know! Good luck with everything.', at: NOW - 30 * 1000, replyTo: 'in1' },
  ];
  assert.equal(g.closingAlreadySent('Appreciate you letting me know. Feel free to reach out anytime!', hist, NOW, 'in1'), true);
});
t('closing for same inbound blocked regardless of age', () => {
  const hist = [
    { direction: 'outbound', body: 'Thanks for your time, take care!', at: NOW - 3 * 24 * 3600 * 1000, replyTo: 'in9' },
  ];
  assert.equal(g.closingAlreadySent('Good luck!', hist, NOW, 'in9'), true);
});
t('closing days later, new inbound, allowed', () => {
  const hist = [
    { direction: 'outbound', body: 'Thanks for letting me know! Good luck.', at: NOW - 3 * 24 * 3600 * 1000, replyTo: 'in1' },
  ];
  assert.equal(g.closingAlreadySent('Thanks for getting back to me, take care!', hist, NOW, 'in2'), false);
});
t('failed closing never suppresses', () => {
  const hist = [
    { direction: 'outbound', body: 'Thanks for letting me know!', at: NOW - 30 * 1000, status: 'failed', replyTo: 'in1' },
  ];
  assert.equal(g.closingAlreadySent('Good luck!', hist, NOW, 'in1'), false);
});
t('non-closing reply after closing allowed', () => {
  const hist = [
    { direction: 'outbound', body: 'Thanks for letting me know! Good luck.', at: NOW - 30 * 1000, replyTo: 'in1' },
  ];
  assert.equal(g.closingAlreadySent('What condition is the roof in?', hist, NOW, 'in2'), false);
});
t('first closing allowed', () => {
  assert.equal(g.closingAlreadySent('Thanks for letting me know! Good luck.', [], NOW, 'in1'), false);
});

// Benign stays live.
for (const m of [
  'I am working with someone on repairs',
  "I'm working with a contractor on the roof",
  'My brother is working with me on selling',
  "I'm working with my brother on selling it",
  'Are you working with someone?',
  'Do you work with investors?',
  "I'm not working with anyone yet",
  'No longer working with that buyer, it fell through',
  'I am working with my attorney on closing',
  'Loved the house, want to sell it',
  'I liked your offer, what is next?',
  'What would you pay for it?',
  'Can you call me tomorrow at 2?',
  '?',
]) t(`live: ${m}`, () => live(m));

console.log(`\n${n}/${n} passed`);
