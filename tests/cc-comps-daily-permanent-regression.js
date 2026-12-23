'use strict';
/* Dec 23 permanent-daily comps guard (Troy: "make sure that's
   permanent and it works every single day, same way every day").
   Pins: scheduled processor exists + schedule in netlify.toml,
   schedule-only, both gates, one house/invocation, daily cap,
   approved-only completion, screen trio stored labeled, listed
   PASS, listing not-checked never approves, dedupe of complete,
   heartbeat in ledger, no strong-consistency store. */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const lib = require('../netlify/functions/cc-reliability-lib');
const integ = require('../netlify/functions/cc-reliability-integrate');
const sched = require('../netlify/functions/cc-comps-scheduled');
const root = path.join(__dirname, '..');
function memStore() {
  const m = {};
  return { get: async k => (m[k] ? JSON.parse(JSON.stringify(m[k])) : null),
    setJSON: async (k, v) => { m[k] = JSON.parse(JSON.stringify(v)); }, _m: m };
}
const anchor = { verifiedSold: true, amount: 120000, date: '2026-11-01', address: '9 Comp St', source: 'county' };
const approvedPayload = { status: 'ok', best3: [anchor, anchor, anchor],
  arv: 150000, mao: 80000, lao: 56000, valuationApproved: true, confidence: 'high' };
let n = 0; const t = (name, fn) => { fn(); n++; console.log('ok', name); };

