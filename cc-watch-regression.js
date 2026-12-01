/* Command Center always-on monitoring watchers regression.
 * Run: node cc-watch-regression.js   (from ~/workspace/dashboard-src/)
 * Pure Node — no network, no live data. Exit 0 = all pass.
 *
 * What it proves (netlify/functions/cc-watch-lib.js + cc-watch.js):
 *  1. Each watcher's trigger condition fires (send-gap, stale-status,
 *     failure-rate, bot-silence, conv-sync).
 *  2. Healthy state stays silent (recent send, delivered message,
 *     low failure rate, decided inbound, present thread).
 *  3. Dedupe: a second scan raises no repeat flag and sends no
 *     repeat push for an already-open flag.
 *  4. Auto-resolve on recovery (send lands, status advances, rate
 *     recovers, reply arrives, thread appears).
 *  5. Fail-soft: a dead retry store / throwing workflows provider
 *     never throws the scan; the other watchers still run.
 *  6. The scheduled handler's auth gate (401 without a secret,
 *     200 on the scheduler shape).
 */
'use strict';
var lib = require('./netlify/functions/cc-watch-lib');
var watchFn = require('./netlify/functions/cc-watch');

var passed = 0, failed = 0;
function ok(cond, label) {
  if (cond) { passed++; }
  else { failed++; console.log('FAIL: ' + label); }
}

// Tue Dec 1, 2026, 11:30 AM ET == 16:30 UTC (in the send window).
var NOW = Date.UTC(2026, 11, 1, 16, 30, 0);
var TODAY = '2026-12-01';

// ---- fake Blobs store ----
function fakeStore() {
  var map = new Map();
  return {
    _map: map,
    get: async function (key, opts) {
      var v = map.get(key);
      if (v == null) return null;
      if (opts && opts.type === 'json') { try { return JSON.parse(v); } catch (e) { return null; } }
      return v;
    },
    set: async function (key, value) { map.set(key, String(value)); },
    list: async function () { return { blobs: Array.from(map.keys()) }; },
  };
}
function throwingStore() {
  return {
    get: async function () { throw new Error('store dead'); },
    set: async function () { throw new Error('store dead'); },
    list: async function () { throw new Error('store dead'); },
  };
}

var pushes = [];
function install(env) {
  lib._test.reset();
  pushes = [];
  lib._test.setStores(env);
  lib._test.setPushNotify(async function (payload) {
    pushes.push(payload);
    return { sent: 1 };
  });
}

