// netlify/functions/cc-watch-lib.js
// Always-on monitoring watchers for the Command Center (Dec 1, 2026).
// Troy's standing order (~2:22 PM ET, Dec 1): the system must ALWAYS be
// monitored — every part, every time — with a different dedicated
// watcher per job, so nothing ever stalls silent again.
//
// Five watchers, one per job. All five run inside the single scheduled
// function cc-watch.js (1/min); each watcher is isolated, so one
// watcher's failure can never break the others or the tick.
//
//   1. send-gap        — early warning for a quiet send engine (2 min).
//   2. stale-status    — a record says 'sent' but its thread message
//                        still shows Queued (the Dec 1 Kevin Johnson bug).
//   3. failure-rate    — Telnyx delivery failures spike per market.
//   4. bot-silence     — an inbound seller text with no bot decision
//                        inside the reply window (the Nov 20 30007
//                        silence must never recur).
//   5. conv-sync       — an enrollment says 'sent' but its thread is
//                        missing from Conversations entirely.
//
// WATCH + ALERT ONLY. No watcher sends messages, enrolls contacts, or
// changes drip settings, tags, or workflows. Ever.
//
// WIRING (reused, not duplicated):
//   * Flags live in the SAME Blobs store the watchdog uses:
//     'cc-notifications', key 'flags' -> {flags: []}. Same shape
//     (id/type/key/phone/name/market/preview/flaggedAt/status), same
//     200-entry cap, same dedupe + auto-resolve discipline.
//   * Phone push goes through the shared sender cc-push.js
//     (sendToAll, fail-soft, ~3s bound). Bell always (the flag);
//     phone push ONLY on a NEW flag, or on a WORSENING failure-rate
//     flag (see watcher 3). An already-open flag is never re-pushed.
//   * The watchdog's 'engine-stall' (5 min) is the escalation of
//     watcher 1's 'send-gap' (2 min): watcher 1 checks for an open
//     engine-stall flag first so the same episode is never
//     double-flagged. The watchdog still owns engine-stall; this
//     library never writes that type.
//   * ET clock / send-window helpers mirror cc-watchdog.js (duplicated,
//     not imported — the watchdog does the same vs the engine — so a
//     change to the engine's window rules must be mirrored here too.
//     The window/cap defaults below mirror cc-workflows-config.js;
//     live per-market values always come from the effective defs.)
//
// DATA SOURCES (all read-only here):
//   * 'cc-conversations' — index + thread records. A thread message:
//     {id, dir: 'in'|'out', at, status: 'queued'|'sent'|'delivered'|
//      'failed', body, via, replyTo, failureCode, failureReason}.
//     A thread also carries botLog: [{at, type, decision, messageId,
//     inbound}] — the bot hook's decision trail (see cc-bot-hook.js).
//   * 'cc-enrollments' — key 'index' {enrollments: {<phoneKey>:
//     {market, stage}}}, per-record {market, stage, sentAt, messageId,
//     lastError, dnd}, and 'counter-<YYYY-MM-DD>' {markets: {<id>: n}}
//     for today's sent count (the same counter the watchdog reads).
//   * 'cc-bot-retry-queue' — one key per queued inbound
//     {key, messageId, body, at, attempts}; '__heartbeat' is the
//     sweep's liveness key, never a retry entry.
//   * Effective workflow defs via cc-workflows-store.loadEffective
//     (guarded require; tests inject a provider instead).
//
// FAIL-SOFT: scanAll() never throws. A dead store skips that
// watcher's pass (recorded in the summary as a per-watcher error)
// and the other four still run. A failed push never breaks a scan.
'use strict';

const crypto = require('crypto');

let blobs = null;
try { blobs = require('@netlify/blobs'); } catch (e) { blobs = null; }

let wfStore = null;
try { wfStore = require('./cc-workflows-store'); } catch (e) { wfStore = null; }

let pushModule = null;
try { pushModule = require('./cc-push'); } catch (e) { pushModule = null; }

// Dec 18, 2026 (bell 183 / Omar / Samuel): shared flag-date and
// duplicate-merge rules from cc-bot-alerts. Guarded like the rest.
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

const CONV_STORE = 'cc-conversations';
const ENROLL_STORE = 'cc-enrollments';
const ENROLL_INDEX_KEY = 'index';
const NOTIF_STORE = 'cc-notifications';
const FLAGS_KEY = 'flags';
const RETRY_STORE = 'cc-bot-retry-queue';
const MAX_FLAGS = 200; // must match cc-watchdog.js

// ---- thresholds (documented here AND in the code comments below) ----
// 1. SEND_GAP_MINUTES = 2: the tick sends at most 1/market/min, so a
//    2-minute silence inside the window with a non-empty queue is 2
//    missed ticks. The watchdog's 5-min 'engine-stall' is the
//    escalation; this is the early warning. (Dec 1 stall: Troy was
//    already watching a dead queue at 8 min; 2 min catches it while
//    the phone call is still going.)
// 2. STALE_STATUS_GRACE_MINUTES = 5: the Telnyx webhook moves a sent
//    message queued -> sent/delivered/failed. Webhook + Blobs lag is
//    seconds, not minutes, so a message still 'queued' 5 min after
//    its record went 'sent' is stale status, not lag.
// 3. FAILURE thresholds: flag when a market's DAY failure rate
//    exceeds 10% (HighLevel's suspension-risk line) with at least 10
//    attempts (so 1 failure out of 2 sends never flags), OR when
//    >= 5 failures land in a rolling 30 minutes (a burst matters
//    even before the day rate crosses 10% — Dec 1 Carolina ran
//    21/93 = 23%, which trips BOTH conditions). Worsening push at
//    25% day rate (see watcher 3).
// 4. BOT_REPLY_WINDOW_MINUTES = 10: the webhook gives the bot hook
//    22s, the retry sweep drains 1/min and retries up to 3 times.
//    10 min is past every retry path — an inbound still undecided
//    after 10 min will never get a reply on its own. Bot hours are
//    8:00–21:00 ET: an inbound that arrives outside hours is due at
//    8:10 AM ET the next morning (10 min after the window opens).
// 5. CONV_SYNC: no grace period beyond the send itself — a thread
//    record is written by the same send that flips the enrollment
//    to 'sent', so a 'sent' enrollment with no thread at scan time
//    is already a sync gap. (Sampled: max 100 record reads/scan.)
const SEND_GAP_MINUTES = 2;
const STALE_STATUS_GRACE_MINUTES = 5;
const FAILURE_RATE_THRESHOLD = 0.10;
const FAILURE_MIN_ATTEMPTS = 10;
const FAILURE_BURST_COUNT = 5;
const FAILURE_BURST_WINDOW_MINUTES = 30;
const FAILURE_WORSENING_RATE = 0.25;
const BOT_REPLY_WINDOW_MINUTES = 10;
const BOT_HOURS = { start: '08:00', end: '21:00' };
const RECORD_PROBE_CAP = 100; // per-watcher record reads per scan
const DEFAULT_WINDOW = {
  days: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
  start: '11:00',
  end: '17:00',
};
const DEFAULT_DRIP_PER_DAY = 300;

