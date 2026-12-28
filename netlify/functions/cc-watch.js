// netlify/functions/cc-watch.js
// Always-on monitoring tick (Dec 1, 2026 — Troy's standing order:
// the system must ALWAYS be monitored, every part, every time).
// Fires once a minute by Netlify's scheduler — see netlify.toml
// [functions."cc-watch"] schedule = "* * * * *". Runs all five
// dedicated watchers in cc-watch-lib.js (send-gap, stale-status,
// failure-rate, bot-silence, conv-sync) and writes flags to the
// 'cc-notifications' store (bell) + pushes LOUD on new flags.
//
// WATCH + ALERT ONLY: this function never sends messages, enrolls
// contacts, or changes drip settings, tags, or workflows.
//
// Auth mirrors cc-workflow-tick.js exactly: a scheduled function
// has no public URL, so the only production callers are Netlify's
// own scheduler (recognised by header `x-nf-event: schedule` AND a
// JSON body carrying `next_run`) and the Functions-page "Run now"
// button. A direct HTTP call must present `x-cc-tick-secret`
// matching CC_TICK_SECRET. FAIL CLOSED: if CC_TICK_SECRET is not
// set, EVERY call is refused (503) — scheduled invocations
// included — so a missing env var is loud, never silently unwatched.
//
// Send window is NOT enforced here: each watcher applies its own
// window rule (send-gap only fires inside 11:00–17:00 ET; the
// others watch their own conditions around the clock). Outside the
// window each fire is a cheap no-op scan.
'use strict';

const crypto = require('crypto');
const watchLib = require('./cc-watch-lib');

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
function getHeader(headers, name, multiValueHeaders) {
  const lower = String(name).toLowerCase();
  for (const bag of [headers, multiValueHeaders]) {
    if (!bag) continue;
    for (const k of Object.keys(bag)) {
      if (String(k).toLowerCase() === lower) {
        const v = bag[k];
        return Array.isArray(v) ? v[0] : v;
      }
    }
  }
  return '';
}
function isScheduled(event) {
  if (String(getHeader(event && event.headers, 'x-nf-event', event && event.multiValueHeaders) || '').toLowerCase() === 'schedule') return true;
  try {
    let raw = (event && event.body) || '';
    if (typeof raw !== 'string') {
      return !!(raw && typeof raw.next_run === 'string' && raw.next_run);
    }
    if (event && event.isBase64Encoded) raw = Buffer.from(raw, 'base64').toString('utf8');
    const body = raw ? JSON.parse(raw) : null;
    return !!(body && typeof body.next_run === 'string' && body.next_run);
  } catch (e) {
    return false;
  }
}

async function handler(event) {
  const secret = process.env.CC_TICK_SECRET;
  if (!secret) {
    return json(503, { error: 'CC_TICK_SECRET is not configured — watch endpoint disabled.' });
  }
  if (!isScheduled(event)) {
    const provided = getHeader(event.headers, 'x-cc-tick-secret') || '';
    if (!provided || !safeEqual(provided, secret)) {
      return json(401, { error: 'Unauthorized.' });
    }
  }
  if (event.httpMethod && event.httpMethod !== 'POST') return json(405, { error: 'POST only' });
  try {
    const summary = await watchLib.scanAll({ now: Date.now() }, event);
    return json(200, { ok: true, ...summary });
  } catch (e) {
    // scanAll is fail-soft by design; this is the last-resort guard.
    return json(500, { error: String((e && e.message) || e) });
  }
}

exports.handler = handler;
exports.scanAll = watchLib.scanAll;

/* Reliability heartbeat (fail-open, gate-closed default) */
try{const _h=exports.handler;exports.handler=(event)=>require('./cc-reliability-integrate').heartbeat('watchdog',()=>_h(event),{event});if(module.exports&&module.exports.handler)module.exports.handler=exports.handler;}catch(e){}
