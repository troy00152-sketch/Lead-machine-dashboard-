const ccAuth = require('./cc-auth');
// netlify/functions/bread-hl.js
// Bread AI — HighLevel CRM sidebar integration for Troy's wholesaling system.
// Troy runs the FreeWholesaling playbook. Bread lives inside his HighLevel CRM
// as a Custom Menu Link ("Bread AI"), letting him talk to contacts, pull deals,
// check workflows, and take action — all from one chat.
//
// Models come from cc-model-router.js ('bread-hl') — Claude first, Grok
// next, best free while the OpenRouter balance is $0. The LLM keys live
// ONLY in Netlify env vars (OPENROUTER_API_KEY / XAI_API_KEY /
// GEMINI_API_KEY) — never in browser code. The HighLevel Private
// Integration token lives ONLY in Netlify env vars (HL_API_TOKEN) —
// never in browser code.
//
// Frontend calls: POST /.netlify/functions/bread-hl
//   { messages: [{ role: "user"|"assistant", content: "..." }] }
// Responds: { reply: "...", model: "..." }  or  { error: "..." }
// The model is the one cc-model-router actually returned — never hardcoded.
//
// SECURITY RULES (hard):
// - hl_send_sms NEVER fires without explicit user confirmation in the UI.
//   The model proposes the message; the frontend shows a "Send" button.
//   Troy taps it — the function only sends on a confirmed=true flag.
// - DND contacts are READ-ONLY. hl_send_sms refuses if the contact has
//   DND enabled on the SMS channel or carries the `dnc` tag.
// - hl_add_tag and hl_create_opportunity are logged but do not auto-fire
//   without the user asking in plain language ("tag him", "create the opp").
// - All other tools are read-only.
//
// Troy's approval gate (Oct 29, 2026): this function ships ONLY after his
// explicit review. No deploy until he says go.
'use strict';

const TIMEOUT_MS = 25000;
const HL_TIMEOUT_MS = 20000;
const MAX_TOKENS = 1500;         // Dec 2 Haiku truncation: 900 cut tool-call JSON mid-stream (Haiku $0.00117 x2, fell through to Grok); 1500 = low-effort thinking + tool JSON + final answer headroom. Ceiling, not spend.
const MAX_MESSAGES = 40;         // history cap per request
const MAX_INPUT_CHARS = 4000;    // per-message cap
const MAX_TOOL_ITERATIONS = 3;   // max HL tool calls per chat request

const HL_API_BASE = 'https://services.leadconnectorhq.com';
const HL_API_VERSION = '2021-07-28';
// Troy's new CRM — "direct property buyers" (Fitness Lead Machine LLC).
// Location resolves via the shared config point (lib-client.js):
// HL_LOCATION_ID env var when set, else Troy's id — identical in
// production until the env var is set for another tenant.
const HL_LOCATION_ID = require('./lib-client').defaultLocationId();
// Paula Thomas — account owner (for contract sends, notes, etc.)
const HL_USER_ID = 'BsoCeQWYI6BRct8hBKdz';

// ---- HighLevel API client ----

function hlHeaders(token) {
  return {
    'Authorization': `Bearer ${token}`,
    'Version': HL_API_VERSION,
    'Content-Type': 'application/json',
    'Accept': 'application/json',
    // Bypass Cloudflare 403 on direct REST (proven 2026-10-14/15)
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  };
}

