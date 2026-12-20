// netlify/functions/cc-appointments.js
// Standalone Command Center: appointments store (mirrors the HL
// Seller Calls calendar surface the bot uses — see hl.js).
//
// Store (Netlify Blobs, store 'cc-appointments'):
//   'index'    -> {ids: []}
//   'appt-<id>' -> appointment record
// Record: {id, calendarId, contactId, phone, name, email, address1,
//          city, state, postalCode, market, tags,
//          title, startISO, endISO, startMs, endMs, status, source,
//          createdAt,
//          hlEventId, hlContactId, hlSync, hlError}
//   address1/city/state/postalCode — the property the call is about.
//   Dec 1, 2026 (Troy: permanent fix, every market): a booking with
//   no property address FAILS CLOSED in createAppointment below — it
//   never confirms bare. The address is resolved from the enrolled
//   lead by phone when the booking itself does not carry it, and it is
//   stamped onto BOTH the HL contact and the HL event (the Dec 1
//   Christiana Alston defect: 306 Tyson St, Greenville, NC 27834 was
//   on the enrollment and on the CC record, but the HL contact and
//   the HL appointment were both created bare, so comps had nothing
//   to search and returned "no property record found").
//   market/tags — copied from the enrollment so the HL contact
//   carries the market tags (e.g. carolina sms / code violation /
//   lead - sms) a bare create used to drop.
//   hlEventId — the HighLevel event id for this booking (see below).
//   hlSync — 'ok' | 'failed' | 'skipped-no-config' (HL write outcome).
//   Dec 9, 2026: HL failure marks 'failed' but NEVER throws — the CC
//   calendar record is the booking; a dead HL must not un-book a seller.
//   hlError — the HL failure message when hlSync is 'failed'.
//
// HIGHLEVEL SYNC (Nov 27, 2026 — Troy: a booking must actually land
// on the calendar): every create ALSO creates the event on the
// HighLevel Seller Calls calendar, every cancel ALSO cancels it there,
// and every list ALSO reads HL — so a Sam/Amber/manual booking shows
// on the HL calendar AND the Command Center calendar AND the Booked
// Today panel (which reads HL), and HL-native bookings block slots
// and show on the CC page. Before this fix the Command Center wrote
// Blobs ONLY (verified live Nov 27: the HL calendar was empty Nov
// 27–Dec 4 while the CC store held bookings) — the live text bot
// (custom-bot hl.js) writes HL directly; the CC twin + Sam did not.
// Same env vars as the live bot: HL_API_TOKEN (required — without it
// the HL half is skipped loudly and the Blobs booking still lands),
// HL_LOCATION_ID / HL_CALENDAR_ID (fall back to Troy's legacy ids),
// HL_USER_ID (optional assignee; HL auto-assigns when unset —
// verified live Nov 27). CC_HL_SYNC=0 disables the HL half entirely.
'use strict';

const crypto = require('crypto');

let blobs = null;
try {
  blobs = require('@netlify/blobs');
} catch (e) {
  blobs = null;
}
const push = require('./cc-push');
const libClient = require('./lib-client');

const STORE_NAME = 'cc-appointments';
const ENROLL_STORE_NAME = 'cc-enrollments';
const CALENDAR_ID = 'seller-calls';
const INDEX_KEY = 'index';
const HL_API_BASE = 'https://services.leadconnectorhq.com';
const HL_VERSION_CALENDARS = '2021-04-15';
// Contacts ride 2021-07-28 (per-endpoint versions — Nov 5 lesson). Nov 27
// live proof: the lookup missed an existing contact on the wrong
// (calendars) version, and the fallback create 400'd "duplicated
// contacts". The lookup is documented OAuth-only and 403s under the
// Private Integration Token — the GET contact list (query=phone) is
// the PIT path that works (proven by cc-dnd.js, same token, Nov 27).
const HL_VERSION_CONTACTS = '2021-07-28';
const HL_TIMEOUT_MS = 20000;

// ---- injectable dependencies (tests) ----
const deps = { storeFactory: null, hlFetchImpl: null, enrollmentStoreFactory: null };

function makeStore(event) {
  if (deps.storeFactory) return deps.storeFactory();
  if (!blobs) throw new Error('The @netlify/blobs module is not installed.');
  try {
    if (typeof blobs.connectLambda === 'function' && event) blobs.connectLambda(event);
  } catch (e) { /* best-effort */ }
  return blobs.getStore(STORE_NAME);
}

// Enrollment store ('cc-enrollments', same store the engine and the
// client read). Separate factory so tests can inject a fake without
// touching the appointments store.
function enrollmentStore(event) {
  if (deps.enrollmentStoreFactory) return deps.enrollmentStoreFactory();
  if (!blobs) return null;
  try {
    if (typeof blobs.connectLambda === 'function' && event) blobs.connectLambda(event);
  } catch (e) { /* best-effort */ }
  try { return blobs.getStore(ENROLL_STORE_NAME); } catch (e) { return null; }
}

// Phone key form: digits only, country code included
// ('12524145954') — the same form lib.phoneKey / the engine enroll
// path store enrollments under, so a lookup by phone always lands.
function phoneKey(v) {
  const d = digitsOnly(v);
  if (!d) return '';
  return d.length === 10 ? '1' + d : d;
}

async function loadEnrollmentByPhone(phone, event) {
  const key = phoneKey(phone);
  if (!key) return null;
  let s = null;
  try { s = enrollmentStore(event); } catch (e) { return null; }
  if (!s) return null;
  return readJson(s, key);
}

// A booking is usable only when it carries a real street address —
// the property the call is about. A PO Box is a mailing address, not
// a property (same rule as the bot's contactPropertyAddress guard).
function hasUsableAddress(rec) {
  if (!rec) return false;
  const a = String(rec.address1 || rec.address || '').trim();
  if (!a) return false;
  if (/\b(p\.?\s?o\.?\s?box|post\s+office\s+box)\b/i.test(a)) return false;
  if (!/^\d+\s+\S+/.test(a)) return false;
  return true;
}

