/* cc-data.js — Command Center data proxy for HighLevel.
   Provides live CRM data for command-center.html:
   GET /.netlify/functions/cc-data?action=overview
   Returns: sellerReplies, bookedToday, underContract, newLeads (top 9,
   hottest first), closedCount, closedVolume (GROSS closed volume — not
   profit), closeRate + closeRateCapped (closed ÷ fetched opps), and
   per-source errors. Overview responses are cached in-memory for 120s
   (keyed per client). Read-only.
   GET /.netlify/functions/cc-data?action=oppCounts
   Lightweight totals read (Nov 28, 2026) — THE single totals source
   for the Pipeline board + KPI snapshot: global total + per-pipeline
   totals + unassigned (opps in no listed pipeline). One page-0 per
   pipeline + one unfiltered page-0, all in parallel; no rows, no
   enrichment. Live-reconciled Nov 28: global 12,917 = Lead 12,914 +
   Acquisitions 3 — the sweep's "12,914 vs 12,917" was the Lead-only
   figure read as a competing global total.
   GET /.netlify/functions/cc-data?action=getOpportunities
   Full pipeline board feed (Nov 27): every pipeline + stage from HL
   (including empty stages), every fetched opportunity with stage name
   resolved, value, contact id + phone, pipeline, created/updated
   dates, per-pipeline total/fetched/capped, and phone-enrichment
   counts. Optional ?pipeline=<id> narrows to one pipeline. Same 120s
   cache. The location holds 12,917 opps vs a 20-page (2,000-opp)
   per-call cap — the response labels the boundary, never pretends
   the slice is the whole pipeline; `total` is the GLOBAL total from
   the same oppCounts read, with `pipelineTotal` + `unassigned`
   breaking it down. Read-only.
   PER-CLIENT (Nov 11): location/calendar/token resolve per request
   from the client config (lib-client.js) — Troy's ids are the fallback
   ONLY for Troy's own domains. Unknown subdomains get NO data (honest
   400), never Troy's feed.
   PAGINATION (Nov 11): /opportunities/search is paged with the
   documented `page` param (0-indexed, 100/call, up to 10 pages =
   1,000 opps). closeRateCapped is true whenever HL's `total` exceeds
   what was fetched; the page labels the fetched count.
   SPEED (Nov 11): stage map fetched in parallel with page 0 and
   cached 10 min; contact enrichment capped at 100 leads with 20 in
   flight (was: every lead, sequential chunks of 10). */
'use strict';

const { resolveClient, resolveClientData, LEGACY_TROY_LOCATION_ID, LEGACY_TROY_CALENDAR_ID } = require('./lib-client');
const { getOverride } = require('./lib-client-status');

const HL_API_BASE = 'https://services.leadconnectorhq.com';
// Per-endpoint API versions, matching the working bot code (src/config.js).
// Conversations + Calendars ride 2021-04-15; Opportunities rides
// 2021-07-28. cc-data used 2021-07-28 for everything, which made the
// conversations and calendar reads fail silently (swallowed by .catch),
// so every CRM panel read zero even though the feed was up.
const HL_VERSION_CONVERSATIONS = '2021-04-15';
const HL_VERSION_CALENDARS = '2021-04-15';
const HL_VERSION_OPPORTUNITIES = '2021-07-28';
// Legacy Troy identifiers — used ONLY when the troy client file itself
// has no location/calendar (lib-client.js applies the same rule).
// Never applied to any other client.
const HL_LOCATION_ID = LEGACY_TROY_LOCATION_ID;
const HL_CALENDAR_ID = LEGACY_TROY_CALENDAR_ID; // Seller Calls - Paula
const TIMEOUT_MS = 20000;
// Opportunities paging: HL caps /opportunities/search at 100 per call.
const OPP_PAGE_SIZE = 100;
const MAX_OPP_PAGES = 10; // hard cap: 1,000 opps per overview, honestly labelled
// Full-pipeline (getOpportunities action) bounds — see
// getFullOpportunities. The whole location holds 12,917 opps (live
// count, Nov 27), so one function call can never hold all of them;
// the response labels total/fetched/capped per pipeline instead of
// pretending the slice is the whole pipeline.
const FULL_OPP_MAX_PAGES = 20; // hard cap: 20 search pages = 2,000 opps per call
// Contact-phone lookups per getOpportunities call (40 in flight).
// Phones need one GET /contacts/{id} each — there is no bulk lookup —
// so the bound keeps the call inside the function timeout. Deal
// pipelines (smallest totals first) enrich first; the rest render
// with phone '' and the page labels how many phones were enriched.
// ENRICHMENT BUDGET (Nov 28, 2026): the old 200-lookup / 20-wide
// enrichment was the 20s pipeline stall — 10 sequential rounds of
// slow HL contact reads. 200 lookups at 40-wide is 5 rounds, and an
// 8s soft budget returns the board with partial phones (labelled)
// instead of holding the page hostage. The 200 cap is pinned by
// cc-pipeline-board-test.js — do not lower it to "fix" the stall;
// the budget is the guard.
const PHONE_ENRICH_MAX = 200;
// Dec 10, 2026 evening (429 storm): 40-wide phone reads + parallel
// search pages put a single cold full pull at ~220 HighLevel calls
// (21 search + up to 200 phones) against the documented 100-per-10s
// burst cap — the pull rate-limited its own tail, and the KPI page
// firing overview + getOpportunities in parallel doubled it. The
// 200-phone cap stays, but concurrency drops, search pages run at
// most 4 wide, and the FIRST 429 stops every further HighLevel call
// in the invocation (noteHl429) instead of hammering the window.
const PHONE_ENRICH_CONCURRENCY = 10;
const SEARCH_PAGE_CONCURRENCY = 4;
const PHONE_ENRICH_BUDGET_MS = 8000;
// Hot-lead enrichment bounds (see enrichHotLeads).
const ENRICH_LEADS_MAX = 100;
const ENRICH_CONCURRENCY = 10; // Dec 10, 2026: was 20 — see PHONE_ENRICH_CONCURRENCY note
// Stage-map cache: pipelines change rarely; a 10-min in-memory cache
// (per location) saves one HL round-trip on every overview after the
// first. No credit-spending lookup is ever cached here — HL reads only.
const STAGE_MAP_TTL_MS = 600000;

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Content-Type': 'application/json',
};

async function hlFetch(path, method, body, version, token) {
  // Per-client token when the caller has one; HL_API_TOKEN is the
  // live var the other functions already use (keeps old callers and
  // the offline regression working when no ctx is passed).
  const t = token || process.env.HL_API_TOKEN;
  if (!t) throw new Error('HL_API_TOKEN not set');
  // In-flight dedupe (Dec 3, 2026 — HL 429 fix): identical READ calls
  // fired in parallel used to hit HL twice — the overview's page-0
  // search from getOpportunities AND getOppCounts, and a double-tapped
  // thread lookup. Coalesce them: same method + path + body + version
  // + token while one is in flight shares the single HL response.
  // Read-only only — GET, and POST to /opportunities/search (a read).
  // Writes (PUT stage saves, POST creates) never coalesce: the key is
  // null for them and they go straight through.
  const coalesceKey = (method === 'GET' || (method === 'POST' && String(path).indexOf('/opportunities/search') === 0))
    ? method + ' ' + path + ' ' + (body ? JSON.stringify(body) : '') + ' | ' + (version || '') + ' | ' + t
    : null;
  if (coalesceKey) {
    const prior = inflightHl.get(coalesceKey);
    if (prior) return prior;
    const p = hlFetchOnce(path, method, body, version, t);
    inflightHl.set(coalesceKey, p);
    const drop = () => { if (inflightHl.get(coalesceKey) === p) inflightHl.delete(coalesceKey); };
    p.then(drop, drop);
    return p;
  }
  return hlFetchOnce(path, method, body, version, t);
}

// In-flight HL requests, keyed by the coalesce key above. Module-level
// (per function instance): a burst lives inside one invocation, and a
// second invocation re-fetches instead of sharing a stale promise.
const inflightHl = new Map();

// Rate-limit wait HL names on a 429: Retry-After (seconds) first,
// then the burst-window length header. Absent/invalid -> null, and
// the caller falls back to the documented 10s burst window.
function retryAfterMsFrom(res) {
  try {
    const h = res && res.headers && typeof res.headers.get === 'function' ? res.headers : null;
    if (!h) return null;
    const ra = h.get('retry-after') || h.get('Retry-After');
    if (ra != null && ra !== '') {
      const secs = Number(ra);
      if (Number.isFinite(secs) && secs >= 0) return Math.min(secs * 1000, 10000);
    }
    const iv = h.get('x-ratelimit-interval-milliseconds') || h.get('X-RateLimit-Interval-Milliseconds');
    if (iv != null && iv !== '') {
      const ms = Number(iv);
      if (Number.isFinite(ms) && ms > 0) return Math.min(ms, 10000);
    }
  } catch (e) { /* header read is best-effort; default applies */ }
  return null;
}

async function hlFetchOnce(path, method, body, version, t) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(HL_API_BASE + path, {
      method,
      signal: controller.signal,
      headers: {
        'Authorization': 'Bearer ' + t,
        'Version': version || HL_VERSION_OPPORTUNITIES,
        'Content-Type': 'application/json',
        'Accept': 'application/json',
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text().catch(() => '');
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch (e) {}
    if (!res.ok) {
      const err = new Error(`HL ${res.status}: ${(data && data.message) || text.slice(0, 150)}`);
      err.retryAfterMs = retryAfterMsFrom(res);
      throw err;
    }
    return data;
  } finally {
    clearTimeout(timer);
  }
}

// Recent seller replies — SAME definition as the Conversations stats
// census (cc-conversations-api ?action=stats, totals.replies), never a
// separate feed. The old rule counted only threads whose NEWEST
// message was an inbound inside a rolling 24h — an "unanswered"
// count. Every reply the bot (or Troy) had already answered fell out,
// so the list read "No seller replies in the last 24h" on a day the
// Conversations census counted 24 replies (Nov 28, 2026). The rule
// now: any thread with an inbound message dated TODAY (ET day, the
// stats window — not a rolling 24h) counts, and `recent` carries the
// newest inbound per thread even when it was answered afterwards.
// ctx = { locationId, calendarId, token } from resolveClientData().
// Every getter below takes ctx — no hardcoded location/calendar.
// NOTE the remaining limits, labelled not hidden: the conversations
// search caps at 100 threads and only the first 30 fresh threads get
// a message read, so `recent` is a preview list (max 8) while the
// authoritative reply COUNT lives on the stats endpoint — the page
// header reads that count, never this list's length.
async function getSellerReplies(ctx) {
  try {
    const todayEt = etDateStr(Date.now());
    const data = await hlFetch(
      `/conversations/search?locationId=${ctx.locationId}&limit=100`,
      'GET', null, HL_VERSION_CONVERSATIONS, ctx && ctx.token
    ).catch(() => null);
    const convos = (data && data.conversations) || [];
    let inboundCount = 0;
    const recent = [];
    // Message fetches run in parallel (chunks of 8) — the old sequential
    // loop took up to 30 round-trips per overview.
    const fresh = convos.filter((c) => {
      const lastMs = c.lastMessageDate ? new Date(c.lastMessageDate).getTime() : 0;
      return lastMs && etDateStr(lastMs) === todayEt;
    }).slice(0, 30);
    for (let i = 0; i < fresh.length; i += 8) {
      const chunk = fresh.slice(i, i + 8);
      const results = await Promise.all(chunk.map(async (c) => {
        const msgs = await hlFetch(`/conversations/${c.id}/messages?limit=10`, 'GET', null, HL_VERSION_CONVERSATIONS, ctx && ctx.token).catch(() => null);
        return { c, msgs };
      }));
      for (const { c, msgs } of results) {
        const list = (msgs && msgs.messages && msgs.messages.messages) || (msgs && msgs.messages) || [];
        if (!Array.isArray(list) || !list.length) continue;
        // HL returns newest first: the thread counts when ANY message
        // in the read window is an inbound dated today — answered
        // replies count exactly like unanswered ones, matching the
        // stats census. The preview is the newest such inbound, not
        // the newest message overall (which is often our own reply).
        const inboundToday = list.filter((m) => {
          if (!m || m.direction !== 'inbound') return false;
          const ms = m.dateAdded ? new Date(m.dateAdded).getTime() : 0;
          return ms && etDateStr(ms) === todayEt;
        });
        if (!inboundToday.length) continue;
        inboundCount++;
        if (recent.length < 8) {
          const newest = inboundToday[0];
          recent.push({
            contactName: c.fullName || c.contactName || 'Unknown',
            preview: String(newest.body || '').slice(0, 80),
            date: newest.dateAdded || c.lastMessageDate,
          });
        }
      }
    }
    return { count: inboundCount, recent, error: null };
  } catch (e) {
    return { count: 0, recent: [], error: String(e).slice(0, 100) };
  }
}

// ET calendar-day string (YYYY-MM-DD) for a timestamp, DST-safe.
function etDateStr(ms) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));
}

