// netlify/functions/cc-alabama-contracts.js — CC-native Alabama contract
// prepare / attorney hold / send (Dec 3, 2026).
//
// The Command Center's existing contract send (esign.js) only works
// through HighLevel document templates. Alabama is a brand-new market
// with NOTHING in HighLevel (Troy, Dec 3, ~3:04 PM), so Alabama gets
// its own path here: templates live in alabama-contracts.js (verbatim
// — Troy's locked language), tokens merge from the CC enrollment
// record (cc-enrollments), the filled document is prepared in the CC,
// held for the Alabama closing attorney, and sent by email via
// Mailgun (the CC's existing mail path, same as the LOI send — no new
// vendor, no per-send fee beyond Mailgun's free tier).
//
// Flow (same shape as the HL sheet, CC-native at every step):
//   prepare  — validate + merge + legal verify (purchase) / 3-day
//              check (notice) + store the filled document + envelope.
//              Sends NOTHING. This is the safe dry-run.
//   attorney — record the closing attorney's sign-off (approved /
//              rejected + name + note). A locked deal stays on hold
//              until an approval lands — the send stays blocked.
//   send     — legal gate + attorney gate + 3-day re-check + DND
//              read, then the CC-native signing link (sign.html) by
//              SMS to the seller's cell AND email — every market,
//              Alabama included (Troy, Dec 8, 2026 ~5:45 PM).
//              TEST envelopes (TEST markers + Troy/Paula/Halima
//              recipient only) bypass the attorney gate; real sends
//              never do.
//
// HARD RULES (do not weaken them):
//  1. No HighLevel anywhere in this path: no HL API call, no HL
//     template id, no HL custom-field id, no HL sign-in. The only
//     HighLevel-adjacent strings in this file are in comments
//     explaining the exclusion.
//  2. Legal-description hard lock (Nov 17; Dec 3, ~3:45 PM Troy:
//     BOTH parcel ID and full legal description render): the
//     purchase agreement never sends unless the parcel ID AND the
//     full legal text were PROVEN rendered in the prepared document
//     (alabama-contracts.js verifyLegalRenderedCcNative —
//     renderedVia 'apn-plus-legal', see its header).
//  3. Ala. Code § 8-42-2: the notice send never goes out unless the
//     assignment effective date is at least 3 business days after
//     the notice date — checked at prepare AND re-checked at send.
//  4. Attorney hold: no send without a recorded attorney approval.
//  5. No send without Troy's explicit confirm tap in the sheet.
//  6. Blobs rule (Nov 11 mail lesson): connectLambda(event) BEFORE
//     getStore(), or getStore() throws in production. Sends fail
//     CLOSED when the log cannot be opened (an untracked, uncapped
//     send must never happen).
//  7. Credential values are NEVER logged or returned.
//  8. This is not legal advice.
'use strict';

const crypto = require('crypto');
const https = require('https');
const al = require('./alabama-contracts');
const contractFields = require('./contract-fields');
const ccDnd = require('./cc-dnd');
const telnyxLib = require('./telnyx-lib');
const libClient = require('./lib-client');
const loiTpl = require('./cc-email-loi-template');
const contractSign = require('./cc-contract-sign');

let blobs = null;
try { blobs = require('@netlify/blobs'); } catch (e) { blobs = null; }

const COOKIE_NAME = 'lm_auth';
const STORE_NAME = 'alabama-contracts';
const ENROLL_STORE = 'cc-enrollments';
const CONV_STORE = 'cc-conversations';
const SENDER_NAME = loiTpl.SENDER_NAME;
const SENDER_EMAIL = loiTpl.SENDER_EMAIL;
const JSON_HEADERS = {
  'Content-Type': 'application/json',
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  'Cache-Control': 'no-store',
};
function json(status, obj) { return { statusCode: status, headers: JSON_HEADERS, body: JSON.stringify(obj) }; }
const ok = (obj) => json(200, obj);
const bad = (msg, extra) => json(400, Object.assign({ error: msg }, extra || {}));
const unauth = () => json(401, { error: 'Not signed in — open the dashboard and sign in first.' });
const unavailable = (msg) => json(503, { error: msg });

// ---- admin auth (same HMAC as esign.js / cc-enroll-api.js) ----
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
  if (!secret) return false;
  return cookieValid(event, secret) || bearerValid(event, secret);
}

