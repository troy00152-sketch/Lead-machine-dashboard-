// netlify/functions/cc-missed-call-texter.js
// F-2 — Missed-call texter, Command Center version (Nov 30, 2026).
//
// Troy, Nov 30: everything runs through the Command Center from here
// onward — HighLevel is retired as a send path. This replaces
// ~/workspace/playbook-system/missed-call-texter.py, which read HL
// missed calls and texted back via HL SMS (`ghl send-a-new-message`).
//
// CC version:
//   source  — Telnyx Call Detail Records (GET /v2/detail_records,
//             record_type call-control + sip-trunking, direction
//             inbound) for the five Carolina Sam numbers. A row is a
//             MISSED call when call_sec === 0 (never connected).
//             Rows appear a few minutes after the call ends, so the
//             query looks back 60 minutes and dedupe (not the window)
//             is what prevents re-texting.
//   send    — the CC SMS engine: telnyx-lib.sendSms (Telnyx, "Seller
//             Outreach" messaging profile, A2P campaign CAY6B5F),
//             sent FROM the number the caller dialed, so the reply
//             comes from the number they called.
//   hours   — 9:00 AM <= t < 9:00 PM America/New_York, 7 days/week
//             (same rule as the Python version). After-hours missed
//             calls queue in state and send at 9:00 AM ET.
//   dedupe  — Blobs store 'cc-missed-call-texter', key 'state',
//             same shape as the Python state file: seen_calls keyed
//             "<cdrId>:<startedAtMs>" (capped at 1,000, oldest first)
//             plus a queue array. A call is never texted twice.
//   DND     — fail closed. DND status comes from the CC stores
//             (cc-enrollments record + cc-conversations thread):
//             dnd flag, 'dnc' tag, seal stamps, dndChannels.sms, or
//             thread.dnd. If EITHER store read errors (not just
//             "missing"), the caller is treated as DNC and the send
//             is skipped as BLOCKED-UNVERIFIED. A missing record is
//             NOT DND — a first-time caller has no record yet.
//   skip    — Troy (+1 203-565-7810), Google Voice (860) 452-6497,
//             Paula's test number (+1 203-419-6726), the five Sam
//             numbers themselves, and any verified buyer
//             ('buyer-verified' store map, keyed by digits10). A
//             buyer-map read error also fails closed (skip).
//   already-texted — the caller's cc-conversations thread is checked
//             for a non-failed outbound SMS after the call (native
//             text-back, bot reply, or human reply). Matches the
//             Python rule, including its fail-OPEN choice here: a
//             thread-read failure assumes "not texted" (the DND
//             check above is the compliance guard; the worst case
//             is a duplicate text-back, not a DNC violation).
//
// DRY-RUN IS THE DEFAULT. Mode comes ONLY from the env var
// CC_MISSED_CALL_MODE: 'live' sends; anything else (including
// unset) is dry-run — the run logs what WOULD be sent and sends
// nothing, appends nothing, and writes no state. A request body
// {dry_run: true} can force dry-run; NOTHING in a request can
// force live. Live mode also requires TELNYX_API_KEY (sendSms
// throws without it, fail closed).
//
// Auth (same pattern as cc-workflow-tick.js): the Netlify scheduler
// shape (header `x-nf-event: schedule` + JSON body with `next_run`)
// OR the shared-secret header `x-cc-tick-secret` matching
// CC_TICK_SECRET. If CC_TICK_SECRET is unset, EVERY call is refused
// (503). A scheduled function has no public URL, so the scheduler
// shape cannot arrive from outside in production.
//
// Trigger: every 15 minutes (see the prep doc for the netlify.toml
// schedule binding to add at deploy time). Sends are capped at
// MAX_SENDS_PER_RUN per run — leftover missed calls stay unmarked
// and are picked up by the next run.
//
// KNOWN GAPS (see also the prep doc):
//   * DND is read from CC stores only. A seal that exists ONLY in
//     HighLevel (set in the HL UI after cutover, never mirrored to
//     the CC) is not seen here. The CC->HL mirror is one-way.
//   * CDR rows carry no contact name; the caller name on queue
//     entries comes from the CC enrollment/thread record when one
//     exists, else the phone number.
//   * A missed call from a number that can never be a seller (e.g.
//     a carrier test call) still gets a text-back unless it is on
//     the skip list — same as the Python version.
'use strict';

const crypto = require('crypto');
const lib = require('./telnyx-lib');

let blobs = null;
try {
  blobs = require('@netlify/blobs');
} catch (e) {
  blobs = null;
}

const STORE_NAME = 'cc-missed-call-texter';
const STATE_KEY = 'state';
const ENROLL_STORE = 'cc-enrollments';
const CONV_STORE = 'cc-conversations';
const BUYER_STORE = 'buyer-verified';
const BUYER_MAP_KEY = 'map';