// ---- injectable stores (tests) ----
const deps = {
  convStoreFactory: null,
  enrollStoreFactory: null,
  notifStoreFactory: null,
  retryStoreFactory: null,
  workflowsProvider: null, // tests only: () => ({list: [workflow defs]})
  pushNotify: null, // tests only: (payload, event) => Promise<result>
};

function makeStore(name, factory, event) {
  if (factory) return factory();
  if (!blobs) throw new Error('The @netlify/blobs module is not installed.');
  try {
    if (typeof blobs.connectLambda === 'function' && event) blobs.connectLambda(event);
  } catch (e) { /* best-effort */ }
  return blobs.getStore(name);
}
function convStore(event) { return makeStore(CONV_STORE, deps.convStoreFactory, event); }
function enrollStore(event) { return makeStore(ENROLL_STORE, deps.enrollStoreFactory, event); }
function notifStore(event) { return makeStore(NOTIF_STORE, deps.notifStoreFactory, event); }
function retryStore(event) { return makeStore(RETRY_STORE, deps.retryStoreFactory, event); }

async function readJson(s, key) {
  const v = await s.get(key, { type: 'json' });
  return v && typeof v === 'object' ? v : null;
}
async function readJsonSafe(s, key) {
  try { return await readJson(s, key); } catch (e) { return null; }
}
async function writeJson(s, key, obj) {
  await s.set(key, JSON.stringify(obj), { contentType: 'application/json' });
}
async function loadFlags(ns) {
  const rec = await readJson(ns, FLAGS_KEY);
  return rec && Array.isArray(rec.flags) ? rec.flags : [];
}
async function saveFlags(ns, flags) {
  await writeJson(ns, FLAGS_KEY, { flags });
}
function capFlags(flags) {
  if (flags.length <= MAX_FLAGS) return flags;
  const arr = flags.slice();
  const oldestIndex = (pred) => {
    let victim = -1; let victimAt = Infinity;
    for (let i = 0; i < arr.length; i++) {
      if (!pred(arr[i])) continue;
      const at = typeof arr[i].flaggedAt === 'number' ? arr[i].flaggedAt : 0;
      if (at < victimAt) { victimAt = at; victim = i; }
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

// ---- ET helpers (mirror cc-watchdog.js) ----
function etDateString(ts) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date(ts));
}
function etParts(ts) {
  const parts = {};
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York', weekday: 'short',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  });
  for (const p of fmt.formatToParts(new Date(ts))) parts[p.type] = p.value;
  return {
    weekday: parts.weekday,
    hour: parseInt(parts.hour, 10) % 24,
    minute: parseInt(parts.minute, 10),
  };
}
// UTC ms of an ET wall-clock time on an ET calendar date
// ('2026-12-01', 8, 10). Resolves the offset by iteration so DST
// is handled, not assumed.
function etWallToUtcMs(etDateStr, hour, minute) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(etDateStr || '');
  if (!m) return null;
  const y = Number(m[1]); const mo = Number(m[2]) - 1; const d = Number(m[3]);
  let guess = Date.UTC(y, mo, d, hour, minute);
  for (let i = 0; i < 3; i++) {
    const fmt = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/New_York', hourCycle: 'h23',
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    });
    const parts = {};
    for (const p of fmt.formatToParts(new Date(guess))) parts[p.type] = p.value;
    const asUtc = Date.UTC(
      Number(parts.year), Number(parts.month) - 1, Number(parts.day),
      Number(parts.hour) % 24, Number(parts.minute), Number(parts.second)
    );
    const offset = asUtc - guess;
    const next = Date.UTC(y, mo, d, hour, minute) - offset;
    if (next === guess) return next;
    guess = next;
  }
  return guess;
}
function addEtDays(etDateStr, n) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(etDateStr || '');
  if (!m) return null;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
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
function windowOpenMinutes(window, ts) {
  const w = window && typeof window === 'object' ? window : DEFAULT_WINDOW;
  const [sh, sm] = String(w.start || DEFAULT_WINDOW.start).split(':').map(Number);
  const p = etParts(ts);
  return p.hour * 60 + p.minute - (sh * 60 + (sm || 0));
}
function botHoursOpen(ts) {
  const p = etParts(ts);
  const mins = p.hour * 60 + p.minute;
  const [sh, sm] = BOT_HOURS.start.split(':').map(Number);
  const [eh, em] = BOT_HOURS.end.split(':').map(Number);
  return mins >= sh * 60 + sm && mins < eh * 60 + em;
}
// When is an inbound's bot reply DUE? In-hours: 10 min after it
// arrived. Out-of-hours: 8:10 AM ET the next morning (10 min after
// the 8:00 AM window opens) — an overnight seller is owed a reply
// at open, not silence until someone notices.
function botReplyDueAt(inboundAt) {
  if (botHoursOpen(inboundAt)) return inboundAt + BOT_REPLY_WINDOW_MINUTES * 60000;
  const todayStr = etDateString(inboundAt);
  const p = etParts(inboundAt);
  const [sh] = BOT_HOURS.start.split(':').map(Number);
  // Before 8 AM today the due time is today 8:10 AM; after 9 PM it
  // is tomorrow 8:10 AM.
  const day = p.hour < sh ? todayStr : addEtDays(todayStr, 1);
  const due = etWallToUtcMs(day, sh, BOT_REPLY_WINDOW_MINUTES);
  return due == null ? inboundAt + BOT_REPLY_WINDOW_MINUTES * 60000 : due;
}
function marketLabel(w) {
  const name = String((w && w.name) || (w && w.id) || 'market');
  return name.replace(/ sms$/i, '').trim() || 'market';
}
function previewText(text, max) {
  const s = String(text == null ? '' : text).trim().replace(/\s+/g, ' ');
  if (!s || s.length <= max) return s;
  const cut = s.slice(0, max);
  const lastSpace = cut.lastIndexOf(' ');
  const head = lastSpace > max / 2 ? cut.slice(0, lastSpace) : cut;
  return head + '…';
}
function digitsOf(v) { return String(v || '').replace(/\D/g, ''); }

