// netlify/functions/cc-inbound-sweep.js
// SCHEDULED FUNCTION (1 minute — see netlify.toml
// [functions."cc-inbound-sweep"] schedule = "* * * * *").
//
// Backstop for the inbound-call fix (Nov 26, 2026). The event-driven
// path (agent-leg timeout call.hangup -> PSTN fallback) covers the
// normal case — hangup webhooks were verified arriving with HTTP 200
// on the first attempt. This sweep covers the cases no event covers:
//   * an inbound pairing with NO agent legs at all (F1 zero-leg save,
//     or every leg failed before producing events) sitting 'ringing'
//     past the ~20s ring budget -> attempt the PSTN fallback.
//   * an inbound pairing whose agent legs all died but whose hangup
//     webhooks never arrived (a leg with no call_control_id and no
//     events at all was seen Nov 26) -> force-hangup the listed legs
//     and attempt the PSTN fallback.
//   * a PSTN fallback leg that was answered but whose AMD verdict never
//     landed (fallbackAwaitingAmd past 30s) -> bridge it (assume human).
//   * an inbound pairing whose agent answered in the browser but the
//     call never bridged (case (c) — Nov 26, 2026, round-2 audit):
//     the inbound-leg answer API failed, the bridge API failed, or
//     the inbound call.answered webhook was lost. The event-driven
//     path has no retry for any of those — safeVoice swallows the
//     failure and the pairing sat 'ringing' with agentAnswered set
//     while the caller heard ringback forever. The sweep retries the
//     missing step (capped) instead of leaving the caller ringing.
//   * (d) an inbound pairing still 'ringing' past 2 minutes with no
//     answer and no fallback leg in flight (Nov 26, 2026, End Call
//     fix): every agent leg is past its 20s Telnyx timeout whether
//     or not its hangup event arrived, and (flag off) no fallback was
//     ever dialed — nothing on the event path will ever end it, so
//     it would sit 'ringing' forever and the missed call would never
//     log. The sweep ends it and logs the miss.
//   * (e) an inbound pairing 'bridged' past 2 hours with no update
//     (Nov 26, 2026, End Call fix): no real seller call lasts that
//     long, and a live bridged call has no webhook events — so this
//     is a hangup event that never arrived (both End halves failed
//     at once). The sweep hangs both legs, closes it, logs it.
//
// OUTBOUND rescue (Dec 4, 2026 — call-audio fix): the same backstop
// for outbound thread calls (direction !== 'inbound' — `start`
// records carry no direction field): (c-out) both legs answered but
// unbridged past 15s -> bridge retry; (f) seller answered but the
// agent leg never did past 25s -> ONE re-dial to the pairing's own
// SIP URI, gated on presence (stale presence or rtcLive false ends
// the call cleanly instead), then a clean end if the re-dial also
// goes unanswered; (d-out) neither leg answered past 2 min -> end
// and log the miss. The watchdog flags these; it never repairs them.
//
// The sweep NEVER dials when the PSTN fallback flag is off — then it
// only logs. It ends a call ONLY in (d)/(e) above, where no event
// can ever end it (the seller's hangup event ends every live call;
// the watchdog flags a pairing that lingers past 60s). Coarseness: a
// 1-minute schedule means a fallback can fire 20-80s after the ring
// budget is spent; the event-driven trigger is the fast path and this
// sweep is the safety net.
//
// Watchdog: the sweep also runs cc-watchdog.scan() fail-soft on every
// tick (Nov 26, 2026, End Call fix) — the sweep already runs 1/min,
// so this wires the watchdog with no new schedule, no new secret, no
// new cron. The cc-workflow-tick caller scan() used to ride on was
// never created, which is why the bell was empty all day Nov 26.
//
// Delivery reconciliation: the sweep also runs
// telnyx-webhook.reconcileQueuedStatuses() fail-soft on every tick
// (FIX E, Nov 27 2026) — outbounds stuck 'queued' when the
// sent/finalized webhook never lands get re-checked against Telnyx
// directly, bounded per tick. Same pattern as the watchdog and the
// workflow tick below: no new schedule, no new secret, no new cron.
//
// Opt-out sweep (F-5, Nov 30 2026): the CC-thread equivalent of
// playbook-system/optout-sweep.py — new inbound SMS since the last
// watermark is matched against the Python script's exact opt-out
// pattern list and sealed via cc-dnd (native DND + `dnc` tag).
// Seals ONLY on a real inbound opt-out message; a failed send /
// 30006 landline DND artifact with no inbound message is counted
// and never sealed. Runs fail-soft on every tick, same as the
// watchdog and the drains below.
//
// 30s Netlify limit for scheduled functions: a sweep is a handful of
// Blobs reads + at most a few Telnyx calls — well inside it.
'use strict';

const callApi = require('./cc-call-api');
const webhook = require('./telnyx-voice-webhook');
const msgWebhook = require('./telnyx-webhook');
const voiceDefault = require('./telnyx-voice-lib');

// Deep fix (Nov 30, 2026): shared bot-failure alerting + the sweep
// heartbeat (the webhook flags a stale/missing heartbeat on the
// bell). Never throws; heartbeat/flagging is best-effort.
const alerts = require('./cc-bot-alerts');
const BOT_FIX_VERSION = alerts.BOT_FIX_VERSION;

// ---- injectable voice actions (tests) ----
const deps = { voiceLib: null, botRetryStores: null, optOutStores: null, botHook: null };
function voiceLib() {
  return deps.voiceLib || voiceDefault;
}

// Bot-retry stores (tests inject mem stores via _test.setBotRetryStores;
// production uses the real Blobs stores through the Lambda event).
function botRetryQueueStore(event) {
  if (deps.botRetryStores && deps.botRetryStores.retryQueue) return deps.botRetryStores.retryQueue;
  const blobs = require('@netlify/blobs');
  if (typeof blobs.connectLambda === 'function' && event) blobs.connectLambda(event);
  return blobs.getStore(BOT_RETRY_STORE);
}
function botRetryConvStore(event) {
  if (deps.botRetryStores && deps.botRetryStores.conversations) return deps.botRetryStores.conversations;
  const blobs = require('@netlify/blobs');
  if (typeof blobs.connectLambda === 'function' && event) blobs.connectLambda(event);
  return blobs.getStore('cc-conversations');
}

const RING_BUDGET_MS = 25000; // ring budget spent (20s leg timeout + slack)
const FALLBACK_AMD_WAIT_MS = 30000; // answered fallback leg, no AMD verdict
const STALL_MS = 20000; // case (c): quiet this long past the last event
// means the event-driven answer/bridge stalled — the normal path
// completes in seconds, so a 20s-quiet agentAnswered pairing is stuck.
const MAX_STALL_RETRIES = 3; // per missing step, per pairing
// Outbound rescue (Dec 4, 2026 — call-audio fix): the sweep used to
// touch INBOUND pairings only, so an outbound thread call whose
// bridge died (or whose agent leg never answered) sat forever —
// the watchdog only flags, it never repairs. Outbound pairings
// carry NO direction field (cc-call-api.js `start` never sets one),
// so "outbound" here means direction !== 'inbound'.
const OUTBOUND_STALL_MS = 15000; // both answered, unbridged, quiet this long
const AGENT_ANSWER_WAIT_MS = 25000; // seller answered, agent leg silent this long
const OUTBOUND_RING_END_MS = 120000; // neither leg answered this long — dead
const RING_END_MS = 120000; // case (d): ringing this long with no answer
// and no fallback leg in flight — every agent leg is past its 20s
// Telnyx timeout, so the pairing is definitively dead.
const BRIDGED_END_MS = 120 * 60 * 1000; // case (e): bridged this long
// with no update — no real seller call lasts 2 hours.

// Bot retry drain (Nov 30, 2026 — Sean Pumphrey root-cause fix): the
// webhook enqueues inbound messages whose bot hook timed out, threw,
// or returned unhandled (it still acks Telnyx 200, so no redelivery
// ever comes and FIX D never fires). This step re-runs the hook for
// each queued message. The hook itself dedupes on 'already
// evaluated', so a late first run that actually completed can never
// double-reply; error trails are NOT decisions, so a failed run
// stays queued. Entries that fail 3 times are dropped with a
// 'bot-retry-exhausted' trail on the thread — never silently.
//
// Starvation fix (Dec 23, 2026 — Yusuf/Jasper rescue still unfired
// at 8:39 AM with a healthy sweep): the drain used to take ONE
// entry per tick in raw Blobs list order. Any backlog ahead of the
// rescue entries starved them indefinitely — one hung entry burned
// the whole tick (20s timeout), 3 ticks to exhaust, and list order
// is not FIFO, so newer entries could jump the queue forever. Now:
// up to 4 entries drain IN PARALLEL per tick (different threads;
// same-thread entries stay sequential), rescue entries (after-hours
// arrivals awaiting the 8 AM window) go FIRST, then oldest-first
// (FIFO — nothing starves), each run keeps its 20s timeout (LLM
// abort is 15s + send, so a shorter cap would burn attempts on
// healthy slow runs), and no new run starts past the drain budget
// so the tick tail cannot kill the rescue it already completed.
const BOT_RETRY_STORE = 'cc-bot-retry-queue';
const BOT_RETRY_MAX_PER_TICK = 4;
const BOT_RETRY_PER_RUN_MS = 20000;
const BOT_RETRY_DRAIN_BUDGET_MS = 8000; // stop STARTING runs past this (8s + 20s run cap < 30s tick)
const BOT_RETRY_QUEUE_READ_CAP = 2000; // entries read to sort rescue/FIFO — was 300: a rescue entry listing past 300 was never read, so rescue-first sort could not save it (Dec 23 starvation audit)
const BOT_RETRY_MAX_ATTEMPTS = 3;

// Bounded await (same race pattern as telnyx-webhook withTimeout):
// the timeout resolves {timedOut:true} while the underlying promise
// keeps running — a slow bot run stays queued for the next tick
// instead of blowing the sweep's 30s scheduled-function budget.
function withTimeout(promise, ms) {
  let timer = null;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve({ timedOut: true }), ms);
  });
  const wrapped = Promise.resolve(promise).then(
    (value) => ({ timedOut: false, value }),
    (error) => ({ timedOut: false, error })
  );
  return Promise.race([wrapped, timeout]).finally(() => { if (timer) clearTimeout(timer); });
}

async function appendBotRetryExhausted(event, conv, entry) {
  try {
    const t = await conv.get(entry.key, { type: 'json' });
    if (!t) return;
    if (!Array.isArray(t.botLog)) t.botLog = [];
    t.botLog.push({
      at: Date.now(),
      type: 'bot-retry-exhausted',
      decision: 'bot-retry-exhausted: no bot decision after ' + BOT_RETRY_MAX_ATTEMPTS + ' attempts',
      inbound: entry.body || '',
      messageId: entry.messageId || null,
    });
    t.updatedAt = Date.now();
    await conv.set(entry.key, JSON.stringify(t));
  } catch (e) { /* trail is best-effort */ }
  // Deep fix 2 (Nov 30, 2026): the trail above is invisible in the
  // UI — a dead retry loop used to end in silence. Flag it (deduped
  // hourly per thread) so the bell carries "the bot gave up on this
  // inbound".
  try {
    await alerts.flagNotification(event, {
      type: 'bot-retry-exhausted',
      key: String(entry.key || ''),
      phone: '+' + String(entry.key || ''),
      preview: 'Bot retry gave up after 3 attempts — no reply will come from the retry path for "' + String(entry.body || '').slice(0, 60) + '"',
      messageId: entry.messageId || null,
    });
  } catch (flagErr) { /* flag is best-effort */ }
}

