// Tests for the Dec 1, 2026 status-truth fix (Carolina "Queued" lies +
// delivery confirmation + failure census — Troy, Dec 1 ~2:20 PM ET:
// "Get this working the way the system supposed to be working"):
//  (1) the engine appends a Telnyx-accepted first text as 'sent',
//      never 'queued' — the thread shows ✓ Sent the moment it goes
//      out, and the webhook advances sent -> delivered/failed.
//  (2) a delivery receipt that lands before the send is stored is
//      STASHED as a pending receipt, not dropped — the send path
//      applies it (a stashed 'delivered' lands the message delivered).
//  (3) the reconcile sweep covers 'sent' as well as 'queued', at a
//      3-minute staleness, applies pending receipts with no Telnyx
//      lookup, and counts 'advanced' only when the status moves.
//  (4) the manual Conversations send flips to 'sent' on success.
//  (5) ?action=stats returns the failure census (carrier code +
//      reason + sender number + body preview) and the awaiting census
//      (age in minutes) plus the raw engine counter, so the failure
//      cause is readable from the dashboard instead of a mystery.
// Run: node ~/workspace/standalone-build/tests/cc-status-truth-test.js
// Everything is stubbed: in-memory Blobs stores, stubbed sends and
// stubbed Telnyx lookups — nothing is ever sent and no credits are
// touched.
'use strict';

const assert = require('assert');
const path = require('path');
const crypto = require('crypto');

const FN = path.join(__dirname, '..', '..', 'dashboard-src', 'netlify', 'functions');
const engine = require(path.join(FN, 'cc-workflow-engine.js'));
const api = require(path.join(FN, 'cc-conversations-api.js'));
const webhook = require(path.join(FN, 'telnyx-webhook.js'));
const lib = require(path.join(FN, 'telnyx-lib.js'));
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
    _data: data,
  };
}

function authHeaders() {
  process.env.GATE_SECRET = 'test-secret';
  const expiry = String(Math.floor(Date.now() / 1000) + 3600);
  const sig = crypto.createHmac('sha256', 'test-secret').update(expiry).digest('hex');
  return { cookie: 'lm_auth=' + expiry + '.' + sig };
}

// Nov 2026: EST (UTC-5). Nov 16 2026 is a Monday; 17:00 UTC = 12:00 ET —
// inside the Mon–Sat 11:00–17:00 ET send window (same trick as
// cc-engine-test.js).
const MON_NOON_ET = Date.UTC(2026, 10, 16, 17, 0, 0);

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
        return { id: 'msg-' + sendCalls.length, from: '+12525387760', to: o.to, body: o.body };
      })
  );
}
function carolinaContact(i, extra) {
  return Object.assign(
    {
      phone: '252555' + String(1000 + i),
      name: 'Carolina Seller',
      firstName: 'Carolina',
      address1: '3129 Pine Bark Ln',
      city: 'Greenville',
      market: 'carolina',
      tags: ['carolina sms', 'lead - sms'],
    },
    extra || {}
  );
}

