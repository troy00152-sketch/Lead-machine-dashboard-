// cc-extract.js — pull fields out of seller photos/documents.
//
// Model: scaledown/extract via OpenRouter's EXTRACTIONS API
// (POST https://openrouter.ai/api/alpha/extractions). That is the
// DOCUMENTED PRIMARY path for this model on OpenRouter (Extractions
// API blog + model page, Dec 3, 2026): you send the document as
// `state` (plain text, or the key of one asset in `assets`) and a
// `fields` map of name -> { type, instructions }, and the answer
// comes back synchronously as `answers` — one { type, value,
// confidence, source } per field. It is NOT a chat completion:
// do not call /api/v1/chat/completions for this model. (The
// Responses API cookbook path and ScaleDown's own chat-completions
// variant exist, but the Extractions API is the one OpenRouter
// documents verbatim for Extract — verified Dec 3, 2026.)
//
// Field types for Extract: ONLY `text` and `list` of `text`.
// Numbers and dates come back as the strings printed on the page
// (e.g. "$4,200.00", "November 18, 2026") — never as typed
// numbers. A field the model cannot find comes back value: null
// and is reported in `missing`, never invented.
//
// One document per call: `state` is either the document text OR
// the key of ONE image/PDF asset. This function takes exactly one
// source — one document photo OR the document text, never both,
// never more than one photo — and says so in plain language when
// the caller sends more.
//
// Pricing (live OpenRouter model page, Dec 3, 2026): $0.04 per 1M
// input tokens, $0 output, 1M context. A tax-bill photo + 6 fields
// costs a fraction of a cent. The exact charge comes back in
// usage.cost and is reported verbatim — never estimated.
//
// What it does: read the numbers off a tax-bill photo, a deed, a
// HUD / closing statement — parcel number, owner, assessed value,
// tax due, sale price, closing date — before Troy gets on a call.
// Presets: tax-bill, deed, hud. A custom field list is accepted
// too (fields: [{ name, description }], max 12).
//
// Confidence, read right (OpenRouter cookbook): a confidence
// score means "a match was found", NOT the chance the value is
// right. The page says so next to every result: check the numbers
// against the photo before using them. The model never invents a
// field that is not printed — a field it cannot find is reported
// in `missing`, not guessed.
//
// Auth: the dashboard lm_auth cookie (same HMAC check as
// photo-upload.js / cc-heygen-decision.js). No cookie = 401, so no
// anonymous caller can spend OpenRouter credits. The key lives
// ONLY in the Netlify env var OPENROUTER_API_KEY — never in
// browser code, never hardcoded. No key -> 503 'not_configured';
// 402 / credit-worded errors -> 402 'no_credit'.
//
// POST { action: 'extract', images?: [dataURL x1], text?,
//        preset?: 'tax-bill'|'deed'|'hud', fields?: [{name, description}] }
//      -> { status:'ok', preset, fields: { name: { value, confidence,
//           source } }, missing: [names not found], truncated,
//           cost_usd }
// POST { action: 'presets' } -> { status:'ok', presets: { name: { label, fields: [...] } } }
// GET  ?selftest=1 — key + wiring check only, NO model call, $0.
//      (The live proof is the probe run: ~/workspace/heygen-dec2/)
//
// Limits: one document photo (a data-URL JPEG/PNG <= 3 MB) OR
// 20,000 chars of text — not both; at most 12 fields per call.
//
'use strict';

const crypto = require('crypto');

const EXTRACT_URL = 'https://openrouter.ai/api/alpha/extractions';
const MODEL = 'scaledown/extract';
const TIMEOUT_MS = 25000;
const COOKIE_NAME = 'lm_auth';

const MAX_IMAGE_BYTES = 3 * 1024 * 1024;
const MAX_TEXT_CHARS = 20000;
const MAX_FIELDS = 12;

