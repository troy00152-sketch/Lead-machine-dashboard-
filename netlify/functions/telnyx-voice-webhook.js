// netlify/functions/telnyx-voice-webhook.js
// Receives Telnyx Call Control webhooks for the standalone Command
// Center's triple-line dialer and drives the session state machine in
// the 'cc-dialer' Blobs store (owned by cc-dialer-api.js).
//
// Events handled (Telnyx API v2 webhook envelope: {data:{event_type,
// payload}}; payload carries call_control_id + our client_state):
//   call.initiated               -> leg marked ringing
//   call.answered                -> leg answered; for the AGENT leg of a
//                                   pending win, bridge agent <-> winner
//   call.machine.detection.ended -> AMD verdict:
//        'machine'               -> hang the leg up, auto-disposition
//                                   'Machine', queue advances
//        'human' / 'not_sure'    -> FIRST HUMAN ANSWER WINS: the other
//                                   ringing seller legs are hung up
//                                   immediately (still-ringing losers
//                                   return to the queue as pending;
//                                   a human who answers after the win
//                                   gets 'Callback Later'), and the
//                                   agent leg is created — when the
//                                   agent answers, the two legs bridge
//   call.hangup                  -> no-answer/busy/failed legs get the
//                                   'No Answer' auto-disposition; the
//                                   connected winner hanging up moves
//                                   its lead to 'awaiting-disposition'
//                                   (the agent files the real one)
//   call.recording.saved         -> recording metadata into the
//                                   'cc-dialer' store (recordings live
//                                   in the dialer area only)
//
// After every terminal leg event the queue refills to 3 concurrent
// seller legs via cc-dialer-api's dialNextBatch — but never while a
// winner is connected (the agent is talking) or the session is
// paused/stopped.
//
// AMD 'not_sure' is treated as human: hanging up on a real person is
// worse than occasionally bridging a machine the agent can disposition.
//
// Signature verification: identical Ed25519 scheme to
// telnyx-webhook.js ('telnyx-signature-ed25519' + 'telnyx-timestamp',
// signed content "<timestamp>|<raw body>", TELNYX_PUBLIC_KEY base64).
// FAIL CLOSED (Dec 23, 2026): missing/malformed key or bad
// signature = refused (503/400), nothing processed — same posture
// as the messaging webhook. Never unverified.
'use strict';

const crypto = require('crypto');

const voice = require('./telnyx-voice-lib');
const telnyxLib = require('./telnyx-lib');
const dialer = require('./cc-dialer-api');
const engine = dialer._engine;
const callApi = require('./cc-call-api');
const botConfigMod = require('./cc-bot-config');
const pushDefault = require('./cc-push');
const voiceTokenDefault = require('./cc-voice-token');

// ---- injectable voice actions (tests) ----
const deps = { voiceLib: null, pushLib: null, voiceToken: null, samEnabledOverride: null };
function voiceLib() {
  return deps.voiceLib || voice;
}
function pushLib() {
  return deps.pushLib || pushDefault;
}
function voiceTokenLib() {
  return deps.voiceToken || voiceTokenDefault;
}
// Small promise helpers: the webhook must answer Telnyx inside its
// 10s delivery timeout, so the on-demand credential mint and the
// credential-read retry are bounded — a slow mint never stalls the
// webhook past the point where Telnyx retries (and the dedupe in
// handleInboundCall makes a retry harmless).
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
// Bridge retry budget (Dec 4, 2026 — call-audio fix): 3 attempts
// inside the 10s webhook budget (immediate, +750ms, +1500ms ≈ 2.3s
// + Telnyx round trips). The sweep's case (c) retries again later
// for anything still stuck.
const BRIDGE_ATTEMPTS = 3;
const BRIDGE_BACKOFF_MS = [750, 1500];
function withTimeout(promise, ms) {
  // A rejection (or a late settle after the timeout) must never become
  // an unhandled rejection — map every outcome to a value, null on
  // timeout or failure.
  let timer = null;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve({ ok: false, value: null }), ms);
  });
  const raced = Promise.race([
    Promise.resolve(promise).then(
      (value) => ({ ok: true, value }),
      () => ({ ok: false, value: null })
    ),
    timeout,
  ]);
  return raced
    .finally(() => { if (timer) clearTimeout(timer); })
    .then((r) => (r.ok ? r.value : null));
}
// Voice side effects are best-effort from the webhook: a failed hangup
// must not 500 the webhook (Telnyx would retry and double-apply state).
// Errors are logged; the leg state we already wrote stands.
async function safeVoice(fn, label) {
  try {
    return await fn();
  } catch (e) {
    console.error('[telnyx-voice-webhook] ' + label + ' failed:', (e && e.message) || e);
    return null;
  }
}

// safeVoice's twin for calls whose failure detail must SURVIVE (Dec 4,
// 2026 — bridge fix): returns { ok, value, error } so the caller can
// stamp the exact Telnyx error into the pairing instead of a bare
// code. safeVoice still swallows into unreachable Netlify logs only.
async function safeVoiceErr(fn, label) {
  try {
    return { ok: true, value: await fn() };
  } catch (e) {
    const msg = String((e && e.message) || e);
    console.error('[telnyx-voice-webhook] ' + label + ' failed:', msg);
    return { ok: false, value: null, error: msg };
  }
}

// ---- inbound answer errors (Dec 10, 2026 — Birmingham Sam caller) ----
// Sam answered and greeted, the caller leg never connected, and the
// ONLY trail was a bare 'inbound-answer-failed': safeVoice swallowed
// the Telnyx error, so 404 (caller already hung up), 422 (leg already
// answered — e.g. Sam's link_to/bridge_on_answer auto-bridge raced
// our answer) and a real 5xx were indistinguishable, and ALL of them
// left the pairing 'ringing' for the watchdog to flag as stuck.
// telnyx-voice-lib.js apiCall throws ONE shape (verified in the lib,
// Dec 10): Error('Telnyx voice API failed (<path>): HTTP <status> —
// <errors[0].detail||title>') — no .status property, so status and
// detail are parsed out of the message, and BOTH must agree before a
// benign class is claimed. An ambiguous 422 (invalid state, no
// answered/gone wording) stays a real failure — never guessed away.
function classifyAnswerError(msg) {
  const full = String(msg || '');
  const statusMatch = full.match(/\bHTTP (\d{3})\b/);
  // Classify on the DETAIL only: the lib's message carries the API
  // path ('.../actions/answer'), so matching 'answer' against the
  // whole string would call every 422 'already ...' error answered.
  const dash = full.indexOf(' — ');
  const m = dash >= 0 ? full.slice(dash + 3) : full;
  const status = statusMatch ? Number(statusMatch[1]) : null;
  if (
    /already (?:been )?answered|answered already|already bridged/i.test(m) ||
    (status === 422 && /already/i.test(m) && /answer|bridg/i.test(m))
  ) return 'already-answered';
  if (
    status === 404 ||
    /no longer active|not (?:an )?active|call (?:leg )?(?:has )?ended|already (?:hung up|ended|terminated)|hung up|terminated|disconnected|not found|does not exist|no such call/i.test(m)
  ) return 'caller-gone';
  return 'failed';
}
function clearAnswerError(rec) {
  if (rec.lastError === 'inbound-answer-failed') {
    rec.lastError = '';
    rec.lastErrorDetail = '';
    rec.lastErrorPlain = '';
  }
}
// One answer attempt on an inbound caller leg, every site (webhook +
// sweep). Returns 'answered' | 'already-answered' | 'caller-gone' |
// 'failed'. opts.markAnswered: the Sam-merge / sweep sites record the
// seller answered on API success (their existing behaviour); the
// event path does NOT — it still waits for the caller's own
// call.answered webhook before bridging (unchanged). An
// already-answered leg is answered in fact, so it is marked at every
// site and the caller of this helper proceeds to the bridge.
// Caller-gone ends the pairing HERE: the call is over, so it logs the
// existing missed-call thread entry (logCallToThread, sellerAnswered
// stays false = "Missed call", no text to the seller), hangs up the
// dangling agent/Sam legs, and — status 'ended' — the watchdog raises
// no stuck-call and no silent-call alarm for a caller who simply hung
// up. Real failures keep the stable 'inbound-answer-failed' code AND
// stamp the exact Telnyx status+detail in lastErrorDetail (the Dec 4
// bridge rule) plus plain words for the bell.
async function answerInboundLeg(event, rec, v, label, opts) {
  const o = opts || {};
  const now = typeof o.now === 'number' ? o.now : Date.now();
  const res = await safeVoiceErr(() => v.answer(rec.sellerLeg), label);
  if (res.ok) {
    clearAnswerError(rec);
    if (o.markAnswered) { rec.sellerAnswered = true; rec.sellerHuman = true; }
    return 'answered';
  }
  const msg = res.error || '';
  const kind = classifyAnswerError(msg);
  if (kind === 'already-answered') {
    clearAnswerError(rec);
    rec.sellerAnswered = true;
    rec.sellerHuman = true;
    return 'already-answered';
  }
  if (kind === 'caller-gone' && rec.status !== 'bridged' && !rec.wasBridged) {
    rec.status = 'ended';
    rec.endedAt = rec.endedAt || now;
    rec.endReason = 'caller-hung-up-before-answer';
    rec.callerHungUpBeforeAnswer = true;
    rec.lastError = 'Caller hung up before answer';
    rec.lastErrorPlain = 'Caller hung up before answer';
    rec.lastErrorDetail = msg.slice(0, 500);
    const legs = Array.from(new Set([rec.agentLeg, ...(rec.agentLegs || [])].filter((id) => id && id !== rec.sellerLeg)));
    for (const legId of legs) await safeVoice(() => v.hangup(legId), 'hangup agent leg (caller hung up before answer)');
    if (event && !rec.loggedToThread) {
      try {
        const logged = await callApi._thread.logCallToThread(event, rec);
        if (logged) rec.loggedToThread = true;
      } catch (e) { /* thread logging never fails a voice path */ }
    }
    return 'caller-gone';
  }
  rec.lastError = 'inbound-answer-failed';
  rec.lastErrorPlain = 'Could not answer the caller — the phone system returned an error';
  rec.lastErrorDetail = msg.slice(0, 500);
  return 'failed';
}
// Single explicit bridge for the merge sites that sit outside
// applyThreadCallEvent's maybeBridge closure, used only when the leg
// turns out already answered (its call.answered may already have
// passed, so waiting for it would strand the call). Already-bridged
// is success; any other failure stamps code + exact detail and the
// sweep's capped retry owns it from there.
async function bridgePairingOnce(rec, v, label) {
  if (!rec.sellerLeg || !rec.agentLeg || rec.status === 'ended' || rec.status === 'bridged') return false;
  rec.bridgeRetries = (rec.bridgeRetries || 0) + 1;
  const res = await safeVoiceErr(
    () => v.bridge(rec.sellerLeg, rec.agentLeg, {
      commandId: 'brg-ans-' + String(rec.sellerLeg).slice(-8) + '-' + rec.bridgeRetries + '-' + Date.now().toString(36),
    }),
    label
  );
  if (res.ok || /already bridged/i.test(res.error || '')) {
    rec.status = 'bridged';
    rec.wasBridged = true;
    rec.bridgedAt = rec.bridgedAt || Date.now();
    if (rec.lastError === 'bridge-failed' || rec.lastError === 'inbound-answer-failed') rec.lastError = '';
    rec.lastErrorDetail = '';
    rec.lastErrorPlain = '';
    return true;
  }
  rec.lastError = 'bridge-failed';
  rec.lastErrorPlain = 'Both sides answered but the call did not connect';
  rec.lastErrorDetail = String(res.error || '').slice(0, 500);
  return false;
}

function legFor(session, callControlId) {
  return callControlId ? session.legs[callControlId] || null : null;
}

// ---- missed-call backstop (Nov 27, gap 8) ----
// An event that reaches the unknown-leg / no-session fall-through has
// no pairing and no thread-call client_state — the call was never
// tracked, so without this the caller never appears in Conversations
// even though Telnyx delivered the event (initiation failed, the
// session expired, the leg was never created). For call.initiated /
// call.hangup with a caller phone present, log a missed-call entry
// into the thread via the existing logCallToThread path (the same
// shape cc-call-api.js logCallToThread expects — it creates the thread
// for a first-time caller). Pairing events never reach here (they
// route to applyThreadCallEvent, which logs once via loggedToThread),
// so a paired call is never double-logged. An in-memory 15-minute
// dedupe per phone+direction also stops the initiated+hangup pair for
// the same call from writing two entries (Telnyx redelivery hits the
// same warm instance within seconds).
const MISSED_LOG_TTL_MS = 15 * 60 * 1000;
const recentMissLogs = new Map(); // phoneKey|in|out -> ms
function phoneStr(v) {
  if (typeof v === 'string') return v;
  if (v && typeof v === 'object') return v.number || v.phone_number || '';
  return '';
}
async function logMissedCallBackstop(evt, event) {
  try {
    const type = evt && evt.event_type;
    if (type !== 'call.initiated' && type !== 'call.hangup') return false;
    const payload = (evt && evt.payload) || {};
    const dir = String(payload.direction || '').toLowerCase();
    const inbound = dir === 'incoming' || dir === 'inbound';
    const fromStr = phoneStr(payload.from);
    const toStr = phoneStr(payload.to);
    // Inbound: the caller is `from`. Outbound (an orphaned dialer
    // leg): the seller is `to` — `from` is our own number.
    const phone = inbound ? fromStr : toStr;
    if (!phone) return false;
    let key = '';
    try {
      key = telnyxLib.phoneKey(phone);
    } catch (e) {
      return false;
    }
    const now = Date.now();
    const dedupeKey = key + '|' + (inbound ? 'in' : 'out');
    const last = recentMissLogs.get(dedupeKey);
    if (last && now - last < MISSED_LOG_TTL_MS) return false;
    const rec = {
      phone,
      from: fromStr,
      to: toStr,
      direction: inbound ? 'inbound' : 'outbound',
      status: 'ended',
      endedAt: now,
      sellerAnswered: false,
      agentAnswered: false,
      wasBridged: false,
    };
    const logged = await callApi._thread.logCallToThread(event, rec);
    if (logged) recentMissLogs.set(dedupeKey, now);
    return !!logged;
  } catch (e) {
    return false;
  }
}

