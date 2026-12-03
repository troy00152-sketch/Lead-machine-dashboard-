// cc-recording-proxy-regression.js — offline regression for
// cc-recording-proxy.js (dialer recording playback). No network, no
// real key: fetch is stubbed, the key is a fake TEST value, the Blobs
// store is an in-memory fake injected via _test.setStore.
// Run: node cc-recording-proxy-regression.js
//
// Fix round 2 (Dec 3, 2026): the old suite's fake URLs are why the
// Scribe-class bug never got caught — it only ever fed the proxy
// api.telnyx.com URLs. Real stored recordings carry PRE-SIGNED S3
// links (https://s3.amazonaws.com/telephony-recorder-prod/...?
// X-Amz-..., 10-minute life), so this suite uses realistic ones:
// Bearer must NEVER be sent to S3, the Recordings API must resolve
// a fresh link first, and an expired link must recover via
// list-by-call. The S3 URLs below are synthetic (fake key id and
// signature) — they only ever hit the stubbed fetch.
'use strict';

const crypto = require('crypto');
const fn = require('./netlify/functions/cc-recording-proxy');

let passed = 0;
let failed = 0;
function check(name, cond, extra) {
  if (cond) { passed++; }
  else { failed++; console.log('FAIL: ' + name + (extra !== undefined ? ' — ' + JSON.stringify(extra) : '')); }
}

// ---- fake admin cookie (same HMAC as the function checks) ----
process.env.GATE_SECRET = 'test-gate-secret';
process.env.TELNYX_API_KEY = 'test-telnyx-key';
function adminCookie() {
  const expiry = String(Math.floor(Date.now() / 1000) + 3600);
  const sig = crypto.createHmac('sha256', 'test-gate-secret').update(expiry).digest('hex');
  return 'lm_auth=' + expiry + '.' + sig;
}
function getEvent(qs, withAuth, extraHeaders) {
  return {
    httpMethod: 'GET',
    headers: Object.assign({}, withAuth === false ? {} : { cookie: adminCookie() }, extraHeaders || {}),
    queryStringParameters: qs,
  };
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
      return v;
    },
    async set(key, value) { m.set(key, value); },
    async delete(key) { m.delete(key); },
  };
}
const TELNYX_MP3 = 'https://api.telnyx.com/v2/calls/cc-123/recordings/rec-1.mp3';
const TELNYX_DL = 'https://api.telnyx.com/v2/recordings/rec-9/download';
// Realistic pre-signed S3 links (synthetic key id + signature —
// stubbed fetch only). Shape matches the webhook's
// recording_urls.mp3: path-style host, telephony-recorder-prod
// bucket, X-Amz-* query string.
const S3_MP3 = 'https://s3.amazonaws.com/telephony-recorder-prod/2026/12/03/v2-recordings-abc123.mp3?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKIAIOSFODNN7EXAMPLE%2F20261203%2Fus-east-1%2Fs3%2Faws4_request&X-Amz-Date=20261203T053000Z&X-Amz-Expires=600&X-Amz-SignedHeaders=host&X-Amz-Signature=9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08';
const S3_MP3_VHOST = 'https://telephony-recorder-prod.s3.amazonaws.com/2026/12/03/v2-recordings-abc123.mp3?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Expires=600&X-Amz-Signature=deadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef';
const S3_MP3_EXPIRED = 'https://s3.amazonaws.com/telephony-recorder-prod/2026/12/03/v2-recordings-old456.mp3?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKIAIOSFODNN7EXAMPLE%2F20261203%2Fus-east-1%2Fs3%2Faws4_request&X-Amz-Date=20261203T040000Z&X-Amz-Expires=600&X-Amz-SignedHeaders=host&X-Amz-Signature=0000000000000000000000000000000000000000000000000000000000000000';
const S3_MP3_GONE = 'https://s3.amazonaws.com/telephony-recorder-prod/2026/12/03/v2-recordings-gone789.mp3?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Expires=600&X-Amz-Signature=1111111111111111111111111111111111111111111111111111111111111111';
const AUDIO_BYTES = Buffer.from('ID3fake-mp3-bytes-0123456789');
const store = fakeStore();
fn._test.setStore(store);

