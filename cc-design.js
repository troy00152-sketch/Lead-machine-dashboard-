/* CC-DESIGN JS — skeletons, empty states, install + phone-alerts flow,
   mobile bottom nav (Dec 10, 2026). Additive only: every piece no-ops
   safely if its surface is absent. Never touches sends/comps/contracts. */
(function () {
  'use strict';
  function esc(s){return String(s==null?'':s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');}

  /* Designed empty state HTML — house silhouette, plain next step. */
  function emptyStateHtml(icon, title, sub) {
    return '<div class="cc-empty"><div class="cc-empty-ico">' + esc(icon || '🏠') + '</div>'
      + '<div class="cc-empty-title">' + esc(title || 'Nothing here yet') + '</div>'
      + (sub ? '<div class="cc-empty-sub">' + esc(sub) + '</div>' : '') + '</div>';
  }
  function skeletonHtml(n) {
    var out = '<div class="cc-skeleton-row" aria-label="Loading">';
    for (var i = 0; i < (n || 4); i++) out += '<div class="cc-skeleton"></div>';
    return out + '</div>';
  }
  /* Any element with data-cc-skeleton gets shimmer cards until the page
     replaces its content (pages that fill it remove the attribute). */
  function paintSkeletons() {
    document.querySelectorAll('[data-cc-skeleton]').forEach(function (el) {
      if (!el.innerHTML.trim()) el.innerHTML = skeletonHtml(Number(el.getAttribute('data-cc-skeleton')) || 4);
    });
  }

  /* Mobile bottom nav — thumb-first, app pages only (never dialer:
     Irish sees dialer only; never seller-facing sign/room). */
  function bottomNav() {
    var path = location.pathname;
    if (/dialer|sign\.html|room\.html|privacy|terms/.test(path)) return;
    if (document.getElementById('ccBottomNav')) return;
    var items = [
      ['/index.html', '🏠', 'Home'], ['/conversations.html', '📱', 'Texts'],
      ['/contacts.html', '👥', 'Contacts'], ['/contracts.html', '📄', 'Contracts'],
      ['/calendar.html', '📅', 'Calendar']
    ];
    var nav = document.createElement('nav'); nav.id = 'ccBottomNav';
    nav.innerHTML = items.map(function (it) {
      var on = (path === it[0] || (it[0] === '/index.html' && (path === '/' || path === ''))) ? ' class="on"' : '';
      return '<a href="' + it[0] + '"' + on + '><span class="ico">' + it[1] + '</span>' + it[2] + '</a>';
    }).join('');
    document.body.appendChild(nav);
    /* SOP/CEO pills (final-elite r2, Dec 20, 2026): the floating
       #sb3Fab pills covered list rows/composer on phone. On pages
       that carry them (index / conversations / command-center),
       they move behind a reserved-space SOP/CEO item in this nav:
       body.cc-sb3-nav hides the pills on phone (cc-design.css),
       the toggle opens them as a sheet above the nav, and picking
       SOP/CEO, re-tapping, or Escape closes the sheet. Pages
       without the pills get no toggle and no body class; if this
       script never runs, the pills keep their old floating spot. */
    var fab = document.getElementById('sb3Fab');
    if (fab && !document.getElementById('ccSb3Toggle')) {
      var toggle = document.createElement('button');
      toggle.id = 'ccSb3Toggle'; toggle.type = 'button';
      toggle.setAttribute('aria-expanded', 'false');
      toggle.setAttribute('aria-controls', 'sb3Fab');
      toggle.setAttribute('aria-label', 'SOP Copilot and CEO Audit');
      toggle.innerHTML = '<span class="ico" aria-hidden="true">📚</span>SOP/CEO';
      var setOpen = function (open) {
        document.body.classList.toggle('sb3-fab-open', !!open);
        toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
      };
      toggle.onclick = function () {
        setOpen(!document.body.classList.contains('sb3-fab-open'));
      };
      fab.addEventListener('click', function () { setOpen(false); });
      document.addEventListener('keydown', function (e) {
        if (e && e.key === 'Escape') setOpen(false);
      });
      nav.appendChild(toggle);
      document.body.classList.add('cc-sb3-nav');
    }
  }

  /* Install + alerts banner. Paula's gap (Dec 8): alerts didn't pop on
     her Android. Fix = make the two taps impossible to miss:
     1) Install the app (beforeinstallprompt when Chrome offers it),
     2) Turn on Phone alerts (drives the existing #pushBtn flow in
        Conversations; elsewhere routes to Conversations).
     Shows only on phone widths / touch, dismissible for 7 days, and
     never when already installed AND alerts granted. */
  var deferredInstall = null;
  window.addEventListener('beforeinstallprompt', function (e) { e.preventDefault(); deferredInstall = e; maybeBanner(); });
  function installed() {
    return window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
  }
  function alertsGranted() { return ('Notification' in window) && Notification.permission === 'granted'; }
  function dismissed() {
    try { return Date.now() - Number(localStorage.getItem('ccInstallBarDismissed') || 0) < 7 * 864e5; }
    catch (e) { return false; }
  }
  function maybeBanner() {
    if (document.getElementById('ccInstallBar')) return;
    if (/dialer|sign\.html|room\.html|privacy|terms/.test(location.pathname)) return;
    var isPhone = window.innerWidth <= 820 || ('ontouchstart' in window);
    if (!isPhone || dismissed()) return;
    if (installed() && alertsGranted()) return;
    var bar = document.createElement('div'); bar.id = 'ccInstallBar';
    var needInstall = !installed(), needAlerts = !alertsGranted();
    bar.innerHTML = '<div style="flex:1"><b>' + (needAlerts ? '🔔 Turn on phone alerts' : '📲 Install the Command Center') + '</b>'
      + '<div class="cc-install-sub">'
      + (needAlerts ? 'Seller replies, opt-outs and appointments pop on this phone like a text. One tap, then Allow.'
                    : 'Put the Command Center on your home screen — opens like an app.')
      + '</div></div>'
      + '<button type="button" class="btn primary" id="ccInstallGo">' + (needAlerts ? 'Turn on' : 'Install') + '</button>'
      + '<button type="button" class="btn" id="ccInstallX" aria-label="Dismiss">✕</button>';
    document.body.appendChild(bar);
    document.getElementById('ccInstallX').onclick = function () {
      try { localStorage.setItem('ccInstallBarDismissed', String(Date.now())); } catch (e) {}
      bar.remove();
    };
    document.getElementById('ccInstallGo').onclick = function () {
      if (needAlerts) {
        var pushBtn = document.getElementById('pushBtn');
        if (pushBtn) { pushBtn.click(); bar.remove(); }
        else location.href = '/conversations.html?phoneAlerts=1';
      } else if (deferredInstall) {
        deferredInstall.prompt();
        deferredInstall.userChoice.then(function () { bar.remove(); });
      } else {
        bar.querySelector('.cc-install-sub').textContent =
          'Tap the ⋮ menu in Chrome, then “Install app” / “Add to Home screen”.';
      }
    };
  }
  /* Arriving from the banner on another page: surface the real
     Phone alerts button so the tap lands in one place. */
  function phoneAlertsDeepLink() {
    if (!/[?&]phoneAlerts=1/.test(location.search)) return;
    var btn = document.getElementById('pushBtn');
    if (btn) { btn.scrollIntoView({ block: 'center' }); btn.style.outline = '3px solid #00d4ff'; btn.focus(); }
  }


  /* Premium collapsible navigation (Dec 19, 2026). Desktop sidebar
     only; adds one toggle in the sidebar foot, labels become hover
     tooltips via data-tip, choice persists. No nav behavior changes:
     every item keeps its href / data-nav handler untouched. */
  function navCollapse() {
    var sidebar = document.querySelector('.sidebar');
    if (!sidebar || document.getElementById('ccNavCollapse')) return;
    sidebar.querySelectorAll('.nav-item').forEach(function (el) {
      var label = (el.textContent || '').replace(/\s+/g, ' ').trim()
        .replace(/^[^A-Za-z]+/, '').replace(/\s*\d+$/, '');
      if (label) el.setAttribute('data-tip', label);
    });
    var btn = document.createElement('button');
    btn.id = 'ccNavCollapse'; btn.type = 'button';
    btn.setAttribute('aria-label', 'Collapse or expand navigation');
    function paint() {
      var on = document.body.classList.contains('cc-nav-collapsed');
      btn.textContent = on ? '\u00bb' : '\u00ab';
      btn.title = on ? 'Expand navigation' : 'Collapse navigation';
    }
    try {
      if (localStorage.getItem('ccNavCollapsed') === '1' && window.innerWidth > 820) {
        document.body.classList.add('cc-nav-collapsed');
      }
    } catch (e) {}
    btn.onclick = function () {
      var on = document.body.classList.toggle('cc-nav-collapsed');
      try { localStorage.setItem('ccNavCollapsed', on ? '1' : '0'); } catch (e) {}
      paint();
    };
    var foot = sidebar.querySelector('.sidebar-foot') || sidebar;
    foot.appendChild(btn);
    paint();
  }

  function init() { paintSkeletons(); bottomNav(); maybeBanner(); phoneAlertsDeepLink(); navCollapse(); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();

  window.ccDesign = { emptyStateHtml: emptyStateHtml, skeletonHtml: skeletonHtml, bottomNav: bottomNav };
  if (typeof module !== 'undefined' && module.exports) module.exports = window.ccDesign;
})();
