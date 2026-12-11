// assets/alabama-contracts.js — "Alabama contracts" sheet (Dec 3, 2026).
// CC-native Alabama contract sheet: pick one of the three Alabama
// documents -> type the fill-ins -> Prepare (validates + merges +
// legal verify / 3-day check; sends nothing) -> closing attorney
// sign-off -> Send (emails the filled document to the seller, Troy
// CC'd, via Mailgun). No HighLevel anywhere in this sheet: no HL
// template, no HL contact id, no HL field id. The three documents
// are Troy's locked language (Dec 3, voice) — the sheet never edits
// them, it only fills the tokens and the [Insert ...] blanks.
//
// The sheet opens from the conversation panel's Send contract button
// on Alabama deals only (conversations.html routes AL state here;
// every other state keeps the existing HighLevel sheet).
(function () {
  'use strict';

  var AL_FN = '/.netlify/functions/cc-alabama-contracts';
  // Troy's bold contract style (Dec 10, 2026 11:56 PM ET): the shared
  // styler loads itself here so the prepared-document preview matches
  // every other contract without touching the host page.
  if (!window.CCContractStyle) {
    var cs = document.createElement('script');
    cs.src = '/assets/contract-style.js';
    document.head.appendChild(cs);
  }
  function contractPreviewHtml(text) {
    if (!window.CCContractStyle) return esc(text);
    var parts = CCContractStyle.splitTitle(text);
    var html = '';
    if (parts.title) html += '<div style="text-align:center;font-size:18px;font-weight:700;margin:6px 0 2px">' + esc(parts.title) + '</div>';
    if (parts.subtitle) html += '<div style="text-align:center;font-size:14px;font-weight:700;margin:2px 0 2px">' + esc(parts.subtitle) + '</div>';
    return html + '<div class="cc-contract-text">' + CCContractStyle.render(parts.rest) + '</div>';
  }
  var current = null; // { contact, templates, templateKey, envelope, fillins }

  function esc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function money(v) {
    var raw = String(v == null ? '' : v).replace(/[$,\s]/g, '');
    if (raw === '') return '';
    var n = Number(raw);
    if (!Number.isFinite(n)) return String(v || '—');
    return '$' + n.toLocaleString('en-US', { maximumFractionDigits: 0 });
  }
  function todayStr() { return new Date().toISOString().slice(0, 10); }
  function fmtDocDate(iso) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(iso || ''))) return String(iso || '');
    var d = new Date(iso + 'T12:00:00Z');
    if (Number.isNaN(d.getTime())) return String(iso);
    var M = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    return M[d.getUTCMonth()] + ' ' + d.getUTCDate() + ', ' + d.getUTCFullYear();
  }

  // Alabama detection — property state, not market (there is no
  // Alabama market in the Command Center yet; brand-new market).
  window.alabamaIsAlabama = function (state) {
    var s = String(state == null ? '' : state).trim().toUpperCase();
    return s === 'AL' || s === 'ALABAMA';
  };

  async function callAl(action, body) {
    var url = AL_FN + '?action=' + encodeURIComponent(action);
    var opts = { method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json' } };
    if (body) opts.body = JSON.stringify(body);
    var res = await fetch(url, opts);
    var data = null;
    try { data = await res.json(); } catch (e) { data = null; }
    if (!res.ok) {
      var err = new Error((data && data.error) || ('Request failed (HTTP ' + res.status + ').'));
      err.data = data;
      throw err;
    }
    return data;
  }

  function renderError(msg) {
    var b = document.getElementById('alabamaBody');
    if (b) b.innerHTML = '<p style="color:#d33;font-weight:600">Could not load the Alabama sheet: ' + esc(msg) + ' Nothing was changed.</p>';
  }

  function stateLabel(state) {
    var map = { prepared: 'Prepared — awaiting attorney sign-off', sent: 'Sent — emailed to the seller', 'fields-blocked': 'BLOCKED — fields missing' };
    return map[state] || state || '—';
  }

  // Pre-fill for one fill-in input, mirroring the server's
  // prefillFillins (alabama-contracts.js) — the server is the
  // authority at prepare; this only saves Troy retyping.
  function prefillFor(def, c) {
    var rec = (current && current.contactRecord) || {};
    function recVal(k) { var v = rec[k]; return (v === undefined || v === null) ? '' : String(v); }
    if (def.key === 'noticeDate') return todayStr();
    if (def.key === 'deliveryMethod') return 'Email';
    if (def.key === 'sellerName') return c.name || recVal('name');
    if (def.key === 'propertyAddress') return c.address1 || recVal('address1');
    if (def.key === 'county') return recVal('county');
    if (def.key === 'parcelId') return recVal('apn');
    if (def.key === 'closingDate') {
      var cd = recVal('closingDate');
      if (cd) return cd;
      var contractDate = recVal('contractDate') || todayStr();
      var d = new Date(contractDate + 'T12:00:00Z');
      if (!Number.isNaN(d.getTime())) { d.setUTCDate(d.getUTCDate() + 30); return d.toISOString().slice(0, 10); }
      return '';
    }
    if (def.key === 'abContractDate') return recVal('contractDate') || todayStr();
    if (def.key === 'sellerAddress') {
      var parts = [recVal('address1'), [recVal('city'), recVal('state'), recVal('postalCode')].filter(Boolean).join(' ')].filter(Boolean);
      return parts.join(', ');
    }
    if (def.key === 'sellerContact') return [recVal('email'), recVal('phone')].filter(Boolean).join(' / ');
    if (def.recordField) return recVal(def.recordField);
    return '';
  }

  function fillinInput(def, value) {
    var id = 'alFill_' + def.key;
    var v = esc(value || '');
    if (def.kind === 'select') {
      var opts = (def.options || []).map(function (o) {
        return '<option value="' + esc(o) + '"' + (o === value ? ' selected' : '') + '>' + esc(o) + '</option>';
      }).join('');
      return '<select id="' + id + '" data-al-fill="' + esc(def.key) + '" style="width:100%;padding:8px;border:1px solid #ddd;border-radius:6px;font-size:14px">' + opts + '</select>';
    }
    var type = def.kind === 'date' ? 'date' : 'text';
    return '<input id="' + id + '" data-al-fill="' + esc(def.key) + '" type="' + type + '" value="' + v + '" style="width:100%;padding:8px;border:1px solid #ddd;border-radius:6px;font-size:14px" autocomplete="off" spellcheck="false">';
  }

  function renderSheet() {
    var b = document.getElementById('alabamaBody');
    if (!b || !current) return;
    var c = current.contact || {};
    var env = current.envelope;
    var tpl = null;
    (current.templates || []).forEach(function (t) { if (t.key === current.templateKey) tpl = t; });
    var html = '';
    html += '<p style="color:var(--muted);font-size:13px;margin-top:0">Alabama contracts — <b>Command Center native, $0</b>. The three documents are Troy\'s locked Alabama language; this sheet only fills the names, dates and numbers — it never edits the document text. Nothing here leaves the Command Center.</p>';
    html += '<p style="background:#fff3cd;border:1px solid #e6c34d;border-radius:8px;padding:10px 12px;font-size:13px;margin:8px 0"><b>⚠️ A send is REAL.</b> Sending emails a legally binding document to the seller and Troy. Preparing a draft sends nothing; a locked deal also waits for the closing attorney\'s sign-off first.</p>';
    // Template picker
    html += '<div class="sec-title" style="font-size:14px">📄 Alabama document</div>';
    html += '<select id="alTemplate" style="width:100%;padding:10px;border:1px solid #ddd;border-radius:8px;font-size:14px">';
    (current.templates || []).forEach(function (t) {
      var sel = t.key === current.templateKey ? ' selected' : '';
      html += '<option value="' + esc(t.key) + '"' + sel + '>' + esc(t.name) + '</option>';
    });
    html += '</select>';
    if (tpl) html += '<p style="font-size:13px;color:var(--muted)">' + esc(tpl.description || '') + '</p>';
    // Contract summary — EDITABLE (same six fields as the HL sheet).
    var cf = current.prefillContractFields || {};
    function cfVal(key, fallback) {
      var v = cf[key];
      return (v !== undefined && v !== null && String(v) !== '') ? String(v) : (fallback || '');
    }
    html += '<div class="sec-title" style="font-size:14px;margin-top:14px">🧾 Contract — type any field by hand, then Prepare</div>';
    html += '<table style="width:100%;font-size:14px;border-collapse:collapse">'
      + '<tr><td style="padding:4px 0;color:var(--muted)">Price</td><td style="text-align:right"><input id="alPrice" type="text" value="' + esc(money(cfVal('contractPrice', ''))) + '" style="width:140px;padding:6px;border:1px solid #ddd;border-radius:6px;text-align:right"></td></tr>'
      + '<tr><td style="padding:4px 0;color:var(--muted)">EMD</td><td style="text-align:right"><input id="alEmd" type="text" value="' + esc(money(cfVal('emd', ''))) + '" style="width:140px;padding:6px;border:1px solid #ddd;border-radius:6px;text-align:right"></td></tr>'
      + '<tr><td style="padding:4px 0;color:var(--muted)">APN</td><td style="text-align:right"><input id="alApn" type="text" value="' + esc(cfVal('apn', '')) + '" style="width:180px;padding:6px;border:1px solid #ddd;border-radius:6px;text-align:right"></td></tr>'
      + '<tr><td style="padding:4px 0;color:var(--muted)">Legal description</td><td style="text-align:right"><input id="alLegal" type="text" value="' + esc(cfVal('legal', '')) + '" style="width:100%;padding:6px;border:1px solid #ddd;border-radius:6px"></td></tr>'
      + '<tr><td style="padding:4px 0;color:var(--muted)">County</td><td style="text-align:right"><input id="alCounty" type="text" value="' + esc(cfVal('county', '')) + '" style="width:140px;padding:6px;border:1px solid #ddd;border-radius:6px;text-align:right"></td></tr>'
      + '<tr><td style="padding:4px 0;color:var(--muted)">Closing date (contract + 30 days)</td><td style="text-align:right"><input id="alClosing" type="date" value="' + esc(cfVal('closingDate', '')) + '" style="width:160px;padding:6px;border:1px solid #ddd;border-radius:6px;text-align:right"></td></tr>'
      + '</table>';
    // Fill-ins for this document.
    if (tpl && tpl.fillins && tpl.fillins.length) {
      html += '<div class="sec-title" style="font-size:14px;margin-top:14px">✏️ Fill-ins — blanks in the document</div>';
      html += '<table style="width:100%;font-size:14px;border-collapse:collapse">';
      tpl.fillins.forEach(function (def) {
        var saved = (env && env.fillins && env.fillins[def.key] != null) ? String(env.fillins[def.key]) : '';
        var val = saved !== '' ? saved : prefillFor(def, c);
        if (def.kind === 'date' && val && !/^\d{4}-\d{2}-\d{2}$/.test(val)) val = '';
        html += '<tr><td style="padding:4px 0;color:var(--muted);vertical-align:top">' + esc(def.label) + (def.required ? ' *' : '') + '</td><td style="text-align:right;min-width:55%">' + fillinInput(def, val) + '</td></tr>';
      });
      html += '</table>';
    }
    // Legal verification line (Nov 17 hard lock, CC-native read-back).
    if (env) {
      if (env.templateKey === 'purchase') {
        if (env.legalVerified === 'verified' && env.legalRenderedVia === 'apn-plus-legal') {
          html += '<p style="color:#1a7f37;font-size:13px;font-weight:600">✅ Parcel ID and full legal description PROVEN rendered in the prepared document.</p>';
        } else {
          html += '<p style="color:#d33;font-size:13px;font-weight:600">⛔ The prepared document does NOT show both the parcel ID and the full legal description — send is BLOCKED. Re-prepare after fixing the fields.</p>';
        }
      }
      if (env.templateKey === 'notice' && env.notice) {
        html += '<p style="color:#1a7f37;font-size:13px;font-weight:600">✅ 3-business-day rule met: ' + esc(String(env.notice.businessDays)) + ' business days from notice (' + esc(fmtDocDate(env.notice.noticeDate)) + ') to effective date (' + esc(fmtDocDate(env.notice.effectiveDate)) + ').</p>';
      }
    }
    // Attorney hold — the locked-deal step (Troy, Dec 3).
    if (env) {
      var att = env.attorney || {};
      html += '<div class="sec-title" style="font-size:14px;margin-top:14px">⚖️ Closing attorney sign-off</div>';
      if (att.status === 'approved') {
        html += '<p style="color:#1a7f37;font-size:13px;font-weight:600">✅ Approved' + (att.attorneyName ? ' by ' + esc(att.attorneyName) : '') + (att.at ? ' — ' + esc(fmtDocDate(String(att.at).slice(0, 10))) : '') + (att.note ? ' — ' + esc(att.note) : '') + '</p>';
      } else if (att.status === 'rejected') {
        html += '<p style="color:#d33;font-size:13px;font-weight:600">⛔ The closing attorney rejected this deal' + (att.note ? ' — ' + esc(att.note) : '') + '. Record a new approval to unlock the send.</p>';
      } else {
        html += '<p style="color:#a60;font-size:13px;font-weight:600">⏳ On hold — this locked deal goes to the Alabama closing attorney for final sign-off before anything goes out. Record their decision below.</p>';
      }
      html += '<div style="display:flex;gap:8px;flex-wrap:wrap;margin:6px 0">'
        + '<input id="alAttorneyName" type="text" placeholder="Closing attorney name" value="' + esc(att.attorneyName || '') + '" style="flex:1;min-width:160px;padding:8px;border:1px solid #ddd;border-radius:6px;font-size:14px">'
        + '<input id="alAttorneyNote" type="text" placeholder="Note (optional)" value="' + esc(att.note || '') + '" style="flex:2;min-width:200px;padding:8px;border:1px solid #ddd;border-radius:6px;font-size:14px">'
        + '</div>'
        + '<div style="display:flex;gap:8px;flex-wrap:wrap">'
        + '<button class="btn small" onclick="alabamaAttorney(\'approved\')">✅ Attorney approved</button>'
        + '<button class="btn small" onclick="alabamaAttorney(\'rejected\')">⛔ Attorney rejected</button>'
        + '</div>';
    }
    // Prepared document preview.
    if (env && env.renderedText) {
      html += '<div class="sec-title" style="font-size:14px;margin-top:14px">📄 Prepared document — read it before you send</div>';
      html += '<div class="cc-contract-paper" style="max-height:480px;overflow:auto">' + contractPreviewHtml(env.renderedText) + '</div>';
    }
    // Missing fields.
    if (current.missing && current.missing.length) {
      html += '<p style="color:#d33;font-weight:600">⛔ Contract is not ready — fill in the missing fields, then Prepare again:</p>';
      html += '<ul style="margin:0;padding-left:18px;font-size:13px;color:#d33">';
      current.missing.forEach(function (m) { html += '<li>' + esc(m) + '</li>'; });
      html += '</ul>';
    }
    // Status / audit.
    if (env) {
      html += '<div class="sec-title" style="font-size:14px;margin-top:14px">📋 Status — ' + esc(stateLabel(env.state)) + '</div>';
      if (env.mailgunId) html += '<p style="font-size:13px">📧 Emailed via Mailgun (' + esc(env.mailgunId) + ').</p>';
      if (env.events && env.events.length) {
        html += '<ul style="margin:0;padding-left:18px;font-size:13px;color:var(--muted)">';
        env.events.slice(-6).forEach(function (e) { html += '<li>' + esc(e.at) + ' — ' + esc(e.action) + ': ' + esc(e.detail || '') + '</li>'; });
        html += '</ul>';
      }
    }
    // Actions.
    html += '<div style="display:flex;gap:10px;margin-top:16px;flex-wrap:wrap">';
    if (!env) {
      html += '<button class="btn primary" onclick="alabamaPrepare()">1️⃣ Prepare draft — sends nothing</button>';
    } else if (env.state === 'sent') {
      html += '<button class="btn" onclick="alabamaCloseSheet()">Close</button>';
    } else {
      var attOk = env.attorney && env.attorney.status === 'approved';
      html += '<button class="btn primary" onclick="alabamaPrepare(true)">↻ Prepare again</button>';
      html += '<label style="display:flex;gap:8px;align-items:flex-start;font-size:13px;width:100%"><input type="checkbox" id="alSendConfirmed" style="margin-top:3px"> I reviewed the prepared document above and it is ready to email to the seller' + (attOk ? ' — the closing attorney signed off.' : ' — and I understand the send stays blocked until the closing attorney signs off.') + '</label>';
      html += '<button class="btn primary" onclick="alabamaSend()">📱 2️⃣ Send signing link by SMS + email — real contract</button>';
      html += '<button class="btn" onclick="alabamaCloseSheet()">Close</button>';
    }
    html += '</div>';
    if (env && env.state !== 'sent') {
      html += '<p style="font-size:12px;color:var(--muted)">Sending texts the signing link to the seller cell and emails it at the same time. The seller taps the link on their phone and signs there; the signed copy comes back to the Command Center and Troy email.</p>';
    }
    b.innerHTML = html;
    var sel = document.getElementById('alTemplate');
    if (sel) sel.addEventListener('change', function () {
      current.templateKey = sel.value;
      current.envelope = null;
      current.missing = [];
      renderSheet();
    });
  }

  function readForm() {
    function v(id) { var el = document.getElementById(id); return el ? String(el.value || '').trim() : ''; }
    var typed = {
      contractPrice: v('alPrice'), emd: v('alEmd'),
      apn: v('alApn'), legal: v('alLegal'),
      county: v('alCounty'), closingDate: v('alClosing'),
    };
    var fillins = {};
    var tpl = null;
    (current.templates || []).forEach(function (t) { if (t.key === current.templateKey) tpl = t; });
    if (tpl && tpl.fillins) {
      tpl.fillins.forEach(function (def) {
        var el = document.querySelector('[data-al-fill="' + def.key + '"]');
        fillins[def.key] = el ? String(el.value || '').trim() : '';
      });
    }
    return { typed: typed, fillins: fillins };
  }

  window.alabamaOpenSheetForContact = async function (contact) {
    var c = contact || {};
    current = {
      contact: c,
      contactRecord: c.record || c,
      templates: [], templateKey: 'purchase', envelope: null, missing: [],
      prefillContractFields: c.contractFields || null,
    };
    var modal = document.getElementById('alabamaModal');
    if (modal) modal.classList.remove('hidden');
    var b = document.getElementById('alabamaBody');
    if (b) b.innerHTML = '<p style="color:var(--muted)">Loading the Alabama documents…</p>';
    try {
      var tpl = await callAl('templates');
      current.templates = tpl.templates || [];
      renderSheet();
    } catch (e) {
      renderError(e.message || 'Could not load templates.');
    }
  };

  window.alabamaPrepare = async function (retry) {
    if (!current) return;
    var sel = document.getElementById('alTemplate');
    var templateKey = (sel && sel.value) || current.templateKey || 'purchase';
    var form = readForm();
    var hasTyped = Object.keys(form.typed).some(function (k) { return form.typed[k] !== ''; });
    if (!hasTyped && current.prefillContractFields) form.typed = current.prefillContractFields;
    var b = document.getElementById('alabamaBody');
    if (b) b.innerHTML = '<p style="color:var(--muted)">Preparing the draft — validating fields, merging the document, checking the legal description. Nothing is being sent…</p>';
    try {
      var res = await callAl('prepare', {
        action: 'prepare',
        phone: (current.contact && current.contact.phone) || '',
        templateKey: templateKey,
        contractDate: todayStr(),
        forceNew: Boolean(retry),
        contractFields: form.typed,
        fillins: form.fillins,
      });
      current.templateKey = templateKey;
      current.envelope = res.envelope;
      current.missing = [];
      renderSheet();
    } catch (e) {
      if (e && e.data && e.data.missing) { current.missing = e.data.missing; current.templateKey = templateKey; renderSheet(); return; }
      // Duplicate-guard reopen: a repeat Prepare inside 24h gets a
      // 409 that carries the EXISTING envelope — adopt it, same as
      // the HighLevel sheet, so Send stays reachable.
      if (e && e.data && e.data.code === 'duplicate_envelope' && e.data.envelope) {
        current.templateKey = templateKey;
        current.envelope = e.data.envelope;
        current.missing = [];
        renderSheet();
        return;
      }
      renderError(e.message || 'Prepare failed.');
    }
  };

  window.alabamaAttorney = async function (decision) {
    if (!current || !current.envelope) return;
    var nameEl = document.getElementById('alAttorneyName');
    var noteEl = document.getElementById('alAttorneyNote');
    var b = document.getElementById('alabamaBody');
    if (b) b.innerHTML = '<p style="color:var(--muted)">Recording the closing attorney\'s decision…</p>';
    try {
      var res = await callAl('attorney', {
        action: 'attorney',
        envelopeId: current.envelope.id,
        decision: decision,
        attorneyName: nameEl ? String(nameEl.value || '').trim() : '',
        note: noteEl ? String(noteEl.value || '').trim() : '',
      });
      current.envelope = res.envelope;
      renderSheet();
    } catch (e) {
      renderError(e.message || 'Could not record the attorney decision.');
    }
  };

  window.alabamaSend = async function () {
    if (!current || !current.envelope) return;
    var box = document.getElementById('alSendConfirmed');
    if (!box || !box.checked) {
      alert('Tick the confirmation first — that checkbox is your explicit send approval for this contract.');
      return;
    }
    var b = document.getElementById('alabamaBody');
    if (b) b.innerHTML = '<p style="color:var(--muted)">Sending the signing link by SMS + email…</p>';
    try {
      var res = await callAl('send', { action: 'send', envelopeId: current.envelope.id });
      current.envelope = res.envelope;
      renderSheet();
    } catch (e) {
      renderError(e.message || 'Send failed. Nothing was sent if the error came before the send.');
    }
  };

  window.alabamaCloseSheet = function () {
    var modal = document.getElementById('alabamaModal');
    if (modal) modal.classList.add('hidden');
    current = null;
  };
})();
