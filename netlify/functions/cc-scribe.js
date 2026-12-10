// cc-scribe.js — call transcripts for the Command Center.
//
// Model: elevenlabs/scribe-v2 via OpenRouter's Speech-to-Text API
// (POST https://openrouter.ai/api/v1/audio/transcriptions). It is
// NOT a chat completion: you send base64 audio as JSON
// ({ model, input_audio: { data, format } }) and get back
// { text, usage: { cost } } synchronously.
//
// Pricing (live OpenRouter model page, Dec 3, 2026): $0.000061 per
// audio second ($0.00366/minute — a 4-minute call is ~$0.015).
// The exact charge comes back in usage.cost and is reported
// verbatim — never estimated.
//
// What it does: transcribe Sam's inbound seller calls and Troy's
// calls from the recordings the Telnyx webhook already stores in
// the 'cc-dialer' Blobs store (call.recording.saved -> recordings
// list, see telnyx-voice-webhook.js / cc-dialer-api.js).
//
// HOW A RECORDING IS DOWNLOADED (fix round 2 — the Dec 3 shape was
// wrong): the webhook's recording_urls.mp3 is NOT an
// api.telnyx.com URL. Telnyx stores Voice API recordings in its
// own S3 bucket and the webhook carries a PRE-SIGNED S3 link
// (https://s3.amazonaws.com/telephony-recorder-prod/...?X-Amz-...)
// that lives for 10 minutes only. The Dec 3 fix fetched that link
// WITH Authorization: Bearer TELNYX_API_KEY — S3 answers that with
// HTTP 400 "Only one auth mechanism allowed", the exact live
// failure on two real recordings. And even without the header, the
// stored link is dead 10 minutes after the call, so a later
// transcribe could never use it. The durable path is the
// Recordings API, which mints a FRESH link on demand:
//   GET /v2/recordings/<recordingId> (Bearer) -> data.download_urls.mp3
// The recordingId is stored by the webhook since fix round 2
// (payload.recording_id). Records stored before that have no id —
// for those, the stored link is tried first (it still works inside
// its 10-minute window, fetched WITHOUT an Authorization header),
// and on failure the call's recordings are listed
// (GET /v2/recordings?filter[call_control_id]=<id>) to recover the id.
// Fix round 3 (Dec 3, 2026): Telnyx has NO /v2/calls/:id/recordings
// endpoint — the old path 404d, so recovery silently found nothing
// for every pre-fix record (the live Dec 3 failure: two real
// recordings, list-by-call empty). The real list endpoint is
// GET /v2/recordings with a call_control_id filter.
// Auth rule per URL host: api.telnyx.com -> Bearer + Accept audio;
// S3 pre-signed -> NO Authorization header (the signature rides in
// the query string); any other host is refused outright (never
// fetch an arbitrary stored URL). The key is TELNYX_API_KEY, the
// same env var telnyx-lib.js / telnyx-voice-lib.js /
// cc-buyer-blast.js use — never in code, never in the browser. If
// it is not set in Netlify the transcribe call fails closed with a
// plain message instead of a bare download attempt.
// transcript feeds the existing summarize / deal-check chains
// through cc-model-router.js — same prompts as openrouter-assist.js,
// adapted from "text thread" to "call transcript".
//
// Known limit (documented, not hidden): a Netlify sync function
// must answer within 26s and Scribe runs ~10.7x real-time, so one
// transcribe call is capped at 240 seconds of audio (4 minutes,
// ~22s of inference + overhead). A longer recording is refused
// with a plain message, not silently truncated. Splitting long
// calls (or a background function) is a later round if Troy wants
// it — most seller check-ins land well under 4 minutes.
//
// Auth: the dashboard lm_auth cookie (same HMAC check as
// photo-upload.js / cc-heygen-avatar.js). No cookie = 401, so no
// anonymous caller can spend OpenRouter credits. The key lives
// ONLY in the Netlify env var OPENROUTER_API_KEY — never in
// browser code, never hardcoded. No key -> 503 'not_configured';
// 402 / credit-worded errors -> 402 'no_credit'.
//
// POST { action: 'transcribe', audio?, audioSeconds?, recordingId?, diarize? }
//      -> { status:'ok', text, cost_usd, durationSecs, model,
//           stored (transcript saved on the recording), recordingId }
// POST { action: 'job', recordingId?, transcript?, job: 'summarize'|'deal-check', deal? }
//      -> { status:'ok', job, result, model, tried,
//           transcriptCost_usd (when a transcribe ran first) }
// POST { action: 'transcript', recordingId }
//      -> { status:'ok', text, cost_usd, at, durationSecs }
// POST { action: 'list' }
//      -> { status:'ok', recordings: [recording + transcribed flag] }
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
const router = require('./cc-model-router');

