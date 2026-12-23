// netlify/functions/telnyx-webhook.js
// Receives Telnyx messaging webhooks for the standalone Command Center
// and maintains the conversation store the Conversations UI reads.
//
// Events handled (Telnyx API v2 webhook envelope: {data:{event_type,
// payload}}):
//   message.received  -> append inbound message to the contact's thread,
//                        bump unread, refresh the thread index; then
//                        AWAIT cc-bot-hook.processInbound(key) (bounded,
//                        BOT_HOOK_TIMEOUT_MS) — Phase 5 bot adapter,
//                        direct module call, the same pattern
//                        cc-workflow-tick.js uses for the engine. The
//                        await is load-bearing: fire-and-forget let the
//                        Lambda freeze on the 200 and kill the in-flight
//                        LLM call + send (Nov 26, 2026 — two live Paula
//                        texts, bot silent). The bot hook NEVER fails
//                        the webhook ack (timeout/error only logs).
//   message.sent      -> outbound message status -> 'sent'
//   message.finalized -> outbound terminal status from payload.to[].status
//                        ('delivered' -> delivered; 'delivery_failed' /
//                        'failed' / 'sending_failed' -> failed + reason)
//   message.failed    -> outbound status -> 'failed' + reason (defensive;
//                        Telnyx normally reports failures via finalized)
//
// Store (Netlify Blobs, store 'cc-conversations'):
//   <phoneDigits>  -> {phone, name, market, unread, updatedAt,
//                      messages: [{id, dir:'in'|'out', body, status, at,
//                                  from, to, failureReason?}]}
//   index          -> {updatedAt, threads: {<phoneDigits>: {phone, name,
//                      market, preview, lastAt, lastDir, unread}}}
// Message status values: queued | sent | delivered | failed | received
// (inbound). Status never moves backwards (delivered stays delivered).
//
// Signature verification: Telnyx signs webhooks with Ed25519 — headers
// 'telnyx-signature-ed25519' + 'telnyx-timestamp', signed content is
// "<timestamp>|<raw body>", public key in TELNYX_PUBLIC_KEY (base64).
// FAIL CLOSED (Dec 23, 2026): TELNYX_PUBLIC_KEY must be set in
// Netlify env. Missing/malformed key or bad signature = the event
// is refused (503/400) and nothing is processed — never unverified.
'use strict';

const crypto = require('crypto');

let blobs = null;
try {
  blobs = require('@netlify/blobs');
} catch (e) {
  blobs = null;
}

const lib = require('./telnyx-lib');
const botHook = require('./cc-bot-hook');
const push = require('./cc-push');

// Deep fix (Nov 30, 2026): shared bot-failure alerting — a failed
// retry enqueue or an unwritable 'bot-missed' trail raises a bell
// flag instead of dying in a console line. Never throws.
const alerts = require('./cc-bot-alerts');
const BOT_FIX_VERSION = alerts.BOT_FIX_VERSION;

const STORE_NAME = 'cc-conversations';
const INDEX_KEY = 'index';
const MAX_MESSAGES_PER_THREAD = 500;

// Bound on the bot-hook await (Nov 26, 2026 silent-bot fix). Budget
// math (Nov 27, 2026 fix): cold build ~3–5s + LLM abort at 15s
// (bot/src/llm.js llmTimeoutMs, default 15000 — the old 25s default
// is why a slow reply was abandoned at 22s with no reply and no
// botLog entry: 25s + ~1s send > 22s) + ~1s for the Telnyx send fits
// inside 22s with margin; the push await below is bounded ~3s inside
// cc-push, so the worst case stays inside the 26s function budget
// (netlify.toml [functions."telnyx-webhook"]). On timeout the webhook
// still acks 200 — and a slow first attempt CAN double-reply (Dec 5,
// 2026, David Seng: TWO concurrent evaluations of ONE inbound, the
// second one's step-0.5 read landing before the first run's reply /
// decision was visible, so it generated a second, different reply —
// both Delivered. Portal-verified the same day: Telnyx made EXACTLY
// ONE delivery attempt (Failed, "No Response", 10s) and did NOT
// redeliver; the sweep did not exist yet; one webhook URL. The
// trigger of the second evaluation is NOT identified from code or
// the available evidence (a Telnyx retry not visible in the portal
// slice read, a manual replay, or a platform duplicate invocation
// are all still open — the cc-bot-hook / cc-bot-diag log check for
// 4:45–4:47 PM is still owed). The double-reply is prevented by
// three trigger-agnostic layers, NOT by applyEvent dedupe alone:
// the evaluating claim (cc-bot-hook clause (d): a fresh claim
// blocks a second generation) + the in-flight guard in applyEvent
// below (a redelivery inside BOT_IN_FLIGHT_MS of the inbound never
// re-runs the hook) + the per-inbound send-once lock in
// CcClient.sendSms / sendReply (a second send for the same inbound
// id is suppressed at send time, whatever the two texts say —
// the backstop when the claim is invisible to the second run).
const BOT_HOOK_TIMEOUT_MS = 22000;

// In-flight guard (Dec 5, 2026 — David double-reply fix): a second
// evaluation landing within this window of the inbound's received
// time is a retry of a first run still inside its 22s hook budget
// (Telnyx redelivery, sweep retry, or manual replay — the guard
// does not care which). applyEvent must not re-run the hook for
// it — the claim (clause (d)) is the primary guard; this covers
// the replica-lag case where the retry's read cannot see the claim
// yet. If the first run actually died, the sweep's unevaluated scan
// (2–15 min) rescues the message.
const BOT_IN_FLIGHT_MS = 30 * 1000;

// Test-only bot-hook override (see _test.setBotHook below).
let botHookOverride = null;

// Test-only Telnyx lookup fetch (see _test.setTelnyxFetch): the
// reconciliation sweep calls lib.getMessage with it when set.
const deps = { telnyxFetch: null };

// hasBotDecisionFor (FIX D, Nov 27 2026; error-exclusion Nov 30 2026):
// did the bot already evaluate this inbound? Single source of truth
// lives in cc-bot-hook.js (same module the webhook already requires)
// — the webhook, the hook's own step 0.5 guard, and the sweep retry
// all share it, so "already evaluated" can never drift between them.
// Error trails are NOT decisions (see the hook): a bot error stays
// retryable instead of permanently blocking the FIX D redelivery.
const hasBotDecisionFor = botHook.hasBotDecisionFor;

