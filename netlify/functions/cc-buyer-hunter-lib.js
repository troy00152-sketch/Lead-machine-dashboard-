'use strict';
/* Autonomous National Buyer Hunter — Option B core (Netlify Scheduled
   Function + Blobs). Built local Dec 22, 2026; NOT activated.
   Activation gate: env BUYER_HUNTER_LIVE must equal '1' (Troy's separate
   authorization). Gate closed = no fetch, no Blobs read/write, no spend.
   Rules preserved: free county/GIS only, caps 500/run + 200/county, $0;
   repeat buyers only (>=4 verified purchases address+date+price+source;
   1-3 stay in ledger, never vault); GIS sale != proven cash (probable at
   best, confirmed only by manual verifiedBuyer flag); dedupe flag only,
   never auto-merge; candidates unscored/no-contact/ineligible/send=false;
   sending/tracing/distribution permanently absent from this module. */
const HUNTER = require('../../buyer-platform/hunter.js');
const SV = require('../../buyer-platform/staging-vault.js');

const STORE_NAME = 'cc-buyer-hunter';
const THRESHOLD = 4;
const CAPS = { perRun: 500, perCounty: 200 };
const ARCGIS = {
  'cuyahoga-oh-parcels': { where: 'last_sales_amount > 0', orderBy: 'last_transfer_date DESC' },
  'duval-fl-fdor': { where: 'CO_NO=26 AND SALE_PRC1 > 0', orderBy: 'SALE_YR1 DESC,SALE_MO1 DESC' },
  'pitt-nc-onemap': { where: "cntyname='Pitt' AND saledate IS NOT NULL", orderBy: 'saledate DESC' },
};
const liveEnabled = env => (env || process.env).BUYER_HUNTER_LIVE === '1';

/* 8:00 AM America/New_York, DST-safe: netlify.toml fires 12:00+13:00 UTC
   daily; only the fire landing in ET hour 8 runs, once per ET date. */
function etParts(now) {
  const p = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York',
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' })
    .formatToParts(now || new Date());
  const g = t => p.find(x => x.type === t).value;
  return { date: `${g('year')}-${g('month')}-${g('day')}`, hour: parseInt(g('hour'), 10) };
}

const normName = s => String(s || '').toUpperCase().replace(/[^A-Z0-9 ]/g, ' ')
  .replace(/\b(LLC|INC|CORP|CO|LTD|LP|LLP|TRUST|THE)\b/g, '').replace(/\s+/g, ' ').trim();
const buyerKey = r => normName(r && r.name) + '|' + String((r && r.state) || '').toUpperCase();
const purchaseKey = r => [String(r.purchase.address).toUpperCase().trim(), r.purchase.date, r.purchase.price].join('|');

/* Persistent purchase ledger (plain object, Blobs-serialized). */
function ledgerRecord(ledger, records) {
  ledger.buyers = ledger.buyers || {};
  const touched = {};
  (records || []).forEach(r => {
    if (!r || !SV.confirmedEvidence(r.purchase)) return; // unverified never counts (Pitt NC no price)
    const k = buyerKey(r);
    const b = ledger.buyers[k] || (ledger.buyers[k] = { name: r.name, state: r.state, purchases: {} });
    b.purchases[purchaseKey(r)] = { address: r.purchase.address, date: r.purchase.date,
      price: r.purchase.price, source: r.purchase.source, county: r.county, city: r.city, zip: r.zip };
    touched[k] = Object.keys(b.purchases).length;
  });
  return touched;
}
const ledgerCount = (ledger, k) => ledger.buyers && ledger.buyers[k]
  ? Object.keys(ledger.buyers[k].purchases).length : 0;

function repeatGate(records, ledger) {
  const counts = ledgerRecord(ledger, records);
  const byBuyer = {};
  (records || []).forEach(r => { if (r) (byBuyer[buyerKey(r)] = byBuyer[buyerKey(r)] || []).push(r); });
  const stackable = [], excluded = [];
  Object.entries(byBuyer).forEach(([k, recs]) => {
    const verified = counts[k] || ledgerCount(ledger, k);
    if (verified >= THRESHOLD) {
      const latest = recs.filter(r => SV.confirmedEvidence(r.purchase))
        .sort((a, b) => String(b.purchase.date).localeCompare(String(a.purchase.date)))[0] || recs[0];
      stackable.push({ ...latest, verifiedPurchases: verified, repeatBuyer: true,
        classificationNote: 'probable buyer — 4+ verified purchases, cash not proven' });
    } else excluded.push({ name: recs[0].name, state: recs[0].state, verifiedPurchases: verified,
      reason: verified === 0 ? 'no_verified_purchase_evidence' : 'below_repeat_threshold_4' });
  });
  return { stackable, excluded, threshold: THRESHOLD };
}

