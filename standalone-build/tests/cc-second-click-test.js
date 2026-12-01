// Defect 6 — second-click problem (Nov 28, 2026, PR #124 verification).
// A tap on a conversation row sometimes needed a SECOND tap to open the
// thread, and a bell dismiss ✕ sometimes needed a second tap to stick.
//
// ROOT CAUSE (stale async responses win over the latest tap):
// selectThread() is async with NO staleness guard. It sets
// state.selectedKey synchronously, then awaits the thread API, then
// applies the response unconditionally. If a second selectThread (or
// the 30s refreshAll re-select of the previously open thread) is in
// flight at the same time, whichever response resolves LAST owns the
// pane — even when it belongs to the EARLIER tap. Tap B while A's
// thread load is still out, A's response lands after B's, and the pane
// shows A while the list highlights B: from Troy's side the tap on B
// "did not take", and tapping B again fixes it. Same class in the
// bell loaders: a tick's loadNotifications / loadCcBell fetch that
// started BEFORE a dismiss resolves AFTER the post-dismiss reload and
// re-renders the dismissed row back into the panel (badge climbs back
// too) — the dismiss "did not take" until tapped a second time.
//
// FIX (pinned here): a generation counter. Every thread load
// (selectThread + the refreshAll re-select) bumps state.threadGen and
// drops its response when a newer load has started; every bell load
// bumps its own counter (state.notifGen / loadCcBell.gen) and drops a
// stale response the same way. The list highlight still follows the
// latest tap synchronously — only the late response is dropped.
//
// Run: node ~/workspace/standalone-build/tests/cc-second-click-test.js
// Drives the REAL page functions in a vm against stub DOM/API, with
// the API/fetch resolution order controlled by the test. No network,
// no sends, no deploys.
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const convFile = path.join(__dirname, '..', '..', 'dashboard-src', 'conversations.html');
const convRaw = fs.readFileSync(convFile, 'utf8');
const convScript = convRaw.match(/<script>([\s\S]*?)<\/script>/g)
  .map((s) => s.replace(/^<script>/, '').replace(/<\/script>$/, ''))
  .join('\n');
const indexFile = path.join(__dirname, '..', '..', 'dashboard-src', 'index.html');
const indexRaw = fs.readFileSync(indexFile, 'utf8');
const indexScript = (indexRaw.match(/<script(?![^>]*src)[\s\S]*?<\/script>/gi) || [])
  .map((s) => s.replace(/^<script[^>]*>/i, '').replace(/<\/script>$/i, ''))
  .join('\n');

let passed = 0;
let failed = 0;
function check(name, fn) {
  try {
    fn();
    passed += 1;
    console.log('  ok -', name);
  } catch (e) {
    failed += 1;
    console.error('FAIL -', name);
    console.error(e.message);
    process.exitCode = 1;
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
      failed += 1;
      console.error('FAIL -', name);
      console.error(e.message);
      process.exitCode = 1;
    }
  })());
}

