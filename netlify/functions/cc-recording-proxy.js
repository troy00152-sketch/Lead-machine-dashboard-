// cc-recording-proxy.js — dialer recording playback for the Command Center.
//
// Root cause (Dec 3, 2026): the dialer rendered recordings as
// <audio src="<Telnyx media URL>">. Telnyx media URLs return 401
// without the API key, and a browser <audio> element cannot send an
// Authorization: Bearer header — so every play button showed 0:00 /
// disabled. Same class as the Dec 3 Scribe fix (commit cc44d6e5),
// which downloads recordings server-side with
// Authorization: Bearer TELNYX_API_KEY. This proxy does the same
// for playback: the browser asks this function, the function fetches
// from Telnyx with the key and streams the bytes back.
//
// HOW A RECORDING IS RESOLVED (fix round 2 — mirrors cc-scribe.js
// exactly; the first proxy build had the identical Scribe bug): the
// webhook's recording_urls.mp3 is NOT an api.telnyx.com URL. Telnyx
// stores Voice API recordings in its own S3 bucket and the webhook
// carries a PRE-SIGNED S3 link
// (https://s3.amazonaws.com/telephony-recorder-prod/...?X-Amz-...)
// that lives for 10 minutes only. The first build (a) rejected any
// non-api.telnyx.com URL in its allowlist, so ?id= and ?url= both
// 400'd on every real stored recording, and (b) sent
// Authorization: Bearer to whatever stored URL it fetched, which S3
// answers with HTTP 400 "Only one auth mechanism allowed". And even
// without the header, the stored link is dead 10 minutes after the
// call. The durable path is the Recordings API, which mints a FRESH
// link on demand:
//   GET /v2/recordings/<recordingId> (Bearer) -> data.download_urls.mp3
// The recordingId is stored by the webhook since fix round 2
// (payload.recording_id). Records stored before that have no id —
// for those, the stored link is tried first (it still works inside
// its 10-minute window, fetched WITHOUT an Authorization header),
// and on failure the call's recordings are listed
// (GET /v2/recordings?filter[call_control_id]=<id>) to recover the id.
// Fix round 3 (Dec 3, 2026): Telnyx has NO /v2/calls/:id/recordings
// endpoint — the old path 404d, so recovery silently found nothing
// for every pre-fix record (the live Dec 3 failure: playback
// 0:00 on two real recordings). The real list endpoint is
// GET /v2/recordings with a call_control_id filter.
// The dialer record's id IS the call control id
// (webhook: id: callControlId), so list-by-call always has a key.
//
// Auth rule per URL host (same as cc-scribe.js): api.telnyx.com ->
// Bearer + Accept audio; S3 pre-signed -> NO Authorization header
// (the signature rides in the query string); any other host is
// refused outright (never fetch an arbitrary stored URL). A fresh
// link from Telnyx's own API response is accepted by PROVENANCE —
// Telnyx handed it to us — not by host pattern alone; a
// caller-supplied ?url= / stored link still has to pass the strict
// allowlist (api.telnyx.com must be a /v2/.../recordings/... path).
// Logs never carry a pre-signed URL's query string (it holds the
// signature) — kind + path only.
//
// Auth: the dashboard lm_auth cookie (same HMAC check as
// photo-upload.js / cc-scribe.js). An <audio> tag makes a
// same-origin GET, so the cookie goes along automatically — no
// token ever appears in browser code. No cookie = 401, so no
// anonymous caller can use the proxy as an open fetcher.
//
// Range: browsers request audio with `Range: bytes=0-` (seeking,
// duration). The header is forwarded to the audio fetch verbatim
// when it is a plain byte-range, and a 206 + Content-Range comes
// back through untouched, so seeking works. Range is not auth — it
// goes to S3 links too.
//
// Limits: the response is buffered and base64-encoded back through
// Netlify (sync functions cap responses at ~6 MB), so audio over
// 5 MB is refused with a plain message instead of a truncated
// stream. A 4-minute seller call is ~1–2 MB of MP3, so this covers
// normal calls; longer recordings still transcribe fine through
// cc-scribe (its 25 MB download cap is a different path).
//
// GET ?id=... | ?url=...
//   -> 200 audio bytes (base64), Content-Type from Telnyx
//        (audio/mpeg default), Content-Length, Accept-Ranges: bytes
//        — 206 + Content-Range when the request carried a Range.
// GET ?selftest=1 — key + wiring check only, NO Telnyx call, $0.
// Errors are PLAIN TEXT (this is a media endpoint, not JSON):
//   400  only Telnyx recording URLs can be played through this proxy
//        / send ?id= or ?url= / that recording has no audio file
//        / that recording's stored URL is not a Telnyx or S3 audio link
//   401  not signed in
//   404  no recording with that id / that recording is no longer on
//        Telnyx / upstream answered HTTP 404
//   401/403/5xx from a caller-supplied ?url= fetch -> passed through
//        with the same status: "Recording unavailable (upstream
//        answered HTTP <status>)."
//   502  TELNYX_API_KEY is not configured (fail closed, no fetch
//        attempted) / that recording is over the 5 MB playback cap
//        / Telnyx lookup / download failures on the ?id= path
//   503  the dialer store is not ready (Blobs unavailable)
//
'use strict';

