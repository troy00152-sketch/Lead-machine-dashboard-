// netlify/functions/cc-email-loi-send.js
// LOI EMAIL send for the Command Center — the HighLevel LOI email lane,
// rewired to send directly through Mailgun (Troy, Nov 30, 2026: "from here
// onward, we're doing everything through the command center" — HighLevel
// charges per SMS message/segment out of the wallet; the Command Center
// sends through Telnyx instead, and email goes through Mailgun directly).
//
// Sender: Direct Property Buyers <offers@mail.directpropertybuyersllc.com>
// on dedicated domain mail.directpropertybuyersllc.com. Template:
// cc-email-loi-template.js (copy = the approved Nov 13, 2026 pilot LOI
// email). The number is ALWAYS the lead's LAO (MAO is never printed);
// Google Voice (860) 452-6497 is the ONLY callback; NO home address.
//
// SAFETY (hard, by design — same rules as mail-loi.js plus the email gates):
//   1. MAIL_MODE comes ONLY from the Netlify env var (default 'test').
//      The request body can NEVER flip test -> live. Test mode validates
//      everything, renders the template, logs a test entry — and NEVER
//      calls Mailgun. Live sends additionally need MAILGUN_API_KEY set
//      (Troy pastes it in Netlify himself) — without it live is a 503.
//   2. OFFER GATE (r13 E/F/G, replaces the old listingVerified
//      flag): the server re-derives stampable approved ARV evidence
//      in-process (cc-offer-loi verifyOffer -> gemini-comps exact3
//      evidence-complete + dedicated listing check 'not-found') and
//      the offerAmount must equal the server LAO exactly. A client
//      listingVerified/stampable flag, manual/import/stored numbers
//      and SCREEN reads NEVER authorize a send. Listed, screen-only,
//      listing-unverified and offer-mismatch are all refused.
//   3. PRICING GATE: offerAmount must be a positive dollar figure. When
//      contactId is given and HL_API_TOKEN is set, the CRM contact is
//      loaded: a dnc-tagged or DND contact is never mailed, and the
//      request's offerAmount is cross-checked against the CRM's LAO
//      field (env LOI_LAO_FIELD_ID) — a mismatch is refused (409), so
//      the email can only ever carry the number that's actually on
//      the lead. A failed CRM lookup is a 503 — nothing is mailed blind.
//   4. SUPPRESSION (hard): never email an address in the seed list
//      (the Nov 12 hard bounces + Rashaun Williams' invalid address),
//      the Blobs suppression store (fed by the Mailgun webhook on
//      bounced / complained / unsubscribed), or the per-request
//      suppressEmails list the caller passes. Any hit is a 409.
//   5. WARMUP CAP: the dedicated-domain ramp — day 1 ≤50, day 2 ≤75,
//      day 3 ≤100, day 4 ≤150, day 5 ≤200, day 6+ ≤300 — counted from
//      LIVE send days in the log. The effective cap is the LOWER of the
//      warmup cap and the Mailgun plan daily cap (env MAILGUN_DAILY_CAP,
//      default 100 = the Free plan's 100/day). Over-cap sends are
//      refused (402), never queued.
//   6. TOUCH ORDER / DEDUPE: same property + same touch number is a
//      duplicate (409). A follow-up touch is allowed only as the next
//      touch number after the highest logged touch for that property.
//   7. confirm:true required. Keys live ONLY in Netlify env vars and
//      are never logged or returned.
//   8. WEBHOOK: Mailgun delivery events (bounced / complained /
//      unsubscribed) land here and feed the suppression store. Every
//      webhook post must carry a valid HMAC-SHA256 signature
//      (MAILGUN_WEBHOOK_SIGNING_KEY); without the key configured, or
//      with a bad signature, the post is rejected.
//
// COST (verified mailgun.com/pricing, Nov 30, 2026): Mailgun Free $0/mo
// (100 emails/day, 1 custom domain); Basic $15/mo for 10,000/mo
// (overage from $1.80/1,000). HighLevel charges $0.675/1,000 — at full
// ramp 300/day (~7,800/mo) HL is ~$5.27/mo vs Mailgun Basic $15/mo.
// Direct Mailgun costs MORE per email than the HL route; the savings
// Troy ordered are on SMS, not email. Do NOT flip MAIL_MODE to live
// until Troy has seen this figure and approved the test send.
//
// Mailgun Messages API: POST https://api.mailgun.net/v3/{domain}/messages
//   Basic auth "api:{key}", form-encoded:
//   { from, to, subject, text, html, 'o:tag': ['loi', 'touch-N'],
//     'o:tracking': 'yes' } -> { id, message }.
//
// Endpoints:
//   GET  ?action=status -> { mode, mailgunConnected, domain, warmupDay,
//     warmupCap, planDailyCap, effectiveCap, sentToday, remainingToday,
//     sentThisMonth, suppressionsSeeded }
//   POST ?action=webhook -> Mailgun event receiver (signature-gated, no
//     admin auth). Body: classic form fields or JSON event-data.
//   POST { action:'send'|'send-batch', confirm:true, ... } -> single send
//     or batch. Single: { toEmail, ownerName, propertyAddress,
//     offerAmount, repairs?, isLot?, touch?, contactId?, letterDate?,
//     suppressEmails?[] } (listingVerified is ignored — see gate 2).
//     Batch: { sends:[...], lane?, suppressEmails?[] }.
//     Returns the per-send results + a summary in the same shape as the
//     old HighLevel run report (sends today, lane, warmup day/cap,
//     replies/bounces/complaints are reported by the daily run, not here).
'use strict';

const crypto = require('crypto');
const https = require('https');
const tpl = require('./cc-email-loi-template.js');

let blobs = null;
try {
  blobs = require('@netlify/blobs');
} catch (e) {
  blobs = null; // local / test env without node_modules: log write skipped
}

const COOKIE_NAME = 'lm_auth';
const HL_API_BASE = 'https://services.leadconnectorhq.com';
const HL_API_VERSION = '2021-07-28';
const HL_LOCATION_ID = require('./lib-client').defaultLocationId();
const LOG_STORE = 'cc-email-loi-log';

