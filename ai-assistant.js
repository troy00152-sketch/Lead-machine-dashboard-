/* ============ AI ASSISTANT — dashboard chat panel (Troy's command-center AI) ============
 * Mounts into #aiChatMount on #page-aichat. Backed by POST /.netlify/functions/dashboard-ai.
 * No secrets here — the API key lives server-side in Netlify env vars.
 * Chat history persists in browser localStorage only (lm_aichat_v1).
 * Troy's approval gate (Oct 29, 2026): no deploy until he reviews.
 */
(function () {
  'use strict';
  var STORE_KEY = 'lm_aichat_v1';
  var ENDPOINT = '/.netlify/functions/dashboard-ai';
  var MAX_HISTORY = 40;

  /* The assistant's face + voice (Troy, Nov 19, 2026): the panel
   * wears an illustrated avatar, and the voice agent below lets
   * the owner TALK to it and hear it speak back. The voice agent
   * runs a draft-only prompt — it advises, it never sends,
   * changes records, spends, or calls anyone. */
  var VOICE_AGENT_ID = 'agent_3801m7vh0zxwfx3v8vzbs4wfh62k';
  function assistantFace(size) {
    /* Photo face (Troy's pick, Nov 19): Eric's photo headshot —
       the face that matches the assistant's voice (Eric). */
    return '<img src="/avatars/eric.webp" alt="" width="' + size + '" height="' + size + '" style="border-radius:50%;display:block;object-fit:cover">';
  }
  function loadVoiceWidget() {
    if (window.__ccConvaiLoaded) return;
    window.__ccConvaiLoaded = true;
    var s = document.createElement('script');
    s.src = 'https://unpkg.com/@elevenlabs/convai-widget-embed';
    s.async = true;
    s.type = 'text/javascript';
    document.head.appendChild(s);
  }

  // Talking-clip hook (Dec 3, 2026 — HeyGen Avatar 6 Turbo): when a
  // clip has been made on training.html, offer it here so the
  // assistant's face actually talks on screen. No clip yet = the box
  // stays empty, nothing breaks. A failed list call is silent.
  function loadIntroClip() {
    var box = document.getElementById('aiClipBox');
    if (!box || box.dataset.done) return;
    box.dataset.done = '1';
    fetch('/.netlify/functions/cc-heygen-avatar', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'list' }),
    }).then(function (r) { return r.json(); }).then(function (data) {
      var clips = (data && data.clips) || [];
      var done = null;
      for (var i = 0; i < clips.length; i++) {
        // Kind filter (Dec 3): the shared store also holds HeyGen
        // Video clips (kind 'video') — the intro hook only plays a
        // talking-head avatar clip (kind 'avatar'). Older clips
        // written before the kind field default to avatar.
        var kind = clips[i].kind || 'avatar';
        if (kind === 'avatar' && clips[i].status === 'completed' && clips[i].videoUrl) { done = clips[i]; break; }
      }
      if (!done) return;
      box.innerHTML = '<div style="display:flex;gap:10px;align-items:center;padding:10px 12px;border:1px solid var(--line,#e2e2e8);border-radius:10px">'
        + assistantFace(34)
        + '<div style="flex:1"><div style="font-weight:600">Watch Sam introduce himself</div>'
        + '<div class="ai-sub">A short talking-head clip — his face, his voice.</div></div>'
        + '<button class="btn small" id="aiClipPlay">▶ Watch</button></div>'
        + '<div id="aiClipPlayer" style="display:none;margin-top:8px"><video controls style="width:100%;border-radius:10px" src="' + esc(done.videoUrl) + '"></video></div>';
      document.getElementById('aiClipPlay').onclick = function () {
        var p = document.getElementById('aiClipPlayer');
        p.style.display = p.style.display === 'none' ? 'block' : 'none';
      };
    }).catch(function () { /* no clip yet */ });
  }

  var STARTERS = [
    'Run offer math: ARV $290K, repairs $40K',
    'What is MAO if ARV is $150K and repairs are $50K?',
    'Draft a seller follow-up text',
    'Draft a buyer blast message for a new deal',
  ];

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  // Minimal safe formatting: **bold**, line breaks, numbered/bulleted lines.
  function fmt(text) {
    var h = esc(text);
    h = h.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    h = h.replace(/(^|\n)((?:\d+\.\s|[-•]\s)[^\n]+(?:\n(?:\d+\.\s|[-•]\s)[^\n]+)*)/g, function (m, pre, list) {
      var items = list.trim().split('\n').map(function (ln) {
        return '<li>' + ln.replace(/^\d+\.\s|^[-•]\s/, '') + '</li>';
      }).join('');
      return pre + '<ul class="ai-list">' + items + '</ul>';
    });
    h = h.replace(/\n{2,}/g, '</p><p>').replace(/\n/g, '<br>');
    return '<p>' + h + '</p>';
  }

  function loadHist() {
    try {
      var raw = localStorage.getItem(STORE_KEY);
      var arr = raw ? JSON.parse(raw) : [];
      return Array.isArray(arr) ? arr.slice(-MAX_HISTORY) : [];
    } catch (e) { return []; }
  }
  function saveHist(h) {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(h.slice(-MAX_HISTORY))); } catch (e) {}
  }

  var hist = loadHist();
  var busy = false;

  function render() {
    var mount = document.getElementById('aiChatMount');
    if (!mount) return;
    var html = ''
      + '<div class="ai-shell">'
      + '<div class="ai-head"><div style="display:flex;gap:10px;align-items:center">' + assistantFace(40) + '<div><div class="ai-title">Command Center AI</div>'
      + '<div class="ai-sub">Deal questions · offer math · text drafts — pennies per chat</div></div></div>'
      + '<button class="btn small ghost" id="aiNewChat">+ New chat</button></div>'
      + '<div class="ai-voice" style="display:flex;gap:10px;align-items:center;padding:10px 12px;border:1px solid var(--line,#e2e2e8);border-radius:10px;margin:0 0 10px">'
      + assistantFace(34)
      + '<div style="flex:1"><div style="font-weight:600">Talk to your assistant</div>'
      + '<div class="ai-sub">Tap the call button and talk out loud — it answers back in a real voice.</div></div>'
      + '<elevenlabs-convai agent-id="' + VOICE_AGENT_ID + '"></elevenlabs-convai>'
      + '</div>'
      + '<div id="aiClipBox" style="margin:0 0 10px"></div>'
      + '<div class="ai-msgs" id="aiMsgs"></div>'
      + '<div class="ai-starters" id="aiStarters">' + STARTERS.map(function (s, i) {
          return '<button class="ai-chip" data-starter="' + i + '">' + esc(s) + '</button>';
        }).join('') + '</div>'
      + '<div class="ai-inputrow"><input class="field" id="aiInput" placeholder="Ask about a deal, run numbers, draft a text…" autocomplete="off" maxlength="4000">'
      + '<button class="btn primary" id="aiSend">Send</button></div>'
      + '<div class="ai-foot">Never invents ARVs · can\'t send, book, or cancel — it advises, you act.</div>'
      + '</div>';
    mount.innerHTML = html;
    loadVoiceWidget();
    loadIntroClip();

    document.getElementById('aiNewChat').onclick = function () {
      if (busy) return;
      hist = []; saveHist(hist); paintMsgs();
    };
    document.getElementById('aiSend').onclick = send;
    document.getElementById('aiInput').addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); }
    });
    // Address type-ahead (Troy, Nov 22, 2026): same dropdown as the
    // Quick Offer field — start typing an address and pick the full
    // one (zip included). Fills the input only; never auto-sends.
    // The widget's capture-phase key handling keeps Enter on an open
    // dropdown from triggering the send above.
    if (typeof window.attachAddressAutocomplete === 'function') {
      window.attachAddressAutocomplete(document.getElementById('aiInput'));
    }
    var chips = document.querySelectorAll('#aiStarters .ai-chip');
    chips.forEach(function (chip) {
      chip.onclick = function () {
        if (busy) return;
        document.getElementById('aiInput').value = STARTERS[+chip.dataset.starter];
        send();
      };
    });
    paintMsgs();
  }

  function paintMsgs() {
    var box = document.getElementById('aiMsgs');
    if (!box) return;
    if (!hist.length) {
      box.innerHTML = '<div class="ai-empty">👋 Ask me about a deal, give me an ARV and repairs to run the math, or have me draft a seller or buyer text.</div>';
      return;
    }
    box.innerHTML = hist.map(function (m) {
      if (m.role === 'user') return '<div class="ai-row user"><div class="ai-bubble user">' + esc(m.content) + '</div></div>';
      // L15 (Nov 28, 2026): every AI reply shows the model that actually
      // answered it ("· <model>", small, muted) — the model rides on the
      // stored message from the dashboard-ai response, never hardcoded.
      // Older stored replies predate the field and simply show no tag.
      var tag = m.model ? '<div class="ai-model" style="font-size:11px;color:var(--muted2,#7a9cc6);margin-top:4px">· ' + esc(m.model) + '</div>' : '';
      return '<div class="ai-row ai"><div class="ai-avatar">' + assistantFace(28) + '</div><div class="ai-bubble ai">' + fmt(m.content) + tag + '</div></div>';
    }).join('') + (busy ? '<div class="ai-row ai"><div class="ai-avatar">' + assistantFace(28) + '</div><div class="ai-bubble ai ai-typing"><span></span><span></span><span></span></div></div>' : '');
    box.scrollTop = box.scrollHeight;
  }

  async function send() {
    if (busy) return;
    var input = document.getElementById('aiInput');
    var text = (input.value || '').trim();
    if (!text) return;
    input.value = '';
    hist.push({ role: 'user', content: text });
    busy = true; paintMsgs();
    try {
      var resp = await fetch(ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ messages: hist.slice(-MAX_HISTORY) }),
      });
      var data = null;
      try { data = await resp.json(); } catch (e) {}
      if (!resp.ok || !data || !data.reply) {
        var msg = (data && (data.setup || data.error)) || ('Request failed (' + resp.status + ')');
        hist.push({ role: 'assistant', content: '⚠️ ' + msg });
      } else {
        hist.push({ role: 'assistant', content: data.reply, model: data.model || null });
      }
    } catch (e) {
      hist.push({ role: 'assistant', content: '⚠️ Could not reach the AI service. Check your connection and try again.' });
    }
    busy = false; saveHist(hist); paintMsgs();
  }

  // Expose a hook so other pages can deep-link a question into the chat.
  window.aiAsk = function (q) {
    showPage('aichat');
    setTimeout(function () {
      var input = document.getElementById('aiInput');
      if (input && q) { input.value = q; input.focus(); }
    }, 60);
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', render);
  } else {
    render();
  }
  // Re-render when the page is shown (tab pages are static, but the other
  // agent's edits may re-touch the DOM — this keeps the panel alive).
  document.addEventListener('click', function (e) {
    var nav = e.target && e.target.closest ? e.target.closest('[data-nav="aichat"]') : null;
    if (nav) setTimeout(render, 80);
  });
})();
