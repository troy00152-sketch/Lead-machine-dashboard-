// netlify/functions/cc-dialer-api.js
// lm_auth-gated API behind the standalone Command Center's triple-line
// dialer (dialer.html) — see the Dialer section of
// ~/workspace/standalone-build/BUILD-PLAN.md.
//
// The dialer is a Command Center section (Troy's final placement call,
// Nov 16, 2026). Primary caller: Irish (mirroring her HighLevel setup —
// her own calling screen, coach on screen, ~1 hr/day); Troy can use it
// too. Recordings live ONLY in this dialer's store/panel.
//
// Flow: create a session from a call list (cc-enrollments for a market,
// or a pasted list) -> Start -> the engine dials up to 3 seller legs at
// once via Telnyx Call Control with answering-machine detection -> the
// telnyx-voice-webhook applies events (first human answer wins, losers
// are hung up, machines/no-answers auto-disposition and the queue
// advances) -> the winner bridges to the agent's browser (WebRTC) ->
// the agent files a disposition on the connected-call card.
//
// Routing (same action pattern as the other dashboard functions):
//   GET  ?action=config       {configured, missing, markets} — the page
//                             shows its "voice not configured" state
//                             from this; never leaks env values
//   GET  ?action=state        current session (leads, legs, stats) +
//                             latest recordings
//   GET  ?action=recordings   recordings list (dialer area only)
//   POST {action:'create-session', source:'enrollments'|'paste'|'irish',
//         market?, leads?}    build the queue (refused while a session
//                             is running). Every source is screened
//                             server-side (screenRows): already-texted
//                             (enrollment store), already-called (the
//                             permanent called log — ONE CALL PER SELLER,
//                             EVER), sealed/DNC, pre-foreclosure, and
//                             in-batch duplicates are dropped with a
//                             reason. 'enrollments' is Troy's full login
//                             only; Irish's tier builds from her stored
//                             list ('irish') or a paste.
//   POST {action:'save-irish-list', leads, mode?}
//                             screen + save Irish's named list
//                             ('irish-list' key) — replace (default) or
//                             append. Returns the drop report.
//   GET  ?action=irish-list   Irish's stored list summary (+ rows).
//   GET  ?action=irish-caller Irish's five dedicated Birmingham calling
//                             numbers (or null — none assigned yet).
//   POST {action:'save-irish-numbers', numbers}
//                             Troy's full login only: set her five
//                             dedicated Birmingham numbers (rotating caller
//                             ID). Rejects the HighLevel number, any
//                             shared-pool number, and non-205/659 numbers.
//   POST {action:'log-called', phone, name?, source?}
//                             record a manual dial in the called log.
//   POST {action:'disposition', leadKey, disposition, notes?,
//         appointmentDate?, appointmentTime?, address1?, city?,
//         state?, postalCode?}
//                             'Appointment Set' creates the calendar
//                             event first (fail-closed) and bells Troy;
//                             'Hot Lead' creates the visible deal room
//                             and bells Troy.
//   GET  ?action=rotation-state   number-rotation view (per-number
//                             calls today, capped/resting, excluded,
//                             sticky count) — feeds the dialer page's
//                             rotation panel
//   POST {action:'rotation-config', dailyCap?, excluded?}
//                             daily cap (1..500) + excluded numbers
//
// Number rotation (Nov 28, 2026 — XLeads 3X Dialer parity, see
// dialer-rotation.js): dialNextBatch picks an explicit `from` per leg
// — persisted cursor (no cold-start restart at pool[0]), Best Choice
// area-code match, per-number daily cap ~80 with rest, sticky number
// per contact (recorded by telnyx-voice-webhook on first human
// answer). SMS keeps its own pickSender round-robin — untouched.
//
// Irish's caller ID (Dec 6, 2026 — Troy's scope lock): her calls dial
// ONLY on her five dedicated Birmingham numbers (store key 'irish-caller',
// set by Troy's full login). The triple-line engine picks from that
// pool with market key 'irish'; the manual dial goes through
// cc-call-api, which enforces the same pool. No numbers assigned yet
// = dialing refuses with a clear message, NEVER a silent fall back
// to the shared Alabama SMS pool, and NEVER the HighLevel 317 number
// (dialer-rotation.NEVER_PICK — filtered at the pick, rejected at
// save time). Her numbers rotate; the rotation panel shows only her
// pool for her tier.
//
// Stores (Netlify Blobs):
//   'cc-dialer'      'session'    -> the current session record
//                    'recordings' -> {recordings: [...]}
//                    'hot-leads'  -> {leads: [...]} — the crossover to
//                                    Troy's pipeline (mirrors HL's
//                                    `hot lead` tag -> Acquisitions
//                                    deal); the ONLY thing that leaves
//                                    the dialer area
//                    'called-log' -> {phones: {phoneKey: {phone, name,
//                                    at, sessionId, source,
//                                    disposition?}}} — ONE CALL PER
//                                    SELLER, EVER (Troy, Dec 6, 2026):
//                                    once a seller is dialed, the phone
//                                    is permanently burned. Written at
//                                    dial time (dialNextBatch) + as a
//                                    backstop on every disposition +
//                                    manual dials (log-called). Checked
//                                    on EVERY list build AND every
//                                    upload. Never pruned, never reset.
//                    'irish-list' -> {name, rows: [...], updatedAt,
//                                    updatedBy, lastScreen} — Irish's
//                                    own uploaded list (Troy's locked
//                                    rule, Dec 6, 2026): her sessions
//                                    come ONLY from this list. Fresh
//                                    leads only — screened at save AND
//                                    at build, so a re-upload can never
//                                    bring a called/texted seller back.
//                                    Market is always 'alabama'.
//                    'irish-caller' -> {numbers: [...5 Birmingham numbers],
//                                    updatedAt, updatedBy} — Irish's
//                                    dedicated rotating caller IDs,
//                                    set by Troy's full login only.
//                                    Empty until Troy supplies them
//                                    (explicit hold, Dec 6, 2026).
//                    'voice-credential' -> WebRTC credential cache
//                                    (cc-voice-token.js)
//                    'rotation'     -> number-rotation state (cursor,
//                                    per-number daily counts, sticky
//                                    contact->number, excluded list,
//                                    daily cap) — dialer-rotation.js
//   'cc-enrollments' — read for list building; written ONLY by the DNC
//                      seal and the `hot lead` tag, mirroring
//                      cc-bot-hook's seal semantics exactly.
//   'cc-conversations' — never touched by the dialer.
//
// ALL actions require the dashboard lm_auth cookie (same HMAC as
// gate.ts / cc-conversations-api.js).
'use strict';

const crypto = require('crypto');

let blobs = null;
try {
  blobs = require('@netlify/blobs');
} catch (e) {
  blobs = null;
}

const lib = require('./telnyx-lib');
const voice = require('./telnyx-voice-lib');
const rotation = require('./dialer-rotation');
const ccAuth = require('./cc-auth');
const slots = require('./cc-slots'); // pure module — ET wall-time -> UTC
const alerts = require('./cc-bot-alerts'); // bell flags (cc-notifications)

const DIALER_STORE = 'cc-dialer';
const ENROLL_STORE = 'cc-enrollments';
const SESSION_KEY = 'session';
const RECORDINGS_KEY = 'recordings';
const HOT_LEADS_KEY = 'hot-leads';
const CALLED_LOG_KEY = 'called-log';
const IRISH_LIST_KEY = 'irish-list';
const IRISH_CALLER_KEY = 'irish-caller';
const IRISH_ACCESS_KEY = 'irish-access'; // Troy's shut-down switch (Dec 9, 2026)
const IRISH_CALLER_MAX = 5; // Troy's scope lock: FIVE Birmingham numbers, rotating
const IRISH_MARKET = 'alabama'; // Troy, Dec 9, 2026: switched Indy -> Birmingham
const IRISH_AREA_CODES = ['205', '659']; // Birmingham, AL (205 + 659 overlay)
const MAX_CONCURRENT_LEGS = 3; // hard cap — triple-line means three
const MAX_RECORDINGS = 500;
const MAX_HOT_LEADS = 1000;
const MAX_SESSION_LEADS = 300; // one list build caps at 300 callable sellers
const ENROLL_BATCH = 25; // parallel Blobs reads while scanning enrollments
// Dec 6, 2026 — "Build the list" did nothing live: leadsFromEnrollments
// read the whole enrollment index SEQUENTIALLY (~4,400 records) inside
// a function with Netlify's default 10s limit. Batched reads + the cap
// above bound the work; the page now also shows a persistent result.

