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
//        -> audio/mpeg (base64 body) of the spoken line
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
// ElevenLabs is the ONLY primary voice (Sam = Roger). When its
// 10k-char/mo free tier runs out it answers 401/402 — and ONLY
// then, this function falls back to HeyGen Voice Turbo through
// OpenRouter. The fallback is NEVER a primary: the page never
// selects it, and the response carries
// X-Voice-Provider: heygen-voice-fallback so the caller knows the
// voice changed (e.g. the training clip maker warns that Sam's
// voice was out and the clip uses the backup voice).
//
// PRICE CORRECTION (live OpenRouter model page, Dec 3, 2026): the
// free variant is heygen/heygen-voice-1-turbo:free — $0. The BARE
// slug heygen/heygen-voice-1-turbo bills $4/M characters, so the
// fallback MUST use the :free slug. The probe verifies the $0 by
// reading the key usage before/after (the /audio/speech response
// is raw audio bytes and carries no per-call usage object).
// Free variant ships 10 voices: nadine, tabitha, bram, gareth,
// noelle, meredith, sabrina, lucian, weston, vincent. Default is
// 'bram' (male-sounding, closest to Sam's register) — verify by
// ear in the walkthrough and swap the constant if it sounds wrong.
// Max 5,000 chars/request; MAX_TEXT_CHARS (800) is already inside it.
const OPENROUTER_SPEECH_URL = 'https://openrouter.ai/api/v1/audio/speech';
const FALLBACK_VOICE_MODEL = 'heygen/heygen-voice-1-turbo:free';
const FALLBACK_VOICE_ID = 'bram';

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

async function fetchWithTimeout(url, options) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    return await fetch(url, { ...options, signal: ctrl.signal });
  } finally {
    clearTimeout(t);
  }
}

// Fallback voice: HeyGen Voice Turbo (:free) via OpenRouter.
// Returns the audio response (base64 mp3) on success, null on any
// failure — the caller then falls through to the plain 502. The
// response is raw audio bytes, not JSON; an error comes back as
// JSON, so a non-audio content-type is treated as a failure.
async function speakWithFallback(text) {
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
        response_format: 'mp3',
      }),
    });
    if (!res.ok) return null;
    const ct = String((res.headers && res.headers.get && res.headers.get('content-type')) || '');
    if (ct && ct.indexOf('audio/') === -1 && ct.indexOf('application/octet-stream') === -1) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    if (!buf.length) return null;
    return {
      statusCode: 200,
      headers: { 'Content-Type': 'audio/mpeg', 'Cache-Control': 'no-store', 'X-Voice-Provider': 'heygen-voice-fallback' },
      body: buf.toString('base64'),
      isBase64Encoded: true,
    };
  } catch (e) {
    return null;
  }
}

exports.handler = async (event) => {
  if (event.httpMethod === 'OPTIONS') return json(200, {});
  if (!isSignedIn(event)) return unauth();

  const apiKey = process.env.ELEVENLABS_API_KEY;
  if (!apiKey) return json(503, { error: 'Voice service is not connected yet.' });

  try {
    if (event.httpMethod === 'GET') {
      const res = await fetchWithTimeout(API_BASE + '/voices', {
        headers: { 'xi-api-key': apiKey },
      });
      if (!res.ok) return json(502, { error: 'Voice list is unavailable right now.' });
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
        // Free-tier exhaustion (401/402) is the ONLY fallback trigger:
        // a transient ElevenLabs failure (500/timeout) must surface
        // as the 502 below, not silently change Sam's voice.
        if ((res.status === 401 || res.status === 402) && process.env.OPENROUTER_API_KEY) {
          const fb = await speakWithFallback(text);
          if (fb) return fb;
        }
        return json(502, { error: 'The voice could not speak that line right now.' });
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
    return json(502, { error: 'Voice service did not answer. Try again.' });
  }
};
