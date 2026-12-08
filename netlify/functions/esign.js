// netlify/functions/esign.js
// In-dashboard e-sign for the Command Center — HighLevel signing surfaced
// in the dashboard. FREE ONLY (Troy, Nov 11, 2026): no paid e-sign vendor,
// no per-envelope fees, no new subscription. HighLevel Documents &
// Contracts is already included in Troy's $97/mo Starter plan, his 10
// templates already live there, and the signing itself happens on HL's
// signing page via HL's own links. The dashboard is the cockpit:
// pick template -> validate contract fields -> create a DRAFT first ->
// signature fields check -> send -> text the seller their HL signing
// link -> poll status -> tag + audit trail on completion.
//
// HARD RULES (do not weaken them):
//  1. The dashboard NEVER auto-places signature/date fields. Troy places
//     fields himself in HL (standing preference). SIGNATURES are the
//     requirement; a per-signer DATE field is NOT required — Troy
//     (Nov 11, 2026): all his contracts already carry right-now dates,
//     "the dates are all set on the contracts."
//     FIELDS-CHECK MODEL (changed Nov 11 evening, with the trade-off
//     stated plainly): the original design VERIFIED signature fields on
//     the draft via the HL API and hard-blocked the send — that was the
//     Oct 9, 2026 Jacksonville guard (a sent document with no fields to
//     sign must never repeat). Live proof Nov 11 killed the API half of
//     that design: across all 7 live documents — including document
//     6ad7f0f89fba0130bbbe29f6, whose signer had already signed — the HL
//     API projected ONLY Text/Date fillableFields and ZERO signature
//     fields, and document 6af51659e94c61f78742d9cb, which HL accepted,
//     sent, and Troy received + opened, projects an EMPTY field list.
//     The templates list exposes no field data either. There is NO
//     reliable API source for signature placement, so an API hard block
//     blocks every legitimate send forever while proving nothing. The
//     guard therefore moved, it was not dropped: when the API cannot
//     verify signatures, the check is ADVISORY and the send unlocks
//     only on Troy's explicit in-sheet confirmation (fieldsConfirmed +
//     fieldsAdvisoryAccepted) that he checked the Signature fields in
//     HighLevel himself. If the API ever does project signature fields
//     for every signer, the check passes as verified with no advisory.
//  2. Contract text comes ONLY from the HL template. The dashboard never
//     invents, edits or paraphrases contract terms. It only fills the
//     contact's own custom fields (price / EMD / APN / legal / county /
//     closing date), which HL's template merge tokens then render.
//  3. No send without Troy's explicit confirm tap in the sheet, and no
//     send without the fields-placed confirmation. There is NO test mode
//     for HL signing — a send is a real, legally binding signing request.
//     "Prepare" (validate + draft + fields check) is the safe dry-run.
//  4. Dual-signer rule: every send emails the seller AND Troy at the same
//     time (ccRecipients). Buyer signer is Paula Thomas, whose seat lives
//     in the HL template as a USER entity — the dashboard never adds her
//     as a contact signer and never puts Troy on as a signer.
//  5. DND/dnc contacts are never texted a signing link (email only).
//     A failed SMS link send never blocks the email send.
//  6. Blobs rule (Nov 11 mail fix): connectLambda(event) BEFORE getStore(),
//     or getStore() throws MissingBlobsEnvironmentError in production.
//     Sends fail CLOSED when the log cannot be opened (an untracked,
//     uncapped send must never happen). Reads fall back gracefully.
//  7. Credential values are NEVER logged or returned in any response.
//  8. This is not legal advice. ESIGN/UETA treatment depends on the
//     document, jurisdiction and workflow; the dashboard presents HL's
//     certificate/audit facts and leaves the legal call to Troy's attorney.
//
// HighLevel Documents & Contracts Public APIs (live catalog, Nov 11, 2026):
//   GET  /proposals/templates        list-documents-contracts-templates
//   POST /proposals/templates/send   send-documents-contracts-template
//   POST /proposals/document/send    send-documents-contracts
//   GET  /proposals/document         list-documents-contracts
// Scopes the Kai private integration needs:
//   documents_contracts/list.readonly,
//   documents_contracts_template/list.readonly,
//   documents_contracts/sendLink.write,
//   documents_contracts_template/sendLink.write
// UNVERIFIED at build time (deploy-time checks, see ESIGN_DEPLOY.md):
//   - sendDocument:false actually creates a draft without sending.
//   - Proposals Version header (v1 uses 2021-07-28, same as Contacts).
//   - Whether HL exposes a signed-PDF download endpoint (none is in the
//     catalog read Nov 11 — the signed PDF lives in HL until confirmed).
// VERIFIED live Nov 11, 2026 (ghl CLI reads, 7 documents + 9 templates):
//   - fillableFields NEVER contains a signature-typed field — not on
//     drafts, not on sent/viewed documents, not even on a document a
//     signer already signed (signing shows on the RECIPIENT record:
//     hasCompleted / signedDate / signature image). Signature elements
//     placed in the template editor are simply not projected by the
//     API, so fieldsReadyCheck treats the API view as advisory only.
//   - The templates list returns id/name/type/totals only — no fields.
//   - Draft documents carry NO links (links are minted at send), and
//     draft grandTotal is 0.00 (no price on the document). Document-id
//     capture therefore cannot rely on the create response's links or
//     on price matching — see the document-id capture block below
//     (extractCreatedDocumentId / matchDraftInList /
//     resolveDraftDocument), built after the $100,003 prepare stored
//     an envelope with an empty documentId while its draft
//     (6af5283b7d64ba6637bb5979) sat at the top of the list.
'use strict';

const crypto = require('crypto');
const https = require('https');
const contractFields = require('./contract-fields');

let blobs = null;
try { blobs = require('@netlify/blobs'); } catch (e) { blobs = null; }

const COOKIE_NAME = 'lm_auth';
const HL_API_BASE = 'https://services.leadconnectorhq.com';
const HL_API_VERSION = '2021-07-28'; // same as Contacts; verify at deploy
// Location via the shared config point (lib-client.js): HL_LOCATION_ID
// env var when set, else Troy's id — identical until the env var is set.
// Operator identity (contract-copy recipient), buyer signer name and
// brand name come from the same config point (clients/troy.json via
// lib-client) — per-tenant config data, legacy-literal fallback, so
// Troy's values are byte-identical until a tenant edits its file.
const _libClient = require('./lib-client');
const HL_LOCATION_ID = _libClient.defaultLocationId();
const OPERATOR = _libClient.defaultOperator();
const BUYER_SIGNER_NAME = _libClient.defaultBuyerSignerName();
const BRAND_NAME = _libClient.defaultCompanyName();
const LOG_STORE = 'esign-log';
const HL_TIMEOUT_MS = 20000;

// ---- HighLevel custom field ids (new CRM — do NOT use the old XLeads ids) ----
const FIELD_IDS = {
  county: 'QJD2apbA7gWN64WtJqZP',
  contractPrice: 'OlLVVtGELgLyze9No9XM',
  emd: 'vUZZ7T7olTS8BmxPF2Vc',
  apn: 'eXnXIC0WLOh0ffBC9oGe',
  legal: 'gsa3WEzQhQvYyQ3zmEBm',
  closingDate: '0vy9CpoFwZqral2vuHs6',
  arv: 'cOE6XmJNOdVKsDNpiGqR',
  mao: 'B8Mfg1TQfjjo4Dl214A2',
  lao: 'JUPzLFhe7VG0PCJqL0n8',
};

// ---- The 10 templates, verified live Nov 27, 2026 (GET /proposals/templates,
// total 10 — up from 9 on Nov 11: "Assignment Agreement TO BUYER — FINAL"
// landed Nov 15, the renamed "New Template" Troy pasted Nov 14 after an
// "internal server error" on save. Its body is NOT verifiable by API:
// the templates list returns id/name/type/totals only, no fields, no
// text — so the FINAL copy's token/field state is unconfirmed until
// someone opens it in the HL editor. Used ONLY as a fallback when the
// live list call fails — the picker always prefers the live list.
// Never invent a template id. ----
const KNOWN_TEMPLATES = [
  { id: '6af9153bdd96ec7856121790', name: 'Assignment Agreement TO BUYER — FINAL', type: 'proposal', states: [] },
  { id: '6ada7e831e0a127d47066353', name: 'AGREEMENT TO PURCHASE REAL ESTATE  NC', type: 'proposal', states: ['NC'] },
  { id: '6ada9a7f1e0a127d470b0376', name: 'BACK UP', type: 'proposal', states: [] },
  { id: '6ada994a1e0a127d470adb0b', name: 'Real Estate Agreement Addendum', type: 'proposal', states: [] },
  { id: '6ada97ced6aed8017a4497f6', name: 'WHOSALER DISCLOSURE STATEMENT OH', type: 'proposal', states: ['OH'] },
  { id: '6ad1168a4bf151249d3e873a', name: 'Assignment Agreement TO BUYER', type: 'proposal', states: [] },
  { id: '6ada9420cb0b6a6fe8b4eab7', name: 'AGREEMENT TO PURCHASE REAL ESTATE KC', type: 'proposal', states: ['MO', 'KS'] },
  { id: '6ada9551c47c0edc3fcf44ea', name: 'AGREEMENT TO PURCHASE REAL ESTATE OH', type: 'proposal', states: ['OH'] },
  { id: '6ada8005d6aed8017a40b93e', name: 'AGREEMENT TO PURCHASE REAL ESTATE FLORIDA', type: 'proposal', states: ['FL'] },
  { id: '6ad186514bf151249d4f7ab6', name: 'AGREEMENT TO PURCHASE REAL ESTATE IN', type: 'proposal', states: ['IN'] },
];

const ENVELOPE_STATES = ['prepared', 'draft', 'sent', 'viewed', 'completed', 'accepted', 'fields-blocked'];
// HL document statuses -> envelope states. Anything else maps to its HL
// status verbatim and never moves the envelope backwards.
const HL_STATUS_TO_STATE = { draft: 'draft', sent: 'sent', viewed: 'viewed', completed: 'completed', accepted: 'accepted' };
const STATE_ORDER = { prepared: 0, draft: 1, sent: 2, viewed: 3, completed: 4, accepted: 4, 'fields-blocked': 1 };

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

// ---- admin auth (same HMAC as title-order-email.js / mail-send.js) ----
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

// ---- minimal https client (built-ins only, no new dependency) ----
function httpsReq(urlStr, { method = 'GET', headers = {}, body = '' } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const req = https.request(
      { method, hostname: u.hostname, path: u.pathname + u.search, headers },
      (res) => {
        let text = '';
        res.on('data', (c) => { text += c; if (text.length > 1_000_000) req.destroy(new Error('Response too large')); });
        res.on('end', () => resolve({ status: res.statusCode, text }));
      },
    );
    req.on('error', reject);
    req.setTimeout(HL_TIMEOUT_MS, () => req.destroy(new Error('Request timed out')));
    if (body) req.write(body);
    req.end();
  });
}
function hlHeaders(token) {
  return {
    Authorization: `Bearer ${token}`,
    Version: HL_API_VERSION,
    'Content-Type': 'application/json',
    Accept: 'application/json',
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  };
}
// HighLevel's real error text, extracted from its response body. HL returns
// the cause in `message` (string or string[]) or `error`; without this the
// caller only ever saw "failed (HTTP 422)" and the cause was invisible.
function hlErrorText(parsed) {
  if (!parsed || typeof parsed !== 'object') return '';
  if (typeof parsed.message === 'string' && parsed.message) return parsed.message;
  if (Array.isArray(parsed.message) && parsed.message.length) return parsed.message.join('; ');
  if (typeof parsed.error === 'string' && parsed.error) return parsed.error;
  if (parsed.data && typeof parsed.data.message === 'string' && parsed.data.message) return parsed.data.message;
  const keys = Object.keys(parsed);
  if (keys.length) return JSON.stringify(parsed).slice(0, 400);
  return '';
}
async function hlJson(token, method, path, body, impl) {
  const url = HL_API_BASE + path;
  const res = await (impl || httpsReq)(url, { method, headers: hlHeaders(token), body: body ? JSON.stringify(body) : '' });
  let parsed = {};
  try { parsed = JSON.parse(res.text || '{}'); } catch (e) { parsed = {}; }
  if (res.status < 200 || res.status >= 300) {
    const detail = hlErrorText(parsed);
    const err = new Error(`${method} ${path} failed (HTTP ${res.status})${detail ? ': ' + detail : '.'}`);
    err.status = res.status; err.body = parsed;
    throw err;
  }
  return parsed;
}

