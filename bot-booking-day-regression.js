'use strict';
/* Dec 11, 2026 — Troy: "We gotta make sure that times are booking
   correctly." The case (Gutierrez Holdings, Carolina, Thu Dec 10):
   bot offered today 1:30/2/2:30 or Friday 4:30; seller picked bare
   "At 2:30 is will be good"; bot booked FRIDAY 2:30, never offered.
   Root cause: resolveDayFromHistory recovered Friday (the only
   concrete weekday in a multi-day offer) and recombined it with the
   bare time against a whole-day pool. The Dec 10 matcher
   (matchOfferedPick, already on main) fixed the deterministic
   templates; this suite proves it AND covers the holes found in the
   Dec 11 re-check: model-phrased offers parsed to nothing, "2 PM" /
   bare list hours were dropped, and a day-only answer to our own
   which-day clarification fell through to the model to guess again.
   Rule: a bare pick resolves to the OFFERED slot carrying that time;
   same time on two days asks which day, never guesses. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const b = require('./bot/src/booking');
let n = 0;
const t = (name, fn) => { fn(); n++; console.log('ok -', name); };

const tz = 'America/New_York';
const now = new Date('2026-12-10T17:21:00Z'); // Thu Dec 10, 12:21 PM ET
function slot(d, h, mi) {
  const ms = b.zonedTimeToUtc(2026, 11, d, h, mi, tz);
  const iso = new Date(ms).toISOString();
  return { startISO: iso, endISO: new Date(ms + 1800000).toISOString(), label: b.formatSlot(iso, tz, now) };
}
// Pool deliberately CONTAINS Friday 2:30 (free, never offered) — the
// recombination target. A correct matcher never touches it.
const pool = [slot(10, 13, 30), slot(10, 14, 0), slot(10, 14, 30), slot(11, 9, 30), slot(11, 14, 30), slot(11, 16, 0), slot(11, 16, 30)];
const hist = (body) => [{ direction: 'outbound', body }];
const DET = 'I have Today at 1:30 PM, Today at 2:00 PM, Today at 2:30 PM, or Friday at 4:30 PM — which works for you?';

t('Gutierrez exact: bare 2:30 books TODAY 2:30, never Friday', () => {
  const r = b.matchOfferedPick('At 2:30 is will be good', hist(DET), pool, now, tz);
  assert.equal(r.status, 'matched');
  assert.equal(r.pair.dateKey, '2026-12-10');
  assert.equal(r.slot.label, 'Today at 2:30 PM');
});
t('Gutierrez shared-meridiem shape with bare list hour', () => {
  const o = 'Would today at 1:30, 2, 2:30, or Friday at 4:30 work for a quick chat?';
  assert.equal(b.parseOfferedSlots(o, now, tz).length, 4);
  assert.equal(b.matchOfferedPick('At 2:30 is will be good', hist(o), pool, now, tz).slot.label, 'Today at 2:30 PM');
  assert.equal(b.matchOfferedPick('2', hist(o), pool, now, tz).slot.label, 'Today at 2:00 PM');
});
t('model-phrased offer (no template words) still owns the pick', () => {
  const o = 'My partner can do today at 1:30 PM, 2:00 PM, 2:30 PM, or Friday at 4:30 PM. Any of those work?';
  assert.equal(b.matchOfferedPick('2:30', hist(o), pool, now, tz).slot.label, 'Today at 2:30 PM');
  assert.equal(b.matchOfferedPick('4:30 works', hist(o), pool, now, tz).pair.dateKey, '2026-12-11');
});
t('hour+meridiem offers ("2 PM") parse and match', () => {
  const o = 'Would today at 2 PM or Friday at 4 PM work for a quick chat?';
  assert.equal(b.matchOfferedPick('2', hist(o), pool, now, tz).slot.label, 'Today at 2:00 PM');
  assert.equal(b.matchOfferedPick('4:00', hist(o), pool, now, tz).pair.dateKey, '2026-12-11');
});
t('same time two days = ambiguous, never a guess', () => {
  const o = 'I have Today at 2:30 PM or Friday at 2:30 PM — which works for you?';
  const r = b.matchOfferedPick('2:30', hist(o), pool, now, tz);
  assert.equal(r.status, 'ambiguous');
  assert.deepEqual(r.pairs.map((p) => p.label), ['today at 2:30 PM', 'Friday at 2:30 PM']);
});
t('clarification answer "today" / "Friday" / "Thursday" books that day', () => {
  const h = [
    { direction: 'outbound', body: 'I have Today at 2:30 PM or Friday at 2:30 PM — which works for you?' },
    { direction: 'inbound', body: '2:30' },
    { direction: 'outbound', body: 'Just to make sure I lock the right one — did you mean today at 2:30 PM, or Friday at 2:30 PM?' },
  ];
  assert.equal(b.matchOfferedPick('today', h, pool, now, tz).slot.label, 'Today at 2:30 PM');
  assert.equal(b.matchOfferedPick('Thursday', h, pool, now, tz).slot.label, 'Today at 2:30 PM');
  assert.equal(b.matchOfferedPick('Friday please', h, pool, now, tz).pair.dateKey, '2026-12-11');
  // A day alone with NO clarification pending is not a pick.
  assert.equal(b.matchOfferedPick('Friday', hist(DET), pool, now, tz), null);
});
t('day named by seller rides the explicit pick, not the matcher', () => {
  assert.equal(b.matchOfferedPick('Friday at 4:30', hist(DET), pool, now, tz), null);
  const s = b.findInboundPickSlot('Friday at 4:30', pool, { now, timeZone: tz });
  assert.equal(s.label, 'Friday, December 11 at 4:30 PM');
});
t('bare time offered on one day only books immediately', () => {
  const o = 'Would today at 1:30, 2:00, or 2:30 PM work for a quick chat?';
  assert.equal(b.matchOfferedPick('3:30', hist(o), pool, now, tz), null); // never offered
  assert.equal(b.matchOfferedPick('1:30', hist(o), pool, now, tz).status, 'matched');
});
t('in-window unoffered named time still constructs (Wilson lock)', () => {
  const s = b.buildInSchedulePickSlot('Friday at 9:30', b.resolveNamedDay('Friday at 9:30', now, tz), now, tz, 5, tz);
  assert.equal(s.label, 'Friday, December 11 at 9:30 AM');
});
t('month named for a move/appraisal never becomes times', () => {
  assert.equal(b.resolveSchedulingMonth('trying to move in February', now, tz), null);
  assert.equal(b.resolveSchedulingMonth('it appraised in April for 465k', now, tz), null);
});
t('multi-day offer recovers NO stated day (the original bug)', () => {
  assert.equal(b.resolveDayFromHistory(hist(DET), now, tz), null);
});
t('confirmation/statement text is never read as an offer', () => {
  assert.deepEqual(b.parseOfferedSlots("You're all set for Friday at 2:30 PM. Talk then!", now, tz), []);
  assert.deepEqual(b.parseOfferedSlots('The house at 221 Pollard St, tenants pay 2, sold Friday.', now, tz), []);
});
t('dated labels: December 11 never reads the 11 as an hour', () => {
  const o = 'I have Friday, December 11 at 2:30 PM or Friday, December 11 at 4:30 PM — which works for you?';
  assert.deepEqual(b.parseOfferedSlots(o, now, tz).map((p) => p.label), ['Friday at 2:30 PM', 'Friday at 4:30 PM']);
});
t('matched but taken: slot null, caller must not recombine', () => {
  const r = b.matchOfferedPick('2:30', hist(DET), pool.filter((s) => s.label !== 'Today at 2:30 PM'), now, tz);
  assert.equal(r.status, 'matched');
  assert.equal(r.slot, null);
});
t('handler wiring: matcher runs first, ambiguous asks, confirm from booked slot', () => {
  const h = fs.readFileSync(require('node:path').join(__dirname, 'bot/src/handler.js'), 'utf8');
  assert.ok(h.indexOf('matchOfferedPick(') < h.indexOf('findBareTimePickSlot(inboundText, daySlots)'));
  assert.ok(h.includes("offeredPick.status === 'ambiguous'") && h.includes('did you mean'));
  assert.ok(h.includes('!offeredPick ? findInboundPickSlot'));
  // Calendar title and confirmation come from the SAME pickSlot object.
  assert.ok(h.includes('startISO: pickSlot.startISO') && h.includes("You're all set for ${confirmLabel(pickSlot)}"));
});

console.log(`\n${n}/${n} booking-day regression tests passed`);
