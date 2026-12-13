'use strict';
/**
 * offer-loi.js — the dedicated make-me-an-offer brain (Dec 12, 2026,
 * Troy): a seller saying "make me an offer" (exact variants) gets
 * Gemini comps run automatically and a nice Letter of Intent by SMS
 * in their own thread — no condition stall, no see-the-house-first
 * deflection, no invented number. The HOW (Gemini comps + listing
 * check in-process) lives in netlify/functions/cc-offer-loi.js; the
 * handler (step 8.65) decides WHEN. This module is pure: trigger
 * shapes, LOI copy, dedupe, counter math. No I/O, no sends.
 *
 * Boundaries locked by Troy:
 *  - A seller NAMING their own price ("will 300k work?", "I want
 *    300k") is NOT a make-offer turn (Dec 10 Suzanna correction) —
 *    isMakeOfferAsk requires offer-word ask shapes only.
 *  - Booked / sealed / listed / have-offer silence runs BEFORE this
 *    path in the handler; a listed subject is a PASS, no LOI.
 *  - One LOI per thread: loiAlreadySent blocks a duplicate; a repeat
 *    ask gets a short pointer to the LOI already sent.
 *  - Counter only within MAO: never state a number above MAO.
 *  - LOI terms (Troy, Dec 12): cash as-is, 15-day due diligence,
 *    $100 earnest money, close within 30 days after the Effective
 *    Date, buyer pays closing costs, expires 11:59 PM the day after
 *    delivery, clear title, possession at closing. Signed only
 *    Direct Property Buyers. MAO/ARV never printed.
 */

// Exact make-offer ask shapes. Imperative/question forms asking for
// OUR offer. Deliberately narrower than guards.isPriceAsk ("how much
// would you pay" stays on the existing priced/qualify path): this is
// the dedicated LOI trigger Troy tests with "make me an offer".
const MAKE_OFFER_PATTERNS = [
  // make/send/give (me) (an|and|the|your) offer — "and" is the Nov 13
  // typo Troy himself texted ("Make me and offer").
  /\b(make|send|give)\s+(me\s+)?(an|and|the|your)\s+offer\b/i,
  /\b(make|send)\s+offer\b/i,
  /\btell me\s+(the|your)\s+offer\b/i,
  /\bwhat'?s\s+your\s+offer\b/i,
  /\bwhat\s+is\s+your\s+offer\b/i,
  /\bwhat\s+offer\s+(can|would|could|will)\s+you\b/i,
];

function isMakeOfferAsk(text) {
  const t = String(text || '');
  return MAKE_OFFER_PATTERNS.some((re) => re.test(t));
}

// Our LOI marker in thread history. Both strings ride every LOI this
// flow sends; a failed send never counts (it never went out).
const LOI_MARKER = /letter of intent/i;
const LOI_SIGNER = /direct property buyers/i;

function loiAlreadySent(history) {
  const msgs = Array.isArray(history) ? history : [];
  for (let i = msgs.length - 1; i >= 0; i--) {
    const m = msgs[i];
    if (!m || m.direction !== 'outbound' || !m.body) continue;
    if (m.status === 'failed') continue;
    if (LOI_MARKER.test(m.body) && LOI_SIGNER.test(m.body)) return m;
  }
  return null;
}

