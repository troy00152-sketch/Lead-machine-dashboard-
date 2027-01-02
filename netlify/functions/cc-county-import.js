// netlify/functions/cc-county-import.js
// F-1 — County-pull import → Command Center lead store (Nov 30, 2026).
//
// Troy, Nov 30: everything runs through the Command Center from here
// onward; HighLevel is retired as a send/import path. The weekly county
// pull (cron `weekly-county-list-pull`, Mon 08:46 AM) and the daily
// code-violation deltas used to import contacts into HighLevel via the
// ghl CLI (Nov 30: 68 contacts, CRM 28,383 → 28,451). This function is
// the replacement import path: county-pull rows land in the CC lead
// store (`cc-enrollments`, the same Blobs store cc-enroll-api.js and the
// workflow engine read) and NEVER touch HighLevel.
//
//   POST {action:'import', rows:[{...}], county, market?, source?,
//         pullDate?, dryRun?}
//   POST {action:'promote', market?, pullTag?, keys?, tag?, dryRun?}
//   GET  ?action=status
//   Header: lm_auth cookie, Bearer <GATE_SECRET>, or Bearer
//   <CC_COUNTY_RUNNER_SECRET> (cron path — Netlify env only, same
//   pattern as cc-email-loi-send.js's CC_LOI_RUNNER_SECRET).
//
// PROMOTE (Nov 30, 2026 — Troy, voice ~2:36 PM: "Build it now. Hook
// it up now."): moves staged records into the send queue. A promoted
// record gets stage 'queued', the market trigger tag, the active-lead
// gate tag 'lead - sms', a first-text path A–E (if it has none), and
// queuedAt; the index entry becomes {market, stage:'queued'}. That is
// the exact record contract engine.enroll() writes for the 791
// Carolina batch, so the existing workflow tick picks promoted
// records up with no other change. promote does NOT call
// engine.enroll() directly: enroll's merge path keeps the old stage
// (a staged record would stay staged) and its fresh path drops
// county-pull fields (caseData, county, listSources). The tick is the
// consumer; promotion only writes the shape the tick already sends.
//
// LIVE GATE: a live promote needs BOTH env CC_PROMOTE_LIVE=1 AND an
// explicit "dryRun": false in the body. dryRun defaults TRUE and
// classifies every candidate (would-promote / already-queued /
// skipped + reason) while writing NOTHING. A live call without the
// env flag is refused 403, nothing written. The env flag is the
// Netlify-side kill switch for the step that starts Telnyx sends.
//
// PROMOTE GUARDS (fail-closed, same posture as the importer):
//   - DND: a DNC-tagged, bad-number, dnd/sealed, or SMS-channel-DND
//     record is skipped, never promoted. A conversations-thread read
//     error is UNVERIFIED — the record is skipped, never promoted.
//   - No phone: skipped (an address-only record cannot be texted).
//   - Already sent: sentAt set, or a non-failed outbound message in
//     the thread, means the seller was already texted — skipped, so
//     promotion can never re-text anyone (the tick's duplicate-send
//     lock, applied here at queue time).
//   - Terminal stage (ended-*, done): skipped, never resurrected.
//   - Wrong-market tag: a caller-supplied tag that is not the
//     market's trigger tag is refused 400 before anything is read
//     or written. An unknown market is refused the same way.
//   - Idempotent: re-promoting an already-queued record is a no-op
//     (status 'already-queued', no duplicate tag, no duplicate
//     enrollment, queuedAt untouched).
//   - At least one of market / pullTag / keys is required — an
//     unfiltered promote of the whole store is refused.
//   - Zip/postalCode is never touched: promotion copies the record
//     and changes only stage, queuedAt, updatedAt, market (canonical
//     workflow id), tags, and path (only when missing).
//   - Dayton has no CC SMS workflow yet (L14(8)): dayton records
//     promote to 'queued' with tag 'dayton sms' and wait — the tick
//     only runs markets with a workflow, so nothing sends until a
//     Dayton SMS workflow exists. Queued, not lost.
//
// Row shape (county-pull rows, same fields stack-importer.py emits):
//   {address|address1|street, city, state, zip|postalCode,
//    ownerName|name, firstName?, phone?, phoneType?, email?,
//    county?, listName?|listSource?, caseData?|violation?, parcel?,
//    tags?[]}
// Aliases are accepted for every field so the existing pull scripts can
// POST their rows unchanged.
//
// Dedupe (address+phone, against the live cc-enrollments store):
//   - Phone row whose phone key already exists            -> duplicate, skipped.
//   - Row whose normalized address already exists        -> duplicate, skipped,
//     EXCEPT an address-only record re-imported WITH a phone: the
//     address-keyed record is promoted to the phone key (old record
//     deleted, tags + enrolledAt carried over), counted `promoted`.
//   - Two identical rows inside one batch dedupe against each other.
// The dedupe/status/promote scans read ALL store records, following
// list() cursors with no cap (Dec 19, 2026: a 2,000 cap hid 607
// freshly staged county rows from status and dedupe).
//
// ZIP RULE (standing, Nov 16 scrub bug — 550 contacts went into HL
// zip-less): a row's zip is ALWAYS carried through as `postalCode` on
// the written record. Never dropped, never blanked when present.
//
// STAGE RULE (fail-closed on sends): imported records land at stage
// 'staged' and do NOT carry the market SMS trigger tag
// ('indianapolis sms' / 'carolina sms'). The workflow tick only sends
// stage 'queued' records carrying the trigger tag, so an import can
// never by itself start a Telnyx send. Promotion to 'queued' (applying
// the trigger tag) is a separate, Troy-authorized step — the weekly
// pull cron used to apply `Indianapolis SMS` / `Carolina SMS` in HL;
// the CC equivalent must be its own explicit call, not a side effect
// of importing supply.
//
// DRY-RUN (default): `dryRun` defaults TRUE. A dry run scans the store,
// classifies every row (would-import / duplicate / promoted /
// malformed) and writes NOTHING — no records, no index. Live writes
// happen only when the caller passes `"dryRun": false` explicitly.
//
// MALFORMED ROWS fail closed per row: a row with no usable street
// address (or a non-object row) is skipped + counted with its reason;
// the rest of the batch still imports. An invalid phone does NOT kill
// the row — the row is kept address-only and counted `phoneInvalid`
// (a traced phone can promote it later); the bad phone value is kept
// in `phoneRaw` for the tracer, never as `phone`.
//
// NO HighLevel calls anywhere in this function. No network calls at
// all — Blobs only.
'use strict';

