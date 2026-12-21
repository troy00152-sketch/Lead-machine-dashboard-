// netlify/functions/cc-pipeline-api.js
// One Command Center pipeline truth (Dec 10, 2026, Troy: CC only).
// No external CRM fetch of any kind. Real CC records only, highest
// stage wins, dedupe by phone (fallback normalized property address):
//   closed          closing-tracker deal:* status 'closed'
//   under-contract  cc-contract-signing doc-* kind 'purchase', not
//                   test, EVERY seller signer signed
//   offer-made      proven offer sends only, all structured:
//                   cc-offers stamps (cc-offer-stamp.js — the bot's
//                   priced-offer text after it really sent, plus
//                   record-offer below), cc-email-loi-log sends/*
//                   mode 'live' status 'sent', direct-mail-log
//                   sends/* live:true, and a thread botLog decision
//                   'bot-local: priced-offer' (cc-bot-hook writes it
//                   only when the handler returned that outcome,
//                   which happens only after the priced text sent;
//                   amount unknown, never read out of the text).
//                   An offer is NEVER guessed from message text — a
//                   hand-typed text with a dollar figure and no
//                   structured record does not move a deal here;
//                   Troy's Move-to does, and manual moves win.
//   appointment-set cc-appointments live record starting today (ET)
//                   or later
//   replied         cc-conversations thread with a seller inbound
//                   (messages[] dir 'in'), not sealed/listed
//   new-lead        cc-enrollments queued/sent/ended-already-texted,
//                   not replied, not sealed/staged/stub
// Manual moves persist in cc-deal-stages 'overrides' and win over
// the derived stage (source 'manual') — Troy's own move.
//   GET  ?action=board
//   POST {action:'move', dealId|phone, stageId}  (stageId 'auto' clears)
// Full login only; calling login gets 403. 60s in-memory + Blobs
// cache; counts are exact and uncapped (etag-validated record
// summaries, resumable scan — see loadRecords), and an incomplete
// scan serves the last good board flagged stale, never a false
// zero board and never a silently short count.
'use strict';
const ccAuth = require('./cc-auth');
const staleTrio = require('./cc-stale-trio');
let blobs = null;
try { blobs = require('@netlify/blobs'); } catch (e) { blobs = null; }

const STAGES = [
  { id: 'new-lead', label: 'New Lead' },
  { id: 'replied', label: 'Replied / Warm' },
  { id: 'appointment-set', label: 'Appointment Set' },
  { id: 'offer-made', label: 'Offer Made' },
  { id: 'under-contract', label: 'Under Contract' },
  { id: 'closed', label: 'Closed' },
].map((s) => ({ ...s, name: s.label }));
const RANK = {}; STAGES.forEach((s, i) => { RANK[s.id] = i; });
const ACTIVE_MARKETS = [
  { id: 'indianapolis', label: 'Indianapolis' },
  { id: 'carolina', label: 'Carolina' },
  { id: 'alabama', label: 'Birmingham' },
  // Jacksonville/Florida reopened Dec 18-19, 2026 (workflows-config
  // ACTIVE_MARKETS + contacts REAL_MARKETS already carry it). The
  // board still filtered florida replied/new-lead rows out, so a
  // Jacksonville seller was invisible until appointment/offer.
  { id: 'florida', label: 'Jacksonville' },
];
const INACTIVE = new Set(['kansascity', 'cleveland', 'dayton']);
const NEW_LEAD_CAP = 200; // cards only — counts are never capped
// Credit diet (Dec 10, 2026): 60s meant the dashboard's 60s poll
// re-ran the snapshot scan (9 listings + 2 snapshot docs + small
// stores) on nearly every poll. Troy accepted a few minutes for
// aggregate counts; Refresh (?fresh=1) and every write (move /
// record-offer clear the cache) still answer live immediately.
const CACHE_MS = 180000;
// Scan budget inside the 26s function limit (see the exact-scan note
// above loadRecords): no new reads start past the budget, in-flight
// reads get SCAN_GRACE_MS, then progress is checkpointed and the
// last good board answers. 60 reads in flight TOTAL across every
// store — the old ~550 tripped storage rate limits.
let scanBudgetMs = 18000;
const SCAN_GRACE_MS = 3500;
const SCAN_CONCURRENCY = 60;
let scanInFlight = null;
let storeFactory = null;
let memCache = null; // {at, payload}
let boardGen = 0; // bumped by move/record-offer; a scan that started before a write must not re-cache its pre-write board over the invalidation
let nowFn = () => Date.now();

