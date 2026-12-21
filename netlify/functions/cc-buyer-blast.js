// netlify/functions/cc-buyer-blast.js
// BUYER-BLAST send engine for the Command Center (F-6, Nov 30, 2026).
//
// Troy, Nov 30, 2026: from here onward everything runs through the
// Command Center — HighLevel is retired as a send path. Buyer blasts
// existed ONLY in HighLevel; the bodies are browser-only in HL and its
// endpoint 403s, so there is nothing to rewire — this is a CC-native
// build. The CC already matches buyers (buyer-match.js) but had no
// blast send; the dashboard Buyer Blast tab only drafted a message and
// staged a phone list for manual send from the CRM. This function is
// the send engine that tab was missing.
//
// CHANNELS (selectable by `channel`: 'sms' | 'email' | 'both'):
//   SMS   — Telnyx, via the same telnyx-lib.sendSms the CC workflow
//           engine uses (same "Seller Outreach" messaging profile,
//           A2P CAY6B5F). The send-from number is the deal market's
//           DEDICATED buyer-blast number (telnyx-lib
//           BUYER_BLAST_SENDERS) when one exists; otherwise the
//           market's SENDER_POOLS round-robin. Buyer-blast numbers
//           are their own set — never the seller pools (Nov 16 rule:
//           never burn the seller numbers' reputation).
//   Email — Mailgun Messages API, same sender identity as the LOI
//           lane (Direct Property Buyers <offers@mail.directpropertybuyersllc.com>,
//           domain mail.directpropertybuyersllc.com).
//
// BUYER RULES (hard — these are buyers, not sellers):
//   * NO phone number of Troy's ever appears in buyer-facing copy
//     (Troy, Dec 5, 2026: "I don't want to see my phone number in
//     there"). Buyers just reply INTERESTED to the text itself —
//     the blast number they reply to forwards to Troy. Google Voice
//     (860) 452-6497 is SELLERS ONLY and must never appear in a
//     blast — the renderers assert this, and the regression suite
//     checks every rendered body for it. (203) 565-7810 stays
//     Troy's buyers-only inbound number for call forwarding only;
//     it is never printed in a buyer text or email.
//   * NO home address anywhere (Troy's 208 Burgundy Hill Ln never
//     appears — asserted in the suite).
//   * The ASSIGNMENT FEE is NEVER shown to buyers (Troy, Dec 5,
//     2026: "You don't put the assignment fee when you sending
//     this off to a buyer" — this reverses the Nov 14 disclosure
//     rule for buyer-facing text). The request must still carry
//     `deal.assignmentFee` — a positive dollar figure, required
//     internally for deal economics and the assignment agreement.
//     A missing fee refuses the run (400); a fee is never invented.
//     MAO and LAO are internal only and are NEVER printed (same
//     rule as the deal rooms: MAO stays private).
//   * Copy shape follows the dashboard's existing draft
//     (index.html bbDraftMessage): OFF-MARKET DEAL header, specs,
//     asking price, ARV, deal-room link, reply INTERESTED.
//   * ARV GATE (r13 E/F/G): a client/stored/manual ARV is never
//     printed to buyers. deal.arv survives only when the server
//     re-derives stampable approved ARV evidence for the address
//     (cc-offer-loi verifyOffer, exact3 + listing not-found) and it
//     matches exactly; otherwise the ARV is stripped from copy and
//     the run is labeled arvGate:'screen-arv-withheld'. The asking
//     price (Troy's deal price) is unchanged.
//
// SAFETY (same posture as cc-email-loi-send.js):
//   1. BLAST_MODE comes ONLY from the Netlify env var (default
//      'test'). The request body can NEVER flip test -> live.
//      Dry-run (the default) validates everything, renders both
//      bodies, plans recipients, logs a dry-run entry — and sends
//      NOTHING. Live additionally needs confirm:true.
//   2. DND / OPT-OUT — FAIL CLOSED. SMS goes only to a CONFIRMED
//      mobile (phone type mobile, case-insensitive) whose `dnc` flag
//      is explicitly false. A phone with dnc === true is skipped; a
//      phone whose dnc status is UNKNOWN (missing / not a boolean)
//      is skipped too — an unknown status is never treated as
//      cleared. Buyer-level dnd === true or a 'dnc' tag skips both
//      channels. Email needs `emailDnd === false` explicitly —
//      buyer-match output carries no email DND status, so a buyer
//      with unknown email DND is skipped on the email channel until
//      the caller verifies it.
//   3. DEDUPE — same buyer + same deal + same channel = ONE blast.
//      Keyed in the Blobs log store (`sent/<hash>.json`). A dry-run
//      NEVER writes a dedupe record: Troy previews (dry-run) then
//      fires (live) the same blast — the preview must not block the
//      live send. Only a LIVE send writes the record, and a second
//      live run of the same buyer+deal is refused as a duplicate.
//   4. CAPS — per-run cap (env CC_BUYER_BLAST_RUN_CAP, default 100
//      = buyer-match's own result cap) and a daily cap of 300 sends
//      per market per day (env CC_BUYER_BLAST_DAILY_CAP, default
//      300), counted from LIVE sends in the log store. Enforced
//      identically in dry-run and live, so a dry-run proves the cap.
//   5. SEND WINDOW — Mon–Sat 11:00–17:00 America/New_York, the same
//      window as the seller workflow engine. Live sends outside it
//      are refused (409). A dry-run still plans and reports
//      `windowOpen: false` so the preview is honest about it.
//   6. EMAIL FAILS CLOSED WITHOUT THE MAILGUN KEY. In live mode the
//      email channel pre-checks MAILGUN_API_KEY before anything
//      sends; a missing key is a loud 503 'MAILGUN_API_KEY missing'
//      (never a silent skip). Troy pastes the key himself in Netlify
//      (same step as the LOI lane) — this function only READS it.
//      SMS fails closed the same way: a missing TELNYX_API_KEY, or
//      an empty sender pool for the deal market, is a 503 before any
//      send. Carolina (252, Nov 25), Indianapolis (317, Dec 1) and
//      Alabama (205, Dec 3) have sender pools; Kansas City /
//      Cleveland / Florida pools are empty until Troy buys those
//      numbers, so SMS blasts there are refused until then. The
//      email channel works for any market once the Mailgun key
//      exists.
//   7. Every attempt (sent / dry-run / skipped / failed) is logged
//      to the Blobs store `cc-buyer-blast-log` — run record under
//      `runs/<runId>.json`, dedupe records under `sent/<hash>.json`,
//      daily counters under `counter-<ET date>-<market>.json`.
//   8. TEST SEND — a test-number send is a REAL send that bypasses
//      BLAST_MODE, so it is fenced hard: admin auth only, exactly ONE
//      E.164 number, SMS only, no buyers array honored, never
//      combined with a full-list send, never deduped, never counted.
//      The test recipient is Troy's own test number — never a buyer.
//
// MARKETS — the SMS channel only accepts the Telnyx markets
// (indianapolis, carolina, kansascity, cleveland, florida, alabama).
// The dashboard blast tab also lists jacksonville and dayton: dayton
// has no Telnyx sender pool yet, so an SMS blast for it is refused
// with market_unsupported until numbers are bought. jacksonville is
// an alias for florida (Dec 11, 2026 — 904-561-1969 purchased; the
// tab sends marketKey 'jacksonville', canonicalMarket() below folds
// it to 'florida' on the way in, so both 'send' and the single-send
// actions accept it). Email blasts accept any market string.
//
// Endpoints:
//   GET  ?action=status[&market=<id>] -> { mode, mailgunKeySet,
//     telnyxKeySet, dailyCap, runCap, windowOpen, sender,
//     buyerCallback, marketsWithSenders, sentToday }
//   POST { action:'send', confirm:true, channel:'sms'|'email'|'both',
//     deal:{ address, city, state, zip, price, arv?, mao?, lao?,
//       assignmentFee, beds?, baths?, sqft?, propType?, notes?,
//       roomLink?, photoUrl?, market, dealId? },
//     buyers:[ buyer-match-shaped buyer, ... ] } ->
//     { mode, testMode, runId, planned, sent, skipped, failed, summary }
//   POST { action:'send-test', confirm:true, testNumber:'(860) 452-6497',
//     deal:{ ...same shape as 'send'... } } ->
//     { testSend:true, testOnly:true, to:'+18604526497', runId, sent:[...], summary }
//     TEST SEND (Dec 5, 2026 — Troy: a test-number option so a test
//     blast goes ONLY to his number): one REAL SMS/MMS to exactly one
//     number, bypassing BLAST_MODE (that is the point — in test mode a
//     full send dry-runs, so Troy could never see the buyer view on
//     his phone). Same rendered body, same room photo as MMS, same
//     market send-from number, same room link. The buyers[] array is
//     IGNORED ENTIRELY — never read, never sent to. No dedupe record,
//     no cap counting, no send-window check. Logged as a test run
//     (runs/bb-test-*.json, testOnly:true). testNumber combined with a
//     full-list 'send' is refused outright.
//
// PHOTO-FIRST MMS (Dec 4, 2026 — Troy: the blast text itself carries
// the HOUSE PHOTO, like InvestorLift): pass deal.photoUrl, the ABSOLUTE
// public URL of the deal room's cover photo (the real house — never
// stock/placeholder, never another house's photo; the dashboard picks
// the room's cover photo, or first photo, and sends nothing when the
// room has no photo). The URL goes out as Telnyx media_urls, so the
// buyer sees the house in the text without clicking. The photo is
// OPTIONAL — a blast without one still sends as plain SMS — but the
// dashboard shows a loud no-photo state so Troy never sends a
// photo-less blast by accident. A malformed photoUrl is a 400 before
// anything sends; the email channel ignores it (the email already
// links the room, which carries the full gallery).
'use strict';

const crypto = require('crypto');
const https = require('https');

let blobs = null;
try {
  blobs = require('@netlify/blobs');
} catch (e) {
  blobs = null; // local / test env without node_modules: log write skipped
}

const telnyx = require('./telnyx-lib');
const loiTpl = require('./cc-email-loi-template.js');
const { money } = require('./mail-loi-template.js');

const LOG_STORE = 'cc-buyer-blast-log';
const COOKIE_NAME = 'lm_auth';