// Bounded await — same race pattern as cc-push.withTimeout: the
// timeout resolves {timedOut:true} while the underlying promise keeps
// running; a rejection is reported as {timedOut:false, error} so the
// race itself never rejects and a late failure can't surface as an
// unhandled rejection after the timeout wins.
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

// Bot retry queue (Nov 30, 2026 — Sean Pumphrey root-cause fix): when
// the hook times out, throws, or returns unhandled, the webhook still
// acks Telnyx 200 — so Telnyx never redelivers, FIX D never fires, and
// the message is lost forever with nothing visible anywhere. Enqueue
// the message for the 1/min cc-inbound-sweep retry and leave a visible
// 'bot-missed' trail on the thread. Best-effort only: a queue failure
// must never fail the webhook response. The sweep drops the entry the
// moment the thread shows a bot decision, and the hook's own step 0.5
// guard ('already evaluated') means a late first run that actually
// completed can never double-reply.
const BOT_RETRY_STORE = 'cc-bot-retry-queue';
let retryStoreFactory = null;
function botRetryStore(event) {
  if (retryStoreFactory) return retryStoreFactory();
  if (!blobs) throw new Error('The @netlify/blobs module is not installed.');
  try {
    if (typeof blobs.connectLambda === 'function') blobs.connectLambda(event);
  } catch (e) { /* best-effort */ }
  return blobs.getStore(BOT_RETRY_STORE);
}
async function enqueueBotRetry(event, key, message, lastError) {
  try {
    const store = botRetryStore(event);
    const id = (message && message.id) || ('in-' + Date.now());
    await store.set(String(id), JSON.stringify({
      key,
      messageId: String(id),
      body: (message && message.body) || '',
      from: (message && message.from) || '',
      to: (message && message.to) || '',
      at: (message && message.at) || Date.now(),
      attempts: 0,
      enqueuedAt: Date.now(),
      lastError: String(lastError || ''),
    }));
  } catch (e) {
    console.error('[telnyx-webhook] could not enqueue bot retry for ' + key + ':', String((e && e.message) || e));
    // Deep fix (Nov 30, 2026): an unenqueued miss has no retry and
    // no trail — flag it on the bell so it is never invisible. The
    // sweep's unevaluated-inbound scan is the backstop, but the flag
    // is the immediate alarm.
    try {
      await alerts.flagNotification(event, {
        type: 'bot-retry-enqueue-failed',
        key: String(key),
        phone: '+' + String(key),
        preview: 'Bot retry could not be queued for an inbound — no retry will fire (' + String((e && e.message) || e).slice(0, 80) + ')',
        messageId: (message && message.id) || null,
      });
    } catch (flagErr) { /* flag is best-effort */ }
  }
}
async function appendBotMissedTrail(event, key, message, reason) {
  // Deep fix (Nov 30, 2026): the trail is the only record the sweep
  // can see — retry the write 3 times instead of failing once, and
  // if it still cannot be written, flag it on the bell. A miss with
  // no trail and no queue entry used to be completely invisible.
  let lastErr = null;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const s = convStore(event);
      const thread = await loadThread(s, key);
      // Merge known inbound (Dec 13, 2026): a lagging reload must
      // never save a thread without the message this trail is about.
      if (message && message.id && !thread.messages.some((m) => m && m.id === message.id)) {
        thread.messages.push({ id: message.id, dir: 'in', body: String(message.body || ''), status: 'received', at: message.at || Date.now(), from: message.from || ('+' + key), to: message.to || '' });
      }
      if (message && message.to) {
        if (!thread.ourNumber) { try { thread.ourNumber = lib.toE164(message.to); } catch (e) { thread.ourNumber = message.to; } }
        if (!thread.market) thread.market = marketForOurNumber(thread.ourNumber);
      }
      if (!Array.isArray(thread.botLog)) thread.botLog = [];
      thread.botLog.push({
        at: Date.now(),
        type: 'bot-missed',
        decision: 'bot-missed: ' + reason,
        inbound: (message && message.body) || '',
        messageId: (message && message.id) || null,
      });
      thread.updatedAt = Date.now();
      await saveThread(s, thread);
      return { ok: true };
    } catch (e) {
      lastErr = e;
    }
  }
  console.error('[telnyx-webhook] could not write bot-missed trail for ' + key + ' after 3 attempts:', String((lastErr && lastErr.message) || lastErr));
  try {
    await alerts.flagNotification(event, {
      type: 'bot-missed-no-trail',
      key: String(key),
      phone: '+' + String(key),
      preview: 'Bot miss could not be recorded on the thread (' + String(reason || '').slice(0, 80) + ') — check the retry queue',
      messageId: (message && message.id) || null,
      reason: String(reason || ''),
    });
  } catch (flagErr) { /* flag is best-effort */ }
  return { ok: false, error: String((lastErr && lastErr.message) || lastErr) };
}

// ---- store access (overridable for tests) ----
let storeFactory = null;
function convStore(event) {
  if (storeFactory) return storeFactory();
  if (!blobs) throw new Error('The @netlify/blobs module is not installed.');
  try {
    if (typeof blobs.connectLambda === 'function') blobs.connectLambda(event);
  } catch (e) { /* best-effort */ }
  return blobs.getStore(STORE_NAME);
}

async function readJson(s, key) {
  try {
    const v = await s.get(key, { type: 'json' });
    return v && typeof v === 'object' ? v : null;
  } catch (e) {
    return null;
  }
}
async function writeJson(s, key, obj) {
  await s.set(key, JSON.stringify(obj), { contentType: 'application/json' });
}

