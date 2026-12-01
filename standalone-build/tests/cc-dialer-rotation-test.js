// Tests for dialer number rotation — XLeads 3X Dialer parity
// (Nov 28, 2026): persisted cursor, Best Choice area-code match,
// per-number daily cap + rest, sticky number per contact, excluded
// list, rotation-config actions, and the dial -> human-answer ->
// sticky -> next-dial loop through the real dialer + webhook.
// Run: node ~/workspace/standalone-build/tests/cc-dialer-rotation-test.js
'use strict';

const assert = require('assert');
const path = require('path');
const crypto = require('crypto');

const FN = path.join(__dirname, '..', '..', 'dashboard-src', 'netlify', 'functions');
const rotation = require(path.join(FN, 'dialer-rotation.js'));
const dialer = require(path.join(FN, 'cc-dialer-api.js'));
const voiceWebhook = require(path.join(FN, 'telnyx-voice-webhook.js'));
const lib = require(path.join(FN, 'telnyx-lib.js'));

const CAROLINA_POOL = lib.SENDER_POOLS.carolina.slice();
assert.strictEqual(CAROLINA_POOL.length, 5, 'Carolina pool is 5 numbers in telnyx-lib');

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

// In-memory Blobs stub (same surface as cc-dialer-test.js).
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

// Fake voice lib that ECHOES the requested `from` back on the leg —
// the real Telnyx lib does the same (createCall returns from: o.from),
// and the echo is what makes the sticky loop observable end to end.
function fakeVoice() {
  const calls = { created: [], agentLegs: [], hangups: [], bridges: [] };
  let n = 0;
  let a = 0;
  return {
    calls,
    async createCall(o) {
      n += 1;
      const id = 'call-' + n;
      calls.created.push({ id, ...o });
      return { callControlId: id, callLegId: 'leg-' + n, callSessionId: 'sess', from: o.from || '+13170000001', to: o.to };
    },
    async createAgentLeg(o) {
      a += 1;
      const id = 'agent-' + a;
      calls.agentLegs.push({ id, ...o });
      return { callControlId: id, callLegId: 'aleg-' + a, callSessionId: 'sess', from: o.from || '', to: o.sipUri };
    },
    async hangup(id) {
      calls.hangups.push(id);
      return { hungUp: true, callControlId: id };
    },
    async bridge(id, other) {
      calls.bridges.push([id, other]);
      return { bridged: true };
    },
  };
}

const ENV_KEYS = ['TELNYX_API_KEY', 'TELNYX_VOICE_APP_ID', 'TELNYX_PUBLIC_KEY', 'GATE_SECRET'];
const savedEnv = {};
function saveEnv() {
  for (const k of ENV_KEYS) savedEnv[k] = process.env[k];
}
function setVoiceEnv() {
  process.env.TELNYX_API_KEY = 'test-key';
  process.env.TELNYX_VOICE_APP_ID = 'test-voice-app';
}
function authHeaders() {
  process.env.GATE_SECRET = 'test-secret';
  const expiry = String(Math.floor(Date.now() / 1000) + 3600);
  const sig = crypto.createHmac('sha256', 'test-secret').update(expiry).digest('hex');
  return { cookie: 'lm_auth=' + expiry + '.' + sig };
}
function postEvent(body, headers) {
  return { httpMethod: 'POST', headers: headers || authHeaders(), body: JSON.stringify(body), queryStringParameters: {} };
}
function getEvent(action, headers) {
  return { httpMethod: 'GET', headers: headers || authHeaders(), queryStringParameters: { action } };
}

