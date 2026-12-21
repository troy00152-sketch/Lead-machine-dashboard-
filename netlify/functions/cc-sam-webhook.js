// netlify/functions/cc-sam-webhook.js
// Post-call webhook for Sam (ElevenLabs ElevenAgents).
// Configured account-wide in the ElevenLabs dashboard: Settings ->
// Webhooks, URL = https://leadmachineapp.com/.netlify/functions/cc-sam-webhook,
// events post_call_transcription + call_initiation_failure. The HMAC
// secret generated at webhook creation goes in Netlify env as
// ELEVENLABS_WEBHOOK_SECRET. gate.ts bypasses this path (same as the
// Telnyx webhooks) — ElevenLabs posts with no dashboard cookie.
//
// What it does, ~1s after hangup:
//   * verifies the ElevenLabs HMAC signature, FAIL CLOSED (Dec 21,
//     2026, Troy r21 gate): unset ELEVENLABS_WEBHOOK_SECRET = 503,
//     bad/missing signature = 401, zero processing either way. Sam
//     post-call is DISABLED until the secret is set in Netlify AND
//     matches the ElevenLabs webhook — same posture as cc-sam-init
//     and cc-sam-tools. External ElevenLabs surface is unproven
//     (connector not connected Dec 21); do not claim Sam works.
//   * appends Sam's handoff note (summary + rating + booking, if any)
//     to the matching Conversations thread — matched by the user_id
//     set at initiation (the thread key), falling back to the caller
//     number — and pushes it to Troy's phone (cc-push notifyReply).
//   * closes out the call pairing when it is still open (hangup
//     events lost) so the call does not linger as 'bridged'/'ringing'.
//   * seals DNC when the seller opted out ON THE CALL (Dec 12, 2026 —
//     ANNEROSE STRODTBECK, Indianapolis: Sam note said "property is
//     not for sale and requested that the agent not call them again"
//     and the thread was still unsealed minutes later). A voice
//     not-for-sale / don't-call-again / opt-out seals exactly like a
//     text opt-out: cc-dnd.applyChannels all-true + 'dnc' tag +
//     sealedAt/sealReason on the enrollment, thread.dnd, HL mirror
//     queued. Detection reads the analysis summary + the SELLER's
//     transcript turns only — Sam's own lines never seal anyone, a
//     booking on the call never seals, and "don't call before 11"
//     (a time window) / "call me back later" stay live.
//
// The full transcript is logged (truncated) for audit; the thread
// gets the compact summary — a full transcript would drown the
// Conversations view. Recording URLs land in the note when present.
// Transcript-only by design (Troy has not asked for MP3 storage).
'use strict';

const crypto = require('crypto');

const store = require('./cc-sam-store');
const pushDefault = require('./cc-push');
const appointments = require('./cc-appointments');

// cc-dnd owns the per-channel DND shapes a seal must write — guarded
// like cc-bot-hook: a seal must still land its legacy markers even if
// that module cannot load.
let dndMod = null;
try {
  dndMod = require('./cc-dnd');
} catch (e) {
  dndMod = null;
}
// Out-of-band HighLevel mirror for auto seals (same queue cc-bot-hook
// enqueues into; the 1/min sweep drains it). Guarded the same way.
let hlSyncQueue = null;
try {
  hlSyncQueue = require('./cc-hl-sync-queue');
} catch (e) {
  hlSyncQueue = null;
}

const deps = { pushLib: null, callApi: null };
function pushLib() {
  return deps.pushLib || pushDefault;
}
function callApi() {
  if (deps.callApi) return deps.callApi;
  try {
    return require('./cc-call-api');
  } catch (e) {
    return null;
  }
}

function rawBody(event) {
  let b = event.body || '';
  if (event.isBase64Encoded) {
    try {
      b = Buffer.from(b, 'base64').toString('utf8');
    } catch (e) { /* fall through with the raw string */ }
  }
  return b;
}