async function sweepBotRetries(event, opts) {
  const o = opts || {};
  const now = typeof o.now === 'number' ? o.now : Date.now();
  const maxPerTick = o.maxPerTick || BOT_RETRY_MAX_PER_TICK;
  const perRunMs = o.perRunMs || BOT_RETRY_PER_RUN_MS;
  const budgetMs = o.budgetMs || BOT_RETRY_DRAIN_BUDGET_MS;
  const botHook = deps.botHook || require('./cc-bot-hook');
  const q = botRetryQueueStore(event);
  const conv = botRetryConvStore(event);
  let keys = [];
  try {
    const res = await q.list();
    const list = (res && (res.blobs || res.keys)) || [];
    keys = list.map((b) => (typeof b === 'string' ? b : (b && b.key))).filter(Boolean);
  } catch (e) {
    return { checked: 0, retried: 0, dropped: 0, error: String((e && e.message) || e) };
  }
  const summary = { checked: 0, retried: 0, dropped: 0, alreadyDecided: 0, exhausted: 0, rescueDrained: 0, queued: 0, errors: [] };
  // '__heartbeat' is the sweep's own liveness key — never drain it.
  const queueKeys = keys.filter((k) => !String(k).startsWith('__'));
  summary.queued = queueKeys.length;
  // Read entries (parallel chunks) so the drain can order rescue-first
  // then FIFO instead of raw list order — list order starved the
  // Dec 23 8 AM rescue behind whatever backlog listed first.
  const entries = [];
  if (queueKeys.length > BOT_RETRY_QUEUE_READ_CAP) summary.queueTruncated = queueKeys.length - BOT_RETRY_QUEUE_READ_CAP;
  const readKeys = queueKeys.slice(0, BOT_RETRY_QUEUE_READ_CAP);
  for (let i = 0; i < readKeys.length; i += 25) {
    const chunk = readKeys.slice(i, i + 25);
    const raws = await Promise.all(chunk.map(async (key) => {
      try { return await q.get(key); } catch (e) { return null; }
    }));
    chunk.forEach((key, j) => {
      const raw = raws[j];
      if (!raw) { entries.push({ queueKey: key, entry: null }); return; }
      let entry = null;
      try { entry = typeof raw === 'string' ? JSON.parse(raw) : raw; } catch (e) { entry = null; }
      entries.push({ queueKey: key, entry });
    });
  }
  const isRescue = (entry) => !!(entry && (entry.rescue === true || rescueWindowAt(entry.at || 0, now)));
  entries.sort((a, b) => {
    const ra = isRescue(a.entry) ? 0 : 1, rb = isRescue(b.entry) ? 0 : 1;
    if (ra !== rb) return ra - rb;
    const ta = (a.entry && (a.entry.enqueuedAt || a.entry.at)) || 0;
    const tb = (b.entry && (b.entry.enqueuedAt || b.entry.at)) || 0;
    return ta - tb;
  });
  const startedAt = Date.now();
  async function processEntry(queueKey, entry) {
    try {
      if (!entry || !entry.key || !entry.messageId) {
        try { await q.delete(queueKey); } catch (e) {}
        summary.dropped += 1;
        return;
      }
      summary.checked += 1;
      if (isRescue(entry)) summary.rescueDrained += 1;
      const msg = { id: entry.messageId, body: entry.body || '', at: entry.at || 0, from: entry.from || '', to: entry.to || '' };
      let thread = null;
      try { thread = await conv.get(entry.key, { type: 'json' }); } catch (e) { thread = null; }
      if (thread && botHook.hasBotDecisionFor(thread, msg)) {
        try { await q.delete(queueKey); } catch (e) {}
        summary.dropped += 1; summary.alreadyDecided += 1;
        return;
      }
      const timed = await withTimeout(botHook.processInbound(entry.key, event, msg), perRunMs);
      if (timed.timedOut) {
        entry.attempts = (entry.attempts || 0) + 1;
        entry.lastError = 'bot hook timed out after ' + perRunMs + 'ms';
        if (entry.attempts >= BOT_RETRY_MAX_ATTEMPTS) {
          try { await q.delete(queueKey); } catch (e) {}
          summary.dropped += 1; summary.exhausted += 1;
          await appendBotRetryExhausted(event, conv, entry);
        } else {
          try { await q.set(queueKey, JSON.stringify(entry)); } catch (e) {}
        }
        return;
      }
      if (timed.error) throw timed.error;
      const res = timed.value || {};
      // After-hours deferral (Dec 23, 2026): not a decision, not a
      // failure — drop the queue entry; the unevaluated scan
      // re-enqueues (rescue-flagged) when the window opens.
      if (res.action === 'bot-local' && res.outcome === 'after-hours') {
        try { await q.delete(queueKey); } catch (e) {}
        summary.dropped += 1; summary.deferred = (summary.deferred || 0) + 1;
        return;
      }
      let fresh = null;
      try { fresh = await conv.get(entry.key, { type: 'json' }); } catch (e) { fresh = null; }
      const decidedByResult = res && res.handled && (
        res.action === 'already-evaluated'
        || res.action === 'sealed-opt-out'
        || res.action === 'skipped-sealed'
        || res.action === 'log-only'
        || res.action === 'bot-actions'
        || (res.action === 'bot-local' && botHook.isBotDecisionEntry({ type: 'bot-local', decision: 'bot-local: ' + (res.outcome || '') }))
      );
      const decided = (fresh && botHook.hasBotDecisionFor(fresh, msg)) || decidedByResult;
      if (decided) {
        try { await q.delete(queueKey); } catch (e) {}
        summary.dropped += 1; summary.retried += 1;
        return;
      }
      entry.attempts = (entry.attempts || 0) + 1;
      entry.lastError = (res && (res.reason || res.error)) || 'no bot decision';
      if (entry.attempts >= BOT_RETRY_MAX_ATTEMPTS) {
        try { await q.delete(queueKey); } catch (e) {}
        summary.dropped += 1; summary.exhausted += 1;
        await appendBotRetryExhausted(event, conv, entry);
      } else {
        try { await q.set(queueKey, JSON.stringify(entry)); } catch (e) {}
      }
    } catch (e) {
      summary.errors.push(queueKey + ': ' + String((e && e.message) || e));
    }
  }
  // Drain up to maxPerTick entries in parallel; entries for the same
  // thread run sequentially inside their group so botLog writes for
  // one thread never race. No group starts past the drain budget.
  const picked = entries.slice(0, maxPerTick);
  const groups = new Map();
  for (const item of picked) {
    const gk = (item.entry && item.entry.key) || item.queueKey;
    if (!groups.has(gk)) groups.set(gk, []);
    groups.get(gk).push(item);
  }
  await Promise.all([...groups.values()].map(async (group) => {
    for (const item of group) {
      if (Date.now() - startedAt > budgetMs) { summary.budgetSkipped = (summary.budgetSkipped || 0) + 1; continue; }
      await processEntry(item.queueKey, item.entry);
    }
  }));
  return summary;
}

// ---- Unevaluated-inbound scan (Nov 30, 2026 deep fix) ----
// The sweep is the safety net for the WEBHOOK itself, not just the
// queue. If the webhook stored an inbound but never ran the hook
// (stale deploy, gate skip, enqueue failure), no queue entry and no
// trail exist — the message is invisible. This scan finds recent
// inbounds (2–15 min old) with no bot decision and no queue entry,
// enqueues them for the normal retry drain, and leaves a 'bot-missed'
// trail. The 2-min lower bound keeps it from racing a webhook hook
// still in flight (22s budget + LLM 15s + send). Bounds: 50 threads
// per tick (index order, most recent first), 2 enqueues per tick,
// only threads updated in the last 15 min. The hook itself enforces
// seals/hours/guards on the retry — this scan only rescues the
// unevaluated, it never decides anything.
const UNEVALUATED_MIN_AGE_MS = 2 * 60 * 1000;
const UNEVALUATED_MAX_AGE_MS = 15 * 60 * 1000;
// Sunday inbound (Troy, Dec 20, 2026): inbound replies ARE answered
// Sunday 8 AM-9 PM ET; Sunday COLD/workflow sends stay OFF
// (cc-workflows-config days Mon-Sat). The reply handler's hours gate
// (bot/src/guards withinHours) is day-blind 8-21, so an in-hours
// Sunday inbound already replies. The gap was PRE-hours inbound
// (Charlie Owens, Sun Dec 20 6:56 AM ET "Open"): after-hours at
// arrival, then invisible to this 2-15 min scan once 8 AM opened.
// Extended rescue: arrived in the after-hours stretch immediately
// before the current reply window — before 8 AM the same ET day OR
// at/after 9 PM the previous ET evening (Troy, Dec 22, 2026: sellers
// who text after hours get answered when the window opens at 8 AM;
// the same-day-only rule dropped every 9 PM+ text overnight) —
// latest inbound, no outbound after it, no non-after-hours bot
// decision — enqueue once the 8-21 window is open (any day, Sunday
// included). Older than that stretch stays dead (no resurrecting
// stale threads). The hook still enforces seals/hours/guards.
function etParts(ms) {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(ms));
  const get = (t) => { const x = parts.find((y) => y.type === t); return x ? x.value : ''; };
  return { weekday: get('weekday'), date: get('year') + '-' + get('month') + '-' + get('day'), hour: parseInt(get('hour'), 10) % 24 };
}
// True when `at` fell in the after-hours stretch before the reply
// window containing `now` (before 8 AM same ET day, or 9 PM+ the
// previous ET evening) and the window is currently open. Shared by
// rescue eligibility, scan ordering, and drain priority so an
// already-queued rescue entry jumps the drain even if it was
// enqueued before the rescue flag existed.
function rescueWindowAt(at, now) {
  if (!at) return false;
  const np = etParts(now); const mp = etParts(at);
  if (!(np.hour >= 8 && np.hour < 21)) return false;
  const dayDiff = Math.round((Date.parse(np.date + 'T12:00:00Z') - Date.parse(mp.date + 'T12:00:00Z')) / 86400000);
  return (dayDiff === 0 && mp.hour < 8) || (dayDiff === 1 && mp.hour >= 21);
}
function preHoursRescueEligible(thread, m, now) {
  if (!rescueWindowAt(m.at || 0, now)) return false;
  const msgs = Array.isArray(thread.messages) ? thread.messages : [];
  if (msgs.some((x) => x && x.dir === 'out' && (x.at || 0) > (m.at || 0))) return false;
  if (msgs.some((x) => x && x.dir === 'in' && (x.at || 0) > (m.at || 0))) return false; // latest inbound only
  const log = Array.isArray(thread.botLog) ? thread.botLog : [];
  // Only real bot outcomes count. Sweep/hook trails (bot-missed,
  // already-evaluated, bot-evaluating, bot-retry-exhausted) carry the
  // messageId too — counting them here meant one enqueue attempt
  // permanently disqualified the rescue (Dec 23, 2026).
  const decisions = log.filter((e) => e && e.messageId && String(e.messageId) === String(m.id)
    && (e.type === 'bot-local' || e.type === 'bot-actions' || e.type === 'bot-skipped' || e.type === 'opt-out-seal'));
  return decisions.every((e) => /after-hours/i.test(String(e.decision || '')));
}
const UNEVALUATED_MAX_THREADS = 50;
const UNEVALUATED_MAX_ENQUEUE = 8; // was 2: rescue + fresh shared 2 slots/tick and starved (Dec 23)