// "306 Tyson St, Greenville, NC 27834" — the one-line form the HL
// appointment address field and the comps lookup both take.
function fullAddressLine(rec) {
  if (!rec) return '';
  const street = String(rec.address1 || rec.address || '').trim();
  if (!street) return '';
  const city = String(rec.city || '').trim();
  const state = String(rec.state || '').trim();
  const zip = String(rec.postalCode || rec.zip || '').trim();
  const tail = [city, [state, zip].filter(Boolean).join(' ')].filter(Boolean).join(', ');
  return tail ? street + ', ' + tail : street;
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

function recordKey(id) {
  const raw = String(id || '');
  return raw.startsWith('appt-') ? raw : 'appt-' + raw;
}
function bareId(id) {
  const raw = String(id || '');
  return raw.startsWith('appt-') ? raw.slice('appt-'.length) : raw;
}

/* FAIL CLOSED (Dec 20, 2026 ELITE sweep F): readJson swallows a
   storage error into null, and loadIndex turned that into
   {ids:[]} — the next saveRecord then overwrote the index with ONE
   id and every other appointment vanished from calendar/pipeline
   (records orphaned). A missing index still reads empty; an error
   throws. Index writes are conditional on the etag read, with
   retry, so concurrent bookings cannot drop each other's entry. */
async function loadIndex(s) {
  const idx = await readIndexMeta(s);
  return idx.value;
}
async function readIndexMeta(s) {
  let value = null, etag = '';
  if (typeof s.getWithMetadata === 'function') {
    const r = await s.getWithMetadata(INDEX_KEY, { type: 'json' });
    if (r) { value = r.data && typeof r.data === 'object' ? r.data : null; etag = String(r.etag || ''); }
  } else {
    value = await s.get(INDEX_KEY, { type: 'json' });
    if (!value || typeof value !== 'object') value = null;
  }
  if (!value || !Array.isArray(value.ids)) value = { ids: [] };
  return { value, etag };
}
async function mutateIndex(s, fn) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const meta = await readIndexMeta(s);
    const idx = meta.value;
    if (fn(idx) === false) return idx;
    if (!meta.etag) { await writeJson(s, INDEX_KEY, idx); return idx; }
    const r = await s.set(INDEX_KEY, JSON.stringify(idx), { contentType: 'application/json', onlyIfMatch: meta.etag });
    if (!(r && r.modified === false)) return idx;
  }
  throw new Error('appointment index changed under this write — retry');
}
async function saveRecord(s, rec) {
  await writeJson(s, recordKey(rec.id), rec);
  await mutateIndex(s, (idx) => {
    if (idx.ids.includes(rec.id)) return false;
    idx.ids.push(rec.id);
  });
  return rec;
}
async function loadAll(s) {
  const idx = await loadIndex(s);
  const out = [];
  for (const id of idx.ids) {
    const rec = await readJson(s, recordKey(id));
    if (rec) out.push(rec);
  }
  return out;
}

function toMs(v) {
  if (v == null) return null;
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  const ms = Date.parse(String(v));
  return Number.isFinite(ms) ? ms : null;
}

// ---- HighLevel Seller Calls calendar sync ----

function hlConfig() {
  if (String(process.env.CC_HL_SYNC || '') === '0') return null;
  const token = String(process.env.HL_API_TOKEN || '').trim();
  if (!token) return null;
  return {
    token,
    locationId: String(process.env.HL_LOCATION_ID || '').trim() || libClient.defaultLocationId(),
    calendarId: String(process.env.HL_CALENDAR_ID || '').trim() || libClient.defaultCalendarId(),
    userId: String(process.env.HL_USER_ID || '').trim(),
  };
}

async function hlFetch(cfg, path, opts) {
  if (deps.hlFetchImpl) return deps.hlFetchImpl(cfg, path, opts);
  const o = opts || {};
  const method = o.method || 'GET';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), HL_TIMEOUT_MS);
  try {
    const res = await fetch(HL_API_BASE + path, {
      method,
      signal: controller.signal,
      headers: {
        'Authorization': 'Bearer ' + cfg.token,
        'Version': o.version || HL_VERSION_CALENDARS,
        'Content-Type': 'application/json',
        'Accept': 'application/json',
      },
      ...(o.body ? { body: JSON.stringify(o.body) } : {}),
    });
    const text = await res.text().catch(() => '');
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch (e) { /* non-JSON body */ }
    if (!res.ok) throw new Error(`HL ${res.status}: ${(data && data.message) || text.slice(0, 150)}`);
    return data;
  } finally {
    clearTimeout(timer);
  }
}

function digitsOnly(v) {
  return String(v == null ? '' : v).replace(/\D/g, '');
}

// Last 10 digits of a phone — the exact-match key for contact
// resolution (cc-dnd.js uses the same rule): HL stores phones in
// mixed formats, so only the last 10 digits are comparable.
function phoneDigits10(v) {
  const d = digitsOnly(v);
  return d.length > 10 ? d.slice(-10) : d;
}

// An HL contact/event id (20-char alphanumeric) vs a CC phone-key
// (11 digits). The CC stores phone-keys as contactId; HL needs its
// own contact id — the two are never interchangeable.
function looksLikeHlId(v) {
  const s = String(v || '');
  return s.length >= 10 && /[A-Za-z]/.test(s) && /^[A-Za-z0-9]+$/.test(s);
}

function e164OfPhone(phone) {
  const d = digitsOnly(phone);
  if (!d) return '';
  if (d.length === 10) return '+1' + d;
  return '+' + d;
}

// Pull an HL contact id out of any of the shapes the Contacts API
// returns: a bare contact ({id}), {contact:{id}}, a lookup/search
// page ({contacts:[{id}]}), or any of those nested under `data`.
function extractHlContactId(found) {
  if (!found) return null;
  const d = found.data || found;
  if (d.contact && d.contact.id) return String(d.contact.id);
  if (d.id) return String(d.id);
  if (Array.isArray(d.contacts) && d.contacts[0] && d.contacts[0].id) return String(d.contacts[0].id);
  return null;
}

