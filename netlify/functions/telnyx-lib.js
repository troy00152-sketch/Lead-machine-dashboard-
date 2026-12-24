// netlify/functions/telnyx-lib.js
// Shared Telnyx messaging library for the standalone Command Center
// (Phase 2 of the HighLevel mirror build — see
// ~/workspace/standalone-build/BUILD-PLAN.md).
//
// Sends SMS through the Telnyx API v2 using the "Seller Outreach"
// messaging profile. The API key lives ONLY in the TELNYX_API_KEY env
// var (server-side, set in Netlify) — never in code, never client-side.
//
// FAIL CLOSED: if TELNYX_API_KEY is missing, or a market has no sender
// numbers yet, sendSms() throws. It never fakes a send.
'use strict';

const TELNYX_API_URL = 'https://api.telnyx.com/v2/messages';

// "Seller Outreach" messaging profile (created Nov 15, 2026).
const MESSAGING_PROFILE_ID = '4001a1e2-b241-41eb-b381-f6c06571cd64';

// Per-market sender pools. Numbers get filled in AFTER purchase (Troy's
// money step) — 5 numbers per market planned. Until a pool has numbers,
// sends for that market throw (fail closed).
//   indianapolis -> 317, carolina -> 252, kansascity -> 816,
//   cleveland -> 216, florida -> 904, alabama -> 205
const SENDER_POOLS = {
  indianapolis: ['+13179439205', '+13177950377', '+13173439187', '+13179349571', '+13179349564'], // 317 — purchased Dec 1, 2026 (Order 7af2799e-eff7-400d-90cc-a56d2e46363c)
  carolina: ['+12525387760', '+12523243038', '+12522623080', '+12525092142', '+12528097976'], // 252 — purchased Nov 25, 2026 (Order 0002f7f5-772e-4f42-b934-a5cbb5875d49)
  kansascity: [], // 816 — fill after purchase
  cleveland: [], // 216 — fill after purchase
  florida: ['+19043396544', '+19045954848', '+19043396593', '+19043396540', '+19043396048'], // 904 — Jacksonville SELLER numbers, purchased Dec 18, 2026 (Troy reopened Jacksonville). Buyer 904-561-1969 REMOVED from seller rotation Dec 19 — Troy-only, stays in BUYER_BLAST_SENDERS below, never seller SMS/calls.
  alabama: ['+12059739511', '+12059739467', '+12058789454', '+12059279237', '+12059907274'], // 205 — purchased Dec 3, 2026 (Order 18da5df1-3047-4d5d-b287-05dec01b93eb)
};

// Dedicated buyer-blast send-from numbers — ONE per market, purchased
// Dec 3, 2026 with the seller numbers (Order
// 18da5df1-3047-4d5d-b287-05dec01b93eb). These are their own set and
// NEVER go in SENDER_POOLS above (Nov 16 rule: never burn the seller
// numbers' reputation — a blast is a bulk send, so it rides its own
// number). cc-buyer-blast.js sends from the market's entry here when
// one exists, and falls back to the market's SENDER_POOLS round-robin
// when it does not (kansascity / cleveland have no dedicated
// buyer-blast number yet). Dec 19, 2026: Jacksonville seller market
// reopened with five dedicated 904 seller numbers, so florida's
// buyer 904-561-1969 left SENDER_POOLS — Troy-only. ALL FOUR buyer
// numbers below deliberately stay OUT of SENDER_POOLS:
// Alabama / Carolina / Indianapolis seller queues are LIVE, and
// seller rotation round-robins SENDER_POOLS — putting a buyer number
// in would let seller calls/texts go out from it. Buyer-card calls
// from those numbers are allowed by the cc-call-api owned-check
// instead (it accepts BUYER_BLAST_SENDERS as a valid caller-chosen
// `from`), so they never enter seller rotation.
// Inbound voice on these numbers is MEANT to
// forward to Troy's buyers-only number (203) 565-7810 (the HighLevel
// setup) — the Telnyx portal rejects that switch on Call Control
// numbers as of Dec 3, 2026, so it is not live yet; separate fix, not
// this file.
const BUYER_BLAST_SENDERS = {
  alabama: '+12058809829', // 205 — Alabama buyer blast (Graysville, AL)
  carolina: '+12527511885', // 252 — Greenville NC buyer blast
  indianapolis: '+13174636743', // 317 — Indianapolis buyer blast
  florida: '+19045611969', // 904 — Jacksonville buyer blast / buyer text sender, purchased Dec 11, 2026 (Troy order)
};

