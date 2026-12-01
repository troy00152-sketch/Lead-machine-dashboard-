// Tests for the Command Center dashboard counters round (Nov 28, 2026
// — sweep defects 1, 5, 6, 7): pipeline-strip tiles read ONE source,
// the bell badge equals the open flags and opens a panel in place,
// market pills derive from the live workflows list, and the Master
// Buyers badge reads the live buyers file.
// Run: node ~/workspace/standalone-build/tests/cc-dashboard-counters-test.js
// Static checks on index.html + execution of the real page functions
// in a vm against stub DOM/fetch (conversations-html-test.js pattern).
// No network, no sends, no deploys.
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const file = path.join(__dirname, '..', '..', 'dashboard-src', 'index.html');
const raw = fs.readFileSync(file, 'utf8');
const markup = raw
  .replace(/<script[\s\S]*?<\/script>/gi, '')
  .replace(/<style[\s\S]*?<\/style>/gi, '');

let passed = 0;
function check(name, fn) {
  try {
    fn();
    passed += 1;
    console.log('  ok -', name);
  } catch (e) {
    console.error('FAIL -', name);
    console.error(e);
    process.exitCode = 1;
    throw e;
  }
}
const pending = [];
function checkAsync(name, fn) {
  pending.push((async () => {
    try {
      await fn();
      passed += 1;
      console.log('  ok -', name);
    } catch (e) {
      console.error('FAIL -', name);
      console.error(e);
      process.exitCode = 1;
      throw e;
    }
  })());
}

const script = raw.match(/<script(?![^>]*src)[\s\S]*?<\/script>/gi)
  .map((s) => s.replace(/^<script[^>]*>/i, '').replace(/<\/script>$/i, ''))
  .join('\n');
function extractFn(src, name) {
  let i = src.indexOf('function ' + name + '(');
  if (i < 0) throw new Error('missing ' + name);
  let j = src.indexOf('{', i);
  let depth = 0;
  for (let k = j; k < src.length; k++) {
    if (src[k] === '{') depth++;
    if (src[k] === '}') { depth--; if (!depth) return src.slice(i, k + 1); }
  }
  throw new Error('unbalanced ' + name);
}
function extractAsyncFn(src, name) {
  let i = src.indexOf('function ' + name + '(');
  if (i < 0) throw new Error('missing ' + name);
  if (src.slice(Math.max(0, i - 6), i) === 'async ') i -= 6;
  let j = src.indexOf('{', i);
  let depth = 0;
  for (let k = j; k < src.length; k++) {
    if (src[k] === '{') depth++;
    if (src[k] === '}') { depth--; if (!depth) return src.slice(i, k + 1); }
  }
  throw new Error('unbalanced ' + name);
}

// ---- defect 1: pipeline strip reads ONE source (CC stats) ----
check('no stale hardcoded tile figures anywhere in the dashboard', () => {
  assert.ok(!raw.includes('34,683'), 'the stale 34,683 buyer count must be gone entirely');
  assert.ok(!raw.includes('RELAUNCHING'), 'the RELAUNCHING label must be gone');
  assert.ok(!/Oct 23/i.test(raw), 'the past Oct 23 date must be gone entirely');
  assert.ok(!raw.includes('7,339'), 'no stale hardcoded buyer literal');
});

check('strip SMS cards read the stats state, never the feed payload', () => {
  const start = raw.indexOf('function pipelineStripRenderData(');
  assert.ok(start !== -1, 'pipelineStripRenderData not found');
  const fn = raw.slice(start, raw.indexOf('var pipelineStripGen', start));
  assert.ok(fn.includes('pipelineStripStatsCell(pipelineStripStats.replies)'), 'replies card must come from the stats state');
  assert.ok(fn.includes('pipelineStripStatsCell(pipelineStripStats.messages)'), 'messages card must come from the stats state');
  assert.ok(!fn.includes('d.repliesToday'), 'the feed replies figure must never render: ' + fn.slice(0, 400));
  assert.ok(!fn.includes('d.messagesToday'), 'the feed messages figure must never render');
  assert.ok(fn.includes('pipelineStripStats.asOf'), 'the timestamp must come from the stats fetch');
  // The feed timestamp survives in exactly ONE place: the stale
  // warning, which labels the last-known CRM (booked / under
  // contract) numbers — never the SMS cards or the foot.
  const genRefs = fn.match(/d\.generatedAt/g) || [];
  assert.strictEqual(genRefs.length, 1, 'd.generatedAt must appear only in the stale-CRM warning, found ' + genRefs.length);
  assert.ok(fn.includes('Live refresh failed'), 'that one use must be the stale warning');
});

