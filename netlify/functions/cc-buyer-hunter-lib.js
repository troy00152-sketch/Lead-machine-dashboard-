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
const WK = require('./cc-buyer-hunter-weekly');

const STORE_NAME = 'cc-buyer-hunter';
const THRESHOLD = 4;
const CAPS = { perRun: 500, perCounty: 200 };
/* Weekly pull (Dec 31, 2026): a 200-row slice almost never contains one
   owner 4 times, so repeat buyers were missed. Each queryable source is
   now read in full for recent sales (prior calendar year onward) with
   keyset paging on the object id, plus the owner mailing address for
   dedupe. Duval: the statewide layer rejects orderByFields on
   SALE_YR1/SALE_MO1 (HTTP 400, Dec 27 audit) but accepts OBJECTID, and
   pages are slow/flaky, so Duval keeps a persisted cursor and continues
   where the previous week stopped (wraps to the start at the end).
   Pitt NC: 'saledate' is empty on the live layer (0 of 81,390 rows,
   Dec 31 probe); 'transfdate' carries the transfer date. Pitt still has
   no sale price, so Pitt rows never become verified-purchase evidence. */
const ARCGIS = {
  'cuyahoga-oh-parcels': { where: 'last_sales_amount > 0', oid: 'ObjectID', pageSize: 5000, maxPages: 12,
    recent: y => "last_transfer_date >= DATE '" + y + "-01-01'",
    mail: { street: 'mail_addr_street', city: 'mail_city', state: 'mail_state', zip: 'mail_zip' } },
  'duval-fl-fdor': { where: 'CO_NO=26 AND SALE_PRC1 > 0', oid: 'OBJECTID', pageSize: 2000, maxPages: 3,
    recent: y => 'SALE_YR1 >= ' + y, cursor: true,
    mail: { street: 'OWN_ADDR1', city: 'OWN_CITY', state: 'OWN_STATE', zip: 'OWN_ZIPCD' } },
  'pitt-nc-onemap': { where: "cntyname='Pitt' AND transfdate IS NOT NULL", oid: 'objectid', pageSize: 5000, maxPages: 1,
    dateField: 'transfdate',
    mail: { street: 'mailadd', city: 'mcity', state: 'mstate', zip: 'mzip' } },
};
/* Per-source fetch budget (Dec 27 audit): 7s aborted slow-but-valid
   Duval replies (~8s+). Parallel across sources; pages within a source
   are sequential. The whole fetch phase is bounded by FETCH_BUDGET_MS so
   the hunt saves state inside the 26s function timeout. */
const FETCH_TIMEOUT_MS = 18000;
const FETCH_BUDGET_MS = 19000;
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

