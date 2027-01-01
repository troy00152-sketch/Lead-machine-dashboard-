'use strict';
/* Buyer Hunter / Staging Vault live-display API for National Buyer
   Intelligence. Admin only (lm_auth cookie, same HMAC as
   cc-buyer-contacted; edge gate also covers this path).
   GET  -> {enabled, vault, duplicates, runs, analytics, coverage}
   POST {action:'resolve-duplicate', vaultId, decision} manual only.
   POST {action:'run-hunt'} authenticated manual kick (Dec 24, 2026,
   Troy): same runHunt/caps/gates as scheduled, mode 'manual-kick',
   so Hunter can be tested on demand instead of waiting for 8 AM.
   Gate closed (BUYER_HUNTER_LIVE!=='1'): enabled:false, NO Blobs
   read/write — production storage stays unactivated until Troy's
   separate authorization. No send/trace/distribution endpoints exist. */
const crypto = require('crypto');
const lib = require('./cc-buyer-hunter-lib');
const H = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' };
const json = (s, o) => ({ statusCode: s, headers: H, body: JSON.stringify(o) });

function isAdmin(event, env) {
  const secret = (env || process.env).GATE_SECRET || (env || process.env).DASHBOARD_PASSWORD;
  if (!secret) return false;
  const headers = event.headers || {};
  const cookie = String(headers.cookie || headers.Cookie || '')
    .split(';').map(s => s.trim()).find(s => s.startsWith('lm_auth='));
  if (!cookie) return false;
  const [expiry, sig] = cookie.slice(8).split('.');
  if (!expiry || !sig || parseInt(expiry, 10) * 1000 < Date.now()) return false;
  const expected = crypto.createHmac('sha256', secret).update(expiry).digest('hex');
  const a = Buffer.from(sig), b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

async function handle(event, deps = {}) {
  const env = deps.env || process.env;
  if (!isAdmin(event, env)) return json(401, { error: 'Not signed in' });
  if (!lib.liveEnabled(env))
    return json(200, { enabled: false, reason: 'live_gate_closed', send: false,
      note: 'Autonomous hunter not activated; UI shows labeled synthetic seed.' });
  const store = deps.store || lib.blobStore(event);
  const state = await lib.loadState(store);
  if (event.httpMethod === 'POST') {
    let body = {}; try { body = JSON.parse(event.body || '{}'); } catch (e) {}
    if (body.action === 'run-hunt') {
      const run = await lib.runHunt(state, deps.fetchImpl || fetch,
        deps.now || new Date(), { mode: 'manual-kick',
          loadBlobHeld: deps.loadBlobHeld || lib.blobHeldLoader(event) });
      if (!run.failed && !run.skippedRun) await lib.saveState(store, state);
      return json(run.failed ? 502 : 200, { ok: !run.failed, ran: !run.failed,
        reason: run.failed ? run.reason : undefined, run,
        analytics: lib.analytics(state), send: false });
    }
    if (body.action !== 'resolve-duplicate') return json(400, { error: 'unknown_action' });
    const out = lib.resolveDuplicate(state.vault, body.vaultId, body.decision);
    if (!out.ok) return json(400, out);
    await lib.saveState(store, state);
    return json(200, out);
  }
  return json(200, { enabled: true, send: false, threshold: lib.THRESHOLD, caps: lib.CAPS,
    vault: state.vault.records, duplicates: state.vault.duplicates,
    runs: state.runs, analytics: lib.analytics(state),
    weeklyReports: state.weeklyReports || [],
    latestWeeklyReport: (state.weeklyReports || [])[(state.weeklyReports || []).length - 1] || null,
    seenLedgerSize: Object.keys((state.seen && state.seen.buyers) || {}).length,
    coverage: lib.HUNTER.coverageMap() });
}
exports.handler = event => handle(event);
module.exports = { handler: exports.handler, handle, isAdmin };
