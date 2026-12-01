// Targeted functional check for the Nov 27 notif-row tap fix.
// Extracts renderNotifPanel + openNotifThread + the notifPanel click
// handler from the real conversations.html and drives them against
// stub DOM/API, proving: rows carry key+phone; a row tap opens the
// thread; an X tap dismisses instead; an empty thread falls through
// to dialer.html.
'use strict';
const fs = require('fs');
const path = require('path');
const assert = require('assert');

const html = fs.readFileSync(
  '/home/hatch/workspace/dashboard-src/conversations.html', 'utf8');
const script = html.match(/<script>([\s\S]*?)<\/script>/g)
  .map((s) => s.replace(/^<script>/, '').replace(/<\/script>$/, ''))
  .join('\n');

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

// --- stubs ---
const calls = { selectThread: [], dismiss: [], toast: [], href: null };
const panelHidden = new Set(['hidden']);
const panel = {
  innerHTML: '',
  classList: {
    add(c) { panelHidden.add(c); },
    remove(c) { panelHidden.delete(c); },
    toggle(c) { if (panelHidden.has(c)) panelHidden.delete(c); else panelHidden.add(c); },
    contains(c) { return panelHidden.has(c); },
  },
  _handlers: {},
  addEventListener(type, fn) { (this._handlers[type] = this._handlers[type] || []).push(fn); },
};
const docHandlers = {};
// Minimal element for a rendered row: supports closest() + getAttribute().
function rowEl(attrs) {
  return {
    _attrs: attrs,
    getAttribute(n) { return this._attrs[n] || ''; },
    closest(sel) {
      if (sel === '.notif-item') return this;
      if (sel === '[data-dismiss]') return this._attrs['data-dismiss'] ? this : null;
      return null;
    },
  };
}
const listeners = {};
const sandbox = {
  document: {
    getElementById(id) {
      if (id === 'notifPanel') return panel;
      return { classList: { add() {}, remove() {}, toggle() {} }, addEventListener() {}, textContent: '' };
    },
    addEventListener(type, fn) { (docHandlers[type] = docHandlers[type] || []).push(fn); },
  },
  window: { location: {} },
  state: { flags: [], resolvedFlags: [], selectedThread: null },
  esc(s) { return String(s == null ? '' : s); },
  fmtTime() { return '12:07 AM'; },
  fmtPhone(p) { return p; },
  api: async () => { calls.dismiss.push(1); return { ok: true }; },
  loadNotifications: async () => {},
  selectThread: async (key) => {
    calls.selectThread.push(key);
    // (555) 010-0000 has no message thread; Paula's number does.
    // Keys arrive as phones now (openNotifThread prefers the phone),
    // so compare on the last 10 digits (the phone carries a +1).
    const digits = String(key).replace(/\D/g, '').slice(-10);
    sandbox.state.selectedThread = digits === '5550100000'
      ? { messages: [] }
      : { messages: [{ body: 'hi' }] };
  },
  handleLoadError(e) { throw e; },
  toast(m) { calls.toast.push(m); },
  console,
};
sandbox.window.location = {};
Object.defineProperty(sandbox.window, 'location', {
  get() { return { set href(v) { calls.href = v; } }; },
});
// window.location.href assignment target: emulate via a plain object.
sandbox.window = { location: {} };
Object.defineProperty(sandbox.window.location, 'href', {
  set(v) { calls.href = v; }, get() { return calls.href; },
});

const vm = require('vm');
vm.createContext(sandbox);
vm.runInContext(
  extractFn(script, 'notifDir') + '\n' +
  extractFn(script, 'notifWhen') + '\n' +
  extractFn(script, 'notifDirLabel') + '\n' +
  extractFn(script, 'renderNotifPanel') + '\n' +
  extractFn(script, 'openNotifThread'),
  sandbox, { filename: 'notif-fix-check.js' });
vm.runInContext(
  extractFn(script, 'closeNotifPanel') + '\n' +
  extractFn(script, 'wireNotifPanelClose'),
  sandbox, { filename: 'notif-close-check.js' });
// init() calls wireNotifPanelClose() next to the bell toggle.
vm.runInContext('wireNotifPanelClose();', sandbox);