function extractFn(src, name) {
  let i = src.indexOf('function ' + name + '(');
  if (i < 0) throw new Error('missing ' + name);
  if (src.slice(Math.max(0, i - 6), i) === 'async ') i -= 6; // keep `async`
  let j = src.indexOf('{', i);
  let depth = 0;
  for (let k = j; k < src.length; k++) {
    if (src[k] === '{') depth++;
    if (src[k] === '}') { depth--; if (!depth) return src.slice(i, k + 1); }
  }
  throw new Error('unbalanced ' + name);
}
function deferred() {
  let resolve; let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

// ---- the guard must exist in the shipped source (shape pin) ----
check('selectThread drops a stale thread response (generation guard)', () => {
  const start = convRaw.indexOf('async function selectThread(key, opts)');
  assert.ok(start !== -1, 'selectThread not found');
  const fn = convRaw.slice(start, convRaw.indexOf('async function sendCurrent', start));
  assert.ok(fn.includes('state.threadGen'), 'selectThread must bump/check a thread generation counter');
  assert.ok(fn.includes('if (myGen !== state.threadGen) return;'), 'a stale selectThread response must return before touching the pane');
});
check('refreshAll re-select shares the thread generation guard', () => {
  // The re-select lives in refreshOpenThread (extracted from
  // refreshAll, Dec 1, 2026 — fresh parity); refreshAll calls it.
  // The guard must exist in the re-select, and refreshAll must call
  // it — that is the shape that stops a stale re-select overwriting
  // a newer tap.
  const start = convRaw.indexOf('async function refreshOpenThread()');
  assert.ok(start !== -1, 'refreshOpenThread not found');
  const fn = convRaw.slice(start, convRaw.indexOf('async function refreshAll()', start));
  assert.ok(fn.includes('state.threadGen'), 'the re-select must share the thread generation counter');
  assert.ok(fn.includes('if (myGen !== state.threadGen) return;'), 'a stale re-select response must return before touching the pane');
  const allStart = convRaw.indexOf('async function refreshAll()');
  const allFn = convRaw.slice(allStart, convRaw.indexOf('function closeNotifPanel', allStart));
  assert.ok(allFn.includes('refreshOpenThread()'), 'refreshAll must call the guarded re-select');
});
check('loadNotifications drops a stale bell response (generation guard)', () => {
  const start = convRaw.indexOf('async function loadNotifications()');
  assert.ok(start !== -1, 'loadNotifications not found');
  const fn = convRaw.slice(start, convRaw.indexOf('async function refreshAll()', start));
  assert.ok(fn.includes('state.notifGen'), 'loadNotifications must bump/check a bell generation counter');
  assert.ok(fn.includes('if (myGen !== state.notifGen) return;'), 'a stale bell load must return before re-rendering the panel');
});
check('loadCcBell drops a stale bell response (generation guard, index.html)', () => {
  const start = indexRaw.indexOf('async function loadCcBell()');
  assert.ok(start !== -1, 'loadCcBell not found');
  const fn = indexRaw.slice(start, indexRaw.indexOf('function openCcNotifThread', start));
  assert.ok(fn.includes('loadCcBell.gen'), 'loadCcBell must bump/check its own generation counter');
  assert.ok(fn.includes('if (myGen !== loadCcBell.gen) return;'), 'a stale bell load must return before re-rendering the panel');
});

// ---- behavioral A: two overlapping row taps — latest tap wins ----
checkAsync('row tap: a slow earlier thread load must not overwrite a later tap', async () => {
  const calls = { renderThreads: 0, renderMessages: 0 };
  const pendingApi = {};
  const sandbox = {
    console,
    document: {
      getElementById() { return { dataset: {}, classList: { add() {}, remove() {}, toggle() {} }, textContent: '' }; },
    },
    state: {
      market: '',
      threads: [
        { key: '12525550101', phone: '+12525550101', name: 'Sylvia Hart', unread: 1 },
        { key: '13175550101', phone: '+13175550101', name: 'William Reed', unread: 1 },
      ],
      selectedKey: null,
      selectedThread: null,
      selectedContact: null,
      selectedDnd: null,
      openrouter: { busy: false, status: null, text: '', model: '', provider: '', offerPrice: '', offerTerms: '' },
    },
    api(path) {
      const m = /phone=([^&]*)/.exec(String(path || ''));
      const phone = m ? decodeURIComponent(m[1]) : String(path);
      const d = deferred();
      (pendingApi[phone] = pendingApi[phone] || []).push(d);
      return d.promise;
    },
    hideDispositions() {},
    renderThreads() { calls.renderThreads += 1; },
    renderThreadHead() {},
    renderMessages() { calls.renderMessages += 1; },
    renderContactPanel() {},
    scrollThreadIntoView() {},
    checkVoiceConfig() { return Promise.resolve(null); },
    handleLoadError(e) { throw e; },
  };
  vm.createContext(sandbox);
  vm.runInContext(extractFn(convScript, 'newDividerIndex') + '\n' + extractFn(convScript, 'selectThread'), sandbox, { filename: 'select-check.js' });
  const threadA = { key: '12525550101', phone: '+12525550101', messages: [{ dir: 'in', body: 'Hi, this is Sylvia' }] };
  const threadB = { key: '13175550101', phone: '+13175550101', messages: [{ dir: 'in', body: 'Hi, this is William' }] };
  // Troy taps Sylvia, then — before her thread load lands — taps
  // William. William's load resolves first, Sylvia's second.
  const pA = vm.runInContext("selectThread('12525550101', { atTop: true })", sandbox);
  await tick();
  assert.strictEqual(sandbox.state.selectedKey, '12525550101', 'first tap must highlight Sylvia immediately');
  const pB = vm.runInContext("selectThread('13175550101', { atTop: true })", sandbox);
  await tick();
  assert.strictEqual(sandbox.state.selectedKey, '13175550101', 'second tap must highlight William immediately');
  pendingApi['+13175550101'][0].resolve({ thread: threadB, contact: null, dnd: null });
  await pB;
  await tick();
  assert.strictEqual(sandbox.state.selectedThread.key, '13175550101', 'William must be open after his load lands');
  // Sylvia's slow response lands LAST. On the old code it overwrote
  // the pane with Sylvia while the list highlighted William — the
  // tap on William "did not take" until tapped a second time.
  pendingApi['+12525550101'][0].resolve({ thread: threadA, contact: null, dnd: null });
  await pA;
  await tick();
  await tick();
  assert.strictEqual(sandbox.state.selectedThread.key, '13175550101',
    'the stale Sylvia response must not overwrite William, got ' + (sandbox.state.selectedThread && sandbox.state.selectedThread.key));
  assert.strictEqual(sandbox.state.selectedKey, '13175550101', 'the list must still highlight William');
});

// ---- behavioral B: dismiss vs a tick fetch already in flight (conversations) ----
checkAsync('bell dismiss: a tick fetch started before the dismiss must not resurrect the row', async () => {
  const panel = { innerHTML: '', classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } } };
  const count = { textContent: '', classList: { add() {}, remove() {}, toggle() {} } };
  const F1 = { id: 'f1', key: '12525550101', phone: '+12525550101', name: 'Sylvia Hart', preview: 'No reply in 30 min', at: Date.now(), type: 'unanswered' };
  const F2 = { id: 'f2', key: '13175550101', phone: '+13175550101', name: 'William Reed', preview: 'No reply in 45 min', at: Date.now(), type: 'unanswered' };
  const stale = { flags: [F1, F2], resolvedFlags: [], openCount: 2 };
  const fresh = { flags: [F2], resolvedFlags: [], openCount: 1 };
  const tickFetch = deferred();
  let calls = 0;
  const sandbox = {
    console,
    document: {
      getElementById(id) {
        if (id === 'notifPanel') return panel;
        if (id === 'notifCount') return count;
        return { textContent: '', classList: { add() {}, remove() {}, toggle() {} } };
      },
    },
    state: { flags: [], resolvedFlags: [] },
    api() {
      calls += 1;
      if (calls === 1) return tickFetch.promise; // the 30s tick's fetch, already in flight
      return Promise.resolve(fresh); // the post-dismiss reload
    },
  };
  vm.createContext(sandbox);
  vm.runInContext(
    extractFn(convScript, 'esc') + '\n' + extractFn(convScript, 'fmtTime') + '\n' + extractFn(convScript, 'fmtPhone') + '\n' +
    extractFn(convScript, 'renderNotifPanel') + '\n' + extractFn(convScript, 'loadNotifications'),
    sandbox, { filename: 'notif-stale-check.js' });
  // The tick's load starts first; the dismiss reload starts second
  // and lands first (F1 gone, badge 1).
  const pTick = vm.runInContext('loadNotifications()', sandbox);
  await tick();
  await vm.runInContext('loadNotifications()', sandbox);
  await tick();
  assert.strictEqual(sandbox.state.flags.length, 1, 'post-dismiss reload must leave 1 flag');
  assert.ok(!panel.innerHTML.includes('Sylvia Hart'), 'dismissed row must be gone from the panel');
  assert.strictEqual(count.textContent, '1', 'badge must read 1 after the dismiss, got ' + count.textContent);
  // Now the tick's stale fetch resolves — it fetched BEFORE the
  // dismiss, so its payload still carries F1. It must not resurrect her.
  tickFetch.resolve(stale);
  await pTick;
  await tick();
  await tick();
  assert.strictEqual(sandbox.state.flags.length, 1, 'stale tick must not bring the dismissed flag back, got ' + sandbox.state.flags.length);
  assert.ok(!panel.innerHTML.includes('Sylvia Hart'), 'dismissed row must stay gone after the stale tick lands');
  assert.strictEqual(count.textContent, '1', 'badge must stay 1 after the stale tick lands, got ' + count.textContent);
});

