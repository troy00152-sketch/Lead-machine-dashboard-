// cc-speaker-toggle-test.js — speaker output toggle (Dec 2, 2026).
// Troy, live: called a seller back after Sam took the inbound and
// found no speaker option. Both call pages (conversations.html,
// dialer.html) now carry a 🔊 Speaker button next to End call that
// routes <audio id="remoteAudio"> between the browser default output
// and the device's built-in speaker via setSinkId.
//
// This test runs each page's REAL speaker block (sliced between its
// BEGIN/END markers — the shipped code, not a copy) in a vm sandbox
// with a stub DOM, stub mediaDevices and a setSinkId spy, and drives
// the toggle for real: click → setSinkId(speaker), click again →
// setSinkId(''), stored preference re-applied at boot. Dec 2, 2026
// regression fix: the button is NEVER disabled — on Safari (no
// setSinkId) or with no separate speaker, the click runs the
// force-hear fallback (unmute + full volume + re-attach + play)
// instead of doing nothing. Plus source checks that init() wires it
// and the answer paths re-apply it. Run:
//   node ~/workspace/standalone-build/tests/cc-speaker-toggle-test.js
// Gate: listed in run-voice-tests.sh — must pass before any deploy
// touching conversations.html / dialer.html.
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const SRC = path.join(__dirname, '..', '..', 'dashboard-src');
const BEGIN = '/* ===== speaker output toggle — BEGIN';
const END = '/* ===== speaker output toggle — END ===== */';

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
    }
  })());
}

function makeClassList() {
  const s = new Set();
  return {
    add: (...c) => c.forEach((x) => s.add(x)),
    remove: (...c) => c.forEach((x) => s.delete(x)),
    toggle: (c, f) => { const on = f === undefined ? !s.has(c) : !!f; if (on) s.add(c); else s.delete(c); return on; },
    contains: (c) => s.has(c),
  };
}
function makeEl(id) {
  const el = {
    id: id || '',
    _listeners: {},
    classList: makeClassList(),
    style: {},
    dataset: {},
    textContent: '',
    title: '',
    disabled: false,
    hidden: false,
    addEventListener(type, fn) { (this._listeners[type] = this._listeners[type] || []).push(fn); },
    removeEventListener() {},
    click() { (this._listeners.click || []).forEach((fn) => fn()); },
  };
  return el;
}

// The fake device list: default + a headset + the built-in speaker.
const DEVICES = [
  { deviceId: 'default', kind: 'audiooutput', label: '' },
  { deviceId: 'buds1', kind: 'audiooutput', label: 'AirPods Pro' },
  { deviceId: 'spk1', kind: 'audiooutput', label: 'MacBook Pro Speakers' },
  { deviceId: 'mic1', kind: 'audioinput', label: 'MacBook Pro Microphone' },
];

// Boot one page's real speaker block in a sandbox.
// opts: { devices, sink (bool: remoteAudio has setSinkId), stored }
// Returns { ctx, els, audio, store }.
function bootBlock(pageFile, opts) {
  opts = opts || {};
  const raw = fs.readFileSync(path.join(SRC, pageFile), 'utf8');
  const start = raw.indexOf(BEGIN);
  assert.ok(start !== -1, pageFile + ': speaker block BEGIN marker missing');
  const end = raw.indexOf(END, start);
  assert.ok(end !== -1, pageFile + ': speaker block END marker missing');
  const block = raw.slice(start, end + END.length);
  const els = {};
  const store = { _m: {} };
  if (opts.stored) store._m['cc-speaker-on'] = opts.stored;
  const audio = makeEl('remoteAudio');
  audio._sinkCalls = [];
  audio.sinkId = '';
  audio._playCalls = [];
  audio.paused = true;
  audio.muted = true;
  audio.volume = 0;
  audio.srcObject = null;
  audio.play = async function () { audio._playCalls.push(1); audio.paused = false; };
  if (opts.sink !== false) {
    audio.setSinkId = async function (id) { audio._sinkCalls.push(id); audio.sinkId = id; };
  }
  const documentStub = {
    getElementById(id) {
      if (id === 'remoteAudio') return audio;
      if (!els[id]) els[id] = makeEl(id);
      return els[id];
    },
    createElement: () => makeEl(''),
  };
  const ctx = {
    console,
    document: documentStub,
    navigator: {
      mediaDevices: {
        enumerateDevices: async () => (opts.devices !== undefined ? opts.devices : DEVICES),
      },
    },
    localStorage: {
      getItem: (k) => (k in store._m ? store._m[k] : null),
      setItem: (k, v) => { store._m[k] = String(v); },
      removeItem: (k) => { delete store._m[k]; },
    },
    setTimeout, clearTimeout,
    Promise,
  };
  ctx.window = ctx;
  ctx.self = ctx;
  vm.createContext(ctx);
  vm.runInContext(block, ctx, { filename: pageFile + '-speaker-block.js' });
  return { ctx, els, audio, store, raw, block };
}