// ---- stubbed fetch: routes by exact URL ----
let fetchCalls = [];
let fetchImpl = null;
global.fetch = async (url, opts) => {
  fetchCalls.push({ url, opts });
  return fetchImpl(url, opts);
};
function stubAudio(status, buf, headers) {
  const h = Object.assign({ 'content-type': 'audio/mpeg', 'content-length': String(buf.length) }, headers || {});
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (n) => (h[String(n).toLowerCase()] === undefined ? null : h[String(n).toLowerCase()]) },
    text: async () => buf.toString('utf8'),
    arrayBuffer: async () => buf,
  };
}
function stubJson(status, obj) {
  const raw = JSON.stringify(obj);
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => 'application/json' },
    text: async () => raw,
    arrayBuffer: async () => Buffer.from(raw, 'utf8'),
  };
}
function stubError(status) {
  return {
    ok: false,
    status,
    headers: { get: () => null },
    text: async () => 'upstream error',
    arrayBuffer: async () => Buffer.alloc(0),
  };
}
// Default router: Telnyx JSON endpoints + audio bytes. Tests
// override fetchImpl for the error cases.
function routeFetch(url) {
  if (url === 'https://api.telnyx.com/v2/recordings/rec-9') {
    return stubJson(200, { data: { id: 'rec-9', download_urls: { mp3: S3_MP3 } } });
  }
  if (url === 'https://api.telnyx.com/v2/recordings/rec-8') {
    return stubJson(200, { data: { id: 'rec-8', download_urls: { mp3: TELNYX_MP3 } } });
  }
  if (url === 'https://api.telnyx.com/v2/recordings/rec-gone') return stubError(404);
  if (url === 'https://api.telnyx.com/v2/recordings/rec-500') return stubError(500);
  if (url === 'https://api.telnyx.com/v2/recordings/rec-nolink') {
    return stubJson(200, { data: { id: 'rec-nolink', download_urls: {} } });
  }
  if (url === 'https://api.telnyx.com/v2/recordings?filter%5Bcall_control_id%5D=cc-456') {
    return stubJson(200, { data: [{ id: 'rec-dead', status: 'failed' }, { id: 'rec-9', status: 'completed' }] });
  }
  if (url === 'https://api.telnyx.com/v2/recordings?filter%5Bcall_control_id%5D=cc-empty') {
    return stubJson(200, { data: [] });
  }
  if (url === S3_MP3 || url === S3_MP3_VHOST || url === TELNYX_MP3 || url === TELNYX_DL) {
    return stubAudio(200, AUDIO_BYTES);
  }
  if (url === S3_MP3_EXPIRED) return stubError(403);
  if (url === S3_MP3_GONE) return stubError(404);
  return stubError(404);
}
function decodeBody(r) {
  if (!r.isBase64Encoded) return Buffer.from(r.body || '', 'utf8');
  return Buffer.from(r.body || '', 'base64');
}
function hasAuth(call) {
  return call && call.opts && call.opts.headers && 'Authorization' in call.opts.headers;
}