async function sweepUnevaluatedInbounds(event, opts) {
  const o = opts || {};
  const now = typeof o.now === 'number' ? o.now : Date.now();
  const botHook = require('./cc-bot-hook');
  const q = botRetryQueueStore(event);
  const conv = botRetryConvStore(event);
  const summary = { scanned: 0, found: 0, enqueued: 0, errors: [] };
  const queueKeys = new Set();
  try {
    const res = await q.list();
    const list = (res && (res.blobs || res.keys)) || [];
    for (const b of list) {
      const k = typeof b === 'string' ? b : (b && b.key);
      if (k) queueKeys.add(String(k));
    }
  } catch (e) {
    summary.errors.push('queue list: ' + String((e && e.message) || e));
    return summary;
  }
  let idx = null;
  try {
    idx = await conv.get('index', { type: 'json' });
  } catch (e) {
    idx = null;
  }
  const threads = (idx && idx.threads && typeof idx.threads === 'object') ? idx.threads : {};
  const keys = Object.keys(threads)
    // 24h in-hours lookback: a 9 PM inbound must still be visible
    // through the whole next reply window if ticks/enqueues lag.
    .filter((k) => ((threads[k] || {}).lastAt || 0) > now - ((etParts(now).hour >= 8 && etParts(now).hour < 21) ? 24 * 60 * 60 * 1000 : UNEVALUATED_MAX_AGE_MS))
    // Rescue first (Dec 23 starvation fix): recent-first ordering
    // pushed last night's rescue threads out of the 50-thread scan
    // cap behind morning activity, so they were never even scanned.
    // After-hours-window threads scan first, oldest first; the rest
    // stay most-recent-first.
    .sort((a, b) => {
      const la = (threads[a] || {}).lastAt || 0, lb = (threads[b] || {}).lastAt || 0;
      const ra = rescueWindowAt(la, now) ? 0 : 1, rb = rescueWindowAt(lb, now) ? 0 : 1;
      if (ra !== rb) return ra - rb;
      return ra === 0 ? la - lb : lb - la;
    })
    .slice(0, UNEVALUATED_MAX_THREADS);
  // Prefetch thread reads in parallel chunks (Dec 23 starvation
  // audit): 50 sequential Blobs reads ahead of the drain could eat
  // the tick budget so the drain never ran. Order preserved; the
  // enqueue loop below is unchanged.
  const prefetched = new Map();
  for (let i = 0; i < keys.length; i += 10) {
    const chunk = keys.slice(i, i + 10);
    const vals = await Promise.all(chunk.map(async (k) => {
      try { return await conv.get(k, { type: 'json' }); } catch (e) { return null; }
    }));
    chunk.forEach((k, j) => prefetched.set(k, vals[j]));
  }
  for (const key of keys) {
    if (summary.enqueued >= UNEVALUATED_MAX_ENQUEUE) break;
    try {
      const thread = prefetched.get(key);
      if (!thread || !Array.isArray(thread.messages)) continue;
      summary.scanned += 1;
      for (const m of thread.messages) {
        if (summary.enqueued >= UNEVALUATED_MAX_ENQUEUE) break;
        if (!m || m.dir !== 'in' || !m.id) continue;
        const at = m.at || 0;
        if (!at || now - at < UNEVALUATED_MIN_AGE_MS) continue;
        const extended = now - at > UNEVALUATED_MAX_AGE_MS;
        if (extended && !preHoursRescueEligible(thread, m, now)) continue;
        if (queueKeys.has(String(m.id))) continue;
        if (!extended && botHook.hasBotDecisionFor(thread, m)) continue;
        const entry = {
          key,
          messageId: String(m.id),
          body: m.body || '',
          from: m.from || '',
          to: m.to || '',
          at,
          attempts: 0,
          rescue: extended || undefined,
          enqueuedAt: now,
          lastError: 'sweep found unevaluated inbound (webhook never ran the hook or the enqueue failed)',
        };
        try {
          await q.set(String(m.id), JSON.stringify(entry));
        } catch (e) {
          summary.errors.push(m.id + ': enqueue failed: ' + String((e && e.message) || e));
          continue;
        }
        queueKeys.add(String(m.id));
        try {
          if (!Array.isArray(thread.botLog)) thread.botLog = [];
          thread.botLog.push({
            at: now,
            type: 'bot-missed',
            decision: 'bot-missed: sweep found unevaluated inbound — queued for retry',
            inbound: m.body || '',
            messageId: String(m.id),
          });
          thread.updatedAt = now;
          await conv.set(key, JSON.stringify(thread));
        } catch (e) { /* trail is best-effort; the queue entry is the retry */ }
        summary.found += 1;
        summary.enqueued += 1;
        if (extended) summary.rescueEnqueued = (summary.rescueEnqueued || 0) + 1;
      }
    } catch (e) {
      summary.errors.push(key + ': ' + String((e && e.message) || e));
    }
  }
  return summary;
}

// ---- F-5 opt-out sweep (Nov 30, 2026) ----
// CC-thread equivalent of playbook-system/optout-sweep.py (the HL
// inbound-SMS backstop). The Python script scanned HL inbound SMS
// for opt-out intent and applied native DND + `dnc` tag; this step
// scans the CC conversation threads (`cc-conversations` store) for
// new inbound SMS since the last sweep watermark, using the EXACT
// pattern list from the Python script (copied below — do not invent
// new patterns), and seals via cc-dnd.setChannels (master OFF +
// per-channel all-ON + inbound block + `dnc` tag — NEVER the master
// "DND All Channels" toggle; see cc-dnd.js and the Nov 14/15/22
// regressions).
//
// Standing rules carried over from the Python sweep:
//   * A failed send + DND event with NO inbound opt-out message is
//     an ARTIFACT, not an opt-out — never seal on the event alone.
//     A 30006 landline/non-mobile failed send that auto-generates a
//     DND event is the same artifact (Nov 19–20: Roy Pilgreen,
//     June Anderson, James Gorham, et al. — left alone, correctly).
//     This scan seals ONLY on an actual inbound message matching an
//     opt-out pattern. Threads with a failed outbound and no inbound
//     opt-out are counted as artifactsSkipped (30006 ones as
//     landlineArtifactsSkipped) so the rule is visible in the
//     summary instead of silent.
//   * Reactions quoting the outbound footer must never seal
//     (Martha Morrical false positive, Nov 11): the compliance
//     footer is stripped before matching, and a body with no letters
//     after stripping (a bare emoji reaction) never matches.
//   * Idempotent: a contact already sealed (dnd / `dnc` tag /
//     thread.dnd) or already carrying an 'opt-out-seal' trail for
//     the message is counted alreadySealed and never re-touched.
//   * Bounded per tick (50 threads, 10 seals) inside the sweep's
//     30s scheduled-function budget. The watermark advances ONLY
//     when the scan completed without error and without hitting a
//     cap — otherwise the next tick re-scans the same window, so a
//     missed opt-out can never be skipped past.
//   * Every seal is logged three ways: a botLog 'opt-out-seal'
//     entry on the thread (same shape as the bot hook's hot-path
//     seal), a sealReason stamp on the enrollment record, and a
//     rolling seal log (last 100) in the sweep state doc.
const OPTOUT_STORE = 'cc-optout-sweep';
const OPTOUT_STATE_KEY = 'state';
const OPTOUT_FIRST_WINDOW_MS = 24 * 60 * 60 * 1000; // first run: last 24h (optout-sweep.py --hours default)
const OPTOUT_MAX_THREADS_PER_TICK = 50;
const OPTOUT_MAX_SEALS_PER_TICK = 10;
const OPTOUT_MAX_SEAL_LOG = 100;

// Exact pattern list from optout-sweep.py PATTERNS (copied
// 2026-11-30). Compiled case-insensitively; the first match in list
// order wins, exactly like the Python loop.
const OPTOUT_PATTERNS = [
  // canonical opt-outs
  '\\bstop\\b', '\\bunsubscribe\\b', '\\bopt.?out\\b', '\\bdo not (text|call|contact|message)',
  "\\bdon'?t (text|call|contact|message)", '\\bstop (texting|messaging|calling)\\b',
  '\\btake me off', '\\bremove me', '\\bno more (texts|calls|messages)',
  // typo / mangled variants (real-world)
  '\\bdo text this number again\\b', "\\bdont text (me|this number)",
  '\\bnever (text|call|contact|message) (me|this number)\\b',
  '\\bquit (texting|calling) me\\b', '\\bleave me alone\\b',
  "\\bdont (ever )?contact me\\b",
  // never-selling + do-not-contact combo
  '\\bnever be sold\\b', '\\bwill never sell\\b', "\\bnot for sale\\b.*\\b(don'?t|do not|stop)\\b",
  // wrong number + rejection
  '\\bwrong number\\b', "\\bnot (frank|mine)\\b.*\\b(don'?t|do not|stop|never)\\b",
  // hostility at the sender
  '\\bfuck off\\b', '\\bfuck you\\b', '\\bscam\\b', '\\bspam\\b',
];

// Strip the auto-appended compliance footer before matching (the
// footer is present in any quoted outbound text, and matching on it
// DNDs engaged contacts who never opted out — Martha Morrical,
// Nov 11). HL footer: "Reply OUT to Unsubscribe". CC footer:
// "Reply OUT to opt out." (cc-workflows-config.js).
function stripOptOutFooter(raw) {
  return String(raw || '').replace(/\n?reply out to (unsubscribe|opt out)\b.*$/is, '');
}

// Match one inbound body against the opt-out patterns. Returns
// { pattern, excerpt } on a hit, null otherwise. A body with no
// letters after footer-strip (a bare emoji reaction) never matches.
function matchOptOut(body) {
  const stripped = stripOptOutFooter(body).trim();
  if (!/[a-z]/i.test(stripped)) return null;
  // Normalize elongated characters: "Fuuuuuuuck" -> "fuck", exactly
  // like the Python sweep, so typo'd/mangled opt-outs still match.
  const norm = stripped.replace(/(.)\1{2,}/g, '$1');
  for (const src of OPTOUT_PATTERNS) {
    const re = new RegExp(src, 'i');
    if (re.test(stripped) || re.test(norm)) {
      return { pattern: src, excerpt: stripped.slice(0, 120) };
    }
  }
  return null;
}