// Render three flags: a stuck-call flag (Paula, has thread), a
// call-only flag (555 test number, empty thread), and a stuck-call
// flag whose key is a callControlId (the Nov 27 production shape —
// the tap must open by phone, never by that key).
sandbox.state.flags = [
  { id: 'f1', key: '12034196726', phone: '+12034196726', name: '(203) 419-6726',
    preview: 'Call stuck unbridged 25715s — last event: call.hangup; agent answered: no; seller human: no',
    flaggedAt: Date.now(), type: 'stuck-call' },
  { id: 'f2', key: '5550100000', phone: '+15550100000', name: '(555) 010-0000',
    preview: 'Missed call', flaggedAt: Date.now(), type: 'stuck-call' },
  { id: 'f3', key: 'v2:cc-9f3a1b', phone: '+12034196726', name: '(203) 419-6726',
    preview: 'Call stuck unbridged 25715s — last event: call.hangup', flaggedAt: Date.now(), type: 'stuck-call' },
  // Engine-stall flag (Nov 27): market-level, no conversation — the
  // row must carry its type + preview so the tap shows the stall
  // instead of opening a thread. Dec 1, 2026: plain-words name +
  // preview (no internal terms).
  { id: 'f4', key: 'engine-stall:carolina', phone: '', name: 'Carolina sends stalled',
    preview: 'Carolina: no message in 45 minutes, 4 waiting', flaggedAt: Date.now(), type: 'engine-stall' },
];
vm.runInContext('renderNotifPanel();', sandbox);
assert.ok(panel.innerHTML.includes('data-notif-key="12034196726"'), 'row 1 must carry thread key');
assert.ok(panel.innerHTML.includes('data-notif-phone="+12034196726"'), 'row 1 must carry phone');
assert.ok(panel.innerHTML.includes('data-notif-key="5550100000"'), 'row 2 must carry thread key');
assert.ok(panel.innerHTML.includes('data-notif-key="v2:cc-9f3a1b"'), 'row 3 must carry its callControlId key');
assert.ok(panel.innerHTML.includes('data-notif-phone="+12034196726"'), 'row 3 must carry the phone to open by');
assert.ok(panel.innerHTML.includes('class="notif-item"'), 'rows must be .notif-item');
assert.ok(panel.innerHTML.includes('data-dismiss="f1"'), 'X button must keep dismiss id');
assert.ok(panel.innerHTML.includes('data-notif-type="engine-stall"'), 'stall row must carry its type');
assert.ok(panel.innerHTML.includes('data-notif-preview="Carolina: no message in 45 minutes, 4 waiting"'), 'stall row must carry its preview for the tap toast');
// Dec 1, 2026 (Conversations parity): every row renders its time
// (flaggedAt, stubbed fmtTime) and its direction badge — the three
// stuck-call rows say Call, the market-level stall row says none.
assert.strictEqual((panel.innerHTML.match(/12:07 AM/g) || []).length, 4, 'every row must render a time');
assert.strictEqual((panel.innerHTML.match(/>Call</g) || []).length, 3, 'stuck-call rows must carry the Call badge');
assert.ok(!panel.innerHTML.includes('Inbound'), 'no row here is an inbound text');

