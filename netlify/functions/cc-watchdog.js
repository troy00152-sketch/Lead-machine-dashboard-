// netlify/functions/cc-watchdog.js
// Standalone Command Center watchdog: flags seller conversations whose
// latest inbound text has gone unanswered for too long, so a human never
// lets a hot reply sit silent.
//
//   scan()       — one pass over the 'cc-conversations' store:
//                    * FLAG: a thread whose LAST TEXT message is
//                      inbound, older than the threshold (default
//                      30 min), not suppressed (thread.dnd === true,
//                      or the matching 'cc-enrollments' record has
//                      dnd === true), with no existing flag for that
//                      inbound and no outbound after it -> a new
//                      'open' flag in 'cc-notifications' (key 'flags'
//                      -> {flags: []}). Call-history entries
//                      (kind 'call': the 'Missed call' / 'Call
//                      completed' bubbles logCallToThread appends)
//                      are NOT texts and are never the flagged
//                      inbound — a call is not an unreplied text.
//                    * AUTO-RESOLVE: an 'open' flag whose thread now has
//                      an outbound message after the flagged inbound ->
//                      'resolved' (resolvedAt stamped).
//                    * CAP: the flags array is held at 200 entries —
//                      oldest 'resolved'/'dismissed' drop first, then
//                      oldest 'open'.
//                    * STUCK CALL (Nov 25, 2026): a pairing in the
//                      'cc-dialer' store (key 'thread-calls') stuck
//                      unbridged (status 'dialing', 'ringing' or
//                      'answered') past stuckCallSeconds (default
//                      60) — seller leg live, bridge never formed —
//                      raises an 'open' flag of type 'stuck-call'
//                      carrying lastEvent/lastError/agentAnswered/
//                      sellerHuman, so the next debug round starts from
//                      the pairing's own diagnostics. Auto-resolves
//                      when the pairing later shows 'bridged'/'ended' —
//                      and (Nov 27, 2026 close-out) when the call is
//                      provably over without the pairing flipping:
//                      pairing record gone, lastEvent 'call.hangup'
//                      + 5 quiet minutes, or 2 hours with no update.
//                      A resolved callId never re-flags while its
//                      pairing stays quiet. Read-only alerting: this
//                      pass never touches a call. A dead/missing
//                      dialer store skips this pass (best-effort) and
//                      never breaks the unanswered-inbound scan.
//                    * ENGINE STALL (Nov 27, 2026): the send engine
//                      can idle with a non-empty queue and nothing
//                      notices — Nov 27 the Carolina 50-lead run sat
//                      with 4 stale 'queued' index entries (records
//                      already finished) and the tick idled, because
//                      the index-scan repair only runs when the index
//                      shows ZERO queued. Once per scan, per market:
//                      queue non-empty + no send in ENGINE_STALL
//                      minutes (default 15) inside the live send
//                      window -> a new 'open' flag of type
//                      'engine-stall' (market, queued count,
//                      lastSendAt, and the stale index-vs-records
//                      detail when a sample of the queued records
//                      proves the index stale). No flag outside the
//                      window, on an empty queue, at the daily cap,
//                      or for a 'draft' workflow (draft never sends).
//                      AUTO-RESOLVE: a send landing after the flag,
//                      the queue draining, or (Nov 28, 2026) the
//                      market's send window CLOSING at scan time —
//                      after the window closes no send can land and
//                      the stale enrollment index never drains, so
//                      neither of the first two conditions can ever
//                      fire and the flag would sit stale overnight.
//                      A dismissed flag is not re-raised for the same
//                      stall episode (episode = since the last send).
//                      REFRESH (Nov 28, 2026): an open flag's preview
//                      is rebuilt every scan from current data —
//                      `queued` is the MESSAGE-STATUS census (today's
//                      outbound messages still 'queued', the number
//                      the stats endpoint reports as Awaiting Delivery
//                      Confirmation), `waiting` is the enrollment
//                      pending count (the stale-prone index number),
//                      so the bell never shows a stale age/count.
//                      BEST-EFFORT: the whole pass is wrapped so a
//                      dead workflows store or enroll store can never
//                      break the unanswered-inbound / stuck-call
//                      passes.
//                    * BOT NOT CONFIGURED (Nov 27, 2026, §2): a
//                      'bot-skipped: no transport configured' decision
//                      in thread.botLog — which nobody watches —
//                      becomes a 'bot-not-configured' flag, one per
//                      thread, keyed on the thread so the bell row
//                      opens the conversation. 'bot-skipped: contact
//                      sealed' is routine and is never flagged.
//                      AUTO-RESOLVE: the bot later runs on the thread
//                      (bot-local / bot-actions / bot-error). A
//                      dismissed flag is not re-raised for the same
//                      skip entry.
//   listFlags()  — all flags, open first then newest flaggedAt first.
//   dismissFlag()— mark one flag 'dismissed'.
//
// HTTP handler: POST only, protected by the SAME shared-secret scheme
// as cc-workflow-tick.js (header `x-cc-tick-secret` vs CC_TICK_SECRET,
// FAIL CLOSED — 503 when the env var is unset, 401 on mismatch). On
// success it runs one scan and returns {ok: true, ...summary}.
// cc-workflow-tick.js also calls scan() directly (fail-soft) after each
// engine tick. This module writes flags — and, since Dec 1, 2026, it
// also PUSHES on a new engine-stall flag (cc-push.notifyEngineStall,
// fail-soft, once per stall episode). Everything else is bell-only.
'use strict';

const crypto = require('crypto');

let blobs = null;
try {
  blobs = require('@netlify/blobs');
} catch (e) {
  blobs = null;
}

// Effective workflow defs (market list, status, window, daily cap)
// come from cc-workflows-store — the same resolution the engine
// runs, so a builder draft/publish flip is honored here with no
// second source of truth. Guarded: a missing module must never
// break the watchdog in an environment without it.
let wfStore = null;
try {
  wfStore = require('./cc-workflows-store');
} catch (e) {
  wfStore = null;
}

// Stall push (Dec 1, 2026 — Carolina stall): a bell flag alone is
// not enough — the watchdog also pushes LOUD on a new engine-stall
// flag via cc-push.notifyEngineStall (see scan()). Guarded like
// wfStore: a missing module must never break the watchdog.
let pushModule = null;
try {
  pushModule = require('./cc-push');
} catch (e) {
  pushModule = null;
}