// Search fallback for contact resolution (Nov 27, 2026 — fixed the
// same day after the live retest proved the first version dead): the
// /contacts/lookup endpoint is documented OAuth-only, and POST
// /contacts/search behaves the same way under the Private Integration
// Token — the lookup missed an existing contact live (Paula Test
// Seller), the search missed her too, and the create fallback 400'd
// on duplicates. The working PIT path is the GET contact list with a
// `query` — proven live by cc-dnd.js (the DND mirror resolves the
// same token's contacts by phone on it, Nov 27). Exact-phone filter:
// the list `query` is free-text, so only a unique last-10-digits
// match counts — zero or multiple exact matches return null, never a
// guess. Returns the contact id or null. Never throws.
async function searchHlContactByPhone(phone, cfg) {
  try {
    const found = await hlFetch(cfg, `/contacts/?locationId=${encodeURIComponent(cfg.locationId)}&query=${encodeURIComponent(phone)}&limit=10`, {
      version: HL_VERSION_CONTACTS,
    });
    const d = found && (found.data || found);
    const list = (d && (d.contacts || d.data)) || [];
    const target = phoneDigits10(phone);
    if (!target) return null;
    const exact = (Array.isArray(list) ? list : []).filter(
      (c) => c && c.id && phoneDigits10(c.phone || c.phoneNumber || '') === target
    );
    if (exact.length !== 1) {
      if (exact.length > 1) console.error('[cc-appointments] HL contact list search ambiguous for', phone, '-', exact.length, 'exact matches');
      return null;
    }
    return String(exact[0].id);
  } catch (e) {
    console.error('[cc-appointments] HL contact list search failed:', String((e && e.message) || e).slice(0, 150));
    return null;
  }
}

// Resolve the HL contact id for a booking: the record's contactId
// when it already is one, else lookup by phone, else free-text search
// by phone, else create the HL contact (the seller is an HL contact
// in the live flow — the bot creates them there too). A create that
// 400s on duplicates means the contact exists but neither read path
// found it — re-search once and use the match instead of failing.
// Throws when there is no phone and no id.
// Heal an existing HL contact with the booking's property address +
// market tags — best-effort, NEVER throws: a heal failure is logged
// loudly and the booking itself (which already carries the address
// in Blobs) proceeds. Only fills fields the HL contact is missing,
// so a manually-corrected address on the contact is never clobbered.
// Dec 1, 2026 (Christiana Alston): the booking flow used to return
// the found id untouched, so a contact created bare stayed bare
// forever — comps could never run from it.
async function healHlContact(contactId, rec, cfg) {
  const tags = Array.isArray(rec.tags) ? rec.tags.map((t) => String(t)).filter(Boolean) : [];
  try {
    const current = await hlFetch(cfg, `/contacts/${encodeURIComponent(contactId)}`, { version: HL_VERSION_CONTACTS }).catch(() => null);
    const cur = (current && (current.contact || current)) || {};
    const missing = {};
    if (rec.address1 && !String(cur.address1 || '').trim()) missing.address1 = rec.address1;
    if (rec.city && !String(cur.city || '').trim()) missing.city = rec.city;
    if (rec.state && !String(cur.state || '').trim()) missing.state = rec.state;
    if (rec.postalCode && !String(cur.postalCode || '').trim()) missing.postalCode = rec.postalCode;
    if (Object.keys(missing).length) {
      await hlFetch(cfg, `/contacts/${encodeURIComponent(contactId)}`, {
        method: 'PUT',
        version: HL_VERSION_CONTACTS,
        body: missing,
      });
    }
  } catch (e) {
    console.error('[cc-appointments] HL contact address heal failed for', contactId, String((e && e.message) || e).slice(0, 150));
  }
  if (tags.length) {
    try {
      await hlFetch(cfg, `/contacts/${encodeURIComponent(contactId)}/tags`, {
        method: 'POST',
        version: HL_VERSION_CONTACTS,
        body: { tags },
      });
    } catch (e) {
      console.error('[cc-appointments] HL contact tags heal failed for', contactId, String((e && e.message) || e).slice(0, 150));
    }
  }
}

