'use strict';
/*
 * conversations-unarchive-star-regression.js — Dec 14, 2026.
 * Troy: "make sure them stars working." He tried to star buyer
 * (904) 502-0985, hit Archive, thread vanished; no Unarchive UI;
 * star on the archived thread never visibly persisted, Starred 0.
 *
 * Root causes proven in code:
 *  1. Header Archive button always archived (archived:true hardcoded),
 *     no Unarchive path in UI though API supported archived:false.
 *  2. Header star read starred ONLY from the list row; archived
 *     threads are excluded from the list, so no row -> always outline,
 *     and the thread payload carried no starred flag at all.
 *  3. Starred tab filtered only the 50 loaded rows client-side, so a
 *     starred thread past page 1 (or archived) never showed.
 *
 * Fix: API ?starred=1 server filter (favorites incl. archived),
 * thread payload carries archived+starred, search attaches starred;
 * UI Archive/Unarchive toggle, star state from row OR open thread,
 * server response trusted, Starred tab reloads server list.
 *
 * Run: node conversations-unarchive-star-regression.js
 */
const assert = require('assert');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const vm = require('vm');

const ROOT = __dirname;
const FN = path.join(ROOT, 'netlify', 'functions');
const api = require(path.join(FN, 'cc-conversations-api.js'));
const html = fs.readFileSync(path.join(ROOT, 'conversations.html'), 'utf8');
const apiSrc = fs.readFileSync(path.join(FN, 'cc-conversations-api.js'), 'utf8');

let passed = 0, failed = 0;
const failures = [];
async function check(name, fn) {
  try { await fn(); passed++; console.log('  PASS ' + name); }
  catch (e) { failed++; failures.push(name + ': ' + e.message); console.log('  FAIL ' + name + ' — ' + e.message); }
}

function memStore() {
  const data = new Map();
  return {
    async get(key, opts) {
      const v = data.get(key);
      if (v == null) return null;
      return opts && opts.type === 'json' ? JSON.parse(v) : v;
    },
    async set(key, value) { data.set(key, String(value)); },
    async delete(key) { data.delete(key); },
    _data: data,
  };
}
function authHeaders() {
  process.env.GATE_SECRET = 'test-secret';
  const expiry = String(Math.floor(Date.now() / 1000) + 3600);
  const sig = crypto.createHmac('sha256', 'test-secret').update(expiry).digest('hex');
  return { cookie: 'lm_auth=' + expiry + '.' + sig };
}
let conv, enroll;
function freshStores() {
  conv = memStore(); enroll = memStore();
  api._test.setStoreFactory(() => conv);
  api._test.setEnrollStoreFactory(() => enroll);
  api._test.setCcData({ handler: async () => ({ statusCode: 200, body: JSON.stringify({ ok: true, pipelines: [], opportunities: [] }) }) });
  api._test.setWatchdog({ listFlags: async () => ({ flags: [] }), dismissFlag: async () => {} });
  api._test.setDnd({ getState: async () => null, setChannels: async () => ({}) });
  api._test.setSmsSender(async () => ({ id: 'sm-test-1', from: '+19045550100', segments: 1 }));
  api._test.setMessageLookup(async () => ({}));
}
function resetApi() {
  api._test.setStoreFactory(null);
  api._test.setEnrollStoreFactory(null);
  api._test.setCcData(null);
  api._test.setWatchdog(null);
  api._test.setDnd(null);
  api._test.setSmsSender(null);
  api._test.setMessageLookup(null);
  delete process.env.GATE_SECRET;
}
async function callApi(query, body) {
  const res = await api.handler({
    httpMethod: body ? 'POST' : 'GET',
    headers: authHeaders(),
    queryStringParameters: query || {},
    body: body ? JSON.stringify(body) : null,
  });
  return { status: res.statusCode, body: JSON.parse(res.body) };
}
async function seedThread(key, messages, extra) {
  const thread = Object.assign({
    key, phone: '+1' + key, name: '', market: 'florida',
    unread: 0, updatedAt: 1000, messages: messages || [],
  }, extra || {});
  await conv.set(key, JSON.stringify(thread));
  const idx = (await conv.get('index', { type: 'json' })) || { updatedAt: 0, threads: {} };
  idx.threads[key] = {
    phone: thread.phone, name: thread.name, market: thread.market,
    preview: '', lastAt: (extra && extra.lastAt) || 1000,
    lastDir: 'in', lastStatus: '', unread: 0,
    archived: thread.archived === true,
  };
  idx.updatedAt = Date.now();
  await conv.set('index', JSON.stringify(idx));
  return thread;
}

