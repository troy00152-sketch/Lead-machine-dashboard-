// netlify/functions/cc-call-api.js
// Single-call placement from a Conversations thread: call ONE seller
// from the thread screen (not the triple-line dialer). The seller leg
// is placed via Telnyx Call Control with answering-machine detection;
// the agent leg rings the agent's registered WebRTC client (the same
// telephony credential cc-voice-token.js created) and
// telnyx-voice-webhook.js bridges the two legs once the seller answers
// AND the agent has answered (AMD is a parallel 'possible voicemail'
// label, never a bridge gate — Nov 26, 2026, Telnyx research: bridge
// on call.answered).
//
// Pairings live in the 'cc-dialer' Blobs store under 'thread-calls':
//   {calls: {<sellerCallControlId>: {key, phone, sellerLeg, agentLeg,
//     status: 'dialing'|'bridged'|'machine'|'ended', agentAnswered,
//     sellerHuman, sellerAnswered, startedAt, updatedAt}}}
// Buyer-blast forward records live in the SAME doc under 'forwards'
// (Dec 3, 2026 — the transfer owns the call, not the thread-call
// state machine, so a forward is deliberately NOT a pairing):
//   {forwards: {<callerCallControlId>: {key, route: 'buyer-forward',
//     market, phone, from, to, sellerLeg, forwardLeg,
//     status: 'forwarding'|'bridged'|'ended', wasBridged, bridgedAt,
//     endedAt, agentAnswered, sellerAnswered, loggedToThread,
//     fallbackTaken, startedAt, updatedAt}}}
// The sweep and watchdog only read .calls, so a forward record is
// invisible to both. telnyx-voice-webhook.js drives forwards via
// exports._thread.findForward.
// telnyx-voice-webhook.js drives them via exports._thread.
//
// FAIL CLOSED: voice not configured -> 503 {configured:false};
// no agent voice credential yet -> 503. Nothing ever fakes a call.
// lm_auth-gated, same HMAC as cc-conversations-api.js.
'use strict';

const crypto = require('crypto');

let blobs = null;
try {
  blobs = require('@netlify/blobs');
} catch (e) {
  blobs = null;
}

const telnyxLibDefault = require('./telnyx-lib');
const voiceDefault = require('./telnyx-voice-lib');
const rotation = require('./dialer-rotation');

const DIALER_STORE = 'cc-dialer';
const CONV_STORE = 'cc-conversations';
const THREAD_CALLS_KEY = 'thread-calls';
const CREDENTIAL_KEY = 'voice-credential';
const IRISH_CALLER_KEY = 'irish-caller'; // her five dedicated Birmingham numbers (cc-dialer-api sets them)
const IRISH_ACCESS_KEY = 'irish-access'; // Troy's shut-down switch (cc-dialer-api sets it)
const SIP_DOMAIN = 'sip.telnyx.com';

// Actions the Irish calling login may run: the manual-call actions
// its dialer needs. Everything else (thread history beyond its own
// calls, admin surfaces) stays full-login only. 'recents' is handled
// separately — empty for her, never Troy's history.
const IRISH_ALLOWED_ACTIONS = new Set([
  'presence', 'start', 'status', 'hangup', 'disposition',
  'inbound', 'ringing-inbound', 'redial-inbound', 'redial-agent', 'recover-bridge',
]);

// ---- Irish's dedicated calling numbers (read-only here) ----
// Her five dedicated Indy numbers live in the cc-dialer store
// ('irish-caller' key, set by Troy's full login via cc-dialer-api).
// Absent until Troy supplies them — a manual dial then refuses
// outright, never silently falling back to a shared-pool number.
async function irishAccessEnabled(event) {
  try {
    const doc = await readJson(dialerStore(event), IRISH_ACCESS_KEY);
    return !(doc && doc.enabled === false);
  } catch (e) { return true; }
}
async function loadIrishCaller(event) {
  try {
    const doc = await readJson(dialerStore(event), IRISH_CALLER_KEY);
    if (!doc || !Array.isArray(doc.numbers)) return null;
    return doc;
  } catch (e) {
    return null;
  }
}

// ---- call history + dispositions (GoHighLevel shape, Nov 26, 2026) ----
// Finished thread calls land in the conversation thread as a call
// entry ("Call completed" / "Missed call" / "Voicemail") with a
// Details dialog — exactly what HighLevel renders for past calls.
// No duration, no recording, no transcript (HL shows none either).
// Post-call dispositions are HighLevel's six custom dispositions
// (created 2026-10-28): "Voicemail" is a post-call outcome label,
// not a drop action — there is no voicemail-drop button anywhere.
const HL_DISPOSITIONS = ['No Answer', 'Voicemail', 'Follow Up', 'Requested Appointment', 'Not Interested', 'Incorrect Number'];
const DISPOSITIONS_KEY = 'call-dispositions';
const THREAD_INDEX_KEY = 'index';
const MAX_THREAD_MESSAGES = 500;