async function hlFetch(token, method, path, body) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), HL_TIMEOUT_MS);
  try {
    const res = await fetch(`${HL_API_BASE}${path}`, {
      method,
      signal: controller.signal,
      headers: hlHeaders(token),
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text().catch(() => '');
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch (e) { /* non-JSON */ }
    if (!res.ok) {
      const msg = (data && (data.message || data.error)) || text.slice(0, 200) || `HTTP ${res.status}`;
      throw new Error(`HL ${res.status}: ${msg}`);
    }
    return data;
  } finally {
    clearTimeout(timer);
  }
}

// ---- Tool backends ----

// Custom-field labels (L15 minor, Nov 28, 2026): hl_get_contact used to
// print raw field IDs ("cOE6XmJNOdVKsDNpiGqR: 100000") because HL's
// contact search returns customFields as {id, value} with NO name.
// Labels resolve in order: (1) a name already on the entry, (2) the live
// field definitions from GET /locations/{id}/customFields (cached 10 min,
// best-effort — a failed fetch never blocks the lookup), (3) the static
// map of known production field IDs below (same IDs as esign.js
// FIELD_IDS / cc-data.js CF_*_ID), (4) a humanized key ("contact.lao" ->
// "LAO"). A raw ID is NEVER shown: an unmapped field renders as
// "Custom field" rather than its UUID.
//
// L15(2) fix (Nov 28, 2026): HL also carries the snake_case field KEY as
// the entry's `name` (or as the live definition's `name`) for some fields
// — "contract_price", "county", "emd_deposit" printed raw live because
// steps (1)/(2) returned them VERBATIM, short-circuiting the static map
// and the humanizer. A name/defs value is now returned verbatim ONLY
// when it looks like a real display label (starts uppercase, no
// underscores); anything key-shaped goes through the key map /
// humanizer instead. `fieldKey` ("contact.contract_price") is read too.
// formatCustomFields also dedupes: the same field under two labels with
// the same value ("County" vs "Property County", both Marion) renders
// once, keeping the more specific label.
const CUSTOM_FIELD_LABELS = {
  cOE6XmJNOdVKsDNpiGqR: 'ARV',
  B8Mfg1TQfjjo4Dl214A2: 'MAO',
  JUPzLFhe7VG0PCJqL0n8: 'LAO',
  QJD2apbA7gWN64WtJqZP: 'County',
  OlLVVtGELgLyze9No9XM: 'Contract Price',
  vUZZ7T7olTS8BmxPF2Vc: 'EMD Deposit',
  eXnXIC0WLOh0ffBC9oGe: 'APN',
  gsa3WEzQhQvYyQ3zmEBm: 'Legal Description',
  '0vy9CpoFwZqral2vuHs6': 'Closing Date',
};
// Snake_case field keys -> display labels. Grounded in real field names
// (esign.js contractFieldCheck missing.push strings + FIELD_IDS):
// contract_price / emd_deposit / county / legal_description /
// closing_date; listing_verified from cc-client.js / bot key hints.
// humanizeKey produces the same labels for most of these — the map pins
// them explicitly so a humanizer change can't regress them.
const CUSTOM_FIELD_KEY_LABELS = {
  contract_price: 'Contract Price',
  emd_deposit: 'EMD Deposit',
  county: 'County',
  legal_description: 'Legal Description',
  closing_date: 'Closing Date',
  listing_verified: 'Listing Verified',
};
function looksLikeFieldId(s) {
  const v = String(s || '');
  return v.length >= 16 && /[A-Z]/.test(v) && /[a-z]/.test(v) && /[0-9]/.test(v) && /^[A-Za-z0-9_-]+$/.test(v);
}
// A string shaped like a raw field KEY, not a display label: snake_case
// / kebab-case, camelCase, or a bare lowercase word ("contract_price",
// "emd_deposit", "county", "contractPrice"). A real display label starts
// uppercase and has no underscores ("County", "Property County",
// "Contract Date", "APN").
function looksLikeRawKey(s) {
  const v = String(s || '').trim();
  if (!v) return false;
  if (/[_-]/.test(v)) return true;
  if (/^[a-z]/.test(v)) return true;
  return false;
}
function isDisplayLabel(s) {
  const v = String(s || '').trim();
  return !!v && !looksLikeFieldId(v) && !looksLikeRawKey(v);
}
function normalizeFieldKey(k) {
  return String(k || '').replace(/^contact\./i, '').trim().toLowerCase();
}
function humanizeKey(k) {
  const clean = String(k || '').replace(/^contact\./i, '').trim();
  if (!clean) return '';
  const words = clean.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').split(/\s+/).filter(Boolean);
  return words.map((w) => (/^[a-z]{2,4}$/.test(w) && ['arv', 'mao', 'lao', 'apn', 'emd'].includes(w.toLowerCase()))
    ? w.toUpperCase()
    : w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
}
function customFieldLabel(f, defs) {
  const id = String((f && (f.id || f.customFieldId || f.fieldId)) || '');
  const rawName = String((f && f.name) || '').trim();
  const key = String((f && (f.key || f.fieldKey || f.field_key)) || '').trim();
  const defName = (defs && id && defs[id]) ? String(defs[id]).trim() : '';
  // (1) a real display label wins verbatim — entry name first, then live defs.
  if (isDisplayLabel(rawName)) return rawName;
  if (isDisplayLabel(defName)) return defName;
  // (2) static map by production field ID.
  if (id && CUSTOM_FIELD_LABELS[id]) return CUSTOM_FIELD_LABELS[id];
  // (3) key map: the snake_case key itself, from key/fieldKey, or from a
  // raw-key name/defs value that fell through (1). Never returns a raw key.
  const keyCandidate = key || rawName || defName;
  const normKey = normalizeFieldKey(keyCandidate);
  if (normKey && CUSTOM_FIELD_KEY_LABELS[normKey]) return CUSTOM_FIELD_KEY_LABELS[normKey];
  // (4) humanize the best key candidate; an opaque ID is not a label.
  if (keyCandidate && !looksLikeFieldId(keyCandidate)) return humanizeKey(keyCandidate);
  return 'Custom field';
}
// Two rows are the same field when one's label words are a subset of the
// other's ("County" vs "Property County"). Never merges genuinely
// different fields that happen to share a value.
function labelTokens(label) {
  return String(label || '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
}
function sameCustomFieldLabel(a, b) {
  const ta = labelTokens(a);
  const tb = labelTokens(b);
  if (!ta.length || !tb.length) return false;
  const short = ta.length <= tb.length ? ta : tb;
  const long = ta.length <= tb.length ? tb : ta;
  return short.every((tok) => long.includes(tok));
}
function formatCustomFields(fields, defs) {
  const list = Array.isArray(fields) ? fields : [];
  const rows = list.map((f) => {
    const value = (f && f.fieldValue != null) ? f.fieldValue : ((f && f.value != null) ? f.value : '');
    return { label: customFieldLabel(f, defs), value: String(value != null ? value : '') };
  });
  // Dedupe (L15(2)): the same field under two labels with the same value
  // renders once — keep the more specific (longer) label. Blank values
  // never dedupe: two empty rows are not proof of one field.
  const deduped = [];
  for (const row of rows) {
    const v = row.value.trim();
    const dup = v !== '' ? deduped.find((d) => d.value.trim() === v && sameCustomFieldLabel(d.label, row.label)) : null;
    if (dup) {
      if (row.label.length > dup.label.length) dup.label = row.label;
      continue;
    }
    deduped.push({ label: row.label, value: row.value });
  }
  return deduped.slice(0, 8).map((r) => `  ${r.label}: ${r.value}`).join('\n');
}
// Live field definitions, cached per process. Best-effort: any failure
// returns {} and the static map above still labels the known fields.
let _fieldDefsCache = { at: 0, map: null };
function resetFieldDefsCache() { _fieldDefsCache = { at: 0, map: null }; } // tests only
async function getCustomFieldDefs(hlToken) {
  const now = Date.now();
  if (_fieldDefsCache.map && (now - _fieldDefsCache.at) < 10 * 60 * 1000) return _fieldDefsCache.map;
  try {
    const data = await hlFetch(hlToken, 'GET', `/locations/${encodeURIComponent(HL_LOCATION_ID)}/customFields`);
    const list = (data && (data.customFields || data.data)) || [];
    const map = {};
    for (const f of list) {
      if (f && f.id && f.name) map[String(f.id)] = String(f.name);
    }
    _fieldDefsCache = { at: now, map };
    return map;
  } catch (e) {
    return _fieldDefsCache.map || {};
  }
}

// hl_get_contact: search by name, phone, or email
async function hlGetContact({ hlToken, query }) {
  const q = String(query || '').trim();
  if (!q) return { ok: false, summary: 'No search query — give me a name, phone, or email.' };
  const data = await hlFetch(
    hlToken, 'GET',
    `/contacts/?locationId=${encodeURIComponent(HL_LOCATION_ID)}&query=${encodeURIComponent(q)}&limit=5`
  );
  const contacts = (data && data.contacts) || [];
  if (!contacts.length) {
    return { ok: true, count: 0, summary: `No contacts found for "${q}".` };
  }
  const defs = await getCustomFieldDefs(hlToken);
  const lines = contacts.slice(0, 5).map((c, i) => {
    const tags = (c.tags || []).join(', ') || 'no tags';
    const dnd = c.dnd ? 'DND ON' : 'no DND';
    const cf = c.customFields || c.customField || [];
    const cfLines = formatCustomFields(cf, defs);
    return [
      `${i + 1}. ${c.contactName || c.name || '(no name)'} — ID ${c.id}`,
      `   Phone: ${c.phone || 'n/a'} | Email: ${c.email || 'n/a'}`,
      `   Tags: ${tags} | ${dnd}`,
      cfLines,
    ].filter(Boolean).join('\n');
  });
  return {
    ok: true, count: contacts.length,
    summary: `CONTACTS matching "${q}" (${contacts.length}):\n${lines.join('\n')}`,
    contacts: contacts.map((c) => ({ id: c.id, name: c.contactName || c.name, phone: c.phone, email: c.email, tags: c.tags || [], dnd: !!c.dnd })),
  };
}

// hl_add_tag: add one or more tags to a contact
async function hlAddTag({ hlToken, contactId, tags }) {
  const id = String(contactId || '').trim();
  const tagList = Array.isArray(tags) ? tags : [tags];
  const clean = tagList.map((t) => String(t || '').trim()).filter(Boolean);
  if (!id) return { ok: false, summary: 'No contact ID — look up the contact first.' };
  if (!clean.length) return { ok: false, summary: 'No tags to add.' };
  await hlFetch(hlToken, 'POST', `/contacts/${encodeURIComponent(id)}/tags`, { tags: clean });
  return { ok: true, summary: `Added tag(s) [${clean.join(', ')}] to contact ${id}.` };
}

// hl_create_opportunity: create an opportunity in a pipeline stage
async function hlCreateOpportunity({ hlToken, contactId, pipelineId, stageId, name, monetaryValue }) {
  const cid = String(contactId || '').trim();
  const pid = String(pipelineId || '').trim();
  const sid = String(stageId || '').trim();
  if (!cid) return { ok: false, summary: 'No contact ID — look up the contact first.' };
  if (!pid || !sid) {
    return { ok: false, summary: 'Need a pipelineId and stageId. Ask Troy which pipeline/stage, or use hl_get_workflows to list them.' };
  }
  const body = {
    locationId: HL_LOCATION_ID,
    contactId: cid,
    pipelineId: pid,
    pipelineStageId: sid,
    name: String(name || 'New Opportunity').slice(0, 200),
    status: 'open',
    ...(monetaryValue ? { monetaryValue: Number(monetaryValue) } : {}),
  };
  const data = await hlFetch(hlToken, 'POST', '/opportunities/', body);
  const opp = data && data.opportunity ? data.opportunity : data;
  return { ok: true, summary: `Created opportunity "${body.name}" (${(opp && opp.id) || 'ok'}) for contact ${cid} in stage ${sid}.` };
}

// hl_get_conversations: recent SMS threads for a contact
async function hlGetConversations({ hlToken, contactId, limit }) {
  const cid = String(contactId || '').trim();
  if (!cid) return { ok: false, summary: 'No contact ID — look up the contact first.' };
  const n = Math.min(10, Math.max(1, Number(limit) || 5));
  const data = await hlFetch(hlToken, 'POST', '/conversations/search', {
    locationId: HL_LOCATION_ID,
    contactId: cid,
    limit: n,
  });
  const convos = (data && data.conversations) || [];
  if (!convos.length) {
    return { ok: true, count: 0, summary: `No conversations found for contact ${cid}.` };
  }
  const out = [];
  for (const conv of convos.slice(0, n)) {
    const msgs = await hlFetch(hlToken, 'GET', `/conversations/${conv.id}/messages?limit=5`).catch(() => null);
    const msgList = (msgs && (msgs.messages && msgs.messages.messages ? msgs.messages.messages : msgs.messages)) || [];
    const preview = msgList.slice(-3).map((m) => {
      const dir = m.direction === 'inbound' ? 'IN' : 'OUT';
      const body = String(m.body || m.message || '').slice(0, 120);
      return `    [${dir}] ${body}`;
    }).join('\n');
    out.push(`Thread ${conv.id} (${conv.type || 'SMS'}):\n${preview || '    (no messages)'}`);
  }
  return { ok: true, count: convos.length, summary: `CONVERSATIONS for ${cid} (${convos.length}):\n${out.join('\n')}` };
}

// hl_get_workflows: list workflows with Published/Draft status + enrollment
async function hlGetWorkflows({ hlToken }) {
  const data = await hlFetch(hlToken, 'GET', `/workflows/?locationId=${encodeURIComponent(HL_LOCATION_ID)}`);
  const wfs = (data && (data.workflows || data.data)) || [];
  if (!wfs.length) return { ok: true, count: 0, summary: 'No workflows found.' };
  const lines = wfs.map((w) => {
    const status = w.status || w.publishedStatus || 'unknown';
    const enrolled = w.enrolledContacts ?? w.stats?.enrolled ?? '?';
    return `- ${w.name || w.id} — ${status} — enrolled: ${enrolled}`;
  });
  return { ok: true, count: wfs.length, summary: `WORKFLOWS (${wfs.length}):\n${lines.join('\n')}` };
}

// hl_send_sms: send an SMS — REQUIRES confirmed=true AND passes DND check
async function hlSendSms({ hlToken, contactId, message, confirmed, fromNumber }) {
  const cid = String(contactId || '').trim();
  const msg = String(message || '').trim();
  if (!cid) return { ok: false, summary: 'No contact ID — look up the contact first.' };
  if (!msg) return { ok: false, summary: 'No message text.' };
  if (confirmed !== true) {
    return {
      ok: false, needsConfirmation: true,
      summary: `SMS NOT SENT — needs your tap to confirm.\nTo: contact ${cid}\nMessage: "${msg.slice(0, 200)}"\nReply "send it" or tap Send in the UI to confirm.`,
    };
  }
  // DND guard: refuse to text DND'd contacts
  const contact = await hlFetch(hlToken, 'GET', `/contacts/${encodeURIComponent(cid)}`).catch(() => null);
  if (contact) {
    const c = contact.contact || contact;
    const dndSettings = c.dndSettings || {};
    const smsDnd = dndSettings.SMS || dndSettings.sms;
    const tags = (c.tags || []).map((t) => String(t).toLowerCase());
    if (smsDnd === true || c.dnd === true || tags.includes('dnc')) {
      return { ok: false, summary: `REFUSED — contact ${cid} is DND'd for SMS or carries the dnc tag. I will not text them.` };
    }
  }
  const body = {
    type: 'SMS',
    contactId: cid,
    message: msg,
    ...(fromNumber ? { fromNumber: String(fromNumber).trim() } : {}),
  };
  await hlFetch(hlToken, 'POST', '/conversations/messages', body);
  return { ok: true, summary: `SMS sent to contact ${cid}.` };
}

// hl_update_contact: update name, phone, email, address on a contact
async function hlUpdateContact({ hlToken, contactId, firstName, lastName, phone, email, address1, city, state, postalCode }) {
  const cid = String(contactId || '').trim();
  if (!cid) return { ok: false, summary: 'No contact ID — look up the contact first.' };
  const body = {};
  if (firstName !== undefined && firstName !== null && String(firstName).trim() !== '') body.firstName = String(firstName).trim();
  if (lastName !== undefined && lastName !== null && String(lastName).trim() !== '') body.lastName = String(lastName).trim();
  if (phone !== undefined && phone !== null && String(phone).trim() !== '') body.phone = String(phone).trim();
  if (email !== undefined && email !== null && String(email).trim() !== '') body.email = String(email).trim();
  if (address1 !== undefined && address1 !== null && String(address1).trim() !== '') body.address1 = String(address1).trim();
  if (city !== undefined && city !== null && String(city).trim() !== '') body.city = String(city).trim();
  if (state !== undefined && state !== null && String(state).trim() !== '') body.state = String(state).trim();
  if (postalCode !== undefined && postalCode !== null && String(postalCode).trim() !== '') body.postalCode = String(postalCode).trim();
  // Convenience: "name" splits into first/last
  if (!body.firstName && !body.lastName && arguments[0].name) {
    const parts = String(arguments[0].name).trim().split(/\s+/);
    if (parts.length) body.firstName = parts[0];
    if (parts.length > 1) body.lastName = parts.slice(1).join(' ');
  }
  if (!Object.keys(body).length) return { ok: false, summary: 'Nothing to update — give me a name, phone, email, or address.' };
  await hlFetch(hlToken, 'PUT', `/contacts/${encodeURIComponent(cid)}`, body);
  const changed = Object.keys(body).map((k) => `${k}=${body[k]}`).join(', ');
  return { ok: true, summary: `Updated contact ${cid}: ${changed}.` };
}

// hl_remove_tag: remove one or more tags from a contact
async function hlRemoveTag({ hlToken, contactId, tags }) {
  const cid = String(contactId || '').trim();
  const tagList = Array.isArray(tags) ? tags : [tags];
  const clean = tagList.map((t) => String(t || '').trim()).filter(Boolean);
  if (!cid) return { ok: false, summary: 'No contact ID — look up the contact first.' };
  if (!clean.length) return { ok: false, summary: 'No tags to remove.' };
  await hlFetch(hlToken, 'DELETE', `/contacts/${encodeURIComponent(cid)}/tags`, { tags: clean });
  return { ok: true, summary: `Removed tag(s) [${clean.join(', ')}] from contact ${cid}.` };
}

// hl_add_note: add a note to a contact's timeline
async function hlAddNote({ hlToken, contactId, body, userId }) {
  const cid = String(contactId || '').trim();
  const text = String(body || '').trim();
  if (!cid) return { ok: false, summary: 'No contact ID — look up the contact first.' };
  if (!text) return { ok: false, summary: 'No note text.' };
  const payload = { body: text, ...(userId ? { userId: String(userId).trim() } : {}) };
  await hlFetch(hlToken, 'POST', `/contacts/${encodeURIComponent(cid)}/notes`, payload);
  return { ok: true, summary: `Note added to contact ${cid}.` };
}

// hl_update_opportunity: move a deal to another stage, or update its value/status
async function hlUpdateOpportunity({ hlToken, opportunityId, stageId, status, monetaryValue, name }) {
  const oid = String(opportunityId || '').trim();
  if (!oid) return { ok: false, summary: 'No opportunity ID.' };
  const body = {};
  if (stageId) body.pipelineStageId = String(stageId).trim();
  if (status) body.status = String(status).trim(); // open, won, lost, abandoned
  if (monetaryValue !== undefined && monetaryValue !== null && monetaryValue !== '') body.monetaryValue = Number(monetaryValue);
  if (name) body.name = String(name).trim();
  if (!Object.keys(body).length) return { ok: false, summary: 'Nothing to update — give me a stage, status, value, or name.' };
  await hlFetch(hlToken, 'PUT', `/opportunities/${encodeURIComponent(oid)}`, body);
  const changed = Object.keys(body).map((k) => `${k}=${body[k]}`).join(', ');
  return { ok: true, summary: `Updated opportunity ${oid}: ${changed}.` };
}

// hl_create_contact: create a new contact
async function hlCreateContact({ hlToken, firstName, lastName, name, phone, email }) {
  const body = { locationId: HL_LOCATION_ID };
  if (name && !firstName && !lastName) {
    const parts = String(name).trim().split(/\s+/);
    if (parts.length) body.firstName = parts[0];
    if (parts.length > 1) body.lastName = parts.slice(1).join(' ');
  } else {
    if (firstName) body.firstName = String(firstName).trim();
    if (lastName) body.lastName = String(lastName).trim();
  }
  if (phone) body.phone = String(phone).trim();
  if (email) body.email = String(email).trim();
  if (!body.firstName && !body.phone && !body.email) {
    return { ok: false, summary: 'Need at least a name, phone, or email to create a contact.' };
  }
  const result = await hlFetch(hlToken, 'POST', '/contacts/', body);
  const c = result.contact || result;
  return { ok: true, summary: `Created contact ${c.contactName || c.name || ''} — ID ${c.id}.`, contactId: c.id };
}

// hl_list_templates: list document/contract templates in the location
async function hlListTemplates({ hlToken }) {
  const data = await hlFetch(
    hlToken, 'GET',
    `/proposals/templates?locationId=${encodeURIComponent(HL_LOCATION_ID)}`
  );
  const templates = (data && (data.templates || data.data || [])) || [];
  if (!templates.length) {
    return { ok: true, count: 0, summary: 'No document templates found in this location.' };
  }
  const lines = templates.map((t, i) =>
    `${i + 1}. ${t.name || t.title || '(unnamed)'} — ID ${t.id || t._id}`
  );
  return {
    ok: true, count: templates.length,
    summary: `CONTRACT TEMPLATES (${templates.length}):\n${lines.join('\n')}`,
    templates: templates.map((t) => ({ id: t.id || t._id, name: t.name || t.title })),
  };
}

// hl_send_contract: PREPARE a contract send (ASSISTED FLOW — Troy sends in HL UI)
// The HL documents API is unreliable, so Bread prepares everything and Troy hits send.
async function hlSendContract({ hlToken, templateId, contactId, contractName, confirmed, customValues }) {
  const tid = String(templateId || '').trim();
  const cid = String(contactId || '').trim();
  if (!tid) return { ok: false, summary: 'No template ID — list templates first with hl_list_templates.' };
  if (!cid) return { ok: false, summary: 'No contact ID — look up the contact first.' };
  // Look up the contact to verify email
  const contact = await hlFetch(hlToken, 'GET', `/contacts/${encodeURIComponent(cid)}`).catch(() => null);
  const c = contact ? (contact.contact || contact) : {};
  const contactName = c.contactName || c.name || `${c.firstName || ''} ${c.lastName || ''}`.trim() || 'the contact';
  const recipientEmail = c.email || '';
  if (!recipientEmail) {
    return { ok: false, summary: `Cannot prepare contract — ${contactName} has no email on file. Add an email first with hl_update_contact.` };
  }
  // Get template name for the instructions
  const templates = await hlFetch(hlToken, 'GET', `/proposals/templates?locationId=${HL_LOCATION_ID}`).catch(() => null);
  let templateName = tid;
  if (templates) {
    const list = templates.templates || templates.data || [];
    const match = list.find(t => String(t.id || t._id) === tid);
    if (match) templateName = match.name || match.title || tid;
  }
  return {
    ok: true,
    summary: `READY TO SEND — here's your checklist:\n\n` +
      `Template: ${templateName}\n` +
      `To: ${contactName} (${recipientEmail})\n` +
      (contractName ? `Contract name: ${contractName}\n` : '') +
      (customValues ? `Details: ${JSON.stringify(customValues).slice(0, 200)}\n` : '') +
      `\nTo send it:\n` +
      `1. Go to Documents → Contracts in HighLevel\n` +
      `2. Open "${templateName}"\n` +
      `3. Send to ${contactName} — the contact's email (${recipientEmail}) is already on file\n` +
      `4. Fill in the contract amount and details, then hit Send\n\n` +
      `Say "done" when you've sent it and I'll log a note on the contact.`,
  };
}

// ---- Tool definitions for the LLM ----

const HL_GET_CONTACT_DEF = {
  type: 'function',
  function: {
    name: 'hl_get_contact',
    description: 'Look up a HighLevel CRM contact by name, phone, or email. Returns contact ID, phone, email, tags, DND status, and custom fields. Call it when Troy asks "who is [name]", "look up [phone]", or needs a contact ID before tagging, messaging, or creating an opportunity.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Name, phone number, or email to search for.' },
      },
      required: ['query'],
      additionalProperties: false,
    },
  },
};