function makeStore(name, event) {
  if (storeFactory) return storeFactory(name);
  if (!blobs) throw new Error('The @netlify/blobs module is not installed.');
  try { if (typeof blobs.connectLambda === 'function' && event) blobs.connectLambda(event); } catch (e) {}
  return blobs.getStore(name);
}
async function readJson(s, key) {
  try { const v = await s.get(key, { type: 'json' }); return v && typeof v === 'object' ? v : null; }
  catch (e) { return null; }
}
async function writeJson(s, key, obj) { await s.set(key, JSON.stringify(obj), { contentType: 'application/json' }); }
async function pmap(items, n, fn) {
  const out = new Array(items.length); let next = 0;
  await Promise.all(Array.from({ length: Math.max(1, Math.min(n, items.length || 1)) }, async () => {
    while (next < items.length) { const i = next++; try { out[i] = await fn(items[i], i); } catch (e) { out[i] = null; } }
  }));
  return out;
}
async function listKeys(s, prefix) {
  try {
    const r = prefix ? await s.list({ prefix }) : await s.list();
    return ((r && (r.blobs || r.keys)) || []).map((b) => (typeof b === 'string' ? b : b && b.key)).filter(Boolean);
  } catch (e) { return []; }
}
const str = (v) => String(v == null ? '' : v).trim();
function phoneKey(v) { const d = str(v).replace(/\D/g, ''); return d.length === 10 ? '1' + d : (d.length === 11 && d[0] === '1' ? d : ''); }
function normAddr(v) {
  return str(v).toLowerCase().replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/\b(street|st|avenue|ave|road|rd|drive|dr|court|ct|lane|ln|place|pl|boulevard|blvd|parkway|pkwy|highway|hwy|circle|cir|trail|trl|terrace|ter|apartment|apt|suite|ste|unit)\b/g, ' ')
    .replace(/\s+/g, ' ').trim();
}
// Address identity = house number + first street words. Full lines
// ("306 Tyson St, Greenville, NC 27834") and street-only records
// ("306 Tyson St") must land on the same deal, so city/state/zip
// tails are dropped when a house number leads.
function addrKey(v) {
  const first = str(v).split(',')[0];
  const n = normAddr(first);
  return /^\d+\s+\S+/.test(n) ? n : '';
}
function normalizeMarket(m) {
  const s = str(m).toLowerCase().replace(/[^a-z]/g, '');
  if (!s) return '';
  if (['alabama', 'birmingham', 'al'].includes(s)) return 'alabama';
  if (['carolina', 'greenville', 'charlotte', 'northcarolina', 'southcarolina', 'nc', 'sc'].includes(s)) return 'carolina';
  if (['indianapolis', 'indy', 'indiana', 'in'].includes(s)) return 'indianapolis';
  if (s === 'kansascity' || s === 'kc') return 'kansascity';
  if (['jacksonville', 'florida', 'fl'].includes(s)) return 'florida';
  return s;
}
function etDate(ms) {
  if (!Number.isFinite(ms)) return '';
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));
}
// Naive ISO (no Z / offset) is a wall-clock booking time, not UTC:
// Date.parse would shift a 4:30 PM seller call by the server offset
// and can push it off its ET day. Interpret naive times in ET.
function parseMs(v) {
  if (v == null || v === '') return null;
  if (typeof v === 'number') return Number.isFinite(v) && v > 0 ? v : null;
  const s = str(v);
  const naive = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/.exec(s);
  if (naive) {
    const [, y, mo, d, h, mi, sec] = naive;
    let guess = Date.UTC(+y, +mo - 1, +d, +h, +mi, +(sec || 0));
    for (let i = 0; i < 2; i++) {
      const p = {};
      for (const part of new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(guess))) p[part.type] = part.value;
      const seen = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second);
      guess += Date.UTC(+y, +mo - 1, +d, +h, +mi, +(sec || 0)) - seen;
    }
    return guess;
  }
  const ms = Date.parse(s);
  return Number.isFinite(ms) ? ms : null;
}
function num(v) { const n = Number(str(v).replace(/[$,]/g, '')); return Number.isFinite(n) && n > 0 ? n : null; }
function lowerTags(r) { return (Array.isArray(r && r.tags) ? r.tags : []).map((t) => str(t).toLowerCase()); }
function isSealed(rec, thread) {
  if (thread && thread.dnd === true) return true;
  if (!rec) return false;
  const t = lowerTags(rec);
  return rec.dnd === true || rec.sealedAt != null || rec.sealReason != null ||
    (rec.dndChannels && rec.dndChannels.sms === true) ||
    t.some((x) => ['dnc', 'opted-out', 'opted out', 'bad-number', 'listed', 'sold'].includes(x));
}
// Test / placeholder exclusion. Family test phones are recognized
// through cc-contract-sign's own TEST hard lock (never re-typed
// here); CC_TEST_PHONES (comma list) adds more. Fail-soft if that
// module cannot load: name/flag rules still apply.
let testPhoneCheck = null;
function isTestPhone(phone) {
  const k = phoneKey(phone); if (!k) return false;
  const extra = str(process.env.CC_TEST_PHONES).split(',').map(phoneKey).filter(Boolean);
  if (extra.includes(k)) return true;
  if (testPhoneCheck === null) {
    try { const m = require('./cc-contract-sign'); testPhoneCheck = typeof m.testRecipientOk === 'function' ? m.testRecipientOk : false; }
    catch (e) { testPhoneCheck = false; }
  }
  try { return !!(testPhoneCheck && testPhoneCheck('', phone)); } catch (e) { return false; }
}
function isJunk(name, address, phone) {
  const n = str(name), a = str(address);
  if (!n && !a) return true;
  if (isTestPhone(phone)) return true;
  if (/\btest\b/i.test(n) || /\btest\b/i.test(a)) return true;
  if (/^john\s+smith$/i.test(n) || /^(placeholder|sample|demo|example|unknown|n\/?a|none)$/i.test(n)) return true;
  if (/^(troy|paula)\s+(allister\s+)?thomas$/i.test(n) || /^halima\s+hutchinson$/i.test(n)) return true;
  if (/^\+?1?[\s().-]*\d{3}[\s().-]*\d{3}[\s.-]*\d{4}$/.test(n) && !a) return true; // phone-as-name, no property
  return false;
}
function apptStart(r) { return r.startMs != null && Number(r.startMs) > 0 ? Number(r.startMs) : parseMs(r.startISO || r.startTime); }
function apptEnd(r, start) { const e = r.endMs != null && Number(r.endMs) > 0 ? Number(r.endMs) : parseMs(r.endISO || r.endTime); return e != null ? e : (start != null ? start + 30 * 60000 : null); }
const deadAppt = (r) => ['cancelled', 'canceled', 'invalid', 'deleted'].includes(str(r.status).toLowerCase());
function publicAppt(r) {
  const startMs = apptStart(r);
  const createdMs = parseMs(r.createdAt);
  return {
    id: r.id, name: str(r.name), contactName: str(r.name),
    title: str(r.title) || (r.name ? 'Seller call — ' + r.name : 'Appointment'),
    phone: str(r.phone), address: str(r.address1 || r.address), address1: str(r.address1 || r.address),
    city: str(r.city), state: str(r.state), zip: str(r.postalCode || r.zip),
    market: normalizeMarket(r.market), status: str(r.status) || 'confirmed', source: str(r.source) || 'command-center',
    startMs, endMs: apptEnd(r, startMs),
    startISO: startMs != null ? new Date(startMs).toISOString() : null,
    startTime: startMs != null ? new Date(startMs).toISOString() : null,
    createdAt: createdMs, bookedAt: createdMs ? new Date(createdMs).toISOString() : null,
  };
}

