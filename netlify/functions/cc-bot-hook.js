// netlify/functions/cc-bot-hook.js
// Phase 5 of the standalone Command Center build: the bot adapter.
//
// Invoked whenever an inbound SMS lands in the 'cc-conversations' store.
// telnyx-webhook.js calls processInbound() directly (module call — the
// same pattern cc-workflow-tick.js uses for cc-workflow-engine.js; no
// network hop, no secret needed inside the same deploy). This file also
// exposes an HTTP handler so the hook can be triggered/replayed
// externally; the handler is protected by the SAME shared-secret scheme
// as cc-workflow-tick.js (header `x-cc-tick-secret` vs CC_TICK_SECRET,
// FAIL CLOSED when the env var is unset).
//
// What it does, in order:
//   1. Load the thread (cc-conversations) + enrollment (cc-enrollments).
//   2. OPT-OUT SEAL, in the adapter itself (mirrors the HL platform):
//      if the latest inbound is exactly an opt-out keyword (STOP / OUT /
//      END / QUIT / UNSUBSCRIBE / CANCEL, case/punctuation-insensitive),
//      the enrollment is sealed immediately — `dnc` tag added, dnd=true —
//      with NO bot call and NO reply. 24/7, before anything else.
//      One exception (Dec 12, 2026, Troy): a DECEASED report gets
//      exactly ONE condolence text first, then the seal.
//   3. Already-sealed contacts (dnc tag / dnd) never reach the bot.
//   4. Assemble the bot input in the shape the custom-bot handler works
//      with (contact + HL-shaped customFields {id, value} for pricing,
//      tags, full thread history, the triggering inbound) and hand it to
//      the bot through a configurable transport:
//        CC_BOT_LOCAL=1 + runner configured -> the REAL vendored bot
//                                    brain runs in-process against the
//                                    standalone stores (cc-bot-runner
//                                    -> cc-client). Wins over the URL
//                                    transport; sends/tags/seals happen
//                                    inside the bot via cc-client.
//        CC_BOT_WEBHOOK_URL set   -> POST the payload there; apply the
//                                    returned actions (contract below).
//        neither                  -> LOG-ONLY mode: the decision
//                                    'bot-skipped: no transport configured'
//                                    is recorded on the thread and NOTHING
//                                    is sent. We never invent a reply.
//
// Bot response contract (JSON):
//   { "actions": [
//       { "type": "reply",  "body": "text to send" },
//       { "type": "addTags", "tags": ["tag one", "tag two"] },
//       { "type": "seal" },                      // dnc tag + DND
//       { "type": "silence" }                    // explicit no-op
//   ]}
// Shorthand also accepted: { "reply": "...", "tags": [...], "seal": true }.
// A transport error or unparseable response is logged on the thread as a
// bot-error and produces SILENCE — same doctrine as the bot itself
// (generation failure => no fallback text, ever).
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

// Deep fix (Nov 30, 2026): shared bot-failure alerting — the hook
// flags 'bot-no-transport' on the bell when it has no transport at
// all (log-only mode). Never throws; flagging is best-effort.
const alerts = require('./cc-bot-alerts');
const BOT_FIX_VERSION = alerts.BOT_FIX_VERSION;

// cc-dnd owns the per-channel DND shapes a seal must write
// (dndChannels). Guarded: a seal must still land its legacy markers
// even if that module cannot load.
let dndMod = null;
try {
  dndMod = require('./cc-dnd');
} catch (e) {
  dndMod = null;
}

// cc-hl-sync-queue owns the out-of-band HighLevel mirror: an auto
// seal enqueues here (the hot path cannot afford synchronous HL
// calls) and the 1/min sweep drains it. Guarded the same way — a
// missing module must never break the local seal.
let hlSyncQueue = null;
try {
  hlSyncQueue = require('./cc-hl-sync-queue');
} catch (e) {
  hlSyncQueue = null;
}

// Bot-brain guards for the send-time seal re-check in sendReply
// (Dec 14, 2026 — Stephanie Crockett have-offer race; mirrors
// cc-client.js). Guarded: a missing module leaves the duplicate
// guard standing, never breaks the send path load.
let botGuards = null;
try {
  botGuards = require('../../bot/src/guards');
} catch (e) {
  botGuards = null;
}

const CONV_STORE = 'cc-conversations';
const ENROLL_STORE = 'cc-enrollments';
const MAX_MESSAGES_PER_THREAD = 500;
const MAX_BOT_LOG = 50;

// HL custom-field IDs for the pricing trio (production HL shape:
// customFields = {id, value} ONLY — see the zero-mistake release rule).
const PRICING_FIELD_IDS = {
  arv: 'cOE6XmJNOdVKsDNpiGqR',
  mao: 'B8Mfg1TQfjjo4Dl214A2',
  lao: 'JUPzLFhe7VG0PCJqL0n8',
};

