// cc-heygen-video-regression.js — offline regression for
// cc-heygen-video.js (HeyGen Video 1 clips). No network, no real
// key: fetch is stubbed, the key is a fake TEST value, the Blobs
// store is an in-memory fake injected via _test.setStore.
// Run: node cc-heygen-video-regression.js
'use strict';

const crypto = require('crypto');
const fn = require('./netlify/functions/cc-heygen-video');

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
const JOB_ID = 'gen-vid-1789738314-AbCdEfGhIjKlMnOpQrSt';
const POLLING = 'https://eu.openrouter.ai/api/v1/videos/' + JOB_ID;
const SIGNED = 'https://eu.openrouter.ai/api/v1/videos/' + JOB_ID + '/content';
const UNSIGNED = 'https://eu.openrouter.ai/api/v1/videos/' + JOB_ID + '/content?unsigned=1';

async function main() {
  // --- unit: rates + ids ---
  check('RATES: 480p $0.02/s (published)', fn._test.RATES['480p'] === 0.02, fn._test.RATES);
  check('RATES: 2K $0.075/s (published)', fn._test.RATES['2K'] === 0.075, fn._test.RATES);
  check('RATES: 1080p has NO published rate (estimate must be null)', fn._test.RATES['1080p'] === undefined, fn._test.RATES);
  check('parseDataUri: jpeg ok', (() => { const p = fn._test.parseDataUri(PHOTO); return p && p.mime === 'image/jpeg'; })());
  check('validJobId: gen-vid shape', fn._test.validJobId(JOB_ID) === true && fn._test.validJobId('job-abc123') === false);

  // --- handler: no key -> 503 ---
  delete process.env.OPENROUTER_API_KEY;
  fetchCalls = [];
  let r = await fn.handler(postEvent({ action: 'submit', prompt: 'A house tour.', duration: 5 }));
  check('no key -> 503 not_configured', r.statusCode === 503 && JSON.parse(r.body).status === 'not_configured', r.statusCode);
  check('no key -> no fetch call', fetchCalls.length === 0);

  // --- handler: no admin cookie -> 401 ---
  process.env.OPENROUTER_API_KEY = 'sk-or-v1-TEST';
  r = await fn.handler(postEvent({ action: 'submit', prompt: 'A house tour.', duration: 5 }, false));
  check('no admin cookie -> 401', r.statusCode === 401, r.statusCode);

  // --- handler: validation guards (no fetch) ---
  const store = fakeStore();
  fn._test.setStore(store);
  fetchCalls = [];
  r = await fn.handler(postEvent({ action: 'submit', prompt: '', duration: 5 }));
  check('empty prompt -> 400', r.statusCode === 400, r.statusCode);
  r = await fn.handler(postEvent({ action: 'submit', prompt: 'x'.repeat(1201), duration: 5 }));
  check('prompt over 1200 chars -> 400', r.statusCode === 400, r.statusCode);
  r = await fn.handler(postEvent({ action: 'submit', prompt: 'ok', duration: 4 }));
  check('duration 4s -> 400 (min 5)', r.statusCode === 400, r.statusCode);
  r = await fn.handler(postEvent({ action: 'submit', prompt: 'ok', duration: 31 }));
  check('duration 31s -> 400 (max 30)', r.statusCode === 400, r.statusCode);
  r = await fn.handler(postEvent({ action: 'submit', prompt: 'ok', duration: 5.5 }));
  check('fractional duration -> 400', r.statusCode === 400, r.statusCode);
  r = await fn.handler(postEvent({ action: 'submit', prompt: 'ok', duration: 5, resolution: '4K' }));
  check('bad resolution -> 400', r.statusCode === 400, r.statusCode);
  r = await fn.handler(postEvent({ action: 'submit', prompt: 'ok', duration: 5, aspect_ratio: '7:3' }));
  check('bad aspect_ratio -> 400', r.statusCode === 400, r.statusCode);
  r = await fn.handler(postEvent({ action: 'submit', prompt: 'ok', duration: 5, firstFrame: 'data:text/plain;base64,aGVsbG8=' }));
  check('non-image firstFrame -> 400', r.statusCode === 400, r.statusCode);
  check('validation guards made no fetch calls', fetchCalls.length === 0);

  // --- handler: submit prompt-only 5s @480p -> estimate $0.10 ---
  fetchCalls = [];
  fetchImpl = async () => stubJson(202, {
    generation_id: JOB_ID, id: JOB_ID, polling_url: POLLING, status: 'pending',
  });
  r = await fn.handler(postEvent({
    action: 'submit', prompt: 'A bright kitchen tour, slow pan.', duration: 5,
    resolution: '480p', aspect_ratio: '16:9', title: 'Kitchen tour',
  }));
  let b = JSON.parse(r.body);
  check('submit 202 -> 200 ok', r.statusCode === 200 && b.status === 'ok' && b.jobId === JOB_ID, r.body.slice(0, 200));
  check('submit: posts to /api/v1/videos (not chat)', fetchCalls.length === 1 && fetchCalls[0].url === 'https://openrouter.ai/api/v1/videos', fetchCalls.map((c) => c.url));
  check('submit: body has Video 1 model + duration + 480p, NO generate_audio, no frame_images', (() => {
    const sent = JSON.parse(fetchCalls[0].opts.body);
    return sent.model === 'heygen/heygen-video-1'
      && sent.duration === 5 && sent.resolution === '480p'
      && sent.aspect_ratio === '16:9' && !('generate_audio' in sent)
      && !sent.frame_images;
  })());
  check('submit: 5s @480p estimates $0.10', b.estimatedCostUsd === 0.1, b.estimatedCostUsd);
  const rec = JSON.parse(store._map.get('jobs/' + JOB_ID + '.json'));
  check('submit: job stored kind video + durationSeconds', rec.kind === 'video' && rec.durationSeconds === 5 && rec.pollingUrl === POLLING, rec);

  // --- handler: submit 5s @1080p -> estimate null (unpublished rate) ---
  fetchCalls = [];
  r = await fn.handler(postEvent({
    action: 'submit', prompt: 'A bright kitchen tour.', duration: 5, resolution: '1080p',
  }));
  b = JSON.parse(r.body);
  check('submit 1080p -> 200, estimatedCostUsd null (rate unpublished)', r.statusCode === 200 && b.estimatedCostUsd === null, r.body.slice(0, 160));

  // --- handler: submit with first frame -> frame_images shape ---
  fetchCalls = [];
  r = await fn.handler(postEvent({
    action: 'submit', prompt: 'Animate this house exterior.', duration: 5,
    resolution: '480p', firstFrame: PHOTO,
  }));
  b = JSON.parse(r.body);
  check('submit with firstFrame -> 200', r.statusCode === 200 && b.status === 'ok', r.statusCode);
  check('submit: frame_images carries first_frame + image_url', (() => {
    const sent = JSON.parse(fetchCalls[0].opts.body);
    return Array.isArray(sent.frame_images) && sent.frame_images.length === 1
      && sent.frame_images[0].frame_type === 'first_frame'
      && sent.frame_images[0].image_url && typeof sent.frame_images[0].image_url.url === 'string'
      && !sent.input_references;
  })());
  const rec2 = JSON.parse(store._map.get('jobs/' + JOB_ID + '.json'));
  check('submit: hasFirstFrame stored', rec2.hasFirstFrame === true, rec2.hasFirstFrame);

  // --- handler: generate_audio is NEVER sent (live 400, Dec 3) ---
  // heygen-video-1 rejects the field outright, so the function omits
  // it even when the caller asks for audio on — the prompt drives it.
  fetchCalls = [];
  r = await fn.handler(postEvent({
    action: 'submit', prompt: 'Silent b-roll.', duration: 5, generate_audio: false,
  }));
  check('submit generate_audio false -> field still omitted', (() => {
    const sent = JSON.parse(fetchCalls[0].opts.body);
    return !('generate_audio' in sent);
  })());
  fetchCalls = [];
  r = await fn.handler(postEvent({
    action: 'submit', prompt: 'Talking head.', duration: 5, generate_audio: true,
  }));
  check('submit generate_audio true -> field STILL omitted (model rejects it)', (() => {
    const sent = JSON.parse(fetchCalls[0].opts.body);
    return !('generate_audio' in sent);
  })());
  const rec3 = JSON.parse(store._map.get('jobs/' + JOB_ID + '.json'));
  check('submit: job record carries generateAudio false', rec3.generateAudio === false, rec3.generateAudio);

  // --- handler: 402 -> 402 no_credit; unreadable -> 502 ---
  fetchImpl = async () => stubJson(402, { error: { message: 'insufficient credits' } });
  r = await fn.handler(postEvent({ action: 'submit', prompt: 'ok', duration: 5 }));
  check('402 -> 402 no_credit', r.statusCode === 402 && JSON.parse(r.body).status === 'no_credit', r.statusCode);
  fetchImpl = async () => stubJson(202, { status: 'pending' });
  r = await fn.handler(postEvent({ action: 'submit', prompt: 'ok', duration: 5 }));
  check('no id/polling_url -> 502', r.statusCode === 502, r.statusCode);

  // --- handler: status in_progress -> 200, still rendering ---
  fetchImpl = async (url) => {
    if (url === POLLING) return stubJson(200, { status: 'in_progress', progress: 42, status_detail: 'generating' });
    return stubJson(404, {});
  };
  r = await fn.handler(postEvent({ action: 'status', jobId: JOB_ID }));
  b = JSON.parse(r.body);
  check('status in_progress -> 200, progress kept', r.statusCode === 200 && b.jobStatus === 'in_progress' && b.progress === 42, r.body.slice(0, 160));

  // --- handler: status completed -> videoUrl + verbatim cost + stored copy ---
  fetchImpl = async (url) => {
    if (url === POLLING) {
      return stubJson(200, {
        status: 'completed',
        urls: [SIGNED], unsigned_urls: [UNSIGNED],
        expires_at: 1789824714, usage: { cost: 0.1 },
      });
    }
    if (url === UNSIGNED) return stubBytes(200, Buffer.alloc(1000, 0x56));
    return stubJson(404, {});
  };
  r = await fn.handler(postEvent({ action: 'status', jobId: JOB_ID }));
  b = JSON.parse(r.body);
  check('status completed -> 200, videoUrl + cost $0.10', r.statusCode === 200 && b.jobStatus === 'completed' && b.videoUrl === SIGNED && b.cost_usd === 0.1, r.body.slice(0, 200));
  check('status completed: backup copy stored', b.storedCopy === true && store._map.has('clips/' + JOB_ID + '.mp4'), b.storedCopy);
  // Terminal record stays terminal — no second poll.
  fetchCalls = [];
  r = await fn.handler(postEvent({ action: 'status', jobId: JOB_ID }));
  check('completed record -> cached, no re-poll', r.statusCode === 200 && JSON.parse(r.body).jobStatus === 'completed' && fetchCalls.length === 0, fetchCalls.length);

  // --- status completed with NO signed urls + stored copy -> download URL ---
  // (Dec 3, 2026) OpenRouter only returns urls "when the stored copy
  // exists" — a finished job can come back with urls: [] while the
  // backup copy is stored. The page must get a playable URL, not
  // "Still rendering" forever (kitchen clip, 25 min after submit).
  const JOB3 = 'gen-vid-1789738600-QqWwEeRrTtYyUuIiOoPp';
  const POLLING3 = 'https://eu.openrouter.ai/api/v1/videos/' + JOB3;
  const UNSIGNED3 = POLLING3 + '/content?unsigned=1';
  await store.set('jobs/' + JOB3 + '.json', JSON.stringify({
    jobId: JOB3, kind: 'video', pollingUrl: POLLING3,
    status: 'pending', createdAt: new Date().toISOString(),
  }));
  fetchImpl = async (url) => {
    if (url === POLLING3) {
      return stubJson(200, { status: 'completed', urls: [], unsigned_urls: [UNSIGNED3], usage: { cost: 0.1 } });
    }
    if (url === UNSIGNED3) return stubBytes(200, Buffer.alloc(1000, 0x56));
    return stubJson(404, {});
  };
  r = await fn.handler(postEvent({ action: 'status', jobId: JOB3 }));
  b = JSON.parse(r.body);
  check('status completed, no urls + stored copy -> download URL', r.statusCode === 200 && b.jobStatus === 'completed' && b.videoUrl === '/.netlify/functions/cc-heygen-video?action=download&job=' + JOB3 && b.storedCopy === true, r.body.slice(0, 240));
  // Terminal record with stored copy but no videoUrl -> same URL, no re-poll.
  await store.set('clips/' + JOB3 + '.mp4', Buffer.alloc(1000, 0x56));
  await store.set('jobs/' + JOB3 + '.json', JSON.stringify({
    jobId: JOB3, kind: 'video', status: 'completed', videoUrl: null, storedCopy: true,
    createdAt: new Date().toISOString(),
  }));
  fetchCalls = [];
  r = await fn.handler(postEvent({ action: 'status', jobId: JOB3 }));
  b = JSON.parse(r.body);
  check('completed record, no videoUrl + stored copy -> download URL, no re-poll', r.statusCode === 200 && b.jobStatus === 'completed' && b.videoUrl === '/.netlify/functions/cc-heygen-video?action=download&job=' + JOB3 && fetchCalls.length === 0, r.body.slice(0, 240));

  // --- fix round 3: completed with NO urls AND no stored copy ---
  // (kitchen clip) the poll can finish with urls: [] and a failed
  // backup — the job is done but unplayable. The status call must
  // say so (videoMissing + error), never "Still rendering", and
  // must persist the unsigned URL for a later retry.
  const JOB4 = 'gen-vid-1789738700-MmNnBbVvCcXxZzAaSsDd';
  const POLLING4 = 'https://eu.openrouter.ai/api/v1/videos/' + JOB4;
  const UNSIGNED4 = POLLING4 + '/content?unsigned=1';
  await store.set('jobs/' + JOB4 + '.json', JSON.stringify({
    jobId: JOB4, kind: 'video', pollingUrl: POLLING4,
    status: 'pending', createdAt: new Date().toISOString(),
  }));
  fetchImpl = async (url) => {
    if (url === POLLING4) {
      return stubJson(200, { status: 'completed', urls: [], unsigned_urls: [UNSIGNED4], usage: { cost: 0.1 } });
    }
    if (url === UNSIGNED4) return stubJson(404, {});
    return stubJson(404, {});
  };
  fetchCalls = [];
  r = await fn.handler(postEvent({ action: 'status', jobId: JOB4 }));
  b = JSON.parse(r.body);
  check('completed, no urls + backup fails -> videoMissing + error', r.statusCode === 200 && b.jobStatus === 'completed' && b.videoUrl === null && b.videoMissing === true && /unavailable/.test(b.error || ''), r.body.slice(0, 240));
  check('completed-no-video: unsigned URL persisted on the record', (() => { const rec = JSON.parse(store._map.get('jobs/' + JOB4 + '.json').toString('utf8')); return rec.unsignedUrl === UNSIGNED4; })());
  // Cached completed-no-video record WITH a persisted unsigned URL
  // -> the status call retries the backup and recovers a URL.
  await store.set('jobs/' + JOB4 + '.json', JSON.stringify({
    jobId: JOB4, kind: 'video', pollingUrl: POLLING4,
    status: 'completed', videoUrl: null, storedCopy: false, unsignedUrl: UNSIGNED4,
    createdAt: new Date().toISOString(),
  }));
  fetchImpl = async (url) => {
    if (url === UNSIGNED4) return stubBytes(200, Buffer.alloc(1000, 0x56));
    return stubJson(404, {});
  };
  fetchCalls = [];
  r = await fn.handler(postEvent({ action: 'status', jobId: JOB4 }));
  b = JSON.parse(r.body);
  check('completed record + persisted unsigned URL -> backup retry recovers download URL', r.statusCode === 200 && b.jobStatus === 'completed' && b.videoUrl === '/.netlify/functions/cc-heygen-video?action=download&job=' + JOB4 && b.storedCopy === true, r.body.slice(0, 240));
  // Cached completed-no-video record with NO unsigned URL (the
  // kitchen clip's shape: pre-fix record) -> honest videoMissing,
  // no re-poll, no fetch at all.
  const JOB5 = 'gen-vid-1789738800-KkLlMmNnOoPpQqRrSsTt';
  await store.set('jobs/' + JOB5 + '.json', JSON.stringify({
    jobId: JOB5, kind: 'video', status: 'completed', videoUrl: null, storedCopy: false,
    createdAt: new Date(Date.now() - 47 * 60000).toISOString(),
  }));
  fetchCalls = [];
  r = await fn.handler(postEvent({ action: 'status', jobId: JOB5 }));
  b = JSON.parse(r.body);
  check('completed record, no video + no unsigned URL -> videoMissing, no fetch', r.statusCode === 200 && b.jobStatus === 'completed' && b.videoMissing === true && /unavailable/.test(b.error || '') && fetchCalls.length === 0, r.body.slice(0, 240));
  // Stale in-flight job: pending 47 min -> ageMinutes + stale.
  const JOB6 = 'gen-vid-1789738900-ZzAaBbCcDdEeFfGgHhIi';
  const POLLING6 = 'https://eu.openrouter.ai/api/v1/videos/' + JOB6;
  await store.set('jobs/' + JOB6 + '.json', JSON.stringify({
    jobId: JOB6, kind: 'video', pollingUrl: POLLING6,
    status: 'pending', createdAt: new Date(Date.now() - 47 * 60000).toISOString(),
  }));
  fetchImpl = async (url) => {
    if (url === POLLING6) return stubJson(200, { status: 'in_progress', progress: 42 });
    return stubJson(404, {});
  };
  r = await fn.handler(postEvent({ action: 'status', jobId: JOB6 }));
  b = JSON.parse(r.body);
  check('stale in-flight job -> ageMinutes 47 + stale true', r.statusCode === 200 && b.jobStatus === 'in_progress' && b.ageMinutes === 47 && b.stale === true && b.progress === 42, r.body.slice(0, 200));

  // --- handler: status failed -> terminal with error ---
  const JOB2 = 'gen-vid-1789738400-ZzYyXxWwVvUuTtSsRrQq';
  await store.set('jobs/' + JOB2 + '.json', JSON.stringify({
    jobId: JOB2, kind: 'video', pollingUrl: 'https://eu.openrouter.ai/api/v1/videos/' + JOB2,
    status: 'pending', createdAt: new Date().toISOString(),
  }));
  fetchImpl = async () => stubJson(200, { status: 'failed', error: 'provider error' });
  r = await fn.handler(postEvent({ action: 'status', jobId: JOB2 }));
  b = JSON.parse(r.body);
  check('status failed -> 200, jobStatus failed + error', r.statusCode === 200 && b.jobStatus === 'failed' && /provider error/.test(b.error || ''), r.body.slice(0, 160));
  r = await fn.handler(postEvent({ action: 'status', jobId: 'gen-vid-1-AAAAAAAAAAAAAAAAAAAA' }));
  check('status unknown job -> 404', r.statusCode === 404, r.statusCode);

  // --- handler: list newest first, both kinds ---
  await store.set('jobs/gen-vid-1789738500-AaBbCcDdEeFfGgHhIiJj.json', JSON.stringify({
    jobId: 'gen-vid-1789738500-AaBbCcDdEeFfGgHhIiJj', kind: 'avatar', status: 'completed',
    videoUrl: 'https://example.com/sam.mp4', createdAt: '2026-12-03T05:00:00.000Z',
  }));
  r = await fn.handler(postEvent({ action: 'list' }));
  b = JSON.parse(r.body);
  check('list -> 200 ok', r.statusCode === 200 && b.status === 'ok', r.statusCode);
  check('list: video + avatar jobs both present', Array.isArray(b.clips) && b.clips.some((c) => c.kind === 'video') && b.clips.some((c) => c.kind === 'avatar'), b.clips && b.clips.map((c) => c.kind));

  // --- handler: download stored copy / signed redirect / 404 ---
  r = await fn.handler(getEvent({ action: 'download', job: JOB_ID }));
  check('download stored copy -> 200 video/mp4 base64', r.statusCode === 200 && r.headers['Content-Type'] === 'video/mp4' && r.isBase64Encoded === true, r.statusCode);
  await store.delete('clips/' + JOB_ID + '.mp4');
  r = await fn.handler(getEvent({ action: 'download', job: JOB_ID }));
  check('download no copy -> 302 to signed URL', r.statusCode === 302 && r.headers.Location === SIGNED, r.statusCode);
  r = await fn.handler(getEvent({ action: 'download', job: JOB2 }));
  check('download failed job -> 404', r.statusCode === 404, r.statusCode);

  // --- handler: unknown action -> 400; GET selftest -> 200, $0 ---
  r = await fn.handler(postEvent({ action: 'explode' }));
  check('unknown action -> 400', r.statusCode === 400, r.statusCode);
  fetchCalls = [];
  r = await fn.handler(getEvent({ selftest: '1' }));
  b = JSON.parse(r.body);
  check('selftest -> 200, key configured, no fetch', r.statusCode === 200 && b.key_configured !== false && fetchCalls.length === 0, r.body.slice(0, 160));
  check('selftest: reports the model + published rates', b.model === 'heygen/heygen-video-1' && b.rates && b.rates['480p'] === 0.02, b.model);
  r = await fn.handler(getEvent({}));
  check('GET without selftest -> 405', r.statusCode === 405, r.statusCode);

  console.log('cc-heygen-video: ' + passed + ' passed, ' + failed + ' failed');
  if (failed) process.exitCode = 1;
}

main().catch((e) => { console.error(e); process.exitCode = 1; });