// ---- injectable dependencies (tests) ----
const deps = {
  dialerStoreFactory: null,
  convStoreFactory: null,
  voiceLib: null,
  telnyxLib: null,
};
function voiceLib() {
  return deps.voiceLib || voiceDefault;
}
function telnyxLib() {
  return deps.telnyxLib || telnyxLibDefault;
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

// ---- auth: verify the dashboard lm_auth cookie (same HMAC as gate.ts) ----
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
const forbidden = () => json(403, { error: 'Calling access only — thread calls are started from the full dashboard login.' });
const ccAuth = require('./cc-auth');
const push = require('./cc-push');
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

// ---- config helpers ----
// The voice lib's config surface is voiceConfig() today; accept a
// voiceConfigured() boolean helper too so either shape works.
function isVoiceConfigured(v) {
  if (typeof v.voiceConfigured === 'function') return !!v.voiceConfigured();
  if (typeof v.voiceConfig === 'function') return !!v.voiceConfig().configured;
  return false;
}
// Caller-ID pick: telnyx-lib's pool picker (pickSender; a
// pickFromNumber alias is accepted when present).
function pickFromNumber(market) {
  const lib = telnyxLib();
  if (typeof lib.pickFromNumber === 'function') return lib.pickFromNumber(market);
  return lib.pickSender(market);
}

// The agent SIP URI comes from the telephony credential record
// cc-voice-token.js cached in the 'cc-dialer' store — exactly the
// record/derivation cc-dialer-api's start flow relies on the page
// having created (sip:<username>@sip.telnyx.com).
async function agentSipUri(event) {
  const s = dialerStore(event);
  const cred = await readJson(s, CREDENTIAL_KEY);
  if (!cred) return null;
  if (cred.sipUri) return String(cred.sipUri);
  const username = cred.username || cred.user_name;
  if (username) return 'sip:' + username + '@' + SIP_DOMAIN;
  return null;
}

// Usernames of every voice credential we have minted (one per browser
// surface since Nov 26, 2026 — see cc-voice-token.js). A page-reported
// agent SIP URI is trusted ONLY when its username is one of these:
// the URI is how the server addresses that page's WebRTC client, and
// an arbitrary SIP URI must never be dialable from here.
const VOICE_CREDENTIAL_KEYS = [
  'voice-credential',
  'voice-credential-conversations',
  'voice-credential-dialer',
  'voice-credential-irish',
];
async function knownVoiceUsernames(event) {
  const s = dialerStore(event);
  const names = new Set();
  for (const key of VOICE_CREDENTIAL_KEYS) {
    try {
      const cred = await readJson(s, key);
      const u = cred && (cred.username || cred.user_name);
      if (u) names.add(String(u));
    } catch (e) { /* a missing record just is not a known username */ }
  }
  return names;
}
// Prefer the SIP URI the calling page reports (its own registered
// client identity — the dialer session flow already works this way
// via session.agentSipUri). Fall back to the stored default
// credential's URI when the page sends none or an unknown one.
async function resolveAgentSipUri(event, reported) {
  if (reported && typeof reported === 'string') {
    const m = /^sip:([A-Za-z0-9._-]+)@sip\.telnyx\.com$/i.exec(reported.trim());
    if (m) {
      const known = await knownVoiceUsernames(event);
      if (known.has(m[1])) return 'sip:' + m[1] + '@' + SIP_DOMAIN;
    }
  }
  return agentSipUri(event);
}

// ---- pairing records (shared with telnyx-voice-webhook.js) ----
// ANTI-CLOBBER (Dec 11, 2026 — Troy's 9 AM silent seller + 11 AM
// background-ringing disconnect). Every pairing lives in ONE Blobs
// doc and every writer used to do an unversioned whole-doc
// read-modify-write: the 1-minute sweep loaded once, made Telnyx
// calls, then unconditionally saved its old snapshot — erasing a
// call started/bridged during the tick (seller answered into
// silence, no thread entry, orphan recording) or reverting a
// bridged call to unanswered, after which the next tick hung the
// live agent leg / re-dialed a fresh ringing leg / hung both.
//
// The fix is a 3-WAY MERGE at save time, here in the ONE shared
// save path (cc-call-api, telnyx-voice-webhook and cc-inbound-sweep
// all go through loadPairings/savePairings — verified Dec 11):
//   * loadPairings stamps a NON-ENUMERABLE deep-clone base (_base,
//     never serialized) of exactly what this caller loaded.
//   * savePairings RELOADS the latest doc and merges per record id,
//     for both `calls` and `forwards`:
//       - in latest, missing in snapshot, NOT in base -> a call
//         another writer created meanwhile: KEPT, always.
//       - in latest, missing in snapshot, IN base -> this caller
//         deleted it on purpose (forward prune / failed transfer;
//         `calls` records are never deleted in code): stays deleted.
//       - snapshot unchanged vs base -> latest wins wholesale.
//       - latest unchanged vs base -> snapshot wins wholesale.
//       - both changed -> field merge (mergePairingRecord below):
//         fields only one side changed take that side; fields both
//         changed take the side with the later updatedAt, EXCEPT
//         the monotonic protections, which always win.
//   * Monotonic protections (both-changed, and the no-base fallback
//     for a doc that never went through loadPairings):
//       - progress flags never go true -> false: agentAnswered,
//         sellerAnswered, sellerHuman, wasBridged, loggedToThread,
//         samAnswered, samAttempted, fallbackAttempted,
//         agentRedialed, redialed. (fallbackAwaitingAmd is NOT in
//         the list — it legitimately goes true -> false on a verdict.)
//       - status never regresses: dialing/forwarding < ringing <
//         answered/machine < bridged. 'ended' is terminal with one
//         guard: ended vs bridged is decided by time — a hangup
//         stamped at/after bridgedAt is the real end of a bridged
//         call and wins; an 'ended' stamped BEFORE bridgedAt is a
//         stale writer that never saw the bridge, so bridged wins
//         and the stale endedAt/endReason are dropped. ended vs
//         anything unbridged wins (terminal), flags still merge.
//         Missing endedAt/bridgedAt fall back to that side's
//         updatedAt. wasBridged is set whenever either side bridged.
//       - agentLegs is a 3-way set merge: legs either side ADDED vs
//         base survive, legs either side REMOVED vs base (loser
//         prune, redial replacement, Sam transition) stay removed —
//         a plain union would resurrect hung-up loser legs.
//       - retry counters take the max; bridgedAt/startedAt the
//         earliest non-null; recording/logged fields are never lost
//         to a side that simply does not have them yet.
//   * The merge mutates the caller's records IN PLACE (callers hold
//     `rec` references across saves — Sam path, sweep) and re-stamps
//     _base after a successful write, so a second save 3-ways
//     against what was actually written.
// Residual window: Blobs has no compare-and-swap here, so reload ->
// write is still racy in principle — but the window shrinks from a
// whole sweep tick / webhook handler to milliseconds, and the next
// writer's merge repairs flags/status rather than reverting them.
//
// LOAD FAILURE (same fix): readJson swallows store errors into null,
// so a Blobs hiccup used to read as {calls:{}} and the next save
// WIPED every pairing. loadPairings now reads strictly: a missing
// doc is a legit empty store; a store ERROR (retried once) or a
// malformed existing doc returns an empty doc marked _loadFailed —
// probes still fail soft, but savePairings REFUSES to write it.
const PAIRING_PROGRESS_FLAGS = ['agentAnswered', 'sellerAnswered', 'sellerHuman', 'wasBridged', 'loggedToThread', 'samAnswered', 'samAttempted', 'fallbackAttempted', 'agentRedialed', 'redialed', 'startLogged'];
const PAIRING_STATUS_RANK = { dialing: 1, forwarding: 1, ringing: 2, answered: 3, machine: 3, bridged: 4 };
const PAIRING_COUNTERS = ['bridgeRetries', 'inboundAnswerRetries', 'agentRedialCount'];
function pairingClone(v) {
  return v === undefined ? undefined : JSON.parse(JSON.stringify(v));
}
function pairingSame(a, b) {
  return JSON.stringify(a === undefined ? null : a) === JSON.stringify(b === undefined ? null : b);
}
function stampPairingsBase(obj) {
  try {
    Object.defineProperty(obj, '_base', {
      value: pairingClone({ calls: obj.calls || {}, forwards: obj.forwards || {} }),
      writable: true, configurable: true, enumerable: false,
    });
  } catch (e) { /* a frozen doc just falls back to the no-base merge */ }
  return obj;
}
async function readPairingsStrict(event) {
  const s = dialerStore(event);
  let box = null;
  let lastErr = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      box = await s.get(THREAD_CALLS_KEY, { type: 'json' });
      lastErr = null;
      break;
    } catch (e) {
      lastErr = e;
    }
  }
  if (lastErr) throw lastErr;
  if (box === null || box === undefined) return { calls: {} };
  if (typeof box !== 'object' || !box.calls || typeof box.calls !== 'object') {
    throw new Error('thread-calls doc exists but is malformed — refusing to treat it as empty');
  }
  return box;
}
async function loadPairings(event) {
  try {
    return stampPairingsBase(await readPairingsStrict(event));
  } catch (e) {
    // Fail soft for READERS (the voice webhook probes pairings on
    // every call event; a store hiccup must never break the dialer
    // path) — but marked, so savePairings can never write this
    // empty doc over the real one (Dec 11, 2026).
    console.error('[cc-call-api] pairings load failed (save will refuse):', String((e && e.message) || e));
    const empty = { calls: {} };
    Object.defineProperty(empty, '_loadFailed', { value: true, writable: true, configurable: true, enumerable: false });
    return empty;
  }
}
function mergePairingStatus(snap, latest, out) {
  const a = snap.status || '';
  const b = latest.status || '';
  if (a === b) { out.status = a || b; return; }
  const timeOf = (rec, field) => (typeof rec[field] === 'number' ? rec[field] : (typeof rec.updatedAt === 'number' ? rec.updatedAt : 0));
  if (a === 'ended' || b === 'ended') {
    const endedRec = a === 'ended' ? snap : latest;
    const otherRec = a === 'ended' ? latest : snap;
    const other = a === 'ended' ? b : a;
    if (other === 'bridged' && timeOf(endedRec, 'endedAt') < timeOf(otherRec, 'bridgedAt')) {
      // Stale 'ended' from a writer that never saw the bridge.
      out.status = 'bridged';
      out.wasBridged = true;
      delete out.endedAt;
      delete out.endReason;
      return;
    }
    out.status = 'ended';
    if (other === 'bridged' || snap.wasBridged || latest.wasBridged) out.wasBridged = true;
    const endedAt = typeof endedRec.endedAt === 'number' ? endedRec.endedAt : (typeof out.endedAt === 'number' ? out.endedAt : null);
    if (endedAt) out.endedAt = endedAt;
    return;
  }
  const ra = PAIRING_STATUS_RANK[a] || 0;
  const rb = PAIRING_STATUS_RANK[b] || 0;
  out.status = ra >= rb ? a : b;
  if (out.status === 'bridged') out.wasBridged = true;
}
function mergePairingRecord(base, snap, latest) {
  const out = {};
  const snapNewer = (snap.updatedAt || 0) >= (latest.updatedAt || 0);
  const keys = new Set([...Object.keys(base || {}), ...Object.keys(snap), ...Object.keys(latest)]);
  for (const k of keys) {
    if (k === 'status' || k === 'agentLegs' || k === 'supersededLegs') continue; // handled below
    const bv = base ? base[k] : undefined;
    const sv = snap[k];
    const lv = latest[k];
    let v;
    if (base && pairingSame(sv, bv)) v = lv;            // only latest changed it
    else if (base && pairingSame(lv, bv)) v = sv;       // only snapshot changed it
    else if (pairingSame(sv, lv)) v = sv;
    else if (sv === undefined || sv === null) v = lv;   // never lose a field to a side that lacks it
    else if (lv === undefined || lv === null) v = sv;
    else v = snapNewer ? sv : lv;                       // both changed it differently
    if (v !== undefined) out[k] = pairingClone(v);
  }
  for (const f of PAIRING_PROGRESS_FLAGS) {
    if (snap[f] || latest[f]) out[f] = true;
  }
  for (const c of PAIRING_COUNTERS) {
    const m = Math.max(snap[c] || 0, latest[c] || 0);
    if (m) out[c] = m;
  }
  for (const t of ['startedAt', 'bridgedAt']) {
    const vals = [snap[t], latest[t]].filter((x) => typeof x === 'number' && x > 0);
    if (vals.length) out[t] = Math.min(...vals);
  }
  // agentLegs: 3-way set merge when a base exists (additions from
  // either side survive, removals by either side stick); without a
  // base, the newer side's list wins (never a blind union).
  if (Array.isArray(snap.agentLegs) || Array.isArray(latest.agentLegs)) {
    const sLegs = Array.isArray(snap.agentLegs) ? snap.agentLegs : [];
    const lLegs = Array.isArray(latest.agentLegs) ? latest.agentLegs : [];
    if (base && Array.isArray(base.agentLegs)) {
      const bSet = new Set(base.agentLegs);
      const kept = base.agentLegs.filter((id) => sLegs.includes(id) && lLegs.includes(id));
      const added = [...sLegs, ...lLegs].filter((id) => id && !bSet.has(id));
      out.agentLegs = Array.from(new Set([...kept, ...added]));
    } else if (base) {
      out.agentLegs = Array.from(new Set([...sLegs, ...lLegs].filter(Boolean)));
    } else {
      out.agentLegs = (snapNewer ? sLegs : lLegs).slice();
    }
  }
  // supersededLegs: tombstones for agent legs a redial hung up on
  // purpose — union always, a tombstone must never be lost in merge
  // (Dec 28, 2026: redial hung the ACTIVE leg before saving its
  // replacement; the hangup webhook saw wasActive + no legs left,
  // ended the pairing, hung the seller, logged Missed call).
  const sup = Array.from(new Set([...(snap.supersededLegs||[]), ...(latest.supersededLegs||[])].filter(Boolean)));
  if (sup.length) out.supersededLegs = sup.slice(-8);
  mergePairingStatus(snap, latest, out);
  out.updatedAt = Math.max(snap.updatedAt || 0, latest.updatedAt || 0) || out.updatedAt;
  return out;
}
function mergePairingBucket(baseBucket, snapBucket, latestBucket) {
  const base = baseBucket || null;
  const snap = snapBucket || {};
  const latest = latestBucket || {};
  const out = {};
  const ids = new Set([...Object.keys(snap), ...Object.keys(latest)]);
  for (const id of ids) {
    const s = snap[id];
    const l = latest[id];
    const b = base ? base[id] : undefined;
    if (s && !l) {
      if (base && b && pairingSame(s, b)) continue;       // another writer deleted it; we never touched it
      out[id] = s; continue;                              // ours, new or changed by us
    }
    if (!s && l) {
      if (base && b) continue;                            // we deleted it on purpose
      out[id] = pairingClone(l);                          // created meanwhile — KEPT
      continue;
    }
    if (!s || !l) continue;
    let merged;
    if (base && b && pairingSame(s, b)) merged = pairingClone(l);
    else if (base && b && pairingSame(l, b)) merged = s;
    else if (pairingSame(s, l)) merged = s;
    // Both changed (or no base to judge by): monotonic field merge.
    else merged = mergePairingRecord(b || null, s, l);
    // Always written back INTO the caller's record so held `rec`
    // references stay live across saves.
    if (merged !== s) {
      for (const k of Object.keys(s)) if (!(k in merged)) delete s[k];
      Object.assign(s, merged);
    }
    out[id] = s;
  }
  return out;
}
async function savePairings(obj, event) {
  if (!obj || typeof obj !== 'object') throw new Error('savePairings: no pairings doc');
  if (obj._loadFailed) {
    throw new Error('savePairings refused: the pairings load failed, writing the empty fallback would wipe every call');
  }
  const latest = await readPairingsStrict(event); // throws on store error — never merge against a guess
  const base = obj._base || null;
  obj.calls = mergePairingBucket(base && base.calls, obj.calls || {}, latest.calls || {});
  const forwards = mergePairingBucket(base && base.forwards, obj.forwards || {}, latest.forwards || {});
  if (Object.keys(forwards).length || obj.forwards || latest.forwards) obj.forwards = forwards;
  const s = dialerStore(event);
  await writeJson(s, THREAD_CALLS_KEY, obj);
  stampPairingsBase(obj);
  return obj;
}