// Buyer-number lookup (Dec 13, 2026 — buyer inbound wipe): inbound
// to a BUYER_BLAST_SENDERS number is a BUYER, never a seller — Amber
// must not run on it, and the thread gets that market's label even
// though the number is deliberately out of SENDER_POOLS.
function buyerMarketForNumber(e164) {
  let want = digitsOnly(e164); if (want.length===10) want='1'+want;
  for (const [market, num] of Object.entries(BUYER_BLAST_SENDERS)) {
    if (digitsOnly(num) === want) return market;
  }
  return '';
}
function isBuyerNumber(e164) { return !!buyerMarketForNumber(e164); }

const MARKET_AREA_CODES = {
  indianapolis: '317',
  carolina: '252',
  kansascity: '816',
  cleveland: '216',
  florida: '904',
  alabama: '205',
};

// ---- phone helpers ----
function digitsOnly(v) {
  return String(v == null ? '' : v).replace(/\D/g, '');
}
// Normalize a US number to E.164 (+1XXXXXXXXXX). Throws on junk input.
function toE164(v) {
  let d = digitsOnly(v);
  if (d.length === 10) d = '1' + d;
  if (d.length !== 11 || !d.startsWith('1')) {
    throw new Error('Not a valid US phone number: ' + v);
  }
  return '+' + d;
}
// Store key form: digits only, country code included (e.g. 13175551234).
function phoneKey(v) {
  return digitsOnly(toE164(v));
}

// ---- round-robin sender pick ----
// Dec 23, 2026 (40002 carrier spam blocks): the in-memory cursor
// restarted at pool[0] on every cold start, so one number per market
// absorbed most volume and reputation burn (dialer had this bug,
// fixed Nov 28; SMS was left). SMS picks now persist the cursor in
// Blobs (store 'cc-sms-rotation', key 'cursor') so volume spreads
// across all numbers in the pool across restarts. Fail-soft: if
// Blobs is unavailable the in-memory cursor (random cold-start
// offset, never always pool[0]) still spreads within the instance.
// A lost/raced cursor write is harmless — counts are guardrails.
const cursors = {};
function poolFor(market, poolOverride) {
  const pool = poolOverride || SENDER_POOLS[market];
  if (!pool) throw new Error('Unknown market: ' + market);
  if (!pool.length) {
    throw new Error(
      'No sender numbers configured for market "' + market + '" yet (numbers not purchased).'
    );
  }
  return pool;
}
function pickSender(market, poolOverride) {
  const pool = poolFor(market, poolOverride);
  if (cursors[market] == null) cursors[market] = Math.floor(Math.random() * pool.length);
  const i = cursors[market];
  cursors[market] = i + 1;
  return pool[i % pool.length];
}

const SMS_ROTATION_STORE = 'cc-sms-rotation';
const SMS_ROTATION_KEY = 'cursor';
let _blobs = null;
try { _blobs = require('@netlify/blobs'); } catch (e) { _blobs = null; }
function rotationStore(override) {
  if (override) return override;
  if (!_blobs || typeof _blobs.getStore !== 'function') return null;
  try { return _blobs.getStore(SMS_ROTATION_STORE); } catch (e) { return null; }
}
// Async persisted pick used by sendSms. storeOverride is for tests.
async function pickSenderPersisted(market, storeOverride) {
  const pool = poolFor(market);
  const store = rotationStore(storeOverride);
  if (!store) return pickSender(market);
  try {
    const doc = await store.get(SMS_ROTATION_KEY, { type: 'json' });
    const cur = (doc && doc.cursor && typeof doc.cursor === 'object') ? doc.cursor : {};
    let i = Number(cur[market]);
    if (!Number.isFinite(i) || i < 0) i = Math.floor(Math.random() * pool.length);
    i = Math.floor(i);
    cur[market] = i + 1;
    cursors[market] = i + 1;
    await store.set(SMS_ROTATION_KEY, JSON.stringify({ cursor: cur, updatedAt: Date.now() }), { contentType: 'application/json' });
    return pool[i % pool.length];
  } catch (e) {
    return pickSender(market);
  }
}