let dialerStore;
let enrollStore;
let fake;
function freshWorld() {
  dialerStore = memStore();
  enrollStore = memStore();
  fake = fakeVoice();
  dialer._test.reset();
  dialer._test.setStores({ dialer: dialerStore, enrollments: enrollStore });
  dialer._test.setVoiceLib(fake);
  voiceWebhook._test.reset();
  voiceWebhook._test.setVoiceLib(fake);
  delete process.env.TELNYX_PUBLIC_KEY;
}
async function getSession() {
  return dialerStore.get('session', { type: 'json' });
}
async function getRotation() {
  return rotation.loadState(dialerStore);
}
function carolinaLead(i) {
  return {
    name: 'Seller ' + i,
    phone: '252555' + String(2000 + i),
    address1: i + '00 Main St',
    city: 'Greenville',
    market: 'carolina',
  };
}
async function createAndStart(leadList) {
  const c = await dialer.handler(postEvent({ action: 'create-session', source: 'paste', leads: leadList }));
  assert.strictEqual(c.statusCode, 200, c.body);
  const s = await dialer.handler(postEvent({ action: 'start', agentSipUri: 'sip:agent@sip.telnyx.com' }));
  assert.strictEqual(s.statusCode, 200, s.body);
  return JSON.parse(s.body);
}
function wh(eventType, payload) {
  return voiceWebhook._test.applyCallEvent({ event_type: eventType, payload }, {});
}

const NOON = new Date('2026-11-28T12:00:00-05:00'); // ET day 2026-11-28

