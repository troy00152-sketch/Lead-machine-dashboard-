// netlify/functions/cc-bot-alerts.js
//
// Shared bot-failure alerting (deep fix, Nov 30 2026): the watchdog
// flag store + the sweep heartbeat. One module so the webhook, the
// hook, and the sweep all flag the same way — a bot failure must
// surface on the bell (cc-notifications), never die in a console
// line. Nothing in this module sends, spends, or changes bot
// behavior; it only records.
//
// Two instruments:
//   * flagNotification: append a flag to the 'flags' key of the
//     'cc-notifications' store (the same shape cc-watchdog.js
//     writes, so the bell badge + Conversations tap path read it).
//     Deduped: an open flag with the same type + key younger than
//     dedupeMs suppresses the new one — a dead store must not flood
//     the bell with one flag per inbound. Never throws.
//   * Sweep heartbeat: the sweep writes {type:'heartbeat', version,
//     at, summary} to '__heartbeat' in the 'cc-bot-retry-queue'
//     store every tick. The webhook reads it on every inbound — a
//     missing/stale heartbeat means the 1/min safety net is dead,
//     and the webhook flags it instead of trusting a queue that
//     will never drain. The sweep resolves its own 'sweep-stale'
//     flags when it writes a fresh heartbeat (self-clearing alarm).
//
// Flag types this module writes:
//   bot-missed-no-trail  — webhook could not write the 'bot-missed'
//     trail after 3 attempts (queue entry may exist, invisible).
//   bot-retry-enqueue-failed — webhook could not enqueue the retry.
//   bot-no-transport     — hook is in log-only mode (no transport
//     configured): the bot can NEVER reply until env is fixed.
//     Deduped per day, not per hour.
//   sweep-stale          — sweep heartbeat missing/stale >10 min.
//   bot-error            — (deep fix 2) the bot ran and FAILED
//     (LLM/transport error outcome): the run left only a botLog
//     entry the UI never renders, so the bell must carry it.
//     Deduped per hour per thread.
//   bot-retry-exhausted  — (deep fix 2) the sweep gave up on a
//     queued inbound after 3 attempts: no reply will ever come
//     from the retry path. Deduped per hour per thread.
//   sweep-error          — (deep fix 2) a sweep tick threw before
//     completing: the safety net itself is down. Deduped hourly.
//
// The flag `key` is the phone digits (thread key) unless noted;
// `preview` is the bell text (<=200 chars).
//
// HTTP handler (deep fix 2): this file lives in netlify/functions/
// (it is required by the webhook, the hook, and the sweep), so
// Netlify exposes it as a function endpoint — and a bare GET used
// to crash with Runtime.HandlerNotFound. The handler answers a
// signed-in GET with the version (a second version probe behind
// the gate, next to the sweep endpoint); anything else is 405.
// It never sends, spends, or touches bot state.
'use strict';

const crypto = require('crypto');

const BOT_FIX_VERSION = '2026-11-30-deep2';

const NOTIF_STORE = 'cc-notifications';
const FLAGS_KEY = 'flags';
const MAX_FLAGS = 200;

const RETRY_STORE = 'cc-bot-retry-queue';
const HEARTBEAT_KEY = '__heartbeat';
const SWEEP_STALE_MS = 10 * 60 * 1000;

let blobs = null;
try {
  blobs = require('@netlify/blobs');
} catch (e) {
  blobs = null;
}

const deps = {
  notifStoreFactory: null,
  retryStoreFactory: null,
};