// Seed suppressions — verified hard failures, never mail again.
// The 11 Nov 12 hard bounces (suppression-check-2026-11-14.json: failed
// status / mailbox-unavailable errors) + Rashaun Williams' invalid
// address (beast_mode0312@aol.com — mail channel only). The full 55-address
// Nov 12 bounce list must ALSO be seeded into the Blobs suppression store
// before any live send (see the deploy prep) — the per-request
// suppressEmails list covers it until then.
const SEED_SUPPRESSIONS = [
  'anthony.bbrown@mail.com',
  'cmj913348@nc.rr.com',
  'drelizabeth.newman84@msn.com',
  'erniebonnett@yahoo.com',
  'fboehmer@nc.rr.com',
  'jmartin7150@yahoo.com',
  'jwheezywee@yahoo.com',
  'keirstead@comcast.net',
  'melissa.clement@comcast.net',
  'mrs.abitua@yahoo.com',
  'rspexarth@sbcglobal.net',
  'beast_mode0312@aol.com', // Rashaun Williams — invalid email, mail only
];

const JSON_HEADERS = {
  'Content-Type': 'application/json',
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  'Cache-Control': 'no-store',
};
function json(status, obj) {
  return { statusCode: status, headers: JSON_HEADERS, body: JSON.stringify(obj) };
}
const ok = (obj) => json(200, obj);
const bad = (msg) => json(400, { error: msg });
const unauth = () => json(401, { error: 'Not signed in — open the dashboard and sign in first.' });
const unavailable = (msg) => json(503, { error: msg });

// ---- admin auth (same HMAC as mail-loi.js / mail-send.js) ----
// Two caller paths, both fail closed:
//   (a) Dashboard UI: lm_auth cookie or Bearer vs GATE_SECRET /
//       DASHBOARD_PASSWORD (unchanged from mail-loi.js).
//   (b) Daily-run agent: Bearer vs CC_LOI_RUNNER_SECRET — a scoped
//       runner secret (Netlify env only, never in code). Troy creates the
//       value in Netlify AND saves the same value in the Secure Vault as
//       'Command Center LOI runner' so the daily-loi-email run can use
//       it. The runner secret is NOT the dashboard password and cannot
//       sign a browser session; it only authorizes this function's
//       status/send endpoints. The Mailgun webhook is signature-gated
//       separately and accepts neither bearer.
function getCookie(header, name) {
  if (!header) return null;
  for (const part of header.split(';')) {
    const [k, ...rest] = part.trim().split('=');
    if (k === name) return rest.join('=');
  }
  return null;
}
function cookieValid(event, secret) {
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
function bearerValid(event, secret) {
  const headers = event.headers || {};
  const auth = headers.authorization || headers.Authorization || '';
  const m = /^Bearer\s+(.+)$/.exec(auth);
  if (!m) return false;
  const a = Buffer.from(m[1], 'utf8');
  const b = Buffer.from(secret, 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
function isAdmin(event) {
  const secret = process.env.GATE_SECRET || process.env.DASHBOARD_PASSWORD;
  if (secret && (cookieValid(event, secret) || bearerValid(event, secret))) return true;
  const runner = (process.env.CC_LOI_RUNNER_SECRET || '').trim();
  if (runner && bearerValid(event, runner)) return true;
  return false;
}

// ---- env ----
function readEnv() {
  const mode = (process.env.MAIL_MODE || 'test').toLowerCase().trim();
  const planCap = parseInt(String(process.env.MAILGUN_DAILY_CAP || ''), 10);
  return {
    mode: mode === 'live' ? 'live' : 'test',
    mailgunKey: process.env.MAILGUN_API_KEY || '',
    mailgunDomain: (process.env.MAILGUN_DOMAIN || '').trim() || tpl.SENDING_DOMAIN,
    mailgunBase: (process.env.MAILGUN_API_BASE || '').trim() || 'https://api.mailgun.net/v3',
    webhookKey: process.env.MAILGUN_WEBHOOK_SIGNING_KEY || '',
    // Free plan = 100/day. Raise only when the Mailgun plan actually
    // covers it (Basic $15/mo = 10,000/mo, no daily cap of its own).
    planDailyCap: Number.isFinite(planCap) && planCap > 0 ? planCap : 100,
    hlToken: process.env.HL_API_TOKEN || '',
    laoFieldId: (process.env.LOI_LAO_FIELD_ID || '').trim(),
  };
}

// ---- HTTP helpers (built-ins only; injectable for fixtures) ----
function postFormHttps(urlStr, { headers = {}, body = '' }) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const req = https.request(
      { method: 'POST', hostname: u.hostname, path: u.pathname + u.search,
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...headers } },
      (res) => {
        let text = '';
        res.on('data', (c) => { text += c; if (text.length > 1_000_000) req.destroy(new Error('Response too large')); });
        res.on('end', () => resolve({ status: res.statusCode, text }));
      },
    );
    req.on('error', reject);
    req.setTimeout(20000, () => req.destroy(new Error('Request timed out')));
    req.write(body);
    req.end();
  });
}
function getHttps(urlStr, { headers = {} }) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const req = https.request(
      { method: 'GET', hostname: u.hostname, path: u.pathname + u.search, headers },
      (res) => {
        let text = '';
        res.on('data', (c) => { text += c; if (text.length > 1_000_000) req.destroy(new Error('Response too large')); });
        res.on('end', () => resolve({ status: res.statusCode, text }));
      },
    );
    req.on('error', reject);
    req.setTimeout(20000, () => req.destroy(new Error('Request timed out')));
    req.end();
  });
}
function postJsonHttps(urlStr, { headers = {}, body = '' }) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const req = https.request(
      { method: 'POST', hostname: u.hostname, path: u.pathname + u.search,
        headers: { 'Content-Type': 'application/json', ...headers } },
      (res) => {
        let text = '';
        res.on('data', (c) => { text += c; if (text.length > 1_000_000) req.destroy(new Error('Response too large')); });
        res.on('end', () => resolve({ status: res.statusCode, text }));
      },
    );
    req.on('error', reject);
    req.setTimeout(20000, () => req.destroy(new Error('Request timed out')));
    req.write(body);
    req.end();
  });
}
function hlHeaders(token) {
  return {
    Authorization: 'Bearer ' + token,
    Version: HL_API_VERSION,
    'Content-Type': 'application/json',
    Accept: 'application/json',
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  };
}