// ---- conversations ----
// Same index shape the watchdog reads: key 'index' ->
// {threads: {<key>: summary}} (array shape tolerated). Full thread
// records are loaded per key; a summary carrying messages is used
// as-is when no record loads.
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
  const indexKeys = new Set(entries.map((e) => e.key).filter(Boolean));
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
    return null;
  });
  return { threads: loaded.filter(Boolean), indexKeys };
}
// Latest TEXT message (call-history / note / suggestion bubbles are
// not seller texts — same rule as the watchdog's unanswered pass).
function latestTextMessage(thread) {
  const msgs = Array.isArray(thread.messages) ? thread.messages : [];
  for (let i = msgs.length - 1; i >= 0; i--) {
    const m = msgs[i];
    if (m && m.kind !== 'call' && m.kind !== 'note' && m.kind !== 'suggestion') return m;
  }
  return null;
}

// ---- push (shared cc-push sender; bell is the flag, this is the buzz) ----
function buildWatchPayload(input) {
  const r = input || {};
  return {
    title: String(r.title || 'Command Center alert'),
    body: previewText(r.body || '', 200),
    icon: '/assets/icons/icon-192.png',
    badge: '/assets/icons/icon-192.png',
    tag: 'cc-watch-' + String(r.type || 'alert') + '-' + String(r.tagKey || 'all'),
    url: String(r.url || '/index.html'),
    type: 'watch-' + String(r.type || 'alert'),
    market: r.market || '',
    at: r.at || Date.now(),
  };
}
async function pushWatch(payload, event) {
  try {
    const notify = deps.pushNotify ||
      (pushModule && typeof pushModule.sendToAll === 'function'
        ? (p, ev) => pushModule.sendToAll(p, ev, { ttl: 120, urgency: 'high' })
        : null);
    if (!notify) return { pushed: false, reason: 'no-push' };
    const res = await notify(buildWatchPayload(payload), event);
    return { pushed: true, result: res || null };
  } catch (e) {
    // Fail-soft: a dead push never breaks the scan or the flag.
    return { pushed: false, error: String((e && e.message) || e) };
  }
}

// New flag + one phone push. Returns the flag (or null when an open
// flag already covers this condition — dedupe, no repeat push).
async function raiseFlag(flags, flag, pushInput, event) {
  flags.push(flag);
  const res = await pushWatch(pushInput, event);
  return { flag, push: res };
}

// ---- watcher 1: send-gap (early warning, 2 min) ----
// Condition per published market: window open >= 2 min, queue
// non-empty, under the daily cap, and no send in the last 2 min
// (last send = newest outbound message `at` across that market's
// threads — same source the watchdog's engine-stall pass uses).
// Skipped when an open 'engine-stall' flag already covers the same
// market: that is the same episode, escalated — never double-flag.
// Auto-resolve: a send lands after the flag, the queue drains, or
// the window closes (after 5 PM no send can land, so the episode
// is over — same close-out as the watchdog's stall flags).
async function watchSendGap(ctx) {
  const { now, threads, enrollments, counter, workflows, flags, event } = ctx;
  const out = { checked: 0, flagged: 0, resolved: 0, skippedStallOpen: 0 };
  if (!workflows || !Array.isArray(workflows.list)) return out;
  const lastOut = {};
  for (const t of threads) {
    const m = t.market || '';
    if (!m) continue;
    for (const m2 of Array.isArray(t.messages) ? t.messages : []) {
      if (m2 && m2.dir === 'out' && typeof m2.at === 'number') {
        if (lastOut[m] == null || m2.at > lastOut[m]) lastOut[m] = m2.at;
      }
    }
  }
  const queuedByMarket = {};
  for (const e of Object.values(enrollments || {})) {
    if (e && e.stage === 'queued' && e.market) {
      queuedByMarket[e.market] = (queuedByMarket[e.market] || 0) + 1;
    }
  }
  const sentToday = (counter && counter.markets && typeof counter.markets === 'object')
    ? counter.markets : {};
  const gapMs = SEND_GAP_MINUTES * 60000;
  // Auto-resolve open/dismissed send-gap flags (same close-out as
  // the watchdog's engine-stall: send landed / queue drained /
  // window closed).
  for (const f of flags) {
    if (f.type !== 'send-gap' || (f.status !== 'open' && f.status !== 'dismissed')) continue;
    const lastSend = lastOut[f.market];
    const q = queuedByMarket[f.market] || 0;
    const sendLanded = lastSend != null && typeof f.flaggedAt === 'number' && lastSend > f.flaggedAt;
    if (sendLanded || q === 0) {
      f.status = 'resolved'; f.resolvedAt = now;
      f.resolvedReason = q === 0 && !sendLanded ? 'queue-drained' : 'send-landed';
      out.resolved += 1; continue;
    }
    const wf = workflows.list.find((w) => w && w.id === f.market);
    const win = wf && wf.window && typeof wf.window === 'object' ? wf.window : DEFAULT_WINDOW;
    if (!wf || wf.status === 'draft' || !windowOpen(win, now)) {
      f.status = 'resolved'; f.resolvedAt = now; f.resolvedReason = 'window-closed';
      out.resolved += 1;
    }
  }
  for (const w of workflows.list) {
    if (!w || !w.id) continue;
    if (w.status === 'draft') continue;
    const win = w.window && typeof w.window === 'object' ? w.window : DEFAULT_WINDOW;
    if (!windowOpen(win, now)) continue;
    out.checked += 1;
    const waiting = queuedByMarket[w.id] || 0;
    if (!waiting) continue;
    const cap = typeof w.dripPerDay === 'number' ? w.dripPerDay : DEFAULT_DRIP_PER_DAY;
    if ((sentToday[w.id] || 0) >= cap) continue;
    const lastSend = lastOut[w.id] != null ? lastOut[w.id] : null;
    if (lastSend != null && now - lastSend < gapMs) continue;
    if (lastSend == null && windowOpenMinutes(win, now) < SEND_GAP_MINUTES) continue;
    // Same episode already escalated to the watchdog's engine-stall:
    // do not double-flag. The stall flag is the louder alert now.
    if (flags.some((f) => f.type === 'engine-stall' && f.market === w.id && f.status === 'open')) {
      out.skippedStallOpen += 1; continue;
    }
    // Same-episode dedupe: an open/dismissed send-gap flag whose
    // episode started after the last send is still this episode.
    const dup = flags.some((f) =>
      f.type === 'send-gap' && f.market === w.id &&
      (f.status === 'open' || f.status === 'dismissed') &&
      (lastSend == null ? f.lastSendAt == null
        : typeof f.flaggedAt === 'number' && f.flaggedAt > lastSend));
    if (dup) continue;
    const label = marketLabel(w);
    const ageMin = lastSend == null ? null : Math.floor((now - lastSend) / 60000);
    const preview = ageMin == null
      ? label + ': no message yet in this window, ' + waiting + ' waiting'
      : label + ': no message in ' + ageMin + ' minutes, ' + waiting + ' waiting';
    const flag = {
      id: crypto.randomUUID(), type: 'send-gap',
      key: 'send-gap:' + w.id, phone: '', name: label + ' sends quiet',
      market: w.id, waiting, lastSendAt: lastSend,
      preview, flaggedAt: now, status: 'open',
    };
    await raiseFlag(flags, flag, {
      type: 'send-gap', tagKey: w.id, market: w.id, at: now,
      title: 'Sends quiet — ' + label,
      body: preview + '. Tap to open the dashboard.',
      url: '/index.html',
    }, event);
    out.flagged += 1;
  }
  return out;
}

