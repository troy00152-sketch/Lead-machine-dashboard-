'use strict';
/*
 * conversations-server-actions-regression.js — Command Center
 * Conversations server pass (Dec 1, 2026, fresh HL inventory pass).
 *
 * Covers the server contract the HTML pass will call — no network,
 * no sends, no Blobs writes outside in-memory fakes:
 *   A. delete-thread: removes the thread record + its index entry,
 *      leaves the enrollment/contact record alone; idempotent.
 *   B. archive-thread: hides from the default list, stays visible
 *      with ?includeArchived=1, still opens via the thread action;
 *      unarchive restores it; messages are never wiped.
 *   C. Opportunity on the thread action: attaches the contact's row
 *      from the LIVE cc-data getOpportunities feed (in-process call
 *      to cc-data's handler, faked here) — phone match, contactId
 *      match, open-beats-closed — plus pipelineId, stageId and the
 *      pipeline's full stage list for the Edit modal; unavailable
 *      fields (owner, source, expectedCloseDate, tags, createdBy)
 *      come back null, never invented; null when no row matches,
 *      when the feed fails, or when the feed is too slow (5s race)
 *      — the thread still opens. The local 'cc-opportunities'
 *      store is NOT read (the board never reads it, nothing writes
 *      to it).
 *   D. lastManualAt: the last MANUAL outbound timestamp (kind
 *      'manual', stamped by the composer send). Bot replies
 *      (via 'bot'), engine first texts (no kind) and notes never
 *      count; every index writer carries the line and every
 *      exported lastManualAtOf agrees on the same fixtures.
 *   E. The composer send stamps kind 'manual' on the stored message
 *      and passes an optional body.from through to sendSms.
 *   F. note (Internal Comment mode): appends {kind:'note', body, at,
 *      via:'manual'} to an existing thread — sends nothing, bumps
 *      no unread, changes no preview; a phone with no thread gets
 *      {ok:false, error:'No thread for this number.'} and nothing
 *      is created.
 *
 * Run: node conversations-server-actions-regression.js
 */
const assert = require('assert');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

const ROOT = __dirname;
const FN = path.join(ROOT, 'netlify', 'functions');

const api = require(path.join(FN, 'cc-conversations-api.js'));
const botHook = require(path.join(FN, 'cc-bot-hook.js'));
const samStore = require(path.join(FN, 'cc-sam-store.js'));
const clientMod = require(path.join(FN, 'cc-client.js'));
const enrollApi = require(path.join(FN, 'cc-enroll-api.js'));
const webhook = require(path.join(FN, 'telnyx-webhook.js'));
const engine = require(path.join(FN, 'cc-workflow-engine.js'));
const texter = require(path.join(FN, 'cc-missed-call-texter.js'));
const mirror = require(path.join(FN, 'cc-mirror-import.js'));

const apiSrc = fs.readFileSync(path.join(FN, 'cc-conversations-api.js'), 'utf8');
const webhookSrc = fs.readFileSync(path.join(FN, 'telnyx-webhook.js'), 'utf8');
const engineSrc = fs.readFileSync(path.join(FN, 'cc-workflow-engine.js'), 'utf8');
const botHookSrc = fs.readFileSync(path.join(FN, 'cc-bot-hook.js'), 'utf8');
const samStoreSrc = fs.readFileSync(path.join(FN, 'cc-sam-store.js'), 'utf8');
const clientSrc = fs.readFileSync(path.join(FN, 'cc-client.js'), 'utf8');
const texterSrc = fs.readFileSync(path.join(FN, 'cc-missed-call-texter.js'), 'utf8');
const mirrorSrc = fs.readFileSync(path.join(FN, 'cc-mirror-import.js'), 'utf8');
const enrollSrc = fs.readFileSync(path.join(FN, 'cc-enroll-api.js'), 'utf8');

let passed = 0;
let failed = 0;
const failures = [];
async function check(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log('  PASS ' + name);
  } catch (e) {
    failed += 1;
    failures.push(name + ': ' + e.message);
    console.log('  FAIL ' + name + ' — ' + e.message);
  }
}