// Buyers reach Troy DIRECTLY on his buyers-only number — never Sam,
// never Google Voice (GV is sellers only). The renderers never emit
// the GV number; the suite asserts its absence from every body.
const BUYER_PHONE = '(203) 565-7810';
const BUYER_PHONE_DIGITS = '12035657810';
const SELLER_GV_PHONE = '(860) 452-6497'; // forbidden in blast copy

const SENDER_NAME = loiTpl.SENDER_NAME;
const SENDER_EMAIL = loiTpl.SENDER_EMAIL;
const SENDING_DOMAIN = loiTpl.SENDING_DOMAIN;

const TELNYX_MARKETS = ['indianapolis', 'carolina', 'kansascity', 'cleveland', 'florida', 'alabama'];
// Dashboard market keys that fold onto a Telnyx market. The Buyer
// Blast tab sends deal.marketKey 'jacksonville' for Jacksonville
// deals; the server only knows 'florida' (the 904 pool). Fold it on
// the way in so a Jacksonville blast / single send never 409s on a
// key mismatch. Dayton has no alias — no numbers bought there.
const MARKET_ALIASES = { jacksonville: 'florida' };
function canonicalMarket(m) {
  const k = String(m || '').trim().toLowerCase();
  return MARKET_ALIASES[k] || k;
}
const DEFAULT_DAILY_CAP = 300; // per market per day, same as the seller engine
const DEFAULT_RUN_CAP = 100;   // per run, same as buyer-match's result cap
// Live sends run in chunks of this size (Dec 5, 2026 — silent-hang fix).
// Sequential sends made a full-list run take 60s+ and die at the
// Netlify timeout with no result shown; 10 concurrent Telnyx/Mailgun
// calls keep a 100-buyer run inside a few seconds.
const SEND_CONCURRENCY = 10;
const SEND_WINDOW = { days: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'], start: '11:00', end: '17:00' };

const JSON_HEADERS = {
  'Content-Type': 'application/json',
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  'Cache-Control': 'no-store',
};
function json(status, obj) {
  return { statusCode: status, headers: JSON_HEADERS, body: JSON.stringify(obj) };
}
const ok = (obj) => json(200, obj);
const bad = (msg) => json(400, { error: msg });
const unauth = () => json(401, { error: 'Not signed in — open the dashboard and sign in first.' });
const unavailable = (msg) => json(503, { error: msg });

// ---- admin auth (same HMAC as cc-email-loi-send.js / mail-loi.js) ----
// Dashboard UI: lm_auth cookie or Bearer vs GATE_SECRET /
// DASHBOARD_PASSWORD. Agent/cron callers: Bearer vs the scoped runner
// secret CC_BUYER_BLAST_RUNNER_SECRET (Netlify env only, never in
// code). The runner secret is NOT the dashboard password and cannot
// sign a browser session; it only authorizes this function.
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
  const cookie = getCookie(headers.cookie || headers.Cookie || '', COOKIE_NAME);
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
  const runner = (process.env.CC_BUYER_BLAST_RUNNER_SECRET || '').trim();
  if (runner && bearerValid(event, runner)) return true;
  return false;
}

// ---- env ----
function readEnv() {
  const mode = (process.env.BLAST_MODE || 'test').toLowerCase().trim();
  const dailyCap = parseInt(String(process.env.CC_BUYER_BLAST_DAILY_CAP || ''), 10);
  const runCap = parseInt(String(process.env.CC_BUYER_BLAST_RUN_CAP || ''), 10);
  return {
    mode: mode === 'live' ? 'live' : 'test',
    mailgunKey: process.env.MAILGUN_API_KEY || '',
    mailgunDomain: (process.env.MAILGUN_DOMAIN || '').trim() || SENDING_DOMAIN,
    mailgunBase: (process.env.MAILGUN_API_BASE || '').trim() || 'https://api.mailgun.net/v3',
    telnyxKey: process.env.TELNYX_API_KEY || '',
    dailyCap: Number.isFinite(dailyCap) && dailyCap > 0 ? dailyCap : DEFAULT_DAILY_CAP,
    runCap: Number.isFinite(runCap) && runCap > 0 ? runCap : DEFAULT_RUN_CAP,
  };
}

// ---- time helpers (America/New_York, the HL account timezone) ----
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
  return { weekday: parts.weekday, hour: parseInt(parts.hour, 10) % 24, minute: parseInt(parts.minute, 10) };
}
function windowOpen(ts) {
  const p = etParts(ts);
  if (!SEND_WINDOW.days.includes(p.weekday)) return false;
  const [sh, sm] = SEND_WINDOW.start.split(':').map(Number);
  const [eh, em] = SEND_WINDOW.end.split(':').map(Number);
  const mins = p.hour * 60 + p.minute;
  return mins >= sh * 60 + sm && mins < eh * 60 + em;
}

// ---- pure core (exported for the fixture regression suite) ----
function cleanStr(v, max) {
  const s = String(v == null ? '' : v).trim();
  return s.length > max ? s.slice(0, max) : s;
}
function digits10(v) {
  const d = String(v == null ? '' : v).replace(/\D/g, '');
  return d.length === 11 && d.startsWith('1') ? d.slice(1) : d;
}
function validEmail(e) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(e || '').trim());
}
function normEmail(e) {
  return String(e || '').trim().toLowerCase();
}
function normDealKey(deal) {
  if (deal && deal.dealId) return 'id:' + String(deal.dealId).trim().toLowerCase();
  const d = deal || {};
  return 'addr:' + String(d.address || '').trim().toLowerCase().replace(/\s+/g, ' ')
    + '|' + String(d.city || '').trim().toLowerCase()
    + '|' + String(d.state || '').trim().toUpperCase()
    + '|' + String(d.zip || '').replace(/\D/g, '').slice(0, 5);
}
function dedupeKey({ channel, buyerKey, dealKey }) {
  return crypto.createHash('sha256')
    .update(`buyer-blast|${channel}|${buyerKey}|${dealKey}`)
    .digest('hex').slice(0, 32);
}
function buyerTags(b) {
  return Array.isArray(b && b.tags) ? b.tags.map((t) => String(t).toLowerCase()) : []; // Dec 20 sweep: was b.map — any tagged buyer crashed the blast plan
}
function buyerOptedOut(b) {
  if (!b) return true; // no buyer record at all: fail closed
  if (b.dnd === true) return true;
  if (buyerTags(b).includes('dnc')) return true;
  return false;
}
// Confirmed mobile, per the dashboard's own rule (bbMobilePhone):
// type mobile (any case), DND flag explicitly false. A phone whose
// dnc status is UNKNOWN is not a confirmed mobile — fail closed.
// Dec 20, 2026 elite sweep C: NO buyer blast without opt-in (Troy
// rule — call instead; "send me the info" permits that one-to-one
// text via send-requested, which does not use these selectors).
// The blast engine previously checked only DND/DNC, so flipping
// BLAST_MODE=live would have texted the whole matched list with
// zero opt-ins on record. Opt-in must be explicit on the buyer
// record (smsOptIn / emailOptIn true, or an opt-in tag).
function consentObjEarly(b, channel) {
  if (!b || typeof b !== 'object') return null;
  for (const o of [b[channel + 'Consent'], b.consent, b.optIn, b[channel + 'OptInRecord']]) {
    if (o && typeof o === 'object' && (o[channel] === true || o.optedIn === true || o.consented === true)) return o;
  }
  return null;
}
function buyerSmsOptedIn(b) {
  if (!b) return false;
  if (b.smsOptIn === true || b.smsOptedIn === true) return true;
  if (consentObjEarly(b, 'sms')) return true;
  const tags = buyerTags(b);
  return tags.includes('sms-opt-in') || tags.includes('buyer-opt-in') || tags.includes('opted-in');
}
function buyerEmailOptedIn(b) {
  if (!b) return false;
  if (b.emailOptIn === true || b.emailOptedIn === true) return true;
  if (consentObjEarly(b, 'email')) return true;
  const tags = buyerTags(b);
  return tags.includes('email-opt-in') || tags.includes('buyer-opt-in') || tags.includes('opted-in');
}
// Visible opt-in record (Dec 20, 2026 final-elite r2): the panel must
// show per-buyer opt-in status + source/date where the record carries
// them, and honest 'no opt-in on file — excluded' where it does not.
// Source/date are read ONLY from explicit fields / a consent object
// (buyer-optin record shape consent:{sms:true,source,timestamp}) —
// never invented. Mirror of assets/cc-buyer-blast-optin.js optInStatus.
function consentObj(b, channel) { return consentObjEarly(b, channel); }
function buyerOptInInfo(b, channel) {
  channel = channel === 'email' ? 'email' : 'sms';
  const optedOut = !!b && (buyerOptedOut(b) || (channel === 'sms' ? !!(b && b.smsDnd === true) : !!(b && b.emailDnd === true))
    || !!(b && b.suppression && b.suppression.stopped));
  if (optedOut) return { optedIn: false, status: 'opted-out', source: '', date: '', label: 'opted out / DND — excluded' };
  const optedIn = channel === 'sms' ? buyerSmsOptedIn(b) : buyerEmailOptedIn(b);
  if (!optedIn) return { optedIn: false, status: 'no-opt-in', source: '', date: '', label: 'no opt-in on file — excluded' };
  const c = consentObj(b, channel) || {};
  const pick = (keys, obj) => { for (const k of keys) { const v = String((obj && obj[k]) || '').trim(); if (v) return v.slice(0, 120); } return ''; };
  const source = pick([channel + 'OptInSource', 'optInSource', 'consentSource', channel + 'ConsentSource'], b) || pick(['source'], c);
  const date = pick([channel + 'OptInDate', channel + 'OptInAt', 'optInDate', 'optInAt', 'consentDate', 'consentAt'], b) || pick(['timestamp', 'date', 'at'], c);
  return { optedIn: true, status: 'opted-in', source, date,
    label: 'opted in' + (source ? ' · source: ' + source : ' · source not on file') + (date ? ' · ' + date : ' · date not on file') };
}
function selectSmsPhone(b) {
  if (!buyerSmsOptedIn(b)) return null;
  if (buyerOptedOut(b)) return null;
  if (b.smsDnd === true) return null;
  const phones = Array.isArray(b.phones) ? b.phones : [];
  for (const p of phones) {
    if (!p || typeof p !== 'object') continue;
    if (!/mobi/i.test(String(p.type || ''))) continue;
    if (p.dnc !== false) continue; // true OR unknown -> not textable
    const digits = digits10(p.phone);
    if (digits.length !== 10) continue;
    return { phone: digits, e164: '+1' + digits };
  }
  return null;
}
// Email needs an explicitly-cleared opt-out status: buyer-match
// output carries no email DND, so `emailDnd` must be exactly false.
// Unknown email DND -> skipped (fail closed).
function selectEmail(b) {
  if (!buyerEmailOptedIn(b)) return null;
  if (buyerOptedOut(b)) return null;
  if (b.emailDnd !== false) return null;
  const emails = Array.isArray(b.emails) ? b.emails : [];
  for (const e of emails) {
    if (validEmail(e)) return normEmail(e);
  }
  return null;
}
function firstNameOf(b) {
  const n = String((b && b.name) || '').trim();
  if (!n) return '';
  return n.split(/\s+/)[0];
}
// Photo-first MMS: the blast photo is the deal room's cover photo —
// the REAL house only. A photoUrl must be a public http(s) URL
// (Telnyx fetches it to attach the MMS); anything else is refused
// before anything sends. Empty / missing = no photo, plain SMS.
function validPhotoUrl(v) {
  const s = String(v == null ? '' : v).trim();
  if (!s) return '';
  if (!/^https?:\/\//i.test(s)) {
    throw new Error('deal.photoUrl must be a public http(s) URL of the real house photo — got: ' + s.slice(0, 80));
  }
  return s;
}