function workflowsProvider(list) {
  return async function () { return { list: list }; };
}
var CAROLINA = {
  id: 'carolina', name: 'Carolina SMS', status: 'published',
  window: { days: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'], start: '11:00', end: '17:00' },
  dripPerDay: 300,
};

function baseEnv() {
  return {
    conversations: fakeStore(),
    enrollments: fakeStore(),
    notifications: fakeStore(),
    retryQueue: fakeStore(),
    workflows: workflowsProvider([CAROLINA]),
  };
}
async function setIndex(env, enrollments, counter) {
  await env.enrollments.set('index', JSON.stringify({ enrollments: enrollments || {} }));
  if (counter) await env.enrollments.set('counter-' + TODAY, JSON.stringify(counter));
}
async function setEnrollRecord(env, key, rec) {
  await env.enrollments.set(key, JSON.stringify(rec));
}
async function setThread(env, key, thread) {
  thread.key = key;
  await env.conversations.set(key, JSON.stringify(thread));
  var idx = await env.conversations.get('index', { type: 'json' });
  var threads = (idx && idx.threads) || {};
  threads[key] = { key: key };
  await env.conversations.set('index', JSON.stringify({ threads: threads }));
}
function msg(id, dir, at, extra) {
  var m = { id: id, dir: dir, at: at, body: 'x', status: 'sent' };
  if (extra) for (var k in extra) m[k] = extra[k];
  return m;
}
async function openFlags(env) {
  var rec = await env.notifications.get('flags', { type: 'json' });
  var flags = (rec && rec.flags) || [];
  return flags.filter(function (f) { return f.status === 'open'; });
}

/* ---------- 0. ET helpers ---------- */
(function () {
  ok(lib._test.etWallToUtcMs('2026-12-01', 8, 10) === Date.UTC(2026, 11, 1, 13, 10),
    'etWallToUtcMs: 8:10 AM ET Dec 1 2026 is 13:10 UTC (EST)');
  // Overnight inbound (2 AM ET) is due 8:10 AM ET the same morning.
  var inbound2am = Date.UTC(2026, 11, 1, 7, 0, 0); // 02:00 ET
  ok(lib._test.botReplyDueAt(inbound2am) === Date.UTC(2026, 11, 1, 13, 10),
    'botReplyDueAt: 2 AM inbound is due 8:10 AM ET');
  // In-hours inbound is due 10 min after arrival.
  var inbound1130 = Date.UTC(2026, 11, 1, 16, 30, 0);
  ok(lib._test.botReplyDueAt(inbound1130) === inbound1130 + 10 * 60000,
    'botReplyDueAt: in-hours inbound is due +10 min');
  ok(lib.BOT_REPLY_WINDOW_MINUTES === 10, 'reply window is 10 min');
  ok(lib.SEND_GAP_MINUTES === 2, 'send-gap threshold is 2 min');
  ok(lib.FAILURE_RATE_THRESHOLD === 0.10, 'failure-rate threshold is 10%');
  ok(lib.FAILURE_BURST_COUNT === 5, 'failure burst threshold is 5 in 30 min');
})();

async function main() {
  /* ---------- 1. send-gap ---------- */
  var env = baseEnv();
  install(env);
  await setIndex(env, {
    '9195550001': { market: 'carolina', stage: 'queued' },
    '9195550002': { market: 'carolina', stage: 'queued' },
    '9195550003': { market: 'carolina', stage: 'queued' },
    '9195550004': { market: 'carolina', stage: 'queued' },
    '9195550005': { market: 'carolina', stage: 'queued' },
  }, { markets: { carolina: 10 } });
  var s1 = await lib.scanAll({ now: NOW }, null);
  ok(s1.watchers.sendGap.flagged === 1, 'send-gap fires with a quiet queue (no sends all window)');
  ok(pushes.length === 1 && pushes[0].type === 'watch-send-gap', 'send-gap pushes once on the new flag');
  ok((await openFlags(env)).some(function (f) { return f.type === 'send-gap'; }),
    'send-gap flag is open in cc-notifications');
  // Dedupe: second scan, same episode — no new flag, no repeat push.
  var s1b = await lib.scanAll({ now: NOW + 60000 }, null);
  ok(s1b.watchers.sendGap.flagged === 0, 'send-gap does not re-flag an open flag');
  ok(pushes.length === 1, 'send-gap does not re-push an open flag');
  // Auto-resolve: a send lands.
  await setThread(env, '9195550001', {
    phone: '+19195550001', name: 'Gap Seller', market: 'carolina',
    messages: [msg('m-out-1', 'out', NOW + 60000, { status: 'sent' })],
  });
  var s1c = await lib.scanAll({ now: NOW + 120000 }, null);
  ok(s1c.watchers.sendGap.resolved === 1, 'send-gap auto-resolves when a send lands');
  ok((await openFlags(env)).filter(function (f) { return f.type === 'send-gap'; }).length === 0,
    'send-gap flag leaves the open list after a send');

  // Healthy: a send 1 min ago stays silent.
  env = baseEnv();
  install(env);
  await setIndex(env, { '9195550001': { market: 'carolina', stage: 'queued' } },
    { markets: { carolina: 10 } });
  await setThread(env, '9195550001', {
    phone: '+19195550001', name: 'Healthy', market: 'carolina',
    messages: [msg('m-out-1', 'out', NOW - 60000, { status: 'sent' })],
  });
  var s1d = await lib.scanAll({ now: NOW }, null);
  ok(s1d.watchers.sendGap.flagged === 0 && pushes.length === 0,
    'send-gap stays silent when the last send was 1 min ago');

  // Outside the window: quiet queue is not a gap (5:30 PM ET).
  env = baseEnv();
  install(env);
  await setIndex(env, { '9195550001': { market: 'carolina', stage: 'queued' } },
    { markets: { carolina: 10 } });
  var s1e = await lib.scanAll({ now: Date.UTC(2026, 11, 1, 22, 30, 0) }, null);
  ok(s1e.watchers.sendGap.flagged === 0, 'send-gap stays silent outside the window');

  // An open watchdog engine-stall flag for the same market suppresses
  // the early warning (same episode, already escalated).
  env = baseEnv();
  install(env);
  await setIndex(env, { '9195550001': { market: 'carolina', stage: 'queued' } },
    { markets: { carolina: 10 } });
  await env.notifications.set('flags', JSON.stringify({ flags: [{
    id: 'stall-1', type: 'engine-stall', key: 'engine-stall:carolina',
    market: 'carolina', flaggedAt: NOW - 300000, status: 'open', preview: 'x',
  }] }));
  var s1f = await lib.scanAll({ now: NOW }, null);
  ok(s1f.watchers.sendGap.flagged === 0 && s1f.watchers.sendGap.skippedStallOpen === 1,
    'send-gap skips a market with an open engine-stall flag (no double-flag)');

  /* ---------- 2. stale-status ---------- */
  env = baseEnv();
  install(env);
  await setIndex(env, { '2525550100': { market: 'carolina', stage: 'sent' } },
    { markets: { carolina: 62 } });
  await setEnrollRecord(env, '2525550100', {
    key: '2525550100', market: 'carolina', stage: 'sent',
    sentAt: NOW - 10 * 60000, messageId: 'msg-kevin-1',
  });
  await setThread(env, '2525550100', {
    phone: '+12525550100', name: 'Kevin Johnson', market: 'carolina',
    messages: [msg('msg-kevin-1', 'out', NOW - 10 * 60000, { status: 'queued', body: 'Hi Kevin' })],
  });
  var s2 = await lib.scanAll({ now: NOW }, null);
  ok(s2.watchers.staleStatus.flagged === 1, 'stale-status fires: record sent, thread still Queued 10 min on');
  ok(pushes.length === 1 && pushes[0].type === 'watch-stale-status',
    'stale-status pushes once on the new flag');
  var staleFlag = (await openFlags(env)).find(function (f) { return f.type === 'stale-status'; });
  ok(staleFlag && staleFlag.messageId === 'msg-kevin-1' && staleFlag.key === '2525550100',
    'stale-status flag carries the record key + message id');
  // Dedupe + auto-resolve: the message advances to delivered.
  var s2b = await lib.scanAll({ now: NOW + 60000 }, null);
  ok(s2b.watchers.staleStatus.flagged === 0 && pushes.length === 1,
    'stale-status does not re-flag an open flag');
  await setThread(env, '2525550100', {
    phone: '+12525550100', name: 'Kevin Johnson', market: 'carolina',
    messages: [msg('msg-kevin-1', 'out', NOW - 10 * 60000, { status: 'delivered', body: 'Hi Kevin' })],
  });
  var s2c = await lib.scanAll({ now: NOW + 120000 }, null);
  ok(s2c.watchers.staleStatus.resolved === 1, 'stale-status auto-resolves when the message advances');

  // Grace: sent 1 min ago, still queued — webhook lag, not stale.
  env = baseEnv();
  install(env);
  await setIndex(env, { '2525550101': { market: 'carolina', stage: 'sent' } },
    { markets: { carolina: 62 } });
  await setEnrollRecord(env, '2525550101', {
    key: '2525550101', market: 'carolina', stage: 'sent',
    sentAt: NOW - 60000, messageId: 'msg-fresh-1',
  });
  await setThread(env, '2525550101', {
    phone: '+12525550101', name: 'Fresh', market: 'carolina',
    messages: [msg('msg-fresh-1', 'out', NOW - 60000, { status: 'queued' })],
  });
  var s2d = await lib.scanAll({ now: NOW }, null);
  ok(s2d.watchers.staleStatus.flagged === 0,
    'stale-status stays silent inside the 5-min webhook grace');

  /* ---------- 3. failure-rate ---------- */
  env = baseEnv();
  install(env);
  // Dec 1 Carolina shape: 21 failed / 93 attempts (23%).
  var failMsgs = [];
  for (var i = 0; i < 21; i++) {
    failMsgs.push(msg('f-' + i, 'out', NOW - (i + 1) * 60000,
      { status: 'failed', failureCode: i < 12 ? '30007' : '30006', failureReason: (i < 12 ? '30007: ' : '30006: ') + 'carrier block' }));
  }
  for (var j = 0; j < 63; j++) failMsgs.push(msg('s-' + j, 'out', NOW - (j + 1) * 60000, { status: 'sent' }));
  for (var k = 0; k < 9; k++) failMsgs.push(msg('q-' + k, 'out', NOW - (k + 1) * 60000, { status: 'queued' }));
  await setThread(env, '2525550200', {
    phone: '+12525550200', name: 'Carolina Batch', market: 'carolina', messages: failMsgs,
  });
  var s3 = await lib.scanAll({ now: NOW }, null);
  ok(s3.watchers.failureRate.flagged === 1, 'failure-rate fires at 21/93 (23% > 10%)');
  var frFlag = (await openFlags(env)).find(function (f) { return f.type === 'failure-rate'; });
  ok(frFlag && frFlag.rate > 0.2 && frFlag.failed === 21 && frFlag.attempts === 93,
    'failure-rate flag carries rate + counts (21/93)');
  ok(frFlag && frFlag.topCodes && frFlag.topCodes.join(',').indexOf('30007') !== -1,
    'failure-rate flag carries the top Telnyx error codes (30007)');
  ok(pushes.length === 1, 'failure-rate pushes once on the new flag');
  // Dedupe: same rate on the next scan — no new flag, no repeat push.
  var s3b = await lib.scanAll({ now: NOW + 60000 }, null);
  ok(s3b.watchers.failureRate.flagged === 0 && pushes.length === 1,
    'failure-rate does not re-flag / re-push an open flag');
  // Worsening: rate crosses 25% — exactly one more push, then never again.
  var moreFails = [];
  for (var m2 = 0; m2 < 10; m2++) {
    moreFails.push(msg('f2-' + m2, 'out', NOW + 60000 - m2 * 1000,
      { status: 'failed', failureCode: '30007', failureReason: '30007: carrier block' }));
  }
  var t3 = await env.conversations.get('2525550200', { type: 'json' });
  t3.messages = t3.messages.concat(moreFails);
  await env.conversations.set('2525550200', JSON.stringify(t3));
  var s3c = await lib.scanAll({ now: NOW + 120000 }, null);
  ok(s3c.watchers.failureRate.worsened === 1 && pushes.length === 2,
    'failure-rate pushes once more when the rate worsens past 25%');
  var s3d = await lib.scanAll({ now: NOW + 180000 }, null);
  ok(pushes.length === 2, 'failure-rate does not push a third time on the same worsened flag');

  // Healthy: 5% failure rate stays silent.
  env = baseEnv();
  install(env);
  var okMsgs = [];
  for (var a = 0; a < 2; a++) okMsgs.push(msg('hf-' + a, 'out', NOW - 60000, { status: 'failed', failureCode: '30006', failureReason: '30006: landline' }));
  for (var b = 0; b < 38; b++) okMsgs.push(msg('hs-' + b, 'out', NOW - 60000, { status: 'sent' }));
  await setThread(env, '2525550201', {
    phone: '+12525550201', name: 'Healthy Market', market: 'carolina', messages: okMsgs,
  });
  var s3e = await lib.scanAll({ now: NOW }, null);
  ok(s3e.watchers.failureRate.flagged === 0 && pushes.length === 0,
    'failure-rate stays silent at 2/40 (5%)');

  // Burst: 5 failures in 30 min on only 6 attempts trips the burst
  // rule even though the day-rate rule needs >= 10 attempts.
  env = baseEnv();
  install(env);
  var burstMsgs = [];
  for (var c = 0; c < 5; c++) {
    burstMsgs.push(msg('bf-' + c, 'out', NOW - (c + 1) * 60000,
      { status: 'failed', failureCode: '30007', failureReason: '30007: carrier block' }));
  }
  burstMsgs.push(msg('bs-0', 'out', NOW - 60000, { status: 'sent' }));
  await setThread(env, '2525550202', {
    phone: '+12525550202', name: 'Burst Market', market: 'carolina', messages: burstMsgs,
  });
  var s3f = await lib.scanAll({ now: NOW }, null);
  ok(s3f.watchers.failureRate.flagged === 1,
    'failure-rate fires on >= 5 failures in 30 min even with < 10 attempts');

  /* ---------- 4. bot-silence ---------- */
  env = baseEnv();
  install(env);
  await setThread(env, '3175550300', {
    phone: '+13175550300', name: 'Silent Seller', market: 'indianapolis',
    messages: [msg('in-1', 'in', NOW - 15 * 60000, { body: 'Yes I want to sell', status: undefined })],
    botLog: [],
  });
  var s4 = await lib.scanAll({ now: NOW }, null);
  ok(s4.watchers.botSilence.flagged === 1, 'bot-silence fires: 15-min-old inbound, no decision, no reply');
  ok(pushes.length === 1 && pushes[0].type === 'watch-bot-silence',
    'bot-silence pushes once on the new flag');
  // Auto-resolve: the bot replies.
  var t4 = await env.conversations.get('3175550300', { type: 'json' });
  t4.messages.push(msg('out-1', 'out', NOW + 60000, { via: 'bot', replyTo: 'in-1', body: 'Great, when works?' }));
  await env.conversations.set('3175550300', JSON.stringify(t4));
  var s4b = await lib.scanAll({ now: NOW + 120000 }, null);
  ok(s4b.watchers.botSilence.resolved === 1, 'bot-silence auto-resolves when a reply lands');

  // A bot-local decision counts — no flag.
  env = baseEnv();
  install(env);
  await setThread(env, '3175550301', {
    phone: '+13175550301', name: 'Decided', market: 'indianapolis',
    messages: [msg('in-2', 'in', NOW - 15 * 60000, { body: 'How much?', status: undefined })],
    botLog: [{ at: NOW - 14 * 60000, type: 'bot-local', decision: 'bot-local: replied', messageId: 'in-2' }],
  });
  var s4c = await lib.scanAll({ now: NOW }, null);
  ok(s4c.watchers.botSilence.flagged === 0, 'bot-silence stays silent when the bot decided (bot-local)');

  // A bot-error trail is NOT a decision — still flags (that is the silence).
  env = baseEnv();
  install(env);
  await setThread(env, '3175550302', {
    phone: '+13175550302', name: 'Errored', market: 'indianapolis',
    messages: [msg('in-3', 'in', NOW - 15 * 60000, { body: 'Call me', status: undefined })],
    botLog: [{ at: NOW - 14 * 60000, type: 'bot-error', decision: 'bot-error: LLM timeout', messageId: 'in-3' }],
  });
  var s4d = await lib.scanAll({ now: NOW }, null);
  ok(s4d.watchers.botSilence.flagged === 1,
    'bot-silence fires when the only trail is a bot-error (errors are not decisions)');

  // Retry path still working: a fresh retry entry suppresses the flag.
  env = baseEnv();
  install(env);
  await setThread(env, '3175550303', {
    phone: '+13175550303', name: 'Retrying', market: 'indianapolis',
    messages: [msg('in-4', 'in', NOW - 15 * 60000, { body: 'I am interested', status: undefined })],
    botLog: [],
  });
  await env.retryQueue.set('3175550303', JSON.stringify({
    key: '3175550303', messageId: 'in-4', body: 'I am interested', at: NOW - 5 * 60000, attempts: 1,
  }));
  var s4e = await lib.scanAll({ now: NOW }, null);
  ok(s4e.watchers.botSilence.flagged === 0 && s4e.watchers.botSilence.skippedRetryPending === 1,
    'bot-silence stays silent while the retry queue is still working the inbound');

  // Out-of-hours: a 2 AM inbound is not due at 3 AM; it IS due at 8:30 AM.
  env = baseEnv();
  install(env);
  await setThread(env, '3175550304', {
    phone: '+13175550304', name: 'Overnight', market: 'indianapolis',
    messages: [msg('in-5', 'in', Date.UTC(2026, 11, 1, 7, 0, 0), { body: 'Text me', status: undefined })],
    botLog: [],
  });
  var s4f = await lib.scanAll({ now: Date.UTC(2026, 11, 1, 8, 0, 0) }, null); // 3 AM ET
  ok(s4f.watchers.botSilence.flagged === 0, 'bot-silence stays silent overnight before the 8 AM window');
  var s4g = await lib.scanAll({ now: Date.UTC(2026, 11, 1, 13, 30, 0) }, null); // 8:30 AM ET
  ok(s4g.watchers.botSilence.flagged === 1, 'bot-silence fires at 8:30 AM for an overnight inbound still undecided');

  // DND thread: the bot is correctly silent — no flag.
  env = baseEnv();
  install(env);
  await setThread(env, '3175550305', {
    phone: '+13175550305', name: 'Sealed', market: 'indianapolis', dnd: true,
    messages: [msg('in-6', 'in', NOW - 15 * 60000, { body: 'Stop texting', status: undefined })],
    botLog: [],
  });
  var s4h = await lib.scanAll({ now: NOW }, null);
  ok(s4h.watchers.botSilence.flagged === 0, 'bot-silence stays silent on a DND thread');

  /* ---------- 5. conv-sync ---------- */
  env = baseEnv();
  install(env);
  await setIndex(env, { '2525550400': { market: 'carolina', stage: 'sent' } },
    { markets: { carolina: 63 } });
  await setEnrollRecord(env, '2525550400', {
    key: '2525550400', market: 'carolina', stage: 'sent',
    sentAt: NOW - 19 * 60000, messageId: 'msg-kevin-2',
  });
  // No thread record at all — the Kevin Johnson case.
  var s5 = await lib.scanAll({ now: NOW }, null);
  ok(s5.watchers.convSync.flagged === 1, 'conv-sync fires: enrollment sent, no thread exists');
  ok(pushes.length === 1 && pushes[0].type === 'watch-conv-sync-missing',
    'conv-sync pushes once on the new flag');
  var s5b = await lib.scanAll({ now: NOW + 60000 }, null);
  ok(s5b.watchers.convSync.flagged === 0 && pushes.length === 1,
    'conv-sync does not re-flag an open flag');
  // Auto-resolve: the thread appears with its message.
  await setThread(env, '2525550400', {
    phone: '+12525550400', name: 'Kevin Johnson', market: 'carolina',
    messages: [msg('msg-kevin-2', 'out', NOW - 19 * 60000, { status: 'delivered' })],
  });
  var s5c = await lib.scanAll({ now: NOW + 120000 }, null);
  ok(s5c.watchers.convSync.resolved === 1, 'conv-sync auto-resolves when the thread appears');

  // Thread present with messages: silent.
  env = baseEnv();
  install(env);
  await setIndex(env, { '2525550401': { market: 'carolina', stage: 'sent' } },
    { markets: { carolina: 63 } });
  await setThread(env, '2525550401', {
    phone: '+12525550401', name: 'Present', market: 'carolina',
    messages: [msg('m-p-1', 'out', NOW - 60000, { status: 'sent' })],
  });
  var s5d = await lib.scanAll({ now: NOW }, null);
  ok(s5d.watchers.convSync.flagged === 0, 'conv-sync stays silent when the thread exists');

  /* ---------- 6. fail-soft ---------- */
  env = baseEnv();
  env.retryQueue = throwingStore(); // dead retry store
  install(env);
  await setThread(env, '3175550300', {
    phone: '+13175550300', name: 'Silent Seller', market: 'indianapolis',
    messages: [msg('in-1', 'in', NOW - 15 * 60000, { body: 'Yes I want to sell', status: undefined })],
    botLog: [],
  });
  var s6 = await lib.scanAll({ now: NOW }, null);
  ok(s6.ok === true && s6.watchers.botSilence.flagged === 1,
    'fail-soft: a dead retry store does not break the scan; bot-silence still fires');
  ok(!s6.watchers.botSilence.error, 'fail-soft: bot-silence reports no error with a dead retry store');

  env = baseEnv();
  env.workflows = async function () { throw new Error('workflows store dead'); };
  install(env);
  await setThread(env, '3175550300', {
    phone: '+13175550300', name: 'Silent Seller', market: 'indianapolis',
    messages: [msg('in-1', 'in', NOW - 15 * 60000, { body: 'Yes I want to sell', status: undefined })],
    botLog: [],
  });
  var s6b = await lib.scanAll({ now: NOW }, null);
  ok(s6b.ok === true && s6b.watchers.botSilence.flagged === 1,
    'fail-soft: a throwing workflows provider does not break the other watchers');
  ok(s6b.errors.some(function (e) { return e.indexOf('workflows:') === 0; }),
    'fail-soft: the workflows failure is recorded in the summary errors');

  // Push failure is fail-soft too: a throwing push never breaks a scan.
  env = baseEnv();
  install(env);
  lib._test.setPushNotify(async function () { throw new Error('FCM down'); });
  await setIndex(env, { '9195550001': { market: 'carolina', stage: 'queued' } },
    { markets: { carolina: 10 } });
  var s6c = await lib.scanAll({ now: NOW }, null);
  ok(s6c.ok === true && s6c.watchers.sendGap.flagged === 1,
    'fail-soft: a throwing push never breaks the scan or the flag');

  /* ---------- 7. handler auth gate ---------- */
  process.env.CC_TICK_SECRET = 'test-secret-123';
  env = baseEnv();
  install(env);
  var h1 = await watchFn.handler({ headers: {}, body: '' });
  ok(h1.statusCode === 401, 'handler refuses a call with no secret (401)');
  var h2 = await watchFn.handler({
    headers: { 'x-nf-event': 'schedule' },
    body: JSON.stringify({ next_run: '2026-12-01T16:31:00Z' }),
  });
  ok(h2.statusCode === 200, 'handler accepts the scheduler shape (200)');
  var h2body = JSON.parse(h2.body);
  ok(h2body.ok === true && h2body.watchers && h2body.watchers.sendGap,
    'handler returns the five-watcher summary');
  var h3 = await watchFn.handler({
    headers: { 'x-cc-tick-secret': 'wrong' }, body: '',
  });
  ok(h3.statusCode === 401, 'handler refuses a wrong secret (401)');
  delete process.env.CC_TICK_SECRET;
  var h4 = await watchFn.handler({
    headers: { 'x-nf-event': 'schedule' },
    body: JSON.stringify({ next_run: '2026-12-01T16:31:00Z' }),
  });
  ok(h4.statusCode === 503, 'handler fails closed (503) when CC_TICK_SECRET is unset');
}

main().then(function () {
  lib._test.reset();
  console.log('cc-watch gate: ' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
}).catch(function (e) {
  console.error('cc-watch gate crashed:', e);
  process.exit(1);
});
