'use strict';
/*
 * conversations-parity-regression.js — Command Center Conversations vs
 * HighLevel Team Inbox (Dec 1, 2026, Mission B).
 *
 * Covers the parity logic testable without the live pages:
 *   A. Pins — behavior that is already correct (status ticks, word-safe
 *      previews in the two fixed modules, bell direction/time helpers,
 *      thread sort order, row shape). These PASS on the current files.
 *   B. Parity gaps — behavior the patch
 *      (~/workspace/cc-finish/conversations-parity-patch-dec1.md) adds.
 *      These FAIL until the patch lands (falsification discipline — the
 *      same as the Dec 1 parity suite: a check that cannot fail with
 *      its fix disabled proves nothing).
 *
 * No network, no sends, no store writes outside in-memory fakes.
 * Fixtures mirror the production shapes (thread records, index entries,
 * watchdog flags) — never invented shapes.
 * Run: node conversations-parity-regression.js
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = __dirname;
const FN = path.join(ROOT, 'netlify', 'functions');
const html = fs.readFileSync(path.join(ROOT, 'conversations.html'), 'utf8');
const apiSrc = fs.readFileSync(path.join(FN, 'cc-conversations-api.js'), 'utf8');
const webhookSrc = fs.readFileSync(path.join(FN, 'telnyx-webhook.js'), 'utf8');
const engineSrc = fs.readFileSync(path.join(FN, 'cc-workflow-engine.js'), 'utf8');
const botHookSrc = fs.readFileSync(path.join(FN, 'cc-bot-hook.js'), 'utf8');
const samStoreSrc = fs.readFileSync(path.join(FN, 'cc-sam-store.js'), 'utf8');
const clientSrc = fs.readFileSync(path.join(FN, 'cc-client.js'), 'utf8');
const missedCallSrc = fs.readFileSync(path.join(FN, 'cc-missed-call-texter.js'), 'utf8');
const mirrorSrc = fs.readFileSync(path.join(FN, 'cc-mirror-import.js'), 'utf8');
const sweepSrc = fs.readFileSync(path.join(FN, 'cc-inbound-sweep.js'), 'utf8');

const api = require(path.join(FN, 'cc-conversations-api.js'));
const webhook = require(path.join(FN, 'telnyx-webhook.js'));
const sweep = require(path.join(FN, 'cc-inbound-sweep.js'));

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

// ---- page-script extraction (conversations-html-test.js pattern) ----
function extractFn(src, name) {
  let i = src.indexOf('function ' + name + '(');
  if (i < 0) return null;
  if (src.slice(Math.max(0, i - 6), i) === 'async ') i -= 6;
  let j = src.indexOf('{', i);
  let depth = 0;
  for (let k = j; k < src.length; k++) {
    if (src[k] === '{') depth++;
    if (src[k] === '}') { depth--; if (!depth) return src.slice(i, k + 1); }
  }
  throw new Error('unbalanced ' + name);
}
const script = (function () {
  const blocks = [...html.matchAll(/<script>([\s\S]*?)<\/script>/gi)].map((m) => m[1]);
  const main = blocks.find((b) => b.indexOf('function statusTick') !== -1);
  assert.ok(main, 'main page script not found');
  return main;
})();

function makeEl() {
  const el = {
    textContent: '', value: '', checked: false, scrollTop: 0,
    disabled: false, hidden: false, placeholder: '',
    options: [], selectedIndex: 0,
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    style: {},
    addEventListener() {},
    closest() { return null; },
    querySelectorAll() { return []; },
    focus() {}, select() {},
  };
  // A <select> in the sandbox parses <option value="…"> tags out of
  // innerHTML and resets selectedIndex to 0 on rebuild, like a real
  // browser — the From-default tests (D15/D16) depend on that.
  let _html = '';
  Object.defineProperty(el, 'innerHTML', {
    get() { return _html; },
    set(v) {
      _html = String(v == null ? '' : v);
      const opts = [..._html.matchAll(/<option[^>]*value="([^"]*)"[^>]*>/gi)].map((m) => ({ value: m[1] }));
      if (opts.length) { el.options = opts; el.selectedIndex = 0; }
    },
    configurable: true,
  });
  return el;
}
function makeSandbox(stateOverrides) {
  const els = {};
  const doc = {
    getElementById(id) {
      if (!els[id]) els[id] = makeEl();
      return els[id];
    },
    activeElement: null,
  };
  const sb = {
    document: doc,
    state: Object.assign({
      market: '', listTab: 'unread', sortAsc: false, searchActive: false,
      sortMode: 'latest-all', selectedKeys: {}, listFilter: null,
      threadMsgFilter: 'all', panelTab: 'all-fields', topTab: 'conversations',
      notifTab: 'alert', composerExpanded: false, composerComment: false,
      allThreads: null, threads: [], selectedKey: null, selectedThread: null,
      selectedContact: null, selectedDnd: null, newDividerAt: -1, settings: null,
      openrouter: { busy: false, status: null, text: '', model: '', provider: '', offerPrice: '', offerTerms: '' },
    }, stateOverrides || {}),
    MARKET_LABELS: { indianapolis: 'Indianapolis', carolina: 'Carolina', kansascity: 'Kansas City', cleveland: 'Cleveland', florida: 'Florida' },
    // Page-level globals the From-default fns close over.
    ourNumbers: null, composerFromSig: null, composerFromThreadKey: null,
    dialFromSig: null, dialPodThreadKey: null,
    DND_CHANNELS: [
      { id: 'sms', label: 'Text Messages' },
      { id: 'email', label: 'Email' },
      { id: 'call', label: 'Calls & voicemail' },
    ],
    console,
  };
  vm.createContext(sb);
  // Load every pure helper that exists in the current page source —
  // the set grows as the patch lands (fmtListTime, avatarHtml, …), so
  // the sandbox adapts instead of hard-coding the pre-patch set.
  const fns = ['esc', 'fmtPhone', 'fmtTime', 'fmtListTime', 'fmtDay', 'fmtClock', 'fmtCount',
    'failureCodeFromReason', 'statusTick', 'notifDir', 'notifDirLabel', 'notifWhen',
    'avatarInitials', 'avatarHue', 'avatarHtml', 'newDividerIndex',
    'threadSearchHay', 'threadMatchesQuery', 'clientSearchMatches', 'mergeSearchResults',
    'visibleThreads', 'renderThreads', 'unreadCount', 'threadCountLabel', 'updateThreadCount',
    'renderListTabs', 'LIST_TABS', 'sortLabel', 'renderSelectAllRow',
    'slaEnabled', 'slaFirstMin', 'slaDueAt',
    'renderComposerFrom', 'applyComposerFromDefault', 'renderDialFrom', 'applyDialFromDefault',
    'marketFromPhone', 'toDateInputVal', 'panelDateField',
    'renderSnippetsTable', 'renderTriggerLinksTable'];
  for (const name of fns) {
    const src = name === 'LIST_TABS' ? null : extractFn(script, name);
    if (!src) continue;
    if (name === 'LIST_TABS') continue; // const array — handled below
    vm.runInContext(src, sb, { filename: name + '.js' });
  }
  const listTabs = script.match(/var LIST_TABS = (\[[\s\S]*?\]);/);
  if (listTabs) vm.runInContext('var LIST_TABS = ' + listTabs[1] + ';', sb);
  const sortModes = script.match(/var SORT_MODES = (\[[\s\S]*?\]);/);
  if (sortModes) vm.runInContext('var SORT_MODES = ' + sortModes[1] + ';', sb);
  sb.__els = els;
  return sb;
}
function runIn(sb, expr) { return vm.runInContext(expr, sb); }

const LONG = 'Hi ROBERT, Jordan with Direct Property Buyers. I came across 636 Yale Ave and wanted to see if you would be open to a quick chat about it. Reply OUT to Unsubscribe. Thanks, direct property buyers';

(async () => {
  console.log('— A. Pins: already-correct parity behavior —');

  await check('statusTick: delivered / sent / failed / inbound contract', async () => {
    const sb = makeSandbox();
    const tick = (m) => runIn(sb, 'statusTick(' + JSON.stringify(m) + ')');
    assert.strictEqual(tick({ dir: 'out', status: 'delivered' }), '<span>✓✓ Delivered</span>');
    assert.strictEqual(tick({ dir: 'out', status: 'sent' }), '<span>✓ Sent</span>');
    assert.strictEqual(tick({ dir: 'in', status: 'failed', failureReason: '30003: x' }), '');
    const coded = tick({ dir: 'out', status: 'failed', failureReason: '30003: The message was flagged by a SPAM filter and was not delivered.' });
    assert.ok(coded.includes('[30003]') && coded.includes('✗ Failed'), 'code must surface: ' + coded);
    assert.strictEqual((coded.match(/30003/g) || []).length, 1, 'code exactly once: ' + coded);
    assert.strictEqual(tick({ dir: 'out', status: 'failed' }), '<span class="st-failed">✗ Failed</span>');
  });

  await check('statusTick: a fresh queued message still reads Queued', async () => {
    const sb = makeSandbox();
    const tick = (m) => runIn(sb, 'statusTick(' + JSON.stringify(m) + ')');
    assert.strictEqual(tick({ dir: 'out', status: 'queued', at: Date.now() - 60 * 1000 }), '<span>Queued</span>');
  });

  await check('previewText is word-safe in BOTH fixed modules (api + webhook)', async () => {
    for (const mod of [api, webhook]) {
      const pt = mod._test.previewText;
      assert.strictEqual(typeof pt, 'function', 'previewText exported');
      assert.strictEqual(pt('short text', 120), 'short text');
      assert.strictEqual(pt('', 120), '');
      assert.strictEqual(pt(null, 120), '');
      assert.strictEqual(pt('Anal', 120), 'Anal', 'the Dec 1 "Anal" chop must never recur');
      const cut = pt(LONG, 120);
      assert.ok(cut.endsWith('…'), 'long preview ends with an ellipsis: ' + cut);
      assert.ok(!/\s\w…$/.test(cut) || cut.length < 120, 'cut lands on a word boundary: ' + cut);
      const unbreakable = pt('x'.repeat(150), 120);
      assert.strictEqual(unbreakable, 'x'.repeat(120) + '…', 'one unbreakable token keeps the hard cut + …');
    }
    // The two modules must apply the SAME rule — a preview must never
    // differ by which writer produced it.
    assert.strictEqual(api._test.previewText(LONG, 120), webhook._test.previewText(LONG, 120));
  });

  await check('notifDir / notifDirLabel / notifWhen: direction + flaggedAt-first', async () => {
    const sb = makeSandbox();
    const dir = (f) => runIn(sb, 'notifDir(' + JSON.stringify(f) + ')');
    const label = (f) => runIn(sb, 'notifDirLabel(' + JSON.stringify(f) + ')');
    const when = (f) => runIn(sb, 'notifWhen(' + JSON.stringify(f) + ')');
    assert.strictEqual(dir({ dir: 'in' }), 'in');
    assert.strictEqual(dir({ dir: 'out' }), 'out');
    assert.strictEqual(dir({ dir: 'call' }), 'call');
    assert.strictEqual(dir({ type: 'stuck-call' }), 'call', 'old stored flag falls back to its type');
    assert.strictEqual(dir({ type: 'engine-stall' }), '', 'a market flag carries no direction');
    assert.strictEqual(label({ dir: 'in' }), '↙ Inbound');
    assert.strictEqual(label({ dir: 'out' }), '↗ Outbound');
    assert.strictEqual(label({ dir: 'call' }), 'Call');
    assert.strictEqual(when({ flaggedAt: 111, at: 222 }), 111, 'flaggedAt wins over at');
    assert.strictEqual(when({ at: 222 }), 222);
    assert.strictEqual(when({}), 0);
  });

  await check('thread list sorts newest-first (lastAt desc)', async () => {
    // Dec 4, 2026 — Conversations speed: the sort moved into
    // compareThreadsForSort so the paginated list can also serve
    // oldest-first / manual sorts from the server; the default
    // (latest-all) is still newest-first.
    assert.ok(apiSrc.includes('list.sort((a, b) => compareThreadsForSort(a, b, sortMode))'), 'server sorts via compareThreadsForSort');
    const rows = [{ key: 'a', lastAt: 100 }, { key: 'b', lastAt: 300 }, { key: 'c', lastAt: 200 }];
    rows.sort((x, y) => api._test.compareThreadsForSort(x, y, 'latest-all'));
    assert.deepStrictEqual(rows.map((r) => r.key), ['b', 'c', 'a']);
    const oldest = [{ key: 'a', lastAt: 100 }, { key: 'b', lastAt: 300 }, { key: 'c', lastAt: 200 }];
    oldest.sort((x, y) => api._test.compareThreadsForSort(x, y, 'oldest-all'));
    assert.deepStrictEqual(oldest.map((r) => r.key), ['a', 'c', 'b']);
  });

  await check('renderThreads row: name + time + preview + market pill + unread badge + direction arrow', async () => {
    const sb = makeSandbox({
      listTab: 'all', // the row template is under test here, not the Unread tab filter (default 'unread' hides the read fixture row)
      threads: [
        { key: '12525551234', phone: '+12525551234', name: 'Gary Arnold', market: 'carolina', preview: LONG, lastAt: Date.now(), lastDir: 'in', unread: 2 },
        { key: '13175559876', phone: '+13175559876', name: '', market: 'indianapolis', preview: 'Hi, is this still available?', lastAt: Date.now() - 60000, lastDir: 'out', unread: 0 },
      ],
    });
    runIn(sb, 'renderThreads()');
    const out = sb.__els.threadList.innerHTML;
    assert.ok(out.includes('Gary Arnold'), 'name on the row');
    assert.ok(out.includes('↙'), 'inbound arrow on the row');
    assert.ok(out.includes('↗'), 'outbound arrow on the row');
    assert.ok(out.includes('Carolina'), 'market pill on the row');
    assert.ok(out.includes('unread-badge'), 'unread badge on the row');
    assert.ok(out.includes('(317) 555-9876'), 'a nameless thread falls back to the formatted number');
    assert.ok(out.includes('Hi, is this still available?'), 'preview on the row');
  });

  await check('api saveThread preview skips notes (already correct there)', async () => {
    assert.ok(apiSrc.includes("m.kind !== 'note' && m.kind !== 'suggestion'"), 'api saveThread skips notes for the preview');
  });

  await check('dashboard bell carries the same helpers as the Conversations bell', async () => {
    const indexHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    assert.ok(indexHtml.includes('function ccNotifDir'), 'dashboard bell has the dir helper');
    assert.ok(indexHtml.includes('flaggedAt'), 'dashboard bell reads flaggedAt first');
  });

  console.log('— B. Parity gaps: FAIL until the patch lands —');

  await check('P2 statusTick: a stale queued message never reads "Queued"', async () => {
    const sb = makeSandbox();
    const tick = (m) => runIn(sb, 'statusTick(' + JSON.stringify(m) + ')');
    const stale = tick({ dir: 'out', status: 'queued', at: Date.now() - 60 * 60 * 1000 });
    assert.ok(!/^<span>Queued<\/span>$/.test(stale), 'an hour-old queued message must not read Queued: ' + stale);
    assert.ok(stale.includes('awaiting confirmation'), 'it reads as sent-awaiting-confirmation: ' + stale);
    const noStatus = tick({ dir: 'out', at: Date.now() - 60 * 60 * 1000 });
    assert.ok(noStatus.includes('awaiting confirmation'), 'an old record with no status field is stale by the same rule: ' + noStatus);
  });

  await check('P1 refreshAll re-renders on a status change, not only a count change', async () => {
    const fn = extractFn(script, 'refreshAll');
    assert.ok(fn, 'refreshAll found');
    assert.ok(/beforeSig|afterSig|status/.test(fn), 'the re-select guard must compare message statuses, not just the count');
    assert.ok(!/if \(!data\.thread\.messages \|\| data\.thread\.messages\.length !== before\) renderMessages\(\);/.test(fn), 'the count-only guard must be gone');
  });

  await check('P3 sweep repairs conversations-index orphans', async () => {
    assert.strictEqual(typeof sweep._test.repairConversationIndex, 'function', 'repairConversationIndex exported on the sweep _test');
    assert.strictEqual(typeof sweep._test.convPreviewText, 'function', 'convPreviewText exported on the sweep _test');
    assert.ok(sweepSrc.includes('summary.conversationIndexRepair'), 'the tick reports the repair on its summary');
    const pt = sweep._test.convPreviewText;
    assert.strictEqual(pt('Anal', 120), 'Anal');
    assert.ok(pt(LONG, 120).endsWith('…'), 'repair previews are word-safe');
  });

  await check('P5/P6/P7 no writer hard-cuts a thread preview at slice(0, 120)', async () => {
    const writers = [
      ['cc-workflow-engine.js appendOutbound', engineSrc],
      ['cc-bot-hook.js saveThread', botHookSrc],
      ['cc-sam-store.js appendThreadMessage', samStoreSrc],
      ['cc-client.js _saveThread', clientSrc],
      ['cc-missed-call-texter.js', missedCallSrc],
      ['cc-mirror-import.js', mirrorSrc],
    ];
    for (const [name, src] of writers) {
      assert.ok(!/preview: last \? String\(last\.body \|\| ''\)\.slice\(0, 120\)/.test(src), name + ' still hard-cuts the preview');
      assert.ok(/previewText\(last\.body, 120\)/.test(src), name + ' must use the word-safe previewText');
    }
  });

  await check('P6/P8 webhook + bot-hook index previews skip notes', async () => {
    for (const [name, src] of [['telnyx-webhook.js saveThread', webhookSrc], ['cc-bot-hook.js saveThread', botHookSrc]]) {
      const fn = src.slice(src.indexOf('async function saveThread'));
      assert.ok(fn.includes("kind !== 'note'"), name + ' must skip notes for the preview');
    }
  });

  await check('P9 threads poll every 10 s; open thread refreshes on new activity', async () => {
    assert.ok(script.includes('function refreshOpenThread'), 'refreshOpenThread exists');
    assert.ok(/setInterval\(function \(\) \{[\s\S]*?loadThreads\(\)[\s\S]*?10000\)/.test(script), 'a 10 s threads-only interval exists');
    assert.ok(/setInterval\(refreshAll, 30000\)/.test(script), 'the 30 s full refresh stays');
  });

  await check('P10 reply buzz is enriched with the seller name', async () => {
    assert.ok(webhookSrc.includes('replyName'), 'the webhook resolves a reply name before notifyReply');
    assert.ok(webhookSrc.includes("getStore('cc-enrollments')"), 'the name comes from the enrollment record');
  });

  await check('P11 bell lights on a fresh reply (REVIEW REQUIRED — delete if declined)', async () => {
    assert.ok(webhookSrc.includes("type: 'new-reply'"), 'the webhook flags new-reply on a handled inbound');
    assert.ok(apiSrc.includes("f.type === 'new-reply'"), 'opening the thread resolves the new-reply flag');
  });

  await check('P12 bell panel scrolls (max-height + overflow)', async () => {
    const css = html.slice(html.indexOf('#notifPanel{'), html.indexOf('#notifPanel{') + 400);
    assert.ok(css.includes('max-height'), 'panel has a max-height: ' + css);
    assert.ok(css.includes('overflow-y:auto'), 'panel scrolls: ' + css);
  });

  await check('P14 Unread / All / Recent / Starred tabs with an unread count', async () => {
    assert.ok(html.includes('id="listTabs"'), 'the tab row exists');
    assert.ok(html.includes('LIST_TABS'), 'the tab definitions exist');
    assert.ok(script.includes("state.listTab"), 'the tab lives in state');
    const sb = makeSandbox({ threads: [{ key: 'a', unread: 1 }, { key: 'b', unread: 0 }] });
    assert.strictEqual(runIn(sb, 'unreadCount()'), 1, 'unread count counts threads with unread > 0');
  });

  await check('P15 star: star-set action + star button on rows', async () => {
    assert.ok(apiSrc.includes("action === 'star-set'"), 'star-set action exists');
    assert.ok(apiSrc.includes("t.starred = !!stars[t.key]"), 'the list attaches the starred flag');
    assert.ok(html.includes('data-star-key'), 'rows carry a star button');
  });

  await check('P16 initials avatar renders the contact’s real initials (R5: HL-style circles)', async () => {
    const sb = makeSandbox();
    assert.strictEqual(runIn(sb, "avatarInitials('Robert Dancy', '+13175551234')"), 'RD');
    assert.strictEqual(runIn(sb, "avatarInitials('', '+13175551234')"), '34', 'a nameless thread falls back to the last two digits');
    assert.strictEqual(runIn(sb, "avatarInitials('Madonna', '+13175551234')"), 'MA');
    assert.ok(Number.isFinite(runIn(sb, "avatarHue('+13175551234')")), 'hue is deterministic');
    // Dec 2, 2026 — R5 (Troy, after seeing the HL inbox: "Do we
    // have that?"): the initials circle is BACK — list row, thread
    // header, contact panel — built from the contact's real
    // name/phone. R4 removed it because the pill read SF on every
    // row; the fix is per-name initials, not no initials. The
    // regression check is name-relative: a non-SF name must render
    // its own initials and never SF.
    const rd = runIn(sb, "avatarHtml('Robert Dancy', '+13175551234', 'row')");
    assert.ok(rd.includes('>RD<'), 'list-row avatar must render RD: ' + rd);
    assert.ok(!rd.includes('>SF<'), 'Robert Dancy must never render SF: ' + rd);
    assert.ok(rd.includes('avatar row') && rd.includes('hsl('), 'row avatar must be a hue-colored circle: ' + rd);
    const rr = runIn(sb, "avatarHtml('Richard Rankin', '+12524550683', 'head')");
    assert.ok(rr.includes('>RR<'), 'header avatar must render RR: ' + rr);
    assert.ok(!rr.includes('>SF<'), 'Richard Rankin must never render SF: ' + rr);
    const ll = runIn(sb, "avatarHtml('Linda Leavy', '+12523418472', 'row')");
    assert.ok(ll.includes('>LL<'), 'Linda Leavy must render LL: ' + ll);
    assert.ok(!ll.includes('>SF<'), 'Linda Leavy must never render SF: ' + ll);
  });

  await check('P17 list dates read like HL (time today, "Nov 30" otherwise)', async () => {
    const sb = makeSandbox();
    const today = runIn(sb, 'fmtListTime(' + Date.now() + ')');
    assert.ok(/AM|PM/.test(today) && !/Dec|Nov|Jan/.test(today), 'today shows a time only: ' + today);
    const old = runIn(sb, 'fmtListTime(' + new Date('2026-11-30T12:00:00-05:00').getTime() + ')');
    assert.strictEqual(old, 'Nov 30', 'an older date shows month + day only: ' + old);
  });

  await check('P20 DND banner in the open thread with Unblock', async () => {
    assert.ok(html.includes('id="dndBanner"'), 'the banner element exists');
    assert.ok(script.includes('function renderDndBanner'), 'renderDndBanner exists');
    assert.ok(script.includes('Inbound DND has been activated for this contact'), 'the HL wording is used');
    assert.ok(script.includes("setDnd({ sms: false, email: false, call: false })"), 'Unblock clears every channel');
  });

  await check('P21 manual send refuses an SMS-DND contact', async () => {
    const sendBlock = apiSrc.slice(apiSrc.indexOf("if (action === 'send')"), apiSrc.indexOf("if (action === 'numbers')"));
    assert.ok(sendBlock.includes('channels.sms'), 'the send action checks the SMS channel');
    assert.ok(sendBlock.includes('409'), 'the refusal is a 409 with the DND state');
    assert.ok(html.includes('DND is on for text messages'), 'the composer explains itself while sealed');
  });

  await check('P22 DND changes write a timeline entry, rendered as a system line', async () => {
    const dndBlock = apiSrc.slice(apiSrc.indexOf("if (action === 'dnd-set')"), apiSrc.indexOf("if (action === 'send')"));
    assert.ok(dndBlock.includes("kind: 'dnd-event'"), 'dnd-set writes a dnd-event entry');
    assert.ok(script.includes("m.kind === 'dnd-event'"), 'renderMessages renders the dnd-event line');
    assert.ok(apiSrc.includes("m.kind !== 'dnd-event'"), 'the event never becomes the thread preview');
  });

  await check('P23 "New" divider above the first unread message', async () => {
    const sb = makeSandbox();
    const msgs = [
      { dir: 'out', body: 'first text', at: 1 },
      { dir: 'in', body: 'reply one', at: 2 },
      { dir: 'in', body: 'reply two', at: 3 },
    ];
    assert.strictEqual(runIn(sb, 'newDividerIndex({ messages: ' + JSON.stringify(msgs) + ' }, 1)'), 2, 'one unread → divider above the last inbound');
    assert.strictEqual(runIn(sb, 'newDividerIndex({ messages: ' + JSON.stringify(msgs) + ' }, 2)'), 1, 'two unread → divider above the first of them');
    assert.strictEqual(runIn(sb, 'newDividerIndex({ messages: ' + JSON.stringify(msgs) + ' }, 0)'), -1, 'nothing unread → no divider');
    assert.ok(script.includes('class="new-sep"'), 'the divider renders as the blue HL "New" separator');
    assert.ok(script.includes('<span>New</span>'), 'the divider carries the New label');
  });

  await check('P26 date separators read Today / Yesterday / Nov 5', async () => {
    const sb = makeSandbox();
    assert.strictEqual(runIn(sb, 'fmtDay(' + Date.now() + ')'), 'Today');
    assert.strictEqual(runIn(sb, 'fmtDay(' + (Date.now() - 24 * 60 * 60 * 1000) + ')'), 'Yesterday');
    assert.strictEqual(runIn(sb, 'fmtDay(' + new Date('2026-11-05T12:00:00-05:00').getTime() + ')'), 'Nov 5');
  });

  await check('P29 composer shows a live segment counter', async () => {
    assert.ok(html.includes('id="segCount"'), 'the counter element exists');
    assert.ok(script.includes('Math.ceil(len / 160)'), 'segments are 160-char math');
    assert.ok(script.includes('1,600'), 'the server cap is named');
  });

  await check('P30 tags ride in the contact payload and render as pills', async () => {
    assert.ok(apiSrc.includes('tags: Array.isArray(rec.tags)'), 'loadEnrollmentContact returns tags');
    assert.ok(apiSrc.includes("action === 'tag-set'"), 'tag-set action exists');
    assert.ok(apiSrc.includes("=== 'dnc'"), 'the dnc tag is refused by tag-set (DND panel owns it)');
    assert.ok(script.includes('function tagsSection'), 'the panel renders the tags section');
    assert.ok(script.includes('data-tag-remove'), 'tags are removable from the panel');
  });

  await check('P34 list rows flag a failed last message', async () => {
    assert.ok(apiSrc.includes('lastStatus:'), 'the api index entry carries lastStatus');
    assert.ok(webhookSrc.includes('lastStatus:'), 'the webhook index entry carries lastStatus');
    assert.ok(html.includes('✗ Failed</span>'), 'the row renders a failed mark');
  });

  await check('P36 thread-list scroll survives the re-render', async () => {
    const fn = extractFn(script, 'renderThreads');
    assert.ok(fn, 'renderThreads found');
    assert.ok(fn.includes('keepScroll') || fn.includes('scrollTop'), 'scroll position is preserved across the render');
  });

  await check('P38 stat cards show when they were last updated', async () => {
    assert.ok(script.includes('state.statsAt'), 'the stats load stamps its time');
    assert.ok(script.includes('Updated '), 'the header renders the stamp');
  });

  await check('P40 mark-unread action + button', async () => {
    assert.ok(apiSrc.includes("action === 'mark-unread'"), 'mark-unread action exists');
    assert.ok(html.includes('id="markUnreadBtn"'), 'the button exists in the thread header');
  });

  await check('P43 unread is maxed on save; only the thread action writes 0', async () => {
    const fn = apiSrc.slice(apiSrc.indexOf('async function saveThread'), apiSrc.indexOf('function etDateString'));
    assert.ok(fn.includes('markRead'), 'saveThread takes a markRead option');
    assert.ok(fn.includes('Math.max(fresh.unread || 0, thread.unread || 0)'), 'other writers max unread');
    assert.ok(apiSrc.includes("saveThread(s, thread, { markRead: true })"), 'the thread action marks read explicitly');
  });

  await check('P4 server-side full-body search exists', async () => {
    assert.ok(apiSrc.includes("action === 'search'"), 'search action exists');
    assert.ok(apiSrc.includes('bodyHit'), 'the scan matches message bodies, not just previews');
    assert.ok(script.includes("action=search"), 'the page calls it');
    assert.ok(script.includes('state.searchActive'), 'server results bypass the client filter');
  });

  // ---- Section C: fresh parity pass (Dec 1 live-HL deltas) ----
  await check('Section C: whole page script parses (no syntax error kills the page)', async () => {
    const { execSync } = require('child_process');
    const fs = require('fs');
    const blocks = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
    assert.ok(blocks.length >= 1, 'at least one inline script block');
    blocks.forEach((b, i) => {
      const tmp = '/tmp/section-c-script-' + i + '.js';
      fs.writeFileSync(tmp, b);
      execSync('node --check ' + tmp, { stdio: 'pipe' });
    });
  });

  await check('Section C FP11: panel tabs + Field Search + icon strip wired', async () => {
    assert.ok(script.includes('data-panel-tab="all-fields"'), 'All fields tab renders');
    assert.ok(script.includes('data-panel-tab="dnd"'), 'DND tab renders');
    assert.ok(script.includes('data-panel-tab="actions"'), 'Actions tab renders');
    assert.ok(script.includes('id="panelFieldSearch"'), 'Field Search textbox renders');
    assert.ok(script.includes('data-strip-action'), 'icon strip renders');
    assert.ok(script.includes('handleStripAction'), 'strip handler exists');
    assert.ok(script.includes("state.panelTab = tab.getAttribute('data-panel-tab')"), 'tab click switches state.panelTab');
  });

  await check('Section C FP11: DND master + Inbound row', async () => {
    assert.ok(script.includes('id="dndMasterCheck"'), 'DND All Channels master checkbox renders');
    assert.ok(script.includes('Inbound Calls and SMS'), 'Inbound row renders');
    assert.ok(script.includes("document.getElementById('dndMasterCheck')"), 'master checkbox is wired');
  });

  await check('Section C FP11: HL contact lookup + save through save-custom-fields', async () => {
    assert.ok(script.includes('function loadHlContactForPanel'), 'HL lookup loader exists');
    assert.ok(script.includes('state.selectedHlContact'), 'panel caches the HL contact');
    assert.ok(script.includes('save-custom-fields'), 'assignee/custom fields save via esign save-custom-fields');
    assert.ok(script.includes("v('pAssigneeName')") || script.includes("'pAssigneeName'"), 'assignee name is in the save list');
  });

  await check('Section C FP13: bell System/Alert tabs', async () => {
    assert.ok(script.includes('data-notif-tab="alert"'), 'Alert tab renders');
    assert.ok(script.includes('data-notif-tab="system"'), 'System tab renders');
    assert.ok(script.includes("state.notifTab = ntab.getAttribute('data-notif-tab')"), 'tab click switches state.notifTab');
    assert.ok(script.includes("type || '') === 'engine-stall'") || script.includes("=== 'engine-stall'"), 'engine-stall flags land on System');
  });

  await check('Section C FP12: opportunity chip + Edit modal (stage-only save)', async () => {
    assert.ok(script.includes('opp-chip'), 'opportunity chip renders in the thread header');
    assert.ok(script.includes('function renderOppModalBody'), 'Edit modal body renders');
    assert.ok(script.includes("saveOppStage('") || script.includes('function saveOppStage'), 'stage-only save exists');
  });

  await check('Section C FP9: composer comment mode + seg counter', async () => {
    assert.ok(script.includes("action: 'note'"), 'Internal Comment saves via the note action');
    assert.ok(script.includes('Chars:'), 'segment counter renders');
    assert.ok(script.includes('function updateSegCount'), 'segment counter updater exists');
    assert.ok(script.includes('async function sendCurrent'), 'sendCurrent keeps its async');
  });

  await check('Section C FP1/FP2: DND banner two-line + New divider + date separators', async () => {
    assert.ok(script.includes('db-main'), 'banner text row exists');
    assert.ok(script.includes('Unblock'), 'Unblock link renders');
    assert.ok(script.includes('function newDividerIndex'), 'New divider renders');
    assert.ok(script.includes('day-sep'), 'date separators render');
  });

  await check('Section C FP6: select-all + row checkboxes + unread badge', async () => {
    assert.ok(script.includes('id="selectAllCheck"'), 'select-all checkbox renders');
    assert.ok(script.includes('class="row-check"'), 'per-row checkbox renders');
    assert.ok(script.includes('unread-badge'), 'unread count badge renders');
  });

  // ---- Section D: one-clean-fix sweep (Dec 1, 2026) — the live
  // 4:57 PM check found the five tabs rendering BELOW the 500-row
  // list, the search filter dropping on refresh, search going
  // nowhere on Enter, a white empty center, and a 21-vs-518 unread
  // contradiction. Each check below fails with its fix disabled. ----
  await check('D1 panes.hidden beats display:grid — tab panels replace the panes in place', async () => {
    assert.ok(/\.panes\.hidden\s*\{\s*display\s*:\s*none\s*\}/.test(html), 'the .panes.hidden rule must exist: .hidden alone loses to .panes display:grid (same specificity, later rule)');
    assert.ok(!/\.cc-tab-panel\s*\{[^}]*max-width\s*:\s*1100px/.test(html), 'panels are full width, not a narrow column with a void right');
    const fn = extractFn(script, 'setTopTab');
    assert.ok(fn.includes("panes.classList.toggle('hidden'"), 'setTopTab hides the panes for non-Conversations tabs');
    assert.ok(fn.includes('window.scrollTo(0, 0)'), 'switching tabs scrolls to the top so the panel is in view');
  });

  await check('D2 search filter survives the refresh — loadThreads re-runs the live query', async () => {
    // Dec 2, 2026 — R3: loadThreads is now a thin wrapper (records
    // the failure + renders the failure panel) around
    // loadThreadsInner, which holds the fetch. The tick still calls
    // loadThreads(), and the search re-run lives in the inner
    // loader — assert both the delegation and the search behavior.
    const wrapper = extractFn(script, 'loadThreads');
    // Dec 4, 2026 — Conversations speed: loadThreads takes opts now
    // (append / keepPages), so the delegation carries an argument.
    assert.ok(wrapper.includes('loadThreadsInner(opts)'), 'loadThreads delegates to loadThreadsInner');
    const fn = extractFn(script, 'loadThreadsInner');
    assert.ok(fn.includes("?action=search&q="), 'a live query re-runs the server search on the tick');
    assert.ok(fn.includes('searchActive = true') || fn.includes('searchActive=true'), 'searchActive stays true while the query lives');
    assert.ok(fn.includes('searchActive = false'), 'a cleared box clears searchActive and goes back to the plain list');
  });

  await check('D3 search Enter opens the top match directly', async () => {
    assert.ok(/searchBox'\)\.addEventListener\('keydown'/.test(script), 'an Enter handler exists on the search box');
    assert.ok(script.includes("ev.key !== 'Enter'"), 'the handler keys on Enter');
    assert.ok(/visibleThreads\(\)[\s\S]*?selectThread\(list\[0\]\.key/.test(script), 'Enter opens the first visible (best) match');
  });

  await check('D4 thread count names both numbers — no 21-vs-518 contradiction', async () => {
    const sb = makeSandbox({
      listTab: 'all',
      threads: [
        { key: 'a', phone: '+12525551234', name: 'Ann', market: 'carolina', preview: 'hi', lastAt: Date.now(), unread: 2 },
        { key: 'b', phone: '+13175559876', name: 'Bob', market: 'indianapolis', preview: 'yo', lastAt: Date.now() - 60000, unread: 0 },
      ],
    });
    runIn(sb, 'renderThreads()');
    const label = sb.__els.threadCount.textContent;
    assert.ok(/2 conversations/.test(label), 'visible count: ' + label);
    assert.ok(/1 unread/.test(label), 'unread count rides the same label: ' + label);
  });

  await check('D5 peek open loads a thread without marking it read', async () => {
    const fn = extractFn(script, 'selectThread');
    assert.ok(fn.includes("opts.peek"), 'selectThread takes a peek option');
    assert.ok(fn.includes('&peek=1'), 'a peek open passes peek=1 to the thread action');
    assert.ok(fn.includes('state.peekOpen'), 'peek state is tracked');
    // Dec 4, 2026 — Conversations speed: the badge-clear is guarded
    // by the same !peek AND a positive unread count (the server
    // totals move with it), but a peek still never zeroes it.
    assert.ok(fn.includes('if (local && !peek && (local.unread || 0) > 0)'), 'a peek never zeroes the local unread badge');
    assert.ok(fn.includes('local.unread = 0'), 'a real open still zeroes the badge');
    assert.ok(apiSrc.includes("params.peek === '1'"), 'the server honors peek=1');
    assert.ok(apiSrc.includes('markedRead: peek ? 0 : wasUnread'), 'a peek returns markedRead 0');
  });

  await check('D6 auto-open on load peeks the first thread (center never a white void)', async () => {
    assert.ok(script.includes("selectThread(first.key, { peek: true })"), 'init peeks the first visible thread when no deep link exists');
    assert.ok(script.includes('if (deep) selectThread(deep'), 'a deep link still wins over the auto-open');
  });

  await check('D7 Analytics renders the FULL failures census from stats.failures', async () => {
    const fn = extractFn(script, 'renderAnalytics');
    assert.ok(fn.includes('st.failures'), 'Analytics reads the server failures census');
    assert.ok(fn.includes('failThreads'), 'the census reconciles sends against conversations');
    assert.ok(fn.includes('failureCode'), 'each failure shows its carrier code');
    assert.ok(fn.includes('an-scroll'), 'a long failures list scrolls internally');
    assert.ok(script.includes("if (state.topTab === 'analytics') renderAnalytics();"), 'Analytics refreshes with the stats tick');
    // Dec 1 census reconciliation (failures subagent): header names
    // sends AND contacts AND the uncapped header total, with a capped
    // note; a row click opens the conversation; archived failures
    // are labelled, not hidden.
    assert.ok(fn.includes('failed total'), 'the header names the uncapped failed total');
    assert.ok(fn.includes('showing first 300'), 'the capped note appears when the list is shorter than the total');
    assert.ok(fn.includes('data-fail-phone'), 'each failure row carries its phone for click-to-open');
    assert.ok(fn.includes("setTopTab('conversations')"), 'a row click returns to Conversations and opens the thread');
    assert.ok(fn.includes('Archived'), 'archived failures are labelled');
    assert.ok(apiSrc.includes('failedThreads'), 'the server groups failures by phone');
    assert.ok(apiSrc.includes('totals.failedThreads = failedThreads.length'), 'the server ships the distinct-contact count');
    assert.ok(apiSrc.includes('archived: !!thread.archived'), 'failure entries carry the archived flag');
  });

  await check('D8 Settings saves SLA + team + notifications server-side', async () => {
    assert.ok(apiSrc.includes("action === 'settings-get'"), 'settings-get action exists');
    assert.ok(apiSrc.includes("action === 'settings-set'"), 'settings-set action exists');
    assert.ok(apiSrc.includes("team: ['Troy Thomas', 'Paula Thomas', 'Irish Manay']"), 'the team seed is the real team');
    const fn = extractFn(script, 'renderSettingsPanel');
    assert.ok(fn.includes('settings-set'), 'the panel saves through settings-set');
    assert.ok(fn.includes('setSlaEnabled'), 'the SLA toggle is a live control');
    assert.ok(fn.includes('setTeamAddBtn'), 'team members can be added');
    assert.ok(fn.includes('setNotifySound'), 'the sound toggle is a live control');
  });

  await check('D9 Manual Actions: real workflow list + working create/complete', async () => {
    assert.ok(apiSrc.includes("action === 'ma-list'"), 'ma-list action exists');
    assert.ok(apiSrc.includes("action === 'ma-create'"), 'ma-create action exists');
    assert.ok(apiSrc.includes("action === 'ma-complete'"), 'ma-complete action exists');
    const fn = extractFn(script, 'renderManualActions');
    assert.ok(fn.includes('cc-workflows-api?action=list'), 'the dropdown reads the real workflow inventory');
    assert.ok(fn.includes("action: 'ma-create'"), "Let's Start creates a task");
    assert.ok(fn.includes('data-ma-done'), 'tasks complete from the row');
    assert.ok(fn.includes("empty.classList.toggle('hidden'"), 'the empty state shows only when nothing is pending');
  });

  await check('D10 SLA sorts order by due time, unread first, and enable with an SLA', async () => {
    const now = Date.now();
    const sb = makeSandbox({
      listTab: 'all',
      sortMode: 'sla-overdue',
      settings: { sla: { enabled: true, firstResponseMin: 15, resolutionMin: 60 } },
      threads: [
        { key: 'a', phone: '+12525550001', name: 'A', lastAt: now - 60 * 60000, unread: 1 },
        { key: 'b', phone: '+12525550002', name: 'B', lastAt: now - 20 * 60000, unread: 1 },
        { key: 'c', phone: '+12525550003', name: 'C', lastAt: now - 2 * 60000, unread: 1 },
        { key: 'd', phone: '+12525550004', name: 'D', lastAt: now - 120 * 60000, unread: 0 },
      ],
    });
    const order = runIn(sb, 'visibleThreads().map(function (t) { return t.key; })');
    assert.deepStrictEqual(order, ['a', 'b', 'c', 'd'], 'longest overdue first, read thread last: ' + order);
    const menuFn = extractFn(script, 'showSortMenu');
    assert.ok(menuFn.includes('slaEnabled()'), 'the sort menu enables SLA sorts from the SLA setting');
  });

  await check('D11 composer From / dialer Call-from labels no longer truncate', async () => {
    assert.ok(!script.includes("label: fmtPhone(n.number) + (n.market ? ' · ' + (MARKET_LABELS[n.market] || n.market) : '') + ' · Local'"), 'the " · Local" suffix is off the visible label (it survives only in the title tooltip)');
    assert.ok(script.includes("title: fmtPhone(n.number)"), 'the full label survives as a tooltip');
    assert.ok(/\.composer-fromto select\s*\{\s*max-width\s*:\s*320px/.test(html), 'the select is wide enough for a full number + market');
  });

  await check('D12 tab panels + panes scroll internally (no 500-row page scroll)', async () => {
    assert.ok(/\.thread-list\s*\{[^}]*flex\s*:\s*1/.test(html), 'the thread list flexes inside a fixed-height pane');
    assert.ok(/\.messages\s*\{[^}]*flex\s*:\s*1/.test(html), 'the messages pane flexes too');
    assert.ok(/\.pane\s*\{[^}]*height\s*:\s*calc\(100vh - 300px\)/.test(html), 'panes are viewport-height, not content-height');
  });

  // ---- Section D, round 2: the 5:11 PM phone-thread findings ----
  // "SF" pill (Troy: "that's not supposed to be there"), the empty
  // red bar, the doubled composer, the contact pane that never
  // closes, and From: defaulting to a 317 on a Carolina thread.
  await check('D13 every display rule that hides has a winning hidden rule', async () => {
    for (const rule of [
      '.dnd-banner.hidden{display:none}',
      '.disp-row[hidden]{display:none}',
      '.composer-collapsed.hidden{display:none}',
      '.composer-expanded.hidden{display:none}',
      '.pane.hidden{display:none}',
    ]) assert.ok(html.includes(rule), 'missing rule: ' + rule);
    assert.ok(html.includes('.panes.hidden{display:none}'), 'the D1 panes rule still stands');
  });

  await check('D14 no per-bubble avatar in the thread (Troy: SF is not supposed to be there)', async () => {
    const fn = extractFn(script, 'renderMessages');
    assert.ok(fn, 'renderMessages found');
    assert.ok(!fn.includes('msg-av'), 'no avatar span rides a bubble');
    assert.ok(!fn.includes('avatarHtml('), 'no initials avatar is rendered per message');
    assert.ok(!fn.includes('>US<'), 'no hardcoded US mark rides an outbound bubble');
    // Dec 2, 2026 — R5: the row/header/panel circles are BACK with
    // the contact's REAL initials (Troy: "Do we have that?" after
    // seeing the HL inbox) — only the per-bubble pill stays gone.
    // The anti-hardcode proof is the PAIR: Sammy Felts genuinely
    // renders SF (her name IS Sammy Felts — carolina.csv line 7367,
    // 1967 Wexford Ln, first + last initial) while Robert Dancy
    // renders RD. The same function returning different initials
    // per name is what proves nothing is hardcoded.
    assert.ok(runIn(makeSandbox(), "avatarHtml('Sammy Felts', '+12527677707', 'row')").includes('>SF<'), 'Sammy Felts genuinely is SF');
    const rd = runIn(makeSandbox(), "avatarHtml('Robert Dancy', '+13175551234', 'row')");
    assert.ok(rd.includes('>RD<') && !rd.includes('>SF<'), 'Robert Dancy must render RD, never SF: ' + rd);
    assert.ok(script.includes('function avatarInitials'), 'the initials helper still exists as a pure function');
  });

  const NUMBERS = {
    numbers: {
      indianapolis: ['+13179439205', '+13177950377'],
      carolina: ['+12525387760', '+12523243038'],
    },
    flat: [
      { market: 'indianapolis', number: '+13179439205' },
      { market: 'indianapolis', number: '+13177950377' },
      { market: 'carolina', number: '+12525387760' },
      { market: 'carolina', number: '+12523243038' },
    ],
  };

  await check('D15 composer From follows the thread (no 317 on a Carolina thread)', async () => {
    const podFn = extractFn(script, 'renderDialPod');
    assert.ok(podFn.includes('renderComposerFrom();'), 'opening a thread re-renders the composer From — it used to run only at numbers-load');
    const sb = makeSandbox({ selectedKey: null, selectedThread: null });
    runIn(sb, 'ourNumbers = ' + JSON.stringify(NUMBERS));
    const sel = () => sb.__els.composerFrom;
    const picked = () => { const o = sel().options[sel().selectedIndex]; return o && o.value; };
    runIn(sb, 'renderComposerFrom()');
    assert.strictEqual(picked(), '+13179439205', 'no thread open: first flat number (index 0)');
    runIn(sb, "state.selectedKey = 'c1'; state.selectedThread = { key: 'c1', phone: '+12527677707', name: 'Sammy Felts', market: 'carolina', ourNumber: '+12525387760' }; renderComposerFrom();");
    assert.strictEqual(picked(), '+12525387760', 'Carolina thread defaults to its own 252 number, not the 317: ' + picked());
    assert.strictEqual(sel().options[0].value, '+12525387760', 'the thread market leads the list');
    runIn(sb, "state.selectedKey = 'i1'; state.selectedThread = { key: 'i1', phone: '+13175550100', name: 'Indy Seller', market: 'indianapolis', ourNumber: '+13177950377' }; renderComposerFrom();");
    assert.strictEqual(picked(), '+13177950377', 'switching threads re-defaults to the new thread number: ' + picked());
    runIn(sb, 'document.getElementById("composerFrom").selectedIndex = 2; renderComposerFrom();');
    assert.strictEqual(picked(), '+12525387760', 'a manual pick (a 252 on an Indy thread) is not clobbered by a re-render on the same thread');
  });

  await check('D16 dialer Call-from follows the thread and never forces flat[0]', async () => {
    const sb = makeSandbox({ selectedKey: 'c1', selectedThread: { key: 'c1', phone: '+12527677707', name: 'Sammy Felts', market: 'carolina', ourNumber: '+12525387760' } });
    runIn(sb, 'ourNumbers = ' + JSON.stringify(NUMBERS));
    runIn(sb, 'renderDialFrom();');
    const sel = sb.__els.dialFrom;
    assert.strictEqual(sel.options[0].value, '+12525387760', 'Carolina numbers lead the dialer list');
    assert.strictEqual(sel.options[sel.selectedIndex].value, '+12525387760', 'Call-from defaults to the thread number');
    // A thread with no ourNumber and no market: the default must NOT
    // force flat[0] (a 317) — the seller's area code (252) picks the
    // Carolina number instead (Dec 1, 2026 — one-clean-fix).
    runIn(sb, "state.selectedThread = { key: 'x1', phone: '+12520000000', name: 'No Market', market: '', ourNumber: null }; document.getElementById('dialFrom').selectedIndex = 2; applyDialFromDefault();");
    assert.strictEqual(sel.options[sel.selectedIndex].value, '+12525387760', 'no number + no market infers carolina from the 252 area code, never flat[0]');
    const fn = extractFn(script, 'applyDialFromDefault');
    assert.ok(!fn.includes('want = ourNumbers.flat[0].number'), 'the flat[0] fallback assignment is gone from the dialer default');
  });

  await check('D19 composer From infers the market from the seller area code (no market, no ourNumber)', async () => {
    const sb = makeSandbox({ selectedKey: null, selectedThread: null });
    runIn(sb, 'ourNumbers = ' + JSON.stringify(NUMBERS));
    const sel = () => sb.__els.composerFrom;
    const picked = () => { const o = sel().options[sel().selectedIndex]; return o && o.value; };
    // Bot-made contact (Sammy's shape): no market, no ourNumber, a
    // Carolina 252 phone — the composer must land on a 252, never
    // the 317 flat[0].
    runIn(sb, "state.selectedKey = 'x1'; state.selectedThread = { key: 'x1', phone: '+12527677707', name: 'Sammy Felts', market: '', ourNumber: null }; renderComposerFrom();");
    assert.strictEqual(picked(), '+12525387760', '252 thread with no market defaults to a 252 number: ' + picked());
    // Mirror: a 317 phone with no market lands on a 317.
    runIn(sb, "state.selectedKey = 'x2'; state.selectedThread = { key: 'x2', phone: '+13175550100', name: 'Indy No Market', market: '', ourNumber: null }; renderComposerFrom();");
    assert.strictEqual(picked(), '+13179439205', '317 thread with no market defaults to a 317 number: ' + picked());
    // Unknown area code (no sender pool): nothing to infer — the
    // list stays in flat order and the first option stands.
    runIn(sb, "state.selectedKey = 'x3'; state.selectedThread = { key: 'x3', phone: '+12025550100', name: 'DC Seller', market: '', ourNumber: null }; renderComposerFrom();");
    assert.strictEqual(picked(), '+13179439205', 'unknown area code leaves the flat[0] manual pick: ' + picked());
  });

  await check('D20 original agreement + contract date open a date picker (not a text box)', async () => {
    assert.ok(html.includes("panelDateField('pOrigAgreement'"), 'original_agreement_date renders the date field');
    assert.ok(html.includes("panelDateField('pContractDate'"), 'Contract Date renders the date field');
    assert.ok(!html.includes("panelField('pOrigAgreement'"), 'the text-box call for original_agreement_date is gone');
    assert.ok(!html.includes("panelField('pContractDate'"), 'the text-box call for Contract Date is gone');
    assert.ok(html.includes("panelField('pClosing'"), 'Closing Date stays a text box — it feeds the contract flow, out of scope');
    const sb = makeSandbox();
    const norm = (v) => runIn(sb, 'toDateInputVal(' + JSON.stringify(v) + ')');
    assert.strictEqual(norm('2026-12-02'), '2026-12-02');
    assert.strictEqual(norm('12/02/2026'), '2026-12-02');
    assert.strictEqual(norm('2/3/2026'), '2026-02-03');
    assert.strictEqual(norm('2026-12-02T00:00:00.000Z'), '2026-12-02');
    assert.strictEqual(norm(''), '');
    assert.strictEqual(norm(null), '');
    assert.strictEqual(norm('not a date'), '');
    const field = runIn(sb, "panelDateField('pOrigAgreement', 'original_agreement_date', '12/02/2026')");
    assert.ok(field.includes('type="date"'), 'the field is a date picker: ' + field);
    assert.ok(field.includes('value="2026-12-02"'), 'an old MM/DD/YYYY value still shows in the picker');
    assert.ok(field.includes('id="pOrigAgreement"'), 'the save path still reads the same id');
  });

  await check('D21 phone view: composer From select takes the full row width, no truncation', async () => {
    // Dec 1, Sammy thread, phone view: the From label read "India..." —
    // the select sat inside an inline <span>, so its width:100% resolved
    // against a shrink-to-fit parent and the "(317) 943-9205 ·
    // Indianapolis" label clipped. On phones the From/To row stacks and
    // each span is a full-width flex row with the select flexing to fill
    // the rest of the row, so the whole label renders.
    assert.ok(html.includes('.composer-fromto{flex-direction:column;align-items:stretch;gap:6px}'), 'the phone row stretches full width');
    assert.ok(html.includes('.composer-fromto>span{display:flex;align-items:center;gap:6px;width:100%}'), 'each From/To span is a full-width flex row');
    assert.ok(html.includes('.composer-fromto select{max-width:100%;flex:1;min-width:0}'), 'the select flexes to fill the row');
    assert.ok(!html.includes('.composer-fromto{flex-direction:column;align-items:flex-start'), 'the old shrink-to-fit phone rule is gone');
  });

  await check('D17 re-opening the open thread does not re-fetch (atTop only)', async () => {
    const fn = extractFn(script, 'selectThread');
    assert.ok(fn, 'selectThread found');
    assert.ok(fn.includes('opts.atTop') && fn.includes('state.peekOpen') && fn.includes('state.selectedThread.key === threadKey'), 'an atTop re-open of the already really-open thread short-circuits');
    assert.ok(fn.includes('renderMessages({ atTop: true })'), 'the short-circuit still re-renders + scrolls to the top');
    assert.ok(!fn.includes('toBottom') || fn.includes("opts.atTop && !peek"), 'a post-send re-select (toBottom) never takes the short-circuit — it must fetch the sent bubble');
    assert.ok(script.includes("selectThread(state.selectedKey, { toBottom: true })"), 'sendCurrent still re-selects after sending');
  });

  await check('D18 snippets + trigger links render from the server — no dashes, no dead controls', async () => {
    // Source-level: the hardcoded name list and the dead toasts are gone.
    assert.ok(!script.includes('SNIPPET_NAMES'), 'SNIPPET_NAMES is gone from the page');
    assert.ok(!script.includes('data-snippet-name'), 'the old name-only composer menu is gone');
    assert.ok(!script.includes('Bodies live only in HighLevel'), 'the dashes admission note is gone');
    assert.ok(!script.includes('Snippet folders are managed in HighLevel for now'), 'the folders dead toast is gone');
    assert.ok(!script.includes("Trigger links aren't in the Command Center yet"), 'the trigger-links dead toast is gone');
    assert.ok(!script.includes('New snippets are created in HighLevel for now'), 'the new-snippet dead toast is gone');
    assert.ok(script.includes('data-snippet-id'), 'composer snippet menu inserts by id from state.snippets');
    assert.ok(script.includes('data-tl-insert'), 'composer trigger-link menu inserts a real URL');
    assert.ok(script.includes('openTlModal(null)'), 'tlAdd opens the link modal, not a toast');
    assert.ok(script.includes('openSnipModal(null)'), 'snipNew opens the snippet modal');
    assert.ok(!script.includes('Analyze'), 'the dead Analyze chip is gone');

    // Snippets render: a filled body shows, an empty body says Body
    // pending — never a bare dash column.
    const sb = makeSandbox({
      snippets: [
        { id: 's1', name: 'Thank you', body: 'Thanks for your time today.', folder: 'General', type: 'SMS', updatedAt: Date.now() },
        { id: 's2', name: 'Blast - Carolina', body: '', folder: 'General', type: 'SMS', updatedAt: Date.now() },
      ],
      snippetFolders: ['General'], snipView: 'all', snipFolderFilter: null,
    });
    runIn(sb, 'renderSnippetsTable("");');
    const html = sb.__els.snipTableBody.innerHTML;
    assert.ok(html.includes('Thanks for your time today.'), 'a filled body renders in the table');
    assert.ok(html.includes('Body pending'), 'an empty body is honestly labelled Body pending');
    assert.ok(html.includes('data-snip-add-body="s2"'), 'Body pending rows offer Add body');
    assert.ok(!/<td>—<\/td><td>—<\/td>/.test(html), 'no all-dash row: body/folder/type/date are real');

    // Folders view: one row per folder with a count.
    runIn(sb, 'state.snipView = "folders"; renderSnippetsTable("");');
    const fhtml = sb.__els.snipTableBody.innerHTML;
    assert.ok(fhtml.includes('General') && fhtml.includes('2 snippets'), 'folders view lists the folder + count');

    // Trigger links render: destination labelled honestly, fieldKey +
    // Copy, date shown, Edit/Delete actions present.
    const sb2 = makeSandbox({
      triggerLinks: [
        { id: 'lnk_1', name: 'First tag', redirectTo: 'https://example.com/offer', triggerUrl: null, fieldKey: 'abc123', dateAdded: '2026-11-20T10:00:00.000Z' },
      ],
      triggerLinksError: null,
    });
    runIn(sb2, 'renderTriggerLinksTable();');
    const thtml = sb2.__els.tlTableBody.innerHTML;
    assert.ok(thtml.includes('First tag'), 'link name renders');
    assert.ok(thtml.includes('https://example.com/offer'), 'destination renders');
    assert.ok(thtml.includes('(destination)'), 'a redirectTo without a trigger URL is labelled destination, not passed off as the tracked URL');
    assert.ok(thtml.includes('abc123') && thtml.includes('data-tl-copy="abc123"'), 'link key + Copy button render');
    assert.ok(thtml.includes('data-tl-edit="lnk_1"') && thtml.includes('data-tl-del="lnk_1"'), 'Edit/Delete row actions render');
    assert.ok(thtml.includes('Nov 20'), 'date added renders');

    // Empty list: the empty state shows, no rows.
    const sb3 = makeSandbox({ triggerLinks: [], triggerLinksError: null });
    runIn(sb3, 'renderTriggerLinksTable();');
    assert.strictEqual(sb3.__els.tlTableBody.innerHTML, '', 'zero links means zero rows');
    assert.ok(sb3.__els.tlEmpty.textContent.includes('No links available'), 'the empty state is the honest one');

    // HL read failure: the real error surfaces, never a fake empty state.
    const sb4 = makeSandbox({ triggerLinks: [], triggerLinksError: 'HL 403: links.readonly not granted' });
    runIn(sb4, 'renderTriggerLinksTable();');
    assert.ok(sb4.__els.tlEmpty.textContent.includes('HL 403'), 'a failed HL read shows the real error');
  });

  console.log('');
  console.log('conversations-parity-regression: ' + passed + ' passed, ' + failed + ' failed');
  if (failures.length) {
    console.log('FAILURES (Section B = the patch has not landed yet):');
    for (const f of failures) console.log('  - ' + f);
    process.exit(1);
  }
  console.log('ALL CONVERSATIONS PARITY CHECKS PASS');
})().catch((e) => {
  console.error('REGRESSION CRASHED: ' + (e && e.stack || e));
  process.exit(1);
});
