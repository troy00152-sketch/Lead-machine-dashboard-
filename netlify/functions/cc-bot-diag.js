const ccAuth = require('./cc-auth');
// netlify/functions/cc-bot-diag.js
//
// Bot diagnostics (deep fix 2, Nov 30 2026): read-only runtime state
// for the text bot, behind the dashboard gate (NOT allowlisted — a
// signed-in Command Center session is required, same as the sweep
// endpoint). This is the instrument the Nov 30 silence was missing:
// every earlier check could see the UI (threads, bell, stats) but
// NOT the runtime state underneath it — whether the sweep ticks,
// whether retries are queued, whether the hook ever ran, whether
// the LLM/transport env is even present. One signed-in GET answers
// all of it, with no Netlify token and no function-log access.
//
// GET  -> JSON diagnosis (read-only; never sends, spends, or writes
//         bot state — it only READS stores + env presence).
// POST -> {action:'retry', phone, messageId?} — manually re-run the
//         bot hook for one landed inbound (the manual proof trigger
//         for test messages that aged past the sweep's 15-min rescue
//         window). This DOES send a bot reply when the bot decides
//         to reply — that is its purpose, and it is reachable only
//         behind the gate. processInbound dedupes already-decided
//         messages, so a retry can never double-reply.
//
// What it NEVER returns: secret VALUES. Env is reported as
// present/missing booleans only — except llmBaseUrl / llmModel,
// which are a URL and a model name, not secrets, and are reported
// verbatim: a base URL pointing at the wrong provider is the first
// thing a bad LLM config shows.
//
// Expected Telnyx webhook URL (compare with the Telnyx messaging
// profile in the portal — a stale URL there is the one failure this
// endpoint cannot see from inside the site):
//   https://leadmachineapp.com/.netlify/functions/telnyx-webhook
'use strict';

const alerts = require('./cc-bot-alerts');
const botHook = require('./cc-bot-hook');
const lib = require('./telnyx-lib');

const BOT_FIX_VERSION = alerts.BOT_FIX_VERSION;

const RETRY_STORE = 'cc-bot-retry-queue';
const CONV_STORE = 'cc-conversations';
const NOTIF_STORE = 'cc-notifications';
const FLAGS_KEY = 'flags';
const INDEX_KEY = 'index';

const DIAG_MAX_THREADS = 50;
const DIAG_WINDOW_MS = 60 * 60 * 1000; // last hour
const DIAG_MAX_ENTRIES = 10;
const DIAG_MAX_QUEUE = 10;

const EXPECTED_WEBHOOK_URL = 'https://leadmachineapp.com/.netlify/functions/telnyx-webhook';

let blobs = null;
try {
  blobs = require('@netlify/blobs');
} catch (e) {
  blobs = null;
}