function makeStore(name, factory, event) {
  if (factory) return factory();
  if (!blobs) throw new Error('The @netlify/blobs module is not installed.');
  try {
    if (typeof blobs.connectLambda === 'function' && event) blobs.connectLambda(event);
  } catch (e) { /* best-effort */ }
  return blobs.getStore(name);
}
function notifStore(event) {
  return makeStore(NOTIF_STORE, deps.notifStoreFactory, event);
}
function retryStore(event) {
  return makeStore(RETRY_STORE, deps.retryStoreFactory, event);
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

// flagNotification(event, flag, opts) -> {ok, flagged, reason?}
// flag: {type, key, phone, name, market, preview, ...extra fields
//   carried verbatim onto the flag object}.
// opts.dedupeMs (default 60 min): an open flag with the same type +
// key younger than this suppresses the new one.
async function flagNotification(event, flag, opts) {
  const o = opts || {};
  const dedupeMs = typeof o.dedupeMs === 'number' ? o.dedupeMs : 60 * 60 * 1000;
  const now = Date.now();
  try {
    const ns = notifStore(event);
    const rec = await readJson(ns, FLAGS_KEY);
    const flags = rec && Array.isArray(rec.flags) ? rec.flags : [];
    const dup = flags.some((f) => f && f.type === flag.type
      && String(f.key || '') === String(flag.key || '')
      && f.status === 'open' && (f.flaggedAt || 0) > now - dedupeMs);
    if (dup) return { ok: true, flagged: false, reason: 'duplicate-open-flag' };
    const entry = {
      id: (typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : 'flag-' + now + '-' + Math.random().toString(36).slice(2, 8)),
      type: flag.type,
      key: String(flag.key || ''),
      phone: flag.phone || '',
      name: flag.name || '',
      market: flag.market || '',
      preview: String(flag.preview || '').slice(0, 200),
      flaggedAt: now,
      status: 'open',
    };
    for (const k of Object.keys(flag || {})) {
      if (!['type', 'key', 'phone', 'name', 'market', 'preview'].includes(k)) entry[k] = flag[k];
    }
    flags.push(entry);
    while (flags.length > MAX_FLAGS) flags.shift();
    await writeJson(ns, FLAGS_KEY, { flags });
    return { ok: true, flagged: true };
  } catch (e) {
    console.error('[cc-bot-alerts] could not write notification flag ' + (flag && flag.type) + ':', String((e && e.message) || e));
    return { ok: false, flagged: false, error: String((e && e.message) || e) };
  }
}

// resolveFlags(event, type) -> {ok, resolved}: mark every open flag
// of this type resolved. The sweep calls it for 'sweep-stale' after
// writing a fresh heartbeat — a live sweep clears its own alarm.
// Never throws.
async function resolveFlags(event, type) {
  try {
    const ns = notifStore(event);
    const rec = await readJson(ns, FLAGS_KEY);
    const flags = rec && Array.isArray(rec.flags) ? rec.flags : [];
    let resolved = 0;
    for (const f of flags) {
      if (f && f.type === type && f.status === 'open') {
        f.status = 'resolved';
        f.resolvedAt = Date.now();
        resolved += 1;
      }
    }
    if (resolved) await writeJson(ns, FLAGS_KEY, { flags });
    return { ok: true, resolved };
  } catch (e) {
    console.error('[cc-bot-alerts] could not resolve flags ' + type + ':', String((e && e.message) || e));
    return { ok: false, resolved: 0, error: String((e && e.message) || e) };
  }
}

// writeSweepHeartbeat(event, summary) — the sweep proves it is alive.
// Never throws (returns {ok:false} on store failure).
async function writeSweepHeartbeat(event, summary) {
  try {
    const q = retryStore(event);
    await q.set(HEARTBEAT_KEY, JSON.stringify({
      type: 'heartbeat',
      version: BOT_FIX_VERSION,
      at: Date.now(),
      summary: summary || {},
    }));
    return { ok: true };
  } catch (e) {
    console.error('[cc-bot-alerts] could not write sweep heartbeat:', String((e && e.message) || e));
    return { ok: false, error: String((e && e.message) || e) };
  }
}

// readSweepHeartbeat(event) -> heartbeat object or null.
async function readSweepHeartbeat(event) {
  try {
    const q = retryStore(event);
    const v = await q.get(HEARTBEAT_KEY, { type: 'json' });
    if (v && typeof v === 'object' && v.type === 'heartbeat') return v;
    return null;
  } catch (e) {
    return null;
  }
}

module.exports = {
  BOT_FIX_VERSION,
  HEARTBEAT_KEY,
  SWEEP_STALE_MS,
  flagNotification,
  resolveFlags,
  writeSweepHeartbeat,
  readSweepHeartbeat,
  _test: {
    setNotifStoreFactory(fn) {
      deps.notifStoreFactory = typeof fn === 'function' ? fn : null;
    },
    setRetryStoreFactory(fn) {
      deps.retryStoreFactory = typeof fn === 'function' ? fn : null;
    },
    reset() {
      deps.notifStoreFactory = null;
      deps.retryStoreFactory = null;
    },
  },
};

// HTTP handler (deep fix 2, Nov 30 2026): this module lives in
// netlify/functions/ because the webhook, the hook, and the sweep
// require it — so Netlify exposes it as an endpoint, and a bare
// GET crashed with Runtime.HandlerNotFound. A signed-in GET now
// answers the version (a second version probe behind the gate,
// next to the sweep endpoint); anything else is 405. Read-only:
// it never sends, spends, or touches bot state.
module.exports.handler = async (event) => {
  const headers = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' };
  if (!event || event.httpMethod !== 'GET') {
    return { statusCode: 405, headers, body: JSON.stringify({ error: 'GET only' }) };
  }
  let heartbeat = null;
  try {
    heartbeat = await readSweepHeartbeat(event);
  } catch (e) {
    heartbeat = null;
  }
  return {
    statusCode: 200,
    headers,
    body: JSON.stringify({
      ok: true,
      module: 'cc-bot-alerts',
      botFixVersion: BOT_FIX_VERSION,
      heartbeat: heartbeat ? { at: heartbeat.at, version: heartbeat.version, ageMs: Date.now() - (heartbeat.at || 0) } : null,
    }),
  };
};