// ---- watcher 2: stale-status (record 'sent', thread still 'Queued') ----
// For each enrollment whose RECORD says stage 'sent' (with sentAt +
// messageId — proof a send went out), the thread's matching outbound
// must have moved past 'queued' within the 5-min grace. If it is
// still 'queued' past grace, the status view is lying — the Dec 1
// Kevin Johnson bug — and the flag names the record + thread + the
// message id so the fix agent can find it. Sampled to 100 record
// reads per scan so a 1,000-deep market never costs 1,000 reads.
// Auto-resolve: the message advances (sent/delivered/failed), the
// record stage moves on, or the thread/message disappears.
async function watchStaleStatus(ctx) {
  const { now, threads, enrollments, flags, event, es } = ctx;
  const out = { checked: 0, flagged: 0, resolved: 0 };
  const byKey = new Map();
  for (const t of threads) if (t && t.key) byKey.set(t.key, t);
  const graceMs = STALE_STATUS_GRACE_MINUTES * 60000;
  // Auto-resolve: re-check each open stale-status flag against the
  // live thread (threads were loaded fresh this scan).
  for (const f of flags) {
    if (f.type !== 'stale-status' || f.status !== 'open') continue;
    const t = byKey.get(f.key);
    const rec = null; // record re-read is the creation pass's job
    void rec;
    if (!t) continue; // thread gone entirely is watcher 5's job
    const msgs = Array.isArray(t.messages) ? t.messages : [];
    const m = msgs.find((x) => x && x.id && f.messageId && String(x.id) === String(f.messageId))
      || msgs.filter((x) => x && x.dir === 'out').sort((a, b) => (b.at || 0) - (a.at || 0))[0];
    if (!m || m.status !== 'queued') {
      f.status = 'resolved'; f.resolvedAt = now;
      f.resolvedReason = !m ? 'message-gone' : 'status-advanced';
      out.resolved += 1;
    }
  }
  // Creation: sample the index's 'sent' entries, read each record.
  const sentKeys = Object.keys(enrollments || {})
    .filter((k) => enrollments[k] && enrollments[k].stage === 'sent')
    .slice(0, RECORD_PROBE_CAP);
  // Credit diet: the 100 probe reads in one parallel pool, not 100
  // sequential round-trips; the loop below keeps the same order.
  const probeRecs = await pmapDiet(sentKeys, 60, (k) => readJsonSafe(es, k));
  for (let pi = 0; pi < sentKeys.length; pi++) {
    const k = sentKeys[pi];
    const rec = probeRecs[pi];
    if (!rec || rec.stage !== 'sent') continue;
    if (rec.sentAt == null || !rec.messageId) continue; // no send proof
    if (now - rec.sentAt < graceMs) continue; // webhook lag grace
    out.checked += 1;
    const t = byKey.get(k);
    if (!t) continue; // missing thread is watcher 5, not this one
    const msgs = Array.isArray(t.messages) ? t.messages : [];
    const m = msgs.find((x) => x && x.id && String(x.id) === String(rec.messageId))
      || msgs.filter((x) => x && x.dir === 'out' && typeof x.at === 'number' && x.at >= rec.sentAt - 60000)
        .sort((a, b) => (a.at || 0) - (b.at || 0))[0];
    if (!m || m.status !== 'queued') continue;
    if (flags.some((f) => f.type === 'stale-status' && f.key === k && (f.status === 'open' || f.status === 'dismissed') &&
      f.messageId === String(rec.messageId))) continue;
    const name = t.name || rec.name || '';
    const flag = {
      id: crypto.randomUUID(), type: 'stale-status',
      key: k, phone: t.phone || rec.phone || '', name,
      market: t.market || rec.market || '', messageId: String(rec.messageId),
      sentAt: rec.sentAt, threadStatus: 'queued',
      preview: previewText(
        (name ? name + ': ' : '') + 'first text went out but still shows Queued ' +
        Math.floor((now - rec.sentAt) / 60000) + ' min later (msg ' +
        String(rec.messageId).slice(-8) + ')', 200),
      eventAt: rec.sentAt, flaggedAt: now, status: 'open',
    };
    await raiseFlag(flags, flag, {
      type: 'stale-status', tagKey: k, market: flag.market, at: now,
      title: 'Status stuck on Queued — ' + (name || flag.phone),
      body: flag.preview + ' Tap to open the conversation.',
      url: '/conversations.html?thread=' + encodeURIComponent(k),
    }, event);
    out.flagged += 1;
  }
  return out;
}

