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
// 30s Netlify limit for scheduled functions: a sweep is a handful of
// Blobs reads + at most a few Telnyx calls — well inside it.
'use strict';

const callApi = require('./cc-call-api');
const webhook = require('./telnyx-voice-webhook');
const msgWebhook = require('./telnyx-webhook');
const voiceDefault = require('./telnyx-voice-lib');

// ---- injectable voice actions (tests) ----
const deps = { voiceLib: null, botRetryStores: null };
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
const RING_END_MS = 120000; // case (d): ringing this long with no answer
// and no fallback leg in flight — every agent leg is past its 20s
// Telnyx timeout, so the pairing is definitively dead.
const BRIDGED_END_MS = 120 * 60 * 1000; // case (e): bridged this long
// with no update — no real seller call lasts 2 hours.

// Bot retry drain (Nov 30, 2026 — Sean Pumphrey root-cause fix): the
// webhook enqueues inbound messages whose bot hook timed out, threw,
// or returned unhandled (it still acks Telnyx 200, so no redelivery
// ever comes and FIX D never fires). This step re-runs the hook for
// each queued message. One entry per tick: a full bot round (LLM +
// send) can take ~20s and a scheduled function gets 30s — the queue
// drains one a minute, which is fast enough for a retry (the seller
// waits minutes, not never). The hook itself dedupes on 'already
// evaluated', so a late first run that actually completed can never
// double-reply; error trails are NOT decisions, so a failed run
// stays queued. Entries that fail 3 times are dropped with a
// 'bot-retry-exhausted' trail on the thread — never silently.
const BOT_RETRY_STORE = 'cc-bot-retry-queue';
const BOT_RETRY_MAX_PER_TICK = 1;
const BOT_RETRY_PER_RUN_MS = 20000;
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

async function appendBotRetryExhausted(conv, entry) {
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
}

async function sweepBotRetries(event, opts) {
  const botHook = require('./cc-bot-hook');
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
  const summary = { checked: 0, retried: 0, dropped: 0, alreadyDecided: 0, exhausted: 0, errors: [] };
  for (const key of keys.slice(0, BOT_RETRY_MAX_PER_TICK)) {
    try {
      const raw = await q.get(key);
      if (!raw) { try { await q.delete(key); } catch (e) {} continue; }
      let entry = null;
      try { entry = JSON.parse(raw); } catch (e) { entry = null; }
      if (!entry || !entry.key || !entry.messageId) {
        try { await q.delete(key); } catch (e) {}
        summary.dropped += 1;
        continue;
      }
      summary.checked += 1;
      const msg = { id: entry.messageId, body: entry.body || '', at: entry.at || 0, from: entry.from || '', to: entry.to || '' };
      // Already decided (the late first run completed after all)?
      // Drop the queue entry without re-running the bot.
      let thread = null;
      try { thread = await conv.get(entry.key, { type: 'json' }); } catch (e) { thread = null; }
      if (thread && botHook.hasBotDecisionFor(thread, msg)) {
        try { await q.delete(key); } catch (e) {}
        summary.dropped += 1; summary.alreadyDecided += 1;
        continue;
      }
      const timed = await withTimeout(botHook.processInbound(entry.key, event, msg), BOT_RETRY_PER_RUN_MS);
      if (timed.timedOut) {
        // The in-flight run may still complete and log its own
        // decision — leave the entry queued; the next tick's
        // pre-check drops it if a decision landed.
        entry.attempts = (entry.attempts || 0) + 1;
        entry.lastError = 'bot hook timed out after ' + BOT_RETRY_PER_RUN_MS + 'ms';
        if (entry.attempts >= BOT_RETRY_MAX_ATTEMPTS) {
          try { await q.delete(key); } catch (e) {}
          summary.dropped += 1; summary.exhausted += 1;
          await appendBotRetryExhausted(conv, entry);
        } else {
          try { await q.set(key, JSON.stringify(entry)); } catch (e) {}
        }
        continue;
      }
      if (timed.error) throw timed.error;
      const res = timed.value || {};
      // Ground truth is the thread: a decision now exists (or a reply
      // was sent)? The result action is only a fallback when the
      // fresh read fails — and 'bot-error' / 'opt-out-seal-failed'
      // outcomes are NOT decisions, so they stay queued.
      let fresh = null;
      try { fresh = await conv.get(entry.key, { type: 'json' }); } catch (e) { fresh = null; }
      const decidedByResult = res && res.handled && (
        res.action === 'already-evaluated'
        || res.action === 'sealed-opt-out'
        || res.action === 'skipped-sealed'
        || res.action === 'log-only'
        || res.action === 'bot-actions'
        // 'bot-local' is a decision only when its outcome is one:
        // 'generation-failed' / 'error' outcomes are failures, not
        // decisions — judge them by the SAME rule hasBotDecisionFor
        // uses (isBotDecisionEntry), never by a hardcoded list.
        || (res.action === 'bot-local' && botHook.isBotDecisionEntry({ type: 'bot-local', decision: 'bot-local: ' + (res.outcome || '') }))
      );
      const decided = (fresh && botHook.hasBotDecisionFor(fresh, msg)) || decidedByResult;
      if (decided) {
        try { await q.delete(key); } catch (e) {}
        summary.dropped += 1; summary.retried += 1;
        continue;
      }
      // Still no decision — keep queued, count the attempt.
      entry.attempts = (entry.attempts || 0) + 1;
      entry.lastError = (res && (res.reason || res.error)) || 'no bot decision';
      if (entry.attempts >= BOT_RETRY_MAX_ATTEMPTS) {
        try { await q.delete(key); } catch (e) {}
        summary.dropped += 1; summary.exhausted += 1;
        await appendBotRetryExhausted(conv, entry);
      } else {
        try { await q.set(key, JSON.stringify(entry)); } catch (e) {}
      }
    } catch (e) {
      summary.errors.push(key + ': ' + String((e && e.message) || e));
    }
  }
  return summary;
}