// ---- Exact board scan (Dec 10, 2026 night — Troy: the Pipeline
// warning would not go away and the counts could not be trusted) ----
// Root cause of the persistent "showing the last board that loaded ·
// your list is very large…" line, two stacked defects:
//   1. A hard 6,000-record cap per big store. Enrollments passed it,
//      so every scan was truncated by construction and the counts
//      silently left real leads out (which 6,000 depended on listing
//      order). Small stores had the same shape at 1,000/2,000.
//   2. Up to ~550 record reads in flight at once (100 + 100 on the
//      big stores, 50 on each of seven more), which trips storage
//      rate limits; the storage client then retries each throttled
//      read up to five times with a five-second delay, the 18s
//      Promise.race fired, and the race ABANDONED the scan — no
//      progress was ever saved, so the next load started from zero
//      and timed out the same way, forever. Failed reads also read
//      as null, so even a "successful" scan could drop records with
//      no warning at all, and a failed listing read as an empty store.
// The fix keeps counts exact without re-reading the whole business
// every minute:
//   - No caps anywhere. Every listed record counts; only the New
//     Lead CARD list stays capped (most recent 200, honest total).
//   - The two big stores keep a persistent per-record summary
//     snapshot in cc-deal-stages, validated by the storage etag of
//     each record (the listing carries etags, so an unchanged record
//     is proven unchanged without fetching it). Only new/changed
//     records are read; deleted keys prune out. A summary carries
//     every field buildBoardFrom reads — stage, seals, pricing, lot
//     facts, inbound proof, priced-offer log lines — so counts are
//     derived from the real records, never from index keys alone
//     (the indexes do not carry seals or inbound facts, so key
//     counting could not be exact). Records with no etag (test
//     fakes) are always read fresh and never snapshot-trusted.
//   - One shared read pool (60 in flight total, not per store) so
//     the scan stops tripping rate limits, and a cooperative
//     deadline instead of an abandoning race: when the budget runs
//     out no new reads start, the summaries fetched so far are
//     checkpointed, the last good board is served flagged stale,
//     and the NEXT load resumes with only the records still missing.
//     A cold first scan therefore converges in a load or two instead
//     of timing out forever. Checkpoints also land every few seconds
//     mid-scan, so even a hard function kill keeps the progress.
//   - A listing or record read that fails (the storage client has
//     already retried it) makes the scan incomplete and throws —
//     stale board, honest flag — instead of silently counting a
//     store as empty or a lead as gone. A record whose stored JSON
//     will not parse at all is the one exception: it can never
//     succeed on retry, so it is left out and reported in
//     `truncated`, which keeps the plain warning on screen.
const SNAPSHOT_V = 3; // v3: r15 stale-trio — summaries carry trio only while approved; v2 snapshots may hold stale trio, invalidated
async function listEntries(s, prefix) {
  const r = prefix ? await s.list({ prefix }) : await s.list();
  return ((r && (r.blobs || r.keys)) || [])
    .map((b) => (typeof b === 'string' ? { key: b, etag: '' } : b && b.key ? { key: b.key, etag: str(b.etag) } : null))
    .filter(Boolean);
}
// One record read. Returns the etag of the version actually fetched
// (not the listing's), so an eventually-consistent read can never
// pin an old record under a new etag in the snapshot.
async function readRecord(s, key) {
  if (typeof s.getWithMetadata === 'function') {
    const r = await s.getWithMetadata(key, { type: 'json' });
    if (!r) return { value: null, etag: '' };
    return { value: r.data && typeof r.data === 'object' ? r.data : null, etag: str(r.etag) };
  }
  const v = await s.get(key, { type: 'json' });
  return { value: v && typeof v === 'object' ? v : null, etag: '' };
}
// Snapshot reads fail loud on storage trouble (stale board beats
// overwriting a good snapshot with a partial rescan); only a truly
// unparseable snapshot rebuilds from the records.
async function readSnapshot(s, key) {
  try { return (await readRecord(s, key)).value; }
  catch (e) { if (isParseError(e)) return null; throw e; }
}
const isParseError = (e) => e instanceof SyntaxError || /unexpected token|not valid json/i.test(str(e && e.message));
// Shared pool with a cooperative deadline: work queued past the
// deadline resolves 'skipped' without starting a read.
function makePool(limit, deadline) {
  let active = 0; const queue = [];
  function pump() {
    while (active < limit && queue.length) {
      const job = queue.shift();
      if (Date.now() >= deadline) { job.resolve('skipped'); continue; }
      active++;
      Promise.resolve().then(job.fn).then(job.resolve, job.reject)
        .finally(() => { active--; pump(); });
    }
  }
  return { run: (fn) => new Promise((resolve, reject) => { queue.push({ fn, resolve, reject }); pump(); }) };
}
const FACT_KEYS = ['propertyType', 'propType', 'isLot', 'lotAcres', 'beds', 'bedrooms', 'baths', 'bathrooms', 'sqft'];
function pickKeys(src, keys) {
  const out = {};
  if (src && typeof src === 'object') for (const k of keys) if (src[k] !== undefined) out[k] = src[k];
  return out;
}
function trimPricing(p, approved) {
  // r15 stale-trio: snapshot/index summaries keep lot/house facts
  // always, trio ONLY while approval is verified+fresh+unrevoked.
  if (!p || typeof p !== 'object') return undefined;
  return pickKeys(p, approved ? ['arv', 'mao', 'lao', ...FACT_KEYS] : FACT_KEYS);
}
// Board-ready summaries: exactly the fields buildBoardFrom reads,
// nothing inferred. If buildBoardFrom learns a new field, add it
// here AND bump SNAPSHOT_V.
function summarizeEnrollment(r, key) {
  const out = pickKeys(r, ['key', 'phone', 'name', 'address1', 'address', 'city', 'state', 'postalCode', 'zip',
    'market', 'stage', 'status', 'stub', 'tags', 'dnd', 'sealedAt', 'sealReason', 'dndChannels',
    'lat', 'latitude', 'lng', 'longitude', 'sentAt', 'updatedAt', 'enrolledAt', 'createdAt', ...FACT_KEYS]);
  const p = trimPricing(r.pricing, staleTrio.pricingApprovedOf(r)); if (p && Object.keys(p).length) out.pricing = p;
  if (staleTrio.pricingApprovedOf(r)) { out.pricingVerified = true; out.listingVerified = true; out.pricingProvenance = staleTrio.scrubProvenance(r.pricingProvenance); }
  if (!out.key) out.key = key;
  return out;
}
function summarizeThread(t, key) {
  const out = pickKeys(t, ['key', 'phone', 'name', 'market', 'address1', 'address', 'city', 'state', 'postalCode', 'zip',
    'archived', 'dnd', 'updatedAt', ...FACT_KEYS]);
  const p = trimPricing(t.pricing, false); if (p && Object.keys(p).length) out.pricing = p; // thread trio has no evidence: never carried
  if (!out.key) out.key = key;
  // Inbound proof + its newest time are all the board reads from the
  // messages; message bodies never enter the snapshot.
  const inbound = (Array.isArray(t.messages) ? t.messages : []).filter((m) => m && m.dir === 'in');
  out.messages = inbound.length ? [{ dir: 'in', at: Math.max(...inbound.map((m) => Number(m.at) || 0)) }] : [];
  const priced = (Array.isArray(t.botLog) ? t.botLog : [])
    .filter((e) => e && e.type === 'bot-local' && str(e.decision) === 'bot-local: priced-offer')
    .map((e) => ({ at: e.at, type: e.type, decision: e.decision }));
  if (priced.length) out.botLog = priced;
  return out;
}

