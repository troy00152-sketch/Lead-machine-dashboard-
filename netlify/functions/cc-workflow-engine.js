// netlify/functions/cc-workflow-engine.js
// Phase 3 of the standalone Command Center build: the workflow engine
// that mirrors the five HighLevel market SMS workflows exactly (see
// cc-workflows-config.js + ~/workspace/standalone-build/
// hl-workflow-steps.md).
//
// What HL does per enrollment (and what this engine mirrors):
//   market tag added -> Create Opportunity (Pipeline: Lead, Stage:
//   New Lead, value 0, status Open — implemented in enroll() below,
//   same approach as the live bot's pipeline.js: env-or-lookup stage
//   resolution, open-opportunity dedupe, HL contact resolved by phone
//   first; any failure is logged and never blocks the enrollment or
//   the send)
//   -> drip 300/day -> Wait window Mon–Sat 11:00–17:00 America/New_York
//   -> drip 1 send/minute -> "Is Active lead?" gate -> round-robin
//   assign (DISPLAY-ONLY standalone: the engine has no HL users to
//   assign to — the enrollment records the market; assignment happens
//   when the seller engages)
//   -> Random Split A–E (20% each)
//   -> per-path bad-number guard -> ONE first-text SMS
//   -> seller follow-ups Day 30/60/90/120/150/180 after that first text
//      (Troy, Dec 15, 2026; active markets only). Follow-ups share
//      the market's daily drip cap + Mon-Sat 11-5 window and the
//      1-send/minute drip. A seller who replied, booked, opted out,
//      got sealed (Amber/DND), or went bad-number gets NO follow-up.
//      Anchored at the first-text send: sellers texted before this
//      shipped are NOT retro-blasted; their cadence starts with the
//      next first text they receive.
//
// This engine models ONE first text per enrollment, exactly like HL:
//   enroll(contact)  — only when the contact carries the market's
//                      trigger tag; assigns a random path A–E; stage
//                      starts 'queued'.
//   tick(now)        — called once a minute (cc-workflow-tick.js).
//                      Per market: outside the send window -> nothing;
//                      daily cap 300 sends/market/day; at most ONE
//                      enrollment processed per market per tick (the
//                      1-per-minute drip). For the next due enrollment:
//                        dnc tag            -> 'ended-dnc'       (no send)
//                        active-lead gate   -> 'ended-inactive'  (no send)
//                        bad-number guard   -> 'ended-bad-number'(no send)
//                        already texted     -> 'ended-already-texted'
//                                              (no send — the
//                                              duplicate-send lock:
//                                              a phone that already
//                                              received an outbound
//                                              NEVER gets a second
//                                              first text)
//                        otherwise          -> render + send the
//                                              path's first text,
//                                              stage 'sent'.
//                      Sends FAIL CLOSED: if telnyx-lib throws (no API
//                      key, empty sender pool, Telnyx rejection), the
//                      enrollment stays 'queued', the error is recorded
//                      on it (lastError), and NO message is appended to
//                      the conversation store — a retry tick can send
//                      it later. Never marked sent, never dropped.
//
// Stores (Netlify Blobs):
//   'cc-enrollments'   <phoneDigits> -> enrollment record
//                      'index'       -> {updatedAt, enrollments:
//                                         {<key>: {market, stage}}}
//                      'counter-<ET date>' -> {date, markets:
//                                         {<marketId>: sendsToday}}
//   'cc-conversations' — the Phase 2 store; sends append to it exactly
//                      like cc-conversations-api's send action does
//                      (message stored 'sent' with the real Telnyx
//                      id/from — Telnyx accepted it, so it IS sent;
//                      the webhook advances sent -> delivered/failed).
//                      Dec 1, 2026 (status truth): 'queued' here made
//                      the thread show "Queued" for a text that had
//                      already gone out. 'queued' now means only
//                      "not yet sent" (the pre-send store, or a send
//                      that failed closed before Telnyx accepted it).
'use strict';

const crypto = require('crypto');

let blobs = null;
try {
  blobs = require('@netlify/blobs');
} catch (e) {
  blobs = null;
}

const lib = require('./telnyx-lib');
const freshness = require('./cc-evidence-freshness');
const staleTrio = require('./cc-stale-trio');
const libClient = require('./lib-client');
const cfg = require('./cc-workflows-config');
// Workflow definitions resolve through cc-workflows-store: builder
// edits stored in Blobs override the static seeds above, sanitized
// so the locked steps (bad-number guard, active-lead gate) always
// survive. A workflow whose effective status is 'draft' never
// enrolls and never sends. Resolution FAILS CLOSED: if the stored
// definitions cannot be read, enroll/tick throw rather than fall
// back to the seeds — a transient read failure must never resurrect
// a workflow the operator turned off.
const wfStore = require('./cc-workflows-store');
// Dec 5, 2026 (send-stall watchdog): destination-vs-suspension
// classification for send errors — see cc-send-error-classify.js.
const { classifySendError, threadBadNumberFailure } = require('./cc-send-error-classify');

const ENROLL_STORE = 'cc-enrollments';
const CONV_STORE = 'cc-conversations';
const ENROLL_INDEX_KEY = 'index';
const PATHS = ['A', 'B', 'C', 'D', 'E'];
const MAX_MESSAGES_PER_THREAD = 500;

// ---- injectable dependencies (tests) ----
const deps = {
  enrollStoreFactory: null,
  convStoreFactory: null,
  sendSms: null,
  random: null,
  hlFetch: null,
  appointmentsList: null,
};
function sendSmsImpl() {
  return deps.sendSms || lib.sendSms;
}
function randomImpl() {
  return deps.random ? deps.random() : Math.random();
}

function makeStore(name, factory, event) {
  if (factory) return factory();
  if (!blobs) throw new Error('The @netlify/blobs module is not installed.');
  try {
    if (typeof blobs.connectLambda === 'function' && event) blobs.connectLambda(event);
  } catch (e) { /* best-effort */ }
  return blobs.getStore(name);
}
function enrollStore(event) {
  return makeStore(ENROLL_STORE, deps.enrollStoreFactory, event);
}
function convStore(event) {
  return makeStore(CONV_STORE, deps.convStoreFactory, event);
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

// ---- time helpers (America/New_York default; a workflow window may
// carry its own timezone — Dec 3, 2026, Alabama is America/Chicago) ----
function etDateString(ts) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/New_York',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(ts));
}
function etParts(ts, timeZone) {
  const parts = {};
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: timeZone || 'America/New_York',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  for (const p of fmt.formatToParts(new Date(ts))) parts[p.type] = p.value;
  return {
    weekday: parts.weekday, // Mon, Tue, ...
    hour: parseInt(parts.hour, 10) % 24,
    minute: parseInt(parts.minute, 10),
  };
}
function windowOpen(window, ts) {
  // Dec 3, 2026 — Alabama: a workflow window carries its own timezone
  // (window.timezone, set in cc-workflows-config.js). Windows without
  // one stay America/New_York, exactly as before.
  const p = etParts(ts, window.timezone);
  if (!window.days.includes(p.weekday)) return false;
  const [sh, sm] = window.start.split(':').map(Number);
  const [eh, em] = window.end.split(':').map(Number);
  const mins = p.hour * 60 + p.minute;
  return mins >= sh * 60 + sm && mins < eh * 60 + em;
}
function counterKey(ts) {
  return 'counter-' + etDateString(ts);
}

// ---- enrollments ----
// ---- index-loss fallback (Nov 27, 2026; v2 same day) ----
// The batch enroll's rapid read-modify-write index updates lose entries
// when Blobs reads lag writes: the 50-lead NC batch left only its last
// enrollee (Aaron Bower) in the index while all 50 records survived —
// the Contacts list reads records, so the page showed 50 queued while
// the tick saw zero and idled for 19 straight minutes. When the index
// shows no queued enrollment for a market, scan the records directly
// and repair the index entries found.
//
// V2 LESSON (same day, 12:33–12:54 live): v1 repaired the index and
// then the send's own saveEnrollment RE-READ the index (stale) and
// clobbered the repair — sends ran exactly one per 10-minute throttle
// window (12:33, 12:44, 12:54) instead of one per minute. So the tick
// now threads ONE in-memory index through the whole invocation: the
// scan repairs into it, every save inside the tick writes from it, and
// nothing inside a tick ever re-reads the index. The counter is
// threaded the same way. A scan only reads records the index does not
// already know about (list pre-check), so in steady state it costs one
// list call and zero reads. Throttle is a 2-minute backstop; a fresh
// enrollment resets it for its market. The duplicate-send lock
// (sentAt / prior outbound thread) still guards every record the scan
// finds — a scan can never resurrect a send.
const INDEX_SCAN_MS = 2 * 60 * 1000;
// QUEUE_LOAD_CAP (Dec 1, 2026 — Carolina stall): a tick sends at most
// one enrollment and ends a few per market per minute, so it never
// needs the whole queue loaded. Loading all 786 queued records
// sequentially every minute risks the 30s scheduled-function budget
// before the loop even starts. Load the oldest window only; consumed
// records fall off and the window slides forward. Paths are assigned
// randomly at enrollment, so a sendable candidate sits within the
// first few dozen with overwhelming probability; if every loaded
// candidate is template-blocked the tick ends cheaply (see the
// template-blocked skip below) and the 5-minute stall flag names it.
const QUEUE_LOAD_CAP = 150;
const SCAN_CAP = 2000;
// VERIFY_CHUNK (Dec 5, 2026, Part 2, R2): verifyQueuedEntries does
// one sequential loadEnrollment per index entry — a full pass over a
// ~1,000-entry market risks the function budget (the same hazard the
// QUEUE_LOAD_CAP comment above warns about). Verify runs in rotating
// chunks of this size, one chunk per market per tick; a ~1,000-entry
// market repairs over ~7 ticks. The chunk cursor lives in module
// memory (verifyCursor) and wraps to 0 when a pass completes.
// Pinned with the 26s cc-workflow-tick timeout in netlify.toml.
const VERIFY_CHUNK = 150;
const verifyCursor = {};

// ---- send claim (Nov 28, 2026 — cross-tick double-send) ----
// Two ticks overlapping (a slow tick + the next cron fire, or a manual
// double-fire) can both load the same queued record, both pass the
// duplicate-send lock, and both text the seller. The pre-send re-read
// below closes the sequential case; the claim closes the simultaneous
// one: the tick stamps {token, at} on the record and re-reads to prove
// its token is the one in the store before sending. A claim is live
// for CLAIM_TTL_MS — long enough for a slow send to finish, short
// enough that a crashed tick's claim never wedges the record (the
// next tick reclaims it once stale).
const CLAIM_TTL_MS = 5 * 60 * 1000;
// Verify-retry pause (Dec 1, 2026, round 4): after stamping a claim,
// the verify re-read can return a stale pre-stamp snapshot
// (eventually-consistent Blobs). One re-read after this propagation
// pause distinguishes a stale read (our token is there — send) from
// a real rival claim (still claim-lost — no double-send).
const CLAIM_VERIFY_RETRY_MS = 300;
function isLiveClaim(claim, now) {
  if (!claim || typeof claim !== 'object') return false;
  const at = Number(claim.at);
  if (!Number.isFinite(at)) return false;
  return now - at < CLAIM_TTL_MS;
}
const lastIndexScanAt = {};
async function scanQueuedRecords(s, market, idx) {
  const known = new Set(Object.keys((idx && idx.enrollments) || (await loadEnrollIndex(s)).enrollments || {}));
  let listed = [];
  if (typeof s.list === 'function') {
    try {
      const res = await s.list();
      listed = (res && (res.blobs || res.keys)) || [];
    } catch (e) { /* no listing: nothing new to discover */ }
  }
  // Only read records the index does not already know about. In
  // steady state that is nothing (one list call, zero reads); after an
  // index loss it is exactly the orphaned records.
  const missing = [];
  for (const b of listed) {
    const k = typeof b === 'string' ? b : (b && b.key);
    if (k && k !== ENROLL_INDEX_KEY && !String(k).startsWith('prop:') && !known.has(String(k))) missing.push(String(k));
  }
  if (!missing.length) return [];
  const out = [];
  for (const k of missing.slice(0, SCAN_CAP)) {
    const r = await loadEnrollment(s, k);
    if (r && r.key === k && r.market === market && r.stage === 'queued') out.push(r);
  }
  out.sort((a, b) => (a.enrolledAt || 0) - (b.enrolledAt || 0) || (a.key < b.key ? -1 : 1));
  return out;
}
async function repairIndexEntries(s, recs, idx) {
  const target = idx || (await loadEnrollIndex(s));
  for (const r of recs) {
    // Dec 5, 2026 (Part 2, R4): persist enrolledAt on the index
    // entry — it is the load window's sort key (see loadQueuedRecs).
    target.enrollments[r.key] = { market: r.market, stage: r.stage, enrolledAt: r.enrolledAt || 0 };
    markIndexTouched(target, r.key);
  }
  target.updatedAt = Date.now();
  // No store write here: inside a tick the threaded index flushes ONCE
  // at the end of the tick (flushEnrollIndex, merge-atomic). Writing
  // the tick-start snapshot here would clobber a concurrent tick's
  // entries — the v3 cross-tick last-write-wins the flush fixes.
  // Callers outside a tick do not use this function.
}

// ---- merge-atomic writes (Nov 27, 2026, §1/§3) ----
// Whole-object read-modify-write against eventually-consistent Blobs
// loses concurrent writes: tick N+1 loads a stale index snapshot and
// writes it back, reverting N's stage updates (the §1 stall), and a
// stale record write landing after a seal wipes the seal markers (§3).
// Two guards, applied to every writer below:
//   * index: a tick threads ONE in-memory index, records every key it
//     touches (markIndexTouched), and flushes ONCE at the end by
//     re-loading the index fresh and overlaying ONLY the touched keys
//     (flushEnrollIndex). Untouched entries — including a concurrent
//     tick's — survive.
//   * records: saveEnrollment re-reads the record immediately before
//     writing and preserves any newer seal / send-audit markers
//     (preserveNewerMarkers).
const indexTouched = new WeakMap();
function markIndexTouched(idx, key) {
  if (!idx || typeof idx !== 'object' || !key) return;
  let set = indexTouched.get(idx);
  if (!set) {
    set = new Set();
    indexTouched.set(idx, set);
  }
  set.add(key);
}
async function flushEnrollIndex(s, idx) {
  const touched = indexTouched.get(idx);
  if (!touched || !touched.size) return 0;
  const fresh = await loadEnrollIndex(s);
  for (const k of touched) {
    if (idx.enrollments[k]) fresh.enrollments[k] = idx.enrollments[k];
    else delete fresh.enrollments[k]; // verification dropped a gone record
  }
  fresh.updatedAt = Date.now();
  await writeJson(s, ENROLL_INDEX_KEY, fresh);
  return touched.size;
}

