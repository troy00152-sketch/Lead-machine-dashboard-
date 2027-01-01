'use strict';
/* Weekly Buyer Hunter — dedupe, 4+ filter, weekly idempotency, report,
   and no writes outside cc-buyer-hunter. Synthetic, no network. */
const assert = require('assert');
const lib = require('../netlify/functions/cc-buyer-hunter-lib');
const WK = require('../netlify/functions/cc-buyer-hunter-weekly');
const sched = require('../netlify/functions/cc-buyer-hunter-scheduled');
const api = require('../netlify/functions/cc-buyer-hunter-api');
const crypto = require('crypto');
let pass = 0; const t = (name, fn) => Promise.resolve().then(fn).then(() => { pass++; console.log('ok -', name); });

const cuy = (owner, i, mail = '10 MAIN STREET', zip = '44105') => ({ attributes: { ObjectID: i, parcel_owner: owner,
  par_addr_all: i + ' ' + owner.replace(/\W/g, '') + ' St', parcel_city: 'Cleveland', parcel_zip: '44105',
  last_transfer_date: '2026-0' + (1 + (i % 8)) + '-1' + (i % 9), last_sales_amount: 40000 + i,
  mail_addr_street: mail, mail_city: 'Cleveland', mail_state: 'OH', mail_zip: zip } });
const repeat = (owner, n, start, mail, zip) => Array.from({ length: n }, (_, j) => cuy(owner, start + j, mail, zip));
const srcFetch = rows => async url => ({ ok: true, json: async () => ({ features: url.includes('cuyahoga') ? rows : [] }) });
const fresh = () => ({ ledger: { buyers: {} }, vault: { records: [], duplicates: [] }, runs: [] });
const idx = (entries) => { const ix = WK.createIndex(); entries.forEach(e => WK.addHeld(ix, e[0], e[1], e[2] || {})); return ix; };
const MON = new Date('2027-01-04T13:00:00Z'); // Monday 8 AM ET

