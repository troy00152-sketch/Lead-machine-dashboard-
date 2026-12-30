'use strict';
// tests/cc-marcus-list-hunter.test.js
// Full unit + safety + end-to-end My Leads + live timing suite for Marcus List Hunter v3.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const lib = require('../netlify/functions/marcus-list-hunter-lib');
const api = require('../netlify/functions/cc-marcus-leads-api');
const client = require('../assets/marcus-leads-client');

const ROOT = path.resolve(__dirname, '..');

function makeMemStore(initial = {}, opts = {}) {
  const data = new Map(Object.entries(initial).map(([k, v]) => [k, JSON.parse(JSON.stringify(v))]));
  let writes = 0;
  const pageSize = opts.listPageSize || 0;
  return {
    data,
    get writes() { return writes; },
    async get(key, getOpts) {
      if (opts.failOnGet && opts.failOnGet(key)) throw new Error('Simulated Blobs GET failure on ' + key);
      if (!data.has(key)) return null;
      const v = data.get(key);
      if (getOpts && getOpts.type === 'json') return JSON.parse(JSON.stringify(v));
      return JSON.stringify(v);
    },
    async set(key, val) {
      writes += 1;
      data.set(key, typeof val === 'string' ? JSON.parse(val) : JSON.parse(JSON.stringify(val)));
    },
    async setJSON(key, val) {
      writes += 1;
      data.set(key, JSON.parse(JSON.stringify(val)));
    },
    async list(listOpts) {
      if (opts.failOnList) throw new Error('Simulated Blobs LIST failure');
      const keys = [...data.keys()];
      if (!pageSize) return { blobs: keys.map((key) => ({ key })) };
      const offset = listOpts && listOpts.cursor ? parseInt(listOpts.cursor, 10) : 0;
      const slice = keys.slice(offset, offset + pageSize);
      const next = offset + pageSize < keys.length ? String(offset + pageSize) : undefined;
      return { blobs: slice.map((key) => ({ key })), cursor: next };
    },
  };
}

const tests = [];
function test(name, fn) { tests.push({ name, fn }); }

test('1. Slimmed acc_leads record shape parity (My Leads + Contacts + Sellability)', () => {
  const stacked = lib.stackRows([{
    market: 'indianapolis', list: 'code violation', sourceId: 'indy-code',
    street: '123 N Main St', city: 'INDIANAPOLIS', state: 'IN', zip: '46227-1234',
    parcel: '5002610', owner: 'JANE DOE', detail: 'VIO26-001 | Open', recordDate: '2026-12-01',
  }]);
  const rec = lib.buildAccLeadRecord(stacked[0], Date.parse('2026-12-30T11:00:00Z'));
  for (const k of [
    'id', 'address', 'city', 'state', 'zip', 'market', 'distressSignal', 'status',
    'phones', 'traced', 'addedAt', 'updatedAt', 'owner', 'owner1Name', 'email',
    'apn', 'parcel', 'county', 'source', 'distressLists', 'stackSignals',
    'stackCount', 'superStack', 'priority', 'tags', 'notes', 'addressKey', 'marcusSources',
  ]) {
    assert.ok(Object.prototype.hasOwnProperty.call(rec, k), 'missing key: ' + k);
  }
  assert.strictEqual(rec.source, 'marcus-list-hunter');
  assert.strictEqual(rec.status, 'Staged (Address Only)');
  assert.deepStrictEqual(rec.phones, []);
  assert.strictEqual(rec.traced, false);
  assert.ok(rec.notes.length <= 3);
});

test('2. Address/ZIP+4/parcel dedupe merge, Super Stack bump, and repeat-pull strict NO-OP', () => {
  const existing = [{
    id: 'lead_manual_42', address: '123 North Main Street, Apt 4B', city: 'Indianapolis',
    state: 'IN', zip: '46227-9999', market: 'Indianapolis', distressSignal: 'Code Violations',
    status: 'New Lead', phones: [], traced: false, addedAt: '2026-12-15T10:00:00.000Z',
    tags: ['manual-paste'], notes: ['pasted'],
  }];
  const pulled = lib.stackRows([{
    market: 'indianapolis', list: 'tax delinquent', sourceId: 'indy-tax',
    street: '123 N. Main St.', city: 'INDIANAPOLIS', state: 'IN', zip: '46227',
    parcel: '5002610', detail: '2025 PAYABLE 2026 | County Lien', recordDate: '2026-12-20',
  }]);
  const plan = lib.planAccLeadsStaging(pulled, { existingLeads: existing });
  assert.strictEqual(plan.create.length, 0);
  assert.strictEqual(plan.merge.length, 1);
  assert.strictEqual(plan.merge[0].after.stackCount, 2);
  assert.strictEqual(plan.merge[0].after.superStack, true);
  assert.strictEqual(plan.merge[0].after.priority, 'high');

  // Repeat pull on the SAME list -> strict NO-OP
  const repeat = lib.planAccLeadsStaging(pulled, { existingLeads: [plan.merge[0].after], seenLedger: plan.seenLedger });
  assert.strictEqual(repeat.create.length, 0);
  assert.strictEqual(repeat.merge.length, 0);
  assert.strictEqual(repeat.unchanged, 1);
  assert.strictEqual(plan.merge[0].after.stackCount, 2);
});

