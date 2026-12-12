
/**
 * booking.js — specific open times from the "Paula Thomas" calendar.
 *
 * Oct 21 drought lesson: never end a warm thread with a generic "quick call?"
 * — always offer SPECIFIC times pulled live from the calendar.
 */
'use strict';

/** Format an ISO slot for a text message, in the bot timezone (ET).
 * Nov 2, 2026 (Kevin Kenna lesson): when the slot is TODAY, say "Today"
 * not the weekday name — the bot told a seller "Monday afternoon" on a
 * Monday, which reads like next Monday. Same-day = "Today". */
function formatSlot(iso, timeZone, now = new Date()) {
  const d = new Date(iso);
  const slotParts = etDateParts(d, timeZone);
  const nowParts = etDateParts(now, timeZone);
  const isToday = slotParts.y === nowParts.y && slotParts.m === nowParts.m && slotParts.d === nowParts.d;
  const day = isToday
    ? 'Today'
    : new Intl.DateTimeFormat('en-US', {
        timeZone,
        weekday: 'long',
        month: 'long',
        day: 'numeric',
      }).format(d);
  const time = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  }).format(d);
  return `${day} at ${time}`;
}

/** Keep slots inside Mon–Sat, 8 AM–5 PM ET (Troy works Monday–
 * Saturday). Oct 24, 8:06 PM lesson: Saturday was wrongly excluded, so
 * a Friday request sent on a Saturday fell back to Monday times — the
 * seller's day must be bookable, not just the next weekday. Sunday
 * stays out (not a working day). */
function inBookingWindow(iso, timeZone) {
  const d = new Date(iso);
  const weekday = new Intl.DateTimeFormat('en-US', {
    timeZone,
    weekday: 'short',
  }).format(d);
  if (weekday === 'Sun') return false;
  const hourParts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour: 'numeric',
    hour12: false,
  }).formatToParts(d);
  const hour = parseInt(hourParts.find((p) => p.type === 'hour').value, 10) % 24;
  return hour >= 8 && hour < 17;
}

/** ET calendar-date parts for a timestamp (DST-safe: uses the zone). */
function etDateParts(date, timeZone) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
  }).formatToParts(date);
  const get = (t) => parseInt(parts.find((p) => p.type === t).value, 10);
  return { y: get('year'), m: get('month'), d: get('day') };
}

// ── Time-offer spread (Troy, Dec 4, 2026, live voice call) ──────────────
// First offer = 4 times SPREAD across the working day, anchors ~9:00 AM,
// ~11:00 AM, ~2:00 PM, ~4:30 PM — NOT the first 4 chronological slots
// (Kingrey got Sat 8:00/8:30/9:00 AM bunched in the morning). The decline
// follow-up is the LONGER list, 8 anchors: 9, 10, 11, 1, 2, 3, 3:30,
// 4:30. Anchors are minutes since midnight in the bot timezone (ET).
// Every offered slot is a real free slot from the feed — never invented.
const SPREAD_ANCHORS = [9 * 60, 11 * 60, 14 * 60, 16 * 60 + 30];
const MORE_SPREAD_ANCHORS = [9 * 60, 10 * 60, 11 * 60, 13 * 60, 14 * 60, 15 * 60, 15 * 60 + 30, 16 * 60 + 30];

/** Minutes since midnight for a timestamp in the given zone —
 * minutesInZone() is defined further down this file (used by the
 * synthetic-slot check) and is hoisted, so spreadAcrossDay can call it. */

/**
 * Spread real free slots across the working day. `keptIsos` is the
 * chronological, already-filtered feed (future, in-window, day-excluded).
 * For each anchor in order, take the first UNUSED slot on the earliest
 * day at-or-after that anchor; if a day cannot fill every anchor, the
 * unfilled anchors continue into the next day(s). Returns the picked
 * ISOs in chronological order. On a thin feed fewer than the anchor
 * count come back — that is the honest consequence of the rule (a
 * morning-only feed yields the 9:00 anchor only); nothing is invented
 * to pad the list.
 */
function spreadAcrossDay(keptIsos, timeZone, anchors) {
  const byDay = new Map();
  const dayOrder = [];
  for (const iso of keptIsos) {
    const p = etDateParts(new Date(iso), timeZone);
    const key = `${p.y}-${p.m}-${p.d}`;
    if (!byDay.has(key)) { byDay.set(key, []); dayOrder.push(key); }
    byDay.get(key).push(iso);
  }
  const filled = new Array(anchors.length).fill(null);
  const used = new Set();
  for (const key of dayOrder) {
    if (filled.every(Boolean)) break;
    const daySlots = byDay.get(key);
    for (let a = 0; a < anchors.length; a++) {
      if (filled[a]) continue;
      const pick = daySlots.find(
        (iso) => !used.has(iso) && minutesInZone(iso, timeZone) >= anchors[a]
      );
      if (pick) { filled[a] = pick; used.add(pick); }
    }
  }
  return filled
    .filter(Boolean)
    .sort((x, y) => new Date(x).getTime() - new Date(y).getTime());
}

/** Turn feed ISOs into the slot objects the handler renders. */
function toSlotObjects(isos, timeZone, now) {
  return isos.map((iso) => ({
    startISO: iso,
    // HL calendars here run 30-minute slots (Paula Thomas calendar spec).
    endISO: new Date(new Date(iso).getTime() + 30 * 60 * 1000).toISOString(),
    label: formatSlot(iso, timeZone, now),
  }));
}

/**
 * Resolve a day the seller named ("Friday", "tomorrow", "next Saturday")
 * to its next occurrence on/after today (ET). Returns
 * { weekday, date } where date is noon UTC on that ET date, or null
 * when the message names no single day (zero, or two+ distinct days —
 * those ride the model's offer list, not a day-targeted one).
 */
function resolveNamedDay(text, now = new Date(), timeZone) {
  const found = new Set();
  for (const m of String(text || '').toLowerCase().matchAll(
    /\b(sunday|monday|tuesday|wednesday|thursday|friday|saturday|mon|tue|tues|wed|thu|thur|thurs|fri|today|tomorrow)\b/g
  )) {
    found.add(WEEKDAY_ALIASES[m[1]] || m[1]);
  }
  if (found.size !== 1) return null;
  let target = [...found][0];
  const todayWeekday = new Intl.DateTimeFormat('en-US', {
    timeZone,
    weekday: 'long',
  }).format(now).toLowerCase();
  if (target === 'today') target = todayWeekday;
  if (target === 'tomorrow') {
    const { y, m, d } = etDateParts(now, timeZone);
    const tmr = new Date(Date.UTC(y, m - 1, d + 1, 12));
    target = new Intl.DateTimeFormat('en-US', {
      timeZone,
      weekday: 'long',
    }).format(tmr).toLowerCase();
  }
  const { y, m, d } = etDateParts(now, timeZone);
  for (let off = 0; off < 8; off++) {
    const probe = new Date(Date.UTC(y, m - 1, d + off, 12));
    const wd = new Intl.DateTimeFormat('en-US', {
      timeZone,
      weekday: 'long',
    }).format(probe).toLowerCase();
    if (wd === target) return { weekday: target, date: probe };
  }
  return null;
}

/**
 * Free slots for one specific ET date, however far out (Oct 24, 8:06 PM
 * lesson: next Friday from a Saturday is 6 days out — beyond the 5-day
 * offer/bookable windows — so a named day is fetched directly instead
 * of riding those windows). The query range brackets the whole ET day;
 * results are filtered to that ET date, so a "Friday" request can never
 * book a Monday slot by mistake.
 */
async function getDaySlots(hl, config, namedDay, now = new Date(), opts = {}) {
  if (!config.calendarId || !namedDay) return [];
  const start = namedDay.date.getTime() - 12 * 60 * 60 * 1000;
  const end = namedDay.date.getTime() + 36 * 60 * 60 * 1000;
  const raw = await hl.getFreeSlots(config.calendarId, start, end);
  const target = etDateParts(namedDay.date, config.timezone);
  const refused = new Set(opts.excludeTimes || []);
  const kept = raw.filter((iso) => {
    const p = etDateParts(new Date(iso), config.timezone);
    return (
      p.y === target.y && p.m === target.m && p.d === target.d &&
      new Date(iso).getTime() > now.getTime() + 60 * 60 * 1000 &&
      inBookingWindow(iso, config.timezone) &&
      !refused.has(iso)
    );
  });
  // Dec 4, 2026 (Troy): a named day spreads across the day (9/11/2/4:30),
  // same as the default offer — never the morning run. `more` (decline
  // follow-up) offers the longer 8-anchor list on that day.
  // Two escapes, both about never overriding feed data:
  //  - `opts.all` (explicit-date pick path): the FULL day's feed,
  //    chronological and uncapped — a pick for 8:00 AM must match the
  //    feed's 8:00 AM, and the "feed has the date" gate must see the
  //    real day list, not the spread subset.
  //  - Spread empty but the feed HAS slots that day (all before the
  //    9:00 anchor, e.g. 8:00/8:30 only): offer the day's REAL free
  //    slots, chronological — never an empty list. An empty list would
  //    fire the synthetic fallback and invent 9:00/11:00/2:00/4:30
  //    over feed data that says those times are taken (the Dec 4
  //    feed-authority guard), and a false "fully booked" handoff would
  //    hide real free slots from a seller who asked for THAT day.
  if (opts.all) {
    return toSlotObjects(kept, config.timezone, now);
  }
  const anchors = opts.more ? MORE_SPREAD_ANCHORS : SPREAD_ANCHORS;
  const spread = spreadAcrossDay(kept, config.timezone, anchors);
  if (spread.length) {
    return toSlotObjects(spread, config.timezone, now);
  }
  if (kept.length) {
    const cap = opts.more ? 8 : (config.slotOfferCount || 4);
    return toSlotObjects(kept.slice(0, cap), config.timezone, now);
  }
  return [];
}

/**
 * Fetch up to `count` upcoming offerable slots starting from tomorrow
 * (same-day slots are only offered if >1h out — simpler and safer to start
 * tomorrow; the calendar free-slots endpoint already excludes the past).
 *
 * opts.excludeDays: weekday names (e.g. ['Monday']) to skip — used when the
 * seller just declined those days, so the next offer is genuinely new days.
 * opts.excludeTimes: offered-slot startISOs the seller already declined —
 * a time-decline follow-up never re-offers them.
 * opts.more: decline follow-up — the LONGER list (8 anchors, 9/10/11/1/2/
 * 3/3:30/4:30) instead of the default 4-anchor spread.
 */