// Field presets: name -> plain-English description (the model
// searches by the description and labels what it finds with the
// name — names are keys, so keep them machine-friendly).
const PRESETS = {
  'tax-bill': {
    label: 'Tax bill',
    fields: [
      { name: 'parcel_number', description: 'the parcel number / APN / property identification number printed on the tax bill' },
      { name: 'owner_name', description: 'the name of the property owner' },
      { name: 'property_address', description: 'the street address of the property' },
      { name: 'assessed_value', description: 'the assessed value of the property in dollars' },
      { name: 'tax_due', description: 'the total tax amount due in dollars' },
      { name: 'tax_year', description: 'the tax year the bill covers' },
    ],
  },
  deed: {
    label: 'Deed',
    fields: [
      { name: 'grantor', description: 'the person or entity transferring the property (the grantor / seller)' },
      { name: 'grantee', description: 'the person or entity receiving the property (the grantee / buyer)' },
      { name: 'legal_description', description: 'the legal description of the property' },
      { name: 'recording_date', description: 'the date the deed was recorded' },
      { name: 'sale_price', description: 'the sale price / consideration in dollars, if stated' },
      { name: 'parcel_number', description: 'the parcel number / APN / property identification number, if printed' },
    ],
  },
  hud: {
    label: 'HUD / closing statement',
    fields: [
      { name: 'sale_price', description: 'the contract sales price in dollars' },
      { name: 'seller_name', description: 'the name of the seller' },
      { name: 'buyer_name', description: 'the name of the buyer' },
      { name: 'closing_date', description: 'the settlement / closing date' },
      { name: 'total_closing_costs', description: 'the total closing costs in dollars' },
      { name: 'seller_credits', description: 'seller credits or concessions in dollars' },
    ],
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
// photo-upload.js / cc-heygen-decision.js) ----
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

function validFieldName(name) {
  return typeof name === 'string' && /^[a-z][a-z0-9_]{0,40}$/.test(name);
}

async function handleExtract(event, body) {
  const apiKey = process.env.OPENROUTER_API_KEY;
  if (!apiKey) {
    return json(503, { status: 'not_configured', error: 'Extraction is not configured yet', setup: 'Add OPENROUTER_API_KEY to this Netlify site’s environment variables (Functions scope), then redeploy.' });
  }

  // Resolve the field list: a preset, or a custom list.
  let presetName = null;
  let fields = null;
  if (Array.isArray(body.fields) && body.fields.length) {
    if (body.fields.length > MAX_FIELDS) return bad('At most ' + MAX_FIELDS + ' fields per call.');
    fields = [];
    for (const f of body.fields) {
      if (!f || !validFieldName(f.name) || typeof f.description !== 'string' || !f.description.trim()) {
        return bad('Each custom field needs a lowercase snake_case name and a one-line description.');
      }
      fields.push({ name: f.name, description: String(f.description).slice(0, 300) });
    }
    presetName = 'custom';
  } else {
    presetName = String(body.preset || 'tax-bill');
    const preset = PRESETS[presetName];
    if (!preset) return bad('preset must be one of: ' + Object.keys(PRESETS).join(', ') + '.');
    fields = preset.fields;
  }

  // Exactly one document source: one photo OR the text, never both.
  const images = Array.isArray(body.images) ? body.images : [];
  const text = typeof body.text === 'string' ? body.text.trim() : '';
  if (images.length > 1) return bad('One document photo per call — the extraction API takes a single document image.');
  if (images.length && text) return bad('Send either a document photo or the document text, not both.');
  if (!images.length && !text) {
    return bad('Send one document photo, or the document text.');
  }
  if (text.length > MAX_TEXT_CHARS) return bad('Text is over the 20,000-character cap.');

  // The Extractions API body: state is the document text, or the
  // key of the one image asset. Fields are name -> { type, instructions }.
  const reqBody = {
    model: MODEL,
    fields: {},
  };
  for (const f of fields) reqBody.fields[f.name] = { type: 'text', instructions: f.description };
  if (images.length) {
    const img = parseDataUri(images[0]);
    if (!img || !/^image\/(jpeg|png)$/.test(img.mime)) {
      return bad('The document photo must be a data-URL JPEG or PNG image.');
    }
    if (img.buf.length > MAX_IMAGE_BYTES) {
      return bad('The document photo is over the 3 MB limit.');
    }
    const format = img.mime === 'image/png' ? 'png' : 'jpeg';
    reqBody.assets = { doc: { type: 'image', format, data_base64: img.buf.toString('base64') } };
    reqBody.state = 'doc';
  } else {
    reqBody.state = text;
  }

  let res;
  let raw = '';
  try {
    res = await fetchWithTimeout(EXTRACT_URL, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + apiKey,
        'Content-Type': 'application/json',
        'X-Title': 'Command Center field extraction',
      },
      body: JSON.stringify(reqBody),
    }, TIMEOUT_MS);
    raw = await res.text().catch(() => '');
  } catch (e) {
    console.error('[cc-extract] extract throw: ' + String((e && e.message) || e));
    return json(502, { status: 'error', error: 'Extraction failed — try again in a moment.' });
  }
  if (!res.ok) {
    if (isBillingError(res.status, raw)) {
      return json(402, { status: 'no_credit', error: 'Extraction has no credit yet', detail: 'The OpenRouter balance is empty — add prepaid credits in OpenRouter (Credits) and extraction wakes up on its own.' });
    }
    console.error('[cc-extract] extract HTTP ' + res.status + ': ' + raw.slice(0, 300));
    return json(502, { status: 'error', error: 'Extraction failed — try again in a moment.', detail: raw.slice(0, 200) });
  }
  let data = null;
  try { data = JSON.parse(raw); } catch (e) { /* below */ }
  const answers = data && data.answers && typeof data.answers === 'object' ? data.answers : null;
  if (!answers) {
    return json(502, { status: 'error', error: 'Extraction came back unreadable — try again.', detail: raw.slice(0, 200) });
  }
  // A field the model cannot find comes back value: null — it goes
  // in `missing`, never invented. Values are the printed strings.
  const out = {};
  for (const f of fields) {
    const ans = answers[f.name];
    if (ans && ans.value !== null && ans.value !== undefined && String(ans.value).length) {
      out[f.name] = {
        value: String(ans.value),
        confidence: typeof ans.confidence === 'number' ? ans.confidence : null,
        source: typeof ans.source === 'string' ? ans.source : null,
      };
    }
  }
  const missing = fields.map((f) => f.name).filter((n) => !out[n]);
  // Exact charge when the API reports it; null (never invented) when it does not.
  const costUsd = data && data.usage && typeof data.usage.cost === 'number' ? data.usage.cost : null;
  return json(200, {
    status: 'ok',
    preset: presetName,
    fields: out,
    missing,
    truncated: data.truncated === true,
    cost_usd: costUsd,
  });
}

function handlePresets() {
  const presets = {};
  for (const name of Object.keys(PRESETS)) {
    presets[name] = { label: PRESETS[name].label, fields: PRESETS[name].fields };
  }
  return json(200, { status: 'ok', presets });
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
        presets: Object.keys(PRESETS),
        key_configured: Boolean(process.env.OPENROUTER_API_KEY),
        note: 'Self-test only — no model call, $0. The live proof is the probe run.',
      });
    }
    return json(405, { status: 'error', error: 'Method not allowed.' });
  }
  if (event.httpMethod !== 'POST') return json(405, { status: 'error', error: 'Method not allowed.' });
  let body = {};
  try { body = JSON.parse(event.body || '{}'); } catch (e) { return bad('Bad request.'); }
  const action = String(body.action || '');
  if (action === 'extract') return handleExtract(event, body);
  if (action === 'presets') return handlePresets();
  return bad('Unknown action.');
};

// ---- test seam: the regression suite stubs global.fetch itself;
// production never calls this export. (Same pattern as
// cc-heygen-avatar.js.) ----
exports._test = {
  parseDataUri,
  PRESETS,
};
