// cc-image-studio.js — generated images for the Command Center.
//
// Model: google/gemini-2.5-flash-image (Nano Banana) via OpenRouter's
// CHAT COMPLETIONS endpoint (POST
// https://openrouter.ai/api/v1/chat/completions) with
// modalities: ["image", "text"] and an image_config. That is the
// VERIFIED path for this model on OpenRouter (image-gen skill +
// model page, Dec 3, 2026): you send a prompt plus up to 3
// reference images as image_url content parts and get a generated
// image back, synchronously, as a base64 data URL at
// choices[0].message.images[0].image_url.url.
//
// DO NOT use the old OpenAI-style POST /api/v1/images/generations
// (404s for Gemini image models), and do NOT use the newer
// dedicated POST /api/v1/images endpoint for this model without a
// live probe first — OpenRouter documents that API as covering
// "GPT Image, Gemini, Seedream, Flux, and more", but per-model
// support for Nano Banana on /images was NOT confirmed (it needs
// GET /api/v1/images/models, which needs a key). Chat completions
// is the proven path; /images is an untested alternative.
//
// DEPRECATION (Google, verified Dec 3, 2026): Nano Banana
// (gemini-2.5-flash-image) is DEPRECATED with shutdown March 15,
// 2027. It is still live on OpenRouter today. Migration target is
// Nano Banana 2 Lite (google/gemini-3.1-flash-lite-image) or Nano
// Banana 2 (google/gemini-3.1-flash-image) — verify price +
// availability on OpenRouter BEFORE switching the MODEL constant;
// do not swap the ID on the strength of Google's announcement
// alone.
//
// Pricing (live OpenRouter model page, Dec 3, 2026): ~$0.039/image
// (1,290 image-output tokens x $30/M; text in $0.30/M, text out
// $2.50/M). The exact charge comes back in usage.cost and is
// reported verbatim — never estimated in the response.
//
// What it does: clean up seller photos, make marketing / flyer
// images, and render labeled "after repair" versions of a house
// from a seller's photo. It generates AND edits: pass 0 references
// for a from-scratch image, 1-3 references to edit / restyle.
//
// HARD RULE (Troy, Dec 2, 2026): a generated image must NEVER be
// presentable as a real photo of the house. Enforcement is three
// layers deep: (1) generated images live ONLY in the
// 'generated-images' Blobs store — this function never writes to
// the seller-photos store, so a generated image can never land
// among real photos; (2) every record carries generated: true and
// the page renders a "GENERATED IMAGE — not a real photo" badge
// from that flag; (3) the stored image's own record keeps the
// prompt + purpose, so any image can be traced to how it was made.
//
// Auth: the dashboard lm_auth cookie (same HMAC check as
// photo-upload.js / cc-heygen-avatar.js). No cookie = 401, so no
// anonymous caller can spend OpenRouter credits. The key lives
// ONLY in the Netlify env var OPENROUTER_API_KEY — never in
// browser code, never hardcoded. No key -> 503 'not_configured';
// 402 / credit-worded errors -> 402 'no_credit'.
//
// POST { action: 'generate', prompt, references?: [dataURL x<=3],
//        purpose?: 'cleanup'|'after-repair'|'marketing'|'generate',
//        aspect_ratio? }
//      -> { status:'ok', id, imageUrl (the generated image as a
//         data URL), storedCopy, cost_usd, generated: true, purpose }
// POST { action: 'list' } -> { status:'ok', images: [records, newest first] }
// GET  ?selftest=1 — key + wiring check only, NO model call, $0.
//      (The live proof is the probe run: ~/workspace/heygen-dec2/)
//
// Limits: prompt 1-2000 chars; at most 3 references, each a
// data-URL image <= 5 MB; output is a 1K image (2K/4K tiers exist
// for newer Gemini image models, not confirmed for 2.5 Flash
// Image). The image comes back inline as a data URL, so the
// function stores it directly — no signed URL, no download, no
// expiry to chase.
//
'use strict';

const crypto = require('crypto');

let blobs = null;
try {
  blobs = require('@netlify/blobs');
} catch (e) {
  blobs = null;
}

const CHAT_URL = 'https://openrouter.ai/api/v1/chat/completions';
const MODEL = 'google/gemini-2.5-flash-image';
const STORE_NAME = 'generated-images';
const TIMEOUT_MS = 25000;
const BACKUP_MAX_BYTES = 3 * 1024 * 1024;
const COOKIE_NAME = 'lm_auth';

