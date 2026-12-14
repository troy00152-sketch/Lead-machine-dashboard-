// netlify/functions/cc-buyer-contacted.js
// Buyer Match "called already" marks (Dec 12, 2026 — Troy: working
// down the buyer list, he needs to see which buyers he already called
// so he never re-calls them).
//
// One blob per subject deal in the 'buyer-contacted' store:
//   contacted:{streetKey}|{zip} -> { "9043370609": { calledAt: ms,
//     textedAt: ms, manual: true|false, name: "..." }, ... }
// Keyed by buyer phone (last 10) + subject deal, so marks survive
// refresh, pagination and device switch, and a buyer called for one
// house is NOT marked for a different house.
//
// Admin only: dashboard lm_auth cookie verified in-function (same
// HMAC as deals-api / gate.ts). The edge gate also covers this path.
//
//   GET  ?action=list&address=...&zip=...   -> { marks, count }
//   POST {action:'mark',   address, zip, phone, kind:'called'|'texted', manual, name}
//   POST {action:'unmark', address, zip, phone, kind:'called'|'texted'}
// Master Buyers scope (Dec 14, 2026 — Troy): scope:'master' uses the
// one global blob contacted:master-buyers (no subject deal — Troy
// working the Master Buyers list must see who he already called
// there). Buyer Match deal marks stay deal-keyed as above.
//
// Cross-scope agreement (Dec 14, 2026 live gap): a buyer already
// called in Buyer Match (deal scope) must show called in Master
// Buyers and vice versa — including marks made BEFORE the cross-mark
// existed or whose cross-mark was clobbered by the old parallel-POST
// race (Yakov Felikman, Tropic Thunder, 9256 5th Ave). So 'list'
// MERGES every contacted:* blob on read (deal + master), preserving
// each record's real called time. Undo writes an unmarkedAt
// tombstone instead of deleting, and a tombstone newer than
// calledAt wins in the merge — an undone mark can never resurrect
// from the other scope. A later real mark clears the tombstone.
'use strict';

const crypto = require('crypto');

let blobs = null;
try {
  blobs = require('@netlify/blobs');
} catch (e) {
  blobs = null;
}

const STORE_NAME = 'buyer-contacted';
const COOKIE_NAME = 'lm_auth';

const JSON_HEADERS = {
  'Content-Type': 'application/json',
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Cache-Control': 'no-store',
};
const json = (status, obj) => ({ statusCode: status, headers: JSON_HEADERS, body: JSON.stringify(obj) });
const ok = (obj) => json(200, obj);
const bad = (msg) => json(400, { error: msg });
const unauth = () => json(401, { error: 'Not signed in — open the dashboard and sign in first.' });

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
  const cookie = getCookie(headers.cookie || headers.Cookie || '', COOKIE_NAME);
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
  } catch (e) { /* best-effort, same as deals-api */ }
  // Default (eventual) consistency only — strong consistency throws in
  // this Netlify environment (see deals-api Dec 5 note). The client
  // keeps its session state authoritative after a mark, so a lagging
  // list read never un-marks a buyer on Troy's screen.
  return blobs.getStore({ name: STORE_NAME });
}

