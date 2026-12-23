// netlify/functions/cc-workflow-tick.js
// Runs ONE tick of the Phase 3 workflow engine (cc-workflow-engine.js).
// Triggered once a minute by Netlify's scheduler — see netlify.toml
// [functions."cc-workflow-tick"] schedule = "* * * * *". That binding
// replaced the documented-but-never-wired "external cron once a
// minute": until it existed the tick only ran when someone called
// the endpoint by hand.
//
// A scheduled function has NO public URL on Netlify (a schedule is
// mutually exclusive with a path), so the only production callers
// are Netlify's own scheduler and the Functions-page "Run now"
// button. Netlify's scheduler sends NO secret header: its invocation
// is recognised by the documented scheduled shape — header
// `x-nf-event: schedule` AND a JSON body {"next_run": "<ISO time>"}.
// That pair is accepted as the scheduler's own call (it cannot
// arrive from outside in production, because there is no URL to
// call). A direct HTTP call — local `netlify dev`,
// `functions:invoke`, or any external cron — must instead present
// the shared-secret header `x-cc-tick-secret` matching the
// CC_TICK_SECRET env var.
//
// FAIL CLOSED: if CC_TICK_SECRET is not set in the environment,
// EVERY call is refused (503) — scheduled invocations included.
// The endpoint can never run unprotected, and a missing env var is
// loud instead of silently ticking. Any other unauthenticated call
// is 401.
//
// Send window (Mon–Sat 11:00–17:00 America/New_York) is enforced by
// engine.tick itself, per workflow — outside the window the tick
// returns `window-closed` for every market and sends nothing. The
// 1/min schedule therefore fires all day; outside the window each
// fire is a cheap no-op. Do NOT add a second window check here.
//
// PLATFORM CAVEAT (Nov 28, 2026): this trusts Netlify's scheduler
// markers because Netlify gives scheduled functions no signed
// caller token. If Netlify ever makes scheduled functions
// URL-reachable, the markers become spoofable — then drop the
// schedule binding and go back to an external cron that presents
// the secret header (the pure-secret path this handler keeps).
'use strict';

const crypto = require('crypto');

let engine = require('./cc-workflow-engine');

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

// Case-insensitive header read over `headers` and (v1 lambda events)
// `multiValueHeaders`.
function getHeader(event, name) {
  const wanted = String(name).toLowerCase();
  for (const bag of [event.headers, event.multiValueHeaders]) {
    if (!bag) continue;
    for (const k of Object.keys(bag)) {
      if (String(k).toLowerCase() === wanted) {
        const v = bag[k];
        return Array.isArray(v) ? v[0] : v;
      }
    }
  }
  return '';
}

// True when the invocation is Netlify's own scheduler (the
// Functions-page "Run now" button rides the same internal path):
// EITHER Netlify marker is enough — the `x-nf-event: schedule`
// header OR a JSON body carrying `next_run`.
//
// Dec 1, 2026 (Carolina stall): the handler used to demand BOTH
// markers, and every scheduled fire 401'd silently in ~3ms — no
// log, no send — because production evidently sends only one of
// them. (The header appears only in a 2022 CLI-emulation event
// dump; current Netlify docs mention ONLY the `next_run` body.)
// The Nov 28 L14(3) verification only ever confirmed the schedule
// FIRES (Duration lines), never a 200 or a send, so the two-marker
// rule was never proven live — Nov 28's sends ran on the sweep's
// in-process tick, not this endpoint. One marker is enough: a
// scheduled function has NO public URL in production (schedule is
// mutually exclusive with path), so a body carrying next_run cannot
// arrive from outside — the only callers are Netlify's scheduler
// and "Run now". A direct HTTP call — local `netlify dev`,
// `functions:invoke`, or any external cron — must still present
// the shared-secret header.
function bodyNextRun(event) {
  let raw = event.body || '';
  if (typeof raw !== 'string') raw = String(raw);
  if (event.isBase64Encoded) {
    try { raw = Buffer.from(raw, 'base64').toString('utf8'); } catch (e) { return ''; }
  }
  try {
    const body = JSON.parse(raw);
    return body && typeof body.next_run === 'string' && body.next_run ? body.next_run : '';
  } catch (e) {
    return '';
  }
}

function isScheduledInvocation(event) {
  if (String(getHeader(event, 'x-nf-event') || '').toLowerCase() === 'schedule') return true;
  return !!bodyNextRun(event);
}

exports.handler = async (event) => {
  event = event || {};
  const secret = process.env.CC_TICK_SECRET;
  if (!secret) {
    // Dec 1, 2026 (Carolina stall): a 503 here used to return
    // silently — the function log showed only a Duration line, so
    // a missing secret looked identical to a healthy no-op tick.
    // Log it LOUD: the log is the only place a scheduled fire is
    // visible at all.
    console.error('[cc-workflow-tick] 503: CC_TICK_SECRET is not configured — tick endpoint disabled.');
    return json(503, { error: 'CC_TICK_SECRET is not configured — tick endpoint disabled.' });
  }
  const provided = getHeader(event, 'x-cc-tick-secret');
  const scheduled = isScheduledInvocation(event);
  const authed = (provided && safeEqual(provided, secret)) || scheduled;
  if (!authed) {
    // Same loud-failure rule as the 503 above. Log WHICH markers
    // were present (never the secret value, never the body) so a
    // shape mismatch is diagnosable from the log in one minute.
    console.error(
      '[cc-workflow-tick] 401: unauthorized tick call (secret header ' +
        (provided ? 'present but wrong' : 'absent') +
        '; scheduled markers: header=' +
        (String(getHeader(event, 'x-nf-event') || '').toLowerCase() === 'schedule') +
        ' next_run=' +
        !!bodyNextRun(event) +
        ').'
    );
    return json(401, { error: 'Unauthorized.' });
  }
  try {
    const summary = await engine.tick(Date.now(), event);
    // Watchdog (unanswered-inbound flags) runs after every successful
    // tick, FAIL-SOFT: a watchdog failure is reported on the summary as
    // watchdogError and must never fail the tick response.
    try {
      const watchdog = require('./cc-watchdog');
      summary.watchdog = await watchdog.scan({ now: Date.now() }, event);
    } catch (e) {
      summary.watchdogError = String((e && e.message) || e);
    }
    // Scheduled functions return no response body to anyone, so log
    // the summary: the Netlify function log is the only place a
    // scheduled tick's 200 is visible. Same pattern as cc-inbound-sweep.
    console.log('[cc-workflow-tick] ' + JSON.stringify({ ok: true, ...summary }));
    return json(200, { ok: true, ...summary });
  } catch (e) {
    return json(500, { error: String((e && e.message) || e) });
  }
};

// Test hook (not part of the deployed surface).
exports._test = {
  setEngine(e) {
    engine = e || require('./cc-workflow-engine');
  },
  isScheduledInvocation,
};

/* Reliability heartbeat (fail-open, gate-closed default) */
try{const _h=exports.handler;exports.handler=(event)=>require('./cc-reliability-integrate').heartbeat('workflow-tick',()=>_h(event),{event});if(module.exports&&module.exports.handler)module.exports.handler=exports.handler;}catch(e){}