function emptyThread(phoneE164, key) {
  return { phone: phoneE164, key, name: '', market: '', unread: 0, updatedAt: 0, messages: [] };
}
async function loadThread(s, key) {
  const t = await readJson(s, key);
  if (t && Array.isArray(t.messages)) return t;
  return emptyThread('+' + key, key);
}
// Word-safe preview (Dec 1, 2026 — Conversations parity): the
// thread-list preview is user-facing text, so a hard slice(0, 120)
// that cuts a word in half ("Anal") is a visible defect. Truncate
// at the last word boundary inside the limit and mark the cut with
// an ellipsis; a text that fits is returned whole (whitespace
// collapsed). Same rule as cc-conversations-api.js (list previews),
// cc-watchdog.js (flag previews) and cc-push.js (phone banners) —
// duplicated, not imported, like the ET helpers.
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
// Last MANUAL outbound timestamp (Dec 1, 2026 — Conversations
// parity, "Manual Messages" sort): the newest message with
// dir 'out' AND kind 'manual' — the kind the Conversations
// composer stamps on a human send (cc-conversations-api.js).
// Webhook receipt updates and inbound messages never count.
// Same helper shape as cc-conversations-api.js — duplicated,
// not imported, like previewText. 0 when none.
function lastManualAtOf(messages) {
  let at = 0;
  for (const m of messages || []) {
    if (m && m.dir === 'out' && m.kind === 'manual' && typeof m.at === 'number' && m.at > at) at = m.at;
  }
  return at;
}
const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));
async function saveThread(s, thread) {
  // Merge-atomic (§3): re-read immediately before writing and union
  // messages by id, so a concurrent writer's messages (e.g. the bot
  // appending its reply while a delivery receipt lands) are never
  // wiped by this write. In-memory entries win on an id conflict;
  // dnd is OR (a seal is never unwritten here); unread takes the max
  // (the webhook only ever bumps it — never lower it here).
  let fresh = await readJson(s, thread.key);
  // REFUSE TO SHRINK (Dec 13, 2026 — buyer inbound wipe): lagging
  // read + zero-message in-memory copy = blind overwrite. Retry,
  // then abort; stored thread stands.
  if (!fresh && (!Array.isArray(thread.messages) || thread.messages.length === 0)
      && ((Array.isArray(thread.botLog) && thread.botLog.length) || thread.updatedAt)) {
    for (let i = 0; i < 3 && !fresh; i++) { await sleepMs(150); fresh = await readJson(s, thread.key); }
    if (!fresh) {
      console.error('[telnyx-webhook] saveThread aborted for ' + thread.key + ': empty in-memory thread, stored record unreadable (lag) — refusing to shrink');
      return { aborted: true, reason: 'refuse-to-shrink' };
    }
  }
  if (fresh && Array.isArray(fresh.messages)) {
    const byId = new Map();
    for (const m of fresh.messages) if (m && m.id) byId.set(m.id, m);
    for (const m of thread.messages) if (m && m.id) byId.set(m.id, m);
    // Dec 5, 2026 (Janel double-text fix): drop a stored 'cc-<uuid>'
    // queued ghost whose send already landed under its Telnyx id —
    // the renamed record keeps the local id in `localId`, so any
    // cc- entry named by another message's localId is that message
    // before its rename. A cc- entry with NO localId link is
    // ambiguous (send in flight, or crashed before the rename) and
    // is never dropped here. Mirrors cc-bot-hook.js saveThread.
    const localIds = new Set();
    for (const m of byId.values()) if (m && m.localId) localIds.add(String(m.localId));
    for (const id of [...byId.keys()]) {
      if (String(id).startsWith('cc-') && localIds.has(String(id))) byId.delete(id);
    }
    const merged = [...byId.values()];
    const tripleOf = (m) => (m.dir || '') + '|' + (m.at || '') + '|' + String(m.body || '');
    const seenTriples = new Set(merged.map(tripleOf));
    for (const src of [fresh.messages, thread.messages]) {
      for (const m of src) {
        if (!m || m.id) continue;
        const t = tripleOf(m);
        if (!seenTriples.has(t)) {
          merged.push(m);
          seenTriples.add(t);
        }
      }
    }
    merged.sort((a, b) => (a.at || 0) - (b.at || 0));
    thread.messages = merged;
    if (fresh.dnd === true) thread.dnd = true;
    thread.unread = Math.max(fresh.unread || 0, thread.unread || 0);
    thread.updatedAt = Math.max(fresh.updatedAt || 0, thread.updatedAt || 0);
    if (!thread.phone && fresh.phone) thread.phone = fresh.phone;
    if (!thread.market && fresh.market) thread.market = fresh.market;
    if (!thread.name && fresh.name) thread.name = fresh.name;
    if (!thread.ourNumber && fresh.ourNumber) thread.ourNumber = fresh.ourNumber;
  }
  if (thread.messages.length > MAX_MESSAGES_PER_THREAD) {
    thread.messages = thread.messages.slice(-MAX_MESSAGES_PER_THREAD);
  }
  await writeJson(s, thread.key, thread);
  // refresh index entry — from the last REAL message, never a note:
  // a Sam note / draft suggestion / DND system line must never become
  // the thread preview (the api saveThread and cc-sam-store already
  // skip notes; this one did not, so a later webhook write could
  // overwrite a good preview with a note). Dec 1, 2026: the loop
  // also skips kind 'dnd-event' now — a DND seal written via the
  // webhook used to flip lastStatus to '' and hide the thread from
  // the Failed filter.
  const idx = (await readJson(s, INDEX_KEY)) || { updatedAt: 0, threads: {} };
  let last = null;
  for (let i = thread.messages.length - 1; i >= 0; i--) {
    const cand = thread.messages[i];
    if (cand && cand.kind !== 'note' && cand.kind !== 'suggestion' && cand.kind !== 'dnd-event') { last = cand; break; }
  }
  idx.threads[thread.key] = {
    phone: thread.phone,
    name: thread.name || '',
    market: thread.market || '',
    preview: last ? previewText(last.body, 120) : '',
    lastAt: last ? last.at : thread.updatedAt || 0,
    lastDir: last ? last.dir : null,
    lastStatus: last ? (last.status || '') : '',
    // Dec 1, 2026 — Conversations parity ("Manual Messages" sort):
    // ms epoch of the last MANUAL outbound (kind 'manual'), else 0.
    lastManualAt: lastManualAtOf(thread.messages),
    unread: thread.unread || 0,
  };
  idx.updatedAt = Date.now();
  await writeJson(s, INDEX_KEY, idx);
}