async function getOfferSlots(hl, config, now = new Date(), opts = {}) {
  if (!config.calendarId) return [];
  const start = now.getTime();
  const end = start + (config.slotDaysAhead || 5) * 24 * 60 * 60 * 1000;
  const raw = await hl.getFreeSlots(config.calendarId, start, end);
  const future = raw.filter((iso) => new Date(iso).getTime() > start + 60 * 60 * 1000);
  const inWindow = future.filter((iso) => inBookingWindow(iso, config.timezone));
  const excluded = new Set((opts.excludeDays || []).map((d) => String(d).toLowerCase()));
  const refused = new Set(opts.excludeTimes || []);
  const kept = inWindow.filter((iso) => {
    if (refused.has(iso)) return false;
    if (!excluded.size) return true;
    const day = new Intl.DateTimeFormat('en-US', {
      timeZone: config.timezone,
      weekday: 'long',
    }).format(new Date(iso)).toLowerCase();
    return !excluded.has(day);
  });
  // Dec 4, 2026 (Troy): SPREAD, not consecutive. The Dec 4 "NO spacing —
  // consecutive half-hours" rule (Paul) is SUPERSEDED: the first offer is
  // 4 times across the day (9/11/2/4:30 anchors, nearest real free slot
  // at/after each), and a decline gets the longer 8-anchor list. Every
  // slot is a real feed slot — never invented; a thin feed yields fewer.
  const anchors = opts.more ? MORE_SPREAD_ANCHORS : SPREAD_ANCHORS;
  return toSlotObjects(spreadAcrossDay(kept, config.timezone, anchors), config.timezone, now);
}

/**
 * Full bookable window (Oct 24, 4:56 PM lesson): the slots a pick is
 * VERIFIED against. Unlike getOfferSlots this is NOT capped and NOT
 * day-excluded: the seller may answer an offer made in an earlier
 * message (e.g. Tuesday times offered after a Monday decline), and the
 * pick run's fresh 4-slot offer list no longer contains them. The safety
 * property is preserved — only real free slots on the calendar can book
 * — while a correct pick from an earlier offer can never be rejected
 * for being "unoffered".
 */
async function getBookableSlots(hl, config, now = new Date()) {
  if (!config.calendarId) return [];
  const start = now.getTime();
  const end = start + (config.slotDaysAhead || 5) * 24 * 60 * 60 * 1000;
  const raw = await hl.getFreeSlots(config.calendarId, start, end);
  const future = raw.filter((iso) => new Date(iso).getTime() > start + 60 * 60 * 1000);
  const inWindow = future.filter((iso) => inBookingWindow(iso, config.timezone));
  return inWindow.map((iso) => ({
    startISO: iso,
    // HL calendars here run 30-minute slots (Paula Thomas calendar spec).
    endISO: new Date(new Date(iso).getTime() + 30 * 60 * 1000).toISOString(),
    label: formatSlot(iso, config.timezone, now),
  }));
}

const MONTH_NAMES = {
  jan: 0, january: 0, feb: 1, february: 1, mar: 2, march: 2, apr: 3, april: 3,
  may: 4, jun: 5, june: 5, jul: 6, july: 6, aug: 7, august: 7, sep: 8,
  sept: 8, september: 8, oct: 9, october: 9, nov: 10, november: 10,
  dec: 11, december: 11,
};
const MONTH_LABELS = ['January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'];

/**
 * Resolve a month the seller named ("December", "next January", "next
 * month") to its next occurrence. Returns { year, month (0–11), label },
 * or null when no month is named. A month earlier in the year than now
 * rolls to next year ("January" said in October = next January); "next"
 * before the current month pushes it a further year out.
 */
function resolveNamedMonth(text, now = new Date(), timeZone) {
  const lower = String(text || '').toLowerCase();
  if (/\bnext month\b/.test(lower)) {
    const { y, m } = etDateParts(now, timeZone);
    return m === 12
      ? { year: y + 1, month: 0, label: 'January' }
      : { year: y, month: m, label: MONTH_LABELS[m] };
  }
  // Oct 28, Khaoula lesson: "may I ask" is the modal verb, NOT the month May.
  // Oct 28, Douglas Pope lesson: "he may need the money" ALSO fired a May
  // booking offer — the old guard only skipped "may" before a pronoun or a
  // listed verb, so "may need" read as the month. Inverted, fix once and
  // for all: bare "may" is the month ONLY with positive month evidence
  // (a month-position word before it, a day number/year after it, or a
  // sentence-start acceptance). Anything else is the modal verb and is
  // skipped — a missed month degrades gracefully to the model, while a
  // modal read as a month fires a nonsense offer.
  const MONTH_BEFORE = new Set(['in', 'for', 'during', 'by', 'until', 'before', 'after', 'this', 'next', 'come', 'early', 'late', 'about', 'around', 'of', 'do']);
  const MONTH_ACCEPT = new Set(['works', 'work', 'is', 'would', 'sounds', 'fine', 'good', 'ok', 'okay']);
  const monthRe = /\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b/g;
  let m = null;
  for (const cand of lower.matchAll(monthRe)) {
    if (cand[1] === 'may') {
      const before = lower.slice(0, cand.index).match(/([a-z]+)\s*$/)?.[1];
      const afterRaw = lower.slice(cand.index + cand[0].length);
      const next = afterRaw.match(/^\s+([a-z]+)/)?.[1];
      const isMonth = (before && MONTH_BEFORE.has(before))
        || /^\s*\d/.test(afterRaw)
        || ((!before || before === 'and' || before === 'but' || before === 'or') && next && MONTH_ACCEPT.has(next))
        || (next === 'or' && /^\s+or\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/.test(afterRaw));
      if (!isMonth) continue;
    }
    m = cand;
    break;
  }
  if (!m) return null;
  const monthIdx = MONTH_NAMES[m[1]];
  const { y, m: curM } = etDateParts(now, timeZone);
  let year = y;
  if (monthIdx + 1 < curM) year = y + 1;
  if (monthIdx + 1 === curM && new RegExp(`\\bnext\\s+${m[1]}`).test(lower)) year = y + 1;
  return { year, month: monthIdx, label: MONTH_LABELS[monthIdx] };
}

const MONTH_TOKEN = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';

function monthMentionIndex(lowerText, re) {
  const m = String(lowerText || '').match(re);
  return m ? MONTH_NAMES[m[1]] : -1;
}

/**
 * Move-timeline month mention (Nov 14, 2026, Paula test — the root cause
 * of the "in February" bug): a seller naming a month for their MOVE
 * ("trying to move in february", "need to be out by February", "selling
 * by March") is stating their timeline, NOT asking to schedule the call
 * in that month. resolveNamedMonth cannot tell the two apart — it
 * resolves ANY month name — so the handler's month block fetched that
 * month's slots and the deterministic month offer (step 8.6) sent them,
 * returning before the model path (and its step-11.9 foreign-month
 * guard) ever ran. True when the named month is governed by move / out /
 * sell language in the text.
 */
function isMoveMonthMention(text, namedMonth) {
  if (!namedMonth) return false;
  const lower = String(text || '').toLowerCase();
  const M = MONTH_TOKEN;
  const res = [
    // moving / move / relocating ... in|by|before|around|during <month>
    new RegExp(`\\b(?:moving|move|moved|relocating|relocated|relocation)\\b[^.!?]{0,40}?\\b(?:in|by|before|around|during)\\s+(?:the\\s+month\\s+of\\s+)?${M}\\b`),
    // out / gone / leaving / vacating ... by|in <month> ("be out by February")
    new RegExp(`\\b(?:out|gone|leave|leaving|left|vacate|vacating)\\b[^.!?]{0,24}?\\b(?:by|in)\\s+${M}\\b`),
    // sell / close / list ... by|in <month> — the sale timeline, not a call
    new RegExp(`\\b(?:sell|selling|sold|close|closing|list|listing)\\b[^.!?]{0,24}?\\b(?:by|in)\\s+${M}\\b`),
  ];
  for (const re of res) {
    const m = lower.match(re);
    if (!m || MONTH_NAMES[m[1]] !== namedMonth.month) continue;
    // A DAY NUMBER right after the month ("out by Dec 1") names a concrete
    // calendar date, not a bare-month timeline — the Oct 28 Joseph Puig
    // shape, whose recorded behavior is the December month offer. A
    // 4-digit year ("moving in February 2027") is NOT a day number.
    const after = lower.slice(m.index + m[0].length);
    if (/^\s+\d{1,2}(?:st|nd|rd|th)?(?!\d)/.test(after)) continue;
    return true;
  }
  return false;
}

/**
 * Scheduling-month intent (Nov 14, 2026, Troy; widened Dec 2, 2026,
 * Daryl Jarman): a named month becomes a SCHEDULING month only when the
 * seller directs the call/appointment to it — "talk in December",
 * "check back with me in February", "let's set a time in February",
 * "not until February", "December works". This is the override that
 * keeps genuine month scheduling (the Oct 24/25 month offers) working
 * even when a move month is also mentioned — and, since Dec 2, the ONLY
 * way a month resolves at all: a month named for anything else (a move
 * timeline, an appraisal date like "appraised in April", a purchase or
 * closing date, a tenant/lease date) is never a scheduling month.
 * Availability-until phrasings count as directing the call: a seller
 * away until a month ("out of the country until December", "not
 * available until April") cannot take a call before it, so the month
 * is the call month. A DATED out-by ("I'll be out by Dec 1", Joseph
 * Puig, Oct 28) names a concrete date, not a bare-month timeline, so
 * it counts too — unless a move verb governs it ("moving out by Dec 1"
 * is a move timeline). A bare "back in <month>" with no future tense
 * ("came back in March") is a past event and does NOT count.
 */
function hasSchedulingMonthIntent(text, namedMonth) {
  if (!namedMonth) return false;
  const lower = String(text || '').toLowerCase();
  const M = MONTH_TOKEN;
  const res = [
    // talk / call / meet / schedule / book / check back / set a time ... in <month>
    new RegExp(`\\b(?:talk|speak|call|chat|meet|schedule|book|check\\s+back|call\\s+back|follow\\s+up|reach\\s+out|set\\s+(?:up|a\\s+time)|do\\s+it)\\b[^.!?]{0,32}?\\b(?:in|during)\\s+${M}\\b`),
    // not until / wait until / hold off until <month>
    new RegExp(`\\b(?:not\\s+until|wait\\s+until|hold\\s+off\\s+until|push\\s+(?:it\\s+)?to)\\s+${M}\\b`),
    // <month> works / would work / is better
    new RegExp(`\\b${M}\\s+(?:works|work|is\\s+better|is\\s+good|is\\s+fine|would\\s+work)\\b`),
    // can / could we ... <month>, or "do <month>"
    new RegExp(`\\b(?:can|could)\\s+we\\b[^.!?]{0,24}?\\b${M}\\b`),
    new RegExp(`\\bdo\\s+${M}\\b`),
    // Dec 2, 2026 (Daryl widening): unavailable / away until <month>
    new RegExp(`\\b(?:not\\s+(?:available|free|around|here)|unavailable|away)\\b[^.!?]{0,24}?\\buntil\\s+${M}\\b`),
    // Dec 2, 2026 (Daryl widening): out of the country / town / state until <month>
    new RegExp(`\\bout of (?:the )?(?:country|town|state)\\b[^.!?]{0,32}?\\buntil\\s+${M}\\b`),
    // Dec 2, 2026 (Daryl widening): won't be back / return until <month>
    new RegExp(`\\b(?:back|return(?:ing)?)\\b[^.!?]{0,24}?\\buntil\\s+${M}\\b`),
    // Dec 2, 2026 (Daryl widening): I'll be back / available / free in <month> (future tense only)
    new RegExp(`\\b(?:i['’]?ll be|i will be|i['’]?m|i am|we['’]?ll be|we will be)\\s+(?:back|availab\\w*|free)\\s+(?:in|by)\\s+${M}\\b`),
  ];
  if (res.some((re) => monthMentionIndex(lower, re) === namedMonth.month)) return true;
  // Dec 2, 2026 (Daryl widening): "call me next month" carries no month
  // NAME, so the token patterns above cannot match it — but
  // resolveNamedMonth already resolved "next month" to the next
  // calendar month, which is the month the seller pointed the call at.
  if (/\b(?:call|talk|chat|meet|schedule|book|check\s+back|call\s+back|follow\s+up|reach\s+out)\b[^.!?]{0,32}?\bnext\s+month\b/.test(lower)) return true;
  // Dec 2, 2026 (Daryl widening): a DATED out-by — "I'll be out by Dec 1"
  // (Joseph Puig, Oct 28) — names a concrete date, not a bare-month
  // timeline, so it counts as scheduling intent. A bare "out by <month>"
  // is still a move mention (isMoveMonthMention), and a move-governed
  // out-by ("moving out by Dec 1") is a move timeline, not a call date.
  const outBy = lower.match(new RegExp(`\\bout\\b[^.!?]{0,24}?\\bby\\s+${M}\\s+\\d{1,2}(?:st|nd|rd|th)?\\b`));
  if (outBy && MONTH_NAMES[outBy[1]] === namedMonth.month) {
    const before = lower.slice(0, outBy.index);
    if (!/\b(?:moving|move|relocating|relocated)\b[^.!?]{0,30}$/.test(before)) return true;
  }
  return false;
}

