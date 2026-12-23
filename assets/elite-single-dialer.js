/* Elite Single-Line Conversations Dialer (Dec 19, 2026 — Troy).
   Layers on the existing conversations dialer pod: same cc-call-api,
   Telnyx WebRTC, Calling-From picker, keypad, call box, disposition
   row. Nothing removed. Analytics count only real in-page call
   events this session; seller facts read the open thread DOM only,
   missing = "Not on record". AI recommendation reads agent notes
   text only, never invents seller answers. */
(function () {
  'use strict';
  var elite = { expanded: false, /* r17: details collapsed default, SAY THIS+seller always visible */ calls: 0, connects: 0, dispositions: {}, startedAt: null, muted: false, held: false, speaker: false };
  window.__eliteSingle = elite;
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function txt(sel) { var e = document.querySelector(sel); return e ? e.textContent.trim() : ''; }
  function digits(p) { var d = String(p || '').replace(/\D/g, ''); if (d.length === 11 && d[0] === '1') d = d.slice(1); return d; }
  function fmtNum(p) { var d = digits(p); return d.length === 10 ? '(' + d.slice(0,3) + ') ' + d.slice(3,6) + '-' + d.slice(6) : String(p || ''); }
  function callLive() { var b = document.getElementById('callBox'); return !!(b && !b.hidden); }
  elite.callLive = callLive; elite.fmtNum = fmtNum;
  /* Dec 21, 2026 — mobile single-line: no autofocus on touch
     (coarse) pointers, so opening the dialer does not pop the phone
     keyboard over SAY THIS / Call / keypad. Fine pointers keep
     desktop autofocus; tapping the number field still focuses it.
     Any matchMedia failure defaults to autofocus (old behavior). */
  function autofocusOk() {
    try { return !(window.matchMedia && window.matchMedia('(pointer: coarse)').matches); }
    catch (e) { return true; }
  }
  elite.autofocusOk = autofocusOk;

  function recommend(notes) {
    var t = String(notes || '').toLowerCase();
    if (!t.trim()) return null;
    if (/\b(do not call|dnc|stop calling|remove me)\b/.test(t)) return 'DNC';
    if (/\b(wrong number|not (the )?owner)\b/.test(t)) return 'Wrong Number';
    if (/\b(call (me )?back|callback|later|busy)\b/.test(t)) return 'Callback';
    if (/\b(interested|motivated|need to sell|want to sell|make (me )?an offer|how much)\b/.test(t)) return 'Interested';
    if (/\b(not interested|not selling)\b/.test(t)) return 'Not Interested';
    if (/\b(voicemail|left a message)\b/.test(t)) return 'Voicemail';
    if (/\b(no answer|didn'?t answer)\b/.test(t)) return 'No Answer';
    return null;
  }
  elite.recommend = recommend;

  function gate() {
    var parts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', hour12: false, weekday: 'short' }).formatToParts(new Date());
    var hour = 0, day = '';
    parts.forEach(function (p) { if (p.type === 'hour') hour = Number(p.value) % 24; if (p.type === 'weekday') day = p.value; });
    if (day === 'Sun') return { ok: false, reason: 'Sunday — no cold dialing' };
    if (hour < 8 || hour >= 21) return { ok: false, reason: 'Outside 8 AM–9 PM calling hours (ET)' };
    return { ok: true, reason: 'Inside calling hours · DNC/opt-out never redialed' };
  }
  elite.gate = gate;

  function threadItems() { return Array.prototype.slice.call(document.querySelectorAll('.thread-item')); }
  function stepLead(dir) {
    var items = threadItems(); if (!items.length) return false;
    var idx = items.findIndex(function (e) { return e.classList.contains('active') || e.classList.contains('selected'); });
    var next = items[Math.min(items.length - 1, Math.max(0, (idx < 0 ? 0 : idx + dir)))];
    if (next && next !== items[idx]) { next.click(); return true; }
    return false;
  }
  elite.stepLead = stepLead;

  function render() {
    var host = document.getElementById('eliteSingle');
    if (!host) return;
    var g = gate();
    var seller = '';
    var titleEl = document.getElementById('threadTitle');
    if (titleEl && titleEl.childNodes) {
      for (var i = titleEl.childNodes.length - 1; i >= 0; i--) {
        var nd = titleEl.childNodes[i];
        if (nd && nd.nodeType === 3 && nd.textContent.trim()) { seller = nd.textContent.trim(); break; }
      }
    }
    if (!seller) seller = txt('#threadTitle') || txt('.thread-head h2') || txt('#callBoxTitle');
    var number = (document.getElementById('dialNumber') || {}).value || '';
    var threadPhone = txt('#threadSub').match(/\(?\d{3}\)?[ .-]\d{3}[ .-]\d{4}/);
    var manual = digits(number).length === 10 && threadPhone && digits(number) !== digits(threadPhone[0]);
    if (manual) seller = 'Manual number — not in system';
    var status = callLive() ? (txt('#callBoxTitle') || 'On call') : 'Ready — no call yet';
    var dur = callLive() ? txt('#callBoxDur') : '';
    var notes = '';
    var composer = document.querySelector('#composer textarea, textarea#msgBody, #msgInput');
    if (composer && composer.dataset && composer.dataset.eliteNotes) notes = composer.value;
    var rec = recommend(notes);
    function fact(k, v) { return '<div class="es-fact"><span>' + esc(k) + '</span><strong>' + esc(v || 'Not on record') + '</strong></div>'; }
    var sayLine = '', sayTag = '';
    var spm = document.getElementById('scriptPanelMount');
    if (spm && spm.querySelector) {
      var sl = spm.querySelector('.ccsp-line'), sb = spm.querySelector('.ccsp-say label');
      if (sl) sayLine = sl.textContent.trim();
      if (sb) sayTag = sb.textContent.trim();
    }
    if (!sayLine) { sayLine = 'Call a seller — your opening line appears here before they answer, then motivation, condition, timeline and price follow the live coach.'; sayTag = 'Ready'; }
    if (host.classList && host.classList.toggle) host.classList.toggle('es-collapsed', !elite.expanded);
    var pod = document.getElementById('dialerPod');
    var keepScroll = pod ? pod.scrollTop : 0;
    /* Dec 21, 2026: the 4s re-render replaced innerHTML and reset
       .es-scroll to the top — anything Troy scrolled to in the
       details jumped away under his cursor. Preserve it. */
    var oldScroll = host.querySelector ? host.querySelector('.es-scroll') : null;
    var keepEsScroll = oldScroll ? oldScroll.scrollTop : 0;
    host.innerHTML =
      '<div class="es-head"><strong>⚡ Elite Single-Line</strong><span class="es-status">' + esc(status) + (dur ? ' · ' + esc(dur) : '') + '</span>' +
      '<button type="button" class="es-toggle" data-es="toggle" aria-expanded="' + (elite.expanded ? 'true' : 'false') + '">' + (elite.expanded ? 'Hide details ▴' : 'Seller details ▾') + '</button></div>' +
      '<section class="es-saythis"><h4>🗣 SAY THIS — what to say next</h4>' +
      '<span class="es-say-tag">' + esc(sayTag || 'Live coach') + '</span>' +
      '<p class="es-say-line">“' + esc(sayLine) + '”</p>' +
      '<p class="es-note">Opening → Motivation → Condition → Timeline → Price → Next step. Objections: “think about it” → process, paperwork, or price? · “too low” → as-is and close fast, that\'s where we have to be. Seller facts beside the keypad below.</p></section>' +
      '<div class="es-seller-strip"><strong>' + esc(seller || 'Seller') + '</strong><span>' + esc(fmtNum(number) || 'Number not on record') + '</span><span>' + esc(manual ? 'Manual number' : (txt('#threadAddress') || txt('.t-address') || 'Property not on record')) + '</span></div>' +
      '<div class="es-scroll"><div class="es-gate ' + (g.ok ? 'ok' : 'blocked') + '">' + (g.ok ? '✓ ' : '⛔ ') + esc(g.reason) + '</div>' +
      '<div class="es-avatar"><span class="orb" aria-hidden="true">⚡</span><span><strong>Allister · Single-Line</strong><small>Live Telnyx · seller beside the keypad</small></span></div>' +
      '<div class="es-kpis">' +
      '<div class="es-kpi"><strong>' + esc(elite.calls) + '</strong><span>Calls started · real</span></div>' +
      '<div class="es-kpi k2"><strong>' + esc(elite.connects) + '</strong><span>Connected · real</span></div>' +
      '<div class="es-kpi k3"><strong>' + esc(Object.keys(elite.dispositions).reduce(function (a, k) { return a + elite.dispositions[k]; }, 0)) + '</strong><span>Dispositions · real</span></div></div>' +
      '<div class="es-grid"><section><h4>Seller</h4>' +
      fact('Name', seller) + fact('Number', fmtNum(number)) + fact('Property', manual ? '' : (txt('#threadAddress') || txt('.t-address'))) +
      fact('Value / equity', '') + fact('Mortgage / foreclosure', '') + fact('Tags', txt('.thread-tags')) +
      '<p class="es-note">Real thread data only — missing says so. Full property intel: Run Comps in thread.</p></section>' +
      '<section><h4>AI assistant</h4><p class="es-note">Live script coach in thread stays the in-call brain. Transcription/summary after call via recordings where configured — never faked live.</p>' +
      (rec ? '<div class="es-rec">AI recommends <strong>' + esc(rec) + '</strong> from your notes — you file it below.</div>'
           : '<p class="es-note">Disposition recommendation appears from call notes — no notes, no guess.</p>') +
      '<div class="es-btns">' +
      '<button type="button" data-es="prev">⏮ Prev lead</button><button type="button" data-es="next">Next lead ⏭</button></div>' +
      '<p class="es-note">CALL / MUTE / HOLD / HANG UP: the one control bar under the number — always visible, never in these details. Speaker is in the audio row (Dec 21, 2026).</p></section>' +
      '<section><h4>Session analytics (real)</h4>' +
      fact('Calls started', String(elite.calls)) + fact('Connected', String(elite.connects)) +
      fact('Dispositions filed', String(Object.keys(elite.dispositions).reduce(function (a, k) { return a + elite.dispositions[k]; }, 0))) +
      '<p class="es-note">Counts only real call events on this page this session. No simulated analytics.</p></section></div></div>';
    if (pod && keepScroll) pod.scrollTop = keepScroll;
    if (keepEsScroll && host.querySelector) { var ns = host.querySelector('.es-scroll'); if (ns) ns.scrollTop = keepEsScroll; }
  }
  elite.render = render;

  document.addEventListener('click', function (ev) {
    if (ev.target.closest && ev.target.closest('.thread-item')) setTimeout(render, 50);
    var b = ev.target.closest && ev.target.closest('[data-es]');
    if (b) {
      var act = b.getAttribute('data-es');
      function clickId(id) { var e = document.getElementById(id); if (e) { e.click(); return true; } return false; }
      if (act === 'toggle') elite.expanded = !elite.expanded;
      else if (act === 'prev') stepLead(-1);
      else if (act === 'next') stepLead(1);
      else if (act === 'mute') { if (callLive()) { clickId('callBoxMuteBtn'); var mb = document.getElementById('callBoxMuteBtn'); elite.muted = !!(mb && /MUTED|Muted/.test(mb.textContent || '')); } }
      else if (act === 'hold') { if (callLive()) { clickId('callBoxHoldBtn'); var hb = document.getElementById('callBoxHoldBtn'); elite.held = !!(hb && /RESUME|Resume/.test(hb.textContent || '')); } }
      else if (act === 'speaker') { if (callLive()) { clickId('callBoxSpeakerBtn'); var sb2 = document.getElementById('callBoxSpeakerBtn'); elite.speaker = !!(sb2 && /Speaker on/.test(sb2.textContent || '')); } }
      render(); return;
    }
    // Real-event analytics: count existing call/disposition controls.
    var t = ev.target.closest && ev.target.closest('button');
    if (!t) return;
    if (t.id === 'dialCallBtn' || t.id === 'callBtn') elite.calls++;
    if (t.closest && t.closest('#dispRow')) {
      var d = t.textContent.trim(); elite.dispositions[d] = (elite.dispositions[d] || 0) + 1;
    }
  });

  function mount() {
    var pod = document.getElementById('dialerPod');
    if (!pod || document.getElementById('eliteSingle')) return;
    var div = document.createElement('div');
    div.id = 'eliteSingle'; div.className = 'elite-single';
    var dropHead = pod.querySelector ? pod.querySelector('.dialer-drop-head') : null;
    if (dropHead && dropHead.nextSibling) pod.insertBefore(div, dropHead.nextSibling);
    else if (dropHead) pod.appendChild(div);
    else if (pod.insertBefore) pod.insertBefore(div, pod.firstChild); else pod.appendChild(div);
    render();
    var titleEl2 = document.getElementById('threadTitle');
    if (titleEl2 && typeof MutationObserver !== 'undefined') {
      new MutationObserver(function () { render(); }).observe(titleEl2, { childList: true, characterData: true, subtree: true });
    }
    function pinTop() { var pd = document.getElementById('dialerPod'); if (pd) pd.scrollTop = 0; render(); if (pd) pd.scrollTop = 0; }
    elite.pinTop = pinTop;
    document.addEventListener('click', function (ev) {
      var t = ev.target;
      if (t && t.id === 'dialerDropBtn') setTimeout(function () { var pd = document.getElementById('dialerPod'); if (pd && !pd.classList.contains('hidden')) pinTop(); }, 0);
      if (t && (t.id === 'dialCallBtn' || t.id === 'callBtn')) setTimeout(pinTop, 250);
    });
    // During a live call the Keypad toggle collapses/expands only the
    // DTMF grid — never the wrap holding call box + End/Mute/Hold.
    document.addEventListener('click', function (ev) {
      var t = ev.target;
      if (!t || t.id !== 'dialKeypadToggle' || !callLive()) return;
      ev.stopPropagation(); ev.preventDefault();
      var pd = document.getElementById('dialerPod'); if (!pd) return;
      var open = pd.classList.toggle('es-keypad-open');
      t.setAttribute('aria-expanded', open ? 'true' : 'false');
      t.textContent = open ? '⌨️ Hide keypad' : '⌨️ Keypad';
    }, true);
    var tick = 0;
    setInterval(function () {
      tick++;
      var box = document.getElementById('callBox');
      var live = !!(box && !box.hidden);
      var pd = document.getElementById('dialerPod');
      if (pd) pd.classList.toggle('es-call-live', live);
      if (typeof window.__syncCallControlBar === 'function') window.__syncCallControlBar('');
      if (live && !elite._wasConnected) { elite._wasConnected = true; elite.connects++; pinTop(); return; }
      if (!live && elite._wasConnected) { elite._wasConnected = false; elite.muted = false; elite.held = false; if (pd) pd.classList.remove('es-keypad-open'); }
      if (tick % 4 !== 0) return;
      var ae = document.activeElement;
      if (ae && (ae.id === 'dialNumber')) return;
      render();
    }, 1000);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount);
  else mount();
})();