(async () => {
  // 1. Schedule wired in netlify.toml, function file exists.
  const toml = fs.readFileSync(path.join(root, 'netlify.toml'), 'utf8');
  t('netlify.toml schedules cc-comps-scheduled every 20 min', () => {
    assert.match(toml, /\[functions\."cc-comps-scheduled"\]\s*\n\s*schedule = "\*\/20 \* \* \* \*"/);
    assert.ok(fs.existsSync(path.join(root, 'netlify/functions/cc-comps-scheduled.js')));
    assert.ok(lib.JOBS.some(j => j.id === 'comps-queue'));
  });
  t('no strong-consistency store anywhere in reliability path', () => {
    for (const f of ['cc-reliability-lib.js', 'cc-reliability-integrate.js', 'cc-comps-scheduled.js']) {
      const src = fs.readFileSync(path.join(root, 'netlify/functions', f), 'utf8');
      assert.ok(!/getStore\([^)]*consistency\s*:\s*['"]strong['"]/.test(src), f);
    }
  });

  const schedEvent = { headers: { 'x-nf-event': 'schedule' } };
  // 2. Direct HTTP refused.
  let res = await sched.runScheduled({ headers: {} },
    { env: { RELIABILITY_LIVE: '1', COMPS_QUEUE_LIVE: '1' }, store: memStore() });
  t('direct HTTP call refused 403', () => assert.equal(res.statusCode, 403));

  // 3. Reliability gate closed: no run, no store writes.
  let store = memStore(); let runnerCalls = 0;
  res = await sched.runScheduled(schedEvent,
    { env: {}, store, runner: async () => { runnerCalls++; return approvedPayload; } });
  t('reliability gate closed = no run, no writes, no spend', () => {
    assert.equal(JSON.parse(res.body).reason, 'live_gate_closed');
    assert.equal(runnerCalls, 0); assert.deepEqual(store._m, {});
  });

  // 4. Comps gate closed: heartbeat records, runner never called.
  store = memStore();
  await integ.autoEnqueue([{ address: '1 Good St, Indianapolis, IN 46208' }],
    { env: { RELIABILITY_LIVE: '1' }, store });
  res = await sched.runScheduled(schedEvent,
    { env: { RELIABILITY_LIVE: '1' }, store, runner: async () => { runnerCalls++; return approvedPayload; } });
  let state = await lib.loadState(store);
  t('comps gate closed = heartbeat only, zero comps spend', () => {
    assert.equal(JSON.parse(res.body).reason, 'comps_queue_gate_closed');
    assert.equal(runnerCalls, 0);
    assert.equal(state.queue.items[0].status, 'awaiting');
    assert.ok(state.ledger.runs.some(r => r.job === 'comps-queue' && r.status === 'completed'));
  });

  // 5. Both gates open: ONE house per invocation, approved completes.
  const env = { RELIABILITY_LIVE: '1', COMPS_QUEUE_LIVE: '1' };
  await integ.autoEnqueue([{ address: '2 Second St, Indianapolis, IN 46208' }], { env, store });
  res = await sched.runScheduled(schedEvent,
    { env, store, runner: async () => { runnerCalls++; return approvedPayload; } });
  state = await lib.loadState(store);
  t('one house per invocation, approved exact3 completes with trio', () => {
    assert.equal(JSON.parse(res.body).processed, 1);
    const done = state.queue.items.find(i => i.address.startsWith('1 Good'));
    assert.equal(done.status, 'complete'); assert.equal(done.arv, 150000);
    assert.equal(done.mao, 80000); assert.equal(done.lao, 56000); assert.equal(done.approved, true);
    assert.equal(state.queue.items.find(i => i.address.startsWith('2 Second')).status, 'awaiting');
    assert.equal(state.queue.daily.count, 1);
  });

  // 6. Screen trio stored labeled, never complete.
  res = await sched.runScheduled(schedEvent, { env, store, runner: async () => ({
    status: 'ok', best3: [anchor], arv: 140000, mao: 88000, lao: 61600,
    valuationApproved: false, doNotStamp: true, confidence: 'low' }) });
  state = await lib.loadState(store);
  t('screen numbers stored labeled, status review, arv null', () => {
    const item = state.queue.items.find(i => i.address.startsWith('2 Second'));
    assert.equal(item.status, 'review'); assert.equal(item.arv, null);
    assert.equal(item.screenArv, 140000); assert.equal(item.screenMao, 88000);
    assert.equal(item.screenLao, 61600); assert.match(item.reason, /not approved/);
  });

  // 7. Daily cap stops spend.
  store = memStore();
  await integ.autoEnqueue([{ address: '3 Cap St, Indianapolis, IN 46208' }], { env, store });
  state = await lib.loadState(store);
  state.queue.daily = { date: new Date().toISOString().slice(0, 10), count: 72 };
  await lib.saveQueue(store, state);
  runnerCalls = 0;
  res = await sched.runScheduled(schedEvent,
    { env, store, runner: async () => { runnerCalls++; return approvedPayload; } });
  t('daily cap reached = no run, no spend', () => {
    assert.equal(JSON.parse(res.body).reason, 'daily_cap_reached');
    assert.equal(runnerCalls, 0);
  });

  // 8. Runner: listed PASS and listing not-checked never approve.
  const mkHandler = listing => async (ev) => {
    const body = JSON.parse(ev.body);
    assert.match(ev.headers.cookie, /^lm_auth=\d+\.[0-9a-f]{64}$/);
    return { statusCode: 200, body: JSON.stringify(body.mode === 'listing'
      ? { status: 'ok', listing } : approvedPayload) };
  };
  const runnerEnv = { GATE_SECRET: 'test-secret' };
  let runner = sched.makeRunner(schedEvent,
    { env: runnerEnv, geminiHandler: mkHandler({ status: 'active', listed: true }) });
  let mapped = integ.mapCompsResult(await runner({ address: '4 Listed St' }));
  t('listed house never approves (PASS)', () => {
    assert.equal(mapped.approved, false); assert.match(mapped.fallback, /listed/);
  });
  runner = sched.makeRunner(schedEvent,
    { env: runnerEnv, geminiHandler: mkHandler({ status: 'not-checked', listed: false }) });
  mapped = integ.mapCompsResult(await runner({ address: '5 Unchecked St' }));
  t('listing not-checked never approves, never fake-clear', () => {
    assert.equal(mapped.approved, false); assert.match(mapped.fallback, /listing not checked/);
  });
  runner = sched.makeRunner(schedEvent,
    { env: runnerEnv, geminiHandler: mkHandler({ status: 'not-found', listed: false }) });
  mapped = integ.mapCompsResult(await runner({ address: '6 Clear St' }));
  t('approved + listing not-found approves', () => assert.equal(mapped.approved, true));
  runner = sched.makeRunner(schedEvent, { env: {}, geminiHandler: mkHandler({ status: 'not-found' }) });
  const noSecret = await runner({ address: '7 NoSecret St' });
  t('missing auth secret fails closed', () => assert.match(noSecret.error, /auth_secret_missing/));

  // 9. Dedupe: fresh complete not re-queued/re-spent.
  store = memStore();
  await integ.autoEnqueue([{ address: '8 Done St, Indianapolis, IN 46208' }], { env, store });
  await sched.runScheduled(schedEvent, { env, store, runner: async () => approvedPayload });
  const again = await integ.autoEnqueue([{ address: '8 Done St, Indianapolis, IN 46208' }], { env, store });
  state = await lib.loadState(store);
  t('fresh complete deduped, no re-spend queue entry', () => {
    assert.equal(again.enqueued, 0); assert.equal(state.queue.items.length, 1);
  });

  // 10. Metrics expose due/oldest/today for daily dashboard.
  const m = lib.dailyMetrics(state.queue, state.ledger, new Date());
  t('daily metrics carry dueNow/oldest/compsToday + comps job', () => {
    assert.equal(m.compsToday, 1); assert.ok('dueNow' in m); assert.ok('oldestAwaitingHours' in m);
    assert.ok(m.jobs.some(j => j.id === 'comps-queue'));
  });

  console.log(n + '/' + n + ' PASS');
})().catch(e => { console.error(e); process.exit(1); });