// ---- GSM-7 segment counting ----
// Basic GSM-7 alphabet (1 septet each) + extension table (2 septets:
// escape + char). Anything outside falls back to UCS-2 counting.
const GSM7_BASIC = new Set(
  ('@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&\'()*+,-./' +
    '0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿' +
    'abcdefghijklmnopqrstuvwxyzäöñüà').split('')
);
const GSM7_EXT = new Set(['^', '{', '}', '\\', '[', ']', '~', '|', '€', '\f']);
function isGsm7(text) {
  for (const ch of String(text)) {
    if (!GSM7_BASIC.has(ch) && !GSM7_EXT.has(ch)) return false;
  }
  return true;
}
// Returns {encoding, units, segments, perSegment}.
// GSM-7: 160 units single / 153 per concatenated segment.
// UCS-2: 70 chars single / 67 per concatenated segment (counted in
// UTF-16 code units, which is how carriers bill it).
function countSegments(text) {
  const s = String(text == null ? '' : text);
  if (isGsm7(s)) {
    let units = 0;
    for (const ch of s) units += GSM7_EXT.has(ch) ? 2 : 1;
    const segments = units <= 160 ? (units === 0 ? 0 : 1) : Math.ceil(units / 153);
    return { encoding: 'GSM-7', units, segments, perSegment: units <= 160 ? 160 : 153 };
  }
  const units = s.length; // UTF-16 code units
  const segments = units <= 70 ? (units === 0 ? 0 : 1) : Math.ceil(units / 67);
  return { encoding: 'UCS-2', units, segments, perSegment: units <= 70 ? 70 : 67 };
}

// ---- send ----
// sendSms({to, body, market, from?, mediaUrls?, fetchImpl?, apiKey?})
// -> resolves to the Telnyx message object ({id, ...}).
// Throws (fail closed) when the API key is missing, the market pool is
// empty, or Telnyx rejects the send.
//
// MMS (Dec 4, 2026 — photo-first Buyer Blast): pass mediaUrls, an
// array of PUBLIC http(s) image URLs (max 10, Telnyx limit). When
// present the send goes out as MMS with the photo attached — the
// buyer sees the house without clicking. The URLs must be publicly
// fetchable: deal-room photos are served by deals-api ?action=photo
// (public, no auth), so a room cover photo URL works as-is. A bad URL
// (non-http(s), or more than 10) throws BEFORE anything sends — a
// blast never goes out half-attached. Without mediaUrls the send is
// plain SMS, exactly as before.
const MAX_MEDIA_URLS = 10;
function validMediaUrls(urls) {
  if (urls == null) return [];
  if (!Array.isArray(urls)) throw new Error('mediaUrls must be an array of public image URLs.');
  if (urls.length > MAX_MEDIA_URLS) {
    throw new Error(`Too many media URLs (${urls.length}) — Telnyx accepts at most ${MAX_MEDIA_URLS} per message.`);
  }
  const out = [];
  for (const u of urls) {
    const s = String(u == null ? '' : u).trim();
    if (!/^https?:\/\//i.test(s)) {
      throw new Error('mediaUrls must be public http(s) URLs — got: ' + s.slice(0, 80));
    }
    out.push(s);
  }
  return out;
}
async function sendSms(opts) {
  const o = opts || {};
  const apiKey = o.apiKey || process.env.TELNYX_API_KEY;
  if (!apiKey) {
    throw new Error('TELNYX_API_KEY is not configured — refusing to send.');
  }
  const fetchImpl = o.fetchImpl || globalThis.fetch;
  if (typeof fetchImpl !== 'function') {
    throw new Error('No fetch implementation available.');
  }
  const to = toE164(o.to);
  const body = String(o.body == null ? '' : o.body);
  if (!body.trim()) throw new Error('Message body is empty.');
  const from = o.from ? toE164(o.from) : await pickSenderPersisted(o.market, o.rotationStore);
  const mediaUrls = validMediaUrls(o.mediaUrls);

  const payload = {
    from,
    to,
    text: body,
    messaging_profile_id: MESSAGING_PROFILE_ID,
  };
  if (mediaUrls.length) payload.media_urls = mediaUrls;

  const res = await fetchImpl(TELNYX_API_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      Authorization: 'Bearer ' + apiKey,
    },
    body: JSON.stringify(payload),
  });
  let data = null;
  try {
    data = await res.json();
  } catch (e) {
    /* non-JSON response — handled below */
  }
  if (!res.ok) {
    const detail =
      (data && data.errors && data.errors[0] && (data.errors[0].detail || data.errors[0].title)) ||
      'HTTP ' + res.status;
    throw new Error('Telnyx send failed: ' + detail);
  }
  const msg = (data && data.data) || {};
  return {
    id: msg.id || null,
    from,
    to,
    body,
    mediaUrls,
    segments: countSegments(body),
    raw: msg,
  };
}