// Which market does one of OUR numbers belong to? (Pools are empty until
// numbers are purchased; unknown numbers leave the market as-is.)
function marketForOurNumber(e164) {
  // Buyer numbers first (Dec 13, 2026): they label the thread with
  // their market even though they stay out of SENDER_POOLS.
  const buyerMarket = lib.buyerMarketForNumber(e164);
  if (buyerMarket) return buyerMarket;
  for (const [market, pool] of Object.entries(lib.SENDER_POOLS)) {
    if (pool.includes(e164)) return market;
  }
  return '';
}

// Status ordering so late/duplicate webhooks never move a message
// backwards (e.g. a 'sent' event arriving after 'delivered').
const STATUS_RANK = { queued: 0, sent: 1, delivered: 2, failed: 2, received: 2 };
function applyStatus(msg, status, failureReason) {
  const cur = STATUS_RANK[msg.status] != null ? STATUS_RANK[msg.status] : 0;
  const nxt = STATUS_RANK[status];
  if (nxt == null) return false;
  if (msg.status === 'delivered' && status !== 'delivered') return false;
  if (nxt < cur) return false;
  msg.status = status;
  if (status === 'failed') msg.failureReason = failureReason || msg.failureReason || 'Delivery failed';
  return true;
}

function failureReasonFrom(payload) {
  const to = (payload && payload.to && payload.to[0]) || {};
  const errs = to.errors || payload.errors || [];
  if (errs.length) {
    const e = errs[0] || {};
    // The carrier error CODE (30003 / 30005 / 30006 …) is recorded
    // alongside the detail text (Nov 28, 2026): a bare detail string
    // loses the code the retry triage and the failure census read
    // by. Detail without a code still records as before.
    const code = e.code != null ? String(e.code) : '';
    const detail = e.detail || e.title || '';
    if (code && detail) return code + ': ' + detail;
    return detail || code || 'Delivery failed';
  }
  return 'Delivery failed';
}

// Map a message.finalized payload to {status, failureReason?}.
function finalizedStatus(payload) {
  const to = (payload && payload.to && payload.to[0]) || {};
  const st = String(to.status || payload.status || '').toLowerCase();
  if (st === 'delivered') return { status: 'delivered' };
  if (st === 'delivery_failed' || st === 'failed' || st === 'sending_failed' || st === 'invalid') {
    return { status: 'failed', failureReason: failureReasonFrom(payload) };
  }
  if (st === 'sent') return { status: 'sent' };
  // delivery_unverified (Nov 28, 2026): Telnyx accepted the message
  // but the carrier never confirmed delivery. It WAS sent — leaving
  // it 'queued' would hold it in "awaiting delivery" forever (and
  // the reconcile sweep could never map it either). 'sent' is the
  // honest terminal-ish state; it is not a failure.
  if (st === 'delivery_unverified') return { status: 'sent' };
  return null;
}

// ---- core event application (pure store logic; unit-tested) ----
async function applyEvent(s, evt, event) {
  const type = evt && evt.event_type;
  const payload = (evt && evt.payload) || {};
  const msgId = payload.id || null;

  if (type === 'message.received') {
    const from = payload.from && payload.from.phone_number;
    const to0 = payload.to && payload.to[0] && payload.to[0].phone_number;
    if (!from) return { handled: false, reason: 'no from' };
    const key = lib.phoneKey(from);
    const thread = await loadThread(s, key);
    thread.phone = lib.toE164(from);
    if (to0) {
      // The number the seller wrote TO is the number we text them
      // from — the Conversations UI shows it as "Texting from".
      try {
        thread.ourNumber = lib.toE164(to0);
      } catch (e) {
        thread.ourNumber = to0;
      }
      const m = marketForOurNumber(lib.toE164(to0));
      if (m) thread.market = m;
    }
    if (msgId && thread.messages.some((m) => m.id === msgId)) {
      // Telnyx retries webhooks — but a retry is NOT always a
      // duplicate evaluation (FIX D, Nov 27 2026): the first attempt
      // may have stored the message and then never run the hook (or
      // run it and left no botLog — the Stephanie '325k' class). Run
      // the hook again when no bot decision exists for this message
      // id; dedupe on 'already evaluated', not 'already stored'.
      const inboundMsg = thread.messages.find((m) => m.id === msgId);
      const evaluated = hasBotDecisionFor(thread, inboundMsg);
      // In-flight guard (Dec 5, 2026 — David double-reply fix): a
      // second evaluation landing within BOT_IN_FLIGHT_MS of the
      // inbound is a retry of a first run still inside its 22s hook
      // budget — do NOT re-run the hook for it. The evaluating claim
      // (clause (d)) is the primary guard; this covers the
      // replica-lag case where the retry's read cannot see the claim
      // yet. If the first run actually died, the sweep's unevaluated
      // scan (2–15 min) rescues the message — a 2-minute delay beats
      // a double text.
      const inFlight = !evaluated && inboundMsg && inboundMsg.at && (Date.now() - inboundMsg.at) < BOT_IN_FLIGHT_MS;
      return {
        handled: true,
        duplicate: true,
        thread: key,
        needsBotRetry: !evaluated && !inFlight,
        inFlight: !!inFlight,
        message: inboundMsg
          ? { id: inboundMsg.id, body: inboundMsg.body, at: inboundMsg.at, to: inboundMsg.to, from: inboundMsg.from }
          : null,
      };
    }
    const appended = {
      id: msgId || 'in-' + Date.now(),
      dir: 'in',
      body: String(payload.text || ''),
      status: 'received',
      at: Date.parse(payload.received_at || '') || Date.now(),
      from: thread.phone,
      to: to0 || '',
    };
    thread.messages.push(appended);
    thread.unread = (thread.unread || 0) + 1;
    thread.updatedAt = Date.now();
    await saveThread(s, thread);
    return {
      handled: true,
      thread: key,
      name: thread.name,
      phone: thread.phone,
      preview: previewText(payload.text, 120),
      // FIX A: the exact inbound just stored — processInbound trusts
      // this instead of re-reading a possibly lagging replica.
      message: { id: appended.id, body: appended.body, at: appended.at, to: appended.to, from: appended.from },
    };
  }

  if (type === 'message.sent' || type === 'message.finalized' || type === 'message.failed') {
    const to0 = payload.to && payload.to[0] && payload.to[0].phone_number;
    if (!to0 || !msgId) return { handled: false, reason: 'no to/id' };
    const key = lib.phoneKey(to0);
    const thread = await loadThread(s, key);
    const msg = thread.messages.find((m) => m.id === msgId);
    let target = null;
    if (type === 'message.sent') target = { status: 'sent' };
    else if (type === 'message.failed') target = { status: 'failed', failureReason: failureReasonFrom(payload) };
    else target = finalizedStatus(payload);
    if (!target) {
      console.error('[telnyx-webhook] ' + type + ' for message id ' + msgId + ' to ' + to0 + ' — unmapped finalized status: ' + JSON.stringify((payload.to && payload.to[0] && payload.to[0].status) || payload.status || ''));
      return { handled: false, reason: 'unmapped finalized status' };
    }
    if (!msg) {
      // Dec 1, 2026 (status truth): the receipt arrived before the
      // send was stored — a race, not a bad id. STASH it as a
      // pending receipt (telnyx-lib) instead of dropping it: the
      // send path applies it the moment the message exists, and
      // the reconcile sweep is the backstop. The return shape is
      // unchanged apart from the additive receiptStashed flag, and
      // the handler still answers 200 (Telnyx must not retry a
      // receipt that is now safely stashed).
      let stashed = false;
      try {
        stashed = await lib.stashPendingReceipt(s, msgId, target);
      } catch (e) {
        console.error('[telnyx-webhook] stashPendingReceipt failed for ' + msgId + ':', String((e && e.message) || e));
      }
      console.error('[telnyx-webhook] ' + type + ' for unknown message id ' + msgId + ' to ' + to0 + ' — message not in store yet, receipt ' + (stashed ? 'stashed' : 'NOT stashed'));
      return { handled: false, reason: 'message not in store yet', receiptStashed: stashed, thread: key };
    }
    const changed = applyStatus(msg, target.status, target.failureReason);
    if (changed) {
      thread.updatedAt = Date.now();
      await saveThread(s, thread);
      if (msg.status === 'delivered' || msg.status === 'failed') {
        // Delivery landed — clear any stuck-send bell flag. The
        // store handle here is the conversations store; the alerts
        // module resolves against its own store via event-less
        // factories in tests and Blobs in prod. Best-effort.
        try { await resolveStuckSend(event || null, thread); } catch (e) { /* best-effort */ }
      }
    }
    return { handled: true, changed, thread: key };
  }

  return { handled: false, reason: 'unhandled event type: ' + type };
}

