'use strict';
// marcus-protected-index-background.js
// BACKGROUND FUNCTION (filename ends in -background): up to 15 minutes.
// Builds the Marcus protected-contact index (cc-enrollments + cc-conversations)
// to completion, continuing from whatever progress is already saved.
// Writes ONLY marcus-protected-index and its lock. Never writes leads.
// Auth: header x-cc-tick-secret must match CC_TICK_SECRET (fail closed if unset).
// Triggered by cc-marcus-leads-api import-seed when the index is incomplete.

const lib = require('./marcus-list-hunter-lib');

const BUDGET_MS = 12 * 60 * 1000;

function header(event, name) {
  const h = (event && event.headers) || {};
  return String(h[name] || h[name.toLowerCase()] || h[name.toUpperCase()] || '');
}
function safeEqual(a, b) {
  a = String(a); b = String(b);
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i += 1) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
const json = (c, o) => ({ statusCode: c, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }, body: JSON.stringify(o) });

async function buildProtectedIndex(event, deps = {}) {
  const t0 = Date.now();
  const budget = deps.budgetMs || BUDGET_MS;
  const accStore = deps.accStore || lib.openBlobStore(lib.ACC_LEADS_STORE, event);
  const contactsStore = deps.contactsStore !== undefined ? deps.contactsStore : lib.openBlobStore(lib.CONTACTS_STORE, event);
  const convStore = deps.convStore !== undefined ? deps.convStore : lib.openBlobStore(lib.CONVERSATIONS_STORE, event);
  const owner = 'bg-' + t0 + '-' + Math.random().toString(36).slice(2, 8);
  const got = await lib.acquireProtectedIndexLock(accStore, owner);
  if (!got.acquired) {
    console.log('[marcus-protected-index] another builder holds the lock; exiting', JSON.stringify({ owner: got.lock && got.lock.owner }));
    return { ok: true, skipped: 'locked' };
  }
  let passes = 0;
  let last = null;
  try {
    while (Date.now() - t0 < budget) {
      passes += 1;
      last = await lib.refreshProtectedIndex(
        accStore,
        { [lib.CONTACTS_STORE]: contactsStore, [lib.CONVERSATIONS_STORE]: convStore },
        { deadlineAt: Math.min(t0 + budget, Date.now() + 60000), persist: true, concurrency: 50 }
      );
      const stores = {};
      for (const [n, b] of Object.entries((last.index && last.index.stores) || {})) stores[n] = { keyCount: b.keyCount || 0, indexed: Object.keys(b.entries || {}).length, unreadable: b.unreadable || 0 };
      console.log('[marcus-protected-index] pass', passes, JSON.stringify({ complete: last.complete, pending: last.pending, read: last.read, stores }));
      const lock = await lib.readProtectedIndexLock(accStore);
      if (lock && lock.owner === owner) await lib.writeStoreJson(accStore, lib.PROTECTED_INDEX_LOCK_KEY, Object.assign({}, lock, { heartbeatAt: Date.now() }));
      if (last.complete) break;
      if (last.unreadable) break; // fail closed; retrying cannot index non-JSON records
      if (last.read === 0 && !last.complete) break; // no progress possible in this pass
    }
  } finally {
    await lib.releaseProtectedIndexLock(accStore, owner);
  }
  return { ok: true, passes, complete: !!(last && last.complete), pending: last ? last.pending : null, ms: Date.now() - t0 };
}

exports.handler = async (event) => {
  const secret = process.env.CC_TICK_SECRET || '';
  if (!secret || !safeEqual(header(event, 'x-cc-tick-secret'), secret)) {
    console.log('[marcus-protected-index] refused: missing or wrong x-cc-tick-secret');
    return json(401, { ok: false, error: 'Unauthorized' });
  }
  try {
    const r = await buildProtectedIndex(event);
    return json(200, r);
  } catch (e) {
    console.log('[marcus-protected-index] failed:', String((e && e.message) || e).slice(0, 300));
    return json(500, { ok: false, error: String((e && e.message) || e).slice(0, 300) });
  }
};
exports.buildProtectedIndex = buildProtectedIndex;
