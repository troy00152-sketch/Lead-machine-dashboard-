// Tests for the Dashboard bell L5 fix + Dashboard AI model label
// (Nov 28, 2026 — PR #123 verification failures, fix round 2).
// L5 root cause (both in index.html only; conversations.html has
// neither defect): (1) index.html had NO `.hidden` CSS rule, so the
// bell toggle / panel ✕ / Escape / outside-click all "closed" the
// panel by adding a class that hid nothing; (2) #ccNotifPanel sits
// inside .topbar, which had `overflow:hidden`, so every row below
// the header was clipped off — header-only, rows in the DOM but
// invisible, and no close path could hide the header.
// Model label: dashboard-ai returns { reply, model } and ai-assistant.js
// renders "· <model>" natively (see cc-ai-model-label-test.js). index.html
// must NOT also bridge it — this file pins the bridge stays deleted.
// Run: node ~/workspace/standalone-build/tests/cc-dashboard-bell-test.js
// Static checks on index.html + execution of the real page functions
// in a vm against stub DOM/fetch. No network, no sends, no deploys.
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const file = path.join(__dirname, '..', '..', 'dashboard-src', 'index.html');
const raw = fs.readFileSync(file, 'utf8');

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
const style = (raw.match(/<style[\s\S]*?<\/style>/gi) || []).join('\n');