// Appointments HAPPENING today on the Seller Calls calendar.
// Mirrors the working bot/pipeline-activity pattern: /calendars/events
// under 2021-04-15 with startTime/endTime as EPOCH MILLISECONDS
// (the old code sent ISO strings, which the endpoint rejects), wide
// window, then client-side filter on the event's ET day.
//
// Nov 11, 2026 — Itzhak Bokobzha miss: the bot-booked 8:00 AM Nov 11
// appointment did not show in Booked Today. ROOT CAUSE: the query
// window was anchored to NOW (startMs = now - 12h), not to the start
// of today — so every morning appointment slid OUT of the window once
// the day was more than 12h old (an 8:00 AM appointment is invisible
// to any read after 8:00 PM the same day), and the ET-day filter
// downstream could never rescue an event HL never returned. The
// window now starts at ET midnight today (bookedTodayWindowMs) — the
// ET-day filter is still the exact classifier, so the count stays
// exactly today's appointments on this calendar, no wider.
// Second defect in the same function, fixed with it: the HL fetch
// carried `.catch(() => null)`, so a failed events call returned
// count 0 with error null — a silent zero with the LIVE dot still
// green. The failure now surfaces in errors.booked instead.
function bookedTodayWindowMs(nowMs) {
  const todayEt = etDateStr(nowMs);
  // ET midnight, same pattern as pipeline-activity.js: the -04:00
  // offset is exact in EDT and 1h early in EST (23:00 ET the prior
  // day) — harmless, because filterBookedTodayEvents below is the
  // exact classifier and drops anything not on today's ET day.
  const startMs = new Date(`${todayEt}T00:00:00-04:00`).getTime();
  const endMs = nowMs + 48 * 3600 * 1000;
  return { startMs, endMs };
}

// Pure filter over one /calendars/events page: exactly the live,
// same-calendar appointments HAPPENING today (ET day of startTime).
// Created date is irrelevant — an appointment booked yesterday for
// today counts (that is the Itzhak case: created Nov 10, 8:00 AM
// Nov 11). An event carrying another calendar's ID never counts;
// an event carrying NO calendarId passes (HL does not always echo
// it — same lenient rule as the bot's getCalendarEvents).
function filterBookedTodayEvents(raw, nowMs, calendarId) {
  const todayEt = etDateStr(nowMs);
  const list = Array.isArray(raw) ? raw : [];
  const live = list.filter((e) => {
    if (!e || !e.id) return false;
    const cal = e.calendarId || e.calendar_id;
    if (cal && calendarId && String(cal) !== String(calendarId)) return false;
    const st = String(e.appointmentStatus || e.status || '').toLowerCase();
    if (st === 'cancelled' || st === 'invalid') return false;
    const sMs = e.startTime ? new Date(e.startTime).getTime() : (e.start_time ? new Date(e.start_time).getTime() : 0);
    if (!sMs) return false;
    return etDateStr(sMs) === todayEt;
  });
  live.sort((a, b) => new Date(a.startTime || a.start_time) - new Date(b.startTime || b.start_time));
  return live;
}

// Dec 10, 2026 ~9:12 PM ET — Troy: "where it says book today, it
// shows zero appointment. That is wrong." He was right about the
// LABEL: this tile counted appointments HAPPENING today, and only on
// the old-system (HighLevel) Seller Calls calendar. That evening the
// Command Center calendar held three confirmed appointments for
// Dec 11 (Richard Martin, Gutierrez Holdings, Yasmilda Ventura) and
// the Dashboard strip read Booked 1 — because the strip counts
// appointments CREATED today, but from the old system only, so the
// Command-Center-only bookings whose old-system copy was rate-limited
// (429) never reached it either. Three surfaces, three definitions,
// two of them blind to CC-native bookings.
//
// One definition now, from the real records:
//   bookedToday    = live appointments whose BOOKING timestamp is
//                    today, America/New_York — Command Center records
//                    (cc-appointments Blobs, createdAt stamped at
//                    create) merged with old-system events
//                    (dateAdded), deduped by hlEventId so a synced
//                    booking counts once, cancelled excluded.
//   happeningToday = live appointments STARTING today (ET), same
//                    merged records — the old tile meaning, kept
//                    under its own honest name; todayAppointments
//                    stays this list (the page's "appointments
//                    today" panel), now including CC-only bookings.
// The CC appointments store is Troy's own store, so it is read ONLY
// for Troy's client (ctx.isTroy) — another client gets its own
// old-system calendar, never Troy's bookings. A failed half never
// zeroes the other: the working source counts, bookedSource names
// what actually answered, and errors.booked fires only when NO
// source did. Pure merge below, tested without any store.
function mergeBookedToday(hlRaw, ccRecords, nowMs, calendarId) {
  const todayEt = etDateStr(nowMs);
  const dead = (st) => ['cancelled', 'canceled', 'invalid', 'deleted'].includes(String(st || '').toLowerCase());
  const rows = [];
  const ccHlIds = new Set();
  for (const r of Array.isArray(ccRecords) ? ccRecords : []) {
    if (!r || !r.id || dead(r.status)) continue;
    if (r.hlEventId) ccHlIds.add(String(r.hlEventId));
    const startMs = r.startMs != null ? Number(r.startMs) : Date.parse(r.startISO || r.startTime || '');
    const createdMs = typeof r.createdAt === 'number' ? r.createdAt : Date.parse(r.createdAt || '');
    rows.push({
      title: r.title || (r.name ? 'Seller call — ' + r.name : 'Appointment'),
      startTime: r.startISO || r.startTime || (Number.isFinite(startMs) ? new Date(startMs).toISOString() : null),
      contactName: r.name || '',
      startMs: Number.isFinite(startMs) ? startMs : 0,
      createdMs: Number.isFinite(createdMs) ? createdMs : 0,
      source: 'command-center',
    });
  }
  for (const e of Array.isArray(hlRaw) ? hlRaw : []) {
    if (!e || !e.id || ccHlIds.has(String(e.id))) continue; // CC record wins its twin
    const cal = e.calendarId || e.calendar_id;
    if (cal && calendarId && String(cal) !== String(calendarId)) continue;
    if (dead(e.appointmentStatus || e.status)) continue;
    const startMs = Date.parse(e.startTime || e.start_time || '');
    const createdMs = Date.parse(e.dateAdded || '');
    rows.push({
      title: e.title || 'Appointment',
      startTime: e.startTime || e.start_time || null,
      contactName: (e.contact && e.contact.name) || (e.contactId && e.contactId.name) || e.title || '',
      startMs: Number.isFinite(startMs) ? startMs : 0,
      createdMs: Number.isFinite(createdMs) ? createdMs : 0,
      source: 'old-system',
    });
  }
  const clean = (r) => ({ title: r.title, startTime: r.startTime, contactName: r.contactName, source: r.source, bookedAt: r.createdMs ? new Date(r.createdMs).toISOString() : null });
  return {
    // No booking timestamp = cannot prove it was booked today; it is
    // never counted on a guess (it can still appear under happening).
    booked: rows.filter((r) => r.createdMs && etDateStr(r.createdMs) === todayEt)
      .sort((a, b) => a.createdMs - b.createdMs).map(clean),
    happening: rows.filter((r) => r.startMs && etDateStr(r.startMs) === todayEt)
      .sort((a, b) => a.startMs - b.startMs).map(clean),
  };
}

async function getBookedToday(ctx, event) {
  const nowMs = Date.now();
  const { startMs } = bookedTodayWindowMs(nowMs);
  let raw = [];
  let hlError = null;
  try {
    // One old-system events call, window widened past the old +48h:
    // a booking MADE today can be FOR weeks out, and the created-
    // today count must see it. Still one call — no per-event reads.
    const data = await hlFetch(
      `/calendars/events?locationId=${ctx.locationId}&calendarId=${ctx.calendarId}&startTime=${startMs}&endTime=${nowMs + 60 * 24 * 3600 * 1000}`,
      'GET', null, HL_VERSION_CALENDARS, ctx && ctx.token
    );
    raw = (data && (data.events || data.appointments)) || (Array.isArray(data) ? data : []);
  } catch (e) {
    hlError = String(e).slice(0, 100);
    noteHl429(ctx, e);
  }
  // The happening-today filter of record still runs on the raw
  // old-system page (Nov 11 Itzhak rule); the merged count below
  // must agree with it for the old-system half.
  const hlHappening = filterBookedTodayEvents(raw, nowMs, ctx && ctx.calendarId);
  let ccRecords = null;
  let ccError = null;
  if (ctx && ctx.isTroy) {
    try {
      const appts = require('./cc-appointments');
      ccRecords = await appts.listBlobsAppointments(
        { fromMs: nowMs - 30 * 24 * 3600 * 1000, toMs: nowMs + 366 * 24 * 3600 * 1000 }, event);
    } catch (e) {
      ccError = String((e && e.message) || e).slice(0, 100);
    }
  }
  const merged = mergeBookedToday(raw, ccRecords || [], nowMs, ctx && ctx.calendarId);
  const sources = [];
  if (ccRecords) sources.push('command-center');
  if (!hlError) sources.push('old-system');
  return {
    count: merged.booked.length,
    bookedAppointments: merged.booked.slice(0, 20),
    happeningCount: merged.happening.length,
    // rawCount keeps its Nov 11 monitoring meaning: old-system events
    // returned BEFORE any filter.
    rawCount: raw.length,
    hlHappeningCount: hlHappening.length,
    appointments: merged.happening.slice(0, 10),
    bookedSource: sources.join('+') || 'none',
    // Only a total outage is a feed error; one half down is named in
    // bookedSource, not a red banner over real numbers.
    error: sources.length ? null : (ccError || hlError || 'no appointment source answered'),
    sourceErrors: { commandCenter: ccError, oldSystem: hlError },
  };
}

// Stage ID -> stage name map, from the pipelines endpoint.
// The opportunities/search response carries ONLY pipelineStageId — no
// stage name — so classifying on o.pipelineStageName always yields ''.
// Without this map every panel classified to zero.
// (Dec 3, 2026 — HL 429 fix): this used to fetch
// /opportunities/pipelines through its OWN 10-min cache while
// getPipelineList (oppCounts) fetched the SAME endpoint through a
// separate cache — one cold overview paid for the same list twice.
// Both now share getPipelineList's single cache; the map is built
// from its normalized pipelines (stages survive normalization).
async function getStageMap(ctx) {
  const pipes = await getPipelineList(ctx);
  const map = new Map();
  for (const p of pipes) {
    for (const s of p.stages || []) {
      if (s && s.id) map.set(String(s.id), String(s.name || ''));
    }
  }
  return map;
}