// ---- index rebuild (Dec 2, 2026 — Indianapolis probe) ----
// The counts endpoint reads ONLY the enrollments index, and the index
// is a single whole object written by read-modify-write. When a batch
// enroll's repair read lags the previous batch's write (eventually-
// consistent Blobs), the repair writes back a snapshot missing the
// previous batch's keys — the keys are lost while the records survive
// (Dec 2: 90 probe rows written, 15 keys missing, counts stuck at
// 1,078 instead of 1,093; re-pasting is a no-op because enroll upserts
// by phone). The tick's record-scan only fires when a market shows
// zero queued, so a non-empty market never self-heals.
//   rebuildEnrollIndex(s, opts) is the deterministic repair: it lists
// every record key, loads ONLY the records the index does not already
// know (in steady state that is nothing), and merges those entries
// into the index. It is strictly additive — it never deletes an
// existing index entry — so counts can only go up. Writes go through
// mergeIndexEntriesVerified (stabilized read + verify-after-write),
// the same guard the enroll repair uses.
const REBUILD_VERIFY_MS = 300; // propagation pause, same as CLAIM_VERIFY_RETRY_MS
const REBUILD_MAX_ATTEMPTS = 3;
const REBUILD_DEFAULT_LIMIT = 500;
const REBUILD_MAX_KEYS = 10000;
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
function indexKeySet(idx) {
  return new Set(Object.keys((idx && idx.enrollments) || {}));
}
function indexEntriesEqual(a, b) {
  const ka = Object.keys(a || {});
  const kb = Object.keys(b || {});
  if (ka.length !== kb.length) return false;
  for (const k of ka) {
    const ea = a[k];
    const eb = b[k];
    if (!eb || ea.market !== eb.market || ea.stage !== eb.stage) return false;
  }
  return true;
}
// Stabilized index read: read, wait out the Blobs propagation window,
// re-read; if the second read shows keys the first lacked, the first
// was stale — repeat until two reads agree (or attempts run out) and
// return the latest read. Two immediate reads can agree while BOTH
// are stale, so the pause between them is the point.
async function readIndexStable(s, attempts, pauseMs) {
  let cur = await loadEnrollIndex(s);
  for (let i = 1; i < attempts; i++) {
    await sleep(pauseMs);
    const next = await loadEnrollIndex(s);
    if (indexEntriesEqual(cur.enrollments, next.enrollments)) return next;
    cur = next;
  }
  return cur;
}
// Merge `entries` ({key: {market, stage}}) into the index and prove
// the write landed: stabilize the base read, overlay only these
// entries, write, pause, re-read and confirm every entry is present
// with the right market/stage. Retries the whole cycle when the
// verify read shows entries missing (write not yet propagated, or
// the base read was stale). Returns {attempts, verified, missing}.
async function mergeIndexEntriesVerified(s, entries, opts) {
  const attempts = (opts && opts.attempts) || REBUILD_MAX_ATTEMPTS;
  const pauseMs = (opts && opts.pauseMs) || REBUILD_VERIFY_MS;
  const keys = Object.keys(entries || {});
  let missing = keys.slice();
  let used = 0;
  for (let i = 0; i < attempts; i++) {
    used = i + 1;
    const base = await readIndexStable(s, 3, pauseMs);
    for (const k of keys) base.enrollments[k] = entries[k];
    base.updatedAt = Date.now();
    await writeJson(s, ENROLL_INDEX_KEY, base);
    await sleep(pauseMs);
    const check = await loadEnrollIndex(s);
    missing = keys.filter((k) => {
      const e = check.enrollments && check.enrollments[k];
      return !e || e.market !== entries[k].market || e.stage !== entries[k].stage;
    });
    if (!missing.length) return { attempts: used, verified: true, missing: [] };
  }
  // Settle poll (Dec 2, 2026 — chunk-07 silent drop): the verify read
  // above can still lag the merge write when production Blobs
  // propagation exceeds the 300 ms pause — the repair then reports
  // verified:false for keys that DID land (proven by test D1: 15/15
  // keys present after propagation despite verified:false). Before
  // giving up, poll the index a few more times; the merge already
  // happened, this only waits for it to become visible. Failure-path
  // only, so the common case costs nothing. Bounded (settlePolls x
  // settleMs, default 4 x 500 ms = 2 s) — the enroll action runs
  // under the 26 s function limit (netlify.toml) and the UI's 30 s
  // write timeout, so this must stay small. A lag longer than the
  // poll still reports verified:false honestly — the rows are not
  // lost, they are just not yet visible, and the rebuild heals them.
  const settlePolls = (opts && opts.settlePolls != null) ? opts.settlePolls : 4;
  const settleMs = (opts && opts.settleMs != null) ? opts.settleMs : 500;
  for (let p = 0; p < settlePolls && missing.length; p++) {
    await sleep(settleMs);
    const check = await loadEnrollIndex(s);
    missing = missing.filter((k) => {
      const e = check.enrollments && check.enrollments[k];
      return !e || e.market !== entries[k].market || e.stage !== entries[k].stage;
    });
    if (!missing.length) return { attempts: used, verified: true, missing: [] };
  }
  return { attempts: used, verified: false, missing };
}
async function listAllRecordKeys(s) {
  // Every blob key in the enrollments store, following list() cursors
  // when the backend paginates. The index key itself is excluded.
  // Caps at REBUILD_MAX_KEYS as a safety valve (reports truncated).
  const keys = [];
  let cursor;
  do {
    const res = await s.list(cursor ? { cursor } : {});
    const blobs = (res && (res.blobs || res.keys)) || [];
    for (const b of blobs) {
      const k = typeof b === 'string' ? b : (b && b.key);
      if (k && k !== ENROLL_INDEX_KEY) keys.push(String(k));
      if (keys.length >= REBUILD_MAX_KEYS) return { keys, truncated: true };
    }
    cursor = res && res.cursor ? res.cursor : null;
  } while (cursor);
  return { keys, truncated: false };
}
// Rebuild the enrollments index from the records. Strictly additive:
// entries are added for records the index does not know; existing
// entries are never deleted or rewritten (records win on conflicts
// only for keys being added). opts: {dryRun?, limit?} — limit caps
// how many missing records are loaded per call (default 500);
// `remaining` says how many are left, so the caller re-invokes until
// it is 0. Returns {dryRun, added, loaded, skipped, missingFound,
// remaining, byMarket, total, truncated, verified, attempts, missing}.
async function rebuildEnrollIndex(s, opts) {
  const dryRun = !!(opts && opts.dryRun === true);
  const limit = Math.min(1000, Math.max(1, Number((opts && opts.limit) || REBUILD_DEFAULT_LIMIT) || REBUILD_DEFAULT_LIMIT));
  const before = await loadEnrollIndex(s);
  const beforeKeys = indexKeySet(before);
  const { keys, truncated } = await listAllRecordKeys(s);
  const missingKeys = keys.filter((k) => !beforeKeys.has(k));
  // Load only the missing records, 20 at a time like the list action.
  const entries = {};
  const byMarket = {};
  let loaded = 0;
  let skipped = 0;
  const toLoad = missingKeys.slice(0, limit);
  const remaining = missingKeys.length - toLoad.length;
  for (let i = 0; i < toLoad.length; i += 20) {
    const chunk = toLoad.slice(i, i + 20);
    const recs = await Promise.all(chunk.map((k) => loadEnrollment(s, k)));
    for (let j = 0; j < chunk.length; j++) {
      const r = recs[j];
      const k = chunk[j];
      if (!r || !r.key || !r.market || !r.stage) { skipped += 1; continue; }
      entries[k] = { market: r.market, stage: r.stage, enrolledAt: r.enrolledAt || 0 };
      byMarket[r.market] = (byMarket[r.market] || 0) + 1;
      loaded += 1;
    }
  }
  const addedKeys = Object.keys(entries);
  if (dryRun || !addedKeys.length) {
    return {
      dryRun, added: 0, loaded, skipped, missingFound: missingKeys.length,
      remaining, byMarket, total: beforeKeys.size, truncated, verified: true, attempts: 0, missing: [],
    };
  }
  const w = await mergeIndexEntriesVerified(s, entries, {});
  const after = await loadEnrollIndex(s);
  return {
    dryRun: false, added: addedKeys.length - w.missing.length, loaded, skipped,
    missingFound: missingKeys.length, remaining, byMarket,
    total: Object.keys(after.enrollments || {}).length, truncated,
    verified: w.verified, attempts: w.attempts, missing: w.missing,
  };
}

// A re-read copy belongs to THIS enrollment when its enrolledAt is
// the same or newer — a strictly older enrolledAt means the read
// returned the PRE-ENROLLMENT record (Blobs eventual consistency),
// whose sentAt / stage are the old record's audit, not a concurrent
// send. Missing enrolledAt on either side falls back to "same" (the
// old, conservative behavior): only records enroll() wrote carry a
// trustworthy enrolledAt, and those always have one.
function sameEnrollmentCopy(fresh, rec) {
  if (!fresh || typeof fresh !== 'object') return true;
  const f = Number(fresh.enrolledAt || 0);
  const r = Number(rec.enrolledAt || 0);
  if (!f || !r) return true;
  return f >= r;
}

// Preserve any NEWER seal / send-audit markers from a freshly re-read
// record onto the copy about to be written. Engine writers never
// intentionally unseal (unseal is cc-dnd.setChannels, which writes
// directly), so a newer seal marker on the fresh copy always wins.
function preserveNewerMarkers(rec, fresh) {
  if (!fresh || typeof fresh !== 'object') return rec;
  if (fresh.dnd === true) rec.dnd = true;
  if (lowerTags(fresh.tags).includes('dnc')) {
    if (!Array.isArray(rec.tags)) rec.tags = [];
    if (!lowerTags(rec.tags).includes('dnc')) rec.tags.push('dnc');
  }
  if (fresh.sealedAt != null && rec.sealedAt == null) rec.sealedAt = fresh.sealedAt;
  if (fresh.sealReason != null && rec.sealReason == null) rec.sealReason = fresh.sealReason;
  if (fresh.dndChannels && typeof fresh.dndChannels === 'object') {
    if (!rec.dndChannels || typeof rec.dndChannels !== 'object') rec.dndChannels = { ...fresh.dndChannels };
    else for (const ch of ['sms', 'email', 'call']) if (fresh.dndChannels[ch] === true) rec.dndChannels[ch] = true;
  }
  // Send-audit trail: a sentAt/messageId that landed after this copy
  // was loaded must survive — it is what the duplicate-send lock reads.
  // Same-enrollment ONLY (Dec 5, 2026): a pre-enrollment copy's audit
  // belongs to the OLD enrollment. Resurrecting it onto a fresh queue
  // — notably a test-tag bypass re-queue — re-arms the duplicate-send
  // lock against a send that predates this enrollment, which is how
  // the bypass failed live Dec 4 (the stale audit kept coming back
  // through this resurrection). Seals above are unaffected.
  if (sameEnrollmentCopy(fresh, rec)) {
    if (fresh.sentAt != null && rec.sentAt == null) rec.sentAt = fresh.sentAt;
    if (fresh.messageId != null && !rec.messageId) rec.messageId = fresh.messageId;
  }
  // Send claim: a NEWER rival claim (another tick stamped later) wins
  // over this copy's claim — the writer carrying the older claim must
  // see the rival's token, not overwrite it with its own. Only when
  // this copy carries a claim: a deliberate clear (send done / send
  // failed, claim set to null) must never resurrect a stale one.
  // Follow-up progress: a copy further along the 30-180 cadence
  // (higher nextStep, or done) wins, so a stale write can never
  // re-arm a follow-up that already sent or was ended by a guard.
  if (fresh.followUp && typeof fresh.followUp === 'object' && sameEnrollmentCopy(fresh, rec)) {
    const fu = rec.followUp;
    if (!fu || fresh.followUp.done === true && !fu.done ||
        Number(fresh.followUp.nextStep || 0) > Number(fu.nextStep || 0)) {
      rec.followUp = fresh.followUp;
    }
  }
  if (rec.sendClaim && fresh.sendClaim && typeof fresh.sendClaim === 'object' && fresh.sendClaim.at != null) {
    if (Number(fresh.sendClaim.at) > Number(rec.sendClaim.at || 0)) rec.sendClaim = fresh.sendClaim;
  }
  return rec;
}

// Verification pass (§1): the index can claim 'queued' for records
// that are already terminal (or gone) — the Nov 27 Carolina case: 4
// records terminal in the record store but still 'queued' in the
// index, and the tick loaded them, found none queued, and idled with
// NO scan. Unlike scanQueuedRecords (which only reads records the
// index does NOT know — its known-set exclusion must NOT apply here),
// this pass loads exactly the index-known queued entries for the
// market and corrects the threaded index in place: the record's true
// stage, or deletion when the record is gone.
async function verifyQueuedEntries(s, market, idx, opts) {
  // Dec 5, 2026 (Part 2, R2): bounded + rotating. opts.limit caps
  // how many market entries this call checks; opts.offset skips
  // that many market entries first (the rotating cursor). No opts
  // means the old full pass. Returns { checked, corrected, done } —
  // done is false when the limit stopped the pass early (more
  // entries remain past the chunk). Callers use verifyChunk below.
  const limit = opts && Number.isFinite(opts.limit) ? Math.max(0, opts.limit) : Infinity;
  const offset = opts && Number.isFinite(opts.offset) ? Math.max(0, opts.offset) : 0;
  let checked = 0;
  let corrected = 0;
  let position = 0;
  let done = true;
  for (const [k, entry] of Object.entries(idx.enrollments)) {
    if (!entry || entry.market !== market) continue;
    if (position < offset) { position += 1; continue; }
    if (checked >= limit) { done = false; break; }
    position += 1;
    checked += 1;
    const r = await loadEnrollment(s, k);
    if (!r) {
      delete idx.enrollments[k];
      corrected += 1;
      markIndexTouched(idx, k);
      continue;
    }
    if (r.stage && r.stage !== entry.stage) {
      // Dec 5, 2026 (Part 2, R4): carry enrolledAt forward — the
      // entry is the window's sort key (see loadQueuedRecs), so
      // dropping it here would un-sort the record back to oldest.
      idx.enrollments[k] = { market: r.market || entry.market, stage: r.stage, enrolledAt: r.enrolledAt || entry.enrolledAt || 0 };
      corrected += 1;
      markIndexTouched(idx, k);
    }
  }
  if (corrected) idx.updatedAt = Date.now();
  return { checked, corrected, done };
}

// One rotating verify chunk for a market (Dec 5, 2026, Part 2, R2):
// at most VERIFY_CHUNK index entries per tick, starting where the
// last chunk stopped; the cursor wraps to 0 when the pass
// completes. Returns the chunk's { checked, corrected, done }.
async function verifyChunk(s, market, idx, limit) {
  const offset = verifyCursor[market] || 0;
  const v = await verifyQueuedEntries(s, market, idx, { limit: limit || VERIFY_CHUNK, offset });
  verifyCursor[market] = v.done ? 0 : offset + v.checked;
  return v;
}

