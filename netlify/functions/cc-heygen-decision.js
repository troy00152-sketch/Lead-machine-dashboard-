// cc-heygen-decision.js — house-condition judge for seller photos.
//
// Model: heygen/heygen-decision-1-turbo via OpenRouter's Decisions API
// (POST https://openrouter.ai/api/alpha/decisions). It is NOT a chat
// completion — it takes a `state` (the photos + a short instruction)
// and a set of typed questions (yes/no, multiple-choice, score) and
// returns one synchronous answer per question with probabilities.
// It generates NO free-form text: the typed answers ARE the output.
//
// Pricing (live OpenRouter page, Dec 3, 2026): $0.09 per 1M INPUT
// tokens, $0 output. A single photo + 5 questions costs a fraction
// of a cent — NOT $0.09 per decision (that reading was wrong; the
// price is per million tokens). The exact charge comes back in
// usage.cost on every call and is reported verbatim.
//
// What it does: Troy texts a seller a photo link (photos.html);
// the photos land in the seller-photos Blobs store. From
// photos-admin.html, "Assess condition" sends up to 4 of those
// photos to the judge and gets back: overall condition, repair
// scope, whether work is needed, roof/exterior flags — with a
// confidence on each. The verdict is derived IN CODE from the
// answers (deterministic, same input = same verdict); the model
// never writes prose and never prices anything. A refused or
// missing answer fails CLOSED: that question is reported
// unanswered and Troy reviews the photos by hand.
//
// Auth: the dashboard lm_auth cookie (same HMAC check as
// photo-upload.js / cc-voice-tts.js). No cookie = 401, so no
// anonymous caller can spend OpenRouter credits. The key lives
// ONLY in the Netlify env var OPENROUTER_API_KEY — never in
// browser code, never hardcoded. No key -> 503 'not_configured';
// 402 / credit-worded errors -> 402 'no_credit'.
//
// POST { action: 'assess', token }            — judge a photo session
// POST { action: 'assess', images: [...] }    — judge ad-hoc photos
//      images: up to 4 data-URL images (data:image/jpeg|png|webp;base64,…)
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

const DECISIONS_URL = 'https://openrouter.ai/api/alpha/decisions';
const MODEL = 'heygen/heygen-decision-1-turbo';
const PHOTOS_STORE = 'seller-photos';
const TIMEOUT_MS = 25000;
const COOKIE_NAME = 'lm_auth';

// Photo caps: the Decisions request body must stay under 32 MiB and
// each base64 image under ~5 MiB decoded. Seller phone photos run
// 1–8 MB, so at most 4 photos and none over 3 MB decoded; larger
// ones are skipped and named in the response (never silently dropped).
const MAX_PHOTOS = 4;
const MAX_PHOTO_BYTES = 3 * 1024 * 1024;
const MAX_BODY_BYTES = 20 * 1024 * 1024;

// Assess the most informative steps first — front and roof before
// bedrooms, damage shots before extras.
const STEP_PRIORITY = [
  'front', 'roof', 'damage', 'back', 'kitchen', 'bathroom1',
  'living', 'bedroom1', 'bedroom2', 'bathroom2', 'bedroom3',
  'waterheater', 'furnace', 'panel', 'extra',
];

// The five questions. Keys carry no colon/newline (Decisions API
// rule). Criteria wording is the whole rubric — the judge can only
// pick inside it, so keep it plain and observable.
const QUESTIONS = {
  needs_work: {
    type: 'noul',
    instructions: 'Do these photos show visible signs that this house needs repair work — damage, wear, an unfinished area, or deferred maintenance?',
    criteria: {
      true: 'At least one photo clearly shows damage, wear, an unfinished area, or deferred maintenance.',
      false: 'The photos show a house in sound, maintained condition with no clear repair need.',
    },
  },
  condition: {
    type: 'choice',
    instructions: 'Overall condition of this house as shown in the photos.',
    criteria: {
      excellent: 'Looks renovated or like-new: fresh paint, clean finishes, no visible wear.',
      good: 'Sound and livable: normal wear only, no obvious repairs needed.',
      fair: 'Livable but tired: visible wear, dated finishes, or small repairs needed.',
      poor: 'Heavy wear or damage: broken items, major wear, or areas that look uninhabitable.',
    },
  },
  repair_scope: {
    type: 'score',
    instructions: 'How much repair work do these photos suggest this house needs?',
    criteria: [
      'No visible work needed — move-in ready.',
      'Cosmetic only — paint, flooring, fixtures.',
      'Moderate — kitchen or bath updates, some systems.',
      'Heavy — roof, structure, or major systems.',
      'Gut-level — extensive damage throughout.',
    ],
  },
  roof_issue: {
    type: 'noul',
    instructions: 'Is there a visible problem with the roof — missing or curled shingles, sagging, patches, or heavy staining?',
    criteria: {
      true: 'A roof photo clearly shows missing, curled, or damaged shingles, sagging, patches, or heavy staining.',
      false: 'The roof looks sound, or no roof photo shows a problem.',
    },
  },
  exterior_issue: {
    type: 'noul',
    instructions: 'Is there a visible problem with the outside of the house — siding, brick, foundation, windows, or yard?',
    criteria: {
      true: 'Siding, brick, foundation, windows, or the yard clearly show damage or serious neglect.',
      false: 'The exterior looks sound, or no exterior photo shows a problem.',
    },
  },
};
const SCOPE_LABELS = ['Move-in ready', 'Cosmetic work', 'Moderate work', 'Heavy work', 'Gut-level work'];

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
function photosStore(event) {
  if (testStore) return testStore;
  if (!blobs) throw new Error('The @netlify/blobs module is not installed.');
  try {
    if (typeof blobs.connectLambda === 'function' && event) blobs.connectLambda(event);
  } catch (e) { /* best-effort */ }
  return blobs.getStore(PHOTOS_STORE);
}