/** The dollar amount our sent LOI stated (purchase price line), or null. */
function loiSentAmount(history) {
  const m = loiAlreadySent(history);
  if (!m) return null;
  const hit = String(m.body).match(/purchase price:\s*\$([\d,]+)/i);
  if (!hit) return null;
  const n = Number(hit[1].replace(/,/g, ''));
  return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * Seller-named dollar ask in a counter ("I need 80k", "can you do
 * $85,000", "make it 90k and we have a deal"). Returns the amount or
 * null. Bare numbers without $/k never count — a year or a sqft
 * figure must not read as a price.
 */
function parseNamedAsk(text) {
  const t = String(text || '');
  const m = t.match(/\$\s?([\d,]{2,})(?:\.\d+)?\s?([kKmM])?\b/)
    || t.match(/\b(\d{2,3})\s?k\b/i);
  if (!m) return null;
  let amt = Number(String(m[1]).replace(/,/g, ''));
  if (!Number.isFinite(amt) || amt <= 0) return null;
  const suffix = (m[2] || (/k\b/i.test(m[0]) ? 'k' : '')).toLowerCase();
  if (suffix === 'k' && amt < 1000) amt *= 1000;
  if (suffix === 'm' && amt < 1000) amt *= 1000000;
  return Math.round(amt);
}

/**
 * Counter decision after an LOI is out. NEVER above MAO.
 *  - ask <= MAO: accept the seller's number.
 *  - ask > MAO: counter at the midpoint of our LOI number and their
 *    ask, capped at MAO (rounded to $500).
 *  - no MAO on file: null — no number is stated blind.
 */
function counterDecision({ ask, mao, lao }) {
  const a = Number(ask); const cap = Number(mao); const open = Number(lao);
  if (!Number.isFinite(a) || a <= 0) return null;
  if (!Number.isFinite(cap) || cap <= 0) return null;
  if (a <= cap) return { action: 'accept', amount: Math.round(a) };
  const base = Number.isFinite(open) && open > 0 && open < a ? open : cap;
  let amount = Math.round(((base + a) / 2) / 500) * 500;
  if (amount > cap) amount = Math.floor(cap / 500) * 500;
  if (amount <= 0) amount = Math.round(cap);
  return { action: 'counter', amount: Math.min(amount, Math.round(cap)) };
}

/**
 * Expiry label: 11:59 PM the day after delivery, in the bot timezone.
 * "tomorrow, Sun Dec 14 at 11:59 PM" — computed from injected now so
 * tests pin it exactly.
 */
function expiryLabel(now, timeZone) {
  const tz = timeZone || 'America/New_York';
  const base = now instanceof Date ? now : new Date(now || Date.now());
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz, year: 'numeric', month: 'numeric', day: 'numeric',
  }).formatToParts(base);
  const get = (k) => Number(parts.find((p) => p.type === k).value);
  // Noon UTC on the delivery date + 1 day: weekday/date read in tz
  // stays on the intended calendar day across DST edges.
  const expiry = new Date(Date.UTC(get('year'), get('month') - 1, get('day') + 1, 12));
  const label = new Intl.DateTimeFormat('en-US', {
    timeZone: tz, weekday: 'short', month: 'short', day: 'numeric',
  }).format(expiry);
  return `tomorrow, ${label} at 11:59 PM`;
}

function money(n) {
  return '$' + Math.round(Number(n)).toLocaleString('en-US');
}

/**
 * The LOI SMS — one text, in the seller's thread, signed only
 * Direct Property Buyers. Amount is the opening offer (LAO);
 * ARV/MAO/repairs never appear.
 */
function buildLoiSms({ firstName, address, amount, now, timeZone }) {
  const hi = firstName ? `Hi ${firstName} — ` : 'Hi — ';
  return [
    `${hi}here's our offer in writing for ${address}.`,
    '',
    'Letter of Intent — Direct Property Buyers',
    `Purchase price: ${money(amount)} cash, as-is — no repairs, no cleaning, leave anything you don't want`,
    'Earnest money: $100',
    'Due diligence: 15 days',
    'Closing: within 30 days after the Effective Date (the date we both sign), through a licensed title company — we pay the closing costs',
    'Title: clear title at closing; possession at closing',
    `This offer expires ${expiryLabel(now, timeZone)}.`,
    '',
    "If that works, reply yes and we'll send the purchase agreement to sign. Any questions, just reply here.",
    'This letter of intent is a good-faith statement of terms; a binding agreement exists only when we both sign a purchase agreement.',
    '— Direct Property Buyers',
  ].join('\n');
}

function buildCounterSms({ decision }) {
  if (!decision) return null;
  if (decision.action === 'accept') {
    return `That works — we can do ${money(decision.amount)} cash, as-is, same terms as the letter of intent I sent. Reply yes and we'll send the purchase agreement to sign.\n— Direct Property Buyers`;
  }
  return `Appreciate you coming back straight. The most we can do is ${money(decision.amount)} cash, as-is, same terms as the letter of intent I sent. If that works, reply yes and we'll send the purchase agreement to sign.\n— Direct Property Buyers`;
}

function buildLoiPointerSms({ amount }) {
  const price = amount ? ` at ${money(amount)} cash, as-is` : '';
  return `The letter of intent I sent is our offer in writing${price} — same terms, and it's still open until it expires. If it works, reply yes and we'll send the purchase agreement to sign.\n— Direct Property Buyers`;
}

module.exports = {
  isMakeOfferAsk,
  loiAlreadySent,
  loiSentAmount,
  parseNamedAsk,
  counterDecision,
  expiryLabel,
  buildLoiSms,
  buildCounterSms,
  buildLoiPointerSms,
  money,
};