// ---- Blobs log (connectLambda BEFORE getStore — Nov 11 mail lesson) ----
function getLogStore(event) {
  if (!blobs) return null;
  try {
    if (typeof blobs.connectLambda === 'function') blobs.connectLambda(event);
  } catch (e) { /* best-effort; getStore may still work with ambient context */ }
  return blobs.getStore(LOG_STORE);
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

// ---- pure core (exported for the fixture regression suite) ----
function cleanStr(v, max) {
  const s = String(v == null ? '' : v).trim();
  return max && s.length > max ? s.slice(0, max) : s;
}
function addDays(dateStr, days) {
  const d = new Date(String(dateStr) + 'T12:00:00Z');
  if (Number.isNaN(d.getTime())) return null;
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
// Closing date = contract date + 30 days (standing rule). Returns
// { date } or { error } — never a guessed date.
function closingDatePlus30(contractDate) {
  if (!contractDate) return { error: 'Contract date is required to compute the closing date (contract date + 30 days).' };
  const out = addDays(contractDate, 30);
  if (!out) return { error: 'Contract date is not a valid date (use YYYY-MM-DD).' };
  return { date: out };
}
// Legal description is ALWAYS "[APN] ([legal description])". If the stored
// legal text already starts with the APN, do not double it.
function buildLegalDescription(apn, legal) {
  const a = cleanStr(apn, 64);
  const l = cleanStr(legal, 500);
  if (!a || !l) return '';
  if (l.startsWith(a)) return l;
  return `${a} (${l})`;
}
function customField(contact, fieldId) {
  const cfs = (contact && Array.isArray(contact.customFields)) ? contact.customFields : [];
  const f = cfs.find((x) => x && x.id === fieldId);
  if (!f) return '';
  return cleanStr(f.fieldValue == null ? f.value : f.fieldValue, 500);
}
function contactSummary(contact) {
  if (!contact) return null;
  return {
    id: contact.id || '',
    firstName: cleanStr(contact.firstName, 80),
    lastName: cleanStr(contact.lastName, 80),
    name: cleanStr(contact.contactName || [contact.firstName, contact.lastName].filter(Boolean).join(' '), 160),
    email: cleanStr(contact.email, 160),
    phone: cleanStr(contact.phone, 32),
    address1: cleanStr(contact.address1, 200),
    city: cleanStr(contact.city, 80),
    state: cleanStr(contact.state, 4),
    postalCode: cleanStr(contact.postalCode, 16),
    tags: Array.isArray(contact.tags) ? contact.tags.map(String) : [],
    dnd: contact.dnd === true,
    dndSettings: contact.dndSettings || {},
  };
}
// The contract fields the dashboard validates before anything is created.
// Nothing here is invented: a missing value blocks prepare with its name.
function contractFieldCheck(contact, opts) {
  const o = opts || {};
  const missing = [];
  const price = customField(contact, FIELD_IDS.contractPrice);
  const emd = customField(contact, FIELD_IDS.emd);
  const apn = customField(contact, FIELD_IDS.apn);
  const legalRaw = customField(contact, FIELD_IDS.legal);
  const county = customField(contact, FIELD_IDS.county);
  const closing = customField(contact, FIELD_IDS.closingDate);
  if (!price) missing.push('contract_price');
  else if (!/^\d+(\.\d{1,2})?$/.test(price.replace(/[$,\s]/g, ''))) missing.push('contract_price (not a number)');
  if (!emd) missing.push('emd_deposit');
  if (!apn) missing.push('APN');
  if (!legalRaw) missing.push('legal_description');
  if (!county) missing.push('county');
  const s = contactSummary(contact);
  if (!s || !s.email) missing.push('seller email (an email on file is needed to deliver the document)');
  if (!s || !s.name) missing.push('seller name');
  let closingDate = closing || '';
  if (!closingDate) {
    if (!o.contractDate) missing.push('closing_date (or a contract date so it can be computed as contract date + 30 days)');
    else {
      const c = closingDatePlus30(o.contractDate);
      if (c.error) missing.push('closing_date (' + c.error + ')');
      else closingDate = c.date;
    }
  }
  const legal = buildLegalDescription(apn, legalRaw);
  // Assignment branch (Mission C P9, Dec 1): an Assignment Agreement
  // also needs the assignee named and priced. Same contact record
  // carries the assignee fields (deal-contact assumption, flagged for
  // the post-deploy check — see the patch §4 open question).
  if (/^Assignment Agreement/i.test(String(o.templateName || ''))) {
    if (!customField(contact, FIELD_IDS.assigneeName)) missing.push('assignee_name');
    if (!customField(contact, FIELD_IDS.assigneeTotalPrice)) missing.push('assignee_total_price');
  }
  return {
    ok: missing.length === 0,
    missing,
    contract: {
      price: price.replace(/[$,\s]/g, ''),
      emd: emd.replace(/[$,\s]/g, ''),
      apn,
      legal,
      county,
      closingDate,
      contractDate: o.contractDate || '',
    },
  };
}
// Signers for the sheet. The seller is the HL contact. Paula Thomas is the
// BUYER signer and her seat lives in the HL template as a USER entity — she
// is listed here so Troy can see her, never added by the dashboard. A
// second seller cannot be added through the template-send API (one
// contactId); co-sellers must already be recipients in the HL template,
// and prepare lists the draft's recipients so Troy can confirm them.
function buildSigners(contact, templateName) {
  const s = contactSummary(contact);
  const signers = [];
  // Assignment branch (Mission C P9, Dec 1): signers are the assignor
  // (the HL contact the sheet opened for) + the assignee (from the
  // assignee fields on that same contact) + the Troy copy. The assignee
  // seat lives in the HL template — listed here so Troy can see it,
  // never added by the dashboard (same rule as Paula's buyer seat on
  // purchase agreements: one contactId per template send).
  if (/^Assignment Agreement/i.test(String(templateName || ''))) {
    if (s) signers.push({ role: 'assignor', kind: 'contact', id: s.id, name: s.name, email: s.email, phone: s.phone });
    const assigneeName = customField(contact, FIELD_IDS.assigneeName) || '';
    signers.push({ role: 'assignee', kind: 'hl-template', id: '', name: assigneeName || 'Assignee (name on the buyer record)', email: '', phone: '', note: 'Assignee signer — seat lives in the HL template, not added by the dashboard.' });
    signers.push({ role: 'copy', kind: 'troy', id: '', name: OPERATOR.name, email: OPERATOR.email, phone: OPERATOR.phone, note: 'Receives the send at the same time as the seller (dual-signer rule).' });
    return signers;
  }
  if (s) signers.push({ role: 'seller', kind: 'contact', id: s.id, name: s.name, email: s.email, phone: s.phone });
  signers.push({ role: 'buyer', kind: 'hl-user', id: '', name: BUYER_SIGNER_NAME, email: '', phone: '', note: 'Buyer signer — seat lives in the HL template, not added by the dashboard.' });
  signers.push({ role: 'copy', kind: 'troy', id: '', name: OPERATOR.name, email: OPERATOR.email, phone: OPERATOR.phone, note: 'Receives the send at the same time as the seller (dual-signer rule).' });
  return signers;
}
function isSmsDnd(contact) {
  const s = contactSummary(contact);
  if (!s) return true;
  if (s.tags.map((t) => t.toLowerCase()).includes('dnc')) return true;
  if (s.dnd === true) return true;
  const d = s.dndSettings || {};
  if (d.sms && d.sms.status === 'active') return true;
  if (d.all && d.all.status === 'active') return true;
  return false;
}
function isEmailDnd(contact) {
  const s = contactSummary(contact);
  if (!s) return true;
  if (s.tags.map((t) => t.toLowerCase()).includes('dnc')) return true;
  if (s.dnd === true) return true;
  const d = s.dndSettings || {};
  if (d.email && d.email.status === 'active') return true;
  if (d.all && d.all.status === 'active') return true;
  return false;
}
// Ohio: SB 155 requires a boldface >=12pt wholesaler disclosure BEFORE any
// binding contract (Dayton AND Cleveland). v1 (Nov 11) only reminded.
// ENFORCEMENT (Nov 11 cleanup build): a purchase-contract SEND for an
// Ohio seller is blocked until that seller's disclosure document shows
// as signed/completed in HighLevel. The disclosure document itself is
// never blocked — it is the document that must go first. The check
// reads the same HighLevel document list the refresh path uses; if
// that read fails on an Ohio purchase send, the send fails CLOSED (an
// unverifiable disclosure state never lets a contract out).
function needsDisclosureReminder(state) {
  return String(state || '').toUpperCase() === 'OH';
}
const DISCLOSURE_TEMPLATE_NAME = 'WHOSALER DISCLOSURE STATEMENT OH';
const SIGNED_DOC_STATUSES = ['completed', 'accepted'];
function isDisclosureDocName(name) {
  return /DISCLOSURE/i.test(String(name || ''));
}
function recipientSigned(r) {
  return !!(r && (r.hasCompleted === true || r.signedDate || r.signedAt));
}
// Find this contact's SIGNED disclosure in an HL document list.
// Signed = the document status is completed/accepted (HighLevel marks
// a document completed when every signer has signed), or the seller's
// own recipient record shows the signature (hasCompleted / signedDate
// — the recipient record is where signing actually shows, per the
// Nov 11 live reads in the header).
function findSignedDisclosure(documents, contactId) {
  const list = Array.isArray(documents) ? documents : [];
  for (const d of list) {
    if (!d || d.deleted === true) continue;
    if (!isDisclosureDocName(d.name)) continue;
    const recips = Array.isArray(d.recipients) ? d.recipients : [];
    if (contactId && recips.length && !recips.some((r) => r && r.id === contactId)) continue;
    if (SIGNED_DOC_STATUSES.includes(String(d.status || '').toLowerCase())) return d;
    const seller = recips.find((r) => r && r.id === contactId);
    if (seller && recipientSigned(seller)) return d;
  }
  return null;
}
// Pure gate for the Ohio rule (the send handler enforces it; prepare
// reports it so the sheet can warn before Send is ever tapped).
function disclosureStatus(opts) {
  const o = opts || {};
  const isDisclosureSend = isDisclosureDocName(o.templateName);
  const required = needsDisclosureReminder(o.state) && !isDisclosureSend;
  if (!required) return { required: false, signed: true, allowed: true, isDisclosureSend };
  if (o.lookupFailed) {
    return {
      required: true, signed: false, allowed: false, code: 'ohio_disclosure_check_failed',
      error: 'Ohio SB 155: the signed-disclosure check could not read the document list, so this contract send is blocked (fail closed). Retry once the service is reachable.',
    };
  }
  const doc = findSignedDisclosure(o.documents, o.contactId);
  if (doc) {
    return { required: true, signed: true, allowed: true, documentId: docIdOf(doc), documentStatus: doc.status || '' };
  }
  return {
    required: true, signed: false, allowed: false, code: 'ohio_disclosure_unsigned',
    error: 'Ohio SB 155: the wholesaler disclosure must be SIGNED by the seller before the purchase contract can be sent. No signed disclosure for this seller was found. Send the "' + DISCLOSURE_TEMPLATE_NAME + '" document first, wait until it shows completed/signed, then send the contract.',
  };
}
function templateForState(templates, state) {
  const st = String(state || '').toUpperCase();
  const list = templates || KNOWN_TEMPLATES;
  const matches = list.filter((t) => (t.states || []).includes(st));
  // When several templates match a state (Ohio has both the purchase
  // agreement AND the wholesaler disclosure), the purchase agreement wins
  // — the disclosure is a companion document, never the contract itself.
  return matches.find((t) => /AGREEMENT TO PURCHASE/.test(String(t.name || '').toUpperCase())) || matches[0] || null;
}
// --- fields check: signatures required, dates NOT required. ---
// What the HL API can and cannot say (all verified live Nov 11, 2026):
// the document's fillableFields projection contains Text/Date fields
// only — signature elements are never projected, on any of the 7 live
// documents, including one already signed. The templates list exposes
// no fields at all. So this check has exactly two outcomes:
//   VERIFIED — the API projects a Signature field for EVERY signer
//     (kept for the day HL projects them; the signature type is matched
//     case-insensitively on "sign" in the type or fieldId).
//   ADVISORY — anything else. NOT a hard block and NOT a pass: the API
//     view cannot tell the truth about signature placement, so the
//     send gate (fieldsGateDecision) requires Troy's explicit in-sheet
//     confirmation that he checked the Signature fields in HighLevel.
// Date fields are never required and never listed as missing: Troy's
// contracts already carry right-now dates (Troy, Nov 11, 2026).
const FIELDS_ADVISORY_REASON = 'The signing service\'s API does not expose signature fields — across all 7 live documents (Nov 11, 2026), including one a signer had already signed, the API projected only Text/Date fields and zero signature fields, and the document HighLevel accepted and sent projects an empty field list. The templates list exposes no field data either, so signature placement cannot be verified from the API. Signatures are still required: this send unlocks only when Troy confirms in the sheet that he checked the Signature field for every signer in HighLevel. Date fields are not required — the contracts already carry right-now dates.';
function advisoryFieldsCheck(unverified, unrecognized, reason) {
  return {
    ready: false,
    verified: false,
    advisory: true,
    requiresConfirmation: true,
    missing: unverified,
    unverified,
    unrecognized: [...new Set(unrecognized || [])],
    reason: reason || FIELDS_ADVISORY_REASON,
  };
}
function fieldsReadyCheck(doc) {
  const fields = (doc && Array.isArray(doc.fillableFields)) ? doc.fillableFields : [];
  const recipients = (doc && Array.isArray(doc.recipients)) ? doc.recipients : [];
  const signers = recipients.filter((r) => r && (r.role === 'signer' || !r.role));
  const unrecognized = [];
  for (const f of fields) {
    const t = String((f && f.type) || '');
    const fid = String((f && f.fieldId) || '');
    if (!/text|date|sign/i.test(t) && !/sign|date/i.test(fid)) unrecognized.push(t || fid || 'unknown-field');
  }
  const unverified = [];
  for (const r of signers) {
    const mine = fields.filter((f) => f && (f.recipient === r.id || f.recipient === r.contactName));
    const hasSig = mine.some((f) => /sign/i.test(String(f.type || '')) || /sign/i.test(String(f.fieldId || '')));
    if (!hasSig) unverified.push(`${r.contactName || r.id || 'signer'}: Signature field not visible via the API`);
  }
  if (signers.length > 0 && unverified.length === 0) {
    return { ready: true, verified: true, advisory: false, requiresConfirmation: false, missing: [], unverified: [], unrecognized: [...new Set(unrecognized)], reason: '' };
  }
  if (signers.length === 0 && fields.length > 0) {
    // No signer recipients on the draft — nothing for anyone to sign,
    // so there is no signature placement to verify. (Pre-Nov-11
    // behavior, kept: recipients are listed in the sheet for Troy.)
    return { ready: true, verified: true, advisory: false, requiresConfirmation: false, missing: [], unverified: [], unrecognized: [...new Set(unrecognized)], reason: '' };
  }
  return advisoryFieldsCheck(unverified, unrecognized);
}
// --- send gate for the fields check (pure; the handler enforces it). ---
// verified check  -> Troy's fieldsConfirmed alone unlocks the send.
// advisory check  -> fieldsConfirmed AND fieldsAdvisoryAccepted: Troy
//   confirms he personally checked the Signature fields in HighLevel
//   and accepts that the API could not verify them.
// anything else (no check, or a non-advisory failure) -> blocked.
function fieldsGateDecision(fieldsCheck, confirmations) {
  const c = confirmations || {};
  if (!fieldsCheck) return { allowed: false, error: 'No fields check is recorded for this contract — prepare it again before sending.' };
  if (fieldsCheck.ready) {
    if (c.fieldsConfirmed !== true) return { allowed: false, error: 'Troy must confirm the signature fields are placed before sending (fieldsConfirmed:true).' };
    return { allowed: true, mode: 'verified' };
  }
  if (fieldsCheck.advisory) {
    if (c.fieldsConfirmed !== true) return { allowed: false, error: 'Troy must confirm he checked the Signature field for every signer before sending (fieldsConfirmed:true).' };
    if (c.fieldsAdvisoryAccepted !== true) return { allowed: false, error: 'This contract\'s signature fields cannot be verified (the API does not expose them). Troy must also accept the fields advisory (fieldsAdvisoryAccepted:true) — confirming he checked the Signature fields himself.' };
    return { allowed: true, mode: 'advisory-confirmed' };
  }
  return { allowed: false, error: 'Fields check did not pass — this contract cannot be sent.', missing: fieldsCheck.missing || [] };
}
// Read the live disclosure status for prepare/send. Only an Ohio
// purchase send pays for the document-list read; everything else
// resolves locally. A failed read reports lookupFailed (the send gate
// fails closed on it; prepare only reports it).
async function readDisclosureStatus(token, state, templateName, contactId) {
  const base = { state, templateName, contactId };
  if (!needsDisclosureReminder(state) || isDisclosureDocName(templateName)) {
    return disclosureStatus(base);
  }
  try {
    const docs = await hlListDocuments(token);
    return disclosureStatus(Object.assign({}, base, { documents: docs }));
  } catch (e) {
    return disclosureStatus(Object.assign({}, base, { lookupFailed: true }));
  }
}
// Envelope state machine: HL statuses only ever move the envelope forward.
// A stale/older poll never rewinds a completed envelope.
function nextEnvelopeState(current, hlStatus) {
  const target = HL_STATUS_TO_STATE[String(hlStatus || '').toLowerCase()];
  if (!target) return current;
  if ((STATE_ORDER[target] || 0) >= (STATE_ORDER[current] || 0)) return target;
  return current;
}
function appendEvent(envelope, action, detail, actor) {
  const ev = envelope.events || [];
  ev.push({ at: new Date().toISOString(), actor: actor || 'dashboard', action, detail: detail || '' });
  envelope.events = ev;
  return envelope;
}
function newEnvelopeId() {
  return `es_${Date.now().toString(36)}_${crypto.randomBytes(6).toString('hex')}`;
}
// Duplicate guard: same seller + template + price within 24h is a repeat,
// not a new contract — block it unless Troy passes forceNew with a reason.
function isDuplicate(existing, key, nowMs) {
  if (!existing || !key) return false;
  const now = nowMs || Date.now();
  return existing.contactId === key.contactId
    && existing.templateId === key.templateId
    && String(existing.contract && existing.contract.price) === String(key.price)
    && (now - new Date(existing.createdAt).getTime()) < 24 * 60 * 60 * 1000;
}
// HighLevel POST /proposals/templates/send rejects the call with HTTP 422
// ("locationId should not be empty; locationId must be a string") when
// locationId is absent — seen live Nov 11 ~7:52 PM on the 1 TEST ST lead.
// HL_LOCATION_ID is the new CRM location (resolved via lib-client.js).
function buildSendTemplateBody({ templateId, userId, contactId, opportunityId, sendDocument }) {
  const body = { templateId, userId, contactId, locationId: HL_LOCATION_ID, sendDocument: sendDocument !== false };
  if (opportunityId) body.opportunityId = opportunityId;
  return body;
}
function buildSendDocumentBody({ documentId, sentBy, medium, ccRecipients }) {
  // locationId is REQUIRED by the proposals API: POST
  // /proposals/document/send rejects with HTTP 422 ("locationId should
  // not be empty; locationId must be a string") when it is absent —
  // seen live Nov 11 ~10:05 PM on the 2 TEST ST sheet proof (same 422
  // class the templates/send call had until locationId was added).
  const body = { documentId, sentBy, medium: medium || 'email', locationId: HL_LOCATION_ID };
  if (ccRecipients && ccRecipients.length) body.ccRecipients = ccRecipients;
  return body;
}
// Links — server-side helpers, so the Contracts page, the SMS nudge,
// and the refresh action all read the seller's signing link the same
// way. HL's link records NEVER carry a URL: the list projection
// (GET /proposals/document, verified live Nov 27, 2026 — all 13
// documents) and the send-response projection both give each link
// record a referenceId + recipientId + documentId and NO url/link/
// href field at all. The signing URL is therefore CONSTRUCTED from
// the referenceId. PROOF: HL's own signing email for document
// 6af52da82feb5ce2ae937b7d (Nov 11 sheet send, Gmail 1a1cdcb8e8df3fb5)
// resolved its msgsndrsend tracking link to
// https://sendlink.co/documents/v1/cf860e46-5ea3-41ee-b7c4-9b297643e9f4?locale=en-US
// — and cf860e46-... IS that document's contacts-link referenceId
// (recipient = the emailed test seller). sendlink.co is HighLevel's
// own signing host; ?locale= is the document's locale (en-US on all
// 13 live docs; default en-US). A direct url/link/href on a link
// record, if HL ever returns one, still wins — construction is only
// the fallback. Drafts carry no links from the HL API (proven live
// Nov 11: unsent drafts read links: []), so there is no per-draft
// URL to construct — the caller must treat '' as "no link yet",
// never invent one.
const HL_SIGNING_BASE = 'https://sendlink.co/documents/v1';
function signingUrlForReferenceId(referenceId, locale) {
  const ref = String(referenceId || '').trim();
  if (!ref) return '';
  const loc = String(locale || 'en-US').trim() || 'en-US';
  return HL_SIGNING_BASE + '/' + encodeURIComponent(ref) + '?locale=' + encodeURIComponent(loc);
}
function signingUrlForLink(link, locale) {
  const l = link || {};
  const direct = String(l.url || l.link || l.href || '').trim();
  if (direct) return direct;
  return signingUrlForReferenceId(l.referenceId, locale);
}
function signingLinkFor(recipientId, doc) {
  const links = (doc && Array.isArray(doc.links)) ? doc.links : [];
  const l = links.find((x) => x && x.recipientId === recipientId);
  if (!l) return '';
  return signingUrlForLink(l, (doc && doc.locale) || 'en-US');
}

// "Open draft in HighLevel" — the one-tap preview link owed since the
// Nov 11 v1 build. Drafts carry NO links from the HL API (proven live
// Nov 11: unsent drafts read links: []), so there is no per-draft URL to
// hand back. The link therefore targets the tenant location's Documents
// & Contracts list (Payments → Documents & Contracts in the HL UI),
// where the just-prepared draft is the newest row and opens in one more
// tap. Built from the shared location config point (HL_LOCATION_ID) —
// never a hardcoded location id; empty when no location is configured
// (the sheet then simply shows no link).
function hlDocumentsUrl() {
  return HL_LOCATION_ID ? 'https://app.gohighlevel.com/v2/location/' + HL_LOCATION_ID + '/payments/documents' : '';
}

// ---- document-id capture (Nov 11 late — the empty-documentId bug) ----
// Live evidence (ghl CLI reads, Nov 11 ~9:47 PM): a DRAFT document
// carries NO links — links are minted at send time (both unsent drafts
// read live show links: []; the sent test document's links were created
// the second it was sent). The old prepare derived the id ONLY from
// created.links[0].documentId || created.documentId, and then searched
// the document list BY that id — so any create response without those
// two fields produced documentId '' and a list search that could never
// match, even though the draft itself was sitting in the list
// (verified: draft 6af5283b7d64ba6637bb5979, created
// 2026-11-12T02:45:15Z for the $100,003 prepare, is list position 1,
// newest-first). The list also does not carry the price (grandTotal is
// 0.00 on drafts), so matching keys are: document name (the template
// name), a recipient whose id IS the seller contact id, status draft,
// and a createdAt window anchored on the prepare. Capture is now
// three-layered: extract from every plausible create-response field ->
// poll the list briefly and match -> re-resolve later (duplicate-guard
// reopen, and again at send) from the stored envelope. The send
// refusal on an unresolved id is unchanged — no id, no send.
function docIdOf(doc) {
  return (doc && (doc.documentId || doc._id || doc.id)) || '';
}
function extractCreatedDocumentId(created) {
  if (!created || typeof created !== 'object') return '';
  const pools = [created, created.data, created.document, created.data && created.data.document];
  for (const p of pools) {
    const id = docIdOf(p);
    if (id) return id;
  }
  const linkPools = [created.links, created.data && created.data.links, created.document && created.document.links];
  for (const links of linkPools) {
    if (!Array.isArray(links)) continue;
    for (const l of links) {
      if (l && l.documentId) return l.documentId;
    }
  }
  return '';
}
function matchDraftInList(docs, hints) {
  const h = hints || {};
  const list = Array.isArray(docs) ? docs : [];
  if (h.documentId) {
    const byId = list.find((d) => d && docIdOf(d) === h.documentId);
    if (byId) return byId;
  }
  const name = String(h.name || '').trim();
  const contactId = h.contactId || '';
  const notBefore = h.notBeforeMs || 0;
  const notAfter = h.notAfterMs != null ? h.notAfterMs : Infinity;
  const exclude = new Set(h.excludeIds || []);
  const candidates = list.filter((d) => {
    if (!d || d.deleted === true) return false;
    const id = docIdOf(d);
    if (!id || exclude.has(id)) return false;
    if (String(d.status || '').toLowerCase() !== 'draft') return false;
    if (name && String(d.name || '').trim() !== name) return false;
    if (contactId) {
      const recips = Array.isArray(d.recipients) ? d.recipients : [];
      if (!recips.some((r) => r && r.id === contactId)) return false;
    }
    if (notBefore || notAfter !== Infinity) {
      const createdMs = new Date(d.createdAt || 0).getTime();
      if (!Number.isFinite(createdMs)) return false;
      if (createdMs < notBefore || createdMs > notAfter) return false;
    }
    return true;
  });
  candidates.sort((a, b) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime());
  return candidates[0] || null;
}
async function resolveDraftDocument(token, hints, opts) {
  const o = opts || {};
  const delays = Array.isArray(o.delaysMs) ? o.delaysMs : [1200, 2500];
  const sleep = o.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  for (let attempt = 0; attempt <= delays.length; attempt++) {
    if (attempt > 0) await sleep(delays[attempt - 1]);
    let docs = [];
    try { docs = await hlListDocuments(token, undefined, o.impl); } catch (e) { docs = []; }
    const draft = matchDraftInList(docs, hints);
    if (draft) return { documentId: docIdOf(draft), draft };
  }
  return { documentId: '', draft: null };
}
// Envelope store scan + the ids already claimed by stored envelopes
// (a resolver must never hand one envelope another envelope's draft).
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
  } catch (e) { /* scan failure -> empty; resolution still tries by window */ }
  return out;
}
function usedDocumentIds(envelopes, exceptEnvelopeId) {
  return (envelopes || [])
    .filter((e) => e && e.id !== exceptEnvelopeId && e.documentId)
    .map((e) => e.documentId);
}
// Re-resolve a stored envelope's document id from the document list,
// matching on template name + seller recipient + a createdAt window
// anchored on the envelope's own creation (prepare time). Used by the
// duplicate-guard reopen path and by send.
async function resolveEnvelopeDocumentId(token, store, envelope, opts) {
  const o = opts || {};
  const all = await scanEnvelopes(store);
  const createdMs = new Date(envelope.createdAt || 0).getTime() || Date.now();
  return resolveDraftDocument(token, {
    name: (KNOWN_TEMPLATES.find((t) => t.id === envelope.templateId) || {}).name || '',
    contactId: envelope.contactId,
    notBeforeMs: createdMs - 5 * 60 * 1000,
    notAfterMs: createdMs + 15 * 60 * 1000,
    excludeIds: usedDocumentIds(all, envelope.id),
  }, { delaysMs: o.delaysMs, impl: o.impl, sleep: o.sleep });
}