function extractFn(src, name) {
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

// ---- minimal fake DOM ----
class El {
  constructor(id) {
    this.id = id || '';
    this._cls = new Set();
    this.attrs = {};
    this.listeners = {};
    this.children = [];
    this.parent = null;
    this._innerHTML = '';
    this.textContent = '';
    this.style = {};
    this._bubbles = null; // for #aiMsgs stub: querySelectorAll returns these
  }
  get classList() {
    const s = this._cls;
    return {
      add: (c) => { s.add(c); },
      remove: (c) => { s.delete(c); },
      toggle: (c) => { if (s.has(c)) s.delete(c); else s.add(c); return s.has(c); },
      contains: (c) => s.has(c),
    };
  }
  set className(v) { this._cls = new Set(String(v || '').split(/\s+/).filter(Boolean)); }
  get className() { return [...this._cls].join(' '); }
  set innerHTML(v) { this._innerHTML = String(v); }
  get innerHTML() { return this._innerHTML; }
  addEventListener(t, f) { (this.listeners[t] = this.listeners[t] || []).push(f); }
  dispatch(t, ev) { (this.listeners[t] || []).forEach((f) => f(ev || {})); }
  getAttribute(n) { return this.attrs[n] == null ? '' : String(this.attrs[n]); }
  setAttribute(n, v) { this.attrs[n] = String(v); }
  appendChild(c) { this.children.push(c); c.parent = this; return c; }
  querySelector(sel) {
    if (sel === '.ai-model' || sel === '[data-ai-model]') {
      return this.children.find((c) => c._cls.has('ai-model')) || null;
    }
    return null;
  }
  querySelectorAll() { return this._bubbles || []; }
  closest(sel) {
    let el = this;
    while (el) {
      if (sel.startsWith('#')) { if (el.id === sel.slice(1)) return el; }
      else if (sel.startsWith('.')) {
        const cls = sel.split(':')[0].slice(1).split('.')[0];
        if (el._cls && el._cls.has(cls)) return el;
      } else if (sel.startsWith('[')) {
        const attr = sel.replace(/[\[\]]/g, '').split('=')[0];
        if (el.attrs && attr in el.attrs) return el;
      }
      el = el.parent;
    }
    return null;
  }
}

function makeStore() {
  const data = {};
  return {
    _data: data,
    getItem: (k) => (k in data ? data[k] : null),
    setItem: (k, v) => { data[k] = String(v); },
    removeItem: (k) => { delete data[k]; },
  };
}

// ---- L5 (1): the `.hidden` rule exists (it was entirely absent) ----
check('.hidden{display:none} rule exists in index.html CSS', () => {
  assert.ok(/\.hidden\s*\{\s*display\s*:\s*none\s*(?:!important\s*)?;?\s*\}/.test(style),
    'no .hidden{display:none} rule — bell toggle/Escape/✕ would be no-ops again');
});

// ---- L5 (2): the panel is no longer clipped by .topbar ----
check('.topbar no longer clips the bell panel (overflow:visible)', () => {
  const rules = raw.match(/\.topbar\{[^}]*\}/g) || [];
  assert.ok(rules.length > 0, 'no .topbar rule found');
  assert.ok(rules.every((r) => !/overflow\s*:\s*hidden/.test(r)), '.topbar still overflow:hidden somewhere — panel rows would clip to header-only');
  assert.ok(rules.some((r) => /overflow\s*:\s*visible/.test(r)), 'main .topbar rule should be overflow:visible');
});
check('#ccNotifPanel keeps its Conversations-matching geometry', () => {
  const m = raw.match(/#ccNotifPanel\{[^}]*\}/);
  assert.ok(m, 'no #ccNotifPanel rule');
  assert.ok(/position\s*:\s*absolute/.test(m[0]), 'panel must stay absolutely positioned');
  assert.ok(/top\s*:\s*52px/.test(m[0]) && /right\s*:\s*16px/.test(m[0]), 'panel geometry changed');
});

// ---- shared vm context: real bell functions ----
function bellContext(fetchImpl) {
  const panel = new El('ccNotifPanel');
  panel._cls.add('hidden');
  const btn = new El('ccNotifBtn');
  const count = new El('ccNotifCount');
  const pushEl = new El('ccPushHealth');
  const toasts = [];
  const docListeners = {};
  const documentStub = {
    body: new El('body'),
    readyState: 'complete',
    getElementById: (id) => ({ ccNotifPanel: panel, ccNotifBtn: btn, ccNotifCount: count, ccPushHealth: pushEl }[id] || null),
    addEventListener: (t, f) => { (docListeners[t] = docListeners[t] || []).push(f); },
    createElement: (tag) => new El(''),
    querySelectorAll: () => [],
  };
  const sandbox = {
    console,
    document: documentStub,
    window: { location: {} },
    localStorage: makeStore(),
    fetch: fetchImpl,
    setInterval: () => 0,
    setTimeout: (f) => { f(); return 0; },
    MutationObserver: class { constructor(cb) { this.cb = cb; } observe() {} disconnect() {} },
    toast: (m) => { toasts.push(String(m)); },
  };
  sandbox.window.fetch = fetchImpl;
  vm.createContext(sandbox);
  const src = [
    'var ccNotifFlags = [];',
    'var ccNotifResolvedFlags = [];',
    extractFn(script, 'esc'),
    extractFn(script, 'ccNotifTime'),
    extractFn(script, 'ccNotifDir'),
    extractFn(script, 'ccNotifDirLabel'),
    extractFn(script, 'renderCcNotifPanel'),
    extractFn(script, 'closeCcNotifPanel'),
    extractFn(script, 'loadCcBell'),
    extractFn(script, 'openCcNotifThread'),
  ].join('\n');
  vm.runInContext(src, sandbox);
  return { sandbox, panel, btn, count, toasts, docListeners, documentStub };
}

const FLAGS3 = {
  flags: [
    { id: 'f1', key: 'k1', phone: '+12525550101', type: 'unanswered', name: 'Seller One', preview: 'No reply in 30 min', at: Date.now() },
    { id: 'f2', key: 'k2', phone: '+12525550102', type: 'unanswered', name: 'Seller Two', preview: 'No reply in 45 min', at: Date.now() },
    { id: 'f3', key: 'k3', phone: '', type: 'engine-stall', name: 'Carolina', preview: 'Engine stalled', at: Date.now() },
  ],
  resolvedFlags: [
    { id: 'r1', key: 'k9', phone: '+12525550999', type: 'unanswered', name: 'Resolved Seller', preview: 'Answered', at: Date.now() },
  ],
  openCount: 3,
};
function fetchOk(data) {
  return async () => ({ ok: true, status: 200, json: async () => JSON.parse(JSON.stringify(data)) });
}

// ---- bell render: rows visible, badge = open rows, render twice (L5) ----
checkAsync('loadCcBell: badge = open-row count, rows render (first view)', async () => {
  const ctx = bellContext(fetchOk(FLAGS3));
  await vm.runInContext('loadCcBell()', ctx.sandbox);
  assert.strictEqual(ctx.count.textContent, '3', 'badge must be the number 3, not a dot');
  assert.ok(ctx.panel.innerHTML.includes('Seller One'), 'row 1 missing from panel HTML');
  assert.ok(ctx.panel.innerHTML.includes('Seller Two'), 'row 2 missing from panel HTML');
  assert.ok(ctx.panel.innerHTML.includes('Carolina'), 'engine-stall row missing');
  assert.ok(ctx.panel.innerHTML.includes('Alerts'), 'panel header missing');
  assert.ok(ctx.panel.innerHTML.includes('Resolved'), 'resolved section missing');
  const mainRows = (ctx.panel.innerHTML.match(/class="ccn-item"/g) || []).length;
  assert.strictEqual(mainRows, 3, 'main-list rows must equal badge (3); resolved rows carry class "ccn-item resolved"');
});

// Dec 1, 2026 (Conversations parity): watchdog flags carry
// flaggedAt, not at — rows rendered from flaggedAt-only flags
// used to show NO time at all. A row with dir 'in' shows the
// Inbound badge; a market-level stall row shows no direction.
const FLAGS_PARITY = {
  flags: [
    { id: 'p1', key: '12529026520', phone: '+12529026520', name: 'Gary Arnold', preview: 'Analytical thinking about selling', flaggedAt: Date.UTC(2026, 11, 1, 16, 20, 0), status: 'open', dir: 'in' },
    { id: 'p2', key: 'engine-stall:carolina', phone: '', type: 'engine-stall', name: 'Carolina sends stalled', preview: 'Carolina: no message in 20 minutes, 784 waiting', flaggedAt: Date.UTC(2026, 11, 1, 16, 20, 0), status: 'open' },
  ],
  resolvedFlags: [],
  openCount: 2,
};
checkAsync('loadCcBell: flaggedAt-only flags render a time + Inbound badge; stall rows render no direction', async () => {
  const ctx = bellContext(fetchOk(FLAGS_PARITY));
  await vm.runInContext('loadCcBell()', ctx.sandbox);
  assert.strictEqual(ctx.count.textContent, '2');
  const html = ctx.panel.innerHTML;
  assert.ok(html.includes('Gary Arnold'), 'name missing');
  assert.ok(html.includes('Inbound'), 'Inbound badge missing for the unreplied row');
  assert.ok(html.includes('Dec 1'), 'flaggedAt time missing — rows must show when the alert fired');
  assert.ok(html.includes('Carolina sends stalled'), 'stall name missing');
  assert.strictEqual((html.match(/Inbound/g) || []).length, 1, 'stall rows must not carry a direction badge');
});

checkAsync('L5 exact failure: re-render after close shows rows again (render twice)', async () => {
  const ctx = bellContext(fetchOk(FLAGS3));
  await vm.runInContext('loadCcBell()', ctx.sandbox);
  const firstHtml = ctx.panel.innerHTML;
  assert.ok(firstHtml.includes('Seller One'), 'first render lost rows');
  // Close via the real close function, then the 60s tick re-renders.
  vm.runInContext('closeCcNotifPanel()', ctx.sandbox);
  assert.ok(ctx.panel.classList.contains('hidden'), 'closeCcNotifPanel must add .hidden (needs the CSS rule to hide)');
  await vm.runInContext('loadCcBell()', ctx.sandbox);
  assert.ok(ctx.panel.innerHTML.includes('Seller One'), 'second render lost rows (the L5 collapse)');
  assert.ok(ctx.panel.innerHTML.includes('Seller Two'), 'second render lost row 2');
  // Reopen: toggle the hidden class off and rows are still there.
  ctx.panel.classList.remove('hidden');
  assert.ok(!ctx.panel.classList.contains('hidden'), 'panel must reopen');
  assert.ok(ctx.panel.innerHTML.includes('Seller One'), 'rows gone after reopen');
});

checkAsync('loadCcBell failure: badge reads 0 (a number), never a stale number or bare dot', async () => {
  const ctx = bellContext(async () => ({ ok: false, status: 500, json: async () => ({}) }));
  await vm.runInContext('loadCcBell()', ctx.sandbox);
  assert.strictEqual(ctx.count.textContent, '0', 'failed fetch must show 0');
  assert.ok(ctx.panel.innerHTML.includes('No open alerts'), 'failed fetch must render the empty state');
});

checkAsync('badge decrements after a dismiss + reload (3 -> 2)', async () => {
  let data = JSON.parse(JSON.stringify(FLAGS3));
  const ctx = bellContext(fetchOk(data));
  await vm.runInContext('loadCcBell()', ctx.sandbox);
  assert.strictEqual(ctx.count.textContent, '3');
  data = { flags: FLAGS3.flags.slice(0, 2), resolvedFlags: FLAGS3.resolvedFlags, openCount: 2 };
  ctx.sandbox.fetch = fetchOk(data);
  ctx.sandbox.window.fetch = ctx.sandbox.fetch;
  await vm.runInContext('loadCcBell()', ctx.sandbox);
  assert.strictEqual(ctx.count.textContent, '2', 'badge must follow the open-row count down after dismiss');
  assert.ok(!ctx.panel.innerHTML.includes('Carolina'), 'dismissed row must be gone');
});

// ---- bell wiring: toggle / Escape / outside-click / header ✕ / row tap ----
function wiringContext() {
  const ctx = bellContext(fetchOk(FLAGS3));
  const { sandbox, panel, btn, documentStub } = ctx;
  // Extract the real wiring block from the DOMContentLoaded handler:
  // from the bell comment through the close of the panel click
  // handler (stop before the DOMContentLoaded closer).
  const start = script.indexOf('// Bell opens the alerts panel IN PLACE');
  assert.ok(start > 0, 'bell wiring block not found in index.html');
  const anchor = script.indexOf('openCcNotifThread(item);', start);
  assert.ok(anchor > start, 'panel click handler not found');
  const handlerEnd = script.indexOf('\n  });', anchor);
  assert.ok(handlerEnd > anchor, 'panel click handler close not found');
  const block = script.slice(start, handlerEnd + '\n  });'.length);
  // The block calls loadCcBell at wiring time only via the dismiss path;
  // run it with the real functions already in the context.
  vm.runInContext(block, sandbox);
  return { ...ctx, panel, btn, documentStub };
}
function fireDoc(ctx, type, ev) {
  (ctx.docListeners[type] || []).forEach((f) => f(ev));
}

checkAsync('bell toggles open then closed', async () => {
  const ctx = wiringContext();
  await vm.runInContext('loadCcBell()', ctx.sandbox);
  assert.ok(ctx.panel.classList.contains('hidden'), 'panel starts hidden');
  ctx.btn.dispatch('click', { target: ctx.btn });
  assert.ok(!ctx.panel.classList.contains('hidden'), 'bell click must open the panel');
  // The document-level outside-click handler must ignore clicks on the
  // bell itself (it would otherwise close the panel the toggle opened).
  fireDoc(ctx, 'click', { target: ctx.btn });
  assert.ok(!ctx.panel.classList.contains('hidden'), 'a document click on the bell must not close the panel');
  ctx.btn.dispatch('click', { target: ctx.btn });
  assert.ok(ctx.panel.classList.contains('hidden'), 'bell click again must close the panel');
});

checkAsync('Escape closes the panel', async () => {
  const ctx = wiringContext();
  await vm.runInContext('loadCcBell()', ctx.sandbox);
  ctx.btn.dispatch('click', { target: ctx.btn });
  assert.ok(!ctx.panel.classList.contains('hidden'), 'panel must be open before Escape');
  fireDoc(ctx, 'keydown', { key: 'Escape' });
  assert.ok(ctx.panel.classList.contains('hidden'), 'Escape must close the panel');
});

checkAsync('click outside the panel closes it; click inside does not', async () => {
  const ctx = wiringContext();
  await vm.runInContext('loadCcBell()', ctx.sandbox);
  ctx.btn.dispatch('click', { target: ctx.btn });
  const outside = new El('content');
  fireDoc(ctx, 'click', { target: outside });
  assert.ok(ctx.panel.classList.contains('hidden'), 'outside click must close the panel');
  ctx.btn.dispatch('click', { target: ctx.btn });
  const inside = new El('x');
  inside.parent = ctx.panel; // inside the panel
  fireDoc(ctx, 'click', { target: inside });
  assert.ok(!ctx.panel.classList.contains('hidden'), 'click inside the panel must not close it');
});

checkAsync('header ✕ closes the panel', async () => {
  const ctx = wiringContext();
  await vm.runInContext('loadCcBell()', ctx.sandbox);
  ctx.btn.dispatch('click', { target: ctx.btn });
  const x = new El('x');
  x.attrs['data-ccn-close'] = '1';
  x.parent = ctx.panel;
  ctx.panel.dispatch('click', { target: x });
  assert.ok(ctx.panel.classList.contains('hidden'), 'header ✕ must close the panel');
});

// ---- L5 round 3 (Nov 28, 2026): header "Alerts" TEXT click closes ----
// The old markup put data-ccn-close only on the ✕ button, so the
// "Alerts" text had no close path at all — the panel click handler
// only closed on [data-ccn-close], and the document outside-click
// handler ignores clicks inside the panel. Live-verified FAIL on
// both bells in PR #124 (10:55–11:16 PM Nov 28).
checkAsync('header row carries data-ccn-close in the rendered markup', async () => {
  const ctx = bellContext(fetchOk(FLAGS3));
  await vm.runInContext('loadCcBell()', ctx.sandbox);
  assert.ok(/<div class="ccn-head"[^>]*data-ccn-close="1"/.test(ctx.panel.innerHTML),
    'rendered header row must carry data-ccn-close="1" (old code: only the ✕ had it)');
  assert.ok(/cursor\s*:\s*pointer/.test((raw.match(/\.ccn-head\{[^}]*\}/) || [''])[0]),
    '.ccn-head should show a pointer cursor now that the whole row closes');
});