const STT_URL = 'https://openrouter.ai/api/v1/audio/transcriptions';
const TELNYX_API_BASE = 'https://api.telnyx.com/v2';
const MODEL = 'elevenlabs/scribe-v2';
const DIALER_STORE = 'cc-dialer';
const RECORDINGS_KEY = 'recordings';
const TRANSCRIPTS_KEY = 'transcripts';
const TIMEOUT_MS = 25000;
const DOWNLOAD_TIMEOUT_MS = 20000;
const ccAuth = require('./cc-auth');
const COOKIE_NAME = 'lm_auth';

const MAX_AUDIO_SECONDS = 240; // 4 minutes — see the header note
const MAX_AUDIO_BYTES = 25 * 1024 * 1024;
const MAX_TRANSCRIPTS = 200; // stored transcript records kept
const AUDIO_FORMATS = ['mp3', 'wav', 'flac', 'm4a', 'ogg', 'webm', 'aac'];
const MIME_TO_FORMAT = {
  'audio/mpeg': 'mp3', 'audio/mp3': 'mp3', 'audio/wav': 'wav', 'audio/x-wav': 'wav',
  'audio/flac': 'flac', 'audio/x-m4a': 'm4a', 'audio/mp4': 'm4a', 'audio/aac': 'aac',
  'audio/ogg': 'ogg', 'audio/webm': 'webm',
};

