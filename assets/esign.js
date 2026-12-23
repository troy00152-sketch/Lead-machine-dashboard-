// assets/esign.js — "Send for Signature" sheet (Nov 11, 2026).
// HighLevel signing surfaced in the dashboard. FREE — no paid vendor, no
// per-envelope fee. The sheet: pick one of Troy's 9 HL templates -> the
// dashboard validates the contract fields on the HL contact -> creates a
// DRAFT first -> checks the draft's signature fields -> only then, on
// Troy's confirm tap, sends by email (seller + Troy CC'd) and
// texts the seller their HL signing link. Nothing sends without the
// confirm tap, and there is NO test mode for HL signing — a send is a
// real, legally binding signing request. "Prepare" is the safe dry-run.
// Field placement stays Troy's: the dashboard verifies fields, never
// places them. Contract text comes only from the HL template.
(function () {
  'use strict';

  var ESIGN_FN = '/.netlify/functions/esign';
  var current = null; // { leadId, contactId, templates, envelope, fieldsCheck }

  function esc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function money(v) {
    var raw = String(v == null ? '' : v).replace(/[$,\s]/g, '');
    if (raw === '') return '';
    var n = Number(raw);
    if (!Number.isFinite(n)) return String(v || '—');
    return '$' + n.toLocaleString('en-US', { maximumFractionDigits: 0 });
  }
  function findLead(id) {
    // index.html declares `let leads = []` — a top-level `let` creates NO
    // window.leads, so window-only lookup always misses. Read the bare
    // global first (same pattern as assets/mail.js).
    var list = (typeof leads !== 'undefined' ? leads : (window.leads || window.LEADS || []));
    for (var i = 0; i < list.length; i++) if (String(list[i].id) === String(id)) return list[i];
    return null;
  }
  // Pre-select the template for a state by its declared states[] (the
  // server attaches them from the known-template table), never by
  // substring: 'IN' is inside 'FINAL', so the old name.indexOf(st)
  // match pre-selected the buyer Assignment Agreement for Indiana
  // sellers, and Ohio got the disclosure instead of its agreement.
  // Among state matches the purchase agreement wins (mirrors the
  // server's templateForState); preparing it here is then blocked
  // with directions to the Contracts page, never silently swapped
  // for a different document. Name-token fallback covers a template
  // the server does not know yet ('... OH', '... KC' for MO/KS).
  function preferredTemplateForState(templates, st) {
    if (!st) return null;
    var matches = (templates || []).filter(function (t) {
      if ((t.states || []).indexOf(st) !== -1) return true;
      var name = String(t.name || '').toUpperCase().trim();
      if ((st === 'MO' || st === 'KS') && /(^|\s)KC$/.test(name)) return true;
      return new RegExp('(^|\\s)' + st + '(\\s|$)').test(name);
    });
    return matches.find(function (t) { return /AGREEMENT TO PURCHASE/.test(String(t.name || '').toUpperCase()); }) || matches[0] || null;
  }
  async function callEsign(action, body) {
    var url = ESIGN_FN + '?action=' + encodeURIComponent(action);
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
    var b = document.getElementById('esignBody');
    if (b) b.innerHTML = '<p style="color:#d33;font-weight:600">Could not load the signature sheet: ' + esc(msg) + ' Nothing was changed.</p>';
  }

  function stateLabel(state) {
    var map = { prepared: 'Prepared', draft: 'Draft ready — not sent', 'fields-blocked': 'BLOCKED — fields missing', sent: 'Sent — awaiting signature', viewed: 'Viewed by seller', completed: 'Signed — complete', accepted: 'Signed — accepted' };
    return map[state] || state || '—';
  }

  function renderSheet() {
    var b = document.getElementById('esignBody');
    if (!b || !current) return;
    var lead = current.lead;
    var env = current.envelope;
    var fc = current.fieldsCheck;
    var html = '';
    html += '<p style="color:var(--muted);font-size:13px;margin-top:0">Signing — <b>$0, no per-signature fee</b>. The seller signs on the signing page from the link they are emailed and texted; you watch it here. Contract text comes only from your template — nothing is invented.</p>';
    html += '<p style="background:#e8f5e9;border:1px solid #2ea043;border-radius:8px;padding:10px 12px;font-size:13px;margin:8px 0"><b>Purchase agreements use Command Center signing now.</b> Seller 1 and Seller 2 sign separately, dates start blank, and the Buyer line is reserved for Paula Thomas. Open the contract on the <a href="/contracts.html">Contracts page</a> to send it. This sheet will not prepare or send a purchase agreement through the old template path.</p>';
    html += '<p style="background:#fff3cd;border:1px solid #e6c34d;border-radius:8px;padding:10px 12px;font-size:13px;margin:8px 0"><b>⚠️ A send is REAL.</b> Signing has no test mode. Preparing a draft sends nothing; sending emails and texts a legally binding signing request to the seller and Troy.</p>';
    if (current.staleTemplates) {
      html += '<p style="color:#a60;font-size:13px">Live template list failed — showing the 10 templates verified Nov 27, 2026. Verify before sending.</p>';
    }
    // Unlinked lead — manual HighLevel contact link (Nov 11 fix: nothing
    // in the repo ever set lead.ghlContactId, so the v1 sheet dead-ended
    // here for every lead. The sheet opens; Troy pastes the id instead.)
    if (!current.contactId) {
      html += '<div class="sec-title" style="font-size:14px">🔗 Seller contact</div>';
      html += '<p style="font-size:13px;color:var(--muted);margin:4px 0 6px">This lead has no seller contact linked yet. Paste the contact ID — it is shown on the contact in Contacts (the CRM contact ID).</p>';
      html += '<input id="esignContactId" type="text" placeholder="Seller contact ID" value="' + esc(current.manualContactId || '') + '" style="width:100%;padding:10px;border:1px solid #ddd;border-radius:8px;font-size:14px" autocomplete="off" spellcheck="false">';
    }
    // Template picker
    html += '<div class="sec-title" style="font-size:14px">📄 Contract template</div>';
    html += '<select id="esignTemplate" style="width:100%;padding:10px;border:1px solid #ddd;border-radius:8px;font-size:14px">';
    (current.templates || []).forEach(function (t) {
      var sel = env && env.templateId === t.id ? ' selected' : '';
      html += '<option value="' + esc(t.id) + '"' + sel + '>' + esc(t.name) + '</option>';
    });
    html += '</select>';
    // Contract summary — EDITABLE (Mission C, Dec 1). The values are
    // pre-filled from the HighLevel contact (or from the drawer/panel
    // that opened the sheet); Troy types any of them by hand, and
    // Prepare writes the typed values to the HL contact first (P2b)
    // before validating. ARV/MAO/LAO are shown for reference only —
    // they price the deal, they never go into the document.
    if (env && env.contract) {
      var c = env.contract;
      var pf = current.prefillContractFields || {};
      var pp = current.prefillPricing || {};
      function cfVal(key, fallback) {
        var v = pf[key];
        return (v !== undefined && v !== null && String(v) !== '') ? String(v) : (fallback || '');
      }
      html += '<div class="sec-title" style="font-size:14px;margin-top:14px">🧾 Contract — type any field by hand, then Prepare</div>';
      html += '<table style="width:100%;font-size:14px;border-collapse:collapse">'
        + '<tr><td style="padding:4px 0;color:var(--muted)">Price</td><td style="text-align:right"><input id="esignPrice" type="text" value="' + esc(money(cfVal('contractPrice', c.price))) + '" style="width:140px;padding:6px;border:1px solid #ddd;border-radius:6px;text-align:right"></td></tr>'
        + '<tr><td style="padding:4px 0;color:var(--muted)">EMD</td><td style="text-align:right"><input id="esignEmd" type="text" value="' + esc(money(cfVal('emd', c.emd))) + '" style="width:140px;padding:6px;border:1px solid #ddd;border-radius:6px;text-align:right"></td></tr>'
        + '<tr><td style="padding:4px 0;color:var(--muted)">APN</td><td style="text-align:right"><input id="esignApn" type="text" value="' + esc(cfVal('apn', c.apn)) + '" style="width:180px;padding:6px;border:1px solid #ddd;border-radius:6px;text-align:right"></td></tr>'
        + '<tr><td style="padding:4px 0;color:var(--muted)">Legal description</td><td style="text-align:right"><input id="esignLegal" type="text" value="' + esc(cfVal('legal', (c.legal || '').replace(/^\S+ \(/, '').replace(/\)$/, ''))) + '" style="width:100%;padding:6px;border:1px solid #ddd;border-radius:6px"></td></tr>'
        + '<tr><td style="padding:4px 0;color:var(--muted)">County</td><td style="text-align:right"><input id="esignCounty" type="text" value="' + esc(cfVal('county', c.county)) + '" style="width:140px;padding:6px;border:1px solid #ddd;border-radius:6px;text-align:right"></td></tr>'
        + '<tr><td style="padding:4px 0;color:var(--muted)">Contract date</td><td style="text-align:right">' + esc(c.contractDate || '—') + '</td></tr>'
        + '<tr><td style="padding:4px 0;color:var(--muted)">Closing date (contract + 30 days)</td><td style="text-align:right"><input id="esignClosing" type="text" value="' + esc(cfVal('closingDate', c.closingDate)) + '" style="width:140px;padding:6px;border:1px solid #ddd;border-radius:6px;text-align:right"></td></tr>'
        + '<tr><td style="padding:4px 0;color:var(--muted)">ARV (reference)</td><td style="text-align:right">' + esc(pp.arv || '—') + '</td></tr>'
        + '<tr><td style="padding:4px 0;color:var(--muted)">MAO (reference)</td><td style="text-align:right">' + esc(pp.mao || '—') + '</td></tr>'
        + '<tr><td style="padding:4px 0;color:var(--muted)">LAO (reference)</td><td style="text-align:right">' + esc(pp.lao || '—') + '</td></tr>'
        + '</table>';
      // Legal read-back line (Nov 17 hard lock): what the draft
      // actually proved, in plain words.
      if (env.legalVerified) {
        if (env.legalVerified === 'verified') {
          html += '<p style="color:#1a7f37;font-size:13px;font-weight:600">✅ Legal description PROVEN rendered in the created draft (read back from the draft).</p>';
        } else if (env.legalVerified === 'mismatch') {
          html += '<p style="color:#d33;font-size:13px;font-weight:600">⛔ The created draft does NOT show the legal description — send is BLOCKED. Re-prepare after fixing the fields on the contact.</p>';
        } else {
          html += '<p style="color:#a60;font-size:13px;font-weight:600">⚠️ The legal description could not be proven rendered in this draft. Open the draft on the Contracts page, check the legal text is there, then tick the confirmation below to unlock Send.</p>';
          html += '<label style="display:flex;gap:8px;align-items:flex-start;font-size:13px;width:100%"><input type="checkbox" id="esignLegalConfirmed" style="margin-top:3px"> I checked — the legal description is rendered on this draft.</label>';
        }
      }
      if (current.disclosure && current.disclosure.required) {
        // Ohio SB 155 ENFORCEMENT (Nov 11 cleanup): the server blocks
        // the contract send until the signed disclosure shows in
        // HighLevel — this line reports that live state.
        if (current.disclosure.signed) {
          html += '<p style="color:#1a7f37;font-size:13px;font-weight:600">✅ Ohio SB 155 disclosure: SIGNED for this seller — the contract send is allowed.</p>';
        } else {
          html += '<p style="color:#d33;font-size:13px;font-weight:600">⛔ Ohio SB 155: the wholesaler disclosure is NOT signed yet for this seller. Send is BLOCKED until the signed disclosure shows signed — send the "' + esc('WHOSALER DISCLOSURE STATEMENT OH') + '" document first, let the seller sign it, then send this contract.</p>';
        }
      } else if (current.disclosureReminder) {
        html += '<p style="color:#a60;font-size:13px">Ohio deal — the SB 155 wholesaler disclosure (boldface, ≥12pt) must be in the template before the contract binds. Confirm it is in your template.</p>';
      }
      // Signers
      html += '<div class="sec-title" style="font-size:14px;margin-top:14px">✍️ Signers</div>';
      html += '<ul style="margin:0;padding-left:18px;font-size:14px">';
      (env.signers || []).forEach(function (s) {
        // Paula signer surface (Dec 18 round 2): always a prefilled
        // textbox, healed when the envelope name is blank/placeholder
        // — never a blank signer line. Editable; server requires Paula.
        var isPaula = s.role === 'buyer' || s.role === 'assignor';
        var nm = String(s.name || '').trim();
        if (isPaula && (!nm || /^\{\{.*\}\}$/.test(nm))) nm = 'Paula Thomas';
        html += '<li>' + (isPaula
          ? '<label>Signer name (prefilled) <input id="esignPaulaSignerName" type="text" autocomplete="off" value="' + esc(nm) + '" style="padding:6px;border:1px solid #ddd;border-radius:6px"></label>'
          : '<b>' + esc(nm) + '</b>') +
          ' — ' + esc(s.role) + (s.email ? ' · ' + esc(s.email) : '') + (s.note ? '<br><span style="color:var(--muted);font-size:12px">' + esc(s.note) + '</span>' : '') + '</li>';
      });
      html += '</ul>';
      if (env.draftRecipients && env.draftRecipients.length) {
        html += '<p style="font-size:13px;color:var(--muted)">Recipients on the draft: ' + esc(env.draftRecipients.map(function (r) { return r.contactName || r.id; }).join(', ')) + '. Check co-sellers are listed.</p>';
      }
    }
    // Fields check — signatures are the requirement; dates are NOT
    // required (the contracts already carry right-now dates). The
    // HighLevel API does not expose signature fields at all (verified
    // live Nov 11, 2026 — it projects only Text/Date fields, even on a
    // document a signer already signed), so an unverifiable check is
    // ADVISORY: amber, not a block. The send then unlocks only on the
    // confirmation checkbox below, where Troy confirms he checked the
    // Signature fields in HighLevel himself.
    if (fc) {
      if (fc.ready) {
        html += '<p style="color:#1a7f37;font-weight:600;margin:12px 0 4px">✅ Fields check passed — a Signature field for every signer is visible on the draft. (Dates are already set on the contract — not checked.)</p>';
      } else if (fc.advisory) {
        html += '<p style="color:#a60;font-weight:600;margin:12px 0 4px">⚠️ Fields check — ADVISORY: the API cannot see this contract\'s signature fields, so the Command Center cannot verify them.</p>';
        if (fc.reason) html += '<p style="font-size:13px;color:var(--muted)">' + esc(fc.reason) + '</p>';
        if ((fc.unverified || fc.missing || []).length) {
          html += '<p style="font-size:13px;margin:4px 0 2px">Not visible via the API:</p>';
          html += '<ul style="margin:0 0 8px;padding-left:18px;font-size:13px">';
          (fc.unverified || fc.missing).forEach(function (m) { html += '<li>' + esc(m) + '</li>'; });
          html += '</ul>';
        }
        html += '<p style="font-size:13px">Open the draft on the Contracts page and confirm the Signature field for every signer is placed — then tick the confirmation below to unlock Send. <a href="/contracts.html">📄 Open draft in the Command Center ↗</a></p>';
      } else {
        html += '<p style="color:#d33;font-weight:600;margin:12px 0 4px">⛔ Fields check FAILED — this contract cannot be sent.</p>';
        html += '<ul style="margin:0 0 8px;padding-left:18px;font-size:13px;color:#d33">';
        (fc.missing || []).forEach(function (m) { html += '<li>' + esc(m) + '</li>'; });
        html += '</ul>';
        if (fc.reason) html += '<p style="font-size:13px;color:var(--muted)">' + esc(fc.reason) + ' Place the fields, then prepare again.</p>';
      }
    }
    // Missing contract fields
    if (current.missing && current.missing.length) {
      html += '<p style="color:#d33;font-weight:600">⛔ Contract is not ready — type the missing fields right here, then Prepare again:</p>';
      html += '<ul style="margin:0;padding-left:18px;font-size:13px;color:#d33">';
      current.missing.forEach(function (m) { html += '<li>' + esc(m) + '</li>'; });
      html += '</ul>';
    }
    // Status / audit
    if (env) {
      html += '<div class="sec-title" style="font-size:14px;margin-top:14px">📋 Status — ' + esc(stateLabel(env.state)) + '</div>';
      if (env.sms) html += '<p style="font-size:13px">' + (env.sms.sent ? '📱 Signing link texted to the seller.' : esc(env.sms.reason || 'Signing link sent by email only.')) + '</p>';
      if (env.events && env.events.length) {
        html += '<ul style="margin:0;padding-left:18px;font-size:13px;color:var(--muted)">';
        env.events.slice(-6).forEach(function (e) { html += '<li>' + esc(e.at) + ' — ' + esc(e.action) + ': ' + esc(e.detail || '') + '</li>'; });
        html += '</ul>';
      }
    }
    // Actions
    html += '<div style="display:flex;gap:10px;margin-top:16px;flex-wrap:wrap">';
    if (!env) {
      html += '<button class="btn primary" onclick="esignPrepare()">1️⃣ Prepare draft — sends nothing</button>';
    } else if (env.state === 'fields-blocked' && !(fc && fc.advisory)) {
      html += '<button class="btn primary" onclick="esignPrepare(true)">↻ Prepare again after fixing fields</button>';
    } else if (env.state === 'draft' || env.state === 'fields-blocked') {
      html += '<label style="display:flex;gap:8px;align-items:flex-start;font-size:13px;width:100%"><input type="checkbox" id="esignFieldsConfirmed" style="margin-top:3px"> I checked — the Signature field for every signer is placed on this contract.' + ((fc && fc.advisory) ? ' I understand signature fields cannot be shown here, so this confirmation is the check.' : '') + ' (Dates are already set on the contract.)</label>';
      html += '<button class="btn primary" onclick="esignSend()">✍️ 2️⃣ Send for signature — real contract</button>';
      html += '<button class="btn" onclick="esignCloseSheet()">Close</button>';
    } else {
      html += '<button class="btn" onclick="esignRefresh()">↻ Check signing status</button>';
      html += '<button class="btn" onclick="esignCloseSheet()">Close</button>';
    }
    // One-tap preview (Nov 12): drafts carry no link from the HL API,
    // so this opens the location's Documents & Contracts list in
    // HighLevel, where the prepared draft is the newest row.
    if (env) {
      html += '<a class="btn" href="/contracts.html" target="_blank" rel="noopener">📄 Open draft in the Command Center ↗</a>';
    }
    html += '</div>';
    if (env && (env.state === 'draft' || env.state === 'fields-blocked')) {
      html += '<p style="font-size:12px;color:var(--muted)">Sending emails the contract to the seller and Troy at the same time, and texts the seller their signing link (unless they are DND).</p>';
    }
    b.innerHTML = html;
    var paulaEl = document.getElementById('esignPaulaSignerName');
    if (paulaEl && !String(paulaEl.value || '').trim()) paulaEl.value = 'Paula Thomas';
  }

  window.esignOpenSheet = async function (leadId) {
    var lead = findLead(leadId);
    if (!lead) { alert('Lead not found.'); return; }
    var contactId = lead.ghlContactId || lead.hlContactId || null;
    current = { leadId: leadId, lead: lead, contactId: contactId, templates: [], envelope: null, fieldsCheck: null, missing: [], staleTemplates: false, disclosureReminder: false, disclosure: null, hlDocumentsUrl: '' };
    var modal = document.getElementById('esignModal');
    if (modal) modal.classList.add('open');
    var b = document.getElementById('esignBody');
    if (b) b.innerHTML = '<p style="color:var(--muted)">Loading your templates…</p>';
    // No linked contact is no longer a dead end (Nov 11 fix): the sheet
    // opens with a manual contact-ID field instead. current.contactId
    // stays null until a Prepare succeeds with an entered id.
    current.manualContactId = '';
    try {
      var tpl = await callEsign('templates');
      current.templates = tpl.templates || [];
      current.staleTemplates = Boolean(tpl.stale);
      // Pre-select the template matching the lead's state.
      var st = String((lead.state || lead.propertyState || '')).toUpperCase();
      var match = preferredTemplateForState(current.templates, st);
      if (match) current.preferredTemplateId = match.id;
      renderSheet();
      // Pre-select in the dropdown.
      var sel = document.getElementById('esignTemplate');
      if (sel && current.preferredTemplateId) sel.value = current.preferredTemplateId;
    } catch (e) {
      renderError(e.message || 'Could not load templates.');
    }
  };
  // Manual send from the contact drawer / side panel / Pipeline card
  // (Mission C, Dec 1). Takes a contact object, not a lead id — the
  // sheet works the same once open. contactId may be null: the sheet's
  // manual contact-ID field (Nov 11 fix) covers it, and prepare still
  // fails closed without one. contractFields/pricing pre-fill the form.
  window.esignOpenSheetForContact = async function (contact) {
    var c = contact || {};
    var lead = {
      id: 'contact:' + String(c.phone || c.contactId || ''),
      ghlContactId: c.contactId || null,
      state: c.state || '',
      propertyState: c.state || '',
    };
    current = { leadId: lead.id, lead: lead, contactId: c.contactId || null, templates: [], envelope: null, fieldsCheck: null, missing: [], staleTemplates: false, disclosureReminder: false, disclosure: null, hlDocumentsUrl: '' };
    current.manualContactId = '';
    current.prefillContractFields = c.contractFields || null;
    current.prefillPricing = c.pricing || null;
    var modal = document.getElementById('esignModal');
    if (modal) modal.classList.add('open');
    var b = document.getElementById('esignBody');
    if (b) b.innerHTML = '<p style="color:var(--muted)">Loading your templates…</p>';
    try {
      var tpl = await callEsign('templates');
      current.templates = tpl.templates || [];
      current.staleTemplates = Boolean(tpl.stale);
      var st = String((c.state || '')).toUpperCase();
      var match = preferredTemplateForState(current.templates, st);
      if (match) current.preferredTemplateId = match.id;
      // Assignment send (Mission C P9, Dec 1): an explicit templateId
      // wins over the state match — the buyer profile passes the
      // Assignment Agreement template id.
      if (c.templateId) current.preferredTemplateId = c.templateId;
      renderSheet();
      var sel = document.getElementById('esignTemplate');
      if (sel && current.preferredTemplateId) sel.value = current.preferredTemplateId;
    } catch (e) {
      renderError(e.message || 'Could not load templates.');
    }
  };

  window.esignPrepare = async function (retry) {
    if (!current) return;
    var sel = document.getElementById('esignTemplate');
    var templateId = (sel && sel.value) || (current.envelope && current.envelope.templateId) || current.preferredTemplateId || '';
    if (!templateId) { alert('Pick a contract template first.'); return; }
    var pickedTemplate = (current.templates || []).find(function (t) { return t.id === templateId; }) || {};
    if (/AGREEMENT TO PURCHASE|^BACK UP$/i.test(String(pickedTemplate.name || '').trim())) {
      alert('Purchase agreements now send from the Contracts page with Command Center signing — Seller 1 and Seller 2 separate, blank dates, Buyer line reserved for Paula Thomas. Nothing was prepared or sent here.');
      return;
    }
    // Manual link (Nov 11 fix): an unlinked lead uses the id typed into
    // the sheet. Empty still blocks; an unknown id fails closed on
    // prepare's own HighLevel lookup error — it can never send.
    var idInput = document.getElementById('esignContactId');
    var manualId = idInput ? String(idInput.value || '').trim() : (current.manualContactId || '');
    var contactId = current.contactId || manualId;
    if (!contactId) { alert('Enter the seller contact ID first — find it on the contact in Contacts.'); return; }
    current.manualContactId = manualId;
    var b = document.getElementById('esignBody');
    if (b) b.innerHTML = '<p style="color:var(--muted)">Preparing the draft — validating contract fields and checking signature fields. Nothing is being sent…</p>';
    try {
      // Typed values ride along (P2b writes them to HL first, then
      // validates). Read from the summary inputs when they exist
      // (sheet reopened on an existing envelope); prefill values
      // cover the first prepare, when no envelope exists yet.
      function sheetVal(id) { var el = document.getElementById(id); return el ? String(el.value || '').trim() : ''; }
      var typed = {
        contractPrice: sheetVal('esignPrice'), emd: sheetVal('esignEmd'),
        apn: sheetVal('esignApn'), legal: sheetVal('esignLegal'),
        county: sheetVal('esignCounty'), closingDate: sheetVal('esignClosing'),
      };
      var hasTyped = Object.keys(typed).some(function (k) { return typed[k] !== ''; });
      if (!hasTyped && current.prefillContractFields) typed = current.prefillContractFields;
      var res = await callEsign('prepare', {
        action: 'prepare',
        contactId: contactId,
        leadId: current.leadId,
        templateId: templateId,
        contractDate: new Date().toISOString().slice(0, 10),
        forceNew: Boolean(retry),
        contractFields: typed,
        pricing: current.prefillPricing || null,
      });
      current.envelope = res.envelope;
      if (res.hlDocumentsUrl) current.hlDocumentsUrl = res.hlDocumentsUrl;
      current.fieldsCheck = res.fieldsCheck || (res.envelope && res.envelope.fieldsCheck) || null;
      current.disclosureReminder = Boolean(res.disclosureReminder);
      current.disclosure = res.disclosure || (res.envelope && res.envelope.disclosure) || null;
      current.missing = [];
      // Link sticks: a successful prepare with a manually entered id
      // persists it on the lead, so the next open is already linked.
      if (!current.contactId) {
        current.contactId = contactId;
        if (current.lead) current.lead.ghlContactId = contactId;
        try { if (typeof window.saveState === 'function') window.saveState(); } catch (e) {}
      }
      renderSheet();
    } catch (e) {
      if (e && e.data && e.data.missing) { current.missing = e.data.missing; renderSheet(); return; }
      // Duplicate-guard reopen (Nov 11 late): a repeat Prepare inside
      // 24h gets a 409 that carries the EXISTING envelope. Adopt it —
      // the sheet reopens on the already-prepared draft and Send is
      // reachable again, instead of dead-ending on the error text.
      // Nothing new is created and nothing is sent by adopting it.
      if (e && e.data && e.data.code === 'duplicate_envelope' && e.data.envelope) {
        current.envelope = e.data.envelope;
        if (e.data.hlDocumentsUrl) current.hlDocumentsUrl = e.data.hlDocumentsUrl;
        current.fieldsCheck = e.data.envelope.fieldsCheck || null;
        current.disclosureReminder = Boolean(e.data.disclosureReminder);
        current.disclosure = e.data.disclosure || e.data.envelope.disclosure || null;
        current.missing = [];
        renderSheet();
        return;
      }
      renderError(e.message || 'Prepare failed.');
    }
  };

  window.esignSend = async function () {
    if (!current || !current.envelope) return;
    var box = document.getElementById('esignFieldsConfirmed');
    if (!box || !box.checked) {
      alert('Confirm you checked the Signature fields first — that checkbox is the guard that stops a field-less contract going out. (Dates are already set on the contract.)');
      return;
    }
    // No native confirm dialog here (removed Nov 11): the in-sheet
    // checkbox above IS the send confirmation. A native popup is
    // auto-dismissed as Cancel in automated browsers, which blocked
    // the sheet send entirely; the checkbox guard remains in place.
    var b = document.getElementById('esignBody');
    if (b) b.innerHTML = '<p style="color:var(--muted)">Sending the contract…</p>';
    try {
      // Advisory check (the API cannot see signature fields): the
      // checkbox doubles as Troy's explicit acceptance of the advisory.
      var advisory = Boolean(current.fieldsCheck && current.fieldsCheck.advisory);
      var legalBox = document.getElementById('esignLegalConfirmed');
      var res = await callEsign('send', { action: 'send', envelopeId: current.envelope.id, fieldsConfirmed: true, fieldsAdvisoryAccepted: advisory, legalConfirmed: !!(legalBox && legalBox.checked) });
      current.envelope = res.envelope;
      if (res.hlDocumentsUrl) current.hlDocumentsUrl = res.hlDocumentsUrl;
      renderSheet();
    } catch (e) {
      renderError(e.message || 'Send failed. Nothing was changed on the seller side if the error came before the send.');
    }
  };

  window.esignRefresh = async function () {
    if (!current || !current.envelope) return;
    try {
      var res = await callEsign('refresh', { action: 'refresh', envelopeId: current.envelope.id });
      current.envelope = res.envelope;
      if (res.hlDocumentsUrl) current.hlDocumentsUrl = res.hlDocumentsUrl;
      renderSheet();
    } catch (e) {
      renderError(e.message || 'Status check failed.');
    }
  };

  window.esignCloseSheet = function () {
    var modal = document.getElementById('esignModal');
    if (modal) modal.classList.remove('open');
    current = null;
  };
})();
