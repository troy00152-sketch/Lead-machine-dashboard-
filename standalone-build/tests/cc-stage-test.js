// Tests for the Indianapolis STAGED-only path (cc-stage-api.js +
// indianapolis-stage-prep.js) + the never-sends proof against the
// Phase 3 engine.
// Run: node ~/workspace/standalone-build/tests/cc-stage-test.js
// Covers: staged record shape (no trigger tag, no active-lead tag,
// path null, enrolledAt null), staged-never-sends (tick in-window +
// tick with a wiped index / scan path), staging idempotency (re-run
// adds zero), real-CSV counts (656 -> 338 staged / 290 held / 28
// dup rows merged), negative controls (bad phone, unknown market,
// no auth, already-queued record untouched, DNC-sealed staging),
// defense-in-depth layers 2 + 3 (flipped-to-queued staged record
// dies at the active-lead gate; a real queued Indy record fails
// closed on the empty Telnyx sender pool).
'use strict';

const assert = require('assert');
const path = require('path');
const crypto = require('crypto');
const fs = require('fs');

const FN = path.join(__dirname, '..', '..', 'dashboard-src', 'netlify', 'functions');
const engine = require(path.join(FN, 'cc-workflow-engine.js'));
const stageApi = require(path.join(FN, 'cc-stage-api.js'));
const cfg = require(path.join(FN, 'cc-workflows-config.js'));
const lib = require(path.join(FN, 'telnyx-lib.js'));
const wfStoreModule = require(path.join(FN, 'cc-workflows-store.js'));
const prep = require(path.join(__dirname, '..', 'indianapolis-stage-prep.js'));

const REAL_CSV = path.join(__dirname, '..', '..', 'your_files', 'indianapolis-code-violations-owner-contacts-2026-11-02.csv');
const PAYLOAD_JSON = path.join(__dirname, '..', 'indianapolis-staged-payload.json');

let passed = 0;
function check(name, fn) {
  return Promise.resolve()
    .then(fn)
    .then(() => {
      passed += 1;
      console.log('  ok -', name);
    })
    .catch((e) => {
      console.error('FAIL -', name);
      console.error(e);
      process.exitCode = 1;
      throw e;
    });
}

function memStore() {
  const data = new Map();
  return {
    async get(key, opts) {
      const v = data.get(key);
      if (v == null) return null;
      return opts && opts.type === 'json' ? JSON.parse(v) : v;
    },
    async set(key, value) {
      data.set(key, String(value));
    },
    async list() {
      return { blobs: [...data.keys()].map((k) => ({ key: k })) };
    },
    _data: data,
  };
}

// Nov 2026: EST (UTC-5). Nov 16 2026 is a Monday.
const MON_NOON_ET = Date.UTC(2026, 10, 16, 17, 0, 0); // Mon 12:00 ET — window open

let enrollStore;
let convStore;
let wfStore;
let sendCalls;
function freshWorld(sendImpl) {
  enrollStore = memStore();
  convStore = memStore();
  wfStore = memStore();
  sendCalls = [];
  engine._test.reset();
  engine._test.setStores({ enrollments: enrollStore, conversations: convStore });
  wfStoreModule._test.setStoreFactory(() => wfStore);
  stageApi._test.setStoreFactory(() => enrollStore);
  engine._test.setSendSms(
    sendImpl ||
      (async (o) => {
        sendCalls.push(o);
        return { id: 'msg-' + sendCalls.length, from: '+13170000001', to: o.to, body: o.body };
      })
  );
}

process.env.GATE_SECRET = 'test-secret';
const expiry = String(Math.floor(Date.now() / 1000) + 3600);
const sig = crypto.createHmac('sha256', 'test-secret').update(expiry).digest('hex');
const authHeaders = { cookie: 'lm_auth=' + expiry + '.' + sig };

function stageContact(i, extra) {
  return Object.assign(
    {
      phone: '317555' + String(1000 + i),
      name: 'Staged Seller ' + i,
      firstName: 'Staged',
      address1: (100 + i) + ' Test St',
      city: 'Indianapolis',
      state: 'IN',
      postalCode: '46201',
      market: 'indianapolis',
      source: 'test',
    },
    extra || {}
  );
}
async function stageViaApi(contacts, market) {
  const res = await stageApi.handler({
    httpMethod: 'POST',
    headers: authHeaders,
    body: JSON.stringify({ action: 'stage', market: market || 'indianapolis', contacts }),
  });
  return { res, body: JSON.parse(res.body) };
}
async function getEnrollment(key) {
  return enrollStore.get(key, { type: 'json' });
}

