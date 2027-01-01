'use strict';
/* Option B autonomous hunter — synthetic tests, no network/Blobs. */
const assert = require('assert');
const crypto = require('crypto');
const lib = require('../netlify/functions/cc-buyer-hunter-lib');
const sched = require('../netlify/functions/cc-buyer-hunter-scheduled');
const api = require('../netlify/functions/cc-buyer-hunter-api');
let pass = 0; const t = (name, fn) => Promise.resolve().then(fn)
  .then(() => { pass++; console.log('ok -', name); });

const rec = (name, addr, price = 40000, date = '2026-11-01') => ({ name, state: 'OH',
  county: 'Cuyahoga', city: 'Cleveland', zip: '44105', source: 'hunter:cuyahoga-oh-parcels',
  cashSignal: 'probable', purchase: { address: addr, date, price, source: 'cuyahoga-oh-parcels (free county/GIS)' } });
const fakeStore = () => { const m = new Map(); return { m,
  get: async k => m.get(k) || null, setJSON: async (k, v) => m.set(k, JSON.parse(JSON.stringify(v))) }; };
const cookie = secret => { const exp = String(Math.floor(Date.now() / 1000) + 3600);
  return 'lm_auth=' + exp + '.' + crypto.createHmac('sha256', secret).update(exp).digest('hex'); };

