// Tests for the Phase 3 workflow engine + tick endpoint + enroll API.
// Run: node ~/workspace/standalone-build/tests/cc-engine-test.js
// Covers: path assignment distribution, trigger-tag enrollment rule,
// send-window open/closed (America/New_York), active-lead gate,
// bad-number guard, dnc seal, happy-path verbatim first text, 1/min
// drip, 300/day cap, fail-closed sends, tick-secret fail-closed,
// enroll API auth + batch behavior.
'use strict';

const assert = require('assert');
const path = require('path');
const crypto = require('crypto');

const FN = path.join(__dirname, '..', '..', 'dashboard-src', 'netlify', 'functions');
const engine = require(path.join(FN, 'cc-workflow-engine.js'));
const tickFn = require(path.join(FN, 'cc-workflow-tick.js'));
const enrollApi = require(path.join(FN, 'cc-enroll-api.js'));
const cfg = require(path.join(FN, 'cc-workflows-config.js'));
const wfStoreModule = require(path.join(FN, 'cc-workflows-store.js'));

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

// In-memory Blobs stub matching the get/set/list surface the functions use.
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

// A store whose index reads lag writes (the production Netlify Blobs
// hazard): get('index') keeps returning the snapshot pinned before the
// batch, while set() applies. Real record reads/writes are unaffected.
function staleIndexStore() {
  const base = memStore();
  let pinned = false;
  let snapshot;
  return {
    async get(key, opts) {
      if (key === 'index' && pinned) {
        if (snapshot == null) return null;
        return opts && opts.type === 'json' ? JSON.parse(snapshot) : snapshot;
      }
      return base.get(key, opts);
    },
    async set(key, value) {
      return base.set(key, value);
    },
    async list() {
      return { blobs: [...base._data.keys()].map((k) => ({ key: k })) };
    },
    _data: base._data,
    pinIndex() {
      pinned = true;
      snapshot = base._data.get('index');
    },
    unpinIndex() {
      pinned = false;
      snapshot = undefined;
    },
  };
}

// Nov 2026: EST (UTC-5). Nov 16 2026 is a Monday; Nov 14 a Saturday;
// Nov 15 a Sunday.
const MON_NOON_ET = Date.UTC(2026, 10, 16, 17, 0, 0); // Mon 12:00 ET — window open
const MON_9AM_ET = Date.UTC(2026, 10, 16, 14, 0, 0); // Mon 09:00 ET — before window
const SAT_NOON_ET = Date.UTC(2026, 10, 14, 17, 0, 0); // Sat 12:00 ET — window open
const SUN_NOON_ET = Date.UTC(2026, 10, 15, 17, 0, 0); // Sun 12:00 ET — no sends Sundays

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
  // The engine resolves workflows through cc-workflows-store, whose
  // makeStore throws in this VM (@netlify/blobs is not installed) —
  // stub it with an empty in-memory doc so loadEffective returns the
  // static seeds, exactly as production does with no builder edits.
  wfStoreModule._test.setStoreFactory(() => wfStore);
  engine._test.setSendSms(
    sendImpl ||
      (async (o) => {
        sendCalls.push(o);
        return { id: 'msg-' + sendCalls.length, from: '+13170000001', to: o.to, body: o.body };
      })
  );
}
function contact(i, extra) {
  return Object.assign(
    {
      phone: '317555' + String(1000 + i),
      name: 'Sam Seller',
      firstName: 'Sam',
      address1: '123 Main St',
      city: 'Indianapolis',
      market: 'indianapolis',
      tags: ['indianapolis sms', 'lead - sms'],
    },
    extra || {}
  );
}
async function getEnrollment(key) {
  return enrollStore.get(key, { type: 'json' });
}