(async () => {
  saveEnv();
  setVoiceEnv();

  console.log('pickFrom — rotation + persisted cursor');
  await check('round-robin walks the pool and never restarts at pool[0]', async () => {
    const s = rotation.emptyState();
    const pool = ['+12525550001', '+12525550002', '+12525550003'];
    const picks = [];
    for (let i = 0; i < 4; i++) picks.push(rotation.pickFrom(s, { market: 'carolina', to: '2125550100', pool, now: NOON }).from);
    assert.deepStrictEqual(picks, ['+12525550001', '+12525550002', '+12525550003', '+12525550001']);
  });
  await check('a cold start resumes from the persisted cursor, not pool[0]', async () => {
    const store = memStore();
    const s = rotation.emptyState();
    const pool = CAROLINA_POOL;
    for (let i = 0; i < 6; i++) {
      rotation.pickFrom(s, { market: 'carolina', to: '2125550100', pool, now: NOON });
    }
    await rotation.saveState(store, s);
    // Fresh process: load the saved state and pick again.
    const reloaded = await rotation.loadState(store, NOON);
    const next = rotation.pickFrom(reloaded, { market: 'carolina', to: '2125550100', pool, now: NOON });
    assert.strictEqual(next.from, CAROLINA_POOL[1], '6 picks -> cursor 1; the 7th pick is pool[1], not pool[0]');
    assert.strictEqual(next.reason, 'rotation');
  });

  console.log('pickFrom — Best Choice area-code match');
  await check('a 252 recipient gets a 252 caller ID; a 317 recipient gets the 317 number', async () => {
    const s = rotation.emptyState();
    const pool = ['+12525550001', '+12525550002', '+13175550001'];
    const a = rotation.pickFrom(s, { market: 'carolina', to: '2525550100', pool, now: NOON });
    assert.strictEqual(a.reason, 'area-code');
    assert.ok(a.from.startsWith('+1252'), a.from);
    const b = rotation.pickFrom(s, { market: 'carolina', to: '3175550100', pool, now: NOON });
    assert.strictEqual(b.reason, 'area-code');
    assert.strictEqual(b.from, '+13175550001');
  });
  await check('no local number in the pool falls back to rotation, not an error', async () => {
    const s = rotation.emptyState();
    const pool = ['+12525550001', '+12525550002'];
    const p = rotation.pickFrom(s, { market: 'carolina', to: '2125550100', pool, now: NOON });
    assert.strictEqual(p.reason, 'rotation');
  });

  console.log('pickFrom — daily cap + rest');
  await check('a number at its cap is skipped; all capped falls back to least-called (cap-overflow)', async () => {
    const s = rotation.emptyState();
    s.dailyCap = 2;
    const pool = ['+12525550001', '+12525550002'];
    rotation.recordDial(s, '+12525550001', NOON);
    rotation.recordDial(s, '+12525550001', NOON);
    const p1 = rotation.pickFrom(s, { market: 'carolina', to: '2525550100', pool, now: NOON });
    assert.strictEqual(p1.from, '+12525550002', 'capped #1 rests, #2 is picked');
    rotation.recordDial(s, '+12525550002', NOON);
    rotation.recordDial(s, '+12525550002', NOON);
    const p2 = rotation.pickFrom(s, { market: 'carolina', to: '2525550100', pool, now: NOON });
    assert.strictEqual(p2.reason, 'cap-overflow', 'the cap is a guardrail, not a stop');
    assert.ok(pool.includes(p2.from));
  });
  await check('counts reset on a new ET day', async () => {
    const s = rotation.emptyState();
    s.dailyCap = 1;
    const pool = ['+12525550001'];
    rotation.recordDial(s, '+12525550001', NOON);
    const capped = rotation.pickFrom(s, { market: 'carolina', to: '2525550100', pool, now: NOON });
    assert.strictEqual(capped.reason, 'cap-overflow');
    const nextDay = new Date('2026-11-29T12:00:00-05:00');
    const fresh = rotation.pickFrom(s, { market: 'carolina', to: '2525550100', pool, now: nextDay });
    assert.strictEqual(fresh.reason, 'area-code', 'yesterday\'s counts do not cap today (area-code: the pool number is local)');
  });

  console.log('pickFrom — sticky number per contact');
  await check('a contact who answered keeps their number on the next dial', async () => {
    const s = rotation.emptyState();
    const pool = CAROLINA_POOL;
    rotation.recordAnswer(s, { phone: '2525550199', from: '+12523243038' });
    const p = rotation.pickFrom(s, { market: 'carolina', to: '2525550199', pool, now: NOON });
    assert.strictEqual(p.from, '+12523243038');
    assert.strictEqual(p.reason, 'sticky');
    // A different contact does NOT inherit the sticky number — their
    // pick is a plain area-code rotation pick, not a sticky one.
    const q = rotation.pickFrom(s, { market: 'carolina', to: '2525550188', pool, now: NOON });
    assert.strictEqual(q.reason, 'area-code');
  });
  await check('sticky loses to the daily cap and to the excluded list', async () => {
    const s = rotation.emptyState();
    s.dailyCap = 1;
    const pool = ['+12525550001', '+12525550002'];
    rotation.recordAnswer(s, { phone: '2525550199', from: '+12525550001' });
    rotation.recordDial(s, '+12525550001', NOON);
    const capped = rotation.pickFrom(s, { market: 'carolina', to: '2525550199', pool, now: NOON });
    assert.notStrictEqual(capped.from, '+12525550001', 'cap beats sticky');
    const s2 = rotation.emptyState();
    rotation.recordAnswer(s2, { phone: '2525550199', from: '+12525550001' });
    s2.excluded = ['+12525550001'];
    const excluded = rotation.pickFrom(s2, { market: 'carolina', to: '2525550199', pool, now: NOON });
    assert.notStrictEqual(excluded.from, '+12525550001', 'excluded beats sticky');
  });

  console.log('pickFrom — fail-closed + config');
  await check('empty pool throws; all-excluded throws', async () => {
    const s = rotation.emptyState();
    // Dec 1, 2026: the Indianapolis pool was filled with the five
    // 317s (Order 7af2799e) — use Kansas City (pool still empty).
    assert.throws(() => rotation.pickFrom(s, { market: 'kansascity', to: '8165550100', now: NOON }), /No sender numbers configured/);
    const s2 = rotation.emptyState();
    s2.excluded = CAROLINA_POOL.slice();
    assert.throws(() => rotation.pickFrom(s2, { market: 'carolina', to: '2525550100', now: NOON }), /are excluded/);
  });
  await check('setConfig validates cap + excluded and reports bad entries', async () => {
    const s = rotation.emptyState();
    assert.deepStrictEqual(rotation.setConfig(s, { dailyCap: 0 }).errors.length, 1);
    assert.deepStrictEqual(rotation.setConfig(s, { dailyCap: 501 }).errors.length, 1);
    assert.deepStrictEqual(rotation.setConfig(s, { dailyCap: 50 }).errors, []);
    assert.strictEqual(s.dailyCap, 50);
    assert.deepStrictEqual(rotation.setConfig(s, { excluded: ['junk'] }).errors.length, 1);
    assert.deepStrictEqual(rotation.setConfig(s, { excluded: ['+12525387760', '2523243038'] }).errors, []);
    assert.deepStrictEqual(s.excluded, ['+12525387760', '+12523243038']);
  });
  await check('normalizeState drops stale day counts and junk entries', async () => {
    const raw = {
      cursor: { carolina: 2 },
      counts: { '2026-11-27': { '+12525387760': 9 }, '2026-11-28': { '+12525387760': 3 } },
      sticky: { junk: '+12525387760', '12525550199': '+12523243038' },
      excluded: ['junk', '+12525387760'],
      dailyCap: 80,
    };
    const s = rotation.normalizeState(raw, NOON);
    assert.deepStrictEqual(s.counts, { '2026-11-28': { '+12525387760': 3 } });
    assert.strictEqual(s.sticky['12525550199'], '+12523243038');
    assert.strictEqual(s.sticky.junk, undefined);
    assert.deepStrictEqual(s.excluded, ['+12525387760']);
  });
  await check('summarize reports per-number today counts, capped flags, and sticky counts', async () => {
    const s = rotation.emptyState();
    s.dailyCap = 2;
    rotation.recordDial(s, '+12525387760', NOON);
    rotation.recordDial(s, '+12525387760', NOON);
    rotation.recordDial(s, '+12523243038', NOON);
    rotation.recordAnswer(s, { phone: '2525550199', from: '+12523243038' });
    const view = rotation.summarize(s, lib.SENDER_POOLS, NOON);
    assert.strictEqual(view.dailyCap, 2);
    assert.strictEqual(view.stickyCount, 1);
    const car = view.markets.find((m) => m.market === 'carolina');
    assert.strictEqual(car.numbers.length, 5);
    const n1 = car.numbers.find((n) => n.number === '+12525387760');
    assert.strictEqual(n1.today, 2);
    assert.strictEqual(n1.capped, true);
    const n2 = car.numbers.find((n) => n.number === '+12523243038');
    assert.strictEqual(n2.today, 1);
    assert.strictEqual(n2.capped, false);
    assert.strictEqual(n2.stickyFor, 1);
  });

  console.log('dialer integration — rotation picks land on the legs');
  freshWorld();
  await check('start dials 3 Carolina legs on 3 different pool numbers; counts persist', async () => {
    await createAndStart([carolinaLead(1), carolinaLead(2), carolinaLead(3), carolinaLead(4)]);
    assert.strictEqual(fake.calls.created.length, 3);
    const froms = fake.calls.created.map((c) => c.from);
    assert.strictEqual(new Set(froms).size, 3, 'three legs, three different caller IDs: ' + froms.join(','));
    for (const f of froms) assert.ok(CAROLINA_POOL.includes(f), f + ' is a Carolina pool number');
    assert.deepStrictEqual(froms, CAROLINA_POOL.slice(0, 3), 'rotation starts at pool[0] on a fresh state');
    const r = await getRotation();
    assert.strictEqual(r.cursor.carolina, 3);
    const today = rotation.todayKey(Date.now());
    assert.strictEqual(Object.values(r.counts[today] || {}).reduce((a, b) => a + b, 0), 3);
    const session = await getSession();
    for (const leg of Object.values(session.legs)) {
      assert.ok(leg.from, 'leg record carries from');
    }
  });
  await check('a second session continues the rotation instead of restarting at pool[0]', async () => {
    const stop = await dialer.handler(postEvent({ action: 'stop' }));
    assert.strictEqual(stop.statusCode, 200, stop.body);
    await createAndStart([carolinaLead(5), carolinaLead(6), carolinaLead(7)]);
    assert.strictEqual(fake.calls.created.length, 6);
    const froms = fake.calls.created.slice(3).map((c) => c.from);
    assert.deepStrictEqual(froms, CAROLINA_POOL.slice(3).concat([CAROLINA_POOL[0]]), 'cursor continued: pool[3], pool[4], pool[0]');
  });
  await check('publicSession activeLegs carry from for the dialer page slots', async () => {
    const res = await dialer.handler(getEvent('state'));
    assert.strictEqual(res.statusCode, 200, res.body);
    const body = JSON.parse(res.body);
    assert.ok(Array.isArray(body.session.activeLegs));
    assert.ok(body.session.activeLegs.length > 0);
    for (const leg of body.session.activeLegs) assert.ok(leg.from, 'activeLeg.from present');
    assert.ok(body.rotation, 'state action carries the rotation view');
    assert.strictEqual(body.rotation.markets.find((m) => m.market === 'carolina').numbers.length, 5);
  });

  console.log('webhook integration — human answer records sticky');
  freshWorld();
  await check('first human answer persists contact -> number; the next dial reuses it', async () => {
    await createAndStart([carolinaLead(1), carolinaLead(2), carolinaLead(3)]);
    const firstFroms = fake.calls.created.map((c) => c.from);
    // call-2 (Seller 2, 2525552002) answers as a human and wins.
    await wh('call.answered', { call_control_id: 'call-2' });
    const win = await wh('call.machine.detection.ended', { call_control_id: 'call-2', result: 'human' });
    assert.strictEqual(win.winner, 'call-2');
    const session = await getSession();
    const winnerFrom = session.legs['call-2'].from;
    assert.strictEqual(winnerFrom, firstFroms[1], 'winner leg carries its rotation pick');
    const r = await getRotation();
    assert.strictEqual(r.sticky[lib.phoneKey('2525552002')], winnerFrom, 'sticky recorded on first human answer');
    // New session with the same seller first: their dial reuses the
    // number they answered on, even though the cursor has moved on.
    const stop = await dialer.handler(postEvent({ action: 'stop' }));
    assert.strictEqual(stop.statusCode, 200, stop.body);
    await createAndStart([carolinaLead(2), carolinaLead(8), carolinaLead(9)]);
    const redo = fake.calls.created.slice(3);
    assert.strictEqual(redo[0].to, '+12525552002');
    assert.strictEqual(redo[0].from, winnerFrom, 'sticky number reused for the returning seller');
  });

  console.log('rotation-state / rotation-config actions');
  freshWorld();
  await check('rotation-state returns the pool view; rotation-config saves cap + excluded; bad input 400s', async () => {
    const st = await dialer.handler(getEvent('rotation-state'));
    assert.strictEqual(st.statusCode, 200, st.body);
    const view = JSON.parse(st.body).rotation;
    assert.strictEqual(view.dailyCap, 80);
    assert.strictEqual(view.markets.find((m) => m.market === 'carolina').numbers.length, 5);
    const bad = await dialer.handler(postEvent({ action: 'rotation-config', dailyCap: 0 }));
    assert.strictEqual(bad.statusCode, 400, bad.body);
    const bad2 = await dialer.handler(postEvent({ action: 'rotation-config', excluded: ['not-a-number'] }));
    assert.strictEqual(bad2.statusCode, 400, bad2.body);
    const ok = await dialer.handler(postEvent({ action: 'rotation-config', dailyCap: 50, excluded: ['+12525387760'] }));
    assert.strictEqual(ok.statusCode, 200, ok.body);
    const saved = JSON.parse(ok.body).rotation;
    assert.strictEqual(saved.dailyCap, 50);
    assert.deepStrictEqual(saved.excluded, ['+12525387760']);
    const r = await getRotation();
    assert.strictEqual(r.dailyCap, 50);
    assert.deepStrictEqual(r.excluded, ['+12525387760']);
  });
  await check('rotation actions reject unauthenticated calls', async () => {
    const res = await dialer.handler({ httpMethod: 'GET', headers: {}, queryStringParameters: { action: 'rotation-state' } });
    assert.strictEqual(res.statusCode, 401);
  });

  console.log('\n' + passed + ' rotation checks passed.');
})().catch(() => {
  process.exitCode = 1;
});