// TEST SEND (Dec 5, 2026 — Troy: a test-number option so a test
// blast goes ONLY to his number, (860) 452-6497): exactly ONE US
// number, E.164 out. Accepts '(860) 452-6497', '860-452-6497',
// '+18604526497'. Refuses anything that could be more than one
// number (commas, semicolons, extra digit runs) or anything that is
// not one 10-digit US number. Throws a plain message; the handler
// turns it into a 400 before anything sends.
function normalizeTestNumber(v) {
  const s = String(v == null ? '' : v).trim();
  if (!s) throw new Error('testNumber is required — one phone number, e.g. (860) 452-6497.');
  if (/[,;]/.test(s)) throw new Error('testNumber must be exactly ONE phone number — multiple numbers are refused.');
  if (/[a-zA-Z]/.test(s)) throw new Error('testNumber must be a phone number, not text — got: ' + s.slice(0, 40));
  const rawDigits = s.replace(/\D/g, '');
  if (!(rawDigits.length === 10 || (rawDigits.length === 11 && rawDigits.startsWith('1')))) {
    throw new Error('testNumber must be exactly ONE phone number — got: ' + s.slice(0, 40));
  }
  const digits = digits10(s);
  if (digits.length !== 10) throw new Error('testNumber must be one 10-digit US phone number — got: ' + s.slice(0, 40));
  return '+1' + digits;
}

// ---- message rendering ----
// Same skeleton as the dashboard draft (bbDraftMessage) plus the ARV.
// NEVER rendered in buyer-facing copy (Troy, Dec 5, 2026): the
// assignment fee, or any phone number of Troy's. MAO / LAO are never
// rendered. The GV number and Troy's home address are never rendered
// — asserted in the suite.
// Dec 20 sweep: deal.notes is free text appended verbatim to buyer
// copy — internal economics typed there (fee, MAO/LAO, seller price,
// Troy's numbers/home) would leak straight to buyers. Fail closed.
function assertBuyerSafeNotes(deal) {
  const notes = String((deal && deal.notes) || '');
  if (!notes) return;
  if (/assignment fee|\bmao\b|\blao\b|\barv\b|after[- ]repair|seller('s)? (contract )?price|our profit|565-7810|452-6497|burgundy hill|\$\s?\d|\b(worth|value|valued)\b[^.]*\d|\d+(\.\d+)?\s?k\b/i.test(notes)) {
    throw new Error('deal.notes contains internal economics or private contact details — never shown to buyers. Remove it and re-run.');
  }
}
// Copy gate, independent of the send gate: buyer copy states an
// ARV (and repairs) ONLY when complete fresh server evidence on
// the deal matches this address/figure/lot/repairs. A bare
// deal.arv — stored, cached, client or forged-flag — renders
// nothing. The handler re-derives evidence before any send; this
// keeps direct renders honest too.
function approvedArvFor(deal) {
  const d = deal || {};
  if (!(Number(d.arv) > 0)) return null;
  const fullAddress = [cleanStr(d.address, 200), cleanStr(d.city, 80),
    [cleanStr(d.state, 4), String(d.zip || '').slice(0, 5)].filter(Boolean).join(' ')]
    .filter(Boolean).join(', ');
  const ok = require('./cc-offer-loi.js').evidenceComplete(d.pricingEvidence, {
    address: fullAddress, arv: Math.round(Number(d.arv)),
    isLot: typeof d.isLot === 'boolean' ? d.isLot : undefined,
    repairs: d.repairs != null ? d.repairs : undefined,
  });
  return ok ? d.pricingEvidence : null;
}
function renderSmsBlast(deal, opts) {
  assertBuyerSafeNotes(deal);
  const d = deal || {};
  const address = cleanStr(d.address, 200);
  if (!address) throw new Error('Blast SMS variable missing: address');
  const price = Math.round(Number(d.price));
  if (!Number.isFinite(price) || price <= 0) throw new Error('Blast SMS variable missing: price');
  // Dec 12, 2026 (Troy): a one-to-one buyer-requested text is NOT gated
  // on the assignment fee. Blast/test paths keep the gate. Fee is never
  // rendered either way.
  if (!(opts && opts.feeOptional)) {
    const fee = Math.round(Number(d.assignmentFee));
    if (!Number.isFinite(fee) || fee <= 0) throw new Error('Blast SMS variable missing: assignmentFee — the assignment fee is required for the deal (assignment agreement) but is never shown to buyers.');
  }
  let loc = [d.city, d.state, d.zip].filter(Boolean).join(' ');
  if (loc && d.city && address.toLowerCase().includes(String(d.city).toLowerCase())) loc = '';
  const specs = [];
  const isLotDeal = d.isLot === true || (d.pricingEvidence && d.pricingEvidence.isLot === true);
  if (isLotDeal) specs.push('Vacant Land');
  else {
    if (d.beds) specs.push(d.beds + 'bd');
    if (d.baths) specs.push(d.baths + 'ba');
    if (d.sqft) specs.push(Number(d.sqft).toLocaleString('en-US') + ' sqft');
    if (d.propType && d.propType !== 'Single Family') specs.push(d.propType);
  }
  let msg = '🏠 OFF-MARKET DEAL: ' + address + (loc ? ', ' + loc : '')
    + (specs.length ? ' — ' + specs.join('/') : '') + '.';
  msg += ' Asking ' + money(price) + '.';
  const approvedEv = approvedArvFor(d);
  if (approvedEv) msg += ' ARV ' + money(approvedEv.arv) + '.';
  const repairs = (approvedEv && d.repairs != null) ? Math.round(Number(approvedEv.repairs)) : NaN;
  if (!isLotDeal && Number.isFinite(repairs) && repairs > 0) msg += ' Est. repairs ' + money(repairs) + '.';
  if (d.notes) msg += ' ' + cleanStr(d.notes, 200);
  if (d.roomLink) msg += ' See photos + details: ' + cleanStr(d.roomLink, 300) + '.';
  msg += ' Reply INTERESTED. — Direct Property Buyers';
  return msg;
}

function subjectFor(deal) {
  return `Off-market deal: ${deal.address} — Asking ${money(deal.price)}`;
}

function renderEmailBlast(deal, buyer) {
  assertBuyerSafeNotes(deal);
  const d = deal || {};
  const address = cleanStr(d.address, 200);
  if (!address) throw new Error('Blast email variable missing: address');
  const price = Math.round(Number(d.price));
  if (!Number.isFinite(price) || price <= 0) throw new Error('Blast email variable missing: price');
  const fee = Math.round(Number(d.assignmentFee));
  if (!Number.isFinite(fee) || fee <= 0) throw new Error('Blast email variable missing: assignmentFee — the assignment fee is required for the deal (assignment agreement) but is never shown to buyers.');
  const name = firstNameOf(buyer) || 'there';
  const loc = [d.city, d.state, d.zip].filter(Boolean).join(' ');
  const specs = [];
  const isLotDeal = d.isLot === true || (d.pricingEvidence && d.pricingEvidence.isLot === true);
  if (isLotDeal) specs.push('Vacant Land');
  else {
    if (d.beds) specs.push(d.beds + 'bd');
    if (d.baths) specs.push(d.baths + 'ba');
    if (d.sqft) specs.push(Number(d.sqft).toLocaleString('en-US') + ' sqft');
    if (d.propType && d.propType !== 'Single Family') specs.push(d.propType);
  }
  const approvedEv = approvedArvFor(d);
  const arvLine = approvedEv
    ? `After-repair value (ARV): ${money(approvedEv.arv)}` : null;

  const text = [
    'Direct Property Buyers — Off-Market Deal',
    '',
    `Hi ${name},`,
    '',
    `New off-market deal: ${address}${loc ? ', ' + loc : ''}${specs.length ? ' — ' + specs.join(' / ') : ''}.`,
    '',
    `Asking price: ${money(price)}`,
    ...(arvLine ? [arvLine] : []),
    ...(d.notes ? [cleanStr(d.notes, 200)] : []),
    ...(d.roomLink ? [`Photos + details: ${cleanStr(d.roomLink, 300)}`] : []),
    '',
    `Reply INTERESTED for the full package.`,
    '',
    '— Direct Property Buyers',
    '',
  ].join('\n');

  const esc = (s) => String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const html = [
    '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">',
    `<title>${esc(subjectFor(d))}</title></head>`,
    '<body style="font-family: Helvetica, Arial, sans-serif; color: #1a2332; font-size: 14px; line-height: 1.55; margin: 0; padding: 24px;">',
    `<div style="border-bottom: 3px solid #0f2a4a; padding-bottom: 10px; margin-bottom: 20px;"><div style="font-size: 19px; font-weight: 800; color: #0f2a4a;">Direct Property Buyers<br><span style="font-size: 10px; font-weight: 600; color: #b8892e; letter-spacing: 2px;">OFF-MARKET DEAL</span></div></div>`,
    `<p>Hi ${esc(name)},</p>`,
    `<p>New off-market deal: <strong>${esc(address)}${loc ? ', ' + esc(loc) : ''}</strong>${specs.length ? ' — ' + esc(specs.join(' / ')) : ''}.</p>`,
    '<table style="border-collapse: collapse; width: 100%; margin: 14px 0 6px;">',
    `<tr><td style="padding: 6px 10px; border-bottom: 1px solid #d8dee9; font-size: 11px; font-weight: 700; color: #0f2a4a; width: 34%;">ASKING PRICE</td><td style="padding: 6px 10px; border-bottom: 1px solid #d8dee9;">${esc(money(price))}</td></tr>`,
    ...(arvLine ? [`<tr><td style="padding: 6px 10px; border-bottom: 1px solid #d8dee9; font-size: 11px; font-weight: 700; color: #0f2a4a;">AFTER-REPAIR VALUE</td><td style="padding: 6px 10px; border-bottom: 1px solid #d8dee9;">${esc(money(approvedEv.arv))}</td></tr>`] : []),
    '</table>',
    ...(d.notes ? [`<p>${esc(cleanStr(d.notes, 200))}</p>`] : []),
    ...(d.roomLink ? [`<p>Photos + details: <a href="${esc(cleanStr(d.roomLink, 300))}">${esc(cleanStr(d.roomLink, 300))}</a></p>`] : []),
    `<p>Reply INTERESTED for the full package.</p>`,
    '<p>— Direct Property Buyers</p>',
    '</body></html>',
  ].join('\n');

  return { subject: subjectFor(d), text, html };
}

// ---- Blobs log store (connectLambda first, per Nov 19 rule) ----
// Log-store options (Dec 5, 2026 — strong-consistency fix): NEVER
// request strong consistency. Production has no uncachedEdgeURL, so
// reads on a strongly-consistent store throw — and every log-store
// read here is wrapped to fail soft (storeGetJson returns null), so
// the failure was SILENT: dedupe reads returned "not sent before"
// for every buyer and counters read as 0, which in LIVE mode would
// double-text already-sent buyers and bypass the daily cap. Default
// consistency only; the catching helpers stay as the backstop.
function logStoreOptions() { return { name: LOG_STORE }; }
function getLogStore(event) {
  if (!blobs) return null;
  try {
    const { connectLambda } = require('@netlify/blobs');
    if (typeof connectLambda === 'function') connectLambda(event);
  } catch (e) { /* local / test env: fall through to getStore */ }
  try {
    return blobs.getStore(logStoreOptions());
  } catch (e) {
    try { return blobs.getStore(LOG_STORE); } catch (e2) { return null; }
  }
}
async function storeGetJson(store, key) {
  if (!store) return null;
  try {
    const v = await store.get(key, { type: 'json' });
    return v && typeof v === 'object' ? v : null;
  } catch (e) {
    return null;
  }
}
async function storeSetJson(store, key, obj) {
  if (!store) return false;
  try {
    await store.setJSON(key, obj);
    return true;
  } catch (e) {
    return false;
  }
}
function counterKey(dateStr, market) {
  return `counter-${dateStr}-${market}.json`;
}
async function loadCounter(store, dateStr, market) {
  return (await storeGetJson(store, counterKey(dateStr, market))) || { date: dateStr, market, sms: 0, email: 0 };
}
// Bump by n in ONE read-modify-write. The chunked send loop defers
// counter bumps to the end of each chunk (one bump per channel per
// chunk) instead of bumping inside concurrent sends, where two
// simultaneous read-modify-writes would lose an increment.
async function bumpCounterBy(store, dateStr, market, channel, n) {
  const c = await loadCounter(store, dateStr, market);
  c[channel] = (Number(c[channel]) || 0) + n;
  await storeSetJson(store, counterKey(dateStr, market), c);
  return c;
}

// ---- Mailgun (same Messages-API shape as cc-email-loi-send.js) ----
function postFormHttps(urlStr, { headers = {}, body = '' }) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const req = https.request(
      { method: 'POST', hostname: u.hostname, path: u.pathname + u.search,
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...headers } },
      (res) => {
        let text = '';
        res.on('data', (c) => { text += c; if (text.length > 1_000_000) req.destroy(new Error('Response too large')); });
        res.on('end', () => resolve({ status: res.statusCode, text }));
      },
    );
    req.on('error', reject);
    req.setTimeout(20000, () => req.destroy(new Error('Request timed out')));
    req.write(body);
    req.end();
  });
}
async function mailgunSend(env, { toEmail, subject, text, html }, postImpl) {
  const params = new URLSearchParams();
  params.append('from', `${SENDER_NAME} <${SENDER_EMAIL}>`);
  params.append('to', toEmail);
  params.append('subject', subject);
  params.append('text', text);
  params.append('html', html);
  params.append('o:tag', 'buyer-blast');
  params.append('o:tracking', 'yes');
  const auth = Buffer.from(`api:${env.mailgunKey}`).toString('base64');
  const url = `${env.mailgunBase.replace(/\/$/, '')}/${env.mailgunDomain}/messages`;
  const res = await (postImpl || postFormHttps)(url, {
    headers: { Authorization: `Basic ${auth}` },
    body: params.toString(),
  });
  if (res.status < 200 || res.status >= 300) {
    let detail = '';
    try {
      const parsed = JSON.parse(res.text || '{}');
      detail = String(parsed.message || parsed.error || '').slice(0, 200);
    } catch (e) { /* fall through */ }
    throw new Error(`Mailgun send failed (HTTP ${res.status})${detail ? `: ${detail}` : ''}.`);
  }
  let parsed = {};
  try { parsed = JSON.parse(res.text || '{}'); } catch (e) { parsed = {}; }
  return parsed;
}