async function loadRecords(event) {
  const deadline = Date.now() + scanBudgetMs;
  const pool = makePool(SCAN_CONCURRENCY, deadline);
  const enrollS = makeStore('cc-enrollments', event);
  const convS = makeStore('cc-conversations', event);
  const apptS = makeStore('cc-appointments', event);
  const signS = makeStore('cc-contract-signing', event);
  const trackS = makeStore('closing-tracker', event);
  const stageS = makeStore('cc-deal-stages', event);
  const emailS = makeStore('cc-email-loi-log', event);
  const mailS = makeStore('direct-mail-log', event);
  const offersS = makeStore('cc-offers', event);
  // Listings are the truth for the big stores (an index key with no
  // record behind it is a deleted lead, and reading the two big
  // index documents just to union their keys in was pure delay).
  // Appointments and the tracker keep their index-of-ids shape.
  const [enrollList, threadList, apptIdx, docList, trackIdx, overridesDoc, emailList, mailList, offerList, enrollSnap, threadSnap] =
    await Promise.all([
      listEntries(enrollS), listEntries(convS),
      readRecord(apptS, 'index').then((r) => r.value),
      listEntries(signS, 'doc-'),
      readRecord(trackS, 'deal:index').then((r) => r.value),
      readRecord(stageS, 'overrides').then((r) => r.value),
      listEntries(emailS, 'sends/'), listEntries(mailS, 'sends/'), listEntries(offersS, 'offer:'),
      readSnapshot(stageS, 'board-scan-enrollments'), readSnapshot(stageS, 'board-scan-threads'),
    ]);
  const truncated = {};
  let unreadable = 0, failed = 0, settled = 0;
  const tasks = [];
  const queue = (fn) => tasks.push(pool.run(fn).then((r) => { settled++; return r; }));

  function bigStore(label, s, listed, snap, snapKey, summarize) {
    const entries = listed.filter((e) => /^\d{10,11}$/.test(e.key));
    const saved = (snap && snap.v === SNAPSHOT_V && snap.records && typeof snap.records === 'object') ? snap.records : {};
    const plan = { label, snapKey, records: new Map(), snapRecords: {}, dirty: Object.keys(saved).length !== entries.length };
    for (const e of entries) {
      const hit = e.etag && saved[e.key];
      if (hit && hit.e === e.etag && hit.r && typeof hit.r === 'object') {
        plan.records.set(e.key, hit.r); plan.snapRecords[e.key] = hit; continue;
      }
      queue(async () => {
        let r;
        try { r = await readRecord(s, e.key); }
        catch (err) {
          if (isParseError(err)) { unreadable++; return 'unreadable'; }
          try { r = await readRecord(s, e.key); } /* one retry: a single throttled read must not 503 the board */
          catch (err2) { if (isParseError(err2)) { unreadable++; return 'unreadable'; } failed++; return 'failed'; }
        }
        if (!r.value) { plan.dirty = true; return 'gone'; } // deleted between listing and read
        const summary = summarize(r.value, e.key);
        plan.records.set(e.key, summary);
        const etag = r.etag || e.etag;
        if (etag) plan.snapRecords[e.key] = { e: etag, r: summary };
        plan.dirty = true;
        return 'ok';
      });
    }
    return plan;
  }
  function smallStore(s, keys) {
    const out = [];
    for (const k of [...new Set(keys)]) {
      queue(async () => {
        let r;
        try { r = await readRecord(s, k); }
        catch (err) {
          if (isParseError(err)) { unreadable++; return 'unreadable'; }
          try { r = await readRecord(s, k); }
          catch (err2) { if (isParseError(err2)) { unreadable++; return 'unreadable'; } failed++; return 'failed'; }
        }
        if (r.value) out.push(r.value);
        return 'ok';
      });
    }
    return out;
  }
  /* Round4: small stores first — queued after ~30k big-store reads
     they were first skipped/failed at the deadline every scan. */
  const appointments = smallStore(apptS, ((apptIdx && Array.isArray(apptIdx.ids)) ? apptIdx.ids : [])
    .map((id) => (String(id).startsWith('appt-') ? String(id) : 'appt-' + id)));
  const docs = smallStore(signS, docList.map((e) => e.key));
  const tracker = smallStore(trackS, ((trackIdx && Array.isArray(trackIdx.ids)) ? trackIdx.ids : []).map((id) => 'deal:' + id));
  const emailLoi = smallStore(emailS, emailList.map((e) => e.key));
  const mailLoi = smallStore(mailS, mailList.map((e) => e.key));
  const ccOffers = smallStore(offersS, offerList.map((e) => e.key));
  const enrollPlan = bigStore('enrollments', enrollS, enrollList, enrollSnap, 'board-scan-enrollments', summarizeEnrollment);
  const threadPlan = bigStore('threads', convS, threadList, threadSnap, 'board-scan-threads', summarizeThread);

  let saving = null;
  async function checkpoint() {
    if (saving) return saving;
    saving = (async () => {
      for (const plan of [enrollPlan, threadPlan]) {
        if (!plan.dirty || !Object.keys(plan.snapRecords).length) continue;
        plan.dirty = false;
        try {
          /* Round4: merge, never whole-snapshot overwrite — concurrent
             instances checkpointing only their own subset regressed
             each other's progress and the scan never converged. */
          const existing = await readSnapshot(stageS, plan.snapKey).catch(() => null);
          const merged = Object.assign({}, (existing && existing.records) || {}, plan.snapRecords);
          await writeJson(stageS, plan.snapKey, { v: SNAPSHOT_V, at: Date.now(), records: merged });
          plan.snapRecords = merged;
        } catch (e) { plan.dirty = true; console.warn('[cc-pipeline] checkpoint write failed', plan.snapKey, e && e.message); }
      }
    })().finally(() => { saving = null; });
    return saving;
  }
  const ticker = setInterval(() => { checkpoint(); }, 6000);
  let results = [];
  try {
    // In-flight reads get a short grace past the budget; a read stuck
    // in storage-client retries must not hold the response hostage —
    // its record simply stays missing and the next load resumes it.
    let graceTimer;
    try {
      results = await Promise.race([
        Promise.all(tasks),
        new Promise((r) => { graceTimer = setTimeout(() => r(null), Math.max(0, deadline - Date.now()) + SCAN_GRACE_MS); }),
      ]) || [];
    } finally { clearTimeout(graceTimer); }
  } finally { clearInterval(ticker); }
  await checkpoint();
  const skipped = results.filter((r) => r === 'skipped').length + (tasks.length - settled);
  if (failed || skipped > 0) {
    throw new Error('pipeline scan incomplete (skipped=' + skipped + ' failed=' + failed +
      ' settled=' + settled + '/' + tasks.length +
      ' enroll=' + enrollPlan.records.size + ' threads=' + threadPlan.records.size +
      '; progress saved, next load resumes)');
  }
  if (unreadable) truncated.unreadable = unreadable;
  return {
    enrollments: [...enrollPlan.records.values()], threads: [...threadPlan.records.values()],
    truncated, appointments, docs, tracker, emailLoi, mailLoi, ccOffers,
    overrides: (overridesDoc && overridesDoc.overrides) || {},
  };
}

