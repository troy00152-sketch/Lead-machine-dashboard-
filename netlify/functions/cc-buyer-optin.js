// cc-buyer-optin.js — buyer/investor deal-alert opt-in endpoint + consent gate.
// Built Dec 11, 2026 (Troy: separate buyer-only A2P campaign). STAGED ONLY:
// not deployed, no A2P submission, no sends of any kind from this file.
//
// Consent truth: A2P approval does NOT create consent. A buyer is textable
// ONLY with a logged opt-in record here (web form checked box, YES TEXTS
// email reply, or logged verbal yes — same record shape, different source).
// County records / skip trace / published phone = NOT consent.
//
// Store: Blobs 'cc-buyer-consent', keyed by 10 phone digits. One record per
// mobile across ALL buyer numbers, so STOP to any buyer number suppresses
// every buyer number. Profile without the box checked carries consent:null —
// no SMS consent record exists until the box is actually checked.
// Consent once given is never downgraded by an unchecked resubmit
// (withdrawal is STOP, same convention as cc-funnel-api.js). A checked
// resubmit after STOP is a fresh opt-in and clears suppression.
// Confirmation SMS is deliberately NOT wired here: it goes out only after
// the buyer campaign is approved and numbers are attached (deploy note).

'use strict';

let blobs = null;
try { blobs = require('@netlify/blobs'); } catch (e) { blobs = null; }

const DISCLOSURE_VERSION = 'buyer-optin-v1-2026-12-11';
const DISCLOSURE_TEXT =
  'Yes, text me investor deal alerts from Direct Property Buyers at the ' +
  'mobile number above, up to 8 messages per month. Message and data rates ' +
  'may apply. Reply STOP to end, HELP for help. Consent is not required to ' +
  'buy any property. See our Privacy Policy and Terms.';
const STOP_KEYWORDS = ['STOP', 'STOPALL', 'UNSUBSCRIBE', 'CANCEL', 'END', 'QUIT'];
const BUYER_NUMBERS = ['+19045611969', '+12058809829', '+12527511885', '+13174636743'];
// One campaign, all markets (Troy Dec 11 ~3:28 PM ET). Kansas City/Cleveland
// have no buyer numbers yet — numbers attach to the same campaign later.
const MARKETS = ['jacksonville', 'birmingham', 'indianapolis', 'greenville-nc',
  'kansas-city', 'cleveland', 'other'];

let testStores = null;
function consentStore(event) {
  if (testStores && testStores.consent) return testStores.consent;
  if (!blobs) throw new Error('The @netlify/blobs module is not installed.');
  try { if (typeof blobs.connectLambda === 'function' && event) blobs.connectLambda(event); } catch (e) {}
  return blobs.getStore('cc-buyer-consent');
}

function str(v, max) { return String(v == null ? '' : v).trim().slice(0, max || 300); }

// US mobile -> { digits10, e164 } or null. Rejects short/long/fake-pattern input.
function normalizePhone(v) {
  let d = String(v == null ? '' : v).replace(/\D/g, '');
  if (d.length === 11 && d[0] === '1') d = d.slice(1);
  if (d.length !== 10) return null;
  if (/^[01]/.test(d) || /^[01]/.test(d.slice(3))) return null; // NANP area/exchange
  return { digits10: d, e164: '+1' + d };
}

function validateSubmission(b) {
  const errors = [];
  const phone = normalizePhone(b.mobile);
  if (!str(b.firstName) && !str(b.lastName)) errors.push('name_required');
  if (!phone) errors.push('valid_mobile_required');
  const email = str(b.email);
  if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) errors.push('email_invalid');
  const markets = (Array.isArray(b.markets) ? b.markets : []).filter((m) => MARKETS.includes(m));
  // Consent is OPTIONAL: unchecked is a valid submission, never an error,
  // and the box must be an explicit boolean true — truthy strings don't count.
  const consented = b.smsConsent === true;
  return { errors, phone, email, markets, consented };
}

