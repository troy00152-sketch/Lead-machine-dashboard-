'use strict';
// End-to-end: runs the real import script against a local HTTP server that
// wraps cc-marcus-leads-api. Uses the full seed when MARCUS_SEED_FILE exists.
const assert = require('assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const lib = require('../netlify/functions/marcus-list-hunter-lib');
const api = require('../netlify/functions/cc-marcus-leads-api');

function makeStore() {
  const data = new Map();
  let hideNew = false;
  const hidden = new Set();
  return {
    data,
    hideFutureWrites() { hideNew = true; },
    reveal() { hideNew = false; hidden.clear(); },
    async get(key, o) {
      if (o && (o.consistency === 'strong')) throw new Error('strong consistency unavailable');
      if (!data.has(key) || hidden.has(key)) return null;
      return JSON.parse(data.get(key));
    },
    async setJSON(key, v) { data.set(key, JSON.stringify(v)); if (hideNew) hidden.add(key); },
    async set(key, v) { await this.setJSON(key, typeof v === 'string' ? JSON.parse(v) : v); },
    async list(o = {}) {
      const prefix = o.prefix || '';
      return { blobs: [...data.keys()].filter((k) => k.startsWith(prefix) && !hidden.has(k)).map((key) => ({ key })) };
    },
  };
}

function fallbackSeed() {
  const byMarket = {};
  for (const [m, mk] of Object.entries(lib.MARKETS)) {
    byMarket[m] = m === 'jacksonville' ? [] : Array.from({ length: m === 'indianapolis' ? 2500 : 20 }, (_, i) => ({
      id: m + '-' + i, address: (100 + i) + ' Test Road', city: mk.label, state: mk.state, zip: m === 'indianapolis' ? '46201' : m === 'greenville' ? '27834' : '35203', distressLists: ['Code Violations'],
    }));
  }
  return { byMarket };
}

(async () => {
  const seedPath = process.env.MARCUS_SEED_FILE || '/workspace/marcus-out/marcus-seed-acc_leads.json';
  const full = fs.existsSync(seedPath);
  if (!full && (process.env.MARCUS_REQUIRE_FULL_SEED === '1' || process.env.MARCUS_SEED_FILE)) throw new Error('full seed not found: ' + seedPath);
  const seed = full ? JSON.parse(fs.readFileSync(seedPath, 'utf8')) : fallbackSeed();
  // Exercise classification edge cases on a copy of the full seed.
  const bham = seed.byMarket.birmingham;
  if (bham.length > 2) {
    const first = bham[0];
    bham.push(Object.assign({}, bham[1], { id: 'e2e-duplicate' }));
    bham.push({ id: 'e2e-invalid', address: '', city: first.city, state: first.state, zip: '' });
    bham.push(null);
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'marcus-e2e-'));
  const file = path.join(tmp, 'seed.json');
  fs.writeFileSync(file, JSON.stringify(seed));

  const acc = makeStore();
  const contacts = makeStore();
  const conv = makeStore();
  // One protected contact and one lead deleted by the user.
  const protectedLead = seed.byMarket.greenville[0];
  await contacts.setJSON('protected', { address1: protectedLead.address, city: protectedLead.city, state: protectedLead.state, postalCode: protectedLead.zip, apn: protectedLead.apn || '', dnd: true });
  const env = { ALLISTER_INBOX_TOKEN: 'e2e-test-token' };
  const deps = { accStore: acc, contactsStore: contacts, convStore: conv, env };

  async function direct(body) {
    const r = await api.handleRequest({ httpMethod: 'POST', headers: { authorization: 'Bearer e2e-test-token' }, body: JSON.stringify(body) }, deps);
    const d = JSON.parse(r.body);
    assert.strictEqual(r.statusCode, 200, r.body);
    return d;
  }

  // Build a complete import, then collapse it to the old base-key layout.
  for (const [market, leads] of Object.entries(seed.byMarket)) {
    for (let c = 0; c < leads.length; c += 500) {
      await direct({ action: 'import-seed', market, leads: leads.slice(c, c + 500), chunk: c / 500 + 1 });
    }
  }
  for (const market of Object.keys(seed.byMarket)) {
    const merged = await lib.loadMarketLeadsMerged(acc, market);
    const seen = await lib.loadSeenLedgerMerged(acc, market);
    acc.data.set('market:' + market, JSON.stringify(merged.marketLeads));
    acc.data.set('marcus-seen:' + market, JSON.stringify(seen || { version: 1, keys: {} }));
    for (const k of [...acc.data.keys()]) if (k.startsWith('marcus-batch:' + market + ':') || k.startsWith('marcus-seen-delta:' + market + ':')) acc.data.delete(k);
  }

  const deleted = (await lib.loadMarketLeadsMerged(acc, 'birmingham')).marketLeads.find((l) => l && l.address);
  const del = await api.handleRequest({ httpMethod: 'POST', headers: {}, body: JSON.stringify({ action: 'delete', id: deleted.id, market: 'birmingham' }) }, Object.assign({}, deps, { requireFull: () => ({ ok: true }) }));
  assert.strictEqual(JSON.parse(del.body).removed, 1, del.body);

  const expected = {};
  for (const m of Object.keys(seed.byMarket)) expected[m] = (await lib.loadMarketLeadsMerged(acc, m)).marketLeads.length;

  const indy = seed.byMarket.indianapolis;
  const lost = indy.slice(500, 1000).concat(indy.slice(1500, 2000)); // chunks 2 and 4
  const lostKeys = new Set();
  lost.forEach((l) => {
    const c = lib.buildAccLeadRecord({ marketId: 'indianapolis', street: l.address || l.street, city: l.city, state: l.state, zip: l.zip, parcel: l.apn || l.parcel || '' });
    lib.recordLookupKeys(c).forEach((k) => lostKeys.add(k));
  });
  const baseIndy = JSON.parse(acc.data.get('market:indianapolis'));
  const kept = baseIndy.filter((l) => !lib.recordLookupKeys(l).some((k) => lostKeys.has(k)));
  const dropped = baseIndy.length - kept.length;
  assert.ok(dropped > 0);
  acc.data.set('market:indianapolis', JSON.stringify(kept));
  const seenIndy = JSON.parse(acc.data.get('marcus-seen:indianapolis'));
  let i = 0;
  for (const k of lostKeys) { if (i++ % 2 === 0) delete seenIndy.keys[k]; }
  seenIndy.count = Object.keys(seenIndy.keys).length;
  acc.data.set('marcus-seen:indianapolis', JSON.stringify(seenIndy));
  console.log('simulated live state', { dropped, indianapolisStored: kept.length, expected });

  let verifyCalls = 0;
  let delayed = true;
  let failedMode = false;
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', async () => {
      try {
        const u = new URL(req.url, 'http://localhost');
        const qs = {};
        u.searchParams.forEach((v, k) => { qs[k] = v; });
        let body = raw;
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed.action === 'import-seed' && delayed) acc.hideFutureWrites();
          if (parsed.action === 'verify-seed') {
            verifyCalls += 1;
            // First verification attempt sees stale data; later ones see it.
            if (!failedMode && delayed && verifyCalls > Math.ceil(indy.length / 500)) acc.reveal();
          }
        }
        const r = await api.handleRequest({ httpMethod: req.method, headers: req.headers, queryStringParameters: qs, body }, deps);
        res.writeHead(r.statusCode, r.headers || {});
        res.end(r.body);
      } catch (e) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: String(e.stack || e) }));
      }
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const baseUrl = 'http://127.0.0.1:' + server.address().port;

  function run(extra, waitMs) {
    return new Promise((resolve) => {
      const child = spawn(process.execPath, [path.join(__dirname, '../scripts/marcus-seed-import.js'), '--file', file, '--base', baseUrl].concat(extra), {
        env: Object.assign({}, process.env, { MARCUS_ADMIN_TOKEN: 'e2e-test-token', MARCUS_ADMIN_COOKIE: '', MARCUS_VERIFY_WAIT_MS: waitMs || process.env.MARCUS_E2E_WAIT_MS || '30000', MARCUS_VERIFY_INTERVAL_MS: '200' }),
      });
      let out = '';
      child.stdout.on('data', (d) => { out += d; });
      child.stderr.on('data', (d) => { out += d; });
      child.on('close', (code) => resolve({ code, out }));
    });
  }

  let failed = false;
  try {
    const before = (await Promise.all(Object.keys(seed.byMarket).map(async (m) => (await lib.loadMarketLeadsMerged(acc, m)).marketLeads.length))).reduce((a, b) => a + b, 0);
    delayed = true;
    const t0 = Date.now();
    const r1 = await run(['--recover-lost']);
    acc.reveal();
    console.log(r1.out.split('\n').filter((l) => /verify|VERIFY|FAILED|Error/.test(l)).join('\n'));
    assert.strictEqual(r1.code, 0, r1.out.slice(-4000));
    assert.ok(/verify retry indianapolis/.test(r1.out), 'stale first verification was retried');
    const after = {};
    for (const m of Object.keys(seed.byMarket)) after[m] = (await lib.loadMarketLeadsMerged(acc, m)).marketLeads.length;
    assert.deepStrictEqual(after, expected);
    const indyAfter = (await lib.loadMarketLeadsMerged(acc, 'indianapolis')).marketLeads;
    assert.deepStrictEqual(indyAfter.map((l) => String(l.id)).sort(), indy.map((l) => String(l.id)).sort(), 'every Indianapolis seed lead is stored exactly once');
    assert.ok(!(await lib.loadMarketLeadsMerged(acc, 'birmingham')).marketLeads.some((l) => !lib.recordLookupKeys(l).length), 'invalid seed leads are not imported');
    assert.ok(/verify birmingham .*"invalid":2/.test(r1.out), 'invalid seed leads counted');
    const bh = (await lib.loadMarketLeadsMerged(acc, 'birmingham')).marketLeads;
    assert.ok(!bh.some((l) => l.id === deleted.id), 'deleted lead stays gone');
    const gv = (await lib.loadMarketLeadsMerged(acc, 'greenville')).marketLeads;
    assert.ok(!gv.some((l) => l.address === protectedLead.address), 'protected lead not imported');
    console.log('recovery OK', { full, before, after, total: Object.values(after).reduce((a, b) => a + b, 0), ms: Date.now() - t0 });

    // Remove one stored lead without marking it deleted, and rerun a normal
    // import, which must not restore it. Verification must then fail.
    const normalTarget = (await lib.loadMarketLeadsMerged(acc, 'greenville')).marketLeads[5];
    const gkeys = lib.recordLookupKeys(normalTarget);
    const gbase = JSON.parse(acc.data.get('market:greenville'));
    acc.data.set('market:greenville', JSON.stringify(gbase.filter((l) => l.id !== normalTarget.id)));
    for (const k of [...acc.data.keys()]) {
      if (!k.startsWith('marcus-batch:greenville:')) continue;
      const d = JSON.parse(acc.data.get(k));
      if (d.upserts) d.upserts = d.upserts.filter((l) => l.id !== normalTarget.id);
      acc.data.set(k, JSON.stringify(d));
    }
    assert.ok(!(await lib.loadMarketLeadsMerged(acc, 'greenville')).marketLeads.some((l) => lib.recordLookupKeys(l).some((k) => gkeys.includes(k))));
    delayed = false;
    failedMode = true;
    const r2 = await run([], '1000');
    console.log(r2.out.split('\n').filter((l) => /verify|VERIFY|FAILED|Error/.test(l)).join('\n'));
    assert.strictEqual(r2.code, 3, r2.out.slice(-4000));
    assert.ok(/VERIFY FAILED/.test(r2.out));
    assert.ok(/verify greenville .*"missing":1,/.test(r2.out), 'the removed lead is reported missing');
    console.log('genuine missing lead OK: exit 3');
  } catch (e) {
    failed = true;
    console.error(e);
  } finally {
    server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  if (failed) process.exit(1);
})().catch((e) => { console.error(e); process.exit(1); });