const BUYER = '19045020985'; // (904) 502-0985 — the incident thread shape
const OTHER = '19045550111';
const VOICEMAILS = [
  { id: 'vm1', dir: 'in', kind: 'voicemail', body: 'Voicemail', at: 1000 },
  { id: 'vm2', dir: 'in', kind: 'voicemail', body: 'Voicemail', at: 2000 },
];

(async () => {
  console.log('— server: star + archive interplay —');

  await check('Troy scenario: archive hides from All, star-set persists, starred=1 still finds it', async () => {
    freshStores();
    try {
      await seedThread(BUYER, VOICEMAILS, { lastAt: 2000 });
      await seedThread(OTHER, [{ id: 'x1', dir: 'in', body: 'hi', at: 3000 }], { lastAt: 3000 });
      let res = await callApi({}, { action: 'archive-thread', phone: '+19045020985', archived: true });
      assert.strictEqual(res.body.archived, true);
      res = await callApi({}, { action: 'star-set', phone: '+19045020985', starred: true });
      assert.strictEqual(res.body.starred, true, 'star-set response confirms');
      const all = await callApi({ action: 'threads' });
      assert.ok(!all.body.threads.some((t) => t.key === BUYER), 'All excludes archived');
      const starred = await callApi({ action: 'threads', starred: '1' });
      const row = starred.body.threads.find((t) => t.key === BUYER);
      assert.ok(row, 'Starred server list includes archived favorite');
      assert.strictEqual(row.starred, true);
      assert.strictEqual(row.archived, true);
      assert.strictEqual(starred.body.count, 1, 'only the favorite');
    } finally { resetApi(); }
  });

  await check('thread payload carries archived + starred (header truth after reload)', async () => {
    freshStores();
    try {
      await seedThread(BUYER, VOICEMAILS, { lastAt: 2000 });
      await callApi({}, { action: 'archive-thread', phone: '+19045020985', archived: true });
      await callApi({}, { action: 'star-set', phone: '+19045020985', starred: true });
      const open = await callApi({ action: 'thread', phone: '+19045020985', peek: '1' });
      assert.strictEqual(open.body.thread.archived, true);
      assert.strictEqual(open.body.thread.starred, true, 'star survives reload via payload');
      assert.strictEqual(open.body.thread.messages.length, 2, 'voicemails intact');
    } finally { resetApi(); }
  });

  await check('unarchive payload restores to All and Starred; messages intact', async () => {
    freshStores();
    try {
      await seedThread(BUYER, VOICEMAILS, { lastAt: 2000 });
      await callApi({}, { action: 'archive-thread', phone: '+19045020985', archived: true });
      await callApi({}, { action: 'star-set', phone: '+19045020985', starred: true });
      const res = await callApi({}, { action: 'archive-thread', phone: '+19045020985', archived: false });
      assert.strictEqual(res.body.archived, false);
      const all = await callApi({ action: 'threads' });
      const row = all.body.threads.find((t) => t.key === BUYER);
      assert.ok(row, 'back in All list');
      assert.strictEqual(row.starred, true, 'still starred in All');
      const starred = await callApi({ action: 'threads', starred: '1' });
      assert.ok(starred.body.threads.some((t) => t.key === BUYER), 'in Starred tab list');
      const open = await callApi({ action: 'thread', phone: '+19045020985', peek: '1' });
      assert.strictEqual(open.body.thread.archived, false);
      assert.strictEqual(open.body.thread.messages.length, 2);
    } finally { resetApi(); }
  });

  await check('starred=1 finds a favorite past page 1 (server filter before pagination)', async () => {
    freshStores();
    try {
      await seedThread(BUYER, VOICEMAILS, { lastAt: 1000 });
      for (let i = 0; i < 60; i++) {
        const k = '1904555' + String(1000 + i);
        await seedThread(k, [{ id: 'm' + i, dir: 'in', body: 'hi', at: 5000 + i }], { lastAt: 5000 + i });
      }
      await callApi({}, { action: 'star-set', phone: '+19045020985', starred: true });
      const page1 = await callApi({ action: 'threads', limit: '50' });
      assert.ok(!page1.body.threads.some((t) => t.key === BUYER), 'buyer is past page 1 in All');
      const starred = await callApi({ action: 'threads', starred: '1', limit: '50' });
      assert.deepStrictEqual(starred.body.threads.map((t) => t.key), [BUYER]);
    } finally { resetApi(); }
  });

  await check('unstar removes from starred=1; search attaches starred flag', async () => {
    freshStores();
    try {
      await seedThread(BUYER, [{ id: 'm1', dir: 'in', body: 'offer forty thousand', at: 1000 }], { lastAt: 1000 });
      await callApi({}, { action: 'star-set', phone: '+19045020985', starred: true });
      const found = await callApi({ action: 'search', q: '5020985' });
      const hit = found.body.threads.find((t) => t.key === BUYER);
      assert.ok(hit, 'search finds buyer');
      assert.strictEqual(hit.starred, true, 'search row starred');
      const res = await callApi({}, { action: 'star-set', phone: '+19045020985', starred: false });
      assert.strictEqual(res.body.starred, false);
      const starred = await callApi({ action: 'threads', starred: '1' });
      assert.strictEqual(starred.body.threads.length, 0);
    } finally { resetApi(); }
  });

  console.log('— UI contract (conversations.html) —');

  await check('header renders Unarchive + filled star for archived starred thread with no list row', async () => {
    const start = html.indexOf('function renderThreadHeaderIcons()');
    assert.ok(start !== -1, 'renderThreadHeaderIcons exists');
    const end = html.indexOf('\n}\n', start);
    const fnSrc = html.slice(start, end + 3);
    const els = {};
    const mk = () => ({ textContent: '', title: '', classList: { _s: new Set(), add(c) { this._s.add(c); }, remove(c) { this._s.delete(c); }, toggle(c, on) { if (on) this._s.add(c); else this._s.delete(c); }, contains(c) { return this._s.has(c); } } });
    const sandbox = {
      state: {
        selectedThread: { key: BUYER, phone: '+19045020985', archived: true, starred: true },
        selectedKey: BUYER, threads: [], selectedDnd: null, threadMsgFilter: 'all',
      },
      document: { getElementById: (id) => (els[id] = els[id] || mk()) },
      fmtPhone: (p) => p,
      refreshDialButtons: () => {},
    };
    vm.createContext(sandbox);
    vm.runInContext(fnSrc + '\nrenderThreadHeaderIcons();', sandbox);
    assert.ok(els.threadArchiveBtn.textContent.includes('Unarchive'), 'button reads Unarchive: ' + els.threadArchiveBtn.textContent);
    assert.ok(!els.threadArchiveBtn.classList.contains('hidden'), 'Unarchive visible even though archived');
    assert.strictEqual(els.threadStarBtn.textContent, '★', 'star filled from thread payload, no row needed');
  });

  await check('header renders Archive + outline star for normal unstarred read thread', async () => {
    const start = html.indexOf('function renderThreadHeaderIcons()');
    const end = html.indexOf('\n}\n', start);
    const fnSrc = html.slice(start, end + 3);
    const els = {};
    const mk = () => ({ textContent: '', title: '', classList: { _s: new Set(), add(c) { this._s.add(c); }, remove(c) { this._s.delete(c); }, toggle(c, on) { if (on) this._s.add(c); else this._s.delete(c); }, contains(c) { return this._s.has(c); } } });
    const sandbox = {
      state: {
        selectedThread: { key: BUYER, phone: '+19045020985', archived: false, starred: false },
        selectedKey: BUYER, threads: [{ key: BUYER, unread: 0, starred: false }],
        selectedDnd: null, threadMsgFilter: 'all',
      },
      document: { getElementById: (id) => (els[id] = els[id] || mk()) },
      fmtPhone: (p) => p,
      refreshDialButtons: () => {},
    };
    vm.createContext(sandbox);
    vm.runInContext(fnSrc + '\nrenderThreadHeaderIcons();', sandbox);
    assert.ok(els.threadArchiveBtn.textContent.includes('Archive') && !els.threadArchiveBtn.textContent.includes('Unarchive'));
    assert.strictEqual(els.threadStarBtn.textContent, '☆');
  });

  await check('archive button toggles payload; star handlers trust server response', async () => {
    assert.ok(html.includes('var wantArchived = !t.archived;'), 'toggle derives from thread state');
    assert.ok(html.includes("action: 'archive-thread', phone: t.phone, archived: wantArchived"), 'unarchive payload archived:false reachable');
    const hdr = html.slice(html.indexOf("getElementById('threadArchiveBtn').addEventListener"));
    assert.ok(!hdr.slice(0, 1600).includes('archived: true'), 'header handler has no hardcoded archive-only payload (bulk archive may)');
    assert.ok(html.includes("toast('Unarchived"), 'unarchive toast confirms');
    assert.ok((html.match(/typeof res\.starred === 'boolean'/g) || []).length >= 2, 'row + header star trust server starred');
    assert.ok(html.includes('t.starred = now;'), 'header star persists onto open thread');
  });

  await check('Starred tab fetches server list and reloads on tab switch', async () => {
    assert.ok(html.includes("'&starred=1'"), 'loadThreads sends starred=1 on Starred tab');
    assert.ok(html.includes("prevTab === 'starred' || state.listTab === 'starred'"), 'tab switch reloads');
    assert.ok(apiSrc.includes("params.starred === '1'"), 'API starred param');
    assert.ok(apiSrc.includes('thread.starred = !!starsNow[key]'), 'thread payload starred');
  });


  await check('Unread tab server list finds unread past page 1', async () => {
    freshStores();
    try {
      await seedThread(BUYER, VOICEMAILS, { lastAt: 1000, unread: 2 });
      // seedThread index unread is 0; set it directly
      const idx = await conv.get('index', { type: 'json' });
      idx.threads[BUYER].unread = 2;
      await conv.set('index', JSON.stringify(idx));
      for (let i = 0; i < 60; i++) {
        const k = '1904555' + String(1000 + i);
        await seedThread(k, [{ id: 'm' + i, dir: 'in', body: 'hi', at: 5000 + i }], { lastAt: 5000 + i });
      }
      const unread = await callApi({ action: 'threads', unread: '1', limit: '50' });
      assert.deepStrictEqual(unread.body.threads.map((t) => t.key), [BUYER]);
      assert.ok(html.includes("'&unread=1'"), 'client sends unread=1 on Unread tab');
    } finally { resetApi(); }
  });

  await check('bulk Unarchive exists and runs archived:false per selected thread', async () => {
    assert.ok(html.includes('id="bulkUnarchiveBtn"'), 'bulk bar carries Unarchive');
    assert.ok(html.includes('bulkUnarchiveSelected'), 'bulk unarchive handler fn');
    assert.ok(html.includes("closest('#bulkUnarchiveBtn')"), 'bulk unarchive click wired');
    assert.ok(html.includes('archived: wantArchived'), 'bulk payload toggles both ways');
  });

  await check('no duplicate dead action handlers (mark-unread/tag-set/star-set/search)', async () => {
    for (const a of ['mark-unread', 'tag-set', 'star-set', 'search', 'archive-thread', 'delete-thread']) {
      const n = (apiSrc.match(new RegExp("action === '" + a + "'", 'g')) || []).length;
      assert.strictEqual(n, 1, a + ' handler count ' + n);
    }
  });

  await check('every header/row/tab control has a handler (button inventory)', async () => {
    const ids = ['threadFilterBtn','callBtn','threadArchiveBtn','threadStarBtn','markUnreadBtn',
      'threadDeleteBtn','contactPanelReopen','threadMsgFilterClear','inboundAnswerBtn',
      'inboundDeclineBtn','inboundEndBtn','newThreadBtn','newSendBtn','newCancelBtn',
      'refreshBtn','notifBtn','dndUnblockBtn','dndBannerX'];
    for (const id of ids) {
      const wired = html.includes("getElementById('" + id + "').addEventListener") ||
        html.includes("closest('#" + id + "')");
      assert.ok(wired, id + ' wired');
    }
    // array-wired voice controls + external push + delegated bulk/tabs/rows
    for (const token of ['__SPK_BTNS', '__MUTE_BTNS', '__HOLD_BTNS', 'bulkArchiveBtn',
      'bulkDeleteBtn', 'bulkClearBtn', 'data-list-tab', 'data-star-key', 'data-load-more',
      'selectAllCheck', 'row-check', 'data-market', 'sortBtn', 'listFilterBtn']) {
      assert.ok(html.includes(token), token + ' present');
    }
    assert.ok(html.includes('assets/push.js'), 'pushBtn wired by assets/push.js');
  });

  console.log('— mark read/unread cycle + Archive while unread (Dec 14 follow-up) —');

  await check('mark-unread -> mark-read -> mark-unread -> mark-read cycle persists in list + totals', async () => {
    freshStores();
    try {
      await seedThread(BUYER, VOICEMAILS, { lastAt: 2000 });
      let res = await callApi({}, { action: 'mark-unread', phone: '+19045020985' });
      assert.strictEqual(res.body.unread, 1, 'mark-unread sets 1');
      let list = await callApi({ action: 'threads' });
      assert.strictEqual(list.body.threads.find((t) => t.key === BUYER).unread, 1, 'row unread');
      assert.strictEqual(list.body.unreadThreads, 1);
      assert.strictEqual(list.body.unreadTotal, 1);
      // The live fail: Mark as read on the already-open thread never
      // reached the server. Explicit action must clear it.
      res = await callApi({}, { action: 'mark-read', phone: '+19045020985' });
      assert.strictEqual(res.body.unread, 0, 'mark-read clears');
      assert.strictEqual(res.body.markedRead, 1, 'reports how many cleared');
      list = await callApi({ action: 'threads' });
      assert.strictEqual(list.body.threads.find((t) => t.key === BUYER).unread, 0, 'row read after mark-read');
      assert.strictEqual(list.body.unreadThreads, 0, 'badge total down');
      assert.strictEqual(list.body.unreadTotal, 0);
      const peek = await callApi({ action: 'thread', phone: '+19045020985', peek: '1' });
      assert.strictEqual(peek.body.thread.unread, 0, 'persisted read on reload (peek does not re-mark)');
      // Toggle again both ways — repeatedly, not once.
      res = await callApi({}, { action: 'mark-unread', phone: '+19045020985' });
      assert.strictEqual(res.body.unread, 1, 'second mark-unread');
      res = await callApi({}, { action: 'mark-read', phone: '+19045020985' });
      assert.strictEqual(res.body.unread, 0, 'second mark-read');
      list = await callApi({ action: 'threads', unread: '1' });
      assert.strictEqual(list.body.threads.length, 0, 'gone from Unread tab');
      const missing = await callApi({}, { action: 'mark-read', phone: '+19045559999' });
      assert.ok(missing.status >= 400, 'mark-read on no conversation errors, no shell created');
    } finally { resetApi(); }
  });

  await check('header: Archive visible while unread, envelope reads Mark as read', async () => {
    const start = html.indexOf('function renderThreadHeaderIcons()');
    const end = html.indexOf('\n}\n', start);
    const fnSrc = html.slice(start, end + 3);
    const els = {};
    const mk = () => ({ textContent: '', title: '', classList: { _s: new Set(['hidden']), add(c) { this._s.add(c); }, remove(c) { this._s.delete(c); }, toggle(c, on) { if (on) this._s.add(c); else this._s.delete(c); }, contains(c) { return this._s.has(c); } } });
    const sandbox = {
      state: {
        selectedThread: { key: BUYER, phone: '+19045020985', archived: false, starred: true, unread: 1 },
        selectedKey: BUYER, threads: [{ key: BUYER, unread: 1, starred: true }],
        selectedDnd: null, threadMsgFilter: 'all',
      },
      document: { getElementById: (id) => (els[id] = els[id] || mk()) },
      fmtPhone: (p) => p,
      refreshDialButtons: () => {},
    };
    vm.createContext(sandbox);
    vm.runInContext(fnSrc + '\nrenderThreadHeaderIcons();', sandbox);
    assert.ok(!els.threadArchiveBtn.classList.contains('hidden'), 'Archive NOT hidden while unread');
    assert.ok(els.threadArchiveBtn.textContent.includes('Archive'));
    assert.ok(els.markUnreadBtn.textContent.includes('Mark as read'), 'envelope: ' + els.markUnreadBtn.textContent);
    // Read state flips label back, Archive still visible.
    sandbox.state.threads[0].unread = 0;
    sandbox.state.selectedThread.unread = 0;
    vm.runInContext('renderThreadHeaderIcons();', sandbox);
    assert.ok(els.markUnreadBtn.textContent.includes('Mark unread'), 'envelope flips: ' + els.markUnreadBtn.textContent);
    assert.ok(!els.threadArchiveBtn.classList.contains('hidden'), 'Archive visible while read too');
  });

  await check('envelope handler calls mark-read API (no selectThread re-open shortcut)', async () => {
    const hStart = html.indexOf("getElementById('markUnreadBtn').addEventListener");
    assert.ok(hStart !== -1, 'envelope handler exists');
    const handler = html.slice(hStart, hStart + 2200);
    assert.ok(handler.includes("'mark-read'"), 'mark-read action reachable');
    assert.ok(handler.includes("'mark-unread'"), 'mark-unread action reachable');
    assert.ok(!handler.includes('selectThread'), 'no re-open shortcut (already-open guard swallowed it)');
    assert.ok(handler.includes("toast(wantRead ? 'Marked read.' : 'Marked unread.')"), 'correct toast per direction');
    assert.ok(handler.includes('t.unread = now;'), 'open thread unread synced from server');
    assert.ok(!html.includes('absent while unread'), 'old hide-Archive-while-unread rule gone');
    const n = (apiSrc.match(/action === 'mark-read'/g) || []).length;
    assert.strictEqual(n, 1, 'exactly one mark-read handler');
  });

  console.log('— toggle cycles both directions (Troy Dec 14 9:10 PM: wired is not working) —');

  await check('star -> unstar -> star cycle, persisted payload each step', async () => {
    freshStores();
    try {
      await seedThread(BUYER, VOICEMAILS, { lastAt: 2000 });
      let res = await callApi({}, { action: 'star-set', phone: '+19045020985', starred: true });
      assert.strictEqual(res.body.starred, true);
      let open = await callApi({ action: 'thread', phone: '+19045020985', peek: '1' });
      assert.strictEqual(open.body.thread.starred, true, 'star persists reload');
      res = await callApi({}, { action: 'star-set', phone: '+19045020985', starred: false });
      assert.strictEqual(res.body.starred, false, 'unstar');
      open = await callApi({ action: 'thread', phone: '+19045020985', peek: '1' });
      assert.strictEqual(open.body.thread.starred, false, 'unstar persists reload');
      let starred = await callApi({ action: 'threads', starred: '1' });
      assert.strictEqual(starred.body.threads.length, 0, 'out of Starred tab');
      res = await callApi({}, { action: 'star-set', phone: '+19045020985', starred: true });
      assert.strictEqual(res.body.starred, true, 're-star');
      starred = await callApi({ action: 'threads', starred: '1' });
      assert.deepStrictEqual(starred.body.threads.map((t) => t.key), [BUYER], 'back in Starred tab');
    } finally { resetApi(); }
  });

  await check('archive -> unarchive -> archive -> unarchive cycle, list membership each step', async () => {
    freshStores();
    try {
      await seedThread(BUYER, VOICEMAILS, { lastAt: 2000 });
      const inAll = async () => (await callApi({ action: 'threads' })).body.threads.some((t) => t.key === BUYER);
      assert.strictEqual(await inAll(), true, 'starts in All');
      let res = await callApi({}, { action: 'archive-thread', phone: '+19045020985', archived: true });
      assert.strictEqual(res.body.archived, true);
      assert.strictEqual(await inAll(), false, 'archived out of All');
      res = await callApi({}, { action: 'archive-thread', phone: '+19045020985', archived: false });
      assert.strictEqual(res.body.archived, false);
      assert.strictEqual(await inAll(), true, 'unarchived back in All');
      res = await callApi({}, { action: 'archive-thread', phone: '+19045020985', archived: true });
      assert.strictEqual(await inAll(), false, 're-archived out');
      res = await callApi({}, { action: 'archive-thread', phone: '+19045020985', archived: false });
      assert.strictEqual(await inAll(), true, 'ends unarchived in All');
      const open = await callApi({ action: 'thread', phone: '+19045020985', peek: '1' });
      assert.strictEqual(open.body.thread.archived, false, 'persisted unarchived reload');
      assert.strictEqual(open.body.thread.messages.length, 2, 'voicemails intact through cycle');
    } finally { resetApi(); }
  });

  await check('DND on -> off cycle returns state and writes timeline events', async () => {
    freshStores();
    try {
      await seedThread(BUYER, VOICEMAILS, { lastAt: 2000 });
      let dndState = { channels: { sms: false, email: false, call: false }, anyOn: false, allOn: false };
      api._test.setDnd({
        getState: async () => dndState,
        setChannels: async (key, channels) => {
          dndState = { channels, anyOn: !!(channels.sms || channels.email || channels.call), allOn: !!(channels.sms && channels.email && channels.call) };
          return dndState;
        },
      });
      let res = await callApi({}, { action: 'dnd-set', phone: '+19045020985', channels: { sms: true, email: true, call: true } });
      assert.strictEqual(res.body.dnd.allOn, true, 'DND on all channels');
      res = await callApi({}, { action: 'dnd-set', phone: '+19045020985', channels: { sms: false, email: false, call: false } });
      assert.strictEqual(res.body.dnd.anyOn, false, 'DND off');
      const open = await callApi({ action: 'thread', phone: '+19045020985', peek: '1' });
      const events = open.body.thread.messages.filter((m) => m.kind === 'dnd-event');
      assert.strictEqual(events.length, 2, 'both flips on timeline');
      assert.ok(/DND enabled/.test(events[0].body) && /DND removed/.test(events[1].body), 'event wording per direction');
      assert.strictEqual(open.body.thread.unread, 0, 'DND flips never bump unread');
    } finally { resetApi(); }
  });

  await check('bulk select-all render + bulk archive/unarchive cycle + clear contract', async () => {
    // renderSelectAllRow: count + checked state reflect selection
    const rStart = html.indexOf('function renderSelectAllRow(list)');
    const rEnd = html.indexOf('\n}\n', rStart);
    const rowEl = { innerHTML: '' };
    const sandbox = {
      state: { selectedKeys: { [BUYER]: true, [OTHER]: true } },
      document: { getElementById: () => rowEl },
    };
    vm.createContext(sandbox);
    vm.runInContext(html.slice(rStart, rEnd + 3) + '\nrenderSelectAllRow([{key:"' + BUYER + '"},{key:"' + OTHER + '"}]);', sandbox);
    assert.ok(rowEl.innerHTML.includes('2 selected'), 'bulk count: ' + rowEl.innerHTML.slice(0, 120));
    assert.ok(rowEl.innerHTML.includes('checked'), 'select-all checked when all selected');
    assert.ok(rowEl.innerHTML.includes('bulkArchiveBtn') && rowEl.innerHTML.includes('bulkUnarchiveBtn') && rowEl.innerHTML.includes('bulkClearBtn'), 'bulk bar complete');
    // bulkSetArchived both directions against a fake api
    const bStart = html.indexOf('async function bulkSetArchived(wantArchived)');
    const bEnd = html.indexOf('async function bulkDeleteSelected()');
    const calls = []; const toasts = [];
    const sb2 = {
      state: {
        selectedKeys: { [BUYER]: true }, selectedKey: BUYER,
        selectedThread: { key: BUYER, archived: false },
        threads: [{ key: BUYER, phone: '+19045020985' }], allThreads: null, listVersion: 'x',
      },
      api: async (p, body) => { calls.push(body); return { ok: true, archived: body.archived }; },
      renderThreadHeaderIcons: () => {}, toast: (m) => toasts.push(m), loadThreads: async () => true,
    };
    vm.createContext(sb2);
    await vm.runInContext(html.slice(bStart, bEnd) + '\nbulkArchiveSelected();', sb2);
    assert.deepStrictEqual(calls.map((c) => c.archived), [true], 'bulk archive payload');
    assert.strictEqual(sb2.state.selectedThread.archived, true, 'open thread state follows bulk archive');
    assert.strictEqual(Object.keys(sb2.state.selectedKeys).length, 0, 'selection cleared after bulk');
    sb2.state.selectedKeys = { [BUYER]: true };
    await vm.runInContext('bulkUnarchiveSelected();', sb2);
    assert.deepStrictEqual(calls.map((c) => c.archived), [true, false], 'bulk unarchive payload');
    assert.strictEqual(sb2.state.selectedThread.archived, false, 'open thread state follows bulk unarchive');
    assert.ok(toasts.some((t) => t.startsWith('Archived 1')) && toasts.some((t) => t.startsWith('Unarchived 1')), 'bulk toasts per direction: ' + toasts.join(' | '));
    // select-all change + Clear wiring (inline init handlers)
    assert.ok(html.includes("ev.target.id !== 'selectAllCheck'"), 'select-all change handler');
    assert.ok(html.includes('delete state.selectedKeys[t.key]'), 'select-all uncheck deselects');
    assert.ok(html.includes("closest('#bulkClearBtn')") && html.includes('state.selectedKeys = {}; renderThreads();'), 'Clear empties selection and re-renders');
  });

  console.log('\nconversations-unarchive-star-regression: ' + passed + ' passed, ' + failed + ' failed');
  if (failures.length) { console.log('FAILURES:\n  - ' + failures.join('\n  - ')); process.exit(1); }
})().catch((e) => { console.error(e); process.exit(1); });