const CONV_STORE = 'cc-conversations';
const ENROLL_STORE = 'cc-enrollments';
const ENROLL_INDEX_KEY = 'index';
const NOTIF_STORE = 'cc-notifications';
const FLAGS_KEY = 'flags';
const MAX_FLAGS = 200;
const DEFAULT_THRESHOLD_MINUTES = 30;
const DIALER_STORE = 'cc-dialer';
const PAIRINGS_KEY = 'thread-calls';
const SYNC_QUEUE_STORE = 'cc-hl-sync-queue';
const HL_SYNC_MAX_ATTEMPTS = 5; // must match cc-hl-sync-queue.js
const DEFAULT_STUCK_CALL_SECONDS = 60;
// Engine-stall watch (Nov 27, 2026): the tick sends at most ONE
// enrollment per market per minute while a queue exists, so N
// minutes with a non-empty queue and no send is N consecutive
// missed ticks — far beyond Blobs read lag or one send-error retry,
// and short enough to catch a stall inside the 11:00–17:00 window
// the same day it happens. Threshold was 15 min; Dec 1, 2026
// (Carolina stall) tightened it to 5 — the 15-min flag would not
// have fired until ~11:15, eight minutes after Troy was already
// watching a dead queue on a live call. A healthy market sends
// within 1–2 min of window open, so 5 silent minutes with a
// non-empty queue is a stall. The window/cap defaults below mirror
// cc-workflows-config.js (WAIT_WINDOW / dripPerDay 300); the live
// per-market values always come from the effective workflow defs.
const DEFAULT_ENGINE_STALL_MINUTES = 5;
const DEFAULT_WINDOW = {
  days: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
  start: '11:00',
  end: '17:00',
};
const DEFAULT_DRIP_PER_DAY = 300;
const STALL_DETAIL_SAMPLE = 25; // queued records probed per flag
// Close-out bounds (Nov 27, 2026): a hangup ends the call even when
// the pairing never flips to 'ended' — see scan().
const STUCK_FLAG_HANGUP_QUIET_MS = 5 * 60 * 1000; // hangup + 5 quiet min
const STUCK_FLAG_STALE_MS = 2 * 60 * 60 * 1000; // no update for 2h = dead

// ---- injectable stores (tests) ----
const deps = {
  convStoreFactory: null,
  enrollStoreFactory: null,
  notifStoreFactory: null,
  dialerStoreFactory: null,
  syncQueueStoreFactory: null,
  // Tests only: () => ({ list: [workflow defs] }). Production uses
  // cc-workflows-store.loadEffective(event) instead.
  workflowsProvider: null,
  // Tests only: (payload, event) => Promise<result>. Production uses
  // pushModule.notifyEngineStall. Null means "bell only".
  pushNotify: null,
};

function makeStore(name, factory, event) {
  if (factory) return factory();
  if (!blobs) throw new Error('The @netlify/blobs module is not installed.');
  try {
    if (typeof blobs.connectLambda === 'function' && event) blobs.connectLambda(event);
  } catch (e) { /* best-effort */ }
  return blobs.getStore(name);
}
function convStore(event) {
  return makeStore(CONV_STORE, deps.convStoreFactory, event);
}
function enrollStore(event) {
  return makeStore(ENROLL_STORE, deps.enrollStoreFactory, event);
}
function notifStore(event) {
  return makeStore(NOTIF_STORE, deps.notifStoreFactory, event);
}
function dialerStore(event) {
  return makeStore(DIALER_STORE, deps.dialerStoreFactory, event);
}
function syncQueueStore(event) {
  return makeStore(SYNC_QUEUE_STORE, deps.syncQueueStoreFactory, event);
}

// Strict read: store errors PROPAGATE (a dead conversations store must
// surface as a scan error so the tick can record watchdogError instead
// of silently reporting zero flags). Missing keys read as null.
async function readJson(s, key) {
  const v = await s.get(key, { type: 'json' });
  return v && typeof v === 'object' ? v : null;
}
// Lenient read for optional per-record lookups (thread bodies, the
// enrollment suppression check): a failure just means "not available".
async function readJsonSafe(s, key) {
  try {
    return await readJson(s, key);
  } catch (e) {
    return null;
  }
}
async function writeJson(s, key, obj) {
  await s.set(key, JSON.stringify(obj), { contentType: 'application/json' });
}

// ---- notifications store ----
async function loadFlags(ns) {
  const rec = await readJson(ns, FLAGS_KEY);
  return rec && Array.isArray(rec.flags) ? rec.flags : [];
}
async function saveFlags(ns, flags) {
  await writeJson(ns, FLAGS_KEY, { flags });
}

// ---- conversations ----
// The index (key 'index') is {threads: {<key>: summary}} in production
// (an array shape is also tolerated). Summaries carry no messages, so
// the full thread record is loaded per key; an index entry that itself
// carries a messages array is used as-is when no record loads.
async function loadThreads(cs) {
  const idx = await readJson(cs, 'index');
  const entries = [];
  if (idx && idx.threads) {
    if (Array.isArray(idx.threads)) {
      for (const t of idx.threads) {
        if (t && typeof t === 'object') entries.push({ key: t.key || null, summary: t });
      }
    } else if (typeof idx.threads === 'object') {
      for (const [k, t] of Object.entries(idx.threads)) {
        entries.push({ key: k, summary: t && typeof t === 'object' ? t : {} });
      }
    }
  }
  const threads = [];
  for (const e of entries) {
    let thread = e.key ? await readJsonSafe(cs, e.key) : null;
    if (thread && Array.isArray(thread.messages)) {
      if (!thread.key) thread.key = e.key;
      threads.push(thread);
    } else if (e.summary && Array.isArray(e.summary.messages)) {
      const t = e.summary;
      if (!t.key) t.key = e.key;
      threads.push(t);
    } else if (thread) {
      thread.messages = [];
      if (!thread.key) thread.key = e.key;
      threads.push(thread);
    }
    // else: summary-only entry with no loadable record — nothing to scan.
  }
  return threads;
}

// Suppressed = thread.dnd === true, or the matching enrollment record
// (same key) has dnd === true. (A thread whose last message is outbound
// never flags anyway — that is the flag condition, checked in scan().)
async function isSuppressed(es, thread) {
  if (thread.dnd === true) return true;
  if (es && thread.key) {
    const rec = await readJsonSafe(es, thread.key);
    if (rec && rec.dnd === true) return true;
  }
  return false;
}