/**
 * The month the seller is asking to SCHEDULE in, or null. Dec 2, 2026
 * (Daryl Jarman widening of the Nov 14 rule): a month becomes a
 * SCHEDULING month ONLY when the seller directs the CALL to it
 * (hasSchedulingMonthIntent) — "call me in April", "check back in
 * February". ANY other month mention — a move timeline ("moving in
 * February"), an appraisal date ("appraised in April"), a purchase or
 * closing date ("bought it in June", "closed in March"), a tenant or
 * lease date — resolves to null, so the handler never fetches that
 * month's slots, never fires the deterministic month offer, and the
 * seller hears the real near-term times in Ashley's exact shape instead
 * — with the step-11.9 guard as backstop if the model still echoes the
 * month. The old gate (null only on a move mention) let every non-move
 * month through, which is how "appraised in April" became an April offer.
 */
function resolveSchedulingMonth(text, now = new Date(), timeZone) {
  const named = resolveNamedMonth(text, now, timeZone);
  if (!named) return null;
  if (!hasSchedulingMonthIntent(text, named)) return null;
  return named;
}

/**
 * Free slots for one whole ET month, however far out (Oct 24, 8:17 PM
 * lesson: a seller out of the country until December/January must still
 * be bookable for that month — the 5-day windows can never reach it).
 * The query brackets the ET month; results are filtered to it.
 */
/**
 * Oct 28, Joseph Puig lesson: a month offer capped at the first 4 slots
 * always shows ONE day (Dec 1, 8:00-9:30 AM) because the feed returns
 * slots chronologically. Spread across days instead: up to 2 slots per
 * day over up to 4 days, so the seller sees more days AND more times.
 */
function spreadSlotsByDay(keptIsos, tz, perDay = 2, maxDays = 4) {
  const days = [];
  const byDay = new Map();
  for (const iso of keptIsos) {
    const p = etDateParts(new Date(iso), tz);
    const key = `${p.y}-${p.m}-${p.d}`;
    if (!byDay.has(key)) { byDay.set(key, []); days.push(key); }
    if (byDay.get(key).length < perDay) byDay.get(key).push(iso);
  }
  const out = [];
  for (const key of days.slice(0, maxDays)) out.push(...byDay.get(key));
  return out;
}

async function getMonthSlots(hl, config, namedMonth, now = new Date()) {
  if (!config.calendarId || !namedMonth) return [];
  // Oct 24, 8:35 PM lesson: HL's free-slots endpoint REJECTS ranges over
  // 31 days (400 "Date range cannot be more than 31 days"). The old
  // ±1-day padding made every 31-day month a 33-day range — December
  // failed before it ever returned a slot. The exact UTC month is at
  // most 31 days, and the window filter (Mon–Sat, 8 AM–5 PM ET) means
  // no bookable ET slot can fall outside it: the latest slot on the
  // month's last day is 4:30 PM ET, still inside the UTC month.
  const start = Date.UTC(namedMonth.year, namedMonth.month, 1);
  const end = Date.UTC(namedMonth.year, namedMonth.month + 1, 1);
  const raw = await hl.getFreeSlots(config.calendarId, start, end);
  const kept = raw.filter((iso) => {
    const p = etDateParts(new Date(iso), config.timezone);
    return (
      p.y === namedMonth.year && p.m === namedMonth.month + 1 &&
      new Date(iso).getTime() > now.getTime() + 60 * 60 * 1000 &&
      inBookingWindow(iso, config.timezone)
    );
  });
  return spreadSlotsByDay(kept, config.timezone).map((iso) => ({
    startISO: iso,
    endISO: new Date(new Date(iso).getTime() + 30 * 60 * 1000).toISOString(),
    label: formatSlot(iso, config.timezone, now),
  }));
}

/**
 * Explicit calendar-date pick ("December 15 at 9 am"). Returns
 * { year, month (0–11), day, times } — the time candidates in label form
 * — or null when the message carries no month+day+time pattern. The
 * year rolls forward when the date already passed this year.
 */
function findDatePick(text, now = new Date(), timeZone) {
  const m = String(text || '').match(
    /\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+(\d{1,2})(?:st|nd|rd|th)?\b[^0-9]{0,25}?(\d{1,2})(?::(\d{2}))?(?:\s*([ap])\.?m\.?)?/i
  );
  if (!m) return null;
  const h = parseInt(m[3], 10);
  if (h < 1 || h > 12) return null;
  const monthIdx = MONTH_NAMES[m[1].toLowerCase()];
  const day = parseInt(m[2], 10);
  if (day < 1 || day > 31) return null;
  const { y } = etDateParts(now, timeZone);
  let year = y;
  const probe = new Date(Date.UTC(y, monthIdx, day, 12));
  if (probe.getTime() < now.getTime() - 24 * 60 * 60 * 1000) year = y + 1;
  const mm = m[4] || '00';
  const ap = m[5] ? m[5].toUpperCase() : null;
  const times = ap ? [`${h}:${mm} ${ap}M`] : [`${h}:${mm} AM`, `${h}:${mm} PM`];
  return { year, month: monthIdx, day, times };
}
const WEEKDAY_ALIASES = {
  mon: 'monday', tue: 'tuesday', tues: 'tuesday', wed: 'wednesday',
  thu: 'thursday', thur: 'thursday', thurs: 'thursday', fri: 'friday',
};

/**
 * Inbound pick parser (Oct 24, 5:19 PM lesson): the seller naming a real
 * time outright ("Tuesday at 8:30 am") IS the booking. The model only
 * ever sees the 4 current offer slots, so it talked a Tuesday pick back
 * to Monday instead of booking it. This matches the pick against slot
 * LABELS (already in ET), so no timezone math is needed: a weekday
 * repeats at most once inside the 5-day bookable window, so weekday +
 * time identifies at most one slot.
 *
 * Returns the matched slot, or null when: no weekday+time pattern, the
 * time matches zero or several slots, several distinct picks appear
 * (ambiguous — let the model sort it out), or the day is one the seller
 * just declined (a decline naming a time is never a pick). Bare hours
 * ("8") are deliberately NOT parsed — those ride the model's offered
 * list. A date ("October 27") in the message is stripped first so its
 * day-number can never hijack the hour position.
 */
function findInboundPickSlot(text, slots = [], opts = {}) {
  const raw = String(text || '');
  const cleaned = raw
    .replace(/\b(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+\d{1,2}\b/gi, ' ')
    .replace(/\b\d{1,2}(?:st|nd|rd|th)\b/gi, ' ');
  const declined = new Set((opts.declinedDays || []).map((d) => String(d).toLowerCase()));
  const pattern = /\b(sunday|monday|tuesday|wednesday|thursday|friday|saturday|mon|tue|tues|wed|thu|thur|thurs|fri|today|tomorrow)\b[^0-9]{0,25}?(\d{1,2})(?::(\d{2}))?(?:\s*([ap])\.?m\.?)?/gi;
  const picks = new Map();
  for (const m of cleaned.matchAll(pattern)) {
    const h = parseInt(m[2], 10);
    if (h < 1 || h > 12) continue;
    let weekday = m[1].toLowerCase();
    if (weekday === 'today' || weekday === 'tomorrow') {
      const probe = new Date((opts.now || new Date()).getTime() + (weekday === 'tomorrow' ? 86400000 : 0));
      weekday = new Intl.DateTimeFormat('en-US', { timeZone: opts.timeZone, weekday: 'long' }).format(probe).toLowerCase();
    } else {
      weekday = WEEKDAY_ALIASES[weekday] || weekday;
    }
    const mm = m[3] || '00';
    const ap = m[4] ? m[4].toUpperCase() : null;
    const times = ap ? [`${h}:${mm} ${ap}M`] : [`${h}:${mm} AM`, `${h}:${mm} PM`];
    picks.set(`${weekday}|${times.join('/')}`, { weekday, times });
  }
  if (picks.size !== 1) return null;
  const { weekday, times } = [...picks.values()][0];
  if (declined.has(weekday)) return null;
  // Nov 2, 2026 (Kevin Kenna): slot labels now say "Today" for same-day slots.
  // If the user names the weekday that IS today (e.g. "Monday" on a Monday),
  // match slots labeled "Today" too.
  const now = opts.now || new Date();
  const tz = opts.timeZone || 'America/New_York';
  const todayWeekday = new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'long' }).format(now).toLowerCase();
  const matches = (slots || []).filter((s) => {
    if (!s || !s.label) return false;
    const labelLower = s.label.toLowerCase();
    const dayMatch = labelLower.startsWith(weekday) ||
      (weekday === todayWeekday && labelLower.startsWith('today'));
    return dayMatch && times.some((c) => s.label.includes(c));
  });
  return matches.length === 1 ? matches[0] : null;
}

/**
 * UTC instant for an ET wall-clock time (DST-safe: iterates the zone
 * offset to convergence). month0 is 0-based like Date.UTC. Used to
 * build far-out slots the free-slots feed never returns.
 */
function zonedTimeToUtc(year, month0, day, hh, mm, timeZone) {
  const target = Date.UTC(year, month0, day, hh, mm);
  let guess = target;
  for (let i = 0; i < 3; i++) {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
    }).formatToParts(new Date(guess));
    const get = (t) => parseInt(parts.find((p) => p.type === t).value, 10);
    const asUTC = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'));
    const diff = target - asUTC;
    if (diff === 0) break;
    guess += diff;
  }
  return guess;
}

/**
 * Seller-facing display timezone for this conversation (Oct 29, 2026,
 * Troy): ONLY the Kansas City market is Central — every other market is
 * Eastern. Resolved from the HighLevel number that received the message
 * (10 digits, as normalizePhoneDigits returns). Unknown or missing number
 * defaults to the bot timezone (Eastern) — the pre-change behavior.
 */
function displayTimeZoneFor(toNumber, config) {
  const d = String(toNumber || '').replace(/\D/g, '');
  const ten = d.length === 11 && d[0] === '1' ? d.slice(1) : d;
  if (ten.length === 10 && config.centralMarketNumbers && config.centralMarketNumbers.has(ten)) {
    return config.centralTimezone || 'America/Chicago';
  }
  return config.timezone || 'America/New_York';
}

