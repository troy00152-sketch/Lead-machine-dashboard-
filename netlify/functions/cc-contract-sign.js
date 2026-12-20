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
// Dates auto-fill server-side on tap; signer never types a date. A test envelope is
// hard-locked to Troy's email; request data cannot redirect it.
'use strict';

const crypto = require('crypto');
const https = require('https');
const { refreshAccessToken } = require('./gmail-token.js');
const libClient = require('./lib-client');
const telnyxLib = require('./telnyx-lib');
const closingTracker = require('./cc-closing-tracker-lib');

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
  // Dec 16, 2026 price addendum (Brenda/Kamal $36,000 ready-draft).
  'REAL ESTATE PRICE ADDENDUM': 'addendum',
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
  return /Date:\s*(_{3,}|\(auto-filled on signing\))/i.test(slice);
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
  // Dec 15, 2026 (Troy): logo/name out of ALL contracts, purchase
  // included — clean paper to title, Fitness Lead Machine LLC only.
  if (/Direct Property Buyers|dpb-logo/i.test(text)) errors.push('Contracts must not carry Direct Property Buyers branding — clean paper to title.');
  if (kind && kind !== 'purchase') {
    // Dec 20, 2026 elite sweep C: an unrecognised template name used
    // to fall through as kind 'document' with NO legal lock, NO date
    // rule and NO signer-shape check — renaming a purchase contract
    // bypassed every guard. Unknown paper fails closed; a new state
    // template must carry PURCHASE / ASSIGNMENT / ADDENDUM / NOTICE /
    // DISCLOSURE in its name (templateKind) to inherit signing.
    if (kind === 'document') errors.push('Unknown contract template — nothing was created. Use a recognised purchase, assignment, addendum, notice, or disclosure template.');
    if (!sellers.seller1) errors.push('Signer 1 name is required.');
    // One-tap dates auto-fill server-side on every kind: a pre-printed
    // calendar date on a signature Date line is the Jakob date-wall
    // shape and blocks. Blank / (auto-filled on signing) lines pass.
    if (/(?:^|\n)\s*Date:\s*(?:\d{1,2}[\/\-]\d{1,2}[\/\-]\d{2,4}|(?:January|February|March|April|May|June|July|August|September|October|November|December)\s+\d{1,2},?\s+\d{4})|Signature:[^\n]*\bDate:\s*(?:\d{1,2}[\/\-]\d{1,2}[\/\-]\d{2,4}|(?:January|February|March|April|May|June|July|August|September|October|November|December)\s+\d{1,2},?\s+\d{4})/im.test(text)) {
      errors.push('Signature dates must auto-fill on signing — a pre-printed date on a Date line blocks the document.');
    }
    if (/565-7810|452-6497|troy00152|Burgundy Hill/i.test(text)) errors.push('Contracts must never carry Troy personal contact details.');
    // Notice of assignment names the property to the seller: the
    // legal-description hard lock applies exactly as purchase.
    // (Ohio wholesaler disclosure is a standalone pre-contract
    // disclosure with no property/legal slot by design — exempt.)
    if (kind === 'notice') {
      const legal = cleanStr(o.legalDescription, 1000);
      if (!legal) errors.push('Legal description is required before a notice of assignment can be created or sent.');
      else if (!text.includes(legal)) errors.push('Legal description is not rendered in the notice text.');
    }
    if (text.length < 500) errors.push('The full rendered document text is required.');
    if (text.length > 120000) errors.push('The document text is too large.');
    if (/\$\$/.test(text)) errors.push('The document contains a "$$" money typo.');
    if (/\{\{\s*(contact|user|custom_values)\./i.test(text)) errors.push('The document still contains an unfilled merge field.');
    if (/\[Insert [^\]]+\]/.test(text)) errors.push('The document still contains an unfilled [Insert …] field.');
    if (kind === 'addendum') {
      // Dec 16, 2026 (Troy addendum ready-draft): legal + parcel hard
      // lock, both sellers named separately, Paula/LLC buyer block,
      // amended price rendered, closing stays 30 days after the
      // original effective date — never the old template's
      // Jan 15, 2027 / 60-day extension.
      const legal = cleanStr(o.legalDescription, 1000);
      if (!legal) errors.push('Legal description is required before an addendum can be created or sent.');
      else if (!text.includes(legal)) errors.push('Legal description is not rendered in the addendum text.');
      const apn = cleanStr(o.apn || (o.addendum && o.addendum.apn), 80);
      if (!apn) errors.push('Parcel ID / APN is required before an addendum can be created or sent.');
      else if (!text.includes(apn)) errors.push('Parcel ID / APN is not rendered in the addendum text.');
      if (!sellers.seller2) errors.push('Seller 2 name is required on an addendum.');
      if (sellers.seller2 && normalizeName(sellers.seller1) === normalizeName(sellers.seller2)) errors.push('Seller 1 and Seller 2 must be different people.');
      if (!/Paula Thomas/.test(text) || !/FITNESS LEAD MACHINE LLC/i.test(text)) errors.push('Buyer block must name Paula Thomas, Fitness Lead Machine LLC.');
      if (!/SELLER 1:/.test(text) || !/SELLER 2:/.test(text) || !/BUYER:/.test(text)) errors.push('Addendum signature blocks must carry SELLER 1, SELLER 2, and BUYER lines.');
      if (sellers.seller1 && !text.includes(sellers.seller1)) errors.push('Seller 1 name is not rendered in the addendum text.');
      if (sellers.seller2 && !text.includes(sellers.seller2)) errors.push('Seller 2 name is not rendered in the addendum text.');
      if (!/thirty \(30\) days after the Effective Date of the Original Agreement/i.test(text)) errors.push('Addendum closing must stay on or before thirty (30) days after the Effective Date of the Original Agreement.');
      if (/January 15, 2027|sixty \(60\) days|60-day/i.test(text)) errors.push('Addendum must not extend closing to January 15, 2027 or 60 days.');
      const amended = parseFloat(String(o.price || (o.addendum && o.addendum.amended_price) || '').replace(/[$,\s]/g, ''));
      if (!Number.isFinite(amended) || amended <= 0) errors.push('Amended purchase price is required on an addendum.');
      else {
        const rendered = '$' + amended.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
        if (!text.includes(rendered)) errors.push('Amended purchase price ' + rendered + ' is not rendered in the addendum text.');
      }
      if (/565-7810|troy00152|Burgundy Hill/i.test(text)) errors.push('Addendum must never carry Troy personal contact details.');
    }
    if (kind === 'assignment') {
      // Dec 15, 2026 (Troy assignment setup): legal-description hard
      // lock applies to assignments exactly as purchases — no legal
      // description rendered in the document, nothing is created.
      const legal = cleanStr(o.legalDescription, 1000);
      if (!legal) errors.push('Legal description is required before an assignment can be created or sent.');
      else if (!text.includes(legal)) errors.push('Legal description is not rendered in the assignment text.');
      if (!/\$749\.00/.test(text)) errors.push('The $749.00 administrative fee line is missing from the assignment.');
      if (!/Paula Thomas/.test(text) || !/FITNESS LEAD MACHINE LLC/i.test(text)) errors.push('Assignor block must name Paula Thomas, Fitness Lead Machine LLC.');
      // Buyer never sees the seller contract price / fee split.
      if (/Contract Purchase Price \(Original Agreement\)|Assignment Fee Payable to Assignor/i.test(text)) errors.push('Assignment must not show the seller contract price or assignment fee split to the buyer.');
      // Dec 20 sweep: the two exact phrases above were the whole
      // privacy check — "Assignment fee: $3,000" / "Seller price:
      // $37,000" sailed through to the buyer. Broader split shapes
      // block too. Alabama assignment paper discloses its fee in
      // its own statutory template and is exempt here by name.
      if (!/ALABAMA/.test(templateName) && /(assignment fee|assignor'?s fee|our fee|profit)\s*[:\-]\s*\$|seller('s)? (contract )?price\s*[:\-]\s*\$|underlying contract price\s*[:\-]\s*\$/i.test(text)) {
        errors.push('Assignment must not show the seller contract price or assignment fee split to the buyer.');
      }
      // Dec 16, 2026 (Troy caught it on the Jakob draft): buyer
      // paper never discloses the seller name, and one-tap means
      // the assignee block is prefilled — no blank Entity/Printed
      // Name/Title lines for the buyer to type into.
      const asg = (o.assignment && typeof o.assignment === 'object') ? o.assignment : {};
      const signerName = cleanStr(asg.assignee_signer_name, 160);
      if (!signerName) errors.push('Assignee signer name is required — it is prefilled for one-tap signing.');
      else if (!text.includes(signerName)) errors.push('Assignee signer name is not rendered in the assignment text.');
      if (sellers.seller1 && !text.includes(sellers.seller1)) errors.push('Assignee name is not rendered in the assignment text.');
      const sellerFull = [cleanStr(asg.first_name, 80), cleanStr(asg.last_name, 80)].filter(Boolean).join(' ');
      if (sellerFull && text.toLowerCase().includes(sellerFull.toLowerCase())) errors.push('Assignment must not disclose the seller name to the buyer.');
      const sellerNamed = cleanStr(asg.seller_name || asg.sellerName || o.sellerNameForPrivacy, 160);
      if (sellerNamed && text.toLowerCase().includes(sellerNamed.toLowerCase())) errors.push('Assignment must not disclose the seller name to the buyer.');
      if (/Entity \(if applicable\):\s*_+|Printed Name:\s*_+|Title:\s*_+/i.test(text)) errors.push('Assignment signature block must be prefilled for one-tap signing — no blank Entity/Printed Name/Title lines.');
      // Dec 16, 2026: an entered closing date is the assignment
      // deadline — never falsely attributed to the Original
      // Agreement (Jan 5 is Troy's buyer deadline, not the
      // original contract's Jan 10 closing).
      if (/closing date specified in the Original Agreement \(/i.test(text)) errors.push('Assignment closing date must be stated plainly, not attributed to the Original Agreement.');
      if (/565-7810|troy00152|Burgundy Hill/i.test(text)) errors.push('Assignment must never carry Troy personal contact details.');
    }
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
  if (!dateLines.length || dateLines.some((line) => !/Date:\s*(_{3,}|\(auto-filled on signing\))\s*$/i.test(line.trim()))) {
    errors.push('Every signature date must auto-fill on signing — no typed date.');
  }
  if (seller1Idx >= 0 && !hasBlankDateNear(sig, seller1Idx)) errors.push('Seller 1 date line does not auto-fill.');
  if (seller2Idx >= 0 && !hasBlankDateNear(sig, seller2Idx)) errors.push('Seller 2 date line does not auto-fill.');
  if (buyerIdx >= 0 && !hasBlankDateNear(sig, buyerIdx)) errors.push('Buyer date line does not auto-fill.');
  const legal = cleanStr(o.legalDescription, 1000);
  if (!legal) errors.push('Legal description is required before a purchase contract can be sent.');
  else if (!text.includes(legal) && !legal.split(/[()]/).filter((x)=>x.trim().length>3).every((part)=>text.includes(part.trim()))) errors.push('Legal description is not rendered in the contract text.');
  if (/\bOH\b/.test(templateName) && o.ohioDisclosureConfirmed !== true) {
    errors.push('Ohio purchase contract is blocked until the signed wholesaler disclosure is confirmed on file.');
  }
  return { ok: errors.length === 0, errors, sellers, buyerName, templateName, kind };
}
function makeSigners(sellers, kind, opts) {
  const label1 = kind === 'assignment' ? 'Assignee' : kind === 'notice' ? 'Seller (acknowledgment)' : kind === 'disclosure' ? 'Seller' : 'Seller 1';
  // Assignment one-tap: the signer is the named person for the
  // assignee entity (Jakob Mahler for Jet Estate Properties LLC),
  // prefilled on the sign page — never the entity name as a
  // typed signature, never blank lines to fill in.
  const signer1Name = (kind === 'assignment' && opts && cleanStr(opts.signerName, 160)) || sellers.seller1;
  const signers = [{
    role: 'seller1', label: label1, name: signer1Name,
    status: 'pending', typedName: '', signatureDataUrl: '', signedDate: '', signedAt: '',
  }];
  if (sellers.seller2) {
    signers.push({
      role: 'seller2', label: 'Seller 2', name: sellers.seller2,
      status: 'pending', typedName: '', signatureDataUrl: '', signedDate: '', signedAt: '',
    });
  }
  signers.push({
    role: 'buyer', label: kind === 'assignment' ? 'Assignor — Fitness Lead Machine LLC' : 'Buyer — Fitness Lead Machine LLC', name: BUYER_SIGNER_NAME,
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
  if (doc && doc.draft === true) return 'draft';
  return 'sent';
}
function publicDocument(doc) {
  return {
    id: doc.id,
    test: doc.test === true,
    templateName: doc.templateName,
    propertyAddress: doc.propertyAddress || '',
    contractText: doc.contractText,
    signers: (doc.signers || []).map((s) => ({
      role: s.role, label: s.label,
      // Paula prefill heal (Dec 18 audit): a legacy doc with a blank
      // buyer signer name rendered a BLANK one-tap name field. The
      // Buyer/Assignor line is always Paula Thomas — never blank.
      name: (s.role === 'buyer' || s.role === 'assignor') &&
        (!cleanStr(s.name, 160) || /^\{\{.*\}\}$/.test(cleanStr(s.name, 160)) ||
         /^(buyer|assignor|authorized representative|fitness lead machine llc)$/i.test(cleanStr(s.name, 160)))
        ? BUYER_SIGNER_NAME : cleanStr(s.name, 160),
      status: s.status,
      signedDate: s.signedDate || '', signedAt: s.signedAt || '',
      signatureDataUrl: s.status === 'signed' ? (s.signatureDataUrl || '') : '',
      typedName: s.status === 'signed' ? (s.typedName || '') : '',
    })),
    status: documentStatus(doc),
    kind: doc.kind || 'purchase',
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
    draft: doc.draft === true,
    assignment: doc.assignment || null,
    addendum: doc.addendum || null,
    apn: doc.apn || '',
    sms: doc.sms || null,
    sourceDocumentId: doc.sourceDocumentId || '',
    sellerContactId: doc.sellerContactId || '',
    price: doc.price || '',
    legalDescription: doc.legalDescription || '',
    updatedAt: doc.updatedAt || doc.createdAt,
    email: doc.email || null,
    completionEmail: doc.completionEmail || null,
    paulaSigningEmail: doc.paulaSigningEmail || null,
    troySellersSignedEmail: doc.troySellersSignedEmail || null,
    fullySignedEmail: doc.fullySignedEmail || null,
    trackerSync: doc.trackerSync || null,
    events: doc.events || [],
  });
}
function todayET(nowIso){return new Date(nowIso||Date.now()).toLocaleDateString('en-CA',{timeZone:'America/New_York'});}
function applySignature(doc, input, nowIso) {
  const o = input || {};
  const role = cleanStr(o.role, 30);
  if (role === 'buyer') {
    const sellers = (doc.signers || []).filter((x) => x.role === 'seller1' || x.role === 'seller2');
    if (!sellers.length || !sellers.every((x) => x.status === 'signed')) {
      return { ok: false, status: 403, error: 'Paula signs after the other signatures are complete.' };
    }
  } else if (role !== 'seller1' && role !== 'seller2') {
    return { ok: false, status: 403, error: 'Unknown signer line.' };
  }
  const signer = (doc.signers || []).find((s) => s.role === role);
  if (!signer) return { ok: false, status: 404, error: 'That seller signer is not on this contract.' };
  if (signer.status === 'signed') return { ok: false, status: 409, error: signer.label + ' has already signed.' };
  if (o.consent !== true) return { ok: false, status: 400, error: 'Consent to sign electronically is required.' };
  if (role === 'buyer' && !cleanStr(signer.name, 160)) signer.name = BUYER_SIGNER_NAME;
  const typedName = cleanStr(o.typedName, 160) || (role === 'buyer' ? BUYER_SIGNER_NAME : '');
  if (normalizeName(typedName) !== normalizeName(signer.name)) {
    return { ok: false, status: 400, error: 'Type the exact name shown for ' + signer.label + ': ' + signer.name + '.' };
  }
  const signedDate = todayET(nowIso); // auto-filled, signer never types it
  const signatureDataUrl = String(o.signatureDataUrl || '');
  if (!/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(signatureDataUrl) || signatureDataUrl.length > 450000) {
    return { ok: false, status: 400, error: 'Signature could not be captured — tap Sign again. Nothing to draw or type.' };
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
/* Signed export (Dec 17, 2026): stored text is the unsigned master;
   render /s/ + name + signed date into each signed block plus the
   signature record, so title copies never show blank lines on
   signed paper. Unsigned lines stay pending — never invented. */
function signedContractText(doc) {
  const signers = (doc.signers || []).map((x) => ({
    role: x.role || '', label: x.label || x.role || 'Signer',
    name: x.typedName || x.name || '', status: x.status || '',
    signedDate: x.signedDate || '', signedAt: x.signedAt || '',
  }));
  const isSigned = (x) => !!x && (x.status === 'signed' || !!x.signedDate);
  const byRole = (role) => signers.find((x) => x.role === role) || null;
  const lines = String(doc.contractText || '').split('\n');
  let sigStart = -1;
  lines.forEach((line, i) => { if (/SIGNATURES\s*(&|AND)?\s*EXECUTION/i.test(line)) sigStart = i; });
  if (sigStart === -1) lines.forEach((line, i) => { if (/^ASSIGNOR:/i.test(line.trim())) sigStart = i; });
  if (sigStart === -1) sigStart = Math.max(0, lines.length - 30);
  let current = null;
  const out = [];
  lines.forEach((line, i) => {
    const t = line.trim();
    if (i < sigStart || !signers.some(isSigned)) { out.push(line); return; }
    if (/^SELLER\s*1\b/i.test(t)) current = byRole('seller1') || current;
    else if (/^SELLER\s*2\b/i.test(t)) current = byRole('seller2') || current;
    else if (/^(BUYER|ASSIGNOR)\b/i.test(t)) current = byRole('buyer') || current;
    else if (/^ASSIGNEE\b/i.test(t)) current = byRole('seller1') || current;
    else if (/^(Name|By|Printed Name|Authorized Representative):/i.test(t)) {
      const match = signers.filter((x) => x.name && t.includes(x.name)).sort((a, b) => b.name.length - a.name.length)[0];
      if (match) current = match;
    }
    if (/^Signature:/i.test(t) && isSigned(current)) {
      let rest = line.replace(/^(\s*Signature:)\s*_*\s*/i, '$1 /s/ ' + current.name + ' (electronically signed) ');
      if (/Date:/i.test(rest)) rest = rest.replace(/Date:\s*.*$/i, 'Date: ' + current.signedDate);
      out.push(rest.replace(/\s+$/, ''));
      return;
    }
    if (/^Date:/i.test(t) && isSigned(current)) {
      out.push(line.replace(/^(\s*Date:).*$/i, '$1 ' + current.signedDate));
      return;
    }
    out.push(line);
    if (/^By:/i.test(t) && isSigned(current)) {
      const next = lines.slice(i + 1).map((x) => x.trim()).find(Boolean) || '';
      if (!/^Signature:/i.test(next)) out.push('Signature: /s/ ' + current.name + ' (electronically signed)');
    }
  });
  out.push('', 'ELECTRONIC SIGNATURE RECORD');
  for (const s of signers) {
    out.push(s.label + ': ' + s.name + ' — ' + (isSigned(s)
      ? 'signed ' + s.signedDate + (s.signedAt ? ' (recorded ' + s.signedAt + ')' : '')
      : s.status));
  }
  out.push('Document ID: ' + doc.id);
  out.push('Template: ' + doc.templateName);
  if (doc.propertyAddress) out.push('Property: ' + doc.propertyAddress);
  out.push('/s/ denotes the electronic signature recorded in the Command Center for that signer.');
  return out.join('\n');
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
/* Closing Tracker auto-sync (Dec 17, 2026 — Troy: automatic +
   manual both ways). Signed paper drops into the tracker and moves
   stages itself. Best-effort: a tracker hiccup never breaks a
   signature; the result is recorded on the doc either way. */
async function syncToClosingTracker(event, doc) {
  try {
    if (!blobs) return;
    try { if (event && typeof blobs.connectLambda === 'function') blobs.connectLambda(event); } catch (e) {}
    const trackerStore = blobs.getStore('closing-tracker');
    const out = await closingTracker.syncContractToTracker(trackerStore, doc);
    if (out) doc.trackerSync = { dealId: out.deal.id, created: out.created, at: new Date().toISOString() };
  } catch (e) {
    doc.trackerSync = { error: String((e && e.message) || e).slice(0, 200), at: new Date().toISOString() };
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
/* Dec 15, 2026 — Troy: logo/name out of ALL contracts, purchase
   included. Contract email From display name is Fitness Lead
   Machine LLC for every kind; no Direct Property Buyers branding
   on contract paper, email, SMS, or sign page. */
function fromHeader(fromName) {
  return 'From: "' + String(fromName || 'Fitness Lead Machine LLC').replace(/["\r\n]/g, '') + '" <' + OPERATOR.email + '>';
}
async function gmailSend({ to, subject, body, attachmentName, attachmentText, fromName }) {
  const accessToken = await refreshAccessToken({
    clientId: process.env.GMAIL_CLIENT_ID,
    clientSecret: process.env.GMAIL_CLIENT_SECRET,
    refreshToken: process.env.GMAIL_REFRESH_TOKEN,
    postJsonImpl: (url, opts) => postJson(url, opts),
  });
  if (accessToken === null) return { sent: false, reason: 'Gmail is not connected in Netlify. Nothing was emailed.' };
  let raw;
  if (attachmentName && attachmentText != null) {
    const boundary = 'cc-sign-' + crypto.randomBytes(12).toString('hex');
    raw = [
      fromHeader(fromName),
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
      'Content-Type: text/plain; charset="UTF-8"; name="' + attachmentName + '"',
      'Content-Disposition: attachment; filename="' + attachmentName + '"',
      'Content-Transfer-Encoding: base64',
      '',
      Buffer.from(attachmentText, 'utf8').toString('base64').replace(/(.{76})/g, '$1\r\n'),
      '--' + boundary + '--',
      '',
    ].join('\r\n');
  } else {
    raw = [
      fromHeader(fromName),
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
function signingEmail(doc, url) {
  const subject = doc.test
    ? 'TEST — Command Center contract signing link for Troy to review'
    : doc.kind === 'assignment'
      ? 'Assignment agreement ready to sign' + (doc.propertyAddress ? ' — ' + doc.propertyAddress : '')
      : doc.kind === 'addendum'
        ? 'Addendum ready to sign' + (doc.propertyAddress ? ' — ' + doc.propertyAddress : '')
      : 'Purchase contract ready to sign' + (doc.propertyAddress ? ' — ' + doc.propertyAddress : '');
  const body = [
    doc.test ? 'TEST ONLY — this is not a seller contract and signing it does not create a deal.' : 'Hello,',
    '',
    doc.supersedesPrevious ? 'Please ignore the earlier signing link — it had the signature fields set up wrong. Use this corrected contract link instead:' : 'Your ' + (doc.kind === 'assignment' ? 'assignment agreement' : doc.kind === 'addendum' ? 'addendum' : 'purchase contract') + ' is ready to review and sign here:',
    url,
    '',
    doc.kind === 'assignment' ? 'The Assignee signs on the Assignee line, one tap, name prefilled. The Assignor line is reserved for Paula Thomas of Fitness Lead Machine LLC.' : 'Seller 1 and Seller 2 each tap once, date auto-fills. The Buyer line is reserved for Paula Thomas of Fitness Lead Machine LLC.',
    '',
    'Fitness Lead Machine LLC',
  ].join('\n');
  return { subject, body };
}

async function sendSigningSms(doc, url, smsImpl) {
  const at = new Date().toISOString();
  const to = doc.recipientPhone || '';
  if (!to) return { attempted: false, sent: false, at, reason: 'No mobile on file — signing link sent by email only.' };
  const first = String(((doc.signers || [])[0] || {}).name || 'there').split(' ')[0];
  const body = (doc.test ? 'TEST — ' : '') + 'Hi ' + first + ' — your ' + (doc.kind === 'purchase' ? 'purchase contract' : doc.kind === 'assignment' ? 'assignment agreement' : doc.kind === 'addendum' ? 'addendum' : 'document') + (doc.propertyAddress ? ' for ' + doc.propertyAddress : '') + ' is ready to review and sign: ' + url;
  try {
    const from = resolveSender(doc.market);
    const send = smsImpl || ((opts) => telnyxLib.sendSms(opts));
    const msg = await send({ to, body, market: doc.market, from });
    return { attempted: true, sent: true, at, to, from, messageId: (msg && msg.id) || null };
  } catch (e) {
    return { attempted: true, sent: false, at, to, reason: 'SMS link send failed: ' + String((e && e.message) || e) };
  }
}


/* Signed notifications (Dec 17, 2026 — Troy never got the signed
   email): sellers-signed emails Paula her one-tap link AND Troy a
   notification; Paula's tap (public link or admin) emails Troy the
   Fully signed record. Each notice has its OWN idempotent field —
   a replay/retry after a successful send never duplicates, and the
   recorded `to` is the actual recipient. TEST docs notify Troy
   only (never Paula by email/SMS). */
const PAULA_EMAIL = 'paula22571@yahoo.com';
async function sendNotice(doc, field, mail, sendImpl, eventAction) {
  if (doc[field] && doc[field].sent) return doc[field];
  const send = sendImpl || gmailSend;
  let rec;
  try {
    rec = Object.assign({ to: mail.to, subject: mail.subject, at: new Date().toISOString() }, await send(mail));
  } catch (e) {
    rec = { to: mail.to, subject: mail.subject, at: new Date().toISOString(), sent: false, reason: String((e && e.message) || e) };
  }
  doc[field] = rec;
  doc.events = Array.isArray(doc.events) ? doc.events : [];
  doc.events.push({ at: rec.at, action: rec.sent ? eventAction : eventAction + '-failed',
    detail: rec.sent ? 'Emailed ' + mail.to + ': ' + mail.subject : (rec.reason || 'Email failed.') });
  return rec;
}
async function notifySellersSigned(doc, event, token, opts) {
  const o = opts || {};
  const subject = (doc.test ? 'TEST — ' : '') + 'Seller signatures complete' + (doc.propertyAddress ? ' — ' + doc.propertyAddress : '');
  const url = signingUrl(event, token);
  const paulaTo = doc.test ? OPERATOR.email : PAULA_EMAIL;
  const paula = await sendNotice(doc, 'paulaSigningEmail', {
    to: paulaTo,
    subject: 'Paula — tap to sign: ' + subject,
    body: 'Signatures complete. Paula — open this link and tap to sign your line, one tap: ' + url + ' Signed record attached.',
    attachmentName: 'signed-contract-' + doc.id + '.txt',
    attachmentText: signedContractText(doc),
  }, o.sendImpl, 'paula-signing-emailed');
  doc.completionEmail = paula; // legacy field = Paula notice, correct recipient
  const troy = await sendNotice(doc, 'troySellersSignedEmail', {
    to: OPERATOR.email,
    subject,
    body: 'Seller signatures are complete' + (doc.propertyAddress ? ' for ' + doc.propertyAddress : '') + '. Paula has been emailed her one-tap signing link. Troy — you can also tap for Paula from this same link, one tap: ' + url + ' Signed record attached.',
    attachmentName: 'signed-contract-' + doc.id + '.txt',
    attachmentText: signedContractText(doc),
  }, o.sendImpl, 'troy-sellers-signed-emailed');
  if (!doc.test && paula.sent && !doc.paulaSigningSms) {
    doc.paulaSigningSms = { to: '2034196726', at: new Date().toISOString(), sent: false };
    try {
      const sms = o.smsImpl || ((x) => telnyxLib.sendSms(x));
      await sms({ to: '2034196726', body: 'Paula — contract ready for your signature. Open and tap to sign, one tap: ' + url, market: doc.market, from: resolveSender(doc.market) });
      doc.paulaSigningSms.sent = true;
    } catch (e) { doc.paulaSigningSms.reason = String((e && e.message) || e); }
  }
  return { paula, troy };
}
async function notifyFullySigned(doc, opts) {
  const o = opts || {};
  return sendNotice(doc, 'fullySignedEmail', {
    to: OPERATOR.email,
    subject: (doc.test ? 'TEST — ' : '') + 'Fully signed ' + (doc.kind === 'assignment' ? 'assignment' : doc.kind === 'addendum' ? 'addendum' : 'purchase contract') + ' — ' + (doc.propertyAddress || doc.templateName),
    body: 'Fully signed. Every signer, including Paula Thomas, has signed and dated it. The signed contract text and electronic signature record are attached.',
    attachmentName: 'signed-contract-' + doc.id + '.txt',
    attachmentText: signedContractText(doc),
  }, o.sendImpl, 'fully-signed-emailed');
}

async function createDocument(event, store, body, opts) {
  const o = opts || {};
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
  const draft = body.draft === true;
  if (draft && (body.emailLink === true || body.smsLink === true)) {
    return { error: bad('A draft is never sent — create the draft first, review it, then send.') };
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
    signers: makeSigners(validation.sellers, validation.kind, { signerName: body.assignment && body.assignment.assignee_signer_name }),
    recipientEmail,
    recipientPhone,
    kind: validation.kind,
    market: marketForTemplate(validation.templateName, body.market),
    sourceDocumentId: cleanStr(body.sourceDocumentId, 120),
    supersedesPrevious: body.supersedesPrevious === true,
    sellerContactId: cleanStr(body.sellerContactId, 120),
    draft,
    assignment: (body.assignment && typeof body.assignment === 'object') ? body.assignment : null,
    addendum: (body.addendum && typeof body.addendum === 'object') ? body.addendum : null,
    apn: cleanStr(body.apn || (body.assignment && body.assignment.apn) || (body.addendum && body.addendum.apn), 80),
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000).toISOString(),
    viewedAt: '',
    email: null,
    completionEmail: null,
    paulaSigningEmail: null,
    troySellersSignedEmail: null,
    fullySignedEmail: null,
    events: [{ at: now.toISOString(), action: 'created', detail: test ? 'TEST signing document created for Troy only.' : 'Command Center signing document created.' }],
  };
  await writeDoc(store, token, doc);
  // Read the created document back and prove the legal description
  // rendered before any link can go out (hard lock, Dec 15, 2026).
  const readBack = await readDocByToken(store, token);
  if (!readBack || readBack.id !== doc.id) return { error: unavailable('Created document could not be read back — nothing was sent.') };
  if (doc.kind !== 'disclosure' && (!doc.legalDescription || !String(readBack.contractText || '').includes(doc.legalDescription))) {
    // Purchase legal may render split around the APN parentheses;
    // validation already proved every part rendered. Read-back
    // accepts that same split shape, nothing looser.
    const parts = String(doc.legalDescription || '').split(/[()]/).map((x) => x.trim()).filter((x) => x.length > 3);
    const splitOk = doc.kind === 'purchase' && parts.length > 1 && parts.every((part) => String(readBack.contractText || '').includes(part));
    if (!splitOk) {
      try { if (store.delete) await store.delete(docKey(token)); } catch (e) { /* token never returned */ }
      return { error: bad('Legal description is not rendered in the created ' + doc.kind + ' — blocked, nothing was sent.') };
    }
  }
  if (doc.kind === 'addendum' && (!doc.apn || !String(readBack.contractText || '').includes(doc.apn))) {
    return { error: bad('Parcel ID / APN is not rendered in the created addendum — blocked, nothing was sent.') };
  }
  const url = signingUrl(event, token);
  if (body.emailLink === true) {
    const mail = signingEmail(doc, url);
    try {
      doc.email = Object.assign({ to: recipientEmail, subject: mail.subject, at: new Date().toISOString() }, await gmailSend({ to: recipientEmail, subject: mail.subject, body: mail.body, fromName: 'Fitness Lead Machine LLC' }));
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
  // Raw-401: only token document/sign are public; everything else
  // answers 401 signed-out before storage is touched.
  const isPublicTokenAction = (method === 'GET' && action === 'document') || (method === 'POST' && action === 'sign');
  if (!isPublicTokenAction && !isAdmin(event)) return unauth();
  const store = getStore(event);
  if (!store) return unavailable('Command Center signing storage is unavailable.');

  // Public seller read. The unguessable token is the credential.
  if (method === 'GET' && action === 'document') {
    const doc = await readDocByToken(store, qs.token || '');
    if (!doc) return json(404, { error: 'This signing link is not valid.' });
    // Dec 20 sweep: a DRAFT is review paper, not sent paper — its
    // token must never open or sign publicly (wrong-paper drafts
    // awaiting delete were signable by anyone holding the link).
    if (doc.draft === true) return json(410, { error: 'This document is a draft and has not been sent for signing.' });
    if (Date.parse(doc.expiresAt || '') < Date.now()) return json(410, { error: 'This signing link has expired. Ask for a fresh link.' });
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
    if (doc.draft === true) return json(410, { error: 'This document is a draft and has not been sent for signing.' });
    if (Date.parse(doc.expiresAt || '') < Date.now()) return json(410, { error: 'This signing link has expired. Ask for a fresh link.' });
    const headers = event.headers || {};
    const result = applySignature(doc, Object.assign({}, body, {
      ip: headers['x-forwarded-for'] || headers['x-nf-client-connection-ip'] || '',
      userAgent: headers['user-agent'] || headers['User-Agent'] || '',
    }));
    if (!result.ok) return json(result.status || 400, { error: result.error });
    if (result.status === 'sellers-signed') {
      await notifySellersSigned(doc, event, token);
      await syncToClosingTracker(event, doc);
    } else if (result.status === 'completed') {
      await notifyFullySigned(doc);
      await syncToClosingTracker(event, doc);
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
    if (!buyer) return bad('Buyer signer is not Paula Thomas.');
    if (!cleanStr(buyer.name, 160)) buyer.name = BUYER_SIGNER_NAME; // prefill heal, Dec 18
    if (buyer.name !== BUYER_SIGNER_NAME) return bad('Buyer signer is not Paula Thomas.');
    if (body.consent !== true) return bad('Consent to sign electronically is required.');
    // Paula one-tap (Troy Dec 17): tap IS the signature — no typing,
    // no drawing, date auto-fills. Typed name optional, must match if sent.
    if (body.typedName && normalizeName(body.typedName) !== normalizeName(BUYER_SIGNER_NAME)) return bad('Buyer name must be ' + BUYER_SIGNER_NAME + '.');
    const signedDate = todayET(); // auto-filled
    const signatureDataUrl = String(body.signatureDataUrl || '');
    if (signatureDataUrl && (!/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(signatureDataUrl) || signatureDataUrl.length > 450000)) return bad('Signature image was not valid.');
    buyer.status = 'signed'; buyer.typedName = BUYER_SIGNER_NAME; buyer.signatureDataUrl = signatureDataUrl;
    buyer.signedDate = signedDate; buyer.signedAt = new Date().toISOString(); doc.updatedAt = buyer.signedAt;
    doc.events = Array.isArray(doc.events) ? doc.events : [];
    doc.events.push({ at: buyer.signedAt, action: 'buyer-signed', detail: 'Paula Thomas signed the reserved Buyer line and dated ' + signedDate + '.' });
    await notifyFullySigned(doc);
    await syncToClosingTracker(event, doc);
    await writeDocByKey(store, doc._key, doc);
    return ok({ document: adminDocument(doc) });
  }
  if (method === 'POST' && action === 'delete-draft') {
    // Dec 16, 2026: wrong-paper drafts must be removable so Troy
    // can never send them. Drafts only — sent/signed documents
    // are records and cannot be deleted here.
    if (body.confirm !== true) return bad('Confirm deleting this draft.');
    const docs = await listDocs(store);
    const doc = docs.find((d) => d.id === cleanStr(body.documentId, 120));
    if (!doc) return json(404, { error: 'Signing document not found.' });
    if (doc.draft !== true) return bad('Only a draft can be deleted — sent or signed documents stay on record.');
    if ((doc.signers || []).some((x) => x.status === 'signed')) return bad('A signed document cannot be deleted.');
    if (!store.delete) return unavailable('Draft deletion is unavailable in signing storage.');
    await store.delete(doc._key);
    return ok({ deleted: true, documentId: doc.id });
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
  return bad('Unknown action. Use action=document|sign (public token) or action=list|create|create-test|delete-draft (admin).');
};

module.exports = {
  handler: exports.handler,
  splitSellerNames,
  validateSigningDocument,
  makeSigners,
  documentStatus,
  publicDocument,
  applySignature,
  signedContractText,
  signingEmail,
  notifySellersSigned,
  notifyFullySigned,
  createDocument,
  adminDocument,
  PURCHASE_TEMPLATE_NAMES,
  templateKind, isKnownTemplate, isTestData, testRecipientOk, marketForTemplate, resolveSender, sendSigningSms,
};