function isLandlineFailure(m) {
  return m && m.dir === 'out' && m.status === 'failed' && /30006/.test(String(m.failureReason || ''));
}

// Same sealed shape cc-bot-hook.isSealed reads (dnd flag or `dnc`
// tag on the enrollment), plus the thread.dnd flag the bot's seal
// writes. A master-ON-only reading is NOT a seal — there is no
// master toggle in the CC model at all.
function isSealedRecord(rec, thread) {
  if (thread && thread.dnd === true) return true;
  if (!rec) return false;
  if (rec.dnd === true) return true;
  const tags = Array.isArray(rec.tags) ? rec.tags : [];
  return tags.some((t) => String(t).trim().toLowerCase() === 'dnc');
}

// Already trailed for this exact message (same messageId, or same
// body within 5 minutes — the hasBotDecisionFor rule): a re-scan
// after a watermark that did not advance must never re-seal.
function hasOptOutSealTrail(thread, msg) {
  if (!thread || !Array.isArray(thread.botLog)) return false;
  const id = msg && msg.id != null ? String(msg.id) : null;
  const body = String((msg && msg.body) || '');
  const at = (msg && msg.at) || 0;
  return thread.botLog.some((e) => {
    if (!e || e.type !== 'opt-out-seal') return false;
    if (id && e.messageId != null && String(e.messageId) === id) return true;
    if (body && String(e.inbound || '') === body && Math.abs((e.at || 0) - at) <= 5 * 60 * 1000) return true;
    return false;
  });
}

// Opt-out stores (tests inject mem stores via _test.setOptOutStores;
// production uses the real Blobs stores through the Lambda event).
function optOutConvStore(event) {
  if (deps.optOutStores && deps.optOutStores.conversations) return deps.optOutStores.conversations;
  const blobs = require('@netlify/blobs');
  if (typeof blobs.connectLambda === 'function' && event) blobs.connectLambda(event);
  return blobs.getStore('cc-conversations');
}
function optOutEnrollStore(event) {
  if (deps.optOutStores && deps.optOutStores.enrollments) return deps.optOutStores.enrollments;
  const blobs = require('@netlify/blobs');
  if (typeof blobs.connectLambda === 'function' && event) blobs.connectLambda(event);
  return blobs.getStore('cc-enrollments');
}
function optOutStateStore(event) {
  if (deps.optOutStores && deps.optOutStores.state) return deps.optOutStores.state;
  const blobs = require('@netlify/blobs');
  if (typeof blobs.connectLambda === 'function' && event) blobs.connectLambda(event);
  return blobs.getStore(OPTOUT_STORE);
}

async function sweepOptOuts(event, opts) {
  const o = opts || {};
  const now = typeof o.now === 'number' ? o.now : Date.now();
  const scanStart = now;
  const cs = optOutConvStore(event);
  const es = optOutEnrollStore(event);
  const ss = optOutStateStore(event);
  const summary = { checked: 0, matched: 0, sealed: 0, alreadySealed: 0, artifactsSkipped: 0, landlineArtifactsSkipped: 0, seals: [], errors: [] };
  let state = {};
  try {
    const raw = await ss.get(OPTOUT_STATE_KEY);
    if (raw) state = JSON.parse(raw);
    if (!state || typeof state !== 'object') state = {};
  } catch (e) { state = {}; }
  const watermark = typeof state.watermarkMs === 'number' ? state.watermarkMs : scanStart - OPTOUT_FIRST_WINDOW_MS;
  // Candidate threads: index lastAt past the watermark (the index is
  // maintained by telnyx-webhook saveThread on every write). No
  // index at all -> fall back to listing the store.
  let keys = [];
  let indexPresent = false;
  try {
    const idx = await cs.get('index', { type: 'json' });
    const threads = (idx && idx.threads) || {};
    if (idx && typeof idx === 'object') indexPresent = true;
    keys = Object.keys(threads).filter((k) => (threads[k] && (threads[k].lastAt || 0)) > watermark);
  } catch (e) { keys = []; }
  if (!indexPresent && typeof cs.list === 'function') {
    try {
      const res = await cs.list();
      const list = (res && (res.blobs || res.keys)) || [];
      keys = list.map((b) => (typeof b === 'string' ? b : (b && b.key))).filter((k) => k && k !== 'index' && /^\d{10,11}$/.test(String(k)));
    } catch (e) { /* no fallback — the scan reports zero checked */ }
  }
  let truncated = false;
  let hadError = false;
  for (const key of keys) {
    if (summary.checked >= OPTOUT_MAX_THREADS_PER_TICK) { truncated = true; break; }
    let thread = null;
    try {
      thread = await cs.get(key, { type: 'json' });
    } catch (e) {
      hadError = true;
      summary.errors.push(key + ': thread read failed: ' + String((e && e.message) || e));
      continue;
    }
    if (!thread || !Array.isArray(thread.messages)) continue;
    summary.checked += 1;
    const inWindow = (m) => m && (m.at || 0) > watermark && (m.at || 0) <= scanStart;
    const inbound = thread.messages.filter((m) => m && m.dir === 'in' && inWindow(m));
    const failedOut = thread.messages.filter((m) => m && m.dir === 'out' && m.status === 'failed' && inWindow(m));
    let hit = null;
    for (const m of inbound) {
      const found = matchOptOut(m.body);
      if (found) { hit = { msg: m, pattern: found.pattern, excerpt: found.excerpt }; break; }
    }
    if (!hit) {
      // No inbound opt-out in the window: a failed send here is an
      // artifact, never a seal — count it so the rule is auditable.
      if (failedOut.length) {
        summary.artifactsSkipped += 1;
        if (failedOut.some(isLandlineFailure)) summary.landlineArtifactsSkipped += 1;
      }
      continue;
    }
    summary.matched += 1;
    // Idempotent: already sealed, or already trailed for this
    // message — never re-touch.
    let rec = null;
    try { rec = await es.get(key, { type: 'json' }); } catch (e) { rec = null; }
    if (isSealedRecord(rec, thread) || hasOptOutSealTrail(thread, hit.msg)) {
      summary.alreadySealed += 1;
      continue;
    }
    if (summary.sealed >= OPTOUT_MAX_SEALS_PER_TICK) {
      // Seal cap hit: do NOT advance the watermark past this hit —
      // the next tick must re-scan it.
      truncated = true;
      continue;
    }
    try {
      const dndMod = require('./cc-dnd');
      await dndMod.setChannels(key, { sms: true, email: true, call: true }, event);
    } catch (e) {
      hadError = true;
      summary.errors.push(key + ': seal failed: ' + String((e && e.message) || e));
      continue;
    }
    // Stamp the real reason on the enrollment (cc-dnd stamps
    // 'manual-dnd' by default) — best-effort, the seal stands
    // without it.
    try {
      const freshRec = await es.get(key, { type: 'json' });
      if (freshRec && freshRec.sealReason === 'manual-dnd') {
        freshRec.sealReason = 'opt-out-sweep:' + hit.pattern;
        await es.set(key, JSON.stringify(freshRec), { contentType: 'application/json' });
      }
    } catch (e) { /* stamp is best-effort */ }
    // Trail on the thread, same 'opt-out-seal' shape as the bot
    // hook's hot-path seal (re-read first: setChannels rewrote
    // thread.dnd through its own store read).
    try {
      const freshThread = await cs.get(key, { type: 'json' });
      const t = freshThread || thread;
      if (!Array.isArray(t.botLog)) t.botLog = [];
      t.botLog.push({
        at: scanStart,
        type: 'opt-out-seal',
        decision: 'sealed: opt-out ' + hit.pattern + ' (sweep)',
        inbound: String(hit.msg.body || '').slice(0, 120),
        messageId: hit.msg.id || null,
      });
      t.updatedAt = Math.max(t.updatedAt || 0, scanStart);
      await cs.set(key, JSON.stringify(t), { contentType: 'application/json' });
    } catch (e) { /* trail is best-effort */ }
    summary.sealed += 1;
    summary.seals.push({
      key,
      phone: thread.phone || ('+' + key),
      pattern: hit.pattern,
      inbound: String(hit.msg.body || '').slice(0, 120),
      messageId: hit.msg.id || null,
      at: scanStart,
    });
  }
  // Advance the watermark ONLY on a clean, untruncated scan — a
  // capped or errored scan leaves it so the next tick re-scans the
  // same window instead of skipping past a missed opt-out.
  if (!hadError && !truncated) state.watermarkMs = scanStart;
  if (summary.seals.length) {
    const prev = Array.isArray(state.seals) ? state.seals : [];
    state.seals = prev.concat(summary.seals).slice(-OPTOUT_MAX_SEAL_LOG);
  }
  state.updatedAt = scanStart;
  try {
    await ss.set(OPTOUT_STATE_KEY, JSON.stringify(state), { contentType: 'application/json' });
  } catch (e) {
    summary.errors.push('state save failed: ' + String((e && e.message) || e));
  }
  return summary;
}