async function loadEnrollIndex(s) {
  return (await readJson(s, ENROLL_INDEX_KEY)) || { updatedAt: 0, enrollments: {} };
}
async function saveEnrollment(s, rec, idxOpt, opts) {
  // Merge-atomic record write (§3): re-read immediately before
  // writing and preserve any newer seal / send-audit markers, so a
  // stale whole-record write can never wipe a seal that landed after
  // this copy was loaded.
  try {
    const fresh = await readJson(s, rec.key);
    if (fresh) preserveNewerMarkers(rec, fresh);
    // Dec 1, 2026 (Carolina stall round 4): a landed 'sent' stage must
    // survive a stale copy's write. preserveNewerMarkers carries
    // sentAt/messageId but NOT stage, so a stale 'queued' copy saved
    // after a send reverted the record to 'queued' — the send vanished
    // from the record while the index kept 'sent', and the next tick
    // re-sent to an already-texted seller (live Dec 1: Bradshaw's
    // 12:01 send, whose stage never landed in the index). A fresh
    // 'sent' always wins over a 'queued' copy — and over an
    // 'ended-already-texted' copy, which is how a concurrent tick's
    // sentMeanwhile branch used to overwrite a landed 'sent' (live:
    // two concurrent ticks, the loser overwrote the winner's send).
    // A 'sent' stage is only real if it carries a messageId (proof a
    // send landed); without one it is a stale/doctored read and the
    // copy's stage stands. Scoped to 'sent' only: ended-* stages keep
    // enroll()'s re-queue semantics, and the deliberate re-queue
    // (retryFailedSends, clearSendAudit) is exempt. Same-enrollment
    // ONLY (Dec 5, 2026): a pre-enrollment 'sent' copy must not flip
    // a fresh queue back to 'sent' — that is the old enrollment's
    // send, not this one's (the test-tag bypass re-queue is the
    // case that proved it live Dec 4).
    if (!(opts && opts.clearSendAudit) && fresh && fresh.stage === 'sent' && fresh.messageId &&
        sameEnrollmentCopy(fresh, rec) &&
        (rec.stage === 'queued' || rec.stage === 'ended-already-texted')) {
      rec.stage = 'sent';
    }
  } catch (e) { /* best-effort: the write below still happens */ }
  if (opts && opts.clearSendAudit) {
    // Deliberate re-queue ONLY — two authorized users, both
    // discarding a stale send-audit on a fresh queue: (1) the retry
    // path (retryFailedSends: the send never arrived), and (2) the
    // test-tag bypass in enroll() (Dec 4, 2026: the test contact is
    // re-textable on purpose). The old send-audit is the thing being
    // cleared, and the re-read above just resurrected it from the
    // store copy — re-clear it here. Seals are never cleared by this
    // flag. Every other caller passes no opts, so the lock's save
    // behavior for real leads is unchanged.
    rec.sentAt = null;
    rec.messageId = null;
  }
  await writeJson(s, rec.key, rec);
  // idxOpt (the tick's in-memory index): use it instead of re-reading.
  // A re-read here can return a snapshot older than a repair written
  // moments earlier in the same tick and clobber it — that is the v1
  // stall (one send per throttle window). Callers outside the tick omit
  // it and keep the old load-each-time behavior.
  const idx = idxOpt || (await loadEnrollIndex(s));
  // Dec 5, 2026 (Part 2, R4): persist enrolledAt on the index
  // entry — it is the load window's sort key (see loadQueuedRecs).
  // A record without one keeps any enrolledAt already on the entry
  // (a re-save must never un-sort it); entries without one sort as
  // 0 — oldest — so legacy entries are attempted first.
  idx.enrollments[rec.key] = { market: rec.market, stage: rec.stage, enrolledAt: rec.enrolledAt || (idx.enrollments[rec.key] || {}).enrolledAt || 0, fuDue: followUpDueAt(rec) || 0 };
  idx.updatedAt = Date.now();
  if (idxOpt) {
    // Threaded tick index: mutate in memory only and record the touch
    // — the tick flushes once at the end (flushEnrollIndex). Writing
    // the index to the store on every save is the cross-tick
    // last-write-wins that reverted the other tick's stage updates.
    markIndexTouched(idxOpt, rec.key);
    return;
  }
  await writeJson(s, ENROLL_INDEX_KEY, idx);
}
async function loadEnrollment(s, key) {
  return readJson(s, key);
}

function firstNameOf(contact) {
  const fn = contact.firstName || contact.first_name;
  if (fn) return String(fn).trim();
  const name = String(contact.name || '').trim();
  return name ? name.split(/\s+/)[0] : '';
}
function lowerTags(tags) {
  return (Array.isArray(tags) ? tags : []).map((t) => String(t).trim().toLowerCase());
}

// ---- pricing / identity stamping helpers ----
// A pricing value counts only when it is a finite number > 0 (numeric
// strings are coerced); 0, negatives, 'abc', null, objects etc. are
// treated as absent.
function normalizePricingValue(v) {
  if (v == null || v === '' || typeof v === 'boolean' || typeof v === 'object') return null;
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
}
function normalizePricingFields(src) {
  const out = {};
  if (!src || typeof src !== 'object') return out;
  for (const k of ['arv', 'mao', 'lao']) {
    const n = normalizePricingValue(src[k]);
    if (n != null) out[k] = n;
  }
  return out;
}
// Pricing may arrive as contact.pricing {arv, mao, lao} OR as top-level
// arv/mao/lao fields (the latter is also how older enrollment records
// may carry it). The nested object wins field-by-field.
function extractPricing(obj) {
  const o = obj || {};
  const out = normalizePricingFields(o);
  const nested = normalizePricingFields(o.pricing);
  return Object.assign(out, nested);
}
function unionTags(existingTags, newTags) {
  const out = [];
  const seen = new Set();
  for (const t of [...(Array.isArray(existingTags) ? existingTags : []), ...(Array.isArray(newTags) ? newTags : [])]) {
    const tag = String(t);
    const k = tag.trim().toLowerCase();
    if (!k || seen.has(k)) continue;
    seen.add(k);
    out.push(tag);
  }
  return out;
}
function ensureTag(tags, tag) {
  if (!lowerTags(tags).includes(tag.toLowerCase())) tags.push(tag);
  return tags;
}
// A record is sealed when it carries any seal marker: the dnd flag, a
// sealedAt / sealReason stamp, or the 'dnc' tag.
function isSealedRecord(rec) {
  if (!rec) return false;
  return rec.dnd === true || rec.sealedAt != null || rec.sealReason != null || lowerTags(rec.tags).includes('dnc');
}
function listingVerifiedOf(c, lt) {
  return c.listingVerified === true || lt.includes('listing-verified') || lt.includes('priced-verified');
}
// r13-F: manual/import/stored pricing is NEVER auto-verified. A bare
// listingVerified flag or priced/listing-verified tag (imported, typed,
// or carried from a stored record) is an assertion, not evidence.
// Verification requires evidence-backed provenance: a non-manual/
// import/stored source + actor + evidence + checkedAt, stamped only
// through stampPricing's evidence path (requalification). Until then
// pricing is saved for reference with verified/stampable false and
// requalificationRequired true; actor/evidence audit fields survive.
const VERIFIED_PRICING_TAGS = ['listing-verified', 'priced-verified', 'listing verified'];
const UNTRUSTED_PRICING_SOURCES = ['manual', 'import', 'stored', 'legacy', 'unknown', 'dashboard', 'panel', 'csv', 'list-import'];
function auditStr(v, max) { const s = String(v == null ? '' : v).trim(); return s ? s.slice(0, max || 500) : null; }
function auditEvidence(v) {
  if (typeof v === 'string') return auditStr(v, 1000);
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const out = {};
  for (const k of ['ref', 'id', 'url', 'source', 'summary', 'result', 'status', 'address', 'checkedAt', 'at']) {
    const val = v[k];
    if (typeof val === 'string' && val.trim()) out[k] = val.trim().slice(0, 500);
    else if (typeof val === 'number' && Number.isFinite(val)) out[k] = val;
    else if (typeof val === 'boolean') out[k] = val;
  }
  return Object.keys(out).length ? out : null;
}
function pricingProvenanceOf(src, effectiveSource, assertedVerified) {
  const o = src && typeof src === 'object' ? src : {};
  const p = (o.pricingProvenance && typeof o.pricingProvenance === 'object' && o.pricingProvenance)
    || (o.provenance && typeof o.provenance === 'object' && o.provenance) || o;
  const claimed = auditStr(p.source || p.pricingSource || o.pricingSource, 80);
  const out = {
    source: effectiveSource || claimed || 'unknown',
    actor: auditStr(p.actor || p.pricingActor || o.pricingActor || o.actor, 200),
    evidence: auditEvidence(p.evidence != null ? p.evidence : (p.pricingEvidence != null ? p.pricingEvidence : o.pricingEvidence)),
    checkedAt: Number.isFinite(Number(p.checkedAt)) && Number(p.checkedAt) > 0 ? Number(p.checkedAt) : null,
    // r13-C: expiry derived from checkedAt (one MLS cycle), never
    // caller-claimed — a forged expiresAt cannot extend validity.
    expiresAt: freshness.expiresAtFor(p.checkedAt, freshness.GOVERNING_COMPONENT),
    recordedAt: Date.now(),
  };
  if (claimed && claimed.toLowerCase() !== String(out.source).toLowerCase()) out.claimedSource = claimed;
  const ref = auditStr(p.evidenceRef || p.ref || o.evidenceRef, 500);
  if (ref) out.evidenceRef = ref;
  if (assertedVerified || p.assertedListingVerified === true || o.assertedListingVerified === true) out.assertedListingVerified = true;
  return out;
}
// r13-C: evidence-backed only while FRESH (one publication cycle
// of the governing MLS listing component, 12h). Expired stored
// pricing revalidates to unverified + requalification-required.
function evidenceBackedProvenance(p, nowMs) {
  if (!p || typeof p !== 'object') return false;
  const source = String(p.source || '').trim().toLowerCase();
  if (!source || UNTRUSTED_PRICING_SOURCES.includes(source)) return false;
  if (!auditStr(p.actor, 200)) return false;
  if (!auditEvidence(p.evidence) && !auditStr(p.evidenceRef, 500)) return false;
  return freshness.approvalFresh(p.checkedAt, nowMs);
}
function stripVerifiedPricingTags(rec) {
  if (Array.isArray(rec.tags)) rec.tags = rec.tags.filter((t) => !VERIFIED_PRICING_TAGS.includes(String(t).trim().toLowerCase()));
}
function markPricingUnverified(rec, provenance) {
  // r15 stale-trio: unverified = blank stored trio, not hidden trio.
  // Import/manual/stored/expired/revoked numbers never persist.
  staleTrio.blankStoredTrio(rec, 'unverified');
  rec.pricingProvenance = provenance;
  rec.pricingVerified = false;
  rec.listingVerified = false;
  rec.pricingStampable = false;
  rec.stampable = false;
  rec.pricingRequalificationRequired = true;
  rec.requalificationRequired = true;
  stripVerifiedPricingTags(rec);
  return rec;
}
// Stored record keeps verification ONLY with evidence-backed provenance;
// pricing/flags/tags alone downgrade to requalification-required.
function revalidateStoredPricing(rec) {
  if (!Object.keys(extractPricing(rec)).length) return rec;
  if (rec.listingVerified === true && rec.pricingVerified === true
      && !staleTrio.approvalRevoked(rec) && !staleTrio.verdictBlocks(rec)
      && evidenceBackedProvenance(rec.pricingProvenance)) {
    rec.pricingStampable = true; rec.stampable = true;
    rec.pricingRequalificationRequired = false; rec.requalificationRequired = false;
    return rec;
  }
  const prior = pricingProvenanceOf(rec, 'stored', listingVerifiedOf(rec, lowerTags(rec.tags)));
  if (rec.pricingProvenance && typeof rec.pricingProvenance === 'object') prior.priorProvenance = rec.pricingProvenance;
  return markPricingUnverified(rec, prior);
}

// Contact facts the Contacts page renders (Nov 28, 2026): the enroll
// record is the Contacts-table source (cc-enroll-api.js normalizeContact
// reads rec.email / rec.state / rec.postalCode), but enroll() never
// stored them — the Email column read "—" throughout. Caps match the
// `update` action's editable map in cc-enroll-api.js. postalCode accepts
// the `zip` alias, as the CSV/enroll payloads use both.
function contactFactsOf(c) {
  const out = {};
  const email = c && c.email != null ? String(c.email).trim().slice(0, 200) : '';
  if (email) out.email = email;
  /* City/state/zip server-side fill: imports often carry the full
     address in address1 with blank city/state fields — the record
     (Contacts page, comps subject, contracts) then showed blank
     city/state. Parse only what explicit fields lack; explicit
     fields always win, nothing invented beyond the address text. */
  const addr = String((c && (c.address1 || c.address)) || '');
  const parts = addr.split(',').map((x) => x.trim()).filter(Boolean);
  const tail = parts.slice(1).join(' ');
  const stZip = tail.match(/\b([A-Z]{2})\b\s*(\d{5})?/);
  const city = c && c.city != null ? String(c.city).trim().slice(0, 100) : '';
  if (city) out.city = city;
  else if (parts.length >= 2 && parts[1] && !/^[A-Z]{2}(\s+\d{5})?$/.test(parts[1])) out.city = parts[1].slice(0, 100);
  const state = c && c.state != null ? String(c.state).trim().slice(0, 40) : '';
  if (state) out.state = state;
  else if (stZip) out.state = stZip[1];
  const zipRaw = c ? (c.postalCode != null ? c.postalCode : c.zip) : null;
  const zip = zipRaw != null ? String(zipRaw).trim().slice(0, 20) : '';
  if (zip) out.postalCode = zip;
  else if (stZip && stZip[2]) out.postalCode = stZip[2];
  return out;
}

// PROPERTY DEDUPE (Dec 19, 2026): one contact per house. Cheryl
// McLanahan (5534 Gable Ln) and George/Dorothy Kinard (3522 Plum St)
// each got first texts on two numbers — phone dedupe cannot see
// that. Normalized address+zip claim in enrollments store; enroll
// claims/ends, tick re-checks before send (pre-fix queued dupes).
const STREET_SUFFIX={street:'st',st:'st',avenue:'ave',ave:'ave',road:'rd',rd:'rd',lane:'ln',ln:'ln',drive:'dr',dr:'dr',court:'ct',ct:'ct',place:'pl',pl:'pl',boulevard:'blvd',blvd:'blvd',circle:'cir',cir:'cir',trail:'trl',trl:'trl',parkway:'pkwy',pkwy:'pkwy',north:'n',south:'s',east:'e',west:'w'};
function propertyKeyOf(rec){
 const addr=String((rec&&(rec.address1||rec.address))||'').toLowerCase().replace(/[^a-z0-9 ]+/g,' ').split(/\s+/).filter(Boolean).map(w=>STREET_SUFFIX[w]||w).join(' ');
 const zip=String((rec&&(rec.postalCode||rec.zip))||'').replace(/\D/g,'').slice(0,5);
 if(!addr||!/^\d/.test(addr)||zip.length!==5)return null;
 return 'prop:'+addr+'|'+zip;
}
async function propertyClaimCheck(s,rec){
 const pk=propertyKeyOf(rec); if(!pk)return {ok:true};
 const claim=await readJson(s,pk);
 if(!claim||claim.key===rec.key){await writeJson(s,pk,{key:rec.key,at:Date.now()});return {ok:true};}
 const other=await loadEnrollment(s,claim.key);
 const otherLive=other&&(other.sentAt!=null||other.stage==='queued'||other.stage==='sent');
 if(!otherLive){await writeJson(s,pk,{key:rec.key,at:Date.now()});return {ok:true};}
 return {ok:false,duplicateOf:claim.key};
}