// ---- stores (connectLambda BEFORE getStore — Nov 11 mail lesson) ----
function getStore(event, name) {
  if (!blobs) return null;
  try {
    if (typeof blobs.connectLambda === 'function' && event) blobs.connectLambda(event);
  } catch (e) { /* best-effort; getStore may still work with ambient context */ }
  return blobs.getStore(name);
}
function envelopeKey(id) { return `envelope-${id}.json`; }
async function readEnvelope(store, id) {
  try {
    const raw = await store.get(envelopeKey(id), { type: 'text' });
    return raw ? JSON.parse(raw) : null;
  } catch (e) { return null; }
}
async function writeEnvelope(store, env) {
  env.updatedAt = new Date().toISOString();
  await store.set(envelopeKey(env.id), JSON.stringify(env));
}
async function scanEnvelopes(store) {
  const out = [];
  try {
    const keys = await store.list({ prefix: 'envelope-' });
    for (const k of (keys && keys.blobs ? keys.blobs : keys || [])) {
      const key = typeof k === 'string' ? k : k.key;
      if (!key) continue;
      const raw = await store.get(key, { type: 'text' });
      if (!raw) continue;
      try { out.push(JSON.parse(raw)); } catch (e) { /* skip unreadable */ }
    }
  } catch (e) { /* scan failure -> empty; duplicate guard degrades to no match */ }
  return out;
}
function newEnvelopeId() {
  return `al_${Date.now().toString(36)}_${crypto.randomBytes(6).toString('hex')}`;
}
async function loadJson(store, key) {
  if (!store) return null;
  try {
    const v = await store.get(key, { type: 'json' });
    return v && typeof v === 'object' ? v : null;
  } catch (e) { return null; }
}