function validToken(token) {
  return typeof token === 'string' && /^[A-Za-z0-9_-]{16,80}$/.test(token);
}

// Pick the photos to judge: first photo of each step in priority
// order, up to MAX_PHOTOS, skipping any over MAX_PHOTO_BYTES.
// Returns { picked, skipped } — skipped names the step + reason.
function pickPhotos(photos) {
  const byStep = {};
  for (const p of Array.isArray(photos) ? photos : []) {
    if (!p || !p.key || !p.stepId) continue;
    if (!byStep[p.stepId]) byStep[p.stepId] = p;
  }
  const picked = [];
  const skipped = [];
  for (const stepId of STEP_PRIORITY) {
    if (picked.length >= MAX_PHOTOS) break;
    const p = byStep[stepId];
    if (!p) continue;
    if (typeof p.size === 'number' && p.size > MAX_PHOTO_BYTES) {
      skipped.push(stepId + ' (too large: ' + Math.round(p.size / 1048576) + ' MB)');
      continue;
    }
    picked.push(p);
  }
  return { picked, skipped };
}

// Sniff the real image type from magic bytes — never trust a label.
function sniffImageType(buf) {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (
    buf.length >= 8 &&
    buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 &&
    buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a
  ) return 'image/png';
  if (
    buf.length >= 12 &&
    buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP'
  ) return 'image/webp';
  return null;
}

function isBillingError(httpStatus, bodyText) {
  if (httpStatus === 402) return true;
  if ((httpStatus === 400 || httpStatus === 403) && /credit|billing|balance/i.test(bodyText || '')) return true;
  return false;
}

// ---- verdict: derived IN CODE from the typed answers, never prose
// from the model. A refused / missing / low-confidence answer fails
// closed: the verdict says so and Troy reviews the photos by hand.
function deriveVerdict(answers) {
  const notes = [];
  const unanswered = [];
  let condition = null;
  let conditionConfidence = null;
  let needsWork = null;
  let scopeLabel = null;
  let scopeScore = null;

  const a = answers || {};
  const nw = a.needs_work;
  if (nw && nw.type === 'noul' && typeof nw.noul === 'number') {
    needsWork = nw.noul >= 0.5;
  } else {
    unanswered.push('needs_work');
  }
  const cond = a.condition;
  if (cond && cond.type === 'choice' && typeof cond.choice === 'string' && QUESTIONS.condition.criteria[cond.choice]) {
    condition = cond.choice;
    conditionConfidence = typeof cond.confidence === 'number' ? cond.confidence : null;
    if (conditionConfidence !== null && conditionConfidence < 0.6) notes.push('condition is uncertain (' + Math.round(conditionConfidence * 100) + '% confidence)');
  } else {
    unanswered.push('condition');
  }
  const sc = a.repair_scope;
  if (sc && sc.type === 'score' && typeof sc.score === 'number') {
    scopeScore = sc.score;
    const idx = Math.max(0, Math.min(SCOPE_LABELS.length - 1, Math.round(sc.score)));
    scopeLabel = SCOPE_LABELS[idx];
  } else {
    unanswered.push('repair_scope');
  }
  const roof = a.roof_issue;
  const roofFlag = roof && roof.type === 'noul' && typeof roof.noul === 'number' ? roof.noul >= 0.5 : null;
  if (roofFlag === null) unanswered.push('roof_issue');
  const ext = a.exterior_issue;
  const extFlag = ext && ext.type === 'noul' && typeof ext.noul === 'number' ? ext.noul >= 0.5 : null;
  if (extFlag === null) unanswered.push('exterior_issue');

  let verdict;
  if (condition && scopeLabel) {
    verdict = condition.charAt(0).toUpperCase() + condition.slice(1) + ' condition — ' + scopeLabel.toLowerCase() + '.';
  } else {
    verdict = 'Could not judge condition from these photos.';
  }
  if (needsWork === true) verdict += ' Work needed.';
  if (needsWork === false) verdict += ' No work visible.';
  if (roofFlag === true) verdict += ' Roof issue visible.';
  if (extFlag === true) verdict += ' Exterior issue visible.';
  if (unanswered.length) {
    verdict += ' Could not judge: ' + unanswered.join(', ') + ' — review the photos by hand.';
  }
  if (notes.length) verdict += ' Note: ' + notes.join('; ') + '.';
  return {
    verdict,
    condition,
    conditionConfidence,
    needsWork,
    repairScope: scopeLabel,
    repairScore: scopeScore,
    roofIssue: roofFlag,
    exteriorIssue: extFlag,
    unanswered,
    notes,
  };
}