// ---- handler ----
async function handle(event, deps = {}) {
  const env = deps.env || readEnv();
  if (event.httpMethod === 'OPTIONS') return { statusCode: 204, headers: JSON_HEADERS, body: '' };

  const qs = event.queryStringParameters || {};
  const now = deps.now ? deps.now() : new Date();
  const ts = now.getTime();
  const dateStr = etDateString(ts);
  const store = deps.store !== undefined ? deps.store : getLogStore(event);
  const winOpen = windowOpen(ts);

  if (!isAdmin(event)) return unauth();

  const statusMarket = canonicalMarket(typeof qs.market === 'string' ? qs.market.trim().toLowerCase() : '');
  if (event.httpMethod === 'GET' && qs.action === 'status') {
    const marketsWithSenders = {};
    for (const m of TELNYX_MARKETS) {
      const pool = (telnyx.SENDER_POOLS && telnyx.SENDER_POOLS[m]) || [];
      marketsWithSenders[m] = pool.length;
    }
    let sentToday = null;
    if (statusMarket) {
      const c = await loadCounter(store, dateStr, statusMarket);
      sentToday = { sms: c.sms || 0, email: c.email || 0 };
    }
    return ok({
      kind: 'buyer-blast', mode: env.mode,
      mailgunConnected: env.mode === 'live' ? !!env.mailgunKey : false,
      mailgunKeySet: !!env.mailgunKey,
      telnyxKeySet: !!env.telnyxKey,
      domain: env.mailgunDomain,
      sender: `${SENDER_NAME} <${SENDER_EMAIL}>`,
      buyerCallback: BUYER_PHONE,
      dailyCap: env.dailyCap, runCap: env.runCap,
      windowOpen: winOpen, window: 'Mon–Sat 11:00–17:00 America/New_York',
      marketsWithSenders, market: statusMarket || null, sentToday,
      optInGate: { required: true,
        rule: 'No buyer blast without explicit opt-in on record — buyers with no opt-in on file are excluded, never assumed opted in.',
        sourceDate: 'Shown per buyer where the record carries source/date; missing source/date is labeled not on file, never invented.' },
      note: env.mode === 'live'
        ? 'LIVE MODE — sends go out via Telnyx / Mailgun.'
        : 'TEST MODE — dry-run only, nothing sends.',
    });
  }
  if (event.httpMethod !== 'POST') return bad('Method not allowed.');

  let body = {};
  try { body = JSON.parse(event.body || '{}'); } catch (e) { return bad('Invalid JSON body.'); }
  if (body.confirm !== true) return bad('confirm:true is required — the send gate. Nothing was blasted.');
  // Dashboard keys fold to Telnyx markets before any routing, so
  // 'send', 'send-test' and 'send-requested' all see 'florida' for
  // a Jacksonville deal (see canonicalMarket above).
  if (body.deal && typeof body.deal === 'object' && body.deal.market) {
    body.deal.market = canonicalMarket(body.deal.market);
  }

  // MAO/LAO are internal economics — never carried into a buyer
  // send, log summary or response, approved or not.
  if (body.deal && typeof body.deal === 'object') {
    delete body.deal.mao; delete body.deal.lao;
    if (!(Number(body.deal.arv) > 0)) {
      delete body.deal.pricingEvidence; body.deal.repairs = null;
    }
  }
  // ARV GATE (r13): strip any ARV the server cannot re-derive as
  // stampable approved evidence for this exact address/figure.
  // deps.verifyOffer is injectable for tests (server code only).
  if (body.deal && typeof body.deal === 'object'
      && Number(body.deal.arv) > 0) {
    const d = body.deal;
    const fullAddress = [cleanStr(d.address, 200), cleanStr(d.city, 80),
      [cleanStr(d.state, 4), String(d.zip || '').slice(0, 5)].filter(Boolean).join(' ')]
      .filter(Boolean).join(', ');
    const verify = deps.verifyOffer
      || ((addr, amt, o) => require('./cc-offer-loi.js')
        .verifyOfferServer(addr, amt, o, { geminiHandler: deps.geminiHandler }));
    let gate = null;
    try {
      gate = await verify(fullAddress, null,
        { matchArv: Math.round(Number(d.arv)), repairs: d.repairs, isLot: d.isLot === true });
    } catch (e) { gate = null; }
    // gate.ok alone is NOT approval (Task C): complete fresh
    // evidence, ARV/address/lot match, land anchors for lots.
    const approved = !!(gate && gate.ok
      && require('./cc-offer-loi.js').evidenceComplete(gate.evidence, {
        address: fullAddress, arv: Math.round(Number(d.arv)),
        isLot: d.isLot === true,
        repairs: d.repairs != null ? d.repairs : undefined,
      }));
    if (approved) {
      d.arv = gate.evidence.arv;
      d.arvGate = 'approved';
      d.pricingEvidence = gate.evidence;
      if (gate.evidence.isLot) { d.isLot = true; d.beds = null; d.baths = null; d.sqft = null; d.repairs = 0; }
    } else {
      d.arv = null;
      d.arvGate = 'screen-arv-withheld';
      d.arvGateCode = (gate && gate.code) || 'comps_unavailable';
      delete d.pricingEvidence;
      d.repairs = null; // unverified underwriting claim withheld with the ARV
      if (d.isLot === true) { d.beds = null; d.baths = null; d.sqft = null; }
    }
  }

  // ---- TEST SEND routing (Dec 5, 2026) ----
  // 'send-test' is a separate action with its own handler (below):
  // one REAL SMS to exactly one number, bypassing BLAST_MODE. A test
  // number on the full-list 'send' action is refused outright — a
  // test number combined with a live full-list send is never allowed.
  if (body.action === 'send-test') {
    return handleTestSend(body, { env, store, ts, dateStr, winOpen, deps });
  }
  // ---- BUYER-REQUESTED SEND routing (Dec 11, 2026) ----
  // 'send-requested' is the one-to-one buyer-card text: Troy is on the
  // phone with a buyer, the buyer asks "send me the picture", Troy taps
  // Text and the deal-room link goes out from the market's buyer number
  // to that one buyer only. NOT a blast, NOT a test — it is logged as
  // buyer-requested (see handleRequestedSend below), never deduped,
  // never counted against a blast. One recipient per call, always.
  if (body.action === 'send-requested') {
    return handleRequestedSend(body, { env, store, ts, dateStr, winOpen, deps });
  }
  if (body.action !== undefined && body.action !== 'send') {
    return bad("Unknown action '" + String(body.action).slice(0, 40) + "' — use 'send', 'send-test' or 'send-requested'.");
  }
  if (body.testNumber !== undefined && body.testNumber !== null && String(body.testNumber).trim() !== '') {
    return bad('testNumber cannot be combined with a full-list send — use action \'send-test\' to send to one number only. Nothing was blasted.');
  }

  const channel = String(body.channel || 'sms').toLowerCase().trim();
  if (!['sms', 'email', 'both'].includes(channel)) return bad("channel must be 'sms', 'email' or 'both'.");
  const wantSms = channel === 'sms' || channel === 'both';
  const wantEmail = channel === 'email' || channel === 'both';

  const deal = body.deal && typeof body.deal === 'object' ? body.deal : {};
  const address = cleanStr(deal.address, 200);
  if (!address) return bad('deal.address is required.');
  const price = Math.round(Number(deal.price));
  if (!Number.isFinite(price) || price <= 0) return bad('deal.price must be a positive dollar figure (the asking price shown to buyers).');
  const fee = Math.round(Number(deal.assignmentFee));
  if (!Number.isFinite(fee) || fee <= 0) {
    return bad('deal.assignmentFee is required and must be a positive dollar figure — the fee is required for the deal (assignment agreement) but is never shown to buyers, so a blast without it cannot go out.');
  }
  const market = String(deal.market || '').trim().toLowerCase();
  // Photo-first MMS: the deal room's cover photo rides in the text.
  // Bad URL = 400 now, never a half-attached send later.
  let photoUrl = '';
  try {
    photoUrl = validPhotoUrl(deal.photoUrl);
  } catch (e) {
    return bad(e.message);
  }
  const mediaUrls = photoUrl ? [photoUrl] : [];
  if (wantSms) {
    if (!market) return bad('deal.market is required for the SMS channel (it picks the Telnyx sender pool).');
    if (!TELNYX_MARKETS.includes(market)) {
      return json(409, {
        error: `SMS blasts are not wired for market "${market}" — no Telnyx sender pool exists for it yet (Dayton numbers are not purchased). Use the email channel, or ask Troy to buy sender numbers for this market.`,
        code: 'market_unsupported', market,
      });
    }
  }
  const buyers = Array.isArray(body.buyers) ? body.buyers : [];
  if (!buyers.length) return bad('buyers[] is required — pass the buyer-match output (at least one buyer).');

  // ---- live pre-checks: fail closed BEFORE anything sends ----
  // Email: no Mailgun key -> loud 503, never a silent skip.
  if (wantEmail && env.mode === 'live' && !env.mailgunKey) {
    return unavailable('MAILGUN_API_KEY missing — the email channel cannot send until Troy pastes the Mailgun API key in Netlify (site leadmachineapp.com, Production). Nothing was emailed.');
  }
  // SMS: no Telnyx key, or an empty sender pool for the market -> 503.
  if (wantSms && env.mode === 'live') {
    if (!env.telnyxKey) {
      return unavailable('TELNYX_API_KEY is not configured — refusing to send. Nothing was texted.');
    }
    const pool = (telnyx.SENDER_POOLS && telnyx.SENDER_POOLS[market]) || [];
    if (!pool.length) {
      return unavailable(`No sender numbers configured for market "${market}" yet (numbers not purchased). Nothing was texted.`);
    }
  }
  // Send window: live sends outside Mon–Sat 11:00–17:00 ET are refused.
  if (env.mode === 'live' && !winOpen) {
    return json(409, {
      error: 'Send window is closed (Mon–Sat 11:00–17:00 America/New_York). Nothing was blasted.',
      code: 'window_closed', windowOpen: false,
    });
  }

  const dealKey = normDealKey(deal);
  const runId = 'bb-' + ts + '-' + crypto.randomBytes(4).toString('hex');
  const isLive = env.mode === 'live';

  // ---- render once (same body per channel; email greets by name) ----
  let smsBody = null;
  let smsSegments = null;
  if (wantSms) {
    try {
      smsBody = renderSmsBlast(deal);
      smsSegments = telnyx.countSegments(smsBody).segments;
    } catch (e) {
      return bad('Blast SMS could not be rendered: ' + e.message);
    }
  }

  // ---- build the recipient plan (eligibility + in-run + stored dedupe) ----
  // Phase 1 — eligibility only, NO store I/O (Dec 5, 2026 silent-hang
  // fix): the old loop awaited one Blobs dedupe read per buyer, so a
  // real-size list scaled linearly past Netlify's 10s default timeout
  // (50 buyers @ ~200ms/read = ~10s; 100 buyers = ~20s) and the
  // function was killed before it could answer — the dashboard sat on
  // "Sending…" with no result. The dedupe reads now run in parallel
  // in phase 2 below (one round-trip for the whole list).
  const counter = await loadCounter(store, dateStr, market || 'all');
  const sentToday = { sms: Number(counter.sms) || 0, email: Number(counter.email) || 0 };
  const seenInRun = new Set();
  const candidates = []; // eligible, pending the stored-dedupe check
  const skipped = []; // { buyer, channel, to, code, reason }
  const pushSkip = (buyer, ch, to, code, reason) => skipped.push({
    buyer: String((buyer && buyer.name) || 'unknown'), channel: ch, to: to || '',
    code, reason, optIn: buyerOptInInfo(buyer, ch),
  });

  for (const b of buyers) {
    const name = String((b && b.name) || 'unknown');
    if (wantSms) {
      const mobile = selectSmsPhone(b);
      if (!mobile) {
        let code = 'not_textable';
        let reason = 'No confirmed mobile on file (type mobile, DNC explicitly clear).';
        if (buyerOptedOut(b)) { code = 'opted_out'; reason = 'Buyer is DND / dnc-tagged — never texted.'; }
        else if (b && b.smsDnd === true) { code = 'opted_out'; reason = 'Buyer opted out of SMS.'; }
        else if (!buyerSmsOptedIn(b)) { code = 'no_opt_in'; reason = 'no opt-in on file — excluded. No blast without opt-in; call instead.'; }
        else if (Array.isArray(b && b.phones) && b.phones.some((p) => p && /mobi/i.test(String(p.type || '')) && p.dnc === true)) {
          code = 'dnc_flagged'; reason = 'Mobile is DNC-flagged — never texted.';
        } else if (Array.isArray(b && b.phones) && b.phones.some((p) => p && /mobi/i.test(String(p.type || '')) && p.dnc !== false)) {
          code = 'dnd_unknown'; reason = 'Mobile DND status is unknown (dnc flag not explicitly false) — fail closed, skipped.';
        }
        pushSkip(b, 'sms', '', code, reason);
      } else {
        const buyerKey = 'sms:' + mobile.phone;
        const hash = dedupeKey({ channel: 'sms', buyerKey, dealKey });
        if (seenInRun.has('sms:' + mobile.phone)) {
          pushSkip(b, 'sms', mobile.e164, 'duplicate_in_run', 'Same buyer appears twice in this run — blasted once.');
        } else {
          seenInRun.add('sms:' + mobile.phone);
          candidates.push({ buyer: b, channel: 'sms', to: mobile.e164, buyerKey, hash, name, optIn: buyerOptInInfo(b, 'sms') });
        }
      }
    }
    if (wantEmail) {
      const email = selectEmail(b);
      if (!email) {
        let code = 'not_emailable';
        let reason = 'No valid email on file with explicitly-cleared opt-out status.';
        if (buyerOptedOut(b)) { code = 'opted_out'; reason = 'Buyer is DND / dnc-tagged — never emailed.'; }
        else if (b && b.emailDnd === true) { code = 'opted_out'; reason = 'Buyer opted out of email.'; }
        else if (!buyerEmailOptedIn(b)) { code = 'no_opt_in'; reason = 'no opt-in on file — excluded. No blast without opt-in; call instead.'; }
        else if (b && b.emailDnd !== false) { code = 'dnd_unknown'; reason = 'Email DND status is unknown (emailDnd not explicitly false) — fail closed, skipped.'; }
        pushSkip(b, 'email', '', code, reason);
      } else {
        const buyerKey = 'email:' + email;
        const hash = dedupeKey({ channel: 'email', buyerKey, dealKey });
        if (seenInRun.has('email:' + email)) {
          pushSkip(b, 'email', email, 'duplicate_in_run', 'Same buyer appears twice in this run — blasted once.');
        } else {
          seenInRun.add('email:' + email);
          candidates.push({ buyer: b, channel: 'email', to: email, buyerKey, hash, name, optIn: buyerOptInInfo(b, 'email') });
        }
      }
    }
  }

  // Phase 2 — stored dedupe, all reads in PARALLEL (one round-trip
  // for the whole list, not one per buyer). Order is preserved:
  // Promise.all resolves in input order, so `plan` keeps the
  // candidates' order and the response lists buyers as matched.
  const plan = []; // { buyer, channel, to, buyerKey, hash, name }
  {
    const priors = await Promise.all(
      candidates.map((c) => storeGetJson(store, `sent/${c.hash}.json`)),
    );
    for (let i = 0; i < candidates.length; i++) {
      const c = candidates[i];
      const prior = priors[i];
      if (prior && prior.mode === 'live' && prior.status === 'sent') {
        pushSkip(c.buyer, c.channel, c.to, 'duplicate_send',
          c.channel === 'sms'
            ? 'This buyer already got a live SMS blast for this deal — duplicate refused.'
            : 'This buyer already got a live email blast for this deal — duplicate refused.');
      } else {
        plan.push(c);
      }
    }
  }

  if (!plan.length) {
    const runSummary = {
      kind: 'buyer-blast-run', runId, at: new Date(ts).toISOString(), date: dateStr,
      market: market || '', channel, mode: env.mode, dealKey,
      deal: { address, city: cleanStr(deal.city, 80), state: cleanStr(deal.state, 4), zip: String(deal.zip || '').slice(0, 5), price, assignmentFee: fee, arv: deal.arv ? Math.round(Number(deal.arv)) : null, arvGate: deal.arvGate || null, photoUrl: photoUrl || null },
      photoUrl: photoUrl || null, mms: !!photoUrl,
      planned: 0, sent: 0, skipped: skipped.length, failed: 0, windowOpen: winOpen,
      note: 'No eligible recipients — nothing sent.',
    };
    await storeSetJson(store, `runs/${runId}.json`, { ...runSummary, skipped });
    return ok({ ...runSummary, sent: [], failed: [], skipped });
  }

  // Per-run cap: the whole run is refused if the plan exceeds it.
  if (plan.length > env.runCap) {
    return json(402, {
      error: `Blast of ${plan.length} recipients exceeds the per-run cap (${env.runCap}). Split it into smaller runs.`,
      code: 'batch_over_cap', planned: plan.length, runCap: env.runCap,
    });
  }

  // ---- execute the plan ----
  // Chunked concurrency (Dec 5, 2026 silent-hang fix): the old loop
  // sent one buyer at a time — one Telnyx/Mailgun round-trip plus a
  // dedupe write plus a counter read-modify-write per buyer — so a
  // full-list LIVE run took 60s+ and died at the Netlify timeout with
  // no result, exactly like the dry-run did. Items now run
  // SEND_CONCURRENCY at a time; results merge back in plan order.
  // Daily-cap accounting is reserve-then-release: an item reserves
  // one cap slot when allowed (sentThisCall += 1) and releases it on
  // failure, so at every batch boundary sentThisCall is exactly the
  // successes so far — the same gate the sequential loop had.
  // Counter bumps are deferred to the end of each batch (one bump per
  // channel per batch) because concurrent read-modify-writes on the
  // same counter key would lose increments.
  // The plan is worked as a queue of batches. The cap gate is
  // re-evaluated before every batch, and items the gate refuses stay
  // queued: a failure in the running batch releases its reservation,
  // so a refused item can still take the freed slot in the next
  // batch — exactly the "first N go" order the sequential loop had.
  // (Deciding the whole run's gate up front would waste freed slots
  // whenever an early send failed near the cap.)
  const sent = [];
  const failed = [];
  let sentThisCall = { sms: 0, email: 0 };
  let abortError = null;
  const sendSms = deps.sendSms || telnyx.sendSms;
  const postImpl = deps.postImpl || null;

  async function runOneSms(item) {
    // Returns { sent } or { failed, abort? }. Writes its own dedupe
    // record on success (independent key — safe concurrently).
    let res;
    try {
      // Send-from: the market's dedicated buyer-blast number when
      // one exists (telnyx-lib BUYER_BLAST_SENDERS); otherwise
      // sendSms falls back to the market's SENDER_POOLS round-robin
      // (no dedicated buyer number for that market yet).
      // Photo-first MMS: the room's cover photo rides as the MMS
      // attachment (mediaUrls); without it the send is plain SMS.
      const blastFrom = (telnyx.BUYER_BLAST_SENDERS && telnyx.BUYER_BLAST_SENDERS[market]) || undefined;
      res = await sendSms({ to: item.to, body: smsBody, market, from: blastFrom, mediaUrls });
    } catch (e) {
      const msg = String((e && e.message) || e);
      // Config errors (key / pool) abort the whole run — retrying
      // the next buyer would fail identically. The run record is
      // still written below, so the partial send is on the record.
      if (/not configured|No sender numbers/i.test(msg)) {
        return { failed: { buyer: item.name, channel: 'sms', to: item.to, code: 'sms_failed', error: msg },
          abort: msg + ' Blast aborted — remaining recipients were not attempted.' };
      }
      return { failed: { buyer: item.name, channel: 'sms', to: item.to, code: 'sms_failed', error: msg } };
    }
    if (!res || !res.id) {
      return { failed: { buyer: item.name, channel: 'sms', to: item.to, code: 'sms_failed',
        error: 'Telnyx accepted the send but returned no message id — not marked sent, will retry.' } };
    }
    await storeSetJson(store, `sent/${item.hash}.json`, {
      kind: 'buyer-blast', hash: item.hash, channel: 'sms', buyerKey: item.buyerKey,
      buyer: item.name, to: item.to, dealKey, deal: address, market,
      mode: 'live', status: 'sent', messageId: res.id, from: res.from || '',
      at: new Date(ts).toISOString(), date: dateStr, runId,
    });
    return { sent: { buyer: item.name, channel: 'sms', to: item.to, messageId: res.id,
      from: res.from || '', smsSegments, photoUrl: photoUrl || null, mms: !!photoUrl, optIn: item.optIn || buyerOptInInfo(item.buyer, 'sms'),
      testOnly: false, status: 'sent' } };
  }

  async function runOneEmail(item) {
    let rendered;
    try {
      rendered = renderEmailBlast(deal, item.buyer);
    } catch (e) {
      return { failed: { buyer: item.name, channel: 'email', to: item.to, code: 'render_failed', error: e.message } };
    }
    let created;
    try {
      created = await mailgunSend(env, {
        toEmail: item.to, subject: rendered.subject, text: rendered.text, html: rendered.html,
      }, postImpl);
    } catch (e) {
      return { failed: { buyer: item.name, channel: 'email', to: item.to, code: 'mailgun_failed', error: String((e && e.message) || e) } };
    }
    await storeSetJson(store, `sent/${item.hash}.json`, {
      kind: 'buyer-blast', hash: item.hash, channel: 'email', buyerKey: item.buyerKey,
      buyer: item.name, to: item.to, dealKey, deal: address, market,
      mode: 'live', status: 'sent', messageId: created.id || null,
      at: new Date(ts).toISOString(), date: dateStr, runId,
    });
    return { sent: { buyer: item.name, channel: 'email', to: item.to, messageId: created.id || null,
      subject: rendered.subject, optIn: item.optIn || buyerOptInInfo(item.buyer, 'email'), testOnly: false, status: 'sent' } };
  }

  function runOneDry(item) {
    // DRY-RUN: log what would be sent, send nothing. A dry-run
    // writes NO dedupe record, so the later live fire of the same
    // blast is not blocked by its own preview. The dry-run entry
    // still carries the photo, so the preview proves the MMS
    // payload (mediaUrls) end to end without sending.
    return { sent: { buyer: item.name, channel: item.channel, to: item.to,
      optIn: item.optIn || buyerOptInInfo(item.buyer, item.channel),
      testOnly: true, status: 'dry-run',
      ...(item.channel === 'sms' ? { smsSegments, photoUrl: photoUrl || null, mms: !!photoUrl } : {}),
      ...(item.channel === 'email' ? { subject: subjectFor(deal) } : {}) } };
  }

  const outcomes = new Array(plan.length).fill(null); // plan index -> { sent } | { failed, abort? }
  let queue = plan.map((item, i) => ({ item, i })); // remaining, in plan order

  while (queue.length && !abortError) {
    const batch = [];
    const deferred = [];
    for (const entry of queue) {
      const { item } = entry;
      if (batch.length >= SEND_CONCURRENCY) { deferred.push(entry); continue; }
      // Daily cap, per send (same shape as the LOI lane): first N go,
      // the rest are refused, never queued past the cap.
      if (sentToday[item.channel] + sentThisCall[item.channel] >= env.dailyCap) {
        deferred.push(entry); // re-gated after this batch — failures release slots
      } else {
        sentThisCall[item.channel] += 1; // reserve one cap slot; released below on failure
        batch.push(entry);
      }
    }
    if (!batch.length) {
      // Cap is full and nothing in flight can free a slot: every
      // remaining item is refused for real.
      for (const { item, i } of deferred) {
        outcomes[i] = { failed: { buyer: item.name, channel: item.channel, to: item.to, code: 'daily_cap_reached',
          error: `Daily ${item.channel.toUpperCase()} cap reached for market "${market}" (${env.dailyCap}/day). This send is refused, not queued.` } };
      }
      break;
    }
    const results = await Promise.all(batch.map(async ({ item, i }) => {
      if (!isLive) return { i, outcome: runOneDry(item) };
      const outcome = item.channel === 'sms' ? await runOneSms(item) : await runOneEmail(item);
      return { i, outcome };
    }));
    // Merge this batch; release cap reservations for failures; a
    // config abort stops the next batch (items already attempted in
    // this batch stand — a config error fails identically for all of
    // them, and none of them sent).
    const bumped = { sms: 0, email: 0 };
    for (const { i, outcome } of results) {
      outcomes[i] = outcome;
      if (outcome.sent) {
        bumped[outcome.sent.channel] += 1;
      } else {
        sentThisCall[outcome.failed.channel] -= 1; // release the reservation
        if (outcome.abort && !abortError) abortError = outcome.abort;
      }
    }
    // One counter bump per channel per batch (no concurrent RMW race).
    if (isLive) {
      if (bumped.sms) await bumpCounterBy(store, dateStr, market, 'sms', bumped.sms);
      if (bumped.email) await bumpCounterBy(store, dateStr, market || 'all', 'email', bumped.email);
    }
    queue = deferred;
  }
  // Results in plan order (a deferred item resolved in a later batch
  // still lands in its original position).
  for (const o of outcomes) {
    if (!o) continue; // aborted runs leave the unattempted tail unrecorded, as before
    if (o.sent) sent.push(o.sent);
    else failed.push(o.failed);
  }

  const runSummary = {
    kind: 'buyer-blast-run', runId, at: new Date(ts).toISOString(), date: dateStr,
    market: market || '', channel, mode: env.mode, dealKey,
    deal: { address, city: cleanStr(deal.city, 80), state: cleanStr(deal.state, 4), zip: String(deal.zip || '').slice(0, 5), price, assignmentFee: fee, arv: deal.arv ? Math.round(Number(deal.arv)) : null, arvGate: deal.arvGate || null, photoUrl: photoUrl || null },
    photoUrl: photoUrl || null, mms: !!photoUrl,
    planned: plan.length, sent: sent.length, skipped: skipped.length, failed: failed.length,
    windowOpen: winOpen,
    // sentToday counts LIVE sends only — a dry-run's planned sends
    // never inflate it.
    sentToday: { sms: sentToday.sms + (isLive ? sentThisCall.sms : 0), email: sentToday.email + (isLive ? sentThisCall.email : 0) },
    smsBody: wantSms ? smsBody : null, smsSegments,
    ...(abortError ? { aborted: true, abortError } : {}),
    note: isLive
      ? `${sent.length} buyer blast(s) sent (${sentThisCall.sms} SMS, ${sentThisCall.email} email) for ${address}.`
      : `TEST MODE — ${sent.length} buyer blast(s) planned and logged, nothing sent.`,
  };
  await storeSetJson(store, `runs/${runId}.json`, { ...runSummary, sent, skipped, failed });

  if (abortError) return unavailable(abortError);

  return ok({
    mode: env.mode, testMode: !isLive, runId, channel, dealKey,
    windowOpen: winOpen, dailyCap: env.dailyCap, runCap: env.runCap,
    photoUrl: photoUrl || null, mms: !!photoUrl,
    planned: plan.length, sendsRequested: plan.length,
    arv: runSummary.deal.arv, arvGate: runSummary.deal.arvGate,
    sentToday: runSummary.sentToday,
    sent, skipped, failed, summary: {
      sends: sent.length, skipped: skipped.length, failed: failed.length,
      note: runSummary.note,
    },
  });
}