// ---- Mailgun (same transport as the LOI send, own tags) ----
function readEnv() {
  return {
    mailgunKey: process.env.MAILGUN_API_KEY || '',
    mailgunDomain: (process.env.MAILGUN_DOMAIN || '').trim() || loiTpl.SENDING_DOMAIN,
    mailgunBase: (process.env.MAILGUN_API_BASE || '').trim() || 'https://api.mailgun.net/v3',
  };
}
function postFormHttps(urlStr, { headers, body }) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const req = https.request(
      { method: 'POST', hostname: u.hostname, path: u.pathname + u.search, headers },
      (res) => {
        let text = '';
        res.on('data', (c) => { text += c; if (text.length > 1_000_000) req.destroy(new Error('Response too large')); });
        res.on('end', () => resolve({ status: res.statusCode, text }));
      },
    );
    req.on('error', reject);
    req.setTimeout(20000, () => req.destroy(new Error('Request timed out')));
    if (body) req.write(body);
    req.end();
  });
}
function escHtml(s) {
  return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
async function mailgunSend(env, { toEmail, ccEmail, subject, text, html, tag }, postImpl) {
  const params = new URLSearchParams();
  params.append('from', `${SENDER_NAME} <${SENDER_EMAIL}>`);
  params.append('to', toEmail);
  if (ccEmail) params.append('cc', ccEmail);
  params.append('subject', subject);
  params.append('text', text);
  params.append('html', html);
  params.append('o:tag', 'alabama-contract');
  if (tag) params.append('o:tag', tag);
  params.append('o:tracking', 'yes');
  const auth = Buffer.from(`api:${env.mailgunKey}`).toString('base64');
  const url = `${env.mailgunBase.replace(/\/$/, '')}/${env.mailgunDomain}/messages`;
  const res = await (postImpl || postFormHttps)(url, {
    headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: params.toString(),
  });
  if (res.status < 200 || res.status >= 300) {
    let detail = '';
    try { const parsed = JSON.parse(res.text || '{}'); detail = String(parsed.message || parsed.error || '').slice(0, 200); } catch (e) { /* fall through */ }
    throw new Error(`Mailgun send failed (HTTP ${res.status})${detail ? `: ${detail}` : ''}.`);
  }
  let parsed = {};
  try { parsed = JSON.parse(res.text || '{}'); } catch (e) { parsed = {}; }
  return parsed;
}

// ---- prepare ----
// Validates, merges, verifies, stores the filled document + envelope.
// Sends NOTHING. Typed values persist to the CC enrollment record
// first (fail closed on a write failure), mirroring esign prepare's
// write-first rule — the record is the source of truth, never the
// sheet's memory.
async function doPrepare(body, ctx) {
  const phone = String(body.phone || '').trim();
  const templateKey = String(body.templateKey || '').trim();
  const tpl = al.templateForKey(templateKey);
  if (!phone) return bad('A phone number for the lead is required.');
  if (!tpl) return bad('Unknown Alabama template: ' + templateKey + '.');
  if (!ctx.enrollStore) return unavailable('Enrollment store is unavailable — cannot prepare without the Command Center record.');
  const key = telnyxLib.phoneKey(phone);
  const rec = await loadJson(ctx.enrollStore, key);
  if (!rec) return json(404, { error: 'No Command Center enrollment record for this phone.' });
  if (!al.isAlabamaState(rec.state)) {
    return bad('This lead is not an Alabama deal (property state ' + (rec.state || '—') + ') — Alabama contracts are for AL property only.');
  }
  const contractDate = String(body.contractDate || '').trim() || ctx.todayStr;
  const norm = contractFields.normalizeContractFields(body.contractFields || {});
  if (norm.errors.length) return bad('Contract fields are not valid: ' + norm.errors.join('; '));
  const normFill = al.normalizeFillins(templateKey, body.fillins || {});
  if (normFill.errors.length) return bad('Fill-in fields are not valid: ' + normFill.errors.join('; '));
  // Persist typed values to the CC record first.
  const writes = {};
  const cfMap = { contractPrice: 'contractPrice', emd: 'emd', apn: 'apn', legal: 'legalDescription', county: 'county', closingDate: 'closingDate' };
  for (const [k, rf] of Object.entries(cfMap)) {
    if (norm.fields[k] !== '') writes[rf] = norm.fields[k];
  }
  for (const f of al.fillinFields(templateKey)) {
    const v = normFill.fillins[f.key];
    if (v !== '' && f.recordField) writes[f.recordField] = v;
  }
  const updated = Object.assign({}, rec);
  for (const [k, v] of Object.entries(writes)) updated[k] = v;
  updated.updatedAt = Date.now();
  try {
    await ctx.enrollStore.set(key, JSON.stringify(updated), { contentType: 'application/json' });
  } catch (e) {
    return unavailable('Could not save the contract fields to the Command Center record: ' + (e.message || 'unknown error'));
  }
  // Required check + merge against the updated record.
  const input = { record: updated, contractFields: norm.fields, fillins: normFill.fillins, contractDate };
  const missing = al.requiredMissing(templateKey, input);
  if (missing.length) return bad('Contract is not ready to prepare.', { missing });
  const merged = al.mergeTemplate(templateKey, input);
  if (!merged.ok) return bad('Contract is not ready to prepare.', { missing: merged.missing });
  // Legal verification (purchase only) — the Nov 17 hard lock.
  let legalVerified = 'not-applicable';
  let legalRenderedVia = 'none';
  if (templateKey === 'purchase') {
    const legalCheck = al.verifyLegalRenderedCcNative(merged.text, norm.fields.legal, norm.fields.apn);
    legalVerified = legalCheck.mode;
    legalRenderedVia = legalCheck.renderedVia;
    if (!legalCheck.verified) return bad('Legal description could not be proven in the prepared document: ' + legalCheck.detail);
  }
  // 3-business-day check (notice only).
  let notice = null;
  if (templateKey === 'notice') {
    const chk = al.checkNoticeDates(normFill.fillins.noticeDate, normFill.fillins.effectiveDate);
    if (!chk.ok) return bad(chk.error, { code: 'three_day_rule', businessDays: chk.businessDays });
    notice = {
      noticeDate: normFill.fillins.noticeDate,
      effectiveDate: normFill.fillins.effectiveDate,
      businessDays: chk.businessDays,
      deliveryMethod: normFill.fillins.deliveryMethod,
    };
  }
  // Duplicate guard: same seller + template + price within 24h.
  const dupKey = templateKey === 'purchase'
    ? String(norm.fields.contractPrice || '')
    : templateKey === 'assignment'
      ? String(normFill.fillins.assignmentFee || '')
      : String(normFill.fillins.noticeDate || '') + '/' + String(normFill.fillins.effectiveDate || '');
  const all = await scanEnvelopes(ctx.store);
  const existing = all.find((e) => e && e.phone === key && e.templateKey === templateKey
    && String(e.dupKey || '') === dupKey
    && (Date.now() - new Date(e.createdAt).getTime()) < 24 * 60 * 60 * 1000) || null;
  if (existing && !body.forceNew) {
    return json(409, {
      error: 'An Alabama ' + tpl.name + ' for this seller was already prepared in the last 24 hours.',
      code: 'duplicate_envelope', envelopeId: existing.id, envelope: existing,
    });
  }
  const contract = templateKey === 'purchase'
    ? {
        price: norm.fields.contractPrice, emd: norm.fields.emd, apn: norm.fields.apn,
        legal: contractFields.buildLegalDescription(norm.fields.apn, norm.fields.legal),
        county: norm.fields.county, closingDate: norm.fields.closingDate || al.tokenMapFor(updated, norm.fields, contractDate)['opportunity.closing_date'],
        contractDate,
      }
    : templateKey === 'assignment'
      ? { assigneeName: normFill.fillins.assigneeName, assignmentFee: normFill.fillins.assignmentFee, assigneeEmd: '2000', closingDate: normFill.fillins.closingDate, parcelId: normFill.fillins.parcelId, assignmentDate: normFill.fillins.assignmentDate }
      : { assigneeName: normFill.fillins.assigneeName, noticeDate: normFill.fillins.noticeDate, effectiveDate: normFill.fillins.effectiveDate, closingDate: normFill.fillins.closingDate };
  const env = al.buildEnvelope({
    id: newEnvelopeId(),
    templateKey,
    templateName: tpl.name,
    phone: key,
    sellerName: updated.name || '',
    sellerEmail: updated.email || '',
    propertyAddress: updated.address1 || '',
    contract,
    fillins: normFill.fillins,
    renderedText: merged.text,
    legalVerified,
    legalRenderedVia,
    notice,
  });
  env.dupKey = dupKey;
  env.sellerPhone = updated.phone || '';
  al.appendEvent(env, 'attorney-hold', 'Locked Alabama deal — on hold for the Alabama closing attorney sign-off before anything goes out.');
  await writeEnvelope(ctx.store, env);
  return ok({ envelope: env });
}

// ---- attorney sign-off (the hold/flag step, never a send) ----
async function doAttorney(body, ctx) {
  const env = await readEnvelope(ctx.store, String(body.envelopeId || ''));
  if (!env) return json(404, { error: 'No prepared Alabama envelope with that id.' });
  const decision = String(body.decision || '').trim().toLowerCase();
  if (decision !== 'approved' && decision !== 'rejected') return bad("decision must be 'approved' or 'rejected'.");
  env.attorney = {
    status: decision,
    at: new Date().toISOString(),
    attorneyName: String(body.attorneyName || '').trim().slice(0, 200),
    note: String(body.note || '').trim().slice(0, 500),
    recordedBy: 'Troy',
  };
  al.appendEvent(env, decision === 'approved' ? 'attorney-approved' : 'attorney-rejected',
    (decision === 'approved' ? 'Closing attorney signed off' : 'Closing attorney rejected the deal')
    + (env.attorney.attorneyName ? ' — ' + env.attorney.attorneyName : '')
    + (env.attorney.note ? ': ' + env.attorney.note : ''));
  await writeEnvelope(ctx.store, env);
  return ok({ envelope: env });
}

// ---- send (CC-native signing link by SMS + email, after gates) ----
// TEST detection is hard-locked in cc-contract-sign (TEST markers +
// Troy/Paula/Halima recipient allowlist). Only a TEST envelope may
// bypass the attorney sign-off; a real Alabama send still requires
// the recorded closing-attorney approval.
function isTestEnvelope(env) {
  const fillins = env.fillins || {};
  const recipientEmail = env.templateKey === 'assignment' ? (fillins.assigneeEmail || '') : (env.sellerEmail || '');
  const recipientPhone = env.templateKey === 'assignment' ? (fillins.assigneePhone || '') : (env.sellerPhone || env.phone || '');
  return contractSign.isTestData({
    seller1Name: env.sellerName, propertyAddress: env.propertyAddress,
    legalDescription: (env.contract && env.contract.legal) || '', contractText: env.renderedText,
  }) && contractSign.testRecipientOk(recipientEmail, recipientPhone);
}
async function doSend(body, ctx) {
  const env = await readEnvelope(ctx.store, String(body.envelopeId || ''));
  if (!env) return json(404, { error: 'No prepared Alabama envelope with that id.' });
  if (env.state === 'sent') {
    return json(409, { error: 'This contract was already sent.', code: 'already_sent', state: 'sent' });
  }
  const test = isTestEnvelope(env); // hard-locked: TEST markers + Troy/Paula/Halima only
  if (body.test === true && !test) {
    return json(409, { error: 'TEST send refused — test documents need TEST markers and a Troy/Paula/Halima recipient. Nothing was sent.', code: 'test_lock' });
  }
  const gate = al.sendGateAlabama(env, { legalConfirmed: body.legalConfirmed === true });
  if (!gate.allowed && !(test && gate.code === 'attorney_signoff_pending')) {
    al.appendEvent(env, 'send-blocked', gate.error);
    await writeEnvelope(ctx.store, env);
    return json(409, { error: gate.error, code: gate.code || 'send_blocked' });
  }
  const fillins = env.fillins || {};
  const recipientEmail = env.templateKey === 'assignment' ? (fillins.assigneeEmail || '') : (env.sellerEmail || '');
  const recipientPhone = env.templateKey === 'assignment' ? (fillins.assigneePhone || '') : (env.sellerPhone || env.phone || '');
  if (!recipientEmail && !recipientPhone) return bad('Seller email and mobile are both missing — the signing link needs at least one.');
  // DND read, CC-native: enrollment record + thread, pure derive.
  const rec = await loadJson(ctx.enrollStore, env.phone);
  const thread = ctx.convStore ? await loadJson(ctx.convStore, env.phone) : null;
  let smsDnd = false; let emailDnd = false;
  if ((rec || thread) && !test) {
    const ch = ccDnd.deriveChannels(rec, thread);
    smsDnd = !!ch.sms; emailDnd = !!ch.email;
    if (smsDnd && emailDnd) {
      al.appendEvent(env, 'send-blocked-dnd', 'Seller has SMS and email DND on — signing link not sent.');
      await writeEnvelope(ctx.store, env);
      return json(409, { error: 'Seller has SMS and email DND on — the signing link was not sent.', code: 'dnd' });
    }
  }
  const signStore = ctx.signStore !== undefined ? ctx.signStore : getStore(ctx.event, 'cc-contract-signing');
  if (!signStore) return unavailable('Command Center signing storage is unavailable. Nothing was sent.');
  const signerName = env.templateKey === 'assignment' ? (fillins.assigneeName || env.sellerName) : env.sellerName;
  const created = await contractSign.createDocument(ctx.event || { headers: {} }, signStore, {
    test,
    templateName: env.templateKey === 'purchase' ? 'ALABAMA PURCHASE AGREEMENT'
      : env.templateKey === 'assignment' ? 'ALABAMA ASSIGNMENT' : 'ALABAMA NOTICE OF ASSIGNMENT',
    contractText: env.renderedText,
    seller1Name: signerName,
    buyerName: 'Paula Thomas',
    recipientEmail,
    recipientPhone,
    propertyAddress: env.propertyAddress || '',
    price: env.contract && env.contract.price ? String(env.contract.price) : '',
    legalDescription: (env.contract && env.contract.legal) || '',
    market: 'alabama',
    emailLink: !!recipientEmail && !emailDnd,
    smsLink: !!recipientPhone && !smsDnd,
    sourceDocumentId: env.id,
  }, { test, smsImpl: ctx.smsImpl });
  if (created.error) return created.error;
  env.state = 'sent';
  env.sentAt = new Date().toISOString();
  env.test = test;
  env.signingDocumentId = created.doc.id;
  env.signingUrl = created.url;
  env.email = created.doc.email || null;
  env.sms = created.doc.sms || { attempted: false, sent: false, reason: smsDnd ? 'Seller is SMS DND — signing link sent by email only, no text.' : 'No mobile on file — signing link sent by email only.' };
  al.appendEvent(env, 'sent', (test ? 'TEST signing link' : 'Signing link')
    + ' sent' + (env.sms.sent ? ' by SMS to ' + recipientPhone : '')
    + (env.email && env.email.sent ? ' and by email to ' + recipientEmail : '')
    + '. Attorney sign-off: ' + (test ? 'TEST bypass (Troy/Paula/Halima only)' : 'approved') + '.');
  await writeEnvelope(ctx.store, env);
  return ok({ envelope: env, signingUrl: created.url, sms: env.sms, email: env.email });
}

// ---- handler ----
async function handle(event, deps = {}) {
  const env = deps.env || readEnv();
  const now = deps.now ? deps.now() : new Date();
  const todayStr = now.toISOString().slice(0, 10);
  if ((event.httpMethod || 'GET') === 'OPTIONS') return ok({ ok: true });
  if (!isAdmin(event)) return unauth();
  const method = event.httpMethod || 'GET';
  const qs = event.queryStringParameters || {};
  const action = qs.action || (method === 'POST' ? 'send' : 'status');

  // Dec 3, 2026 — sheet-load hardening (502 fix): status + templates
  // are pure metadata and return before the contract log is opened,
  // so a Blobs outage never blocks the sheet from opening. The store
  // is created only for actions that read/write envelopes (envelope
  // GET + all POST actions).
  if (method === 'GET') {
    if (action === 'status') {
      return ok({
        kind: 'alabama-contracts',
        note: 'CC-native Alabama contracts. Prepare is the safe dry-run; send texts + emails the signing link after the closing attorney signs off (TEST to Troy/Paula/Halima bypasses the attorney gate).',
        mailgunConnected: !!env.mailgunKey,
        mailgunKeySet: !!env.mailgunKey,
        domain: env.mailgunDomain,
        sender: `${SENDER_NAME} <${SENDER_EMAIL}>`,
        templates: al.TEMPLATES.map((t) => ({ key: t.key, name: t.name })),
      });
    }
    if (action === 'templates') {
      return ok({
        templates: al.TEMPLATES.map((t) => ({
          key: t.key, name: t.name, displayName: t.displayName || t.name,
          docTitle: t.docTitle, description: t.description, gates: t.gates,
          fillins: al.fillinFields(t.key),
          text: al.templateTextForDisplay(t.key),
        })),
      });
    }
  }
  const store = deps.store !== undefined ? deps.store : getStore(event, STORE_NAME);
  if (!store) return unavailable('Contract log is unavailable — cannot prepare or send without an audit trail.');
  if (method === 'GET') {
    if (action === 'envelope') {
      const envRec = await readEnvelope(store, qs.id || '');
      if (!envRec) return json(404, { error: 'No Alabama contract envelope with that id.' });
      return ok({ envelope: envRec });
    }
    return bad('Unknown action. Use action=status|templates|envelope.');
  }
  if (method !== 'POST') return bad('Method not allowed.');
  let body = {};
  try { body = JSON.parse(event.body || '{}'); } catch (e) { return bad('Request body must be valid JSON.'); }
  const enrollStore = deps.enrollStore !== undefined ? deps.enrollStore : getStore(event, ENROLL_STORE);
  const convStore = deps.convStore !== undefined ? deps.convStore : getStore(event, CONV_STORE);
  const ctx = { store, enrollStore, convStore, env, postImpl: deps.postImpl, todayStr, event, signStore: deps.signStore, smsImpl: deps.smsImpl };
  if (action === 'prepare' || body.action === 'prepare') return doPrepare(body, ctx);
  if (action === 'attorney' || body.action === 'attorney') return doAttorney(body, ctx);
  if (action === 'send' || body.action === 'send') return doSend(body, ctx);
  return bad('Unknown action. Use action=prepare|attorney|send.');
}

exports.handler = async (event) => {
  try {
    return await handle(event, {});
  } catch (e) {
    return json(500, { error: 'Unexpected error — nothing was sent.' });
  }
};

exports._test = {
  handle, readEnv, mailgunSend, doPrepare, doAttorney, doSend, isTestEnvelope,
  newEnvelopeId, readEnvelope, writeEnvelope, scanEnvelopes,
  STORE_NAME, ENROLL_STORE, CONV_STORE,
};
