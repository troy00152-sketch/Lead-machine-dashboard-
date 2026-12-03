// cc-heygen-avatar-regression.js — offline regression for
// cc-heygen-avatar.js (talking-head clips). No network, no real
// key: fetch is stubbed, the key is a fake TEST value, the Blobs
// store is an in-memory fake injected via _test.setStore.
// Run: node cc-heygen-avatar-regression.js
'use strict';

const crypto = require('crypto');
const fn = require('./netlify/functions/cc-heygen-avatar');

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

const PHOTO = 'data:image/jpeg;base64,' + Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(50, 0x41)]).toString('base64');
const AUDIO = 'data:audio/mpeg;base64,' + Buffer.alloc(100, 0x42).toString('base64');
const JOB_ID = 'gen-vid-1789738314-AbCdEfGhIjKlMnOpQrSt';
const POLLING = 'https://eu.openrouter.ai/api/v1/videos/' + JOB_ID;

async function main() {
  const realKey = process.env.OPENROUTER_API_KEY;

  // --- unit: parseDataUri ---
  check('parseDataUri: jpeg ok', (() => { const p = fn._test.parseDataUri(PHOTO); return p && p.mime === 'image/jpeg' && p.buf.length > 0; })());
  check('parseDataUri: audio mpeg ok', (() => { const p = fn._test.parseDataUri(AUDIO); return p && p.mime === 'audio/mpeg'; })());
  check('parseDataUri: parses any data URI (mime gate is the caller)', fn._test.parseDataUri('data:text/plain;base64,aGVsbG8=') !== null); // parses, mime gate is the caller's job
  check('parseDataUri: garbage rejected', fn._test.parseDataUri('not-a-data-uri') === null);
  check('validJobId: gen-vid shape', fn._test.validJobId(JOB_ID) === true && fn._test.validJobId('job-abc123') === false);

  // --- handler: no key -> 503 ---
  delete process.env.OPENROUTER_API_KEY;
  fetchCalls = [];
  let r = await fn.handler(postEvent({ action: 'submit', photo: PHOTO, audio: AUDIO, audioSeconds: 5 }));
  check('no key -> 503 not_configured', r.statusCode === 503 && JSON.parse(r.body).status === 'not_configured', r.statusCode);
  check('no key -> no fetch call', fetchCalls.length === 0);

  // --- handler: no admin cookie -> 401 ---
  process.env.OPENROUTER_API_KEY = 'test-key';
  r = await fn.handler(postEvent({ action: 'submit', photo: PHOTO, audio: AUDIO, audioSeconds: 5 }, false));
  check('no admin cookie -> 401', r.statusCode === 401, r.statusCode);

  // --- handler: validation guards (no fetch) ---
  const store = fakeStore();
  fn._test.setStore(store);
  fetchCalls = [];
  r = await fn.handler(postEvent({ action: 'submit', photo: PHOTO, audio: AUDIO, audioSeconds: 61 }));
  check('audio over 60s -> 400, no fetch', r.statusCode === 400 && fetchCalls.length === 0, r.statusCode);
  r = await fn.handler(postEvent({ action: 'submit', photo: PHOTO, audio: AUDIO }));
  check('missing audioSeconds -> 400', r.statusCode === 400, r.statusCode);
  r = await fn.handler(postEvent({ action: 'submit', photo: PHOTO, audio: AUDIO, audioSeconds: 5, resolution: '4K' }));
  check('bad resolution -> 400', r.statusCode === 400, r.statusCode);
  r = await fn.handler(postEvent({ action: 'submit', photo: 'data:image/gif;base64,R0lGODdh', audio: AUDIO, audioSeconds: 5 }));
  check('gif photo -> 400', r.statusCode === 400, r.statusCode);
  r = await fn.handler(postEvent({ action: 'submit', photo: PHOTO, audio: 'https://example.com/speech.mp3', audioSeconds: 5 }));
  check('audio as plain URL (not data URI) -> 400', r.statusCode === 400, r.statusCode);
  check('validation guards made no fetch calls', fetchCalls.length === 0);

  // --- handler: submit 202 -> job stored, cost estimate right ---
  fetchCalls = [];
  fetchImpl = async () => stubJson(202, {
    generation_id: JOB_ID, id: JOB_ID, polling_url: POLLING, status: 'pending',
  });
  r = await fn.handler(postEvent({
    action: 'submit', photo: PHOTO, audio: AUDIO, audioSeconds: 5,
    prompt: 'Smile and wave.', face: 'roger', title: 'Sam intro',
  }));
  const b = JSON.parse(r.body);
  check('submit 202 -> 200 ok', r.statusCode === 200 && b.status === 'ok' && b.jobId === JOB_ID, r.body.slice(0, 200));
  check('submit: posts to /api/v1/videos (not chat)', fetchCalls.length === 1 && fetchCalls[0].url === 'https://openrouter.ai/api/v1/videos', fetchCalls.map((c) => c.url));
  check('submit: body has model + image/audio refs + 1080p', (() => {
    const sent = JSON.parse(fetchCalls[0].opts.body);
    return sent.model === 'heygen/heygen-avatar-6-turbo'
      && sent.resolution === '1080p'
      && sent.input_references.length === 2
      && sent.input_references[0].type === 'image_url'
      && sent.input_references[1].type === 'audio_url'
      && sent.provider.options.heygen.motion_expressiveness === 'default';
  })());
  check('submit: 5s @1080p estimates $0.25', b.estimatedCostUsd === 0.25, b.estimatedCostUsd);
  check('submit: job record stored', (() => {
    const rec = JSON.parse(store._map.get('jobs/' + JOB_ID + '.json'));
    return rec.pollingUrl === POLLING && rec.estimatedCostUsd === 0.25 && rec.face === 'roger' && rec.kind === 'avatar';
  })());

  // --- handler: submit 402 -> no_credit ---
  fetchImpl = async () => stubJson(402, { error: { message: 'Insufficient credits', code: 402 } });
  r = await fn.handler(postEvent({ action: 'submit', photo: PHOTO, audio: AUDIO, audioSeconds: 5 }));
  check('submit 402 -> no_credit', r.statusCode === 402 && JSON.parse(r.body).status === 'no_credit', r.statusCode);

  // --- handler: status pending -> progress passthrough ---
  fetchCalls = [];
  fetchImpl = async (url) => {
    if (url === POLLING) return stubJson(200, { id: JOB_ID, status: 'in_progress', status_detail: 'generating', progress: 42 });
    return stubJson(404, { error: 'unexpected url ' + url });
  };
  r = await fn.handler(postEvent({ action: 'status', jobId: JOB_ID }));
  const s1 = JSON.parse(r.body);
  check('status in_progress -> progress 42', r.statusCode === 200 && s1.jobStatus === 'in_progress' && s1.progress === 42, r.body.slice(0, 200));
  check('status: polls the returned polling_url', fetchCalls.length === 1 && fetchCalls[0].url === POLLING, fetchCalls.map((c) => c.url));

  // --- handler: status completed -> videoUrl + cost + backup copy ---
  fetchImpl = async (url) => {
    if (url === POLLING) {
      return stubJson(200, {
        id: JOB_ID, status: 'completed',
        urls: ['https://openrouter.ai/api/v1/videos/' + JOB_ID + '/content?sig=test'],
        unsigned_urls: ['https://eu.openrouter.ai/api/v1/videos/' + JOB_ID + '/content'],
        expires_at: 1799999999, usage: { cost: 0.25, is_byok: false },
      });
    }
    return stubBytes(200, Buffer.from('fake-mp4-bytes'));
  };
  r = await fn.handler(postEvent({ action: 'status', jobId: JOB_ID }));
  const s2 = JSON.parse(r.body);
  check('status completed -> videoUrl + cost $0.25', r.statusCode === 200 && s2.jobStatus === 'completed' && s2.videoUrl && s2.videoUrl.indexOf('sig=test') !== -1 && s2.cost_usd === 0.25, r.body.slice(0, 240));
  check('status completed -> backup clip stored', s2.storedCopy === true && store._map.has('clips/' + JOB_ID + '.mp4'), s2);

  // --- handler: terminal record answers without re-polling ---
  fetchCalls = [];
  r = await fn.handler(postEvent({ action: 'status', jobId: JOB_ID }));
  const s3 = JSON.parse(r.body);
  check('completed record -> no re-poll', r.statusCode === 200 && s3.jobStatus === 'completed' && fetchCalls.length === 0, r.body.slice(0, 160));

  // --- status completed with NO signed urls + stored copy -> download URL ---
  // (Dec 3, 2026) same hole as cc-heygen-video: OpenRouter only
  // returns urls "when the stored copy exists", so a finished job
  // can come back with urls: [] while the backup copy is stored.
  const JOB3 = 'gen-vid-1789738600-QqWwEeRrTtYyUuIiOoPp';
  const POLLING3 = 'https://eu.openrouter.ai/api/v1/videos/' + JOB3;
  const UNSIGNED3 = POLLING3 + '/content';
  await store.set('jobs/' + JOB3 + '.json', JSON.stringify({
    jobId: JOB3, pollingUrl: POLLING3, status: 'pending',
    resolution: '1080p', createdAt: '2026-12-03T04:00:00.000Z', updatedAt: '2026-12-03T04:00:00.000Z',
  }));
  fetchImpl = async (url) => {
    if (url === POLLING3) {
      return stubJson(200, { id: JOB3, status: 'completed', urls: [], unsigned_urls: [UNSIGNED3], expires_at: 1799999999, usage: { cost: 0.25, is_byok: false } });
    }
    return stubBytes(200, Buffer.from('fake-mp4-bytes'));
  };
  r = await fn.handler(postEvent({ action: 'status', jobId: JOB3 }));
  const s5 = JSON.parse(r.body);
  check('status completed, no urls + stored copy -> download URL', r.statusCode === 200 && s5.jobStatus === 'completed' && s5.videoUrl === '/.netlify/functions/cc-heygen-avatar?action=download&job=' + JOB3 && s5.storedCopy === true, r.body.slice(0, 240));
  // Terminal record with stored copy but no videoUrl -> same URL, no re-poll.
  await store.set('clips/' + JOB3 + '.mp4', Buffer.from('fake-mp4-bytes'));
  await store.set('jobs/' + JOB3 + '.json', JSON.stringify({
    jobId: JOB3, pollingUrl: POLLING3, status: 'completed', videoUrl: null, storedCopy: true,
    resolution: '1080p', createdAt: '2026-12-03T04:00:00.000Z', updatedAt: '2026-12-03T04:00:00.000Z',
  }));
  fetchCalls = [];
  r = await fn.handler(postEvent({ action: 'status', jobId: JOB3 }));
  const s6 = JSON.parse(r.body);
  check('completed record, no videoUrl + stored copy -> download URL, no re-poll', r.statusCode === 200 && s6.jobStatus === 'completed' && s6.videoUrl === '/.netlify/functions/cc-heygen-avatar?action=download&job=' + JOB3 && fetchCalls.length === 0, r.body.slice(0, 240));

  // --- fix round 3: completed with NO urls AND no stored copy ---
  // Same hole as cc-heygen-video: a finished job with urls: [] and
  // a failed backup is done but unplayable. The status call must
  // say so (videoMissing + error), never "Still rendering", and
  // must persist the unsigned URL for a later retry.
  const JOB4 = 'gen-vid-1789738700-MmNnBbVvCcXxZzAaSsDd';
  const POLLING4 = 'https://eu.openrouter.ai/api/v1/videos/' + JOB4;
  const UNSIGNED4 = POLLING4 + '/content';
  await store.set('jobs/' + JOB4 + '.json', JSON.stringify({
    jobId: JOB4, pollingUrl: POLLING4, status: 'pending',
    resolution: '1080p', createdAt: '2026-12-03T03:00:00.000Z',
  }));
  fetchImpl = async (url) => {
    if (url === POLLING4) {
      return stubJson(200, { id: JOB4, status: 'completed', urls: [], unsigned_urls: [UNSIGNED4], expires_at: 1799999999, usage: { cost: 0.25, is_byok: false } });
    }
    if (url === UNSIGNED4) return stubJson(404, {});
    return stubJson(404, {});
  };
  fetchCalls = [];
  r = await fn.handler(postEvent({ action: 'status', jobId: JOB4 }));
  let s7 = JSON.parse(r.body);
  check('completed, no urls + backup fails -> videoMissing + error', r.statusCode === 200 && s7.jobStatus === 'completed' && s7.videoUrl === null && s7.videoMissing === true && /unavailable/.test(s7.error || ''), r.body.slice(0, 240));
  check('completed-no-video: unsigned URL persisted on the record', (() => { const rec = JSON.parse(store._map.get('jobs/' + JOB4 + '.json').toString('utf8')); return rec.unsignedUrl === UNSIGNED4; })());
  // Cached completed-no-video record WITH a persisted unsigned URL
  // -> the status call retries the backup and recovers a URL.
  await store.set('jobs/' + JOB4 + '.json', JSON.stringify({
    jobId: JOB4, pollingUrl: POLLING4, status: 'completed',
    videoUrl: null, storedCopy: false, unsignedUrl: UNSIGNED4,
    resolution: '1080p', createdAt: '2026-12-03T03:00:00.000Z',
  }));
  fetchImpl = async (url) => {
    if (url === UNSIGNED4) return stubBytes(200, Buffer.from('fake-mp4-bytes'));
    return stubJson(404, {});
  };
  fetchCalls = [];
  r = await fn.handler(postEvent({ action: 'status', jobId: JOB4 }));
  const s8 = JSON.parse(r.body);
  check('completed record + persisted unsigned URL -> backup retry recovers download URL', r.statusCode === 200 && s8.jobStatus === 'completed' && s8.videoUrl === '/.netlify/functions/cc-heygen-avatar?action=download&job=' + JOB4 && s8.storedCopy === true, r.body.slice(0, 240));
  // Cached completed-no-video record with NO unsigned URL (a
  // pre-fix record) -> honest videoMissing, no re-poll, no fetch.
  const JOB5 = 'gen-vid-1789738800-KkLlMmNnOoPpQqRrSsTt';
  await store.set('jobs/' + JOB5 + '.json', JSON.stringify({
    jobId: JOB5, status: 'completed', videoUrl: null, storedCopy: false,
    resolution: '1080p', createdAt: new Date(Date.now() - 47 * 60000).toISOString(),
  }));
  fetchCalls = [];
  r = await fn.handler(postEvent({ action: 'status', jobId: JOB5 }));
  const s9 = JSON.parse(r.body);
  check('completed record, no video + no unsigned URL -> videoMissing, no fetch', r.statusCode === 200 && s9.jobStatus === 'completed' && s9.videoMissing === true && /unavailable/.test(s9.error || '') && fetchCalls.length === 0, r.body.slice(0, 240));
  // Stale in-flight job: pending 47 min -> ageMinutes + stale.
  const JOB6 = 'gen-vid-1789738900-ZzAaBbCcDdEeFfGgHhIi';
  const POLLING6 = 'https://eu.openrouter.ai/api/v1/videos/' + JOB6;
  await store.set('jobs/' + JOB6 + '.json', JSON.stringify({
    jobId: JOB6, pollingUrl: POLLING6, status: 'pending',
    resolution: '1080p', createdAt: new Date(Date.now() - 47 * 60000).toISOString(),
  }));
  fetchImpl = async (url) => {
    if (url === POLLING6) return stubJson(200, { id: JOB6, status: 'in_progress', progress: 42 });
    return stubJson(404, {});
  };
  r = await fn.handler(postEvent({ action: 'status', jobId: JOB6 }));
  const s10 = JSON.parse(r.body);
  check('stale in-flight job -> ageMinutes 47 + stale true', r.statusCode === 200 && s10.jobStatus === 'in_progress' && s10.ageMinutes === 47 && s10.stale === true && s10.progress === 42, r.body.slice(0, 200));

  // --- handler: status failed ---
  const JOB2 = 'gen-vid-1789738315-ZzYyXxWwVvUuTtSsRrQq';
  store._map.set('jobs/' + JOB2 + '.json', JSON.stringify({
    jobId: JOB2, pollingUrl: 'https://eu.openrouter.ai/api/v1/videos/' + JOB2,
    status: 'pending', resolution: '1080p', createdAt: '2026-12-03T04:00:00.000Z', updatedAt: '2026-12-03T04:00:00.000Z',
  }));
  fetchImpl = async () => stubJson(200, { id: JOB2, status: 'failed', error: 'Provider rejected the audio track.' });
  r = await fn.handler(postEvent({ action: 'status', jobId: JOB2 }));
  const s4 = JSON.parse(r.body);
  check('status failed -> jobStatus failed + error', r.statusCode === 200 && s4.jobStatus === 'failed' && /audio track/.test(s4.error || ''), r.body.slice(0, 200));

  // --- handler: list newest first ---
  // (Dec 3) 3 clips now: JOB_ID + JOB3 (the no-urls stored-copy job
  // from the download-URL tests above) + JOB2.
  fetchCalls = [];
  r = await fn.handler(postEvent({ action: 'list' }));
  const l = JSON.parse(r.body);
  check('list -> 6 clips, newest first', r.statusCode === 200 && l.clips.length === 6 && l.clips[0].jobId === JOB_ID, l.clips.map((c) => c.jobId));

  // --- handler: download serves the stored copy ---
  r = await fn.handler(getEvent({ action: 'download', job: JOB_ID }));
  check('download stored copy -> 200 video/mp4 base64', r.statusCode === 200 && r.headers['Content-Type'] === 'video/mp4' && r.isBase64Encoded === true, r.statusCode);

  // --- handler: GET selftest (key present) -> 200, no fetch ---
  fetchCalls = [];
  r = await fn.handler(getEvent({ selftest: '1' }));
  const sb = JSON.parse(r.body);
  check('selftest -> 200, model + rates named, no fetch', r.statusCode === 200 && sb.selftest === true && sb.model === 'heygen/heygen-avatar-6-turbo' && sb.rates['1080p'] === 0.05 && fetchCalls.length === 0, r.body.slice(0, 200));
  delete process.env.OPENROUTER_API_KEY;
  r = await fn.handler(getEvent({ selftest: '1' }));
  check('selftest without key -> 503', r.statusCode === 503, r.statusCode);

  // --- cleanup ---
  fn._test.setStore(null);
  if (realKey === undefined) delete process.env.OPENROUTER_API_KEY;
  else process.env.OPENROUTER_API_KEY = realKey;

  console.log('cc-heygen-avatar-regression: ' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error('REGRESSION CRASH: ' + (e && e.stack || e)); process.exit(1); });