function recentYear(now) {
  return parseInt(etParts(now || new Date()).date.slice(0, 4), 10) - 1;
}
function arcgisUrl(src, limit, now, afterOid) {
  const a = ARCGIS[src.id]; if (!a) return null;
  let where = a.where;
  if (a.recent) where += ' AND ' + a.recent(recentYear(now));
  if (afterOid != null) where += ' AND ' + a.oid + ' > ' + Number(afterOid);
  const fields = new Set([a.oid].concat(Object.values(src.fields || {})));
  if (a.dateField) fields.add(a.dateField);
  Object.values(a.mail || {}).forEach(f => fields.add(f));
  const q = new URLSearchParams({ where, outFields: [...fields].join(','),
    orderByFields: a.oid + ' ASC', resultRecordCount: String(limit || a.pageSize),
    returnGeometry: 'false', f: 'json' });
  return src.endpoint.replace(/\/$/, '') + '/query?' + q.toString();
}
async function fetchPage(fetchImpl, url, timeout) {
  const res = await fetchImpl(url, { signal: AbortSignal.timeout(Math.max(1000, timeout)) });
  if (!res.ok) throw new Error('http_' + res.status);
  const body = await res.json();
  if (body.error) throw new Error('arcgis_' + (body.error.code || 'error'));
  return body.features || [];
}
async function fetchAll(fetchImpl, now, opts = {}) {
  /* Parallel across sources (Dec 23, 2026 no-run audit). */
  const deadline = Date.now() + (opts.budgetMs || FETCH_BUDGET_MS);
  const cursors = opts.cursors || {};
  const perSource = {};
  const results = await Promise.all(HUNTER.SOURCES.map(async (src) => {
    if (src.status.startsWith('blocked')) { perSource[src.id] = { skipped: 'source_blocked' }; return []; }
    if (!src.saleFields) { perSource[src.id] = { skipped: 'proxy_only_not_a_purchase' }; return []; }
    if (!ARCGIS[src.id]) { perSource[src.id] = { skipped: 'bulk_source_no_query_api' }; return []; }
    const a = ARCGIS[src.id];
    const info = { fetched: 0, pages: 0, complete: false };
    perSource[src.id] = info;
    const out = [];
    let after = a.cursor && cursors[src.id] != null ? Number(cursors[src.id]) : null;
    const startAfter = after;
    let wrapped = false;
    try {
      for (let page = 0; page < a.maxPages; page++) {
        const left = deadline - Date.now();
        if (left < 1500 && page > 0) { info.stopped = 'time_budget'; break; }
        let feats, err;
        for (let attempt = 0; attempt < 2; attempt++) {
          try { feats = await fetchPage(fetchImpl, arcgisUrl(src, a.pageSize, now, after),
            Math.min(FETCH_TIMEOUT_MS, Math.max(1000, deadline - Date.now()))); err = null; break; }
          catch (e) { err = e; if (deadline - Date.now() < 3000) break; }
        }
        if (err) throw err;
        info.pages++;
        const taken = feats.map(f => f.attributes || {});
        taken.forEach(attrs => out.push({ src: src.id, attrs }));
        if (taken.length < a.pageSize) {
          if (a.cursor && startAfter != null && !wrapped) { wrapped = true; after = null; continue; }
          info.complete = true; if (a.cursor) cursors[src.id] = null; break;
        }
        const ids = taken.map(t => Number(t[a.oid])).filter(Number.isFinite);
        if (!ids.length) { info.complete = true; break; }
        after = Math.max(...ids);
        if (a.cursor) cursors[src.id] = after;
      }
      info.fetched = out.length;
      if (a.cursor) info.cursor = cursors[src.id] == null ? null : cursors[src.id];
      if (!info.complete && !info.stopped) info.stopped = 'page_cap';
      return out;
    } catch (e) {
      info.fetched = out.length;
      if (!out.length) { delete info.fetched; info.error = String((e && e.message) || e); }
      else info.partialError = String((e && e.message) || e);
      return out;
    }
  }));
  return { rows: results.flat(), perSource };
}

function mailingOf(srcId, attrs) {
  const m = (ARCGIS[srcId] || {}).mail; if (!m) return null;
  const street = String(attrs[m.street] || '').trim();
  if (!street) return null;
  return { street, city: String(attrs[m.city] || '').trim(), state: String(attrs[m.state] || '').trim(),
    zip: String(attrs[m.zip] || '').trim().slice(0, 5) };
}

/* One hunt over injected state+fetch (synthetic-testable, no I/O here
   unless opts.heldIndex is absent, in which case bundled snapshots load).
   Weekly (Dec 31, 2026): at most one completed pull per ISO week (ET). */