// ---- HL wrappers (thin; injectable impls exist so tests never hit live HL) ----
// Per-template notes the Contracts page shows in the template
// detail view. These are VERIFIED facts, not guesses:
//  - 6ad1168a4bf151249d3e873a ("Assignment Agreement TO BUYER", Oct
//    22): read in the HL editor Nov 14 — the live copy DIFFERS from
//    the local master (~/workspace/user/files/contracts/
//    assignment-agreement-template.md): no Direct Property Buyers
//    letterhead, no legal description line, no APN line, no $749
//    administrative fee anywhere, §3 still says "designated Title
//    Agency". Do not send from this copy until those are fixed in
//    the editor (Nov 14 gate, still open).
//  - 6af9153bdd96ec7856121790 ("Assignment Agreement TO BUYER —
//    FINAL", Nov 14): created from the text Troy pasted Nov 14
//    after an "internal server error" on save (it first landed as
//    "New Template", then was renamed). HL createdAt is
//    2026-11-15T02:13:15Z, which reads Nov 14 in ET — the page
//    renders browser-local time, so the note says Nov 14. Its
//    fields have never been verified by any tool — the HighLevel
//    API cannot return template text or fields — so signature
//    placement is unconfirmed until someone opens it in the editor.
const TEMPLATE_NOTES = {
  '6ad1168a4bf151249d3e873a': 'Live copy differs from the local master (checked in the template editor Nov 14): no letterhead, no legal description line, no APN line, no $749 administrative fee, and §3 still says "designated Title Agency". Do not send from this copy until those are fixed in the editor.',
  '6af9153bdd96ec7856121790': 'Created Nov 14 from the text Troy pasted Nov 14. Its fields have never been verified by any tool — the API cannot return template text or fields — so confirm the signature fields in the template editor before the first send.',
};
function attachTemplateNotes(templates) {
  const list = Array.isArray(templates) ? templates : [];
  return list.map((t) => {
    const note = TEMPLATE_NOTES[t.id || t._id || ''] || '';
    return note ? Object.assign({}, t, { note }) : t;
  });
}
async function hlListTemplates(token, impl) {
  const parsed = await hlJson(token, 'GET', `/proposals/templates?locationId=${encodeURIComponent(HL_LOCATION_ID)}&limit=20`, null, impl);
  const data = parsed.data || parsed.templates || [];
  return data.map((t) => ({ id: t.id || t._id || '', name: t.name || '', type: t.type || 'proposal', states: (KNOWN_TEMPLATES.find((k) => k.id === (t.id || t._id)) || {}).states || [], createdAt: t.createdAt || '', updatedAt: t.updatedAt || '' }));
}
async function hlListDocuments(token, query, impl) {
  const q = new URLSearchParams({ locationId: HL_LOCATION_ID, limit: '20' });
  if (query) q.set('query', query);
  const parsed = await hlJson(token, 'GET', `/proposals/document?${q.toString()}`, null, impl);
  // Live HL shape (verified Nov 11 via list-documents-contracts):
  // { data: { documents: [...] } } — NOT { documents: [...] }. The old
  // `parsed.documents` read always returned [], so prepare could never
  // read its draft back ("Could not read the draft back"). Accept the
  // flat shape and a bare array too, for safety.
  if (Array.isArray(parsed)) return parsed;
  if (parsed && Array.isArray(parsed.data)) return parsed.data;
  if (parsed && parsed.data && Array.isArray(parsed.data.documents)) return parsed.data.documents;
  return parsed.documents || [];
}
async function hlGetContact(token, contactId, impl) {
  const parsed = await hlJson(token, 'GET', `/contacts/${encodeURIComponent(contactId)}?locationId=${encodeURIComponent(HL_LOCATION_ID)}`, null, impl);
  return parsed.contact || parsed || null;
}