const crypto = require('crypto');

let blobs = null;
try {
  blobs = require('@netlify/blobs');
} catch (e) {
  blobs = null;
}

const DIALER_STORE = 'cc-dialer';
const RECORDINGS_KEY = 'recordings';
const COOKIE_NAME = 'lm_auth';
const TELNYX_API_BASE = 'https://api.telnyx.com/v2';
const TIMEOUT_MS = 20000;
const MAX_BYTES = 5 * 1024 * 1024; // 5 MB — Netlify sync responses cap at ~6 MB
const ALLOWED_HOST = 'api.telnyx.com';
const PRESIGNED_HOST = 's3.amazonaws.com';

const TEXT_HEADERS = { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' };
function text(status, msg) {
  return { statusCode: status, headers: TEXT_HEADERS, body: msg };
}
function json(status, obj) {
  return {
    statusCode: status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    body: JSON.stringify(obj),
  };
}
const unauth = () => json(401, { error: 'Not signed in — open the dashboard and sign in first.' }); /* raw-401: JSON, not text */
const KEY_ERROR = 'Could not play that recording (the Telnyx key is not configured — add TELNYX_API_KEY to this Netlify site’s environment variables, then redeploy).';

// ---- admin auth: verify the dashboard lm_auth cookie (same HMAC as
// photo-upload.js / cc-scribe.js) ----
function getCookie(header, name) {
  if (!header) return null;
  for (const part of header.split(';')) {
    const [k, ...rest] = part.trim().split('=');
    if (k === name) return rest.join('=');
  }
  return null;
}
function isAdmin(event) {
  const secret = process.env.GATE_SECRET || process.env.DASHBOARD_PASSWORD;
  if (!secret) return false;
  const headers = event.headers || {};
  const cookieHeader = headers.cookie || headers.Cookie || '';
  const cookie = getCookie(cookieHeader, COOKIE_NAME);
  if (!cookie) return false;
  const [expiry, sig] = cookie.split('.');
  if (!expiry || !sig) return false;
  const exp = parseInt(expiry, 10);
  if (!Number.isFinite(exp) || exp * 1000 < Date.now()) return false;
  const expected = crypto.createHmac('sha256', secret).update(expiry).digest('hex');
  const a = Buffer.from(sig, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// ---- store (test-injectable, same pattern as cc-scribe.js) ----
let testStore = null;
function dialerStore(event) {
  if (testStore) return testStore;
  if (!blobs) throw new Error('The @netlify/blobs module is not installed.');
  try {
    if (typeof blobs.connectLambda === 'function' && event) blobs.connectLambda(event);
  } catch (e) { /* best-effort */ }
  return blobs.getStore(DIALER_STORE);
}

async function readJson(store, key) {
  try {
    const v = await store.get(key, { type: 'json' });
    return v && typeof v === 'object' ? v : null;
  } catch (e) {
    return null;
  }
}

async function fetchWithTimeout(url, opts, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, Object.assign({}, opts, { signal: controller.signal }));
  } finally {
    clearTimeout(timer);
  }
}

function headerOf(res, name) {
  try {
    if (res.headers && typeof res.headers.get === 'function') return res.headers.get(name);
  } catch (e) { /* below */ }
  return null;
}

// ---- Telnyx recording download (fix round 2 — mirrors cc-scribe.js) ----
// Classify a recording/download URL by host. Returns
// { kind: 'telnyx-api'|'presigned', url } or null when the URL is
// not a fetchable Telnyx/S3 audio link. This is the classifier for
// FRESH links (provenance: Telnyx's own API response handed it to
// us) and for the host-based auth decision — it does NOT check the
// path. Caller-supplied URLs go through allowedTelnyxUrl below,
// which adds the /v2/.../recordings/... path rule.
function classifyRecordingUrl(raw) {
  if (typeof raw !== 'string' || !raw) return null;
  let u;
  try { u = new URL(raw); } catch (e) { return null; }
  if (u.protocol !== 'https:') return null;
  if (u.username || u.password) return null;
  const host = u.hostname.toLowerCase();
  if (host === ALLOWED_HOST) return { kind: 'telnyx-api', url: u.toString() };
  if (host === PRESIGNED_HOST || host.endsWith('.s3.amazonaws.com')) {
    return { kind: 'presigned', url: u.toString() };
  }
  return null;
}

// Strict gate for caller-supplied / stored URLs (?url= and the
// ?id= stored-link fallback): the old proxy's allowlist. Accepts
// exactly https://api.telnyx.com/v2/.../recordings/... (covers both
// Telnyx shapes: /v2/calls/<id>/recordings/<id>.mp3 and
// /v2/recordings/<id>/download) or a pre-signed S3 link. Rejects
// everything else — wrong host, http, credentials in the URL,
// non-/v2/ paths, non-recording paths, and lookalike hosts
// (api.telnyx.com.evil.example). Returns the normalized URL
// string, or null.
function allowedTelnyxUrl(raw) {
  const c = classifyRecordingUrl(raw);
  if (!c) return null;
  if (c.kind === 'presigned') return c.url;
  let u;
  try { u = new URL(c.url); } catch (e) { return null; }
  if (!u.pathname.startsWith('/v2/')) return null;
  if (u.pathname.indexOf('/recordings/') === -1) return null;
  return u.toString();
}

// Fetch audio bytes from a classified URL. Bearer auth goes ONLY to
// api.telnyx.com; a pre-signed S3 link is fetched with NO
// Authorization header (S3 400s on "Only one auth mechanism
// allowed" if one is sent). `range` is a validated plain byte-range
// (or ''), forwarded to either host — Range is not auth. Returns
// { ok, bytes, status, contentType, contentRange } or
// { ok: false, status, error, kind }.
async function fetchAudioUrl(url, telnyxKey, range) {
  const c = classifyRecordingUrl(url);
  if (!c) {
    return { ok: false, status: 400, kind: null, error: 'That recording’s link is not a Telnyx or S3 audio link.' };
  }
  const headers = {};
  if (c.kind === 'telnyx-api') {
    headers.Authorization = 'Bearer ' + telnyxKey;
    headers.Accept = 'audio/*';
  }
  if (range) headers.Range = range;
  let res;
  try {
    res = await fetchWithTimeout(c.url, { method: 'GET', headers }, TIMEOUT_MS);
  } catch (e) {
    console.error('[cc-recording-proxy] audio download throw: ' + String((e && e.message) || e));
    return { ok: false, status: 502, kind: c.kind, error: 'Could not play that recording — try again in a moment.' };
  }
  if (!res.ok) {
    // Log host + path only — a pre-signed URL's query string holds
    // its signature and must never land in a log line.
    console.error('[cc-recording-proxy] audio download HTTP ' + res.status + ' for ' + c.kind + ' ' + c.url.split('?')[0].slice(0, 100));
    const who = c.kind === 'telnyx-api' ? 'Telnyx' : 'the download link';
    return { ok: false, status: res.status, kind: c.kind, error: 'Could not play that recording (' + who + ' answered HTTP ' + res.status + ').' };
  }
  const ab = await res.arrayBuffer().catch(() => null);
  if (!ab || !ab.byteLength) return { ok: false, status: 502, kind: c.kind, error: 'That recording downloaded empty.' };
  return {
    ok: true,
    bytes: Buffer.from(ab),
    status: res.status,
    contentType: headerOf(res, 'content-type') || '',
    contentRange: headerOf(res, 'content-range') || '',
    contentLength: headerOf(res, 'content-length'),
  };
}

// GET a Telnyx JSON resource with the API key. Returns
// { ok, data } or { ok: false, status, error }.
async function telnyxJson(telnyxKey, url) {
  let res;
  let raw = '';
  try {
    res = await fetchWithTimeout(url, {
      method: 'GET',
      headers: { Authorization: 'Bearer ' + telnyxKey, Accept: 'application/json' },
    }, TIMEOUT_MS);
    raw = await res.text().catch(() => '');
  } catch (e) {
    return { ok: false, status: 502, error: 'Telnyx did not answer — try again in a moment.' };
  }
  if (!res.ok) {
    return { ok: false, status: res.status, error: 'Telnyx answered HTTP ' + res.status + '.' };
  }
  let data = null;
  try { data = JSON.parse(raw); } catch (e) { /* below */ }
  if (!data || typeof data !== 'object') {
    return { ok: false, status: 502, error: 'Telnyx answered with an unreadable reply.' };
  }
  return { ok: true, data };
}

// Recover a recording id for a call that was stored before the
// webhook kept recordingId (fix round 2). Telnyx's list endpoint is
// GET /v2/recordings with a call_control_id filter (fix round 3:
// the old /v2/calls/:id/recordings path does not exist and 404d).
// Returns the id or null. Prefers a completed recording when the
// call has more than one.
async function recoverRecordingId(telnyxKey, callControlId) {
  if (!callControlId) return null;
  const url = TELNYX_API_BASE + '/recordings?filter%5Bcall_control_id%5D=' + encodeURIComponent(callControlId);
  const r = await telnyxJson(telnyxKey, url);
  if (!r.ok) {
    console.error('[cc-recording-proxy] list-by-call recovery HTTP ' + r.status + ' for call ' + callControlId);
    return null;
  }
  const list = r.data && Array.isArray(r.data.data) ? r.data.data : [];
  const done = list.find((x) => x && typeof x.id === 'string' && x.status === 'completed');
  const first = done || list.find((x) => x && typeof x.id === 'string');
  if (!first) console.error('[cc-recording-proxy] list-by-call recovery: no recordings for call ' + callControlId);
  if (first) console.log('[cc-recording-proxy] list-by-call recovery: call ' + callControlId + ' -> recording ' + first.id);
  return first ? first.id : null;
}

// Resolve a stored recording to audio bytes. Returns
// { ok: true, bytes, status, contentType, contentRange,
//   contentLength } or { ok: false, status, error }.
async function downloadRecording(telnyxKey, recording, range) {
  const recordingId = typeof recording.recordingId === 'string' ? recording.recordingId
    : (typeof recording.recording_id === 'string' ? recording.recording_id : '');
  const callControlId = typeof recording.callControlId === 'string' ? recording.callControlId
    : (typeof recording.id === 'string' ? recording.id : '');

  // 1) Recordings API: a fresh download link, no 10-minute expiry.
  if (recordingId) {
    const r = await telnyxJson(telnyxKey, TELNYX_API_BASE + '/recordings/' + encodeURIComponent(recordingId));
    if (!r.ok) {
      if (r.status === 404) return { ok: false, status: 404, error: 'That recording is no longer on Telnyx.' };
      return { ok: false, status: 502, error: 'Could not look up that recording (' + r.error + ')' };
    }
    const dl = r.data && r.data.data && r.data.data.download_urls;
    const link = (dl && (dl.mp3 || dl.wav)) || '';
    if (!link) return { ok: false, status: 502, error: 'Telnyx has that recording but no download link yet — try again in a moment.' };
    // Provenance: the link came from Telnyx's own API response, so
    // classify it (host-based auth) instead of the strict path gate.
    const got = await fetchAudioUrl(link, telnyxKey, range);
    if (got.ok) return got;
    return { ok: false, status: 502, error: got.error };
  }

  // 2) No recording id (records stored before fix round 2): try the
  // stored webhook link as-is. Inside its 10-minute window a
  // pre-signed S3 link still works.
  if (recording.url) {
    const allowed = allowedTelnyxUrl(recording.url);
    if (!allowed) {
      return { ok: false, status: 400, error: 'That recording’s stored URL is not a Telnyx or S3 audio link.' };
    }
    const got = await fetchAudioUrl(allowed, telnyxKey, range);
    if (got.ok) return got;
    // A 400/403 on a classified link means the saved link is dead
    // (an expired pre-signed S3 link, or a Telnyx media URL Telnyx
    // no longer serves) — recover the id from the call and retry
    // through the Recordings API.
    if (got.kind && (got.status === 400 || got.status === 403)) {
      const recovered = await recoverRecordingId(telnyxKey, callControlId);
      if (recovered) {
        return downloadRecording(telnyxKey, Object.assign({}, recording, { recordingId: recovered }), range);
      }
      if (got.kind === 'presigned') {
        return { ok: false, status: 502, error: 'That recording’s saved link has expired (Telnyx links last 10 minutes) and no recording was found for that call.' };
      }
      return { ok: false, status: 502, error: 'That recording could not be downloaded and no recording was found for that call on Telnyx.' };
    }
    // Any other upstream status (401/404/5xx) passes through with
    // the same status, as the old proxy did for stored links.
    return { ok: false, status: got.status, error: 'Recording unavailable (upstream answered HTTP ' + got.status + ').' };
  }
  return { ok: false, status: 502, error: 'That recording has no audio file to download.' };
}

async function handleProxy(event) {
  const q = event.queryStringParameters || {};
  const id = typeof q.id === 'string' ? q.id : '';
  const rawUrl = typeof q.url === 'string' ? q.url : '';

  // Forward a plain byte-range when the browser asked for one, so
  // seeking / duration work; anything else is dropped.
  const headers = event.headers || {};
  const range = headers.range || headers.Range || '';
  const cleanRange = /^bytes=\d*-\d*$/.test(String(range).trim()) ? String(range).trim() : '';

  let audio = null;

  if (id) {
    let store;
    try {
      store = dialerStore(event);
    } catch (e) {
      return text(503, 'Recording service is not ready yet.');
    }
    const box = (await readJson(store, RECORDINGS_KEY)) || { recordings: [] };
    const rec = (box.recordings || []).find((r) => r && r.id === id) || null;
    if (!rec) return text(404, 'No recording with that id.');
    const hasId = typeof rec.recordingId === 'string' && rec.recordingId;
    if (!hasId && !rec.url) return text(400, 'That recording has no audio file to play.');
    // Fail closed: no key, no Telnyx call, plain message naming
    // the var. Resolution needs the key (Recordings API), so the
    // check sits here, before any fetch is attempted.
    const telnyxKey = process.env.TELNYX_API_KEY || '';
    if (!telnyxKey) {
      console.error('[cc-recording-proxy] playback refused: TELNYX_API_KEY is not set in this Netlify site’s environment variables');
      return text(502, KEY_ERROR);
    }
    const r = await downloadRecording(telnyxKey, rec, cleanRange);
    if (!r.ok) return text(r.status, r.error);
    audio = r;
  } else if (rawUrl) {
    const target = allowedTelnyxUrl(rawUrl);
    if (!target) {
      return text(400, 'Only Telnyx recording URLs can be played through this proxy.');
    }
    const telnyxKey = process.env.TELNYX_API_KEY || '';
    if (!telnyxKey) {
      console.error('[cc-recording-proxy] playback refused: TELNYX_API_KEY is not set in this Netlify site’s environment variables');
      return text(502, KEY_ERROR);
    }
    const got = await fetchAudioUrl(target, telnyxKey, cleanRange);
    if (!got.ok) {
      return text(got.status, 'Recording unavailable (upstream answered HTTP ' + got.status + ').');
    }
    audio = got;
  } else {
    return text(400, 'Send ?id=<recording id> or ?url=<Telnyx recording URL>.');
  }

  const declared = audio.contentLength != null ? parseInt(audio.contentLength, 10) : NaN;
  if (Number.isFinite(declared) && declared > MAX_BYTES) {
    return text(502, 'That recording is over the 5 MB playback cap.');
  }
  if (!audio.bytes || !audio.bytes.byteLength) return text(502, 'That recording downloaded empty.');
  if (audio.bytes.byteLength > MAX_BYTES) {
    return text(502, 'That recording is over the 5 MB playback cap.');
  }

  const contentType = /^audio\//i.test(audio.contentType) || audio.contentType === 'application/octet-stream'
    ? audio.contentType
    : 'audio/mpeg';
  const outHeaders = {
    'Content-Type': contentType,
    'Content-Length': String(audio.bytes.byteLength),
    'Accept-Ranges': 'bytes',
    'Content-Disposition': 'inline',
    'Cache-Control': 'private, no-store',
  };
  if (audio.status === 206 && audio.contentRange) outHeaders['Content-Range'] = audio.contentRange;
  return {
    statusCode: audio.status === 206 ? 206 : 200,
    headers: outHeaders,
    body: audio.bytes.toString('base64'),
    isBase64Encoded: true,
  };
}

exports.handler = async (event) => {
  if (event.httpMethod === 'OPTIONS') return text(200, '');
  if (!isAdmin(event)) return unauth();
  if (event.httpMethod !== 'GET') return text(405, 'Method not allowed.');
  const q = event.queryStringParameters || {};
  if (q.selftest === '1') {
    return json(200, {
      status: 'ok',
      store: DIALER_STORE,
      allowed_host: ALLOWED_HOST,
      presigned_host: PRESIGNED_HOST,
      resolution: 'recordings-api-first',
      max_bytes: MAX_BYTES,
      key_configured: Boolean(process.env.TELNYX_API_KEY),
      note: 'Self-test only — no Telnyx call, $0. The live proof is playing a real recording in the dialer.',
    });
  }
  return handleProxy(event);
};

// ---- test seam: the regression suite injects a fake store through
// this export and stubs global.fetch itself; production never calls
// it. (Same pattern as cc-scribe.js.) ----
exports._test = {
  setStore(s) { testStore = s; },
  allowedTelnyxUrl,
  classifyRecordingUrl,
  downloadRecording,
  MAX_BYTES,
  KEY_ERROR,
};
