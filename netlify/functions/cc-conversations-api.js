// netlify/functions/cc-conversations-api.js
// Authenticated API behind the standalone Command Center's Conversations
// screen (Phase 2/4 of the HighLevel mirror build). Reads and writes the
// 'cc-conversations' Blobs store maintained by telnyx-webhook.js.
//
// Routing (same action pattern as the other dashboard functions):
//   GET  ?action=threads[&market=indianapolis]   thread list (index),
//                                                newest activity first
//   GET  ?action=thread&phone=<digits|e164>      one thread; marks it read;
//                                                the response also carries
//                                                the contact's DND state
//                                                (cc-dnd) as `dnd` and the
//                                                resolved contact (name +
//                                                property address from the
//                                                enrollment record, else
//                                                the address named in the
//                                                messages) as `contact`
//   POST {action:'dnd-set', phone, channels}     manual DND: set the
//                                                per-channel DND state
//                                                {sms, email, call} on the
//                                                contact (cc-dnd), exactly
//                                                like the HL DND panel
//   POST {action:'send', phone, body, market?}   manual outbound SMS via
//                                                telnyx-lib; stored as
//                                                'queued', the webhook
//                                                moves it sent/delivered/
//                                                failed
//   GET  ?action=numbers                         our Telnyx numbers per
//                                                market (SENDER_POOLS) —
//                                                the dialer pod's
//                                                "call from" switcher
//   GET  ?action=stats                           today's queue stats per
//                                                market (America/New_York):
//                                                {sent, queued, failed,
//                                                replies, attempts} +
//                                                totals (attempts = sent +
//                                                failed + queued, after the
//                                                engine-counter adjustment)
//   GET  ?action=notifications                   grouped watchdog flags:
//                                                {flags: open groups only,
//                                                resolvedFlags:
//                                                resolved-only groups,
//                                                openCount: flags.length}
//
// ALL actions require the dashboard lm_auth cookie (verified in-function,
// same HMAC as gate.ts / buyer-verify.js).
'use strict';

const crypto = require('crypto');

let blobs = null;
try {
  blobs = require('@netlify/blobs');
} catch (e) {
  blobs = null;
}

const lib = require('./telnyx-lib');

// cc-watchdog.js (built in parallel) owns the notification flags the
// Conversations topbar badge reads. Required lazily so this module
// still loads before that file lands; tests inject a fake via
// _test.setWatchdog.
let watchdogOverride = null;
function watchdog() {
  if (watchdogOverride) return watchdogOverride;
  try {
    return require('./cc-watchdog');
  } catch (e) {
    return null;
  }
}

// cc-dnd.js owns the manual per-channel DND state the contact panel
// reads and writes. Same lazy-require + test-override pattern.
let dndOverride = null;
function dnd() {
  if (dndOverride) return dndOverride;
  try {
    return require('./cc-dnd');
  } catch (e) {
    return null;
  }
}

const STORE_NAME = 'cc-conversations';
const INDEX_KEY = 'index';
const COOKIE_NAME = 'lm_auth';

const JSON_HEADERS = {
  'Content-Type': 'application/json',
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Cache-Control': 'no-store',
};
function json(status, obj) {
  return { statusCode: status, headers: JSON_HEADERS, body: JSON.stringify(obj) };
}
const ok = (obj) => json(200, obj);
const bad = (msg) => json(400, { error: msg });
const unauth = () => json(401, { error: 'Not signed in — open the dashboard and sign in first.' });
const forbidden = () => json(403, { error: 'Calling access only — conversations are not part of the calling login.' });
const ccAuth = require('./cc-auth');
function serverError(msg) {
  return json(503, { error: 'Conversations storage is not ready yet', detail: msg });
}

// ---- admin auth: verify the dashboard lm_auth cookie (same HMAC as gate.ts) ----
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