// Carrier/HL platform opt-out keywords. A reply whose ENTIRE body is one
// of these (after trim + case/punctuation normalization) is an opt-out.
const OPT_OUT_KEYWORDS = ['STOP', 'OUT', 'END', 'QUIT', 'UNSUBSCRIBE', 'CANCEL'];
function optOutKeyword(body) {
  const raw = String(body == null ? '' : body).trim().toLowerCase();
  const t = raw.toUpperCase().replace(/[^A-Z]/g, '');
  if (OPT_OUT_KEYWORDS.includes(t)) return t;
  // Dec 12, 2026 — NANCY GAGLIANO "I got your Nancy hanging !\n🛑"
  // never sealed: word patterns can't see a stop-sign emoji. Stop /
  // no-entry / prohibited emoji anywhere seals at the adapter too.
  if (/🛑|⛔|🚫/u.test(raw)) return 'STOP-SIGN';
  // Dec 19, 2026 — SIETE SANDERS (Birmingham) "Dude stop" never
  // sealed: bare STOP only matched as the whole body. Imperative
  // embedded stop seals at the adapter too ("dude stop", "please
  // just stop", "stop it", "I said stop"). Benign "stop by",
  // "don't stop", "bus stop", "where do we stop" stay live.
  // Mirrors guards.isEmbeddedStopOptOut.
  if (/\bstop\s+(it|now|already|please|dude|man|bro)\s*[.!]*$/.test(raw)
    || /\b(please|just|seriously|really)\s+(just\s+)?stop\s*[.!]*$/.test(raw)
    || /\b(i said|i told you( to)?|you need to|need to|have to|gotta|must)\s+(just\s+)?stop\s*[.!]*$/.test(raw)) return 'STOP-EMBEDDED';
  {
    const words = raw.replace(/[^a-z' ]/g, ' ').split(/\s+/).filter(Boolean).map((w) => w.replace(/'/g, ''));
    const denyPrev = new Set(['dont','wont','cant','couldnt','shouldnt','wouldnt','never','not','a','the','one','bus','full','next','last','first','pit','non','truck','rest','whistle','to']);
    const denyFirst = new Set(['when','where','what','why','how','do','does','did','can','could','will','would','should','is','are','if']);
    if (words.length >= 2 && words.length <= 4 && words[words.length - 1] === 'stop'
      && !denyFirst.has(words[0]) && !denyPrev.has(words[words.length - 2])) return 'STOP-EMBEDDED';
  }
  // Dec 12, 2026 — HARRIETT LUCAS "Lose my number OUT" never sealed:
  // the keyword was not the entire body and no phrase pattern existed.
  // Lose/delete/remove/erase/drop my|this number|info seals at the
  // adapter, with or without trailing OUT/STOP. "Don't lose my
  // number" / "save my number" stay live.
  if (/\b(lose|delete|remove|erase|drop)\s+(my|this)\s+(number|info|information)\b/.test(raw)) {
    const negated = /\b(don'?t|do not|never|not)\b[^.]{0,24}\b(lose|delete|remove|erase|drop)\s+(my|this)\s+(number|info|information)\b/.test(raw);
    if (!negated || /\b(out|stop|unsubscribe)\s*[.!]*$/.test(raw)) return 'LOSE-NUMBER';
  }
  // Dec 12, 2026 — MATTHEW LOCCI (Carolina) "Wrong #" never sealed:
  // guards required "number" spelled out. CLEAR wrong-person forms
  // seal at the adapter (wrong person/guy, not my #/num/number).
  // Bare "wrong number/#" stays with the handler, whose live-
  // negotiation check flags Troy instead of sealing a frustrated
  // seller (Charday Cooke rule). Benign "wrong price" / "that's
  // wrong" / "wrong house?" never match — object list is narrow.
  if (/\bwrong (person|guy)\b/.test(raw)
    || /\byou (?:have|got|'ve got) the wrong (person|guy)\b/.test(raw)
    || /\bnot my (number|num)\b/.test(raw)
    || /\bnot my\s*#/.test(raw)
    || /\b(isn'?t|ain'?t) my\s*(?:#|num\b|number\b)/.test(raw)
    || /\bthis is not my\s*(?:#|num\b|number\b)/.test(raw)) return 'WRONG-NUMBER';
  // Dec 12, 2026 — JOYCE GRIMES (Indianapolis): "Never heard of you
  // or the address" drew a re-pitch, then "Im not joyce" drew a
  // queued sorry and NO seal — identity patterns required a
  // capitalized name. Identity denial seals here too, case-
  // insensitive, stopword-guarded ("I'm not sure/home/busy",
  // -ing verbs, "not now" stay live). Mirrors guards.isIdentityDenial.
  {
    const STOP = new Set(['sure','interested','listed','married','divorced','retired','employed','ready','available','home','there','here','able','happy','aware','familiar','certain','convinced','opposed','in','a','an','the','that','this','it','my','your','now','yet','today','tomorrow','really','very','so','too','just','even','still','anymore','longer','for','at','on','with','about','against','comfortable','willing','gonna','supposed','allowed','busy','free','around','local','nearby','far','close','mad','angry','upset','worried','concerned','bothered','offended','impressed','satisfied','pleased','glad','sorry','afraid','scared','nervous','correct','right','true','fair','good','bad','ok','okay','fine','enough','one','all','any','much','many']);
    const nameSlot = (w) => !!w && w.length >= 2 && !STOP.has(w) && !/ing$/.test(w);
    let m;
    if (/\bnever heard of (you|that|the|this|him|her|them)\b/.test(raw)
      || /\b(i )?(don'?t|do not) know you\b/.test(raw)
      || /\bnot me\b/.test(raw)
      || /\bnot (the one|who you'?re looking for|the person you)\b/.test(raw)
      || /\b(doesn'?t|don'?t|do not) live here\b/.test(raw)
      || /\bno longer (live|lives|living) here\b/.test(raw)
      || ((m = raw.match(/\b(?:i'?m|i am|im) not ([a-z]+)\b/)) && nameSlot(m[1]))
      || ((m = raw.match(/\bthis is not ([a-z]+)\b/)) && nameSlot(m[1]))
      || ((m = raw.match(/\b(?:my )?name(?:'s| is)? not ([a-z]+)\b/)) && nameSlot(m[1]))
      || ((m = raw.match(/^\s*(?:no|nope|nah)[,.]?\s+not ([a-z]+)\b/)) && nameSlot(m[1]))
      || ((m = raw.match(/^\s*not ([a-z]+)\s*[.!]*$/)) && nameSlot(m[1]))) return 'WRONG-NUMBER';
  }
  // Dec 12, 2026 — JANE HAPPEL (Indianapolis): son Kevin texted "my
  // mother has passed so there is need to stop by" and the bot replied
  // asking for house pictures. Deceased reports seal at the adapter
  // before any generation: person-subject passed/passed on/died,
  // deceased, passed away, generic has passed (on). Benign stays
  // live: passed inspection, time has passed, passed by the house,
  // passed on the offer, died laughing. Mirrors guards.isDeceased.
  const cleaned = raw
    .replace(/\bpassed (the )?(inspection|test|exam)\b/g, ' ')
    .replace(/\bpassed by\b/g, ' ')
    .replace(/\bpassed on (the|that|this|your) (house|deal|offer|property|place|home)\b/g, ' ');
  const PERSON = '(mom|dad|mother|father|husband|wife|brother|sister|son|daughter|grandmother|grandfather|grandma|grandpa|aunt|uncle|owner|parent|parents|spouse)';
  const strong = [
    /\bdeceased\b/,
    /\bpass(ed)? away\b/,
    new RegExp('\\b(my|the|our|his|her|their) ' + PERSON + ' (has |have |had )?(passed( away| on)?|died|is dead|is deceased)\\b'),
    new RegExp('\\b' + PERSON + ' (has |have |had )?(passed( away| on)?|died)\\b'),
    /\b(he'?s|she'?s|they'?re|he is|she is) dead\b/,
    /\b(he|she|they) (died|has died|have died|has passed( away| on)?|have passed( away| on)?|passed)\b/,
    /\bno longer with us\b/,
  ];
  if (!/\bdied laughing\b/.test(raw) && strong.some((re) => re.test(cleaned))) return 'DECEASED';
  if (!/\b(time|deadline|date|inspection|test|exam|moment|opportunity|chance|law|bill|year|month|week|day)\b[^.]{0,24}\b(has|have|had) passed\b/.test(raw)
    && /\b(has|have|had) passed( on)?\b/.test(cleaned)) return 'DECEASED';
  return null;
}

// Dec 12, 2026 (Troy, 12:19 PM ET): a deceased report gets ONE human
// condolence, then the seal forever. Exact approved text; mirrors
// guards.CONDOLENCE_TEXT (handler.js covers the direct/HL path — this
// adapter seals DECEASED before the bot brain runs, so it owns the
// live send). No sales language, no house mention, no second message.
const CONDOLENCE_TEXT = "I'm so sorry for your loss. I'll make sure we don't reach out again. Take care.";
// Exactly-once: a prior condolence outbound on the thread, or a prior
// condolence claim/decision in botLog (written BEFORE the send below,
// so a concurrent evaluation stands down), means never send again.
function condolenceAlreadyHandled(thread) {
  const msgs = (thread && thread.messages) || [];
  if (msgs.some((m) => m && m.dir === 'out' && String(m.body || '').trim() === CONDOLENCE_TEXT)) return true;
  const log = (thread && thread.botLog) || [];
  return log.some((e) => e && (e.type === 'condolence' || /condolence/.test(String(e.decision || ''))));
}

// ---- injectable dependencies (tests) ----
const deps = { convStoreFactory: null, enrollStoreFactory: null, fetch: null, sendSms: null };
function fetchImpl() {
  return deps.fetch || globalThis.fetch;
}
function sendSmsImpl() {
  return deps.sendSms || lib.sendSms;
}

function makeStore(name, factory, event) {
  if (factory) return factory();
  if (!blobs) throw new Error('The @netlify/blobs module is not installed.');
  try {
    if (typeof blobs.connectLambda === 'function' && event) blobs.connectLambda(event);
  } catch (e) { /* best-effort */ }
  return blobs.getStore(name);
}
function convStore(event) {
  return makeStore(CONV_STORE, deps.convStoreFactory, event);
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

// Small delay for retry loops (stale-read re-reads, seal retries).
// Bounded sleeps only — never on the hot path without a cap.
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function loadThread(s, key) {
  const t = await readJson(s, key);
  if (t && Array.isArray(t.messages)) return t;
  return { phone: '+' + key, key, name: '', market: '', unread: 0, updatedAt: 0, messages: [] };
}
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
// Bot replies (sendReply: via 'bot', no kind) never count.
// Same helper shape as cc-conversations-api.js — duplicated,
// not imported, like previewText. 0 when none.
function lastManualAtOf(messages) {
  let at = 0;
  for (const m of messages || []) {
    if (m && m.dir === 'out' && m.kind === 'manual' && typeof m.at === 'number' && m.at > at) at = m.at;
  }
  return at;
}
async function saveThread(s, thread, opts) {
  // Merge-atomic (§3): re-read immediately before writing and union
  // messages by id + botLog entries, so a concurrent writer's messages
  // (e.g. the webhook appending an inbound while the bot appends its
  // reply) are never wiped by this write. In-memory entries win on an
  // id conflict; dnd is OR (a seal is never unwritten here); unread
  // takes the max (never lose an unread bump).
  // opts.dropIds (Dec 5, 2026 — David re-diagnosis): ids to delete
  // from the merged set before writing — a suppressed send's queued
  // record must actually leave the store, not just the in-memory
  // copy (the merge would otherwise resurrect it from the fresh
  // read). Same shape as CcClient._saveThread's dropIds.
  let fresh = await readJson(s, thread.key);
  // REFUSE TO SHRINK (Dec 13, 2026 — buyer inbound wipe): a lagging
  // Blobs read returns null for a thread written seconds earlier.
  // Saving an in-memory copy with ZERO messages (botLog/updatedAt
  // only) over that unread record wipes the stored messages. Retry
  // the read; if it still misses, abort the save — the stored
  // thread stands, this trail is the only casualty.
  if (!fresh && (!Array.isArray(thread.messages) || thread.messages.length === 0)
      && ((Array.isArray(thread.botLog) && thread.botLog.length) || thread.updatedAt)) {
    for (let i = 0; i < 3 && !fresh; i++) { await sleep(150); fresh = await readJson(s, thread.key); }
    if (!fresh) {
      console.error('[cc-bot-hook] saveThread aborted for ' + thread.key + ': empty in-memory thread, stored record unreadable (lag) — refusing to shrink');
      return { aborted: true, reason: 'refuse-to-shrink' };
    }
  }
  if (fresh && Array.isArray(fresh.messages)) {
    const byId = new Map();
    for (const m of fresh.messages) if (m && m.id) byId.set(m.id, m);
    for (const m of thread.messages) if (m && m.id) byId.set(m.id, m);
    const tripleOf = (m) => (m.dir || '') + '|' + (m.at || '') + '|' + String(m.body || '');
    // Dec 1, 2026 (status truth — pending-ghost fix, mirrored from
    // cc-conversations-api.js): sendReply stores the reply first
    // under a 'pending-*' id, then renames it to the real Telnyx id
    // after the send lands. The id-based union above keeps BOTH — a
    // stale 'queued' ghost bubble beside the real sent reply,
    // forever. A stored 'pending-*' entry whose (dir|at|body|to)
    // matches an in-memory message carrying a real id IS that reply
    // before its rename: drop the ghost. The four-field match (same
    // send instant + same body + same recipient) is what makes this
    // safe — a genuinely different pending message never shares
    // all four. A failed send keeps its pending id (no rename), so
    // its record is never dropped by this. This also heals ghosts
    // already stored: the next save of the thread drops them.
    const realKeys = new Set();
    for (const m of thread.messages) {
      if (m && m.id && !String(m.id).startsWith('pending-')) realKeys.add(tripleOf(m) + '|' + String(m.to || ''));
    }
    for (const [id, m] of [...byId.entries()]) {
      if (String(id).startsWith('pending-') && realKeys.has(tripleOf(m) + '|' + String(m.to || ''))) byId.delete(id);
    }
    // Dec 5, 2026 (Janel double-text fix): the same ghost shape from
    // CcClient.sendSms — a 'cc-<uuid>' queued record whose send
    // already landed under its Telnyx id. The renamed record keeps
    // the local id in `localId`, so any stored cc- entry named by
    // another message's localId IS that message before its rename:
    // drop the ghost. A cc- entry with NO localId link is ambiguous
    // (send in flight, or crashed before the rename) and is never
    // dropped here — only a provable link heals. This also heals
    // ghosts already stored: the next save of the thread drops them.
    const localIds = new Set();
    for (const m of byId.values()) {
      if (m && m.localId) localIds.add(String(m.localId));
    }
    for (const id of [...byId.keys()]) {
      if (String(id).startsWith('cc-') && localIds.has(String(id))) byId.delete(id);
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
    if (Array.isArray(fresh.botLog)) {
      if (!Array.isArray(thread.botLog)) thread.botLog = [];
      const seenLog = new Set(thread.botLog.map((e) => (e.at || '') + '|' + (e.type || '') + '|' + String(e.decision || '')));
      for (const e of fresh.botLog) {
        const k = (e.at || '') + '|' + (e.type || '') + '|' + String(e.decision || '');
        if (!seenLog.has(k)) {
          thread.botLog.push(e);
          seenLog.add(k);
        }
      }
      thread.botLog.sort((a, b) => (a.at || 0) - (b.at || 0));
    }
    if (fresh.dnd === true) thread.dnd = true;
    thread.unread = Math.max(fresh.unread || 0, thread.unread || 0);
    thread.updatedAt = Math.max(fresh.updatedAt || 0, thread.updatedAt || 0);
    if (!thread.phone && fresh.phone) thread.phone = fresh.phone;
    if (!thread.market && fresh.market) thread.market = fresh.market;
    if (!thread.name && fresh.name) thread.name = fresh.name;
    if (!thread.ourNumber && fresh.ourNumber) thread.ourNumber = fresh.ourNumber;
  }
  // Dec 5, 2026 (David re-diagnosis): dropIds deletes named records
  // from the MERGED set — after the union, so a suppressed send's
  // queued record is gone from the store too, not just the caller's
  // in-memory copy.
  if (opts && Array.isArray(opts.dropIds) && opts.dropIds.length) {
    const drop = new Set(opts.dropIds.map((x) => String(x)));
    thread.messages = thread.messages.filter((m) => !(m && m.id && drop.has(String(m.id))));
  }
  if (thread.messages.length > MAX_MESSAGES_PER_THREAD) {
    thread.messages = thread.messages.slice(-MAX_MESSAGES_PER_THREAD);
  }
  if (Array.isArray(thread.botLog) && thread.botLog.length > MAX_BOT_LOG) {
    thread.botLog = thread.botLog.slice(-MAX_BOT_LOG);
  }
  await writeJson(s, thread.key, thread);
  const idx = (await readJson(s, 'index')) || { updatedAt: 0, threads: {} };
  // Preview/lastDir come from the last REAL message, never a note —
  // the api saveThread and cc-sam-store already skip notes; this one
  // did not, so a note could become the thread preview. Dec 1, 2026:
  // also skip kind 'dnd-event' — a DND seal must never flip
  // lastStatus and hide the thread from the Failed filter.
  let last = null;
  for (let i = thread.messages.length - 1; i >= 0; i--) {
    const cand = thread.messages[i];
    if (cand && cand.kind !== 'note' && cand.kind !== 'suggestion' && cand.kind !== 'dnd-event') { last = cand; break; }
  }
  idx.threads[thread.key] = {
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
  await writeJson(s, 'index', idx);
}
function logBotEvent(thread, entry) {
  if (!Array.isArray(thread.botLog)) thread.botLog = [];
  thread.botLog.push(Object.assign({ at: Date.now() }, entry));
  thread.lastBotDecision = entry.decision || entry.type || '';
}

// Evaluating claim (Dec 5, 2026 — David double-reply fix): the bot
// evaluation path had NO atomic claim — dedupe was purely read-based
// (check-then-act), so a second concurrent evaluation landing while
// the first run was still generating (LLM takes seconds; the first
// run writes its decision only at the END) passed the step-0.5
// check and generated a second, different reply. Live Dec 5: David
// Seng got two different replies from two concurrent evaluations;
// Telnyx made exactly ONE attempt and did NOT redeliver, the sweep
// did not exist yet — the trigger of the second evaluation is still
// unidentified (see telnyx-webhook.js header). The claim does not
// depend on the trigger: it is a botLog entry written BEFORE
// generation starts; clause (d) of decisionClause treats a FRESH
// claim as "already being evaluated" for every consumer (webhook
// applyEvent, hook step 0.5, sweep drain). TTL bounds the damage
// from a crashed run: 90s covers the webhook's 22s hook budget +
// the sweep's 20s per-run budget + replica lag, after which a retry
// may proceed and write a fresh claim. Best-effort: a claim that
// cannot be written must never fail the evaluation — the pre-fix
// read-based dedupe is the fallback, and the webhook's in-flight
// guard still covers a Telnyx redelivery inside 30s.
const BOT_EVALUATING_TTL_MS = 90 * 1000;
async function writeEvaluatingClaim(cs, thread, inbound) {
  try {
    logBotEvent(thread, {
      type: 'bot-evaluating',
      decision: 'bot-evaluating: ' + String(inbound.id || ''),
      inbound: String(inbound.body || ''),
      messageId: inbound.id || null,
    });
    thread.updatedAt = Date.now();
    await saveThread(cs, thread);
  } catch (e) {
    console.error('[cc-bot-hook] could not write evaluating claim for ' + (thread.key || '?') + ':', String((e && e.message) || e));
  }
}

// hasBotDecisionFor (FIX D, Nov 27 2026; error-exclusion Nov 30 2026):
// did the bot already evaluate this inbound? True when ANY of these hold:
//   (a) a botLog entry carries this message's id (every entry the hook
//       writes now carries messageId — FIX A/B/C);
//   (b) a PRE-FIX botLog entry matches by body + recency (entries land
//       within seconds of processing, so a 5-minute window is generous;
//       two different texts with the same body inside the window are
//       the known false-positive — it fails toward a skipped
//       re-evaluation, never toward a double reply);
//   (c) a bot outbound is THIS inbound's reply — either linked
//       exactly (replyTo === msg.id) or the FIRST bot outbound after
//       the inbound, sent within 30s of it. The 30s window is the
//       webhook's 22s hook budget + clock skew: a genuine reply
//       lands within ~25s of the inbound (pre-fix replies too — the
//       webhook has awaited the hook since Nov 26). An outbound 60s+
//       later is a reply to something else, or a stale/future-dated
//       record, and must never swallow this inbound.
//       Deep fix (Nov 30, 2026): the old clause (c) — ANY bot
//       outbound stamped at/after the inbound, at ANY age — silently
//       killed inbounds whenever a stale, future-dated, or
//       mis-ordered bot outbound sat on the thread (the R8 shape: a
//       bot outbound stamped 60s AFTER the inbound, answering
//       nothing, made the hook return 'already-evaluated' with no
//       botLog, no reply, no retry — the exact Nov 30 silence). The
//       window + replyTo link make dedupe exact instead of heuristic,
//       while still deduping a Telnyx redelivery of a pre-fix reply
//       (D3: outbound 5s after the inbound, no botLog — still counts).
//       Every bot outbound carries replyTo from here on (stamped by
//       sendReply and by the local branch after a runner reply);
//       legacy outbounds carry no replyTo and are judged by the
//       30s window only. The only other legacy fallback is (b).
//   (d) an EVALUATING CLAIM (Dec 5, 2026 — David double-reply fix):
//       a fresh 'bot-evaluating' botLog entry for this message id —
//       a first run is still generating. The claim is TTL'd
//       (BOT_EVALUATING_TTL_MS); a stale claim is not a decision
//       and never blocks a retry.
// Nov 30 hole closed: an entry only counts when it is a DECISION
// (replied / sealed / stayed silent on a guard / skipped as sealed /
// log-only). Error trails are NOT decisions — 'bot-error', 'bot-missed',
// 'opt-out-seal-failed', and any 'bot-local: error' outcome mean the
// message was never evaluated, so a retry must still run. The old
// version treated ANY entry with the message id as evaluated, so a
// bot error permanently blocked the FIX D redelivery retry — the
// exact shape of the Sean Pumphrey miss (Nov 29). This function is
// the single source of truth: the webhook and the sweep retry both
// use this export, and processInbound itself checks it below (step
// 0.5) so a re-run can never double-evaluate.
function isBotDecisionEntry(e) {
  if (!e || typeof e !== 'object') return false;
  if (e.type === 'bot-error' || e.type === 'bot-missed' || e.type === 'opt-out-seal-failed') return false;
  const d = String(e.decision || '');
  if (/error|failed/i.test(d)) return false;
  // After-hours is a DEFERRAL, not a decision (Dec 23, 2026 — Yusuf
  // Abdullah 9:57 PM / Jasper Kiel 11:05 PM never answered): the 8 AM
  // rescue enqueued them, then this entry made hasBotDecisionFor true,
  // so the retry drain dropped the queue entry and processInbound
  // returned 'already-evaluated' — the rescue could never fire. The
  // bot never evaluated the message; it only noted the clock.
  if (/after-hours/i.test(d)) return false;
  return e.type === 'bot-local' || e.type === 'bot-actions' || e.type === 'bot-skipped' || e.type === 'opt-out-seal';
}
// isBotErrorEntry (Dec 5, 2026): the mirror of isBotDecisionEntry —
// an entry proving its run is OVER with an error, so a fresh claim
// for the same message is DEAD and a retry may proceed immediately
// instead of waiting out the 90s TTL. The one exception: a
// 'bot-missed' trail whose decision says the hook TIMED OUT —
// withTimeout only stops waiting (telnyx-webhook.js:104-117); the
// run keeps going in the background and may still reply, so the
// claim stays live until it goes stale. Every other error entry is
// a run that provably ended: the runner threw (bot-error), the hook
// itself found no inbound or failed outright (bot-missed — the
// hook-failed path), the send failed or there was no transport
// (bot-local: send-failed / no-transport), or the opt-out seal
// failed. Without this, the claim would block the sweep's rescue of
// an errored inbound (B5/D5) and would make a send failure look
// decided (B10b/B10c) — the claim must never outlive its run.
function isBotErrorEntry(e) {
  if (!e || typeof e !== 'object') return false;
  const d = String(e.decision || '');
  if (e.type === 'bot-error' || e.type === 'opt-out-seal-failed') return true;
  if (e.type === 'bot-missed') return !/timed out/i.test(d);
  if (e.type === 'bot-local') return /failed|no-transport|error/i.test(d);
  return /error|failed/i.test(d);
}
// decisionClause(thread, msg) -> 'a' | 'b' | 'c' | null: WHICH clause
// says the bot already decided this inbound. hasBotDecisionFor is
// !!decisionClause. The clause is recorded on the 'already-evaluated'
// botLog entry (step 0.5) so a dedupe skip is visible on the thread,
// never a mystery.
function decisionClause(thread, msg) {
  if (!thread || !msg || !msg.id) return null;
  const log = Array.isArray(thread.botLog) ? thread.botLog : [];
  if (log.some((e) => e && e.messageId && String(e.messageId) === String(msg.id) && isBotDecisionEntry(e))) return 'a';
  const body = String(msg.body || '');
  const at = msg.at || 0;
  if (body && log.some((e) => e && !e.messageId && String(e.inbound || '') === body && Math.abs((e.at || 0) - at) <= 5 * 60 * 1000 && isBotDecisionEntry(e))) return 'b';
  // (d) Evaluating claim (Dec 5, 2026): a fresh 'bot-evaluating'
  // entry for this message id means a first run is still generating
  // A claim older than BOT_EVALUATING_TTL_MS is stale — its run died
  // or timed out — so a retry may proceed and write a fresh claim. A
  // claim is NOT a decision (isBotDecisionEntry excludes it): it
  // only ever blocks while fresh, never permanently. And a claim is
  // DEAD the moment its own run writes an error trail for the same
  // message (isBotErrorEntry, at >= the claim's at): the run is
  // provably over, so the sweep scan rescues the inbound on the
  // next tick and a retry-queue entry is not dropped as already-
  // decided. A 'bot-missed: bot hook timed out' trail does NOT kill
  // the claim — that run may still be alive in the background.
  const claims = log.filter((e) => e && e.type === 'bot-evaluating' && e.messageId && String(e.messageId) === String(msg.id));
  const claim = claims.length ? claims[claims.length - 1] : null;
  if (claim && (Date.now() - (claim.at || 0)) < BOT_EVALUATING_TTL_MS) {
    const dead = log.some((e) => e && e.messageId && String(e.messageId) === String(msg.id) && (e.at || 0) >= (claim.at || 0) && isBotErrorEntry(e));
    if (!dead) return 'd';
  }
  if (Array.isArray(thread.messages)) {
    // Exact link (post-fix replies always carry it). A FAILED send
    // is NOT a reply — it stays retryable (B10): the replyTo link
    // on a failed record must never decide the inbound, or a
    // failed send could never be retried. Only an explicit
    // 'failed' is skipped; a record with no status still counts
    // (pre-existing behavior for status-less records).
    if (thread.messages.some((m) => m && m.dir === 'out' && m.via === 'bot' && m.status !== 'failed' && m.replyTo && String(m.replyTo) === String(msg.id))) return 'c';
    // Legacy fallback: the FIRST bot outbound after the inbound, if it
    // landed within the 30s reply window. Later outbounds are replies
    // to something else (or stale records) and never count. Failed
    // sends are skipped here too (B10 — a failed send stays retryable).
    const after = thread.messages
      .filter((m) => m && m.dir === 'out' && m.via === 'bot' && m.status !== 'failed' && (m.at || 0) >= at)
      .sort((a, b) => (a.at || 0) - (b.at || 0));
    if (after.length && (after[0].at || 0) - at <= 30 * 1000) return 'c';
  }
  return null;
}
function hasBotDecisionFor(thread, msg) {
  return decisionClause(thread, msg) !== null;
}

// ---- enrollment helpers ----
function lowerTags(tags) {
  return (Array.isArray(tags) ? tags : []).map((t) => String(t).trim().toLowerCase());
}
function isSealed(rec) {
  if (!rec) return false;
  return rec.dnd === true || lowerTags(rec.tags).includes('dnc');
}
// Preserve any NEWER seal / send-audit markers from a freshly
// re-read record onto the copy about to be written — the same rule as
// cc-workflow-engine.preserveNewerMarkers (duplicated, not imported:
// the engine pulls in the Telnyx/send deps this adapter must not).
// A stale whole-record write must never wipe a seal that landed after
// this copy was loaded (§3).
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
  if (fresh.sentAt != null && rec.sentAt == null) rec.sentAt = fresh.sentAt;
  if (fresh.messageId != null && !rec.messageId) rec.messageId = fresh.messageId;
  return rec;
}
// Seal = `dnc` tag + dnd flag on the enrollment record (+ a dnd flag on
// the thread so the Conversations UI can show it). Written directly to
// the record key: the enrollments index only carries {market, stage},
// which a seal does not change.
async function sealEnrollment(es, key, thread, reason, opts) {
  let rec = await readJson(es, key);
  if (!rec) {
    rec = {
      key,
      phone: thread.phone || '+' + key,
      name: thread.name || '',
      market: thread.market || '',
      tags: [],
      stage: 'sealed',
      enrolledAt: null,
    };
  }
  // Merge-atomic (§3): re-read immediately before writing and preserve
  // any newer seal markers — a seal must never be wiped by a stale
  // whole-record write landing after it.
  try {
    const fresh = await readJson(es, key);
    if (fresh) preserveNewerMarkers(rec, fresh);
  } catch (e) { /* best-effort: the write below still happens */ }
  // Per-channel DND (§3): a seal is all-three-channels, in the exact
  // shapes cc-dnd.applyChannels writes — dndChannels {sms, email,
  // call} all true, dnd=true, 'dnc' tag, sealedAt/sealReason stamps.
  // The legacy markers below stay as the fallback when cc-dnd cannot
  // load. NOTE — HighLevel sync is NOT done here yet (remaining work):
  // cc-dnd.syncHlDnd exists and fits the manual path, but the hot
  // inbound path cannot afford its synchronous HL calls inside the
  // 22s bot-hook budget; see fixes-report.md.
  if (dndMod && typeof dndMod.applyChannels === 'function') {
    dndMod.applyChannels(rec, { sms: true, email: true, call: true }, Date.now());
  } else {
    const tags = Array.isArray(rec.tags) ? rec.tags.map((t) => String(t)) : [];
    if (!lowerTags(tags).includes('dnc')) tags.push('dnc');
    rec.tags = tags;
    rec.dnd = true;
  }
  rec.sealedAt = Date.now();
  rec.sealReason = reason;
  await writeJson(es, key, rec);
  thread.dnd = true;
  // HighLevel mirror (queued, Nov 27 2026): the auto seal must also
  // land in HL, but the hot inbound path cannot afford synchronous
  // HL calls inside the 22s bot-hook budget. Enqueue a best-effort
  // sync job; the 1/min sweep drains it. The enqueue NEVER throws
  // into the seal path — the local seal stands even if the queue
  // write fails. opts.event is the Lambda event (Blobs context);
  // without it there is no store to enqueue into, so the call is
  // skipped and the seal stays local-only (same as before).
  try {
    if (
      hlSyncQueue &&
      typeof hlSyncQueue.enqueueSeal === 'function' &&
      opts &&
      opts.event
    ) {
      await hlSyncQueue.enqueueSeal(opts.event, {
        key,
        phone: rec.phone || thread.phone || ('+' + key),
        channels: { sms: true, email: true, call: true },
        reason,
      });
    }
  } catch (e) {
    console.error('[cc-bot-hook] HL sync enqueue failed for ' + key + ' (local seal stands):', String((e && e.message) || e));
  }
  return rec;
}

// sealWithRetry (FIX B, Nov 27 2026 — Jason 'Out' / Michelle 'OUT'
// silent seals): sealEnrollment does unguarded Blobs writes, and the
// opt-out branch used to log only AFTER the seal — so a throw left
// no seal AND no botLog, and the silence was invisible. Retry the
// seal (default 3 attempts, ~250ms apart) and report the outcome;
// the caller logs the failure as a botLog entry instead of swallowing
// it. Returns {ok, rec} on success, {ok:false, error} when every
// attempt threw.
async function sealWithRetry(es, key, thread, reason, attempts, delayMs, opts) {
  const tries = Math.max(1, attempts || 3);
  const delay = delayMs != null ? delayMs : 250;
  let lastErr = null;
  for (let i = 1; i <= tries; i++) {
    try {
      const rec = await sealEnrollment(es, key, thread, reason, opts);
      return { ok: true, rec };
    } catch (e) {
      lastErr = e;
      console.error('[cc-bot-hook] seal attempt ' + i + '/' + tries + ' failed for ' + key + ' (' + reason + '):', String((e && e.message) || e));
      if (i < tries) await sleep(delay);
    }
  }
  return { ok: false, error: String((lastErr && lastErr.message) || lastErr) };
}
async function addTagsToEnrollment(es, key, newTags) {
  const rec = await readJson(es, key);
  if (!rec) return null;
  const tags = Array.isArray(rec.tags) ? rec.tags.map((t) => String(t)) : [];
  const have = lowerTags(tags);
  for (const t of newTags || []) {
    const tag = String(t || '').trim();
    if (tag && !have.includes(tag.toLowerCase())) {
      tags.push(tag);
      have.push(tag.toLowerCase());
    }
  }
  // Merge-atomic (§3): re-read immediately before writing; preserve
  // any newer seal markers and union the tag lists, so a concurrent
  // seal's 'dnc' (or any concurrent tag) survives this write.
  try {
    const fresh = await readJson(es, key);
    if (fresh) {
      preserveNewerMarkers(rec, fresh);
      for (const t of Array.isArray(fresh.tags) ? fresh.tags : []) {
        if (!lowerTags(tags).includes(String(t).trim().toLowerCase())) tags.push(String(t));
      }
    }
  } catch (e) { /* best-effort */ }
  rec.tags = tags;
  await writeJson(es, key, rec);
  return rec;
}

// ---- bot input assembly ----
// Mirrors what the custom-bot handler consumes in HL today: a contact
// (with HL-shaped customFields), tags, the full conversation history and
// the triggering inbound message. Pricing comes from the enrollment
// record when the pricing writer has stamped it there (rec.pricing =
// {arv, mao, lao} or top-level rec.arv/mao/lao or a raw rec.customFields
// array, passed through untouched).
function assembleBotInput(key, thread, enrollment, inbound) {
  const rec = enrollment || {};
  // r15 stale-trio: the bot only ever sees the trio while approval
  // is verified+fresh+unrevoked. Stored/customField trio from an
  // expired/revoked/SCREEN record is blanked here, never passed on.
  const trioApproved = staleTrio.pricingApprovedOf(rec);
  const trioFieldIds = new Set(Object.values(PRICING_FIELD_IDS));
  const customFields = [];
  if (Array.isArray(rec.customFields)) {
    for (const f of rec.customFields) {
      if (f && f.id && (trioApproved || !trioFieldIds.has(f.id))) customFields.push({ id: f.id, value: f.value });
    }
  }
  const pricingSrc = rec.pricing && typeof rec.pricing === 'object' ? rec.pricing : {};
  const pricing = trioApproved ? {
    arv: pricingSrc.arv != null ? pricingSrc.arv : rec.arv != null ? rec.arv : null,
    mao: pricingSrc.mao != null ? pricingSrc.mao : rec.mao != null ? rec.mao : null,
    lao: pricingSrc.lao != null ? pricingSrc.lao : rec.lao != null ? rec.lao : null,
  } : { arv: null, mao: null, lao: null };
  for (const k of ['arv', 'mao', 'lao']) {
    if (pricing[k] != null && !customFields.some((f) => f.id === PRICING_FIELD_IDS[k])) {
      customFields.push({ id: PRICING_FIELD_IDS[k], value: String(pricing[k]) });
    }
  }
  const tags = Array.isArray(rec.tags) ? rec.tags.map((t) => String(t)) : [];
  return {
    source: 'cc-bot-hook',
    contactId: key, // standalone contact identity = phone key
    phone: thread.phone,
    market: rec.market || thread.market || '',
    contact: {
      id: key,
      phone: thread.phone,
      name: rec.name || thread.name || '',
      firstName: rec.firstName || '',
      address1: rec.address1 || '',
      city: rec.city || '',
      tags,
      dnd: !!rec.dnd,
      customFields,
    },
    pricing,
    tags,
    // Notes and draft suggestions are Troy-facing, not seller turns:
    // they must never reach the model as inbound/outbound history.
    history: (thread.messages || [])
      .filter((m) => m.kind !== 'note' && m.kind !== 'suggestion')
      .map((m) => ({
      id: m.id || null,
      direction: m.dir === 'in' ? 'inbound' : 'outbound',
      body: String(m.body || ''),
      status: m.status || '',
      at: m.at || null,
    })),
    inbound: { body: String(inbound.body || ''), at: inbound.at || null, messageId: inbound.id || null },
  };
}

// Normalize a bot transport response into an action list.
function normalizeActions(resp) {
  if (!resp || typeof resp !== 'object') return [];
  if (Array.isArray(resp.actions)) return resp.actions;
  const out = [];
  if (resp.reply) out.push({ type: 'reply', body: String(resp.reply) });
  const tags = resp.addTags || resp.tags;
  if (Array.isArray(tags) && tags.length) out.push({ type: 'addTags', tags });
  if (resp.seal) out.push({ type: 'seal' });
  if (resp.silence) out.push({ type: 'silence' });
  return out;
}

// Send a bot reply: appended to the thread exactly like the other sends
// (stored 'queued' with the real Telnyx id/from; the webhook advances
// the status; a send failure marks the stored message 'failed').
// FROM-NUMBER: the reply goes out on the number the seller texted (the
// latest inbound's destination) whenever we know it — the conversation
// stays on one number, exactly like HL. The market round-robin pool is
// only the fallback when no inbound destination is on the thread.
async function sendReply(cs, thread, enrollment, body, inboundId) {
  const market = (enrollment && enrollment.market) || thread.market || undefined;
  let replyFrom = '';
  for (let i = thread.messages.length - 1; i >= 0; i--) {
    const m = thread.messages[i];
    if (m && m.dir === 'in' && m.to) {
      try {
        const candidate = lib.toE164(m.to);
        if (candidate && candidate !== thread.phone) replyFrom = candidate;
      } catch (e) { /* unusable destination — fall back to the pool */ }
      break;
    }
  }
  const msg = {
    id: 'pending-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8),
    dir: 'out',
    body: String(body),
    status: 'queued',
    at: Date.now(),
    from: replyFrom,
    to: thread.phone,
    via: 'bot',
    // Deep fix (Nov 30, 2026): link the reply to the inbound it
    // answers. hasBotDecisionFor clause (c) trusts ONLY this link.
    replyTo: inboundId || null,
  };
  thread.messages.push(msg);
  thread.updatedAt = Date.now();
  await saveThread(cs, thread);
  // Per-inbound send-once guard (Dec 5, 2026 — David re-diagnosis,
  // transport branch): a bot reply to this inbound already queued
  // or sent means a second concurrent evaluation got here first —
  // stand down before the Telnyx send, whatever the two texts say.
  // Same shape as CcClient.sendSms (fresh re-read, first-saved
  // wins): the queued record I just saved is mine; any EARLIER bot
  // outbound with the same replyTo is the winner. My record is
  // retracted (dropIds — the merge would otherwise resurrect it).
  if (inboundId) {
    try {
      const fresh = await readJson(cs, thread.key);
      const list = Array.isArray(fresh && fresh.messages) ? fresh.messages : [];
      // First-saved-wins (same tie-break as CcClient.sendSms): I
      // suppress only when a matching record sits EARLIER than mine
      // in the fresh array; if mine is earliest (or missing — the
      // match was saved before my guard read) I stand down / proceed
      // respectively. Without the tie-break two racing sends could
      // both stand down and the seller would get NO reply.
      let myIdx = -1;
      let earliest = null;
      let earliestIdx = -1;
      for (let i = 0; i < list.length; i++) {
        const m = list[i];
        if (!m || m.dir !== 'out' || m.via !== 'bot') continue;
        if (m.id === msg.id) { myIdx = i; continue; }
        if (!m.replyTo || String(m.replyTo) !== String(inboundId)) continue;
        if (m.status !== 'queued' && m.status !== 'sent' && m.status !== 'delivered') continue;
        if (!earliest) { earliest = m; earliestIdx = i; }
      }
      // Send-time seal re-check (Dec 14, 2026 — Stephanie Crockett):
      // any inbound newer than the one this reply answers that
      // classifies as a seal (have-offer, sold, listed, opt-out,
      // hostile, deceased, rejection, $500K ask) suppresses the
      // queued reply — it never outruns the seal, even when the
      // concurrent sealing run has not landed yet.
      if (botGuards) {
        let answeredIdx = -1;
        for (let i = 0; i < list.length; i++) {
          if (list[i] && String(list[i].id) === String(inboundId)) { answeredIdx = i; break; }
        }
        for (let i = 0; i < list.length; i++) {
          const m = list[i];
          if (!m || m.dir !== 'in' || m.kind === 'note' || m.kind === 'suggestion') continue;
          if (answeredIdx !== -1 && i <= answeredIdx) continue;
          if (answeredIdx === -1 && !((m.at || 0) > (msg.at || 0))) continue;
          const history = list.slice(0, i + 1).map((x) => ({
            direction: x && x.dir === 'in' ? 'inbound' : 'outbound',
            body: String((x && x.body) || ''),
          }));
          let category = null;
          try {
            const verdict = botGuards.classifyInbound(m.body, history);
            if (verdict && verdict.verdict === 'silence-dnd') category = verdict.category || 'sealed';
            else if (botGuards.isAbsurdPrice(m.body)) category = 'absurd-price';
          } catch (e) { category = null; }
          if (category) {
            thread.messages = thread.messages.filter((x) => x !== msg);
            thread.updatedAt = Date.now();
            await saveThread(cs, thread, { dropIds: [msg.id] });
            return { ok: false, error: 'sealed:' + category, suppressed: true, messageId: null };
          }
        }
      }
      const prior = earliest && (myIdx === -1 || earliestIdx < myIdx) ? earliest : null;
      if (prior) {
        thread.messages = thread.messages.filter((m) => m !== msg);
        thread.updatedAt = Date.now();
        await saveThread(cs, thread, { dropIds: [msg.id] });
        return { ok: false, error: 'duplicate-reply-inbound', suppressed: true, messageId: prior.id || null };
      }
    } catch (e) {
      // A failed guard read must never block the send — fail toward
      // sending (the CcClient lock is the backstop for the local
      // branch, and this branch only runs when local is down).
      console.error('[cc-bot-hook] sendReply per-inbound guard read failed for ' + (thread.key || '?') + ':', String((e && e.message) || e));
    }
  }
  try {
    const sent = await sendSmsImpl()({ to: thread.phone, body: msg.body, market, from: replyFrom || undefined });
    // A Telnyx accept with no message id leaves a reply the webhook
    // can never advance (no id to match) — a 'queued' that sits
    // forever and blocks re-enrollment through the duplicate-send
    // lock. Fail closed like the engine: record it failed so the
    // thread shows the truth and a retry path can find it.
    if (!sent || !sent.id) {
      msg.status = 'failed';
      msg.failureReason = 'Telnyx accepted the reply but returned no message id';
      await saveThread(cs, thread);
      return { ok: false, error: msg.failureReason };
    }
    msg.id = sent.id || msg.id;
    msg.from = sent.from || replyFrom || '';
    // Dec 1, 2026 (status truth — mirrored from
    // cc-conversations-api.js): Telnyx accepted the reply — it IS
    // sent, not queued. The webhook then advances sent ->
    // delivered/failed. A receipt that landed before this save is
    // applied from the pending receipts stash instead of being
    // dropped (same race as the engine's append / the manual send).
    // A failed send below keeps its pending id, so its record is
    // never dropped by the saveThread ghost-drop.
    msg.status = 'sent';
    try {
      const pending = await lib.takePendingReceipt(cs, msg.id);
      if (pending) lib.applyReceiptStatus(msg, pending);
    } catch (e) { /* fail-soft: the reconcile sweep applies it next tick */ }
    await saveThread(cs, thread);
    return { ok: true, messageId: msg.id };
  } catch (e) {
    msg.status = 'failed';
    msg.failureReason = String((e && e.message) || e);
    await saveThread(cs, thread);
    return { ok: false, error: msg.failureReason };
  }
}

// ---- core: process the latest inbound on a thread ----
// Returns a result object describing the decision; never throws for
// bot/transport problems (silence is the failure mode), only for store
// failures the caller may want to log.
//
// FIX A (Nov 27, 2026 — Stephanie '325k' / Jason 'Out' / Michelle
// 'OUT' got NO botLog at all): processInbound re-read the thread from
// Blobs milliseconds after the webhook wrote it, hit a lagging
// replica with no inbound, and returned
// {handled:false, reason:'no inbound message on thread'} with NO log.
// Two changes:
//   1. The caller (telnyx-webhook) passes the inbound it JUST stored
//      as `knownInbound` — the hook trusts that message instead of
//      re-reading for it. The thread is still loaded for history /
//      context, and the known message is merged onto the loaded copy
//      when it lacks it (saveThread unions by id anyway).
//   2. Without a known message (HTTP replay path), the load is
//      retried up to 3x ~250ms apart before giving up — and giving up
//      now logs an ERROR and writes a best-effort 'bot-missed' botLog
//      entry, so it can never again be invisible.
// Every botLog entry below also carries messageId (FIX D): the
// webhook dedupes a retry on "already evaluated", and without the id
// on the entry there is nothing to match against.
// Merge the known inbound (+ market/ourNumber from its `to`) onto a
// reloaded thread copy (Dec 13, 2026 — buyer inbound wipe): reload
// paths (dedupe/error/bot-local) used to save a lagging empty copy
// without the inbound they were deciding about.
function mergeKnownInbound(thread, inbound) {
  if (!thread || !inbound) return thread;
  if (!Array.isArray(thread.messages)) thread.messages = [];
  if (inbound.id && !thread.messages.some((m) => m && m.id === inbound.id)) thread.messages.push(inbound);
  if (inbound.to) {
    if (!thread.ourNumber) { try { thread.ourNumber = lib.toE164(inbound.to); } catch (e) { thread.ourNumber = inbound.to; } }
    if (!thread.market) thread.market = lib.buyerMarketForNumber(inbound.to) || '';
  }
  return thread;
}
async function processInbound(key, event, knownInbound) {
  const cs = convStore(event);
  const es = enrollStore(event);
  let thread = await loadThread(cs, key);

  let inbound = null;
  if (knownInbound && knownInbound.id) {
    inbound = {
      id: knownInbound.id,
      dir: 'in',
      body: String(knownInbound.body || ''),
      status: 'received',
      at: knownInbound.at || Date.now(),
      from: knownInbound.from || ('+' + key),
      to: knownInbound.to || '',
    };
    if (!thread.messages.some((m) => m && m.id === inbound.id)) {
      thread.messages.push(inbound);
      // Deep fix (Nov 30, 2026): the hook was handed this inbound —
      // persist it NOW. Every return path below that reloads a fresh
      // copy (bot-error, bot-local) would otherwise save a thread
      // WITHOUT the inbound it just decided about. In the webhook
      // path this is a no-op (applyEvent already stored it); it only
      // fires for direct replays / sweep retries whose thread lacks
      // the message. Best-effort: a save failure must not fail the
      // evaluation itself.
      try {
        thread.updatedAt = Date.now();
        await saveThread(cs, thread);
      } catch (e) {
        console.error('[cc-bot-hook] could not persist handed inbound for ' + key + ':', String((e && e.message) || e));
      }
    }
  } else {
    for (let attempt = 1; attempt <= 3; attempt++) {
      for (let i = thread.messages.length - 1; i >= 0; i--) {
        if (thread.messages[i].dir === 'in') {
          inbound = thread.messages[i];
          break;
        }
      }
      if (inbound) break;
      if (attempt < 3) {
        await sleep(250);
        thread = await loadThread(cs, key);
      }
    }
  }
  // BUYER GATE (Dec 13, 2026): inbound to a buyer number is a buyer,
  // never a seller — Amber never runs, no seal, no reply. Store +
  // alert only (webhook already alerted). Persist merged copy so a
  // lagging reload can never wipe it.
  if (inbound && inbound.to && lib.isBuyerNumber(inbound.to)) {
    mergeKnownInbound(thread, inbound);
    thread.updatedAt = Date.now();
    try { await saveThread(cs, thread); } catch (e) {
      console.error('[cc-bot-hook] could not persist buyer inbound for ' + key + ':', String((e && e.message) || e));
    }
    return { handled: true, action: 'buyer-inbound', botCalled: false };
  }
  const enrollment = await readJson(es, key);

  if (!inbound) {
    console.error('[cc-bot-hook] processInbound: no inbound message on thread ' + key + ' after retries'
      + (knownInbound && knownInbound.id ? ' (expected message id ' + knownInbound.id + ')' : '')
      + ' — returning without a bot decision; this must never be silent');
    try {
      logBotEvent(thread, {
        type: 'bot-missed',
        decision: 'bot-missed: no inbound message on thread after retries',
        inbound: knownInbound ? String(knownInbound.body || '') : '',
        messageId: (knownInbound && knownInbound.id) || null,
      });
      thread.updatedAt = Date.now();
      await saveThread(cs, thread);
    } catch (e) {
      console.error('[cc-bot-hook] could not persist bot-missed trail for ' + key + ':', String((e && e.message) || e));
    }
    return { handled: false, reason: 'no inbound message on thread' };
  }

  // 0.5) Already evaluated — the bot already decided this exact message
  // (replied / sealed / stayed silent on a guard). Never evaluate the
  // same inbound twice: a Telnyx redelivery, a sweep retry, and the
  // webhook's own FIX D path all funnel through here, and a second run
  // would send a second reply. Error trails ('bot-error', 'bot-local:
  // error') are NOT decisions — hasBotDecisionFor excludes them, so a
  // failed first run still retries. No botLog write here: the decision
  // is already on the thread, and writing to a possibly-stale loaded
  // copy would only add noise. (Nov 30, 2026 — Sean Pumphrey
  // root-cause fix: the hook had no idempotency of its own; the only
  // dedupe lived in the webhook's applyEvent, so no sweep could ever
  // safely retry a missed inbound.)
  const clause = decisionClause(thread, inbound);
  if (clause) {
    // Deep fix (Nov 30, 2026): the silent return is gone. A dedupe
    // skip writes an 'already-evaluated' entry naming the clause that
    // fired, so "inbound landed, no reply, no botLog" can never again
    // be a dedupe — the skip is visible on the thread. Reload first
    // (same pattern as the bot-error path): the loaded copy may be
    // stale and saveThread must not wipe a newer botLog.
    try {
      const freshDedupe = mergeKnownInbound(await loadThread(cs, key), inbound);
      logBotEvent(freshDedupe, {
        type: 'already-evaluated',
        decision: clause === 'd'
          ? 'already-evaluated: clause d (bot is already evaluating this inbound — retry skipped)'
          : 'already-evaluated: clause ' + clause + ' (bot already decided this inbound)',
        inbound: String(inbound.body || ''),
        messageId: inbound.id || null,
      });
      freshDedupe.updatedAt = Date.now();
      await saveThread(cs, freshDedupe);
    } catch (e) {
      console.error('[cc-bot-hook] could not persist already-evaluated trail for ' + key + ':', String((e && e.message) || e));
    }
    return { handled: true, action: 'already-evaluated', botCalled: false };
  }

  // 1) Opt-out seal — adapter-level, mirrors the HL platform behavior.
  const keyword = optOutKeyword(inbound.body);
  if (keyword) {
    // Dec 12, 2026 (Troy): DECEASED is the one seal that speaks first —
    // exactly ONE condolence, then seal immediately. Never when the
    // contact is already sealed (a sealed thread stays silent), never
    // twice (prior condolence/claim on the thread stands us down).
    // The claim is logged + saved BEFORE the send so a concurrent
    // evaluation cannot double-send; the seal below lands even when
    // the condolence send does not go through.
    let condolenceNote = '';
    if (keyword === 'DECEASED') {
      if (isSealed(enrollment)) {
        condolenceNote = ' (already sealed — no condolence)';
      } else if (condolenceAlreadyHandled(thread)) {
        condolenceNote = ' (condolence already sent — no second)';
      } else {
        try {
          logBotEvent(thread, { type: 'condolence', decision: 'condolence: deceased', inbound: String(inbound.body || ''), messageId: inbound.id || null });
          thread.updatedAt = Date.now();
          await saveThread(cs, thread);
        } catch (e) {
          console.error('[cc-bot-hook] could not persist condolence claim for ' + key + ':', String((e && e.message) || e));
        }
        try {
          const sent = await sendReply(cs, thread, enrollment, CONDOLENCE_TEXT, inbound.id);
          condolenceNote = sent && sent.ok ? ' + condolence sent' : ' (condolence not delivered — sealing anyway)';
        } catch (e) {
          console.error('[cc-bot-hook] condolence send threw for ' + key + ':', String((e && e.message) || e));
          condolenceNote = ' (condolence not delivered — sealing anyway)';
        }
      }
    }
    // FIX B: retried seal; a throw no longer leaves "no seal, no
    // botLog". The failure is logged as 'opt-out-seal-failed' and
    // reported — the caller must not believe the contact is sealed.
    const sealed = await sealWithRetry(es, key, thread, 'opt-out:' + keyword, undefined, undefined, { event });
    if (!sealed.ok) {
      logBotEvent(thread, {
        type: 'opt-out-seal-failed',
        decision: 'opt-out-seal-failed: ' + sealed.error,
        inbound: String(inbound.body || ''),
        messageId: inbound.id || null,
      });
      thread.updatedAt = Date.now();
      try {
        await saveThread(cs, thread);
      } catch (e) {
        console.error('[cc-bot-hook] could not persist opt-out-seal-failed trail for ' + key + ':', String((e && e.message) || e));
      }
      return { handled: true, action: 'opt-out-seal-failed', keyword, botCalled: false, error: sealed.error };
    }
    logBotEvent(thread, { type: 'opt-out-seal', decision: 'sealed: opt-out ' + keyword + condolenceNote, inbound: String(inbound.body || ''), messageId: inbound.id || null });
    thread.updatedAt = Date.now();
    await saveThread(cs, thread);
    return { handled: true, action: 'sealed-opt-out', keyword, condolence: condolenceNote || undefined, botCalled: false };
  }

  // 2) Already sealed -> the bot never sees it.
  if (isSealed(enrollment)) {
    logBotEvent(thread, { type: 'bot-skipped', decision: 'bot-skipped: contact sealed', inbound: String(inbound.body || ''), messageId: inbound.id || null });
    thread.updatedAt = Date.now();
    await saveThread(cs, thread);
    return { handled: true, action: 'skipped-sealed', botCalled: false };
  }

  // 2.6) EVALUATING CLAIM (Dec 5, 2026 — David double-reply fix):
  // write the claim BEFORE any generation starts (local runner or
  // transport POST below). Every path after this point either writes
  // a real decision (claim irrelevant) or an error trail (claim
  // TTL-gated retry allowed), so the claim can never strand a
  // message: a crashed run's claim goes stale in 90s and the sweep
  // retries. The claim is written on the in-memory thread — the bot
  // input (assembleBotInput) carries messages, never botLog, so the
  // claim never reaches the model as context.
  await writeEvaluatingClaim(cs, thread, inbound);

  const payload = assembleBotInput(key, thread, enrollment, inbound);

  // 2.5) LOCAL BOT (the standalone port): CC_BOT_LOCAL=1 + a configured
  // runner (bot secret + LLM key) runs the real vendored bot brain
  // in-process via cc-bot-runner -> cc-client against the standalone
  // stores. The bot sends/tags/seals through cc-client itself, so the
  // adapter only records the outcome. Local mode wins over the HTTP
  // transport: it can never point at a HighLevel-backed deployment.
  const localWanted = /^(1|true)$/i.test(String(process.env.CC_BOT_LOCAL || ''));
  if (localWanted) {
    let runner = null;
    try {
      runner = require('./cc-bot-runner');
    } catch (e) {
      runner = null;
    }
    if (runner && runner.configured()) {
      // Thread the Lambda event through: without it the runner's
      // CcClient builds context-less Blobs stores (reads miss, writes
      // silently no-op — the Nov 26 Amber repeat-question +
      // missing-outbound bug). telnyx-webhook already passes this
      // invocation's event to processInbound; it must not stop here.
      // runBot is supposed to catch its own errors and return outcome
      // 'error' — but a throw here (module load, handler build, the
      // client) used to escape processInbound entirely, so the webhook
      // saw only a console line and the thread got NO botLog trail
      // (the Nov 29 Pumphrey shape). Catch it, record 'bot-error' on
      // the thread, and return handled — the entry is retryable, not
      // a decision (hasBotDecisionFor excludes error entries), so the
      // sweep retry still picks the message up.
      let result = null;
      try {
        result = await runner.runBot({
          contactId: key,
          conversationId: key,
          messageId: inbound.id || null,
          body: String(inbound.body || ''),
          type: 'SMS',
          toNumber: inbound.to || null,
        }, undefined, event);
      } catch (e) {
        const freshErr = mergeKnownInbound(await loadThread(cs, key), inbound);
        logBotEvent(freshErr, {
          type: 'bot-error',
          decision: 'bot-error: ' + String((e && e.message) || e),
          inbound: String(inbound.body || ''),
          messageId: inbound.id || null,
        });
        freshErr.updatedAt = Date.now();
        try {
          await saveThread(cs, freshErr);
        } catch (saveErr) {
          console.error('[cc-bot-hook] could not persist bot-error trail for ' + key + ':', String((saveErr && saveErr.message) || saveErr));
        }
        // Deep fix 2 (Nov 30, 2026): same visibility as the other
        // bot-error paths — a throwing runner left only a store
        // trail the UI never renders. Flag it (deduped hourly per
        // thread) so the bell carries a dead bot the same day it
        // starts. The sweep retry still re-runs it — the flag is the
        // alarm, not the decision.
        try {
          await alerts.flagNotification(event, {
            type: 'bot-error',
            key,
            phone: thread.phone || ('+' + key),
            name: thread.name || '',
            market: thread.market || '',
            preview: 'Bot run threw (' + String((e && e.message) || e).slice(0, 80) + ') — no reply sent for inbound "' + String(inbound.body || '').slice(0, 60) + '"',
          });
        } catch (flagErr) { /* flag is best-effort; the trail above is the record */ }
        return { handled: true, action: 'bot-error', error: String((e && e.message) || e), botCalled: true };
      }
      // The bot wrote to the same stores through cc-client — reload
      // before logging so we never overwrite its messages with the
      // stale in-memory copy.
      const fresh = mergeKnownInbound(await loadThread(cs, key), inbound);
      logBotEvent(fresh, {
        type: 'bot-local',
        decision: 'bot-local: ' + result.outcome,
        inbound: String(inbound.body || ''),
        messageId: inbound.id || null,
        // FIX C: when the bot stayed silent because of a booking, name
        // the tripping appointment(s) — 'booked-silent' with no ids is
        // unactionable (Paula's cancelled Sat Nov 28 11 AM row).
        ...(Array.isArray(result.appointmentIds) && result.appointmentIds.length
          ? { appointmentIds: result.appointmentIds }
          : {}),
        // Guardrail bypass (Nov 27): when a Conversation AI guardrail
        // toggle is OFF and the bot skipped that rule, the handler
        // returns guardrailsBypassed — record it here so a disabled
        // rule stays visible on the thread botLog.
        ...(Array.isArray(result.guardrailsBypassed) && result.guardrailsBypassed.length
          ? { guardrailsBypassed: result.guardrailsBypassed }
          : {}),
      });
      // Deep fix (Nov 30, 2026): link this run's reply to the inbound
      // it answered. hasBotDecisionFor clause (c) trusts ONLY a
      // replyTo link — a bare "bot outbound after the inbound" used
      // to silently kill later inbounds. Stamp only when the runner
      // actually replied (outcome ends in '-replied'); a silence
      // stamps nothing, so a stale outbound can never be mis-linked.
      if (result && typeof result.outcome === 'string' && /replied$/.test(result.outcome)) {
        for (let i = fresh.messages.length - 1; i >= 0; i--) {
          const m = fresh.messages[i];
          if (m && m.dir === 'out' && m.via === 'bot' && !m.replyTo && (m.at || 0) >= (inbound.at || 0)) {
            m.replyTo = inbound.id || null;
            break;
          }
        }
      }
      fresh.updatedAt = Date.now();
      await saveThread(cs, fresh);
      // Deep fix 2 (Nov 30, 2026): a failed bot run left only a
      // 'bot-local: error' entry the UI never renders — the Nov 30
      // silence could be exactly this shape (LLM/key failure on
      // every inbound) with zero bell signal. An error outcome is
      // NOT a decision, so the sweep retry still picks it up — but
      // the bell must carry it now, deduped hourly per thread, or
      // the failure stays invisible until someone reads the store.
      if (result && result.outcome !== 'after-hours' && !isBotDecisionEntry({ type: 'bot-local', decision: 'bot-local: ' + (result.outcome || '') })) {
        try {
          await alerts.flagNotification(event, {
            type: 'bot-error',
            key,
            phone: fresh.phone || thread.phone || ('+' + key),
            name: fresh.name || thread.name || '',
            market: fresh.market || thread.market || '',
            preview: 'Bot run failed (' + String(result.outcome || 'error') + ') — no reply sent for inbound "' + String(inbound.body || '').slice(0, 60) + '"',
          });
        } catch (e) { /* flag is best-effort; the trail above is the record */ }
      }
      return { handled: true, action: 'bot-local', outcome: result.outcome, botCalled: true };
    }
    // Wanted but not configured: fall through — the log-only branch
    // below records why nothing ran.
  }

  const url = process.env.CC_BOT_WEBHOOK_URL;

  // 3) LOG-ONLY mode — no transport configured. Record and stay silent.
  // Deep fix (Nov 30, 2026): log-only means the bot can NEVER reply,
  // so a per-message trail is not enough — raise a 'bot-no-transport'
  // watchdog flag (deduped daily) so a wiped env var is a bell, not
  // a quiet pile of skipped threads. The decision names the wanted
  // transport and the missing VAR NAMES only (never values).
  if (!url) {
    let why = 'CC_BOT_LOCAL unset and CC_BOT_WEBHOOK_URL unset';
    if (localWanted) {
      let runnerCheck = null;
      let loadErr = null;
      try {
        runnerCheck = require('./cc-bot-runner');
      } catch (e) {
        loadErr = e;
      }
      if (loadErr) {
        why = 'CC_BOT_LOCAL=1 but cc-bot-runner failed to load: ' + String((loadErr && loadErr.message) || loadErr);
      } else if (runnerCheck && !runnerCheck.configured()) {
        const missing = [];
        if (!process.env.CC_BOT_SECRET && !process.env.CC_TICK_SECRET) missing.push('CC_BOT_SECRET/CC_TICK_SECRET');
        if (!process.env.LLM_API_KEY && !process.env.OPENAI_API_KEY) missing.push('LLM_API_KEY/OPENAI_API_KEY');
        why = 'CC_BOT_LOCAL=1 but runner not configured (missing ' + (missing.join(' and ') || 'unknown') + ')';
      }
    }
    const decision = 'bot-skipped: no transport configured (' + why + ')';
    logBotEvent(thread, {
      type: 'bot-skipped',
      decision,
      inbound: String(inbound.body || ''),
      messageId: inbound.id || null,
    });
    thread.updatedAt = Date.now();
    await saveThread(cs, thread);
    try {
      await alerts.flagNotification(event, {
        type: 'bot-no-transport',
        key,
        phone: thread.phone || ('+' + key),
        name: thread.name || '',
        market: thread.market || '',
        preview: 'Bot has no transport — inbound skipped, no reply possible (' + why + ')',
      }, { dedupeMs: 24 * 60 * 60 * 1000 });
    } catch (e) { /* flag is best-effort; the trail above is the record */ }
    return { handled: true, action: 'log-only', decision, botCalled: false };
  }

  // 4) Transport: POST to the bot, apply returned actions.
  let respJson = null;
  try {
    const fetchFn = fetchImpl();
    if (typeof fetchFn !== 'function') throw new Error('No fetch implementation available.');
    const headers = { 'Content-Type': 'application/json', Accept: 'application/json' };
    if (process.env.CC_TICK_SECRET) headers['x-cc-tick-secret'] = process.env.CC_TICK_SECRET;
    const res = await fetchFn(url, { method: 'POST', headers, body: JSON.stringify(payload) });
    try {
      respJson = await res.json();
    } catch (e) {
      respJson = null;
    }
    if (!res.ok) throw new Error('Bot transport HTTP ' + res.status);
    if (!respJson || typeof respJson !== 'object') throw new Error('Bot transport returned no JSON actions.');
  } catch (e) {
    logBotEvent(thread, {
      type: 'bot-error',
      decision: 'bot-error: ' + String((e && e.message) || e),
      inbound: String(inbound.body || ''),
      messageId: inbound.id || null,
    });
    thread.updatedAt = Date.now();
    await saveThread(cs, thread);
    // Deep fix 2 (Nov 30, 2026): same visibility as the local
    // runner — a dead bot transport left only a store trail the UI
    // never renders. Flag it (deduped hourly per thread) so the
    // bell carries a transport failure the same day it starts.
    try {
      await alerts.flagNotification(event, {
        type: 'bot-error',
        key,
        phone: thread.phone || ('+' + key),
        name: thread.name || '',
        market: thread.market || '',
        preview: 'Bot transport failed (' + String((e && e.message) || e).slice(0, 80) + ') — no reply sent',
      });
    } catch (flagErr) { /* flag is best-effort; the trail above is the record */ }
    return { handled: true, action: 'bot-error', error: String((e && e.message) || e), botCalled: true };
  }

  const actions = normalizeActions(respJson);
  const applied = [];
  let currentEnrollment = enrollment;
  for (const a of actions) {
    if (!a || typeof a !== 'object') continue;
    if (a.type === 'reply' && a.body) {
      const r = await sendReply(cs, thread, currentEnrollment, a.body, inbound.id);
      applied.push({ type: 'reply', ok: r.ok, messageId: r.messageId || null, error: r.error || null });
    } else if (a.type === 'addTags' && Array.isArray(a.tags)) {
      currentEnrollment = (await addTagsToEnrollment(es, key, a.tags)) || currentEnrollment;
      applied.push({ type: 'addTags', tags: a.tags });
    } else if (a.type === 'seal') {
      // FIX B: retried seal — a failed seal here must not throw the
      // whole action loop away, and must be visible in the bot-actions
      // entry below (ok:false + error) instead of silent.
      const sealed = await sealWithRetry(es, key, thread, 'bot-seal', undefined, undefined, { event });
      if (sealed.ok) {
        currentEnrollment = sealed.rec;
        applied.push({ type: 'seal', ok: true });
      } else {
        console.error('[cc-bot-hook] bot seal action failed for ' + key + ': ' + sealed.error);
        applied.push({ type: 'seal', ok: false, error: sealed.error });
      }
    } else if (a.type === 'silence') {
      applied.push({ type: 'silence' });
    }
  }
  logBotEvent(thread, {
    type: 'bot-actions',
    decision: 'bot: ' + (applied.map((a) => a.type).join(',') || 'no actions'),
    inbound: String(inbound.body || ''),
    messageId: inbound.id || null,
    actions: applied,
  });
  thread.updatedAt = Date.now();
  await saveThread(cs, thread);
  return { handled: true, action: 'bot', botCalled: true, applied };
}

// ---- HTTP handler (external trigger / replay) ----
const JSON_HEADERS = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' };
function json(status, obj) {
  return { statusCode: status, headers: JSON_HEADERS, body: JSON.stringify(obj) };
}
function safeEqual(a, b) {
  const ba = Buffer.from(String(a), 'utf8');
  const bb = Buffer.from(String(b), 'utf8');
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

exports.handler = async (event) => {
  const secret = process.env.CC_TICK_SECRET;
  if (!secret) {
    return json(503, { error: 'CC_TICK_SECRET is not configured — bot hook endpoint disabled.' });
  }
  const headers = event.headers || {};
  const provided = headers['x-cc-tick-secret'] || headers['X-Cc-Tick-Secret'] || '';
  if (!provided || !safeEqual(provided, secret)) {
    return json(401, { error: 'Unauthorized.' });
  }
  if (event.httpMethod && event.httpMethod !== 'POST') return json(405, { error: 'POST only' });
  let body = {};
  try {
    body = event.body ? JSON.parse(event.body) : {};
  } catch (e) {
    return json(400, { error: 'Bad JSON body.' });
  }
  const rawPhone = body.phone || body.key;
  if (!rawPhone) return json(400, { error: 'Missing phone.' });
  let key;
  try {
    key = lib.phoneKey(rawPhone);
  } catch (e) {
    return json(400, { error: 'Invalid phone number.' });
  }
  // A replay may name the exact inbound to evaluate (messageId and/or
  // body) — passed through as knownInbound (FIX A) so the hook does
  // not have to find it by re-reading a possibly lagging store.
  const knownInbound = (body.messageId || body.body)
    ? { id: body.messageId || null, body: body.body || '' }
    : null;
  try {
    const result = await processInbound(key, event, knownInbound);
    return json(200, { ok: true, botFixVersion: BOT_FIX_VERSION, ...result });
  } catch (e) {
    return json(500, { error: String((e && e.message) || e) });
  }
};

exports.BOT_FIX_VERSION = BOT_FIX_VERSION;
exports.processInbound = processInbound;
exports.hasBotDecisionFor = hasBotDecisionFor;
exports.decisionClause = decisionClause;
exports.isBotDecisionEntry = isBotDecisionEntry;
exports.isBotErrorEntry = isBotErrorEntry;

// Test hooks (not part of the deployed surface).
exports._test = {
  hasBotDecisionFor,
  decisionClause,
  isBotDecisionEntry,
  BOT_EVALUATING_TTL_MS,
  optOutKeyword,
  CONDOLENCE_TEXT,
  condolenceAlreadyHandled,
  assembleBotInput,
  normalizeActions,
  isSealed,
  sealWithRetry,
  // Dec 1, 2026 (status truth): sendReply + saveThread are exported
  // for the bot-hook status-truth tests only.
  sendReply,
  saveThread,
  lastManualAtOf,
  setStores(stores) {
    deps.convStoreFactory = stores && stores.conversations ? () => stores.conversations : null;
    deps.enrollStoreFactory = stores && stores.enrollments ? () => stores.enrollments : null;
  },
  setFetch(fn) {
    deps.fetch = fn || null;
  },
  setSendSms(fn) {
    deps.sendSms = fn || null;
  },
  reset() {
    deps.convStoreFactory = null;
    deps.enrollStoreFactory = null;
    deps.fetch = null;
    deps.sendSms = null;
  },
};