// ElevenLabs signs webhooks with HMAC-SHA256 over the raw body.
// The header arrives either as a bare hex digest or Svix-style
// "t=<timestamp>,v0=<hex>" (v0 over "<timestamp>.<raw body>"). Try
// both forms; a match on either verifies. Returns 'verified' |
// 'no-secret' | 'invalid'.
function verifySignature(event, raw) {
  const secret = String(process.env.ELEVENLABS_WEBHOOK_SECRET || '');
  if (!secret) return 'no-secret';
  const headers = event.headers || {};
  const sig = String(headers['elevenlabs-signature'] || headers['ElevenLabs-Signature'] || headers['ELEVENLABS-SIGNATURE'] || '').trim();
  if (!sig) return 'invalid';
  const candidates = [];
  const m = sig.match(/(?:^|,)\s*v0=([0-9a-fA-F]+)/);
  const t = (sig.match(/(?:^|,)\s*t=([^,]+)/) || [])[1] || '';
  if (m) candidates.push(m[1].toLowerCase());
  if (/^[0-9a-fA-F]{32,}$/.test(sig)) candidates.push(sig.toLowerCase());
  const digests = [crypto.createHmac('sha256', secret).update(raw, 'utf8').digest('hex')];
  if (t) digests.push(crypto.createHmac('sha256', secret).update(t + '.' + raw, 'utf8').digest('hex'));
  for (const c of candidates) {
    for (const d of digests) {
      if (c.length === d.length && crypto.timingSafeEqual(Buffer.from(c, 'utf8'), Buffer.from(d, 'utf8'))) return 'verified';
    }
  }
  return 'invalid';
}

function pickThreadKey(data) {
  if (data && typeof data.user_id === 'string' && data.user_id.trim()) return data.user_id.trim();
  const meta = (data && data.metadata) || {};
  const pc = meta.phone_call || meta.phoneCall || {};
  const caller = pc.caller_id || pc.callerId || pc.from || meta.caller_id || meta.callerId || '';
  if (caller) {
    try {
      return store.phoneKey(caller);
    } catch (e) { /* fall through */ }
  }
  return '';
}

function fmtEt(ms) {
  try {
    return new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/New_York',
      weekday: 'short', month: 'short', day: 'numeric',
      hour: 'numeric', minute: '2-digit',
    }).format(new Date(ms));
  } catch (e) {
    return new Date(ms).toISOString();
  }
}

function fmtDuration(secs) {
  if (!Number.isFinite(secs) || secs <= 0) return '';
  const m = Math.floor(secs / 60);
  const s = Math.round(secs % 60);
  return m ? m + 'm ' + s + 's' : s + 's';
}

function buildNote(data, booking) {
  const analysis = (data && data.analysis) || {};
  const summary = String(analysis.transcript_summary || analysis.summary || '').trim();
  const ok = analysis.call_successful;
  const dur = fmtDuration(Number(data && (data.duration_secs || data.call_duration_secs)));
  const started = data && data.started_at ? Date.parse(data.started_at) : NaN;
  const lines = [];
  lines.push('Sam call' + (Number.isFinite(started) ? ' — ' + fmtEt(started) + ' ET' : '') + (dur ? ' (' + dur + ')' : '') + '.');
  if (summary) lines.push(summary);
  if (ok === true) lines.push('Outcome: successful.');
  else if (ok === false) lines.push('Outcome: not successful.');
  if (booking) {
    lines.push('Booked: ' + booking.label + (booking.name ? ' — ' + booking.name : '') + '.');
  }
  if (data && data.recording_url) lines.push('Recording: ' + String(data.recording_url));
  return lines.join('\n');
}

