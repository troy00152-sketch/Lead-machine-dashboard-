/* Dec 31 canonical store: ONE per-address/ET-day comps result shared by
   Quick Offer, KPI, Analyze/Underwriting and Conversations (same origin,
   localStorage). Rule mirrors the server: a complete read always replaces a
   partial-enrichment read; a partial never overwrites a complete; within the
   same class the first stored read stands. Every gemini-comps comps response
   passes through here before any panel sees it, so no panel can hold a
   different number. When a newer complete read replaces a partial, a
   'cc-canonical-update' event tells every panel to repaint. */
(function (g) {
  if (g.CCCanonical) return;
  var PREFIX = 'ccCanonicalDayV1:';
  function slug(a) { return String(a || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''); }
  function day() {
    try { return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()); }
    catch (e) { return new Date().toISOString().slice(0, 10); }
  }
  function key(addr) { return PREFIX + slug(addr) + ':' + day(); }
  function isPartial(d) { return !!(d && d.countyEvidence && d.countyEvidence.enrichmentPartial); }
  function usable(d) { return !!(d && typeof d === 'object' && d.status === 'ok' && +d.arv > 0 && !d.compAiFresh); }
  function ls() { try { return g.localStorage; } catch (e) { return null; } }
  function get(addr) {
    var s = ls(); if (!s || !addr) return null;
    try { var c = JSON.parse(s.getItem(key(addr)) || 'null'); return c && c.d && +c.d.arv > 0 ? c : null; } catch (e) { return null; }
  }
  function publish(addr, d) {
    var cur = get(addr);
    if (!usable(d)) {
      /* A failed/blocked/withheld read never replaces a stored canonical read for the day. */
      if (cur && d && typeof d === 'object' && !d.compAiFresh && !(d.troyEdit)) return cur.d;
      return d;
    }
    var s = ls(); if (!s) return d;
    var incPartial = isPartial(d);
    var replace = !cur || (cur.partial && !incPartial);
    if (replace) {
      try { s.setItem(key(addr), JSON.stringify({ ts: Date.now(), partial: incPartial, d: d })); } catch (e) {}
      var changed = !cur || Math.round(+cur.d.arv) !== Math.round(+d.arv) || !!cur.partial !== incPartial;
      if (!incPartial) scheduleApproval(addr);
      if (changed && (!cur || !incPartial)) {
        try { g.dispatchEvent(new CustomEvent('cc-canonical-update', { detail: { addr: addr, d: d } })); } catch (e) {}
      }
      return d;
    }
    return cur.d;
  }
  /* Panel helper: the canonical payload for an address, or the given one. */
  function apply(addr, d) {
    var cur = get(addr);
    if (!cur) return d;
    if (!d || !(+d.arv > 0)) return d;
    if (cur.partial && !isPartial(d)) return d;
    return cur.d;
  }
  /* A partial read is provisional: ask the server once more in the background (it
     retries enrichment and lets a complete read replace the partial). If the
     complete read arrives, publish() fires cc-canonical-update and every panel repaints. */
  var upgrading = {};
  function scheduleUpgrade(addr, req) {
    var k = key(addr);
    if (upgrading[k]) return;
    upgrading[k] = 1;
    setTimeout(function () {
      var cur = get(addr);
      if (cur && !cur.partial) { delete upgrading[k]; return; }
      var body = Object.assign({}, req, { __ccUpgrade: true });
      var tries = 0;
      (function attempt() {
        tries++;
        orig('/.netlify/functions/gemini-comps', { method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify(body) })
          .then(function (r) { return r && r.ok ? r.json() : null; })
          .then(function (d) { if (d) publish(addr, d); })
          .catch(function () {})
          .then(function () {
            var c = get(addr);
            if (tries < 3 && c && c.partial) setTimeout(attempt, 4000);
            else setTimeout(function () { delete upgrading[k]; }, 30000);
          });
      })();
    }, 3000);
  }
  /* Approval is decided by the server + listing leg. A stored read carries no approval,
     so when a complete read lands, re-ask the server once (normal cached path) and hand
     that fresh answer to the main page so approval settles the same on every panel. */
  var approving = {};
  function scheduleApproval(addr) {
    var k = key(addr);
    if (approving[k]) return;
    approving[k] = 1;
    setTimeout(function () {
      orig('/.netlify/functions/gemini-comps', { method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify({ subject: { address: addr }, sales: [], repairs: 30000, budgetMs: 14000, __ccUpgrade: true }) })
        .then(function (r) { return r && r.ok ? r.json() : null; })
        .then(function (d) {
          if (!d) return;
          var c = publish(addr, d);
          try { g.dispatchEvent(new CustomEvent('cc-canonical-approval', { detail: { addr: addr, d: c || d } })); } catch (e) {}
        }).catch(function () {});
    }, 500);
  }
  g.CCCanonical = { get: get, publish: publish, apply: apply, key: key, isPartial: isPartial };

  if (typeof g.fetch === 'function' && !g.__ccCanonicalFetch) {
    g.__ccCanonicalFetch = true;
    var orig = g.fetch.bind(g);
    g.fetch = function (input, init) {
      var url = typeof input === 'string' ? input : (input && input.url) || '';
      var p = orig(input, init);
      if (url.indexOf('/.netlify/functions/gemini-comps') < 0) return p;
      var req = {};
      try { req = JSON.parse((init && typeof init.body === 'string' && init.body) || '{}') || {}; } catch (e) { req = {}; }
      if (req.mode === 'listing' || req.compAiFresh) return p;
      var addr = (req.subject && req.subject.address) || req.address || '';
      if (!addr) return p;
      return p.then(function (res) {
        if (!res || !res.ok) return res;
        return res.clone().json().then(function (d) {
          var c = publish(addr, d);
          if (c && isPartial(c) && !req.__ccUpgrade) scheduleUpgrade(addr, req);
          if (!c || c === d) return res;
          var h = new Headers(res.headers); h.set('content-type', 'application/json'); h.delete('content-encoding'); h.delete('content-length');
          return new Response(JSON.stringify(c), { status: res.status, statusText: res.statusText, headers: h });
        }).catch(function () { return res; });
      });
    };
  }
  g.addEventListener('storage', function (e) {
    if (!e || !e.key || e.key.indexOf(PREFIX) !== 0 || !e.newValue) return;
    try {
      var n = JSON.parse(e.newValue), o = e.oldValue ? JSON.parse(e.oldValue) : null;
      if (n && n.d && (!o || (o.partial && !n.partial))) g.dispatchEvent(new CustomEvent('cc-canonical-update', { detail: { addr: (n.d.subject && n.d.subject.address) || '', key: e.key, d: n.d } }));
    } catch (x) {}
  });
})(window);
