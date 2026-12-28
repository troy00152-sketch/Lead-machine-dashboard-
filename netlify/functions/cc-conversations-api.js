// netlify/functions/cc-conversations-api.js
// Authenticated API behind the standalone Command Center's Conversations
// screen (Phase 2/4 of the HighLevel mirror build). Reads and writes the
// 'cc-conversations' Blobs store maintained by telnyx-webhook.js.
//
// Routing (same action pattern as the other dashboard functions):
//   GET  ?action=threads[&market=indianapolis]   thread list (index),
//                                                newest activity first
//        Pagination (Dec 4, 2026 — Conversations speed): the list
//        outgrew its tuning (519 threads when R2 was sized, 2,058+
//        by Dec 3), so a full-list enrich no longer fits the 6 s
//        deadline. ?limit= (default 50, max 5000) pages the list;
//        ?cursor= (the previous page's nextCursor) resumes it;
//        ?sort= latest-all (default) | oldest-all | latest-manual |
//        oldest-manual picks the server order. The slice happens
//        BEFORE enrichment, so a page costs ~50 enrollment reads.
//        count / unreadTotal / unreadThreads are the FULL filtered
//        totals; listVersion is a cheap hash of the full filtered
//        list so the 10 s tick can skip a re-render when nothing
//        changed. Dialer + Contacts fetch the whole list with an
//        explicit large limit (they merge by phone); they loop pages
//        via nextCursor.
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
//                                                failed. An optional
//                                                body.from passes through
//                                                to sendSms (the composer
//                                                "Texting from" number);
//                                                when absent the server
//                                                picks the sender. The
//                                                stored message carries
//                                                kind:'manual' — the
//                                                "Manual Messages" sort
//                                                reads it (lastManualAt)
//   POST {action:'note', phone, body}            internal comment: appends
//                                                {kind:'note', body, at,
//                                                via:'manual'} to the
//                                                thread. Sends nothing,
//                                                bumps no unread, changes
//                                                no preview (saveThread
//                                                skips kind 'note' for
//                                                the preview). A phone
//                                                with no thread gets
//                                                {ok:false, error:'No
//                                                thread for this
//                                                number.'} — a note
//                                                never creates a thread
//   POST {action:'delete-thread', phone}         delete the thread
//                                                record AND its index
//                                                entry (never the
//                                                enrollment/contact)
//   POST {action:'archive-thread', phone,        set thread.archived +
//         archived:true/false}                   mirror it onto the
//                                                index entry
//   GET  ?action=threads[&includeArchived=1]     archived threads are
//                                                EXCLUDED by default;
//                                                includeArchived=1
//                                                includes them. The
//                                                single thread action
//                                                still returns an
//                                                archived thread.
//   GET  ?action=thread&phone=...                also attaches
//                                                `opportunity` (the
//                                                contact's row from the
//                                                live cc-data
//                                                getOpportunities feed,
//                                                or null — the local
//                                                'cc-opportunities'
//                                                store is NOT read: the
//                                                board never reads it
//                                                and nothing writes it)
//                                                every index entry
//                                                carries `lastManualAt`
//                                                (ms epoch of the last
//                                                manual outbound, 0
//                                                when none)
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
const staleTrio = require('./cc-stale-trio');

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
const BELL_DISMISSED_KEY = 'bell-dismissed';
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
// Credit diet (Dec 10, 2026): ETag/304 for cacheable aggregates.
// private + max-age=0 + must-revalidate: Troy's browser always asks,
// the server answers 304 with no body when nothing changed — never
// a stale screen, just no re-sent payload. Auth runs before this.
function okEtag(event, obj, etag) {
  const h = (event && event.headers) || {};
  const inm = h['if-none-match'] || h['If-None-Match'] || '';
  const headers = { ...JSON_HEADERS, 'Cache-Control': 'private, max-age=0, must-revalidate', ETag: etag };
  if (inm && inm === etag) return { statusCode: 304, headers, body: '' };
  return { statusCode: 200, headers, body: JSON.stringify(obj) };
}
let statsMemCache = null; // {date, savedAt, payload} — warm-instance stats
const STATS_TTL_MS = 180000; // Troy, Dec 10: a few minutes is fine for aggregate counts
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
function namedStore(event, name) {
  if (!blobs) throw new Error('The @netlify/blobs module is not installed.');
  try { if (typeof blobs.connectLambda === 'function') blobs.connectLambda(event); } catch (e) { /* best-effort */ }
  return blobs.getStore(name);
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
// ---- snippets + trigger links (Dec 1, 2026 — one-clean-fix) ----
// Snippets: HighLevel exposes NO snippet read path (zero snippet
// operations in the 625-op catalog; Nov 28 capture: BROWSER-ONLY),
// so bodies live in a CC Blobs store, seeded with the 23 names
// copied verbatim from live HL — bodies EMPTY, never invented —
// until the one-time copy pass from the HL Snippets tab fills them.
// Trigger Links: the HL API DOES have a read/write path
// (GET/POST /links/, GET /links/search, GET /links/id/{id},
// PUT/DELETE /links/{id}); the CC reads and writes HL links
// directly — no CC redirect is invented, because a CC redirect
// would not log to the HL timeline or fire HL workflows.
const SNIPPETS_STORE_NAME = 'cc-snippets';
const SNIPPETS_KEY = 'snippets';
const TRIGGER_LINKS_STORE_NAME = 'cc-trigger-links';
const TRIGGER_LINKS_SEEN_KEY = 'seen';
const SNIPPET_SEED_NAMES = ['Appt - Confirm', 'Appt - Reminder', 'Appt - Reschedule', 'Blast - Carolina', 'Blast - Cleveland', 'Blast - Indianapolis', 'Blast - Jacksonville', 'Blast - Kansas City', 'Callback request', 'Check-in - General', 'Do you have any promotions?', 'Do you offer consultations?', 'Follow-up - Bump', 'Follow-up - Check-in', 'Follow-up - Last try', 'Not interested', 'Seller Intro - Direct', 'Seller Intro - Drive-by', 'Seller Intro - Local', 'Seller Intro - Numbers', 'Seller Intro - Soft', 'Thank you', 'Wrong number'];
const SNIPPET_SEED_DATE = '2026-12-01';
function snippetsStore(event) {
  if (storeFactory) return storeFactory();
  if (!blobs) throw new Error('The @netlify/blobs module is not installed.');
  try {
    if (typeof blobs.connectLambda === 'function') blobs.connectLambda(event);
  } catch (e) { /* best-effort */ }
  return blobs.getStore(SNIPPETS_STORE_NAME);
}
function triggerLinksStore(event) {
  if (storeFactory) return storeFactory();
  if (!blobs) throw new Error('The @netlify/blobs module is not installed.');
  try {
    if (typeof blobs.connectLambda === 'function') blobs.connectLambda(event);
  } catch (e) { /* best-effort */ }
  return blobs.getStore(TRIGGER_LINKS_STORE_NAME);
}
function hlLocationId() {
  if (process.env.HL_LOCATION_ID) return String(process.env.HL_LOCATION_ID).trim();
  try {
    const lc = require('./lib-client');
    if (lc && typeof lc.defaultLocationId === 'function') return lc.defaultLocationId();
  } catch (e) { /* fall through */ }
  return 'krKoHLudPnn7nT0DPtwa';
}
// HL /links/* fetch (same pattern as cc-data.js hlFetch: Bearer
// HL_API_TOKEN, browser User-Agent to bypass Cloudflare 403s).
// Version 2021-07-28 first (the v2 default for /links); a 400
// retries once on 2021-04-15. Test override via _test.setLinksFetch.
const HL_LINKS_BASE = 'https://services.leadconnectorhq.com';
let linksFetchImpl = null;
async function hlFetchLinks(path, opts) {
  if (linksFetchImpl) return linksFetchImpl(path, opts);
  const token = String(process.env.HL_API_TOKEN || '').trim();
  if (!token) throw new Error('HL_API_TOKEN not set');
  const o = opts || {};
  const method = o.method || 'GET';
  const versions = ['2021-07-28', '2021-04-15'];
  let lastErr = null;
  for (const version of versions) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20000);
    try {
      const res = await fetch(HL_LINKS_BASE + path, {
        method,
        signal: controller.signal,
        headers: {
          'Authorization': 'Bearer ' + token,
          'Version': version,
          'Content-Type': 'application/json',
          'Accept': 'application/json',
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        },
        ...(o.body ? { body: JSON.stringify(o.body) } : {}),
      });
      const text = await res.text().catch(() => '');
      let data = null;
      try { data = text ? JSON.parse(text) : null; } catch (e) { /* non-JSON body */ }
      if (!res.ok) {
        const err = new Error(`HL ${res.status}: ${(data && data.message) || text.slice(0, 150)}`);
        if (res.status === 400 && version === versions[0]) { lastErr = err; continue; }
        throw err;
      }
      return data;
    } catch (e) {
      if (e && /HL 400/.test(String(e.message || '')) && version === versions[0]) { lastErr = e; continue; }
      throw e;
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr || new Error('HL links request failed');
}
// Map one live HL link to the CC table shape. The catalog projection
// returns name / redirectTo (the DESTINATION) / fieldKey; whether
// the object also carries a clickable trigger URL or a date field is
// unverified (live account holds zero links as of Dec 1, 2026) — so
// triggerUrl and dateAdded are taken from the object ONLY when
// present, never fabricated from fieldKey. Date Added falls back to
// the first-seen cache below.
function mapHlLink(link, seenAt) {
  const l = link || {};
  const triggerUrl = l.url || l.triggerUrl || l.trackingUrl || l.shortUrl || null;
  const dateAdded = l.dateAdded || l.createdAt || l.created_at || seenAt || null;
  return {
    id: String(l.id || ''),
    name: String(l.name || ''),
    redirectTo: String(l.redirectTo || l.redirect_url || ''),
    triggerUrl: triggerUrl ? String(triggerUrl) : null,
    fieldKey: String(l.fieldKey || l.field_key || ''),
    dateAdded,
  };
}

// cc-opportunities store (Dec 1, 2026 — Conversations parity,
// REVISED per S2, Dec 1): NOT used. The local 'cc-opportunities'
// Blobs store (CcClient OPP_STORE) exists, but the Pipeline board
// never reads it and nothing writes to it — it holds no deals.
// The thread action reads the LIVE HighLevel feed instead, through
// cc-data's own handler (see loadOpportunity below).
async function readJson(s, key) {
  try {
    const v = await s.get(key, { type: 'json' });
    return v && typeof v === 'object' ? v : null;
  } catch (e) {
    return null;
  }
}
// Bounded-concurrency map (Dec 2, 2026 — R2 feed fix): the threads /
// stats / search actions used to run their store reads in SEQUENTIAL
// batches of 10, so at production Blobs latency (~200 ms/round-trip)
// a 519-thread list took 11+ s and Netlify killed the function at
// the 10 s synchronous limit — the Conversations feed never resolved
// (empty list, stats stuck at "…"). Parallel batches of 50 cut the
// same work to ~2 s. A rejected item resolves to null (fail-soft),
// never aborts the batch.
async function pmap(items, concurrency, fn) {
  const list = Array.isArray(items) ? items : [];
  const out = new Array(list.length);
  let next = 0;
  const workers = [];
  const n = Math.max(1, Math.min(concurrency || 10, list.length || 1));
  for (let w = 0; w < n; w++) {
    workers.push((async () => {
      for (;;) {
        const i = next++;
        if (i >= list.length) return;
        try { out[i] = await fn(list[i], i); } catch (e) { out[i] = null; }
      }
    })());
  }
  await Promise.all(workers);
  return out;
}
// Race a promise against a wall-clock deadline (Dec 2, 2026 — R2):
// resolves { timedOut: true } instead of hanging the invocation.
// Callers return a degraded-but-real answer (unenriched list, stale
// stats cache) rather than letting Netlify kill the function at 10 s.
function withDeadline(promise, ms) {
  let timer = null;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve({ timedOut: true }), ms);
  });
  return Promise.race([promise.then((v) => ({ timedOut: false, value: v })), timeout])
    .finally(() => { if (timer) clearTimeout(timer); });
}