test('3. End-to-end: staged lead reaches My Leads render code, and deleting in My Leads keeps it gone next Monday', async () => {
  // Verify index.html actually loads and calls MarcusLeadsClient
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  assert.ok(html.includes('assets/marcus-leads-client.js'), 'index.html must include assets/marcus-leads-client.js');
  assert.ok(html.includes('MarcusLeadsClient.mergeForRender'), 'renderLeads must merge Marcus server leads');
  assert.ok(html.includes('MarcusLeadsClient.deleteLead'), 'deleteLead must call server delete');
  assert.ok(html.includes('MarcusLeadsClient.syncExisting'), 'DOMContentLoaded must sync existing browser leads');

  const accStore = makeMemStore();
  const contactsStore = makeMemStore();
  const convStore = makeMemStore();

  const mockFetch = async (url) => ({
    ok: true,
    async json() {
      if (url.includes('returnCountOnly=true')) return { count: 2 };
      return {
        features: [
          { attributes: { CaseNo: 'C1', ParcelID: 'P1', Address: '1309 1st Ct W 35208', Burned_Percentage: 30, CaseStatus: 'OPEN', created_date: Date.parse('2026-12-01') } },
          { attributes: { CaseNo: 'C2', ParcelID: 'P2', Address: '1400 2nd Ave N 35203', Burned_Percentage: 50, CaseStatus: 'OPEN', created_date: Date.parse('2026-12-02') } },
        ],
      };
    },
  });

  // Week 1 Monday: scheduled live pull stages 2 leads into acc_leads
  const bhamFire = require('../netlify/functions/marcus-bham-fire-scheduled');
  const w1 = await bhamFire.runScheduled(
    { headers: { 'x-nf-event': 'schedule' } },
    { env: { MARCUS_LIST_HUNTER_LIVE: '1' }, accStore, contactsStore, convStore, fetchFn: mockFetch }
  );
  assert.strictEqual(w1.statusCode, 200);
  assert.strictEqual(JSON.parse(w1.body).created, 2);

  // Wire MarcusLeadsClient fetch directly to authenticated cc-marcus-leads-api handler
  client.resetState();
  client.setFetch(async (url, init) => {
    const u = new URL('https://leadmachineapp.com' + url);
    const qs = {};
    for (const [k, v] of u.searchParams.entries()) qs[k] = v;
    const res = await api.handleRequest(
      { httpMethod: (init && init.method) || 'GET', queryStringParameters: qs, body: init && init.body },
      { requireFull: () => ({ ok: true }), accStore }
    );
    return { ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode, async json() { return JSON.parse(res.body); } };
  });

  // My Leads loads page 1 and merges with Troy's 1 local manual lead
  const localLeads = [{
    id: 'local_1', address: '999 Local St', city: 'BIRMINGHAM', state: 'AL', zip: '35203',
    market: 'Birmingham', distressSignal: 'Probate / Inherited', status: 'New Lead', phones: [], traced: false,
  }];
  await client.syncExisting(localLeads);
  const page1 = await client.loadPage({ page: 1, pageSize: 100 });
  assert.strictEqual(page1.ok, true);
  assert.strictEqual(page1.total, 2);
  const rendered = client.mergeForRender(localLeads);
  assert.strictEqual(rendered.length, 3, 'My Leads must render local + staged Marcus leads');
  const target = rendered.find((l) => l.address === '1309 1st Ct W');
  assert.ok(target, 'staged lead must reach My Leads render pool');
  assert.strictEqual(target.priority, 'low');

  // Troy deletes '1309 1st Ct W' in My Leads -> removed from acc_leads AND sealed in marcus-seen:birmingham
  const delRes = await client.deleteLead(target);
  assert.strictEqual(delRes.ok, true);
  assert.strictEqual(delRes.removed, 1);
  assert.strictEqual(client.mergeForRender(localLeads).length, 2);

  // Week 2 Monday: same county pull runs again -> deleted house MUST STAY GONE!
  const w2 = await bhamFire.runScheduled(
    { headers: { 'x-nf-event': 'schedule' } },
    { env: { MARCUS_LIST_HUNTER_LIVE: '1' }, accStore, contactsStore, convStore, fetchFn: mockFetch }
  );
  const w2Body = JSON.parse(w2.body);
  assert.strictEqual(w2Body.created, 0, 'deleted house must NOT be re-added');
  assert.strictEqual(w2Body.skippedPreviouslySeen, 1);
  assert.strictEqual(w2Body.unchanged, 1);

  // Reload My Leads -> deleted house is STILL gone
  await client.loadPage({ page: 1, pageSize: 100 });
  const renderedAfter = client.mergeForRender(localLeads);
  assert.strictEqual(renderedAfter.length, 2);
  assert.ok(!renderedAfter.some((l) => l.address === '1309 1st Ct W'), 'deleted house must never reappear in My Leads');
});

test('4. Full cursor pagination (>1,000 contacts, NO silent cap) + cc-conversations opt-out/contacted checks', async () => {
  // Build 1,150 contacts across cursor pages (page size 250) with the DND contact at #1,149!
  const contactSeed = {};
  for (let i = 0; i < 1149; i += 1) {
    contactSeed['c_' + i] = { address1: (1000 + i) + ' Dummy St', city: 'INDIANAPOLIS', state: 'IN', postalCode: '46201' };
  }
  contactSeed['c_1149'] = { address1: '777 Late Cursor Ave', city: 'INDIANAPOLIS', state: 'IN', postalCode: '46205', dnd: true, stage: 'ended-dnc' };

  const contactsStore = makeMemStore(contactSeed, { listPageSize: 250 });
  const convStore = makeMemStore({
    'thread_1': { address: '888 Stop Thread Rd', city: 'INDIANAPOLIS', state: 'IN', zip: '46206', messages: [{ direction: 'inbound', body: 'STOP texting me' }] },
    'thread_2': { address: '999 Sent Thread Ln', city: 'INDIANAPOLIS', state: 'IN', zip: '46207', messages: [{ direction: 'outbound', body: 'Hi, interested in selling?', status: 'sent' }] },
  });
  const accStore = makeMemStore({
    'manual-leads': [
      { id: 'm1', address: '555 Manual Contacted Ct', city: 'INDIANAPOLIS', state: 'IN', zip: '46208', status: 'Contacted' },
    ],
  });

  const mockFetch = async (url) => ({
    ok: true,
    async json() {
      if (url.includes('returnCountOnly=true')) return { count: 5 };
      if (url.includes('returnDistinctValues=true')) return { features: [{ attributes: { TAXYEAR: '2025 PAYABLE 2026' } }] };
      return {
        features: [
          { attributes: { STNUMBER: '777', FULL_STNAME: 'LATE CURSOR AVE', CITY: 'INDIANAPOLIS', ZIPCODE: '46205', STATUSNAME: 'On List', TAXYEAR: '2025' } },
          { attributes: { STNUMBER: '888', FULL_STNAME: 'STOP THREAD RD', CITY: 'INDIANAPOLIS', ZIPCODE: '46206', STATUSNAME: 'On List', TAXYEAR: '2025' } },
          { attributes: { STNUMBER: '999', FULL_STNAME: 'SENT THREAD LN', CITY: 'INDIANAPOLIS', ZIPCODE: '46207', STATUSNAME: 'On List', TAXYEAR: '2025' } },
          { attributes: { STNUMBER: '555', FULL_STNAME: 'MANUAL CONTACTED CT', CITY: 'INDIANAPOLIS', ZIPCODE: '46208', STATUSNAME: 'On List', TAXYEAR: '2025' } },
          { attributes: { STNUMBER: '111', FULL_STNAME: 'CLEAN NEW ST', CITY: 'INDIANAPOLIS', ZIPCODE: '46209', STATUSNAME: 'On List', TAXYEAR: '2025' } },
        ],
      };
    },
  });

  const res = await lib.runSource('indy-tax', { live: true, accStore, contactsStore, convStore, fetchFn: mockFetch });
  assert.strictEqual(res.created, 1, 'only the 1 clean property should be staged');
  assert.strictEqual(res.skippedProtected.optedOut, 2, 'contact #1149 DND + thread STOP opt-out both caught');
  assert.strictEqual(res.skippedProtected.contacted, 2, 'thread outbound + manual Contacted lead both caught');
  assert.strictEqual(contactsStore.writes, 0, 'cc-enrollments must NEVER be written');
  assert.strictEqual(convStore.writes, 0, 'cc-conversations must NEVER be written');
});