const TELNYX_API_BASE = 'https://api.telnyx.com/v2';
const CDR_PATH = '/detail_records';

// The five Carolina Sam numbers — single source of truth is the
// telnyx-lib sender pool (same numbers the workflow engine texts
// from). If the pool is empty the run refuses (fail closed).
const SAM_NUMBERS = (lib.SENDER_POOLS && lib.SENDER_POOLS.carolina) || [];

// Exact text-back copy from missed-call-texter.py — do not reword.
const TEXT_BACK_MESSAGE =
  'Sorry I missed your call - Troy here with Direct Property Buyers. ' +
  'What property are you calling about?';

// Working hours: 9:00 AM <= t < 9:00 PM America/New_York, 7 days/week.
const WORK_START_HOUR = 9;
const WORK_END_HOUR = 21;

// CDRs land a few minutes after the call ends: look back 60 min so
// late-arriving rows are still caught. Dedupe (not the window) is
// what prevents a second text.
const CDR_LOOKBACK_MS = 60 * 60 * 1000;
const CDR_PAGE_SIZE = 50;
const CDR_MAX_PAGES = 3;
const CDR_RECORD_TYPES = ['call-control', 'sip-trunking'];

const MAX_SENDS_PER_RUN = 25;
const MAX_SEEN = 1000;
const MAX_MESSAGES_PER_THREAD = 500;

const DNC_TAGS = new Set(['dnc', 'dnc phone', 'opted-out', 'opted out', 'do not call', 'do-not-call']);

// Numbers that never get a text-back. Buyers come directly to Troy;
// Sam numbers are ours; Troy's own cell + Google Voice are his.
// Paula's number is her bot-tester line.
const EXCLUDED_DIGITS = new Set([
  '12035657810', // Troy's own cell
  '18604526497', // Google Voice (860) 452-6497
  '12034196726', // Paula Thomas, bot-tester line
]);

const FAILED_SMS_STATUSES = new Set(['failed', 'undelivered', 'error']);

const JSON_HEADERS = {
  'Content-Type': 'application/json',
  'Cache-Control': 'no-store',
};
function json(status, obj) {
  return { statusCode: status, headers: JSON_HEADERS, body: JSON.stringify(obj) };
}

// ---- injectable dependencies (tests) ----
const deps = {
  storeFactory: null,
  fetchImpl: null,
  sendSms: null,
};
function sendSmsImpl() {
  return deps.sendSms || lib.sendSms;
}
function fetchImpl() {
  return deps.fetchImpl || globalThis.fetch;
}

// ---- env ----
function readEnv() {
  const mode = String(process.env.CC_MISSED_CALL_MODE || 'test').toLowerCase().trim();
  return { mode, live: mode === 'live' };
}

// ---- phone helpers ----
function digitsOnly(v) {
  return String(v == null ? '' : v).replace(/\D/g, '');
}
function digits11(v) {
  const d = digitsOnly(v);
  if (d.length === 10) return '1' + d;
  return d;
}
function digits10(v) {
  const d = digitsOnly(v);
  return d.length === 11 && d.startsWith('1') ? d.slice(1) : d;
}
function toE164OrNull(v) {
  try {
    return lib.toE164(v);
  } catch (e) {
    return null;
  }
}
function lowerTags(tags) {
  return (Array.isArray(tags) ? tags : []).map((t) => String(t).trim().toLowerCase());
}

// ---- time helpers (America/New_York) ----
const ET_FMT = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});
function etParts(ts) {
  const p = {};
  for (const part of ET_FMT.formatToParts(new Date(ts))) p[part.type] = part.value;
  return {
    year: parseInt(p.year, 10),
    month: parseInt(p.month, 10),
    day: parseInt(p.day, 10),
    hour: parseInt(p.hour, 10) % 24,
    minute: parseInt(p.minute, 10),
  };
}
function inWorkingHours(ts) {
  const h = etParts(ts).hour;
  return h >= WORK_START_HOUR && h < WORK_END_HOUR;
}
// Convert an ET wall-clock time to epoch millis. Iterative guess:
// format the guess back in ET, shift by the wall-clock error, repeat.
// Converges in 2 rounds and is DST-safe (no fixed offset assumed).
function etWallToUtcMs(year, month, day, hour, minute) {
  const targetWall = Date.UTC(year, month - 1, day, hour, minute, 0);
  let guess = targetWall;
  for (let i = 0; i < 3; i++) {
    const gp = etParts(guess);
    const guessWall = Date.UTC(gp.year, gp.month - 1, gp.day, gp.hour, gp.minute, 0);
    const diff = targetWall - guessWall;
    if (diff === 0) break;
    guess += diff;
  }
  return guess;
}
function nextWorkStartMs(ts) {
  const p = etParts(ts);
  if (p.hour < WORK_START_HOUR) {
    return etWallToUtcMs(p.year, p.month, p.day, WORK_START_HOUR, 0);
  }
  // Tomorrow 9:00 AM ET (Date.UTC normalizes the day overflow).
  const tomorrow = new Date(Date.UTC(p.year, p.month - 1, p.day + 1, 0, 0, 0));
  return etWallToUtcMs(
    tomorrow.getUTCFullYear(), tomorrow.getUTCMonth() + 1, tomorrow.getUTCDate(),
    WORK_START_HOUR, 0
  );
}
function parseTsMs(v) {
  if (v == null) return null;
  if (typeof v === 'number' && Number.isFinite(v)) {
    return v < 10_000_000_000 ? v * 1000 : v;
  }
  const n = Number(v);
  if (Number.isFinite(n) && String(v).trim() !== '' && /^-?\d+(\.\d+)?$/.test(String(v).trim())) {
    return n < 10_000_000_000 ? n * 1000 : n;
  }
  const ms = Date.parse(String(v));
  return Number.isFinite(ms) ? ms : null;
}

