// cc-booking-ashley-format-test.js — the Dec 4, 2026 time-offer fix.
//
// RENAMED from cc-booking-gap-test.js (nothing references the old name).
// The Nov 27 file proved the HL Sam booking rule (offer slots >=3h apart)
// in the TEXT bot. Dec 4, Troy: "She's supposed to be offering time
// just like Ashley... every half an hour time slot... I told you to fix
// that before and it still look like it have not get fixed."
//
// Paul, Dec 4 (Indianapolis): Amber offered only three times ("today at
// 4:30 PM, Saturday at 8:00 AM, or Saturday at 11:00 AM") and after he
// picked 4:30 only two ("Saturday, December 5 at 8:00, or 11:00 AM").
// Ashley offers EVERY half-hour slot in the window (Nov 22: "Monday
// 8:00/8:30/9:00/9:30 AM"; Nov 9: "today at 1:30, 2:00, 2:30, or 3:00").
//
// Fix (booking.js, both copies): getOfferSlots / getWindowSlots return
// the consecutive half-hour run — spaceSlots is REMOVED from the text
// bot. The Sam/HL booking-widget rule (>=3h apart) still lives in
// cc-sam-tools.js / cc-bot-config.js, where it belongs; the runner still
// threads config.slotMinGapHours, but nothing in the text bot reads it
// anymore (this file proves it is inert). formatOfferQuestion renders
// all four fetched slots (Ashley's cap is 4, not 3).
//
// getBookableSlots is unchanged — it was never spaced and still accepts
// any free slot the seller names.
//
// No network, no SMS, no credits. Run:
//   node ~/workspace/standalone-build/tests/cc-booking-ashley-format-test.js
'use strict';

const assert = require('assert');
const path = require('path');

const SRC = path.join(__dirname, '..', '..', 'dashboard-src');
const booking = require(path.join(SRC, 'bot', 'src', 'booking'));

let passed = 0;
function check(name, fn) {
  return Promise.resolve()
    .then(fn)
    .then(() => {
      passed += 1;
      console.log('  ok -', name);
    })
    .catch((e) => {
      console.error('FAIL -', name);
      console.error(e);
      process.exitCode = 1;
      throw e;
    });
}

// Monday 2026-11-30, America/New_York (EST, UTC-5). now = 06:00 ET, before
// the 08:00-17:00 booking window, so every slot below is > now+1h.
const NOW = new Date('2026-11-30T06:00:00-05:00');
const TZ = 'America/New_York';

// 30-min free slots, 08:00-16:30 ET on Nov 30.
function daySlots() {
  const out = [];
  for (let m = 8 * 60; m <= 16 * 60 + 30; m += 30) {
    const utc = Date.UTC(2026, 10, 30, 0, 0) + (m + 5 * 60) * 60 * 1000;
    out.push(new Date(utc).toISOString());
  }
  return out;
}
// Evening slots for the narrow-window case: 17:00-20:30 ET.
function eveningSlots() {
  const out = [];
  for (let m = 17 * 60; m <= 20 * 60 + 30; m += 30) {
    const utc = Date.UTC(2026, 10, 30, 0, 0) + (m + 5 * 60) * 60 * 1000;
    out.push(new Date(utc).toISOString());
  }
  return out;
}
function hourLabel(iso) {
  return new Intl.DateTimeFormat('en-US', {
    timeZone: TZ, hour: 'numeric', minute: '2-digit', hour12: true,
  }).format(new Date(iso));
}
function fakeHl(slots) {
  return { getFreeSlots: async () => slots.slice() };
}
function baseConfig(overrides) {
  return Object.assign({
    calendarId: 'cal-1',
    slotDaysAhead: 5,
    slotOfferCount: 4,
    // The runner still threads this (Sam's rule) — the text bot must
    // ignore it. Every check below runs with it set to 3 on purpose.
    slotMinGapHours: 3,
    timezone: TZ,
    hoursStart: 8,
    hoursEnd: 21,
  }, overrides || {});
}

(async () => {
  await check('getOfferSlots: the consecutive half-hour run — 8:00/8:30/9:00/9:30 AM (Ashley format)', async () => {
    const slots = await booking.getOfferSlots(fakeHl(daySlots()), baseConfig(), NOW);
    assert.strictEqual(slots.length, 4, 'exactly slotOfferCount offers');
    assert.deepStrictEqual(slots.map((s) => hourLabel(s.startISO)), ['8:00 AM', '8:30 AM', '9:00 AM', '9:30 AM']);
    // The Nov 27 spacing would have returned 8:00 AM, 11:00 AM, 2:00 PM.
    assert.ok(!slots.some((s) => hourLabel(s.startISO) === '11:00 AM'), 'no 3h-spaced jump to 11:00');
  });

  await check('getOfferSlots: the cap is 4 — a fifth consecutive slot is not offered', async () => {
    const slots = await booking.getOfferSlots(fakeHl(daySlots()), baseConfig(), NOW);
    assert.strictEqual(slots.length, 4, 'short-times cap is 4, even with 18 free slots');
    assert.strictEqual(hourLabel(slots[3].startISO), '9:30 AM', 'fourth slot is 9:30, not 10:00');
  });

  await check('getOfferSlots: slotMinGapHours is inert — offers stay consecutive even with the knob at 3', async () => {
    const slots = await booking.getOfferSlots(fakeHl(daySlots()), baseConfig({ slotMinGapHours: 3 }), NOW);
    assert.deepStrictEqual(slots.map((s) => hourLabel(s.startISO)), ['8:00 AM', '8:30 AM', '9:00 AM', '9:30 AM']);
  });

  await check('getWindowSlots: wide window offers the consecutive half-hour run', async () => {
    const window = { startMin: 8 * 60, endMin: 21 * 60 };
    const slots = await booking.getWindowSlots(fakeHl(daySlots()), baseConfig(), window, NOW, {});
    assert.deepStrictEqual(slots.map((s) => hourLabel(s.startISO)), ['8:00 AM', '8:30 AM', '9:00 AM', '9:30 AM']);
  });

  await check('getWindowSlots: narrow after-5p window yields ALL evening half-hours up to the cap', async () => {
    const window = { startMin: 17 * 60, endMin: 21 * 60 };
    const slots = await booking.getWindowSlots(fakeHl(eveningSlots()), baseConfig(), window, NOW, {});
    // Paul's second offer was exactly this shape — two spaced times in a
    // narrow evening window. Now the seller sees the full half-hour run.
    assert.deepStrictEqual(slots.map((s) => hourLabel(s.startISO)), ['5:00 PM', '5:30 PM', '6:00 PM', '6:30 PM']);
  });

  await check('formatOfferQuestion: renders all four offered times (Ashley cap is 4, not 3)', async () => {
    const slots = await booking.getOfferSlots(fakeHl(daySlots()), baseConfig(), NOW);
    const q = booking.formatOfferQuestion(slots);
    // The slots are today (Nov 30), so the day renders as "today".
    assert.strictEqual(q, 'Would today at 8:00, 8:30, 9:00, or 9:30 AM work for a quick chat?');
  });

  await check('getBookableSlots: NOT spaced — every free slot stays verifiable', async () => {
    const slots = await booking.getBookableSlots(fakeHl(daySlots()), baseConfig(), NOW);
    assert.strictEqual(slots.length, 18, 'all 30-min slots remain bookable');
    assert.strictEqual(hourLabel(slots[1].startISO), '8:30 AM', 'consecutive slot still verifiable for picks');
  });

  console.log('cc-booking-ashley-format-test: ' + passed + ' passed');
})().catch(() => {
  process.exitCode = 1;
});