async function resolveHlContactId(rec, cfg) {
  // Already-known HL id: heal it too — a contact created bare before
  // this fix gets its address + tags the next time it books, instead
  // of staying bare forever.
  if (looksLikeHlId(rec.hlContactId)) { await healHlContact(String(rec.hlContactId), rec, cfg); return String(rec.hlContactId); }
  if (looksLikeHlId(rec.contactId)) { await healHlContact(String(rec.contactId), rec, cfg); return String(rec.contactId); }
  const phone = e164OfPhone(rec.phone);
  if (!phone) throw new Error('no phone or HL contact id to book against');
  const found = await hlFetch(cfg, `/contacts/lookup?phone=${encodeURIComponent(phone)}&locationId=${encodeURIComponent(cfg.locationId)}`, { version: HL_VERSION_CONTACTS }).catch((e) => { console.error('[cc-appointments] HL contact lookup failed (create fallback will run):', String((e && e.message) || e).slice(0, 150)); return null; });
  let hitId = extractHlContactId(found);
  if (!hitId) hitId = await searchHlContactByPhone(phone, cfg);
  if (hitId) {
    // Found: stamp the booking's address + market tags onto the
    // contact (a bare contact created by an earlier booking gets
    // healed here instead of staying bare forever).
    await healHlContact(hitId, rec, cfg);
    return hitId;
  }
  const name = String(rec.name || '').trim();
  const parts = name ? name.split(/\s+/) : [];
  let created;
  try {
    created = await hlFetch(cfg, '/contacts/', {
      method: 'POST',
      version: HL_VERSION_CONTACTS,
      body: {
        locationId: cfg.locationId,
        firstName: parts[0] || 'Seller',
        lastName: parts.slice(1).join(' ') || '',
        phone,
        ...(rec.email ? { email: rec.email } : {}),
        // Dec 1, 2026 (Christiana Alston — the bare-contact defect):
        // the create used to carry name + phone + email ONLY, so a
        // booked seller's HL contact had no property address and no
        // market tags, and comps from the appointment found nothing.
        // The address + tags ride the create now, from the booking
        // record (which fail-closed on a missing address above).
        ...(rec.address1 ? { address1: rec.address1 } : {}),
        ...(rec.city ? { city: rec.city } : {}),
        ...(rec.state ? { state: rec.state } : {}),
        ...(rec.postalCode ? { postalCode: rec.postalCode } : {}),
      },
    });
  } catch (e) {
    if (/duplicat/i.test(String((e && e.message) || e))) {
      const again = await searchHlContactByPhone(phone, cfg);
      if (again) {
        await healHlContact(again, rec, cfg);
        return again;
      }
      console.error('[cc-appointments] contact create hit a duplicate but the re-search found nothing for', phone);
    }
    throw e;
  }
  const c = created && (created.contact || created);
  const id = c && (c.id || c.contactId);
  if (!id) throw new Error('HL contact create returned no id');
  // Market tags ride a separate POST (create rejects embedded tags).
  const tags = Array.isArray(rec.tags) ? rec.tags.map((t) => String(t)).filter(Boolean) : [];
  if (tags.length) {
    try {
      await hlFetch(cfg, `/contacts/${encodeURIComponent(String(id))}/tags`, {
        method: 'POST',
        version: HL_VERSION_CONTACTS,
        body: { tags },
      });
    } catch (e) {
      console.error('[cc-appointments] HL contact tags add failed for', String(id), String((e && e.message) || e).slice(0, 150));
    }
  }
  return String(id);
}

// Create the HL event for a Blobs booking. Returns the HL event id.
// ISO-vs-epoch (Nov 27, 2026 — resolved against the LIVE bot):
// the create path posts ISO strings (startTime: rec.startISO), exactly
// as the live bot does (custom-bot src/hl.js createAppointment posts
// startTime: startISO / endTime: endISO on /calendars/events/
// appointments, version 2021-04-15). Only the /calendars/events LIST
// query takes epoch ms (see listHlEventsMapped) — do NOT convert the
// create body to epoch; HL accepts the ISO form here and the bot has
// booked on it live since Oct 2026.
// Assignee (Oct 27 live-bot lesson): HL sometimes drops an assigned
// user id on create, which hides the event from user-filtered views
// and the phone app — so when HL_USER_ID is configured the assignee
// is verified by re-read and forced with a PUT when it did not stick.
// Never throws over the assignee: the booking itself already exists.
async function createHlAppointment(rec, cfg) {
  const contactId = await resolveHlContactId(rec, cfg);
  const address = fullAddressLine(rec);
  const body = {
    calendarId: cfg.calendarId,
    locationId: cfg.locationId,
    contactId,
    startTime: rec.startISO,
    endTime: rec.endISO,
    title: rec.title || ('Seller call — ' + (rec.name || 'seller')),
    appointmentStatus: 'confirmed',
    ignoreDateRange: false,
    toNotify: true,
    // Dec 1, 2026 (Christiana Alston): the event used to carry no
    // address at all — the HL appointment showed blank even when the
    // booking knew the property. The address rides the create now.
    ...(address ? { address } : {}),
  };
  if (cfg.userId) body.assignedUserId = cfg.userId;
  let created;
  try {
    created = await hlFetch(cfg, '/calendars/events/appointments', { method: 'POST', body });
  } catch (e) {
    // Guard: if HL ever rejects the address field itself, the booking
    // must not die over it — retry once without the address (the HL
    // contact still carries it via resolveHlContactId above) and log.
    // Any other 400 re-throws unchanged.
    const msg = String((e && e.message) || e);
    if (address && /HL 400/.test(msg)) {
      console.error('[cc-appointments] HL event create rejected address, retrying without it:', msg.slice(0, 150));
      const { address: _dropped, ...bareBody } = body;
      created = await hlFetch(cfg, '/calendars/events/appointments', { method: 'POST', body: bareBody });
    } else {
      throw e;
    }
  }
  const c = created || {};
  const id = c.id || c.eventId || c.appointmentId;
  if (!id) throw new Error('HL appointment create returned no id');
  if (cfg.userId) {
    try {
      const reread = await hlFetch(cfg, `/calendars/events/appointments/${id}`);
      const stuck = reread && (reread.assignedUserId || reread.assigned_user_id || (reread.user && reread.user.id) || reread.userId);
      if (String(stuck || '') !== String(cfg.userId)) {
        await hlFetch(cfg, `/calendars/events/appointments/${id}`, {
          method: 'PUT',
          body: { assignedUserId: cfg.userId, userId: cfg.userId },
        }).catch(() => hlFetch(cfg, `/calendars/events/appointments/${id}`, {
          method: 'PUT',
          body: { assignedUserId: cfg.userId },
        }));
        const reread2 = await hlFetch(cfg, `/calendars/events/appointments/${id}`).catch(() => null);
        const stuck2 = reread2 && (reread2.assignedUserId || reread2.assigned_user_id || (reread2.user && reread2.user.id) || reread2.userId);
        if (String(stuck2 || '') !== String(cfg.userId)) {
          console.error('[cc-appointments] HL assignee NOT PERSISTED for', id, 'expected', cfg.userId, 'got', stuck2 || null);
        }
      }
    } catch (e) {
      console.error('[cc-appointments] HL assignee verify failed for', id, String((e && e.message) || e).slice(0, 150));
    }
  }
  return { hlEventId: String(id), hlContactId: String(contactId) };
}

