// Dec 12, 2026 — Buyer Match in-page dialer one-way audio regression.
// Runs the REAL __primeRemoteAudio/__attachRemoteAudio/__playRemoteAudio/
// __startRemoteReattach extracted from dialer.html against a fake audio
// element + fake call. Fails on pre-fix dialer.html (functions missing,
// play() rejections swallowed, no reattach poll).
'use strict';
const fs = require('fs');
const vm = require('vm');
const html = fs.readFileSync(process.env.HOME + '/workspace/dashboard-src/dialer.html', 'utf8');
function extract(name) {
  const i = html.indexOf('function ' + name + '(');
  if (i < 0) throw new Error('missing function ' + name);
  let depth = 0, j = html.indexOf('{', i);
  for (let k = j; k < html.length; k++) {
    if (html[k] === '{') depth++;
    if (html[k] === '}') { depth--; if (!depth) return html.slice(i, k + 1); }
  }
  throw new Error('unbalanced ' + name);
}
let pass = 0, fail = 0;
function ok(cond, label) { if (cond) { pass++; console.log('ok -', label); } else { fail++; console.log('FAIL -', label); } }

async function main() {
  const toasts = [], statuses = [];
  let pointerHandler = null;
  const audio = {
    muted: true, volume: 0.2, paused: true, srcObject: null, playCalls: 0, rejectPlay: false,
    play() { this.playCalls++; if (this.rejectPlay) return Promise.reject(new Error('NotAllowedError')); this.paused = false; return Promise.resolve(); }
  };
  const stream1 = { id: 'stream-early' }, stream2 = { id: 'stream-live' };
  const call = { id: 'leg1', state: 'active', remoteStream: null };
  const sandbox = {
    console, setInterval, clearInterval, Promise,
    document: {
      getElementById: (id) => id === 'remoteAudio' ? audio : null,
      addEventListener: (ev, fn) => { if (ev === 'pointerdown') pointerHandler = fn; },
      removeEventListener: () => { pointerHandler = null; }
    },
    toast: (m) => toasts.push(m),
    setManualCallStatus: (m) => statuses.push(m),
    state: { agentCall: call, inboundCall: null },
    __liveCallFor: (c) => c,
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext('var __playWarned = false; var __reattachTimer = null; var __embedPlayout = { ctx: null, source: null, gain: null, stream: null };', sandbox);
  sandbox.document.body = { classList: { contains: () => false } };
  for (const fn of ['__isEmbedBuyer', '__embedCtx', '__embedBindStream', '__embedStopPlayout', '__primeRemoteAudio', '__playRemoteAudio', '__attachRemoteAudio', '__startRemoteReattach']) {
    vm.runInContext(extract(fn), sandbox);
  }

  // 1. Prime inside gesture: unmutes, full volume, attempts play.
  sandbox.__primeRemoteAudio();
  ok(audio.muted === false && audio.volume === 1 && audio.playCalls >= 1, 'prime unmutes + full volume + play attempt');

  // 2. Attach with stream: srcObject set, playing.
  audio.paused = true;
  call.remoteStream = stream1;
  sandbox.__attachRemoteAudio(call);
  ok(audio.srcObject === stream1 && audio.paused === false, 'attach sets live stream and plays');

  // 3. Blocked autoplay is LOUD, not swallowed; tap retries and hears.
  audio.paused = true; audio.rejectPlay = true;
  sandbox.__attachRemoteAudio(call);
  await new Promise(r => setTimeout(r, 10));
  ok(toasts.some(t => /tap/i.test(t)), 'play() rejection toasts tap-to-hear (not silent)');
  ok(typeof pointerHandler === 'function', 'tap-to-hear retry armed on pointerdown');
  audio.rejectPlay = false;
  pointerHandler();
  ok(audio.paused === false, 'tap retry starts playout');

  // 4. Late remoteStream swap (SDK replaces stream on first media):
  // reattach poll must rebind to the new stream and keep playing.
  call.remoteStream = stream2; audio.paused = true;
  sandbox.__startRemoteReattach(call);
  await new Promise(r => setTimeout(r, 700));
  ok(audio.srcObject === stream2 && audio.paused === false, 'reattach poll rebinds swapped stream + plays');

  // 5. Round 2 embed mode: WebAudio playout. Prime creates+resumes the
  // context inside the gesture; attach binds stream->gain->destination
  // and mutes the element (no double audio); stream swap rebinds.
  const ctx = {
    state: 'suspended', destination: { id: 'dest' }, resumeCalls: 0, sources: [],
    resume() { this.resumeCalls++; this.state = 'running'; return Promise.resolve(); },
    createGain() { return { gain: { value: 0 }, connectedTo: null, connect(d) { this.connectedTo = d; } }; },
    createMediaStreamSource(s) { const src = { stream: s, connectedTo: null, disconnected: false, connect(d) { this.connectedTo = d; }, disconnect() { this.disconnected = true; } }; this.sources.push(src); return src; }
  };
  sandbox.AudioContext = function () { return ctx; };
  sandbox.document.body = { classList: { contains: (c) => c === 'embed-buyer' } };
  sandbox.__primeRemoteAudio();
  ok(ctx.resumeCalls >= 1 && ctx.state === 'running', 'embed prime creates+resumes AudioContext in gesture');
  call.remoteStream = stream1; audio.muted = false;
  sandbox.__attachRemoteAudio(call);
  ok(ctx.sources.length === 1 && ctx.sources[0].stream === stream1 && ctx.sources[0].connectedTo && ctx.sources[0].connectedTo.connectedTo === ctx.destination, 'embed attach binds stream->gain->destination');
  ok(audio.muted === true, 'embed attach mutes element (no double audio)');
  call.remoteStream = stream2;
  sandbox.__startRemoteReattach(call);
  await new Promise(r => setTimeout(r, 700));
  ok(ctx.sources.length === 2 && ctx.sources[1].stream === stream2 && ctx.sources[0].disconnected, 'embed reattach rebinds swapped stream, old source disconnected');
  sandbox.__embedStopPlayout();
  ok(audio.muted === false, 'embed stop unmutes element for next call');

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}
main().catch(e => { console.error(e); process.exit(1); });
