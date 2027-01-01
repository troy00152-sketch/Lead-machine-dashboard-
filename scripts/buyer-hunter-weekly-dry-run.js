'use strict';
/* Weekly Buyer Hunter dry run: live public county sources, ALL writes
   stubbed in memory. Never opens production Blobs. Other buyer Blobs
   stores (contacted, blast log, activity, verified, consent) are not
   readable locally, so dedupe here covers the bundled Master Buyers /
   BuyerVault snapshots + the hunter's own vault/seen-ledger only. */
const lib = require('../netlify/functions/cc-buyer-hunter-lib');
const WK = lib.WK;
const log = [];
const fetchImpl = async (url, opts) => {
  const t = Date.now();
  try { const res = await fetch(url, opts); const txt = await res.clone().text();
    let n = null; try { n = (JSON.parse(txt).features || []).length; } catch (e) {}
    log.push({ src: url.split('/rest/')[0].split('//')[1], status: res.status, rows: n, ms: Date.now() - t });
    return new Response(txt, { status: res.status });
  } catch (e) { log.push({ src: url.split('/rest/')[0].split('//')[1], error: String(e.message || e), ms: Date.now() - t }); throw e; }
};
(async () => {
  const mem = new Map(); const writes = [];
  const store = { get: async k => mem.has(k) ? JSON.parse(JSON.stringify(mem.get(k))) : null,
    setJSON: async (k, v) => { writes.push(k); mem.set(k, JSON.parse(JSON.stringify(v))); } };
  const blobReads = {};
  const loadBlobHeld = ix => WK.loadBlobStores(ix, name => { blobReads[name] = 'stubbed (not read locally)'; return { get: async () => null, list: async () => ({ blobs: [] }) }; });
  const now = new Date();
  const state = await lib.loadState(store);
  const t0 = Date.now();
  const run1 = await lib.runHunt(state, fetchImpl, now, { loadBlobHeld, budgetMs: Number(process.env.DRY_BUDGET_MS || 19000) });
  if (!run1.failed && !run1.skippedRun) await lib.saveState(store, state);
  const ms1 = Date.now() - t0;
  const state2 = await lib.loadState(store);
  const run2 = await lib.runHunt(state2, fetchImpl, new Date(now.getTime() + 3600e3), { loadBlobHeld });
  const rep = run1.report || {};
  const byMarket = {};
  Object.entries(rep.byMarket || {}).forEach(([k, m]) => { byMarket[k] = { rows: m.rows, status: m.status, repeatBuyers4Plus: m.repeatBuyers4Plus, newBuyers: m.newBuyers, duplicatesSkipped: m.duplicatesSkipped }; });
  const dupList = [];
  console.log(JSON.stringify({ now: now.toISOString(), week: run1.week, failed: !!run1.failed, reason: run1.reason,
    firstRunMs: ms1, rowsSeen: run1.seen, normalized: run1.normalized,
    newBuyers: rep.newBuyers, duplicatesSkipped: rep.duplicatesSkipped, repeatBuyers4Plus: rep.repeatBuyers4Plus,
    belowThreshold: rep.belowThreshold, duplicateSources: rep.duplicateSources, byMarket,
    heldSources: rep.heldSources, blobReads, skippedNormalize: run1.skipped,
    vaultSaved: state.vault.records.length, vaultAllUnverified: state.vault.records.every(r => r.verification === 'unverified' && r.send === false && r.contact === null),
    seenLedger: Object.keys(state.seen.buyers).length, memoryWrites: writes,
    secondRunSameWeek: { skippedRun: !!run2.skippedRun, reason: run2.reason, newBuyers: run2.newBuyers },
    sampleNew: state.vault.records.slice(0, 8).map(r => ({ name: r.name, county: r.county, n: r.verifiedPurchases, mail: r.mailingAddress })),
    fetchLog: log }, null, 1));
})().catch(e => { console.error(e); process.exit(1); });