test('5. Fail-closed: Blobs read failure NEVER treated as empty and NEVER overwrites existing data', async () => {
  const existingShard = [{ id: 'existing_1', address: '100 Safe St', city: 'BIRMINGHAM', state: 'AL', zip: '35203', market: 'Birmingham' }];
  const failingAccStore = makeMemStore(
    { 'market:birmingham': existingShard },
    { failOnGet: (k) => k === 'market:birmingham' }
  );
  const failingConvStore = makeMemStore({}, { failOnList: true });
  const mockFetch = async (url) => ({
    ok: true,
    async json() {
      if (url.includes('returnCountOnly=true')) return { count: 1 };
      return { features: [{ attributes: { CaseNo: 'C1', ParcelID: 'P1', Address: '200 New St 35203', Burned_Percentage: 20, CaseStatus: 'OPEN' } }] };
    },
  });

  // Case A: acc_leads read fails -> must throw, 0 writes, existing data intact
  await assert.rejects(
    () => lib.runSource('bham-burned', { live: true, accStore: failingAccStore, contactsStore: makeMemStore(), convStore: makeMemStore(), fetchFn: mockFetch }),
    /Simulated Blobs GET failure/
  );
  assert.deepStrictEqual(failingAccStore.data.get('market:birmingham'), existingShard, 'failed read must never overwrite the shard');
  assert.ok(!failingAccStore.data.has('marcus-seen:birmingham'), 'failed read must not write the seen ledger');
  const failManifest = (await require('../netlify/functions/marcus-list-hunter-lib').loadManifestMerged(failingAccStore));
  assert.ok(failManifest && failManifest.runs['bham-burned'].ok === false, 'failure must be recorded in marcus-manifest');

  // Case B: cc-conversations list fails -> must throw, 0 writes
  const safeAccStore = makeMemStore({ 'market:birmingham': existingShard });
  await assert.rejects(
    () => lib.runSource('bham-burned', { live: true, accStore: safeAccStore, contactsStore: makeMemStore(), convStore: failingConvStore, fetchFn: mockFetch }),
    /Simulated Blobs LIST failure/
  );
  assert.deepStrictEqual(safeAccStore.data.get('market:birmingham'), existingShard, 'failed conversations scan must never overwrite the shard');
  assert.ok(!safeAccStore.data.has('marcus-seen:birmingham'));
  const convManifest = (await require('../netlify/functions/marcus-list-hunter-lib').loadManifestMerged(safeAccStore));
  assert.ok(convManifest && convManifest.runs['bham-burned'].ok === false, 'scan failure recorded in marcus-manifest');
});

test('6. Auth & Outreach Automation Isolation (no automation reads acc_leads; API requires full auth)', async () => {
  // API rejects unauthenticated (401) and Irish calling-tier (403)
  const unauth = await api.handleRequest({ httpMethod: 'GET', headers: {} }, { accStore: makeMemStore() });
  assert.strictEqual(unauth.statusCode, 401);
  const irish = await api.handleRequest(
    { httpMethod: 'GET', headers: {} },
    { requireFull: () => ({ ok: false, statusCode: 403, error: 'Restricted' }), accStore: makeMemStore() }
  );
  assert.strictEqual(irish.statusCode, 403);

  // Verify NO outreach automation function references acc_leads
  for (const fn of [
    'cc-workflow-engine.js', 'cc-dialer-api.js', 'cc-revival-nurture.js',
    'cc-skiptrace.js', 'cc-missed-call-texter.js', 'cc-inbound-sweep.js',
  ]) {
    const p = path.join(ROOT, 'netlify', 'functions', fn);
    if (!fs.existsSync(p)) continue;
    const src = fs.readFileSync(p, 'utf8');
    assert.ok(!src.includes('acc_leads'), fn + ' must NEVER read acc_leads');
  }
});

test('7. Fire-damage low priority unless stacked + live gate OFF = 0 writes', async () => {
  const fireRec = lib.buildAccLeadRecord(lib.stackRows([{
    market: 'birmingham', list: 'fire damage', sourceId: 'bham-burned',
    street: '1010 1st Ave N', city: 'BIRMINGHAM', state: 'AL', zip: '35203',
  }])[0]);
  assert.strictEqual(fireRec.priority, 'low');
  assert.ok(fireRec.tags.includes('low-priority'));

  const merged = lib.planAccLeadsStaging(
    lib.stackRows([{ market: 'birmingham', list: 'code violation', sourceId: 'bham-condemn', street: '1010 1st Avenue North', city: 'BIRMINGHAM', state: 'AL', zip: '' }]),
    { existingLeads: [fireRec] }
  );
  assert.strictEqual(merged.merge.length, 1);
  assert.strictEqual(merged.merge[0].after.priority, 'high');
  assert.strictEqual(merged.merge[0].after.superStack, true);
  assert.ok(!merged.merge[0].after.tags.includes('low-priority'));

  const bhamFire = require('../netlify/functions/marcus-bham-fire-scheduled');
  assert.strictEqual((await bhamFire.runScheduled({ headers: {} }, { env: {} })).statusCode, 403);
  const accStore = makeMemStore();
  const off = await bhamFire.runScheduled({ headers: { 'x-nf-event': 'schedule' } }, { env: { MARCUS_LIST_HUNTER_LIVE: '0' }, accStore });
  assert.strictEqual(off.statusCode, 200);
  assert.strictEqual(JSON.parse(off.body).wroteLiveData, false);
  assert.strictEqual(accStore.writes, 0);
});