// ---- Conversations-index repair (Dec 1, 2026 — Conversations parity,
// Kevin Johnson) ----
// The `threads` action reads ONLY the `index` doc, but five writers
// maintain it with naive read-modify-write (api saveThread, webhook
// saveThread, bot-hook saveThread, engine appendOutbound, call-api
// logCallToThread) — two concurrent writes drop one thread's entry
// from the index while its record survives. The thread then vanishes
// from the list AND from search, although `?action=thread&phone=`
// still finds it (the Dec 1 Kevin symptom: record stage "sent", no
// thread in Conversations search). Same class as the Nov 27 enrollment
// index loss (Aaron Bower), which got a repair; the conversations
// index never did. This step re-adds index-missing threads, bounded
// (25/tick, newest first). Self-healing: a repair write that races a
// concurrent writer just gets repaired again next tick. Word-safe
// preview, same rule as cc-conversations-api.js previewText.
function convPreviewText(text, max) {
  const s = String(text == null ? '' : text).trim().replace(/\s+/g, ' ');
  if (!s || s.length <= max) return s;
  const cut = s.slice(0, max);
  const lastSpace = cut.lastIndexOf(' ');
  const head = lastSpace > max / 2 ? cut.slice(0, lastSpace) : cut;
  return head + '…';
}
async function repairConversationIndex(event, opts) {
  const o = opts || {};
  const now = typeof o.now === 'number' ? o.now : Date.now();
  const summary = { checked: 0, repaired: 0, errors: [] };
  try {
    const blobs = require('@netlify/blobs');
    if (typeof blobs.connectLambda === 'function' && event) blobs.connectLambda(event);
    const cs = blobs.getStore('cc-conversations');
    let idx = null;
    try { idx = await cs.get('index', { type: 'json' }); } catch (e) { idx = null; }
    if (!idx || typeof idx !== 'object') idx = { updatedAt: 0, threads: {} };
    if (!idx.threads || typeof idx.threads !== 'object') idx.threads = {};
    let keys = [];
    try {
      const res = await cs.list();
      const list = (res && (res.blobs || res.keys)) || [];
      keys = list.map((b) => (typeof b === 'string' ? b : (b && b.key))).filter((k) => k && /^\d{10,11}$/.test(String(k)));
    } catch (e) {
      summary.errors.push('store list failed: ' + String((e && e.message) || e));
      return summary;
    }
    const missing = keys.filter((k) => !idx.threads[k]);
    // Newest first — a thread orphaned minutes ago is the one Troy
    // is looking for; cap the work per tick.
    const scored = [];
    for (const k of missing) {
      try {
        const t = await cs.get(k, { type: 'json' });
        if (t && Array.isArray(t.messages)) scored.push({ key: k, at: t.updatedAt || 0, thread: t });
      } catch (e) { /* unreadable record stays missing; next tick retries */ }
      summary.checked += 1;
      if (scored.length >= 25) break;
    }
    scored.sort((a, b) => (b.at || 0) - (a.at || 0));
    for (const item of scored.slice(0, 25)) {
      try {
        const thread = item.thread;
        let last = null;
        for (let i = thread.messages.length - 1; i >= 0; i--) {
          const m = thread.messages[i];
          if (m && m.kind !== 'note' && m.kind !== 'suggestion') { last = m; break; }
        }
        // Re-read the index immediately before writing: a concurrent
        // writer may have repaired it already — never clobber that.
        let fresh = null;
        try { fresh = await cs.get('index', { type: 'json' }); } catch (e) { fresh = null; }
        if (fresh && fresh.threads && fresh.threads[item.key]) continue;
        const base = (fresh && typeof fresh === 'object') ? fresh : idx;
        if (!base.threads || typeof base.threads !== 'object') base.threads = {};
        base.threads[item.key] = {
          phone: thread.phone,
          name: thread.name || '',
          market: thread.market || '',
          preview: last ? convPreviewText(last.body, 120) : '',
          lastAt: last ? last.at : thread.updatedAt || 0,
          lastDir: last ? last.dir : null,
          unread: thread.unread || 0,
        };
        base.updatedAt = now;
        await cs.set('index', JSON.stringify(base), { contentType: 'application/json' });
        idx = base;
        summary.repaired += 1;
      } catch (e) {
        summary.errors.push(item.key + ': ' + String((e && e.message) || e));
      }
    }
  } catch (e) {
    summary.errors.push('repair failed: ' + String((e && e.message) || e));
  }
  return summary;
}

// ---- Conversations-index repair (Dec 1, 2026 — Conversations parity,
// Kevin Johnson) ----
// The `threads` action reads ONLY the `index` doc, but five writers
// maintain it with naive read-modify-write (api saveThread, webhook
// saveThread, bot-hook saveThread, engine appendOutbound, call-api
// logCallToThread) — two concurrent writes drop one thread's entry
// from the index while its record survives. The thread then vanishes
// from the list AND from search, although `?action=thread&phone=`
// still finds it (the Dec 1 Kevin symptom: record stage "sent", no
// thread in Conversations search). Same class as the Nov 27 enrollment
// index loss (Aaron Bower), which got a repair; the conversations
// index never did. This step re-adds index-missing threads, bounded
// (25/tick, newest first). Self-healing: a repair write that races a
// concurrent writer just gets repaired again next tick. Word-safe
// preview, same rule as cc-conversations-api.js previewText.