check('strip cache never stores replies/messages; stats fetch starts before the feed', () => {
  const save = raw.indexOf('function pipelineStripSaveCache(');
  assert.ok(save !== -1, 'pipelineStripSaveCache not found');
  const saveFn = raw.slice(save, raw.indexOf('function pipelineStripUnavailable', save));
  assert.ok(saveFn.includes('delete clean.repliesToday;'), 'cached payload must drop repliesToday');
  assert.ok(saveFn.includes('delete clean.messagesToday;'), 'cached payload must drop messagesToday');
  const render = raw.indexOf('async function renderPipelineStrip()');
  assert.ok(render !== -1, 'renderPipelineStrip not found');
  const renderFn = raw.slice(render, raw.indexOf('/* ---- Seller Call Coach', render));
  assert.ok(
    renderFn.indexOf('pipelineStripFetchStats(gen)') < renderFn.indexOf('pipelineStripFetchOnce()'),
    'the stats fetch must start before the feed fetch — the SMS cards never wait on the CRM feed'
  );
  assert.ok(renderFn.includes('pipelineStripStats = { state: \'loading\''), 'every render resets the stats state to loading ("…" first)');
});

check('pipelineStripStatsCell: "…" while loading, "—" on failure, value when ok', () => {
  const sb = { pipelineStripStats: { state: 'loading', replies: null, messages: null, asOf: null }, console };
  vm.createContext(sb);
  vm.runInContext(extractFn(script, 'pipelineStripStatsCell'), sb, { filename: 'stripcell-check.js' });
  assert.strictEqual(vm.runInContext('pipelineStripStatsCell(24)', sb), '…', 'loading shows "…" even when a value is passed');
  sb.pipelineStripStats = { state: 'fail', replies: null, messages: null, asOf: null };
  assert.strictEqual(vm.runInContext('pipelineStripStatsCell(24)', sb), '—', 'a failed fetch shows "—", never 0');
  sb.pipelineStripStats = { state: 'ok', replies: 24, messages: 211, asOf: '2026-11-28T20:41:00-05:00' };
  assert.strictEqual(vm.runInContext('pipelineStripStatsCell(24)', sb), 24);
  assert.strictEqual(vm.runInContext('pipelineStripStatsCell(211)', sb), 211);
  assert.strictEqual(vm.runInContext('pipelineStripStatsCell(null)', sb), '—', 'a null figure inside an ok payload still shows "—"');
});

check('strip render: a stale feed payload (0 replies / 999 messages) never paints the SMS cards', () => {
  const zone = { innerHTML: '' };
  const sb = {
    document: { getElementById() { return zone; } },
    pipelineStripStats: { state: 'loading', replies: null, messages: null, asOf: null },
    console,
  };
  vm.createContext(sb);
  vm.runInContext(
    extractFn(script, 'esc') + '\n' + extractFn(script, 'pipelineStripTime') + '\n' +
    extractFn(script, 'pipelineStripStatsCell') + '\n' + extractFn(script, 'pipelineStripRenderData'),
    sb, { filename: 'strip-render-check.js' });
  // The exact sweep poison: the HL feed's repliesToday 0 and a
  // messages figure that is not the stats attempts total.
  const feed = {
    partial: false, outcome: 'ok', repliesToday: 0, messagesToday: 999,
    bookedCount: 0, underContractCount: 0, generatedAt: '2026-11-28T17:37:00-05:00', notes: [],
  };
  const smsCards = () => {
    const m = zone.innerHTML.match(/<div class="num">([^<]*)<\/div><div class="lbl">💬 (Seller replies today|Messages today)<\/div>/g) || [];
    return m.map((s) => s.match(/<div class="num">([^<]*)<\/div>/)[1]);
  };
  vm.runInContext('pipelineStripRenderData(document.getElementById("z"), ' + JSON.stringify(feed) + ', false);', sb);
  assert.deepStrictEqual(smsCards(), ['…', '…'], 'loading: both SMS cards are "…", got ' + zone.innerHTML);
  assert.ok(!zone.innerHTML.includes('>999<'), 'the feed messages figure must never render');
  assert.ok(zone.innerHTML.includes('Updating seller replies'), 'loading foot must say so, not stamp a stale time');
  assert.ok(!zone.innerHTML.includes('5:37'), 'the lagged feed timestamp must never stamp the strip');
  // Stats land: the real 24/211 + the actual fetch time.
  sb.pipelineStripStats = { state: 'ok', replies: 24, messages: 211, asOf: '2026-11-28T20:41:00-05:00' };
  vm.runInContext('pipelineStripRenderData(document.getElementById("z"), ' + JSON.stringify(feed) + ', false);', sb);
  assert.deepStrictEqual(smsCards(), ['24', '211'], 'ok: cards read the stats totals, got ' + zone.innerHTML);
  assert.ok(zone.innerHTML.includes('8:41 PM'), 'foot must carry the actual stats-fetch time, got ' + zone.innerHTML);
  // Stats fail: "—", never the feed's 0.
  sb.pipelineStripStats = { state: 'fail', replies: null, messages: null, asOf: null };
  vm.runInContext('pipelineStripRenderData(document.getElementById("z"), ' + JSON.stringify(feed) + ', false);', sb);
  assert.deepStrictEqual(smsCards(), ['—', '—'], 'failed: both SMS cards are "—", never 0');
  assert.ok(zone.innerHTML.includes('stats fetch failed'), 'failed foot must say the figures are unavailable');
});

