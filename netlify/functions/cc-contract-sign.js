// netlify/functions/cc-contract-sign.js
// Command Center-native purchase-contract signing (Dec 8, 2026).
//
// Why this exists: the old purchase send path created a HighLevel
// template document for ONE contact and let that template own the
// signature fields. On the Jacksonville contract that produced two
// fields both assigned to the combined seller name, one of them on the
// Buyer line, with pre-printed dates — even though the corrected
// Command Center agreement text had Seller 1 / Seller 2 / Paula blocks.
// Purchase agreements therefore no longer use that field model.
//
// This function stores the exact rendered agreement text plus explicit
// signer records:
//   seller1 (required), seller2 (optional), buyer = Paula Thomas.
// The public signing link can complete seller roles only. Paula's buyer
// role is reserved and cannot be signed through the seller link.
// Dates start blank and are entered by each signer. A test envelope is
// hard-locked to Troy's email; request data cannot redirect it.
'use strict';

const crypto = require('crypto');
const https = require('https');
const { refreshAccessToken } = require('./gmail-token.js');
const libClient = require('./lib-client');
const telnyxLib = require('./telnyx-lib');
const contractStyle = require('../../assets/contract-style.js');
const { contractPdf } = require('./contract-pdf.js');

let blobs = null;
try { blobs = require('@netlify/blobs'); } catch (e) { blobs = null; }

const COOKIE_NAME = 'lm_auth';
const STORE_NAME = 'cc-contract-signing';
const OPERATOR = libClient.defaultOperator();
const BUYER_SIGNER_NAME = libClient.defaultBuyerSignerName();
const COMPANY_NAME = libClient.defaultCompanyName();
const PURCHASE_TEMPLATE_NAMES = new Set([
  'AGREEMENT TO PURCHASE REAL ESTATE FLORIDA',
  'AGREEMENT TO PURCHASE REAL ESTATE IN',
  'AGREEMENT TO PURCHASE REAL ESTATE NC',
  'AGREEMENT TO PURCHASE REAL ESTATE  NC',
  'AGREEMENT TO PURCHASE REAL ESTATE KC',
  'AGREEMENT TO PURCHASE REAL ESTATE OH',
  'BACK UP',
  // Alabama purchase (Dec 8, 2026 — Troy: EVERY market sends the
  // signing link by SMS to the seller's cell, Alabama included).
  'ALABAMA PURCHASE AGREEMENT',
  'REAL ESTATE PURCHASE AND SALE AGREEMENT (STATE OF ALABAMA)',
]);
// Non-purchase documents that ride the same CC-native signing link
// (SMS + email) instead of the old HighLevel email path.
const GENERIC_TEMPLATE_KINDS = {
  'ALABAMA ASSIGNMENT': 'assignment',
  'ASSIGNMENT OF REAL ESTATE PURCHASE AND SALE AGREEMENT': 'assignment',
  'ASSIGNMENT AGREEMENT TO BUYER': 'assignment',
  'ASSIGNMENT AGREEMENT TO BUYER — FINAL': 'assignment',
  'ALABAMA NOTICE OF ASSIGNMENT': 'notice',
  'NOTICE OF ASSIGNMENT OF EQUITABLE INTEREST': 'notice',
  // Dec 10, 2026: the Contracts page corrected the spelling, so the
  // corrected name must be a known template here too — templateKind's
  // /DISCLOSURE/ rule already kinds it, but isKnownTemplate reads
  // this map only. The misspelled key stays as an alias for any
  // record still carrying the old name.
  'WHOLESALER DISCLOSURE STATEMENT OH': 'disclosure',
  'WHOSALER DISCLOSURE STATEMENT OH': 'disclosure',
  'REAL ESTATE AGREEMENT ADDENDUM': 'addendum',
};
function templateKind(templateName) {
  const n = cleanStr(templateName, 160).toUpperCase();
  if (PURCHASE_TEMPLATE_NAMES.has(n)) return 'purchase';
  if (GENERIC_TEMPLATE_KINDS[n]) return GENERIC_TEMPLATE_KINDS[n];
  // Nationwide-automatic (Troy, Dec 8, 2026 ~5:49 PM): ANY new
  // market/state template inherits SMS+email signing by default —
  // kind is read from the template name's own words, never from a
  // hardcoded market list, so a new state needs zero send-route
  // wiring. Unknown names still ride the signing link as a generic
  // document (full-text + signer + merge-field validation applies).
  if (/NOTICE OF ASSIGNMENT/.test(n)) return 'notice';
  if (/ASSIGNMENT/.test(n)) return 'assignment';
  if (/DISCLOSURE/.test(n)) return 'disclosure';
  if (/ADDENDUM/.test(n)) return 'addendum';
  if (/PURCHASE|BACK\s*UP/.test(n)) return 'purchase';
  return n ? 'document' : '';
}
function isKnownTemplate(templateName) {
  const n = cleanStr(templateName, 160).toUpperCase();
  return PURCHASE_TEMPLATE_NAMES.has(n) || Boolean(GENERIC_TEMPLATE_KINDS[n]);
}
// TEST hard lock (Dec 8, 2026): a test signing document may ONLY go
// to Troy / Paula / Halima, and only with TEST markers in the data,
// so the attorney-gate test bypass can never fire on a real seller.
const TEST_RECIPIENTS = [
  { name: 'Troy Thomas', email: 'troy00152@gmail.com', phone: '2035657810' },
  { name: 'Paula Thomas', email: 'paula22571@yahoo.com', phone: '2034196726' },
  { name: 'Halima Hutchinson', email: 'halimahutchinson@gmail.com', phone: '2523243038' },
];
function digits(v) { return String(v || '').replace(/\D/g, '').replace(/^1(?=\d{10}$)/, ''); }
function isTestData(o) {
  const hay = [o.seller1Name, o.sellerName, o.propertyAddress, o.legalDescription, o.contractText].join(' ');
  return /\bTEST\b/i.test(hay);
}
function testRecipientOk(email, phone) {
  const e = cleanStr(email, 200).toLowerCase(); const ph = digits(phone);
  return TEST_RECIPIENTS.some((r) => (e && r.email === e) || (ph && r.phone === ph));
}
const MARKET_BY_TEMPLATE = [
  [/FLORIDA/, 'florida'], [/\bIN\b|INDIANA/, 'indianapolis'], [/\bNC\b|CAROLINA/, 'carolina'],
  [/\bKC\b|KANSAS/, 'kansascity'], [/\bOH\b|OHIO/, 'cleveland'], [/ALABAMA/, 'alabama'],
];
function marketForTemplate(templateName, market) {
  // Any market slug is accepted as-is (new markets inherit signing
  // automatically); known template names still map to their pool.
  const m = cleanStr(market, 40).toLowerCase().replace(/[^a-z0-9]+/g, '');
  if (m) return m;
  const n = cleanStr(templateName, 160).toUpperCase();
  for (const [re, mk] of MARKET_BY_TEMPLATE) if (re.test(n)) return mk;
  return 'nationwide';
}
// Sender for a signing text: the market's own pool when it has
// numbers, otherwise ANY owned pool number — a new market/state
// with no purchased pool still texts the link, never email-only.
function resolveSender(market) {
  try { return telnyxLib.pickSender(market); } catch (e) { /* fall through */ }
  for (const mk of Object.keys(telnyxLib.SENDER_POOLS || {})) {
    try { return telnyxLib.pickSender(mk); } catch (e) { /* empty pool */ }
  }
  throw new Error('No owned sender numbers configured in any market pool.');
}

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

