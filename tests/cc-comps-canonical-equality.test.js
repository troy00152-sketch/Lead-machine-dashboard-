'use strict';
/* Dec 31 cross-panel canonical equality tests:
   Verifies cc-canonical-store.js rule (complete replaces partial, partial never
   overwrites complete, failed/blocked never overwrites stored, storage event
   broadcasts cc-canonical-update) and verifies index.html, conversations.html,
   and assets/property-intelligence.js all wire the shared canonical store. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const storeSrc = fs.readFileSync(path.join(ROOT, 'assets/cc-canonical-store.js'), 'utf8');
const idxHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const convHtml = fs.readFileSync(path.join(ROOT, 'conversations.html'), 'utf8');
const piJs = fs.readFileSync(path.join(ROOT, 'assets/property-intelligence.js'), 'utf8');
const geminiJs = fs.readFileSync(path.join(ROOT, 'netlify/functions/gemini-comps.js'), 'utf8');

function makeEnv() {
  const lsMap = new Map();
  const events = [];
  const listeners = {};
  const win = {
    localStorage: {
      getItem: (k) => (lsMap.has(k) ? lsMap.get(k) : null),
      setItem: (k, v) => { lsMap.set(k, String(v)); },
      removeItem: (k) => { lsMap.delete(k); },
    },
    addEventListener: (t, fn) => { (listeners[t] = listeners[t] || []).push(fn); },
    dispatchEvent: (ev) => { events.push(ev); (listeners[ev.type] || []).forEach(fn => fn(ev)); },
    CustomEvent: function (type, init) { this.type = type; this.detail = init && init.detail; },
    setTimeout: () => 0,
    clearTimeout: () => {},
  };
  win.window = win;
  vm.runInNewContext(storeSrc, { window: win, Intl, Date, JSON, Math, Object, String, CustomEvent: win.CustomEvent, setTimeout: win.setTimeout, clearTimeout: win.clearTimeout });
  return { win, lsMap, events, listeners };
}

test('CCCanonical: complete read replaces partial, partial never overwrites complete, first complete stands', () => {
  const { win, events } = makeEnv();
  const C = win.CCCanonical;
  const addr = '5153 Plainfield Ave, Indianapolis, IN 46241';

  const partial = { status: 'ok', arv: 105000, mao: 52500, lao: 36750, subject: { address: addr }, countyEvidence: { enrichmentPartial: true } };
  const complete = { status: 'ok', arv: 120959, mao: 72767, lao: 50937, subject: { address: addr }, countyEvidence: { enrichmentPartial: false } };
  const otherComplete = { status: 'ok', arv: 169900, mao: 111920, lao: 78344, subject: { address: addr }, countyEvidence: { enrichmentPartial: false } };

  // 1. Partial stored first
  const r1 = C.publish(addr, partial);
  assert.equal(r1.arv, 105000);
  assert.equal(C.get(addr).partial, true);

  // 2. Complete replaces partial and dispatches cc-canonical-update
  const r2 = C.publish(addr, complete);
  assert.equal(r2.arv, 120959);
  assert.equal(C.get(addr).partial, false);
  assert.ok(events.some(e => e.type === 'cc-canonical-update' && e.detail.d.arv === 120959));

  // 3. Partial never overwrites complete
  const r3 = C.publish(addr, partial);
  assert.equal(r3.arv, 120959);
  assert.equal(C.get(addr).d.arv, 120959);

  // 4. Subsequent different complete read does not flip the day's canonical read
  const r4 = C.publish(addr, otherComplete);
  assert.equal(r4.arv, 120959);

  // 5. Failed/withheld response never overwrites stored canonical read
  const r5 = C.publish(addr, { status: 'insufficient', arv: 0 });
  assert.equal(r5.arv, 120959);

  // 6. apply() returns canonical read for every panel
  assert.equal(C.apply(addr, partial).arv, 120959);
  assert.equal(C.apply(addr, otherComplete).arv, 120959);
});

test('CCCanonical: cross-tab storage event broadcasts cc-canonical-update when complete replaces partial', () => {
  const { win, events } = makeEnv();
  const C = win.CCCanonical;
  const addr = '5153 Plainfield Ave, Indianapolis, IN 46241';
  const k = C.key(addr);
  const oldVal = JSON.stringify({ ts: 1, partial: true, d: { status: 'ok', arv: 105000, subject: { address: addr } } });
  const newVal = JSON.stringify({ ts: 2, partial: false, d: { status: 'ok', arv: 120959, subject: { address: addr } } });
  win.dispatchEvent({ type: 'storage', key: k, oldValue: oldVal, newValue: newVal });
  assert.ok(events.some(e => e.type === 'cc-canonical-update' && e.detail.d.arv === 120959));
});

test('All panels wire cc-canonical-store.js, Underwriting blocks stale seed/prior headlines, and Quick Offer uses canonical best3 count', () => {
  assert.ok(idxHtml.includes('assets/cc-canonical-store.js'), 'index.html loads cc-canonical-store.js');
  assert.ok(convHtml.includes('assets/cc-canonical-store.js'), 'conversations.html loads cc-canonical-store.js');
  assert.ok(idxHtml.includes('cc-canonical-update'), 'index.html listens to cc-canonical-update');
  assert.ok(idxHtml.includes('cc-approval-changed'), 'index.html dispatches cc-approval-changed');
  assert.ok(convHtml.includes('cc-canonical-update'), 'conversations.html listens to cc-canonical-update');
  assert.ok(piJs.includes('cc-approval-changed'), 'property-intelligence.js listens to cc-approval-changed');
  assert.ok(piJs.includes('cc-canonical-update'), 'property-intelligence.js listens to cc-canonical-update');
  assert.ok(piJs.includes('piMainApprovalAgrees'), 'Analyze waits/agrees with main panel approval');
  assert.ok(idxHtml.includes('Array.isArray(d.best3) && d.best3.length) return d.best3.length'), 'Quick Offer comp count uses canonical best3');
  assert.ok(geminiJs.includes('_existingPartial && !_partialDay'), 'server cache lets complete replace partial');
  assert.ok(geminiJs.includes('!_existingPartial && _partialDay'), 'server cache prevents partial from overwriting complete');
});