(async () => {
  console.log('real CSV prep counts');
  await check('656 rows -> 338 staged / 290 held / 28 dup rows merged / 0 DNC conflicts', async () => {
    const out = prep.prepare(fs.readFileSync(REAL_CSV, 'utf8'));
    assert.strictEqual(out.rowsIn, 656);
    assert.strictEqual(out.usableRows, 366);
    assert.strictEqual(out.stagedCount, 338);
    assert.strictEqual(out.mergedDupRows, 28);
    assert.strictEqual(out.heldCount, 290);
    assert.strictEqual(out.heldNoPhone, 121);
    assert.strictEqual(out.heldAllDnc, 169);
    assert.strictEqual(out.dncConflicts, 0);
    assert.strictEqual(out.landlineStaged, 126);
    for (const c of out.staged) {
      assert.ok(/^\d{10}$/.test(c.phone), 'bad staged phone ' + c.phone);
      assert.strictEqual(c.market, 'indianapolis');
      assert.strictEqual(typeof c.smsCapable, 'boolean');
    }
    // No payload contact may carry the trigger tag or an active-lead tag.
    const trigger = cfg.getWorkflow('indianapolis').tag.toLowerCase();
    for (const c of out.staged) {
      assert.ok(!(c.tags || []).map((t) => String(t).toLowerCase()).includes(trigger));
    }
  });
  await check('generated payload file matches the prep output (338 contacts)', async () => {
    const payload = JSON.parse(fs.readFileSync(PAYLOAD_JSON, 'utf8'));
    assert.strictEqual(payload.market, 'indianapolis');
    assert.strictEqual(payload.count, 338);
    assert.strictEqual(payload.contacts.length, 338);
    const keys = new Set(payload.contacts.map((c) => '1' + c.phone));
    assert.strictEqual(keys.size, 338, 'payload has duplicate phone keys');
  });

  console.log('stage API shape');
  freshWorld();
  await check('unauthenticated stage is rejected', async () => {
    const res = await stageApi.handler({
      httpMethod: 'POST', headers: {},
      body: JSON.stringify({ action: 'stage', market: 'indianapolis', contacts: [stageContact(1)] }),
    });
    assert.strictEqual(res.statusCode, 401);
  });
  await check('unknown market is rejected', async () => {
    const { res } = await stageViaApi([stageContact(1)], 'nowhere');
    assert.strictEqual(res.statusCode, 400);
  });
  await check('staged record: stage staged, path null, enrolledAt null, no trigger/active-lead tag', async () => {
    const { res, body } = await stageViaApi([stageContact(1), stageContact(2)]);
    assert.strictEqual(res.statusCode, 200, res.body);
    assert.strictEqual(body.staged, 2);
    assert.strictEqual(body.alreadyPresent, 0);
    assert.strictEqual(body.skipped, 0);
    for (const i of [1, 2]) {
      const rec = await getEnrollment('1317555100' + i);
      assert.strictEqual(rec.stage, 'staged');
      assert.strictEqual(rec.path, null);
      assert.strictEqual(rec.enrolledAt, null);
      assert.ok(rec.stagedAt > 0);
      assert.strictEqual(rec.market, 'indianapolis');
      assert.ok(!rec.tags.map((t) => t.toLowerCase()).includes('indianapolis sms'), 'trigger tag leaked onto staged record');
      for (const g of cfg.ACTIVE_LEAD_TAGS) {
        assert.ok(!rec.tags.map((t) => t.toLowerCase()).includes(g.toLowerCase()), 'gate tag ' + g + ' on staged record');
      }
      assert.deepStrictEqual(rec.tags, ['indianapolis-staged', 'code violation']);
      assert.strictEqual(rec.sentAt, null);
      assert.strictEqual(rec.messageId, null);
    }
    const idx = await enrollStore.get('index', { type: 'json' });
    assert.strictEqual(idx.enrollments['13175551001'].stage, 'staged');
    assert.strictEqual(idx.enrollments['13175551002'].stage, 'staged');
  });
  await check('counts bucket the staged records under "staged"', async () => {
    const res = await stageApi.handler({
      httpMethod: 'GET', headers: authHeaders, queryStringParameters: { action: 'counts' },
    });
    const body = JSON.parse(res.body);
    assert.strictEqual(body.byMarket.indianapolis.staged, 2);
    assert.strictEqual(body.total, 2);
  });
  await check('GET staged lists the staged records for the market', async () => {
    const res = await stageApi.handler({
      httpMethod: 'GET', headers: authHeaders, queryStringParameters: { action: 'staged', market: 'indianapolis' },
    });
    const body = JSON.parse(res.body);
    assert.strictEqual(body.count, 2);
    assert.ok(body.records.every((r) => r.stage === 'staged'));
  });

  console.log('staged-never-sends');
  freshWorld();
  await stageViaApi([stageContact(1), stageContact(2), stageContact(3)]);
  await check('tick in the open window sends NOTHING for staged records', async () => {
    const s = await engine.tick(MON_NOON_ET);
    assert.strictEqual(sendCalls.length, 0, 'sendSms was called for a staged record');
    assert.strictEqual(s.results.find((r) => r.market === 'indianapolis').action, 'idle');
    for (const i of [1, 2, 3]) {
      assert.strictEqual((await getEnrollment('1317555100' + i)).stage, 'staged');
    }
    const idx = await enrollStore.get('index', { type: 'json' });
    assert.ok(Object.values(idx.enrollments).every((e) => e.stage === 'staged'));
  });
  await check('tick with a WIPED index (scan path) still sends nothing for staged records', async () => {
    // Simulate index loss: the scan only repairs stage === 'queued'.
    await enrollStore.set('index', JSON.stringify({ updatedAt: 0, enrollments: {} }));
    const s = await engine.tick(MON_NOON_ET + 60 * 1000);
    assert.strictEqual(sendCalls.length, 0);
    assert.strictEqual(s.results.find((r) => r.market === 'indianapolis').action, 'idle');
    for (const i of [1, 2, 3]) {
      assert.strictEqual((await getEnrollment('1317555100' + i)).stage, 'staged');
    }
    // The scan must not have resurrected staged records into the index.
    const idx = await enrollStore.get('index', { type: 'json' });
    assert.strictEqual(Object.keys(idx.enrollments || {}).length, 0);
  });
  await check('no conversation thread was created for staged records', async () => {
    assert.strictEqual((await convStore.list()).blobs.length, 0);
  });

  console.log('idempotency');
  freshWorld();
  const payload = JSON.parse(fs.readFileSync(PAYLOAD_JSON, 'utf8'));
  await check('full 338 payload stages, re-run stages 0 and changes nothing', async () => {
    const first = await stageViaApi(payload.contacts);
    assert.strictEqual(first.res.statusCode, 200, first.res.body);
    assert.strictEqual(first.body.staged, 338);
    assert.strictEqual(first.body.alreadyPresent, 0);
    assert.strictEqual(first.body.skipped, 0);
    const before = {};
    for (const k of (await enrollStore.list()).blobs.map((b) => b.key)) {
      before[k] = await enrollStore.get(k);
    }
    const second = await stageViaApi(payload.contacts);
    assert.strictEqual(second.body.staged, 0);
    assert.strictEqual(second.body.alreadyPresent, 338);
    assert.strictEqual(second.body.skipped, 0);
    assert.ok(second.body.results.every((r) => r.reason === 'already-present' && r.stage === 'staged'));
    for (const k of Object.keys(before)) {
      if (k === 'index') continue; // updatedAt legitimately refreshes on each batch write; entries compared below
      assert.strictEqual(await enrollStore.get(k), before[k], 'record ' + k + ' changed on re-stage');
    }
    assert.deepStrictEqual(
      JSON.parse(await enrollStore.get('index')).enrollments,
      JSON.parse(before.index).enrollments,
      'index entries changed on re-stage'
    );
    const counts = JSON.parse((await stageApi.handler({
      httpMethod: 'GET', headers: authHeaders, queryStringParameters: { action: 'counts' },
    })).body);
    assert.strictEqual(counts.byMarket.indianapolis.staged, 338);
    assert.strictEqual(counts.total, 338);
  });
  await check('tick after the full stage still sends nothing', async () => {
    const s = await engine.tick(MON_NOON_ET);
    assert.strictEqual(sendCalls.length, 0);
    assert.strictEqual(s.results.find((r) => r.market === 'indianapolis').action, 'idle');
  });

  console.log('negative controls');
  freshWorld();
  await check('invalid phone is skipped, not staged', async () => {
    const { body } = await stageViaApi([stageContact(1, { phone: '123' }), stageContact(2)]);
    assert.strictEqual(body.staged, 1);
    assert.strictEqual(body.skipped, 1);
    assert.strictEqual(body.results[0].ok, false);
    assert.strictEqual(await getEnrollment('13175551001'), null);
  });
  await check('staging NEVER touches an already-queued record', async () => {
    await engine.enroll({
      phone: '3175551003', name: 'Queued Seller', firstName: 'Queued',
      address1: '103 Test St', city: 'Indianapolis', market: 'indianapolis',
      tags: ['indianapolis sms', 'lead - sms'],
    });
    assert.strictEqual((await getEnrollment('13175551003')).stage, 'queued');
    const { body } = await stageViaApi([stageContact(3, { name: 'Should Not Win' })]);
    assert.strictEqual(body.staged, 0);
    assert.strictEqual(body.alreadyPresent, 1);
    assert.strictEqual(body.results[0].stage, 'queued');
    const rec = await getEnrollment('13175551003');
    assert.strictEqual(rec.stage, 'queued');
    assert.strictEqual(rec.name, 'Queued Seller');
    assert.ok(['A', 'B', 'C', 'D', 'E'].includes(rec.path), 'queued path lost: ' + rec.path);
  });
  await check('DNC-sealed input stages sealed (dnc tag + dnd)', async () => {
    const { body } = await stageViaApi([stageContact(4, { dnd: true, tags: ['dnc'] })]);
    assert.strictEqual(body.staged, 1);
    const rec = await getEnrollment('13175551004');
    assert.strictEqual(rec.stage, 'staged');
    assert.strictEqual(rec.dnd, true);
    assert.ok(rec.tags.includes('dnc'));
  });

  console.log('defense in depth');
  freshWorld();
  await check('layer 2: staged record flipped to queued (tags unchanged) dies at the active-lead gate, no send', async () => {
    await stageViaApi([stageContact(5)]);
    const rec = await getEnrollment('13175551005');
    rec.stage = 'queued'; // simulate a bug / bad write flipping the stage
    await enrollStore.set(rec.key, JSON.stringify(rec));
    const idx = await enrollStore.get('index', { type: 'json' });
    idx.enrollments[rec.key] = { market: 'indianapolis', stage: 'queued' };
    await enrollStore.set('index', JSON.stringify(idx));
    const s = await engine.tick(MON_NOON_ET);
    assert.strictEqual(sendCalls.length, 0);
    assert.strictEqual(s.results.find((r) => r.market === 'indianapolis').action, 'ended-inactive');
    assert.strictEqual((await getEnrollment('13175551005')).stage, 'ended-inactive');
  });
  await check('layer 3: a REAL queued Indy record fails closed — no API key, stays queued, nothing appended', async () => {
    // Dec 1, 2026: the Indianapolis pool was filled with the five
    // 317s (Order 7af2799e), so the empty-pool premise is gone —
    // the fail-closed trigger here is the missing API key.
    freshWorld();
    delete process.env.TELNYX_API_KEY;
    engine._test.setSendSms(null); // real lib.sendSms: throws with no key / empty pool
    await engine.enroll({
      phone: '3175551006', name: 'Queued Seller', firstName: 'Queued',
      address1: '106 Test St', city: 'Indianapolis', market: 'indianapolis',
      tags: ['indianapolis sms', 'lead - sms'],
    });
    const s = await engine.tick(MON_NOON_ET);
    assert.strictEqual(s.results.find((r) => r.market === 'indianapolis').action, 'send-error');
    const rec = await getEnrollment('13175551006');
    assert.strictEqual(rec.stage, 'queued');
    assert.ok(rec.lastError && /TELNYX_API_KEY|No sender numbers/.test(rec.lastError), 'unexpected lastError: ' + rec.lastError);
    assert.strictEqual((await convStore.list()).blobs.length, 0, 'a message was appended despite the failed send');
  });
  await check('indianapolis config entry matches what the engine expects', async () => {
    const w = cfg.getWorkflow('indianapolis');
    assert.strictEqual(w.tag, 'indianapolis sms');
    assert.strictEqual(w.opportunitySource, 'Indianapolis SMS');
    assert.strictEqual(w.telnyxMarket, 'indianapolis');
    assert.strictEqual(cfg.workflowByTag('indianapolis sms').id, 'indianapolis');
  });

  delete process.env.GATE_SECRET;
  engine._test.reset();
  wfStoreModule._test.setStoreFactory(null);
  stageApi._test.setStoreFactory(null);
  console.log('cc-stage-test: ' + passed + ' passed');
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
