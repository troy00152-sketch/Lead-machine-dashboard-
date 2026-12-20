// cc-funnel-api.js — public cash-offer funnel endpoint (standalone mirror
// of the HighLevel funnel at directpropertybuyersllc.com/cash-offer and
// its "Website Lead Intake" workflow).
//
// Receives the funnel form submission from cash-offer.html and creates
// the lead in the SAME standalone store the bot / Conversations use
// (cc-enrollments, keyed by phone digits — cc-client.js reads contacts
// from there). The record is written WITHOUT an enrollments-index entry,
// so the workflow engine's tick never sees it: a web lead is not a
// workflow enrollment and nothing is ever sent from here.
//
// Consent is the whole point of this endpoint: the HL form is the A2P
// opt-in proof for the Twilio + Telnyx campaigns, so the two consent
// checkboxes are stored verbatim as a consent record (values, timestamp,
// source URL, full submission history) AND stamped onto the contact's
// production-shaped customFields as the HL Consent / Marketing Consent
// checkbox fields (ids from hl-inventory.md §5).
//
// Rules (no loose ends):
// - Unchecked SMS consent => lead is stored as no-consent for the audit
//   trail, textable=false, and NEVER carries the `sms consent` tag.
// - Consent once given is never downgraded by a later form resubmission
//   (withdrawal happens via STOP, not by re-submitting a form).
// - Duplicate submission (same phone, or same email when no phone) =>
//   the existing record is updated in place; no second lead is created.
// - No market `* sms` tag is ever added here: the funnel never enrolls
//   anyone into a texting workflow by itself.
// - No sends of any kind. No external calls.

'use strict';

let blobs = null;
try {
  blobs = require('@netlify/blobs');
} catch (e) {
  blobs = null;
}

const lib = require('./telnyx-lib');

// HL custom field ids (hl-inventory.md §5) — production shape is
// customFields: [{ id, value }] ONLY (zero-mistake release rule).
const CONSENT_FIELD_ID = 'TS93pUaF31ye8sa9qWLz'; // Consent (CHECKBOX)
const MARKETING_CONSENT_FIELD_ID = 'P3wPmgGNOVeoLCvlMFH0'; // Marketing Consent (CHECKBOX)

const TAG_WEB_LEAD = 'website lead';
const TAG_SMS_CONSENT = 'sms consent';

let testStores = null;

function enrollmentsStore(event) {
  if (testStores && testStores.enrollments) return testStores.enrollments;
  if (!blobs) throw new Error('The @netlify/blobs module is not installed.');
  try {
    if (typeof blobs.connectLambda === 'function' && event) blobs.connectLambda(event);
  } catch (e) { /* best-effort */ }
  return blobs.getStore('cc-enrollments');
}

/* FAIL CLOSED (Dec 20, 2026 ELITE sweep F): a swallowed read error
   read as "new lead" and the write below overwrote a live (possibly
   sealed/queued) enrollment with a bare web-lead record. Missing
   key = null; error = throw -> 503, nothing written. */
async function readJson(store, key) {
  const v = await store.get(key, { type: 'json' });
  return v && typeof v === 'object' ? v : null;
}

async function writeJson(store, key, obj) {
  await store.set(key, JSON.stringify(obj), { contentType: 'application/json' });
}

function str(v, max) {
  // Length-capped (sweep E): a public form must not store unbounded
  // strings into the contact record / consent history.
  return String(v == null ? '' : v).trim().slice(0, max || 200);
}
const _funnelHits = new Map();
function funnelRateOk(event) {
  const h = (event && event.headers) || {};
  const ip = String(h['x-nf-client-connection-ip'] || h['x-forwarded-for'] || 'unknown').split(',')[0].trim();
  const now = Date.now();
  const arr = (_funnelHits.get(ip) || []).filter((t) => now - t < 10 * 60 * 1000);
  if (arr.length >= 10) { _funnelHits.set(ip, arr); return false; }
  arr.push(now);
  if (_funnelHits.size > 5000) _funnelHits.clear();
  _funnelHits.set(ip, arr);
  return true;
}