test('8. ALL Marcus schedules are Monday-only (cron dow 1), staggered, timeout=26, netlify.toml guards intact', () => {
  const toml = fs.readFileSync(path.join(ROOT, 'netlify.toml'), 'utf8');
  assert.ok(!/^\s*\[build\]/m.test(toml), 'netlify.toml must NOT have a [build] section');
  const incMatch = toml.match(/\[functions\]\s*\n\s*included_files\s*=\s*(.+)/);
  assert.ok(incMatch && incMatch[1].trim() === '["knowledge/**"]', 'global [functions] included_files must stay ["knowledge/**"]');
  assert.ok(toml.includes('[functions."cc-marcus-leads-api"]'), 'cc-marcus-leads-api timeout block missing');

  const seenCrons = new Set();
  for (const src of lib.SOURCES) {
    const parts = src.schedule.trim().split(/\s+/);
    assert.strictEqual(parts.length, 5);
    assert.strictEqual(parts[4], '1', src.id + ' must be Monday-only (dow=1)');
    assert.ok(!seenCrons.has(src.schedule));
    seenCrons.add(src.schedule);
    const mod = require(path.join(ROOT, 'netlify', 'functions', src.fnName + '.js'));
    assert.strictEqual(mod.config && mod.config.schedule, src.schedule);
    const blockRe = new RegExp('\\[functions\\."' + src.fnName + '"\\]([\\s\\S]*?)(?=\\n\\[|$)');
    const m = toml.match(blockRe);
    assert.ok(m && m[1].includes('schedule = "' + src.schedule + '"') && m[1].includes('timeout = 26'));
  }
});

test('9. Real live source timing under 26s budget across ALL 5 scheduled functions (dry-run)', async () => {
  const BUDGET_MS = 26000;
  for (const src of lib.SOURCES) {
    const res = await lib.runSource(src.id, { live: false });
    assert.strictEqual(res.ok, true, src.id + ' failed');
    assert.strictEqual(res.wroteLiveData, false);
    assert.ok(res.uniqueProperties > 0, src.id + ' returned 0 properties');
    assert.ok(res.ms < BUDGET_MS, src.id + ' exceeded 26s budget: ' + res.ms + 'ms');
    console.log('   [live timing]', src.id, '->', res.uniqueProperties, 'unique in', res.ms, 'ms', res.stats.zipEnriched ? '(ZIPs enriched: ' + res.stats.zipEnriched + ')' : '');
  }
});

test('10. sync-existing union-merges and skips empty syncs (second/empty browser never wipes)', async () => {
  const accStore = makeMemStore();
  const call = (body) => api.handleRequest({ httpMethod: 'POST', body: JSON.stringify(body) }, { requireFull: () => ({ ok: true }), accStore });
  let r = JSON.parse((await call({ action: 'sync-existing', leads: [
    { id: 'a', address: '10 Main Street', city: 'Indianapolis', state: 'IN', zip: '46201', status: 'New Lead' },
    { id: 'b', address: '20 Oak Ave', city: 'Indianapolis', state: 'IN', zip: '46202', status: 'Contacted' },
  ] })).body);
  assert.strictEqual(r.total, 2);
  // Second browser with a different lead: union, nothing lost
  r = JSON.parse((await call({ action: 'sync-existing', leads: [{ id: 'c', address: '30 Pine Rd', city: 'Indianapolis', state: 'IN', zip: '46203' }] })).body);
  assert.strictEqual(r.total, 3);
  // Empty browser: skipped, nothing written
  const w = accStore.writes;
  r = JSON.parse((await call({ action: 'sync-existing', leads: [] })).body);
  assert.strictEqual(r.skipped, true);
  assert.strictEqual(accStore.writes, w);
  assert.strictEqual(accStore.data.get('manual-leads').length, 3);
  // Status update from a browser updates the stored copy
  await call({ action: 'sync-existing', leads: [{ id: 'a', address: '10 Main St', city: 'Indianapolis', state: 'IN', zip: '46201', status: 'Contacted' }] });
  const stored = accStore.data.get('manual-leads');
  assert.strictEqual(stored.length, 3);
  assert.strictEqual(stored.find((x) => x.id === 'a').status, 'Contacted');

  // Client slims and skips empty syncs without calling the server
  let calls = 0;
  client.setFetch(async () => { calls += 1; return { ok: true, status: 200, async json() { return { ok: true }; } }; });
  const e = await client.syncExisting([]);
  assert.strictEqual(e.skipped, true);
  assert.strictEqual(calls, 0);
});

test('17. Regression Dec 30 503: dry-run import-seed saves protected-index progress and repeated calls finish', async () => {
  const contacts = {};
  for (let i = 0; i < 120; i += 1) contacts['c' + i] = { address1: (1000 + i) + ' Slow St', city: 'INDIANAPOLIS', state: 'IN', postalCode: '46201' };
  const slow = (store, ms) => { const g = store.get.bind(store); store.get = async (k, o) => { await new Promise((r) => setTimeout(r, ms)); return g(k, o); }; return store; };
  const contactsStore = slow(makeMemStore(contacts), 40);
  const convStore = makeMemStore({});
  const accStore = makeMemStore({});
  const lead = { address: '55 Seed Ave', city: 'Indianapolis', state: 'IN', zip: '46201', distressLists: ['Code Violations'] };
  const call = (dryRun) => api.handleRequest({ httpMethod: 'POST', headers: {}, body: JSON.stringify({ action: 'import-seed', market: 'indianapolis', leads: [lead], chunk: 1, totalChunks: 1, dryRun }) },
    { accStore, contactsStore, convStore, requireFull: () => ({ ok: true }) });
  // Force the 16s budget to be exhausted after a few reads by advancing the clock on each contact read.
  const realNow = Date.now;
  let skew = 0;
  const g = contactsStore.get;
  contactsStore.get = async (k, o) => { skew += 4000; return g(k, o); };
  Date.now = () => realNow() + skew;
  let res, calls = 0, lastPending = Infinity;
  try {
    for (;;) {
      calls += 1;
      res = await call(true);
      if (res.statusCode === 200) break;
      assert.strictEqual(res.statusCode, 503, 'incomplete index answers 503');
      const b = JSON.parse(res.body);
      assert.strictEqual(b.code, 'PROTECTED_INDEX_INCOMPLETE');
      assert.strictEqual(b.progressSaved, true, 'dry run reports saved progress');
      assert.strictEqual(b.leadsWritten, false);
      assert.ok(b.recordsReadThisCall > 0, 'every incomplete call made progress');
      assert.ok(b.pending < lastPending, 'pending shrinks on every retry: ' + b.pending + ' vs ' + lastPending);
      lastPending = b.pending;
      assert.ok(accStore.data.has('marcus-protected-index'), 'dry run persisted the index');
      assert.ok(calls < 60, 'index must finish');
    }
  } finally { Date.now = realNow; }
  assert.ok(calls > 1, 'needed multiple calls');
  assert.strictEqual(JSON.parse(res.body).dryRun, true);
  assert.ok(!accStore.data.has('market:indianapolis'), 'dry run wrote no leads');
});