// ---- stores ----
function makeStore(name, event) {
  if (deps.storeFactory) return deps.storeFactory(name);
  if (!blobs) throw new Error('The @netlify/blobs module is not installed.');
  try {
    if (typeof blobs.connectLambda === 'function' && event) blobs.connectLambda(event);
  } catch (e) { /* best-effort */ }
  return blobs.getStore(name);
}
// Strict read: distinguishes "missing" (not DND) from "error"
// (DND status UNKNOWN -> fail closed). Production Blobs returns
// null for a missing key; some fakes throw 'not found' — both are
// treated as missing. Any other throw is an error.
async function readStrict(s, key) {
  try {
    const v = await s.get(key, { type: 'json' });
    if (v == null) return { status: 'missing', value: null };
    return { status: 'ok', value: (typeof v === 'object' ? v : null) };
  } catch (e) {
    if (/not found/i.test(String((e && e.message) || e))) return { status: 'missing', value: null };
    return { status: 'error', value: null, error: e };
  }
}
// Lenient read: any failure looks like "no record" (used only where
// the Python version fails open — the already-texted check).
async function readLenient(s, key) {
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

// ---- Telnyx Call Detail Records ----
async function fetchCdrPage(recordType, gteIso, ltIso, page, apiKey) {
  const f = fetchImpl();
  if (typeof f !== 'function') throw new Error('No fetch implementation available.');
  const qs = new URLSearchParams({
    'filter[record_type]': recordType,
    'filter[direction]': 'inbound',
    'filter[created_at][gte]': gteIso,
    'filter[created_at][lt]': ltIso,
    sort: '-created_at',
    'page[number]': String(page),
    'page[size]': String(CDR_PAGE_SIZE),
  });
  const res = await f(TELNYX_API_BASE + CDR_PATH + '?' + qs.toString(), {
    method: 'GET',
    headers: { Accept: 'application/json', Authorization: 'Bearer ' + apiKey },
  });
  let data = null;
  try {
    data = await res.json();
  } catch (e) { /* non-JSON — handled below */ }
  if (!res.ok) {
    const detail =
      (data && data.errors && data.errors[0] && (data.errors[0].detail || data.errors[0].title)) ||
      'HTTP ' + res.status;
    throw new Error('Telnyx CDR fetch failed: ' + detail);
  }
  const rows = (data && Array.isArray(data.data)) ? data.data : [];
  const meta = (data && data.meta) || {};
  const totalPages = Number(meta.total_pages) || 1;
  return { rows, totalPages };
}

// One CDR row -> normalized call, or null when the row is unusable.
// Documented CDR fields: cli (originating/from), cld (dialed/to),
// call_sec (connected seconds; 0 = unanswered), started_at,
// finished_at, direction, record_type. `from`/`to` aliases are
// accepted defensively; a row with no usable call_sec is NOT
// treated as missed (fail closed — an unanswered call must be
// proven unanswered, not assumed).
function normalizeCdrRow(row) {
  if (!row || typeof row !== 'object') return null;
  const from = row.cli || row.from || row.caller_id_number || null;
  const to = row.cld || row.to || row.called_number || null;
  const startedAtMs = parseTsMs(row.started_at || row.start_time || row.created_at);
  const callSec = row.call_sec != null ? Number(row.call_sec)
    : (row.call_duration_secs != null ? Number(row.call_duration_secs) : null);
  const id = row.id != null ? String(row.id) : null;
  if (!id || !from || !to || startedAtMs == null) return null;
  return {
    id,
    from: String(from),
    to: String(to),
    startedAtMs,
    callSec: Number.isFinite(callSec) ? callSec : null,
    direction: String(row.direction || 'inbound').toLowerCase(),
  };
}

async function fetchRecentCalls(nowMs, apiKey) {
  const gteIso = new Date(nowMs - CDR_LOOKBACK_MS).toISOString();
  const ltIso = new Date(nowMs).toISOString();
  const byId = new Map();
  let pagesFetched = 0;
  for (const recordType of CDR_RECORD_TYPES) {
    let page = 1;
    let totalPages = 1;
    while (page <= totalPages && page <= CDR_MAX_PAGES) {
      const { rows, totalPages: tp } = await fetchCdrPage(recordType, gteIso, ltIso, page, apiKey);
      totalPages = tp;
      pagesFetched += 1;
      for (const row of rows) {
        const c = normalizeCdrRow(row);
        if (c && !byId.has(c.id)) byId.set(c.id, c);
      }
      page += 1;
    }
  }
  return { calls: [...byId.values()], pagesFetched };
}

// ---- DND / buyer / already-texted checks ----
// Returns {dnd: bool, reason} — THROWS when DND status cannot be
// determined (store read error). The caller treats a throw as
// BLOCKED-UNVERIFIED and skips the send.
async function checkDnd(phoneKey, event) {
  const es = makeStore(ENROLL_STORE, event);
  const cs = makeStore(CONV_STORE, event);
  const recRes = await readStrict(es, phoneKey);
  if (recRes.status === 'error') throw new Error('enrollment store read failed');
  const threadRes = await readStrict(cs, phoneKey);
  if (threadRes.status === 'error') throw new Error('conversation store read failed');
  const rec = recRes.value;
  const thread = threadRes.value;
  const lt = lowerTags(rec && rec.tags);
  if (rec && rec.dnd === true) return { dnd: true, reason: 'enrollment dnd flag' };
  if (lt.some((t) => DNC_TAGS.has(t))) return { dnd: true, reason: 'dnc tag' };
  if (rec && (rec.sealedAt != null || rec.sealReason != null)) return { dnd: true, reason: 'seal stamp' };
  if (rec && rec.dndChannels && rec.dndChannels.sms === true) return { dnd: true, reason: 'dndChannels.sms' };
  if (thread && thread.dnd === true) return { dnd: true, reason: 'thread dnd flag' };
  return { dnd: false, reason: '', rec, thread };
}

// Buyer check — THROWS when the verified-buyer map cannot be read
// (fail closed: an unreadable map means "buyer status unknown").
async function checkBuyer(phoneKey, event) {
  const s = makeStore(BUYER_STORE, event);
  const res = await readStrict(s, BUYER_MAP_KEY);
  if (res.status === 'error') throw new Error('buyer-verified map read failed');
  const map = res.value || {};
  const hit = map[digits10(phoneKey)];
  return hit ? { buyer: true, name: hit.name || '' } : { buyer: false, name: '' };
}

// Already-texted: any non-failed outbound SMS in the thread after
// the call. Fail OPEN on read failure (matches the Python version:
// the DND check is the compliance guard; the worst case here is a
// duplicate text-back, not a DNC violation).
async function smsSentAfterCall(phoneKey, callTsMs, event) {
  const cs = makeStore(CONV_STORE, event);
  const thread = await readLenient(cs, phoneKey);
  const msgs = (thread && Array.isArray(thread.messages)) ? thread.messages : [];
  for (const m of msgs) {
    if (!m || typeof m !== 'object') continue;
    if (m.dir !== 'out') continue;
    if (FAILED_SMS_STATUSES.has(String(m.status || '').toLowerCase())) continue;
    const at = parseTsMs(m.at);
    if (at != null && at > callTsMs) return true;
  }
  return false;
}

// Best-effort caller display name from the CC records (enrollment
// first, then thread). Never throws.
function callerNameOf(rec, thread, phone) {
  const n = (rec && (rec.name || rec.firstName)) || (thread && thread.name) || '';
  return String(n).trim() || phone;
}

// ---- send + thread append (mirrors cc-workflow-engine append) ----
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
// The missed-call text-back carries no kind and never counts.
// Same helper shape as cc-conversations-api.js — duplicated,
// not imported, like previewText. 0 when none.
function lastManualAtOf(messages) {
  let at = 0;
  for (const m of messages || []) {
    if (m && m.dir === 'out' && m.kind === 'manual' && typeof m.at === 'number' && m.at > at) at = m.at;
  }
  return at;
}
async function appendOutbound(cs, key, phoneE164, market, msg, event) {
  const thread = (await readLenient(cs, key)) || {
    phone: phoneE164, key, name: '', market: '', unread: 0, updatedAt: 0, messages: [],
  };
  if (!Array.isArray(thread.messages)) thread.messages = [];
  thread.phone = phoneE164;
  if (market && !thread.market) thread.market = market;
  if (msg.from) thread.ourNumber = msg.from;
  thread.messages.push(msg);
  if (thread.messages.length > MAX_MESSAGES_PER_THREAD) {
    thread.messages = thread.messages.slice(-MAX_MESSAGES_PER_THREAD);
  }
  thread.updatedAt = Date.now();
  try {
    const fresh = await readLenient(cs, key);
    if (fresh && Array.isArray(fresh.messages)) {
      const byId = new Map();
      for (const m of fresh.messages) if (m && m.id) byId.set(m.id, m);
      for (const m of thread.messages) if (m && m.id) byId.set(m.id, m);
      const merged = [...byId.values()].sort((a, b) => (a.at || 0) - (b.at || 0));
      thread.messages = merged.slice(-MAX_MESSAGES_PER_THREAD);
    }
  } catch (e) { /* best-effort merge */ }
  await writeJson(cs, key, thread);
  const idx = (await readLenient(cs, 'index')) || { updatedAt: 0, threads: {} };
  const last = thread.messages[thread.messages.length - 1] || null;
  idx.threads[key] = {
    phone: thread.phone,
    name: thread.name || '',
    market: thread.market || '',
    preview: last ? previewText(last.body, 120) : '',
    lastAt: last ? last.at : thread.updatedAt || 0,
    lastDir: last ? last.dir : null,
    // Dec 1, 2026 — Conversations parity ("Manual Messages" sort):
    // ms epoch of the last MANUAL outbound (kind 'manual'), else 0.
    // (No lastStatus line in this writer — the line sits after
    // lastDir, same shape as the other writers.)
    lastManualAt: lastManualAtOf(thread.messages),
    unread: thread.unread || 0,
  };
  idx.updatedAt = Date.now();
  await writeJson(cs, 'index', idx);
  return thread;
}

// Sends (or dry-run logs) one text-back. Returns the Telnyx message
// id in live mode, null in dry-run. THROWS on a live send failure —
// the caller keeps the call unmarked/queued so the next run retries.
async function sendTextBack(ctx, item) {
  const { phone, calledNumber, callTs } = item;
  if (ctx.dryRun) {
    ctx.log.push(`DRY-RUN send [missed call]: SMS to ${phone} from ${calledNumber}: ${JSON.stringify(TEXT_BACK_MESSAGE)}`);
    return null;
  }
  const sent = await sendSmsImpl()({
    to: phone,
    body: TEXT_BACK_MESSAGE,
    market: 'carolina',
    from: calledNumber,
  });
  if (!sent || !sent.id) {
    throw new Error('Telnyx accepted the send but returned no message id — not marked sent, will retry');
  }
  const cs = makeStore(CONV_STORE, ctx.event);
  const msg = {
    id: sent.id,
    dir: 'out',
    body: TEXT_BACK_MESSAGE,
    status: 'queued', // webhook advances to sent/delivered/failed
    at: ctx.nowMs,
    from: sent.from || calledNumber,
    to: phone,
  };
  await appendOutbound(cs, digits11(phone), phone, 'carolina', msg, ctx.event);
  return sent.id;
}

// ---- per-call processing ----
function markSeen(st, key, status, extra) {
  st.seen_calls[key] = { status, ts: Date.now(), ...(extra || {}) };
  const items = Object.entries(st.seen_calls).sort((a, b) => (a[1].ts || 0) - (b[1].ts || 0));
  if (items.length > MAX_SEEN) st.seen_calls = Object.fromEntries(items.slice(-MAX_SEEN));
}

async function processMissedCall(ctx, call) {
  const { st, nowMs, event } = ctx;
  const key = `${call.id}:${call.startedAtMs}`;
  if (st.seen_calls[key]) return null; // dedupe

  const fromE164 = toE164OrNull(call.from);
  const toE164 = toE164OrNull(call.to);
  if (!fromE164 || !toE164) {
    markSeen(st, key, 'bad_number', { call_status: 'unparseable' });
    ctx.actions.push(['skipped_bad_number', call.from, call.to]);
    return null;
  }
  const phoneKey = digits11(fromE164);
  const calledDigits = digits11(toE164);

  // Answered (or still ringing / in progress) — record and ignore.
  // Only call_sec === 0 is a proven miss; anything else is not.
  if (call.callSec == null || call.callSec > 0) {
    markSeen(st, key, 'answered_or_other', { call_status: call.callSec == null ? 'unknown' : 'answered' });
    ctx.actions.push(['answered_or_other', fromE164, call.callSec]);
    return null;
  }

  // Skip list: Troy, Google Voice, Paula, our own Sam numbers,
  // and a number calling itself.
  if (EXCLUDED_DIGITS.has(phoneKey) || SAM_NUMBERS.some((n) => digits11(n) === phoneKey) || phoneKey === calledDigits) {
    markSeen(st, key, 'skipped_excluded', { reason: 'skip-list number' });
    ctx.actions.push(['skipped_excluded', fromE164, 'skip-list']);
    return null;
  }

  // DND — fail closed: an unreadable DND status is a skip.
  let dndRes;
  try {
    dndRes = await checkDnd(phoneKey, event);
  } catch (e) {
    markSeen(st, key, 'skipped_dnc', { reason: 'blocked-unverified', error: String((e && e.message) || e).slice(0, 120) });
    ctx.actions.push(['blocked_unverified', fromE164, 'dnd-check-failed']);
    ctx.log.push(`BLOCKED-UNVERIFIED: dnc check for ${fromE164} could not complete; treating as DNC, send skipped`);
    return null;
  }
  if (dndRes.dnd) {
    markSeen(st, key, 'skipped_dnc', { reason: dndRes.reason });
    ctx.actions.push(['skipped_dnc', fromE164, dndRes.reason]);
    return null;
  }

  // Verified buyer — fail closed on an unreadable map.
  try {
    const b = await checkBuyer(phoneKey, event);
    if (b.buyer) {
      markSeen(st, key, 'skipped_buyer', { buyerName: b.name });
      ctx.actions.push(['skipped_buyer', fromE164, b.name || 'verified-buyer']);
      return null;
    }
  } catch (e) {
    markSeen(st, key, 'skipped_buyer_unverified', { error: String((e && e.message) || e).slice(0, 120) });
    ctx.actions.push(['blocked_unverified', fromE164, 'buyer-check-failed']);
    ctx.log.push(`BLOCKED-UNVERIFIED: buyer check for ${fromE164} could not complete; send skipped`);
    return null;
  }

  // Already texted after the call (bot reply / human reply / native
  // text-back) — never double-text.
  if (await smsSentAfterCall(phoneKey, call.startedAtMs, event)) {
    markSeen(st, key, 'already_texted');
    ctx.actions.push(['already_texted', fromE164, 'outbound-after-call']);
    return null;
  }

  const caller = callerNameOf(dndRes.rec, dndRes.thread, fromE164);
  const item = {
    key, cdrId: call.id, phone: fromE164, caller,
    calledNumber: toE164, callTs: call.startedAtMs, queuedAt: nowMs,
  };

  if (ctx.sendsUsed >= MAX_SENDS_PER_RUN) {
    // Send budget spent: leave the call unmarked so the next run
    // picks it up. Do NOT mark seen, do NOT queue.
    ctx.actions.push(['deferred_budget', fromE164, 'send-cap-reached']);
    return null;
  }

  if (inWorkingHours(nowMs)) {
    try {
      const messageId = await sendTextBack(ctx, item);
      markSeen(st, key, 'sent', messageId ? { messageId } : {});
      ctx.sendsUsed += 1;
      ctx.actions.push([ctx.dryRun ? 'would_send' : 'sent', fromE164, caller]);
    } catch (e) {
      // Send failed: stay unmarked (discovery) so the next run
      // retries. The error is loud in the summary + log.
      ctx.actions.push(['send_error', fromE164, String((e && e.message) || e).slice(0, 150)]);
      ctx.log.push(`SEND-ERROR ${fromE164}: ${String((e && e.message) || e).slice(0, 200)}`);
    }
    return null;
  }

  // After hours: queue for 9:00 AM ET, never send now.
  if (!st.queue.some((q) => q.key === key)) {
    st.queue.push({ ...item, sendAt: nextWorkStartMs(nowMs) });
    ctx.log.push(`QUEUED (after hours): ${caller} (${fromE164}) -> sends at 9:00 AM ET`);
  }
  markSeen(st, key, 'queued');
  ctx.actions.push(['queued', fromE164, caller]);
  return null;
}

async function flushQueue(ctx) {
  const { st, nowMs, event } = ctx;
  if (!st.queue.length) return;
  if (!inWorkingHours(nowMs)) {
    ctx.log.push(`queue held: ${st.queue.length} waiting for 9:00 AM ET`);
    return;
  }
  const remaining = [];
  for (const q of [...st.queue].sort((a, b) => (a.callTs || 0) - (b.callTs || 0))) {
    // Re-check DND at send time (fail closed, same as discovery).
    let dndRes;
    try {
      dndRes = await checkDnd(digits11(q.phone), event);
    } catch (e) {
      ctx.actions.push(['queue_blocked_unverified', q.phone, 'dnd-check-failed']);
      ctx.log.push(`queue SKIP BLOCKED-UNVERIFIED: ${q.caller} (${q.phone})`);
      continue;
    }
    if (dndRes.dnd) {
      ctx.actions.push(['queue_skipped_dnc', q.phone, dndRes.reason]);
      continue;
    }
    try {
      const b = await checkBuyer(digits11(q.phone), event);
      if (b.buyer) {
        ctx.actions.push(['queue_skipped_buyer', q.phone, b.name || 'verified-buyer']);
        continue;
      }
    } catch (e) {
      ctx.actions.push(['queue_blocked_unverified', q.phone, 'buyer-check-failed']);
      continue;
    }
    if (await smsSentAfterCall(digits11(q.phone), q.callTs, event)) {
      ctx.actions.push(['queue_already_texted', q.phone, q.caller]);
      continue;
    }
    if (ctx.sendsUsed >= MAX_SENDS_PER_RUN) {
      remaining.push(q);
      ctx.actions.push(['queue_deferred_budget', q.phone, 'send-cap-reached']);
      continue;
    }
    try {
      const messageId = await sendTextBack(ctx, q);
      markSeen(st, q.key, 'sent_from_queue', messageId ? { messageId } : {});
      ctx.sendsUsed += 1;
      ctx.actions.push([ctx.dryRun ? 'queue_would_send' : 'sent_from_queue', q.phone, q.caller]);
    } catch (e) {
      ctx.actions.push(['queue_send_error', q.phone, String((e && e.message) || e).slice(0, 150)]);
      ctx.log.push(`queue SEND-ERROR ${q.phone}: ${String((e && e.message) || e).slice(0, 200)}`);
      remaining.push(q); // retry next run
    }
  }
  const flushed = st.queue.length - remaining.length;
  st.queue = remaining;
  if (flushed) ctx.log.push(`queue flushed: ${flushed} sent, ${remaining.length} remaining`);
}

// ---- run ----
async function run(nowMs, event, opts) {
  const o = opts || {};
  const env = o.env || readEnv();
  const dryRun = env.live !== true || o.dryRun === true;
  const apiKey = o.apiKey || process.env.TELNYX_API_KEY || '';

  if (!SAM_NUMBERS.length) {
    throw new Error('No Sam sender numbers configured (telnyx-lib carolina pool is empty) — refusing to run.');
  }

  const ss = makeStore(STORE_NAME, event);
  let st;
  try {
    st = await readStrict(ss, STATE_KEY);
    if (st.status === 'error') throw new Error('state store read failed');
    st = st.value || { seen_calls: {}, queue: [] };
  } catch (e) {
    // State unreadable = dedupe unknown = must not send anything.
    throw new Error('Missed-call state could not be loaded — refusing to run: ' + String((e && e.message) || e).slice(0, 150));
  }
  if (!st.seen_calls || typeof st.seen_calls !== 'object') st.seen_calls = {};
  if (!Array.isArray(st.queue)) st.queue = [];

  const ctx = {
    st, nowMs, event, dryRun,
    sendsUsed: 0, actions: [], log: [],
  };

  const inHours = inWorkingHours(nowMs);
  const nowEt = new Date(nowMs).toLocaleString('en-US', { timeZone: 'America/New_York' });
  ctx.log.push(`run start: ${nowEt} ET | working hours: ${inHours ? 'YES' : 'NO'} | dry_run=${dryRun}`);

  let cdrError = null;
  let cdrRows = 0;
  let calls = [];
  if (!apiKey) {
    // No key: CDR discovery is impossible, but the queue flush can
    // still run in dry-run (preview) — live sends would fail closed
    // per item inside sendSms anyway.
    cdrError = 'TELNYX_API_KEY is not configured — CDR discovery skipped.';
    ctx.log.push(cdrError);
  } else {
    try {
      const fetched = await fetchRecentCalls(nowMs, apiKey);
      calls = fetched.calls
        .filter((c) => c.direction === 'inbound')
        .filter((c) => SAM_NUMBERS.some((n) => digits11(n) === digits11(c.to)))
        .sort((a, b) => (a.startedAtMs || 0) - (b.startedAtMs || 0));
      cdrRows = fetched.calls.length;
      ctx.log.push(`CDR: ${fetched.calls.length} inbound rows in window, ${calls.length} to Sam numbers, ${fetched.pagesFetched} page(s)`);
    } catch (e) {
      cdrError = String((e && e.message) || e).slice(0, 200);
      ctx.log.push('CDR-ERROR: ' + cdrError + ' — discovery skipped, queue flush still runs.');
    }
  }

  for (const call of calls) {
    try {
      await processMissedCall(ctx, call);
    } catch (e) {
      ctx.log.push(`missed-call processing failed for ${call.id}, will retry next run: ${String((e && e.message) || e).slice(0, 150)}`);
    }
  }
  await flushQueue(ctx);

  const summary = {
    ok: true,
    kind: 'missed-call-texter',
    mode: dryRun ? 'test' : 'live',
    dryRun,
    inWorkingHours: inHours,
    nextWorkStart: new Date(nextWorkStartMs(nowMs)).toISOString(),
    cdrRows,
    cdrError,
    actions: ctx.actions,
    sent: ctx.actions.filter((a) => a[0] === 'sent' || a[0] === 'sent_from_queue').length,
    wouldSend: ctx.actions.filter((a) => a[0] === 'would_send' || a[0] === 'queue_would_send').length,
    queued: ctx.actions.filter((a) => a[0] === 'queued').length,
    skipped: ctx.actions.filter((a) => a[0].startsWith('skipped') || a[0].startsWith('blocked') || a[0] === 'already_texted' || a[0] === 'answered_or_other').length,
    queueDepth: st.queue.length,
    seenCount: Object.keys(st.seen_calls).length,
    log: ctx.log,
    ts: new Date(nowMs).toISOString(),
  };

  if (!dryRun) {
    st.lastRun = summary;
    await writeJson(ss, STATE_KEY, st);
  } else {
    ctx.log.push('DRY-RUN: no state written, nothing sent.');
  }
  for (const line of ctx.log) console.log('[cc-missed-call-texter] ' + line);
  return summary;
}

// ---- auth (same pattern as cc-workflow-tick.js) ----
function safeEqual(a, b) {
  const ba = Buffer.from(String(a), 'utf8');
  const bb = Buffer.from(String(b), 'utf8');
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}
function getHeader(event, name) {
  const wanted = String(name).toLowerCase();
  for (const bag of [event.headers, event.multiValueHeaders]) {
    if (!bag) continue;
    for (const k of Object.keys(bag)) {
      if (String(k).toLowerCase() === wanted) {
        const v = bag[k];
        return Array.isArray(v) ? v[0] : v;
      }
    }
  }
  return '';
}
function isScheduledInvocation(event) {
  if (String(getHeader(event, 'x-nf-event') || '').toLowerCase() !== 'schedule') return false;
  try {
    const body = JSON.parse(event.body || '');
    return !!(body && typeof body.next_run === 'string' && body.next_run);
  } catch (e) {
    return false;
  }
}

// ---- handler ----
async function handle(event, depsIn) {
  const d = depsIn || {};
  const env = d.env || readEnv();
  const nowMs = d.now ? d.now() : Date.now();
  if (d.storeFactory !== undefined) deps.storeFactory = d.storeFactory;
  if (d.fetchImpl !== undefined) deps.fetchImpl = d.fetchImpl;
  if (d.sendSms !== undefined) deps.sendSms = d.sendSms;
  const secret = process.env.CC_TICK_SECRET;
  if (!secret) {
    return json(503, { error: 'CC_TICK_SECRET is not configured — missed-call texter endpoint disabled.' });
  }
  const provided = getHeader(event, 'x-cc-tick-secret');
  const authed = (provided && safeEqual(provided, secret)) || isScheduledInvocation(event);
  if (!authed) {
    return json(401, { error: 'Unauthorized.' });
  }

  const qs = (event && event.queryStringParameters) || {};
  if (event.httpMethod === 'GET' && qs.action === 'status') {
    let st = null;
    try {
      const ss = makeStore(STORE_NAME, event);
      const r = await readStrict(ss, STATE_KEY);
      st = r.value;
    } catch (e) { /* status reports what it can */ }
    return json(200, {
      kind: 'missed-call-texter',
      mode: env.live ? 'live' : 'test',
      dryRun: !env.live,
      inWorkingHours: inWorkingHours(nowMs),
      nextWorkStart: new Date(nextWorkStartMs(nowMs)).toISOString(),
      samNumbers: SAM_NUMBERS,
      textBack: TEXT_BACK_MESSAGE,
      queueDepth: st && Array.isArray(st.queue) ? st.queue.length : 0,
      seenCount: st && st.seen_calls ? Object.keys(st.seen_calls).length : 0,
      lastRun: (st && st.lastRun) || null,
    });
  }
  if (event.httpMethod !== 'POST') return json(405, { error: 'Method not allowed.' });

  let body = {};
  try {
    body = JSON.parse(event.body || '{}');
  } catch (e) {
    return json(400, { error: 'Invalid JSON body.' });
  }
  try {
    const summary = await run(nowMs, event, {
      env,
      apiKey: d.apiKey,
      dryRun: body.dry_run === true,
    });
    return json(200, summary);
  } catch (e) {
    return json(500, { error: String((e && e.message) || e) });
  }
}

exports.handler = async (event) => {
  try {
    return await handle(event, {});
  } catch (e) {
    return json(500, { error: 'Unexpected error — nothing was texted.' });
  }
};
exports._test = {
  handle,
  run,
  readEnv,
  inWorkingHours,
  nextWorkStartMs,
  etParts,
  normalizeCdrRow,
  checkDnd,
  checkBuyer,
  smsSentAfterCall,
  lastManualAtOf,
  TEXT_BACK_MESSAGE,
  SAM_NUMBERS,
  EXCLUDED_DIGITS,
  MAX_SENDS_PER_RUN,
  setStoreFactory(fn) {
    deps.storeFactory = fn || null;
  },
  setFetchImpl(fn) {
    deps.fetchImpl = fn || null;
  },
  setSendSms(fn) {
    deps.sendSms = fn || null;
  },
};