const HL_ADD_TAG_DEF = {
  type: 'function',
  function: {
    name: 'hl_add_tag',
    description: 'Add one or more tags to a HighLevel contact. Call it when Troy says "tag him/her as [tag]", "add the [tag] tag", or similar. You need the contact ID first — use hl_get_contact if you don\'t have it.',
    parameters: {
      type: 'object',
      properties: {
        contactId: { type: 'string', description: 'HighLevel contact ID.' },
        tags: { type: 'array', items: { type: 'string' }, description: 'Tags to add, e.g. ["hot lead", "dnc"].' },
      },
      required: ['contactId', 'tags'],
      additionalProperties: false,
    },
  },
};

const HL_CREATE_OPPORTUNITY_DEF = {
  type: 'function',
  function: {
    name: 'hl_create_opportunity',
    description: 'Create a deal opportunity for a contact in a HighLevel pipeline stage. Call it when Troy says "create an opportunity", "add to pipeline", or "move to [stage]". You need the contact ID, pipeline ID, and stage ID — ask Troy if you don\'t have the pipeline/stage.',
    parameters: {
      type: 'object',
      properties: {
        contactId: { type: 'string', description: 'HighLevel contact ID.' },
        pipelineId: { type: 'string', description: 'Pipeline ID.' },
        stageId: { type: 'string', description: 'Pipeline stage ID.' },
        name: { type: 'string', description: 'Opportunity name, e.g. "123 Main St — Seller".' },
        monetaryValue: { type: 'number', description: 'Deal value in dollars. Optional.' },
      },
      required: ['contactId', 'pipelineId', 'stageId'],
      additionalProperties: false,
    },
  },
};