// Pending signals: a webhook event can arrive BEFORE the pairing
// record exists — the browser auto-answers the agent leg within ~1s
// of 'start', and the webhook can deliver call.answered before the
// Blobs write lands. Dropping that event used to lose agentAnswered
// forever, so the bridge never formed and the page rang on while the
// seller was unheard. Signals are stashed here (keyed by the seller
// leg's call_control_id) and merged when the pairing appears.
const PENDING_PREFIX = 'thread-call-pending:';
async function loadPending(event, sellerCallControlId) {
  const s = dialerStore(event);
  return await readJson(s, PENDING_PREFIX + sellerCallControlId);
}
async function savePending(event, sellerCallControlId, marker) {
  const s = dialerStore(event);
  marker.updatedAt = Date.now();
  await writeJson(s, PENDING_PREFIX + sellerCallControlId, marker);
}
async function clearPending(event, sellerCallControlId) {
  const s = dialerStore(event);
  await s.delete(PENDING_PREFIX + sellerCallControlId).catch(() => {});
}
async function mergePending(event, sellerCallControlId, rec) {
  const pending = await loadPending(event, sellerCallControlId);
  if (!pending) return false;
  if (pending.agentAnswered) rec.agentAnswered = true;
  if (pending.sellerHuman) rec.sellerHuman = true;
  if (pending.sellerAnswered) rec.sellerAnswered = true;
  // A stashed 'machine' verdict is a label only now (Nov 26, 2026:
  // the bridge no longer waits on AMD) — it still lands so the page
  // can show 'Connected — possible voicemail'.
  if (pending.sellerMachine) rec.amdResult = 'machine';
  if (pending.agentLeg && !rec.agentLeg) rec.agentLeg = pending.agentLeg;
  if (pending.agentLeg) {
    rec.agentLegs = Array.from(new Set([...(rec.agentLegs || []), pending.agentLeg]));
    if (!rec.agentLeg) rec.agentLeg = pending.agentLeg;
  }
  // Inbound: the caller dialed us, so their answer IS the human
  // signal (same derivation as the webhook's call.answered branch).
  if (rec.direction === 'inbound' && pending.sellerAnswered) rec.sellerHuman = true;
  await clearPending(event, sellerCallControlId);
  return true;
}
function findByLeg(pairings, callControlId) {
  if (!pairings || !pairings.calls || !callControlId) return null;
  for (const [callId, rec] of Object.entries(pairings.calls)) {
    if (!rec) continue;
    if (callId === callControlId || rec.sellerLeg === callControlId) {
      return { callId, rec, role: 'seller' };
    }
    // Inbound rings every known credential at once (Nov 26, 2026) —
    // the pairing can hold several agent legs; any of them is ours.
    if (rec.agentLeg === callControlId || (Array.isArray(rec.agentLegs) && rec.agentLegs.includes(callControlId))) {
      return { callId, rec, role: 'agent' };
    }
  }
  return null;
}

// Buyer-blast forward lookup (Dec 3, 2026): the transfer leg's
// events carry client_state kind 'buyer-forward' with key = the
// caller's leg id; the caller's leg is keyed by its own id in
// pairings.forwards. Pure lookup — no I/O. threadState is the
// decoded client_state of the event ({} when absent).
function findForward(pairings, callControlId, threadState) {
  const forwards = (pairings && pairings.forwards) || {};
  if (threadState && threadState.kind === 'buyer-forward' && threadState.key) {
    return forwards[threadState.key] || null;
  }
  return forwards[callControlId] || null;
}

// SIP URIs of every voice credential we have minted (one per browser
// surface + Irish), for inbound ringing: an inbound call must ring
// every surface that could be showing, first answer wins.
async function voiceCredentialUris(event, opts) {
  const s = dialerStore(event);
  const uris = [];
  // Dec 11, 2026: opts.excludeIrish — an inbound call on one of
  // Troy's seller numbers must not ring Irish's dialer (and her
  // browser answering it would claim Troy's seller). Her own
  // numbers' callbacks still ring everyone, exactly as before; the
  // webhook decides per dialed number.
  const keys = opts && opts.excludeIrish
    ? VOICE_CREDENTIAL_KEYS.filter((k) => k !== 'voice-credential-irish')
    : VOICE_CREDENTIAL_KEYS;
  for (const key of keys) {
    try {
      const cred = await readJson(s, key);
      if (cred && cred.sipUri) uris.push(String(cred.sipUri));
      else if (cred && (cred.username || cred.user_name)) uris.push('sip:' + (cred.username || cred.user_name) + '@' + SIP_DOMAIN);
    } catch (e) { /* a missing record just is not rung */ }
  }
  return Array.from(new Set(uris));
}

// Irish's own SIP URI (Dec 11, 2026), so the webhook's busy check
// can tell her outbound call from Troy's — her dialing must never
// divert Troy's inbound sellers to Sam. Null when not minted yet.
async function irishSipUri(event) {
  try {
    const cred = await readJson(dialerStore(event), 'voice-credential-irish');
    if (!cred) return null;
    if (cred.sipUri) return String(cred.sipUri);
    const u = cred.username || cred.user_name;
    return u ? 'sip:' + u + '@' + SIP_DOMAIN : null;
  } catch (e) { return null; }
}

// ---- presence heartbeats (Nov 26, 2026, inbound fix) ----
// A page that is actually live and registered sends a heartbeat (on
// telnyx.ready, on visibilitychange to visible, on (re)connect, and
// every ~20s while visible). The voice webhook gates the inbound dial
// on these: a URI whose page went stale (closed, backgrounded, token
// dead) is not rung — ringing a dead registration is the Nov 26
// failure (the leg rang 30s, nothing ever answered).
// Gate rule (fail-open per URI): a URI with NO presence record is
// dialed (old page, or heartbeats not flowing yet); a URI with a
// STALE record (>30s) is skipped (its page had the new code, sent
// heartbeats, then stopped — it is not live). Only a FRESH record
// (<30s) is a confirmed-live page.
const PRESENCE_KEY = 'voice-presence';
const PRESENCE_FRESH_MS = 30000;
const PRESENCE_PRUNE_MS = 120000;
async function loadPresence(event) {
  try {
    const s = dialerStore(event);
    const box = await readJson(s, PRESENCE_KEY);
    if (box && box.byUri && typeof box.byUri === 'object') return box;
    return { byUri: {} };
  } catch (e) {
    return { byUri: {} };
  }
}
async function recordPresence(event, sipUri, surface, userAgent, opts) {
  const s = dialerStore(event);
  const box = await loadPresence(event);
  const now = Date.now();
  const byUri = box.byUri || {};
  // Prune anything older than 2 minutes so the record stays small.
  for (const [uri, rec] of Object.entries(byUri)) {
    if (!rec || typeof rec.at !== 'number' || now - rec.at > PRESENCE_PRUNE_MS) delete byUri[uri];
  }
  // Dec 4, 2026 — call-audio fix: the heartbeat also reports whether
  // the page's WebRTC client is actually REGISTERED (rtcLive). A
  // live tab with a dead socket is the Dec 4 failure shape — the
  // sweep's agent-leg re-dial must not ring a client whose own page
  // says it is unregistered. Only stamped when the page sends it
  // (old pages send no rtcLive — never stamp false for them).
  const entry = { surface: surface || '', at: now, userAgent: userAgent || '' };
  const prev = byUri[sipUri] || {};
  if (opts && typeof opts.rtcLive === 'boolean') {
    entry.rtcLive = opts.rtcLive;
    entry.rtcLiveAt = now;
  } else if (typeof prev.rtcLive === 'boolean') {
    entry.rtcLive = prev.rtcLive;
    entry.rtcLiveAt = prev.rtcLiveAt || prev.at || now;
  }
  byUri[sipUri] = entry;
  await writeJson(s, PRESENCE_KEY, { byUri, updatedAt: now });
  return byUri[sipUri];
}
function presenceHasRecord(presence, sipUri) {
  return !!(presence && presence.byUri && presence.byUri[sipUri]);
}
function presenceFresh(presence, sipUri, nowMs) {
  if (!presenceHasRecord(presence, sipUri)) return false;
  const at = presence.byUri[sipUri].at;
  if (typeof at !== 'number') return false;
  return (nowMs || Date.now()) - at < PRESENCE_FRESH_MS;
}

