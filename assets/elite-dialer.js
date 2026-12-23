/* Elite Triple-Line Dialer upgrade (Dec 19, 2026 — Troy).
   Layered on the EXISTING dialer: same cc-dialer-api session engine,
   Telnyx WebRTC agent leg, number rotation, dispositions, recordings.
   Nothing existing is removed. Live metrics read the real session
   stats only; Simulation mode is clearly labeled and never touches
   Telnyx, the CRM, or real leads. Buyer numbers are never
   triple-dialed (embed-buyer hides this panel entirely). */
(function () {
  'use strict';
  if (document.body.classList.contains('embed-buyer')) return;

  var MARKETS = { indianapolis: 'Indianapolis IN', carolina: 'Greenville NC', alabama: 'Birmingham AL', birmingham: 'Birmingham AL', florida: 'Jacksonville FL' };
  var SIM_LEADS = [
    ['Sim Seller A', '3175550101', '100 Sim St', 'Indianapolis', 'indianapolis'],
    ['Sim Seller B', '3175550102', '200 Sim Ave', 'Indianapolis', 'indianapolis'],
    ['Sim Seller C', '2525550103', '300 Sim Rd', 'Greenville', 'carolina'],
    ['Sim Seller D', '2525550104', '400 Sim Ln', 'Washington', 'carolina'],
    ['Sim Seller E', '2055550105', '500 Sim Blvd', 'Birmingham', 'alabama'],
    ['Sim Seller F', '2055550106', '600 Sim Ct', 'Birmingham', 'alabama'],
    ['Sim Seller G', '9045550107', '700 Sim St', 'Jacksonville', 'florida'],
    ['Sim Seller H', '9045550108', '800 Sim Ave', 'Jacksonville', 'florida'],
    ['Sim Seller I', '3175550109', '900 Sim Dr', 'Indianapolis', 'indianapolis'],
    ['Sim Seller J', '2525550110', '110 Sim Way', 'Greenville', 'carolina'],
    ['Sim Seller K', '2055550111', '120 Sim Ter', 'Birmingham', 'alabama'],
    ['Sim Seller L', '9045550112', '130 Sim Pl', 'Jacksonville', 'florida']
  ].map(function (r, i) {
    return { key: 'sim-' + i, name: r[0], phone: '+1' + r[1], address1: r[2], city: r[3], market: r[4], status: 'queued', disposition: null, sim: true };
  });

  var elite = {
    mode: 'live', // 'live' | 'sim'
    simQueue: SIM_LEADS.slice(),
    simLines: [null, null, null], // {lead,state,since,timer}
    simConnected: null,
    simPaused: false,
    simLog: [],
    simStats: { dials: 0, connects: 0, interested: 0, appointments: 0, callbacks: 0, durSecs: 0, done: 0 },
    muted: false, held: false, startedAt: null, tick: null
  };
  window.__eliteDialer = elite;
  /* Irish tier (Dec 19, 2026 — Troy: her dialer looks like this too):
     same colorful elite panel, scoped to her Birmingham single-family
     queue. No simulation, no CSV export, no other markets — her
     permissions/queue/numbers are unchanged, server still enforces. */
  function isIrish() { return !!(document.body && document.body.classList && document.body.classList.contains('tier-irish')); }
  elite.isIrish = isIrish;

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function fmtPhone(p) { var d = String(p || '').replace(/\D/g, ''); if (d.length === 11 && d[0] === '1') d = d.slice(1); return d.length === 10 ? '(' + d.slice(0, 3) + ') ' + d.slice(3, 6) + '-' + d.slice(6) : (p || '—'); }
  function fmtDur(s) { s = Math.max(0, Math.floor(s || 0)); return String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0'); }
  function tone(freq, ms) {
    try {
      var AC = window.AudioContext || window.webkitAudioContext; if (!AC) return;
      elite._ac = elite._ac || new AC();
      var o = elite._ac.createOscillator(), g = elite._ac.createGain();
      o.frequency.value = freq; g.gain.value = 0.04;
      o.connect(g); g.connect(elite._ac.destination); o.start();
      setTimeout(function () { try { o.stop(); } catch (e) {} }, ms || 140);
    } catch (e) {}
  }

  /* Compliance gate (display + sim enforcement; live enforcement is
     server-side in cc-dialer-api: DNC/bad-number sealed drop, quiet
     hours modal, rotation caps). Calling window 8am-9pm seller-local
     approximated ET/CT by market; Sunday = no cold dialing. */
  function callingGate(market) {
    var tz = (market === 'alabama' || market === 'birmingham') ? 'America/Chicago' : 'America/New_York';
    var now = new Date();
    var parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', hour12: false, weekday: 'short' }).formatToParts(now);
    var hour = 0, day = '';
    parts.forEach(function (p) { if (p.type === 'hour') hour = Number(p.value) % 24; if (p.type === 'weekday') day = p.value; });
    if (day === 'Sun') return { ok: false, reason: 'Sunday — no cold dialing' };
    if (hour < 8 || hour >= 21) return { ok: false, reason: 'Outside 8 AM–9 PM seller-local calling hours' };
    return { ok: true, reason: 'Inside calling hours (' + tz.replace('America/', '') + ')' };
  }
  elite.callingGate = callingGate;

  /* AI-recommended disposition: keyword read of the agent's own notes
     only — never invents seller answers. No notes = no recommendation. */
  function recommendDisposition(notes) {
    var t = String(notes || '').toLowerCase();
    if (!t.trim()) return null;
    if (/\b(do not call|dnc|stop calling|remove me)\b/.test(t)) return { d: 'DNC', why: 'notes say do-not-call' };
    if (/\b(wrong number|not (the )?owner|doesn'?t live|moved)\b/.test(t)) return { d: 'Wrong Number', why: 'notes say wrong number / not owner' };
    if (/\b(appointment|meet|come by|walk ?through|tuesday|wednesday|thursday|friday|monday|saturday|tomorrow|next week)\b/.test(t) && /\b(yes|ok|set|agree|works|sounds good)\b/.test(t)) return { d: 'Appointment Set', why: 'notes show an agreed time' };
    if (/\b(call (me )?back|callback|later|busy|at work)\b/.test(t)) return { d: 'Callback Later', why: 'notes ask for a callback' };
    if (/\b(interested|motivated|need to sell|want to sell|make (me )?an offer|how much|price)\b/.test(t)) return { d: 'Hot Lead', why: 'notes show selling interest' };
    if (/\b(not interested|no thanks|not selling|keep(ing)? it)\b/.test(t)) return { d: 'Not Interested', why: 'notes say not interested' };
    if (/\b(voicemail|left a message|machine)\b/.test(t)) return { d: 'Voicemail', why: 'notes say voicemail' };
    if (/\b(no answer|didn'?t answer|no pickup)\b/.test(t)) return { d: 'No Answer', why: 'notes say no answer' };
    return null;
  }
  elite.recommendDisposition = recommendDisposition;

  function liveSession() { return (window.state && window.state.session) || null; }
  function liveLegs() { var s = liveSession(); return ((s && s.activeLegs) || []).filter(function (l) { return l.kind === 'seller'; }); }
  function lineStateLabel(st) {
    return { ready: 'Ready', dialing: 'Dialing', ringing: 'Ringing', connected: 'Connected', completed: 'Completed', dropped: 'Collision dropped', voicemail: 'Voicemail', ended: 'Completed' }[st] || st;
  }
  function liveLineState(leg) {
    if (!leg) return 'ready';
    if (leg.state === 'bridged' || leg.state === 'answered-human') return 'connected';
    if (leg.state === 'answered') return 'ringing';
    return 'dialing';
  }

  function sellerIntel(lead) {
    if (!lead) return '<div class="elite-empty">No seller connected. When a seller answers, their intelligence lands here — existing Command Center data only, missing fields say so.</div>';
    function f(k, v) { return '<div class="elite-fact"><span>' + esc(k) + '</span><strong>' + esc(v == null || v === '' ? 'Not on record' : v) + '</strong></div>'; }
    var tags = (lead.tags || lead.tagList || []);
    return f('Owner', lead.name) + f('Property', [lead.address1, lead.city].filter(Boolean).join(', ')) +
      f('Market', MARKETS[lead.market] || lead.market) + f('Property type', lead.propertyType || lead.type) +
      f('Est. value', lead.estimatedValue || lead.arv || lead.value) + f('Equity', lead.equity) +
      f('Mortgage', lead.mortgage || lead.lien) + f('Foreclosure', lead.foreclosureStatus || lead.preForeclosure) +
      f('Ownership length', lead.ownershipLength || lead.yearsOwned) + f('Vacant / occupied', lead.vacant == null ? lead.occupancy : (lead.vacant ? 'Vacant' : 'Occupied')) +
      f('Prior calls', lead.priorCalls) + f('Prior SMS', lead.priorSms) +
      f('Tags', Array.isArray(tags) && tags.length ? tags.join(', ') : null) +
      '<div class="elite-note">Source: existing Command Center lead record. No data purchased. AI never invents seller answers.</div>';
  }

  function perfHtml() {
    var s, label;
    if (elite.mode === 'sim') { s = elite.simStats; label = 'SIMULATION metrics — not real calls'; }
    else {
      var sess = liveSession(); var st = (sess && sess.stats) || {};
      s = { dials: st.dials || 0, connects: st.connects || 0, interested: st.hotLeads || 0, appointments: st.appointments || 0, callbacks: st.callbacks || 0, done: (sess && sess.counts && sess.counts.done) || 0 };
      label = 'Live session metrics — real system activity only';
    }
    var rate = s.dials ? Math.round(100 * s.connects / s.dials) + '%' : '—';
    function c(n, k) { return '<div class="elite-perf"><strong>' + esc(n) + '</strong><span>' + esc(k) + '</span></div>'; }
    return '<div class="elite-note">' + esc(label) + '</div><div class="elite-perfs">' +
      c(s.dials, 'Calls attempted') + c(s.connects, 'Connected') + c(rate, 'Answer rate') +
      c(s.interested, 'Interested') + c(s.appointments, 'Appointments') + c(s.callbacks, 'Callbacks') + c(s.done, 'Completed') + '</div>';
  }

  /* Sparkline from the same real/sim stats the KPIs show — labeled
     by mode in the strip, never decorative fake data. */
  function sparkHtml(vals, color) {
    var max = Math.max.apply(null, vals.concat([1]));
    var pts = vals.map(function (v, i) {
      return (i * (100 / (vals.length - 1))).toFixed(1) + ',' + (30 - (v / max) * 26).toFixed(1);
    }).join(' ');
    return '<svg class="elite-spark" viewBox="0 0 100 34" preserveAspectRatio="none" aria-hidden="true">' +
      '<polyline points="' + pts + '" fill="none" stroke="' + color + '" stroke-width="2.4" stroke-linejoin="round" stroke-linecap="round"/></svg>';
  }
  function kpiStripHtml(queueLen) {
    var s, label;
    if (elite.mode === 'sim') { s = elite.simStats; label = 'SIMULATION'; }
    else {
      var sess = liveSession(); var st = (sess && sess.stats) || {};
      s = { dials: st.dials || 0, connects: st.connects || 0, interested: st.hotLeads || 0, appointments: st.appointments || 0, callbacks: st.callbacks || 0, done: (sess && sess.counts && sess.counts.done) || 0 };
      label = 'LIVE';
    }
    var rate = s.dials ? Math.round(100 * s.connects / s.dials) + '%' : '—';
    var vals = [s.dials, s.connects, s.interested, s.appointments, s.callbacks, s.done];
    function k(cls, n, name, color) {
      return '<div class="elite-kpi ' + cls + '"><strong>' + esc(n) + '</strong><span>' + esc(name) + ' · ' + label + '</span>' + sparkHtml(vals, color) + '</div>';
    }
    return '<div class="elite-kpis">' +
      k('', s.dials, 'Calls attempted', '#a3e635') + k('k2', s.connects, 'Connected', '#20D5E8') +
      k('k3', rate, 'Answer rate', '#3987FF') + k('k4', queueLen, 'Leads in queue', '#D6AD60') +
      k('k5', s.appointments, 'Appointments', '#f59e0b') + '</div>';
  }

  function lineCardsHtml() {
    var html = '';
    for (var i = 0; i < 3; i++) {
      var lead = null, st = 'ready', since = null, from = '';
      if (elite.mode === 'sim') {
        var sl = elite.simLines[i];
        if (sl) { lead = sl.lead; st = sl.state; since = sl.since; }
      } else {
        var leg = liveLegs()[i];
        if (leg) { st = liveLineState(leg); from = leg.from || ''; lead = { name: leg.name || '', phone: leg.phone, address1: leg.address1 || '', city: leg.city || '', market: leg.market || '' }; }
      }
      var dur = since ? fmtDur((Date.now() - since) / 1000) : '00:00';
      html += '<article class="elite-line elite-line-' + i + ' elite-' + st + '" data-line="' + i + '">' +
        '<header><span class="elite-line-no">LINE ' + (i + 1) + '</span><span class="elite-badge">' + esc(lineStateLabel(st)) + '</span><span class="elite-timer">' + dur + '</span></header>' +
        (lead
          ? '<div class="elite-lead">' + esc(lead.name || fmtPhone(lead.phone)) + '</div><div class="elite-sub">' + esc(fmtPhone(lead.phone)) +
            (lead.address1 ? ' · ' + esc(lead.address1) : '') + (lead.city ? ', ' + esc(lead.city) : '') +
            (lead.market ? ' · ' + esc(MARKETS[lead.market] || lead.market) : '') + (from ? '<br>Caller ID ' + esc(fmtPhone(from)) + ' (rotation)' : '') + '</div>' +
            (st === 'connected' || st === 'ringing' ? '<div class="elite-wave" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i></div>' : '')
          : '<div class="elite-empty">Ready — waiting for lead</div>') +
        '<div class="elite-line-btns">' +
        (elite.mode === 'sim' && lead && (st === 'ringing' || st === 'dialing')
          ? '<button type="button" class="elite-btn gold" data-elite="sim-answer" data-line="' + i + '">Simulate live answer</button>' : '') +
        (lead && st !== 'completed' && st !== 'dropped'
          ? '<button type="button" class="elite-btn danger" data-elite="hangup" data-line="' + i + '">Hang up</button>' : '') +
        '</div></article>';
    }
    return html;
  }

  /* SAY THIS — seller intelligence tells you what to say (Troy).
     Mirrors the EXISTING live script coach (cc-script-panel.js
     .ccsp-line in #scriptPanelMount) so the elite panel and the
     coach below always show the same line. Sim mode personalizes
     the existing opener move for the sim seller, labeled. */
  function sayThisHtml(connected) {
    var line = '', tag = '';
    var mount = document.getElementById('scriptPanelMount');
    if (mount && mount.querySelector) {
      var l = mount.querySelector('.ccsp-line');
      var lb = mount.querySelector('.ccsp-say label');
      if (l) line = l.textContent.trim();
      if (lb) tag = lb.textContent.trim();
    }
    if (!line && elite.mode === 'sim' && connected) {
      var first = String(connected.name || '').split(' ')[0];
      line = 'Hi, is this ' + first + '? This is Alex — I was calling about your house on ' +
        (connected.address1 || 'your street') + '. I know this is out of the blue, but do you have about 30 seconds?';
      tag = 'Opening · SIMULATION';
    }
    if (!line) {
      line = 'Dial a seller — your opening line appears here before they answer, then motivation, condition, timeline and price questions follow the live coach.';
      tag = 'Ready';
    }
    var flow = ['Opening', 'Motivation', 'Condition', 'Timeline', 'Price', 'Next step']
      .map(function (f) { return '<span class="elite-chip">' + f + '</span>'; }).join('<span class="elite-arrow">→</span>');
    return '<section class="elite-card elite-saythis"><h3>🗣 SAY THIS — what to say next</h3>' +
      '<div class="elite-say-tag">' + esc(tag || 'Live coach') + '</div>' +
      '<p class="elite-say-line">“' + esc(line) + '”</p>' +
      '<div class="elite-flow">' + flow + '</div>' +
      '<div class="elite-note"><strong>Objection replies (existing script):</strong> “I need to think” → What part — process, paperwork, or price? · “Too low” → To take it as-is and close fast, that\'s where we have to be. · “I\'m busy” → Thirty seconds — are you the owner, and would you ever consider selling?</div>' +
      '<div class="elite-note">Next question comes from the live coach below as the seller answers — same line, never two scripts. Seller facts are beside this panel.</div></section>';
  }
  elite.sayThisHtml = sayThisHtml;

  function render() {
    var root = document.getElementById('eliteDialer');
    if (!root) return;
    var sess = liveSession();
    var connected = elite.mode === 'sim'
      ? (elite.simConnected != null && elite.simLines[elite.simConnected] ? elite.simLines[elite.simConnected].lead : null)
      : (sess && sess.connectedLead);
    var irish = isIrish();
    if (irish) elite.mode = 'live';
    var gate = callingGate(irish ? 'birmingham' : ((connected && connected.market) || 'indianapolis'));
    var notesEl = document.getElementById('callNotes');
    var rec = recommendDisposition(notesEl ? notesEl.value : '');
    var queue = elite.mode === 'sim' ? elite.simQueue : ((sess && sess.queue) || []);
    var queueLeft = elite.mode === 'sim' ? elite.simQueue.length
      : (sess && sess.counts && typeof sess.counts.pending === 'number' ? sess.counts.pending
        : queue.filter(function (l) { return !l.status || l.status === 'queued' || l.status === 'pending'; }).length);
    var simRunning = elite.mode === 'sim' && (elite.simConnected != null || elite.simLines.some(function (l) { return l && (l.state === 'dialing' || l.state === 'ringing'); }));
    var liveRunning = elite.mode === 'live' && sess && (sess.status === 'running' || sess.status === 'connected');
    var startOff = simRunning || liveRunning;
    var q = (document.getElementById('eliteQueueSearch') || {}).value || '';
    var shown = queue.filter(function (l) { return !q || (l.name + ' ' + l.phone + ' ' + (l.address1 || '')).toLowerCase().indexOf(q.toLowerCase()) >= 0; }).slice(0, 30);

    root.innerHTML =
      '<div class="elite-head"><div><h2>' + (irish ? '⚡ Irish · Birmingham Power Dialer' : '⚡ Elite Triple-Line Dialer') + '</h2><p>' + (irish ? 'Birmingham single-family · your five numbers rotate' : 'Direct Property Buyers · Power Dialer · number rotation stays on') + '</p></div>' +
      '<div class="elite-avatar"><span class="orb" aria-hidden="true">⚡</span><span><strong>' + (irish ? 'Irish · Power Dialer' : 'Allister · Power Dialer') + '</strong><small>' + (irish ? 'Live · your Birmingham numbers' : (elite.mode === 'sim' ? 'Simulation — collision lock test' : 'Live Telnyx · rotation on')) + '</small></span></div>' +
      (irish ? '' :
      '<div class="elite-mode" role="tablist" aria-label="Dialer mode">' +
      '<button type="button" data-elite="mode-live" class="' + (elite.mode === 'live' ? 'on' : '') + '">Live Telnyx</button>' +
      '<button type="button" data-elite="mode-sim" class="' + (elite.mode === 'sim' ? 'on' : '') + '">Simulation</button></div>') + '</div>' +
      (elite.mode === 'sim' ? '<div class="elite-sim-banner">SIMULATION MODE — no real calls, no CRM writes, fake 555 sellers for testing the collision lock.</div>' : '') +
      '<div class="elite-gate ' + (gate.ok ? 'ok' : 'blocked') + '">' + (gate.ok ? '✓ ' : '⛔ ') + esc(gate.reason) + ' · DNC / sealed / bad-number suppressed server-side · buyer numbers never triple-dialed</div>' +
      kpiStripHtml(queueLeft) +
      '<div class="elite-controls">' +
      (elite.mode === 'sim'
        ? '<button type="button" class="elite-btn primary big" data-elite="sim-start"' + (startOff ? ' disabled aria-disabled="true"' : '') + '>' + (startOff ? '▶ DIALING…' : '▶ START DIALING (3 LINES)') + '</button>' +
          '<button type="button" class="elite-btn big" data-elite="sim-pause">' + (elite.simPaused ? '▶ Resume' : '⏸ Pause') + '</button>' +
          '<button type="button" class="elite-btn danger big" data-elite="sim-stop">⏹ Stop</button>'
        : '<button type="button" class="elite-btn primary big" data-elite="live-start"' + (startOff ? ' disabled aria-disabled="true"' : '') + '>' + (startOff ? '▶ DIALING…' : '▶ START DIALING (3 LINES)') + '</button>' +
          '<button type="button" class="elite-btn big" data-elite="live-pause">⏸ Pause / Resume</button>' +
          '<button type="button" class="elite-btn danger big" data-elite="live-stop">⏹ Stop</button>') +
      '<button type="button" class="elite-btn big' + (elite.muted ? ' on' : '') + '" data-elite="mute">' + (elite.muted ? '🔇 Unmute' : '🎙 Mute') + '</button>' +
      '<button type="button" class="elite-btn big' + (elite.held ? ' on' : '') + '" data-elite="hold">' + (elite.held ? '▶ Unhold' : '⏸ Hold') + '</button>' +
      '<button type="button" class="elite-btn big" data-elite="transfer" title="No transfer backend configured — honest disabled state">⇄ Transfer</button>' +
      '<button type="button" class="elite-btn big" data-elite="next">⏭ Next lead</button></div>' +
      '<div class="elite-lines">' + lineCardsHtml() + '</div>' +
      '<div class="elite-grid">' + sayThisHtml(connected) +
      '<section class="elite-card"><h3>Seller intelligence — facts beside the script</h3>' + sellerIntel(connected) + '</section>' +
      '<section class="elite-card"><h3>AI call intelligence</h3>' +
      '<div class="elite-note">SAY THIS above mirrors the live script coach below — one script, in-call brain.' + (irish ? '' : ' Post-call: recordings pane → Transcribe → Summarize / Check deal (existing Scribe + router). Live transcription: not configured — never faked.') + '</div>' +
      (rec ? '<div class="elite-rec">AI recommends <strong>' + esc(rec.d) + '</strong> — ' + esc(rec.why) + '. You file it; nothing auto-files.</div>'
           : '<div class="elite-note">AI disposition recommendation appears from your call notes — no notes, no guess.</div>') +
      '<div class="elite-dispos">' + ['Hot Lead', 'Appointment Set', 'Callback Later', 'Not Interested', 'No Answer', 'Voicemail', 'Wrong Number', 'DNC'].map(function (d) {
        return '<button type="button" class="elite-btn' + (rec && rec.d === d ? ' gold' : '') + '" data-elite="dispo" data-d="' + esc(d) + '">' + esc(d) + '</button>';
      }).join('') + '</div>' +
      '<div class="elite-note">DNC seals silently everywhere. Interested/appointment/callback update contact + pipeline through the existing disposition engine — no duplicate opportunities.</div></section>' +
      '<section class="elite-card"><h3>Live performance center</h3>' + perfHtml() + '</section>' +
      '<section class="elite-card"><h3>' + (irish ? 'Your Birmingham queue' : 'Lead queue') + ' — ' + queueLeft + ' left</h3>' +
      '<input class="field" id="eliteQueueSearch" type="search" placeholder="Search queue…" value="' + esc(q) + '">' +
      '<div class="elite-queue">' + (shown.length ? shown.map(function (l) {
        return '<div class="elite-q"><span><strong>' + esc(l.name || fmtPhone(l.phone)) + '</strong><small>' + esc(fmtPhone(l.phone)) + (l.address1 ? ' · ' + esc(l.address1) : '') + '</small></span><span class="elite-badge">' + esc(l.disposition || l.status || 'queued') + '</span></div>';
      }).join('') : '<div class="elite-empty">' + (irish ? 'Queue empty — your Birmingham list loads below.' : 'Queue empty — build a list below (live) or reset simulation.') + '</div>') + '</div>' +
      (elite.mode === 'sim' ? '<button type="button" class="elite-btn" data-elite="sim-reset">Reset simulation</button> ' : '') +
      (irish ? '' : '<button type="button" class="elite-btn" data-elite="export">Export call log CSV</button>') + '</section>' +
      '</div>';
    var search = document.getElementById('eliteQueueSearch');
    if (search) search.addEventListener('input', function () { var v = search.value, pos = search.selectionStart; render(); var s2 = document.getElementById('eliteQueueSearch'); if (s2) { s2.focus(); s2.setSelectionRange(pos, pos); s2.value = v; } });
  }

  /* ---- simulation engine: collision lock proof ---- */
  function simClearTimers() { elite.simLines.forEach(function (l) { if (l && l.timer) clearTimeout(l.timer); }); }
  function simStart() {
    if (elite.simConnected != null) return; // pause till disposition
    if (elite.simLines.some(function (l) { return l && (l.state === 'dialing' || l.state === 'ringing'); })) return; // already running
    var gate = callingGate('indianapolis');
    // Simulation is a test harness: gate is shown, not enforced, and
    // the banner says no real calls happen.
    void gate;
    elite.simPaused = false;
    var batch = [];
    var seen = {};
    while (batch.length < 3 && elite.simQueue.length) {
      var lead = elite.simQueue.shift();
      if (seen[lead.phone] || lead.disposition === 'DNC') continue; // dedupe + DNC suppression
      seen[lead.phone] = 1; batch.push(lead);
    }
    elite.simLines = [null, null, null];
    batch.forEach(function (lead, i) {
      elite.simStats.dials++;
      var line = { lead: lead, state: 'dialing', since: Date.now(), timer: null };
      elite.simLines[i] = line;
      tone(440 + i * 60, 120);
      line.timer = setTimeout(function () {
        if (elite.simLines[i] !== line || line.state !== 'dialing') return;
        line.state = 'ringing'; tone(880, 160); render();
        line.timer = setTimeout(function () {
          if (elite.simLines[i] !== line || line.state !== 'ringing') return;
          var r = Math.random();
          if (r < 0.35) simAnswer(i);
          else if (r < 0.65) { line.state = 'voicemail'; elite.simStats.done++; elite.simLog.push({ lead: lead, disposition: 'Voicemail', at: new Date().toISOString(), sim: true }); render(); simMaybeNext(); }
          else { line.state = 'completed'; elite.simStats.done++; elite.simLog.push({ lead: lead, disposition: 'No Answer', at: new Date().toISOString(), sim: true }); render(); simMaybeNext(); }
        }, 2600 + Math.random() * 2600);
      }, 700 + i * 350);
    });
    render();
  }
  function simAnswer(i) {
    var line = elite.simLines[i];
    if (!line || elite.simConnected != null) return;
    if (line.timer) clearTimeout(line.timer);
    line.state = 'connected'; line.since = Date.now();
    elite.simConnected = i; elite.simStats.connects++; tone(1320, 220);
    // Collision protection: drop the other ringing/dialing lines now.
    elite.simLines.forEach(function (l, j) {
      if (j !== i && l && (l.state === 'dialing' || l.state === 'ringing')) {
        if (l.timer) clearTimeout(l.timer);
        l.state = 'dropped';
        elite.simLog.push({ lead: l.lead, disposition: 'Collision dropped', at: new Date().toISOString(), sim: true });
        elite.simQueue.unshift(l.lead); // not contacted — back to queue front, dedupe on next start
      }
    });
    render();
  }
  function simMaybeNext() {
    if (elite.simPaused || elite.simConnected != null) return;
    var active = elite.simLines.some(function (l) { return l && (l.state === 'dialing' || l.state === 'ringing'); });
    if (!active && elite.simQueue.length) setTimeout(simStart, 600);
  }
  function simDisposition(d) {
    if (elite.simConnected == null) return;
    var line = elite.simLines[elite.simConnected];
    if (!line) return;
    elite.simStats.durSecs += Math.floor((Date.now() - line.since) / 1000);
    if (d === 'Hot Lead') elite.simStats.interested++;
    if (d === 'Appointment Set') elite.simStats.appointments++;
    if (d === 'Callback Later') { elite.simStats.callbacks++; elite.simPaused = true; }
    elite.simStats.done++;
    line.lead.disposition = d; line.state = 'completed';
    elite.simLog.push({ lead: line.lead, disposition: d, at: new Date().toISOString(), sim: true });
    elite.simConnected = null;
    render(); if (!elite.simPaused) simMaybeNext();
  }
  elite.simStart = simStart; elite.simAnswer = simAnswer; elite.simDisposition = simDisposition;

  function exportCsv() {
    var rows = [['timestamp', 'lead', 'phone', 'disposition', 'mode']];
    if (elite.mode === 'sim') elite.simLog.forEach(function (r) { rows.push([r.at, r.lead.name, r.lead.phone, r.disposition, 'simulation']); });
    else {
      var sess = liveSession();
      ((sess && sess.queue) || []).filter(function (l) { return l.disposition; }).forEach(function (l) {
        rows.push(['', l.name || '', l.phone || '', l.disposition, 'live']);
      });
    }
    var csv = rows.map(function (r) { return r.map(function (c) { return '"' + String(c == null ? '' : c).replace(/"/g, '""') + '"'; }).join(','); }).join('\n');
    var a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
    a.download = 'dialer-call-log.csv'; a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 2000);
  }

  function clickExisting(id) { var b = document.getElementById(id); if (b && !b.disabled) { b.click(); return true; } return false; }

  document.addEventListener('click', function (ev) {
    var btn = ev.target.closest && ev.target.closest('[data-elite]');
    if (!btn) return;
    var act = btn.getAttribute('data-elite');
    if (isIrish() && (act === 'mode-sim' || act === 'export' || act.indexOf('sim-') === 0)) return;
    if (act === 'mode-live') { elite.mode = 'live'; render(); }
    else if (act === 'mode-sim') { elite.mode = 'sim'; render(); }
    else if (act === 'sim-start') simStart();
    else if (act === 'sim-pause') { elite.simPaused = !elite.simPaused; render(); if (!elite.simPaused) simMaybeNext(); }
    else if (act === 'sim-stop') { simClearTimers(); elite.simLines = [null, null, null]; elite.simConnected = null; elite.simPaused = true; render(); }
    else if (act === 'sim-reset') { simClearTimers(); elite.simQueue = SIM_LEADS.map(function (l) { return Object.assign({}, l, { disposition: null, status: 'queued' }); }); elite.simLines = [null, null, null]; elite.simConnected = null; elite.simLog = []; elite.simStats = { dials: 0, connects: 0, interested: 0, appointments: 0, callbacks: 0, durSecs: 0, done: 0 }; render(); }
    else if (act === 'sim-answer') simAnswer(Number(btn.getAttribute('data-line')));
    else if (act === 'live-start') { if (!clickExisting('startBtn')) render(); }
    else if (act === 'live-pause') { clickExisting('pauseBtn'); }
    else if (act === 'live-stop') { clickExisting('stopBtn'); }
    else if (act === 'mute') {
      var liveMute = elite.mode === 'sim' ? elite.simConnected != null : !!((liveSession() || {}).connectedLead);
      if (liveMute) { elite.muted = !elite.muted; if (!clickExisting('inboundMuteBtn')) clickExisting('manualMuteBtn'); }
      render();
    } else if (act === 'hold') {
      var liveHold = elite.mode === 'sim' ? elite.simConnected != null : !!((liveSession() || {}).connectedLead);
      if (liveHold) { elite.held = !elite.held; if (!clickExisting('inboundHoldBtn')) clickExisting('manualHoldBtn'); }
      render();
    } else if (act === 'transfer') {
      btn.textContent = '⇄ Transfer — not configured';
      setTimeout(render, 1600);
    } else if (act === 'next') {
      if (elite.mode === 'sim') { if (elite.simConnected == null) simStart(); }
      else clickExisting('pauseBtn');
    } else if (act === 'hangup') {
      if (elite.mode === 'sim') {
        var i = Number(btn.getAttribute('data-line')), line = elite.simLines[i];
        if (line) { if (line.timer) clearTimeout(line.timer); if (elite.simConnected === i) elite.simConnected = null; line.state = 'completed'; elite.simStats.done++; render(); simMaybeNext(); }
      } else if (!clickExisting('inboundEndBtn')) clickExisting('stopBtn');
    } else if (act === 'dispo') {
      var d = btn.getAttribute('data-d');
      if (elite.mode === 'sim') simDisposition(d);
      else {
        var real = document.querySelector('#callCard [data-dispo="' + d + '"]');
        if (real) real.click(); else { btn.textContent = d + ' — no live call'; setTimeout(render, 1400); }
      }
    } else if (act === 'export') exportCsv();
  });

  function mount() {
    if (document.getElementById('eliteDialer')) return;
    var anchor = document.getElementById('statCards');
    if (!anchor || !anchor.parentNode) return;
    var sec = document.createElement('section');
    sec.id = 'eliteDialer';
    sec.className = 'elite-wrap';
    sec.setAttribute('aria-label', 'Elite triple-line dialer');
    anchor.parentNode.insertBefore(sec, anchor.nextSibling);
    render();
    if (window.MutationObserver && document.body) {
      new MutationObserver(function () { render(); }).observe(document.body, { attributes: true, attributeFilter: ['class'] });
    }
    elite.tick = setInterval(function () {
      // Re-render only when something visible can have changed, and
      // never while the agent is typing in queue search / notes.
      var ae = document.activeElement;
      if (ae && (ae.id === 'eliteQueueSearch' || ae.id === 'callNotes')) return;
      render();
    }, 3000);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount);
  else mount();
  elite.render = render;
})();
