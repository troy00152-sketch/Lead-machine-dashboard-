// assets/buyer-contact-actions.js — Buyer-card Call + Text actions.
// Dec 11, 2026 (Troy, voice): clicking a buyer in Buyer Match AI /
// Master Buyers must call AND text that buyer from the market's OWN
// buyer number, in the Command Center — no tel: handoff to the device
// dialer, the from-number shown on the button, and a visible Text
// button next to Call that opens the text composer prefilled with the
// deal-room link. DNC numbers get NO Call and NO Text button at all.
//
// From-numbers (Troy, Dec 11, 2026 — one per market, the market's
// dedicated buyer number; mirror of telnyx-lib BUYER_BLAST_SENDERS):
//   FL Jacksonville  (904) 561-1969 — purchased Dec 11, 2026
//   AL Birmingham    (205) 880-9829
//   NC Greenville    (252) 751-1885
//   IN Indianapolis  (317) 463-6743
// Kansas City / Cleveland have no buyer number bought yet: those cards
// keep the old tel: link (unchanged behavior) until Troy buys one.
//
// Call goes to the Command Center Dialer prefilled (?to=&from=&market=)
// — index.html has no WebRTC client, so a headless call POST from the
// card would dial the buyer with no agent leg (the Dec 5 / Dec 11
// ringing-into-silence shape). Troy taps Call once on the Dialer and
// the existing manual-call path dials from the buyer number.
// Text opens the in-page composer (bmTextBuyer / mbTextBuyer in
// index.html); the composer sends via cc-buyer-blast action
// 'send-requested' — a one-to-one buyer-requested send, logged as such,
// never a blast.
//
// Pure functions only (no DOM reads) so this file unit-tests in Node:
// run node buyer-florida-904-regression.js. The two pages include it
// as a plain <script> and call BuyerContactActions.actionsHtml().
(function (root) {
  'use strict';

  var BUYER_FROM_BY_STATE = {
    FL: '+19045611969', // Jacksonville — 904-561-1969
    AL: '+12058809829', // Birmingham — 205-880-9829
    NC: '+12527511885', // Greenville — 252-751-1885
    IN: '+13174636743', // Indianapolis — 317-463-6743
  };
  var MARKET_BY_STATE = {
    FL: 'florida',
    AL: 'alabama',
    NC: 'carolina',
    IN: 'indianapolis',
  };

  function digits(v) { return String(v == null ? '' : v).replace(/\D/g, ''); }

  function toE164(v) {
    var d = digits(v);
    if (d.length === 10) return '+1' + d;
    if (d.length === 11 && d.charAt(0) === '1') return '+' + d;
    return '';
  }

  function formatPhone(e164) {
    var d = digits(e164);
    if (d.length === 11 && d.charAt(0) === '1') d = d.slice(1);
    if (d.length !== 10) return String(e164 || '');
    return '(' + d.slice(0, 3) + ') ' + d.slice(3, 6) + '-' + d.slice(6);
  }

  function escHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  // The market's buyer number for a US state code ('FL', 'fl', ...).
  // '' when the state has no buyer number yet (KC/Cleveland).
  function fromForState(state) {
    var s = String(state || '').trim().toUpperCase();
    return BUYER_FROM_BY_STATE[s] || '';
  }

  function marketForState(state) {
    var s = String(state || '').trim().toUpperCase();
    return MARKET_BY_STATE[s] || '';
  }

  // Dialer deep link: prefill the buyer number, select the market's
  // buyer number as caller ID, set the market. The Dialer applies it
  // on load (applyDeepLink in dialer.html).
  function dialerUrl(to, from, market) {
    var t = toE164(to);
    var f = toE164(from);
    var m = String(market || '').trim().toLowerCase();
    var u = '/dialer.html?to=' + encodeURIComponent(t.replace(/^\+/, ''));
    if (f) u += '&from=' + encodeURIComponent(f);
    if (m) u += '&market=' + encodeURIComponent(m);
    return u;
  }

  // Buttons for ONE buyer phone.
  //   o.phone       — the buyer phone (any format)
  //   o.dnc         — true blocks Call AND Text (no link, no button)
  //   o.dealState   — state of the deal on screen (Buyer Match); wins
  //   o.buyerState  — buyer's home state (Master Buyers fallback)
  //   o.textOnclick — JS for the Text button, e.g.
  //                   "bmTextBuyer(3, '+19047075275')" (caller-built,
  //                   phone digits only) — null/'' hides Text.
  // Returns an HTML string. DNC renders a disabled label, never a link.
  function actionsHtml(o) {
    o = o || {};
    var phone = toE164(o.phone);
    if (!phone) return '<span style="color:var(--muted);font-size:12px">No phone on file</span>';
    if (o.dnc === true) {
      return '<span class="btn small" style="opacity:.55;cursor:not-allowed" title="DNC — do not call or text this number">📵 DNC — do not call/text</span>';
    }
    var from = fromForState(o.dealState) || fromForState(o.buyerState);
    if (!from) {
      // No buyer number for this market yet — device dialer handoff,
      // exactly as before. Never invent a from-number.
      return '<a class="btn small" href="tel:' + escHtml(phone) + '" onclick="event.stopPropagation()" style="text-decoration:none">📞 ' + escHtml(formatPhone(phone)) + '</a>';
    }
    var market = marketForState(o.dealState) || marketForState(o.buyerState);
    var call = '<a class="btn small primary" href="' + escHtml(dialerUrl(phone, from, market)) + '" target="_blank" rel="noopener" onclick="event.stopPropagation()" style="text-decoration:none" title="Call from ' + escHtml(formatPhone(from)) + ' in the Command Center Dialer">📞 Call from ' + escHtml(formatPhone(from)) + '</a>';
    if (!o.textOnclick) return call;
    var text = '<button class="btn small" onclick="event.stopPropagation();' + String(o.textOnclick) + '" title="Text this buyer from ' + escHtml(formatPhone(from)) + ' — deal-room link prefilled">💬 Text</button>';
    return call + ' ' + text;
  }

  var api = {
    BUYER_FROM_BY_STATE: BUYER_FROM_BY_STATE,
    MARKET_BY_STATE: MARKET_BY_STATE,
    fromForState: fromForState,
    marketForState: marketForState,
    dialerUrl: dialerUrl,
    toE164: toE164,
    formatPhone: formatPhone,
    actionsHtml: actionsHtml,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.BuyerContactActions = api;
})(typeof window !== 'undefined' ? window : globalThis);