// Sibling-function invocation (appointment + deal handoffs): the dialer
// calls cc-calendar-api / deals-api IN-PROCESS with a short-lived admin
// cookie it mints itself from GATE_SECRET — the same HMAC the gate
// mints, never sent over the network, 5-minute expiry. The dialer
// function already runs with full server trust; this reuses the real
// create paths (validation, double-booking guard) instead of a second
// copy of them. Overridable in tests.
let calendarHandlerOverride = null;
let dealsHandlerOverride = null;
function calendarHandler() {
  if (calendarHandlerOverride) return calendarHandlerOverride;
  return require('./cc-calendar-api').handler;
}
function dealsHandler() {
  if (dealsHandlerOverride) return dealsHandlerOverride;
  return require('./deals-api').handler;
}
function mintAdminCookie() {
  const secret = process.env.GATE_SECRET || process.env.DASHBOARD_PASSWORD;
  if (!secret) throw new Error('GATE_SECRET is not configured — cannot reach the calendar/deals APIs server-side.');
  const expiry = String(Math.floor(Date.now() / 1000) + 300);
  const sig = crypto.createHmac('sha256', secret).update(expiry).digest('hex');
  return 'lm_auth=' + expiry + '.' + sig;
}
async function invokeSibling(handler, body) {
  const event = {
    httpMethod: 'POST',
    headers: { cookie: mintAdminCookie() },
    body: JSON.stringify(body),
    queryStringParameters: {},
  };
  const res = await handler(event);
  let data = {};
  try { data = JSON.parse(res.body || '{}'); } catch (e) { data = {}; }
  return { status: res.statusCode, data };
}

const DISPOSITIONS = [
  'Hot Lead',
  'Appointment Set',
  'Not Interested',
  'Wrong Number',
  'DNC',
  'Callback Later',
  'No Answer',
  'Voicemail',
  'Machine',
];

// ---- injectable dependencies (tests) ----
const deps = {
  dialerStoreFactory: null,
  enrollStoreFactory: null,
  voiceLib: null,
};
function voiceLib() {
  return deps.voiceLib || voice;
}

function makeStore(name, factory, event) {
  if (factory) return factory();
  if (!blobs) throw new Error('The @netlify/blobs module is not installed.');
  try {
    if (typeof blobs.connectLambda === 'function' && event) blobs.connectLambda(event);
  } catch (e) { /* best-effort */ }
  return blobs.getStore(name);
}
function dialerStore(event) {
  return makeStore(DIALER_STORE, deps.dialerStoreFactory, event);
}
function enrollStore(event) {
  return makeStore(ENROLL_STORE, deps.enrollStoreFactory, event);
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

// ---- auth (same lm_auth HMAC as gate.ts / cc-enroll-api.js) ----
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

// ---- session model ----
function emptyStats() {
  return { dials: 0, connects: 0, machines: 0, noAnswers: 0, hotLeads: 0, appointments: 0, callbacks: 0 };
}
function newSession(fields) {
  return Object.assign(
    {
      id: 'sess-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7),
      status: 'idle', // idle | running | paused | connected | stopped | complete
      source: '',
      market: '',
      callerPool: 'market', // 'market' (shared pool) | 'irish' (her five dedicated Birmingham numbers)
      agentSipUri: '',
      leads: [],
      legs: {}, // callControlId -> leg record
      winnerCallControlId: null,
      agentCallControlId: null,
      connectedLeadKey: null,
      stats: emptyStats(),
      lastError: null,
      createdAt: Date.now(),
      startedAt: null,
      updatedAt: Date.now(),
      endedAt: null,
    },
    fields || {}
  );
}
async function loadSession(event) {
  const s = dialerStore(event);
  return readJson(s, SESSION_KEY);
}
async function saveSession(session, event) {
  session.updatedAt = Date.now();
  const s = dialerStore(event);
  await writeJson(s, SESSION_KEY, session);
  return session;
}
function findLead(session, leadKey) {
  return session.leads.find((l) => l.key === leadKey) || null;
}
// Seller legs still in flight (not ended). The agent leg never counts
// against the 3-line cap.
function activeSellerLegs(session) {
  return Object.values(session.legs).filter((l) => l.kind === 'seller' && l.state !== 'ended');
}
function sessionComplete(session) {
  return (
    !session.leads.some((l) => l.status === 'pending' || l.status === 'dialing') &&
    activeSellerLegs(session).length === 0 &&
    !session.winnerCallControlId
  );
}

// ---- list building ----
function leadFromEnrollment(rec) {
  return {
    key: rec.key,
    phone: rec.phone,
    name: rec.name || '',
    address1: rec.address1 || '',
    city: rec.city || '',
    market: rec.market || '',
    status: 'pending',
    disposition: null,
    autoDisposition: false,
    notes: '',
    attempts: 0,
    callControlId: null,
    lastCallAt: null,
    durationSecs: null,
  };
}
function lowerTags(tags) {
  return (Array.isArray(tags) ? tags : []).map((t) => String(t).trim().toLowerCase());
}
// Callable = has a phone, is not sealed (dnc tag / dnd), not bad-number.
// Mirrors the messaging side's guards — a sealed seller is never dialed.
// A manual call-channel DND (cc-dnd dndChannels.call) also blocks
// dialing even when the texting seal is off — HL parity: the Calls
// DND box stops calls, not texts.
function enrollmentCallable(rec) {
  if (!rec || !rec.phone) return false;
  if (rec.dnd === true) return false;
  if (rec.dndChannels && rec.dndChannels.call === true) return false;
  const lt = lowerTags(rec.tags);
  if (lt.includes('dnc') || lt.includes('bad-number')) return false;
  return true;
}
async function leadsFromEnrollments(market, event) {
  // Dec 6, 2026 — "Build the list" did nothing live: the old scan read
  // every enrollment record SEQUENTIALLY (~4,400) inside a 10s function.
  // Batched parallel reads + a 300-lead cap bound the work; the caller
  // gets scanned/total/capped so the page can say what happened.
  const es = enrollStore(event);
  const idx = (await readJson(es, 'index')) || { enrollments: {} };
  const entries = idx.enrollments || {};
  const keys = Object.keys(entries)
    .filter((k) => !market || entries[k].market === market)
    .sort();
  const rows = [];
  const tagHints = {};
  let scanned = 0;
  for (let i = 0; i < keys.length && rows.length < MAX_SESSION_LEADS; i += ENROLL_BATCH) {
    const batch = keys.slice(i, i + ENROLL_BATCH);
    const recs = await Promise.all(batch.map((k) => readJson(es, k)));
    for (let j = 0; j < batch.length; j++) {
      scanned += 1;
      const rec = recs[j];
      if (!enrollmentCallable(rec)) continue;
      const lead = leadFromEnrollment(rec);
      lead.tags = Array.isArray(rec.tags) ? rec.tags.map((t) => String(t)) : [];
      tagHints[lead.key] = lowerTags(rec.tags);
      rows.push(lead);
      if (rows.length >= MAX_SESSION_LEADS) break;
    }
  }
  return {
    rows,
    scanned,
    total: keys.length,
    capped: rows.length >= MAX_SESSION_LEADS && scanned < keys.length,
    tagHints,
  };
}
function leadsFromPaste(list, defaultMarket) {
  // Pass rows through VERBATIM — no silent dedupe, no silent junk
  // skip. screenRows names every drop with a reason (in-batch
  // duplicates as 'duplicate-in-list', bad numbers as
  // 'invalid-number'); a paste that silently lost rows is how the
  // "Build the list does nothing" complaint started. Kept rows are
  // shaped into leads by screenRows.
  const leads = [];
  for (const item of Array.isArray(list) ? list : []) {
    if (!item) continue;
    leads.push({
      name: String(item.name || ''),
      phone: item.phone != null ? String(item.phone) : '',
      address1: String(item.address1 || item.address || ''),
      city: String(item.city || ''),
      market: String(item.market || defaultMarket || ''),
    });
  }
  return leads;
}

// ---- the permanent called log: ONE CALL PER SELLER, EVER ----
// Troy, Dec 6, 2026 (twice on the call): "When she call a seller, if
// she call a seller we don't want her to recall that seller another
// time." / "We don't want her double calling people." Any disposition,
// any outcome, any list, any day — once dialed, the phone is burned
// for every future list build, and a re-upload can never bring it
// back. The log is the authority, checked on every list build AND
// every upload. Starting state is a clean slate (Irish has called
// nobody via the Command Center yet), and the log is never pruned.
async function loadCalledLog(event) {
  const s = dialerStore(event);
  const box = (await readJson(s, CALLED_LOG_KEY)) || { phones: {} };
  if (!box.phones || typeof box.phones !== 'object') box.phones = {};
  return box;
}
async function saveCalledLog(box, event) {
  const s = dialerStore(event);
  await writeJson(s, CALLED_LOG_KEY, box);
}
// recordCalled(lead, session, event, source, disposition?) — writes
// the phone into the permanent log. The first write stamps `at` (the
// dial moment); later writes only add the disposition, never move
// the timestamp — the dial moment is the fact that burns the number.
async function recordCalled(lead, session, event, source, disposition) {
  if (!lead || !lead.key) return null;
  const box = await loadCalledLog(event);
  const prev = box.phones[lead.key];
  box.phones[lead.key] = {
    phone: lead.phone,
    name: lead.name || (prev && prev.name) || '',
    address1: lead.address1 || (prev && prev.address1) || '',
    city: lead.city || (prev && prev.city) || '',
    market: lead.market || (session && session.market) || (prev && prev.market) || '',
    at: prev ? prev.at : Date.now(),
    sessionId: (session && session.id) || (prev && prev.sessionId) || null,
    source: source || (prev && prev.source) || 'dialer',
    disposition: disposition || (prev && prev.disposition) || null,
  };
  await saveCalledLog(box, event);
  return box.phones[lead.key];
}

// ---- screening: fresh leads only (Troy's locked rule, Dec 6, 2026) ----
// screenRows(rows, event, opts) -> {kept, dropped, counts, total}.
// Every row is checked, in this order, against: (1) a usable US phone,
// (2) duplicates inside this batch, (3) the permanent called log
// (already-called — one call per seller, ever), (4) a
// pre-foreclosure flag on the row itself, (5) the enrollment store —
// anyone being texted, any market — refined by the enrollment record
// into sealed-dnc / pre-foreclosure / already-texted.
// opts.excludeTexted (default true): false ONLY for Troy's
// 'enrollments' source, which IS the texted population by definition.
// opts.tagHints: {phoneKey: [tags]} to refine reasons without re-reads.
// opts.existingKeys: Set of phoneKeys already in the stored list
// (append mode) — a re-uploaded row is a duplicate, not a fresh lead.
const DROP_REASONS = {
  'invalid-number': 'No usable US phone number',
  'duplicate-in-list': 'Duplicate in this list',
  'already-called': 'Already called — one call per seller, ever',
  'already-texted': 'Already being texted (SMS enrolled)',
  'sealed-dnc': 'Sealed — DNC / do-not-call',
  'pre-foreclosure': 'Pre-foreclosure — calls never go to pre-foreclosures',
};
function rowFlags(row) {
  const raw = String((row && row.flags) || '');
  return raw.split(/[,;]+/).map((t) => t.trim().toLowerCase()).filter(Boolean);
}
async function screenRows(rows, event, opts) {
  const o = opts || {};
  const excludeTexted = o.excludeTexted !== false;
  const called = o.calledLog || (await loadCalledLog(event));
  const es = enrollStore(event);
  const idx = o.enrollIndex || (await readJson(es, 'index')) || { enrollments: {} };
  const enrolledKeys = new Set(Object.keys(idx.enrollments || {}));
  const tagHints = o.tagHints || {};
  const existingKeys = o.existingKeys || new Set();
  const seen = new Set();
  const kept = [];
  const dropped = [];
  const counts = {};
  const drop = (row, phone, reason, extra) => {
    const d = { phone: phone || '', name: (row && row.name) || '', reason };
    if (extra && typeof extra === 'object') Object.assign(d, extra);
    dropped.push(d);
    counts[reason] = (counts[reason] || 0) + 1;
  };
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || !row.phone) { drop(row, '', 'invalid-number'); continue; }
    let key;
    let phone;
    try {
      key = lib.phoneKey(row.phone);
      phone = lib.toE164(row.phone);
    } catch (e) {
      drop(row, String(row.phone || ''), 'invalid-number');
      continue;
    }
    // Already-called is checked FIRST — the called log is the
    // authority, so a row that is both called and a duplicate is
    // named as already-called, not merely a duplicate.
    if (called.phones && called.phones[key]) { drop(row, phone, 'already-called'); continue; }
    if (seen.has(key) || existingKeys.has(key)) { drop(row, phone, 'duplicate-in-list'); continue; }
    seen.add(key);
    const flags = rowFlags(row);
    if (flags.includes('pre-foreclosure') || flags.includes('preforeclosure')) { drop(row, phone, 'pre-foreclosure'); continue; }
    if (excludeTexted && enrolledKeys.has(key)) {
      // Refine the reason from the enrollment record — read only on
      // hits, so a 1,000-row upload costs reads only for the overlap.
      let tags = tagHints[key];
      let rec = null;
      if (!tags) {
        rec = await readJson(es, key);
        tags = rec ? lowerTags(rec.tags) : [];
      }
      const dnd = rec ? (rec.dnd === true || (rec.dndChannels && rec.dndChannels.call === true)) : false;
      if (dnd || tags.includes('dnc') || tags.includes('bad-number')) { drop(row, phone, 'sealed-dnc'); continue; }
      if (tags.includes('pre-foreclosure')) { drop(row, phone, 'pre-foreclosure'); continue; }
      // The drop names the market the seller is being texted in —
      // Irish's market is Birmingham (Alabama), so an Alabama enrollment
      // reads 'already-texted' with market 'alabama'. The check itself
      // is any-market (a seller texted anywhere must not be called),
      // and the record's market is what the report shows.
      drop(row, phone, 'already-texted', { market: rec ? (rec.market || '') : '' });
      continue;
    }
    kept.push({
      key,
      phone,
      name: String(row.name || ''),
      address1: String(row.address1 || row.address || ''),
      city: String(row.city || ''),
      market: String(row.market || o.defaultMarket || ''),
      flags: flags.join(';'),
      status: 'pending',
      disposition: null,
      autoDisposition: false,
      notes: '',
      attempts: 0,
      callControlId: null,
      lastCallAt: null,
      durationSecs: null,
    });
  }
  return { kept, dropped, counts, total: (Array.isArray(rows) ? rows.length : 0) };
}