// ---- engine-stall helpers (Nov 27, 2026) ----
// ET clock + send-window check, mirroring cc-workflow-engine.js
// (etDateString / etParts / windowOpen) — duplicated, not imported,
// so the watchdog never pulls in the engine's Telnyx/send deps.
// The engine is the source of truth; if its window rules change,
// change these to match.
function etDateString(ts) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/New_York',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(ts));
}
function etParts(ts) {
  const parts = {};
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  for (const p of fmt.formatToParts(new Date(ts))) parts[p.type] = p.value;
  return {
    weekday: parts.weekday, // Mon, Tue, ...
    hour: parseInt(parts.hour, 10) % 24,
    minute: parseInt(parts.minute, 10),
  };
}
function windowOpen(window, ts) {
  const w = window && typeof window === 'object' ? window : DEFAULT_WINDOW;
  const days = Array.isArray(w.days) && w.days.length ? w.days : DEFAULT_WINDOW.days;
  const p = etParts(ts);
  if (!days.includes(p.weekday)) return false;
  const [sh, sm] = String(w.start || DEFAULT_WINDOW.start).split(':').map(Number);
  const [eh, em] = String(w.end || DEFAULT_WINDOW.end).split(':').map(Number);
  const mins = p.hour * 60 + p.minute;
  return mins >= sh * 60 + (sm || 0) && mins < eh * 60 + (em || 0);
}
// Minutes the window has been open at `ts` (window is open —
// windowOpen() was checked first — so this is >= 0).
function windowOpenMinutes(window, ts) {
  const w = window && typeof window === 'object' ? window : DEFAULT_WINDOW;
  const [sh, sm] = String(w.start || DEFAULT_WINDOW.start).split(':').map(Number);
  const p = etParts(ts);
  return p.hour * 60 + p.minute - (sh * 60 + (sm || 0));
}
function marketLabel(w) {
  const name = String((w && w.name) || (w && w.id) || 'market');
  return name.replace(/ sms$/i, '').trim() || 'market';
}
// Word-safe preview (Dec 1, 2026 — Conversations parity): previews
// are user-facing text, so a hard slice(0, N) that cuts a word in
// half ("Anal") is a visible defect. Truncate at the last word
// boundary inside the limit and mark the cut with an ellipsis; a
// text that fits is returned whole (whitespace collapsed). The same
// rule lives in cc-conversations-api.js (list previews) and
// cc-push.js (phone banners) — duplicated, not imported, like the
// ET helpers above.
function previewText(text, max) {
  const s = String(text == null ? '' : text).trim().replace(/\s+/g, ' ');
  if (!s || s.length <= max) return s;
  const cut = s.slice(0, max);
  const lastSpace = cut.lastIndexOf(' ');
  // Only honor a boundary in the back half: a cut at the very start
  // would gut the preview, so a boundary-less head keeps the hard
  // cut (one unbreakable token has no word boundary to honor).
  const head = lastSpace > max / 2 ? cut.slice(0, lastSpace) : cut;
  return head + '…';
}
// Stale-index probe (Nov 27 root cause): read a sample of the
// market's index-queued records and count how many are already in a
// terminal stage in their record — the index says 'queued' while the
// record says 'sent' / 'ended-*'. Capped: a 2,500-deep queue must
// not cost 2,500 reads on one flag. Also captures the most recent
// send error on a queued record, the other common stall cause.
async function stallDetail(es, enrollments, market) {
  const keys = Object.keys(enrollments || {})
    .filter((k) => {
      const e = enrollments[k];
      return e && e.market === market && e.stage === 'queued';
    })
    .slice(0, STALL_DETAIL_SAMPLE);
  let finished = 0;
  let lastError = '';
  for (const k of keys) {
    const r = await readJsonSafe(es, k);
    if (!r) continue;
    if (r.stage && r.stage !== 'queued') finished += 1;
    if (!lastError && r.lastError) lastError = String(r.lastError).slice(0, 120);
  }
  return { checked: keys.length, finished, lastError };
}

// Hold the array at MAX_FLAGS: oldest 'resolved'/'dismissed' first
// (by flaggedAt), then oldest 'open'.
function capFlags(flags) {
  if (flags.length <= MAX_FLAGS) return flags;
  const arr = flags.slice();
  const oldestIndex = (pred) => {
    let victim = -1;
    let victimAt = Infinity;
    for (let i = 0; i < arr.length; i++) {
      if (!pred(arr[i])) continue;
      const at = typeof arr[i].flaggedAt === 'number' ? arr[i].flaggedAt : 0;
      if (at < victimAt) {
        victimAt = at;
        victim = i;
      }
    }
    return victim;
  };
  while (arr.length > MAX_FLAGS) {
    let victim = oldestIndex((f) => f.status === 'resolved' || f.status === 'dismissed');
    if (victim === -1) victim = oldestIndex(() => true);
    arr.splice(victim, 1);
  }
  return arr;
}

