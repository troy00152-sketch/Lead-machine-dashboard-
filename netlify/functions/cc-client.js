// netlify/functions/cc-client.js
// Standalone Command Center client: implements the hl.js interface
// (~/workspace/playbook-system/custom-bot/src/hl.js) against ONLY the
// standalone stores — 'cc-conversations', 'cc-enrollments',
// 'cc-appointments' (via cc-appointments.js) and 'cc-opportunities'.
// NEVER any HighLevel / network call except the injected sendSms
// (default: telnyx-lib.sendSms).
'use strict';

const crypto = require('crypto');

let blobs = null;
try {
  blobs = require('@netlify/blobs');
} catch (e) {
  blobs = null;
}

const lib = require('./telnyx-lib');
const appointmentsDefault = require('./cc-appointments');
const slots = require('./cc-slots');
const freshness = require('./cc-evidence-freshness');
const staleTrio = require('./cc-stale-trio');

const CONV_STORE = 'cc-conversations';
const ENROLL_STORE = 'cc-enrollments';
const OPP_STORE = 'cc-opportunities';
const MAX_MESSAGES_PER_THREAD = 500;

// Duplicate-reply guard (Dec 5, 2026 — Janel double-text fix): a
// byte-identical reply already queued or sent on the same thread
// within this window is a racing second run for a near-duplicate
// inbound ("Assp" / "ASAP"), not a second message the seller needs.
// Normalization mirrors the offer guard (bot/src/guards.js
// normalizeOfferText): lowercase + collapse whitespace + trim.
const DUPLICATE_REPLY_WINDOW_MS = 10 * 60 * 1000;
function normalizeReplyBody(text) {
  return String(text || '').toLowerCase().replace(/\s+/g, ' ').trim();
}