/** 'Central' or 'Eastern' — the short name for prompt copy. */
function tzShortName(timeZone) {
  return String(timeZone || '').toLowerCase().includes('chicago') ? 'Central' : 'Eastern';
}

/**
 * Re-render slot labels in the seller's local timezone. Slot ISOs are
 * absolute instants — only the human-readable label changes, so the
 * calendar booking always lands on the right moment ("automatically
 * adjusts"). All internal logic (booking window, day resolution) stays
 * in the bot timezone; this is presentation only.
 *
 * Oct 29, 2026, Troy (Ivory Mims lesson): a Kansas City seller read a bare
 * "8:00 AM" as 8:00 Central while the calendar held 8:00 Eastern. Every
 * Central-market label now says the word out loud; Eastern labels stay
 * bare (unambiguous there). Labels rebuild from the ISO each call, so a
 * double relabel can never stack " Central" twice.
 *
 * Nov 11, 2026: `now` is a parameter, not wall-clock. The old code called
 * formatSlot with its default (real `new Date()`), so the "Today" label
 * went stale the day after the slot's date — the Nov 2 timezone tests
 * and the Nov 9 window-pick tests all failed on Nov 11 because Nov 2/9
 * slots no longer read as "Today", which broke pick/claim matching
 * downstream. Callers pass their injected clock; the default keeps the
 * old behavior for direct callers. */
function relabelSlots(slots, timeZone, now = new Date()) {
  const suffix = tzShortName(timeZone) === 'Central' ? ' Central' : '';
  return (slots || []).map((s) =>
    s && s.startISO ? { ...s, label: formatSlot(s.startISO, timeZone, now) + suffix } : s
  );
}

/** Live (non-cancelled) events on the calendar for one ET date. */
async function dayBusyEvents(hl, config, day) {
  const tz = config.timezone;
  const start = zonedTimeToUtc(day.year, day.month, day.day, 0, 0, tz);
  const end = zonedTimeToUtc(day.year, day.month, day.day + 1, 0, 0, tz);
  return hl.getCalendarEvents(config.calendarId, start, end);
}

function slotOverlapsBusy(startMs, endMs, busy) {
  return (busy || []).some((e) => {
    const s = new Date(e.startTime).getTime();
    const en = new Date(e.endTime).getTime();
    return startMs < en && endMs > s;
  });
}

function buildSlot(startMs, timeZone, now = new Date()) {
  const iso = new Date(startMs).toISOString();
  return {
    startISO: iso,
    endISO: new Date(startMs + 30 * 60 * 1000).toISOString(),
    label: formatSlot(iso, timeZone, now),
    synthetic: true,
  };
}

/**
 * Morning slots for one ET date, verified against the calendar's REAL
 * events instead of the free-slots feed. Oct 24, 8:35 PM lesson: the
 * feed returns nothing past ~5 days (Friday, 6 days out, came back
 * empty with no error) — so a far-out day that the feed has no data
 * for is checked here: the spread anchors (9/11/2/4:30), minus anything
 * an existing event overlaps. Sunday yields nothing (not a working day).
 * ONLY used when the feed returned empty for the date — never to
 * override feed data. `opts.more` uses the 8-anchor longer list.
 */
async function getSyntheticDaySlots(hl, config, day, now = new Date(), opts = {}) {
  if (!config.calendarId || !day) return [];
  const tz = config.timezone;
  // Accepts a namedDay ({ date: noon UTC on the ET date }) or a plain
  // { year, month (0-based), day }.
  const etDay = day.date
    ? (() => { const p = etDateParts(day.date, tz); return { year: p.y, month: p.m - 1, day: p.d }; })()
    : { year: day.year, month: day.month, day: day.day };
  const busy = await dayBusyEvents(hl, config, etDay);
  const anchors = opts.more ? MORE_SPREAD_ANCHORS : SPREAD_ANCHORS;
  const refused = new Set(opts.excludeTimes || []);
  const slots = [];
  for (const mins of anchors) {
    const hh = Math.floor(mins / 60);
    const mm = mins % 60;
    const startMs = zonedTimeToUtc(etDay.year, etDay.month, etDay.day, hh, mm, tz);
    if (startMs <= now.getTime() + 60 * 60 * 1000) continue;
    const iso = new Date(startMs).toISOString();
    if (refused.has(iso)) continue;
    if (!inBookingWindow(iso, tz)) continue;
    if (slotOverlapsBusy(startMs, startMs + 30 * 60 * 1000, busy)) continue;
    slots.push(buildSlot(startMs, tz, now));
  }
  return slots;
}

/**
 * First few bookable morning slots of a named month, verified against
 * real events (same far-out lesson as getSyntheticDaySlots). One events
 * fetch for the whole month; days are walked from the 1st until 4 slots
 * are collected. ONLY used when the feed returned empty for the month.
 */
async function getSyntheticMonthSlots(hl, config, namedMonth, now = new Date()) {
  if (!config.calendarId || !namedMonth) return [];
  const tz = config.timezone;
  const mStart = zonedTimeToUtc(namedMonth.year, namedMonth.month, 1, 0, 0, tz);
  const mEnd = zonedTimeToUtc(namedMonth.year, namedMonth.month + 1, 1, 0, 0, tz);
  const events = await hl.getCalendarEvents(config.calendarId, mStart, mEnd);
  const daysInMonth = new Date(Date.UTC(namedMonth.year, namedMonth.month + 1, 0)).getUTCDate();
  const slots = [];
  let daysWithSlots = 0;
  for (let d = 1; d <= daysInMonth && daysWithSlots < 4; d++) {
    const etDay = { year: namedMonth.year, month: namedMonth.month, day: d };
    const busy = (events || []).filter((e) => {
      const p = etDateParts(new Date(e.startTime), tz);
      return p.y === etDay.year && p.m === etDay.month + 1 && p.d === etDay.day;
    });
    let perDay = 0;
    for (const [hh, mm] of [[8, 0], [8, 30], [9, 0], [9, 30]]) {
      if (perDay >= 2) break;
      const startMs = zonedTimeToUtc(etDay.year, etDay.month, etDay.day, hh, mm, tz);
      if (startMs <= now.getTime() + 60 * 60 * 1000) continue;
      const iso = new Date(startMs).toISOString();
      if (!inBookingWindow(iso, tz)) continue;
      if (slotOverlapsBusy(startMs, startMs + 30 * 60 * 1000, busy)) continue;
      slots.push(buildSlot(startMs, tz, now));
      perDay++;
    }
    if (perDay > 0) daysWithSlots++;
  }
  return slots;
}

/**
 * Verify one explicit date pick ("December 15 at 9 am") against real
 * events: the exact requested time, not just the morning set. Returns
 * the synthetic slot or null (taken, out of window, or unparseable).
 * ONLY used when the feed returned empty for that date.
 */
async function verifySyntheticDatePick(hl, config, datePick, now = new Date()) {
  if (!config.calendarId || !datePick || !datePick.times || datePick.times.length !== 1) return null;
  const m = String(datePick.times[0]).match(/(\d{1,2})(?::(\d{2}))?\s*(AM|PM)/i);
  if (!m) return null;
  let hh = parseInt(m[1], 10);
  const mm = m[2] ? parseInt(m[2], 10) : 0;
  if (m[3].toUpperCase() === 'PM' && hh !== 12) hh += 12;
  if (m[3].toUpperCase() === 'AM' && hh === 12) hh = 0;
  const tz = config.timezone;
  const etDay = { year: datePick.year, month: datePick.month, day: datePick.day };
  const startMs = zonedTimeToUtc(etDay.year, etDay.month, etDay.day, hh, mm, tz);
  if (startMs <= now.getTime() + 60 * 60 * 1000) return null;
  const iso = new Date(startMs).toISOString();
  if (!inBookingWindow(iso, tz)) return null;
  const busy = await dayBusyEvents(hl, config, etDay);
  if (slotOverlapsBusy(startMs, startMs + 30 * 60 * 1000, busy)) return null;
  return buildSlot(startMs, tz, now);
}

// ── Availability windows (Nov 9, 2026, Charday Cooke lesson) ──
// A seller stating WHEN they are free ("available after 5p only") must see
// times INSIDE that window. The old path showed the generic daytime list
// (inBookingWindow clips to 8 AM–5 PM) and the model deferred with "I'll
// let my partner know" instead of offering evening times. The offer itself
// is unchanged — same Ashley format, same short-times cap; only the slots
// feeding it change. Hours are minutes-since-midnight in the seller's
// local timezone; the 8 AM–9 PM hours gate always clamps the window.

function resolveAvailabilityWindow(text) {
  const raw = String(text || '').toLowerCase();
  const found = [];
  const add = (kind, label, startMin, endMin, weekendsOnly = false) =>
    found.push({ kind, label, startMin, endMin, weekendsOnly });

  // "after 5p", "after 6pm", "after 5:30 pm", "from 6pm" — explicit hour.
  // The "m" is optional: sellers write "5p" as often as "5pm".
  for (const m of raw.matchAll(/\b(?:after|from)\s+(\d{1,2})(?::(\d{2}))?\s*([ap])\.?m?\.?\b/g)) {
    const h = parseInt(m[1], 10);
    if (h < 1 || h > 12) continue;
    const hour24 = m[3] === 'p' ? (h === 12 ? 12 : h + 12) : (h === 12 ? 0 : h);
    if (hour24 < 8 || hour24 >= 21) continue;
    add('evening', `after ${h} ${m[3].toUpperCase()}M`, hour24 * 60 + (m[2] ? parseInt(m[2], 10) : 0), 21 * 60);
  }
  // Bare hour: "call me after 5", "after 5:30" — 1–7 means PM; 8–11 needs
  // an evening word, else it is genuinely ambiguous. Never a duration:
  // "after 5 months" is a date, not a window.
  for (const m of raw.matchAll(/\b(?:after|from)\s+(\d{1,2})(?::(\d{2}))?\b(?!\s*(?:months?|weeks?|days?|years?)\b)/g)) {
    // A marker right after the hour belongs to the loop above; skip those.
    const after = raw.slice(m.index + m[0].length);
    if (/^\s*[ap]\.?m?\.?\b/.test(after)) continue;
    const h = parseInt(m[1], 10);
    if (h < 1 || h > 12) continue;
    let hour24;
    if (h <= 7) hour24 = h + 12;
    else if (/(evening|night)/.test(raw)) hour24 = h + 12;
    else continue;
    if (hour24 >= 21) continue;
    add('evening', `after ${h} PM`, hour24 * 60 + (m[2] ? parseInt(m[2], 10) : 0), 21 * 60);
  }
  // "before noon" / "before 12" → morning. "before 5pm" → 8 AM until then.
  if (/\bbefore\s+(noon|12)\b/.test(raw)) {
    add('morning', 'before noon', 8 * 60, 12 * 60);
  }
  for (const m of raw.matchAll(/\bbefore\s+(\d{1,2})(?::(\d{2}))?\s*([ap])\.?m?\.?\b/g)) {
    const h = parseInt(m[1], 10);
    if (h < 1 || h > 12) continue;
    const hour24 = m[3] === 'p' ? (h === 12 ? 12 : h + 12) : (h === 12 ? 0 : h);
    const endMin = hour24 * 60 + (m[2] ? parseInt(m[2], 10) : 0);
    if (endMin <= 8 * 60 || endMin > 21 * 60) continue;
    add(endMin <= 12 * 60 ? 'morning' : 'daytime', `before ${h} ${m[3].toUpperCase()}M`, 8 * 60, endMin);
  }
  // "after work" is an evening window, full stop.
  if (/\bafter\s+work\b/.test(raw)) {
    add('evening', 'after work', 17 * 60, 21 * 60);
  }
  // Word windows need availability context — "Good evening, thanks" is a
  // greeting, not a window. "mornings or evenings work" is two windows:
  // ambiguous, so it resolves to nothing (the model handles it).
  const availCtx = /(available|only|works?|free|prefer|usually|generally|best|call me|reach me)/.test(raw);
  if (availCtx) {
    if (/\bevenings?\b/.test(raw)) add('evening', 'evenings', 17 * 60, 21 * 60);
    if (/\bnights?\b/.test(raw)) add('evening', 'evenings', 17 * 60, 21 * 60);
    if (/\bmornings?\b/.test(raw)) add('morning', 'mornings', 8 * 60, 12 * 60);
    if (/\bafternoons?\b/.test(raw)) add('afternoon', 'afternoons', 12 * 60, 17 * 60);
  }
  if (/\bweekends?\b/.test(raw) && /(only|weekends?\s+works?|free|available|prefer)/.test(raw)) {
    add('weekend', 'the weekend', 8 * 60, 21 * 60, true);
  }

  // One window, however it was phrased, wins. Two different windows (or
  // two different "after" hours) is ambiguous — return nothing and let the
  // model ask.
  const unique = [...new Map(found.map((w) => [`${w.startMin}-${w.endMin}-${w.weekendsOnly}`, w])).values()];
  if (unique.length !== 1) return null;
  return unique[0];
}