// Cancel the HL event for a booking (HL-native status change — the
// record stays auditable; it no longer blocks the slot). Throws on
// failure: a Blobs record must not read cancelled while HL still
// holds the slot.
async function cancelHlAppointment(hlEventId, cfg) {
  await hlFetch(cfg, `/calendars/events/appointments/${encodeURIComponent(hlEventId)}`, {
    method: 'PUT',
    body: { appointmentStatus: 'cancelled' },
  });
}

// HL events in a window, mapped to the Blobs record shape so slot
// generation and the calendar page see them. Contact phones/names
// resolve per event (best-effort, bounded): the /calendars/events
// payload carries contactId only, and the CC filters match on the
// phone-key — without the lookup an HL booking would be invisible to
// the bot's existing-booking check. Returns [] when HL is not
// configured, the range is open-ended, or HL fails (fail-open: the
// Blobs list still answers).
async function listHlEventsMapped(fromMs, toMs, cfg, opts) {
  if (!cfg) return [];
  if (!(Number.isFinite(fromMs) && Number.isFinite(toMs))) return [];
  let raw = [];
  try {
    const data = await hlFetch(cfg, `/calendars/events?locationId=${encodeURIComponent(cfg.locationId)}&calendarId=${encodeURIComponent(cfg.calendarId)}&startTime=${Math.floor(fromMs)}&endTime=${Math.floor(toMs)}`);
    raw = (data && (data.events || data.appointments)) || (Array.isArray(data) ? data : []);
  } catch (e) {
    console.error('[cc-appointments] HL events read failed (Blobs-only):', String((e && e.message) || e).slice(0, 150));
    if (opts && opts.throwOnError) throw e;
    return [];
  }
  const live = (Array.isArray(raw) ? raw : []).filter((e) => {
    if (!e || !e.id) return false;
    const st = String(e.appointmentStatus || e.appoinmentStatus || e.status || '').toLowerCase();
    return st !== 'cancelled' && st !== 'invalid';
  });
  // Resolve contact phone/name per event, in batches of 25 (Nov 27,
  // P1-6): the old `live.length <= 25` cap left every event past 25
  // without a phone/name, so larger lists lost their contact match.
  // Batches run sequentially (one in-flight batch at a time); the
  // events still map even when a lookup fails.
  const contacts = {};
  for (let i = 0; i < live.length; i += 25) {
    const batch = live.slice(i, i + 25);
    await Promise.all(batch.map(async (e) => {
      try {
        const c = await hlFetch(cfg, `/contacts/${encodeURIComponent(e.contactId)}`, { version: HL_VERSION_CONTACTS });
        const contact = c && (c.contact || c);
        if (contact) contacts[e.contactId] = contact;
      } catch (err) { /* phone stays blank; the event still maps */ }
    }));
  }
  return live.map((e) => {
    const contact = contacts[e.contactId] || {};
    const phone = e164OfPhone(contact.phoneNumber || contact.phone || '');
    const name = String(contact.name || contact.firstName || '').trim()
      || String(contact.firstName || '').trim()
      || '';
    const startMs = Date.parse(e.startTime || e.start_time || '');
    const endMs = Date.parse(e.endTime || e.end_time || '');
    const phoneKey = digitsOnly(phone);
    return {
      id: 'hl-' + e.id,
      hlEventId: String(e.id),
      hlContactId: String(e.contactId || ''),
      calendarId: CALENDAR_ID,
      hlCalendarId: String(e.calendarId || cfg.calendarId),
      contactId: phoneKey || String(e.contactId || ''),
      phone,
      name,
      email: String(contact.email || ''),
      address1: String(e.address || contact.address1 || ''),
      title: String(e.title || 'Appointment'),
      startISO: e.startTime || e.start_time || null,
      endISO: e.endTime || e.end_time || null,
      startMs: Number.isFinite(startMs) ? startMs : null,
      endMs: Number.isFinite(endMs) ? endMs : null,
      status: String(e.appointmentStatus || e.appoinmentStatus || 'confirmed').toLowerCase(),
      source: 'highlevel',
      hlSync: 'ok',
      createdAt: Date.parse(e.dateAdded || '') || null,
    };
  }).filter((r) => r.startMs != null && r.endMs != null);
}

// ---- one-time legacy import (Dec 10, 2026, Troy: CC only) ----
// The Command Center store is the calendar. Bookings that only ever
// lived on the old Seller Calls calendar are copied in ONCE (live
// records from 14 days back to 180 days out, booking timestamp
// preserved, deduped by legacy event id AND phone+start), the flag
// below is stamped, and no list/create/cancel ever calls the old
// system again. A failed read never stamps done and is retried at
// most every 6 hours, so a dead legacy token cannot slow the
// calendar. Triggered only from a signed-in dashboard request
// (listAppointments with a session cookie, or the pipeline board) —
// never inside a seller bot reply, where legacy latency could eat
// the webhook budget.
const LEGACY_IMPORT_KEY = 'legacy-import';
let legacyImportDone = false;
async function importLegacyAppointmentsOnce(event) {
  if (legacyImportDone) return { done: true, imported: 0 };
  const s = makeStore(event);
  const flag = (await readJson(s, LEGACY_IMPORT_KEY)) || {};
  if (flag.done) { legacyImportDone = true; return { done: true, imported: flag.imported || 0 }; }
  if (flag.lastAttemptAt && Date.now() - flag.lastAttemptAt < 6 * 3600 * 1000) {
    return { done: false, imported: 0, error: flag.error || 'legacy import recently failed' };
  }
  const cfg = hlConfig();
  const attempt = async (patch) => { try { await writeJson(s, LEGACY_IMPORT_KEY, { ...flag, ...patch, lastAttemptAt: Date.now() }); } catch (e) {} };
  if (!cfg) { await attempt({ done: false, error: 'legacy calendar not configured' }); return { done: false, imported: 0, error: 'legacy calendar not configured' }; }
  let legacy;
  try {
    legacy = await listHlEventsMapped(Date.now() - 14 * 86400000, Date.now() + 180 * 86400000, cfg, { throwOnError: true });
  } catch (e) {
    const error = String((e && e.message) || e).slice(0, 200);
    await attempt({ done: false, error });
    console.error('[cc-appointments] legacy import FAILED (CC calendar stands, retry in 6h):', error);
    return { done: false, imported: 0, error };
  }
  const mine = await loadAll(s);
  const knownIds = new Set(mine.map((r) => r.hlEventId).filter(Boolean).map(String));
  const knownSlots = new Set(mine.map((r) => digitsOnly(r.phone || '') + '|' + (r.startMs != null ? Number(r.startMs) : toMs(r.startISO || r.startTime))));
  let imported = 0;
  for (const r of legacy) {
    if (knownIds.has(String(r.hlEventId))) continue;
    if (r.phone && knownSlots.has(digitsOnly(r.phone) + '|' + r.startMs)) continue;
    const rec = { ...r, source: 'legacy-import', city: r.city || '', state: r.state || '', postalCode: r.postalCode || '', market: r.market || '', tags: [] };
    delete rec.hlSync; delete rec.hlCalendarId;
    await saveRecord(s, rec);
    imported += 1;
  }
  legacyImportDone = true;
  await attempt({ done: true, imported, at: Date.now(), error: null });
  console.error('[cc-appointments] legacy import done:', imported, 'booking(s) copied into the CC calendar');
  return { done: true, imported };
}