// ---- watcher 3: failure-rate ----
// Per market, today's outbound messages (ET date == today):
// attempts = sent/delivered + failed + queued; rate = failed /
// attempts. FLAG when (attempts >= 10 AND rate > 10%) OR >= 5
// failures in the last 30 min. The flag carries the day rate, the
// counts, and the top Telnyx error codes (failureCode, or the
// leading 5-digit code parsed out of failureReason — the same parse
// cc-conversations-api.js does on read). One open flag per market
// per day (key 'failure-rate:<market>:<YYYY-MM-DD>'). Auto-resolve
// when the day rate falls back to <= 10% AND the 30-min burst is
// under 5 — a carrier blip that clears is not a standing alert.
// WORSENING push: if an open flag's day rate crosses 25% and no
// worsening push has gone out for it yet, push once more (flag
// field worsenedPushed) — Troy needs to know it got worse, not
// just that it started.
function failureCodeOf(m) {
  if (m && typeof m.failureCode === 'string' && /^\d{5}$/.test(m.failureCode.trim())) {
    return m.failureCode.trim();
  }
  const mm = /(\d{5})\s*[:\-]/.exec(String((m && m.failureReason) || ''));
  return mm ? mm[1] : 'unknown';
}
async function watchFailureRate(ctx) {
  const { now, threads, flags, event } = ctx;
  const out = { checked: 0, flagged: 0, resolved: 0, worsened: 0 };
  const todayStr = etDateString(now);
  const burstMs = FAILURE_BURST_WINDOW_MINUTES * 60000;
  const perMarket = {};
  for (const t of threads) {
    const mkt = t.market || '';
    if (!mkt) continue;
    for (const m of Array.isArray(t.messages) ? t.messages : []) {
      if (!m || m.dir !== 'out' || typeof m.at !== 'number') continue;
      if (etDateString(m.at) !== todayStr) continue;
      const b = perMarket[mkt] || (perMarket[mkt] = {
        sent: 0, failed: 0, queued: 0, codes: {}, burst: 0,
      });
      if (m.status === 'failed') {
        b.failed += 1;
        const code = failureCodeOf(m);
        b.codes[code] = (b.codes[code] || 0) + 1;
        if (now - m.at <= burstMs) b.burst += 1;
      } else if (m.status === 'sent' || m.status === 'delivered') {
        b.sent += 1;
      } else if (m.status === 'queued') {
        b.queued += 1;
      }
    }
  }
  for (const [mkt, b] of Object.entries(perMarket)) {
    out.checked += 1;
    const attempts = b.sent + b.failed + b.queued;
    const rate = attempts ? b.failed / attempts : 0;
    const tripped = (attempts >= FAILURE_MIN_ATTEMPTS && rate > FAILURE_RATE_THRESHOLD)
      || b.burst >= FAILURE_BURST_COUNT;
    const dayKey = 'failure-rate:' + mkt + ':' + todayStr;
    const open = flags.find((f) => f.type === 'failure-rate' && f.key === dayKey && f.status === 'open');
    if (!tripped) {
      if (open) {
        open.status = 'resolved'; open.resolvedAt = now; open.resolvedReason = 'rate-recovered';
        out.resolved += 1;
      }
      continue;
    }
    const topCodes = Object.entries(b.codes)
      .sort((a, c) => c[1] - a[1]).slice(0, 3)
      .map(([code, n]) => code + '×' + n);
    if (open) {
      // Refresh the numbers on the open flag; push once more only
      // on the worsening crossing (25%).
      open.rate = rate; open.failed = b.failed; open.attempts = attempts;
      open.burst30 = b.burst; open.topCodes = topCodes;
      open.preview = previewText(
        mkt + ': ' + b.failed + ' of ' + attempts + ' texts failed today (' +
        Math.round(rate * 100) + '%)' + (topCodes.length ? ' — ' + topCodes.join(', ') : ''),
        200);
      if (rate >= FAILURE_WORSENING_RATE && !open.worsenedPushed) {
        open.worsenedPushed = true;
        await pushWatch({
          type: 'failure-rate', tagKey: mkt, market: mkt, at: now,
          title: 'Failures getting worse — ' + mkt,
          body: open.preview + ' Tap to open the dashboard.',
          url: '/index.html',
        }, event);
        out.worsened += 1;
      }
      continue;
    }
    // Same-day dismissed flag: a dismissal means "I saw it" — a
    // still-tripped rate re-flags only as a NEW episode, which for a
    // day-rate flag means tomorrow. (A burst that re-trips after a
    // dismissal within the same day is covered by the worsening
    // path on the next open flag; do not spam the bell.)
    if (flags.some((f) => f.type === 'failure-rate' && f.key === dayKey && f.status === 'dismissed')) {
      continue;
    }
    const flag = {
      id: crypto.randomUUID(), type: 'failure-rate',
      key: dayKey, phone: '', name: mkt + ' delivery failures',
      market: mkt, rate, failed: b.failed, attempts, burst30: b.burst,
      topCodes,
      preview: previewText(
        mkt + ': ' + b.failed + ' of ' + attempts + ' texts failed today (' +
        Math.round(rate * 100) + '%)' + (topCodes.length ? ' — ' + topCodes.join(', ') : ''),
        200),
      flaggedAt: now, status: 'open',
    };
    await raiseFlag(flags, flag, {
      type: 'failure-rate', tagKey: mkt, market: mkt, at: now,
      title: 'Delivery failures spiking — ' + mkt,
      body: flag.preview + ' Tap to open the dashboard.',
      url: '/index.html',
    }, event);
    out.flagged += 1;
  }
  return out;
}

