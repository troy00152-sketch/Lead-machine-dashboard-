// Dec25 blocker3: read-only Blobs diag — key count + newest/oldest
// saleDate per comps cache store, no full records exposed.
'use strict';
const ccAuth = require('./cc-auth');
const STORES = ['cc-comps-cache', 'cc-county-evidence-cache'];
function datesIn(v, out, depth) {
  if (!v || depth > 4) return out;
  if (Array.isArray(v)) { for (const x of v) datesIn(x, out, depth + 1); return out; }
  if (typeof v === 'object') {
    for (const k of ['date', 'saleDate', 'soldDate']) {
      const s = v[k];
      if (typeof s === 'string' && /^\d{4}-\d{2}-\d{2}/.test(s)) out.push(s.slice(0, 10));
    }
    for (const k of ['anchors', 'best3', 'sales', 'comps']) if (v[k]) datesIn(v[k], out, depth + 1);
  }
  return out;
}
async function diagStore(store, name, cap) {
  const listed = await store.list();
  const keys = ((listed && listed.blobs) || []).map(b => b.key).filter(Boolean);
  const dates = [];
  let read = 0;
  for (const k of keys.slice(0, cap || 200)) {
    try { const v = await store.get(k, { type: 'json' }); read++; datesIn(v, dates, 0); } catch (e) {}
  }
  dates.sort();
  return { store: name, keyCount: keys.length, keysRead: read,
    saleDatesFound: dates.length,
    oldestSaleDate: dates[0] || null, newestSaleDate: dates[dates.length - 1] || null };
}
exports.handler = async (event) => {
  const json = (c, o) => ({ statusCode: c, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }, body: JSON.stringify(o) });
  if (!ccAuth.isAdmin(event)) return json(401, { error: 'Not signed in.' });
  let blobs;
  try { blobs = require('@netlify/blobs'); if (blobs.connectLambda) blobs.connectLambda(event); }
  catch (e) { return json(200, { ok: false, error: 'blobs unavailable: ' + e.message }); }
  const out = [];
  for (const name of STORES) {
    try { out.push(await diagStore(blobs.getStore(name), name)); }
    catch (e) { out.push({ store: name, keyCount: null, error: String(e.message || e).slice(0, 160) }); }
  }
  return json(200, { ok: true, readOnly: true, stores: out });
};
exports._test = { diagStore, datesIn, STORES };
