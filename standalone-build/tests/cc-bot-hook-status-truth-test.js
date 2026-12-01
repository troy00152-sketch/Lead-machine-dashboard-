// Tests for the Dec 1, 2026 status-truth merge fix on the BOT hook
// (Mission D, item 2 — the mirror of the cc-conversations-api.js fix
// in deploy-prep-status-truth-dec1.md):
//  (1) sendReply flips a Telnyx-accepted bot reply to 'sent' (was
//      'queued' forever — the stale-status watcher correctly kept
//      flagging bot replies until this landed).
//  (2) a delivery receipt stashed before the send is stored is
//      applied at send time (a stashed 'delivered' lands the reply
//      delivered immediately).
//  (3) saveThread drops a stored 'pending-*' ghost when an in-memory
//      message with a real id shares its (dir|at|body|to) — and heals
//      ghosts already stored on the next save.
//  (4) a failed send keeps its pending id + 'failed' status and is
//      never dropped by the ghost-drop; a genuinely different pending
//      message is never dropped either.
//  (5) the fail-closed no-id path is unchanged: a Telnyx accept with
//      no message id still records 'failed'.
// Run: node ~/workspace/standalone-build/tests/cc-bot-hook-status-truth-test.js
// Everything is stubbed: in-memory Blobs store, stubbed sendSms —
// nothing is ever sent and no credits are touched.
'use strict';

const assert = require('assert');
const path = require('path');

const FN = path.join(__dirname, '..', '..', 'dashboard-src', 'netlify', 'functions');
const botHook = require(path.join(FN, 'cc-bot-hook.js'));
const lib = require(path.join(FN, 'telnyx-lib.js'));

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

function freshWorld(sendImpl) {
  const conv = memStore();
  botHook._test.reset();
  botHook._test.setStores({ conversations: conv, enrollments: memStore() });
  botHook._test.setSendSms(sendImpl || (async (o) => ({ id: 'msg-bot-1', from: '+12525387760', to: o.to, body: o.body })));
  return conv;
}

function botThread(key, inboundAt) {
  return {
    phone: '+1' + key,
    key,
    name: 'Carolina Seller',
    market: 'carolina',
    unread: 1,
    updatedAt: inboundAt,
    messages: [
      { id: 'in-1', dir: 'in', body: 'Hi, I want to sell', status: 'delivered', at: inboundAt, from: '+12525550001', to: '+12525387760' },
    ],
  };
}