// ---- documents enrichment (Nov 27, 2026) ----
// The documents feed projection stripped links[] / createdAt and
// carried no phone or address, so contracts.html rendered "—" for
// Property / Sent / Viewed / signing link / thread deep-link. This
// enrichment is ADDITIVE ONLY: the old five fields pass through
// untouched, each document additionally carries its HL links[] +
// createdAt, and (best-effort, per document) the seller contact's
// phone + address joined via hlGetContact — the same GET
// /contacts/:id helper the prepare flow already uses, so no new HL
// call shape is invented here. The seller is the first signer
// recipient who is not the buyer signer (Paula Thomas) or Troy — the
// same rule contracts.html sellerOf() uses. A failed contact read
// never fails the list: that document simply carries no seller
// fields. Contact reads are cached per request (one GET per seller
// even when they hold several documents). Nothing here sends, signs,
// or changes a document — the send/sign flow is untouched.
const DOCS_SELLER_SKIP_NAMES = ['paula thomas', 'troy thomas'];
function sellerRecipientOf(doc) {
  const recips = (doc && Array.isArray(doc.recipients)) ? doc.recipients : [];
  for (const r of recips) {
    const name = String((r && r.contactName) || '').trim();
    if (!name) continue;
    if (DOCS_SELLER_SKIP_NAMES.includes(name.toLowerCase())) continue;
    if (r.role && String(r.role).toLowerCase() !== 'signer') continue;
    return r;
  }
  return null;
}
function sellerPhoneKeyOf(phone) {
  const d = String(phone || '').replace(/\D/g, '');
  if (d.length === 10) return '1' + d;
  return d;
}
function sellerAddressOf(contact) {
  const c = contact || {};
  return [c.address1, c.city, c.state, c.postalCode]
    .map((v) => String(v == null ? '' : v).trim())
    .filter(Boolean)
    .join(', ');
}
// HighLevel grandTotal varies by projection: an object { amount:
// "0.00", currency } on templates, a bare number or "0.00" string on
// documents, or absent. Normalize to a number (0 when unusable) —
// never throw on a shape the feed invents.
function grandTotalAmount(v) {
  if (v == null) return 0;
  if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
  if (typeof v === 'object') return grandTotalAmount(v.amount);
  const n = parseFloat(String(v).replace(/[$,\s]/g, ''));
  return Number.isFinite(n) ? n : 0;
}
// Contract kind, from the document/template NAME only — the feed
// carries no kind field. The buyer contract IS an assignment to the
// buyer, so "Assignment … TO BUYER" classifies as buyer, while a
// plain "Assignment …" is the assignment itself. Anything else is
// purchase / disclosure / addendum / other by the same name rule.
// Used by the Contracts page grouping + the resend gate (Ohio + the
// fields advisory apply to purchase sends; a buyer-contract resend
// is the same HL send call, so the gate does not branch on kind —
// the kind only labels the row).
function contractKind(name) {
  const n = String(name || '').toUpperCase();
  if (/ASSIGNMENT/.test(n) && /TO BUYER/.test(n)) return 'buyer';
  if (/ASSIGNMENT/.test(n)) return 'assignment';
  if (/DISCLOSURE/.test(n)) return 'disclosure';
  if (/ADDENDUM/.test(n)) return 'addendum';
  if (/AGREEMENT TO PURCHASE/.test(n)) return 'purchase';
  return 'other';
}
const NATIVE_PURCHASE_TEMPLATES = new Set([
  'AGREEMENT TO PURCHASE REAL ESTATE FLORIDA',
  'AGREEMENT TO PURCHASE REAL ESTATE IN',
  'AGREEMENT TO PURCHASE REAL ESTATE NC',
  'AGREEMENT TO PURCHASE REAL ESTATE  NC',
  'AGREEMENT TO PURCHASE REAL ESTATE KC',
  'AGREEMENT TO PURCHASE REAL ESTATE OH',
  'BACK UP',
]);
function isNativePurchaseTemplate(name) {
  return NATIVE_PURCHASE_TEMPLATES.has(String(name || '').trim().toUpperCase());
}
function nativePurchaseBlock() {
  return json(409, {
    error: 'Purchase agreements no longer send through the old template signing path — it merged Seller 1 and Seller 2 and put a field on the Buyer line. Open the contract on the Contracts page and use Command Center signing: Seller 1 and Seller 2 sign separately, dates start blank, and the Buyer line stays reserved for Paula Thomas.',
    code: 'native_signing_required',
  });
}
function contractKindLabel(kind) {
  return { purchase: 'Purchase contract', assignment: 'Assignment', buyer: 'Buyer contract', disclosure: 'Disclosure', addendum: 'Addendum', other: 'Other' }[String(kind || '')] || 'Other';
}
// Market from the template/document name: IN / NC / KC / OH / FL.
// KC is Kansas City; FLORIDA reads as FL. Buyer/disclosure/addendum
// names carry no market — ''. Never guessed from anything else.
function marketOf(name) {
  const n = String(name || '').toUpperCase();
  if (/\bNC\b/.test(n)) return 'NC';
  if (/\bKC\b/.test(n)) return 'KC';
  if (/\bOH\b/.test(n)) return 'OH';
  if (/\bFLORIDA\b/.test(n) || /\bFL\b/.test(n)) return 'FL';
  if (/\bIN\b/.test(n)) return 'IN';
  return '';
}
// The price shown on the Contracts list. Source order (never
// invented): (1) the seller contact's contract_price custom field —
// the same field the e-sign sheet validates as THE contract price
// and writes back at prepare; (2) the document's own grandTotal
// when it is greater than zero (drafts read 0.00 — verified Nov 11
// — so a zero grandTotal is "no price", not "$0"); (3) nothing —
// the page renders "—". Returns { amount, source } with amount a
// number or null.
function docPrice(doc) {
  const d = doc || {};
  const fromContact = parseFloat(String(d.contractPrice == null ? '' : d.contractPrice).replace(/[$,\s]/g, ''));
  if (Number.isFinite(fromContact) && fromContact > 0) return { amount: fromContact, source: 'contact' };
  const gt = grandTotalAmount(d.grandTotal);
  if (gt > 0) return { amount: gt, source: 'document' };
  return { amount: null, source: 'none' };
}
// Whether the Contracts page may offer Send on this document at
// all: only a document that is not signed. Completed/accepted, or a
// recipient record showing a signature, means the signing is done —
// there is nothing left to send.
function canSendDoc(doc) {
  return !isSignedDoc(doc);
}
function isSignedDoc(doc) {
  const s = String((doc && doc.status) || '').toLowerCase();
  if (s === 'completed' || s === 'accepted') return true;
  const recips = (doc && Array.isArray(doc.recipients)) ? doc.recipients : [];
  return recips.some((r) => r && (r.hasCompleted === true || r.signedDate || r.signedAt));
}
// Send button label: a draft has never gone out ("Send contract");
// a sent/viewed document goes out again ("Re-send signing link").
// Signed documents get no button (see canSendDoc).
function sendLabelDoc(doc) {
  const s = String((doc && doc.status) || '').toLowerCase();
  if (s === 'draft' || s === 'sent' || s === 'viewed') return 'Send signing link';
  return '';
}
// Pure gate for POST action=resend (the handler enforces it; the
// Contracts page reads the same decision to decide which
// confirmations to ask for). Rules:
//  - signed/completed/accepted -> never send (nothing left to send).
//  - draft (never sent) -> the full sheet gates: the fields check
//    (verified, or advisory + Troy's two confirmations) AND the
//    Ohio SB 155 disclosure check when one applies.
//  - sent/viewed (already out once) -> re-send: Troy's in-page
//    confirm tap is the guard. No fields re-confirmation — he
//    already sent this document once; HL re-emails the same signing
//    links. The Ohio check is also draft-only for the same reason:
//    the disclosure question was already Troy's call when the
//    document first went out.
//  - any other status -> blocked (unknown state, fail closed).
// disclosure is the disclosureStatus() result object (or null when
// the check does not apply); confirmations is the request body.
function resendGateDecision(opts) {
  const o = opts || {};
  const doc = o.doc || {};
  const status = String(doc.status || '').toLowerCase();
  if (isSignedDoc(doc)) return { allowed: false, error: 'This contract is already signed — there is nothing left to send.' };
  if (status === 'draft') {
    const gate = fieldsGateDecision(o.fieldsCheck, o.confirmations || {});
    if (!gate.allowed) return { allowed: false, error: gate.error, missing: gate.missing || [] };
    const disc = o.disclosure || {};
    if (disc.required && !disc.signed) {
      return { allowed: false, error: disc.error || 'Ohio SB 155: the wholesaler disclosure must be SIGNED by the seller before this purchase contract can be sent.', code: disc.code || 'ohio_disclosure_unsigned', disclosure: disc };
    }
    return { allowed: true, mode: gate.mode === 'verified' ? 'send-verified' : 'send-advisory-confirmed' };
  }
  if (status === 'sent' || status === 'viewed') {
    return { allowed: true, mode: 'resend' };
  }
  return { allowed: false, error: 'This document is in an unknown state (' + (doc.status || 'no status') + ') — it cannot be sent from the Contracts page.' };
}
function projectDocumentLinks(doc) {
  const links = (doc && Array.isArray(doc.links)) ? doc.links : [];
  const locale = (doc && doc.locale) || 'en-US';
  return links.map((l) => ({
    recipientId: (l && l.recipientId) || '',
    documentId: (l && l.documentId) || '',
    referenceId: (l && l.referenceId) || '',
    // HL returns NO url field on a link record (verified live Nov 27,
    // 2026) — the URL is constructed from the referenceId by
    // signingUrlForLink (see the Links helpers above). The referenceId
    // is carried through so the page can show it, and the document's
    // locale sets ?locale= (en-US default).
    url: signingUrlForLink(l, locale),
  }));
}