// AMD verdicts, normalized across standard + premium events (premium
// is what createCall requests since Nov 26, 2026 — see
// telnyx-voice-lib.js). Premium adds human_residence /
// human_business (human), silence (nobody spoke in the analysis
// window — the thread path bridges anyway and lets the agent decide;
// the bulk dialer treats it as a machine), fax_detected (machine),
// and greeting beeps (beep_detected = machine). 'not_sure' is treated
// as human per Telnyx. Returns 'human' | 'machine' | null (unmapped).
function amdVerdict(result) {
  const r = String(result || '').toLowerCase();
  if (r === 'human' || r === 'human_residence' || r === 'human_business' || r === 'not_sure') return 'human';
  if (r === 'machine' || r === 'fax_detected' || r === 'silence' || r === 'beep_detected') return 'machine';
  return null;
}
function isAmdEvent(type) {
  return (
    type === 'call.machine.detection.ended' ||
    type === 'call.machine.greeting.ended' ||
    type === 'call.machine.premium.detection.ended' ||
    type === 'call.machine.premium.greeting.ended'
  );
}

// Hang up every still-live seller leg except the winner. Legs that were
// only ringing go back to 'pending' (never reached — redial later);
// a leg that already answered as a human gets a 'Callback Later'
// auto-disposition (a person picked up; we owe them a call back).
async function hangupLosers(session, winnerCallControlId, event) {
  const v = voiceLib();
  for (const leg of Object.values(session.legs)) {
    if (leg.kind !== 'seller') continue;
    if (leg.callControlId === winnerCallControlId) continue;
    if (leg.state === 'ended') continue;
    const lead = engine.findLead(session, leg.leadKey);
    // A leg that already picked up (AMD verdict just hadn't landed
    // yet) counts as answered — if it was a person, we owe a callback
    // rather than a silent redial.
    const wasAnsweredHuman =
      leg.amdResult === 'human' || leg.state === 'answered-human' || leg.state === 'answered';
    leg.state = 'ended';
    leg.endedAt = Date.now();
    leg.endReason = 'lost-race';
    if (lead && lead.status !== 'done') {
      if (wasAnsweredHuman) {
        lead.status = 'done';
        lead.disposition = 'Callback Later';
        lead.autoDisposition = true;
        session.stats.callbacks += 1;
      } else {
        lead.status = 'pending';
        lead.callControlId = null;
      }
    }
    await safeVoice(() => v.hangup(leg.callControlId), 'hangup loser ' + leg.callControlId);
  }
}

// The winner needs the agent: create the agent (WebRTC) leg. When it
// answers, the call.answered branch below bridges the two legs.
async function summonAgent(session, event) {
  const v = voiceLib();
  if (!session.agentSipUri) {
    session.lastError = 'No agent SIP URI on the session — answered call has nowhere to bridge.';
    return null;
  }
  if (session.agentCallControlId && session.legs[session.agentCallControlId] && session.legs[session.agentCallControlId].state !== 'ended') {
    return session.agentCallControlId; // agent leg already ringing/connected
  }
  const winner = legFor(session, session.winnerCallControlId);
  const created = await safeVoice(
    () =>
      v.createAgentLeg({
        sipUri: session.agentSipUri,
        market: session.market || undefined,
        from: winner ? winner.from || undefined : undefined,
        clientState: { sessionId: session.id, leg: 'agent', winnerCallControlId: session.winnerCallControlId },
      }),
    'create agent leg'
  );
  if (!created || !created.callControlId) {
    session.lastError = 'Could not create the agent leg — the answered seller is on hold.';
    return null;
  }
  session.agentCallControlId = created.callControlId;
  session.legs[created.callControlId] = {
    callControlId: created.callControlId,
    kind: 'agent',
    leadKey: winner ? winner.leadKey : null,
    phone: session.agentSipUri,
    from: created.from || '',
    state: 'initiated',
    amdResult: null,
    startedAt: Date.now(),
    answeredAt: null,
    endedAt: null,
  };
  return created.callControlId;
}

async function declareWinner(session, leg, event) {
  session.winnerCallControlId = leg.callControlId;
  // Nov 28 live test: an answered leg flipped a PAUSED session back to
  // 'connected', and from there one disposition resumed dialing — Pause
  // did not stick. Only a running session becomes 'connected'; a paused
  // or stopped session keeps its status (the winner is still recorded
  // and the agent is still summoned, so the seller who answered still
  // reaches Troy — but no new dials follow).
  if (session.status === 'running') session.status = 'connected';
  const lead = engine.findLead(session, leg.leadKey);
  if (lead) {
    lead.status = 'connected';
    session.connectedLeadKey = lead.key;
  }
  session.stats.connects += 1;
  // Rotation memory (Nov 28, 2026 — XLeads 3X Dialer parity): the
  // number this contact answered on becomes their sticky caller ID —
  // future dials to them use it first. Best-effort by design: a
  // rotation-store failure must never break the call flow, so any
  // error here is swallowed. leg.from is our number (set from the
  // dialer's rotation pick); leg.phone is the seller.
  try {
    const rotation = require('./dialer-rotation');
    const store = engine.dialerStore(event);
    const rState = await rotation.loadState(store);
    if (rotation.recordAnswer(rState, { phone: leg.phone, from: leg.from })) {
      await rotation.saveState(store, rState);
    }
  } catch (e) { /* sticky memory is a nicety, never a call blocker */ }
  await hangupLosers(session, leg.callControlId, event);
  await summonAgent(session, event);
}

// A seller leg reached a terminal state without connecting. File the
// auto-disposition (unless one is already filed) and free the slot.
function autoDispositionForHangup(leg, payload) {
  const cause = String((payload && payload.hangup_cause) || '').toLowerCase();
  if (leg.amdResult === 'machine') return 'Machine';
  if (cause === 'normal_clearing' && leg.answeredAt) return null; // talked or machine greeting — agent/AMD owns it
  return 'No Answer'; // no-answer, busy, rejected, failed — all one bucket
}

async function refillAndMaybeComplete(session, event) {
  if (session.status === 'running') {
    await engine.dialNextBatch(session, event);
    const fresh = await engine.loadSession(event);
    if (fresh && fresh.status === 'running' && engine.sessionComplete(fresh)) {
      fresh.status = 'complete';
      fresh.endedAt = Date.now();
      await engine.saveSession(fresh, event);
      return fresh;
    }
    return fresh || session;
  }
  return session;
}

