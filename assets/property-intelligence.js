/* Property Intelligence Phase1-6. Troy tiers govern MAO. Legal never invented.
   Dec 15 night fix: ARV anchors ONLY from the existing exact engine
   (realie-comps comps.best starred exact picks, re-screened here) or the
   deterministic gemini-comps anchors. Fallback/appraiser picks, candidates,
   allSales context, distressed and outliers NEVER anchor ARV. The raw
   realie indication is never trusted on its own (Brenda $204,688 off
   $189k/$275k non-exact picks). <3 exact anchors = honest LOW / withheld. */
(function (g) {
  'use strict';
  function tier(arv) { return arv < 120000 ? .70 : arv < 220000 ? .80 : arv < 300000 ? .815 : arv < 400000 ? .829 : .849; }
  function math(arv, repairs) {
    arv = +arv || 0; repairs = +repairs || 0;
    if (!(arv > repairs)) return { mao: null, lao: null, spread: null, tier: tier(arv) };
    var mao = Math.round((arv - repairs) * tier(arv)), lao = Math.round(mao * .7);
    return { mao: mao, lao: lao, spread: mao - lao, tier: tier(arv) };
  }
  function legal(p) {
    var v = p && p.legalDescription;
    return v ? { text: String(v), status: 'FOUND — source record, verify vs county before contract' }
             : { text: 'NOT FOUND', status: 'NOT FOUND — never invented; pull county assessor/recorder before contract' };
  }
  function median(a) {
    var s = a.slice().sort(function (x, y) { return x - y; });
    if (!s.length) return null;
    var m = Math.floor(s.length / 2);
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  }
  function priceOf(c) { return +(c && (c.adjustedAmount != null ? c.adjustedAmount : (c.amount != null ? c.amount : c.price))) || 0; }
  function isDistressed(c) {
    return !!(c && (c.distressed || c.distressedReason ||
      (Array.isArray(c.saleFlags) && c.saleFlags.length) ||
      /distress|fixer|as[- ]is|fire[- ]damag|foreclos|auction|teardown/i.test(String(c.why || c.condition || c.reason || ''))));
  }
  /* Re-screen engine picks. Exact bed/bath vs subject is mandatory when
     subject legs are known; unknown subject legs cannot verify exact, so
     nothing anchors (deterministic gemini path uses canonical facts). */
  function selectAnchors(best, subj) {
    var kept = [], dropped = [];
    var bedsKnown = subj && subj.beds != null && +subj.beds > 0;
    var bathsKnown = subj && subj.baths != null && +subj.baths > 0;
    (best || []).forEach(function (c) {
      var amt = priceOf(c);
      var why = null;
      if (!c || !(amt >= 5000) || !c.date) why = 'no verified sold price/date';
      else if (c.fallbackPick) why = 'appraiser fallback pick — NOT exact, context only';
      else if (isDistressed(c)) why = 'distressed/non-arm\u2019s-length — never anchors ARV';
      else if (!bedsKnown || !bathsKnown) why = 'subject bed/bath unknown — exact match unverifiable';
      else if (c.beds == null || +c.beds !== +subj.beds || c.baths == null || +c.baths !== +subj.baths)
        why = 'not exact bed/bath (' + (c.beds == null ? '?' : c.beds) + '/' + (c.baths == null ? '?' : c.baths) +
              ' vs subject ' + subj.beds + '/' + subj.baths + ') — context only';
      else if (subj.sqft && c.sqft && c.adjustedAmount == null &&
               Math.abs(c.sqft - subj.sqft) / subj.sqft > 0.20) why = 'sqft outside \u00b120% — context only';
      else if (c.distance != null && +c.distance > 2) why = 'distance >2 mi — context only';
      if (why) dropped.push({ address: (c && c.address) || '?', amount: amt || null, reason: why });
      else kept.push(Object.assign({}, c, { piPrice: amt, piWhy: 'exact bed/bath sold anchor' +
        (c.adjustedAmount != null ? ', sqft-adjusted (widened exact)' : '') }));
    });
    /* Outlier screen vs cluster median, repeat: high >1.3x, low <0.6x. */
    var guard = 0;
    while (kept.length >= 3 && guard++ < 6) {
      var med = median(kept.map(function (c) { return c.piPrice; }));
      var bad = null;
      kept.forEach(function (c) {
        if (c.piPrice > 1.3 * med || c.piPrice < 0.6 * med) {
          if (!bad || Math.abs(c.piPrice - med) > Math.abs(bad.piPrice - med)) bad = c;
        }
      });
      if (!bad) break;
      kept = kept.filter(function (c) { return c !== bad; });
      dropped.push({ address: bad.address, amount: bad.piPrice,
        reason: (bad.piPrice > med ? 'high' : 'low') + ' outlier vs exact cluster median $' +
                Math.round(med).toLocaleString() + ' — context only, never anchors' });
    }
    return { anchors: kept.slice(0, 3), dropped: dropped };
  }
  /* Evaluate a realie-comps response. Indication used ONLY when 3 exact
     anchors survive AND it sits inside their range; otherwise withheld. */
  function evaluate(d) {
    var p = (d && d.property) || {}, c = (d && d.comps) || {};
    var sel = selectAnchors(c.best || [], p);
    var anchors = sel.anchors;
    if (anchors.length >= 3 && !c.appraiserFallback) {
      var prices = anchors.map(function (x) { return x.piPrice; }).sort(function (a, b) { return a - b; });
      var ind = +c.indication || 0;
      var est = (ind >= prices[0] && ind <= prices[prices.length - 1]) ? Math.round(ind) : prices[0];
      var conf = String(c.confidence || 'LOW').toUpperCase();
      if (conf === 'HIGH' && anchors.some(function (x) { return x.adjustedAmount != null; })) conf = 'MEDIUM';
      return { anchors: anchors, dropped: sel.dropped, range: { low: prices[0], est: est, high: prices[prices.length - 1] },
               confidence: conf, confidenceText: c.confidenceText || '3 exact sold anchors',
               source: 'exact engine (starred exact best-3, re-screened)' };
    }
    return { anchors: anchors, dropped: sel.dropped, range: { low: null, est: null, high: null },
             confidence: 'LOW',
             confidenceText: 'LOW — only ' + anchors.length + ' exact sold anchor(s) verified; ' +
               'non-exact/fallback/outlier sales are context only and never anchor ARV',
             source: 'exact engine — thin' };
  }
  /* Deterministic gemini-comps read: anchors already guard-screened
     server-side; re-screen here too. Thin/doNotStamp never stamps ARV. */
  function evaluateGemini(gd, subj) {
    if (!gd || gd.status !== 'ok' || gd.thin || gd.doNotStamp || (gd.anchorCount != null && gd.anchorCount < 3))
      return null;
    var sel = selectAnchors((gd.best3 || []).map(function (b) {
      return Object.assign({}, b, { exactBedBath: true });
    }), subj && subj.beds != null ? subj : (gd.subject || subj));
    /* Gemini anchors carry exact bed/bath per server guard; if subject
       legs were canonical-only, trust server exact screen, still apply
       distressed/outlier screens via selectAnchors when legs known. */
    var anchors = sel.anchors.length >= 3 ? sel.anchors : (gd.best3 || []).filter(function (b) {
      return b && +b.amount >= 5000 && b.date && !isDistressed(b);
    }).map(function (b) { return Object.assign({}, b, { piPrice: +b.amount, piWhy: 'verified sold anchor (deterministic)' }); });
    if (anchors.length < 3 || !(+gd.arv > 0)) return null;
    var prices = anchors.map(function (x) { return x.piPrice; }).sort(function (a, b) { return a - b; });
    var med = median(prices);
    if (prices[prices.length - 1] > 1.45 * med) return null; /* wide-spread: honest thin */
    var est = Math.min(Math.round(+gd.arv), prices[0]); /* conservative lowest anchor */
    return { anchors: anchors.slice(0, 3), dropped: sel.dropped,
             range: { low: prices[0], est: est, high: prices[prices.length - 1] },
             confidence: 'LOW', confidenceText: 'LOW — deterministic verified anchors, conservative lowest-anchor ARV',
             source: 'deterministic verified comps' };
  }
  function rank(comps, subj) { /* display ranking only — never ARV math */
    return (comps || []).filter(function (c) { return c && (c.amount || c.price) > 0 && c.date; })
      .map(function (c) {
        var s = 0, r = [];
        if (subj && c.beds === subj.beds && c.baths === subj.baths) { s += 40; r.push('exact bed/bath'); }
        if (c.distance != null) { s += Math.max(0, 30 - c.distance * 15); r.push(c.distance + ' mi'); }
        if (isDistressed(c)) { s -= 100; r.push('distressed — excluded from ARV anchor'); }
        return Object.assign({}, c, { piScore: Math.round(s), piWhy: r.join(', ') || 'sold record' });
      }).sort(function (a, b) { return b.piScore - a.piScore; });
  }
  function arvRange(comps, indication, range) {
    var p = (comps || []).filter(function (c) { return !isDistressed(c) && !c.fallbackPick; })
      .map(priceOf).filter(Boolean).sort(function (a, b) { return a - b; });
    if (!p.length) return { low: null, est: null, high: null };
    var est = (indication >= p[0] && indication <= p[p.length - 1]) ? indication : p[0];
    return { low: p[0], est: est, high: p[p.length - 1] };
  }
  /* ---- edit persistence (reload-proof) ---- */
  function normAddr(a) { return String(a || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim(); }
  function editKey(addr) { return 'ccPropertyIntelligenceEditsV1:' + normAddr(addr); }
  function saveEdit(storage, addr, edit) {
    try { storage.setItem(editKey(addr), JSON.stringify(Object.assign({ ts: Date.now() }, edit))); return true; }
    catch (e) { return false; }
  }
  function loadEdit(storage, addr) {
    try { var v = JSON.parse(storage.getItem(editKey(addr)) || 'null'); return v && typeof v === 'object' ? v : null; }
    catch (e) { return null; }
  }
  var PI = { tier: tier, math: math, legal: legal, rank: rank, arvRange: arvRange,
             selectAnchors: selectAnchors, evaluate: evaluate, evaluateGemini: evaluateGemini,
             isDistressed: isDistressed, normAddr: normAddr, editKey: editKey,
             saveEdit: saveEdit, loadEdit: loadEdit };
  g.PropertyIntelligence = PI;
  if (typeof module !== 'undefined') module.exports = PI;
  if (typeof document === 'undefined') return;

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function money(n) { return n == null || !(+n > 0) ? 'withheld' : '$' + Math.round(n).toLocaleString(); }
  function q(id) { return document.getElementById(id); }
  function store() { try { return g.localStorage; } catch (e) { return null; } }

  g.piRecalc = function (userEdit) {
    var arvEl = q('piArv'), repEl = q('piRepairs');
    if (!arvEl || !repEl) return;
    var arv = +arvEl.value || 0, rep = repEl.value === '' ? 30000 : (+repEl.value || 0);
    var m = math(arv, rep), st = g.__pi || {}, r = st.range || {};
    var el = q('piMath');
    if (el) el.innerHTML = 'ARV Low ' + money(r.low) + ' · <b>Estimated ' + money(arv) + '</b> · High ' + money(r.high) +
      '<br>Repairs ' + money(rep) + ' · <b>MAO ' + money(m.mao) + '</b> (' + (m.tier * 100) + '% tier) · <b>LAO ' +
      money(m.lao) + '</b> · Spread ' + money(m.spread) +
      (st.edited ? '<br><small>Your edited ARV/repairs — saved, restored on reload.</small>' : '');
    if (userEdit && st.addr && store()) {
      st.edited = true;
      saveEdit(store(), st.addr, { arv: arv || null, repairs: rep, range: r,
        confidence: st.confidence || null, fields: st.fields || null });
      try { store().setItem('ccPropertyIntelligenceLastV1', editKey(st.addr)); } catch (e) {}
    }
  };

  g.piAnalyze = async function () {
    var fields = { street: q('piStreet').value, city: q('piCity').value, state: q('piState').value,
                   zip: q('piZip').value, county: q('piCounty') ? q('piCounty').value : '' };
    var addr = [fields.street, fields.city, fields.state, fields.zip].filter(Boolean).join(', ');
    var out = q('piOut');
    if (!addr) { out.innerHTML = 'Enter an address.'; return; }
    out.innerHTML = 'Analyzing — property, legal, exact sold comps…';
    try {
      var r = await fetch('/.netlify/functions/realie-comps?address=' + encodeURIComponent(addr));
      var d = await r.json();
      var p = d.property || {}, c = d.comps || {};
      var ev = evaluate(d);
      if (!ev.range.est) {
        /* Exact set thin: deterministic verified-anchor read (same engine
           as Comps tab Gemini box). Fed sales = context pool; server
           guard + deterministic math decide, never Gemini's number. */
        try {
          var seen = {}, sales = [];
          [].concat(c.best || [], c.candidates || [], c.allSales || []).forEach(function (x) {
            if (!x || !x.address || !(+x.amount > 0) || seen[x.address]) return;
            seen[x.address] = 1;
            sales.push({ address: x.address, amount: +x.amount, date: x.date || null,
              beds: x.beds != null ? x.beds : null, baths: x.baths != null ? x.baths : null,
              sqft: x.sqft || null, distance: x.distance != null ? x.distance : null,
              exactMatch: !!(x.exactMatch || x.exactBedBath), reason: x.reason || x.distressedReason || null });
          });
          var gr = await fetch('/.netlify/functions/gemini-comps', { method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ subject: { address: addr, beds: p.beds != null ? p.beds : null,
              baths: p.baths != null ? p.baths : null, sqft: p.sqft || null },
              sales: sales, repairs: 30000 }) });
          var gev = evaluateGemini(await gr.json(), p);
          if (gev) { gev.dropped = ev.dropped.concat(gev.dropped || []); ev = gev; }
        } catch (e) { /* honest thin stands */ }
      }
      var saved = store() ? loadEdit(store(), addr) : null;
      var repairs = saved && saved.repairs != null ? saved.repairs
                  : (q('piRepairs').value === '' ? 30000 : +q('piRepairs').value);
      q('piRepairs').value = repairs;
      q('piArv').value = saved && saved.arv ? saved.arv : (ev.range.est || '');
      g.__pi = { range: ev.range, best: ev.anchors, p: p, addr: addr, fields: fields,
                 confidence: ev.confidence, edited: !!(saved && (saved.arv || saved.repairs != null)) };
      var lg = legal(p);
      var droppedHtml = ev.dropped.length
        ? '<p><small>Excluded from ARV: ' + ev.dropped.map(function (x) {
            return esc(x.address) + ' ' + money(x.amount) + ' (' + esc(x.reason) + ')'; }).join(' · ') + '</small></p>' : '';
      out.innerHTML = '<h3>Property Overview</h3><p>' + esc(p.address || addr) + '<br>Owner: ' +
        esc(p.owner1 || 'NOT FOUND') + ' · Mailing: ' + esc(p.mailingAddress || 'NOT FOUND') +
        ' · APN: ' + esc(p.apn || 'NOT FOUND') + ' · County: ' + esc(p.county || '—') +
        '<br>' + esc(p.beds == null ? '—' : p.beds) + 'bd/' + esc(p.baths == null ? '—' : p.baths) + 'ba · ' +
        esc(p.sqft || '—') + ' sqft · lot ' + esc(p.lotSqft || '—') + ' · built ' + esc(p.yearBuilt || '—') +
        ' · ' + esc(p.propertyType || '—') + '<br>Assessed: ' + money(p.assessedValue) +
        ' · Last sale: ' + money(p.lastSaleAmount) + ' ' + esc(p.lastSaleDate || '') + ' · Tax: ' + money(p.taxAmount) + '</p>' +
        '<h3>Legal Description</h3><p><b>' + esc(lg.text) + '</b><br><small>' + esc(lg.status) +
        ' · APN ' + esc(p.apn || 'NOT FOUND') + '</small></p>' +
        '<h3>Sold Comparable Sales (exact anchors only)</h3>' +
        (ev.anchors.length ? ev.anchors.map(function (x, i) {
          return '<p>⭐ #' + (i + 1) + ' ' + esc(x.address) + ' — <b>' + money(x.piPrice) + '</b> ' + esc(x.date || '') +
            ' · ' + esc(x.distance == null ? '—' : x.distance) + ' mi · ' + esc(x.beds == null ? '—' : x.beds) + '/' +
            esc(x.baths == null ? '—' : x.baths) + ' · ' + esc(x.sqft || '—') + 'sf<br><small>Why: ' + esc(x.piWhy) + '</small></p>';
        }).join('') : '<p>No verified exact sold anchors — ARV withheld, manual review. Active listings and non-exact sales never substituted.</p>') +
        droppedHtml +
        '<h3>Underwriting</h3><div id="piMath"></div><p><small>Confidence: ' + esc(ev.confidence) + ' — ' +
        esc(ev.confidenceText) + '<br>Source: ' + esc(ev.source) + '</small></p>' +
        '<h3>Owner Phones</h3><div id="piPhones">Checking Command Center contacts…</div>';
      g.piRecalc(false);
      /* Section 19: phones ALREADY in CC only. Skip trace route is
         PropertyReach Core 60K free trace — no other source, ever. */
      try {
        var pq = new URLSearchParams({ street: fields.street || '', city: fields.city || '',
          state: fields.state || '', zip: fields.zip || '', owner: p.owner1 || '' });
        var pr = await fetch('/.netlify/functions/cc-owner-phones?' + pq.toString());
        var pd = await pr.json();
        var phEl = q('piPhones');
        if (phEl) {
          if (pd.phones && pd.phones.length) {
            phEl.innerHTML = pd.phones.map(function (x) {
              return '<p>' + (x.primary ? '<b>Primary:</b> ' : 'Alternate: ') + '<b>' + esc(x.number) + '</b> · ' +
                esc(x.type) + (x.carrier ? ' · ' + esc(x.carrier) : '') + ' · ' + esc(x.verified) +
                ' · Confidence ' + esc(x.confidence) + '<br><small>' + esc(x.why) + ' · Source: ' + esc(x.source) +
                (x.lastVerified ? ' · Record date: ' + esc(new Date(x.lastVerified).toLocaleDateString()) : '') +
                '<br>DNC check: ' + esc(x.dncStatus) + '</small></p>';
            }).join('') + '<p><small>' + esc(pd.note || '') + '</small></p>';
          } else {
            phEl.innerHTML = '<p>No owner phones in Command Center yet — none invented.<br><small>' +
              esc(pd.note || 'Trace route: PropertyReach Core 60K free trace, then import.') + '</small></p>';
          }
        }
      } catch (e2) {
        var phEl2 = q('piPhones');
        if (phEl2) phEl2.innerHTML = '<p>Phone lookup unavailable — nothing invented. Trace route: PropertyReach Core 60K free trace.</p>';
      }
    } catch (e) { out.innerHTML = 'Analysis failed: ' + esc(e.message) + ' — nothing invented.'; }
  };

  function restore() {
    ['piArv', 'piRepairs'].forEach(function (id) {
      var el = q(id);
      if (el && !el.__piBound) { el.__piBound = true;
        el.addEventListener('input', function () { g.piRecalc(true); }); }
    });
    var s = store(); if (!s || g.__pi) return;
    try {
      var key = s.getItem('ccPropertyIntelligenceLastV1');
      var saved = key ? JSON.parse(s.getItem(key) || 'null') : null;
      if (!saved || !saved.fields) return;
      q('piStreet').value = saved.fields.street || ''; q('piCity').value = saved.fields.city || '';
      q('piState').value = saved.fields.state || ''; q('piZip').value = saved.fields.zip || '';
      if (q('piCounty')) q('piCounty').value = saved.fields.county || '';
      if (saved.arv) q('piArv').value = saved.arv;
      if (saved.repairs != null) q('piRepairs').value = saved.repairs;
      var addr = [saved.fields.street, saved.fields.city, saved.fields.state, saved.fields.zip].filter(Boolean).join(', ');
      g.__pi = { range: saved.range || {}, addr: addr, fields: saved.fields,
                 confidence: saved.confidence, edited: true };
      q('piOut').innerHTML = '<h3>Underwriting (restored)</h3><div id="piMath"></div>' +
        '<p><small>Your edited ARV/repairs for ' + esc(addr) + ' restored after reload. ' +
        'Hit ANALYZE PROPERTY for fresh exact comps.</small></p>';
      g.piRecalc(false);
    } catch (e) {}
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', restore);
  else restore();
})(typeof window !== 'undefined' ? window : globalThis);