// ---- delivery reconciliation (FIX E, Nov 27 2026; extended Dec 1 2026) ----
// Stored outbounds never advance past 'queued'/'sent' when the
// message.sent / message.finalized webhook never lands — the "0
// SENT TODAY" class. The status branch above is verified correct in
// code, so the likely break is upstream (the webhook URL configured
// on the Telnyx messaging profile — that portal check is still owed
// and cannot be fixed from code) plus a race with no retry: a
// receipt that arrives before the send is stored is now STASHED as
// a pending receipt (telnyx-lib) instead of dropped, and this sweep
// applies it. This sweep re-checks unconfirmed outbounds against
// Telnyx directly (GET /v2/messages/{id}) and advances them through
// the same finalizedStatus/applyStatus path the webhook uses.
//
// Dec 1, 2026 (status truth): sends are now appended 'sent', so the
// sweep covers status 'sent' too — an unconfirmed 'sent' is a
// message awaiting delivery confirmation, and Troy wants it
// Delivered promptly, not 10 minutes later. STALE_MS drops 10 min
// -> 3 min (the webhook normally confirms in seconds; 3 min stale
// means it missed). 'advanced' counts only messages whose stored
// status actually MOVED (a Telnyx 'sent' on an already-'sent'
// message is not progress). Bounded per tick (the 1/min
// cc-inbound-sweep calls it): only messages unconfirmed longer than
// STALE_MS, only recent traffic, at most MAX_PER_TICK lookups, and a
// message is not re-asked more often than RECHECK_MS — a Telnyx-side
// 'queued' that never terminalizes must not burn a lookup every
// minute forever. Messages whose id never reached Telnyx ('pending-*'
// / 'in-*' placeholders) are skipped — there is nothing to look up.
// stillQueued counts messages STILL awaiting delivery confirmation
// (queued or sent) after this pass — the field name is kept for the
// sweep summary / watcher readers.
const RECONCILE_STALE_MS = 3 * 60 * 1000;
const RECONCILE_RECHECK_MS = 60 * 60 * 1000;
// Dec 18, 2026: an Amber text sat Sent/awaiting 66+ min with KPI
// queued 1 and NO bell flag — reconcile checked at 3 min, Telnyx
// still said sent, the 1-hour recheck backoff hid it, and nothing
// ever flagged. Past 15 min unconfirmed (queued or sent, incl. a
// local cc- record that never got a carrier id) the bell gets ONE
// 'stuck-send' flag per contact (eventAt = message time); delivery
// or failure resolves it. Flagging does not consume a lookup slot
// and is not gated by the recheck backoff.
const STUCK_SEND_MS = 15 * 60 * 1000;
async function flagStuckSend(event, thread, m, now) {
  try {
    const ageMin = Math.floor((now - (m.at || now)) / 60000);
    await alerts.flagNotification(event, {
      type: 'stuck-send',
      key: String(thread.key || ''),
      phone: thread.phone || '',
      name: thread.name || '',
      market: thread.market || '',
      messageId: String(m.id || ''),
      eventAt: m.at || now,
      preview: 'Text stuck on ' + (m.status === 'queued' ? 'Queued' : 'Sent') +
        ' for ' + ageMin + ' min — no delivery confirmation yet',
    });
    return true;
  } catch (e) { return false; }
}
async function resolveStuckSend(event, thread) {
  try {
    if (alerts.resolveFlagsForKey) {
      await alerts.resolveFlagsForKey(event, 'stuck-send', String(thread.key || ''));
    }
  } catch (e) { /* bell is best-effort */ }
}
const RECONCILE_MAX_PER_TICK = 10;
const RECONCILE_WINDOW_MS = 48 * 60 * 60 * 1000;

