'use strict';
/*
 * conversations-layout-regression.js — Command Center Conversations
 * Mac layout: no blank middle (Dec 2, 2026).
 *
 * Root cause (proven from the Dec 2 12:46 PM Mac screenshots +
 * conversations.html): renderStats() injected the "Updated …" note
 * INSIDE the #statCards grid BETWEEN the All-markets card and the
 * market cards, with grid-column:1 / -1 — that broke the single
 * 6-card row and left row 1 five-sixths empty (the blank middle Troy
 * saw), and the block was DUPLICATED so the note printed twice.
 * On top of that the cards were ~230px tall (5 metrics wrapping into
 * 3 rows), so the stats section alone ate ~500px and the thread list
 * started below the fold; the panes' calc(100vh - 300px) height was
 * calibrated for a ~300px header that no longer existed.
 *
 * The fix (this file guards it):
 *   1. The "Updated" note lives in #statsUpdated BELOW the grid,
 *      written exactly once by renderStats — never inside #statCards.
 *   2. The stat cards are compact (tighter padding/gaps), so the
 *      stats strip is one short row.
 *   3. On desktop (min-width:721px) the page is a full-height flex
 *      column and .panes stretches to the viewport bottom, so the
 *      thread list fills the middle on first paint and scrolls
 *      internally. Mobile keeps the old scrolling page.
 *
 * Covers the layout logic testable without the live page: renderStats
 * behavior in a vm sandbox (parity-regression pattern) + source pins
 * for the CSS. The live proof (Mac screenshot, no blank middle) still
 * has to be seen on the real page after deploy — this suite only
 * proves the code cannot re-introduce the break.
 *
 * Falsification discipline: every check below FAILS on the pre-fix
 * file (note inside the grid, duplicated, no flex fill) and PASSES
 * after the fix. A check that cannot fail with its fix disabled
 * proves nothing.
 *
 * No network, no sends, no store writes. Run:
 *   node conversations-layout-regression.js
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = __dirname;
const html = fs.readFileSync(path.join(ROOT, 'conversations.html'), 'utf8');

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

// ---- page-script extraction (conversations-parity-regression pattern) ----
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
  const main = blocks.find((b) => b.indexOf('function renderStats') !== -1);
  assert.ok(main, 'main page script not found');
  return main;
})();
const style = (function () {
  const m = html.match(/<style>([\s\S]*?)<\/style>/i);
  assert.ok(m, 'style block not found');
  return m[1];
})();

function makeEl() {
  const el = {
    textContent: '', value: '', checked: false, hidden: false,
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    style: {},
    addEventListener() {},
    closest() { return null; },
    querySelectorAll() { return []; },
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
  const doc = {
    getElementById(id) {
      if (!els[id]) els[id] = makeEl();
      return els[id];
    },
  };
  const sb = {
    document: doc,
    state: Object.assign({
      topTab: 'conversations',
      stats: null, statsError: false, statsAt: null,
    }, stateOverrides || {}),
    MARKET_LABELS: { indianapolis: 'Indianapolis', carolina: 'Carolina', kansascity: 'Kansas City', cleveland: 'Cleveland', florida: 'Florida' },
    renderAnalytics() {},
    console,
  };
  vm.createContext(sb);
  const fns = ['esc', 'fmtTime', 'statCard', 'renderStats'];
  fns.forEach(function (name) {
    const fn = extractFn(script, name);
    assert.ok(fn, name + ' not found in page script');
    vm.runInContext(fn + '\nthis.' + name + ' = ' + name + ';', sb);
  });
  sb.__els = els;
  return sb;
}

function countOccurrences(haystack, needle) {
  return haystack.split(needle).length - 1;
}

const LOADED_STATS = {
  totals: { sent: 144, queued: 0, failed: 26, replies: 20, attempts: 170 },
  perMarket: {
    indianapolis: { sent: 49, queued: 0, failed: 6, replies: 4, attempts: 55 },
    carolina: { sent: 95, queued: 0, failed: 20, replies: 16, attempts: 115 },
    kansascity: { sent: 0, queued: 0, failed: 0, replies: 0, attempts: 0 },
    cleveland: { sent: 0, queued: 0, failed: 0, replies: 0, attempts: 0 },
    florida: { sent: 0, queued: 0, failed: 0, replies: 0, attempts: 0 },
  },
};

(async function main() {
  // ---- L1: loaded stats — one row of six cards, no note in the grid ----
  await check('L1 loaded stats render one row of six cards, no Updated note in the grid', async () => {
    const statsAt = Date.now();
    const sb = makeSandbox({ stats: LOADED_STATS, statsAt: statsAt });
    vm.runInContext('renderStats()', sb);
    const grid = sb.__els.statCards.innerHTML;
    assert.strictEqual(countOccurrences(grid, 'class="statcard"'), 6, 'six stat cards in the grid, got ' + countOccurrences(grid, 'class="statcard"'));
    // Order: All markets first, then the five markets — the note used
    // to sit between card 1 and card 2 and break the row.
    const labels = ['All markets', 'Indianapolis', 'Carolina', 'Kansas City', 'Cleveland', 'Florida'];
    let last = -1;
    labels.forEach(function (label) {
      const at = grid.indexOf(label);
      assert.ok(at > last, label + ' out of order or missing in the grid');
      last = at;
    });
    assert.strictEqual(countOccurrences(grid, 'Updated'), 0, 'the Updated note must not be inside #statCards');
    assert.strictEqual(countOccurrences(grid, 'grid-column'), 0, 'no full-width item may break the card row');
    // The note lives below the grid, written exactly once.
    const upd = sb.__els.statsUpdated.textContent;
    const expected = 'Updated ' + sb.fmtTime(statsAt);
    assert.strictEqual(upd, expected, 'statsUpdated holds the single stamp, got: ' + JSON.stringify(upd));
  });

  // ---- L2: placeholder branch — six placeholder cards, note cleared ----
  await check('L2 no stats yet: six placeholder cards, no note anywhere', async () => {
    const sb = makeSandbox({ stats: null, statsError: false, statsAt: null });
    vm.runInContext('renderStats()', sb);
    const grid = sb.__els.statCards.innerHTML;
    assert.strictEqual(countOccurrences(grid, 'class="statcard"'), 6, 'six placeholder cards');
    assert.strictEqual(countOccurrences(grid, 'Updated'), 0, 'no Updated note in the placeholder grid');
    assert.strictEqual(countOccurrences(grid, 'grid-column'), 0, 'no full-width item in the placeholder grid');
    // renderStats owns #statsUpdated in every branch — it must exist
    // and be empty before the first stats load, never stale.
    assert.ok(sb.__els.statsUpdated, '#statsUpdated is written by renderStats even before stats load');
    assert.strictEqual(sb.__els.statsUpdated.textContent, '', 'statsUpdated stays empty before the first stats load');
  });

  // ---- L3: source — the note is written once, outside the grid ----
  await check('L3 renderStats writes the stamp once, to #statsUpdated, never into the grid', async () => {
    const fn = extractFn(script, 'renderStats');
    assert.ok(fn, 'renderStats found');
    // The stamp literal is 'Updated ' (single-quoted, trailing space):
    // pre-fix the note was written as ">Updated ' + esc(...)" inside an
    // innerHTML string, so the quoted literal occurs 0 times there
    // (and the duplicated blocks wrote it twice); post-fix the single
    // textContent write uses the literal exactly once. The needle is
    // deliberately quoted so the word inside comments ("Updated") and
    // inside the identifier statsUpdated do not count.
    assert.strictEqual(countOccurrences(fn, "'Updated '"), 1, 'exactly one Updated write in renderStats');
    assert.ok(fn.includes("getElementById('statsUpdated')"), 'the stamp targets #statsUpdated');
    // The only full-width grid item left in renderStats is the
    // placeholder error note ("Today's numbers could not load"), which
    // is appended AFTER all six cards (last row) and only on error —
    // it cannot break the card row. It must sit inside the statsError
    // branch, not in the loaded path.
    assert.strictEqual(countOccurrences(fn, 'grid-column:1 / -1'), 1, 'one full-width grid item left: the placeholder error note');
    assert.ok(fn.indexOf('grid-column:1 / -1') > fn.indexOf('state.statsError'), 'the full-width item is inside the statsError branch');
    assert.ok(html.includes('id="statsUpdated"'), '#statsUpdated exists in the markup');
    // The note div sits below the statCards section and above the tabs.
    const secAt = html.indexOf('id="statCards"');
    const updAt = html.indexOf('id="statsUpdated"');
    const tabsAt = html.indexOf('id="ccTopTabs"');
    assert.ok(secAt > 0 && updAt > secAt && tabsAt > updAt, '#statsUpdated is between the stats section and the top tabs');
  });

  // ---- L4: CSS — desktop full-height fill, compact cards ----
  await check('L4 desktop: page is a full-height flex column, panes stretch, cards compact', async () => {
    assert.ok(style.includes('.wrap{min-height:100vh'), 'wrap fills the viewport height');
    assert.ok(style.includes('display:flex;flex-direction:column'), 'wrap is a flex column');
    const desktop = (style.match(/@media \(min-width:721px\)\{[\s\S]*?\n  \}/) || [''])[0];
    assert.ok(desktop.length > 0, 'desktop min-width:721px block exists');
    assert.ok(desktop.includes('.panes{flex:1'), 'panes stretch to fill the remaining height');
    assert.ok(desktop.includes('grid-template-rows:minmax(0,1fr)'), 'the single pane row takes the full panes height');
    assert.ok(desktop.includes('.pane{height:auto;min-height:0}'), 'panes size from the flex fill, not the old calc height');
    assert.ok(style.includes('#statsUpdated{margin:'), 'the note below the grid has its own spacing');
    // Compact cards: the row must be short enough that the panes start
    // near the top. Padding 10px (was 14px) and a tighter nums gap.
    const cardRule = (style.match(/\.statcard\{[^}]*\}/) || [''])[0];
    assert.ok(cardRule.includes('padding:10px 12px'), 'statcard padding is compact, got: ' + cardRule);
    assert.ok(style.includes('.statcard .nums{display:flex;gap:8px 14px'), 'nums gap is compact');
  });

  // ---- L5: R5 pins — search + per-contact initials untouched ----
  await check('L5 R5 intact: server search + per-contact initials still wired', async () => {
    assert.ok(script.includes("action === 'search'") || script.includes('action=search'), 'server-side search still present');
    assert.ok(script.includes('state.searchActive'), 'search results still bypass the client filter');
    assert.ok(script.includes('function avatarHtml'), 'avatarHtml still renders per-contact initials');
    assert.ok(script.includes('avatarInitials'), 'avatarInitials helper still present');
    // Compaction must not drop a metric from the cards.
    const sb = makeSandbox({ stats: LOADED_STATS, statsAt: Date.now() });
    vm.runInContext('renderStats()', sb);
    const grid = sb.__els.statCards.innerHTML;
    ['Sent today', 'Awaiting delivery confirmation', 'Replies', 'Failed', 'Attempts'].forEach(function (k) {
      assert.ok(grid.includes(k), 'card still shows ' + k);
    });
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