async function createAppointment(rec, event) {
  const r = rec || {};
  // Dec 1, 2026 — PERMANENT FIX (Troy: "that should never happen",
  // "make sure that's a permanent fix... for every market"): a booking
  // with no property address FAILS CLOSED — it throws here, before
  // anything is saved, before any HL call, before any push. The
  // address is resolved from the enrolled lead by phone when the
  // booking itself does not carry it; the enrollment is the lead
  // source, so its street/city/state/ZIP + market tags fill every
  // missing field. Christiana Alston, Dec 1: the enrollment carried
  // 306 Tyson St, Greenville, NC 27834 and the CC record carried it,
  // but the HL contact + appointment were created bare — comps then
  // had nothing to search and returned "no property record found".
  // A booking that cannot name its property is not a booking; the
  // caller must ask the seller for the address instead of confirming.
  if (r.phone) {
    const enrolled = await loadEnrollmentByPhone(r.phone, event).catch(() => null);
    if (enrolled) {
      if (!r.address1) r.address1 = enrolled.address1 || enrolled.address || '';
      if (!r.city) r.city = enrolled.city || '';
      if (!r.state) r.state = enrolled.state || '';
      if (!r.postalCode) r.postalCode = enrolled.postalCode || enrolled.zip || '';
      if (!r.market) r.market = enrolled.market || '';
      if ((!r.tags || !r.tags.length) && Array.isArray(enrolled.tags)) r.tags = enrolled.tags.slice();
    }
  }
  if (!hasUsableAddress(r)) {
    throw new Error('booking requires a property address — no address on the booking or the enrolled lead for ' + (r.phone || 'this contact') + '; capture the address from the thread before confirming');
  }
  const startMs = r.startMs != null ? Number(r.startMs) : toMs(r.startISO || r.startTime);
  const endMs = r.endMs != null ? Number(r.endMs) : toMs(r.endISO || r.endTime);
  const out = {
    id: crypto.randomUUID(),
    calendarId: r.calendarId || CALENDAR_ID,
    contactId: r.contactId || null,
    phone: r.phone || '',
    name: r.name || '',
    email: r.email || '',
    address1: r.address1 || '',
    city: r.city || '',
    state: r.state || '',
    postalCode: r.postalCode || r.zip || '',
    market: r.market || '',
    tags: Array.isArray(r.tags) ? r.tags.map((t) => String(t)) : [],
    title: r.title || '',
    startISO: r.startISO || r.startTime || (startMs != null ? new Date(startMs).toISOString() : null),
    endISO: r.endISO || r.endTime || (endMs != null ? new Date(endMs).toISOString() : null),
    startMs,
    endMs,
    status: r.status || 'confirmed',
    source: r.source || '',
    createdAt: r.createdAt != null ? r.createdAt : Date.now(),
  };
  const s = makeStore(event);
  // Dec 9, 2026 (Troy, Michael Sosebee — PICKED TIME = BOOK + CONFIRM):
  // create is idempotent per phone+start (a retry / double-run returns
  // the existing booking instead of stacking twins), and a start held
  // by a DIFFERENT seller is the one genuine refusal: slot_taken.
  // Before this, every attempt saved a fresh record and then threw on
  // HL sync — Michael's 3:30 and 1:00 picks each left a record while
  // Amber told him she "couldn't lock that one in" / said nothing.
  if (startMs != null) {
    const existing = await loadAll(s); // fail closed: a read failure must never read as an empty calendar (double-book)
    const live = existing.filter((rec) => {
      const st = String(rec.status || '').trim().toLowerCase();
      if (st === 'cancelled' || st === 'canceled' || st === 'deleted') return false;
      const recStart = rec.startMs != null ? Number(rec.startMs) : toMs(rec.startISO || rec.startTime);
      const recEnd = rec.endMs != null ? Number(rec.endMs) : toMs(rec.endISO || rec.endTime);
      return recStart != null && recEnd != null && startMs < recEnd && (endMs == null || recStart < endMs);
    });
    const mine = live.find((rec) => phoneDigits10(rec.phone || rec.contactId) && phoneDigits10(rec.phone || rec.contactId) === phoneDigits10(out.phone || out.contactId)
      && (rec.startMs != null ? Number(rec.startMs) : toMs(rec.startISO || rec.startTime)) === startMs);
    if (mine) return mine;
    if (live.length) {
      const err = new Error('slot_taken: that time is already booked');
      err.code = 'slot_taken';
      throw err;
    }
  }
  await saveRecord(s, out);
  // CC only (Dec 10, 2026): the Blobs record IS the booking. No
  // legacy write is attempted, so a dead legacy token can never
  // delay, mark, or veto a picked slot again (skipHlSync callers
  // and normal callers now take the exact same path).
  // Phone push: a booking exists now — tell Troy's phone. Bounded
  // (never throws, never past ~3s); a failed push never fails the booking.
  try {
    await push.notifyAppointment({
      id: out.id, name: out.name, phone: out.phone,
      startMs: out.startMs, startISO: out.startISO, title: out.title,
    }, event);
  } catch (e) {
    console.error('[cc-appointments] push failed:', e);
  }
  return out;
}