function emailKey(email) {
  return 'email-' + email.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

// Merge the two consent checkbox fields into a production-shaped
// customFields array, preserving any other fields already on the record
// (e.g. the pricing trio if the lead has since been priced).
function mergeConsentFields(existing, sms, marketing) {
  const out = [];
  const seen = new Set();
  for (const f of Array.isArray(existing) ? existing : []) {
    if (!f || typeof f !== 'object' || !f.id) continue;
    if (f.id === CONSENT_FIELD_ID || f.id === MARKETING_CONSENT_FIELD_ID) continue;
    if (seen.has(f.id)) continue;
    seen.add(f.id);
    out.push({ id: f.id, value: f.value });
  }
  out.push({ id: CONSENT_FIELD_ID, value: !!sms });
  out.push({ id: MARKETING_CONSENT_FIELD_ID, value: !!marketing });
  return out;
}

function json(statusCode, obj) {
  return {
    statusCode,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(obj),
  };
}

exports.handler = async function handler(event) {
  if (!event || event.httpMethod !== 'POST') {
    return json(405, { ok: false, error: 'POST only' });
  }

  if (!funnelRateOk(event)) return json(429, { ok: false, error: 'Too many submissions — try again later.' });
  if (event.body && event.body.length > 20000) return json(413, { ok: false, error: 'Submission too large' });
  let body;
  try {
    body = JSON.parse(event.body || '{}');
  } catch (e) {
    return json(400, { ok: false, error: 'Invalid JSON body' });
  }

  // Honeypot: a field no human sees. Bots fill it; answer like a success
  // and store nothing.
  if (str(body.website2)) {
    return json(200, { ok: true });
  }

  const firstName = str(body.firstName);
  const lastName = str(body.lastName);
  const email = str(body.email);
  const address1 = str(body.address1);
  const city = str(body.city);
  const state = str(body.state);
  const postalCode = str(body.postalCode);
  const sourceUrl = str(body.sourceUrl, 500) || 'https://directpropertybuyersllc.com/cash-offer';

  // Required fields — exactly the ones the HL form marks with *.
  const missing = [];
  if (!firstName) missing.push('firstName');
  if (!lastName) missing.push('lastName');
  if (!address1) missing.push('address1');
  if (!city) missing.push('city');
  if (!state) missing.push('state');
  if (!postalCode) missing.push('postalCode');
  if (missing.length) {
    return json(400, { ok: false, error: 'Missing required fields', missing });
  }

  // Phone is NOT required on the HL form; when given it must be a valid
  // US number (same normalizer the rest of the stack uses).
  let phone = '';
  let phoneDigits = '';
  if (str(body.phone)) {
    try {
      phoneDigits = lib.phoneKey(body.phone);
      phone = '+' + phoneDigits;
    } catch (e) {
      return json(400, { ok: false, error: 'Invalid phone number' });
    }
  }

  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return json(400, { ok: false, error: 'Invalid email address' });
  }

  // A lead needs a key: phone digits, or the email when no phone.
  if (!phoneDigits && !email) {
    return json(400, { ok: false, error: 'A phone number or an email is required' });
  }
  const key = phoneDigits || emailKey(email);

  const consentSms = body.consentSms === true || body.consentSms === 'true' || body.consentSms === 'on';
  const consentMarketing =
    body.consentMarketing === true || body.consentMarketing === 'true' || body.consentMarketing === 'on';

  const store = enrollmentsStore(event);
  let existing;
  try {
    existing = await readJson(store, key);
  } catch (e) {
    return json(503, { ok: false, error: 'Lead storage is not ready yet — please retry.' });
  }
  const now = new Date().toISOString();
  const duplicate = !!existing;

  // Effective consent: a YES is sticky — a later resubmission with the
  // box unchecked never erases a consent already given.
  const prevConsent = (existing && existing.consent) || {};
  const effSms = !!(prevConsent.sms || consentSms);
  const effMarketing = !!(prevConsent.marketing || consentMarketing);

  const consentEntry = { sms: consentSms, marketing: consentMarketing, at: now, sourceUrl };
  // Capped history (sweep E): repeat public submissions must not grow
  // the record without bound. Latest 20 entries kept.
  const consentHistory = (existing && Array.isArray(existing.consentHistory) ? existing.consentHistory : []).concat([
    consentEntry,
  ]).slice(-20);

  const tags = new Set(existing && Array.isArray(existing.tags) ? existing.tags : []);
  tags.add(TAG_WEB_LEAD);
  if (effSms && phoneDigits) tags.add(TAG_SMS_CONSENT);
  else tags.delete(TAG_SMS_CONSENT);
  // The funnel never enrolls: strip nothing else, add no market tags.

  const textable = !!(effSms && phoneDigits);

  // Preserve-data guard (sweep E, Dec 20, 2026): this endpoint is
  // public — anyone who knows a phone number could otherwise overwrite
  // that contact's name/address and downgrade an enrolled/active lead
  // to stage/status 'web-lead'. When the existing record came from
  // anywhere other than this funnel, the submission only appends its
  // consent entry + submission count; identity, stage, status, source
  // and tags stay exactly as they were. A pure web-lead record still
  // updates in place on resubmission (the original duplicate rule).
  const existingIsWebLead = !existing || existing.source === 'website' || existing.status === 'web-lead';
  if (!existingIsWebLead) {
    const preserved = Object.assign({}, existing, {
      consent: {
        sms: effSms,
        marketing: effMarketing,
        at: now,
        firstAt: prevConsent.firstAt || (consentSms || consentMarketing ? now : null),
        sourceUrl,
      },
      consentHistory,
      submissions: ((existing && existing.submissions) || 0) + 1,
      updatedAt: now,
    });
    await writeJson(store, key, preserved);
    return json(200, { ok: true, duplicate: true, textable: !!existing.textable });
  }

  /* An already-enrolled seller who submits the web form must not be
     demoted: overwriting stage 'queued'/'sent'/ended-* with
     'web-lead' stopped the tick (queued-only), dropped them off the
     pipeline New Lead column, and swapped the enrolled property for
     the form's. Enrollment facts win; the form submission is kept
     verbatim in lastWebSubmission + consent history. A repeat web
     lead (stage 'web-lead' or none) updates as before. */
  const enrolledStage = existing && existing.stage && existing.stage !== 'web-lead'
    ? String(existing.stage) : null;
  const record = Object.assign({}, existing || {}, {
    key,
    phone: phone || (existing && existing.phone) || '',
    phoneDigits: phoneDigits || (existing && existing.phoneDigits) || '',
    name: enrolledStage && existing.name ? existing.name : (firstName + ' ' + lastName).trim(),
    firstName: enrolledStage && existing.firstName ? existing.firstName : firstName,
    lastName: enrolledStage && existing.lastName ? existing.lastName : lastName,
    email: email || (existing && existing.email) || '',
    address1: enrolledStage && existing.address1 ? existing.address1 : address1,
    city: enrolledStage && existing.city ? existing.city : city,
    state: enrolledStage && existing.state ? existing.state : state,
    postalCode: enrolledStage && existing.postalCode ? existing.postalCode : postalCode,
    tags: Array.from(tags),
    source: enrolledStage && existing.source ? existing.source : 'website',
    stage: enrolledStage || 'web-lead',
    status: enrolledStage ? (existing.status || enrolledStage) : 'web-lead',
    lastWebSubmission: { firstName, lastName, email, phone, address1, city, state, postalCode, at: now, sourceUrl },
    customFields: mergeConsentFields(existing && existing.customFields, effSms, effMarketing),
    consent: {
      sms: effSms,
      marketing: effMarketing,
      at: now,
      firstAt: prevConsent.firstAt || (consentSms || consentMarketing ? now : null),
      sourceUrl,
    },
    consentHistory,
    textable,
    submissions: ((existing && existing.submissions) || 0) + 1,
    createdAt: (existing && existing.createdAt) || now,
    updatedAt: now,
  });

  await writeJson(store, key, record);

  return json(200, { ok: true, duplicate, textable });
};

// Test hooks (not part of the deployed surface) — same pattern as
// cc-workflow-engine's _test.setStores.
exports._test = {
  setStores(stores) {
    testStores = stores || null;
  },
  CONSENT_FIELD_ID,
  MARKETING_CONSENT_FIELD_ID,
  TAG_WEB_LEAD,
  TAG_SMS_CONSENT,
  emailKey,
};