// ---- core scan ----
async function scan(opts, event) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const now = typeof o.now === 'number' ? o.now : Date.now();
  const thresholdMinutes =
    typeof o.thresholdMinutes === 'number' ? o.thresholdMinutes : DEFAULT_THRESHOLD_MINUTES;
  const thresholdMs = thresholdMinutes * 60000;

  const cs = convStore(event);
  const ns = notifStore(event);
  let es = null;
  try {
    es = enrollStore(event);
  } catch (e) {
    es = null; // enrollment suppression is best-effort ("when available")
  }
  const stuckCallSeconds =
    typeof o.stuckCallSeconds === 'number' ? o.stuckCallSeconds : DEFAULT_STUCK_CALL_SECONDS;
  let ds = null;
  try {
    ds = dialerStore(event);
  } catch (e) {
    ds = null; // stuck-call pass is best-effort; a dead dialer store
    // must never break the unanswered-inbound scan.
  }

  const threads = await loadThreads(cs);
  const byKey = new Map();
  for (const t of threads) {
    if (t && t.key) byKey.set(t.key, t);
  }
  // Phone-keyed lookup alongside byKey: stuck-call pairing records
  // key by callControlId, NOT by thread key, so a flag (or a pairing)
  // that only carries a callControlId + a phone must still resolve to
  // its thread by phone. Digits of the thread phone (falling back to
  // the thread key, which in production IS the phone digits).
  const digitsOf = (v) => String(v || '').replace(/\D/g, '');
  const byPhone = new Map();
  for (const t of threads) {
    if (!t) continue;
    const d = digitsOf(t.phone) || digitsOf(t.key);
    if (d && !byPhone.has(d)) byPhone.set(d, t);
  }
  // Resolve a flag to its thread: exact key first, then phone — so
  // legacy flags stamped with a callControlId key still find their
  // thread (and still auto-resolve) by the phone they carry.
  const threadForFlag = (f) =>
    (f && f.key && byKey.get(f.key)) ||
    (f && f.phone && byPhone.get(digitsOf(f.phone))) ||
    null;
  const threadForPhone = (phone) => (phone && byPhone.get(digitsOf(phone))) || null;

  let flags = await loadFlags(ns);

  // Auto-resolve: an outbound message after the flagged inbound means a
  // human (or the bot) already answered.
  let resolved = 0;
  for (const f of flags) {
    if (f.status !== 'open') continue;
    const t = threadForFlag(f);
    if (!t || !Array.isArray(t.messages)) continue;
    const answered = t.messages.some(
      (m) => m && m.dir === 'out' && typeof m.at === 'number' && m.at > f.inboundAt
    );
    if (answered) {
      f.status = 'resolved';
      f.resolvedAt = now;
      resolved += 1;
    }
    // Call-history entries are not texts (Nov 27, 2026): an open
    // unreplied flag whose flagged inbound IS a call entry was
    // created by the same bug the flag pass below now skips — the
    // old pass flagged ANY last-dir-'in' message, and logCallToThread
    // writes inbound calls with dir 'in'. Resolve it so the false
    // flag clears from Troy's list instead of sitting open until a
    // human dismisses it. Stuck-call flags (f.type) are excluded —
    // their close-out lives in the stuck-call pass below. Call
    // entries carry no id, so these flags have no inboundId; match
    // on inboundAt, which the flag copies verbatim from the entry.
    // Same for a Sam note / draft suggestion (kind 'note' /
    // 'suggestion'): the pre-fix Sam notes carried dir 'in', so the
    // old pass could flag one as an unreplied inbound — a note is
    // not a seller text either.
    if (f.status === 'open' && !f.type) {
      const flaggedNonText = t.messages.some(
        (m) =>
          m &&
          (m.kind === 'call' || m.kind === 'note' || m.kind === 'suggestion') &&
          m.at === f.inboundAt
      );
      if (flaggedNonText) {
        f.status = 'resolved';
        f.resolvedAt = now;
        f.resolvedReason = 'not-a-text';
        resolved += 1;
        continue;
      }
    }
  }

  // Flag newly-stale unanswered inbounds.
  let flagged = 0;
  for (const t of threads) {
    const msgs = Array.isArray(t.messages) ? t.messages : [];
    if (!msgs.length) continue;
    // Call-history entries are not texts (Nov 27, 2026): a
    // 'Missed call' / 'Call completed' / 'Voicemail' bubble
    // (kind 'call', written by logCallToThread with dir 'in' for
    // inbound calls) is not a seller text waiting on a reply, so
    // it must never be the flagged inbound. Same for kind 'note'
    // (a Sam post-call note) and kind 'suggestion' (a draft bot
    // suggestion): neither is a seller text, and a trailing note
    // must not become the flagged inbound — nor reset the clock on
    // the real inbound underneath it. Scan back to the latest TEXT
    // message instead; a thread whose messages are all call entries
    // / notes has no unreplied text. (The old code took
    // msgs[msgs.length - 1] outright, so every missed/completed
    // call older than the threshold raised an unreplied-text flag
    // with preview 'Missed call' / 'Call completed' — Troy's
    // Nov 27 Conversations rows.)
    let last = null;
    for (let i = msgs.length - 1; i >= 0; i--) {
      const m = msgs[i];
      if (m && m.kind !== 'call' && m.kind !== 'note' && m.kind !== 'suggestion') {
        last = m;
        break;
      }
    }
    if (!last || last.dir !== 'in') continue;
    if (typeof last.at !== 'number') continue;
    if (!(now - last.at > thresholdMs)) continue;
    if (await isSuppressed(es, t)) continue;
    if (flags.some((f) => f.key === t.key && f.inboundId === last.id)) continue;
    // No outbound after that inbound (the last-message check above makes
    // this belt-and-braces for unsorted histories).
    if (msgs.some((m) => m && m.dir === 'out' && typeof m.at === 'number' && m.at > last.at)) {
      continue;
    }
    flags.push({
      id: crypto.randomUUID(),
      key: t.key,
      phone: t.phone || '',
      name: t.name || '',
      market: t.market || '',
      inboundId: last.id,
      preview: previewText(last.body, 120),
      dir: 'in',
      inboundAt: last.at,
      flaggedAt: now,
      status: 'open',
    });
    flagged += 1;
  }

  // ---- bot not configured (Nov 27, 2026, §2) ----
  // A 'bot-skipped: no transport configured' decision lives only in
  // thread.botLog, which nobody watches — a market can sit with the
  // bot silently off and nothing flags it. Surface it as a flag of
  // type 'bot-not-configured', keyed on the thread so the bell row
  // groups with (and opens) that conversation. 'bot-skipped: contact
  // sealed' is routine and is NOT flagged. Auto-resolve when the bot
  // later runs on the thread (a bot-local / bot-actions / bot-error
  // entry proves a transport exists and was attempted). Same-episode
  // dedupe: an open or dismissed flag for the same skip entry (same
  // botLog `at`) is not re-raised. Counts fold into the same
  // flagged/resolved/open summary as the other passes.
  for (const t of threads) {
    const log = Array.isArray(t.botLog) ? t.botLog : [];
    if (!log.length) continue;
    let latestSkip = null;
    for (const e of log) {
      if (
        e &&
        e.type === 'bot-skipped' &&
        /no transport configured|not-configured/i.test(String(e.decision || ''))
      ) {
        if (!latestSkip || (e.at || 0) >= (latestSkip.at || 0)) latestSkip = e;
      }
    }
    if (!latestSkip) continue;
    const skipAt = latestSkip.at || 0;
    const botRanAfter = log.some(
      (e) =>
        e &&
        (e.type === 'bot-local' || e.type === 'bot-actions' || e.type === 'bot-error') &&
        (e.at || 0) > skipAt
    );
    // Auto-resolve: the transport exists now — the bot ran after the skip.
    for (const f of flags) {
      if (f.type !== 'bot-not-configured' || f.status !== 'open' || f.key !== t.key) continue;
      if (botRanAfter) {
        f.status = 'resolved';
        f.resolvedAt = now;
        f.resolvedReason = 'bot-configured';
        resolved += 1;
      }
    }
    if (botRanAfter) continue;
    if (
      flags.some(
        (f) =>
          f.type === 'bot-not-configured' &&
          f.key === t.key &&
          (f.status === 'open' || f.status === 'dismissed') &&
          f.inboundAt === skipAt
      )
    ) {
      continue;
    }
    flags.push({
      id: crypto.randomUUID(),
      type: 'bot-not-configured',
      key: t.key,
      phone: t.phone || '',
      name: t.name || '',
      market: t.market || '',
      inboundId: null,
      inboundAt: skipAt,
      preview: previewText(
        'Bot not configured — seller text got no bot reply (' +
        String(latestSkip.decision || 'bot-skipped: no transport configured') +
        ')',
        200
      ),
      dir: 'in',
      flaggedAt: now,
      status: 'open',
    });
    flagged += 1;
  }

  // ---- HL sync queue failures (Nov 27, 2026) ----
  // An auto opt-out seal that never lands in HighLevel leaves the
  // contact textable from HL — the Jason Hogan case. The seal is
  // queued out-of-band (cc-hl-sync-queue) and drained by the sweep;
  // an entry that fails HL_SYNC_MAX_ATTEMPTS times is a real
  // compliance gap, not a transient, so it raises one flag per
  // enrollment key. Auto-resolve when the drainer later records the
  // key as synced / superseded / unresolved (the queue no longer
  // needs the sync). Same-episode dedupe: an open or dismissed flag
  // for the same key is not re-raised. Best-effort: a dead queue
  // store skips the pass and never breaks the other passes.
  let hlSyncFailed = 0;
  try {
    let qs = null;
    try {
      qs = syncQueueStore(event);
    } catch (e) {
      qs = null;
    }
    if (qs) {
      const qdoc = await readJsonSafe(qs, 'queue');
      const entries = qdoc && Array.isArray(qdoc.entries) ? qdoc.entries : [];
      const outcomes =
        qdoc && qdoc.outcomes && typeof qdoc.outcomes === 'object' ? qdoc.outcomes : {};
      // Auto-resolve: the queue no longer needs this key synced.
      for (const f of flags) {
        if (f.type !== 'hl-sync-failed' || f.status !== 'open') continue;
        const oc = outcomes[f.key];
        if (
          oc &&
          (oc.status === 'synced' || oc.status === 'superseded' || oc.status === 'unresolved')
        ) {
          f.status = 'resolved';
          f.resolvedAt = now;
          f.resolvedReason = 'hl-' + oc.status;
          resolved += 1;
        }
      }
      for (const e of entries) {
        if (!e || !e.key) continue;
        if ((e.attempts || 0) < HL_SYNC_MAX_ATTEMPTS) continue;
        if (
          flags.some(
            (f) =>
              f.type === 'hl-sync-failed' &&
              f.key === e.key &&
              (f.status === 'open' || f.status === 'dismissed')
          )
        ) {
          continue;
        }
        const t = threadForPhone(e.phone);
        flags.push({
          id: crypto.randomUUID(),
          type: 'hl-sync-failed',
          key: e.key,
          phone: e.phone || '',
          name: (t && t.name) || (e.phone || e.key),
          market: (t && t.market) || '',
          inboundId: null,
          inboundAt: e.enqueuedAt || null,
          preview: previewText(
            'HighLevel seal failed — seller opted out but HL never got the DND (' +
            (e.attempts || 0) +
            ' attempts; last error: ' +
            String(e.lastError || 'unknown') +
            ')',
            200
          ),
          flaggedAt: now,
          status: 'open',
        });
        flagged += 1;
        hlSyncFailed += 1;
      }
    }
  } catch (e) {
    // Best-effort: a dead queue store skips the pass.
  }

  // ---- stuck calls (Nov 25, 2026 call-audio deadlock guard) ----
  // A pairing stuck in 'dialing' past the threshold means the seller
  // leg is live but the bridge never formed — the exact failure Troy
  // hit: ringback played forever and the seller was unheard, and
  // nothing surfaced it. Flag it with the pairing's own diagnostics
  // so the next debug round starts from lastEvent/lastError instead
  // of a blank "it doesn't work". Read-only alerting: this pass never
  // touches a call, it only writes flags. Counts fold into the same
  // flagged/resolved/open summary as the inbound pass, so the scan
  // return shape is unchanged.
  if (ds) {
    const pairingsRec = await readJsonSafe(ds, PAIRINGS_KEY);
    const calls =
      pairingsRec && typeof pairingsRec.calls === 'object' ? pairingsRec.calls : {};
    // Auto-resolve: a stuck-call flag whose pairing has since bridged
    // or ended is done — the call got through (or was hung up).
    // Close-out (Nov 27, 2026): a hangup must ALSO close the flag.
    // The event path can strand a pairing in 'dialing'/'ringing'/
    // 'answered' after the call is over — the last agent leg died
    // with no hangup webhook, or the hangup landed on a leg the
    // handler did not treat as call-ending — so the flag sat open
    // for hours on calls Troy had already watched end (Nov 26: four
    // stale 'Call stuck unbridged' flags, all with last event
    // call.hangup). A flag resolves when the call is provably over:
    //   * pairing 'bridged'/'ended' (existing), or
    //   * pairing record gone — no live call exists without a record, or
    //   * lastEvent 'call.hangup' + 5 quiet minutes — the hangup was
    //     processed and nothing further will arrive (the quiet
    //     window keeps a just-processed hangup from racing the
    //     webhook's own save), or
    //   * pairing quiet 2 hours — no unbridged call is live that
    //     long (Telnyx legs time out in 20–30s; the sweep ends
    //     ringing at 2 min), so a 2-hour-quiet pairing is dead
    //     whatever its state.
    // resolvedReason is stamped so the next debug round can tell
    // which close-out path fired.
    for (const f of flags) {
      if (f.status !== 'open' || f.type !== 'stuck-call') continue;
      const rec = calls[f.callId];
      const resolve = (reason) => {
        f.status = 'resolved';
        f.resolvedAt = now;
        f.resolvedReason = reason;
        resolved += 1;
      };
      if (!rec) {
        resolve('pairing-gone');
        continue;
      }
      if (rec.status === 'bridged' || rec.status === 'ended') {
        resolve('call-ended');
        continue;
      }
      const quietMs =
        now - (typeof rec.updatedAt === 'number' ? rec.updatedAt : rec.startedAt || 0);
      if (rec.lastEvent === 'call.hangup' && quietMs > STUCK_FLAG_HANGUP_QUIET_MS) {
        resolve('hangup');
        continue;
      }
      if (quietMs > STUCK_FLAG_STALE_MS) {
        resolve('stale');
        continue;
      }
    }
    for (const [callId, rec] of Object.entries(calls)) {
      // Stuck = unbridged past the threshold. 'dialing' (never rang),
      // 'ringing' (rang, never answered) and 'answered' (seller picked
      // up, AMD pending or machine-verdict-but-unbridged — Nov 26,
      // 2026: the 'answered' state is new, and a bridge that never
      // forms there is the same deadlock with a different label).
      if (!rec || !['dialing', 'ringing', 'answered'].includes(rec.status)) continue;
      if (typeof rec.startedAt !== 'number') continue; // cannot age it — no guess
      const ageSeconds = Math.floor((now - rec.startedAt) / 1000);
      if (ageSeconds <= stuckCallSeconds) continue;
      if (flags.some((f) => f.type === 'stuck-call' && f.callId === callId && f.status === 'open')) {
        continue;
      }
      // Close-out (Nov 27, 2026): a call whose stuck-call flag
      // already resolved stays resolved while its pairing is dead —
      // the pairing record can linger unbridged for hours (hangup
      // processed, status never flipped to 'ended'), and without
      // this the next scan would re-flag the same dead call one
      // minute after resolving it. New activity on the pairing
      // (updatedAt past the resolution) means the call is live
      // again and may flag afresh.
      const recUpdatedAt =
        typeof rec.updatedAt === 'number' ? rec.updatedAt : rec.startedAt || 0;
      if (
        flags.some(
          (f) =>
            f.type === 'stuck-call' &&
            f.callId === callId &&
            f.status === 'resolved' &&
            typeof f.resolvedAt === 'number' &&
            recUpdatedAt < f.resolvedAt
        )
      ) {
        continue;
      }
      // Thread lookup by PHONE first: rec.key is the pairing's
      // callControlId, not a thread key — byKey.get(rec.key) never
      // matches, so name/market were always blank on stuck-call
      // flags. Fall back to the key for legacy pairings whose key
      // already is the phone digits.
      const thread =
        threadForPhone(rec.phone) ||
        (rec.key ? byKey.get(rec.key) : null) ||
        null;
      const detail = [
        rec.lastEvent ? 'last event: ' + rec.lastEvent : 'no webhook event recorded',
        rec.lastError ? 'error: ' + rec.lastError : null,
        // Dec 4, 2026 — bridge fix: the exact Telnyx error (status +
        // body) rides the flag so the next bridge failure is
        // diagnosable from the Command Center — Netlify logs are
        // unreachable, and a bare 'bridge-failed' says nothing.
        rec.lastErrorDetail ? 'detail: ' + String(rec.lastErrorDetail).slice(0, 120) : null,
        'agent answered: ' + (rec.agentAnswered ? 'yes' : 'no'),
        'seller human: ' + (rec.sellerHuman ? 'yes' : 'no'),
        rec.amdResult ? 'AMD: ' + rec.amdResult : null,
      ]
        .filter(Boolean)
        .join('; ');
      // The flag's `key` is the PHONE key (digits) — that is what the
      // Conversations tap path opens on (groupNotifFlags groups by
      // phone, openNotifThread prefers the phone). The callControlId
      // stays in `callId` only, so the stuck-call auto-resolve /
      // dedupe above still match the pairing. A callControlId's
      // digits are junk as a key, so it is never used as one.
      const phoneKey =
        digitsOf(rec.phone) ||
        digitsOf(thread && thread.phone) ||
        digitsOf(thread && thread.key) ||
        (/^\d{10,11}$/.test(String(rec.key || '')) ? String(rec.key) : '');
      flags.push({
        id: crypto.randomUUID(),
        type: 'stuck-call',
        key: phoneKey,
        phone: rec.phone || (thread && thread.phone) || '',
        name: (thread && thread.name) || '',
        market: (thread && thread.market) || '',
        callId,
        startedAt: rec.startedAt,
        ageSeconds,
        lastEvent: rec.lastEvent || '',
        lastError: rec.lastError || '',
        lastErrorDetail: rec.lastErrorDetail || '',
        agentAnswered: rec.agentAnswered === true,
        sellerHuman: rec.sellerHuman === true,
        preview: previewText('Call stuck unbridged ' + ageSeconds + 's — ' + detail, 200),
        dir: 'call',
        flaggedAt: now,
        status: 'open',
      });
      flagged += 1;
    }
  }

  // ---- engine stall (Nov 27, 2026) ----
  // The tick sends at most one enrollment per market per minute
  // while a queue exists, so a non-empty queue with no send for
  // ENGINE_STALL minutes inside the window means the engine is
  // stuck — the Nov 27 Carolina case (stale 'queued' index entries,
  // tick idling, nothing flagged it). Per market:
  //   published + window open + queue non-empty + under the daily
  //   cap + no send in the threshold -> one 'engine-stall' flag.
  // Last-send comes from the threads already loaded above: every
  // engine send appends an outbound message to its thread, so the
  // newest outbound `at` per market IS the last send. Caveat, read
  // before debugging a flag: a manual Conversations send also
  // writes an outbound message, so it resets the clock the same
  // way — and a Blobs read lagging the newest thread can make the
  // last send look older than it is. The flag carries lastSendAt
  // and the stale-index probe, so the two cases are tellable apart
  // on the flag itself; a lagged read self-heals on the next scan
  // (send-landed auto-resolve). BEST-EFFORT: any failure here
  // skips the pass and never touches the passes above.
  let engineStalls = 0;
  try {
    const stallMs =
      (typeof o.engineStallMinutes === 'number'
        ? o.engineStallMinutes
        : DEFAULT_ENGINE_STALL_MINUTES) * 60000;
    const eff = deps.workflowsProvider
      ? await deps.workflowsProvider(event)
      : wfStore
        ? await wfStore.loadEffective(event)
        : null;
    if (eff && Array.isArray(eff.list) && es) {
      const idxRec = await readJsonSafe(es, ENROLL_INDEX_KEY);
      const enrollments = (idxRec && idxRec.enrollments) || {};
      const counter =
        (await readJsonSafe(es, 'counter-' + etDateString(now))) || {};
      const sentToday = (counter.markets && typeof counter.markets === 'object')
        ? counter.markets
        : {};
      // Last outbound per market, from the threads already loaded.
      const lastOut = {};
      for (const t of threads) {
        const m = t.market || '';
        if (!m) continue;
        const msgs = Array.isArray(t.messages) ? t.messages : [];
        for (const m2 of msgs) {
          if (m2 && m2.dir === 'out' && typeof m2.at === 'number') {
            if (lastOut[m] == null || m2.at > lastOut[m]) lastOut[m] = m2.at;
          }
        }
      }
      // Queue depth per market, from the index (what the tick reads).
      const queuedByMarket = {};
      for (const e of Object.values(enrollments)) {
        if (e && e.stage === 'queued' && e.market) {
          queuedByMarket[e.market] = (queuedByMarket[e.market] || 0) + 1;
        }
      }
      // Message-status census per market (Nov 28, 2026): today's
      // outbound messages still 'queued' across the threads already
      // loaded — the same etDateString/today logic the stats endpoint
      // uses for "Awaiting Delivery Confirmation". This is the
      // DISPLAYED queued number on a stall flag; the enrollment
      // index count above (queuedByMarket) is the engine's work
      // queue and is kept separately as `waiting` — the two sources
      // diverge whenever the index goes stale, and showing the
      // index count as "queued" was the Nov 28 false "210 queued".
      const todayStr = etDateString(now);
      const queuedCensusByMarket = {};
      for (const t of threads) {
        const m = t.market || '';
        if (!m) continue;
        const msgs = Array.isArray(t.messages) ? t.messages : [];
        for (const m2 of msgs) {
          if (
            m2 &&
            m2.dir === 'out' &&
            m2.status === 'queued' &&
            typeof m2.at === 'number' &&
            etDateString(m2.at) === todayStr
          ) {
            queuedCensusByMarket[m] = (queuedCensusByMarket[m] || 0) + 1;
          }
        }
      }
      // Auto-resolve open AND dismissed stall flags: a send landed
      // after the flag, or the queue drained (both end the stall
      // episode). Dismissed counts too (Nov 28, 2026): Troy
      // dismissed the pre-11 AM stall flag, so the open-only
      // resolver never touched it and it sat as an "open" alert
      // all day — a dismissal means "I saw it", not "the stall
      // is still happening". Third condition (Nov 28, 2026): the
      // market's send window is CLOSED at scan time — after the
      // 5 PM close no send can land and the stale enrollment index
      // never drains, so neither of the first two can ever fire.
      // A missing or draft workflow counts as closed here: it
      // cannot send, so its stall episode is over.
      for (const f of flags) {
        if (f.type !== 'engine-stall' || (f.status !== 'open' && f.status !== 'dismissed')) continue;
        const lastSend = lastOut[f.market];
        const q = queuedByMarket[f.market] || 0;
        const sendLanded =
          lastSend != null &&
          typeof f.flaggedAt === 'number' &&
          lastSend > f.flaggedAt;
        if (sendLanded || q === 0) {
          f.status = 'resolved';
          f.resolvedAt = now;
          f.resolvedReason = q === 0 && !sendLanded ? 'queue-drained' : 'send-landed';
          resolved += 1;
          continue;
        }
        const wf = eff.list.find((w) => w && w.id === f.market);
        const win =
          wf && wf.window && typeof wf.window === 'object' ? wf.window : DEFAULT_WINDOW;
        const windowClosed =
          !wf || wf.status === 'draft' || !windowOpen(win, now);
        if (windowClosed) {
          f.status = 'resolved';
          f.resolvedAt = now;
          f.resolvedReason = 'window-closed';
          resolved += 1;
        }
      }
      // Refresh every still-open stall flag's preview from CURRENT
      // data (Nov 28, 2026): the preview was built once at creation
      // and never updated, so the bell kept showing the creation
      // age ("119 min") and the enrollment-index count ("210
      // queued") long after both were false. Recompute age from the
      // current last send, queued from the message-status census,
      // waiting from the enrollment pending count, and re-probe the
      // stale index via stallDetail() (once per open flag). The
      // probe result goes in the preview text ONLY — it never
      // auto-resolves: a phantom queue still stalls the engine (the
      // tick idles on stale index entries), so the flag is true,
      // just with a known cause.
      for (const f of flags) {
        if (f.type !== 'engine-stall' || f.status !== 'open') continue;
        const wf = eff.list.find((w) => w && w.id === f.market);
        const label = marketLabel(wf || { id: f.market });
        const lastSend = lastOut[f.market] != null ? lastOut[f.market] : null;
        const census = queuedCensusByMarket[f.market] || 0;
        const waiting = queuedByMarket[f.market] || 0;
        const detail = await stallDetail(es, enrollments, f.market);
        const ageMin =
          lastSend == null ? null : Math.floor((now - lastSend) / 60000);
        // Dec 1, 2026 (Conversations parity): the preview is
        // user-facing plain words ONLY. The stale-index probe
        // (staleFinished / staleChecked) and lastError stay on the
        // flag as data for diagnostics — they never render in the
        // text Troy reads. No internal term (index, stale, records,
        // engine, phantom) may appear in a bell row. `waiting` is
        // the enrollment pending count (the engine's real work
        // queue), not the message-status census — the census reads
        // 0 on a stalled market whose sends never went out, so the
        // bell read "0 queued" while 786 sellers waited.
        f.preview = (
          ageMin == null
            ? label + ': no message yet in this window, ' + waiting + ' waiting'
            : label + ': no message in ' + ageMin + ' minutes, ' + waiting + ' waiting'
        ).slice(0, 200);
        f.queued = census;
        f.waiting = waiting;
        f.lastSendAt = lastSend;
        f.staleFinished = detail.finished;
        f.staleChecked = detail.checked;
        f.lastError = detail.lastError || '';
      }
      for (const w of eff.list) {
        if (!w || !w.id) continue;
        // A draft workflow never sends — a queued backlog there is
        // intentional, not a stall.
        if (w.status === 'draft') continue;
        const win =
          w.window && typeof w.window === 'object' ? w.window : DEFAULT_WINDOW;
        if (!windowOpen(win, now)) continue;
        // Creation CONDITION (unchanged, Nov 28, 2026): the detector
        // watches the engine's work queue, so the enrollment pending
        // count gates the flag — only the DISPLAYED number changes.
        const waiting = queuedByMarket[w.id] || 0;
        if (!waiting) continue;
        const cap =
          typeof w.dripPerDay === 'number' ? w.dripPerDay : DEFAULT_DRIP_PER_DAY;
        if ((sentToday[w.id] || 0) >= cap) continue;
        const lastSend = lastOut[w.id] != null ? lastOut[w.id] : null;
        if (lastSend != null && now - lastSend < stallMs) continue;
        if (lastSend == null) {
          // Never sent: only flag once the window has been open at
          // least the threshold — 11:01 with a fresh queue is a
          // healthy market, not a stall.
          if (windowOpenMinutes(win, now) < stallMs / 60000) continue;
        }
        // Same-episode dedupe: a flag already exists for this stall
        // episode (episode = since the last send). A dismissed flag
        // counts — Troy dismissed it; a NEW episode (a send, then
        // another stall) flags afresh because its lastSend is newer
        // than the old flag.
        const dup = flags.some(
          (f) =>
            f.type === 'engine-stall' &&
            f.market === w.id &&
            (f.status === 'open' || f.status === 'dismissed') &&
            (lastSend == null
              ? f.lastSendAt == null
              : typeof f.flaggedAt === 'number' && f.flaggedAt > lastSend)
        );
        if (dup) continue;
        const detail = await stallDetail(es, enrollments, w.id);
        const label = marketLabel(w);
        // DISPLAYED number = the enrollment waiting count (Dec 1,
        // 2026): the message-status census reads 0 on a stalled
        // market whose sends never went out, so the bell read
        // "0 queued" while hundreds waited. `waiting` below carries
        // the enrollment pending count; the census stays on the
        // flag as `queued` for the stats meaning.
        const queued = queuedCensusByMarket[w.id] || 0;
        const ageMin =
          lastSend == null ? null : Math.floor((now - lastSend) / 60000);
        // Dec 1, 2026 (Conversations parity): plain words only —
        // same rule as the refresh path above. The probe result
        // (staleFinished / staleChecked / lastError) stays on the
        // flag as data, never in the text.
        const preview = ageMin == null
          ? label + ': no message yet in this window, ' + waiting + ' waiting'
          : label + ': no message in ' + ageMin + ' minutes, ' + waiting + ' waiting';
        // The flag's `key` is a non-phone market key on purpose:
        // groupNotifFlags falls back to the raw key when it carries
        // no phone digits, so each stalled market gets its own bell
        // row instead of collapsing into one 'unknown' group. The
        // tap guard in conversations.html (engine-stall type) shows
        // the preview instead of opening a thread — there is no
        // conversation attached to a market-level flag.
        flags.push({
          id: crypto.randomUUID(),
          type: 'engine-stall',
          key: 'engine-stall:' + w.id,
          phone: '',
          name: label + ' sends stalled',
          market: w.id,
          queued,
          waiting,
          lastSendAt: lastSend,
          staleFinished: detail.finished,
          staleChecked: detail.checked,
          lastError: detail.lastError || '',
          preview,
          flaggedAt: now,
          status: 'open',
        });
        flagged += 1;
        engineStalls += 1;
        // Dec 1, 2026 (Carolina stall): push LOUD on the new flag,
        // once per episode — creation is deduped above, so this fires
        // once per stall, not every minute. Fail-soft: a dead push
        // never breaks the scan or the flag.
        try {
          const notify =
            deps.pushNotify ||
            (pushModule && typeof pushModule.notifyEngineStall === 'function'
              ? (payload, eventArg) => pushModule.notifyEngineStall(payload, eventArg)
              : null);
          if (notify) {
            await notify(
              {
                market: w.id,
                label,
                ageMin: ageMin == null ? Math.floor(stallMs / 60000) : ageMin,
                waiting,
                lastError: detail.lastError || '',
                at: now,
              },
              event
            );
          }
        } catch (e) { }
      }
    }
  } catch (e) {
    // Best-effort: a dead workflows/enroll store skips the stall
    // pass and never breaks the inbound scan.
  }

  flags = capFlags(flags);
  await saveFlags(ns, flags);
  const open = flags.filter((f) => f.status === 'open').length;
  return { flagged, resolved, open, engineStalls, hlSyncFailed };
}