/* Vault state (plain object): records + duplicate flags, manual review. */
function sanitize(r, i) {
  const { phone, email, phones, emails, contact, ...rest } = r || {};
  return { ...rest, vaultId: r.vaultId || ('SV-' + String(i + 1).padStart(4, '0')),
    name: String(r.name || 'Unknown candidate'), state: String(r.state || '').toUpperCase(),
    county: String(r.county || 'Unknown'), city: String(r.city || ''), zip: String(r.zip || ''),
    source: String(r.source || 'unknown'), purchase: r.purchase || null,
    cashSignal: r.cashSignal || 'unknown',
    stage: SV.STAGES.includes(r.stage) ? r.stage : 'intake',
    duplicateOf: r.duplicateOf || null, duplicateResolution: r.duplicateResolution || null,
    score: null, scored: false, contact: null, consent: 'unknown',
    eligible: false, send: false, synthetic: false,
    stackedAt: r.stackedAt || new Date().toISOString() };
}
function vaultIntake(vault, batch) {
  vault.records = vault.records || []; vault.duplicates = vault.duplicates || [];
  const byKey = new Map(vault.records.map(r => [SV.dedupeKey(r), r.vaultId]));
  let accepted = 0, dupes = 0;
  (batch || []).forEach(raw => {
    const r = sanitize(raw, vault.records.length);
    while (vault.records.some(x => x.vaultId === r.vaultId))
      r.vaultId = 'SV-' + String(parseInt(r.vaultId.slice(3), 10) + 1).padStart(4, '0');
    const k = SV.dedupeKey(r);
    if (byKey.has(k)) {
      r.stage = 'dedupe-review'; r.duplicateOf = byKey.get(k); dupes++;
      if (!vault.duplicates.some(d => d.vaultId === r.vaultId))
        vault.duplicates.push({ vaultId: r.vaultId, duplicateOf: r.duplicateOf, key: k });
    } else { byKey.set(k, r.vaultId); accepted++;
      if (SV.confirmedEvidence(r.purchase)) r.stage = 'verify-queue'; }
    vault.records.push(r);
  });
  return { accepted, duplicates: dupes, total: vault.records.length, send: false };
}
function resolveDuplicate(vault, vaultId, decision) {
  const r = (vault.records || []).find(x => x.vaultId === vaultId);
  if (!r || !r.duplicateOf) return { ok: false, reason: 'not_a_flagged_duplicate' };
  if (decision === 'keep-separate') { r.duplicateResolution = 'kept-separate-manual';
    r.duplicateOf = null; r.stage = SV.confirmedEvidence(r.purchase) ? 'verify-queue' : 'intake'; }
  else if (decision === 'hold-duplicate') { r.duplicateResolution = 'held-manual'; r.stage = 'held'; }
  else return { ok: false, reason: 'invalid_decision', options: ['keep-separate', 'hold-duplicate'] };
  return { ok: true, vaultId, decision, merged: false, stage: r.stage, send: false };
}
function analytics(state) {
  const records = state.vault.records || [], runs = state.runs || [];
  const cls = { candidate: 0, 'probable-buyer': 0, 'confirmed-buyer': 0 };
  const byStage = {}; SV.STAGES.forEach(s => byStage[s] = 0);
  records.forEach(r => { cls[SV.classify(r)]++; byStage[r.stage]++; });
  const ledgerBuyers = Object.values(state.ledger.buyers || {});
  return { vaultTotal: records.length, byStage, classifications: cls,
    duplicatesUnresolved: records.filter(r => r.duplicateOf && !r.duplicateResolution).length,
    evidenceComplete: records.filter(r => SV.confirmedEvidence(r.purchase)).length,
    traceLater: byStage['trace-later'], traceAuthorized: 0,
    ledgerBuyers: ledgerBuyers.length,
    ledgerAtThreshold: ledgerBuyers.filter(b => Object.keys(b.purchases).length >= THRESHOLD).length,
    liveRuns: runs.length, seen: runs.reduce((a, r) => a + (r.seen || 0), 0),
    stacked: runs.reduce((a, r) => a + (r.stacked || 0), 0),
    traced: 0, contacted: 0, spend: 0, send: false,
    coverage: HUNTER.coverageMap().summary,
    caveat: 'Candidates are not verified buyers; GIS sales are not proven cash.' };
}

