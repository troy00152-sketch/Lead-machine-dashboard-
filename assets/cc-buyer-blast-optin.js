// assets/cc-buyer-blast-optin.js — Buyer Blast opt-in gate (visible layer).
// Dec 20, 2026 final-elite r2: the server (cc-buyer-blast.js) already
// refuses every blast recipient without explicit opt-in, but the panel
// never showed the concept — matched buyers looked textable, then all
// were skipped server-side as no_opt_in. This pure module is the one
// client-side source for opt-in status/source/date so the panel can
// show, per buyer, exactly what is (and is not) on file.
//
// HONESTY RULE: opt-in is never invented. Only an explicit record
// counts — smsOptIn/emailOptIn === true, an opt-in tag, or a consent
// object with sms/email === true. Source/date are shown ONLY when the
// record carries them; an opted-in buyer with neither reads
// "source/date not on file", and a buyer with no opt-in record reads
// "no opt-in on file — excluded". A buyer-match row (no opt-in fields
// at all) is therefore excluded, never assumed opted in.
// Opt-out always wins over opt-in (dnd / dnc tag / smsDnd / emailDnd /
// suppression), mirroring the server selectors.
(function (root) {
  'use strict';

  var NO_OPT_IN_LABEL = 'no opt-in on file — excluded';

  function tags(b) {
    return (b && Array.isArray(b.tags)) ? b.tags.map(function (t) { return String(t).toLowerCase(); }) : [];
  }
  function str(v) {
    var s = String(v == null ? '' : v).trim();
    return s ? s.slice(0, 120) : '';
  }
  function firstStr(b, keys) {
    for (var i = 0; i < keys.length; i++) {
      var s = str(b && b[keys[i]]);
      if (s) return s;
    }
    return '';
  }
  // Consent sub-objects already used in this codebase (buyer-optin-dec11
  // record shape: consent:{sms:true,source,timestamp}; suppression:{stopped}).
  function consentObj(b, channel) {
    if (!b || typeof b !== 'object') return null;
    var objs = [b[channel + 'Consent'], b.consent, b.optIn, b[channel + 'OptInRecord']];
    for (var i = 0; i < objs.length; i++) {
      var o = objs[i];
      if (o && typeof o === 'object' && (o[channel] === true || o.optedIn === true || o.consented === true)) return o;
    }
    return null;
  }
  function optedOut(b, channel) {
    if (!b) return false; // no record = no opt-in on file, not an opt-out
    if (b.dnd === true || tags(b).indexOf('dnc') >= 0) return true;
    if (channel === 'sms' && b.smsDnd === true) return true;
    if (channel === 'email' && b.emailDnd === true) return true;
    if (b.suppression && b.suppression.stopped) return true;
    return false;
  }
  function explicitOptIn(b, channel) {
    if (!b) return false;
    if (channel === 'sms' && (b.smsOptIn === true || b.smsOptedIn === true)) return true;
    if (channel === 'email' && (b.emailOptIn === true || b.emailOptedIn === true)) return true;
    var t = tags(b);
    if (t.indexOf(channel + '-opt-in') >= 0 || t.indexOf('buyer-opt-in') >= 0 || t.indexOf('opted-in') >= 0) return true;
    return !!consentObj(b, channel);
  }

  // -> { optedIn, status:'opted-in'|'no-opt-in'|'opted-out',
  //      source:''|string, date:''|string, label }
  function optInStatus(b, channel) {
    channel = channel === 'email' ? 'email' : 'sms';
    if (optedOut(b, channel)) {
      return { optedIn: false, status: 'opted-out', source: '', date: '',
        label: 'opted out / DND — excluded' };
    }
    if (!explicitOptIn(b, channel)) {
      return { optedIn: false, status: 'no-opt-in', source: '', date: '', label: NO_OPT_IN_LABEL };
    }
    var c = consentObj(b, channel) || {};
    var source = firstStr(b, [channel + 'OptInSource', 'optInSource', 'consentSource', channel + 'ConsentSource'])
      || str(c.source);
    var date = firstStr(b, [channel + 'OptInDate', channel + 'OptInAt', 'optInDate', 'optInAt', 'consentDate', 'consentAt'])
      || str(c.timestamp) || str(c.date) || str(c.at);
    var label = 'opted in'
      + (source ? ' · source: ' + source : ' · source not on file')
      + (date ? ' · ' + date : ' · date not on file');
    return { optedIn: true, status: 'opted-in', source: source, date: date, label: label };
  }

  // Confirmed mobile, server-identical: type mobile AND dnc === false.
  // (The old panel check `!p.dnc` let unknown-DNC numbers look textable.)
  function confirmedMobile(b) {
    var phones = (b && Array.isArray(b.phones)) ? b.phones : [];
    for (var i = 0; i < phones.length; i++) {
      var p = phones[i];
      if (p && /mobi/i.test(String(p.type || '')) && p.dnc === false) return p;
    }
    return null;
  }

  // Split matched buyers the way the server will: eligible only with
  // opt-in AND a confirmed mobile. Everyone else is excluded WITH the
  // reason shown — never silently dropped, never assumed opted in.
  function gateBuyers(buyers, channel) {
    channel = channel === 'email' ? 'email' : 'sms';
    var eligible = [], excluded = [];
    (Array.isArray(buyers) ? buyers : []).forEach(function (b) {
      var info = optInStatus(b, channel);
      if (!info.optedIn) { excluded.push({ buyer: b, optIn: info, reason: info.label }); return; }
      if (channel === 'sms' && !confirmedMobile(b)) {
        excluded.push({ buyer: b, optIn: info, reason: 'opted in, but no confirmed mobile (type mobile, DNC explicitly clear) — excluded' });
        return;
      }
      eligible.push({ buyer: b, optIn: info });
    });
    return { eligible: eligible, excluded: excluded };
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  // The visible gate banner for the top of the Buyer Blast panel.
  // counts optional: {eligible, excluded} from gateBuyers().
  function gateBannerHtml(counts) {
    var line = '';
    if (counts && typeof counts.eligible === 'number') {
      line = '<div style="margin-top:6px"><strong>' + counts.eligible + '</strong> opted-in buyer'
        + (counts.eligible === 1 ? '' : 's') + ' can receive this blast · <strong>'
        + (counts.excluded || 0) + '</strong> excluded (no opt-in on file, opted out, or no confirmed mobile).</div>';
    }
    return '<div id="bbOptInGate" style="background:#3a2b00;border:1px solid #8a6d1a;border-radius:10px;padding:12px 14px;font-size:13px;margin-bottom:14px">'
      + '🔒 <strong>Opt-in required — no buyer blast without opt-in.</strong> '
      + 'Only buyers with an explicit opt-in on record (with its source and date, shown per buyer below) can be blasted. '
      + 'A matched buyer with <strong>' + NO_OPT_IN_LABEL + '</strong> stays out — call them instead; '
      + '“send me the info” on a call permits that one-to-one text, not a blast. Opt-in is never assumed or invented.'
      + line + '</div>';
  }

  // Per-buyer badge shown next to every recipient / excluded row.
  function rowBadgeHtml(b, channel) {
    var info = optInStatus(b, channel);
    if (info.optedIn) {
      return '<span class="badge green" style="font-size:10px">✅ ' + esc(info.label) + '</span>';
    }
    return '<span class="badge" style="font-size:10px;background:#3a2b00;color:#f5c542;border:1px solid #8a6d1a">🔒 '
      + esc(info.label) + '</span>';
  }

  function excludedHtml(excluded) {
    var list = Array.isArray(excluded) ? excluded : [];
    if (!list.length) return '';
    return '<details style="margin-top:12px" open><summary style="cursor:pointer;font-size:13px;color:var(--muted)">🚫 '
      + list.length + ' matched buyers excluded — opt-in gate (click to hide)</summary>'
      + '<div style="margin-top:8px;font-size:13px;color:var(--muted)">'
      + list.map(function (x) {
          var name = (x.buyer && x.buyer.name) || x.name || 'unknown';
          return '<div style="padding:6px 0;border-bottom:1px solid var(--line)">🔒 ' + esc(name)
            + ' — ' + esc(x.reason || (x.optIn && x.optIn.label) || NO_OPT_IN_LABEL) + '</div>';
        }).join('')
      + '</div></details>';
  }

  var api = {
    NO_OPT_IN_LABEL: NO_OPT_IN_LABEL,
    optInStatus: optInStatus,
    confirmedMobile: confirmedMobile,
    gateBuyers: gateBuyers,
    gateBannerHtml: gateBannerHtml,
    rowBadgeHtml: rowBadgeHtml,
    excludedHtml: excludedHtml,
  };
  root.CcBuyerBlastOptIn = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