// ---- voice opt-out seal (Dec 12, 2026 — Annerose Strodtbeck) ----
// Patterns run over (a) the analysis summary, which describes the
// seller in third person ("requested that the agent not call them
// again"), and (b) the seller's own transcript turns, first person
// ("don't call me again"). Sam/agent turns are NEVER scanned: Sam
// saying "I won't call again" is a promise, not proof the seller
// opted out. Returns a short reason string, or null.
const VOICE_SEAL_PATTERNS = [
  // not for sale / not selling (summary + seller forms)
  [/\b(?:property|house|home|it|this) is not for sale\b/i, 'not-for-sale'],
  [/\bnot for sale\b/i, 'not-for-sale'],
  [/\b(?:i'?m|i am|we'?re|we are|they'?re|he'?s|she'?s|owner is|seller is) not (?:selling|interested in selling)\b/i, 'not-selling'],
  [/\bnot interested in selling\b/i, 'not-selling'],
  [/\bno (?:interest|intention) in selling\b/i, 'not-selling'],
  [/\b(?:no|zero) interest\b(?!\s+(?:rate|rates|loan|mortgage|payment|payments)\b)/i, 'not-selling'], // Dec 19 Maria Langston bare "No interest"
  // don't call again — seller first person
  [/\b(?:do not|don'?t|never) call (?:me|us|this number|again)\b/i, 'do-not-call'],
  [/\bstop calling\b/i, 'do-not-call'],
  [/\b(dude|man|please|just) stop\b/i, 'do-not-call'], // Dec 19 Siete Sanders embedded stop, seller transcript form
  [/\bquit calling\b/i, 'do-not-call'],
  // don't call again — summary third person ("requested that the
  // agent not call them again", "asked not to be called again")
  [/\b(?:requested|asked|told (?:the agent|sam|him|her)|wants?|said) (?:that )?(?:the agent |sam |you |they |we )?(?:not|never|to not|to never) call (?:them|him|her|again|back)\b/i, 'do-not-call'],
  [/\basked not to be called\b/i, 'do-not-call'],
  [/\bnot to be (?:called|contacted) again\b/i, 'do-not-call'],
  [/\bdo not (?:call|contact) (?:them|him|her|again)\b/i, 'do-not-call'],
  // remove me / opt out / do not contact
  [/\b(?:remove|take) (?:me|us|them|him|her|my number|this number) (?:off|from) (?:your|the|this) (?:list|call list|calling list)\b/i, 'remove-me'],
  [/\b(?:asked|wants?|requested) to be removed\b/i, 'remove-me'],
  [/\bremoved from (?:your|the|this) (?:list|call list|calling list)\b/i, 'remove-me'],
  [/\bopt(?:ed)?[ -]?out\b/i, 'opt-out'],
  [/\bdo not contact\b/i, 'do-not-contact'],
  [/\bno more calls\b/i, 'do-not-call'],
  // wrong number on voice
  [/\bwrong (?:number|person|#)\b/i, 'wrong-number'],
  [/\bnot my (?:number|#)\b/i, 'wrong-number'],
  // deceased owner reported on the call
  [/\b(?:owner|seller|husband|wife|mother|father|mom|dad) (?:has |have )?(?:pass(?:ed)? away|passed on|died|is deceased)\b/i, 'deceased'],
];
// Explicit future-contact / time-window language keeps the seller
// LIVE unless a hard do-not-call/remove/opt-out also fired:
// "don't call before eleven" is a window, not an opt-out;
// "not selling now, call me in the spring" is a callback, not a seal.
const VOICE_LIVE_PATTERNS = [
  /\bcall (?:me|us) back\b/i,
  /\bcall (?:me|us) (?:again )?(?:in|next|after|tomorrow|later)\b/i,
  /\b(?:reach out|try (?:me|us)|check back) (?:again )?(?:in|next|after|later)\b/i,
  /\b(?:do not|don'?t) call (?:me |us )?before\b/i,
  /\bcall (?:me |us )?after \d/i,
];
const VOICE_HARD_REASONS = ['do-not-call', 'remove-me', 'opt-out', 'do-not-contact', 'wrong-number', 'deceased'];

function detectVoiceOptOut(data) {
  const analysis = (data && data.analysis) || {};
  const summary = String(analysis.transcript_summary || analysis.summary || '');
  const transcript = Array.isArray(data && data.transcript) ? data.transcript : [];
  const sellerTurns = transcript
    .filter((t) => t && /^(user|caller|human|customer)$/i.test(String(t.role || '')))
    .map((t) => String(t.message || ''))
    .join('\n');
  const haystacks = [summary, sellerTurns].filter(Boolean);
  if (!haystacks.length) return null;
  let found = null;
  for (const h of haystacks) {
    for (const [re, reason] of VOICE_SEAL_PATTERNS) {
      if (re.test(h)) { found = reason; break; }
    }
    if (found && VOICE_HARD_REASONS.includes(found)) break;
  }
  if (!found) return null;
  if (!VOICE_HARD_REASONS.includes(found)) {
    for (const h of haystacks) {
      if (VOICE_LIVE_PATTERNS.some((re) => re.test(h))) return null;
    }
  }
  return found;
}

function lowerTags(tags) {
  return (Array.isArray(tags) ? tags : []).map((t) => String(t).trim().toLowerCase());
}

// Seal exactly like cc-bot-hook.sealEnrollment: enrollment record
// gets cc-dnd.applyChannels all-true (dndChannels + dnd + 'dnc' tag),
// sealedAt/sealReason stamps, thread.dnd mirrors, HL mirror queued.
// Never throws into the webhook — returns {sealed, reason} /
// {sealed:false, error}; the note + push already landed either way.
async function sealVoiceOptOut(threadKey, thread, reason, event) {
  try {
    const es = store.enrollStore(event);
    let rec = await store.readJson(es, threadKey);
    if (!rec) {
      rec = {
        key: threadKey,
        phone: (thread && thread.phone) || '+' + threadKey,
        name: (thread && thread.name) || '',
        market: (thread && thread.market) || '',
        tags: [],
        stage: 'sealed',
        enrolledAt: null,
      };
    }
    // Preserve any newer seal markers already on the record.
    const alreadySealed = rec.dnd === true || lowerTags(rec.tags).includes('dnc');
    if (dndMod && typeof dndMod.applyChannels === 'function') {
      dndMod.applyChannels(rec, { sms: true, email: true, call: true }, Date.now());
    } else {
      const tags = Array.isArray(rec.tags) ? rec.tags.map((t) => String(t)) : [];
      if (!lowerTags(tags).includes('dnc')) tags.push('dnc');
      rec.tags = tags;
      rec.dnd = true;
      rec.dndChannels = { sms: true, email: true, call: true };
    }
    if (rec.sealedAt == null) rec.sealedAt = Date.now();
    if (!alreadySealed || !rec.sealReason) rec.sealReason = 'sam-voice-' + reason;
    await store.writeJson(es, threadKey, rec);
    // thread.dnd mirror — reload so the just-appended Sam note and
    // any concurrent write survive.
    try {
      const cs = store.convStore(event);
      const fresh = await store.readJson(cs, threadKey);
      if (fresh && fresh.dnd !== true) {
        fresh.dnd = true;
        await store.writeJson(cs, threadKey, fresh);
      }
    } catch (e) { /* enrollment seal stands */ }
    try {
      if (hlSyncQueue && typeof hlSyncQueue.enqueueSeal === 'function' && event) {
        await hlSyncQueue.enqueueSeal(event, {
          key: threadKey,
          phone: rec.phone || (thread && thread.phone) || ('+' + threadKey),
          channels: { sms: true, email: true, call: true },
          reason: 'sam-voice-' + reason,
        });
      }
    } catch (e) {
      console.error('[cc-sam-webhook] HL sync enqueue failed for ' + threadKey + ' (local seal stands):', String((e && e.message) || e));
    }
    return { sealed: true, reason };
  } catch (e) {
    console.error('[cc-sam-webhook] voice opt-out seal failed for ' + threadKey + ':', String((e && e.message) || e));
    return { sealed: false, error: String((e && e.message) || e) };
  }
}

async function findSamBooking(threadKey, event) {
  if (!threadKey) return null;
  try {
    const list = await appointments.forContact(threadKey, event);
    const cutoff = Date.now() - 2 * 60 * 60 * 1000;
    const recent = (list || [])
      .filter((a) => a && a.source === 'sam' && Number(a.createdAt || 0) >= cutoff)
      .sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0));
    const b = recent[0];
    if (!b) return null;
    return {
      label: fmtEt(Number(b.startMs || Date.parse(b.startISO || ''))) + ' ET',
      name: b.name || '',
    };
  } catch (e) {
    return null;
  }
}

async function closePairingByPhone(phone, event) {
  try {
    const api = callApi();
    if (!api || !api._thread) return;
    const pairings = await api._thread.loadPairings(event);
    let key = null;
    try {
      key = store.phoneKey(phone || '');
    } catch (e) { /* no match */ }
    for (const [callId, rec] of Object.entries((pairings && pairings.calls) || {})) {
      if (!rec || rec.direction !== 'inbound' || rec.status === 'ended') continue;
      const recKey = (() => {
        try {
          return store.phoneKey(rec.phone || '');
        } catch (e) {
          return '';
        }
      })();
      if (key && recKey === key) {
        rec.status = 'ended';
        rec.endedAt = Date.now();
        rec.updatedAt = Date.now();
        try {
          const logged = await api._thread.logCallToThread(event, rec);
          if (logged) rec.loggedToThread = true;
        } catch (e) { /* thread logging never fails the webhook */ }
        await api._thread.savePairings(pairings, event);
        return;
      }
    }
  } catch (e) { /* close-out never fails the webhook */ }
}

function respond(statusCode, obj) {
  return {
    statusCode,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    body: JSON.stringify(obj),
  };
}

exports.handler = async (event) => {
  const raw = rawBody(event);
  const sigState = verifySignature(event, raw);
  if (sigState === 'invalid') {
    console.error('[cc-sam-webhook] bad ElevenLabs signature — refusing');
    return respond(401, { error: 'invalid signature' });
  }
  if (sigState === 'no-secret') {
    console.error('[cc-sam-webhook] ELEVENLABS_WEBHOOK_SECRET unset — refusing (fail closed, Sam post-call disabled)');
    return respond(503, { error: 'Sam webhook is not configured (ELEVENLABS_WEBHOOK_SECRET missing)' });
  }
  let body = {};
  try {
    body = raw ? JSON.parse(raw) : {};
  } catch (e) {
    return respond(400, { error: 'Bad JSON' });
  }
  const type = String(body.type || body.event || '');
  const data = (body.data && typeof body.data === 'object') ? body.data : body;
  if (type === 'post_call_transcription' || type === 'post-call-transcription') {
    const threadKey = pickThreadKey(data);
    const booking = await findSamBooking(threadKey, event);
    const note = buildNote(data, booking);
    const transcript = Array.isArray(data.transcript) ? data.transcript : [];
    if (transcript.length) {
      const text = transcript
        .map((t) => (t.role || '?') + ': ' + (t.message || ''))
        .join('\n')
        .slice(0, 8000);
      console.log('[cc-sam-webhook] transcript ' + (data.conversation_id || '') + ':\n' + text);
    }
    if (threadKey) {
      try {
        const thread = await store.loadThread(threadKey, event);
        await store.appendThreadMessage(threadKey, {
          kind: 'note',
          via: 'sam',
          body: note,
          phone: (thread && thread.phone) || '',
          name: (thread && thread.name) || '',
          market: (thread && thread.market) || 'carolina',
        }, event);
        try {
          const push = pushLib();
          if (push && typeof push.notifyReply === 'function') {
            await push.notifyReply({
              threadKey,
              name: (thread && thread.name) || '',
              phone: (thread && thread.phone) || '',
              preview: note.slice(0, 200),
              at: Date.now(),
            }, event);
          }
        } catch (e) {
          console.error('[cc-sam-webhook] push failed:', (e && e.message) || e);
        }
        // Voice opt-out seal: a booked seller never seals; anyone
        // who said not-for-sale / don't-call-again on the call seals
        // DNC now, same as a text opt-out.
        const voiceOptOut = booking ? null : detectVoiceOptOut(data);
        if (voiceOptOut) {
          const seal = await sealVoiceOptOut(threadKey, thread, voiceOptOut, event);
          console.log('[cc-sam-webhook] voice opt-out ' + voiceOptOut + ' for ' + threadKey + ' — sealed=' + seal.sealed);
        }
        const meta = (data && data.metadata) || {};
        const pc = meta.phone_call || meta.phoneCall || {};
        await closePairingByPhone(pc.caller_id || pc.callerId || pc.from || '', event);
      } catch (e) {
        console.error('[cc-sam-webhook] thread append failed:', (e && e.message) || e);
      }
    } else {
      console.error('[cc-sam-webhook] post_call_transcription with no thread match (conversation ' + (data.conversation_id || '?') + ')');
    }
    return respond(200, { received: true, thread: threadKey || null, signature: sigState });
  }
  if (type === 'call_initiation_failure' || type === 'call-initiation-failure') {
    const threadKey = pickThreadKey(data);
    const reason = String((data && (data.error || data.reason || data.message)) || 'Sam could not connect');
    if (threadKey) {
      try {
        const thread = await store.loadThread(threadKey, event);
        await store.appendThreadMessage(threadKey, {
          kind: 'note',
          via: 'sam',
          body: 'Sam could not connect this call (' + reason + '). Troy — please call the seller back.',
          phone: (thread && thread.phone) || '',
          name: (thread && thread.name) || '',
          market: (thread && thread.market) || 'carolina',
        }, event);
      } catch (e) {
        console.error('[cc-sam-webhook] failure-note append failed:', (e && e.message) || e);
      }
    }
    console.error('[cc-sam-webhook] call_initiation_failure: ' + reason);
    return respond(200, { received: true, thread: threadKey || null, signature: sigState });
  }
  return respond(200, { received: true, ignored: type || 'unknown', signature: sigState });
};

// Test hooks (not part of the deployed surface).
exports._test = {
  verifySignature,
  pickThreadKey,
  buildNote,
  detectVoiceOptOut,
  sealVoiceOptOut,
  setPushLib(p) {
    deps.pushLib = p || null;
  },
  setCallApi(a) {
    deps.callApi = a || null;
  },
  reset() {
    deps.pushLib = null;
    deps.callApi = null;
  },
};