// Thread name for a pairing (banner + ringing poll): an inbound
// pairing's key is the inbound leg's call_control_id, not the phone
// key — so the thread is found by the caller's phone, not by rec.key.
// Try rec.key first (outbound pairings are keyed by phone), then the
// phone key. Best-effort: a missing thread just means no name.
async function lookupThreadName(event, rec) {
  if (!rec) return '';
  try {
    const cs = convStore(event);
    if (rec.key) {
      const thread = await readJson(cs, rec.key);
      if (thread && thread.name) return thread.name;
    }
    if (rec.phone) {
      const pk = telnyxLib().phoneKey(rec.phone);
      const thread = await readJson(cs, pk);
      if (thread && thread.name) return thread.name;
    }
  } catch (e) { /* name is best-effort */ }
  return '';
}

// ---- HTTP handler ----
exports.handler = async (event) => {
  try {
    if (event.httpMethod === 'OPTIONS') return json(200, {});
    // Auth first (cookie only, before any body parse): full login
    // does everything; the Irish calling login may run only its
    // manual-call actions — anything else is forbidden, and 'recents'
    // returns empty for her (rows carry no agent field, so Troy's
    // history must never leak into her view).
    const isFull = isAdmin(event);
    const isIrish = !isFull && ccAuth.isIrish(event);
    if (!isFull && !isIrish) return unauth();

    const params = event.queryStringParameters || {};
    let body = {};
    if (event.body) {
      try {
        body = JSON.parse(event.body);
      } catch (e) {
        return bad('Bad JSON body.');
      }
    }
    const action = params.action || body.action || '';
    if (isIrish) {
      if (action === 'recents') return ok({ calls: [], count: 0 });
      if (!IRISH_ALLOWED_ACTIONS.has(action)) return forbidden();
    }
    const v = voiceLib();
    const lib = telnyxLib();

    if (action === 'start') {
      // Troy's shut-down switch: OFF = her manual dials refuse too.
      if (isIrish && !(await irishAccessEnabled(event))) {
        return json(403, { error: 'Dialing is switched off right now — Troy will turn it back on when ready.' });
      }
      if (!isVoiceConfigured(v)) {
        return json(503, { configured: false, error: 'voice not configured' });
      }
      // Ring the SIP URI of the page that placed the call (its own
      // per-surface credential) — never a sibling tab's client.
      const sipUri = await resolveAgentSipUri(event, body.agentSipUri);
      if (!sipUri) {
        return json(503, { configured: false, reason: 'agent voice credential not created yet' });
      }
      // Dec 5, 2026 — dialer no-audio fix, Hole 4 (presence gate):
      // refuse the dial when the page that placed it is KNOWN dead.
      // A record exists and is stale (>30s since its last heartbeat),
      // or its last heartbeat says rtcLive === false, means no
      // browser is listening on this agent leg — dialing anyway rings
      // the seller into silence (the Dec 5 recurrence: the seller
      // answered, the agent leg never joined). A refused dial with a
      // clear error beats dialing a seller into silence. FAIL-OPEN
      // only when NO record exists at all: a first dial from a fresh
      // tab has no heartbeat yet, and refusing that would create a
      // new can't-dial failure mode. A backgrounded tab stops
      // heartbeating (pages only beat while visible), so a stale
      // record is refused too — the page must reconnect audio (fresh
      // heartbeat) and retry. A presence-read failure also fails
      // open — a broken Blobs read must never block a dial.
      try {
        const presence = await loadPresence(event);
        if (presenceHasRecord(presence, sipUri)) {
          const fresh = presenceFresh(presence, sipUri, Date.now());
          const prec = presence.byUri[sipUri] || {};
          const rtcLive = typeof prec.rtcLive === 'boolean' ? prec.rtcLive : null;
          if (!fresh || rtcLive === false) {
            return json(409, {
              error: 'Agent audio is not live — reconnect audio and try again. ' + (rtcLive === false ? 'This browser reported its audio client is not registered.' : 'This browser has not sent a heartbeat in the last 30 seconds.'),
              reason: 'presence-stale',
              presenceFresh: fresh,
              rtcLive,
            });
          }
        }
      } catch (e) { /* presence read failure fails open — never blocks a dial */ }
      const rawPhone = body.phone;
      if (!rawPhone) return bad('Missing phone.');
      let key;
      let phoneE164;
      try {
        phoneE164 = lib.toE164(rawPhone);
        key = lib.phoneKey(rawPhone);
      } catch (e) {
        return bad('Invalid phone number.');
      }
      const market = body.market ? String(body.market).toLowerCase() : undefined;

      // Caller ID. Dec 6, 2026 (Troy's scope lock): the Irish login
      // dials ONLY on her five dedicated Indy numbers — never the
      // thread's number, never the shared market pool, never the
      // HighLevel number. No numbers assigned yet, or a `from` that
      // is not one of hers, is a refusal — never a silent
      // substitution of a shared-pool number. (Before this gate the
      // handler 403'd her entirely, so her manual dial never worked;
      // the gate above now lets her manual-call actions through.)
      let ourNumber = null;
      let irishPick = null;
      if (ccAuth.isIrish(event)) {
        const callerDoc = await loadIrishCaller(event);
        const pool = callerDoc && Array.isArray(callerDoc.numbers) ? callerDoc.numbers : [];
        if (!pool.length) {
          return json(403, { error: 'No calling number assigned to Irish yet — Troy adds your numbers when ready.' });
        }
        if (body.from) {
          let chosen;
          try {
            chosen = lib.toE164(body.from);
          } catch (e) {
            return bad('Not a valid US phone number: ' + body.from);
          }
          if (rotation.NEVER_PICK.includes(chosen)) {
            return bad('That number is the old 317 number — Command Center calls never use it as caller ID.');
          }
          if (!pool.includes(chosen)) {
            return bad('That calling number is not one of Irish\u2019s assigned numbers.');
          }
          ourNumber = chosen;
        } else {
          // Rotate from her pool (same rotation authority as the
          // triple-line engine); counted only once the call is
          // actually placed, below.
          let rState;
          try {
            rState = await rotation.loadState(dialerStore(event));
          } catch (e) {
            rState = rotation.emptyState();
          }
          try {
            const pick = rotation.pickFrom(rState, { market: 'irish', to: phoneE164, pool });
            irishPick = { state: rState, from: pick.from };
            ourNumber = pick.from;
          } catch (e) {
            return bad(String((e && e.message) || e));
          }
        }
      } else {
        // Our caller ID: the number this thread has been texting from,
        // else the market pool pick (fail-soft — createCall re-checks).
        let threadRec = null;
        try {
          const cs = convStore(event);
          threadRec = await readJson(cs, key);
          if (threadRec && threadRec.ourNumber && lib.toE164(threadRec.ourNumber) !== '+13177793263') ourNumber = threadRec.ourNumber;
        } catch (e) { /* thread read is best-effort */ }
        // Dec 28, 2026 (Troy: Jakob call failed on old 317): a buyer
        // thread calls from that market's BUYER number (Jacksonville
        // 904-561-1969), never a stale thread number from another
        // market. Buyer = buyer tag, or thread already on a buyer
        // number. Cross-market stale ourNumber is discarded.
        try {
          const tags = ((threadRec && threadRec.tags) || []).map((x) => String(x).toLowerCase());
          const isBuyer = tags.some((x) => x.includes('buyer')) ||
            (ourNumber && lib.isBuyerNumber && lib.isBuyerNumber(ourNumber));
          const mkt = market || (threadRec && threadRec.market) || '';
          if (isBuyer && lib.BUYER_BLAST_SENDERS && lib.BUYER_BLAST_SENDERS[mkt]) {
            ourNumber = lib.BUYER_BLAST_SENDERS[mkt];
          } else if (ourNumber && mkt && lib.SENDER_POOLS && lib.SENDER_POOLS[mkt] &&
            Object.entries(lib.SENDER_POOLS).some(([m, list]) => m !== mkt && (list || []).includes(lib.toE164(ourNumber)))) {
            ourNumber = null;
          }
        } catch (e) { /* routing guard never blocks dial */ }
        if (!ourNumber) {
          try {
            ourNumber = pickFromNumber(market);
          } catch (e) {
            ourNumber = null;
          }
        }

        // A caller ID chosen in the dialer pod wins over the thread's
        // number and the pool pick — but only if it is one of our own
        // Telnyx numbers (never an arbitrary number, never the
        // HighLevel number).
        if (body.from) {
          try {
            const chosen = lib.toE164(body.from);
            // NEVER_PICK also contains buyer numbers (seller-rotation
            // exclusion) — an explicit buyer caller ID is valid here.
            // Only the old HighLevel 317 number is refused.
            if (chosen === '+13177793263') {
              return bad('That number is the old 317 number — Command Center calls never use it as caller ID.');
            }
            const pools = lib.SENDER_POOLS || {};
            const owned = Object.values(pools).some((list) => (list || []).includes(chosen));
            // Dec 11, 2026 — buyer-card calls: a caller-chosen `from`
            // that is a market's dedicated BUYER number (telnyx-lib
            // BUYER_BLAST_SENDERS) also wins. Buyer numbers are NOT in
            // SENDER_POOLS (live seller rotation would burn them), so
            // the pool check alone would drop a buyer-card call back to
            // the seller pool — the wrong caller ID on a buyer call.
            // Still our own Telnyx numbers only; anything else falls
            // through to the pool pick below.
            const buyerOwned = !owned && lib.BUYER_BLAST_SENDERS
              ? Object.values(lib.BUYER_BLAST_SENDERS).includes(chosen)
              : false;
            if (owned || buyerOwned) ourNumber = chosen;
          } catch (e) { /* invalid chosen number — keep the fallback */ }
        }
      }

      // Dec 11, 2026: prove the pairings store is readable BEFORE
      // dialing the seller. A load failure used to read as an empty
      // doc and the save wiped every call; now the save refuses —
      // and refusing after the seller's phone is already ringing
      // would orphan a live leg. Refuse the dial up front instead.
      const pairingsProbe = await loadPairings(event);
      if (pairingsProbe._loadFailed) {
        return json(503, { error: 'Call records are temporarily unavailable — try the call again in a few seconds.', reason: 'pairings-load-failed' });
      }
      const seller = await v.createCall({
        to: phoneE164,
        from: ourNumber || undefined,
        market,
        amd: true,
        clientState: { kind: 'thread-call', key },
      });
      if (!seller || !seller.callControlId) {
        return json(502, { error: 'Telnyx did not return a call_control_id for the seller leg.' });
      }
      // Rotation count for an Irish manual dial lands only now that
      // the call exists — a pick that never dialed is not counted.
      if (irishPick) {
        try {
          rotation.recordDial(irishPick.state, irishPick.from);
          await rotation.saveState(dialerStore(event), irishPick.state);
        } catch (e) { /* rotation state is a guardrail, never blocks the call */ }
      }
      const sellerCallControlId = seller.callControlId;
      // Save the pairing BEFORE creating the agent leg. The browser
      // auto-answers the agent leg within ~1s, and the webhook can
      // deliver call.answered before a later save completes — a
      // dropped agentAnswered used to deadlock the bridge forever:
      // the page rang on (ringback never stops) while the seller was
      // unheard. The agent leg cannot be answered before it exists,
      // so saving first removes the race entirely.
      const now = Date.now();
      // Dec 4, 2026 — call-audio fix: record whether the page that
      // placed this call was actually live and registered when the
      // agent leg was dialed. A stale/absent presence (or a
      // heartbeat that says rtcLive false) is the first thing the
      // next dead-leg investigation reads — it distinguishes "the
      // client was dead before we dialed" from "the dial itself
      // failed". Dec 5, 2026 — the presence GATE above now refuses a
      // known-dead presence before createCall; this recording stays
      // diagnosis-only (it stamps what the gate saw, for the trail).
      let agentPresenceAtDial = 'absent';
      let agentRtcLiveAtDial = null;
      try {
        const presence = await loadPresence(event);
        if (presenceHasRecord(presence, sipUri)) {
          agentPresenceAtDial = presenceFresh(presence, sipUri, now) ? 'fresh' : 'stale';
          const prec = presence.byUri[sipUri] || {};
          if (typeof prec.rtcLive === 'boolean') agentRtcLiveAtDial = prec.rtcLive;
        }
      } catch (e) { /* presence is diagnosis only — never blocks a dial */ }
      const pairings = await loadPairings(event);
      pairings.calls[sellerCallControlId] = {
        key,
        phone: phoneE164,
        from: ourNumber || null,
        market: market || null,
        sellerLeg: sellerCallControlId,
        agentLeg: null,
        agentSipUri: sipUri,
        agentPresenceAtDial,
        agentRtcLiveAtDial,
        status: 'dialing',
        agentAnswered: false,
        sellerHuman: false,
        sellerAnswered: false,
        startedAt: now,
        updatedAt: now,
      };
      await savePairings(pairings, event);
      const failAgentLeg = async (detail) => {
        // No agent leg, no call: hang the seller leg up and mark the
        // pairing ended so the page stops ringing instead of ringing
        // the seller's phone with nobody on our side.
        try { await v.hangup(sellerCallControlId); } catch (_) { /* already gone */ }
        const p2 = await loadPairings(event);
        const r2 = p2.calls[sellerCallControlId];
        if (r2) {
          r2.status = 'ended';
          r2.endedAt = Date.now();
          r2.lastError = 'agent-leg-failed: ' + detail;
          r2.updatedAt = Date.now();
          await savePairings(p2, event);
          // The seller's phone rang — the thread must show the call
          // even though our leg never formed (Dec 11, 2026).
          try {
            if (!r2.loggedToThread && (await logCallToThread(event, r2, { callId: sellerCallControlId }))) {
              r2.loggedToThread = true;
              await savePairings(p2, event);
            }
          } catch (e) { /* logging never masks the dial error */ }
        }
      };
      let agent = null;
      try {
        agent = await v.createAgentLeg({
          sipUri,
          from: ourNumber || undefined,
          // Dec 4, 2026 — call-audio fix: bound the agent-leg ring
          // (the old call had NO timeout — a leg ringing a dead
          // client could linger ~30s before Telnyx timed it out)
          // and tag the dial so a retry never re-uses a command_id
          // Telnyx would silently ignore.
          timeoutSecs: 20,
          commandId: 'agent-leg-' + String(sellerCallControlId).slice(-8) + '-' + now.toString(36),
          clientState: { kind: 'thread-call-agent', key, sellerCallControlId },
        });
      } catch (e) {
        await failAgentLeg(String((e && e.message) || e));
        return json(502, { error: 'Could not dial the browser agent leg.', detail: String((e && e.message) || e) });
      }
      if (!agent || !agent.callControlId) {
        await failAgentLeg('Telnyx did not return an agent leg.');
        return json(502, { error: 'Could not dial the browser agent leg.', detail: 'Telnyx did not return an agent leg.' });
      }
      // Re-read: a webhook event may already have landed (and been
      // stashed as a pending signal) between the save and this read.
      const fresh = await loadPairings(event);
      const rec = fresh.calls[sellerCallControlId];
      if (rec) {
        rec.agentLeg = agent.callControlId;
        await mergePending(event, sellerCallControlId, rec);
        rec.updatedAt = Date.now();
        await savePairings(fresh, event);
        // If both bridge signals are already true, bridge now instead
        // of waiting for another event that may never come. Bridge on
        // seller answer + agent answer (Nov 26, 2026 — AMD never
        // gates the bridge; an AMD verdict also counts as proof the
        // seller answered, see telnyx-voice-webhook.js).
        if ((rec.sellerAnswered || rec.sellerHuman || rec.amdResult === 'machine') && rec.agentAnswered && rec.agentLeg) {
          try {
            await v.bridge(rec.sellerLeg, rec.agentLeg, {
              commandId: 'brg-start-' + String(sellerCallControlId).slice(-8) + '-' + Date.now().toString(36),
            });
            rec.status = 'bridged';
            rec.wasBridged = true;
            rec.bridgedAt = rec.bridgedAt || Date.now();
          } catch (e) {
            // The webhook's maybeBridge retries this same bridge on
            // the next event (and the sweep retries it again) — the
            // detail here is the trail for the FIRST failure.
            rec.lastError = 'bridge-failed: ' + String((e && e.message) || e);
            rec.lastErrorDetail = String((e && e.message) || e).slice(0, 500);
          }
          rec.updatedAt = Date.now();
          await savePairings(fresh, event);
        }
      }
      // Logging guarantee (Dec 11, 2026): the thread entry lands at
      // START, keyed by callId; the end log finishes this same entry
      // in place. Done after the agent leg is dialed (and any instant
      // bridge attempted) so it never delays audio, and fail-soft so
      // a thread-write blip never fails a live call — the end log
      // then appends exactly as it always did.
      try {
        const startRec = (fresh && fresh.calls[sellerCallControlId]) || pairings.calls[sellerCallControlId];
        if (startRec && (await logCallToThread(event, startRec, { started: true, callId: sellerCallControlId }))) {
          startRec.startLogged = true;
          await savePairings(fresh && fresh.calls[sellerCallControlId] ? fresh : pairings, event);
        }
      } catch (e) { /* thread logging never fails a live call */ }
      return ok({ ok: true, callId: sellerCallControlId, status: 'dialing' });
    }

    if (action === 'hangup') {
      const callId = body.callId || params.callId;
      const agentLeg = body.agentLeg || params.agentLeg;
      // The pairing key is often still unresolved on the page (the
      // banner lookup is async, 6 x 1s) — the page passes the agent
      // leg's call_control_id as well, and findByLeg matches leg ids
      // too, so a leg id works as the key. When NO pairing is on file
      // at all (webhook still saving it), still kill the leg itself
      // — the other side must hear the call end even if the record
      // is missing (Troy, Nov 26 — End in the first seconds skipped
      // the server half entirely).
      const key = callId || agentLeg;
      if (!key) return bad('Missing callId.');
      const pairings = await loadPairings(event);
      const found = findByLeg(pairings, key);
      const rec = found ? found.rec : pairings.calls[key];
      if (!rec) {
        const legId = agentLeg || key;
        try { await v.hangup(legId); } catch (e) { /* already gone */ }
        return json(404, { error: 'unknown call', legHungUp: true });
      }
      // Dec 28 hangup-still-ringing: stamp ENDED + save FIRST so a
      // concurrent watchdog redial / sweep rescue sees ended and
      // refuses, instead of creating a fresh agent leg after the
      // legs snapshot below (orphaned leg = ringing after hangup).
      if (rec.status === 'bridged') rec.wasBridged = true;
      rec.status = 'ended';
      rec.endedAt = Date.now();
      rec.updatedAt = Date.now();
      await savePairings(pairings, event);
      const legSet = (r) => Array.from(new Set([
        r.sellerLeg, r.agentLeg, r.fallbackLeg, r.samLeg,
        ...(r.agentLegs || []), ...(r.supersededLegs || []),
      ].filter(Boolean)));
      const killed = new Set();
      for (const legId of legSet(rec)) {
        killed.add(legId);
        try { await v.hangup(legId); } catch (e) { /* leg may already be gone */ }
      }
      // Second sweep: a leg created in the race window before the
      // ended stamp landed is not in the snapshot — re-load and
      // kill anything new, keeping status ended.
      try {
        const fresh = await loadPairings(event);
        const frec = (fresh.calls && (fresh.calls[found ? found.callId : key])) || null;
        if (frec) {
          for (const legId of legSet(frec)) {
            if (killed.has(legId)) continue;
            try { await v.hangup(legId); } catch (e) { /* already gone */ }
          }
          if (frec.status !== 'ended') {
            frec.status = 'ended'; frec.endedAt = rec.endedAt; frec.updatedAt = Date.now();
            await savePairings(fresh, event);
          }
        }
      } catch (e) { /* first sweep already killed the known legs */ }
      // Log the finished call into the thread (HL call-history
      // shape). Fail-soft — thread logging never fails a hangup.
      try {
        if (!rec.loggedToThread) {
          // Only mark logged when the log actually landed — a
          // transient Blobs failure used to set the flag anyway and
          // permanently lose the thread entry (no retry: a later
          // hangup/webhook sees loggedToThread and skips).
          const logged = await logCallToThread(event, rec);
          if (logged) {
            rec.loggedToThread = true;
            await savePairings(pairings, event);
          }
        }
      } catch (e) { /* already guarded inside logCallToThread */ }
      return ok({ ok: true });
    }

    if (action === 'inbound') {
      // Incoming-call banner lookup: the browser just got a WebRTC
      // invite for an agent leg it did not place (a seller called one
      // of our numbers). The SIP leg only carries our own number as
      // caller ID, so the page asks the server which inbound pairing
      // this agent leg belongs to — that carries the real caller phone
      // (+ name from the thread) and the pairing key the page needs to
      // poll the call to Connected. The agent leg's call_control_id
      // rides on the SDK call object (options.telnyxCallControlId).
      // Returns {found:false} while the webhook is still saving the
      // pairing — the page retries for a few seconds.
      const agentLeg = params.agentLeg || body.agentLeg;
      if (!agentLeg) return bad('Missing agentLeg.');
      const pairings = await loadPairings(event);
      const found = findByLeg(pairings, agentLeg);
      if (!found) return ok({ found: false });
      const rec = found.rec;
      const name = await lookupThreadName(event, rec);
      return ok({
        found: true,
        callId: found.callId,
        phone: rec.phone || '',
        name,
        status: rec.status || '',
        direction: rec.direction || '',
      });
    }

    if (action === 'presence') {
      // Presence heartbeat (Nov 26, 2026, inbound fix): a live page
      // reports its surface + SIP URI so the voice webhook knows which
      // client is actually registered. Fire-and-forget from the page;
      // a bad body is a 400, never a crash.
      const sipUri = body.sipUri || params.sipUri || '';
      const surface = String(body.surface || params.surface || '').toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 32);
      if (!/^sip:[A-Za-z0-9._-]+@sip\.telnyx\.com$/i.test(String(sipUri).trim())) return bad('Invalid sipUri.');
      const headers = event.headers || {};
      const ua = headers['user-agent'] || headers['User-Agent'] || '';
      // rtcLive rides the heartbeat when the page sends it (Dec 4,
      // 2026 — call-audio fix): true = WebRTC client registered,
      // false = not. Absent on old pages — never inferred.
      const rtcLiveOpt = typeof body.rtcLive === 'boolean' ? { rtcLive: body.rtcLive } : undefined;
      await recordPresence(event, String(sipUri).trim(), surface || 'unknown', String(ua).slice(0, 200), rtcLiveOpt);
      return ok({ ok: true });
    }

    if (action === 'ringing-inbound') {
      // Ringing-inbound poll (Nov 26, 2026, inbound fix): after a
      // (re)connect the page asks whether an inbound call is ringing
      // right now that it has no invite for (backgrounded tab, missed
      // invite). Only pairings still inside the ~20s ring budget are
      // returned — an older one is already over, and re-dialing it
      // would ring a caller who has hung up.
      const pairings = await loadPairings(event);
      const now = Date.now();
      const calls = [];
      for (const [callId, r] of Object.entries(pairings.calls || {})) {
        if (!r || r.direction !== 'inbound') continue;
        if (r.status !== 'ringing') continue;
        if (r.agentAnswered) continue;
        if (typeof r.startedAt !== 'number') continue;
        const ageSeconds = Math.floor((now - r.startedAt) / 1000);
        if (ageSeconds > 30) continue;
        const name = await lookupThreadName(event, r);
        calls.push({
          callId,
          phone: r.phone || '',
          name,
          status: r.status,
          direction: r.direction || 'inbound',
          startedAt: r.startedAt,
          ageSeconds,
        });
      }
      calls.sort((a, b) => (b.startedAt - a.startedAt));
      return ok({ ok: true, calls });
    }

    if (action === 'redial-inbound') {
      // One-time re-dial (Nov 26, 2026, inbound fix): the page
      // (re)connected and found a ringing inbound pairing it has no
      // invite for. Hang the stale agent leg(s) up and dial ONE fresh
      // leg to THIS page's SIP URI — the invite lands on the live
      // client. Once per pairing (rec.redialed), inside the ~20s
      // ring budget, and only when this page's presence is fresh
      // (or absent — fail-open for a page that never sent one).
      const callId = body.callId || params.callId;
      const agentSipUri = body.agentSipUri || params.agentSipUri || '';
      if (!callId) return bad('Missing callId.');
      if (!agentSipUri) return bad('Missing agentSipUri.');
      const pairings = await loadPairings(event);
      const rec = pairings.calls[callId];
      if (!rec) return json(404, { error: 'unknown call' });
      if (rec.direction !== 'inbound') return bad('not-inbound');
      if (rec.status !== 'ringing') return ok({ error: 'not-ringing' });
      if (rec.agentAnswered) return ok({ error: 'already-answered' });
      if (rec.redialed) return ok({ error: 'already-redialed' });
      const now = Date.now();
      if (typeof rec.startedAt === 'number' && now - rec.startedAt > 30000) return ok({ error: 'too-old' });
      // Strict: the page is asking for a leg to ITS live client. A
      // URI we do not know must be rejected, never silently dialed to
      // a different (possibly dead) identity — resolveAgentSipUri's
      // fallback to the stored credential is for `start`, not here.
      const uriMatch = /^sip:([A-Za-z0-9._-]+)@sip\.telnyx\.com$/i.exec(String(agentSipUri).trim());
      const knownUsernames = await knownVoiceUsernames(event);
      if (!uriMatch || !knownUsernames.has(uriMatch[1])) return ok({ error: 'unknown-agent-uri' });
      const sipUri = 'sip:' + uriMatch[1] + '@' + SIP_DOMAIN;
      const presence = await loadPresence(event);
      if (presenceHasRecord(presence, sipUri) && !presenceFresh(presence, sipUri, now)) {
        return ok({ error: 'presence-stale' });
      }
      // Hang the stale leg(s) first: the old invite must not linger
      // and answer on a dead client after the fresh one rings.
      const staleLegs = Array.from(new Set([rec.agentLeg, ...(rec.agentLegs || [])].filter(Boolean)));
      // Tombstone BEFORE hangup (Dec 28): webhook must not end call.
      rec.supersededLegs = Array.from(new Set([...(rec.supersededLegs||[]), ...staleLegs])).slice(-8);
      rec.updatedAt = Date.now();
      await savePairings(pairings, event);
      for (const legId of staleLegs) {
        try { await v.hangup(legId); } catch (e) { /* leg may already be gone */ }
      }
      let agent = null;
      try {
        agent = await v.createAgentLeg({
          sipUri,
          from: rec.to || undefined,
          // Auto-bridge on answer (Dec 9, 2026) — same as the
          // initial inbound leg; see telnyx-voice-lib linkTo note.
          linkTo: callId,
          timeoutSecs: 20,
          commandId: 'redial-' + String(callId).slice(-8) + '-' + now.toString(36),
          clientState: { kind: 'thread-call-agent', key: callId, sellerCallControlId: callId },
        });
      } catch (e) {
        const p2 = await loadPairings(event);
        const r2 = p2.calls[callId];
        if (r2) {
          r2.lastError = 'redial-failed: ' + String((e && e.message) || e);
          r2.updatedAt = Date.now();
          await savePairings(p2, event);
        }
        return json(502, { error: 'Could not dial the browser agent leg.', detail: String((e && e.message) || e) });
      }
      if (!agent || !agent.callControlId) return json(502, { error: 'Could not dial the browser agent leg.' });
      const fresh = await loadPairings(event);
      const r3 = fresh.calls[callId];
      if (r3) {
        r3.agentLegs = [agent.callControlId];
        r3.agentLeg = agent.callControlId;
        r3.redialed = true;
        r3.redialedAt = now;
        r3.updatedAt = Date.now();
        await savePairings(fresh, event);
      }
      return ok({ ok: true, agentLeg: agent.callControlId });
    }

    if (action === 'redial-agent') {
      // Outbound agent-leg recovery (Dec 28, 2026 — Troy: self-call
      // works, calling anyone else fails; seller rings/hears silence,
      // agent leg never lands on this device). Until now there was NO
      // outbound redial endpoint: the page watchdog could only warn +
      // re-register and wait for the 1-minute sweep, whose rescue
      // additionally required sellerAnswered — so a dead agent leg
      // meant up to ~85s of silence and a hung-up seller. The page's
      // 1s status poll now drives this directly: at ~8s with no agent
      // leg it re-registers fresh, heartbeats presence, then asks
      // here for ONE fresh leg to THIS page's SIP URI. Guards: known
      // URI only (never dial an arbitrary identity), fresh presence
      // when a record exists, rtcLive not false, at most 2 redials
      // per pairing at least 8s apart, never before 6s unless the
      // seller already answered (the normal leg lands in ~1s; do not
      // race it), never on ended/bridged/machine or once the agent
      // answered. Sets agentRedialed so the sweep's slower rescue
      // stays compatible (it ends cleanly if this also goes silent).
      const callId = body.callId || params.callId;
      const agentSipUri = body.agentSipUri || params.agentSipUri || '';
      if (!callId) return bad('Missing callId.');
      if (!agentSipUri) return bad('Missing agentSipUri.');
      const pairings = await loadPairings(event);
      const found = findByLeg(pairings, callId);
      const rec = found ? found.rec : pairings.calls[callId];
      const pairingId = found ? found.callId : callId;
      if (!rec) return json(404, { error: 'unknown call' });
      if (rec.direction === 'inbound') return bad('not-outbound');
      if (rec.agentAnswered) return ok({ error: 'already-answered' });
      if (rec.status === 'ended' || rec.status === 'bridged' || rec.status === 'machine') {
        return ok({ error: 'not-live', status: rec.status });
      }
      const now = Date.now();
      const ageMs = typeof rec.startedAt === 'number' ? now - rec.startedAt : Infinity;
      if (ageMs < 6000 && !rec.sellerAnswered) return ok({ error: 'too-early', ageMs });
      if (ageMs > 120000) return ok({ error: 'too-old', ageMs });
      if ((rec.agentRedialCount || 0) >= 2) return ok({ error: 'redial-cap' });
      if (rec.redialedAt && now - rec.redialedAt < 8000) return ok({ error: 'redial-too-soon' });
      const uriMatch = /^sip:([A-Za-z0-9._-]+)@sip\.telnyx\.com$/i.exec(String(agentSipUri).trim());
      const knownUsernames = await knownVoiceUsernames(event);
      if (!uriMatch || !knownUsernames.has(uriMatch[1])) return ok({ error: 'unknown-agent-uri' });
      const sipUri = 'sip:' + uriMatch[1] + '@' + SIP_DOMAIN;
      const presence = await loadPresence(event);
      if (presenceHasRecord(presence, sipUri)) {
        if (!presenceFresh(presence, sipUri, now)) return ok({ error: 'presence-stale' });
        const prec = presence.byUri[sipUri] || {};
        if (prec.rtcLive === false) return ok({ error: 'rtc-dead' });
      }
      // Hang the stale leg(s) first: the old invite must not linger
      // and answer on the other device after the fresh one rings.
      const staleLegs = Array.from(new Set([rec.agentLeg, ...(rec.agentLegs || [])].filter(Boolean)));
      rec.supersededLegs = Array.from(new Set([...(rec.supersededLegs||[]), ...staleLegs])).slice(-8);
      rec.updatedAt = Date.now();
      await savePairings(pairings, event);
      for (const legId of staleLegs) {
        try { await v.hangup(legId); } catch (e) { /* leg may already be gone */ }
      }
      let agent = null;
      try {
        agent = await v.createAgentLeg({
          sipUri,
          from: rec.from || undefined,
          timeoutSecs: 20,
          commandId: 'agent-redial-page-' + String(pairingId).slice(-8) + '-' + ((rec.agentRedialCount || 0) + 1) + '-' + now.toString(36),
          clientState: { kind: 'thread-call-agent', key: rec.key || pairingId, sellerCallControlId: pairingId },
        });
      } catch (e) {
        const p2 = await loadPairings(event);
        const r2 = p2.calls[pairingId];
        if (r2 && r2.status !== 'ended' && r2.status !== 'bridged') {
          r2.lastError = 'agent-redial-failed: ' + String((e && e.message) || e);
          r2.lastErrorDetail = String((e && e.message) || e).slice(0, 500);
          r2.updatedAt = Date.now();
          await savePairings(p2, event);
        }
        return json(502, { error: 'Could not dial the browser agent leg.', detail: String((e && e.message) || e) });
      }
      if (!agent || !agent.callControlId) return json(502, { error: 'Could not dial the browser agent leg.' });
      const fresh = await loadPairings(event);
      const r3 = fresh.calls[pairingId];
      if (r3) {
        // A webhook may have landed while we dialed: if the agent
        // answered in the meantime, do not clobber that progress.
        if (!r3.agentAnswered && r3.status !== 'ended' && r3.status !== 'bridged') {
          r3.agentLegs = [agent.callControlId];
          r3.agentLeg = agent.callControlId;
          r3.agentSipUri = sipUri;
        }
        r3.agentRedialed = true;
        r3.agentRedialCount = (r3.agentRedialCount || 0) + 1;
        r3.redialedAt = now;
        r3.agentRedialReason = rec.sellerAnswered ? 'seller-answered-no-agent' : 'no-agent-leg-page-watchdog';
        r3.updatedAt = Date.now();
        await mergePending(event, pairingId, r3);
        await savePairings(fresh, event);
        // Seller already up + agent signal already stashed: bridge
        // now instead of waiting for another event that may never come.
        if ((r3.sellerAnswered || r3.sellerHuman || r3.amdResult === 'machine') && r3.agentAnswered && r3.agentLeg && r3.status !== 'bridged') {
          try {
            await v.bridge(r3.sellerLeg, r3.agentLeg, {
              commandId: 'brg-redial-' + String(pairingId).slice(-8) + '-' + Date.now().toString(36),
            });
            r3.status = 'bridged';
            r3.wasBridged = true;
            r3.bridgedAt = r3.bridgedAt || Date.now();
            r3.lastError = '';
            r3.lastErrorDetail = '';
          } catch (e) {
            const msg = String((e && e.message) || e);
            if (/already bridged/i.test(msg)) {
              r3.status = 'bridged'; r3.wasBridged = true; r3.bridgedAt = r3.bridgedAt || Date.now();
            } else {
              r3.lastError = 'bridge-failed';
              r3.lastErrorDetail = msg.slice(0, 500);
            }
          }
          r3.updatedAt = Date.now();
          await savePairings(fresh, event);
        }
      }
      return ok({ ok: true, agentLeg: agent.callControlId, redialCount: (r3 && r3.agentRedialCount) || 1 });
    }

    if (action === 'recover-bridge') {
      // Bridge recovery (Dec 28, 2026): both legs answered but the
      // bridge never formed. The webhook retries 3x inline and the
      // sweep retries at 15s-quiet on a 1-minute cadence — a seller
      // who answered into silence hangs up long before that. The
      // page poll (1s) calls this once both-answered-unbridged has
      // persisted ~5s. Fresh command_id every attempt (a re-used id
      // is silently ignored by Telnyx), at most one attempt per 4s
      // per pairing, capped total so a dead leg cannot loop forever;
      // 'already bridged' is success in fact. Exact Telnyx error is
      // stamped on failure (Dec 4 rule).
      const callId = body.callId || params.callId;
      if (!callId) return bad('Missing callId.');
      const pairings = await loadPairings(event);
      const found = findByLeg(pairings, callId);
      const rec = found ? found.rec : pairings.calls[callId];
      const pairingId = found ? found.callId : callId;
      if (!rec) return json(404, { error: 'unknown call' });
      if (rec.status === 'bridged' || rec.wasBridged) return ok({ ok: true, status: 'bridged', already: true });
      if (rec.status === 'ended' || rec.status === 'machine') return ok({ error: 'not-live', status: rec.status });
      const sellerUp = !!(rec.sellerAnswered || rec.sellerHuman || rec.amdResult === 'machine');
      if (!sellerUp || !rec.agentAnswered || !rec.agentLeg || !rec.sellerLeg) {
        return ok({ error: 'not-both-answered', sellerAnswered: !!rec.sellerAnswered, agentAnswered: !!rec.agentAnswered });
      }
      const now = Date.now();
      if (rec.lastBridgeAttemptAt && now - rec.lastBridgeAttemptAt < 4000) return ok({ error: 'bridge-too-soon' });
      if ((rec.bridgeRetries || 0) >= 9) return ok({ error: 'bridge-cap', bridgeRetries: rec.bridgeRetries });
      rec.bridgeRetries = (rec.bridgeRetries || 0) + 1;
      rec.lastBridgeAttemptAt = now;
      try {
        await v.bridge(rec.sellerLeg, rec.agentLeg, {
          commandId: 'brg-recover-' + String(pairingId).slice(-8) + '-' + rec.bridgeRetries + '-' + now.toString(36),
        });
        rec.status = 'bridged';
        rec.wasBridged = true;
        rec.bridgedAt = rec.bridgedAt || now;
        rec.lastError = '';
        rec.lastErrorDetail = '';
        rec.lastErrorPlain = '';
      } catch (e) {
        const msg = String((e && e.message) || e);
        if (/already bridged/i.test(msg)) {
          rec.status = 'bridged';
          rec.wasBridged = true;
          rec.bridgedAt = rec.bridgedAt || now;
          rec.lastError = '';
          rec.lastErrorDetail = '';
          rec.lastErrorPlain = '';
        } else {
          rec.lastError = 'bridge-failed';
          rec.lastErrorPlain = 'Both sides answered but the call did not connect';
          rec.lastErrorDetail = msg.slice(0, 500);
          rec.updatedAt = now;
          await savePairings(pairings, event);
          return ok({ error: 'bridge-failed', detail: rec.lastErrorDetail, bridgeRetries: rec.bridgeRetries });
        }
      }
      rec.updatedAt = now;
      await savePairings(pairings, event);
      return ok({ ok: true, status: 'bridged', bridgedAt: rec.bridgedAt, bridgeRetries: rec.bridgeRetries });
    }

    if (action === 'status') {
      const callId = params.callId || body.callId;
      if (!callId) return bad('Missing callId.');
      const pairings = await loadPairings(event);
      const found = findByLeg(pairings, callId);
      const rec = found ? found.rec : pairings.calls[callId];
      if (!rec) return json(404, { error: 'unknown call' });
      return ok(Object.assign({}, rec, { callId: found ? found.callId : callId }));
    }

    if (action === 'recents') {
      // Dialer Recents tab (HighLevel shape): every thread/manual
      // call, newest first, with direction, outcome and the latest
      // post-call disposition for the number.
      const pairings = await loadPairings(event);
      const disps = (await readJson(dialerStore(event), DISPOSITIONS_KEY)) || {};
      const byPhone = (disps && disps.byPhone) || {};
      const lib = telnyxLib();
      const calls = Object.entries(pairings.calls || {}).map(([callId, r], i) => {
        let pkey = '';
        try { pkey = lib.phoneKey(r.phone); } catch (e) { pkey = ''; }
        const wasBridged = !!(r.wasBridged || r.status === 'bridged' || (r.sellerAnswered && r.agentAnswered));
        const callStatus = r.status === 'ended'
          ? (wasBridged ? (r.amdResult === 'machine' ? 'voicemail' : 'completed') : 'missed')
          : r.status;
        const d = (pkey && byPhone[pkey]) || null;
        return {
          callId,
          phone: r.phone || '',
          direction: r.direction || 'outbound',
          status: r.status || '',
          callStatus,
          startedAt: r.startedAt || 0,
          endedAt: r.endedAt || null,
          durationMs: r.bridgedAt && r.endedAt ? Math.max(0, r.endedAt - r.bridgedAt) : null,
          disposition: d ? d.disposition : null,
          dispositionAt: d ? d.at : null,
          _seq: i,
        };
      });
      // Newest first. startedAt ties (two calls in the same
      // millisecond) break by creation order — later-created first —
      // so the order is deterministic, never clock-luck.
      calls.sort((a, b) => (b.startedAt - a.startedAt) || (b._seq - a._seq));
      calls.forEach((c) => { delete c._seq; });
      return ok({ calls: calls.slice(0, 50), count: calls.length });
    }

    if (action === 'disposition') {
      // Post-call disposition — HighLevel's six custom dispositions
      // only. Anything else is rejected (the triple-line session
      // keeps its own nine labels; this is the thread/manual log).
      const rawPhone = body.phone || params.phone;
      const disp = body.disposition || params.disposition;
      if (!rawPhone) return bad('Missing phone.');
      if (!HL_DISPOSITIONS.includes(disp)) return bad('Unknown disposition.');
      const lib = telnyxLib();
      let key;
      let phoneE164;
      try {
        key = lib.phoneKey(rawPhone);
        phoneE164 = lib.toE164(rawPhone);
      } catch (e) { return bad('Invalid phone number.'); }
      const s = dialerStore(event);
      const box = (await readJson(s, DISPOSITIONS_KEY)) || { byPhone: {}, list: [] };
      // Dec 20, 2026 elite sweep B: same call + same outcome filed
      // twice (double tap / retry) is one outcome — no duplicate
      // list entry, no second appointment push. A different outcome
      // for the same call still records (agent correcting the pick).
      const reqCallId = body.callId || params.callId || null;
      if (reqCallId && Array.isArray(box.list) && box.list.some((e) => e && e.callId === reqCallId && e.disposition === disp)) {
        return ok({ ok: true, disposition: disp, alreadyFiled: true });
      }
      const entry = { phone: phoneE164, disposition: disp, callId: reqCallId, at: Date.now() };
      box.byPhone = box.byPhone || {};
      box.byPhone[key] = entry;
      box.list = box.list || [];
      box.list.push(entry);
      if (box.list.length > 200) box.list = box.list.slice(-200);
      await writeJson(s, DISPOSITIONS_KEY, box);
      if (disp === 'Requested Appointment') {
        // Phone push: someone asked for an appointment on this call.
        // Bounded (never throws, never past ~3s).
        try {
          await push.notifyAppointment({
            phone: phoneE164, callId: entry.callId, at: entry.at, requested: true,
          }, event);
        } catch (e) {
          console.error('[cc-call-api] push failed:', e);
        }
      }
      return ok({ ok: true, disposition: disp });
    }

    return bad('Unknown action.');
  } catch (e) {
    return json(503, { error: 'Call storage is not ready yet', detail: String((e && e.message) || e) });
  }
};