function cleanStr(v, max) {
  const s = String(v == null ? '' : v).trim();
  return s.length > max ? s.slice(0, max) : s;
}
function normalizeName(v) {
  return cleanStr(v, 160).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}
function isBusinessName(name) {
  return /\b(llc|inc|corp|company|co|trust|estate|holdings|properties|group|llp|pllc)\b/i.test(String(name || ''));
}
// Split only an unambiguous two-person combined name. Business names and
// three-part strings are never guessed into co-sellers.
function splitSellerNames(sellerName, coSellerName) {
  let seller1 = cleanStr(sellerName, 160);
  let seller2 = cleanStr(coSellerName, 160);
  if (!seller2 && seller1) {
    const parts = seller1.split(/\s+and\s+/i).map((p) => p.trim()).filter(Boolean);
    if (parts.length === 2 && !isBusinessName(parts[0]) && !isBusinessName(parts[1])) {
      seller1 = parts[0];
      seller2 = parts[1];
    }
  }
  return { seller1, seller2 };
}
function signatureSection(text) {
  const s = String(text || '');
  const idx = s.search(/SIGNATURES\s*&\s*EXECUTION/i);
  if (idx >= 0) return s.slice(idx);
  // Alabama purchase: signature blocks follow IN WITNESS WHEREOF.
  const al = s.search(/IN WITNESS WHEREOF/i);
  return al >= 0 ? s.slice(al) : '';
}
function hasBlankDateNear(text, startIndex) {
  const slice = String(text || '').slice(Math.max(0, startIndex), startIndex + 500);
  return /Date:\s*_{3,}/i.test(slice);
}
// The agreement text is the document of record. Refuse to mint a link
// unless its signature blocks prove the exact field assignment Troy
// ordered. This is intentionally strict: a wrong contract must fail
// closed before a seller ever sees it.
function validateSigningDocument(input) {
  const o = input || {};
  const templateName = cleanStr(o.templateName, 160).toUpperCase();
  const text = String(o.contractText || '');
  const sellers = splitSellerNames(o.seller1Name || o.sellerName, o.seller2Name || o.coSellerName);
  const buyerName = cleanStr(o.buyerName || BUYER_SIGNER_NAME, 160);
  const errors = [];
  const kind = templateKind(templateName);
  const genericState = !isKnownTemplate(templateName); // new state: blank Seller 2 / LLC-only Buyer allowed
  if (!kind) errors.push('A template name is required for Command Center signing.');
  if (kind && kind !== 'purchase') {
    if (!sellers.seller1) errors.push('Signer 1 name is required.');
    if (text.length < 500) errors.push('The full rendered document text is required.');
    if (text.length > 120000) errors.push('The document text is too large.');
    if (/\$\$/.test(text)) errors.push('The document contains a "$$" money typo.');
    if (/\{\{\s*(contact|user|custom_values)\./i.test(text)) errors.push('The document still contains an unfilled merge field.');
    if (/\[Insert [^\]]+\]/.test(text)) errors.push('The document still contains an unfilled [Insert …] field.');
    return { ok: errors.length === 0, errors, sellers, buyerName, templateName, kind };
  }
  if (!sellers.seller1) errors.push('Seller 1 name is required.');
  if (sellers.seller2 && normalizeName(sellers.seller1) === normalizeName(sellers.seller2)) errors.push('Seller 1 and Seller 2 must be different people.');
  if (normalizeName(buyerName) !== normalizeName(BUYER_SIGNER_NAME)) errors.push('Buyer signer must be ' + BUYER_SIGNER_NAME + '.');
  if (text.length < 1000) errors.push('The full rendered agreement text is required.');
  if (text.length > 120000) errors.push('The agreement text is too large.');
  if (/\$\$/.test(text)) errors.push('The agreement contains a "$$" money typo.');
  if (/\{\{\s*(contact|user|custom_values)\./i.test(text)) errors.push('The agreement still contains an unfilled merge field.');
  if (/deadline|october\s+16/i.test(text)) errors.push('The agreement contains forbidden deadline language.');
  const sig = signatureSection(text);
  if (!sig) errors.push('The agreement has no signature section.');
  const seller1Idx = sig.search(/Seller\s*1\s*:/i);
  const seller2Idx = sig.search(/Seller\s*2\s*:/i);
  const buyerIdx = Math.max(sig.search(/BUYER\s*:/i), sig.toUpperCase().lastIndexOf('BUYER:'));
  if (seller1Idx < 0) errors.push('Seller 1 signature block is missing.');
  if (sellers.seller2 && seller2Idx < 0) errors.push('Seller 2 signature block is missing.');
  if (!sellers.seller2 && seller2Idx >= 0 && !(genericState || /ALABAMA/.test(templateName))) errors.push('Seller 2 block exists but no Seller 2 signer was supplied.');
  if (buyerIdx < 0) errors.push('Buyer signature block is missing.');
  if (seller1Idx >= 0 && sellers.seller1 && !sig.slice(seller1Idx, seller1Idx + 500).toLowerCase().includes(sellers.seller1.toLowerCase())) {
    errors.push('Seller 1 block does not name Seller 1.');
  }
  if (seller2Idx >= 0 && sellers.seller2 && !sig.slice(seller2Idx, seller2Idx + 500).toLowerCase().includes(sellers.seller2.toLowerCase())
      && !(genericState || /ALABAMA/.test(templateName))) {
    errors.push('Seller 2 block does not name Seller 2.');
  }
  if (buyerIdx >= 0) {
    const buyerBlock = sig.slice(buyerIdx, buyerIdx + 700).split(/\nSELLER\s*[12]?\s*:/i)[0];
    if (!/FITNESS LEAD MACHINE LLC/i.test(buyerBlock)) errors.push('Buyer block does not name Fitness Lead Machine LLC.');
    if (!buyerBlock.toLowerCase().includes(BUYER_SIGNER_NAME.toLowerCase()) && !(genericState || /ALABAMA/.test(templateName))) errors.push('Buyer block does not reserve the line for ' + BUYER_SIGNER_NAME + '.');
    if (sellers.seller1 && buyerBlock.toLowerCase().includes(sellers.seller1.toLowerCase())) errors.push('Seller 1 name appears in the Buyer block.');
    if (sellers.seller2 && buyerBlock.toLowerCase().includes(sellers.seller2.toLowerCase())) errors.push('Seller 2 name appears in the Buyer block.');
  }
  const dateLines = sig.match(/Date:\s*[^\n]*/gi) || [];
  if (!dateLines.length || dateLines.some((line) => !/Date:\s*_{3,}\s*$/i.test(line.trim()))) {
    errors.push('Every signature date must start blank for the signer to fill in.');
  }
  if (seller1Idx >= 0 && !hasBlankDateNear(sig, seller1Idx)) errors.push('Seller 1 date line is not blank.');
  if (seller2Idx >= 0 && !hasBlankDateNear(sig, seller2Idx)) errors.push('Seller 2 date line is not blank.');
  if (buyerIdx >= 0 && !hasBlankDateNear(sig, buyerIdx)) errors.push('Buyer date line is not blank.');
  const legal = cleanStr(o.legalDescription, 1000);
  if (!legal) errors.push('Legal description is required before a purchase contract can be sent.');
  else if (!text.includes(legal) && !legal.split(/[()]/).filter((x)=>x.trim().length>3).every((part)=>text.includes(part.trim()))) errors.push('Legal description is not rendered in the contract text.');
  if (/\bOH\b/.test(templateName) && o.ohioDisclosureConfirmed !== true) {
    errors.push('Ohio purchase contract is blocked until the signed wholesaler disclosure is confirmed on file.');
  }
  return { ok: errors.length === 0, errors, sellers, buyerName, templateName, kind };
}
function makeSigners(sellers, kind) {
  const label1 = kind === 'assignment' ? 'Assignee' : kind === 'notice' ? 'Seller (acknowledgment)' : kind === 'disclosure' || kind === 'addendum' ? 'Seller' : 'Seller 1';
  const signers = [{
    role: 'seller1', label: label1, name: sellers.seller1,
    status: 'pending', typedName: '', signatureDataUrl: '', signedDate: '', signedAt: '',
  }];
  if (sellers.seller2) {
    signers.push({
      role: 'seller2', label: 'Seller 2', name: sellers.seller2,
      status: 'pending', typedName: '', signatureDataUrl: '', signedDate: '', signedAt: '',
    });
  }
  signers.push({
    role: 'buyer', label: 'Buyer — Fitness Lead Machine LLC', name: BUYER_SIGNER_NAME,
    status: 'reserved', typedName: '', signatureDataUrl: '', signedDate: '', signedAt: '',
  });
  return signers;
}
function documentStatus(doc) {
  const signers = (doc && doc.signers) || [];
  const sellers = signers.filter((s) => s.role === 'seller1' || s.role === 'seller2');
  const buyer = signers.find((s) => s.role === 'buyer');
  if (buyer && buyer.status === 'signed' && sellers.length && sellers.every((s) => s.status === 'signed')) return 'completed';
  if (sellers.length && sellers.every((s) => s.status === 'signed')) return 'sellers-signed';
  if (sellers.some((s) => s.status === 'signed')) return 'partially-signed';
  if (doc && doc.viewedAt) return 'viewed';
  return 'sent';
}
function publicDocument(doc) {
  return {
    id: doc.id,
    test: doc.test === true,
    templateName: doc.templateName,
    kind: doc.kind || templateKind(doc.templateName || '') || 'purchase',
    propertyAddress: doc.propertyAddress || '',
    contractText: doc.contractText,
    signers: (doc.signers || []).map((s) => ({
      role: s.role, label: s.label, name: s.name, status: s.status,
      signedDate: s.signedDate || '', signedAt: s.signedAt || '',
      signatureDataUrl: s.status === 'signed' ? (s.signatureDataUrl || '') : '',
      typedName: s.status === 'signed' ? (s.typedName || '') : '',
    })),
    status: documentStatus(doc),
    createdAt: doc.createdAt,
    expiresAt: doc.expiresAt,
    viewedAt: doc.viewedAt || '',
  };
}
function adminDocument(doc) {
  return Object.assign(publicDocument(doc), {
    recipientEmail: doc.recipientEmail || '',
    recipientPhone: doc.recipientPhone || '',
    kind: doc.kind || 'purchase',
    sms: doc.sms || null,
    sourceDocumentId: doc.sourceDocumentId || '',
    sellerContactId: doc.sellerContactId || '',
    price: doc.price || '',
    legalDescription: doc.legalDescription || '',
    updatedAt: doc.updatedAt || doc.createdAt,
    email: doc.email || null,
    completionEmail: doc.completionEmail || null,
    events: doc.events || [],
  });
}
function applySignature(doc, input, nowIso) {
  const o = input || {};
  const role = cleanStr(o.role, 30);
  if (role !== 'seller1' && role !== 'seller2') {
    return { ok: false, status: 403, error: 'This signing link can complete Seller 1 and Seller 2 only. The Buyer line is reserved for ' + BUYER_SIGNER_NAME + '.' };
  }
  const signer = (doc.signers || []).find((s) => s.role === role);
  if (!signer) return { ok: false, status: 404, error: 'That seller signer is not on this contract.' };
  if (signer.status === 'signed') return { ok: false, status: 409, error: signer.label + ' has already signed.' };
  if (o.consent !== true) return { ok: false, status: 400, error: 'Consent to sign electronically is required.' };
  const typedName = cleanStr(o.typedName, 160);
  if (normalizeName(typedName) !== normalizeName(signer.name)) {
    return { ok: false, status: 400, error: 'Type the exact name shown for ' + signer.label + ': ' + signer.name + '.' };
  }
  const signedDate = cleanStr(o.signedDate, 20);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(signedDate) || Number.isNaN(Date.parse(signedDate + 'T12:00:00Z'))) {
    return { ok: false, status: 400, error: 'Enter the signing date.' };
  }
  const signatureDataUrl = String(o.signatureDataUrl || '');
  if (!/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(signatureDataUrl) || signatureDataUrl.length > 450000) {
    return { ok: false, status: 400, error: 'Draw your signature in the signature box.' };
  }
  signer.status = 'signed';
  signer.typedName = typedName;
  signer.signatureDataUrl = signatureDataUrl;
  signer.signedDate = signedDate;
  signer.signedAt = nowIso || new Date().toISOString();
  signer.ip = cleanStr(o.ip, 80);
  signer.userAgent = cleanStr(o.userAgent, 300);
  doc.updatedAt = signer.signedAt;
  doc.events = Array.isArray(doc.events) ? doc.events : [];
  doc.events.push({ at: signer.signedAt, action: role + '-signed', detail: signer.label + ' signed and dated ' + signedDate + '.' });
  return { ok: true, signer, status: documentStatus(doc) };
}
// Plain-text record (kept for the audit trail / tests — the email
// and download are the PDF now). Even here a signed line is never
// blank: it names who signed it, with the date they entered.
function signedContractText(doc) {
  const signers = (doc && doc.signers) || [];
  const paper = contractStyle.applySignatures(String((doc && doc.contractText) || ''), signers)
    .replace(/\u0002SIG:([a-z0-9]+)\u0003/g, (m, role) => {
      const sg = contractStyle.signerByRole(signers, role) || {};
      return '[Electronically signed: ' + (sg.typedName || sg.name || role) + ']';
    });
  return [paper, ''].concat(contractStyle.signatureRecordLines(doc)).join('\n');
}
function signedPdfName(doc) {
  const slug = String((doc && doc.propertyAddress) || (doc && doc.templateName) || 'contract')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'contract';
  return (doc && doc.test ? 'TEST-' : '') + 'signed-contract-' + slug + '.pdf';
}
// The signed-copy email Troy actually needs (Dec 11, 2026): who
// signed, when, what is next and exactly where Paula signs — with
// the real PDF attached, signatures on the lines. Never a bare .txt
// with blank lines again.
function signedCopyEmail(doc, origin, opts) {
  const status = documentStatus(doc);
  const signers = (doc && doc.signers) || [];
  const where = doc.propertyAddress || doc.templateName || 'the contract';
  const link = String(origin || 'https://leadmachineapp.com') + '/contracts.html?doc=' + encodeURIComponent(doc.id || '');
  const lines = [];
  if (opts && opts.corrected) lines.push('CORRECTED COPY — layout only: each signature now sits on its own line and no signer block splits across pages. Nobody re-signed; the stored signatures, dates and timestamps are unchanged. Use this PDF and ignore the earlier signed copy.', '');
  lines.push(status === 'completed'
    ? 'The contract for ' + where + ' is FULLY SIGNED. The signed PDF is attached — every signature is on its own line with the date that signer entered.'
    : 'The sellers have signed the contract for ' + where + '. The signed PDF is attached — their own signatures are on their lines with the dates they entered.');
  lines.push('');
  for (const sg of signers) {
    lines.push(sg.label + ': ' + sg.name + (sg.status === 'signed'
      ? ' — SIGNED ' + contractStyle.formatSignedDate(sg.signedDate)
      : ' — not yet signed'));
  }
  lines.push('');
  if (status === 'completed') {
    lines.push('Next: this fully signed PDF is the copy for the title company. It is also stored in the Command Center:');
  } else {
    lines.push('Next: Paula Thomas signs the reserved Buyer line. Open this exact contract in the Command Center — the "Paula Thomas — Buyer line" box is right on the document, above the agreement:');
  }
  lines.push(link);
  lines.push('');
  lines.push('Document ID: ' + doc.id);
  return {
    subject: (doc.test ? 'TEST — ' : '') + ((opts && opts.corrected) ? 'Corrected copy — ' : '') + (status === 'completed' ? 'Fully signed contract' : 'Seller signatures complete') +
      (doc.propertyAddress ? ' — ' + doc.propertyAddress : ''),
    body: lines.join('\n'),
    attachmentName: signedPdfName(doc),
  };
}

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
  return Boolean(secret && (cookieValid(event, secret) || bearerValid(event, secret)));
}
function getStore(event) {
  if (!blobs) return null;
  try {
    if (event && typeof blobs.connectLambda === 'function') blobs.connectLambda(event);
    // NEVER request strong consistency (Dec 5, 2026 lesson, re-proven
    // Dec 8 on this function): production has no uncachedEdgeURL, so a
    // strong-consistency store throws BlobsConsistencyError on every
    // read/write and the function 502s. Eventual consistency only.
    return blobs.getStore(STORE_NAME);
  } catch (e) {
    return null;
  }
}
function tokenHash(token) {
  return crypto.createHash('sha256').update(String(token || '')).digest('hex');
}
function docKey(token) { return 'doc-' + tokenHash(token) + '.json'; }
async function readDocByToken(store, token) {
  if (!/^[A-Za-z0-9_-]{32,}$/.test(String(token || ''))) return null;
  const raw = await store.get(docKey(token), { type: 'text' });
  if (!raw) return null;
  try { return JSON.parse(raw); } catch (e) { return null; }
}
async function writeDoc(store, token, doc) {
  const copy = Object.assign({}, doc); delete copy._key;
  await store.set(docKey(token), JSON.stringify(copy));
}
async function writeDocByKey(store, key, doc) {
  const copy = Object.assign({}, doc); delete copy._key;
  await store.set(key, JSON.stringify(copy));
}
async function listDocs(store) {
  const out = [];
  const keys = await store.list({ prefix: 'doc-' });
  for (const k of (keys && keys.blobs ? keys.blobs : keys || [])) {
    const key = typeof k === 'string' ? k : k.key;
    if (!key) continue;
    const raw = await store.get(key, { type: 'text' });
    if (!raw) continue;
    try { const parsed = JSON.parse(raw); parsed._key = key; out.push(parsed); } catch (e) { /* skip unreadable */ }
  }
  out.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
  return out;
}
function siteOrigin(event) {
  const headers = event.headers || {};
  const host = headers.host || headers.Host || 'leadmachineapp.com';
  const proto = headers['x-forwarded-proto'] || 'https';
  return proto + '://' + host;
}
function signingUrl(event, token) {
  return siteOrigin(event) + '/sign.html?token=' + encodeURIComponent(token);
}

function postJson(urlStr, { headers = {}, body = '' }) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const req = https.request({
      method: 'POST', hostname: u.hostname, path: u.pathname + u.search,
      headers: { 'Content-Type': 'application/json', ...headers },
    }, (res) => {
      let text = '';
      res.on('data', (c) => { text += c; if (text.length > 1000000) req.destroy(new Error('Response too large')); });
      res.on('end', () => resolve({ status: res.statusCode, text }));
    });
    req.on('error', reject);
    req.setTimeout(15000, () => req.destroy(new Error('Request timed out')));
    req.write(body);
    req.end();
  });
}
function base64url(str) {
  return Buffer.from(str, 'utf8').toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function mimeHeader(v) {
  const s = String(v || '').replace(/[\r\n]+/g, ' ').trim();
  return /^[\x20-\x7e]*$/.test(s) ? s : '=?UTF-8?B?' + Buffer.from(s, 'utf8').toString('base64') + '?=';
}
/* Dec 10, 2026 — Troy: seller emails must land in the mailbox as
   "Direct Property Buyers", not his bare Gmail ("that's what I want
   them to see, the direct property buyers and not my personal
   email"). The From header now carries the company display name.
   HONEST LIMIT: the address underneath is still the operator Gmail
   if a seller taps the details — truly hiding it needs the domain
   send (Direct Property Buyers <offers@mail.directpropertybuyersllc.com>
   via Mailgun), which waits on the Mailgun key in Netlify. */
function fromHeader() {
  return 'From: "' + String(COMPANY_NAME || 'Direct Property Buyers').replace(/["\r\n]/g, '') + '" <' + OPERATOR.email + '>';
}
async function gmailSend({ to, subject, body, attachmentName, attachmentText, attachmentBuffer, attachmentType }) {
  const accessToken = await refreshAccessToken({
    clientId: process.env.GMAIL_CLIENT_ID,
    clientSecret: process.env.GMAIL_CLIENT_SECRET,
    refreshToken: process.env.GMAIL_REFRESH_TOKEN,
    postJsonImpl: (url, opts) => postJson(url, opts),
  });
  if (accessToken === null) return { sent: false, reason: 'Gmail is not connected in Netlify. Nothing was emailed.' };
  let raw;
  if (attachmentName && (attachmentText != null || Buffer.isBuffer(attachmentBuffer))) {
    const boundary = 'cc-sign-' + crypto.randomBytes(12).toString('hex');
    raw = [
      fromHeader(),
      'To: ' + to,
      'Subject: ' + mimeHeader(subject),
      'MIME-Version: 1.0',
      'Content-Type: multipart/mixed; boundary="' + boundary + '"',
      '',
      '--' + boundary,
      'Content-Type: text/plain; charset="UTF-8"',
      '',
      body,
      '',
      '--' + boundary,
      'Content-Type: ' + (attachmentType || 'text/plain; charset="UTF-8"') + '; name="' + attachmentName + '"',
      'Content-Disposition: attachment; filename="' + attachmentName + '"',
      'Content-Transfer-Encoding: base64',
      '',
      (Buffer.isBuffer(attachmentBuffer) ? attachmentBuffer : Buffer.from(attachmentText, 'utf8')).toString('base64').replace(/(.{76})/g, '$1\r\n'),
      '--' + boundary + '--',
      '',
    ].join('\r\n');
  } else {
    raw = [
      fromHeader(),
      'To: ' + to,
      'Subject: ' + mimeHeader(subject),
      'Content-Type: text/plain; charset="UTF-8"',
      '',
      body,
    ].join('\r\n');
  }
  const res = await postJson('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
    headers: { Authorization: 'Bearer ' + accessToken },
    body: JSON.stringify({ raw: base64url(raw) }),
  });
  if (res.status < 200 || res.status >= 300) {
    return { sent: false, reason: 'Gmail refused the send (HTTP ' + res.status + '). Nothing was emailed.' };
  }
  let parsed = {};
  try { parsed = JSON.parse(res.text); } catch (e) { parsed = {}; }
  return { sent: true, messageId: parsed.id || null };
}
async function sendSignedCopyEmail(doc, event, opts) {
  const mail = signedCopyEmail(doc, siteOrigin(event), opts);
  return Object.assign({ to: OPERATOR.email, subject: mail.subject, at: new Date().toISOString() },
    await gmailSend({
      to: OPERATOR.email, subject: mail.subject, body: mail.body,
      attachmentName: mail.attachmentName, attachmentType: 'application/pdf',
      attachmentBuffer: contractPdf(doc),
    }));
}
function signingEmail(doc, url) {
  const subject = doc.test
    ? 'TEST — Command Center contract signing link for Troy to review'
    : 'Direct Property Buyers — purchase contract ready to sign' + (doc.propertyAddress ? ' — ' + doc.propertyAddress : '');
  const body = [
    doc.test ? 'TEST ONLY — this is not a seller contract and signing it does not create a deal.' : 'Hello,',
    '',
    doc.supersedesPrevious ? 'Please ignore the earlier signing link — it had the signature fields set up wrong. Use this corrected contract link instead:' : 'Your purchase contract is ready to review and sign here:',
    url,
    '',
    'Seller 1 and Seller 2 each have their own signature line and date line. The Buyer line is reserved for Paula Thomas of Fitness Lead Machine LLC.',
    '',
    COMPANY_NAME,
  ].join('\n');
  return { subject, body };
}

async function sendSigningSms(doc, url, smsImpl) {
  const at = new Date().toISOString();
  const to = doc.recipientPhone || '';
  if (!to) return { attempted: false, sent: false, at, reason: 'No mobile on file — signing link sent by email only.' };
  const first = String(((doc.signers || [])[0] || {}).name || 'there').split(' ')[0];
  const body = (doc.test ? 'TEST — ' : '') + 'Hi ' + first + ' — your ' + (doc.kind === 'purchase' ? 'purchase contract' : 'document') + (doc.propertyAddress ? ' for ' + doc.propertyAddress : '') + ' is ready to review and sign: ' + url + ' — Direct Property Buyers';
  try {
    const from = resolveSender(doc.market);
    const send = smsImpl || ((opts) => telnyxLib.sendSms(opts));
    const msg = await send({ to, body, market: doc.market, from });
    return { attempted: true, sent: true, at, to, from, messageId: (msg && msg.id) || null };
  } catch (e) {
    return { attempted: true, sent: false, at, to, reason: 'SMS link send failed: ' + String((e && e.message) || e) };
  }
}

// NO text letterhead on contracts (Troy, Dec 10, 2026 11:41 PM ET:
// "Want that text letter head off too"). The template sources no
// longer carry it; this strips ONLY that exact known three-line
// prefix (brand / tagline / buyers-only phone, with or without
// markdown bold) when a signing document is created, so a cached
// page can never mint a signing link or signed copy with the
// letterhead on it. Body wording, fees, and any phone inside the
// agreement itself are untouched. Documents created before this
// change keep the text they were created with.
function stripContractLetterhead(text) {
  return String(text || '').replace(
    /^(?:\*\*)?Direct Property Buyers(?:\*\*)?\r?\nWe Buy Houses — Cash, As-Is\r?\n\(203\) 565-7810\r?\n+/,
    '');
}
// Paula signs, no Troy name/number (Troy, Dec 11, 2026 12:03 AM ET:
// "Take my name off and the number Paula Thomas goes their"). Exact
// signer phrase + a line that is only the old 860 number, applied at
// signing-document creation so even a cached page or an older stored
// text mints a clean document (and signed copy). Existing stores are
// never rewritten; the display styler carries the same backstop.
function stripTroySigner(text) {
  return String(text || '')
    .split('Troy Thomas, Authorized Representative').join('Paula Thomas, Authorized Representative')
    .replace(/^[ \t]*(?:\+?1[\s.-]?)?\(?860\)?[\s.-]?452[\s.-]?6497[ \t]*\n?/gm, '');
}
// A signing document can never be minted with a signer/date merge
// token on the paper (Troy Dec 11, 2026 live check): {{user.name}}
// is ALWAYS Paula Thomas, never whoever is logged in, and
// {{right_now.date}} is a BLANK line the signer fills in, never a
// pre-filled date. The Contracts page already fills Paula in
// fillTokens; this is the server backstop for a cached page or an
// older stored text.
function paperTokens(text) {
  return String(text || '')
    .replace(/\{\{\s*user\.name\s*\}\}/g, 'Paula Thomas')
    .replace(/\{\{\s*right_now\.date\s*\}\}/g, '______________');
}
async function createDocument(event, store, body, opts) {
  const o = opts || {};
  body = Object.assign({}, body, { contractText: paperTokens(stripTroySigner(stripContractLetterhead(body && body.contractText))) });
  const test = o.test === true || body.test === true;
  const validation = validateSigningDocument(body);
  if (!validation.ok) return { error: bad('Contract signing document is not correct — nothing was created or sent.', { errors: validation.errors }) };
  let recipientEmail = cleanStr(body.recipientEmail, 200).toLowerCase();
  const recipientPhone = cleanStr(body.recipientPhone, 40);
  if (test) {
    if (!isTestData(body)) return { error: bad('TEST signing documents must carry TEST markers in the seller/property/legal data.') };
    if (!testRecipientOk(recipientEmail, recipientPhone)) return { error: bad('TEST signing documents can only go to Troy, Paula, or Halima.') };
    if (!recipientEmail) recipientEmail = OPERATOR.email;
  } else if (isTestData(body) && /TEST ONLY/i.test(String(body.legalDescription || '') + ' ' + String(body.contractText || ''))) {
    return { error: bad('This document carries TEST ONLY markers — it cannot be sent as a real contract.') };
  }
  if (body.emailLink === true && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipientEmail)) {
    return { error: bad('A valid recipient email is required to email the signing link.') };
  }
  const token = crypto.randomBytes(32).toString('base64url');
  const now = new Date();
  const doc = {
    id: 'ccsign-' + crypto.randomBytes(12).toString('hex'),
    test,
    templateName: validation.templateName,
    propertyAddress: cleanStr(body.propertyAddress, 300),
    price: cleanStr(body.price, 80),
    legalDescription: cleanStr(body.legalDescription, 1000),
    contractText: String(body.contractText),
    signers: makeSigners(validation.sellers, validation.kind),
    recipientEmail,
    recipientPhone,
    kind: validation.kind,
    market: marketForTemplate(validation.templateName, body.market),
    sourceDocumentId: cleanStr(body.sourceDocumentId, 120),
    supersedesPrevious: body.supersedesPrevious === true,
    sellerContactId: cleanStr(body.sellerContactId, 120),
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000).toISOString(),
    viewedAt: '',
    email: null,
    completionEmail: null,
    events: [{ at: now.toISOString(), action: 'created', detail: test ? 'TEST signing document created for Troy only.' : 'Command Center signing document created.' }],
  };
  await writeDoc(store, token, doc);
  const url = signingUrl(event, token);
  if (body.emailLink === true) {
    const mail = signingEmail(doc, url);
    try {
      doc.email = Object.assign({ to: recipientEmail, subject: mail.subject, at: new Date().toISOString() }, await gmailSend({ to: recipientEmail, subject: mail.subject, body: mail.body }));
    } catch (e) {
      doc.email = { to: recipientEmail, subject: mail.subject, at: new Date().toISOString(), sent: false, reason: String((e && e.message) || e) };
    }
    doc.events.push({ at: doc.email.at, action: doc.email.sent ? 'link-emailed' : 'link-email-failed', detail: doc.email.sent ? 'Signing link emailed from Troy Gmail to ' + recipientEmail + '.' : doc.email.reason });
    await writeDoc(store, token, doc);
  }
  if (body.smsLink === true) {
    doc.sms = await sendSigningSms(doc, url, o.smsImpl);
    doc.events.push({ at: doc.sms.at, action: doc.sms.sent ? 'link-texted' : 'link-sms-failed', detail: doc.sms.sent ? 'Signing link texted to ' + recipientPhone + ' from ' + doc.sms.from + '.' : doc.sms.reason });
    await writeDoc(store, token, doc);
  }
  return { doc, token, url };
}