async function runHunt(state, fetchImpl, now, opts = {}) {
  now = now || new Date();
  const wk = WK.etWeek(now);
  state.runs = state.runs || [];
  const done = state.runs.find(r => r.week === wk.week && !r.failed);
  if (done && !opts.force)
    return { id: 'skip-' + wk.date, dateET: wk.date, week: wk.week, mode: opts.mode || 'live-scheduled',
      ran: false, skippedRun: true, reason: 'already_ran_this_week_et', previousRun: done.id,
      newBuyers: 0, duplicatesSkipped: 0, traced: 0, contacted: 0, spend: 0, send: false };
  state.cursors = state.cursors || {};
  const cursorsBefore = { ...state.cursors };
  const { rows, perSource } = await fetchAll(fetchImpl, now, { cursors: state.cursors, budgetMs: opts.budgetMs });
  const normalized = [], skipped = {};
  const mailByBuyer = {};
  rows.forEach(({ src, attrs }) => {
    const a = { ...attrs };
    const df = ARCGIS[src] && ARCGIS[src].dateField;
    if (df && (a.saledate == null) && a[df] != null) a.saledate = a[df];
    const n = HUNTER.normalize(src, a);
    if (n.ok) {
      const m = mailingOf(src, attrs);
      if (m) { n.record.mailing = m; const k = WK.normName(n.record.name);
        (mailByBuyer[k] = mailByBuyer[k] || []).push(m); }
      normalized.push(n.record);
    } else skipped[n.reason] = (skipped[n.reason] || 0) + 1;
  });
  const gate = repeatGate(normalized, state.ledger);

  /* Held buyers: bundled snapshots + Blobs stores + seen-ledger + vault. */
  const ix = opts.heldIndex || WK.createIndex();
  const heldSources = opts.heldIndex ? (opts.heldSources || { injected: true }) : WK.loadBundled(ix);
  if (!opts.heldIndex && typeof opts.loadBlobHeld === 'function')
    heldSources.blobStores = await opts.loadBlobHeld(ix);
  state.seen = state.seen || { version: 1, buyers: {} };
  WK.addSeen(ix, state.seen, state);

  const market = {};
  const mk = c => c.county + ', ' + c.state;
  HUNTER.SOURCES.forEach(src => { market[src.county + ', ' + src.state] = { source: src.id,
    rows: (perSource[src.id] && perSource[src.id].fetched) || 0,
    status: perSource[src.id] && (perSource[src.id].error ? 'error: ' + perSource[src.id].error
      : perSource[src.id].skipped ? perSource[src.id].skipped
      : perSource[src.id].partialError ? 'partial: ' + perSource[src.id].partialError
      : perSource[src.id].complete ? 'complete' : 'partial (' + (perSource[src.id].stopped || '') + ')'),
    repeatBuyers4Plus: 0, newBuyers: 0, duplicatesSkipped: 0 }; });
  const fresh = [], dups = [], seenInBatch = new Set();
  let perCounty = {};
  gate.stackable.forEach(r => {
    const m = market[mk(r)] || (market[mk(r)] = { repeatBuyers4Plus: 0, newBuyers: 0, duplicatesSkipped: 0 });
    m.repeatBuyers4Plus++;
    const nk = WK.normName(r.name);
    const cand = { name: r.name, state: r.state, mailings: mailByBuyer[nk] || (r.mailing ? [r.mailing] : []) };
    let hit = WK.matchHeld(ix, cand);
    if (!hit.dup && seenInBatch.has(nk)) hit = { dup: true, source: 'same-run', how: 'name' };
    if (hit.dup) { dups.push({ name: r.name, state: r.state, market: mk(r), source: hit.source, how: hit.how });
      m.duplicatesSkipped++; return; }
    if (fresh.length >= CAPS.perRun || (perCounty[mk(r)] || 0) >= CAPS.perCounty) { m.capped = (m.capped || 0) + 1; return; }
    seenInBatch.add(nk); perCounty[mk(r)] = (perCounty[mk(r)] || 0) + 1;
    const mail = cand.mailings[0];
    fresh.push({ ...r, mailingAddress: mail ? mail.street : null, mailingZip: mail ? mail.zip : null,
      mailingCity: mail ? mail.city : null, mailingState: mail ? mail.state : null,
      verification: 'unverified', verified: false,
      verificationNote: 'Unverified until skip trace (PropertyReach Core, Troy go only) + phone + buy box check',
      week: wk.week });
    m.newBuyers++;
  });
  const intake = vaultIntake(state.vault, fresh);
  // Mark staged buyers in the seen-ledger (persisted) so later weeks never re-pull them.
  fresh.forEach(r => { state.seen.buyers[WK.normName(r.name)] = { name: r.name, state: r.state,
    mail: r.mailingAddress || null, mailZip: r.mailingZip || null, week: wk.week, outcome: 'staged' }; });
  dups.forEach(d => { const k = WK.normName(d.name); if (!state.seen.buyers[k])
    state.seen.buyers[k] = { name: d.name, state: d.state, week: wk.week, outcome: 'duplicate_skipped', of: d.source }; });
  // Newly staged records are unverified candidates.
  state.vault.records.forEach(r => { if (r.verification == null) r.verification = 'unverified'; });

  const report = { week: wk.week, dateET: wk.date, at: now.toISOString(), mode: opts.mode || 'live-scheduled',
    newBuyers: fresh.length, duplicatesSkipped: dups.length,
    cappedNotSaved: Object.values(market).reduce((a, m) => a + (m.capped || 0), 0),
    repeatBuyers4Plus: gate.stackable.length, belowThreshold: gate.excluded.length,
    rowsSeen: rows.length, byMarket: market, duplicateSources: dups.reduce((a, d) => { a[d.source] = (a[d.source] || 0) + 1; return a; }, {}),
    heldSources, heldUnavailable: ix.unavailable.slice(),
    seenLedgerSize: Object.keys(state.seen.buyers).length,
    verification: 'unverified', traced: 0, contacted: 0, spend: 0, send: false };
  const run = { id: 'run-' + wk.date + (opts.mode === 'manual-kick' ? '-manual-' + now.getTime() : ''),
    dateET: wk.date, week: wk.week,
    mode: opts.mode || 'live-scheduled', seen: rows.length, normalized: normalized.length,
    stacked: fresh.length, accepted: intake.accepted, duplicates: dups.length + intake.duplicates,
    newBuyers: fresh.length, duplicatesSkipped: dups.length,
    excludedBelowThreshold: gate.excluded.length, skipped, perSource, report,
    traced: 0, contacted: 0, spend: 0, send: false, at: now.toISOString() };
  /* All queryable sources errored + zero rows = failed hunt, NOT a
     completed week: leave state.runs untouched so a later fire retries. */
  const queryable = Object.values(perSource).filter(v => v.fetched != null || v.error);
  if (!rows.length && queryable.length && queryable.every(v => v.error)) {
    state.cursors = cursorsBefore;
    return { ...run, failed: true, reason: 'all_sources_failed' };
  }
  state.runs.push(run);
  state.weeklyReports = (state.weeklyReports || []).filter(x => x.week !== wk.week).concat([report]).slice(-52);
  return run;
}

