// seller-followup-306090-regression.js — Day 30/60/90/120/150/180 seller follow-ups
// (Troy, Dec 15, 2026). Run: node seller-followup-306090-regression.js
'use strict';
const assert = require('assert');
const cfg = require('./netlify/functions/cc-workflows-config');
const store = require('./netlify/functions/cc-workflows-store');
const engine = require('./netlify/functions/cc-workflow-engine');

class FakeStore {
  constructor() { this.data = new Map(); }
  async get(key, opts) {
    if (!this.data.has(key)) return null;
    const v = this.data.get(key);
    return opts && opts.type === 'json' ? JSON.parse(v) : v;
  }
  async set(key, val) { this.data.set(key, String(val)); }
  async delete(key) { this.data.delete(key); }
  async list() { return { blobs: [...this.data.keys()].map((key) => ({ key })) }; }
}
let enFake, convFake, sent;
function reset() {
  enFake = new FakeStore(); convFake = new FakeStore(); sent = [];
  store._test.setStoreFactory(() => new FakeStore());
  engine._test.reset();
  engine._test.setStores({ enrollments: enFake, conversations: convFake });
  engine._test.setRandom(() => 0);
  engine._test.setAppointmentsList(async () => []);
  engine._test.setSendSms(async ({ market, to, body }) => {
    sent.push({ market, to, body });
    return { id: 'test-' + sent.length, from: '+13175550000' };
  });
}
const DAY = 86400000;
const T0 = Date.UTC(2026, 11, 14, 17, 0, 0); // Mon Dec 14, 2026 noon ET
let passed = 0, failed = 0;
async function check(name, fn) {
  try { await fn(); passed++; console.log('  PASS ' + name); }
  catch (e) { failed++; console.log('  FAIL ' + name + ' — ' + e.message); }
}
async function firstText(phone, marketTag) {
  await engine.enroll({ phone, firstName: 'Sam', address1: '1 Main St', city: 'Indianapolis', tags: [marketTag || 'indianapolis sms', 'lead - sms'] }, {});
  const r = await engine.tick(T0, {});
  assert.strictEqual(sent.length, 1, JSON.stringify(r.results));
  return r;
}
const recOf = (phone) => JSON.parse(enFake.data.get(phone.replace(/\D/g, '')));