// ---- threads pagination (Dec 4, 2026 — Conversations speed) ----
// The list page the Conversations screen renders: 50 rows by
// default, sliced BEFORE enrichment, so the page costs ~50 Blobs
// reads instead of one per thread in the whole store.
const THREADS_SORTS = new Set(['latest-all', 'oldest-all', 'latest-manual', 'oldest-manual']);
function threadSortValue(t, sortMode) {
  if (sortMode === 'latest-manual' || sortMode === 'oldest-manual') {
    return (t.lastManualAt || 0) || (t.lastAt || 0);
  }
  return t.lastAt || 0;
}
function compareThreadsForSort(a, b, sortMode) {
  const dir = sortMode.indexOf('oldest') === 0 ? 1 : -1; // oldest-* sorts ascending
  const av = threadSortValue(a, sortMode);
  const bv = threadSortValue(b, sortMode);
  if (av !== bv) return dir === -1 ? (bv - av) : (av - bv);
  if (a.key === b.key) return 0;
  // Deterministic tie-break in the same direction as the sort, so a
  // cursor taken from the page edge always resumes past it.
  return dir === -1 ? (a.key < b.key ? 1 : -1) : (a.key < b.key ? -1 : 1);
}
function encodeThreadsCursor(sortVal, key) {
  return Buffer.from(JSON.stringify([sortVal, key]), 'utf8').toString('base64url');
}
function decodeThreadsCursor(raw) {
  if (raw == null || raw === '') return null;
  try {
    const parsed = JSON.parse(Buffer.from(String(raw), 'base64url').toString('utf8'));
    if (!Array.isArray(parsed) || parsed.length !== 2) return null;
    if (typeof parsed[0] !== 'number' || !Number.isFinite(parsed[0])) return null;
    if (typeof parsed[1] !== 'string' || !parsed[1]) return null;
    return { a: parsed[0], k: parsed[1] };
  } catch (e) {
    return null;
  }
}
// Cheap change detector for the 10 s tick: a 32-bit FNV-1a hash over
// the filtered list's (key, lastAt, unread, lastStatus, archived).
// In-memory only — no store reads — so the tick can learn "nothing
// changed" from a page-1 fetch without re-rendering. Any new message,
// status flip, unread change, archive or delete moves the hash.
function listVersionOf(list) {
  let h = 0x811c9dc5;
  for (const t of list) {
    const s = String(t.key || '') + '|' + String(t.lastAt || 0) + '|' + String(t.unread || 0) + '|' + String(t.lastStatus || '') + '|' + (t.archived ? '1' : '0') + ';';
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
  }
  return ('0000000' + (h >>> 0).toString(16)).slice(-8);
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
  return { phone: '+' + key, key, name: '', market: '', unread: 0, updatedAt: 0, archived: false, messages: [] };
}
async function saveThread(s, thread, opts) {
  // Merge-atomic (§3): re-read immediately before writing and union
  // messages by id, so a concurrent writer's messages (e.g. a webhook
  // inbound landing while the operator sends) are never wiped by this
  // write. In-memory entries win on an id conflict; dnd is OR (a seal
  // is never unwritten here). `unread` is MAXED — a concurrent bump
  // (an inbound landing while this write was in flight) is never
  // wiped. The ONE exception is the thread action marking read: it
  // passes { markRead: true } and writes 0 explicitly, after the max.
  let fresh = await readJson(s, thread.key);
  // REFUSE TO SHRINK (Dec 13, 2026 — buyer inbound wipe).
  if (!fresh && (!Array.isArray(thread.messages) || thread.messages.length === 0)
      && ((Array.isArray(thread.botLog) && thread.botLog.length) || thread.updatedAt)) {
    for (let i = 0; i < 3 && !fresh; i++) { await new Promise((r) => setTimeout(r, 150)); fresh = await readJson(s, thread.key); }
    if (!fresh) {
      console.error('[cc-conversations-api] saveThread aborted for ' + thread.key + ': empty in-memory thread, stored record unreadable (lag) — refusing to shrink');
      return { aborted: true, reason: 'refuse-to-shrink' };
    }
  }
  if (fresh && Array.isArray(fresh.messages)) {
    const byId = new Map();
    for (const m of fresh.messages) if (m && m.id) byId.set(m.id, m);
    for (const m of thread.messages) if (m && m.id) byId.set(m.id, m);
    const tripleOf = (m) => (m.dir || '') + '|' + (m.at || '') + '|' + String(m.body || '');
    // Dec 1, 2026 (status truth — pending-ghost fix): the manual
    // send stores the message first under a 'pending-*' id, then
    // renames it to the real Telnyx id after the send lands. The
    // id-based union above keeps BOTH — a stale 'queued' ghost
    // bubble beside the real sent message, forever. A stored
    // 'pending-*' entry whose (dir|at|body|to) matches an
    // in-memory message carrying a real id IS that message before
    // its rename: drop the ghost. The four-field match (same send
    // instant + same body + same recipient) is what makes this
    // safe — a genuinely different pending message never shares
    // all four. A failed send keeps its pending id (no rename), so
    // its record is never dropped by this. This also heals ghosts
    // already stored: the next save of the thread (e.g. opening it)
    // drops them. (The bot hook's sendReply renames the same way;
    // its own saveThread copy needs the identical fix — flagged to
    // the Wilson fix, not changed here: bot reply logic is out of
    // this fix's scope.)
    const realKeys = new Set();
    for (const m of thread.messages) {
      if (m && m.id && !String(m.id).startsWith('pending-')) realKeys.add(tripleOf(m) + '|' + String(m.to || ''));
    }
    for (const [id, m] of [...byId.entries()]) {
      if (String(id).startsWith('pending-') && realKeys.has(tripleOf(m) + '|' + String(m.to || ''))) byId.delete(id);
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
    if (fresh.dnd === true) thread.dnd = true;
    thread.updatedAt = Math.max(fresh.updatedAt || 0, thread.updatedAt || 0);
    thread.bellDismissedThrough = Math.max(Number(fresh.bellDismissedThrough)||0, Number(thread.bellDismissedThrough)||0) || undefined;
    if (opts && opts.markRead) thread.unread = 0;
    else thread.unread = Math.max(fresh.unread || 0, thread.unread || 0);
    if (!thread.phone && fresh.phone) thread.phone = fresh.phone;
    if (!thread.market && fresh.market) thread.market = fresh.market;
    if (!thread.name && fresh.name) thread.name = fresh.name;
    if (!thread.address1 && (fresh.address1 || fresh.address)) thread.address1 = fresh.address1 || fresh.address;
    if (!thread.apn && fresh.apn) thread.apn = fresh.apn;
    if (!thread.ourNumber && fresh.ourNumber) thread.ourNumber = fresh.ourNumber;
    // Dec 1, 2026 (archive): a stored archived flag survives a
    // save that never set it — but an EXPLICIT in-memory value
    // always wins, so an unarchive is never undone by the re-read
    // (an OR here would re-archive every unarchive).
    if (thread.archived == null && fresh.archived != null) thread.archived = fresh.archived;
  }
  await writeJson(s, thread.key, thread);
  const idx = await loadIndex(s);
  idx.threads[thread.key] = indexEntryFor(thread);
  idx.updatedAt = Date.now();
  await writeJson(s, INDEX_KEY, idx);
}

// One index entry for one thread record — the shape every reader
// (threads list, stats scan, search) depends on. Shared by saveThread
// and the R3 rebuild below so a rebuilt index is byte-identical in
// shape to a normally-written one.
function indexEntryFor(thread) {
  // The list preview is a TEXT preview: a Sam note / draft suggestion
  // (kind 'note' / 'suggestion') is never the preview — the last real
  // message is, even when a note is newer.
  let last = null;
  for (let i = (thread.messages || []).length - 1; i >= 0; i--) {
    const m = thread.messages[i];
    if (m && m.kind !== 'note' && m.kind !== 'suggestion' && m.kind !== 'dnd-event') {
      last = m;
      break;
    }
  }
  return {
    phone: thread.phone,
    name: thread.name || '',
    address1: thread.address1 || thread.address || '',
    city: thread.city || '',
    state: thread.state || '',
    apn: thread.apn || '',
    market: thread.market || '',
    preview: last ? previewText(last.body, 120) : '',
    lastAt: last ? last.at : thread.updatedAt || 0,
    lastDir: last ? last.dir : null,
    lastStatus: last ? (last.status || '') : '',
    // Dec 1, 2026 — Conversations parity ("Manual Messages" sort):
    // ms epoch of the thread's last MANUAL outbound (kind 'manual'),
    // else 0. Every index writer carries the same line, computed
    // from its own thread.messages by lastManualAtOf below.
    lastManualAt: lastManualAtOf(thread.messages),
    // Dec 1, 2026 — Conversations parity (HL Archive): mirrored
    // here so the threads list can exclude archived threads
    // without loading every record.
    archived: thread.archived === true,
    bellDismissedThrough: Number(thread.bellDismissedThrough) || 0,
    unread: thread.unread || 0,
  };
}

// Dec 2, 2026 — R3, the live root-cause fix. The Dec 2 9:07 AM live
// verification showed the feed returning 0 threads while sends kept
// flowing — R2's parallelization had fixed the 10 s hang and
// unmasked the layer underneath: `loadIndex` reads a single key
// ('index'), and readJson returns null on ANY read failure, so a
// missing/corrupt/unreadable index reads as an EMPTY store and every
// reader (threads, stats, search) answers with nothing. The thread
// records themselves are the truth — they are still in the store,
// keyed by phone digits — so when the index comes back empty, rebuild
// it from the records instead of reporting an empty business:
//   1. list the store keys (a different Blobs API path from the
//      failed key read, so a bad index doc does not block it),
//   2. load the digit-keyed thread records (pmap-50, 6 s deadline —
//      the same degraded shape as the threads action),
//   3. rebuild + persist the index, and return it.
// A store with genuinely no threads rebuilds to empty (correct).
// A store without list() (older fakes) cannot rebuild — returns the
// empty index unchanged, never throws. Capped at 1000 records so a
// runaway store cannot blow the function budget; `truncated` says so.
async function rebuildIndexFromRecords(s) {
  const empty = { updatedAt: 0, threads: {} };
  if (!s || typeof s.list !== 'function') return { index: empty, rebuilt: false, rebuiltCount: 0, truncated: false };
  let listed = null;
  try {
    listed = await s.list();
  } catch (e) {
    console.error('[cc-conversations-api] index rebuild: store list failed:', String((e && e.message) || e).slice(0, 150));
    return { index: empty, rebuilt: false, rebuiltCount: 0, truncated: false };
  }
  const blobs = (listed && Array.isArray(listed.blobs)) ? listed.blobs : [];
  const keys = blobs.map((b) => (b && b.key) || '').filter((k) => /^\d{10,11}$/.test(k));
  const truncated = keys.length > 1000;
  const take = keys.slice(0, 1000);
  const loaded = await withDeadline(pmap(take, 50, (key) => loadThread(s, key)), 6000);
  const threads = {};
  let count = 0;
  const records = (loaded && !loaded.timedOut && Array.isArray(loaded.value)) ? loaded.value : [];
  for (let i = 0; i < take.length; i++) {
    const t = records[i];
    if (!t || !Array.isArray(t.messages) || !t.messages.length) continue;
    t.key = take[i];
    threads[take[i]] = indexEntryFor(t);
    count += 1;
  }
  const index = { updatedAt: Date.now(), threads };
  try {
    await writeJson(s, INDEX_KEY, index);
  } catch (e) {
    console.error('[cc-conversations-api] index rebuild: persisting the rebuilt index failed:', String((e && e.message) || e).slice(0, 150));
  }
  console.error('[cc-conversations-api] index rebuilt from records: ' + count + ' threads' + (truncated ? ' (truncated at 1000)' : ''));
  return { index, rebuilt: true, rebuiltCount: count, truncated };
}

// Index read for the READ actions (threads / stats / search): the
// plain index when it has entries, the rebuilt one when it is empty.
// The `diag` rides the response so the page (and the Netlify logs)
// can say WHY the list is what it is, instead of a bare 0.
async function loadIndexWithRebuild(s) {
  const idx = await loadIndex(s);
  const count = Object.keys(idx.threads || {}).length;
  if (count > 0) return { index: idx, diag: { indexCount: count, rebuilt: false, rebuiltCount: 0, truncated: false } };
  const r = await rebuildIndexFromRecords(s);
  const rebuiltCount = Object.keys(r.index.threads || {}).length;
  return { index: r.index, diag: { indexCount: count, rebuilt: r.rebuilt, rebuiltCount, truncated: r.truncated } };
}

// Calendar date (YYYY-MM-DD) of a timestamp in America/New_York — the
// "today" the Conversations header cards count against.
// Dec 2, 2026 — R3: a message with a missing/invalid `at` used to
// throw RangeError ("Invalid time value") out of Intl.format, which
// rejected the whole stats scan promise — one corrupt record killed
// every header card and the Analytics tab. An unparseable timestamp
// is not a date: return '' and let the caller skip the message.
function etDateString(ts) {
  // Number(null) and Number('') are both 0 — without this guard a
  // missing timestamp formats as 1969-12-31 and counts as a real
  // message date. null / undefined / '' are not dates.
  if (ts === null || ts === undefined || ts === '') return '';
  // Dec 19, 2026 (SMS daily-count audit): some departments stamp
  // ISO strings (contract signing), most stamp epoch ms. Number(ISO)
  // is NaN, so ISO-stamped sends silently fell out of "today".
  let ms = Number(ts);
  if (!Number.isFinite(ms) && typeof ts === 'string') ms = Date.parse(ts);
  if (!Number.isFinite(ms)) return '';
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/New_York',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date(ms));
  } catch (e) {
    return '';
  }
}