async function callDecisions(apiKey, images, sessionId) {
  const state = [
    {
      type: 'text',
      text: 'Photos of a single-family house sent by a home seller to a real estate wholesaler. Judge ONLY what the photos actually show — never guess at what is out of frame, and never invent an address, a price, or a fact about the house.',
    },
  ];
  for (const img of images) {
    state.push({ type: 'image_url', image_url: { url: img.dataUrl } });
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  let res;
  let raw = '';
  try {
    res = await fetch(DECISIONS_URL, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        Authorization: 'Bearer ' + apiKey,
        'Content-Type': 'application/json',
        'X-Title': 'Command Center photo judge',
      },
      body: JSON.stringify({
        model: MODEL,
        state,
        questions: QUESTIONS,
        session_id: sessionId || undefined,
      }),
    });
    raw = await res.text().catch(() => '');
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) {
    return { ok: false, status: res.status, billing: isBillingError(res.status, raw), error: raw.slice(0, 500) };
  }
  let data = null;
  try { data = JSON.parse(raw); } catch (e) { /* below */ }
  if (!data || typeof data.answers !== 'object') {
    return { ok: false, status: res.status, billing: false, error: 'Decision came back unreadable.' };
  }
  return { ok: true, data };
}

async function handleAssess(event, body) {
  const apiKey = process.env.OPENROUTER_API_KEY;
  if (!apiKey) {
    return json(503, { status: 'not_configured', error: 'Photo judge is not configured yet', setup: 'Add OPENROUTER_API_KEY to this Netlify site’s environment variables (Functions scope), then redeploy.' });
  }

  let images = [];
  let sessionId = null;
  let token = null;
  let store = null;
  let manifest = null;
  let skipped = [];

  if (typeof body.token === 'string' && body.token) {
    // Session path: read the photos out of the seller-photos store.
    token = body.token;
    if (!validToken(token)) return bad('Missing or invalid photo session token.');
    try {
      store = photosStore(event);
    } catch (e) {
      return json(503, { status: 'error', error: 'Photo service is not ready yet.' });
    }
    try {
      manifest = await store.get(token + '/manifest.json', { type: 'json' });
    } catch (e) {
      manifest = null;
    }
    if (!manifest || typeof manifest !== 'object') {
      return json(404, { status: 'error', error: 'No such photo session.' });
    }
    const picked = pickPhotos(manifest.photos);
    skipped = picked.skipped;
    if (!picked.picked.length) {
      return json(200, { status: 'ok', model: MODEL, assessed: 0, skipped, verdict: 'No photos to judge yet.', answers: {}, derived: deriveVerdict({}) });
    }
    for (const p of picked.picked) {
      let buf = null;
      try {
        const data = await store.get(p.key, { type: 'arrayBuffer' });
        if (data) buf = Buffer.from(data);
      } catch (e) { buf = null; }
      if (!buf || !buf.length) {
        skipped.push(p.stepId + ' (could not read)');
        continue;
      }
      if (buf.length > MAX_PHOTO_BYTES) {
        skipped.push(p.stepId + ' (too large: ' + Math.round(buf.length / 1048576) + ' MB)');
        continue;
      }
      const mime = sniffImageType(buf) || p.contentType;
      if (!mime || !/^image\/(jpeg|png|webp)$/.test(mime)) {
        skipped.push(p.stepId + ' (not a usable photo)');
        continue;
      }
      images.push({ stepId: p.stepId, dataUrl: 'data:' + mime + ';base64,' + buf.toString('base64') });
    }
    if (!images.length) {
      return json(200, { status: 'ok', model: MODEL, assessed: 0, skipped, verdict: 'No photos to judge yet.', answers: {}, derived: deriveVerdict({}) });
    }
    sessionId = token;
  } else if (Array.isArray(body.images) && body.images.length) {
    // Ad-hoc path: data-URL images straight from the caller.
    if (body.images.length > MAX_PHOTOS) return bad('Send at most ' + MAX_PHOTOS + ' photos at a time.');
    for (let i = 0; i < body.images.length; i++) {
      const rawUrl = String(body.images[i] || '');
      const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(rawUrl);
      if (!m) return bad('Photo ' + (i + 1) + ' must be a data-URL image (JPEG, PNG, or WebP).');
      const buf = Buffer.from(m[2], 'base64');
      if (!buf.length || buf.length > MAX_PHOTO_BYTES) {
        return bad('Photo ' + (i + 1) + ' is empty or over the 3 MB limit.');
      }
      images.push({ stepId: 'photo' + (i + 1), dataUrl: rawUrl });
    }
    sessionId = typeof body.sessionId === 'string' ? body.sessionId.slice(0, 256) : null;
  } else {
    return bad('Body needs a photo session token or an images array.');
  }

  const bodyBytes = JSON.stringify(images).length;
  if (bodyBytes > MAX_BODY_BYTES) {
    return bad('Photos are too large to judge in one call — send fewer or smaller photos.');
  }

  const call = await callDecisions(apiKey, images, sessionId);
  if (!call.ok) {
    if (call.billing) {
      return json(402, { status: 'no_credit', error: 'Photo judge has no credit yet', detail: 'The OpenRouter balance is empty — add prepaid credits in OpenRouter (Credits) and the judge wakes up on its own.' });
    }
    console.error('[cc-heygen-decision] decisions HTTP ' + call.status + ': ' + String(call.error || '').slice(0, 200));
    return json(502, { status: 'error', error: 'Photo judge request failed — try again in a moment.' });
  }

  const answers = call.data.answers || {};
  const derived = deriveVerdict(answers);
  const usage = call.data.usage || {};
  const result = {
    status: 'ok',
    model: MODEL,
    assessed: images.length,
    steps: images.map((im) => im.stepId),
    skipped,
    answers,
    derived,
    verdict: derived.verdict,
    cost_usd: typeof usage.cost === 'number' ? usage.cost : null,
    input_tokens: typeof usage.input_tokens === 'number' ? usage.input_tokens : null,
  };

  // Session path: stamp the assessment on the manifest so the
  // gallery shows it on every later visit without re-judging.
  if (store && manifest && token) {
    try {
      manifest.assessment = {
        at: new Date().toISOString(),
        model: MODEL,
        assessed: images.length,
        steps: result.steps,
        skipped,
        answers,
        derived,
        verdict: derived.verdict,
        cost_usd: result.cost_usd,
      };
      manifest.updatedAt = manifest.assessment.at;
      await store.set(token + '/manifest.json', JSON.stringify(manifest), { contentType: 'application/json' });
      result.stored = true;
    } catch (e) {
      result.stored = false;
    }
  }
  return json(200, result);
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
      return json(503, { status: 'not_configured', selftest: true, error: 'Photo judge is not configured yet', setup: 'Add OPENROUTER_API_KEY to this Netlify site’s environment variables (Functions scope), then redeploy.' });
    }
    return json(200, { status: 'ok', selftest: true, model: MODEL, endpoint: DECISIONS_URL, questions: Object.keys(QUESTIONS) });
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
  if (String(body.action || '') !== 'assess') {
    return bad('Body needs action: "assess"');
  }
  try {
    return await handleAssess(event, body);
  } catch (e) {
    console.error('[cc-heygen-decision]', String((e && e.message) || e));
    return json(502, { status: 'error', error: 'Photo judge request failed — try again in a moment.' });
  }
};

// Offline checks (no network): node -e "const d=require('./cc-heygen-decision.js'); console.log(Object.keys(d._test.QUESTIONS))"
exports._test = {
  MODEL,
  DECISIONS_URL,
  QUESTIONS,
  SCOPE_LABELS,
  MAX_PHOTOS,
  MAX_PHOTO_BYTES,
  STEP_PRIORITY,
  pickPhotos,
  sniffImageType,
  deriveVerdict,
  isBillingError,
  setStore(store) { testStore = store || null; },
};
