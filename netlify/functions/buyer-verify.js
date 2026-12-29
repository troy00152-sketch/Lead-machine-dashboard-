// netlify/functions/buyer-verify.js
// Verified buyer tier — the moat for the #1 system.
// A buyer earns ✅ Verified one of three ways:
//   'deal-offer'  — made an offer in a deal room (set automatically by
//                   deals-api.js when the offer phone matches a master buyer)
//   'confirmed'   — Troy/Bread confirmed the buy box with the buyer directly
//   'pof'         — proof of funds on file
// Views do NOT verify anyone: deal-room links are shared, so a view can't
// be attributed to a specific buyer. Only an offer carries identity.
//
// Data model (Netlify Blobs store 'buyer-verified'):
//   map -> JSON { digits10: {name, how, at, dealId?} }
// The dashboard overlays this live map on the static master-buyers.js
// table — verification changes without a redeploy.
//
// Routing:
//   GET  ?action=list                        verified map + manual buyers
//   POST {action:'set', phone, name, how}    admin only (lm_auth cookie)
//   POST {action:'remove', phone}            admin only
//   POST {action:'add-manual', buyer:{...}}  admin only — manual Master
//        Buyer record (Dec 29, 2026, Troy): buyers who text Troy direct
//        and are not in the static master-buyers.js file. Stored in the
//        same Blobs store under 'manual'; pinned ones render first with
//        ✅. Never enrolls anyone in seller texting.
//   POST {action:'remove-manual', phone}     admin only
//   POST {action:'pin-manual', phone, pinned} admin only
'use strict';

const crypto = require('crypto');

let blobs = null;
try {
  blobs = require('@netlify/blobs');
} catch (e) {
  blobs = null;
}

const STORE_NAME = 'buyer-verified';
const MAP_KEY = 'map';
const MANUAL_KEY = 'manual';
/* Seed manual buyer (Troy, Dec 29, 2026): Christian Jacobsen texted
   Troy's personal phone — HomeVestors, NC/SC, 400+ homes bought, 120
   in 2026. Troy: save as TOP buyer, visible on top with check mark.
   Merged into every list until explicitly removed (tombstone). */
