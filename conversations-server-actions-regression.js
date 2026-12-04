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
 *   G. The failures census (Dec 1, 2026): stats groups failures
 *      by phone (failedThreads), every index writer keeps
 *      lastStatus and skips dnd-event lines.
 *   H. Snippets + Trigger Links (Dec 1, 2026 — one-clean-fix):
 *      snippets seeds the 23 live-HL names with EMPTY bodies
 *      (never invented, bodyPending) on first call; snippet-save
 *      / snippet-delete / snippet-folder-save round-trip; trigger
 *      links read REAL HighLevel rows via GET /links/ (faked here),
 *      never fabricate a trigger URL from fieldKey, and dateAdded
 *      falls back to a first-seen cache; create/update/delete hit
 *      the right HL paths with the right payloads; an HL read
 *      failure returns {ok:false, error} — never fake rows.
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
const lib = require(path.join(FN, 'telnyx-lib.js'));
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
  api._test.setLinksFetch(null);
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

  await check('composer send with body.from passes it through to sendSms; without it, the server picks the market pool', async () => {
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
      // Dec 2, 2026 — R3 (item 6): the old shape passed NO from when
      // the body carried none and let the SMS layer pick. The server
      // now picks the thread market's pool number explicitly (so a
      // poisoned or missing from can never leak a 317 onto a 252
      // thread) and reports it back as fromUsed.
      const withoutFrom = await callApi({}, { action: 'send', phone: '+13175551234', body: 'Second message' });
      assert.strictEqual(withoutFrom.status, 200);
      assert.strictEqual(lastSendOpts.from, '+12525387760', 'no body.from -> the server sends from the thread market pool (Carolina first number)');
      assert.strictEqual(withoutFrom.body.fromUsed, '+12525387760', 'fromUsed reports the server pick');
      assert.strictEqual(withoutFrom.body.fromOverridden, false, 'a server pick is not an override');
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
    assert.ok(apiSrc.includes('sendOpts.from = resolved.from'), 'composer send routes body.from through the market guard (R3: a cross-market from is overridden to the thread market pool)');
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

  // ---- Section G: failures census reconciliation (Dec 1, 2026) ----
  // The 60-vs-5 gap: stats counts failed ATTEMPTS, the thread list
  // shows at most one row per thread. The server now groups failures
  // by phone (failedThreads) and every index writer keeps lastStatus
  // and skips dnd-event lines, so a DND seal can never flip a
  // thread's Failed pill off.
  await check('G1 stats groups failures by phone and flags archived failures', async () => {
    freshStores();
    try {
      const now = Date.now();
      await seedThread(KEY_A, [
        { id: 'm1', dir: 'out', body: 'First text', at: now - 300000, status: 'failed', failureReason: '30003: message flagged as SPAM' },
        { id: 'm2', dir: 'out', body: 'Retry text', at: now - 200000, status: 'failed', failureReason: '30003: message flagged as SPAM' },
        { id: 'm3', dir: 'out', body: 'Delivered one', at: now - 100000, status: 'delivered' },
      ]);
      await seedThread(KEY_B, [
        { id: 'n1', dir: 'out', body: 'Landline try', at: now - 150000, status: 'failed', failureReason: '40001: landline number' },
      ], { archived: true });
      const res = await callApi({ action: 'stats' });
      assert.strictEqual(res.status, 200, 'status ' + res.status + ': ' + JSON.stringify(res.body));
      assert.strictEqual(res.body.totals.failed, 3, 'three failed attempts, not two threads: ' + JSON.stringify(res.body.totals));
      assert.strictEqual(res.body.totals.failedThreads, 2, 'two distinct contacts');
      assert.strictEqual(res.body.failures.length, 3, 'one census row per failed attempt');
      assert.strictEqual(res.body.failedThreads.length, 2, 'grouped rows present');
      const groupA = res.body.failedThreads.find((g) => g.attempts === 2);
      assert.ok(groupA, 'the two-attempt group exists');
      assert.strictEqual(groupA.codes['30003'], 2, 'codes counted per group');
      const archivedRow = res.body.failures.find((f) => f.archived === true);
      assert.ok(archivedRow, 'archived thread failure is in the census');
      assert.strictEqual(archivedRow.archived, true, 'archived failures are labelled, not hidden');
    } finally { resetApi(); }
  });

  await check('G2 every index writer keeps lastStatus and skips dnd-event lines', async () => {
    assert.ok(clientSrc.includes("lastStatus: last ? (last.status || '') : ''"), 'cc-client _saveThread carries lastStatus (it used to wipe it on every bot send)');
    for (const [name, src] of [['webhook', webhookSrc], ['bot-hook', botHookSrc], ['sam-store', samStoreSrc], ['cc-client', clientSrc]]) {
      assert.ok(src.includes("cand.kind !== 'dnd-event'"), name + ' skips dnd-event when picking the last real message');
    }
    assert.ok(apiSrc.includes("m.kind !== 'dnd-event'"), 'the api writer skips dnd-event too (the reference behavior)');
  });

  // ---- Section H: snippets + trigger links (Dec 1, 2026) ----
  // Snippets: HL has NO snippet read path, so the CC stores them.
  // Trigger links: REAL HighLevel rows via GET /links/ — the panel
  // must never show a fabricated trigger URL or a fake empty state.
  let linksCalls = [];
  function setLinksFake(behavior) {
    linksCalls = [];
    api._test.setLinksFetch(async (path, opts) => {
      linksCalls.push({ path, method: (opts && opts.method) || 'GET', body: (opts && opts.body) || null });
      if (behavior === 'fail') throw new Error('HL 403: links.readonly not granted');
      if ((opts && opts.method) === 'POST') return { link: { id: 'lnk_9', name: behavior && behavior.createdName ? behavior.createdName : 'Promo', redirectTo: 'https://x.co/p', fieldKey: 'k9' } };
      if ((opts && opts.method) === 'PUT') return { link: { id: 'lnk_9', name: 'Promo v2', redirectTo: 'https://x.co/p2', fieldKey: 'k9' } };
      if ((opts && opts.method) === 'DELETE') return { ok: true };
      return { links: [{ id: 'lnk_1', name: 'First tag', redirectTo: 'https://example.com/offer', fieldKey: 'abc123' }] };
    });
  }

  await check('H1 snippets seeds the 23 live-HL names with empty bodies, never invented', async () => {
    freshStores();
    try {
      const res = await callApi({ action: 'snippets' });
      assert.strictEqual(res.status, 200, 'status ' + res.status + ': ' + JSON.stringify(res.body));
      assert.strictEqual(res.body.snippets.length, 23, '23 seeded names');
      assert.ok(res.body.snippets.some((s) => s.name === 'Blast - Carolina'), 'Blast - Carolina present');
      assert.ok(res.body.snippets.some((s) => s.name === 'Wrong number'), 'Wrong number present');
      for (const s of res.body.snippets) {
        assert.strictEqual(s.body, '', s.name + ' body must seed EMPTY, never invented');
        assert.strictEqual(s.bodyPending, true, s.name + ' must be marked body-pending');
        assert.strictEqual(s.folder, 'General');
        assert.strictEqual(s.type, 'SMS');
        assert.ok(Number.isFinite(s.updatedAt), s.name + ' carries an updatedAt');
      }
      assert.deepStrictEqual(res.body.folders, ['General']);
      assert.strictEqual(res.body.seededAt, '2026-12-01');
    } finally { resetApi(); }
  });

  await check('H2 snippet-save / delete / folder-save round-trip', async () => {
    freshStores();
    try {
      const seed = await callApi({ action: 'snippets' });
      const first = seed.body.snippets[0];
      const saved = await callApi(null, { action: 'snippet-save', id: first.id, name: first.name, body: 'Hi {{contact.first_name}}, this is Troy.', folder: 'Appts', type: 'SMS' });
      assert.strictEqual(saved.status, 200, 'save status ' + JSON.stringify(saved.body));
      assert.strictEqual(saved.body.snippet.bodyPending, false, 'a filled body is no longer pending');
      const after = await callApi({ action: 'snippets' });
      assert.strictEqual(after.body.snippets.find((s) => s.id === first.id).body, 'Hi {{contact.first_name}}, this is Troy.');
      assert.strictEqual(after.body.snippets.find((s) => s.id === first.id).folder, 'Appts');
      assert.ok(after.body.folders.includes('Appts'), 'saving into a new folder registers it');
      const created = await callApi(null, { action: 'snippet-save', name: 'Test New', body: 'hello', folder: 'General', type: 'SMS' });
      assert.strictEqual(created.status, 200);
      const grown = await callApi({ action: 'snippets' });
      assert.strictEqual(grown.body.snippets.length, 24, 'new snippet added');
      const del = await callApi(null, { action: 'snippet-delete', id: created.body.snippet.id });
      assert.strictEqual(del.status, 200);
      const shrunk = await callApi({ action: 'snippets' });
      assert.strictEqual(shrunk.body.snippets.length, 23, 'delete removes it again');
      const folder = await callApi(null, { action: 'snippet-folder-save', name: 'Follow-ups' });
      assert.ok(folder.body.folders.includes('Follow-ups'), 'folder-save adds the folder');
    } finally { resetApi(); }
  });

  await check('H3 trigger-links maps live HL rows without fabricating a trigger URL', async () => {
    freshStores();
    try {
      setLinksFake('ok');
      const res = await callApi({ action: 'trigger-links' });
      assert.strictEqual(res.status, 200, 'status ' + res.status + ': ' + JSON.stringify(res.body));
      assert.strictEqual(res.body.ok, true);
      assert.strictEqual(res.body.links.length, 1);
      const link = res.body.links[0];
      assert.strictEqual(link.id, 'lnk_1');
      assert.strictEqual(link.name, 'First tag');
      assert.strictEqual(link.redirectTo, 'https://example.com/offer');
      assert.strictEqual(link.triggerUrl, null, 'no trigger URL in the HL object means null — never fabricated from fieldKey');
      assert.strictEqual(link.fieldKey, 'abc123');
      assert.ok(typeof link.dateAdded === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(link.dateAdded), 'dateAdded falls back to the first-seen cache: ' + link.dateAdded);
      assert.ok(linksCalls[0].path.indexOf('/links/?locationId=') === 0, 'GET /links/?locationId=… : ' + linksCalls[0].path);
      assert.ok(linksCalls[0].path.indexOf('krKoHLudPnn7nT0DPtwa') !== -1, 'location id on the read: ' + linksCalls[0].path);
      const again = await callApi({ action: 'trigger-links' });
      assert.strictEqual(again.body.links[0].dateAdded, link.dateAdded, 'first-seen date is stable across reads');
    } finally { resetApi(); }
  });

  await check('H4 trigger-links HL failure returns ok:false with the real error, never fake rows', async () => {
    freshStores();
    try {
      setLinksFake('fail');
      const res = await callApi({ action: 'trigger-links' });
      assert.strictEqual(res.status, 200);
      assert.strictEqual(res.body.ok, false, 'the panel must know the read failed');
      assert.deepStrictEqual(res.body.links, []);
      assert.ok(/403/.test(res.body.error || ''), 'the real HL error surfaces: ' + res.body.error);
    } finally { resetApi(); }
  });

  await check('H5 trigger-link create/update/delete hit the right HL paths with the right payloads', async () => {
    freshStores();
    try {
      setLinksFake('ok');
      const created = await callApi(null, { action: 'trigger-link-create', name: 'Promo', redirectTo: 'https://x.co/p' });
      assert.strictEqual(created.status, 200, 'create status ' + JSON.stringify(created.body));
      assert.strictEqual(created.body.link.id, 'lnk_9');
      assert.strictEqual(created.body.link.name, 'Promo');
      const createCall = linksCalls.find((c) => c.method === 'POST');
      assert.ok(createCall, 'a POST was made');
      assert.strictEqual(createCall.path, '/links/');
      assert.deepStrictEqual(createCall.body, { name: 'Promo', redirectTo: 'https://x.co/p' });
      const updated = await callApi(null, { action: 'trigger-link-update', id: 'lnk_9', name: 'Promo v2', redirectTo: 'https://x.co/p2' });
      assert.strictEqual(updated.status, 200);
      assert.strictEqual(updated.body.link.name, 'Promo v2');
      const putCall = linksCalls.find((c) => c.method === 'PUT');
      assert.ok(putCall && putCall.path === '/links/lnk_9', 'PUT /links/{id}');
      assert.deepStrictEqual(putCall.body, { name: 'Promo v2', redirectTo: 'https://x.co/p2' });
      const deleted = await callApi(null, { action: 'trigger-link-delete', id: 'lnk_9' });
      assert.strictEqual(deleted.status, 200);
      assert.deepStrictEqual(deleted.body, { ok: true });
      const delCall = linksCalls.find((c) => c.method === 'DELETE');
      assert.ok(delCall && delCall.path === '/links/lnk_9', 'DELETE /links/{id}');
    } finally { resetApi(); }
  });

  console.log('— I. R2 feed fix (Dec 2, 2026) —');
  // The Dec 2 8:02 AM live failure: the Conversations list was empty
  // and the header cards stuck at "…" while Contacts and Calendar
  // loaded. Root cause: the threads enrichment (batches of 10
  // enrollment reads), the stats full scan (batches of 10 thread
  // loads) and the search body scan (SEQUENTIAL, up to 150 loads)
  // all ran serially enough that at production Blobs latency
  // (~200 ms/round-trip) a 519-thread store took 11–30 s and
  // Netlify killed the function at the 10 s synchronous limit.
  // The fix: parallel batches of 50 + deadlines + degraded answers
  // (unenriched list, stale stats cache). These checks run the real
  // handler against a latency-injected in-memory store and assert
  // wall-clock time, not just shape.
  function delayed(store, ms) {
    return {
      async get(key, opts) {
        await new Promise((r) => setTimeout(r, ms));
        return store.get(key, opts);
      },
      async set(key, value) { return store.set(key, value); },
      async delete(key) { return store.delete(key); },
      _data: store._data,
    };
  }
  async function seedBigStore(nThreads, msgsPerThread, blankShare) {
    // 519 threads, ~70% with a blank name/address in the index (the
    // production shape: enrichment must fill them from enrollments).
    const now = Date.now();
    for (let i = 0; i < nThreads; i++) {
      const key = '1252000' + String(1000 + i);
      const blank = i < Math.floor(nThreads * blankShare);
      const messages = [];
      for (let m = 0; m < msgsPerThread; m++) {
        messages.push({ id: 'm' + m, dir: m % 2 ? 'in' : 'out', body: 'Message ' + m + ' for thread ' + i, at: now - m * 60000, status: m % 3 === 0 ? 'failed' : 'delivered' });
      }
      const thread = { key, phone: '+1' + key, name: blank ? '' : 'Seller ' + i, market: 'carolina', unread: i % 5 === 0 ? 1 : 0, updatedAt: now, messages };
      await conv.set(key, JSON.stringify(thread));
      const idx = (await conv.get('index', { type: 'json' })) || { updatedAt: 0, threads: {} };
      idx.threads[key] = { phone: thread.phone, name: thread.name, market: 'carolina', preview: '', lastAt: now, lastDir: 'in', lastStatus: '', unread: thread.unread };
      idx.updatedAt = now;
      await conv.set('index', JSON.stringify(idx));
      await enroll.set(key, JSON.stringify({ phone: '+1' + key, name: 'Seller ' + i, address1: i + ' Main St', city: 'Greenville', state: 'NC', postalCode: '27834', market: 'carolina', tags: ['carolina sms'] }));
    }
  }

  await check('R2 threads: 519 threads at 200ms/get answers in under 10s, enriched', async () => {
    freshStores();
    try {
      await seedBigStore(519, 2, 0.7);
      const slowEnroll = delayed(enroll, 200);
      api._test.setEnrollStoreFactory(() => slowEnroll);
      const t0 = Date.now();
      // Dec 4, 2026 — Conversations speed: the default page is 50
      // now, so the full-list timing this check guards is exercised
      // with an explicit limit=1000 (the Dialer/Contacts shape).
      const res = await callApi({ action: 'threads', limit: '1000' });
      const ms = Date.now() - t0;
      assert.strictEqual(res.status, 200, 'status ' + res.status + ': ' + JSON.stringify(res.body).slice(0, 200));
      assert.strictEqual(res.body.count, 519, 'count ' + res.body.count);
      assert.ok(res.body.threads.length === 519, 'threads length');
      const enriched = res.body.threads.filter((t) => t.name && t.name !== '');
      assert.ok(enriched.length >= 500, 'enriched names ' + enriched.length + ' (expected ~519)');
      assert.ok(ms < 9000, 'threads took ' + ms + 'ms — must answer inside the 10s function limit (was ~11s serial)');
    } finally { resetApi(); }
  });

  await check('R2 stats: 519 threads x 8 messages at 200ms/get answers in under 10s', async () => {
    freshStores();
    try {
      await seedBigStore(519, 8, 0.7);
      const slowConv = delayed(conv, 200);
      api._test.setStoreFactory(() => slowConv);
      const t0 = Date.now();
      const res = await callApi({ action: 'stats' });
      const ms = Date.now() - t0;
      assert.strictEqual(res.status, 200, 'status ' + res.status + ': ' + JSON.stringify(res.body).slice(0, 200));
      assert.ok(res.body.totals, 'totals present');
      assert.ok(res.body.totals.sent > 0, 'sent counted: ' + JSON.stringify(res.body.totals));
      assert.ok(res.body.totals.failed > 0, 'failed counted: ' + JSON.stringify(res.body.totals));
      assert.ok(!res.body.stale, 'fresh scan is not stale');
      assert.ok(ms < 9000, 'stats took ' + ms + 'ms — must answer inside the 10s function limit (was ~11.6s serial)');
    } finally { resetApi(); }
  });

  await check('R2 stats: scan past the 7s deadline serves the stale cache, flagged stale', async () => {
    freshStores();
    try {
      await seedBigStore(519, 8, 0.7);
      // Warm the cache with a fast scan first.
      const warm = await callApi({ action: 'stats' });
      assert.strictEqual(warm.status, 200, 'warm scan must succeed');
      assert.ok(warm.body.totals.sent > 0, 'warm scan counted sends');
      // Age the cache past its 20s fresh TTL (a FRESH cache answers
      // directly without scanning — correct behavior, not the path
      // under test). The stale-cache fallback only runs when the
      // cache exists but is too old to serve fresh.
      const cacheKeys = Array.from(conv._data.keys()).filter((k) => String(k).indexOf('stats-cache-') === 0);
      assert.strictEqual(cacheKeys.length, 1, 'one stats cache entry: ' + cacheKeys.join(','));
      const cached = JSON.parse(conv._data.get(cacheKeys[0]));
      cached.savedAt = Date.now() - 60000;
      await conv.set(cacheKeys[0], JSON.stringify(cached));
      // Now make every read take 2s — the full scan cannot finish
      // inside the 7s deadline, so the stale cache must answer.
      const slowConv = delayed(conv, 2000);
      api._test.setStoreFactory(() => slowConv);
      const t0 = Date.now();
      const res = await callApi({ action: 'stats' });
      const ms = Date.now() - t0;
      assert.strictEqual(res.status, 200, 'status ' + res.status);
      assert.strictEqual(res.body.stale, true, 'stale flag must be set');
      assert.ok(res.body.savedAt, 'savedAt carried so the UI can show when the numbers were computed');
      assert.strictEqual(res.body.totals.sent, warm.body.totals.sent, 'stale counts equal the warm counts');
      assert.ok(ms < 15000, 'stale-cache answer took ' + ms + 'ms (7s deadline + slow cache read — inside the 26s function ceiling)');
    } finally { resetApi(); }
  });

  await check('R2 stats: scan past the deadline with NO cache fails honestly (no fake zeros)', async () => {
    freshStores();
    try {
      await seedBigStore(519, 8, 0.7);
      const slowConv = delayed(conv, 2000);
      api._test.setStoreFactory(() => slowConv);
      const res = await callApi({ action: 'stats' });
      assert.strictEqual(res.status, 503, 'status ' + res.status + ' (no cache to serve, so an error — the header shows "—", never 0)');
    } finally { resetApi(); }
  });

  await check('R2 threads: enrichment past the 6s deadline still returns the list unenriched', async () => {
    freshStores();
    try {
      await seedBigStore(519, 2, 0.7);
      const slowEnroll = delayed(enroll, 2000);
      api._test.setEnrollStoreFactory(() => slowEnroll);
      const t0 = Date.now();
      // Dec 4, 2026 — Conversations speed: the deadline fallback
      // only trips on a big page (a 50-row default page enriches in
      // ~1 round), so this check requests the full list explicitly.
      const res = await callApi({ action: 'threads', limit: '1000' });
      const ms = Date.now() - t0;
      assert.strictEqual(res.status, 200, 'status ' + res.status);
      assert.strictEqual(res.body.count, 519, 'the list still returns all 519 threads');
      assert.ok(ms < 12000, 'degraded list took ' + ms + 'ms (6s enrichment deadline + slow index read — inside the 26s ceiling)');
    } finally { resetApi(); }
  });

  // ---- Dec 4, 2026 — Conversations speed (pagination) ----
  async function seedPagedStore(n) {
    const now = Date.now();
    for (let i = 0; i < n; i++) {
      const key = '1252000' + String(1000 + i);
      const blank = i % 10 < 7; // 70% blank names, like production
      const lastAt = now - i * 60000; // i=0 newest
      await enroll.set(key, JSON.stringify({ phone: '+1' + key, name: 'Seller ' + i, address1: i + ' Main St', city: 'Greenville', state: 'NC', market: 'carolina', tags: ['carolina sms'] }));
      const idx = (await conv.get('index', { type: 'json' })) || { updatedAt: 0, threads: {} };
      idx.threads[key] = { phone: '+1' + key, name: blank ? '' : 'Seller ' + i, market: 'carolina', preview: 'hi', lastAt, lastDir: 'in', lastStatus: 'delivered', unread: i % 5 === 0 ? 1 : 0 };
      idx.updatedAt = now;
      await conv.set('index', JSON.stringify(idx));
    }
    return now;
  }
  function counting(store) {
    let reads = 0;
    return {
      reads: () => reads,
      async get(key, opts) { reads += 1; return store.get(key, opts); },
      async set(key, value) { return store.set(key, value); },
      async delete(key) { return store.delete(key); },
      async list() { return typeof store.list === 'function' ? store.list() : { blobs: [], directories: [] }; },
      _data: store._data,
    };
  }

  await check('speed threads: default page is 50, count is the full total, cursor walks the whole list', async () => {
    freshStores();
    try {
      await seedPagedStore(120);
      const p1 = await callApi({ action: 'threads' });
      assert.strictEqual(p1.status, 200, 'status ' + p1.status);
      assert.strictEqual(p1.body.threads.length, 50, 'default page is 50, got ' + p1.body.threads.length);
      assert.strictEqual(p1.body.count, 120, 'count is the full total, got ' + p1.body.count);
      assert.ok(p1.body.nextCursor, 'page 1 carries nextCursor');
      assert.ok(typeof p1.body.listVersion === 'string' && p1.body.listVersion.length === 8, 'listVersion rides the response: ' + p1.body.listVersion);
      assert.strictEqual(p1.body.unreadThreads, 24, 'unreadThreads counts threads with unread>0 (every 5th of 120): ' + p1.body.unreadThreads);
      assert.ok(p1.body.threads[0].lastAt > p1.body.threads[49].lastAt, 'page 1 is newest-first');
      const enriched = p1.body.threads.filter((t) => t.name && t.name !== '');
      assert.strictEqual(enriched.length, 50, 'every page-1 row carries a name: ' + enriched.length);
      const keys1 = new Set(p1.body.threads.map((t) => t.key));
      const p2 = await callApi({ action: 'threads', cursor: p1.body.nextCursor });
      assert.strictEqual(p2.body.threads.length, 50, 'page 2 is 50');
      assert.strictEqual(p2.body.count, 120, 'page 2 count is still the total');
      assert.ok(!p2.body.threads.some((t) => keys1.has(t.key)), 'page 2 has no page-1 rows');
      assert.ok(p2.body.threads[0].lastAt <= p1.body.threads[49].lastAt, 'page 2 continues the order');
      const p3 = await callApi({ action: 'threads', cursor: p2.body.nextCursor });
      assert.strictEqual(p3.body.threads.length, 20, 'page 3 is the 20 remaining');
      assert.strictEqual(p3.body.nextCursor, null, 'no cursor past the end');
      assert.strictEqual(p3.body.count, 120, 'page 3 count is still the total');
    } finally { resetApi(); }
  });

  await check('speed threads: limit + sort are honored (oldest-all reads oldest-first)', async () => {
    freshStores();
    try {
      const now = await seedPagedStore(120);
      const small = await callApi({ action: 'threads', limit: '10' });
      assert.strictEqual(small.body.threads.length, 10, 'limit=10 returns 10');
      assert.strictEqual(small.body.count, 120, 'limit does not shrink count');
      assert.ok(small.body.nextCursor, 'a partial page still carries nextCursor');
      const oldest = await callApi({ action: 'threads', sort: 'oldest-all', limit: '5' });
      assert.strictEqual(oldest.body.threads.length, 5, 'oldest page is 5');
      assert.strictEqual(oldest.body.threads[0].lastAt, now - 119 * 60000, 'oldest-all starts at the oldest thread');
      assert.ok(oldest.body.threads[0].lastAt < oldest.body.threads[4].lastAt, 'oldest-all is oldest-first');
      const oldest2 = await callApi({ action: 'threads', sort: 'oldest-all', limit: '5', cursor: oldest.body.nextCursor });
      assert.ok(oldest2.body.threads[0].lastAt > oldest.body.threads[4].lastAt, 'oldest-all page 2 continues ascending');
      const newest = await callApi({ action: 'threads', limit: '5' });
      assert.strictEqual(newest.body.threads[0].lastAt, now, 'latest-all starts at the newest thread');
      const bogus = await callApi({ action: 'threads', cursor: 'not-a-cursor', limit: '5' });
      assert.strictEqual(bogus.body.threads.length, 5, 'a garbage cursor fails soft to page 1');
      assert.strictEqual(bogus.body.threads[0].lastAt, now, 'garbage cursor still starts at the newest thread');
    } finally { resetApi(); }
  });

  await check('speed threads: enrichment reads only the page, and the page answers fast at 200ms/get', async () => {
    freshStores();
    try {
      await seedPagedStore(120);
      const counted = counting(enroll);
      const slowCounted = delayed(counted, 200);
      api._test.setEnrollStoreFactory(() => slowCounted);
      const t0 = Date.now();
      const res = await callApi({ action: 'threads' });
      const ms = Date.now() - t0;
      assert.strictEqual(res.status, 200, 'status ' + res.status);
      assert.strictEqual(res.body.threads.length, 50, 'page is 50');
      assert.ok(counted.reads() <= 55, 'enrichment touched only the page: ' + counted.reads() + ' enrollment reads for 120 threads');
      assert.ok(ms < 3000, 'page answered in ' + ms + 'ms at 200ms/get (the old full-list call timed out past 6s at this scale)');
    } finally { resetApi(); }
  });

  await check('speed threads: listVersion is stable, then moves when a thread does', async () => {
    freshStores();
    try {
      await seedPagedStore(120);
      const a = await callApi({ action: 'threads', limit: '5' });
      const b = await callApi({ action: 'threads', limit: '5' });
      assert.strictEqual(a.body.listVersion, b.body.listVersion, 'identical list, identical version');
      // Bump one thread's lastAt (a new message landing).
      const idx = await readIndex();
      const someKey = Object.keys(idx.threads)[10];
      idx.threads[someKey].lastAt = Date.now() + 60000;
      idx.threads[someKey].preview = 'new reply';
      await conv.set('index', JSON.stringify(idx));
      const c = await callApi({ action: 'threads', limit: '5' });
      assert.notStrictEqual(c.body.listVersion, a.body.listVersion, 'a moved thread moves the version');
      assert.strictEqual(c.body.threads[0].key, someKey, 'the bumped thread is newest-first now');
      const d = await callApi({ action: 'threads', limit: '5' });
      assert.strictEqual(c.body.listVersion, d.body.listVersion, 'version is stable again after the move');
    } finally { resetApi(); }
  });

  await check('speed thread: five slow reads run in parallel — the open costs the slowest, not the sum', async () => {
    freshStores();
    try {
      const KEY = lib.phoneKey('+12523411375'); // 11-digit thread key, like production
      const PHONE = '+12523411375';
      await seedThread(KEY, [
        { id: 'm1', dir: 'out', body: 'Hi, still interested?', at: 1000, status: 'failed', from: '+12525387760', to: PHONE },
        { id: 'm2', dir: 'in', body: 'Yes', at: 2000, status: 'received', from: PHONE, to: '+12525387760' },
      ], { unread: 2, name: '' });
      await enroll.set(KEY, JSON.stringify({ phone: PHONE, name: 'Slow Seller', address1: '12 Oak St', city: 'Greenville', state: 'NC', market: 'carolina', tags: ['carolina sms'] }));
      // Every independent read takes 600ms. Serial that is ~3s of
      // stacked waits; parallel it is ~600ms. The bound (2s) leaves
      // room for a slow VM while still catching a serial regression.
      const slow = (fn) => async (...args) => { await new Promise((r) => setTimeout(r, 600)); return fn(...args); };
      api._test.setWatchdog({ listFlags: slow(async () => ({ flags: [] })), dismissFlag: async () => {} });
      api._test.setDnd({ getState: slow(async () => ({ marker: 'dnd-ok' })), setChannels: async () => ({}) });
      api._test.setEnrollStoreFactory(() => delayed(enroll, 600));
      api._test.setMessageLookup(slow(async () => ({ errors: [{ code: '30003' }] })));
      ccDataFeed = { ok: true, pipelines: [], opportunities: [{ contactPhone: PHONE, name: 'Slow Deal', pipeline: 'Acquisitions', pipelineId: 'p1', stage: 'New', stageId: 's1', status: 'open', monetaryValue: 50000, createdAt: 1000 }] };
      api._test.setCcData({ handler: slow(async () => ({ statusCode: 200, body: JSON.stringify(ccDataFeed) })) });
      const t0 = Date.now();
      const res = await callApi({ action: 'thread', phone: PHONE });
      const ms = Date.now() - t0;
      assert.strictEqual(res.status, 200, 'status ' + res.status + ': ' + JSON.stringify(res.body).slice(0, 200));
      assert.ok(ms < 2000, 'parallel open took ' + ms + 'ms (serial would be ~3000ms)');
      assert.strictEqual(res.body.dnd && res.body.dnd.marker, 'dnd-ok', 'DND branch ran');
      assert.strictEqual(res.body.contact.name, 'Slow Seller', 'enrollment branch ran');
      assert.ok(res.body.opportunity && res.body.opportunity.name === 'Slow Deal', 'opportunity branch ran: ' + JSON.stringify(res.body.opportunity));
      assert.strictEqual(res.body.thread.messages[0].failureCode, '30003', 'failure-code branch ran (Telnyx lookup recovered the code)');
      assert.strictEqual(res.body.markedRead, 2, 'mark-read still reports the cleared unread');
    } finally { resetApi(); }
  });

  await check('R2 search: body-only hit in thread #140 at 200ms/get answers in under 10s', async () => {
    freshStores();
    try {
      await seedBigStore(200, 3, 0.7);
      // A body-only hit: the needle appears in no index field, only
      // in thread #140's message body (recency order puts it late).
      const needleKey = '1252000' + String(1000 + 140);
      const thread = await conv.get(needleKey, { type: 'json' });
      thread.messages.push({ id: 'needle', dir: 'in', body: 'my roof leaks and the zebra clause applies', at: Date.now(), status: 'delivered' });
      await conv.set(needleKey, JSON.stringify(thread));
      const slowConv = delayed(conv, 200);
      api._test.setStoreFactory(() => slowConv);
      const t0 = Date.now();
      const res = await callApi({ action: 'search', q: 'zebra clause' });
      const ms = Date.now() - t0;
      assert.strictEqual(res.status, 200, 'status ' + res.status);
      assert.strictEqual(res.body.count, 1, 'one hit: ' + JSON.stringify(res.body));
      assert.strictEqual(res.body.threads[0].key, needleKey, 'the hit is thread #140');
      assert.ok(ms < 9000, 'search took ' + ms + 'ms — the old sequential scan needed ~28s for this hit');
    } finally { resetApi(); }
  });

  await check('R2 pmap preserves input order under varied delays; withDeadline times out cleanly', async () => {
    const { pmap, withDeadline } = api._test;
    assert.strictEqual(typeof pmap, 'function', 'pmap exported for tests');
    assert.strictEqual(typeof withDeadline, 'function', 'withDeadline exported for tests');
    const order = await pmap([1, 2, 3, 4, 5], 2, async (n) => {
      await new Promise((r) => setTimeout(r, (6 - n) * 20));
      return n * 10;
    });
    assert.deepStrictEqual(order, [10, 20, 30, 40, 50], 'results stay in input order');
    const slow = withDeadline(new Promise((r) => setTimeout(() => r('late'), 500)), 50);
    const slowRes = await slow;
    assert.strictEqual(slowRes.timedOut, true, 'slow promise reports timedOut');
    const fast = await withDeadline(Promise.resolve('quick'), 500);
    assert.strictEqual(fast.timedOut, false, 'fast promise is not timed out');
    assert.strictEqual(fast.value, 'quick', 'fast value passes through');
    const failed = await pmap([1, 2, 3], 2, async (n) => { if (n === 2) throw new Error('boom'); return n; });
    assert.deepStrictEqual(failed, [1, null, 3], 'a rejected item resolves to null, never aborts the batch');
  });

  await check('R2 netlify.toml gives cc-conversations-api the 26s maximum timeout', async () => {
    const toml = fs.readFileSync(path.join(ROOT, 'netlify.toml'), 'utf8');
    assert.ok(/\[functions\."cc-conversations-api"\]\s*\n\s*timeout\s*=\s*26/.test(toml), 'timeout = 26 for cc-conversations-api');
  });

  await check('R2 conversations.html: api() aborts at 15s and refreshAll opens the thread before stats land', async () => {
    const html = fs.readFileSync(path.join(ROOT, 'conversations.html'), 'utf8');
    assert.ok(html.includes('AbortController'), 'api() uses an AbortController');
    assert.ok(html.includes('15000'), 'api() aborts at 15s');
    assert.ok(html.includes('Conversations request timed out after 15s'), 'timeout surfaces as a real error');
    // refreshAll must await the threads promise (not an allSettled of
    // both) before opening the thread — the old shape let a slow
    // stats scan delay the ?thread= deep link past the point where
    // the page looked dead.
    const refresh = html.slice(html.indexOf('async function refreshAll()'));
    const refreshBody = refresh.slice(0, refresh.indexOf('\n}\n'));
    assert.ok(refreshBody.includes('Promise.allSettled([threadsP])'), 'refreshAll awaits threads only');
    assert.ok(!refreshBody.includes('Promise.allSettled([statsP, threadsP])'), 'refreshAll no longer waits on stats before opening the thread');
    assert.ok(refreshBody.includes('statsP.catch'), 'the floating stats promise is still observed');
  });

  console.log('— J. R3 feed root-cause fix (Dec 2, 2026) —');

  // A store wrapper with list(), like the real @netlify/blobs store
  // (memStore has get/set/delete only). The rebuild reads keys
  // through list(), so tests that exercise it need this shape.
  function listable(store) {
    return {
      async get(key, opts) { return store.get(key, opts); },
      async set(key, value) { return store.set(key, value); },
      async delete(key) { return store.delete(key); },
      async list() { return { blobs: Array.from(store._data.keys()).map((k) => ({ key: k })), directories: [] }; },
      _data: store._data,
    };
  }
  async function seedRecordOnly(key, messages, extra) {
    // A thread record with NO index entry — the Dec 2 live shape:
    // records present, index dead. Writes the record only.
    const thread = Object.assign({
      key, phone: '+1' + key, name: 'Test Seller', market: 'carolina',
      unread: 0, updatedAt: 1000, messages: messages || [],
    }, extra || {});
    await conv.set(key, JSON.stringify(thread));
    return thread;
  }

  await check('R3 threads: empty index + records present rebuilds the list and heals the index', async () => {
    freshStores();
    try {
      await seedRecordOnly(KEY_A, [{ id: 'm1', dir: 'in', body: 'hello', at: 1000 }]);
      await seedRecordOnly(KEY_B, [{ id: 'm2', dir: 'in', body: 'hi', at: 2000 }]);
      await seedRecordOnly('12525551111', [{ id: 'm3', dir: 'out', body: 'out', at: 3000, status: 'delivered' }]);
      api._test.setStoreFactory(() => listable(conv));
      const res = await callApi({ action: 'threads' });
      assert.strictEqual(res.status, 200, 'status ' + res.status + ': ' + JSON.stringify(res.body).slice(0, 200));
      assert.strictEqual(res.body.count, 3, 'all three records return, not an empty list: ' + JSON.stringify(res.body).slice(0, 200));
      assert.ok(res.body.diag, 'diag rides the response');
      assert.strictEqual(res.body.diag.indexCount, 0, 'the index really was empty');
      assert.strictEqual(res.body.diag.rebuilt, true, 'the list was rebuilt from records');
      assert.strictEqual(res.body.diag.rebuiltCount, 3, 'three records rebuilt');
      const idx = await readIndex();
      assert.strictEqual(Object.keys(idx.threads || {}).length, 3, 'the rebuilt index is persisted, so the next call is fast');
    } finally { resetApi(); }
  });

  await check('R3 threads: empty index with no list() still answers empty, never throws', async () => {
    freshStores();
    try {
      await seedRecordOnly(KEY_A, [{ id: 'm1', dir: 'in', body: 'hello', at: 1000 }]);
      const res = await callApi({ action: 'threads' });
      assert.strictEqual(res.status, 200, 'status ' + res.status);
      assert.strictEqual(res.body.count, 0, 'no list() means no rebuild — an honest empty, not a crash');
      assert.strictEqual(res.body.diag.rebuilt, false, 'diag says no rebuild happened');
    } finally { resetApi(); }
  });

  await check('R3 stats: a message with no timestamp cannot 503 the whole scan', async () => {
    freshStores();
    try {
      const now = Date.now();
      await seedThread(KEY_B, [
        { id: 'bad', dir: 'in', body: 'no timestamp on this one' },
        { id: 'bad2', dir: 'in', body: 'garbage timestamp', at: 'not-a-date' },
        { id: 'good', dir: 'in', body: 'real reply today', at: now, status: 'delivered' },
      ]);
      const res = await callApi({ action: 'stats' });
      assert.strictEqual(res.status, 200, 'status ' + res.status + ': ' + JSON.stringify(res.body).slice(0, 200));
      assert.ok(res.body.totals.replies >= 1, 'the valid reply is still counted: ' + JSON.stringify(res.body.totals));
    } finally { resetApi(); }
  });

  await check('R3 thread action: contact carries the contract dates from the enrollment', async () => {
    freshStores();
    try {
      await seedThread(KEY_B, [{ id: 'm1', dir: 'in', body: 'hello', at: 1000 }]);
      await enroll.set(KEY_B, JSON.stringify({
        phone: '+12525559876', name: 'Christiana Alston', address1: '306 Tyson St', city: 'Greenville', state: 'NC',
        postalCode: '27834', market: 'carolina', tags: ['carolina sms'],
        originalAgreementDate: '2026-11-17', contractDate: '2026-11-20', closingDate: '2027-01-15',
      }));
      const res = await callApi({ action: 'thread', phone: '+12525559876', peek: '1' });
      assert.strictEqual(res.status, 200, 'status ' + res.status);
      assert.strictEqual(res.body.contact.originalAgreementDate, '2026-11-17', 'original agreement date rides the contact');
      assert.strictEqual(res.body.contact.contractDate, '2026-11-20', 'contract date rides the contact');
      assert.strictEqual(res.body.contact.closingDate, '2027-01-15', 'closing date still rides the contact');
    } finally { resetApi(); }
  });

  await check('R3 send: a 317 from-number on a 252 thread is overridden to the 252 pool', async () => {
    freshStores();
    try {
      await seedThread(KEY_B, [{ id: 'm1', dir: 'in', body: 'hello', at: 1000 }], { market: 'carolina' });
      let seenOpts = null;
      api._test.setSmsSender(async (opts) => {
        seenOpts = opts;
        return { id: 'sm-r3', from: opts.from || '+12525387760', segments: 1 };
      });
      const res = await callApi({}, { action: 'send', phone: '+12525559876', body: 'Test message', market: 'carolina', from: '+13179439205' });
      assert.strictEqual(res.status, 200, 'status ' + res.status + ': ' + JSON.stringify(res.body).slice(0, 200));
      assert.strictEqual(res.body.fromUsed, '+12525387760', 'the send went from the Carolina pool, not the 317: ' + JSON.stringify(res.body));
      assert.strictEqual(res.body.fromOverridden, true, 'the override is reported back');
      assert.strictEqual(seenOpts.from, '+12525387760', 'the SMS sender received the overridden number');
      const stored = await conv.get(KEY_B, { type: 'json' });
      assert.strictEqual(stored.ourNumber, '+12525387760', 'the thread remembers the 252 it actually sent from');
    } finally { resetApi(); }
  });

  await check('R3 send: a same-market from-number passes through, and no from-number picks the market pool', async () => {
    freshStores();
    try {
      await seedThread(KEY_B, [{ id: 'm1', dir: 'in', body: 'hello', at: 1000 }], { market: 'carolina' });
      api._test.setSmsSender(async (opts) => ({ id: 'sm-r3', from: opts.from || '+12525387760', segments: 1 }));
      const same = await callApi({}, { action: 'send', phone: '+12525559876', body: 'Test', market: 'carolina', from: '+12523243038' });
      assert.strictEqual(same.body.fromUsed, '+12523243038', 'a Carolina number on a Carolina thread is kept');
      assert.strictEqual(same.body.fromOverridden, false, 'no override reported');
      const none = await callApi({}, { action: 'send', phone: '+12525559876', body: 'Test 2', market: 'carolina' });
      assert.strictEqual(none.body.fromUsed, '+12525387760', 'no from-number picks the market pool first number');
      assert.strictEqual(none.body.fromOverridden, false, 'a server pick is not an override');
    } finally { resetApi(); }
  });

  await check('R3 resolveSendFrom: market inference from the seller area code, unknown numbers pass through', async () => {
    const { resolveSendFrom } = api._test;
    assert.strictEqual(typeof resolveSendFrom, 'function', 'resolveSendFrom exported for tests');
    const r1 = resolveSendFrom('+13179439205', 'carolina', '+12525559876', 'carolina');
    assert.strictEqual(r1.from, '+12525387760', '317 from on a Carolina thread -> Carolina pool');
    assert.strictEqual(r1.overridden, true);
    const r2 = resolveSendFrom('+12523243038', 'carolina', '+12525559876', 'carolina');
    assert.strictEqual(r2.from, '+12523243038', 'Carolina from on a Carolina thread is kept');
    assert.strictEqual(r2.overridden, false);
    const r3 = resolveSendFrom('+13179439205', '', '+12525559876', 'carolina');
    assert.strictEqual(r3.from, '+12525387760', 'no stored market: the seller 252 area code still routes to Carolina');
    assert.strictEqual(r3.overridden, true);
    const r4 = resolveSendFrom('+19995551234', 'carolina', '+12525559876', 'carolina');
    assert.strictEqual(r4.from, '+19995551234', 'a number in no pool passes through unchanged (the guard only overrides a PROVEN cross-market number)');
    assert.strictEqual(r4.overridden, false);
    const r5 = resolveSendFrom('', 'carolina', '+12525559876', 'carolina');
    assert.strictEqual(r5.from, '+12525387760', 'empty from picks the market pool');
  });

  await check('R3 etDateString: missing/garbage timestamps return empty, never throw', async () => {
    const { etDateString } = api._test;
    assert.strictEqual(etDateString(undefined), '', 'undefined at is not a date');
    assert.strictEqual(etDateString(null), '', 'null at is not a date');
    assert.strictEqual(etDateString('not-a-date'), '', 'garbage at is not a date');
    assert.strictEqual(etDateString(''), '', 'empty at is not a date');
    const today = etDateString(Date.now());
    assert.ok(/^\d{4}-\d{2}-\d{2}$/.test(today), 'a real timestamp still formats: ' + today);
  });

  await check('R3 conversations.html: failed loads render as failures, never as an empty list', async () => {
    const html = fs.readFileSync(path.join(ROOT, 'conversations.html'), 'utf8');
    assert.ok(html.includes('threadsError'), 'the page tracks a thread-load error separately from an empty list');
    assert.ok(html.includes('Conversations could not load.'), 'a failed load says it could not load');
    assert.ok(html.includes('threadRetryBtn'), 'a failed load offers a retry');
    assert.ok(html.includes('Feed loaded'), 'a genuinely empty list shows the feed diag, not just an empty state');
    assert.ok(html.includes('Conversations response stalled'), 'a stalled response body is a timeout, not a silent hang');
    assert.ok(html.includes('analyticsRetryBtn'), 'Analytics shows a retry on stats failure, not "Loading…" forever');
    assert.ok(html.includes('Today\\u2019s numbers could not load'), 'the stat cards say the numbers failed, not just "—" (the page source spells the apostrophe as a \\u2019 escape)');
    assert.ok(html.includes('notifError'), 'a failed notifications fetch still renders the bell panel shell');
    assert.ok(html.includes('Original agreement date'), 'the drawer labels the field the way HighLevel does');
    assert.ok(html.includes('originalAgreementDate: v(\'pOrigAgreement\')'), 'the panel saves the original agreement date on the CC record');
    assert.ok(html.includes('contractDate: v(\'pContractDate\')'), 'the panel saves the contract date on the CC record');
    assert.ok(html.includes('ourMarket'), 'the composer default rejects a poisoned cross-market ourNumber');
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