function buildBoardFrom(data, nowMs) {
  const today = etDate(nowMs);
  const deals = new Map();      // id -> deal
  const byPhone = new Map(), byAddr = new Map();
  function register(d) {
    deals.set(d.id, d);
    const pk = phoneKey(d.phone); if (pk) byPhone.set(pk, d);
    const ak = addrKey(d.address); if (ak && !byAddr.has(ak)) byAddr.set(ak, d);
    return d;
  }
  function find(phone, address) {
    const pk = phoneKey(phone);
    if (pk && byPhone.has(pk)) return byPhone.get(pk);
    const ak = addrKey(address);
    return ak ? byAddr.get(ak) || null : null;
  }
  function ensure(phone, address, seed) {
    let d = find(phone, address);
    if (d) {
      if (!d.phone && phone) { d.phone = str(phone); const pk = phoneKey(phone); if (pk) byPhone.set(pk, d); }
      if (!d.address && address) { d.address = str(address); const ak = addrKey(address); if (ak && !byAddr.has(ak)) byAddr.set(ak, d); }
      // Missing facts only — a deal first seen through a thin record
      // (an appointment with no enrollment, say) still picks up the
      // lot/house facts when a fuller record reaches it, and a fact
      // already on the deal is never overwritten by a later seed.
      for (const k of ['name', 'city', 'state', 'zip', 'market', 'arv', 'mao', 'lao', 'lat', 'lng',
        'propertyType', 'isLot', 'lotAcres', 'beds', 'baths', 'sqft']) if (!d[k] && seed && seed[k]) d[k] = seed[k];
      return d;
    }
    const pk = phoneKey(phone), ak = addrKey(address);
    d = {
      id: pk || (ak ? 'addr:' + ak : 'rec:' + deals.size),
      phone: str(phone), name: '', address: str(address), city: '', state: '', zip: '', market: '',
      stageId: null, lastActivityAt: null, source: '', ...(seed || {}),
    };
    if (!d.address) d.address = str(address);
    return register(d);
  }
  function raise(d, stageId, source, at, extra) {
    if (extra) for (const [k, v] of Object.entries(extra)) if (v != null && v !== '') d[k] = v;
    if (at && (!d.lastActivityAt || at > d.lastActivityAt)) d.lastActivityAt = at;
    if (!d.stageId || RANK[stageId] > RANK[d.stageId]) { d.stageId = stageId; d.source = source; }
  }
  const threadByKey = new Map();
  for (const t of data.threads) { const k = phoneKey(t.phone) || str(t.key); if (k) threadByKey.set(k, t); }

  // Enrollments = identity + pricing; stage decided below.
  const enrollByKey = new Map();
  for (const r of data.enrollments) {
    const k = phoneKey(r.phone) || str(r.key); if (k) enrollByKey.set(k, r);
  }
  function seedFrom(rec, thread) {
    const p = (rec && rec.pricing) || {};
    // Lot/house facts ride the board whenever a real record carries
    // them (Dec 10, 2026): the Command Center lot sheet reads
    // propertyType/isLot/lotAcres off the deal, and without them a
    // vacant lot with a lot value already on file read as a house
    // (ARV label, house repairs) until Check value re-ran comps.
    // Real stored fields ONLY, enrollment first, then its pricing
    // block, then the thread — nothing is inferred from an address,
    // a price or missing beds, and an absent fact stays absent.
    // `type` is deliberately NOT read: on an enrollment it is the
    // contact type (cc-conversations-api contactType), not the
    // property. bedrooms/bathrooms/propType are the lead record's
    // own other spellings (index.html lead facts).
    const bags = [rec, p, thread, (thread && thread.pricing) || null]
      .filter((b) => b && typeof b === 'object');
    const fact = (...keys) => {
      for (const b of bags) for (const k of keys) if (b[k] != null && b[k] !== '') return b[k];
      return null;
    };
    const propertyType = str(fact('propertyType', 'propType'));
    const lotAcres = num(fact('lotAcres'));
    const beds = num(fact('beds', 'bedrooms'));
    const baths = num(fact('baths', 'bathrooms'));
    const sqft = num(fact('sqft'));
    return {
      name: str(rec && rec.name) || str(thread && thread.name),
      city: str(rec && rec.city) || str(thread && thread.city),
      state: str(rec && rec.state) || str(thread && thread.state),
      zip: str(rec && (rec.postalCode || rec.zip)) || str(thread && (thread.postalCode || thread.zip)),
      market: normalizeMarket((rec && rec.market) || (thread && thread.market)),
      // r15 stale-trio: board trio only from an approved record;
      // expired/revoked/SCREEN stored numbers never seed a deal.
      ...(staleTrio.pricingApprovedOf(rec) && num(p.arv) ? { arv: num(p.arv) } : {}),
      ...(staleTrio.pricingApprovedOf(rec) && num(p.mao) ? { mao: num(p.mao) } : {}),
      ...(staleTrio.pricingApprovedOf(rec) && num(p.lao) ? { lao: num(p.lao) } : {}),
      ...(propertyType ? { propertyType } : {}),
      ...(bags.some((b) => b.isLot === true) ? { isLot: true } : {}),
      ...(lotAcres ? { lotAcres } : {}),
      ...(beds ? { beds } : {}),
      ...(baths ? { baths } : {}),
      ...(sqft ? { sqft } : {}),
      ...(rec && (rec.lat ?? rec.latitude) != null && Number.isFinite(Number(rec.lat ?? rec.latitude)) ? { lat: Number(rec.lat ?? rec.latitude) } : {}),
      ...(rec && (rec.lng ?? rec.longitude) != null && Number.isFinite(Number(rec.lng ?? rec.longitude)) ? { lng: Number(rec.lng ?? rec.longitude) } : {}),
    };
  }
  // Replied + new leads first (identity), higher stages raise them.
  const repliedKeys = new Set();
  for (const t of data.threads) {
    const msgs = Array.isArray(t.messages) ? t.messages : [];
    const inbound = msgs.filter((m) => m && m.dir === 'in');
    if (!inbound.length || t.archived === true) continue;
    const k = phoneKey(t.phone) || str(t.key);
    const rec = enrollByKey.get(k) || null;
    if (isSealed(rec, t)) continue;
    const address = str(rec && (rec.address1 || rec.address)) || str(t.address1 || t.address);
    const name = str(rec && rec.name) || str(t.name);
    if (isJunk(name, address, t.phone)) continue;
    const market = normalizeMarket((rec && rec.market) || t.market);
    if (INACTIVE.has(market)) continue;
    repliedKeys.add(k);
    const d = ensure(t.phone, address, seedFrom(rec, t));
    d.threadId = k;
    raise(d, 'replied', 'thread-inbound', Math.max(...inbound.map((m) => Number(m.at) || 0), Number(t.updatedAt) || 0) || null);
  }
  for (const r of data.enrollments) {
    const stage = str(r.stage || r.status).toLowerCase();
    if (!['queued', 'sent', 'ended-already-texted'].includes(stage) || r.stub === true) continue;
    const k = phoneKey(r.phone) || str(r.key);
    if (repliedKeys.has(k)) continue;
    const t = threadByKey.get(k) || null;
    if (t && (t.messages || []).some((m) => m && m.dir === 'in')) continue; // replied but sealed/inactive: not new
    if (isSealed(r, t)) continue;
    const address = str(r.address1 || r.address);
    if (isJunk(r.name, address, r.phone)) continue;
    if (INACTIVE.has(normalizeMarket(r.market))) continue;
    const d = ensure(r.phone, address, seedFrom(r, t));
    if (t) d.threadId = k;
    raise(d, 'new-lead', stage === 'queued' ? 'enrolled' : 'texted',
      parseMs(r.sentAt) || parseMs(r.updatedAt) || parseMs(r.enrolledAt) || parseMs(r.createdAt));
  }
  // Sealed sellers (opted out / listed / sold / DND) never resurrect
  // through a later pass: a booking made before the seal must not
  // reappear as Appointment Set (Troy would call an opted-out seller),
  // same rule the offer pass already applied. Signed-contract and
  // closed passes below still show — that deal exists whatever the
  // marketing seal says.
  const sealedPhones = new Set(), sealedAddrs = new Set();
  for (const r of data.enrollments) if (isSealed(r, threadByKey.get(phoneKey(r.phone) || str(r.key)))) {
    if (phoneKey(r.phone)) sealedPhones.add(phoneKey(r.phone));
    if (addrKey(r.address1 || r.address)) sealedAddrs.add(addrKey(r.address1 || r.address));
  }
  for (const t of data.threads) if (t.dnd === true && phoneKey(t.phone)) sealedPhones.add(phoneKey(t.phone));
  // Appointments (CC store only). Missing endMs never drops a call.
  const liveAppts = data.appointments.filter((r) => r && !deadAppt(r) && apptStart(r) != null && !isJunk(r.name, r.address1 || r.address, r.phone));
  for (const r of liveAppts) {
    const start = apptStart(r);
    if (etDate(start) < today) continue; // past calls keep their derived stage
    if ((phoneKey(r.phone) && sealedPhones.has(phoneKey(r.phone))) ||
        (addrKey(r.address1 || r.address) && sealedAddrs.has(addrKey(r.address1 || r.address)))) continue;
    const rec = enrollByKey.get(phoneKey(r.phone)) || null;
    const seed = seedFrom(rec, threadByKey.get(phoneKey(r.phone)));
    const d = ensure(r.phone, r.address1 || r.address || (rec && (rec.address1 || rec.address)),
      { ...seed, name: str(r.name) || seed.name, city: str(r.city) || seed.city, state: str(r.state) || seed.state, zip: str(r.postalCode || r.zip) || seed.zip, market: normalizeMarket(r.market) || seed.market });
    if (phoneKey(r.phone) && threadByKey.has(phoneKey(r.phone))) d.threadId = phoneKey(r.phone);
    raise(d, 'appointment-set', 'cc-appointment', parseMs(r.createdAt) || start, { appointmentAt: start, appointmentId: r.id });
  }
  // Proven offer sends only — structured records, never message text.
  // A seller sealed since (opted out / listed / sold) does not come
  // back as Offer Made; Troy's manual move is applied last and wins
  // for any deal still on the board. (sealedPhones/sealedAddrs are
  // computed above the appointments pass.)
  const offers = [
    // cc-offers stamps: the bot's priced-offer text (exact verified
    // amount, written after the send) and Command Center offer sends
    // recorded through record-offer. One record per seller already.
    ...(data.ccOffers || []).filter((e) => e && e.kind === 'offer-sent' && num(e.amount))
      .map((e) => ({ name: e.name, phone: e.phone, address: e.address, city: e.city, state: e.state, zip: e.zip,
        market: e.market, price: num(e.amount), at: parseMs(e.sentAt), source: str(e.source) || 'offer-sms' })),
    ...data.emailLoi.filter((e) => e.mode === 'live' && e.status === 'sent' && e.testOnly !== true)
      .map((e) => ({ name: e.ownerName, address: e.propertyAddress, price: num(e.offerAmount), at: parseMs(e.date), contactId: e.contactId, source: 'loi-email' })),
    ...data.mailLoi.filter((e) => e.live === true && e.kind === 'loi')
      .map((e) => ({ name: e.ownerName || '', address: e.propertyAddress, price: num(e.offerAmount), at: parseMs(e.date), contactId: e.contactId, source: 'loi-mail' })),
    // Older bot priced offers, before the stamp existed: cc-bot-hook
    // logs the handler outcome on the thread, and 'priced-offer' is
    // returned only after that text really sent (a failed send logs
    // 'send-failed'). Proof of the send, no amount — the amount is
    // never parsed out of the message text.
    ...data.threads.filter((t) => t.archived !== true && Array.isArray(t.botLog)).flatMap((t) =>
      t.botLog.filter((e) => e && e.type === 'bot-local' && str(e.decision) === 'bot-local: priced-offer')
        .map((e) => ({ name: t.name, phone: t.phone, address: '', market: t.market, price: null,
          at: Number(e.at) || null, source: 'bot-priced-offer' }))),
  ].sort((a, b) => (a.at || 0) - (b.at || 0)); // latest amount wins
  for (const o of offers) {
    const phone = phoneKey(o.phone) ? o.phone : (phoneKey(o.contactId) ? o.contactId : '');
    const rec = phone ? enrollByKey.get(phoneKey(phone)) || null : null;
    const address = str(o.address) || str(rec && (rec.address1 || rec.address));
    if (isJunk(o.name || (rec && rec.name), address, phone)) continue;
    if ((phone && sealedPhones.has(phoneKey(phone))) || (addrKey(address) && sealedAddrs.has(addrKey(address)))) continue;
    const t = phone ? threadByKey.get(phoneKey(phone)) || null : null;
    const seed = seedFrom(rec, t);
    const d = ensure(phone, address, { ...seed,
      name: str(o.name) || seed.name,
      city: str(o.city) || seed.city, state: str(o.state) || seed.state,
      zip: str(o.zip) || seed.zip,
      market: normalizeMarket(o.market) || seed.market });
    if (t) d.threadId = phoneKey(phone);
    raise(d, 'offer-made', o.source, o.at, { price: o.price, offerAmount: o.price, offerAt: o.at || undefined });
  }
  // Signed purchase contracts only — every seller, never TEST.
  for (const doc of data.docs) {
    if (doc.test === true || str(doc.kind || 'purchase') !== 'purchase') continue;
    const sellers = (doc.signers || []).filter((s) => s.role === 'seller1' || s.role === 'seller2');
    if (!sellers.length || !sellers.every((s) => s.status === 'signed')) continue;
    const name = str(sellers[0].name);
    if (isJunk(name, doc.propertyAddress, doc.recipientPhone)) continue;
    const d = ensure(doc.recipientPhone, doc.propertyAddress, { name, market: normalizeMarket(doc.market) });
    raise(d, 'under-contract', 'signed-contract',
      Math.max(...sellers.map((s) => parseMs(s.signedAt) || 0), parseMs(doc.updatedAt) || 0) || null,
      { price: num(doc.price), contractId: doc.id });
  }
  // Closing tracker closed only (no phone on tracker records).
  for (const r of data.tracker) {
    if (str(r.status).toLowerCase() !== 'closed') continue;
    if (isJunk(r.seller, r.address, '')) continue;
    const d = ensure('', r.address, { name: str(r.seller), city: str(r.city), state: str(r.state), zip: str(r.zip), market: normalizeMarket(r.market) });
    raise(d, 'closed', 'closing-tracker', parseMs(r.closingDate) || parseMs(r.updatedAt),
      { price: num(r.contractPrice), contractPrice: num(r.contractPrice), trackerId: r.id });
  }
  // Manual overrides win.
  for (const [key, o] of Object.entries(data.overrides || {})) {
    if (!o || RANK[o.stageId] == null) continue;
    const d = deals.get(key) || byPhone.get(phoneKey(key)) || byAddr.get(key.replace(/^addr:/, '')) || null;
    if (!d) continue;
    d.stageId = o.stageId; d.source = 'manual'; d.manualAt = o.at || null;
  }
  const all = [...deals.values()].filter((d) => d.stageId);
  for (const d of all) d.stage = (STAGES.find((s) => s.id === d.stageId) || {}).label || d.stageId;
  const byStage = {}, byMarket = {};
  STAGES.forEach((s) => { byStage[s.id] = 0; });
  const blankStages = () => Object.fromEntries(STAGES.map((x) => [x.id, 0]));
  ACTIVE_MARKETS.forEach((m) => { byMarket[m.id] = { total: 0, byStage: blankStages() }; });
  for (const d of all) {
    byStage[d.stageId]++;
    const m = d.market || 'unknown';
    if (!byMarket[m]) byMarket[m] = { total: 0, byStage: blankStages() };
    byMarket[m].total++; byMarket[m].byStage[d.stageId]++;
  }
  const sorted = all.slice().sort((a, b) => (b.lastActivityAt || 0) - (a.lastActivityAt || 0));
  const shown = [], newLeads = sorted.filter((d) => d.stageId === 'new-lead');
  for (const d of sorted) if (d.stageId !== 'new-lead') shown.push(d);
  shown.push(...newLeads.slice(0, NEW_LEAD_CAP));
  const booked = liveAppts.filter((r) => { const c = parseMs(r.createdAt); return c && etDate(c) === today; })
    .sort((a, b) => parseMs(a.createdAt) - parseMs(b.createdAt)).map(publicAppt);
  const happening = liveAppts.filter((r) => etDate(apptStart(r)) === today)
    .sort((a, b) => apptStart(a) - apptStart(b)).map(publicAppt);
  const closedDeals = all.filter((d) => d.stageId === 'closed');
  const uc = all.filter((d) => d.stageId === 'under-contract');
  return {
    ok: true, staleTrioCleared: true, updatedAt: new Date(nowMs).toISOString(), dateEt: today, source: 'command-center',
    markets: ACTIVE_MARKETS, stages: STAGES, deals: shown,
    counts: { total: all.length, byStage, byMarket, newLeadShown: Math.min(newLeads.length, NEW_LEAD_CAP), newLeadTotal: newLeads.length },
    bookedToday: { count: booked.length, names: booked.map((a) => a.name).filter(Boolean), appointments: booked },
    todayAppointments: happening,
    closed: { count: closedDeals.length, volume: closedDeals.reduce((n, d) => n + (num(d.contractPrice ?? d.price) || 0), 0), names: closedDeals.map((d) => d.name).filter(Boolean) },
    underContract: { count: uc.length, names: uc.map((d) => d.name).filter(Boolean) },
    ...(data.truncated && Object.keys(data.truncated).length ? { truncated: data.truncated } : {}),
  };
}