async function reconcileQueuedStatuses(event, opts) {
  const o = opts || {};
  const now = typeof o.now === 'number' ? o.now : Date.now();
  const maxPerTick = typeof o.maxPerTick === 'number' ? o.maxPerTick : RECONCILE_MAX_PER_TICK;
  const fetchImpl = o.fetchImpl || deps.telnyxFetch || globalThis.fetch;
  const apiKey = o.apiKey || process.env.TELNYX_API_KEY;
  if (!apiKey) return { ok: false, reason: 'TELNYX_API_KEY not configured', checked: 0, advanced: 0, stillQueued: 0, failed: 0, pendingApplied: 0, ghostHealed: 0, skippedLocal: 0, checkedIds: [] };
  const s = convStore(event);
  const idx = (await readJson(s, INDEX_KEY)) || { threads: {} };
  const keys = Object.keys(idx.threads || {});
  let checked = 0;
  let advanced = 0;
  let stillQueued = 0;
  let failed = 0;
  let pendingApplied = 0;
  let ghostHealed = 0;
  let skippedLocal = 0;
  let stuckFlagged = 0;
  const checkedIds = [];
  for (const key of keys) {
    if (checked >= maxPerTick) break;
    const thread = await loadThread(s, key);
    let dirty = false;
    // Dec 5, 2026 (Janel double-text fix): heal a stored 'cc-<uuid>'
    // queued ghost whose send already landed under its Telnyx id
    // (the renamed record carries the local id in `localId`). The
    // ghost can never heal by lookup — a cc-uuid is not a Telnyx
    // id. A cc- entry with NO localId link is ambiguous (send in
    // flight, or crashed before the rename): never deleted here,
    // only skipped from lookup below.
    {
      const localIds = new Set();
      for (const m of thread.messages) if (m && m.localId) localIds.add(String(m.localId));
      const before = thread.messages.length;
      thread.messages = thread.messages.filter((m) => !(m && m.id && String(m.id).startsWith('cc-') && localIds.has(String(m.id))));
      if (thread.messages.length !== before) {
        ghostHealed += before - thread.messages.length;
        dirty = true;
      }
    }
    for (const m of thread.messages) {
      if (!m || m.dir !== 'out' || (m.status !== 'queued' && m.status !== 'sent')) continue;
      if (!m.id || /^(pending|in)-/.test(String(m.id))) continue;
      // Stuck-send bell flag (Dec 18): past 15 min unconfirmed it
      // flags whether or not a lookup slot / recheck window allows
      // asking Telnyx again this tick. Dedupe keeps it one flag.
      if (m.at && now - m.at > STUCK_SEND_MS && now - m.at <= RECONCILE_WINDOW_MS) {
        if (await flagStuckSend(event, thread, m, now)) stuckFlagged += 1;
      }
      if (checked >= maxPerTick) continue;
      // A 'cc-<uuid>' id is local-only — Telnyx can never resolve
      // it, so a lookup burns a call and always fails (the old
      // behavior: failed + stamped, forever). Ghosts were dropped
      // in the pre-pass above; whatever cc- record remains is an
      // in-flight or crashed-before-rename send — leave it alone
      // (its next save heals it if the rename lands).
      if (String(m.id).startsWith('cc-')) { skippedLocal += 1; continue; }
      const at = m.at || 0;
      if (!at || now - at < RECONCILE_STALE_MS) continue;
      if (now - at > RECONCILE_WINDOW_MS) continue;
      if (m.reconciledAt && now - m.reconciledAt < RECONCILE_RECHECK_MS) continue;
      checked += 1;
      checkedIds.push(m.id);
      const prevStatus = m.status;
      // (a) A receipt stashed while the message was not in the store
      // yet resolves it with NO Telnyx lookup. A consumed receipt
      // counts as resolved even when the status did not move (e.g.
      // a 'sent' receipt on an already-'delivered' message).
      let pending = null;
      try {
        pending = await lib.takePendingReceipt(s, m.id);
      } catch (e) {
        pending = null;
      }
      if (pending && pending.status) {
        m.reconciledAt = now;
        pendingApplied += 1;
        if (lib.applyReceiptStatus(m, pending)) advanced += 1;
      } else {
        try {
          const data = await lib.getMessage({ id: m.id, apiKey, fetchImpl });
          m.reconciledAt = now;
          const target = finalizedStatus(data);
          if (target && applyStatus(m, target.status, target.failureReason) && m.status !== prevStatus) {
            advanced += 1;
          } else {
            // Telnyx still says queued/sending/sent (or an unmapped
            // state): leave the message unconfirmed — the re-check
            // backoff below keeps this from burning a lookup every
            // minute.
            stillQueued += 1;
          }
        } catch (e) {
          // A failed lookup (auth, outage, deleted message) is logged
          // and stamped too — retrying it every minute cannot fix it,
          // and it must not starve the rest of the batch.
          m.reconciledAt = now;
          failed += 1;
          console.error('[telnyx-webhook] reconcile lookup failed for ' + m.id + ':', String((e && e.message) || e));
        }
      }
      if (m.status === 'delivered' || m.status === 'failed') {
        await resolveStuckSend(event, thread);
      }
      dirty = true;
    }
    if (dirty) {
      thread.updatedAt = Math.max(thread.updatedAt || 0, now);
      await saveThread(s, thread);
    }
  }
  return { ok: true, checked, advanced, stillQueued, failed, pendingApplied, ghostHealed, skippedLocal, stuckFlagged, checkedIds };
}