// ---- call history (GoHighLevel shape) ----
// A finished thread call is written into the conversation thread as
// a call entry, so the thread shows the grey "Call completed" /
// "Missed call" / "Voicemail" bubble with a Details dialog. The
// voice webhook calls this when a pairing ends; the page-initiated
// 'hangup' action calls it too. Returns true when an entry was
// written. Fail-soft throughout: a call from a number with no
// conversation yet creates the thread first (HighLevel shows the
// missed call in the conversation) — the call still shows in Recents
// either way.
function callHistoryLabel(status) {
  if (status === 'voicemail') return 'Voicemail';
  if (status === 'missed') return 'Missed call';
  return 'Call completed';
}
// Dec 11, 2026 — logging guarantee: an outbound call is logged at
// START (opts.started, callStatus 'started') and the end log UPSERTS
// that same entry by callId instead of appending. End-only,
// pairing-dependent logging is how Troy's 9 AM call vanished: the
// pairing was clobbered mid-call, so nothing ever logged it. Now the
// thread shows the call the moment it is placed, and the entry is
// finished in place when the call ends — never duplicated, never
// missing. Entries written before this fix carry no callId and are
// never matched (a fresh entry is appended, as before).
async function logCallToThread(event, rec, opts) {
  try {
    if (!rec || !rec.phone) return false;
    const lib = telnyxLib();
    const key = lib.phoneKey(rec.phone);
    const s = convStore(event);
    let thread = await readJson(s, key);
    if (!thread || !Array.isArray(thread.messages)) {
      // A finished call from a number with no conversation yet (a
      // first-time inbound caller — every real seller calling for the
      // first time) still gets a thread. The old code returned false
      // here, so the "Missed call" entry was silently dropped and the
      // caller never appeared in Conversations at all — while the
      // phone push notification (fired at call start, no thread
      // needed) still showed up. Preserve any name/market already on
      // the record; otherwise the market is the pool the dialed
      // number belongs to (inbound) or the pairing's market
      // (outbound).
      let market = (thread && thread.market) || rec.market || '';
      if (!market && rec.to) {
        try {
          const dialed = lib.toE164(rec.to);
          const pools = lib.SENDER_POOLS || {};
          for (const [m, list] of Object.entries(pools)) {
            if ((list || []).includes(dialed)) { market = m; break; }
          }
        } catch (e) { /* unknown dialed number — market stays blank */ }
      }
      thread = {
        phone: (thread && thread.phone) || lib.toE164(rec.phone),
        key,
        name: (thread && thread.name) || '',
        market,
        unread: (thread && thread.unread) || 0,
        updatedAt: 0,
        messages: [],
      };
    }
    const started = !!(opts && opts.started);
    const callId = (opts && opts.callId) || rec.callId || rec.sellerLeg || null;
    const wasBridged = !!(rec.wasBridged || rec.status === 'bridged');
    const answered = !!(rec.sellerAnswered && rec.agentAnswered);
    let callStatus = started ? 'started' : 'missed';
    if (!started && (wasBridged || answered)) callStatus = rec.amdResult === 'machine' ? 'voicemail' : 'completed';
    const durationMs = rec.bridgedAt && rec.endedAt ? Math.max(0, rec.endedAt - rec.bridgedAt) : null;
    const dir = rec.direction === 'inbound' ? 'in' : 'out';
    const label = started ? 'Call started' : callHistoryLabel(callStatus);
    const existing = callId
      ? thread.messages.find((m) => m && m.kind === 'call' && m.callId === callId)
      : null;
    if (started && existing) return true; // already on the thread — never a duplicate
    let entry;
    if (existing) {
      // Finish the start entry in place: same bubble, real outcome.
      entry = existing;
      entry.callStatus = callStatus;
      entry.body = label;
      entry.durationMs = durationMs;
      entry.endedAt = rec.endedAt || Date.now();
      if (!entry.from) entry.from = dir === 'in' ? (rec.phone || '') : (rec.from || '');
      if (!entry.to) entry.to = dir === 'in' ? (rec.to || '') : (rec.phone || '');
    } else {
      entry = {
        dir,
        kind: 'call',
        callStatus,
        body: label,
        at: Date.now(),
        from: dir === 'in' ? (rec.phone || '') : (rec.from || ''),
        to: dir === 'in' ? (rec.to || '') : (rec.phone || ''),
        durationMs,
        ...(callId ? { callId } : {}),
      };
      thread.messages.push(entry);
    }
    if (thread.messages.length > MAX_THREAD_MESSAGES) thread.messages = thread.messages.slice(-MAX_THREAD_MESSAGES);
    thread.updatedAt = Date.now();
    await writeJson(s, key, thread);
    const idx = (await readJson(s, THREAD_INDEX_KEY)) || { updatedAt: 0, threads: {} };
    idx.threads[key] = {
      phone: thread.phone,
      name: thread.name || '',
      market: thread.market || '',
      preview: label,
      lastAt: Date.now(),
      lastDir: dir,
      unread: thread.unread || 0,
    };
    idx.updatedAt = Date.now();
    await writeJson(s, THREAD_INDEX_KEY, idx);
    return true;
  } catch (e) {
    return false;
  }
}