// ---- thread calls (single-call placement from Conversations) ----
// Pairings are owned by cc-call-api.js (exports._thread); client_state
// kinds 'thread-call' (seller leg) / 'thread-call-agent' (agent leg)
// route here. Bridge rule (Nov 26, 2026, Telnyx docs): bridge the
// moment the seller leg answers AND the agent has answered — whichever
// of those two signals lands second triggers the bridge. AMD never
// gates the bridge; its verdict is a parallel label ('possible
// voicemail').
// Inbound pairings (direction 'inbound', created by handleInboundCall
// below): the caller dialed us, so their answer IS the human signal —
// no AMD wait. The agent leg answers first, then we answer the
// inbound leg and bridge.
async function applyThreadCallEvent(evt, event, state) {
  const type = evt && evt.event_type;
  const payload = (evt && evt.payload) || {};
  const callControlId = payload.call_control_id || null;
  const pairings = await callApi._thread.loadPairings(event);
  let found = callApi._thread.findByLeg(pairings, callControlId);
  if (!found && state && state.sellerCallControlId && pairings.calls[state.sellerCallControlId]) {
    found = {
      callId: state.sellerCallControlId,
      rec: pairings.calls[state.sellerCallControlId],
      role: (state.kind === 'thread-call-agent' || state.kind === 'sam-call') ? 'agent' : 'seller',
    };
  }
  if (!found) {
    // The pairing is not saved yet (the 'start' call is still writing
    // it, or the browser auto-answered the agent leg in <1s). Stash
    // the signal instead of dropping it — a dropped agentAnswered
    // used to deadlock the bridge forever (ringback on, seller
    // unheard). 'start' and the merge below pick the stash up.
    let sellerId = state && state.sellerCallControlId;
    if (!sellerId && state && (state.kind === 'thread-call-agent' || state.kind === 'sam-call') && state.key) sellerId = state.key; // inbound: key IS the inbound leg id
    if (!sellerId) sellerId = callControlId; // seller-leg events are keyed by their own call_control_id
    const isAgentLeg = (state && (state.kind === 'thread-call-agent' || state.kind === 'sam-call')) || (callControlId && sellerId && callControlId !== sellerId);
    const pending = (await callApi._thread.loadPending(event, sellerId)) || {};
    if (type === 'call.answered') {
      if (isAgentLeg) { pending.agentAnswered = true; pending.agentLeg = callControlId; }
      else pending.sellerAnswered = true;
    } else if (isAmdEvent(type)) {
      // A stashed verdict is a label only now (the bridge no longer
      // waits on AMD) — but keep the stash so the page's 'possible
      // voicemail' tag still lands when the pairing appears.
      const verdict = amdVerdict(payload && payload.result);
      if (verdict === 'human') pending.sellerHuman = true;
      else if (verdict === 'machine') pending.sellerMachine = true;
    }
    await callApi._thread.savePending(event, sellerId, pending);
    // Sam leg answered before the pairing existed (Nov 28, 2026 —
    // Halima retest): do not wait for a later merge to bridge — the
    // merge depends on a Blobs read landing in time, and the 12:40 PM
    // re-merge fix still missed it twice (1:12 PM, Sam greeted into
    // the void). Act on the answer NOW: the seller leg id (sellerId)
    // and the Sam leg id (callControlId) are both in hand. Best
    // effort — a 422 (already answered / already bridged / caller
    // hung up) is swallowed by safeVoice, and the normal event path
    // + re-merge still run as backstops. Sam legs ONLY: browser legs
    // answer seconds later, after the pairing exists, so they never
    // need this.
    if (type === 'call.answered' && isAgentLeg && state && state.kind === 'sam-call' && sellerId && sellerId !== callControlId) {
      // Dec 10, 2026: classify instead of swallowing. No pairing
      // exists yet to stamp, but a caller who is already gone gets
      // no bridge attempt; already-answered / transient failures
      // still bridge (the pairing merge re-answers and stamps the
      // exact error if it is real).
      const ansRes = await safeVoiceErr(() => voiceLib().answer(sellerId), 'answer inbound leg (Sam answered before pairing)');
      if (ansRes.ok || classifyAnswerError(ansRes.error) !== 'caller-gone') {
        await safeVoiceErr(() => voiceLib().bridge(sellerId, callControlId), 'bridge Sam leg (Sam answered before pairing)');
      }
    }
    return { handled: true, pending: true };
  }
  const rec = found.rec;
  const v = voiceLib();

  async function hangupLeg(legId, label) {
    if (!legId) return;
    await safeVoice(() => v.hangup(legId), label);
  }
  async function hangupBoth() {
    await hangupLeg(rec.sellerLeg, 'hangup thread seller leg');
    await hangupLeg(rec.agentLeg, 'hangup thread agent leg');
    for (const legId of rec.agentLegs || []) await hangupLeg(legId, 'hangup thread agent leg');
  }
  // Bridge rule — the one-fix contract (Nov 26, 2026, corrected
  // against Telnyx's own docs): bridge the moment the seller leg
  // answers AND the agent has answered — whichever of those two
  // signals lands second triggers the bridge. AMD NEVER gates the
  // bridge: Telnyx AMD only reports, and while it analyses (seconds)
  // an unbridged seller hears silence and hangs up while the agent
  // hears ringback — Troy's exact "I answer, wait, nothing, call
  // ended" failure. AMD verdicts arrive mid-conversation and only
  // set the 'possible voicemail' label (amdResult). The bulk dialer
  // session keeps its own human-win / auto-machine disposition.
  // An AMD verdict is also accepted as a seller-answer signal: in
  // Telnyx's event order call.answered always precedes the verdict,
  // so a verdict proves the seller answered even if the answered
  // webhook itself was lost — the bridge must not depend on a single
  // event landing.
  function canBridge() {
    return !!(
      rec.agentAnswered &&
      rec.agentLeg &&
      rec.sellerLeg &&
      (rec.sellerAnswered || rec.sellerHuman || rec.amdResult === 'machine')
    );
  }
  // Dec 4, 2026 — bridge retry (call-audio fix): the old code tried
  // the bridge ONCE and, on any failure, stamped a detail-less
  // 'bridge-failed' and never tried again — while the seller and the
  // agent both sat answered and unheard. Telnyx portal logs proved
  // the bridge POST never arrived on the Dec 4 failures, so the
  // failure was upstream (a transient Netlify→Telnyx fetch fault is
  // the leading candidate) and a retry is the correct repair.
  // Up to BRIDGE_ATTEMPTS tries inside the 10s webhook budget
  // (~750ms + ~1500ms backoff), each with a FRESH command_id (a
  // re-used id is silently ignored by Telnyx for the same
  // call_control_id). A 422 'already bridged' counts as success —
  // Telnyx may already have bridged the legs. A 404 / leg-gone
  // error is fatal (no retry — there is nothing left to bridge).
  // On final failure the SHORT code stays 'bridge-failed' (the
  // race test asserts it) and the EXACT Telnyx error lands in
  // lastErrorDetail, so the next failure is diagnosable from the
  // Command Center without Netlify logs.
  async function maybeBridge() {
    // Never bridge twice: the agent branch, the seller branch and
    // the AMD branch can all fire maybeBridge for the same call, and
    // a second bridge to Telnyx 422s (or worse). The first bridge
    // sets status 'bridged'; everything after it is a no-op.
    if (rec.status === 'bridged' || rec.status === 'ended') return;
    if (!canBridge()) return;
    rec.bridgeRetries = rec.bridgeRetries || 0;
    const callKey = String(found && found.callId ? found.callId : rec.sellerLeg || 'call').slice(-8);
    for (let attempt = 1; attempt <= BRIDGE_ATTEMPTS; attempt++) {
      if (attempt > 1) await sleep(BRIDGE_BACKOFF_MS[attempt - 2] || 1500);
      // A hangup that landed between attempts ends the retry loop:
      // bridging dead legs only manufactures errors.
      if (rec.status === 'ended') return;
      rec.bridgeRetries += 1;
      const res = await safeVoiceErr(
        () =>
          v.bridge(rec.sellerLeg, rec.agentLeg, {
            commandId: 'brg-' + callKey + '-' + rec.bridgeRetries + '-' + Date.now().toString(36),
          }),
        'bridge thread call (attempt ' + attempt + ')'
      );
      if (res.ok) {
        // Only report 'bridged' when Telnyx accepted the bridge. A
        // failed bridge used to be recorded as bridged anyway, so the
        // page stopped ringing while nobody could hear anybody.
        // bridgedAt/wasBridged feed the thread call-history entry
        // (duration + completed-vs-missed) written when the call ends.
        rec.status = 'bridged';
        rec.wasBridged = true;
        rec.bridgedAt = rec.bridgedAt || Date.now();
        if (rec.lastError === 'bridge-failed') rec.lastError = '';
        rec.lastErrorDetail = '';
        return;
      }
      const msg = res.error || '';
      // Telnyx already bridged the legs (e.g. a duplicate bridge
      // racing ours, or the sweep's retry landing first): the call
      // is bridged in fact, so record it as bridged, not failed.
      if (/already bridged/i.test(msg)) {
        rec.status = 'bridged';
        rec.wasBridged = true;
        rec.bridgedAt = rec.bridgedAt || Date.now();
        if (rec.lastError === 'bridge-failed') rec.lastError = '';
        rec.lastErrorDetail = '';
        return;
      }
      // Leg gone (404 / no longer active): retrying cannot help.
      if (/HTTP 404|not found|no longer active/i.test(msg)) {
        rec.lastError = 'bridge-failed';
        rec.lastErrorPlain = 'Both sides answered but the call did not connect';
        rec.lastErrorDetail = msg.slice(0, 500);
        return;
      }
      // Transient (5xx / network / 429): retry while attempts remain.
      if (attempt === BRIDGE_ATTEMPTS) {
        rec.lastError = 'bridge-failed';
        rec.lastErrorPlain = 'Both sides answered but the call did not connect';
        rec.lastErrorDetail = msg.slice(0, 500);
        return;
      }
    }
  }
  // The leg that answered is the agent leg: claim it, and hang up any
  // other agent legs (inbound rings every credential at once; the
  // losers must not linger).
  async function claimAgentLeg(legId) {
    rec.agentLeg = legId;
    const others = (rec.agentLegs || []).filter((id) => id && id !== legId);
    rec.agentLegs = [legId];
    for (const other of others) await hangupLeg(other, 'hangup losing agent leg');
  }

  // Merge any signal stashed before the pairing existed. If the merge
  // completes the pair, bridge now instead of waiting for another
  // event that may never come. Inbound: if the agent answered before
  // the pairing existed, the branch that answers the inbound leg
  // never ran — answer it here so the caller's call.answered (and
  // the bridge) can still land.
  await callApi._thread.mergePending(event, found.callId, rec);
  if (rec.direction === 'inbound' && rec.agentAnswered && !rec.sellerAnswered) {
    // A failed answer used to vanish inside safeVoice — the pairing
    // sat 'ringing' with agentAnswered set and nothing ever retried
    // it, so the caller rang forever. Record it: the watchdog's
    // stuck-call flag surfaces lastError, and the inbound sweep
    // retries a stalled answer (see cc-inbound-sweep.js case (c)).
    await answerInboundLeg(event, rec, voiceLib(), 'answer inbound leg (pending merge)');
  }
  if (canBridge() && rec.status !== 'bridged' && rec.status !== 'ended' && rec.status !== 'machine') {
    await maybeBridge();
  }

  if (rec.status === 'ended' && rec.callerHungUpBeforeAnswer) {
    // The caller was already gone when we tried to answer (Dec 10,
    // 2026): the pairing is ended + logged as a missed call above.
    // This event must not resurrect it, re-ring anyone, or bridge
    // dead legs — fall through to the save.
  } else if (isAmdEvent(type)) {
    // PSTN fallback leg AMD (Layer 2): the verdict tells us whether
    // Troy or his voicemail answered the fallback dial. 'machine'
    // (voicemail) ends the call as missed; 'human' bridges now. This
    // runs BEFORE the inbound-AMD ignore below: the fallback leg is
    // the one leg on an inbound call that DOES run AMD.
    if (found.role === 'agent' && rec.fallbackLeg && rec.fallbackLeg === callControlId) {
      const verdict = amdVerdict(payload.result);
      if (verdict === 'machine') {
        rec.fallbackFailed = true;
        rec.fallbackAwaitingAmd = false;
        rec.amdResult = 'machine';
        await hangupLeg(callControlId, 'hangup fallback leg (voicemail)');
        rec.status = 'ended';
        rec.endedAt = Date.now();
        if (rec.sellerLeg && rec.sellerLeg !== callControlId) {
          await hangupLeg(rec.sellerLeg, 'hangup inbound leg (fallback voicemail)');
        }
      } else if (verdict === 'human') {
        rec.fallbackHuman = true;
        rec.fallbackAwaitingAmd = false;
        rec.agentAnswered = true;
        if (rec.direction === 'inbound' && !rec.sellerAnswered) {
          await answerInboundLeg(event, rec, v, 'answer inbound leg (fallback human)');
        }
        await maybeBridge();
      }
      // else: unmapped verdict — leave the leg alone; the sweep
      // bridges an answered fallback leg whose AMD never lands.
    } else if (found.role !== 'seller') {
      return { handled: false, reason: 'AMD event for non-seller leg' };
    } else {
      // Inbound calls never run AMD (the caller dialed us) — ignore.
      if (rec.direction === 'inbound') return { handled: true, inboundAmdIgnored: true };
      // AMD is a label only on this path — the bridge already formed on
      // call.answered. A 'machine' verdict (including a premium
      // 'silence' / 'fax' — a live human waiting silently is the classic
      // false positive) only tags the call 'possible voicemail'; the
      // agent hears the greeting and ends the call himself if it really
      // is a machine. (The bulk dialer session still auto-dispositions
      // machines; this is the single-call path, where the agent is
      // listening.)
      const verdict = amdVerdict(payload.result);
      if (verdict === 'machine') {
        rec.amdResult = 'machine';
        await maybeBridge();
      } else if (verdict === 'human') {
        rec.sellerHuman = true;
        await maybeBridge();
      } else {
        return { handled: false, reason: 'unmapped AMD result: ' + String(payload.result || '') };
      }
    }
  } else if (type === 'call.answered') {
    if (found.role === 'agent') {
      // The answering leg is the agent leg (inbound rings several).
      await claimAgentLeg(callControlId);
      const isFallbackLeg = !!(rec.fallbackLeg && rec.fallbackLeg === callControlId);
      if (isFallbackLeg && !rec.fallbackHuman) {
        // PSTN fallback leg answered — but it may be Troy's voicemail,
        // not Troy. Hold the bridge until AMD says human (the verdict
        // lands a few seconds after answer). The seller keeps hearing
        // ringback; agentAnswered stays false so nothing bridges early.
        // If the verdict never lands, the sweep bridges an answered
        // fallback leg past 30s (assume human).
        rec.fallbackAnsweredAt = Date.now();
        rec.fallbackAwaitingAmd = true;
      } else {
        rec.agentAnswered = true;
        if (rec.route === 'sam') rec.samAnswered = true;
        // Inbound: the caller is still ringing — answer their leg now;
        // their call.answered lands next and the bridge forms then.
        // Record a failed answer (see the pending-merge note above):
        // a swallowed failure used to strand the caller on ringback
        // with no retry and no flag.
        if (rec.direction === 'inbound' && !rec.sellerAnswered) {
          await answerInboundLeg(event, rec, v, 'answer inbound leg');
        }
        await maybeBridge();
      }
    } else {
      rec.sellerAnswered = true;
      if (rec.direction === 'inbound') {
        // The caller dialed us — answer IS the human signal (no AMD).
        rec.sellerHuman = true;
        await maybeBridge();
      } else if (rec.status === 'dialing' || rec.status === 'ringing') {
        // Outbound: the seller picked up — tell the page at once so
        // it stops its local ringback, and bridge NOW if the agent
        // already answered (bridge on call.answered, never on AMD —
        // see canBridge). If the agent hasn't answered yet, the agent
        // branch's maybeBridge fires the moment they do.
        rec.status = 'answered';
        await maybeBridge();
      }
    }
  } else if (type === 'call.initiated') {
    // The other end is ringing — the page shows this + plays ringback.
    if (rec.status === 'dialing') rec.status = 'ringing';
  } else if (type === 'call.bridged') {
    rec.status = 'bridged';
    rec.wasBridged = true;
    rec.bridgedAt = rec.bridgedAt || Date.now();
    // A bridge that formed clears a stale bridge-failed error: the
    // explicit bridge can 422 when Telnyx already bridged the legs,
    // and that transient failure must not flag a working call.
    // It also clears a stale inbound-answer-failed: a formed bridge
    // proves the inbound leg was answered (Nov 28, 2026 — the Sam
    // auto-bridge + the webhook backstop can both answer the leg).
    if (rec.lastError === 'bridge-failed' || rec.lastError === 'inbound-answer-failed') rec.lastError = '';
    // The detail goes with the code: a bridged call carries no
    // bridge error (Dec 4, 2026 — bridge fix).
    rec.lastErrorDetail = '';
    rec.lastErrorPlain = '';
  } else if (type === 'call.hangup') {
    if (found.role === 'agent' && Array.isArray(rec.supersededLegs) && rec.supersededLegs.includes(callControlId)) {
      // Redial tombstone (Dec 28, 2026): WE hung this leg to replace
      // it. Prune only — never end the pairing / hang the seller /
      // log Missed call. This race killed Troy's post-deploy mobile
      // call the instant it rang.
      rec.agentLegs = (rec.agentLegs || []).filter((id) => id !== callControlId);
      if (rec.agentLeg === callControlId) rec.agentLeg = rec.agentLegs[0] || null;
    } else if (found.role === 'agent') {
      // A losing agent leg hanging up (inbound rang several) is not
      // the call ending — prune it and carry on. Only the ACTIVE leg
      // hanging up ends the call (bridged: hang the seller; still
      // setting up with no legs left: hang the seller too). If other
      // agent legs are still ringing, the call can still connect
      // through one of them.
      const wasActive = rec.agentLeg === callControlId;
      rec.agentLegs = (rec.agentLegs || []).filter((id) => id !== callControlId);
      if (wasActive) rec.agentLeg = rec.agentLegs[0] || null;
      // The fallback leg hanging up (timeout, busy, Troy declined)
      // means the PSTN safety net failed — mark it; the ending logic
      // below (or the sweep) closes the call as missed.
      if (rec.fallbackLeg === callControlId) {
        rec.fallbackFailed = true;
        rec.fallbackAwaitingAmd = false;
      }
      if (wasActive && (rec.status === 'bridged' || !rec.agentLeg) && rec.status !== 'ended' && rec.status !== 'machine') {
        // PSTN fallback trigger (Layer 2, event-driven): the last
        // browser leg just died with the call still unanswered. Try
        // the fallback FIRST — if it dials, the call stays 'ringing'
        // on the fallback leg instead of ending as missed. Only when
        // the fallback is unavailable (flag off, already attempted)
        // does the call end here.
        let fallbackDialed = false;
        if (rec.direction === 'inbound' && rec.status === 'ringing' && !rec.agentAnswered && rec.route === 'ring-then-sam' && !rec.samAttempted) {
          // Troy did not answer after a few rings -> Sam answers.
          fallbackDialed = await transitionToSam(event, rec, Date.now());
          if (!fallbackDialed) {
            fallbackDialed = await trySamBrowserFallback(event, rec, Date.now());
          }
        } else if (rec.direction === 'inbound' && rec.status === 'ringing' && !rec.agentAnswered && rec.route === 'sam' && !rec.samAnswered) {
          // Sam leg died before answering (e.g. ElevenLabs credits
          // out): ring Troy once more, never hang up on the seller.
          fallbackDialed = await trySamBrowserFallback(event, rec, Date.now());
        }
        if (!fallbackDialed && rec.direction === 'inbound' && rec.status === 'ringing' && !rec.agentAnswered) {
          const fb = await tryPstnFallback(pairings, rec, event);
          fallbackDialed = !!(fb && fb.attempted && fb.fallbackLeg);
        }
        if (!fallbackDialed) {
          if (rec.status === 'bridged') rec.wasBridged = true;
          rec.status = 'ended';
          rec.endedAt = Date.now();
          if (rec.sellerLeg && rec.sellerLeg !== callControlId) await hangupLeg(rec.sellerLeg, 'hangup thread seller leg');
        }
      }
    } else if (rec.status !== 'ended' && rec.status !== 'machine') {
      if (rec.status === 'bridged') rec.wasBridged = true;
      rec.status = 'ended';
      rec.endedAt = Date.now();
      const others = Array.from(new Set([rec.agentLeg, ...(rec.agentLegs || [])].filter((id) => id && id !== callControlId)));
      for (const other of others) await hangupLeg(other, 'hangup other thread leg');
    }
  }
  // Anything else: state stands.
  // The call just ended: write the HighLevel-shaped call entry into
  // the conversation thread ("Call completed" / "Missed call" /
  // "Voicemail" + Details dialog). Once per pairing — the flag rides
  // in the saved record, so a redelivered hangup never double-logs.
  if (rec.status === 'ended' && !rec.loggedToThread) {
    // Only mark logged when the log actually landed — a transient
    // Blobs failure used to set the flag anyway and permanently lose
    // the thread entry (a redelivered hangup sees the flag and skips).
    try {
      const logged = await callApi._thread.logCallToThread(event, rec);
      if (logged) rec.loggedToThread = true;
    } catch (e) { /* thread logging never fails a webhook */ }
  }
  rec.lastEvent = type;
  rec.updatedAt = Date.now();
  await callApi._thread.savePairings(pairings, event);
  return { handled: true, threadCall: true, status: rec.status };
}