test('18. Unreadable (non-JSON) contact is recorded, progress kept, import stays fail-closed with a clear reason', async () => {
  const contactsStore = makeMemStore({ a: { address1: '1 A St', city: 'X', state: 'IN', postalCode: '46201' }, bad: { x: 1 }, b: { address1: '2 B St', city: 'X', state: 'IN', postalCode: '46201' } });
  const g = contactsStore.get.bind(contactsStore);
  contactsStore.get = async (k, o) => { if (k === 'bad') throw new SyntaxError('Unexpected token in JSON'); return g(k, o); };
  const accStore = makeMemStore({});
  const res = await api.handleRequest({ httpMethod: 'POST', headers: {}, body: JSON.stringify({ action: 'import-seed', market: 'indianapolis', leads: [], dryRun: true }) },
    { accStore, contactsStore, convStore: makeMemStore({}), requireFull: () => ({ ok: true }) });
  assert.strictEqual(res.statusCode, 503);
  const b = JSON.parse(res.body);
  assert.strictEqual(b.code, 'PROTECTED_INDEX_UNREADABLE_RECORDS');
  assert.strictEqual(b.unreadable, 1);
  assert.strictEqual(b.retryable, false);
  const idx = accStore.data.get('marcus-protected-index');
  assert.strictEqual(Object.keys(idx.stores['cc-enrollments'].entries).length, 3, 'readable records were indexed and saved');
});


test('21. Realistic scale (18,144 enrollments + 16,697 conversations): background builder finishes index, lock holds, import then succeeds', async () => {
  const enroll = {};
  for (let i = 0; i < 18144; i += 1) enroll['e' + i] = { address1: (i + 1) + ' Enroll St', city: 'Indianapolis', state: 'IN', postalCode: '46201' };
  enroll.e7 = Object.assign({}, enroll.e7, { dnd: true });
  const conv = { index: { threads: {} } };
  for (let i = 0; i < 16696; i += 1) conv['1317555' + String(i).padStart(4, '0') + 'x' + i] = { phone: '3175550000', address1: (i + 1) + ' Conv St', city: 'Indianapolis', state: 'IN', messages: [] };
  const contactsStore = makeMemStore(enroll);
  const convStore = makeMemStore(conv);
  const accStore = makeMemStore({});
  // Build real saved progress, then trim conversations to 2,106 indexed (production at 12:38 PM).
  const libT = require('../netlify/functions/marcus-list-hunter-lib');
  await libT.refreshProtectedIndex(accStore, { 'cc-enrollments': contactsStore, 'cc-conversations': convStore }, { persist: true });
  const idx = accStore.data.get('marcus-protected-index');
  const ce = idx.stores['cc-conversations'].entries;
  Object.keys(ce).slice(2106).forEach((k) => { delete ce[k]; });
  idx.complete = false;
  accStore.data.set('marcus-protected-index', idx);
  let reads = 0;
  for (const st of [contactsStore, convStore]) { const g = st.get.bind(st); st.get = async (k, o) => { reads += 1; return g(k, o); }; }
  const bg = require('../netlify/functions/marcus-protected-index-background');
  const r = await bg.buildProtectedIndex({}, { accStore, contactsStore, convStore, budgetMs: 120000 });
  assert.strictEqual(r.complete, true, 'background build completes');
  assert.ok(reads < 14700, 'already-saved progress reused, re-read only the rest: ' + reads);
  const saved = accStore.data.get('marcus-protected-index');
  assert.strictEqual(saved.complete, true);
  assert.strictEqual(Object.keys(saved.stores['cc-conversations'].entries).length, 16696, 'index key skipped, all threads indexed');
  const lock = accStore.data.get('marcus-protected-index-lock');
  assert.ok(!lock || !lock.owner, 'lock released');
  // Lock: a second builder exits while one holds the lock.
  accStore.data.set('marcus-protected-index-lock', { owner: 'other', startedAt: Date.now(), heartbeatAt: Date.now() });
  const r2 = await bg.buildProtectedIndex({}, { accStore, contactsStore, convStore, budgetMs: 5000 });
  assert.strictEqual(r2.skipped, 'locked');
  accStore.data.set('marcus-protected-index-lock', { owner: null });
  // Background endpoint refuses without the tick secret.
  const unauth = await bg.handler({ headers: {} });
  assert.strictEqual(unauth.statusCode, 401);
  // Import dry run now succeeds and respects protection.
  const leads = [{ address: '8 Enroll St', city: 'Indianapolis', state: 'IN', zip: '46201' }, { address: '999 Fresh Ave', city: 'Indianapolis', state: 'IN', zip: '46201' }];
  const res = await api.handleRequest({ httpMethod: 'POST', headers: {}, body: JSON.stringify({ action: 'import-seed', market: 'indianapolis', leads, dryRun: true }) },
    { accStore, contactsStore, convStore, requireFull: () => ({ ok: true }) });
  assert.strictEqual(res.statusCode, 200, res.body);
  const b = JSON.parse(res.body);
  assert.strictEqual(b.skippedProtected.total, 1);
  assert.strictEqual(b.created, 1);
  assert.ok(!accStore.data.has('market:indianapolis'), 'dry run wrote no leads');
});

test('22. Incomplete index triggers background builder once; while it runs import-seed does not write the index', async () => {
  const contacts = {};
  for (let i = 0; i < 50; i += 1) contacts['c' + i] = { address1: (i + 1) + ' Trig St', city: 'Indianapolis', state: 'IN', postalCode: '46201' };
  const contactsStore = makeMemStore(contacts);
  const accStore = makeMemStore({});
  const calls = [];
  const fetchFn = async (url, o) => { calls.push({ url, secret: o.headers['x-cc-tick-secret'] }); return { status: 202 }; };
  const env = { CC_TICK_SECRET: 'tick-test-not-real' };
  const call = () => api.handleRequest({ httpMethod: 'POST', headers: {}, body: JSON.stringify({ action: 'import-seed', market: 'indianapolis', leads: [], dryRun: true }) },
    { accStore, contactsStore, convStore: makeMemStore({}), requireFull: () => ({ ok: true }), env, fetchFn });
  const realNow = Date.now;
  let skew = 0;
  const g = contactsStore.get.bind(contactsStore);
  contactsStore.get = async (k, o) => { skew += 3000; return g(k, o); };
  Date.now = () => realNow() + skew;
  let res;
  try { res = await call(); } finally { Date.now = realNow; }
  assert.strictEqual(res.statusCode, 503);
  const b = JSON.parse(res.body);
  assert.strictEqual(b.background.started, true);
  assert.strictEqual(calls.length, 1);
  assert.ok(/marcus-protected-index-background$/.test(calls[0].url));
  assert.strictEqual(calls[0].secret, 'tick-test-not-real');
  assert.ok(/background builder/.test(b.nextStep));
  // Simulate builder holding the lock: import-seed must not rewrite the index.
  accStore.data.set('marcus-protected-index-lock', { owner: 'bg', startedAt: realNow(), heartbeatAt: realNow() });
  const before = JSON.stringify(accStore.data.get('marcus-protected-index'));
  const writesBefore = accStore.writes;
  const res2 = await call();
  assert.strictEqual(res2.statusCode, 503);
  assert.strictEqual(JSON.parse(res2.body).background.running, true);
  assert.strictEqual(JSON.stringify(accStore.data.get('marcus-protected-index')), before);
  assert.strictEqual(accStore.writes, writesBefore);
  assert.strictEqual(calls.length, 1, 'no second trigger while running');
});


