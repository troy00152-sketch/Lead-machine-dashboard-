// cc-heygen-avatar.js — talking-head video clips for the Command Center.
//
// Model: heygen/heygen-avatar-6-turbo via OpenRouter's Video
// Generation API (POST https://openrouter.ai/api/v1/videos). It is
// NOT a chat completion: you submit a photo + an audio track and a
// motion prompt, the job renders ASYNCHRONOUSLY, and you poll the
// returned polling_url until it completes. The video length equals
// the audio length.
//
// Pricing (live OpenRouter page, Dec 3, 2026): 1080p $0.05/second,
// 2K $0.0875/second, billed on output seconds. A 5-second clip at
// 1080p is ~$0.25. The exact charge comes back in usage.cost when
// the job completes and is reported verbatim.
//
// What it does: Sam's photo (avatars/roger.webp) + a spoken line
// from his ElevenLabs voice (cc-voice-tts, Roger) becomes a
// lip-synced talking-head clip — the assistant's face actually
// talking on screen, plus intro / onboarding / training clips on
// training.html. The browser supplies the photo and the audio as
// data URIs (it fetches the avatar photo and calls cc-voice-tts
// itself); this function never sees an ElevenLabs key.
//
// Cost guard: the caller must send audioSeconds (measured in the
// browser before submit) and the clip is capped at 60 seconds —
// the most one submit can spend is $3.00 at 1080p. The page shows
// the estimated cost before Troy confirms.
//
// Auth: the dashboard lm_auth cookie (same HMAC check as
// photo-upload.js / cc-voice-tts.js). No cookie = 401, so no
// anonymous caller can spend OpenRouter credits. The key lives
// ONLY in the Netlify env var OPENROUTER_API_KEY — never in
// browser code, never hardcoded. No key -> 503 'not_configured';
// 402 / credit-worded errors -> 402 'no_credit'.
//
// POST { action: 'submit', photo, audio, audioSeconds, prompt?, resolution? }
//      -> { status:'ok', jobId, pollingUrl, status:'pending', estimatedCostUsd }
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
const MODEL = 'heygen/heygen-avatar-6-turbo';
const STORE_NAME = 'heygen-videos';
const TIMEOUT_MS = 25000;
const BACKUP_TIMEOUT_MS = 6000; // best-effort clip backup download
const BACKUP_MAX_BYTES = 6 * 1024 * 1024;
const COOKIE_NAME = 'lm_auth';