async function init(ctx) {
  await vm.runInContext('initSpeakerToggle()', ctx);
  await new Promise((r) => setImmediate(r));
}

const PAGES = [
  { file: 'conversations.html', btns: ['inboundSpeakerBtn', 'callBoxSpeakerBtn'] },
  { file: 'dialer.html', btns: ['inboundSpeakerBtn', 'manualSpeakerBtn'] },
];

for (const p of PAGES) {
  checkAsync(p.file + ': init enables both speaker buttons when a speaker device exists', async () => {
    const b = await bootBlock(p.file, {});
    await init(b.ctx);
    for (const id of p.btns) {
      const el = b.els[id];
      assert.ok(el, id + ' never created');
      assert.strictEqual(el.disabled, false, id + ' must be enabled');
      assert.strictEqual(el.textContent, '🔊 Speaker', id + ' label: ' + el.textContent);
      assert.ok(!el.classList.contains('spk-on'), id + ' must start off');
      assert.ok((b.ctx.__SPK_BTNS || []).includes(id), '__SPK_BTNS must list ' + id);
    }
    assert.deepStrictEqual(b.audio._sinkCalls, [], 'init with speaker off must not call setSinkId');
  });

  checkAsync(p.file + ': click routes to the built-in speaker, both buttons stay in sync', async () => {
    const b = await bootBlock(p.file, {});
    await init(b.ctx);
    b.els[p.btns[0]].click();
    await new Promise((r) => setImmediate(r));
    // The label-matching device wins over the headset listed first.
    assert.deepStrictEqual(b.audio._sinkCalls, ['spk1'], 'must route to MacBook Pro Speakers, got ' + JSON.stringify(b.audio._sinkCalls));
    assert.strictEqual(b.store._m['cc-speaker-on'], '1', 'choice must persist');
    for (const id of p.btns) {
      assert.strictEqual(b.els[id].textContent, '🔊 Speaker on', id + ' label after on: ' + b.els[id].textContent);
      assert.ok(b.els[id].classList.contains('spk-on'), id + ' must carry spk-on while on');
    }
  });

  checkAsync(p.file + ': second click routes back to default', async () => {
    const b = await bootBlock(p.file, {});
    await init(b.ctx);
    b.els[p.btns[0]].click();
    b.els[p.btns[1]].click();
    await new Promise((r) => setImmediate(r));
    assert.deepStrictEqual(b.audio._sinkCalls, ['spk1', ''], 'off must call setSinkId(""), got ' + JSON.stringify(b.audio._sinkCalls));
    assert.strictEqual(b.store._m['cc-speaker-on'], '0', 'choice must persist as off');
    for (const id of p.btns) {
      assert.strictEqual(b.els[id].textContent, '🔊 Speaker', id + ' label after off');
      assert.ok(!b.els[id].classList.contains('spk-on'), id + ' must lose spk-on');
    }
  });

  checkAsync(p.file + ': stored speaker-on re-applies at boot without a click', async () => {
    const b = await bootBlock(p.file, { stored: '1' });
    await init(b.ctx);
    assert.deepStrictEqual(b.audio._sinkCalls, ['spk1'], 'boot with stored on must apply the speaker route, got ' + JSON.stringify(b.audio._sinkCalls));
    assert.strictEqual(b.els[p.btns[0]].textContent, '🔊 Speaker on', 'button must show on at boot');
  });

  // Dec 2, 2026 regression fix: on Safari (no setSinkId) the button
  // used to be disabled, so Troy's tap did literally nothing. The
  // button now stays enabled and the click runs the force-hear
  // fallback (unmute + full volume + re-attach + play) instead.
  checkAsync(p.file + ': no setSinkId (Safari) keeps the buttons enabled and the click re-checks audio', async () => {
    const b = await bootBlock(p.file, { sink: false });
    await init(b.ctx);
    for (const id of p.btns) {
      assert.strictEqual(b.els[id].disabled, false, id + ' must stay enabled without setSinkId (Dec 2 fix)');
      assert.ok(b.els[id].title.includes('Safari cannot switch'), id + ' title must say Safari cannot switch: ' + b.els[id].title);
    }
    b.els[p.btns[0]].click();
    await new Promise((r) => setImmediate(r));
    assert.deepStrictEqual(b.audio._sinkCalls, [], 'force-hear fallback must never touch the sink');
    assert.strictEqual(b.audio.muted, false, 'force-hear must unmute');
    assert.strictEqual(b.audio.volume, 1, 'force-hear must set full volume');
    assert.strictEqual(b.audio._playCalls.length, 1, 'force-hear must (re)start playback');
  });

  // Same fix: no separate speaker used to disable the buttons too.
  checkAsync(p.file + ': default-only device list keeps the buttons enabled (force-hear fallback)', async () => {
    const b = await bootBlock(p.file, { devices: [{ deviceId: 'default', kind: 'audiooutput', label: '' }] });
    await init(b.ctx);
    for (const id of p.btns) {
      assert.strictEqual(b.els[id].disabled, false, id + ' must stay enabled with no separate speaker');
      assert.ok(b.els[id].title.includes('No separate speaker'), id + ' title: ' + b.els[id].title);
    }
    b.els[p.btns[0]].click();
    await new Promise((r) => setImmediate(r));
    assert.deepStrictEqual(b.audio._sinkCalls, [], 'force-hear fallback must never touch the sink');
    assert.strictEqual(b.audio._playCalls.length, 1, 'click must run the force-hear fallback');
  });

  checkAsync(p.file + ': unlabeled alternate is used when no label matches', async () => {
    const b = await bootBlock(p.file, { devices: [
      { deviceId: 'default', kind: 'audiooutput', label: '' },
      { deviceId: 'usb1', kind: 'audiooutput', label: '' },
    ] });
    await init(b.ctx);
    b.els[p.btns[0]].click();
    await new Promise((r) => setImmediate(r));
    assert.deepStrictEqual(b.audio._sinkCalls, ['usb1'], 'must fall back to the first non-default output, got ' + JSON.stringify(b.audio._sinkCalls));
  });

  check(p.file + ': speaker buttons exist in the static markup', () => {
    const raw = fs.readFileSync(path.join(SRC, p.file), 'utf8');
    const markup = raw.replace(/<script[\s\S]*?<\/script>/gi, '');
    for (const id of p.btns) {
      assert.ok(markup.includes('id="' + id + '"'), id + ' missing from markup');
    }
    assert.ok(markup.includes('id="remoteAudio"'), 'remoteAudio missing from markup');
  });

  check(p.file + ': init() wires the toggle and the answer paths re-apply it', () => {
    const raw = fs.readFileSync(path.join(SRC, p.file), 'utf8');
    const initStart = raw.indexOf('function init() {');
    assert.ok(initStart !== -1, 'init not found');
    const initEnd = raw.indexOf("if (typeof document !== 'undefined' && document.readyState", initStart);
    const initSrc = raw.slice(initStart, initEnd === -1 ? initStart + 8000 : initEnd);
    assert.ok(initSrc.includes('initSpeakerToggle()'), 'init() must call initSpeakerToggle()');
    const answerOut = raw.indexOf('function answerOutboundLeg(');
    assert.ok(answerOut !== -1, 'answerOutboundLeg not found');
    assert.ok(raw.slice(answerOut, answerOut + 1200).includes('__spkApply()'), 'answerOutboundLeg must re-apply the speaker route');
    const answerLeg = raw.indexOf('async function __answerLeg(');
    assert.ok(answerLeg !== -1, '__answerLeg not found');
    assert.ok(raw.slice(answerLeg, answerLeg + 1200).includes('__spkApply()'), '__answerLeg must re-apply the speaker route');
  });
}

Promise.all(pending).then(() => {
  console.log(`\ncc-speaker-toggle-test: ${passed} passed`);
  if (process.exitCode) console.log('cc-speaker-toggle-test: FAILURES PRESENT');
});