/* Blobs persistence: one store, keys ledger/vault/runs (+lock). */
function blobStore(event) {
  const blobs = require('@netlify/blobs');
  try { if (typeof blobs.connectLambda === 'function') blobs.connectLambda(event); } catch (e) {}
  return blobs.getStore({ name: STORE_NAME });
}
async function loadState(store) {
  const [ledger, vault, runs, seen, weeklyReports, cursors] = await Promise.all([
    store.get('ledger', { type: 'json' }), store.get('vault', { type: 'json' }),
    store.get('runs', { type: 'json' }), store.get(WK.SEEN_KEY, { type: 'json' }),
    store.get(WK.REPORTS_KEY, { type: 'json' }), store.get(WK.CURSORS_KEY, { type: 'json' })]);
  return { ledger: ledger || { version: 1, threshold: THRESHOLD, buyers: {} },
    vault: vault || { version: 1, records: [], duplicates: [] }, runs: runs || [],
    seen: seen || { version: 1, buyers: {} }, weeklyReports: weeklyReports || [], cursors: cursors || {} };
}
async function saveState(store, state) {
  await Promise.all([store.setJSON('ledger', state.ledger),
    store.setJSON('vault', state.vault), store.setJSON('runs', state.runs),
    store.setJSON(WK.SEEN_KEY, state.seen || { version: 1, buyers: {} }),
    store.setJSON(WK.REPORTS_KEY, state.weeklyReports || []),
    store.setJSON(WK.CURSORS_KEY, state.cursors || {})]);
}

/* Read-only access to the other buyer Blobs stores (dedupe only).
   The returned stores are wrapped so only get/list exist: no set,
   setJSON or delete can reach Master Buyers, BuyerVault, contacted,
   blast log, verified, consent or activity stores from the hunter. */
function readOnly(s) {
  return { get: (k, o) => s.get(k, o), list: o => s.list(o) };
}
let blobOpenerForTests = null; // tests only: records which stores are opened
function setBlobOpenerForTests(fn) { blobOpenerForTests = fn; }
function blobHeldLoader(event) {
  return ix => WK.loadBlobStores(ix, name => {
    if (blobOpenerForTests) return readOnly(blobOpenerForTests(name));
    const blobs = require('@netlify/blobs');
    try { if (typeof blobs.connectLambda === 'function') blobs.connectLambda(event); } catch (e) {}
    return readOnly(blobs.getStore({ name }));
  });
}

module.exports = { STORE_NAME, THRESHOLD, CAPS, liveEnabled, etParts, buyerKey,
  ledgerRecord, ledgerCount, repeatGate, sanitize, vaultIntake, resolveDuplicate,
  analytics, arcgisUrl, fetchAll, runHunt, blobStore, blobHeldLoader, setBlobOpenerForTests, readOnly, WK, loadState, saveState, HUNTER, SV };