// Viewed date — HighLevel exposes NO dedicated viewed timestamp; a
// document has only createdAt + updatedAt, and recipients carry no
// viewed field. updatedAt IS the view event, but ONLY when the
// document's status is 'viewed' AND no recipient has signed: the
// only post-send write to an unsigned viewed document is the view
// itself. Proven Nov 27, 2026 across all 6 live viewed docs:
// updatedAt trails the link minting (send) by 0.4–15.5 min,
// documentRevision stays 1, paymentStatus stays no_payment — and
// the one viewed doc WITH a signature (6ad7f0f89fba0130bbbe29f6) has
// updatedAt 19s AFTER its recipient's signedDate, i.e. the
// signature, not the view — so any signed recipient voids the
// inference. Completed / accepted docs carry the completion time in
// updatedAt, not the view time, so they get no viewedAt either.
// Returns the raw ISO updatedAt, or '' when the rule does not hold.
function viewedAtOf(doc) {
  const d = doc || {};
  if (String(d.status || '').toLowerCase() !== 'viewed') return '';
  const recips = Array.isArray(d.recipients) ? d.recipients : [];
  if (recips.some((r) => r && (r.hasCompleted === true || r.signedDate || r.signedAt))) return '';
  return d.updatedAt || '';
}
async function enrichDocuments(token, docs, impl) {
  const list = Array.isArray(docs) ? docs : [];
  const contactCache = new Map();
  async function sellerContact(contactId) {
    if (!contactId) return null;
    if (contactCache.has(contactId)) return contactCache.get(contactId);
    let contact = null;
    try {
      contact = await hlGetContact(token, contactId, impl);
    } catch (e) {
      contact = null;
    }
    contactCache.set(contactId, contact);
    return contact;
  }
  const out = [];
  for (const d of list) {
    const projected = {
      id: d.documentId || d._id,
      name: d.name,
      status: d.status,
      recipients: d.recipients || [],
      updatedAt: d.updatedAt,
      // viewedAt is the viewed date under the viewed+unsigned rule
      // (see viewedAtOf) — '' when the rule does not hold, never
      // guessed. locale sets ?locale= on the constructed signing URL.
      viewedAt: viewedAtOf(d),
      locale: d.locale || 'en-US',
      links: projectDocumentLinks(d),
      createdAt: d.createdAt || '',
      // grandTotal is 0.00 on drafts (verified Nov 11) — the page
      // treats a zero grandTotal as "no price on the document", not
      // "$0". docPrice() prefers the seller contact's contract_price
      // custom field and falls back to this.
      grandTotal: grandTotalAmount(d.grandTotal),
      kind: contractKind(d.name),
      market: marketOf(d.name),
    };
    const seller = sellerRecipientOf(d);
    if (seller && seller.id) {
      const contact = await sellerContact(String(seller.id));
      if (contact) {
        projected.sellerContactId = String(seller.id);
        const phone = String(contact.phone || '').trim();
        if (phone) {
          projected.sellerPhone = phone;
          projected.sellerPhoneKey = sellerPhoneKeyOf(phone);
        }
        // Seller email (Dec 7, 2026): the Contracts page send panel
        // shows the seller where the signing link will go (email +
        // text) before Troy confirms. Same best-effort rule: a
        // missing email simply leaves the key off, never a guess.
        const email = String(contact.email || '').trim();
        if (email) projected.sellerEmail = email;
        const address = sellerAddressOf(contact);
        if (address) projected.sellerAddress = address;
        // The contract price lives on the SELLER CONTACT (custom
        // field contract_price), not on the document — the same field
        // the e-sign sheet validates as THE contract price. Stored
        // as the raw field string; docPrice() normalizes it.
        const price = customField(contact, FIELD_IDS.contractPrice);
        if (price) projected.contractPrice = price;
        const apn = customField(contact, FIELD_IDS.apn);
        if (apn) projected.sellerApn = apn;
        const legalRaw = customField(contact, FIELD_IDS.legal);
        if (legalRaw) projected.sellerLegal = legalRaw;
        // EMD + county (Dec 7, 2026): the Contracts page renders the
        // full agreement text in the Command Center from these stored
        // fields, and its edit form saves them back — both need the
        // live values. Same best-effort rule as the other joins: a
        // missing field simply leaves the key off, never a guess.
        const emd = customField(contact, FIELD_IDS.emd);
        if (emd) projected.sellerEmd = emd;
        const county = customField(contact, FIELD_IDS.county);
        if (county) projected.sellerCounty = county;
        if (contact.state) projected.sellerState = String(contact.state);
      }
    }
    out.push(projected);
  }
  return out;
}
async function hlUpdateContactFields(token, contactId, fields, impl) {
  await hlJson(token, 'PUT', `/contacts/${encodeURIComponent(contactId)}`, { customFields: fields }, impl);
}
async function hlAddTags(token, contactId, tags, impl) {
  const res = await hlJson(token, 'POST', `/contacts/${encodeURIComponent(contactId)}/tags`, { tags }, impl);
  return res;
}
async function hlSendSms(token, contactId, message, impl) {
  return hlJson(token, 'POST', '/conversations/messages', { type: 'SMS', contactId, message, locationId: HL_LOCATION_ID }, impl);
}

