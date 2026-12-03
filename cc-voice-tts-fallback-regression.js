// cc-voice-tts-fallback-regression.js — offline regression for the
// OpenRouter fallback voice leg in cc-voice-tts.js (HeyGen Voice
// Turbo, paid slug — the :free variant ended Nov 30, 2026). No
// network, no real keys: fetch is stubbed, both
// keys are fake TEST values. The primary ElevenLabs path is covered
// here too, so the fallback never changes it.
// Run: node cc-voice-tts-fallback-regression.js
'use strict';

const crypto = require('crypto');
const fn = require('./netlify/functions/cc-voice-tts');

let passed = 0;
let failed = 0;
function check(name, cond, extra) {
  if (cond) { passed++; }
  else { failed++; console.log('FAIL: ' + name + (extra !== undefined ? ' — ' + JSON.stringify(extra) : '')); }
}

// ---- fake admin cookie (same HMAC as the function checks) ----
process.env.GATE_SECRET = 'test-gate-secret';
function adminCookie() {
  const expiry = String(Math.floor(Date.now() / 1000) + 3600);
  const sig = crypto.createHmac('sha256', 'test-gate-secret').update(expiry).digest('hex');
  return 'lm_auth=' + expiry + '.' + sig;
}
function postEvent(body, withAuth) {
  return {
    httpMethod: 'POST',
    headers: withAuth === false ? {} : { cookie: adminCookie() },
    body: JSON.stringify(body),
  };
}
function getEvent() {
  return { httpMethod: 'GET', headers: { cookie: adminCookie() } };
}

// ---- stubbed fetch ----
let fetchCalls = [];
let fetchImpl = null;
global.fetch = async (url, opts) => {
  fetchCalls.push({ url, opts });
  return fetchImpl(url, opts);
};
function headersFor(ct) {
  return { get: (name) => (String(name).toLowerCase() === 'content-type' ? ct : null) };
}
function stubJson(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: headersFor('application/json'),
    json: async () => (typeof body === 'string' ? JSON.parse(body) : body),
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
    arrayBuffer: async () => Buffer.from(typeof body === 'string' ? body : JSON.stringify(body)),
  };
}
function stubAudio(status, buf) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: headersFor('audio/mpeg'),
    text: async () => buf.toString('utf8'),
    arrayBuffer: async () => buf,
  };
}

function stubPcm(status, buf) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: headersFor('audio/pcm'),
    text: async () => buf.toString('utf8'),
    arrayBuffer: async () => buf,
  };
}

const ROGER = 'CwhRBWXzGAHq8TQ4Fs17';
const EL_MP3 = Buffer.concat([Buffer.from([0xff, 0xfb, 0x90]), Buffer.alloc(100, 0x45)]);
const HG_MP3 = Buffer.concat([Buffer.from([0xff, 0xfb, 0x90]), Buffer.alloc(80, 0x48)]);
const HG_PCM = Buffer.alloc(160, 0x11); // fake raw 44.1 kHz mono PCM bytes
const SPEECH_URL = 'https://openrouter.ai/api/v1/audio/speech';