// Pairing surface shared with telnyx-voice-webhook.js (same
// cross-require pattern as telnyx-webhook -> cc-bot-hook).
exports._thread = { loadPairings, savePairings, findByLeg, findForward, loadPending, savePending, clearPending, mergePending, logCallToThread, lookupThreadName, irishSipUri, HL_DISPOSITIONS };

// The voice webhook rings the agent's browser for inbound calls, so it
// needs the same SIP URI derivation as the dialer start flow.
exports.agentSipUri = agentSipUri;
exports.voiceCredentialUris = voiceCredentialUris;

// The voice webhook gates the inbound dial on presence heartbeats
// (Nov 26, 2026, inbound fix) — see presenceFresh / presenceHasRecord.
exports.presence = {
  load: loadPresence,
  record: recordPresence,
  isFresh: presenceFresh,
  hasRecord: presenceHasRecord,
  FRESH_MS: PRESENCE_FRESH_MS,
};

// Test hooks (not part of the deployed surface).
exports._test = {
  setStores(stores) {
    deps.dialerStoreFactory = stores && stores.dialer ? () => stores.dialer : null;
    deps.convStoreFactory = stores && stores.conversations ? () => stores.conversations : null;
  },
  setVoiceLib(v) {
    deps.voiceLib = v || null;
  },
  setTelnyxLib(l) {
    deps.telnyxLib = l || null;
  },
  reset() {
    deps.dialerStoreFactory = null;
    deps.convStoreFactory = null;
    deps.voiceLib = null;
    deps.telnyxLib = null;
  },
  agentSipUri,
  resolveAgentSipUri,
  isVoiceConfigured,
};