// ---- defect 5: bell badge === open flags, panel opens in place ----
check('bell never navigates to Conversations; panel markup + close paths exist', () => {
  assert.ok(markup.includes('id="ccNotifPanel"'), 'missing #ccNotifPanel in the topbar');
  assert.ok(!raw.includes("window.location.href = '/conversations.html'"), 'the bell must never navigate to Conversations');
  assert.ok(raw.includes("window.location.href = '/conversations.html?thread='"), 'a panel ROW opens its conversation via ?thread=');
  assert.ok(raw.includes('function renderCcNotifPanel'), 'missing renderCcNotifPanel');
  assert.ok(raw.includes('function closeCcNotifPanel'), 'missing closeCcNotifPanel');
  assert.ok(raw.includes("if(ev.key === 'Escape') closeCcNotifPanel();"), 'Escape must close the dashboard panel');
  assert.ok(raw.includes("t.closest('#ccNotifPanel') || t.closest('#ccNotifBtn')"), 'outside-click close must ignore clicks inside the panel or on the bell');
  assert.ok(raw.includes('data-ccn-close'), 'panel needs its own ✕ close button');
  assert.ok(raw.includes('data-ccn-dismiss'), 'panel rows need a dismiss ✕');
  assert.ok(raw.includes('No open alerts.'), 'panel must say "No open alerts" when zero');
});

check('loadCcBell: badge always a number, 0 on failure, recomputed on a tick', () => {
  const start = raw.indexOf('async function loadCcBell()');
  assert.ok(start !== -1, 'loadCcBell not found');
  const fn = raw.slice(start, raw.indexOf('function openCcNotifThread', start));
  assert.ok(fn.includes("c.textContent = '0';"), 'a failed flags fetch must show 0, never a stale number');
  assert.ok(fn.includes('openCount === flags.length') || fn.includes('openCount'), 'badge must derive from the open groups');
  assert.ok(raw.includes('setInterval(loadCcBell, 60000)'), 'the badge must be recomputed on a tick, not just on load');
});

