// Tests for the Phase 2 Telnyx messaging layer.
// Run: node ~/workspace/standalone-build/tests/telnyx-layer-test.js
// Covers: GSM-7/UCS-2 segment counting, round-robin sender pick,
// sendSms request shape + fail-closed paths (stubbed fetch), webhook
// store updates (in-memory Blobs stub), conversations API auth + stats.
'use strict';

const assert = require('assert');
const path = require('path');

const FN = path.join(__dirname, '..', '..', 'dashboard-src', 'netlify', 'functions');
const lib = require(path.join(FN, 'telnyx-lib.js'));
const webhook = require(path.join(FN, 'telnyx-webhook.js'));
const api = require(path.join(FN, 'cc-conversations-api.js'));
const workflows = require(path.join(FN, 'cc-workflows-config.js'));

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

// In-memory Blobs stub matching the get/set surface the functions use.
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

(async () => {
  console.log('segment counting');
  await check('plain GSM-7 short message = 1 segment', () => {
    const r = lib.countSegments('Hi there, is the house still yours?');
    assert.strictEqual(r.encoding, 'GSM-7');
    assert.strictEqual(r.segments, 1);
  });
  await check('GSM-7 exactly 160 = 1 segment, 161 = 2', () => {
    assert.strictEqual(lib.countSegments('a'.repeat(160)).segments, 1);
    assert.strictEqual(lib.countSegments('a'.repeat(161)).segments, 2);
    assert.strictEqual(lib.countSegments('a'.repeat(306)).segments, 2);
    assert.strictEqual(lib.countSegments('a'.repeat(307)).segments, 3);
  });
  await check('GSM-7 extension char counts 2 units', () => {
    const r = lib.countSegments('€'.repeat(80)); // 160 units
    assert.strictEqual(r.units, 160);
    assert.strictEqual(r.segments, 1);
    assert.strictEqual(lib.countSegments('€'.repeat(81)).segments, 2);
  });
  await check('em dash forces UCS-2 (HL first texts use it)', () => {
    const r = lib.countSegments('Hi — there');
    assert.strictEqual(r.encoding, 'UCS-2');
    assert.strictEqual(r.segments, 1);
    assert.strictEqual(lib.countSegments('—'.repeat(71)).segments, 2);
  });
  await check('empty string = 0 segments', () => {
    assert.strictEqual(lib.countSegments('').segments, 0);
  });

  console.log('sender pool / round-robin');
  await check('empty pool fails closed', () => {
    // Dec 1, 2026: the Indianapolis pool was filled with the five
    // 317s (Order 7af2799e), so it no longer fails closed — test an
    // actually-empty pool (Kansas City, numbers not purchased yet).
    assert.throws(() => lib.pickSender('kansascity'), /No sender numbers/);
  });
  await check('unknown market throws', () => {
    assert.throws(() => lib.pickSender('nope'), /Unknown market/);
  });
  await check('round-robin rotates and wraps', () => {
    const pool = ['+13170000001', '+13170000002'];
    assert.strictEqual(lib.pickSender('indianapolis', pool), '+13170000001');
    assert.strictEqual(lib.pickSender('indianapolis', pool), '+13170000002');
    assert.strictEqual(lib.pickSender('indianapolis', pool), '+13170000001');
  });
  await check('phone normalization', () => {
    assert.strictEqual(lib.toE164('317-555-1234'), '+13175551234');
    assert.strictEqual(lib.toE164('+1 (317) 555-1234'), '+13175551234');
    assert.strictEqual(lib.phoneKey('3175551234'), '13175551234');
    assert.throws(() => lib.toE164('123'), /Not a valid US phone/);
  });

  console.log('sendSms (stubbed fetch)');
  await check('missing API key fails closed, fetch never called', async () => {
    let called = false;
    await assert.rejects(
      lib.sendSms({
        to: '3175551234',
        body: 'hi',
        market: 'indianapolis',
        apiKey: '',
        fetchImpl: async () => {
          called = true;
          throw new Error('should not be called');
        },
      }),
      /TELNYX_API_KEY/
    );
    assert.strictEqual(called, false);
  });
  await check('request shape: profile id, from pool, bearer key', async () => {
    let seen = null;
    const fakeFetch = async (url, opts) => {
      seen = { url, opts, body: JSON.parse(opts.body) };
      return { ok: true, status: 200, json: async () => ({ data: { id: 'msg-123' } }) };
    };
    const r = await lib.sendSms({
      to: '3175551234',
      body: 'Hello there',
      from: '+13170000001',
      apiKey: 'TESTKEY',
      fetchImpl: fakeFetch,
    });
    assert.strictEqual(seen.url, 'https://api.telnyx.com/v2/messages');
    assert.strictEqual(seen.opts.headers.Authorization, 'Bearer TESTKEY');
    assert.strictEqual(seen.body.messaging_profile_id, '4001a1e2-b241-41eb-b381-f6c06571cd64');
    assert.strictEqual(seen.body.from, '+13170000001');
    assert.strictEqual(seen.body.to, '+13175551234');
    assert.strictEqual(seen.body.text, 'Hello there');
    assert.strictEqual(r.id, 'msg-123');
  });
  await check('Telnyx rejection surfaces the error detail', async () => {
    const fakeFetch = async () => ({
      ok: false,
      status: 422,
      json: async () => ({ errors: [{ detail: 'Number not assigned to campaign' }] }),
    });
    await assert.rejects(
      lib.sendSms({ to: '3175551234', body: 'x', from: '+13170000001', apiKey: 'K', fetchImpl: fakeFetch }),
      /Number not assigned to campaign/
    );
  });

  console.log('workflows config');
  await check('all five markets present with 5 verbatim paths each', () => {
    for (const id of ['indianapolis', 'carolina', 'kansascity', 'cleveland', 'florida']) {
      const w = workflows.getWorkflow(id);
      assert.ok(w, id);
      assert.deepStrictEqual(Object.keys(w.firstTexts).sort(), ['A', 'B', 'C', 'D', 'E']);
      assert.strictEqual(w.dripPerDay, 300);
      assert.deepStrictEqual(w.window.days, ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']);
      assert.strictEqual(w.window.start, '11:00');
      assert.strictEqual(w.window.end, '17:00');
      assert.strictEqual(w.window.timezone, 'America/New_York');
      assert.strictEqual(w.badNumberGuard.tag, 'bad-number');
    }
  });
  await check('cleveland tag is "oh sms"; florida window is Mon–Sat (not the HL mismatch)', () => {
    assert.strictEqual(workflows.getWorkflow('cleveland').tag, 'oh sms');
    assert.strictEqual(workflows.workflowByTag('oh sms').id, 'cleveland');
    const fl = workflows.getWorkflow('florida');
    assert.deepStrictEqual(fl.settingsWindow.days, fl.window.days);
  });
  await check('renderFirstText fills placeholders', () => {
    const out = workflows.renderFirstText('indianapolis', 'A', {
      firstName: 'Sam',
      address1: '123 Main St',
      city: 'Indianapolis',
    });
    assert.strictEqual(
      out,
      "Hi Sam, Alex with Direct Property Buyers. I came across 123 Main St and wanted to see if you'd be open to a quick chat about it. Reply OUT to opt out."
    );
    const d = workflows.renderFirstText('florida', 'D', { first_name: 'Jo', city: 'Jacksonville', address1: '9 Oak Ave' });
    assert.strictEqual(
      d,
      "Hi Jo, Riley here — I came across 9 Oak Ave and wanted to see if you'd be open to a quick chat about it. Reply OUT to opt out."
    );
  });
  await check('no first-text body carries spam-filter trigger phrasing (Nov 28, 2026)', () => {
    // The B ("talk numbers") and D ("sell as-is / no fix-up needed")
    // bodies were blocked by the carrier spam filter on ~45% of
    // Carolina sends while the soft opener delivered clean. Every
    // path in every market must read like the proven opener.
    for (const market of ['indianapolis', 'carolina', 'kansascity', 'cleveland', 'florida']) {
      for (const path of ['A', 'B', 'C', 'D', 'E']) {
        const body = workflows.renderFirstText(market, path, { firstName: 'Sam', first_name: 'Sam', address1: '123 Main St', city: 'Jacksonville' });
        assert.ok(!/talk numbers/i.test(body), market + '/' + path + ' still says "talk numbers": ' + body);
        assert.ok(!/sell as-is/i.test(body), market + '/' + path + ' still says "sell as-is": ' + body);
        assert.ok(!/fix-up/i.test(body), market + '/' + path + ' still says "fix-up": ' + body);
        assert.ok(!/moving on from/i.test(body), market + '/' + path + ' still says "moving on from": ' + body);
      }
    }
  });

  console.log('webhook store updates (in-memory Blobs stub)');
  const store = memStore();
  webhook._test.setStoreFactory(() => store);
  await check('inbound message creates thread + index + unread', async () => {
    const r = await webhook._test.applyEvent(store, {
      event_type: 'message.received',
      payload: {
        id: 'in-1',
        from: { phone_number: '+13175551234' },
        to: [{ phone_number: '+13170000001' }],
        text: 'Yes, still mine. What are you offering?',
        received_at: new Date().toISOString(),
      },
    });
    assert.strictEqual(r.handled, true);
    const thread = await store.get('13175551234', { type: 'json' });
    assert.strictEqual(thread.messages.length, 1);
    assert.strictEqual(thread.messages[0].dir, 'in');
    assert.strictEqual(thread.unread, 1);
    const idx = await store.get('index', { type: 'json' });
    assert.strictEqual(idx.threads['13175551234'].unread, 1);
    assert.ok(idx.threads['13175551234'].preview.includes('still mine'));
  });
  await check('duplicate inbound webhook is ignored', async () => {
    const r = await webhook._test.applyEvent(store, {
      event_type: 'message.received',
      payload: {
        id: 'in-1',
        from: { phone_number: '+13175551234' },
        to: [{ phone_number: '+13170000001' }],
        text: 'Yes, still mine. What are you offering?',
        received_at: new Date().toISOString(),
      },
    });
    assert.strictEqual(r.duplicate, true);
    const thread = await store.get('13175551234', { type: 'json' });
    assert.strictEqual(thread.messages.length, 1);
    assert.strictEqual(thread.unread, 1);
  });
  await check('outbound lifecycle: queued -> sent -> delivered, never backwards', async () => {
    const thread = await store.get('13175551234', { type: 'json' });
    thread.messages.push({
      id: 'out-1', dir: 'out', body: 'Thanks!', status: 'queued',
      at: Date.now(), from: '+13170000001', to: '+13175551234',
    });
    await store.set('13175551234', JSON.stringify(thread));
    const payload = { id: 'out-1', to: [{ phone_number: '+13175551234', status: 'delivered' }] };
    await webhook._test.applyEvent(store, { event_type: 'message.sent', payload });
    let t = await store.get('13175551234', { type: 'json' });
    assert.strictEqual(t.messages.find((m) => m.id === 'out-1').status, 'sent');
    await webhook._test.applyEvent(store, { event_type: 'message.finalized', payload });
    t = await store.get('13175551234', { type: 'json' });
    assert.strictEqual(t.messages.find((m) => m.id === 'out-1').status, 'delivered');
    // a late 'sent' must not downgrade delivered
    await webhook._test.applyEvent(store, { event_type: 'message.sent', payload });
    t = await store.get('13175551234', { type: 'json' });
    assert.strictEqual(t.messages.find((m) => m.id === 'out-1').status, 'delivered');
  });
  await check('finalized delivery_failed marks failed with reason', async () => {
    const thread = await store.get('13175551234', { type: 'json' });
    thread.messages.push({
      id: 'out-2', dir: 'out', body: 'Hello?', status: 'sent',
      at: Date.now(), from: '+13170000001', to: '+13175551234',
    });
    await store.set('13175551234', JSON.stringify(thread));
    await webhook._test.applyEvent(store, {
      event_type: 'message.finalized',
      payload: {
        id: 'out-2',
        to: [{ phone_number: '+13175551234', status: 'delivery_failed', errors: [{ detail: 'Carrier rejected' }] }],
      },
    });
    const t = await store.get('13175551234', { type: 'json' });
    const m = t.messages.find((x) => x.id === 'out-2');
    assert.strictEqual(m.status, 'failed');
    assert.strictEqual(m.failureReason, 'Carrier rejected');
  });
  // Failure-code + delivery_unverified checks run on an ISOLATED
  // store: the 'stats counts today' check below counts every message
  // in the shared store, so extra failed/sent rows here would move
  // its totals.
  const codeStore = memStore();
  webhook._test.setStoreFactory(() => codeStore);
  async function seedOutbound(key, id, status) {
    await codeStore.set(key, JSON.stringify({
      key, phone: '+' + key, name: 'Test Seller', market: 'carolina',
      unread: 0, updatedAt: Date.now(), botLog: [],
      messages: [{ id, dir: 'out', body: 'Hello?', status, at: Date.now(), from: '+13170000001', to: '+' + key }],
    }));
  }
  async function readOutbound(key, id) {
    const t = await codeStore.get(key, { type: 'json' });
    return t.messages.find((x) => x.id === id);
  }
  await check('finalized delivery_failed records the carrier error code (30003) in failureReason (Nov 28, 2026)', async () => {
    await seedOutbound('13175551234', 'out-3', 'sent');
    await webhook._test.applyEvent(codeStore, {
      event_type: 'message.finalized',
      payload: {
        id: 'out-3',
        to: [{ phone_number: '+13175551234', status: 'delivery_failed', errors: [{ code: '30003', title: 'Unreachable', detail: 'Spam filter blocked delivery' }] }],
      },
    });
    const m = await readOutbound('13175551234', 'out-3');
    assert.strictEqual(m.status, 'failed');
    assert.strictEqual(m.failureReason, '30003: Spam filter blocked delivery', 'the code must survive with the detail: ' + m.failureReason);
  });
  await check('message.failed records the error code too (30005)', async () => {
    await seedOutbound('13175551235', 'out-4', 'sent');
    await webhook._test.applyEvent(codeStore, {
      event_type: 'message.failed',
      payload: {
        id: 'out-4',
        to: [{ phone_number: '+13175551235', errors: [{ code: '30005', detail: 'Unknown destination' }] }],
      },
    });
    const m = await readOutbound('13175551235', 'out-4');
    assert.strictEqual(m.status, 'failed');
    assert.strictEqual(m.failureReason, '30005: Unknown destination');
  });
  await check('finalized delivery_unverified advances queued to sent — never stuck, never failed (Nov 28, 2026)', async () => {
    await seedOutbound('13175551236', 'out-5', 'queued');
    const r = await webhook._test.applyEvent(codeStore, {
      event_type: 'message.finalized',
      payload: { id: 'out-5', to: [{ phone_number: '+13175551236', status: 'delivery_unverified' }] },
    });
    assert.strictEqual(r.handled, true, 'delivery_unverified must map, not fall through to unhandled: ' + JSON.stringify(r));
    const m = await readOutbound('13175551236', 'out-5');
    assert.strictEqual(m.status, 'sent', 'Telnyx accepted it; delivery is unconfirmed, not pending');
    // The same verdict through the reconcile path: a stuck-queued
    // delivery_unverified advances instead of burning hourly lookups.
    assert.deepStrictEqual(webhook._test.finalizedStatus({ to: [{ status: 'delivery_unverified' }] }), { status: 'sent' });
  });
  webhook._test.setStoreFactory(() => store);
  await check('unhandled event type is a no-op', async () => {
    const r = await webhook._test.applyEvent(store, { event_type: 'call.initiated', payload: {} });
    assert.strictEqual(r.handled, false);
  });

  console.log('webhook handler awaits the bot hook (Nov 26 silent-bot fix)');
  // Isolated store for this section: the conversations-API checks below
  // assume the shared store holds exactly one thread.
  const awaitStore = memStore();
  webhook._test.setStoreFactory(() => awaitStore);
  function inboundHandlerEvent(phoneE164, id, text) {
    return {
      httpMethod: 'POST',
      headers: {},
      body: JSON.stringify({
        data: {
          event_type: 'message.received',
          payload: {
            id,
            from: { phone_number: phoneE164 },
            to: [{ phone_number: '+13170000001' }],
            text,
            received_at: new Date().toISOString(),
          },
        },
      }),
    };
  }
  // Slow fake bot hook: 300ms of "LLM work", then record the reply the
  // way the real hook would (an outbound message appended to the thread
  // + a botLog entry carrying the message id — FIX A/D: the entry is
  // what lets a later Telnyx retry tell "already evaluated" from
  // "never evaluated").
  let botHookCalls = 0;
  webhook._test.setBotHook(async (threadKey, event, message) => {
    botHookCalls += 1;
    await new Promise((r) => setTimeout(r, 300));
    const t = await awaitStore.get(threadKey, { type: 'json' });
    t.messages.push({
      id: 'bot-out-1', dir: 'out', body: 'Hi, Amber here — happy to chat about the house.',
      status: 'sent', at: Date.now(), from: '+13170000001', to: t.phone, via: 'bot',
    });
    if (!Array.isArray(t.botLog)) t.botLog = [];
    t.botLog.push({
      at: Date.now(), type: 'bot-local', decision: 'bot-local: replied',
      inbound: 'Yes I want to sell', messageId: (message && message.id) || null,
    });
    await awaitStore.set(threadKey, JSON.stringify(t));
    return { handled: true, action: 'bot-local', outcome: 'replied' };
  });
  await check('handler waits for a slow bot hook: reply is stored before the 200', async () => {
    const started = Date.now();
    const res = await webhook.handler(inboundHandlerEvent('+13175559999', 'in-slow-1', 'Yes I want to sell'));
    const body = JSON.parse(res.body);
    assert.strictEqual(res.statusCode, 200);
    assert.strictEqual(body.handled, true);
    // With the old fire-and-forget call the handler returned in <50ms;
    // awaiting the hook means the 300ms of "LLM work" is done first.
    assert.ok(Date.now() - started >= 250, 'handler must have waited for the slow hook, not returned early');
    const t = await awaitStore.get('13175559999', { type: 'json' });
    const reply = t.messages.find((m) => m.dir === 'out');
    assert.ok(reply, 'bot reply must already be in the thread when the handler returns');
    assert.strictEqual(reply.body, 'Hi, Amber here — happy to chat about the house.');
    assert.strictEqual(botHookCalls, 1);
  });
  await check('Telnyx retry of an already-evaluated message does not re-invoke the bot hook (FIX D)', async () => {
    const res = await webhook.handler(inboundHandlerEvent('+13175559999', 'in-slow-1', 'Yes I want to sell'));
    const body = JSON.parse(res.body);
    assert.strictEqual(res.statusCode, 200);
    assert.strictEqual(body.duplicate, true);
    assert.strictEqual(body.needsBotRetry, false, 'a bot decision exists for this message — plain duplicate');
    assert.strictEqual(botHookCalls, 1, 'bot hook must run exactly once per evaluated inbound message');
    const t = await awaitStore.get('13175559999', { type: 'json' });
    assert.strictEqual(t.messages.filter((m) => m.dir === 'out').length, 1, 'no double reply on retry');
  });
  webhook._test.setBotHook(null);
  webhook._test.setStoreFactory(() => store);

  console.log('conversations API');
  api._test.setStoreFactory(() => store);
  process.env.GATE_SECRET = 'test-secret';
  const crypto = require('crypto');
  const expiry = String(Math.floor(Date.now() / 1000) + 3600);
  const sig = crypto.createHmac('sha256', 'test-secret').update(expiry).digest('hex');
  const authHeaders = { cookie: 'lm_auth=' + expiry + '.' + sig };
  await check('unauthenticated request is rejected', async () => {
    const res = await api.handler({ httpMethod: 'GET', headers: {}, queryStringParameters: { action: 'threads' } });
    assert.strictEqual(res.statusCode, 401);
  });
  await check('threads list returns the stored thread', async () => {
    const res = await api.handler({ httpMethod: 'GET', headers: authHeaders, queryStringParameters: { action: 'threads' } });
    const body = JSON.parse(res.body);
    assert.strictEqual(res.statusCode, 200);
    assert.strictEqual(body.count, 1);
    assert.strictEqual(body.unreadTotal, 1);
  });
  await check('thread read marks unread cleared', async () => {
    const res = await api.handler({
      httpMethod: 'GET', headers: authHeaders,
      queryStringParameters: { action: 'thread', phone: '3175551234' },
    });
    const body = JSON.parse(res.body);
    assert.strictEqual(body.markedRead, 1);
    assert.strictEqual(body.thread.unread, 0);
  });
  await check('stats counts today: 1 sent(delivered) / 1 failed / 1 reply', async () => {
    const res = await api.handler({ httpMethod: 'GET', headers: authHeaders, queryStringParameters: { action: 'stats' } });
    const body = JSON.parse(res.body);
    assert.strictEqual(body.totals.sent, 1);
    assert.strictEqual(body.totals.failed, 1);
    assert.strictEqual(body.totals.replies, 1);
    assert.strictEqual(body.totals.queued, 0);
  });
  await check('send with no API key stores the message as failed (fail closed)', async () => {
    delete process.env.TELNYX_API_KEY;
    const res = await api.handler({
      httpMethod: 'POST', headers: authHeaders, body: JSON.stringify({ action: 'send', phone: '3175551234', body: 'Manual hello', market: 'indianapolis' }),
    });
    const body = JSON.parse(res.body);
    assert.strictEqual(res.statusCode, 502);
    assert.strictEqual(body.message.status, 'failed');
    assert.ok(/TELNYX_API_KEY/.test(body.message.failureReason));
  });

  console.log('\nAll ' + passed + ' checks passed.');
})().catch(() => {
  /* exit code already set */
});