async function getAppointment(id, event) {
  if (!id) return null;
  const s = makeStore(event);
  return readJson(s, recordKey(bareId(id)));
}

// Blobs-only list (no HL merge): the reconcile action's input —
// it must see the raw Blobs records, including ones HL never heard
// of, without the merged HL twins mixed in.
async function listBlobsAppointments(range, event) {
  const { fromMs, toMs } = range || {};
  const from = fromMs != null ? Number(fromMs) : -Infinity;
  const to = toMs != null ? Number(toMs) : Infinity;
  const s = makeStore(event);
  const all = await loadAll(s);
  function toMs2(rec) { return toMs(rec.startISO || rec.startTime); }
  function toMs2End(rec) { return toMs(rec.endISO || rec.endTime); }
  return all.filter((rec) => {
    const start = rec.startMs != null ? rec.startMs : toMs2(rec);
    // A record with no end time is still a real call (30 minutes,
    // the booking default) — requiring both silently dropped
    // same-day appointments from every list built on this.
    const end = (rec.endMs != null ? rec.endMs : toMs2End(rec)) ?? (start != null ? start + 30 * 60000 : null);
    if (start == null || end == null) return false;
    return start < to && from < end;
  });
}

// Stamp an HL match onto a Blobs record (reconcile only): sets the HL
// event id + sync state, clears a stale hlError on success. Returns
// the updated record, or null when the id is unknown.
async function stampHlSync(id, patch, event) {
  const s = makeStore(event);
  const rec = await readJson(s, recordKey(bareId(id)));
  if (!rec) return null;
  const p = patch || {};
  if (p.hlEventId !== undefined) rec.hlEventId = p.hlEventId;
  if (p.hlSync !== undefined) rec.hlSync = p.hlSync;
  if (p.hlContactId !== undefined) rec.hlContactId = p.hlContactId;
  if (p.hlError === null || p.hlError === undefined) delete rec.hlError;
  else rec.hlError = p.hlError;
  await writeJson(s, recordKey(rec.id), rec);
  return rec;
}

async function listAppointments(range, event) {
  const { fromMs, toMs } = range || {};
  // CC only (Dec 10, 2026): one-time legacy import first when this
  // is a signed-in dashboard request, then the CC store alone.
  const cookie = ((event && event.headers) || {}).cookie || ((event && event.headers) || {}).Cookie || '';
  if (/lm_auth=/.test(cookie)) {
    try { await importLegacyAppointmentsOnce(event); } catch (e) { /* CC list still answers */ }
  }
  let merged = await listBlobsAppointments(range, event);
  merged.sort((a, b) => {
    const sa = a.startMs != null ? a.startMs : toMs(a.startISO || a.startTime);
    const sb = b.startMs != null ? b.startMs : toMs(b.startISO || b.startTime);
    return (sa || 0) - (sb || 0);
  });
  // Dec 2, 2026 — R2 read-time heal: bookings created before the
  // Dec 1 fail-closed guard (and HL-native twins) can carry no
  // address even though the enrollment by phone has it — Christiana
  // Alston's Dec 2 8:00 AM card showed a bare title while the CC
  // record carried 306 Tyson St, Greenville, NC 27834. Fill missing
  // address fields from the enrollment at READ time (no writes, no
  // backfill job, no HL call) so every surface that lists
  // appointments shows the property. Records with no enrollment
  // stay bare — never guessed. One read per distinct phone, in
  // batches of 10; a store failure leaves the rows unhealed, never
  // empties the list.
  // Dec 2, 2026 — R4: the R2 filter healed only rows with NO
  // address1 at all. Christiana's row carries the street ("306
  // Tyson St") but no city/state/postalCode, so it never healed and
  // the card showed street-only. Heal any row missing ANY address
  // field; the fill below already writes only the missing fields.
  const missingAddr = (r) => !r.address1 || !String(r.address1).trim() || !r.city || !String(r.city).trim() || !r.state || !String(r.state).trim() || !r.postalCode || !String(r.postalCode || r.zip || '').trim();
  const bare = merged.filter((r) => r && r.phone && missingAddr(r));
  if (bare.length) {
    const byPhone = new Map();
    for (const r of bare) {
      const key = digitsOnly(r.phone || '');
      if (key && !byPhone.has(key)) byPhone.set(key, []);
      if (key) byPhone.get(key).push(r);
    }
    const phones = Array.from(byPhone.keys());
    for (let i = 0; i < phones.length; i += 10) {
      await Promise.all(phones.slice(i, i + 10).map(async (digits) => {
        let enrolled = null;
        try { enrolled = await loadEnrollmentByPhone(digits, event); } catch (e) { enrolled = null; }
        if (!enrolled) return;
        for (const r of byPhone.get(digits)) {
          if (!r.address1) r.address1 = enrolled.address1 || enrolled.address || '';
          if (!r.city) r.city = enrolled.city || '';
          if (!r.state) r.state = enrolled.state || '';
          if (!r.postalCode) r.postalCode = enrolled.postalCode || enrolled.zip || '';
        }
      }));
    }
  }
  return merged;
}