// ---- Sam on/off + mode gate (Nov 27, 2026) ----
// Before this, Sam on/off + mode had NO live consumer anywhere:
// Ashley's on/mode are enforced by cc-bot-runner, but no repo code
// ever read botConfig.sam — flipping Sam off on the Conversation AI
// screen changed nothing live. The gate lives HERE because this is
// the only place an inbound call is routed to Sam: handleInboundCall
// dials Sam only when samEnabled(event) is true, and routes the call
// to Troy's browser instead when it is false. The browser path is
// the safe fallback — the caller still reaches a human, never a
// hangup and never silence.
//   sam.on === true AND sam.mode === 'auto'  -> Sam answers.
//   sam.on === false, or mode 'off'          -> Sam does not answer (browser).
//   mode 'suggest'                           -> same as off, logged:
//     Sam is voice-only with no draft-approve UI, so there is no
//     "suggest" a voice call can do — do NOT invent one.
// Fail-OPEN by design: a config-load error (Blobs blip) returns
// enabled=true, exactly like cc-bot-runner fails open for Ashley —
// a storage blip must never silence live inbound calls. A missing
// stored record also yields the defaults (Sam on, auto).
// The override (deps.samEnabledOverride) exists for tests only.
async function samEnabled(event) {
  if (typeof deps.samEnabledOverride === 'function') {
    try {
      const v = await deps.samEnabledOverride(event);
      if (v && typeof v === 'object') return v;
      return { enabled: !!v, on: null, mode: null, reason: 'test-override' };
    } catch (e) {
      return { enabled: true, on: null, mode: null, reason: 'override-error-fail-open' };
    }
  }
  try {
    const cfg = await botConfigMod.loadBotConfig(event);
    if (!cfg) return { enabled: true, on: null, mode: null, reason: 'config-unavailable-fail-open' };
    const sam = (cfg && cfg.sam) || {};
    const on = sam.on !== false;
    const mode = sam.mode || 'auto';
    if (!on) return { enabled: false, on, mode, reason: 'sam-off' };
    if (mode === 'off') return { enabled: false, on, mode, reason: 'sam-mode-off' };
    if (mode === 'suggest') {
      return { enabled: false, on, mode, reason: 'sam-mode-suggest-no-draft-ui' };
    }
    return { enabled: true, on, mode, reason: 'sam-auto' };
  } catch (e) {
    return { enabled: true, on: null, mode: null, reason: 'config-error-fail-open' };
  }
}

// ---- Sam inbound routing (Nov 27, 2026; Alabama added Dec 9, 2026) ----
// Inbound calls on every seller number in the three live markets —
// Carolina (252), Indianapolis (317), Alabama (205) — go to Sam, the
// ElevenLabs voice agent, who answers and books the appointment —
// NOT to Troy's browser. Troy re-locked this Dec 9 ~5:42 PM: all
// market seller numbers route to Sam; only the buyer-blast numbers
// stay out (they forward to Troy's buyers-only number, below).
// Troy's own test call to a seller number also reaches Sam (the old
// Nov 27 Troy/Paula bypass is removed Dec 9 so he can verify Sam
// himself). Exceptions — the call rings Troy's browser instead:
//   * the caller IS one of the seller numbers (a dialer/Mac test
//     call presents a pool CLI) — Troy testing, never Sam.
//   * the dialed number is not a seller-pool number — every other
//     number keeps the proven browser path.
// The numbers are the telnyx-lib sender pools — one source of
// truth, not a second list — plus Irish's five dedicated Birmingham
// dialer numbers from the dialer store (Dec 9, Troy: missed calls
// from her dialer roll to Sam too; see irishSamNumbers). Every such
// number must also be imported into ElevenLabs and assigned to Sam
// (Carolina Nov 27, Indianapolis Dec 1, Alabama Dec 9; Irish's five
// when bought) or the Sam leg cannot answer.
// SAM_BYPASS_NUMBERS still governs the buyer-blast forward below
// (Troy/Paula/GV test calls to a blast number ring Troy, never
// forward).
const SAM_BYPASS_DEFAULT = ['12035657810', '18604526497', '12034196726']; // Troy personal + Google Voice (860) 452-6497 + Paula
function samBypassNumbers() {
  const raw = String(process.env.SAM_BYPASS_NUMBERS || '').trim();
  if (!raw) return SAM_BYPASS_DEFAULT.slice();
  return raw.split(',').map((s) => telnyxLib.digitsOnly(s)).filter(Boolean);
}
// Irish's dialer numbers (Troy, Dec 9, 2026 ~8:33 PM): her five
// dedicated Birmingham numbers live in the dialer store
// ('irish-caller'), NOT in SENDER_POOLS — they must never join the
// SMS rotation. Inbound callbacks to them get the same treatment as
// seller numbers: ring Troy/Irish first, missed rolls to Sam, Sam
// books on Troy's calendar. Read fresh per inbound call so saving
// her numbers in the dialer pane is the only wiring step (plus the
// ElevenLabs import below). Fail-soft: a store blip means no Irish
// numbers this call — the browser path still rings, never a drop.
async function irishSamNumbers(event) {
  try {
    const nums = await engine.irishPoolNumbers(event);
    return Array.isArray(nums) ? nums : [];
  } catch (e) {
    console.error('[telnyx-voice-webhook] Irish numbers read failed:', (e && e.message) || e);
    return [];
  }
}
function isSamCall(fromStr, toStr, extraNumbers) {
  let toKey = '';
  try {
    toKey = telnyxLib.phoneKey(toStr || '');
  } catch (e) {
    return false;
  }
  const pools = (telnyxLib.SENDER_POOLS) || {};
  const pool = [...(pools.carolina || []), ...(pools.indianapolis || []), ...(pools.alabama || []), ...(pools.florida || []), ...(extraNumbers || [])]; // florida = Jacksonville seller 904s -> Sam inbound (buyer 904 not in pool, forwards to Troy)
  const samKeys = pool.map((n) => {
    try {
      return telnyxLib.phoneKey(n);
    } catch (e) {
      return '';
    }
  });
  if (!samKeys.includes(toKey)) return false;
  let fromKey = '';
  try {
    fromKey = telnyxLib.phoneKey(fromStr || '');
  } catch (e) {
    return false;
  }
  // A call FROM one of the seller numbers is Troy testing from the
  // dialer/Mac (which presents a pool CLI) — rings Troy, never Sam.
  // Everyone else — sellers, and Troy/Paula testing from their own
  // phones (Dec 9) — reaches Sam.
  if (samKeys.includes(fromKey)) return false;
  return true;
}

// ---- buyer-blast forward (Dec 3, 2026) ----
// Inbound voice on the three dedicated buyer-blast numbers
// (telnyx-lib BUYER_BLAST_SENDERS: Alabama 205, Carolina 252,
// Indianapolis 317) is transferred to Troy's buyers-only number
// (203) 565-7810. The Telnyx portal rejects the automatic
// call-forwarding switch on these numbers ("You cannot use automatic
// call forwarding with a Call Control or TeXML-utilizing number"),
// so the forward is a Call Control `transfer` issued on
// call.initiated — Telnyx's own documented time-of-day-routing
// pattern ("a single transfer on call.initiated — Telnyx dials the
// destination and bridges the caller when it answers").
//   * No pairing is created: the transfer owns the call, not the
//     thread-call state machine. A pairing would route the transfer
//     leg through applyThreadCallEvent, whose agent-leg hangup
//     branch fires the PSTN fallback — dialing Troy a second time.
//     The forward record (pairings.forwards, keyed by the caller's
//     leg id) is the only state: it correlates the transfer leg's
//     events, drives the thread call-history entry, and absorbs
//     redeliveries. The sweep and watchdog only read
//     pairings.calls, so a forward record is invisible to both.
//   * If the transfer API call itself fails, the call falls through
//     to the Sam/browser routing below — the caller still reaches
//     Troy's browser instead of dying.
//   * If the transfer leg never connects (timeout / declined /
//     busy), the caller's leg stays active per Telnyx, and the
//     leg-B hangup handler routes it to the browser path
//     (handleForwardEvent below).
//   * Calls FROM Troy / Paula / Google Voice, or from one of our
//     own Telnyx numbers (dialer/Mac test calls present a pool
//     CLI), never forward — they keep the browser path, same rule
//     as the Sam bypass.
//   * timeout_secs 60: Troy's carrier voicemail engages at ~20-25s
//     of ringing; a transfer timeout hangs the call up instead of
//     reaching voicemail, so the budget must clear voicemail.
const BUYER_FORWARD_TO = '+12035657810'; // Troy's buyers-only number
const BUYER_FORWARD_TIMEOUT_SECS = 60;
const BUYER_FORWARD_PRUNE_MS = 7 * 24 * 60 * 60 * 1000; // forward tombstones older than this are dropped

function buyerBlastNumbers() {
  const map = (telnyxLib.BUYER_BLAST_SENDERS && typeof telnyxLib.BUYER_BLAST_SENDERS === 'object') ? telnyxLib.BUYER_BLAST_SENDERS : {};
  const out = {};
  for (const [market, num] of Object.entries(map)) {
    try { out[market] = telnyxLib.phoneKey(num); } catch (e) { /* skip junk */ }
  }
  return out; // {market: phoneKey}
}

// Returns the market ('alabama' | 'carolina' | 'indianapolis') when
// this inbound call is a buyer calling a buyer-blast number, else
// false. The dialed number must be one of the three; the caller must
// not be one of our own numbers (Troy testing).
function isBuyerBlastCall(fromStr, toStr) {
  let toKey = '';
  try { toKey = telnyxLib.phoneKey(toStr || ''); } catch (e) { return false; }
  const blast = buyerBlastNumbers();
  const market = Object.keys(blast).find((m) => blast[m] === toKey);
  if (!market) return false;
  let fromKey = '';
  try { fromKey = telnyxLib.phoneKey(fromStr || ''); } catch (e) { return false; }
  if (!fromKey) return false;
  if (samBypassNumbers().includes(fromKey)) return false; // Troy / Paula / GV testing
  // A call FROM one of our own numbers is Troy testing from the
  // dialer/Mac (presents a pool CLI) — rings Troy, never forwards.
  const ownKeys = new Set(Object.values(blast));
  for (const list of Object.values(telnyxLib.SENDER_POOLS || {})) {
    for (const n of list || []) {
      try { ownKeys.add(telnyxLib.phoneKey(n)); } catch (e) { /* skip junk */ }
    }
  }
  if (ownKeys.has(fromKey)) return false;
  return market;
}

// The transfer leg's events carry client_state kind 'buyer-forward'
// (key = the caller's leg id); the caller's leg is keyed by its own
// id in pairings.forwards. Returns the forward record or null.
function findForwardRecord(pairings, callControlId, threadState) {
  const forwards = (pairings && pairings.forwards) || {};
  if (threadState && threadState.kind === 'buyer-forward' && threadState.key) {
    return forwards[threadState.key] || null;
  }
  return forwards[callControlId] || null;
}

// Issue the transfer for a buyer-blast inbound call. Returns the
// handled result on success, null when the transfer was rejected
// (caller falls through to normal routing). The forward record is
// saved BEFORE the transfer so the transfer leg's events and the
// caller's hangup can find it even if the API call is slow; on a
// rejected transfer the record is dropped again so the fall-through
// path owns the call cleanly.
async function handleBuyerBlastForward(evt, event, fromStr, toStr, callControlId, pairings, now, market) {
  const v = voiceLib();
  if (!pairings.forwards || typeof pairings.forwards !== 'object') pairings.forwards = {};
  // Redelivery guard: a retried call.initiated must never re-issue
  // the transfer. The record is the dedupe marker (the transfer's
  // command_id is deterministic per call as a second guard — Telnyx
  // ignores a repeated command_id for the same call_control_id).
  const existing = pairings.forwards[callControlId];
  if (existing && existing.status !== 'ended') {
    return { handled: true, duplicate: true, inbound: true, forwarded: true, status: existing.status || 'forwarding' };
  }
  // Prune tombstones older than a week (same write, no extra I/O).
  for (const [id, rec] of Object.entries(pairings.forwards)) {
    if (rec && (rec.endedAt || rec.startedAt || 0) < now - BUYER_FORWARD_PRUNE_MS) delete pairings.forwards[id];
  }
  const fwd = {
    key: callControlId,
    route: 'buyer-forward',
    market,
    phone: fromStr || '',
    from: fromStr || '',
    to: toStr || null,
    sellerLeg: callControlId,
    forwardLeg: null,
    status: 'forwarding',
    direction: 'inbound',
    startedAt: now,
    updatedAt: now,
  };
  pairings.forwards[callControlId] = fwd;
  await callApi._thread.savePairings(pairings, event);
  const transferred = await safeVoice(
    () =>
      v.transfer(callControlId, {
        to: BUYER_FORWARD_TO,
        from: toStr || undefined,
        timeoutSecs: BUYER_FORWARD_TIMEOUT_SECS,
        commandId: 'fwd-' + String(callControlId).slice(-12),
        targetLegClientState: { kind: 'buyer-forward', key: callControlId },
      }),
    'transfer buyer-blast call to Troy'
  );
  if (transferred === null) {
    // Transfer rejected (422: call already gone, invalid params) —
    // drop the record so the call falls through to normal routing
    // below and the caller still reaches Troy's browser.
    delete pairings.forwards[callControlId];
    await callApi._thread.savePairings(pairings, event);
    console.error('[telnyx-voice-webhook] buyer-blast transfer failed for ' + callControlId + ' — falling through to normal routing');
    return null;
  }
  return { handled: true, inbound: true, forwarded: true, status: 'forwarding', market };
}

