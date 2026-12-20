// netlify/functions/cc-revival-nurture.js
// F-3 — Revival + nurture SMS, rewired from HighLevel to the Command
// Center SMS engine (Nov 30, 2026; Troy: everything runs through the
// Command Center from here onward — HighLevel is retired as a send path).
//
// Replaces pipeline-automation/revival.py (30/60/90-day dead-lead
// revival) and pipeline-automation/nurture.py (30-day walkaway
// check-in), which both sent via `ghl send-a-new-message` (HL SMS).
// Same rules, same copy, same fail-closed guards — new send path:
//
//   eligibility from CC pipeline/conversation data (cc-enrollments,
//   cc-conversations, cc-opportunities, cc-appointments)
//   DND fail-closed (DND unknown -> skip; dnc tag -> skip; opted-out
//   -> skip; bad-number -> skip)
//   dedupe via the Blobs state store `cc-revival-nurture`, mirroring
//   the Python state files (revival-state.json / nurture-state.json)
//   Mon-Sat 11:00-17:00 ET send window (cc-workflows-config
//   WAIT_WINDOW — the same window the workflow engine enforces)
//   per-day cap 300 sends/market (the engine's dripPerDay) +
//   per-run limit (default 50)
//   sends go out through telnyx-lib.sendSms (Telnyx, A2P CAY6B5F),
//   exactly like the workflow engine and cc-conversations-api.
//
// A lead that replied, booked, is under contract, listed, sold, or
// opted out NEVER gets a revival/nurture text — those are checked
// against the CC thread, opportunities, and appointments before every
// send, not just at enqueue time.
//
// TEST MODE IS THE DEFAULT. CC_REVIVAL_MODE comes ONLY from the
// Netlify env var (default 'test'). The request body can NEVER flip
// test -> live, and body.dryRun:true forces a dry run even in live
// mode. In test/dry-run mode the function evaluates every guard,
// renders the exact message, logs what WOULD be sent, and sends
// nothing — no Telnyx call, no state write, no counter bump.
//
// Actions (all admin-authed, same pattern as cc-email-loi-send.js):
//   GET  ?action=status                      -> mode, window, counts
//   POST {action:'run', sequence, confirm}    -> process a sequence
//        sequence: 'revival' | 'nurture' | 'both' (default 'both')
//        confirm:true is required — the send gate
//        limit: max sends this run (default 50, max 200)
//        dryRun:true forces dry-run even in live mode
//   POST {action:'enqueue', sequence, phone, quiet_since_ms|tagged_at_ms, ...}
//        -> add one lead to a sequence queue (phone key = CC key)
//   POST {action:'seed', sequence, state}     -> one-time merge of a
//        Python state file (revival-state.json / nurture-state.json)
//        into the Blobs store. Entries need a phone; HL contact ids
//        cannot be resolved to phones here and are rejected.
//
// Deploy: held behind fix round 3 (same as the F-1/F-2/F-6 set).
// Live sends need, in order: (a) the function deployed, (b) Troy's
// word to flip CC_REVIVAL_MODE to 'live' in Netlify, (c) sender
// numbers purchased for any market that should actually send — today
// ONLY carolina has a Telnyx sender pool; every other market's send
// throws fail-closed (telnyx-lib empty pool) and the candidate stays
// due with lastError recorded.
//
// COST: Telnyx SMS only, same rate as the workflow engine's first
// texts. No paid API is called by this function itself.
'use strict';

const crypto = require('crypto');

let blobs = null;
try {
  blobs = require('@netlify/blobs');
} catch (e) {
  blobs = null;
}

const lib = require('./telnyx-lib');
const cfg = require('./cc-workflows-config');

const STATE_STORE = 'cc-revival-nurture';
const ENROLL_STORE = 'cc-enrollments';
const CONV_STORE = 'cc-conversations';
const OPP_STORE = 'cc-opportunities';
const APPT_STORE = 'cc-appointments';

const REVIVAL_QUEUE_KEY = 'revival/queue.json';
const NURTURE_TAGGED_KEY = 'nurture/tagged.json';
const DAY_MS = 24 * 3600 * 1000;
const DAILY_CAP_PER_MARKET = 300; // engine dripPerDay, same ceiling
const DEFAULT_RUN_LIMIT = 50;
const MAX_RUN_LIMIT = 200;

// ---- copy: templates from revival.py / nurture.py, company name
// REMOVED (Dec 12, 2026, Troy: no company / "Buyers" in seller texts
// — same rule as first texts in cc-workflows-config.js). Threads
// sent before that change hold the old "... with Direct Property
// Buyers" body; dedupe below matches BOTH variants so a copy change
// can never re-text someone who already got the step.
// Do not invent new copy. {first} / {address} / {city} are filled
// from the CC enrollment record (address1 / city), with the same
// fallbacks the Python scripts used ("there" / "your property" /
// "your area").
const REVIVAL_STEPS = [
  [30, 'Hi {first}, it\'s Troy — circling back on {address}. Still open to a quick conversation about it?'],
  [60, 'Hi {first}, Troy here — market\'s been moving in {city}. Wanted to check if {address} is still on your mind?'],
  [90, 'Hi {first}, I\'ll stop checking in after this — if you ever want to talk about {address}, I\'m here. — Troy'],
];
const NURTURE_DAYS = 30;
const NURTURE_TEMPLATE = 'Hi {first}, it\'s Ashley — just circling back. If you\'re ever open to talking about your property, we\'re here.';

