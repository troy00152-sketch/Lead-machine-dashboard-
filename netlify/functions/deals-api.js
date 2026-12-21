// netlify/functions/deals-api.js
// "Master API" — buyer deal rooms, native to the command center.
// Zero new vendors: runs on Netlify Blobs (bundled in Troy's Netlify
// Personal plan, draws from his existing 1,000 monthly credits).
//
// Data model (mirrors the Deal Pages artifact):
//   deal:{id}            -> JSON deal {id, roomToken, address, arv,
//                           askingPrice, estRepairs, mao (PRIVATE),
//                           compSummary, photos[], viewCount, createdAt,
//                           updatedAt}
//   deal:{id}:offers     -> JSON array [{buyerName, buyerPhone, amount,
//                           message, submittedAt}]
//   deal:{id}:walkthroughs -> JSON array [{buyerName, buyerPhone,
//                           preferredTime, message, submittedAt}] —
//                           buyer walkthrough requests from the room
//                           (Dec 4, 2026: offer + walkthrough, one tap
//                           each, from the same room the blast links)
//   deal:{id}:photo:{pid}-> binary image bytes (content-type in metadata)
//   room:{token}         -> {id}  (unguessable public token -> deal id)
//   (Dec 5, 2026 legacy-safe resolution: a missing room:{token}
//   mapping falls back to the deal record's stored roomToken — see
//   resolveRoomToken — and self-heals the mapping. A token matching
//   nothing still 404s; the resolver never guesses a deal.)
//   deal:index           -> {ids: [...]}  (deal id list for the admin list)
//
// Routing: single function, `action` in the query string (GET) or JSON
// body (POST). Same pattern as the other dashboard functions.
//
//   ADMIN (requires dashboard lm_auth cookie — verified in-function):
//     GET  ?action=list                        list deal summaries
//     POST {action:'create', ...fields}        create deal -> {id, roomToken}
//     POST {action:'ensureRoom', ...fields}     find room for the address or create it -> {id, roomToken, roomUrl, photos[], coverPhotoId}
//           (Dec 4, 2026 photo-first build: the blast page called
//           ensureRoom but this file had no such action — the room link
//           silently never arrived. It exists now.)
//     GET  ?action=get&id=...                  full deal detail (incl. mao)
//     POST {action:'update', id, ...fields}    update deal fields
//     POST {action:'delete', id}               delete deal + photos + offers
//     GET  ?action=offers&id=...               list offers for a deal
//     GET  ?action=walkthroughs&id=...          list walkthrough requests for a deal
//     POST {action:'uploadPhoto', id, filename, contentType, data(base64), caption}
//     POST {action:'deletePhoto', id, photoId}
//     POST {action:'setCover', id, photoId}
//     POST {action:'reorderPhotos', id, photoIds[]}  exact permutation
//   PUBLIC (no auth — unguessable room tokens; mao NEVER exposed):
//     GET  ?action=room&token=...              buyer payload, bumps viewCount
//     POST {action:'submitOffer', token, buyerName, buyerPhone, amount, message}
//     POST {action:'submitWalkthrough', token, buyerName, buyerPhone, preferredTime, message}
//     GET  ?action=photo&id=...&photoId=...    serve image bytes
//
// The edge password gate (gate.ts) exempts this function path — per-action
// auth below is the enforcement point.
//
// CREDIT NOTES: Blobs only, no Netlify Database (avoids compute-unit burn).
// Photos capped at 5MB; admin page resizes client-side before upload.
'use strict';

const crypto = require('crypto');
const zlib = require('zlib');
const fs = require('fs');
const path = require('path');

let blobs = null;
try {
  // Installed via package.json. Netlify injects site credentials at runtime;
  // connectLambda(event) hydrates them for v1 (exports.handler) functions.
  blobs = require('@netlify/blobs');
} catch (e) {
  blobs = null;
}

const STORE_NAME = 'deal-rooms';
// Verified buyer tier (see buyer-verify.js): offers whose phone matches a
// master buyer auto-verify that buyer. Views never verify — room links are
// shared, so a view can't be attributed to a specific buyer.
const VERIFIED_STORE = 'buyer-verified';
const VERIFIED_KEY = 'map';
const MAX_PHOTO_BYTES = 5 * 1024 * 1024;
const COOKIE_NAME = 'lm_auth';

// ---- tiny in-memory rate limiter (best-effort, per function instance) ----
const buckets = new Map();
function rateOk(key, limit, windowMs) {
  const now = Date.now();
  let b = buckets.get(key);
  if (!b || now - b.start > windowMs) b = { start: now, count: 0 };
  b.count += 1;
  buckets.set(key, b);
  // keep the map small
  if (buckets.size > 2000) {
    for (const [k, v] of buckets) {
      if (now - v.start > windowMs) buckets.delete(k);
      if (buckets.size <= 1000) break;
    }
  }
  return b.count <= limit;
}
function clientIp(event) {
  const h = event.headers || {};
  return (
    h['x-nf-client-connection-ip'] ||
    (h['x-forwarded-for'] || '').split(',')[0].trim() ||
    'unknown'
  );
}

// ---- responses ----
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
const ok = (obj) => json(200, obj);
const bad = (msg) => json(400, { error: msg });
const unauth = () => json(401, { error: 'Not signed in — open the dashboard and sign in first.' });
const notFound = (msg) => json(404, { error: msg || 'Not found' });
const tooMany = () => json(429, { error: 'Too many requests — slow down and try again.' });
function serverError(msg) {
  return json(503, {
    error: 'Deal rooms storage is not ready yet',
    detail: msg,
    setup: 'Deploy with the @netlify/blobs dependency installed (package.json) and redeploy.',
  });
}

// ---- admin auth: verify the dashboard lm_auth cookie (same HMAC as gate.ts) ----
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
  if (!secret) return false; // fail closed — gate.ts 503s without it too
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

// ---- blob store ----
// Production-safe reads (Dec 5, 2026 — strong-consistency fix):
// NEVER request `consistency: 'strong'` here. The Dec 5 stale-list
// fix did exactly that, and it broke EVERY deals-api action live:
// the Netlify environment has no 'uncachedEdgeURL' configured, so
// every read (and write) on a strongly-consistent store throws
// ("Netlify Blobs has failed to perform a read using strong
// consistency because the environment has not been configured with
// a 'uncachedEdgeURL' property"). Live Dec 5, 7:25 AM: ensureRoom
// 500'd ("Deal rooms hit a snag"), no room was created via a blast
// match, and a room link created 12:17 AM under the previous deploy
// opened "This deal room link is not valid." Default (eventual)
// consistency only — the stale-list bug is fixed in getIndex below
// (union + bounded re-read) instead of at the store level.
function dealRoomsStoreOptions() {
  return { name: STORE_NAME };
}
function store(event) {
  if (!blobs) throw new Error('The @netlify/blobs module is not installed.');
  try {
    if (typeof blobs.connectLambda === 'function') blobs.connectLambda(event);
  } catch (e) {
    // connectLambda is best-effort; getStore may still work if the
    // runtime injected NETLIFY_BLOBS_CONTEXT ambiently.
  }
  return blobs.getStore(dealRoomsStoreOptions());
}

