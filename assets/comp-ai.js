/*
 * comp-ai.js — "Comp AI", the deterministic comps watchdog for Command Center.
 *
 * Browser + Node compatible (UMD), same pattern as assets/comps-self-audit.js.
 * Server: required by netlify/functions/gemini-comps.js and run on every comps
 * response before it leaves the function.
 * Client: loaded by index.html and run on every comps result before numbers render.
 *
 * Rules-based only. No LLM call, no network, no storage. It NEVER changes a
 * number: it either passes a result unchanged, or (after one fresh retry still
 * fails) withholds ARV/MAO/LAO and lists the exact reasons.
 *
 * Thresholds are the engine's own outer limits (gemini-comps.js):
 *  - recency: ultra fallback cap 60 months (p0-15 Bug 1 guard); a "120mo" label
 *    is the pre-p0-15 rule and is always stale.
 *  - beds/baths: widest tier T4 allows +/-1; missing specs on county deeds allowed.
 *  - sqft: T4 +/-40%, widened +/-50%; the 60mo ultra pool allows any sqft.
 *  - distance: ultra pool cap 25 mi.
 */
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.CompAI = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var COMP_AI_VERSION = 'comp-ai-1';
  var EXPECTED_ENGINE_VERSION = 'p0-15';
  var EXPECTED_EVIDENCE_CACHE_VERSION = 'ev9-p0-15';
  var MAX_SALE_AGE_MONTHS = 60;
  var BED_TOL = 1;
  var BATH_TOL = 1;
  var SQFT_TOL = 0.50;
  var MAX_DISTANCE_MI = 25;
  var MONTH_MS = 30.44 * 864e5;

  var STATE_NAMES = { alabama:'AL', alaska:'AK', arizona:'AZ', arkansas:'AR', california:'CA', colorado:'CO', connecticut:'CT', delaware:'DE', 'district of columbia':'DC', florida:'FL', georgia:'GA', hawaii:'HI', idaho:'ID', illinois:'IL', indiana:'IN', iowa:'IA', kansas:'KS', kentucky:'KY', louisiana:'LA', maine:'ME', maryland:'MD', massachusetts:'MA', michigan:'MI', minnesota:'MN', mississippi:'MS', missouri:'MO', montana:'MT', nebraska:'NE', nevada:'NV', 'new hampshire':'NH', 'new jersey':'NJ', 'new mexico':'NM', 'new york':'NY', 'north carolina':'NC', 'north dakota':'ND', ohio:'OH', oklahoma:'OK', oregon:'OR', pennsylvania:'PA', 'rhode island':'RI', 'south carolina':'SC', 'south dakota':'SD', tennessee:'TN', texas:'TX', utah:'UT', vermont:'VT', virginia:'VA', washington:'WA', 'west virginia':'WV', wisconsin:'WI', wyoming:'WY' };
  var STATE_CODES = {};
  Object.keys(STATE_NAMES).forEach(function (k) { STATE_CODES[STATE_NAMES[k]] = true; });
  var SUFFIX = { street:'st', avenue:'ave', road:'rd', drive:'dr', lane:'ln', court:'ct', place:'pl', boulevard:'blvd', circle:'cir', terrace:'ter', trail:'trl', parkway:'pkwy', highway:'hwy', north:'n', south:'s', east:'e', west:'w', northeast:'ne', northwest:'nw', southeast:'se', southwest:'sw' };

  function str(v) { return v == null ? '' : String(v); }
  function normState(v) {
    var s = str(v).trim().toLowerCase().replace(/\./g, '');
    if (!s) return '';
    if (STATE_NAMES[s]) return STATE_NAMES[s];
    var up = s.toUpperCase();
    return STATE_CODES[up] ? up : '';
  }
  function normTokens(x) {
    return str(x).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(/\s+/).filter(Boolean)
      .map(function (t) { t = t.replace(/^(\d+)(?:st|nd|rd|th)$/, '$1'); return SUFFIX[t] || t; }).join(' ');
  }
  /* "street, city, ST zip" -> {street, city, state, zip}. Street-only -> city/state ''. */
  function parseAddress(addr) {
    var raw = str(addr).toLowerCase();
    var zip = (raw.match(/\b(\d{5})(?:-\d{4})?\b/) || [])[1] || '';
    var parts = raw.replace(/\b\d{5}(?:-\d{4})?\b/g, ' ').split(',').map(function (x) { return x.trim(); }).filter(Boolean);
    var street = '', city = '', state = '';
    if (parts.length >= 2) {
      street = normTokens(parts[0].replace(/#.*$/, '').replace(/\b(apt|unit|ste|suite)\s*\S+$/, ''));
      var _tail = parts.slice(2).join(' ').replace(/\busa\b/, '').trim();
      state = normState(_tail);
      if (!state && parts.length === 2) {
        var _p1 = parts[1].replace(/\busa\b/, '').trim();
        var _mSt = _p1.match(/^(.+?)\s+([a-z]{2})$/i);
        if (_mSt && normState(_mSt[2])) {
          city = normTokens(_mSt[1]);
          state = normState(_mSt[2]);
        } else {
          city = normTokens(_p1);
        }
      } else {
        city = normTokens(parts[1]);
      }
    } else if (parts.length === 1) {
      street = normTokens(parts[0]);
    }
    return { street: street, city: city, state: state, zip: zip };
  }
  function normCounty(c) {
    var t = str(c).toLowerCase().replace(/,\s*[a-z .]+$/, function (m) { return normState(m.replace(/^,\s*/, '')) ? '' : m; })
      .replace(/\b(county|parish|borough)\b/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim();
    /* "Beaufort County, NC County, NC" is the same county as "Beaufort County, NC". */
    t = t.replace(/\s+([a-z]{2})$/, function (m, st) { return normState(st) ? '' : m; }).trim() || t;
    return t;
  }
  function countyState(c) {
    var m = str(c).match(/,\s*([A-Za-z .]+)\s*$/);
    return m ? normState(m[1]) : '';
  }
  function normApn(a) { return str(a).toLowerCase().replace(/[^a-z0-9]+/g, ''); }

  function searchedOf(searched) {
    if (typeof searched === 'string') return { address: searched };
    return searched && typeof searched === 'object' ? searched : {};
  }

  function selectedComps(result) {
    var list = Array.isArray(result && result.best3) ? result.best3.filter(Boolean) : [];
    if (!list.length && result && result.auditTrail && Array.isArray(result.auditTrail.selected)) list = result.auditTrail.selected.filter(Boolean);
    return list;
  }
  function compReason(c) { return str(c && (c.why || c.reason || '')); }
  function money(n) { return '$' + Math.round(Number(n) || 0).toLocaleString('en-US'); }

  function isExcluded(result) {
    if (!result) return false;
    if (result.nonDisclosureExcluded === true || result.isCommercial === true) return true;
    if (result.countyEvidence && result.countyEvidence.excluded === true) return true;
    return /EXCLUDED/i.test(str(result.panelStatus));
  }

  /* Validate one comps result against the searched subject.
     Returns { verdict:'pass'|'flag'|'skip', reasons:[..], flags:[..], goodComps:[..], badComps:[..] } */
  function validate(result, searched, opts) {
    opts = opts || {};
    var now = opts.nowMs || Date.now();
    var s = searchedOf(searched);
    var reasons = [], flags = [];
    function flag(code, reason, comp) {
      flags.push({ code: code, reason: reason, comp: comp || null });
      if (reasons.indexOf(reason) < 0) reasons.push(reason);
      else { flags.pop(); return; }
    }
    if (!result || typeof result !== 'object') {
      flag('empty', 'Comp AI: no comps result returned');
      return done();
    }
    if (result.mode === 'listing' || result.mode === 'trulia') return { verdict: 'skip', reasons: [], flags: [], goodComps: [], badComps: [], note: 'not a comps result' };
    if (isExcluded(result)) return { verdict: 'skip', reasons: [], flags: [], goodComps: [], badComps: [], note: 'excluded (' + (result.nonDisclosureExcluded ? 'non-disclosure state' : result.isCommercial ? 'commercial' : 'excluded') + ') — exclusion stands, Comp AI does not retry' };

    var sp = parseAddress(s.address);
    var subj = result.subject && typeof result.subject === 'object' ? result.subject : {};
    var rp = parseAddress(subj.address);
    var subjectBad = false;

    /* 1. Subject match: address, city, state, ZIP, county, APN. */
    if (sp.street && rp.street) {
      if (sp.street !== rp.street || (sp.city && rp.city && sp.city !== rp.city) || (sp.state && rp.state && sp.state !== rp.state)
          || (sp.zip && rp.zip && sp.zip !== rp.zip && !((!sp.city || !rp.city || sp.city === rp.city) && (!sp.state || !rp.state || sp.state === rp.state)))) {
        /* ZIP only counts when city/state are not both known and equal: county records
           carry alternate ZIPs for the same house (Birmingham 35204 vs 35208). */
        subjectBad = true;
        flag('subject_address', 'Subject mismatch: searched "' + str(s.address) + '" but the result is for "' + str(subj.address) + '"');
      }
    }
    var searchedState = sp.state || normState(s.state);
    var resultState = rp.state || normState(subj.state);
    if (searchedState && resultState && searchedState !== resultState && !flags.some(function (f) { return f.code === 'subject_address'; })) {
      subjectBad = true;
      flag('subject_state', 'Subject mismatch: searched state ' + searchedState + ' but the result subject state is ' + resultState);
    }
    var counties = [];
    if (subj.county) counties.push(str(subj.county));
    if (result.countyEvidence && result.countyEvidence.county) counties.push(str(result.countyEvidence.county));
    var mc = result.marketContext || (result.auditTrail && result.auditTrail.marketContext) || null;
    if (mc && mc.county) counties.push(str(mc.county));
    counties.forEach(function (c) {
      var cs = countyState(c);
      if (searchedState && cs && cs !== searchedState) {
        subjectBad = true;
        flag('subject_county', 'Subject mismatch: searched ' + (sp.city ? sp.city + ', ' : '') + searchedState + ' but the result shows county "' + c + '"');
      } else if (s.county && normCounty(s.county) && normCounty(c) && normCounty(s.county) !== normCounty(c)
          && !(countyState(s.county) && searchedState && countyState(s.county) !== searchedState)) {
        subjectBad = true;
        flag('subject_county', 'Subject mismatch: searched county "' + str(s.county) + '" but the result shows county "' + c + '"');
      }
    });
    if (s.apn && subj.apn && normApn(s.apn) && normApn(subj.apn) && normApn(s.apn) !== normApn(subj.apn) && !subjectBad) {
      subjectBad = true;
      flag('subject_apn', 'Subject mismatch: searched APN ' + str(s.apn) + ' but the result subject APN is ' + str(subj.apn));
    }

    /* 2-4. Per selected comp. */
    var comps = selectedComps(result);
    var subjBeds = subj.beds != null ? Number(subj.beds) : (s.beds != null ? Number(s.beds) : null);
    var subjBaths = subj.baths != null ? Number(subj.baths) : (s.baths != null ? Number(s.baths) : null);
    var subjSqft = Number(subj.sqft) > 0 ? Number(subj.sqft) : (Number(s.sqft) > 0 ? Number(s.sqft) : null);
    var badIdx = {};
    comps.forEach(function (c, i) {
      var label = str(c.address || 'comp ' + (i + 1));
      var why = compReason(c);
      var before = flags.length;
      var t = c.date ? Date.parse(c.date) : NaN;
      if (/120\s*mo/i.test(why)) {
        flag('stale', 'Stale comp: ' + label + ' selected under the retired 120-month rule ("' + why.slice(0, 120) + '")', label);
      }
      if (isFinite(t)) {
        var mo = (now - t) / MONTH_MS;
        if (mo > MAX_SALE_AGE_MONTHS) flag('stale', 'Stale comp: ' + label + ' sold ' + str(c.date) + (Number(c.amount) > 0 ? ' for ' + money(c.amount) : '') + ' — ' + Math.round(mo) + ' months old, engine limit ' + MAX_SALE_AGE_MONTHS + ' months', label);
      }
      if (subjBeds != null && isFinite(subjBeds) && c.beds != null && isFinite(Number(c.beds)) && Math.abs(Number(c.beds) - subjBeds) > BED_TOL)
        flag('beds', 'Bed mismatch: ' + label + ' has ' + c.beds + ' bd vs subject ' + subjBeds + ' bd (tolerance ±' + BED_TOL + ')', label);
      if (subjBaths != null && isFinite(subjBaths) && c.baths != null && isFinite(Number(c.baths)) && Math.abs(Number(c.baths) - subjBaths) > BATH_TOL)
        flag('baths', 'Bath mismatch: ' + label + ' has ' + c.baths + ' ba vs subject ' + subjBaths + ' ba (tolerance ±' + BATH_TOL + ')', label);
      if (subjSqft && Number(c.sqft) > 0 && Math.abs(Number(c.sqft) - subjSqft) > SQFT_TOL * subjSqft && !/any sqft/i.test(why))
        flag('sqft', 'Sqft mismatch: ' + label + ' is ' + c.sqft + ' sqft vs subject ' + subjSqft + ' sqft (tolerance ±' + Math.round(SQFT_TOL * 100) + '%)', label);
      var dist = c.distance != null ? Number(c.distance) : (c.distanceMiles != null ? Number(c.distanceMiles) : null);
      if (dist != null && isFinite(dist) && dist > MAX_DISTANCE_MI)
        flag('distance', 'Distance: ' + label + ' is ' + dist + ' mi from the subject (engine limit ' + MAX_DISTANCE_MI + ' mi)', label);
      /* p0-19: new-build vs older-subject guard (e.g. Birmingham 2025 new-builds for 1930 subject) */
      var subjYr = Number(subj.yearBuilt) > 1600 ? Number(subj.yearBuilt) : (Number(s.yearBuilt) > 1600 ? Number(s.yearBuilt) : null);
      var compYr = Number(c.yearBuilt) > 1600 ? Number(c.yearBuilt) : null;
      if (compYr && compYr >= 2020 && subjYr && (subjYr <= 1985 || (compYr - subjYr) >= 40)) {
        flag('new_build', 'New-build mismatch: ' + label + ' built ' + compYr + ' vs subject built ' + subjYr + ' — not an equivalent direct comp', label);
      } else if (compYr && compYr >= 2020 && !subjYr && /county-appraised reconciliation|reconciled toward county appraised/i.test(why + ' ' + str(result.basis))) {
        flag('new_build_reconciled', 'Spec-less new-build reconciliation: ' + label + ' built ' + compYr + ' adjusted via county-appraised fallback with subject yearBuilt missing', label);
      }
      if (flags.length > before) badIdx[i] = true;
    });

    /* 5. Engine / cache version. */
    if (result.engineVersion && result.engineVersion !== EXPECTED_ENGINE_VERSION)
      flag('engine_version', 'Engine version mismatch: result engineVersion ' + str(result.engineVersion) + ', expected ' + EXPECTED_ENGINE_VERSION);
    if (result.evidenceCacheVersion && result.evidenceCacheVersion !== EXPECTED_EVIDENCE_CACHE_VERSION)
      flag('cache_version', 'Evidence cache version mismatch: ' + str(result.evidenceCacheVersion) + ', expected ' + EXPECTED_EVIDENCE_CACHE_VERSION);
    if (opts.savedCopyEngine && opts.savedCopyEngine !== EXPECTED_ENGINE_VERSION)
      flag('cache_version', 'Saved browser copy from engine ' + str(opts.savedCopyEngine) + ', expected ' + EXPECTED_ENGINE_VERSION);

    /* 6. ARV missing / comps empty (quarantine already withholds and explains itself). */
    if (result.quarantineHold !== true && result.quarantined !== true) {
      if (!comps.length) flag('comps_empty', 'Comps empty: no selected comparable sales in the result');
      if (!(Number(result.arv) > 0)) flag('arv_missing', 'ARV missing: the result has no ARV' + (result.insufficientReason ? ' (' + str(result.insufficientReason).slice(0, 140) + ')' : ''));
    }

    return done();

    function done() {
      var comps2 = selectedComps(result);
      var good = [], bad = [];
      comps2.forEach(function (c, i) { if (subjectBad || badIdx[i]) bad.push(c); else good.push(c); });
      return { verdict: flags.length ? 'flag' : 'pass', reasons: reasons, flags: flags, goodComps: good, badComps: bad, subjectMismatch: subjectBad };
    }
  }

  function logEntry(o) {
    return {
      agent: 'Comp AI',
      version: COMP_AI_VERSION,
      at: new Date(o.nowMs || Date.now()).toISOString(),
      subject: str(o.subject),
      side: o.side || 'server',
      outcome: o.outcome, /* pass | fixed | blocked | skipped */
      retried: !!o.retried,
      reasons: (o.reasons || []).slice(0, 12),
      retryReasons: (o.retryReasons || []).slice(0, 12),
      keptComps: (o.keptComps || []).map(function (c) { return str(c.address || ''); }).slice(0, 6)
    };
  }

  /* Withhold valuation on a blocked result. Keeps good comps only. Never mutates input. */
  function blockResult(result, v, log) {
    var out = Object.assign({}, result || {});
    ['arv', 'arvLow', 'arvHigh', 'mao', 'lao', 'spread', 'headlineArv', 'screenArv', 'rawArv'].forEach(function (k) { if (k in out) out[k] = null; });
    out.best3 = (v && v.goodComps) ? v.goodComps.slice() : [];
    out.anchorCount = out.best3.length;
    if (Array.isArray(out.anchorPool)) out.anchorPool = out.anchorPool.filter(function (a) { return out.best3.indexOf(a) >= 0 || (v.goodComps || []).some(function (g) { return g && a && g.address === a.address; }); });
    if (out.deterministicRefactor) out.deterministicRefactor = null;
    out.stampable = false; out.doNotStamp = true; out.valuationApproved = false;
    out.panelStatus = 'COMP AI BLOCKED — REVIEW';
    out.compAiBlocked = true;
    var reasons = ((log && log.retryReasons && log.retryReasons.length) ? log.retryReasons : (v && v.reasons) || []);
    out.insufficientReason = 'COMP AI BLOCKED — ' + reasons.join('; ');
    if (out.compAuditTrail && out.compAuditTrail.counts) {
      out.compAuditTrail = Object.assign({}, out.compAuditTrail, {
        counts: Object.assign({}, out.compAuditTrail.counts, { selected: out.best3.length })
      });
    }
    out.compAi = log;
    return out;
  }

  function passThrough(result, log) {
    if (!result || typeof result !== 'object') return result;
    return Object.assign({}, result, { compAi: log });
  }

  /*
   * review(result, searched, { retry: async fn -> fresh result, alreadyRetried, side, nowMs })
   * -> { result, log, blocked }
   * retry is called at most once.
   */
  async function review(result, searched, opts) {
    opts = opts || {};
    var subject = str(searchedOf(searched).address);
    var v = validate(result, searched, opts);
    if (v.verdict === 'skip') {
      return { result: passThrough(result, logEntry({ subject: subject, side: opts.side, outcome: 'skipped', reasons: [v.note], nowMs: opts.nowMs })), log: null, blocked: false, skipped: true };
    }
    if (v.verdict === 'pass') {
      var lp = logEntry({ subject: subject, side: opts.side, outcome: 'pass', retried: !!opts.alreadyRetried, nowMs: opts.nowMs });
      return { result: passThrough(result, lp), log: lp, blocked: false };
    }
    if (opts.alreadyRetried || typeof opts.retry !== 'function') {
      var lb = logEntry({ subject: subject, side: opts.side, outcome: 'blocked', retried: !!opts.alreadyRetried, reasons: v.reasons, retryReasons: opts.alreadyRetried ? v.reasons : [], keptComps: v.goodComps, nowMs: opts.nowMs });
      return { result: blockResult(result, v, lb), log: lb, blocked: true };
    }
    var second = null;
    try { second = await opts.retry(v); } catch (e) { second = null; }
    if (second && second.__compAiRetryDeferred) {
      /* Caller could not retry now (server time budget): withhold numbers, ask the client to do the one fresh retry. */
      var ld = logEntry({ subject: subject, side: opts.side, outcome: 'blocked', retried: false, reasons: v.reasons, keptComps: v.goodComps, nowMs: opts.nowMs });
      ld.clientRetry = true;
      return { result: blockResult(result, v, ld), log: ld, blocked: true, deferred: true };
    }
    var v2 = validate(second, searched, opts);
    if (v2.verdict === 'pass' || v2.verdict === 'skip') {
      var lf = logEntry({ subject: subject, side: opts.side, outcome: v2.verdict === 'skip' ? 'skipped' : 'fixed', retried: true, reasons: v.reasons, nowMs: opts.nowMs });
      return { result: passThrough(second, lf), log: lf, blocked: false };
    }
    var lbb = logEntry({ subject: subject, side: opts.side, outcome: 'blocked', retried: true, reasons: v.reasons, retryReasons: v2.reasons, keptComps: v2.goodComps, nowMs: opts.nowMs });
    return { result: blockResult(second && typeof second === 'object' ? second : result, v2, lbb), log: lbb, blocked: true };
  }

  function escHtml(x) { return str(x).replace(/[&<>"']/g, function (ch) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]; }); }

  /* Panel HTML: Comp AI status + log; blocked shows reasons, kept comps, Retry. */
  function panelHtml(log, opts) {
    opts = opts || {};
    if (!log) return '';
    var color = log.outcome === 'blocked' ? '#ff8080' : (log.outcome === 'fixed' ? '#ffcc66' : '#7ee787');
    var title = { pass: 'Comp AI: passed', fixed: 'Comp AI: flagged, fresh retry fixed it', blocked: 'Comp AI: blocked — ARV/MAO/LAO withheld', skipped: 'Comp AI: skipped' }[log.outcome] || ('Comp AI: ' + log.outcome);
    var h = '<div data-comp-ai="1" data-comp-ai-outcome="' + escHtml(log.outcome) + '" style="background:var(--panel,#161b22);border:1px solid ' + color + ';border-radius:10px;padding:10px;font-size:12px;margin-top:10px">'
      + '<div style="font-weight:800;color:' + color + '">🤖 ' + escHtml(title) + '</div>';
    var rs = (log.retryReasons && log.retryReasons.length) ? log.retryReasons : log.reasons;
    if (log.outcome === 'blocked' || log.outcome === 'fixed') {
      if (log.outcome === 'fixed' && log.reasons && log.reasons.length) h += '<div style="margin-top:4px">First run flagged:</div><ul style="margin:2px 0 0 18px">' + log.reasons.map(function (r) { return '<li>' + escHtml(r) + '</li>'; }).join('') + '</ul>';
      if (log.outcome === 'blocked') h += '<div style="margin-top:4px">' + (log.retried ? 'Still flagged after one fresh retry:' : 'Flagged:') + '</div><ul style="margin:2px 0 0 18px">' + (rs || []).map(function (r) { return '<li>' + escHtml(r) + '</li>'; }).join('') + '</ul>';
    }
    if (log.outcome === 'blocked' && log.keptComps && log.keptComps.length)
      h += '<div style="margin-top:4px">Good comps kept (not used for ARV): ' + log.keptComps.map(escHtml).join('; ') + '</div>';
    if (log.outcome === 'blocked')
      h += '<div style="margin-top:8px"><button class="btn small primary" data-comp-ai-retry="1" onclick="' + (opts.retryCall || 'loadCompsForAddress()') + '">↻ Retry</button></div>';
    h += '<div style="color:var(--muted,#8b949e);margin-top:6px">Comp AI log · ' + escHtml(log.at) + ' · ' + escHtml(log.side) + ' · outcome ' + escHtml(log.outcome) + (log.retried ? ' · retried once' : '') + '</div></div>';
    return h;
  }

  /* Server fresh-run context: while a Comp AI retry runs, cache readers skip
     cached copies (comps freeze/same-day cache, screen fallback, anchor pool,
     headline, county evidence cache). AsyncLocalStorage keeps it per request. */
  var freshAls = null;
  try { if (typeof require === 'function' && typeof window === 'undefined') freshAls = new (require('async_hooks').AsyncLocalStorage)(); } catch (e) { freshAls = null; }
  function runFresh(fn) { return freshAls ? freshAls.run({ fresh: true }, fn) : fn(); }
  function isFreshRun() { try { var st = freshAls && freshAls.getStore(); return !!(st && st.fresh); } catch (e) { return false; } }

  /* p0-19: ONE shared address normalizer & canonical comps request builder for
     Quick Offer, Analyze Property, and every other client comps caller. */
  var CACHE_REV = 'p0-20';
  function normalizeAddress(addr) {
    var raw = str(addr).replace(/\s+/g, ' ').trim();
    if (!raw) return '';
    /* Strip stray comma before 5-digit ZIP ("Birmingham, AL, 35208" -> "Birmingham, AL 35208") */
    raw = raw.replace(/,\s*(\d{5}(?:-\d{4})?)\s*$/, ' $1').replace(/\s+,/g, ',').trim();
    /* p0-20: Insert missing comma between City and 2-letter US State ("1309 1st Ct W, Birmingham AL" -> "1309 1st Ct W, Birmingham, AL") */
    var parts = raw.split(',').map(function (x) { return x.trim(); }).filter(Boolean);
    if (parts.length === 2) {
      var m = parts[1].match(/^(.+?)\s+([A-Za-z]{2})(?:\s+(\d{5}(?:-\d{4})?))?$/);
      if (m && normState(m[2])) {
        var stUp = m[2].toUpperCase();
        parts[1] = m[1].trim();
        parts.push(m[3] ? (stUp + ' ' + m[3]) : stUp);
        raw = parts.join(', ');
      }
    }
    return raw;
  }
  function buildCompsRequest(addr, opts) {
    opts = opts || {};
    var normAddr = normalizeAddress(addr);
    var src = opts.subject && typeof opts.subject === 'object' ? opts.subject : {};
    var subject = {
      address: normAddr,
      beds: src.beds != null && src.beds !== '' ? Number(src.beds) : null,
      baths: src.baths != null && src.baths !== '' ? Number(src.baths) : null,
      sqft: Number(src.sqft) > 0 ? Number(src.sqft) : null,
      yearBuilt: Number(src.yearBuilt) > 1600 ? Number(src.yearBuilt) : null,
      isLot: src.isLot === true,
      apn: src.apn || null,
      county: src.county || null,
      subdivision: src.subdivision || null,
      neighborhood: src.neighborhood || null,
      lotSizeSqft: src.lotSizeSqft != null ? Number(src.lotSizeSqft) : null,
      lotAcres: src.lotAcres != null ? Number(src.lotAcres) : null,
      style: src.style || null,
      propertyType: src.propertyType || null,
      units: src.units != null ? Number(src.units) : null,
      conditionText: src.conditionText || null
    };
    var body = {
      subject: subject,
      sales: Array.isArray(opts.sales) ? opts.sales : [],
      repairs: opts.repairs != null ? Math.max(0, Number(opts.repairs) || 0) : 30000,
      budgetMs: Number(opts.budgetMs) > 0 ? Number(opts.budgetMs) : 14000,
      systemArv: Number(opts.systemArv) > 0 ? Number(opts.systemArv) : null,
      systemArvProvenance: opts.systemArvProvenance || null,
      systemArvAnchors: Array.isArray(opts.systemArvAnchors) ? opts.systemArvAnchors : null
    };
    if (opts.compAiFresh === true) body.compAiFresh = true;
    return body;
  }

  return {
    CACHE_REV: CACHE_REV,
    normalizeAddress: normalizeAddress,
    buildCompsRequest: buildCompsRequest,
    runFresh: runFresh,
    isFreshRun: isFreshRun,
    COMP_AI_VERSION: COMP_AI_VERSION,
    EXPECTED_ENGINE_VERSION: EXPECTED_ENGINE_VERSION,
    EXPECTED_EVIDENCE_CACHE_VERSION: EXPECTED_EVIDENCE_CACHE_VERSION,
    MAX_SALE_AGE_MONTHS: MAX_SALE_AGE_MONTHS,
    parseAddress: parseAddress,
    validate: validate,
    review: review,
    blockResult: blockResult,
    panelHtml: panelHtml
  };
});