// ---- handler ----
exports.handler = async (event) => {
  if ((event.httpMethod || 'GET') === 'OPTIONS') return ok({ ok: true });
  if (!isAdmin(event)) return unauth();
  const method = event.httpMethod || 'GET';
  const qs = event.queryStringParameters || {};
  const action = qs.action || (method === 'POST' ? 'send' : 'status');
  const token = process.env.HL_API_TOKEN || '';
  const senderUserId = process.env.ESIGN_SENDER_USER_ID || '';
  const troyContactId = process.env.ESIGN_TROY_CONTACT_ID || '';
  let body = {};
  if (event.body) { try { body = JSON.parse(event.body); } catch (e) { return bad('Request body must be valid JSON.'); } }

  // ---- GET: status / templates / documents / envelope ----
  if (method === 'GET') {
    if (action === 'status') {
      return ok({
        testMode: false,
        note: 'Signing has no test mode — a send is a real, legally binding signing request. "Prepare" (validate + draft + fields check) is the safe dry-run; it sends nothing.',
        hlConnected: Boolean(token),
        senderConfigured: Boolean(senderUserId),
        troyCcConfigured: Boolean(troyContactId),
        templatesKnown: KNOWN_TEMPLATES.length,
        free: true,
        costPerSignature: 0,
      });
    }
    if (action === 'templates') {
      if (!token) return unavailable('The signing service is not connected — cannot list templates.');
      try {
        const live = await hlListTemplates(token);
        return ok({ templates: attachTemplateNotes(live), source: 'highlevel', stale: false, hlDocumentsUrl: hlDocumentsUrl() });
      } catch (e) {
        return ok({ templates: attachTemplateNotes(KNOWN_TEMPLATES), source: 'fallback-known-list', stale: true, hlDocumentsUrl: hlDocumentsUrl(), warning: 'Live template list failed; showing the 10 templates verified Nov 27, 2026. Verify before sending.' });
      }
    }
    if (action === 'documents') {
      if (!token) return unavailable('The signing service is not connected.');
      try {
        const docs = await hlListDocuments(token, qs.query || '');
        return ok({ documents: await enrichDocuments(token, docs) });
      } catch (e) { return unavailable('The contract list could not be loaded: ' + (e.message || 'unknown error')); }
    }
    if (action === 'envelope') {
      const store = getLogStore(event);
      if (!store) return unavailable('Signature log is unavailable — cannot read the envelope.');
      const env = await readEnvelope(store, qs.id || '');
      if (!env) return json(404, { error: 'No signature record with that id.' });
      return ok({ envelope: env, hlDocumentsUrl: hlDocumentsUrl() });
    }
    return bad('Unknown action. Use action=status|templates|documents|envelope.');
  }

  // ---- POST ----
  if (method !== 'POST') return bad('Method not allowed.');
  if (!token) return unavailable('The signing service is not connected — cannot prepare or send a contract.');

  // ---- prepare: validate + write contract fields + create draft + fields check. Sends NOTHING. ----
  if (action === 'prepare' || body.action === 'prepare') {
    const contactId = body.contactId || body.ghlContactId || '';
    const templateId = body.templateId || '';
    const templateName = (KNOWN_TEMPLATES.find((t) => t.id === templateId) || {}).name || '';
    const contractDate = body.contractDate || new Date().toISOString().slice(0, 10);
    if (isNativePurchaseTemplate(templateName)) return nativePurchaseBlock();
    if (!contactId) return bad('A seller contact id is required.');
    if (!templateId) return bad('A contract template id is required.');
    if (!senderUserId) return unavailable('ESIGN_SENDER_USER_ID is not set — the sender user must be configured before any contract can be created.');
    const store = getLogStore(event);
    if (!store) return unavailable('Signature log is unavailable — cannot prepare a contract without an audit trail.');
    let contact;
    try { contact = await hlGetContact(token, contactId); } catch (e) { return unavailable('Seller contact lookup failed: ' + (e.message || 'unknown error')); }
    if (!contact) return json(404, { error: 'Seller contact not found.' });
    // Manual overrides (Mission C, Dec 1): Troy types the contract
    // fields by hand in the sheet — they are written to the HL contact
    // FIRST (fail closed: an HL write failure prepares nothing), then
    // merged into the in-memory contact so the check below reads the
    // typed values, not stale stored ones.
    if (body.contractFields && typeof body.contractFields === 'object') {
      const norm = contractFields.normalizeContractFields(body.contractFields);
      if (norm.errors.length) return bad('Contract fields are not valid: ' + norm.errors.join('; '));
      const writes = [];
      for (const def of contractFields.CONTRACT_FIELD_DEFS) {
        const v = norm.fields[def.key];
        if (v !== '' && customField(contact, def.fieldId) !== v) writes.push({ id: def.fieldId, fieldValue: v });
      }
      if (writes.length) {
        try { await hlUpdateContactFields(token, contactId, writes); } catch (e) { return unavailable('Could not write contract fields to the seller contact: ' + (e.message || 'unknown error')); }
        contact = await hlGetContact(token, contactId);
        if (!contact) return json(404, { error: 'Seller contact not found after field write.' });
      }
    }
    const check = contractFieldCheck(contact, { contractDate, templateName });
    if (!check.ok) return bad('Contract is not ready to prepare.', { missing: check.missing });
    // Write any computed closing date / legal description back to the
    // contact so the HL template merge tokens render them.
    const writes = [];
    if (!customField(contact, FIELD_IDS.closingDate) && check.contract.closingDate) writes.push({ id: FIELD_IDS.closingDate, fieldValue: check.contract.closingDate });
    if (check.contract.legal && customField(contact, FIELD_IDS.legal) !== check.contract.legal) writes.push({ id: FIELD_IDS.legal, fieldValue: check.contract.legal });
    if (writes.length) {
      try { await hlUpdateContactFields(token, contactId, writes); } catch (e) { return unavailable('Could not write contract fields to the seller contact: ' + (e.message || 'unknown error')); }
    }
    // Duplicate guard (same seller + template + price within 24h).
    const dupKey = { contactId, templateId, price: check.contract.price };
    const allEnvelopes = await scanEnvelopes(store);
    const existing = allEnvelopes.find((e) => isDuplicate(e, dupKey)) || null;
    if (existing && !body.forceNew) {
      // Reopen path: a repeat Prepare is how a reopened sheet reaches
      // its already-prepared draft, so the 409 carries the EXISTING
      // envelope (the sheet adopts it and Send becomes reachable). If
      // that envelope never captured its document id, try to resolve
      // it from the document list first (single read — by reopen time
      // the draft is old enough to be listed; send re-resolves too).
      if (!existing.documentId) {
        try {
          const res = await resolveEnvelopeDocumentId(token, store, existing, { delaysMs: [] });
          if (res.documentId) {
            existing.documentId = res.documentId;
            existing.draftResolution = { via: 'list-match-on-reopen', at: new Date().toISOString() };
            if (res.draft && !(existing.draftRecipients || []).length) existing.draftRecipients = res.draft.recipients || [];
            appendEvent(existing, 'document-id-resolved', `Draft document id ${res.documentId} recovered from the HighLevel document list on a reopened prepare.`, 'dashboard');
            await writeEnvelope(store, existing);
          }
        } catch (e) { /* best-effort — the 409 still returns the envelope */ }
      }
      const dupDisclosure = await readDisclosureStatus(token, contactSummary(contact).state, existing.templateName, contactId);
      return json(409, { error: 'A contract for this seller, template and price was already prepared in the last 24 hours.', code: 'duplicate_envelope', envelopeId: existing.id, envelope: existing, hlDocumentsUrl: hlDocumentsUrl(), disclosureReminder: needsDisclosureReminder(contactSummary(contact).state), disclosure: dupDisclosure });
    }
    // Create the draft (sendDocument:false). UNVERIFIED at build time:
    // if HL ignores the flag and sends, the deploy check must catch it.
    const prepareStartedAt = Date.now();
    let created;
    try {
      created = await hlJson(token, 'POST', '/proposals/templates/send', buildSendTemplateBody({ templateId, userId: senderUserId, contactId, opportunityId: body.opportunityId || '', sendDocument: false }));
    } catch (e) { return json(503, { error: 'The contract draft could not be created: ' + (e.message || 'unknown error'), hlStatus: e.status || null, hlError: e.body || null }); }
    const links = (created && (created.links || (created.data && created.data.links))) || [];
    // Document-id capture (see the capture block above): the create
    // response is only the FIRST source. Drafts carry no links, so an
    // id-less response falls through to a list match (template name +
    // seller recipient + the prepare-time window), polled briefly in
    // case the new draft is not listed yet. No `query` on the list:
    // HL's `query` is a document-NAME search (an APN query returned 0
    // docs live, Nov 11).
    let documentId = extractCreatedDocumentId(created);
    let resolvedVia = documentId ? 'create-response' : '';
    let draft = null;
    if (documentId) {
      try {
        const docs = await hlListDocuments(token);
        draft = matchDraftInList(docs, { documentId }) || null;
      } catch (e) { draft = null; }
    }
    if (!draft) {
      const res = await resolveDraftDocument(token, {
        documentId,
        name: templateName,
        contactId,
        notBeforeMs: prepareStartedAt - 5 * 60 * 1000,
        notAfterMs: prepareStartedAt + 15 * 60 * 1000,
        excludeIds: usedDocumentIds(allEnvelopes, null),
      }, {});
      if (res.draft) {
        draft = res.draft;
        if (!documentId) { documentId = res.documentId; resolvedVia = 'list-match'; }
      }
    }
    const fields = draft ? fieldsReadyCheck(draft) : advisoryFieldsCheck(['Could not read the draft back — its fields could not be checked at all.'], [], 'Draft created, but the document list did not return it, so no field view exists at all. The send stays locked until Troy confirms in the sheet that he checked the Signature fields on this draft.');
    // Legal read-back (Nov 17 hard lock, as code): the created draft
    // is read back and the legal text must be PROVEN rendered in it.
    // HL exposes Text/Date fillableFields only; when no values are
    // exposed the mode is no-values/no-fields (advisory, never proof).
    const legalCheck = draft
      ? contractFields.verifyLegalRendered(draft, customField(contact, FIELD_IDS.legal), check.contract.apn)
      : { verified: false, mode: 'no-fields', detail: 'No draft was read back, so the legal description could not be checked against it.', checkedFields: 0 };
    const envelope = {
      id: newEnvelopeId(),
      leadId: body.leadId || '',
      contactId,
      sellerState: contactSummary(contact).state || '',
      templateId,
      templateName: (KNOWN_TEMPLATES.find((t) => t.id === templateId) || {}).name || templateId,
      documentId: documentId || (draft && docIdOf(draft)) || '',
      draftResolution: { via: resolvedVia || (draft ? 'list-match' : 'unresolved'), at: new Date().toISOString() },
      state: (fields.ready || fields.advisory) ? 'draft' : 'fields-blocked',
      contract: check.contract,
      pricing: (body.pricing && typeof body.pricing === 'object')
        ? contractFields.normalizePricingFields(body.pricing).fields
        : { arv: '', mao: '', lao: '' },
      legalVerified: legalCheck.mode,
      legalVerification: legalCheck,
      signers: buildSigners(contact, templateName),
      draftRecipients: draft ? (draft.recipients || []) : [],
      fieldsCheck: fields,
      fieldsConfirmedByTroy: false,
      links: links.map((l) => ({ recipientId: l.recipientId || '', documentId: l.documentId || '' })),
      events: [],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    appendEvent(envelope, 'prepared', `Draft created from template ${envelope.templateName}; document id ${envelope.documentId || 'UNRESOLVED — send will re-resolve from the document list before it can send'} (via ${envelope.draftResolution.via}); fields check ${fields.ready ? 'passed (signatures verified via the API)' : (fields.advisory ? 'ADVISORY — the API cannot see signature fields; send unlocks only on Troy\'s in-sheet confirmation that he checked them in HighLevel' : 'FAILED — send blocked')}.`, 'dashboard');
    // Ohio disclosure status at prepare time — reported so the sheet
    // can warn up front. Prepare sends nothing, so a failed read here
    // never blocks the draft; the SEND gate re-checks and fails closed.
    const disclosure = await readDisclosureStatus(token, envelope.sellerState, envelope.templateName, contactId);
    envelope.disclosure = { required: disclosure.required, signed: disclosure.signed, documentId: disclosure.documentId || '', checkedAt: new Date().toISOString() };
    if (disclosure.required && !disclosure.signed) {
      appendEvent(envelope, 'ohio-disclosure-pending', 'Ohio SB 155: no signed wholesaler disclosure for this seller in HighLevel yet — the contract SEND will stay blocked until the signed disclosure shows there.', 'dashboard');
    }
    await writeEnvelope(store, envelope);
    return ok({ envelope, fieldsCheck: fields, hlDocumentsUrl: hlDocumentsUrl(), disclosureReminder: needsDisclosureReminder(contactSummary(contact).state), disclosure });
  }

  // ---- save-contract-fields: hand-typed contract fields -> HL contact.
  // No document is created, nothing is sent. Used by the sheet, the
  // contact drawer and the conversation side panel. Validates first;
  // an HL write failure returns 503 and nothing is stored as saved.
  if (action === 'save-contract-fields' || body.action === 'save-contract-fields') {
    const contactId = body.contactId || '';
    if (!contactId) return bad('A seller contact id is required.');
    const norm = contractFields.normalizeContractFields(body.contractFields || {});
    if (norm.errors.length) return bad('Contract fields are not valid: ' + norm.errors.join('; '));
    const priceNorm = contractFields.normalizePricingFields(body.pricing || {});
    if (priceNorm.errors.length) return bad('Pricing fields are not valid: ' + priceNorm.errors.join('; '));
    let contact;
    try { contact = await hlGetContact(token, contactId); } catch (e) { return unavailable('Seller contact lookup failed: ' + (e.message || 'unknown error')); }
    if (!contact) return json(404, { error: 'Seller contact not found.' });
    const writes = [];
    for (const def of contractFields.CONTRACT_FIELD_DEFS) {
      const v = norm.fields[def.key];
      if (v !== '' && customField(contact, def.fieldId) !== v) writes.push({ id: def.fieldId, fieldValue: v });
    }
    for (const def of contractFields.PRICING_FIELD_DEFS) {
      const v = priceNorm.fields[def.key];
      if (v !== '' && customField(contact, def.fieldId) !== v) writes.push({ id: def.fieldId, fieldValue: v });
    }
    // Buyer side (Mission C P9, Dec 1): the buyer profile saves the
    // assignee fields through this same action. Same contact record
    // (deal-contact assumption); only written when assigneeFields is
    // present, so seller-side saves are untouched.
    if (body.assigneeFields && typeof body.assigneeFields === 'object') {
      const assigneeNorm = contractFields.normalizeAssigneeFields(body.assigneeFields);
      if (assigneeNorm.errors.length) return bad('Assignee fields are not valid: ' + assigneeNorm.errors.join('; '));
      for (const def of contractFields.ASSIGNEE_FIELD_DEFS) {
        const v = assigneeNorm.fields[def.key];
        if (v !== '' && customField(contact, def.fieldId) !== v) writes.push({ id: def.fieldId, fieldValue: v });
      }
    }
    if (writes.length) {
      try { await hlUpdateContactFields(token, contactId, writes); } catch (e) { return unavailable('Could not write contract fields to the seller contact: ' + (e.message || 'unknown error')); }
    }
    const fresh = await hlGetContact(token, contactId);
    const recheck = contractFieldCheck(fresh || contact, { contractDate: body.contractDate || '' });
    return ok({ ok: true, contactId, written: writes.length, missing: recheck.missing, contract: recheck.contract, storedDisplayDates: norm.storedDisplayDates });
  }

  // ---- save-custom-fields: arbitrary HL custom fields -> HL contact.
  // Used by the conversation side panel for the Additional Info fields
  // that live outside the contract/pricing/assignee def lists (Your
  // website, Inspection Period, Mortgage Balance, ...). No document is
  // created, nothing is sent. Field ids come from the panel's HL
  // lookup / custom-field defs — never guessed.
  if (action === 'save-custom-fields' || body.action === 'save-custom-fields') {
    const contactId = body.contactId || '';
    if (!contactId) return bad('A seller contact id is required.');
    const fields = Array.isArray(body.fields) ? body.fields : [];
    const writes = [];
    for (const f of fields) {
      const id = String((f && f.id) || '').trim();
      const value = String((f && f.value) == null ? '' : f.value).trim();
      if (!id || value === '') continue;
      if (id.length > 64 || value.length > 2000) continue;
      writes.push({ id, fieldValue: value });
    }
    if (!writes.length) return ok({ ok: true, contactId, written: 0 });
    let contact;
    try { contact = await hlGetContact(token, contactId); } catch (e) { return unavailable('Seller contact lookup failed: ' + (e.message || 'unknown error')); }
    if (!contact) return json(404, { error: 'Seller contact not found.' });
    // Skip values HL already holds (same rule as save-contract-fields).
    const fresh = writes.filter(function (w) { return customField(contact, w.id) !== w.fieldValue; });
    if (fresh.length) {
      try { await hlUpdateContactFields(token, contactId, fresh); } catch (e) { return unavailable('Could not write custom fields to the seller contact: ' + (e.message || 'unknown error')); }
    }
    return ok({ ok: true, contactId, written: fresh.length });
  }

  // ---- send: draft must exist, fields must be ready, Troy must confirm. ----
  if (action === 'send' || body.action === 'send') {
    const envelopeId = body.envelopeId || '';
    if (!envelopeId) return bad('An envelope id from prepare is required — send never starts from scratch.');
    const store = getLogStore(event);
    if (!store) return unavailable('Signature log is unavailable — cannot send without an audit trail.');
    const envelope = await readEnvelope(store, envelopeId);
    if (!envelope) return json(404, { error: 'No prepared envelope with that id.' });
    if (isNativePurchaseTemplate(envelope.templateName)) return nativePurchaseBlock();
    if (envelope.state === 'sent' || envelope.state === 'viewed' || envelope.state === 'completed' || envelope.state === 'accepted') {
      return json(409, { error: 'This contract was already sent.', code: 'already_sent', state: envelope.state });
    }
    // Fields gate: signatures are the requirement, dates are not (the
    // contracts carry right-now dates). A verified check needs Troy's
    // confirmation; an advisory check (the HL API cannot expose
    // signature fields — see fieldsReadyCheck) needs his confirmation
    // PLUS explicit acceptance of the advisory.
    const gate = fieldsGateDecision(envelope.fieldsCheck, body);
    if (!gate.allowed) {
      return bad(gate.error, { missing: gate.missing || (envelope.fieldsCheck && envelope.fieldsCheck.missing) || [] });
    }
    envelope.fieldsGateMode = gate.mode;
    // Legal gate (Nov 17 hard lock): no contract goes out without the
    // legal description proven rendered. A mismatch or missing legal
    // never sends; an API that exposed no values needs Troy's explicit
    // confirmation that he saw the legal text on the draft in HL.
    const legalGate = contractFields.legalGateDecision(envelope, body);
    if (!legalGate.allowed) {
      appendEvent(envelope, 'send-blocked-legal', legalGate.error, 'dashboard');
      await writeEnvelope(store, envelope);
      return json(409, { error: legalGate.error, code: 'legal_not_verified', missing: legalGate.missing || [] });
    }
    envelope.legalGateMode = legalGate.mode;
    // Ohio SB 155 ENFORCEMENT (Nov 11 cleanup): a purchase contract
    // for an Ohio seller cannot send until the seller's wholesaler
    // disclosure shows signed/completed in HighLevel. Seller state was
    // stored on the envelope at prepare; older envelopes without it
    // re-read the contact. A failed document-list read fails CLOSED.
    // The disclosure document itself is exempt (it goes first), and
    // non-Ohio sends never reach the check.
    {
      let ohState = envelope.sellerState || '';
      if (!ohState) {
        try { const c = await hlGetContact(token, envelope.contactId); ohState = (contactSummary(c) || {}).state || ''; } catch (e) { ohState = ''; }
      }
      if (needsDisclosureReminder(ohState) && !isDisclosureDocName(envelope.templateName)) {
        const disclosure = await readDisclosureStatus(token, ohState, envelope.templateName, envelope.contactId);
        envelope.disclosure = { required: true, signed: disclosure.signed, documentId: disclosure.documentId || '', checkedAt: new Date().toISOString() };
        if (!disclosure.allowed) {
          appendEvent(envelope, 'send-blocked-ohio-disclosure', disclosure.error, 'dashboard');
          await writeEnvelope(store, envelope);
          return json(409, { error: disclosure.error, code: disclosure.code, disclosure: envelope.disclosure });
        }
        appendEvent(envelope, 'ohio-disclosure-verified', `SB 155 disclosure signed in HighLevel (document ${disclosure.documentId || 'unknown id'}, status ${disclosure.documentStatus || 'signed'}) — contract send allowed.`, 'dashboard');
      }
    }
    // Document-id recovery: if prepare could not capture the draft's
    // id (the create response carried none and the draft was not yet
    // visible in the list), resolve it NOW from the document list,
    // matched on template name + seller recipient + the prepare-time
    // window. By send time the draft exists in the list (verified live
    // Nov 11 late), so this closes the empty-id dead end. The refusal
    // below stays exactly as it was — no resolved id, no send.
    if (!envelope.documentId) {
      try {
        const res = await resolveEnvelopeDocumentId(token, store, envelope, {});
        if (res.documentId) {
          envelope.documentId = res.documentId;
          envelope.draftResolution = { via: 'list-match-at-send', at: new Date().toISOString() };
          appendEvent(envelope, 'document-id-resolved', `Draft document id ${res.documentId} recovered from the HighLevel document list at send time.`, 'dashboard');
          await writeEnvelope(store, envelope);
        }
      } catch (e) { /* fall through to the refusal — fail closed */ }
    }
    if (!envelope.documentId) return bad('The prepared draft has no document id — re-prepare before sending.');
    if (!senderUserId) return unavailable('ESIGN_SENDER_USER_ID is not set.');
    const ccRecipients = [];
    if (troyContactId) ccRecipients.push({ id: troyContactId, email: OPERATOR.email, imageUrl: '', contactName: OPERATOR.name, firstName: OPERATOR.firstName, lastName: OPERATOR.lastName });
    let sent;
    try {
      sent = await hlJson(token, 'POST', '/proposals/document/send', buildSendDocumentBody({ documentId: envelope.documentId, sentBy: senderUserId, medium: 'email', ccRecipients }));
    } catch (e) { return json(503, { error: 'The contract could not be sent: ' + (e.message || 'unknown error'), hlStatus: e.status || null, hlError: e.body || null }); }
    envelope.state = 'sent';
    envelope.fieldsConfirmedByTroy = true;
    envelope.sentAt = new Date().toISOString();
    envelope.sendResponse = { links: sent.links || [] };
    appendEvent(envelope, 'sent', `Contract sent by email to the seller, Troy CC’d. Signing link available in the envelope. Fields gate: ${gate.mode === 'advisory-confirmed' ? 'advisory — Troy confirmed he checked the Signature fields in HighLevel (the API cannot expose them)' : 'signatures verified via the API'}.`, 'dashboard');
    // Text the seller their HL signing link — email is the delivery
    // channel, SMS is a nudge. Never text a DND/dnc contact.
    let sms = { attempted: false, sent: false, reason: '' };
    try {
      const contact = await hlGetContact(token, envelope.contactId);
      const link = (sent.links || []).find((l) => l && l.recipientId === envelope.contactId);
      // The send-response links carry no url field — the signing URL
      // is constructed from the link's referenceId (see
      // signingUrlForLink). No locale on the send response, so the
      // en-US default applies (all live docs are en-US).
      const linkUrl = link ? signingUrlForLink(link) : '';
      if (!contact) { sms.reason = 'Seller contact could not be re-read; link not texted.'; }
      else if (isSmsDnd(contact)) { sms.reason = 'Seller is DND/dnc — signing link sent by email only, no text.'; }
      else if (!contact.phone) { sms.reason = 'No mobile on file — signing link sent by email only.'; }
      else if (!linkUrl) { sms.reason = 'No signing link was returned to text.'; }
      else {
        sms.attempted = true;
        await hlSendSms(token, envelope.contactId, `Hi ${contactSummary(contact).firstName || 'there'} — your purchase contract for ${envelope.contract.apn || ''} is ready to sign: ${linkUrl} — ${BRAND_NAME}`);
        sms.sent = true;
        appendEvent(envelope, 'sms-link-sent', 'Signing link texted to the seller.', 'dashboard');
      }
    } catch (e) { sms.reason = 'SMS link send failed (email send already succeeded): ' + (e.message || 'unknown error'); }
    envelope.sms = sms;
    await writeEnvelope(store, envelope);
    return ok({ envelope, sms, hlDocumentsUrl: hlDocumentsUrl() });
  }

  // ---- resend: send / re-send an EXISTING HighLevel document from
  // the Contracts page. This is the Contracts-page twin of the sheet's
  // send, for documents that were NOT prepared through the sheet
  // (every one of the 13 live documents — Troy sent them in HL, so
  // no envelope exists for them). The HL call is the same one the
  // sheet uses: POST /proposals/document/send with documentId +
  // sentBy + medium email + Troy CC'd.
  //
  // Safety, in order:
  //  1. Troy's in-page confirm tap is what reaches this branch at
  //     all — the page never calls resend on load, on a timer, or
  //     for more than the one document id in the request. No batch.
  //  2. The document must exist in HL and must not be signed.
  //  3. Drafts (never sent) get the FULL sheet gates via
  //     resendGateDecision: the fields check (verified, or advisory
  //     + Troy's two confirmations that he checked the Signature
  //     fields in HighLevel) and the Ohio SB 155 disclosure check.
  //     Sent/viewed documents get a re-send on the confirm tap
  //     alone — Troy already sent that document once.
  //  4. The send is recorded in the same esign-log Blobs store the
  //     sheet uses: an envelope is adopted when one already holds
  //     this documentId, otherwise one is created for the document
  //     (state from the HL status, price from the seller contact).
  //  5. The SMS nudge mirrors the sheet exactly: the signing link
  //     is texted only when the seller is not DND/dnc, has a phone,
  //     and HL returned a link. A failed text never blocks the email
  //     send, which already succeeded.
  // Sends fail CLOSED when the log cannot be opened (an untracked
  // send must never happen).
  if (action === 'resend' || body.action === 'resend') {
    const documentId = String(body.documentId || '').trim();
    if (!documentId) return bad('A document id is required — resend never starts without one.');
    const store = getLogStore(event);
    if (!store) return unavailable('Signature log is unavailable — cannot send without an audit trail.');
    if (!senderUserId) return unavailable('ESIGN_SENDER_USER_ID is not set — the sender user must be configured before any contract can be sent.');
    let docs = [];
    try { docs = await hlListDocuments(token); } catch (e) { return unavailable('The contract list could not be loaded: ' + (e.message || 'unknown error')); }
    const doc = docs.find((d) => (d.documentId || d._id) === documentId) || null;
    if (!doc) return json(404, { error: 'No document with that id — it may have been deleted.' });
    if (isNativePurchaseTemplate(doc.name)) return nativePurchaseBlock();
    const seller = sellerRecipientOf(doc);
    if (!seller || !seller.id) return bad('This document has no seller recipient with a contact id — it cannot be sent from the Contracts page.');
    let contact = null;
    try { contact = await hlGetContact(token, String(seller.id)); } catch (e) { return unavailable('Seller contact lookup failed: ' + (e.message || 'unknown error')); }
    if (!contact) return json(404, { error: 'No contact found for the seller on this document.' });
    const fieldsCheck = fieldsReadyCheck(doc);
    // Legal gate, same as the sheet send: a draft resend must prove
    // the legal description rendered (or carry Troy's confirmation
    // when the API exposed no values). Already-sent/viewed docs were
    // proven at their first send; drafts were not.
    if (String(doc.status || '').toLowerCase() === 'draft') {
      const legalRaw = customField(contact, FIELD_IDS.legal);
      const legalCheck = contractFields.verifyLegalRendered(doc, legalRaw, customField(contact, FIELD_IDS.apn));
      const legalGate = contractFields.legalGateDecision({ contract: { legal: contractFields.buildLegalDescription(customField(contact, FIELD_IDS.apn), legalRaw) }, legalVerified: legalCheck.mode }, body);
      if (!legalGate.allowed) {
        return json(409, { error: legalGate.error, code: 'legal_not_verified', missing: legalGate.missing || [] });
      }
    }
    const disclosure = await readDisclosureStatus(token, (contactSummary(contact) || {}).state || '', doc.name || '', String(seller.id));
    const gate = resendGateDecision({ doc, fieldsCheck, disclosure, confirmations: body });
    if (!gate.allowed) {
      return json(409, { error: gate.error, code: gate.code || 'resend_blocked', missing: gate.missing || [], disclosure: gate.disclosure || undefined });
    }
    // Adopt or create the envelope for the audit trail.
    const allEnvelopes = await scanEnvelopes(store);
    let envelope = allEnvelopes.find((e) => e && e.documentId === documentId) || null;
    if (!envelope) {
      const price = customField(contact, FIELD_IDS.contractPrice);
      envelope = {
        id: newEnvelopeId(),
        leadId: '',
        contactId: String(seller.id),
        sellerState: (contactSummary(contact) || {}).state || '',
        templateId: '',
        templateName: doc.name || '',
        documentId,
        draftResolution: { via: 'contracts-page-resend', at: new Date().toISOString() },
        state: HL_STATUS_TO_STATE[String(doc.status || '').toLowerCase()] || 'draft',
        contract: { price: (price || '').replace(/[$,\s]/g, ''), emd: '', apn: '', legal: '', county: '', closingDate: '', contractDate: '' },
        signers: buildSigners(contact, doc.name || ''),
        draftRecipients: doc.recipients || [],
        fieldsCheck,
        fieldsConfirmedByTroy: false,
        links: [],
        events: [],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      appendEvent(envelope, 'adopted', 'Contract adopted from the HighLevel document list by the Contracts page (no sheet envelope existed for it).', 'dashboard');
    }
    envelope.fieldsCheck = fieldsCheck;
    envelope.fieldsGateMode = gate.mode;
    const ccRecipients = [];
    if (troyContactId) ccRecipients.push({ id: troyContactId, email: OPERATOR.email, imageUrl: '', contactName: OPERATOR.name, firstName: OPERATOR.firstName, lastName: OPERATOR.lastName });
    let sent;
    try {
      sent = await hlJson(token, 'POST', '/proposals/document/send', buildSendDocumentBody({ documentId, sentBy: senderUserId, medium: 'email', ccRecipients }));
    } catch (e) { return json(503, { error: 'The contract could not be sent: ' + (e.message || 'unknown error'), hlStatus: e.status || null, hlError: e.body || null }); }
    envelope.state = 'sent';
    envelope.fieldsConfirmedByTroy = true;
    envelope.sentAt = new Date().toISOString();
    envelope.sendResponse = { links: sent.links || [] };
    appendEvent(envelope, gate.mode === 'resend' ? 'resent' : 'sent', gate.mode === 'resend'
      ? 'Signing link re-sent by email from the Contracts page to the seller, Troy CC’d (document had already gone out once).'
      : `Contract sent by email from the Contracts page to the seller, Troy CC’d. Fields gate: ${gate.mode === 'send-advisory-confirmed' ? 'advisory — Troy confirmed he checked the Signature fields in HighLevel (the API cannot expose them)' : 'signatures verified via the API'}.`, 'dashboard');
    // Text the seller their HL signing link — email is the delivery
    // channel, SMS is a nudge. Never text a DND/dnc contact.
    let sms = { attempted: false, sent: false, reason: '' };
    try {
      const link = (sent.links || []).find((l) => l && l.recipientId === String(seller.id));
      // Same construction as the send handler (no url field on HL
      // link records); the document's locale sets ?locale=.
      const linkUrl = link ? signingUrlForLink(link, doc.locale) : '';
      if (isSmsDnd(contact)) { sms.reason = 'Seller is DND/dnc — signing link sent by email only, no text.'; }
      else if (!contact.phone) { sms.reason = 'No mobile on file — signing link sent by email only.'; }
      else if (!linkUrl) { sms.reason = 'No signing link was returned to text.'; }
      else {
        sms.attempted = true;
        await hlSendSms(token, String(seller.id), `Hi ${contactSummary(contact).firstName || 'there'} — your purchase contract is ready to sign: ${linkUrl} — ${BRAND_NAME}`);
        sms.sent = true;
        appendEvent(envelope, 'sms-link-sent', 'Signing link texted to the seller.', 'dashboard');
      }
    } catch (e) { sms.reason = 'SMS link send failed (email send already succeeded): ' + (e.message || 'unknown error'); }
    envelope.sms = sms;
    await writeEnvelope(store, envelope);
    return ok({ envelope, sms, state: 'sent', sentAt: envelope.sentAt, hlDocumentsUrl: hlDocumentsUrl() });
  }

  // ---- refresh: poll HL for the envelope's current status. ----
  if (action === 'refresh' || body.action === 'refresh') {
    const envelopeId = body.envelopeId || '';
    if (!envelopeId) return bad('An envelope id is required.');
    const store = getLogStore(event);
    if (!store) return unavailable('Signature log is unavailable.');
    const envelope = await readEnvelope(store, envelopeId);
    if (!envelope) return json(404, { error: 'No envelope with that id.' });
    if (!token) return unavailable('The signing service is not connected.');
    let docs = [];
    try { docs = await hlListDocuments(token); } catch (e) { return unavailable('The contract list could not be loaded: ' + (e.message || 'unknown error')); }
    const doc = docs.find((d) => (d.documentId || d._id) === envelope.documentId) || null;
    if (!doc) return ok({ envelope, hlStatus: 'not-found', hlDocumentsUrl: hlDocumentsUrl(), note: 'The document was not returned in the list — it may have been deleted or the list is paged.' });
    const prev = envelope.state;
    envelope.state = nextEnvelopeState(envelope.state, doc.status);
    envelope.hlStatus = doc.status;
    envelope.hlRecipients = doc.recipients || [];
    if (envelope.state !== prev) appendEvent(envelope, 'status-' + envelope.state, `HighLevel status is now ${doc.status}.`, 'highlevel-poll');
    if ((envelope.state === 'completed' || envelope.state === 'accepted') && !envelope.completionTagged) {
      try {
        await hlAddTags(token, envelope.contactId, ['contract-signed']);
        envelope.completionTagged = true;
        appendEvent(envelope, 'completed', 'All parties signed. HL contact tagged contract-signed.', 'highlevel-poll');
      } catch (e) {
        appendEvent(envelope, 'completed-tag-failed', 'All parties signed, but the contract-signed tag could not be added: ' + (e.message || 'unknown error'), 'highlevel-poll');
      }
    }
    await writeEnvelope(store, envelope);
    return ok({ envelope, hlStatus: doc.status, hlDocumentsUrl: hlDocumentsUrl() });
  }

  return bad('Unknown action. Use action=prepare|send|resend|refresh (POST) or action=status|templates|documents|envelope (GET).');
};

module.exports = {
  handler: exports.handler,
  closingDatePlus30,
  buildLegalDescription,
  customField,
  contactSummary,
  contractFieldCheck,
  buildSigners,
  isSmsDnd,
  isEmailDnd,
  needsDisclosureReminder,
  DISCLOSURE_TEMPLATE_NAME,
  isDisclosureDocName,
  findSignedDisclosure,
  disclosureStatus,
  templateForState,
  fieldsReadyCheck,
  advisoryFieldsCheck,
  fieldsGateDecision,
  nextEnvelopeState,
  appendEvent,
  newEnvelopeId,
  isDuplicate,
  buildSendTemplateBody,
  buildSendDocumentBody,
  signingLinkFor,
  signingUrlForReferenceId,
  signingUrlForLink,
  viewedAtOf,
  hlDocumentsUrl,
  grandTotalAmount,
  contractKind,
  isNativePurchaseTemplate,
  contractKindLabel,
  marketOf,
  docPrice,
  canSendDoc,
  isSignedDoc,
  sendLabelDoc,
  resendGateDecision,
  docIdOf,
  extractCreatedDocumentId,
  matchDraftInList,
  resolveDraftDocument,
  scanEnvelopes,
  usedDocumentIds,
  resolveEnvelopeDocumentId,
  hlErrorText,
  hlListDocuments,
  hlGetContact,
  hlListTemplates,
  attachTemplateNotes,
  TEMPLATE_NOTES,
  enrichDocuments,
  sellerRecipientOf,
  projectDocumentLinks,
  FIELD_IDS,
  KNOWN_TEMPLATES,
  ENVELOPE_STATES,
  HL_LOCATION_ID,
};