// Dec 10, 2026 — one retry for a FAST-failed search page. Troy's KPI
// Pipeline section read "couldn't load" on first load and loaded on
// refresh: any single flaky HighLevel page (429 / transient 5xx /
// dropped connection) flagged the whole full-pipeline feed partial,
// and the KPI loader rightly refuses to paint a partial count. A
// page that fails fast gets exactly one retry after a short pause —
// transient flakes recover inside the same invocation instead of
// costing Troy a refresh. A SLOW failure (the 20 s HL timeout) is
// never retried: doubling it would blow the function budget, and
// the caller still gets the honest null + partial flag.
const SEARCH_RETRY_FAST_MS = 5000;
// Dec 10, 2026 evening — the retry above swallowed the error BEFORE
// looking at it (callers passed .catch(() => null)), so a 429 was
// retried 600 ms later, INSIDE HighLevel's 10 s burst window — the
// exact Dec 3 lesson withOne429Retry already documents — and every
// remaining page / phone lookup kept firing into the same window.
// Now the error reaches here: a 429 is a HARD STOP for this
// invocation (ctx._hlRateLimited — no retry, no further search pages,
// no enrichment calls; in-flight calls may finish), the Retry-After
// HighLevel named is kept for the payload, and only a fast NON-429
// failure gets the one 600 ms retry.
function noteHl429(ctx, e) {
  if (!isHl429(e)) return false;
  if (ctx) {
    ctx._hlRateLimited = true;
    if (Number.isFinite(e && e.retryAfterMs)) ctx._hlRetryAfterMs = e.retryAfterMs;
  }
  return true;
}
async function searchPageWithRetry(run, ctx) {
  if (ctx && ctx._hlRateLimited) return null;
  const started = Date.now();
  try {
    const first = await run();
    if (first) return first;
  } catch (e) {
    if (noteHl429(ctx, e)) return null; // never retry inside the window
  }
  if (Date.now() - started > SEARCH_RETRY_FAST_MS) return null;
  await new Promise((resolve) => setTimeout(resolve, 600));
  if (ctx && ctx._hlRateLimited) return null;
  try {
    return (await run()) || null;
  } catch (e) {
    noteHl429(ctx, e);
    return null;
  }
}

// One page of /opportunities/search. `page` is 0-indexed (HL schema
// `search-opportunities-advanced`); `limit` caps at 100 per call.
async function searchOppsPage(ctx, page) {
  return searchPageWithRetry(() => hlFetch('/opportunities/search', 'POST', {
    locationId: ctx.locationId,
    limit: OPP_PAGE_SIZE,
    page,
  }, HL_VERSION_OPPORTUNITIES, ctx && ctx.token), ctx);
}

// Get opportunities grouped by stage — PAGINATED past the 100 cap.
// PAGINATION VERDICT (Nov 11, from HL's live operation schema for
// POST /opportunities/search, `search-opportunities-advanced`, read
// via describe_operation — no live data was fetched to decide this):
//   * `page` (0-indexed) + `limit` ARE documented body fields and the
//     response carries `total` — real paging exists. Page 0 is fetched
//     first; once `total` is known the remaining pages go out IN
//     PARALLEL (page numbers are known up front, unlike a cursor).
//   * `searchAfter` (cursor array, e.g. [epochMs, id]) is ALSO a
//     documented body field — but the response schema documents NO
//     returned cursor field, so there is nothing safe to echo without
//     a live test. Page-based paging is used instead. FOLLOW-UP: once
//     a live read confirms what the response returns as the cursor,
//     searchAfter can replace `page` (it is the cursor-correct form
//     when the pipeline moves mid-fetch).
//   * Hard cap MAX_OPP_PAGES (10 x 100 = 1,000 opps). When HL's total
//     exceeds what was fetched the result is labelled capped
//     (closeRateCapped + oppsFetched/oppsTotal) — never silently
//     presented as the whole pipeline.
async function getOpportunities(ctx) {
  try {
    // Page 0 + stage map IN PARALLEL (independent calls — the old code
    // ran the stage lookup AFTER the search, one wasted round-trip).
    const [first, stageRes] = await Promise.all([
      searchOppsPage(ctx, 0),
      getStageMap(ctx).then((m) => ({ map: m, error: null })).catch((e) => ({ map: null, error: String(e).slice(0, 100) })),
    ]);
    let opps = (first && (first.opportunities || first.data)) || [];
    const total = Number(first && first.total) || 0;
    // A null page is a FAILED page (searchOppsPage swallows HL errors
    // to null) — it silently contributed 0 rows, so a single dead page
    // shrank `fetched` by exactly 100 with no error anywhere (Nov 28:
    // the snapshot read "first 900" against a 1,000-opp feed). Count
    // failed pages and surface them in `error` instead.
    let pagesFailed = first ? 0 : 1;
    // Remaining pages in parallel, up to the hard cap.
    const pageCount = total > opps.length
      ? Math.min(Math.ceil(total / OPP_PAGE_SIZE), MAX_OPP_PAGES)
      : 1;
    if (pageCount > 1) {
      // At most SEARCH_PAGE_CONCURRENCY wide (Dec 10, 2026 — 429 storm):
      // same pages, same counts, no 9-wide burst into the 100/10s cap.
      const rest = await mapWithConcurrency(
        Array.from({ length: pageCount - 1 }, (_, i) => i + 1),
        SEARCH_PAGE_CONCURRENCY,
        (pg) => searchOppsPage(ctx, pg)
      );
      for (const pg of rest) {
        if (!pg) { pagesFailed += 1; continue; }
        const rows = (pg.opportunities || pg.data) || [];
        opps = opps.concat(rows);
      }
    }
    // Dedupe by id (page boundaries can shift if the pipeline moves
    // mid-fetch) and enforce the hard cap.
    const seen = new Set();
    opps = opps.filter((o) => {
      if (!o || !o.id || seen.has(o.id)) return false;
      seen.add(o.id);
      return true;
    }).slice(0, OPP_PAGE_SIZE * MAX_OPP_PAGES);
    const oppsTotal = total || opps.length;
    // Capped whenever HL says more exist than we hold; when HL omits
    // `total`, fall back to the old rule (a full first page may hide more).
    const capped = total ? total > opps.length : opps.length >= OPP_PAGE_SIZE;
    // Resolve stage names via the pipelines endpoint (search gives IDs
    // only). If that lookup fails, fall back to status + recency.
    const stageMap = stageRes.map;
    const stageError = stageRes.error;
    const underContract = [];
    const newLeads = [];
    const closed = [];
    // Buckets must account for EVERY fetched opp: lost/abandoned are
    // excluded by design (counted in `lost`), and an open opp whose
    // stage matches no bucket (Warm / Follow Up / Offer Sent … — the
    // old code had only 3 buckets) is counted in `unclassified`
    // instead of vanishing from the snapshot sum. The overview
    // handler exposes both counts so the snapshot bars sum to the
    // fetched basis (minus lost, labelled).
    let lost = 0;
    let unclassified = 0;
    const recentMs = Date.now() - 14 * 24 * 3600 * 1000;
    for (const o of opps) {
      const status = String(o.status || '').toLowerCase();
      if (status === 'lost' || status === 'abandoned') { lost += 1; continue; }
      const stage = stageMap
        ? String(stageMap.get(String(o.pipelineStageId || o.pipeline_stage_id || '')) || o.pipelineStageName || o.stageName || o.stage || '').toLowerCase()
        : String(o.pipelineStageName || o.stageName || o.stage || '').toLowerCase();
      const item = {
        id: o.id,
        name: o.name || o.contactName || 'Unknown',
        stage: stageMap ? (stageMap.get(String(o.pipelineStageId || o.pipeline_stage_id || '')) || '') : '',
        monetaryValue: o.monetaryValue || 0,
        createdAt: o.dateAdded || o.createdAt,
        contactId: o.contactId,
        address: extractAddress(o),
      };
      if (status === 'won') { closed.push(item); continue; }
      if (stage.includes('under contract')) underContract.push(item);
      else if (stage.includes('closed') || stage.includes('sold') || stage.includes('won')) closed.push(item);
      else if (stage.includes('new') || stage.includes('lead') || stage.includes('appointment')) newLeads.push(item);
      else if (!stageMap && status === 'open') {
        // No stage names available: only recent open opps count as leads.
        const createdMs = item.createdAt ? new Date(item.createdAt).getTime() : 0;
        if (createdMs >= recentMs) newLeads.push(item);
        else unclassified += 1;
      } else {
        // Open, stage known, matched no bucket — counted, never dropped.
        unclassified += 1;
      }
    }
    // A failed page is a feed error, not a smaller pipeline: surface
    // it alongside any stage-map error so the overview never labels a
    // partial slice as the whole fetched basis.
    const pageError = pagesFailed > 0
      ? pagesFailed + ' opportunity page(s) failed to load — fetched count is partial'
      : null;
    const error = [stageError, pageError].filter(Boolean).join('; ') || null;
    return { underContract, newLeads, closed, total: oppsTotal, fetched: opps.length, capped, error, lost, unclassified, pagesFailed, rateLimited: !!(ctx && ctx._hlRateLimited) };
  } catch (e) {
    return { underContract: [], newLeads: [], closed: [], total: 0, fetched: 0, capped: false, error: String(e).slice(0, 100), lost: 0, unclassified: 0, pagesFailed: 0, rateLimited: !!(ctx && ctx._hlRateLimited) };
  }
}

// ---- Full pipeline (getOpportunities action, Nov 27) ----
// The Pipeline board's dedicated feed: every pipeline + stage from HL
// (including empty stages), every fetched opportunity with its stage
// name resolved, value, contact id + phone, pipeline, and dates.
// Read-only; HL reads only, no credits.
//
// LIVE SHAPE (Nov 27, via the ghl CLI read-only pull, location
// krKoHLudPnn7nT0DPtwa): 9 pipelines, 41 stages, 12,917 opps total —
// 12,914 in the Lead pipeline (all in "New Lead", all $0 value in a
// 300-row sample), 3 in Acquisitions (all "New"), 0 everywhere else;
// 12,916 open, 0 won, 1 lost. There are NO won / Under Contract /
// Closed opps in HL today, so the board's closed columns render empty
// with an honest 0 — not invented rows. The 12,917 total vs the 2,000
// per-call cap is the exact boundary: the board shows the newest
// slice, labelled, never the whole 12,917.

// Normalize one raw pipelines payload into ordered
// [{ id, name, stages: [{ id, name, position }] }]. Pure — tested
// without HL. Handles data.pipelines || data.data and stages ||
// pipelineStages. Positions sort numerically when both sides parse;
// non-numeric positions (HL sometimes returns opaque strings like
// 'Zz1cx1z') keep HL's returned order.
function normalizePipelineList(data) {
  const pipes = (data && (data.pipelines || data.data)) || [];
  if (!Array.isArray(pipes)) return [];
  return pipes
    .filter((p) => p && (p.id || p.name))
    .map((p) => {
      const rawStages = p.stages || p.pipelineStages || [];
      const stages = (Array.isArray(rawStages) ? rawStages : [])
        .filter((s) => s && s.id)
        .map((s, i) => ({ id: String(s.id), name: String(s.name || ''), position: s.position, _i: i }))
        .sort((a, b) => {
          const an = Number(a.position), bn = Number(b.position);
          if (Number.isFinite(an) && Number.isFinite(bn) && an !== bn) return an - bn;
          return a._i - b._i;
        })
        .map((s) => ({ id: s.id, name: s.name, position: s.position }));
      return { id: String(p.id || ''), name: String(p.name || ''), stages };
    });
}

// Stage-detail map: stageId -> { name, pipelineId, pipelineName,
// position }. Built from normalizePipelineList output.
function stageDetailMap(pipelines) {
  const m = new Map();
  for (const p of pipelines || []) {
    for (const s of p.stages || []) {
      if (s && s.id) m.set(String(s.id), { name: s.name || '', pipelineId: p.id || '', pipelineName: p.name || '', position: s.position });
    }
  }
  return m;
}

// Normalize one raw opportunity into the board row shape. Stage and
// pipeline names resolve from the stage-detail map (search returns IDs
// only); an unknown stage ID keeps stage '' so the board files the row
// under 'No stage' instead of inventing a name. Pure — tested.
function normalizeFullOpp(o, stageMap) {
  if (!o || typeof o !== 'object') return null;
  const stageId = String(o.pipelineStageId || o.pipeline_stage_id || '');
  const det = (stageMap && stageMap.get(stageId)) || null;
  return {
    id: String(o.id || ''),
    name: String(o.name || o.contactName || 'Unknown'),
    address: extractAddress(o),
    stage: det ? det.name : String(o.pipelineStageName || o.stageName || o.stage || ''),
    stageId,
    pipeline: det ? det.pipelineName : '',
    pipelineId: String(o.pipelineId || o.pipeline_id || (det ? det.pipelineId : '') || ''),
    status: String(o.status || '').toLowerCase(),
    monetaryValue: Number(o.monetaryValue) || 0,
    contactId: o.contactId ? String(o.contactId) : '',
    contactPhone: '',
    createdAt: o.dateAdded || o.createdAt || null,
    updatedAt: o.dateUpdated || o.updatedAt || null,
  };
}

