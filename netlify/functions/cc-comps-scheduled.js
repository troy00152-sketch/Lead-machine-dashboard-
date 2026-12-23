'use strict';
/* CC Comps queue processor — permanent daily (Dec 23, 2026).
   Schedule in netlify.toml: every 20 minutes, ONE house per
   invocation (Netlify 26s limit; a comps+listing pair runs in
   parallel inside a 20s budget), oldest first, bounded retry
   (5/10/20 min, max 3, then manual review), daily cap
   COMPS_QUEUE_DAILY_CAP (default 72 = schedule ticks/day).

   Gates: RELIABILITY_LIVE=1 AND COMPS_QUEUE_LIVE=1. Either closed
   = no comps run and no spend (reliability-open/comps-closed still
   heartbeats so the dashboard shows gate-closed, not stale).
   Schedule-only: direct HTTP calls are refused.

   Complete ONLY on server valuationApproved=true exact3 evidence
   AND listing leg resolved not-found. Listed = PASS/review.
   Listing not-checked = review/retry, never fake-clear. Screen
   trio is stored labeled NOT APPROVED. No sends exist here. */
const crypto = require('crypto');
const lib = require('./cc-reliability-lib');
const integ = require('./cc-reliability-integrate');

/* Internal admin cookie minted server-side from the same secret
   cc-auth verifies (lm_auth = expiry.HMAC(expiry)). Never leaves
   this process; gemini-comps stays admin-only for HTTP callers.
   Missing secret = fail closed, no comps run. */
function internalCookie(env, now) {
  const secret = env.GATE_SECRET || env.DASHBOARD_PASSWORD || '';
  if (!secret) return null;
  const expiry = String(Math.floor((now || new Date()).getTime() / 1000) + 600);
  const sig = crypto.createHmac('sha256', secret).update(expiry).digest('hex');
  return 'lm_auth=' + expiry + '.' + sig;
}

function makeRunner(event, deps) {
  const env = deps.env || process.env;
  const handler = deps.geminiHandler || require('./gemini-comps').handler;
  const cookie = internalCookie(env, deps.now);
  async function call(body) {
    const res = await handler({
      httpMethod: 'POST',
      headers: Object.assign({}, (event && event.headers) || {},
        { 'Content-Type': 'application/json', cookie }),
      body: JSON.stringify(body),
    });
    let parsed = null;
    try { parsed = JSON.parse((res && res.body) || '{}'); } catch (e) { parsed = null; }
    return { statusCode: res && res.statusCode, body: parsed };
  }
  return async function runner(item) {
    if (!cookie) return { error: 'auth_secret_missing — comps not run' };
    const address = item.address;
    const [comps, listing] = await Promise.all([
      call({ subject: { address, zip: item.zip || undefined }, repairs: 30000, budgetMs: 20000 }),
      call({ mode: 'listing', subject: { address }, budgetMs: 20000 }),
    ]);
    const payload = (comps.body && comps.body.status === 'ok') ? comps.body : null;
    if (!payload) {
      return { error: 'comps unavailable (HTTP ' + comps.statusCode + '): ' +
        ((comps.body && (comps.body.error || comps.body.status)) || 'no payload') };
    }
    const l = listing.body && listing.body.listing;
    if (l && (l.listed === true || l.pass === true ||
        ['active', 'pending', 'contingent', 'listed'].includes(String(l.status || '').toLowerCase()))) {
      payload.listing = l;
      payload.valuationApproved = false;
    } else if (l && String(l.status || '').toLowerCase() === 'not-found') {
      payload.listing = l;
    } else {
      /* Listing unresolved: screen numbers still stored labeled,
         but approval is withheld and the item retries. */
      payload.listingNotChecked = true;
      payload.valuationApproved = false;
    }
    return payload;
  };
}

async function runScheduled(event, deps) {
  deps = deps || {};
  const env = deps.env || process.env;
  if (((event && event.headers) || {})['x-nf-event'] !== 'schedule' && !deps.synthetic) {
    return { statusCode: 403, body: JSON.stringify({ error: 'Scheduled only' }) };
  }
  if (!lib.liveEnabled(env)) {
    return { statusCode: 200, body: JSON.stringify({ ok: true, ran: false, reason: 'live_gate_closed' }) };
  }
  const runner = deps.runner || makeRunner(event, deps);
  const out = await integ.heartbeat('comps-queue',
    () => integ.processDueQueue(runner, {
      env, store: deps.store, event, now: deps.now,
      limit: 1, /* one house per invocation — 26s limit */
      dailyCap: deps.dailyCap, synthetic: deps.synthetic,
    }),
    { env, store: deps.store, event, now: deps.now });
  return { statusCode: 200, body: JSON.stringify(Object.assign({ ok: true, ran: true }, out)) };
}

exports.handler = (event) => runScheduled(event);
module.exports = { handler: exports.handler, runScheduled, makeRunner, internalCookie };