checkAsync('loadCcBell execution: badge === open rows; failure reads 0 with "No open alerts"', async () => {
  function el() { return { textContent: '', style: {}, innerHTML: '', classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } } }; }
  const panel = el();
  const count = el();
  const btn = el();
  const sb = {
    document: {
      getElementById(id) {
        if (id === 'ccNotifPanel') return panel;
        if (id === 'ccNotifCount') return count;
        if (id === 'ccNotifBtn') return btn;
        return el();
      },
    },
    fetch: null,
    console,
  };
  vm.createContext(sb);
  vm.runInContext(
    'var ccNotifFlags = []; var ccNotifResolvedFlags = [];\n' +
    extractFn(script, 'esc') + '\n' + extractFn(script, 'ccNotifTime') + '\n' +
    // Dec 1, 2026 — renderCcNotifPanel now calls ccNotifDirLabel (added
    // by the Conversations parity pass); the vm sandbox must define it
    // or render throws inside loadCcBell's try and the catch zeroes
    // the badge (the pre-existing failure: badge '0' with 6 flags).
    extractFn(script, 'ccNotifDir') + '\n' + extractFn(script, 'ccNotifDirLabel') + '\n' +
    extractFn(script, 'renderCcNotifPanel') + '\n' + extractAsyncFn(script, 'loadCcBell'),
    sb, { filename: 'bell-check.js' });
  // Six open flags, two resolved: badge 6, six open rows, resolved below.
  sb.fetch = () => Promise.resolve({
    ok: true,
    json: () => Promise.resolve({
      flags: [1, 2, 3, 4, 5, 6].map((i) => ({ id: 'f' + i, name: 'Seller ' + i, phone: '+1252555000' + i, preview: 'unreplied text ' + i, at: 1700000000000, count: 1 })),
      resolvedFlags: [{ id: 'r1', name: 'Old', preview: 'resolved', at: 1700000000000, count: 0 }],
      openCount: 6,
    }),
  });
  await vm.runInContext('loadCcBell()', sb);
  assert.strictEqual(count.textContent, '6', 'badge must equal the open-flag count, got ' + count.textContent);
  assert.strictEqual((panel.innerHTML.match(/class="ccn-item"/g) || []).length, 6, 'panel main list must hold exactly the 6 open rows');
  assert.ok(panel.innerHTML.includes('Resolved'), 'resolved rows render below, muted');
  assert.ok(!panel.innerHTML.includes('No open alerts'), 'six open flags means no empty state');
  // Fetch fails: badge 0, panel honest — never the stale 6.
  sb.fetch = () => Promise.reject(new Error('notifications unreachable'));
  await vm.runInContext('loadCcBell()', sb);
  assert.strictEqual(count.textContent, '0', 'a failed fetch must read 0, got ' + count.textContent);
  assert.ok(panel.innerHTML.includes('No open alerts.'), 'failed fetch must render the empty state, got ' + panel.innerHTML);
  // Zero open flags: badge 0, empty state.
  sb.fetch = () => Promise.resolve({ ok: true, json: () => Promise.resolve({ flags: [], resolvedFlags: [], openCount: 0 }) });
  await vm.runInContext('loadCcBell()', sb);
  assert.strictEqual(count.textContent, '0');
  assert.ok(panel.innerHTML.includes('No open alerts.'));
});

// ---- defect 6: market pills from the live workflows list ----
check('market pills: no hardcoded labels, live derivation wired', () => {
  for (const id of ['mktPill-indianapolis', 'mktPill-cleveland', 'mktPill-kansascity', 'mktPill-carolina', 'mktPill-florida']) {
    assert.ok(markup.includes('id="' + id + '"'), 'missing #' + id);
  }
  assert.ok(raw.includes('var MARKET_PILL_MAP'), 'missing MARKET_PILL_MAP');
  assert.ok(raw.includes('function loadMarketPills'), 'missing loadMarketPills');
  assert.ok(raw.includes('cc-workflows-api?action=list'), 'pills must read the live CC workflows list');
  assert.ok(raw.includes("w.kind === 'bot-reply'"), 'bot-reply rows must never set a pill');
  assert.ok(raw.includes("'● LIVE'"), 'a published workflow must render ● LIVE');
  assert.ok(raw.includes("setPill(m.id, '—', false)"), 'an unreadable workflows list must show "—"');
  assert.ok(raw.includes('loadMarketPills();'), 'pills must load on page open');
});