// Events for a forwarded call (both legs). Leg B is the transfer leg
// to Troy's cell; leg A is the buyer. Neither has a pairing, so
// without this handler both legs fall to the missed-call backstop:
// leg B's hangup would open a phantom thread for Troy's own number,
// and leg A's hangup would log every forwarded conversation as a
// missed call. The forward tombstone stays after the call ends so a
// redelivered hangup is absorbed instead of double-logging.
async function handleForwardEvent(evt, event, fwdRec, threadState, callControlId, pairings) {
  const type = evt && evt.event_type;
  const now = Date.now();
  const isLegB = (threadState && threadState.kind === 'buyer-forward') || (fwdRec.forwardLeg && fwdRec.forwardLeg === callControlId);
  const save = async () => {
    fwdRec.updatedAt = now;
    await callApi._thread.savePairings(pairings, event);
  };
  // ---- transfer leg (leg B: Telnyx -> Troy's cell) ----
  if (isLegB) {
    if (type === 'call.initiated') {
      if (!fwdRec.forwardLeg) fwdRec.forwardLeg = callControlId;
      await save();
      return { handled: true, forward: true, leg: 'b', event: 'initiated' };
    }
    if (type === 'call.bridged' || type === 'call.answered') {
      // Troy (or his voicemail) picked up — Telnyx bridges the
      // caller. Both legs are live from here; the thread entry is
      // written when leg A hangs up.
      fwdRec.forwardLeg = fwdRec.forwardLeg || callControlId;
      fwdRec.status = 'bridged';
      fwdRec.wasBridged = true;
      fwdRec.bridgedAt = fwdRec.bridgedAt || now;
      fwdRec.agentAnswered = true;
      fwdRec.sellerAnswered = true;
      await save();
      return { handled: true, forward: true, leg: 'b', event: type };
    }
    if (type === 'call.hangup') {
      if (fwdRec.wasBridged || fwdRec.fallbackTaken || fwdRec.status === 'ended') {
        // Bridged: the conversation happened (leg A closes the
        // record). Ended: the caller already hung up — nothing to
        // fall back to. Fallback taken: a redelivery — absorb it.
        await save();
        return { handled: true, forward: true, leg: 'b', event: 'hangup', bridged: !!fwdRec.wasBridged };
      }
      // Still 'forwarding': the transfer never connected (timeout /
      // declined / busy) and the caller is still on the line — route
      // them to Troy's browser instead of leaving them ringing.
      fwdRec.fallbackTaken = true;
      fwdRec.status = 'ended';
      fwdRec.endedAt = now;
      await save();
      const res = await handleInboundCallBrowser(evt, event, fwdRec.from || '', fwdRec.to || '', fwdRec.key, pairings, now);
      // Stamp the browser pairing with the reason (the browser path
      // does not know a forward failed) — the same pairings object
      // was just saved by the browser path, so save once more.
      if (pairings.calls && pairings.calls[fwdRec.key]) {
        pairings.calls[fwdRec.key].forwardFailed = true;
        await callApi._thread.savePairings(pairings, event);
      }
      return { handled: true, forward: true, leg: 'b', event: 'hangup', bridged: false, fallback: res };
    }
    return { handled: true, forward: true, leg: 'b', event: type || 'unknown' };
  }
  // ---- caller leg (leg A: buyer -> buyer-blast number) ----
  if (type === 'call.bridged' || type === 'call.answered') {
    fwdRec.status = 'bridged';
    fwdRec.wasBridged = true;
    fwdRec.bridgedAt = fwdRec.bridgedAt || now;
    fwdRec.sellerAnswered = true;
    await save();
    return { handled: true, forward: true, leg: 'a', event: type };
  }
  if (type === 'call.hangup') {
    // The call ended: write the thread entry once (completed with
    // duration when bridged, missed when the transfer never
    // connected). The tombstone stays so a redelivered hangup is
    // absorbed instead of double-logging (or hitting the backstop).
    if (fwdRec.status !== 'ended') {
      fwdRec.status = 'ended';
      fwdRec.endedAt = now;
    }
    if (!fwdRec.loggedToThread) {
      try {
        const logged = await callApi._thread.logCallToThread(event, {
          phone: fwdRec.phone || fwdRec.from || '',
          to: fwdRec.to || '',
          market: fwdRec.market || '',
          direction: 'inbound',
          status: fwdRec.status,
          wasBridged: !!fwdRec.wasBridged,
          sellerAnswered: !!fwdRec.sellerAnswered,
          agentAnswered: !!fwdRec.agentAnswered,
          bridgedAt: fwdRec.bridgedAt || null,
          endedAt: fwdRec.endedAt || now,
        });
        if (logged) fwdRec.loggedToThread = true;
      } catch (e) { /* thread logging never fails a webhook */ }
    }
    await save();
    return { handled: true, forward: true, leg: 'a', event: 'hangup', status: fwdRec.status };
  }
  return { handled: true, forward: true, leg: 'a', event: type || 'unknown' };
}

// ---- inbound calls (someone dials one of our numbers) ----
// An inbound call.initiated carries no client_state and no pairing.
// We ring the agent's browser (the stored voice credential's SIP URI)
// and record a pairing with direction 'inbound'. When the agent leg
// answers, applyThreadCallEvent answers the inbound leg and bridges.
// Sam route: inbound on Carolina/Indianapolis/Alabama seller numbers
// goes to Sam instead — see isSamCall + handleInboundCallSam below.
//
// Nov 26, 2026 inbound fix (Layers F1 / 0 / 1):
//   * Dedupe by event id: a retried/redelivered call.initiated must
//     not re-dial (a second run would ring the agent twice and create
//     a duplicate pairing). Telnyx retries a delivery it thinks
//     failed; the pairing-exists check makes the retry a no-op.
//   * Credential read with one retry + an on-demand mint: the Nov 26
//     10:48-11:00 calls returned 200 in <1s with NO pairing — the
//     store looked empty to the webhook. A missing credential must
//     never silently drop a call again.
//   * Presence gate: dial only URIs whose page is live (fresh
//     heartbeat <30s), fail-open per URI for URIs with no record.
//     NOTE (Nov 26 portal check): a 180 Ringing on an agent leg does
//     NOT prove a WebRTC client is behind the identity — Telnyx's
//     internal generated-credential termination answers 180 itself
//     (private IPs in the Contact header). A 480 means the identity
//     has no registration at all. Presence is the only signal a live
//     client exists.
//   * Save the pairing EVEN with zero legs (status 'ringing',
//     agentLegs [], noAgentUri true) so the call appears in recents
//     and the watchdog flags it (stuck 'ringing' past 60s).
//   * Dial in parallel with timeout_secs 20 + a unique command_id per
//     dial; the webhook must answer Telnyx inside its 10s delivery
//     timeout. Do NOT depend on every leg producing webhook events:
//     the Nov 26 test dialed one URI twice and one of those legs had
//     no call_control_id and no webhook events at all (a SIP-level
//     retry of a failed 480 INVITE) — legs are best-effort, the
//     pairing + sweep are the source of truth.
//   * Web push wake-up after the save (Layer 1): high urgency, ~120s
//     TTL, awaited but bounded by sendToAll's ~3s timeout, fail-soft.
// ---- inbound busy check (Dec 11, 2026 — Troy's 11 AM call) ----
// Inbound had NO busy check: while Troy was mid-conversation on an
// outbound call, a seller callback rang every browser credential
// (Irish's included) plus the PSTN fallback — the background ringing
// over a live seller. Now: if Troy has a live outbound pairing, a
// seller-number inbound goes STRAIGHT to Sam (the proven
// handleInboundCallSam path — no browser legs, and route 'sam' is
// the existing choke point that blocks the PSTN fallback), and if
// Sam's leg itself fails the caller ends as a logged miss instead of
// ringing Troy mid-call. Scope, deliberately: seller-pool numbers
// with Sam enabled only — Sam cannot answer a number that was never
// imported into ElevenLabs, buyer-blast numbers still forward to
// Troy's buyers-only line (handled above this check), and Sam
// switched off means Troy asked for the browser.
// "Live outbound": dialing/ringing/answered started inside 5 minutes
// (older unbridged pairings are sweep food, not a conversation), or
// bridged inside 2 hours (the sweep's own bridged-stale bound).
// Irish's outbound never makes Troy busy (her SIP URI is excluded;
// if her credential cannot be read, an unknown URI still counts —
// diverting one seller to Sam beats ringing over Troy's call).
async function troyBusyOutbound(event, pairings, now) {
  const t = now || Date.now();
  let irishUri = null;
  try { irishUri = await callApi._thread.irishSipUri(event); } catch (e) { irishUri = null; }
  for (const [callId, rec] of Object.entries((pairings && pairings.calls) || {})) {
    if (!rec) continue;
    if (irishUri && rec.agentSipUri === irishUri) continue;
    if (rec.direction === 'inbound') {
      // A bridged inbound Troy is talking on counts too — but never
      // Sam's own conversation (route 'sam'), which must not divert
      // the next seller away from a free Troy.
      if (rec.status === 'bridged' && rec.route !== 'sam') {
        const since = rec.bridgedAt || rec.updatedAt || rec.startedAt || 0;
        if (since && t - since < 2 * 60 * 60 * 1000) return callId;
      }
      continue;
    }
    if (rec.status === 'bridged') {
      const since = rec.bridgedAt || rec.updatedAt || rec.startedAt || 0;
      if (since && t - since < 2 * 60 * 60 * 1000) return callId;
    } else if (['dialing', 'ringing', 'answered'].includes(rec.status)) {
      if (rec.startedAt && t - rec.startedAt < 5 * 60 * 1000) return callId;
    }
  }
  return null;
}

async function handleInboundCall(evt, event) {
  const payload = (evt && evt.payload) || {};
  const callControlId = payload.call_control_id || null;
  if (!callControlId) return { handled: false, reason: 'inbound call without call_control_id' };
  // Telnyx from/to can arrive as objects ({number, ...}) — normalize
  // to strings before dialing/storing; createAgentLeg's toE164 throws
  // on objects and the leg fails silently (Nov 26 local repro).
  const fromStr = typeof payload.from === 'string' ? payload.from : (payload.from && (payload.from.number || payload.from.phone_number)) || '';
  const toStr = typeof payload.to === 'string' ? payload.to : (payload.to && (payload.to.number || payload.to.phone_number)) || '';
  const now = Date.now();
  const pairings = await callApi._thread.loadPairings(event);
  if (pairings.calls[callControlId]) {
    return {
      handled: true,
      duplicate: true,
      inbound: true,
      status: pairings.calls[callControlId].status || 'ringing',
    };
  }
  // Buyer-blast forward (Dec 3, 2026): inbound on the three
  // dedicated buyer-blast numbers goes to Troy's buyers-only number
  // via Call Control transfer — the portal forwarding switch is
  // rejected on Call Control numbers. A failed transfer falls
  // through to the Sam/browser routing below.
  const blastMarket = isBuyerBlastCall(fromStr, toStr);
  if (blastMarket) {
    const fwd = await handleBuyerBlastForward(evt, event, fromStr, toStr, callControlId, pairings, now, blastMarket);
    if (fwd) return fwd;
    // Transfer rejected — handleBuyerBlastForward already logged it;
    // fall through to the Sam/browser routing below.
  }
  // Sam route: seller calls on Carolina/Indianapolis/Alabama numbers
  // go to Sam; every other number keeps the
  // browser path below. The duplicate check above covers both paths —
  // a retried call.initiated must never dial Sam (or the browser)
  // twice. Sam on/off gate (Nov 27): when Sam is off, or mode is
  // 'off' / 'suggest' (no voice draft UI exists), the call routes to
  // Troy's browser instead of Sam — the caller still reaches a human.
  if (isSamCall(fromStr, toStr, await irishSamNumbers(event))) {
    const gate = await samEnabled(event);
    if (gate.enabled) {
      // Dec 11, 2026: Troy already on a live outbound call -> Sam
      // takes this seller immediately. No browser legs over his
      // conversation, no PSTN fallback (route 'sam' blocks it).
      const busyCallId = await troyBusyOutbound(event, pairings, now);
      if (busyCallId) {
        console.warn('[telnyx-voice-webhook] Troy busy on outbound ' + busyCallId + ' — inbound ' + callControlId + ' routed straight to Sam');
        return handleInboundCallSam(evt, event, fromStr, toStr, callControlId, pairings, now, { busyCallId });
      }
      // Troy Dec 9 ~5:50 PM: ring Troy personally first; no answer
      // after a few rings -> Sam answers and books.
      return handleInboundCallBrowser(evt, event, fromStr, toStr, callControlId, pairings, now, { ringThenSam: true });
    }
    console.warn(
      '[telnyx-voice-webhook] Sam disabled (' + gate.reason + ', on=' + gate.on + ' mode=' + gate.mode +
      ') — inbound ' + callControlId + ' routed to browser instead of Sam'
    );
    return handleInboundCallBrowser(evt, event, fromStr, toStr, callControlId, pairings, now, { samDisabledReason: gate.reason });
  }
  return handleInboundCallBrowser(evt, event, fromStr, toStr, callControlId, pairings, now);
}