async function sweep(event, opts) {
  const o = opts || {};
  const now = typeof o.now === 'number' ? o.now : Date.now();
  // Deep fix 2 (Nov 30, 2026): the pairings load was the ONE
  // unprotected await before every bot section — if it threw, the
  // whole tick died: no rescue, no drain, no opt-out scan, and no
  // heartbeat, with nothing on the bell. The voice backstop must
  // never be able to kill the bot safety net (or its liveness
  // proof). Fail soft with empty pairings and record it.
  let pairings = null;
  let pairingsError = null;
  try {
    pairings = await callApi._thread.loadPairings(event);
  } catch (e) {
    pairingsError = String((e && e.message) || e);
    console.error('[cc-inbound-sweep] pairings load failed, continuing with empty pairings:', pairingsError);
  }
  const calls = (pairings && pairings.calls) || {};
  // ---- NON-DESTRUCTIVE SWEEP (Dec 11, 2026 — Troy's 9 AM / 11 AM
  // calls) ---- This tick's snapshot can be a minute of Telnyx calls
  // old by the time a branch acts, and acting on it is how a live
  // bridged call got its agent leg hung / a fresh leg re-dialed over
  // the conversation / both legs hung. Two rules now:
  //   1. Before ANY branch may hang, re-dial, bridge or end a call,
  //      stillCurrent() re-reads the store: if that pairing changed
  //      AT ALL since this tick loaded it (bridged, answered, ended,
  //      a leg claimed — anything), the fresh record replaces ours
  //      and the call is left alone this tick. The next tick, a
  //      minute later, judges the fresh state. A store read failure
  //      also means hands off — never hang a call on a guess.
  //   2. The final save happens ONLY if this tick actually changed
  //      something (and savePairings itself 3-way merges against the
  //      latest doc, so even a real save cannot erase or revert a
  //      call another writer touched meanwhile).
  const pairingsAtLoad = pairings ? JSON.stringify({ calls: pairings.calls || {}, forwards: pairings.forwards || {} }) : null;
  async function stillCurrent(callId, rec) {
    try {
      const fresh = await callApi._thread.loadPairings(event);
      if (!fresh || fresh._loadFailed) return false;
      const latest = fresh.calls && fresh.calls[callId];
      if (!latest) return false;
      if (JSON.stringify(latest) !== JSON.stringify(rec)) {
        pairings.calls[callId] = latest;
        return false;
      }
      return true;
    } catch (e) {
      return false;
    }
  }
  let fallbackAttempted = 0;
  let fallbackBridged = 0;
  let answerRetried = 0;
  let bridgeRetried = 0;
  let skipped = 0;
  let ringEnded = 0;
  let bridgedEnded = 0;
  // Outbound rescue counters (Dec 4, 2026 — call-audio fix).
  let outboundBridgeRetried = 0;
  let outboundAgentRedialed = 0;
  let outboundEndedUnanswered = 0;
  let outboundRingEnded = 0;
  for (const [callId, rec] of Object.entries(calls)) {
    if (!rec || rec.direction !== 'inbound') continue;
    if (rec.status !== 'ringing') continue;
    if (!(await stillCurrent(callId, rec))) continue; // changed since load — hands off this tick
    // (c) Agent answered in the browser but the call never bridged.
    // The event-driven path stalled: the inbound-leg answer API
    // failed, the bridge API failed, or the inbound call.answered
    // webhook was lost. Retry the missing step (capped) — the
    // alternative is the caller hearing ringback until they hang up.
    // Only stale pairings qualify: a pairing updated within STALL_MS
    // is still mid-flight on the normal path (answer -> webhook ->
    // bridge completes in seconds). No agent leg left means there is
    // nothing to bridge to — leave it to the fallback/hangup paths.
    if (rec.agentAnswered) {
      const staleMs = now - (rec.updatedAt || rec.startedAt || 0);
      if (rec.agentLeg && staleMs > STALL_MS) {
        const v = voiceLib();
        // 1. Inbound leg never answered: re-issue the answer. An HTTP
        // success means Telnyx accepted the command — the leg will
        // answer, so record it and proceed to the bridge instead of
        // waiting on a webhook that already landed or never will.
        // Dec 10, 2026: the shared classifier (telnyx-voice-webhook
        // answerInboundLeg) replaces the swallowed catch — the old
        // comment claimed an already-answered 422 still reached the
        // bridge, but sellerAnswered stayed false so step 2 never
        // ran. Now: 422 already-answered marks the leg answered and
        // step 2 bridges; 404 / leg-gone ends the pairing as a missed
        // call (caller hung up, no alarm); anything else keeps
        // 'inbound-answer-failed' with the exact Telnyx error in
        // lastErrorDetail.
        let attempted = false;
        if (!rec.sellerAnswered && (rec.inboundAnswerRetries || 0) < MAX_STALL_RETRIES) {
          rec.inboundAnswerRetries = (rec.inboundAnswerRetries || 0) + 1;
          attempted = true;
          const outcome = await webhook.answerInboundLeg(event, rec, v, 'inbound answer retry ' + callId, { markAnswered: true, now });
          if (outcome === 'answered' || outcome === 'already-answered') answerRetried += 1;
        }
        // 2. Answered but never bridged: re-issue the bridge with a
        // fresh command_id (a re-used id is silently ignored by
        // Telnyx). Success marks the pairing bridged; the inbound
        // call.bridged webhook, if it lands, agrees.
        if (rec.status !== 'ended' && rec.sellerAnswered && (rec.bridgeRetries || 0) < MAX_STALL_RETRIES) {
          rec.bridgeRetries = (rec.bridgeRetries || 0) + 1;
          attempted = true;
          try {
            await v.bridge(rec.sellerLeg, rec.agentLeg, {
              commandId: 'brg-retry-' + String(callId).slice(-8) + '-' + rec.bridgeRetries + '-' + now.toString(36),
            });
            rec.status = 'bridged';
            rec.wasBridged = true;
            rec.bridgedAt = rec.bridgedAt || now;
            rec.lastError = '';
            rec.lastErrorDetail = '';
            rec.lastErrorPlain = '';
            bridgeRetried += 1;
          } catch (e) {
            const msg = String((e && e.message) || e);
            if (/already bridged/i.test(msg)) {
              // Telnyx already connected them (auto-bridge raced us):
              // bridged in fact, never a failure flag.
              rec.status = 'bridged';
              rec.wasBridged = true;
              rec.bridgedAt = rec.bridgedAt || now;
              rec.lastError = '';
              rec.lastErrorDetail = '';
              rec.lastErrorPlain = '';
              bridgeRetried += 1;
            } else {
              rec.lastError = 'bridge-failed';
              rec.lastErrorPlain = 'Both sides answered but the call did not connect';
              rec.lastErrorDetail = msg.slice(0, 500);
              console.error('[cc-inbound-sweep] bridge retry failed for ' + callId + ':', msg);
            }
          }
        }
        // Terminal close (Dec 10, 2026 — permanent bell junk): this
        // branch used to stamp updatedAt=now on every tick that found
        // the pairing stale (staleMs > 20s — i.e. each ~1-minute tick),
        // even with both retry caps spent. The watchdog scan runs
        // later in this same tick with the same now, right after the
        // pairings save, so it always saw a just-updated pairing: its
        // hangup+5min and 2h-stale auto-resolves could never fire,
        // case (d)'s ring-end was unreachable (agentAnswered
        // continues above), and a dead call flagged stuck forever. Only a real attempt moves the clock now, and
        // a pairing still unbridged 10 minutes after it started (or
        // whose last event was a hangup and whose retries are spent)
        // is over in fact: end it, log the miss once, and the flag
        // auto-resolves on the next scan.
        if (attempted) rec.updatedAt = now;
        if (rec.status === 'ringing') {
          const capsSpent =
            (rec.sellerAnswered || (rec.inboundAnswerRetries || 0) >= MAX_STALL_RETRIES) &&
            (!rec.sellerAnswered || (rec.bridgeRetries || 0) >= MAX_STALL_RETRIES);
          const ageMs2 = now - (rec.startedAt || now);
          if (ageMs2 > 10 * 60 * 1000 || (capsSpent && rec.lastEvent === 'call.hangup')) {
            try {
              const legs = Array.from(new Set([rec.sellerLeg, rec.agentLeg, ...(rec.agentLegs || [])].filter(Boolean)));
              for (const legId of legs) { try { await v.hangup(legId); } catch (e) { /* already gone */ } }
            } catch (e) { /* hangup never blocks the close */ }
            rec.status = 'ended';
            rec.endedAt = now;
            rec.endReason = rec.endReason || 'unbridged-retries-spent';
            rec.updatedAt = now;
            if (!rec.loggedToThread) {
              try {
                const logged = await callApi._thread.logCallToThread(event, rec);
                if (logged) rec.loggedToThread = true;
              } catch (e) { /* thread logging never fails a sweep close */ }
            }
            ringEnded += 1;
          }
        }
      } else if (rec.status === 'ringing' && now - (rec.startedAt || now) > 10 * 60 * 1000) {
        // Agent answered but no agent leg left to bridge to, 10+
        // minutes on (Dec 10, 2026): same dead pairing, same close —
        // nothing can ever connect this call.
        rec.status = 'ended';
        rec.endedAt = now;
        rec.endReason = rec.endReason || 'unbridged-no-agent-leg';
        rec.updatedAt = now;
        if (!rec.loggedToThread) {
          try {
            const logged = await callApi._thread.logCallToThread(event, rec);
            if (logged) rec.loggedToThread = true;
          } catch (e) { /* thread logging never fails a sweep close */ }
        }
        ringEnded += 1;
      }
      continue;
    }
    // The ring clock restarts on a re-dial: a fresh leg dialed at
    // redialedAt gets its own 20s before the sweep may intervene.
    const lastDialAt = Math.max(rec.startedAt || 0, rec.redialedAt || 0);
    const ageMs = now - lastDialAt;
    // (d) Ringing past 2 minutes with no answer and no fallback leg
    // in flight: every agent leg is past its 20s Telnyx timeout
    // whether or not its hangup event arrived, and (flag off) no
    // fallback was ever dialed — nothing on the event path will ever
    // end this pairing, so it would sit 'ringing' forever and the
    // missed call would never log. End it here and log the miss. A
    // live fallback leg (fallbackLeg set and not failed, AMD not
    // pending) owns the pairing — never touch it; a failed fallback
    // leg (fallbackFailed) is dead, so the pairing is dead too.
    // Sam route (Nov 27, 2026): the Sam leg times out at 30s, so a
    // Sam pairing still ringing past 45s is definitively dead — end
    // it on the faster clock instead of the 2-minute one.
    // Ring-then-Sam backstop (Dec 9): Troy's browser ring budget
    // (15s) spent, hangup event lost -> Sam gets the call now.
    if (rec.route === 'ring-then-sam' && !rec.samAttempted && !rec.agentAnswered && ageMs > 20000) {
      try {
        await webhook.attemptSamFallback(event, callId);
        const fresh = await callApi._thread.loadPairings(event);
        if (fresh && fresh.calls && fresh.calls[callId]) pairings.calls[callId] = fresh.calls[callId];
      } catch (e) {
        console.error('[cc-inbound-sweep] Sam transition failed for ' + callId + ':', (e && e.message) || e);
      }
      continue;
    }
    const ringEndMs = rec.route === 'sam' ? Math.max(45000, (rec.samStartedAt || rec.startedAt || now) - (rec.startedAt || now) + 45000) : RING_END_MS;
    if (!rec.agentAnswered && !rec.fallbackAwaitingAmd && (!rec.fallbackLeg || rec.fallbackFailed) && ageMs > ringEndMs) {
      try {
        const v = voiceLib();
        const legs = Array.from(new Set([rec.sellerLeg, rec.agentLeg, ...(rec.agentLegs || [])].filter(Boolean)));
        for (const legId of legs) {
          try { await v.hangup(legId); } catch (e) { /* already gone */ }
        }
      } catch (e) { /* leg hangup never blocks the close */ }
      rec.status = 'ended';
      rec.endedAt = now;
      rec.updatedAt = now;
      try {
        const logged = await callApi._thread.logCallToThread(event, rec);
        if (logged) rec.loggedToThread = true;
      } catch (e) { /* thread logging never fails a sweep close */ }
      ringEnded += 1;
      continue;
    }
    // (a) Answered fallback leg, AMD verdict never landed: bridge it
    // (assume human — AMD premium verdicts land within seconds of
    // answer, so past 30s the verdict is not coming).
    if (rec.fallbackAwaitingAmd && rec.fallbackAnsweredAt && now - rec.fallbackAnsweredAt > FALLBACK_AMD_WAIT_MS) {
      try {
        const v = voiceLib();
        if (rec.sellerLeg && !rec.sellerAnswered) {
          // Shared classifier (Dec 10, 2026): caller-gone ends the
          // pairing as a missed call; a real failure stamps the exact
          // Telnyx error and stops here instead of bridging an
          // unanswered leg (the old throw aborted the same way, but
          // left no trail on the record).
          const outcome = await webhook.answerInboundLeg(event, rec, v, 'answer inbound leg (fallback AMD timeout)', { markAnswered: true, now });
          if (outcome === 'caller-gone' || outcome === 'failed') {
            rec.updatedAt = now;
            continue;
          }
        }
        rec.agentAnswered = true;
        rec.fallbackHuman = true;
        rec.fallbackAwaitingAmd = false;
        if (rec.sellerLeg && rec.agentLeg) {
          await v.bridge(rec.sellerLeg, rec.agentLeg);
          rec.status = 'bridged';
          rec.wasBridged = true;
          rec.bridgedAt = rec.bridgedAt || now;
          fallbackBridged += 1;
        }
        rec.updatedAt = now;
      } catch (e) {
        const msg = String((e && e.message) || e);
        if (/already bridged/i.test(msg)) {
          rec.status = 'bridged';
          rec.wasBridged = true;
          rec.bridgedAt = rec.bridgedAt || now;
          rec.lastError = '';
          rec.lastErrorDetail = '';
          rec.lastErrorPlain = '';
        } else {
          rec.lastError = 'bridge-failed';
          rec.lastErrorPlain = 'Both sides answered but the call did not connect';
          rec.lastErrorDetail = msg.slice(0, 500);
        }
        console.error('[cc-inbound-sweep] fallback AMD-timeout bridge failed for ' + callId + ':', msg);
      }
      continue;
    }
    // (b) Ring budget spent with no answer and no fallback attempted:
    // the browser legs are dead (past their 20s timeout) whether or
    // not their hangup events arrived -> PSTN fallback (forced).
    // Deep fix 2 (Nov 30, 2026): this was the LAST unprotected
    // await in the voice section — a throwing fallback (or a
    // throwing pairings re-read) killed the whole tick before the
    // bot sections and the heartbeat. A voice failure must never
    // kill the bot safety net: fail soft and move on.
    if (!rec.fallbackAttempted && ageMs > RING_BUDGET_MS) {
      try {
        const result = await webhook.attemptPstnFallback(event, callId, { force: true });
        if (result && result.attempted) fallbackAttempted += 1;
        else skipped += 1;
      } catch (e) {
        console.error('[cc-inbound-sweep] PSTN fallback failed for ' + callId + ':', (e && e.message) || e);
        skipped += 1;
      }
      // attemptPstnFallback re-loads + saves; re-read our copy so
      // the final save below does not clobber its mutations.
      try {
        const fresh = await callApi._thread.loadPairings(event);
        if (fresh && fresh.calls && fresh.calls[callId]) pairings.calls[callId] = fresh.calls[callId];
      } catch (e) {
        console.error('[cc-inbound-sweep] pairings re-read after fallback failed:', (e && e.message) || e);
      }
    }
  }
  // ---- OUTBOUND rescue (Dec 4, 2026 — call-audio fix) ----
  // The loop above is inbound-only. An outbound thread call has the
  // same two failure shapes and NO backstop at all: (1) both legs
  // answered but the bridge died before reaching Telnyx (Dec 4:
  // Daniel 4:47/4:49, Paula 5:07/5:08 — no bridge POST in Telnyx,
  // both parties unheard); (2) the seller answered but the agent
  // leg never did — the agent leg was dialed to a client that was
  // no longer registered (stale rtcLive / dead socket), so the
  // seller hears ringback until they hang up. The watchdog flags
  // these; it never repairs them. This pass is the repair.
  // Outbound = direction !== 'inbound' (start records carry no
  // direction field). Never touches ended/bridged/machine pairings.
  // Presence is loaded lazily, once, only if a pairing needs the
  // re-dial gate.
  let outboundPresence = null;
  let outboundPresenceLoaded = false;
  async function loadOutboundPresence() {
    if (outboundPresenceLoaded) return outboundPresence;
    outboundPresenceLoaded = true;
    try {
      outboundPresence = await callApi.presence.load(event);
    } catch (e) {
      outboundPresence = null;
    }
    return outboundPresence;
  }
  for (const [callId, rec] of Object.entries(calls)) {
    if (!rec || rec.direction === 'inbound') continue;
    if (!rec.sellerLeg) continue;
    if (['ended', 'bridged', 'machine'].includes(rec.status)) continue;
    const quietMs = now - (rec.updatedAt || rec.startedAt || 0);
    const ageMs = now - (rec.startedAt || 0);
    if (!(await stillCurrent(callId, rec))) continue; // changed since load — hands off this tick
    const v = voiceLib();
    // (c-out) Both legs answered / human, still unbridged past
    // 15s: re-issue the bridge with a fresh command_id (capped).
    // Success marks bridged; failure stamps the EXACT Telnyx error
    // into lastErrorDetail so the next round is diagnosable.
    if (rec.agentAnswered && rec.agentLeg && rec.sellerAnswered && quietMs > OUTBOUND_STALL_MS) {
      if ((rec.bridgeRetries || 0) < MAX_STALL_RETRIES) {
        rec.bridgeRetries = (rec.bridgeRetries || 0) + 1;
        try {
          await v.bridge(rec.sellerLeg, rec.agentLeg, {
            commandId: 'brg-retry-' + String(callId).slice(-8) + '-' + rec.bridgeRetries + '-' + now.toString(36),
          });
          rec.status = 'bridged';
          rec.wasBridged = true;
          rec.bridgedAt = rec.bridgedAt || now;
          rec.lastError = '';
          rec.lastErrorDetail = '';
          outboundBridgeRetried += 1;
        } catch (e) {
          const msg = String((e && e.message) || e);
          if (/already bridged/i.test(msg)) {
            // Dec 11, 2026: Telnyx already connected them — bridged
            // in fact. The inbound retries always treated this as
            // success; the outbound one stamped bridge-failed, and a
            // capped-out 'failure' then HUNG BOTH LEGS of a live
            // conversation in the terminal close below.
            rec.status = 'bridged';
            rec.wasBridged = true;
            rec.bridgedAt = rec.bridgedAt || now;
            rec.lastError = '';
            rec.lastErrorDetail = '';
            outboundBridgeRetried += 1;
          } else {
            rec.lastError = 'bridge-failed';
            rec.lastErrorDetail = msg.slice(0, 500);
            console.error('[cc-inbound-sweep] outbound bridge retry failed for ' + callId + ':', msg);
          }
        }
        rec.updatedAt = now;
      }
      // Terminal close (Dec 10, 2026 — Daniel Jones bridge-failed):
      // both answered, bridge caps spent, 10+ minutes on. This branch
      // already stopped moving updatedAt once capped, so the flag
      // could auto-resolve — but the pairing itself lingered
      // unbridged forever. End it and log it once; the watchdog's
      // silent-call flag records the incident and archives in a day.
      if (rec.status !== 'bridged' && ageMs > 10 * 60 * 1000) {
        try {
          const legs = Array.from(new Set([rec.sellerLeg, rec.agentLeg, ...(rec.agentLegs || [])].filter(Boolean)));
          for (const legId of legs) { try { await v.hangup(legId); } catch (e) { /* already gone */ } }
        } catch (e) { /* hangup never blocks the close */ }
        rec.status = 'ended';
        rec.endedAt = now;
        rec.endReason = rec.endReason || 'unbridged-retries-spent';
        rec.updatedAt = now;
        if (!rec.loggedToThread) {
          try {
            const logged = await callApi._thread.logCallToThread(event, rec);
            if (logged) rec.loggedToThread = true;
          } catch (e) { /* thread logging never fails a sweep close */ }
        }
        outboundRingEnded += 1;
      }
      continue;
    }
    // (f) Seller answered, agent leg never did, past 25s. The
    // agent leg was dialed to a dead client — re-dial it ONCE to
    // the pairing's own SIP URI (fresh command_id, 20s timeout),
    // exactly like the inbound redial path. The re-dial is gated
    // on presence (fail-open per URI, same rule as redial-inbound):
    // a STALE presence record, or a fresh record whose page says
    // rtcLive false, means the client is known-dead — re-dialing
    // into it only repeats the failure, so end the call cleanly
    // instead. A re-dial that itself throws, or a second 25s of
    // silence after the re-dial, also ends the call cleanly with
    // lastError 'agent-leg-unanswered' — the seller must never sit
    // on endless ringback with nobody on our side.
    if (rec.sellerAnswered && !rec.agentAnswered && ageMs > AGENT_ANSWER_WAIT_MS) {
      const sinceRedialMs = rec.redialedAt ? now - rec.redialedAt : Infinity;
      const endCleanly = async (why) => {
        try {
          const legs = Array.from(new Set([rec.sellerLeg, rec.agentLeg, ...(rec.agentLegs || [])].filter(Boolean)));
          for (const legId of legs) {
            try { await v.hangup(legId); } catch (e) { /* already gone */ }
          }
        } catch (e) { /* leg hangup never blocks the close */ }
        rec.status = 'ended';
        rec.endedAt = now;
        rec.updatedAt = now;
        rec.lastError = 'agent-leg-unanswered' + (why ? ': ' + why : '');
        try {
          const logged = await callApi._thread.logCallToThread(event, rec);
          if (logged) rec.loggedToThread = true;
        } catch (e) { /* thread logging never fails a sweep close */ }
        outboundEndedUnanswered += 1;
      };
      if (!rec.agentRedialed) {
        const presence = await loadOutboundPresence();
        const uri = rec.agentSipUri || '';
        let gate = 'ok';
        if (presence && uri && callApi.presence.hasRecord(presence, uri)) {
          if (!callApi.presence.isFresh(presence, uri, now)) gate = 'presence-stale';
          else if (presence.byUri[uri] && presence.byUri[uri].rtcLive === false) gate = 'rtc-dead';
        }
        if (gate !== 'ok') {
          await endCleanly(gate);
          continue;
        }
        if (!uri) {
          await endCleanly('no-agent-sip-uri');
          continue;
        }
        // Hang the stale leg(s) first: the old invite must not
        // linger and answer on a dead client after the fresh one.
        try {
          const staleLegs = Array.from(new Set([rec.agentLeg, ...(rec.agentLegs || [])].filter(Boolean)));
          for (const legId of staleLegs) {
            try { await v.hangup(legId); } catch (e) { /* already gone */ }
          }
        } catch (e) { /* stale hangup never blocks the re-dial */ }
        try {
          const agent = await v.createAgentLeg({
            sipUri: uri,
            from: rec.from || undefined,
            timeoutSecs: 20,
            commandId: 'agent-redial-' + String(callId).slice(-8) + '-' + now.toString(36),
            clientState: { kind: 'thread-call-agent', key: rec.key || callId, sellerCallControlId: callId },
          });
          if (!agent || !agent.callControlId) throw new Error('Telnyx did not return an agent leg.');
          rec.agentLegs = [agent.callControlId];
          rec.agentLeg = agent.callControlId;
          rec.agentRedialed = true;
          rec.redialedAt = now;
          rec.updatedAt = now;
          outboundAgentRedialed += 1;
        } catch (e) {
          rec.lastErrorDetail = String((e && e.message) || e).slice(0, 500);
          await endCleanly('agent-redial-failed');
        }
        continue;
      }
      // Already re-dialed once and still no agent answer past a
      // second 25s: the client is not coming back. End cleanly.
      if (sinceRedialMs > AGENT_ANSWER_WAIT_MS) {
        await endCleanly('redial-unanswered');
        continue;
      }
      continue;
    }
    // (d-out) Neither leg answered past 2 minutes: every leg is
    // past its timeout whether or not its hangup event arrived —
    // nothing on the event path will ever end this pairing. End it
    // and log the miss (mirror of inbound case (d)).
    if (!rec.agentAnswered && !rec.sellerAnswered && ageMs > OUTBOUND_RING_END_MS) {
      try {
        const legs = Array.from(new Set([rec.sellerLeg, rec.agentLeg, ...(rec.agentLegs || [])].filter(Boolean)));
        for (const legId of legs) {
          try { await v.hangup(legId); } catch (e) { /* already gone */ }
        }
      } catch (e) { /* leg hangup never blocks the close */ }
      rec.status = 'ended';
      rec.endedAt = now;
      rec.updatedAt = now;
      try {
        const logged = await callApi._thread.logCallToThread(event, rec);
        if (logged) rec.loggedToThread = true;
      } catch (e) { /* thread logging never fails a sweep close */ }
      outboundRingEnded += 1;
      continue;
    }
  }
  // (e) Bridged past 2 hours with no update: no real seller call
  // lasts that long, and a live bridged call has no webhook events
  // (updatedAt ~= bridgedAt) — so this is a hangup event that never
  // arrived (both End halves failed at once). Hang both legs, close
  // it, log it. The watchdog only flags unbridged states, so it can
  // never see this — the sweep is the only backstop.
  for (const [callId, rec] of Object.entries(calls)) {
    if (!rec || rec.direction !== 'inbound' || rec.status !== 'bridged') continue;
    const quietMs = now - (rec.updatedAt || rec.bridgedAt || rec.startedAt || 0);
    if (quietMs <= BRIDGED_END_MS) continue;
    // The ONE branch allowed to hang a bridged call — 2+ hours with
    // no update — and only when the store still agrees, unchanged.
    if (!(await stillCurrent(callId, rec))) continue;
    try {
      const v = voiceLib();
      const legs = Array.from(new Set([rec.sellerLeg, rec.agentLeg, ...(rec.agentLegs || [])].filter(Boolean)));
      for (const legId of legs) {
        try { await v.hangup(legId); } catch (e) { /* already gone */ }
      }
    } catch (e) { /* leg hangup never blocks the close */ }
    rec.wasBridged = true;
    rec.status = 'ended';
    rec.endedAt = now;
    rec.updatedAt = now;
    try {
      const logged = await callApi._thread.logCallToThread(event, rec);
      if (logged) rec.loggedToThread = true;
    } catch (e) { /* thread logging never fails a sweep close */ }
    bridgedEnded += 1;
  }
  // Deep fix 2: never save a null pairings record (a failed load
  // must not wipe the store), and a failed save must not kill the
  // bot sections below.
  // Dec 11, 2026: save ONLY if this tick touched something. The
  // unconditional save of a tick-old snapshot is what erased /
  // reverted Troy's live calls; savePairings merges now, and an
  // untouched tick does not write at all.
  if (pairings && !pairings._loadFailed &&
      JSON.stringify({ calls: pairings.calls || {}, forwards: pairings.forwards || {} }) !== pairingsAtLoad) {
    try {
      await callApi._thread.savePairings(pairings, event);
    } catch (e) {
      console.error('[cc-inbound-sweep] pairings save failed:', String((e && e.message) || e));
    }
  }
  const summary = { ok: true, fallbackAttempted, fallbackBridged, answerRetried, bridgeRetried, skipped, ringEnded, bridgedEnded, outboundBridgeRetried, outboundAgentRedialed, outboundEndedUnanswered, outboundRingEnded, ...(pairingsError ? { pairingsError } : {}) };
  // Dec 5, 2026 — dialer no-audio fix, Hole 3: prove the voice
  // rescue ran even if a later section kills the tick. The heartbeat
  // used to be written LAST, so a tick killed mid-way (Dec 5: 499,
  // ~13s, ZERO log lines) left no summary, no heartbeat, no proof
  // the voice rescue ran — the rescue itself ran first and saved,
  // but nothing proved it. Write the heartbeat + the voice-section
  // summary HERE, right after the pairings save; the final heartbeat
  // at the end stays as the full-tick proof. Best-effort: a
  // heartbeat failure never fails the tick.
  try {
    await alerts.writeSweepHeartbeat(event, { phase: 'voice-done', ...summary });
  } catch (e) { /* heartbeat never fails a tick */ }
  console.log('[cc-inbound-sweep] voice section:', JSON.stringify(summary));
  // Rescue priority (Dec 23, 2026 starvation fix): the unevaluated
  // scan + bot retry drain run IMMEDIATELY after the voice rescue,
  // before watchdog/reconcile/index-repair/HL-drain/opt-out. Those
  // background sections used to run first and could eat the 30s tick
  // budget, so a healthy-looking sweep never reached the 8 AM rescue
  // (Yusuf/Jasper still unanswered at 8:39 AM). Background sections
  // are fail-soft and catch up next tick; a waiting seller cannot.
  // Unevaluated-inbound scan (Nov 30, 2026 deep fix): the safety net
  // for the webhook itself — see sweepUnevaluatedInbounds. Runs
  // BEFORE the retry drain so a freshly enqueued message can be
  // retried by the same tick when the drain has capacity.
  try {
    summary.unevaluated = await sweepUnevaluatedInbounds(event, { now });
  } catch (e) {
    summary.unevaluatedError = String((e && e.message) || e);
  }
  // Bot retry drain (Nov 30, 2026 — Sean Pumphrey root-cause fix):
  // the webhook enqueues inbound messages whose bot hook timed out,
  // threw, or returned unhandled. Same fail-soft pattern as the
  // watchdog and the drains above: a drain failure is reported on
  // the summary and must never fail the sweep response (the voice
  // safety net above is the priority).
  try {
    summary.botRetry = await sweepBotRetries(event, { now });
  } catch (e) {
    summary.botRetryError = String((e && e.message) || e);
  }
  // Watchdog (stuck-call + unanswered-inbound flags) runs after every
  // sweep, FAIL-SOFT — the sweep already runs 1/min, so this wires
  // the watchdog with no new schedule, no new secret, no new cron
  // (the cc-workflow-tick caller scan() used to ride on was never
  // created — that is why the bell was empty all day Nov 26). A
  // watchdog failure is reported on the summary and must never fail
  // the sweep response.
  try {
    const watchdog = require('./cc-watchdog');
    summary.watchdog = await watchdog.scan({ now }, event);
  } catch (e) {
    summary.watchdogError = String((e && e.message) || e);
  }
  // Workflow engine tick — REMOVED Dec 1, 2026 (Carolina stall round 3).
  // The sweep's in-process engine.tick call was a Nov 27 stopgap for a
  // tick with no caller. The scheduled cc-workflow-tick is now proven
  // live ({"ok":true} every minute since Dec 1 11:52), so TWO drivers
  // raced the same ordered candidate list every minute: each stamped a
  // send claim the other then overwrote before verify (claim-lost),
  // while the winner's send could hang or the invocation be killed
  // inside the 10s Netlify budget, leaving a live 5-min claim with no
  // error trail — the market stalled with "claim-held on the same key
  // every minute" and counts frozen at 251. The scheduled tick is now
  // the SOLE driver; this sweep must never call engine.tick again.
  // The marker below keeps the summary shape (and any log reader)
  // honest about that instead of silently dropping the field.
  summary.workflowTick = { disabled: 'single-driver: scheduled cc-workflow-tick owns sends' };
  // Delivery reconciliation (FIX E, Nov 27 2026 — "0 SENT TODAY"):
  // stored outbounds never advance past 'queued' when the
  // message.sent / message.finalized webhook never lands (likely
  // the webhook URL on the Telnyx messaging profile — that portal
  // check is still owed). Re-check stuck-queued messages against
  // Telnyx directly, bounded per tick (5 lookups, 10-min staleness,
  // 1-hour re-check backoff). Dec 5, 2026 — dialer no-audio fix,
  // Hole 3: 10 lookups used to run here, each a Telnyx call with no
  // timeout, ahead of nothing — but the voice rescue runs FIRST, so
  // the bound exists to keep the whole tick inside its budget (a
  // tick killed by its own tail leaves the NEXT tick's voice rescue
  // waiting on a wedged invocation). 5/tick still catches up; the
  // reconcile is background work, not voice.
  try {
    summary.deliveryReconcile = await msgWebhook.reconcileQueuedStatuses(event, { now, maxPerTick: 5 });
  } catch (e) {
    summary.deliveryReconcileError = String((e && e.message) || e);
  }
  // Conversations-index repair (Dec 1, 2026 — Kevin Johnson): a thread
  // whose record survived but whose index entry was lost by a
  // concurrent write is invisible in the list/search. Fail-soft, same
  // pattern as the reconcile above: a repair failure is reported on
  // the summary and must never fail the sweep response.
  // Dec 5, 2026 — dialer no-audio fix, Hole 3: this block used to
  // run TWICE (a verbatim duplicate below it) — one run per tick
  // is enough; the duplicate doubled the per-tick cost for nothing.
  try {
    summary.conversationIndexRepair = await repairConversationIndex(event, { now });
  } catch (e) {
    summary.conversationIndexRepairError = String((e && e.message) || e);
  }
  // HighLevel DND mirror drain (Nov 27 2026): auto opt-out seals
  // enqueue in cc-bot-hook (the hot path cannot afford synchronous
  // HL calls) and this sweep drains them, bounded per tick (1
  // entry, 5s each). Dec 5, 2026 — dialer no-audio fix, Hole 3: 2
  // entries at 10s each used to run here — a 20s worst case inside
  // a 26s tick, ahead of nothing voice, but the tail is what killed
  // ticks (Dec 5: 499, ~13s). 1 entry/tick still drains a normal
  // queue in minutes; a burst just takes more ticks. Same fail-soft
  // pattern as the watchdog and the delivery reconcile above: a
  // drain failure is reported on the summary and must never fail
  // the sweep response. Entries that fail 5 times stay queued and
  // get an 'hl-sync-failed' watchdog flag — they are never silently
  // dropped.
  try {
    const hlSyncQueue = require('./cc-hl-sync-queue');
    summary.hlSyncQueue = await hlSyncQueue.drainQueue(event, { now, maxPerSweep: 1, entryTimeoutMs: 5000 });
  } catch (e) {
    summary.hlSyncQueueError = String((e && e.message) || e);
  }
  // F-5 opt-out sweep (Nov 30, 2026): the CC-thread equivalent of
  // playbook-system/optout-sweep.py — scans new inbound SMS since
  // the last watermark for opt-out intent and seals via cc-dnd.
  // Same fail-soft pattern as the drains above: a scan failure is
  // reported on the summary and must never fail the sweep response.
  // The sweep already runs 1/min, so opt-outs are caught within a
  // minute of landing — far inside the Python script's daily window.
  try {
    summary.optOut = await sweepOptOuts(event, { now });
  } catch (e) {
    summary.optOutError = String((e && e.message) || e);
  }
  // Heartbeat (Nov 30, 2026 deep fix): proves the 1/min sweep is
  // alive. The webhook flags a stale/missing heartbeat on the bell.
  // Written LAST so it proves the tick COMPLETED. Also resolves any
  // open 'sweep-stale' flags — a live sweep clears its own alarm.
  try {
    summary.botFixVersion = BOT_FIX_VERSION;
    await alerts.writeSweepHeartbeat(event, {
      botRetry: summary.botRetry || null,
      unevaluated: summary.unevaluated || null,
      optOut: summary.optOut || null,
      // Deep fix 2: the heartbeat is the only liveness proof the
      // webhook can read — a failed pairings load must be visible
      // there, not just in the (unread) console log.
      ...(summary.pairingsError ? { pairingsError: summary.pairingsError } : {}),
    });
    await alerts.resolveFlags(event, 'sweep-stale');
  } catch (e) { /* best-effort */ }
  return summary;
}