(async () => {
  console.log('bot-hook sendReply status');
  await check('sendReply flips to sent on Telnyx accept, no pending-* ghost beside it', async () => {
    const conv = freshWorld();
    const key = lib.phoneKey('2525555001');
    const thread = botThread(key, Date.now() - 60 * 1000);
    const r = await botHook._test.sendReply(conv, thread, { market: 'carolina' }, 'Hi, thanks for reaching out — are you the owner?', 'in-1');
    assert.strictEqual(r.ok, true, JSON.stringify(r));
    assert.strictEqual(r.messageId, 'msg-bot-1');
    const stored = await conv.get(key, { type: 'json' });
    assert.strictEqual(stored.messages.length, 2, 'inbound + one reply, no ghost: ' + JSON.stringify(stored.messages));
    const reply = stored.messages[1];
    assert.strictEqual(reply.id, 'msg-bot-1');
    assert.strictEqual(reply.status, 'sent', 'a Telnyx-accepted reply IS sent, not queued: ' + JSON.stringify(reply));
    assert.strictEqual(reply.via, 'bot');
    assert.strictEqual(reply.replyTo, 'in-1');
  });
  await check('sendReply applies a stashed delivered receipt at send time', async () => {
    const conv = freshWorld();
    // The webhook stashed the delivered receipt before the reply
    // was stored (receipt arrived first) — same race as the engine.
    const stashed = await lib.stashPendingReceipt(conv, 'msg-bot-1', { status: 'delivered' });
    assert.strictEqual(stashed, true, 'the receipt must stash');
    const key = lib.phoneKey('2525555002');
    const thread = botThread(key, Date.now() - 60 * 1000);
    const r = await botHook._test.sendReply(conv, thread, { market: 'carolina' }, 'Hi, thanks for reaching out — are you the owner?', 'in-1');
    assert.strictEqual(r.ok, true, JSON.stringify(r));
    const stored = await conv.get(key, { type: 'json' });
    const reply = stored.messages[stored.messages.length - 1];
    assert.strictEqual(reply.status, 'delivered', 'the stashed receipt lands the reply delivered immediately: ' + JSON.stringify(reply));
  });
  await check('sendReply fail-closed: Telnyx accept with no id still records failed', async () => {
    const conv = freshWorld(async () => ({ from: '+12525387760' }));
    const key = lib.phoneKey('2525555003');
    const thread = botThread(key, Date.now() - 60 * 1000);
    const r = await botHook._test.sendReply(conv, thread, { market: 'carolina' }, 'Hi, thanks for reaching out?', 'in-1');
    assert.strictEqual(r.ok, false, JSON.stringify(r));
    const stored = await conv.get(key, { type: 'json' });
    const reply = stored.messages[stored.messages.length - 1];
    assert.strictEqual(reply.status, 'failed');
    assert.ok(String(reply.id).startsWith('pending-'), 'no-id failure keeps its pending id: ' + JSON.stringify(reply));
  });

  console.log('bot-hook saveThread ghost-drop');
  await check('saveThread heals a ghost already stored (next save drops it)', async () => {
    const conv = freshWorld();
    const key = lib.phoneKey('2525555004');
    const at = Date.now();
    // A thread as the OLD code left it: a queued pending ghost +
    // the real sent reply for the same send.
    await conv.set(key, JSON.stringify({
      phone: '+12525555004', key, name: '', market: 'carolina', unread: 1, updatedAt: at,
      messages: [
        { id: 'pending-' + at + '-abc', dir: 'out', body: 'Hi, thanks for reaching out?', status: 'queued', at, from: '', to: '+12525555004', via: 'bot' },
        { id: 'msg-real', dir: 'out', body: 'Hi, thanks for reaching out?', status: 'sent', at, from: '+12525387760', to: '+12525555004', via: 'bot' },
      ],
    }));
    const thread = await conv.get(key, { type: 'json' });
    await botHook._test.saveThread(conv, thread);
    const healed = await conv.get(key, { type: 'json' });
    assert.strictEqual(healed.messages.length, 1, 'legacy ghost healed on save: ' + JSON.stringify(healed.messages));
    assert.strictEqual(healed.messages[0].id, 'msg-real');
  });
  await check('failed send keeps its pending id and is never dropped by a later save', async () => {
    const conv = freshWorld(async () => { throw new Error('Telnyx send failed: 30005: unknown destination'); });
    const key = lib.phoneKey('2525555005');
    const thread = botThread(key, Date.now() - 60 * 1000);
    const r = await botHook._test.sendReply(conv, thread, { market: 'carolina' }, 'Hi, thanks for reaching out?', 'in-1');
    assert.strictEqual(r.ok, false, JSON.stringify(r));
    let stored = await conv.get(key, { type: 'json' });
    assert.strictEqual(stored.messages.length, 2, JSON.stringify(stored.messages));
    const failed = stored.messages[1];
    assert.strictEqual(failed.status, 'failed');
    assert.ok(String(failed.id).startsWith('pending-'), 'failed reply keeps its pending id: ' + JSON.stringify(failed));
    // A later save (e.g. the next inbound on this thread) must not
    // drop the failed record — there is no real id for it.
    await botHook._test.saveThread(conv, stored);
    stored = await conv.get(key, { type: 'json' });
    assert.strictEqual(stored.messages.length, 2, 'failed reply survives a later save: ' + JSON.stringify(stored.messages));
    assert.strictEqual(stored.messages[1].status, 'failed');
  });
  await check('a genuinely different pending message is never dropped', async () => {
    const conv = freshWorld();
    const key = lib.phoneKey('2525555006');
    const at = Date.now();
    await conv.set(key, JSON.stringify({
      phone: '+12525555006', key, name: '', market: 'carolina', unread: 1, updatedAt: at,
      messages: [
        { id: 'pending-' + at + '-other', dir: 'out', body: 'A different pending reply', status: 'queued', at: at - 5000, from: '', to: '+12525555006', via: 'bot' },
      ],
    }));
    const thread = await conv.get(key, { type: 'json' });
    // A real reply for a DIFFERENT send lands in memory.
    thread.messages.push({ id: 'msg-other-real', dir: 'out', body: 'Hi, thanks for reaching out?', status: 'sent', at, from: '+12525387760', to: '+12525555006', via: 'bot' });
    await botHook._test.saveThread(conv, thread);
    const stored = await conv.get(key, { type: 'json' });
    assert.strictEqual(stored.messages.length, 2, 'different pending message survives: ' + JSON.stringify(stored.messages));
    assert.ok(stored.messages.some((m) => String(m.id).startsWith('pending-')), 'the pending message is still there');
    assert.ok(stored.messages.some((m) => m.id === 'msg-other-real'), 'the real reply is still there');
  });

  botHook._test.reset();
  console.log('\ncc-bot-hook-status-truth-test: ' + passed + ' passed.');
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
