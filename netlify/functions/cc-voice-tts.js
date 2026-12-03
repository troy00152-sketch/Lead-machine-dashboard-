// netlify/functions/cc-voice-tts.js
// Real human voices for the Command Center (Conversation AI screen
// Listen previews + voice test calls, and the assistant avatar).
// The browser never sees the key: it lives ONLY in the Netlify env
// var ELEVENLABS_API_KEY on this project.
//
// Frontend calls:
//   GET  /.netlify/functions/cc-voice-tts
//        -> { voices: [{ voice_id, name, gender, age, accent, descriptive, use_case }] }
//   POST /.netlify/functions/cc-voice-tts  { voice_id, text }
//        -> audio/mpeg (base64 body) of the spoken line from
//        ElevenLabs; audio/wav when the HeyGen backup voice spoke.
//
// Auth: the dashboard sign-in cookie (lm_auth), same HMAC check as
// buyer-verify.js. Text is capped per call so a runaway page cannot
// burn the monthly character budget.
'use strict';

const crypto = require('crypto');

const API_BASE = 'https://api.elevenlabs.io/v1';
const MODEL_ID = 'eleven_multilingual_v2';
const TIMEOUT_MS = 25000;
const MAX_TEXT_CHARS = 800;
const COOKIE_NAME = 'lm_auth';

// ---- OpenRouter fallback voice (Dec 3, 2026 — sweep wiring) ----
// ElevenLabs is the ONLY primary voice (Sam = Roger). When it fails
// for ANY reason — 401/402 AND quota-out 422, 429, 500, timeouts —
// this function falls back to HeyGen Voice Turbo through OpenRouter.
// (Dec 3 fix: the trigger was 401/402 only, but free-tier quota
// exhaustion answers 422, so a quota-out call 502d twice live with
// no fallback. The response carries X-Voice-Provider:
// heygen-voice-fallback so the caller knows the voice changed, e.g.
// the training clip maker warns that Sam's voice was out and the
// clip uses the backup voice.) The fallback is NEVER a primary: the
// page never selects it.
//
// PRICE + AVAILABILITY (verified Dec 3, 2026): the free variant
// heygen/heygen-voice-1-turbo:free ENDED Nov 30, 2026 (OpenRouter
// listed it as ending 2026-11-30; the offer page confirms it ended
// Dec 1) — the Dec 3 live 502 carried no fallback because the :free
// call died. The fallback therefore uses the PAID turbo slug
// heygen/heygen-voice-1-turbo at $4/M characters (live model page,
// Dec 3): MAX_TEXT_CHARS (800) caps a fallback line at ~$0.0032,
// and it only ever fires when ElevenLabs is already out. If the
// paid slug ever goes away, the 502 detail names it (see below)
// instead of failing silently.
// Free variant shipped 10 voices: nadine, tabitha, bram, gareth,
// noelle, meredith, sabrina, lucian, weston, vincent. Default is
// 'bram' (male-sounding, closest to Sam's register) — verify by
// ear in the walkthrough and swap the constant if it sounds wrong.
// Max 5,000 chars/request; MAX_TEXT_CHARS (800) is already inside it.
const OPENROUTER_SPEECH_URL = 'https://openrouter.ai/api/v1/audio/speech';
const FALLBACK_VOICE_MODEL = 'heygen/heygen-voice-1-turbo';
const FALLBACK_VOICE_ID = 'bram';
// Netlify sync functions must answer within ~26s. The primary call
// already ate part of that budget, so the fallback gets whatever is
// left of a 24s total, clamped to 15s max / 3s min — a slow backup
// must fail fast with a detail instead of letting Netlify kill the
// whole function with a body-less 502.
const TOTAL_BUDGET_MS = 24000;
const FALLBACK_TIMEOUT_MAX_MS = 15000;
const FALLBACK_TIMEOUT_MIN_MS = 3000;
function fallbackTimeoutFor(elapsedMs) {
  return Math.max(FALLBACK_TIMEOUT_MIN_MS, Math.min(FALLBACK_TIMEOUT_MAX_MS, TOTAL_BUDGET_MS - elapsedMs));
}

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
const unauth = () => json(401, { error: 'Not signed in — open the dashboard and sign in first.' });