// enroll(contact, event?) -> {ok:true, enrollment} | {ok:false, reason}
// contact: {phone, name, firstName?, address1, city, state?, postalCode?/zip?, email?, market?, tags: []}
async function enroll(contact, event) {
  const c = contact || {};
  let key;
  let phone;
  try {
    key = lib.phoneKey(c.phone);
    phone = lib.toE164(c.phone);
  } catch (e) {
    return { ok: false, reason: 'invalid phone: ' + String(c.phone || '') };
  }
  const tags = Array.isArray(c.tags) ? c.tags.map((t) => String(t)) : [];
  const lt = lowerTags(tags);

  // Market: explicit market id wins; otherwise resolve from the tags.
  // Resolution runs over the EFFECTIVE definitions (stored builder
  // overrides win over the static seeds).
  const eff = await wfStore.loadEffective(event);
  let workflow = null;
  if (c.market) workflow = eff.map[String(c.market).toLowerCase()] || null;
  if (!workflow) {
    for (const t of tags) {
      workflow = wfStore.workflowByTagFrom(eff.map, t);
      if (workflow) break;
    }
  }
  if (!workflow) return { ok: false, reason: 'no market workflow matched (no market, no trigger tag)' };

  // Draft safety: a draft workflow never enrolls (HL fires nothing
  // for a draft workflow either).
  if (workflow.status !== 'published') {
    return { ok: false, reason: 'workflow "' + workflow.id + '" is a draft (not published)' };
  }

  // Inactive-market gate (Dec 18, 2026 audit): Florida/KC/Cleveland
  // display INACTIVE (not in cfg.ACTIVE_MARKETS) but their seeds
  // resolve 'published', so enroll+tick used to run them anyway —
  // Florida showed Sent 5 under an INACTIVE pill. Inactive means
  // inactive: no enrollment, no campaign text, whatever the stored
  // status says. Existing queued records stay queued (tick skips the
  // market), exactly like an unpublish.
  if (cfg.isInactiveMarket(workflow)) {
    return { ok: false, reason: 'workflow "' + workflow.id + '" is inactive (market not active) — not enrolled, nothing sent' };
  }

  // Trigger: the contact must carry the market's trigger tag (HL fires
  // on "Contact Tag Added" for exactly this tag).
  if (!lt.includes(workflow.tag.toLowerCase())) {
    return { ok: false, reason: 'missing trigger tag "' + workflow.tag + '"' };
  }

  // Pricing + identity stamping inputs (see helpers above).
  const newPricing = extractPricing(c);
  const listingVerifiedAsserted = listingVerifiedOf(c, lt);
  // Imported verified tags are assertions: never carry them (downstream
  // readers treat the tag itself as verified).
  const importTags = tags.filter((t) => !VERIFIED_PRICING_TAGS.includes(String(t).trim().toLowerCase()));
  const dndInput = c.dnd === true || lt.includes('dnc');

  const s = enrollStore(event);
  // Load any existing record BEFORE writing: a re-enrollment must
  // never resurrect a sealed contact, and a live (non-terminal)
  // enrollment is updated in place rather than replaced.
  const existing = await loadEnrollment(s, key);
  let terminalExisting = null;
  let terminalSealed = false;

  // TEST-TAG BYPASS, union (Dec 5, 2026): the bypass keys off the
  // test tag, but the Dec 4 live failure showed the incoming
  // enrollment payload does not always carry it — the workflow test
  // row re-enrolled Troy's number without 'test' in its tags, so
  // every incoming-only check below missed and the row ended
  // 'ended-already-texted' at enroll time. A row is a test row when
  // EITHER the incoming contact OR the record already on file
  // carries 'test'. (A real seller's record never carries 'test' —
  // only Troy's test contact does.)
  const existingTest = !!(existing && lowerTags(existing.tags).includes('test'));
  const isTest = lt.includes('test') || existingTest;

  if (existing) {
    const existingStage = String(existing.stage || '');
    // TEST-TAG BYPASS, repeat-test (Dec 4, 2026; union Dec 5, 2026):
    // a 'sent' record is normally non-terminal, so a re-enroll
    // merges in place and never re-queues — a repeat test after a
    // successful first send would silently never send. For
    // test-tagged records only, 'sent' counts as terminal so the
    // re-enroll falls through to a fresh queued enrollment (send
    // history is NOT carried forward — see the bypass below).
    // Non-test 'sent' records still merge in place, exactly as
    // before: one phone, one first text.
    const isTerminal = existingStage.startsWith('ended-') || existingStage === 'done' || (existingStage === 'sent' && isTest);
    const sealed = isSealedRecord(existing);

    if (!isTerminal) {
      // Update in place: union tags, merge pricing (new fields win,
      // absent fields keep existing), keep stage/path/enrolledAt and
      // every other existing field (sentAt, messageId, seal stamps…).
      const merged = { ...existing };
      merged.tags = unionTags(existing.tags, importTags);
      const mergedPricing = { ...extractPricing(existing), ...newPricing };
      if (Object.keys(mergedPricing).length) merged.pricing = mergedPricing;
      else delete merged.pricing;
      // Contact facts (Nov 28, 2026): incoming non-blank email/state/zip
      // win, matching the pricing merge; absent fields keep existing.
      const mergedFacts = contactFactsOf(c);
      for (const k of ['email', 'city', 'state', 'postalCode']) if (mergedFacts[k] != null) merged[k] = mergedFacts[k];
      // New imported pricing (or a verified assertion riding it) voids
      // any prior verification; no new pricing revalidates stored
      // evidence instead of trusting stored flags/tags.
      if (Object.keys(newPricing).length || listingVerifiedAsserted) {
        markPricingUnverified(merged, pricingProvenanceOf(c, 'import', listingVerifiedAsserted));
      } else revalidateStoredPricing(merged);
      if (c.phoneType != null && c.phoneType !== '') merged.phoneType = c.phoneType;
      if (c.legalDescription != null && String(c.legalDescription).trim() !== '') merged.legalDescription = String(c.legalDescription);
      if (dndInput) merged.dnd = true;
      if (sealed) {
        // Seal persistence: dnd + seal stamps + the 'dnc' tag all
        // survive. tick() checks the 'dnc' tag first and ends such a
        // record 'ended-dnc' before any send.
        merged.dnd = true;
        if (existing.sealedAt != null) merged.sealedAt = existing.sealedAt;
        if (existing.sealReason != null) merged.sealReason = existing.sealReason;
        ensureTag(merged.tags, 'dnc');
      }
      merged.updatedAt = Date.now();
      await saveEnrollment(s, merged);
      lastIndexScanAt[workflow.id] = 0; // fresh enrollment: let the next tick scan if the index comes up empty
      return { ok: true, enrollment: merged, merged: true };
    }

    // Terminal existing record: fall through to a fresh enrollment,
    // EXCEPT the seal preservation and (when the new contact carries
    // no pricing at all) pricing preservation applied below.
    terminalExisting = existing;
    terminalSealed = sealed;
  }

  const path = PATHS[Math.min(PATHS.length - 1, Math.floor(randomImpl() * PATHS.length))];
  const rec = {
    key,
    phone,
    name: String(c.name || ''),
    firstName: firstNameOf(c),
    address1: String(c.address1 || c.address || ''),
    city: String(c.city || ''),
    market: workflow.id,
    tags: importTags,
    path,
    stage: 'queued',
    enrolledAt: Date.now(),
    sentAt: null,
    messageId: null,
    lastError: null,
    lastAttemptAt: null,
  };
  if (Object.keys(newPricing).length) rec.pricing = newPricing;
  if (Object.keys(newPricing).length || listingVerifiedAsserted) {
    markPricingUnverified(rec, pricingProvenanceOf(c, 'import', listingVerifiedAsserted));
  }
  // Contact facts (Nov 28, 2026): persist email/state/zip on the fresh
  // record — the Contacts page reads them from here.
  const freshFacts = contactFactsOf(c);
  if (freshFacts.city) rec.city = freshFacts.city;
  if (freshFacts.email) rec.email = freshFacts.email;
  if (freshFacts.state) rec.state = freshFacts.state;
  if (freshFacts.postalCode) rec.postalCode = freshFacts.postalCode;
  if (c.phoneType != null && c.phoneType !== '') rec.phoneType = c.phoneType;
  // Legal description (Nov 27): cc-enroll-api.js carries it on the
  // contact record and the drawer edits it — the fresh enrollment
  // record must carry it through too, or a fresh enroll drops it.
  if (c.legalDescription != null && String(c.legalDescription).trim() !== '') rec.legalDescription = String(c.legalDescription);
  if (dndInput) rec.dnd = true;
  // Carry the test tag forward (Dec 5, 2026): the fresh record is
  // built from the incoming tags only, so a re-enroll whose payload
  // omits 'test' would drop the tag the tick's bypass reads — the row
  // would end 'ended-already-texted' at the tick even though enroll()
  // bypassed it. A test row stays a test row.
  if (isTest) ensureTag(rec.tags, 'test');
  if (terminalExisting) {
    if (!Object.keys(newPricing).length) {
      const keptPricing = extractPricing(terminalExisting);
      if (Object.keys(keptPricing).length) {
        rec.pricing = keptPricing;
        // Stored pricing carried into a fresh enrollment must
        // requalify — prior actor/evidence audit is preserved, the
        // verified/stampable state is not.
        const prior = pricingProvenanceOf(terminalExisting, 'stored',
          listingVerifiedOf(terminalExisting, lowerTags(terminalExisting.tags)));
        if (terminalExisting.pricingProvenance) prior.priorProvenance = terminalExisting.pricingProvenance;
        markPricingUnverified(rec, prior);
      }
    }
    if (rec.legalDescription == null && terminalExisting.legalDescription != null && String(terminalExisting.legalDescription).trim() !== '') {
      rec.legalDescription = String(terminalExisting.legalDescription);
    }
    // Contact facts (Nov 28, 2026): carry forward the terminal record's
    // email/state/zip when the new contact carries none — same
    // preservation rule as pricing/legalDescription above.
    const keptFacts = contactFactsOf(terminalExisting);
    for (const k of ['email', 'city', 'state', 'postalCode']) {
      if (rec[k] == null && keptFacts[k] != null) rec[k] = keptFacts[k];
    }
    if (terminalSealed) {
      rec.dnd = true;
      if (terminalExisting.sealedAt != null) rec.sealedAt = terminalExisting.sealedAt;
      if (terminalExisting.sealReason != null) rec.sealReason = terminalExisting.sealReason;
      ensureTag(rec.tags, 'dnc');
    }
    // TEST-TAG BYPASS (Dec 4, 2026; union Dec 5, 2026): a record
    // carrying the 'test' tag (Troy's own test contact,
    // +12035657810, 'alabama sms;test; lead - sms') is re-textable
    // on purpose — the Alabama test text must go out even though
    // this phone already received a delivered first text (Dec 3
    // ~11:53 AM day-30 revival test). The bypass is scoped STRICTLY
    // to test-tagged records: every non-test record still carries
    // its send history forward and lands 'ended-already-texted'
    // exactly as before. No real lead is ever affected — the tag is
    // the gate, and only Troy's test contact carries it. The gate
    // reads isTest (incoming tags UNION the record on file) — the
    // Dec 4 failure was a re-enroll whose payload omitted 'test'.
    if (terminalExisting.sentAt != null && !isTest) {
      // DUPLICATE-SEND LOCK (Troy, 2026-11-21): this phone already
      // received a first text from this system once. The send
      // history carries forward and the fresh record lands
      // terminal — a re-enrollment from a later list can never
      // queue a second first text. (In HighLevel on 2026-11-21,
      // sellers first texted weeks earlier got a fresh first text
      // again off a new campaign list — Randall Smith, Ernest
      // Govan. This lock is why that cannot happen here.)
      rec.sentAt = terminalExisting.sentAt;
      rec.messageId = terminalExisting.messageId || null;
      rec.stage = 'ended-already-texted';
    }
  }
  // TEST-TAG BYPASS, save side (Dec 4, 2026; union Dec 5, 2026):
  // saveEnrollment's merge-atomic re-read resurrects the old
  // record's sentAt / messageId onto a fresh copy
  // (preserveNewerMarkers) — without clearSendAudit the bypass above
  // is a no-op: the tick's pre-send re-check would end the record
  // 'ended-already-texted' on the resurrected sentAt. The flag clears
  // ONLY the send audit; seals are never cleared by it. Non-test
  // records pass no opts, so their save is byte-for-byte the old
  // behavior. The flag reads isTest (incoming tags UNION the record
  // on file), matching the bypass above.
  if (rec.stage === 'queued' && !isTest && !rec.dnd) {
    const pc = await propertyClaimCheck(s, rec);
    if (!pc.ok) { rec.stage = 'ended-duplicate-property'; rec.duplicateOf = pc.duplicateOf; }
  }
  await saveEnrollment(s, rec, undefined, isTest ? { clearSendAudit: true } : undefined);
  lastIndexScanAt[workflow.id] = 0; // fresh enrollment: let the next tick scan if the index comes up empty
  // "Create opportunity" step (Nov 27, P1-4): the HL workflow creates
  // a Lead-pipeline / New Lead opportunity per enrollment. Same
  // approach as the live bot's pipeline.js (env-or-lookup stage
  // resolution, open-opportunity dedupe) — but GUARDED: HL token
  // required, the HL contact must resolve by phone first (exactly one
  // match or skip — a contact is never created here), and ANY failure
  // is logged and the enrollment stands. Only for fresh queued
  // enrollments; an already-texted re-enrollment gets no opportunity.
  if (rec.stage === 'queued' && !rec.dnd) {
    try {
      const opp = await createLeadOpportunity(rec, workflow);
      if (opp && opp.opportunityId) {
        rec.hlOpportunityId = opp.opportunityId;
        // Same clearSendAudit as the first save (Dec 5, 2026): this
        // re-save re-reads the store first, and a stale pre-enrollment
        // copy would otherwise resurrect the old send audit onto the
        // bypassed record. Non-test records pass no opts, unchanged.
        await saveEnrollment(s, rec, undefined, isTest ? { clearSendAudit: true } : undefined);
      }
    } catch (e) {
      console.error('[cc-workflow-engine] Lead opportunity skipped for', rec.key, String((e && e.message) || e).slice(0, 150));
    }
  }
  return { ok: true, enrollment: rec };
}

// ---- HighLevel "Create opportunity" (Lead / New Lead) ----
// Per-endpoint HL versions (AGENTS.md): Opportunities + Contacts ride
// 2021-07-28; the search GET takes snake_case location_id /
// contact_id / pipeline_id (the raw DTO forbids camelCase there),
// while the POST body is camelCase — both exactly as the live bot's
// hl.js does it (searchOpportunities / createOpportunity).
const HL_API_BASE = 'https://services.leadconnectorhq.com';
const HL_VERSION_OPPORTUNITIES = '2021-07-28';
const HL_VERSION_CONTACTS = '2021-07-28';
const HL_TIMEOUT_MS = 20000;
// Troy's own test contact — bookings from these never create
// opportunities (same skip as the live bot's pipeline.js).
const TEST_CONTACT_PHONES = new Set(['12035657810']); // Troy's own cell

function hlOppConfig() {
  const token = String(process.env.HL_API_TOKEN || '').trim();
  if (!token) return null;
  return {
    token,
    locationId: String(process.env.HL_LOCATION_ID || '').trim() || libClient.defaultLocationId(),
  };
}