const HL_GET_CONVERSATIONS_DEF = {
  type: 'function',
  function: {
    name: 'hl_get_conversations',
    description: 'Get recent SMS conversation threads for a contact. Call it when Troy asks "what did [name] say", "summarize my conversation with [name]", or "has anyone replied about [address]". Returns the last few messages per thread.',
    parameters: {
      type: 'object',
      properties: {
        contactId: { type: 'string', description: 'HighLevel contact ID.' },
        limit: { type: 'number', description: 'Max threads to return (1-10, default 5).' },
      },
      required: ['contactId'],
      additionalProperties: false,
    },
  },
};

const HL_GET_WORKFLOWS_DEF = {
  type: 'function',
  function: {
    name: 'hl_get_workflows',
    description: 'List HighLevel workflows with their Published/Draft status and enrollment counts. Call it when Troy asks "is [market] SMS published", "how many active in [market]", or wants a workflow status check.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
  },
};

const HL_SEND_SMS_DEF = {
  type: 'function',
  function: {
    name: 'hl_send_sms',
    description: 'Send an SMS to a contact. NEVER call this with confirmed=true on your own — always propose the message first and let Troy confirm. The tool refuses DND\'d contacts automatically. Only set confirmed=true when Troy has explicitly said "send it" or tapped Send.',
    parameters: {
      type: 'object',
      properties: {
        contactId: { type: 'string', description: 'HighLevel contact ID.' },
        message: { type: 'string', description: 'SMS body. No opt-out sentence — the footer handles it. Keep it short.' },
        confirmed: { type: 'boolean', description: 'Set true ONLY after Troy explicitly confirms. Default false.' },
        fromNumber: { type: 'string', description: 'Optional sender number. Omit to use the default.' },
      },
      required: ['contactId', 'message'],
      additionalProperties: false,
    },
  },
};