// Full pipeline list, cached 10 min per location (same TTL as the
// stage map — pipelines change rarely).
let pipelineListCache = null; // { locationId, pipelines, at }
async function getPipelineList(ctx) {
  const loc = (ctx && ctx.locationId) || HL_LOCATION_ID;
  if (pipelineListCache && pipelineListCache.locationId === loc && (Date.now() - pipelineListCache.at) < STAGE_MAP_TTL_MS) {
    return pipelineListCache.pipelines;
  }
  const data = await hlFetch(
    `/opportunities/pipelines?locationId=${loc}`,
    'GET', null, HL_VERSION_OPPORTUNITIES, ctx && ctx.token
  );
  const pipelines = normalizePipelineList(data);
  pipelineListCache = { locationId: loc, pipelines, at: Date.now() };
  return pipelines;
}

// Generic page-through: fetchPage(page) -> raw search page. Page 0
// first (learns `total`); the rest in parallel. Dedupes by id (page
// boundaries can shift if the pipeline moves mid-fetch) and enforces
// maxPages. Returns { rows, total, fetched, capped }.
async function pageThrough(fetchPage, maxPages) {
  const first = await fetchPage(0);
  let rows = (first && (first.opportunities || first.data)) || [];
  const total = Number(first && first.total) || 0;
  const pageCount = total > rows.length
    ? Math.min(Math.ceil(total / OPP_PAGE_SIZE), maxPages)
    : 1;
  if (pageCount > 1) {
    const rest = await mapWithConcurrency(
      Array.from({ length: pageCount - 1 }, (_, i) => i + 1),
      SEARCH_PAGE_CONCURRENCY,
      (pg) => fetchPage(pg)
    );
    for (const pg of rest) {
      rows = rows.concat((pg && (pg.opportunities || pg.data)) || []);
    }
  }
  const seen = new Set();
  rows = rows.filter((o) => {
    if (!o || !o.id || seen.has(o.id)) return false;
    seen.add(o.id);
    return true;
  });
  const fetched = rows.length;
  return { rows, total: total || fetched, fetched, capped: total ? total > fetched : fetched >= OPP_PAGE_SIZE };
}

// One page of /opportunities/search filtered to a single pipeline.
// LIVE-PROVEN (Nov 27, via the ghl CLI passthrough — the body is
// forwarded verbatim to HL): filter fields are snake_case —
// `pipeline_id` with operator `eq`. camelCase `pipelineId` as a body
// field 422s ("property pipelineId should not exist"), and as a
// filter field 422s ("Invalid field - pipelineId"). The raw function
// path uses the same body shape, so it needs the same live check
// after deploy (see the test file's live-verification note).
async function searchOppsPageFiltered(ctx, pipelineId, page) {
  // Same one-fast-retry rule as searchOppsPage (Dec 10, 2026).
  return searchPageWithRetry(() => hlFetch('/opportunities/search', 'POST', {
    locationId: ctx.locationId,
    limit: OPP_PAGE_SIZE,
    page,
    filters: [{ field: 'pipeline_id', operator: 'eq', value: pipelineId }],
  }, HL_VERSION_OPPORTUNITIES, ctx && ctx.token), ctx);
}

// Contact-read cache (Dec 3, 2026 — HL 429 fix): enrichHotLeads
// re-reads the SAME top-100 contacts on every overview, and the home
// tab polls the overview every 60s — so the same 100 GET
// /contacts/{id} fired every minute, the largest single share of the
// ~150-call overview burst. A contact's tags/custom fields change
// rarely, so a 5-min in-memory cache makes the steady-state overview
// re-read only contacts it has not seen (or whose entry expired).
// getContactTags + getContactPhone share this cache: one HL read per
// contact per 5 min no matter which path asks. Only SUCCESSFUL reads
// are cached — a 429/null stays uncached so the next overview retries
// it instead of serving a failure for 5 min. Same data, same panels:
// the grid renders from the same contact object, just fetched less
// often. Capped at 2,000 entries so a long-lived instance cannot
// grow the map without bound.
const CONTACT_READ_TTL_MS = 300000;
const CONTACT_READ_CACHE_MAX = 2000;
let contactReadCache = new Map(); // contactId -> { at, contact }
async function getContactRecord(contactId, token, ctx) {
  if (!contactId) return null;
  const key = String(contactId);
  const hit = contactReadCache.get(key);
  if (hit && (Date.now() - hit.at) < CONTACT_READ_TTL_MS) return hit.contact;
  // Dec 10, 2026: enrichment is the biggest call count in the pull
  // (up to 200 phones / 100 hot leads). Once this invocation has seen
  // a 429, no further contact reads fire — cached contacts above still
  // serve, the rest render without a phone/score, labelled partial.
  if (ctx && ctx._hlRateLimited) return null;
  let data = null;
  try {
    data = await hlFetch(`/contacts/${key}`, 'GET', null, HL_VERSION_OPPORTUNITIES, token);
  } catch (e) { noteHl429(ctx, e); data = null; }
  const c = (data && (data.contact || data)) || null;
  if (c) {
    if (contactReadCache.size >= CONTACT_READ_CACHE_MAX) contactReadCache.clear();
    contactReadCache.set(key, { at: Date.now(), contact: c });
  }
  return c;
}

// Lean contact-phone read for one opportunity. Never throws — ''
// on any failure so the row still renders without a phone (labelled
// on the page). The search response carries contactId only, never a
// phone, so there is no cheaper source.
async function getContactPhone(contactId, token, ctx) {
  if (!contactId) return '';
  const c = await getContactRecord(contactId, token, ctx);
  return (c && c.phone) ? String(c.phone) : '';
}

// ---- Opportunity counts (action=oppCounts, Nov 28, 2026) ----
// Lightweight totals read — THE single totals source for the whole
// Command Center. One page-0 per pipeline (filtered) + one
// unfiltered page-0, all in parallel: no rows, no enrichment, so it
// answers in ~1-2s instead of the ~20s a full pull costs.
//
// WHY TWO TOTALS (reconciled live Nov 28, 2026, via the ghl CLI):
//   global total (unfiltered search) ....... 12,917
//   Lead pipeline (filtered) ............... 12,914
//   Acquisitions pipeline (filtered) ....... 3
//   all other pipelines .................... 0
// 12,914 + 3 = 12,917. The sweep's "12,914 vs 12,917" was the Lead-
// pipeline-only figure read as a competing global total — both
// numbers were right, they counted different scopes. The canonical
// total is the GLOBAL one; perPipeline sums to it, and `unassigned`
// (global − pipeline sum) names any opportunity in no listed
// pipeline instead of silently dropping it from the sum. The
// pipeline board and the KPI snapshot both read this endpoint, so
// they can never disagree again. `fetched` here is 0 by design —
// this endpoint counts, it does not fetch rows.
async function getOppCounts(ctx) {
  const errors = { pipelines: null, opps: null };
  let pipelines = [];
  try {
    pipelines = await getPipelineList(ctx);
  } catch (e) {
    errors.pipelines = String(e).slice(0, 100);
  }
  const perPipeline = {};
  let pipelineTotal = 0;
  let globalTotal = 0;
  if (pipelines.length) {
    const [global, ...firsts] = await Promise.all([
      searchOppsPage(ctx, 0).catch(() => null),
      ...pipelines.map((p) =>
        searchOppsPageFiltered(ctx, p.id, 0).catch(() => null)
          .then((data) => ({ p, data }))
      ),
    ]);
    globalTotal = Number(global && global.total) || 0;
    for (const { p, data } of firsts) {
      if (!data) {
        perPipeline[p.id] = { name: p.name, total: 0 };
        errors.opps = errors.opps || ('search failed for ' + p.name);
        continue;
      }
      const rows = (data.opportunities || data.data) || [];
      const t = Number(data.total) || rows.length;
      perPipeline[p.id] = { name: p.name, total: t };
      pipelineTotal += t;
    }
  } else {
    const data = await searchOppsPage(ctx, 0).catch(() => null);
    globalTotal = Number(data && data.total) || 0;
  }
  // Canonical total: the LARGER of the global count and the
  // per-pipeline sum (Nov 28, 2026). The two reads can disagree when
  // HL's index is mid-update or one read goes stale — the larger is
  // the more complete count, and the difference is labelled as
  // unassigned rather than silently shrinking the headline total.
  // (The mocked pipeline-board suite proves the rule: its unfiltered
  // fixture returns 5 while the filtered sum is 253 — the sum wins.)
  const total = Math.max(globalTotal, pipelineTotal);
  return {
    perPipeline,
    total,
    pipelineTotal,
    unassigned: Math.max(0, total - pipelineTotal),
    errors,
  };
}