// The browser path (Nov 26, 2026): ring every known voice credential
// at once — the Conversations tab and the Dialer tab each hold their
// own credential, and an inbound call must reach whichever tab Troy
// is looking at. First answer wins; the losers are hung up when the
// winner answers.
// Dial Troy's browser legs for a ringing inbound caller. Shared by
// the normal browser path and the Sam-failure fallback (Dec 9,
// 2026): when Sam's ElevenLabs leg dies before answering (e.g.
// ElevenLabs credits exhausted — error 3000 'agent not available',
// every Sam call failed Dec 3-9 while the free tier sat at 0), the
// caller must ring Troy instead of being hung up on.
async function dialBrowserLegs(event, toStr, callControlId, now, timeoutSecs) {
  const v = voiceLib();
  // Ring EVERY known voice credential at once (Nov 26, 2026): the
  // Conversations tab and the Dialer tab each hold their own
  // credential now, and an inbound call must reach whichever tab Troy
  // is looking at — first answer wins, the losers are hung up when
  // the winner answers.
  // Dec 11, 2026: Irish's credential rings ONLY for callbacks to her
  // own dialer numbers. On Troy's seller numbers her browser must
  // not ring (and must never claim his seller by answering first).
  // A read failure still excludes her — Troy's surfaces ring either
  // way, so no caller is lost.
  let excludeIrish = true;
  try {
    const irishNums = await irishSamNumbers(event);
    const toKey = telnyxLib.phoneKey(toStr || '');
    if (toKey && irishNums.some((n) => { try { return telnyxLib.phoneKey(n) === toKey; } catch (e) { return false; } })) {
      excludeIrish = false;
    }
  } catch (e) { /* keep the exclusion */ }
  let uris = [];
  try {
    uris = await callApi.voiceCredentialUris(event, { excludeIrish });
  } catch (e) { uris = []; }
  if (!uris.length) {
    await sleep(800);
    try {
      uris = await callApi.voiceCredentialUris(event, { excludeIrish });
    } catch (e) { uris = []; }
  }
  if (!uris.length) {
    // On-demand mint (best-effort, bounded ~3s): mint the
    // 'conversations' credential now instead of dropping the call.
    // Only when the store is empty — never on the hot path.
    try {
      // The mint gate reads the same (injected) voice lib as the
      // dial below — the default import would bypass the test fake
      // and could not be stubbed.
      const cfg = v.voiceConfig ? v.voiceConfig() : { configured: false };
      const vt = voiceTokenLib();
      if (cfg.configured && vt && typeof vt.getOrCreateCredential === 'function') {
        const cred = await withTimeout(
          vt.getOrCreateCredential(event, cfg, 'conversations'),
          3000
        );
        if (cred && cred.sipUri) uris = [String(cred.sipUri)];
      }
    } catch (e) {
      console.error('[telnyx-voice-webhook] on-demand credential mint failed:', (e && e.message) || e);
    }
    if (!uris.length) {
      try {
        uris = await callApi.voiceCredentialUris(event, { excludeIrish });
      } catch (e) { uris = []; }
    }
  }
  // Presence gate (fail-open per URI — see the header note above).
  let dialUris = uris;
  let skippedStale = [];
  try {
    const presence = await callApi.presence.load(event);
    const fresh = [];
    for (const uri of uris) {
      if (callApi.presence.hasRecord(presence, uri) && !callApi.presence.isFresh(presence, uri, now)) {
        skippedStale.push(uri);
      } else fresh.push(uri);
    }
    dialUris = fresh;
    if (skippedStale.length) {
      console.warn(
        '[telnyx-voice-webhook] inbound ' + callControlId + ': skipped stale-presence URIs: ' + skippedStale.join(',')
      );
    }
  } catch (e) { /* presence read failure = fail open, dial all */ }
  const agentLegs = [];
  const dialResults = await Promise.allSettled(
    dialUris.map((sipUri, i) =>
      safeVoice(
        () =>
          v.createAgentLeg({
            sipUri,
            from: toStr || undefined,
            // Auto-bridge on answer (Dec 9, 2026): Telnyx connects
            // this leg to the ringing caller the moment Troy taps
            // Answer — see createAgentLeg linkTo note.
            linkTo: callControlId,
            timeoutSecs: timeoutSecs || 20,
            commandId: 'inb-' + String(callControlId).slice(-8) + '-' + i + '-' + now.toString(36),
            clientState: { kind: 'thread-call-agent', key: callControlId, sellerCallControlId: callControlId },
          }),
        'create agent leg for inbound call'
      )
    )
  );
  for (const r of dialResults) {
    if (r.status === 'fulfilled' && r.value && r.value.callControlId) agentLegs.push(r.value.callControlId);
  }
  return { agentLegs, uris, skippedStale };
}

// Sam-failure fallback: ring Troy's browser for a caller Sam could
// not take. Mutates rec in place; returns true when a browser leg
// is ringing (caller stays on the line), false when nobody can be
// rung (caller then ends as missed, as before).
async function trySamBrowserFallback(event, rec, now) {
  if (!rec || rec.samFallbackAttempted) return false;
  rec.samFallbackAttempted = true;
  const callControlId = rec.sellerLeg || rec.key;
  let dialed;
  try {
    dialed = await dialBrowserLegs(event, rec.to || '', callControlId, now || Date.now());
  } catch (e) {
    console.error('[telnyx-voice-webhook] Sam browser fallback dial failed:', (e && e.message) || e);
    return false;
  }
  if (!dialed.agentLegs.length) return false;
  rec.agentLegs = dialed.agentLegs;
  rec.agentLeg = dialed.agentLegs[0];
  rec.route = 'sam-fallback-browser';
  rec.samRoutedToBrowser = true;
  rec.hunt = 'hunting';
  rec.noAgentUri = false;
  rec.status = 'ringing';
  rec.lastError = 'sam-unavailable-browser-fallback';
  if (dialed.skippedStale && dialed.skippedStale.length) rec.presenceSkipped = dialed.skippedStale;
  try {
    const push = pushLib();
    if (rec.status !== 'ended' && push && typeof push.notifyInboundCall === 'function') {
      await push.notifyInboundCall({ phone: rec.phone, callId: callControlId, at: now || Date.now() }, event);
    }
  } catch (e) {
    console.error('[telnyx-voice-webhook] Sam fallback push failed:', (e && e.message) || e);
  }
  return true;
}


// Ring-then-Sam transition (Troy, Dec 9 ~5:50 PM): seller numbers
// ring Troy personally first; if he does not answer after a few
// rings, the call goes directly to Sam, who answers and books.
// This dials Sam for a caller already ringing; mutates rec.
async function transitionToSam(event, rec, now) {
  if (!rec || rec.samAttempted) return false;
  rec.samAttempted = true;
  rec.samStartedAt = now || Date.now();
  const callControlId = rec.sellerLeg || rec.key;
  let samLeg = null;
  let dialError = '';
  for (let attempt = 0; attempt < 2 && !samLeg; attempt++) {
    if (attempt) await sleep(1000);
    try {
      const leg = await voiceLib().dialSamLeg({
        callControlId,
        from: rec.phone,
        dialedNumber: rec.to,
        commandId: 'sam-' + String(callControlId).slice(-8) + '-' + (now || Date.now()).toString(36),
        clientState: { kind: 'sam-call', key: callControlId, sellerCallControlId: callControlId },
      });
      if (leg && leg.callControlId) samLeg = leg.callControlId;
    } catch (e) {
      dialError = String((e && e.message) || e);
      console.error('[telnyx-voice-webhook] Sam transition dial failed for ' + callControlId + ': ' + dialError);
    }
  }
  if (!samLeg) {
    rec.samDialFailed = true;
    rec.lastError = 'sam-dial-failed: ' + dialError;
    return false;
  }
  rec.samLeg = samLeg;
  rec.agentLeg = samLeg;
  rec.agentLegs = [samLeg];
  rec.route = 'sam';
  rec.hunt = 'sam';
  rec.noAgentUri = false;
  rec.status = 'ringing';
  return true;
}

// Sweep backstop: browser-leg hangup event lost -> Sam still gets
// the call after Troy's ring budget.
async function attemptSamFallback(event, callId) {
  const pairings = await callApi._thread.loadPairings(event);
  const rec = pairings.calls[callId];
  if (!rec) return { attempted: false, reason: 'unknown call' };
  if (rec.route !== 'ring-then-sam' || rec.samAttempted || rec.agentAnswered || rec.status !== 'ringing') {
    return { attempted: false, reason: 'not-ring-then-sam' };
  }
  for (const legId of Array.from(new Set(rec.agentLegs || []))) {
    await safeVoice(() => voiceLib().hangup(legId), 'hangup presumed-dead browser leg (Sam transition)');
  }
  rec.agentLegs = [];
  rec.agentLeg = null;
  const ok = await transitionToSam(event, rec, Date.now());
  if (!ok) {
    // Sam could not be dialed: ring Troy once more rather than
    // hanging up on the seller.
    const back = await trySamBrowserFallback(event, rec, Date.now());
    if (!back) {
      rec.status = 'ended';
      rec.endedAt = Date.now();
      await safeVoice(() => voiceLib().hangup(rec.sellerLeg), 'hangup inbound leg (Sam transition failed)');
    }
  }
  rec.updatedAt = Date.now();
  await callApi._thread.savePairings(pairings, event);
  return { attempted: true, samDialed: ok };
}

async function handleInboundCallBrowser(evt, event, fromStr, toStr, callControlId, pairings, now, opts) {
  const { agentLegs, uris, skippedStale } = await dialBrowserLegs(event, toStr, callControlId, now, opts && opts.ringThenSam ? 15 : 20);
  const rec = {
    key: callControlId,
    phone: fromStr || '',
    to: toStr || null,
    sellerLeg: callControlId,
    agentLeg: agentLegs[0] || null,
    agentLegs,
    status: 'ringing',
    direction: 'inbound',
    agentAnswered: false,
    sellerHuman: false,
    sellerAnswered: false,
    startedAt: now,
    updatedAt: now,
    hunt: agentLegs.length ? 'hunting' : 'no-agent',
    noAgentUri: agentLegs.length === 0,
  };
  // Sam was the intended route but the on/off gate sent the call
  // here instead — record why, so the thread/watchdog can tell a
  // deliberately-routed call from a Sam failure.
  if (opts && opts.samDisabledReason) {
    rec.samDisabledReason = opts.samDisabledReason;
    rec.samRoutedToBrowser = true;
  }
  if (opts && opts.ringThenSam) {
    rec.route = 'ring-then-sam';
    rec.samPending = true;
    rec.hunt = agentLegs.length ? 'ringing-troy-then-sam' : 'sam';
  }
  if (skippedStale.length) rec.presenceSkipped = skippedStale;
  pairings.calls[callControlId] = rec;
  // The agent can answer before this save lands — merge any signal
  // stashed while the pairing did not exist yet, and if the agent
  // already answered, answer the inbound leg now (the branch that
  // normally does this never ran for a stashed event).
  await callApi._thread.mergePending(event, callControlId, rec);
  if (rec.agentAnswered && !rec.sellerAnswered) {
    const outcome = await answerInboundLeg(event, rec, voiceLib(), 'answer inbound leg (pending merge)');
    if (outcome === 'already-answered') await bridgePairingOnce(rec, voiceLib(), 'bridge inbound leg (already answered, pending merge)');
  }
  if (opts && opts.ringThenSam && !agentLegs.length && !rec.agentAnswered) {
    // Nobody to ring (no live browser): Sam takes it immediately.
    await transitionToSam(event, rec, now);
  }
  rec.updatedAt = Date.now();
  await callApi._thread.savePairings(pairings, event);
  // Web push wake-up (Layer 1): a notification, NOT a ring — it gets
  // Troy to tap, the tap opens Conversations at ?inbound=<id>, the
  // page (re)connects, and the re-dial flow rings the live client.
  try {
    const push = pushLib();
    if (push && typeof push.notifyInboundCall === 'function') {
      await push.notifyInboundCall({ phone: rec.phone, callId: callControlId, at: now }, event);
    }
  } catch (e) {
    console.error('[telnyx-voice-webhook] inbound push failed:', (e && e.message) || e);
  }
  if (!agentLegs.length) {
    console.error(
      '[telnyx-voice-webhook] INBOUND CALL WITH NO AGENT LEG — caller ' +
        (rec.phone || '?') +
        ' to ' +
        (rec.to || '?') +
        ' call ' +
        callControlId +
        (uris.length ? ' (URIs existed but no leg was created)' : ' (no agent SIP URI in store)') +
        (skippedStale.length ? ' presence-skipped: ' + skippedStale.join(',') : '')
    );
  }
  return { handled: true, inbound: true, status: rec.status, agentLegs: agentLegs.length, noAgentUri: rec.noAgentUri };
}