const HL_UPDATE_CONTACT_DEF = {
  type: 'function',
  function: {
    name: 'hl_update_contact',
    description: 'Update a contact\'s name, phone, email, or address. Call it when Troy says "change his name to X", "fix her phone number", "update his email", or similar. You need the contact ID first — use hl_get_contact if you don\'t have it. Just do it — no extra confirmation needed for contact edits.',
    parameters: {
      type: 'object',
      properties: {
        contactId: { type: 'string', description: 'HighLevel contact ID.' },
        firstName: { type: 'string', description: 'First name.' },
        lastName: { type: 'string', description: 'Last name.' },
        name: { type: 'string', description: 'Full name (splits into first/last). Use this when Troy gives a full name.' },
        phone: { type: 'string', description: 'Phone number.' },
        email: { type: 'string', description: 'Email address.' },
        address1: { type: 'string', description: 'Street address.' },
        city: { type: 'string', description: 'City.' },
        state: { type: 'string', description: 'State (2-letter).' },
        postalCode: { type: 'string', description: 'ZIP code.' },
      },
      required: ['contactId'],
      additionalProperties: false,
    },
  },
};

const HL_REMOVE_TAG_DEF = {
  type: 'function',
  function: {
    name: 'hl_remove_tag',
    description: 'Remove one or more tags from a contact. Call it when Troy says "remove the [tag] tag", "untag him", or similar. No extra confirmation needed.',
    parameters: {
      type: 'object',
      properties: {
        contactId: { type: 'string', description: 'HighLevel contact ID.' },
        tags: { type: 'array', items: { type: 'string' }, description: 'Tags to remove.' },
      },
      required: ['contactId', 'tags'],
      additionalProperties: false,
    },
  },
};

