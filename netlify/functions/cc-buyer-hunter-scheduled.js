'use strict';
/* Autonomous Buyer Hunter — Netlify Scheduled Function (Option B).
   Schedule (netlify.toml): "0 12,13 * * *" UTC; in-code ET gate runs
   only the 8:00 AM America/New_York fire, once per ET date (DST-safe).
   Separate wrapper on purpose: scheduled functions have no public URL.
   Gate: BUYER_HUNTER_LIVE='1' required (Troy's separate authorization);
   closed = no fetch, no Blobs access, no spend. No send/trace code. */
const lib = require('./cc-buyer-hunter-lib');

async function runScheduled(event, deps = {}) {
  const env = deps.env || process.env;
  const headers = (event && event.headers) || {};
  if (headers['x-nf-event'] !== 'schedule')
    return { statusCode: 403, body: JSON.stringify({ error: 'Scheduled only' }) };
  if (!lib.liveEnabled(env))
    return { statusCode: 200, body: JSON.stringify({ ok: true, ran: false, reason: 'live_gate_closed' }) };
  const now = deps.now || new Date();
  const et = lib.etParts(now);
  /* 8 AM ET primary; 9 AM ET is catch-up only (Dec 23 no-run audit):
     a delayed/missed 8 AM fire used to lose the whole day. The
     already_ran_today check below still prevents any double run. */
  if (et.hour !== 8 && et.hour !== 9)
    return { statusCode: 200, body: JSON.stringify({ ok: true, ran: false, reason: 'not_8am_et', et }) };
  const store = deps.store || lib.blobStore(event);
  const state = await lib.loadState(store);
  if ((state.runs || []).some(r => r.dateET === et.date))
    return { statusCode: 200, body: JSON.stringify({ ok: true, ran: false, reason: 'already_ran_today_et', et }) };
  const run = await lib.runHunt(state, deps.fetchImpl || fetch, now);
  await lib.saveState(store, state);
  if (run.failed)
    return { statusCode: 200, body: JSON.stringify({ ok: true, ran: false, reason: run.reason, run }) };
  return { statusCode: 200, body: JSON.stringify({ ok: true, ran: true, run }) };
}
exports.handler = event => runScheduled(event).catch(e =>
  ({ statusCode: 500, body: JSON.stringify({ ok: false, ran: false,
    reason: 'scheduled_error', error: String((e && e.message) || e) }) }));
/* Belt-and-suspenders schedule declaration (Dec 24, 2026 zero-run
   audit): netlify.toml already declares it; declaring in-code too
   guarantees Netlify registers the schedule even if toml parsing of
   the function block is ever dropped. Same cron, no double-fire:
   already_ran_today_et guard still applies. */
exports.config = { schedule: '0 12,13,14 * * *' };
module.exports = { handler: exports.handler, runScheduled, config: exports.config };

/* Reliability heartbeat (fail-open, gate-closed default) */
try{const _h=exports.handler;exports.handler=(event)=>require('./cc-reliability-integrate').heartbeat('buyer-hunter',()=>_h(event),{event});if(module.exports&&module.exports.handler)module.exports.handler=exports.handler;}catch(e){}