// ---- store ----
let storeFactory = null;
function store(event) {
  if (storeFactory) return storeFactory();
  if (!blobs) throw new Error('The @netlify/blobs module is not installed.');
  try {
    if (typeof blobs.connectLambda === 'function') blobs.connectLambda(event);
  } catch (e) { /* best-effort */ }
  return blobs.getStore(STORE_NAME);
}
// cc-enrollments store (engine daily counter) — same lazy pattern.
// The stats action reads counter-<ET date> from it (§4).
const ENROLL_STORE_NAME = 'cc-enrollments';
let enrollStoreFactory = null;
function enrollStore(event) {
  if (enrollStoreFactory) return enrollStoreFactory();
  if (!blobs) throw new Error('The @netlify/blobs module is not installed.');
  try {
    if (typeof blobs.connectLambda === 'function') blobs.connectLambda(event);
  } catch (e) { /* best-effort */ }
  return blobs.getStore(ENROLL_STORE_NAME);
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
async function loadIndex(s) {
  return (await readJson(s, INDEX_KEY)) || { updatedAt: 0, threads: {} };
}
async function loadThread(s, key) {
  const t = await readJson(s, key);
  if (t && Array.isArray(t.messages)) return t;
  return { phone: '+' + key, key, name: '', market: '', unread: 0, updatedAt: 0, messages: [] };
}
async function saveThread(s, thread) {
  // Merge-atomic (§3): re-read immediately before writing and union
  // messages by id, so a concurrent writer's messages (e.g. a webhook
  // inbound landing while the operator sends) are never wiped by this
  // write. In-memory entries win on an id conflict; dnd is OR (a seal
  // is never unwritten here). `unread` is intentionally NOT maxed:
  // the thread action marks a thread read by setting unread=0, and a
  // max() would resurrect the pre-read count — the writer's unread
  // value stands; a concurrent bump is re-surfaced on the next load.
  const fresh = await readJson(s, thread.key);
  if (fresh && Array.isArray(fresh.messages)) {
    const byId = new Map();
    for (const m of fresh.messages) if (m && m.id) byId.set(m.id, m);
    for (const m of thread.messages) if (m && m.id) byId.set(m.id, m);
    const merged = [...byId.values()];
    const tripleOf = (m) => (m.dir || '') + '|' + (m.at || '') + '|' + String(m.body || '');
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
    if (fresh.dnd === true) thread.dnd = true;
    thread.updatedAt = Math.max(fresh.updatedAt || 0, thread.updatedAt || 0);
    if (!thread.phone && fresh.phone) thread.phone = fresh.phone;
    if (!thread.market && fresh.market) thread.market = fresh.market;
    if (!thread.name && fresh.name) thread.name = fresh.name;
    if (!thread.ourNumber && fresh.ourNumber) thread.ourNumber = fresh.ourNumber;
  }
  await writeJson(s, thread.key, thread);
  const idx = await loadIndex(s);
  // The list preview is a TEXT preview: a Sam note / draft suggestion
  // (kind 'note' / 'suggestion') is never the preview — the last real
  // message is, even when a note is newer.
  let last = null;
  for (let i = thread.messages.length - 1; i >= 0; i--) {
    const m = thread.messages[i];
    if (m && m.kind !== 'note' && m.kind !== 'suggestion') {
      last = m;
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
    unread: thread.unread || 0,
  };
  idx.updatedAt = Date.now();
  await writeJson(s, INDEX_KEY, idx);
}

// Calendar date (YYYY-MM-DD) of a timestamp in America/New_York — the
// "today" the Conversations header cards count against.
function etDateString(ts) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/New_York',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(ts));
}

function cleanStr(v, max) {
  const s = String(v == null ? '' : v).trim();
  return s.length > max ? s.slice(0, max) : s;
}

// Word-safe preview (Dec 1, 2026 — Conversations parity): previews
// are user-facing text, so a hard slice(0, N) that cuts a word in
// half ("Anal") is a visible defect. Truncate at the last word
// boundary inside the limit and mark the cut with an ellipsis; a
// text that fits is returned whole (whitespace collapsed). The same
// rule lives in cc-watchdog.js (flag previews) and cc-push.js
// (phone banners) — duplicated, not imported, like the ET helpers.
function previewText(text, max) {
  const s = String(text == null ? '' : text).trim().replace(/\s+/g, ' ');
  if (!s || s.length <= max) return s;
  const cut = s.slice(0, max);
  const lastSpace = cut.lastIndexOf(' ');
  // Only honor a boundary in the back half: a cut at the very start
  // would gut the preview, so a boundary-less head keeps the hard
  // cut (one unbreakable token has no word boundary to honor).
  const head = lastSpace > max / 2 ? cut.slice(0, lastSpace) : cut;
  return head + '…';
}

// A flag/group name that is really a phone number (digits +
// punctuation only, no letters) is a missing name, not a name —
// the enrollment record fills it. A market flag name ('Carolina
// sends stalled') carries letters, so it is never overwritten.
function nameIsPhoneLike(name) {
  const n = String(name || '').trim();
  if (!n) return false;
  if (/[A-Za-z]/.test(n)) return false;
  return n.replace(/\D/g, '').length >= 10;
}

// ---- contact resolution (Nov 28, 2026 — sweep defects 3 + 4) ----
// A thread record almost never carries a name or an address: the
// webhook creates threads with name '' and no address1. The name +
// property address live on the ENROLLMENT record in the
// cc-enrollments store (same store the stats action already reads
// for the engine counter), keyed by the same phone digits. The
// Conversations list, the thread header and the contact panel all
// read through here, so a seller's name is searchable and the header
// never shows "—" for a thread whose enrollment knows who they are.
// Fail-soft: any store/read failure returns null and the caller
// keeps whatever the thread itself carries — a missing enrollment
// never breaks the list or the thread view.
async function loadEnrollmentContact(event, key) {
  try {
    const es = enrollStore(event);
    const rec = await readJson(es, key);
    if (!rec || typeof rec !== 'object') return null;
    const first = cleanStr(rec.firstName, 100);
    const last = cleanStr(rec.lastName, 100);
    const name = cleanStr(rec.name, 200) || [first, last].filter(Boolean).join(' ');
    return {
      name: name || '',
      address1: cleanStr(rec.address1 || rec.address, 300),
      city: cleanStr(rec.city, 100),
      state: cleanStr(rec.state, 40),
      market: cleanStr(rec.market, 40),
    };
  } catch (e) {
    return null;
  }
}

// Last-resort address: the sweep found threads whose header showed
// "—" even though the property address sits in the message text
// itself (the seller's own reply names it). A house number + street
// suffix is a real street address; anything weaker is not guessed.
const STREET_ADDRESS_RE = /\b\d{1,6}\s+(?:[A-Za-z0-9.'-]+\s+){0,4}?(?:St|Street|Ave|Avenue|Rd|Road|Dr|Drive|Ln|Lane|Ct|Court|Blvd|Boulevard|Way|Ter|Terrace|Pl|Place)\b/i;
function extractAddressFromMessages(messages) {
  for (const m of messages || []) {
    if (!m || typeof m.body !== 'string') continue;
    const hit = m.body.match(STREET_ADDRESS_RE);
    if (hit) return cleanStr(hit[0], 120);
  }
  return '';
}

// Enrich one list entry (or thread) with the enrollment contact:
// thread fields win when present; the enrollment fills blanks only.
// Returns the contact used (null when nothing was found).
function applyEnrollmentContact(entry, contact) {
  if (!contact) return null;
  if (!entry.name && contact.name) entry.name = contact.name;
  if (!entry.address1 && contact.address1) entry.address1 = contact.address1;
  if (!entry.city && contact.city) entry.city = contact.city;
  if (!entry.state && contact.state) entry.state = contact.state;
  if (!entry.market && contact.market) entry.market = contact.market;
  return contact;
}

// ---- carrier error code on failed bubbles (L14(5), Nov 28, 2026) ----
// Root cause: the failure reason was recorded as prose only. The
// webhook's failureReasonFrom (telnyx-webhook.js, E5 fix, deployed
// PR #123 9:30 PM Nov 28) now writes "30003: <detail>", but the two
// cited bubbles failed at 2:24/2:28 PM — hours BEFORE that deploy —
// so their stored failureReason has no code at all. And the send-time
// path drops the code entirely: telnyx-lib's sendSms throws
// 'Telnyx send failed: <detail>' (errors[0].code never reaches the
// throw), so the send catch in this file could only ever store prose.
// Fix, in this file only (the webhook + lib are out of scope):
//  (1) the send catch preserves any code the error DOES carry in a
//      structured `failureCode` field at the write;
//  (2) the thread action normalizes every failed outbound message on
//      READ — a leading "NNNNN: " prefix in failureReason becomes
//      `failureCode` + bare prose — and recovers the code for older
//      prose-only records with a bounded, fail-soft Telnyx lookup by
//      message id (the Telnyx message object carries errors[].code).
//      Response-only: nothing here is written back to the store, and
//      the stats action (status counts only) is untouched.
const FAILURE_CODE_RE = /^(\d{5})\s*:\s*/;
const SEND_FAILED_PREFIX_RE = /^Telnyx send failed:\s*/i;
function parseFailureCode(reason) {
  const s = String(reason == null ? '' : reason);
  let m = FAILURE_CODE_RE.exec(s);
  if (m) return { code: m[1], prose: s.slice(m[0].length).trim() };
  const stripped = s.replace(SEND_FAILED_PREFIX_RE, '');
  if (stripped !== s) {
    m = FAILURE_CODE_RE.exec(stripped);
    if (m) return { code: m[1], prose: stripped.slice(m[0].length).trim() };
  }
  return { code: '', prose: s };
}
function normalizeFailedMessage(m) {
  if (!m || typeof m !== 'object' || m.dir !== 'out' || m.status !== 'failed') return m;
  const copy = Object.assign({}, m);
  const existing = typeof copy.failureCode === 'string' && /^\d{5}$/.test(copy.failureCode.trim())
    ? copy.failureCode.trim() : '';
  const parsed = parseFailureCode(copy.failureReason || '');
  copy.failureCode = existing || parsed.code || '';
  copy.failureReason = parsed.code ? parsed.prose : (copy.failureReason || '');
  return copy;
}
function failureCodeFromTelnyx(msgObj) {
  const o = msgObj || {};
  const errs = (Array.isArray(o.errors) && o.errors.length ? o.errors : null)
    || (o.to && Array.isArray(o.to) && o.to[0] && Array.isArray(o.to[0].errors) && o.to[0].errors.length ? o.to[0].errors : null)
    || [];
  const e = errs[0] || {};
  const code = e.code != null ? String(e.code).trim() : '';
  return /^\d{5}$/.test(code) ? code : '';
}
// Test seams (same pattern as setStoreFactory): the SMS sender and the
// Telnyx message lookup. Production uses lib.sendSms / lib.getMessage.
let smsSenderOverride = null;
let messageLookupOverride = null;
function smsSender() { return smsSenderOverride || lib.sendSms; }
function messageLookup(opts) { return (messageLookupOverride || lib.getMessage)(opts); }
async function enrichFailureCodes(messages) {
  const list = Array.isArray(messages) ? messages : [];
  let budget = 3; // at most 3 Telnyx lookups per thread open, read-only
  const out = [];
  for (const raw of list) {
    const m = normalizeFailedMessage(raw);
    if (m && m.dir === 'out' && m.status === 'failed' && !m.failureCode && budget > 0) {
      const id = typeof m.id === 'string' ? m.id : '';
      // A 'pending-*' id never reached Telnyx — there is no record
      // to look up, and a lookup would throw (fail-soft, but pointless).
      if (id && id.indexOf('pending-') !== 0) {
        budget -= 1;
        try {
          const code = failureCodeFromTelnyx(await messageLookup({ id }));
          if (code) m.failureCode = code;
        } catch (e) { /* fail-soft: prose-only bubble, thread still opens */ }
      }
    }
    out.push(m);
  }
  return out;
}

// Notifications panel: one row per conversation (phone), like GoHighLevel —
// NOT one row per flag. The watchdog can raise several flags for the same
// phone (e.g. an unreplied text + a completed-call entry + a stuck-call
// flag for Paula's number), and the panel showed each as its own row.
// Grouping happens here, server-side, so the page needs no change: the
// grouped row keeps the newest open flag's fields, carries `count` (open
// flags in the group) and `flagIds`, and its `id` is the comma-joined flag
// ids so one X dismiss clears the whole group.
function groupNotifFlags(flags) {
  const byPhone = new Map();
  for (const f of flags || []) {
    // Phone digits FIRST: a stuck-call flag's `key` is the pairing's
    // callControlId (not a phone), so keying on it splits one
    // conversation's flags across junk groups — and the row's key
    // would be unopenable. Fall back to `key` only when no phone.
    // (Nov 27, 2026: when the key itself carries no digits either —
    // an 'engine-stall:<market>' flag has no phone at all — group
    // on the RAW key, so each stalled market gets its own bell row
    // instead of every market collapsing into one 'unknown' group.)
    const key =
      String(f.phone || '').replace(/\D/g, '') ||
      String(f.key || '').replace(/\D/g, '') ||
      String(f.key || '') ||
      'unknown';
    if (!byPhone.has(key)) byPhone.set(key, []);
    byPhone.get(key).push(f);
  }
  const atOf = (f) => (typeof f.flaggedAt === 'number' ? f.flaggedAt : (f.at || 0));
  const groups = [];
  for (const [groupKey, list] of byPhone.entries()) {
    const sorted = list.slice().sort((a, b) => atOf(b) - atOf(a));
    // 'open' means OPEN only (Nov 28, 2026): a dismissed flag used
    // to count as an open alert forever, so a stale engine-stall
    // flag dismissed before 11 AM kept the bell lit all day.
    // Dismissed / resolved flags are history — the row still shows
    // (sorted after open ones) but counts 0. A flag with NO status
    // field is unprocessed, so it still counts as open.
    const open = sorted.filter((f) => f.status === 'open' || f.status == null);
    const rep = open[0] || sorted[0];
    const ids = sorted.map((f) => f.id).filter(Boolean);
    const preview = String(rep.preview || '');
    groups.push({
      ...rep,
      key: groupKey,
      id: ids.join(','),
      flagIds: ids,
      count: open.length,
      preview: open.length > 1 ? preview + ' · ' + open.length + ' alerts' : preview,
    });
  }
  // Groups with open flags first (newest open first), then resolved-only.
  groups.sort((a, b) => {
    if ((a.count > 0) !== (b.count > 0)) return a.count > 0 ? -1 : 1;
    return atOf(b) - atOf(a);
  });
  return groups;
}

exports.handler = async (event) => {
  try {
    if (event.httpMethod === 'OPTIONS') return json(200, {});
    if (!isAdmin(event)) return ccAuth.isIrish(event) ? forbidden() : unauth();

    const params = event.queryStringParameters || {};
    let body = {};
    if (event.body) {
      try { body = JSON.parse(event.body); } catch (e) { return bad('Bad JSON body.'); }
    }
    const action = params.action || body.action || 'threads';
    const s = store(event);

    if (action === 'threads') {
      const market = cleanStr(params.market || body.market, 40).toLowerCase();
      const idx = await loadIndex(s);
      let list = Object.entries(idx.threads).map(([key, t]) => ({ key, ...t }));
      if (market) list = list.filter((t) => (t.market || '') === market);
      list.sort((a, b) => (b.lastAt || 0) - (a.lastAt || 0));
      // Name/address enrichment (Nov 28, 2026 — sweep defect 3):
      // the index holds name '' for most threads, so a name search
      // ("Sylvia") could never match the list even though the
      // enrollment knows her. Fill blanks from the enrollment
      // record, in batches of 10 like the stats scan; a missing
      // enrollment (or an unreadable store) leaves the entry as-is.
      const needsContact = list.filter((t) => !t.name || !t.address1);
      for (let i = 0; i < needsContact.length; i += 10) {
        await Promise.all(needsContact.slice(i, i + 10).map(async (t) => {
          const contact = await loadEnrollmentContact(event, t.key);
          applyEnrollmentContact(t, contact);
        }));
      }
      const unreadTotal = list.reduce((n, t) => n + (t.unread || 0), 0);
      return ok({ threads: list, count: list.length, unreadTotal });
    }

    if (action === 'thread') {
      const rawPhone = params.phone || body.phone;
      if (!rawPhone) return bad('Missing phone.');
      let key;
      try {
        key = lib.phoneKey(rawPhone);
      } catch (e) {
        return bad('Invalid phone number.');
      }
      const thread = await loadThread(s, key);
      const wasUnread = thread.unread || 0;
      if (wasUnread > 0) {
        thread.unread = 0;
        thread.updatedAt = Date.now();
        await saveThread(s, thread);
      }
      // Backfill ourNumber for older records: the number WE texted
      // from is the last inbound message's `to` (they wrote to us on
      // it), else the last outbound message's `from`.
      if (!thread.ourNumber) {
        let found = null;
        for (let i = thread.messages.length - 1; i >= 0 && !found; i--) {
          const m = thread.messages[i];
          if (m.dir === 'in' && m.to) found = m.to;
        }
        for (let i = thread.messages.length - 1; i >= 0 && !found; i--) {
          const m = thread.messages[i];
          if (m.dir === 'out' && m.from) found = m.from;
        }
        thread.ourNumber = found || null;
      }
      // The contact's manual-DND state (cc-dnd) rides along so the
      // contact panel can render the per-channel toggles truthfully.
      // Fail-soft: a DND read failure never breaks the thread view —
      // the panel simply hides until a read succeeds.
      let dndState = null;
      const d = dnd();
      if (d && typeof d.getState === 'function') {
        try {
          dndState = await d.getState(key, event);
        } catch (e) {
          dndState = null;
        }
      }
      // Contact resolution (Nov 28, 2026 — sweep defect 4): the
      // thread header showed Contact name "—" and Property address
      // "—" because thread.name / thread.address1 are blank for
      // most threads. Resolve from the enrollment record first
      // (name + address1 + city/state), then from the address named
      // in the message text itself. Thread fields win when present;
      // nothing here invents a name or an address.
      const contact = {
        name: thread.name || '',
        address1: thread.address1 || thread.address || '',
        city: thread.city || '',
        state: thread.state || '',
        market: thread.market || '',
        phone: thread.phone || '',
      };
      const enrolled = await loadEnrollmentContact(event, key);
      if (enrolled) {
        if (!contact.name && enrolled.name) contact.name = enrolled.name;
        if (!contact.address1 && enrolled.address1) contact.address1 = enrolled.address1;
        if (!contact.city && enrolled.city) contact.city = enrolled.city;
        if (!contact.state && enrolled.state) contact.state = enrolled.state;
        if (!contact.market && enrolled.market) contact.market = enrolled.market;
      }
      if (!contact.address1) contact.address1 = extractAddressFromMessages(thread.messages);
      if (contact.name) thread.name = contact.name;
      if (contact.address1) thread.address1 = contact.address1;
      if (contact.city) thread.city = contact.city;
      if (contact.state) thread.state = contact.state;
      // L14(5): every failed bubble must show the carrier error code.
      // Normalize + recover codes on READ (see enrichFailureCodes):
      // response-only, after the last saveThread above, so no
      // recovered code is ever written back to the stored record.
      thread.messages = await enrichFailureCodes(thread.messages);
      return ok({ thread, markedRead: wasUnread, dnd: dndState, contact });
    }

    if (action === 'dnd-set') {
      const rawPhone = body.phone;
      if (!rawPhone) return bad('Missing phone.');
      let key;
      try {
        key = lib.phoneKey(rawPhone);
      } catch (e) {
        return bad('Invalid phone number.');
      }
      if (!body.channels || typeof body.channels !== 'object' || Array.isArray(body.channels)) {
        return bad('Missing channels.');
      }
      const d = dnd();
      if (!d || typeof d.setChannels !== 'function') {
        return serverError('cc-dnd is not available yet.');
      }
      // Only an explicit true turns a channel on — the same
      // normalization cc-dnd.cleanChannels applies.
      const channels = {
        sms: body.channels.sms === true,
        email: body.channels.email === true,
        call: body.channels.call === true,
      };
      const state = await d.setChannels(key, channels, event);
      return ok({ ok: true, dnd: state });
    }

    if (action === 'send') {
      const rawPhone = body.phone;
      const text = cleanStr(body.body, 1600);
      if (!rawPhone) return bad('Missing phone.');
      if (!text) return bad('Message body is empty.');
      let key;
      let toE164;
      try {
        toE164 = lib.toE164(rawPhone);
        key = lib.phoneKey(rawPhone);
      } catch (e) {
        return bad('Invalid phone number.');
      }
      const thread = await loadThread(s, key);
      thread.phone = toE164;
      const market =
        cleanStr(body.market, 40).toLowerCase() || thread.market || '';
      if (market && !thread.market) thread.market = market;

      // Store first as 'queued' — the Telnyx webhook moves the status to
      // sent/delivered/failed. If the send itself throws (no API key, no
      // numbers yet, Telnyx rejection), the stored message is marked
      // 'failed' with the reason — never silently dropped.
      const msg = {
        id: 'pending-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8),
        dir: 'out',
        body: text,
        status: 'queued',
        at: Date.now(),
        from: '',
        to: toE164,
      };
      thread.messages.push(msg);
      thread.updatedAt = Date.now();
      await saveThread(s, thread);

      try {
        const sent = await smsSender()({ to: toE164, body: text, market: market || undefined });
        msg.id = sent.id || msg.id;
        msg.from = sent.from;
        if (sent.from) thread.ourNumber = sent.from;
        await saveThread(s, thread);
        return ok({ ok: true, message: msg, segments: sent.segments });
      } catch (e) {
        msg.status = 'failed';
        msg.failureReason = String((e && e.message) || e);
        // L14(5): preserve the carrier code at the send-result write.
        // telnyx-lib's throw keeps only the detail text, so a plain
        // prose error has no code to keep — but when the error DOES
        // carry one ("30003: ..." / "Telnyx send failed: 30003: ..."),
        // record it in its own field instead of losing it again.
        const parsed = parseFailureCode(msg.failureReason);
        if (parsed.code) msg.failureCode = parsed.code;
        await saveThread(s, thread);
        return json(502, { error: msg.failureReason, message: msg });
      }
    }

    if (action === 'numbers') {
      const pools = (lib && lib.SENDER_POOLS) || {};
      const flat = [];
      for (const [market, numbers] of Object.entries(pools)) {
        for (const n of numbers || []) flat.push({ market, number: n });
      }
      return ok({ numbers: pools, flat });
    }

    if (action === 'stats') {
      const today = etDateString(Date.now());
      // Short-TTL stats cache (Nov 28, 2026): the scan below loads
      // every thread (264 conversations, batches of 10) and takes
      // ~10s, blocking the page. A Blobs-backed entry in this same
      // store, keyed by ET date, serves repeats for 20s. Fail-soft:
      // any cache read error falls through to a live compute, never
      // fails stats (readJson already returns null on error).
      const cacheKey = 'stats-cache-' + today;
      try {
        const cached = await readJson(s, cacheKey);
        if (cached && cached.payload && cached.payload.date === today &&
            typeof cached.savedAt === 'number' &&
            Date.now() - cached.savedAt < 20000) {
          return ok(cached.payload);
        }
      } catch (e) { /* fall through to a live compute */ }
      const idx = await loadIndex(s);
      const perMarket = {};
      const totals = { sent: 0, queued: 0, failed: 0, replies: 0, attempts: 0 };
      const bump = (market, field) => {
        const m = market || 'unknown';
        if (!perMarket[m]) perMarket[m] = { sent: 0, queued: 0, failed: 0, replies: 0, attempts: 0 };
        perMarket[m][field] += 1;
        totals[field] += 1;
      };
      // Thread loads run in batches of 10 in parallel (Nov 28,
      // 2026): the sequential scan of every thread in one call was
      // slow enough to hit Netlify's 10s synchronous-function
      // timeout, so the header froze at the page-load count while
      // sends kept going ("5 sent when 60 had gone out").
      const keys = Object.keys(idx.threads);
      const BATCH = 10;
      for (let i = 0; i < keys.length; i += BATCH) {
        const batch = await Promise.all(keys.slice(i, i + BATCH).map((key) => loadThread(s, key)));
        for (const thread of batch) {
          for (const m of thread.messages) {
            if (etDateString(m.at) !== today) continue;
            if (m.dir === 'in') bump(thread.market, 'replies');
            else if (m.status === 'delivered' || m.status === 'sent') bump(thread.market, 'sent');
            else if (m.status === 'queued') bump(thread.market, 'queued');
            else if (m.status === 'failed') bump(thread.market, 'failed');
          }
        }
      }
      // §4: `sent` is the CONFIRMED-delivered count. The engine
      // counter counts every Telnyx-ACCEPTED send — including the
      // ones the carrier later spam-blocks (status 'failed') and the
      // ones still awaiting delivery confirmation (status 'queued')
      // — so taking it raw double-counted: sent+failed+queued
      // exceeded the attempts. Confirmed = counter − failed −
      // queued, floored at 0, and still MAX'd with the
      // status-derived count so a manual Conversations send (which
      // never touches the engine counter) is counted once its
      // delivery confirms. Fail-soft: an unreadable enrollments
      // store keeps the status-derived count rather than failing
      // stats. (Nov 28, 2026: 125 accepted = 56 failed + 10
      // awaiting + 59 confirmed.)
      try {
        const es = enrollStore(event);
        const counter = (await readJson(es, 'counter-' + today)) || null;
        const markets = (counter && counter.markets) || {};
        for (const [m, n] of Object.entries(markets)) {
          const count = Number(n) || 0;
          if (!perMarket[m]) perMarket[m] = { sent: 0, queued: 0, failed: 0, replies: 0, attempts: 0 };
          perMarket[m].sent = Math.max(perMarket[m].sent, count - perMarket[m].failed - perMarket[m].queued, 0);
        }
        let sentTotal = 0;
        for (const m of Object.keys(perMarket)) sentTotal += perMarket[m].sent;
        totals.sent = sentTotal;
      } catch (e) { /* keep status-derived sent */ }
      // Attempts identity (Nov 28, 2026): attempts = sent + failed +
      // queued, computed AFTER the counter adjustment above so the
      // identity holds by construction — one attempts figure, from a
      // single message-status census. The live Nov 28 Carolina
      // numbers (104 sent, 107 failed, 0 awaiting) implied 211
      // attempts with no total displayed anywhere.
      let attemptsTotal = 0;
      for (const m of Object.keys(perMarket)) {
        perMarket[m].attempts = perMarket[m].sent + perMarket[m].failed + perMarket[m].queued;
        attemptsTotal += perMarket[m].attempts;
      }
      totals.attempts = attemptsTotal;
      const payload = { date: today, perMarket, totals };
      try {
        await writeJson(s, cacheKey, { payload, savedAt: Date.now() });
      } catch (e) { /* fail-soft: stats still return the live payload */ }
      return ok(payload);
    }

    if (action === 'notifications') {
      const wd = watchdog();
      if (!wd || typeof wd.listFlags !== 'function') {
        return serverError('cc-watchdog is not available yet.');
      }
      const result = await wd.listFlags(event);
      const flags = result && Array.isArray(result.flags) ? result.flags : [];
      const grouped = groupNotifFlags(flags);
      // Dec 1, 2026 (Conversations parity): bell rows showed raw
      // phone numbers — flags carry no name (the thread record
      // rarely has one either). Fill blank or phone-like names from
      // the enrollment record, in batches of 10 like the threads
      // action; a missing enrollment leaves the row as-is (the page
      // falls back to the formatted number). Fail-soft: any store
      // failure leaves the row as-is, never the panel.
      const needsName = grouped.filter(
        (g) => !String(g.name || '').trim() || nameIsPhoneLike(g.name)
      );
      for (let i = 0; i < needsName.length; i += 10) {
        await Promise.all(needsName.slice(i, i + 10).map(async (g) => {
          let key = '';
          try {
            key = lib.phoneKey(g.phone || g.key);
          } catch (e) {
            key = String(g.phone || g.key || '').replace(/\D/g, '');
          }
          if (!key) return;
          const contact = await loadEnrollmentContact(event, key);
          if (contact && contact.name) g.name = contact.name;
        }));
      }
      // Split (Nov 28, 2026): `flags` is open groups ONLY, so the
      // badge (openCount) and the panel list (flags.length) can never
      // disagree again — the old shape returned resolved-only groups
      // inside flags, so the badge (8) and the panel list (13)
      // counted different things. Resolved-only groups ride
      // separately in `resolvedFlags` (panel history). openCount is
      // flags.length by construction. groupNotifFlags() itself is
      // unchanged (open groups first).
      const openFlags = grouped.filter((g) => g.count > 0);
      const resolvedFlags = grouped.filter((g) => g.count === 0);
      return ok({ flags: openFlags, resolvedFlags, openCount: openFlags.length });
    }

    if (action === 'notification-dismiss') {
      const id = body.id || params.id;
      if (!id) return bad('Missing flag id.');
      const wd = watchdog();
      if (!wd || typeof wd.dismissFlag !== 'function') {
        return serverError('cc-watchdog is not available yet.');
      }
      // A grouped row's id is comma-joined flag ids — dismiss them all.
      const ids = String(id).split(',').map((s) => s.trim()).filter(Boolean);
      for (const one of ids) await wd.dismissFlag(one, event);
      return ok({ ok: true, id, dismissed: ids.length });
    }

    return bad('Unknown action.');
  } catch (e) {
    return serverError(String((e && e.message) || e));
  }
};

// Test hooks (not part of the deployed surface).
exports._test = {
  etDateString,
  groupNotifFlags,
  previewText,
  nameIsPhoneLike,
  loadEnrollmentContact,
  extractAddressFromMessages,
  applyEnrollmentContact,
  parseFailureCode,
  normalizeFailedMessage,
  failureCodeFromTelnyx,
  enrichFailureCodes,
  setStoreFactory(fn) {
    storeFactory = fn;
  },
  setEnrollStoreFactory(fn) {
    enrollStoreFactory = fn || null;
  },
  setWatchdog(wd) {
    watchdogOverride = wd || null;
  },
  setDnd(d) {
    dndOverride = d || null;
  },
  setSmsSender(fn) {
    smsSenderOverride = fn || null;
  },
  setMessageLookup(fn) {
    messageLookupOverride = fn || null;
  },
};