checkAsync('header "Alerts" text click closes the panel', async () => {
  const ctx = wiringContext();
  await vm.runInContext('loadCcBell()', ctx.sandbox);
  ctx.btn.dispatch('click', { target: ctx.btn });
  assert.ok(!ctx.panel.classList.contains('hidden'), 'panel must be open before the header click');
  const head = new El('head');
  head.attrs['data-ccn-close'] = '1';
  head.parent = ctx.panel;
  ctx.panel.dispatch('click', { target: head });
  assert.ok(ctx.panel.classList.contains('hidden'), 'header-text click must close the panel');
});

checkAsync('after header-close, bell reopen shows rows again (round-2 pin)', async () => {
  const ctx = wiringContext();
  await vm.runInContext('loadCcBell()', ctx.sandbox);
  ctx.btn.dispatch('click', { target: ctx.btn });
  const head = new El('head');
  head.attrs['data-ccn-close'] = '1';
  head.parent = ctx.panel;
  ctx.panel.dispatch('click', { target: head });
  assert.ok(ctx.panel.classList.contains('hidden'), 'header click must close');
  ctx.btn.dispatch('click', { target: ctx.btn });
  assert.ok(!ctx.panel.classList.contains('hidden'), 'bell must reopen after a header-close');
  assert.ok(ctx.panel.innerHTML.includes('Seller One'), 'rows must survive close/reopen');
  assert.ok(ctx.panel.innerHTML.includes('Seller Two'), 'row 2 must survive close/reopen');
  assert.strictEqual(ctx.count.textContent, '3', 'badge stays 3 after close/reopen');
});