const MAX_PROMPT_CHARS = 2000;
const MAX_REFERENCES = 3;
const MAX_REFERENCE_BYTES = 5 * 1024 * 1024;
const PURPOSES = ['cleanup', 'after-repair', 'marketing', 'generate'];
// Aspect ratios the image_config accepts for this model (model
// page, Dec 3, 2026). image_size is fixed at 1K — 2K/4K tiers are
// not confirmed for 2.5 Flash Image.
const ASPECT_RATIOS = ['1:1', '2:3', '3:2', '3:4', '4:3', '4:5', '5:4', '9:16', '16:9', '21:9'];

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
function imageStore(event) {
  if (testStore) return testStore;
  if (!blobs) throw new Error('The @netlify/blobs module is not installed.');
  try {
    if (typeof blobs.connectLambda === 'function' && event) blobs.connectLambda(event);
  } catch (e) { /* best-effort */ }
  return blobs.getStore(STORE_NAME);
}

function imageKey(id) {
  return 'images/' + id + '.json';
}
function newImageId() {
  return 'gen-img-' + Date.now().toString(36) + '-' +
    Math.random().toString(36).slice(2, 10);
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

async function handleGenerate(event, body) {
  const apiKey = process.env.OPENROUTER_API_KEY;
  if (!apiKey) {
    return json(503, { status: 'not_configured', error: 'Image studio is not configured yet', setup: 'Add OPENROUTER_API_KEY to this Netlify site’s environment variables (Functions scope), then redeploy.' });
  }
  const prompt = String(body.prompt || '').trim();
  if (!prompt) return bad('Type what the image should show first.');
  if (prompt.length > MAX_PROMPT_CHARS) {
    return bad('That prompt is over the 2,000-character cap — trim it and try again.');
  }
  const purpose = String(body.purpose || 'generate');
  if (PURPOSES.indexOf(purpose) === -1) return bad('purpose must be one of: ' + PURPOSES.join(', ') + '.');
  const aspectRatio = body.aspect_ratio == null ? '1:1' : String(body.aspect_ratio);
  if (ASPECT_RATIOS.indexOf(aspectRatio) === -1) {
    return bad('aspect_ratio must be one of: ' + ASPECT_RATIOS.join(', ') + '.');
  }
  const refs = Array.isArray(body.references) ? body.references : [];
  if (refs.length > MAX_REFERENCES) {
    return bad('At most 3 reference images — this model edits with up to 3.');
  }
  for (let i = 0; i < refs.length; i++) {
    const r = parseDataUri(refs[i]);
    if (!r || !/^image\/(jpeg|png|webp)$/.test(r.mime)) {
      return bad('Reference ' + (i + 1) + ' must be a data-URL image (JPEG, PNG, or WebP).');
    }
    if (r.buf.length > MAX_REFERENCE_BYTES) {
      return bad('Reference ' + (i + 1) + ' is over the 5 MB limit.');
    }
  }

  let store;
  try {
    store = imageStore(event);
  } catch (e) {
    return json(503, { status: 'error', error: 'Image studio is not ready yet.' });
  }

  // Verified chat-completions shape for Nano Banana: references ride
  // as image_url content parts in the user message; modalities
  // ["image","text"] + image_config ask for an image back.
  const content = [{ type: 'text', text: prompt }];
  for (const r of refs) content.push({ type: 'image_url', image_url: { url: r } });

  let res;
  let raw = '';
  try {
    res = await fetchWithTimeout(CHAT_URL, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + apiKey,
        'Content-Type': 'application/json',
        'X-Title': 'Command Center image studio',
      },
      body: JSON.stringify({
        model: MODEL,
        messages: [{ role: 'user', content }],
        modalities: ['image', 'text'],
        image_config: { aspect_ratio: aspectRatio, image_size: '1K' },
      }),
    }, TIMEOUT_MS);
    raw = await res.text().catch(() => '');
  } catch (e) {
    console.error('[cc-image-studio] generate throw: ' + String((e && e.message) || e));
    return json(502, { status: 'error', error: 'Image request failed — try again in a moment.' });
  }
  if (!res.ok) {
    if (isBillingError(res.status, raw)) {
      return json(402, { status: 'no_credit', error: 'Image studio has no credit yet', detail: 'The OpenRouter balance is empty — add prepaid credits in OpenRouter (Credits) and images wake up on their own.' });
    }
    console.error('[cc-image-studio] generate HTTP ' + res.status + ': ' + raw.slice(0, 300));
    return json(502, { status: 'error', error: 'Image request failed — try again in a moment.', detail: raw.slice(0, 200) });
  }
  let data = null;
  try { data = JSON.parse(raw); } catch (e) { /* below */ }
  // The image comes back inline: choices[0].message.images[0].
  // image_url.url is a data:image/png;base64,... URL.
  const msg = data && data.choices && data.choices[0] && data.choices[0].message;
  const imgs = msg && Array.isArray(msg.images) ? msg.images : [];
  const first = imgs[0];
  const dataUrl = first && first.image_url && typeof first.image_url.url === 'string' ? first.image_url.url : null;
  if (!dataUrl) {
    return json(502, { status: 'error', error: 'Image request came back unreadable — try again.' });
  }
  const parsed = parseDataUri(dataUrl);
  if (!parsed || !/^image\/(png|jpeg|webp)$/.test(parsed.mime)) {
    return json(502, { status: 'error', error: 'Image request came back unreadable — try again.' });
  }
  if (parsed.buf.length > BACKUP_MAX_BYTES) {
    return json(502, { status: 'error', error: 'Generated image is over the 3 MB store cap — try a simpler prompt.' });
  }
  // Exact charge when the API reports it; null (never invented) when it does not.
  const costUsd = data && data.usage && typeof data.usage.cost === 'number' ? data.usage.cost : null;

  const id = newImageId();
  const record = {
    id,
    generated: true, // HARD RULE: generated images are always marked.
    purpose,
    prompt: prompt.slice(0, 500),
    references: refs.length,
    aspect_ratio: aspectRatio,
    image_size: '1K',
    image: dataUrl,
    imageUrl: dataUrl,
    storedCopy: true,
    cost_usd: costUsd,
    createdAt: new Date().toISOString(),
  };
  // (Fix round 2) the old code claimed storedCopy: true even when
  // the store write threw (the catch swallowed it) — a failed write
  // was invisible, and the page's "Generated before" list can only
  // show what the store actually holds. Report the real outcome so
  // the page can warn instead of showing a history that never lands.
  let storedCopy = false;
  try {
    await store.set(imageKey(id), JSON.stringify(record), { contentType: 'application/json' });
    storedCopy = true;
  } catch (e) {
    console.error('[cc-image-studio] history store write failed for ' + id + ': ' + String((e && e.message) || e));
  }
  return json(200, {
    status: 'ok',
    id,
    generated: true,
    purpose,
    imageUrl: dataUrl,
    storedCopy,
    storeWarning: storedCopy ? undefined : 'Made, but not saved to history — the image above is the only copy.',
    cost_usd: costUsd,
  });
}

