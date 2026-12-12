'use strict';
/* Dec 12, 2026 — JOYCE GRIMES (Indianapolis) + AIMAN ELKASSABANY.
   Joyce: "Never heard of you or the address" drew a re-pitch, then
   "Im not joyce" drew a queued "Sorry about that — wrong number on
   my end. Have a good one!" and NO seal (unsealed 2:04 PM ET). Root
   cause: identity patterns required a CAPITALIZED name ("I'm not
   Justin", Oct 29) — lowercase "im not joyce" matched nothing, and
   "never heard of you" had no pattern. Identity denial is a clear
   wrong-person declaration: silence + seal, even mid-negotiation,
   never a sorry-queued reply. Live-seller lines stay live ("I'm
   not sure/home/busy/local", -ing verbs, "not now").
   Aiman: seller said "You can call" (no time named), bot confirmed
   3:30 PM. Root cause: model book action / prose claim booked any
   free pool slot with no check the seller picked it. Permission to
   call is not a pick — sellerChoseSlot gates both paths; unchosen
   time becomes an offer of times, never a confirmation. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const g = require('./bot/src/guards');
const b = require('./bot/src/booking');
const hook = require('./netlify/functions/cc-bot-hook');
const revival = require('./netlify/functions/cc-revival-nurture');
let n = 0;
const t = (name, fn) => { fn(); n++; console.log('ok -', name); };

const COLD = "Hi Joyce, Alex. I came across 9308 Indian Creek Rd S and wanted to see if you'd be open to a quick chat about it. Reply OUT to opt out.";
// Real handler history shape: triggering inbound IS the trailing entry.
const histWith = (body) => [
  { direction: 'outbound', body: COLD },
  { direction: 'inbound', body },
];
// Joyce exact two-turn shape: denial, bot re-pitch, second denial.
const histJoyce = (body) => [
  { direction: 'outbound', body: COLD },
  { direction: 'inbound', body: 'Never heard of you or the address' },
  { direction: 'outbound', body: 'No worries, JOYCE! I reached out about 9308 Indian Creek Rd S — just checking if you own it or ever thought about selling. If not, all good!' },
  { direction: 'inbound', body },
];
// Live negotiation: prior inbound named a price and a time.
const histNegotiating = (body) => [
  { direction: 'outbound', body: COLD },
  { direction: 'inbound', body: 'I could do $80,000, call me at 5' },
  { direction: 'outbound', body: 'That is above where we can be. What about the roof?' },
  { direction: 'inbound', body },
];

const SEAL = [
  'Never heard of you or the address', // Joyce exact, turn 1
  'Im not joyce', // Joyce exact, turn 2
  "I'm not Joyce",
  'im not joyce.',
  'I am not Joyce',
  'not joyce',
  'No, not Joyce, this is her son',
  'this is not joyce',
  'This is not Carrie',
  "I'm not Justin 🤣",
  'my name is not Joyce',
  "name's not Joyce",
  "that's not me",
  'not me',
  'never heard of you',
  'Never heard of that address',
  "I don't know you",
  "she doesn't live here anymore",
  'no longer lives here',
  "I'm not the one you're looking for",
];
for (const body of SEAL) {
  t(`identity denial seals: "${body}"`, () => {
    const v = g.classifyInbound(body, histWith(body));
    assert.equal(v.verdict, 'silence-dnd', body);
    assert.equal(v.category, 'wrong-number-or-not-owner', body);
    assert.equal(g.isIdentityDenial(body), true, body);
    assert.equal(g.isClearWrongPerson(body), true, body);
    assert.equal(g.isBareWrongNumber(body), false, body);
    assert.equal(hook._test.optOutKeyword(body), 'WRONG-NUMBER', body);
    assert.equal(revival._test.optOutKeyword(body), 'WRONG-NUMBER', body);
  });
}
t('Joyce exact two-turn: second denial seals silent, no sorry reply path', () => {
  const v = g.classifyInbound('Im not joyce', histJoyce('Im not joyce'));
  assert.equal(v.verdict, 'silence-dnd');
  assert.equal(v.category, 'wrong-number-or-not-owner');
});
t('identity denial seals even mid-negotiation (clear, not bare)', () => {
  for (const body of ['Im not joyce', 'Never heard of you or the address']) {
    const v = g.classifyInbound(body, histNegotiating(body));
    assert.equal(v.verdict, 'silence-dnd', body);
    assert.equal(g.isClearWrongPerson(body), true, body);
  }
});

const LIVE = [
  "I'm not sure",
  "I'm not sure what it's worth",
  "I'm not ready yet",
  "I'm not home right now",
  "I'm not busy, call me",
  "I'm not local anymore but I still own it",
  "I'm not renting it out",
  "I'm not moving until spring",
  'this is not correct, the roof is new',
  'not now',
  'not yet',
  'not today, try tomorrow',
  "I'm not happy with that price",
  "I'm not comfortable with that number",
  'wrong price',
  "that's wrong",
  'wrong house?',
];
for (const body of LIVE) {
  t(`live seller stays live: "${body}"`, () => {
    assert.equal(g.isIdentityDenial(body), false, body);
    assert.notEqual(g.classifyInbound(body, histWith(body)).category, 'wrong-number-or-not-owner', body);
    assert.equal(hook._test.optOutKeyword(body), null, body);
    assert.equal(revival._test.optOutKeyword(body), null, body);
  });
}
t('"I\'m not selling" seals as opt-out, not identity', () => {
  assert.equal(g.isIdentityDenial("I'm not selling"), false);
  assert.equal(g.classifyInbound("I'm not selling", histWith("I'm not selling")).category, 'opt-out');
});

// ── Aiman: unchosen-time booking gate ──────────────────────────────
const tz = 'America/New_York';
const now = new Date('2026-12-12T18:00:00Z'); // Sat Dec 12, 1:00 PM ET
function slot(h, mi) {
  const ms = b.zonedTimeToUtc(2026, 11, 12, h, mi, tz);
  const iso = new Date(ms).toISOString();
  return { startISO: iso, endISO: new Date(ms + 1800000).toISOString(), label: b.formatSlot(iso, tz, now) };
}
const s130 = slot(13, 30); const s200 = slot(14, 0); const s330 = slot(15, 30);
const OFFER3 = 'Would today at 1:30, 2:00, or 3:30 PM work for a quick chat?';
const histOffer = (body, offer = OFFER3) => [
  { direction: 'outbound', body: offer },
  { direction: 'inbound', body },
];

t('Aiman exact: "You can call" chose no time — 3:30 not bookable', () => {
  assert.equal(b.sellerChoseSlot('You can call', histOffer('You can call'), s330, now, tz), false);
  assert.equal(b.sellerChoseSlot('You can call', histOffer('You can call'), s130, now, tz), false);
});
t('"call me" / "feel free to call" / bare ok after multi-offer: no pick', () => {
  assert.equal(b.sellerChoseSlot('call me', histOffer('call me'), s330, now, tz), false);
  assert.equal(b.sellerChoseSlot('feel free to call', histOffer('feel free to call'), s330, now, tz), false);
  assert.equal(b.sellerChoseSlot('ok', histOffer('ok'), s330, now, tz), false);
  assert.equal(b.sellerChoseSlot('tomorrow afternoon', histOffer('tomorrow afternoon'), s330, now, tz), false);
});
t('named time picks exactly that slot, never another', () => {
  assert.equal(b.sellerChoseSlot('3:30', histOffer('3:30'), s330, now, tz), true);
  assert.equal(b.sellerChoseSlot('3:30 works', histOffer('3:30 works'), s330, now, tz), true);
  assert.equal(b.sellerChoseSlot('2:00', histOffer('2:00'), s330, now, tz), false);
  assert.equal(b.sellerChoseSlot('2:00', histOffer('2:00'), s200, now, tz), true);
  assert.equal(b.sellerChoseSlot('330', histOffer('330'), s330, now, tz), true);
});
t('burst: time named, then "you can call" — pick stands', () => {
  const h = [
    { direction: 'outbound', body: OFFER3 },
    { direction: 'inbound', body: '3:30' },
    { direction: 'inbound', body: 'You can call' },
  ];
  assert.equal(b.sellerChoseSlot('You can call', h, s330, now, tz), true);
});
t('position pick resolves against offered list', () => {
  assert.equal(b.sellerChoseSlot('the first one', histOffer('the first one'), s130, now, tz), true);
  assert.equal(b.sellerChoseSlot('the last one', histOffer('the last one'), s330, now, tz), true);
  assert.equal(b.sellerChoseSlot('the last one', histOffer('the last one'), s130, now, tz), false);
});
t('clear yes to a SINGLE offered time is a pick; "you can call" is not', () => {
  const one = 'Would today at 3:30 PM work for a quick chat?';
  assert.equal(b.sellerChoseSlot('yes', histOffer('yes', one), s330, now, tz), true);
  assert.equal(b.sellerChoseSlot('that works', histOffer('that works', one), s330, now, tz), true);
  assert.equal(b.sellerChoseSlot('You can call', histOffer('You can call', one), s330, now, tz), false);
  assert.equal(b.sellerChoseSlot('yes', histOffer('yes', one), s130, now, tz), false);
});
t('handler wiring: both book paths gated, unchosen becomes offer', () => {
  const h = fs.readFileSync(path.join(__dirname, 'bot/src/handler.js'), 'utf8');
  assert.ok(h.includes('sellerChoseSlot(inboundText, history, claimedSlot'));
  assert.ok(h.includes('sellerChoseSlot(inboundText, history, slot'));
  assert.ok(h.includes('seller did not choose'));
  // Gate sits before the model-path calendar create.
  assert.ok(h.indexOf('sellerChoseSlot(inboundText, history, slot') < h.lastIndexOf('hl.createAppointment'));
});

console.log(`\n${n}/${n} identity-denial + unchosen-time booking regression tests passed`);