(async () => {
  await check('config: 30/60/90/120/150/180 on 4 active markets only, Alex copy, no Buyers/company', async () => {
    for (const id of ['indianapolis', 'carolina', 'alabama', 'florida']) {
      assert.deepStrictEqual(cfg.WORKFLOWS[id].followUps.map((f) => f.day), [30, 60, 90, 120, 150, 180], id);
      for (const f of cfg.WORKFLOWS[id].followUps) {
        assert.ok(/Alex/.test(f.text) && !/buyers|direct property/i.test(f.text), f.text);
        assert.deepStrictEqual(store.scanTemplate(f.text), []);
      }
    }
    for (const id of ['kansascity', 'cleveland']) assert.deepStrictEqual(cfg.WORKFLOWS[id].followUps, [], id);
    const eff = store.resolveWorkflows(null).map;
    assert.strictEqual(eff.carolina.followUps.length, 6);
    // Florida reopened Dec 19, 2026: stored doc with followUps:[] (from
    // its inactive period) must heal to the full cadence on resolve.
    const healed = store.resolveWorkflows({ workflows: { florida: { id: 'florida', tag: 'florida sms', status: 'published', followUps: [] } } }).map.florida;
    assert.deepStrictEqual(healed.followUps.map((f) => f.day), [30, 60, 90, 120, 150, 180], 'florida stored [] heals');
    assert.ok(/Reply OUT to opt out\.$/.test(store.renderFollowUpFrom(eff.alabama, 180, { firstName: 'Sam', address1: '1 Main St' })));
  });

  await check('cadence: nothing before Day 30, then 30/60/90/120/150/180, shared counter, done after 180', async () => {
    reset();
    await firstText('+13175550101');
    assert.ok(recOf('+13175550101').followUp, 'anchored at first send');
    await engine.tick(T0 + 29 * DAY, {});
    assert.strictEqual(sent.length, 1, 'no early follow-up');
    let r = await engine.tick(T0 + 30 * DAY, {});
    assert.strictEqual(sent.length, 2);
    assert.ok(/circling back/.test(sent[1].body) && /Reply OUT/.test(sent[1].body), sent[1].body);
    assert.strictEqual(r.results.find((x) => x.market === 'indianapolis').action, 'follow-up-sent');
    await engine.tick(T0 + 31 * DAY, {});
    assert.strictEqual(sent.length, 2, 'no repeat of Day 30');
    await engine.tick(T0 + 60 * DAY, {});
    assert.strictEqual(sent.length, 3);
    assert.ok(/quick call this week/.test(sent[2].body), sent[2].body);
    await engine.tick(T0 + 91 * DAY, {}); // Day 90 was Sunday; Monday sends
    assert.strictEqual(sent.length, 4);
    assert.ok(/close the loop/.test(sent[3].body), sent[3].body);
    await engine.tick(T0 + 120 * DAY, {});
    assert.strictEqual(sent.length, 5);
    assert.ok(/has anything changed/.test(sent[4].body), sent[4].body);
    await engine.tick(T0 + 150 * DAY, {});
    assert.strictEqual(sent.length, 6);
    assert.ok(/leave it alone/.test(sent[5].body), sent[5].body);
    await engine.tick(T0 + 182 * DAY, {}); // Day 180 was Saturday evening window edge; Monday sends
    assert.strictEqual(sent.length, 7);
    assert.ok(/Final check-in/.test(sent[6].body), sent[6].body);
    assert.strictEqual(recOf('+13175550101').followUp.done, true);
    await engine.tick(T0 + 210 * DAY, {});
    assert.strictEqual(sent.length, 7, 'nothing after Day 180');
    const counters = [...enFake.data.keys()].filter((k) => k.startsWith('counter-'));
    assert.ok(counters.length >= 7, 'follow-ups bump the shared daily counter: ' + counters.join(','));
  });

  await check('replied seller gets no follow-up', async () => {
    reset();
    await firstText('+13175550102');
    const key = '13175550102';
    const thread = JSON.parse(convFake.data.get(key));
    thread.messages.push({ id: 'in1', dir: 'in', body: 'maybe', at: T0 + DAY, status: 'received' });
    convFake.data.set(key, JSON.stringify(thread));
    await engine.tick(T0 + 30 * DAY, {});
    assert.strictEqual(sent.length, 1);
    assert.strictEqual(recOf('+13175550102').followUp.endedReason, 'replied');
  });

  await check('sealed/DNC seller gets no follow-up', async () => {
    reset();
    await firstText('+13175550103');
    const rec = recOf('+13175550103');
    rec.dnd = true; rec.tags.push('dnc'); rec.sealedAt = T0 + DAY; rec.sealReason = 'opt-out';
    enFake.data.set('13175550103', JSON.stringify(rec));
    await engine.tick(T0 + 30 * DAY, {});
    assert.strictEqual(sent.length, 1);
    assert.strictEqual(recOf('+13175550103').followUp.endedReason, 'sealed');
  });

  await check('bad-number seller gets no follow-up', async () => {
    reset();
    await firstText('+13175550104');
    const rec = recOf('+13175550104');
    rec.tags.push('bad-number');
    enFake.data.set('13175550104', JSON.stringify(rec));
    await engine.tick(T0 + 30 * DAY, {});
    assert.strictEqual(sent.length, 1);
    assert.strictEqual(recOf('+13175550104').followUp.endedReason, 'bad-number');
  });

  await check('booked seller gets no follow-up', async () => {
    reset();
    await firstText('+13175550105');
    engine._test.setAppointmentsList(async () => [{ id: 'a1', phone: '+13175550105', startMs: T0 + 31 * DAY }]);
    await engine.tick(T0 + 30 * DAY, {});
    assert.strictEqual(sent.length, 1);
    assert.strictEqual(recOf('+13175550105').followUp.endedReason, 'booked');
  });

  await check('florida first text anchors 30-180 cadence (active Dec 19)', async () => {
    reset();
    await firstText('+19045550107', 'florida sms');
    assert.strictEqual(sent[0].market, 'florida');
    assert.deepStrictEqual(recOf('+19045550107').followUp.days, [30, 60, 90, 120, 150, 180]);
    await engine.tick(T0 + 30 * DAY, {});
    assert.strictEqual(sent.length, 2, 'florida Day-30 follow-up sends');
    assert.strictEqual(sent[1].market, 'florida');
  });

  await check('no retro: pre-cadence sent record (no anchor) never follow-up blasted', async () => {
    reset();
    await firstText('+13175550108');
    const rec = recOf('+13175550108');
    delete rec.followUp; // as a seller texted before cadence shipped
    enFake.data.set('13175550108', JSON.stringify(rec));
    await engine.tick(T0 + 180 * DAY, {});
    assert.strictEqual(sent.length, 1, 'no retro follow-up');
  });

  await check('Sunday window closed: due follow-up waits', async () => {
    reset();
    await firstText('+13175550106');
    await engine.tick(T0 + 90 * DAY, {}); // Sunday
    assert.strictEqual(sent.length, 1, 'no Sunday send (30/60 also held by window order)');
  });

  await check('builder save keeps cadence days locked, spam copy falls back to seed', async () => {
    const eff = store.resolveWorkflows({ workflows: { indianapolis: {
      id: 'indianapolis', tag: 'indianapolis sms', status: 'published',
      followUps: [{ day: 2, text: 'hi' }, { day: 30, text: 'we buy houses for cash' }, { day: 60, text: 'Hi {{first_name}}, Alex — edited.' }],
    } } }).map.indianapolis;
    assert.deepStrictEqual(eff.followUps.map((f) => f.day), [30, 60, 90, 120, 150, 180]);
    assert.ok(/circling back/.test(eff.followUps[0].text), 'spam copy healed to seed');
    assert.ok(/edited/.test(eff.followUps[1].text), 'clean edit kept');
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
