// End-to-end smoke test for the standalone Command Center (Phases 2–5).
// Run: node ~/workspace/standalone-build/tests/cc-e2e-test.js
// Everything is stubbed: in-memory Blobs stores, stubbed Telnyx sends,
// stubbed bot transport fetch. NO real message is ever sent.
//
// The loop under test:
//   enroll (indianapolis sms + lead - sms) -> tick inside the window ->
//   exactly one outbound first text, status 'queued' -> Telnyx status
//   webhooks move it sent -> delivered -> inbound reply lands (unread 1)
//   -> bot hook fires (transport stub) -> a second contact's STOP reply
//   seals it in the adapter (dnc + DND, NO bot call, NO reply) ->
//   conversations stats reflect sent / queued / replies.
// Plus: log-only mode (no CC_BOT_WEBHOOK_URL) records
// 'bot-skipped: no transport configured' and sends nothing, and the
// bot-hook HTTP handler's secret gate fails closed.
'use strict';

const assert = require('assert');
const path = require('path');
const crypto = require('crypto');

const FN = path.join(__dirname, '..', '..', 'dashboard-src', 'netlify', 'functions');
const lib = require(path.join(FN, 'telnyx-lib.js'));
const engine = require(path.join(FN, 'cc-workflow-engine.js'));
const webhook = require(path.join(FN, 'telnyx-webhook.js'));
const botHook = require(path.join(FN, 'cc-bot-hook.js'));
const api = require(path.join(FN, 'cc-conversations-api.js'));
const cfg = require(path.join(FN, 'cc-workflows-config.js'));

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

// The webhook handler awaits the bot hook (bounded) before responding
// (Nov 26 silent-bot fix), so the async chain has settled by the time
// the handler resolves; flush is retained as belt-and-braces.
async function flush() {
  for (let i = 0; i < 25; i++) await new Promise((r) => setImmediate(r));
}

// The tick must land inside the Mon–Sat 11:00–17:00 ET send window AND
// on today's date: the engine stamps sends with the tick time, and the
// stats endpoint counts only today's messages. A hardcoded date (the
// old Nov 16 noon) goes stale the next day — the stats check then sees
// nothing. Computed fresh each run; on Sundays the window is closed,
// so the suite is Mon–Sat only (same as the send window itself).
function todayNoonET() {
  const dayFmt = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' });
  const parts = dayFmt.formatToParts(new Date());
  const get = (t) => Number(parts.find((p) => p.type === t).value);
  const y = get('year'), mo = get('month') - 1, d = get('day');
  // Noon ET in UTC: probe noon UTC, read its ET hour, derive the offset.
  const probe = Date.UTC(y, mo, d, 12, 0, 0);
  const probeHour = Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', hour12: false }).format(new Date(probe)));
  const offsetHours = (12 - probeHour + 24) % 24; // 4 (EDT) or 5 (EST)
  return Date.UTC(y, mo, d, 12 + offsetHours, 0, 0);
}
const MON_NOON_ET = todayNoonET();

const enrollStore = memStore();
const convStore = memStore();
const defsStore = memStore();

// Workflow definitions resolve through cc-workflows-store, which has
// its own store factory — without this injection, engine.enroll falls
// through to the real @netlify/blobs module (absent in this VM) and
// throws before any webhook code runs.
const wfStore = require(path.join(FN, 'cc-workflows-store.js'));
wfStore._test.setStoreFactory(() => defsStore);

let txCounter = 0;
const engineSends = [];
engine._test.reset();
engine._test.setStores({ enrollments: enrollStore, conversations: convStore });
engine._test.setRandom(() => 0); // always path A — deterministic first text
engine._test.setSendSms(async (o) => {
  engineSends.push(o);
  txCounter += 1;
  return { id: 'tx-' + txCounter, from: '+13170000001', to: o.to, body: o.body };
});

webhook._test.setStoreFactory(() => convStore);

const botSends = [];
botHook._test.reset();
botHook._test.setStores({ conversations: convStore, enrollments: enrollStore });
botHook._test.setSendSms(async (o) => {
  botSends.push(o);
  return { id: 'bot-tx-1', from: '+13170000001', to: o.to, body: o.body };
});

api._test.setStoreFactory(() => convStore);

const A_PHONE = '3175550101';
const B_PHONE = '3175550102';
const C_PHONE = '3175550199';
const A_KEY = lib.phoneKey(A_PHONE);
const B_KEY = lib.phoneKey(B_PHONE);
const C_KEY = lib.phoneKey(C_PHONE);