// Full-pipeline pull for action=getOpportunities.
//   onlyPipelineId — when set, fetch just that pipeline (unknown id ->
//     empty + errors.opps naming it). Otherwise all pipelines.
// Allocation of the FULL_OPP_MAX_PAGES budget (20 pages): page 0 of
// every wanted pipeline in parallel (learns exact totals and
// completes every small pipeline outright), then the remaining pages
// go to the pipeline with the most unfetched opps first (today the
// Lead pipeline). When the pipelines endpoint itself fails, the pull
// falls back to the unfiltered paged search (stage names blank, error
// surfaced) so the board still renders rows.
// Returns { pipelines, opportunities, total, fetched, capped,
// perPipeline: { [pipelineId]: { name, total, fetched, capped } },
// phonesEnriched, phonesTotal, errors: { pipelines, opps } }.
async function getFullOpportunities(ctx, onlyPipelineId) {
  const errors = { pipelines: null, opps: null };
  let pipelines = [];
  try {
    pipelines = await getPipelineList(ctx);
  } catch (e) {
    errors.pipelines = String(e).slice(0, 100);
  }
  const stageMap = stageDetailMap(pipelines);
  const perPipeline = {};
  let rawRows = [];
  let pipelineTotal = 0;
  let globalTotal = 0;
  // Phase-2 page failures (a dead search page silently shrank the
  // fetched count — see below). Declared here so the return payload
  // can report `partial` from either branch.
  let phase2Failures = 0;
  if (pipelines.length) {
    const wanted = onlyPipelineId
      ? pipelines.filter((p) => String(p.id) === String(onlyPipelineId))
      : pipelines.slice();
    if (onlyPipelineId && !wanted.length) {
      return {
        pipelines, opportunities: [], total: 0, fetched: 0, capped: false,
        perPipeline, phonesEnriched: 0, phonesTotal: 0, phonesAttempted: 0, phonesPartial: false,
        pipelineTotal: 0, unassigned: 0, unmatchedFetched: 0, duplicatesRemoved: 0, partial: false, pageFailures: 0,
        errors: { pipelines: errors.pipelines, opps: 'unknown pipeline: ' + String(onlyPipelineId).slice(0, 60) },
      };
    }
    // Phase 1: page 0 of every wanted pipeline + one unfiltered page 0,
    // ALL in parallel. The unfiltered total is the canonical GLOBAL
    // total (Nov 28, 2026: 12,917 live); the per-pipeline totals sum
    // to it (Lead 12,914 + Acquisitions 3). The old code totalled only
    // the per-pipeline sum, so a pipeline the endpoint missed — or an
    // opp in no listed pipeline — silently shrank the headline total.
    const [globalPage, ...firsts] = await Promise.all([
      onlyPipelineId ? Promise.resolve(null) : searchOppsPage(ctx, 0).catch(() => null),
      ...wanted.map(async (p) => {
        try {
          const data = await searchOppsPageFiltered(ctx, p.id, 0);
          // A null page means the search call itself failed (HL error or
          // timeout — searchOppsPageFiltered swallows it to null). That
          // MUST surface in errors.opps: otherwise a systematic filter
          // rejection would render every column empty with totals of 0
          // and no error flag — the silent-zero class.
          if (!data) return { p, rows: [], total: 0, error: 'search failed for ' + p.name };
          const rows = (data.opportunities || data.data) || [];
          return { p, rows, total: Number(data.total) || 0, error: null };
        } catch (e) {
          return { p, rows: [], total: 0, error: String(e).slice(0, 100) };
        }
      }),
    ]);
    globalTotal = Number(globalPage && globalPage.total) || 0;
    const items = firsts.map(({ p, rows, total: t, error }) => {
      perPipeline[p.id] = { name: p.name, total: t || rows.length, fetched: rows.length, capped: t ? t > rows.length : rows.length >= OPP_PAGE_SIZE };
      if (error) errors.opps = error;
      return { p, rows, total: t || rows.length };
    });
    // Phase 2: remaining budget to the largest unfetched remainder
    // first — but ALL remaining pages across ALL pipelines fire in
    // ONE parallel batch (Nov 28, 2026: the old per-pipeline loop
    // awaited each pipeline's pages before starting the next, which
    // serialized the pull). Allocation is still largest-remainder
    // first, inside the same 20-page budget.
    let spent = wanted.length;
    items.sort((a, b) => ((b.total - b.rows.length) - (a.total - a.rows.length)));
    const jobs = [];
    for (const item of items) {
      if (spent >= FULL_OPP_MAX_PAGES) break;
      const remaining = item.total - item.rows.length;
      if (remaining <= 0) continue;
      const nextPage = Math.ceil(item.rows.length / OPP_PAGE_SIZE) || 1;
      const extra = Math.min(Math.ceil(remaining / OPP_PAGE_SIZE), FULL_OPP_MAX_PAGES - spent);
      if (extra <= 0) continue;
      for (let i = 0; i < extra; i++) jobs.push({ item, page: nextPage + i });
      spent += extra;
    }
    // At most SEARCH_PAGE_CONCURRENCY wide (Dec 10, 2026 — 429 storm);
    // a 429 mid-pull turns the remaining jobs into no-call nulls via
    // searchPageWithRetry, so the slice is honestly partial instead
    // of the window being hammered page after page.
    const pages = await mapWithConcurrency(jobs, SEARCH_PAGE_CONCURRENCY, ({ item, page }) =>
      searchOppsPageFiltered(ctx, item.p.id, page).catch(() => null)
        .then((pg) => ({ item, pg }))
    );
    // A null phase-2 page is a FAILED page, not an empty one: the old
    // code concatenated nothing and said nothing, so a dead page
    // silently shrank `fetched` by 100 while per-pipeline totals still
    // claimed the full count. Count failures and surface them.
    for (const { item, pg } of pages) {
      if (!pg) { phase2Failures += 1; continue; }
      item.rows = item.rows.concat((pg.opportunities || pg.data) || []);
    }
    if (phase2Failures > 0) {
      errors.opps = (errors.opps ? errors.opps + '; ' : '')
        + phase2Failures + ' opportunity page(s) failed to load — fetched count is partial';
    }
    for (const item of items) {
      perPipeline[item.p.id].fetched = item.rows.length;
      perPipeline[item.p.id].capped = item.total > item.rows.length;
      rawRows = rawRows.concat(item.rows);
      pipelineTotal += item.total;
    }
  } else {
    // Pipelines endpoint down: unfiltered pull, stage names blank.
    try {
      const r = await pageThrough((pg) => searchOppsPage(ctx, pg), FULL_OPP_MAX_PAGES);
      rawRows = r.rows;
      globalTotal = r.total;
      pipelineTotal = r.total;
    } catch (e) {
      errors.opps = String(e).slice(0, 100);
    }
  }
  // Canonical total: the larger of the global count and the
  // per-pipeline sum (see getOppCounts — the two reads can disagree
  // when HL's index is mid-update; the larger is the more complete
  // count). `unassigned` names opps in no listed pipeline.
  const total = Math.max(globalTotal, pipelineTotal);
  const unassigned = Math.max(0, total - pipelineTotal);
  // Normalize, dedupe, newest first. Page boundaries can shift while
  // the pull is in flight (a new opp lands mid-fetch), so the same
  // id can arrive on two pages — dedupe MUST happen before any
  // fetched count is final.
  const rawCount = rawRows.length;
  const seen = new Set();
  const opps = [];
  for (const o of rawRows) {
    if (!o || !o.id || seen.has(o.id)) continue;
    seen.add(o.id);
    const n = normalizeFullOpp(o, stageMap);
    if (n) opps.push(n);
  }
  opps.sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
  // L9 ROOT CAUSE (Nov 28, 2026): perPipeline[].fetched was set from
  // the RAW per-pipeline rows above — BEFORE this dedupe. The board
  // columns count the deduped opps, so whenever page boundaries
  // shifted mid-fetch the Lead column claimed 1,200 fetched while the
  // columns summed 1,103 (100 duplicate rows removed after the count
  // was frozen). Recompute every per-pipeline fetched/capped from the
  // DEDUPED rows, so fetched == sum(perPipeline.fetched) +
  // unmatchedFetched == opportunities.length, by construction. The
  // removed rows are labelled (duplicatesRemoved), never silently
  // dropped from the arithmetic.
  const duplicatesRemoved = Math.max(0, rawCount - opps.length);
  if (pipelines.length) {
    for (const id of Object.keys(perPipeline)) perPipeline[id].fetched = 0;
    for (const o of opps) {
      const entry = perPipeline[o.pipelineId];
      if (entry) entry.fetched += 1;
    }
    for (const id of Object.keys(perPipeline)) {
      perPipeline[id].capped = perPipeline[id].total > perPipeline[id].fetched;
    }
  }
  const unmatchedFetched = pipelines.length
    ? opps.filter((o) => !perPipeline[o.pipelineId]).length
    : 0;
  // Partial feed: any failed page, or a failed pipelines read that
  // forced the unfiltered fallback, means the fetched slice is
  // incomplete — clients must fail-soft on it, never render the
  // partial count as the final number.
  const partial = phase2Failures > 0 || !!errors.opps || !!errors.pipelines;
  // Phone enrichment, bounded: smallest pipelines first (deal pipelines
  // complete first), then newest — so the 3 Acquisitions deals always
  // carry phones while the Lead firehose is capped.
  const withContact = opps.filter((o) => o.contactId);
  withContact.sort((a, b) => {
    const ta = (perPipeline[a.pipelineId] && perPipeline[a.pipelineId].total) || Infinity;
    const tb = (perPipeline[b.pipelineId] && perPipeline[b.pipelineId].total) || Infinity;
    if (ta !== tb) return ta - tb;
    return new Date(b.createdAt || 0) - new Date(a.createdAt || 0);
  });
  const toEnrich = withContact.slice(0, PHONE_ENRICH_MAX);
  // Soft budget (Nov 28, 2026): phone enrichment was the 20s stall
  // (200 lookups, 20-wide = 10 sequential rounds of slow HL reads).
  // The board returns when the budget expires with the phones it
  // has — phonesPartial + the enriched count say so honestly — and
  // the page labels it. The in-flight lookups keep writing into the
  // same objects, so a later refresh picks up more phones.
  let phonesPartial = false;
  {
    let budgetTimer = null;
    const budget = new Promise((resolve) => {
      budgetTimer = setTimeout(() => resolve('budget'), PHONE_ENRICH_BUDGET_MS);
    });
    const work = mapWithConcurrency(toEnrich, PHONE_ENRICH_CONCURRENCY, async (o) => {
      o.contactPhone = await getContactPhone(o.contactId, ctx && ctx.token, ctx);
    }).then(() => 'done');
    const outcome = await Promise.race([work, budget]);
    if (outcome === 'budget') phonesPartial = true;
    else clearTimeout(budgetTimer);
  }
  const phonesEnriched = toEnrich.filter((o) => o.contactPhone).length;
  return {
    pipelines,
    opportunities: opps,
    total,
    fetched: opps.length,
    capped: total > opps.length,
    perPipeline,
    pipelineTotal,
    unassigned,
    unmatchedFetched,
    duplicatesRemoved,
    partial,
    rateLimited: !!(ctx && ctx._hlRateLimited),
    retryAfterMs: (ctx && Number.isFinite(ctx._hlRetryAfterMs)) ? ctx._hlRetryAfterMs : null,
    pageFailures: phase2Failures,
    phonesEnriched,
    phonesTotal: withContact.length,
    phonesAttempted: toEnrich.length,
    phonesPartial,
    errors,
  };
}

// ---- Hot Leads CRM motivation score ----
// The grid used to score leads ONLY from a live property lookup
// (data-api, 1 PR credit per lead). With the PR API balance at 0 every
// lookup failed and every card showed 0 / NO DATA / ARV $0 — even though
// the CRM knows plenty about these sellers. So the feed now scores each
// lead from CRM signals alone (no credits spent), and the page upgrades
// to the full property-based score only when a lookup actually succeeds.
//
// Canonical scale (same 0-100, same labels as wholesaleScoreSimple):
//   Distress /45 — distress tags on the contact (list sources) + stack
//     depth + appointment engagement + recency. Equity /35 is UNMEASURED
//     from CRM alone (needs a property lookup) so it scores 0 here and
//     the card says so; Ownership /20 — absentee tag only.
//   Honest ceiling: with equity unmeasured the CRM score tops out around
//   WARM (45 distress + up to 8 absentee). Ranking still holds — the
//   hottest seller sorts first — and HOT/LAYUP need a property lookup
//   (which upgrades the score when credits exist).

const DISTRESS_TAG_POINTS = [
  [/pre.?foreclosure/i, 18],
  [/tax.?delinquen/i, 16],
  [/probate/i, 14],
  [/code.?violation/i, 12],
  [/vacant/i, 12],
  [/lien/i, 10],
  [/bankrupt/i, 14],
];

// KB-10 warning signs (Ginn #3, Nov 5): friction markers that correlate
// with distressed, complicated deals — solar loan, heirs fighting, a
// hard-money/private loan, an attorney involved, a custom/unusual house,
// multiple liens+taxes+fines stacked. Each adds a SMALL +3 to distress
// (same 45 cap) and is surfaced in `warnings` so the card shows it.
// Judgment call: in KB-10 these are "watch out" flags, not heat, so the
// weight is deliberately small — if Troy wants them flags-only (no points)
// or negative, it is a one-line change here.
const WARNING_SIGNS = [
  [/solar/i, 'solar loan'],
  [/heir/i, 'heirs / disagreement'],
  [/hard.?money/i, 'hard-money loan'],
  [/private.?loan/i, 'private loan'],
  [/attorney/i, 'attorney involved'],
  [/lawyer/i, 'attorney involved'],
  [/lawsuit/i, 'attorney involved'],
  [/custom.?house/i, 'custom / unusual house'],
  [/unusual/i, 'custom / unusual house'],
];

// KB-10 instant-HOT triggers (Ginn #3, Nov 5): a deadline or a seller who
// wants out NOW. Any match floors the score at 55 (the HOT threshold) and
// records which trigger fired. The 30-day condition in KB-10 cannot be
// verified from tags alone, so the floor applies to any lead carrying the
// trigger tag; "pre-foreclosure" is EXCLUDED from the foreclosure trigger
// (status, not a deadline — it already scores 18 distress points).
// 'hot lead' is Troy's own tag (Irish hot-lead chain) — it is instant-HOT
// by definition.
const HOT_TRIGGER_PATTERNS = [
  [/auction/i, 'auction'],
  [/sheriff/i, 'sheriff sale'],
  [/sale.?date/i, 'sale date'],
  [/court.?date/i, 'court date'],
  [/evict/i, 'eviction'],
  [/move.?out/i, 'move-out'],
  [/hot.?lead/i, 'hot lead'],
  [/wants.?to.?sell.?now/i, 'wants to sell now'],
  [/just.?want.?it.?gone/i, 'wants it gone'],
];

function isHotTrigger(tagText) {
  if (/foreclosure/i.test(tagText) && !/pre.?foreclosure/i.test(tagText)) {
    return 'foreclosure';
  }
  for (const [re, label] of HOT_TRIGGER_PATTERNS) {
    if (re.test(tagText)) return label;
  }
  return null;
}

function scoreLabel(score) {
  return score >= 75 ? 'LAYUP' : score >= 55 ? 'HOT' : score >= 35 ? 'WARM' : score >= 15 ? 'COOL' : 'COLD';
}

// ---- Hot Leads ARV/MAO/LAO fallback (Nov 11) ----
// The Nov 10 60K comp project wrote ARV/MAO/LAO to HL custom fields, but
// getContactTags only ever returned tags + Stack Count, and renderHotLeads
// in command-center.html only ever got ARV from a live data-api lookup
// (1 PR credit per lead — fails at 0 credits). So even a fully comped lead
// still rendered ARV/MAO/LAO as "—". These helpers read the written values
// off the contact (by field ID first, by field name second) so the page can
// fall back to them with zero credits spent. Never invented: a missing,
// blank, zero, negative or non-numeric value resolves to null.
const CF_ARV_ID = 'cOE6XmJNOdVKsDNpiGqR';
const CF_MAO_ID = 'B8Mfg1TQfjjo4Dl214A2';
const CF_LAO_ID = 'JUPzLFhe7VG0PCJqL0n8';