// ---- watcher 4: bot-silence ----
// "Silence" is defined precisely here (Nov 20 30007 must never
// recur, and the Nov 30 deep fix must be watched, not assumed):
// an inbound TEXT whose reply is DUE (see botReplyDueAt: 10 min
// after arrival in-hours, 8:10 AM ET next morning out-of-hours)
// and which has NO bot decision AND NO outbound reply after it.
// A bot DECISION is a botLog entry of type bot-local / bot-actions /
// bot-skipped / opt-out-seal linked to this message (by messageId,
// or by matching body within 30 min — the hook's own dedupe rule),
// OR an outbound message with via 'bot' and replyTo == this
// message's id. bot-error / bot-missed / bot-retry-exhausted are
// ERROR trails, not decisions — they do NOT count (that is the
// silence). Any outbound after the inbound (human or bot) counts
// as answered. Suppressed threads (thread.dnd or enrollment dnd)
// are skipped — the bot is correctly silent there. A retry-queue
// entry for this message younger than 15 min with attempts < 3
// means the retry path is still working — skip until it ages out.
// One flag per inbound (dedupe on thread key + inbound id).
const BOT_DECISION_TYPES = ['bot-local', 'bot-actions', 'bot-skipped', 'opt-out-seal'];
function hasBotDecision(thread, msg) {
  const log = Array.isArray(thread.botLog) ? thread.botLog : [];
  for (const e of log) {
    if (!e || BOT_DECISION_TYPES.indexOf(e.type) === -1) continue;
    if (msg.id && e.messageId && String(e.messageId) === String(msg.id)) return true;
    if (msg.body && e.inbound && String(e.inbound) === String(msg.body) &&
      Math.abs((e.at || 0) - (msg.at || 0)) <= 30 * 60000) return true;
  }
  const msgs = Array.isArray(thread.messages) ? thread.messages : [];
  for (const m of msgs) {
    if (m && m.dir === 'out' && m.via === 'bot' && msg.id && m.replyTo &&
      String(m.replyTo) === String(msg.id)) return true;
  }
  return false;
}
async function watchBotSilence(ctx) {
  const { now, threads, enrollments, flags, event, es } = ctx;
  const out = { checked: 0, flagged: 0, resolved: 0, skippedRetryPending: 0 };
  // Retry queue: keys are thread keys; entries carry messageId.
  let retryByThread = {};
  try {
    const qs = retryStore(event);
    let keys = [];
    if (qs && typeof qs.list === 'function') {
      const res = await qs.list();
      const list = (res && (res.blobs || res.keys)) || [];
      keys = list.map((b) => (typeof b === 'string' ? b : (b && b.key))).filter(Boolean);
    }
    await pmapDiet(keys, 60, async (k) => {
      if (String(k).startsWith('__')) return; // liveness key
      let entry = null;
      try {
        const raw = await qs.get(k, { type: 'json' });
        entry = raw && typeof raw === 'object' ? raw : null;
        if (!entry) {
          const txt = await qs.get(k);
          try { entry = JSON.parse(txt); } catch (e) { entry = null; }
        }
      } catch (e) { entry = null; }
      if (entry) {
        (retryByThread[k] || (retryByThread[k] = [])).push(entry);
      }
    });
  } catch (e) {
    retryByThread = {}; // dead retry store: judge on botLog alone
  }
  // Auto-resolve: an open bot-silence flag whose inbound now has a
  // decision or an outbound reply after it.
  const byKey = new Map();
  for (const t of threads) if (t && t.key) byKey.set(t.key, t);
  for (const f of flags) {
    if (f.type !== 'bot-silence' || f.status !== 'open') continue;
    const t = byKey.get(f.key);
    if (!t) continue;
    const msgs = Array.isArray(t.messages) ? t.messages : [];
    const inbound = msgs.find((m) => m && m.id && f.inboundId && String(m.id) === String(f.inboundId));
    // Dec 18: baseline is the event date even when the inbound id
    // no longer matches a stored message, and a since-sealed thread
    // (absurd-price/opt-out DND) resolves — correct silence is not
    // an open alert (Wesley/Healal/Jordan price flags).
    const baseline = inbound ? inbound.at : flagEventAt(f);
    const answered = baseline > 0 && msgs.some((m) => m && m.dir === 'out' && typeof m.at === 'number' && m.at > baseline);
    let sealed = t.dnd === true;
    if (!sealed && es && t.key) {
      const rec = await readJsonSafe(es, t.key);
      const tags = (rec && Array.isArray(rec.tags) ? rec.tags : []).map((x) => String(x).toLowerCase());
      if (rec && (rec.dnd === true || tags.includes('dnc') || tags.includes('absurd-price'))) sealed = true;
    }
    if (answered || sealed || (inbound && hasBotDecision(t, inbound))) {
      f.status = 'resolved'; f.resolvedAt = now;
      f.resolvedReason = sealed && !answered ? 'sealed' : 'replied';
      out.resolved += 1;
    }
  }
  // Credit diet: suppression records for inbound-last threads in one
  // parallel pool, not a sequential read per seller inside the loop.
  const enrByKey = {};
  if (es) {
    const inboundKeys = threads.filter((t) => { const l = latestTextMessage(t); return t.key && l && l.dir === 'in'; }).map((t) => t.key);
    const recs = await pmapDiet(inboundKeys, 60, (k) => readJsonSafe(es, k));
    inboundKeys.forEach((k, i) => { enrByKey[k] = recs[i]; });
  }
  for (const t of threads) {
    const msgs = Array.isArray(t.messages) ? t.messages : [];
    if (!msgs.length) continue;
    const last = latestTextMessage(t);
    if (!last || last.dir !== 'in') continue;
    if (typeof last.at !== 'number') continue;
    out.checked += 1;
    if (now < botReplyDueAt(last.at)) continue; // not due yet
    // Suppressed: the bot is correctly silent on a DND/sealed thread.
    let suppressed = t.dnd === true;
    if (!suppressed && es && t.key) {
      const rec = enrByKey[t.key];
      if (rec && rec.dnd === true) suppressed = true;
    }
    if (suppressed) continue;
    if (hasBotDecision(t, last)) continue;
    if (msgs.some((m) => m && m.dir === 'out' && typeof m.at === 'number' && m.at > last.at)) continue;
    // Retry path still working on this inbound?
    const pending = (retryByThread[t.key] || []).some((e) =>
      e && e.messageId && last.id && String(e.messageId) === String(last.id) &&
      (e.attempts || 0) < 3 && (now - (e.at || 0)) < 15 * 60000);
    if (pending) { out.skippedRetryPending += 1; continue; }
    // One open bot-silence flag per contact (Dec 18): refresh the
    // existing flag to the newest unanswered inbound, never stack.
    // Dec 28 alerts regenerating: dismissed = Troy saw it. Same
    // inbound must never re-flag (open-only dedupe recreated it
    // every scan after Mark-all-read); a NEWER inbound still can.
    if (flags.some((f) => f.type === 'bot-silence' && f.key === t.key &&
      f.status === 'dismissed' && f.inboundId && last.id &&
      String(f.inboundId) === String(last.id))) continue;
    const openSilence = flags.find((f) => f.type === 'bot-silence' && f.key === t.key && f.status === 'open');
    if (openSilence) {
      if (openSilence.inboundId !== last.id) {
        openSilence.inboundId = last.id;
        openSilence.inboundAt = last.at;
        openSilence.eventAt = last.at;
        openSilence.updatedAt = now;
      }
      continue;
    }
    const ageMin = Math.floor((now - last.at) / 60000);
    const flag = {
      id: crypto.randomUUID(), type: 'bot-silence',
      key: t.key, phone: t.phone || '', name: t.name || '',
      market: t.market || '', inboundId: last.id, inboundAt: last.at,
      preview: previewText(
        (t.name ? t.name + ': ' : '') + 'seller text got no bot reply in ' +
        ageMin + ' min — "' + String(last.body || '').slice(0, 60) + '"', 200),
      dir: 'in', eventAt: last.at, flaggedAt: now, status: 'open',
    };
    await raiseFlag(flags, flag, {
      type: 'bot-silence', tagKey: t.key, market: flag.market, at: now,
      title: 'Bot silent — ' + (t.name || t.phone || 'seller'),
      body: flag.preview + ' Tap to open the conversation.',
      url: '/conversations.html?thread=' + encodeURIComponent(t.key),
    }, event);
    out.flagged += 1;
  }
  return out;
}