(async () => {
  console.log('enrollment + path assignment');
  freshWorld();
  engine._test.setRandom(() => Math.random());
  await check('500 enrollments reach all 5 paths, roughly 20% each', async () => {
    const counts = { A: 0, B: 0, C: 0, D: 0, E: 0 };
    for (let i = 0; i < 500; i++) {
      const r = await engine.enroll(contact(i));
      assert.strictEqual(r.ok, true);
      counts[r.enrollment.path] += 1;
      assert.strictEqual(r.enrollment.stage, 'queued');
    }
    for (const p of ['A', 'B', 'C', 'D', 'E']) {
      assert.ok(counts[p] >= 60 && counts[p] <= 140, 'path ' + p + ' count ' + counts[p] + ' out of sanity range');
    }
  });
  await check('enroll without the trigger tag is refused', async () => {
    const r = await engine.enroll(contact(900, { tags: ['lead - sms'] }));
    assert.strictEqual(r.ok, false);
    assert.ok(/trigger tag/.test(r.reason));
  });
  await check('enroll with an invalid phone is refused', async () => {
    const r = await engine.enroll(contact(901, { phone: '123' }));
    assert.strictEqual(r.ok, false);
  });
  await check('market resolves from the tag alone (cleveland = "oh sms")', async () => {
    const r = await engine.enroll({
      phone: '2165551234', name: 'Pat', address1: '9 Elm St', city: 'Cleveland',
      tags: ['oh sms', 'lead - ppl'],
    });
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.enrollment.market, 'cleveland');
  });

  // Contact facts (Nov 28, 2026): enroll() must persist email/state/zip
  // on the record — the Contacts page reads them from here, and the
  // Email column read "—" throughout because they were never stored.
  await check('fresh enroll persists email/state/postalCode on the record', async () => {
    const r = await engine.enroll(contact(910, {
      email: 'sam@example.com', state: 'IN', postalCode: '46201',
    }));
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.enrollment.email, 'sam@example.com');
    assert.strictEqual(r.enrollment.state, 'IN');
    assert.strictEqual(r.enrollment.postalCode, '46201');
    const stored = await getEnrollment('13175551910');
    assert.strictEqual(stored.email, 'sam@example.com');
    assert.strictEqual(stored.state, 'IN');
    assert.strictEqual(stored.postalCode, '46201');
  });
  await check('zip alias lands as postalCode; blank facts are not stored', async () => {
    const r = await engine.enroll(contact(911, { zip: '46202' }));
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.enrollment.postalCode, '46202');
    assert.strictEqual(r.enrollment.email, undefined);
    assert.strictEqual(r.enrollment.state, undefined);
  });
  await check('re-enroll merges new facts; blank incoming keeps existing', async () => {
    const r1 = await engine.enroll(contact(912, {
      email: 'first@example.com', state: 'IN', postalCode: '46203',
    }));
    assert.strictEqual(r1.ok, true);
    const r2 = await engine.enroll(contact(912, { email: 'second@example.com' }));
    assert.strictEqual(r2.ok, true);
    assert.strictEqual(r2.merged, true);
    assert.strictEqual(r2.enrollment.email, 'second@example.com');
    assert.strictEqual(r2.enrollment.state, 'IN');
    assert.strictEqual(r2.enrollment.postalCode, '46203');
    const r3 = await engine.enroll(contact(912, {}));
    assert.strictEqual(r3.enrollment.email, 'second@example.com');
  });
  await check('terminal re-enroll carries forward facts when new contact lacks them', async () => {
    const r1 = await engine.enroll(contact(913, {
      email: 'kept@example.com', state: 'OH', postalCode: '44101',
    }));
    assert.strictEqual(r1.ok, true);
    const stored = await getEnrollment('13175551913');
    stored.stage = 'done'; // terminal, no sentAt: fresh record, facts carried forward
    await enrollStore.set(stored.key, JSON.stringify(stored));
    const r2 = await engine.enroll(contact(913, {}));
    assert.strictEqual(r2.ok, true);
    assert.strictEqual(r2.enrollment.email, 'kept@example.com');
    assert.strictEqual(r2.enrollment.state, 'OH');
    assert.strictEqual(r2.enrollment.postalCode, '44101');
  });

  console.log('send window');
  freshWorld();
  await engine.enroll(contact(1));
  await check('Sunday noon ET: window closed, no sends, still queued', async () => {
    const s = await engine.tick(SUN_NOON_ET);
    assert.strictEqual(sendCalls.length, 0);
    assert.ok(s.results.every((r) => r.action === 'window-closed'));
    const rec = await getEnrollment('13175551001');
    assert.strictEqual(rec.stage, 'queued');
  });
  await check('Monday 9 AM ET (before 11): window closed, no sends', async () => {
    const s = await engine.tick(MON_9AM_ET);
    assert.strictEqual(sendCalls.length, 0);
    assert.ok(s.results.every((r) => r.action === 'window-closed'));
  });
  await check('Saturday noon ET: window open (Mon–Sat rule)', async () => {
    const s = await engine.tick(SAT_NOON_ET);
    assert.strictEqual(sendCalls.length, 1);
    assert.strictEqual(s.results.find((r) => r.market === 'indianapolis').action, 'sent');
  });

  console.log('gate / guard / dnc');
  freshWorld();
  await check('gate fail (no lead tags) -> ended-inactive, zero sends', async () => {
    await engine.enroll(contact(2, { tags: ['indianapolis sms'] }));
    const s = await engine.tick(MON_NOON_ET);
    assert.strictEqual(sendCalls.length, 0);
    assert.strictEqual(s.results.find((r) => r.market === 'indianapolis').action, 'ended-inactive');
    assert.strictEqual((await getEnrollment('13175551002')).stage, 'ended-inactive');
  });
  freshWorld();
  await check('bad-number-only contact passes the gate, guard ends it (HL quirk), zero sends', async () => {
    await engine.enroll(contact(3, { tags: ['indianapolis sms', 'bad-number'] }));
    const s = await engine.tick(MON_NOON_ET);
    assert.strictEqual(sendCalls.length, 0);
    assert.strictEqual(s.results.find((r) => r.market === 'indianapolis').action, 'ended-bad-number');
    assert.strictEqual((await getEnrollment('13175551003')).stage, 'ended-bad-number');
  });
  freshWorld();
  await check('dnc tag -> ended-dnc, zero sends', async () => {
    await engine.enroll(contact(4, { tags: ['indianapolis sms', 'lead - sms', 'dnc'] }));
    const s = await engine.tick(MON_NOON_ET);
    assert.strictEqual(sendCalls.length, 0);
    assert.strictEqual(s.results.find((r) => r.market === 'indianapolis').action, 'ended-dnc');
    assert.strictEqual((await getEnrollment('13175551004')).stage, 'ended-dnc');
  });

  console.log('happy path + drip + cap');
  freshWorld();
  engine._test.setRandom(() => 0); // always path A
  await check('exactly one send, verbatim path A body, enrollment sent, thread appended', async () => {
    await engine.enroll(contact(5));
    const s = await engine.tick(MON_NOON_ET);
    assert.strictEqual(sendCalls.length, 1);
    assert.strictEqual(sendCalls[0].market, 'indianapolis');
    assert.strictEqual(
      sendCalls[0].body,
      "Hi Sam, Alex with Direct Property Buyers. I came across 123 Main St and wanted to see if you'd be open to a quick chat about it. Reply OUT to opt out."
    );
    const r = s.results.find((x) => x.market === 'indianapolis');
    assert.strictEqual(r.action, 'sent');
    assert.strictEqual(r.sentToday, 1);
    const rec = await getEnrollment('13175551005');
    assert.strictEqual(rec.stage, 'sent');
    assert.strictEqual(rec.sentAt, MON_NOON_ET);
    const thread = await convStore.get('13175551005', { type: 'json' });
    assert.strictEqual(thread.messages.length, 1);
    assert.strictEqual(thread.messages[0].dir, 'out');
    // Dec 1, 2026 (status truth): a Telnyx-accepted send is stored
    // 'sent' — 'queued' here made the thread show "Queued" for a
    // text that already went out.
    assert.strictEqual(thread.messages[0].status, 'sent');
    assert.strictEqual(thread.messages[0].id, 'msg-1');
    assert.strictEqual(thread.messages[0].body, sendCalls[0].body);
    assert.strictEqual(thread.market, 'indianapolis');
    const idx = await convStore.get('index', { type: 'json' });
    assert.ok(idx.threads['13175551005']);
  });
  // Dec 1, 2026 (per-send buzz, Conversations parity): the patch test
  // cc-engine-outbound-push-test.js is retired — its patch is applied
  // to the live engine, so its applier fails by design. Its
  // engine-side assertions live here, via the test hook
  // (setNotifyOutboundSend); push-module delivery itself is covered
  // by cc-push-test.js.
  await check('landed send notifies once (outbound-send call-site)', async () => {
    freshWorld();
    engine._test.setRandom(() => 0); // always path A
    const calls = [];
    engine._test.setNotifyOutboundSend(async (payload) => { calls.push(payload); });
    await engine.enroll(contact(5));
    const s = await engine.tick(MON_NOON_ET);
    assert.strictEqual(s.results.find((r) => r.market === 'indianapolis').action, 'sent');
    assert.strictEqual(calls.length, 1, 'one notify call per landed send, got ' + calls.length);
    assert.strictEqual(calls[0].phone, sendCalls[0].to);
    assert.strictEqual(calls[0].name, 'Sam Seller');
    assert.strictEqual(calls[0].messageId, 'msg-1');
    assert.strictEqual(calls[0].market, 'indianapolis');
    assert.ok(String(calls[0].preview || '').startsWith('Hi Sam, Alex with Direct Property Buyers.'), 'preview: ' + calls[0].preview);
    engine._test.setNotifyOutboundSend(null);
  });
  await check('no-send tick stays silent (notifier never called)', async () => {
    freshWorld();
    const calls = [];
    engine._test.setNotifyOutboundSend(async (payload) => { calls.push(payload); });
    await engine.enroll(contact(6));
    await engine.tick(SUN_NOON_ET);
    assert.strictEqual(calls.length, 0, 'no buzz without a send');
    engine._test.setNotifyOutboundSend(null);
  });
  await check('failing notifier never un-sends a landed text', async () => {
    freshWorld();
    engine._test.setRandom(() => 0); // always path A
    engine._test.setNotifyOutboundSend(async () => { throw new Error('push down'); });
    await engine.enroll(contact(7));
    const s = await engine.tick(MON_NOON_ET);
    assert.strictEqual(s.results.find((r) => r.market === 'indianapolis').action, 'sent', 'send still lands when push throws');
    assert.strictEqual((await getEnrollment('13175551007')).stage, 'sent');
    engine._test.setNotifyOutboundSend(null);
  });
  freshWorld();
  engine._test.setRandom(() => 0.999); // always path E
  await check('path E renders the verbatim E body', async () => {
    await engine.enroll(contact(6));
    await engine.tick(MON_NOON_ET);
    assert.strictEqual(
      sendCalls[0].body,
      'Sam, 123 Main St came across my desk — it fits what we\'re working on in your area. Open to a quick chat about it? Reply OUT to opt out.'
    );
    assert.strictEqual(sendCalls[0].body, cfg.renderFirstText('indianapolis', 'E', { firstName: 'Sam', address1: '123 Main St', city: 'Indianapolis' }));
  });
  freshWorld();
  await check('tick self-heals a lost index: records queued, index empty -> sends one and repairs', async () => {
    await engine.enroll(contact(40));
    await engine.enroll(contact(41));
    await engine.enroll(contact(42));
    await enrollStore.set('index', JSON.stringify({ updatedAt: 0, enrollments: {} }));
    const s = await engine.tick(MON_NOON_ET);
    assert.strictEqual(sendCalls.length, 1);
    assert.strictEqual(s.results.find((r) => r.market === 'indianapolis').action, 'sent');
    assert.strictEqual(s.results.find((r) => r.market === 'indianapolis').repairedIndex, 3);
    const idx = await enrollStore.get('index', { type: 'json' });
    assert.strictEqual(Object.values(idx.enrollments).filter((e) => e.stage === 'queued').length, 2);
    assert.strictEqual(Object.values(idx.enrollments).filter((e) => e.stage === 'sent').length, 1);
  });
  freshWorld();
  engine._test.setRandom(() => 0);
  await check('tick scan never resurrects an already-texted record', async () => {
    await engine.enroll(contact(51));
    await engine.tick(MON_NOON_ET);
    assert.strictEqual(sendCalls.length, 1);
    const rec0 = await getEnrollment('13175551051');
    rec0.stage = 'queued'; // corrupt state: index says queued, sentAt still set
    await enrollStore.set('13175551051', JSON.stringify(rec0));
    await enrollStore.set('index', JSON.stringify({ updatedAt: 0, enrollments: {} }));
    const s = await engine.tick(MON_NOON_ET);
    assert.strictEqual(sendCalls.length, 1, 'no second first text');
    assert.strictEqual(s.results.find((r) => r.market === 'indianapolis').action, 'ended-already-texted');
    assert.strictEqual((await getEnrollment('13175551051')).stage, 'ended-already-texted');
  });
  freshWorld();
  engine._test.setRandom(() => 0);
  await check('tick keeps a repaired index through the send: next tick sends without rescanning', async () => {
    // v2 regression: v1's send-path save re-read the index (stale) and
    // clobbered the repair — live sends ran one per throttle window
    // (12:33, 12:44, 12:54) instead of one per minute.
    const stale = staleIndexStore();
    enrollStore = stale;
    convStore = memStore();
    wfStore = memStore();
    sendCalls = [];
    engine._test.reset();
    engine._test.setStores({ enrollments: stale, conversations: convStore });
    wfStoreModule._test.setStoreFactory(() => wfStore);
    engine._test.setSendSms(async (o) => {
      sendCalls.push(o);
      return { id: 'msg-' + sendCalls.length, from: '+12525387760', to: o.to, body: o.body };
    });
    const nc = (i) => ({
      phone: '252555' + String(2000 + i),
      name: 'Test Seller',
      firstName: 'Test',
      address1: (200 + i) + ' Test St',
      city: 'Greenville',
      market: 'carolina',
      tags: ['carolina sms', 'code violation', 'lead - sms'],
    });
    await engine.enroll(nc(0));
    await engine.enroll(nc(1));
    await engine.enroll(nc(2));
    await stale.set('index', JSON.stringify({ updatedAt: 0, enrollments: {} }));
    stale.pinIndex(); // index reads now lag (see the wiped index)
    const t1 = await engine.tick(MON_NOON_ET);
    assert.strictEqual(sendCalls.length, 1);
    assert.strictEqual(t1.results.find((r) => r.market === 'carolina').action, 'sent');
    assert.strictEqual(t1.results.find((r) => r.market === 'carolina').repairedIndex, 3);
    stale.unpinIndex(); // replication catches up: index reads are fresh again
    const t2 = await engine.tick(MON_NOON_ET + 60 * 1000);
    assert.strictEqual(sendCalls.length, 2, 'second tick should send from the repaired index without rescanning');
    assert.strictEqual(t2.results.find((r) => r.market === 'carolina').action, 'sent');
    assert.strictEqual(t2.results.find((r) => r.market === 'carolina').repairedIndex, undefined);
  });
  freshWorld();
  engine._test.setRandom(() => 0);
  await check('tick moves past a stale already-texted top candidate and sends the next in the same tick', async () => {
    // v3: a stale index/record read can hand the tick a candidate the
    // prior minute already texted; the lock ends it, but the tick must
    // send the next queued lead in the same minute instead of wasting it.
    const nc = (i) => ({
      phone: '252555' + String(2000 + i),
      name: 'Test Seller',
      firstName: 'Test',
      address1: (200 + i) + ' Test St',
      city: 'Greenville',
      market: 'carolina',
      tags: ['carolina sms', 'code violation', 'lead - sms'],
    });
    await engine.enroll(nc(0));
    await engine.enroll(nc(1));
    await engine.enroll(nc(2));
    // Contact 0 was already texted (thread holds the outbound), but
    // the index + record still say queued — the stale-read state live
    // at 1:08 / 1:14 PM.
    await convStore.set('12525552000', JSON.stringify({
      messages: [{ id: 'msg-prior', dir: 'out', body: 'Hi Test', at: MON_NOON_ET - 60000, from: '+12525387760', to: '+12525552000' }],
    }));
    const t = await engine.tick(MON_NOON_ET);
    assert.strictEqual(sendCalls.length, 1, 'should send the next lead in the same tick');
    assert.strictEqual(sendCalls[0].to, '+12525552001');
    const res = t.results.find((r) => r.market === 'carolina');
    assert.strictEqual(res.action, 'sent');
    assert.strictEqual(res.key, '12525552001');
    const firstRec = JSON.parse(await enrollStore.get('12525552000'));
    assert.strictEqual(firstRec.stage, 'ended-already-texted');
    assert.strictEqual(firstRec.sentAt, MON_NOON_ET - 60000);
    assert.strictEqual(firstRec.messageId, 'msg-prior');
  });
  freshWorld();
  await check('1-per-minute drip: 3 queued, one tick sends exactly 1; next tick sends the next', async () => {
    await engine.enroll(contact(7));
    await engine.enroll(contact(8));
    await engine.enroll(contact(9));
    await engine.tick(MON_NOON_ET);
    assert.strictEqual(sendCalls.length, 1);
    await engine.tick(MON_NOON_ET);
    assert.strictEqual(sendCalls.length, 2);
    const c = await engine.counts();
    assert.strictEqual(c.byMarket.indianapolis.sent, 2);
    assert.strictEqual(c.byMarket.indianapolis.queued, 1);
  });
  freshWorld();
  await check('daily cap 300 respected: counter at 300 -> no send', async () => {
    await engine.enroll(contact(10));
    const key = engine._test.counterKey(MON_NOON_ET);
    await enrollStore.set(key, JSON.stringify({ date: '2026-11-16', markets: { indianapolis: 300 } }));
    const s = await engine.tick(MON_NOON_ET);
    assert.strictEqual(sendCalls.length, 0);
    assert.strictEqual(s.results.find((r) => r.market === 'indianapolis').action, 'cap-reached');
    assert.strictEqual((await getEnrollment('13175551010')).stage, 'queued');
  });

  console.log('fail-closed sends');
  freshWorld(async () => {
    throw new Error('No sender numbers configured for market "indianapolis" yet (numbers not purchased).');
  });
  await check('telnyx throw -> enrollment stays queued, error recorded, nothing appended', async () => {
    await engine.enroll(contact(11));
    const s = await engine.tick(MON_NOON_ET);
    const r = s.results.find((x) => x.market === 'indianapolis');
    assert.strictEqual(r.action, 'send-error');
    assert.ok(/No sender numbers/.test(r.error));
    const rec = await getEnrollment('13175551011');
    assert.strictEqual(rec.stage, 'queued');
    assert.ok(/No sender numbers/.test(rec.lastError));
    assert.strictEqual(rec.sentAt, null);
    const thread = await convStore.get('13175551011', { type: 'json' });
    assert.strictEqual(thread, null);
  });

  console.log('tick endpoint secret');
  tickFn._test.setEngine({ tick: async () => ({ at: 1, results: [] }) });
  await check('CC_TICK_SECRET unset -> 503 (fail closed)', async () => {
    delete process.env.CC_TICK_SECRET;
    const res = await tickFn.handler({ httpMethod: 'POST', headers: {} });
    assert.strictEqual(res.statusCode, 503);
  });
  await check('wrong or missing secret -> 401', async () => {
    process.env.CC_TICK_SECRET = 's3cret';
    assert.strictEqual((await tickFn.handler({ httpMethod: 'POST', headers: {} })).statusCode, 401);
    assert.strictEqual(
      (await tickFn.handler({ httpMethod: 'POST', headers: { 'x-cc-tick-secret': 'nope' } })).statusCode,
      401
    );
  });
  await check('correct secret -> 200 and the tick runs', async () => {
    const res = await tickFn.handler({ httpMethod: 'POST', headers: { 'x-cc-tick-secret': 's3cret' } });
    assert.strictEqual(res.statusCode, 200);
    assert.strictEqual(JSON.parse(res.body).ok, true);
    delete process.env.CC_TICK_SECRET;
  });
  tickFn._test.setEngine(null);

  console.log('enroll API');
  freshWorld();
  process.env.GATE_SECRET = 'test-secret';
  const expiry = String(Math.floor(Date.now() / 1000) + 3600);
  const sig = crypto.createHmac('sha256', 'test-secret').update(expiry).digest('hex');
  const authHeaders = { cookie: 'lm_auth=' + expiry + '.' + sig };
  await check('unauthenticated enroll is rejected', async () => {
    const res = await enrollApi.handler({
      httpMethod: 'POST', headers: {}, body: JSON.stringify({ action: 'enroll', contact: contact(20) }),
    });
    assert.strictEqual(res.statusCode, 401);
  });
  await check('single enroll + batch with one bad contact', async () => {
    let res = await enrollApi.handler({
      httpMethod: 'POST', headers: authHeaders,
      body: JSON.stringify({ action: 'enroll', contact: contact(20) }),
    });
    let body = JSON.parse(res.body);
    assert.strictEqual(res.statusCode, 200);
    assert.strictEqual(body.enrolled, 1);
    res = await enrollApi.handler({
      httpMethod: 'POST', headers: authHeaders,
      body: JSON.stringify({
        action: 'enroll',
        contacts: [contact(21), contact(22, { tags: ['lead - sms'] })],
      }),
    });
    body = JSON.parse(res.body);
    assert.strictEqual(body.enrolled, 1);
    assert.strictEqual(body.skipped, 1);
    assert.strictEqual(body.results[1].ok, false);
  });
  await check('counts reflect the enrollments', async () => {
    const res = await enrollApi.handler({
      httpMethod: 'GET', headers: authHeaders, queryStringParameters: { action: 'counts' },
    });
    const body = JSON.parse(res.body);
    assert.strictEqual(res.statusCode, 200);
    assert.strictEqual(body.total, 2);
    assert.strictEqual(body.byMarket.indianapolis.queued, 2);
  });
  await check('batch enroll survives stale index reads: 50 in, index holds all 50, ticks send', async () => {
    // Production failure, Nov 27 2026: the 50-lead NC batch left only
    // its last enrollee in the index (stale read-modify-write), so the
    // tick idled for 19 minutes with 49 queued records it could not see.
    const stale = staleIndexStore();
    enrollStore = stale;
    convStore = memStore();
    wfStore = memStore();
    sendCalls = [];
    engine._test.reset();
    engine._test.setStores({ enrollments: stale, conversations: convStore });
    wfStoreModule._test.setStoreFactory(() => wfStore);
    engine._test.setSendSms(async (o) => {
      sendCalls.push(o);
      return { id: 'msg-' + sendCalls.length, from: '+12525387760', to: o.to, body: o.body };
    });
    enrollApi._test.setStoreFactory(() => stale);
    stale.pinIndex(); // index reads now lag: they see the pre-batch (empty) index
    const contacts = [];
    for (let i = 0; i < 50; i++) {
      contacts.push({
        phone: '252555' + String(1000 + i),
        name: 'Test Seller ' + i,
        firstName: 'Test',
        address1: (100 + i) + ' Test St',
        city: 'Greenville',
        market: 'carolina',
        tags: ['carolina sms', 'code violation', 'lead - sms'],
      });
    }
    const res = await enrollApi.handler({
      httpMethod: 'POST', headers: authHeaders,
      body: JSON.stringify({ action: 'enroll', contacts }),
    });
    const body = JSON.parse(res.body);
    assert.strictEqual(res.statusCode, 200, res.body);
    assert.strictEqual(body.enrolled, 50, JSON.stringify((body.results || []).slice(0, 3)));
    const idx = JSON.parse(stale._data.get('index'));
    const queued = Object.values(idx.enrollments).filter((e) => e.market === 'carolina' && e.stage === 'queued');
    assert.strictEqual(queued.length, 50, 'index lost entries under stale reads: ' + queued.length + '/50');
    const t1 = await engine.tick(MON_NOON_ET);
    assert.strictEqual(sendCalls.length, 1);
    assert.strictEqual(t1.results.find((r) => r.market === 'carolina').action, 'sent');
    const t2 = await engine.tick(MON_NOON_ET + 11 * 60 * 1000);
    assert.strictEqual(sendCalls.length, 2);
    assert.strictEqual(t2.results.find((r) => r.market === 'carolina').action, 'sent');
    enrollApi._test.setStoreFactory(null);
  });
  console.log('retryFailedSends (spam-filter recovery, Nov 28, 2026)');
  async function setThreadOutboundStatus(key, status) {
    const thread = await convStore.get(key, { type: 'json' });
    for (const m of thread.messages) {
      if (m.dir === 'out') { m.status = status; if (status === 'failed') m.failureReason = 'spam-filter'; }
    }
    await convStore.set(key, JSON.stringify(thread));
  }
  freshWorld();
  engine._test.setRandom(() => 0); // always path A
  await check('retry dry run lists the spam-failed send without writing', async () => {
    await engine.enroll(contact(40));
    await engine.tick(MON_NOON_ET);
    assert.strictEqual(sendCalls.length, 1);
    await setThreadOutboundStatus('13175551040', 'failed');
    const r = await engine.retryFailedSends('indianapolis', {}, { dryRun: true });
    assert.strictEqual(r.dryRun, true);
    assert.strictEqual(r.requeued.length, 1);
    assert.strictEqual(r.requeued[0].phone, '+13175551040');
    const rec = await getEnrollment('13175551040');
    assert.strictEqual(rec.stage, 'sent', 'dry run must not re-queue');
    assert.ok(rec.sentAt != null);
  });
  await check('retry execute re-queues, clears the send audit, and the next tick sends it again', async () => {
    const r = await engine.retryFailedSends('indianapolis', {}, { dryRun: false });
    assert.strictEqual(r.dryRun, false);
    assert.strictEqual(r.requeued.length, 1);
    const rec = await getEnrollment('13175551040');
    assert.strictEqual(rec.stage, 'queued');
    assert.strictEqual(rec.sentAt, null, 'sentAt must be cleared or the lock ends it again');
    assert.strictEqual(rec.messageId, null);
    assert.strictEqual(rec.retryReason, 'delivery-failed');
    const before = sendCalls.length;
    const t = await engine.tick(MON_NOON_ET + 60 * 1000);
    assert.strictEqual(sendCalls.length, before + 1, 're-queued lead sends on the next tick');
    assert.strictEqual(t.results.find((x) => x.market === 'indianapolis').action, 'sent');
    // The retry renders from the CURRENT config — the fixed soft opener.
    assert.ok(sendCalls[sendCalls.length - 1].body.includes("I came across 123 Main St and wanted to see if you'd be open to a quick chat about it."), sendCalls[sendCalls.length - 1].body);
  });
  await check('retry skips delivered, still-queued, inbound, and sealed records', async () => {
    freshWorld();
    engine._test.setRandom(() => 0);
    for (let i = 41; i <= 45; i++) await engine.enroll(contact(i));
    for (let i = 0; i < 5; i++) await engine.tick(MON_NOON_ET + i * 60 * 1000);
    assert.strictEqual(sendCalls.length, 5, 'all five sent before the failure simulation');
    await setThreadOutboundStatus('13175551041', 'delivered'); // landed: never retry
    // 42 stays 'queued': delivery undecided, never retry.
    // 43: failed send, but the seller replied — already talking to us.
    await setThreadOutboundStatus('13175551043', 'failed');
    const t43 = await convStore.get('13175551043', { type: 'json' });
    t43.messages.push({ id: 'in-1', dir: 'in', body: 'Who is this?', status: 'received', at: MON_NOON_ET, from: '+13175551043', to: '+13170000001' });
    await convStore.set('13175551043', JSON.stringify(t43));
    // 44: failed send, then sealed — never text a sealed seller.
    await setThreadOutboundStatus('13175551044', 'failed');
    const rec44 = await getEnrollment('13175551044');
    rec44.tags.push('dnc');
    await enrollStore.set('13175551044', JSON.stringify(rec44));
    // 45: failed send, no inbound, no seal — the only retryable one.
    await setThreadOutboundStatus('13175551045', 'failed');
    const r = await engine.retryFailedSends('indianapolis', {}, { dryRun: true });
    assert.strictEqual(r.requeued.length, 1, JSON.stringify(r));
    assert.strictEqual(r.requeued[0].phone, '+13175551045');
    assert.strictEqual(r.skipped.length, 4, JSON.stringify(r.skipped));
    const reasons = {};
    for (const s of r.skipped) reasons[s.phone] = s.reason;
    assert.strictEqual(reasons['+13175551041'], 'not-all-failed');
    assert.strictEqual(reasons['+13175551042'], 'not-all-failed');
    assert.strictEqual(reasons['+13175551043'], 'has-inbound');
    assert.strictEqual(reasons['+13175551044'], 'sealed');
  });
  await check('enroll API retry-failed: dry run lists, missing market 400s', async () => {
    // Runs in the skip-test world above: 45 is the one retryable record.
    let res = await enrollApi.handler({
      httpMethod: 'POST', headers: authHeaders,
      body: JSON.stringify({ action: 'retry-failed', market: 'indianapolis' }),
    });
    let body = JSON.parse(res.body);
    assert.strictEqual(res.statusCode, 200, res.body);
    assert.strictEqual(body.dryRun, true, 'dry run is the default — an explicit dryRun:false executes');
    assert.strictEqual(body.requeued.length, 1, JSON.stringify(body));
    assert.strictEqual(body.requeued[0].phone, '+13175551045');
    res = await enrollApi.handler({
      httpMethod: 'POST', headers: authHeaders,
      body: JSON.stringify({ action: 'retry-failed' }),
    });
    assert.strictEqual(res.statusCode, 400);
  });
  await check('duplicate-send lock ignores a failed outbound (the seller never got a first text)', async () => {
    freshWorld();
    engine._test.setRandom(() => 0);
    // A manual send the carrier blocked: thread holds a failed
    // outbound, no enrollment record yet.
    await convStore.set('13175551046', JSON.stringify({
      messages: [{ id: 'msg-manual', dir: 'out', body: 'Hi', status: 'failed', failureReason: 'spam', at: MON_NOON_ET - 60000, from: '+13170000001', to: '+13175551046' }],
    }));
    await engine.enroll(contact(46));
    const t = await engine.tick(MON_NOON_ET);
    assert.strictEqual(sendCalls.length, 1, 'a failed prior send must not end the enrollment');
    assert.strictEqual(t.results.find((x) => x.market === 'indianapolis').action, 'sent');
  });
  console.log('cross-tick double-send (send claim + fresh re-check, Nov 28, 2026)');
  freshWorld();
  engine._test.setRandom(() => 0);
  await check('live claim on the top candidate holds the tick — the next lead sends instead', async () => {
    await engine.enroll(contact(60));
    await engine.enroll(contact(61));
    // Another tick stamped this record this very minute and owns its send.
    const rec0 = await getEnrollment('13175551060');
    rec0.sendClaim = { token: 'other-tick', at: MON_NOON_ET };
    await enrollStore.set('13175551060', JSON.stringify(rec0));
    const t = await engine.tick(MON_NOON_ET);
    assert.strictEqual(sendCalls.length, 1, 'exactly one send');
    assert.strictEqual(sendCalls[0].to, '+13175551061', 'the held candidate is skipped, the next lead sends');
    assert.strictEqual(t.results.find((x) => x.market === 'indianapolis').action, 'sent');
    const held = await getEnrollment('13175551060');
    assert.strictEqual(held.stage, 'queued', 'a held record is NOT ended — it stays queued');
    assert.strictEqual(held.sendClaim.token, 'other-tick', 'the rival claim is untouched');
  });
  freshWorld();
  engine._test.setRandom(() => 0);
  await check('stale claim (older than 5 min) is reclaimable and the record sends', async () => {
    await engine.enroll(contact(62));
    const rec0 = await getEnrollment('13175551062');
    rec0.sendClaim = { token: 'crashed-tick', at: MON_NOON_ET - 10 * 60 * 1000 };
    await enrollStore.set('13175551062', JSON.stringify(rec0));
    const t = await engine.tick(MON_NOON_ET);
    assert.strictEqual(sendCalls.length, 1, 'a stale claim must not wedge the record');
    assert.strictEqual(t.results.find((x) => x.market === 'indianapolis').action, 'sent');
    const rec = await getEnrollment('13175551062');
    assert.strictEqual(rec.stage, 'sent');
    assert.ok(!rec.sendClaim, 'the claim is cleared once the send lands');
  });
  freshWorld();
  engine._test.setRandom(() => 0);
  await check('claim lost to a concurrent tick: the loser never sends', async () => {
    await engine.enroll(contact(63));
    // A second tick's claim write lands between this tick's claim
    // stamp and its verify re-read: the store's set() overwrites any
    // sendClaim token with the rival's.
    const base = enrollStore;
    const raceStore = {
      ...base,
      async set(k, v) {
        let val = v;
        if (k === '13175551063') {
          try {
            const parsed = JSON.parse(String(v));
            if (parsed && parsed.sendClaim && parsed.sendClaim.token) {
              parsed.sendClaim = { token: 'foreign-tick', at: parsed.sendClaim.at };
              val = JSON.stringify(parsed);
            }
          } catch (e) { /* leave as-is */ }
        }
        return base.set(k, val);
      },
    };
    engine._test.setStores({ enrollments: raceStore, conversations: convStore });
    const t = await engine.tick(MON_NOON_ET);
    assert.strictEqual(sendCalls.length, 0, 'the losing tick must not send');
    assert.strictEqual(t.results.find((x) => x.market === 'indianapolis').action, 'claim-lost');
    const rec = await getEnrollment('13175551063');
    assert.strictEqual(rec.stage, 'queued', 'the record stays queued for the winning tick');
    assert.strictEqual(rec.sendClaim.token, 'foreign-tick', 'the winning claim survives in the store');
    engine._test.setStores({ enrollments: enrollStore, conversations: convStore });
  });
  freshWorld();
  engine._test.setRandom(() => 0);
  await check('fresh re-read shows the record was sent meanwhile: ended, not re-sent', async () => {
    await engine.enroll(contact(64));
    // The concurrent tick's send lands between this tick's queue load
    // and its pre-send re-read: the first get returns the queued
    // record, every later get returns the sent copy.
    const base = enrollStore;
    let gets = 0;
    const lagStore = {
      ...base,
      async get(k, opts) {
        const v = await base.get(k, opts);
        if (k === '13175551064' && v && ++gets >= 2) {
          return Object.assign({}, v, { stage: 'sent', sentAt: MON_NOON_ET });
        }
        return v;
      },
    };
    engine._test.setStores({ enrollments: lagStore, conversations: convStore });
    const t = await engine.tick(MON_NOON_ET);
    assert.strictEqual(sendCalls.length, 0, 'no second first text');
    assert.strictEqual(t.results.find((x) => x.market === 'indianapolis').action, 'ended-already-texted');
    const rec = await getEnrollment('13175551064');
    assert.strictEqual(rec.stage, 'ended-already-texted');
    engine._test.setStores({ enrollments: enrollStore, conversations: convStore });
  });
  await check('Telnyx accept with no message id: stays queued, error recorded, nothing appended, no counter bump', async () => {
    freshWorld(async (o) => {
      sendCalls.push(o);
      return { id: null, from: '+13170000001', to: o.to, body: o.body }; // 200, no id
    });
    engine._test.setRandom(() => 0);
    await engine.enroll(contact(65));
    const t = await engine.tick(MON_NOON_ET);
    assert.strictEqual(t.results.find((x) => x.market === 'indianapolis').action, 'send-error');
    assert.match(t.results.find((x) => x.market === 'indianapolis').error, /no message id/);
    const rec = await getEnrollment('13175551065');
    assert.strictEqual(rec.stage, 'queued', 'never marked sent without an id to track');
    assert.strictEqual(rec.sentAt, null);
    assert.match(rec.lastError, /no message id/);
    assert.strictEqual(await convStore.get('13175551065', { type: 'json' }), null, 'no thread message for an untrackable send');
    assert.strictEqual(await enrollStore.get(engine._test.counterKey(MON_NOON_ET), { type: 'json' }), null, 'the daily counter must not move');
  });
  await check('poisoned stored B resolves to the clean seed; the candidate sends clean text', async () => {
    freshWorld();
    // A builder-stored override reintroduces the old trigger phrasing
    // on path A only. The resolver (cc-workflows-store.js, fix round 2)
    // falls back to the clean seed for any stored path that trips the
    // spam scan, so the poisoned body never reaches the engine: the
    // candidate sends with the clean seed text instead of being blocked.
    // The engine's send-site template-blocked guard remains as the last
    // line of defense for anything that still slips through.
    await wfStore.set('definitions', JSON.stringify({
      updatedAt: Date.now(),
      workflows: {
        indianapolis: {
          firstTexts: { A: "Hi {{first_name}}, let's talk numbers about {{address1}}" },
        },
      },
    }));
    let rvs = [0, 0.4]; // path A (poisoned in storage, clean seed at resolve), then path C (clean)
    engine._test.setRandom(() => (rvs.length ? rvs.shift() : 0.4));
    await engine.enroll(contact(66));
    await engine.enroll(contact(67));
    const t = await engine.tick(MON_NOON_ET);
    assert.strictEqual(sendCalls.length, 1, 'one send per market per tick');
    assert.strictEqual(sendCalls[0].to, '+13175551066', 'the poisoned-path candidate sends first, with the clean seed text');
    assert.ok(!/talk numbers/i.test(sendCalls[0].body), 'the sent body must be the clean seed, not the stored poison: ' + sendCalls[0].body);
    assert.strictEqual(t.results.find((x) => x.market === 'indianapolis').action, 'sent');
    const first = await getEnrollment('13175551066');
    assert.strictEqual(first.stage, 'sent', 'the poisoned-path record sends with the clean seed text');
    assert.ok(!first.lastError || !/template blocked/i.test(first.lastError), 'no template-blocked error once the resolver cleans');
    const second = await getEnrollment('13175551067');
    assert.strictEqual(second.stage, 'queued', 'second candidate waits for the next tick (1 send/market/tick)');
  });
  await check('retryFailedSends recovers index orphans: sent records the index lost still re-queue', async () => {
    freshWorld();
    engine._test.setRandom(() => 0);
    await engine.enroll(contact(70));
    await engine.enroll(contact(71));
    await engine.tick(MON_NOON_ET);
    await engine.tick(MON_NOON_ET + 60 * 1000);
    assert.strictEqual(sendCalls.length, 2, 'both sent before the failure simulation');
    await setThreadOutboundStatus('13175551070', 'failed');
    await setThreadOutboundStatus('13175551071', 'failed');
    // The index loses both 'sent' entries while the records survive.
    await enrollStore.set('index', JSON.stringify({ updatedAt: 0, enrollments: {} }));
    const dry = await engine.retryFailedSends('indianapolis', {}, { dryRun: true });
    assert.strictEqual(dry.requeued.length, 2, 'the scan must find both orphans: ' + JSON.stringify(dry));
    assert.strictEqual(dry.indexRecovered, 2);
    assert.ok(dry.requeued.every((r) => r.indexRecovered === true));
    const exec = await engine.retryFailedSends('indianapolis', {}, { dryRun: false });
    assert.strictEqual(exec.requeued.length, 2);
    assert.strictEqual((await getEnrollment('13175551070')).stage, 'queued');
    assert.strictEqual((await getEnrollment('13175551071')).stage, 'queued');
    const idx = await enrollStore.get('index', { type: 'json' });
    assert.ok(idx.enrollments['13175551070'] && idx.enrollments['13175551071'], 're-queued orphans are index entries again');
  });
  console.log('create opportunity (Lead / New Lead) + legalDescription carry-through');
  function fakeOppHl(behavior) {
    const b = behavior || {};
    const calls = [];
    const fn = async (cfg, p, opts) => {
      const method = (opts && opts.method) || 'GET';
      calls.push({ path: p, method, body: (opts && opts.body) || null, version: (opts && opts.version) || null });
      if (p.startsWith('/contacts/lookup')) {
        if (b.lookupThrows) throw new Error('HL 404: contact not found');
        return { contact: { id: b.lookupId || 'hl-contact-1' } };
      }
      if (p.startsWith('/opportunities/pipelines')) {
        return { pipelines: [{ id: 'pipe-1', name: 'Lead', stages: [{ id: 'stage-new', name: 'New Lead' }, { id: 'stage-appt', name: 'Appointment Set' }] }] };
      }
      if (p.startsWith('/opportunities/search')) {
        return { opportunities: b.searchOpps || [] };
      }
      if (p === '/opportunities/' && method === 'POST') {
        if (b.createThrows) throw new Error(b.createThrows);
        return { id: b.createId || 'opp-1' };
      }
      throw new Error('unexpected HL call: ' + method + ' ' + p);
    };
    fn.calls = calls;
    return fn;
  }
  function setOppEnv() {
    process.env.HL_API_TOKEN = 'test-token';
    process.env.HL_LOCATION_ID = 'loc-1';
    delete process.env.HL_LEAD_PIPELINE_ID; delete process.env.HL_LEAD_NEW_LEAD_STAGE_ID;
  }
  function clearOppEnv() {
    delete process.env.HL_API_TOKEN; delete process.env.HL_LOCATION_ID;
    engine._test.setHlFetch(null);
  }
  await check('enroll creates a Lead / New Lead opportunity in HL (lookup -> pipelines -> search -> create)', async () => {
    freshWorld();
    setOppEnv();
    const hl = fakeOppHl({});
    engine._test.setHlFetch(hl);
    const r = await engine.enroll(contact(30));
    assert.strictEqual(r.ok, true, JSON.stringify(r));
    assert.strictEqual(r.enrollment.hlOpportunityId, 'opp-1');
    const lookup = hl.calls.find((c) => c.path.startsWith('/contacts/lookup'));
    assert.ok(lookup, 'contact resolved by phone first');
    assert.ok(lookup.path.includes('phone=%2B13175551030'), 'lookup by E.164 phone: ' + lookup.path);
    assert.strictEqual(lookup.version, '2021-07-28', 'contacts ride 2021-07-28');
    const pipes = hl.calls.find((c) => c.path.startsWith('/opportunities/pipelines'));
    assert.ok(pipes, 'pipeline/stage resolved');
    const search = hl.calls.find((c) => c.path.startsWith('/opportunities/search'));
    assert.ok(search, 'dedupe search ran');
    assert.ok(/location_id=loc-1/.test(search.path) && /contact_id=hl-contact-1/.test(search.path) && /pipeline_id=pipe-1/.test(search.path), 'search uses snake_case ids: ' + search.path);
    assert.ok(hl.calls.indexOf(lookup) < hl.calls.indexOf(search), 'lookup before search');
    const create = hl.calls.find((c) => c.path === '/opportunities/' && c.method === 'POST');
    assert.ok(create, 'opportunity created');
    assert.strictEqual(create.version, '2021-07-28', 'opportunities ride 2021-07-28');
    assert.ok(hl.calls.indexOf(search) < hl.calls.indexOf(create), 'search before create');
    assert.deepStrictEqual(create.body, {
      locationId: 'loc-1', pipelineId: 'pipe-1', pipelineStageId: 'stage-new',
      contactId: 'hl-contact-1', name: 'Sam — Indianapolis sms lead', status: 'open',
    });
    clearOppEnv();
  });
  await check('open opportunity dedupes: no create call, existing id recorded', async () => {
    freshWorld();
    setOppEnv();
    const hl = fakeOppHl({ searchOpps: [{ id: 'opp-9', pipelineId: 'pipe-1', pipelineStageId: 'stage-new', status: 'open' }] });
    engine._test.setHlFetch(hl);
    const r = await engine.enroll(contact(31));
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.enrollment.hlOpportunityId, 'opp-9');
    assert.strictEqual(hl.calls.filter((c) => c.path === '/opportunities/' && c.method === 'POST').length, 0, 'no create when an open opp exists');
    clearOppEnv();
  });
  await check('HL opportunity failure never blocks the enrollment', async () => {
    freshWorld();
    setOppEnv();
    const hl = fakeOppHl({ createThrows: 'HL 500: opportunities down' });
    engine._test.setHlFetch(hl);
    const r = await engine.enroll(contact(32));
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.enrollment.stage, 'queued');
    assert.strictEqual(r.enrollment.hlOpportunityId, undefined);
    clearOppEnv();
  });
  await check('no HL contact for the phone: skipped, enrollment stands, no pipeline calls', async () => {
    freshWorld();
    setOppEnv();
    const hl = fakeOppHl({ lookupThrows: true });
    engine._test.setHlFetch(hl);
    const r = await engine.enroll(contact(33));
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.enrollment.hlOpportunityId, undefined);
    assert.strictEqual(hl.calls.filter((c) => c.path.startsWith('/opportunities/')).length, 0, 'no pipeline/search/create without a contact');
    clearOppEnv();
  });
  await check('no HL_API_TOKEN: no HL calls at all', async () => {
    freshWorld();
    delete process.env.HL_API_TOKEN;
    const hl = fakeOppHl({});
    engine._test.setHlFetch(hl);
    const r = await engine.enroll(contact(34));
    assert.strictEqual(r.ok, true);
    assert.strictEqual(hl.calls.length, 0);
    assert.strictEqual(r.enrollment.hlOpportunityId, undefined);
    clearOppEnv();
  });
  await check('legalDescription survives a fresh enroll and is kept on re-enroll', async () => {
    freshWorld();
    const r = await engine.enroll(contact(35, { legalDescription: 'LOT 12 BLOCK 3' }));
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.enrollment.legalDescription, 'LOT 12 BLOCK 3');
    const r2 = await engine.enroll(contact(35, { legalDescription: 'LOT 12 BLOCK 3 REV' }));
    assert.strictEqual(r2.enrollment.legalDescription, 'LOT 12 BLOCK 3 REV');
    const stored = await getEnrollment('13175551035');
    assert.strictEqual(stored.legalDescription, 'LOT 12 BLOCK 3 REV');
  });
  console.log('stall guard (Dec 1, 2026 — Carolina stall: one poisoned record must never stop the market)');
  const telnyxLib = require(path.join(FN, 'telnyx-lib.js'));
  // Production-faithful sender: validates the phone with the real
  // toE164 (throws 'Not a valid US phone number') exactly as the
  // live Telnyx send path does.
  function validatingSend() {
    return async (o) => {
      telnyxLib.toE164(o.to);
      sendCalls.push(o);
      return { id: 'msg-' + (sendCalls.length + 1), from: '+13170000001', to: o.to, body: o.body };
    };
  }
  await check('poisoned first record (unknown path) -> tick skips it and sends the next candidate', async () => {
    freshWorld(validatingSend());
    engine._test.setRandom(() => 0); // always path A
    await engine.enroll(contact(50));
    await engine.enroll(contact(51));
    // Poison the FIRST (oldest) record's path — the live stall shape:
    // a record whose path no template knows.
    const poisoned = await getEnrollment('13175551050');
    poisoned.path = 'Z';
    await enrollStore.set('13175551050', JSON.stringify(poisoned));
    const s = await engine.tick(MON_NOON_ET);
    assert.strictEqual(sendCalls.length, 1, 'the tick must not die on the poisoned head-of-queue record');
    assert.strictEqual(sendCalls[0].to, '+13175551051');
    assert.strictEqual(s.results.find((x) => x.market === 'indianapolis').action, 'sent');
    const after = await getEnrollment('13175551050');
    assert.strictEqual(after.stage, 'queued');
    assert.strictEqual(after.errorCount, 1);
    assert.ok(/Unknown path Z/.test(after.lastError), 'lastError: ' + after.lastError);
  });
  await check('poisoned record ends after 3 consecutive faults (ended-error, reason visible)', async () => {
    freshWorld(validatingSend());
    engine._test.setRandom(() => 0);
    await engine.enroll(contact(52));
    const poisoned = await getEnrollment('13175551052');
    poisoned.path = 'Z';
    await enrollStore.set('13175551052', JSON.stringify(poisoned));
    await engine.tick(MON_NOON_ET);
    await engine.tick(MON_NOON_ET + 60000);
    await engine.tick(MON_NOON_ET + 120000);
    const after = await getEnrollment('13175551052');
    assert.strictEqual(after.stage, 'ended-error');
    assert.strictEqual(after.errorCount, 3);
    assert.ok(/^candidate-error: Unknown path Z/.test(after.lastError), 'lastError: ' + after.lastError);
    assert.strictEqual(sendCalls.length, 0);
  });
  await check('bad phone on the first record -> tick skips it and sends the next candidate', async () => {
    freshWorld(validatingSend());
    engine._test.setRandom(() => 0);
    await engine.enroll(contact(53));
    await engine.enroll(contact(54));
    // Corrupt the FIRST record's phone after enrollment (enroll validates).
    const bad = await getEnrollment('13175551053');
    bad.phone = '123';
    await enrollStore.set('13175551053', JSON.stringify(bad));
    const s = await engine.tick(MON_NOON_ET);
    assert.strictEqual(sendCalls.length, 1);
    assert.strictEqual(sendCalls[0].to, '+13175551054');
    assert.strictEqual(s.results.find((x) => x.market === 'indianapolis').action, 'sent');
    const after = await getEnrollment('13175551053');
    assert.strictEqual(after.stage, 'queued');
    assert.strictEqual(after.errorCount, 1);
    assert.ok(/Not a valid US phone number/.test(after.lastError), 'lastError: ' + after.lastError);
  });
  await check('provider fault (Telnyx 500) -> tick breaks, both records stay queued, no fault budget spent', async () => {
    freshWorld(async () => {
      throw new Error('Telnyx 500 Internal Server Error');
    });
    await engine.enroll(contact(55));
    await engine.enroll(contact(56));
    const s = await engine.tick(MON_NOON_ET);
    assert.strictEqual(sendCalls.length, 0);
    assert.strictEqual(s.results.find((x) => x.market === 'indianapolis').action, 'send-error');
    const r55 = await getEnrollment('13175551055');
    const r56 = await getEnrollment('13175551056');
    assert.strictEqual(r55.stage, 'queued');
    assert.strictEqual(r56.stage, 'queued');
    assert.strictEqual(r55.errorCount || 0, 0, 'provider faults do not consume the per-record fault budget');
    assert.strictEqual(r56.lastError || '', '', 'the second candidate is never attempted after a provider fault');
    assert.ok(/Telnyx 500/.test(r55.lastError), 'lastError: ' + r55.lastError);
  });
  await check('template-blocked record is stamped once, then skipped without a re-save', async () => {
    freshWorld();
    engine._test.setRandom(() => 0);
    await engine.enroll(contact(57, { address1: '123 Main St as-is' }));
    let sets = 0;
    const origSet = enrollStore.set.bind(enrollStore);
    enrollStore.set = async (key, value) => {
      if (key === '13175551057') sets += 1;
      return origSet(key, value);
    };
    const s1 = await engine.tick(MON_NOON_ET);
    assert.strictEqual(sendCalls.length, 0);
    assert.strictEqual(s1.results.find((x) => x.market === 'indianapolis').action, 'template-blocked');
    const rec1 = await getEnrollment('13175551057');
    assert.strictEqual(rec1.stage, 'queued');
    assert.strictEqual(rec1.lastError, 'template blocked: as-is');
    assert.strictEqual(sets, 1, 'first tick stamps the block once');
    await engine.tick(MON_NOON_ET + 60000);
    assert.strictEqual(sendCalls.length, 0);
    assert.strictEqual(sets, 1, 'second tick skips the re-save for the known-bad record');
    const rec2 = await getEnrollment('13175551057');
    assert.strictEqual(rec2.lastError, 'template blocked: as-is');
  });
  await check('deep queue (300) -> tick loads at most the 150-record window and still sends one', async () => {
    freshWorld();
    engine._test.setRandom(() => 0);
    for (let i = 0; i < 300; i++) await engine.enroll(contact(100 + i));
    let reads = 0;
    const origGet = enrollStore.get.bind(enrollStore);
    enrollStore.get = async (key, opts) => {
      reads += 1;
      return origGet(key, opts);
    };
    const s = await engine.tick(MON_NOON_ET);
    assert.strictEqual(sendCalls.length, 1);
    assert.strictEqual(sendCalls[0].to, '+13175551100', 'oldest first');
    assert.strictEqual(s.results.find((x) => x.market === 'indianapolis').action, 'sent');
    assert.ok(reads <= 200, 'tick read ' + reads + ' records for a 300-deep queue (cap 150)');
  });

  console.log('single driver + send durability (Dec 1, 2026 — Carolina stall round 3: two drivers raced the same queue, the winner\'s claim wedged the market and a killed tick lost the sent stage from the index)');
  await check('two concurrent ticks racing the same queue: each phone sent exactly once, no double-send', async () => {
    freshWorld(async (o) => {
      sendCalls.push(o);
      await new Promise((r) => setTimeout(r, 5)); // force the overlap window open
      return { id: 'msg-' + (sendCalls.length), from: '+13170000001', to: o.to, body: o.body };
    });
    engine._test.setRandom(() => 0);
    await engine.enroll(contact(70));
    await engine.enroll(contact(71));
    const [t1, t2] = await Promise.all([engine.tick(MON_NOON_ET), engine.tick(MON_NOON_ET)]);
    assert.strictEqual(sendCalls.length, 2, 'two ticks, two sends — got ' + sendCalls.length);
    const tos = sendCalls.map((c) => c.to).sort();
    assert.deepStrictEqual(tos, ['+13175551070', '+13175551071'], 'each phone sent exactly once');
    const r70 = await getEnrollment('13175551070');
    const r71 = await getEnrollment('13175551071');
    assert.strictEqual(r70.stage, 'sent');
    assert.strictEqual(r71.stage, 'sent');
    assert.ok(!r70.sendClaim && !r71.sendClaim, 'both claims cleared once the sends landed');
    assert.strictEqual(t1.results.find((x) => x.market === 'indianapolis').action, 'sent');
    assert.strictEqual(t2.results.find((x) => x.market === 'indianapolis').action, 'sent');
  });
  await check('send is durable in the index immediately: a killed end-of-tick flush cannot lose the sent stage', async () => {
    freshWorld();
    engine._test.setRandom(() => 0);
    await engine.enroll(contact(72));
    // From here on the index accepts exactly ONE more write, then
    // throws — the end-of-tick flush. The immediate flush after the
    // send is that one write, so the sent stage lands even though
    // the tick's final flush dies (live Dec 1: sentToday 2 vs 251
    // sent in the index — a send whose flush never ran).
    const base = enrollStore;
    let indexWrites = 0;
    const killFlushStore = {
      ...base,
      async set(k, v) {
        if (k === 'index' && ++indexWrites > 1) throw new Error('killed before end-of-tick flush');
        return base.set(k, v);
      },
    };
    engine._test.setStores({ enrollments: killFlushStore, conversations: convStore });
    const t = await engine.tick(MON_NOON_ET);
    assert.strictEqual(sendCalls.length, 1);
    assert.strictEqual(t.results.find((x) => x.market === 'indianapolis').action, 'sent');
    assert.ok(typeof t.indexFlushError === 'string', 'the end-of-tick flush must have failed in this scenario');
    const idx = await base.get('index', { type: 'json' });
    assert.strictEqual(idx.enrollments['13175551072'].stage, 'sent', 'the index already shows sent from the immediate flush');
    const rec = await getEnrollment('13175551072');
    assert.strictEqual(rec.stage, 'sent');
    engine._test.setStores({ enrollments: enrollStore, conversations: convStore });
  });
  await check('one tick sends one per market: Indianapolis + Carolina drain in parallel (fix is market-agnostic)', async () => {
    freshWorld();
    engine._test.setRandom(() => 0);
    await engine.enroll(contact(73));
    await engine.enroll({
      phone: '2525551073', name: 'Caro Seller', firstName: 'Caro',
      address1: '211 Adams Blvd', city: 'Greenville',
      market: 'carolina', tags: ['carolina sms', 'code violation', 'lead - sms'],
    });
    const t = await engine.tick(MON_NOON_ET);
    assert.strictEqual(sendCalls.length, 2, 'one send per market in a single tick');
    const tos = sendCalls.map((c) => c.to).sort();
    assert.deepStrictEqual(tos, ['+12525551073', '+13175551073']);
    assert.strictEqual(t.results.find((x) => x.market === 'indianapolis').action, 'sent');
    assert.strictEqual(t.results.find((x) => x.market === 'carolina').action, 'sent');
    assert.strictEqual((await getEnrollment('13175551073')).stage, 'sent');
    assert.strictEqual((await getEnrollment('12525551073')).stage, 'sent');
  });

  console.log('phantom repair + claim durability (Dec 1, 2026 — Carolina stall round 4: the round-3 prediction failed; the tick idled on a claim-held head while the load window was clogged with phantoms — records terminal in the store but still queued in the index)');
  const TUE_1213_ET = Date.UTC(2026, 11, 1, 17, 13, 0); // Tue Dec 1 12:13 ET — window open
  const TUE_1219_ET = Date.UTC(2026, 11, 1, 17, 19, 0); // Tue Dec 1 12:19 ET — head claim stale
  const caro = (i, extra) => Object.assign({
    phone: '252555' + String(2000 + i),
    name: 'Caro Seller', firstName: 'Caro',
    address1: '211 Adams Blvd', city: 'Greenville',
    market: 'carolina', tags: ['carolina sms', 'code violation', 'lead - sms'],
  }, extra || {});
  // Seed the production shape: 9 phantoms (record 'sent' + sentAt,
  // index still 'queued' — the killed-tick aftermath) + Hignite, the
  // claim-held head (live claim stamped 60s ago, path E). Returns the
  // head key; optionally also enrolls one clean follower.
  async function seedPhantomWindow(withFollower) {
    freshWorld();
    engine._test.setRandom(() => 0.999); // path E for the head
    await engine.enroll({
      phone: '+12523982981', name: 'Ronald Hignite', firstName: 'Ronald',
      address1: '3504 Palmetto Dr', city: 'Greenville',
      market: 'carolina', tags: ['carolina sms', 'code violation', 'lead - sms'],
    });
    engine._test.setRandom(() => 0);
    for (let i = 1; i <= 9; i++) await engine.enroll(caro(i));
    for (let i = 1; i <= 9; i++) {
      const k = '1252555200' + i;
      const r = await getEnrollment(k);
      r.stage = 'sent'; r.sentAt = TUE_1213_ET - 3600 * 1000; r.messageId = 'msg-old-' + i;
      await enrollStore.set(k, JSON.stringify(r));
    }
    const head = await getEnrollment('12523982981');
    head.sendClaim = { token: 'rival-token-1', at: TUE_1213_ET - 60 * 1000 };
    await enrollStore.set('12523982981', JSON.stringify(head));
    if (withFollower) await engine.enroll(caro(10));
    return '12523982981';
  }
  await check('phantom-clogged window: tick repairs the phantoms, reports claim-held on the head, sends nothing (live Dec 1 12:13–12:17)', async () => {
    await seedPhantomWindow(false);
    const t = await engine.tick(TUE_1213_ET);
    const car = t.results.find((x) => x.market === 'carolina');
    assert.strictEqual(sendCalls.length, 0, 'no send while the window is phantom-clogged');
    assert.strictEqual(car.action, 'claim-held');
    assert.strictEqual(car.key, '12523982981');
    assert.strictEqual(car.scanned, 1, 'the tick scanned exactly 1 genuinely-queued candidate');
    assert.strictEqual(car.claimHeld, 1);
    assert.strictEqual(car.phantomsRepaired, 9, 'all 9 phantoms repaired in one tick');
    const idx = await enrollStore.get('index', { type: 'json' });
    for (let i = 1; i <= 9; i++) {
      assert.strictEqual(idx.enrollments['1252555200' + i].stage, 'sent', 'phantom ' + i + ' corrected in the index');
    }
    assert.strictEqual(idx.enrollments['12523982981'].stage, 'queued', 'the head stays queued');
  });
  await check('phantom repair unclogs the queue: tick 1 sends the follower past the claim-held head; once the head claim goes stale the next tick sends the head', async () => {
    await seedPhantomWindow(true);
    const t1 = await engine.tick(TUE_1213_ET);
    assert.strictEqual(sendCalls.length, 1, 'the loop moves past the claim-held head to the clean follower');
    assert.strictEqual(t1.results.find((x) => x.market === 'carolina').action, 'sent');
    assert.strictEqual(t1.results.find((x) => x.market === 'carolina').key, '12525552010', 'tick 1 sends the follower, not the head');
    assert.strictEqual(t1.results.find((x) => x.market === 'carolina').phantomsRepaired, 9);
    assert.strictEqual((await getEnrollment('12525552010')).stage, 'sent');
    const t2 = await engine.tick(TUE_1219_ET);
    const car = t2.results.find((x) => x.market === 'carolina');
    assert.strictEqual(sendCalls.length, 2, 'sends keep flowing once the window is repaired');
    assert.strictEqual(car.action, 'sent');
    assert.strictEqual(car.key, '12523982981', 'the head itself sends once its claim expires');
    assert.strictEqual((await getEnrollment('12523982981')).stage, 'sent');
  });
  await check('phantom repair is market-agnostic: Indianapolis phantoms repair and the clean record sends', async () => {
    freshWorld();
    engine._test.setRandom(() => 0);
    for (let i = 1; i <= 3; i++) await engine.enroll(contact(80 + i));
    for (let i = 1; i <= 3; i++) {
      const k = '131755510' + (80 + i);
      const r = await getEnrollment(k);
      r.stage = 'sent'; r.sentAt = TUE_1213_ET - 3600 * 1000; r.messageId = 'msg-old-indy-' + i;
      await enrollStore.set(k, JSON.stringify(r));
    }
    await engine.enroll(contact(84));
    const t = await engine.tick(TUE_1213_ET);
    const ind = t.results.find((x) => x.market === 'indianapolis');
    assert.strictEqual(ind.phantomsRepaired, 3);
    assert.strictEqual(ind.action, 'sent');
    assert.strictEqual(sendCalls.length, 1);
    assert.strictEqual(sendCalls[0].to, '+13175551084');
  });
  await check('stale verify read: a claim-lost on first read becomes a send after one re-read (verify retry)', async () => {
    // A store whose record reads lag writes by exactly one read — the
    // production Netlify Blobs hazard. drain() settles the world
    // before the tick (so enrollment is visible) and after it (so
    // assertions read fresh values).
    const base = memStore();
    const staged = new Map();
    const laggy = {
      async get(key, opts) {
        if (staged.has(key)) {
          const stale = base._data.get(key);
          const fresh = staged.get(key);
          staged.delete(key);
          base._data.set(key, fresh);
          if (stale == null) return null;
          return opts && opts.type === 'json' ? JSON.parse(stale) : stale;
        }
        return base.get(key, opts);
      },
      async set(key, value) { staged.set(key, String(value)); },
      async list() { return base.list(); },
      _data: base._data,
      drain() {
        for (const [k, v] of staged) base._data.set(k, v);
        staged.clear();
      },
    };
    enrollStore = laggy;
    convStore = memStore();
    wfStore = memStore();
    sendCalls = [];
    engine._test.reset();
    engine._test.setStores({ enrollments: enrollStore, conversations: convStore });
    wfStoreModule._test.setStoreFactory(() => wfStore);
    engine._test.setSendSms(async (o) => {
      sendCalls.push(o);
      return { id: 'msg-' + sendCalls.length, from: '+12525387760', to: o.to, body: o.body };
    });
    engine._test.setRandom(() => 0);
    await engine.enroll(caro(20));
    laggy.drain();
    const t = await engine.tick(TUE_1213_ET);
    const car = t.results.find((x) => x.market === 'carolina');
    assert.strictEqual(car.action, 'sent', 'the retry re-read sees our token — got ' + car.action);
    assert.strictEqual(sendCalls.length, 1);
    laggy.drain();
    assert.strictEqual((await getEnrollment('12525552020')).stage, 'sent');
  });
  await check('candidate-error after the claim stamp releases our own claim (it must not block the record for 5 minutes)', async () => {
    freshWorld();
    engine._test.setRandom(() => 0.999);
    await engine.enroll({
      phone: '+12523982981', name: 'Ronald Hignite', firstName: 'Ronald',
      address1: '3504 Palmetto Dr', city: 'Greenville',
      market: 'carolina', tags: ['carolina sms', 'code violation', 'lead - sms'],
    });
    // The thread write fails AFTER Telnyx accepted the send and the
    // claim landed — the fault lands in the outer catch with our claim
    // still on the record. (The send went out but the thread append
    // failed, so the record stays queued: the known appendOutbound
    // failure hole, separate from the claim release tested here.)
    const origConvSet = convStore.set.bind(convStore);
    convStore.set = async (key, value, opts) => {
      if (key === '12523982981') throw new Error('thread write failed');
      return origConvSet(key, value, opts);
    };
    const t = await engine.tick(TUE_1213_ET);
    const car = t.results.find((x) => x.market === 'carolina');
    assert.strictEqual(car.action, 'candidate-error');
    assert.strictEqual(sendCalls.length, 1, 'Telnyx accepted the send before the thread write failed');
    const rec = await getEnrollment('12523982981');
    assert.ok(!rec.sendClaim, 'our claim was released by the guarded clear');
    assert.strictEqual(rec.errorCount, 1);
    assert.strictEqual(rec.stage, 'queued');
    convStore.set = origConvSet;
  });
  await check('candidate-error does NOT clear a rival claim (the guarded release only frees our own token)', async () => {
    freshWorld();
    engine._test.setRandom(() => 0.999);
    await engine.enroll({
      phone: '+12523982981', name: 'Ronald Hignite', firstName: 'Ronald',
      address1: '3504 Palmetto Dr', city: 'Greenville',
      market: 'carolina', tags: ['carolina sms', 'code violation', 'lead - sms'],
    });
    // Same thread-write fault, but once it fires every later record
    // read shows a RIVAL claim — the guarded clear must leave the
    // stored claim alone.
    let armRival = false;
    const origConvSet = convStore.set.bind(convStore);
    convStore.set = async (key, value, opts) => {
      if (key === '12523982981' && !armRival) {
        armRival = true;
        throw new Error('thread write failed');
      }
      return origConvSet(key, value, opts);
    };
    const origGet = enrollStore.get.bind(enrollStore);
    enrollStore.get = async (key, opts) => {
      const v = await origGet(key, opts);
      if (armRival && key === '12523982981' && v) {
        return { ...v, sendClaim: { token: 'rival-token-9', at: TUE_1213_ET } };
      }
      return v;
    };
    const t = await engine.tick(TUE_1213_ET);
    assert.strictEqual(t.results.find((x) => x.market === 'carolina').action, 'candidate-error');
    convStore.set = origConvSet;
    enrollStore.get = origGet;
    const rec = await getEnrollment('12523982981');
    assert.ok(rec.sendClaim, 'a claim is still on the record');
    assert.notStrictEqual(rec.sendClaim.token, 'rival-token-9', 'the rival token was never written to the store');
    assert.strictEqual(rec.errorCount, 1);
  });
  await check('a stale writer cannot revert a landed sent stage (stage preservation in saveEnrollment)', async () => {
    freshWorld();
    engine._test.setRandom(() => 0);
    await engine.enroll(caro(30));
    const t = await engine.tick(TUE_1213_ET);
    assert.strictEqual(t.results.find((x) => x.market === 'carolina').action, 'sent');
    const sent = await getEnrollment('12525552030');
    assert.strictEqual(sent.stage, 'sent');
    assert.strictEqual(sent.sentAt, TUE_1213_ET);
    // A stale copy loaded before the send, saved after it.
    const staleCopy = { ...sent, stage: 'queued', sentAt: null, messageId: null };
    await engine._test.saveEnrollment(enrollStore, staleCopy);
    const after = await getEnrollment('12525552030');
    assert.strictEqual(after.stage, 'sent', 'the landed sent stage survives the stale write');
    assert.strictEqual(after.sentAt, TUE_1213_ET, 'the send-audit trail survives with it');
    assert.strictEqual(after.messageId, sent.messageId);
  });

  delete process.env.GATE_SECRET;

  console.log('\nAll ' + passed + ' checks passed.');
})().catch(() => {
  /* exit code already set */
});