checkAsync('loadMarketPills execution: published → LIVE, draft → DRAFT, bot-reply ignored, failure → "—"', async () => {
  const pills = {};
  function pillEl() { return { textContent: '…', className: 'pill pill-draft' }; }
  const mapSrc = raw.match(/var MARKET_PILL_MAP = \[[\s\S]*?\];/);
  assert.ok(mapSrc, 'MARKET_PILL_MAP declaration not found');
  const sb = {
    document: {
      getElementById(id) {
        if (!id.startsWith('mktPill-')) return null;
        if (!pills[id]) pills[id] = pillEl();
        return pills[id];
      },
    },
    fetch: null,
    console,
  };
  vm.createContext(sb);
  vm.runInContext(mapSrc[0] + '\n' + extractAsyncFn(script, 'loadMarketPills'), sb, { filename: 'pills-check.js' });
  // The sweep's live state: all 5 SMS workflows PUBLISHED — but the
  // Carolina bot-reply row is ALSO published, and must not mask a
  // draft SMS workflow. Carolina SMS is draft here to prove it.
  sb.fetch = () => Promise.resolve({
    ok: true,
    json: () => Promise.resolve({
      workflows: [
        { id: 'indianapolis', status: 'published' },
        { id: 'carolina', status: 'draft' },
        { id: 'kansascity', status: 'published' },
        { id: 'cleveland', status: 'published' },
        { id: 'florida', status: 'published' },
        { id: 'bot-reply-carolina', kind: 'bot-reply', market: 'carolina', status: 'published' },
      ],
    }),
  });
  await vm.runInContext('loadMarketPills()', sb);
  assert.strictEqual(pills['mktPill-indianapolis'].textContent, '● LIVE');
  assert.ok(pills['mktPill-indianapolis'].className.includes('pill-live'));
  assert.strictEqual(pills['mktPill-carolina'].textContent, 'DRAFT', 'a draft SMS workflow stays DRAFT even with a published bot-reply row');
  assert.ok(pills['mktPill-carolina'].className.includes('pill-draft'));
  assert.strictEqual(pills['mktPill-kansascity'].textContent, '● LIVE');
  assert.strictEqual(pills['mktPill-cleveland'].textContent, '● LIVE');
  assert.strictEqual(pills['mktPill-florida'].textContent, '● LIVE', 'Jacksonville is the Florida workflow');
  // Failure: every pill "—", never a stale label.
  sb.fetch = () => Promise.reject(new Error('workflows unreachable'));
  await vm.runInContext('loadMarketPills()', sb);
  for (const id of Object.keys(pills)) assert.strictEqual(pills[id].textContent, '—', id + ' must show "—" on failure');
});

// ---- defect 7: Master Buyers badge from the live file ----
check('buyers badge: initial "…" and refreshBuyerStat drives tile + badge from data.length', () => {
  assert.ok(markup.includes('id="mbCount">…<'), 'mbCount must start as "…" while the file loads, got the markup around it: ' + markup.slice(markup.indexOf('mbCount') - 40, markup.indexOf('mbCount') + 60));
  const start = raw.indexOf('function refreshBuyerStat()');
  assert.ok(start !== -1, 'refreshBuyerStat not found');
  const fn = raw.slice(start, raw.indexOf('function updateStats()', start));
  assert.ok(fn.includes("document.getElementById('mbCount')"), 'refreshBuyerStat must also drive #mbCount');
  assert.ok(fn.includes("' BUYERS'"), 'loaded badge must read "N BUYERS" from data.length');
  assert.ok(fn.includes("setBadge('…')"), 'loading badge must show "…"');
  assert.ok(fn.includes("setBadge((d && d.length) ? d.length.toLocaleString() + ' BUYERS' : '—')"), 'failed badge must show "—"');
});

checkAsync('refreshBuyerStat execution: tile + badge from the same live file, "…" then "—" on failure', async () => {
  const tile = { textContent: '', title: '', removeAttribute() { this.title = ''; } };
  const badge = { textContent: '' };
  let loadResolve;
  const loadPromise = new Promise((resolve) => { loadResolve = resolve; });
  const sb = {
    document: {
      getElementById(id) {
        if (id === 'statBuyers') return tile;
        if (id === 'mbCount') return badge;
        return null;
      },
    },
    window: { MASTER_BUYERS: null },
    mbData: null,
    loadMasterBuyers() { return loadPromise; },
    console,
  };
  vm.createContext(sb);
  vm.runInContext(extractFn(script, 'refreshBuyerStat'), sb, { filename: 'buyers-check.js' });
  // File fails to load: "…" while waiting, "—" after.
  vm.runInContext('refreshBuyerStat()', sb);
  assert.strictEqual(tile.textContent, '…');
  assert.strictEqual(badge.textContent, '…');
  loadResolve([]);
  await new Promise((r) => setTimeout(r, 10));
  assert.strictEqual(tile.textContent, '—', 'failed file load must show "—" on the tile');
  assert.strictEqual(badge.textContent, '—', 'failed file load must show "—" on the badge');
  // File loads with the verified 11,718 real buyers: both read it.
  sb.mbData = new Array(11718).fill(0);
  vm.runInContext('refreshBuyerStat()', sb);
  assert.strictEqual(tile.textContent, '11,718');
  assert.strictEqual(badge.textContent, '11,718 BUYERS');
});

Promise.all(pending.map((p) => p.catch((e) => e))).then((results) => {
  if (results.some((r) => r instanceof Error)) return; // failures already logged above
  console.log('\nAll ' + passed + ' checks passed.');
});