// Resolved section (Nov 28, 2026): resolved flags render below the open
// list, muted — the main list still holds exactly the open flags, so
// its row count equals the bell badge (openCount).
sandbox.state.resolvedFlags = [
  { id: 'r1', key: '12034196726', phone: '+12034196726', name: '(203) 419-6726',
    preview: 'Stuck call — now bridged', flaggedAt: Date.now(), type: 'stuck-call' },
];
vm.runInContext('renderNotifPanel();', sandbox);
assert.ok(panel.innerHTML.includes('data-notif-close'), 'panel must carry its own close button');
assert.ok(panel.innerHTML.includes('Alerts'), 'panel must carry the Alerts header');
assert.ok(panel.innerHTML.includes('Resolved'), 'resolved flags must render a Resolved section');
assert.ok(panel.innerHTML.includes('class="notif-item resolved"'), 'resolved rows must be muted');
const mainPart = panel.innerHTML.split('Resolved')[0];
assert.strictEqual((mainPart.match(/class="notif-item"/g) || []).length, sandbox.state.flags.length, 'main list must hold exactly the open flags');
assert.strictEqual((panel.innerHTML.match(/class="notif-item/g) || []).length,
  sandbox.state.flags.length + sandbox.state.resolvedFlags.length, 'total rows must be open + resolved');
// Leave the panel in its original (open-only) state for the tap tests.
sandbox.state.resolvedFlags = [];
vm.runInContext('renderNotifPanel();', sandbox);

// Pull the panel click-handler registration out of init() and run it
// (brace-matched: the first '});' sits inside the dismiss branch).
const hStart = script.indexOf("document.getElementById('notifPanel').addEventListener('click'");
if (hStart < 0) throw new Error('panel click handler not found');
let hDepth = 0, hEnd = -1;
const hParen = script.indexOf("('click'", hStart);
for (let k = script.indexOf('(', hParen); k < script.length; k++) {
  if (script[k] === '(' || script[k] === '{') hDepth++;
  if (script[k] === ')' || script[k] === '}') {
    hDepth--;
    if (!hDepth) { hEnd = k + 1; break; }
  }
}
if (hEnd < 0) throw new Error('unbalanced panel click handler');
vm.runInContext(script.slice(hStart, hEnd) + ';', sandbox, { filename: 'handler-check.js' });
const click = panel._handlers.click[0];
const fakeEvent = (target) => ({ target });

(async () => {
  const flush = () => new Promise((r) => setTimeout(r, 10));
  // Tap on Paula's row body (not the X) -> opens her thread BY PHONE
  // (openNotifThread prefers the phone: the flag key may be a
  // callControlId, which the thread API rejects).
  await click(fakeEvent(rowEl({ 'data-notif-key': '12034196726', 'data-notif-phone': '+12034196726' })));
  await flush();
  assert.deepStrictEqual(calls.selectThread, ['+12034196726'], 'row tap must selectThread the flag phone');
  assert.strictEqual(calls.href, null, 'thread with messages must NOT bounce to dialer');

  // Tap on the 555 row -> opens thread, empty -> falls through to Dialer recents.
  await click(fakeEvent(rowEl({ 'data-notif-key': '5550100000', 'data-notif-phone': '+15550100000' })));
  await flush();
  assert.deepStrictEqual(calls.selectThread, ['+12034196726', '+15550100000'], 'second row tap must selectThread its phone');
  assert.strictEqual(calls.href, 'dialer.html', 'empty thread must fall through to dialer.html');
  assert.ok(calls.toast.some((t) => /Dialer recents/.test(t)), 'must toast the recents fallback');

  // Tap on the callControlId-keyed row -> opens Paula's thread by
  // phone (the Nov 27 dead tap: selectThread(callControlId) threw in
  // phoneKey). Must NOT pass the callControlId through.
  await click(fakeEvent(rowEl({ 'data-notif-key': 'v2:cc-9f3a1b', 'data-notif-phone': '+12034196726' })));
  await flush();
  assert.deepStrictEqual(
    calls.selectThread,
    ['+12034196726', '+15550100000', '+12034196726'],
    'callControlId-keyed row tap must selectThread the phone, never the callControlId'
  );
  assert.ok(!calls.selectThread.some((k) => /v2:/.test(k)), 'no callControlId ever reaches selectThread');

  // Tap on the X -> dismisses, does NOT open a thread.
  const before = calls.selectThread.length;
  await click(fakeEvent(rowEl({ 'data-notif-key': '12034196726', 'data-dismiss': 'f1' })));
  await flush();
  assert.strictEqual(calls.selectThread.length, before, 'X tap must not open a thread');
  assert.strictEqual(calls.dismiss.length, 1, 'X tap must call notification-dismiss');

  // Tap on the engine-stall row -> shows the stall preview as a
  // toast, does NOT open a thread (there is no conversation).
  await click(fakeEvent(rowEl({
    'data-notif-key': 'engine-stall:carolina',
    'data-notif-phone': '',
    'data-notif-type': 'engine-stall',
    'data-notif-preview': 'Carolina: no send in 45 min, 4 queued',
  })));
  await flush();
  assert.strictEqual(calls.selectThread.length, before, 'stall-row tap must not open a thread');
  assert.ok(
    calls.toast.some((t) => /no send in 45 min, 4 queued/.test(t)),
    'stall-row tap must toast the stall preview'
  );
  assert.ok(!calls.selectThread.some((k) => /engine-stall/.test(k)), 'no stall key ever reaches selectThread');

  // ---- panel close paths (Nov 28, 2026 — defect 5d) ----
  // The header close button: hides the panel, opens nothing, dismisses nothing.
  function closeBtnEl() {
    return {
      getAttribute() { return ''; },
      closest(sel) { return sel === '[data-notif-close]' ? this : null; },
    };
  }
  panelHidden.delete('hidden'); // panel open
  const selBeforeClose = calls.selectThread.length;
  const disBeforeClose = calls.dismiss.length;
  await click(fakeEvent(closeBtnEl()));
  await flush();
  assert.ok(panelHidden.has('hidden'), 'close-button tap must hide the panel');
  assert.strictEqual(calls.selectThread.length, selBeforeClose, 'close-button tap must not open a thread');
  assert.strictEqual(calls.dismiss.length, disBeforeClose, 'close-button tap must not dismiss a flag');

  // ---- L5 round 3 (Nov 28, 2026): header "Alerts" TEXT tap closes ----
  // The old markup put data-notif-close only on the ✕ button, so the
  // "Alerts" text had no close path at all (the panel click handler
  // only closed on [data-notif-close], and the outside-click handler
  // ignores taps inside the panel). Live-verified FAIL on the
  // Conversations bell in PR #124 (10:55–11:16 PM Nov 28).
  function headEl() {
    return {
      getAttribute() { return ''; },
      closest(sel) { return sel === '[data-notif-close]' ? this : null; },
    };
  }
  assert.ok(/<div class="notif-head"[^>]*data-notif-close="1"/.test(panel.innerHTML),
    'rendered header row must carry data-notif-close="1" (old code: only the ✕ had it)');
  panelHidden.delete('hidden'); // panel open
  const selBeforeHead = calls.selectThread.length;
  const disBeforeHead = calls.dismiss.length;
  await click(fakeEvent(headEl()));
  await flush();
  assert.ok(panelHidden.has('hidden'), 'header-text tap must hide the panel');
  assert.strictEqual(calls.selectThread.length, selBeforeHead, 'header tap must not open a thread');
  assert.strictEqual(calls.dismiss.length, disBeforeHead, 'header tap must not dismiss a flag');

  // After a header-close, reopening shows the rows again (round-2
  // pin: rows stay visible after close/reopen/reload).
  panelHidden.delete('hidden'); // bell toggle reopens
  assert.ok(panel.innerHTML.includes('(203) 419-6726'), 'rows must survive close/reopen');
  vm.runInContext('renderNotifPanel();', sandbox); // reload re-render
  assert.ok(panel.innerHTML.includes('(203) 419-6726'), 'rows must survive a re-render after header-close');
  assert.ok(panel.innerHTML.includes('Carolina'), 'stall row must survive a re-render after header-close');

  // Header tap while the panel is already closed must not open it
  // (close-only: the header is only reachable while the panel is open).
  panelHidden.add('hidden');
  await click(fakeEvent(headEl()));
  await flush();
  assert.ok(panelHidden.has('hidden'), 'header tap on a closed panel must not open it');

  // Outside click closes; clicks inside the panel or on the bell do not.
  // Escape closes; other keys do not. (Real wireNotifPanelClose handlers,
  // executed against the stub document.)
  const docClick = docHandlers.click[0];
  const docKey = docHandlers.keydown[0];
  assert.ok(docClick && docKey, 'wireNotifPanelClose must register document click + keydown handlers');
  const outsideEl = { closest() { return null; } };
  const insideEl = { closest(sel) { return sel === '#notifPanel' ? this : null; } };
  const bellEl = { closest(sel) { return sel === '#notifBtn' ? this : null; } };
  panelHidden.delete('hidden');
  docClick({ target: outsideEl });
  assert.ok(panelHidden.has('hidden'), 'outside click must close the panel');
  panelHidden.delete('hidden');
  docClick({ target: insideEl });
  assert.ok(!panelHidden.has('hidden'), 'click inside the panel must not close it');
  docClick({ target: bellEl });
  assert.ok(!panelHidden.has('hidden'), 'bell click must not be re-closed by the document handler');
  docKey({ key: 'Escape' });
  assert.ok(panelHidden.has('hidden'), 'Escape must close the panel');
  panelHidden.delete('hidden');
  docKey({ key: 'Enter' });
  assert.ok(!panelHidden.has('hidden'), 'non-Escape keys must not close the panel');

  console.log('notif-row tap fix: all checks passed');
})().catch((e) => { console.error(e); process.exit(1); });