async function hlFetchReal(cfgHl, path, opts) {
  const o = opts || {};
  const method = o.method || 'GET';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), HL_TIMEOUT_MS);
  try {
    const res = await fetch(HL_API_BASE + path, {
      method,
      signal: controller.signal,
      headers: {
        'Authorization': 'Bearer ' + cfgHl.token,
        'Version': o.version || HL_VERSION_OPPORTUNITIES,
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
function hlFetch(cfgHl, path, opts) {
  return (deps.hlFetch || hlFetchReal)(cfgHl, path, opts);
}

// In-memory pipeline cache per location (same as the live bot —
// Netlify functions are short-lived, so this mostly saves repeat
// lookups inside warm invocations).
const pipelineCache = new Map();

// Resolve the Lead pipeline id + its New Lead stage id. Env override
// wins (HL_LEAD_PIPELINE_ID / HL_LEAD_NEW_LEAD_STAGE_ID, no API call);
// otherwise one live lookup per location, cached. Throws when the
// pipeline or stage cannot be found — the caller treats that as "no
// opportunity", never as an enrollment failure.
async function resolveLeadPipelineNewLead(cfgHl) {
  const envPipe = String(process.env.HL_LEAD_PIPELINE_ID || '').trim();
  const envStage = String(process.env.HL_LEAD_NEW_LEAD_STAGE_ID || '').trim();
  if (envPipe && envStage) return { pipelineId: envPipe, stageId: envStage, source: 'env' };
  const cached = pipelineCache.get(cfgHl.locationId);
  if (cached) return { pipelineId: cached.pipelineId, stageId: cached.stageId, source: 'cache' };
  const data = await hlFetch(cfgHl, `/opportunities/pipelines?locationId=${encodeURIComponent(cfgHl.locationId)}`, { version: HL_VERSION_OPPORTUNITIES });
  const pipes = (data && data.pipelines) || [];
  const pipe = pipes.find((p) => String(p.name || '').toLowerCase() === 'lead');
  if (!pipe) throw new Error('Lead pipeline not found among location pipelines');
  const stage = (pipe.stages || []).find((s) => String(s.name || '').toLowerCase() === 'new lead');
  if (!stage) throw new Error('New Lead stage not found in the Lead pipeline');
  const resolved = { pipelineId: pipe.id, stageId: stage.id };
  pipelineCache.set(cfgHl.locationId, resolved);
  return { pipelineId: resolved.pipelineId, stageId: resolved.stageId, source: 'lookup' };
}

// Resolve the HL contact id for a phone via /contacts/lookup — a
// lookup returns a single contact (or 404), so a hit IS exactly one
// match. Returns null on miss: the caller SKIPS (never creates a
// contact here — an SMS-list enrollment must not mint HL contacts).
async function resolveHlContactIdByPhone(phoneE164, cfgHl) {
  const data = await hlFetch(cfgHl, `/contacts/lookup?phone=${encodeURIComponent(phoneE164)}&locationId=${encodeURIComponent(cfgHl.locationId)}`, { version: HL_VERSION_CONTACTS }).catch(() => null);
  if (!data) return null;
  const hit = data.contact || data;
  const id = hit && (hit.id || (Array.isArray(hit.contacts) && hit.contacts[0] && hit.contacts[0].id));
  return id ? String(id) : null;
}

// Create (or find) the Lead / New Lead opportunity for a fresh
// enrollment. Returns {opportunityId} on create-or-dedupe, or
// {skipped: reason} when there is nothing to do. THROWS on HL
// failure — the caller catches and keeps the enrollment.
async function createLeadOpportunity(rec, workflow) {
  const cfgHl = hlOppConfig();
  if (!cfgHl) return { skipped: 'no-hl-token' };
  const digits = String(rec.key || '').replace(/\D/g, '');
  if (TEST_CONTACT_PHONES.has(digits) || /troy final test/i.test(String(rec.name || ''))) return { skipped: 'test-contact' };
  const contactId = await resolveHlContactIdByPhone(rec.phone, cfgHl);
  if (!contactId) return { skipped: 'no-hl-contact' };
  const { pipelineId, stageId } = await resolveLeadPipelineNewLead(cfgHl);
  const found = await hlFetch(cfgHl, `/opportunities/search?location_id=${encodeURIComponent(cfgHl.locationId)}&contact_id=${encodeURIComponent(contactId)}&pipeline_id=${encodeURIComponent(pipelineId)}`, { version: HL_VERSION_OPPORTUNITIES });
  const opps = (found && found.opportunities) || [];
  const open = opps.find((o) => String(o.status || '').toLowerCase() === 'open' && String(o.pipelineId || o.pipeline_id || '') === String(pipelineId));
  if (open) return { existing: true, opportunityId: String(open.id) };
  const who = rec.firstName || rec.name || rec.address1 || 'Seller';
  const created = await hlFetch(cfgHl, '/opportunities/', {
    method: 'POST',
    version: HL_VERSION_OPPORTUNITIES,
    body: {
      locationId: cfgHl.locationId,
      pipelineId,
      pipelineStageId: stageId,
      contactId,
      name: who + ' — ' + (workflow.name || workflow.id) + ' lead',
      status: 'open',
    },
  });
  const c = created || {};
  const id = c.id || (c.opportunity && c.opportunity.id);
  if (!id) throw new Error('HL opportunity create returned no id');
  return { created: true, opportunityId: String(id) };
}

// Word-safe preview (Dec 1, 2026 — Conversations parity): the
// thread-list preview is user-facing text, so a hard slice(0, 120)
// that cuts a word in half ("Anal") is a visible defect. Same rule as
// cc-conversations-api.js / telnyx-webhook.js — duplicated, not
// imported, like the ET helpers.
function previewText(text, max) {
  const s = String(text == null ? '' : text).trim().replace(/\s+/g, ' ');
  if (!s || s.length <= max) return s;
  const cut = s.slice(0, max);
  const lastSpace = cut.lastIndexOf(' ');
  const head = lastSpace > max / 2 ? cut.slice(0, lastSpace) : cut;
  return head + '…';
}

// Word-safe preview (Dec 1, 2026 — Conversations parity): the
// thread-list preview is user-facing text, so a hard slice(0, 120)
// that cuts a word in half ("Anal") is a visible defect. Same rule as
// cc-conversations-api.js / telnyx-webhook.js — duplicated, not
// imported, like the ET helpers.
function convPreviewText(text, max) {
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
// Engine first texts carry no kind and never count, so an
// automated drip never poses as a manual message. Same helper
// shape as cc-conversations-api.js — duplicated, not imported,
// like previewText. 0 when none.
function lastManualAtOf(messages) {
  let at = 0;
  for (const m of messages || []) {
    if (m && m.dir === 'out' && m.kind === 'manual' && typeof m.at === 'number' && m.at > at) at = m.at;
  }
  return at;
}

// ---- conversation store append (mirrors cc-conversations-api send) ----
async function appendOutbound(cs, key, phoneE164, market, msg) {
  const thread = (await readJson(cs, key)) || {
    phone: phoneE164, key, name: '', market: '', unread: 0, updatedAt: 0, messages: [],
  };
  if (!Array.isArray(thread.messages)) thread.messages = [];
  thread.phone = phoneE164;
  if (market && !thread.market) thread.market = market;
  // The Conversations screen shows "Texting from" this number.
  if (msg && msg.from) thread.ourNumber = msg.from;
  thread.messages.push(msg);
  // Dec 1, 2026 (status truth): a delivery receipt can land before
  // this append (Telnyx is fast, the Blobs write is not) — the
  // webhook stashes it as a pending receipt instead of dropping it.
  // Apply it now so the stored message never shows a stale status;
  // the reconcile sweep is the backstop if this read fails.
  try {
    const pending = await lib.takePendingReceipt(cs, msg.id);
    if (pending) lib.applyReceiptStatus(msg, pending);
  } catch (e) { /* fail-soft: reconcile applies it next tick */ }
  if (thread.messages.length > MAX_MESSAGES_PER_THREAD) {
    thread.messages = thread.messages.slice(-MAX_MESSAGES_PER_THREAD);
  }
  thread.updatedAt = Date.now();
  // Merge-atomic (§3): re-read immediately before writing and union
  // messages by id — a concurrent tick / webhook append landing
  // between this call's load and its write must not be wiped.
  try {
    const fresh = await readJson(cs, key);
    if (fresh && Array.isArray(fresh.messages)) {
      const byId = new Map();
      for (const m of fresh.messages) if (m && m.id) byId.set(m.id, m);
      for (const m of thread.messages) if (m && m.id) byId.set(m.id, m);
      const merged = [...byId.values()];
      merged.sort((a, b) => (a.at || 0) - (b.at || 0));
      thread.messages = merged.slice(-MAX_MESSAGES_PER_THREAD);
      if (fresh.dnd === true) thread.dnd = true;
      thread.unread = Math.max(fresh.unread || 0, thread.unread || 0);
      thread.updatedAt = Math.max(fresh.updatedAt || 0, thread.updatedAt || 0);
    }
  } catch (e) { /* best-effort: the write below still happens */ }
  await writeJson(cs, key, thread);
  const idx = (await readJson(cs, 'index')) || { updatedAt: 0, threads: {} };
  const last = thread.messages[thread.messages.length - 1] || null;
  idx.threads[key] = {
    phone: thread.phone,
    name: thread.name || '',
    market: thread.market || '',
    preview: last ? previewText(last.body, 120) : '',
    lastAt: last ? last.at : thread.updatedAt || 0,
    lastDir: last ? last.dir : null,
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

// ---- daily counter ----
// Merge-atomic bump (§4): the counter is ALWAYS re-loaded fresh,
// incremented, and written — never threaded through a tick's stale
// in-memory copy. The old threaded write lost a concurrent tick's
// bump when it wrote its stale snapshot back.
async function loadCounter(s, ts) {
  const key = counterKey(ts);
  return (await readJson(s, key)) || { date: etDateString(ts), markets: {} };
}
async function bumpCounter(s, ts, market) {
  const c = await loadCounter(s, ts);
  c.markets[market] = (c.markets[market] || 0) + 1;
  await writeJson(s, counterKey(ts), c);
  return c.markets[market];
}

// Load the queued records for a set of index keys, oldest first.
// Records whose stage moved on since the index was read (a concurrent
// tick already sent/ended them) are not queued and are skipped.
//
// Dec 1, 2026 (Carolina stall round 4): a skipped record is a
// PHANTOM — terminal in the record store ('sent'/ended-*) but still
// 'queued' in the index, the killed-tick aftermath (the send's record
// write landed, its index flush never did). Phantoms used to be
// skipped silently, so a window clogged with them left the tick with
// almost no genuinely-queued candidates — it idled on a claim-held
// head while hundreds of queued index entries were already sent
// (live Dec 1: 12:13–12:17, claim-held on Hignite every minute, zero
// sends). When the tick's threaded index is passed (idxOpt), correct
// each phantom in it (true stage, or deletion when the record is
// gone) and mark it touched, so the end-of-tick flush repairs the
// stored index. Every tick repairs up to QUEUE_LOAD_CAP phantoms, so
// the index converges onto the record store within a few ticks and
// the load window slides forward onto genuinely-queued records.
// verifyQueuedEntries already does this repair, but ONLY when the
// loaded list is empty and throttled to 2 minutes — far too late
// when the list is non-empty but phantom-clogged. Returns
// { recs, repaired }.
async function loadQueuedRecs(s, keys, idxOpt) {
  const recs = [];
  let repaired = 0;
  // Dec 5, 2026 (Part 2, R4): the slice below used to take the
  // FIRST 150 keys in index-insertion order and only then sort by
  // enrolledAt — a record past the first 150 insertion-order keys
  // could never load, no matter how old it was. Sort the keys by
  // the enrolledAt persisted on the index entry FIRST (entries
  // without one sort as 0 — oldest — so legacy entries are
  // attempted first), so the window is genuinely the oldest 150
  // and slides forward as records are consumed or ended.
  const ordered = idxOpt && idxOpt.enrollments
    ? keys.slice().sort((a, b) => (((idxOpt.enrollments[a] || {}).enrolledAt) || 0) - (((idxOpt.enrollments[b] || {}).enrolledAt) || 0) || (a < b ? -1 : 1))
    : keys;
  for (const k of ordered.slice(0, QUEUE_LOAD_CAP)) {
    const r = await loadEnrollment(s, k);
    if (!r || r.stage !== 'queued') {
      if (idxOpt && idxOpt.enrollments && idxOpt.enrollments[k] && idxOpt.enrollments[k].stage === 'queued') {
        if (!r) delete idxOpt.enrollments[k];
        else idxOpt.enrollments[k] = { market: r.market || idxOpt.enrollments[k].market, stage: r.stage, enrolledAt: r.enrolledAt || idxOpt.enrollments[k].enrolledAt || 0 };
        markIndexTouched(idxOpt, k);
        repaired += 1;
      }
      continue;
    }
    recs.push(r);
  }
  recs.sort((a, b) => (a.enrolledAt || 0) - (b.enrolledAt || 0) || (a.key < b.key ? -1 : 1));
  return { recs, repaired };
}

// Count one provider fault against a record (Dec 5, 2026, Part 2,
// R1): a Telnyx throw AND a 200 with no message id share this one
// shape — count the fault, end the record at 3 (reason visible),
// bound the tick at 3 provider skips. The no-id branch used to
// break without counting, so a head that repeatedly got 200-no-id
// wedged the market every tick forever. Both call sites go through
// here so the two paths cannot drift apart again. A suspension can
// never reach this helper (the catch checks it first) — the guard
// below is defense-in-depth. Returns true when the tick must stop
// (3 provider skips this tick).
async function countProviderFault(s, rec, idx, ts, res) {
  rec.errorCount = (rec.errorCount || 0) + 1;
  rec.lastAttemptAt = ts;
  if (rec.errorCount >= 3 && rec.stage === 'queued'
      && classifySendError(rec.lastError) !== 'suspension') {
    rec.stage = 'ended-error';
    rec.lastError = 'send-error: ' + rec.lastError;
  }
  await saveEnrollment(s, rec, idx);
  res.providerSkips = (res.providerSkips || 0) + 1;
  return res.providerSkips >= 3;
}

// ---- seller follow-ups: Day 30/60/90/120/150/180 (Troy, Dec 15, 2026) ----
const DAY_MS = 24 * 60 * 60 * 1000;
function followUpDueAt(rec) {
  const fu = rec && rec.followUp;
  if (!fu || fu.done || !fu.anchorAt || !Array.isArray(fu.days)) return null;
  const day = fu.days[Number(fu.nextStep || 0)];
  return day == null ? null : Number(fu.anchorAt) + Number(day) * DAY_MS;
}
async function endFollowUp(es, rec, idx, reason) {
  rec.followUp.done = true;
  rec.followUp.endedReason = reason;
  rec.followUp.endedAt = Date.now();
  await saveEnrollment(es, rec, idx);
}
async function hasBookedAppointment(rec, anchorAt, ts, event) {
  const list = deps.appointmentsList || require('./cc-appointments').listBlobsAppointments;
  const appts = await list({ fromMs: anchorAt, toMs: ts + 365 * DAY_MS }, event);
  const digits = String(rec.phone || '').replace(/\D/g, '').slice(-10);
  return (appts || []).some((a) => a && String(a.phone || '').replace(/\D/g, '').slice(-10) === digits && digits.length === 10);
}
// Sends at most ONE due follow-up for the market. Returns true when
// the tick's one send slot was consumed (sent, or a provider fault
// that must stop the market this tick); false to fall through to
// first texts. Excluded sellers are ended and scanning continues.
async function processDueFollowUp(workflow, es, cs, idx, ts, event, res) {
  const market = workflow.id;
  const dueKeys = Object.keys(idx.enrollments)
    .filter((k) => { const e = idx.enrollments[k]; return e.market === market && e.stage === 'sent' && e.fuDue && e.fuDue <= ts; })
    .sort((a, b) => idx.enrollments[a].fuDue - idx.enrollments[b].fuDue)
    .slice(0, 25);
  for (const key of dueKeys) {
    const rec = await loadEnrollment(es, key);
    if (!rec || rec.stage !== 'sent' || !rec.followUp || rec.followUp.done) continue;
    const dueAt = followUpDueAt(rec);
    if (!dueAt || dueAt > ts) continue;
    const day = rec.followUp.days[Number(rec.followUp.nextStep || 0)];
    const lt = lowerTags(rec.tags);
    // Guards: DNC/seal (Amber seals land here), bad-number, booked tag.
    if (isSealedRecord(rec) || (rec.dndChannels && rec.dndChannels.sms === true)) {
      await endFollowUp(es, rec, idx, 'sealed'); continue;
    }
    if (lt.includes('bad-number')) { await endFollowUp(es, rec, idx, 'bad-number'); continue; }
    if (lt.includes('appointment-reply') || lt.includes('booked') || lt.includes('appointment-set')) {
      await endFollowUp(es, rec, idx, 'booked'); continue;
    }
    const thread = await readJson(cs, rec.key);
    const msgs = thread && Array.isArray(thread.messages) ? thread.messages : [];
    if (thread && thread.dnd === true) { await endFollowUp(es, rec, idx, 'sealed'); continue; }
    // Replied at any point after the first text -> Amber/Troy own the
    // conversation; a drip follow-up must never talk over them.
    if (msgs.some((m) => m && m.dir === 'in' && Number(m.at || 0) >= Number(rec.followUp.anchorAt))) {
      await endFollowUp(es, rec, idx, 'replied'); continue;
    }
    // Bad-number evidence in the thread (Dec 18, 2026): a 30003/30005/
    // landline/invalid delivery failure tags the record 'bad-number'
    // (never DND) and ends the cadence — the tag guards read it from
    // here on. A 40002 spam block is NOT bad-number evidence.
    if (threadBadNumberFailure(msgs)) {
      if (!Array.isArray(rec.tags)) rec.tags = [];
      ensureTag(rec.tags, 'bad-number');
      await endFollowUp(es, rec, idx, 'bad-number'); continue;
    }
    // Booked check fails CLOSED: if appointments cannot be read, skip
    // this seller this tick (stays due) rather than risk texting a
    // booked seller. Other candidates / first texts still flow.
    let booked;
    try { booked = await hasBookedAppointment(rec, rec.followUp.anchorAt, ts, event); }
    catch (e) { res.followUpCheckError = String((e && e.message) || e); continue; }
    if (booked) { await endFollowUp(es, rec, idx, 'booked'); continue; }
    // Fresh re-read: a seal/reply landing after load must win.
    const fresh = await loadEnrollment(es, rec.key);
    if (fresh) preserveNewerMarkers(rec, fresh);
    if (isSealedRecord(rec) || rec.followUp.done ||
        Number(rec.followUp.nextStep || 0) !== (rec.followUp.days.indexOf(day))) continue;
    if (fresh && fresh.sendClaim && isLiveClaim(fresh.sendClaim, ts)) continue;
    const freshCounter = await loadCounter(es, ts);
    if ((freshCounter.markets[market] || 0) >= workflow.dripPerDay) {
      res.action = 'cap-reached'; res.sentToday = freshCounter.markets[market] || 0; return true;
    }
    let body;
    try {
      body = wfStore.renderFollowUpFrom(workflow, day, { firstName: rec.firstName, address1: rec.address1, city: rec.city });
    } catch (e) { await endFollowUp(es, rec, idx, 'no-template'); continue; }
    const triggers = typeof wfStore.scanTemplate === 'function' ? wfStore.scanTemplate(body) : [];
    if (triggers.length) { res.action = 'template-blocked'; res.error = 'template blocked: ' + triggers.join(', '); return true; }
    rec.sendClaim = { token: crypto.randomBytes(8).toString('hex'), at: ts };
    await saveEnrollment(es, rec, idx);
    let verify = await loadEnrollment(es, rec.key);
    if (!verify || !verify.sendClaim || verify.sendClaim.token !== rec.sendClaim.token) {
      await sleep(CLAIM_VERIFY_RETRY_MS);
      verify = await loadEnrollment(es, rec.key);
    }
    if (!verify || !verify.sendClaim || verify.sendClaim.token !== rec.sendClaim.token ||
        !verify.followUp || verify.followUp.done ||
        Number(verify.followUp.nextStep || 0) !== Number(rec.followUp.nextStep || 0)) {
      res.action = 'claim-lost'; return true;
    }
    let sent;
    try {
      sent = await sendSmsImpl()({ to: rec.phone, body, market: workflow.telnyxMarket });
    } catch (e) {
      rec.sendClaim = null;
      rec.lastError = String((e && e.message) || e);
      res.action = 'send-error'; res.error = rec.lastError;
      if (/^Not a valid US phone number|^Message body is empty/.test(rec.lastError) ||
          classifySendError(rec.lastError) === 'destination') {
        await endFollowUp(es, rec, idx, 'bad-number'); return true;
      }
      await saveEnrollment(es, rec, idx);
      return true; // provider/suspension: stop market this tick, stays due
    }
    if (!sent || !sent.id) {
      rec.sendClaim = null;
      rec.lastError = 'Telnyx accepted the send but returned no message id — follow-up not marked sent, will retry';
      res.action = 'send-error'; res.error = rec.lastError;
      await saveEnrollment(es, rec, idx);
      return true;
    }
    const msg = { id: sent.id, dir: 'out', body, status: 'sent', at: ts, from: sent.from || '', to: rec.phone, kind: 'follow-up', followUpDay: day };
    await appendOutbound(cs, rec.key, rec.phone, market, msg);
    rec.followUp.sent = Array.isArray(rec.followUp.sent) ? rec.followUp.sent : [];
    rec.followUp.sent.push({ day, at: ts, messageId: msg.id });
    rec.followUp.nextStep = Number(rec.followUp.nextStep || 0) + 1;
    if (rec.followUp.nextStep >= rec.followUp.days.length) rec.followUp.done = true;
    rec.sendClaim = null;
    rec.lastError = null;
    rec.lastAttemptAt = ts;
    await saveEnrollment(es, rec, idx);
    res.sentToday = await bumpCounter(es, ts, market); // shared 500/day cap
    try { await flushEnrollIndex(es, idx); } catch (e) { /* end-of-tick flush still runs */ }
    res.action = 'follow-up-sent';
    res.followUpDay = day;
    res.key = rec.key;
    res.messageId = msg.id;
    return true;
  }
  return false;
}

// ---- tick ----
// Processes at most ONE due enrollment per market (the 1/min drip).
// Returns a per-market summary of what happened.
async function tick(now, event) {
  const ts = typeof now === 'number' ? now : Date.now();
  const es = enrollStore(event);
  const cs = convStore(event);
  const idx = await loadEnrollIndex(es);
  const counter = await loadCounter(es, ts);
  const results = [];

  const eff = await wfStore.loadEffective(event);
  for (const workflow of eff.list) {
    const market = workflow.id;
    const res = { market, action: 'idle' };

    // Inactive-market gate (Dec 18, 2026): a market outside
    // cfg.ACTIVE_MARKETS sends ZERO campaign texts — first texts and
    // follow-ups alike — even if its stored status is 'published'
    // (the Florida Sent-5-under-INACTIVE bug). Queued records stay
    // queued; bot/manual replies to inbound are a different path and
    // are not campaign sends.
    const queuedOf = () => Object.keys(idx.enrollments).filter(
      (k) => idx.enrollments[k].market === market && idx.enrollments[k].stage === 'queued'
    ).length;
    /* Queued-count truth while frozen (Dec 20, Carolina/Alabama
       DRAFT): counts() and this tick both read the index, but the
       draft/inactive branches never ran the verify/scan repair the
       published path runs — a drifted index (terminal records still
       'queued', or queued records missing from the index) froze the
       displayed queued count wrong for the whole draft. Repair the
       INDEX only (bounded rotating verify chunk + throttled orphan
       scan, flushed merge-atomic at tick end): records, stages and
       the queue itself are never touched, nothing sends. */
    const repairFrozenCounts = async () => {
      try {
        const v = await verifyChunk(es, market, idx, 50); /* frozen: small chunk, counts converge over ticks without taxing the send budget */
        res.indexVerified = { checked: v.checked, corrected: v.corrected };
      } catch (e) { /* count falls back to the index as-is */ }
      if (Date.now() - (lastIndexScanAt[market] || 0) >= INDEX_SCAN_MS) {
        lastIndexScanAt[market] = Date.now();
        try {
          const scanned = await scanQueuedRecords(es, market, idx);
          if (scanned.length) { await repairIndexEntries(es, scanned, idx); res.indexRecovered = scanned.length; }
        } catch (e) { /* ditto */ }
      }
    };
    if (cfg.isInactiveMarket(workflow)) {
      res.action = 'inactive-market';
      res.inactive = true;
      await repairFrozenCounts();
      res.queued = queuedOf();
      results.push(res);
      continue;
    }

    // Draft safety: a draft workflow never sends, even for contacts
    // enrolled before it was unpublished — they stay queued.
    if (workflow.status !== 'published') {
      // Frozen proof: report the queued actives held by the draft
      // (e.g. Carolina/Alabama birthday draft) — counted, never sent,
      // never re-queued/ended by this tick.
      res.action = 'draft';
      res.frozen = true;
      await repairFrozenCounts();
      res.queued = queuedOf();
      results.push(res);
      continue;
    }

    if (!windowOpen(workflow.window, ts)) {
      res.action = 'window-closed';
      res.queued = queuedOf();
      results.push(res);
      continue;
    }
    const sentToday = counter.markets[market] || 0;
    res.sentToday = sentToday;
    if (sentToday >= workflow.dripPerDay) {
      res.action = 'cap-reached';
      res.queued = queuedOf();
      results.push(res);
      continue;
    }

    // Due follow-ups (30-180) go before new first texts (they are
    // date-due; first texts are queue-ordered). Same window, same
    // shared daily cap, same one-send-per-tick drip.
    if (Array.isArray(workflow.followUps) && workflow.followUps.length) {
      const consumed = await processDueFollowUp(workflow, es, cs, idx, ts, event, res);
      if (consumed) { results.push(res); continue; }
    }

    // Dec 5, 2026 (Part 2, R2): at most one verify chunk per market
    // per tick — the empty-queue / §1 branches run it for recovery,
    // otherwise the rotating call below runs it. ranVerify tracks
    // which already ran so the chunk never runs twice in one tick.
    let ranVerify = false;

    // Next due enrollment for this market: oldest queued first.
    let queuedKeys = Object.keys(idx.enrollments).filter(
      (k) => idx.enrollments[k].market === market && idx.enrollments[k].stage === 'queued'
    );
    if (!queuedKeys.length) {
      // Index-loss fallback (Nov 27, 2026): the index can lose entries
      // while the records survive, so an empty index must not end the
      // search. Scan the records, repair the index, and use what the
      // scan found. Throttled per market; a fresh enrollment resets it.
      const lastScan = lastIndexScanAt[market] || 0;
      if (ts - lastScan >= INDEX_SCAN_MS) {
        lastIndexScanAt[market] = ts;
        const scanned = await scanQueuedRecords(es, market, idx);
        if (scanned.length) {
          await repairIndexEntries(es, scanned, idx);
          res.repairedIndex = scanned.length;
          queuedKeys = scanned.map((r) => r.key);
        }
        // Dec 5, 2026 (Indy/Carolina stall): the scan only finds
        // records the index never knew. If it found nothing, the
        // index itself may be wrong (stale stages on records the
        // index already knows — e.g. index 'sent' on a record that
        // is actually 'queued', the shape that idles the tick
        // forever while the UI shows queued records). Verify the
        // index-known entries the same way the §1 branch below
        // does, and use what the verify leaves behind.
        if (!queuedKeys.length) {
          const verified = await verifyChunk(es, market, idx);
          ranVerify = true;
          if (verified.corrected) res.verifiedIndex = verified.corrected;
          queuedKeys = Object.keys(idx.enrollments).filter(
            (k) => idx.enrollments[k].market === market && idx.enrollments[k].stage === 'queued'
          );
        }
      }
      if (!queuedKeys.length) {
        results.push(res);
        continue;
      }
    }
    let loaded = await loadQueuedRecs(es, queuedKeys, idx);
    let recs = loaded.recs;
    if (loaded.repaired) res.phantomsRepaired = (res.phantomsRepaired || 0) + loaded.repaired;
    if (!recs.length) {
      // §1 (Nov 27, 2026): an index that CLAIMS queued entries whose
      // records are all terminal (or gone) idled the tick with NO scan
      // — the Carolina case (4 records terminal, index still 'queued').
      // Treat exactly like an empty index: verify the index-known
      // queued entries (correcting stale stages / dropping gone
      // records), then scan for orphans the index never knew. Same
      // 2-minute throttle as the scan branch above.
      const lastScan = lastIndexScanAt[market] || 0;
      if (ts - lastScan >= INDEX_SCAN_MS) {
        lastIndexScanAt[market] = ts;
        const verified = await verifyChunk(es, market, idx);
        ranVerify = true;
        if (verified.corrected) res.verifiedIndex = verified.corrected;
        const scanned = await scanQueuedRecords(es, market, idx);
        if (scanned.length) {
          await repairIndexEntries(es, scanned, idx);
          res.repairedIndex = (res.repairedIndex || 0) + scanned.length;
        }
        queuedKeys = Object.keys(idx.enrollments).filter(
          (k) => idx.enrollments[k].market === market && idx.enrollments[k].stage === 'queued'
        );
        loaded = await loadQueuedRecs(es, queuedKeys, idx);
        recs = loaded.recs;
        if (loaded.repaired) res.phantomsRepaired = (res.phantomsRepaired || 0) + loaded.repaired;
      }
      if (!recs.length) {
        results.push(res);
        continue;
      }
    }
    // Dec 5, 2026 (Part 2, R2): rotating verify — run one chunk
    // every tick even when the index shows queued entries, so a
    // mismatched record (index 'sent' on a record that is actually
    // 'queued') gets repaired without waiting for the empty-queue
    // trigger. A ~1,000-entry market converges over ~7 ticks.
    if (!ranVerify) {
      const verified = await verifyChunk(es, market, idx);
      if (verified.corrected) res.verifiedIndex = (res.verifiedIndex || 0) + verified.corrected;
    }
    // Round-4 diagnostics: how many candidates this tick actually
    // scanned (and how many were claim-held — counted in the loop
    // below). The Dec 1 stall was invisible in the log because the
    // result only ever showed the LAST candidate; a tick that scans
    // 1 candidate is a very different failure from one that scans
    // 150.
    res.scanned = recs.length;
    // v3 (Nov 27, 2026): work through the queue in one tick. A stale
    // index/record read can hand us a candidate the prior minute
    // already texted (live 1:08 + 1:14 PM: the lock ended it, but the
    // tick stopped and the minute was wasted). Ending a candidate must
    // move to the next one, not end the tick. Still at most ONE send
    // per market per tick — a successful send breaks the loop.
    for (const rec of recs) {
      res.key = rec.key;
      res.path = rec.path;
      // Dec 1, 2026 (Carolina stall): the whole per-candidate region
      // — guards, re-reads, render, claim — runs inside this try.
      // Before this, renderFirstTextFrom threw `Unknown path` OUTSIDE
      // any per-record catch, so one poisoned record 500'd the whole
      // tick every minute and zero sends went out. A faulted candidate
      // is stamped and skipped; the loop keeps scanning. The body is
      // deliberately NOT re-indented (minimal diff for a hot fix).
      try {
      const lt = lowerTags(rec.tags);

      // Opt-out seal: a dnc tag means never send, ever.
      if (lt.includes('dnc')) {
        rec.stage = 'ended-dnc';
        await saveEnrollment(es, rec, idx);
        res.action = 'ended-dnc';
        continue;
      }
      // "Is Active lead?" gate — none of the gate tags -> END.
      if (!workflow.activeLeadTags.some((t) => lt.includes(t.toLowerCase()))) {
        rec.stage = 'ended-inactive';
        await saveEnrollment(es, rec, idx);
        res.action = 'ended-inactive';
        continue;
      }
      // Per-path bad-number guard — before EVERY path's send.
      if (lt.includes(workflow.badNumberGuard.tag.toLowerCase())) {
        rec.stage = 'ended-bad-number';
        await saveEnrollment(es, rec, idx);
        res.action = 'ended-bad-number';
        continue;
      }

      // PROPERTY DEDUPE send-time guard (Dec 19, 2026).
      if (!lt.includes('test')) {
        const pc = await propertyClaimCheck(es, rec);
        if (!pc.ok) {
          rec.stage = 'ended-duplicate-property'; rec.duplicateOf = pc.duplicateOf;
          await saveEnrollment(es, rec, idx);
          res.action = 'ended-duplicate-property';
          continue;
        }
      }
      // DUPLICATE-SEND LOCK (Troy, 2026-11-21): never a second first
      // text to the same phone — not from a re-enrollment, not from
      // another market's list, not after a manual send. Two proofs,
      // either one ends the enrollment without sending:
      //   1. this record already carries a sentAt (a first text went
      //      out under an earlier enrollment for this phone), or
      //   2. the conversation thread already holds ANY outbound
      //      message (a manual Conversations send, a bot reply — the
      //      person is already being talked to).
      // A 'failed' outbound is NEITHER proof (Nov 28, 2026): the
      // carrier blocked the delivery, so the seller never got a
      // first text at all — a failed send is not "already texted".
      // (A still-'queued' manual send still ends it: the delivery
      // has not been decided yet.)
      // TEST-TAG BYPASS (Dec 4, 2026): a test-tagged record skips
      // both proofs below — Troy's test contact must be re-textable
      // even with a prior sentAt / prior thread outbound. Scoped
      // STRICTLY to records carrying the 'test' tag; every non-test
      // record still ends 'ended-already-texted' on either proof.
      // The later re-checks (pre-send re-read, claim verify) carry
      // their own test bypass below (Dec 5, 2026): a re-read can
      // return the PRE-ENROLLMENT copy, whose audit predates this
      // enrollment — only a same-enrollment copy proves a concurrent
      // send there.
      const priorThread = await readJson(cs, rec.key);
      // Bad-number evidence (Dec 18, 2026): a prior delivery failure
      // proving the number itself is bad (30003/30005/landline/
      // invalid — never a 40002 spam block) tags 'bad-number' and
      // ends the enrollment with NO send. Before this, nothing wrote
      // the tag, so a re-enrolled landline/invalid number was
      // re-texted because the duplicate lock ignores failed sends.
      if (
        !lt.includes('test') &&
        priorThread &&
        threadBadNumberFailure(priorThread.messages)
      ) {
        if (!Array.isArray(rec.tags)) rec.tags = [];
        ensureTag(rec.tags, 'bad-number');
        rec.stage = 'ended-bad-number';
        await saveEnrollment(es, rec, idx);
        res.action = 'ended-bad-number';
        continue;
      }
      if (rec.sentAt != null && !lt.includes('test')) {
        rec.stage = 'ended-already-texted';
        await saveEnrollment(es, rec, idx);
        res.action = 'ended-already-texted';
        continue;
      }
      if (
        !lt.includes('test') &&
        priorThread &&
        Array.isArray(priorThread.messages) &&
        priorThread.messages.some((m) => m && m.dir === 'out' && m.status !== 'failed')
      ) {
        // The record read lagged the send: keep the send's audit trail
        // (sentAt / messageId) from the thread's outbound message
        // instead of letting the stale snapshot wipe it.
        const firstOut = priorThread.messages.find((m) => m && m.dir === 'out' && m.status !== 'failed');
        if (firstOut) {
          if (rec.sentAt == null) rec.sentAt = firstOut.at || ts;
          if (!rec.messageId) rec.messageId = firstOut.id;
        }
        rec.stage = 'ended-already-texted';
        await saveEnrollment(es, rec, idx);
        res.action = 'ended-already-texted';
        continue;
      }

      // Merge-atomic guard (§3): re-read the record immediately before
      // sending — a seal (opt-out / bot seal) that landed after this
      // tick loaded the candidate must end it, never send into it.
      // preserveNewerMarkers carries any newer seal markers onto the
      // candidate first, so the check below sees the freshest truth.
      const freshBeforeSend = await loadEnrollment(es, rec.key);
      if (freshBeforeSend) preserveNewerMarkers(rec, freshBeforeSend);
      if (isSealedRecord(rec)) {
        rec.stage = 'ended-dnc';
        await saveEnrollment(es, rec, idx);
        res.action = 'ended-dnc';
        continue;
      }
      // DUPLICATE-SEND RE-CHECK (Nov 28, 2026 — the cross-tick hole):
      // the lock above ran on the tick-start copy. A concurrent tick
      // may have SENT this record since — the fresh re-read just
      // carried its sentAt/stage onto this copy, so re-check them
      // here. Without this, two overlapping ticks both pass the lock
      // and text the same seller twice.
      // TEST-TAG BYPASS, re-check (Dec 5, 2026): the fresh re-read
      // can return the PRE-ENROLLMENT copy (Blobs eventual
      // consistency) — its sentAt / 'sent' stage predate this
      // enrollment and are the old record's audit, not a concurrent
      // send. For test-tagged records only a SAME-enrollment copy
      // proves a concurrent send or end; a stale copy is ignored and
      // the resurrected audit it carried onto this copy is dropped,
      // so the send below goes out clean under this enrollment.
      // Non-test records keep the old behavior exactly.
      const freshSameEnrollment = !freshBeforeSend || sameEnrollmentCopy(freshBeforeSend, rec);
      const recheckHit = lt.includes('test')
        ? freshSameEnrollment && (rec.sentAt != null || (freshBeforeSend && freshBeforeSend.stage && freshBeforeSend.stage !== 'queued'))
        : (rec.sentAt != null || (freshBeforeSend && freshBeforeSend.stage && freshBeforeSend.stage !== 'queued'));
      if (recheckHit) {
        // Round 4: a concurrent tick may have already SENT (or ended)
        // this record — keep ITS terminal stage. Overwriting a landed
        // 'sent' with 'ended-already-texted' lost the send from the
        // index (the Dec 1 undercount) and lied about the record
        // (live: two concurrent ticks, the loser overwrote the
        // winner's 'sent'). A 'sent' stage is only real if it carries
        // a messageId (proof a send landed); a 'sent' without one is
        // a stale/doctored read, and 'ended-already-texted' stays the
        // safe no-double-send outcome there.
        const freshStage = freshBeforeSend && freshBeforeSend.stage;
        if (freshStage && freshStage !== 'queued' && !(freshStage === 'sent' && !freshBeforeSend.messageId)) {
          rec.stage = freshStage;
        } else {
          rec.stage = 'ended-already-texted';
        }
        rec.sendClaim = null;
        await saveEnrollment(es, rec, idx);
        res.action = 'ended-already-texted';
        continue;
      } else if (lt.includes('test') && !freshSameEnrollment) {
        // Stale pre-enrollment copy: drop the audit
        // preserveNewerMarkers resurrected from it. Seals are never
        // dropped here — only the send audit, which belongs to the
        // old enrollment.
        rec.sentAt = null;
        rec.messageId = null;
      }
      // A live claim means another tick owns this record's send right
      // now — skip it (do NOT end it; its claim goes stale and the
      // record becomes sendable again). Move to the next candidate.
      if (freshBeforeSend && freshBeforeSend.sendClaim && isLiveClaim(freshBeforeSend.sendClaim, ts)) {
        res.claimHeld = (res.claimHeld || 0) + 1;
        res.action = 'claim-held';
        continue;
      }
      // Fresh cap check: a concurrent tick may have spent the daily
      // cap since this tick's start-of-tick read — never send past it.
      const freshCounter = await loadCounter(es, ts);
      if ((freshCounter.markets[market] || 0) >= workflow.dripPerDay) {
        res.action = 'cap-reached';
        res.sentToday = freshCounter.markets[market] || 0;
        break;
      }

      const body = wfStore.renderFirstTextFrom(workflow, rec.path, {
        firstName: rec.firstName,
        address1: rec.address1,
        city: rec.city,
      });

      // SPAM-TRIGGER GUARD (Nov 28, 2026): the rendered body is
      // scanned at the send site — a builder override that reintroduced
      // a trigger phrase must never go out. The record stays queued
      // with the reason recorded (a fixed template sends it later);
      // move to the next candidate, whose path may be clean.
      const triggers = typeof wfStore.scanTemplate === 'function' ? wfStore.scanTemplate(body) : [];
      if (triggers.length) {
        const blockReason = 'template blocked: ' + triggers.join(', ');
        res.action = 'template-blocked';
        res.error = blockReason;
        // Dec 1, 2026 (Carolina stall): a record already stamped
        // with this same block reason is a known-bad candidate —
        // the Nov 28 "fix the template later" design. Skip the
        // re-save: it removes the per-minute write burn while the
        // record still stays out of the send path.
        if (rec.lastError === blockReason) continue;
        rec.lastError = blockReason;
        rec.lastAttemptAt = ts;
        await saveEnrollment(es, rec, idx);
        continue;
      }

      // CLAIM + VERIFY (Nov 28, 2026): stamp this tick's claim, then
      // re-read to prove OUR token is the one in the store. The
      // stamp's save re-reads fresh first (preserving a newer rival
      // claim), so if a concurrent tick's claim won the race the
      // verify sees its token and this tick aborts without sending.
      // Verify-to-send has no await between them, so the residual
      // double-send window is one storage round-trip.
      rec.sendClaim = { token: crypto.randomBytes(8).toString('hex'), at: ts };
      await saveEnrollment(es, rec, idx);
      let verifyClaim = await loadEnrollment(es, rec.key);
      // Dec 1, 2026 (round 4): the verify re-read can return a stale
      // pre-stamp snapshot (eventually-consistent Blobs) — the claim
      // IS in the store but the read does not show it yet, so the tick
      // reports claim-lost and leaves its own live claim behind for
      // the next 5 minutes of claim-held ticks (live Dec 1 12:16).
      // One re-read after a short propagation pause: if OUR token is
      // there, the first read was stale — send. A newer rival token
      // still means claim-lost (no double-send).
      if (!verifyClaim || !verifyClaim.sendClaim || verifyClaim.sendClaim.token !== rec.sendClaim.token) {
        await new Promise((r) => setTimeout(r, CLAIM_VERIFY_RETRY_MS));
        verifyClaim = await loadEnrollment(es, rec.key);
      }
      // TEST-TAG BYPASS, claim-verify (Dec 5, 2026): same stale-copy
      // rule as the pre-send re-check — a verify read returning the
      // pre-enrollment copy must not end the test record. Only a
      // same-enrollment copy proves a concurrent send. A stale read
      // falls through to the claimLost check below, which fails safe
      // (no send, stays queued, retries once the store propagates).
      const verifySameEnrollment = !verifyClaim || sameEnrollmentCopy(verifyClaim, rec);
      const sentMeanwhile =
        verifyClaim &&
        (lt.includes('test')
          ? verifySameEnrollment && (verifyClaim.sentAt != null || (verifyClaim.stage && verifyClaim.stage !== 'queued'))
          : (verifyClaim.sentAt != null || (verifyClaim.stage && verifyClaim.stage !== 'queued')));
      if (sentMeanwhile) {
        // Round 4: same stage-adoption as the pre-send re-check above
        // — a landed 'sent' (with a messageId proving the send) must
        // survive; overwriting it with 'ended-already-texted' lost
        // the send from the index.
        const verifyStage = verifyClaim && verifyClaim.stage;
        if (verifyStage && verifyStage !== 'queued' && !(verifyStage === 'sent' && !verifyClaim.messageId)) {
          rec.stage = verifyStage;
        } else {
          rec.stage = 'ended-already-texted';
        }
        rec.sendClaim = null;
        await saveEnrollment(es, rec, idx);
        res.action = 'ended-already-texted';
        continue;
      }
      let claimLost =
        !verifyClaim || !verifyClaim.sendClaim || verifyClaim.sendClaim.token !== rec.sendClaim.token;
      if (claimLost) {
        // Dec 5, 2026 (Indy/Carolina stall): the first re-read above
        // waits only CLAIM_VERIFY_RETRY_MS (300 ms), but a single
        // >300 ms stale read still starts the claim-held loop — the
        // tick leaves its own live claim behind for the next 5
        // minutes of claim-held ticks. Re-read once more after a
        // longer (2 s) propagation pause before concluding
        // claim-lost; if OUR token is there, the first reads were
        // stale — proceed to send. A rival token still means
        // claim-lost (no double-send).
        await sleep(2000);
        verifyClaim = await loadEnrollment(es, rec.key);
        claimLost =
          !verifyClaim || !verifyClaim.sendClaim || verifyClaim.sendClaim.token !== rec.sendClaim.token;
      }
      if (claimLost) {
        res.action = 'claim-lost';
        continue;
      }

      let sent;
      try {
        sent = await sendSmsImpl()({ to: rec.phone, body, market: workflow.telnyxMarket });
      } catch (e) {
        // FAIL CLOSED: stay queued, record the error, append nothing.
        rec.sendClaim = null;
        rec.lastError = String((e && e.message) || e);
        res.action = 'send-error';
        res.error = rec.lastError;
        // Dec 1, 2026 (Carolina stall): split send failures by fault
        // origin. A per-record fault (bad phone, empty body) poisons
        // ONLY this record — keep scanning so a poisoned head-of-queue
        // record cannot stall the whole market; after 3 consecutive
        // faults the record is ended (terminal, reason visible in
        // lastError). A provider fault (Telnyx error, no message id,
        // missing key) is market-wide, so keep the old behaviour:
        // break and stay queued for the next tick.
        // Dec 5, 2026: a destination-specific Telnyx rejection
        // (region not whitelisted, landline, invalid destination —
        // the Luz Barahona +17876043446 case) is the same shape as a
        // bad phone: it poisons ONLY this record, so it takes the
        // same 3-strike path. A genuine suspension (campaign /
        // profile / account — classifySendError 'suspension') is
        // market-wide and keeps the break-and-stay-queued behavior.
        if (
          /^Not a valid US phone number|^Message body is empty/.test(rec.lastError) ||
          classifySendError(rec.lastError) === 'destination'
        ) {
          rec.errorCount = (rec.errorCount || 0) + 1;
          rec.lastAttemptAt = ts;
          if (rec.errorCount >= 3 && rec.stage === 'queued') {
            rec.stage = 'ended-error';
            rec.lastError = 'send-error: ' + rec.lastError;
          }
          await saveEnrollment(es, rec, idx);
          continue;
        }
        // Dec 5, 2026 (Indy/Carolina stall): a provider fault used to
        // break the tick, so one poisoned head-of-queue record idled
        // the whole market forever — the head can never accumulate a
        // strike because it is never attempted again. Count provider
        // faults like destination faults (3-strike end, reason
        // visible), bounded per tick: after 3 provider skips in one
        // tick the market is treated as down and the tick stops (Dec
        // 1 outage protection). A genuine suspension (campaign /
        // profile / account / rate-limit / auth / billing) is
        // market-wide: break immediately, stay queued, no fault
        // budget spent — NEVER end on a suspension.
        if (classifySendError(rec.lastError) === 'suspension') {
          rec.lastAttemptAt = ts;
          await saveEnrollment(es, rec, idx);
          break;
        }
        if (await countProviderFault(es, rec, idx, ts, res)) break;   // market-wide outage: stop this tick
        continue;
      }

      // A Telnyx 200 with no message id leaves a message the webhook
      // can never advance (no id to match; reconcile skips pending-*
      // ids) — a send that vanishes from every status view. Fail
      // closed instead: stay queued, record why, retry next tick.
      // Dec 5, 2026 (Part 2, R1): a 200 with no id is a provider
      // fault like any other — count it (end at 3), bound the tick
      // at 3 provider skips, else keep scanning. The old
      // break-without-count let a head that repeatedly got 200-no-id
      // wedge the market every tick forever.
      if (!sent || !sent.id) {
        rec.sendClaim = null;
        rec.lastError = 'Telnyx accepted the send but returned no message id — not marked sent, will retry';
        rec.lastAttemptAt = ts;
        res.action = 'send-error';
        res.error = rec.lastError;
        if (await countProviderFault(es, rec, idx, ts, res)) break;
        continue;
      }

      const msg = {
        id: sent.id || 'pending-' + ts + '-' + Math.random().toString(36).slice(2, 8),
        dir: 'out',
        body,
        status: 'sent', // Dec 1, 2026 (status truth): Telnyx accepted
        // the send (sendSms returned an id), so the message IS sent.
        // 'queued' here made the thread show "Queued" for a text
        // that already went out. The webhook advances sent ->
        // delivered/failed; 'queued' now means only "not yet sent".
        at: ts,
        from: sent.from || '',
        to: rec.phone,
        // Attribution stamp (Dec 18, 2026): KPI 'Sent' counts every
        // outbound in the thread (first text / follow-up / bot /
        // manual), so an inactive market's Sent row could not be
        // told apart from campaign sends. First texts now say so.
        kind: 'first-text',
      };
      await appendOutbound(cs, rec.key, rec.phone, market, msg);

      rec.stage = 'sent';
      rec.sentAt = ts;
      rec.messageId = msg.id;
      if (Array.isArray(workflow.followUps) && workflow.followUps.length && !lt.includes('test')) {
        rec.followUp = { anchorAt: ts, days: workflow.followUps.map((f) => f.day), nextStep: 0, sent: [], done: false };
      }
      rec.sendClaim = null; // claim spent — the send landed
      rec.lastError = null;
      rec.lastAttemptAt = ts;
      await saveEnrollment(es, rec, idx);
      // Merge-atomic counter bump (§4): re-load fresh, increment,
      // write — never write back a tick-start snapshot that would lose
      // a concurrent tick's bump.
      res.sentToday = await bumpCounter(es, ts, market);
      // Dec 1, 2026 (Carolina stall round 3): flush the index NOW,
      // not only at end of tick. The send's stage ('sent') lives in
      // the threaded in-memory index until flushEnrollIndex runs at
      // the end of the tick — if this invocation is killed after the
      // counter bump (10s Netlify budget), the counter says the send
      // happened but the index still says 'queued' (live Dec 1:
      // sentToday 2 vs 251 sent in the index), and a later tick ends
      // the record as 'ended-already-texted' — a send the counts
      // never show. Fail-soft: the end-of-tick flush still runs.
      try { await flushEnrollIndex(es, idx); } catch (e) { /* end-of-tick flush still runs */ }
      // Dec 2, 2026 (inbound-only notifications, Troy): the per-send
      // buzz that lived here is REMOVED — notifications fire on INBOUND
      // seller replies only, never on outbound sends. The Dec 1
      // outbound-send buzz (notifyOutboundSend + buildOutboundSendPayload
      // in cc-push.js) is deleted with it; do not re-add a send notifier
      // without Troy's word.
      res.action = 'sent';
      res.messageId = msg.id;
      break;
      } catch (err) {
        // Dec 1, 2026 (Carolina stall): a fault in the pre-send
        // region — guards, re-reads, render, claim — used to 500
        // the whole tick. Stamp the candidate and keep scanning;
        // after 3 consecutive faults the record is ended (terminal,
        // reason visible in lastError) instead of retried forever.
        // Only end a record still queued — a guard that already
        // ended it keeps its stage.
        const msg = err && err.message ? err.message : String(err);
        res.action = 'candidate-error';
        res.error = msg;
        // Dec 1, 2026 (round 4): a fault AFTER the claim stamp (the
        // stamp's save or the verify read throwing) used to leave the
        // stamped claim live on the record — 5 minutes of claim-held
        // ticks on a record this tick will never send. Release ONLY
        // our own claim: re-read and clear it solely when the stored
        // token is ours, so a newer rival claim is never wiped
        // (wiping it could let another tick double-send). The
        // claim-lost branch deliberately does NOT clear: there the
        // stored claim may be a rival's, and its 5-minute expiry is
        // bounded while the loop keeps sending other records.
        if (rec.sendClaim && rec.sendClaim.token) {
          try {
            const stored = await loadEnrollment(es, rec.key);
            if (stored && stored.sendClaim && stored.sendClaim.token === rec.sendClaim.token) {
              rec.sendClaim = null;
            }
          } catch (e) { /* leave the claim; it expires in 5 min */ }
        }
        try {
          rec.errorCount = (rec.errorCount || 0) + 1;
          rec.lastError = msg;
          rec.lastAttemptAt = ts;
          if (rec.errorCount >= 3 && rec.stage === 'queued') {
            rec.stage = 'ended-error';
            rec.lastError = 'candidate-error: ' + msg;
          }
          await saveEnrollment(es, rec, idx);
        } catch (e) { }
        continue;
      }
    }
    results.push(res);
  }

  // Merge-atomic index flush (§1): re-load the index fresh, overlay
  // ONLY the keys this tick touched, write once. A tick that wrote its
  // tick-start snapshot back (the old saveEnrollment-per-write) reverted
  // a concurrent tick's stage updates — the cross-tick last-write-wins.
  // A failed flush never fails the tick response: the records are the
  // source of truth and the next tick's scan/verify repairs the index.
  const ret = { at: ts, dateET: etDateString(ts), results };
  try {
    const flushed = await flushEnrollIndex(es, idx);
    if (flushed) ret.indexFlushed = flushed;
  } catch (e) {
    ret.indexFlushError = String((e && e.message) || e);
  }
  return ret;
}

// ---- retryFailedSends (spam-filter recovery, Nov 28, 2026) ----
// Re-queues enrollments whose first text was delivery-blocked
// (carrier spam filter) so the tick can send them again with the
// CURRENT template. Nov 28 Carolina: 56 sends accepted by Telnyx
// then blocked as spam — the records sat at stage 'sent' with a
// failed thread message, and the duplicate-send lock ended any
// re-enrollment as 'ended-already-texted', so the sellers were
// unreachable without a code path.
//
// Eligibility is deliberately strict — a record is re-queued ONLY
// when EVERY outbound message in its thread has status 'failed'
// (a delivery failure the webhook recorded, never a send that
// landed or is still awaiting confirmation), the thread holds no
// inbound message at all (the seller is not already talking to
// us), and the record carries no seal (dnc / isSealedRecord).
// dryRun (default true) lists what WOULD re-queue without writing.
// Nothing here sends: re-queued records drip out through the normal
// tick (1/min, window + cap enforced there), rendered from the
// current config — a B-path lead retries with the fixed B body.
// The cleared sentAt/messageId need saveEnrollment's clearSendAudit
// flag: the merge-atomic re-read would otherwise resurrect them.
async function retryFailedSends(market, event, opts) {
  const dryRun = !opts || opts.dryRun !== false;
  // Inactive markets never re-queue (Dec 18, 2026): re-queued records
  // drip through the tick, and the tick now refuses inactive markets
  // — refuse here too so the retry list never promises sends that
  // cannot happen.
  if (cfg.isInactiveMarket(market)) {
    return { market, dryRun, requeued: [], skipped: [{ key: '', phone: '', reason: 'inactive-market' }], indexRecovered: 0, inactive: true, at: Date.now() };
  }
  // Draft freeze (Dec 20, 2026): re-queueing into a DRAFT workflow
  // mutates its frozen queue — refuse, fail closed if definitions
  // cannot be read (loadEffective throws, nothing is re-queued).
  const effRetry = await wfStore.loadEffective(event);
  const retryWf = effRetry.map[String(market || '').toLowerCase()];
  if (retryWf && retryWf.status !== 'published') {
    return { market, dryRun, requeued: [], skipped: [{ key: '', phone: '', reason: 'workflow-draft' }], indexRecovered: 0, draft: true, frozen: true, at: Date.now() };
  }
  const ts = Date.now();
  const es = enrollStore(event);
  const cs = convStore(event);
  const idx = await loadEnrollIndex(es);
  const requeued = [];
  const skipped = [];
  let indexRecovered = 0;

  // Shared eligibility + (when executing) re-queue for one record.
  // Returns nothing; appends to requeued / skipped.
  async function consider(key, rec, recoveredFromScan) {
    const lt = lowerTags(rec.tags);
    if (lt.includes('dnc') || isSealedRecord(rec)) { skipped.push({ key, phone: rec.phone || '', reason: 'sealed' }); return; }
    const thread = await readJson(cs, key);
    const msgs = (thread && Array.isArray(thread.messages)) ? thread.messages : [];
    const outs = msgs.filter((m) => m && m.dir === 'out');
    if (!outs.length) { skipped.push({ key, phone: rec.phone || '', reason: 'no-outbound' }); return; }
    if (msgs.some((m) => m && m.dir === 'in')) { skipped.push({ key, phone: rec.phone || '', reason: 'has-inbound' }); return; }
    if (!outs.every((m) => m.status === 'failed')) { skipped.push({ key, phone: rec.phone || '', reason: 'not-all-failed' }); return; }
    // Bad numbers never re-queue (Dec 18, 2026): this path exists for
    // spam-filter failures (40002); a landline/invalid/unreachable
    // failure (30003/30005/40001/40012) or an existing bad-number tag
    // means the number itself is bad — tag it (execute only; a dry
    // run writes nothing) and skip, never re-text.
    if (lt.includes('bad-number') || threadBadNumberFailure(msgs)) {
      if (!dryRun && !lt.includes('bad-number')) {
        if (!Array.isArray(rec.tags)) rec.tags = [];
        ensureTag(rec.tags, 'bad-number');
        await saveEnrollment(es, rec, idx);
      }
      skipped.push({ key, phone: rec.phone || '', reason: 'bad-number' });
      return;
    }
    const failedIds = outs.map((m) => m.id).filter(Boolean);
    if (!dryRun) {
      rec.stage = 'queued';
      rec.sentAt = null;
      rec.messageId = null;
      rec.lastError = null;
      rec.retriedAt = ts;
      rec.retryReason = 'delivery-failed';
      rec.failedMessageIds = failedIds;
      await saveEnrollment(es, rec, idx, { clearSendAudit: true });
    }
    const entry = { key, phone: rec.phone || '', failedMessageIds: failedIds };
    if (recoveredFromScan) entry.indexRecovered = true;
    requeued.push(entry);
  }

  for (const [key, entry] of Object.entries(idx.enrollments)) {
    if (!entry || entry.market !== market || entry.stage !== 'sent') continue;
    const rec = await loadEnrollment(es, key);
    if (!rec) { skipped.push({ key, phone: (entry && entry.phone) || '', reason: 'record-gone' }); continue; }
    await consider(key, rec, false);
  }

  // INDEX-ORPHAN SCAN (Nov 28, 2026): the index can lose a 'sent'
  // entry while the record survives (the same read-lag loss the
  // tick's record scan repairs for 'queued' records) — a spam-failed
  // seller invisible to the index would never appear in the retry
  // list. Scan the records the index does not know and evaluate
  // stage-'sent' records for this market the same way. A re-queued
  // orphan is written back into the threaded index by saveEnrollment
  // and the flush below, so it is an index entry again afterwards.
  if (typeof es.list === 'function') {
    try {
      const res = await es.list();
      const listed = (res && (res.blobs || res.keys)) || [];
      for (const b of listed) {
        const k = typeof b === 'string' ? b : (b && b.key);
        if (!k || k === ENROLL_INDEX_KEY || idx.enrollments[k]) continue;
        const rec = await loadEnrollment(es, k);
        if (!rec || rec.market !== market || rec.stage !== 'sent') continue;
        indexRecovered += 1;
        await consider(k, rec, true);
      }
    } catch (e) { /* index-only fallback: the index loop above still ran */ }
  }

  if (!dryRun) {
    try { await flushEnrollIndex(es, idx); } catch (e) { /* records are truth; next tick repairs the index */ }
  }
  return { market, dryRun, requeued, skipped, indexRecovered, at: ts };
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

// ---- stampPricing (the auto-pricing writer's write path) ----
// stampPricing(phoneOrKey, pricing, event?, opts?) -> {ok:true,
// enrollment} | {ok:false, reason}. Merges normalized pricing fields
// onto an existing enrollment without wiping anything else;
// opts.listingVerified stamps ONLY with evidence-backed provenance
// (opts.provenance: non-manual/import/stored source + actor + evidence
// + checkedAt) and an asserted matching property address — the
// requalification path. Anything else saves pricing unverified,
// non-stampable, requalification-required, audit fields preserved.
async function stampPricing(phoneOrKey, pricing, event, opts) {
  let key;
  try {
    key = lib.phoneKey(phoneOrKey);
  } catch (e) {
    return { ok: false, reason: 'invalid phone: ' + String(phoneOrKey || '') };
  }
  const s = enrollStore(event);
  const rec = await loadEnrollment(s, key);
  if (!rec) return { ok: false, reason: 'not enrolled' };
  const assertedAddr = (opts && opts.propertyAddress) || (pricing && (pricing.address || pricing.propertyAddress)) || '';
  if (!pricingAddressMatches(rec, assertedAddr)) {
    return { ok: false, reason: 'property mismatch: comps priced for a different house than this contact' };
  }
  if (assertedAddr) rec.pricingAddress = String(assertedAddr).slice(0, 200);
  const mergedPricing = { ...extractPricing(rec), ...normalizePricingFields(pricing) };
  if (Object.keys(mergedPricing).length) rec.pricing = mergedPricing;
  const provSrc = (opts && (opts.provenance || opts.pricingProvenance)) || pricing || {};
  const provenance = pricingProvenanceOf(provSrc, null, !!(opts && opts.listingVerified));
  if (!provenance.source || provenance.source === 'unknown') provenance.source = 'manual';
  const suppliedPricing = normalizePricingFields(pricing);
  const requalified = !!(opts && opts.listingVerified) && !!assertedAddr
    && ['arv', 'mao', 'lao'].every((k) => suppliedPricing[k] != null)
    && !staleTrio.approvalRevoked(rec) && !staleTrio.verdictBlocks(rec)
    && evidenceBackedProvenance(provenance);
  if (requalified) {
    rec.pricing = { ...suppliedPricing }; // complete fresh trio only, no stale gap-fill
    delete rec.valuationVerdict; delete rec.pricingVerdict;
    rec.pricingProvenance = provenance;
    rec.pricingVerified = true;
    rec.listingVerified = true;
    rec.pricingStampable = true;
    rec.stampable = true;
    rec.pricingRequalificationRequired = false;
    rec.requalificationRequired = false;
  } else if (Object.keys(mergedPricing).length || (opts && opts.listingVerified)) {
    // Preserve prior audit when this write carries none of its own.
    if (!provenance.actor && rec.pricingProvenance) provenance.actor = rec.pricingProvenance.actor || null;
    if (!provenance.evidence && rec.pricingProvenance) provenance.evidence = rec.pricingProvenance.evidence || null;
    markPricingUnverified(rec, provenance);
  }
  rec.updatedAt = Date.now();
  await saveEnrollment(s, rec);
  return { ok: true, enrollment: rec };
}

// ---- counts (for cc-enroll-api GET) ----
async function counts(event) {
  const es = enrollStore(event);
  const idx = await loadEnrollIndex(es);
  const byMarket = {};
  const totals = {};
  let total = 0;
  for (const entry of Object.values(idx.enrollments)) {
    const m = entry.market || 'unknown';
    if (!byMarket[m]) byMarket[m] = {};
    byMarket[m][entry.stage] = (byMarket[m][entry.stage] || 0) + 1;
    totals[entry.stage] = (totals[entry.stage] || 0) + 1;
    total += 1;
  }
  const sorted = (o) => Object.fromEntries(Object.keys(o).sort().map((k) => [k,
    o[k] && typeof o[k] === 'object' ? sorted(o[k]) : o[k]]));
  return { byMarket: sorted(byMarket), totals: sorted(totals), total };
}

module.exports = { enroll, tick, counts, stampPricing, retryFailedSends, rebuildEnrollIndex, mergeIndexEntriesVerified };

// Test hooks (not part of the deployed surface).
module.exports._test = {
  etDateString,
  etParts,
  windowOpen,
  counterKey,
  loadCounter,
  bumpCounter,
  loadEnrollment,
  saveEnrollment,
  lastManualAtOf,
  setStores(stores) {
    deps.enrollStoreFactory = stores && stores.enrollments ? () => stores.enrollments : null;
    deps.convStoreFactory = stores && stores.conversations ? () => stores.conversations : null;
  },
  setSendSms(fn) {
    deps.sendSms = fn || null;
  },
  setRandom(fn) {
    deps.random = fn || null;
  },
  // Fake the HL API (cfg, path, opts) -> parsed JSON, or throw to
  // simulate an HL failure. Null restores the real fetch.
  setHlFetch(fn) {
    deps.hlFetch = fn || null;
  },
  setAppointmentsList(fn) {
    deps.appointmentsList = fn || null;
  },
  followUpDueAt,
  propertyKeyOf,
  pricingProvenanceOf,
  evidenceBackedProvenance,
  markPricingUnverified,
  revalidateStoredPricing,
  reset() {
    deps.enrollStoreFactory = null;
    deps.convStoreFactory = null;
    deps.sendSms = null;
    deps.random = null;
    deps.hlFetch = null;
    deps.appointmentsList = null;
    for (const k of Object.keys(lastIndexScanAt)) delete lastIndexScanAt[k];
    for (const k of Object.keys(verifyCursor)) delete verifyCursor[k];
    pipelineCache.clear();
  },
};
