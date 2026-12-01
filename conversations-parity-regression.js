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
  return {
    innerHTML: '', textContent: '', value: '', checked: false, scrollTop: 0,
    disabled: false, hidden: false, placeholder: '',
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    style: {},
    addEventListener() {},
    closest() { return null; },
    querySelectorAll() { return []; },
    focus() {}, select() {},
  };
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
      selectedContact: null, selectedDnd: null, newDividerAt: -1,
      openrouter: { busy: false, status: null, text: '', model: '', provider: '', offerPrice: '', offerTerms: '' },
    }, stateOverrides || {}),
    MARKET_LABELS: { indianapolis: 'Indianapolis', carolina: 'Carolina', kansascity: 'Kansas City', cleveland: 'Cleveland', florida: 'Florida' },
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
    'threadSearchHay', 'visibleThreads', 'renderThreads', 'unreadCount',
    'renderListTabs', 'LIST_TABS', 'sortLabel', 'renderSelectAllRow'];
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
    assert.ok(/list\.sort\(\(a, b\) => \(b\.lastAt \|\| 0\) - \(a\.lastAt \|\| 0\)\)/.test(apiSrc), 'server sorts the list newest-first');
    const rows = [{ key: 'a', lastAt: 100 }, { key: 'b', lastAt: 300 }, { key: 'c', lastAt: 200 }];
    rows.sort((x, y) => (y.lastAt || 0) - (x.lastAt || 0));
    assert.deepStrictEqual(rows.map((r) => r.key), ['b', 'c', 'a']);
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

  await check('P16 initials avatars on rows + header', async () => {
    const sb = makeSandbox();
    assert.strictEqual(runIn(sb, "avatarInitials('Robert Dancy', '+13175551234')"), 'RD');
    assert.strictEqual(runIn(sb, "avatarInitials('', '+13175551234')"), '34', 'a nameless thread falls back to the last two digits');
    assert.strictEqual(runIn(sb, "avatarInitials('Madonna', '+13175551234')"), 'MA');
    assert.ok(Number.isFinite(runIn(sb, "avatarHue('+13175551234')")), 'hue is deterministic');
    assert.ok(runIn(sb, "avatarHtml('Robert Dancy', '+13175551234', 'row')").includes('RD'), 'avatar markup carries the initials');
    assert.ok(html.includes('class="avatar'), 'avatar CSS exists');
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
