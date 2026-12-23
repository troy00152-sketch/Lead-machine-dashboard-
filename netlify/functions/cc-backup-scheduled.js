// cc-backup-scheduled.js — Phase 1 Data Protection nightly trigger
// (Dec 19, 2026). Schedule in netlify.toml: "0 7 * * *" = 2 AM EST.
// Separate from cc-backup.js on purpose: a scheduled function has no
// public URL (Netlify 403s direct HTTP), so binding the schedule to
// the Backup Center API function broke its status endpoint live.
// Only the scheduler shape (x-nf-event: schedule) runs this; manual
// runs go through the Backup Center (admin auth in cc-backup.js).
//
// Dec 20, 2026 (r2 backup timeout): this wrapper used to run the
// backup inline under the same 26s synchronous kill that timed out
// "Run backup now" 4x — a huge store (cc-conversations ~15.9k
// records) can never finish inside 26s, so the nightly would have
// died on the same store every night. It now triggers
// cc-backup-run-background.js (15-min background budget) with the
// x-cc-tick-secret header (CC_TICK_SECRET, verified in-function,
// fail closed — cc-watch pattern; gate.ts exempts that one path so
// this cookie-less trigger can reach it). If the secret or the
// trigger is unavailable it falls back to the old inline run, which
// still backs up every store that fits and defers the huge ones
// honestly instead of dying on them.
'use strict';
const backup = require('./cc-backup');

function siteBase(event) {
  const h = (event && event.headers) || {};
  const host = h['x-forwarded-host'] || h.host || h.Host || '';
  if (host) {
    const proto = h['x-forwarded-proto'] || h['X-Forwarded-Proto'] || 'https';
    return proto + '://' + host;
  }
  if (process.env.URL) return String(process.env.URL).replace(/\/$/, '');
  return 'https://leadmachineapp.com';
}

// Test hook (never set in production): inject a fake fetch.
let __testFetch = null;
function __setTestFetch(fn) { __testFetch = fn || null; }

async function triggerBackground(event, env) {
  const secret = (env || process.env).CC_TICK_SECRET || '';
  if (!secret) return { ok: false, error: 'CC_TICK_SECRET not set — cannot trigger background backup.' };
  const doFetch = __testFetch || fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    const res = await doFetch(siteBase(event) + '/.netlify/functions/cc-backup-run-background', {
      method: 'POST',
      signal: controller.signal,
      headers: { 'Content-Type': 'application/json', 'x-cc-tick-secret': secret },
      body: JSON.stringify({ source: 'nightly-schedule' }),
    });
    if (res.status === 202) return { ok: true, status: 202 };
    return { ok: false, status: res.status, error: 'background trigger got HTTP ' + res.status };
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err).slice(0, 200) };
  } finally {
    clearTimeout(timer);
  }
}

exports.handler = async (event) => {
  const headers = (event && event.headers) || {};
  if (headers['x-nf-event'] !== 'schedule') {
    return { statusCode: 403, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }, body: JSON.stringify({ error: 'Scheduled only — use Run backup in the Backup Center' }) };
  }
  const trig = await triggerBackground(event);
  if (trig.ok) {
    return { statusCode: 200, body: JSON.stringify({ ok: true, triggered: 'cc-backup-run-background', note: 'Full cycle running in background (12-min budget); progress persists per store in the vault.' }) };
  }
  // Fallback: inline sync-budget run (small stores complete, huge
  // stores defer honestly) — never silently skip the nightly.
  // Pass the scheduler event through: cc-backup needs it for
  // connectLambda(event) before getStore(), same as HTTP entry.
  const out = await backup.runNightlyBackup(event);
  return { statusCode: 200, body: JSON.stringify({ ok: out.ok, triggered: null, triggerError: trig.error, fallback: out }) };
};
module.exports = { handler: exports.handler, triggerBackground, siteBase, __setTestFetch };

/* Reliability heartbeat (fail-open, gate-closed default) */
try{const _h=exports.handler;exports.handler=(event)=>require('./cc-reliability-integrate').heartbeat('backup',()=>_h(event),{event});if(module.exports&&module.exports.handler)module.exports.handler=exports.handler;}catch(e){}