// The Sam path (Nov 27, 2026): dial ElevenLabs' Sam for the seller.
// Same two-step shape as the browser path (dial a leg, then answer +
// bridge on its call.answered) — only the leg is Sam's SIP trunk,
// not a WebRTC credential. The Sam leg is stored in agentLeg /
// agentLegs too, so findByLeg + the hangup/bridge logic treat it as
// the agent leg; `route: 'sam'` marks the pairing so the PSTN
// fallback never fires on it (see tryPstnFallback) and the sweep
// closes a dead Sam dial faster (see cc-inbound-sweep.js).
// No inbound push: Sam is answering, so there is nobody to wake —
// Troy learns about the call from Sam's post-call note in the thread
// (cc-sam-webhook.js). A failed Dial never routes to Troy's browser
// or the PSTN fallback mid-call: the caller is hung up cleanly, the
// miss is logged, and the watchdog flags it (samDialFailed).
async function handleInboundCallSam(evt, event, fromStr, toStr, callControlId, pairings, now, opts) {
  const v = voiceLib();
  // Save the pairing BEFORE dialing Sam (Nov 28, 2026 — Halima
  // retest): the outbound thread-call path saves first and never
  // races; the Sam path dialed first, so a sub-second Sam answer
  // landed while no pairing existed and the bridge depended on a
  // stashed signal being re-read in time — and the 12:40 PM
  // re-merge fix still missed it twice (1:12 PM). Saving first
  // means a late call.answered always finds the pairing
  // (second-chance lookup by sellerCallControlId in
  // applyThreadCallEvent), and a retried call.initiated hits the
  // duplicate branch instead of dialing Sam twice.
  const rec = {
    key: callControlId,
    phone: fromStr || '',
    to: toStr || null,
    sellerLeg: callControlId,
    samLeg: null,
    agentLeg: null,
    agentLegs: [],
    status: 'ringing',
    direction: 'inbound',
    route: 'sam',
    samAnswered: false,
    agentAnswered: false,
    sellerHuman: false,
    sellerAnswered: false,
    startedAt: now,
    updatedAt: now,
    hunt: 'sam',
    noAgentUri: false,
    samAttempted: true,
    samStartedAt: now,
    ...(opts && opts.busyCallId ? { busyRoutedToSam: true, busyCallId: opts.busyCallId } : {}),
  };
  pairings.calls[callControlId] = rec;
  await callApi._thread.savePairings(pairings, event);
  let samLeg = null;
  let dialError = '';
  for (let attempt = 0; attempt < 2 && !samLeg; attempt++) {
    if (attempt) await sleep(1000);
    try {
      const leg = await v.dialSamLeg({
        callControlId,
        from: fromStr,
        dialedNumber: toStr,
        commandId: 'sam-' + String(callControlId).slice(-8) + '-' + now.toString(36),
        clientState: { kind: 'sam-call', key: callControlId, sellerCallControlId: callControlId },
      });
      if (leg && leg.callControlId) samLeg = leg.callControlId;
    } catch (e) {
      dialError = String((e && e.message) || e);
      console.error('[telnyx-voice-webhook] Sam dial attempt ' + (attempt + 1) + ' failed for ' + callControlId + ': ' + dialError);
    }
  }
  if (samLeg) {
    rec.samLeg = samLeg;
    rec.agentLeg = samLeg;
    rec.agentLegs = [samLeg];
  } else {
    rec.samDialFailed = true;
    rec.lastError = 'sam-dial-failed: ' + dialError;
    rec.hunt = 'sam-dial-failed';
  }
  // The Sam leg can answer before this save lands — merge any signal
  // stashed while the pairing did not exist yet, and if Sam already
  // answered, answer the inbound leg now (same as the browser path).
  await callApi._thread.mergePending(event, callControlId, rec);
  if (rec.agentAnswered && !rec.sellerAnswered) {
    // Inbound: answering IS the human signal — the caller is a real
    // person on the line (Nov 28, 2026), hence markAnswered.
    const outcome = await answerInboundLeg(event, rec, voiceLib(), 'answer inbound leg (pending merge)', { markAnswered: true });
    if (outcome === 'already-answered') await bridgePairingOnce(rec, voiceLib(), 'bridge Sam leg (already answered, pending merge)');
  }
  rec.updatedAt = Date.now();
  await callApi._thread.savePairings(pairings, event);
  // Sam answers in <1s — its call.answered can land after the merge
  // above ran but before this save propagated, leaving the answer
  // stashed and orphaned: nothing re-reads it (the merge already
  // ran), the sweep's bridge retry needs agentAnswered, and the
  // caller hears ringback until they hang up. Re-merge AFTER the
  // save, with one short retry, so a stashed answer is picked up.
  // (Nov 28, 2026: three Halima calls — Sam greeted into the void,
  // ASR 0.0s, no bridge.) This block is now the BACKSTOP, not the
  // bridge: with save-before-dial above, a late call.answered finds
  // the pairing and answers the seller leg on the event path, and
  // Telnyx auto-bridges on answer (link_to + bridge_on_answer in
  // dialSamLeg). If Sam answered, answer the seller leg here too
  // so the explicit bridge can form.
  if (samLeg && !rec.agentAnswered) {
    await callApi._thread.mergePending(event, callControlId, rec);
    if (!rec.agentAnswered) {
      await sleep(750);
      await callApi._thread.mergePending(event, callControlId, rec);
    }
    if (rec.agentAnswered) {
      if (rec.route === 'sam') rec.samAnswered = true;
      if (!rec.sellerAnswered) {
        const outcome = await answerInboundLeg(event, rec, v, 'answer inbound leg (post-save merge)', { markAnswered: true });
        if (outcome === 'already-answered') await bridgePairingOnce(rec, v, 'bridge Sam leg (already answered, post-save merge)');
        // Save EVERY outcome (Dec 10, 2026): a failed / caller-gone
        // answer used to live only in memory here, so the exact
        // error — and the ended state — never reached the store.
        rec.updatedAt = Date.now();
        await callApi._thread.savePairings(pairings, event);
      }
    }
  }
  if (!samLeg) {
    // Nobody is coming: end the call now instead of leaving the
    // seller ringing into nothing. The seller-leg hangup event closes
    // the pairing out (status ended + missed-call thread entry); the
    // sweep's Sam ring-end is the backstop if that event never lands.
    console.error(
      '[telnyx-voice-webhook] INBOUND CALL WITH NO SAM LEG — caller ' +
        (rec.phone || '?') +
        ' to ' +
        (rec.to || '?') +
        ' call ' +
        callControlId +
        ' (' + dialError + ')'
    );
    // Busy route (Dec 11, 2026): Troy is mid-call — a dead Sam leg
    // must NOT fall back to ringing his browser over the live seller.
    // The caller ends cleanly below and the miss logs to the thread.
    const back = (opts && opts.busyCallId) ? false : await trySamBrowserFallback(event, rec, Date.now());
    if (back) {
      rec.updatedAt = Date.now();
      await callApi._thread.savePairings(pairings, event);
      return { handled: true, inbound: true, route: 'sam-fallback-browser', status: 'ringing', samLeg: null, samDialFailed: true };
    }
    await safeVoice(() => v.hangup(rec.sellerLeg), 'hangup inbound leg (Sam dial failed)');
  }
  return { handled: true, inbound: true, route: 'sam', status: rec.status, samLeg: samLeg || null, samDialFailed: !samLeg };
}

// ---- PSTN fallback (Layer 2, Nov 26, 2026) ----
// The GHL-equivalent safety net: when no browser answers an inbound
// call inside the ~20s ring budget, dial Troy's real mobile from the
// business DID and bridge the seller to it. BEHIND A FLAG, DEFAULT
// OFF: INBOUND_PSTN_FALLBACK_ENABLED must be 'true' (or '1') AND
// INBOUND_PSTN_FALLBACK_NUMBER must hold the mobile number. With the
// flag off this whole path is inert — the call ends as a missed call
// instead. The number is env-only on purpose: Troy's personal mobile
// never goes in the repo.
// The fallback leg is a normal Call Control leg with AMD premium: when
// it answers, the bridge WAITS for the AMD verdict (see the agent
// answer + AMD branches in applyThreadCallEvent) so the seller is
// never bridged to Troy's voicemail greeting.
function pstnFallbackConfig() {
  const raw = String(process.env.INBOUND_PSTN_FALLBACK_ENABLED || '').toLowerCase().trim();
  const enabled = raw === 'true' || raw === '1';
  const number = String(process.env.INBOUND_PSTN_FALLBACK_NUMBER || '').trim();
  return { enabled, number };
}
// Dial the fallback leg for an in-memory pairing record. Works on the
// already-loaded pairings object (the webhook's applyThreadCallEvent
// saves it at the end) — the exported attemptPstnFallback wrapper
// below loads + saves for callers that do not hold the record (the
// scheduled sweep). Returns {attempted, fallbackLeg?, reason?}.
// Only fires when no browser leg is still ringing: the fallback is the
// last resort, not a parallel ring. opts.force (sweep only): the ring
// budget is spent, so listed legs are past their 20s timeout even if
// their hangup events never arrived (a leg with no call_control_id
// and no events at all was seen Nov 26) — hang them up best-effort
// and proceed instead of refusing.
async function tryPstnFallback(pairings, rec, event, opts) {
  const cfg = pstnFallbackConfig();
  if (!cfg.enabled) return { attempted: false, reason: 'disabled' };
  if (!cfg.number) return { attempted: false, reason: 'no-number-configured' };
  if (!rec || rec.direction !== 'inbound') return { attempted: false, reason: 'not-inbound' };
  // Sam route (Nov 27, 2026): a Sam call that never connects ends as
  // a missed call with a flag — it NEVER falls back to Troy's mobile
  // (or browser) mid-call. The seller hangs up cleanly and Troy calls
  // back from the thread note. This guard is the single choke point:
  // both the event path (agent-leg hangup) and the sweep's forced
  // attempt go through here.
  if (rec.route === 'sam') return { attempted: false, reason: 'sam-route-no-fallback' };
  if (rec.status !== 'ringing') return { attempted: false, reason: 'not-ringing' };
  if (rec.agentAnswered) return { attempted: false, reason: 'already-answered' };
  if (rec.fallbackAttempted) return { attempted: false, reason: 'already-attempted' };
  const v = voiceLib();
  if ((rec.agentLegs || []).length) {
    if (!(opts && opts.force)) return { attempted: false, reason: 'agent-legs-still-ringing' };
    for (const legId of Array.from(new Set(rec.agentLegs))) {
      await safeVoice(() => v.hangup(legId), 'hangup presumed-dead agent leg (sweep force)');
    }
    rec.agentLegs = [];
    rec.agentLeg = null;
  }
  if (rec.agentLeg) {
    await safeVoice(() => v.hangup(rec.agentLeg), 'hangup stale agent leg before PSTN fallback');
  }
  let fallback = null;
  try {
    fallback = await v.createCall({
      to: cfg.number,
      from: rec.to || undefined,
      amd: true,
      timeoutSecs: 20,
      clientState: { kind: 'thread-call-agent', key: rec.key, sellerCallControlId: rec.sellerLeg, fallback: true },
    });
  } catch (e) {
    rec.fallbackAttempted = true;
    rec.fallbackFailed = true;
    rec.lastError = 'pstn-fallback-failed: ' + String((e && e.message) || e);
    rec.updatedAt = Date.now();
    return { attempted: true, failed: true, detail: String((e && e.message) || e) };
  }
  if (!fallback || !fallback.callControlId) {
    rec.fallbackAttempted = true;
    rec.fallbackFailed = true;
    rec.updatedAt = Date.now();
    return { attempted: true, failed: true, detail: 'no call_control_id' };
  }
  rec.fallbackAttempted = true;
  rec.fallbackAt = Date.now();
  rec.fallbackLeg = fallback.callControlId;
  rec.agentLegs = [fallback.callControlId];
  rec.agentLeg = fallback.callControlId;
  rec.updatedAt = Date.now();
  return { attempted: true, fallbackLeg: fallback.callControlId };
}
async function attemptPstnFallback(event, callId, opts) {
  const pairings = await callApi._thread.loadPairings(event);
  const rec = pairings.calls[callId];
  if (!rec) return { attempted: false, reason: 'unknown call' };
  const result = await tryPstnFallback(pairings, rec, event, opts);
  await callApi._thread.savePairings(pairings, event);
  return result;
}