// ---- test send (Dec 5, 2026 — Troy: "build a test number option
// into the blast so it only comes to me right now" + "We running
// tests so I need it to see everything") ----
// One REAL SMS/MMS to exactly one number. This is the ONLY path that
// sends while BLAST_MODE=test — the point of it: a full-list send in
// test mode dry-runs, so without this Troy could never see the buyer
// view on his own phone. Fenced hard:
//   * admin auth (checked by handle() before routing here) + confirm:true
//   * SMS only — the test text goes to one phone; email/both refused
//   * exactly ONE E.164 number (normalizeTestNumber); the buyers[]
//     array is IGNORED ENTIRELY — never read, never sent to — and
//     the ignore is reported back (buyersIgnored) so it is visible
//   * NO send-window check, NO daily/run caps, NO counter bump —
//     one text to one number never consumes buyer-blast budget
//   * NEVER writes a dedupe record — a test must not block the later
//     live blast of the same deal
//   * same deal gates as the full path (address, positive asking
//     price, assignment fee — required internally, never shown to
//     buyers — valid photo URL) so the test
//     renders the EXACT live body; same market send-from number;
//     same room photo as media_urls when present, plain SMS when not
//   * every attempt is logged as a run record (runs/bb-test-*.json)
//     with testSend/testOnly, the number, the env mode, and the result
async function handleTestSend(body, ctx) {
  const { env, store, ts, dateStr, winOpen, deps } = ctx;
  const channel = String(body.channel || 'sms').toLowerCase().trim();
  if (channel !== 'sms') {
    return bad('A test send is SMS only — channel must be \'sms\' (the test text goes to one phone). Nothing was sent.');
  }
  // The buyers array is IGNORED ENTIRELY on the test path — never
  // read, never sent to. The count is reported back so the ignore
  // is visible, not silent.
  const buyersIgnored = Array.isArray(body.buyers) ? body.buyers.length : 0;
  let to;
  try {
    to = normalizeTestNumber(body.testNumber);
  } catch (e) {
    return bad(e.message);
  }
  const deal = body.deal && typeof body.deal === 'object' ? body.deal : {};
  const address = cleanStr(deal.address, 200);
  if (!address) return bad('deal.address is required.');
  const price = Math.round(Number(deal.price));
  if (!Number.isFinite(price) || price <= 0) return bad('deal.price must be a positive dollar figure (the asking price shown to buyers).');
  const fee = Math.round(Number(deal.assignmentFee));
  if (!Number.isFinite(fee) || fee <= 0) {
    return bad('deal.assignmentFee is required and must be a positive dollar figure — the fee is required for the deal (assignment agreement) but is never shown to buyers, so a test send without it cannot go out.');
  }
  const market = String(deal.market || '').trim().toLowerCase();
  let photoUrl = '';
  try {
    photoUrl = validPhotoUrl(deal.photoUrl);
  } catch (e) {
    return bad(e.message);
  }
  const mediaUrls = photoUrl ? [photoUrl] : [];
  if (!market) return bad('deal.market is required for the SMS channel (it picks the Telnyx sender pool).');
  if (!TELNYX_MARKETS.includes(market)) {
    return json(409, {
      error: `SMS blasts are not wired for market "${market}" — no Telnyx sender pool exists for it yet (Dayton numbers are not purchased).`,
      code: 'market_unsupported', market, testSend: true,
    });
  }
  // Fail-closed pre-checks that still apply on the test path: the
  // Telnyx key and a sender pool for the market. (No BLAST_MODE
  // check — bypassing it is the point. No window, no caps.)
  if (!env.telnyxKey) {
    return unavailable('TELNYX_API_KEY is not configured — refusing to send. Nothing was texted.');
  }
  const pool = (telnyx.SENDER_POOLS && telnyx.SENDER_POOLS[market]) || [];
  if (!pool.length) {
    return unavailable(`No sender numbers configured for market "${market}" yet (numbers not purchased). Nothing was texted.`);
  }
  let smsBody;
  let smsSegments = null;
  try {
    smsBody = renderSmsBlast(deal);
    smsSegments = telnyx.countSegments(smsBody).segments;
  } catch (e) {
    return bad('Blast SMS could not be rendered: ' + e.message);
  }
  const dealKey = normDealKey(deal);
  const runId = 'bb-test-' + ts + '-' + crypto.randomBytes(4).toString('hex');
  // Counter is read ONLY for the response — a test never bumps it.
  const counter = await loadCounter(store, dateStr, market || 'all');
  const sentToday = { sms: Number(counter.sms) || 0, email: Number(counter.email) || 0 };
  const dealSummary = {
    address, city: cleanStr(deal.city, 80), state: cleanStr(deal.state, 4),
    zip: String(deal.zip || '').slice(0, 5), price, assignmentFee: fee,
    arv: deal.arv ? Math.round(Number(deal.arv)) : null, arvGate: deal.arvGate || null, photoUrl: photoUrl || null,
  };
  const sendSms = deps.sendSms || telnyx.sendSms;
  const blastFrom = (telnyx.BUYER_BLAST_SENDERS && telnyx.BUYER_BLAST_SENDERS[market]) || undefined;
  let res;
  try {
    res = await sendSms({ to, body: smsBody, market, from: blastFrom, mediaUrls });
  } catch (e) {
    const msg = String((e && e.message) || e);
    await storeSetJson(store, `runs/${runId}.json`, {
      kind: 'buyer-blast-test-send', testSend: true, testOnly: true, runId,
      at: new Date(ts).toISOString(), date: dateStr, market, channel: 'sms',
      mode: env.mode, to, dealKey, deal: dealSummary,
      photoUrl: photoUrl || null, mms: !!photoUrl, smsBody,
      status: 'failed', error: msg, buyersIgnored,
      note: `TEST SEND FAILED — the test text to ${to} did not go out. The full buyer list was never touched.`,
    });
    return json(502, {
      error: 'Test send failed: ' + msg + ' — nothing was sent. The full buyer list was never touched.',
      code: 'test_send_failed', testSend: true, testOnly: true, to, runId,
    });
  }
  if (!res || !res.id) {
    await storeSetJson(store, `runs/${runId}.json`, {
      kind: 'buyer-blast-test-send', testSend: true, testOnly: true, runId,
      at: new Date(ts).toISOString(), date: dateStr, market, channel: 'sms',
      mode: env.mode, to, dealKey, deal: dealSummary,
      photoUrl: photoUrl || null, mms: !!photoUrl, smsBody,
      status: 'failed', error: 'Telnyx accepted the send but returned no message id — not marked sent, will retry.', buyersIgnored,
      note: `TEST SEND FAILED — the test text to ${to} was not confirmed sent. The full buyer list was never touched.`,
    });
    return json(502, {
      error: 'Test send failed: Telnyx accepted the send but returned no message id — not marked sent. Nothing was confirmed sent. The full buyer list was never touched.',
      code: 'test_send_failed', testSend: true, testOnly: true, to, runId,
    });
  }
  // NO dedupe record, NO counter bump — a test must never block or
  // count against the later live blast.
  await storeSetJson(store, `runs/${runId}.json`, {
    kind: 'buyer-blast-test-send', testSend: true, testOnly: true, runId,
    at: new Date(ts).toISOString(), date: dateStr, market, channel: 'sms',
    mode: env.mode, to, dealKey, deal: dealSummary,
    photoUrl: photoUrl || null, mms: !!photoUrl, smsBody, smsSegments,
    status: 'sent', messageId: res.id, from: res.from || '', buyersIgnored,
    note: `TEST SEND — 1 real SMS sent to ${to} (the test number only). The full buyer list was never touched; no dedupe record, no cap counted.`,
  });
  return ok({
    mode: env.mode, testSend: true, testOnly: true, runId, channel: 'sms',
    dealKey, windowOpen: winOpen, photoUrl: photoUrl || null, mms: !!photoUrl,
    to, buyersIgnored, planned: 1, sentToday,
    sent: [{ buyer: 'TEST — ' + to, channel: 'sms', to, messageId: res.id,
      from: res.from || '', smsSegments, photoUrl: photoUrl || null, mms: !!photoUrl,
      testOnly: true, status: 'sent' }],
    skipped: [], failed: [],
    summary: {
      sends: 1, skipped: 0, failed: 0,
      note: `TEST SEND — 1 real SMS sent to ${to} (the test number only${photoUrl ? ', house photo attached (MMS)' : ', text-only — no photo for this house'}). The full buyer list was never touched.`,
    },
  });
}