// ---- behavioral C: same stale-tick resurrection on the dashboard bell (index) ----
checkAsync('dashboard bell dismiss: a tick fetch started before the dismiss must not resurrect the row', async () => {
  const panel = { innerHTML: '' };
  const count = { textContent: '', style: {} };
  const btn = {};
  const F1 = { id: 'f1', key: '12525550101', phone: '+12525550101', name: 'Sylvia Hart', preview: 'No reply in 30 min', at: Date.now(), type: 'unanswered' };
  const F2 = { id: 'f2', key: '13175550101', phone: '+13175550101', name: 'William Reed', preview: 'No reply in 45 min', at: Date.now(), type: 'unanswered' };
  const stale = { flags: [F1, F2], resolvedFlags: [], openCount: 2 };
  const fresh = { flags: [F2], resolvedFlags: [], openCount: 1 };
  const tickFetch = deferred();
  let calls = 0;
  const sandbox = {
    console,
    document: {
      getElementById(id) {
        if (id === 'ccNotifPanel') return panel;
        if (id === 'ccNotifCount') return count;
        if (id === 'ccNotifBtn') return btn;
        return null;
      },
    },
    fetch() {
      calls += 1;
      if (calls === 1) return tickFetch.promise; // the 60s tick's fetch, already in flight
      return Promise.resolve({ ok: true, status: 200, json: async () => fresh });
    },
  };
  vm.createContext(sandbox);
  vm.runInContext(
    'var ccNotifFlags = [];\nvar ccNotifResolvedFlags = [];\n' +
    extractFn(indexScript, 'esc') + '\n' + extractFn(indexScript, 'ccNotifTime') + '\n' +
    // Dec 1, 2026 — renderCcNotifPanel now calls ccNotifDirLabel (added
    // by the Conversations parity pass); the vm sandbox must define it
    // or render throws inside loadCcBell's try and the catch zeroes
    // the flags (the pre-existing failure: 0 flags after dismiss).
    extractFn(indexScript, 'ccNotifDir') + '\n' + extractFn(indexScript, 'ccNotifDirLabel') + '\n' +
    extractFn(indexScript, 'renderCcNotifPanel') + '\n' + extractFn(indexScript, 'loadCcBell'),
    sandbox, { filename: 'ccbell-stale-check.js' });
  const pTick = vm.runInContext('loadCcBell()', sandbox);
  await tick();
  await vm.runInContext('loadCcBell()', sandbox);
  await tick();
  assert.strictEqual(sandbox.ccNotifFlags.length, 1, 'post-dismiss reload must leave 1 flag');
  assert.ok(!panel.innerHTML.includes('Sylvia Hart'), 'dismissed row must be gone from the dashboard panel');
  assert.strictEqual(count.textContent, '1', 'dashboard badge must read 1 after the dismiss, got ' + count.textContent);
  tickFetch.resolve({ ok: true, status: 200, json: async () => stale });
  await pTick;
  await tick();
  await tick();
  assert.strictEqual(sandbox.ccNotifFlags.length, 1, 'stale tick must not bring the dismissed flag back, got ' + sandbox.ccNotifFlags.length);
  assert.ok(!panel.innerHTML.includes('Sylvia Hart'), 'dismissed row must stay gone after the stale tick lands');
  assert.strictEqual(count.textContent, '1', 'dashboard badge must stay 1 after the stale tick lands, got ' + count.textContent);
});

Promise.all(pending).then(() => {
  console.log(`\ncc-second-click-test: ${passed} passed, ${failed} failed`);
  if (failed) process.exitCode = 1;
});