// ---- SMS daily census (Dec 19, 2026 — "63 sent today" audit) ----
// One reconciled count of today's outbound SMS, Eastern window.
// Departments that write into cc-conversations are classified by
// kind/via; buyer blast + contract signing keep their own stores
// and are folded in by the stats action as department totals.
// Rules: accepted = Telnyx took it (status sent|delivered);
// delivered is the confirmed subset; queued/pending/sending =
// not yet accepted; failed/undelivered = carrier/provider failure;
// any other outbound status is UNKNOWN — counted in
// completeness.unknownStatus and flagged incomplete, never
// silently dropped or guessed into sent. Duplicate message ids
// (merge-atomic unions can carry the same record twice across
// threads) count ONCE. Notes/suggestions/DND events are not SMS.
const SMS_DEPT_BY_KIND = {
  'first-text': 'workflow', 'follow-up': 'workflow',
  manual: 'manual', 'revival-nurture': 'revival',
  'missed-call-texter': 'missed-call',
};
function smsDepartmentOf(m) {
  if (m && m.via === 'bot') return 'amber';
  // Kindless outbound = legacy engine first text (pre-Dec 18 stamp);
  // manual/bot/revival/missed-call all carry kind or via.
  return SMS_DEPT_BY_KIND[(m && m.kind) || ''] || 'workflow';
}
function emptySmsBucket() {
  return { sent: 0, delivered: 0, awaiting: 0, queued: 0, failed: 0, replies: 0, attempts: 0 };
}
function smsDailyCensus(threads, today) {
  const perMarket = {}, perDepartment = {}, totals = emptySmsBucket(), workflowByMarket = {};
  const completeness = { duplicatesSkipped: 0, unknownStatus: 0, missingTimestamp: 0, threadsScanned: 0 };
  const seen = new Set();
  const bucket = (obj, k) => obj[k] || (obj[k] = emptySmsBucket());
  for (const thread of threads || []) {
    if (!thread || !Array.isArray(thread.messages)) continue;
    completeness.threadsScanned += 1;
    for (const m of thread.messages) {
      if (!m || m.kind === 'note' || m.kind === 'suggestion' || m.kind === 'dnd-event') continue;
      if (m.channel && m.channel !== 'sms') continue;
      const d = etDateString(m.at);
      if (!d) { if (m.dir === 'out') completeness.missingTimestamp += 1; continue; }
      if (d !== today) continue;
      const id = m.id ? 'id:' + m.id
        : 'fb:' + (thread.key || thread.phone || '') + '|' + m.at + '|' + (m.dir || '') + '|' + String(m.body || '').slice(0, 80);
      if (seen.has(id)) { completeness.duplicatesSkipped += 1; continue; }
      seen.add(id);
      const market = bucket(perMarket, thread.market || 'unknown');
      if (m.dir === 'in') { market.replies += 1; totals.replies += 1; continue; }
      if (m.dir !== 'out') { completeness.unknownStatus += 1; continue; }
      const dept = bucket(perDepartment, smsDepartmentOf(m));
      const st = String(m.status || '').toLowerCase();
      let field = null;
      if (st === 'delivered') field = 'delivered';
      else if (st === 'sent') field = 'awaiting';
      else if (st === 'queued' || st === 'pending' || st === 'sending') field = 'queued';
      else if (st === 'failed' || st === 'undelivered' || st === 'error') field = 'failed';
      if (!field) { completeness.unknownStatus += 1; continue; }
      for (const b of [market, dept, totals]) {
        b[field] += 1;
        if (field === 'delivered' || field === 'awaiting') b.sent += 1;
        if (field === 'queued') b.awaiting += 1; // awaiting confirmation incl. queued (Dec 10)
      }
      if (smsDepartmentOf(m) === 'workflow') {
        const w = bucket(workflowByMarket, thread.market || 'unknown');
        w[field] += 1;
        if (field === 'delivered' || field === 'awaiting') w.sent += 1;
      }
    }
  }
  for (const obj of [perMarket, perDepartment]) {
    for (const b of Object.values(obj)) b.attempts = b.sent + b.failed + b.queued;
  }
  totals.attempts = totals.sent + totals.failed + totals.queued;
  completeness.complete = completeness.unknownStatus === 0 && completeness.missingTimestamp === 0;
  for (const b of Object.values(workflowByMarket)) b.attempts = b.sent + b.failed + b.queued;
  return { perMarket, perDepartment, totals, completeness, workflowByMarket };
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

// Last MANUAL outbound timestamp (Dec 1, 2026 — Conversations
// parity, "Manual Messages" sort): the newest message with
// dir 'out' AND kind 'manual' — the kind the Conversations
// composer stamps on a human send (the send action below). Bot
// replies carry via 'bot' and no kind; engine first texts carry
// neither kind nor via; the missed-call text-back carries kind
// 'missed-call-texter' on its summary, not on the message —
// none of them count. 0 when the thread has no manual outbound.
// Kind conventions found Dec 1 (no writer distinguished manual
// sends before this pass):
//   cc-bot-hook.js sendReply ......... no kind, via 'bot'
//   cc-workflow-engine.js first text . no kind, no via
//   cc-conversations-api.js composer . kind 'manual' (this pass)
//   cc-client.js sendSms ............ no kind, via 'bot'
//   cc-missed-call-texter.js ........ no kind on the message
//   cc-enroll-api.js notes ........... kind 'note'
// Legacy composer sends (pre-pass, no kind) read 0 — they cannot
// be told apart from legacy engine first texts, and guessing
// would mis-sort the list. The same helper shape is duplicated
// in every other index writer (telnyx-webhook, cc-bot-hook,
// cc-workflow-engine, cc-sam-store, cc-client,
// cc-missed-call-texter, cc-mirror-import, cc-enroll-api),
// like previewText — duplicated, not imported.
function lastManualAtOf(messages) {
  let at = 0;
  for (const m of messages || []) {
    if (m && m.dir === 'out' && m.kind === 'manual' && typeof m.at === 'number' && m.at > at) at = m.at;
  }
  return at;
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
/* Round7 search (Terry Jackson unsearchable by name): token match
   (every query token in haystack, punctuation/order-proof) + direct
   enrollment scan. Index name is '' for most threads and enriching
   ALL entries timed out at 6s before reaching recent sellers. */
function searchTokens(q) {
  return String(q || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(/\s+/).filter(Boolean);
}
function searchHayHit(hay, rawQ) {
  const h = ' ' + String(hay || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').replace(/\s+/g, ' ').trim() + ' ';
  const toks = searchTokens(rawQ);
  if (!toks.length) return false;
  if (h.indexOf(' ' + toks.join(' ') + ' ') !== -1) return true;
  return toks.every((t) => h.indexOf(t) !== -1);
}
/* Strong name hit (Dec 17 Apasra/Ya Chen full-name misses): the
   query is the person's name — exact phrase, or every token a
   WHOLE word of the name in any order ("Hayes, Apasra",
   "Apasra M Hayes"), or one token that is a whole name word /
   name-word prefix ("Apasra", "Ya"). Substring-only token hits
   are WEAK: "Ya Chen" substring-matches "Yasmin Cheney" (ya in
   yasmin, chen in cheney) and the old first-hit stop ended the
   scan there, so the real Ya Chen later in the store was never
   reached. Only a strong hit may stop the scan early. */
function searchStrongName(name, rawQ) {
  const toks = searchTokens(rawQ);
  if (!toks.length || toks.some((t) => /\d/.test(t))) return false;
  const words = searchTokens(name);
  if (!words.length) return false;
  if (words.join(' ').indexOf(toks.join(' ')) !== -1 &&
      (' ' + words.join(' ') + ' ').indexOf(' ' + toks.join(' ') + ' ') !== -1) return true;
  if (toks.every((t) => words.includes(t))) return true;
  return toks.length === 1 && toks[0].length >= 2 &&
    words.some((w) => w.startsWith(toks[0]));
}
async function searchEnrollmentsByName(event, rawQ, entriesByKey) {
  const out = [];
  try {
    const es = enrollStore(event);
    if (!es || typeof es.list !== 'function') return out;
    const listed = await es.list();
    let keys = ((listed && listed.blobs) || []).map((b) => (b && b.key) || '')
      .filter((k) => /^\d{10,11}$/.test(k));
    /* Round8 Terry search timeout: thousands of enrollments scanned
       in arbitrary order under a 15s deadline, and a timeout
       DISCARDED every hit found. Recent threads first (index lastAt),
       hits collected as found, partial results always returned. */
    /* Thread index keys are 11-digit E164 digits; some enrollment
       records are keyed 10-digit. Canonicalize so recency sort,
       index merge and row key all name the SAME thread — a
       10-digit row beside its 11-digit thread is a duplicate
       that opens nothing. */
    const canon = (k) => (k.length === 10 ? '1' + k : k);
    const lastAt = (k) => {
      const e = entriesByKey && (entriesByKey[k] || entriesByKey[canon(k)]);
      return (e && e.lastAt) || 0;
    };
    keys.sort((a, b) => lastAt(b) - lastAt(a));
    const partial = [];
    /* Round11 Apasra instant: continuous parallel scan recent-first,
       partial hits always returned inside 7s. Dec 17: only a STRONG
       name hit stops the scan — a weak substring hit ("Yasmin
       Cheney" for "Ya Chen") keeps scanning (2.5s grace past the
       first weak hit) so the real full-name match is still found,
       and strong rows rank ahead of weak ones. */
    let nextKey = 0, stopped = false, weakStopAt = 0;
    const scan = Promise.all(Array.from({ length: Math.min(100, keys.length || 1) }, async () => {
      for (;;) {
        if (stopped || (weakStopAt && Date.now() > weakStopAt)) return;
        const i = nextKey++;
        if (i >= keys.length) return;
        const key = keys[i];
        try {
          const contact = await loadEnrollmentContact(event, key);
          if (!contact) continue;
          const hay = [contact.name, contact.address1, contact.city, contact.state, contact.apn, key].join(' ');
          if (!searchHayHit(hay, rawQ)) continue;
          const strong = searchStrongName(contact.name, rawQ);
          const base = (entriesByKey && (entriesByKey[key] || entriesByKey[canon(key)])) ||
            { key: canon(key), phone: canon(key), preview: '', lastAt: 0, unread: 0 };
          const entry = Object.assign({}, base, { key: base.key || canon(key), _searchStrong: strong });
          applyEnrollmentContact(entry, contact);
          if (contact.apn && !entry.apn) entry.apn = contact.apn;
          partial.push(entry);
          if (strong) stopped = true; /* strong hit: in-flight workers finish, no new keys */
          else if (!weakStopAt) weakStopAt = Date.now() + 2500;
        } catch (e) {}
      }
    }));
    await withDeadline(scan, 7000);
    partial.sort((a, b) => ((b._searchStrong ? 1 : 0) - (a._searchStrong ? 1 : 0)) ||
      ((b.lastAt || 0) - (a.lastAt || 0)));
    for (const r of partial) if (r && !out.some(x => x.key === r.key)) out.push(r);
  } catch (e) { /* fail-soft: index/body search still answers */ }
  return out;
}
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
      // Dec 1, 2026 — Conversations parity (HL Tags): the panel shows
      // the enrollment tags (code violation, dayton sms, dnc …).
      tags: Array.isArray(rec.tags) ? rec.tags.map((t) => String(t)) : [],
      // Contract fields (Mission C, Dec 1): the side panel reads them
      // from here. The HL contact id is NOT on the enrollment record —
      // the panel resolves it via the CRM-record lookup when saving
      // (P5a passes hlContactId when known, else local-only).
      email: cleanStr(rec.email, 200),
      postalCode: cleanStr(rec.postalCode || rec.zip, 20),
      apn: cleanStr(rec.apn || rec.parcelNumber || rec.parcel_number, 64),
      legalDescription: cleanStr(rec.legalDescription || rec.legal_description, 2000),
      contractPrice: cleanStr(rec.contractPrice, 32),
      emd: cleanStr(rec.emd || rec.emdDeposit, 32),
      county: cleanStr(rec.county, 100),
      closingDate: cleanStr(rec.closingDate, 40),
      // Dec 2, 2026 — R3 (item 8): the contract DATE fields ride
      // along with the other contract fields, so both drawers can
      // render them as date pickers. Stored as text in HL (TEXT-type
      // fields) and on the enrollment record; the date inputs
      // normalize to yyyy-mm-dd on display.
      originalAgreementDate: cleanStr(rec.originalAgreementDate || rec.original_agreement_date, 40),
      contractDate: cleanStr(rec.contractDate || rec.contract_date, 40),
      // r15 stale-trio: stored trio reaches the panel ONLY while
      // approved+fresh+unrevoked; otherwise blank (null) so the
      // client clears its copy instead of re-rendering stale numbers.
      pricing: staleTrio.pricingApprovedOf(rec) ? rec.pricing : null,
      pricingVerified: staleTrio.pricingApprovedOf(rec),
      pricingRequalificationRequired: !staleTrio.pricingApprovedOf(rec)
        && (staleTrio.hasStoredTrio(rec) || rec.pricingClearedAt != null),
      // Dec 10, 2026 CC-only: the panel's Contact / General Info /
      // assignee fields live on the enrollment (cc-enroll-api
      // update + normalizeContact field list) — ride them here so
      // the panel is never empty without an outside record.
      // Defensive: absent fields read ''/null, never invented.
      firstName: first,
      lastName: last,
      businessName: cleanStr(rec.businessName, 200),
      website: cleanStr(rec.website, 300),
      country: cleanStr(rec.country, 100),
      dob: cleanStr(rec.dob || rec.dateOfBirth, 40),
      contactSource: cleanStr(rec.contactSource || rec.source, 100),
      contactType: cleanStr(rec.contactType || rec.type, 40),
      assigneeName: cleanStr(rec.assigneeName, 200),
      assigneeAddress: cleanStr(rec.assigneeAddress, 300),
      assigneePhone: cleanStr(rec.assigneePhone, 32),
      assigneeEmail: cleanStr(rec.assigneeEmail, 200),
      assigneeEmd: cleanStr(rec.assigneeEmd, 32),
      assigneeTotalPrice: cleanStr(rec.assigneeTotalPrice, 32),
      assignmentFee: cleanStr(rec.assignmentFee, 32),
      assignmentDate: cleanStr(rec.assignmentDate, 40),
      enrolledAt: rec.enrolledAt || rec.createdAt || null,
      createdAt: rec.createdAt || rec.enrolledAt || null,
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

// ---- opportunity lookup (Dec 1, 2026 — Conversations parity,
// REVISED per S2, Dec 1) ----
// The thread view attaches the contact's opportunity, like HL's
// opportunity chip on the thread. Source: LIVE HighLevel via
// cc-data?action=getOpportunities — the same feed the Pipeline
// board reads (getFullOpportunities, cc-data.js:693; rows
// normalized by normalizeFullOpp, cc-data.js:508-527, with stage
// names resolved via GET /opportunities/pipelines).
// Wiring: the feed is read IN-PROCESS through cc-data's own
// handler with a synthesized {action:'getOpportunities'} event,
// so the thread action shares the board's 30s fullOppsCacheMem
// (same module instance, same cache key `locationId|all`) instead
// of firing its own 20-page pull (20 search pages = 2,000 opps +
// up to 200 contact-phone lookups, 8s enrichment budget) on every
// thread open. A warm cache costs zero HL calls; a cold pull is
// bounded by a 5s race — the thread must still open when the feed
// is slow, so a timeout returns opportunity:null, never a failed
// thread open. Fail-soft throughout: any feed failure (unknown
// client, no HL token, HL error, timeout) returns null.
// Match: by contactPhone digits (the thread key) or by contactId
// when one is known (passed as ?contactId= / body.contactId; the
// enrollment record carries no HL contact id, so phone is the
// usual match). Among matches the newest OPEN opportunity wins;
// a closed one attaches only when no open one exists.
// LIMITS (reported, not papered over): the feed returns the
// newest fetched slice (2,000-op cap over 12,917 live opps), and
// contactPhone is enriched for only 200 rows (deal pipelines
// first — Acquisitions deals always carry phones; most
// Lead-pipeline rows have contactPhone '' and can only match by
// contactId). A null here means "no matching row in the fetched
// feed", never "no deal".
// FIELDS (per S2): the feed carries name, pipeline, pipelineId,
// stage, stageId, status (lowercased), monetaryValue, createdAt,
// plus the payload's `pipelines` array (id + stages) for the Edit
// modal's Stage dropdown. It does NOT carry owner, source,
// expectedCloseDate, tags or createdBy — those are returned as
// null, never invented.
// cc-data is required lazily (same pattern as watchdog/dnd) so
// this module still loads if it is absent; tests inject a fake
// via _test.setCcData.
let ccDataOverride = null;
function ccData() {
  if (ccDataOverride) return ccDataOverride;
  try {
    return require('./cc-data');
  } catch (e) {
    return null;
  }
}
const OPP_FEED_TIMEOUT_MS = 5000;
let oppFeedTimeoutMsOverride = null;
function oppFeedTimeoutMs() {
  return typeof oppFeedTimeoutMsOverride === 'number' ? oppFeedTimeoutMsOverride : OPP_FEED_TIMEOUT_MS;
}
function oppFeedDigits(v) {
  const d = String(v == null ? '' : v).replace(/\D/g, '');
  return d.length === 11 && d.startsWith('1') ? d.slice(1) : d;
}
function oppFeedPhoneKey(v) {
  const d10 = oppFeedDigits(v);
  return d10 ? '1' + d10 : '';
}
const OPP_FEED_TERMINAL_STATUSES = ['won', 'lost', 'closed', 'abandoned'];
function oppFeedIsOpen(row) {
  const st = String(row.status || '').trim().toLowerCase();
  if (st && OPP_FEED_TERMINAL_STATUSES.includes(st)) return false;
  const stage = String(row.stage || '').toLowerCase();
  if (stage === 'closed' || stage === 'sold') return false;
  return true;
}
function oppFeedMsOf(row) {
  for (const v of [row.updatedAt, row.createdAt]) {
    if (v == null) continue;
    if (typeof v === 'number' && Number.isFinite(v)) return v;
    const t = Date.parse(String(v));
    if (Number.isFinite(t)) return t;
  }
  return 0;
}
function formatOpportunity(row, pipelines) {
  if (!row || typeof row !== 'object') return null;
  const pipelineId = String(row.pipelineId || '');
  const stageId = String(row.stageId || '');
  // Edit-modal Stage dropdown (Dec 1, 2026, follow-up): the full
  // stage list for this opportunity's pipeline — {id, name} pairs
  // from the same getOpportunities payload's `pipelines` array
  // (normalizePipelineList shape: {id, name, stages: [{id, name,
  // position}]}). No stages on the payload means stages: [] — a
  // stage name is never invented here.
  let stages = [];
  for (const p of Array.isArray(pipelines) ? pipelines : []) {
    if (p && String(p.id || '') === pipelineId && Array.isArray(p.stages)) {
      stages = p.stages
        .filter((s) => s && s.id)
        .map((s) => ({ id: String(s.id), name: String(s.name || '') }));
      break;
    }
  }
  return {
    name: String(row.name || ''),
    pipeline: String(row.pipeline || ''),
    pipelineId,
    stage: String(row.stage || ''),
    stageId,
    stages,
    status: String(row.status || ''),
    value: Number(row.monetaryValue) || 0,
    // NOT carried by the cc-data feed — null, never invented.
    owner: null,
    source: null,
    expectedCloseDate: null,
    tags: null,
    createdBy: null,
    createdAt: row.createdAt || null,
  };
}
async function loadOppFeed(event) {
  const mod = ccData();
  if (!mod || typeof mod.handler !== 'function') return null;
  // The synthesized event carries the REAL request headers so
  // cc-data resolves the same client (Troy's location + token)
  // the browser's own board call resolves.
  const fakeEvent = {
    httpMethod: 'GET',
    headers: (event && event.headers) || {},
    queryStringParameters: { action: 'getOpportunities' },
  };
  const call = Promise.resolve()
    .then(() => mod.handler(fakeEvent))
    .catch(() => null);
  const timeout = new Promise((resolve) => setTimeout(() => resolve(null), oppFeedTimeoutMs()));
  const res = await Promise.race([call, timeout]);
  if (!res || res.statusCode !== 200) return null;
  try {
    const body = JSON.parse(res.body);
    return body && body.ok ? body : null;
  } catch (e) {
    return null;
  }
}
async function loadOpportunity(event, key, contactId) {
  try {
    const feed = await loadOppFeed(event);
    const rows = (feed && Array.isArray(feed.opportunities)) ? feed.opportunities : [];
    const wantContact = contactId ? String(contactId) : '';
    let best = null;
    let bestOpen = false;
    let bestAt = -1;
    for (const row of rows) {
      if (!row || typeof row !== 'object') continue;
      let match = false;
      if (wantContact && String(row.contactId || '') === wantContact) match = true;
      if (!match && row.contactPhone && oppFeedPhoneKey(row.contactPhone) === key) match = true;
      if (!match) continue;
      const open = oppFeedIsOpen(row);
      const at = oppFeedMsOf(row);
      if (!best || (open && !bestOpen) || (open === bestOpen && at > bestAt)) {
        best = row;
        bestOpen = open;
        bestAt = at;
      }
    }
    return formatOpportunity(best, feed && feed.pipelines);
  } catch (e) {
    return null;
  }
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
// Bell truth (Dec 19, 2026 — Troy: bell still 63): dashboard bells
// hid terminal call flags older than 48h client-side, but the
// Conversations bell trusted server openCount, so the same bell
// showed different numbers per page and old finished calls kept it
// lit. One server rule now: stale terminal calls are not open
// alerts on ANY surface (counted in hiddenStaleTerminal, never
// silently dropped from the payload accounting).
function isStaleTerminalCallFlag(f, now) {
  if (!f) return false;
  const dir = String(f.dir || f.direction || '').toLowerCase();
  const type = String(f.type || '').toLowerCase();
  const isCall = dir === 'call' || /call/.test(type) || !!f.callId;
  if (!isCall) return false;
  const s = (type + ' ' + String(f.preview || '') + ' ' + String(f.lastEvent || '') + ' ' + String(f.lastError || '')).toLowerCase();
  if (!/stuck-call|silent-call|unbridged|hangup|hung.?up|ended|failed|completed|missed/.test(s)) return false;
  const secs = String(f.preview || '').match(/(\d+)\s*s\b/);
  if (secs && Number(secs[1]) >= 86400) return true;
  const ts = f.startedAt || f.endedAt || f.flaggedAt || f.at || f.createdAt || 0;
  const t = typeof ts === 'number' ? ts : (Number(ts) || Date.parse(ts));
  if (!t || isNaN(t)) return false;
  return ((now || Date.now()) - t) > 48 * 3600 * 1000;
}

// Bell all-sources (Dec 19, 2026 — Troy: bell supposed to show more
// than 63; missed calls + conversations are alerts too). Watchdog
// flags alone missed: (1) missed calls — kind-'call' entries are
// excluded from the unanswered-text scan and no missed-call flag
// type existed; (2) unread conversations — new-reply flags resolve
// on open and the 200-flag cap drops oldest, while 262 threads sat
// unread. Derived rows come from the conversation index (unread>0,
// last preview 'Missed call'), merged by phone with open flag
// groups so one conversation = one row and badge == rows always.
function bellDerivedRows(indexThreads, representedPhones, dismissedMap) {
  const rows = [];
  const seen = new Set((representedPhones || []).map((x) => String(x).replace(/\D/g, '').slice(-10)));
  const entries = Object.entries(indexThreads || {})
    .map(([key, t]) => ({ key, ...(t || {}) }))
    .filter((t) => !t.archived)
    .sort((a, b) => (b.lastAt || 0) - (a.lastAt || 0));
  for (const t of entries) {
    const phone = String(t.phone || t.key || '').replace(/\D/g, '').slice(-10);
    if (!phone || seen.has(phone)) continue;
    const missed = /^missed call/i.test(String(t.preview || '')) && t.lastDir === 'in';
    const unread = Number(t.unread) || 0;
    if (!missed && unread <= 0) continue;
    // Permanent per-episode dedupe (Dec 28, 2026 — 280 stuck alerts):
    // a dismissed derived row stays dismissed for that episode
    // (lastAt <= stamp). The old dismiss only zeroed unread, so a
    // missed-call row with unread already 0 regenerated forever,
    // and STOP/unread rows resurfaced whenever a later thread save
    // restored index unread. A NEW inbound (lastAt > stamp) alerts
    // again — dismissal never silences future activity.
    const dismissedThrough = Math.max(
      Number(dismissedMap && dismissedMap[phone]) || 0,
      Number(t.bellDismissedThrough) || 0);
    if ((Number(t.lastAt) || 0) <= dismissedThrough) continue;
    seen.add(phone);
    rows.push({
      id: 'derived:' + phone,
      flagIds: [],
      derived: true,
      type: missed ? 'missed-call' : 'unread-conversation',
      key: phone,
      phone: t.phone || ('+' + phone),
      name: t.name || '',
      market: t.market || '',
      preview: missed ? 'Missed call' : (t.preview || (unread + ' unread')),
      dir: missed ? 'call' : 'in',
      unread,
      count: 1,
      eventAt: t.lastAt || 0,
      inboundAt: t.lastAt || 0,
      flaggedAt: t.lastAt || 0,
      status: 'open',
    });
  }
  return rows;
}


// Bulk derived-alert clear (Dec 28, 2026): ONE index load/write +
// ONE dismissal-doc write for any number of phones, thread records
// updated in parallel. The old per-derived saveThread rewrote the
// whole index per phone (280 phones = 280 index rewrites, timeouts,
// lost updates vs concurrent writers) — Mark all read cleared a
// batch per tap and the rest regenerated.
async function loadBellDismissed(s) {
  const doc = await readJson(s, BELL_DISMISSED_KEY);
  return (doc && doc.phones && typeof doc.phones === 'object') ? doc.phones : {};
}
async function clearDerivedPhones(s, phones) {
  const wanted = [...new Set((phones || [])
    .map((x) => String(x || '').replace(/\D/g, '').slice(-10)).filter(Boolean))];
  if (!wanted.length) return { cleared: 0 };
  const idx = await loadIndex(s);
  const dismissed = await loadBellDismissed(s);
  const through = {};
  for (const phone of wanted) {
    // Index keys are phoneKey() digits (11 with country code);
    // derived ids carry the last 10. Match either shape.
    const entry = idx.threads[phone] || idx.threads['1' + phone] ||
      Object.values(idx.threads).find((t) => String((t && (t.phone || t.key)) || '').replace(/\D/g, '').slice(-10) === phone);
    const lastAt = entry ? (Number(entry.lastAt) || 0) : 0;
    through[phone] = Math.max(Number(dismissed[phone]) || 0, lastAt) || Date.now();
    dismissed[phone] = through[phone];
    if (entry) { entry.unread = 0; entry.bellDismissedThrough = through[phone]; }
  }
  await pmap(wanted, 25, async (phone) => {
    const key = idx.threads['1' + phone] ? '1' + phone : phone;
    const fresh = await readJson(s, key);
    if (!fresh || !Array.isArray(fresh.messages) || !fresh.messages.length) return;
    fresh.bellDismissedThrough = Math.max(Number(fresh.bellDismissedThrough) || 0, through[phone]);
    // Zero unread only when nothing newer than the cleared episode
    // landed meanwhile — a fresh inbound keeps its unread + alert.
    const newest = fresh.messages.reduce((m, x) => Math.max(m, Number(x && x.at) || 0), 0);
    if (newest <= through[phone]) fresh.unread = 0;
    await writeJson(s, key, fresh);
  });
  idx.updatedAt = Date.now();
  await writeJson(s, INDEX_KEY, idx);
  await writeJson(s, BELL_DISMISSED_KEY, { phones: dismissed, updatedAt: Date.now() });
  return { cleared: wanted.length };
}
function derivedPhonesFromIndex(indexThreads) {
  const out = [];
  for (const t of Object.values(indexThreads || {})) {
    if (!t || t.archived) continue;
    const missed = /^missed call/i.test(String(t.preview || '')) && t.lastDir === 'in';
    if (!missed && !(Number(t.unread) > 0)) continue;
    const phone = String(t.phone || t.key || '').replace(/\D/g, '').slice(-10);
    if (phone) out.push(phone);
  }
  return out;
}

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
  // Event date first (Dec 18, 2026): a late-raised flag for an old
  // inbound must not become today's bell row / group representative.
  const atOf = (f) => {
    for (const v of [f.eventAt, f.inboundAt, f.flaggedAt, f.at]) {
      if (typeof v === 'number' && v > 0) return v;
    }
    return 0;
  };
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

// Channel names for the DND timeline entry (P22): "SMS, Email and Calls".
function DND_CHANNEL_LABELS(channels) {
  const names = { sms: 'SMS', email: 'Email', call: 'Calls' };
  return ['sms', 'email', 'call'].filter((c) => channels && channels[c] === true).map((c) => names[c]);
}

// Channel names for the DND timeline entry (P22): "SMS, Email and Calls".
function DND_CHANNEL_LABELS(channels) {
  const names = { sms: 'SMS', email: 'Email', call: 'Calls' };
  return ['sms', 'email', 'call'].filter((c) => channels && channels[c] === true).map((c) => names[c]);
}

// Dec 2, 2026 — R3 (item 6, Sammy): the composer From guard.
// A from-number belongs to exactly one market pool (SENDER_POOLS);
// a 252 thread must never send from a 317 number, whatever the page
// selected. The effective market is the thread's stored market
// first, then the seller's area code (the ground truth for which
// market a seller belongs to), then the body's market hint. A
// from-number whose pool market differs from the effective market is
// overridden to that market's first pool number; a from-number in no
// pool (or no market at all) passes through unchanged — the guard
// only ever overrides a PROVEN cross-market number.
function marketOfNumber(number) {
  const pools = (lib && lib.SENDER_POOLS) || {};
  const want = String(number || '').trim();
  if (!want) return null;
  for (const [m, numbers] of Object.entries(pools)) {
    if ((numbers || []).includes(want)) return m;
  }
  return null;
}
function marketFromArea(phone) {
  const d = String(phone || '').replace(/\D/g, '');
  const area = (d.length === 11 && d.charAt(0) === '1') ? d.slice(1, 4) : d.slice(0, 3);
  const byArea = (lib && lib.MARKET_AREA_CODES) || {};
  for (const [m, code] of Object.entries(byArea)) {
    if (String(code) === area) return m;
  }
  return null;
}
function resolveSendFrom(from, threadMarket, sellerPhone, bodyMarket) {
  const pools = (lib && lib.SENDER_POOLS) || {};
  // Dec 19, 2026 Jacksonville test-send: explicit body market whose
  // pool contains the requested from-number wins over the thread's
  // stored market (Troy's test thread is Carolina; a Florida proof
  // send must leave from the 904 seller pool, never buyer number).
  const bm = (bodyMarket && String(bodyMarket).trim()) || '';
  const reqDigits = String(from || '').replace(/\D/g, '').slice(-10);
  const bmPool = (bm && pools[bm]) || [];
  const explicitPoolPick = bm && reqDigits && bmPool.some((n) => String(n).replace(/\D/g, '').slice(-10) === reqDigits);
  const market = explicitPoolPick ? bm : ((threadMarket && String(threadMarket).trim()) || marketFromArea(sellerPhone) || bm || '');
  const want = (market && pools[market] && pools[market][0]) || '';
  const req = String(from || '').trim();
  if (!req) return { from: want || '', overridden: false, market };
  // Dec 13, 2026 — Troy: "make sure that we could text the buyers."
  // An explicit BUYER-number pick always wins, whatever the thread
  // market: picking the 904 on Troy's Carolina thread silently sent
  // from Carolina seller 252-538-7760 (the guard below), so buyer
  // replies could never actually leave from the buyer line. Buyer
  // numbers are deliberate, labeled picks — never a rotation default
  // — so the Sammy cross-market guard applies to seller numbers only.
  if (lib && typeof lib.isBuyerNumber === 'function' && lib.isBuyerNumber(req)) {
    return { from: req, overridden: false, market };
  }
  const fromMarket = marketOfNumber(req);
  if (market && fromMarket && fromMarket !== market && want) {
    console.error('[cc-conversations-api] send from-number overridden: ' + req + ' (' + fromMarket + ') is not the thread market ' + market + ' — using ' + want);
    return { from: want, overridden: true, market };
  }
  return { from: req, overridden: false, market };
}

// Dec 13, 2026 — buyer numbers in the picker (Troy order). flat =
// seller pools + the 4 BUYER_BLAST_SENDERS flagged buyer:true (904
// already rides the florida pool, so it is flagged in place, never
// duplicated). numbers (per-market pools) stays seller-only: buyer
// numbers must never become a seller default or enter rotation.
function buildNumbersPayload() {
  const pools = (lib && lib.SENDER_POOLS) || {};
  const buyers = (lib && lib.BUYER_BLAST_SENDERS) || {};
  const buyerSet = new Set(Object.values(buyers));
  const flat = [];
  for (const [market, numbers] of Object.entries(pools)) {
    for (const n of numbers || []) {
      const e = { market, number: n };
      if (buyerSet.has(n)) e.buyer = true;
      flat.push(e);
    }
  }
  for (const [market, n] of Object.entries(buyers)) {
    if (!flat.some((e) => e.number === n)) flat.push({ market, number: n, buyer: true });
  }
  return { numbers: pools, flat };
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
      // Dec 1, 2026 — Conversations parity (HL Archive): archived
      // threads are EXCLUDED by default; ?includeArchived=1 (or
      // body.includeArchived) includes them. The flag rides the
      // index entry (saveThread mirrors it), so the filter needs
      // no per-thread load; entries written before this pass carry
      // no flag and read as not-archived.
      const includeArchived = params.includeArchived === '1' || body.includeArchived === true;
      // Dec 14, 2026 — Troy: "make sure them stars working." The
      // Starred tab used to filter only the 50 loaded rows in the
      // browser, so a starred thread past page 1 (or archived, hence
      // excluded here) never showed — Troy starred a buyer, hit
      // Archive, and the thread vanished with Starred reading 0.
      // ?starred=1 filters server-side BEFORE pagination and keeps
      // archived favorites visible (a favorite must never disappear;
      // opening it offers Unarchive).
      const starredOnly = params.starred === '1' || body.starred === true;
      // Dec 14, 2026 — same class: the Unread tab also filtered only
      // the 50 loaded rows, hiding unread threads past page 1.
      // ?unread=1 filters server-side before pagination.
      const unreadOnly = params.unread === '1' || body.unread === true;
      // Dec 4, 2026 — Conversations speed (Troy, live call: "It
      // doesn't pop up quickly"): the list outgrew its tuning — 519
      // threads when the R2 batches were sized, 2,058+ by Dec 3, so
      // the full-list enrich (one Blobs read per thread) no longer
      // fits the 6 s deadline and the browser built ~2,058 rows in
      // one innerHTML write. The list is paginated now: ?limit=
      // (default 50, max 5000) + an opaque ?cursor= from the previous
      // page's nextCursor; ?sort= picks the server order (latest-all
      // default — the cursor is only valid inside one sort order).
      // The slice happens BEFORE enrichment, so a page costs ~50
      // enrollment reads instead of ~2,000. count / unreadTotal /
      // unreadThreads are still the FULL filtered totals (cheap
      // in-memory reduces over the index), so the header never
      // undercounts; listVersion is a cheap hash of the full filtered
      // list so the 10 s tick can skip the re-render when nothing
      // changed.
      const sortRaw = cleanStr(params.sort || body.sort, 20).toLowerCase();
      const sortMode = THREADS_SORTS.has(sortRaw) ? sortRaw : 'latest-all';
      const limitRaw = parseInt(params.limit != null ? params.limit : body.limit, 10);
      const limit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(5000, limitRaw)) : 50;
      const cursor = decodeThreadsCursor(params.cursor != null ? params.cursor : body.cursor);
      // Dec 2, 2026 — R3: read through the rebuild — an empty index
      // no longer reads as an empty business when the thread records
      // are still in the store (the Dec 2 live failure). The diag
      // rides the response so the page can say why the list is what
      // it is; the log line is the Netlify-logs evidence for the
      // next live check.
      const { index: idx, diag } = await loadIndexWithRebuild(s);
      console.error('[cc-conversations-api] threads: indexCount=' + diag.indexCount + ' rebuilt=' + diag.rebuilt + ' rebuiltCount=' + diag.rebuiltCount + (diag.truncated ? ' truncated' : ''));
      let list = Object.entries(idx.threads).map(([key, t]) => ({ key, ...t }));
      if (market) list = list.filter((t) => (t.market || '') === market);
      let starsDoc = null;
      if (starredOnly) {
        starsDoc = (await readJson(s, 'stars').catch(() => null)) || {};
        list = list.filter((t) => !!starsDoc[t.key]);
      } else if (!includeArchived) list = list.filter((t) => !t.archived);
      if (unreadOnly) list = list.filter((t) => (t.unread || 0) > 0);
      list.sort((a, b) => compareThreadsForSort(a, b, sortMode));
      // Totals + version describe the FULL filtered list, before the
      // cursor narrows it to the remaining page — a page-2 response
      // must still report the whole count, and the tick compares
      // versions across page-1 fetches, so the version must not
      // change just because a cursor was passed.
      const total = list.length;
      const unreadTotal = list.reduce((n, t) => n + (t.unread || 0), 0);
      const unreadThreads = list.reduce((n, t) => n + ((t.unread || 0) > 0 ? 1 : 0), 0);
      const listVersion = listVersionOf(list);
      if (cursor) {
        const dir = sortMode.indexOf('oldest') === 0 ? 1 : -1;
        list = list.filter((t) => {
          const v = threadSortValue(t, sortMode);
          if (v !== cursor.a) return dir === -1 ? v < cursor.a : v > cursor.a;
          return dir === -1 ? t.key < cursor.k : t.key > cursor.k;
        });
      }
      const page = list.slice(0, limit);
      const nextCursor = list.length > limit
        ? encodeThreadsCursor(threadSortValue(page[page.length - 1], sortMode), page[page.length - 1].key)
        : null;
      // Name/address enrichment (Nov 28, 2026 — sweep defect 3):
      // the index holds name '' for most threads, so a name search
      // ("Sylvia") could never match the list even though the
      // enrollment knows her. Fill blanks from the enrollment
      // record. Dec 4, 2026 — speed: this now runs over the PAGE
      // only (~50 reads, ~1 round at production latency), not the
      // whole list — the 6 s deadline below is a backstop, not the
      // normal path. On timeout the page still returns unenriched
      // (rows fall back to the phone number) instead of dying — the
      // thread-open path enriches the contact panel from the same
      // record. The stars read runs in parallel with the enrichment,
      // not after it, so a slow store never stacks the two waits.
      const needsContact = page.filter((t) => !t.name || !t.address1);
      const starsP = starsDoc ? Promise.resolve(starsDoc) : readJson(s, 'stars').catch(() => null);
      const enrich = pmap(needsContact, 50, async (t) => {
        const contact = await loadEnrollmentContact(event, t.key);
        applyEnrollmentContact(t, contact);
        return true;
      });
      const enrichRes = await withDeadline(enrich, 6000);
      if (enrichRes.timedOut) {
        console.error('[cc-conversations-api] threads enrichment timed out after 6s — returning unenriched page');
      }
      // Dec 1, 2026 — Conversations parity (HL star): attach the
      // starred flag from the `stars` doc; a missing doc means none.
      const stars = (await starsP) || {};
      for (const t of page) t.starred = !!stars[t.key];
      return ok({ threads: page, count: total, unreadTotal, unreadThreads, nextCursor, listVersion, diag });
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
      // Dec 1, 2026 — one-clean-fix: peek=1 loads the thread WITHOUT
      // marking it read (page-load auto-open). The unread count must
      // not move until Troy actually opens the thread himself; the
      // bell-flag resolve is skipped for the same reason.
      const peek = params.peek === '1' || params.peek === 1 || body.peek === true || body.peek === '1';
      // Dec 10, 2026 — Troy: thread click still slow. fast=1 returns
      // messages after only thread+DND+enrollment reads; the slow
      // extras (opportunity feed up to 5s cold, watchdog flag list,
      // Telnyx failure-code lookups) move to action=thread-extras,
      // fetched by the page AFTER messages render.
      const fast = params.fast === '1' || params.fast === 1 || body.fast === true || body.fast === '1';
      if (!peek && wasUnread > 0) {
        thread.unread = 0;
        thread.updatedAt = Date.now();
        await saveThread(s, thread, { markRead: true });
      }
      // Dec 4, 2026 — Conversations speed: the open used to run
      // ~5 server reads SEQUENTIALLY (watchdog flags, DND, enrollment
      // contact, failure-code Telnyx lookups, opportunity feed — each
      // ~200 ms, up to 5 s for a cold opportunity feed), so one tap
      // cost 1–1.5 s server-side before the page even started
      // rendering. The five reads are independent once the thread is
      // loaded — they run in parallel now and the open costs the
      // SLOWEST one, not the sum. Each branch is fail-soft (the old
      // behavior: a failed read never breaks the thread view).
      // (P11) A fresh-reply bell flag for this phone resolves the
      // moment the thread is opened — the bell clears when Troy reads
      // it, like HL. Skipped on a peek open (page-load auto-open is
      // not a read).
      const flagsP = fast ? Promise.resolve() : (async () => {
        try {
          const wd = watchdog();
          if (!peek && wd && typeof wd.listFlags === 'function' && typeof wd.dismissFlag === 'function') {
            const listed = await wd.listFlags(event);
            const flags = (listed && Array.isArray(listed.flags)) ? listed.flags : [];
            for (const f of flags) {
              if (f && f.type === 'new-reply' && String(f.phone || '').replace(/\D/g, '') === key) {
                await wd.dismissFlag(f.id, event);
              }
            }
          }
        } catch (e) { /* resolve is best-effort */ }
      })();
      // The contact's manual-DND state (cc-dnd) rides along so the
      // contact panel can render the per-channel toggles truthfully.
      // Fail-soft: a DND read failure never breaks the thread view —
      // the panel simply hides until a read succeeds.
      const dndP = (async () => {
        const d = dnd();
        if (d && typeof d.getState === 'function') {
          try { return await d.getState(key, event); } catch (e) { return null; }
        }
        return null;
      })();
      const enrolledP = loadEnrollmentContact(event, key).catch(() => null);
      // L14(5): every failed bubble must show the carrier error code.
      // Normalize + recover codes on READ (see enrichFailureCodes):
      // response-only, after the last saveThread above, so no
      // recovered code is ever written back to the stored record.
      const failuresP = fast ? Promise.resolve() : (async () => {
        try {
          thread.messages = await enrichFailureCodes(thread.messages);
        } catch (e) { /* codes are best-effort; messages stay as loaded */ }
      })();
      // Dec 1, 2026 — Conversations parity: the contact's
      // opportunity rides the thread view (HL opportunity chip),
      // read live from the cc-data getOpportunities feed.
      // Null when no feed row matches — that means "no matching
      // row in the fetched feed", never an invented deal.
      const opportunityP = Promise.resolve(null); // Dec 10, 2026 CC-only: deal chip reads cc-pipeline-api in the page; the outside opportunity feed never fires on a thread open.
      const results = await Promise.all([dndP, enrolledP, opportunityP, flagsP, failuresP]);
      const dndState = results[0];
      const enrolled = results[1];
      const opportunity = results[2];
      // Backfill ourNumber for older records: the number WE texted
      // from is the last inbound message's `to` (they wrote to us on
      // it), else the last outbound message's `from`. Runs after the
      // failure-code pass above so it reads the final messages.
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
        tags: [],
      };
      // (Dec 4, 2026 — speed: `enrolled` was resolved in the
      // parallel block above, not awaited here.)
      if (enrolled) {
        if (!contact.name && enrolled.name) contact.name = enrolled.name;
        if (!contact.address1 && enrolled.address1) contact.address1 = enrolled.address1;
        if (!contact.city && enrolled.city) contact.city = enrolled.city;
        if (!contact.state && enrolled.state) contact.state = enrolled.state;
        if (!contact.market && enrolled.market) contact.market = enrolled.market;
        if (Array.isArray(enrolled.tags)) contact.tags = enrolled.tags;
        // Contract fields ride along for the side panel (P5a). They
        // are the enrollment record's own values — never HL values,
        // never invented; blanks stay blank.
        contact.email = enrolled.email || '';
        contact.postalCode = enrolled.postalCode || '';
        contact.apn = enrolled.apn || '';
        contact.legalDescription = enrolled.legalDescription || '';
        contact.contractPrice = enrolled.contractPrice || '';
        contact.emd = enrolled.emd || '';
        contact.county = enrolled.county || '';
        contact.closingDate = enrolled.closingDate || '';
        // Dec 2, 2026 — R3 (item 8): the contract dates ride the
        // thread contact so the drawer date pickers have values
        // even before any HL custom-field lookup lands.
        contact.originalAgreementDate = enrolled.originalAgreementDate || '';
        contact.contractDate = enrolled.contractDate || '';
        contact.pricing = enrolled.pricing || null;
        contact.pricingVerified = enrolled.pricingVerified === true;
        contact.pricingRequalificationRequired = enrolled.pricingRequalificationRequired === true;
      }
      if (!contact.address1) contact.address1 = extractAddressFromMessages(thread.messages);
      if (contact.name) thread.name = contact.name;
      if (contact.address1) thread.address1 = contact.address1;
      if (contact.city) thread.city = contact.city;
      if (contact.state) thread.state = contact.state;
      // (Dec 4, 2026 — speed: failure-code enrichment + the
      // opportunity feed were resolved in the parallel block above,
      // not awaited here.)
      // Dec 14, 2026 — stars/archived truth on the open thread: the
      // header star used to read ONLY the list row, so an archived
      // thread (excluded from the list) always rendered unstarred
      // and its star click never visibly persisted. Attach both
      // flags from their stores, response-only (after every save
      // above, so neither is written into the thread record).
      thread.archived = thread.archived === true;
      const starsNow = (await readJson(s, 'stars').catch(() => null)) || {};
      thread.starred = !!starsNow[key];
      return ok({ thread, markedRead: peek ? 0 : wasUnread, dnd: dndState, contact, opportunity, extrasPending: fast });
    }

    if (action === 'thread-extras') {
      // Dec 10, 2026 — lazy extras for a fast thread open: opportunity
      // chip data, new-reply flag resolve, carrier failure codes.
      // Runs after messages are already on screen; never blocks them.
      const rawPhone = params.phone || body.phone;
      if (!rawPhone) return bad('Missing phone.');
      let key;
      try { key = lib.phoneKey(rawPhone); } catch (e) { return bad('Invalid phone number.'); }
      const peek = params.peek === '1' || params.peek === 1 || body.peek === true || body.peek === '1';
      const thread = await loadThread(s, key);
      const flagsP = (async () => {
        try {
          const wd = watchdog();
          if (!peek && wd && typeof wd.listFlags === 'function' && typeof wd.dismissFlag === 'function') {
            const listed = await wd.listFlags(event);
            const flags = (listed && Array.isArray(listed.flags)) ? listed.flags : [];
            for (const f of flags) {
              if (f && f.type === 'new-reply' && String(f.phone || '').replace(/\D/g, '') === key) {
                await wd.dismissFlag(f.id, event);
              }
            }
          }
        } catch (e) { /* best-effort */ }
      })();
      const failuresP = (async () => {
        try { return await enrichFailureCodes(thread.messages); } catch (e) { return thread.messages; }
      })();
      const opportunityP = Promise.resolve(null); // Dec 10, 2026 CC-only: see thread action — no outside opportunity feed.
      const results = await Promise.all([opportunityP, failuresP, flagsP]);
      const failureCodes = {};
      for (const m of results[1] || []) {
        if (m && m.id && m.failureCode) failureCodes[m.id] = { failureCode: m.failureCode, failureReason: m.failureReason || '' };
      }
      return ok({ opportunity: results[0], failureCodes });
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
      // Dec 1, 2026 — Conversations parity (HL): a DND change is a
      // timeline event ("DnD enabled by customer for SMS, Email and
      // …"), not a silent panel flip. Write it as a `dnd-event`
      // message — kind, not dir — so it renders as a centered system
      // line, never as a text, never the preview, never an unread
      // bump (api saveThread skips it for the preview; see P22b).
      try {
        const thread = await loadThread(s, key);
        const on = DND_CHANNEL_LABELS(channels);
        thread.messages.push({
          id: 'dnd-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8),
          dir: 'sys',
          kind: 'dnd-event',
          body: on.length ? ('DND enabled for ' + on.join(', ')) : 'DND removed — all channels open',
          at: Date.now(),
        });
        thread.updatedAt = Date.now();
        await saveThread(s, thread);
      } catch (e) { /* the seal stands without the timeline entry */ }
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
      // Dec 1, 2026 — Conversations parity: never text a contact whose
      // SMS channel is DND — the engine tick already refuses sealed
      // records, the manual composer path did not (a sealed contact
      // could be texted straight from the thread). SMS-channel only:
      // an email/call DND must not stop a text.
      const dndMod = dnd();
      if (dndMod && typeof dndMod.getState === 'function') {
        try {
          const dndState = await dndMod.getState(key, event);
          if (dndState && dndState.channels && dndState.channels.sms === true) {
            return json(409, { error: 'This contact is Do Not Contact for text messages — unblock SMS before sending.', dnd: dndState });
          }
        } catch (e) { /* a DND read failure never blocks a send — the panel still shows the state */ }
      }
      const thread = await loadThread(s, key);
      thread.phone = toE164;
      const market =
        cleanStr(body.market, 40).toLowerCase() || thread.market || '';
      if (market && !thread.market) thread.market = market;

      // Store first as 'queued' — the message has not been sent yet.
      // Dec 1, 2026 (status truth): a successful send flips it to
      // 'sent' immediately (Telnyx accepted it — it IS sent); the
      // webhook then advances sent -> delivered/failed. A receipt
      // that landed before this save is applied from the pending
      // receipts stash instead of being dropped (same race as the
      // engine's append). If the send itself throws (no API key, no
      // numbers yet, Telnyx rejection), the stored message is marked
      // 'failed' with the reason — never silently dropped.
      const msg = {
        id: 'pending-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8),
        dir: 'out',
        // Dec 1, 2026 — Conversations parity ("Manual Messages"
        // sort): a human-composer send carries kind 'manual'. Bot
        // replies (via 'bot') and engine first texts (no kind)
        // never carry it, so the index lastManualAt scan can tell
        // a manual send from an automated one.
        kind: 'manual',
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
        // Dec 1, 2026 — Conversations parity (composer "Texting
        // from"): an optional body.from passes straight through to
        // sendSms, which accepts {from} (telnyx-lib.js:109) and
        // normalizes it to E164. When absent, behavior is unchanged
        // — the server picks the sender from the market pool.
        const sendOpts = { to: toE164, body: text, market: market || undefined };
        // Dec 2, 2026 — R3 (item 6, Sammy): the composer used to
        // pass body.from straight through, so a 317 number selected
        // on a Carolina thread actually SENT from the 317 (the Dec 1
        // screenshot). The server is the backstop: a from-number
        // whose pool market is not the seller's market is overridden
        // to that market's first pool number, and the override is
        // reported back so the UI can show what actually sent.
        const fromReq = cleanStr(body.from, 32);
        const resolved = resolveSendFrom(fromReq, thread.market, toE164, market);
        if (resolved.from) sendOpts.from = resolved.from;
        if (resolved.overridden) sendOpts.fromOverridden = true;
        const sent = await smsSender()(sendOpts);
        msg.id = sent.id || msg.id;
        msg.from = sent.from;
        if (sent.from) thread.ourNumber = sent.from;
        msg.status = 'sent';
        try {
          const pending = await lib.takePendingReceipt(s, msg.id);
          if (pending) lib.applyReceiptStatus(msg, pending);
        } catch (e) { /* fail-soft: the reconcile sweep applies it next tick */ }
        await saveThread(s, thread);
        return ok({ ok: true, message: msg, segments: sent.segments, fromUsed: sent.from || resolved.from || null, fromOverridden: !!resolved.overridden });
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

    if (action === 'note') {
      // Dec 1, 2026 — Conversations parity (composer Internal
      // Comment mode): appends an internal note to the thread
      // timeline. Sends NOTHING (no Telnyx call, no smsSender),
      // bumps NO unread, and changes NO preview: the write goes
      // through this file's saveThread, whose preview pick skips
      // kind 'note' (like the 'dnd-event' and 'suggestion' skips),
      // whose unread is MAXED never bumped, and whose lastManualAt
      // scan only counts dir 'out' + kind 'manual' — so the index
      // entry keeps its old preview / lastAt / lastDir /
      // lastStatus / lastManualAt / unread. The note itself is
      // {kind:'note', body, at, via:'manual'} — no dir, like the
      // enroll-api note and the Sam note (a note is not an inbound
      // seller text and not an outbound send). A note NEVER creates
      // a thread: a phone with no conversation gets
      // {ok:false, error:'No thread for this number.'} and nothing
      // is stored.
      const rawPhone = body.phone;
      const text = cleanStr(body.body, 1600);
      if (!rawPhone) return bad('Missing phone.');
      if (!text) return bad('Message body is empty.');
      let key;
      try {
        key = lib.phoneKey(rawPhone);
      } catch (e) {
        return bad('Invalid phone number.');
      }
      const existing = await readJson(s, key);
      if (!existing || !Array.isArray(existing.messages)) {
        return json(400, { ok: false, error: 'No thread for this number.' });
      }
      const thread = await loadThread(s, key);
      thread.messages.push({
        id: 'note-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8),
        kind: 'note',
        body: text,
        at: Date.now(),
        via: 'manual',
      });
      thread.updatedAt = Date.now();
      await saveThread(s, thread);
      return ok({ ok: true });
    }

    if (action === 'search') {
      // Dec 1, 2026 — Conversations parity: HL searches full
      // conversation content; the page's client-side search only sees
      // the 120-char list preview. Bounded: index hits first (free),
      // then thread-record scan until 20 matches or 150 loads.
      const rawQ = cleanStr(params.q || body.q, 200).toLowerCase();
      /* 2-char NAME queries search too ("Ya" -> Ya Chen): the old
         3-char floor made her unfindable by first name. */
      if (!rawQ || rawQ.length < 2 || (rawQ.length < 3 && /\d/.test(rawQ)))
        return ok({ threads: [], count: 0 });
      // Dec 2, 2026 — R3: search reads through the rebuild too — a
      // dead index must not make a known seller unfindable.
      const { index: idx } = await loadIndexWithRebuild(s);
      const entries = Object.entries(idx.threads).map(([key, t]) => ({ key, ...t }));
      // Dec 2, 2026 — R5: the index holds name '' for most threads,
      // so a name search ("Leavy") could NEVER match the index-hit
      // phase even though the enrollment knows her — the threads
      // action enriches names from enrollment, the search never did.
      // Enrich first (same parallel batches of 50 + 6 s deadline as
      // the threads action); on timeout the search runs on whatever
      // enriched, never dies.
      /* Round8 search order (Terry inconsistent/timeout live):
         enriching EVERY entry first burned 6s+ before any answer.
         Raw index hits + enrollment name scan answer FIRST; capped
         recent enrichment + body scan only fill remaining slots,
         inside one 8s budget. Same index every surface. */
      const searchT0 = Date.now();
      const hit = (t) => searchHayHit(
        [t.name || '', t.phone || '', t.address1 || '', t.address || '', t.city || '', t.apn || '', t.preview || ''].join(' '), rawQ);
      const found = [];
      const seen = new Set();
      for (const t of entries.slice().sort((a, b) => (b.lastAt || 0) - (a.lastAt || 0))) {
        if (found.length >= 20) break;
        if (hit(t)) { t._searchStrong = searchStrongName(t.name, rawQ); found.push(t); seen.add(t.key); }
      }
      /* Enrollment scan also runs when 20 weak index hits filled the
         page but none is the named person — otherwise a full-name
         search ("Apasra Hayes") could be crowded out by preview
         substring hits and the real thread never surfaces. */
      const nameLike = searchTokens(rawQ).every((t) => !/\d/.test(t));
      if (found.length < 20 || (nameLike && !found.some((t) => t._searchStrong))) {
        /* Round7: direct enrollment name/address/APN scan — contact
           findable even when index name is blank, enrichment timed
           out, or the thread index entry is missing entirely. */
        const byKey = {};
        for (const t of entries) byKey[t.key] = t;
        const enrollHits = await searchEnrollmentsByName(event, rawQ, byKey);
        for (const t of enrollHits) {
          if (found.length >= 40) break; /* ranked + sliced to 20 below */
          if (!seen.has(t.key)) { found.push(t); seen.add(t.key); }
          else if (t._searchStrong) {
            const existing = found.find((x) => x.key === t.key);
            if (existing) existing._searchStrong = true;
          }
        }
      }
      if (!found.length && Date.now() - searchT0 < 5000) { /* round10 strong hit answers fast, no enrich scan */
        const needsEnrich = entries.filter((t) => (!t.name || !t.address1) && !seen.has(t.key))
          .sort((a, b) => (b.lastAt || 0) - (a.lastAt || 0)).slice(0, 300);
        await withDeadline(pmap(needsEnrich, 50, async (t) => {
          const contact = await loadEnrollmentContact(event, t.key);
          applyEnrollmentContact(t, contact);
          return true;
        }), 2500);
        for (const t of needsEnrich) {
          if (found.length >= 20) break;
          if (!seen.has(t.key) && hit(t)) { found.push(t); seen.add(t.key); }
        }
      }
      if (!found.length && Date.now() - searchT0 < 6500) { /* round10 body scan only when nothing found */
        // Dec 2, 2026 — R2: this scanned thread records SEQUENTIALLY
        // (up to 150 loads) — at production Blobs latency that is
        // ~30 s, a guaranteed 10 s function timeout, so a body-only
        // search never answered. Parallel batches of 50 over the 150
        // most recent unscanned threads (~1 s); pmap preserves input
        // order, so the first 20 hits stay the most recent ones.
        const sorted = entries.slice().sort((a, b) => (b.lastAt || 0) - (a.lastAt || 0));
        const candidates = [];
        for (const t of sorted) {
          if (candidates.length >= 150) break;
          if (seen.has(t.key)) continue;
          candidates.push(t);
        }
        const scanned = await pmap(candidates, 50, async (t) => {
          const thread = await loadThread(s, t.key);
          const bodyHit = (thread.messages || []).find((m) => m && typeof m.body === 'string' && searchHayHit(m.body, rawQ));
          if (!bodyHit) return null;
          const at = Math.max(0, bodyHit.body.toLowerCase().indexOf(searchTokens(rawQ)[0] || rawQ));
          const start = Math.max(0, at - 40);
          return { ...t, preview: (start > 0 ? '…' : '') + bodyHit.body.slice(start, start + 120) };
        });
        for (const hitT of scanned) {
          if (found.length >= 20) break;
          if (hitT) { found.push(hitT); seen.add(hitT.key); }
        }
      }
      /* Strong name hit first (Enter opens the top row — it must be
         the person named, not the newest substring hit), then newest. */
      found.sort((a, b) => ((b._searchStrong ? 1 : 0) - (a._searchStrong ? 1 : 0)) ||
        ((b.lastAt || 0) - (a.lastAt || 0)));
      if (found.length > 20) found.length = 20;
      // Name/address enrichment, same as the threads action
      // (Dec 2, 2026 — R2: parallel batches of 50, not 10); a missing
      // enrollment leaves the entry as-is.
      const needsContact = found.filter((t) => !t.name || !t.address1);
      await pmap(needsContact, 50, async (t) => {
        const contact = await loadEnrollmentContact(event, t.key);
        applyEnrollmentContact(t, contact);
        return true;
      });
      const searchStars = (await readJson(s, 'stars').catch(() => null)) || {};
      for (const t of found) { t.starred = !!searchStars[t.key]; delete t._searchStrong; }
      return ok({ threads: found, count: found.length });
    }

    if (action === 'star-set') {
      // Dec 1, 2026 — Conversations parity (HL star on every row).
      const rawPhone = body.phone;
      if (!rawPhone) return bad('Missing phone.');
      let key;
      try {
        key = lib.phoneKey(rawPhone);
      } catch (e) {
        return bad('Invalid phone number.');
      }
      const stars = (await readJson(s, 'stars')) || {};
      if (body.starred === true) stars[key] = true;
      else delete stars[key];
      await writeJson(s, 'stars', stars);
      return ok({ ok: true, starred: !!stars[key] });
    }

    if (action === 'tag-set') {
      // Dec 1, 2026 — Conversations parity (HL Tags × / +): remove or
      // add one tag on the enrollment record. The `dnc` tag is never
      // removed here — unsealing goes through the DND panel (P20/P21),
      // which owns the seal; removing `dnc` by hand would desync the
      // seal from its tag.
      const rawPhone = body.phone;
      const tag = cleanStr(body.tag, 100);
      if (!rawPhone || !tag) return bad('Missing phone or tag.');
      if (String(tag).trim().toLowerCase() === 'dnc') return bad('The dnc tag is managed by the DND panel — unblock there.');
      let key;
      try {
        key = lib.phoneKey(rawPhone);
      } catch (e) {
        return bad('Invalid phone number.');
      }
      const es = enrollStore(event);
      const rec = (await readJson(es, key)) || null;
      if (!rec) return bad('No enrollment record for this contact.');
      const tags = Array.isArray(rec.tags) ? rec.tags.map((t) => String(t)) : [];
      const lower = tags.map((t) => t.toLowerCase());
      if (body.remove === true) {
        const at = lower.indexOf(tag.toLowerCase());
        if (at !== -1) tags.splice(at, 1);
      } else if (lower.indexOf(tag.toLowerCase()) === -1) {
        tags.push(tag);
      }
      rec.tags = tags;
      await writeJson(es, key, rec);
      return ok({ ok: true, tags });
    }

    if (action === 'mark-read') {
      // Dec 14, 2026 — Troy: "every button working 100%." Mark as
      // read had NO API action: the page re-opened the already-open
      // thread via selectThread(atTop), which short-circuits without
      // fetching (real-open cache guard), so the server never cleared
      // unread — clicked 3x live, stayed unread. Explicit action now,
      // symmetric with mark-unread; saveThread markRead:true so the
      // concurrent-bump MAX merge cannot resurrect the count.
      const rawPhone = body.phone;
      if (!rawPhone) return bad('Missing phone.');
      let key;
      try {
        key = lib.phoneKey(rawPhone);
      } catch (e) {
        return bad('Invalid phone number.');
      }
      const existing = await readJson(s, key);
      if (!existing || !Array.isArray(existing.messages)) return bad('No conversation for this phone.');
      const thread = await loadThread(s, key);
      const wasUnread = thread.unread || 0;
      thread.unread = 0;
      thread.updatedAt = Date.now();
      await saveThread(s, thread, { markRead: true });
      return ok({ ok: true, unread: 0, markedRead: wasUnread });
    }

    if (action === 'mark-unread') {
      // Dec 1, 2026 — Conversations parity (HL "Mark as unread"): the
      // thread action auto-marks read on open with no way back. Sets
      // unread=1 on the thread + index so the row badges again.
      const rawPhone = body.phone;
      if (!rawPhone) return bad('Missing phone.');
      let key;
      try {
        key = lib.phoneKey(rawPhone);
      } catch (e) {
        return bad('Invalid phone number.');
      }
      // Dec 20, 2026 elite sweep B: same existence guard as
      // mark-read/archive/note — loadThread fabricates an empty
      // shell for a missing key, so an unguarded mark-unread on a
      // deleted/nonexistent phone resurrected a phantom unread
      // thread + index row. Never create a thread here.
      const existing = await readJson(s, key);
      if (!existing || !Array.isArray(existing.messages)) return bad('No conversation for this phone.');
      const thread = await loadThread(s, key);
      thread.unread = Math.max(thread.unread || 0, 1);
      thread.updatedAt = Date.now();
      await saveThread(s, thread);
      return ok({ ok: true, unread: thread.unread });
    }

    // Dec 2, 2026 — R2: the dead duplicate `search` + `star-set`
    // handler blocks that used to sit here were removed. They were
    // unreachable (the live handlers above always return), so editing
    // them changed nothing — the duplicate is why a search fix could
    // land in the wrong copy and never take effect.




    if (action === 'delete-thread') {
      // Dec 1, 2026 — Conversations parity (HL Delete Conversation):
      // removes the thread record from the conversations store AND
      // its entry from the 'index' doc. The enrollment / contact
      // record lives in the cc-enrollments store and is never
      // touched — deleting a conversation deletes no contact and
      // no enrollment. Idempotent: deleting a phone with no thread
      // still returns ok (the end state is the same). Same
      // signed-in auth as the other mutating actions (checked at
      // the top of the handler).
      const rawPhone = body.phone;
      if (!rawPhone) return bad('Missing phone.');
      let key;
      try {
        key = lib.phoneKey(rawPhone);
      } catch (e) {
        return bad('Invalid phone number.');
      }
      await s.delete(key);
      const idx = await loadIndex(s);
      delete idx.threads[key];
      idx.updatedAt = Date.now();
      await writeJson(s, INDEX_KEY, idx);
      return ok({ ok: true });
    }

    if (action === 'archive-thread') {
      // Dec 1, 2026 — Conversations parity (HL Archive): sets
      // thread.archived on the stored thread record and mirrors
      // the flag onto its index entry (saveThread does the
      // mirroring), so the threads list can exclude it without
      // loading the record. Unarchive with {archived:false}. The
      // single thread action still returns an archived thread
      // (direct open / ?thread= link). Archiving a phone with no
      // conversation is a caller error — no empty archived shell
      // is created.
      const rawPhone = body.phone;
      if (!rawPhone) return bad('Missing phone.');
      let key;
      try {
        key = lib.phoneKey(rawPhone);
      } catch (e) {
        return bad('Invalid phone number.');
      }
      const existing = await readJson(s, key);
      if (!existing || !Array.isArray(existing.messages)) return bad('No conversation for this phone.');
      const thread = await loadThread(s, key);
      thread.archived = body.archived === true;
      thread.updatedAt = Date.now();
      await saveThread(s, thread);
      return ok({ ok: true, archived: thread.archived });
    }

    // ---- Conversations settings + Manual Actions (Dec 1, 2026 —
    // one-clean-fix): the Settings tab used to be an SLA stub ("No
    // SLA are set") and Manual Actions had no working create — both
    // are real now, backed by two docs in this same store.
    // settings-get returns the merged settings (defaults fill any
    // gap, so an old doc never breaks the panel); settings-set
    // whitelists its fields (SLA minutes, team names, notify
    // toggles) and merges over the stored doc. Manual Actions tasks
    // are a plain list: create appends, complete removes.
    // Team seed: the real team (Troy, Paula, Irish) — editable in
    // Settings, never invented names.
    const SETTINGS_KEY = 'settings';
    const MANUAL_ACTIONS_KEY = 'manual-actions';
    const DEFAULT_SETTINGS = {
      sla: { enabled: false, firstResponseMin: 15, resolutionMin: 60 },
      team: ['Troy Thomas', 'Paula Thomas', 'Irish Manay'],
      notify: { bellReplies: true, bellFailures: true, soundReplies: false },
    };
    function mergeSettings(stored) {
      const s0 = (stored && typeof stored === 'object') ? stored : {};
      const sla0 = (s0.sla && typeof s0.sla === 'object') ? s0.sla : {};
      const n0 = (s0.notify && typeof s0.notify === 'object') ? s0.notify : {};
      return {
        sla: {
          enabled: sla0.enabled === true,
          firstResponseMin: clampInt(sla0.firstResponseMin, 1, 1440, DEFAULT_SETTINGS.sla.firstResponseMin),
          resolutionMin: clampInt(sla0.resolutionMin, 1, 1440, DEFAULT_SETTINGS.sla.resolutionMin),
        },
        team: (Array.isArray(s0.team) && s0.team.length ? s0.team : DEFAULT_SETTINGS.team)
          .map((n) => String(n || '').trim()).filter(Boolean).slice(0, 20),
        notify: {
          bellReplies: n0.bellReplies !== false,
          bellFailures: n0.bellFailures !== false,
          soundReplies: n0.soundReplies === true,
        },
      };
    }
    function clampInt(v, lo, hi, dflt) {
      const n = parseInt(v, 10);
      if (!Number.isFinite(n)) return dflt;
      return Math.max(lo, Math.min(hi, n));
    }
    function newTaskId() {
      try {
        if (crypto && typeof crypto.randomUUID === 'function') return 'ma-' + crypto.randomUUID();
      } catch (e) { /* fall through */ }
      return 'ma-' + Date.now().toString(36) + '-' + Math.floor(Math.random() * 1e6).toString(36);
    }

    if (action === 'settings-get') {
      const stored = await readJson(s, SETTINGS_KEY);
      return ok({ settings: mergeSettings(stored) });
    }

    if (action === 'settings-set') {
      const incoming = (body && body.settings && typeof body.settings === 'object') ? body.settings : {};
      const stored = await readJson(s, SETTINGS_KEY);
      const cur = mergeSettings(stored);
      if (incoming.sla && typeof incoming.sla === 'object') {
        if (typeof incoming.sla.enabled === 'boolean') cur.sla.enabled = incoming.sla.enabled;
        if (incoming.sla.firstResponseMin !== undefined) cur.sla.firstResponseMin = clampInt(incoming.sla.firstResponseMin, 1, 1440, cur.sla.firstResponseMin);
        if (incoming.sla.resolutionMin !== undefined) cur.sla.resolutionMin = clampInt(incoming.sla.resolutionMin, 1, 1440, cur.sla.resolutionMin);
      }
      if (Array.isArray(incoming.team)) {
        const names = incoming.team.map((n) => String(n || '').trim()).filter(Boolean).slice(0, 20);
        if (names.length) cur.team = names;
      }
      if (incoming.notify && typeof incoming.notify === 'object') {
        if (typeof incoming.notify.bellReplies === 'boolean') cur.notify.bellReplies = incoming.notify.bellReplies;
        if (typeof incoming.notify.bellFailures === 'boolean') cur.notify.bellFailures = incoming.notify.bellFailures;
        if (typeof incoming.notify.soundReplies === 'boolean') cur.notify.soundReplies = incoming.notify.soundReplies;
      }
      await writeJson(s, SETTINGS_KEY, cur);
      return ok({ settings: cur });
    }

    if (action === 'ma-list') {
      const doc = (await readJson(s, MANUAL_ACTIONS_KEY)) || {};
      const tasks = Array.isArray(doc.tasks) ? doc.tasks : [];
      return ok({ tasks });
    }

    if (action === 'ma-create') {
      const workflow = String((body && body.workflow) || '').trim();
      const assignee = String((body && body.assignee) || '').trim();
      if (!workflow) return bad('Choose a workflow first.');
      if (!assignee) return bad('Choose an assignee first.');
      const doc = (await readJson(s, MANUAL_ACTIONS_KEY)) || {};
      const tasks = Array.isArray(doc.tasks) ? doc.tasks : [];
      const task = {
        id: newTaskId(),
        workflow: workflow.slice(0, 120),
        assignee: assignee.slice(0, 80),
        contact: String((body && body.contact) || '').trim().slice(0, 120),
        type: 'Manual',
        status: 'Pending',
        dateAdded: new Date().toISOString(),
      };
      tasks.unshift(task);
      await writeJson(s, MANUAL_ACTIONS_KEY, { tasks: tasks.slice(0, 200) });
      return ok({ task, tasks: tasks.slice(0, 200) });
    }

    if (action === 'ma-complete') {
      const id = String((body && body.id) || '').trim();
      if (!id) return bad('Missing task id.');
      const doc = (await readJson(s, MANUAL_ACTIONS_KEY)) || {};
      const tasks = (Array.isArray(doc.tasks) ? doc.tasks : []).filter((t) => t && t.id !== id);
      await writeJson(s, MANUAL_ACTIONS_KEY, { tasks });
      return ok({ tasks });
    }

    if (action === 'snippets') {
      const ss = snippetsStore(event);
      let doc = await readJson(ss, SNIPPETS_KEY);
      if (!doc || !Array.isArray(doc.snippets)) {
        // First call seeds the 23 names copied verbatim from live
        // HL. Bodies seed EMPTY — never invented — with the row
        // marked body-pending until the copy pass fills it.
        const now = Date.now();
        doc = {
          snippets: SNIPPET_SEED_NAMES.map((name) => ({
            id: crypto.randomUUID(), name, body: '', folder: 'General', type: 'SMS',
            createdAt: now, updatedAt: now, bodyPending: true,
          })),
          folders: ['General'],
          seededAt: SNIPPET_SEED_DATE,
        };
        await writeJson(ss, SNIPPETS_KEY, doc);
      }
      return ok({ snippets: doc.snippets || [], folders: doc.folders || ['General'], seededAt: doc.seededAt || null });
    }

    if (action === 'snippet-save') {
      const ss = snippetsStore(event);
      const doc = (await readJson(ss, SNIPPETS_KEY)) || { snippets: [], folders: ['General'] };
      const snippets = Array.isArray(doc.snippets) ? doc.snippets : [];
      const name = String((body && body.name) || '').trim();
      if (!name) return bad('Snippet name is required.');
      const snipBody = String((body && body.body) || '');
      const folder = String((body && body.folder) || 'General').trim() || 'General';
      const type = String((body && body.type) || 'SMS').trim() || 'SMS';
      const id = String((body && body.id) || '').trim();
      const now = Date.now();
      let saved = null;
      if (id) {
        saved = snippets.find((s) => s && s.id === id) || null;
        if (!saved) return bad('Unknown snippet.');
        saved.name = name; saved.body = snipBody; saved.folder = folder; saved.type = type;
        saved.updatedAt = now; saved.bodyPending = snipBody.trim() === '';
      } else {
        saved = { id: crypto.randomUUID(), name, body: snipBody, folder, type, createdAt: now, updatedAt: now, bodyPending: snipBody.trim() === '' };
        snippets.push(saved);
      }
      if (!doc.folders.includes(folder)) doc.folders.push(folder);
      doc.snippets = snippets;
      await writeJson(ss, SNIPPETS_KEY, doc);
      return ok({ snippet: saved });
    }

    if (action === 'snippet-delete') {
      const ss = snippetsStore(event);
      const id = String((body && body.id) || '').trim();
      if (!id) return bad('Missing snippet id.');
      const doc = (await readJson(ss, SNIPPETS_KEY)) || { snippets: [], folders: ['General'] };
      doc.snippets = (Array.isArray(doc.snippets) ? doc.snippets : []).filter((s) => s && s.id !== id);
      await writeJson(ss, SNIPPETS_KEY, doc);
      return ok({ ok: true });
    }

    if (action === 'snippet-folder-save') {
      const ss = snippetsStore(event);
      const name = String((body && body.name) || '').trim();
      if (!name) return bad('Folder name is required.');
      const doc = (await readJson(ss, SNIPPETS_KEY)) || { snippets: [], folders: ['General'] };
      if (!doc.folders.includes(name)) doc.folders.push(name);
      await writeJson(ss, SNIPPETS_KEY, doc);
      return ok({ folders: doc.folders });
    }

    if (action === 'trigger-links') {
      let data;
      try {
        data = await hlFetchLinks(`/links/?locationId=${encodeURIComponent(hlLocationId())}`);
      } catch (e) {
        // HL read failed (no token, 403 scope/location block, network)
        // — report it plainly so the panel never shows a fake "No
        // links available." for a read that never happened.
        return ok({ ok: false, links: [], error: String((e && e.message) || e).slice(0, 200) });
      }
      const raw = (data && (data.links || (data.data && data.data.links))) || (Array.isArray(data) ? data : []);
      const ts = triggerLinksStore(event);
      const seen = (await readJson(ts, TRIGGER_LINKS_SEEN_KEY)) || {};
      const nowIso = new Date().toISOString();
      let seenDirty = false;
      const links = (Array.isArray(raw) ? raw : []).map((l) => {
        const id = String((l && l.id) || '');
        if (id && !seen[id]) { seen[id] = nowIso; seenDirty = true; }
        return mapHlLink(l, seen[id] || null);
      });
      if (seenDirty) await writeJson(ts, TRIGGER_LINKS_SEEN_KEY, seen);
      return ok({ ok: true, links });
    }

    if (action === 'trigger-link-create') {
      const name = String((body && body.name) || '').trim();
      const redirectTo = String((body && body.redirectTo) || '').trim();
      if (!name) return bad('Link name is required.');
      if (!redirectTo) return bad('Destination URL is required.');
      let data;
      try {
        data = await hlFetchLinks('/links/', { method: 'POST', body: { name, redirectTo } });
      } catch (e) {
        return json(502, { error: String((e && e.message) || e).slice(0, 300) });
      }
      const created = (data && (data.link || (data.data && data.data.link))) || data || {};
      return ok({ link: mapHlLink(created, new Date().toISOString()) });
    }

    if (action === 'trigger-link-update') {
      const id = String((body && body.id) || '').trim();
      const name = String((body && body.name) || '').trim();
      const redirectTo = String((body && body.redirectTo) || '').trim();
      if (!id) return bad('Missing link id.');
      if (!name) return bad('Link name is required.');
      if (!redirectTo) return bad('Destination URL is required.');
      let data;
      try {
        data = await hlFetchLinks(`/links/${encodeURIComponent(id)}`, { method: 'PUT', body: { name, redirectTo } });
      } catch (e) {
        return json(502, { error: String((e && e.message) || e).slice(0, 300) });
      }
      const updated = (data && (data.link || (data.data && data.data.link))) || data || {};
      return ok({ link: mapHlLink(updated, null) });
    }

    if (action === 'trigger-link-delete') {
      const id = String((body && body.id) || '').trim();
      if (!id) return bad('Missing link id.');
      try {
        await hlFetchLinks(`/links/${encodeURIComponent(id)}`, { method: 'DELETE' });
      } catch (e) {
        return json(502, { error: String((e && e.message) || e).slice(0, 300) });
      }
      return ok({ ok: true });
    }

    if (action === 'numbers') {
      return ok(buildNumbersPayload());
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
      // Credit diet (Dec 10, 2026): 20s TTL meant the 30s page tick
      // re-scanned the whole thread store on EVERY tick. Troy accepted
      // a few minutes for aggregate counts: 3-minute TTL (memory
      // first, then the shared Blobs entry), ETag/304 on repeats, and
      // ?fresh=1 bypasses for an explicit Refresh. Counts are the
      // same exact census, computed at most once per 3 minutes.
      const wantFresh = params.fresh === '1' || body.fresh === true;
      if (!wantFresh && statsMemCache && statsMemCache.date === today &&
          Date.now() - statsMemCache.savedAt < STATS_TTL_MS) {
        return okEtag(event, statsMemCache.payload, '"stats-' + today + '-' + statsMemCache.savedAt + '"');
      }
      try {
        const cached = wantFresh ? null : await readJson(s, cacheKey);
        if (cached && cached.payload && cached.payload.date === today &&
            typeof cached.savedAt === 'number' &&
            Date.now() - cached.savedAt < STATS_TTL_MS) {
          statsMemCache = { date: today, savedAt: cached.savedAt, payload: cached.payload };
          return okEtag(event, cached.payload, '"stats-' + today + '-' + cached.savedAt + '"');
        }
      } catch (e) { /* fall through to a live compute */ }
      // Dec 2, 2026 — R3: read through the rebuild, same as threads
      // — a dead index must not zero the header while the records
      // are still there. The diag rides the payload.
      const { index: idx, diag } = await loadIndexWithRebuild(s);
      // Counts come from smsDailyCensus over the scanned threads
      // (below) — one deduped ET census, by market AND department.
      // Dec 1, 2026 (status truth — failure census): the counts above
      // say HOW MANY failed / await delivery, never WHY or WHICH.
      // Collect today's per-record detail in the same scan (no extra
      // store reads): failures carry the carrier code + reason +
      // sender number + body preview, so the cause is readable from
      // the dashboard instead of a mystery; awaiting carries the age
      // so a stuck confirmation is distinguishable from a message
      // sent 2 minutes ago. Capped at 300 each (a day's drip); newest
      // first. The census rides the 20s stats cache below.
      const failures = [];
      const awaiting = [];
      const censusBody = (t) => previewText(String(t || ''), 120);
      // Thread loads run in parallel batches of 50 (Dec 2, 2026 —
      // R2): the Nov 28 batches of 10 were ~52 sequential rounds at
      // 519 threads, so at production Blobs latency (~200 ms/round)
      // the scan took 11+ s and Netlify killed the function at the
      // 10 s limit — the header cards sat at "…" forever while the
      // list (same timeout) never rendered. Parallel loads (~2 s)
      // with a 7 s deadline: on timeout the STALE stats cache (any
      // age, flagged stale + savedAt) answers instead of nothing —
      // real numbers, just older — and the next tick retries the
      // full scan. No cache at all → the throw below, and the header
      // shows "—", never a stale zero.
      // Credit diet: today's census can only live in threads touched
      // in the last 30h (a message dated today ET is <25h old even on
      // a DST day; the index lastAt is that thread's newest message).
      // Legacy entries with no lastAt are always read. Exact counts,
      // a fraction of the reads — old history is not re-read to count
      // today. (Index maintained on every save + repaired 1/min.)
      const statsCutoff = Date.now() - 30 * 3600000;
      const keys = Object.keys(idx.threads).filter((k) => {
        const t = idx.threads[k] || {};
        return typeof t.lastAt !== 'number' || !t.lastAt || t.lastAt >= statsCutoff;
      });
      let scannedThreads = [];
      const scan = (async () => {
        const loaded = await pmap(keys, 100, (key) => loadThread(s, key));
        scannedThreads = loaded;
        for (const thread of loaded) {
          if (!thread || !Array.isArray(thread.messages)) continue;
          // Dec 2, 2026 — R3: one corrupt thread (a message with no
          // `at`, a non-string body) must not reject the whole scan
          // and 503 every card — skip that thread, count the rest.
          try {
            for (const m of thread.messages) {
              if (etDateString(m.at) !== today) continue;
            if (m.dir === 'in') { /* census counts replies */ }
            else if (m.status === 'delivered' || m.status === 'sent') {
              // Dec 10, 2026 audit: count awaiting in the census
              // itself. The header card printed `queued` under
              // "Awaiting delivery confirmation" (1) while the
              // Analytics awaiting table listed every sent-but-
              // unconfirmed message too (93) — same label, two
              // numbers. awaiting = sent-unconfirmed + queued,
              // uncapped, per market and in totals.
              if (m.status === 'sent' && awaiting.length < 300) {
                // 'sent' = accepted by Telnyx, delivery unconfirmed.
                // Delivered = sent − awaiting; the awaiting list IS
                // the unconfirmed set, with ages, so a stuck
                // confirmation is distinguishable from a message sent
                // 2 minutes ago.
                awaiting.push({
                  phone: thread.phone || '', name: thread.name || '', market: thread.market || '',
                  status: 'sent', at: m.at,
                  ageMin: Math.max(0, Math.round((Date.now() - (m.at || 0)) / 60000)),
                  from: m.from || '', body: censusBody(m.body),
                });
              }
            } else if (m.status === 'queued') {
              if (awaiting.length < 300) {
                // 'queued' = not yet sent (pre-send store). Engine
                // sends never sit here; a non-zero count is itself a
                // signal (manual send mid-flight, or a stale record).
                awaiting.push({
                  phone: thread.phone || '', name: thread.name || '', market: thread.market || '',
                  status: 'queued', at: m.at,
                  ageMin: Math.max(0, Math.round((Date.now() - (m.at || 0)) / 60000)),
                  from: m.from || '', body: censusBody(m.body),
                });
              }
            } else if (m.status === 'failed') {
              if (failures.length < 300) {
                const nm = normalizeFailedMessage(m);
                failures.push({
                  phone: thread.phone || '', name: thread.name || '', market: thread.market || '',
                  at: m.at, failureCode: nm.failureCode || '', failureReason: nm.failureReason || '',
                  from: m.from || '', body: censusBody(m.body),
                  archived: !!thread.archived,
                });
              }
            }
            }
          } catch (e) {
            console.error('[cc-conversations-api] stats scan skipped a corrupt thread:', String((e && e.message) || e).slice(0, 120));
          }
        }
      })();
      const scanRes = await withDeadline(scan, 7000);
      if (scanRes.timedOut) {
        const stale = await readJson(s, cacheKey).catch(() => null);
        if (stale && stale.payload) {
          console.error('[cc-conversations-api] stats scan timed out after 7s — serving stale cache');
          return ok({ ...stale.payload, stale: true, savedAt: stale.savedAt || null, completeness: { ...((stale.payload && stale.payload.completeness) || {}), complete: false, staleCache: true } });
        }
        throw new Error('stats scan timed out after 7s with no cached stats to serve');
      }
      // §4: `sent` is the ACCEPTED count — status 'sent' (Telnyx
      // accepted, delivery unconfirmed) or 'delivered'. Dec 1, 2026:
      // sends are appended 'sent', so the status-derived count rises
      // the moment a send lands instead of only when the delivery
      // receipt arrives; the confirmed-delivered subset is sent −
      // awaiting (the awaiting census below). The engine counter
      // counts every Telnyx-ACCEPTED send — including the ones the
      // carrier later spam-blocks (status 'failed') and the ones
      // still awaiting delivery confirmation (status 'sent') — so
      // taking it raw double-counted: sent+failed+queued exceeded
      // the attempts. Confirmed = counter − failed − queued, floored
      // at 0, and still MAX'd with the status-derived count so a
      // manual Conversations send (which never touches the engine
      // counter) is counted once its delivery confirms. Fail-soft:
      // an unreadable enrollments store keeps the status-derived
      // count rather than failing stats. (Nov 28, 2026: 125 accepted
      // = 56 failed + 10 awaiting + 59 confirmed.)
      // Dec 19, 2026 census: deduped, ET window, accepted vs
      // delivered vs queued vs failed, by market and department.
      const census = smsDailyCensus(scannedThreads, today);
      const perMarket = census.perMarket;
      const perDepartment = census.perDepartment;
      const totals = census.totals;
      const completeness = { ...census.completeness, incompleteDepartments: [] };
      // Engine counter reconciliation: the counter counts every
      // Telnyx-ACCEPTED workflow send, including ones later
      // spam-blocked (status failed). The old adjustment subtracted
      // ALL failed+queued in the market — including Amber/manual
      // failures the counter never counted — understating sent.
      // Subtract only workflow-department failed+queued, prorated
      // by market share is unknowable, so apply the counter floor
      // per market against that market's workflow share of
      // failures only when the market is the workflow's own: use
      // census workflow totals as the bound. If the counter says
      // more accepted than the census can account for, flag
      // incomplete instead of inventing the difference into sent.
      let engineCounter = {};
      try {
        const es = enrollStore(event);
        const counter = (await readJson(es, 'counter-' + today)) || null;
        engineCounter = (counter && counter.markets) || {};
        let counterTotal = 0, unaccounted = 0;
        for (const [mkt, n] of Object.entries(engineCounter)) {
          const count = Number(n) || 0;
          counterTotal += count;
          const w = census.workflowByMarket[mkt] || emptySmsBucket();
          const missing = count - (w.sent + w.failed + w.queued);
          if (missing > 0) {
            // Counter is bumped only after Telnyx accepts, so these
            // are verified accepted sends whose thread record the
            // census cannot see (index race / lost append). Add
            // them to accepted (awaiting confirmation) and flag
            // incomplete — corrected total, honest provenance.
            unaccounted += missing;
            const pm = perMarket[mkt] || (perMarket[mkt] = emptySmsBucket());
            const wf = perDepartment.workflow || (perDepartment.workflow = emptySmsBucket());
            for (const b of [pm, wf, totals]) { b.sent += missing; } // delivery state unknown — not awaiting, not delivered
          }
        }
        if (unaccounted > 0) {
          completeness.engineCounterUnaccounted = unaccounted;
          completeness.complete = false;
        }
        completeness.engineCounterTotal = counterTotal;
      } catch (e) { completeness.incompleteDepartments.push('workflow-counter'); completeness.complete = false; }
      // Departments outside cc-conversations: buyer blast (own
      // daily counters per market) and contract signing (doc
      // records). Fold their accepted/failed into department +
      // company totals; a read failure flags incomplete — the
      // total is then a floor, labeled as such, never exact.
      try {
        const bs = namedStore(event, 'cc-buyer-blast-log');
        const dept = perDepartment['buyer-blast'] || (perDepartment['buyer-blast'] = emptySmsBucket());
        for (const mkt of ['indianapolis', 'carolina', 'alabama', 'florida', 'kansascity', 'cleveland', 'dayton']) {
          const c = await readJson(bs, 'counter-' + today + '-' + mkt + '.json');
          const n = c ? (Number(c.sms) || 0) : 0;
          if (n > 0) { dept.sent += n; dept.awaiting += n; totals.sent += n; totals.awaiting += n; }
        }
        dept.attempts = dept.sent + dept.failed + dept.queued;
      } catch (e) { completeness.incompleteDepartments.push('buyer-blast'); completeness.complete = false; }
      try {
        const cs2 = namedStore(event, 'cc-contract-signing');
        const dept = perDepartment.contracts || (perDepartment.contracts = emptySmsBucket());
        const listed = await cs2.list({ prefix: 'doc-' });
        const keys2 = ((listed && listed.blobs) || []).map((b) => b.key).filter(Boolean).slice(0, 500);
        const docs = await pmap(keys2, 50, (k) => readJson(cs2, k));
        for (const doc of docs) {
          if (!doc || doc.test) continue;
          for (const rec of [doc.sms, doc.paulaSigningSms]) {
            if (!rec || etDateString(rec.at) !== today) continue;
            if (rec.sent) { dept.sent += 1; dept.awaiting += 1; totals.sent += 1; totals.awaiting += 1; }
            else if (rec.attempted || rec.reason) { dept.failed += 1; totals.failed += 1; }
          }
        }
        dept.attempts = dept.sent + dept.failed + dept.queued;
      } catch (e) { completeness.incompleteDepartments.push('contracts'); completeness.complete = false; }
      for (const obj of [perMarket, perDepartment]) {
        for (const b of Object.values(obj)) b.attempts = b.sent + b.failed + b.queued;
      }
      totals.attempts = totals.sent + totals.failed + totals.queued;
      // Census lists, newest first (the scan visits threads in index
      // order, not time order). engineCounter is the raw per-market
      // ACCEPTED count from the enrollments store — the "312 vs 63"
      // question Dec 1: that cumulative-looking figure lives in the
      // enrollment store, while perMarket/totals here are today's
      // conversation-store census. Both are shown so neither is
      // mistaken for the other.
      failures.sort((a, b) => (b.at || 0) - (a.at || 0));
      awaiting.sort((a, b) => (b.at || 0) - (a.at || 0));
      // Dec 1, 2026 — failures census reconciliation: the header
      // counts failed ATTEMPTS (totals.failed, uncapped) while the
      // list shows at most one row per attempt (capped at 300). Group
      // by phone so the UI can say "N sends across D contacts" and
      // reconcile against the header total even in a grouped view.
      // failedThreads is capped by the same 300-entry failures list.
      const failedByPhone = {};
      for (const f of failures) {
        const k = f.phone || '';
        if (!failedByPhone[k]) failedByPhone[k] = { phone: f.phone || '', name: f.name || '', market: f.market || '', attempts: 0, codes: {}, lastAt: 0 };
        const g = failedByPhone[k];
        g.attempts += 1;
        if (f.failureCode) g.codes[f.failureCode] = (g.codes[f.failureCode] || 0) + 1;
        if ((f.at || 0) > (g.lastAt || 0)) { g.lastAt = f.at; if (f.name) g.name = f.name; if (f.market) g.market = f.market; }
      }
      const failedThreads = Object.values(failedByPhone).sort((a, b) => (b.lastAt || 0) - (a.lastAt || 0));
      totals.failedThreads = failedThreads.length;
      const payload = { date: today, perMarket, perDepartment, totals, failures, failedThreads, awaiting, engineCounter, completeness, diag };
      const savedAt = Date.now();
      payload.savedAt = savedAt;
      statsMemCache = { date: today, savedAt, payload };
      try {
        await writeJson(s, cacheKey, { payload, savedAt });
      } catch (e) { /* fail-soft: stats still return the live payload */ }
      return okEtag(event, payload, '"stats-' + today + '-' + savedAt + '"');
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
      // Credit diet: one 50-wide pool, not sequential rounds of 10 —
      // the bell polls every minute on every open page.
      await pmap(needsName, 50, async (g) => {
          let key = '';
          try {
            key = lib.phoneKey(g.phone || g.key);
          } catch (e) {
            key = String(g.phone || g.key || '').replace(/\D/g, '');
          }
          if (!key) return;
          const contact = await loadEnrollmentContact(event, key);
          if (contact && contact.name) g.name = contact.name;
      });
      // Split (Nov 28, 2026): `flags` is open groups ONLY, so the
      // badge (openCount) and the panel list (flags.length) can never
      // disagree again — the old shape returned resolved-only groups
      // inside flags, so the badge (8) and the panel list (13)
      // counted different things. Resolved-only groups ride
      // separately in `resolvedFlags` (panel history). openCount is
      // flags.length by construction. groupNotifFlags() itself is
      // unchanged (open groups first).
      const nowMs = Date.now();
      const visible = grouped.filter((g) => !isStaleTerminalCallFlag(g, nowMs));
      const flagRows = visible.filter((g) => g.count > 0);
      const resolvedFlags = visible.filter((g) => g.count === 0);
      // All alert sources: unread conversations + missed calls from
      // the index, merged by phone with flag rows. Fail-soft: an
      // index read failure flags incomplete, never a fake total.
      let derived = [], bellComplete = true;
      try {
        const idx = await loadIndex(s);
        const represented = flagRows.map((g) => String(g.phone || g.key || '').replace(/\D/g, '')).filter(Boolean);
        derived = bellDerivedRows(idx.threads || {}, represented, await loadBellDismissed(s));
      } catch (e) { bellComplete = false; }
      const openFlags = flagRows.concat(derived)
        .sort((a, b) => ((b.eventAt || b.inboundAt || b.flaggedAt || 0) - (a.eventAt || a.inboundAt || a.flaggedAt || 0)));
      const byType = {};
      for (const r of openFlags) byType[r.type || 'unanswered'] = (byType[r.type || 'unanswered'] || 0) + 1;
      return ok({ flags: openFlags, resolvedFlags, openCount: openFlags.length,
        byType, derivedCount: derived.length, complete: bellComplete,
        hiddenStaleTerminal: grouped.length - visible.length, generatedAt: nowMs });
    }

    if (action === 'notification-dismiss') {
      const wd = watchdog();
      if (!wd || typeof wd.dismissFlag !== 'function') {
        return serverError('cc-watchdog is not available yet.');
      }
      // Bulk clear-all (Dec 28, 2026): server-side truth, not the
      // page's loaded ids — every open flag + every derived
      // unread/missed/STOP row in one call, permanently stamped.
      if (body.all === true || params.all === '1') {
        let flagIds = [];
        if (typeof wd.listFlags === 'function') {
          const listed = await wd.listFlags(event);
          flagIds = ((listed && listed.flags) || [])
            .filter((f) => f && (f.status === 'open' || f.status == null))
            .map((f) => f.id).filter(Boolean);
        }
        let dismissedFlags = 0;
        if (flagIds.length) {
          if (typeof wd.dismissFlags === 'function') {
            const r = await wd.dismissFlags(flagIds, event);
            dismissedFlags = (r && r.dismissed) || flagIds.length;
          } else {
            for (const one of flagIds) await wd.dismissFlag(one, event);
            dismissedFlags = flagIds.length;
          }
        }
        const idx = await loadIndex(s);
        const cleared = await clearDerivedPhones(s, derivedPhonesFromIndex(idx.threads || {}));
        return ok({ ok: true, all: true, dismissedFlags, clearedDerived: cleared.cleared,
          dismissed: dismissedFlags + cleared.cleared });
      }
      const id = body.id || params.id;
      if (!id) return bad('Missing flag id.');
      // A grouped row's id is comma-joined flag ids — dismiss them all.
      const ids = String(id).split(',').map((x) => x.trim()).filter(Boolean);
      const flagIds = ids.filter((one) => one.indexOf('derived:') !== 0);
      const phones = ids.filter((one) => one.indexOf('derived:') === 0)
        .map((one) => one.slice('derived:'.length));
      if (flagIds.length) {
        // Dismissing a phone's flags must ALSO stamp its derived
        // row — the flag row hid the derived row (merged by phone),
        // so flag-only dismiss made the derived alert resurface on
        // the next poll. dismissFlags returns the phones it hit.
        if (typeof wd.dismissFlags === 'function') {
          const r = await wd.dismissFlags(flagIds, event);
          if (r && Array.isArray(r.phones)) phones.push(...r.phones);
        } else {
          for (const one of flagIds) {
            const r = await wd.dismissFlag(one, event);
            if (r && r.phone) phones.push(r.phone);
          }
        }
      }
      const cleared = await clearDerivedPhones(s, phones);
      return ok({ ok: true, id, dismissed: ids.length, clearedDerived: cleared.cleared });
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
  lastManualAtOf,
  loadOpportunity,
  formatOpportunity,
  nameIsPhoneLike,
  loadEnrollmentContact,
  searchTokens,
  searchHayHit,
  searchStrongName,
  searchEnrollmentsByName,
  extractAddressFromMessages,
  applyEnrollmentContact,
  parseFailureCode,
  normalizeFailedMessage,
  failureCodeFromTelnyx,
  enrichFailureCodes,
  pmap,
  withDeadline,
  smsDailyCensus,
  smsDepartmentOf,
  isStaleTerminalCallFlag,
  bellDerivedRows,
  clearDerivedPhones,
  loadBellDismissed,
  derivedPhonesFromIndex,
  groupNotifFlags,
  indexEntryFor,
  rebuildIndexFromRecords,
  loadIndexWithRebuild,
  // Dec 4, 2026 — Conversations speed (pagination).
  threadSortValue,
  compareThreadsForSort,
  encodeThreadsCursor,
  decodeThreadsCursor,
  listVersionOf,
  resolveSendFrom,
  buildNumbersPayload,
  marketOfNumber,
  marketFromArea,
  setStoreFactory(fn) {
    storeFactory = fn;
  },
  setEnrollStoreFactory(fn) {
    enrollStoreFactory = fn || null;
  },
  setCcData(mod) {
    ccDataOverride = mod || null;
  },
  setOppFeedTimeoutMs(ms) {
    oppFeedTimeoutMsOverride = typeof ms === 'number' ? ms : null;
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
  clearStatsCache() { statsMemCache = null; },
  setLinksFetch(fn) {
    linksFetchImpl = fn || null;
  },
};