// ---- Irish's stored list ('irish-list' key) ----
async function loadIrishList(event) {
  const s = dialerStore(event);
  return (await readJson(s, IRISH_LIST_KEY)) || null;
}
async function saveIrishListDoc(doc, event) {
  const s = dialerStore(event);
  await writeJson(s, IRISH_LIST_KEY, doc);
  return doc;
}

// ---- Irish's dedicated calling numbers ('irish-caller' key) ----
// Troy, Dec 9, 2026 (scope lock): FIVE brand-new Birmingham numbers,
// rotating as her caller ID — supplied by Troy when he says ready
// (explicit hold: buy nothing now). Until then the doc is absent and
// every dial path refuses with a clear message instead of falling
// back to the shared Alabama SMS pool or the HighLevel number.
async function loadIrishCaller(event) {
  const s = dialerStore(event);
  const doc = (await readJson(s, IRISH_CALLER_KEY)) || null;
  if (!doc || !Array.isArray(doc.numbers)) return null;
  return doc;
}
async function saveIrishCallerDoc(doc, event) {
  const s = dialerStore(event);
  await writeJson(s, IRISH_CALLER_KEY, doc);
  return doc;
}
// ---- Irish access on/off (Troy, Dec 9, 2026: "we can shut it down
// at any time") ----
// Team-only switch, default ON when no doc exists. OFF blocks her
// tier from building/starting a session (and cc-call-api blocks her
// manual dials); Troy's full login is never affected.
async function loadIrishAccess(event) {
  const s = dialerStore(event);
  const doc = (await readJson(s, IRISH_ACCESS_KEY)) || null;
  if (!doc || typeof doc.enabled !== 'boolean') return { enabled: true, updatedAt: null, updatedBy: null };
  return doc;
}
async function saveIrishAccessDoc(doc, event) {
  const s = dialerStore(event);
  await writeJson(s, IRISH_ACCESS_KEY, doc);
  return doc;
}
// irishPoolNumbers(event) -> her dedicated numbers (or [] when none
// assigned yet). Shared by the config/state/rotation views.
async function irishPoolNumbers(event) {
  const doc = await loadIrishCaller(event);
  return doc && Array.isArray(doc.numbers) ? doc.numbers : [];
}
function fmtNum(e164) {
  try {
    const d = lib.digitsOnly(e164);
    const t = d.length === 11 && d.charAt(0) === '1' ? d.slice(1) : d;
    return t.length === 10 ? '(' + t.slice(0, 3) + ') ' + t.slice(3, 6) + '-' + t.slice(6) : String(e164 || '');
  } catch (e) {
    return String(e164 || '');
  }
}
// validateIrishNumbers(input) -> {numbers, errors}. A number is
// acceptable only when it is a real US number, in a Birmingham
// (205/659) area code, NOT the HighLevel number, NOT any shared-pool
// or buyer-blast number, and not listed twice. Five at most.
function validateIrishNumbers(input) {
  const raw = Array.isArray(input) ? input : [];
  const errors = [];
  const numbers = [];
  if (!raw.length) errors.push('Give at least one number.');
  if (raw.length > IRISH_CALLER_MAX) errors.push('Irish gets five numbers at most — ' + raw.length + ' given.');
  const shared = new Set();
  for (const list of Object.values(lib.SENDER_POOLS || {})) for (const n of list || []) shared.add(n);
  for (const n of Object.values(lib.BUYER_BLAST_SENDERS || {})) if (n) shared.add(n);
  const neverPick = (rotation && Array.isArray(rotation.NEVER_PICK)) ? rotation.NEVER_PICK : [];
  for (const v of raw) {
    let n;
    try {
      n = lib.toE164(v);
    } catch (e) {
      errors.push('Not a valid US phone number: ' + v);
      continue;
    }
    if (neverPick.includes(n)) {
      errors.push(fmtNum(n) + ' is the old 317 number — Command Center calls never use it as caller ID.');
      continue;
    }
    if (shared.has(n)) {
      errors.push(fmtNum(n) + ' is a shared pool number — Irish needs her own dedicated numbers, never a shared pool number.');
      continue;
    }
    if (!IRISH_AREA_CODES.includes(lib.digitsOnly(n).slice(1, 4))) {
      errors.push(fmtNum(n) + ' is not a Birmingham (205/659) number — her five numbers are all Birmingham.');
      continue;
    }
    if (numbers.includes(n)) {
      errors.push(fmtNum(n) + ' is listed twice.');
      continue;
    }
    numbers.push(n);
  }
  return { numbers, errors };
}

