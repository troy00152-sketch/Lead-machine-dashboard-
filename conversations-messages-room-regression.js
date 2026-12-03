'use strict';
/*
 * conversations-messages-room-regression.js — Command Center Conversations
 * messages area STILL too small after PR #146 (Dec 2, 2026 evening,
 * Troy live on his Mac, Barbara Hoyte thread).
 *
 * PR #146 fixed the panel/dial-bar/white-void/black-strip, but the
 * messages area stayed a strip. Live-measured on the DEPLOYED PR #146
 * file (leadmachineapp.com, Dec 2 ~6:52 PM): messages 182px at
 * 1919x998, ~166px at 1512x982, 68-84px at 1440x900 (0 full bubbles).
 * Cause: fixed chrome eats the viewport — topbar + six stat cards +
 * tabs ~353px, thread head ~241px, composer + dial pod ~204px =
 * 798px of a 998px viewport. The round-1 trim (inline metrics,
 * ~60px) was NOT enough for the 350-400px target at 1440x900.
 *
 * The fix (this file guards it, conversations.html only):
 *   1. Stat-cards strip COLLAPSES on the Conversations tab (desktop
 *      only): .wrap carries a .tab-conv class (set by setTopTab,
 *      hardcoded in the markup since the page boots on
 *      Conversations); .wrap.tab-conv #statCards + #statsUpdated hide
 *      and a one-line summary bar #statsSlim takes their place
 *      (~26px instead of ~205px, ~180px handed back to the panes).
 *      NO numbers are lost: the full per-market breakdown lives on
 *      the Analytics tab (renderAnalytics: KPIs + by-market table +
 *      failures), one click away, and the slim bar keeps today's
 *      totals + per-market sent + Updated time in view. The strip
 *      comes back automatically on every other top tab.
 *   2. renderStats writes the slim bar in both branches (loaded:
 *      totals + per-market sent + Updated; before load: empty;
 *      failed scan: the retrying line, never a stale number).
 *   3. Latest-first: threads open on the NEWEST message (Troy's
 *      explicit Dec 2 reversal of the Nov 28 top-open behavior) —
 *      renderMessages atTop scrolls to box.scrollHeight, and a
 *      requestAnimationFrame re-asserts the bottom after layout
 *      settles (the head can still grow after the render — the
 *      toolbar wraps to two lines once the audio status lands — and
 *      a scrollTop set before that lands short: proven at 1512x982,
 *      exactly 26px short, last bubble clipped, deterministic).
 *      A reader scrolled up is never yanked: the re-assert only
 *      fires when the render was meant to end at the bottom.
 *   4. Call section roomier again: pod margin-top 14px, padding
 *      12px; dial bar taller (min-height 48px) with full-size Call /
 *      Keypad buttons (10px 14px, 14px); the messages box gets a
 *      scrollbar you can actually see and grab (webkit 12px thumb +
 *      thin) instead of the macOS overlay auto-hide.
 *   5. ONE audio pair only, living in the dialer pod (adopted Dec 2
 *      from the project's own [r2] regression updates, which landed
 *      while this fix was being built): the head pair and the pod
 *      duplicate are both gone; the single audioBtn/audioStatus sits
 *      in the pod below the dial bar, above the keypad drawer. The
 *      head's action row fits one line at 1512/1440, so the head
 *      gives the messages another ~26px. setAudioStatus writes the
 *      one pair; its connected label reads "Reconnect audio" (a
 *      control), not a second copy of the status sentence.
 *   6. New conversation button: padding 8px 16px.
 *   7. Wrap padding trimmed at desktop (top 20->14px, bottom
 *      16->10px).
 *
 * Measured after the fix (same headless harness, real page code,
 * Barbara Hoyte thread, 10 messages):
 *     1919x998:  messages 508 (+325px, +178%), 5 full + 6th partial
 *     1512x982:  messages 492 (+325px, +195%), 4 full + 5th partial
 *     1440x900:  messages 410 (+342px, +503%), 3 full + 4th partial
 *     1728x1117: messages 627, 6 full + 7th partial
 *   No-DND thread: 1440x900 messages 449, 4 full (head 95);
 *   1919x998 messages 547, 5 full.
 *   Open-on-latest: scrollTop == scrollHeight - clientHeight at all
 *   four sizes (1512: 582 == max, 3 runs); scroll-up-to-top then
 *   back-down both work; last bubble fully visible everywhere.
 *   Keypad open at 1440x900: drawer 238px, 12 keys, dial bar stays.
 *   No page-level scroll at any size (docScrollH == viewport).
 *
 * Falsification discipline: every F-check below FAILS on the pre-fix
 * file (PR #146, conversations.html.orig-dec2-pr146) and PASSES after
 * the fix. A check that cannot fail with its fix disabled proves
 * nothing. The G-checks are no-regression guards: they pass on both
 * files and prove the fix did not disturb PR #146, the head controls,
 * the DND banner's JS structure, the dialer pod, or the 721-1100px
 * scrolling page / phone layout.
 *
 * No network, no sends, no store writes. Run:
 *   node conversations-messages-room-regression.js [path/to/conversations.html]
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const HTML_PATH = process.argv[2] || path.join(__dirname, 'conversations.html');
const html = fs.readFileSync(HTML_PATH, 'utf8');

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
  const main = blocks.find((b) => b.indexOf('function renderContactPanel') !== -1);
  assert.ok(main, 'main page script not found');
  return main;
})();
const style = (function () {
  const m = html.match(/<style>([\s\S]*?)<\/style>/i);
  assert.ok(m, 'style block not found');
  return m[1];
})();
const desktop721 = (style.match(/@media \(min-width:721px\)\{[\s\S]*?\n  \}/) || [''])[0];
const desktop1101 = (style.match(/@media \(min-width:1101px\)\{[\s\S]*?\n  \}/) || [''])[0];

function countOccurrences(haystack, needle) {
  return haystack.split(needle).length - 1;
}

function makeEl() {
  const classes = new Set();
  const attrs = {};
  const el = {
    textContent: '', value: '', checked: false, hidden: false,
    style: {},
    classList: {
      add(c) { classes.add(c); },
      remove(c) { classes.delete(c); },
      toggle(c, force) {
        if (force === undefined) { if (classes.has(c)) classes.delete(c); else classes.add(c); }
        else if (force) classes.add(c); else classes.delete(c);
      },
      contains(c) { return classes.has(c); },
    },
    setAttribute(k, v) { attrs[k] = String(v); },
    getAttribute(k) { return attrs[k] === undefined ? null : attrs[k]; },
    addEventListener() {},
    closest() { return null; },
    querySelectorAll() { return []; },
    focus() {}, select() {},
    _classes: classes, _attrs: attrs,
  };
  let _html = '';
  Object.defineProperty(el, 'innerHTML', {
    get() { return _html; },
    set(v) { _html = String(v == null ? '' : v); },
    configurable: true,
  });
  return el;
}

function makeSandbox(stateOverrides) {
  const els = {};
  const wrapEl = makeEl();
  const panesEl = makeEl();
  const doc = {
    getElementById(id) {
      if (!els[id]) els[id] = makeEl();
      return els[id];
    },
    querySelector(sel) {
      if (sel === '.wrap') return wrapEl;
      if (sel === '.panes') return panesEl;
      return null;
    },
    querySelectorAll() { return []; },
  };
  const sb = {
    document: doc,
    window: { scrollTo() {} },
    state: Object.assign({ selectedThread: null, selectedKey: null, dialKeypadOpen: false, topTab: 'conversations' }, stateOverrides || {}),
    callState: { active: false },
    callBoxSub() { return ''; },
    renderDialFrom() {}, renderComposerFrom() {}, applyDialFromDefault() {},
    dialPodThreadKey: null,
    MARKET_LABELS: { indianapolis: 'Indianapolis', carolina: 'Carolina', kansascity: 'Kansas City', cleveland: 'Cleveland', florida: 'Florida' },
    fmtTime() { return 'Dec 2, 7:00 PM'; },
    statCard() { return '<div class="statcard">x</div>'; },
    renderAnalytics() {}, renderSnippetsTable() {}, loadSnippets() {},
    renderTriggerLinksTable() {}, loadTriggerLinks() {}, renderManualActions() {},
    renderSettingsPanel() {},
    console,
  };
  vm.createContext(sb);
  sb.__els = els;
  sb.__wrap = wrapEl;
  sb.__panes = panesEl;
  return sb;
}

function loadFns(sb, names) {
  names.forEach(function (name) {
    const fn = extractFn(script, name);
    assert.ok(fn, name + ' not found in page script');
    vm.runInContext(fn + '\nthis.' + name + ' = ' + name + ';', sb);
  });
}

(async function main() {
  // ---- F1: strip collapses on the Conversations tab (desktop only) ----
  await check('F1 stat-cards strip + Updated note hide on the Conversations tab, slim bar shows (desktop 1101px block)', async () => {
    assert.ok(desktop1101.length > 0, 'min-width:1101px block exists');
    assert.ok(desktop1101.includes('.wrap.tab-conv #statCards{display:none}'), 'strip hides under .wrap.tab-conv');
    assert.ok(desktop1101.includes('.wrap.tab-conv #statsUpdated{display:none}'), 'Updated note hides under .wrap.tab-conv');
    assert.ok(desktop1101.includes('#statsSlim{display:none}'), 'slim bar hidden by default');
    assert.ok(desktop1101.includes('.wrap.tab-conv #statsSlim{display:block'), 'slim bar shows under .wrap.tab-conv');
  });

  // ---- F2: the tab-conv class is booted + maintained by setTopTab ----
  await check('F2 .wrap boots with tab-conv and setTopTab toggles it per tab', async () => {
    assert.ok(html.includes('<div class="wrap tab-conv">'), 'markup boots on Conversations with tab-conv');
    const fn = extractFn(script, 'setTopTab');
    assert.ok(fn, 'setTopTab exists');
    assert.ok(fn.includes("wrap.classList.toggle('tab-conv', name === 'conversations')"), 'setTopTab toggles tab-conv exactly on conversations');
    const sb = makeSandbox();
    loadFns(sb, ['setTopTab']);
    vm.runInContext("setTopTab('analytics')", sb);
    assert.strictEqual(sb.__wrap._classes.has('tab-conv'), false, 'Analytics removes tab-conv (strip returns)');
    assert.strictEqual(sb.state.topTab, 'analytics', 'state.topTab follows');
    vm.runInContext("setTopTab('conversations')", sb);
    assert.strictEqual(sb.__wrap._classes.has('tab-conv'), true, 'Conversations restores tab-conv (strip hides again)');
    vm.runInContext("setTopTab('settings')", sb);
    assert.strictEqual(sb.__wrap._classes.has('tab-conv'), false, 'Settings removes tab-conv too');
  });

  // ---- F3: the slim bar element exists, once, in the right spot ----
  await check('F3 #statsSlim exists exactly once, between #statsUpdated and the top tabs', async () => {
    assert.strictEqual(countOccurrences(html, 'id="statsSlim"'), 1, 'statsSlim present exactly once');
    const secAt = html.indexOf('id="statCards"');
    const updAt = html.indexOf('id="statsUpdated"');
    const slimAt = html.indexOf('id="statsSlim"');
    const tabsAt = html.indexOf('id="ccTopTabs"');
    assert.ok(secAt > 0 && updAt > secAt && slimAt > updAt && tabsAt > slimAt, 'order is statCards, statsUpdated, statsSlim, tabs');
  });

  // ---- F4: renderStats writes the slim bar (runtime) ----
  await check('F4 renderStats writes the slim bar: totals + per-market sent + Updated (runtime)', async () => {
    const sb = makeSandbox({
      stats: {
        totals: { sent: 477, queued: 0, failed: 216, replies: 62, attempts: 611 },
        perMarket: {
          indianapolis: { sent: 0 }, carolina: { sent: 228 }, kansascity: { sent: 0 },
          cleveland: { sent: 0 }, florida: { sent: 0 },
        },
      },
      statsAt: 1796220000000, statsError: false,
    });
    loadFns(sb, ['renderStats']);
    vm.runInContext('renderStats()', sb);
    const slim = sb.__els.statsSlim.textContent;
    assert.ok(slim.indexOf('Sent 477') !== -1, 'totals sent in the slim bar, got: ' + JSON.stringify(slim));
    assert.ok(slim.indexOf('Replies 62') !== -1, 'replies in the slim bar');
    assert.ok(slim.indexOf('Failed 216') !== -1, 'failed in the slim bar');
    assert.ok(slim.indexOf('Attempts 611') !== -1, 'attempts in the slim bar');
    assert.ok(slim.indexOf('Carolina 228') !== -1, 'per-market sent in the slim bar');
    assert.ok(slim.indexOf('Indianapolis 0') !== -1, 'zero-sent market still listed');
    assert.ok(slim.indexOf('Updated Dec 2, 7:00 PM') !== -1, 'Updated time in the slim bar');
    assert.strictEqual(sb.__els.statsUpdated.textContent, 'Updated Dec 2, 7:00 PM', 'statsUpdated still written exactly as before');
    assert.strictEqual(countOccurrences(sb.__els.statCards.innerHTML, 'statcard'), 6, 'all six cards still rendered into #statCards');
    // No-stats branches: empty before load, retrying line on failure — never stale.
    const sb2 = makeSandbox({ stats: null, statsError: false });
    loadFns(sb2, ['renderStats']);
    vm.runInContext('renderStats()', sb2);
    assert.strictEqual(sb2.__els.statsSlim.textContent, '', 'slim bar empty before the first load');
    assert.strictEqual(sb2.__els.statsUpdated.textContent, '', 'statsUpdated empty before the first load');
    const sb3 = makeSandbox({ stats: null, statsError: true });
    loadFns(sb3, ['renderStats']);
    vm.runInContext('renderStats()', sb3);
    assert.ok(sb3.__els.statsSlim.textContent.indexOf('could not load') !== -1, 'failed scan says so in the slim bar, got: ' + JSON.stringify(sb3.__els.statsSlim.textContent));
  });

  // ---- F5: latest-first + rAF re-assert ----
  await check('F5 threads open on the NEWEST message: atTop scrolls to scrollHeight, rAF re-asserts the bottom', async () => {
    const fn = extractFn(script, 'renderMessages');
    assert.ok(fn, 'renderMessages exists');
    assert.ok(fn.includes('if (opts && opts.atTop) box.scrollTop = box.scrollHeight;'), 'atTop opens at the bottom (Dec 2 reversal of Nov 28 top-open)');
    assert.ok(!fn.includes('box.scrollTop = 0;'), 'no scroll-to-top left in renderMessages');
    assert.ok(fn.includes('requestAnimationFrame(function () { box.scrollTop = box.scrollHeight; });'), 'next-frame re-assert after layout settles (1512px 26px-short fix)');
    assert.ok(fn.includes("if ((opts && (opts.atTop || opts.toBottom)) || wasAtBottom)"), 'the re-assert only fires when the render was meant to end at the bottom — a reader scrolled up is never yanked');
  });

  // ---- F6: call section roomier ----
  await check('F6 dialer pod is roomier (margin-top 14px, padding 12px; dial bar 48px, full-size buttons)', async () => {
    assert.ok(desktop1101.includes('#threadPane #dialerPod{margin-top:14px;padding:12px}'), 'pod margin-top 14px, padding 12px');
    assert.ok(desktop1101.includes('#threadPane .dial-bar{gap:10px}'), 'dial-bar gap 10px');
    assert.ok(desktop1101.includes('#threadPane .dial-bar{min-height:48px}'), 'dial bar min-height 48px (was 41px)');
    assert.ok(desktop1101.includes('#threadPane .dial-bar .btn{padding:10px 14px;font-size:14px}'), 'dial bar buttons full-size (10px 14px, 14px)');
    assert.ok(html.includes('class="dial-bar"'), 'dial bar itself kept');
    assert.ok(html.includes('id="dialKeypadWrap"'), 'keypad drawer itself kept');
  });

  // ---- F11: ONE audio pair only, in the dialer pod ----
  await check('F11 single audio pair lives in the dialer pod (head pair + pod duplicate gone)', async () => {
    assert.strictEqual(countOccurrences(html, 'podAudioBtn'), 0, 'no podAudioBtn anywhere — the duplicate pair is gone');
    assert.strictEqual(countOccurrences(html, 'podAudioStatus'), 0, 'no podAudioStatus anywhere');
    assert.strictEqual(countOccurrences(html, 'id="audioBtn"'), 1, 'audioBtn exactly once');
    assert.strictEqual(countOccurrences(html, 'id="audioStatus"'), 1, 'audioStatus exactly once');
    const podAt = html.indexOf('id="dialerPod"');
    const btnAt = html.indexOf('id="audioBtn"');
    const statusAt = html.indexOf('id="audioStatus"');
    const drawerAt = html.indexOf('id="dialKeypadWrap"');
    assert.ok(podAt > 0 && btnAt > podAt && statusAt > btnAt && drawerAt > statusAt, 'the single pair sits inside the pod, above the keypad drawer');
    const headStart = html.indexOf('class="pane-head"');
    const headEnd = html.indexOf('id="threadMsgFilterRow"');
    const headSlice = html.slice(headStart, headEnd);
    assert.ok(headSlice.indexOf('audioBtn') === -1 && headSlice.indexOf('audioStatus') === -1, 'the head carries no audio controls — the action row fits one line');
    const sfn = extractFn(script, 'setAudioStatus');
    assert.ok(sfn, 'setAudioStatus exists');
    assert.ok(sfn.includes("getElementById('audioStatus')"), 'writes the one status span');
    assert.ok(sfn.includes("getElementById('audioBtn')"), 'writes the one button');
    assert.ok(!sfn.includes('podAudioStatus'), 'no pod status write');
    assert.ok(!sfn.includes('podAudioBtn'), 'no pod button write');
    assert.ok(sfn.includes("'🎧 Reconnect audio'"), 'connected button reads as a control (Reconnect audio)');
    assert.ok(!sfn.includes("'🟢 Audio connected'"), 'the old connected label that doubled the status sentence is gone');
    assert.strictEqual(countOccurrences(html, "getElementById('audioBtn').addEventListener"), 1, 'audioBtn listener registered exactly once');
    assert.strictEqual(countOccurrences(html, "getElementById('podAudioBtn')"), 0, 'no podAudioBtn listener — its element is gone');
  });

  // ---- F12: messages box has a visible scrollbar ----
  await check('F12 messages box has a visible scrollbar (webkit 12px thumb + thin)', async () => {
    assert.ok(desktop1101.includes('#threadPane .messages{scrollbar-width:thin'), 'scrollbar-width:thin on the messages box');
    assert.ok(desktop1101.includes('#threadPane .messages::-webkit-scrollbar{width:12px}'), 'webkit scrollbar 12px wide');
    assert.ok(desktop1101.includes('#threadPane .messages::-webkit-scrollbar-thumb{background:var(--muted)'), 'scrollbar thumb is a visible muted bar');
    assert.ok(desktop1101.includes('#threadPane .messages::-webkit-scrollbar-track{background:transparent}'), 'scrollbar track is transparent');
  });

  // ---- F7: New conversation button breathing room ----
  await check('F7 New conversation button has room (padding 8px 16px)', async () => {
    assert.ok(desktop1101.includes('#newThreadBtn{padding:8px 16px}'), 'newThreadBtn padding 8px 16px');
    assert.strictEqual(countOccurrences(html, 'id="newThreadBtn"'), 1, 'button still exactly once');
  });

  // ---- F8: wrap padding trimmed at desktop ----
  await check('F8 wrap padding trimmed at desktop (top 20->14px, bottom 16->10px)', async () => {
    assert.ok(desktop1101.includes('.wrap{padding-top:14px;padding-bottom:10px}'), 'wrap padding trimmed in the 1101 block');
  });

  // ---- F9: slim bar is one line (~20px), never a wrapped block ----
  await check('F9 slim bar is a single line: nowrap + ellipsis, 13px, 6px top margin', async () => {
    assert.ok(desktop1101.includes('.wrap.tab-conv #statsSlim{display:block;margin:6px 0 0;font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}'), 'slim bar one-line rule');
  });

  // ---- F10: header trim still in place (round-2 base) ----
  await check('F10 header trim in place: topbar margin 10px, h1 20px, tabs 6px, statcard padding 8px', async () => {
    assert.ok(desktop1101.includes('.topbar{margin-bottom:10px}'), 'topbar margin 10px');
    assert.ok(desktop1101.includes('.topbar h1{font-size:20px}'), 'h1 20px');
    assert.ok(desktop1101.includes('.cc-top-tabs .cc-tab{padding-top:6px;padding-bottom:6px}'), 'tab padding 6px');
    assert.ok(desktop1101.includes('.statcard{padding:8px 12px}'), 'statcard padding tightened (strip still tight on Analytics/other tabs)');
  });

  // ---- G1: PR #146 intact (no regression on the panel fix) ----
  await check('G1 PR #146 guards intact: definite wrap height, messages shrink, panel rows, rail, dial bar + drawer', async () => {
    assert.ok(desktop721.length > 0, 'desktop min-width:721px block exists');
    assert.ok(desktop721.includes('height:100vh'), 'wrap keeps its definite height:100vh');
    assert.ok(desktop721.includes('#threadPane .messages{min-height:0}'), 'messages may still shrink below the 280px floor');
    assert.ok(desktop721.includes('.facts{align-content:start}'), 'panel rows still size to content');
    assert.ok(desktop721.includes('max-width:none'), 'wrap still full-bleed');
    assert.ok(style.includes('#contactPanel{position:relative'), 'contact panel still positions the rail');
    assert.ok(html.includes('class="dial-bar"'), 'dial bar still present');
    assert.ok(html.includes('id="dialKeypadWrap"'), 'keypad drawer still present');
    assert.ok(/id="dialKeypadWrap"[^>]*hidden/.test(html), 'drawer still starts hidden');
  });

  // ---- G2: every head control still exists exactly once ----
  await check('G2 all thread-head + pod controls still exist exactly once (nothing deleted in the move)', async () => {
    ['threadTitle', 'threadSub', 'dndBanner', 'oppChip', 'threadFilterBtn', 'callBtn', 'threadArchiveBtn', 'threadStarBtn', 'markUnreadBtn', 'threadDeleteBtn', 'contactPanelReopen', 'callStatus', 'audioBtn', 'audioStatus', 'threadMsgFilterRow', 'inboundBanner', 'inboundAnswerBtn', 'inboundDeclineBtn', 'inboundEndBtn', 'inboundSpeakerBtn'].forEach(function (id) {
      assert.strictEqual(countOccurrences(html, 'id="' + id + '"'), 1, id + ' present exactly once');
    });
  });

  // ---- G3: DND banner JS structure unchanged ----
  await check('G3 renderDndBanner still renders db-line1 + db-main + db-x + db-unblock + Unblock button', async () => {
    const fn = extractFn(script, 'renderDndBanner');
    assert.ok(fn, 'renderDndBanner exists');
    assert.ok(fn.includes('db-line1'), 'banner line wrapper still rendered');
    assert.ok(fn.includes('db-main'), 'banner main text still rendered');
    assert.ok(fn.includes('db-x'), 'banner dismiss X still rendered');
    assert.ok(fn.includes('db-unblock'), 'Unblock row still rendered');
    assert.ok(fn.includes('dndUnblockBtn'), 'Unblock button id still rendered');
  });

  // ---- G4: pod still sits below the composer and the messages ----
  await check('G4 dialer pod still sits BELOW the send box and the messages', async () => {
    assert.ok(html.indexOf('id="dialerPod"') > html.indexOf('id="sendForm"'), 'dialer pod must sit BELOW the send box, not above the messages');
    assert.ok(html.indexOf('id="dialerPod"') > html.indexOf('id="messages"'), 'dialer pod must sit below the messages');
  });

  // ---- G5: setDialKeypad still toggles the drawer (vm sandbox) ----
  await check('G5 setDialKeypad(true/false) still opens/closes the drawer and updates state + toggle', async () => {
    const sb = makeSandbox();
    loadFns(sb, ['setDialKeypad']);
    vm.runInContext('setDialKeypad(true)', sb);
    assert.strictEqual(sb.state.dialKeypadOpen, true, 'state records open');
    assert.strictEqual(sb.__els.dialKeypadWrap.hidden, false, 'drawer unhidden');
    assert.strictEqual(sb.__els.dialKeypadToggle.getAttribute('aria-expanded'), 'true', 'toggle aria-expanded true');
    assert.ok(sb.__els.dialKeypadToggle.textContent.indexOf('Hide keypad') !== -1, 'toggle reads Hide keypad, got: ' + sb.__els.dialKeypadToggle.textContent);
    vm.runInContext('setDialKeypad(false)', sb);
    assert.strictEqual(sb.state.dialKeypadOpen, false, 'state records closed');
    assert.strictEqual(sb.__els.dialKeypadWrap.hidden, true, 'drawer hidden');
    assert.strictEqual(sb.__els.dialKeypadToggle.getAttribute('aria-expanded'), 'false', 'toggle aria-expanded false');
  });

  // ---- G6: renderDialPod still preserves the drawer choice ----
  await check('G6 renderDialPod still preserves state.dialKeypadOpen across re-renders', async () => {
    const thread = { phone: '+12527170866', market: 'carolina', name: 'Barbara Hoyte' };
    const sb = makeSandbox({ selectedThread: thread, selectedKey: '12527170866', dialKeypadOpen: true });
    loadFns(sb, ['fmtPhone', 'setDialKeypad', 'renderDialPod']);
    vm.runInContext('renderDialPod()', sb);
    assert.strictEqual(sb.__els.dialerPod._classes.has('hidden'), false, 'pod visible with a thread open');
    assert.strictEqual(sb.__els.dialKeypadWrap.hidden, false, 'an open keypad stays open across the re-render');
    assert.strictEqual(sb.__els.dialNumber.value, '(252) 717-0866', 'number prefilled, got: ' + sb.__els.dialNumber.value);
    vm.runInContext('setDialKeypad(false)', sb);
    vm.runInContext('renderDialPod()', sb);
    assert.strictEqual(sb.__els.dialKeypadWrap.hidden, true, 'a closed keypad stays closed across the re-render');
    sb.state.selectedThread = null;
    vm.runInContext('renderDialPod()', sb);
    assert.strictEqual(sb.__els.dialerPod._classes.has('hidden'), true, 'pod hides with no thread open');
  });

  // ---- G7: 721-1100px scrolling page + phone layout untouched ----
  await check('G7 strip collapse lives ONLY in the 1101px block — the 721px block and base CSS never hide the strip', async () => {
    assert.ok(!desktop721.includes('tab-conv'), 'no tab-conv in the 721px block');
    assert.ok(!desktop721.includes('statsSlim'), 'no statsSlim in the 721px block');
    assert.ok(!desktop721.includes('#statCards{display:none}'), 'strip never hidden in the 721px block');
    const without1101 = style.replace(desktop1101, '');
    assert.ok(!without1101.includes('.wrap.tab-conv #statCards{display:none}'), 'the strip-hide rule exists only in the 1101px block');
    assert.ok(!without1101.includes('#statsSlim{display:none}'), 'the slim-hide rule exists only in the 1101px block');
  });

  // ---- G8: renderStats still renders all six cards ----
  await check('G8 renderStats still renders all six cards (All + five markets, both branches)', async () => {
    const fn = extractFn(script, 'renderStats');
    assert.ok(fn, 'renderStats exists');
    assert.strictEqual(countOccurrences(fn, "['indianapolis', 'carolina', 'kansascity', 'cleveland', 'florida'].forEach"), 2, 'both branches iterate the five markets');
    assert.ok(fn.includes("statCard('All markets"), 'All-markets card still rendered');
    assert.ok(fn.includes("getElementById('statsUpdated')"), 'Updated stamp still targets #statsUpdated');
    // (That renderStats ALSO writes #statsSlim is an F-check — F4 —
    // not a guard: it must fail on the pre-fix file.)
  });

  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  if (failed) {
    console.log('Failures:\n- ' + failures.join('\n- '));
    process.exitCode = 1;
  }
})().catch(function (e) {
  console.error(e);
  process.exitCode = 1;
});