// ---- signature verification (Ed25519) ----
const TELNYX_TIMESTAMP_TOLERANCE_SEC = 300; // Telnyx-documented 5-min replay window
function verifySignature(rawBody, headers, nowSec) {
  // FAIL CLOSED (Dec 23, 2026 security): a missing or malformed
  // TELNYX_PUBLIC_KEY must never mean "process unverified" — anyone
  // who finds the URL could forge inbound texts / call events.
  // Missing key -> configured:false, valid:false (handler answers
  // 503, nothing is processed). Malformed key/signature -> invalid.
  const pubB64 = String(process.env.TELNYX_PUBLIC_KEY || '').trim();
  if (!pubB64) return { configured: false, valid: false };
  const h = headers || {};
  const sigB64 = h['telnyx-signature-ed25519'] || h['Telnyx-Signature-Ed25519'];
  const ts = h['telnyx-timestamp'] || h['Telnyx-Timestamp'];
  if (!sigB64 || !ts) return { configured: true, valid: false };
  // REPLAY FRESHNESS (Dec 23, 2026): a valid signature alone never
  // expires — a captured payload could be re-POSTed forever. Telnyx
  // signs at delivery (retries are immediate and re-signed) and its
  // docs say reject telnyx-timestamp more than 5 minutes from the
  // server clock. Non-numeric or out-of-window -> invalid (handler
  // 400, nothing processed); fail-closed missing-key 503 unchanged.
  // In-window duplicates still rely on applyEvent/applyCallEvent
  // dedupe (message id / call-leg state) — this bounds replay to
  // 5 minutes instead of forever.
  const tsSec = /^\d+$/.test(String(ts).trim()) ? Number(ts) : NaN;
  const now = Number.isFinite(nowSec) ? nowSec : Math.floor(Date.now() / 1000);
  if (!Number.isFinite(tsSec) || Math.abs(now - tsSec) > TELNYX_TIMESTAMP_TOLERANCE_SEC) {
    return { configured: true, valid: false, error: 'stale or malformed telnyx-timestamp (replay window)' };
  }
  try {
    const rawKey = Buffer.from(pubB64, 'base64');
    // A real Telnyx Ed25519 public key is exactly 32 bytes and
    // round-trips through base64; anything else is a bad env value.
    if (rawKey.length !== 32 || rawKey.toString('base64') !== pubB64) {
      return { configured: true, valid: false, error: 'TELNYX_PUBLIC_KEY is not a 32-byte base64 Ed25519 key' };
    }
    const sig = Buffer.from(String(sigB64), 'base64');
    if (sig.length !== 64) return { configured: true, valid: false };
    // Wrap the raw 32-byte Ed25519 key in an SPKI DER envelope.
    const der = Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), rawKey]);
    const key = crypto.createPublicKey({ key: der, format: 'der', type: 'spki' });
    const data = Buffer.from(String(ts) + '|' + rawBody, 'utf8');
    return { configured: true, valid: crypto.verify(null, data, key, sig) };
  } catch (e) {
    return { configured: true, valid: false, error: String((e && e.message) || e) };
  }
}