const deps = {
  convStoreFactory: null,
  retryStoreFactory: null,
  notifStoreFactory: null,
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
function retryStore(event) {
  return makeStore(RETRY_STORE, deps.retryStoreFactory, event);
}
function notifStore(event) {
  return makeStore(NOTIF_STORE, deps.notifStoreFactory, event);
}
async function readJson(s, key) {
  try {
    const v = await s.get(key, { type: 'json' });
    return v && typeof v === 'object' ? v : null;
  } catch (e) {
    return null;
  }
}

// Env presence — NAMES only, never values. llmBaseUrl / llmModel are
// a URL and a model name, not secrets.
function envReport() {
  return {
    ccBotLocal: process.env.CC_BOT_LOCAL || '',
    hasBotSecret: !!(process.env.CC_BOT_SECRET || process.env.CC_TICK_SECRET),
    hasLlmKey: !!(process.env.LLM_API_KEY || process.env.OPENAI_API_KEY),
    llmBaseUrl: process.env.LLM_BASE_URL || 'https://api.openai.com/v1 (default)',
    llmModel: process.env.LLM_MODEL || 'gpt-4.1 (default)',
    hasTelnyxKey: !!process.env.TELNYX_API_KEY,
    hasTelnyxPublicKey: !!process.env.TELNYX_PUBLIC_KEY,
    hasBotWebhookUrl: !!process.env.CC_BOT_WEBHOOK_URL,
    siteUrl: process.env.URL || '',
  };
}

function isErrorEntry(e) {
  if (!e || typeof e !== 'object') return false;
  if (e.type === 'bot-error' || e.type === 'bot-missed' || e.type === 'bot-retry-exhausted') return true;
  const d = String(e.decision || '');
  return e.type === 'bot-local' && /error|failed/i.test(d);
}

async function diagnose(event) {
  const now = Date.now();
  const out = {
    ok: true,
    botFixVersion: BOT_FIX_VERSION,
    at: now,
    env: envReport(),
    expectedWebhookUrl: EXPECTED_WEBHOOK_URL,
    heartbeat: null,
    retryQueue: { count: 0, oldestEnqueuedAt: null, entries: [] },
    unevaluated: { count: 0, threads: [] },
    recentBotErrors: [],
    openFlags: { count: 0, byType: {}, latest: [] },
  };

  // Sweep heartbeat: the 1/min tick's liveness proof.
  try {
    const hb = await alerts.readSweepHeartbeat(event);
    if (hb) {
      out.heartbeat = { at: hb.at || null, version: hb.version || null, ageMs: (hb.at ? now - hb.at : null), summary: hb.summary || {} };
    }
  } catch (e) { /* heartbeat read is best-effort */ }

  // Retry queue: what the webhook/sweep queued and never drained.
  let queueKeys = [];
  try {
    const q = retryStore(event);
    const res = await q.list();
    const list = (res && (res.blobs || res.keys)) || [];
    queueKeys = list.map((b) => (typeof b === 'string' ? b : (b && b.key))).filter(Boolean);
    const retryKeys = queueKeys.filter((x) => !String(x).startsWith('__'));
    out.retryQueue.count = retryKeys.length;
    let oldest = null;
    for (const k of retryKeys.slice(0, DIAG_MAX_QUEUE)) {
      try {
        const raw = await q.get(k);
        const entry = raw ? JSON.parse(raw) : null;
        if (!entry) continue;
        if (entry.enqueuedAt && (oldest === null || entry.enqueuedAt < oldest)) oldest = entry.enqueuedAt;
        out.retryQueue.entries.push({
          messageId: entry.messageId || k,
          key: entry.key || '',
          attempts: entry.attempts || 0,
          lastError: String(entry.lastError || '').slice(0, 200),
          enqueuedAt: entry.enqueuedAt || null,
        });
      } catch (e) { /* one bad entry must not fail the report */ }
    }
    out.retryQueue.oldestEnqueuedAt = oldest;
  } catch (e) {
    out.retryQueue.error = String((e && e.message) || e);
  }

  // Recent threads: unevaluated inbounds + recent bot errors.
  // Read-only mirror of the sweep's unevaluated scan (same index,
  // same decision rule) — it reports, never enqueues.
  try {
    const cs = convStore(event);
    const idx = await readJson(cs, INDEX_KEY);
    const threads = (idx && idx.threads && typeof idx.threads === 'object') ? idx.threads : {};
    const keys = Object.keys(threads)
      .filter((k) => ((threads[k] || {}).lastAt || 0) > now - DIAG_WINDOW_MS)
      .sort((a, b) => (((threads[b] || {}).lastAt || 0) - ((threads[a] || {}).lastAt || 0)))
      .slice(0, DIAG_MAX_THREADS);
    for (const key of keys) {
      let thread = null;
      try {
        thread = await readJson(cs, key);
      } catch (e) {
        thread = null;
      }
      if (!thread || !Array.isArray(thread.messages)) continue;
      for (const m of thread.messages) {
        if (!m || m.dir !== 'in' || !m.id) continue;
        const at = m.at || 0;
        if (!at || now - at > DIAG_WINDOW_MS) continue;
        if (botHook.hasBotDecisionFor(thread, m)) continue;
        out.unevaluated.count += 1;
        if (out.unevaluated.threads.length < DIAG_MAX_ENTRIES) {
          out.unevaluated.threads.push({
            key,
            phone: thread.phone || ('+' + key),
            messageId: String(m.id),
            body: String(m.body || '').slice(0, 120),
            at,
            ageMs: now - at,
          });
        }
      }
      if (Array.isArray(thread.botLog)) {
        for (const be of thread.botLog) {
          if (!isErrorEntry(be)) continue;
          if (!be.at || now - be.at > DIAG_WINDOW_MS) continue;
          if (out.recentBotErrors.length < DIAG_MAX_ENTRIES) {
            out.recentBotErrors.push({
              key,
              phone: thread.phone || ('+' + key),
              type: be.type || '',
              decision: String(be.decision || '').slice(0, 200),
              at: be.at || null,
              messageId: be.messageId || null,
            });
          }
        }
      }
    }
  } catch (e) {
    out.unevaluated.error = String((e && e.message) || e);
  }

  // Open bell flags, by type — the visible half of the story.
  try {
    const ns = notifStore(event);
    const rec = await readJson(ns, FLAGS_KEY);
    const flags = rec && Array.isArray(rec.flags) ? rec.flags : [];
    const open = flags.filter((f) => f && f.status === 'open');
    const byType = {};
    for (const f of open) byType[f.type || 'unknown'] = (byType[f.type || 'unknown'] || 0) + 1;
    out.openFlags = { count: open.length, byType, latest: open.slice(-DIAG_MAX_ENTRIES).map((f) => ({ type: f.type, key: f.key, preview: String(f.preview || '').slice(0, 200), flaggedAt: f.flaggedAt || null })) };
  } catch (e) {
    out.openFlags = { count: 0, byType: {}, latest: [], error: String((e && e.message) || e) };
  }

  return out;
}

exports.handler = async (event) => {
  const headers = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' };
  const method = (event && event.httpMethod) || 'GET';
  if (!ccAuth.isAdmin(event)) return { statusCode: 401, headers, body: JSON.stringify({ error: 'Not signed in.' }) };
  try {
    if (method === 'GET') {
      return { statusCode: 200, headers, body: JSON.stringify(await diagnose(event)) };
    }
    if (method === 'POST') {
      let body = {};
      try {
        body = event.body ? JSON.parse(event.body) : {};
      } catch (e) {
        return { statusCode: 400, headers, body: JSON.stringify({ error: 'Bad JSON body.' }) };
      }
      if (body.action !== 'retry') {
        return { statusCode: 400, headers, body: JSON.stringify({ error: 'Unknown action. Use {action:"retry", phone, messageId?}.' }) };
      }
      if (!body.phone) {
        return { statusCode: 400, headers, body: JSON.stringify({ error: 'Missing phone.' }) };
      }
      let key;
      try {
        key = lib.phoneKey(body.phone);
      } catch (e) {
        return { statusCode: 400, headers, body: JSON.stringify({ error: 'Invalid phone number.' }) };
      }
      const cs = convStore(event);
      const thread = await readJson(cs, key);
      if (!thread || !Array.isArray(thread.messages)) {
        return { statusCode: 404, headers, body: JSON.stringify({ error: 'No thread for that phone.' }) };
      }
      let target = null;
      if (body.messageId) {
        target = thread.messages.find((m) => m && m.dir === 'in' && String(m.id) === String(body.messageId)) || null;
      } else {
        const cands = thread.messages
          .filter((m) => m && m.dir === 'in' && m.id && !botHook.hasBotDecisionFor(thread, m))
          .sort((a, b) => (b.at || 0) - (a.at || 0));
        target = cands[0] || null;
      }
      if (!target) {
        return { statusCode: 404, headers, body: JSON.stringify({ error: 'No unevaluated inbound on that thread.' }) };
      }
      const msg = { id: target.id, body: target.body || '', at: target.at || 0, from: target.from || '', to: target.to || '' };
      const result = await botHook.processInbound(key, event, msg);
      return { statusCode: 200, headers, body: JSON.stringify({ ok: true, botFixVersion: BOT_FIX_VERSION, result }) };
    }
    return { statusCode: 405, headers, body: JSON.stringify({ error: 'GET or POST only' }) };
  } catch (e) {
    console.error('[cc-bot-diag]', e);
    return { statusCode: 500, headers, body: JSON.stringify({ error: String((e && e.message) || e) }) };
  }
};

exports.BOT_FIX_VERSION = BOT_FIX_VERSION;
exports._test = {
  diagnose,
  setStores(s) {
    deps.convStoreFactory = (s && s.conversations) ? (() => s.conversations) : null;
    deps.retryStoreFactory = (s && s.retryQueue) ? (() => s.retryQueue) : null;
    deps.notifStoreFactory = (s && s.notifications) ? (() => s.notifications) : null;
  },
  reset() {
    deps.convStoreFactory = null;
    deps.retryStoreFactory = null;
    deps.notifStoreFactory = null;
  },
};