checkAsync('header click while panel is closed does not open it (close-only)', async () => {
  const ctx = wiringContext();
  await vm.runInContext('loadCcBell()', ctx.sandbox);
  assert.ok(ctx.panel.classList.contains('hidden'), 'panel starts hidden');
  const head = new El('head');
  head.attrs['data-ccn-close'] = '1';
  head.parent = ctx.panel;
  ctx.panel.dispatch('click', { target: head });
  assert.ok(ctx.panel.classList.contains('hidden'), 'header click on a closed panel must not open it');
});

checkAsync('row tap opens its conversation (navigates to conversations.html)', async () => {
  const ctx = wiringContext();
  await vm.runInContext('loadCcBell()', ctx.sandbox);
  ctx.btn.dispatch('click', { target: ctx.btn });
  const row = new El('row');
  row._cls.add('ccn-item');
  row.attrs['data-ccn-key'] = 'k1';
  row.attrs['data-ccn-phone'] = '+12525550101';
  row.attrs['data-ccn-type'] = 'unanswered';
  row.parent = ctx.panel;
  ctx.panel.dispatch('click', { target: row });
  assert.ok(ctx.panel.classList.contains('hidden'), 'row tap must close the panel');
  assert.strictEqual(ctx.sandbox.window.location.href,
    '/conversations.html?thread=%2B12525550101', 'row tap must navigate to the thread');
});