const MANUAL_SEED = [{
  name: 'Christian Jacobsen', company: 'HomeVestors',
  phone: '9197941051', email: 'Christian.jacobsen@homevestors.com',
  markets: 'NC, SC', notes: '400+ homes bought, 120 in 2026. Texted Troy Dec 29, 2026 — send deals in 2027.',
  pinned: true, verified: true, at: 1798578679000,
}];
const COOKIE_NAME = 'lm_auth';
const HOWS = new Set(['confirmed', 'pof', 'deal-offer']);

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
function serverError(msg) {
  return json(503, { error: 'Buyer verification is not ready yet', detail: msg });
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

function store(event) {
  if (!blobs) throw new Error('The @netlify/blobs module is not installed.');
  try {
    if (typeof blobs.connectLambda === 'function') blobs.connectLambda(event);
  } catch (e) { /* best-effort */ }
  return blobs.getStore(STORE_NAME);
}
async function readMap(s) {
  try {
    const v = await s.get(MAP_KEY, { type: 'json' });
    return v && typeof v === 'object' ? v : {};
  } catch (e) {
    return {};
  }
}
async function writeMap(s, map) {
  await s.set(MAP_KEY, JSON.stringify(map), { contentType: 'application/json' });
}
async function readManual(s) {
  try {
    const v = await s.get(MANUAL_KEY, { type: 'json' });
    if (v && Array.isArray(v.buyers)) return v;
  } catch (e) { /* fall through */ }
  return { buyers: [], removed: [] };
}
async function writeManual(s, data) {
  await s.set(MANUAL_KEY, JSON.stringify(data), { contentType: 'application/json' });
}
function manualList(data) {
  const removed = new Set((data.removed || []).map(digits10));
  const byPhone = new Map();
  for (const b of MANUAL_SEED) if (!removed.has(digits10(b.phone))) byPhone.set(digits10(b.phone), b);
  for (const b of data.buyers || []) if (!removed.has(digits10(b.phone))) byPhone.set(digits10(b.phone), b);
  return [...byPhone.values()];
}
function cleanManual(raw) {
  const b = raw || {};
  const phone = digits10(b.phone);
  const name = cleanStr(b.name, 100);
  if (!name) return { error: 'Enter the buyer name.' };
  if (phone.length !== 10) return { error: 'Enter a valid 10-digit phone number.' };
  return { buyer: {
    name, phone,
    company: cleanStr(b.company, 100),
    email: cleanStr(b.email, 120),
    markets: cleanStr(b.markets, 120),
    notes: cleanStr(b.notes, 400),
    pinned: b.pinned !== false,
    verified: b.verified !== false,
    at: Date.now(),
  } };
}
function digits10(v) {
  const d = String(v == null ? '' : v).replace(/\D/g, '');
  return d.length === 11 && d.startsWith('1') ? d.slice(1) : d;
}
function cleanStr(v, max) {
  const s = String(v == null ? '' : v).trim();
  return s.length > max ? s.slice(0, max) : s;
}

exports.handler = async (event) => {
  try {
    if (event.httpMethod === 'OPTIONS') return json(200, {});
    if (!isAdmin(event)) return unauth(); /* raw-401: verified-buyer list is PII, reads are admin too */
    const params = event.queryStringParameters || {};
    let body = {};
    if (event.body) {
      try { body = JSON.parse(event.body); } catch (e) { return bad('Bad JSON body.'); }
    }
    const action = params.action || body.action || 'list';

    if (action === 'list') {
      const s = store(event);
      const map = await readMap(s);
      const manual = manualList(await readManual(s));
      return ok({ verified: map, count: Object.keys(map).length, manual });
    }

    // --- admin-only below ---
    if (!isAdmin(event)) return unauth();
    const s = store(event);

    if (action === 'set') {
      const phone = digits10(body.phone);
      if (phone.length !== 10) return bad('Enter a valid 10-digit phone number.');
      const how = String(body.how || 'confirmed');
      if (!HOWS.has(how)) return bad('Unknown verification type.');
      const map = await readMap(s);
      map[phone] = {
        name: cleanStr(body.name, 100),
        how,
        at: Date.now(),
        dealId: cleanStr(body.dealId, 64) || undefined,
      };
      await writeMap(s, map);
      return ok({ ok: true, phone, how });
    }

    if (action === 'remove') {
      const phone = digits10(body.phone);
      if (phone.length !== 10) return bad('Enter a valid 10-digit phone number.');
      const map = await readMap(s);
      delete map[phone];
      await writeMap(s, map);
      return ok({ ok: true, phone });
    }

    if (action === 'add-manual') {
      const { buyer, error } = cleanManual(body.buyer);
      if (error) return bad(error);
      const data = await readManual(s);
      data.buyers = (data.buyers || []).filter(b => digits10(b.phone) !== buyer.phone);
      data.buyers.push(buyer);
      data.removed = (data.removed || []).filter(p => digits10(p) !== buyer.phone);
      await writeManual(s, data);
      if (buyer.verified) {
        const map = await readMap(s);
        map[buyer.phone] = { name: buyer.name, how: 'confirmed', at: Date.now() };
        await writeMap(s, map);
      }
      return ok({ ok: true, buyer, manual: manualList(data) });
    }

    if (action === 'remove-manual') {
      const phone = digits10(body.phone);
      if (phone.length !== 10) return bad('Enter a valid 10-digit phone number.');
      const data = await readManual(s);
      data.buyers = (data.buyers || []).filter(b => digits10(b.phone) !== phone);
      data.removed = [...new Set([...(data.removed || []), phone])];
      await writeManual(s, data);
      return ok({ ok: true, phone, manual: manualList(data) });
    }

    if (action === 'pin-manual') {
      const phone = digits10(body.phone);
      if (phone.length !== 10) return bad('Enter a valid 10-digit phone number.');
      const data = await readManual(s);
      const list = manualList(data);
      const hit = list.find(b => digits10(b.phone) === phone);
      if (!hit) return bad('Manual buyer not found.');
      const updated = { ...hit, pinned: !!body.pinned };
      data.buyers = (data.buyers || []).filter(b => digits10(b.phone) !== phone);
      data.buyers.push(updated);
      await writeManual(s, data);
      return ok({ ok: true, buyer: updated, manual: manualList(data) });
    }

    return bad('Unknown action.');
  } catch (e) {
    return serverError(String((e && e.message) || e));
  }
};
exports._test = { manualList, cleanManual, MANUAL_SEED, digits10 };