// HeyGen-side caps (OpenRouter docs): image ≤ 32 MB, video/audio
// reference ≤ 50 MB. The function caps audio at 60 s — $3.00 max at
// 1080p — and the page shows the estimate before submit.
const MAX_PHOTO_BYTES = 32 * 1024 * 1024;
const MAX_AUDIO_BYTES = 50 * 1024 * 1024;
const MAX_AUDIO_SECONDS = 60;
const MAX_COST_USD = 3.0;
const MAX_PROMPT_CHARS = 1200;
const RATES = { '1080p': 0.05, '2K': 0.0875 };
const DEFAULT_PROMPT = 'Face the camera with a warm smile and use small, natural hand gestures.';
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
// photo-upload.js / cc-voice-tts.js) ----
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
    return json(503, { status: 'not_configured', error: 'Talking clips are not configured yet', setup: 'Add OPENROUTER_API_KEY to this Netlify site’s environment variables (Functions scope), then redeploy.' });
  }
  const resolution = String(body.resolution || '1080p');
  if (!RATES[resolution]) return bad('resolution must be "1080p" or "2K".');
  const prompt = String(body.prompt || DEFAULT_PROMPT).slice(0, MAX_PROMPT_CHARS);
  const audioSeconds = Number(body.audioSeconds);
  if (!Number.isFinite(audioSeconds) || audioSeconds <= 0) {
    return bad('Send audioSeconds — the length of the audio track in seconds, measured before submit.');
  }
  if (audioSeconds > MAX_AUDIO_SECONDS) {
    return bad('Audio is over the 60-second cap — trim the script and try again.');
  }
  const estimatedCostUsd = Math.ceil(audioSeconds) * RATES[resolution];
  if (estimatedCostUsd > MAX_COST_USD) {
    return bad('That clip would cost more than the $3.00 cap — shorten the audio.');
  }
  const photo = parseDataUri(body.photo);
  if (!photo || !/^image\/(jpeg|png|webp)$/.test(photo.mime)) {
    return bad('photo must be a data-URL image (JPEG, PNG, or WebP).');
  }
  if (photo.buf.length > MAX_PHOTO_BYTES) return bad('photo is over the 32 MB limit.');
  const audio = parseDataUri(body.audio);
  if (!audio || !/^audio\/(mpeg|mp3|wav|x-wav|x-m4a|mp4|aac|ogg|flac|webm)$/.test(audio.mime)) {
    return bad('audio must be a data-URL audio track (MP3, WAV, M4A, AAC, OGG, FLAC, or WebM).');
  }
  if (audio.buf.length > MAX_AUDIO_BYTES) return bad('audio is over the 50 MB limit.');

  let store;
  try {
    store = videoStore(event);
  } catch (e) {
    return json(503, { status: 'error', error: 'Clip service is not ready yet.' });
  }

  let res;
  let raw = '';
  try {
    res = await fetchWithTimeout(VIDEOS_URL, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + apiKey,
        'Content-Type': 'application/json',
        'X-Title': 'Command Center talking clip',
      },
      body: JSON.stringify({
        model: MODEL,
        prompt,
        resolution,
        input_references: [
          { type: 'image_url', image_url: { url: body.photo } },
          { type: 'audio_url', audio_url: { url: body.audio } },
        ],
        provider: { options: { heygen: { motion_expressiveness: 'default' } } },
      }),
    }, TIMEOUT_MS);
    raw = await res.text().catch(() => '');
  } catch (e) {
    console.error('[cc-heygen-avatar] submit throw: ' + String((e && e.message) || e));
    return json(502, { status: 'error', error: 'Clip request failed — try again in a moment.' });
  }
  if (!res.ok) {
    if (isBillingError(res.status, raw)) {
      return json(402, { status: 'no_credit', error: 'Talking clips have no credit yet', detail: 'The OpenRouter balance is empty — add prepaid credits in OpenRouter (Credits) and clips wake up on their own.' });
    }
    console.error('[cc-heygen-avatar] submit HTTP ' + res.status + ': ' + raw.slice(0, 300));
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
    kind: 'avatar', // shared 'heygen-videos' store: avatar jobs are
    // kind 'avatar', HeyGen Video jobs (cc-heygen-video.js) are
    // kind 'video'. The training page lists both; the assistant
    // hook only plays kind 'avatar' clips.
    pollingUrl,
    status: data.status || 'pending',
    resolution,
    prompt,
    audioSeconds,
    estimatedCostUsd,
    face: typeof body.face === 'string' ? body.face.slice(0, 40) : '',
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
    audioSeconds,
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
      console.error('[cc-heygen-avatar] backup download HTTP ' + dl.status + ' for job ' + jobId);
      return false;
    }
    const buf = Buffer.from(await dl.arrayBuffer());
    if (!buf.length || buf.length > BACKUP_MAX_BYTES) {
      console.error('[cc-heygen-avatar] backup copy skipped for job ' + jobId + ' (size ' + buf.length + ')');
      return false;
    }
    await store.set(clipKey(jobId), buf, { contentType: 'video/mp4' });
    return true;
  } catch (e) {
    console.error('[cc-heygen-avatar] backup failed for job ' + jobId + ': ' + String((e && e.message) || e));
    return false;
  }
}