exports.handler = async (event) => {
  if ((event.httpMethod || 'GET') === 'OPTIONS') return ok({ ok: true });
  const method = event.httpMethod || 'GET';
  const qs = event.queryStringParameters || {};
  let body = {};
  if (event.body) { try { body = JSON.parse(event.body); } catch (e) { return bad('Request body must be valid JSON.'); } }
  const action = qs.action || body.action || (method === 'GET' ? 'document' : '');
  const store = getStore(event);
  if (!store) return unavailable('Command Center signing storage is unavailable.');

  // Public seller read. The unguessable token is the credential.
  if (method === 'GET' && action === 'document') {
    const doc = await readDocByToken(store, qs.token || '');
    if (!doc) return json(404, { error: 'This signing link is not valid.' });
    if (Date.parse(doc.expiresAt || '') < Date.now()) return json(410, { error: 'This signing link has expired. Ask Direct Property Buyers for a fresh link.' });
    if (!doc.viewedAt) {
      doc.viewedAt = new Date().toISOString();
      doc.updatedAt = doc.viewedAt;
      doc.events = Array.isArray(doc.events) ? doc.events : [];
      doc.events.push({ at: doc.viewedAt, action: 'viewed', detail: 'Signing link opened.' });
      await writeDoc(store, qs.token, doc);
    }
    return ok({ document: publicDocument(doc) });
  }

  // Public seller signature submission.
  if (method === 'POST' && action === 'sign') {
    const token = String(body.token || '');
    const doc = await readDocByToken(store, token);
    if (!doc) return json(404, { error: 'This signing link is not valid.' });
    if (Date.parse(doc.expiresAt || '') < Date.now()) return json(410, { error: 'This signing link has expired. Ask Direct Property Buyers for a fresh link.' });
    const headers = event.headers || {};
    const result = applySignature(doc, Object.assign({}, body, {
      ip: headers['x-forwarded-for'] || headers['x-nf-client-connection-ip'] || '',
      userAgent: headers['user-agent'] || headers['User-Agent'] || '',
    }));
    if (!result.ok) return json(result.status || 400, { error: result.error });
    if (result.status === 'sellers-signed' && !doc.completionEmail) {
      try {
        doc.completionEmail = await sendSignedCopyEmail(doc, event);
      } catch (e) {
        doc.completionEmail = { to: OPERATOR.email, at: new Date().toISOString(), sent: false, reason: String((e && e.message) || e) };
      }
      doc.events.push({ at: doc.completionEmail.at, action: doc.completionEmail.sent ? 'completion-emailed' : 'completion-email-failed', detail: doc.completionEmail.sent ? 'Signed PDF emailed to Troy — signatures on the lines.' : doc.completionEmail.reason });
    }
    await writeDoc(store, token, doc);
    return ok({ document: publicDocument(doc), signedRole: result.signer.role });
  }

  // Everything below is Command Center admin only.
  if (!isAdmin(event)) return unauth();

  if (method === 'GET' && action === 'list') {
    const docs = await listDocs(store);
    return ok({ documents: docs.map(adminDocument) });
  }
  if (method === 'POST' && action === 'buyer-sign') {
    if (body.confirm !== true) return bad('Confirm Paula Thomas is signing the reserved Buyer line.');
    const docs = await listDocs(store);
    const doc = docs.find((d) => d.id === cleanStr(body.documentId, 120));
    if (!doc) return json(404, { error: 'Signing document not found.' });
    if (documentStatus(doc) !== 'sellers-signed') return bad('Seller signatures must be complete before Paula signs the Buyer line.');
    const buyer = (doc.signers || []).find((x) => x.role === 'buyer');
    if (!buyer || buyer.name !== BUYER_SIGNER_NAME) return bad('Buyer signer is not Paula Thomas.');
    if (body.consent !== true) return bad('Consent to sign electronically is required.');
    if (normalizeName(body.typedName) !== normalizeName(BUYER_SIGNER_NAME)) return bad('Type the exact Buyer name: ' + BUYER_SIGNER_NAME + '.');
    const signedDate = cleanStr(body.signedDate, 20);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(signedDate) || Number.isNaN(Date.parse(signedDate + 'T12:00:00Z'))) return bad('Enter Paula’s signing date.');
    const signatureDataUrl = String(body.signatureDataUrl || '');
    if (!/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(signatureDataUrl) || signatureDataUrl.length > 450000) return bad('Draw Paula’s signature in the signature box.');
    buyer.status = 'signed'; buyer.typedName = BUYER_SIGNER_NAME; buyer.signatureDataUrl = signatureDataUrl;
    buyer.signedDate = signedDate; buyer.signedAt = new Date().toISOString(); doc.updatedAt = buyer.signedAt;
    doc.events = Array.isArray(doc.events) ? doc.events : [];
    doc.events.push({ at: buyer.signedAt, action: 'buyer-signed', detail: 'Paula Thomas signed the reserved Buyer line and dated ' + signedDate + '.' });
    try {
      doc.completionEmail = await sendSignedCopyEmail(doc, event);
    } catch (e) {
      doc.completionEmail = { to: OPERATOR.email, at: new Date().toISOString(), sent: false, reason: String((e && e.message) || e) };
    }
    doc.events.push({ at: doc.completionEmail.at, action: doc.completionEmail.sent ? 'completion-emailed' : 'completion-email-failed', detail: doc.completionEmail.sent ? 'Fully signed PDF emailed to Troy — signatures on the lines.' : doc.completionEmail.reason });
    await writeDocByKey(store, doc._key, doc);
    return ok({ document: adminDocument(doc) });
  }
  // The contract as a real PDF, signatures on the lines (Dec 11,
  // 2026). Admin only; data-driven from the signer records, so a
  // document signed before this fix — Brenda's included — renders
  // signed correctly with no record ever hand-edited.
  if (method === 'GET' && action === 'signed-pdf') {
    const docs = await listDocs(store);
    const doc = docs.find((d) => d.id === cleanStr(qs.documentId, 120));
    if (!doc) return json(404, { error: 'Signing document not found.' });
    return {
      statusCode: 200,
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': 'attachment; filename="' + signedPdfName(doc) + '"',
        'Cache-Control': 'no-store',
      },
      body: contractPdf(doc).toString('base64'),
      isBase64Encoded: true,
    };
  }
  // Manual re-send of the corrected signed PDF to Troy only — a
  // button Troy taps, never automatic, never to a seller.
  if (method === 'POST' && action === 'email-signed-copy') {
    if (body.confirm !== true) return bad('Confirm emailing the signed PDF to Troy.');
    const docs = await listDocs(store);
    const doc = docs.find((d) => d.id === cleanStr(body.documentId, 120));
    if (!doc) return json(404, { error: 'Signing document not found.' });
    if (!(doc.signers || []).some((x) => x.status === 'signed')) return bad('Nobody has signed this contract yet — there is no signed copy to email.');
    let result;
    try { result = await sendSignedCopyEmail(doc, event, { corrected: true }); }
    catch (e) { result = { to: OPERATOR.email, at: new Date().toISOString(), sent: false, reason: String((e && e.message) || e) }; }
    doc.events = Array.isArray(doc.events) ? doc.events : [];
    doc.events.push({ at: result.at, action: result.sent ? 'signed-copy-emailed' : 'signed-copy-email-failed', detail: result.sent ? 'Signed PDF re-emailed to Troy on his tap.' : result.reason });
    await writeDocByKey(store, doc._key, doc);
    return result.sent ? ok({ sent: true, to: result.to, subject: result.subject }) : json(502, { error: result.reason || 'The signed copy could not be emailed.' });
  }
  if (method === 'POST' && (action === 'create' || action === 'create-test')) {
    const test = action === 'create-test';
    if (test && body.confirm !== true) return bad('Confirm the TEST send to Troy before creating it.');
    if (!test && (body.emailLink === true || body.smsLink === true) && body.confirm !== true) return bad('Confirm before sending a signing link.');
    const created = await createDocument(event, store, Object.assign({}, body, {
      test,
      emailLink: body.emailLink === true,
      smsLink: body.smsLink === true,
      recipientEmail: body.recipientEmail,
      recipientPhone: body.recipientPhone,
    }), { test });
    if (created.error) return created.error;
    return ok({
      document: adminDocument(created.doc),
      signingUrl: created.url,
      email: created.doc.email,
      sms: created.doc.sms || null,
      fields: created.doc.signers.map((s) => ({ role: s.role, label: s.label, name: s.name, status: s.status, date: '' })),
    });
  }
  return bad('Unknown action. Use action=document|sign (public token) or action=list|create|create-test (admin).');
};

module.exports = {
  handler: exports.handler,
  splitSellerNames,
  validateSigningDocument,
  makeSigners,
  documentStatus,
  publicDocument,
  applySignature,
  signedContractText, signedCopyEmail, signedPdfName,
  signingEmail,
  createDocument,
  adminDocument,
  PURCHASE_TEMPLATE_NAMES,
  stripContractLetterhead,
  stripTroySigner,
  templateKind, isKnownTemplate, isTestData, testRecipientOk, marketForTemplate, resolveSender, sendSigningSms,
};