(async () => {
  await t('week key: Monday-start ET week; Sunday belongs to prior Monday', () => {
    assert.strictEqual(WK.etWeek(MON).week, '2027-01-04');
    assert.strictEqual(WK.etWeek(new Date('2027-01-10T15:00:00Z')).week, '2027-01-04');
    assert.strictEqual(WK.etWeek(new Date('2027-01-11T13:00:00Z')).week, '2027-01-11');
    assert.strictEqual(WK.etWeek(new Date('2027-01-05T03:00:00Z')).week, '2027-01-04'); // Sun 10 PM ET
  });

  await t('name normalization: entity suffixes, punctuation, L.L.C., source tags', () => {
    const base = WK.normName('Green Oz LLC');
    ['GREEN OZ, LLC', 'Green Oz L.L.C.', 'GREEN OZ LLC.', 'Green Oz, Inc.', 'GREEN OZ CORP', 'Green Oz Co.'].forEach(v =>
      assert.strictEqual(WK.normName(v), base, v));
    assert.strictEqual(WK.normName('Kevin Hicks (InvestorLift)'), WK.normName('KEVIN HICKS'));
    assert.strictEqual(WK.normName('Smith Family Trust'), WK.normName('SMITH FAMILY'));
    assert.notStrictEqual(WK.normName('Green Oz LLC'), WK.normName('Green Ox LLC'));
  });

  await t('address normalization: suffix/direction variants, zip', () => {
    assert.strictEqual(WK.normAddr('123 North Main Street', '44105'), WK.normAddr('123 N. MAIN ST.', '44105-1234'));
    assert.strictEqual(WK.normAddr('7825 5 Points Road', ''), '7825 5 POINTS RD');
    assert.strictEqual(WK.normAddr('PO BOX 12', '44105'), '');
  });

  await t('dedupe across stores: same buyer held in each store is skipped', async () => {
    const stores = ['master-buyers', 'master-buyers(buyers-data)', 'buyervault-sync-index', 'buyervault-candidates-fl',
      'buyervault-entities', 'buyer-contacted', 'cc-buyer-blast-log', 'cc-buyer-activity', 'buyer-verified', 'cc-buyer-consent',
      'staging-vault', 'seen-ledger'];
    for (const s of stores) {
      const rows = repeat('Held Buyer LLC', 4, 1).concat(repeat('Brand New LLC', 4, 100));
      const st = fresh();
      const run = await lib.runHunt(st, srcFetch(rows), MON, { heldIndex: idx([[s, 'HELD BUYER, L.L.C.']]) });
      assert.strictEqual(run.newBuyers, 1, s);
      assert.strictEqual(run.duplicatesSkipped, 1, s);
      assert.strictEqual(run.report.duplicateSources[s], 1, s);
      assert.deepStrictEqual(st.vault.records.map(r => r.name), ['Brand New LLC'], s);
    }
  });

  await t('dedupe: reordered person names and mailing-address match with name variant', () => {
    const ix = idx([['master-buyers', 'SMITH JOHN'], ['master-buyers(buyers-data)', 'Green Oz Holdings LLC', { mail: '500 West 5th Avenue', mailZip: '44113' }]]);
    assert.strictEqual(WK.matchHeld(ix, { name: 'JOHN SMITH' }).how, 'name_reordered');
    const m = WK.matchHeld(ix, { name: 'GREEN OZ HOLDING LLC', mailings: [{ street: '500 W 5th Ave', zip: '44113' }] });
    assert.strictEqual(m.dup, true); assert.strictEqual(m.how, 'mailing_address+name');
    // shared mailing address alone (registered agent) is not a duplicate
    assert.strictEqual(WK.matchHeld(ix, { name: 'OTHER VENTURES LLC', mailings: [{ street: '500 W 5th Ave', zip: '44113' }] }).dup, false);
  });

  await t('bundled held lists load (Master Buyers, BuyerVault snapshots)', () => {
    const ix = WK.createIndex(); const loaded = WK.loadBundled(ix);
    assert.ok(loaded.buyersData > 6000, JSON.stringify(loaded));
    assert.ok(loaded.buyerIndex > 6000);
    assert.ok(loaded.buyerVaultSyncIndex > 30000);
    assert.ok(loaded.buyerVaultEntities > 15000);
    const bd = require('../netlify/functions/buyers-data.js');
    assert.strictEqual(WK.matchHeld(ix, { name: bd[0].n }).dup, true);
  });

  await t('4+ filter: 3 purchases excluded, 4 staged as unverified', async () => {
    const st = fresh();
    const run = await lib.runHunt(st, srcFetch(repeat('Four LLC', 4, 1).concat(repeat('Three LLC', 3, 50))), MON, { heldIndex: idx([]) });
    assert.strictEqual(run.report.repeatBuyers4Plus, 1);
    assert.deepStrictEqual(st.vault.records.map(r => r.name), ['Four LLC']);
    const r = st.vault.records[0];
    assert.strictEqual(r.verification, 'unverified'); assert.strictEqual(r.verified, false);
    assert.strictEqual(r.contact, null); assert.strictEqual(r.send, false); assert.strictEqual(r.eligible, false);
  });

  await t('Pitt rows without price never qualify (verified-purchase rule unchanged)', async () => {
    const pitt = Array.from({ length: 6 }, (_, i) => ({ attributes: { objectid: i + 1, ownname: 'PITT REPEAT LLC',
      siteadd: i + ' Pitt St', scity: 'Greenville', szip: '27858', saledate: null, transfdate: 1767225600000 } }));
    const st = fresh();
    const run = await lib.runHunt(st, async url => ({ ok: true, json: async () => ({ features: url.includes('nconemap') ? pitt : [] }) }), MON, { heldIndex: idx([]) });
    assert.ok(run.perSource['pitt-nc-onemap'].fetched >= 6);
    assert.strictEqual(run.newBuyers, 0);
  });

  await t('weekly idempotency: second run same week pulls zero new; next week runs', async () => {
    const st = fresh();
    const rows = repeat('Week One LLC', 4, 1);
    const r1 = await lib.runHunt(st, srcFetch(rows), MON, { heldIndex: idx([]) });
    assert.strictEqual(r1.newBuyers, 1);
    let fetched = 0;
    const r2 = await lib.runHunt(st, async u => { fetched++; return { ok: true, json: async () => ({ features: [] }) }; },
      new Date('2027-01-06T14:00:00Z'), { heldIndex: idx([]) });
    assert.strictEqual(r2.skippedRun, true); assert.strictEqual(r2.reason, 'already_ran_this_week_et');
    assert.strictEqual(r2.newBuyers, 0); assert.strictEqual(fetched, 0);
    assert.strictEqual(st.vault.records.length, 1);
    // next week: same buyer is in seen-ledger/vault, so not pulled again; a new one is
    const r3 = await lib.runHunt(st, srcFetch(rows.concat(repeat('Week Two LLC', 4, 200))), new Date('2027-01-11T13:00:00Z'), { heldIndex: idx([]) });
    assert.strictEqual(r3.newBuyers, 1); assert.strictEqual(r3.duplicatesSkipped, 1);
    assert.strictEqual(st.vault.records.length, 2);
  });

  await t('scheduled: Monday runs, later days same week skip, gate closed does nothing', async () => {
    const m = new Map(); const writes = [];
    const store = { get: async k => m.get(k) || null, setJSON: async (k, v) => { writes.push(k); m.set(k, JSON.parse(JSON.stringify(v))); } };
    const ev = { headers: { 'x-nf-event': 'schedule' } };
    const deps = { env: { BUYER_HUNTER_LIVE: '1' }, store, loadBlobHeld: async () => ({}),
      fetchImpl: srcFetch(repeat('Sched LLC', 4, 1)) };
    const a = JSON.parse((await sched.runScheduled(ev, { ...deps, now: MON })).body);
    assert.strictEqual(a.ran, true); assert.strictEqual(a.run.newBuyers, 1);
    const b = JSON.parse((await sched.runScheduled(ev, { ...deps, now: new Date('2027-01-07T14:00:00Z') })).body);
    assert.strictEqual(b.ran, false); assert.strictEqual(b.reason, 'already_ran_this_week_et');
    assert.deepStrictEqual(writes.sort(), ['ledger', 'runs', 'seen-ledger', 'source-cursors', 'vault', 'weekly-reports']);
    let touched = false;
    const c = JSON.parse((await sched.runScheduled(ev, { env: {}, store: { get: async () => { touched = true; } }, now: MON })).body);
    assert.strictEqual(c.reason, 'live_gate_closed'); assert.strictEqual(touched, false);
  });

  await t('report counts: new vs duplicates, per market, persisted + API exposes it', async () => {
    const st = fresh();
    const rows = repeat('Known One LLC', 4, 1).concat(repeat('Known Two LLC', 5, 20), repeat('Fresh LLC', 4, 40));
    const run = await lib.runHunt(st, srcFetch(rows), MON, { heldIndex: idx([['master-buyers', 'Known One LLC'], ['buyervault-candidates-fl', 'KNOWN TWO INC']]) });
    assert.strictEqual(run.report.newBuyers, 1); assert.strictEqual(run.report.duplicatesSkipped, 2);
    const cuyM = run.report.byMarket['Cuyahoga, OH'];
    assert.strictEqual(cuyM.newBuyers, 1); assert.strictEqual(cuyM.duplicatesSkipped, 2); assert.strictEqual(cuyM.repeatBuyers4Plus, 3);
    assert.strictEqual(st.weeklyReports.length, 1);
    const m = new Map(); const store = { get: async k => m.get(k) || null, setJSON: async (k, v) => m.set(k, JSON.parse(JSON.stringify(v))) };
    await lib.saveState(store, st);
    const exp = String(Math.floor(Date.now() / 1000) + 3600);
    const cookie = 'lm_auth=' + exp + '.' + crypto.createHmac('sha256', 's3cret').update(exp).digest('hex');
    const got = JSON.parse((await api.handle({ headers: { cookie }, httpMethod: 'GET' }, { env: { GATE_SECRET: 's3cret', BUYER_HUNTER_LIVE: '1' }, store })).body);
    assert.strictEqual(got.latestWeeklyReport.newBuyers, 1); assert.strictEqual(got.latestWeeklyReport.duplicatesSkipped, 2);
    assert.ok(got.seenLedgerSize >= 3);
  });

  await t('no writes to any store other than cc-buyer-hunter', async () => {
    const opened = []; const writes = [];
    const mkStore = name => { opened.push(name); return {
      get: async () => null, list: async () => ({ blobs: [] }),
      set: async () => writes.push(name + ':set'), setJSON: async k => writes.push(name + ':' + k),
      delete: async () => writes.push(name + ':delete') }; };
    lib.setBlobOpenerForTests(name => mkStore(name));
    try {
      const ev = { headers: { 'x-nf-event': 'schedule' } };
      const out = JSON.parse((await sched.runScheduled(ev, { env: { BUYER_HUNTER_LIVE: '1' }, now: MON, store: mkStore('cc-buyer-hunter'),
        fetchImpl: srcFetch(repeat('Foreign LLC', 4, 1)) })).body);
      assert.strictEqual(out.ran, true);
    } finally { lib.setBlobOpenerForTests(null); }
    assert.ok(opened.includes('cc-buyer-hunter'));
    ['buyer-contacted', 'cc-buyer-blast-log', 'cc-buyer-activity', 'buyer-verified', 'cc-buyer-consent'].forEach(s =>
      assert.ok(opened.includes(s), 'dedupe reads ' + s));
    assert.ok(writes.length > 0);
    writes.forEach(w => assert.ok(w.startsWith('cc-buyer-hunter:'), 'foreign write ' + w));
    const ro = lib.readOnly({ get: () => 1, list: () => 2, setJSON: () => { throw new Error('x'); } });
    assert.deepStrictEqual(Object.keys(ro).sort(), ['get', 'list']);
  });

  await t('UI says weekly and shows weekly report', () => {
    const ui = require('fs').readFileSync(require('path').join(__dirname, '..', 'buyer-platform', 'ui.js'), 'utf8');
    assert.ok(!ui.includes('daily 8:00 AM ET'));
    assert.ok(ui.includes('once a week') && ui.includes('latestWeeklyReport') && ui.includes('Duplicates skipped'));
  });

  console.log(`\n${pass}/13 PASS`);
})().catch(e => { console.error(e); process.exit(1); });
