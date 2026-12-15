/* Investor performance card + buyer detail — shared module (browser UMD,
   same pattern as assets/offer-math.js, assets/sellability.js and
   assets/buyer-map.js).
   XLeads Investors (Leadpipes) parity, within what our data actually has:
   - Performance card metrics: properties owned, avg purchase, portfolio
     value, flips (bundle field `fl`, added Nov 8 2026), score/tier,
     strategy pills.
   - Buyer detail: identity + contact, Landlord Insights, Flipper
     Insights, Buy Box / strategy. List row <-> detail <-> map pin all
     resolve to the same buyer record via its index in the current search
     results (globalIndex — the same index the map popup uses).
   NO-MAKEUP / DATA RULES (same doctrine as the rest of the dashboard):
   - Every figure comes from the ONE bundle record the list row shows.
     Nothing is re-derived from a second feed (the XLeads review found
     list-vs-detail disagreements; we do not repeat that).
   - 0 / missing means "not on file" and renders as an em dash, never
     "$0" and never an invented number. Flips render only when fl > 0;
     a flipper with fl = 0 shows "— (not on file)".
   - NO profit figures anywhere: our data has no deed buy-vs-sell
     history, so there is no gross profit, total profit, margin or
     "profit" line in the card or the detail. NO appreciation either:
     no appreciation field exists in the source data, so the detail
     omits it entirely instead of computing it.
   - A section with no real data is omitted, never padded: Landlord
     Insights appears only for landlords, Flipper Insights only for
     flippers. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.BuyerDetail = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  /* 0 in this dataset means "not on file", never $0 — render as an em dash. */
  function money(n) {
    if (n == null || n === 0 || n === '' || isNaN(Number(n))) return '—';
    return '$' + Math.round(Number(n)).toLocaleString('en-US');
  }

  /* Count: a real zero is a zero (0 properties on file); only null/blank
     is "not on file". Matches buyer-map.js count(). */
  function count(n) {
    if (n == null || n === '' || isNaN(Number(n))) return '—';
    return Number(n).toLocaleString('en-US');
  }

  /* Compact money for tight list cells: $140.3M, $2.3M, $254K, $999. */
  function shortMoney(n) {
    if (n == null || n === 0 || n === '' || isNaN(Number(n))) return '—';
    var v = Math.abs(Number(n));
    if (v >= 1000000) return '$' + (v / 1000000).toFixed(1).replace(/\.0$/, '') + 'M';
    if (v >= 1000) return '$' + Math.round(v / 1000) + 'K';
    return '$' + Math.round(v);
  }

  /* Flips: only a positive count is a count. 0 / missing = not on file. */
  function flips(n) {
    if (n == null || n === '' || isNaN(Number(n)) || Number(n) <= 0) return '—';
    return Number(n).toLocaleString('en-US');
  }
  function hasFlips(b) {
    return !!b && b.fl != null && !isNaN(Number(b.fl)) && Number(b.fl) > 0;
  }

  /* Strategy roles from the bundle `st` string ("Flipper+Landlord"). */
  function roles(b) {
    return String((b && b.st) || '').split('+').map(function (s) { return s.trim(); }).filter(Boolean);
  }
  function isFlipper(b) { return roles(b).indexOf('Flipper') !== -1; }
  function isLandlord(b) { return roles(b).indexOf('Landlord') !== -1; }
  function isLender(b) { return roles(b).indexOf('Lender') !== -1; }

  var PILL_COLORS = { Flipper: '#ff6b1a', Landlord: '#22c55e', Lender: '#3b82f6' };
  function pillsHtml(b) {
    return roles(b).map(function (r) {
      var c = PILL_COLORS[r] || '#9ca3af';
      return '<span style="display:inline-block;font-size:11px;font-weight:700;padding:2px 7px;border-radius:9px;color:#fff;background:' + c + '">' + esc(r) + '</span>';
    }).join(' ');
  }

  /* Buy box, same definition as the list row and the bundle build:
     strategy + avg purchase. Empty string when neither is on file. */
  /* Dec 15, 2026 (Troy): row/detail must show WHAT they buy — type,
     avg purchase, portfolio count, flips, price band — derived only
     from data on file, never invented. Band is the avg-purchase
     bucket on file, labeled as such. */
  function priceBand(ap) {
    var v = Number(ap) || 0;
    if (!v) return '';
    if (v < 25000) return 'under $25K band';
    if (v < 50000) return '$25K–$50K band';
    if (v < 100000) return '$50K–$100K band';
    if (v < 200000) return '$100K–$200K band';
    if (v < 350000) return '$200K–$350K band';
    return '$350K+ band';
  }
  function buyBoxText(b) {
    b = b || {};
    if (!b.ap && !b.pc && !(b.fl > 0) && (!b.st || b.st === 'Buyer')) return '';
    var parts = [];
    var type = (b.st && b.st !== 'Buyer') ? b.st : 'Buyer';
    parts.push(type);
    if (b.ap) parts.push('$' + Math.round(Number(b.ap) / 1000) + 'K avg buy');
    var band = priceBand(b.ap);
    if (band) parts.push(band);
    if (b.pc) parts.push(Number(b.pc).toLocaleString('en-US') + ' props');
    if (b.fl && Number(b.fl) > 0) parts.push(Number(b.fl).toLocaleString('en-US') + ' flips');
    return parts.join(' · ');
  }

  /* Performance-card metrics for the list row. `present` is false when the
     underlying field is not on file, so the row can render "—" for it. */
  function cardMetrics(b) {
    b = b || {};
    return [
      { key: 'flips', label: 'Flips', value: flips(b.fl), present: hasFlips(b) },
      { key: 'props', label: 'Properties', value: count(b.pc), present: (b.pc != null && b.pc !== '') },
      { key: 'avgbuy', label: 'Avg buy', value: money(b.ap), present: !!(b.ap && Number(b.ap) > 0) },
      { key: 'portval', label: 'Portfolio', value: money(b.pv), present: !!(b.pv && Number(b.pv) > 0) }
    ];
  }

  var TIER_COLORS = { A: '#22c55e', B: '#3b82f6', C: '#f59e0b', D: '#9ca3af' };
  function scoreChip(b) {
    var t = String((b && b.ti) || '').charAt(0);
    var c = TIER_COLORS[t] || '#9ca3af';
    var sc = (b && b.sc == null) ? '—' : (b.sc + '%');
    return '<span title="' + esc((b && b.ti) || '') + '" style="display:inline-block;min-width:52px;text-align:center;font-weight:700;font-size:12px;padding:3px 8px;border-radius:10px;color:#fff;background:' + c + '">' + esc(sc) + '</span>';
  }

  function kvRow(label, value) {
    return '<div style="display:flex;justify-content:space-between;gap:12px;padding:5px 0;border-bottom:1px solid var(--line)"><span style="color:var(--muted)">' + esc(label) + '</span><span style="font-weight:700;text-align:right">' + value + '</span></div>';
  }
  function sectionHead(title) {
    return '<div style="font-weight:800;font-size:13px;margin:14px 0 4px">' + esc(title) + '</div>';
  }

  /* Call + Text buttons for the phone row (Dec 11, 2026 — Troy: call
     AND text from the market's buyer number, in the Command Center,
     from-number shown). Delegates to BuyerContactActions when it
     loaded; falls back to the old tel: link when it did not, and when
     the buyer's state has no buyer number yet (KC/Cleveland).
     Master Buyers bundle records carry NO DNC flag, so no DNC block
     is possible here — the composer checks the same server buyer
     data Buyer Match reads before sending (Dec 14, 2026). The buyer
     name rides URL-encoded so a quote in a name cannot break the
     Text button's onclick attribute.
     dealCtx {address, state}: the deal currently loaded in the
     Command Center, when one is. The composer texts THAT deal from
     that deal's market number, so the buttons must promise the same
     deal + number (Dec 14, 2026: Birmingham buyer, Jacksonville
     deal loaded — button said 205, composer sent from the 904).
     No loaded deal = buyer's own market number, as before. */
  function mbPhoneActions(b, dealCtx) {
    var raw = String((b && b.p) || '').replace(/\D/g, '');
    if (!raw) return '—';
    var e164 = raw.length === 10 ? '+1' + raw : (raw.length === 11 && raw.charAt(0) === '1' ? '+' + raw : '');
    if (!e164) return esc(String(b.p));
    var A = (typeof window !== 'undefined' && window.BuyerContactActions) || (typeof globalThis !== 'undefined' && globalThis.BuyerContactActions) || (typeof BuyerContactActions !== 'undefined' ? BuyerContactActions : null);
    if (!A) return '<a href="tel:' + esc(e164) + '" style="color:#00d4ff">' + esc(String(b.p)) + '</a>';
    var nameEnc = '';
    try { nameEnc = encodeURIComponent(String((b && b.n) || '')).replace(/'/g, '%27'); } catch (e) { nameEnc = ''; }
    // encodeURIComponent leaves ' unescaped — a name like O'Brien
    // would terminate the Text button's single-quoted JS string.
    var dealState = (dealCtx && dealCtx.state) || '';
    var callState = dealState || (b && b.s) || '';
    return A.actionsHtml({
      phone: e164, dnc: false,
      dealState: dealState, dealAddress: (dealCtx && dealCtx.address) || '',
      hasRoomLink: dealCtx ? dealCtx.hasRoomLink : undefined,
      buyerState: (b && b.s) || '',
      /* Dec 14, 2026 (Troy): Master Buyers Call must open the dialer
         IN PAGE like Buyer Match — without callOnclick, actionsHtml
         falls back to a dialer.html link and Troy gets deported to
         the triple-line dialer. mbCallBuyer (index.html) opens the
         same in-page panel preset to this buyer + market number.
         With a deal loaded, call AND text both use that deal's
         market number — the number the buttons show. */
      callOnclick: "mbCallBuyer('" + e164 + "', '" + nameEnc + "', '" + esc(String(callState)) + "')",
      textOnclick: "mbTextBuyer('" + e164 + "', '" + nameEnc + "', '" + esc(String((b && b.s) || '')) + "')"
    });
  }

  /* Full buyer detail HTML for the modal body. opts: { rank, total,
     globalIndex, verifiedBadge } — verifiedBadge is the dashboard's own
     ✅ markup (or ''), passed in so this module stays data-only.
     Sections with no real data are omitted, never padded. */
  function detailHtml(b, opts) {
    b = b || {};
    opts = opts || {};
    /* '00000' is a junk placeholder ZIP in the source data (real records
       with no ZIP on file) — show the state only, never the placeholder. */
    var zip = (b.z && b.z !== '00000') ? b.z : '';
    var place = [b.c || '', b.s || '', zip].filter(Boolean).join(', ');
    var rank = (opts.rank != null) ? ('#' + opts.rank + (opts.total ? ' of ' + Number(opts.total).toLocaleString('en-US') : '') + ' · ') : '';
    var h = '<div style="font-size:13px;line-height:1.7">';
    h += '<div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px">';
    h += '<div><div style="font-weight:800;font-size:17px">' + esc(rank + (b.n || '—')) + '</div>';
    if (place) h += '<div style="color:var(--muted)">' + esc(place) + '</div>';
    h += '</div><div style="flex-shrink:0">' + scoreChip(b) + '</div></div>';
    var pills = pillsHtml(b);
    if (pills || opts.verifiedBadge) h += '<div style="margin-top:6px;display:flex;gap:6px;align-items:center;flex-wrap:wrap">' + pills + (opts.verifiedBadge || '') + '</div>';
    h += '<div style="margin-top:10px">';
    h += kvRow('📞 Phone', mbPhoneActions(b, opts.dealContext || null));
    /* Called marker slot (Dec 14, 2026 — Troy): index.html fills
       this from the Master Buyers called marks (✓ Called + time,
       Mark called / Undo) for this exact buyer's phone. */
    h += '<div id="mbCalledBadge" style="margin:6px 0"></div>';
    h += kvRow('📍 City / State / ZIP', place ? esc(place) : '—');
    h += '</div>';
    if (isLandlord(b)) {
      h += sectionHead('🏠 Landlord Insights');
      h += kvRow('Properties owned', count(b.pc));
      h += kvRow('Portfolio value', money(b.pv));
      h += kvRow('Avg purchase', money(b.ap));
    }
    if (isFlipper(b)) {
      h += sectionHead('🔄 Flipper Insights');
      h += kvRow('Flips', hasFlips(b) ? flips(b.fl) : '— <span style="font-weight:400;color:var(--muted)">(not on file)</span>');
      h += kvRow('Avg purchase', money(b.ap));
    }
    h += sectionHead('🎯 Buy Box');
    var bb = buyBoxText(b);
    h += '<div style="padding:5px 0">' + (bb ? esc(bb) : '<span style="color:var(--muted)">Buy box not on file</span>') + '</div>';
    if (b.ti) h += '<div style="color:var(--muted);font-size:12px">' + esc(b.ti) + '</div>';
    h += '<div style="font-size:11px;color:var(--muted);margin-top:14px;border-top:1px solid var(--line);padding-top:10px">All figures come from this buyer\u2019s Master Buyers record — the same record the list row shows. No profit or appreciation figures: the dashboard has no deed buy-vs-sell history, so none are shown.</div>';
    if (opts.globalIndex != null) {
      h += '<div style="display:flex;gap:8px;margin-top:14px;flex-wrap:wrap">';
      h += '<button onclick="mbShowOnMap(' + opts.globalIndex + ')" style="background:#00d4ff;color:#04121a;border:0;border-radius:8px;padding:7px 12px;font-weight:700;cursor:pointer">🗺️ View on map</button>';
      /* Portfolio: shown only when the caller passes a count. N > 0 opens
         the portfolio view; 0 renders an honest "none on file" line so the
         button is never a dead end. Undefined = pre-portfolio callers. */
      if (opts.portfolioCount != null && opts.portfolioCount > 0) {
        h += '<button onclick="mbOpenPortfolio(' + opts.globalIndex + ')" style="background:#22c55e;color:#fff;border:0;border-radius:8px;padding:7px 12px;font-weight:700;cursor:pointer">🏠 View portfolio (' + Number(opts.portfolioCount).toLocaleString('en-US') + ')</button>';
      }
      h += '<button onclick="mbFocusBuyer(' + opts.globalIndex + ')" style="background:#ff6b1a;color:#fff;border:0;border-radius:8px;padding:7px 12px;font-weight:700;cursor:pointer">📋 View in list</button>';
      h += '<button onclick="mbDownloadBuyer(' + opts.globalIndex + ')" style="background:#334155;color:#fff;border:0;border-radius:8px;padding:7px 12px;font-weight:700;cursor:pointer">⬇ Download buyer record</button>';
      h += '<button onclick="mbCloseDetail()" style="background:transparent;color:var(--muted);border:1px solid var(--line);border-radius:8px;padding:7px 12px;cursor:pointer">✕ Close</button>';
      h += '</div>';
      if (opts.portfolioCount === 0) h += '<div style="font-size:12px;color:var(--muted);margin-top:8px">No linked properties on file for this buyer.</div>';
    }
    h += '</div>';
    return h;
  }

  /* Download a text file inside the Command Center (Dec 7, 2026 —
     buyers open AND download here, nothing routes out to another
     system). Pure client-side: Blob + a temporary anchor; no server
     call, no new tab. Returns true when the download started. */
  function downloadTextFile(filename, text) {
    try {
      var blob = new Blob([String(text == null ? '' : text)], { type: 'text/plain;charset=utf-8' });
      var url = (window.URL || window.webkitURL).createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      setTimeout(function () { document.body.removeChild(a); (window.URL || window.webkitURL).revokeObjectURL(url); }, 500);
      return true;
    } catch (e) { return false; }
  }
  function buyerFileName(name) {
    var s = String(name || 'buyer').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'buyer';
    return 'buyer-' + s + '.txt';
  }

  return {
    esc: esc,
    money: money,
    count: count,
    shortMoney: shortMoney,
    flips: flips,
    hasFlips: hasFlips,
    roles: roles,
    isFlipper: isFlipper,
    isLandlord: isLandlord,
    isLender: isLender,
    pillsHtml: pillsHtml,
    buyBoxText: buyBoxText,
    priceBand: priceBand,
    cardMetrics: cardMetrics,
    scoreChip: scoreChip,
    detailHtml: detailHtml,
    mbPhoneActions: mbPhoneActions,
    downloadTextFile: downloadTextFile,
    buyerFileName: buyerFileName
  };
});