function makeEventualStore(initial = {}) {
  // Eventual consistency model: a reader sees the state as of lag writes ago
  // unless it asks for strong consistency, which production Lambda-compat throws on.
  const versions = [new Map(Object.entries(initial).map(([k, v]) => [k, JSON.parse(JSON.stringify(v))]))];
  const lag = 2;
  const snap = () => versions[Math.max(0, versions.length - 1 - lag)];
  const cur = () => versions[versions.length - 1];
  return {
    versions,
    current: cur,
    async get(key, o) {
      if (o && o.consistency === 'strong') throw new Error('Netlify Blobs has failed to perform a read using strong consistency');
      const m = snap();
      if (!m.has(key)) return null;
      const v = m.get(key);
      return o && o.type === 'json' ? JSON.parse(JSON.stringify(v)) : JSON.stringify(v);
    },
    async setJSON(key, val) { const n = new Map(cur()); n.set(key, JSON.parse(JSON.stringify(val))); versions.push(n); },
    async set(key, val) { const n = new Map(cur()); n.set(key, typeof val === 'string' ? JSON.parse(val) : val); versions.push(n); },
    async list(o) {
      const m = snap();
      const prefix = (o && o.prefix) || '';
      return { blobs: [...m.keys()].filter((k) => k.startsWith(prefix)).map((key) => ({ key })) };
    },
  };
}
function seedLead(i) { return { id: 'seed_' + i, address: (100 + i) + ' Lost St', city: 'Indianapolis', state: 'IN', zip: '46201', distressLists: ['Code Violations'] }; }

test('23. Eventual consistency: back-to-back import chunks, delete and manifest lose nothing', async () => {
  const lib = require('../netlify/functions/marcus-list-hunter-lib');
  const accStore = makeEventualStore({});
  const deps = { accStore, contactsStore: makeMemStore({}), convStore: makeMemStore({}), requireFull: () => ({ ok: true }) };
  const chunk = (a, b) => Array.from({ length: b - a }, (_, i) => seedLead(a + i));
  for (let c = 0; c < 6; c += 1) {
    const r = await api.handleRequest({ httpMethod: 'POST', headers: {}, body: JSON.stringify({ action: 'import-seed', market: 'indianapolis', leads: chunk(c * 10, c * 10 + 10), chunk: c + 1, totalChunks: 6 }) }, deps);
    assert.strictEqual(r.statusCode, 200, r.body);
  }
  for (let i = 0; i < 3; i += 1) await accStore.setJSON('noop', i);
  const merged = await lib.loadMarketLeadsMerged(accStore, 'indianapolis');
  assert.strictEqual(merged.marketLeads.length, 60, 'all 6 chunks stored');
  const man = await lib.loadManifestMerged(accStore);
  assert.strictEqual(man.seedImport.indianapolis.chunks, 6, 'manifest counted every chunk');
  assert.strictEqual(man.seedImport.indianapolis.created, 60);
  const seen = await lib.loadSeenLedgerMerged(accStore, 'indianapolis');
  assert.ok(Object.keys(seen.keys).length >= 60, 'seen ledger kept every chunk');
  const victim = merged.marketLeads[0];
  const d = await api.handleRequest({ httpMethod: 'POST', headers: {}, body: JSON.stringify({ action: 'delete', id: victim.id, market: 'indianapolis' }) }, deps);
  assert.strictEqual(JSON.parse(d.body).removed, 1);
  const r7 = await api.handleRequest({ httpMethod: 'POST', headers: {}, body: JSON.stringify({ action: 'import-seed', market: 'indianapolis', leads: chunk(60, 70), chunk: 7, totalChunks: 7 }) }, deps);
  assert.strictEqual(r7.statusCode, 200);
  for (let i = 0; i < 3; i += 1) await accStore.setJSON('noop', 10 + i);
  const after = await lib.loadMarketLeadsMerged(accStore, 'indianapolis');
  assert.strictEqual(after.marketLeads.length, 69);
  assert.ok(!after.marketLeads.some((l) => l.id === victim.id), 'deleted lead stays deleted');
  const base = makeEventualStore({ 'market:greenville': [{ id: 'old1', address: '1 Old St', city: 'Greenville', state: 'NC', zip: '27834' }] });
  await lib.appendMarketDelta(base, 'greenville', { upserts: [{ id: 'new1', address: '2 New St', city: 'Greenville', state: 'NC', zip: '27834' }] });
  for (let i = 0; i < 3; i += 1) await base.setJSON('noop', i);
  assert.strictEqual((await lib.loadMarketLeadsMerged(base, 'greenville')).marketLeads.length, 2);
});