// ---- watcher 5: conv-sync (enrollment 'sent', thread missing) ----
// The send that flips an enrollment to 'sent' writes the thread
// record in the same step, so a 'sent' enrollment with NO thread
// record (and no index entry) at scan time is a sync gap — the
// Dec 1 Kevin Johnson case (Contacts stage 'sent', no thread in
// Conversations search). Also flags a thread record that exists
// but carries zero messages despite a sentAt. Sampled to 100
// record reads per scan. Auto-resolve when the thread appears
// (with messages).
async function watchConvSync(ctx) {
  const { now, threads, enrollments, flags, event, cs, indexKeys } = ctx;
  const out = { checked: 0, flagged: 0, resolved: 0 };
  const byKey = new Map();
  for (const t of threads) if (t && t.key) byKey.set(t.key, t);
  for (const f of flags) {
    if (f.type !== 'conv-sync-missing' || f.status !== 'open') continue;
    const t = byKey.get(f.key);
    if (t && Array.isArray(t.messages) && t.messages.length) {
      f.status = 'resolved'; f.resolvedAt = now; f.resolvedReason = 'thread-appeared';
      out.resolved += 1;
    }
  }
  const sentKeys = Object.keys(enrollments || {})
    .filter((k) => enrollments[k] && enrollments[k].stage === 'sent')
    .slice(0, RECORD_PROBE_CAP);
  for (const k of sentKeys) {
    out.checked += 1;
    const t = byKey.get(k);
    if (t && Array.isArray(t.messages) && t.messages.length) continue;
    // Thread record may exist without an index entry (or vice
    // versa) — a direct record read decides before flagging.
    let rec = t || null;
    if (!rec) {
      try { rec = await readJsonSafe(cs, k); } catch (e) { rec = null; }
    }
    if (rec && Array.isArray(rec.messages) && rec.messages.length) continue;
    if (flags.some((f) => f.type === 'conv-sync-missing' && f.key === k && (f.status === 'open' || f.status === 'dismissed'))) continue;
    const enr = enrollments[k] || {};
    const flag = {
      id: crypto.randomUUID(), type: 'conv-sync-missing',
      key: k, phone: (rec && rec.phone) || '', name: (rec && rec.name) || '',
      market: enr.market || (rec && rec.market) || '',
      preview: previewText(
        'Contact shows sent but no conversation thread exists for this seller — check Conversations sync',
        200),
      eventAt: now, flaggedAt: now, status: 'open',
    };
    await raiseFlag(flags, flag, {
      type: 'conv-sync-missing', tagKey: k, market: flag.market, at: now,
      title: 'Conversation missing — sent contact has no thread',
      body: flag.preview + ' Tap to open the dashboard.',
      url: '/index.html',
    }, event);
    out.flagged += 1;
  }
  void indexKeys;
  return out;
}