const DNC_TAGS = new Set(['dnc', 'dnc phone', 'opted-out', 'opted out', 'do not call', 'do-not-call', 'bad-number']);
// 'bad-number' is a DNC tag in revival.py; nurture.py omits it —
// the CC function treats it as a hard skip for BOTH sequences.
const OPT_OUT_KEYWORDS = ['STOP', 'OUT', 'END', 'QUIT', 'UNSUBSCRIBE', 'CANCEL'];
// Pipeline stages that end revival/nurture for good. Stage names
// from cc-client.js PIPELINES (HL pipeline inventory, mirrored in
// the CC opportunities store): Under Contract / Closed / Sold /
// Won Back / Appointment Set / New Booking / Booking Created /
// Visit Attended / Sale / Do Not Contact / Not Interested /
// Left a Review / DNC (Deal Board).
// Dec 2, 2026 fix — two gaps found in verification:
//  (a) 'dnc': the Deal Board has a DNC stage the list missed; no
//      other stage name contains 'dnc' consecutively, so no false
//      positives ("Do Not Contact" is d-o-space-n-o-t).
//  (b) Stage IDs: HighLevel's opportunities/search returns ONLY
//      pipelineStageId — no stage name (cc-data.js, AGENTS.md).
//      An opp record carrying only an id would slip past a
//      name-only check, so the id is resolved through
//      STAGE_ID_TO_NAME below (same inventory as cc-client.js
//      PIPELINES — if a pipeline changes there, mirror it here).
const BLOCKING_STAGE_SUBSTRINGS = [
  'under contract', 'closed', 'sold', 'won', 'appointment set',
  'new booking', 'booking created', 'visit attended', 'sale',
  'do not contact', 'not interested', 'left a review', 'dnc',
];
// Stage ID -> stage name, from cc-client.js PIPELINES (Dec 2, 2026
// inventory). Only the blocking stages are listed.
const STAGE_ID_TO_NAME = {
  'd2fde1a7-dc3f-4a2e-e66efdaf0b13': 'Under Contract',
  '4e17463f-019e-4729-b7e6-ffda2d8aa47c': 'Under Contract',
  'bd6946f1-0388-485a-9a5a-4b8eb3bd15b4': 'Under Contract',
  '82299243-38c5-461a-a298-ee4f9e4525ea': 'Closed',
  'd2fde1a7-dc3f-4a55-a495-e246ac977643': 'Closed',
  '7b47c7eb-18bb-4595-abd8-48beda6b68ec': 'Closed',
  '0075175a-39b2-46f4-b941-9bc22f0d9ecd': 'Closed Buyer',
  'a49aa7ab-9bf1-47c5-939d-72311e41c74e': 'Sold',
  '04ec9784-b180-443a-bf95-52f72403df9e': 'Won Back',
  '4696c413-c115-4514-ae2e-e66efdaf0b13': 'Appointment Set',
  '3105e4b0-e1d3-4159-8360-2aa39b7958eb': 'New Booking',
  '9e3f79b6-b562-4f03-ad0a-4c0b22720162': 'Booking Created',
  '034838fe-ced5-48b9-a6cc-d84ab3eb7434': 'Visit Attended',
  '73c4bda3-154b-4c3a-86b3-6d823fdb0bb4': 'Sale',
  '3334e5d7-53b1-49cb-8f36-ce34b5395c62': 'Do Not Contact',
  '26b625fc-03e2-448b-96e9-96eef8d4e00a': 'Not Interested',
  '81272bed-ca29-4865-834b-882c6961be72': 'Left a Review',
  'd1d369dc-84d5-4428-8836-397fe3a393bb': 'DNC',
};

// ---- injectable dependencies (tests) ----
const deps = { storeFactory: null, sendSms: null };
function sendSmsImpl() {
  return deps.sendSms || lib.sendSms;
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
async function listKeys(s) {
  try {
    const res = await s.list();
    const items = (res && (res.blobs || res.keys)) || [];
    return items.map((b) => (typeof b === 'string' ? b : b && b.key)).filter(Boolean);
  } catch (e) {
    return [];
  }
}

// ---- time helpers (America/New_York, same as the engine) ----
function etDateString(ts) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/New_York',
    year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date(ts));
}
function etParts(ts) {
  const parts = {};
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  });
  for (const p of fmt.formatToParts(new Date(ts))) parts[p.type] = p.value;
  return {
    weekday: parts.weekday, // Mon, Tue, ...
    hour: parseInt(parts.hour, 10) % 24,
    minute: parseInt(parts.minute, 10),
  };
}
// Same window the workflow engine enforces: Mon-Sat 11:00-17:00 ET.
// (The Python scripts used 8 AM-9 PM; the CC window governs here —
// a revival text must never go out when the first-text engine is
// closed.)
function windowOpen(ts) {
  const w = cfg.WAIT_WINDOW || { days: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'], start: '11:00', end: '17:00' };
  const p = etParts(ts);
  if (!w.days.includes(p.weekday)) return false;
  const [sh, sm] = String(w.start).split(':').map(Number);
  const [eh, em] = String(w.end).split(':').map(Number);
  const mins = p.hour * 60 + p.minute;
  return mins >= sh * 60 + sm && mins < eh * 60 + em;
}
function counterKey(ts) {
  return 'counters/' + etDateString(ts) + '.json';
}

// ---- auth (same pattern as cc-email-loi-send.js) ----
const JSON_HEADERS = {
  'Content-Type': 'application/json',
  'Cache-Control': 'no-store',
};
function json(status, obj) {
  return { statusCode: status, headers: JSON_HEADERS, body: JSON.stringify(obj) };
}
const ok = (obj) => json(200, obj);
const bad = (msg) => json(400, { error: msg });
const unauth = () => json(401, { error: 'Not signed in — open the dashboard and sign in first.' });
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
  const cookieHeader = headers.cookie || headers.Cookie || '';
  const cookie = getCookie(cookieHeader, 'lm_auth');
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
  const runner = (process.env.CC_REVIVAL_RUNNER_SECRET || '').trim();
  if (runner && bearerValid(event, runner)) return true;
  return false;
}