// ---- sign-in check: verify the dashboard lm_auth cookie (same HMAC as gate) ----
function getCookie(header, name) {
  if (!header) return null;
  for (const part of header.split(';')) {
    const [k, ...rest] = part.trim().split('=');
    if (k === name) return rest.join('=');
  }
  return null;
}
function isSignedIn(event) {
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

async function fetchWithTimeout(url, options, timeoutMs) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), typeof timeoutMs === 'number' ? timeoutMs : TIMEOUT_MS);
  try {
    return await fetch(url, { ...options, signal: ctrl.signal });
  } finally {
    clearTimeout(t);
  }
}

// Wrap raw s16le PCM (mono) in a WAV container so a browser <audio>
// element can play it. HeyGen Voice Turbo streams 44.1 kHz mono PCM
// (its OpenRouter model page); raw PCM needs the provider's sample
// rate to play, so the header carries it. sampleRate defaults to
// 44100 — pass the rate from the response when one is ever given.
function pcmToWav(pcm, sampleRate) {
  const rate = sampleRate || 44100;
  const dataLen = pcm.length;
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + dataLen, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16); // PCM chunk size
  header.writeUInt16LE(1, 20); // PCM format
  header.writeUInt16LE(1, 22); // mono
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 2, 28); // byte rate (16-bit mono)
  header.writeUInt16LE(2, 32); // block align
  header.writeUInt16LE(16, 34); // bits per sample
  header.write('data', 36);
  header.writeUInt32LE(dataLen, 40);
  return Buffer.concat([header, pcm]);
}

// Fallback voice: HeyGen Voice Turbo via OpenRouter.
// Returns { ok: true, response } on success, or { ok: false,
// status, detail } on any failure — the caller puts the detail in
// its 502 so the screen names BOTH engines (the Dec 3 live 502
// named neither: the client discarded the body AND the server never
// said the backup had died). The response is raw audio bytes, not
// JSON; an error comes back as JSON, so a non-audio content-type is
// treated as a failure.
async function speakWithFallback(text, timeoutMs) {
  try {
    const res = await fetchWithTimeout(OPENROUTER_SPEECH_URL, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + process.env.OPENROUTER_API_KEY,
        'Content-Type': 'application/json',
        'X-Title': 'Command Center voice fallback',
      },
      body: JSON.stringify({
        model: FALLBACK_VOICE_MODEL,
        input: text,
        voice: FALLBACK_VOICE_ID,
        // Dec 3, 2026 — HeyGen Voice Turbo serves pcm ONLY on this
        // provider (live 400: response_format "mp3" is not supported.
        // Supported: pcm). Ask for pcm and wrap it as WAV below.
        response_format: 'pcm',
      }),
    }, typeof timeoutMs === 'number' ? timeoutMs : FALLBACK_TIMEOUT_MAX_MS);
    if (!res.ok) {
      const raw = await res.text().catch(() => '');
      const detail = 'HeyGen backup voice answered HTTP ' + res.status + (raw ? ': ' + raw.slice(0, 200) : '');
      console.error('[cc-voice-tts] fallback HTTP ' + res.status + ': ' + raw.slice(0, 300));
      return { ok: false, status: res.status, detail };
    }
    const ct = String((res.headers && res.headers.get && res.headers.get('content-type')) || '');
    if (ct && ct.indexOf('audio/') === -1 && ct.indexOf('application/octet-stream') === -1) {
      return { ok: false, status: res.status, detail: 'HeyGen backup voice answered without audio (content-type ' + ct + ').' };
    }
    const pcm = Buffer.from(await res.arrayBuffer());
    if (!pcm.length) return { ok: false, status: res.status, detail: 'HeyGen backup voice answered with empty audio.' };
    // HeyGen streams 44.1 kHz mono 16-bit little-endian PCM (its
    // OpenRouter model page). Raw PCM does not play in a browser
    // <audio> element, so wrap it in a WAV header at that rate.
    const wav = pcmToWav(pcm, 44100);
    return {
      ok: true,
      response: {
        statusCode: 200,
        headers: { 'Content-Type': 'audio/wav', 'Cache-Control': 'no-store', 'X-Voice-Provider': 'heygen-voice-fallback' },
        body: wav.toString('base64'),
        isBase64Encoded: true,
      },
    };
  } catch (e) {
    const detail = 'HeyGen backup voice did not answer (' + String((e && e.message) || e).slice(0, 120) + ').';
    console.error('[cc-voice-tts] fallback throw: ' + String((e && e.message) || e));
    return { ok: false, status: 0, detail };
  }
}

