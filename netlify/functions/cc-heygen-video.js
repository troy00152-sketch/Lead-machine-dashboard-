// cc-heygen-video.js — general video clips for the Command Center.
//
// Model: heygen/heygen-video-1 via OpenRouter's Video Generation
// API (POST https://openrouter.ai/api/v1/videos). It is NOT a chat
// completion and NOT an avatar: you send a text prompt (and
// optionally a first-frame image) and a short clip renders
// ASYNCHRONOUSLY — submit returns a polling_url, the function
// polls it to completed. The prompt drives the whole scene and
// the audio (dialogue, ambience, sound effects) is synthesized in
// the same call. There is no lip-sync/script step.
//
// Pricing (live OpenRouter model page, Dec 3, 2026): text-to-video
// from $0.02/second at 480p to $0.075/second at 2K; reference-to-
// video $0.025/s at 480p to $0.095/s at 2K (over 15 s); $0.04 per
// reference image after the first 2. The page publishes only the
// 480p and 2K endpoints — 768p / 1080p rates are NOT published per
// resolution, so the estimate for those is null ("exact cost shows
// when it finishes") and the real charge comes back in usage.cost
// when the job completes. A 5-second clip at 480p is ~$0.10.
// Clips run 5-30 seconds; resolutions 480p / 768p / 1080p / 2K;
// aspect ratios 21:9, 16:9, 4:3, 1:1, 3:4, 9:16.
//
// First frame: the caller may send one image as `firstFrame`
// (data URL). It rides as frame_images: [{ frame_type:
// 'first_frame', image_url: { url } }] — the item shape mirrors
// the documented input_references item shape ({ type, image_url:
// { url } }) with frame_type in place of type. That shape is the
// one part of this function NOT verbatim in OpenRouter's docs (the
// frame_images child attributes are collapsed there); the probe's
// first-frame leg is the live proof — if it 400s, the error is
// recorded verbatim and the shape gets fixed from the real error.
// The prompt-only leg needs no frame_images at all.
//
// What it does: training / onboarding / buyer-facing clips on
// training.html — "show the new buyer how the cash offer works",
// a 10-second intro, a market walkthrough. Same 'heygen-videos'
// Blobs store as the avatar clips (kind 'video' here, kind
// 'avatar' there); the training page lists both, the assistant
// hook only plays kind 'avatar'.
//
// Cost guard: clips are capped at 30 seconds and the worst-case
// estimate (ceiling rate $0.095/s x 30 s) at $3.00 — the page
// shows the estimate before Troy confirms.
//
// Auth: the dashboard lm_auth cookie (same HMAC check as
// photo-upload.js / cc-heygen-avatar.js). No cookie = 401, so no
// anonymous caller can spend OpenRouter credits. The key lives
// ONLY in the Netlify env var OPENROUTER_API_KEY — never in
// browser code, never hardcoded. No key -> 503 'not_configured';
// 402 / credit-worded errors -> 402 'no_credit'.
//
// POST { action: 'submit', prompt, duration (5-30), resolution?,
//        aspect_ratio?, firstFrame?, title? }
//      NOTE: generate_audio is NEVER sent — heygen-video-1 rejects it
//      with a 400 ("generate_audio is not supported for this model").
//      The prompt drives the scene audio.
//      -> { status:'ok', jobId, pollingUrl, status:'pending',
//           estimatedCostUsd (null when the rate is unpublished) }
// POST { action: 'status', jobId }
//      -> pending/in_progress: { status, progress, statusDetail }
//      -> completed: { status:'completed', videoUrl (signed, plays in
//         the browser, expires at expiresAt), cost_usd, storedCopy }
//      -> failed/cancelled/expired: { status:'failed', error }
// POST { action: 'list' } -> { status:'ok', clips: [job records, newest first] }
// GET  ?action=download&job=<jobId> — the stored clip copy when one
//      was saved, else a redirect to a fresh signed OpenRouter URL.
// GET  ?selftest=1 — key + wiring check only, NO model call, $0.
//      (The live proof is the probe run: ~/workspace/heygen-dec2/)
//
'use strict';