// ---- in-memory fakes (cc-status-truth-test.js pattern) ----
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
    async delete(key) {
      data.delete(key);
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
function noAuthHeaders() {
  return { cookie: '' };
}

let conv;
let enroll;
// Fake cc-data feed (in-process handler stand-in): the thread action
// calls cc-data's getOpportunities handler, so tests inject rows in
// the normalizeFullOpp shape instead of touching HL. The default is
// an empty feed; opportunity tests override it per check.
let ccDataFeed = { ok: true, pipelines: [], opportunities: [] };
let ccDataSeenEvent = null;
let ccDataBehavior = 'ok'; // 'ok' | 'throw' | 'non200' | 'hang'
function setCcDataFake() {
  api._test.setCcData({
    handler: async (fakeEvent) => {
      ccDataSeenEvent = fakeEvent;
      if (ccDataBehavior === 'throw') throw new Error('HL down');
      if (ccDataBehavior === 'non200') return { statusCode: 400, body: JSON.stringify({ ok: false, error: 'unknown client' }) };
      if (ccDataBehavior === 'hang') return new Promise(() => {});
      return { statusCode: 200, body: JSON.stringify(ccDataFeed) };
    },
  });
}
function freshStores() {
  conv = memStore();
  enroll = memStore();
  ccDataFeed = { ok: true, pipelines: [], opportunities: [] };
  ccDataSeenEvent = null;
  ccDataBehavior = 'ok';
  api._test.setStoreFactory(() => conv);
  api._test.setEnrollStoreFactory(() => enroll);
  setCcDataFake();
  api._test.setWatchdog({ listFlags: async () => ({ flags: [] }), dismissFlag: async () => {} });
  api._test.setDnd({ getState: async () => null, setChannels: async () => ({}) });
  api._test.setSmsSender(async () => ({ id: 'sm-test-1', from: '+12525551234', segments: 1 }));
  api._test.setMessageLookup(async () => ({}));
}
function resetApi() {
  api._test.setStoreFactory(null);
  api._test.setEnrollStoreFactory(null);
  api._test.setCcData(null);
  api._test.setOppFeedTimeoutMs(null);
  api._test.setWatchdog(null);
  api._test.setDnd(null);
  api._test.setSmsSender(null);
  api._test.setMessageLookup(null);
  delete process.env.GATE_SECRET;
}
async function callApi(query, body, headers) {
  const event = {
    httpMethod: body ? 'POST' : 'GET',
    headers: headers || authHeaders(),
    queryStringParameters: query || {},
    body: body ? JSON.stringify(body) : null,
  };
  const res = await api.handler(event);
  return { status: res.statusCode, body: JSON.parse(res.body) };
}
async function seedThread(key, messages, extra) {
  const thread = Object.assign({
    key,
    phone: '+1' + key,
    name: 'Test Seller',
    market: 'carolina',
    unread: 0,
    updatedAt: 1000,
    messages: messages || [],
  }, extra || {});
  await conv.set(key, JSON.stringify(thread));
  const idx = (await conv.get('index', { type: 'json' })) || { updatedAt: 0, threads: {} };
  idx.threads[key] = {
    phone: thread.phone, name: thread.name, market: thread.market,
    // The seeded lastAt is the newest message's at unless the caller
    // passes lastAt explicitly (the archive test seeds B newer).
    preview: '', lastAt: (extra && extra.lastAt) || 1000, lastDir: 'in', lastStatus: '', unread: thread.unread || 0,
  };
  idx.updatedAt = Date.now();
  await conv.set('index', JSON.stringify(idx));
  return thread;
}
async function readIndex() {
  return (await conv.get('index', { type: 'json' })) || { threads: {} };
}

const KEY_A = '13175551234'; // +1 317-555-1234
const KEY_B = '12525559876'; // +1 252-555-9876

(async () => {
  console.log('— A. delete-thread —');

  await check('delete removes the thread record + index entry, leaves the enrollment', async () => {
    freshStores();
    try {
      await seedThread(KEY_A, [
        { id: 'm1', dir: 'in', body: 'Hi, I want to sell', at: 1000 },
        { id: 'm2', dir: 'out', body: 'Thanks — when can we talk?', at: 2000, kind: 'manual' },
      ]);
      await enroll.set(KEY_A, JSON.stringify({ phone: '+13175551234', name: 'Test Seller', market: 'carolina', tags: ['dayton sms'] }));
      const res = await callApi({}, { action: 'delete-thread', phone: '+13175551234' });
      assert.strictEqual(res.status, 200, 'status ' + res.status + ': ' + JSON.stringify(res.body));
      assert.strictEqual(res.body.ok, true);
      assert.strictEqual(await conv.get(KEY_A), null, 'thread record must be gone');
      const idx = await readIndex();
      assert.strictEqual(idx.threads[KEY_A], undefined, 'index entry must be gone');
      const kept = await enroll.get(KEY_A, { type: 'json' });
      assert.ok(kept && kept.name === 'Test Seller', 'enrollment/contact record must survive the delete');
    } finally { resetApi(); }
  });

  await check('delete is idempotent; missing/invalid phone is a 400; unauthenticated is a 401', async () => {
    freshStores();
    try {
      const again = await callApi({}, { action: 'delete-thread', phone: '+13175551234' });
      assert.strictEqual(again.status, 200, 'second delete of a gone thread still ok');
      assert.strictEqual(again.body.ok, true);
      const noPhone = await callApi({}, { action: 'delete-thread' });
      assert.strictEqual(noPhone.status, 400);
      const badPhone = await callApi({}, { action: 'delete-thread', phone: 'not-a-phone' });
      assert.strictEqual(badPhone.status, 400);
      const anon = await callApi({}, { action: 'delete-thread', phone: '+13175551234' }, noAuthHeaders());
      assert.strictEqual(anon.status, 401);
    } finally { resetApi(); }
  });

  console.log('— B. archive-thread —');

  await check('archive hides from the default list but the thread action still returns it', async () => {
    freshStores();
    try {
      await seedThread(KEY_A, [{ id: 'm1', dir: 'in', body: 'hello', at: 1000 }], { unread: 1 });
      await seedThread(KEY_B, [{ id: 'm2', dir: 'in', body: 'hi', at: 2000 }], { unread: 2, lastAt: 2000 });
      const res = await callApi({}, { action: 'archive-thread', phone: '+13175551234', archived: true });
      assert.strictEqual(res.status, 200, JSON.stringify(res.body));
      assert.strictEqual(res.body.ok, true);
      assert.strictEqual(res.body.archived, true);
      const stored = await conv.get(KEY_A, { type: 'json' });
      assert.strictEqual(stored.archived, true, 'thread record carries archived:true');
      assert.strictEqual(stored.messages.length, 1, 'archive never wipes messages');
      const idx = await readIndex();
      assert.strictEqual(idx.threads[KEY_A].archived, true, 'index entry mirrors the flag');
      const list = await callApi({ action: 'threads' });
      assert.strictEqual(list.status, 200);
      assert.deepStrictEqual(list.body.threads.map((t) => t.key), [KEY_B], 'default list excludes the archived thread');
      assert.strictEqual(list.body.unreadTotal, 2, 'unreadTotal counts only the shown list');
      const all = await callApi({ action: 'threads', includeArchived: '1' });
      assert.deepStrictEqual(all.body.threads.map((t) => t.key), [KEY_B, KEY_A], 'includeArchived=1 brings it back, still newest-first');
      assert.strictEqual(all.body.threads.find((t) => t.key === KEY_A).archived, true);
      const open = await callApi({ action: 'thread', phone: '+13175551234' });
      assert.strictEqual(open.status, 200);
      assert.strictEqual(open.body.thread.archived, true, 'direct open still returns an archived thread');
      assert.strictEqual(open.body.thread.messages.length, 1);
    } finally { resetApi(); }
  });

  await check('unarchive restores the thread to the default list', async () => {
    freshStores();
    try {
      await seedThread(KEY_A, [{ id: 'm1', dir: 'in', body: 'hello', at: 1000 }]);
      await callApi({}, { action: 'archive-thread', phone: '+13175551234', archived: true });
      const res = await callApi({}, { action: 'archive-thread', phone: '+13175551234', archived: false });
      assert.strictEqual(res.status, 200);
      assert.strictEqual(res.body.archived, false);
      const list = await callApi({ action: 'threads' });
      assert.deepStrictEqual(list.body.threads.map((t) => t.key), [KEY_A]);
      const stored = await conv.get(KEY_A, { type: 'json' });
      assert.strictEqual(stored.archived, false);
      const idx = await readIndex();
      assert.strictEqual(idx.threads[KEY_A].archived, false, 'index mirror clears too');
    } finally { resetApi(); }
  });

  await check('archive of a phone with no conversation is a 400 and creates nothing', async () => {
    freshStores();
    try {
      const res = await callApi({}, { action: 'archive-thread', phone: '+13175551234', archived: true });
      assert.strictEqual(res.status, 400);
      assert.strictEqual(await conv.get(KEY_A), null, 'no empty archived shell is created');
      const idx = await readIndex();
      assert.strictEqual(idx.threads[KEY_A], undefined);
    } finally { resetApi(); }
  });

  await check('a plain send to an archived thread does not unarchive it', async () => {
    freshStores();
    try {
      await seedThread(KEY_A, [{ id: 'm1', dir: 'in', body: 'hello', at: 1000 }]);
      await callApi({}, { action: 'archive-thread', phone: '+13175551234', archived: true });
      const sent = await callApi({}, { action: 'send', phone: '+13175551234', body: 'Following up' });
      assert.strictEqual(sent.status, 200, JSON.stringify(sent.body));
      const stored = await conv.get(KEY_A, { type: 'json' });
      assert.strictEqual(stored.archived, true, 'saveThread merge must not drop the archived flag');
      const idx = await readIndex();
      assert.strictEqual(idx.threads[KEY_A].archived, true);
    } finally { resetApi(); }
  });

  console.log('— C. opportunity on the thread action —');

  // Feed rows in the normalizeFullOpp shape (cc-data.js:508-527):
  // stage/pipeline names already resolved, status lowercased,
  // contactPhone enriched. The payload's `pipelines` array carries
  // the stage lists the Edit modal's dropdown is fed from.
  const ACQ_PIPE = 'OwXzzBtm5hCsMwBnimwK';
  const OFFER_SENT_STAGE = 'a431002a-56cf-490f-b548-78dc7cf77eec';
  const UNDER_CONTRACT_STAGE = 'd2e292c5-57ac-49b1-92a8-76e4765d1ef0';
  const NEW_STAGE = '92a35b8d-5fa6-44bf-b9f6-cf7745639cab';
  const ACQ_PIPELINE = {
    id: ACQ_PIPE, name: 'Acquisitions',
    stages: [
      { id: NEW_STAGE, name: 'New', position: 0 },
      { id: OFFER_SENT_STAGE, name: 'Offer Sent', position: 1 },
      { id: UNDER_CONTRACT_STAGE, name: 'Under Contract', position: 2 },
      { id: '82299243-38c5-461a-a298-ee4f9e4525ea', name: 'Closed', position: 3 },
    ],
  };

  await check('opportunity attaches by phone, open beats newer closed, ids + stages included', async () => {
    freshStores();
    try {
      await seedThread(KEY_A, [{ id: 'm1', dir: 'in', body: 'hello', at: 1000 }]);
      ccDataFeed = {
        ok: true,
        pipelines: [ACQ_PIPELINE],
        opportunities: [
          {
            id: 'opp-1', name: 'Acme Deal', address: '12 Main St',
            stage: 'Offer Sent', stageId: OFFER_SENT_STAGE,
            pipeline: 'Acquisitions', pipelineId: ACQ_PIPE,
            status: 'open', monetaryValue: 42000, contactId: '',
            contactPhone: '+1 (317) 555-1234',
            createdAt: '2026-11-20T00:00:00.000Z', updatedAt: '2026-11-25T00:00:00.000Z',
          },
          {
            id: 'opp-2', name: 'Stale Lost Deal', address: '',
            stage: 'Under Contract', stageId: UNDER_CONTRACT_STAGE,
            pipeline: 'Acquisitions', pipelineId: ACQ_PIPE,
            status: 'lost', monetaryValue: 99999, contactId: '',
            contactPhone: '+13175551234',
            createdAt: '2026-11-21T00:00:00.000Z', updatedAt: '2026-11-30T00:00:00.000Z',
          },
          {
            id: 'opp-3', name: 'Somebody Else', address: '',
            stage: 'Offer Sent', stageId: OFFER_SENT_STAGE,
            pipeline: 'Acquisitions', pipelineId: ACQ_PIPE,
            status: 'open', monetaryValue: 1000, contactId: '',
            contactPhone: '+12525559876',
            createdAt: '2026-11-20T00:00:00.000Z', updatedAt: '2026-11-20T00:00:00.000Z',
          },
        ],
      };
      const res = await callApi({ action: 'thread', phone: '+13175551234' });
      assert.strictEqual(res.status, 200, JSON.stringify(res.body));
      assert.deepStrictEqual(res.body.opportunity, {
        name: 'Acme Deal',
        pipeline: 'Acquisitions',
        pipelineId: ACQ_PIPE,
        stage: 'Offer Sent',
        stageId: OFFER_SENT_STAGE,
        stages: [
          { id: NEW_STAGE, name: 'New' },
          { id: OFFER_SENT_STAGE, name: 'Offer Sent' },
          { id: UNDER_CONTRACT_STAGE, name: 'Under Contract' },
          { id: '82299243-38c5-461a-a298-ee4f9e4525ea', name: 'Closed' },
        ],
        status: 'open',
        value: 42000,
        owner: null,
        source: null,
        expectedCloseDate: null,
        tags: null,
        createdBy: null,
        createdAt: '2026-11-20T00:00:00.000Z',
      });
      // The feed is read in-process through cc-data's handler with
      // a synthesized getOpportunities event carrying the real
      // request headers (same client resolution as the board).
      assert.ok(ccDataSeenEvent, 'cc-data handler must have been called');
      assert.strictEqual(ccDataSeenEvent.queryStringParameters.action, 'getOpportunities');
      assert.strictEqual(ccDataSeenEvent.httpMethod, 'GET');
      assert.ok(ccDataSeenEvent.headers && ccDataSeenEvent.headers.cookie, 'real request headers pass through');
    } finally { resetApi(); }
  });

  await check('stages is [] when the payload carries no pipeline/stage list', async () => {
    freshStores();
    try {
      await seedThread(KEY_A, [{ id: 'm1', dir: 'in', body: 'hello', at: 1000 }]);
      ccDataFeed = {
        ok: true,
        pipelines: [],
        opportunities: [
          {
            id: 'opp-1', name: 'Acme Deal', address: '',
            stage: 'Offer Sent', stageId: OFFER_SENT_STAGE,
            pipeline: 'Acquisitions', pipelineId: ACQ_PIPE,
            status: 'open', monetaryValue: 42000, contactId: '',
            contactPhone: '+13175551234',
            createdAt: '2026-11-20T00:00:00.000Z', updatedAt: '2026-11-25T00:00:00.000Z',
          },
        ],
      };
      const res = await callApi({ action: 'thread', phone: '+13175551234' });
      assert.strictEqual(res.status, 200);
      assert.strictEqual(res.body.opportunity.pipelineId, ACQ_PIPE);
      assert.strictEqual(res.body.opportunity.stageId, OFFER_SENT_STAGE);
      assert.deepStrictEqual(res.body.opportunity.stages, [], 'no stage list on the payload -> [] (never invented)');
    } finally { resetApi(); }
  });

  await check('opportunity is null when no row matches; contactId match works when passed', async () => {
    freshStores();
    try {
      await seedThread(KEY_A, [{ id: 'm1', dir: 'in', body: 'hello', at: 1000 }]);
      ccDataFeed = {
        ok: true,
        pipelines: [ACQ_PIPELINE],
        opportunities: [
          {
            id: 'opp-9', name: 'ContactId Deal', address: '',
            stage: 'Offer Sent', stageId: OFFER_SENT_STAGE,
            pipeline: 'Acquisitions', pipelineId: ACQ_PIPE,
            status: 'open', monetaryValue: 12345, contactId: 'hl-contact-9',
            contactPhone: '',
            createdAt: '2026-11-20T00:00:00.000Z', updatedAt: '2026-11-20T00:00:00.000Z',
          },
        ],
      };
      const none = await callApi({ action: 'thread', phone: '+13175551234' });
      assert.strictEqual(none.body.opportunity, null, 'no phone on the row and no contactId passed -> null');
      const hit = await callApi({ action: 'thread', phone: '+13175551234' }, { action: 'thread', phone: '+13175551234', contactId: 'hl-contact-9' });
      assert.strictEqual(hit.body.opportunity.name, 'ContactId Deal');
      assert.strictEqual(hit.body.opportunity.pipeline, 'Acquisitions');
      assert.strictEqual(hit.body.opportunity.stage, 'Offer Sent');
      assert.strictEqual(hit.body.opportunity.stages.length, 4, 'stages ride the contactId match too');
    } finally { resetApi(); }
  });

  await check('opportunity is null (not a throw) when the cc-data feed fails', async () => {
    freshStores();
    try {
      await seedThread(KEY_A, [{ id: 'm1', dir: 'in', body: 'hello', at: 1000 }]);
      ccDataBehavior = 'throw';
      const res = await callApi({ action: 'thread', phone: '+13175551234' });
      assert.strictEqual(res.status, 200, 'thread still opens when the feed throws');
      assert.strictEqual(res.body.opportunity, null);
      ccDataBehavior = 'non200';
      const res2 = await callApi({ action: 'thread', phone: '+13175551234' });
      assert.strictEqual(res2.status, 200, 'thread still opens on a non-200 feed');
      assert.strictEqual(res2.body.opportunity, null);
    } finally { resetApi(); }
  });

  await check('opportunity is null when the feed hangs past the 5s race — the thread still opens', async () => {
    freshStores();
    try {
      await seedThread(KEY_A, [{ id: 'm1', dir: 'in', body: 'hello', at: 1000 }]);
      ccDataBehavior = 'hang';
      api._test.setOppFeedTimeoutMs(50);
      const started = Date.now();
      const res = await callApi({ action: 'thread', phone: '+13175551234' });
      const elapsed = Date.now() - started;
      assert.strictEqual(res.status, 200, 'thread still opens when the feed hangs');
      assert.strictEqual(res.body.opportunity, null);
      assert.ok(elapsed < 2000, 'the race must cut the hang short (took ' + elapsed + 'ms)');
    } finally { resetApi(); }
  });

  console.log('— D. lastManualAt —');

  const MIXED = [
    { id: 'b1', dir: 'out', body: 'bot reply', at: 2000, via: 'bot' },
    { id: 'e1', dir: 'out', body: 'engine first text', at: 3000, status: 'sent' },
    { id: 'i1', dir: 'in', body: 'seller reply', at: 4000 },
    { id: 'n1', dir: 'sys', kind: 'note', body: 'Sam note', at: 5000 },
    { id: 'm1', dir: 'out', body: 'manual one', at: 1000, kind: 'manual' },
    { id: 'm2', dir: 'out', body: 'manual two', at: 6000, kind: 'manual' },
  ];

  await check('lastManualAtOf: last manual outbound wins; bot/engine/inbound/note never count', async () => {
    const fns = [
      ['api', api._test.lastManualAtOf],
      ['bot-hook', botHook._test.lastManualAtOf],
      ['webhook', webhook._test.lastManualAtOf],
      ['engine', engine._test.lastManualAtOf],
      ['sam-store', samStore._test.lastManualAtOf],
      ['cc-client', clientMod._test.lastManualAtOf],
      ['texter', texter._test.lastManualAtOf],
      ['mirror', mirror._test.lastManualAtOf],
      ['enroll', enrollApi._test.lastManualAtOf],
    ];
    for (const [name, fn] of fns) {
      assert.strictEqual(typeof fn, 'function', name + ' must export lastManualAtOf');
      assert.strictEqual(fn(MIXED), 6000, name + ': newest manual at wins');
      assert.strictEqual(fn([{ dir: 'out', body: 'bot', at: 9000, via: 'bot' }]), 0, name + ': bot-only -> 0');
      assert.strictEqual(fn([{ dir: 'out', body: 'engine', at: 9000 }]), 0, name + ': engine-only -> 0');
      assert.strictEqual(fn([{ dir: 'out', kind: 'manual', at: 'not-a-number' }]), 0, name + ': non-number at is ignored');
      assert.strictEqual(fn([]), 0, name + ': empty -> 0');
      assert.strictEqual(fn(null), 0, name + ': null -> 0');
    }
  });

  await check('composer send stamps kind manual and the index lastManualAt follows it', async () => {
    freshStores();
    try {
      await seedThread(KEY_A, [
        { id: 'e1', dir: 'out', body: 'engine first text', at: 3000, status: 'sent' },
        { id: 'i1', dir: 'in', body: 'yes I want to sell', at: 4000 },
      ]);
      const sent = await callApi({}, { action: 'send', phone: '+13175551234', body: 'Great — what time works?' });
      assert.strictEqual(sent.status, 200, JSON.stringify(sent.body));
      assert.strictEqual(sent.body.message.kind, 'manual', 'composer send must stamp kind manual');
      const manualAt = sent.body.message.at;
      assert.strictEqual(typeof manualAt, 'number');
      const idx = await readIndex();
      assert.strictEqual(idx.threads[KEY_A].lastManualAt, manualAt, 'index lastManualAt is the manual send instant');
      const stored = await conv.get(KEY_A, { type: 'json' });
      const manual = stored.messages.find((m) => m.kind === 'manual');
      assert.ok(manual, 'manual message persisted on the thread');
    } finally { resetApi(); }
  });

  await check('bot-hook saveThread keeps lastManualAt from the manual message when a bot reply lands', async () => {
    const convStore = memStore();
    botHook._test.setStores({ conversations: convStore, enrollments: memStore() });
    try {
      const thread = {
        key: KEY_A, phone: '+13175551234', name: '', market: 'carolina',
        unread: 0, updatedAt: 1000,
        messages: [
          { id: 'm1', dir: 'out', body: 'manual', at: 5000, kind: 'manual' },
          { id: 'b1', dir: 'out', body: 'bot reply', at: 9000, via: 'bot', replyTo: 'i1' },
        ],
      };
      await botHook._test.saveThread(convStore, thread);
      const idx = await convStore.get('index', { type: 'json' });
      assert.strictEqual(idx.threads[KEY_A].lastManualAt, 5000, 'bot reply must not move lastManualAt');
      assert.strictEqual(idx.threads[KEY_A].preview, 'bot reply', 'preview still follows the newest real message');
    } finally { botHook._test.reset(); }
  });

  await check('sam-store appendThreadMessage: a note never wipes an existing lastManualAt', async () => {
    const convStore = memStore();
    samStore._test.setStoreFactory(() => convStore);
    try {
      await convStore.set(KEY_A, JSON.stringify({
        key: KEY_A, phone: '+13175551234', name: '', market: 'carolina',
        unread: 0, updatedAt: 1000,
        messages: [{ id: 'm1', dir: 'out', body: 'manual', at: 7000, kind: 'manual' }],
      }));
      await samStore.appendThreadMessage(KEY_A, { kind: 'note', body: 'Sam handoff note' }, {});
      const idx = await convStore.get('index', { type: 'json' });
      assert.strictEqual(idx.threads[KEY_A].lastManualAt, 7000, 'note append preserves the manual timestamp');
      assert.strictEqual(idx.threads[KEY_A].preview, 'manual', 'preview still skips the note');
    } finally { samStore._test.reset(); }
  });

  await check('cc-client _saveThread writes lastManualAt from the thread messages', async () => {
    const convStore = memStore();
    const cc = clientMod.createCcClient({ conversations: convStore });
    const thread = {
      key: KEY_A, phone: '+13175551234', name: '', market: 'carolina',
      unread: 0, updatedAt: 1000,
      messages: [
        { id: 'e1', dir: 'out', body: 'engine', at: 3000 },
        { id: 'm1', dir: 'out', body: 'manual', at: 8000, kind: 'manual' },
      ],
    };
    await cc._saveThread(thread, {});
    const idx = await convStore.get('index', { type: 'json' });
    assert.strictEqual(idx.threads[KEY_A].lastManualAt, 8000);
  });

  await check('enroll-api appendNoteToThread preserves lastManualAt on the index entry', async () => {
    const convStore = memStore();
    enrollApi._test.setConvStoreFactory(() => convStore);
    try {
      await convStore.set(KEY_A, JSON.stringify({
        key: KEY_A, phone: '+13175551234', name: 'Test Seller', market: 'carolina',
        unread: 0, updatedAt: 1000,
        messages: [{ id: 'm1', dir: 'out', body: 'manual', at: 7000, kind: 'manual' }],
      }));
      const res = await enrollApi._test.appendNoteToThread({}, { phone: '+13175551234' }, 'enrollment note');
      assert.strictEqual(res, true);
      const idx = await convStore.get('index', { type: 'json' });
      assert.strictEqual(idx.threads[KEY_A].lastManualAt, 7000, 'note write must not wipe the manual timestamp');
    } finally { enrollApi._test.setConvStoreFactory(null); }
  });

  await check('composer send with body.from passes it through to sendSms; without it, no from is sent', async () => {
    freshStores();
    try {
      await seedThread(KEY_A, [{ id: 'i1', dir: 'in', body: 'yes I want to sell', at: 4000 }]);
      let lastSendOpts = null;
      api._test.setSmsSender(async (opts) => {
        lastSendOpts = opts;
        return { id: 'sm-test-1', from: opts.from || '+12525551234', segments: 1 };
      });
      const withFrom = await callApi({}, { action: 'send', phone: '+13175551234', body: 'Calling from the Weldon line', from: '+12525551111' });
      assert.strictEqual(withFrom.status, 200, JSON.stringify(withFrom.body));
      assert.strictEqual(lastSendOpts.from, '+12525551111', 'body.from must reach sendSms');
      assert.strictEqual(withFrom.body.message.from, '+12525551111', 'stored message carries the chosen sender');
      assert.strictEqual(withFrom.body.message.kind, 'manual', 'kind manual still stamped with a from');
      const withoutFrom = await callApi({}, { action: 'send', phone: '+13175551234', body: 'Second message' });
      assert.strictEqual(withoutFrom.status, 200);
      assert.strictEqual(lastSendOpts.from, undefined, 'no body.from -> no from passed; server picks the sender');
    } finally { resetApi(); }
  });

  console.log('— E. every index writer carries the line (source pins) —');

  await check('all nine index writers carry lastManualAt: lastManualAtOf(...)', async () => {
    const writers = [
      ['cc-conversations-api.js saveThread', apiSrc],
      ['telnyx-webhook.js saveThread', webhookSrc],
      ['cc-bot-hook.js saveThread', botHookSrc],
      ['cc-workflow-engine.js appendOutbound', engineSrc],
      ['cc-sam-store.js appendThreadMessage', samStoreSrc],
      ['cc-client.js _saveThread', clientSrc],
      ['cc-missed-call-texter.js appendOutbound', texterSrc],
      ['cc-mirror-import.js saveThread', mirrorSrc],
      ['cc-enroll-api.js appendNoteToThread', enrollSrc],
    ];
    for (const [name, src] of writers) {
      assert.ok(src.includes('lastManualAt: lastManualAtOf('), name + ' must write lastManualAt in its index entry');
      assert.ok(src.includes('function lastManualAtOf(messages)'), name + ' must define the shared-shape helper');
    }
  });

  await check('contract pins: action names, includeArchived param, archived + opportunity + lastManualAt shapes', async () => {
    assert.ok(apiSrc.includes("action === 'delete-thread'"), 'delete-thread action exists');
    assert.ok(apiSrc.includes("action === 'archive-thread'"), 'archive-thread action exists');
    assert.ok(apiSrc.includes("action === 'note'"), 'note action exists');
    assert.ok(apiSrc.includes("params.includeArchived === '1'"), 'includeArchived=1 param exists');
    assert.ok(apiSrc.includes('opportunity'), 'thread action attaches opportunity');
    assert.ok(apiSrc.includes("kind: 'manual'"), 'composer send stamps kind manual');
    assert.ok(apiSrc.includes('archived: thread.archived === true'), 'index entry mirrors archived');
    assert.ok(apiSrc.includes("require('./cc-data')"), 'opportunity reads the live cc-data feed in-process');
    assert.ok(apiSrc.includes("action: 'getOpportunities'"), 'feed call is the board\'s getOpportunities action');
    assert.ok(!apiSrc.includes('getStore(OPP_STORE_NAME)'), 'the local cc-opportunities store is NOT read');
    assert.ok(!apiSrc.includes('setOppStoreFactory'), 'no local-opp-store test seam remains');
    assert.ok(apiSrc.includes('sendOpts.from = from'), 'composer send passes body.from through');
    assert.ok(apiSrc.includes('pipelineId,'), 'opportunity carries pipelineId');
    assert.ok(apiSrc.includes('stageId,'), 'opportunity carries stageId');
    assert.ok(apiSrc.includes('stages,'), 'opportunity carries the pipeline stage list');
    assert.ok(!/conversations\.html/.test(apiSrc), 'api never touches the HTML file');
  });

  console.log('— F. note (composer Internal Comment mode) —');

  await check('note appends {kind:note, via:manual}, sends nothing, preview/unread/lastManualAt untouched', async () => {
    freshStores();
    try {
      await seedThread(KEY_A, [
        { id: 'e1', dir: 'out', body: 'engine first text', at: 3000, status: 'sent' },
        { id: 'm1', dir: 'out', body: 'manual follow-up', at: 5000, kind: 'manual' },
        { id: 'i1', dir: 'in', body: 'yes I want to sell', at: 6000 },
      ], { unread: 2, lastAt: 6000 });
      // Give the seeded index entry a real preview, as the live
      // thread would carry (seedThread writes preview '').
      const beforeIdx = await readIndex();
      beforeIdx.threads[KEY_A].preview = 'yes I want to sell';
      beforeIdx.threads[KEY_A].lastDir = 'in';
      beforeIdx.threads[KEY_A].lastManualAt = 5000;
      await conv.set('index', JSON.stringify(beforeIdx));
      let sends = 0;
      api._test.setSmsSender(async () => { sends += 1; return { id: 'sm-test-1', from: '+12525551234', segments: 1 }; });
      const res = await callApi({}, { action: 'note', phone: '+13175551234', body: 'Called him — wants $42k, call back Tuesday' });
      assert.strictEqual(res.status, 200, JSON.stringify(res.body));
      assert.strictEqual(res.body.ok, true);
      assert.strictEqual(sends, 0, 'a note must never send anything');
      const stored = await conv.get(KEY_A, { type: 'json' });
      assert.strictEqual(stored.messages.length, 4, 'one message appended');
      const note = stored.messages[stored.messages.length - 1];
      assert.strictEqual(note.kind, 'note');
      assert.strictEqual(note.via, 'manual');
      assert.strictEqual(note.body, 'Called him — wants $42k, call back Tuesday');
      assert.strictEqual(typeof note.at, 'number');
      assert.strictEqual(note.dir, undefined, 'a note carries no dir — it is neither inbound nor outbound');
      const idx = await readIndex();
      const entry = idx.threads[KEY_A];
      assert.strictEqual(entry.preview, 'yes I want to sell', 'preview must not become the note');
      assert.strictEqual(entry.lastAt, 6000, 'lastAt must not move to the note');
      assert.strictEqual(entry.lastDir, 'in', 'lastDir must not move');
      assert.strictEqual(entry.unread, 2, 'unread must not bump');
      assert.strictEqual(entry.lastManualAt, 5000, 'lastManualAt must not move — a note is not a manual send');
    } finally { resetApi(); }
  });

  await check('note on a phone with no thread returns ok:false and creates nothing', async () => {
    freshStores();
    try {
      let sends = 0;
      api._test.setSmsSender(async () => { sends += 1; return { id: 'sm-test-1', from: '+12525551234', segments: 1 }; });
      const res = await callApi({}, { action: 'note', phone: '+13175551234', body: 'orphan note' });
      assert.strictEqual(res.status, 400);
      assert.deepStrictEqual(res.body, { ok: false, error: 'No thread for this number.' });
      assert.strictEqual(sends, 0);
      assert.strictEqual(await conv.get(KEY_A), null, 'no thread record is created by a note');
      const idx = await readIndex();
      assert.strictEqual(idx.threads[KEY_A], undefined, 'no index entry is created by a note');
    } finally { resetApi(); }
  });

  await check('note validation: missing phone / empty body / invalid phone are 400s', async () => {
    freshStores();
    try {
      await seedThread(KEY_A, [{ id: 'i1', dir: 'in', body: 'hello', at: 1000 }]);
      assert.strictEqual((await callApi({}, { action: 'note', body: 'x' })).status, 400);
      assert.strictEqual((await callApi({}, { action: 'note', phone: '+13175551234', body: '   ' })).status, 400);
      assert.strictEqual((await callApi({}, { action: 'note', phone: 'not-a-phone', body: 'x' })).status, 400);
      const stored = await conv.get(KEY_A, { type: 'json' });
      assert.strictEqual(stored.messages.length, 1, 'no failed note lands on the thread');
    } finally { resetApi(); }
  });

  await check('note on an archived thread works and does not unarchive it', async () => {
    freshStores();
    try {
      await seedThread(KEY_A, [{ id: 'i1', dir: 'in', body: 'hello', at: 1000 }]);
      await callApi({}, { action: 'archive-thread', phone: '+13175551234', archived: true });
      const res = await callApi({}, { action: 'note', phone: '+13175551234', body: 'archived-thread note' });
      assert.strictEqual(res.status, 200);
      assert.strictEqual(res.body.ok, true);
      const stored = await conv.get(KEY_A, { type: 'json' });
      assert.strictEqual(stored.archived, true, 'saveThread merge must keep the archived flag');
      assert.strictEqual(stored.messages.length, 2);
      const idx = await readIndex();
      assert.strictEqual(idx.threads[KEY_A].archived, true);
    } finally { resetApi(); }
  });

  await check('a stored note never becomes the preview through another writer either', async () => {
    freshStores();
    try {
      await seedThread(KEY_A, [
        { id: 'i1', dir: 'in', body: 'seller text', at: 1000 },
      ]);
      await callApi({}, { action: 'note', phone: '+13175551234', body: 'internal note, newest' });
      // Another writer re-saves the same thread (bot-hook saveThread):
      // its own preview pick must skip the note too.
      const convStore = conv;
      botHook._test.setStores({ conversations: convStore, enrollments: memStore() });
      try {
        const thread = await convStore.get(KEY_A, { type: 'json' });
        await botHook._test.saveThread(convStore, thread);
      } finally { botHook._test.reset(); }
      const idx = await readIndex();
      assert.strictEqual(idx.threads[KEY_A].preview, 'seller text', 'note must not leak into the preview via any writer');
      assert.strictEqual(idx.threads[KEY_A].lastAt, 1000);
    } finally { resetApi(); }
  });

  console.log('');
  if (failed) {
    console.log('FAILED: ' + failed + ' of ' + (passed + failed) + ' checks');
    for (const f of failures) console.log('  - ' + f);
    process.exitCode = 1;
  } else {
    console.log('ALL ' + passed + ' CHECKS PASSED');
  }
})();
