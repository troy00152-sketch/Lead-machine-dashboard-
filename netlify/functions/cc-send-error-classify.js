// netlify/functions/cc-send-error-classify.js
// Pure classifier for Telnyx/workflow send errors: is a failed send
// the fault of ONE destination (this number can never receive texts
// from this profile), or is it market-wide (the campaign / profile /
// account itself is suspended, or the provider is down)?
//
// Dec 5, 2026 — the Carolina stall: Luz Barahona +17876043446 sat
// head-of-line from Dec 4 because Telnyx rejects her number
// ("region 'PR' not whitelisted on the messaging profile") and the
// engine treated every send error that was not a bad phone as a
// provider fault — break, stay queued, retry the same record every
// tick forever. A destination rejection must end ONLY that record;
// a genuine suspension must still pause the whole market.
//
// Ordering matters: suspension patterns are checked FIRST and are
// deliberately specific (they must name the campaign, the messaging
// profile, the account, auth, rate limits, or billing). A suspension
// error that happens to mention a region ("campaign suspended for
// region PR") must never end the record. A destination error that
// happens to say "blocked" ("destination blocked") must never pause
// the market — "blocked" alone is never a suspension signal.
//
// Pure and dependency-free on purpose: the engine, the watchdog, and
// the tests all require it directly, and a missing module must never
// break the watchdog (its require there is guarded).
'use strict';

// ---- destination: this number / region can never receive texts ----
// The Luz case: "The destination region 'PR' is not whitelisted on
// the messaging profile". Also covers the carrier's other
// destination wordings — landline, invalid destination, disconnected
// number, recipient opted out, destination country not allowed.
const DESTINATION_PATTERNS = [
  /not whitelisted/i,
  /(destination|country|region|number)[^.]{0,60}(not allowed|not supported|not permitted|blocked|denied)/i,
  /not a valid (us )?phone number/i,
  /invalid (destination|recipient|phone|to) (number|address)/i,
  /landline/i,
  /not a mobile/i,
  /not sms[- ]?capable/i,
  /cannot receive (sms|text)/i,
  /not allowed to send (messages? )?to/i,
  /unreachable/i,
  /opted out/i,
  /number[^.]{0,40}(disconnected|deactivated|not in service)/i,
];

// ---- suspension: the campaign / profile / account itself ----
// Market-wide. Ending records here would burn the queue while the
// real problem (a suspended campaign, a dead key, an empty wallet)
// sits untouched.
const SUSPENSION_PATTERNS = [
  /suspend/i,
  /campaign[^.]{0,60}(not approved|rejected|disabled|blocked|paused|expired)/i,
  /(messaging profile|profile)[^.]{0,60}(disabled|not approved|rejected|blocked)/i,
  /account[^.]{0,60}(suspended|disabled|blocked|closed)/i,
  /unauthorized|invalid (api )?key|authentication failed|invalid credentials/i,
  /rate limit|too many requests|429/i,
  /insufficient (funds|balance|credit)|payment (failed|declined)|balance too low/i,
  /not authorized to send|permission denied/i,
  // Dec 5, 2026 (Part 2, R3): CONFIG faults are market-wide, not
  // per-record. A missing TELNYX_API_KEY, a market with no sender
  // numbers, or an unknown market means NOTHING in the market can
  // send — ending records 3 ticks at a time here would burn the
  // queue while the real problem (a missing key / unconfigured
  // market) sits untouched. These classify as suspension: break,
  // stay queued, no fault budget spent. A genuine Telnyx outage
  // (500 / timeout) stays 'provider' and still counts — see the
  // engine test. (telnyx-lib.js: the key check at :163–175, the
  // sender-pool checks at :86–92.)
  /TELNYX_API_KEY[^.]{0,60}(not configured|missing|not set|unset)/i,
  /no sender numbers? configured/i,
  /unknown market/i,
];

function classifySendError(message) {
  const s = String(message || '');
  if (!s) return 'provider';
  for (const p of SUSPENSION_PATTERNS) {
    if (p.test(s)) return 'suspension';
  }
  for (const p of DESTINATION_PATTERNS) {
    if (p.test(s)) return 'destination';
  }
  // Everything else (Telnyx 500, timeouts, unknown) is a provider
  // fault: retry the record, never end it, never pause the market
  // on the record's behalf.
  return 'provider';
}

function isDestinationRejection(message) {
  return classifySendError(message) === 'destination';
}

function isSuspensionFault(message) {
  return classifySendError(message) === 'suspension';
}

module.exports = {
  classifySendError,
  isDestinationRejection,
  isSuspensionFault,
};