function minutesInZone(iso, timeZone) {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', minute: 'numeric', hour12: false }).formatToParts(new Date(iso));
  const h = parseInt(parts.find((p) => p.type === 'hour').value, 10) % 24;
  const m = parseInt(parts.find((p) => p.type === 'minute').value, 10);
  return h * 60 + m;
}

/**
 * The seller's stated availability window, recovered from the THREAD —
 * not just the current message (Nov 9, 2026, Charday Cooke round 2).
 * The window lives in the message that stated it; a later pick
 * ("5:30 is perfect") or fallback offer must still use it. Scans the
 * seller's inbound messages oldest → newest; the LAST window stated
 * wins (a seller can change their window). Outbound messages never
 * state the seller's window.
 */
function resolveWindowFromHistory(messages) {
  let found = null;
  for (const m of (messages || [])) {
    if (!m || m.direction !== 'inbound' || !m.body) continue;
    const w = resolveAvailabilityWindow(m.body);
    if (w) found = w;
  }
  return found;
}

function weekdayShortInZone(iso, timeZone) {
  return new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short' }).format(new Date(iso));
}

// Same 5-day horizon, >now+1h, and Mon–Sat rule as getOfferSlots — but the
// hour filter is the seller's window clamped to the 8 AM–9 PM hours gate,
// NOT inBookingWindow's 8 AM–5 PM clip. Same slot shape, same cap.
// The window hours are the SELLER's local hours: opts.timeZone (the
// market timezone) when given, else the bot timezone. A KC seller's
// "after 5p" is 5 PM Central — evaluating it in Eastern would offer
// 4:30 PM Central, half an hour before they are free.
async function getWindowSlots(hl, config, window, now = new Date(), opts = {}) {
  if (!config.calendarId || !window) return [];
  const tz = opts.timeZone || config.timezone;
  const start = now.getTime();
  const end = start + (config.slotDaysAhead || 5) * 24 * 60 * 60 * 1000;
  const raw = await hl.getFreeSlots(config.calendarId, start, end);
  const startMin = Math.max(window.startMin, (config.hoursStart ?? 8) * 60);
  const endMin = Math.min(window.endMin, (config.hoursEnd ?? 21) * 60);
  const excluded = new Set((opts.excludeDays || []).map((d) => String(d).toLowerCase()));
  const refused = new Set(opts.excludeTimes || []);
  const kept = (raw || []).filter((iso) => {
    const t = new Date(iso).getTime();
    if (t <= start + 60 * 60 * 1000) return false;
    if (refused.has(iso)) return false;
    const wd = weekdayShortInZone(iso, tz);
    if (wd === 'Sun') return false;
    if (window.weekendsOnly && wd !== 'Sat') return false;
    const mins = minutesInZone(iso, tz);
    if (mins < startMin || mins >= endMin) return false;
    if (excluded.size) {
      const day = new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'long' }).format(new Date(iso)).toLowerCase();
      if (excluded.has(day)) return false;
    }
    return true;
  });
  // Dec 4, 2026 (Paul, Troy): NO spacing here — every half-hour slot in
  // the window, consecutive. (Was: spaceSlots, Nov 27 mirror — removed,
  // see above.) Under Troy's Dec 4 spread rule the WINDOWED offer stays
  // consecutive — the window IS the constraint — while the default and
  // named-day offers spread. `more` lifts the cap to 8 for a decline
  // follow-up (still consecutive inside the window).
  const cap = opts.more ? 8 : (config.slotOfferCount || 4);
  return kept.slice(0, cap).map((iso) => ({
    startISO: iso,
    endISO: new Date(new Date(iso).getTime() + 30 * 60 * 1000).toISOString(),
    label: formatSlot(iso, tz, now),
  }));
}

/**
 * Build a bookable slot from a seller-named day + time that matched NO
 * slot list (Dec 1, 2026, Michael Wilson — Troy's BOT BOOKS
 * IN-SCHEDULE TIMES hard lock): when a seller names a time inside the
 * work schedule, the bot just schedules it — NEVER "that time isn't
 * open." Friday 9:30 AM was inside work hours and the bot rejected it
 * because the time matched no slot in the feed; that cost the seller.
 * The calendar create is the authority — this only constructs the
 * slot; the handler still attempts createAppointment and only a real
 * create failure falls through to the model. Out-of-schedule times
 * (evenings, Sundays, past, or past the offer horizon) return null:
 * those still get the model's offer. A bare hour ("9") is deliberately
 * not parsed (same exclusion as findInboundPickSlot). A colon time
 * without meridiem tries AM first, then PM — the first in-schedule
 * reading wins ("9:30" = 9:30 AM; "4:30" = 4:30 PM).
 */
function buildInSchedulePickSlot(text, namedDay, now, timeZone, daysAhead = 5, windowTimeZone) {
  if (!namedDay || !namedDay.date) return null;
  const t = String(text || '');
  const tryBuild = (hh, mm) => {
    if (hh == null || mm == null || mm > 59) return null;
    const { y, m: mo, d } = etDateParts(namedDay.date, timeZone);
    const start = zonedTimeToUtc(y, mo - 1, d, hh, mm, timeZone);
    const startISO = new Date(start).toISOString();
    // Window stays on Troy's work schedule (ET); the seller's named
    // wall time is read in THEIR timezone (Dec 9, 2026, Michael
    // Sosebee: a Central "1:00 PM" constructed as 1 PM Eastern booked
    // the wrong hour and dodged the real conflict).
    if (!inBookingWindow(startISO, windowTimeZone || timeZone)) return null;
    if (start <= now.getTime() + 60 * 60 * 1000) return null;
    if (start > now.getTime() + daysAhead * 24 * 60 * 60 * 1000) return null;
    return {
      startISO,
      endISO: new Date(start + 30 * 60 * 1000).toISOString(),
      label: formatSlot(startISO, timeZone, now) + (tzShortName(timeZone) === 'Central' ? ' Central' : ''),
      synthetic: true,
    };
  };
  const colonMeridiem = t.match(/\b(\d{1,2}):(\d{2})\s*([ap])\.?m\.?\b/i);
  if (colonMeridiem) {
    let hh = parseInt(colonMeridiem[1], 10);
    const mm = parseInt(colonMeridiem[2], 10);
    const ap = colonMeridiem[3].toLowerCase();
    if (ap === 'p' && hh < 12) hh += 12;
    if (ap === 'a' && hh === 12) hh = 0;
    return tryBuild(hh, mm);
  }
  const colonBare = t.match(/\b(\d{1,2}):(\d{2})\b/);
  if (colonBare) {
    const h = parseInt(colonBare[1], 10);
    const mm = parseInt(colonBare[2], 10);
    if (h < 1 || h > 12) return null;
    return tryBuild(h % 12, mm) || tryBuild((h % 12) + 12, mm);
  }
  const hourMeridiem = t.match(/\b(\d{1,2})\s*([ap])\.?m\.?\b/i);
  if (hourMeridiem) {
    let hh = parseInt(hourMeridiem[1], 10);
    const ap = hourMeridiem[2].toLowerCase();
    if (ap === 'p' && hh < 12) hh += 12;
    if (ap === 'a' && hh === 12) hh = 0;
    return tryBuild(hh, 0);
  }
  return null;
}

// ── Stated-day recovery + bare-time picks (Dec 1, 2026, Michael Wilson) ──

/**
 * The seller's stated DAY, recovered from the THREAD — not just the
 * current message (same history recovery as resolveWindowFromHistory,
 * Nov 9 Charday round 2). The seller says "Friday is my day off" in
 * one message and "9:30 could work" in the next — the day lives in the
 * earlier message, and the bare time only makes sense against it. Scans
 * inbound messages newest → oldest; the most recent named day wins (a
 * seller can change their day). Falls back to the day of the most
 * recent outbound time offer — the seller answering "9:30 could work"
 * to a Friday offer named Friday by answering it. Outbound text never
 * states the seller's day on its own; it only echoes the offer the
 * seller is answering. Returns the resolveNamedDay shape
 * { weekday, date } or null.
 */
function resolveDayFromHistory(messages, now = new Date(), timeZone) {
  const msgs = Array.isArray(messages) ? messages : [];
  for (let i = msgs.length - 1; i >= 0; i--) {
    const m = msgs[i];
    if (!m || m.direction !== 'inbound' || !m.body) continue;
    const day = resolveNamedDay(m.body, now, timeZone);
    if (day) return day;
  }
  for (let i = msgs.length - 1; i >= 0; i--) {
    const m = msgs[i];
    if (!m || m.direction !== 'outbound' || !m.body) continue;
    // Concrete weekday names only: an outbound "today" is the offer's
    // own day, not a stated day — recovering it would turn every
    // same-day offer into a day override and hijack the window path
    // (it did exactly that to the Charday window tests: a "Would today
    // at 5:30..." offer became a Monday day-override and the evening
    // window never ran). "tomorrow" is excluded for the same reason.
    // Dec 10, 2026 (GUTIERREZ HOLDINGS LLC, Carolina): a MULTI-DAY
    // offer ("today at 1:30, 2:00, or 2:30 PM, or Friday at 4:30 PM")
    // recovered Friday — the only concrete weekday — and the seller's
    // bare "At 2:30 is will be good" recombined into Friday 2:30, a
    // slot never offered. today/tomorrow now COUNT as days for the
    // multi-day check (they still never recover as a stated day on
    // their own): a multi-day offer recovers NO day, and the
    // offered-slot matcher (matchOfferedPick) owns the bare pick.
    const found = new Set();
    for (const w of String(m.body).toLowerCase().matchAll(
      /\b(sunday|monday|tuesday|wednesday|thursday|friday|saturday|mon|tue|tues|wed|thu|thur|thurs|fri|today|tomorrow)\b/g
    )) {
      found.add(WEEKDAY_ALIASES[w[1]] || w[1]);
    }
    if (found.size > 1) return null;
    if (found.size !== 1) continue;
    if (found.has('today') || found.has('tomorrow')) continue;
    // Reuse the day resolver on the single weekday word found.
    const day = resolveNamedDay([...found][0], now, timeZone);
    if (day) return day;
  }
  return null;
}

