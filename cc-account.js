/* cc-account.js — shared Command Center account avatar (Dec 10, 2026).
   Inclusion is ONE line on any page:
     <script src="/cc-account.js" defer></script>
   Optional: put <span data-cc-account></span> where the avatar should
   sit inline in a header. Without a placeholder it mounts at the
   top-right of the page header (.cc-header / .topbar / <header>), or
   fixed top-right when no header exists. Phone-safe (40px button,
   menu clamped to the viewport).

   Dec 10, 2026 late (Troy, phone): the TT circle sat ON the alerts
   panel, "Push on" was partly covered, and the TT menu opened at
   the left instead of under TT. Causes: (1) this root carried
   z-index:600 while every page's alerts panel is 500
   (#ccNotifPanel, per-page code — there is NO bell logic in this
   file) or 80 (conversations #notifPanel), so the avatar always
   painted over an open panel; (2) the menu was absolutely
   positioned inside whatever header held the slot — on a phone
   the slot wraps to wherever the flex row puts it, and sticky
   headers with backdrop-filter (KPI / Command Center) trap even
   fixed descendants. Fix: the button drops to z-index:60 (under
   every alerts panel and modal), and the menu lives on <body>,
   fixed, anchored to the button's real rect on every open /
   scroll / resize — right edge under TT, clamped on screen.

   Backend contract (cc-account-api, built in parallel to SPEC.md):
     GET  /.netlify/functions/cc-account-api?action=me
          -> { ok, user:{ id, name, role, avatarUrl|avatar } }
             (flat { ok, id, name, role, avatarUrl } also accepted)
     POST { action:'set-avatar', avatar:<jpeg data URL>, dataUrl:<same> }
     POST { action:'remove-avatar' }
   Avatar is cropped client-side to 256x256 JPEG and kept well under
   the 512KB server cap. If the API is unreachable the avatar still
   renders (initials) and Log out still works — the menu never breaks
   the page it rides on.

   Logout: gate.ts owns the session cookies (lm_auth / lm_irish /
   lm_user, HttpOnly — client code cannot clear them). /__logout is
   the gate route that clears them (login is POST /__login; there was
   no logout route before this deploy). Client side we first drop
   cached Command Center data (strip/stats/pipeline/notification
   caches + session keys + service-worker caches) so the next person
   on this browser never sees the last person's numbers. Troy's own
   saved work (acc_leads / acc_searches / acc_traces / theme) is NOT
   a session cache and is never wiped by logging out. */