async function main() {
  await store.set('recordings', JSON.stringify({ recordings: [
    { id: 'cc-123', url: TELNYX_MP3 },
    { id: 'cc-new', url: S3_MP3, recordingId: 'rec-9', callControlId: 'cc-new' },
    { id: 'cc-telnyx-fresh', url: S3_MP3, recordingId: 'rec-8', callControlId: 'cc-telnyx-fresh' },
    { id: 'cc-s3fresh', url: S3_MP3, callControlId: 'cc-s3fresh' },
    { id: 'cc-old-s3', url: S3_MP3_EXPIRED, callControlId: 'cc-456' },
    { id: 'cc-old-dead', url: S3_MP3_EXPIRED, callControlId: 'cc-empty' },
    { id: 'cc-gone', url: S3_MP3, recordingId: 'rec-gone', callControlId: 'cc-gone' },
    { id: 'cc-500', url: S3_MP3, recordingId: 'rec-500', callControlId: 'cc-500' },
    { id: 'cc-nolink', url: S3_MP3, recordingId: 'rec-nolink', callControlId: 'cc-nolink' },
    { id: 'cc-s3gone', url: S3_MP3_GONE, callControlId: 'cc-s3gone' },
    { id: 'cc-nourl', phone: '+13175550100' },
    { id: 'cc-badurl', url: 'https://evil.example/rec.mp3' },
  ] }));
  fetchImpl = routeFetch;

  // --- ?url happy path: Bearer header, bytes round-trip, type kept ---
  fetchCalls = [];
  let r = await fn.handler(getEvent({ url: TELNYX_MP3 }));
  check('?url happy path -> 200 + base64 audio bytes', r.statusCode === 200 && r.isBase64Encoded === true && decodeBody(r).equals(AUDIO_BYTES), { status: r.statusCode, len: (r.body || '').length });
  check('?url: Telnyx call carries Authorization: Bearer TEST key', fetchCalls.length === 1 && fetchCalls[0].opts.headers.Authorization === 'Bearer test-telnyx-key', fetchCalls[0] && fetchCalls[0].opts.headers);
  check('?url: fetched exactly the Telnyx URL', fetchCalls.length === 1 && fetchCalls[0].url === TELNYX_MP3, fetchCalls[0] && fetchCalls[0].url);
  check('?url: content-type + length passed through', r.headers['Content-Type'] === 'audio/mpeg' && r.headers['Content-Length'] === String(AUDIO_BYTES.length), r.headers);
  check('?url: no-store private cache header', r.headers['Cache-Control'] === 'private, no-store', r.headers['Cache-Control']);

  // --- ?url alternate Telnyx shape (/v2/recordings/.../download) ---
  fetchCalls = [];
  r = await fn.handler(getEvent({ url: TELNYX_DL }));
  check('?url /v2/recordings download shape accepted', r.statusCode === 200 && fetchCalls.length === 1 && fetchCalls[0].url === TELNYX_DL, r.statusCode);

  // --- ?url with a pre-signed S3 link: NO Authorization, 200 ---
  // (The dialer falls back to ?url= for recordings rendered
  // without an id — r.url IS a pre-signed S3 link. The first build
  // 400'd this and Bearer'd it.)
  fetchCalls = [];
  r = await fn.handler(getEvent({ url: S3_MP3 }));
  check('?url pre-signed S3 link -> 200 + bytes', r.statusCode === 200 && decodeBody(r).equals(AUDIO_BYTES), r.statusCode);
  check('?url S3 fetch carries NO Authorization header', fetchCalls.length === 1 && !hasAuth(fetchCalls[0]), fetchCalls[0] && fetchCalls[0].opts.headers);
  fetchCalls = [];
  r = await fn.handler(getEvent({ url: S3_MP3_VHOST }));
  check('?url virtual-hosted S3 link -> 200, no Authorization', r.statusCode === 200 && fetchCalls.length === 1 && !hasAuth(fetchCalls[0]), r.statusCode);

  // --- ?id happy path (old record, stored Telnyx URL): same Bearer fetch ---
  fetchCalls = [];
  r = await fn.handler(getEvent({ id: 'cc-123' }));
  check('?id happy path -> 200 + bytes', r.statusCode === 200 && decodeBody(r).equals(AUDIO_BYTES), r.statusCode);
  check('?id: fetched the STORED url with Bearer key', fetchCalls.length === 1 && fetchCalls[0].url === TELNYX_MP3 && fetchCalls[0].opts.headers.Authorization === 'Bearer test-telnyx-key', fetchCalls[0] && fetchCalls[0].url);

  // --- ?id with recordingId: Recordings API FIRST, fresh S3 link, no Bearer to S3 ---
  fetchCalls = [];
  r = await fn.handler(getEvent({ id: 'cc-new' }));
  check('?id recordingId -> 200 + bytes via fresh link', r.statusCode === 200 && decodeBody(r).equals(AUDIO_BYTES), r.statusCode);
  check('?id recordingId: first call is Recordings API with Bearer', fetchCalls.length === 2 && fetchCalls[0].url === 'https://api.telnyx.com/v2/recordings/rec-9' && fetchCalls[0].opts.headers.Authorization === 'Bearer test-telnyx-key', fetchCalls.map((c) => c.url));
  check('?id recordingId: fresh S3 link fetched with NO Authorization', fetchCalls.length === 2 && fetchCalls[1].url === S3_MP3 && !hasAuth(fetchCalls[1]), fetchCalls[1] && fetchCalls[1].opts.headers);
  check('?id recordingId: stored S3 link itself never fetched', fetchCalls.length === 2, fetchCalls.map((c) => c.url));

  // --- ?id with recordingId, fresh link is an api.telnyx.com URL: Bearer on both ---
  fetchCalls = [];
  r = await fn.handler(getEvent({ id: 'cc-telnyx-fresh' }));
  check('?id fresh Telnyx link -> 200 + bytes', r.statusCode === 200 && decodeBody(r).equals(AUDIO_BYTES), r.statusCode);
  check('?id fresh Telnyx link: Bearer on the audio fetch too', fetchCalls.length === 2 && fetchCalls[1].url === TELNYX_MP3 && fetchCalls[1].opts.headers.Authorization === 'Bearer test-telnyx-key', fetchCalls.map((c) => c.url));

  // --- ?id without recordingId, stored S3 link still live: 1 fetch, no Bearer ---
  fetchCalls = [];
  r = await fn.handler(getEvent({ id: 'cc-s3fresh' }));
  check('?id stored S3 link (live) -> 200 + bytes, 1 fetch', r.statusCode === 200 && decodeBody(r).equals(AUDIO_BYTES) && fetchCalls.length === 1, { status: r.statusCode, fetched: fetchCalls.length });
  check('?id stored S3 link: NO Authorization header sent', fetchCalls.length === 1 && !hasAuth(fetchCalls[0]), fetchCalls[0] && fetchCalls[0].opts.headers);

  // --- ?id expired stored S3 link: list-by-call recovery, then fresh link ---
  fetchCalls = [];
  r = await fn.handler(getEvent({ id: 'cc-old-s3' }));
  check('?id expired S3 link -> recovered 200 + bytes', r.statusCode === 200 && decodeBody(r).equals(AUDIO_BYTES), r.statusCode);
  check('?id recovery: expired link fetched first, no Authorization', fetchCalls.length === 4 && fetchCalls[0].url === S3_MP3_EXPIRED && !hasAuth(fetchCalls[0]), fetchCalls.map((c) => c.url));
  check('?id recovery: list-by-call with Bearer', fetchCalls.length === 4 && fetchCalls[1].url === 'https://api.telnyx.com/v2/recordings?filter%5Bcall_control_id%5D=cc-456' && fetchCalls[1].opts.headers.Authorization === 'Bearer test-telnyx-key', fetchCalls.map((c) => c.url));
  check('?id recovery: Recordings API with recovered id, Bearer', fetchCalls.length === 4 && fetchCalls[2].url === 'https://api.telnyx.com/v2/recordings/rec-9' && fetchCalls[2].opts.headers.Authorization === 'Bearer test-telnyx-key', fetchCalls.map((c) => c.url));
  check('?id recovery: prefers the completed recording over a failed one', fetchCalls[2].url === 'https://api.telnyx.com/v2/recordings/rec-9', fetchCalls.map((c) => c.url));
  check('?id recovery: never calls the bogus /v2/calls/:id/recordings path', !fetchCalls.some((c) => c.url === 'https://api.telnyx.com/v2/calls/cc-456/recordings'), fetchCalls.map((c) => c.url));
  check('?id recovery: fresh S3 link fetched, no Authorization', fetchCalls.length === 4 && fetchCalls[3].url === S3_MP3 && !hasAuth(fetchCalls[3]), fetchCalls.map((c) => c.url));

  // --- ?id expired stored S3 link, list-by-call empty: 502 naming expiry ---
  fetchCalls = [];
  r = await fn.handler(getEvent({ id: 'cc-old-dead' }));
  check('?id expired S3 link, no recovery -> 502 naming expiry', r.statusCode === 502 && r.body.indexOf('expired') !== -1, { status: r.statusCode, body: r.body });
  check('?id expired, no recovery: only 2 fetches (link + list-by-call)', fetchCalls.length === 2 && fetchCalls[1].url === 'https://api.telnyx.com/v2/recordings?filter%5Bcall_control_id%5D=cc-empty', fetchCalls.map((c) => c.url));

  // --- ?id recording deleted on Telnyx: Recordings API 404 -> 404 ---
  fetchCalls = [];
  r = await fn.handler(getEvent({ id: 'cc-gone' }));
  check('?id recording gone on Telnyx -> 404', r.statusCode === 404 && r.body.indexOf('no longer on Telnyx') !== -1, { status: r.statusCode, body: r.body });

  // --- ?id Recordings API 500 -> 502 naming the lookup ---
  fetchCalls = [];
  r = await fn.handler(getEvent({ id: 'cc-500' }));
  check('?id Recordings API 500 -> 502 naming lookup', r.statusCode === 502 && r.body.indexOf('Could not look up') !== -1, { status: r.statusCode, body: r.body });

  // --- ?id Recordings API returns no download link -> 502 ---
  fetchCalls = [];
  r = await fn.handler(getEvent({ id: 'cc-nolink' }));
  check('?id no download link yet -> 502', r.statusCode === 502 && r.body.indexOf('no download link yet') !== -1, { status: r.statusCode, body: r.body });

  // --- ?id stored S3 link 404s (not 400/403): status passes through ---
  fetchCalls = [];
  r = await fn.handler(getEvent({ id: 'cc-s3gone' }));
  check('?id stored S3 link 404 -> 404, no recovery attempt', r.statusCode === 404 && fetchCalls.length === 1, { status: r.statusCode, fetched: fetchCalls.length });

  // --- missing key fails closed: 502 naming the var, NO fetch ---
  const savedKey = process.env.TELNYX_API_KEY;
  delete process.env.TELNYX_API_KEY;
  fetchCalls = [];
  r = await fn.handler(getEvent({ url: TELNYX_MP3 }));
  check('missing key -> 502 naming TELNYX_API_KEY', r.statusCode === 502 && r.body.indexOf('TELNYX_API_KEY') !== -1, { status: r.statusCode, body: r.body });
  check('missing key -> no Telnyx fetch attempted', fetchCalls.length === 0, fetchCalls.length);
  fetchCalls = [];
  r = await fn.handler(getEvent({ id: 'cc-new' }));
  check('missing key on ?id with recordingId -> 502, no fetch', r.statusCode === 502 && r.body.indexOf('TELNYX_API_KEY') !== -1 && fetchCalls.length === 0, { status: r.statusCode, fetched: fetchCalls.length });
  fetchCalls = [];
  r = await fn.handler(getEvent({ id: 'cc-s3fresh' }));
  check('missing key on ?id with stored S3 link -> 502, no fetch', r.statusCode === 502 && fetchCalls.length === 0, { status: r.statusCode, fetched: fetchCalls.length });
  process.env.TELNYX_API_KEY = savedKey;

  // --- non-Telnyx/S3 URLs rejected, no fetch ---
  const badUrls = [
    'https://evil.example/rec.mp3',
    'http://api.telnyx.com/v2/calls/cc-1/recordings/r.mp3', // http, not https
    'https://api.telnyx.com.evil.example/v2/calls/cc-1/recordings/r.mp3', // lookalike host
    'https://api.telnyx.com/v2/calls/cc-1/other/r.mp3', // /v2/ but no /recordings/
    'https://api.telnyx.com@evil.example/v2/calls/cc-1/recordings/r.mp3', // credentials trick — host is evil.example
    'https://s3.amazonaws.com.evil.example/telephony-recorder-prod/x.mp3?X-Amz-Signature=abc', // S3 lookalike host
    'https://telephony-recorder-prod.s3.amazonaws.com.evil.example/x.mp3', // vhost lookalike host
    'http://s3.amazonaws.com/telephony-recorder-prod/x.mp3', // S3 over http
    'not a url',
    '',
  ];
  for (const u of badUrls) {
    fetchCalls = [];
    r = await fn.handler(getEvent({ url: u }));
    check('non-Telnyx/S3 URL rejected 400, no fetch: ' + (u || '(empty)'), r.statusCode === 400 && fetchCalls.length === 0, { status: r.statusCode, fetched: fetchCalls.length });
  }

  // --- ?id with a poisoned stored URL is rejected the same way ---
  fetchCalls = [];
  r = await fn.handler(getEvent({ id: 'cc-badurl' }));
  check('?id with non-Telnyx stored URL -> 400, no fetch', r.statusCode === 400 && fetchCalls.length === 0, r.statusCode);

  // --- upstream errors passed through plainly, same status ---
  fetchImpl = () => stubError(404);
  fetchCalls = [];
  r = await fn.handler(getEvent({ url: TELNYX_MP3 }));
  check('upstream 404 -> 404, plain body naming HTTP 404', r.statusCode === 404 && r.body.indexOf('HTTP 404') !== -1, { status: r.statusCode, body: r.body });
  fetchImpl = () => stubError(401);
  r = await fn.handler(getEvent({ url: TELNYX_MP3 }));
  check('upstream 401 -> 401, plain body naming HTTP 401', r.statusCode === 401 && r.body.indexOf('HTTP 401') !== -1, { status: r.statusCode, body: r.body });
  fetchImpl = () => stubError(500);
  r = await fn.handler(getEvent({ url: TELNYX_MP3 }));
  check('upstream 500 -> 500', r.statusCode === 500, r.statusCode);
  fetchImpl = routeFetch;

  // --- upstream empty body -> 502 ---
  fetchImpl = () => stubAudio(200, Buffer.alloc(0));
  r = await fn.handler(getEvent({ url: TELNYX_MP3 }));
  check('upstream empty body -> 502', r.statusCode === 502, r.statusCode);
  fetchImpl = routeFetch;

  // --- oversize declared length -> 502, bytes not returned ---
  fetchImpl = () => stubAudio(200, AUDIO_BYTES, { 'content-length': String(fn._test.MAX_BYTES + 1) });
  r = await fn.handler(getEvent({ url: TELNYX_MP3 }));
  check('declared length over 5 MB cap -> 502', r.statusCode === 502 && r.body.indexOf('5 MB') !== -1, { status: r.statusCode, body: r.body });
  fetchImpl = routeFetch;

  // --- Range passthrough: forwarded, 206 + Content-Range kept ---
  fetchCalls = [];
  fetchImpl = () => stubAudio(206, AUDIO_BYTES.slice(0, 10), { 'content-range': 'bytes 0-9/28' });
  r = await fn.handler(getEvent({ url: TELNYX_MP3 }, true, { range: 'bytes=0-9' }));
  check('Range header forwarded to Telnyx', fetchCalls.length === 1 && fetchCalls[0].opts.headers.Range === 'bytes=0-9', fetchCalls[0] && fetchCalls[0].opts.headers);
  check('upstream 206 -> 206 with Content-Range', r.statusCode === 206 && r.headers['Content-Range'] === 'bytes 0-9/28', { status: r.statusCode, headers: r.headers });

  // --- Range forwarded to an S3 fetch too (no auth, Range present) ---
  fetchCalls = [];
  r = await fn.handler(getEvent({ url: S3_MP3 }, true, { range: 'bytes=0-9' }));
  check('Range forwarded to S3, still no Authorization', fetchCalls.length === 1 && fetchCalls[0].opts.headers.Range === 'bytes=0-9' && !hasAuth(fetchCalls[0]), fetchCalls[0] && fetchCalls[0].opts.headers);
  check('S3 206 -> 206 with Content-Range', r.statusCode === 206 && r.headers['Content-Range'] === 'bytes 0-9/28', { status: r.statusCode, headers: r.headers });
  fetchImpl = routeFetch;

  // --- non-range header is NOT forwarded ---
  fetchCalls = [];
  fetchImpl = () => stubAudio(200, AUDIO_BYTES);
  await fn.handler(getEvent({ url: TELNYX_MP3 }, true, { range: 'items=0-9' }));
  check('non byte-range header dropped', fetchCalls.length === 1 && !fetchCalls[0].opts.headers.Range, fetchCalls[0] && fetchCalls[0].opts.headers);
  fetchImpl = routeFetch;

  // --- id / param errors ---
  r = await fn.handler(getEvent({ id: 'cc-nope' }));
  check('unknown id -> 404', r.statusCode === 404, r.statusCode);
  r = await fn.handler(getEvent({ id: 'cc-nourl' }));
  check('id with no stored url -> 400', r.statusCode === 400, r.statusCode);
  r = await fn.handler(getEvent({}));
  check('no id or url -> 400', r.statusCode === 400 && r.body.indexOf('?id=') !== -1, { status: r.statusCode, body: r.body });

  // --- auth + method + selftest ---
  fetchCalls = [];
  r = await fn.handler(getEvent({ url: TELNYX_MP3 }, false));
  check('no admin cookie -> 401, no fetch', r.statusCode === 401 && fetchCalls.length === 0, r.statusCode);
  r = await fn.handler({ httpMethod: 'POST', headers: { cookie: adminCookie() }, queryStringParameters: {}, body: '{}' });
  check('POST -> 405', r.statusCode === 405, r.statusCode);
  fetchCalls = [];
  r = await fn.handler(getEvent({ selftest: '1' }));
  const b = JSON.parse(r.body);
  check('selftest -> 200, key configured, no fetch', r.statusCode === 200 && b.key_configured === true && fetchCalls.length === 0, r.body.slice(0, 160));
  check('selftest names the Telnyx host + cap', b.allowed_host === 'api.telnyx.com' && b.max_bytes === fn._test.MAX_BYTES, b);
  check('selftest names the S3 host + recordings-api-first resolution', b.presigned_host === 's3.amazonaws.com' && b.resolution === 'recordings-api-first', b);

  // --- allowlist unit checks ---
  check('allowlist: uppercase host normalized', fn._test.allowedTelnyxUrl('https://API.TELNYX.COM/v2/calls/a/recordings/b.mp3') !== null, null);
  check('allowlist: wav shape accepted', fn._test.allowedTelnyxUrl('https://api.telnyx.com/v2/calls/a/recordings/b.wav') !== null, null);
  check('allowlist: query string on a Telnyx URL kept', (fn._test.allowedTelnyxUrl(TELNYX_MP3 + '?x=1') || '').indexOf('?x=1') !== -1, null);
  check('allowlist: Telnyx URL without /recordings/ refused', fn._test.allowedTelnyxUrl('https://api.telnyx.com/v2/calls/cc-1/other/r.mp3') === null, null);
  check('allowlist: S3 path-style link accepted', fn._test.allowedTelnyxUrl(S3_MP3) === S3_MP3, null);
  check('allowlist: S3 virtual-hosted link accepted', fn._test.allowedTelnyxUrl(S3_MP3_VHOST) === S3_MP3_VHOST, null);
  check('allowlist: S3 lookalike host refused', fn._test.allowedTelnyxUrl('https://s3.amazonaws.com.evil.example/x.mp3?X-Amz-Signature=abc') === null, null);

  // --- classifier unit checks (fresh-link / host-based auth decision) ---
  const c = fn._test.classifyRecordingUrl;
  check('classify: S3 path-style -> presigned', (c(S3_MP3) || {}).kind === 'presigned', null);
  check('classify: S3 virtual-hosted -> presigned', (c(S3_MP3_VHOST) || {}).kind === 'presigned', null);
  check('classify: api.telnyx.com -> telnyx-api', (c(TELNYX_MP3) || {}).kind === 'telnyx-api', null);
  check('classify: fresh link without /recordings/ still telnyx-api (provenance)', (c('https://api.telnyx.com/v2/recordings/rec-9/download') || {}).kind === 'telnyx-api', null);
  check('classify: evil host refused', c('https://evil.example/rec.mp3') === null, null);
  check('classify: S3 lookalike refused', c('https://telephony-recorder-prod.s3.amazonaws.com.evil.example/x.mp3') === null, null);
  check('classify: http refused', c('http://s3.amazonaws.com/telephony-recorder-prod/x.mp3') === null, null);
  check('classify: credentials-in-URL refused', c('https://api.telnyx.com@evil.example/v2/calls/a/recordings/b.mp3') === null, null);
  check('classify: empty refused', c('') === null, null);

  console.log('cc-recording-proxy: ' + passed + ' passed, ' + failed + ' failed');
  if (failed) process.exitCode = 1;
}

main().catch((e) => { console.error(e); process.exitCode = 1; });