async function buildBoard(event, opts) {
  const nowMs = nowFn();
  if (!(opts && opts.fresh) && memCache && nowMs - memCache.at < CACHE_MS) return { ...memCache.payload, cached: true };
  const stageS = makeStore('cc-deal-stages', event);
  if (!(opts && opts.fresh)) {
    const c = await readJson(stageS, 'board-cache');
    if (c && c.payload && c.payload.staleTrioCleared === true && nowMs - c.at < CACHE_MS && c.payload.dateEt === etDate(nowMs)) { memCache = c; return { ...c.payload, cached: true }; } // pre-r15 cache may hold stale trio: never serve
  }
  if (!storeFactory) {
    // First signed-in board load also runs the one-time legacy
    // appointment import (cc-appointments; flagged, throttled).
    try { await require('./cc-appointments').importLegacyAppointmentsOnce(event); } catch (e) {}
  }
  let payload;
  const genAtStart = boardGen;
  try {
    // One scan per warm instance: the Dashboard strip, Pipeline and
    // KPI asking at once share it instead of tripling the read load.
    // loadRecords owns its own deadline and checkpoints progress, so
    // an incomplete scan throws here with the next load set up to
    // resume — never an abandoned race that restarts from zero.
    if (!scanInFlight) {
      scanInFlight = loadRecords(event).then((d) => buildBoardFrom(d, nowMs))
        .finally(() => { scanInFlight = null; });
    }
    payload = await scanInFlight;
  } catch (e) {
    const c = memCache || await readJson(stageS, 'board-cache');
    if (c && c.payload) {
      const payload = c.payload.staleTrioCleared === true ? c.payload
        : { ...c.payload, deals: (c.payload.deals || []).map((d) => { const x = { ...d }; delete x.arv; delete x.mao; delete x.lao; return x; }) };
      return { ...payload, stale: true, staleReason: String(e.message || e).slice(0, 120) };
    }
    throw e;
  }
  if (boardGen !== genAtStart) {
    // A move/offer landed while this scan ran: this payload predates
    // it. Never cache it as fresh (reload would show the old stage
    // for up to CACHE_MS after a confirmed move) — rebuild once.
    return buildBoard(event, { fresh: true });
  }
  memCache = { at: nowMs, payload };
  try { await writeJson(stageS, 'board-cache', memCache); } catch (e) { console.warn('[cc-pipeline] board-cache write failed', e && e.message); }
  return payload;
}
// Small-store guard for follow-ups: signed/closed/manual-blocked
// phone keys + address keys, without scanning the whole board.
async function blockingDeals(event, factory) {
  const save = storeFactory; if (factory) storeFactory = factory;
  try {
    const signS = makeStore('cc-contract-signing', event);
    const trackS = makeStore('closing-tracker', event);
    const [docKeys, dealIdx, ov] = await Promise.all([
      listKeys(signS, 'doc-'), readJson(trackS, 'deal:index'), readJson(makeStore('cc-deal-stages', event), 'overrides')]);
    const docs = (await pmap(docKeys, 50, (k) => readJson(signS, k))).filter(Boolean);
    const tracker = (await pmap(((dealIdx && dealIdx.ids) || []), 50, (id) => readJson(trackS, 'deal:' + id))).filter(Boolean);
    const phones = new Set(), addresses = new Set();
    for (const doc of docs) {
      if (doc.test === true || str(doc.kind || 'purchase') !== 'purchase') continue;
      const sellers = (doc.signers || []).filter((s) => s.role === 'seller1' || s.role === 'seller2');
      if (!sellers.length || !sellers.every((s) => s.status === 'signed')) continue;
      if (phoneKey(doc.recipientPhone)) phones.add(phoneKey(doc.recipientPhone));
      if (addrKey(doc.propertyAddress)) addresses.add(addrKey(doc.propertyAddress));
    }
    for (const r of tracker) if (['closed', 'under contract', 'closing'].includes(str(r.status).toLowerCase()) && addrKey(r.address)) addresses.add(addrKey(r.address));
    for (const [k, o] of Object.entries((ov && ov.overrides) || {})) {
      if (!o || !['under-contract', 'closed'].includes(o.stageId)) continue;
      if (phoneKey(k)) phones.add(phoneKey(k)); else if (k.startsWith('addr:')) addresses.add(k.slice(5));
    }
    return { phones, addresses };
  } finally { storeFactory = save; }
}