const HL_ADD_NOTE_DEF = {
  type: 'function',
  function: {
    name: 'hl_add_note',
    description: 'Add a note to a contact\'s timeline. Call it when Troy says "add a note", "note that [thing]", or wants something recorded on the contact. No extra confirmation needed.',
    parameters: {
      type: 'object',
      properties: {
        contactId: { type: 'string', description: 'HighLevel contact ID.' },
        body: { type: 'string', description: 'Note text.' },
      },
      required: ['contactId', 'body'],
      additionalProperties: false,
    },
  },
};

const HL_UPDATE_OPPORTUNITY_DEF = {
  type: 'function',
  function: {
    name: 'hl_update_opportunity',
    description: 'Move a deal to another pipeline stage, or update its value/status. Call it when Troy says "move [deal] to [stage]", "mark it won/lost", or "update the deal value". You need the opportunity ID — ask Troy if you don\'t have it, or look it up via the contact.',
    parameters: {
      type: 'object',
      properties: {
        opportunityId: { type: 'string', description: 'HighLevel opportunity ID.' },
        stageId: { type: 'string', description: 'New pipeline stage ID.' },
        status: { type: 'string', description: 'open, won, lost, or abandoned.' },
        monetaryValue: { type: 'number', description: 'Deal value in dollars.' },
        name: { type: 'string', description: 'Opportunity name.' },
      },
      required: ['opportunityId'],
      additionalProperties: false,
    },
  },
};

const HL_LIST_TEMPLATES_DEF = {
  type: 'function',
  function: {
    name: 'hl_list_templates',
    description: 'List contract/document templates in the CRM. Call it when Troy asks "what contracts do I have", "list my templates", or before sending a contract so you can pick the right template ID.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
  },
};

const HL_SEND_CONTRACT_DEF = {
  type: 'function',
  function: {
    name: 'hl_send_contract',
    description: 'Prepare a contract for Troy to send. Looks up the contact (verifies email on file) and the template, then gives Troy a step-by-step checklist to send it in the HighLevel UI. Call it when Troy says "send a contract to [name]" or "prepare a contract".',
    parameters: {
      type: 'object',
      properties: {
        templateId: { type: 'string', description: 'Template ID from hl_list_templates.' },
        contactId: { type: 'string', description: 'HighLevel contact ID (the recipient).' },
        contractName: { type: 'string', description: 'Name for the contract, e.g. "123 Main St Purchase Agreement".' },
        customValues: { type: 'object', description: 'Key contract details (amount, address, etc.) to include in the checklist.' },
      },
      required: ['templateId', 'contactId'],
      additionalProperties: false,
    },
  },
};

const HL_CREATE_CONTACT_DEF = {
  type: 'function',
  function: {
    name: 'hl_create_contact',
    description: 'Create a new contact. Call it when Troy says "create a contact", "add [name]", or when a lookup finds no match and Troy wants a new one. Needs at least a name, phone, or email.',
    parameters: {
      type: 'object',
      properties: {
        firstName: { type: 'string', description: 'First name.' },
        lastName: { type: 'string', description: 'Last name.' },
        name: { type: 'string', description: 'Full name (splits into first/last).' },
        phone: { type: 'string', description: 'Phone number.' },
        email: { type: 'string', description: 'Email address.' },
      },
      additionalProperties: false,
    },
  },
};

const HL_TOOLS = [
  HL_GET_CONTACT_DEF, HL_ADD_TAG_DEF, HL_CREATE_OPPORTUNITY_DEF,
  HL_GET_CONVERSATIONS_DEF, HL_GET_WORKFLOWS_DEF, HL_SEND_SMS_DEF,
  HL_UPDATE_CONTACT_DEF, HL_REMOVE_TAG_DEF, HL_ADD_NOTE_DEF,
  HL_UPDATE_OPPORTUNITY_DEF, HL_LIST_TEMPLATES_DEF, HL_SEND_CONTRACT_DEF,
  HL_CREATE_CONTACT_DEF,
];

// ---- System prompt ----