exports.handler = async (event) => {
  // Raw-401 (Dec 20): scheduled function — direct HTTP must carry
  // the scheduler shape, the tick secret, or an admin cookie.
  // The schedule itself is unchanged (passes with or without secret).
  {
    // Match cc-workflow-tick.js: Netlify's production scheduler sends
    // JSON {"next_run": "..."} without x-nf-event: schedule. Accept
    // either marker (supporting multiValueHeaders and base64 body),
    // while direct HTTP calls without secret or admin cookie still 401.
    const hdr = (n) => {
      const wanted = String(n).toLowerCase();
      for (const bag of [event && event.headers, event && event.multiValueHeaders]) {
        if (!bag) continue;
        for (const k of Object.keys(bag)) {
          if (String(k).toLowerCase() === wanted) {
            const v = bag[k];
            return Array.isArray(v) ? v[0] : v;
          }
        }
      }
      return '';
    };
    let hasNextRun = false;
    try {
      let raw = (event && event.body) || '';
      if (typeof raw !== 'string') raw = String(raw);
      if (event && event.isBase64Encoded) raw = Buffer.from(raw, 'base64').toString('utf8');
      const parsed = raw ? JSON.parse(raw) : null;
      hasNextRun = !!(parsed && typeof parsed.next_run === 'string' && parsed.next_run);
    } catch (e) { hasNextRun = false; }
    const scheduled = String(hdr('x-nf-event') || '').toLowerCase() === 'schedule' || hasNextRun;
    const secret = process.env.CC_TICK_SECRET || '';
    const secretOk = !!secret && hdr('x-cc-tick-secret') === secret;
    let adminOk = false;
    try { adminOk = require('./cc-auth').isAdmin(event); } catch (e) {}
    if (!scheduled && !secretOk && !adminOk)
      return { statusCode: 401, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }, body: JSON.stringify({ error: 'Not signed in.' }) };
  }
  try {
    const summary = await sweep(event);
    console.log('[cc-inbound-sweep] ' + JSON.stringify(summary));
    return {
      statusCode: 200,
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
      body: JSON.stringify(summary),
    };
  } catch (e) {
    // Deep fix 2 (Nov 30, 2026): a tick that throws used to leave
    // NOTHING — no heartbeat, no rescue, no flag — so a dead sweep
    // looked identical to a live one with nothing to do. The
    // heartbeat is still written (carrying the error, so it never
    // masquerades as a healthy tick) and a 'sweep-error' flag goes
    // on the bell. The scheduler firing is itself evidence; the
    // flag is the alarm.
    const errText = String((e && e.message) || e);
    console.error('[cc-inbound-sweep]', e);
    try {
      await alerts.writeSweepHeartbeat(event, { ok: false, error: errText });
    } catch (hbErr) { /* heartbeat is best-effort */ }
    try {
      await alerts.flagNotification(event, {
        type: 'sweep-error',
        key: 'sweep',
        phone: '',
        preview: 'Inbound sweep tick failed: ' + errText.slice(0, 120),
      });
    } catch (flagErr) { /* flag is best-effort */ }
    return {
      statusCode: 500,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ error: errText }),
    };
  }
};