const JSON_HEADERS = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' };
const json = (s, o) => ({ statusCode: s, headers: JSON_HEADERS, body: JSON.stringify(o) });
// The board is already a 60s server cache; letting Troy's own browser
// keep it 20s (private — his login only) makes page-to-page hops
// instant. Refresh asks for fresh=1, a different URL, never cached.
// Credit diet: 60s browser hold + ETag on the board's own updatedAt,
// so a poll that lands on the same cached board costs a 304 with no
// body instead of re-sending the whole deal list. fresh=1 unchanged.
const jsonBoard = (o, fresh, event) => {
  if (fresh) return json(200, o);
  const etag = '"board-' + String(o.updatedAt || '') + (o.stale ? '-stale' : '') + '"';
  const h = (event && event.headers) || {};
  const headers = { 'Content-Type': 'application/json', 'Cache-Control': 'private, max-age=60, must-revalidate', ETag: etag };
  if ((h['if-none-match'] || h['If-None-Match'] || '') === etag) return { statusCode: 304, headers, body: '' };
  return { statusCode: 200, headers, body: JSON.stringify(o) };
};
exports.handler = async (event) => {
  try {
    if (event.httpMethod === 'OPTIONS') return json(200, {});
    const tier = ccAuth.authTier(event);
    if (tier !== 'full') return json(tier === 'irish' ? 403 : 401, { error: tier === 'irish' ? 'Calling access only.' : 'Not signed in — open the dashboard and sign in first.' });
    const params = event.queryStringParameters || {};
    let body = {};
    if (event.body) { try { body = JSON.parse(event.body); } catch (e) { return json(400, { error: 'Bad JSON body.' }); } }
    const action = params.action || body.action || 'board';
    if (action === 'board') return jsonBoard(await buildBoard(event, { fresh: params.fresh === '1' }), params.fresh === '1', event);
    if (action === 'record-offer') {
      // A Command Center offer send that carries its amount stamps
      // itself here (full login only, same gate as the board). This
      // records an offer that already went out — it sends nothing.
      // cc-offer-stamp refuses anything without a real amount and a
      // seller identity, and dedupes a repeat of the same send.
      const stamp = require('./cc-offer-stamp');
      if (storeFactory) stamp._test.setStoreFactory(storeFactory);
      const out = await stamp.recordOffer(event, {
        phone: body.phone, name: body.name, address: body.address,
        city: body.city, state: body.state, zip: body.zip, market: body.market,
        amount: body.amount != null ? body.amount : body.offerAmount,
        channel: body.channel || 'sms', sentAt: body.sentAt,
        source: str(body.source) || 'command-center-offer',
      });
      if (!out.ok) return json(400, { error: 'That offer could not be recorded (' + (out.reason || 'unknown') + ').' });
      /* Round4: never null the stale board — a write invalidates
         freshness (at:0) but the last good payload must survive
         to serve stale when the next scan cannot finish. */
      boardGen++;
      if (memCache && memCache.payload) memCache = { at: 0, payload: memCache.payload };
      try { const bs = makeStore('cc-deal-stages', event); const old = await readJson(bs, 'board-cache');
        await writeJson(bs, 'board-cache', { at: 0, payload: (old && old.payload) || (memCache && memCache.payload) || null }); } catch (e) { console.warn('[cc-pipeline] board-cache invalidate failed', e && e.message); }
      return json(200, { ok: true, key: out.key, deduped: !!out.deduped });
    }
    if (action === 'move') {
      const stageId = str(body.stageId || body.stage);
      const key = phoneKey(body.phone) || str(body.dealId || body.id);
      if (!key) return json(400, { error: 'dealId or phone is required.' });
      if (stageId !== 'auto' && RANK[stageId] == null) return json(400, { error: 'Unknown stageId: ' + stageId });
      const s = makeStore('cc-deal-stages', event);
      /* Strict + conditional: readJson swallowing a storage error
         into null here overwrote EVERY manual move with a one-entry
         doc; a blind RMW race did the same to a concurrent move.
         Re-read on a lost CAS race instead. */
      let wrote = false;
      for (let attempt = 0; attempt < 4 && !wrote; attempt++) {
        const meta = await readRecord(s, 'overrides');
        const doc = meta.value || { overrides: {} };
        if (!doc.overrides || typeof doc.overrides !== 'object') doc.overrides = {};
        if (stageId === 'auto') delete doc.overrides[key];
        else doc.overrides[key] = { stageId, at: nowFn(), by: ccAuth.userId ? ccAuth.userId(event) : 'troy' };
        doc.updatedAt = nowFn();
        if (!meta.etag) { await writeJson(s, 'overrides', doc); wrote = true; }
        else {
          const r = await s.set('overrides', JSON.stringify(doc), { contentType: 'application/json', onlyIfMatch: meta.etag });
          wrote = !(r && r.modified === false);
        }
      }
      if (!wrote) return json(503, { error: 'Pipeline stages changed under this move — try again.' });
      boardGen++;
      if (memCache && memCache.payload) memCache = { at: 0, payload: memCache.payload };
      try { const old = await readJson(s, 'board-cache');
        await writeJson(s, 'board-cache', { at: 0, payload: (old && old.payload) || (memCache && memCache.payload) || null }); } catch (e) { console.warn('[cc-pipeline] board-cache invalidate failed', e && e.message); }
      return json(200, { ok: true, dealId: key, stageId });
    }
    return json(400, { error: 'Unknown action.' });
  } catch (e) {
    return json(503, { error: 'Pipeline storage is not ready yet', detail: String((e && e.message) || e).slice(0, 200) });
  }
};
module.exports = { handler: exports.handler, buildBoard, buildBoardFrom, blockingDeals, addrKey, phoneKey, STAGES, ACTIVE_MARKETS };
module.exports._test = {
  setStoreFactory(fn) { storeFactory = fn || null; memCache = null; },
  setNow(fn) { nowFn = fn || (() => Date.now()); memCache = null; },
  parseMs, etDate, isJunk, normalizeMarket, publicAppt, loadRecords, summarizeEnrollment, summarizeThread, trimPricing, SNAPSHOT_V,
  setScanBudgetMs(ms) { scanBudgetMs = ms == null ? 18000 : ms; },
};
