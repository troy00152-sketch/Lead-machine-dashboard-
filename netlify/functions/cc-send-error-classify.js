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

// ---- bad-number delivery failures (Dec 18, 2026 audit) ----
// Troy's rule: bad numbers tag 'bad-number', never re-text, never DND.
// The guards all READ that tag, but nothing ever WROTE it from a
// delivery failure — a landline/invalid number stayed re-textable via
// re-enrollment, retry-failed, and follow-ups. Codes that prove the
// NUMBER is bad (not the message):
//   30003 unreachable handset / 30005 unknown destination /
//   30006 landline (Twilio-era codes still present in old threads)
//   40001 landline / 40012 invalid destination (Telnyx; both seen
//   live in the Dec 1/3 failure censuses)
// Spam blocks are NOT bad numbers: 40002 (temporary) / 40003
// (permanent) / 40015 (Telnyx internal filter) / 30007 mean the
// carrier filtered the MESSAGE — the number may be perfectly good,
// so tagging it bad-number would kill a live lead. 40002 was most of
// Dec 18's 166 failures (15%); that handling stays as-is (no tag, no
// auto-retry — retrying into a spam filter makes it worse).
const BAD_NUMBER_CODES = ['30003', '30005', '30006', '40001', '40012'];
const BAD_NUMBER_RE = new RegExp('\\b(' + BAD_NUMBER_CODES.join('|') + ')\\b');
// Accepts a thread message ({failureCode, failureReason}), a bare
// code, or a reason string. Only the failure fields are read — a
// message BODY containing one of these numbers is not a failure code.
function isBadNumberFailure(msgOrCode) {
  if (!msgOrCode) return false;
  if (typeof msgOrCode === 'object') {
    return BAD_NUMBER_RE.test(String(msgOrCode.failureCode || '')) ||
      BAD_NUMBER_RE.test(String(msgOrCode.failureReason || ''));
  }
  return BAD_NUMBER_RE.test(String(msgOrCode));
}
// True when the thread proves this number is bad AND nothing since
// proves it works: a later inbound, or a later sent/delivered
// outbound, means the number is reachable and must not be tagged.
function threadBadNumberFailure(messages) {
  const msgs = Array.isArray(messages) ? messages : [];
  let badAt = null;
  for (const m of msgs) {
    if (m && m.dir === 'out' && m.status === 'failed' && isBadNumberFailure(m)) {
      badAt = Math.max(badAt || 0, Number(m.at || 0));
    }
  }
  if (badAt == null) return false;
  return !msgs.some((m) => m && Number(m.at || 0) > badAt &&
    (m.dir === 'in' || (m.dir === 'out' && (m.status === 'sent' || m.status === 'delivered'))));
}

module.exports = {
  classifySendError,
  isDestinationRejection,
  isSuspensionFault,
  BAD_NUMBER_CODES,
  isBadNumberFailure,
  threadBadNumberFailure,
};
