'use strict';
/* Dec 13, 2026 — buyer inbound thread wipe: (904) 909-9479 texted
   Jacksonville buyer number (904) 561-1969 5:08 PM ET "Hey there!
   Intersted in that block home in 32209". Webhook stored + alerted,
   then Amber hook reload-then-save on lagging Blobs overwrote thread
   empty. Fix: Amber never runs on buyer numbers; reload paths merge
   known inbound/market/ourNumber; saveThread refuses to shrink. */
const assert = require('node:assert/strict');
const hook = require('./netlify/functions/cc-bot-hook');
const webhook = require('./netlify/functions/telnyx-webhook');
let n = 0;
const t = async (name, fn) => { await fn(); n++; console.log('ok -', name); };

function lagStore(existing, nullReads) {
  const data = new Map(Object.entries(existing || {}));
  let reads = 0;
  return {
    data,
    async get(key) {
      if (key !== 'index' && reads < nullReads) { reads++; return null; }
      const v = data.get(key);
      return v ? JSON.parse(JSON.stringify(v)) : null;
    },
    async set(key, val) { data.set(key, JSON.parse(val)); },
  };
}
const KEY = '19049099479';
const MSG = { id: 'msg-buyer-1', body: 'Hey there! Intersted in that block home in 32209', at: Date.parse('2026-12-13T22:08:00Z'), from: '+19049099479', to: '+19045611969' };

(async () => {
  await t('buyer inbound: Amber gated, message/market/ourNumber survive lagging reads', async () => {
    const conv = lagStore({}, 99); // every thread read lags null
    const enroll = lagStore({}, 0);
    hook._test.setStores({ conversations: conv, enrollments: enroll });
    try {
      const r = await hook.processInbound(KEY, {}, MSG);
      assert.equal(r.action, 'buyer-inbound');
      assert.equal(r.botCalled, false);
      const saved = conv.data.get(KEY);
      assert.ok(saved, 'thread saved');
      assert.equal(saved.messages.length, 1);
      assert.equal(saved.messages[0].body, MSG.body);
      assert.equal(saved.market, 'florida');
      assert.equal(saved.ourNumber, '+19045611969');
    } finally { hook._test.reset(); }
  });

  await t('saveThread refuses shrink: empty+botLog save vs lagging existing record', async () => {
    const existing = { phone: '+19049099479', key: KEY, name: '', market: 'florida', ourNumber: '+19045611969', unread: 1, updatedAt: MSG.at, messages: [{ id: MSG.id, dir: 'in', body: MSG.body, at: MSG.at, from: MSG.from, to: MSG.to }] };
    const conv = lagStore({ [KEY]: existing, index: { updatedAt: 1, threads: { [KEY]: { phone: existing.phone, preview: MSG.body, lastAt: MSG.at } } } }, 2);
    const empty = { phone: '+19049099479', key: KEY, name: '', market: '', unread: 0, updatedAt: Date.now(), messages: [], botLog: [{ at: Date.now(), type: 'bot-error', decision: 'bot-error: x' }] };
    await hook._test.saveThread(conv, empty);
    const saved = conv.data.get(KEY);
    assert.equal(saved.messages.length, 1, 'stored message not wiped');
    assert.equal(saved.market, 'florida');
  });

  await t('webhook handler: buyer number inbound stored, bot hook NOT called', async () => {
    const conv = lagStore({ index: { updatedAt: 1, threads: {} } }, 0);
    let hookCalls = 0;
    webhook._test.setStoreFactory(() => conv);
    webhook._test.setBotHook(async () => { hookCalls++; return { handled: true }; });
    delete process.env.TELNYX_PUBLIC_KEY;
    try {
      const evt = { data: { event_type: 'message.received', payload: { id: 'msg-buyer-2', text: MSG.body, received_at: '2026-12-13T22:08:00Z', from: { phone_number: '+19049099479' }, to: [{ phone_number: '+19045611969' }] } } };
      const res = await webhook.handler({ httpMethod: 'POST', headers: {}, body: JSON.stringify(evt) });
      assert.equal(res.statusCode, 200);
      assert.equal(hookCalls, 0);
      const saved = conv.data.get(KEY);
      assert.equal(saved.messages.length, 1);
      assert.equal(saved.market, 'florida');
      assert.equal(saved.ourNumber, '+19045611969');
    } finally { webhook._test.reset(); }
  });

  await t('other buyer numbers get market labels', async () => {
    for (const [to, market] of [['+12058809829', 'alabama'], ['+12527511885', 'carolina'], ['+13174636743', 'indianapolis']]) {
      const conv = lagStore({ index: { updatedAt: 1, threads: {} } }, 0);
      const r = await webhook._test.applyEvent(conv, { event_type: 'message.received', payload: { id: 'm-' + market, text: 'hi', from: { phone_number: '+15551234567' }, to: [{ phone_number: to }] } });
      assert.equal(r.handled, true);
      assert.equal(conv.data.get('15551234567').market, market, to);
    }
  });

  console.log(`\n${n}/${n} buyer-inbound-wipe regression checks passed`);
})().catch((e) => { console.error(e); process.exit(1); });