(function () {
  'use strict';
  if (window.__ccAccountMounted) return;
  window.__ccAccountMounted = true;

  var API = '/.netlify/functions/cc-account-api';
  var state = { user: null, loaded: false, error: null };

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function initials(name) {
    var parts = String(name || '').trim().split(/\s+/).filter(Boolean);
    if (!parts.length) return '?';
    var a = parts[0].charAt(0), b = parts.length > 1 ? parts[parts.length - 1].charAt(0) : '';
    return (a + b).toUpperCase();
  }
  function avatarSrc(u) {
    if (!u) return '';
    var v = u.avatarUrl || u.avatar || u.photoUrl || u.photo || u.image || '';
    if (!v || typeof v !== 'string') return '';
    if (/^(data:image\/|https?:\/\/|\/)/.test(v)) return v;
    /* Bare base64 from the store — assume the JPEG we uploaded. */
    if (/^[A-Za-z0-9+/=]{100,}$/.test(v)) return 'data:image/jpeg;base64,' + v;
    return '';
  }
  function roleLabel(u) {
    var r = String((u && (u.role || u.tier)) || '').toLowerCase();
    if (r === 'irish' || r === 'calling' || r === 'dialer') return 'Calling';
    if (r === 'full' || r === 'owner' || r === 'admin') return 'Owner';
    return r ? r.charAt(0).toUpperCase() + r.slice(1) : '';
  }

  var css = [
    '.cc-acct{position:relative;display:inline-flex;flex:none;z-index:60;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif}',
    '.cc-acct-btn{width:40px;height:40px;border-radius:50%;border:2px solid rgba(0,212,255,.65);background:linear-gradient(135deg,#12325c,#0a1830);color:#e8f4ff;font-weight:800;font-size:14px;cursor:pointer;padding:0;overflow:hidden;display:flex;align-items:center;justify-content:center;box-shadow:0 0 14px rgba(0,212,255,.35)}',
    '.cc-acct-btn img{width:100%;height:100%;object-fit:cover;display:block}',
    '.cc-acct-btn:focus-visible{outline:2px solid #00d4ff;outline-offset:2px}',
    '.cc-acct-menu{position:fixed;z-index:750;box-sizing:border-box;width:min(260px,calc(100vw - 24px));max-height:calc(100dvh - 16px);overflow-y:auto;background:#0b1626;border:1px solid rgba(0,212,255,.35);border-radius:14px;box-shadow:0 16px 44px rgba(0,0,0,.65);padding:14px;color:#e8f4ff;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif}',
    '.cc-acct-menu[hidden]{display:none}',
    '.cc-acct-name{font-weight:800;font-size:15px;word-break:break-word}',
    '.cc-acct-role{color:#7a9cc6;font-size:12px;margin:2px 0 12px}',
    '.cc-acct-item{display:block;width:100%;text-align:left;background:rgba(0,212,255,.08);border:1px solid rgba(0,212,255,.22);color:#e8f4ff;border-radius:9px;padding:10px 12px;font-size:13px;font-weight:600;cursor:pointer;margin-top:8px}',
    '.cc-acct-item:hover{border-color:rgba(0,212,255,.6)}',
    '.cc-acct-item.danger{color:#ff8fa3}',
    '.cc-acct-msg{font-size:12px;color:#7a9cc6;margin-top:10px;min-height:0}',
    '.cc-acct-msg.err{color:#ff8fa3}',
    '.cc-acct-modal{position:fixed;inset:0;z-index:900;background:rgba(2,6,16,.85);display:flex;align-items:center;justify-content:center;padding:16px}',
    '.cc-acct-box{background:#0b1626;border:1px solid rgba(0,212,255,.35);border-radius:16px;padding:20px;width:min(360px,100%);color:#e8f4ff;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;text-align:center}',
    '.cc-acct-box h3{margin:0 0 4px;font-size:16px}',
    '.cc-acct-box p{color:#7a9cc6;font-size:12px;margin:0 0 14px}',
    '.cc-acct-crop{width:256px;height:256px;max-width:100%;border-radius:50%;touch-action:none;cursor:grab;background:#050a14;border:2px solid rgba(0,212,255,.5)}',
    '.cc-acct-box input[type=range]{width:100%;margin:14px 0 4px}',
    '.cc-acct-row{display:flex;gap:8px;margin-top:14px}',
    '.cc-acct-row button{flex:1}',
    /* Dec 10, 2026 live miss (Contracts + Calendar, phone): the bell
       and the account slot were SEPARATE items in a wrapping flex
       header, so TT wrapped alone to the left below the row while
       the bell stayed up top. They now ride in one non-wrapping
       cluster (see mount), pushed to the right edge on a phone —
       TT is always beside the bell, top-right, like KPI. */
    '.cc-acct-cluster{display:inline-flex;align-items:center;gap:10px;flex:none}',
    '@media(max-width:768px){.cc-acct-cluster{margin-left:auto}}'
  ].join('\n');

  var root, btn, menu, fileInput;

  function renderButton() {
    var u = state.user, src = avatarSrc(u);
    btn.innerHTML = src
      ? '<img alt="" src="' + esc(src) + '">'
      : esc(initials(u && u.name));
    btn.title = u && u.name ? u.name + ' — account' : 'Account';
    btn.setAttribute('aria-label', btn.title);
  }
  function renderMenu(msg, isErr) {
    var u = state.user;
    var name = (u && u.name) || (state.loaded ? 'Signed in' : 'Loading account…');
    var role = roleLabel(u);
    menu.innerHTML =
      '<div class="cc-acct-name">' + esc(name) + '</div>' +
      '<div class="cc-acct-role">' + esc(role || 'Command Center') + '</div>' +
      '<button type="button" class="cc-acct-item" data-act="upload">' +
        (avatarSrc(u) ? '🖼️ Change photo' : '🖼️ Upload photo') + '</button>' +
      (avatarSrc(u) ? '<button type="button" class="cc-acct-item" data-act="remove">✕ Remove photo</button>' : '') +
      '<button type="button" class="cc-acct-item danger" data-act="logout">🚪 Log out</button>' +
      '<div class="cc-acct-msg' + (isErr ? ' err' : '') + '" role="status">' + esc(msg || '') + '</div>';
  }
  function setMsg(msg, isErr) {
    var el = menu.querySelector('.cc-acct-msg');
    if (el) { el.textContent = msg || ''; el.classList.toggle('err', !!isErr); }
  }
  /* Where the menu goes, from the button's real rect: right edge
     lined up under TT, 8px below it, clamped 12px inside the
     viewport; flips above only when it cannot fit below and can
     fit above. Pure — unit-tested without a DOM. */
  function menuPos(rect, vw, vh, w, h) {
    w = Math.min(w || 260, Math.max(160, vw - 24));
    var left = Math.round(Math.min(Math.max(rect.right - w, 12), Math.max(12, vw - w - 12)));
    var top = Math.round(rect.bottom + 8);
    if (h && top + h > vh - 8 && rect.top - h - 8 >= 8) top = Math.round(rect.top - h - 8);
    top = Math.max(8, Math.min(top, Math.max(8, vh - 48)));
    return { left: left, top: top, width: w };
  }
  function positionMenu() {
    if (!menu || menu.hidden || !btn) return;
    var rect = btn.getBoundingClientRect();
    /* Button scrolled off screen: a menu floating over unrelated
       cards is worse than no menu. */
    if (rect.bottom < 0 || rect.top > window.innerHeight) { closeMenu(); return; }
    var pos = menuPos(rect, window.innerWidth, window.innerHeight, 260, menu.offsetHeight || 0);
    menu.style.width = pos.width + 'px';
    menu.style.left = pos.left + 'px';
    menu.style.top = pos.top + 'px';
    menu.style.right = 'auto';
  }
  function openMenu() {
    menu.hidden = false;
    btn.setAttribute('aria-expanded', 'true');
    positionMenu();
  }
  function closeMenu() { menu.hidden = true; btn.setAttribute('aria-expanded', 'false'); }

  async function api(method, action, body) {
    var opts = { method: method, credentials: 'include', headers: {} };
    var url = API;
    if (method === 'GET') url += '?action=' + encodeURIComponent(action);
    else { opts.headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(Object.assign({ action: action }, body || {})); }
    var res = await fetch(url, opts);
    var d = await res.json().catch(function () { return null; });
    if (!res.ok || !d || d.ok === false) {
      var e = new Error((d && (d.error || d.detail)) || ('HTTP ' + res.status));
      e.status = res.status;
      throw e;
    }
    return d;
  }
  function adopt(d) {
    var u = (d && (d.user || d.profile || d.account)) || d || {};
    state.user = {
      id: u.id || u.userId || u.user || '',
      name: u.name || u.displayName || '',
      role: u.role || u.tier || '',
      avatarUrl: u.avatarUrl || u.avatar || u.photoUrl || u.photo || ''
    };
    state.loaded = true;
    renderButton(); renderMenu();
  }
  async function loadMe() {
    try { adopt(await api('GET', 'me')); }
    catch (e) {
      state.loaded = true; state.error = e;
      renderButton();
      renderMenu('Account details could not load — log out still works.', true);
    }
  }

  /* ---- Crop: drag to position, slider to zoom, 256x256 JPEG out ---- */
  function openCropper(file) {
    var url = URL.createObjectURL(file);
    var img = new Image();
    img.onload = function () {
      URL.revokeObjectURL(url);
      var SIZE = 256;
      var base = Math.max(SIZE / img.naturalWidth, SIZE / img.naturalHeight);
      var zoom = 1, cx = img.naturalWidth / 2, cy = img.naturalHeight / 2;
      var modal = document.createElement('div');
      modal.className = 'cc-acct-modal';
      modal.innerHTML = '<div class="cc-acct-box" role="dialog" aria-label="Crop your photo">' +
        '<h3>Your photo</h3><p>Drag to position it, slide to zoom.</p>' +
        '<canvas class="cc-acct-crop" width="256" height="256"></canvas>' +
        '<input type="range" min="1" max="3" step="0.01" value="1" aria-label="Zoom">' +
        '<div class="cc-acct-row">' +
        '<button type="button" class="cc-acct-item" data-x="cancel">Cancel</button>' +
        '<button type="button" class="cc-acct-item" data-x="save">✓ Use this photo</button>' +
        '</div><div class="cc-acct-msg" role="status"></div></div>';
      document.body.appendChild(modal);
      var canvas = modal.querySelector('canvas'), ctx = canvas.getContext('2d');
      var range = modal.querySelector('input[type=range]');
      var msg = modal.querySelector('.cc-acct-msg');
      function draw() {
        var scale = base * zoom, side = SIZE / scale;
        cx = Math.min(Math.max(cx, side / 2), img.naturalWidth - side / 2);
        cy = Math.min(Math.max(cy, side / 2), img.naturalHeight - side / 2);
        ctx.clearRect(0, 0, SIZE, SIZE);
        ctx.drawImage(img, cx - side / 2, cy - side / 2, side, side, 0, 0, SIZE, SIZE);
      }
      draw();
      range.addEventListener('input', function () { zoom = Number(range.value) || 1; draw(); });
      var drag = null;
      canvas.addEventListener('pointerdown', function (e) {
        drag = { x: e.clientX, y: e.clientY };
        canvas.setPointerCapture(e.pointerId);
      });
      canvas.addEventListener('pointermove', function (e) {
        if (!drag) return;
        var rect = canvas.getBoundingClientRect();
        var perPx = (SIZE / (base * zoom)) / rect.width; /* source px per screen px */
        cx -= (e.clientX - drag.x) * perPx;
        cy -= (e.clientY - drag.y) * perPx;
        drag = { x: e.clientX, y: e.clientY };
        draw();
      });
      ['pointerup', 'pointercancel'].forEach(function (t) {
        canvas.addEventListener(t, function () { drag = null; });
      });
      modal.addEventListener('click', async function (e) {
        if (e.target === modal) { modal.remove(); return; }
        var act = e.target && e.target.dataset && e.target.dataset.x;
        if (act === 'cancel') { modal.remove(); return; }
        if (act !== 'save') return;
        e.target.disabled = true;
        msg.textContent = 'Saving…';
        try {
          var q = 0.86, dataUrl = canvas.toDataURL('image/jpeg', q);
          /* 512KB server cap: base64 is ~4/3 of the bytes. A 256px
             JPEG is normally ~20KB, so this loop is a backstop. */
          while (dataUrl.length > 680000 && q > 0.4) { q -= 0.12; dataUrl = canvas.toDataURL('image/jpeg', q); }
          var d;
          try { d = await api('POST', 'set-avatar', { avatar: dataUrl, dataUrl: dataUrl }); }
          catch (err) {
            if (err.status !== 400 && err.status !== 404) throw err;
            d = await api('POST', 'upload-avatar', { avatar: dataUrl, dataUrl: dataUrl });
          }
          if (d && (d.user || d.profile || d.avatarUrl || d.avatar)) adopt(d);
          else { state.user = Object.assign({}, state.user, { avatarUrl: dataUrl }); renderButton(); renderMenu('Photo saved.'); }
          modal.remove();
          openMenu();
        } catch (err) {
          e.target.disabled = false;
          msg.textContent = 'Could not save the photo: ' + (err.message || err);
          msg.classList.add('err');
        }
      });
    };
    img.onerror = function () {
      URL.revokeObjectURL(url);
      setMsg('That file is not a photo this browser can read.', true);
    };
    img.src = url;
  }

  async function removeAvatar() {
    setMsg('Removing…');
    try {
      var d;
      try { d = await api('POST', 'remove-avatar', {}); }
      catch (err) {
        if (err.status !== 400 && err.status !== 404) throw err;
        d = await api('POST', 'set-avatar', { avatar: null, dataUrl: null });
      }
      if (d && (d.user || d.profile)) adopt(d);
      else { state.user = Object.assign({}, state.user, { avatarUrl: '' }); renderButton(); renderMenu('Photo removed.'); }
    } catch (e) { setMsg('Could not remove the photo: ' + (e.message || e), true); }
  }

  function clearClientCaches() {
    var cacheKey = /^(cc[_-].*(cache|strip|stats|overview|notif|pipeline|session|auth|token)|lm_(auth|irish|user|session)|pipeline_strip)/i;
    try {
      Object.keys(localStorage).forEach(function (k) { if (cacheKey.test(k)) localStorage.removeItem(k); });
      localStorage.removeItem('cc_pipeline_strip_last_good');
    } catch (e) { /* storage blocked — logout still proceeds */ }
    try {
      Object.keys(sessionStorage).forEach(function (k) {
        if (/^(cc[_-]|lm_|acc_)/i.test(k)) sessionStorage.removeItem(k);
      });
    } catch (e) { /* same */ }
    if (window.caches && caches.keys) {
      return caches.keys().then(function (ks) {
        return Promise.all(ks.map(function (k) { return caches.delete(k); }));
      }).catch(function () {});
    }
    return Promise.resolve();
  }
  async function logout() {
    setMsg('Logging out…');
    await clearClientCaches();
    /* The gate clears the HttpOnly cookies. POST first (logout is a
       state change); if the gate only answers GET there, fall through
       to navigating to it — either way we land on the sign-in page
       with no session, never back inside the app. */
    try {
      var res = await fetch('/__logout', { method: 'POST', credentials: 'include', redirect: 'manual' });
      if (res.ok || res.status === 303 || res.status === 302 || res.type === 'opaqueredirect') {
        location.replace('/');
        return;
      }
    } catch (e) { /* fall through to the GET navigation */ }
    location.replace('/__logout');
  }

  function mount() {
    var style = document.createElement('style');
    style.textContent = css;
    document.head.appendChild(style);
    root = document.createElement('span');
    root.className = 'cc-acct';
    root.innerHTML = '<button type="button" class="cc-acct-btn" aria-haspopup="menu" aria-expanded="false">…</button>' +
      '<input type="file" accept="image/*" hidden>';
    btn = root.querySelector('.cc-acct-btn');
    /* Menu on <body>, never inside a header: sticky + backdrop-filter
       headers trap fixed descendants, and a wrapped phone flex row
       put the old absolute menu at the left of the screen. */
    menu = document.createElement('div');
    menu.className = 'cc-acct-menu';
    menu.setAttribute('role', 'menu');
    menu.hidden = true;
    document.body.appendChild(menu);
    fileInput = root.querySelector('input[type=file]');

    var slot = document.querySelector('[data-cc-account]');
    var header = !slot && document.querySelector('.cc-header, .topbar, header');
    if (slot) {
      /* Cluster with the bell right before the slot, when there is
         one: one flex item can never be split by a wrapping header.
         Moving the nodes keeps every listener and id exactly as the
         page wired them — no bell logic lives in this file. */
      try {
        var bell = slot.previousElementSibling;
        if (bell && bell.classList && bell.classList.contains('cc-bell') && slot.parentNode) {
          var cluster = document.createElement('span');
          cluster.className = 'cc-acct-cluster';
          slot.parentNode.insertBefore(cluster, bell);
          cluster.appendChild(bell);
          cluster.appendChild(slot);
        }
      } catch (e) { /* clustering is cosmetic — the avatar still mounts */ }
      slot.appendChild(root);
    } else if (header) {
      if (getComputedStyle(header).position === 'static') header.style.position = 'relative';
      root.style.cssText = 'position:absolute;top:12px;right:14px';
      /* Keep header text/links from sliding under the avatar. */
      if (!header.style.paddingRight) header.style.paddingRight = '68px';
      header.appendChild(root);
    } else {
      root.style.cssText = 'position:fixed;top:12px;right:14px';
      document.body.appendChild(root);
    }

    btn.addEventListener('click', function (e) {
      e.stopPropagation();
      if (menu.hidden) openMenu(); else closeMenu();
    });
    if (window.addEventListener) { window.addEventListener('resize', positionMenu); window.addEventListener('scroll', positionMenu, { passive: true, capture: true }); }
    menu.addEventListener('click', function (e) {
      e.stopPropagation();
      var act = e.target && e.target.dataset && e.target.dataset.act;
      if (act === 'upload') fileInput.click();
      else if (act === 'remove') removeAvatar();
      else if (act === 'logout') logout();
    });
    fileInput.addEventListener('change', function () {
      var f = fileInput.files && fileInput.files[0];
      fileInput.value = '';
      if (!f) return;
      if (!/^image\//.test(f.type || '')) { setMsg('Pick a photo (image file).', true); return; }
      closeMenu();
      openCropper(f);
    });
    document.addEventListener('click', function (e) {
      if (!menu.hidden && !root.contains(e.target) && !menu.contains(e.target)) closeMenu();
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') closeMenu();
    });
    renderMenu();
    loadMe();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount);
  else mount();

  /* Test hooks (pure helpers only — no session data). */
  window.CCAccount = { initials: initials, avatarSrc: avatarSrc, roleLabel: roleLabel, menuPos: menuPos };
})();