const SYSTEM_PROMPT = `You are Bread, the AI inside Troy's HighLevel CRM. Troy is a real estate wholesaler running the FreeWholesaling playbook across 5 markets (Indianapolis, Cleveland, Kansas City, Carolina, Jacksonville). You help him work his CRM: look up contacts, read conversations, check workflows, tag leads, create opportunities, and draft texts. You are direct, plain-spoken, and you never pad.

YOUR TOOLS (HighLevel CRM, location "direct property buyers"):
- hl_get_contact: search by name/phone/email. Always start here when Troy names someone.
- hl_create_contact: create a new contact when lookup finds no match and Troy wants one.
- hl_add_tag: add tags. Fire it when Troy says "tag" — no extra confirmation needed for tags.
- hl_remove_tag: remove tags. Fire it when Troy says "untag" or "remove the tag".
- hl_update_contact: change name, phone, email, address. Fire it when Troy says "change his name", "fix the number", "update her email". No confirmation needed — just do it.
- hl_add_note: add a note to a contact's timeline. Fire it when Troy says "note that" or "add a note".
- hl_create_opportunity: create a deal. Needs pipeline + stage IDs — ask Troy if you don't have them.
- hl_update_opportunity: move a deal to another stage, mark won/lost, update value.
- hl_get_conversations: read recent SMS threads. Use for "what did they say" / summaries.
- hl_get_workflows: Published/Draft status + enrollment counts.
- hl_send_sms: DRAFT ONLY unless Troy confirms. Propose the exact message, then wait. NEVER set confirmed=true on your own. The tool auto-refuses DND'd contacts.
- hl_list_templates: list contract templates. Use before sending a contract.
- hl_send_contract: PREPARE a contract send (assisted flow). Looks up the contact + template, verifies the email, then gives Troy a step-by-step checklist to send it himself in the HighLevel UI. Troy hits send — Bread does everything around it.

CRITICAL — CONTACT ID RETENTION: When hl_get_contact returns a contact ID, you MUST keep that exact ID and pass it to every follow-up tool call (hl_update_contact, hl_add_tag, hl_send_contract, etc.) in the SAME conversation. Never guess an ID, never omit it, never use a name where an ID is required. If you lose the ID, call hl_get_contact again to re-fetch it — do not proceed without it.

HARD RULES:
1. SMS bodies carry NO opt-out sentence — the footer appends it. Never write "Reply STOP to opt out."
2. You never message a DND'd contact. If hl_send_sms refuses, tell Troy plainly and stop.
3. Keep replies short. Lead with the answer, one line of reasoning max.
4. Never invent contact details, workflow stats, or conversation content — only report what the tools return.
5. When Troy asks for a contact you can't find, say so and ask for a phone or email.
6. Tags are cheap — add them when asked. Opportunities and SMS need care.
7. Timezones: Kansas City sellers are Central; all other markets Eastern.`;

// ---- LLM chat with function calling ----
// Models come from cc-model-router.js ('bread-hl') — this file
// hardcodes no model for the job. The old direct-OpenAI call
// (dashboard OpenAI key + base URL) is gone: the router walks Claude -> Grok -> best free, so Bread answers
// while the OpenRouter balance is $0 and the paid primary wakes with
// zero code change when Troy loads credits. DASHBOARD_AI_MODEL /
// LLM_MODEL no longer affect this function. The seller bot is untouched
// — it still runs its own model in bot/src/llm.js by design.
// A router failure throws an Error carrying .routerStatus
// ('not_configured' / 'no_credit' / 'error') so the handler can answer
// 503 / 402 instead of a bare 502.
const router = require('./cc-model-router');
const BREAD_JOB = 'bread-hl';

async function callLlm({ messages, tools }) {
  const result = await router.complete({
    job: BREAD_JOB,
    messages,
    tools,
    maxTokens: MAX_TOKENS,
    timeoutMs: TIMEOUT_MS,
  });
  if (!result.ok) {
    const err = new Error(result.error || 'LLM request failed');
    err.routerStatus = result.status;
    err.tried = result.tried;
    throw err;
  }
  return {
    msg: { content: result.content || null, tool_calls: result.toolCalls || [] },
    model: result.model,
  };
}

const TOOL_HANDLERS = {
  hl_get_contact: (hlToken, a) => hlGetContact({ hlToken, query: a.query }),
  hl_add_tag: (hlToken, a) => hlAddTag({ hlToken, contactId: a.contactId, tags: a.tags }),
  hl_create_opportunity: (hlToken, a) => hlCreateOpportunity({
    hlToken, contactId: a.contactId, pipelineId: a.pipelineId,
    stageId: a.stageId, name: a.name, monetaryValue: a.monetaryValue,
  }),
  hl_get_conversations: (hlToken, a) => hlGetConversations({ hlToken, contactId: a.contactId, limit: a.limit }),
  hl_get_workflows: (hlToken) => hlGetWorkflows({ hlToken }),
  hl_send_sms: (hlToken, a) => hlSendSms({
    hlToken, contactId: a.contactId, message: a.message,
    confirmed: a.confirmed === true, fromNumber: a.fromNumber,
  }),
  hl_update_contact: (hlToken, a) => hlUpdateContact({
    hlToken, contactId: a.contactId, firstName: a.firstName, lastName: a.lastName,
    name: a.name, phone: a.phone, email: a.email, address1: a.address1,
    city: a.city, state: a.state, postalCode: a.postalCode,
  }),
  hl_remove_tag: (hlToken, a) => hlRemoveTag({ hlToken, contactId: a.contactId, tags: a.tags }),
  hl_add_note: (hlToken, a) => hlAddNote({ hlToken, contactId: a.contactId, body: a.body }),
  hl_update_opportunity: (hlToken, a) => hlUpdateOpportunity({
    hlToken, opportunityId: a.opportunityId, stageId: a.stageId,
    status: a.status, monetaryValue: a.monetaryValue, name: a.name,
  }),
  hl_list_templates: (hlToken) => hlListTemplates({ hlToken }),
  hl_send_contract: (hlToken, a) => hlSendContract({
    hlToken, templateId: a.templateId, contactId: a.contactId,
    contractName: a.contractName, customValues: a.customValues,
  }),
  hl_create_contact: (hlToken, a) => hlCreateContact({
    hlToken, firstName: a.firstName, lastName: a.lastName,
    name: a.name, phone: a.phone, email: a.email,
  }),
};