function arcgisUrl(src, limit) {
  const a = ARCGIS[src.id]; if (!a) return null;
  const q = new URLSearchParams({ where: a.where,
    outFields: Object.values(src.fields || {}).join(','), orderByFields: a.orderBy,
    resultRecordCount: String(Math.min(limit, CAPS.perCounty)),
    returnGeometry: 'false', f: 'json' });
  return src.endpoint.replace(/\/$/, '') + '/query?' + q.toString();
}
async function fetchAll(fetchImpl) {
  const rows = [], perSource = {};
  for (const src of HUNTER.SOURCES) {
    if (rows.length >= CAPS.perRun) { perSource[src.id] = { skipped: 'run_cap_reached' }; continue; }
    if (src.status.startsWith('blocked')) { perSource[src.id] = { skipped: 'source_blocked' }; continue; }
    if (!src.saleFields) { perSource[src.id] = { skipped: 'proxy_only_not_a_purchase' }; continue; }
    if (!ARCGIS[src.id]) { perSource[src.id] = { skipped: 'bulk_source_no_query_api' }; continue; }
    try {
      const limit = Math.min(CAPS.perCounty, CAPS.perRun - rows.length);
      const res = await fetchImpl(arcgisUrl(src, limit), { signal: AbortSignal.timeout(20000) });
      if (!res.ok) throw new Error('http_' + res.status);
      const body = await res.json();
      if (body.error) throw new Error('arcgis_' + (body.error.code || 'error'));
      const taken = (body.features || []).slice(0, limit).map(f => f.attributes || {});
      taken.forEach(attrs => rows.push({ src: src.id, attrs }));
      perSource[src.id] = { fetched: taken.length };
    } catch (e) { perSource[src.id] = { error: String((e && e.message) || e) }; }
  }
  return { rows: rows.slice(0, CAPS.perRun), perSource };
}

/* One hunt over injected state+fetch (synthetic-testable, no I/O here). */
async function runHunt(state, fetchImpl, now) {
  const { rows, perSource } = await fetchAll(fetchImpl);
  const normalized = [], skipped = {};
  rows.forEach(({ src, attrs }) => {
    const n = HUNTER.normalize(src, attrs);
    if (n.ok) normalized.push(n.record);
    else skipped[n.reason] = (skipped[n.reason] || 0) + 1;
  });
  const gate = repeatGate(normalized, state.ledger);
  const intake = vaultIntake(state.vault, gate.stackable);
  const run = { id: 'run-' + etParts(now).date, dateET: etParts(now).date,
    mode: 'live-scheduled', seen: rows.length, normalized: normalized.length,
    stacked: gate.stackable.length, accepted: intake.accepted, duplicates: intake.duplicates,
    excludedBelowThreshold: gate.excluded.length, skipped, perSource,
    traced: 0, contacted: 0, spend: 0, send: false, at: (now || new Date()).toISOString() };
  state.runs = state.runs || []; state.runs.push(run);
  return run;
}

/* Blobs persistence: one store, keys ledger/vault/runs (+lock). */
function blobStore(event) {
  const blobs = require('@netlify/blobs');
  try { if (typeof blobs.connectLambda === 'function') blobs.connectLambda(event); } catch (e) {}
  return blobs.getStore({ name: STORE_NAME });
}
async function loadState(store) {
  const [ledger, vault, runs] = await Promise.all([
    store.get('ledger', { type: 'json' }), store.get('vault', { type: 'json' }),
    store.get('runs', { type: 'json' })]);
  return { ledger: ledger || { version: 1, threshold: THRESHOLD, buyers: {} },
    vault: vault || { version: 1, records: [], duplicates: [] }, runs: runs || [] };
}
async function saveState(store, state) {
  await Promise.all([store.setJSON('ledger', state.ledger),
    store.setJSON('vault', state.vault), store.setJSON('runs', state.runs)]);
}

module.exports = { STORE_NAME, THRESHOLD, CAPS, liveEnabled, etParts, buyerKey,
  ledgerRecord, ledgerCount, repeatGate, sanitize, vaultIntake, resolveDuplicate,
  analytics, arcgisUrl, fetchAll, runHunt, blobStore, loadState, saveState, HUNTER, SV };
