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
//                      minutes (default 5) inside the live send
//                      window -> a new 'open' flag of type
//                      'engine-stall' (market, queued count,
//                      lastSendAt, and the stale index-vs-records
//                      detail when a sample of the queued records
//                      proves the index stale). No flag outside the
//                      window, on an empty queue, at the daily cap,
//                      or for a 'draft' workflow (draft never sends).
//                      The window is read in the workflow's own
//                      timezone (Dec 5, 2026: Alabama runs Central —
//                      the old hardcoded ET read flagged it an hour
//                      early and missed its last hour).
//                      ESCALATION (Dec 5, 2026 — Troy: "every 10
//                      minutes, you gotta be watching these
//                      markets"): a market STILL silent at 30 minutes
//                      (three silent 10-min checks) escalates — the
//                      cause is identified from the engine state and
//                      written on the flag in plain words, and a LOUD
//                      push goes out (first escalation, then at most
//                      hourly while it persists). Exactly ONE case
//                      auto-fixes: a single destination-specific
//                      rejected record (region not whitelisted,
//                      landline, invalid destination — the Luz
//                      Barahona case) is ended exactly as the engine
//                      ends one, and the fix is recorded on the flag.
//                      Everything else — carrier suspension, provider
//                      faults, an out-of-date send list, a draft
//                      workflow — is flagged to Troy, never
//                      auto-fixed, never auto-republished, never
//                      enrolled. A sealed or in-flight record is
//                      never auto-ended. Fail closed: if the state
//                      cannot be read, the escalation says so in the
//                      log and does nothing.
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
// fail-soft, once per stall episode). Since Dec 5, 2026 it also
// ESCALATES a still-silent market at 30 minutes (cause + LOUD push,
// and the one narrow auto-fix above). Everything else is bell-only.
// The tick runs scan() every minute, so the stall check runs every
// minute — inside Troy's 10-minute watch floor — with no new
// schedule needed.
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

// Dec 18, 2026 (bell 183 open / Omar / Samuel): shared flag-date,
// reply-needed and duplicate-merge rules live in cc-bot-alerts so
// every flag writer/reader agrees. Guarded — a missing module
// degrades to the local fallbacks below, never breaks the scan.
let botAlerts = null;
try { botAlerts = require('./cc-bot-alerts'); } catch (e) { botAlerts = null; }
function flagEventAt(f) {
  if (botAlerts && botAlerts.flagEventAt) return botAlerts.flagEventAt(f);
  if (!f) return 0;
  for (const v of [f.eventAt, f.inboundAt, f.flaggedAt, f.at, f.createdAt]) {
    if (typeof v === 'number' && v > 0) return v;
  }
  return 0;
}