// BUYER-REQUESTED SEND (Dec 11, 2026 — Troy's consent point).
// This is NOT a blast and NOT a test send. Troy is on the phone with
// a buyer, the buyer says "send me the picture", Troy taps Text on
// that buyer's card and the deal-room link goes out from the market's
// buyer number to that ONE buyer only. The buyer asked for it — that
// is the consent — so the send is logged as buyer-requested, with the
// single recipient, the call context, and the deal-room link, clearly
// separated from any bulk/blast send. One recipient per call, always:
// the buyers array is ignored, there is no list send on this path,
// no dedupe record, no cap counted. Bypasses BLAST_MODE, window and
// caps like the test path (Troy is live on the call right now), but
// keeps the same fail-closed gates: admin auth only, exactly ONE
// E.164 number, SMS only, Telnyx key + a sender pool for the market,
// and the deal-room link is REQUIRED — without it there are no photos
// to send, so the send refuses instead of going out link-less.
async function handleRequestedSend(body, ctx) {
  const { env, store, ts, dateStr, winOpen, deps } = ctx;
  const channel = String(body.channel || 'sms').toLowerCase().trim();
  if (channel !== 'sms') {
    return bad('A buyer-requested send is SMS only — channel must be \'sms\' (the deal-room link goes to one buyer phone). Nothing was sent.');
  }
  // The buyers array is IGNORED ENTIRELY on this path — never read,
  // never sent to. One buyer, the one Troy is talking to.
  const buyersIgnored = Array.isArray(body.buyers) ? body.buyers.length : 0;
  let to;
  try {
    to = normalizeTestNumber(body.to || body.testNumber);
  } catch (e) {
    return bad(e.message);
  }
  const deal = body.deal && typeof body.deal === 'object' ? body.deal : {};
  const address = cleanStr(deal.address, 200);
  if (!address) return bad('deal.address is required.');
  const price = Math.round(Number(deal.price));
  if (!Number.isFinite(price) || price <= 0) return bad('deal.price must be a positive dollar figure (the asking price shown to buyers).');
  // Dec 12, 2026 (Troy): no assignment-fee gate on a one-to-one
  // buyer-requested text. The fee lives in the Assignment Agreement
  // only and is never shown to buyers.
  const feeRaw = Math.round(Number(deal.assignmentFee));
  const fee = Number.isFinite(feeRaw) && feeRaw > 0 ? feeRaw : null;
  const market = canonicalMarket(String(deal.market || '').trim().toLowerCase());
  let photoUrl = '';
  try {
    photoUrl = validPhotoUrl(deal.photoUrl);
  } catch (e) {
    return bad(e.message);
  }
  const mediaUrls = photoUrl ? [photoUrl] : [];
  const roomLink = cleanStr(deal.roomLink, 300);
  if (!roomLink) {
    return bad('deal.roomLink is required — a buyer-requested send carries the deal-room photo link the buyer just asked for. Approve the Buyer Blast deal / create the deal room first so the link exists. Nothing was texted.');
  }
  if (!market) return bad('deal.market is required for the SMS channel (it picks the Telnyx sender pool).');
  if (!TELNYX_MARKETS.includes(market)) {
    return json(409, {
      error: `SMS sends are not wired for market "${market}" — no Telnyx sender pool exists for it yet (Dayton numbers are not purchased).`,
      code: 'market_unsupported', market, requestedSend: true,
    });
  }
  // Fail-closed pre-checks that still apply on this path: the Telnyx
  // key and a sender pool for the market. (No BLAST_MODE check —
  // bypassing it is the point: the buyer asked on a live call. No
  // window, no caps.)
  if (!env.telnyxKey) {
    return unavailable('TELNYX_API_KEY is not configured — refusing to send. Nothing was texted.');
  }
  const pool = (telnyx.SENDER_POOLS && telnyx.SENDER_POOLS[market]) || [];
  if (!pool.length) {
    return unavailable(`No sender numbers configured for market "${market}" yet (numbers not purchased). Nothing was texted.`);
  }
  let smsBody;
  let smsSegments = null;
  try {
    smsBody = renderSmsBlast(deal, { feeOptional: true });
    smsSegments = telnyx.countSegments(smsBody).segments;
  } catch (e) {
    return bad('Blast SMS could not be rendered: ' + e.message);
  }
  const dealKey = normDealKey(deal);
  const runId = 'bb-req-' + ts + '-' + crypto.randomBytes(4).toString('hex');
  // Counter is read ONLY for the response — a requested send never
  // bumps it.
  const counter = await loadCounter(store, dateStr, market || 'all');
  const sentToday = { sms: Number(counter.sms) || 0, email: Number(counter.email) || 0 };
  const dealSummary = {
    address, city: cleanStr(deal.city, 80), state: cleanStr(deal.state, 4),
    zip: String(deal.zip || '').slice(0, 5), price, assignmentFee: fee,
    arv: deal.arv ? Math.round(Number(deal.arv)) : null, arvGate: deal.arvGate || null, photoUrl: photoUrl || null,
    roomLink,
  };
  const sendSms = deps.sendSms || telnyx.sendSms;
  const blastFrom = (telnyx.BUYER_BLAST_SENDERS && telnyx.BUYER_BLAST_SENDERS[market]) || undefined;
  let res;
  try {
    res = await sendSms({ to, body: smsBody, market, from: blastFrom, mediaUrls });
  } catch (e) {
    const msg = String((e && e.message) || e);
    await storeSetJson(store, `runs/${runId}.json`, {
      kind: 'buyer-blast-requested', requestedSend: true, bulkSend: false, runId,
      at: new Date(ts).toISOString(), date: dateStr, market, channel: 'sms',
      mode: env.mode, to, dealKey, deal: dealSummary,
      photoUrl: photoUrl || null, mms: !!photoUrl, smsBody,
      status: 'failed', error: msg, buyersIgnored,
      note: `BUYER-REQUESTED SEND FAILED — the deal-room link to ${to} did not go out. The full buyer list was never touched.`,
    });
    return json(502, {
      error: 'Requested send failed: ' + msg + ' — nothing was sent. The full buyer list was never touched.',
      code: 'requested_send_failed', requestedSend: true, bulkSend: false, to, runId,
    });
  }
  if (!res || !res.id) {
    await storeSetJson(store, `runs/${runId}.json`, {
      kind: 'buyer-blast-requested', requestedSend: true, bulkSend: false, runId,
      at: new Date(ts).toISOString(), date: dateStr, market, channel: 'sms',
      mode: env.mode, to, dealKey, deal: dealSummary,
      photoUrl: photoUrl || null, mms: !!photoUrl, smsBody,
      status: 'failed', error: 'Telnyx accepted the send but returned no message id — not marked sent, will retry.', buyersIgnored,
      note: `BUYER-REQUESTED SEND FAILED — the deal-room link to ${to} was not confirmed sent. The full buyer list was never touched.`,
    });
    return json(502, {
      error: 'Requested send failed: Telnyx accepted the send but returned no message id — not marked sent. Nothing was confirmed sent. The full buyer list was never touched.',
      code: 'requested_send_failed', requestedSend: true, bulkSend: false, to, runId,
    });
  }
  // NO dedupe record, NO counter bump — a one-to-one requested send
  // must never block or count against a later blast.
  await storeSetJson(store, `runs/${runId}.json`, {
    kind: 'buyer-blast-requested', requestedSend: true, bulkSend: false, runId,
    at: new Date(ts).toISOString(), date: dateStr, market, channel: 'sms',
    mode: env.mode, to, dealKey, deal: dealSummary,
    photoUrl: photoUrl || null, mms: !!photoUrl, smsBody, smsSegments,
    status: 'sent', messageId: res.id, from: res.from || '', buyersIgnored,
    note: `BUYER-REQUESTED SEND — 1 real SMS sent to ${to}: the buyer asked on the call ("send me the picture") and the deal-room link went out from the market buyer number. Single recipient, never a bulk send; no dedupe record, no cap counted.`,
  });
  return ok({
    mode: env.mode, requestedSend: true, bulkSend: false, runId, channel: 'sms',
    dealKey, windowOpen: winOpen, photoUrl: photoUrl || null, mms: !!photoUrl,
    to, buyersIgnored, planned: 1, sentToday,
    sent: [{ buyer: 'REQUESTED — ' + to, channel: 'sms', to, messageId: res.id,
      from: res.from || '', smsSegments, photoUrl: photoUrl || null, mms: !!photoUrl,
      requestedSend: true, bulkSend: false, status: 'sent' }],
    skipped: [], failed: [],
    summary: {
      sends: 1, skipped: 0, failed: 0,
      note: `BUYER-REQUESTED SEND — deal-room link sent to ${to}${photoUrl ? ' (house photo attached — MMS)' : ''}. One buyer, on their request; not a blast.`,
    },
  });
}

exports.handler = async (event) => {
  try {
    return await handle(event, {});
  } catch (e) {
    return json(500, { error: 'Unexpected error — nothing was blasted.' });
  }
};
exports._test = {
  handle, readEnv, windowOpen, etDateString,
  normDealKey, dedupeKey, digits10, normEmail, validEmail,
  selectSmsPhone, selectEmail, buyerOptedOut, buyerSmsOptedIn, buyerEmailOptedIn, buyerOptInInfo, assertBuyerSafeNotes,
  renderSmsBlast, renderEmailBlast, subjectFor, approvedArvFor, validPhotoUrl, normalizeTestNumber,
  BUYER_PHONE, SELLER_GV_PHONE, TELNYX_MARKETS, canonicalMarket,
  DEFAULT_DAILY_CAP, DEFAULT_RUN_CAP, LOG_STORE, logStoreOptions,
};