// Summarize / deal-check prompts: the same rules as
// openrouter-assist.js ACTIONS, adapted from "text-message thread"
// to "call transcript". FLAGS ONLY for deal-check — never prices.
const JOB_PROMPTS = {
  summarize: {
    job: 'thread-summarize',
    maxTokens: 500,
    system: [
      'You assist Troy, a real estate wholesaler, inside his Command Center.',
      'You are given a transcript of a phone call between his team ("Us") and a home seller ("Seller").',
      'Reply with EXACTLY two short lines and nothing else:',
      'Line 1: a one-sentence summary of where this conversation stands — what the seller wants, any price or timeline they named, and the last thing that happened.',
      'Line 2: starts with "Next move:" followed by the single best next step for Troy.',
      'Use ONLY facts from the transcript. Never invent a price, date, or detail that is not in it.',
    ].join(' '),
    user: (text) => 'Seller call transcript:\n\n' + text,
  },
  'deal-check': {
    job: 'deal-check',
    maxTokens: 600,
    system: [
      'You are a second-eyes deal checker for Troy, a real estate wholesaler.',
      'You are given a call transcript and, when available, the deal facts his own Command Center computed (ARV, MAO, LAO, repairs, comps).',
      'Facts stated in the transcript itself (the seller’s name, the property address) count as given.',
      'Reply with a SHORT bullet list of FLAGS ONLY — nothing else:',
      '- a number that does not reconcile with the others (say which two disagree and by how much);',
      '- a fact that is missing and needed before Troy can trust the numbers;',
      '- a risk in the call (seller hedging, a competing offer, a deadline, a condition).',
      'NEVER compute, restate as your own, or state a new price, ARV, MAO, LAO or offer figure. Quote the given figures only to point at a disagreement.',
      'If no deal facts were given, say so in one line and list the facts needed to check the deal — do not invent them.',
      'If nothing is wrong and nothing is missing, reply with exactly: "No flags — the numbers reconcile and nothing is missing."',
    ].join(' '),
    user: (text, deal) => 'Seller call transcript:\n\n' + text +
      (deal ? '\n\nKnown facts (deal + call):\n\n' + deal : ''),
  },
};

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
function dialerStore(event) {
  if (testStore) return testStore;
  if (!blobs) throw new Error('The @netlify/blobs module is not installed.');
  try {
    if (typeof blobs.connectLambda === 'function' && event) blobs.connectLambda(event);
  } catch (e) { /* best-effort */ }
  return blobs.getStore(DIALER_STORE);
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

// ---- Telnyx recording download (fix round 2 — see the header) ----
// Classify a stored/download URL by host. Returns
// { kind: 'telnyx-api'|'presigned', url } or null when the URL is
// not a fetchable Telnyx/S3 audio link.
function classifyRecordingUrl(raw) {
  if (typeof raw !== 'string' || !raw) return null;
  let u;
  try { u = new URL(raw); } catch (e) { return null; }
  if (u.protocol !== 'https:') return null;
  const host = u.hostname.toLowerCase();
  if (host === 'api.telnyx.com') return { kind: 'telnyx-api', url: u.toString() };
  if (host === 's3.amazonaws.com' || host.endsWith('.s3.amazonaws.com')) {
    return { kind: 'presigned', url: u.toString() };
  }
  return null;
}

// Fetch audio bytes from a classified URL. Bearer auth goes ONLY to
// api.telnyx.com; a pre-signed S3 link is fetched with NO
// Authorization header (S3 400s on "Only one auth mechanism
// allowed" if one is sent). Returns { ok, bytes } or
// { ok: false, status, error, kind }.
async function fetchAudioUrl(url, telnyxKey) {
  const c = classifyRecordingUrl(url);
  if (!c) {
    return { ok: false, status: 400, kind: null, error: 'That recording’s saved link is not a Telnyx or S3 audio link.' };
  }
  const headers = {};
  if (c.kind === 'telnyx-api') {
    headers.Authorization = 'Bearer ' + telnyxKey;
    headers.Accept = 'audio/*';
  }
  let res;
  try {
    res = await fetchWithTimeout(c.url, { method: 'GET', headers }, DOWNLOAD_TIMEOUT_MS);
  } catch (e) {
    console.error('[cc-scribe] recording download throw: ' + String((e && e.message) || e));
    return { ok: false, status: 502, kind: c.kind, error: 'Could not download that recording — try again in a moment.' };
  }
  if (!res.ok) {
    // Log host + path only — a pre-signed URL's query string holds
    // its signature and must never land in a log line.
    console.error('[cc-scribe] recording download HTTP ' + res.status + ' for ' + c.kind + ' ' + c.url.split('?')[0].slice(0, 100));
    return { ok: false, status: res.status, kind: c.kind, error: 'Could not download that recording (Telnyx answered HTTP ' + res.status + ').' };
  }
  const ab = await res.arrayBuffer().catch(() => null);
  if (!ab || !ab.byteLength) return { ok: false, status: 502, kind: c.kind, error: 'That recording downloaded empty.' };
  return { ok: true, bytes: Buffer.from(ab) };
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
    }, DOWNLOAD_TIMEOUT_MS);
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

// Recover a recording id for a call whose record predates the
// webhook storing recordingId (fix round 2). Telnyx's list endpoint
// is GET /v2/recordings with a call_control_id filter (fix round 3:
// the old /v2/calls/:id/recordings path does not exist and 404d).
// Returns the id or null. Prefers a completed recording when the
// call has more than one.
async function recoverRecordingId(telnyxKey, callControlId) {
  if (!callControlId) return null;
  const url = TELNYX_API_BASE + '/recordings?filter%5Bcall_control_id%5D=' + encodeURIComponent(callControlId);
  const r = await telnyxJson(telnyxKey, url);
  if (!r.ok) {
    console.error('[cc-scribe] list-by-call recovery HTTP ' + r.status + ' for call ' + callControlId);
    return null;
  }
  const list = r.data && Array.isArray(r.data.data) ? r.data.data : [];
  const done = list.find((x) => x && typeof x.id === 'string' && x.status === 'completed');
  const first = done || list.find((x) => x && typeof x.id === 'string');
  if (!first) console.error('[cc-scribe] list-by-call recovery: no recordings for call ' + callControlId);
  if (first) console.log('[cc-scribe] list-by-call recovery: call ' + callControlId + ' -> recording ' + first.id);
  return first ? first.id : null;
}

