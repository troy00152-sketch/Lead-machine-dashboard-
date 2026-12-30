/* assets/marcus-leads-client.js
   Paginated My Leads bridge for Marcus List Hunter v4 (Dec 30, 2026).
   - Fetches staged Marcus leads from /.netlify/functions/cc-marcus-leads-api
     100 at a time. NEVER writes Marcus leads to localStorage.
   - Dedupe uses ONE normalization on both sides: the server attaches
     dedupeKeys (lib.recordLookupKeys) to every Marcus lead, and local
     browser leads get the same keys computed here (mirror of the lib).
   - syncExisting: slims leads client-side, skips empty syncs, and the server
     UNION-merges into 'manual-leads' (a second/empty browser never wipes it).
   - Ignores out-of-order page responses (request sequence numbers).
   - deleteLead / updateLead report failures to the caller (no fake success).
   Pure UMD module: browser (window.MarcusLeadsClient) and Node tests. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.MarcusLeadsClient = factory();
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  var API = '/.netlify/functions/cc-marcus-leads-api';
  var SOURCE = 'marcus-list-hunter';
  var state = {
    leads: [],
    page: 1,
    pageSize: 100,
    total: 0,
    totalPages: 1,
    counts: { total: 0, superStack: 0, lowPriorityFire: 0, byMarket: {} },
    filters: { market: '', signal: '', status: '', q: '', sort: 'stack' },
    loading: false,
    loaded: false,
    error: null,
  };
  var _fetchImpl = null;
  var _searchTimer = null;
  var _seq = 0;
  var _syncTimer = null;
  var _lastSyncSig = '';

  function setFetch(fn) { _fetchImpl = fn || null; }
  function getFetch() { return _fetchImpl || (typeof fetch === 'function' ? fetch : null); }

  // ---- normalization: exact mirror of marcus-list-hunter-lib.js ----
  var SUFFIX_MAP = { STREET:'ST',STR:'ST',ST:'ST',AVENUE:'AVE',AV:'AVE',AVE:'AVE',ROAD:'RD',RD:'RD',DRIVE:'DR',DRV:'DR',DR:'DR',LANE:'LN',LN:'LN',COURT:'CT',CRT:'CT',CT:'CT',CIRCLE:'CIR',CIR:'CIR',BOULEVARD:'BLVD',BLVD:'BLVD',PLACE:'PL',PL:'PL',TERRACE:'TER',TERR:'TER',TER:'TER',TRAIL:'TRL',TRL:'TRL',PARKWAY:'PKWY',PKY:'PKWY',PKWY:'PKWY',HIGHWAY:'HWY',HWY:'HWY',PLAZA:'PLZ',PLZ:'PLZ',ALLEY:'ALY',ALY:'ALY',WAY:'WAY',PIKE:'PIKE',SQUARE:'SQ',SQ:'SQ',POINT:'PT',PT:'PT',CROSSING:'XING',XING:'XING' };
  var DIR_MAP = { NORTH:'N',SOUTH:'S',EAST:'E',WEST:'W',NORTHEAST:'NE',NORTHWEST:'NW',SOUTHEAST:'SE',SOUTHWEST:'SW','N.E':'NE','N.W':'NW','S.E':'SE','S.W':'SW' };
  function normStreet(s) {
    var out = String(s || '').toUpperCase();
    out = out.replace(/[.,#;:'"()\/\-]+/g, ' ').replace(/\s+/g, ' ').trim();
    out = out.replace(/\b(APT|APARTMENT|UNIT|STE|SUITE|LOT|BLDG|BUILDING|FL|FLOOR|RM|ROOM)\b.*$/, '').trim();
    return out.split(' ').filter(Boolean).map(function (p) { return SUFFIX_MAP[p] || DIR_MAP[p] || p; }).join(' ');
  }
  function normCity(s) { return String(s || '').toUpperCase().replace(/[^A-Z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim(); }
  function normState(s) { return String(s || '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 2); }
  function normZip(s) { var m = String(s == null ? '' : s).trim().match(/(\d{5})/); return m ? m[1] : ''; }
  function normParcel(p) { return String(p || '').toUpperCase().replace(/[^A-Z0-9]+/g, ''); }
  function slug(s) { return String(s || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, ''); }
  function resolveMarketId(v) {
    var s = String(v || '').trim().toLowerCase();
    if (!s) return '';
    if (['indianapolis','greenville','birmingham','jacksonville'].indexOf(s) !== -1) return s;
    if (s === 'carolina' || s.indexOf('greenville') !== -1 || s.indexOf('pitt') !== -1) return 'greenville';
    if (s === 'alabama' || s.indexOf('birmingham') !== -1 || s.indexOf('jefferson') !== -1) return 'birmingham';
    if (s === 'florida' || s.indexOf('jacksonville') !== -1 || s.indexOf('duval') !== -1) return 'jacksonville';
    if (s.indexOf('indianapolis') !== -1 || s.indexOf('marion') !== -1 || s === 'indy') return 'indianapolis';
    return '';
  }
  var COUNTY = { indianapolis: 'Marion County', greenville: 'Pitt County', birmingham: 'Jefferson County', jacksonville: 'Duval County' };
  function dedupeKeys(rec) {
    if (!rec || typeof rec !== 'object') return [];
    if (Array.isArray(rec.dedupeKeys) && rec.dedupeKeys.length) return rec.dedupeKeys.slice();
    var addr = rec.address || rec.address1 || rec.street || '';
    var keys = [];
    var st = normStreet(addr);
    var z = normZip(rec.zip || rec.postalCode || '');
    if (st && z) keys.push('AZ:' + st + '|' + z);
    if (st) keys.push('AC:' + st + '|' + normCity(rec.city) + '|' + normState(rec.state));
    var parcel = rec.apn || rec.parcel || '';
    var np = normParcel(parcel);
    if (np) {
      var mk = resolveMarketId(rec.county || rec.market || rec.marketId || '');
      keys.push('P:' + slug(mk ? COUNTY[mk] : String(rec.county || rec.market || rec.marketId || '') || 'unknown') + ':' + np);
      keys.push('PB:' + np);
    }
    return keys;
  }

  function isMarcus(l) { return !!(l && l.source === SOURCE); }

  function resetState() {
    state.leads = [];
    state.page = 1;
    state.total = 0;
    state.totalPages = 1;
    state.counts = { total: 0, superStack: 0, lowPriorityFire: 0, byMarket: {} };
    state.filters = { market: '', signal: '', status: '', q: '', sort: 'stack' };
    state.loading = false;
    state.loaded = false;
    state.error = null;
  }
  function getState() { return state; }

  async function parseJson(res) { try { return await res.json(); } catch (e) { return null; } }

  async function loadPage(opts) {
    opts = opts || {};
    var f = getFetch();
    if (!f) return { ok: false, error: 'fetch unavailable' };
    if (opts.page != null) state.page = Math.max(1, parseInt(opts.page, 10) || 1);
    if (opts.pageSize != null) state.pageSize = Math.min(250, Math.max(1, parseInt(opts.pageSize, 10) || 100));
    ['market', 'signal', 'status', 'q', 'sort'].forEach(function (k) {
      if (opts[k] !== undefined) state.filters[k] = String(opts[k] || (k === 'sort' ? 'stack' : ''));
    });
    var mySeq = ++_seq;
    var qs = new URLSearchParams({
      action: 'list', page: String(state.page), pageSize: String(state.pageSize),
      market: state.filters.market, signal: state.filters.signal, status: state.filters.status,
      q: state.filters.q, sort: state.filters.sort || 'stack',
    });
    state.loading = true;
    try {
      var res = await f(API + '?' + qs.toString(), { credentials: 'same-origin' });
      var data = res ? await parseJson(res) : null;
      if (mySeq !== _seq) return { ok: false, stale: true };
      if (!res || !res.ok || !data || !data.ok) {
        state.error = (data && data.error) || ('HTTP ' + (res ? res.status : 'ERR'));
        state.loading = false;
        return { ok: false, error: state.error };
      }
      state.error = null;
      state.leads = Array.isArray(data.leads) ? data.leads : [];
      state.page = data.page || 1;
      state.pageSize = data.pageSize || state.pageSize;
      state.total = data.total || 0;
      state.totalPages = data.totalPages || 1;
      state.counts = data.counts || state.counts;
      state.loaded = true;
      state.loading = false;
      return data;
    } catch (e) {
      if (mySeq !== _seq) return { ok: false, stale: true };
      state.error = String((e && e.message) || e);
      state.loading = false;
      return { ok: false, error: state.error };
    }
  }

  // Merge local browser leads with the current server page; no duplicates by
  // id or by ANY shared normalized key (address+zip, address+city+state, parcel).
  var badge = { loaded: false, total: 0, keys: new Set() };
  async function loadBadgeCounts() {
    var f = getFetch();
    if (!f) return badge;
    try {
      var res = await f(API + '?action=summary&keys=1', { credentials: 'same-origin' });
      var data = res ? await parseJson(res) : null;
      if (res && res.ok && data && data.ok) {
        badge.total = Number(data.total) || 0;
        badge.keys = new Set(Array.isArray(data.lookupKeys) ? data.lookupKeys : []);
        badge.loaded = true;
      }
    } catch (e) { /* keep last known counts */ }
    return badge;
  }
  // Local visible leads + stored Marcus leads, counting a house once.
  function combinedLeadCount(localLeads) {
    var local = (Array.isArray(localLeads) ? localLeads : []).filter(function (l) { return l && typeof l === 'object'; });
    var extra = 0;
    if (badge.loaded) {
      var localKeys = new Set();
      local.forEach(function (l) { dedupeKeys(l).forEach(function (k) { localKeys.add(k); }); });
      // badge.total counts Marcus leads; subtract those already present locally.
      var overlap = 0;
      var counted = new Set();
      // We only have Marcus keys, not per-lead grouping; count overlap by
      // local leads that share any key with a stored Marcus lead.
      local.forEach(function (l) {
        if (isMarcus(l)) return;
        var ks = dedupeKeys(l);
        if (ks.some(function (k) { return badge.keys.has(k); })) overlap += 1;
      });
      void counted; void localKeys;
      extra = Math.max(0, badge.total - overlap);
    }
    var localNonMarcus = local.filter(function (l) { return !isMarcus(l); }).length;
    return localNonMarcus + extra;
  }

  function mergeForRender(localLeads) {
    var out = [];
    var seenIds = new Set();
    var seenKeys = new Set();
    (Array.isArray(localLeads) ? localLeads : []).forEach(function (l) {
      if (!l || typeof l !== 'object') return;
      if (l.id) seenIds.add(String(l.id));
      dedupeKeys(l).forEach(function (k) { seenKeys.add(k); });
      out.push(l);
    });
    state.leads.forEach(function (sl) {
      if (!sl || typeof sl !== 'object') return;
      if (sl.id && seenIds.has(String(sl.id))) return;
      var ks = dedupeKeys(sl);
      if (ks.some(function (k) { return seenKeys.has(k); })) return;
      if (sl.id) seenIds.add(String(sl.id));
      ks.forEach(function (k) { seenKeys.add(k); });
      out.push(sl);
    });
    return out;
  }

  function findById(id) {
    var t = String(id || '');
    for (var i = 0; i < state.leads.length; i += 1) if (String(state.leads[i].id || '') === t) return state.leads[i];
    return null;
  }

  function signals() {
    var s = {};
    state.leads.forEach(function (l) { if (l && l.distressSignal) s[l.distressSignal] = 1; });
    (state.counts && Array.isArray(state.counts.signals) ? state.counts.signals : []).forEach(function (x) { if (x) s[x] = 1; });
    return Object.keys(s);
  }

  async function post(body) {
    var f = getFetch();
    if (!f) return { ok: false, error: 'fetch unavailable' };
    try {
      var res = await f(API, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      var data = res ? await parseJson(res) : null;
      if (!res || !res.ok || !data || data.ok !== true) return { ok: false, status: res ? res.status : 0, error: (data && data.error) || ('HTTP ' + (res ? res.status : 'ERR')) };
      return data;
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) };
    }
  }

  // Returns { ok:true, removed } only when the server confirms. On failure the
  // lead is put back into the page so the UI never claims a delete that failed.
  async function deleteLead(lead) {
    if (!lead || typeof lead !== 'object') return { ok: false, error: 'missing lead' };
    var snapshot = state.leads.slice();
    var beforeTotal = state.total;
    state.leads = state.leads.filter(function (x) { return String(x.id || '') !== String(lead.id || ''); });
    var r = await post({
      action: 'delete', id: lead.id || '', address: lead.address || '', city: lead.city || '', state: lead.state || '',
      zip: lead.zip || '', market: lead.market || '', apn: lead.apn || lead.parcel || '', source: lead.source || '',
    });
    if (!r.ok) { state.leads = snapshot; state.total = beforeTotal; return r; }
    if (isMarcus(lead) && !(r.removed > 0) && !(r.sealedMarkets && r.sealedMarkets.length)) {
      state.leads = snapshot; state.total = beforeTotal;
      return { ok: false, error: 'server did not find the lead to delete' };
    }
    if (state.leads.length < snapshot.length && state.total > 0) state.total -= 1;
    return r;
  }

  var EDITABLE = ['status', 'propNotes', 'emd', 'closingDate', 'repairs', 'listingStatus'];
  async function updateLead(lead, fields) {
    if (!lead || !lead.id) return { ok: false, error: 'missing lead' };
    var patch = {};
    EDITABLE.forEach(function (k) { if (fields && Object.prototype.hasOwnProperty.call(fields, k)) patch[k] = fields[k]; });
    var r = await post({ action: 'update', id: lead.id, market: lead.market || '', fields: patch });
    if (r.ok && r.lead) {
      var cur = findById(lead.id);
      if (cur) Object.assign(cur, r.lead);
    }
    return r;
  }

  function slimLocal(l) {
    return {
      id: String(l.id || ''), address: String(l.address || ''), city: String(l.city || ''), state: String(l.state || ''),
      zip: String(l.zip || ''), market: String(l.market || ''), status: String(l.status || ''),
      distressSignal: String(l.distressSignal || ''), tags: Array.isArray(l.tags) ? l.tags.slice(0, 20).map(String) : [],
      apn: String(l.apn || l.parcel || ''), contacted: l.contacted === true, dnd: !!(l.dnd || l.dnc || l.optedOut),
      badNumber: !!(l.badNumber || l.wrongNumber), source: String(l.source || 'manual'),
    };
  }

  // Slim client-side; skip empty syncs entirely (server also refuses empty).
  async function syncExisting(localLeads, opts) {
    var manual = (Array.isArray(localLeads) ? localLeads : []).filter(function (l) { return l && !isMarcus(l) && l.address; }).map(slimLocal);
    if (!manual.length) return { ok: true, skipped: true, reason: 'empty' };
    var sig = JSON.stringify(manual);
    if (!(opts && opts.force) && sig === _lastSyncSig) return { ok: true, skipped: true, reason: 'unchanged' };
    var r = await post({ action: 'sync-existing', leads: manual });
    if (r.ok) _lastSyncSig = sig;
    return r;
  }

  // Debounced re-sync after local leads change (called from saveState()).
  function scheduleSync(getLeads, delayMs) {
    if (_syncTimer) clearTimeout(_syncTimer);
    _syncTimer = setTimeout(function () {
      _syncTimer = null;
      var ls = typeof getLeads === 'function' ? getLeads() : [];
      syncExisting(ls);
    }, delayMs == null ? 1500 : delayMs);
  }

  function onFilterChange(filters, onDone, debounceMs) {
    if (_searchTimer) clearTimeout(_searchTimer);
    var run = function () {
      loadPage(Object.assign({ page: 1 }, filters || {})).then(function (r) {
        if (r && r.stale) return;
        if (typeof onDone === 'function') onDone();
      });
    };
    if (debounceMs && debounceMs > 0) _searchTimer = setTimeout(run, debounceMs);
    else run();
  }

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }

  function renderPager(containerId, onPageChange) {
    if (typeof document === 'undefined') return;
    var el = document.getElementById(containerId);
    if (!el) return;
    if (state.error) {
      el.style.display = 'flex';
      el.innerHTML = '<div style="font-size:12px;color:#ff8080">Marcus staged leads could not load: ' + esc(state.error) + '</div>';
      return;
    }
    if (!state.total || state.total <= 0) { el.style.display = 'none'; el.innerHTML = ''; return; }
    el.style.display = 'flex';
    el.innerHTML =
      '<div style="font-size:12px;color:var(--muted)">Marcus Staged Leads: <strong>' + state.total.toLocaleString() + '</strong>' +
      (state.counts.superStack ? ' · <span style="color:var(--accent)">🔥 ' + state.counts.superStack.toLocaleString() + ' Super Stack</span>' : '') +
      ' · Page <strong>' + state.page + '</strong> of <strong>' + state.totalPages + '</strong></div>' +
      '<div style="display:flex;gap:8px"><button class="btn small" id="marcusPrevBtn" ' + (state.page <= 1 ? 'disabled' : '') + '>← Prev</button>' +
      '<button class="btn small" id="marcusNextBtn" ' + (state.page >= state.totalPages ? 'disabled' : '') + '>Next →</button></div>';
    var prev = document.getElementById('marcusPrevBtn');
    var next = document.getElementById('marcusNextBtn');
    if (prev) prev.onclick = function () { if (state.page > 1) loadPage({ page: state.page - 1 }).then(function (r) { if (!(r && r.stale)) onPageChange(); }); };
    if (next) next.onclick = function () { if (state.page < state.totalPages) loadPage({ page: state.page + 1 }).then(function (r) { if (!(r && r.stale)) onPageChange(); }); };
  }

  return {
    API: API, setFetch: setFetch, resetState: resetState, getState: getState, loadPage: loadPage,
    mergeForRender: mergeForRender, loadBadgeCounts: loadBadgeCounts, combinedLeadCount: combinedLeadCount, findById: findById, isMarcus: isMarcus, dedupeKeys: dedupeKeys, signals: signals,
    deleteLead: deleteLead, updateLead: updateLead, syncExisting: syncExisting, scheduleSync: scheduleSync,
    onFilterChange: onFilterChange, renderPager: renderPager,
  };
});