// An HL event that is already gone (deleted in HL) is not a slot
// still held — it is already cancelled. A 404 on the cancel PUT
// clears the record instead of leaving it stuck confirmed (Nov 27,
// Mon Nov 30 "CC Booking Test": its HL event was deleted and every
// UI cancel 503'd on the throw). Dec 1, 2026 — the Nov 30 record
// is STILL stuck because this fix never deployed (PR #135 excluded
// cc-appointments.js): production still runs the throw-on-any-HL-
// failure cancel. Broadened: HL's status for an event deleted via
// contact-delete cascade is unverified — it could be 400/410
// ("appointment not found" / "already cancelled"), which the
// 404-only tolerance would still throw on. Any other HL failure
// still throws: a live HL event must never read cancelled in
// Blobs while HL still holds it. Shared by cancel + delete.
async function cancelHlTolerant(hlEventId, cfg) {
  try {
    await cancelHlAppointment(hlEventId, cfg);
  } catch (e) {
    const msg = String((e && e.message) || e);
    if (/HL (400|404|410):/.test(msg) && /not found|no longer|deleted|does not exist|gone|already cancell?ed/i.test(msg)) {
      console.error('[cc-appointments] HL event already gone/cancelled for', hlEventId, '— clearing as cancelled');
      return;
    }
    if (/HL 404/.test(msg)) {
      console.error('[cc-appointments] HL event already gone for', hlEventId, '— clearing as cancelled');
      return;
    }
    throw e;
  }
}

// Twin matching (FIX C, Nov 27 2026 — Paula's Sat Nov 28 11 AM booking):
// the 10:20 failed attempt left TWO confirmed Blobs records for the
// same booking, and cancelling one left the twin live — the bot still
// saw a booking and stayed silent (booked-silent). One cancel/delete
// now clears EVERY row for the same booking: the same id, the same
// HL event, or the same phone + start (a duplicate create from a
// retried booking). The direct-read fallback target may not be in
// `all` — include it.
function findTwinRecords(all, target) {
  const phone10 = digitsOnly(target.phone || '');
  const startKey = target.startMs != null ? target.startMs : toMs(target.startISO || target.startTime);
  const matches = (all || []).filter((r) => {
    if (!r) return false;
    if (String(r.id) === String(target.id)) return true;
    if (target.hlEventId && r.hlEventId && String(r.hlEventId) === String(target.hlEventId)) return true;
    if (phone10 && startKey != null) {
      const rStart = r.startMs != null ? r.startMs : toMs(r.startISO || r.startTime);
      if (digitsOnly(r.phone || '') === phone10 && rStart === startKey) return true;
    }
    return false;
  });
  if (!matches.some((m) => String(m.id) === String(target.id))) matches.push(target);
  return matches;
}

async function deleteJson(s, key) {
  if (s && typeof s.delete === 'function') {
    try { await s.delete(key); } catch (e) { /* already gone */ }
    return;
  }
  // Stores without delete (older fakes): blank the record; loadAll
  // skips nulls, and deleteRecord below still drops the index entry.
  try { await s.set(key, 'null', { contentType: 'application/json' }); } catch (e) { /* best-effort */ }
}

async function deleteRecord(s, id) {
  await deleteJson(s, recordKey(id));
  await mutateIndex(s, (idx) => {
    const next = (idx.ids || []).filter((x) => String(x) !== String(id));
    if (next.length === (idx.ids || []).length) return false;
    idx.ids = next;
  });
}

// Cancel / delete are CC-authoritative (Dec 10, 2026): the CC store
// is the calendar, imported legacy records live in it like any
// other booking, and no legacy call is made — so a dead legacy
// token can never throw a cancel or leave a slot reading held.
// Twin clearing (FIX C) is unchanged. Unknown id -> null.
async function findTarget(s, bare) {
  const all = await loadAll(s);
  let target = all.find((r) => r && String(r.id) === bare) || null;
  if (!target) target = await readJson(s, recordKey(bare));
  if (!target && bare.startsWith('hl-')) {
    target = all.find((r) => r && String(r.hlEventId || '') === bare.slice(3)) || null;
  }
  return { all, target };
}
async function cancelAppointment(id, event) {
  const s = makeStore(event);
  const { all, target } = await findTarget(s, bareId(id));
  if (!target) return null;
  const matches = findTwinRecords(all, target);
  for (const m of matches) {
    m.status = 'cancelled';
    await writeJson(s, recordKey(m.id), m);
  }
  target.cancelledIds = matches.map((m) => m.id);
  return target;
}
async function deleteAppointment(id, event) {
  const s = makeStore(event);
  const { all, target } = await findTarget(s, bareId(id));
  if (!target) return null;
  const matches = findTwinRecords(all, target);
  const deletedIds = [];
  for (const m of matches) {
    await deleteRecord(s, m.id);
    deletedIds.push(m.id);
  }
  return { id: target.id, status: 'deleted', deletedIds };
}

async function forContact(contactId, event) {
  const s = makeStore(event);
  const all = await loadAll(s);
  return all.filter((rec) => rec.contactId != null && String(rec.contactId) === String(contactId));
}

module.exports = {
  CALENDAR_ID,
  createAppointment,
  getAppointment,
  listAppointments,
  listBlobsAppointments,
  stampHlSync,
  cancelAppointment,
  deleteAppointment,
  forContact,
  importLegacyAppointmentsOnce,
};

// Test hooks (not part of the deployed surface).
module.exports._test = {
  setStoreFactory(fn) {
    deps.storeFactory = fn || null;
  },
  setStores(stores) {
    deps.storeFactory = stores && stores.appointments ? () => stores.appointments : null;
  },
  // Fake the HL API (cfg, path, opts) -> parsed JSON, or throw to
  // simulate an HL failure. Null restores the real fetch.
  setHlFetch(fn) {
    deps.hlFetchImpl = fn || null;
  },
  // Fake the enrollments store (cc-enrollments) for the booking
  // address-resolution gate. Null restores the real Blobs store.
  setEnrollmentStoreFactory(fn) {
    deps.enrollmentStoreFactory = fn || null;
  },
  reset() {
    deps.storeFactory = null;
    deps.hlFetchImpl = null;
    deps.enrollmentStoreFactory = null;
    legacyImportDone = false;
  },
};