// Resolve a stored recording to audio bytes. Returns
// { ok: true, bytes } or { ok: false, status, error }.
async function downloadRecording(telnyxKey, recording) {
  const recordingId = typeof recording.recordingId === 'string' ? recording.recordingId
    : (typeof recording.recording_id === 'string' ? recording.recording_id : '');
  const callControlId = typeof recording.callControlId === 'string' ? recording.callControlId
    : (typeof recording.id === 'string' ? recording.id : '');

  // 1) Recordings API: a fresh download link, no 10-minute expiry.
  if (recordingId) {
    const r = await telnyxJson(telnyxKey, TELNYX_API_BASE + '/recordings/' + encodeURIComponent(recordingId));
    if (!r.ok) {
      if (r.status === 404) return { ok: false, status: 502, error: 'That recording is no longer on Telnyx (answered HTTP 404).' };
      return { ok: false, status: 502, error: 'Could not look up that recording (' + r.error + ')' };
    }
    const dl = r.data && r.data.data && r.data.data.download_urls;
    const link = (dl && (dl.mp3 || dl.wav)) || '';
    if (!link) return { ok: false, status: 502, error: 'Telnyx has that recording but no download link yet — try again in a moment.' };
    const got = await fetchAudioUrl(link, telnyxKey);
    if (got.ok) return got;
    return { ok: false, status: 502, error: got.error };
  }

  // 2) No recording id (records stored before fix round 2): try the
  // stored webhook link as-is. Inside its 10-minute window a
  // pre-signed S3 link still works.
  if (recording.url) {
    const got = await fetchAudioUrl(recording.url, telnyxKey);
    if (got.ok) return got;
    // A 400/403 on a classified link means the saved link is dead
    // (an expired pre-signed S3 link, or a Telnyx media URL Telnyx
    // no longer serves) — recover the id from the call and retry
    // through the Recordings API.
    if (got.kind && (got.status === 400 || got.status === 403)) {
      const recovered = await recoverRecordingId(telnyxKey, callControlId);
      if (recovered) {
        return downloadRecording(telnyxKey, Object.assign({}, recording, { recordingId: recovered }));
      }
      if (got.kind === 'presigned') {
        return { ok: false, status: 502, error: 'That recording’s saved link has expired (Telnyx links last 10 minutes) and no recording was found for that call.' };
      }
      return { ok: false, status: 502, error: 'That recording could not be downloaded and no recording was found for that call on Telnyx.' };
    }
    return { ok: false, status: 502, error: got.error };
  }
  return { ok: false, status: 502, error: 'That recording has no audio file to download.' };
}

async function readJson(store, key) {
  try {
    const v = await store.get(key, { type: 'json' });
    return v && typeof v === 'object' ? v : null;
  } catch (e) {
    return null;
  }
}

async function transcribeAudio(apiKey, base64, format, diarize) {
  const reqBody = {
    model: MODEL,
    input_audio: { data: base64, format },
    language: 'en',
    response_format: diarize ? 'verbose_json' : 'json',
  };
  if (diarize) reqBody.diarize = true;
  let res;
  let raw = '';
  try {
    res = await fetchWithTimeout(STT_URL, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + apiKey,
        'Content-Type': 'application/json',
        'X-Title': 'Command Center call transcripts',
      },
      body: JSON.stringify(reqBody),
    }, TIMEOUT_MS);
    raw = await res.text().catch(() => '');
  } catch (e) {
    console.error('[cc-scribe] transcribe throw: ' + String((e && e.message) || e));
    return { ok: false, status: 502, error: 'Transcription failed — try again in a moment.' };
  }
  if (!res.ok) {
    if (isBillingError(res.status, raw)) {
      return { ok: false, status: 402, noCredit: true, error: 'Transcripts have no credit yet' };
    }
    console.error('[cc-scribe] transcribe HTTP ' + res.status + ': ' + raw.slice(0, 300));
    return { ok: false, status: 502, error: 'Transcription failed — try again in a moment.', detail: raw.slice(0, 200) };
  }
  let data = null;
  try { data = JSON.parse(raw); } catch (e) { /* below */ }
  const text = data && typeof data.text === 'string' ? data.text : '';
  if (!text) {
    return { ok: false, status: 502, error: 'Transcription came back empty — try again.' };
  }
  const costUsd = data && data.usage && typeof data.usage.cost === 'number' ? data.usage.cost : null;
  return { ok: true, text, cost_usd: costUsd, words: Array.isArray(data.words) ? data.words : null };
}

