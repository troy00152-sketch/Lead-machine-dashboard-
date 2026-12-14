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
// Call opens the dialer IN PAGE on Buyer Match (Dec 12, 2026 — Troy:
// "Why the dialer don't open on this same page where I don't have to
// deport to somewhere else?"). index.html embeds dialer.html
// (?embed=buyer) in a modal — same manual-call/WebRTC stack, no
// navigation away, no forked call logic. dialerUrl() remains only as
// the fallback when no in-page handler is supplied.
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

  // Records carry state as a code ('FL') OR a full name ('Florida')
  // depending on source — normalize both (Dec 14, 2026: the Text
  // buyer modal read "No buyer number for this market" on a
  // Jacksonville deal because the state reaching it was not a code).
  var STATE_NAME_TO_CODE = {
    FLORIDA: 'FL', ALABAMA: 'AL', 'NORTH CAROLINA': 'NC', INDIANA: 'IN',
  };
  function normalizeState(state) {
    var s = String(state || '').trim().toUpperCase();
    return STATE_NAME_TO_CODE[s] || s;
  }

  // State code embedded in a full address ("2224 W 44th St,
  // Jacksonville, FL 32209" / "..., Florida 32209"), '' when absent.
  function stateFromAddress(address) {
    var a = String(address || '');
    var m = a.match(/,\s*(FL|AL|NC|IN)\b\s*\d{5}?\s*$/i);
    if (m) return m[1].toUpperCase();
    m = a.match(/,\s*(Florida|Alabama|North Carolina|Indiana)\b\s*\d{5}?\s*$/i);
    return m ? normalizeState(m[1]) : '';
  }

  // The market's buyer number for a US state ('FL', 'fl', 'Florida').
  // '' when the state has no buyer number yet (KC/Cleveland).
  function fromForState(state) {
    return BUYER_FROM_BY_STATE[normalizeState(state)] || '';
  }

  function marketForState(state) {
    return MARKET_BY_STATE[normalizeState(state)] || '';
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
  //   o.dealAddress — loaded deal's address; when set, the Text button
  //                   names that deal so button and composer agree
  //                   (Dec 14, 2026: a Birmingham buyer's Master
  //                   detail promised texting from the 205 while the
  //                   composer sent the loaded Jacksonville deal
  //                   from the 904, unexplained)
  //   o.buyerState  — buyer's home state (Master Buyers fallback)
  //   o.callOnclick — JS opening the in-page dialer panel; when set,
  //                   Call is a button, NEVER a navigating link.
  //   o.phoneType   — 'Mobile'/'Landline'/...; landline = Call ok,
  //                   Text disabled with the reason on the card.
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
    var call = o.callOnclick
      ? '<button class="btn small primary" onclick="event.stopPropagation();' + String(o.callOnclick) + '" title="Call from ' + escHtml(formatPhone(from)) + ' — dialer opens right here">📞 Call from ' + escHtml(formatPhone(from)) + '</button>'
      : '<a class="btn small primary" href="' + escHtml(dialerUrl(phone, from, market)) + '" target="_blank" rel="noopener" onclick="event.stopPropagation()" style="text-decoration:none" title="Call from ' + escHtml(formatPhone(from)) + ' in the Command Center Dialer">📞 Call from ' + escHtml(formatPhone(from)) + '</a>';
    if (/land/i.test(String(o.phoneType || ''))) {
      return call + ' <span class="btn small" style="opacity:.55;cursor:not-allowed" title="Landline — texts cannot be delivered to this number">💬 Landline — can\'t text</span>';
    }
    if (!o.textOnclick) return call;
    // Visible from-number on the Text button itself, same as Call —
    // the tooltip alone let the button promise one number while the
    // composer used the loaded deal's market number (Dec 14, 2026).
    var dealNote = o.dealAddress ? ' about ' + String(o.dealAddress) : '';
    // Tooltip must not claim a prefilled deal-room link that does not
    // exist (Dec 14, 2026: tooltip promised "deal-room link
    // prefilled" on 825 18th Pl SW while the modal blocked sending —
    // no room yet). o.hasRoomLink: true = link resolves, claim it;
    // false = checked, no room, say so; undefined = unknown here,
    // make no link claim either way.
    var linkNote = o.hasRoomLink === true ? ' — deal-room link prefilled'
      : o.hasRoomLink === false ? ' — deal-room link needed first (create the deal room before texting)'
      : ' — opens the text composer';
    var text = '<button class="btn small" onclick="event.stopPropagation();' + String(o.textOnclick) + '" title="Text this buyer' + escHtml(dealNote) + ' from ' + escHtml(formatPhone(from)) + escHtml(linkNote) + '">💬 Text from ' + escHtml(formatPhone(from)) + '</button>';
    return call + ' ' + text;
  }

  var api = {
    BUYER_FROM_BY_STATE: BUYER_FROM_BY_STATE,
    MARKET_BY_STATE: MARKET_BY_STATE,
    fromForState: fromForState,
    marketForState: marketForState,
    normalizeState: normalizeState,
    stateFromAddress: stateFromAddress,
    dialerUrl: dialerUrl,
    toE164: toE164,
    formatPhone: formatPhone,
    actionsHtml: actionsHtml,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.BuyerContactActions = api;
})(typeof window !== 'undefined' ? window : globalThis);