// ---- env ----
function readEnv() {
  const mode = (process.env.CC_REVIVAL_MODE || 'test').toLowerCase().trim();
  const cap = parseInt(String(process.env.CC_REVIVAL_DAILY_CAP || ''), 10);
  return {
    mode: mode === 'live' ? 'live' : 'test',
    dailyCapPerMarket: Number.isFinite(cap) && cap > 0 ? cap : DAILY_CAP_PER_MARKET,
  };
}

// ---- pure helpers (exported for tests) ----
function lowerTags(tags) {
  return (Array.isArray(tags) ? tags : []).map((t) => String(t).trim().toLowerCase());
}
function renderRevival(days, facts) {
  const step = REVIVAL_STEPS.find(([d]) => d === days);
  if (!step) throw new Error('Unknown revival step: ' + days);
  return step[1]
    .replace('{first}', facts.first)
    .replace('{address}', facts.address)
    .replace('{city}', facts.city);
}
function renderNurture(facts) {
  return NURTURE_TEMPLATE.replace('{first}', facts.first);
}
// Contact facts for personalization, same fallbacks as the Python
// scripts: firstName or "there", address1 or "your property",
// city or "your area".
function contactFacts(rec) {
  const first = (rec && (rec.firstName || rec.first_name || '') || '').toString().trim()
    || ((rec && rec.name) || '').toString().trim().split(/\s+/)[0]
    || 'there';
  const address = ((rec && (rec.address1 || rec.address)) || '').toString().trim() || 'your property';
  const city = ((rec && rec.city) || '').toString().trim() || 'your area';
  return { first, address, city };
}
// Opt-out keyword: the reply's ENTIRE body is one keyword (same rule
// as cc-bot-hook.optOutKeyword).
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
  // Dec 12, 2026 — MATTHEW LOCCI (Carolina) "Wrong #" never sealed.
  // Revival history check fails closed on the FULL wrong-number
  // family (wrong #/num/number/person, you have/got the wrong...,
  // not my #/num/number): a thread that ever said it never gets a
  // revival text. Benign "wrong price" / "that's wrong" /
  // "wrong house?" stay live — object list is narrow.
  if (/\bwrong\s*(?:#|num\b|number\b|person\b|guy\b)/.test(raw)
    || /\byou (?:have|got|'ve got) the wrong\s*(?:#|num\b|number\b|person\b|guy\b)/.test(raw)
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
    const STOP = new Set(['sure','interested','ready','available','home','there','here','able','happy','aware','familiar','certain','convinced','opposed','in','a','an','the','that','this','it','my','your','now','yet','today','tomorrow','really','very','so','too','just','even','still','anymore','longer','for','at','on','with','about','against','comfortable','willing','gonna','supposed','allowed','busy','free','around','local','nearby','far','close','mad','angry','upset','worried','concerned','bothered','offended','impressed','satisfied','pleased','glad','sorry','afraid','scared','nervous','correct','right','true','fair','good','bad','ok','okay','fine','enough','one','all','any','much','many']);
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
function lastInboundMs(thread) {
  let latest = null;
  const msgs = (thread && Array.isArray(thread.messages)) ? thread.messages : [];
  for (const m of msgs) {
    if (!m || m.dir !== 'in') continue;
    const at = Number(m.at);
    if (Number.isFinite(at) && (latest == null || at > latest)) latest = at;
  }
  return latest;
}
function hasOptOutInbound(thread) {
  const msgs = (thread && Array.isArray(thread.messages)) ? thread.messages : [];
  return msgs.some((m) => m && m.dir === 'in' && optOutKeyword(m.body));
}
function hasOutboundBody(thread, body) {
  const msgs = (thread && Array.isArray(thread.messages)) ? thread.messages : [];
  return msgs.some((m) => m && m.dir === 'out' && m.status !== 'failed' && String(m.body || '') === String(body));
}
// Pre-Dec-12 copy carried the company name ("it's Troy with Direct
// Property Buyers — ..."). A thread holding that exact legacy body
// means the step WAS sent; exact-match dedupe on the new copy alone
// would re-send it. Match both variants, never re-text.
function legacyBodyVariants(body) {
  const b = String(body);
  const variants = [b];
  for (const name of ['Troy', 'Ashley']) {
    const legacy = b.replace("it's " + name + ' —', "it's " + name + ' with Direct Property Buyers —');
    if (legacy !== b) variants.push(legacy);
  }
  return variants;
}
function hasOutboundBodyVariant(thread, body) {
  return legacyBodyVariants(body).some((v) => hasOutboundBody(thread, v));
}
// DND check, FAILS CLOSED. Returns {dnc:boolean, reason:string|null,
// unverified:boolean}. An enrollment record the function cannot load
// is UNVERIFIED — the send is skipped and the candidate is NOT marked
// done (retry next run), exactly like the Python scripts' "assuming
// recent (safe: skip)" posture, except the Python scripts marked the
// queue entry done on a DNC-check error; here an unverified read is
// never a done — a transient Blobs read must not kill a sequence.
function dncCheck(rec, thread) {
  if (!rec) return { dnc: true, reason: 'unverified-dnd', unverified: true };
  const lt = lowerTags(rec.tags);
  if (lt.some((t) => DNC_TAGS.has(t))) return { dnc: true, reason: 'dnc', unverified: false };
  if (rec.dnd === true || rec.sealedAt != null || rec.sealReason != null) {
    return { dnc: true, reason: 'dnc', unverified: false };
  }
  if (rec.dndChannels && typeof rec.dndChannels === 'object' && rec.dndChannels.sms === true) {
    return { dnc: true, reason: 'dnc', unverified: false };
  }
  if (thread && thread.dnd === true) return { dnc: true, reason: 'dnc', unverified: false };
  return { dnc: false, reason: null, unverified: false };
}
// Blocking pipeline stage for an opportunity record, or null.
// Stage name from pipelineStageName / stageName / stage — or
// resolved from pipelineStageId via STAGE_ID_TO_NAME (HL returns
// the id only, no name). An id that resolves to a blocking stage
// blocks exactly like the name would.
function blockingStageOf(opp) {
  if (!opp) return null;
  const stageId = String(opp.pipelineStageId || opp.pipeline_stage_id || '');
  const byId = (stageId && STAGE_ID_TO_NAME[stageId]) || null;
  const stage = String(byId || opp.pipelineStageName || opp.stageName || opp.stage || '').toLowerCase();
  if (!stage) return null;
  for (const sub of BLOCKING_STAGE_SUBSTRINGS) {
    if (stage.includes(sub)) return byId || String(opp.pipelineStageName || opp.stageName || opp.stage);
  }
  return null;
}
// First unsent revival step that is due, or null.
function dueRevivalStep(entry, nowMs) {
  const quietSince = Number(entry.quiet_since_ms || entry.added_at_ms || 0);
  if (!quietSince) return null;
  const daysQuiet = (nowMs - quietSince) / DAY_MS;
  const sent = Array.isArray(entry.steps_sent) ? entry.steps_sent : [];
  for (const [days] of REVIVAL_STEPS) {
    if (!sent.includes(days) && daysQuiet >= days) return days;
  }
  return null;
}
function nurtureDue(entry, nowMs) {
  if (entry.sent) return false;
  const taggedAt = Number(entry.tagged_at_ms || 0);
  if (!taggedAt) return false;
  return nowMs - taggedAt >= NURTURE_DAYS * DAY_MS;
}

// ---- per-run data loading ----
async function loadOppsForKey(oppStore, key) {
  const idx = (await readJson(oppStore, 'index')) || {};
  const ids = Array.isArray(idx.ids) ? idx.ids : [];
  const out = [];
  for (const id of ids) {
    const oid = String(id).startsWith('opp-') ? String(id) : 'opp-' + String(id);
    const rec = await readJson(oppStore, oid);
    if (!rec) continue;
    const cid = String(rec.contactId || rec.contact_id || '');
    let phone = '';
    try { phone = lib.phoneKey(rec.phone || ''); } catch (e) { phone = ''; }
    if (cid === key || phone === key || String(rec.phoneKey || '') === key) out.push(rec);
  }
  return out;
}
async function loadApptsForKey(apptStore, key, nowMs) {
  const keys = await listKeys(apptStore);
  const out = [];
  for (const k of keys) {
    if (k === 'index') continue;
    const rec = await readJson(apptStore, k);
    if (!rec || typeof rec !== 'object') continue;
    const cid = String(rec.contactId || '');
    let phone = '';
    try { phone = lib.phoneKey(rec.phone || ''); } catch (e) { phone = ''; }
    if (cid !== key && phone !== key) continue;
    const st = String(rec.status || '').toLowerCase();
    if (st === 'cancelled' || st === 'invalid') continue;
    // A live booking blocks revival/nurture: future, or ended within
    // the last 7 days (the visit-attended window). An ancient
    // non-cancelled record does not block forever.
    const end = Number(rec.endMs != null ? rec.endMs : rec.startMs);
    if (Number.isFinite(end) && end < nowMs - 7 * DAY_MS) continue;
    out.push(rec);
  }
  return out;
}

// ---- state ----
function emptyRevivalState() { return { queue: {} }; }
function emptyNurtureState() { return { tagged: {} }; }
async function loadState(stateStore) {
  const revival = (await readJson(stateStore, REVIVAL_QUEUE_KEY)) || emptyRevivalState();
  if (!revival.queue || typeof revival.queue !== 'object') revival.queue = {};
  const nurture = (await readJson(stateStore, NURTURE_TAGGED_KEY)) || emptyNurtureState();
  if (!nurture.tagged || typeof nurture.tagged !== 'object') nurture.tagged = {};
  return { revival, nurture };
}
async function loadCounter(stateStore, ts) {
  return (await readJson(stateStore, counterKey(ts))) || { date: etDateString(ts), markets: {} };
}

// ---- one candidate ----
// Returns {action, reason?, body?, days?} — action is one of:
// 'sent' | 'dry-run' | 'skipped' | 'error'. `mutate` is true only
// when the caller may persist state (live mode, not dry-run).
// Dec 10, 2026 (CC only): the old cc-opportunities store is empty,
// so the under-contract guard below it was inert. The real guard is
// cc-pipeline-api.blockingDeals — signed purchase contracts, closing
// tracker under-contract/closing/closed, manual under-contract/
// closed moves — loaded once per run into ctx.blocking. If it cannot
// be read the run sends NOTHING (fail closed, like DND).
function blockedByDeal(ctx, key, rec) {
  const b = ctx && ctx.blocking;
  if (!b) return false;
  if (b.phones && b.phones.has(key)) return true;
  try {
    const ak = require('./cc-pipeline-api').addrKey(rec && (rec.address1 || rec.address));
    return !!(ak && b.addresses && b.addresses.has(ak));
  } catch (e) { return false; }
}
async function processRevivalCandidate(ctx, key, entry) {
  const { nowMs, stores, dryRun, counters, runLimit } = ctx;
  const rec = await readJson(stores.enroll, key);
  const thread = await readJson(stores.conv, key);

  // 1. DND — fail closed. Unverified reads skip WITHOUT marking done.
  const dnc = dncCheck(rec, thread);
  if (dnc.dnc) {
    if (dnc.unverified) return { action: 'skipped', reason: 'unverified-dnd', markDone: false };
    return { action: 'skipped', reason: 'dnc', markDone: true };
  }
  // 2. Opted out (thread STOP-keyword reply).
  if (hasOptOutInbound(thread)) return { action: 'skipped', reason: 'opted-out', markDone: true };
  // 3. Re-engaged since the last step — the bot takes over.
  const lastStepSent = Number(entry.last_step_sent_ms || entry.added_at_ms || 0);
  const lastIn = lastInboundMs(thread);
  if (lastIn != null && lastIn > lastStepSent) {
    return { action: 'skipped', reason: 'reengaged', markDone: true };
  }
  // 4. Pipeline stage blocks: under contract / closed / sold /
  // booked stage / not interested / DNC stage.
  const opps = await loadOppsForKey(stores.opp, key);
  for (const opp of opps) {
    const stage = blockingStageOf(opp);
    if (stage) return { action: 'skipped', reason: 'pipeline:' + stage, markDone: true };
  }
  if (blockedByDeal(ctx, key, rec)) return { action: 'skipped', reason: 'pipeline:under-contract-or-closed', markDone: true };
  // 5. Live appointment booked.
  const appts = await loadApptsForKey(stores.appt, key, nowMs);
  if (appts.length) return { action: 'skipped', reason: 'booked', markDone: true };
  // 6. Listed with a realtor — the bot's 'listed' guard.
  if (lowerTags(rec.tags).includes('listed')) {
    return { action: 'skipped', reason: 'listed', markDone: true };
  }
  // 7. Which step is due?
  const days = dueRevivalStep(entry, nowMs);
  if (days == null) return { action: 'skipped', reason: 'not-due', markDone: false };
  const body = renderRevival(days, contactFacts(rec));
  // 8. Dedupe: the thread already holds this exact outbound (a prior
  // send whose state write was lost) — repair state, never re-send.
  if (hasOutboundBodyVariant(thread, body)) {
    return { action: 'skipped', reason: 'already-sent', markDone: 'step', days };
  }
  // 9. Caps.
  const market = String((rec && rec.market) || (thread && thread.market) || '').toLowerCase();
  if (!market) return { action: 'skipped', reason: 'no-market', markDone: false };
  // Inactive-market gate (Dec 18, 2026): revival is a campaign text —
  // an inactive market (Florida/KC/Cleveland) sends zero, dry-run
  // included (never report a would-send for a market that cannot
  // send). markDone:false — the entry survives if the market returns.
  if (cfg.isInactiveMarket && cfg.isInactiveMarket(market)) {
    return { action: 'skipped', reason: 'inactive-market', markDone: false };
  }
  const sentToday = (counters.markets[market] || 0);
  if (sentToday >= ctx.dailyCap) return { action: 'skipped', reason: 'cap-reached', markDone: false, stopRun: true };
  if (ctx.sentThisRun >= runLimit) return { action: 'skipped', reason: 'run-limit', markDone: false, stopRun: true };
  // 10. Send (live) or log (dry-run).
  if (dryRun) {
    return { action: 'dry-run', reason: null, body, days, market };
  }
  let sent;
  try {
    sent = await sendSmsImpl()({ to: rec.phone, body, market });
  } catch (e) {
    return { action: 'error', reason: 'send-error', error: String((e && e.message) || e), markDone: false, stopRun: true };
  }
  if (!sent || !sent.id) {
    return { action: 'error', reason: 'send-error', error: 'Telnyx accepted the send but returned no message id — not marked sent, will retry', markDone: false, stopRun: true };
  }
  return { action: 'sent', reason: null, body, days, market, messageId: sent.id, from: sent.from || null };
}

async function processNurtureCandidate(ctx, key, entry) {
  const { nowMs, stores, dryRun, counters, runLimit } = ctx;
  const rec = await readJson(stores.enroll, key);
  const thread = await readJson(stores.conv, key);

  const dnc = dncCheck(rec, thread);
  if (dnc.dnc) {
    if (dnc.unverified) return { action: 'skipped', reason: 'unverified-dnd', markDone: false };
    return { action: 'skipped', reason: 'dnc', markDone: true };
  }
  if (hasOptOutInbound(thread)) return { action: 'skipped', reason: 'opted-out', markDone: true };
  const taggedAt = Number(entry.tagged_at_ms || 0);
  const lastIn = lastInboundMs(thread);
  if (lastIn != null && taggedAt && lastIn > taggedAt) {
    return { action: 'skipped', reason: 'reengaged', markDone: true };
  }
  const opps = await loadOppsForKey(stores.opp, key);
  for (const opp of opps) {
    const stage = blockingStageOf(opp);
    if (stage) return { action: 'skipped', reason: 'pipeline:' + stage, markDone: true };
  }
  if (blockedByDeal(ctx, key, rec)) return { action: 'skipped', reason: 'pipeline:under-contract-or-closed', markDone: true };
  const appts = await loadApptsForKey(stores.appt, key, nowMs);
  if (appts.length) return { action: 'skipped', reason: 'booked', markDone: true };
  if (lowerTags(rec.tags).includes('listed')) {
    return { action: 'skipped', reason: 'listed', markDone: true };
  }
  if (!nurtureDue(entry, nowMs)) return { action: 'skipped', reason: 'not-due', markDone: false };
  const body = renderNurture(contactFacts(rec));
  if (hasOutboundBodyVariant(thread, body)) {
    return { action: 'skipped', reason: 'already-sent', markDone: true };
  }
  const market = String((rec && rec.market) || (thread && thread.market) || '').toLowerCase();
  if (!market) return { action: 'skipped', reason: 'no-market', markDone: false };
  if (cfg.isInactiveMarket && cfg.isInactiveMarket(market)) {
    return { action: 'skipped', reason: 'inactive-market', markDone: false };
  }
  if ((counters.markets[market] || 0) >= ctx.dailyCap) {
    return { action: 'skipped', reason: 'cap-reached', markDone: false, stopRun: true };
  }
  if (ctx.sentThisRun >= runLimit) return { action: 'skipped', reason: 'run-limit', markDone: false, stopRun: true };
  if (dryRun) {
    return { action: 'dry-run', reason: null, body, days: NURTURE_DAYS, market };
  }
  let sent;
  try {
    sent = await sendSmsImpl()({ to: rec.phone, body, market });
  } catch (e) {
    return { action: 'error', reason: 'send-error', error: String((e && e.message) || e), markDone: false, stopRun: true };
  }
  if (!sent || !sent.id) {
    return { action: 'error', reason: 'send-error', error: 'Telnyx accepted the send but returned no message id — not marked sent, will retry', markDone: false, stopRun: true };
  }
  return { action: 'sent', reason: null, body, days: NURTURE_DAYS, market, messageId: sent.id, from: sent.from || null };
}

// Append a sent message to the CC conversation thread, same shape
// cc-conversations-api's send action writes (dir 'out', status
// 'queued' — the Telnyx webhook advances it).
async function appendOutbound(convStore, key, rec, thread, result) {
  const t = thread || { phone: rec.phone, key, name: (rec && rec.name) || '', market: (rec && rec.market) || '', unread: 0, updatedAt: 0, messages: [] };
  if (!Array.isArray(t.messages)) t.messages = [];
  t.messages.push({
    id: result.messageId,
    dir: 'out',
    body: result.body,
    status: 'queued',
    at: Date.now(),
    from: result.from || '',
    to: rec.phone,
    kind: 'revival-nurture', // KPI/audit attribution (Dec 18, 2026)
  });
  t.updatedAt = Date.now();
  await writeJson(convStore, key, t);
  return t;
}

// ---- run one sequence ----
async function runSequence(ctx, sequence) {
  const { stateStore, nowMs } = ctx;
  const isRevival = sequence === 'revival';
  const state = isRevival ? ctx.state.revival : ctx.state.nurture;
  const entries = isRevival ? state.queue : state.tagged;
  const keys = Object.keys(entries).sort((a, b) => {
    const ta = Number((entries[a] && (entries[a].quiet_since_ms || entries[a].tagged_at_ms || entries[a].added_at_ms)) || 0);
    const tb = Number((entries[b] && (entries[b].quiet_since_ms || entries[b].tagged_at_ms || entries[b].added_at_ms)) || 0);
    return ta - tb;
  });
  const out = { sequence, considered: 0, sent: [], dryRun: [], skipped: [], errors: [] };

  for (const key of keys) {
    const entry = entries[key];
    if (!entry || typeof entry !== 'object') continue;
    if (isRevival ? entry.done === true : entry.sent === true) continue;
    out.considered += 1;
    const res = isRevival
      ? await processRevivalCandidate(ctx, key, entry)
      : await processNurtureCandidate(ctx, key, entry);

    if (res.action === 'skipped') {
      out.skipped.push({ key, reason: res.reason });
      if (res.markDone && !ctx.dryRun) {
        if (isRevival) {
          if (res.markDone === 'step') {
            const steps = Array.isArray(entry.steps_sent) ? entry.steps_sent : [];
            if (!steps.includes(res.days)) steps.push(res.days);
            entry.steps_sent = steps;
            entry.last_step_sent_ms = nowMs;
            if (steps.length >= REVIVAL_STEPS.length) entry.done = true;
          } else {
            entry.done = true;
            entry.skip_reason = res.reason;
          }
        } else {
          entry.sent = true;
          entry.skip_reason = res.reason;
        }
        await writeJson(stateStore, isRevival ? REVIVAL_QUEUE_KEY : NURTURE_TAGGED_KEY, state);
      }
      if (res.stopRun) { out.stopped = res.reason; break; }
      continue;
    }
    if (res.action === 'dry-run') {
      out.dryRun.push({ key, days: res.days, market: res.market, body: res.body });
      continue;
    }
    if (res.action === 'error') {
      out.errors.push({ key, reason: res.reason, error: res.error });
      out.stopped = res.reason;
      break;
    }
    // sent (live only — dry-run never reaches here)
    ctx.sentThisRun += 1;
    ctx.counters.markets[res.market] = (ctx.counters.markets[res.market] || 0) + 1;
    const rec = await readJson(ctx.stores.enroll, key);
    const thread = await readJson(ctx.stores.conv, key);
    await appendOutbound(ctx.stores.conv, key, rec, thread, res);
    if (isRevival) {
      const steps = Array.isArray(entry.steps_sent) ? entry.steps_sent : [];
      if (!steps.includes(res.days)) steps.push(res.days);
      entry.steps_sent = steps;
      entry.last_step_sent_ms = nowMs;
      if (steps.length >= REVIVAL_STEPS.length) entry.done = true;
    } else {
      entry.sent = true;
      entry.sent_at_ms = nowMs;
    }
    await writeJson(stateStore, isRevival ? REVIVAL_QUEUE_KEY : NURTURE_TAGGED_KEY, state);
    await writeJson(stateStore, counterKey(nowMs), ctx.counters);
    out.sent.push({ key, days: res.days, market: res.market, messageId: res.messageId, body: res.body });
  }
  return out;
}

// ---- handler ----
async function handle(event, depsIn = {}) {
  const env = depsIn.env || readEnv();
  if (depsIn.sendSms) deps.sendSms = depsIn.sendSms;
  if (depsIn.storeFactory) deps.storeFactory = depsIn.storeFactory;
  if (event.httpMethod === 'OPTIONS') return { statusCode: 204, headers: JSON_HEADERS, body: '' };
  if (!isAdmin(event)) return unauth(); /* raw-401 before storage */
  const now = depsIn.now ? depsIn.now() : new Date();
  const nowMs = now instanceof Date ? now.getTime() : Number(now);
  const storeFactory = depsIn.storeFactory || null;
  const stores = {
    state: null, enroll: null, conv: null, opp: null, appt: null,
  };
  const getStore = (name) => {
    if (storeFactory) return storeFactory(name);
    return makeStore(name, event);
  };
  stores.state = getStore(STATE_STORE);
  stores.enroll = getStore(ENROLL_STORE);
  stores.conv = getStore(CONV_STORE);
  stores.opp = getStore(OPP_STORE);
  stores.appt = getStore(APPT_STORE);

  if (event.httpMethod === 'OPTIONS') return { statusCode: 204, headers: JSON_HEADERS, body: '' };
  if (!isAdmin(event)) return unauth();

  const qs = event.queryStringParameters || {};

  if (event.httpMethod === 'GET' && qs.action === 'status') {
    const state = await loadState(stores.state);
    const counters = await loadCounter(stores.state, nowMs);
    const revivalEntries = Object.values(state.revival.queue);
    const nurtureEntries = Object.values(state.nurture.tagged);
    return ok({
      kind: 'revival-nurture',
      mode: env.mode,
      testMode: env.mode !== 'live',
      windowOpen: windowOpen(nowMs),
      window: cfg.WAIT_WINDOW || { days: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'], start: '11:00', end: '17:00' },
      dailyCapPerMarket: env.dailyCapPerMarket,
      sentToday: counters.markets,
      revival: {
        total: revivalEntries.length,
        done: revivalEntries.filter((e) => e.done).length,
        dueNow: revivalEntries.filter((e) => !e.done && dueRevivalStep(e, nowMs) != null).length,
      },
      nurture: {
        total: nurtureEntries.length,
        done: nurtureEntries.filter((e) => e.sent).length,
        dueNow: nurtureEntries.filter((e) => nurtureDue(e, nowMs)).length,
      },
    });
  }

  if (event.httpMethod !== 'POST') return bad('Method not allowed.');

  let body = {};
  try { body = JSON.parse(event.body || '{}'); } catch (e) { return bad('Invalid JSON body.'); }
  const action = String(body.action || qs.action || 'run').toLowerCase();

  // ---- enqueue: add one lead to a sequence queue ----
  if (action === 'enqueue') {
    const sequence = String(body.sequence || '').toLowerCase();
    if (sequence !== 'revival' && sequence !== 'nurture') return bad('sequence must be revival or nurture.');
    let key;
    try { key = lib.phoneKey(body.phone || ''); } catch (e) { return bad('Invalid phone: ' + String(body.phone || '')); }
    const state = await loadState(stores.state);
    const store = stateStoreFor(sequence, state);
    const storeKey = sequence === 'revival' ? REVIVAL_QUEUE_KEY : NURTURE_TAGGED_KEY;
    const existing = store[sequence === 'revival' ? 'queue' : 'tagged'][key];
    if (existing) return ok({ ok: true, key, sequence, alreadyPresent: true });
    const entry = {
      phone: lib.toE164(body.phone),
      market: String(body.market || '').toLowerCase() || undefined,
      firstName: body.firstName || undefined,
      address1: body.address1 || undefined,
      city: body.city || undefined,
    };
    if (sequence === 'revival') {
      entry.quiet_since_ms = Number(body.quiet_since_ms || body.added_at_ms || nowMs);
      entry.added_at_ms = Number(body.added_at_ms || nowMs);
      entry.steps_sent = [];
      entry.last_step_sent_ms = null;
      entry.done = false;
    } else {
      entry.tagged_at_ms = Number(body.tagged_at_ms || nowMs);
      entry.conversation_id = body.conversation_id || undefined;
      entry.sent = false;
    }
    store[sequence === 'revival' ? 'queue' : 'tagged'][key] = entry;
    await writeJson(stores.state, storeKey, store);
    return ok({ ok: true, key, sequence, alreadyPresent: false, entry });
  }

  // ---- seed: one-time merge of a Python state file ----
  // Entries are keyed by phone in the CC store. Python keys are HL
  // contact ids — an entry is accepted only when it carries a phone
  // (entry.phone). Entries already present are never overwritten.
  if (action === 'seed') {
    const sequence = String(body.sequence || '').toLowerCase();
    if (sequence !== 'revival' && sequence !== 'nurture') return bad('sequence must be revival or nurture.');
    const incoming = body.state || {};
    const bucket = sequence === 'revival' ? (incoming.queue || {}) : (incoming.tagged || {});
    const state = await loadState(stores.state);
    const store = stateStoreFor(sequence, state);
    const storeKey = sequence === 'revival' ? REVIVAL_QUEUE_KEY : NURTURE_TAGGED_KEY;
    const target = store[sequence === 'revival' ? 'queue' : 'tagged'];
    let added = 0, alreadyPresent = 0;
    const rejected = [];
    for (const [oldKey, entry] of Object.entries(bucket)) {
      if (!entry || typeof entry !== 'object') { rejected.push({ key: oldKey, reason: 'not-an-object' }); continue; }
      if (entry.sent === true || entry.done === true) { alreadyPresent += 1; continue; } // history only — nothing to send
      let key = null;
      try { key = entry.phone ? lib.phoneKey(entry.phone) : null; } catch (e) { key = null; }
      if (!key) { rejected.push({ key: oldKey, reason: 'no-phone-key' }); continue; }
      if (target[key]) { alreadyPresent += 1; continue; }
      target[key] = { ...entry, phone: lib.toE164(entry.phone) };
      added += 1;
    }
    await writeJson(stores.state, storeKey, store);
    return ok({ ok: true, sequence, added, alreadyPresent, rejected });
  }

  if (action !== 'run') return bad('Unknown action: ' + action);
  if (body.confirm !== true) return bad('confirm:true is required — the send gate. Nothing was sent.');

  const sequence = String(body.sequence || 'both').toLowerCase();
  if (!['revival', 'nurture', 'both'].includes(sequence)) return bad('sequence must be revival, nurture, or both.');
  const limit = Math.min(Math.max(parseInt(String(body.limit || ''), 10) || DEFAULT_RUN_LIMIT, 1), MAX_RUN_LIMIT);
  // Dry-run wins over live: test mode OR explicit body dryRun.
  const dryRun = env.mode !== 'live' || body.dryRun === true;

  // Outside the send window the run is a no-op (same as the engine's
  // window-closed tick): due candidates stay due for the next run.
  if (!windowOpen(nowMs)) {
    const state = await loadState(stores.state);
    const counters = await loadCounter(stores.state, nowMs);
    return ok({
      mode: env.mode, testMode: env.mode !== 'live', dryRun,
      sequence, action: 'window-closed',
      window: cfg.WAIT_WINDOW || { days: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'], start: '11:00', end: '17:00' },
      nowEt: etDateString(nowMs) + ' ' + JSON.stringify(etParts(nowMs)),
      sentToday: counters.markets,
      revivalDue: Object.values(state.revival.queue).filter((e) => !e.done && dueRevivalStep(e, nowMs) != null).length,
      nurtureDue: Object.values(state.nurture.tagged).filter((e) => nurtureDue(e, nowMs)).length,
      note: 'Outside the Mon–Sat 11:00–17:00 ET send window — nothing sent, nothing queued, due candidates stay due.',
    });
  }

  const state = await loadState(stores.state);
  const counters = await loadCounter(stores.state, nowMs);
  let blocking;
  try {
    blocking = await require('./cc-pipeline-api').blockingDeals(event, getStore);
  } catch (e) {
    return json(503, { error: 'Signed/closed guard unreadable — nothing was sent.', detail: String((e && e.message) || e).slice(0, 150) });
  }
  const ctx = {
    nowMs, stores, stateStore: stores.state, state, counters, blocking,
    dryRun, dailyCap: env.dailyCapPerMarket, sentThisRun: 0, runLimit: limit,
  };
  const results = [];
  if (sequence === 'revival' || sequence === 'both') results.push(await runSequence(ctx, 'revival'));
  if (sequence === 'nurture' || sequence === 'both') results.push(await runSequence(ctx, 'nurture'));

  const sent = results.flatMap((r) => r.sent);
  const dry = results.flatMap((r) => r.dryRun);
  const skipped = results.flatMap((r) => r.skipped);
  const errors = results.flatMap((r) => r.errors);
  return ok({
    mode: env.mode, testMode: env.mode !== 'live', dryRun,
    sequence,
    sendsRequested: results.reduce((n, r) => n + r.considered, 0),
    sent: sent.map((s) => ({ key: s.key, days: s.days, market: s.market, messageId: s.messageId })),
    dryRunSends: dry.map((s) => ({ key: s.key, days: s.days, market: s.market, body: s.body })),
    skipped,
    errors,
    stopped: results.map((r) => r.stopped).filter(Boolean),
    sentToday: counters.markets,
    summary: {
      sends: sent.length,
      dryRun: dry.length,
      skipped: skipped.length,
      errors: errors.length,
      note: dryRun
        ? `TEST MODE — ${dry.length} message(s) rendered and validated, nothing sent via Telnyx.`
        : `${sent.length} revival/nurture SMS sent via Telnyx.`,
    },
  });
}

function stateStoreFor(sequence, state) {
  return sequence === 'revival' ? state.revival : state.nurture;
}

exports.handler = async (event) => {
  try {
    return await handle(event, {});
  } catch (e) {
    return json(500, { error: 'Unexpected error — nothing was sent.' });
  }
};

exports._test = {
  handle, readEnv, windowOpen, etDateString, etParts,
  renderRevival, renderNurture, contactFacts, optOutKeyword,
  lastInboundMs, hasOptOutInbound, hasOutboundBody, dncCheck,
  blockingStageOf, dueRevivalStep, nurtureDue, REVIVAL_STEPS,
  NURTURE_TEMPLATE, NURTURE_DAYS, DAILY_CAP_PER_MARKET,
  BLOCKING_STAGE_SUBSTRINGS, STAGE_ID_TO_NAME,
  setStoreFactory(fn) { deps.storeFactory = fn || null; },
  setSendSms(fn) { deps.sendSms = fn || null; },
};