exports.handler = async (event) => {
  const respond = (status, obj) => ({
    statusCode: status,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(obj),
  });
  try {
    if (event.httpMethod !== 'POST') return respond(405, { error: 'POST only' });
    let raw = event.body || '';
    if (event.isBase64Encoded) raw = Buffer.from(raw, 'base64').toString('utf8');

    const sig = verifySignature(raw, event.headers || {});
    if (!sig.configured) {
      // Fail closed: no key configured = no webhook is trusted.
      console.error('[telnyx-webhook] TELNYX_PUBLIC_KEY not set — refusing unverified webhook (503). Set it in Netlify env.');
      return respond(503, { error: 'Webhook signature verification not configured' });
    }
    if (!sig.valid) {
      return respond(400, { error: 'Invalid webhook signature' });
    }

    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (e) {
      return respond(400, { error: 'Bad JSON' });
    }
    const evt = parsed && parsed.data ? parsed.data : parsed;
    const s = convStore(event);
    const result = await applyEvent(s, evt, event);
    // Phase 5: hand inbound messages to the bot adapter — AWAITED,
    // bounded (BOT_HOOK_TIMEOUT_MS). Nov 26, 2026 lesson: this used to
    // be fire-and-forget, so the Lambda froze the moment the handler
    // returned 200 and killed the in-flight LLM call + send — the bot
    // stayed silent on two live Paula texts (10:37 + 10:44 PM) even
    // though both reached the thread. Duplicates (Telnyx retries) are
    // skipped — applyEvent already deduped them, and the bot must
    // never answer the same text twice — EXCEPT when the first
    // attempt never evaluated the message (FIX D): then
    // needsBotRetry is true and the hook runs, deduping on 'already
    // evaluated' instead of 'already stored'. The exact inbound just
    // stored is passed through (FIX A) so the hook never has to
    // re-read a lagging replica to find it.
    // BUYER GATE (Dec 13, 2026): inbound to a buyer number never
    // reaches Amber — store + alert only.
    const inboundTo = result && result.message && result.message.to;
    if (
      evt && evt.event_type === 'message.received' &&
      result && result.handled && result.thread &&
      !(inboundTo && lib.isBuyerNumber(inboundTo)) &&
      (!result.duplicate || result.needsBotRetry)
    ) {
      try {
        const hook = botHookOverride || botHook.processInbound;
        const timed = await withTimeout(hook(result.thread, event, result.message || null), BOT_HOOK_TIMEOUT_MS);
        if (timed.timedOut) {
          console.error('[telnyx-webhook] bot hook timed out after ' + BOT_HOOK_TIMEOUT_MS + 'ms — reply may not have sent');
          // Nov 30: the 200 below means Telnyx never redelivers — queue
          // the message for the sweep retry and leave a visible trail.
          await enqueueBotRetry(event, result.thread, result.message, 'bot hook timed out after ' + BOT_HOOK_TIMEOUT_MS + 'ms');
          await appendBotMissedTrail(event, result.thread, result.message, 'bot hook timed out after ' + BOT_HOOK_TIMEOUT_MS + 'ms — queued for sweep retry');
        } else if (timed.error) {
          console.error('[telnyx-webhook] bot hook failed:', timed.error);
          await enqueueBotRetry(event, result.thread, result.message, timed.error);
          await appendBotMissedTrail(event, result.thread, result.message, 'bot hook failed: ' + String((timed.error && timed.error.message) || timed.error) + ' — queued for sweep retry');
        } else if (timed.value && timed.value.handled === false) {
          // FIX A: an unhandled hook result used to vanish — the Nov 27
          // 'no inbound message on thread' silence had no trail here
          // either. Log it with the message id so the miss is findable.
          console.error('[telnyx-webhook] bot hook returned unhandled for thread ' + result.thread
            + ' message ' + (result.message && result.message.id)
            + ' — reason: ' + (timed.value.reason || 'unknown'));
          // Nov 30: queue it too — the replica may have caught up by
          // the next sweep tick. No trail here: the hook already wrote
          // 'bot-missed' itself for this path.
          await enqueueBotRetry(event, result.thread, result.message, 'bot hook returned unhandled: ' + (timed.value.reason || 'unknown'));
        }
      } catch (e) {
        console.error('[telnyx-webhook] bot hook failed:', e);
        if (result && result.thread) {
          await enqueueBotRetry(event, result.thread, result.message, e);
          await appendBotMissedTrail(event, result.thread, result.message, 'bot hook failed: ' + String((e && e.message) || e) + ' — queued for sweep retry');
        }
      }
    }
    // Phone push: seller reply — same gate as the bot hook (handled,
    // not a Telnyx retry duplicate). Awaited but bounded inside
    // cc-push (never throws, never past ~3s) so a reply push is
    // never silently dropped by a frozen lambda.
    if (
      evt && evt.event_type === 'message.received' &&
      result && result.handled && result.thread && !result.duplicate
    ) {
      try {
        // Dec 1, 2026 — Conversations parity: the banner must name
        // the seller ("Gary Arnold"), not a bare number. result.name
        // is the raw thread.name (usually '') — fill it from the
        // enrollment record, the same enrichment the notifications
        // action does. Fail-soft: a missing enrollment leaves the
        // number (the push falls back to the formatted phone).
        let replyName = result.name || '';
        if (!replyName || !/[A-Za-z]/.test(replyName)) {
          try {
            if (typeof blobs.connectLambda === 'function') blobs.connectLambda(event);
            const es = blobs.getStore('cc-enrollments');
            const rec = await es.get(String(result.thread), { type: 'json' });
            if (rec && typeof rec === 'object') {
              const full = [String(rec.firstName || '').trim(), String(rec.lastName || '').trim()].filter(Boolean).join(' ');
              replyName = String(rec.name || full || '').trim() || replyName;
            }
          } catch (e) { /* name stays as-is; the push still fires */ }
        }
        await push.notifyReply({
          threadKey: result.thread,
          name: replyName,
          phone: result.phone,
          preview: result.preview,
          at: Date.now(),
        }, event);
      } catch (e) {
        console.error('[telnyx-webhook] push failed:', e);
      }
      // Dec 1, 2026 — Conversations parity: the bell must light the
      // moment a seller replies (HL shows new messages immediately);
      // the watchdog's unreplied flag only fires after 30 minutes.
      // Best-effort, never blocks the 200. Resolved on thread open
      // (P11b) so the bell clears the moment Troy reads it.
      try {
        await alerts.flagNotification(event, {
          type: 'new-reply',
          key: String(result.thread),
          phone: result.phone || ('+' + String(result.thread)),
          preview: result.preview || '',
          dir: 'in',
          eventAt: (result.message && result.message.at) || Date.now(),
          inboundAt: (result.message && result.message.at) || null,
          inboundId: (result.message && result.message.id) || null,
        });
      } catch (e) { /* flag is best-effort */ }
    }
    // Deep fix (Nov 30, 2026): the sweep is the safety net for every
    // queued retry — if it stops running, the queue never drains and
    // nobody knows. On every inbound, check the sweep heartbeat the
    // sweep writes each tick; a missing/stale heartbeat (>10 min)
    // raises a 'sweep-stale' flag on the bell. Best-effort, never
    // blocks the 200. The sweep resolves the flag itself when it
    // writes a fresh heartbeat, so a first-inbound flag on deploy
    // day self-clears within a minute.
    if (
      evt && evt.event_type === 'message.received' &&
      result && result.handled && result.thread
    ) {
      try {
        const hb = await alerts.readSweepHeartbeat(event);
        const stale = !hb || !hb.at || (Date.now() - hb.at > alerts.SWEEP_STALE_MS);
        if (stale) {
          await alerts.flagNotification(event, {
            type: 'sweep-stale',
            key: String(result.thread),
            phone: result.phone || ('+' + String(result.thread)),
            preview: 'Bot retry sweep heartbeat stale/missing — queued bot retries may never drain',
          });
        }
      } catch (e) { /* best-effort */ }
    }

    return respond(200, { received: true, botFixVersion: BOT_FIX_VERSION, ...result });
  } catch (e) {
    console.error('[telnyx-webhook]', e);
    // 200 on internal errors would hide real bugs during the build phase;
    // Telnyx retries on 5xx, which is what we want for transient store errors.
    return respond(500, { error: String((e && e.message) || e) });
  }
};

exports.BOT_FIX_VERSION = BOT_FIX_VERSION;
exports.reconcileQueuedStatuses = reconcileQueuedStatuses;

// Test hooks (not part of the deployed surface).
exports._test = {
  applyEvent,
  finalizedStatus,
  applyStatus,
  previewText,
  lastManualAtOf,
  verifySignature,
  hasBotDecisionFor,
  reconcileQueuedStatuses,
  STUCK_SEND_MS,
  BOT_HOOK_TIMEOUT_MS,
  BOT_IN_FLIGHT_MS,
  setStoreFactory(fn) {
    storeFactory = fn;
  },
  // Test-only bot-retry-queue store factory (null restores the real
  // Blobs store). Lets tests prove the timeout path enqueues.
  setRetryStoreFactory(fn) {
    retryStoreFactory = typeof fn === 'function' ? fn : null;
  },
  // Test-only Telnyx lookup fetch for the reconciliation sweep
  // (null restores global fetch).
  setTelnyxFetch(fn) {
    deps.telnyxFetch = fn || null;
  },
  // Test-only bot-hook override: setBotHook(fn) replaces the
  // processInbound call the handler awaits (null restores the real
  // hook). Lets tests prove the handler waits for a slow hook before
  // responding 200.
  setBotHook(fn) {
    botHookOverride = typeof fn === 'function' ? fn : null;
  },
  reset() {
    storeFactory = null;
    retryStoreFactory = null;
    deps.telnyxFetch = null;
    botHookOverride = null;
  },
};