async function handleTranscribe(event, body) {
  const apiKey = process.env.OPENROUTER_API_KEY;
  if (!apiKey) {
    return json(503, { status: 'not_configured', error: 'Transcripts are not configured yet', setup: 'Add OPENROUTER_API_KEY to this Netlify site’s environment variables (Functions scope), then redeploy.' });
  }
  const diarize = body.diarize === true;
  const recordingId = typeof body.recordingId === 'string' ? body.recordingId : '';

  let store;
  try {
    store = dialerStore(event);
  } catch (e) {
    return json(503, { status: 'error', error: 'Transcript service is not ready yet.' });
  }

  let base64 = null;
  let format = null;
  let durationSecs = null;
  let recording = null;

  if (recordingId) {
    const box = (await readJson(store, RECORDINGS_KEY)) || { recordings: [] };
    recording = (box.recordings || []).find((r) => r && r.id === recordingId) || null;
    if (!recording) return bad('No recording with that id.');
    if (!recording.url) return bad('That recording has no audio file to transcribe.');
    if (typeof recording.durationSecs === 'number') {
      durationSecs = recording.durationSecs;
      if (durationSecs > MAX_AUDIO_SECONDS) {
        return bad('That call runs ' + Math.round(durationSecs / 60) + ' minutes — over the 4-minute one-pass cap. Split the clip and transcribe a part.');
      }
    }
    format = String(recording.format || 'mp3').toLowerCase();
    if (AUDIO_FORMATS.indexOf(format) === -1) format = 'mp3';
    // Download the audio — see downloadRecording (fix round 2):
    // the stored webhook link is a pre-signed S3 URL (10 minutes,
    // no Authorization header), so the Recordings API resolves a
    // fresh link whenever the webhook stored the recording id.
    const telnyxKey = process.env.TELNYX_API_KEY || '';
    if (!telnyxKey) {
      console.error('[cc-scribe] recording download refused: TELNYX_API_KEY is not set in this Netlify site’s environment variables');
      return json(502, { status: 'error', error: 'Could not download that recording (the Telnyx key is not configured — add TELNYX_API_KEY to this Netlify site’s environment variables, then redeploy).' });
    }
    const dl = await downloadRecording(telnyxKey, recording);
    if (!dl.ok) {
      return json(502, { status: 'error', error: dl.error });
    }
    if (dl.bytes.length > MAX_AUDIO_BYTES) return bad('That recording is over the 25 MB cap.');
    base64 = dl.bytes.toString('base64');
  } else {
    const audio = parseDataUri(body.audio);
    if (!audio) return bad('Send audio as a data-URL audio track, or a recordingId.');
    format = MIME_TO_FORMAT[audio.mime] || null;
    if (!format) return bad('audio must be MP3, WAV, M4A, AAC, OGG, FLAC, or WebM.');
    if (audio.buf.length > MAX_AUDIO_BYTES) return bad('audio is over the 25 MB limit.');
    const secs = Number(body.audioSeconds);
    if (!Number.isFinite(secs) || secs <= 0) {
      return bad('Send audioSeconds — the length of the clip in seconds, measured before submit.');
    }
    if (secs > MAX_AUDIO_SECONDS) {
      return bad('That clip runs over the 4-minute one-pass cap — trim it and try again.');
    }
    durationSecs = secs;
    base64 = audio.buf.toString('base64');
  }

  const t = await transcribeAudio(apiKey, base64, format, diarize);
  if (!t.ok) {
    if (t.noCredit) {
      return json(402, { status: 'no_credit', error: t.error, detail: 'The OpenRouter balance is empty — add prepaid credits in OpenRouter (Credits) and transcripts wake up on their own.' });
    }
    return json(t.status || 502, { status: 'error', error: t.error, detail: t.detail || undefined });
  }

  let stored = false;
  if (recording) {
    try {
      const map = (await readJson(store, TRANSCRIPTS_KEY)) || {};
      map[recordingId] = {
        text: t.text,
        at: new Date().toISOString(),
        model: MODEL,
        cost_usd: t.cost_usd,
        durationSecs,
        diarize,
        words: t.words ? t.words.slice(0, 2000) : null,
      };
      const keys = Object.keys(map);
      if (keys.length > MAX_TRANSCRIPTS) {
        // Trim the oldest entries (insertion order).
        keys.slice(0, keys.length - MAX_TRANSCRIPTS).forEach((k) => delete map[k]);
      }
      await store.set(TRANSCRIPTS_KEY, JSON.stringify(map), { contentType: 'application/json' });
      stored = true;
    } catch (e) { /* transcript kept in the response even if the store write fails */ }
  }

  return json(200, {
    status: 'ok',
    text: t.text,
    cost_usd: t.cost_usd,
    durationSecs,
    model: MODEL,
    stored,
    recordingId: recording ? recording.id : null,
  });
}