// ---- core scan: all five watchers, each fail-soft ----
async function scanAll(opts, event) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const now = typeof o.now === 'number' ? o.now : Date.now();
  const summary = {
    ok: true, now,
    flagged: 0, resolved: 0, open: 0,
    watchers: {},
    errors: [],
  };
  let cs = null; let es = null; let ns = null;
  try { cs = convStore(event); } catch (e) {
    summary.errors.push('conversations-store: ' + String((e && e.message) || e));
  }
  try { es = enrollStore(event); } catch (e) {
    summary.errors.push('enrollments-store: ' + String((e && e.message) || e));
  }
  try { ns = notifStore(event); } catch (e) {
    summary.errors.push('notifications-store: ' + String((e && e.message) || e));
  }
  if (!cs || !ns) {
    // Without conversations or the flag store there is nothing to
    // watch and nowhere to write — report it, do not throw.
    summary.ok = false;
    summary.errors.push('scan-aborted: conversations or notifications store unavailable');
    return summary;
  }
  let enrollments = {}; let counter = {};
  if (es) {
    try {
      const idxRec = await readJsonSafe(es, ENROLL_INDEX_KEY);
      enrollments = (idxRec && idxRec.enrollments) || {};
      counter = (await readJsonSafe(es, 'counter-' + etDateString(now))) || {};
    } catch (e) {
      summary.errors.push('enrollments-read: ' + String((e && e.message) || e));
    }
  } else {
    summary.errors.push('enrollments-store: unavailable (send-gap / stale-status / conv-sync degraded)');
  }
  let workflows = null;
  try {
    workflows = deps.workflowsProvider
      ? await deps.workflowsProvider(event)
      : wfStore
        ? await wfStore.loadEffective(event)
        : null;
  } catch (e) {
    summary.errors.push('workflows: ' + String((e && e.message) || e));
    workflows = null;
  }
  let flags = [];
  try { flags = await loadFlags(ns); } catch (e) {
    summary.errors.push('load-flags: ' + String((e && e.message) || e));
    flags = [];
  }
  // Credit diet: enrollments/flags load first so the thread scan
  // can name every thread a watcher may touch (flag keys/phones +
  // the stale-status/conv-sync sent probe) and skip old read
  // outbound-last history. See selectThreadEntries.
  let threads = []; let indexKeys = new Set();
  try {
    const extra = [];
    for (const f of flags) {
      if (f && f.key) extra.push(String(f.key));
      if (f && f.phone) extra.push(String(f.phone).replace(/\D/g, ''));
    }
    extra.push(...Object.keys(enrollments || {})
      .filter((k) => enrollments[k] && enrollments[k].stage === 'sent')
      .slice(0, RECORD_PROBE_CAP));
    const loaded = await loadThreads(cs, now, extra);
    threads = loaded.threads; indexKeys = loaded.indexKeys;
  } catch (e) {
    summary.ok = false;
    summary.errors.push('load-threads: ' + String((e && e.message) || e));
    return summary;
  }
  const flagsBefore = JSON.stringify(flags);
  // Dec 18: collapse duplicate open flags (same contact+type)
  // before the watchers judge them — drains the stacked bell.
  // flagsBefore was snapshotted above, so the merge drain still
  // counts as a change for the unchanged-bell guard below.
  if (botAlerts && botAlerts.mergeDuplicateOpenFlags) {
    summary.resolved += botAlerts.mergeDuplicateOpenFlags(flags, now);
  }
  const ctx = { now, threads, indexKeys, enrollments, counter, workflows, flags, event, cs, es };
  const runners = [
    ['sendGap', watchSendGap],
    ['staleStatus', watchStaleStatus],
    ['failureRate', watchFailureRate],
    ['botSilence', watchBotSilence],
    ['convSync', watchConvSync],
  ];
  for (const [name, fn] of runners) {
    try {
      const r = await fn(ctx);
      summary.watchers[name] = r;
      summary.flagged += r.flagged || 0;
      summary.resolved += r.resolved || 0;
    } catch (e) {
      // Fail-soft: one watcher's error never throws the tick.
      summary.watchers[name] = { error: String((e && e.message) || e) };
      summary.errors.push(name + ': ' + String((e && e.message) || e));
    }
  }
  flags = capFlags(flags);
  try {
    // Credit diet: an unchanged bell is not rewritten every minute
    // (also one less chance to clobber a concurrent writer).
    if (JSON.stringify(flags) !== flagsBefore) await saveFlags(ns, flags);
  } catch (e) {
    summary.ok = false;
    summary.errors.push('save-flags: ' + String((e && e.message) || e));
  }
  summary.open = flags.filter((f) => f.status === 'open').length;
  return summary;
}

module.exports = {
  scanAll,
  SEND_GAP_MINUTES,
  STALE_STATUS_GRACE_MINUTES,
  FAILURE_RATE_THRESHOLD,
  FAILURE_MIN_ATTEMPTS,
  FAILURE_BURST_COUNT,
  FAILURE_BURST_WINDOW_MINUTES,
  FAILURE_WORSENING_RATE,
  BOT_REPLY_WINDOW_MINUTES,
  BOT_HOURS,
  RECORD_PROBE_CAP,
  buildWatchPayload,
};

// Test hooks (not part of the deployed surface).
module.exports._test = {
  capFlags,
  previewText,
  botReplyDueAt,
  etWallToUtcMs,
  etDateString,
  hasBotDecision,
  selectThreadEntries,
  loadThreads,
  clearThreadCache() { threadEtagCache.clear(); },
  failureCodeOf,
  setStores(stores) {
    deps.convStoreFactory = stores && stores.conversations ? () => stores.conversations : null;
    deps.enrollStoreFactory = stores && stores.enrollments ? () => stores.enrollments : null;
    deps.notifStoreFactory = stores && stores.notifications ? () => stores.notifications : null;
    deps.retryStoreFactory = stores && stores.retryQueue ? () => stores.retryQueue : null;
    deps.workflowsProvider = stores && typeof stores.workflows === 'function' ? stores.workflows : null;
  },
  setPushNotify(fn) { deps.pushNotify = fn || null; },
  reset() {
    deps.convStoreFactory = null;
    deps.enrollStoreFactory = null;
    deps.notifStoreFactory = null;
    deps.retryStoreFactory = null;
    deps.workflowsProvider = null;
    deps.pushNotify = null;
  },
};