/**
 * Bare-time pick (Dec 1, 2026, Michael Wilson): the seller answers a
 * day's offer with just the time ("9:30 could work") — no weekday in
 * the message, so findInboundPickSlot (weekday+time) returns null and
 * the pick fell through to the model, which re-tried it and got
 * "That time isn't open". Match the bare time against the stated day's
 * own slots (recovered from the thread by resolveDayFromHistory): a
 * clock time with a colon ("9:30") or a meridiem ("9am") is a pick; a
 * bare hour ("9") is not — the same deliberate exclusion as
 * findInboundPickSlot. Exactly one distinct time matching exactly one
 * slot books; anything ambiguous (two times, AM+PM both present) is
 * null and falls through to the model.
 */
function findBareTimePickSlot(text, daySlots) {
  const raw = String(text || '');
  const cleaned = raw
    .replace(/\b(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+\d{1,2}\b/gi, ' ')
    .replace(/\b\d{1,2}(?:st|nd|rd|th)\b/gi, ' ');
  const times = new Map(); // "h:mm" -> { hour, minute, meridiem|null }
  for (const m of cleaned.matchAll(/\b(\d{1,2})(?::(\d{2}))?\s*([ap])\.?m\.?\b/gi)) {
    const h = parseInt(m[1], 10);
    if (h < 1 || h > 12) continue;
    const mm = m[2] || '00';
    times.set(`${h}:${mm}`, { hour: h, minute: mm, meridiem: m[3].toUpperCase() });
  }
  for (const m of cleaned.matchAll(/\b(\d{1,2}):(\d{2})\b/g)) {
    const h = parseInt(m[1], 10);
    if (h < 1 || h > 12) continue;
    const key = `${h}:${m[2]}`;
    if (!times.has(key)) times.set(key, { hour: h, minute: m[2], meridiem: null });
  }
  // Dec 9, 2026 (Michael Sosebee variants): a message that is ONLY
  // digits is a bare pick in shorthand — "330" = 3:30, "1000" = 10:00,
  // "1" = 1:00. Whole-message only, so prices/addresses never parse.
  if (!times.size) {
    const bare = cleaned.trim().match(/^(\d{1,2})(\d{2})?$/) || cleaned.trim().match(/^(\d)(\d{2})$/);
    if (bare) {
      const h = parseInt(bare[1], 10);
      const mm = bare[2] || '00';
      if (h >= 1 && h <= 12 && parseInt(mm, 10) < 60) {
        times.set(`${h}:${mm}`, { hour: h, minute: mm, meridiem: null });
      }
    }
  }
  if (times.size !== 1) return null;
  const { hour, minute, meridiem } = [...times.values()][0];
  const candidates = meridiem
    ? [`${hour}:${minute} ${meridiem}M`]
    : [`${hour}:${minute} AM`, `${hour}:${minute} PM`];
  const matches = (daySlots || []).filter((s) =>
    s && s.label && candidates.some((c) => s.label.includes(c))
  );
  return matches.length === 1 ? matches[0] : null;
}

// ── Offered-slot matching (Dec 10, 2026, GUTIERREZ HOLDINGS LLC) ─────
// The bot offered today 1:30 / 2:00 / 2:30 PM or Friday 4:30 PM; the
// seller picked bare "At 2:30 is will be good"; the bot confirmed
// "Friday at 2:30 PM" — a day from one offered slot recombined with a
// time from another. Rule: a bare time pick matches the OFFERED slot
// carrying that time, exactly as offered (day + time together), never
// a recombination. These helpers parse the (day, time) pairs out of
// the most recent outbound offer and match the seller's pick against
// those pairs only.

const OFFER_TEXT_RE = /(work for a quick chat|which works|openings|open times|available times)/i;

/**
 * Parse the (day, time) pairs an outbound offer actually offered.
 * Ashley shapes handled:
 *   "Would today at 1:30, 2:00, or 2:30 PM work for a quick chat?"
 *     (one day, shared meridiem on the last time)
 *   "I have Today at 1:30 PM, Today at 2:00 PM, or Friday at
 *    4:30 PM — which works for you?" (day repeated per slot)
 *   "openings Thursday at 8:00 AM, 10:00 AM, 1:00 PM, or 3:30 PM
 *    Central. Which works for you?"
 * Returns [{ dayToken, weekday, dateKey, hour24, minute, label }]
 * deduped, or [] when the text is not a time offer / carries no
 * day+time pair. dateKey is the resolved calendar date in timeZone
 * (today/tomorrow/weekday → next occurrence on/after now).
 */
function parseOfferedSlots(text, now = new Date(), timeZone) {
  // Dec 11, 2026 (Troy, Gutierrez re-check): the Dec 10 matcher only
  // recognised the deterministic templates. The MODEL also offers the
  // same real slots in its own words ("My partner can do today at
  // 1:30 PM, 2:00 PM, 2:30 PM, or Friday at 4:30 PM. Any of those
  // work?"), and that offer parsed to NOTHING — the bare pick fell
  // back to the whole-day branches the recombination came from. Any
  // outbound QUESTION carrying day+time pairs is an offer (or our own
  // which-day clarification, whose pairs are the same offered slots);
  // confirmations and statements carry no question mark and stay out.
  // Month-dates/ordinals are stripped so "Friday, December 11 at
  // 2:30" can never read the 11 as an hour.
  const raw = String(text || '')
    .replace(/\b(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+\d{1,2}\b/gi, ' ')
    .replace(/\b\d{1,2}(?:st|nd|rd|th)\b/gi, ' ');
  if (!OFFER_TEXT_RE.test(raw) && !raw.includes('?')) return [];
  const tz = timeZone || 'America/New_York';
  // Day token | colon time | hour+meridiem ("2 PM") | bare hour in a
  // time list ("today at 1:30, 2, 2:30" — the 2 is 2:00, shared
  // meridiem below). A bare hour counts only after at/comma/or and
  // only when a list separator or the question follows it, so an
  // address or a price in the same text never becomes a slot.
  const tokenRe = /\b(today|tomorrow|sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b|\b(\d{1,2}):(\d{2})(?:\s*([ap])\.?m\.?)?\b|\b(\d{1,2})\s*([ap])\.?m\.?\b|(?:\bat\b|,|\bor\b)\s*(\d{1,2})(?=\s*(?:,|\bor\b|\?))/gi;
  const entries = [];
  let currentDay = null;
  for (const m of raw.matchAll(tokenRe)) {
    if (m[1]) {
      currentDay = m[1].toLowerCase();
      continue;
    }
    if (!currentDay) continue;
    const h = parseInt(m[2] || m[5] || m[7], 10);
    const minute = m[3] ? parseInt(m[3], 10) : 0;
    if (h < 1 || h > 12 || minute > 59) continue;
    entries.push({
      dayToken: currentDay,
      hour12: h,
      minute,
      meridiem: (m[4] || m[6]) ? (m[4] || m[6]).toUpperCase() : null,
    });
  }
  if (!entries.length) return [];
  // Shared-meridiem shape: bare times inherit the next stated
  // meridiem in the offer (formatOfferQuestion states it once, on
  // the last time, only when every time shares it). A bare time with
  // no meridiem anywhere in the offer falls back to the in-window
  // reading (2:30 = 2:30 PM).
  for (let i = 0; i < entries.length; i++) {
    if (entries[i].meridiem) continue;
    const next = entries.slice(i + 1).find((e) => e.meridiem);
    const prev = [...entries.slice(0, i)].reverse().find((e) => e.meridiem);
    entries[i].meridiem = (next || prev || {}).meridiem || null;
  }
  const out = [];
  const seen = new Set();
  for (const e of entries) {
    const reading = e.meridiem
      ? { hour24: e.meridiem === 'P' ? (e.hour12 % 12) + 12 : e.hour12 % 12, minute: e.minute }
      : inWindowHour24(e.hour12, e.minute, null);
    if (!reading) continue;
    const named = resolveNamedDay(e.dayToken, now, tz);
    if (!named) continue;
    const p = etDateParts(named.date, tz);
    const dateKey = `${p.y}-${p.m}-${p.d}`;
    const key = `${dateKey}|${reading.hour24}:${reading.minute}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const dayLabel = e.dayToken === 'today'
      ? 'today'
      : e.dayToken.charAt(0).toUpperCase() + e.dayToken.slice(1);
    const h12 = reading.hour24 % 12 || 12;
    const mm = String(reading.minute).padStart(2, '0');
    out.push({
      dayToken: e.dayToken,
      weekday: named.weekday,
      dateKey,
      hour24: reading.hour24,
      minute: reading.minute,
      label: `${dayLabel} at ${h12}:${mm} ${reading.hour24 >= 12 ? 'PM' : 'AM'}`,
    });
  }
  return out;
}

/** The (day, time) pairs from the most recent outbound time offer. */
function lastOfferedSlots(history, now = new Date(), timeZone) {
  const msgs = Array.isArray(history) ? history : [];
  for (let i = msgs.length - 1; i >= 0; i--) {
    const m = msgs[i];
    if (!m || m.direction !== 'outbound' || !m.body) continue;
    if (m.status === 'failed') continue;
    const pairs = parseOfferedSlots(m.body, now, timeZone);
    if (pairs.length) return pairs;
  }
  return [];
}

/** Pool slot on the pair's exact date + time (in timeZone), or null. */
function poolSlotForPair(pair, pool, timeZone) {
  const tz = timeZone || 'America/New_York';
  return (pool || []).find((s) => {
    if (!s || !s.startISO) return false;
    const p = etDateParts(new Date(s.startISO), tz);
    return `${p.y}-${p.m}-${p.d}` === pair.dateKey
      && minutesInZone(s.startISO, tz) === pair.hour24 * 60 + pair.minute;
  }) || null;
}

/**
 * Match a BARE time pick against the offered pairs. Returns:
 *   { status: 'matched', pair, slot, offered } — exactly one offered
 *     pair carries the picked time; slot is that pair resolved
 *     against the pool (null when it is no longer free — the caller
 *     must NOT fall through to a recombination branch).
 *   { status: 'ambiguous', pairs, offered } — the same time was
 *     offered on two+ days; the caller asks which day, never guesses.
 *   null — no offered pairs, the seller named a day themselves
 *     (explicit day+time picks ride findInboundPickSlot), no single
 *     clock time in the message, or the time was never offered
 *     (seller-named-time paths own it).
 */
function matchOfferedPick(text, history, pool, now = new Date(), timeZone) {
  const tz = timeZone || 'America/New_York';
  const offered = lastOfferedSlots(history, now, tz);
  if (!offered.length) return null;
  const namedDay = resolveNamedDay(text, now, tz);
  if (namedDay) {
    // Dec 11, 2026 (Troy, Gutierrez re-check): the answer to our own
    // which-day clarification is usually JUST the day ("today",
    // "Friday") with no time repeated. That returned null here and
    // the pick fell to the model, free to guess again. When the most
    // recent outbound IS the clarification and the seller names one
    // of its days and no time, that day's clarified pair is the pick.
    // A day+time message still rides findInboundPickSlot below.
    if (parseTimeMentions(text).length) return null;
    const msgs = Array.isArray(history) ? history : [];
    const lastOut = [...msgs].reverse().find((m) => m && m.direction === 'outbound' && m.body && m.status !== 'failed');
    if (!lastOut || !/did you mean/i.test(lastOut.body)) return null;
    const p = etDateParts(namedDay.date, tz);
    const dateKey = `${p.y}-${p.m}-${p.d}`;
    const candidates = offered.filter((pair) => pair.dateKey === dateKey);
    if (candidates.length !== 1) return null;
    const withSlots = offered.map((pair) => ({ pair, slot: poolSlotForPair(pair, pool, tz) }));
    return { status: 'matched', pair: candidates[0], slot: poolSlotForPair(candidates[0], pool, tz), offered: withSlots };
  }
  let mentions = parseTimeMentions(text);
  if (!mentions.length) {
    // Whole-message shorthand ("330", "1") — same rule as
    // findBareTimePickSlot.
    const bare = String(text || '').trim().match(/^(\d{1,2})(\d{2})?$/);
    if (bare) {
      const h = parseInt(bare[1], 10);
      const mm = bare[2] ? parseInt(bare[2], 10) : 0;
      if (h >= 1 && h <= 12 && mm < 60) {
        mentions = [{ hour12: h, minute: mm, meridiem: null }];
      }
    }
  }
  const distinct = [...new Map(mentions.map((m) => [
    `${m.hour12}:${m.minute}:${m.meridiem || ''}`, m,
  ])).values()];
  if (distinct.length !== 1) return null;
  const pick = distinct[0];
  const candidates = offered.filter((pair) => {
    if (pair.minute !== pick.minute) return false;
    if ((pair.hour24 % 12 || 12) !== pick.hour12) return false;
    if (pick.meridiem) {
      const wantPm = pick.meridiem === 'P' || pick.meridiem === 'PM';
      if ((pair.hour24 >= 12) !== wantPm) return false;
    }
    return true;
  });
  if (!candidates.length) return null;
  const withSlots = offered.map((pair) => ({ pair, slot: poolSlotForPair(pair, pool, tz) }));
  if (candidates.length > 1) {
    return { status: 'ambiguous', pairs: candidates, offered: withSlots };
  }
  const pair = candidates[0];
  return { status: 'matched', pair, slot: poolSlotForPair(pair, pool, tz), offered: withSlots };
}

// ── Daypart windows (Dec 10, 2026, Michael Larson Living Trust) ─────
// The seller stated a window ("tomorrow afternoon") and the bot
// stalled without offering times. resolveAvailabilityWindow needs
// availability context words ("works", "free", ...) and carries no
// day, so a bare "tomorrow afternoon" resolved to nothing (or to a
// day-less window the named-day block then skipped). This resolver
// catches the daypart+day / daypart+context shapes; the handler's
// draft guard turns a no-times stall into concrete in-window times.

const DAYPART_WINDOWS = {
  morning: { kind: 'morning', label: 'mornings', startMin: 8 * 60, endMin: 12 * 60 },
  afternoon: { kind: 'afternoon', label: 'afternoons', startMin: 12 * 60, endMin: 17 * 60 },
  evening: { kind: 'evening', label: 'evenings', startMin: 17 * 60, endMin: 21 * 60 },
};

function resolveDaypartWindow(text) {
  const raw = String(text || '').toLowerCase();
  const m = raw.match(/\b(morning|afternoon|evening)s?\b/);
  if (!m) return resolveAvailabilityWindow(text);
  // A greeting is not a window: "Good afternoon, is it still
  // available?" states no availability — checked BEFORE
  // resolveAvailabilityWindow, whose availability context would
  // read "available" + "afternoon" as an afternoons window. Still a
  // window when real scheduling context follows the greeting
  // ("Good afternoon — tomorrow afternoon works for me").
  const before = raw.slice(0, m.index);
  let daypart = m[1];
  if (/\bgood\s*$/.test(before)) {
    const after = raw.slice(m.index + m[0].length);
    const second = after.match(/\b(morning|afternoon|evening)s?\b/);
    if (!second) return null;
    // The stated window is the SECOND daypart, never the greeting's.
    daypart = second[1];
    const w = DAYPART_WINDOWS[daypart];
    return { ...w, weekendsOnly: false };
  }
  const existing = resolveAvailabilityWindow(text);
  if (existing) return existing;
  const hasContext = /\b(today|tomorrow|monday|tuesday|wednesday|thursday|friday|saturday|sunday|works?|free|available|call|talk|chat|best|prefer|only|this)\b/.test(raw);
  if (!hasContext) return null;
  const w = DAYPART_WINDOWS[daypart];
  return { ...w, weekendsOnly: false };
}

/**
 * Up to `max` real pool slots inside the window, spread across it
 * (anchors evenly spaced, nearest slot at/after each — an afternoon
 * pool offers ~12:00 / 1:30 / 2:30 / 4:00, never a bunched run).
 * opts.dateKey ('y-m-d' in timeZone) pins the slots to one day —
 * "tomorrow afternoon" offers tomorrow's afternoon, not today's.
 */
function spreadWindowSlots(pool, window, timeZone, opts = {}) {
  if (!window) return [];
  const tz = timeZone || 'America/New_York';
  const max = opts.max || 4;
  const seen = new Set();
  const kept = [];
  for (const s of pool || []) {
    if (!s || !s.startISO || seen.has(s.startISO)) continue;
    const mins = minutesInZone(s.startISO, tz);
    if (mins < window.startMin || mins >= window.endMin) continue;
    if (opts.dateKey) {
      const p = etDateParts(new Date(s.startISO), tz);
      if (`${p.y}-${p.m}-${p.d}` !== opts.dateKey) continue;
    }
    seen.add(s.startISO);
    kept.push(s);
  }
  kept.sort((a, b) => new Date(a.startISO) - new Date(b.startISO));
  if (kept.length <= max) return kept;
  const span = window.endMin - window.startMin;
  const picked = [];
  const used = new Set();
  for (let i = 0; i < max; i++) {
    const anchor = window.startMin + Math.floor((span * i) / max);
    const slot = kept.find(
      (s) => !used.has(s.startISO) && minutesInZone(s.startISO, tz) >= anchor
    );
    if (slot) {
      used.add(slot.startISO);
      picked.push(slot);
    }
  }
  return picked.sort((a, b) => new Date(a.startISO) - new Date(b.startISO));
}

// ── Seller counter-times (Troy, Dec 4, 2026, live voice call) ───────────
// "I can't make nine o'clock. How about eleven o'clock? Or how about two
// o'clock? Or how about three o'clock? Or maybe 4:30" — the bot BOOKS
// the seller's time. The ONLY refusal is a genuine calendar conflict
// (that exact window already booked). These parsers split the reply into
// REFUSED times (the ones the seller can't make) and PROPOSED times (the
// ones they counter with), so the handler can book a proposed time that
// is a real free slot, and never re-offer a refused one.
const WORD_HOURS = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7,
  eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
};

/**
 * Every clock-time mention in the text, in message order. Digit forms
 * need a colon and/or a meridiem ("11:00", "11am", "4:30") or "o'clock"
 * ("9 o'clock") — a bare digit hour is deliberately NOT parsed, the
 * same exclusion as the pick parsers — unless opts.bareHours is set.
 * Word forms need "o'clock" ("nine o'clock") unless opts.looseWords is
 * set. Returns [{ hour12, minute, meridiem, raw, index }]. Month names
 * and ordinals are stripped first so a date ("October 27", "the 15th")
 * can never hijack the hour position.
 */
function parseTimeMentions(text, opts = {}) {
  const raw = String(text || '');
  const cleaned = raw
    .replace(/\b(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+\d{1,2}\b/gi, ' ')
    .replace(/\b\d{1,2}(?:st|nd|rd|th)\b/gi, ' ');
  const out = [];
  const used = [];
  const claim = (start, end, mention) => {
    if (used.some(([s, e]) => start < e && end > s)) return;
    used.push([start, end]);
    out.push(mention);
  };
  // Digit + meridiem, colon optional: "11am", "11:00 am", "4:30pm".
  for (const m of cleaned.matchAll(/\b(\d{1,2})(?::(\d{2}))?\s*([ap])\.?m\.?\b/gi)) {
    const h = parseInt(m[1], 10);
    if (h < 1 || h > 12) continue;
    claim(m.index, m.index + m[0].length, {
      hour12: h, minute: m[2] ? parseInt(m[2], 10) : 0,
      meridiem: m[3].toUpperCase(), raw: m[0], index: m.index,
    });
  }
  // Digit + colon, no meridiem: "11:00", "4:30".
  for (const m of cleaned.matchAll(/\b(\d{1,2}):(\d{2})\b/g)) {
    const h = parseInt(m[1], 10);
    if (h < 1 || h > 12) continue;
    claim(m.index, m.index + m[0].length, {
      hour12: h, minute: parseInt(m[2], 10),
      meridiem: null, raw: m[0], index: m.index,
    });
  }
  // Digit + o'clock: "9 o'clock".
  for (const m of cleaned.matchAll(/\b(\d{1,2})\s+o['’]?\s?clock\b/gi)) {
    const h = parseInt(m[1], 10);
    if (h < 1 || h > 12) continue;
    claim(m.index, m.index + m[0].length, {
      hour12: h, minute: 0, meridiem: null, raw: m[0], index: m.index,
    });
  }
  // Word-hour + o'clock: "nine o'clock", "eleven o'clock".
  const wordNames = Object.keys(WORD_HOURS).join('|');
  for (const m of cleaned.matchAll(new RegExp(`\\b(${wordNames})\\s+o['’]?\\s?clock\\b`, 'gi'))) {
    claim(m.index, m.index + m[0].length, {
      hour12: WORD_HOURS[m[1].toLowerCase()], minute: 0,
      meridiem: null, raw: m[0], index: m.index,
    });
  }
  // Loose bare word-hours ("nine", "eleven") — only when the caller asks
  // (refusal detection), where a bare word-hour is a refused time.
  if (opts.looseWords) {
    for (const m of cleaned.matchAll(new RegExp(`\\b(${wordNames})\\b`, 'gi'))) {
      claim(m.index, m.index + m[0].length, {
        hour12: WORD_HOURS[m[1].toLowerCase()], minute: 0,
        meridiem: null, raw: m[0], index: m.index,
      });
    }
  }
  // Loose bare digit hours ("9", "11") — only when the caller asks
  // (refusal detection). A bare digit in a PROPOSAL is never parsed:
  // "I have 2 houses, how about 11?" must never book 2:00 PM.
  if (opts.bareHours) {
    for (const m of cleaned.matchAll(/\b(\d{1,2})\b/g)) {
      const h = parseInt(m[1], 10);
      if (h < 1 || h > 12) continue;
      claim(m.index, m.index + m[0].length, {
        hour12: h, minute: 0, meridiem: null, raw: m[0], index: m.index,
      });
    }
  }
  out.sort((a, b) => a.index - b.index);
  return out;
}

/**
 * The in-window 24-hour reading of a 12-hour mention, or null when
 * there is none. A meridiem pins the reading; without one, AM is tried
 * first, then PM ("9:30" = 9:30 AM; "4:30" = 4:30 PM; "2" = 2:00 PM).
 * The window is 8:00 AM–4:59 PM (the booking window).
 */
function inWindowHour24(hour12, minute, meridiem) {
  const mm = parseInt(minute, 10) || 0;
  const readings = meridiem
    ? [meridiem === 'PM' ? (hour12 % 12) + 12 : hour12 % 12]
    : [hour12 % 12, (hour12 % 12) + 12];
  for (const h24 of readings) {
    if (h24 >= 8 && h24 < 17) return { hour24: h24, minute: mm };
  }
  return null;
}

const COUNTER_DECLINE_MARKER = /\b(can'?t|cannot|won'?t|doesn'?t|don'?t|does not|do not|not available|not free|unavailable|busy|no good)\b/i;

/**
 * Split a seller's reply to an offer into REFUSED and PROPOSED clock
 * times. Clauses break at sentence ends and before proposal openers
 * ("how about", "what about", "maybe", "could we", "try", "how's") —
 * NOT on a bare "or", so "I can't do 9 or 11" stays one refusal clause
 * and both times are refused. A clause with a decline marker is a
 * refusal (loose parsing: bare hours count); any other clause is a
 * proposal (strict parsing only — a bare digit never proposes).
 * Known limit: a comma-joined mixed clause with no proposal opener
 * ("Can't do nine, eleven works?") reads as one refusal and falls
 * through to the model — a safe miss, never a bad booking.
 * "Can't wait" is enthusiasm, not a refusal.
 */
function parseCounterTimes(text) {
  const raw = String(text || '');
  const sentences = raw.split(/(?<=[.!?])\s+/);
  const clauses = [];
  for (const s of sentences) {
    for (const p of s.split(/(?=\b(?:how about|what about|maybe|could we|try|how'?s)\b)/i)) {
      if (p.trim()) clauses.push(p.trim());
    }
  }
  const refused = [];
  const proposed = [];
  for (const clause of clauses) {
    if (/can'?t wait/i.test(clause)) continue;
    if (COUNTER_DECLINE_MARKER.test(clause)) {
      refused.push(...parseTimeMentions(clause, { looseWords: true, bareHours: true }));
    } else {
      proposed.push(...parseTimeMentions(clause));
    }
  }
  return { refused, proposed };
}

/**
 * Find the first PROPOSED counter-time that is a real free slot in the
 * pool on the given day — the seller's counter, booked. Returns the
 * pool slot or null. A proposed time with no in-window reading, or no
 * free slot at that exact start, is NOT invented: null means the time
 * is genuinely booked, and the handler offers the remaining free times
 * instead (the only refusal Troy allows).
 */
function findCounterTimeSlot(text, day, pool, now, timeZone) {
  if (!day || !day.date) return null;
  const { proposed } = parseCounterTimes(text);
  if (!proposed.length) return null;
  const tz = timeZone || 'America/New_York';
  const { y, m: mo, d } = etDateParts(day.date, tz);
  const at = now ? now.getTime() : Date.now();
  for (const mention of proposed) {
    const reading = inWindowHour24(mention.hour12, mention.minute, mention.meridiem);
    if (!reading) continue;
    const start = zonedTimeToUtc(y, mo - 1, d, reading.hour24, reading.minute, tz);
    if (start <= at + 60 * 60 * 1000) continue;
    const startISO = new Date(start).toISOString();
    const match = (pool || []).find((s) => s && s.startISO === startISO);
    if (match) return match;
  }
  return null;
}

// Ashley's offer, composed from real slots (never invented): same day →
// "Would {day} at {t1}, {t2}, {t3}, or {t4} work for a quick chat?";
// mixed days → "I have {short labels} — which works for you?" (the month
// offer's shape). Default max is 4 times — Ashley's first-offer format.
// Dec 4, 2026 (Paul): the old cap of 3 hid the 4th fetched slot, so the
// seller never saw it. Dec 4, 2026 (Troy): a decline follow-up lifts the
// cap to 8 (the longer list across the day) via the `max` parameter —
// the caller tracks it as offerMax. The meridiem is stated once when
// all times share it, exactly like Ashley's own offers.
// Dec 9, 2026 (Troy, Michael Sosebee): seller-facing times are Ashley
// format — "Thursday at 1:00 PM Central", NEVER "Thursday, December 10
// at ...". Slot labels keep the date internally (disambiguation, titles);
// anything composed for the seller strips it here.
function ashleyLabel(label) {
  return String(label || '').replace(/, (?:January|February|March|April|May|June|July|August|September|October|November|December) \d{1,2}(?= at )/, '');
}

function formatOfferQuestion(slots, max = 4) {
  const shown = (slots || []).slice(0, max);
  if (!shown.length) return null;
  const parts = shown.map((s) => {
    const m = ashleyLabel(s.label).match(/^(.+?) at (.+)$/);
    return m ? { day: m[1], time: m[2] } : null;
  });
  if (parts.every(Boolean) && new Set(parts.map((p) => p.day)).size === 1) {
    const day = parts[0].day === 'Today' ? 'today' : parts[0].day;
    const suffixes = parts.map((p) => {
      const s = p.time.match(/( AM| PM)( Central)?$/);
      return s ? s[0] : '';
    });
    const sameSuffix = suffixes.every((s) => s === suffixes[0]);
    const times = parts.map((p) => (sameSuffix ? p.time.replace(/( AM| PM)( Central)?$/, '') : p.time));
    const listed = times.length > 1 ? `${times.slice(0, -1).join(', ')}, or ${times[times.length - 1]}` : times[0];
    return `Would ${day} at ${listed}${sameSuffix ? suffixes[0] : ''} work for a quick chat?`;
  }
  const labels = shown.map((s) => ashleyLabel(s.label));
  const listed = labels.length > 1 ? `${labels.slice(0, -1).join(', ')}, or ${labels[labels.length - 1]}` : labels[0];
  return `I have ${listed} — which works for you?`;
}

// Dec 12, 2026 — AIMAN ELKASSABANY: seller said "You can call" (no
// time named) and the bot confirmed 3:30 PM. Root cause: the model
// book action (and the prose claim-reality conversion) booked ANY
// free pool slot the model named — nothing checked the seller had
// actually picked that time. Permission to call is not a pick.
// sellerChoseSlot is the gate: true only when the seller's own
// words chose THIS slot —
//   * a clock time named in the triggering burst matching the slot
//     ("3:30", "eleven o'clock", whole-message "330"), or
//   * a position pick against the offered list ("the first one"), or
//   * a day answer to our which-day clarification (matchOfferedPick), or
//   * a clear yes to a SINGLE offered time ("yes / that works" when
//     exactly one time was offered — "you can call" is NOT a yes).
// Anything else ("you can call", "call me", "tomorrow afternoon",
// a bare "ok" after a multi-time offer) is not a pick: offer the
// times and ask, never confirm a time the seller did not choose.
function sellerChoseSlot(text, history, slot, now = new Date(), timeZone) {
  if (!slot || !slot.startISO) return false;
  const tz = timeZone || 'America/New_York';
  const msgs = Array.isArray(history) ? history : [];
  // Triggering burst: inbounds after the last outbound, plus text.
  const burst = [];
  for (let i = msgs.length - 1; i >= 0; i--) {
    const m = msgs[i];
    if (!m || !m.body) continue;
    if (m.direction === 'outbound') break;
    if (m.direction === 'inbound') burst.unshift(String(m.body));
  }
  const burstText = [...burst, String(text || '')].join(' ');
  const slotMinutes = minutesInZone(slot.startISO, tz);
  // 1) Named clock time matching this slot.
  const mentions = parseTimeMentions(burstText);
  const bare = String(text || '').trim().match(/^(\d{1,2})(\d{2})?$/);
  if (bare && !mentions.length) {
    const h = parseInt(bare[1], 10);
    const mm = bare[2] ? parseInt(bare[2], 10) : 0;
    if (h >= 1 && h <= 12 && mm < 60) mentions.push({ hour12: h, minute: mm, meridiem: null });
  }
  for (const mn of mentions) {
    const readings = mn.meridiem
      ? [(mn.meridiem === 'P' ? (mn.hour12 % 12) + 12 : mn.hour12 % 12) * 60 + mn.minute]
      : [(mn.hour12 % 12) * 60 + mn.minute, ((mn.hour12 % 12) + 12) * 60 + mn.minute];
    if (readings.includes(slotMinutes)) return true;
  }
  if (mentions.length) return false; // named a different time — never book another
  const offered = lastOfferedSlots(history, now, tz);
  // 2) Position pick against the offered list.
  const pos = burstText.toLowerCase().match(/\b(first|second|third|fourth|last) one\b/);
  if (pos && offered.length) {
    const idx = pos[1] === 'last' ? offered.length - 1
      : ['first', 'second', 'third', 'fourth'].indexOf(pos[1]);
    const pair = offered[idx];
    if (pair) {
      const s2 = poolSlotForPair(pair, [slot], tz);
      if (s2) return true;
    }
    return false;
  }
  // 3) Day answer to our which-day clarification.
  const clar = matchOfferedPick(text, history, [slot], now, tz);
  if (clar && clar.status === 'matched' && clar.slot
    && clar.slot.startISO === slot.startISO) return true;
  // 4) Clear yes to exactly one offered time. Permission phrases
  // ("you can call", "call me", "feel free") are never a yes.
  if (offered.length === 1
    && !/\b(you can call|call me|feel free|go ahead and call)\b/i.test(burstText)
    && /^\s*(yes|yeah|yep|yup|ok|okay|sure|sounds good|that works|works for me|perfect|great|deal|confirmed?)\b/i.test(String(text || ''))) {
    return !!poolSlotForPair(offered[0], [slot], tz);
  }
  return false;
}

module.exports = { getOfferSlots, getBookableSlots, getDaySlots, getMonthSlots, getSyntheticDaySlots, getSyntheticMonthSlots, verifySyntheticDatePick, zonedTimeToUtc, resolveNamedDay, resolveNamedMonth, resolveSchedulingMonth, isMoveMonthMention, hasSchedulingMonthIntent, findDatePick, findInboundPickSlot, findBareTimePickSlot, buildInSchedulePickSlot, resolveDayFromHistory, formatSlot, inBookingWindow, displayTimeZoneFor, tzShortName, relabelSlots, resolveAvailabilityWindow, resolveWindowFromHistory, getWindowSlots, formatOfferQuestion, ashleyLabel, spreadAcrossDay, SPREAD_ANCHORS, MORE_SPREAD_ANCHORS, parseTimeMentions, parseCounterTimes, findCounterTimeSlot, inWindowHour24, etDateParts, parseOfferedSlots, lastOfferedSlots, matchOfferedPick, resolveDaypartWindow, spreadWindowSlots, sellerChoseSlot };