const crypto = require('crypto');

const lib = require('./telnyx-lib');
const cfg = require('./cc-workflows-config');
const wfStore = require('./cc-workflows-store');

let blobs = null;
try {
  blobs = require('@netlify/blobs');
} catch (e) {
  blobs = null;
}

const ENROLL_STORE = 'cc-enrollments';
const ENROLL_INDEX_KEY = 'index';
const MAX_ROWS = 500;
const COOKIE_NAME = 'lm_auth';
// Jan 2, 2027 504 fix: store scans read records in parallel chunks.
// Chunk 20 over ~18,211 records = ~911 sequential blob rounds and
// the import/status dry-run timed out (HTTP 504, Marion 16 rows
// never staged). Chunk 100 = ~183 rounds, same full-scan dedupe
// semantics, no record skipped.
const SCAN_CHUNK = 100;

let storeFactory = null; // (name) -> store; tests only

// County -> CC market id (cc-workflows-config.js). Unknown counties
// still import with market '' — staged, never queued, so nothing
// depends on the market resolving.
const COUNTY_MARKETS = {
  'marion county': 'indianapolis',
  'marion': 'indianapolis',
  'pitt county': 'carolina',
  'pitt': 'carolina',
  'jefferson county': 'alabama',
  'jefferson': 'alabama',
};

// The 7 distress lists (stack-importer.py LISTS) -> tag, lower-case,
// exactly as the HL importer tagged them.
const LIST_TAGS = {
  'code violation': 'code violation',
  'tax delinquent': 'tax delinquent',
  'preforeclosure': 'preforeclosure',
  'lien': 'lien',
  'water shutoff': 'water shutoff',
  'probate': 'probate',
  'fire damage': 'fire damage',
};

const CONV_STORE = 'cc-conversations';
// Market (canonical workflow id) -> trigger tag, exactly as
// cc-workflows-config.js WORKFLOWS defines them. Cleveland's trigger
// tag really is 'oh sms', not 'cleveland sms'. Dayton has no CC SMS
// workflow yet — the tag is reserved here per the Dec 1 launch plan;
// dayton records queue and wait until a workflow exists.
const MARKET_TRIGGER_TAGS = {
  indianapolis: 'indianapolis sms',
  carolina: 'carolina sms',
  kansascity: 'kansas city sms',
  cleveland: 'oh sms',
  florida: 'florida sms',
  dayton: 'dayton sms',
  alabama: 'alabama sms',
};
// The tick's "Is Active lead?" gate (cc-workflows-config.js
// ACTIVE_LEAD_TAGS): a queued record with none of these tags is ended
// 'ended-inactive' on its first tick. County imports never stamp one,
// so promotion stamps the SMS-appropriate gate tag. 'bad-number' is
// also a gate tag in the config, but it is a hard skip here, never a
// promotion path.
const GATE_TAG = 'lead - sms';
// DNC tag set, same as cc-revival-nurture.js DNC_TAGS: 'bad-number'
// is a hard skip for promotion, same as for revival/nurture.
const DNC_TAGS = new Set(['dnc', 'dnc phone', 'opted-out', 'opted out', 'do not call', 'do-not-call', 'bad-number']);
// First-text paths, same set as cc-workflow-engine.js PATHS. A
// promoted record with no valid path gets a random one — the tick
// renders the first text from rec.path.
const PATHS = ['A', 'B', 'C', 'D', 'E'];
const TERMINAL_STAGE = (s) => String(s || '').startsWith('ended-') || String(s || '') === 'done';