// ---- the dial engine ----
// Dials pending leads until the 3-leg cap is reached. Only runs while
// the session is 'running' (never while paused/stopped, and never while
// a winner is connected — the agent is talking). FAIL CLOSED: if the
// voice lib throws (not configured, empty caller-ID pool, Telnyx
// rejection), the error lands on the session and dialing stops — no
// lead is ever marked dialed without a real call_control_id.
async function dialNextBatch(session, event) {
  const dialed = [];
  if (session.status !== 'running') return { dialed, reason: 'not-running' };
  if (session.winnerCallControlId) return { dialed, reason: 'winner-active' };
  const v = voiceLib();
  // Number rotation (Nov 28, 2026 — XLeads 3X Dialer parity): one
  // persisted rotation state per batch; each leg gets an explicit
  // `from` — persisted cursor, Best Choice area-code match, daily cap
  // with rest, sticky number per contact. A pick that never dials
  // (createCall throws) is not counted — recordDial runs only after
  // Telnyx returns a call_control_id.
  let rState = null;
  try {
    rState = await rotation.loadState(dialerStore(event));
  } catch (e) {
    rState = rotation.emptyState();
  }
  while (activeSellerLegs(session).length < MAX_CONCURRENT_LEGS) {
    const lead = session.leads.find((l) => l.status === 'pending');
    if (!lead) break;
    // Rotation pick. Troy's full login dials on the market's shared
    // pool. An Irish session dials ONLY on her five dedicated Birmingham
    // numbers ('irish-caller' key, rotation market 'irish') — never
    // the shared Alabama SMS pool, never the HighLevel number (filtered
    // at the pick). No numbers assigned yet = stop with a clear
    // error, never a silent fallback: the voice lib's legacy no-`from`
    // path must never run for her, or a shared-pool number would
    // show up as her caller ID by accident.
    let pick = null;
    let pool = null;
    let poolMarket = lead.market || session.market;
    if (session.callerPool === 'irish') {
      const doc = await loadIrishCaller(event);
      pool = doc && Array.isArray(doc.numbers) ? doc.numbers : [];
      poolMarket = 'irish';
      if (!pool.length) {
        session.lastError = 'No calling number assigned to Irish yet — Troy adds your numbers when ready. Dialing stopped.';
        await saveSession(session, event);
        return { dialed, error: session.lastError };
      }
    } else {
      // A market with no pool keeps the legacy path (no `from`): the
      // voice lib itself fails closed there, exactly as before
      // rotation existed, so an empty pool never changes behaviour.
      pool = lib.SENDER_POOLS[lead.market || session.market];
    }
    if (pool && pool.length) {
      try {
        pick = rotation.pickFrom(rState, {
          market: poolMarket,
          to: lead.phone,
          pool,
        });
      } catch (e) {
        session.lastError = String((e && e.message) || e);
        await saveSession(session, event);
        return { dialed, error: session.lastError };
      }
    }
    const callOpts = {
      to: lead.phone,
      market: lead.market || session.market || undefined,
      clientState: { sessionId: session.id, leadKey: lead.key, leg: 'seller' },
    };
    if (pick) callOpts.from = pick.from;
    let created;
    try {
      created = await v.createCall(callOpts);
    } catch (e) {
      session.lastError = String((e && e.message) || e);
      await saveSession(session, event);
      return { dialed, error: session.lastError };
    }
    if (!created || !created.callControlId) {
      session.lastError = 'Telnyx did not return a call_control_id — dialing stopped.';
      await saveSession(session, event);
      return { dialed, error: session.lastError };
    }
    if (pick) {
      rotation.recordDial(rState, pick.from);
      try {
        await rotation.saveState(dialerStore(event), rState);
      } catch (e) { /* rotation state is a guardrail, not the session — a lost count never blocks dialing */ }
    }
    lead.status = 'dialing';
    lead.attempts += 1;
    lead.callControlId = created.callControlId;
    lead.lastCallAt = Date.now();
    session.legs[created.callControlId] = {
      callControlId: created.callControlId,
      kind: 'seller',
      leadKey: lead.key,
      phone: lead.phone,
      from: created.from || '',
      state: 'initiated',
      amdResult: null,
      startedAt: Date.now(),
      answeredAt: null,
      endedAt: null,
    };
    session.stats.dials += 1;
    // ONE CALL PER SELLER, EVER — the dial moment burns the number, so
    // a seller can never be re-dialed from any later list, upload, or
    // session. A called-log write failure never blocks the live dial;
    // the disposition backstop still records it.
    try { await recordCalled(lead, session, event, 'dialer'); } catch (e) { console.error('[cc-dialer-api] called-log write failed:', String((e && e.message) || e)); }
    dialed.push(lead.key);
  }
  await saveSession(session, event);
  return { dialed };
}

// ---- enrollment side effects (DNC seal / hot-lead crossover) ----
// Mirrors cc-bot-hook.sealEnrollment exactly: `dnc` tag + dnd=true on
// the enrollment record; a stub record is written when the phone was
// never enrolled, so the seal survives.
async function sealEnrollmentForDnc(lead, event) {
  const es = enrollStore(event);
  let rec = await readJson(es, lead.key);
  if (!rec) {
    rec = {
      key: lead.key,
      phone: lead.phone,
      name: lead.name || '',
      market: lead.market || '',
      tags: [],
      stage: 'sealed',
      enrolledAt: null,
    };
  }
  const tags = Array.isArray(rec.tags) ? rec.tags.map((t) => String(t)) : [];
  if (!lowerTags(tags).includes('dnc')) tags.push('dnc');
  rec.tags = tags;
  rec.dnd = true;
  rec.sealedAt = Date.now();
  rec.sealReason = 'dialer-dnc';
  await writeJson(es, lead.key, rec);
  return rec;
}
async function tagEnrollmentHotLead(lead, event) {
  const es = enrollStore(event);
  const rec = await readJson(es, lead.key);
  if (!rec) return null;
  const tags = Array.isArray(rec.tags) ? rec.tags.map((t) => String(t)) : [];
  if (!lowerTags(tags).includes('hot lead')) tags.push('hot lead');
  rec.tags = tags;
  await writeJson(es, lead.key, rec);
  return rec;
}
// The crossover record — mirrors HL's `hot lead` tag creating an
// Acquisitions "New" deal. Lives in the cc-dialer store; a future
// pipeline writer consumes this key.
async function writeHotLeadRecord(session, lead, notes, event) {
  const s = dialerStore(event);
  const box = (await readJson(s, HOT_LEADS_KEY)) || { leads: [] };
  const record = {
    id: 'hot-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7),
    phone: lead.phone,
    key: lead.key,
    name: lead.name || '',
    address1: lead.address1 || '',
    city: lead.city || '',
    market: lead.market || session.market || '',
    notes: notes || lead.notes || '',
    source: 'dialer',
    sessionId: session.id,
    at: Date.now(),
  };
  box.leads.unshift(record);
  if (box.leads.length > MAX_HOT_LEADS) box.leads = box.leads.slice(0, MAX_HOT_LEADS);
  await writeJson(s, HOT_LEADS_KEY, box);
  return record;
}