exports.BOT_FIX_VERSION = BOT_FIX_VERSION;

exports._test = {
  sweep,
  sweepBotRetries,
  sweepUnevaluatedInbounds,
  preHoursRescueEligible,
  rescueWindowAt,
  constants: { BOT_RETRY_MAX_PER_TICK, BOT_RETRY_PER_RUN_MS, BOT_RETRY_DRAIN_BUDGET_MS, UNEVALUATED_MAX_ENQUEUE, UNEVALUATED_MAX_THREADS },
  etParts,
  sweepOptOuts,
  repairConversationIndex,
  convPreviewText,
  matchOptOut,
  setVoiceLib(v) {
    deps.voiceLib = v || null;
  },
  // Test-only bot-retry stores: {retryQueue, conversations} mem stores
  // (null restores the real Blobs stores).
  setBotRetryStores(s) {
    deps.botRetryStores = s || null;
  },
  setBotHook(h) {
    deps.botHook = h || null;
  },
  // Test-only opt-out stores: {conversations, enrollments, state} mem
  // stores (null restores the real Blobs stores).
  setOptOutStores(s) {
    deps.optOutStores = s || null;
  },
  reset() {
    deps.voiceLib = null;
    deps.botRetryStores = null;
    deps.optOutStores = null;
    deps.botHook = null;
  },
};

/* Reliability heartbeat (fail-open, gate-closed default) */
try{const _h=exports.handler;exports.handler=(event)=>require('./cc-reliability-integrate').heartbeat('inbound-sweep',()=>_h(event),{event});if(module.exports&&module.exports.handler)module.exports.handler=exports.handler;}catch(e){}