// ---- status lookup (delivery reconciliation, FIX E, Nov 27 2026) ----
// getMessage({id, fetchImpl?, apiKey?}) -> the Telnyx message object
// ({id, to: [{phone_number, status, ...}], ...}).
// GET /v2/messages/{id}. Throws (fail closed) when the API key is
// missing or Telnyx rejects the lookup. The caller maps
// to[0].status through the same finalizedStatus() the webhook uses,
// so a 'delivered'/'delivery_failed' verdict advances a message the
// event path never updated.
async function getMessage(opts) {
  const o = opts || {};
  const apiKey = o.apiKey || process.env.TELNYX_API_KEY;
  if (!apiKey) {
    throw new Error('TELNYX_API_KEY is not configured — refusing to look up message status.');
  }
  const fetchImpl = o.fetchImpl || globalThis.fetch;
  if (typeof fetchImpl !== 'function') {
    throw new Error('No fetch implementation available.');
  }
  const id = String(o.id || '');
  if (!id) throw new Error('Message id is required.');
  const res = await fetchImpl(TELNYX_API_URL + '/' + encodeURIComponent(id), {
    method: 'GET',
    headers: {
      Accept: 'application/json',
      Authorization: 'Bearer ' + apiKey,
    },
  });
  let data = null;
  try {
    data = await res.json();
  } catch (e) {
    /* non-JSON response — handled below */
  }
  if (!res.ok) {
    const detail =
      (data && data.errors && data.errors[0] && (data.errors[0].detail || data.errors[0].title)) ||
      'HTTP ' + res.status;
    throw new Error('Telnyx message lookup failed: ' + detail);
  }
  return (data && data.data) || {};
}

// ---- pending delivery receipts (Dec 1, 2026 — status truth) ----
// A delivery receipt (message.sent / message.finalized /
// message.failed) can arrive BEFORE the send is stored: Telnyx is
// fast and the Blobs write is not. Until now the webhook logged
// "message not in store yet" and returned 200 — Telnyx never
// redelivered, so the receipt was LOST and the message sat "Queued"
// until the reconcile sweep re-checked it (10 min later, at best).
// The webhook now STASHES such a receipt here instead of dropping
// it; the send path (engine appendOutbound, manual Conversations
// send) and the reconcile sweep TAKE it and apply it the moment the
// message exists. One shared implementation (key + shape) so the
// writer and the three readers can never disagree silently.
//   store: a Blobs-like store {get(key,{type:'json'}), set(key,val)}
//   doc:   { updatedAt, receipts: { [telnyxMessageId]:
//            { status, failureReason?, receivedAt } } }
// Fail-soft throughout: a receipt-store failure must never break a
// send or a webhook response — the reconcile sweep is the backstop.
const PENDING_RECEIPTS_KEY = 'pending-receipts';
const PENDING_RECEIPT_TTL_MS = 48 * 60 * 60 * 1000;
const PENDING_RECEIPTS_MAX = 200;