exports.handler = async (event) => {
  const startedAt = Date.now(); // Netlify 26s budget — see fallbackTimeoutFor
  if (event.httpMethod === 'OPTIONS') return json(200, {});
  if (!isSignedIn(event)) return unauth();

  const apiKey = process.env.ELEVENLABS_API_KEY;
  if (!apiKey) return json(503, { error: 'Voice service is not connected yet.' });

  try {
    if (event.httpMethod === 'GET') {
      const res = await fetchWithTimeout(API_BASE + '/voices', {
        headers: { 'xi-api-key': apiKey },
      });
      if (!res.ok) {
        // (Dec 3 fix) the upstream error used to be swallowed: log the
        // status + body to the Netlify logs and surface a key-free
        // detail so the caller can tell a quota-out from a bad key.
        const raw = await res.text().catch(() => '');
        console.error('[cc-voice-tts] ElevenLabs voices HTTP ' + res.status + ': ' + raw.slice(0, 300));
        return json(502, { error: 'Voice list is unavailable right now.', detail: 'ElevenLabs answered HTTP ' + res.status + (raw ? ': ' + raw.slice(0, 200) : '') });
      }
      const data = await res.json();
      const voices = (data.voices || []).map((v) => {
        const labels = v.labels || {};
        return {
          voice_id: v.voice_id,
          name: v.name,
          gender: labels.gender || null,
          age: labels.age || null,
          accent: labels.accent || null,
          descriptive: labels.descriptive || null,
          use_case: labels.use_case || null,
        };
      });
      return json(200, { voices });
    }

    if (event.httpMethod === 'POST') {
      let body = {};
      try { body = JSON.parse(event.body || '{}'); } catch (e) { return json(400, { error: 'Bad request.' }); }
      const voiceId = String(body.voice_id || '');
      const text = String(body.text || '').trim();
      if (!/^[A-Za-z0-9]{10,40}$/.test(voiceId)) return json(400, { error: 'Unknown voice.' });
      if (!text) return json(400, { error: 'Nothing to say.' });
      if (text.length > MAX_TEXT_CHARS) return json(400, { error: 'That line is too long to speak.' });

      const res = await fetchWithTimeout(
        API_BASE + '/text-to-speech/' + voiceId + '?output_format=mp3_44100_128',
        {
          method: 'POST',
          headers: { 'xi-api-key': apiKey, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            text,
            model_id: MODEL_ID,
            voice_settings: { stability: 0.5, similarity_boost: 0.75 },
          }),
        }
      );
      if (!res.ok) {
        // (Dec 3 fix) the upstream error used to be swallowed — the
        // live failure 502d twice with nothing in the Netlify logs.
        // Log the status + body, then fall back on ANY non-ok
        // ElevenLabs answer (quota exhaustion is a 422, not 401/402).
        // (Fix round 2) the 502 detail now ALSO names the backup
        // voice outcome: the Dec 3 live failure showed no engine and
        // no fallback evidence because the detail blamed ElevenLabs
        // only while the backup (:free, dead Nov 30) died silently.
        const raw = await res.text().catch(() => '');
        console.error('[cc-voice-tts] ElevenLabs TTS HTTP ' + res.status + ': ' + raw.slice(0, 300));
        const elDetail = 'ElevenLabs answered HTTP ' + res.status + (raw ? ': ' + raw.slice(0, 200) : '');
        if (process.env.OPENROUTER_API_KEY) {
          const fb = await speakWithFallback(text, fallbackTimeoutFor(Date.now() - startedAt));
          if (fb.ok) return fb.response;
          return json(502, { error: 'The voice could not speak that line right now.', detail: elDetail + ' — backup voice also failed: ' + fb.detail });
        }
        return json(502, { error: 'The voice could not speak that line right now.', detail: elDetail + ' — backup voice not configured (no OpenRouter key).' });
      }
      const buf = Buffer.from(await res.arrayBuffer());
      return {
        statusCode: 200,
        headers: { 'Content-Type': 'audio/mpeg', 'Cache-Control': 'no-store', 'X-Voice-Provider': 'elevenlabs' },
        body: buf.toString('base64'),
        isBase64Encoded: true,
      };
    }

    return json(405, { error: 'Method not allowed.' });
  } catch (e) {
    console.error('[cc-voice-tts] handler throw: ' + String((e && e.message) || e));
    return json(502, { error: 'Voice service did not answer. Try again.' });
  }
};

// ---- test seam: the regression suite reads the fallback model,
// timeout budget, and the PCM->WAV wrapper through this export;
// production never calls it. ----
exports._test = {
  fallbackTimeoutFor,
  FALLBACK_VOICE_MODEL,
  TOTAL_BUDGET_MS,
  pcmToWav,
};