// Same street-core key as the client (bmStreetKey in index.html):
// house number + street tokens, suffixes folded, city/state dropped,
// so "2224 w 44th st Jacksonville fl 32209" and "2224 W 44th St"
// land on the same deal.
function streetKey(a) {
  const suf = { street: 'st', avenue: 'ave', boulevard: 'blvd', drive: 'dr', road: 'rd', lane: 'ln', court: 'ct', place: 'pl', north: 'n', south: 's', east: 'e', west: 'w' };
  const types = { st: 1, ave: 1, blvd: 1, dr: 1, rd: 1, ln: 1, ct: 1, pl: 1, way: 1, ter: 1, hwy: 1, pkwy: 1 };
  const t = String(a || '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter(Boolean)
    .map((w) => suf[w] || w);
  const out = [];
  for (let i = 0; i < t.length; i++) { out.push(t[i]); if (types[t[i]] && out.length > 1) break; }
  return out.join('');
}
function dealKeyFor(address, zip) {
  const k = streetKey(address);
  if (!k) return '';
  const z = String(zip || '').replace(/\D/g, '').slice(0, 5);
  return 'contacted:' + k + '|' + z;
}
const MASTER_KEY = 'contacted:master-buyers';
function keyFor(scope, address, zip) {
  return scope === 'master' ? MASTER_KEY : dealKeyFor(address, zip);
}
function phone10(v) {
  const d = String(v == null ? '' : v).replace(/\D/g, '');
  return d.length === 11 && d.startsWith('1') ? d.slice(1) : d;
}

// Pure mark/unmark on a marks map (unit-tested). Returns the record
// after the change, or null when the buyer has no marks left.
function applyMark(marks, phone, kind, at, manual, name, preserve) {
  const p = phone10(phone);
  if (p.length !== 10) return null;
  const rec = marks[p] || {};
  // preserve (cross-mark / manual re-mark): never overwrite the
  // original called time — only a new real dial on that exact
  // number updates it (Dec 14: badge jumped 11:56 -> 12:11).
  if (kind === 'called') { if (!(preserve && rec.calledAt)) { rec.calledAt = at; rec.manual = !!manual; } if (rec.unmarkedAt && at > rec.unmarkedAt) delete rec.unmarkedAt; }
  else if (kind === 'texted') { if (!(preserve && rec.textedAt)) rec.textedAt = at; }
  else return null;
  if (name) rec.name = String(name).slice(0, 120);
  marks[p] = rec;
  return rec;
}
function applyUnmark(marks, phone, kind, at) {
  const p = phone10(phone);
  if (p.length !== 10) return null;
  // Tombstone even when this scope never held the mark: the other
  // scope may, and the merge must not resurrect it after Undo.
  const rec = marks[p] || {};
  if (kind === 'called') { delete rec.calledAt; delete rec.manual; rec.unmarkedAt = at || Date.now(); }
  else if (kind === 'texted') { delete rec.textedAt; }
  else return null;
  if (!rec.calledAt && !rec.textedAt && !rec.unmarkedAt) { delete marks[p]; return null; }
  marks[p] = rec;
  return rec;
}
// Batch mark/unmark in ONE read-modify-write (Dec 14 fix): the old
// client fired one parallel POST per phone; each handler read the
// whole blob, changed one number and wrote it back, so concurrent
// writes clobbered each other — cross-marks vanished from Master
// Buyers and card Undo marks resurrected after refresh.
function applyBatch(marks, phones, action, kind, at, manual, name, preservePhones) {
  const preserve = {};
  (preservePhones || []).forEach((ph) => { preserve[phone10(ph)] = 1; });
  const out = {};
  (phones || []).forEach((ph) => {
    const p = phone10(ph);
    if (p.length !== 10) return;
    out[p] = action === 'mark'
      ? applyMark(marks, p, kind, at, manual, name, !!preserve[p])
      : applyUnmark(marks, p, kind, at);
  });
  return out;
}
// Merge mark maps from every scope (deal blobs + master). Latest
// real called/texted time wins (times are never invented or bumped
// by the merge); an unmarkedAt tombstone at/after calledAt suppresses
// the called mark. Pure + unit-tested.
function mergeMarks(maps) {
  const merged = {};
  (maps || []).forEach((src) => {
    Object.keys(src || {}).forEach((ph) => {
      const r = src[ph]; if (!r) return;
      const m = merged[ph] || (merged[ph] = {});
      if (r.calledAt && (!m.calledAt || r.calledAt > m.calledAt)) { m.calledAt = r.calledAt; m.manual = r.manual; }
      if (r.textedAt && (!m.textedAt || r.textedAt > m.textedAt)) m.textedAt = r.textedAt;
      if (r.unmarkedAt && (!m.unmarkedAt || r.unmarkedAt > m.unmarkedAt)) m.unmarkedAt = r.unmarkedAt;
      if (r.name) m.name = r.name;
    });
  });
  Object.keys(merged).forEach((ph) => {
    const m = merged[ph];
    if (m.calledAt && m.unmarkedAt && m.unmarkedAt >= m.calledAt) { delete m.calledAt; delete m.manual; }
    if (!m.calledAt && !m.textedAt) delete merged[ph];
    else delete m.unmarkedAt;
  });
  return merged;
}
function calledCount(marks) {
  return Object.values(marks || {}).filter((r) => r && r.calledAt).length;
}

async function readMarks(s, key) {
  try {
    const v = await s.get(key, { type: 'json' });
    return v && typeof v === 'object' ? v : {};
  } catch (e) {
    return {};
  }
}

exports.handler = async (event) => {
  if (event.httpMethod === 'OPTIONS') return { statusCode: 204, headers: JSON_HEADERS, body: '' };
  if (!isAdmin(event)) return unauth();

  let body = {};
  if (event.httpMethod === 'POST') {
    try { body = JSON.parse(event.body || '{}'); } catch (e) { return bad('Bad JSON body'); }
  }
  const q = event.queryStringParameters || {};
  const action = body.action || q.action || '';
  const address = body.address || q.address || '';
  const zip = body.zip || q.zip || '';
  const key = keyFor(body.scope || q.scope || '', address, zip);
  if (!key) return bad('A subject address is required');

  let s;
  try { s = store(event); } catch (e) { return json(503, { error: 'Buyer marks storage is not ready yet', detail: e.message }); }

  if (action === 'list') {
    // Merge ALL scopes on read so Buyer Match and Master Buyers
    // always agree, including pre-existing/clobbered cross-marks.
    // Read-only merge (no backfill write) — a GET write could race a
    // concurrent mark POST and clobber it, the exact Dec 14 bug.
    let maps = [await readMarks(s, key)];
    try {
      const listed = await s.list({ prefix: 'contacted:' });
      const keys = ((listed && listed.blobs) || []).map((b) => b.key).filter((k) => k && k !== key);
      maps = maps.concat(await Promise.all(keys.map((k) => readMarks(s, k))));
    } catch (e) { /* list unavailable: fall back to own scope */ }
    const marks = mergeMarks(maps);
    // ownMarks = this scope only, so the Buyer Match header count
    // stays this deal's count, not every buyer ever called.
    return ok({ marks, ownMarks: maps[0], count: calledCount(marks) });
  }
  if (action === 'mark' || action === 'unmark') {
    const phones = (Array.isArray(body.phones) && body.phones.length ? body.phones : [body.phone])
      .map(phone10).filter((ph) => ph.length === 10);
    if (!phones.length) return bad('A 10-digit buyer phone is required');
    const kind = body.kind === 'texted' ? 'texted' : 'called';
    const marks = await readMarks(s, key);
    const records = applyBatch(marks, phones, action, kind, Date.now(),
      body.manual === true, body.name,
      body.preserve === true ? phones : (Array.isArray(body.preservePhones) ? body.preservePhones : []));
    await s.set(key, JSON.stringify(marks), { contentType: 'application/json' });
    return ok({ phone: phones[0], phones, record: records[phones[0]] || null, records, count: calledCount(marks) });
  }
  return bad('Unknown action');
};

exports._test = { streetKey, dealKeyFor, keyFor, MASTER_KEY, phone10, applyMark, applyUnmark, applyBatch, mergeMarks, calledCount };