// Destination-vs-suspension classification for send errors (Dec 5,
// 2026 — see cc-send-error-classify.js). Guarded like wfStore /
// pushModule: a missing module must never break the watchdog —
// without it the escalation degrades to flag-only, never auto-fix.
let classifySendError = null;
try {
  ({ classifySendError } = require('./cc-send-error-classify'));
} catch (e) {
  classifySendError = null;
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
// Send-stall escalation (Dec 5, 2026 — Troy: "every 10 minutes,
// you gotta be watching these markets"). The 5-min flag above is the
// early bell; a market STILL silent at 30 min — three silent 10-min
// checks in a row — escalates: cause identified, LOUD push, and the
// one narrow auto-fix (a single destination-rejected record). The
// re-push caps at one an hour while the stall persists, and the
// auto-fix at one record per 30-min cycle, so a long stall can
// never turn into a mass end. The tick already runs scan() every
// minute, so the check cadence is 1 min — inside Troy's 10-min
// floor — and no new schedule is needed.
const STALL_ESCALATION_MINUTES = 30;
const STALL_ESCALATION_REPUSH_MINUTES = 60;
const STALL_FIX_COOLDOWN_MINUTES = 30;
const STALL_MAX_FIXES_PER_FLAG = 10;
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
const SILENT_FLAG_ARCHIVE_MS = 24 * 60 * 60 * 1000; // incident read or not, a day-old silent-call flag is bell junk (Dec 10, 2026)
// Plain words for the bell (Dec 10, 2026 — Troy read "Call stuck
// unbridged 154s — error: inbound-answer-failed" off his phone).
// The stable code stays on the flag record for diagnosis; the
// preview Troy reads says what happened.
function plainCallError(rec) {
  if (rec && rec.lastErrorPlain) return String(rec.lastErrorPlain);
  const code = String((rec && rec.lastError) || '');
  if (code === 'inbound-answer-failed') return 'Could not answer the caller — the phone system returned an error';
  if (code === 'bridge-failed' || code.startsWith('bridge-failed:')) return 'Both sides answered but the call did not connect';
  if (code.startsWith('agent-leg-unanswered')) return 'The seller answered but our side never joined';
  if (code.startsWith('sam-dial-failed')) return 'Sam could not be reached for this call';
  return code;
}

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
  // Tests only: (payload, event) => Promise<result>. Production uses
  // pushModule.sendToAll for the stuck-call push. Null means "push
  // via the real module".
  stuckCallNotify: null,
  // Tests only: ({to, body, from, market}) => Promise. Production
  // uses telnyx-lib.sendSms for the stuck-call SMS to Troy. Null
  // means "SMS via the real module".
  stuckCallSms: null,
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
// ---- credit diet (Dec 10, 2026): candidate threads + etag cache ----
// This scan used to read EVERY thread record SEQUENTIALLY, every
// minute, around the clock (2,058+ threads by Dec 3 at ~200ms/read
// in production — the invocation was killed by its timeout long
// before the scan finished, and Netlify billed every second). The
// conversation index already carries lastAt/lastDir/unread/market
// per thread (maintained on every saveThread, repaired 1/min by the
// sweep — the same index the unevaluated-inbound and opt-out scans
// already trust), so only threads a watcher can act on are read:
//   * touched in the last 30h (every message dated today ET is
//     <25h old even on a DST day, so today-censuses stay exact),
//   * last message inbound or unread, any age (unanswered /
//     bot-silence conditions),
//   * named by an existing flag, probe, pairing or queue entry
//     (extraKeys — auto-resolve and lookups keep their thread),
//   * legacy entries with no lastAt/lastDir (never guess — read it),
//   * the newest remaining thread per market (its last message is
//     outbound by construction, so last-send-per-market stays exact
//     even for a market quiet for days).
// A thread none of those match is an old, read, outbound-last
// thread: no watcher condition can fire or resolve on it. Reads run
// 60 in flight (the pipeline snapshot's proven pool), and a warm
// instance reuses a record only when the store listing's etag
// proves it unchanged (same validation as cc-pipeline-api's
// snapshot) — no etag, no trust, always a fresh read. Cadence,
// thresholds, flags and pushes are untouched; the scan just stops
// re-reading history every minute.
const THREAD_RECENT_MS = 30 * 3600000;
const threadEtagCache = new Map(); // key -> {etag, json}
async function pmapDiet(items, concurrency, fn) {
  const list = Array.isArray(items) ? items : [];
  const out = new Array(list.length);
  let next = 0;
  const n = Math.max(1, Math.min(concurrency || 10, list.length || 1));
  await Promise.all(Array.from({ length: n }, async () => {
    for (;;) {
      const i = next++;
      if (i >= list.length) return;
      try { out[i] = await fn(list[i], i); } catch (e) { out[i] = null; }
    }
  }));
  return out;
}
function selectThreadEntries(entries, now, extraKeys) {
  const ts = typeof now === 'number' ? now : Date.now();
  const extra = new Set((extraKeys || []).map((k) => String(k || '')).filter(Boolean));
  const chosen = new Set();
  const newestRest = {}; // market -> entry
  for (const e of entries) {
    const s = e.summary || {};
    const digits = String(s.phone || '').replace(/\D/g, '');
    if (!e.key || Array.isArray(s.messages) || typeof s.lastAt !== 'number' || !s.lastAt || !s.lastDir ||
        s.lastAt >= ts - THREAD_RECENT_MS || s.lastDir === 'in' || (s.unread || 0) > 0 ||
        extra.has(String(e.key)) || (digits && extra.has(digits))) {
      chosen.add(e); continue;
    }
    const m = s.market || '';
    if (!newestRest[m] || s.lastAt > newestRest[m].summary.lastAt) newestRest[m] = e;
  }
  for (const e of Object.values(newestRest)) chosen.add(e);
  return entries.filter((e) => chosen.has(e)); // index order preserved
}
async function listEtages(cs) {
  const etags = {};
  if (!cs || typeof cs.list !== 'function') return etags;
  try {
    const res = await cs.list();
    for (const b of (res && (res.blobs || res.keys)) || []) {
      if (b && typeof b === 'object' && b.key && b.etag) etags[String(b.key)] = String(b.etag);
    }
  } catch (e) { /* no listing: every candidate is read fresh */ }
  return etags;
}
async function readThreadCached(cs, key, etags) {
  const etag = etags[key] || '';
  const hit = etag && threadEtagCache.get(key);
  if (hit && hit.etag === etag) {
    try { return JSON.parse(hit.json); } catch (e) { /* fall through to a fresh read */ }
  }
  // Pin the etag of the version ACTUALLY fetched (getWithMetadata),
  // never the listing's — an eventually-consistent read must not
  // cache an old record under a new etag (cc-pipeline-api rule).
  let thread = null; let fetchedEtag = '';
  try {
    if (typeof cs.getWithMetadata === 'function') {
      const r = await cs.getWithMetadata(key, { type: 'json' });
      thread = r && r.data && typeof r.data === 'object' ? r.data : null;
      fetchedEtag = r && r.etag ? String(r.etag) : '';
    } else {
      thread = await readJsonSafe(cs, key);
    }
  } catch (e) { thread = null; }
  if (thread && fetchedEtag) {
    if (threadEtagCache.size > 12000) threadEtagCache.clear();
    threadEtagCache.set(key, { etag: fetchedEtag, json: JSON.stringify(thread) });
  }
  return thread;
}
async function loadThreads(cs, now, extraKeys) {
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
  const selected = selectThreadEntries(entries, now, extraKeys);
  const etags = await listEtages(cs);
  const loaded = await pmapDiet(selected, 60, async (e) => {
    let thread = e.key ? await readThreadCached(cs, e.key, etags) : null;
    if (thread && Array.isArray(thread.messages)) {
      if (!thread.key) thread.key = e.key;
      return thread;
    } else if (e.summary && Array.isArray(e.summary.messages)) {
      const t = e.summary;
      if (!t.key) t.key = e.key;
      return t;
    } else if (thread) {
      thread.messages = [];
      if (!thread.key) thread.key = e.key;
      return thread;
    }
    return null; // summary-only entry with no loadable record
  });
  return loaded.filter(Boolean);
}

// Suppressed = thread.dnd === true, or the matching enrollment record
// (same key) has dnd === true. (A thread whose last message is outbound
// never flags anyway — that is the flag condition, checked in scan().)
async function isSuppressed(es, thread, prefetched) {
  if (thread.dnd === true) return true;
  if (es && thread.key) {
    const rec = prefetched && thread.key in prefetched ? prefetched[thread.key] : await readJsonSafe(es, thread.key);
    if (rec && rec.dnd === true) return true;
    // Dec 18 lane H: pre-fix absurd-price threads carry the tag but
    // never got DND — they are sealed in intent; do not flag them.
    const tags = (rec && Array.isArray(rec.tags) ? rec.tags : []).map((t) => String(t).toLowerCase());
    if (tags.includes('dnc') || tags.includes('absurd-price')) return true;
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
function etParts(ts, timeZone) {
  const parts = {};
  const fmt = new Intl.DateTimeFormat('en-US', {
    // Dec 5, 2026: the market's own timezone, not hardcoded ET —
    // Alabama runs America/Chicago, so the old hardcoded read
    // flagged it an hour early (11:00 ET = 10:00 CT, window shut)
    // and missed its last hour (17:00 ET = 16:00 CT, window open).
    // Falls back to America/New_York exactly like the engine.
    timeZone: timeZone || 'America/New_York',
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
  const p = etParts(ts, w.timezone);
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
  const p = etParts(ts, w.timezone);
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

// ---- send-stall escalation helpers (Dec 5, 2026) ----
function lowerTags(tags) {
  return Array.isArray(tags) ? tags.map((t) => String(t).toLowerCase()) : [];
}
// Mirror of the engine's isLiveClaim (CLAIM_TTL_MS = 5 min): a
// record a tick is sending RIGHT NOW must never be touched by the
// watchdog — the tick owns it until the claim goes stale.
function isLiveClaim(claim, now) {
  if (!claim || typeof claim !== 'object') return false;
  const at = Number(claim.at);
  if (!Number.isFinite(at)) return false;
  return now - at < 5 * 60 * 1000;
}
// Sealed = the engine's ended-dnc path owns this record (DND / opt
// out). The watchdog never ends a sealed record, whatever its error.
function isSealedRecord(rec) {
  return (
    rec.dnd === true ||
    rec.sealedAt != null ||
    rec.sealReason != null ||
    lowerTags(rec.tags).includes('dnc')
  );
}
// Plain-words sentence for an escalated stall flag — the cause and
// what was done about it. Rendered in the bell preview and the LOUD
// push. Same rule as the Dec 1 preview parity: no internal term
// (index, stale, records, engine, phantom, Telnyx, whitelist) may
// appear in text Troy reads.
function stallEscalationSentence(f) {
  if (!f || !f.stallCause) return '';
  if (f.stallCause === 'blocked-number') {
    return f.stallFixes && f.stallFixes.length
      ? "One number can't receive texts, so it was taken off the send list — sends should start again."
      : "One number can't receive texts — it needs a person to check it.";
  }
  if (f.stallCause === 'carrier-paused') {
    return 'Sends are paused by the carrier — a person needs to look at this.';
  }
  if (f.stallCause === 'list-mismatch') {
    return 'The send list looks out of date — still checking.';
  }
  return 'Sends keep failing — a person needs to look at this.';
}
// Bell preview for a stall flag: age + waiting, plus the escalation
// sentence once the flag has one. The refresh loop rebuilds this
// every scan, so the cause/fix text survives past the scan that set
// it instead of being overwritten by the generic preview.
function stallPreview(label, ageMin, waiting, flag) {
  const base =
    ageMin == null
      ? label + ': no message yet in this window, ' + waiting + ' waiting'
      : label + ': no message in ' + ageMin + ' minutes, ' + waiting + ' waiting';
  const esc = stallEscalationSentence(flag);
  return previewText(esc ? base + '. ' + esc : base, 240);
}
// First index-queued record (index order — the head-of-line blocker
// is the one the tick keeps failing on) whose full record is still
// queued, not sealed, not in-flight, and whose last send error is a
// destination rejection. Returns { key, record } or null. Only a
// record this returns may ever be auto-ended — the guards here and
// in endBlockedEnrollment are the same, so a record can never slip
// past one and not the other.
async function findDestinationBlockedRecord(es, enrollments, market, now) {
  if (!es || !classifySendError) return null;
  const keys = Object.keys(enrollments || {})
    .filter((k) => {
      const e = enrollments[k];
      return e && e.market === market && e.stage === 'queued';
    })
    .slice(0, STALL_DETAIL_SAMPLE);
  for (const k of keys) {
    const r = await readJsonSafe(es, k);
    if (!r || r.stage !== 'queued') continue;
    if (isSealedRecord(r)) continue;
    if (r.sendClaim && isLiveClaim(r.sendClaim, now)) continue;
    if (classifySendError(String(r.lastError || '')) === 'destination') {
      return { key: k, record: r };
    }
  }
  return null;
}
// End ONE destination-blocked record, exactly as the engine ends
// one: stage 'ended-error', reason preserved, never deleted. The
// re-checks run at write time (not probe time) so a record that
// moved, sealed, or got claimed between the probe and the write is
// never touched. Returns the written record or null.
// The record is the source of truth; the index touch below is
// best-effort so the queue count drops on this scan — a stale index
// entry self-heals on the tick's next index-scan repair.
async function endBlockedEnrollment(es, key, now) {
  const rec = await readJsonSafe(es, key);
  if (!rec || rec.stage !== 'queued') return null;
  if (isSealedRecord(rec)) return null;
  if (rec.sendClaim && isLiveClaim(rec.sendClaim, now)) return null;
  if (!classifySendError || classifySendError(String(rec.lastError || '')) !== 'destination') {
    return null;
  }
  rec.stage = 'ended-error';
  rec.lastError = 'send-stall-watchdog: ' + String(rec.lastError || '').slice(0, 200);
  rec.stallWatchdogEndedAt = now;
  await writeJson(es, key, rec);
  try {
    const idx = await readJsonSafe(es, ENROLL_INDEX_KEY);
    if (idx && idx.enrollments && idx.enrollments[key]) {
      idx.enrollments[key] = { market: rec.market, stage: 'ended-error' };
      idx.updatedAt = Date.now();
      await writeJson(es, ENROLL_INDEX_KEY, idx);
    }
  } catch (e) {
    // Record already written; the index self-heals on the next tick.
  }
  return rec;
}
// Shared push call for the Dec 1 creation push and the Dec 5
// escalation push: fail-soft, true when a notifier accepted it.
async function notifyEngineStall(payload, event) {
  try {
    const notify =
      deps.pushNotify ||
      (pushModule && typeof pushModule.notifyEngineStall === 'function'
        ? (p, eventArg) => pushModule.notifyEngineStall(p, eventArg)
        : null);
    if (!notify) return false;
    await notify(payload, event);
    return true;
  } catch (e) {
    return false;
  }
}

// Stuck-call escalation (Dec 5, 2026 — dialer no-audio fix, Hole 5):
// a stuck-call flag alone did not reach Troy (Paula's
// identical-symptom call raised no flag at all, and the bell is easy
// to miss mid-call). When the seller answered and the call is still
// unbridged at 60s — or the agent leg is still unanswered at 60s —
// escalate LOUD the moment the flag is first created: a push banner
// AND an SMS to Troy. One shot per callId: escalatedAt stamps the
// flag when either channel lands, and a flag created by a tick that
// died before its escalation ran retries on the next scan until one
// channel lands. The agent-on / seller-still-ringing case
// (agentAnswered true, sellerAnswered false) does NOT escalate —
// that is a long ring, not a silent call. Fail-soft throughout: an
// escalation failure never blocks the scan, and the SMS is bounded
// by a 5s race so a hung send cannot stall the tick.
let stuckCallSmsFn = null; // lazy telnyx-lib sendSms (guarded like pushModule)
function defaultStuckCallSms() {
  if (stuckCallSmsFn) return stuckCallSmsFn;
  try {
    const lib = require('./telnyx-lib');
    if (lib && typeof lib.sendSms === 'function') stuckCallSmsFn = (args) => lib.sendSms(args);
  } catch (e) { stuckCallSmsFn = null; }
  return stuckCallSmsFn;
}
function troySmsTo() {
  try {
    const libClient = require('./lib-client');
    const op = libClient && typeof libClient.defaultOperator === 'function' ? libClient.defaultOperator() : null;
    const digits = (op && op.phoneDigits) || '12035657810';
    return '+' + String(digits).replace(/^\+/, '');
  } catch (e) {
    return '+12035657810';
  }
}
async function escalateStuckCallOnce(flag, rec, event) {
  if (!flag || flag.escalatedAt) return false;
  const sellerAnswered = !!(rec && rec.sellerAnswered === true);
  const agentAnswered = !!(rec && rec.agentAnswered === true);
  if (!sellerAnswered && agentAnswered) return false;
  const name = (flag.name || '').trim();
  const phone = flag.phone || (rec && rec.phone) || '';
  const who = name ? name + (phone ? ' (' + phone + ')' : '') : phone || 'a seller';
  const hop = !agentAnswered
    ? 'the agent leg never joined'
    : 'both sides answered but the call never connected';
  const age = typeof flag.ageSeconds === 'number' ? flag.ageSeconds : 60;
  const body = who + ' answered ' + age + 's ago and the call never connected — ' + hop + '.';
  let landed = false;
  // LOUD push (same sendToAll path as the engine-stall escalation,
  // high urgency, 2-min TTL — a stuck call is stale after that).
  try {
    const notify =
      deps.stuckCallNotify ||
      (pushModule && typeof pushModule.sendToAll === 'function'
        ? (p, eventArg) => pushModule.sendToAll(p, eventArg, { ttl: 120, urgency: 'high' })
        : null);
    if (notify) {
      await notify(
        {
          title: 'Call stuck — no audio',
          body,
          icon: '/assets/icons/icon-192.png',
          badge: '/assets/icons/icon-192.png',
          tag: 'cc-stuck-call-' + (flag.callId || ''),
          url: '/dialer.html',
          type: 'stuck-call',
          at: Date.now(),
        },
        event
      );
      landed = true;
    }
  } catch (e) { /* push failure falls through to SMS */ }
  // SMS to Troy, from the number that dialed (the seller sees the
  // same number they were called from). Bounded by a 5s race.
  try {
    const send = deps.stuckCallSms || defaultStuckCallSms();
    const to = troySmsTo();
    if (send && to) {
      const text = 'Stuck call, no audio: ' + body + ' Check the Command Center dialer.';
      const ok = await Promise.race([
        Promise.resolve()
          .then(() => send({ to, body: text, from: (rec && rec.from) || undefined, market: (rec && rec.market) || undefined }))
          .then(() => true)
          .catch(() => false),
        new Promise((resolve) => setTimeout(() => resolve(false), 5000)),
      ]);
      if (ok) landed = true;
    }
  } catch (e) { /* SMS failure never fails the scan */ }
  if (landed) flag.escalatedAt = Date.now();
  return landed;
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

  // Credit diet: the small docs first (flags, call pairings, HL
  // sync queue), so the thread scan can name every thread a pass
  // may look up and skip old read outbound-last history. The passes
  // below re-read pairings/queue at their own point in the scan,
  // exactly as before — this pre-read only collects phone keys.
  let flags = await loadFlags(ns);
  const extraKeys = [];
  for (const f of flags) {
    if (f && f.key) extraKeys.push(String(f.key));
    if (f && f.phone) extraKeys.push(String(f.phone).replace(/\D/g, ''));
  }
  try {
    if (ds) {
      const pr = await readJsonSafe(ds, PAIRINGS_KEY);
      for (const rec of Object.values((pr && pr.calls) || {})) {
        if (rec && rec.phone) extraKeys.push(String(rec.phone).replace(/\D/g, ''));
        if (rec && rec.key) extraKeys.push(String(rec.key));
      }
    }
  } catch (e) { /* pairings pass below is best-effort too */ }
  try {
    const qs0 = syncQueueStore(event);
    const qdoc0 = qs0 ? await readJsonSafe(qs0, 'queue') : null;
    for (const e of (qdoc0 && Array.isArray(qdoc0.entries) ? qdoc0.entries : [])) {
      if (e && e.key) extraKeys.push(String(e.key));
      if (e && e.phone) extraKeys.push(String(e.phone).replace(/\D/g, ''));
    }
  } catch (e) { /* queue pass below is best-effort too */ }
  const threads = await loadThreads(cs, now, extraKeys);
  const flagsBefore = JSON.stringify(flags);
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

  // Dec 18, 2026: collapse duplicate open flags (same contact+type)
  // before judging any of them — the hourly re-flag stacked 183.
  let resolved = 0;
  if (botAlerts && botAlerts.mergeDuplicateOpenFlags) {
    resolved += botAlerts.mergeDuplicateOpenFlags(flags, now);
  }
  // Suppression records up front (also reused by the flag pass
  // below): a thread sealed since its flag was raised (absurd-price
  // $500K+ seal, opt-out, firm gate) is correctly silent — its
  // reply-needed flag resolves instead of sitting open forever
  // (Wesley $550k / Healal $850k / Jordan $500k, Dec 18).
  const suppressRecs = {};
  if (es) {
    const inboundKeys = threads.filter((t) => t && t.key && Array.isArray(t.messages) &&
      t.messages.some((m) => m && m.dir === 'in')).map((t) => t.key);
    const recs = await pmapDiet(inboundKeys, 60, (k) => readJsonSafe(es, k));
    inboundKeys.forEach((k, i) => { suppressRecs[k] = recs[i]; });
  }
  // Auto-resolve: an outbound message after the flagged event means
  // a human (or the bot) already answered. Baseline is the EVENT
  // date (eventAt/inboundAt/flaggedAt) — Dec 18 Omar: bot-error /
  // new-reply flags carry no inboundAt, so `out.at > undefined` was
  // always false and the alert never cleared after Amber replied.
  // Only reply-needed families resolve this way; stuck-call /
  // engine-stall / stuck-send own their close-outs.
  for (const f of flags) {
    if (f.status !== 'open') continue;
    const replyNeeded = botAlerts && botAlerts.isReplyNeededFlag
      ? botAlerts.isReplyNeededFlag(f)
      : !f.type;
    if (!replyNeeded) continue;
    const t = threadForFlag(f);
    if (!t || !Array.isArray(t.messages)) continue;
    const baseline = flagEventAt(f);
    const answered = baseline > 0 && t.messages.some(
      (m) => m && m.dir === 'out' && typeof m.at === 'number' && m.at > baseline
    );
    if (answered) {
      f.status = 'resolved';
      f.resolvedAt = now;
      f.resolvedReason = 'replied';
      resolved += 1;
      continue;
    }
    if (await isSuppressed(es, t, suppressRecs)) {
      f.status = 'resolved';
      f.resolvedAt = now;
      f.resolvedReason = 'sealed';
      resolved += 1;
    }
  }
  for (const f of flags) {
    if (f.status !== 'open') continue;
    const t = threadForFlag(f);
    if (!t || !Array.isArray(t.messages)) continue;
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
  // (suppression records loaded above, before auto-resolve)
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
    if (await isSuppressed(es, t, suppressRecs)) continue;
    // One open unanswered flag per contact (Dec 18): a newer inbound
    // refreshes the existing flag's event instead of stacking.
    const openUnanswered = flags.find((f) => f.key === t.key && !f.type && f.status === 'open');
    if (openUnanswered) {
      if (openUnanswered.inboundId !== last.id) {
        openUnanswered.inboundId = last.id;
        openUnanswered.inboundAt = last.at;
        openUnanswered.eventAt = last.at;
        openUnanswered.preview = previewText(last.body, 120);
        openUnanswered.updatedAt = now;
      }
      continue;
    }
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
      eventAt: last.at,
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
      eventAt: skipAt || now,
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
            'Seal failed — seller opted out but the mirror never got the DND (' +
            (e.attempts || 0) +
            ' attempts; last error: ' +
            String(e.lastError || 'unknown') +
            ')',
            200
          ),
          eventAt: e.enqueuedAt || now,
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
      // Dec 10, 2026: never CREATE a stuck flag for a call that is
      // already over — the same hangup+5min-quiet / 2h-quiet proofs
      // that auto-resolve an open flag above. The sweep now ends
      // these pairings (missed-call entry, and a silent-call flag
      // when the seller had answered), so flagging them stuck first
      // was pure bell junk.
      const quietNowMs = now - (typeof rec.updatedAt === 'number' ? rec.updatedAt : rec.startedAt || 0);
      if ((rec.lastEvent === 'call.hangup' && quietNowMs > STUCK_FLAG_HANGUP_QUIET_MS) || quietNowMs > STUCK_FLAG_STALE_MS) continue;
      const openStuck = flags.find((f) => f.type === 'stuck-call' && f.callId === callId && f.status === 'open');
      if (openStuck) {
        // Dec 5, 2026 — dialer no-audio fix, Hole 5: a flag created
        // by a tick that died before its escalation ran must still
        // escalate — escalateStuckCallOnce retries until one channel
        // lands (escalatedAt stamps it), so the loud alert is never
        // lost to a crash.
        try {
          await escalateStuckCallOnce(openStuck, rec, event);
        } catch (e) { /* escalation never fails the scan */ }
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
            (f.status === 'resolved' || f.status === 'dismissed') &&
            typeof (f.resolvedAt || f.dismissedAt) === 'number' &&
            recUpdatedAt < (f.resolvedAt || f.dismissedAt)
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
        plainCallError(rec) || null,
        rec.lastEvent === 'call.hangup' ? 'the call has hung up' : null,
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
      const stuckFlag = {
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
        preview: previewText('Call has not connected after ' + ageSeconds + 's — ' + detail, 200),
        dir: 'call',
        flaggedAt: now,
        status: 'open',
      };
      flags.push(stuckFlag);
      flagged += 1;
      // Dec 5, 2026 — dialer no-audio fix, Hole 5: escalate LOUD
      // (push + SMS to Troy) the moment the flag is first created —
      // see escalateStuckCallOnce. One shot per callId.
      try {
        await escalateStuckCallOnce(stuckFlag, rec, event);
      } catch (e) { /* escalation never fails the scan */ }
    }

    // ---- silent calls (Dec 5, 2026 — dialer no-audio fix, Hole 6) ----
    // An outbound call where the seller answered but the call never
    // bridged is a silent call even after it ends — the stuck-call
    // flag above only fires while the pairing is live, so a call
    // that ends unbridged leaves no record at all (Paula's Dec 5
    // call ended with no flag). Flag it here, in the watchdog scan:
    // the least invasive place — the scan already loads every
    // pairing and the flags store, and the sweep's end-of-call path
    // would have meant threading a flag writer through the voice
    // rescue. The flag carries the trail — presence at dial, bridge
    // retries, last error detail — so the next dead-leg
    // investigation starts from the record, not from memory.
    // Bounded to recently-ended calls (ended within the last 2h) so
    // the first deploy does not flag history; deduped by callId
    // like stuck-call. One flag per call, created open so it lights
    // the bell; Troy dismisses it after reading. Flag-only — the
    // loud escalation already fired while the call was live.
    try {
      const silentWindowMs = 2 * 60 * 60 * 1000;
      // Archive, not permanent junk (Dec 10, 2026 — Dec 9 silent-call
      // flags still lit the bell the next night): an open silent-call
      // flag older than a day resolves itself. The record stays in
      // the flags store (resolvedReason 'archived-stale') until the
      // normal cap prunes it; only the bell clears.
      for (const f of flags) {
        if (f.status !== 'open' || f.type !== 'silent-call') continue;
        if (typeof f.flaggedAt === 'number' && now - f.flaggedAt > SILENT_FLAG_ARCHIVE_MS) {
          f.status = 'resolved';
          f.resolvedAt = now;
          f.resolvedReason = 'archived-stale';
          resolved += 1;
        }
      }
      for (const [callId, rec] of Object.entries(calls)) {
        if (!rec || rec.status !== 'ended') continue;
        if (rec.sellerAnswered !== true) continue;
        if (rec.wasBridged) continue;
        const endedAt =
          typeof rec.endedAt === 'number'
            ? rec.endedAt
            : typeof rec.updatedAt === 'number'
              ? rec.updatedAt
              : 0;
        if (!endedAt || now - endedAt > silentWindowMs) continue;
        if (flags.some((f) => f.type === 'silent-call' && f.callId === callId)) continue;
        // One incident, one flag: a stuck-call flag (open or
        // resolved) already recorded this call with its trail, and
        // its auto-resolve closes it out — a second flag would
        // double the bell for the same silent call. The silent-call
        // flag exists for the gap where no stuck-call flag was ever
        // raised (Paula's Dec 5 call).
        if (flags.some((f) => f.type === 'stuck-call' && f.callId === callId)) continue;
        const thread =
          threadForPhone(rec.phone) ||
          (rec.key ? byKey.get(rec.key) : null) ||
          null;
        const phoneKey =
          digitsOf(rec.phone) ||
          digitsOf(thread && thread.phone) ||
          digitsOf(thread && thread.key) ||
          (/^\d{10,11}$/.test(String(rec.key || '')) ? String(rec.key) : '');
        const trail = [
          'presence at dial: ' + (rec.agentPresenceAtDial || 'unknown'),
          typeof rec.agentRtcLiveAtDial === 'boolean'
            ? 'rtcLive at dial: ' + (rec.agentRtcLiveAtDial ? 'yes' : 'no')
            : null,
          'bridge retries: ' + (typeof rec.bridgeRetries === 'number' ? rec.bridgeRetries : 0),
          plainCallError(rec) || null,
          rec.lastErrorDetail ? 'detail: ' + String(rec.lastErrorDetail).slice(0, 120) : null,
          'agent answered: ' + (rec.agentAnswered ? 'yes' : 'no'),
        ]
          .filter(Boolean)
          .join('; ');
        flags.push({
          id: crypto.randomUUID(),
          type: 'silent-call',
          key: phoneKey,
          phone: rec.phone || (thread && thread.phone) || '',
          name: (thread && thread.name) || '',
          market: (thread && thread.market) || '',
          callId,
          startedAt: rec.startedAt,
          endedAt,
          agentPresenceAtDial: rec.agentPresenceAtDial || null,
          agentRtcLiveAtDial:
            typeof rec.agentRtcLiveAtDial === 'boolean' ? rec.agentRtcLiveAtDial : null,
          bridgeRetries: typeof rec.bridgeRetries === 'number' ? rec.bridgeRetries : 0,
          lastError: rec.lastError || '',
          lastErrorDetail: rec.lastErrorDetail || '',
          agentAnswered: rec.agentAnswered === true,
          sellerHuman: rec.sellerHuman === true,
          preview: previewText('Seller answered, call never connected — ' + trail, 200),
          dir: 'call',
          flaggedAt: now,
          status: 'open',
        });
        flagged += 1;
      }
    } catch (e) { /* silent-call flagging never fails the scan */ }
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
        // Dec 5, 2026: stallPreview rebuilds the preview from the
        // flag's escalation data when it has any, so a cause/fix
        // sentence set by the escalation below survives the next
        // scan instead of being overwritten by the generic text.
        f.preview = stallPreview(label, ageMin, waiting, f);
        f.queued = census;
        f.waiting = waiting;
        f.lastSendAt = lastSend;
        f.staleFinished = detail.finished;
        f.staleChecked = detail.checked;
        f.lastError = detail.lastError || '';
      }
      // New flags created this scan (Dec 5, 2026): their creation
      // pushes go out AFTER the escalation block below, so a flag
      // the escalation just handled gets its escalation push (cause
      // + fix) instead of a second, thinner creation push.
      const createdStalls = [];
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
        // once per stall, not every minute. Collected here, sent
        // after the escalation block below (which supersedes it for
        // a flag escalated in this same scan).
        createdStalls.push({
          flag: flags[flags.length - 1],
          label,
          ageMin: ageMin == null ? Math.floor(stallMs / 60000) : ageMin,
          waiting,
          lastError: detail.lastError || '',
        });
      }

      // ---- send-stall escalation (Dec 5, 2026) ----
      // A market STILL silent at 30 minutes inside its window —
      // three silent 10-min checks — escalates: identify the cause
      // from fresh engine state, write it on the flag in plain
      // words, push LOUD, and auto-fix ONLY the narrow safe case
      // (one destination-rejected record, ended exactly as the
      // engine ends one). Everything else is flagged to Troy.
      // Fail closed: any failure here skips the escalation for that
      // market (the flag stays open, the bell still shows it) and
      // is logged — it never acts on state it could not read.
      if (classifySendError) {
        for (const f of flags) {
          if (f.type !== 'engine-stall' || f.status !== 'open') continue;
          try {
            const wf = eff.list.find((w) => w && w.id === f.market);
            if (!wf || wf.status === 'draft') continue;
            const win =
              wf.window && typeof wf.window === 'object' ? wf.window : DEFAULT_WINDOW;
            if (!windowOpen(win, now)) continue;
            const waiting = queuedByMarket[f.market] || 0;
            if (!waiting) continue;
            const cap =
              typeof wf.dripPerDay === 'number' ? wf.dripPerDay : DEFAULT_DRIP_PER_DAY;
            if ((sentToday[f.market] || 0) >= cap) continue;
            const lastSend = lastOut[f.market] != null ? lastOut[f.market] : null;
            const ageMin =
              lastSend == null
                ? windowOpenMinutes(win, now)
                : Math.floor((now - lastSend) / 60000);
            if (ageMin < STALL_ESCALATION_MINUTES) continue;
            // Re-identify the cause only on an escalation EVENT —
            // first escalation, hourly re-push, or a new 30-min fix
            // cycle. Every other scan the refresh loop above has
            // already updated the age/waiting, and the flag keeps
            // the cause it already carries: re-probing every minute
            // would flip a just-fixed flag to "sends keep failing"
            // the minute its blocked record is gone, before the
            // tick has had a chance to resume.
            const alreadyEscalated = typeof f.escalatedAt === 'number';
            const lastPushAt =
              typeof f.lastEscalationPushAt === 'number' ? f.lastEscalationPushAt : 0;
            const duePush =
              !alreadyEscalated ||
              now - lastPushAt >= STALL_ESCALATION_REPUSH_MINUTES * 60000;
            const lastFixAt =
              typeof f.stallFixedAt === 'number' ? f.stallFixedAt : null;
            const fixCycleDue =
              lastFixAt != null &&
              now - lastFixAt >= STALL_FIX_COOLDOWN_MINUTES * 60000;
            if (alreadyEscalated && !duePush && !fixCycleDue) continue;
            const label = marketLabel(wf);
            const census = queuedCensusByMarket[f.market] || 0;
            // Cause from FRESH state, not the flag's snapshot: the
            // probe reads the queued records as they are now.
            const detail = await stallDetail(es, enrollments, f.market);
            const blocked = await findDestinationBlockedRecord(
              es,
              enrollments,
              f.market,
              now
            );
            let cause;
            let fixed = null;
            if (blocked) {
              cause = 'blocked-number';
              // Narrow auto-fix, at most one record per 30-min
              // cycle: end ONLY this record, exactly as the engine
              // ends a destination rejection. (A re-push alone does
              // not open a new fix cycle — the cooldown still holds.)
              if (lastFixAt == null || now - lastFixAt >= STALL_FIX_COOLDOWN_MINUTES * 60000) {
                try {
                  const ended = await endBlockedEnrollment(es, blocked.key, now);
                  if (ended) {
                    fixed = {
                      key: blocked.key,
                      phone: ended.phone || '',
                      at: now,
                      reason: String(ended.lastError || '').slice(0, 120),
                    };
                    f.stallFixes = (Array.isArray(f.stallFixes) ? f.stallFixes : [])
                      .concat([fixed])
                      .slice(-STALL_MAX_FIXES_PER_FLAG);
                    f.stallFixedAt = now;
                  }
                } catch (e) {
                  // A failed write must never swallow the alert: the
                  // flag still carries the cause and the push still
                  // goes out ("it needs a person to check it").
                  console.error(
                    '[send-stall watchdog] auto-fix failed for ' +
                      blocked.key +
                      ': ' +
                      (e && e.message ? e.message : String(e))
                  );
                }
              }
            } else if (classifySendError(detail.lastError || '') === 'suspension') {
              cause = 'carrier-paused';
            } else if (classifySendError(detail.lastError || '') === 'destination') {
              // A destination error exists but no endable record —
              // sealed, in-flight, or already ended by the engine —
              // so a person has to look at it.
              cause = 'blocked-number';
            } else if (detail.finished > 0 && !detail.lastError) {
              cause = 'list-mismatch';
            } else {
              cause = 'send-failing';
            }
            f.stallCause = cause;
            if (!alreadyEscalated) f.escalatedAt = now;
            f.lastSendAt = lastSend;
            f.waiting = waiting;
            f.queued = census;
            f.lastError = detail.lastError || '';
            f.preview = stallPreview(
              label,
              lastSend == null ? null : ageMin,
              waiting,
              f
            );
            // Push LOUD: first escalation, then at most hourly
            // while the stall persists. The push carries the
            // plain-words cause and what was auto-fixed, never the
            // raw carrier error.
            let pushed = false;
            if (duePush) {
              pushed = await notifyEngineStall(
                {
                  market: f.market,
                  label,
                  ageMin,
                  waiting,
                  lastError: '',
                  at: now,
                  note: stallEscalationSentence(f),
                },
                event
              );
              if (pushed) {
                f.lastEscalationPushAt = now;
                f.escalationCount =
                  (typeof f.escalationCount === 'number' ? f.escalationCount : 0) + 1;
              }
            }
            // The scan summary shape is unchanged, so the function
            // log is the ops surface for what the watchdog did —
            // log only when something happened, not every minute
            // a stall persists.
            if (!alreadyEscalated || fixed || pushed) {
              console.log(
                '[send-stall watchdog] escalated ' +
                  f.market +
                  ' cause=' +
                  cause +
                  (fixed ? ' fixed=' + fixed.key : ' fixed=none')
              );
            }
          } catch (e) {
            // Fail closed per market: the flag stays open and the
            // bell still shows it; the escalation retries next scan.
            console.error(
              '[send-stall watchdog] escalation failed for ' +
                String(f && f.market ? f.market : '?') +
                ': ' +
                (e && e.message ? e.message : String(e))
            );
          }
        }
      }

      // Creation pushes for new flags the escalation did NOT just
      // handle — the escalation push supersedes the creation push
      // for a flag escalated in this same scan (same tag, strictly
      // more information). Fail-soft, like the escalation push.
      for (const c of createdStalls) {
        if (c.flag.escalatedAt) continue;
        await notifyEngineStall(
          {
            market: c.flag.market,
            label: c.label,
            ageMin: c.ageMin,
            waiting: c.waiting,
            lastError: c.lastError,
            at: now,
          },
          event
        );
      }
    }
  } catch (e) {
    // Best-effort: a dead workflows/enroll store skips the stall
    // pass and never breaks the inbound scan.
  }

  flags = capFlags(flags);
  // Credit diet: an unchanged bell is not rewritten twice a minute.
  if (JSON.stringify(flags) !== flagsBefore) await saveFlags(ns, flags);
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
    .sort((a, b) => rank(a) - rank(b) || flagEventAt(b) - flagEventAt(a));
  return { flags: sorted, openCount: flags.filter(isOpenFlag).length };
}

async function dismissFlags(ids, event) {
  // Bulk (Dec 28, 2026 backlog): one load + one save for ALL ids.
  // Per-id dismiss reloaded+rewrote the whole flags doc each time
  // (363 alerts = hundreds of blob round-trips, timeouts, and lost
  // updates vs the per-minute scan) — Mark all read only cleared
  // ~15-36 per tap. Dismissed flags stay as history so same-episode
  // dedupe in scan() never re-creates them.
  const ns = notifStore(event);
  const flags = await loadFlags(ns);
  const want = new Set((ids || []).filter(Boolean));
  let dismissed = 0;
  const phones = new Set();
  for (const f of flags) {
    if (want.has(f.id) && isOpenFlag(f)) {
      f.status = 'dismissed'; f.dismissedAt = Date.now(); dismissed += 1;
      // Caller stamps the phone's derived bell row too, so the
      // merged-away unread/missed row cannot resurface next poll.
      const ph = String(f.phone || f.key || '').replace(/\D/g, '').slice(-10);
      if (ph) phones.add(ph);
    }
  }
  if (dismissed) await saveFlags(ns, flags);
  return { ok: true, dismissed, phones: [...phones], openCount: flags.filter(isOpenFlag).length };
}
async function dismissFlag(id, event) {
  const ns = notifStore(event);
  const flags = await loadFlags(ns);
  const openCount = () => flags.filter(isOpenFlag).length;
  const f = flags.find((x) => x.id === id);
  if (!f) return { ok: false, openCount: openCount() };
  f.status = 'dismissed'; f.dismissedAt = Date.now();
  await saveFlags(ns, flags);
  const ph = String(f.phone || f.key || '').replace(/\D/g, '').slice(-10);
  return { ok: true, phone: ph || undefined, openCount: openCount() };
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
exports.dismissFlags = dismissFlags;
exports.handler = handler;

// Test hooks (not part of the deployed surface).
exports._test = {
  capFlags,
  selectThreadEntries,
  loadThreads,
  clearThreadCache() { threadEtagCache.clear(); },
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