// 'Open' means OPEN only — and a flag with NO status field is
// unprocessed, so it still counts as open (Nov 28, 2026: the
// grouping layer in cc-conversations-api already treats a missing
// status as open, and the bell badge must equal the open-flag count
// at EVERY layer — a status-less flag counted open by the panel but
// not by this count would light the badge and the panel differently).
function isOpenFlag(f) {
  return !f || f.status === 'open' || f.status == null;
}

async function listFlags(event) {
  const ns = notifStore(event);
  const flags = await loadFlags(ns);
  const rank = (f) => (isOpenFlag(f) ? 0 : 1);
  const sorted = flags
    .slice()
    .sort((a, b) => rank(a) - rank(b) || (b.flaggedAt || 0) - (a.flaggedAt || 0));
  return { flags: sorted, openCount: flags.filter(isOpenFlag).length };
}

async function dismissFlag(id, event) {
  const ns = notifStore(event);
  const flags = await loadFlags(ns);
  const openCount = () => flags.filter(isOpenFlag).length;
  const f = flags.find((x) => x.id === id);
  if (!f) return { ok: false, openCount: openCount() };
  f.status = 'dismissed';
  await saveFlags(ns, flags);
  return { ok: true, openCount: openCount() };
}

// ---- HTTP handler (same secret gate as cc-workflow-tick.js) ----
const JSON_HEADERS = {
  'Content-Type': 'application/json',
  'Cache-Control': 'no-store',
};
function json(status, obj) {
  return { statusCode: status, headers: JSON_HEADERS, body: JSON.stringify(obj) };
}
function safeEqual(a, b) {
  const ba = Buffer.from(String(a), 'utf8');
  const bb = Buffer.from(String(b), 'utf8');
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

async function handler(event) {
  const secret = process.env.CC_TICK_SECRET;
  if (!secret) {
    return json(503, { error: 'CC_TICK_SECRET is not configured — watchdog endpoint disabled.' });
  }
  const headers = event.headers || {};
  const provided = headers['x-cc-tick-secret'] || headers['X-Cc-Tick-Secret'] || '';
  if (!provided || !safeEqual(provided, secret)) {
    return json(401, { error: 'Unauthorized.' });
  }
  if (event.httpMethod && event.httpMethod !== 'POST') return json(405, { error: 'POST only' });
  try {
    const summary = await scan({ now: Date.now() }, event);
    return json(200, { ok: true, ...summary });
  } catch (e) {
    return json(500, { error: String((e && e.message) || e) });
  }
}

exports.scan = scan;
exports.listFlags = listFlags;
exports.dismissFlag = dismissFlag;
exports.handler = handler;

// Test hooks (not part of the deployed surface).
exports._test = {
  capFlags,
  isOpenFlag,
  previewText,
  setStores(stores) {
    deps.convStoreFactory =
      stores && stores.conversations ? () => stores.conversations : null;
    deps.enrollStoreFactory =
      stores && stores.enrollments ? () => stores.enrollments : null;
    deps.notifStoreFactory =
      stores && stores.notifications ? () => stores.notifications : null;
    deps.dialerStoreFactory =
      stores && stores.dialer ? () => stores.dialer : null;
    deps.syncQueueStoreFactory =
      stores && stores.syncQueue ? () => stores.syncQueue : null;
    deps.workflowsProvider =
      stores && typeof stores.workflows === 'function' ? stores.workflows : null;
  },
  setPushNotify(fn) {
    deps.pushNotify = fn || null;
  },
  reset() {
    deps.convStoreFactory = null;
    deps.enrollStoreFactory = null;
    deps.notifStoreFactory = null;
    deps.dialerStoreFactory = null;
    deps.syncQueueStoreFactory = null;
    deps.workflowsProvider = null;
    deps.pushNotify = null;
  },
};