// ---- handoffs to Troy: appointment + hot lead ----
// Bell helper — same cc-notifications shape the watchdog writes, so
// the bell badge reads it. dedupeMs 0: every appointment / hot lead
// is its own event (a second appointment for the same seller an hour
// later must still ring the bell).
async function bell(event, flag) {
  try { await alerts.flagNotification(event, flag, { dedupeMs: 0 }); } catch (e) { /* bell is best-effort; the record is the truth */ }
}
function fmtApptET(startISO) {
  try {
    return new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/New_York', weekday: 'short', month: 'short', day: 'numeric',
      hour: 'numeric', minute: '2-digit',
    }).format(new Date(startISO));
  } catch (e) { return String(startISO || ''); }
}
// createDialerAppointment(lead, extra, session, event) — the
// appointment half of 'Appointment Set'. The date/time Irish types
// are ET wall time (she and Troy are both ET); cc-slots converts to
// UTC. Goes through cc-calendar-api's REAL create action (validation
// + double-booking guard included), with skipHlSync: HighLevel is
// being cancelled — a dialer appointment is Command-Center-native and
// must never fail because a dead HL token answers. Fail-closed: any
// failure returns {ok:false} and the disposition is NOT filed, so the
// agreed time is never silently lost.
async function createDialerAppointment(lead, extra, session, event) {
  const date = String((extra && extra.appointmentDate) || '');
  const time = String((extra && extra.appointmentTime) || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return { ok: false, reason: 'Pick a date for the appointment.' };
  if (!/^\d{2}:\d{2}$/.test(time)) return { ok: false, reason: 'Pick a time for the appointment.' };
  const parts = date.split('-').map(Number);
  const tparts = time.split(':').map(Number);
  const startMs = slots.zonedTimeToUtc({ year: parts[0], month: parts[1], day: parts[2], hour: tparts[0], minute: tparts[1] });
  if (!Number.isFinite(startMs) || startMs <= Date.now() + 60 * 1000) {
    return { ok: false, reason: 'That time is in the past — pick a future time.' };
  }
  const startISO = new Date(startMs).toISOString();
  const address1 = String((extra && extra.address1) || lead.address1 || '');
  const city = String((extra && extra.city) || lead.city || '');
  const r = await invokeSibling(calendarHandler(), {
    action: 'create',
    name: lead.name || lead.phone,
    phone: lead.phone,
    startISO,
    minutes: 30,
    title: 'Seller call — ' + (lead.name || lead.phone),
    address1,
    city,
    state: String((extra && extra.state) || ''),
    postalCode: String((extra && extra.postalCode) || ''),
    source: 'dialer',
    skipHlSync: true,
  });
  if (r.status === 409) {
    return {
      ok: false,
      reason: 'slot_taken',
      message: (r.data && r.data.message) || 'That time is already booked.',
      alternatives: Array.isArray(r.data.alternatives) ? r.data.alternatives : [],
    };
  }
  if (r.status !== 200 || !r.data || !r.data.appointment) {
    return { ok: false, reason: (r.data && r.data.error) || ('Calendar refused the appointment (HTTP ' + r.status + ').') };
  }
  return { ok: true, appointment: r.data.appointment };
}
// createHotLeadDeal(lead, notes, event) — the visible-deal half of
// 'Hot Lead': a real Command Center deal via deals-api's create
// action, so it shows in Troy's Deal Rooms list (index.html
// drLoadDeals reads the admin list). No address -> no deal (a deal
// without a property is meaningless); the hot-lead record + tag still
// land and the bell says so.
async function createHotLeadDeal(lead, notes, event) {
  const address = [lead.address1, lead.city].filter(Boolean).join(', ').trim();
  if (!address) return { ok: false, reason: 'no-address' };
  const r = await invokeSibling(dealsHandler(), {
    action: 'create',
    address,
    arv: '',
    askingPrice: '',
    estRepairs: '',
    mao: '',
    compSummary: 'Hot lead from the Irish dialer' + (notes ? ' — ' + String(notes).slice(0, 500) : ''),
  });
  if (r.status !== 200 || !r.data || !r.data.id) {
    return { ok: false, reason: (r.data && r.data.error) || ('Deals refused the hot lead (HTTP ' + r.status + ').') };
  }
  return { ok: true, id: r.data.id, roomToken: r.data.roomToken };
}

// applyDisposition(session, leadKey, disposition, notes, event, extra)
// Shared by the API action (manual, agent-filed) — the webhook files
// its own auto-dispositions directly on the session. Handles the
// enrollment side effects for DNC + Hot Lead.
async function applyDisposition(session, leadKey, disposition, notes, event, extra) {
  if (!DISPOSITIONS.includes(disposition)) {
    return { ok: false, reason: 'unknown disposition: ' + disposition };
  }
  const lead = findLead(session, leadKey);
  if (!lead) return { ok: false, reason: 'lead not in session: ' + leadKey };
  // Dec 20, 2026 elite sweep B: idempotent re-file guard. A double
  // tap / retry after a manual disposition used to re-run every
  // side effect — duplicate calendar appointment, duplicate hot-lead
  // deal + bell, inflated stats. An auto-disposition (Machine /
  // Callback Later from the voice webhook) may still be overridden
  // by the agent's manual pick, exactly once.
  if (lead.disposition && !lead.autoDisposition) {
    return { ok: true, alreadyFiled: true, lead };
  }
  // 'Appointment Set' is fail-closed: the calendar event must exist
  // BEFORE the disposition is filed — otherwise the agreed time is
  // lost and the lead is done. A failure leaves the lead
  // awaiting-disposition so the agent can pick another time.
  let appt = null;
  if (disposition === 'Appointment Set') {
    appt = await createDialerAppointment(lead, extra, session, event);
    if (!appt.ok) {
      return { ok: false, reason: appt.reason, message: appt.message, alternatives: appt.alternatives };
    }
  }
  lead.disposition = disposition;
  lead.autoDisposition = false;
  if (notes != null) lead.notes = String(notes);
  lead.status = 'done';
  if (session.connectedLeadKey === leadKey) session.connectedLeadKey = null;
  if (disposition === 'DNC') await sealEnrollmentForDnc(lead, event);
  let deal = null;
  if (disposition === 'Hot Lead') {
    session.stats.hotLeads += 1;
    await tagEnrollmentHotLead(lead, event);
    await writeHotLeadRecord(session, lead, notes, event);
    // The deal is best-effort on top of the record: a failed deal
    // must never un-file a real hot lead — the bell carries the
    // failure instead, and the record is still there to retry from.
    try {
      deal = await createHotLeadDeal(lead, notes, event);
    } catch (e) {
      deal = { ok: false, reason: String((e && e.message) || e) };
    }
    await bell(event, {
      type: 'dialer-hot-lead',
      key: lead.key,
      phone: lead.phone,
      name: lead.name || '',
      market: lead.market || session.market || '',
      preview: 'Hot lead (Irish dialer): ' + (lead.name || lead.phone) + (lead.address1 ? ' — ' + lead.address1 : '') + (deal.ok ? '' : ' (deal room could not be created: ' + (deal.reason || 'no address') + ')'),
      dealId: deal.ok ? deal.id : null,
      roomToken: deal.ok ? deal.roomToken : null,
    });
  }
  if (disposition === 'Appointment Set') {
    lead.appointment = {
      id: appt.appointment.id,
      startISO: appt.appointment.startISO,
      endISO: appt.appointment.endISO,
    };
    session.stats.appointments += 1;
    await bell(event, {
      type: 'dialer-appointment',
      key: lead.key,
      phone: lead.phone,
      name: lead.name || '',
      market: lead.market || session.market || '',
      preview: 'Appointment set: ' + (lead.name || lead.phone) + ' — ' + fmtApptET(appt.appointment.startISO),
      appointmentId: appt.appointment.id,
      startISO: appt.appointment.startISO,
      address: lead.address1 || '',
    });
  }
  if (disposition === 'Callback Later') session.stats.callbacks += 1;
  // Backstop: the dial moment already logged this phone; a
  // disposition filed any other way still burns it.
  try { await recordCalled(lead, session, event, 'dialer', disposition); } catch (e) { /* never blocks filing */ }
  await saveSession(session, event);
  return {
    ok: true,
    lead,
    appointment: appt ? appt.appointment : undefined,
    deal: deal ? (deal.ok ? { id: deal.id, roomToken: deal.roomToken } : { error: deal.reason }) : undefined,
  };
}

// ---- recordings ----
async function listRecordings(event) {
  const s = dialerStore(event);
  const box = (await readJson(s, RECORDINGS_KEY)) || { recordings: [] };
  return Array.isArray(box.recordings) ? box.recordings : [];
}
async function addRecording(rec, event) {
  const s = dialerStore(event);
  const box = (await readJson(s, RECORDINGS_KEY)) || { recordings: [] };
  if (!Array.isArray(box.recordings)) box.recordings = [];
  if (box.recordings.some((r) => r.id === rec.id)) return { added: false, duplicate: true };
  box.recordings.unshift(rec);
  if (box.recordings.length > MAX_RECORDINGS) box.recordings = box.recordings.slice(0, MAX_RECORDINGS);
  await writeJson(s, RECORDINGS_KEY, box);
  return { added: true };
}

// ---- state view for the page ----
function publicSession(session) {
  if (!session) return null;
  const counts = { pending: 0, dialing: 0, connected: 0, done: 0 };
  for (const l of session.leads) {
    if (l.status === 'pending') counts.pending += 1;
    else if (l.status === 'dialing' || l.status === 'answered') counts.dialing += 1;
    else if (l.status === 'connected' || l.status === 'awaiting-disposition') counts.connected += 1;
    else if (l.status === 'done') counts.done += 1;
  }
  const activeLegs = Object.values(session.legs)
    .filter((l) => l.state !== 'ended')
    .map((l) => ({
      callControlId: l.callControlId,
      kind: l.kind,
      leadKey: l.leadKey || null,
      phone: l.phone,
      from: l.from || null, // caller ID this leg dialed out on (rotation pick)
      state: l.state,
      amdResult: l.amdResult || null,
      startedAt: l.startedAt,
      answeredAt: l.answeredAt || null,
    }));
  const connectedLead = session.connectedLeadKey ? findLead(session, session.connectedLeadKey) : null;
  return {
    id: session.id,
    status: session.status,
    source: session.source,
    market: session.market,
    counts,
    totalLeads: session.leads.length,
    stats: session.stats,
    build: session.build || null,
    lastError: session.lastError || null,
    activeLegs,
    connectedLead: connectedLead
      ? {
          key: connectedLead.key,
          phone: connectedLead.phone,
          name: connectedLead.name,
          address1: connectedLead.address1,
          city: connectedLead.city,
          market: connectedLead.market,
          attempts: connectedLead.attempts,
          appointment: connectedLead.appointment || null,
        }
      : null,
    queue: session.leads.slice(0, 60).map((l) => ({
      key: l.key,
      phone: l.phone,
      name: l.name,
      address1: l.address1,
      city: l.city,
      market: l.market,
      status: l.status,
      disposition: l.disposition,
      appointment: l.appointment || null,
      attempts: l.attempts,
    })),
    createdAt: session.createdAt,
    startedAt: session.startedAt,
    endedAt: session.endedAt,
  };
}

// ---- HTTP handler ----
exports.handler = async (event) => {
  try {
    if (event.httpMethod === 'OPTIONS') return json(200, {});
    // Full login OR Irish's calling-only login (cc-auth) — the dialer
    // API is one of the two functions her tier may reach.
    if (!isAdmin(event) && !ccAuth.isIrish(event)) return unauth();

    const params = event.queryStringParameters || {};
    let body = null;
    if (event.body) {
      try {
        body = JSON.parse(event.body);
      } catch (e) {
        return bad('Bad JSON body.');
      }
    }
    const action = params.action || (body && body.action) || (event.httpMethod === 'GET' ? 'state' : '');

    if (action === 'config') {
      const cfg = voice.voiceConfig();
      const irishDoc = await loadIrishCaller(event);
      const irishNumbers = irishDoc && Array.isArray(irishDoc.numbers) ? irishDoc.numbers : [];
      // Dec 9, 2026 Irish audit: her tier gets no market list, no
      // shared-pool readiness, no server env names — Birmingham only.
      const cfgTier = ccAuth.authTier(event);
      return ok({
        configured: cfg.configured,
        missing: cfgTier === 'irish' ? [] : cfg.missing,
        markets: cfgTier === 'irish' ? [IRISH_MARKET] : Object.keys(lib.SENDER_POOLS),
        poolsReady: cfgTier === 'irish'
          ? { irish: irishNumbers.length > 0 }
          : Object.fromEntries(
            Object.entries(lib.SENDER_POOLS).map(([m, pool]) => [m, Array.isArray(pool) && pool.length > 0])
          ),
        // The page hides the 'Enrolled sellers' source for the Irish
        // tier — enrollments are Troy's full login only.
        tier: ccAuth.authTier(event),
        // Her dedicated rotating caller IDs (five Birmingham numbers, set
        // by Troy when he says ready). Empty until then — the page
        // shows the empty state and Start stays off for her tier.
        irishPool: { count: irishNumbers.length, numbers: irishNumbers },
        irishReady: irishNumbers.length > 0,
        irishAccess: await loadIrishAccess(event),
      });
    }

    if (action === 'state') {
      const tier = ccAuth.authTier(event);
      let session = await loadSession(event);
      // Dec 9, 2026 Irish audit: the session store is shared, so a
      // session Troy built (enrolled sellers / market pool) must never
      // render in her view — she sees only her own callerPool session.
      // Recordings carry no agent field, so hers is empty (same rule
      // as cc-call-api recents).
      if (tier === 'irish' && session && session.callerPool !== 'irish') session = null;
      const recordings = tier === 'irish' ? [] : await listRecordings(event);
      let rotationView = null;
      try {
        const rState = await rotation.loadState(dialerStore(event));
        // Her tier sees ONLY her five numbers in the rotation panel
        // — never the shared market pools.
        const pools = tier === 'irish' ? { irish: await irishPoolNumbers(event) } : lib.SENDER_POOLS;
        rotationView = rotation.summarize(rState, pools);
        if (tier === 'irish' && rotationView) {
          rotationView.excluded = [];
          rotationView.stickyCount = (rotationView.markets || []).reduce(
            (n, m) => n + (m.numbers || []).reduce((k, x) => k + (x.stickyFor || 0), 0), 0);
        }
      } catch (e) { /* rotation panel degrades to empty, never blocks state */ }
      return ok({ session: publicSession(session), recordings: recordings.slice(0, 50), rotation: rotationView });
    }

    if (action === 'rotation-state') {
      const tier = ccAuth.authTier(event);
      const rState = await rotation.loadState(dialerStore(event));
      const pools = tier === 'irish' ? { irish: await irishPoolNumbers(event) } : lib.SENDER_POOLS;
      const rotationView = rotation.summarize(rState, pools);
      if (tier === 'irish') {
        rotationView.excluded = [];
        rotationView.stickyCount = (rotationView.markets || []).reduce(
          (n, m) => n + (m.numbers || []).reduce((k, x) => k + (x.stickyFor || 0), 0), 0);
      }
      return ok({ rotation: rotationView });
    }

    if (action === 'rotation-config') {
      // Rotation settings (daily cap, excluded list) are Troy's full
      // login only — the calling login never edits them.
      if (ccAuth.authTier(event) !== 'full') return json(403, { error: 'Only the full dashboard login changes rotation settings.' });
      const rState = await rotation.loadState(dialerStore(event));
      const r = rotation.setConfig(rState, body || {});
      if (r.errors.length) return bad(r.errors.join(' '));
      await rotation.saveState(dialerStore(event), rState);
      return ok({ rotation: rotation.summarize(rState, lib.SENDER_POOLS) });
    }

    if (action === 'recordings') {
      // No agent field on recordings — Irish tier gets none.
      if (ccAuth.authTier(event) === 'irish') return ok({ recordings: [] });
      const recordings = await listRecordings(event);
      return ok({ recordings });
    }

    // ---- Irish's stored list: save / read ----
    if (action === 'save-irish-list') {
      const tier = ccAuth.authTier(event);
      // Dec 9, 2026 (Troy): leads are uploaded from our end only —
      // the Irish tier never uploads/pastes her own list.
      if (tier !== 'full') return json(403, { error: 'Leads are uploaded by the team — the calling login only dials the loaded list.' });
      const mode = body && body.mode === 'append' ? 'append' : 'replace';
      const raw = Array.isArray(body && body.leads) ? body.leads : [];
      if (!raw.length) return bad('No rows to save — paste a list or upload a CSV first.');
      const prev = mode === 'append' ? await loadIrishList(event) : null;
      const existingKeys = new Set((prev && Array.isArray(prev.rows) ? prev.rows : []).map((r) => r.key).filter(Boolean));
      const screen = await screenRows(raw, event, { defaultMarket: IRISH_MARKET, excludeTexted: true, existingKeys });
      const rows = mode === 'append'
        ? (prev && Array.isArray(prev.rows) ? prev.rows : []).concat(screen.kept)
        : screen.kept;
      const doc = {
        name: "Irish's list",
        market: IRISH_MARKET,
        rows,
        updatedAt: Date.now(),
        updatedBy: tier || 'unknown',
        lastScreen: { total: screen.total, kept: screen.kept.length, dropped: screen.dropped, counts: screen.counts },
      };
      await saveIrishListDoc(doc, event);
      return ok({ list: { name: doc.name, count: rows.length, updatedAt: doc.updatedAt, updatedBy: doc.updatedBy }, screen: doc.lastScreen });
    }

    if (action === 'irish-list') {
      const doc = await loadIrishList(event);
      if (!doc) return ok({ list: null });
      return ok({
        list: {
          name: doc.name,
          count: Array.isArray(doc.rows) ? doc.rows.length : 0,
          updatedAt: doc.updatedAt || null,
          updatedBy: doc.updatedBy || null,
          lastScreen: doc.lastScreen || null,
          rows: (doc.rows || []).slice(0, 100),
        },
      });
    }

    // ---- Irish's dedicated calling numbers: read / set ----
    if (action === 'irish-caller') {
      const doc = await loadIrishCaller(event);
      if (!doc) return ok({ caller: null });
      return ok({
        caller: {
          numbers: doc.numbers,
          count: doc.numbers.length,
          updatedAt: doc.updatedAt || null,
          updatedBy: doc.updatedBy || null,
        },
      });
    }

    if (action === 'save-irish-numbers') {
      // Troy's full login only — the calling login never sets its own
      // caller IDs, and the numbers are never bought or pulled here:
      // Troy supplies five brand-new Birmingham numbers when he says ready.
      if (ccAuth.authTier(event) !== 'full') {
        return json(403, { error: 'Only the full dashboard login sets Irish\u2019s calling numbers.' });
      }
      const v = validateIrishNumbers(body && body.numbers);
      if (v.errors.length) return bad(v.errors.join(' '));
      const doc = { numbers: v.numbers, updatedAt: Date.now(), updatedBy: 'full' };
      await saveIrishCallerDoc(doc, event);
      return ok({ caller: { numbers: doc.numbers, count: doc.numbers.length, updatedAt: doc.updatedAt, updatedBy: doc.updatedBy } });
    }

    // ---- Irish access on/off: read / set (set = full login only) ----
    if (action === 'irish-access') {
      return ok({ access: await loadIrishAccess(event) });
    }
    if (action === 'set-irish-access') {
      if (ccAuth.authTier(event) !== 'full') {
        return json(403, { error: 'Only the full dashboard login switches Irish access on or off.' });
      }
      if (!body || typeof body.enabled !== 'boolean') return bad('enabled must be true or false.');
      const doc = { enabled: body.enabled, updatedAt: Date.now(), updatedBy: 'full' };
      await saveIrishAccessDoc(doc, event);
      return ok({ access: doc });
    }

    // ---- manual dials burn the number too ----
    if (action === 'log-called') {
      const phoneRaw = body && body.phone ? String(body.phone) : '';
      let key;
      let phone;
      try {
        key = lib.phoneKey(phoneRaw);
        phone = lib.toE164(phoneRaw);
      } catch (e) {
        return bad('No usable US phone number.');
      }
      const entry = await recordCalled(
        { key, phone, name: String((body && body.name) || ''), address1: '', city: '', market: String((body && body.market) || '') },
        null,
        event,
        (body && body.source) || 'manual'
      );
      return ok({ ok: true, called: entry });
    }

    if (action === 'create-session') {
      const tier = ccAuth.authTier(event);
      if (tier === 'irish' && !(await loadIrishAccess(event)).enabled) {
        return json(403, { error: 'Dialing is switched off right now — Troy will turn it back on when ready.' });
      }
      const existing = await loadSession(event);
      if (existing && (existing.status === 'running' || existing.status === 'connected')) {
        return bad('A dialer session is already running — stop it before creating a new one.');
      }
      const source = body && body.source ? String(body.source) : 'enrollments';
      if (!['enrollments', 'paste', 'irish'].includes(source)) return bad('Unknown list source: ' + source);
      // Enrollments are Troy's full login only — the Irish tier builds
      // from her stored list or a paste, never from the SMS population.
      if (tier === 'irish' && source === 'enrollments') {
        return bad('Enrolled sellers are not part of the calling login — build from Irish\u2019s list instead.');
      }
      // Dec 9, 2026 (Troy): no paste for the Irish tier either —
      // leads come from our end; she builds from her loaded list.
      if (tier === 'irish' && source === 'paste') {
        return json(403, { error: 'Leads are uploaded by the team — build from Irish\u2019s list instead.' });
      }
      const market = body && body.market ? String(body.market).toLowerCase() : '';
      let screen;
      let scanned = null;
      let capped = false;
      let leads;
      if (source === 'paste') {
        const raw = leadsFromPaste(body && body.leads, market);
        // Irish tier: the paste is screened against her stored list
        // too, so a re-pasted row is named as a duplicate in the
        // drop report instead of silently riding along.
        let prevForIrish = null;
        let existingKeys = null;
        if (tier === 'irish') {
          prevForIrish = await loadIrishList(event);
          existingKeys = new Set((prevForIrish && Array.isArray(prevForIrish.rows) ? prevForIrish.rows : []).map((r) => r.key).filter(Boolean));
        }
        screen = await screenRows(raw, event, { defaultMarket: tier === 'irish' ? IRISH_MARKET : market, excludeTexted: true, existingKeys });
        leads = screen.kept;
        // Irish tier: a paste tops up her stored list, so she never
        // re-pastes the same rows — the session then builds from the
        // stored list, re-screened (the called log may have grown).
        // The drop report merges both screens, so a row dropped from
        // this paste is still named even though it never reached the
        // stored list.
        if (tier === 'irish' && screen.kept.length) {
          const prevRows = prevForIrish && Array.isArray(prevForIrish.rows) ? prevForIrish.rows : [];
          const prevKeys = new Set(prevRows.map((r) => r.key).filter(Boolean));
          const fresh = screen.kept.filter((l) => !prevKeys.has(l.key));
          if (fresh.length) {
            await saveIrishListDoc({
              name: "Irish's list",
              market: IRISH_MARKET,
              rows: prevRows.concat(fresh),
              updatedAt: Date.now(),
              updatedBy: tier,
              lastScreen: { total: screen.total, kept: screen.kept.length, dropped: screen.dropped, counts: screen.counts },
            }, event);
          }
          const doc = await loadIrishList(event);
          const rescreen = await screenRows(doc.rows || [], event, { defaultMarket: tier === 'irish' ? IRISH_MARKET : market, excludeTexted: true });
          const seenDrop = new Set(screen.dropped.map((d) => d.phone + '|' + d.reason));
          const extraDropped = rescreen.dropped.filter((d) => !seenDrop.has(d.phone + '|' + d.reason));
          const mergedCounts = Object.assign({}, screen.counts);
          for (const d of extraDropped) mergedCounts[d.reason] = (mergedCounts[d.reason] || 0) + 1;
          screen = { kept: rescreen.kept, dropped: screen.dropped.concat(extraDropped), counts: mergedCounts, total: screen.total };
          leads = rescreen.kept;
        }
      } else if (source === 'irish') {
        const doc = await loadIrishList(event);
        if (!doc || !Array.isArray(doc.rows) || !doc.rows.length) {
          return bad('No list saved for Irish yet — upload one first.');
        }
        // Re-screened at build: the called log and the enrollment
        // store may have changed since the upload, and a re-upload
        // can never bring a called/texted seller back.
        screen = await screenRows(doc.rows, event, { defaultMarket: IRISH_MARKET, excludeTexted: true });
        leads = screen.kept;
      } else {
        const found = await leadsFromEnrollments(market || null, event);
        scanned = found.scanned;
        capped = found.capped;
        // Enrollments ARE the texted population, so the already-texted
        // screen does not apply here — but the called log and the
        // pre-foreclosure screen do (one call per seller, ever; calls
        // never go to pre-foreclosures).
        screen = await screenRows(found.rows, event, { excludeTexted: false, tagHints: found.tagHints });
        leads = screen.kept;
      }
      if (!leads.length) {
        const why = screen.dropped.length
          ? ' Dropped ' + screen.dropped.length + ': ' + Object.entries(screen.counts).map(([r, n]) => n + ' ' + (DROP_REASONS[r] || r)).join(', ') + '.'
          : '';
        return bad(
          source === 'paste'
            ? 'No callable sellers in the pasted list after screening.' + why
            : source === 'irish'
              ? 'No callable sellers left in Irish\u2019s list after screening.' + why
              : 'No callable enrollments found' + (market ? ' for market "' + market + '"' : '') + '.' + why
        );
      }
      const build = {
        queued: leads.length,
        total: screen.total,
        dropped: screen.dropped,
        counts: screen.counts,
        scanned,
        capped,
        at: Date.now(),
      };
      // callerPool stamps which caller-ID pool this session dials on:
      // 'irish' for any session the calling login builds (her stored
      // list or a paste) — her five dedicated Birmingham numbers only;
      // 'market' for Troy's full login — the shared market pool.
      // An Irish session's market is always Alabama (Birmingham).
      const sessionMarket = (source === 'irish' || tier === 'irish') ? IRISH_MARKET : market;
      const session = newSession({ source, market: sessionMarket, callerPool: tier === 'irish' ? 'irish' : 'market', leads, build });
      await saveSession(session, event);
      return ok({ session: publicSession(session), build });
    }

    if (action === 'start') {
      // FAIL CLOSED before anything is marked running.
      const cfg = voice.voiceConfig();
      if (!cfg.configured) {
        return json(503, {
          error: 'Telnyx voice is not configured — missing env: ' + cfg.missing.join(', ') + '.',
          configured: false,
          missing: cfg.missing,
        });
      }
      const session = await loadSession(event);
      if (!session) return bad('No session — create one first.');
      if (ccAuth.authTier(event) === 'irish' && session.callerPool !== 'irish') {
        return json(403, { error: 'Calling access only — that session is not part of the calling login.' });
      }
      if (ccAuth.authTier(event) === 'irish' && !(await loadIrishAccess(event)).enabled) {
        return json(403, { error: 'Dialing is switched off right now — Troy will turn it back on when ready.' });
      }
      // Nov 28: never dial the wrong list. The page sends the id of
      // the session it built; if the stored session is a different
      // one (a stale save overwrote the new list — seen live twice
      // Nov 28, Start resumed the 48-seller enrolled session instead
      // of the 1-seller paste list), refuse loudly instead of
      // silently dialing the wrong sellers.
      if (body && body.sessionId && session.id !== body.sessionId) {
        return bad('The session changed since this list was built — rebuild the list before dialing.');
      }
      if (session.status === 'running' || session.status === 'connected') {
        return ok({ session: publicSession(session), already: true });
      }
      if (body && body.agentSipUri) session.agentSipUri = String(body.agentSipUri);
      if (!session.agentSipUri) {
        return bad('Agent audio is not connected yet — connect audio first so answered calls have somewhere to bridge.');
      }
      // Irish session, no numbers assigned yet: refuse BEFORE the
      // session flips to running — dialNextBatch would stop on the
      // first leg anyway, but a session stuck 'running' with zero
      // dials is a worse state than a clear refusal here.
      if (session.callerPool === 'irish') {
        const callerDoc = await loadIrishCaller(event);
        if (!callerDoc || !callerDoc.numbers.length) {
          return bad('No calling number assigned to Irish yet — Troy adds your numbers when ready. Nothing dials until then.');
        }
      }
      session.status = 'running';
      session.startedAt = session.startedAt || Date.now();
      session.endedAt = null;
      session.lastError = null;
      await saveSession(session, event);
      const r = await dialNextBatch(session, event);
      const fresh = await loadSession(event);
      return ok({ session: publicSession(fresh), dialed: r.dialed, error: r.error || null });
    }

    if (action === 'pause') {
      const session = await loadSession(event);
      if (!session) return bad('No session.');
      if (ccAuth.authTier(event) === 'irish' && session.callerPool !== 'irish') return json(403, { error: 'Calling access only — that session is not part of the calling login.' });
      if (session.status === 'running') session.status = 'paused';
      await saveSession(session, event);
      return ok({ session: publicSession(session) });
    }

    if (action === 'stop') {
      const session = await loadSession(event);
      if (!session) return bad('No session.');
      if (ccAuth.authTier(event) === 'irish' && session.callerPool !== 'irish') return json(403, { error: 'Calling access only — that session is not part of the calling login.' });
      // Hang up every live leg — seller legs AND the agent leg — and
      // say so when a hangup fails. A failed hangup used to be
      // swallowed and the leg marked 'ended' anyway, so a seller's
      // phone could keep ringing with the record claiming it was dead
      // (Nov 28: a ringing leg survived two Stops and page reloads).
      // A leg whose hangup fails stays live in the record (and its
      // lead stays 'dialing', so it can't be re-dialed while the
      // first leg still rings) — a second Stop retries it. A
      // 404/not-found from Telnyx means the leg is already gone, so
      // that one is marked ended. Telnyx's terminal-state error —
      // "This call is no longer active and can't receive commands" —
      // means the same thing (the call is already dead at Telnyx, so
      // there is nothing left to hang up); Nov 28 live test showed a
      // leg stuck 'Dialing' forever because only 404 counted as gone.
      const v = voiceLib();
      const alreadyGone = (e) => /404|not[\s-]?found|no longer active|receive commands/i.test(String((e && e.message) || e));
      const hangupFailures = [];
      const failedLeadKeys = new Set();
      const hangupLeg = async (callControlId, label, leadKey) => {
        try {
          await v.hangup(callControlId);
          return true;
        } catch (e) {
          if (alreadyGone(e)) return true;
          hangupFailures.push(label + ': ' + String((e && e.message) || e));
          if (leadKey) failedLeadKeys.add(leadKey);
          return false;
        }
      };
      for (const leg of Object.values(session.legs)) {
        if (leg.state === 'ended') continue;
        const hungUp = await hangupLeg(leg.callControlId, leg.phone || leg.callControlId, leg.leadKey);
        if (hungUp) {
          leg.state = 'ended';
          leg.endedAt = Date.now();
        }
      }
      // The agent leg usually rides in session.legs already (summonAgent
      // records it there); hang it up here only when it has no map entry.
      const legIds = new Set(Object.values(session.legs).map((l) => l.callControlId));
      if (session.agentCallControlId && !legIds.has(session.agentCallControlId)) {
        const hungUp = await hangupLeg(session.agentCallControlId, 'agent leg', null);
        if (hungUp) session.agentCallControlId = null;
      } else if (session.agentCallControlId && legIds.has(session.agentCallControlId)) {
        const agentLeg = session.legs[session.agentCallControlId];
        if (agentLeg && agentLeg.state === 'ended') session.agentCallControlId = null;
      }
      for (const lead of session.leads) {
        if (failedLeadKeys.has(lead.key)) continue; // still ringing — do not re-dial
        if (lead.status === 'dialing' || lead.status === 'answered') lead.status = 'pending';
        if (lead.status === 'connected' || lead.status === 'awaiting-disposition') lead.status = 'done';
      }
      session.winnerCallControlId = null;
      session.connectedLeadKey = null;
      session.status = 'stopped';
      session.endedAt = Date.now();
      if (hangupFailures.length) {
        session.lastError = 'stop-hangup-failed: ' + hangupFailures.join(' | ');
      } else if (session.lastError && session.lastError.indexOf('stop-hangup-failed:') === 0) {
        session.lastError = null; // a later Stop cleared the earlier failure
      }
      await saveSession(session, event);
      return ok({ session: publicSession(session) });
    }

    if (action === 'disposition') {
      const session = await loadSession(event);
      if (!session) return bad('No session.');
      if (ccAuth.authTier(event) === 'irish' && session.callerPool !== 'irish') return json(403, { error: 'Calling access only — that session is not part of the calling login.' });
      const leadKey = body && body.leadKey;
      const disposition = body && body.disposition;
      if (!leadKey || !disposition) return bad('leadKey and disposition are required.');
      const extra = {
        appointmentDate: body && body.appointmentDate,
        appointmentTime: body && body.appointmentTime,
        address1: body && body.address1,
        city: body && body.city,
        state: body && body.state,
        postalCode: body && body.postalCode,
      };
      const r = await applyDisposition(session, leadKey, String(disposition), body.notes, event, extra);
      if (!r.ok) {
        // 'Appointment Set' fails closed (no calendar event, no
        // disposition filed) — the page must show the reason and, for
        // a taken slot, the alternatives. The lead stays
        // awaiting-disposition so the agent can pick another time.
        if (r.reason === 'slot_taken') {
          return json(409, { error: r.message || 'That time is already booked.', alternatives: r.alternatives || [] });
        }
        return bad(r.reason || 'Could not file the disposition.');
      }
      // If that was the connected call, the agent is free — resume.
      let dial = null;
      const fresh = await loadSession(event);
      if (fresh && fresh.status === 'connected') {
        fresh.status = 'running';
        await saveSession(fresh, event);
        dial = await dialNextBatch(fresh, event);
      }
      const after = await loadSession(event);
      if (after && after.status === 'running' && sessionComplete(after)) {
        after.status = 'complete';
        after.endedAt = Date.now();
        await saveSession(after, event);
      }
      const finalSession = await loadSession(event);
      return ok({
        session: publicSession(finalSession),
        dialed: dial ? dial.dialed : [],
        appointment: r.appointment || null,
        deal: r.deal || null,
      });
    }

    return bad('Unknown action.');
  } catch (e) {
    return json(503, { error: 'Dialer storage is not ready yet', detail: String((e && e.message) || e) });
  }
};

Object.assign(module.exports, {
  DISPOSITIONS,
  MAX_CONCURRENT_LEGS,
  DIALER_STORE,
  ENROLL_STORE,
  SESSION_KEY,
  RECORDINGS_KEY,
  HOT_LEADS_KEY,
});

// Engine surface shared with telnyx-voice-webhook.js (same cross-require
// pattern as telnyx-webhook -> cc-bot-hook).
module.exports._engine = {
  irishPoolNumbers,
  loadSession,
  saveSession,
  dialNextBatch,
  findLead,
  activeSellerLegs,
  sessionComplete,
  listRecordings,
  addRecording,
  dialerStore,
  enrollStore,
  readJson,
  writeJson,
  recordCalled,
  loadCalledLog,
};

// Test hooks (not part of the deployed surface).
module.exports._test = {
  setStores(stores) {
    deps.dialerStoreFactory = stores && stores.dialer ? () => stores.dialer : null;
    deps.enrollStoreFactory = stores && stores.enrollments ? () => stores.enrollments : null;
  },
  setVoiceLib(v) {
    deps.voiceLib = v || null;
  },
  reset() {
    deps.dialerStoreFactory = null;
    deps.enrollStoreFactory = null;
    deps.voiceLib = null;
    calendarHandlerOverride = null;
    dealsHandlerOverride = null;
  },
  setCalendarHandler(fn) {
    calendarHandlerOverride = typeof fn === 'function' ? fn : null;
  },
  setDealsHandler(fn) {
    dealsHandlerOverride = typeof fn === 'function' ? fn : null;
  },
  leadsFromPaste,
  leadsFromEnrollments,
  enrollmentCallable,
  publicSession,
  newSession,
  screenRows,
  loadCalledLog,
  recordCalled,
  loadIrishList,
  saveIrishListDoc,
  loadIrishCaller,
  saveIrishCallerDoc,
  irishPoolNumbers,
  validateIrishNumbers,
  applyDisposition,
  createDialerAppointment,
  createHotLeadDeal,
  DROP_REASONS,
  MAX_SESSION_LEADS,
  CALLED_LOG_KEY,
  IRISH_LIST_KEY,
  IRISH_CALLER_KEY,
  IRISH_MARKET,
  IRISH_AREA_CODES,
};