// Pure merge: existing record (or null) + validated submission -> new record.
function buildRecord(existing, b, v, meta) {
  const now = meta.now;
  const rec = existing && typeof existing === 'object'
    ? JSON.parse(JSON.stringify(existing))
    : { phone: v.phone.e164, digits10: v.phone.digits10, consent: null,
        suppression: null, history: [], createdAt: now };
  rec.profile = {
    firstName: str(b.firstName, 80), lastName: str(b.lastName, 80),
    company: str(b.company, 160), email: v.email, markets: v.markets,
    buyBox: {
      priceRange: str(b.priceRange, 60), propertyType: str(b.propertyType, 60),
      condition: str(b.condition, 60), notes: str(b.notes, 500),
    },
  };
  rec.updatedAt = now;
  if (v.consented) {
    rec.consent = {
      sms: true, program: 'investor-deal-alerts', timestamp: now,
      source: meta.source || 'web-form:/buyers', ip: meta.ip || null,
      userAgent: str(meta.userAgent, 300) || null,
      disclosureVersion: DISCLOSURE_VERSION, disclosureText: DISCLOSURE_TEXT,
      mobile: v.phone.e164,
    };
    rec.suppression = null; // fresh checked opt-in after STOP = rejoin
    rec.history.push({ type: 'opt-in', at: now, source: rec.consent.source,
      disclosureVersion: DISCLOSURE_VERSION });
  } else {
    // No box, no consent record created. Prior consent (if any) untouched.
    rec.history.push({ type: 'profile-submit-no-consent', at: now,
      source: meta.source || 'web-form:/buyers' });
  }
  return rec;
}

// STOP from ANY buyer number suppresses the mobile on ALL buyer numbers:
// one record per mobile, suppression checked before every send.
function applyStop(rec, keyword, viaNumber, now) {
  const kw = String(keyword || '').trim().toUpperCase();
  if (!rec || !STOP_KEYWORDS.includes(kw)) return rec;
  const out = JSON.parse(JSON.stringify(rec));
  out.suppression = { stopped: true, at: now, keyword: kw, viaNumber: viaNumber || null,
    scope: 'all-buyer-numbers' };
  out.history = out.history || [];
  out.history.push({ type: 'stop', at: now, keyword: kw, viaNumber: viaNumber || null });
  return out;
}

// THE blast gate. cc-buyer-blast must call this per recipient and fail
// closed: no record, no consent, or suppressed = never texted. Market
// filter: selected markets only ('other' = wherever, hears everything;
// NO market selected = no market deal texts, fail closed).
function isTextable(rec, market) {
  if (!rec || !rec.consent || rec.consent.sms !== true) return { ok: false, reason: 'no_sms_consent' };
  if (rec.suppression && rec.suppression.stopped) return { ok: false, reason: 'stopped' };
  if (market) {
    const m = (rec.profile && rec.profile.markets) || [];
    if (!m.includes(market) && !m.includes('other'))
      return { ok: false, reason: 'market_not_selected' };
  }
  return { ok: true };
}
function gateBlast(records, market) {
  const allowed = [], blocked = [];
  for (const r of records || []) {
    const g = isTextable(r, market);
    (g.ok ? allowed : blocked).push(g.ok ? r : { phone: r && r.phone, reason: g.reason });
  }
  return { allowed, blocked };
}

function json(statusCode, obj) {
  return { statusCode, headers: { 'content-type': 'application/json' },
    body: JSON.stringify(obj) };
}

exports.handler = async function handler(event) {
  if (!event || event.httpMethod !== 'POST') return json(405, { ok: false, error: 'POST only' });
  let b;
  try { b = JSON.parse(event.body || '{}'); } catch (e) { return json(400, { ok: false, error: 'bad_json' }); }
  if (str(b.website)) return json(200, { ok: true }); // honeypot: silently drop bots
  const v = validateSubmission(b);
  if (v.errors.length) return json(400, { ok: false, errors: v.errors });
  const store = consentStore(event);
  let existing = null;
  try { existing = await store.get(v.phone.digits10, { type: 'json' }); } catch (e) {}
  const h = event.headers || {};
  const rec = buildRecord(existing, b, v, {
    now: new Date().toISOString(), source: 'web-form:/buyers',
    ip: h['x-nf-client-connection-ip'] || h['x-forwarded-for'] || null,
    userAgent: h['user-agent'] || null,
  });
  await store.set(v.phone.digits10, JSON.stringify(rec), { contentType: 'application/json' });
  // Reads nothing back to the public: confirmation state only.
  return json(200, { ok: true, smsOptedIn: !!(rec.consent && !rec.suppression),
    disclosureVersion: DISCLOSURE_VERSION });
};

exports._test = { DISCLOSURE_VERSION, DISCLOSURE_TEXT, STOP_KEYWORDS, BUYER_NUMBERS,
  MARKETS, normalizePhone, validateSubmission, buildRecord, applyStop, isTextable,
  gateBlast, setStores: (s) => { testStores = s; } };
