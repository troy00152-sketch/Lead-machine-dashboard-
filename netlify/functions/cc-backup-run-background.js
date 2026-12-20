// cc-backup-run-background.js — full-cycle backup worker (Dec 20, 2026).
//
// BACKGROUND FUNCTION: filename MUST end in `-background.js` — Netlify
// runs it asynchronously for up to 15 min and answers the triggering
// POST with 202 immediately. URL keeps the suffix:
//   POST /.netlify/functions/cc-backup-run-background
//
// Why: r2 "Run backup now" timed out 4x with the cycle stuck at 7/42.
// The sync cc-backup function is killed at 26s, and one huge store
// (cc-conversations ~15.9k records, cc-enrollments ~17.1k) cannot be
// read/encrypted/written inside that window, so the round died before
// its manifest write and every retry hit the same store first. Here
// the same runBackup gets a 12-minute budget: huge stores finish
// whole, manifest + cycle persist after every store, and the Backup
// Center page polls cc-backup?action=status for live progress.
//
// Auth (in-function, fail closed): Troy's admin session cookie (page
// Run-now) OR header x-cc-tick-secret matching CC_TICK_SECRET (the
// nightly cc-backup-scheduled wrapper, which carries no cookie — same
// pattern as cc-watch). gate.ts exempts this path so the scheduler
// trigger can reach it; the exemption opens nothing by itself because
// both credentials are verified here before any work. If
// CC_TICK_SECRET is unset the secret path is disabled, never open.
'use strict';
const crypto = require('crypto');
const backup = require('./cc-backup');
const ccAuth = require('./cc-auth');

const BUDGET_MS = 12 * 60 * 1000;       // inside the 15-min bg limit
const STORE_BUDGET_MS = 10 * 60 * 1000; // one huge store may take minutes

function header(event, name) {
  const h = (event && event.headers) || {};
  return h[name] || h[name.toLowerCase()] ||
    h[name.split('-').map((p) => p.charAt(0).toUpperCase() + p.slice(1)).join('-')] || '';
}
function safeEqual(a, b) {
  const ba = Buffer.from(String(a)); const bb = Buffer.from(String(b));
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}
function authorized(event, env) {
  if (ccAuth.isAdmin(event)) return true;
  const secret = (env || process.env).CC_TICK_SECRET || '';
  if (!secret) return false; // fail closed: unset secret = no secret path
  const provided = header(event, 'x-cc-tick-secret');
  return !!provided && safeEqual(provided, secret);
}

// Test hooks (never set in production): inject fake stores + key so
// the auth/budget wiring is unit-testable with no network.
let __test = null;
function __setTestHooks(hooks) { __test = hooks || null; }

exports.handler = async (event) => {
  const json = (c, o) => ({ statusCode: c, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }, body: JSON.stringify(o) });
  if (!authorized(event)) return json(401, { error: 'Not signed in.' });
  const key = __test && __test.key ? __test.key : backup.keyFromEnv();
  if (!key) return json(200, { ok: false, error: 'BACKUP_ENCRYPTION_KEY not set — background backup skipped, nothing faked.' });
  const getStore = __test && __test.getStore ? __test.getStore : backup.getStoreFor(event);
  const run = await backup.runBackup(getStore, key, {
    budgetMs: __test && __test.budgetMs ? __test.budgetMs : BUDGET_MS,
    storeBudgetMs: __test && __test.storeBudgetMs ? __test.storeBudgetMs : STORE_BUDGET_MS,
    parallelism: 50,
  });
  return json(200, { ok: true, run });
};
module.exports = { handler: exports.handler, authorized, __setTestHooks, BUDGET_MS, STORE_BUDGET_MS };