function parseMoneyValue(v) {
  if (v == null) return null;
  const n = parseFloat(String(v).replace(/[$,\s]/g, ''));
  return (Number.isFinite(n) && n > 0) ? Math.round(n) : null;
}

function valuesFromCustomFields(cfs) {
  const list = Array.isArray(cfs) ? cfs : [];
  const byId = {};
  const byName = {};
  for (const f of list) {
    if (!f || typeof f !== 'object') continue;
    const raw = (f.fieldValue != null ? f.fieldValue : (f.value != null ? f.value : f.field_value));
    const id = String(f.id || f.customFieldId || f.fieldId || '');
    if (id) byId[id] = raw;
    const n = String(f.name || f.key || '').toLowerCase().trim();
    if (n) byName[n] = raw;
  }
  // Field ID wins (names can be relabelled in HL); name is the fallback.
  const pick = (id, names) => {
    if (id && byId[id] != null) return parseMoneyValue(byId[id]);
    for (const nm of names) {
      if (byName[nm] != null) return parseMoneyValue(byName[nm]);
    }
    return null;
  };
  return {
    arv: pick(CF_ARV_ID, ['arv']),
    mao: pick(CF_MAO_ID, ['mao']),
    lao: pick(CF_LAO_ID, ['lao']),
  };
}

// Best-effort contact read for one lead. Never throws — returns null on
// any failure so the lead still scores from stage + recency alone.
async function getContactTags(contactId, token, ctx) {
  if (!contactId) return null;
  try {
    // Shared contact-read cache (Dec 3, 2026 — HL 429 fix): the same
    // GET /contacts/{id} getContactPhone fires, one call per contact
    // per 5 min instead of one per overview per path.
    const c = await getContactRecord(contactId, token, ctx);
    if (!c) return null;
    const tags = Array.isArray(c.tags) ? c.tags.map((t) => String(t)) : [];
    // Custom fields carry the weekly-pull stack data when present
    // (List Sources / Stack Count / Stack Tier, set by name on import).
    const cfs = Array.isArray(c.customFields) ? c.customFields : [];
    const cfByName = {};
    for (const f of cfs) {
      const n = String(f.name || f.key || '').toLowerCase();
      if (n) cfByName[n] = String(f.fieldValue != null ? f.fieldValue : (f.value || ''));
    }
    // ARV/MAO/LAO written by the comp project (by field ID, name fallback).
    const vals = valuesFromCustomFields(cfs);
    return { tags, cfByName, arv: vals.arv, mao: vals.mao, lao: vals.lao };
  } catch (e) {
    return null;
  }
}

function crmScoreFor(lead, contact) {
  let distress = 0;
  const tags = (contact && contact.tags) || [];
  const tagText = tags.join(' ').toLowerCase();
  let distressTagCount = 0;
  for (const [re, pts] of DISTRESS_TAG_POINTS) {
    if (re.test(tagText)) { distress += pts; distressTagCount++; }
  }
  // Stacking: 2+ distress signals = real motivation.
  if (distressTagCount >= 2) distress += 10;
  else if (distressTagCount === 1) distress += 4;
  // Stack Count custom field, when the weekly pull set it.
  const stackN = contact && contact.cfByName ? parseInt(String(contact.cfByName['stack count'] || '').replace(/\D/g, ''), 10) : NaN;
  if (Number.isFinite(stackN)) {
    if (stackN >= 3) distress += 12;
    else if (stackN === 2) distress += 8;
    else if (stackN === 1) distress += 3;
  }
  // Engagement: a booked appointment means the seller is talking.
  const stage = String(lead.stage || '').toLowerCase();
  if (stage.includes('appointment')) distress += 10;
  else if (stage.includes('contacted') || stage.includes('qualified')) distress += 5;
  // Recency: fresh leads are hotter.
  const createdMs = lead.createdAt ? new Date(lead.createdAt).getTime() : 0;
  if (createdMs && Date.now() - createdMs <= 48 * 3600 * 1000) distress += 5;
  distress = Math.min(45, distress);
  // KB-10 warning signs: small distress nudge + surfaced for the card.
  const warnings = [];
  for (const [re, label] of WARNING_SIGNS) {
    if (re.test(tagText) && !warnings.includes(label)) warnings.push(label);
  }
  if (warnings.length) distress = Math.min(45, distress + 3 * warnings.length);
  // Equity: unmeasured from CRM alone — 0, and the card says so.
  const equity = 0;
  // Ownership: absentee tag only.
  let own = 0;
  if (/absentee/i.test(tagText)) own += 8;
  own = Math.min(20, own);
  let score = Math.max(0, Math.min(100, distress + equity + own));
  // KB-10 instant-HOT: a deadline or a seller who wants out now floors
  // the score at HOT (55) — the lead's real signals can still lift it
  // higher, but it never reads below HOT.
  const hotTrigger = isHotTrigger(tagText);
  const instantHot = hotTrigger !== null;
  if (instantHot) score = Math.max(score, 55);
  return {
    score, label: scoreLabel(score),
    parts: { distress, equity, own },
    source: 'crm',
    stackCount: Number.isFinite(stackN) ? stackN : (distressTagCount || 0),
    listSignals: tags.filter((t) => DISTRESS_TAG_POINTS.some(([re]) => re.test(t))).slice(0, 4),
    warnings,
    instantHot,
    hotTrigger,
  };
}

// Cheap score from stage + recency alone — no contact fetch. Used to
// rank leads BEFORE the contact reads so enrichment can be bounded.
// Mirrors exactly the stage/recency lines of crmScoreFor (appointment
// +10, contacted/qualified +5, created within 48h +5).
function cheapScoreFor(lead) {
  let distress = 0;
  const stage = String(lead.stage || '').toLowerCase();
  if (stage.includes('appointment')) distress += 10;
  else if (stage.includes('contacted') || stage.includes('qualified')) distress += 5;
  const createdMs = lead.createdAt ? new Date(lead.createdAt).getTime() : 0;
  if (createdMs && Date.now() - createdMs <= 48 * 3600 * 1000) distress += 5;
  distress = Math.min(45, distress);
  return { score: distress, label: scoreLabel(distress), parts: { distress, equity: 0, own: 0 }, source: 'crm-cheap' };
}

// Run fn over items with at most `limit` in flight at once. The old
// chunked loop (10 at a time, each chunk awaited) made the round count
// linear in the lead count; a pool keeps the same HL politeness bound
// per instant while cutting the sequential rounds ~in half at limit 20.
async function mapWithConcurrency(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i], i);
    }
  }
  const workers = Math.max(1, Math.min(limit, items.length));
  await Promise.all(Array.from({ length: workers }, () => worker()));
  return results;
}

function applyCrmScore(lead, contact, s) {
  lead.score = s.score;
  lead.scoreLabel = s.label;
  lead.scoreParts = s.parts;
  lead.scoreSource = s.source;
  // Written comp values from the contact (null when never comped).
  // The page falls back to these when the live lookup returns nothing.
  lead.arv = (contact && contact.arv) || null;
  lead.mao = (contact && contact.mao) || null;
  lead.lao = (contact && contact.lao) || null;
  lead.stackCount = s.stackCount;
  lead.listSignals = s.listSignals;
  lead.warnings = s.warnings;
  lead.instantHot = s.instantHot;
  lead.hotTrigger = s.hotTrigger;
}

async function enrichHotLeads(newLeads, ctx) {
  // TWO-PHASE, BOUNDED (Nov 11 speed fix). The old code contact-fetched
  // EVERY new lead in sequential chunks of 10 — 10 rounds at 100 leads,
  // and unbounded once pagination can return up to 1,000 opps, which
  // would push the overview past its 20s timeout.
  //   Phase 1: cheap-score ALL leads (stage + recency, no fetch),
  //     sort, keep the top ENRICH_LEADS_MAX (100 — exactly the old
  //     code's ceiling: it could only ever see 100 opps, so it never
  //     enriched more than ~100 leads).
  //   Phase 2: contact-fetch those 100 with ENRICH_CONCURRENCY (20)
  //     in flight — 5 rounds instead of 10 — then re-sort hottest
  //     first so the grid shows the actual top 9.
  // Honest limit: past 100 new leads, ranking below the cut is by
  // cheap signals only (scoreSource 'crm-cheap'); a tag-heavy lead
  // ranked 101st cheap cannot jump in via tags. The grid shows the
  // top 9, so the cut sits far above what renders.
  const targets = newLeads || [];
  const token = ctx && ctx.token;
  const ranked = targets.map((lead) => ({ lead, cheap: cheapScoreFor(lead) }));
  ranked.sort((a, b) => (b.cheap.score || 0) - (a.cheap.score || 0));
  const toEnrich = ranked.slice(0, ENRICH_LEADS_MAX);
  await mapWithConcurrency(toEnrich, ENRICH_CONCURRENCY, async ({ lead }) => {
    const contact = await getContactTags(lead.contactId, token, ctx);
    applyCrmScore(lead, contact, crmScoreFor(lead, contact));
  });
  for (const { lead, cheap } of ranked.slice(ENRICH_LEADS_MAX)) {
    lead.score = cheap.score;
    lead.scoreLabel = cheap.label;
    lead.scoreParts = cheap.parts;
    lead.scoreSource = cheap.source;
    lead.arv = null; lead.mao = null; lead.lao = null;
    lead.stackCount = 0; lead.listSignals = []; lead.warnings = [];
    lead.instantHot = false; lead.hotTrigger = null;
  }
  targets.sort((a, b) => (Number(b.score) || 0) - (Number(a.score) || 0));
  return newLeads;
}

function extractAddress(opp) {
  // Try custom fields, then name
  const cf = opp.customFields || opp.customField || [];
  if (Array.isArray(cf)) {
    for (const f of cf) {
      const n = String(f.name || f.key || '').toLowerCase();
      if (n.includes('address') || n.includes('property')) {
        const v = String(f.value || f.fieldValue || '').trim();
        if (v) return v;
      }
    }
  }
  return opp.name || '';
}

// ---- Contacts page support (Nov 19) ----
// Two read-only actions for contacts.html, same hlFetch / per-client
// pattern as the overview:
//   action=customfields  the location's custom-field DEFINITIONS
//                        (name + type) for the Custom Fields tab.
//   action=contactlookup&query=<phone|name|email>
//                        the best-matching HL contact with its
//                        custom-field VALUES + DND settings, for the
//                        contact detail view.
// HL reads only — no credits, no writes.

// Field definitions: HL returns { customFields: [{ id, name,
// fieldType|dataType, ... }] } (older payloads nest under data).
function normalizeCustomFieldDefs(data) {
  const list = (data && (data.customFields || data.data)) || [];
  if (!Array.isArray(list)) return [];
  return list
    .filter((f) => f && (f.id || f.name))
    .map((f) => ({
      id: String(f.id || ''),
      name: String(f.name || f.key || f.id || ''),
      type: String(f.fieldType || f.dataType || f.type || ''),
    }));
}

// HL dndSettings arrive keyed by channel ('SMS'/'Call'/'Email', any
// case) with { status: 'active' } or a plain boolean. Normalize to
// the dashboard's { sms, email, call } booleans — 'active' = ON.
function normalizeDndSettings(ds) {
  const out = { sms: false, email: false, call: false };
  if (!ds || typeof ds !== 'object') return out;
  const on = (v) => v === true || (v && typeof v === 'object' && String(v.status || '').toLowerCase() === 'active');
  for (const [k, v] of Object.entries(ds)) {
    const key = String(k).toLowerCase();
    if (key === 'sms' || key === 'text' || key === 'text messages') out.sms = on(v);
    else if (key === 'email') out.email = on(v);
    else if (key === 'call' || key === 'calls' || key === 'calls & voicemail') out.call = on(v);
  }
  return out;
}

function digitsOf(v) {
  return String(v || '').replace(/\D/g, '').slice(-10);
}