async function sweep(event, opts) {
  const o = opts || {};
  const now = typeof o.now === 'number' ? o.now : Date.now();
  const pairings = await callApi._thread.loadPairings(event);
  const calls = (pairings && pairings.calls) || {};
  let fallbackAttempted = 0;
  let fallbackBridged = 0;
  let answerRetried = 0;
  let bridgeRetried = 0;
  let skipped = 0;
  let ringEnded = 0;
  let bridgedEnded = 0;
  for (const [callId, rec] of Object.entries(calls)) {
    if (!rec || rec.direction !== 'inbound') continue;
    if (rec.status !== 'ringing') continue;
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
        // (An already-answered leg 422s here; that failure is
        // swallowed below and the bridge attempt still runs — the
        // leg may already be answered with its webhook lost.)
        if (!rec.sellerAnswered && (rec.inboundAnswerRetries || 0) < MAX_STALL_RETRIES) {
          rec.inboundAnswerRetries = (rec.inboundAnswerRetries || 0) + 1;
          try {
            await v.answer(rec.sellerLeg);
            rec.sellerAnswered = true;
            rec.sellerHuman = true;
            if (rec.lastError === 'inbound-answer-failed') rec.lastError = '';
            answerRetried += 1;
          } catch (e) {
            rec.lastError = 'inbound-answer-failed';
            console.error('[cc-inbound-sweep] inbound answer retry failed for ' + callId + ':', (e && e.message) || e);
          }
        }
        // 2. Answered but never bridged: re-issue the bridge with a
        // fresh command_id (a re-used id is silently ignored by
        // Telnyx). Success marks the pairing bridged; the inbound
        // call.bridged webhook, if it lands, agrees.
        if (rec.sellerAnswered && (rec.bridgeRetries || 0) < MAX_STALL_RETRIES) {
          rec.bridgeRetries = (rec.bridgeRetries || 0) + 1;
          try {
            await v.bridge(rec.sellerLeg, rec.agentLeg, {
              commandId: 'brg-retry-' + String(callId).slice(-8) + '-' + rec.bridgeRetries + '-' + now.toString(36),
            });
            rec.status = 'bridged';
            rec.wasBridged = true;
            rec.bridgedAt = rec.bridgedAt || now;
            rec.lastError = '';
            bridgeRetried += 1;
          } catch (e) {
            rec.lastError = 'bridge-failed';
            console.error('[cc-inbound-sweep] bridge retry failed for ' + callId + ':', (e && e.message) || e);
          }
        }
        rec.updatedAt = now;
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
    const ringEndMs = rec.route === 'sam' ? 45000 : RING_END_MS;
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
          await v.answer(rec.sellerLeg);
          rec.sellerAnswered = true;
          rec.sellerHuman = true;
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
        console.error('[cc-inbound-sweep] fallback AMD-timeout bridge failed for ' + callId + ':', (e && e.message) || e);
      }
      continue;
    }
    // (b) Ring budget spent with no answer and no fallback attempted:
    // the browser legs are dead (past their 20s timeout) whether or
    // not their hangup events arrived -> PSTN fallback (forced).
    if (!rec.fallbackAttempted && ageMs > RING_BUDGET_MS) {
      const result = await webhook.attemptPstnFallback(event, callId, { force: true });
      if (result && result.attempted) fallbackAttempted += 1;
      else skipped += 1;
      // attemptPstnFallback re-loads + saves; re-read our copy so
      // the final save below does not clobber its mutations.
      const fresh = await callApi._thread.loadPairings(event);
      if (fresh && fresh.calls && fresh.calls[callId]) pairings.calls[callId] = fresh.calls[callId];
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
  await callApi._thread.savePairings(pairings, event);
  const summary = { ok: true, fallbackAttempted, fallbackBridged, answerRetried, bridgeRetried, skipped, ringEnded, bridgedEnded };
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
  // Workflow engine tick (Nov 27, 2026, NC test run): same pattern as
  // the watchdog above — the sweep already runs 1/min, so this wires
  // the workflow tick with no new schedule, no new secret, no new
  // cron. The tick had no caller in production (no Netlify schedule,
  // no cron job), so enrolled contacts queued forever and nothing ever
  // sent. The tick's HTTP endpoint stays secret-gated for external
  // callers; this in-process call needs no header. A tick failure is
  // reported on the summary and must never fail the sweep response.
  try {
    const engine = require('./cc-workflow-engine');
    summary.workflowTick = await engine.tick(now, event);
  } catch (e) {
    summary.workflowTickError = String((e && e.message) || e);
  }
  // Delivery reconciliation (FIX E, Nov 27 2026 — "0 SENT TODAY"):
  // stored outbounds never advance past 'queued' when the
  // message.sent / message.finalized webhook never lands (likely
  // the webhook URL on the Telnyx messaging profile — that portal
  // check is still owed). Re-check stuck-queued messages against
  // Telnyx directly, bounded per tick (10 lookups, 10-min staleness,
  // 1-hour re-check backoff). Same fail-soft pattern as the watchdog
  // and the workflow tick above: a reconcile failure is reported on
  // the summary and must never fail the sweep response.
  try {
    summary.deliveryReconcile = await msgWebhook.reconcileQueuedStatuses(event, { now });
  } catch (e) {
    summary.deliveryReconcileError = String((e && e.message) || e);
  }
  // HighLevel DND mirror drain (Nov 27 2026): auto opt-out seals
  // enqueue in cc-bot-hook (the hot path cannot afford synchronous
  // HL calls) and this sweep drains them, bounded per tick (2
  // entries, 10s each). Same fail-soft pattern as the watchdog and
  // the delivery reconcile above: a drain failure is reported on
  // the summary and must never fail the sweep response. Entries
  // that fail 5 times stay queued and get an 'hl-sync-failed'
  // watchdog flag — they are never silently dropped.
  try {
    const hlSyncQueue = require('./cc-hl-sync-queue');
    summary.hlSyncQueue = await hlSyncQueue.drainQueue(event, { now });
  } catch (e) {
    summary.hlSyncQueueError = String((e && e.message) || e);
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
  return summary;
}

exports.handler = async (event) => {
  try {
    const summary = await sweep(event);
    console.log('[cc-inbound-sweep] ' + JSON.stringify(summary));
    return {
      statusCode: 200,
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
      body: JSON.stringify(summary),
    };
  } catch (e) {
    console.error('[cc-inbound-sweep]', e);
    return {
      statusCode: 500,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ error: String((e && e.message) || e) }),
    };
  }
};

exports._test = {
  sweep,
  sweepBotRetries,
  setVoiceLib(v) {
    deps.voiceLib = v || null;
  },
  // Test-only bot-retry stores: {retryQueue, conversations} mem stores
  // (null restores the real Blobs stores).
  setBotRetryStores(s) {
    deps.botRetryStores = s || null;
  },
  reset() {
    deps.voiceLib = null;
    deps.botRetryStores = null;
  },
};