checkAsync('engine-stall row tap toasts its preview instead of navigating', async () => {
  const ctx = wiringContext();
  await vm.runInContext('loadCcBell()', ctx.sandbox);
  const row = new El('row');
  row._cls.add('ccn-item');
  row.attrs['data-ccn-type'] = 'engine-stall';
  row.attrs['data-ccn-preview'] = 'Engine stalled';
  row.parent = ctx.panel;
  ctx.panel.dispatch('click', { target: row });
  assert.strictEqual(ctx.sandbox.window.location.href, undefined, 'stall rows have no thread to open');
  assert.ok(ctx.toasts.includes('Engine stalled'), 'stall tap must toast the preview');
});

checkAsync('row dismiss POSTs notification-dismiss and the badge drops on reload', async () => {
  const posts = [];
  let data = JSON.parse(JSON.stringify(FLAGS3));
  const fetchImpl = async (url, opts) => {
    if (opts && opts.method === 'POST') {
      posts.push(JSON.parse(opts.body));
      data = { flags: FLAGS3.flags.slice(1), resolvedFlags: FLAGS3.resolvedFlags, openCount: 2 };
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    }
    return { ok: true, status: 200, json: async () => JSON.parse(JSON.stringify(data)) };
  };
  const ctx = wiringContext();
  ctx.sandbox.fetch = fetchImpl;
  ctx.sandbox.window.fetch = fetchImpl;
  await vm.runInContext('loadCcBell()', ctx.sandbox);
  assert.strictEqual(ctx.count.textContent, '3');
  const x = new El('x');
  x.attrs['data-ccn-dismiss'] = 'f1';
  x.parent = ctx.panel;
  ctx.panel.dispatch('click', { target: x });
  // The dismiss handler reloads the bell on the POST promise.
  await new Promise((r) => setTimeout(r, 10));
  assert.strictEqual(posts.length, 1, 'dismiss must POST once');
  assert.strictEqual(posts[0].action, 'notification-dismiss');
  assert.strictEqual(posts[0].id, 'f1');
  assert.strictEqual(ctx.count.textContent, '2', 'badge must drop to 2 after the dismiss reload');
});