// Pick the best contact out of a /contacts/ search page: an exact
// phone-digits match wins; otherwise the first row. Returns the
// detail-view shape, or { found:false } for an empty page.
function normalizeContactLookup(data, query) {
  const list = (data && (data.contacts || data.data)) || [];
  if (!Array.isArray(list) || !list.length) return { found: false };
  const qd = digitsOf(query);
  let c = null;
  if (qd) c = list.find((x) => x && digitsOf(x.phone) === qd) || null;
  if (!c) c = list[0];
  if (!c) return { found: false };
  const cfs = Array.isArray(c.customFields) ? c.customFields : (Array.isArray(c.customField) ? c.customField : []);
  return {
    found: true,
    id: String(c.id || ''),
    name: String(c.contactName || c.name || ''),
    phone: String(c.phone || ''),
    email: String(c.email || ''),
    tags: Array.isArray(c.tags) ? c.tags.map((t) => String(t)) : [],
    dnd: c.dnd === true,
    dndChannels: normalizeDndSettings(c.dndSettings),
    customFields: cfs
      .filter((f) => f && typeof f === 'object')
      .map((f) => ({
        id: String(f.id || f.customFieldId || f.fieldId || ''),
        name: String(f.name || f.key || ''),
        value: f.fieldValue != null ? String(f.fieldValue) : (f.value != null ? String(f.value) : ''),
      })),
  };
}

// One retry on HL 429, for the lookup path ONLY (Dec 3, 2026 —
// the 84x contactlookup/customfields 500s): the Conversations panel
// fires contactlookup on every thread open, and HL rate-limits
// bursts, so a single retry after a short pause recovers most of
// them. Scoped here on purpose — the overview fires dozens of HL
// calls in parallel, and retrying all of those would blow the
// function timeout instead of helping.
// (Dec 3, 2026 — 429 fix, second half): the "short pause" was 1200ms
// — INSIDE HL's 10s burst window, so the retry landed in the same
// window and 429d again (Dec 3, 12:50 PM: both attempts failed, and
// the retry doubled the load). The retry now waits out the window HL
// names (Retry-After, else the burst-interval header, else the
// documented 10s), capped at 10s, with a little jitter so parallel
// retries do not collide again. The page fire-and-forgets the lookup
// and renders from the enrollment record meanwhile, so a late panel
// fill is invisible.
function isHl429(e) { return /HL 429/.test(String((e && e.message) || e)); }
function hlStatusOf(e) {
  const m = /HL (\d{3})/.exec(String((e && e.message) || e));
  return m ? Number(m[1]) : null;
}
function retryWaitMs(e) {
  const named = e && Number.isFinite(e.retryAfterMs) ? e.retryAfterMs : null;
  const base = named != null ? Math.min(Math.max(named, 0), 10000) : 10000;
  return base + Math.floor(Math.random() * 500);
}
async function withOne429Retry(fn) {
  try { return await fn(); }
  catch (e) {
    if (!isHl429(e)) throw e;
    await new Promise((r) => setTimeout(r, retryWaitMs(e)));
    return await fn();
  }
}

async function getCustomFieldDefs(ctx) {
  const data = await hlFetch(
    `/locations/${ctx.locationId}/customFields`,
    'GET', null, HL_VERSION_OPPORTUNITIES, ctx && ctx.token
  );
  return normalizeCustomFieldDefs(data);
}

async function lookupContact(ctx, query) {
  const data = await hlFetch(
    `/contacts/?locationId=${encodeURIComponent(ctx.locationId)}&query=${encodeURIComponent(query)}&limit=5`,
    'GET', null, HL_VERSION_OPPORTUNITIES, ctx && ctx.token
  );
  return normalizeContactLookup(data, query);
}

// Test-only export: lets node verify crmScoreFor / enrichHotLeads
// directly without a live HL call. Harmless in production — the
// Netlify handler is unchanged.
exports._test = {
  crmScoreFor, scoreLabel, isHotTrigger, parseMoneyValue, valuesFromCustomFields,
  normalizeCustomFieldDefs, normalizeDndSettings, normalizeContactLookup,
  enrichHotLeads, cheapScoreFor, mapWithConcurrency,
  bookedTodayWindowMs, filterBookedTodayEvents, mergeBookedToday, getBookedToday,
  getStageMap, searchOppsPage, getOpportunities, getSellerReplies,
  normalizePipelineList, stageDetailMap, normalizeFullOpp,
  getPipelineList, pageThrough, searchOppsPageFiltered, getContactPhone,
  getFullOpportunities, getOppCounts,
  ENRICH_LEADS_MAX, ENRICH_CONCURRENCY, OPP_PAGE_SIZE, MAX_OPP_PAGES,
  FULL_OPP_MAX_PAGES, PHONE_ENRICH_MAX, PHONE_ENRICH_CONCURRENCY,
  clearOverviewCache: () => { overviewCacheMem = null; },
  clearOppCountsCache: () => { oppCountsCacheMem = null; },
  // (Dec 3, 2026 — HL 429 fix): the stage map no longer has its own
  // cache — it is built from getPipelineList's, so clearing the stage
  // map IS clearing the pipeline list. Kept under the old name so
  // existing suites (cc-pipeline-board-test resetCaches) keep working.
  clearStageMapCache: () => { pipelineListCache = null; },
  clearPipelineListCache: () => { pipelineListCache = null; },
  clearFullOppsCache: () => { fullOppsCacheMem = null; fullOppsLastGoodMem = null; fullOppsPartialCacheMem = null; fullOppsInflight.clear(); },
  clearContactReadCache: () => { contactReadCache.clear(); },
  withOne429Retry, retryWaitMs, retryAfterMsFrom, searchPageWithRetry, noteHl429,
};

// In-memory overview cache (120s): the home page refreshes every
// 60s, so a warm function serves every other refresh from cache
// instead of re-hitting HL. (Dec 3, 2026 — HL 429 fix: the old 30s
// TTL expired before every 60s poll, so EVERY tick fired a fresh
// ~150-call HL burst — over the 100-requests-per-10s cap on its own.
// At 120s, two of three ticks are cache hits; the remaining fresh
// burst is ~50 calls once the contact-read cache below is warm.
// Staleness is ≤2 min on slowly-moving totals; the live reply/sends
// tiles read the Blobs-backed stats endpoint, not this cache.) The
// payload carries `cached` so the UI never mistakes a cached read
// for a fresh one. Cold starts and >120s gaps re-fetch.
// KEYED PER CLIENT (locationId): without the key, Troy's cached
// overview could be served to another client's request.
let overviewCacheMem = null; // { key, body, at }
const OVERVIEW_CACHE_TTL_MS = 120000;
// getOpportunities cache (120s, keyed per client + pipeline filter) —
// same shape as the overview cache; the full pull is the expensive
// one (up to 20 search pages + phone lookups), so the second load
// inside 120s must not re-hit HL.
let fullOppsCacheMem = null;
// Dec 10, 2026 evening — last-good + short partial cache + in-flight
// dedupe for the full pull. The Dec 10 "never cache a partial" rule
// stopped a flaky slice poisoning 120 s, but it also meant EVERY load
// during a 429 window re-fired the whole ~220-call pull (KPI even
// auto-retried 1.2 s later), keeping the window saturated. Now: a
// partial pull serves the last GOOD slice (<=30 min old, labelled
// stale with its real fetchedAt) when one exists on this instance;
// with no last good, the partial itself is cached 60 s so refreshes
// stop re-bursting; and concurrent identical pulls on one instance
// share a single invocation. In-memory only — a cold instance has no
// last good and pulls live, honestly labelled. A stage move clears
// all three so a moved deal never renders from a stale slice.
let fullOppsLastGoodMem = null; // { key, body, at }
let fullOppsPartialCacheMem = null; // { key, body, at }
const fullOppsInflight = new Map(); // cacheKey -> Promise<body>
const FULL_OPPS_PARTIAL_TTL_MS = 60000;
const FULL_OPPS_LAST_GOOD_TTL_MS = 1800000; // { key, body, at }
// oppCounts cache (120s, keyed per client) — the totals read is cheap
// but the overview + pipeline board + KPI snapshot all ask for it.
let oppCountsCacheMem = null; // { key, body, at }