test('24. Recovery restores lost seed leads, keeps deleted leads gone, skips protected; verify-seed reports mismatch', async () => {
  const lib = require('../netlify/functions/marcus-list-hunter-lib');
  const leads = Array.from({ length: 6 }, (_, i) => seedLead(i));
  const mk = (l) => lib.buildAccLeadRecord({ marketId: 'indianapolis', market: 'Indianapolis', street: l.address, city: l.city, state: l.state, zip: l.zip, motivations: l.distressLists });
  const stored = leads.slice(0, 3).map(mk);
  const seen = { version: 1, keys: {} };
  leads.forEach((l, i) => lib.registerInSeenLedger(seen, mk(l), new Date().toISOString(), i === 4 ? { deletedAt: new Date().toISOString() } : {}));
  const contactsStore = makeMemStore({ p1: { address1: leads[5].address, city: 'Indianapolis', state: 'IN', postalCode: '46201', dnd: true } });
  const accStore = makeMemStore({ 'market:indianapolis': stored, 'marcus-seen:indianapolis': seen });
  const deps = { accStore, contactsStore, convStore: makeMemStore({}), requireFull: () => ({ ok: true }) };
  const v0 = JSON.parse((await api.handleRequest({ httpMethod: 'POST', headers: {}, body: JSON.stringify({ action: 'verify-seed', market: 'indianapolis', leads }) }, deps)).body);
  assert.strictEqual(v0.stored, 3, JSON.stringify(v0));
  assert.strictEqual(v0.missingDeleted, 1, JSON.stringify(v0));
  assert.strictEqual(v0.missing, 2, JSON.stringify(v0));
  await api.handleRequest({ httpMethod: 'POST', headers: {}, body: JSON.stringify({ action: 'import-seed', market: 'indianapolis', leads }) }, deps);
  assert.strictEqual((await lib.loadMarketLeadsMerged(accStore, 'indianapolis')).marketLeads.length, 3, 'plain rerun does not restore');
  const rr = JSON.parse((await api.handleRequest({ httpMethod: 'POST', headers: {}, body: JSON.stringify({ action: 'import-seed', market: 'indianapolis', leads, recoverLostSeed: true }) }, deps)).body);
  assert.strictEqual(rr.created, 1, JSON.stringify(rr));
  const now = (await lib.loadMarketLeadsMerged(accStore, 'indianapolis')).marketLeads;
  assert.strictEqual(now.length, 4);
  assert.ok(now.some((l) => l.address === leads[3].address), 'lost lead restored');
  assert.ok(!now.some((l) => l.address === leads[4].address), 'deleted lead stays gone');
  assert.ok(!now.some((l) => l.address === leads[5].address), 'protected contact skipped');
});

test('25. My Leads badges count local + Marcus staged leads once, independent of filters', async () => {
  const client = require('../assets/marcus-leads-client.js');
  client.resetState();
  client.setFetch(async (url) => {
    if (String(url).includes('action=summary')) return { ok: true, status: 200, async json() { return { ok: true, total: 8909, lookupKeys: [] }; } };
    return { ok: true, status: 200, async json() { return { ok: true, leads: [], total: 5, page: 1, totalPages: 1 }; } };
  });
  await client.loadBadgeCounts();
  const local = [{ id: 'a', address: '1 Local St', city: 'Indianapolis', state: 'IN', zip: '46201' }];
  assert.strictEqual(client.combinedLeadCount(local), 8910);
  await client.loadPage({ page: 1, status: 'Contacted' });
  assert.strictEqual(client.combinedLeadCount(local), 8910, 'filter does not change badge');
});

test('11. One normalization on both sides: client keys equal server keys; format variants dedupe in My Leads merge', () => {
  const lib = require('../netlify/functions/marcus-list-hunter-lib');
  const samples = [
    { address: '123 North Main Street, Apt 4B', city: 'Indianapolis', state: 'IN', zip: '46227-9999' },
    { address: '2110 East 3rd Street', city: 'Greenville', state: 'NC', zip: '27858', apn: '012-345' , market: 'Greenville' },
    { address: '5757 Martin Luther Ave', city: 'Birmingham', state: 'AL', zip: '' },
  ];
  for (const s of samples) assert.deepStrictEqual(client.dedupeKeys(s), lib.recordLookupKeys(s));
  client.resetState();
  const server = lib.buildAccLeadRecord(lib.stackRows([{ market: 'indianapolis', list: 'code violation', street: '123 N Main St', city: 'INDIANAPOLIS', state: 'IN', zip: '46227' }])[0]);
  server.dedupeKeys = lib.recordLookupKeys(server);
  client.getState().leads.push(server);
  const local = [{ id: 'local_x', address: '123 North Main Street', city: 'Indianapolis', state: 'Indiana', zip: '46227-1111' }];
  assert.strictEqual(client.mergeForRender(local).length, 1, 'variant of same house must not show twice');
});

test('12. Seed import is chunked + idempotent; verify-run dry-run reads real stores with zero writes; live refused when flag off', async () => {
  const seed = JSON.parse(fs.readFileSync('/workspace/marcus-out/marcus-seed-acc_leads.json', 'utf8'));
  const accStore = makeMemStore();
  const contactsStore = makeMemStore({ c1: { address1: seed.byMarket.birmingham[0].address, city: seed.byMarket.birmingham[0].city, state: 'AL', postalCode: seed.byMarket.birmingham[0].zip, dnd: true } });
  const convStore = makeMemStore();
  const deps = { requireFull: () => ({ ok: true }), accStore, contactsStore, convStore, env: { MARCUS_LIST_HUNTER_LIVE: '0' } };
  const call = (body) => api.handleRequest({ httpMethod: 'POST', body: JSON.stringify(body) }, deps);
  const bham = seed.byMarket.birmingham;
  let created = 0;
  for (let i = 0; i < bham.length; i += 500) {
    const r = JSON.parse((await call({ action: 'import-seed', market: 'birmingham', leads: bham.slice(i, i + 500), chunk: i / 500 + 1 })).body);
    assert.strictEqual(r.ok, true, JSON.stringify(r));
    created += r.created;
  }
  assert.strictEqual(created, bham.length - 1, 'DND contact in cc-enrollments must not be seeded');
  assert.strictEqual((await require('../netlify/functions/marcus-list-hunter-lib').loadMarketLeadsMerged(accStore, 'birmingham')).marketLeads.length, bham.length - 1);
  // Re-import: idempotent
  let created2 = 0; let merged2 = 0;
  for (let i = 0; i < bham.length; i += 500) {
    const r = JSON.parse((await call({ action: 'import-seed', market: 'birmingham', leads: bham.slice(i, i + 500) })).body);
    created2 += r.created; merged2 += r.merged;
  }
  assert.strictEqual(created2, 0);
  assert.strictEqual(merged2, 0);
  assert.strictEqual((await require('../netlify/functions/marcus-list-hunter-lib').loadMarketLeadsMerged(accStore, 'birmingham')).marketLeads.length, bham.length - 1);
  assert.strictEqual(contactsStore.writes, 0);

  // verify-run dry-run against real stores: no lead writes
  const mockFetch = async (url) => ({ ok: true, async json() {
    if (url.includes('returnCountOnly=true')) return { count: 1 };
    return { features: [{ attributes: { CaseNo: 'C9', ParcelID: 'P9', Address: '77 Verify Ln 35203', Burned_Percentage: 10, CaseStatus: 'OPEN' } }] };
  } });
  const before = JSON.stringify((await require('../netlify/functions/marcus-list-hunter-lib').loadMarketLeadsMerged(accStore, 'birmingham')).marketLeads);
  const wBefore = accStore.writes;
  const vr = await api.handleRequest({ httpMethod: 'POST', body: JSON.stringify({ action: 'verify-run', sourceId: 'bham-burned', mode: 'dry-run' }) }, Object.assign({}, deps, { fetchFn: mockFetch }));
  const vb = JSON.parse(vr.body);
  assert.strictEqual(vr.statusCode, 200, vr.body);
  assert.strictEqual(vb.readRealStores, true);
  assert.strictEqual(vb.wroteLiveData, false);
  assert.strictEqual(JSON.stringify((await require('../netlify/functions/marcus-list-hunter-lib').loadMarketLeadsMerged(accStore, 'birmingham')).marketLeads), before);
  assert.strictEqual(accStore.writes, wBefore, 'dry-run verify writes nothing');
  // live refused while flag off
  const lv = await api.handleRequest({ httpMethod: 'POST', body: JSON.stringify({ action: 'verify-run', sourceId: 'bham-burned', mode: 'live' }) }, Object.assign({}, deps, { fetchFn: mockFetch }));
  assert.strictEqual(lv.statusCode, 403);
  // unauthenticated refused
  const un = await api.handleRequest({ httpMethod: 'POST', headers: {}, body: JSON.stringify({ action: 'import-seed', market: 'birmingham', leads: [] }) }, { accStore });
  assert.strictEqual(un.statusCode, 401);
});

