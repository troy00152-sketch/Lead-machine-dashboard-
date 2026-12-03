// cc-scribe-regression.js — offline regression for cc-scribe.js
// (ElevenLabs Scribe v2 call transcripts). No network, no real
// key: fetch is stubbed, the key is a fake TEST value, the Blobs
// store is an in-memory fake injected via _test.setStore. The
// summarize / deal-check legs run through the real cc-model-router
// with a stubbed chat-completions response.
// Run: node cc-scribe-regression.js
'use strict';

const crypto = require('crypto');
const fn = require('./netlify/functions/cc-scribe');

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
function getEvent(qs) {
  return { httpMethod: 'GET', headers: { cookie: adminCookie() }, queryStringParameters: qs };
}

// ---- in-memory fake Blobs store ----
function fakeStore() {
  const m = new Map();
  return {
    _map: m,
    async get(key, opts) {
      if (!m.has(key)) throw new Error('not found');
      const v = m.get(key);
      if (opts && opts.type === 'json') return typeof v === 'string' ? JSON.parse(v) : v;
      if (opts && opts.type === 'arrayBuffer') return Buffer.isBuffer(v) ? v : Buffer.from(String(v));
      return v;
    },
    async set(key, value) { m.set(key, value); },
    async delete(key) { m.delete(key); },
    async list(opts) {
      const prefix = (opts && opts.prefix) || '';
      const blobsList = [];
      for (const k of m.keys()) if (k.startsWith(prefix)) blobsList.push({ key: k });
      return { blobs: blobsList };
    },
  };
}

// ---- stubbed fetch ----
let fetchCalls = [];
let fetchImpl = null;
global.fetch = async (url, opts) => {
  fetchCalls.push({ url, opts });
  return fetchImpl(url, opts);
};
function stubJson(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
    arrayBuffer: async () => Buffer.from(typeof body === 'string' ? body : JSON.stringify(body)),
  };
}
function stubBytes(status, buf) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => buf.toString('utf8'),
    arrayBuffer: async () => buf,
  };
}

const AUDIO = 'data:audio/mpeg;base64,' + Buffer.alloc(100, 0x42).toString('base64');
// (Fix round 2) the old suite used a fake recording.telnyx.com
// host that no real Telnyx URL ever has — which is why it never
// caught the download-shape bug. Real stored URLs are either the
// api.telnyx.com media shape or a pre-signed S3 link from the
// webhook (see classifyRecordingUrl).
const REC_URL = 'https://api.telnyx.com/v2/calls/cc-123/recordings/rec-abc.mp3';
const S3_URL = 'https://s3.amazonaws.com/telephony-recorder-prod/047e057e/2026-12-03/cc-123-1700000000.mp3?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Expires=600&X-Amz-Signature=abc123';
const S3_URL2 = 'https://s3.amazonaws.com/telephony-recorder-prod/047e057e/2026-12-03/cc-123-1700000000.mp3?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Expires=600&X-Amz-Signature=def456';
const RETRIEVE_URL = 'https://api.telnyx.com/v2/recordings/rec-abc-123';
const LIST_URL = 'https://api.telnyx.com/v2/recordings?filter%5Bcall_control_id%5D=cc-123'; // fix round 3: Telnyx has no /v2/calls/:id/recordings
const STT_URL = 'https://openrouter.ai/api/v1/audio/transcriptions';
const CHAT_URL = 'https://openrouter.ai/api/v1/chat/completions';
const TRANSCRIPT = 'Seller: Yes, I want eighty thousand and I can show it this week. Us: Can we call tomorrow at two? Seller: Yes, two works.';

function sttOk(text, cost) {
  return stubJson(200, { text, usage: { cost, audio_seconds: 5 } });
}
function chatOk(content) {
  return stubJson(200, {
    choices: [{ message: { role: 'assistant', content } }],
    usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 },
  });
}