async function main() {
  process.env.ELEVENLABS_API_KEY = 'sk-test-elevenlabs';
  process.env.OPENROUTER_API_KEY = 'sk-or-v1-TEST';

  // --- primary path unchanged: ElevenLabs 200 -> mp3, elevenlabs header ---
  fetchCalls = [];
  fetchImpl = async () => stubAudio(200, EL_MP3);
  let r = await fn.handler(postEvent({ voice_id: ROGER, text: 'Hi, I am Sam.' }));
  check('primary: ElevenLabs 200 -> 200 audio/mpeg', r.statusCode === 200 && r.headers['Content-Type'] === 'audio/mpeg' && r.isBase64Encoded === true, r.statusCode);
  check('primary: X-Voice-Provider elevenlabs', r.headers['X-Voice-Provider'] === 'elevenlabs', r.headers['X-Voice-Provider']);
  check('primary: one fetch call, to ElevenLabs only', fetchCalls.length === 1 && fetchCalls[0].url.indexOf('api.elevenlabs.io') !== -1, fetchCalls.map((c) => c.url));

  // --- fallback: ElevenLabs 402 -> HeyGen paid pcm, wrapped as WAV ---
  // (Dec 3, 2026) HeyGen Voice Turbo serves pcm ONLY on this provider
  // (live 400: response_format "mp3" is not supported. Supported:
  // pcm) — the request must ask for pcm and the function must wrap
  // the raw 44.1 kHz mono PCM in a WAV header for the browser.
  fetchCalls = [];
  fetchImpl = async (url) => {
    if (url === SPEECH_URL) return stubPcm(200, HG_PCM);
    return stubJson(402, { detail: { message: 'quota_exceeded' } });
  };
  r = await fn.handler(postEvent({ voice_id: ROGER, text: 'Hi, I am Sam.' }));
  check('fallback 402: -> 200 audio/wav', r.statusCode === 200 && r.headers['Content-Type'] === 'audio/wav', r.statusCode);
  check('fallback 402: X-Voice-Provider heygen-voice-fallback', r.headers['X-Voice-Provider'] === 'heygen-voice-fallback', r.headers['X-Voice-Provider']);
  check('fallback 402: fallback body is a WAV wrapping the HeyGen PCM', (() => {
    const wav = Buffer.from(r.body, 'base64');
    return wav.length === 44 + HG_PCM.length
      && wav.toString('ascii', 0, 4) === 'RIFF'
      && wav.toString('ascii', 8, 12) === 'WAVE'
      && wav.readUInt32LE(24) === 44100
      && wav.readUInt16LE(22) === 1
      && wav.readUInt16LE(34) === 16
      && wav.slice(44).equals(HG_PCM);
  })(), 'body is not a valid WAV around the fallback PCM');
  check('fallback 402: posts to /audio/speech with the paid turbo model + pcm', (() => {
    const fb = fetchCalls.find((c) => c.url === SPEECH_URL);
    if (!fb) return false;
    const sent = JSON.parse(fb.opts.body);
    return sent.model === 'heygen/heygen-voice-1-turbo'
      && sent.voice === 'bram'
      && sent.response_format === 'pcm'
      && sent.input === 'Hi, I am Sam.';
  })(), fetchCalls.map((c) => c.url));
  // (Fix round 2) the :free variant ENDED Nov 30, 2026 — the Dec 3
  // live 502 carried no fallback because the :free call died. The
  // fallback is the paid turbo slug now (~$0.0032 max per line);
  // the dead :free slug must never be sent again.
  check('fallback: dead :free slug is NEVER used', !fetchCalls.some((c) => {
    try { return JSON.parse(c.opts.body).model === 'heygen/heygen-voice-1-turbo:free'; } catch (e) { return false; }
  }));
  check('fallback model constant is the paid turbo slug', fn._test.FALLBACK_VOICE_MODEL === 'heygen/heygen-voice-1-turbo', fn._test.FALLBACK_VOICE_MODEL);

  // --- fallback: ElevenLabs 401 -> fallback too ---
  fetchCalls = [];
  fetchImpl = async (url) => {
    if (url === SPEECH_URL) return stubPcm(200, HG_PCM);
    return stubJson(401, { detail: { message: 'quota_exceeded' } });
  };
  r = await fn.handler(postEvent({ voice_id: ROGER, text: 'Hi, I am Sam.' }));
  check('fallback 401: -> 200 via HeyGen', r.statusCode === 200 && r.headers['X-Voice-Provider'] === 'heygen-voice-fallback', r.statusCode);

  // --- fallback: ANY non-ok ElevenLabs answer falls back (Dec 3 fix) ---
  // Free-tier quota exhaustion answers 422, not 401/402 — the old
  // 401/402-only trigger let a quota-out call 502 twice live.
  for (const status of [422, 429, 500]) {
    fetchCalls = [];
    fetchImpl = async (url) => {
      if (url === SPEECH_URL) return stubPcm(200, HG_PCM);
      return stubJson(status, { detail: { message: 'elevenlabs said no' } });
    };
    r = await fn.handler(postEvent({ voice_id: ROGER, text: 'Hi, I am Sam.' }));
    check('fallback ' + status + ': -> 200 via HeyGen, fallback header', r.statusCode === 200 && r.headers['X-Voice-Provider'] === 'heygen-voice-fallback', r.statusCode);
  }

  // --- fallback also fails -> 502 WITH the upstream error surfaced ---
  // (Fix round 2) the detail must name BOTH engines: the Dec 3 live
  // failure showed no engine and no fallback evidence because the
  // detail blamed ElevenLabs only while the backup died silently.
  fetchCalls = [];
  fetchImpl = async (url) => {
    if (url === SPEECH_URL) return stubJson(402, { error: { message: 'no credit' } });
    return stubJson(500, { detail: { message: 'quota_exceeded' } });
  };
  r = await fn.handler(postEvent({ voice_id: ROGER, text: 'Hi, I am Sam.' }));
  check('ElevenLabs 500 + fallback fails -> 502 with upstream detail', r.statusCode === 502 && JSON.parse(r.body).detail && JSON.parse(r.body).detail.indexOf('HTTP 500') !== -1 && JSON.parse(r.body).detail.indexOf('quota_exceeded') !== -1, r.body.slice(0, 200));
  check('ElevenLabs 500 + fallback fails -> 502 names the backup failure too', (() => {
    const d = JSON.parse(r.body).detail || '';
    return d.indexOf('backup voice also failed') !== -1 && d.indexOf('HeyGen backup voice answered HTTP 402') !== -1;
  })(), r.body.slice(0, 300));

  // --- fallback timeout budget: the whole function must answer
  // inside Netlify's ~26s sync limit, so a slow primary leaves the
  // backup only the remainder of a 24s total (15s max, 3s min). ---
  check('fallback budget: fresh call gets 15s', fn._test.fallbackTimeoutFor(0) === 15000, fn._test.fallbackTimeoutFor(0));
  check('fallback budget: 10s in leaves 14s', fn._test.fallbackTimeoutFor(10000) === 14000, fn._test.fallbackTimeoutFor(10000));
  check('fallback budget: 20s in leaves 4s', fn._test.fallbackTimeoutFor(20000) === 4000, fn._test.fallbackTimeoutFor(20000));
  check('fallback budget: never below 3s', fn._test.fallbackTimeoutFor(23000) === 3000, fn._test.fallbackTimeoutFor(23000));
  check('fallback budget: never above 15s', fn._test.fallbackTimeoutFor(-5000) === 15000, fn._test.fallbackTimeoutFor(-5000));

  // --- pcmToWav: WAV header carries 44.1 kHz mono 16-bit, data kept ---
  const wavTest = fn._test.pcmToWav(Buffer.from([0x01, 0x02, 0x03, 0x04]), 44100);
  check('pcmToWav: RIFF/WAVE header, 44.1k mono 16-bit, data kept', wavTest.length === 48
    && wavTest.toString('ascii', 0, 4) === 'RIFF'
    && wavTest.toString('ascii', 8, 12) === 'WAVE'
    && wavTest.readUInt32LE(4) === 40
    && wavTest.readUInt32LE(24) === 44100
    && wavTest.readUInt16LE(22) === 1
    && wavTest.readUInt16LE(34) === 16
    && wavTest.readUInt32LE(40) === 4
    && wavTest.slice(44).equals(Buffer.from([0x01, 0x02, 0x03, 0x04])), wavTest.length);
  check('pcmToWav: default rate is 44100', fn._test.pcmToWav(Buffer.alloc(2)).readUInt32LE(24) === 44100, fn._test.pcmToWav(Buffer.alloc(2)).readUInt32LE(24));

  // --- NO fallback without an OpenRouter key: 402 -> 502, one call ---
  delete process.env.OPENROUTER_API_KEY;
  fetchCalls = [];
  fetchImpl = async () => stubJson(402, { detail: { message: 'quota_exceeded' } });
  r = await fn.handler(postEvent({ voice_id: ROGER, text: 'Hi, I am Sam.' }));
  check('402 with no OpenRouter key -> 502, no fallback call', r.statusCode === 502 && fetchCalls.length === 1, { status: r.statusCode, calls: fetchCalls.length });
  process.env.OPENROUTER_API_KEY = 'sk-or-v1-TEST';

  // --- fallback failure -> 502 (not a broken audio file) ---
  fetchCalls = [];
  fetchImpl = async (url) => {
    if (url === SPEECH_URL) return stubJson(402, { error: { message: 'no credit' } });
    return stubJson(402, { detail: { message: 'quota_exceeded' } });
  };
  r = await fn.handler(postEvent({ voice_id: ROGER, text: 'Hi, I am Sam.' }));
  check('fallback also fails -> 502', r.statusCode === 502, r.statusCode);

  // --- fallback returns JSON (error shaped as 200) -> 502 ---
  fetchCalls = [];
  fetchImpl = async (url) => {
    if (url === SPEECH_URL) {
      return {
        ok: true, status: 200, headers: headersFor('application/json'),
        text: async () => '{"error":"bad voice"}',
        arrayBuffer: async () => Buffer.from('{"error":"bad voice"}'),
      };
    }
    return stubJson(402, { detail: { message: 'quota_exceeded' } });
  };
  r = await fn.handler(postEvent({ voice_id: ROGER, text: 'Hi, I am Sam.' }));
  check('fallback returns JSON, not audio -> 502', r.statusCode === 502, r.statusCode);

  // --- validation + auth unchanged ---
  fetchCalls = [];
  r = await fn.handler(postEvent({ voice_id: 'bad', text: 'Hi.' }));
  check('bad voice_id -> 400, no fetch', r.statusCode === 400 && fetchCalls.length === 0, r.statusCode);
  r = await fn.handler(postEvent({ voice_id: ROGER, text: 'x'.repeat(801) }));
  check('text over 800 chars -> 400, no fetch', r.statusCode === 400 && fetchCalls.length === 0, r.statusCode);
  r = await fn.handler(postEvent({ voice_id: ROGER, text: 'Hi.' }, false));
  check('no admin cookie -> 401', r.statusCode === 401, r.statusCode);

  // --- GET voices list: error surfaces the upstream detail too ---
  fetchCalls = [];
  fetchImpl = async () => stubJson(500, { detail: { message: 'quota_exceeded' } });
  r = await fn.handler(getEvent());
  check('GET voices 500 -> 502 with upstream detail', r.statusCode === 502 && JSON.parse(r.body).detail && JSON.parse(r.body).detail.indexOf('HTTP 500') !== -1, r.body.slice(0, 200));

  // --- GET voices list unchanged ---
  fetchCalls = [];
  fetchImpl = async () => stubJson(200, { voices: [{ voice_id: ROGER, name: 'Roger', labels: { gender: 'male' } }] });
  r = await fn.handler(getEvent());
  const b = JSON.parse(r.body);
  check('GET voices -> 200, Roger listed', r.statusCode === 200 && Array.isArray(b.voices) && b.voices[0].voice_id === ROGER, r.body.slice(0, 120));

  console.log('cc-voice-tts-fallback: ' + passed + ' passed, ' + failed + ' failed');
  if (failed) process.exitCode = 1;
}

main().catch((e) => { console.error(e); process.exitCode = 1; });