// ---- Dashboard AI model label: NOT here anymore ----
// The label now lives NATIVELY in ai-assistant.js (it stores `model` on the
// history entry and renders "· <model>" in paintMsgs — see
// cc-ai-model-label-test.js, which vm-runs the real ai-assistant.js).
// index.html used to bridge it (fetch wrapper + MutationObserver +
// localStorage map), but a bridge + a native label would stamp the model
// TWICE on every Dashboard AI reply. The bridge was deleted in fix round 2;
// these checks pin that it stays deleted.
check('no model bridge in index.html (label lives in ai-assistant.js)', () => {
  assert.ok(!script.includes('aiModelBridge'), 'bridge IIFE must be gone');
  assert.ok(!script.includes('lm_aichat_models_v1'), 'bridge localStorage map must be gone');
  assert.ok(!script.includes('aiModelRemember'), 'bridge memory function must be gone');
  assert.ok(!script.includes('aiModelApplyLabels'), 'bridge stamping function must be gone');
  assert.ok(!style.includes('.ai-model'), 'bridge .ai-model rule must be gone (ai-assistant.js styles its own tag inline)');
});
check('no fetch wrapper watching dashboard-ai in index.html', () => {
  assert.ok(!script.includes("indexOf('dashboard-ai')"), 'fetch wrapper must be gone');
  assert.ok(!script.includes('__ccAiModelFetchWrapped'), 'fetch-wrap flag must be gone');
});

Promise.all(pending).then(() => {
  console.log(`\ncc-dashboard-bell-test: ${passed} checks passed`);
});