async function main() {
  // --- unit: parseDataUri ---
  check('parseDataUri: mp3 ok', (() => { const p = fn._test.parseDataUri(AUDIO); return p && p.mime === 'audio/mpeg' && p.buf.length > 0; })());
  check('parseDataUri: garbage rejected', fn._test.parseDataUri('not-a-data-uri') === null);
  check('MAX_AUDIO_SECONDS is 240 (4 min cap)', fn._test.MAX_AUDIO_SECONDS === 240);

  // --- unit: classifyRecordingUrl (fix round 2) ---
  // The webhook's recording_urls.mp3 is a pre-signed S3 link, NOT
  // an api.telnyx.com URL — the old code sent Bearer to it and S3
  // 400d on "Only one auth mechanism allowed".
  check('classify: api.telnyx.com media URL -> telnyx-api', (() => { const c = fn._test.classifyRecordingUrl(REC_URL); return c && c.kind === 'telnyx-api'; })());
  check('classify: pre-signed S3 URL -> presigned', (() => { const c = fn._test.classifyRecordingUrl(S3_URL); return c && c.kind === 'presigned'; })());
  check('classify: fake recording.telnyx.com host -> refused (null)', fn._test.classifyRecordingUrl('https://recording.telnyx.com/test-call.mp3') === null);
  check('classify: http (not https) -> refused (null)', fn._test.classifyRecordingUrl('http://api.telnyx.com/v2/calls/x/recordings/y.mp3') === null);
  check('classify: garbage -> refused (null)', fn._test.classifyRecordingUrl('not-a-url') === null);
  check('classify: empty -> refused (null)', fn._test.classifyRecordingUrl('') === null);

  // --- handler: no key -> 503 ---
  delete process.env.OPENROUTER_API_KEY;
  fetchCalls = [];
  let r = await fn.handler(postEvent({ action: 'transcribe', audio: AUDIO, audioSeconds: 5 }));
  check('no key -> 503 not_configured', r.statusCode === 503 && JSON.parse(r.body).status === 'not_configured', r.statusCode);
  check('no key -> no fetch call', fetchCalls.length === 0);

  // --- handler: no admin cookie -> 401 ---
  process.env.OPENROUTER_API_KEY = 'sk-or-v1-TEST';
  r = await fn.handler(postEvent({ action: 'transcribe', audio: AUDIO, audioSeconds: 5 }, false));
  check('no admin cookie -> 401', r.statusCode === 401, r.statusCode);

  // --- handler: transcribe validation guards (no fetch) ---
  const store = fakeStore();
  fn._test.setStore(store);
  fetchCalls = [];
  r = await fn.handler(postEvent({ action: 'transcribe' }));
  check('no audio, no recordingId -> 400', r.statusCode === 400, r.statusCode);
  r = await fn.handler(postEvent({ action: 'transcribe', audio: AUDIO }));
  check('missing audioSeconds -> 400', r.statusCode === 400, r.statusCode);
  r = await fn.handler(postEvent({ action: 'transcribe', audio: AUDIO, audioSeconds: 241 }));
  check('audio over 240s -> 400 (4-min cap)', r.statusCode === 400, r.statusCode);
  r = await fn.handler(postEvent({ action: 'transcribe', audio: 'data:image/jpeg;base64,/9j/', audioSeconds: 5 }));
  check('image as audio -> 400', r.statusCode === 400, r.statusCode);
  r = await fn.handler(postEvent({ action: 'transcribe', recordingId: 'missing-id' }));
  check('unknown recordingId -> 400', r.statusCode === 400, r.statusCode);
  check('validation guards made no fetch calls', fetchCalls.length === 0);

  // --- handler: transcribe ad-hoc success ---
  fetchCalls = [];
  fetchImpl = async (url) => {
    if (url === STT_URL) return sttOk(TRANSCRIPT, 0.00031);
    return stubJson(404, {});
  };
  r = await fn.handler(postEvent({ action: 'transcribe', audio: AUDIO, audioSeconds: 5 }));
  let b = JSON.parse(r.body);
  check('transcribe ad-hoc -> 200 ok', r.statusCode === 200 && b.status === 'ok' && b.text === TRANSCRIPT, r.body.slice(0, 160));
  check('transcribe: posts to /audio/transcriptions (not chat)', fetchCalls.length === 1 && fetchCalls[0].url === STT_URL, fetchCalls.map((c) => c.url));
  check('transcribe: body has Scribe model + raw base64 (no data: prefix) + mp3', (() => {
    const sent = JSON.parse(fetchCalls[0].opts.body);
    return sent.model === 'elevenlabs/scribe-v2'
      && sent.input_audio.format === 'mp3'
      && typeof sent.input_audio.data === 'string'
      && sent.input_audio.data.indexOf('data:') !== 0
      && sent.response_format === 'json';
  })());
  check('transcribe: verbatim cost $0.00031', b.cost_usd === 0.00031, b.cost_usd);
  check('transcribe ad-hoc: not stored (no recording)', b.stored === false && b.recordingId === null, b);

  // --- handler: transcribe with diarization ---
  fetchCalls = [];
  fetchImpl = async () => sttOk(TRANSCRIPT, 0.00031);
  r = await fn.handler(postEvent({ action: 'transcribe', audio: AUDIO, audioSeconds: 5, diarize: true }));
  check('diarize -> verbose_json + diarize true', (() => {
    const sent = JSON.parse(fetchCalls[0].opts.body);
    return sent.response_format === 'verbose_json' && sent.diarize === true;
  })());

  // --- handler: transcribe 402 -> 402 no_credit ---
  fetchImpl = async () => stubJson(402, { error: { message: 'insufficient credits' } });
  r = await fn.handler(postEvent({ action: 'transcribe', audio: AUDIO, audioSeconds: 5 }));
  check('402 -> 402 no_credit', r.statusCode === 402 && JSON.parse(r.body).status === 'no_credit', r.statusCode);

  // --- handler: transcribe empty text -> 502 ---
  fetchImpl = async () => stubJson(200, { text: '', usage: { cost: 0.0001 } });
  r = await fn.handler(postEvent({ action: 'transcribe', audio: AUDIO, audioSeconds: 5 }));
  check('empty transcript -> 502', r.statusCode === 502, r.statusCode);

  // --- handler: transcribe a stored recording (download + store) ---
  // Telnyx media downloads need the API key as a Bearer token
  // (Dec 3 fix — a bare GET 401s). The suite sets the TEST key here.
  process.env.TELNYX_API_KEY = 'sk-test-telnyx';
  await store.set('recordings', JSON.stringify({ recordings: [{
    id: 'cc-123', phone: '3175550100', name: 'Test Seller', market: 'indianapolis',
    at: Date.now(), durationSecs: 120, url: REC_URL, format: 'mp3', channels: 'single',
  }] }));
  fetchCalls = [];
  fetchImpl = async (url) => {
    if (url === REC_URL) return stubBytes(200, Buffer.alloc(500, 0x44));
    if (url === STT_URL) return sttOk(TRANSCRIPT, 0.00732);
    return stubJson(404, {});
  };
  r = await fn.handler(postEvent({ action: 'transcribe', recordingId: 'cc-123' }));
  b = JSON.parse(r.body);
  check('transcribe recording -> 200 ok, stored', r.statusCode === 200 && b.status === 'ok' && b.stored === true && b.recordingId === 'cc-123', r.body.slice(0, 160));
  check('transcribe recording: downloads the Telnyx URL first, then STT', fetchCalls.length === 2 && fetchCalls[0].url === REC_URL && fetchCalls[1].url === STT_URL, fetchCalls.map((c) => c.url));
  check('transcribe recording: download carries Bearer TELNYX_API_KEY', (() => {
    const dl = fetchCalls[0];
    return dl.opts && dl.opts.headers && dl.opts.headers.Authorization === 'Bearer sk-test-telnyx';
  })(), fetchCalls[0] && fetchCalls[0].opts && fetchCalls[0].opts.headers);
  const tmap = (await store.get('transcripts', { type: 'json' }).catch(() => null)) || {};
  check('transcript saved in cc-dialer transcripts map', tmap['cc-123'] && tmap['cc-123'].text === TRANSCRIPT && tmap['cc-123'].cost_usd === 0.00732, tmap['cc-123']);

  // --- handler: no Telnyx key -> fail closed, no bare download ---
  delete process.env.TELNYX_API_KEY;
  fetchCalls = [];
  r = await fn.handler(postEvent({ action: 'transcribe', recordingId: 'cc-123' }));
  check('no TELNYX_API_KEY -> 502 naming the missing key, no fetch', r.statusCode === 502 && JSON.parse(r.body).error.indexOf('TELNYX_API_KEY') !== -1 && fetchCalls.length === 0, r.body.slice(0, 200));
  process.env.TELNYX_API_KEY = 'sk-test-telnyx';

  // --- handler: recording over the 4-min cap -> 400, no download ---
  await store.set('recordings', JSON.stringify({ recordings: [{
    id: 'cc-long', phone: '3175550101', name: 'Long Call', market: 'indianapolis',
    at: Date.now(), durationSecs: 600, url: REC_URL, format: 'mp3',
  }] }));
  fetchCalls = [];
  r = await fn.handler(postEvent({ action: 'transcribe', recordingId: 'cc-long' }));
  check('10-min recording -> 400, no fetch', r.statusCode === 400 && fetchCalls.length === 0, r.statusCode);

  // --- handler: recording download fails -> 502 ---
  // (Restore cc-123: the over-cap test above replaced the box.)
  await store.set('recordings', JSON.stringify({ recordings: [{
    id: 'cc-123', phone: '3175550100', name: 'Test Seller', market: 'indianapolis',
    at: Date.now(), durationSecs: 120, url: REC_URL, format: 'mp3', channels: 'single',
  }, {
    id: 'cc-long', phone: '3175550101', name: 'Long Call', market: 'indianapolis',
    at: Date.now(), durationSecs: 600, url: REC_URL, format: 'mp3',
  }] }));
  fetchImpl = async (url) => {
    if (url === REC_URL) return stubBytes(404, Buffer.from('gone'));
    return stubJson(404, {});
  };
  r = await fn.handler(postEvent({ action: 'transcribe', recordingId: 'cc-123' }));
  check('recording download 404 -> 502', r.statusCode === 502, r.statusCode);

  // --- handler: record WITH recordingId resolves a FRESH link ---
  // (Fix round 2) the Recordings API mints a new download link, so
  // a transcribe hours after the call works. The fresh link is a
  // pre-signed S3 URL: it is fetched with NO Authorization header
  // (S3 400s on "Only one auth mechanism allowed" if one is sent).
  await store.set('recordings', JSON.stringify({ recordings: [{
    id: 'cc-123', phone: '3175550100', name: 'Test Seller', market: 'indianapolis',
    at: Date.now(), durationSecs: 120, url: S3_URL, recordingId: 'rec-abc-123', format: 'mp3', channels: 'single',
  }] }));
  fetchCalls = [];
  fetchImpl = async (url) => {
    if (url === RETRIEVE_URL) return stubJson(200, { data: { id: 'rec-abc-123', download_urls: { mp3: S3_URL } } });
    if (url === S3_URL) return stubBytes(200, Buffer.alloc(500, 0x44));
    if (url === STT_URL) return sttOk(TRANSCRIPT, 0.00732);
    return stubJson(404, {});
  };
  r = await fn.handler(postEvent({ action: 'transcribe', recordingId: 'cc-123' }));
  b = JSON.parse(r.body);
  check('transcribe with recordingId -> 200 ok, stored', r.statusCode === 200 && b.status === 'ok' && b.stored === true, r.body.slice(0, 160));
  check('transcribe with recordingId: retrieve first, then S3 download, then STT', fetchCalls.length === 3 && fetchCalls[0].url === RETRIEVE_URL && fetchCalls[1].url === S3_URL && fetchCalls[2].url === STT_URL, fetchCalls.map((c) => c.url));
  check('transcribe with recordingId: retrieve carries Bearer TELNYX_API_KEY', (() => {
    const c = fetchCalls[0];
    return c.opts && c.opts.headers && c.opts.headers.Authorization === 'Bearer sk-test-telnyx';
  })());
  check('transcribe with recordingId: S3 download carries NO Authorization header', (() => {
    const c = fetchCalls[1];
    return c.opts && c.opts.headers && !('Authorization' in c.opts.headers);
  })(), fetchCalls[1] && fetchCalls[1].opts && fetchCalls[1].opts.headers);

  // --- handler: old record (no recordingId), stored S3 link 400s
  // (expired 10-minute link) -> list-by-call recovers the id ->
  // retrieve -> download -> STT. This is the live Dec 3 failure:
  // two real recordings 400d on the stored link with Bearer sent.
  await store.set('recordings', JSON.stringify({ recordings: [{
    id: 'cc-123', phone: '3175550100', name: 'Test Seller', market: 'indianapolis',
    at: Date.now(), durationSecs: 120, url: S3_URL, format: 'mp3', channels: 'single',
  }] }));
  fetchCalls = [];
  fetchImpl = async (url) => {
    if (url === S3_URL) return stubBytes(400, Buffer.from('<Error><Code>InvalidArgument</Code></Error>'));
    if (url === LIST_URL) return stubJson(200, { data: [{ id: 'rec-abc-123', call_control_id: 'cc-123' }] });
    if (url === RETRIEVE_URL) return stubJson(200, { data: { id: 'rec-abc-123', download_urls: { mp3: S3_URL2 } } });
    if (url === S3_URL2) return stubBytes(200, Buffer.alloc(500, 0x44));
    if (url === STT_URL) return sttOk(TRANSCRIPT, 0.00732);
    return stubJson(404, {});
  };
  r = await fn.handler(postEvent({ action: 'transcribe', recordingId: 'cc-123' }));
  b = JSON.parse(r.body);
  check('expired stored link recovers via list-by-call -> 200 ok', r.statusCode === 200 && b.status === 'ok' && b.stored === true, r.body.slice(0, 160));
  check('recovery: dead S3 link tried first, then list, retrieve, download, STT', (() => {
    const urls = fetchCalls.map((c) => c.url);
    return urls[0] === S3_URL && urls[1] === LIST_URL && urls[2] === RETRIEVE_URL && urls[3] === S3_URL2 && urls[4] === STT_URL;
  })(), fetchCalls.map((c) => c.url));
  check('recovery: list-by-call carries Bearer', (() => {
    const c = fetchCalls.find((x) => x.url === LIST_URL);
    return c && c.opts && c.opts.headers && c.opts.headers.Authorization === 'Bearer sk-test-telnyx';
  })());
  check('recovery: both S3 downloads carry NO Authorization header', fetchCalls.filter((c) => c.url === S3_URL || c.url === S3_URL2).every((c) => c.opts && c.opts.headers && !('Authorization' in c.opts.headers)));
  check('recovery: never calls the bogus /v2/calls/:id/recordings path', !fetchCalls.some((c) => c.url === 'https://api.telnyx.com/v2/calls/cc-123/recordings'), fetchCalls.map((c) => c.url));

  // --- handler: list returns several recordings -> prefer completed ---
  // (fix round 3) a call can carry a failed/partial recording plus
  // the good one; recovery must pick the completed id, not the first.
  fetchCalls = [];
  fetchImpl = async (url) => {
    if (url === S3_URL) return stubBytes(400, Buffer.from('<Error><Code>InvalidArgument</Code></Error>'));
    if (url === LIST_URL) return stubJson(200, { data: [{ id: 'rec-failed', call_control_id: 'cc-123', status: 'failed' }, { id: 'rec-abc-123', call_control_id: 'cc-123', status: 'completed' }], meta: { total_results: 2 } });
    if (url === RETRIEVE_URL) return stubJson(200, { data: { id: 'rec-abc-123', download_urls: { mp3: S3_URL2 } } });
    if (url === S3_URL2) return stubBytes(200, Buffer.alloc(500, 0x44));
    if (url === STT_URL) return sttOk(TRANSCRIPT, 0.00732);
    return stubJson(404, {});
  };
  r = await fn.handler(postEvent({ action: 'transcribe', recordingId: 'cc-123' }));
  check('recovery prefers the completed recording id', r.statusCode === 200 && fetchCalls.some((c) => c.url === RETRIEVE_URL), r.body.slice(0, 160));

  // --- handler: stored S3 link 403s (the live Dec 3 02:57 failure:
  // expired signature) -> same recovery path as a 400 ---
  fetchCalls = [];
  fetchImpl = async (url) => {
    if (url === S3_URL) return stubBytes(403, Buffer.from('<Error><Code>SignatureDoesNotMatch</Code></Error>'));
    if (url === LIST_URL) return stubJson(200, { data: [{ id: 'rec-abc-123', call_control_id: 'cc-123', status: 'completed' }] });
    if (url === RETRIEVE_URL) return stubJson(200, { data: { id: 'rec-abc-123', download_urls: { mp3: S3_URL2 } } });
    if (url === S3_URL2) return stubBytes(200, Buffer.alloc(500, 0x44));
    if (url === STT_URL) return sttOk(TRANSCRIPT, 0.00732);
    return stubJson(404, {});
  };
  r = await fn.handler(postEvent({ action: 'transcribe', recordingId: 'cc-123' }));
  b = JSON.parse(r.body);
  check('expired stored link 403 recovers via list-by-call -> 200 ok', r.statusCode === 200 && b.status === 'ok' && b.stored === true, r.body.slice(0, 160));
  check('403 recovery: list-by-call runs (not an early return)', fetchCalls.some((c) => c.url === LIST_URL), fetchCalls.map((c) => c.url));

  // --- handler: expired stored link + no recording for the call ---
  fetchImpl = async (url) => {
    if (url === S3_URL) return stubBytes(400, Buffer.from('<Error><Code>InvalidArgument</Code></Error>'));
    if (url === LIST_URL) return stubJson(200, { data: [] });
    return stubJson(404, {});
  };
  r = await fn.handler(postEvent({ action: 'transcribe', recordingId: 'cc-123' }));
  check('expired link + nothing on the call -> 502 naming the expiry', r.statusCode === 502 && JSON.parse(r.body).error.indexOf('expired') !== -1, r.body.slice(0, 200));

  // --- handler: retrieve 404 -> 502 naming Telnyx ---
  await store.set('recordings', JSON.stringify({ recordings: [{
    id: 'cc-123', phone: '3175550100', name: 'Test Seller', market: 'indianapolis',
    at: Date.now(), durationSecs: 120, url: S3_URL, recordingId: 'rec-gone', format: 'mp3',
  }] }));
  fetchImpl = async (url) => {
    if (url === 'https://api.telnyx.com/v2/recordings/rec-gone') return stubJson(404, { errors: [{ code: 'not_found' }] });
    return stubJson(404, {});
  };
  r = await fn.handler(postEvent({ action: 'transcribe', recordingId: 'cc-123' }));
  check('retrieve 404 -> 502 naming Telnyx', r.statusCode === 502 && JSON.parse(r.body).error.indexOf('no longer on Telnyx') !== -1, r.body.slice(0, 200));

  // Restore the two-record box the list test below expects (the
  // blocks above replaced it with single-record fixtures).
  await store.set('recordings', JSON.stringify({ recordings: [{
    id: 'cc-123', phone: '3175550100', name: 'Test Seller', market: 'indianapolis',
    at: Date.now(), durationSecs: 120, url: REC_URL, format: 'mp3', channels: 'single',
  }, {
    id: 'cc-long', phone: '3175550101', name: 'Long Call', market: 'indianapolis',
    at: Date.now(), durationSecs: 600, url: REC_URL, format: 'mp3',
  }] }));

  // --- handler: job summarize on a passed transcript ---
  fetchCalls = [];
  fetchImpl = async (url) => {
    if (url === CHAT_URL) return chatOk('Seller wants $80,000 and can show the house this week.\nNext move: Call tomorrow at 2pm.');
    return stubJson(404, {});
  };
  r = await fn.handler(postEvent({ action: 'job', job: 'summarize', transcript: TRANSCRIPT }));
  b = JSON.parse(r.body);
  check('job summarize -> 200, two-line result', r.statusCode === 200 && b.status === 'ok' && b.job === 'summarize' && typeof b.result === 'string' && b.result.indexOf('Next move:') !== -1, r.body.slice(0, 200));
  check('job summarize: runs through the router (chat completions)', fetchCalls.length === 1 && fetchCalls[0].url === CHAT_URL, fetchCalls.map((c) => c.url));
  check('job summarize: first model is full Muse Spark', b.model === 'meta/muse-spark-1.3', b.model);
  check('job summarize: transcript passed as a call transcript, not a text thread', (() => {
    const sent = JSON.parse(fetchCalls[0].opts.body);
    const user = (sent.messages || []).find((m) => m.role === 'user');
    return user && user.content.indexOf('Seller call transcript:') === 0;
  })());

  // --- handler: job deal-check on a stored transcript (no re-transcribe) ---
  fetchCalls = [];
  fetchImpl = async (url) => {
    if (url === CHAT_URL) return chatOk('No flags — the numbers reconcile and nothing is missing.');
    return stubJson(404, {});
  };
  r = await fn.handler(postEvent({ action: 'job', job: 'deal-check', recordingId: 'cc-123' }));
  b = JSON.parse(r.body);
  check('job deal-check on stored transcript -> 200, no STT call', r.statusCode === 200 && b.status === 'ok' && fetchCalls.length === 1 && fetchCalls[0].url === CHAT_URL, r.body.slice(0, 160));

  // --- handler: job with no transcript -> 400; unknown job -> 400 ---
  r = await fn.handler(postEvent({ action: 'job', job: 'summarize' }));
  check('job with no transcript -> 400', r.statusCode === 400, r.statusCode);
  r = await fn.handler(postEvent({ action: 'job', job: 'loi-draft', transcript: TRANSCRIPT }));
  check('unknown job -> 400', r.statusCode === 400, r.statusCode);

  // --- handler: transcript fetch (stored text, no new model call) ---
  r = await fn.handler(postEvent({ action: 'transcript', recordingId: 'cc-123' }));
  b = JSON.parse(r.body);
  check('transcript action -> 200, stored text + cost', r.statusCode === 200 && b.text === TRANSCRIPT && b.cost_usd === 0.00732, r.body.slice(0, 160));
  r = await fn.handler(postEvent({ action: 'transcript', recordingId: 'cc-long' }));
  check('transcript for untranscribed recording -> 404', r.statusCode === 404, r.statusCode);
  r = await fn.handler(postEvent({ action: 'transcript' }));
  check('transcript with no recordingId -> 400', r.statusCode === 400, r.statusCode);

  // --- handler: list merges recordings + transcript flags ---
  fetchCalls = [];
  r = await fn.handler(postEvent({ action: 'list' }));
  b = JSON.parse(r.body);
  check('list -> 200 ok', r.statusCode === 200 && b.status === 'ok', r.statusCode);
  check('list: cc-123 transcribed, cc-long flagged overCap', (() => {
    const a = (b.recordings || []).find((x) => x.id === 'cc-123');
    const c = (b.recordings || []).find((x) => x.id === 'cc-long');
    return a && a.transcribed === true && c && c.overCap === true;
  })(), b.recordings);

  // --- handler: unknown action -> 400; GET selftest -> 200, $0 ---
  r = await fn.handler(postEvent({ action: 'explode' }));
  check('unknown action -> 400', r.statusCode === 400, r.statusCode);
  fetchCalls = [];
  r = await fn.handler(getEvent({ selftest: '1' }));
  b = JSON.parse(r.body);
  check('selftest -> 200, key configured, no fetch', r.statusCode === 200 && b.key_configured === true && fetchCalls.length === 0, r.body.slice(0, 160));
  r = await fn.handler(getEvent({}));
  check('GET without selftest -> 405', r.statusCode === 405, r.statusCode);

  console.log('cc-scribe: ' + passed + ' passed, ' + failed + ' failed');
  if (failed) process.exitCode = 1;
}

main().catch((e) => { console.error(e); process.exitCode = 1; });