(async () => {
  await t('gate closed: scheduled no fetch/no store', async () => {
    let touched = false;
    const out = await sched.runScheduled({ headers: { 'x-nf-event': 'schedule' } },
      { env: {}, store: { get: async () => { touched = true; } },
        fetchImpl: async () => { touched = true; } });
    assert.strictEqual(JSON.parse(out.body).reason, 'live_gate_closed');
    assert.strictEqual(touched, false);
  });
  await t('non-schedule invocation refused', async () => {
    const out = await sched.runScheduled({ headers: {} }, { env: { BUYER_HUNTER_LIVE: '1' } });
    assert.strictEqual(out.statusCode, 403);
  });
  await t('ET gate: 13:00 UTC winter = 8 ET runs; 12:00 UTC winter skips; DST summer 12:00 UTC = 8 EDT', () => {
    assert.strictEqual(lib.etParts(new Date('2026-12-23T13:00:00Z')).hour, 8);
    assert.strictEqual(lib.etParts(new Date('2026-12-23T12:00:00Z')).hour, 7);
    assert.strictEqual(lib.etParts(new Date('2027-07-01T12:00:00Z')).hour, 8);
    assert.strictEqual(lib.etParts(new Date('2027-07-01T13:00:00Z')).hour, 9);
  });
  await t('4+ gate: 4 stacks, 3/1 excluded, ledger builds cross-run, no double count', () => {
    const ledger = { buyers: {} };
    let g = lib.repeatGate([rec('Repeat LLC', '1 A St'), rec('Repeat LLC', '2 B St'),
      rec('Repeat LLC', '3 C St'), rec('Small LLC', '9 Z St')], ledger);
    assert.strictEqual(g.stackable.length, 0); assert.strictEqual(g.excluded.length, 2);
    g = lib.repeatGate([rec('Repeat LLC', '4 D St'), rec('Repeat LLC', '4 D St')], ledger);
    assert.strictEqual(g.stackable.length, 1);
    assert.strictEqual(g.stackable[0].verifiedPurchases, 4);
    assert.strictEqual(lib.ledgerCount(ledger, lib.buyerKey(rec('Small LLC', '9 Z St'))), 1);
  });
  await t('incomplete evidence never counts (Pitt NC no price)', () => {
    const ledger = { buyers: {} };
    const noPrice = [1, 2, 3, 4, 5].map(i => { const r = rec('Pitt LLC', i + ' P St'); r.purchase.price = null; return r; });
    assert.strictEqual(lib.repeatGate(noPrice, ledger).stackable.length, 0);
  });
  await t('vault intake: contact stripped, dup flagged never merged, manual resolve', () => {
    const vault = { records: [], duplicates: [] };
    const a = { ...rec('Dup LLC', '1 A St'), phone: '555', email: 'x@y.z', verifiedPurchases: 5 };
    const out = lib.vaultIntake(vault, [a, { ...a }]);
    assert.strictEqual(out.accepted, 1); assert.strictEqual(out.duplicates, 1);
    assert.strictEqual(vault.records[0].contact, null);
    assert.ok(!('phone' in vault.records[0]) && !('email' in vault.records[0]));
    assert.strictEqual(vault.records[0].send, false);
    assert.strictEqual(vault.records[1].stage, 'dedupe-review');
    const r = lib.resolveDuplicate(vault, vault.records[1].vaultId, 'keep-separate');
    assert.strictEqual(r.merged, false); assert.strictEqual(vault.records.length, 2);
  });
  await t('caps + blocked/proxy/bulk skips + source failure isolation', async () => {
    const fetchImpl = async url => {
      if (url.includes('cuyahoga')) throw new Error('down');
      return { ok: true, json: async () => ({ features: Array.from({ length: 300 },
        (_, i) => ({ attributes: { OWN_NAME: 'Bulk LLC', PHY_ADDR1: i + ' Bulk St',
          PHY_CITY: 'Jacksonville', PHY_ZIPCD: '32209', SALE_PRC1: 50000, SALE_YR1: 2026, SALE_MO1: 9 } })) }) };
    };
    const { rows, perSource } = await lib.fetchAll(fetchImpl);
    // Weekly pull (Dec 31, 2026): rows are no longer cut to 200/county so
    // 4+ repeat owners can be counted; the 500/run cap applies to stacked buyers.
    assert.strictEqual(rows.length, 600);
    assert.strictEqual(perSource['jackson-mo-parcels'].skipped, 'source_blocked');
    assert.strictEqual(perSource['jefferson-al-parcels'].skipped, 'proxy_only_not_a_purchase');
    assert.strictEqual(perSource['marion-in-sdf'].skipped, 'bulk_source_no_query_api');
    assert.ok(perSource['cuyahoga-oh-parcels'].error);
    assert.strictEqual(perSource['duval-fl-fdor'].fetched, 300);
  });
  await t('full synthetic hunt: only 4+ stacks, run history + analytics honest', async () => {
    const state = { ledger: { buyers: {} }, vault: { records: [], duplicates: [] }, runs: [] };
    const feats = [];
    for (let i = 1; i <= 4; i++) feats.push({ parcel_owner: 'Pattern LLC', par_addr_all: i + ' Pattern St',
      parcel_city: 'Cleveland', parcel_zip: '44105', last_transfer_date: '2026-11-0' + i, last_sales_amount: 40000 });
    feats.push({ parcel_owner: 'One House LLC', par_addr_all: '1 Solo St', parcel_city: 'Cleveland',
      parcel_zip: '44105', last_transfer_date: '2026-11-01', last_sales_amount: 90000 });
    feats.push({ parcel_owner: 'City of Cleveland', par_addr_all: '2 Gov St', parcel_city: 'Cleveland',
      parcel_zip: '44105', last_transfer_date: '2026-11-01', last_sales_amount: 1000 });
    const fetchImpl = async url => ({ ok: true, json: async () => ({
      features: url.includes('cuyahoga') ? feats.map(attributes => ({ attributes })) : [] }) });
    const run = await lib.runHunt(state, fetchImpl, new Date('2026-12-23T13:00:00Z'));
    assert.strictEqual(run.stacked, 1); assert.strictEqual(run.spend, 0);
    assert.strictEqual(run.traced, 0); assert.strictEqual(run.contacted, 0);
    assert.strictEqual(state.vault.records[0].name, 'Pattern LLC');
    assert.strictEqual(state.vault.records[0].stage, 'verify-queue');
    const an = lib.analytics(state);
    assert.strictEqual(an.classifications['probable-buyer'], 1);
    assert.strictEqual(an.classifications['confirmed-buyer'], 0);
    assert.strictEqual(an.liveRuns, 1);
  });
  await t('scheduled live run persists to Blobs-shaped store, once per ET date', async () => {
    const store = fakeStore();
    const deps = { env: { BUYER_HUNTER_LIVE: '1' }, store,
      now: new Date('2026-12-23T13:00:00Z'),
      fetchImpl: async () => ({ ok: true, json: async () => ({ features: [] }) }) };
    const ev = { headers: { 'x-nf-event': 'schedule' } };
    assert.strictEqual(JSON.parse((await sched.runScheduled(ev, deps)).body).ran, true);
    assert.strictEqual(JSON.parse((await sched.runScheduled(ev, deps)).body).reason, 'already_ran_this_week_et');
    assert.ok(store.m.has('ledger') && store.m.has('vault') && store.m.has('runs'));
  });
  await t('API: unauth 401; gate closed enabled:false no store; live GET + manual resolve', async () => {
    const env = { GATE_SECRET: 's3cret' };
    assert.strictEqual((await api.handle({ headers: {}, httpMethod: 'GET' }, { env })).statusCode, 401);
    const closed = await api.handle({ headers: { cookie: cookie('s3cret') }, httpMethod: 'GET' },
      { env, store: { get: async () => { throw new Error('must not read'); } } });
    assert.strictEqual(JSON.parse(closed.body).enabled, false);
    const store = fakeStore();
    const state = { ledger: { buyers: {} }, vault: { records: [], duplicates: [] }, runs: [] };
    const a = { ...rec('Dup LLC', '1 A St'), verifiedPurchases: 6 };
    lib.vaultIntake(state.vault, [a, { ...a }]);
    await lib.saveState(store, state);
    const live = { ...env, BUYER_HUNTER_LIVE: '1' };
    const got = JSON.parse((await api.handle(
      { headers: { cookie: cookie('s3cret') }, httpMethod: 'GET' }, { env: live, store })).body);
    assert.strictEqual(got.enabled, true); assert.strictEqual(got.vault.length, 2);
    const dupId = got.vault[1].vaultId;
    const res = await api.handle({ headers: { cookie: cookie('s3cret') }, httpMethod: 'POST',
      body: JSON.stringify({ action: 'resolve-duplicate', vaultId: dupId, decision: 'hold-duplicate' }) },
      { env: live, store });
    assert.strictEqual(JSON.parse(res.body).merged, false);
    const bad = await api.handle({ headers: { cookie: cookie('s3cret') }, httpMethod: 'POST',
      body: JSON.stringify({ action: 'send-deal' }) }, { env: live, store });
    assert.strictEqual(bad.statusCode, 400); // no sending endpoint exists
  });
  await t('manual kick: unauth 401, gate closed no run, live kick stacks + records manual run', async () => {
    const env = { GATE_SECRET: 's3cret' };
    const kick = (e, deps) => api.handle({ headers: e, httpMethod: 'POST',
      body: JSON.stringify({ action: 'run-hunt' }) }, deps);
    assert.strictEqual((await kick({}, { env })).statusCode, 401);
    const closed = await kick({ cookie: cookie('s3cret') },
      { env, store: { get: async () => { throw new Error('must not read'); } } });
    assert.strictEqual(JSON.parse(closed.body).enabled, false);
    const store = fakeStore();
    const feats = [1, 2, 3, 4].map(i => ({ parcel_owner: 'Kick LLC',
      par_addr_all: i + ' Kick St', parcel_city: 'Cleveland', parcel_zip: '44105',
      last_transfer_date: '2026-11-0' + i, last_sales_amount: 40000 }));
    const live = { ...env, BUYER_HUNTER_LIVE: '1' };
    const out = await kick({ cookie: cookie('s3cret') }, { env: live, store,
      now: new Date('2026-12-24T20:00:00Z'),
      fetchImpl: async url => ({ ok: true, json: async () => ({
        features: url.includes('cuyahoga') ? feats.map(attributes => ({ attributes })) : [] }) }) });
    const body = JSON.parse(out.body);
    assert.strictEqual(out.statusCode, 200); assert.strictEqual(body.ok, true);
    assert.strictEqual(body.run.mode, 'manual-kick'); assert.strictEqual(body.run.stacked, 1);
    assert.strictEqual(body.analytics.liveRuns, 1); assert.strictEqual(body.send, false);
    assert.strictEqual(store.m.get('runs').length, 1);
    assert.strictEqual(store.m.get('vault').records[0].name, 'Kick LLC');
  });
  await t('manual kick all-sources-fail: 502, no run recorded, retryable', async () => {
    const store = fakeStore();
    const out = await api.handle({ headers: { cookie: cookie('s3cret') }, httpMethod: 'POST',
      body: JSON.stringify({ action: 'run-hunt' }) },
      { env: { GATE_SECRET: 's3cret', BUYER_HUNTER_LIVE: '1' }, store,
        now: new Date('2026-12-24T20:00:00Z'),
        fetchImpl: async () => { throw new Error('down'); } });
    assert.strictEqual(out.statusCode, 502);
    assert.strictEqual(JSON.parse(out.body).reason, 'all_sources_failed');
    assert.strictEqual((store.m.get('runs') || []).length, 0);
  });
  await t('UI kick button wired to run-hunt; scheduled config declared', () => {
    const ui = require('fs').readFileSync(
      require('path').join(__dirname, '..', 'buyer-platform', 'ui.js'), 'utf8');
    assert.ok(ui.includes('id="hunterKick"') && ui.includes('Run Hunter now'));
    assert.ok(ui.includes("action:'run-hunt'") && ui.includes('hunterKickStatus'));
    assert.strictEqual(sched.config.schedule, '0 12,13,14 * * *');
  });
  console.log(`\n${pass}/13 PASS`);
})().catch(e => { console.error(e); process.exit(1); });