const crypto = require('crypto');

let blobs = null;
try {
  blobs = require('@netlify/blobs');
} catch (e) {
  blobs = null;
}

const VIDEOS_URL = 'https://openrouter.ai/api/v1/videos';
const MODEL = 'heygen/heygen-video-1';
const STORE_NAME = 'heygen-videos';
const TIMEOUT_MS = 25000;
const BACKUP_TIMEOUT_MS = 6000; // best-effort clip backup download
const BACKUP_MAX_BYTES = 6 * 1024 * 1024;
const COOKIE_NAME = 'lm_auth';

// HeyGen Video caps (OpenRouter docs + model page): clips 5-30 s.
// RATES holds ONLY the per-resolution rates the model page
// publishes (480p, 2K). 768p / 1080p have no published rate —
// their estimate is null and the exact cost comes from usage.cost.
const MAX_PHOTO_BYTES = 32 * 1024 * 1024;
const MIN_DURATION_SECONDS = 5;
const MAX_DURATION_SECONDS = 30;
const MAX_COST_USD = 3.0;
const CEILING_RATE = 0.095; // highest published rate (ref-to-video 2K, over 15 s)
const MAX_PROMPT_CHARS = 1200;
const RATES = { '480p': 0.02, '2K': 0.075 };
const RESOLUTIONS = ['480p', '768p', '1080p', '2K'];
const ASPECT_RATIOS = ['16:9', '9:16', '1:1', '4:3', '3:4', '3:2', '2:3', '21:9', '9:21', '2:1', '5:2'];
const TERMINAL = ['completed', 'failed', 'cancelled', 'expired'];

const JSON_HEADERS = {
  'Content-Type': 'application/json',
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Cache-Control': 'no-store',
};
function json(status, obj) {
  return { statusCode: status, headers: JSON_HEADERS, body: JSON.stringify(obj) };
}
const unauth = () => json(401, { status: 'error', error: 'Not signed in — open the dashboard and sign in first.' });
const bad = (msg) => json(400, { status: 'error', error: msg });

// ---- admin auth: verify the dashboard lm_auth cookie (same HMAC as
// photo-upload.js / cc-heygen-avatar.js) ----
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

// ---- store (test-injectable, same pattern as photo-upload.js) ----
let testStore = null;
function videoStore(event) {
  if (testStore) return testStore;
  if (!blobs) throw new Error('The @netlify/blobs module is not installed.');
  try {
    if (typeof blobs.connectLambda === 'function' && event) blobs.connectLambda(event);
  } catch (e) { /* best-effort */ }
  return blobs.getStore(STORE_NAME);
}

function jobKey(jobId) {
  return 'jobs/' + jobId + '.json';
}
function clipKey(jobId) {
  return 'clips/' + jobId + '.mp4';
}
function validJobId(jobId) {
  return typeof jobId === 'string' && /^gen-vid-\d+-[A-Za-z0-9]{20}$/.test(jobId);
}

function isBillingError(httpStatus, bodyText) {
  if (httpStatus === 402) return true;
  if ((httpStatus === 400 || httpStatus === 403) && /credit|billing|balance/i.test(bodyText || '')) return true;
  return false;
}

