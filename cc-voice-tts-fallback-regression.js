// cc-voice-tts-fallback-regression.js — offline regression for the
// OpenRouter fallback voice leg in cc-voice-tts.js (HeyGen Voice
// Turbo :free). No network, no real keys: fetch is stubbed, both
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

const ROGER = 'CwhRBWXzGAHq8TQ4Fs17';
const EL_MP3 = Buffer.concat([Buffer.from([0xff, 0xfb, 0x90]), Buffer.alloc(100, 0x45)]);
const HG_MP3 = Buffer.concat([Buffer.from([0xff, 0xfb, 0x90]), Buffer.alloc(80, 0x48)]);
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

  // --- fallback: ElevenLabs 402 -> HeyGen :free mp3, fallback header ---
  fetchCalls = [];
  fetchImpl = async (url) => {
    if (url === SPEECH_URL) return stubAudio(200, HG_MP3);
    return stubJson(402, { detail: { message: 'quota_exceeded' } });
  };
  r = await fn.handler(postEvent({ voice_id: ROGER, text: 'Hi, I am Sam.' }));
  check('fallback 402: -> 200 audio/mpeg', r.statusCode === 200 && r.headers['Content-Type'] === 'audio/mpeg', r.statusCode);
  check('fallback 402: X-Voice-Provider heygen-voice-fallback', r.headers['X-Voice-Provider'] === 'heygen-voice-fallback', r.headers['X-Voice-Provider']);
  check('fallback 402: fallback body is the HeyGen audio', Buffer.from(r.body, 'base64').equals(HG_MP3), 'body is not the fallback audio');
  check('fallback 402: posts to /audio/speech with the :free model', (() => {
    const fb = fetchCalls.find((c) => c.url === SPEECH_URL);
    if (!fb) return false;
    const sent = JSON.parse(fb.opts.body);
    return sent.model === 'heygen/heygen-voice-1-turbo:free'
      && sent.voice === 'bram'
      && sent.response_format === 'mp3'
      && sent.input === 'Hi, I am Sam.';
  })(), fetchCalls.map((c) => c.url));
  check('fallback: bare paid slug is NEVER used', !fetchCalls.some((c) => {
    try { return JSON.parse(c.opts.body).model === 'heygen/heygen-voice-1-turbo'; } catch (e) { return false; }
  }));

  // --- fallback: ElevenLabs 401 -> fallback too ---
  fetchCalls = [];
  fetchImpl = async (url) => {
    if (url === SPEECH_URL) return stubAudio(200, HG_MP3);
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
      if (url === SPEECH_URL) return stubAudio(200, HG_MP3);
      return stubJson(status, { detail: { message: 'elevenlabs said no' } });
    };
    r = await fn.handler(postEvent({ voice_id: ROGER, text: 'Hi, I am Sam.' }));
    check('fallback ' + status + ': -> 200 via HeyGen, fallback header', r.statusCode === 200 && r.headers['X-Voice-Provider'] === 'heygen-voice-fallback', r.statusCode);
  }

  // --- fallback also fails -> 502 WITH the upstream error surfaced ---
  fetchCalls = [];
  fetchImpl = async (url) => {
    if (url === SPEECH_URL) return stubJson(402, { error: { message: 'no credit' } });
    return stubJson(500, { detail: { message: 'quota_exceeded' } });
  };
  r = await fn.handler(postEvent({ voice_id: ROGER, text: 'Hi, I am Sam.' }));
  check('ElevenLabs 500 + fallback fails -> 502 with upstream detail', r.statusCode === 502 && JSON.parse(r.body).detail && JSON.parse(r.body).detail.indexOf('HTTP 500') !== -1 && JSON.parse(r.body).detail.indexOf('quota_exceeded') !== -1, r.body.slice(0, 200));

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