// ---- core event application (unit-tested) ----
async function applyCallEvent(evt, event) {
  const type = evt && evt.event_type;
  const payload = (evt && evt.payload) || {};
  const callControlId = payload.call_control_id || null;
  if (!type) return { handled: false, reason: 'no event_type' };

  // Recordings are session-independent (they can land after stop).
  if (type === 'call.recording.saved') {
    const urls = payload.recording_urls || {};
    const url = urls.mp3 || urls.wav || '';
    if (!callControlId || !url) return { handled: false, reason: 'recording without id/url' };
    // Dec 11, 2026: thread pairing FIRST. This branch only ever
    // looked up the dialer session, so every Conversations thread
    // call's recording landed unnamed (Troy's 9 AM orphan: a
    // 22-second recording with no seller on it). Correlate by leg id,
    // then by the client_state seller id; name comes from the thread.
    let threadRec = null;
    let threadCallId = null;
    let threadName = '';
    try {
      const pairings = await callApi._thread.loadPairings(event);
      const st = voice.decodeClientState(payload.client_state) || {};
      const found = callApi._thread.findByLeg(pairings, callControlId) ||
        (st.sellerCallControlId && pairings.calls[st.sellerCallControlId]
          ? { callId: st.sellerCallControlId, rec: pairings.calls[st.sellerCallControlId] }
          : null);
      if (found) {
        threadRec = found.rec;
        threadCallId = found.callId;
        threadName = await callApi._thread.lookupThreadName(event, threadRec);
      }
    } catch (e) { /* naming is best-effort — the recording still saves */ }
    let threadMarket = (threadRec && threadRec.market) || '';
    if (!threadMarket && threadRec && threadRec.to) {
      try {
        const dialedKey = telnyxLib.phoneKey(threadRec.to);
        for (const [mk, list] of Object.entries(telnyxLib.SENDER_POOLS || {})) {
          if ((list || []).some((n) => { try { return telnyxLib.phoneKey(n) === dialedKey; } catch (e) { return false; } })) { threadMarket = mk; break; }
        }
      } catch (e) { /* unknown dialed number — market stays blank */ }
    }
    const session = threadRec ? null : await engine.loadSession(event);
    let lead = null;
    let leg = null;
    if (session) {
      leg = legFor(session, callControlId);
      if (leg && leg.leadKey) lead = engine.findLead(session, leg.leadKey);
    }
    const rec = {
      id: callControlId,
      callControlId,
      ...(threadCallId ? { threadCallId } : {}),
      phone: (threadRec && threadRec.phone) || (lead && lead.phone) || payload.to || '',
      name: threadName || (lead && lead.name) || '',
      market: threadMarket || (lead && lead.market) || (session && session.market) || '',
      at: Date.parse(payload.recorded_at || '') || Date.now(),
      durationSecs: typeof payload.duration_secs === 'number' ? payload.duration_secs : null,
      url,
      // (Fix round 2) the Recordings API id — cc-scribe resolves a
      // FRESH download link through GET /v2/recordings/<id> because
      // the webhook's S3 link dies after 10 minutes. Without this,
      // any transcribe more than 10 minutes after the call fails.
      recordingId: payload.recording_id || null,
      format: urls.mp3 ? 'mp3' : 'wav',
      channels: payload.channels || 'single',
    };
    const r = await engine.addRecording(rec, event);
    return { handled: true, recording: r };
  }

  // Thread calls (Conversations single-call placement) — routed by
  // client_state kind, or by a pairing match when client_state is
  // absent. Everything else falls through to the dialer session logic.
  const threadState = voice.decodeClientState(payload.client_state);
  if (threadState.kind === 'thread-call' || threadState.kind === 'thread-call-agent' || threadState.kind === 'sam-call') {
    return applyThreadCallEvent(evt, event, threadState);
  }
  if (callControlId) {
    const pairings = await callApi._thread.loadPairings(event);
    if (callApi._thread.findByLeg(pairings, callControlId)) {
      return applyThreadCallEvent(evt, event, threadState);
    }
    // Buyer-blast forward legs (Dec 3, 2026): no pairing by design —
    // the transfer owns the call. Leg B (the transfer leg to Troy)
    // carries client_state kind 'buyer-forward' with key = leg A's
    // call_control_id; leg A is keyed by its own id in
    // pairings.forwards. Without this branch both legs fall to the
    // missed-call backstop: leg B's hangup would open a phantom
    // thread for Troy's own number, and leg A's hangup would log
    // every forwarded conversation as a missed call.
    const fwdRec = findForwardRecord(pairings, callControlId, threadState);
    if (fwdRec) return handleForwardEvent(evt, event, fwdRec, threadState, callControlId, pairings);
  }

  // Inbound calls: no client_state, no pairing — the caller dialed one
  // of our numbers (direction 'inbound'). Ring the agent's browser.
  // Telnyx sends direction 'incoming' (not 'inbound') on real
  // call.initiated events — 'inbound' is our internal pairing label.
  // Accept both so a real inbound call reaches handleInboundCall.
  // (Nov 26: the 'inbound'-only gate dropped every real inbound call
  // with "no active session" — proven by local repro.)
  const dir = String(payload.direction || '').toLowerCase();
  if (type === 'call.initiated' && (dir === 'incoming' || dir === 'inbound')) {
    return handleInboundCall(evt, event);
  }

  const session = await engine.loadSession(event);
  if (!session) {
    // Missed-call backstop (Nov 27, gap 8): no session, no pairing —
    // log the miss so the caller still appears in Conversations.
    const missedLogged = await logMissedCallBackstop(evt, event);
    return { handled: false, reason: 'no active session', ...(missedLogged ? { missedLogged: true } : {}) };
  }
  const state = voice.decodeClientState(payload.client_state);
  // Correlate by call_control_id first; fall back to client_state ids.
  let leg = legFor(session, callControlId);
  if (!leg && state.leadKey) {
    leg = Object.values(session.legs).find((l) => l.leadKey === state.leadKey && l.state !== 'ended') || null;
  }
  if (!leg && type !== 'call.initiated') {
    // Missed-call backstop (Nov 27, gap 8): unknown leg, no pairing —
    // log the miss so the caller still appears in Conversations.
    const missedLogged = await logMissedCallBackstop(evt, event);
    return { handled: false, reason: 'unknown leg: ' + callControlId, ...(missedLogged ? { missedLogged: true } : {}) };
  }

  if (type === 'call.initiated') {
    if (leg) leg.state = leg.state === 'ended' ? leg.state : 'ringing';
    await engine.saveSession(session, event);
    return { handled: true };
  }

  if (type === 'call.answered') {
    leg.answeredAt = leg.answeredAt || Date.now();
    if (leg.kind === 'agent') {
      leg.state = 'answered';
      const winnerId = session.winnerCallControlId;
      if (winnerId && winnerId !== leg.callControlId) {
        const v = voiceLib();
        await safeVoice(() => v.bridge(winnerId, leg.callControlId), 'bridge winner<->agent');
        const winnerLeg = legFor(session, winnerId);
        if (winnerLeg) winnerLeg.state = 'bridged';
        leg.state = 'bridged';
      }
      await engine.saveSession(session, event);
      return { handled: true, bridged: !!winnerId };
    }
    // Seller leg answered — AMD verdict decides (detection event). If
    // the call was placed without AMD (amdResult already 'disabled'),
    // the answer itself is the win signal.
    leg.state = 'answered';
    if (leg.amdResult === 'disabled') {
      leg.amdResult = 'human';
      leg.state = 'answered-human';
      await declareWinner(session, leg, event);
    }
    await engine.saveSession(session, event);
    return { handled: true };
  }

  if (isAmdEvent(type)) {
    if (leg.kind !== 'seller') return { handled: false, reason: 'AMD event for non-seller leg' };
    if (leg.state === 'ended') {
      // Stale verdict for a leg we already hung up (race loser) — the
      // state we wrote when it ended stands.
      return { handled: true, duplicate: true };
    }
    // Premium AMD (see telnyx-voice-lib.js): human_residence /
    // human_business are human, 'not_sure' is human per Telnyx,
    // silence/fax/beep are machine.
    const verdict = amdVerdict(payload.result);
    if (verdict === 'machine') {
      leg.amdResult = 'machine';
      leg.state = 'ended';
      leg.endedAt = Date.now();
      leg.endReason = 'machine';
      const lead = engine.findLead(session, leg.leadKey);
      if (lead && lead.status !== 'done') {
        lead.status = 'done';
        lead.disposition = 'Machine';
        lead.autoDisposition = true;
      }
      session.stats.machines += 1;
      const v = voiceLib();
      await safeVoice(() => v.hangup(leg.callControlId), 'hangup machine leg');
      await engine.saveSession(session, event);
      const fresh = await refillAndMaybeComplete(session, event);
      return { handled: true, machine: true, session: fresh && fresh.status };
    }
    if (verdict === 'human') {
      leg.amdResult = 'human';
      leg.state = 'answered-human';
      if (!session.winnerCallControlId) {
        await declareWinner(session, leg, event);
        await engine.saveSession(session, event);
        return { handled: true, winner: leg.callControlId };
      }
      // A human answered but the agent is already on the winner —
      // this leg loses the race as an answered human.
      leg.state = 'ended';
      leg.endedAt = Date.now();
      leg.endReason = 'lost-race';
      const lead = engine.findLead(session, leg.leadKey);
      if (lead && lead.status !== 'done') {
        lead.status = 'done';
        lead.disposition = 'Callback Later';
        lead.autoDisposition = true;
        session.stats.callbacks += 1;
      }
      const v = voiceLib();
      await safeVoice(() => v.hangup(leg.callControlId), 'hangup late human leg');
      await engine.saveSession(session, event);
      return { handled: true, lateHuman: true };
    }
    return { handled: false, reason: 'unmapped AMD result: ' + String(payload.result || '') };
  }

  if (type === 'call.hangup') {
    if (leg.state === 'ended') {
      // Duplicate terminal event (e.g. the hangup we issued for a
      // machine/loser) — state already reflects it.
      return { handled: true, duplicate: true };
    }
    leg.state = 'ended';
    leg.endedAt = Date.now();
    leg.endReason = String(payload.hangup_cause || 'hangup');
    if (typeof payload.duration_secs === 'number') leg.durationSecs = payload.duration_secs;

    if (leg.kind === 'agent') {
      // Agent hung up (or dropped). If the winner is still live, the
      // lead waits for the agent's disposition from the page.
      const lead = session.connectedLeadKey ? engine.findLead(session, session.connectedLeadKey) : null;
      if (lead && lead.status === 'connected') lead.status = 'awaiting-disposition';
      await engine.saveSession(session, event);
      return { handled: true, agentHangup: true };
    }

    const lead = engine.findLead(session, leg.leadKey);
    const isWinner = session.winnerCallControlId === leg.callControlId;
    if (isWinner) {
      // The connected seller hung up: clear the win and free the agent
      // leg, but the session STAYS 'connected' — the lead is waiting on
      // the agent's disposition from the page, and the disposition
      // action is what resumes dialing (cc-dialer-api). No refill here:
      // the agent dispositions one call at a time.
      if (lead && lead.status === 'connected') {
        lead.status = 'awaiting-disposition';
        if (typeof payload.duration_secs === 'number') lead.durationSecs = payload.duration_secs;
      }
      const agentLeg = session.agentCallControlId ? legFor(session, session.agentCallControlId) : null;
      session.winnerCallControlId = null;
      if (agentLeg && agentLeg.state !== 'ended') {
        agentLeg.state = 'ended';
        agentLeg.endedAt = Date.now();
        const v = voiceLib();
        await safeVoice(() => v.hangup(agentLeg.callControlId), 'hangup agent after winner');
      }
      session.agentCallControlId = null;
      await engine.saveSession(session, event);
      return { handled: true, winnerHangup: true, session: session.status };
    }

    // Ordinary leg ending (no answer / busy / failed / our hangup).
    if (lead && lead.status !== 'done') {
      const auto = autoDispositionForHangup(leg, payload);
      if (auto) {
        lead.status = 'done';
        lead.disposition = auto;
        lead.autoDisposition = true;
        if (auto === 'No Answer') session.stats.noAnswers += 1;
        if (auto === 'Machine') session.stats.machines += 1;
      } else {
        lead.status = 'pending';
        lead.callControlId = null;
      }
    }
    await engine.saveSession(session, event);
    const fresh = await refillAndMaybeComplete(session, event);
    return { handled: true, session: fresh && fresh.status };
  }

  if (type === 'call.bridged') {
    if (leg) {
      leg.state = 'bridged';
      await engine.saveSession(session, event);
    }
    return { handled: true };
  }

  return { handled: false, reason: 'unhandled event type: ' + type };
}

// ---- signature verification (Ed25519 — same as telnyx-webhook.js) ----
const TELNYX_TIMESTAMP_TOLERANCE_SEC = 300; // Telnyx-documented 5-min replay window
function verifySignature(rawBody, headers, nowSec) {
  // FAIL CLOSED (Dec 23, 2026 security): a missing or malformed
  // TELNYX_PUBLIC_KEY must never mean "process unverified" — anyone
  // who finds the URL could forge inbound texts / call events.
  // Missing key -> configured:false, valid:false (handler answers
  // 503, nothing is processed). Malformed key/signature -> invalid.
  const pubB64 = String(process.env.TELNYX_PUBLIC_KEY || '').trim();
  if (!pubB64) return { configured: false, valid: false };
  const h = headers || {};
  const sigB64 = h['telnyx-signature-ed25519'] || h['Telnyx-Signature-Ed25519'];
  const ts = h['telnyx-timestamp'] || h['Telnyx-Timestamp'];
  if (!sigB64 || !ts) return { configured: true, valid: false };
  // REPLAY FRESHNESS (Dec 23, 2026): a valid signature alone never
  // expires — a captured payload could be re-POSTed forever. Telnyx
  // signs at delivery (retries are immediate and re-signed) and its
  // docs say reject telnyx-timestamp more than 5 minutes from the
  // server clock. Non-numeric or out-of-window -> invalid (handler
  // 400, nothing processed); fail-closed missing-key 503 unchanged.
  // In-window duplicates still rely on applyEvent/applyCallEvent
  // dedupe (message id / call-leg state) — this bounds replay to
  // 5 minutes instead of forever.
  const tsSec = /^\d+$/.test(String(ts).trim()) ? Number(ts) : NaN;
  const now = Number.isFinite(nowSec) ? nowSec : Math.floor(Date.now() / 1000);
  if (!Number.isFinite(tsSec) || Math.abs(now - tsSec) > TELNYX_TIMESTAMP_TOLERANCE_SEC) {
    return { configured: true, valid: false, error: 'stale or malformed telnyx-timestamp (replay window)' };
  }
  try {
    const rawKey = Buffer.from(pubB64, 'base64');
    // A real Telnyx Ed25519 public key is exactly 32 bytes and
    // round-trips through base64; anything else is a bad env value.
    if (rawKey.length !== 32 || rawKey.toString('base64') !== pubB64) {
      return { configured: true, valid: false, error: 'TELNYX_PUBLIC_KEY is not a 32-byte base64 Ed25519 key' };
    }
    const sig = Buffer.from(String(sigB64), 'base64');
    if (sig.length !== 64) return { configured: true, valid: false };
    // Wrap the raw 32-byte Ed25519 key in an SPKI DER envelope.
    const der = Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), rawKey]);
    const key = crypto.createPublicKey({ key: der, format: 'der', type: 'spki' });
    const data = Buffer.from(String(ts) + '|' + rawBody, 'utf8');
    return { configured: true, valid: crypto.verify(null, data, key, sig) };
  } catch (e) {
    return { configured: true, valid: false, error: String((e && e.message) || e) };
  }
}

exports.handler = async (event) => {
  const respond = (status, obj) => ({
    statusCode: status,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(obj),
  });
  try {
    if (event.httpMethod !== 'POST') return respond(405, { error: 'POST only' });
    let raw = event.body || '';
    if (event.isBase64Encoded) raw = Buffer.from(raw, 'base64').toString('utf8');

    const sig = verifySignature(raw, event.headers || {});
    if (!sig.configured) {
      // Fail closed: no key configured = no webhook is trusted.
      console.error('[telnyx-voice-webhook] TELNYX_PUBLIC_KEY not set — refusing unverified webhook (503). Set it in Netlify env.');
      return respond(503, { error: 'Webhook signature verification not configured' });
    }
    if (!sig.valid) {
      return respond(400, { error: 'Invalid webhook signature' });
    }

    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (e) {
      return respond(400, { error: 'Bad JSON' });
    }
    const evt = parsed && parsed.data ? parsed.data : parsed;
    const result = await applyCallEvent(evt, event);
    return respond(200, { received: true, ...result });
  } catch (e) {
    console.error('[telnyx-voice-webhook]', e);
    return respond(500, { error: String((e && e.message) || e) });
  }
};

// Test hooks (not part of the deployed surface).
exports._test = {
  applyCallEvent,
  handleInboundCall,
  attemptPstnFallback,
  attemptSamFallback,
  tryPstnFallback,
  verifySignature,
  logMissedCallBackstop,
  samEnabled,
  classifyAnswerError,
  answerInboundLeg,
  isSamCall,
  irishSamNumbers,
  troyBusyOutbound,
  setVoiceLib(v) {
    deps.voiceLib = v || null;
  },
  setPushLib(p) {
    deps.pushLib = p || null;
  },
  setVoiceToken(vt) {
    deps.voiceToken = vt || null;
  },
  // Test-only Sam gate override: fn(event) -> boolean | {enabled, on, mode, reason}.
  setSamEnabled(fn) {
    deps.samEnabledOverride = fn || null;
  },
  reset() {
    deps.voiceLib = null;
    deps.pushLib = null;
    deps.voiceToken = null;
    deps.samEnabledOverride = null;
    recentMissLogs.clear();
  },
};
// The scheduled sweep (cc-inbound-sweep.js) drives the PSTN fallback
// for pairings whose agent-leg hangups never arrived.
// Shared with cc-inbound-sweep.js so every answer site classifies
// Telnyx errors the same way (Dec 10, 2026).
exports.answerInboundLeg = answerInboundLeg;
exports.classifyAnswerError = classifyAnswerError;
exports.attemptPstnFallback = attemptPstnFallback;
exports.attemptSamFallback = attemptSamFallback;