(async () => {
  delete process.env.TELNYX_PUBLIC_KEY;

  console.log('engine append status');
  freshWorld();
  await check('tick stores a Telnyx-accepted first text as sent, never queued', async () => {
    const r = await engine.enroll(carolinaContact(1));
    assert.strictEqual(r.ok, true);
    const res = await engine.tick(MON_NOON_ET);
    const carolina = res.results.find((x) => x.market === 'carolina');
    assert.strictEqual(carolina.action, 'sent', JSON.stringify(res.results));
    const key = lib.phoneKey('2525551001');
    const thread = await convStore.get(key, { type: 'json' });
    assert.ok(thread, 'thread stored');
    assert.strictEqual(thread.messages.length, 1);
    assert.strictEqual(thread.messages[0].status, 'sent', 'accepted send is stored sent, not queued: ' + JSON.stringify(thread.messages[0]));
    assert.strictEqual(thread.messages[0].id, 'msg-1');
    assert.strictEqual(thread.messages[0].from, '+12525387760');
    const rec = await enrollStore.get(key, { type: 'json' });
    assert.strictEqual(rec.stage, 'sent');
  });

  console.log('pending receipts');
  await check('finalized receipt for an unknown message id is stashed, not dropped', async () => {
    const conv = memStore();
    webhook._test.setStoreFactory(() => conv);
    const r = await webhook._test.applyEvent(conv, {
      event_type: 'message.finalized',
      payload: { id: 'msg-race', to: [{ phone_number: '+12525551001', status: 'delivered' }] },
    });
    assert.strictEqual(r.handled, false);
    assert.strictEqual(r.receiptStashed, true, 'receipt stashed: ' + JSON.stringify(r));
    const doc = await conv.get('pending-receipts', { type: 'json' });
    assert.ok(doc && doc.receipts['msg-race'], 'receipt present in the stash: ' + JSON.stringify(doc));
    assert.strictEqual(doc.receipts['msg-race'].status, 'delivered');
    webhook._test.reset();
  });
  await check('engine append applies a stashed delivered receipt — message lands delivered', async () => {
    freshWorld(async (o) => ({ id: 'msg-race', from: '+12525387760', to: o.to, body: o.body }));
    // The finalized receipt landed BEFORE the send was stored.
    webhook._test.setStoreFactory(() => convStore);
    await webhook._test.applyEvent(convStore, {
      event_type: 'message.finalized',
      payload: { id: 'msg-race', to: [{ phone_number: '+12525551001', status: 'delivered' }] },
    });
    webhook._test.reset();
    const r = await engine.enroll(carolinaContact(1));
    assert.strictEqual(r.ok, true);
    const res = await engine.tick(MON_NOON_ET);
    assert.strictEqual(res.results.find((x) => x.market === 'carolina').action, 'sent');
    const thread = await convStore.get(lib.phoneKey('2525551001'), { type: 'json' });
    assert.strictEqual(thread.messages[0].status, 'delivered', 'stashed delivered receipt applied at append: ' + JSON.stringify(thread.messages[0]));
    const doc = await convStore.get('pending-receipts', { type: 'json' });
    assert.ok(!doc || !doc.receipts['msg-race'], 'pending receipt consumed, not left behind');
  });
  await check('pending receipt never moves a message backwards', async () => {
    // A stale 'sent' receipt must not demote an already-'delivered'
    // message; a 'failed' receipt on a delivered message is ignored.
    const m = { id: 'x', dir: 'out', status: 'delivered', at: 1 };
    assert.strictEqual(lib.applyReceiptStatus(m, { status: 'sent' }), false);
    assert.strictEqual(lib.applyReceiptStatus(m, { status: 'failed', failureReason: '30003: spam' }), false);
    assert.strictEqual(m.status, 'delivered');
    assert.strictEqual(m.failureReason, undefined);
    const q = { id: 'y', dir: 'out', status: 'queued', at: 1 };
    assert.strictEqual(lib.applyReceiptStatus(q, { status: 'failed', failureReason: '30003: spam' }), true);
    assert.strictEqual(q.status, 'failed');
    assert.strictEqual(q.failureReason, '30003: spam');
  });

  console.log('reconcile');
  function telnyxFetchFor(statusMap) {
    return async (url) => {
      const id = String(url).split('/').pop();
      const st = statusMap[id];
      if (st == null) return { ok: false, status: 404, json: async () => ({ errors: [{ detail: 'not found' }] }) };
      return { ok: true, json: async () => ({ data: { id, to: [{ phone_number: '+12525552001', status: st }] } }) };
    };
  }
  async function seedThread(conv, key, messages, now) {
    await conv.set(key, JSON.stringify({
      phone: '+' + key, key, name: '', market: 'carolina', unread: 0,
      updatedAt: now, messages,
    }));
    await conv.set('index', JSON.stringify({
      updatedAt: now,
      threads: { [key]: { phone: '+' + key, name: '', market: 'carolina', preview: 'Hi', lastAt: now, lastDir: 'out', unread: 0 } },
    }));
  }
  await check('reconcile advances a 5-minute-old sent message to delivered', async () => {
    const conv = memStore();
    webhook._test.setStoreFactory(() => conv);
    const now = Date.now();
    const KEY = lib.phoneKey('2525552001');
    await seedThread(conv, KEY, [
      { id: 'msg-deliv', dir: 'out', body: 'Hi Carolina, Riley here', status: 'sent', at: now - 5 * 60 * 1000, from: '+12525387760', to: '+12525552001' },
    ], now);
    const r = await webhook._test.reconcileQueuedStatuses(null, { now, apiKey: 'test-key', fetchImpl: telnyxFetchFor({ 'msg-deliv': 'delivered' }) });
    assert.strictEqual(r.ok, true, JSON.stringify(r));
    assert.strictEqual(r.advanced, 1, JSON.stringify(r));
    const thread = await conv.get(KEY, { type: 'json' });
    assert.strictEqual(thread.messages[0].status, 'delivered');
    webhook._test.reset();
  });
  await check('reconcile leaves a Telnyx-still-sent message sent and backs off for an hour', async () => {
    const conv = memStore();
    webhook._test.setStoreFactory(() => conv);
    const now = Date.now();
    const KEY = lib.phoneKey('2525552001');
    await seedThread(conv, KEY, [
      { id: 'msg-wait', dir: 'out', body: 'Hi Carolina, Riley here', status: 'sent', at: now - 5 * 60 * 1000, from: '+12525387760', to: '+12525552001' },
    ], now);
    const r1 = await webhook._test.reconcileQueuedStatuses(null, { now, apiKey: 'test-key', fetchImpl: telnyxFetchFor({ 'msg-wait': 'sent' }) });
    assert.strictEqual(r1.advanced, 0, 'a Telnyx sent on an already-sent message is not progress: ' + JSON.stringify(r1));
    assert.strictEqual(r1.stillQueued, 1);
    const thread = await conv.get(KEY, { type: 'json' });
    assert.strictEqual(thread.messages[0].status, 'sent');
    assert.ok(thread.messages[0].reconciledAt, 'backoff stamped');
    const r2 = await webhook._test.reconcileQueuedStatuses(null, { now: now + 60 * 1000, apiKey: 'test-key', fetchImpl: telnyxFetchFor({ 'msg-wait': 'delivered' }) });
    assert.strictEqual(r2.checked, 0, 'backoff holds within the hour: ' + JSON.stringify(r2));
    webhook._test.reset();
  });
  await check('reconcile applies a stashed failed receipt with no Telnyx lookup', async () => {
    const conv = memStore();
    webhook._test.setStoreFactory(() => conv);
    const now = Date.now();
    const KEY = lib.phoneKey('2525552002');
    await conv.set(lib.PENDING_RECEIPTS_KEY, JSON.stringify({
      updatedAt: now,
      receipts: { 'msg-stash': { status: 'failed', failureReason: '30003: spam filter', receivedAt: now - 4 * 60 * 1000 } },
    }));
    await seedThread(conv, KEY, [
      { id: 'msg-stash', dir: 'out', body: 'Hi Carolina, Casey here', status: 'sent', at: now - 5 * 60 * 1000, from: '+12525092142', to: '+12525552002' },
    ], now);
    let lookups = 0;
    const explodingFetch = async () => {
      lookups += 1;
      throw new Error('must not look up — pending receipt resolves it');
    };
    const r = await webhook._test.reconcileQueuedStatuses(null, { now, apiKey: 'test-key', fetchImpl: explodingFetch });
    assert.strictEqual(lookups, 0, 'no Telnyx lookup burned on a stashed receipt');
    assert.strictEqual(r.pendingApplied, 1, JSON.stringify(r));
    assert.strictEqual(r.advanced, 1);
    const thread = await conv.get(KEY, { type: 'json' });
    assert.strictEqual(thread.messages[0].status, 'failed');
    assert.strictEqual(thread.messages[0].failureReason, '30003: spam filter');
    webhook._test.reset();
  });
  await check('reconcile still covers legacy queued messages (3-minute staleness)', async () => {
    const conv = memStore();
    webhook._test.setStoreFactory(() => conv);
    const now = Date.now();
    const KEY = lib.phoneKey('2525552003');
    await seedThread(conv, KEY, [
      { id: 'msg-old', dir: 'out', body: 'Hi Carolina, Riley here', status: 'queued', at: now - 4 * 60 * 1000, from: '+12525387760', to: '+12525552003' },
    ], now);
    const r = await webhook._test.reconcileQueuedStatuses(null, { now, apiKey: 'test-key', fetchImpl: telnyxFetchFor({ 'msg-old': 'delivered' }) });
    assert.strictEqual(r.advanced, 1, JSON.stringify(r));
    const thread = await conv.get(KEY, { type: 'json' });
    assert.strictEqual(thread.messages[0].status, 'delivered');
    webhook._test.reset();
  });
  await check('reconcile ignores a 2-minute-old sent message (not stale yet)', async () => {
    const conv = memStore();
    webhook._test.setStoreFactory(() => conv);
    const now = Date.now();
    const KEY = lib.phoneKey('2525552004');
    await seedThread(conv, KEY, [
      { id: 'msg-fresh', dir: 'out', body: 'Hi Carolina, Riley here', status: 'sent', at: now - 2 * 60 * 1000, from: '+12525387760', to: '+12525552004' },
    ], now);
    let lookups = 0;
    const countingFetch = async (url) => {
      lookups += 1;
      return telnyxFetchFor({ 'msg-fresh': 'delivered' })(url);
    };
    const r = await webhook._test.reconcileQueuedStatuses(null, { now, apiKey: 'test-key', fetchImpl: countingFetch });
    assert.strictEqual(r.checked, 0, 'fresh sends wait for their webhook: ' + JSON.stringify(r));
    assert.strictEqual(lookups, 0);
    webhook._test.reset();
  });

  console.log('manual send + stats census');
  await check('manual Conversations send is stored sent after Telnyx accepts it', async () => {
    const conv = memStore();
    api._test.setStoreFactory(() => conv);
    api._test.setEnrollStoreFactory(() => memStore());
    api._test.setSmsSender(async (o) => ({ id: 'msg-manual', from: '+12525387760', to: o.to, segments: { segments: 1 } }));
    const res = await api.handler({
      httpMethod: 'POST', headers: authHeaders(),
      body: JSON.stringify({ action: 'send', phone: '2525553001', body: 'Hi from Troy', market: 'carolina' }),
    });
    assert.strictEqual(res.statusCode, 200, res.body);
    const body = JSON.parse(res.body);
    assert.strictEqual(body.message.status, 'sent', 'manual send flips to sent on accept: ' + res.body);
    const thread = await conv.get(lib.phoneKey('2525553001'), { type: 'json' });
    assert.strictEqual(thread.messages.length, 1, 'no pending-* ghost beside the real message: ' + JSON.stringify(thread.messages));
    assert.strictEqual(thread.messages[0].id, 'msg-manual');
    assert.strictEqual(thread.messages[0].status, 'sent');
    api._test.setSmsSender(null);
  });
  await check('manual send heals a ghost already stored (next save drops it)', async () => {
    const conv = memStore();
    api._test.setStoreFactory(() => conv);
    api._test.setEnrollStoreFactory(() => memStore());
    // A thread as the OLD code left it: a queued pending ghost +
    // the real sent message for the same send.
    const KEY = lib.phoneKey('2525553002');
    const at = Date.now();
    await conv.set(KEY, JSON.stringify({
      phone: '+12525553002', key: KEY, name: '', market: 'carolina', unread: 1, updatedAt: at,
      messages: [
        { id: 'pending-' + at + '-abc', dir: 'out', body: 'Hi again', status: 'queued', at, from: '', to: '+12525553002' },
        { id: 'msg-real', dir: 'out', body: 'Hi again', status: 'sent', at, from: '+12525387760', to: '+12525553002' },
      ],
    }));
    // Opening the thread (mark-read) saves it — the ghost must go.
    const res = await api.handler({
      httpMethod: 'GET', headers: authHeaders(),
      queryStringParameters: { action: 'thread', phone: '2525553002' },
    });
    assert.strictEqual(res.statusCode, 200, res.body);
    const thread = await conv.get(KEY, { type: 'json' });
    assert.strictEqual(thread.messages.length, 1, 'legacy ghost healed on open: ' + JSON.stringify(thread.messages));
    assert.strictEqual(thread.messages[0].id, 'msg-real');
  });
  await check('stats returns the failure census and the awaiting census with ages', async () => {
    const statsConv = memStore();
    const statsEnroll = memStore();
    api._test.setStoreFactory(() => statsConv);
    api._test.setEnrollStoreFactory(() => statsEnroll);
    const now = Date.now();
    const KEY_F = lib.phoneKey('2525554001');
    const KEY_W = lib.phoneKey('2525554002');
    const KEY_D = lib.phoneKey('2525554003');
    await statsConv.set(KEY_F, JSON.stringify({
      phone: '+12525554001', key: KEY_F, name: 'Fail Seller', market: 'carolina', unread: 0, updatedAt: now,
      messages: [
        { id: 'f1', dir: 'out', body: "Hi Fail, Casey here — I came across 1 Main St and wanted to see if you'd be open to a quick chat about it.", status: 'failed', failureReason: '30003: Message rejected due to suspected spam', at: now - 30 * 60 * 1000, from: '+12525092142', to: '+12525554001' },
      ],
    }));
    await statsConv.set(KEY_W, JSON.stringify({
      phone: '+12525554002', key: KEY_W, name: 'Wait Seller', market: 'carolina', unread: 0, updatedAt: now,
      messages: [
        { id: 'w1', dir: 'out', body: "Hi Wait, Riley with Direct Property Buyers. I came across 2 Main St and wanted to see if you'd be open to a quick chat about it.", status: 'sent', at: now - 2 * 60 * 1000, from: '+12525387760', to: '+12525554002' },
      ],
    }));
    await statsConv.set(KEY_D, JSON.stringify({
      phone: '+12525554003', key: KEY_D, name: 'Done Seller', market: 'carolina', unread: 0, updatedAt: now,
      messages: [
        { id: 'd1', dir: 'out', body: "Hi Done, Avery here. I came across 3 Main St and wanted to see if you'd be open to a quick chat about it.", status: 'delivered', at: now - 30 * 60 * 1000, from: '+12523243038', to: '+12525554003' },
        { id: 'd2', dir: 'out', body: 'Old fail', status: 'failed', failureReason: '30005: unknown destination', at: now - 2 * 24 * 60 * 60 * 1000, from: '+12523243038', to: '+12525554003' },
      ],
    }));
    await statsConv.set('index', JSON.stringify({
      updatedAt: now,
      threads: {
        [KEY_F]: { phone: '+12525554001', name: 'Fail Seller', market: 'carolina', preview: 'Hi Fail', lastAt: now, lastDir: 'out', unread: 0 },
        [KEY_W]: { phone: '+12525554002', name: 'Wait Seller', market: 'carolina', preview: 'Hi Wait', lastAt: now, lastDir: 'out', unread: 0 },
        [KEY_D]: { phone: '+12525554003', name: 'Done Seller', market: 'carolina', preview: 'Hi Done', lastAt: now, lastDir: 'out', unread: 0 },
      },
    }));
    const today = api._test.etDateString(now);
    await statsEnroll.set('counter-' + today, JSON.stringify({ date: today, markets: { carolina: 3 } }));
    const res = await api.handler({
      httpMethod: 'GET', headers: authHeaders(),
      queryStringParameters: { action: 'stats' },
    });
    assert.strictEqual(res.statusCode, 200, res.body);
    const body = JSON.parse(res.body);
    assert.strictEqual(body.perMarket.carolina.sent, 2, 'delivered + sent: ' + res.body);
    assert.strictEqual(body.perMarket.carolina.failed, 1);
    assert.strictEqual(body.perMarket.carolina.attempts, 3);
    assert.strictEqual(body.failures.length, 1, "only today's failure: " + JSON.stringify(body.failures));
    assert.strictEqual(body.failures[0].failureCode, '30003');
    assert.strictEqual(body.failures[0].failureReason, 'Message rejected due to suspected spam');
    assert.strictEqual(body.failures[0].from, '+12525092142', 'sender number names the pool member');
    assert.ok(body.failures[0].body.includes('Casey here'), 'body preview identifies the path/template: ' + body.failures[0].body);
    assert.strictEqual(body.awaiting.length, 1, 'only the unconfirmed sent message: ' + JSON.stringify(body.awaiting));
    assert.strictEqual(body.awaiting[0].status, 'sent');
    assert.ok(body.awaiting[0].ageMin >= 1 && body.awaiting[0].ageMin <= 4, 'age ~2 min: ' + body.awaiting[0].ageMin);
    assert.strictEqual(body.engineCounter.carolina, 3, 'raw accepted counter rides along: ' + res.body);
  });

  console.log('\n' + passed + ' checks passed');
  delete process.env.GATE_SECRET;
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