// Parse a data URI: returns { mime, buf } or null. The caller checks
// the mime against its own allow-list and the size against its cap.
function parseDataUri(raw) {
  if (typeof raw !== 'string') return null;
  const m = /^data:([A-Za-z0-9!#$&^_.+-]+\/[A-Za-z0-9!#$&^_.+-]+);base64,([A-Za-z0-9+/=]+)$/.exec(raw);
  if (!m) return null;
  let buf;
  try {
    buf = Buffer.from(m[2], 'base64');
  } catch (e) {
    return null;
  }
  if (!buf.length) return null;
  return { mime: m[1].toLowerCase(), buf };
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

async function readJob(store, jobId) {
  try {
    const v = await store.get(jobKey(jobId), { type: 'json' });
    return v && typeof v === 'object' ? v : null;
  } catch (e) {
    return null;
  }
}
async function writeJob(store, job) {
  await store.set(jobKey(job.jobId), JSON.stringify(job), { contentType: 'application/json' });
}

async function handleSubmit(event, body) {
  const apiKey = process.env.OPENROUTER_API_KEY;
  if (!apiKey) {
    return json(503, { status: 'not_configured', error: 'Video clips are not configured yet', setup: 'Add OPENROUTER_API_KEY to this Netlify site’s environment variables (Functions scope), then redeploy.' });
  }
  const prompt = String(body.prompt || '').trim();
  if (!prompt) return bad('Type what the video should show first.');
  if (prompt.length > MAX_PROMPT_CHARS) {
    return bad('That prompt is over the 1,200-character cap — trim it and try again.');
  }
  const duration = Number(body.duration);
  if (!Number.isInteger(duration) || duration < MIN_DURATION_SECONDS || duration > MAX_DURATION_SECONDS) {
    return bad('duration must be a whole number of seconds from 5 to 30.');
  }
  const resolution = String(body.resolution || '480p');
  if (RESOLUTIONS.indexOf(resolution) === -1) return bad('resolution must be one of: ' + RESOLUTIONS.join(', ') + '.');
  const aspectRatio = body.aspect_ratio == null ? null : String(body.aspect_ratio);
  if (aspectRatio !== null && ASPECT_RATIOS.indexOf(aspectRatio) === -1) {
    return bad('aspect_ratio must be one of: ' + ASPECT_RATIOS.join(', ') + '.');
  }
  // heygen-video-1 does NOT accept generate_audio (live 400, Dec 3:
  // "generate_audio is not supported for this model") — the field is
  // never sent. The prompt drives the scene audio. A caller-supplied
  // generate_audio is ignored, never forwarded.
  const generateAudio = false;
  let firstFrame = null;
  if (body.firstFrame != null && body.firstFrame !== '') {
    firstFrame = parseDataUri(body.firstFrame);
    if (!firstFrame || !/^image\/(jpeg|png|webp)$/.test(firstFrame.mime)) {
      return bad('firstFrame must be a data-URL image (JPEG, PNG, or WebP).');
    }
    if (firstFrame.buf.length > MAX_PHOTO_BYTES) return bad('firstFrame is over the 32 MB limit.');
  }
  // Estimate only where the model page publishes a rate; the cap
  // check uses the ceiling rate so an unpublished resolution can
  // never blow past $3.00 either.
  const rate = RATES[resolution] || null;
  const estimatedCostUsd = rate === null ? null : duration * rate;
  if (duration * CEILING_RATE > MAX_COST_USD) {
    return bad('That clip would cost more than the $3.00 cap — shorten it.');
  }

  let store;
  try {
    store = videoStore(event);
  } catch (e) {
    return json(503, { status: 'error', error: 'Clip service is not ready yet.' });
  }

  const reqBody = {
    model: MODEL,
    prompt,
    duration,
    resolution,
  };
  if (aspectRatio) reqBody.aspect_ratio = aspectRatio;
  if (firstFrame) {
    // First-frame image (see the header note on this shape).
    reqBody.frame_images = [{ frame_type: 'first_frame', image_url: { url: body.firstFrame } }];
  }

  let res;
  let raw = '';
  try {
    res = await fetchWithTimeout(VIDEOS_URL, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + apiKey,
        'Content-Type': 'application/json',
        'X-Title': 'Command Center video clip',
      },
      body: JSON.stringify(reqBody),
    }, TIMEOUT_MS);
    raw = await res.text().catch(() => '');
  } catch (e) {
    console.error('[cc-heygen-video] submit throw: ' + String((e && e.message) || e));
    return json(502, { status: 'error', error: 'Clip request failed — try again in a moment.' });
  }
  if (!res.ok) {
    if (isBillingError(res.status, raw)) {
      return json(402, { status: 'no_credit', error: 'Video clips have no credit yet', detail: 'The OpenRouter balance is empty — add prepaid credits in OpenRouter (Credits) and clips wake up on their own.' });
    }
    console.error('[cc-heygen-video] submit HTTP ' + res.status + ': ' + raw.slice(0, 300));
    return json(502, { status: 'error', error: 'Clip request failed — try again in a moment.', detail: raw.slice(0, 200) });
  }
  let data = null;
  try { data = JSON.parse(raw); } catch (e) { /* below */ }
  const jobId = data && (data.id || data.generation_id);
  const pollingUrl = data && data.polling_url;
  if (!jobId || !pollingUrl) {
    return json(502, { status: 'error', error: 'Clip request came back unreadable — try again.' });
  }
  const job = {
    jobId,
    kind: 'video', // shared 'heygen-videos' store with cc-heygen-avatar.js
    pollingUrl,
    status: data.status || 'pending',
    resolution,
    aspect_ratio: aspectRatio,
    prompt: prompt.slice(0, 500),
    durationSeconds: duration,
    hasFirstFrame: Boolean(firstFrame),
    generateAudio,
    estimatedCostUsd,
    title: typeof body.title === 'string' ? body.title.slice(0, 120) : '',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    videoUrl: null,
    cost_usd: null,
    expiresAt: null,
    storedCopy: false,
  };
  try {
    await writeJob(store, job);
  } catch (e) { /* record-keeping failure must not fail the submit */ }
  return json(200, {
    status: 'ok',
    jobId,
    pollingUrl,
    jobStatus: job.status,
    estimatedCostUsd,
    durationSeconds: duration,
    resolution,
  });
}

// Best-effort backup copy in the Blobs store (small clips only,
// short internal timeout): the signed URL expires, a stored copy
// does not. Returns true when a copy was stored. A failed backup
// never throws — it is LOGGED (fix round 3: the old code swallowed
// backup failures silently, so a completed job with no urls and no
// stored copy looked exactly like a job still rendering).
async function tryBackupCopy(store, jobId, unsignedUrl, apiKey) {
  try {
    const dl = await fetchWithTimeout(unsignedUrl, {
      method: 'GET',
      headers: { Authorization: 'Bearer ' + apiKey },
    }, BACKUP_TIMEOUT_MS);
    if (!dl.ok) {
      console.error('[cc-heygen-video] backup download HTTP ' + dl.status + ' for job ' + jobId);
      return false;
    }
    const buf = Buffer.from(await dl.arrayBuffer());
    if (!buf.length || buf.length > BACKUP_MAX_BYTES) {
      console.error('[cc-heygen-video] backup copy skipped for job ' + jobId + ' (size ' + buf.length + ')');
      return false;
    }
    await store.set(clipKey(jobId), buf, { contentType: 'video/mp4' });
    return true;
  } catch (e) {
    console.error('[cc-heygen-video] backup failed for job ' + jobId + ': ' + String((e && e.message) || e));
    return false;
  }
}

async function handleStatus(event, body) {
  const apiKey = process.env.OPENROUTER_API_KEY;
  if (!apiKey) {
    return json(503, { status: 'not_configured', error: 'Video clips are not configured yet' });
  }
  const jobId = String(body.jobId || '');
  if (!validJobId(jobId)) return bad('Missing or invalid jobId.');
  let store;
  try {
    store = videoStore(event);
  } catch (e) {
    return json(503, { status: 'error', error: 'Clip service is not ready yet.' });
  }
  const job = await readJob(store, jobId);
  if (!job) return json(404, { status: 'error', error: 'No such clip job.' });
  // Dec 3, 2026 — a job can complete with no signed URL in the
  // response (OpenRouter only returns urls "when the stored copy
  // exists"). If we hold a stored copy, point the page at the
  // download action that serves it — otherwise the page shows
  // "Still rendering" forever on a finished job (kitchen clip,
  // still rendering 25 min after submit).
  if (job.status === 'completed' && !job.videoUrl && job.storedCopy) {
    job.videoUrl = '/.netlify/functions/cc-heygen-video?action=download&job=' + encodeURIComponent(jobId);
  }
  // Fix round 3 — a completed job with no playable video gets ONE
  // backup retry from the unsigned URL persisted on the record
  // (handleStatus stores it on the poll path below). Without this,
  // a job that finished with no urls and no stored copy is terminal
  // and unplayable, and the page keys "Still rendering" off the
  // null videoUrl forever. Old records (e.g. the kitchen clip) have
  // no unsignedUrl to retry from — they fall through to the honest
  // completed-no-video response below instead of re-polling.
  if (job.status === 'completed' && !job.videoUrl && !job.storedCopy && job.unsignedUrl) {
    if (await tryBackupCopy(store, jobId, job.unsignedUrl, apiKey)) {
      job.storedCopy = true;
      job.videoUrl = '/.netlify/functions/cc-heygen-video?action=download&job=' + encodeURIComponent(jobId);
      try { await writeJob(store, job); } catch (e) { /* ignore */ }
    }
  }
  // A terminal record stays terminal — never re-poll a finished job.
  console.log('[cc-heygen-video] status ' + jobId + ': ' + job.status + ' (cached record, videoUrl ' + (job.videoUrl ? 'present' : 'missing') + ')');
  if (TERMINAL.indexOf(job.status) !== -1 && job.status === 'completed' && job.videoUrl) {
    return json(200, {
      status: 'ok', jobId, jobStatus: 'completed', videoUrl: job.videoUrl,
      cost_usd: job.cost_usd, expiresAt: job.expiresAt, storedCopy: !!job.storedCopy,
      videoMissing: false, error: null,
    });
  }
  if (TERMINAL.indexOf(job.status) !== -1 && job.status === 'completed') {
    // Finished, but no playable video (no signed URL, no stored
    // copy, backup failed or no unsigned URL to retry from). Say so
    // plainly — the page must never show "Still rendering" for a
    // job that is done.
    return json(200, {
      status: 'ok', jobId, jobStatus: 'completed', videoUrl: null, videoMissing: true,
      cost_usd: job.cost_usd, expiresAt: job.expiresAt, storedCopy: !!job.storedCopy,
      error: 'This clip finished, but the video file is unavailable — the download did not come back from the video service. Try Check now again; if it stays unavailable, submit the clip again.',
    });
  }
  if (TERMINAL.indexOf(job.status) !== -1) {
    return json(200, { status: 'ok', jobId, jobStatus: job.status, error: job.error || null });
  }

  let res;
  let raw = '';
  try {
    res = await fetchWithTimeout(job.pollingUrl, {
      method: 'GET',
      headers: { Authorization: 'Bearer ' + apiKey },
    }, TIMEOUT_MS);
    raw = await res.text().catch(() => '');
  } catch (e) {
    console.error('[cc-heygen-video] poll throw: ' + String((e && e.message) || e));
    return json(502, { status: 'error', error: 'Clip status check failed — try again in a moment.' });
  }
  if (!res.ok) {
    if (isBillingError(res.status, raw)) {
      return json(402, { status: 'no_credit', error: 'Video clips have no credit yet' });
    }
    console.error('[cc-heygen-video] poll HTTP ' + res.status + ': ' + raw.slice(0, 200));
    return json(502, { status: 'error', error: 'Clip status check failed — try again in a moment.' });
  }
  let data = null;
  try { data = JSON.parse(raw); } catch (e) { /* below */ }
  const status = (data && data.status) || 'pending';
  job.status = status;
  job.updatedAt = new Date().toISOString();
  if (typeof data.progress === 'number') job.progress = data.progress;
  if (data.status_detail) job.statusDetail = data.status_detail;
  // Fix round 3 — log every poll outcome: the Dec 3 video logs were
  // duration-only, so a stuck clip's state was unknowable from logs.
  console.log('[cc-heygen-video] status ' + jobId + ': polled ' + status + ' progress=' + (typeof job.progress === 'number' ? job.progress : 'n/a'));

  if (status === 'completed') {
    const urls = Array.isArray(data.urls) ? data.urls : [];
    const unsigned = Array.isArray(data.unsigned_urls) ? data.unsigned_urls : [];
    job.videoUrl = urls[0] || null;
    if (typeof data.expires_at === 'number') job.expiresAt = data.expires_at;
    if (data.usage && typeof data.usage.cost === 'number') job.cost_usd = data.usage.cost;
    // Persist the unsigned URL on the record (fix round 3): the
    // status response's unsigned_urls are otherwise lost, so a
    // later status check on a completed-no-video job has nothing
    // to retry the backup from.
    if (unsigned[0]) job.unsignedUrl = unsigned[0];
    if (urls[0]) job.signedUrl = urls[0];
    // Best-effort backup copy in the Blobs store (small clips only,
    // short internal timeout): the signed URL expires, a stored
    // copy does not. A failed backup never fails the status call.
    if (unsigned[0] && await tryBackupCopy(store, jobId, unsigned[0], apiKey)) {
      job.storedCopy = true;
    }
    // Same stored-copy fallback as above: the poll overwrote
    // job.videoUrl from urls, which can be empty on a completed job.
    if (!job.videoUrl && job.storedCopy) {
      job.videoUrl = '/.netlify/functions/cc-heygen-video?action=download&job=' + encodeURIComponent(jobId);
    }
    try { await writeJob(store, job); } catch (e) { /* ignore */ }
    return json(200, {
      status: 'ok', jobId, jobStatus: 'completed', videoUrl: job.videoUrl,
      cost_usd: job.cost_usd, expiresAt: job.expiresAt, storedCopy: !!job.storedCopy,
      videoMissing: !job.videoUrl,
      error: job.videoUrl ? null : 'This clip finished, but the video file is unavailable — the download did not come back from the video service. Try Check now again; if it stays unavailable, submit the clip again.',
    });
  }
  if (TERMINAL.indexOf(status) !== -1) {
    job.error = (data && data.error) || ('Video job ' + status);
    try { await writeJob(store, job); } catch (e) { /* ignore */ }
    return json(200, { status: 'ok', jobId, jobStatus: status, error: job.error });
  }
  try { await writeJob(store, job); } catch (e) { /* ignore */ }
  // Fix round 3 — surface the job's age so a stuck render is
  // diagnosable on the page instead of an endless "Still rendering".
  const ageMinutes = job.createdAt ? Math.max(0, Math.round((Date.now() - Date.parse(job.createdAt)) / 60000)) : null;
  return json(200, {
    status: 'ok', jobId, jobStatus: status, progress: job.progress ?? null, statusDetail: job.statusDetail || null,
    ageMinutes, stale: ageMinutes != null && ageMinutes >= 30,
  });
}

async function handleList(event) {
  let store;
  try {
    store = videoStore(event);
  } catch (e) {
    return json(503, { status: 'error', error: 'Clip service is not ready yet.' });
  }
  let entries = [];
  try {
    const listed = await store.list({ prefix: 'jobs/' });
    const blobsList = (listed && listed.blobs) || [];
    for (const b of blobsList) {
      try {
        const job = await store.get(b.key, { type: 'json' });
        if (job && job.jobId) entries.push(job);
      } catch (e) { /* skip unreadable record */ }
    }
  } catch (e) {
    return json(502, { status: 'error', error: 'Could not list clips.' });
  }
  entries.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
  return json(200, { status: 'ok', clips: entries });
}

async function handleDownload(event) {
  const jobId = String((event.queryStringParameters || {}).job || '');
  if (!validJobId(jobId)) return bad('Missing or invalid job.');
  let store;
  try {
    store = videoStore(event);
  } catch (e) {
    return json(503, { status: 'error', error: 'Clip service is not ready yet.' });
  }
  // Stored copy first — it never expires.
  try {
    const data = await store.get(clipKey(jobId), { type: 'arrayBuffer' });
    if (data) {
      const buf = Buffer.from(data);
      if (buf.length && buf.length <= BACKUP_MAX_BYTES) {
        return {
          statusCode: 200,
          headers: { 'Content-Type': 'video/mp4', 'Cache-Control': 'private, no-store', 'Content-Length': String(buf.length) },
          body: buf.toString('base64'),
          isBase64Encoded: true,
        };
      }
    }
  } catch (e) { /* fall through to the signed URL */ }
  const job = await readJob(store, jobId);
  if (job && job.videoUrl) {
    return { statusCode: 302, headers: { Location: job.videoUrl, 'Cache-Control': 'no-store' }, body: '' };
  }
  return json(404, { status: 'error', error: 'No clip video available for this job yet.' });
}

exports.handler = async (event) => {
  if (event.httpMethod === 'OPTIONS') {
    return { statusCode: 204, headers: JSON_HEADERS, body: '' };
  }
  if (!isAdmin(event)) return unauth(); /* raw-401: auth before selftest/method */
  // Self-test: GET ?selftest=1 checks the key + wiring only — it
  // makes NO model call, so verification costs $0. The live proof
  // is the probe run (~/workspace/heygen-dec2/).
  if (event.httpMethod === 'GET' && event.queryStringParameters && event.queryStringParameters.selftest === '1') {
    const apiKey = process.env.OPENROUTER_API_KEY;
    if (!apiKey) {
      return json(503, { status: 'not_configured', selftest: true, error: 'Video clips are not configured yet', setup: 'Add OPENROUTER_API_KEY to this Netlify site’s environment variables (Functions scope), then redeploy.' });
    }
    return json(200, { status: 'ok', selftest: true, model: MODEL, endpoint: VIDEOS_URL, rates: RATES, ceilingRate: CEILING_RATE, resolutions: RESOLUTIONS, minDurationSeconds: MIN_DURATION_SECONDS, maxDurationSeconds: MAX_DURATION_SECONDS, maxCostUsd: MAX_COST_USD });
  }
  if (event.httpMethod === 'GET' && event.queryStringParameters && event.queryStringParameters.action === 'download') {
    if (!isAdmin(event)) return unauth();
    try {
      return await handleDownload(event);
    } catch (e) {
      console.error('[cc-heygen-video]', String((e && e.message) || e));
      return json(502, { status: 'error', error: 'Clip download failed — try again in a moment.' });
    }
  }
  if (event.httpMethod !== 'POST') {
    return json(405, { status: 'error', error: 'Method Not Allowed' });
  }
  if (!isAdmin(event)) return unauth();
  let body;
  try {
    body = JSON.parse(event.body || '{}');
  } catch (e) {
    return bad('Bad JSON body');
  }
  const action = String(body.action || '');
  try {
    if (action === 'submit') return await handleSubmit(event, body);
    if (action === 'status') return await handleStatus(event, body);
    if (action === 'list') return await handleList(event);
    return bad('Unknown action.');
  } catch (e) {
    console.error('[cc-heygen-video]', String((e && e.message) || e));
    return json(502, { status: 'error', error: 'Clip service did not answer. Try again.' });
  }
};

// ---- test seam: the regression suite injects a fake store through
// this export and stubs global.fetch itself; production never calls
// it. (Same pattern as cc-heygen-avatar.js.) ----
exports._test = {
  setStore(s) { testStore = s; },
  parseDataUri,
  validJobId,
  RATES,
};