async function handleJob(event, body) {
  const jobName = String(body.job || '');
  const spec = JOB_PROMPTS[jobName];
  if (!spec) return bad('job must be "summarize" or "deal-check".');
  const recordingId = typeof body.recordingId === 'string' ? body.recordingId : '';

  let store;
  try {
    store = dialerStore(event);
  } catch (e) {
    return json(503, { status: 'error', error: 'Transcript service is not ready yet.' });
  }

  let text = typeof body.transcript === 'string' ? body.transcript.trim() : '';
  let transcriptCostUsd = null;
  if (!text && recordingId) {
    const map = (await readJson(store, TRANSCRIPTS_KEY)) || {};
    if (map[recordingId] && typeof map[recordingId].text === 'string') {
      text = map[recordingId].text;
    } else {
      // No stored transcript — transcribe first, then run the job.
      const r = await handleTranscribe(event, { recordingId, diarize: false });
      if (r.statusCode !== 200) return r;
      const b = JSON.parse(r.body);
      text = b.text;
      transcriptCostUsd = b.cost_usd;
    }
  }
  if (!text) return bad('Send a transcript, or a recordingId with a stored transcript.');

  // Deal facts are caller-supplied, whitelisted the same way
  // openrouter-assist.js does it — the model never prices from them.
  let deal = '';
  if (body.deal && typeof body.deal === 'object' && !Array.isArray(body.deal)) {
    const lines = [];
    ['address', 'sellerName', 'phone', 'arv', 'mao', 'lao', 'repairs', 'offerAmount', 'city', 'state', 'zip'].forEach((f) => {
      const v = body.deal[f];
      if (v !== undefined && v !== null && v !== '') lines.push(f + ': ' + String(v).slice(0, 200));
    });
    deal = lines.join('\n').slice(0, 2000);
  }

  const result = await router.complete({
    job: spec.job,
    messages: [
      { role: 'system', content: spec.system },
      { role: 'user', content: spec.user(text, deal) },
    ],
    maxTokens: spec.maxTokens,
  });
  if (!result.ok) {
    if (result.status === 'no_credit') {
      return json(402, { status: 'no_credit', error: 'That check has no credit yet', detail: 'The AI balance is empty — add prepaid credits and try again.' });
    }
    return json(502, { status: 'error', error: result.error || 'That check failed — try again in a moment.', tried: result.tried || undefined });
  }
  return json(200, {
    status: 'ok',
    job: jobName,
    result: result.content,
    model: result.model,
    tried: result.tried,
    transcriptCost_usd: transcriptCostUsd,
    recordingId: recordingId || null,
  });
}