// Send-time seal check (Dec 9, 2026 — Anthony Boyd): hostile "How did
// you get my info!!!" + "Out" sealed DND, yet two identical bot replies
// still sent. The handler guards run at generation time; a concurrent
// run can generate BEFORE the seal lands and send after it. The last
// gate is here, at send time: fresh enrollment/thread dnd, or a latest
// inbound (newer than the inbound being answered) that is a bare
// opt-out, suppresses the send. Narrow opt-out shapes only — a normal
// seller reply never matches.
// Dec 19, 2026 — Siete Sanders "Dude stop": embedded imperative
// stop joins the send-time shapes so a queued reply never sends.
const SEND_TIME_OPTOUT = /^(out|stop|unsubscribe|opt[\s-]?out|remove me|leave me alone|don'?t (text|contact|call|message)( me)?( again)?|stop (texting|messaging|contacting)( me)?|delete my (number|info)|(dude|man|bro|hey|yo|please|just|no|nah|seriously|really)[ ,]+(just )?stop|stop (it|now|already|please|dude|man|bro))[!.,\s]*$/i;
function isSendTimeOptOut(body) {
  return SEND_TIME_OPTOUT.test(String(body || '').trim());
}

// Send-time seal classification (Dec 14, 2026 — Stephanie Crockett):
// "I dont have pictures" + "I have an offer for 12k" landed
// back-to-back; the reply generated off the first inbound sent after
// the have-offer inbound because this gate only knew bare opt-outs
// and the concurrent seal had not landed yet. The gate now runs the
// bot brain's own classifyInbound over EVERY inbound newer than the
// one being answered — have-offer / under-contract / sold / listed /
// opt-out / hostile / deceased / rejection / stop-sign all suppress,
// plus the $500K absurd ask. The one speaking seal (condolence)
// answers the deceased inbound itself, so it is never "newer" and
// still sends. Guardrail toggles are not consulted here, same as the
// bare-opt-out gate before it: a queued reply never outruns a seal.
let botGuards = null;
try {
  botGuards = require('../../bot/src/guards');
} catch (e) {
  botGuards = null; // bare-opt-out gate below still applies
}
// One-question send gate (Dec 18, 2026 — Omar Hasan compound
// question): the model path trims in handler post-process, but
// deterministic paths send straight through here. This is the last
// gate every bot text crosses, so the trim lives here too.
let botWordfilter = null;
try {
  botWordfilter = require('../../bot/src/wordfilter');
} catch (e) {
  botWordfilter = null;
}
// Bell auto-resolve on reply (Dec 18 — Omar alert open after Amber
// replied): a landed bot reply clears the thread's reply-needed
// flags immediately; the watchdog scan is the backstop.
let botAlerts = null;
try {
  botAlerts = require('./cc-bot-alerts');
} catch (e) {
  botAlerts = null;
}
function sendTimeSealCategory(body, history) {
  if (isSendTimeOptOut(body)) return 'opt-out';
  if (!botGuards) return null;
  try {
    const verdict = botGuards.classifyInbound(body, history || []);
    if (verdict && verdict.verdict === 'silence-dnd') return verdict.category || 'sealed';
    if (botGuards.isAbsurdPrice(body)) return 'absurd-price';
  } catch (e) { /* classification failure never blocks a normal send */ }
  return null;
}

// HL custom-field IDs for the pricing trio (production HL shape:
// customFields = {id, value} ONLY).
const ARV_FIELD_ID = 'cOE6XmJNOdVKsDNpiGqR';
const MAO_FIELD_ID = 'B8Mfg1TQfjjo4Dl214A2';
const LAO_FIELD_ID = 'JUPzLFhe7VG0PCJqL0n8';
const FIELD_IDS = { arv: ARV_FIELD_ID, mao: MAO_FIELD_ID, lao: LAO_FIELD_ID, ARV: ARV_FIELD_ID, MAO: MAO_FIELD_ID, LAO: LAO_FIELD_ID };

// ---- pipelines: exactly as captured in hl-inventory.md section 2 ----
const PIPELINES = [
  {
    id: 'MPSsaaFHJ4qpQCv92Aio',
    name: 'Marketing Pipeline',
    stages: [
      { id: 'c8d1ce3e-c489-4145-8e13-029444c78ea7', name: 'New Lead' },
      { id: 'c55e952d-ff52-478e-8ef4-4eb5e445033c', name: 'Hot Lead' },
      { id: '3105e4b0-e1d3-4159-8360-2aa39b7958eb', name: 'New Booking' },
      { id: '034838fe-ced5-48b9-a6cc-d84ab3eb7434', name: 'Visit Attended' },
      { id: '73c4bda3-154b-4c3a-86b3-6d823fdb0bb4', name: 'Sale' },
      { id: '81272bed-ca29-4865-834b-882c6961be72', name: 'Left a Review' },
    ],
  },
  {
    id: 'mxFiMMkyMpKVE1y17eCB',
    name: 'Reactivation/ Win Back Pipeline',
    stages: [
      { id: '63589352-a2f4-46ad-a339-cc71c09c5df0', name: 'Past Customer/Cold Lead' },
      { id: '38aa90f7-8ccb-4566-8d6e-0404fc296ef2', name: 'Reactivation Sent' },
      { id: 'c9a6767e-c1ad-4a2d-8a39-ac9e51791493', name: 'Engaged' },
      { id: 'b4b979b6-b914-4620-919b-d5475e66082d', name: 'Interested' },
      { id: '9e3f79b6-b562-4f03-ad0a-4c0b22720162', name: 'Booking Created' },
      { id: '04ec9784-b180-443a-bf95-52f72403df9e', name: 'Won Back' },
      { id: '26b625fc-03e2-448b-96e9-96eef8d4e00a', name: 'Not Interested' },
      { id: '3334e5d7-53b1-49cb-8f36-ce34b5395c62', name: 'Do Not Contact' },
    ],
  },
  {
    id: 'TBpvmSWKwDTX8heKQ3VK',
    name: 'Lead',
    stages: [
      { id: '9096fb90-7a41-4ce6-842b-c082103c2bd5', name: 'New Lead' },
      { id: 'fccf4c5f-bc8a-4186-a88e-38542217470e', name: 'Warm Lead' },
      { id: '56599327-99a5-467c-94e7-618baf060404', name: 'Interested' },
      { id: '4696c413-c115-4514-ae2e-e66efdaf0b13', name: 'Appointment Set' },
      { id: 'a2f8383a-bb82-43aa-a5df-3ede936ea11c', name: 'Follow Up' },
    ],
  },
  {
    id: 'OwXzzBtm5hCsMwBnimwK',
    name: 'Acquisitions',
    stages: [
      { id: '92a35b8d-5fa6-44fb-b9f6-cf7745639cab', name: 'New' },
      { id: 'a431002a-56cf-490f-b548-78dc7cf77eec', name: 'Offer Sent' },
      { id: 'd2e292c5-57ac-49b1-92a8-76e4765d1ef0', name: 'Under Contract' },
      { id: '82299243-38c5-461a-a298-ee4f9e4525ea', name: 'Closed' },
    ],
  },
  {
    id: 'VL1sApF0aZTO1XfvirYh',
    name: 'Wholesaling',
    stages: [
      { id: '4b924d84-cac8-4d9b-af9f-595124edc719', name: 'New Deal' },
      { id: '4e17463f-019e-4729-b7e6-ffda2d8aa47c', name: 'Under Contract' },
      { id: 'b5639eea-bafd-473a-947e-d39932a7910a', name: 'Marketing' },
      { id: 'a49aa7ab-9bf1-47c5-939d-72311e41c74e', name: 'Sold' },
    ],
  },
  {
    id: '5ott9KMVDvLQqVxt3Oee',
    name: 'M2M',
    stages: [
      { id: 'ef4e77c7-7994-469b-a74d-81b14af43a30', name: 'New' },
      { id: 'f6196757-cf60-4086-9285-77f613d9b4e1', name: 'In Progress' },
      { id: 'd2fde1a7-dc3f-4a55-a495-e246ac977643', name: 'Closed' },
    ],
  },
  {
    id: '4vjV34x7owMUlmdxlNWH',
    name: 'Deal Board',
    stages: [
      { id: '94bc3b04-40b3-4c44-87dd-5beebc0db2e1', name: 'Active Deals' },
      { id: 'bd6946f1-0388-485a-a9a5-4b8eb3bd15b4', name: 'Under Contract' },
      { id: 'd1d369dc-84d5-4428-8836-397fe3a393bb', name: 'DNC' },
      { id: '7b47c7eb-18bb-4595-abd8-48beda6b68ec', name: 'Closed' },
    ],
  },
  {
    id: 'KCtQCaUsjYWZwkZHiNYq',
    name: 'Cash Buyers',
    stages: [
      { id: 'aec5666c-85c4-4b27-bf9e-f59bd3e5287b', name: 'New Buyer' },
      { id: 'f2def53e-007e-4027-993a-096ce1d43b6d', name: 'Active' },
      { id: '0075175a-39b2-46f4-b941-9bc22f0d9ecd', name: 'Closed Buyer' },
    ],
  },
  {
    id: 'acIK9O2fTD5QmLUF6YuG',
    name: 'Follow Up Pipeline',
    stages: [
      { id: '76cbc1cb-3c86-4b43-bda1-352cb4577a72', name: '30 Day' },
      { id: 'd87ebb83-3694-4b9c-ba3b-6d2e0040bbba', name: '60 Day' },
      { id: '416c82e8-f661-4bb8-8979-79d2b4521877', name: '90 Day' },
      { id: 'cbf199fb-21ef-4938-b4ff-2aae0a47ddfd', name: 'Long Term' },
    ],
  },
];

// ---- standalone helpers (hl.js semantics; getBallpark per spec) ----

/** Identical to hl.js normalizePhoneDigits. */
function normalizePhoneDigits(value) {
  if (value === undefined || value === null) return null;
  let d = String(value).replace(/\D/g, '');
  if (d.length === 11 && d.startsWith('1')) d = d.slice(1);
  return d.length === 10 ? d : null;
}

function firstPresent(obj, keys) {
  for (const k of keys) {
    const v = obj ? obj[k] : undefined;
    if (v !== undefined && v !== null && String(v).trim() !== '') return v;
  }
  return null;
}

/** Identical to hl.js customFieldValue. */
function customFieldValue(contact, fieldId, keyHints) {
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
  const raw =
    field.value !== undefined && field.value !== null && field.value !== ''
      ? field.value
      : field.fieldValue;
  if (raw === undefined || raw === null || raw === '') return null;
  const num = parseFloat(String(raw).replace(/[^0-9.\-]/g, ''));
  return Number.isFinite(num) ? num : null;
}

function validPrice(v) {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null;
}
function priceFromContact(contact, fieldId, hints, directKeys) {
  let v = customFieldValue(contact, fieldId, hints);
  if (v == null && contact) {
    // Direct / pricing-object shapes (enrollment-style records).
    const src = contact.pricing && typeof contact.pricing === 'object' ? contact.pricing : contact;
    for (const k of directKeys || []) {
      if (src && src[k] != null && src[k] !== '') {
        const n = parseFloat(String(src[k]).replace(/[^0-9.\-]/g, ''));
        if (Number.isFinite(n)) { v = n; break; }
      }
    }
  }
  return validPrice(v);
}

/**
 * Ballpark ONLY from complete server-approved pricing (r13-B).
 * Stored/client/manual/cache MAO/LAO — and MAO-only/LAO-only
 * derivations — never authorize a counter or a stated number.
 * (Function declarations below are hoisted.)
 */
function getBallpark(contact, config, nowMs) {
  const verified = getVerifiedPrice(contact, config, nowMs);
  if (!verified) return null;
  return { mao: verified.mao, lao: verified.lao };
}

const PRICED_VERIFIED_TAGS = ['priced-verified', 'listing-verified', 'listing verified'];

// r13 E/F/G: manual/import/stored pricing is NEVER verified. A tag,
// a marker custom field, or stored ARV/MAO/LAO numbers are assertions,
// not evidence. A contact's price is verified ONLY when the record
// carries server-stamped evidence-backed provenance (same shape as
// cc-workflow-engine/cc-enroll-api r13-F: non-manual/import/stored
// source + actor + evidence + checkedAt) with the verified/stampable
// flags set by that stamp path — and, when a full pricingEvidence
// record is present (cc-offer-loi stampable exact3), its numbers
// must match the pricing trio exactly. Server gate: SCREEN trio is
// stripped from every return (screenPricing always null) — stored
// numbers never display/copy/export or reach the bot unapproved.
const UNTRUSTED_PRICING_SOURCES = ['manual', 'import', 'stored', 'legacy',
  'unknown', 'dashboard', 'panel', 'csv', 'list-import'];
// r13-C: provenance is evidence-backed only while FRESH — one
// publication cycle of the governing MLS listing component (12h,
// cc-evidence-freshness). Expired/future checkedAt = SCREEN until
// re-derived server-side; numbers are kept, verification is not.
function evidenceBackedProvenance(p, nowMs) {
  if (!p || typeof p !== 'object') return false;
  const source = String(p.source || '').trim().toLowerCase();
  if (!source || UNTRUSTED_PRICING_SOURCES.includes(source)) return false;
  if (!String(p.actor || '').trim()) return false;
  const ev = p.evidence;
  const hasEvidence = (typeof ev === 'string' && ev.trim())
    || (ev && typeof ev === 'object' && Object.keys(ev).length > 0)
    || String(p.evidenceRef || '').trim();
  if (!hasEvidence) return false;
  return freshness.approvalFresh(p.checkedAt, nowMs);
}
function houseNumberOf(addr) {
  const m = String(addr || '').trim().match(/^(\d+)\b/);
  return m ? m[1] : '';
}
// Complete server evidence only (r13-B): exact3 stampable +
// listing not-found + explicit isLot/repairs (lot => $0) +
// gemini-comps-server provenance + property address + trio match.
// Supplied/stored/client evidence is a cross-check shape, never
// authority by itself — stampPricing re-derives server-side.
function pricingEvidenceMatches(ev, pricing, expected) {
  if (!ev || typeof ev !== 'object') return false;
  if (ev.approved !== true || ev.stampable !== true) return false;
  if (ev.headlineProvenance !== 'exact3' || ev.exact3EvidenceComplete !== true) return false;
  if (!(Number(ev.anchorCount) >= 3)) return false;
  if (ev.listingStatus !== 'not-found') return false;
  if (typeof ev.isLot !== 'boolean') return false;
  if (ev.repairs == null || !Number.isFinite(Number(ev.repairs)) || Number(ev.repairs) < 0) return false;
  if (ev.isLot && Number(ev.repairs) !== 0) return false;
  if (ev.isLot && !require('./cc-offer-loi.js').landEvidenceComplete(ev)) return false;
  if (!(Number(ev.checkedAt) > 0)) return false;
  if (!ev.provenance || String(ev.provenance.source || '').trim().toLowerCase() !== 'gemini-comps-server') return false;
  if (!freshness.approvalFresh(ev.checkedAt, expected && expected.nowMs)) return false;
  if (!evidenceBackedProvenance(ev.provenance, expected && expected.nowMs)) return false;
  if (!houseNumberOf(ev.propertyAddress)) return false;
  for (const k of ['arv', 'mao', 'lao']) {
    if (!(Number(pricing && pricing[k]) > 0)) return false;
    if (Math.round(Number(ev[k])) !== Math.round(Number(pricing[k]))) return false;
  }
  if (!(Number(pricing.lao) <= Number(pricing.mao) && Number(pricing.mao) <= Number(pricing.arv))) return false;
  if (expected) {
    if (typeof expected.isLot === 'boolean' && ev.isLot !== expected.isLot) return false;
    if (expected.repairs != null && Math.round(Number(ev.repairs)) !== Math.round(Number(expected.repairs))) return false;
    if (expected.address && houseNumberOf(expected.address)) {
      const offerLoi = require('./cc-offer-loi.js');
      const match = offerLoi.streetTokens(expected.address).length
        ? offerLoi.addressesMatch(ev.propertyAddress, expected.address)
        : houseNumberOf(ev.propertyAddress) === houseNumberOf(expected.address);
      if (!match) return false;
    }
  }
  return true;
}
// rec = enrollment record. True only on evidence-backed stamp.
function recordPricingVerified(rec, pricing, nowMs) {
  if (!rec || rec.pricingVerified !== true || rec.listingVerified !== true) return false;
  if (staleTrio.approvalRevoked(rec) || staleTrio.verdictBlocks(rec)) return false; // r15 revoked/SCREEN verdict
  if (rec.pricingStampable !== true && rec.stampable !== true) return false;
  if (!evidenceBackedProvenance(rec.pricingProvenance, nowMs)) return false;
  // r13-B: provenance-only / stored / cache records are NOT verified.
  const recAddr = rec.address1 || rec.address || rec.pricingAddress || '';
  if (!pricingEvidenceMatches(rec.pricingEvidence, pricing,
    { nowMs, address: recAddr || undefined })) return false;
  return true;
}

function contactPricing(contact, config) {
  return {
    arv: priceFromContact(contact, (config && config.arvFieldId) || ARV_FIELD_ID, ['arv'], ['arv', 'ARV']),
    mao: priceFromContact(contact, (config && config.maoFieldId) || MAO_FIELD_ID, ['mao'], ['mao', 'MAO']),
    lao: priceFromContact(contact, (config && config.laoFieldId) || LAO_FIELD_ID, ['lao'], ['lao', 'LAO']),
  };
}
function contactListingVerified(contact, config, nowMs) {
  if (!contact || contact.pricingVerified !== true) return false;
  if (!evidenceBackedProvenance(contact.pricingProvenance, nowMs)) return false;
  // No evidence record = no approval (stored trio/tag/cache bypass closed).
  return pricingEvidenceMatches(contact.pricingEvidence, contactPricing(contact, config),
    { address: contact.address1 || contact.address || '', nowMs });
}
function getVerifiedPrice(contact, config, nowMs) {
  if (!contactListingVerified(contact, config, nowMs)) return null;
  const pricing = contactPricing(contact, config);
  return { mao: pricing.mao, lao: pricing.lao, arv: pricing.arv };
}

// ---- phone / key helpers ----
function digitsOnly(v) {
  return String(v == null ? '' : v).replace(/\D/g, '');
}
function keyOf(idOrPhone) {
  let d = digitsOnly(idOrPhone);
  if (d.length === 10) d = '1' + d;
  return d || String(idOrPhone || '');
}
function e164Of(key, phone) {
  if (phone) {
    try { return lib.toE164(phone); } catch (e) { /* fall through */ }
  }
  const d = digitsOnly(key);
  return d ? '+' + d : '';
}
function toE164OrNull(v) {
  const d = normalizePhoneDigits(v);
  return d ? '+1' + d : null;
}

// ---- store helpers ----
function makeDefaultStore(name, event) {
  if (!blobs) throw new Error('The @netlify/blobs module is not installed.');
  try {
    if (typeof blobs.connectLambda === 'function' && event) blobs.connectLambda(event);
  } catch (e) { /* best-effort */ }
  return blobs.getStore(name);
}
async function readJson(s, key) {
  try {
    const v = await s.get(key, { type: 'json' });
    return v && typeof v === 'object' ? v : null;
  } catch (e) {
    return null;
  }
}
async function writeJson(s, key, obj) {
  await s.set(key, JSON.stringify(obj), { contentType: 'application/json' });
}

// Word-safe preview (Dec 1, 2026 — Conversations parity): same rule
// as cc-conversations-api.js / telnyx-webhook.js — duplicated, not
// imported, like the ET helpers.
function previewText(text, max) {
  const s = String(text == null ? '' : text).trim().replace(/\s+/g, ' ');
  if (!s || s.length <= max) return s;
  const cut = s.slice(0, max);
  const lastSpace = cut.lastIndexOf(' ');
  const head = lastSpace > max / 2 ? cut.slice(0, lastSpace) : cut;
  return head + '…';
}
// Last MANUAL outbound timestamp (Dec 1, 2026 — Conversations
// parity, "Manual Messages" sort): the newest message with
// dir 'out' AND kind 'manual' — the kind the Conversations
// composer stamps on a human send (cc-conversations-api.js).
// This client's sends carry via 'bot' and no kind, so they
// never count. Same helper shape as cc-conversations-api.js —
// duplicated, not imported, like previewText. 0 when none.
function lastManualAtOf(messages) {
  let at = 0;
  for (const m of messages || []) {
    if (m && m.dir === 'out' && m.kind === 'manual' && typeof m.at === 'number' && m.at > at) at = m.at;
  }
  return at;
}

// Wrong-house stamp guard (Dec 20, 2026): when the caller asserts
// which property the comps priced (pricing.address /
// opts.propertyAddress), refuse to stamp if the enrollment record
// is for a different house. No asserted address = legacy behavior;
// record with no address on file = stamp + remember the address.
function pricingAddressMatches(rec, asserted) {
  const want = String(asserted || '').trim();
  if (!want) return true;
  const have = [rec && (rec.address1 || rec.address), rec && rec.city, rec && rec.state, rec && (rec.postalCode || rec.zip)].filter(Boolean).join(' ');
  if (!String((rec && (rec.address1 || rec.address)) || '').trim()) return true;
  const core = (a) => {
    const suf = { street:'st', avenue:'ave', boulevard:'blvd', drive:'dr', road:'rd', lane:'ln', court:'ct', place:'pl', north:'n', south:'s', east:'e', west:'w' };
    const types = { st:1, ave:1, blvd:1, dr:1, rd:1, ln:1, ct:1, pl:1, way:1, ter:1, hwy:1, pkwy:1, cir:1, trl:1 };
    let t = String(a || '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter(Boolean)
      .filter((w) => !/^\d{5}$/.test(w)).map((w) => suf[w] || w);
    const ti = t.findIndex((w, i) => i >= 2 && types[w]);
    return ti >= 0 ? t.slice(0, ti) : t; /* type dropped: no-suffix typed address prefix-matches */
  };
  const a = core(want), b = core(have);
  if (!a.length || !b.length || a[0] !== b[0]) return false;
  const short = a.length <= b.length ? a : b, long = a.length <= b.length ? b : a;
  if (!short.every((w, i) => long[i] === w)) return false;
  /* r14 city/state/ZIP identity: same street in another city/state/ZIP
     is a different house — never stamp its pricing on this contact. */
  const zipOf = (s) => (String(s || '').match(/\b(\d{5})(?:-\d{4})?\b/) || [])[1] || '';
  const wz = zipOf(want); const hz = zipOf(have);
  if (wz && hz && wz !== hz) return false;
  const parts = want.split(',').map((x) => x.trim()).filter(Boolean);
  if (parts.length >= 2 && rec && rec.city) {
    const wc = parts[1].toLowerCase().replace(/[^a-z ]/g, ' ').split(/\s+/).filter(Boolean).join(' ');
    const hc = String(rec.city).toLowerCase().replace(/[^a-z ]/g, ' ').split(/\s+/).filter(Boolean).join(' ');
    if (wc && hc && wc !== hc && !/^[a-z]{2}$/.test(wc)) return false;
  }
  if (parts.length >= 3 && rec && rec.state) {
    const ws = ((parts.slice(2).join(' ').match(/\b([A-Za-z]{2})\b/) || [])[1] || '').toUpperCase();
    const hs = String(rec.state).trim().toUpperCase();
    if (ws && /^[A-Z]{2}$/.test(hs) && ws !== hs) return false;
  }
  return true;
}

class CcClient {
  constructor(opts) {
    const o = opts || {};
    this._conversations = o.conversations || null;
    this._enrollments = o.enrollments || null;
    this._opportunities = o.opportunities || null;
    this._appointmentsApi = o.appointmentsApi || appointmentsDefault;
    this._sendSms = o.sendSms || null;
    this._verifyOffer = o.verifyOffer || null; // tests only; prod re-derives via cc-offer-loi
    this._geminiHandler = o.geminiHandler || null;
    this._nowOpt = o.now != null ? o.now : null;
    // Lambda event for the current invocation (Netlify Functions v1:
    // getStore() without connectLambda(event) has no context — reads
    // miss, writes silently no-op. The vendored bot handler calls
    // hl.* with NO event argument, so method-level event params are
    // always undefined on the bot path; the event MUST ride on the
    // client. Set at construction (cc-bot-runner) and refreshed per
    // invocation via setEvent() so a warm container never reuses a
    // stale invocation's context.
    this._event = o.event || null;
    this.config = o.config || {};
    // Field IDs (HL parity), overridable via config like hl.js.
    this.arvFieldId = this.config.arvFieldId || ARV_FIELD_ID;
    this.maoFieldId = this.config.maoFieldId || MAO_FIELD_ID;
    this.laoFieldId = this.config.laoFieldId || LAO_FIELD_ID;
  }

  _now() {
    if (typeof this._nowOpt === 'function') return this._nowOpt();
    if (typeof this._nowOpt === 'number') return this._nowOpt;
    return Date.now();
  }
  // Refresh the Lambda event for the current invocation (see
  // constructor). A method-level event, when the caller passes one,
  // still wins over the stored one.
  setEvent(event) {
    this._event = event || null;
    return this;
  }
  _eventOr(event) { return event || this._event; }
  _convStore(event) { return this._conversations || makeDefaultStore(CONV_STORE, this._eventOr(event)); }
  _enrollStore(event) { return this._enrollments || makeDefaultStore(ENROLL_STORE, this._eventOr(event)); }
  _oppStore(event) { return this._opportunities || makeDefaultStore(OPP_STORE, this._eventOr(event)); }
  _sendSmsImpl() { return this._sendSms || lib.sendSms; }

  async _loadEnrollment(key, event) {
    return readJson(this._enrollStore(event), key);
  }
  async _loadThread(key, event) {
    const t = await readJson(this._convStore(event), key);
    if (t && Array.isArray(t.messages)) return t;
    if (t) { t.messages = Array.isArray(t.messages) ? t.messages : []; return t; }
    return null;
  }
  async _saveThread(thread, event, opts) {
    // Merge-atomic (Dec 5, 2026 — Janel double-text fix): the old
    // plain overwrite wiped a concurrent writer's messages. Two bot
    // runs sending at once interleaved their saves and left a stale
    // 'cc-<uuid>' queued ghost beside the real sent reply. Re-read
    // immediately before writing and union messages by id + botLog
    // entries, exactly like cc-bot-hook.js saveThread (in-memory
    // entries win on an id conflict; dnd is OR; unread takes the
    // max; scalar fields fill from fresh). Ghost healing rides the
    // same merge: a stored 'pending-*' entry matching a real id's
    // (dir|at|body|to), and a stored 'cc-<uuid>' entry named by
    // another message's localId, are that message before its rename
    // — drop them. A cc- entry with NO localId link is ambiguous
    // (send in flight, or crashed before the rename) and is never
    // dropped here — only a provable link heals. opts.dropIds
    // (string[]) additionally deletes named ids after the merge —
    // the duplicate-reply guard uses it to retract a queued record
    // that never sent.
    const cs = this._convStore(event);
    if (!Array.isArray(thread.messages)) thread.messages = [];
    let fresh = await readJson(cs, thread.key);
    // REFUSE TO SHRINK (Dec 13, 2026 — buyer inbound wipe).
    if (!fresh && thread.messages.length === 0
        && ((Array.isArray(thread.botLog) && thread.botLog.length) || thread.updatedAt)) {
      for (let i = 0; i < 3 && !fresh; i++) { await new Promise((r) => setTimeout(r, 150)); fresh = await readJson(cs, thread.key); }
      if (!fresh) {
        console.error('[cc-client] _saveThread aborted for ' + thread.key + ': empty in-memory thread, stored record unreadable (lag) — refusing to shrink');
        return thread;
      }
    }
    if (fresh && Array.isArray(fresh.messages)) {
      const byId = new Map();
      for (const m of fresh.messages) if (m && m.id) byId.set(m.id, m);
      for (const m of thread.messages) if (m && m.id) byId.set(m.id, m);
      const tripleOf = (m) => (m.dir || '') + '|' + (m.at || '') + '|' + String(m.body || '');
      const realKeys = new Set();
      for (const m of thread.messages) {
        if (m && m.id && !String(m.id).startsWith('pending-')) realKeys.add(tripleOf(m) + '|' + String(m.to || ''));
      }
      for (const [id, m] of [...byId.entries()]) {
        if (String(id).startsWith('pending-') && realKeys.has(tripleOf(m) + '|' + String(m.to || ''))) byId.delete(id);
      }
      const localIds = new Set();
      for (const m of byId.values()) {
        if (m && m.localId) localIds.add(String(m.localId));
      }
      for (const id of [...byId.keys()]) {
        if (String(id).startsWith('cc-') && localIds.has(String(id))) byId.delete(id);
      }
      if (opts && Array.isArray(opts.dropIds)) {
        for (const id of opts.dropIds) byId.delete(String(id));
      }
      const merged = [...byId.values()];
      const seenTriples = new Set(merged.map(tripleOf));
      for (const src of [fresh.messages, thread.messages]) {
        for (const m of src) {
          if (!m || m.id) continue;
          const t = tripleOf(m);
          if (!seenTriples.has(t)) {
            merged.push(m);
            seenTriples.add(t);
          }
        }
      }
      merged.sort((a, b) => (a.at || 0) - (b.at || 0));
      thread.messages = merged;
      if (Array.isArray(fresh.botLog)) {
        if (!Array.isArray(thread.botLog)) thread.botLog = [];
        const seenLog = new Set(thread.botLog.map((e) => (e.at || '') + '|' + (e.type || '') + '|' + String(e.decision || '')));
        for (const e of fresh.botLog) {
          const k = (e.at || '') + '|' + (e.type || '') + '|' + String(e.decision || '');
          if (!seenLog.has(k)) {
            thread.botLog.push(e);
            seenLog.add(k);
          }
        }
        thread.botLog.sort((a, b) => (a.at || 0) - (b.at || 0));
      }
      if (fresh.dnd === true) thread.dnd = true;
      thread.unread = Math.max(fresh.unread || 0, thread.unread || 0);
      if (!thread.phone && fresh.phone) thread.phone = fresh.phone;
      if (!thread.market && fresh.market) thread.market = fresh.market;
      if (!thread.name && fresh.name) thread.name = fresh.name;
      if (!thread.ourNumber && fresh.ourNumber) thread.ourNumber = fresh.ourNumber;
    } else if (opts && Array.isArray(opts.dropIds)) {
      // No fresh thread to merge against: apply the drop to the
      // in-memory copy only.
      const drop = new Set(opts.dropIds.map(String));
      thread.messages = thread.messages.filter((m) => !(m && m.id && drop.has(String(m.id))));
    }
    if (thread.messages.length > MAX_MESSAGES_PER_THREAD) {
      thread.messages = thread.messages.slice(-MAX_MESSAGES_PER_THREAD);
    }
    thread.updatedAt = this._now();
    await writeJson(cs, thread.key, thread);
    // Refresh the store 'index' entry — same shape as telnyx-webhook.js.
    const idx = (await readJson(cs, 'index')) || { updatedAt: 0, threads: {} };
    if (!idx.threads || typeof idx.threads !== 'object') idx.threads = {};
    // Preview/lastDir come from the last REAL message, never a Sam
    // note / draft suggestion / DND system line (kind 'note' /
    // 'suggestion' / 'dnd-event') — a DND seal must never become
    // the preview or flip lastStatus.
    let last = null;
    for (let i = thread.messages.length - 1; i >= 0; i--) {
      const cand = thread.messages[i];
      if (cand && cand.kind !== 'note' && cand.kind !== 'suggestion' && cand.kind !== 'dnd-event') {
        last = cand;
        break;
      }
    }
    idx.threads[thread.key] = {
      phone: thread.phone,
      name: thread.name || '',
      market: thread.market || '',
      preview: last ? previewText(last.body, 120) : '',
      lastAt: last ? last.at : thread.updatedAt || 0,
      lastDir: last ? last.dir : null,
      // Dec 1, 2026 — failures census: this writer used to drop
      // lastStatus, so every bot send via cc-client wiped the thread
      // from the Failed filter and its ✗ pill. Same shape as the
      // other writers now.
      lastStatus: last ? (last.status || '') : '',
      // Dec 1, 2026 — Conversations parity ("Manual Messages" sort):
      // ms epoch of the last MANUAL outbound (kind 'manual'), else 0.
      lastManualAt: lastManualAtOf(thread.messages),
      unread: thread.unread || 0,
    };
    idx.updatedAt = Date.now();
    await writeJson(cs, 'index', idx);
    return thread;
  }

  // ---- contacts ----
  async getContact(contactId, event) {
    const key = keyOf(contactId);
    const rec = await this._loadEnrollment(key, event);
    if (rec) {
      // Spec: customFields carry ONLY the pricing trio, each entry
      // exactly {id, value} (the production HL shape).
      const customFields = [];
      const pricingSrc = rec.pricing && typeof rec.pricing === 'object' ? rec.pricing : {};
      const pricing = {
        arv: pricingSrc.arv != null ? pricingSrc.arv : rec.arv != null ? rec.arv : null,
        mao: pricingSrc.mao != null ? pricingSrc.mao : rec.mao != null ? rec.mao : null,
        lao: pricingSrc.lao != null ? pricingSrc.lao : rec.lao != null ? rec.lao : null,
      };
      // r13: offerable trio + verified tags reach the bot ONLY on
      // evidence-backed stamp. Manual/import/stored/SCREEN pricing
      // is withheld from customFields and stripped from the return
      // entirely (screenPricing null, requalification flagged).
      const pricingVerified = recordPricingVerified(rec, pricing, this._now());
      const evidenceFreshness = freshness.approvalFreshness(
        (rec.pricingEvidence && rec.pricingEvidence.checkedAt)
          || (rec.pricingProvenance && rec.pricingProvenance.checkedAt), this._now());
      if (pricingVerified) {
        const trio = [[ARV_FIELD_ID, pricing.arv], [MAO_FIELD_ID, pricing.mao], [LAO_FIELD_ID, pricing.lao]];
        for (const [fid, val] of trio) {
          if (val != null && val !== '' && !customFields.some((f) => f.id === fid)) {
            customFields.push({ id: fid, value: String(val) });
          }
        }
      }
      const name = rec.name || [rec.firstName, rec.lastName].filter(Boolean).join(' ') || '';
      const firstName = rec.firstName || rec.givenName || (name ? name.split(/\s+/)[0] : '');
      const out = {
        id: key,
        phone: e164Of(key, rec.phone),
        name,
        firstName,
        email: rec.email || '',
        address1: rec.address1 || rec.address || '',
        city: rec.city || '',
        state: rec.state || '',
        postalCode: rec.postalCode || rec.zip || '',
        tags: (Array.isArray(rec.tags) ? rec.tags.map((t) => String(t)) : [])
          .filter((t) => pricingVerified
            || !PRICED_VERIFIED_TAGS.includes(t.trim().toLowerCase())),
        dnd: !!rec.dnd,
        customFields,
        pricingVerified,
        pricingProvenance: pricingVerified ? (rec.pricingProvenance || null) : null,
        pricingEvidence: pricingVerified ? (rec.pricingEvidence || null) : null,
        pricingIsLot: pricingVerified && rec.pricingEvidence ? rec.pricingEvidence.isLot === true : null,
        pricingRepairs: pricingVerified && rec.pricingEvidence ? Number(rec.pricingEvidence.repairs) : null,
        pricingEvidenceExpired: !pricingVerified && evidenceFreshness.reason === 'expired',
        pricingEvidenceExpiresAt: evidenceFreshness.expiresAt,
        screenPricing: null,
        requalificationRequired: !pricingVerified
          && (pricing.arv != null || pricing.mao != null || pricing.lao != null),
      };
      if (rec.phoneType) out.phoneType = rec.phoneType;
      return out;
    }
    const thread = await this._loadThread(key, event);
    if (!thread) return null;
    const name = thread.name || '';
    const out = {
      id: key,
      phone: e164Of(key, thread.phone),
      name,
      firstName: name ? name.split(/\s+/)[0] : '',
      email: thread.email || '',
      address1: thread.address1 || '',
      city: thread.city || '',
      state: thread.state || '',
      postalCode: thread.postalCode || '',
      // Thread-only contact has no pricing evidence: verified tags
      // never ride (r13).
      tags: (Array.isArray(thread.tags) ? thread.tags.map((t) => String(t)) : [])
        .filter((t) => !PRICED_VERIFIED_TAGS.includes(t.trim().toLowerCase())),
      dnd: !!thread.dnd,
      customFields: [],
      pricingVerified: false,
    };
    if (thread.phoneType) out.phoneType = thread.phoneType;
    return out;
  }

  async _ensureEnrollment(key, event) {
    const es = this._enrollStore(event);
    let rec = await readJson(es, key);
    if (!rec) {
      const now = this._now();
      rec = {
        key,
        phone: e164Of(key),
        tags: [],
        dnd: false,
        status: 'stub',
        stub: true,
        createdAt: now,
        updatedAt: now,
      };
    }
    return { es, rec };
  }

  async setDnd(contactId, event) {
    const key = keyOf(contactId);
    const { es, rec } = await this._ensureEnrollment(key, event);
    rec.dnd = true;
    rec.updatedAt = this._now();
    await writeJson(es, key, rec);
    return { id: key, dnd: true };
  }

  async addTags(contactId, tags, event) {
    const key = keyOf(contactId);
    const { es, rec } = await this._ensureEnrollment(key, event);
    const cur = Array.isArray(rec.tags) ? rec.tags.map((t) => String(t)) : [];
    const have = cur.map((t) => t.trim().toLowerCase());
    for (const t of tags || []) {
      const tag = String(t || '').trim();
      // r13: verified pricing tags are minted ONLY by the
      // evidence-backed stampPricing path, never by tagging.
      if (PRICED_VERIFIED_TAGS.includes(tag.toLowerCase())) continue;
      if (tag && !have.includes(tag.toLowerCase())) {
        cur.push(tag);
        have.push(tag.toLowerCase());
      }
    }
    rec.tags = cur;
    rec.updatedAt = this._now();
    await writeJson(es, key, rec);
    return { id: key, tags: cur };
  }

  // Dec 12, 2026 (make-me-an-offer LOI): stamp the Gemini ARV/MAO/LAO
  // the LOI used onto the enrollment pricing trio.
  // r13-B lot/SCREEN gate: verification requires a COMPLETE supplied
  // trio (stored values never fill gaps), an asserted address, and
  // ALWAYS a fresh server re-derivation (cc-offer-loi verifyOffer)
  // reproducing the exact trio + isLot + repairs. Supplied
  // pricing.evidence (handler passes numbers.evidence/isLot/repairs)
  // is only a cross-check against the re-derived evidence — forged,
  // cached, client, manual, SCREEN or incomplete evidence can never
  // stamp verified. Anything else saves as SCREEN display pricing:
  // flags/tags/evidence cleared, requalification required.
  async stampPricing(contactId, pricing, event) {
    const key = keyOf(contactId);
    const { es, rec } = await this._ensureEnrollment(key, event);
    const assertedAddr = (pricing && (pricing.address || pricing.propertyAddress)) || '';
    if (!pricingAddressMatches(rec, assertedAddr)) {
      return { id: key, pricing: null, pricingVerified: false,
        refused: 'property-mismatch', screen: true };
    }
    if (assertedAddr) rec.pricingAddress = String(assertedAddr).slice(0, 200);
    const supplied = {};
    let complete = true;
    for (const k of ['arv', 'mao', 'lao']) {
      const v = pricing && Number(pricing[k]);
      if (Number.isFinite(v) && v > 0) supplied[k] = Math.round(v);
      else complete = false;
    }
    if (complete && !(supplied.lao <= supplied.mao && supplied.mao <= supplied.arv)) complete = false;
    const isLot = pricing && pricing.isLot === true;
    const repairs = pricing && pricing.repairs != null && Number.isFinite(Number(pricing.repairs))
      ? Math.round(Number(pricing.repairs)) : null;
    if (isLot && repairs !== 0) complete = false;
    // r15 stale-trio: supplied numbers are NOT merged into storage
    // unless the fresh server re-derivation below approves them.
    // A SCREEN outcome blanks the previously stored trio. `supplied`
    // alone decides verification.

    let evidence = null;
    if (complete && assertedAddr) {
      try {
        const verify = this._verifyOffer
          || ((addr, amt, o) => require('./cc-offer-loi.js')
            .verifyOfferServer(addr, amt, o, { geminiHandler: this._geminiHandler }));
        const gate = await verify(assertedAddr, supplied.lao,
          { repairs: repairs == null ? undefined : repairs, isLot, nowMs: this._now() });
        const expected = { isLot, repairs, address: assertedAddr, nowMs: this._now() };
        if (gate && gate.ok
            && pricingEvidenceMatches(gate.evidence, supplied, expected)) {
          const claimed = (pricing && (pricing.evidence || pricing.pricingEvidence)) || null;
          // Claimed evidence, when handed over, must match the fresh
          // server evidence exactly (trio/isLot/repairs/address).
          if (!claimed || pricingEvidenceMatches(claimed, supplied, expected)) {
            evidence = gate.evidence;
          }
        }
      } catch (e) { evidence = null; }
    }

    if (evidence) {
      delete rec.valuationVerdict; delete rec.pricingVerdict;
      rec.pricing = { ...supplied };
      rec.pricingEvidence = evidence;
      rec.pricingProvenance = evidence.provenance;
      rec.pricingVerified = true;
      rec.listingVerified = true;
      rec.pricingStampable = true;
      rec.stampable = true;
      rec.pricingRequalificationRequired = false;
      rec.requalificationRequired = false;
      const tags = Array.isArray(rec.tags) ? rec.tags.map((t) => String(t)) : [];
      if (!tags.some((t) => t.trim().toLowerCase() === 'priced-verified')) tags.push('priced-verified');
      rec.tags = tags;
      rec.updatedAt = this._now();
      await writeJson(es, key, rec);
      return { id: key, pricing: { ...supplied }, pricingVerified: true, pricingEvidence: evidence };
    }

    // SCREEN stamp: never verified, never sendable, never stored.
    // Blank the old trio so it cannot reappear anywhere.
    staleTrio.blankStoredTrio(rec, 'screen-stamp');
    rec.pricingEvidence = null;
    rec.pricingProvenance = {
      source: 'stored', actor: 'cc-client-stampPricing',
      evidence: null, checkedAt: null, recordedAt: this._now(),
      assertedListingVerified: !!(pricing && pricing.listingVerified),
    };
    rec.pricingVerified = false;
    rec.listingVerified = false;
    rec.pricingStampable = false;
    rec.stampable = false;
    rec.pricingRequalificationRequired = true;
    rec.requalificationRequired = true;
    if (Array.isArray(rec.tags)) {
      rec.tags = rec.tags.filter(
        (t) => !PRICED_VERIFIED_TAGS.includes(String(t).trim().toLowerCase()));
    }
    rec.updatedAt = this._now();
    await writeJson(es, key, rec);
    return { id: key, pricing: null, pricingVerified: false,
      refused: complete ? 'unapproved-evidence' : 'incomplete-pricing',
      screen: true, requalificationRequired: true };
  }

  // ---- conversations ----
  async findConversationId(contactId, event) {
    const key = keyOf(contactId);
    const thread = await readJson(this._convStore(event), key);
    return thread ? key : null;
  }

  async getMessages(conversationId, limit = 100, event) {
    const key = keyOf(conversationId);
    const thread = await this._loadThread(key, event);
    if (!thread) return [];
    const lim = limit == null ? 100 : Number(limit);
    // System notes (kind 'note' — Sam's post-call handoff — and kind
    // 'suggestion' — a draft bot suggestion) are NOT history: Amber
    // must never see a Sam note as a seller text, and a note must
    // never be the "latest inbound" the guards act on.
    const msgs = (thread.messages || []).filter(
      (m) => m && m.kind !== 'note' && m.kind !== 'suggestion'
    );
    const slice = lim > 0 ? msgs.slice(-lim) : msgs.slice();
    return slice.map((m) => ({
      id: m.id,
      direction: m.dir === 'in' ? 'inbound' : 'outbound',
      body: m.body || '',
      type: 2,
      dateAdded: m.at != null ? new Date(m.at).toISOString() : null,
      to: m.to != null ? m.to : null,
      from: m.from != null ? m.from : null,
      toNumber: normalizePhoneDigits(m.to),
      fromNumber: normalizePhoneDigits(m.from),
      // Dec 5, 2026 (David re-diagnosis): the inbound this outbound
      // answers, when the sender stamped it — the handler's step-12
      // per-inbound pre-check reads it. Absent on legacy / manual
      // records; callers must treat a missing replyTo as "unknown",
      // never as a match.
      replyTo: m.replyTo != null ? m.replyTo : null,
      // Dec 5, 2026 (B10 invariant): the send status, so the
      // read-side dedupe (step 12, identical-body, offer) can skip
      // FAILED sends — a failed send stays retryable and must never
      // read as "already replied". Absent on malformed records ('').
      status: m.status != null ? m.status : '',
    }));
  }

  // Byte-identical bot reply already queued/sent on this thread
  // within DUPLICATE_REPLY_WINDOW_MS? Excludes the caller's own
  // just-saved record (same id). Only queued/sent/delivered count
  // — a failed send must stay retryable. A record with no timestamp
  // is treated as outside the window (fail toward sending — the
  // race signature is seconds-apart). Returns the existing message
  // or null. The caller re-reads FRESH (not the in-memory thread)
  // so a concurrent run's queued record is visible.
  //
  // Tie-break (Dec 5, 2026): two racing runs can BOTH see each
  // other's queued record — if each suppressed on any match, both
  // would stand down and the seller would get NO reply. So among
  // all matching records (mine included) the one with the LOWEST
  // index in the fresh messages array wins — it was saved first.
  // I suppress only when a matching record sits EARLIER than mine;
  // when I am earliest (or mine is the only match) I proceed. The
  // fresh array order is the save order (merge-atomic _saveThread
  // appends new records), so both guards reach the same verdict
  // and exactly one run sends, whichever interleaving lands. My
  // record missing from the fresh read means the match was saved
  // before my guard read, so I stand down.
  async _findDuplicateReply(key, msg, event) {
    const fresh = await this._loadThread(key, event);
    if (!fresh || !Array.isArray(fresh.messages)) return null;
    const target = normalizeReplyBody(msg.body);
    if (!target) return null;
    const now = this._now();
    let myIdx = -1;
    let earliest = null;
    let earliestIdx = -1;
    for (let i = 0; i < fresh.messages.length; i++) {
      const m = fresh.messages[i];
      if (!m || m.dir !== 'out') continue;
      if (m.id === msg.id) { myIdx = i; continue; }
      if (m.status !== 'queued' && m.status !== 'sent' && m.status !== 'delivered') continue;
      if (!(m.at || 0) || now - (m.at || 0) > DUPLICATE_REPLY_WINDOW_MS) continue;
      if (normalizeReplyBody(m.body) !== target) continue;
      if (!earliest) { earliest = m; earliestIdx = i; }
    }
    if (!earliest) return null;
    if (myIdx !== -1 && myIdx < earliestIdx) return null;
    return earliest;
  }

  // A bot reply to THIS inbound already queued/sent on this thread?
  // Dec 5, 2026 (David re-diagnosis): the two live replies had
  // DIFFERENT bodies, so the byte-identical guard above cannot catch
  // the shape — the second run generated a different text for the
  // same inbound. The link that catches it is replyTo: every bot
  // send stamps the inbound id it answers, so a second send for the
  // same inbound id is a duplicate no matter what the model wrote.
  // Same contract as _findDuplicateReply: fresh re-read (a
  // concurrent run's queued record must be visible), only
  // queued/sent/delivered count (a failed send stays retryable), the
  // same window, and the same first-saved-wins tie-break — I suppress
  // only when a matching record sits EARLIER than mine, so two racing
  // sends can never both stand down. No replyTo on my record (a
  // manual or legacy caller) means no match — fail toward sending.
  // Returns the prior message or null.
  async _findPriorReplyForInbound(key, msg, event) {
    if (!msg || !msg.replyTo) return null;
    const fresh = await this._loadThread(key, event);
    if (!fresh || !Array.isArray(fresh.messages)) return null;
    const target = String(msg.replyTo);
    const now = this._now();
    let myIdx = -1;
    let earliest = null;
    let earliestIdx = -1;
    for (let i = 0; i < fresh.messages.length; i++) {
      const m = fresh.messages[i];
      if (!m || m.dir !== 'out') continue;
      if (m.id === msg.id) { myIdx = i; continue; }
      if (m.via !== 'bot') continue;
      if (!m.replyTo || String(m.replyTo) !== target) continue;
      if (m.status !== 'queued' && m.status !== 'sent' && m.status !== 'delivered') continue;
      if (!(m.at || 0) || now - (m.at || 0) > DUPLICATE_REPLY_WINDOW_MS) continue;
      if (!earliest) { earliest = m; earliestIdx = i; }
    }
    if (!earliest) return null;
    if (myIdx !== -1 && myIdx < earliestIdx) return null;
    return earliest;
  }

  // Fresh-state seal gate, run at send time and again immediately
  // before the carrier send. Returns a suppression reason or null.
  // A reply is suppressed when the contact sealed since generation,
  // or any inbound NEWER than the one this reply answers (by thread
  // position; latest inbound when replyTo is unknown) classifies as
  // a seal. History up to that inbound rides along so context rules
  // (bare "No" answering a live question, callback requests) hold.
  async _sendTimeSealReason(key, msg, event) {
    const freshEnroll = await this._loadEnrollment(key, event);
    const freshThread = await this._loadThread(key, event);
    if ((freshEnroll && freshEnroll.dnd) || (freshThread && freshThread.dnd)) return 'dnd-sealed';
    if (!freshThread || !Array.isArray(freshThread.messages)) return null;
    const msgs = freshThread.messages;
    let answeredIdx = -1;
    if (msg.replyTo) {
      for (let i = 0; i < msgs.length; i++) {
        if (msgs[i] && String(msgs[i].id) === String(msg.replyTo)) { answeredIdx = i; break; }
      }
    }
    for (let i = 0; i < msgs.length; i++) {
      const m = msgs[i];
      if (!m || m.dir !== 'in' || m.kind === 'note' || m.kind === 'suggestion') continue;
      if (answeredIdx !== -1 && i <= answeredIdx) continue;
      if (answeredIdx === -1 && msg.replyTo) {
        // Answered inbound not visible in the fresh copy (blob lag):
        // only inbounds stamped after this reply was queued count.
        if (!((m.at || 0) > (msg.at || 0))) continue;
      }
      if (answeredIdx === -1 && !msg.replyTo) {
        // Unknown target: only the latest inbound can suppress, and
        // never the condolence text itself.
        const inbounds = msgs.filter((x) => x && x.dir === 'in' && x.kind !== 'note' && x.kind !== 'suggestion');
        if (m !== inbounds[inbounds.length - 1]) continue;
        if (botGuards && String(msg.body || '').trim() === botGuards.CONDOLENCE_TEXT) return null;
      }
      const history = msgs.slice(0, i + 1).map((x) => ({
        direction: x && x.dir === 'in' ? 'inbound' : 'outbound',
        body: String((x && x.body) || ''),
      }));
      const category = sendTimeSealCategory(m.body, history);
      if (category) return 'sealed:' + category;
    }
    return null;
  }

  async sendSms(opts, event) {
    const o = opts || {};
    let message = o.message != null ? o.message : o.body;
    if (botWordfilter && typeof message === 'string') {
      message = botWordfilter.enforceOneQuestion(message);
    }
    const key = keyOf(o.contactId || o.conversationId);
    const enrollment = await this._loadEnrollment(key, event);
    let thread = await this._loadThread(key, event);
    const sellerE164 = e164Of(key, (enrollment && enrollment.phone) || (thread && thread.phone));
    const sellerDigits = normalizePhoneDigits(sellerE164);
    const market = (enrollment && enrollment.market) || (thread && thread.market) || o.market || '';

    // From derivation: explicit > last inbound's `to` > sender pool.
    let from = null;
    const explicit = toE164OrNull(o.fromNumber || o.from);
    if (explicit && normalizePhoneDigits(explicit) !== sellerDigits) from = explicit;
    if (!from && thread) {
      const msgs = thread.messages || [];
      for (let i = msgs.length - 1; i >= 0; i--) {
        if (msgs[i].dir === 'in') {
          const cand = toE164OrNull(msgs[i].to);
          if (cand && normalizePhoneDigits(cand) !== sellerDigits) from = cand;
          break;
        }
      }
    }
    if (!from && market) {
      try {
        const pick = lib.pickFromNumber || lib.pickSender;
        if (typeof pick === 'function') from = pick.call(lib, market);
      } catch (e) { /* pool empty — the send below fails closed */ }
    }

    if (!thread) {
      thread = {
        key,
        phone: sellerE164,
        name: (enrollment && enrollment.name) || '',
        market: market || '',
        messages: [],
        unread: 0,
        botLog: [],
      };
    }
    if (!Array.isArray(thread.messages)) thread.messages = [];
    if (!Array.isArray(thread.botLog)) thread.botLog = [];
    if (sellerE164) thread.phone = sellerE164;
    if (market && !thread.market) thread.market = market;
    if (from) thread.ourNumber = from;

    const now = this._now();
    const msg = {
      id: 'cc-' + crypto.randomUUID(),
      dir: 'out',
      body: String(message == null ? '' : message),
      at: now,
      status: 'queued',
      from: from || '',
      to: sellerE164,
      via: 'bot',
      // Dec 5, 2026 (David re-diagnosis): the inbound this reply
      // answers. The per-inbound send-once guard below keys on it —
      // a second send for the same inbound is a duplicate whatever
      // the model wrote. Callers that do not know the inbound leave
      // it null and only the byte-identical guard applies.
      replyTo: o.replyTo != null ? String(o.replyTo) : null,
    };
    thread.messages.push(msg);
    await this._saveThread(thread, event);

    // Send-time seal gate (Dec 9, 2026 — Anthony Boyd duplicate after
    // opt-out; Dec 14, 2026 — Stephanie Crockett have-offer race):
    // re-read enrollment + thread FRESH; if DND sealed since
    // generation, or any inbound newer than the one this reply
    // answers classifies as a seal (have-offer, sold, listed,
    // opt-out, hostile, deceased, rejection, $500K ask), retract
    // and do not send. Zero bot replies after a seal.
    {
      const sealReason = await this._sendTimeSealReason(key, msg, event);
      if (sealReason) {
        thread.messages = thread.messages.filter((m) => m !== msg);
        await this._saveThread(thread, event, { dropIds: [msg.id] });
        return { id: null, conversationId: key, fromNumber: from || '', suppressed: true, suppressedReason: sealReason };
      }
    }

    // Per-inbound send-once guard (Dec 5, 2026 — David
    // re-diagnosis): a bot reply to this inbound already queued or
    // sent on this thread is a racing second evaluation of the same
    // inbound, not a second message the seller needs — even when
    // the two texts differ. Runs FIRST (exact key) and carries the
    // same first-saved-wins tie-break as the identical-body guard
    // below, so exactly one run sends in every interleaving.
    const prior = await this._findPriorReplyForInbound(key, msg, event);
    if (prior) {
      thread.messages = thread.messages.filter((m) => m !== msg);
      await this._saveThread(thread, event, { dropIds: [msg.id] });
      return { id: prior.id || null, conversationId: key, fromNumber: from || '', suppressed: true, suppressedReason: 'duplicate-reply-inbound' };
    }

    // Duplicate-reply guard (Dec 5, 2026 — Janel double-text fix):
    // a byte-identical reply already queued or sent on this thread
    // within the window is a racing second run for a near-duplicate
    // inbound, not a second message the seller needs. The check
    // runs AFTER save #1 on a FRESH re-read, and _findDuplicateReply
    // carries a first-saved-wins tie-break, so in every interleaving
    // exactly one run sends and the other stands down. A suppressed
    // run retracts its queued record (it never sent) and returns the
    // already-sent message's id with suppressed:true, so callers
    // that mark a draft 'sent' still record the real id.
    const dup = await this._findDuplicateReply(key, msg, event);
    if (dup) {
      thread.messages = thread.messages.filter((m) => m !== msg);
      await this._saveThread(thread, event, { dropIds: [msg.id] });
      return { id: dup.id || null, conversationId: key, fromNumber: from || '', suppressed: true, suppressedReason: 'duplicate-reply' };
    }

    // Final duplicate re-check immediately before the carrier send —
    // a concurrent run's queued record may only become visible now
    // (blob read-after-write lag was the Anthony Boyd shape).
    // Dec 10, 2026 (Troy — Suzanna Moore second reply): the final
    // re-check must ALSO re-run the per-inbound guard. Two racing
    // runs write DIFFERENT texts; blob lag hid the first queued
    // record at the first per-inbound check, and the identical-body
    // re-check below could never catch different wording.
    const prior2 = await this._findPriorReplyForInbound(key, msg, event);
    if (prior2) {
      thread.messages = thread.messages.filter((m) => m !== msg);
      await this._saveThread(thread, event, { dropIds: [msg.id] });
      return { id: prior2.id || null, conversationId: key, fromNumber: from || '', suppressed: true, suppressedReason: 'duplicate-reply-inbound' };
    }
    const dup2 = await this._findDuplicateReply(key, msg, event);
    if (dup2) {
      thread.messages = thread.messages.filter((m) => m !== msg);
      await this._saveThread(thread, event, { dropIds: [msg.id] });
      return { id: dup2.id || null, conversationId: key, fromNumber: from || '', suppressed: true, suppressedReason: 'duplicate-reply' };
    }
    // Final seal re-check immediately before the carrier send
    // (Dec 14, 2026 — Stephanie Crockett): a have-offer / seal
    // inbound, or the seal itself, may only become visible now
    // (blob read-after-write lag). A queued reply never outruns it.
    const sealReason2 = await this._sendTimeSealReason(key, msg, event);
    if (sealReason2) {
      thread.messages = thread.messages.filter((m) => m !== msg);
      await this._saveThread(thread, event, { dropIds: [msg.id] });
      return { id: null, conversationId: key, fromNumber: from || '', suppressed: true, suppressedReason: sealReason2 };
    }

    let sent;
    try {
      sent = await this._sendSmsImpl()({
        from: from || undefined,
        to: sellerE164,
        body: msg.body,
        market: market || undefined,
      });
    } catch (e) {
      msg.status = 'failed';
      msg.failureReason = String((e && e.message) || e);
      await this._saveThread(thread, event);
      throw e;
    }
    const telnyxId = (sent && (sent.id || sent.telnyxId)) || null;
    const effectiveFrom = from || (sent && sent.from) || '';
    msg.status = 'sent';
    // The stored id IS the Telnyx id — that is what telnyx-webhook's
    // applyEvent matches delivery/failure updates by, so a reply that
    // kept its 'cc-<uuid>' id could never advance past "Sent". The
    // local id is kept in `localId` for dedupe. (Same shape as the
    // manual-send path in cc-conversations-api.js.)
    if (telnyxId) {
      msg.localId = msg.id;
      msg.id = telnyxId;
      msg.telnyxId = telnyxId;
    }
    if (effectiveFrom) {
      msg.from = effectiveFrom;
      thread.ourNumber = effectiveFrom;
    }
    await this._saveThread(thread, event);
    // Live client only: Suggest/dry-run capture runs on injected
    // mem stores + a capturing transport and must never clear real
    // bell flags for a draft that did not go out.
    if (botAlerts && botAlerts.resolveAnsweredFlags && !this._conversations && !this._sendSms) {
      try { await botAlerts.resolveAnsweredFlags(this._eventOr(event), key, msg.at); } catch (e) { /* bell best-effort */ }
    }
    return { id: telnyxId, conversationId: key, fromNumber: effectiveFrom };
  }

  // ---- calendars / appointments ----
  async getFreeSlots(calendarId, startMs, endMs, event) {
    const appts = await this._appointmentsApi.listAppointments({ fromMs: startMs, toMs: endMs }, this._eventOr(event));
    return slots.generateFreeSlots(appts || [], startMs, endMs);
  }

  async getCalendarEvents(calendarId, startMs, endMs, event) {
    const appts = await this._appointmentsApi.listAppointments({ fromMs: startMs, toMs: endMs }, this._eventOr(event));
    return (appts || [])
      .filter((a) => {
        const st = String(a.status || '').toLowerCase();
        if (st === 'cancelled' || st === 'invalid') return false;
        if (a.calendarId && calendarId && String(a.calendarId) !== String(calendarId)) return false;
        return !!(a.startISO || a.startTime) && !!(a.endISO || a.endTime);
      })
      .map((a) => ({
        id: a.id,
        calendarId: a.calendarId || calendarId,
        status: String(a.status || '').toLowerCase(),
        startTime: a.startISO || a.startTime,
        endTime: a.endISO || a.endTime,
      }));
  }

  async createAppointment(opts, event) {
    const o = opts || {};
    const key = o.contactId ? keyOf(o.contactId) : null;
    const enrollment = key ? await this._loadEnrollment(key, event) : null;
    // Thread fallback (Dec 1, 2026 — booking-address permanent fix):
    // when no enrollment matches, the conversation thread is the next
    // address source (a seller who stated the property in chat). The
    // appointments layer still fail-closes when neither carries one.
    const fallback = enrollment ? null : (key ? await this.getContact(key, event).catch(() => null) : null);
    const src = enrollment || fallback || {};
    const rec = await this._appointmentsApi.createAppointment({
      calendarId: o.calendarId || appointmentsDefault.CALENDAR_ID,
      contactId: key,
      phone: (src && src.phone) || (key ? e164Of(key) : ''),
      name: (src && src.name) || o.name || '',
      email: (src && src.email) || o.email || '',
      address1: (src && (src.address1 || src.address)) || o.address1 || '',
      city: (src && src.city) || o.city || '',
      state: (src && src.state) || o.state || '',
      postalCode: (src && (src.postalCode || src.zip)) || o.postalCode || o.zip || '',
      market: (enrollment && enrollment.market) || o.market || '',
      tags: (src && Array.isArray(src.tags) ? src.tags.map((t) => String(t)) : (Array.isArray(o.tags) ? o.tags.map((t) => String(t)) : [])),
      title: o.title || '',
      startISO: o.startISO || o.startTime,
      endISO: o.endISO || o.endTime,
      source: 'bot',
    }, this._eventOr(event));
    return {
      id: rec.id,
      calendarId: rec.calendarId,
      title: rec.title,
      startTime: rec.startISO,
      endTime: rec.endISO,
      status: rec.status || 'confirmed',
      hlEventId: rec.hlEventId || null,
      hlSync: rec.hlSync || null,
    };
  }

  async getUpcomingAppointments(calendarId, contactId, nowMs, event) {
    const now = nowMs != null ? nowMs : this._now();
    const key = keyOf(contactId);
    const appts = await this._appointmentsApi.listAppointments(
      { fromMs: now, toMs: now + 365 * 24 * 60 * 60 * 1000 }, this._eventOr(event));
    // Overlap listing from `now` includes in-progress appointments
    // (endMs > now); the filter below drops already-ended ones.
    // HARDENED (Nov 27, 2026 — Paula booked-silent): the old filter
    // let records with missing status / contactId / calendarId pass
    // EVERY check, so a cancelled-then-recreated (or otherwise
    // half-written) row silenced the bot for a seller with no live
    // booking. Now: the contact must POSITIVELY match this seller
    // (a missing contactId is not a match), the calendar must match
    // when the query names one, and the status must be present and
    // non-terminal after trim + lowercase — a record with NO status
    // is not a provable booking and must not silence the bot. (HL
    // twins always carry contactId + status 'confirmed' by default
    // and calendarId = CALENDAR_ID, so the strict filter cannot drop
    // a real HL booking; getPastAppointments deliberately keeps its
    // looser email/phone/address matching — it is a history lookup,
    // not the booked-silence gate.)
    return (appts || [])
      .filter((a) => {
        if (!a.id) return false;
        if (!a.contactId || String(a.contactId).trim() !== String(key)) return false;
        if (calendarId) {
          if (!a.calendarId || String(a.calendarId).trim() !== String(calendarId).trim()) return false;
        }
        const st = String(a.status || '').trim().toLowerCase();
        if (!st || st === 'cancelled' || st === 'invalid') return false;
        const end = a.endMs != null ? a.endMs : Date.parse(a.endISO || a.endTime || '');
        if (!Number.isFinite(end) || end <= now) return false;
        return true;
      })
      .sort((x, y) => (x.startMs || Date.parse(x.startISO)) - (y.startMs || Date.parse(y.startISO)))
      .map((a) => ({
        id: a.id,
        calendarId: a.calendarId || calendarId,
        title: a.title || '',
        startTime: a.startISO || a.startTime,
        endTime: a.endISO || a.endTime,
        status: String(a.status || '').toLowerCase(),
      }));
  }

  async getPastAppointments(calendarId, contact, nowMs, windowMs, event) {
    const now = nowMs != null ? nowMs : this._now();
    const win = windowMs != null ? windowMs : 90 * 24 * 60 * 60 * 1000;
    // `contact` may be a contact object or a bare contactId.
    const c = contact && typeof contact === 'object' ? contact : { id: contact };
    const contactId = c.id ? String(c.id) : null;
    const email = c.email ? String(c.email).trim().toLowerCase() : null;
    const phone = normalizePhoneDigits(c.phone || c.phoneNumber || c.mobile || c.phone_number);
    const address = c.address1 ? String(c.address1).trim().toLowerCase() : null;
    const appts = await this._appointmentsApi.listAppointments(
      { fromMs: now - win, toMs: now }, this._eventOr(event));
    return (appts || [])
      .filter((a) => {
        if (!a.id) return false;
        if (a.calendarId && calendarId && String(a.calendarId) !== String(calendarId)) return false;
        const st = String(a.status || '').toLowerCase();
        if (st === 'cancelled' || st === 'invalid') return false;
        const start = a.startMs != null ? a.startMs : Date.parse(a.startISO || a.startTime || '');
        const end = a.endMs != null ? a.endMs : Date.parse(a.endISO || a.endTime || '');
        if (!Number.isFinite(start) || !Number.isFinite(end)) return false;
        if (end > now) return false;
        if (start < now - win) return false;
        // POSITIVE match only.
        if (contactId && a.contactId && String(a.contactId) === contactId) return true;
        if (email && a.email && String(a.email).trim().toLowerCase() === email) return true;
        if (phone && a.phone && normalizePhoneDigits(a.phone) === phone) return true;
        if (address) {
          const hay = `${a.title || ''} ${a.name || ''} ${a.address1 || ''}`.toLowerCase();
          if (hay.includes(address)) return true;
        }
        return false;
      })
      .map((a) => ({
        id: a.id,
        title: a.title || '',
        startTime: a.startISO || a.startTime,
        endTime: a.endISO || a.endTime,
        status: String(a.status || '').toLowerCase(),
      }));
  }

  async cancelAppointment(eventId, event) {
    const rec = await this._appointmentsApi.cancelAppointment(eventId, this._eventOr(event));
    if (!rec) return {};
    return { id: rec.id, status: 'cancelled' };
  }

  // ---- opportunities ----
  async getPipelines(locationId) {
    return { pipelines: JSON.parse(JSON.stringify(PIPELINES)) };
  }

  _oppKey(id) {
    const raw = String(id || '');
    return raw.startsWith('opp-') ? raw : 'opp-' + raw;
  }
  async _loadOppIndex(s) {
    const idx = await readJson(s, 'index');
    if (idx && Array.isArray(idx.ids)) return idx;
    return { ids: [] };
  }

  async searchOpportunities(criteria, event) {
    const { locationId, contactId, pipelineId } = criteria || {};
    const s = this._oppStore(event);
    const idx = await this._loadOppIndex(s);
    const out = [];
    for (const id of idx.ids) {
      const rec = await readJson(s, this._oppKey(id));
      if (!rec) continue;
      if (contactId != null && String(rec.contactId || rec.contact_id || '') !== String(contactId)) continue;
      if (pipelineId != null && String(rec.pipelineId || rec.pipeline_id || '') !== String(pipelineId)) continue;
      if (locationId != null && String(rec.locationId || '') !== String(locationId)) continue;
      out.push(rec);
    }
    return { opportunities: out };
  }

  async createOpportunity(body, event) {
    const s = this._oppStore(event);
    const now = this._now();
    const rec = {
      ...(body || {}),
      id: 'opp-' + crypto.randomUUID(),
      createdAt: now,
      updatedAt: now,
    };
    await writeJson(s, this._oppKey(rec.id), rec);
    const idx = await this._loadOppIndex(s);
    if (!idx.ids.includes(rec.id)) idx.ids.push(rec.id);
    await writeJson(s, 'index', idx);
    return rec;
  }

  async updateOpportunity(id, body, event) {
    const s = this._oppStore(event);
    const rec = await readJson(s, this._oppKey(id));
    if (!rec) return null;
    const out = { ...rec, ...(body || {}), id: rec.id, updatedAt: this._now() };
    await writeJson(s, this._oppKey(rec.id), out);
    return out;
  }

  // ---- generic request (HL parity surface, standalone only) ----
  async request(path, opts) {
    const o = opts || {};
    const method = String(o.method || 'POST').toUpperCase();
    if (path === '/conversations/messages' && method === 'POST') {
      const body = o.body || o;
      return this.sendSms({
        contactId: body.contactId,
        conversationId: body.conversationId,
        message: body.message,
        fromNumber: body.fromNumber,
      }, this._event);
    }
    throw new Error('CcClient: unsupported request ' + method + ' ' + path);
  }
}

function createCcClient(opts) {
  return new CcClient(opts);
}

module.exports = {
  CcClient,
  createCcClient,
  normalizePhoneDigits,
  customFieldValue,
  getBallpark,
  getVerifiedPrice,
  contactListingVerified,
  evidenceBackedProvenance,
  pricingEvidenceMatches,
  recordPricingVerified,
  PIPELINES,
  FIELD_IDS,
  ARV_FIELD_ID,
  MAO_FIELD_ID,
  LAO_FIELD_ID,
};

// Test hooks (not part of the deployed surface).
module.exports._test = {
  PIPELINES,
  lastManualAtOf,
  normalizeReplyBody,
  DUPLICATE_REPLY_WINDOW_MS,
  reset() { /* per-instance injection — nothing global to reset */ },
};