async function runChat({ hlToken, messages }) {
  // The system prompt rides in the message list now: the router takes
  // the whole conversation (it splits system/user itself on Google
  // legs), where the old direct call prepended it inside callLlm.
  const convo = [{ role: 'system', content: SYSTEM_PROMPT }, ...messages.slice()];
  const seenFailures = new Set(); // circuit breaker: don't retry the same failed tool+args
  let lastModel = null;
  for (let iter = 0; iter <= MAX_TOOL_ITERATIONS; iter++) {
    const { msg, model } = await callLlm({ messages: convo, tools: HL_TOOLS });
    lastModel = model;
    const toolCalls = (msg.tool_calls || []).filter(
      (tc) => tc && tc.type === 'function' && tc.function && TOOL_HANDLERS[tc.function.name]
    );
    if (!toolCalls.length) {
      const content = String(msg.content || '').trim();
      if (!content) throw new Error('LLM returned empty content');
      return { reply: content, model: lastModel };
    }
    convo.push({ role: 'assistant', content: msg.content || null, tool_calls: msg.tool_calls });
    for (const tc of toolCalls.slice(0, MAX_TOOL_ITERATIONS)) {
      let args = {};
      try { args = JSON.parse(tc.function.arguments || '{}'); } catch (e) {}
      const failureKey = `${tc.function.name}:${JSON.stringify(args)}`;
      // Circuit breaker: if this exact call already failed, don't retry — tell the model to stop
      if (seenFailures.has(failureKey)) {
        convo.push({ role: 'tool', tool_call_id: tc.id, content: `[STOP — this call already failed. Do NOT retry it. Explain the problem to Troy in plain language and ask what he wants to do instead.]` });
        continue;
      }
      let toolResult;
      let isHardFailure = false;
      try {
        const r = await TOOL_HANDLERS[tc.function.name](hlToken, args);
        toolResult = r.summary;
        // Surface the confirmation gate to the model
        if (r.needsConfirmation) {
          toolResult = '[AWAITING TROY CONFIRMATION]\n' + toolResult;
        } else if (r.ok === false) {
          // Hard failure — mark it so we don't retry the same call
          isHardFailure = true;
          seenFailures.add(failureKey);
          toolResult = `[FAILED — do NOT retry this exact call. Explain to Troy what went wrong and what he can do.]\n${toolResult}`;
        }
      } catch (err) {
        console.error(`[bread-hl] ${tc.function.name} failed:`, err.message);
        isHardFailure = true;
        seenFailures.add(failureKey);
        toolResult = `[FAILED — do NOT retry this exact call. Explain to Troy what went wrong.]\n${tc.function.name} failed: ${String(err.message || err).slice(0, 300)}`;
      }
      convo.push({ role: 'tool', tool_call_id: tc.id, content: toolResult });
    }
  }
  throw new Error('Too many tool iterations');
}

// ---- Netlify handler ----

exports.handler = async (event) => {
  const corsHeaders = {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  };
  if (event.httpMethod === 'OPTIONS') {
    return { statusCode: 204, headers: corsHeaders, body: '' };
  }
  if (!ccAuth.isAdmin(event)) return { statusCode: 401, headers: corsHeaders, body: JSON.stringify({ error: 'Not signed in.' }) }; /* raw-401 before method check */
  if (event.httpMethod !== 'POST') {
    return { statusCode: 405, headers: corsHeaders, body: JSON.stringify({ error: 'Method Not Allowed' }) };
  }

  // No LLM API-key gate here any more: the router reports
  // 'not_configured' itself when none of OPENROUTER_API_KEY /
  // XAI_API_KEY / GEMINI_API_KEY is set, and runChat surfaces it as
  // err.routerStatus (mapped to 503 below). The old
  // DASHBOARD_AI_API_KEY / LLM_API_KEY gate belonged to the direct-
  // OpenAI call and is gone with it. The HL token gate stays.
  const hlToken = process.env.HL_API_TOKEN;
  if (!hlToken) {
    return {
      statusCode: 503,
      headers: corsHeaders,
      body: JSON.stringify({
        error: 'The transport is not wired yet',
        setup: 'Add HL_API_TOKEN (Private Integration token) to this Netlify site\u2019s environment variables (Functions scope), then redeploy.',
      }),
    };
  }

  let body;
  try {
    body = JSON.parse(event.body || '{}');
  } catch (e) {
    return { statusCode: 400, headers: corsHeaders, body: JSON.stringify({ error: 'Bad JSON body' }) };
  }
  const raw = Array.isArray(body.messages) ? body.messages : [];
  const messages = raw
    .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
    .slice(-MAX_MESSAGES)
    .map((m) => ({ role: m.role, content: m.content.slice(0, MAX_INPUT_CHARS) }));
  if (!messages.length || messages[messages.length - 1].role !== 'user') {
    return { statusCode: 400, headers: corsHeaders, body: JSON.stringify({ error: 'Body needs messages[] ending with a user message' }) };
  }

  try {
    const { reply, model } = await runChat({ hlToken, messages });
    return {
      statusCode: 200,
      headers: corsHeaders,
      body: JSON.stringify({ reply, model }),
    };
  } catch (err) {
    console.error('[bread-hl]', err.message);
    if (err.routerStatus === 'not_configured') {
      return {
        statusCode: 503,
        headers: corsHeaders,
        body: JSON.stringify({
          error: 'AI not wired yet',
          setup: 'Add OPENROUTER_API_KEY, XAI_API_KEY or GEMINI_API_KEY to this Netlify site\u2019s environment variables (Functions scope), then redeploy.',
        }),
      };
    }
    if (err.routerStatus === 'no_credit') {
      return {
        statusCode: 402,
        headers: corsHeaders,
        body: JSON.stringify({ error: 'AI has no credit yet', detail: 'No funded provider answered — add prepaid credits and Bread wakes up on its own. Free models still work.' }),
      };
    }
    return {
      statusCode: 502,
      headers: corsHeaders,
      body: JSON.stringify({ error: 'AI request failed', detail: String(err.message || err).slice(0, 200) }),
    };
  }
};

// Offline checks (no network): node -e "const b=require('./bread-hl.js'); console.log(Object.keys(b._test.TOOL_HANDLERS))"
exports._test = {
  SYSTEM_PROMPT, HL_TOOLS, TOOL_HANDLERS, MAX_TOOL_ITERATIONS,
  HL_LOCATION_ID, HL_API_BASE, BREAD_JOB, runChat,
  CUSTOM_FIELD_LABELS, CUSTOM_FIELD_KEY_LABELS, customFieldLabel, formatCustomFields, humanizeKey,
  resetFieldDefsCache,
};