async function readJson(s, key, fallback) {
  try {
    const v = await s.get(key, { type: 'json' });
    return v == null ? fallback : v;
  } catch (e) {
    return fallback;
  }
}
async function writeJson(s, key, obj) {
  await s.set(key, JSON.stringify(obj), { contentType: 'application/json' });
}

const dealKey = (id) => `deal:${id}`;

// ---- verified buyer tier: match an offer phone to the master buyer index ----
// buyer-index.json.gz lives beside this function ([name, phone, city, state,
// zip, pc, strategy, avg_price]). Lazy-loaded and cached per instance.
let _buyerPhoneMap = null;
let _buyerPhoneMapTried = false;
function loadBuyerPhoneMap() {
  if (_buyerPhoneMap) return _buyerPhoneMap;
  if (_buyerPhoneMapTried) return null;
  _buyerPhoneMapTried = true;
  try {
    // Dec 15, 2026 cleanup: filtered plain JSON first, .gz fallback.
    const jsonPath = path.join(__dirname, 'buyer-index.json');
    const rows = fs.existsSync(jsonPath)
      ? JSON.parse(fs.readFileSync(jsonPath, 'utf8'))
      : JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(__dirname, 'buyer-index.json.gz'))).toString('utf8'));
    const m = new Map();
    for (const r of rows) {
      const ph = String((r && r[1]) || '').replace(/\D/g, '');
      if (ph.length === 10 && !m.has(ph)) m.set(ph, String(r[0] || ''));
    }
    _buyerPhoneMap = m;
    return m;
  } catch (e) {
    return null; // index unreadable — offer still succeeds, verification skipped
  }
}
function digits10(v) {
  const d = String(v == null ? '' : v).replace(/\D/g, '');
  return d.length === 11 && d.startsWith('1') ? d.slice(1) : d;
}
// Best-effort: never throws, never blocks the offer. First verification wins
// (a 'pof' record is never downgraded to 'deal-offer').
async function markVerifiedFromOffer(event, phone, buyerName, dealId) {
  try {
    const digits = digits10(phone);
    if (digits.length !== 10) return false;
    const map = loadBuyerPhoneMap();
    if (!map || !map.has(digits)) return false;
    if (!blobs) return false;
    let vs;
    try {
      if (typeof blobs.connectLambda === 'function') blobs.connectLambda(event);
    } catch (e) { /* best-effort */ }
    vs = blobs.getStore(VERIFIED_STORE);
    let verified = {};
    try {
      const v = await vs.get(VERIFIED_KEY, { type: 'json' });
      if (v && typeof v === 'object') verified = v;
    } catch (e) { verified = {}; }
    if (verified[digits]) return false;
    verified[digits] = { name: map.get(digits) || buyerName, how: 'deal-offer', at: Date.now(), dealId };
    await vs.set(VERIFIED_KEY, JSON.stringify(verified), { contentType: 'application/json' });
    return true;
  } catch (e) {
    return false;
  }
}
const offersKey = (id) => `deal:${id}:offers`;
const walkthroughsKey = (id) => `deal:${id}:walkthroughs`;
const photoKey = (id, pid) => `deal:${id}:photo:${pid}`;
const roomKey = (token) => `room:${token}`;

// ---- room-token resolution (legacy-safe, Dec 5, 2026) ----
// A buyer link resolves by its token. The FAST path is the
// room:{token} -> {id} mapping written at create time (adminCreate).
// The pre-existing 12:17 AM Dec 5 room proves the fast path alone
// is not enough: its deal record exists in the index (photoCount 1)
// but the mapping blob is absent — the room was created under the
// 81af7565 deploy, whose deals-api.js had no ensureRoom action and
// whose create path left no resolvable mapping for this token — so
// every public action 404'd it ("This deal room link is not valid")
// even after the d4612c8 deploy restored normal Blobs reads. The
// 81af7565 source is not recoverable locally (no git, no backup), so
// the resolver cannot assume WHICH legacy shape is in the store; it
// handles all of them:
//   1. mapping present, value {id}              -> fast path (new rooms)
//   2. mapping present, value a bare id string or {dealId} (legacy value shape)
//   3. mapping absent — the deal record itself carries roomToken, so
//      scan the index for a deal whose stored roomToken equals the
//      presented token (handles a missing mapping AND any legacy
//      token format), then self-heal the mapping.
//   4. the link carries a strict prefix of the stored token
//      (truncated link) — only when exactly one deal matches, so a
//      prefix can never resolve to the wrong room.
// The fallbacks are read-only except for the one best-effort repair
// write; a token matching nothing still 404s — never a guess. The
// scan only runs when the fast path misses, so new rooms cost
// exactly the same single read as before.
function roomMappingId(map) {
  if (map == null) return null;
  if (typeof map === 'string') {
    const s = map.trim();
    return s ? s : null; // legacy bare-id value
  }
  if (typeof map === 'object') {
    if (typeof map.id === 'string' && map.id) return map.id;
    if (typeof map.dealId === 'string' && map.dealId) return map.dealId; // legacy shape
  }
  return null;
}

// Scan deal records for a roomToken match. Uses getIndex (union with
// the store listing), so a deal whose index entry is stale still
// shows up. Returns every matching deal (usually 0 or 1).
async function scanDealsForToken(s, match) {
  const idx = await getIndex(s);
  const matches = [];
  for (const id of (idx && idx.ids) || []) {
    const d = await readJson(s, dealKey(id), null);
    if (!d || typeof d.roomToken !== 'string' || !d.roomToken) continue;
    if (match(d.roomToken)) matches.push(d);
  }
  return matches;
}

async function findDealByRoomToken(s, token) {
  const matches = await scanDealsForToken(s, (rt) => rt === token);
  return matches[0] || null;
}

async function findDealByRoomTokenPrefix(s, prefix) {
  const matches = await scanDealsForToken(s, (rt) => rt.startsWith(prefix));
  return matches.length === 1 ? matches[0] : null;
}

// Best-effort repair: write the mapping the fast path needs, so the
// next hit for this link (or for the full token, as copied from the
// admin list) resolves in one read. Never throws, never blocks the
// buyer response.
async function healRoomMapping(s, presentedToken, deal) {
  try { await writeJson(s, roomKey(presentedToken), { id: deal.id }); } catch (e) { /* ignore */ }
  if (deal.roomToken && deal.roomToken !== presentedToken) {
    try { await writeJson(s, roomKey(deal.roomToken), { id: deal.id }); } catch (e) { /* ignore */ }
  }
}