function inboundEvent(phoneE164, id, text) {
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
async function getThread(key) {
  return convStore.get(key, { type: 'json' });
}
async function getEnrollment(key) {
  return enrollStore.get(key, { type: 'json' });
}

(async () => {
  delete process.env.TELNYX_PUBLIC_KEY; // webhook signature check in pass-through mode
  delete process.env.CC_BOT_WEBHOOK_URL; // start in LOG-ONLY mode
  process.env.CC_TICK_SECRET = 'e2e-secret';

  console.log('log-only mode + bot-hook secret gate');
  await check('inbound with no transport configured records bot-skipped and sends nothing', async () => {
    const res = await webhook.handler(inboundEvent('+1' + C_PHONE, 'in-c1', 'Is the house still available?'));
    assert.strictEqual(res.statusCode, 200);
    await flush();
    const thread = await getThread(C_KEY);
    assert.strictEqual(thread.messages.length, 1);
    assert.strictEqual(thread.messages[0].dir, 'in');
    // The decision carries the why-parenthetical (cc-bot-hook.js) —
    // the short form this asserted predates it.
    assert.strictEqual(thread.lastBotDecision, 'bot-skipped: no transport configured (CC_BOT_LOCAL unset and CC_BOT_WEBHOOK_URL unset)');
    assert.ok(Array.isArray(thread.botLog) && thread.botLog.some((e) => e.type === 'bot-skipped'));
    assert.strictEqual(botSends.length, 0);
  });
  await check('bot-hook handler refuses when CC_TICK_SECRET is unset (fail closed)', async () => {
    delete process.env.CC_TICK_SECRET;
    const res = await botHook.handler({
      httpMethod: 'POST',
      headers: { 'x-cc-tick-secret': 'e2e-secret' },
      body: JSON.stringify({ phone: C_PHONE }),
    });
    assert.strictEqual(res.statusCode, 503);
    process.env.CC_TICK_SECRET = 'e2e-secret';
  });
  await check('bot-hook handler rejects a wrong secret', async () => {
    const res = await botHook.handler({
      httpMethod: 'POST',
      headers: { 'x-cc-tick-secret': 'wrong' },
      body: JSON.stringify({ phone: C_PHONE }),
    });
    assert.strictEqual(res.statusCode, 401);
  });

  console.log('full loop: enroll -> tick -> delivered -> reply -> bot');
  const botCalls = [];
  process.env.CC_BOT_WEBHOOK_URL = 'https://bot.invalid/hook';
  botHook._test.setFetch(async (url, opts) => {
    botCalls.push({ url, payload: JSON.parse(opts.body) });
    return { ok: true, status: 200, json: async () => ({ actions: [{ type: 'silence' }] }) };
  });

  await check('enroll Indianapolis contact A with trigger + lead tags', async () => {
    const r = await engine.enroll({
      phone: A_PHONE,
      name: 'Sam Seller',
      firstName: 'Sam',
      address1: '123 Main St',
      city: 'Indianapolis',
      market: 'indianapolis',
      tags: ['indianapolis sms', 'lead - sms'],
    });
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.enrollment.stage, 'queued');
    assert.strictEqual(r.enrollment.path, 'A');
  });
  await check('tick inside the window sends exactly one first text, stored sent', async () => {
    const summary = await engine.tick(MON_NOON_ET);
    const indy = summary.results.find((r) => r.market === 'indianapolis');
    assert.strictEqual(indy.action, 'sent');
    assert.strictEqual(engineSends.length, 1);
    const thread = await getThread(A_KEY);
    assert.strictEqual(thread.messages.length, 1);
    const msg = thread.messages[0];
    assert.strictEqual(msg.dir, 'out');
    // Dec 1, 2026 (status truth): a Telnyx-accepted send is stored
    // 'sent' — 'queued' here made the thread show "Queued" for a
    // text that already went out.
    assert.strictEqual(msg.status, 'sent');
    assert.strictEqual(msg.id, 'tx-1');
    const expected = cfg.renderFirstText('indianapolis', 'A', {
      firstName: 'Sam',
      address1: '123 Main St',
      city: 'Indianapolis',
    });
    assert.strictEqual(msg.body, expected);
    const rec = await getEnrollment(A_KEY);
    assert.strictEqual(rec.stage, 'sent');
  });
  await check('Telnyx status webhooks move the message sent -> delivered', async () => {
    let r = await webhook._test.applyEvent(convStore, {
      event_type: 'message.sent',
      payload: { id: 'tx-1', to: [{ phone_number: '+1' + A_PHONE }] },
    });
    assert.strictEqual(r.handled, true);
    let thread = await getThread(A_KEY);
    assert.strictEqual(thread.messages[0].status, 'sent');
    r = await webhook._test.applyEvent(convStore, {
      event_type: 'message.finalized',
      payload: { id: 'tx-1', to: [{ phone_number: '+1' + A_PHONE, status: 'delivered' }] },
    });
    assert.strictEqual(r.handled, true);
    thread = await getThread(A_KEY);
    assert.strictEqual(thread.messages[0].status, 'delivered');
  });
  await check('inbound reply lands in the thread with unread 1 and fires the bot hook', async () => {
    const res = await webhook.handler(
      inboundEvent('+1' + A_PHONE, 'in-a1', 'Yes it is still mine — what would you offer?')
    );
    assert.strictEqual(res.statusCode, 200);
    await flush();
    const thread = await getThread(A_KEY);
    assert.strictEqual(thread.unread, 1);
    assert.strictEqual(thread.messages.length, 2);
    const inbound = thread.messages[1];
    assert.strictEqual(inbound.dir, 'in');
    assert.strictEqual(inbound.body, 'Yes it is still mine — what would you offer?');
    // Bot hook fired exactly once, with the assembled payload.
    assert.strictEqual(botCalls.length, 1);
    const payload = botCalls[0].payload;
    assert.strictEqual(payload.contactId, A_KEY);
    assert.strictEqual(payload.market, 'indianapolis');
    assert.strictEqual(payload.inbound.body, 'Yes it is still mine — what would you offer?');
    assert.strictEqual(payload.history.length, 2);
    assert.ok(payload.contact.tags.includes('indianapolis sms'));
    // Bot chose silence: no reply appended, nothing sent.
    assert.strictEqual(thread.messages.filter((m) => m.dir === 'out').length, 1);
    assert.strictEqual(botSends.length, 0);
    assert.ok(thread.lastBotDecision.startsWith('bot:'));
  });

  console.log('STOP opt-out seals in the adapter — no bot call, no reply');
  await check('enroll + tick sends contact B a first text', async () => {
    const r = await engine.enroll({
      phone: B_PHONE,
      name: 'Pat Seller',
      firstName: 'Pat',
      address1: '456 Oak Ave',
      city: 'Indianapolis',
      market: 'indianapolis',
      tags: ['indianapolis sms', 'lead - sms'],
    });
    assert.strictEqual(r.ok, true);
    const summary = await engine.tick(MON_NOON_ET + 60000);
    const indy = summary.results.find((x) => x.market === 'indianapolis');
    assert.strictEqual(indy.action, 'sent');
    const thread = await getThread(B_KEY);
    assert.strictEqual(thread.messages.length, 1);
    assert.strictEqual(thread.messages[0].id, 'tx-2');
  });
  await check('STOP reply seals B (dnc + DND on the enrollment), bot never called', async () => {
    const res = await webhook.handler(inboundEvent('+1' + B_PHONE, 'in-b1', 'STOP'));
    assert.strictEqual(res.statusCode, 200);
    await flush();
    const rec = await getEnrollment(B_KEY);
    assert.strictEqual(rec.dnd, true);
    assert.ok(rec.tags.map((t) => t.toLowerCase()).includes('dnc'));
    assert.strictEqual(rec.sealReason, 'opt-out:STOP');
    assert.strictEqual(botCalls.length, 1); // unchanged — adapter sealed it alone
    const thread = await getThread(B_KEY);
    assert.strictEqual(thread.dnd, true);
    assert.strictEqual(thread.messages.length, 2); // first text + STOP inbound
    assert.strictEqual(thread.messages.filter((m) => m.dir === 'out').length, 1); // no reply sent
    assert.strictEqual(botSends.length, 0);
  });

  console.log('stats reflect the loop');
  await check('conversations stats: sent 2, queued 0, replies 3 for Indianapolis (3 total incl. log-only contact)', async () => {
    process.env.GATE_SECRET = 'e2e-gate-secret';
    const expiry = String(Math.floor(Date.now() / 1000) + 3600);
    const sig = crypto.createHmac('sha256', process.env.GATE_SECRET).update(expiry).digest('hex');
    const res = await api.handler({
      httpMethod: 'GET',
      headers: { cookie: 'lm_auth=' + expiry + '.' + sig },
      queryStringParameters: { action: 'stats' },
    });
    assert.strictEqual(res.statusCode, 200);
    const body = JSON.parse(res.body);
    assert.strictEqual(body.totals.sent, 2); // A's first text, delivered + B's first text, sent (Telnyx accepted, delivery unconfirmed)
    assert.strictEqual(body.totals.queued, 0); // Dec 1, 2026 (status truth): nothing waits to send — B's text went out as 'sent', not 'queued'
    assert.strictEqual(body.totals.failed, 0);
    assert.strictEqual(body.totals.replies, 3); // A's reply + B's STOP + C's log-only inbound
    assert.strictEqual(body.perMarket.indianapolis.sent, 2);
    assert.strictEqual(body.perMarket.indianapolis.replies, 2);
    delete process.env.GATE_SECRET;
  });

  delete process.env.CC_BOT_WEBHOOK_URL;
  delete process.env.CC_TICK_SECRET;
  console.log('\nAll ' + passed + ' checks passed.');
})().catch(() => {
  /* exit code already set */
});