async function handleStatus(event, body) {
  const apiKey = process.env.OPENROUTER_API_KEY;
  if (!apiKey) {
    return json(503, { status: 'not_configured', error: 'Talking clips are not configured yet' });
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
  // "Still rendering" forever on a finished job.
  if (job.status === 'completed' && !job.videoUrl && job.storedCopy) {
    job.videoUrl = '/.netlify/functions/cc-heygen-avatar?action=download&job=' + encodeURIComponent(jobId);
  }
  // Fix round 3 — a completed job with no playable video gets ONE
  // backup retry from the unsigned URL persisted on the record
  // (handleStatus stores it on the poll path below). Without this,
  // a job that finished with no urls and no stored copy is terminal
  // and unplayable, and the page keys "Still rendering" off the
  // null videoUrl forever. Old records have no unsignedUrl to retry
  // from — they fall through to the honest completed-no-video
  // response below instead of re-polling.
  if (job.status === 'completed' && !job.videoUrl && !job.storedCopy && job.unsignedUrl) {
    if (await tryBackupCopy(store, jobId, job.unsignedUrl, apiKey)) {
      job.storedCopy = true;
      job.videoUrl = '/.netlify/functions/cc-heygen-avatar?action=download&job=' + encodeURIComponent(jobId);
      try { await writeJob(store, job); } catch (e) { /* ignore */ }
    }
  }
  // A terminal record stays terminal — never re-poll a finished job.
  console.log('[cc-heygen-avatar] status ' + jobId + ': ' + job.status + ' (cached record, videoUrl ' + (job.videoUrl ? 'present' : 'missing') + ')');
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
    console.error('[cc-heygen-avatar] poll throw: ' + String((e && e.message) || e));
    return json(502, { status: 'error', error: 'Clip status check failed — try again in a moment.' });
  }
  if (!res.ok) {
    if (isBillingError(res.status, raw)) {
      return json(402, { status: 'no_credit', error: 'Talking clips have no credit yet' });
    }
    console.error('[cc-heygen-avatar] poll HTTP ' + res.status + ': ' + raw.slice(0, 200));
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
  console.log('[cc-heygen-avatar] status ' + jobId + ': polled ' + status + ' progress=' + (typeof job.progress === 'number' ? job.progress : 'n/a'));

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
      job.videoUrl = '/.netlify/functions/cc-heygen-avatar?action=download&job=' + encodeURIComponent(jobId);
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
  // is the probe run (~/workspace/heygen-dec2/probe-heygen.js).
  if (event.httpMethod === 'GET' && event.queryStringParameters && event.queryStringParameters.selftest === '1') {
    const apiKey = process.env.OPENROUTER_API_KEY;
    if (!apiKey) {
      return json(503, { status: 'not_configured', selftest: true, error: 'Talking clips are not configured yet', setup: 'Add OPENROUTER_API_KEY to this Netlify site’s environment variables (Functions scope), then redeploy.' });
    }
    return json(200, { status: 'ok', selftest: true, model: MODEL, endpoint: VIDEOS_URL, rates: RATES, maxAudioSeconds: MAX_AUDIO_SECONDS, maxCostUsd: MAX_COST_USD });
  }
  if (event.httpMethod === 'GET' && event.queryStringParameters && event.queryStringParameters.action === 'download') {
    if (!isAdmin(event)) return unauth();
    try {
      return await handleDownload(event);
    } catch (e) {
      console.error('[cc-heygen-avatar]', String((e && e.message) || e));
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
    return bad('Body needs action: "submit", "status" or "list"');
  } catch (e) {
    console.error('[cc-heygen-avatar]', String((e && e.message) || e));
    return json(502, { status: 'error', error: 'Clip request failed — try again in a moment.' });
  }
};

// Offline checks (no network): node -e "const a=require('./cc-heygen-avatar.js'); console.log(a._test.MODEL)"
exports._test = {
  MODEL,
  VIDEOS_URL,
  RATES,
  MAX_AUDIO_SECONDS,
  MAX_COST_USD,
  MAX_PROMPT_CHARS,
  DEFAULT_PROMPT,
  parseDataUri,
  validJobId,
  isBillingError,
  setStore(store) { testStore = store || null; },
};