async function handleList(event) {
  let store;
  try {
    store = imageStore(event);
  } catch (e) {
    return json(503, { status: 'error', error: 'Image studio is not ready yet.' });
  }
  let listed;
  try {
    listed = await store.list({ prefix: 'images/' });
  } catch (e) {
    return json(502, { status: 'error', error: 'Could not list generated images.' });
  }
  const images = [];
  for (const b of (listed && listed.blobs) || []) {
    try {
      const rec = await store.get(b.key, { type: 'json' });
      if (rec && typeof rec === 'object') images.push(rec);
    } catch (e) { /* skip unreadable records */ }
  }
  images.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
  return json(200, { status: 'ok', images });
}

exports.handler = async (event) => {
  if (event.httpMethod === 'OPTIONS') return json(200, {});
  if (!isAdmin(event)) return unauth();

  if (event.httpMethod === 'GET') {
    const q = event.queryStringParameters || {};
    if (q.selftest === '1') {
      return json(200, {
        status: 'ok',
        model: MODEL,
        key_configured: Boolean(process.env.OPENROUTER_API_KEY),
        store: STORE_NAME,
        note: 'Self-test only — no model call, $0. The live proof is the probe run.',
      });
    }
    return json(405, { status: 'error', error: 'Method not allowed.' });
  }
  if (event.httpMethod !== 'POST') return json(405, { status: 'error', error: 'Method not allowed.' });
  let body = {};
  try { body = JSON.parse(event.body || '{}'); } catch (e) { return bad('Bad request.'); }
  const action = String(body.action || '');
  if (action === 'generate') return handleGenerate(event, body);
  if (action === 'list') return handleList(event);
  return bad('Unknown action.');
};

// ---- test seam: the regression suite injects a fake store through
// this export and stubs global.fetch itself; production never calls
// it. (Same pattern as cc-heygen-avatar.js.) ----
exports._test = {
  setStore(s) { testStore = s; },
  parseDataUri,
};