// Returns { id, via } or null. `via` names the path that resolved it
// ('mapping' | 'deal-record' | 'deal-record-prefix') — useful in logs,
// never exposed to the buyer.
async function resolveRoomToken(s, token) {
  const t = cleanStr(token, 128);
  if (!t) return null;
  const mappedId = roomMappingId(await readJson(s, roomKey(t), null));
  if (mappedId) return { id: mappedId, via: 'mapping' };
  const byRecord = await findDealByRoomToken(s, t);
  if (byRecord) {
    await healRoomMapping(s, t, byRecord);
    return { id: byRecord.id, via: 'deal-record' };
  }
  if (t.length >= 8) {
    const byPrefix = await findDealByRoomTokenPrefix(s, t);
    if (byPrefix) {
      await healRoomMapping(s, t, byPrefix);
      return { id: byPrefix.id, via: 'deal-record-prefix' };
    }
  }
  return null;
}

function newId(prefix, bytes) {
  return prefix + crypto.randomBytes(bytes).toString('hex');
}
function cleanStr(v, max) {
  const s = String(v == null ? '' : v).trim();
  return s.length > max ? s.slice(0, max) : s;
}
function cleanNum(v) {
  if (v == null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
}
// Editable buyer-view badge count (Troy, Dec 12, 2026: reset 2224 W
// 44th St from 30 to 3). Admin-only via create/update; blank/invalid
// returns null so an update that omits it never resets the count.
function cleanViewCount(v) {
  if (v == null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : null;
}
function photoUrl(id, pid) {
  return `/.netlify/functions/deals-api?action=photo&id=${encodeURIComponent(id)}&photoId=${encodeURIComponent(pid)}`;
}
// r13-F: deal-room pricing is manual/import/stored by construction —
// it is never verified, listingVerified, or stampable, and always
// needs requalification before any verified use. Actor/evidence audit
// fields are preserved across create/ensure/update and on stored reads.
const DEAL_PRICING_FIELDS = ['arv', 'askingPrice', 'estRepairs', 'mao'];
function dealPricingProvenanceOf(body, prior) {
  const b = body && typeof body === 'object' ? body : {};
  const src = (b.pricingProvenance && typeof b.pricingProvenance === 'object' && b.pricingProvenance)
    || (b.provenance && typeof b.provenance === 'object' && b.provenance) || {};
  const claimed = String(src.source || b.pricingSource || '').trim().slice(0, 80);
  const source = claimed.toLowerCase() === 'import' ? 'import' : 'manual';
  let evidence = src.evidence != null ? src.evidence : (b.evidence != null ? b.evidence : b.pricingEvidence);
  if (evidence == null && prior) evidence = prior.evidence;
  if (typeof evidence === 'string') evidence = evidence.trim().slice(0, 1000) || null;
  else if (!evidence || typeof evidence !== 'object' || Array.isArray(evidence)) evidence = null;
  else {
    const clean = {};
    for (const k of ['ref', 'id', 'url', 'source', 'summary', 'result', 'status', 'address', 'checkedAt', 'at']) {
      const v = evidence[k];
      if (typeof v === 'string' && v.trim()) clean[k] = v.trim().slice(0, 500);
      else if (typeof v === 'number' && Number.isFinite(v)) clean[k] = v;
      else if (typeof v === 'boolean') clean[k] = v;
    }
    evidence = Object.keys(clean).length ? clean : null;
  }
  const out = {
    source,
    actor: String(src.actor || b.actor || b.pricingActor || (prior && prior.actor) || '').trim().slice(0, 200) || null,
    evidence,
    evidenceRef: String(src.evidenceRef || b.evidenceRef || (prior && prior.evidenceRef) || '').trim().slice(0, 500) || null,
    checkedAt: null,
    recordedAt: Date.now(),
  };
  if (claimed && claimed.toLowerCase() !== source) out.claimedSource = claimed;
  if (b.listingVerified === true || b.pricingVerified === true || src.assertedListingVerified === true) out.assertedListingVerified = true;
  return out;
}
function markDealPricingUnverified(d, body) {
  const prior = d.pricingProvenance && typeof d.pricingProvenance === 'object' ? d.pricingProvenance : null;
  d.pricingProvenance = dealPricingProvenanceOf(body, prior);
  if (prior && (prior.actor || prior.evidence || prior.evidenceRef)) d.pricingProvenance.priorProvenance = prior;
  const hasPricing = DEAL_PRICING_FIELDS.some((f) => d[f] != null);
  d.pricingVerified = false;
  d.listingVerified = false;
  d.pricingStampable = false;
  d.stampable = false;
  d.pricingRequalificationRequired = hasPricing;
  d.requalificationRequired = hasPricing;
  return d;
}
// Buyer-facing ARV authority (Task C): the room serves an ARV only
// when server evidence re-derived through cc-offer-loi verifyOffer
// is complete + fresh + matches this address/ARV (land anchors for
// lots). Manual/stored/client ARV stays admin-side SCREEN; the
// public payload withholds it. deps.verifyOffer is test-only.
const dealsDeps = { verifyOffer: null, geminiHandler: null };
function dealArvApproved(d) {
  if (!d || !(Number(d.arv) > 0)) return false;
  return require('./cc-offer-loi.js').evidenceComplete(d.pricingEvidence, {
    address: d.address, arv: Math.round(Number(d.arv)),
    mao: d.mao != null && Number(d.mao) > 0 ? Math.round(Number(d.mao)) : undefined,
    lao: d.lao != null && Number(d.lao) > 0 ? Math.round(Number(d.lao)) : undefined,
    isLot: d.isLot === true ? true : undefined,
  });
}
// Server gate (display/copy/export): an unapproved deal's stored
// ARV/MAO/LAO, evidence and comp summary never leave in an API
// response — admin list/get included. Approved numbers come from
// the evidence record itself, never the stored fields.
function stripPricingKeys(v) {
  if (!v || typeof v !== 'object') return v;
  if (Array.isArray(v)) return v.map(stripPricingKeys);
  const out = {};
  for (const [k, val] of Object.entries(v)) {
    if (/^(arv|mao|lao|screenArv|screenPricing|offerAmount)$/i.test(k)) continue;
    out[k] = stripPricingKeys(val);
  }
  return out;
}
function adminDealView(d) {
  const approved = dealArvApproved(d);
  const audit = dealPricingAuditOf(d);
  if (!approved) audit.pricingProvenance = stripPricingKeys(audit.pricingProvenance);
  const view = Object.assign({}, d, audit);
  if (approved) {
    view.arv = d.pricingEvidence.arv;
    view.mao = d.pricingEvidence.mao;
    view.lao = d.pricingEvidence.lao;
    if (view.estRepairs == null) view.estRepairs = d.pricingEvidence.repairs;
    view.arvGate = 'approved';
  } else {
    view.arv = null; view.mao = null; view.lao = null;
    view.compSummary = null;
    view.arvGate = 'screen-arv-withheld';
    delete view.pricingEvidence; delete view.evidence;
  }
  return view;
}
async function refreshDealEvidence(d, body) {
  if (!d || !(Number(d.arv) > 0)) { if (d) delete d.pricingEvidence; return d; }
  if (dealArvApproved(d)) return d; // fresh matching evidence already minted
  const verify = dealsDeps.verifyOffer
    || ((addr, amt, o) => require('./cc-offer-loi.js')
      .verifyOfferServer(addr, amt, o, { geminiHandler: dealsDeps.geminiHandler }));
  let gate = null;
  try {
    gate = await verify(d.address, null, {
      matchArv: Math.round(Number(d.arv)),
      repairs: d.estRepairs != null ? d.estRepairs : undefined,
      isLot: (body && body.isLot === true) || d.isLot === true,
    });
  } catch (e) { gate = null; }
  if (gate && gate.ok && require('./cc-offer-loi.js').evidenceComplete(gate.evidence, {
    address: d.address, arv: Math.round(Number(d.arv)),
  })) {
    d.pricingEvidence = gate.evidence;
    d.arv = gate.evidence.arv; d.mao = gate.evidence.mao; d.lao = gate.evidence.lao;
    if (d.estRepairs == null) d.estRepairs = gate.evidence.repairs;
    d.isLot = gate.evidence.isLot === true;
    d.pricingVerified = true; d.listingVerified = true;
    d.pricingStampable = true; d.stampable = true;
    d.pricingRequalificationRequired = false; d.requalificationRequired = false;
    d.pricingProvenance = gate.evidence.provenance;
  } else {
    delete d.pricingEvidence;
    d.pricingVerified = false; d.listingVerified = false;
    d.pricingStampable = false; d.stampable = false;
    d.pricingRequalificationRequired = true; d.requalificationRequired = true;
  }
  return d;
}
// Stored deal read: flags/tags/pricing alone never present verified;
// provenance audit is surfaced (synthesized as 'stored' when absent).
function dealPricingAuditOf(d) {
  const hasPricing = DEAL_PRICING_FIELDS.some((f) => d && d[f] != null);
  let provenance = d && d.pricingProvenance && typeof d.pricingProvenance === 'object' ? d.pricingProvenance : null;
  if (!provenance && hasPricing) {
    provenance = {
      source: 'stored',
      actor: String((d && (d.pricingActor || d.actor)) || '').trim().slice(0, 200) || null,
      evidence: (d && (d.pricingEvidence != null ? d.pricingEvidence : d.evidence)) || null,
      evidenceRef: String((d && d.evidenceRef) || '').trim().slice(0, 500) || null,
      checkedAt: null, recordedAt: null,
      ...((d && (d.listingVerified === true || d.pricingVerified === true)) ? { assertedListingVerified: true } : {}),
    };
  }
  const approved = dealArvApproved(d);
  return {
    pricingVerified: approved, listingVerified: approved,
    pricingStampable: approved, stampable: approved,
    pricingRequalificationRequired: hasPricing && !approved,
    requalificationRequired: hasPricing && !approved,
    pricingProvenance: approved ? d.pricingEvidence.provenance : provenance,
    ...(approved ? { pricingEvidence: d.pricingEvidence } : {}),
  };
}
function publicDeal(d) {
  // NEVER include mao — this shape is served to buyers.
  // ARV only on complete fresh server evidence (Task C); manual/
  // stored/screen ARV and comp-summary ARV claims are withheld.
  const approved = dealArvApproved(d);
  // Free-text comp summary can carry an unapproved trio without
  // naming it — withheld whole unless the ARV is approved.
  const summarySafe = approved;
  return {
    id: d.id,
    address: d.address,
    arv: approved ? d.pricingEvidence.arv : null,
    arvGate: approved ? 'approved' : 'screen-arv-withheld',
    isLot: d.isLot === true,
    askingPrice: d.askingPrice,
    estRepairs: d.isLot === true ? 0 : d.estRepairs,
    compSummary: summarySafe ? d.compSummary : null,
    pricingVerified: approved,
    listingVerified: approved,
    photos: (d.photos || []).map((p) => ({
      id: p.id,
      caption: p.caption || '',
      isCover: !!p.isCover,
      url: photoUrl(d.id, p.id),
    })),
    viewCount: d.viewCount || 0,
  };
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
// Bounded re-read for the stale-index window (see getIndex).
const INDEX_REREAD_ATTEMPTS = 3;
const INDEX_REREAD_DELAY_MS = 120;

// Deal ids visible in the store listing — the second read path getIndex
// unions with the index key. Returns null when the listing itself
// cannot be read (fail-closed: the index alone is used then).
async function listDealIds(s) {
  try {
    const { blobs: entries } = await s.list({ prefix: 'deal:' });
    const ids = [];
    for (const e of entries || []) {
      const m = /^deal:([^:]+)$/.exec(e.key || '');
      // The index key itself ('deal:index') matches the prefix — it is
      // not a deal; including it would surface a phantom null-address
      // entry in the admin list.
      if (m && m[1] !== 'index' && !ids.includes(m[1])) ids.push(m[1]);
    }
    return ids;
  } catch (e) { return null; }
}

async function getIndex(s) {
  let idx = await readJson(s, 'deal:index', null);
  if (!idx || !Array.isArray(idx.ids)) {
    // No usable index — rebuild from the store listing (existing fallback).
    const ids = await listDealIds(s);
    idx = { ids: ids || [] };
    try { await writeJson(s, 'deal:index', idx); } catch (e) { /* ignore */ }
    return idx;
  }
  // The index read may be STALE under eventual consistency (the Dec 5
  // stale-list bug: the first list read after ensureRoom served the
  // pre-create index, so the new room was missing on first opening).
  // Fix without strong consistency (production cannot honor it — see
  // dealRoomsStoreOptions): union the index with an independent store
  // listing, re-reading the index a few times when the listing proves
  // it behind. The union guarantees a room created by ensureRoom
  // shows in the very next list read; the merged index is persisted
  // so later reads are fresh too. The listing is never used to REMOVE
  // ids — it can only add ones the stale index missed.
  for (let attempt = 0; attempt < INDEX_REREAD_ATTEMPTS; attempt++) {
    const listed = await listDealIds(s);
    if (!listed) break; // listing unavailable — the index alone is the best we have
    const missing = listed.filter((id) => !idx.ids.includes(id));
    if (!missing.length) break; // index is fresh
    if (attempt === INDEX_REREAD_ATTEMPTS - 1) {
      idx = { ids: Array.from(new Set(idx.ids.concat(listed))) };
      try { await writeJson(s, 'deal:index', idx); } catch (e) { /* ignore */ }
      break;
    }
    await sleep(INDEX_REREAD_DELAY_MS);
    const fresh = await readJson(s, 'deal:index', null);
    if (fresh && Array.isArray(fresh.ids)) idx = fresh;
  }
  return idx;
}
async function indexAdd(s, id) {
  const idx = await getIndex(s);
  if (!idx.ids.includes(id)) {
    idx.ids.push(id);
    await writeJson(s, 'deal:index', idx);
  }
}
async function indexRemove(s, id) {
  const idx = await getIndex(s);
  idx.ids = idx.ids.filter((x) => x !== id);
  await writeJson(s, 'deal:index', idx);
}

// ================= ADMIN =================

async function adminList(s) {
  const idx = await getIndex(s);
  const deals = [];
  for (const id of idx.ids) {
    const d = await readJson(s, dealKey(id), null);
    if (!d) continue;
    const offers = await readJson(s, offersKey(id), []);
    const view = adminDealView(d);
    deals.push({
      id: d.id,
      address: d.address,
      arv: view.arv, mao: view.mao, lao: view.lao, arvGate: view.arvGate,
      askingPrice: d.askingPrice,
      estRepairs: view.estRepairs,
      pricingVerified: view.pricingVerified, listingVerified: view.listingVerified,
      pricingStampable: view.pricingStampable, stampable: view.stampable,
      pricingRequalificationRequired: view.pricingRequalificationRequired,
      requalificationRequired: view.requalificationRequired,
      pricingProvenance: view.pricingProvenance,
      ...(view.pricingEvidence ? { pricingEvidence: view.pricingEvidence } : {}),
      roomToken: d.roomToken,
      viewCount: d.viewCount || 0,
      offerCount: Array.isArray(offers) ? offers.length : 0,
      photoCount: (d.photos || []).length,
      createdAt: d.createdAt,
      updatedAt: d.updatedAt || d.createdAt || 0,
    });
  }
  deals.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  return ok({ deals });
}

async function adminCreate(s, body) {
  const address = cleanStr(body.address, 200);
  if (!address) return bad('Address is required.');
  const id = newId('dl_', 12);
  const roomToken = crypto.randomBytes(32).toString('hex'); // 64 chars, unguessable
  const now = Date.now();
  const deal = {
    id,
    roomToken,
    address,
    arv: cleanNum(body.arv),
    askingPrice: cleanNum(body.askingPrice),
    estRepairs: cleanNum(body.estRepairs),
    mao: cleanNum(body.mao), // PRIVATE — never served on public routes
    compSummary: cleanStr(body.compSummary, 2000),
    photos: [],
    viewCount: cleanViewCount(body.viewCount) || 0,
    createdAt: now,
    updatedAt: now,
  };
  deal.isLot = body.isLot === true;
  markDealPricingUnverified(deal, body);
  await refreshDealEvidence(deal, body);
  await writeJson(s, dealKey(id), deal);
  await writeJson(s, roomKey(roomToken), { id });
  await writeJson(s, offersKey(id), []);
  await writeJson(s, walkthroughsKey(id), []);
  await indexAdd(s, id);
  return ok({ id, roomToken });
}

async function adminGet(s, id) {
  if (!id) return bad('Missing id.');
  const d = await readJson(s, dealKey(id), null);
  if (!d) return notFound('Deal not found.');
  const offers = await readJson(s, offersKey(id), []);
  const full = Object.assign(adminDealView(d), {
    photos: (d.photos || []).map((p) =>
      Object.assign({}, p, { url: photoUrl(d.id, p.id) })
    ),
    offerCount: Array.isArray(offers) ? offers.length : 0,
  });
  return ok({ deal: full });
}

function normAddress(a) {
  return String(a || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

// ensureRoom — the Buyer Blast's one-click dispo. Finds the room for
// this address (normalized match, so "123 Main St" and "123 Main St."
// are the same room) or creates it, refreshes the pricing fields the
// blast carries (only when provided — never blanks a field the room
// already has), and returns the buyer link + the room's photos with
// the cover flagged, so the blast can pick the MMS photo.
// roomUrl is absolute when the request carries a host header; the
// dashboard absolutizes it with location.origin as a backstop.
async function adminEnsureRoom(s, body, event) {
  const address = cleanStr(body.address, 200);
  if (!address) return bad('Address is required.');
  const key = normAddress(address);
  const idx = await getIndex(s);
  let d = null;
  for (const id of idx.ids) {
    const cand = await readJson(s, dealKey(id), null);
    if (cand && normAddress(cand.address) === key) { d = cand; break; }
  }
  if (!d) {
    const created = await adminCreate(s, body);
    if (created.statusCode !== 200) return created;
    const createdId = JSON.parse(created.body).id;
    d = await readJson(s, dealKey(createdId), null);
    // Bounded re-read: under eventual consistency the direct key read
    // can lag the completed write — never report "could not be
    // created" off a single stale read.
    for (let attempt = 0; !d && attempt < 3; attempt++) {
      await sleep(INDEX_REREAD_DELAY_MS);
      d = await readJson(s, dealKey(createdId), null);
    }
    if (!d) return notFound('Deal room could not be created.');
  }
  let changed = false;
  let pricingChanged = false;
  for (const f of ['arv', 'askingPrice', 'estRepairs', 'mao']) {
    const v = cleanNum(body[f]);
    if (v != null) { if (d[f] !== v) pricingChanged = true; d[f] = v; changed = true; }
  }
  if (body.isLot !== undefined) d.isLot = body.isLot === true;
  if (pricingChanged) markDealPricingUnverified(d, body);
  if (Number(d.arv) > 0 && !dealArvApproved(d)) { await refreshDealEvidence(d, body); changed = true; }
  if (body.compSummary !== undefined) {
    const cs = cleanStr(body.compSummary, 2000);
    if (cs) { d.compSummary = cs; changed = true; }
  }
  if (changed) { d.updatedAt = Date.now(); await writeJson(s, dealKey(d.id), d); }
  // Legacy repair (Dec 5, 2026): a room created under the 81af7565
  // deploy may have no room:{token} mapping, so the link in the blast
  // would 404 on first click. Restore the mapping now, while the
  // blast is being drafted — best-effort, never blocks the blast.
  if (d.roomToken) {
    const existing = roomMappingId(await readJson(s, roomKey(d.roomToken), null));
    if (!existing) {
      try { await writeJson(s, roomKey(d.roomToken), { id: d.id }); } catch (e) { /* ignore */ }
    }
  }
  const photos = (d.photos || []).map((p) => ({
    id: p.id, caption: p.caption || '', isCover: !!p.isCover, url: photoUrl(d.id, p.id),
  }));
  const cover = photos.find((p) => p.isCover) || photos[0] || null;
  const headers = (event && event.headers) || {};
  const host = headers.host || headers.Host || '';
  const proto = String(headers['x-forwarded-proto'] || '').split(',')[0].trim() || 'https';
  const roomPath = '/room.html?token=' + d.roomToken;
  return ok({
    id: d.id,
    roomToken: d.roomToken,
    roomUrl: host ? proto + '://' + host + roomPath : roomPath,
    roomPath,
    photos,
    coverPhotoId: cover ? cover.id : null,
    photoCount: photos.length,
  });
}

async function adminUpdate(s, body) {
  const id = cleanStr(body.id, 64);
  if (!id) return bad('Missing id.');
  const d = await readJson(s, dealKey(id), null);
  if (!d) return notFound('Deal not found.');
  if (body.address !== undefined) {
    const a = cleanStr(body.address, 200);
    if (!a) return bad('Address cannot be empty.');
    d.address = a;
  }
  let pricingChanged = false;
  for (const f of ['arv', 'askingPrice', 'estRepairs', 'mao']) {
    if (body[f] !== undefined) {
      const v = cleanNum(body[f]);
      if (d[f] !== v) pricingChanged = true;
      d[f] = v;
    }
  }
  if (body.isLot !== undefined) d.isLot = body.isLot === true;
  if (pricingChanged) markDealPricingUnverified(d, body);
  if (Number(d.arv) > 0 && !dealArvApproved(d)) await refreshDealEvidence(d, body);
  if (body.compSummary !== undefined) d.compSummary = cleanStr(body.compSummary, 2000);
  // Troy controls the badge: exact count when provided (blank = keep).
  if (body.viewCount !== undefined) {
    const vc = cleanViewCount(body.viewCount);
    if (vc != null) d.viewCount = vc;
  }
  d.updatedAt = Date.now();
  await writeJson(s, dealKey(id), d);
  return ok({ ok: true, viewCount: d.viewCount || 0 });
}

async function adminDelete(s, body) {
  const id = cleanStr(body.id, 64);
  if (!id) return bad('Missing id.');
  const d = await readJson(s, dealKey(id), null);
  if (!d) return notFound('Deal not found.');
  for (const p of d.photos || []) {
    try { await s.delete(photoKey(id, p.id)); } catch (e) { /* ignore */ }
  }
  try { await s.delete(dealKey(id)); } catch (e) { /* ignore */ }
  try { await s.delete(offersKey(id)); } catch (e) { /* ignore */ }
  try { await s.delete(walkthroughsKey(id)); } catch (e) { /* ignore */ }
  if (d.roomToken) {
    try { await s.delete(roomKey(d.roomToken)); } catch (e) { /* ignore */ }
  }
  await indexRemove(s, id);
  return ok({ ok: true });
}

async function adminOffers(s, id) {
  if (!id) return bad('Missing id.');
  const d = await readJson(s, dealKey(id), null);
  if (!d) return notFound('Deal not found.');
  const offers = await readJson(s, offersKey(id), []);
  return ok({ offers: Array.isArray(offers) ? offers : [] });
}

async function adminWalkthroughs(s, id) {
  if (!id) return bad('Missing id.');
  const d = await readJson(s, dealKey(id), null);
  if (!d) return notFound('Deal not found.');
  const list = await readJson(s, walkthroughsKey(id), []);
  return ok({ walkthroughs: Array.isArray(list) ? list : [] });
}

async function adminUploadPhoto(s, body) {
  const id = cleanStr(body.id, 64);
  if (!id) return bad('Missing id.');
  const d = await readJson(s, dealKey(id), null);
  if (!d) return notFound('Deal not found.');
  const contentType = cleanStr(body.contentType, 100);
  if (!/^image\//.test(contentType)) return bad('Only image uploads are allowed.');
  const b64 = String(body.data || '');
  if (!b64) return bad('Missing photo data.');
  let buf;
  try {
    buf = Buffer.from(b64, 'base64');
  } catch (e) {
    return bad('Photo data is not valid base64.');
  }
  if (!buf.length || buf.length > MAX_PHOTO_BYTES) {
    return bad(`Photo must be under ${MAX_PHOTO_BYTES / 1024 / 1024}MB.`);
  }
  const pid = newId('p_', 8);
  await s.set(photoKey(id, pid), buf, { contentType });
  const photos = d.photos || [];
  photos.push({
    id: pid,
    caption: cleanStr(body.caption, 200),
    isCover: photos.length === 0, // first photo becomes the cover
    contentType,
    size: buf.length,
  });
  d.photos = photos;
  d.updatedAt = Date.now();
  await writeJson(s, dealKey(id), d);
  return ok({ photoId: pid, url: photoUrl(id, pid) });
}

async function adminDeletePhoto(s, body) {
  const id = cleanStr(body.id, 64);
  const photoId = cleanStr(body.photoId, 64);
  if (!id || !photoId) return bad('Missing id or photoId.');
  const d = await readJson(s, dealKey(id), null);
  if (!d) return notFound('Deal not found.');
  const photos = d.photos || [];
  const idx = photos.findIndex((p) => p.id === photoId);
  if (idx < 0) return notFound('Photo not found.');
  const wasCover = !!photos[idx].isCover;
  photos.splice(idx, 1);
  if (wasCover && photos.length) photos[0].isCover = true;
  d.photos = photos;
  d.updatedAt = Date.now();
  await writeJson(s, dealKey(id), d);
  try { await s.delete(photoKey(id, photoId)); } catch (e) { /* ignore */ }
  return ok({ ok: true });
}

async function adminReorderPhotos(s, body) {
  const id = cleanStr(body.id, 64);
  if (!id || !Array.isArray(body.photoIds)) return bad('Missing id or photoIds.');
  const d = await readJson(s, dealKey(id), null);
  if (!d) return notFound('Deal not found.');
  const photos = d.photos || [];
  const ids = body.photoIds.map((x) => cleanStr(x, 64));
  // Exact permutation only: same length, no dupes, every id present.
  // Anything else is rejected whole — order never partially applies.
  if (ids.length !== photos.length || new Set(ids).size !== ids.length) {
    return bad('photoIds must list every photo exactly once.');
  }
  const byId = new Map(photos.map((ph) => [ph.id, ph]));
  if (ids.some((pid) => !byId.has(pid))) return bad('photoIds contains an unknown photo.');
  d.photos = ids.map((pid) => byId.get(pid));
  d.updatedAt = Date.now();
  await writeJson(s, dealKey(id), d);
  return ok({ ok: true, photoIds: ids });
}

async function adminSetCover(s, body) {
  const id = cleanStr(body.id, 64);
  const photoId = cleanStr(body.photoId, 64);
  if (!id || !photoId) return bad('Missing id or photoId.');
  const d = await readJson(s, dealKey(id), null);
  if (!d) return notFound('Deal not found.');
  let found = false;
  for (const p of d.photos || []) {
    p.isCover = p.id === photoId;
    if (p.id === photoId) found = true;
  }
  if (!found) return notFound('Photo not found.');
  d.updatedAt = Date.now();
  await writeJson(s, dealKey(id), d);
  return ok({ ok: true });
}

// ================= TROY SMS NOTIFICATIONS =================
// Texts Troy (+1 203-565-7810) when a buyer views a deal room or submits
// an offer. Troy explicitly requested these 2026-11-04 ("text me on views
// and offers"). Uses the HL Private Integration token (HL_API_TOKEN env).
// View alerts are throttled to 1 per deal per 15 min to avoid buzz-storms
// when a link goes to many buyers at once; offers always alert immediately.
// All failures are silent — notifications never break the buyer flow.
// Operator phone via the shared config point (lib-client.js):
// clients/troy.json "operator".phoneDigits, legacy literal as fallback
// — identical for Troy until a tenant edits its own client file.
const TROY_PHONE_DIGITS = require('./lib-client').defaultOperator().phoneDigits;
// Location via the shared config point (lib-client.js): HL_LOCATION_ID
// env var when set, else Troy's id — identical until the env var is set.
const HL_LOCATION_ID_NOTIFY = require('./lib-client').defaultLocationId();
const HL_API_BASE_NOTIFY = 'https://services.leadconnectorhq.com';
const HL_API_VERSION_NOTIFY = '2021-07-28';
const NOTIFY_TIMEOUT_MS = 10000;
let troyContactIdCache = null;

async function hlNotifyFetch(path, method, body) {
  const token = process.env.HL_API_TOKEN;
  if (!token) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), NOTIFY_TIMEOUT_MS);
  try {
    const res = await fetch(HL_API_BASE_NOTIFY + path, {
      method,
      signal: controller.signal,
      headers: {
        'Authorization': 'Bearer ' + token,
        'Version': HL_API_VERSION_NOTIFY,
        'Content-Type': 'application/json',
        'Accept': 'application/json',
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (!res.ok) return null;
    return await res.json().catch(() => ({}));
  } catch (e) {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function getTroyContactId() {
  if (troyContactIdCache) return troyContactIdCache;
  try {
    const data = await hlNotifyFetch(
      `/contacts/?locationId=${HL_LOCATION_ID_NOTIFY}&phone=%2B${TROY_PHONE_DIGITS}`,
      'GET'
    );
    const contacts = (data && data.contacts) || [];
    for (const c of contacts) {
      const digits = String(c.phone || '').replace(/\D/g, '');
      if (digits.endsWith(TROY_PHONE_DIGITS) || digits.endsWith(TROY_PHONE_DIGITS.slice(-10))) {
        troyContactIdCache = c.id;
        return c.id;
      }
    }
  } catch (e) { /* fall through */ }
  return null;
}

async function notifyTroy(message) {
  try {
    const msg = String(message || '').trim().slice(0, 300);
    if (!msg) return;
    const contactId = await getTroyContactId();
    if (!contactId) return;
    await hlNotifyFetch('/conversations/messages', 'POST', {
      type: 'SMS',
      contactId,
      message: msg,
      locationId: HL_LOCATION_ID_NOTIFY,
    });
  } catch (e) { /* silent */ }
}

function fmtMoney(n) {
  const v = Number(n);
  if (!isFinite(v)) return String(n);
  return '$' + Math.round(v).toLocaleString('en-US');
}

// ================= PUBLIC =================

async function publicRoom(s, token, event) {
  const t = cleanStr(token, 128);
  if (!t) return bad('Missing token.');
  const resolved = await resolveRoomToken(s, t);
  if (!resolved) return notFound('This deal room link is not valid.');
  const d = await readJson(s, dealKey(resolved.id), null);
  if (!d) return notFound('This deal room link is not valid.');
  // Signed-in admin opens (Troy checking his own room) never count
  // as buyer views and never alert — otherwise every verification
  // undoes a count Troy just set in the editor.
  const adminView = !!(event && isAdmin(event));
  if (!adminView) {
    d.viewCount = (d.viewCount || 0) + 1;
    // best-effort view count — a lost increment here is harmless
    try { await writeJson(s, dealKey(d.id), d); } catch (e) { /* ignore */ }
  }
  // Notify Troy (throttled: max 1 view-SMS per deal per 15 min)
  if (!adminView && rateOk('notify:view:' + d.id, 1, 15 * 60 * 1000)) {
    notifyTroy(`\u{1F441} Buyer viewed your deal: ${d.address} (${d.viewCount} total view${d.viewCount === 1 ? '' : 's'})`);
  }
  return ok({ deal: publicDeal(d) });
}

async function publicSubmitOffer(s, body, event) {
  const t = cleanStr(body.token, 128);
  if (!t) return bad('Missing token.');
  const resolved = await resolveRoomToken(s, t);
  if (!resolved) return notFound('This deal room link is not valid.');
  const d = await readJson(s, dealKey(resolved.id), null);
  if (!d) return notFound('This deal room link is not valid.');
  const buyerName = cleanStr(body.buyerName, 100);
  const amount = cleanNum(body.amount);
  if (!buyerName) return bad('Your name is required.');
  if (amount == null || amount <= 0) return bad('Enter your offer amount.');
  const offer = {
    buyerName,
    buyerPhone: cleanStr(body.buyerPhone, 30),
    amount,
    message: cleanStr(body.message, 1000),
    submittedAt: Date.now(),
  };
  const key = offersKey(d.id);
  const offers = await readJson(s, key, []);
  (Array.isArray(offers) ? offers : []).push(offer);
  await writeJson(s, key, Array.isArray(offers) ? offers : [offer]);
  // Verified buyer tier: an offer from a master buyer verifies them.
  // Best-effort — never blocks the offer or the Troy alert.
  const verified = await markVerifiedFromOffer(event, offer.buyerPhone, buyerName, d.id);
  // Notify Troy immediately — every offer alerts (no throttle)
  const offerBits = [`\u{1F4B0} New offer on ${d.address}: ${fmtMoney(amount)} from ${buyerName}`];
  if (offer.buyerPhone) offerBits.push(`Ph: ${offer.buyerPhone}`);
  if (verified) offerBits.push('✅ Buyer verified (in master list)');
  if (offer.message) offerBits.push(`"${offer.message.slice(0, 120)}"`);
  notifyTroy(offerBits.join('\n'));
  return ok({ ok: true });
}

// Walkthrough request from the room (Dec 4, 2026 — photo-first blast:
// the buyer sees the house photo in the text, opens the room, and in
// ONE tap asks to walk the property). Same posture as submitOffer:
// public by unguessable token, rate-limited, Troy alerted at once.
async function publicSubmitWalkthrough(s, body, event) {
  const t = cleanStr(body.token, 128);
  if (!t) return bad('Missing token.');
  const resolved = await resolveRoomToken(s, t);
  if (!resolved) return notFound('This deal room link is not valid.');
  const d = await readJson(s, dealKey(resolved.id), null);
  if (!d) return notFound('This deal room link is not valid.');
  const buyerName = cleanStr(body.buyerName, 100);
  const preferredTime = cleanStr(body.preferredTime, 100);
  if (!buyerName) return bad('Your name is required.');
  if (!preferredTime) return bad('Pick a day and time for the walkthrough.');
  const req = {
    buyerName,
    buyerPhone: cleanStr(body.buyerPhone, 30),
    preferredTime,
    message: cleanStr(body.message, 1000),
    submittedAt: Date.now(),
  };
  const key = walkthroughsKey(d.id);
  const list = await readJson(s, key, []);
  (Array.isArray(list) ? list : []).push(req);
  await writeJson(s, key, Array.isArray(list) ? list : [req]);
  // Notify Troy immediately — every walkthrough request alerts (no throttle)
  const bits = [`📅 Walkthrough requested on ${d.address}: ${buyerName} — ${preferredTime}`];
  if (req.buyerPhone) bits.push(`Ph: ${req.buyerPhone}`);
  if (req.message) bits.push(`"${req.message.slice(0, 120)}"`);
  notifyTroy(bits.join('\n'));
  return ok({ ok: true });
}

async function publicPhoto(s, id, photoId) {
  const did = cleanStr(id, 64);
  const pid = cleanStr(photoId, 64);
  if (!did || !pid) return notFound();
  const d = await readJson(s, dealKey(did), null);
  if (!d) return notFound();
  const meta = (d.photos || []).find((p) => p.id === pid);
  if (!meta) return notFound();
  let data;
  try {
    data = await s.get(photoKey(did, pid), { type: 'arrayBuffer' });
  } catch (e) {
    return notFound();
  }
  if (!data) return notFound();
  return {
    statusCode: 200,
    headers: {
      'Content-Type': meta.contentType || 'image/jpeg',
      'Cache-Control': 'public, max-age=86400',
      'Access-Control-Allow-Origin': '*',
      'X-Robots-Tag': 'noindex, nofollow',
    },
    body: Buffer.from(data).toString('base64'),
    isBase64Encoded: true,
  };
}

// ================= HANDLER =================

const ADMIN_ACTIONS = new Set([
  'list', 'create', 'ensureRoom', 'get', 'update', 'delete', 'offers', 'walkthroughs',
  'uploadPhoto', 'deletePhoto', 'setCover', 'reorderPhotos',
]);
const PUBLIC_ACTIONS = new Set(['room', 'submitOffer', 'submitWalkthrough', 'photo']);

exports.handler = async (event) => {
  if (event.httpMethod === 'OPTIONS') {
    return { statusCode: 204, headers: JSON_HEADERS, body: '' };
  }

  const qs = event.queryStringParameters || {};
  let action = qs.action || '';
  let body = {};
  if (event.httpMethod === 'POST') {
    try {
      body = JSON.parse(event.body || '{}');
    } catch (e) {
      return bad('Request body must be JSON.');
    }
    action = body.action || action;
  }
  action = String(action);
  // Raw-401: only the token actions are public; admin/unknown
  // actions answer 401 signed-out before storage is touched.
  const PUBLIC_ACTIONS = ['room', 'submitOffer', 'submitWalkthrough', 'photo'];
  if (!PUBLIC_ACTIONS.includes(action) && !isAdmin(event)) return unauth();
  let s;
  try {
    s = store(event);
  } catch (e) {
    return serverError(e.message);
  }

  const ip = clientIp(event);

  try {
    // ---- public actions (no auth; unguessable tokens; mao never exposed) ----
    if (action === 'room') {
      if (!rateOk(`room:${ip}`, 60, 10 * 60 * 1000)) return tooMany();
      return await publicRoom(s, qs.token, event);
    }
    if (action === 'submitOffer') {
      if (!rateOk(`offer:${ip}`, 8, 10 * 60 * 1000)) return tooMany();
      return await publicSubmitOffer(s, body, event);
    }
    if (action === 'submitWalkthrough') {
      if (!rateOk(`walkthrough:${ip}`, 8, 10 * 60 * 1000)) return tooMany();
      return await publicSubmitWalkthrough(s, body, event);
    }
    if (action === 'photo') {
      if (!rateOk(`photo:${ip}`, 120, 10 * 60 * 1000)) return tooMany();
      return await publicPhoto(s, qs.id, qs.photoId);
    }

    // ---- admin actions (dashboard cookie required) ----
    if (ADMIN_ACTIONS.has(action)) {
      if (!isAdmin(event)) return unauth();
      switch (action) {
        case 'list': return await adminList(s);
        case 'create': return await adminCreate(s, body);
        case 'ensureRoom': return await adminEnsureRoom(s, body, event);
        case 'get': return await adminGet(s, qs.id);
        case 'update': return await adminUpdate(s, body);
        case 'delete': return await adminDelete(s, body);
        case 'offers': return await adminOffers(s, qs.id);
        case 'walkthroughs': return await adminWalkthroughs(s, qs.id);
        case 'uploadPhoto': return await adminUploadPhoto(s, body);
        case 'deletePhoto': return await adminDeletePhoto(s, body);
        case 'setCover': return await adminSetCover(s, body);
        case 'reorderPhotos': return await adminReorderPhotos(s, body);
        default: return bad('Unknown action.');
      }
    }

    if (PUBLIC_ACTIONS.has(action)) return bad('Use GET for this action.');
    return bad('Unknown action. Pass ?action=... (GET) or {action:...} (POST).');
  } catch (err) {
    console.error('[deals-api]', action, err.message);
    return json(500, { error: 'Deal rooms hit a snag', detail: String(err.message || err).slice(0, 200) });
  }
};

// Offline sanity checks (no network): node -e "const d=require('./deals-api.js'); console.log(typeof d.handler)"
// Test seam (same pattern as cc-buyer-blast.js): the walkthrough
// actions take an explicit store so the regression suite can drive
// them against an in-memory fake — no Blobs, no network.
exports._test = {
  publicRoom,
  adminUpdate,
  adminDeletePhoto,
  adminSetCover,
  adminReorderPhotos,
  cleanViewCount,
  publicSubmitOffer,
  publicSubmitWalkthrough,
  resolveRoomToken,
  roomMappingId,
  adminWalkthroughs,
  adminEnsureRoom,
  adminList,
  dealRoomsStoreOptions,
  normAddress,
  walkthroughsKey,
  offersKey,
  photoUrl,
  cleanStr,
  cleanNum,
  adminCreate,
  adminGet,
  publicDeal,
  dealArvApproved,
  refreshDealEvidence, adminDealView,
  setVerifyOffer(fn) { dealsDeps.verifyOffer = fn || null; },
  dealPricingAuditOf,
  markDealPricingUnverified,
};