async function readPendingReceipts(store) {
  try {
    const doc = await store.get(PENDING_RECEIPTS_KEY, { type: 'json' });
    if (doc && typeof doc === 'object' && doc.receipts && typeof doc.receipts === 'object') return doc;
  } catch (e) { /* fail-soft: treat as empty */ }
  return { updatedAt: 0, receipts: {} };
}
async function writePendingReceipts(store, doc) {
  await store.set(PENDING_RECEIPTS_KEY, JSON.stringify(doc), { contentType: 'application/json' });
}
function prunePendingReceipts(doc, now) {
  const entries = Object.entries(doc.receipts || {});
  const fresh = entries.filter(([, r]) => r && typeof r.receivedAt === 'number' && now - r.receivedAt <= PENDING_RECEIPT_TTL_MS);
  fresh.sort((a, b) => (a[1].receivedAt || 0) - (b[1].receivedAt || 0));
  const kept = fresh.slice(-PENDING_RECEIPTS_MAX);
  doc.receipts = {};
  for (const [id, r] of kept) doc.receipts[id] = r;
  return doc;
}
async function stashPendingReceipt(store, msgId, target) {
  const id = String(msgId || '');
  if (!id || !target || !target.status) return false;
  try {
    const doc = prunePendingReceipts(await readPendingReceipts(store), Date.now());
    doc.receipts[id] = {
      status: target.status,
      ...(target.failureReason ? { failureReason: target.failureReason } : {}),
      receivedAt: Date.now(),
    };
    doc.updatedAt = Date.now();
    await writePendingReceipts(store, doc);
    return true;
  } catch (e) {
    console.error('[telnyx-lib] stashPendingReceipt failed for ' + id + ':', String((e && e.message) || e));
    return false;
  }
}
async function takePendingReceipt(store, msgId) {
  const id = String(msgId || '');
  if (!id) return null;
  try {
    const doc = await readPendingReceipts(store);
    const entry = doc.receipts[id];
    if (!entry) return null;
    delete doc.receipts[id];
    doc.updatedAt = Date.now();
    await writePendingReceipts(store, doc);
    return entry;
  } catch (e) {
    console.error('[telnyx-lib] takePendingReceipt failed for ' + id + ':', String((e && e.message) || e));
    return null;
  }
}

// Rank-guarded receipt application (shared by the engine append,
// the manual send, and the reconcile sweep): a receipt never moves
// a message backwards, and a 'delivered' message is terminal.
// Returns true only when the stored status actually moved.
const RECEIPT_STATUS_RANK = { queued: 0, sent: 1, delivered: 2, failed: 2 };
function applyReceiptStatus(msg, receipt) {
  if (!msg || !receipt || !receipt.status) return false;
  if (msg.status === 'delivered') return false;
  const cur = RECEIPT_STATUS_RANK[msg.status] != null ? RECEIPT_STATUS_RANK[msg.status] : 0;
  const nxt = RECEIPT_STATUS_RANK[receipt.status];
  if (nxt == null || nxt < cur) return false;
  const moved = msg.status !== receipt.status;
  msg.status = receipt.status;
  if (receipt.status === 'failed' && receipt.failureReason) msg.failureReason = receipt.failureReason;
  return moved;
}

module.exports = {
  TELNYX_API_URL,
  MESSAGING_PROFILE_ID,
  SENDER_POOLS,
  BUYER_BLAST_SENDERS,
  buyerMarketForNumber,
  isBuyerNumber,
  MARKET_AREA_CODES,
  digitsOnly,
  toE164,
  phoneKey,
  pickSender,
  pickSenderPersisted,
  SMS_ROTATION_STORE,
  SMS_ROTATION_KEY,
  isGsm7,
  countSegments,
  sendSms,
  validMediaUrls,
  MAX_MEDIA_URLS,
  getMessage,
  PENDING_RECEIPTS_KEY,
  PENDING_RECEIPT_TTL_MS,
  PENDING_RECEIPTS_MAX,
  stashPendingReceipt,
  takePendingReceipt,
  applyReceiptStatus,
};