// ---- pure core (exported for the fixture regression suite) ----
function cleanStr(v, max) {
  const s = String(v == null ? '' : v).trim();
  return s.length > max ? s.slice(0, max) : s;
}
function validEmail(e) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(e || '').trim());
}
function normEmail(e) {
  return String(e || '').trim().toLowerCase();
}
function normProperty(p) {
  return String(p || '').trim().toLowerCase().replace(/\s+/g, ' ');
}
function idempotencyKey({ toEmail, propertyAddress, touch, dateStr }) {
  return crypto.createHash('sha256')
    .update(`loi-email|${normEmail(toEmail)}|${normProperty(propertyAddress)}|${touch}|${dateStr}`)
    .digest('hex').slice(0, 32);
}
function suppressionKey(email) {
  return crypto.createHash('sha256').update(`supp|${normEmail(email)}`).digest('hex').slice(0, 32);
}
function contactOptedOut(contact) {
  if (!contact) return false;
  const tags = (contact.tags || []).map((t) => String(t).toLowerCase());
  if (tags.includes('dnc')) return true;
  if (contact.dnd === true) return true;
  const dnd = contact.dndSettings || {};
  for (const ch of ['sms', 'call', 'email']) {
    if (dnd[ch] && dnd[ch].status === 'active') return true;
  }
  if (dnd.all && dnd.all.status === 'active') return true;
  return false;
}
function crmFieldNumber(contact, fieldId, keyHints) {
  if (!contact || !Array.isArray(contact.customFields)) return null;
  let field = null;
  if (fieldId) field = contact.customFields.find((cf) => cf.id === fieldId);
  if (!field && keyHints && keyHints.length) {
    field = contact.customFields.find((cf) => {
      const key = String(cf.key || cf.name || '').toLowerCase();
      return keyHints.some((h) => key.includes(h));
    });
  }
  if (!field) return null;
  const raw = field.value !== undefined && field.value !== null && field.value !== ''
    ? field.value : field.fieldValue;
  if (raw === undefined || raw === null || raw === '') return null;
  const num = parseFloat(String(raw).replace(/[^0-9.\-]/g, ''));
  return Number.isFinite(num) ? num : null;
}
function verifyWebhookSignature({ timestamp, token, signature }, signingKey) {
  if (!signingKey || !timestamp || !token || !signature) return false;
  const expected = crypto.createHmac('sha256', signingKey)
    .update(`${timestamp}${token}`).digest('hex');
  const a = Buffer.from(String(signature), 'utf8');
  const b = Buffer.from(expected, 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// ---- Blobs log + suppression stores (connectLambda first, per Nov 19 rule) ----
function getLogStore(event) {
  if (!blobs) return null;
  try {
    const { connectLambda } = require('@netlify/blobs');
    if (typeof connectLambda === 'function') connectLambda(event);
  } catch (e) { /* local / test env: fall through to getStore */ }
  try {
    if (event) return blobs.getStore({ name: LOG_STORE, consistency: 'strong' });
    return blobs.getStore(LOG_STORE);
  } catch (e) {
    try { return blobs.getStore(LOG_STORE); } catch (e2) { return null; }
  }
}
async function listMonthSends(store, month) {
  if (!store) return [];
  // r13-B fail closed: a failed history read must never read as
  // "no sends" (that would bypass dedupe/cap and duplicate on retry).
  const res = await store.list({ prefix: `sends/${month}/` });
  const out = [];
  for (const b of res.blobs || []) {
    let entry = null;
    try { entry = await store.get(b.key, { type: 'json' }); }
    catch (e) { if (!isNotFoundError(e)) throw e; }
    if (entry) out.push(entry);
  }
  return out;
}
async function listLiveSends(store, month) {
  const all = await listMonthSends(store, month);
  return all.filter((e) => e.mode === 'live');
}
async function logSend(store, entry) {
  if (!store) return false;
  try {
    await store.setJSON(`sends/${entry.month}/${entry.idemKey}.json`, entry);
    return true;
  } catch (e) { return false; }
}
// ---- atomic reservation + cap claim (r13 Task B, concurrent batches) ----
// Two batches (possibly two Lambda instances) can both pass the
// in-memory claim, approval and a fresh-read "no existing entry"
// check at the same time; get-then-set then sends twice. The claim
// itself must be the atomic operation: Netlify Blobs setJSON with
// onlyIfNew creates the idempotency entry iff the key is absent and
// reports modified:false to every loser (verified against the
// installed @netlify/blobs 11.1.12: conditional writes are flagged
// blobs.atomic). Exactly one claim per send wins; losers never reach
// Mailgun. A store that does not report the conditional result
// (legacy test fakes) is verified by claimId read-back — production
// Blobs always returns the WriteResult.
async function reserveSend(store, entry) {
  const key = `sends/${entry.month}/${entry.idemKey}.json`;
  let r;
  try {
    r = await store.setJSON(key, entry, { onlyIfNew: true });
  } catch (e) { return 'unavailable'; }
  if (r && r.modified === false) return 'duplicate';
  if (r && r.modified === true) return 'claimed';
  try {
    const cur = await store.get(key, { type: 'json' });
    return cur && cur.claimId === entry.claimId ? 'claimed' : 'duplicate';
  } catch (e) { return 'unavailable'; }
}
async function releaseReservation(store, entry) {
  try {
    if (store && store.delete) await store.delete(`sends/${entry.month}/${entry.idemKey}.json`);
    return true;
  } catch (e) { return false; }
}
// Daily-cap slot, claimed atomically per live send: a per-day
// counter document mutated only by conditional writes (onlyIfNew to
// create, onlyIfMatch etag CAS to increment), so concurrent batches
// cannot both take the last slot. The counter is seeded from the
// logged live history on first use that day (pre-counter sends
// still count). Definite provider failure releases the slot;
// unknown outcome keeps it (the email may have sent). Contention
// exhaustion fails closed — nothing is emailed without a slot.
async function readCapDoc(store, key) {
  if (typeof store.getWithMetadata === 'function') {
    const r = await store.getWithMetadata(key, { type: 'json' });
    if (!r) return { doc: null, etag: '' };
    return { doc: r.data && typeof r.data === 'object' ? r.data : null, etag: String(r.etag || '') };
  }
  const doc = await store.get(key, { type: 'json' });
  return { doc: doc && typeof doc === 'object' ? doc : null, etag: '' };
}
async function claimCapSlot(store, { dateStr, effectiveCap, sentToday, idemKey, claimId }) {
  const key = `caps/${dateStr}.json`;
  for (let attempt = 0; attempt < 8; attempt++) {
    let meta;
    try { meta = await readCapDoc(store, key); } catch (e) { return 'unavailable'; }
    const doc = meta.doc;
    if (!doc) {
      if (sentToday >= effectiveCap) return 'cap';
      const init = { date: dateStr, count: sentToday + 1, claims: { [idemKey]: claimId }, updatedAt: Date.now() };
      let r;
      try { r = await store.setJSON(key, init, { onlyIfNew: true }); } catch (e) { return 'unavailable'; }
      if (r && r.modified === false) continue; // a concurrent batch created it — re-read
      if (r && r.modified === true) return 'claimed';
      try {
        const cur = await store.get(key, { type: 'json' });
        if (cur && cur.claims && cur.claims[idemKey] === claimId) return 'claimed';
        continue;
      } catch (e) { return 'unavailable'; }
    }
    const claims = doc.claims && typeof doc.claims === 'object' ? doc.claims : {};
    const count = Number.isFinite(Number(doc.count)) ? Number(doc.count) : Object.keys(claims).length;
    if (claims[idemKey] === claimId) return 'claimed';
    if (claims[idemKey]) {
      // Same send, earlier claim: reaching here means the earlier
      // idempotency reservation was released after a definite
      // not-sent, so the slot transfers without double-counting.
      // (A kept reservation duplicate-blocks before this point.)
      const next = { ...doc, count, claims: { ...claims, [idemKey]: claimId }, updatedAt: Date.now() };
      const w = await writeCapDoc(store, key, next, meta.etag);
      if (w === 'retry') continue;
      return w;
    }
    if (count >= effectiveCap) return 'cap';
    const next = { ...doc, count: count + 1, claims: { ...claims, [idemKey]: claimId }, updatedAt: Date.now() };
    const w = await writeCapDoc(store, key, next, meta.etag);
    if (w === 'retry') continue;
    return w;
  }
  return 'unavailable';
}
async function writeCapDoc(store, key, doc, etag) {
  let r;
  try {
    r = etag
      ? await store.setJSON(key, doc, { onlyIfMatch: etag })
      : await store.setJSON(key, doc);
  } catch (e) { return 'unavailable'; }
  if (r && r.modified === false) return 'retry';
  return 'claimed';
}
async function releaseCapSlot(store, { dateStr, idemKey, claimId }) {
  const key = `caps/${dateStr}.json`;
  for (let attempt = 0; attempt < 8; attempt++) {
    let meta;
    try { meta = await readCapDoc(store, key); } catch (e) { return false; }
    const doc = meta.doc;
    if (!doc || !doc.claims || doc.claims[idemKey] !== claimId) return true; // not ours / already released
    const claims = { ...doc.claims };
    delete claims[idemKey];
    const count = Math.max(0, (Number.isFinite(Number(doc.count)) ? Number(doc.count) : 1) - 1);
    const w = await writeCapDoc(store, key, { ...doc, count, claims, updatedAt: Date.now() }, meta.etag);
    if (w === 'retry') continue;
    return w === 'claimed';
  }
  return false;
}
// Expired/revoked approval never authorizes a send. evidenceComplete
// (cc-offer-loi) already enforces the 12h freshness cycle on
// checkedAt + provenance.checkedAt; this adds explicit revocation
// markers and any stamped expiresAt, and is re-run immediately
// before reservation so an approval that expires/revokes while a
// batch queues cannot send on the earlier verdict.
function approvalRevoked(ev) {
  if (!ev || typeof ev !== 'object') return false;
  if (ev.revoked === true || ev.approvalRevoked === true || ev.withdrawn === true) return true;
  if (String(ev.status || '').toLowerCase() === 'revoked') return true;
  const prov = ev.provenance || {};
  return prov.revoked === true || String(prov.status || '').toLowerCase() === 'revoked';
}
function approvalExpired(ev, nowMs) {
  if (!ev || typeof ev !== 'object') return false;
  const now = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
  for (const exp of [ev.expiresAt, ev.provenance && ev.provenance.expiresAt]) {
    if (exp != null && !(Number(exp) > now)) return true;
  }
  const freshness = require('./cc-evidence-freshness.js');
  return !freshness.approvalFresh(ev.checkedAt, now)
    || !freshness.approvalFresh(ev.provenance && ev.provenance.checkedAt, now);
}
function approvalAuthorizes(ev, expected, nowMs) {
  if (!ev || approvalRevoked(ev) || approvalExpired(ev, nowMs)) return false;
  const now = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
  return require('./cc-offer-loi.js').evidenceComplete(ev, { ...expected, nowMs: now });
}
function approvalBlockCode(ev, nowMs) {
  if (approvalRevoked(ev)) return 'approval_revoked';
  if (approvalExpired(ev, nowMs)) return 'approval_expired';
  return 'incomplete_evidence';
}
function isNotFoundError(e) {
  return /not found|no such key|404/i.test(String((e && e.message) || e || ''));
}
async function addSuppression(store, email, reason, source) {
  if (!store) return false;
  try {
    await store.setJSON(`suppressions/${suppressionKey(email)}.json`, {
      email: normEmail(email), reason, source,
      date: new Date().toISOString().slice(0, 10),
    });
    return true;
  } catch (e) { return false; }
}
async function isStoreSuppressed(store, email) {
  if (!store) return false;
  // Throws on store failure — caller fails closed, never mails blind.
  // A missing key (null / not-found) is simply not suppressed.
  try {
    const entry = await store.get(`suppressions/${suppressionKey(email)}.json`, { type: 'json' });
    return !!entry;
  } catch (e) {
    if (isNotFoundError(e)) return false;
    throw e;
  }
}
function isSeedSuppressed(email) {
  return SEED_SUPPRESSIONS.includes(normEmail(email));
}

// ---- HighLevel (CRM verification bridge — same as mail-loi.js) ----
async function hlGetContact(token, contactId, getImpl) {
  const url = `${HL_API_BASE}/contacts/${encodeURIComponent(contactId)}?locationId=${encodeURIComponent(HL_LOCATION_ID)}`;
  const res = await (getImpl || getHttps)(url, { headers: hlHeaders(token) });
  if (res.status === 404) return null;
  if (res.status < 200 || res.status >= 300) throw new Error(`HighLevel lookup failed (HTTP ${res.status}).`);
  let parsed = {};
  try { parsed = JSON.parse(res.text || '{}'); } catch (e) { parsed = {}; }
  return parsed.contact || parsed || null;
}
async function hlAddTags(token, contactId, tags, postImpl) {
  const url = `${HL_API_BASE}/contacts/${encodeURIComponent(contactId)}/tags`;
  const res = await (postImpl || postJsonHttps)(url, {
    headers: hlHeaders(token),
    body: JSON.stringify({ tags }),
  });
  if (res.status < 200 || res.status >= 300) throw new Error(`HighLevel tag failed (HTTP ${res.status}).`);
}

// ---- Mailgun ----
async function mailgunSend(env, { toEmail, ccEmail, subject, text, html, touch }, postImpl) {
  const params = new URLSearchParams();
  params.append('from', `${tpl.SENDER_NAME} <${tpl.SENDER_EMAIL}>`);
  params.append('to', toEmail);
  if (ccEmail) params.append('cc', ccEmail);
  params.append('subject', subject);
  params.append('text', text);
  params.append('html', html);
  params.append('o:tag', 'loi');
  params.append('o:tag', `touch-${touch}`);
  params.append('o:tracking', 'yes');
  const auth = Buffer.from(`api:${env.mailgunKey}`).toString('base64');
  const url = `${env.mailgunBase.replace(/\/$/, '')}/${env.mailgunDomain}/messages`;
  const res = await (postImpl || postFormHttps)(url, {
    headers: { Authorization: `Basic ${auth}` },
    body: params.toString(),
  });
  if (res.status < 200 || res.status >= 300) {
    let detail = '';
    try {
      const parsed = JSON.parse(res.text || '{}');
      detail = String(parsed.message || parsed.error || '').slice(0, 200);
    } catch (e) { /* fall through */ }
    const err = new Error(`Mailgun send failed (HTTP ${res.status})${detail ? `: ${detail}` : ''}.`);
    err.definite = true; // provider answered: not sent, retry is safe
    throw err;
  }
  let parsed = {};
  try { parsed = JSON.parse(res.text || '{}'); } catch (e) { parsed = {}; }
  return parsed;
}

// ---- one send (all gates; Mailgun call only in live mode) ----
async function processSend(env, store, req, ctx) {
  // req: { toEmail, ownerName, propertyAddress, offerAmount, repairs?,
  //   isLot?, touch, contactId?, letterDate?, suppressEmails?[] }
  // req.listingVerified / req.stampable are IGNORED (r13): only
  // server-derived stampable approved ARV evidence authorizes a send.
  const fail = (code, error) => ({ ok: false, code, error, toEmail: req.toEmail || '', propertyAddress: req.propertyAddress || '' });

  const toEmail = cleanStr(req.toEmail, 200);
  if (!validEmail(toEmail)) return fail('invalid_email', 'A valid recipient email address is required.');
  const ownerName = cleanStr(req.ownerName, 120);
  if (!ownerName) return fail('missing_owner', 'ownerName is required.');
  const propertyAddress = cleanStr(req.propertyAddress, 200);
  if (!propertyAddress) return fail('missing_property', 'propertyAddress is required.');
  const offerAmount = Math.round(Number(req.offerAmount));
  if (!Number.isFinite(offerAmount) || offerAmount <= 0) {
    return fail('unpriced', 'offerAmount must be a positive dollar figure — unpriced leads never get an LOI email.');
  }
  const touch = Math.max(1, Math.round(Number(req.touch) || 1));
  const ccEmail = validEmail(req.ccEmail) ? normEmail(req.ccEmail) : null;
  const dateStr = ctx.dateStr;

  // SUPPRESSION — seed list + Blobs store + per-request list. Any hit refuses.
  const extraSupp = Array.isArray(req.suppressEmails) ? req.suppressEmails : [];
  if (isSeedSuppressed(toEmail)) return fail('suppressed', 'This address is on the permanent suppression list (Nov 12 bounce / invalid) — never mailed.');
  if (extraSupp.some((e) => normEmail(e) === normEmail(toEmail))) return fail('suppressed', 'This address is on the caller-supplied suppression list — never mailed.');
  try {
    if (await isStoreSuppressed(store, toEmail)) return fail('suppressed', 'This address is suppressed (bounce / complaint / unsubscribe) — never mailed.');
  } catch (e) {
    return fail('suppression_unavailable', 'Suppression check failed. Nothing was emailed.');
  }

  // TOUCH ORDER / DEDUPE — live history only for touch order (test sends
  // never create history); the idempotency key is checked against EVERY
  // logged entry, test or live, so a test send can never double-send.
  const idemKeyEarly = idempotencyKey({ toEmail, propertyAddress, touch, dateStr });
  // Claim before approval/send: a duplicate later in the same batch
  // is refused even if this attempt fails approval or times out —
  // a batch can never retry its own failed item into a send.
  if (ctx.claimIdemKey) {
    if (!ctx.claimIdemKey(idemKeyEarly)) {
      return fail('duplicate_send', `This LOI email (${propertyAddress}, touch ${touch}) was already sent today — duplicate refused.`);
    }
  } else if (ctx.hasIdemKey && ctx.hasIdemKey(idemKeyEarly)) {
    return fail('duplicate_send', `This LOI email (${propertyAddress}, touch ${touch}) was already sent today — duplicate refused.`);
  }
  const maxTouch = ctx.maxTouchFor(normEmail(toEmail), normProperty(propertyAddress));
  if (touch <= maxTouch) {
    return fail('duplicate_send', `Touch ${touch} for ${propertyAddress} was already sent — duplicate refused. Next touch is ${maxTouch + 1}.`);
  }
  if (touch > maxTouch + 1) {
    return fail('touch_out_of_order', `Touch ${touch} for ${propertyAddress} skips touch ${maxTouch + 1} — follow-ups go in order.`);
  }

  // CRM VERIFICATION — when a contactId is given and the HL token is set.
  // The email carries the CRM's number or no number at all.
  let contactVerified = false;
  const contactId = cleanStr(req.contactId, 64) || null;
  if (contactId && env.hlToken) {
    let contact = null;
    try {
      contact = await (ctx.hlGetContact || hlGetContact)(env.hlToken, contactId, ctx.getImpl);
    } catch (e) {
      return fail('crm_unavailable', 'Could not load the CRM contact to verify this send. Nothing was emailed.');
    }
    if (!contact) return fail('contact_not_found', 'Contact not found in the CRM. Nothing was emailed.');
    if (contactOptedOut(contact)) {
      return fail('contact_opted_out', 'This contact is DND / opted out — never emailed (house rule).');
    }
    const crmLao = crmFieldNumber(contact, env.laoFieldId, ['lao']);
    if (crmLao !== null && Math.round(crmLao) !== offerAmount) {
      return fail('offer_mismatch', `Offer figure $${offerAmount.toLocaleString('en-US')} does not match the LAO on the CRM contact ($${Math.round(crmLao).toLocaleString('en-US')}). Refusing to email a number that is not on the lead.`);
    }
    contactVerified = true;
  }

  // WARMUP + PLAN CAP — enforced identically in test and live mode, so the
  // test run proves the cap holds.
  if (ctx.sentToday + ctx.sentThisCall >= ctx.effectiveCap) {
    return fail('daily_cap_reached', `Daily email cap reached (${ctx.effectiveCap}/day: warmup day ${ctx.warmupDay} cap ${ctx.warmupCap}, plan cap ${ctx.planDailyCap}). This send is refused, not queued.`);
  }

  // OFFER GATE — server-side stampable approved ARV evidence,
  // re-derived now; offer must equal the server LAO. Fail closed:
  // listed / SCREEN / listing-unverified / mismatch never send.
  // ctx.verifyOffer is injectable for tests (server code only — the
  // request body can never supply it).
  let pricingEvidence = null;
  {
    if (ctx.deadlineAt && Date.now() > ctx.deadlineAt) {
      return fail('batch_timeout', 'Batch deadline passed before approval. Nothing was emailed.');
    }
    const verify = ctx.verifyOffer
      || ((addr, amt, o) => require('./cc-offer-loi.js')
        .verifyOfferServer(addr, amt, o, { geminiHandler: ctx.geminiHandler }));
    let gate = null;
    let timedOut = false;
    try {
      const verifyPromise = Promise.resolve()
        .then(() => verify(propertyAddress, offerAmount,
          { repairs: req.repairs, isLot: req.isLot === true }));
      verifyPromise.catch(() => {}); // late failure after timeout is discarded
      const timeoutMs = Math.max(10, Number(ctx.verifyTimeoutMs) || 20000);
      let timer = null;
      const raced = await Promise.race([
        verifyPromise,
        new Promise((resolve) => {
          timer = setTimeout(() => resolve('__timeout__'), timeoutMs);
          if (timer.unref) timer.unref();
        }),
      ]);
      if (timer) clearTimeout(timer);
      if (raced === '__timeout__') timedOut = true;
      else gate = raced;
    } catch (e) { gate = null; }
    if (timedOut) {
      // Never send after a timeout: a late approval is discarded.
      return fail('approval_timeout',
        'Server approval timed out. Nothing was emailed; any late approval is discarded.');
    }
    if (ctx.deadlineAt && Date.now() > ctx.deadlineAt) {
      return fail('batch_timeout', 'Batch deadline passed during approval. Nothing was emailed.');
    }
    if (!gate || !gate.ok) {
      const code = (gate && gate.code) || 'comps_unavailable';
      return fail(code === 'listed' ? 'listed' : code,
        'No stampable approved ARV evidence for this property ('
        + code + ((gate && gate.reason) ? ': ' + gate.reason : '')
        + '). SCREEN/manual/import/stored numbers and client listing flags never authorize an LOI email. Nothing was emailed.');
    }
    // gate.ok alone is NOT approval: evidence must be complete and
    // match this offer/address/lot/repairs exactly.
    const ev = gate.evidence || null;
    const evidenceComplete = approvalAuthorizes(ev, {
      address: propertyAddress, offerAmount, isLot: req.isLot === true,
      repairs: req.repairs != null ? req.repairs : undefined,
    }, ctx.nowMs ? ctx.nowMs() : undefined);
    if (!evidenceComplete) {
      return fail(approvalBlockCode(ev, ctx.nowMs ? ctx.nowMs() : undefined),
        'Server approval evidence was incomplete, expired, revoked or mismatched. Nothing was emailed.');
    }
    pricingEvidence = ev;
  }

  // RENDER — throws on a missing variable; a broken render never sends.
  let rendered;
  try {
    rendered = tpl.renderLoiEmail({
      ownerName,
      propertyAddress,
      offerAmount,
      letterDate: cleanStr(req.letterDate, 40) || new Date(`${dateStr}T12:00:00Z`).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' }),
    });
  } catch (e) {
    return fail('render_failed', e.message);
  }

  const idemKey = idemKeyEarly;
  if (ctx.deadlineAt && Date.now() > ctx.deadlineAt) {
    return fail('batch_timeout', 'Batch deadline passed before send. Nothing was emailed.');
  }
  if (env.mode === 'live' && !env.mailgunKey) {
    return fail('mailgun_key_missing', 'MAILGUN_API_KEY is not set in Netlify. Live sends need Troy to paste the key (site leadmachineapp.com, Production) — see the audit. Nothing was emailed.');
  }
  if (env.mode === 'live' && !store) {
    return fail('store_unavailable', 'Send log store unavailable — live send refused (duplicate protection). Nothing was emailed.');
  }
  // Re-verify approval at send initiation: an approval that expired
  // or was revoked after the gate verdict (batch queueing, slow
  // render) cannot authorize this send.
  if (!approvalAuthorizes(pricingEvidence, {
    address: propertyAddress, offerAmount, isLot: req.isLot === true,
    repairs: req.repairs != null ? req.repairs : undefined,
  }, ctx.nowMs ? ctx.nowMs() : undefined)) {
    return fail(approvalBlockCode(pricingEvidence, ctx.nowMs ? ctx.nowMs() : undefined),
      'Server approval expired or was revoked before send. Nothing was emailed; re-derive approval.');
  }
  const entry = {
    kind: 'loi-email', idemKey, mailgunId: null,
    claimId: crypto.randomBytes(16).toString('hex'), claimedAt: Date.now(),
    toEmail: normEmail(toEmail), ccEmail, ownerName, propertyAddress, offerAmount, touch,
    contactId: contactId || '', contactVerified,
    pricingEvidence,
    pricingProvenance: pricingEvidence ? pricingEvidence.provenance : null,
    subject: rendered.subject,
    date: dateStr, month: ctx.month, mode: env.mode,
    testOnly: env.mode !== 'live',
    status: env.mode === 'live' ? 'send-pending' : 'test-rendered',
  };
  // Reservation BEFORE Mailgun (r13-B + Task B): the idempotency
  // entry is claimed atomically (onlyIfNew), so concurrent batches
  // produce exactly one claim per send and a timeout/crash/retry
  // after this point can never duplicate the send.
  if (store) {
    const claim = await reserveSend(store, entry);
    if (claim === 'duplicate') {
      return fail('duplicate_send', `This LOI email (${propertyAddress}, touch ${touch}) was already sent or is in flight — duplicate refused.`);
    }
    if (claim !== 'claimed') {
      return fail('store_unavailable', 'Send log reservation failed. Nothing was emailed.');
    }
    // Live daily-cap slot, claimed atomically after the reservation:
    // concurrent batches cannot both take the last slot. Losing the
    // cap race releases the reservation (nothing was emailed, a
    // later-day retry is a fresh claim).
    if (env.mode === 'live') {
      const slot = await claimCapSlot(store, {
        dateStr, effectiveCap: ctx.effectiveCap, sentToday: ctx.sentToday,
        idemKey, claimId: entry.claimId,
      });
      if (slot !== 'claimed') {
        await releaseReservation(store, entry);
        if (ctx.releaseIdemKey) ctx.releaseIdemKey(idemKey);
        if (slot === 'cap') {
          return fail('daily_cap_reached', `Daily email cap reached (${ctx.effectiveCap}/day: warmup day ${ctx.warmupDay} cap ${ctx.warmupCap}, plan cap ${ctx.planDailyCap}). This send is refused, not queued.`);
        }
        return fail('store_unavailable', 'Daily cap claim failed. Nothing was emailed.');
      }
    }
  }
  if (ctx.noteIdemKey) ctx.noteIdemKey(idemKey);

  let mailgunId = null;
  if (env.mode === 'live') {
    try {
      const created = await mailgunSend(env, {
        toEmail, ccEmail, subject: rendered.subject, text: rendered.text, html: rendered.html, touch,
      }, ctx.postImpl);
      mailgunId = created.id || null;
    } catch (e) {
      if (e && e.definite) {
        // Provider answered not-sent: release reservation + cap slot,
        // retry safe. A failed release stays conservative (retry
        // reads duplicate / slot stays counted), never a resend.
        await releaseReservation(store, entry);
        if (store) await releaseCapSlot(store, { dateStr, idemKey, claimId: entry.claimId });
        if (ctx.releaseIdemKey) ctx.releaseIdemKey(idemKey);
        return fail('mailgun_failed', e.message);
      }
      // Timeout/network: outcome unknown — keep the reservation so a
      // retry can never duplicate a possibly-delivered email.
      entry.status = 'send-unknown';
      await logSend(store, entry);
      ctx.sentThisCall += 1;
      return fail('mailgun_unknown',
        'Mailgun outcome unknown (timeout/network). Reservation kept — retry will read duplicate, never re-send. ' + e.message);
    }
  }

  entry.mailgunId = mailgunId;
  entry.status = env.mode === 'live' ? 'sent' : 'test-rendered';
  const logged = store ? await logSend(store, entry) : true;
  ctx.sentThisCall += 1;
  if (!logged) entry.logWarning = 'final log write failed; reservation retained for duplicate protection';

  // Tag the CRM contact so the HL side can see the send (best-effort only;
  // a tag failure never fails the send).
  if (contactId && env.hlToken && env.mode === 'live') {
    try {
      await (ctx.hlAddTags || hlAddTags)(env.hlToken, contactId,
        ['emailed', 'email-loi', `emailed-${dateStr}`], ctx.postImpl);
    } catch (e) { /* tag failures never fail the send */ }
  }

  return { ok: true, testMode: env.mode !== 'live', ...entry };
}

// ---- webhook (Mailgun events -> suppression store) ----
async function handleWebhook(env, store, body, deps) {
  if (!env.webhookKey) {
    return json(503, { error: 'MAILGUN_WEBHOOK_SIGNING_KEY is not set — webhook posts are rejected until Troy sets it in Netlify.' });
  }
  // Classic form post OR JSON event-data — both carry {timestamp, token, signature}.
  let sig = null;
  let event = null;
  let recipient = null;
  try {
    const parsed = JSON.parse(body || '{}');
    if (parsed.signature && parsed['event-data']) {
      sig = parsed.signature;
      event = parsed['event-data'].event;
      recipient = parsed['event-data'].recipient;
    }
  } catch (e) { /* not JSON — try form fields below */ }
  if (!sig) {
    const params = new URLSearchParams(body || '');
    sig = {
      timestamp: params.get('timestamp'),
      token: params.get('token'),
      signature: params.get('signature'),
    };
    event = params.get('event');
    recipient = params.get('recipient');
  }
  if (!verifyWebhookSignature(sig || {}, env.webhookKey)) {
    return json(401, { error: 'Bad webhook signature — rejected.' });
  }
  if (!recipient || !validEmail(recipient)) return bad('Webhook event has no valid recipient.');
  const ev = String(event || '').toLowerCase();
  if (ev === 'bounced' || ev === 'complained' || ev === 'unsubscribed') {
    await addSuppression(store, recipient, ev, 'mailgun-webhook');
    return ok({ suppressed: true, event: ev, recipient: normEmail(recipient) });
  }
  if (ev === 'delivered' || ev === 'opened' || ev === 'clicked') {
    return ok({ recorded: true, event: ev, recipient: normEmail(recipient) });
  }
  return ok({ ignored: true, event: ev });
}

// ---- handler ----
async function handle(event, deps = {}) {
  const env = deps.env || readEnv();
  if (event.httpMethod === 'OPTIONS') return { statusCode: 204, headers: JSON_HEADERS, body: '' };

  const qs = event.queryStringParameters || {};
  const now = deps.now ? deps.now() : new Date();
  const month = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
  const dateStr = now.toISOString().slice(0, 10);
  const store = deps.store !== undefined ? deps.store : getLogStore(event);

  // Webhook: signature-gated, no admin auth (Mailgun cannot sign in).
  if (event.httpMethod === 'POST' && qs.action === 'webhook') {
    return handleWebhook(env, store, event.body || '', deps);
  }

  if (!isAdmin(event)) return unauth();

  // Live send history drives the warmup day + caps (test sends never count).
  let allMonthSends;
  try {
    allMonthSends = await listMonthSends(store, month);
  } catch (e) {
    return unavailable('Send log unavailable — dedupe/cap cannot be verified. Nothing was emailed.');
  }
  const liveSends = allMonthSends.filter((s) => s.mode === 'live');
  // Warmup counts send DAYS across all months in the log is overkill for
  // one month of history — count distinct live-send dates in this month's
  // log plus any prior-month days the caller seeds via deps.priorSendDays.
  // Today counts as a send day only once it already has a live send.
  const sendDates = new Set(liveSends.map((s) => s.date));
  const priorDays = Number.isFinite(deps.priorSendDays) ? deps.priorSendDays : 0;
  const warmupDay = sendDates.size + priorDays + (sendDates.has(dateStr) ? 0 : 1);
  const warmupCap = tpl.warmupCapForDay(warmupDay);
  const effectiveCap = Math.min(warmupCap, env.planDailyCap);
  const sentToday = liveSends.filter((s) => s.date === dateStr).length;

  if (event.httpMethod === 'GET' && qs.action === 'status') {
    return ok({
      kind: 'loi-email', mode: env.mode,
      mailgunConnected: env.mode === 'live' ? !!env.mailgunKey : false,
      mailgunKeySet: !!env.mailgunKey,
      domain: env.mailgunDomain,
      warmupDay, warmupCap, planDailyCap: env.planDailyCap, effectiveCap,
      sentToday, remainingToday: Math.max(0, effectiveCap - sentToday),
      sentThisMonth: liveSends.length, month,
      suppressionsSeeded: SEED_SUPPRESSIONS.length,
      sender: `${tpl.SENDER_NAME} <${tpl.SENDER_EMAIL}>`,
    });
  }
  if (event.httpMethod !== 'POST') return bad('Method not allowed.');

  let body = {};
  try { body = JSON.parse(event.body || '{}'); } catch (e) { return bad('Invalid JSON body.'); }
  if (body.confirm !== true) return bad('confirm:true is required — the send gate. Nothing was emailed.');

  const sends = Array.isArray(body.sends) ? body.sends
    : (body.action === 'send-batch' ? [] : [body]);
  if (!sends.length) return bad('No sends in this request.');
  if (sends.length > effectiveCap) {
    return json(402, {
      error: `Batch of ${sends.length} exceeds today's effective cap (${effectiveCap}). Split it across days.`,
      code: 'batch_over_cap', warmupDay, warmupCap, effectiveCap,
    });
  }

  const seenIdem = new Set(allMonthSends.map((s) => s.idemKey));
  const batchTimeoutMs = Math.max(10, Number(deps.batchTimeoutMs)
    || Number(process.env.EMAIL_LOI_BATCH_TIMEOUT_MS) || 55000);
  const ctx = {
    dateStr, month, warmupDay, warmupCap, planDailyCap: env.planDailyCap,
    effectiveCap, sentToday, sentThisCall: 0,
    deadlineAt: Date.now() + batchTimeoutMs,
    verifyTimeoutMs: Math.max(10, Number(deps.verifyTimeoutMs) || 20000),
    getImpl: deps.getImpl, postImpl: deps.postImpl,
    hlGetContact: deps.hlGetContact, hlAddTags: deps.hlAddTags,
    verifyOffer: deps.verifyOffer, geminiHandler: deps.geminiHandler,
    nowMs: typeof deps.nowMs === 'function' ? deps.nowMs : null,
    hasIdemKey: (key) => seenIdem.has(key),
    claimIdemKey: (key) => {
      if (seenIdem.has(key)) return false;
      seenIdem.add(key);
      return true;
    },
    releaseIdemKey: (key) => seenIdem.delete(key),
    noteIdemKey: (key) => seenIdem.add(key),
    maxTouchFor: (email, property) => {
      let max = 0;
      for (const s of liveSends) {
        if (normEmail(s.toEmail) === email && normProperty(s.propertyAddress) === property) {
          max = Math.max(max, Number(s.touch) || 1);
        }
      }
      // Test entries logged this call do not create touch history.
      return max;
    },
  };
  const suppressEmails = Array.isArray(body.suppressEmails) ? body.suppressEmails : [];

  const results = [];
  let notAttempted = 0;
  for (let i = 0; i < sends.length; i++) {
    const s = sends[i];
    // Batch deadline: never START a send after it. Remaining items
    // are reported not_attempted (partial batch), never silently
    // dropped and never sent late.
    if (Date.now() > ctx.deadlineAt) {
      for (let j = i; j < sends.length; j++) {
        notAttempted++;
        results.push({ ok: false, code: 'not_attempted',
          error: 'Batch deadline passed before this send was attempted. Nothing was emailed for this item.',
          toEmail: sends[j].toEmail || '', propertyAddress: sends[j].propertyAddress || '' });
      }
      break;
    }
    const res = await processSend(env, store, { ...s, suppressEmails }, ctx);
    results.push(res);
  }

  const sent = results.filter((r) => r.ok);
  const blocked = results.filter((r) => !r.ok);
  // Unknown-outcome sends may have delivered: they count toward
  // sendsToday/cap, are reported separately from clean blocks, and
  // are never blindly resent (reservation kept). sendsRequested
  // always equals sent + blocked (notAttempted is a blocked subset).
  const unknown = blocked.filter((r) => r.code === 'mailgun_unknown');
  return ok({
    mode: env.mode, testMode: env.mode !== 'live',
    lane: body.lane || null,
    warmupDay, warmupCap, planDailyCap: env.planDailyCap, effectiveCap,
    sendsRequested: sends.length,
    partial: blocked.length > 0 && sent.length > 0,
    notAttempted,
    unknown: unknown.length,
    sendsToday: sentToday + sent.length + unknown.length,
    sent: sent.map((r) => ({ toEmail: r.toEmail, propertyAddress: r.propertyAddress, offerAmount: r.offerAmount, touch: r.touch, mailgunId: r.mailgunId || null, testOnly: r.testOnly, contactVerified: r.contactVerified })),
    blocked: blocked.map((r) => ({ toEmail: r.toEmail, propertyAddress: r.propertyAddress, code: r.code, error: r.error })),
    summary: {
      sends: sent.length, blocked: blocked.length,
      unknown: unknown.length, notAttempted,
      note: (env.mode === 'live'
        ? `${sent.length} LOI email(s) sent via Mailgun from ${tpl.SENDER_EMAIL}.`
        : `TEST MODE — ${sent.length} LOI email(s) rendered and validated, nothing sent via Mailgun.`)
        + (unknown.length ? ` ${unknown.length} send(s) outcome UNKNOWN — reservation kept, do not resend; verify with Mailgun.` : '')
        + (notAttempted ? ` ${notAttempted} send(s) not attempted (batch deadline).` : ''),
    },
  });
}

exports.handler = async (event) => {
  try {
    return await handle(event, {});
  } catch (e) {
    return json(500, { error: 'Unexpected error — nothing was emailed.' });
  }
};
exports._test = {
  handle, readEnv, validEmail, normEmail, normProperty, idempotencyKey,
  suppressionKey, contactOptedOut, crmFieldNumber, verifyWebhookSignature,
  SEED_SUPPRESSIONS, processSend, mailgunSend,
  reserveSend, claimCapSlot, releaseCapSlot, approvalAuthorizes, approvalRevoked, approvalExpired,
};