const JSON_HEADERS = {
  'Content-Type': 'application/json',
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  'Cache-Control': 'no-store',
};
function json(status, obj) {
  return { statusCode: status, headers: JSON_HEADERS, body: JSON.stringify(obj) };
}
const ok = (obj) => json(200, obj);
const bad = (msg) => json(400, { error: msg });
const unauth = () => json(401, { error: 'Not signed in — open the dashboard and sign in first.' });

// ---- auth (same HMAC + runner-secret pattern as cc-email-loi-send.js) ----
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
  if (secret && (cookieValid(event, secret) || bearerValid(event, secret))) return true;
  const runner = (process.env.CC_COUNTY_RUNNER_SECRET || '').trim();
  if (runner && bearerValid(event, runner)) return true;
  return false;
}

// ---- store plumbing (same connectLambda pattern as cc-enroll-api.js) ----
function makeStore(event, deps) {
  if (deps && deps.store) return deps.store;
  if (storeFactory) return storeFactory(ENROLL_STORE);
  if (!blobs) throw new Error('The @netlify/blobs module is not installed.');
  try {
    if (typeof blobs.connectLambda === 'function' && event) blobs.connectLambda(event);
  } catch (e) { /* best-effort */ }
  return blobs.getStore(ENROLL_STORE);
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
async function allRecordKeys(s) {
  const keys = new Set();
  const idx = (await readJson(s, ENROLL_INDEX_KEY)) || { enrollments: {} };
  for (const k of Object.keys(idx.enrollments || {})) keys.add(k);
  if (typeof s.list === 'function') {
    try {
      // Follow list() cursors to the end — a single page (and the old
      // 2,000 slice) silently omitted records past it.
      let cursor;
      do {
        const res = await s.list(cursor ? { cursor } : {});
        const list = (res && (res.blobs || res.keys)) || [];
        for (const b of list) {
          const k = typeof b === 'string' ? b : (b && b.key);
          if (k && k !== ENROLL_INDEX_KEY) keys.add(String(k));
        }
        cursor = res && res.cursor ? res.cursor : null;
      } while (cursor);
    } catch (e) { /* index-only fallback */ }
  }
  keys.delete(ENROLL_INDEX_KEY);
  return [...keys];
}

let convStoreFactory = null; // (name) -> store; tests only
function makeConvStore(event, deps) {
  if (deps && deps.convStore) return deps.convStore;
  if (convStoreFactory) return convStoreFactory(CONV_STORE);
  if (!blobs) throw new Error('The @netlify/blobs module is not installed.');
  try {
    if (typeof blobs.connectLambda === 'function' && event) blobs.connectLambda(event);
  } catch (e) { /* best-effort */ }
  return blobs.getStore(CONV_STORE);
}
// Thread read with the failure distinguished from "no thread": the
// store returns null for a missing thread; a THROW is a read error
// and the caller must treat the DND state as UNVERIFIED (fail closed).
async function readThread(cs, key) {
  try {
    const v = await cs.get(key, { type: 'json' });
    if (v == null) return { thread: null };
    return { thread: typeof v === 'object' ? v : null };
  } catch (e) {
    return { error: true, message: String((e && e.message) || e).slice(0, 200) };
  }
}
// Canonical workflow id for a market string: 'Kansas City' and
// 'kansascity' are the same market; 'oh' is not — Cleveland's id is
// 'cleveland' and its trigger tag is 'oh sms'.
function normMarketId(v) {
  return String(v == null ? '' : v).trim().toLowerCase().replace(/[\s_-]+/g, '');
}
function lowerTags(tags) {
  return (Array.isArray(tags) ? tags : []).map((t) => String(t).trim().toLowerCase());
}
// DND reason from the enrollment record alone, same markers as
// cc-revival-nurture.js dncCheck (tags, dnd, seal stamps, SMS
// channel). Returns 'dnc' / 'bad-number' or null (clean).
function recordDndReason(rec) {
  for (const t of lowerTags(rec.tags)) {
    if (DNC_TAGS.has(t)) return t === 'bad-number' ? 'bad-number' : 'dnc';
  }
  if (rec.dnd === true || rec.sealedAt != null || rec.sealReason != null) return 'dnc';
  if (rec.dndChannels && typeof rec.dndChannels === 'object' && rec.dndChannels.sms === true) return 'dnc';
  return null;
}
function threadHasLiveOutbound(thread) {
  const msgs = (thread && Array.isArray(thread.messages)) ? thread.messages : [];
  return msgs.some((m) => m && m.dir === 'out' && m.status !== 'failed');
}

// ---- normalization (address rules mirror stack-importer.py) ----
function cleanStr(v, max) {
  const s = String(v == null ? '' : v).trim();
  return s.length > max ? s.slice(0, max) : s;
}
const SUFFIX_MAP = {
  STREET: 'ST', AVENUE: 'AVE', ROAD: 'RD', DRIVE: 'DR', LANE: 'LN',
  COURT: 'CT', CIRCLE: 'CIR', BOULEVARD: 'BLVD', PLACE: 'PL',
  TERRACE: 'TER', TRAIL: 'TRL', PARKWAY: 'PKWY', HIGHWAY: 'HWY',
  PLAZA: 'PLZ', ALLEY: 'ALY', WAY: 'WAY',
};
const DIR_MAP = { NORTH: 'N', SOUTH: 'S', EAST: 'E', WEST: 'W' };
function normStreet(s) {
  s = (s || '').toUpperCase();
  s = s.replace(/[.,#]/g, ' ');
  s = s.replace(/\s+/g, ' ').trim();
  return s.split(' ').map((p) => SUFFIX_MAP[p] || DIR_MAP[p] || p).join(' ');
}
function normCity(s) {
  return (s || '').trim().toUpperCase().replace(/\s+/g, ' ');
}
function normZip(s) {
  return String(s == null ? '' : s).replace(/\D/g, '').slice(0, 5);
}
function slugify(s) {
  return String(s || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}
// Match key: parcel wins (stack-importer addr_key), else normalized
// street+city+zip. This is the address half of the dedupe key.
function addressKeyOf(street, city, zip, parcel) {
  if (parcel && String(parcel).trim()) {
    return 'P:' + String(parcel).trim().toUpperCase().replace(/\W+/g, '');
  }
  return 'A:' + [normStreet(street), normCity(city), normZip(zip)].join('|');
}
// Address-only records need a store key too: deterministic hash of
// the address key, so the same property always maps to the same key.
function addrRecordKey(addressKey) {
  return 'addr-' + crypto.createHash('sha256').update(addressKey).digest('hex').slice(0, 32);
}
function etDate(now) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(now);
}
function firstNameOf(name) {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  return parts.length ? parts[0] : '';
}
function cleanTags(v) {
  if (!Array.isArray(v)) return [];
  const out = [];
  for (const t of v) {
    const s = cleanStr(t, 80);
    if (s && !out.some((x) => x.toLowerCase() === s.toLowerCase())) out.push(s);
  }
  return out;
}
function unionTags(a, b) {
  const out = Array.isArray(a) ? a.map((t) => String(t)) : [];
  for (const t of Array.isArray(b) ? b : []) {
    if (!out.some((x) => x.toLowerCase() === String(t).toLowerCase())) out.push(String(t));
  }
  return out;
}

// ---- row classification ----
// Returns {ok:false, reason} for malformed rows, else the normalized
// row facts used for dedupe + the record.
function normalizeRow(row, ctx) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) {
    return { ok: false, reason: 'row is not an object' };
  }
  const street = cleanStr(row.address1 || row.address || row.street, 300);
  if (!street) return { ok: false, reason: 'missing street address' };
  const city = cleanStr(row.city, 100);
  const state = cleanStr(row.state, 40);
  // ZIP RULE: the row's zip is carried through verbatim (5-digit
  // normalized) as postalCode — never dropped.
  const zip = normZip(row.postalCode != null ? row.postalCode : row.zip);
  const parcel = cleanStr(row.parcel || row.parcelNumber || row.apn, 60);
  const addressKey = addressKeyOf(street, city, zip, parcel);
  const name = cleanStr(row.ownerName || row.name, 200);
  const county = cleanStr(row.county || ctx.county, 100);
  const listName = cleanStr(row.listName || row.listSource || row.sourceList, 80).toLowerCase();
  const listTag = LIST_TAGS[listName] || (listName ? listName : null);

  let phone = '';
  let phoneKey = '';
  let phoneInvalid = null;
  const phoneRaw = row.phone != null ? String(row.phone).trim() : '';
  if (phoneRaw) {
    try {
      phone = lib.toE164(phoneRaw);
      phoneKey = lib.phoneKey(phoneRaw);
    } catch (e) {
      phoneInvalid = phoneRaw.slice(0, 40);
    }
  }

  const tags = [];
  tags.push(ctx.pullTag);
  if (county) tags.push(slugify(county));
  if (listTag) tags.push(listTag);
  for (const t of cleanTags(row.tags)) if (!tags.includes(t)) tags.push(t);

  // Case/violation data rides along (capped) so the record carries
  // why the property was pulled; never trusted for pricing.
  let caseData = null;
  const rawCase = row.caseData || row.violation || row.case || null;
  if (rawCase && typeof rawCase === 'object') {
    caseData = {};
    for (const [k, v] of Object.entries(rawCase).slice(0, 20)) {
      caseData[cleanStr(k, 60)] = cleanStr(v, 500);
    }
  } else if (rawCase != null) {
    caseData = { detail: cleanStr(rawCase, 500) };
  }

  return {
    ok: true,
    street, city, state, zip, parcel, addressKey, name,
    firstName: cleanStr(row.firstName, 100) || firstNameOf(name),
    email: cleanStr(row.email, 200),
    phone, phoneKey, phoneInvalid,
    phoneType: cleanStr(row.phoneType, 20),
    county, listName: listName || null, listTag, tags, caseData,
    market: ctx.market,
    recordKey: phoneKey || addrRecordKey(addressKey),
  };
}

function buildRecord(nr, nowMs) {
  const rec = {
    key: nr.recordKey,
    phone: nr.phone,
    name: nr.name,
    firstName: nr.firstName,
    address1: nr.street,
    city: nr.city,
    state: nr.state,
    postalCode: nr.zip,
    addressKey: nr.addressKey,
    tags: nr.tags,
    market: nr.market,
    county: nr.county,
    listSources: nr.listTag ? [nr.listTag] : [],
    source: 'county-pull',
    stage: 'staged',
    enrolledAt: nowMs,
    updatedAt: nowMs,
  };
  if (nr.email) rec.email = nr.email;
  if (nr.phoneType) rec.phoneType = nr.phoneType;
  if (nr.phoneInvalid) { rec.phoneRaw = nr.phoneInvalid; rec.phoneError = 'invalid phone on import'; }
  if (nr.parcel) rec.parcel = nr.parcel;
  if (nr.caseData) rec.caseData = nr.caseData;
  return rec;
}

async function handleImport(event, deps) {
  let body = {};
  try {
    body = event.body ? JSON.parse(event.body) : {};
  } catch (e) {
    return bad('Bad JSON body.');
  }
  const rows = Array.isArray(body.rows) ? body.rows : [];
  if (!rows.length) return bad('No rows in payload.');
  if (rows.length > MAX_ROWS) {
    return bad('Max ' + MAX_ROWS + ' rows per batch — split the pull.');
  }
  // Dry-run is the DEFAULT. Live writes need an explicit dryRun:false.
  const dryRun = body.dryRun !== false;
  const nowMs = deps && typeof deps.now === 'function' ? deps.now().getTime() : Date.now();
  const now = deps && typeof deps.now === 'function' ? deps.now() : new Date();
  const pullDate = /^\d{4}-\d{2}-\d{2}$/.test(String(body.pullDate || '')) ? body.pullDate : etDate(now);
  const county = cleanStr(body.county, 100);
  const countySlug = slugify(county || 'unknown-county');
  const pullTag = cleanStr(body.pullTag, 80) || ('weekly-pull-' + countySlug + '-' + pullDate);
  const market = cleanStr(body.market, 40).toLowerCase()
    || COUNTY_MARKETS[(county || '').trim().toLowerCase()] || '';
  const ctx = { county, pullTag, market };

  const s = makeStore(event, deps);
  // Normalize first so the store scan only RETAINS candidate matches
  // for this batch (Jan 2, 2027 504 fix): the scan still reads every
  // record for dedupe, but holding all ~18k records + full phone /
  // address maps in memory is waste the function does not need.
  const normalized = rows.map((row) => normalizeRow(row, ctx));
  const wantPhones = new Set();
  const wantAddresses = new Set();
  for (const nr of normalized) {
    if (!nr.ok) continue;
    if (nr.phoneKey) wantPhones.add(nr.phoneKey);
    wantAddresses.add(nr.addressKey);
  }
  // Dedupe maps from the live store: phone key -> record key, and
  // address key -> record key. Both maps also absorb rows processed
  // earlier in THIS batch, so intra-batch dupes are caught too.
  const byPhone = new Map();
  const byAddress = new Map();
  const existingRecs = new Map();
  const keys = await allRecordKeys(s);
  for (let i = 0; i < keys.length; i += SCAN_CHUNK) {
    const chunk = keys.slice(i, i + SCAN_CHUNK);
    const recs = await Promise.all(chunk.map((k) => readJson(s, k)));
    for (let j = 0; j < chunk.length; j += 1) {
      const rec = recs[j];
      if (!rec || typeof rec !== 'object') continue;
      let matched = false;
      if (rec.phone) {
        try {
          const pk = lib.phoneKey(rec.phone);
          if (wantPhones.has(pk)) { byPhone.set(pk, chunk[j]); matched = true; }
        } catch (e) { /* unparseable stored phone: address dedupe still applies */ }
      }
      const ak = rec.addressKey
        || (rec.address1
          // Legacy records predate addressKey: derive it so old rows
          // still dedupe by address.
          ? addressKeyOf(rec.address1, rec.city, rec.postalCode || rec.zip, rec.parcel)
          : null);
      if (ak && wantAddresses.has(ak)) { byAddress.set(ak, chunk[j]); matched = true; }
      if (matched) existingRecs.set(chunk[j], rec);
    }
  }

  const results = [];
  let imported = 0;
  let duplicates = 0;
  let promoted = 0;
  let malformed = 0;
  let phoneInvalid = 0;
  const toWrite = [];
  const toDelete = [];
  const indexUpserts = [];
  const indexDeletes = [];

  for (let i = 0; i < rows.length; i += 1) {
    const nr = normalized[i];
    if (!nr.ok) {
      malformed += 1;
      results.push({ index: i, ok: false, status: 'malformed', reason: nr.reason });
      continue;
    }
    if (nr.phoneInvalid) phoneInvalid += 1;

    // Dedupe 1: phone already in the store (or earlier in this batch).
    if (nr.phoneKey && byPhone.has(nr.phoneKey)) {
      duplicates += 1;
      results.push({ index: i, ok: false, status: 'duplicate', reason: 'phone already in cc-enrollments', key: byPhone.get(nr.phoneKey) });
      continue;
    }
    // Dedupe 2: address already in the store (or earlier in this batch).
    if (byAddress.has(nr.addressKey)) {
      const existingKey = byAddress.get(nr.addressKey);
      const existing = existingRecs.get(existingKey);
      // Address-only record + this row brings a phone: promote the
      // record to the phone key instead of creating a second record
      // for the same property.
      if (nr.phoneKey && existing && !existing.phone) {
        promoted += 1;
        const rec = buildRecord(nr, nowMs);
        rec.tags = unionTags(existing.tags, rec.tags);
        rec.listSources = [...new Set([...(existing.listSources || []), ...rec.listSources])];
        if (existing.enrolledAt) rec.enrolledAt = existing.enrolledAt;
        if (existing.notes) rec.notes = existing.notes;
        results.push({ index: i, ok: true, status: dryRun ? 'would-promote' : 'promoted', key: rec.key, fromKey: existingKey });
        if (!dryRun) {
          toWrite.push(rec);
          toDelete.push(existingKey);
          indexUpserts.push({ key: rec.key, market: rec.market, stage: rec.stage });
          indexDeletes.push(existingKey);
        }
        byPhone.set(nr.phoneKey, rec.key);
        byAddress.set(nr.addressKey, rec.key);
        existingRecs.set(rec.key, rec);
        existingRecs.delete(existingKey);
        continue;
      }
      duplicates += 1;
      results.push({ index: i, ok: false, status: 'duplicate', reason: 'address already in cc-enrollments', key: existingKey });
      continue;
    }

    imported += 1;
    const rec = buildRecord(nr, nowMs);
    results.push({ index: i, ok: true, status: dryRun ? 'would-import' : 'imported', key: rec.key });
    if (!dryRun) {
      toWrite.push(rec);
      indexUpserts.push({ key: rec.key, market: rec.market, stage: rec.stage });
    }
    if (nr.phoneKey) byPhone.set(nr.phoneKey, rec.key);
    byAddress.set(nr.addressKey, rec.key);
    existingRecs.set(rec.key, rec);
  }

  if (!dryRun) {
    for (const rec of toWrite) await writeJson(s, rec.key, rec);
    for (const k of toDelete) {
      try { await s.delete(k); } catch (e) { /* record already gone; index cleanup below still runs */ }
    }
    // INDEX REPAIR (same pattern as cc-enroll-api.js enroll): one
    // write from the in-memory set, never per-contact
    // read-modify-write, so a batch outcome never depends on Blobs
    // read freshness.
    try {
      const idx = (await readJson(s, ENROLL_INDEX_KEY)) || { enrollments: {} };
      if (!idx.enrollments || typeof idx.enrollments !== 'object') idx.enrollments = {};
      for (const u of indexUpserts) idx.enrollments[u.key] = { market: u.market, stage: u.stage };
      for (const k of indexDeletes) delete idx.enrollments[k];
      idx.updatedAt = nowMs;
      await writeJson(s, ENROLL_INDEX_KEY, idx);
    } catch (e) { /* records stand; the tick's record-scan fallback recovers the index */ }
  }

  return ok({
    ok: true,
    dryRun,
    pullTag,
    county: county || null,
    market: market || null,
    received: rows.length,
    imported: dryRun ? 0 : imported,
    wouldImport: dryRun ? imported : 0,
    duplicates,
    promoted: dryRun ? 0 : promoted,
    wouldPromote: dryRun ? promoted : 0,
    malformed,
    phoneInvalid,
    results,
  });
}

async function handlePromote(event, deps) {
  let body = {};
  try {
    body = event.body ? JSON.parse(event.body) : {};
  } catch (e) {
    return bad('Bad JSON body.');
  }
  // Dry-run is the DEFAULT. Live writes need an explicit dryRun:false
  // AND the env flag — the live flip is a double gate, same pattern
  // as cc-pipeline-poller.js CC_POLLER_LIVE.
  const dryRun = body.dryRun !== false;
  if (!dryRun && process.env.CC_PROMOTE_LIVE !== '1') {
    return json(403, { error: 'Live promote is off — set CC_PROMOTE_LIVE=1 in Netlify, then repeat with "dryRun": false. Nothing was written.' });
  }
  const nowMs = deps && typeof deps.now === 'function' ? deps.now().getTime() : Date.now();

  const marketRaw = cleanStr(body.market, 40);
  const marketId = normMarketId(marketRaw);
  const pullTag = cleanStr(body.pullTag, 80);
  const keys = Array.isArray(body.keys)
    ? [...new Set(body.keys.map((k) => String(k)).filter(Boolean))].slice(0, MAX_ROWS)
    : null;
  if (!marketId && !pullTag && !keys) {
    return bad('Promote needs a market, a pullTag, or explicit keys — an unfiltered promote of the whole store is refused.');
  }
  // The market's trigger tag. Unknown market: refused up front.
  let triggerTag = null;
  if (marketId) {
    triggerTag = MARKET_TRIGGER_TAGS[marketId];
    if (!triggerTag) return bad('Unknown market "' + marketRaw + '" — no trigger tag for it. Nothing was written.');
  }
  // Wrong-market tag: a caller-supplied tag that is not this
  // market's trigger tag is refused 400 before anything is read or
  // written. A tag without a market is refused the same way — the
  // tag cannot be validated without one.
  if (body.tag != null && String(body.tag).trim() !== '') {
    const given = String(body.tag).trim().toLowerCase();
    if (!triggerTag || given !== triggerTag) {
      return bad('Tag "' + body.tag + '" does not match market "' + (marketRaw || '?') + '" (trigger tag is "' + (triggerTag || 'none') + '") — refused, nothing written.');
    }
  }

  const s = makeStore(event, deps);
  const cs = makeConvStore(event, deps);
  // Draft freeze (Dec 20, 2026): promotion writes queued records
  // directly, bypassing engine.enroll's draft refusal — a DRAFT
  // workflow's queue must not grow while frozen (birthday draft:
  // Carolina/Alabama queued actives stay exactly as they are).
  // Definitions unreadable = fail closed, nothing promoted.
  // (deps.store is _test-only injection; production passes no deps
  // and always reads the stored definitions.)
  let effWorkflows;
  try { effWorkflows = (deps && deps.effectiveWorkflows)
    || (deps && deps.store ? wfStore.resolveWorkflows(null) : await wfStore.loadEffective(event)); }
  catch (e) { return json(503, { error: 'Workflow definitions unreadable — promote refused, nothing written.' }); }
  const draftMarkets = new Set(Object.values(effWorkflows.map || {})
    .filter((w) => w.status !== 'published').map((w) => w.id));

  // ---- selection ----
  // keys mode: load exactly the named records. market/pullTag mode:
  // scan the store for staged records matching the filter, oldest
  // first (the tick sends oldest first, so a capped promote takes
  // the oldest staged records).
  let candidates = [];
  let matched = 0;
  let capped = false;
  if (keys) {
    for (const k of keys) {
      const rec = await readJson(s, k);
      candidates.push({ key: k, rec });
    }
    matched = candidates.length;
  } else {
    const allKeys = await allRecordKeys(s);
    const staged = [];
    for (let i = 0; i < allKeys.length; i += SCAN_CHUNK) {
      const chunk = allKeys.slice(i, i + SCAN_CHUNK);
      const recs = await Promise.all(chunk.map((k) => readJson(s, k)));
      for (let j = 0; j < chunk.length; j += 1) {
        const rec = recs[j];
        if (!rec || typeof rec !== 'object') continue;
        if (String(rec.stage || '') !== 'staged') continue;
        if (marketId && normMarketId(rec.market) !== marketId) continue;
        if (pullTag && !lowerTags(rec.tags).includes(pullTag.toLowerCase())) continue;
        staged.push({ key: chunk[j], rec });
      }
    }
    staged.sort((a, b) => ((a.rec.enrolledAt || 0) - (b.rec.enrolledAt || 0)) || (a.key < b.key ? -1 : 1));
    matched = staged.length;
    if (staged.length > MAX_ROWS) {
      candidates = staged.slice(0, MAX_ROWS);
      capped = true;
    } else {
      candidates = staged;
    }
  }

  // ---- classification + promotion ----
  const results = [];
  const skippedReasons = {};
  let promoted = 0;
  let wouldPromote = 0;
  let alreadyQueued = 0;
  let skipped = 0;
  const toWrite = [];
  const indexUpserts = [];
  const bump = (reason) => { skippedReasons[reason] = (skippedReasons[reason] || 0) + 1; };

  for (const { key, rec } of candidates) {
    const done = (status, reason) => {
      if (status === 'promoted' || status === 'would-promote') {
        if (status === 'promoted') promoted += 1; else wouldPromote += 1;
      } else if (status === 'already-queued') {
        alreadyQueued += 1;
      } else {
        skipped += 1;
        bump(reason);
      }
      results.push({ key, status, reason: reason || undefined });
    };
    if (!rec || typeof rec !== 'object') { done('skipped', 'record not found'); continue; }
    // Idempotent: already queued stays queued, untouched.
    if (String(rec.stage || '') === 'queued') { done('already-queued'); continue; }
    // Terminal records are never resurrected.
    if (TERMINAL_STAGE(rec.stage)) { done('skipped', 'terminal stage'); continue; }
    if (String(rec.stage || '') !== 'staged') { done('skipped', 'not staged'); continue; }
    // Keys mode can name a record from another market — refuse it,
    // do not promote it under the wrong market's tag.
    if (marketId && normMarketId(rec.market) !== marketId) { done('skipped', 'wrong market'); continue; }
    // A record whose market has no trigger tag cannot enter the
    // engine — it has no workflow to send under.
    const recMarketId = normMarketId(rec.market);
    const recTriggerTag = MARKET_TRIGGER_TAGS[recMarketId];
    if (!recTriggerTag) { done('skipped', 'no trigger tag for market'); continue; }
    // Inactive-market gate (Dec 18, 2026): promotion writes queued
    // records directly, bypassing engine.enroll — an inactive market
    // (Florida/KC/Cleveland) must never queue, or its active count
    // promises sends the tick now refuses.
    if (cfg.isInactiveMarket && cfg.isInactiveMarket(recMarketId)) { done('skipped', 'inactive-market'); continue; }
    if (draftMarkets.has(recMarketId)) { done('skipped', 'workflow-draft'); continue; }
    // No phone: an address-only record cannot be texted.
    if (!rec.phone) { done('skipped', 'no phone'); continue; }
    // DND on the record itself — fail closed.
    const dndReason = recordDndReason(rec);
    if (dndReason) { done('skipped', dndReason); continue; }
    // Already texted under this enrollment: the tick's duplicate-send
    // lock, applied at queue time so promotion can never re-text.
    if (rec.sentAt != null) { done('skipped', 'already-texted'); continue; }
    // DND + already-texted from the conversation thread. A thread
    // read error is UNVERIFIED — skip, never promote.
    const { thread, error } = await readThread(cs, key);
    if (error) { done('skipped', 'unverified-dnd'); continue; }
    if (thread && thread.dnd === true) { done('skipped', 'dnc'); continue; }
    if (threadHasLiveOutbound(thread)) { done('skipped', 'already-texted'); continue; }

    // Promote: copy the record and change only the queue fields.
    // postalCode, caseData, county, listSources, source, enrolledAt
    // and every other field ride through untouched.
    const next = { ...rec };
    next.stage = 'queued';
    next.queuedAt = nowMs;
    next.updatedAt = nowMs;
    next.market = recMarketId;
    next.tags = unionTags(rec.tags, [recTriggerTag, GATE_TAG]);
    if (!PATHS.includes(next.path)) {
      next.path = PATHS[Math.floor(Math.random() * PATHS.length)];
    }
    done(dryRun ? 'would-promote' : 'promoted');
    if (!dryRun) {
      toWrite.push(next);
      indexUpserts.push({ key, market: recMarketId, stage: 'queued' });
    }
  }

  if (!dryRun) {
    for (const rec of toWrite) await writeJson(s, rec.key, rec);
    // INDEX REPAIR (same pattern as the import path): one write from
    // the in-memory set, never per-contact read-modify-write.
    try {
      const idx = (await readJson(s, ENROLL_INDEX_KEY)) || { enrollments: {} };
      if (!idx.enrollments || typeof idx.enrollments !== 'object') idx.enrollments = {};
      for (const u of indexUpserts) idx.enrollments[u.key] = { market: u.market, stage: u.stage };
      idx.updatedAt = nowMs;
      await writeJson(s, ENROLL_INDEX_KEY, idx);
    } catch (e) { /* records stand; the tick's record-scan fallback recovers the index */ }
  }

  return ok({
    ok: true,
    action: 'promote',
    dryRun,
    market: marketId || null,
    triggerTag: triggerTag || null,
    pullTag: pullTag || null,
    matched,
    received: candidates.length,
    capped,
    promoted: dryRun ? 0 : promoted,
    wouldPromote: dryRun ? wouldPromote : 0,
    alreadyQueued,
    skipped,
    skippedReasons,
    results,
  });
}

async function handleStatus(event, deps) {
  const s = makeStore(event, deps);
  const keys = await allRecordKeys(s);
  let staged = 0;
  let queued = 0;
  let other = 0;
  const byMarket = {};
  for (let i = 0; i < keys.length; i += SCAN_CHUNK) {
    const chunk = keys.slice(i, i + SCAN_CHUNK);
    const recs = await Promise.all(chunk.map((k) => readJson(s, k)));
    for (const rec of recs) {
      if (!rec || typeof rec !== 'object') continue;
      const stage = String(rec.stage || '');
      if (stage === 'staged') staged += 1;
      else if (stage === 'queued') queued += 1;
      else other += 1;
      const m = String(rec.market || 'unknown');
      byMarket[m] = (byMarket[m] || 0) + 1;
    }
  }
  return ok({ ok: true, store: ENROLL_STORE, records: keys.length, staged, queued, other, byMarket });
}

async function handle(event, deps = {}) {
  if (event.httpMethod === 'OPTIONS') return json(200, {});
  if (!isAdmin(event)) return unauth();
  const params = event.queryStringParameters || {};
  let body = null;
  if (event.body) {
    try { body = JSON.parse(event.body); } catch (e) { return bad('Bad JSON body.'); }
  }
  const action = params.action || (body && !Array.isArray(body) && body.action) || 'import';
  if (action === 'status') return handleStatus(event, deps);
  if (action === 'import') return handleImport(event, deps);
  if (action === 'promote') return handlePromote(event, deps);
  return bad('Unknown action.');
}

exports.handler = async (event) => {
  try {
    return await handle(event);
  } catch (e) {
    return json(503, { error: 'County import storage is not ready yet', detail: String((e && e.message) || e) });
  }
};

// Test hooks (not part of the deployed surface).
exports._test = {
  handle,
  normalizeRow,
  addressKeyOf,
  addrRecordKey,
  normZip,
  MARKET_TRIGGER_TAGS,
  setStoreFactory(fn) {
    storeFactory = fn || null;
  },
  setConvStoreFactory(fn) {
    convStoreFactory = fn || null;
  },
};