test('13. Protected index: incremental by etag, incomplete index fails closed with zero lead writes, resumes next run', async () => {
  const lib = require('../netlify/functions/marcus-list-hunter-lib');
  const contacts = {};
  for (let i = 0; i < 30; i += 1) contacts['k' + i] = { address1: (700 + i) + ' Index St', city: 'BIRMINGHAM', state: 'AL', postalCode: '35203' };
  const contactsStore = makeMemStore(contacts);
  let reads = 0;
  const origGet = contactsStore.get.bind(contactsStore);
  contactsStore.get = async (k, o) => { reads += 1; return origGet(k, o); };
  const accStore = makeMemStore();
  const convStore = makeMemStore();
  const mockFetch = async (url) => ({ ok: true, async json() {
    if (url.includes('returnCountOnly=true')) return { count: 1 };
    return { features: [{ attributes: { CaseNo: 'C1', ParcelID: 'P1', Address: '705 Index Street 35203', Burned_Percentage: 10, CaseStatus: 'OPEN' } }] };
  } });
  // Budget already exhausted for scanning -> incomplete -> fail closed
  await assert.rejects(() => lib.runSource('bham-burned', { live: true, accStore, contactsStore, convStore, fetchFn: mockFetch, deadlineMs: 1 }), /protected-contact index incomplete/);
  assert.ok(!accStore.data.has('market:birmingham'), 'no leads written while index incomplete');
  assert.strictEqual((await require('../netlify/functions/marcus-list-hunter-lib').loadManifestMerged(accStore)).runs['bham-burned'].ok, false);
  // Next run with full budget completes the index and stages
  const r2 = await lib.runSource('bham-burned', { live: true, accStore, contactsStore, convStore, fetchFn: mockFetch });
  assert.strictEqual(r2.protectedIndex.complete, true);
  assert.strictEqual(r2.created, 1);
  const readsAfter = reads;
  // Third run: nothing changed -> no contact re-reads
  await lib.runSource('bham-burned', { live: true, accStore, contactsStore, convStore, fetchFn: mockFetch });
  assert.strictEqual(reads, readsAfter, 'unchanged contacts are not re-read');
});

test('14. Failed Census lookup never aborts the Birmingham code run', async () => {
  const lib = require('../netlify/functions/marcus-list-hunter-lib');
  const f = async (url) => {
    if (String(url).includes('census.gov')) throw new Error('census down');
    return { ok: true, async json() {
      if (String(url).includes('returnCountOnly=true')) return { count: 1 };
      return { features: [{ attributes: { OBJECTID: 1, Address: '100 Test Ave BHAM', InspStatus: 'Posted' } }] };
    } };
  };
  const r = await lib.runSource('bham-condemn', { live: false, fetchFn: f });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.uniqueProperties, 1);
});

test('15. update action persists status/notes for Marcus leads (server-side)', async () => {
  const lib = require('../netlify/functions/marcus-list-hunter-lib');
  const rec = lib.buildAccLeadRecord(lib.stackRows([{ market: 'greenville', list: 'tax delinquent', street: '5 Oak St', city: 'GREENVILLE', state: 'NC', zip: '27858' }])[0]);
  const accStore = makeMemStore({ 'market:greenville': [rec] });
  const r = await api.handleRequest({ httpMethod: 'POST', body: JSON.stringify({ action: 'update', id: rec.id, market: 'Greenville', fields: { status: 'Contacted', propNotes: 'called', phones: ['x'] } }) }, { requireFull: () => ({ ok: true }), accStore });
  assert.strictEqual(r.statusCode, 200);
  const saved = (await require('../netlify/functions/marcus-list-hunter-lib').loadMarketLeadsMerged(accStore, 'greenville')).marketLeads[0];
  assert.strictEqual(saved.status, 'Contacted');
  assert.strictEqual(saved.propNotes, 'called');
  assert.deepStrictEqual(saved.phones, [], 'phones cannot be set through update');
});

test('16. ALLISTER_INBOX_TOKEN scoped to import-seed/summary/verify-run only', async () => {
  const accStore = makeMemStore({});
  const env = { ALLISTER_INBOX_TOKEN: 'test-admin-not-real' };
  const hdr = { authorization: 'Bearer test-admin-not-real' };
  const sum = await api.handleRequest({ httpMethod:'GET', headers:hdr, queryStringParameters:{action:'summary'} }, { accStore, env });
  assert.strictEqual(sum.statusCode, 200);
  const list = await api.handleRequest({ httpMethod:'GET', headers:hdr, queryStringParameters:{action:'list'} }, { accStore, env });
  assert.strictEqual(list.statusCode, 401, 'token must not list leads');
  const del = await api.handleRequest({ httpMethod:'POST', headers:hdr, body: JSON.stringify({action:'delete',id:'x'}) }, { accStore, env });
  assert.strictEqual(del.statusCode, 401, 'token must not delete');
  const bad = await api.handleRequest({ httpMethod:'GET', headers:{authorization:'Bearer wrong'}, queryStringParameters:{action:'summary'} }, { accStore, env });
  assert.strictEqual(bad.statusCode, 401);
});

(async () => {
  let passed = 0;
  let failed = 0;
  for (const t of tests) {
    try {
      await t.fn();
      console.log('PASS:', t.name);
      passed += 1;
    } catch (e) {
      console.error('FAIL:', t.name, '->', e && e.stack ? e.stack : e);
      failed += 1;
    }
  }
  console.log('\nMarcus v3 tests:', passed, 'passed,', failed, 'failed');
  if (failed > 0) process.exit(1);
})();