exports.handler = async (event) => {
  if (event.httpMethod === 'OPTIONS') return { statusCode: 200, headers: corsHeaders, body: '' };
  const action = (event.queryStringParameters && event.queryStringParameters.action) || 'overview';

  // Kill switch v2 (Nov 19): the live status override, read ONCE per
  // request and passed into resolveClientData below. Troy and the
  // neutral default never consult the store (Troy can never be
  // suspended; the neutral client has no data anyway). getOverride
  // never throws — null means "no override / store unreadable" and
  // resolution falls back to the client's config flag, so a store
  // outage changes nothing here.
  const baseClient = resolveClient(event);
  let statusOverride = null;
  if (!baseClient.isTroy && !baseClient.isNeutral) {
    statusOverride = await getOverride(event, baseClient.subdomain);
  }

  try {
    if (action === 'overview') {
      // Per-client: location/calendar/token resolve from the request
      // (lib-client.js). Unknown subdomain -> null -> honest 400.
      // NEVER Troy's feed: serving his live CRM data to a stranger's
      // subdomain would be a data leak, not a fallback.
      const ctx = resolveClientData(event, statusOverride);
      if (!ctx) {
        return { statusCode: 400, headers: corsHeaders, body: JSON.stringify({ ok: false, error: 'unknown client — no location configured for this subdomain' }) };
      }
      if (overviewCacheMem && overviewCacheMem.key === ctx.locationId && (Date.now() - overviewCacheMem.at) < OVERVIEW_CACHE_TTL_MS) {
        return { statusCode: 200, headers: corsHeaders, body: JSON.stringify({ ...overviewCacheMem.body, cached: true }) };
      }
      const [replies, booked, opps, counts] = await Promise.all([
        getSellerReplies(ctx),
        getBookedToday(ctx, event),
        getOpportunities(ctx),
        // ONE totals source (Nov 28, 2026): oppCounts reads the global
        // total + per-pipeline totals in ~1-2s. totalOpps below comes
        // from it — never from the 1,000-row classification slice, so
        // the KPI snapshot and the Pipeline board (which reads the
        // same endpoint) can never disagree. A counts failure falls
        // back to the slice's own total, labelled by totalSource.
        getOppCounts(ctx).catch((e) => ({ total: 0, perPipeline: {}, pipelineTotal: 0, unassigned: 0, errors: { opps: String((e && e.message) || e).slice(0, 100) } })),
      ]);
      // Hot Leads dedupe (Nov 28, 2026): HL holds duplicate opps for
      // one contact (two "—" New Lead rows, same seller, same score),
      // and the board rendered both. Same contactId = same lead:
      // keep the first (newest) row. Rows with no contactId are kept
      // — identity cannot be proven for them here. The page dedupes
      // again as a backstop (renderHotLeads), so a feed change cannot
      // re-open it.
      // SNAPSHOT CENSUS (Nov 28, 2026 — L12): the stage census MUST
      // be counted BEFORE this display dedupe. The old code counted
      // newLeads AFTER deduping, so the snapshot's New Leads bar
      // (900) sat 100 short of the fetched basis (1,000) and 100
      // opps sat in no bucket. newLeadsCount below is the pre-dedupe
      // count; hotLeadsCount is the deduped display count.
      const newLeadsCount = (opps.newLeads || []).length;
      {
        const seenLead = new Set();
        opps.newLeads = (opps.newLeads || []).filter((l) => {
          if (!l || typeof l !== 'object') return false;
          const key = String(l.contactId || '').trim();
          if (!key) return true;
          if (seenLead.has(key)) return false;
          seenLead.add(key);
          return true;
        });
      }
      // Hot Leads scores come from CRM signals (no credits spent) — see
      // enrichHotLeads above. Best-effort: a failure here never breaks
      // the overview; leads just render without a score.
      try { await enrichHotLeads(opps.newLeads, ctx); } catch (e) { /* keep unscored */ }
      // Closed Volume = sum of closed deal values (GROSS volume, not
      // profit — no fee/cost data exists to compute real profit).
      const closedVolume = opps.closed.reduce((s, o) => s + (Number(o.monetaryValue) || 0), 0);
      // Close rate = closed ÷ fetched opps. Pagination (up to 1,000)
      // means the denominator is now the fetched count, not the old
      // first-100; closeRateCapped is true whenever HL's total exceeds
      // what was fetched, and the page labels the fetched count.
      const closeRate = opps.fetched > 0 ? Math.round((opps.closed.length / opps.fetched) * 100) : 0;
      const closeRateCapped = !!opps.capped;
      // totalOpps is the CANONICAL total from oppCounts (one source
      // for this page and the Pipeline board). When counts failed,
      // fall back to the slice's own total and say so (totalSource).
      const countsOk = counts && Number(counts.total) > 0;
      const totalOpps = countsOk ? Number(counts.total) : opps.total;
      const body = {
        ok: true,
        sellerReplies: replies.count,
        recentReplies: replies.recent,
        bookedToday: booked.count,
        bookedTodayAppointments: booked.bookedAppointments || [],
        happeningToday: booked.happeningCount != null ? booked.happeningCount : (booked.appointments || []).length,
        bookedSource: booked.bookedSource || null,
        bookedRawCount: booked.rawCount || 0,
        todayAppointments: booked.appointments,
        underContract: opps.underContract.length,
        underContractDeals: opps.underContract.slice(0, 10),
        newLeads: opps.newLeads.slice(0, 9),
        newLeadsCount,
        hotLeadsCount: opps.newLeads.length,
        // Snapshot accounting (Nov 28, 2026 — L12): with the
        // pre-dedupe newLeadsCount above, the stage bars sum to
        // fetched − lost; `oppsUnclassified` is the bucket for open
        // opps whose stage matched no bucket, `oppsLost` the
        // lost/abandoned rows excluded by design. Identity:
        // newLeadsCount + underContract + closedCount +
        // oppsUnclassified + oppsLost === oppsFetched.
        oppsLost: opps.lost || 0,
        oppsUnclassified: opps.unclassified || 0,
        closedCount: opps.closed.length,
        closedVolume,
        closeRate,
        closeRateCapped,
        totalOpps,
        oppsFetched: opps.fetched,
        oppsTotal: totalOpps,
        totalSource: countsOk ? 'oppCounts' : 'opps-slice',
        // Per-pipeline totals + opps in no listed pipeline, from the
        // same counts read — the KPI snapshot labels the basis.
        oppPerPipeline: (counts && counts.perPipeline) || {},
        oppUnassigned: (counts && counts.unassigned) || 0,
        // Per-source errors (null when fine) so a silent zero is never
        // mistaken for "nothing happening" again.
        errors: { replies: replies.error || null, booked: booked.error || null, opps: opps.error || null },
        // Dec 10, 2026: the old system rate-limited this pull — clients
        // say so calmly and do NOT auto-retry into the same window.
        rateLimited: !!ctx._hlRateLimited,
        // fetchedAt is built from Date.now() (not `new Date()`) so a
        // mocked clock moves it too — the health-check suite simulates
        // 9:30 PM by stubbing Date.now, and `new Date()` ignores that
        // stub, which made a fresh read look 576 min stale.
        fetchedAt: new Date(Date.now()).toISOString(),
        cached: false,
      };
      overviewCacheMem = { key: ctx.locationId, body, at: Date.now() };
      return {
        statusCode: 200,
        headers: corsHeaders,
        body: JSON.stringify(body),
      };
    }
    if (action === 'oppCounts') {
      // Lightweight totals read (Nov 28, 2026): the ONE totals source
      // for the Pipeline board + KPI snapshot. No rows, no enrichment
      // — answers in ~1-2s. Same 120s cache shape as the overview.
      const ctx = resolveClientData(event, statusOverride);
      if (!ctx) {
        return { statusCode: 400, headers: corsHeaders, body: JSON.stringify({ ok: false, error: 'unknown client — no location configured for this subdomain' }) };
      }
      if (oppCountsCacheMem && oppCountsCacheMem.key === ctx.locationId && (Date.now() - oppCountsCacheMem.at) < OVERVIEW_CACHE_TTL_MS) {
        return { statusCode: 200, headers: corsHeaders, body: JSON.stringify({ ...oppCountsCacheMem.body, cached: true }) };
      }
      const counts = await getOppCounts(ctx);
      const body = {
        ok: true,
        ...counts,
        fetchedAt: new Date(Date.now()).toISOString(),
        cached: false,
      };
      oppCountsCacheMem = { key: ctx.locationId, body, at: Date.now() };
      return {
        statusCode: 200,
        headers: corsHeaders,
        body: JSON.stringify(body),
      };
    }
    if (action === 'getOpportunities') {
      // Full pipeline board feed: every pipeline + stage from HL,
      // every fetched opportunity with stage name, value, contact
      // phone + id, pipeline, and dates. Optional ?pipeline=<id>
      // narrows to one pipeline. Read-only; HL reads only.
      const ctx = resolveClientData(event, statusOverride);
      if (!ctx) {
        return { statusCode: 400, headers: corsHeaders, body: JSON.stringify({ ok: false, error: 'unknown client — no location configured for this subdomain' }) };
      }
      const onlyPipeline = String((event.queryStringParameters && event.queryStringParameters.pipeline) || '').trim() || null;
      const cacheKey = ctx.locationId + '|' + (onlyPipeline || 'all');
      if (fullOppsCacheMem && fullOppsCacheMem.key === cacheKey && (Date.now() - fullOppsCacheMem.at) < OVERVIEW_CACHE_TTL_MS) {
        return { statusCode: 200, headers: corsHeaders, body: JSON.stringify({ ...fullOppsCacheMem.body, cached: true }) };
      }
      if (fullOppsPartialCacheMem && fullOppsPartialCacheMem.key === cacheKey && (Date.now() - fullOppsPartialCacheMem.at) < FULL_OPPS_PARTIAL_TTL_MS) {
        return { statusCode: 200, headers: corsHeaders, body: JSON.stringify({ ...fullOppsPartialCacheMem.body, cached: true }) };
      }
      // One live pull per cache key per instance (Dec 10, 2026): the KPI
      // page and the Pipeline board asking at once used to fire two
      // full pulls into the same rate-limit window.
      let pull = fullOppsInflight.get(cacheKey);
      if (!pull) {
        pull = (async () => {
          const full = await getFullOpportunities(ctx, onlyPipeline);
          const body = {
            ok: true,
            ...full,
            fetchedAt: new Date(Date.now()).toISOString(),
            cached: false,
          };
          const isPartialBody = !!(full.partial || (full.errors && (full.errors.opps || full.errors.pipelines)));
          if (!isPartialBody) {
            fullOppsCacheMem = { key: cacheKey, body, at: Date.now() };
            fullOppsLastGoodMem = { key: cacheKey, body, at: Date.now() };
            if (fullOppsPartialCacheMem && fullOppsPartialCacheMem.key === cacheKey) fullOppsPartialCacheMem = null;
            return body;
          }
          // Partial / rate-limited: last good slice wins when this
          // instance has one (labelled stale, real fetchedAt kept —
          // never passed off as fresh); otherwise the honest partial.
          // Either way the answer is cached 60 s (see the cache note
          // above) so the next refresh does not re-burst the window.
          let served = body;
          if (fullOppsLastGoodMem && fullOppsLastGoodMem.key === cacheKey
              && (Date.now() - fullOppsLastGoodMem.at) < FULL_OPPS_LAST_GOOD_TTL_MS) {
            served = {
              ...fullOppsLastGoodMem.body,
              cached: true,
              stale: true,
              staleReason: full.rateLimited ? 'old-system rate limit' : 'partial old-system feed',
              rateLimited: !!full.rateLimited,
            };
          }
          fullOppsPartialCacheMem = { key: cacheKey, body: served, at: Date.now() };
          return served;
        })();
        fullOppsInflight.set(cacheKey, pull);
        const drop = () => { if (fullOppsInflight.get(cacheKey) === pull) fullOppsInflight.delete(cacheKey); };
        pull.then(drop, drop);
      }
      const body = await pull;
      return {
        statusCode: 200,
        headers: corsHeaders,
        body: JSON.stringify(body),
      };
    }
    if (action === 'updateOpportunity') {
      // Pipeline board stage move (Nov 27, 2026): the board was
      // read-only, so a deal could not be moved the way HL moves it.
      // PUT /opportunities/{id} { pipelineStageId } — verified live
      // against the pinned HL catalog (ghl execute-operation dry-run:
      // method PUT, camelCase pipelineStageId). POST only: a stage
      // change is a write and must never happen on a GET. The
      // full-opps cache is invalidated so the next board load shows
      // the move; the page itself re-renders in place from the
      // response and does not refetch.
      if (event.httpMethod !== 'POST') {
        return { statusCode: 405, headers: corsHeaders, body: JSON.stringify({ ok: false, error: 'updateOpportunity requires POST' }) };
      }
      const ctx = resolveClientData(event, statusOverride);
      if (!ctx) {
        return { statusCode: 400, headers: corsHeaders, body: JSON.stringify({ ok: false, error: 'unknown client — no location configured for this subdomain' }) };
      }
      let body = {};
      try {
        body = JSON.parse(event.body || '{}');
      } catch (e) {
        return { statusCode: 400, headers: corsHeaders, body: JSON.stringify({ ok: false, error: 'invalid JSON body' }) };
      }
      const oppId = String(body.id || '').trim();
      const stageId = String(body.pipelineStageId || '').trim();
      if (!oppId || !stageId) {
        return { statusCode: 400, headers: corsHeaders, body: JSON.stringify({ ok: false, error: 'id and pipelineStageId are required' }) };
      }
      await hlFetch(
        `/opportunities/${encodeURIComponent(oppId)}`,
        'PUT',
        { pipelineStageId: stageId },
        HL_VERSION_OPPORTUNITIES,
        ctx.token
      );
      fullOppsCacheMem = null;
      fullOppsLastGoodMem = null; // a moved deal must never render from a stale slice
      fullOppsPartialCacheMem = null;
      return {
        statusCode: 200,
        headers: corsHeaders,
        body: JSON.stringify({ ok: true, id: oppId, pipelineStageId: stageId }),
      };
    }
    if (action === 'customfields' || action === 'contactlookup') {
      const ctx = resolveClientData(event, statusOverride);
      if (!ctx) {
        return { statusCode: 400, headers: corsHeaders, body: JSON.stringify({ ok: false, error: 'unknown client — no location configured for this subdomain' }) };
      }
      // (Dec 3, 2026 — 84x 500s, 83 contactlookup + 1 customfields)
      // These two actions used to let ANY HighLevel rejection (429 /
      // 401 / ...) escape to the outer catch, which returned a bare
      // 500 and logged NOTHING — Netlify showed only Duration lines,
      // so the upstream cause was invisible. Now: one 429 retry,
      // then a fail-soft 200 { ok:false } — the exact shape every
      // caller already handles (conversations.html returns silently,
      // contacts.html + index.html render "CRM lookup unavailable"),
      // with the upstream status LOGGED and returned, so the next
      // failure names its cause: 429 = HL rate limit (retry/backoff),
      // 401 = dead token — rotate HL_API_TOKEN in Netlify env, not
      // code. The overview already degrades this way (200 + error
      // fields); these two actions were the only ones that 500d.
      try {
        if (action === 'customfields') {
          const fields = await withOne429Retry(() => getCustomFieldDefs(ctx));
          return { statusCode: 200, headers: corsHeaders, body: JSON.stringify({ ok: true, fields, count: fields.length }) };
        }
        const q = String((event.queryStringParameters && event.queryStringParameters.query) || '').trim();
        if (!q) {
          return { statusCode: 400, headers: corsHeaders, body: JSON.stringify({ ok: false, error: 'Missing query' }) };
        }
        const contact = await withOne429Retry(() => lookupContact(ctx, q));
        return { statusCode: 200, headers: corsHeaders, body: JSON.stringify({ ok: true, contact }) };
      } catch (e) {
        const upstreamStatus = hlStatusOf(e);
        console.error('[cc-data] ' + action + ' failed: ' + String((e && e.message) || e).slice(0, 200));
        return { statusCode: 200, headers: corsHeaders, body: JSON.stringify({ ok: false, error: 'Contact lookup failed' + (upstreamStatus ? ' (' + upstreamStatus + ')' : ''), upstreamStatus: upstreamStatus || undefined }) };
      }
    }
    return { statusCode: 400, headers: corsHeaders, body: JSON.stringify({ error: 'Unknown action' }) };
  } catch (err) {
    // (Dec 3, 2026) the old catch returned the 500 with no log line
    // at all — the "Duration lines only" symptom. Log every 500.
    console.error('[cc-data] action=' + action + ' failed: ' + String((err && err.message) || err).slice(0, 300));
    return { statusCode: 500, headers: corsHeaders, body: JSON.stringify({ error: 'cc-data failed', detail: String(err).slice(0, 200) }) };
  }
};