async function handleTranscript(event, body) {
  const recordingId = typeof body.recordingId === 'string' ? body.recordingId : '';
  if (!recordingId) return bad('Send a recordingId.');
  let store;
  try {
    store = dialerStore(event);
  } catch (e) {
    return json(503, { status: 'error', error: 'Transcript service is not ready yet.' });
  }
  const map = (await readJson(store, TRANSCRIPTS_KEY)) || {};
  const t = map[recordingId];
  if (!t || typeof t.text !== 'string') {
    return json(404, { status: 'error', error: 'That recording has no transcript yet — transcribe it first.' });
  }
  return json(200, {
    status: 'ok',
    recordingId,
    text: t.text,
    cost_usd: typeof t.cost_usd === 'number' ? t.cost_usd : null,
    at: t.at || null,
    durationSecs: typeof t.durationSecs === 'number' ? t.durationSecs : null,
  });
}

async function handleList(event) {
  let store;
  try {
    store = dialerStore(event);
  } catch (e) {
    return json(503, { status: 'error', error: 'Transcript service is not ready yet.' });
  }
  const box = (await readJson(store, RECORDINGS_KEY)) || { recordings: [] };
  const map = (await readJson(store, TRANSCRIPTS_KEY)) || {};
  const recordings = (box.recordings || []).map((r) => ({
    id: r.id,
    phone: r.phone || '',
    name: r.name || '',
    market: r.market || '',
    at: r.at || null,
    durationSecs: typeof r.durationSecs === 'number' ? r.durationSecs : null,
    format: r.format || '',
    url: r.url || '',
    transcribed: Boolean(map[r.id] && typeof map[r.id].text === 'string'),
    transcriptAt: map[r.id] ? map[r.id].at || null : null,
    transcriptCost_usd: map[r.id] && typeof map[r.id].cost_usd === 'number' ? map[r.id].cost_usd : null,
    overCap: typeof r.durationSecs === 'number' && r.durationSecs > MAX_AUDIO_SECONDS,
  }));
  return json(200, { status: 'ok', recordings });
}

exports.handler = async (event) => {
  if (event.httpMethod === 'OPTIONS') return json(200, {});
  // Dec 9, 2026 Irish audit: her calling-only login may use ONLY the
  // live-listen transcription of audio she just captured on her own
  // call (action 'transcribe' with inline audio, no recordingId).
  // Recording list / stored transcripts / jobs stay full-login only —
  // recordings carry no agent field, so Troy's calls must never leak.
  const irishLiveOnly = !isAdmin(event) && ccAuth.isIrish(event);
  if (!isAdmin(event) && !irishLiveOnly) return unauth();

  if (event.httpMethod === 'GET') {
    const q = event.queryStringParameters || {};
    if (q.selftest === '1') {
      return json(200, {
        status: 'ok',
        model: MODEL,
        per_second_usd: 0.000061,
        max_audio_seconds: MAX_AUDIO_SECONDS,
        key_configured: Boolean(process.env.OPENROUTER_API_KEY),
        store: DIALER_STORE,
        note: 'Self-test only — no model call, $0. The live proof is the probe run.',
      });
    }
    return json(405, { status: 'error', error: 'Method not allowed.' });
  }
  if (event.httpMethod !== 'POST') return json(405, { status: 'error', error: 'Method not allowed.' });
  let body = {};
  try { body = JSON.parse(event.body || '{}'); } catch (e) { return bad('Bad request.'); }
  const action = String(body.action || '');
  if (irishLiveOnly && !(action === 'transcribe' && body.audio && !body.recordingId)) {
    return json(403, { status: 'error', error: 'Calling access only — recordings are not part of the calling login.' });
  }
  if (action === 'transcribe') return handleTranscribe(event, body);
  if (action === 'transcript') return handleTranscript(event, body);
  if (action === 'job') return handleJob(event, body);
  if (action === 'list') return handleList(event);
  return bad('Unknown action.');
};

// ---- test seam: the regression suite injects a fake store through
// this export and stubs global.fetch itself; production never calls
// it. (Same pattern as cc-heygen-avatar.js.) ----
exports._test = {
  setStore(s) { testStore = s; },
  parseDataUri,
  MAX_AUDIO_SECONDS,
  classifyRecordingUrl,
  downloadRecording,
};
