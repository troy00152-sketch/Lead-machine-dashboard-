// netlify/functions/contract-fields.js — manual contract fields (Dec 1, 2026).
// Pure helpers for Troy's manual contract send: editable APN / legal
// description / price / EMD / county / closing date, typed by hand on the
// contact detail and on the conversation side panel, exactly like the
// HighLevel contact panel — plus the legal-description read-back gate.
//
// STATUS: NEW module, created Dec 1 for Mission C. NOT wired into
// esign.js / cc-enroll-api.js / any page yet — the wiring is patch blocks
// in ~/workspace/cc-finish/manual-contract-fields-patch-dec1.md, applied
// by the coordinator after the browser finding lands. Nothing here sends
// anything, touches HighLevel, or touches Blobs: every function is pure
// (input in, result out) so the fixture suite can test it with no live
// calls, no sends, no money.
//
// Field ids are the production HighLevel custom-field ids — verified
// live Dec 1, 2026 via HL get-custom-fields (27 contact fields):
// APN eXnXIC0WLOh0ffBC9oGe, Legal gsa3WEzQhQvYyQ3zmEBm, ARV
// cOE6XmJNOdVKsDNpiGqR, MAO B8Mfg1TQfjjo4Dl214A2, LAO
// JUPzLFhe7VG0PCJqL0n8 — and cross-checked against esign.js FIELD_IDS
// and cc-client.js ARV/MAO/LAO ids. Never invent an id.
'use strict';

const FIELD_IDS = {
  county: 'QJD2apbA7gWN64WtJqZP',
  contractPrice: 'OlLVVtGELgLyze9No9XM',
  emd: 'vUZZ7T7olTS8BmxPF2Vc',
  apn: 'eXnXIC0WLOh0ffBC9oGe',
  legal: 'gsa3WEzQhQvYyQ3zmEBm',
  closingDate: '0vy9CpoFwZqral2vuHs6',
  arv: 'cOE6XmJNOdVKsDNpiGqR',
  mao: 'B8Mfg1TQfjjo4Dl214A2',
  lao: 'JUPzLFhe7VG0PCJqL0n8',
  contractDate: 'ITha2Bx80vDnyOfs6jY3',
  propertyCounty: 'mtvnoCmqGw4Q7pjLV80z',
  // Buyer side — Assignment Agreement TO BUYER (same live list):
  assigneeName: 'J7UF9hiYmuyjy0VBL5kV',
  assigneeEmd: 'flDpvrIrhY87VntSevoQ',
  assigneeTotalPrice: 'ohVn4ZxSx7sAKL8NLrma',
  assignmentFee: 'OzXe3Ro49hgbRsYmOsyP',
};

// The six hand-typed contract inputs, in the order HighLevel shows them
// on the contact panel. `key` is the form/envelope key; `hlKey` is the
// snake_case name contractFieldCheck reports when one is missing;
// `max` is the same cap esign.js cleanStr applies to that value.
const CONTRACT_FIELD_DEFS = [
  { key: 'contractPrice', hlKey: 'contract_price', label: 'Contract Price', fieldId: FIELD_IDS.contractPrice, max: 32, kind: 'money' },
  { key: 'emd', hlKey: 'emd_deposit', label: 'EMD Deposit', fieldId: FIELD_IDS.emd, max: 32, kind: 'money' },
  { key: 'apn', hlKey: 'APN', label: 'APN', fieldId: FIELD_IDS.apn, max: 64, kind: 'text' },
  { key: 'legal', hlKey: 'legal_description', label: 'Legal Description', fieldId: FIELD_IDS.legal, max: 500, kind: 'text' },
  { key: 'county', hlKey: 'county', label: 'County', fieldId: FIELD_IDS.county, max: 100, kind: 'text' },
  { key: 'closingDate', hlKey: 'closing_date', label: 'Closing Date', fieldId: FIELD_IDS.closingDate, max: 40, kind: 'date' },
];

// Pricing trio — shown + editable on the contact detail and the side
// panel (browser check Dec 1: MISSING from the detail today), and shown
// for reference on the manual send form. They are NOT contract-document
// fields: they never go into the template send, they price the deal.
// HL ids verified live Dec 1 (MONETORY, contact.arv/mao/lao) and match
// cc-client.js ARV_FIELD_ID / MAO_FIELD_ID / LAO_FIELD_ID.
const PRICING_FIELD_DEFS = [
  { key: 'arv', hlKey: 'arv', label: 'ARV', fieldId: FIELD_IDS.arv, max: 32, kind: 'money' },
  { key: 'mao', hlKey: 'mao', label: 'MAO', fieldId: FIELD_IDS.mao, max: 32, kind: 'money' },
  { key: 'lao', hlKey: 'lao', label: 'LAO', fieldId: FIELD_IDS.lao, max: 32, kind: 'money' },
];

// Buyer side — Assignment Agreement TO BUYER. Same HL contact record
// carries the assignee fields (verified live Dec 1 in the 27-field
// list). The assignment send form types these by hand exactly like the
// seller-side contract fields. Which contact record carries them for a
// given deal (seller contact vs buyer contact) is an OPEN question for
// the coordinator/browser check — the patch does not guess; the form
// reads them from the same contact the sheet opened for.
const ASSIGNEE_FIELD_DEFS = [
  { key: 'assigneeName', hlKey: 'assignee_name', label: 'Assignee Name', fieldId: FIELD_IDS.assigneeName, max: 200, kind: 'text' },
  { key: 'assigneeEmd', hlKey: 'assignee_emd', label: 'Assignee EMD', fieldId: FIELD_IDS.assigneeEmd, max: 32, kind: 'money' },
  { key: 'assigneeTotalPrice', hlKey: 'assignee_total_price', label: 'Assignee Total Price', fieldId: FIELD_IDS.assigneeTotalPrice, max: 32, kind: 'money' },
  { key: 'assignmentFee', hlKey: 'assignment_fee', label: 'Assignment Fee', fieldId: FIELD_IDS.assignmentFee, max: 32, kind: 'money' },
];

// The manual Send Contract form, in display order: the six document
// fields Troy types by hand (pre-filled from the record), then the
// pricing trio for reference (editable on the record, shown here so he
// prices against the same numbers — never sent into the document).
// Contract Date is shown read-only from the record when present.
const SEND_CONTRACT_FORM_FIELDS = [
  'contractPrice', 'emd', 'apn', 'legal', 'county', 'closingDate',
  'arv', 'mao', 'lao',
];

// Normalize the pricing trio (same money rule as contract fields).
function normalizePricingFields(input) {
  const src = input || {};
  const fields = {};
  const errors = [];
  for (const def of PRICING_FIELD_DEFS) {
    const raw = src[def.key];
    if (raw == null || String(raw).trim() === '') { fields[def.key] = ''; continue; }
    const digits = String(raw).replace(/[$,\s]/g, '');
    if (!/^\d+(\.\d{1,2})?$/.test(digits)) { errors.push(def.key + ' is not a number'); fields[def.key] = ''; continue; }
    fields[def.key] = digits;
  }
  return { fields, errors };
}

// Normalize the buyer-side assignee fields (same rules as above).
function normalizeAssigneeFields(input) {
  const src = input || {};
  const fields = {};
  const errors = [];
  for (const def of ASSIGNEE_FIELD_DEFS) {
    const raw = src[def.key];
    if (raw == null || String(raw).trim() === '') { fields[def.key] = ''; continue; }
    if (def.kind === 'money') {
      const digits = String(raw).replace(/[$,\s]/g, '');
      if (!/^\d+(\.\d{1,2})?$/.test(digits)) { errors.push(def.key + ' is not a number'); fields[def.key] = ''; continue; }
      fields[def.key] = digits;
    } else {
      fields[def.key] = cleanStr(raw, def.max);
    }
  }
  return { fields, errors };
}

function cleanStr(v, max) {
  const s = String(v == null ? '' : v).trim();
  return max && s.length > max ? s.slice(0, max) : s;
}

// A stored HL date that is NOT YYYY-MM-DD: HighLevel stores Closing
// Date / Contract Date as display strings ("January 15, 2027",
// "November 17, 2026" — verified live Dec 1 on a real contact).
// Never reformat or re-validate a stored display date: pass it through
// verbatim and report it, so the drawer shows exactly what HL holds.
// Only a NEWLY TYPED value must be YYYY-MM-DD.
const STORED_DISPLAY_DATE_RE = /^[A-Za-z]+ \d{1,2}, \d{4}$/;
function isStoredDisplayDate(s) { return STORED_DISPLAY_DATE_RE.test(String(s || '').trim()); }

// Normalize hand-typed contract fields. Money strips $ / commas / spaces
// (a price of "$60,000" stores as "60000", the shape contractFieldCheck
// validates); dates must be YYYY-MM-DD and are never guessed — EXCEPT a
// stored HL display date, which passes through verbatim (see above);
// text is trimmed and capped. Returns { fields, errors[],
// storedDisplayDates[] } — errors name the field, never silently fix it.
function normalizeContractFields(input) {
  const src = input || {};
  const fields = {};
  const errors = [];
  const storedDisplayDates = [];
  for (const def of CONTRACT_FIELD_DEFS) {
    const raw = src[def.key];
    if (raw == null || String(raw).trim() === '') { fields[def.key] = ''; continue; }
    if (def.kind === 'money') {
      const digits = String(raw).replace(/[$,\s]/g, '');
      if (!/^\d+(\.\d{1,2})?$/.test(digits)) { errors.push(def.key + ' is not a number'); fields[def.key] = ''; continue; }
      fields[def.key] = digits;
    } else if (def.kind === 'date') {
      const d = cleanStr(raw, 40);
      if (/^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(new Date(d + 'T12:00:00Z').getTime())) {
        fields[def.key] = d;
      } else if (isStoredDisplayDate(d)) {
        fields[def.key] = d; // stored HL display date — verbatim, never reformatted
        storedDisplayDates.push(def.key);
      } else {
        errors.push(def.key + ' is not a valid date (use YYYY-MM-DD)'); fields[def.key] = ''; continue;
      }
    } else {
      fields[def.key] = cleanStr(raw, def.max);
    }
  }
  return { fields, errors, storedDisplayDates };
}

// Which required contract inputs are still missing. Mirrors the
// missing.push strings in esign.js contractFieldCheck so the panel and
// the server name a missing field the same way. closingDate may be
// supplied as contractDate (closing = contract date + 30 days) — pass
// opts.contractDate to excuse a blank closing date the same way the
// server does.
function contractFieldsMissing(fields, opts) {
  const f = fields || {};
  const o = opts || {};
  const missing = [];
  if (!f.contractPrice) missing.push('contract_price');
  else if (!/^\d+(\.\d{1,2})?$/.test(String(f.contractPrice).replace(/[$,\s]/g, ''))) missing.push('contract_price (not a number)');
  if (!f.emd) missing.push('emd_deposit');
  if (!f.apn) missing.push('APN');
  if (!f.legal) missing.push('legal_description');
  if (!f.county) missing.push('county');
  if (!f.closingDate && !o.contractDate) missing.push('closing_date (or a contract date so it can be computed as contract date + 30 days)');
  return missing;
}

// Combined legal text, same rule as esign.js buildLegalDescription:
// "[APN] ([legal description])", never doubled when the stored text
// already starts with the APN. Empty when either half is missing —
// a half-built legal line is never rendered.
function buildLegalDescription(apn, legal) {
  const a = cleanStr(apn, 64);
  const l = cleanStr(legal, 500);
  if (!a || !l) return '';
  if (l.startsWith(a)) return l;
  return a + ' (' + l + ')';
}

function normForMatch(s) {
  return String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();
}

// ---- Legal-description read-back (the Nov 17 hard lock, as code) ----
// After the draft is created, the created document is read back from
// HighLevel and the legal text must be PROVEN rendered in it. The HL
// document projection exposes fillableFields (Text/Date only — the API
// never exposes signature fields, verified Nov 11); a Text field's
// `value`/`fieldValue` is the merged value when HL exposes one.
// verifyLegalRendered scans every text-type fillable field value for
// the legal text (raw, combined "[APN] (legal)", or APN alone):
//   verified        — a text value contains the legal text: PROVEN.
//   mismatch        — text values ARE exposed and none contains the
//                     legal text or the APN: the draft does not show
//                     it; the send stays blocked.
//   no-values       — fillableFields exist but carry no values at all:
//                     the API cannot prove rendering; the send needs
//                     Troy's explicit in-sheet confirmation that he
//                     saw the legal text on the draft in HighLevel
//                     (same advisory pattern as the signature check).
//   no-fields       — the draft came back with no fillableFields:
//                     nothing to check against; treated like
//                     no-values, never like proof.
//   missing-legal   — no legal text was supplied at all; nothing to
//                     verify and the send is blocked upstream.
// `doc` is the raw HL document object (draft from the list read-back).
// Never throws on a malformed doc — an unreadable doc is no-values.
function verifyLegalRendered(doc, legalRaw, apn) {
  const legal = cleanStr(legalRaw, 500);
  const combined = buildLegalDescription(apn, legal);
  if (!legal) return { verified: false, mode: 'missing-legal', detail: 'No legal description was supplied — nothing to verify.', checkedFields: 0 };
  let fields = [];
  try { fields = (doc && Array.isArray(doc.fillableFields)) ? doc.fillableFields : []; } catch (e) { fields = []; }
  if (!fields.length) {
    return { verified: false, mode: 'no-fields', detail: 'The created document came back with no fillable fields, so the legal description could not be checked against it.', checkedFields: 0 };
  }
  const needles = [normForMatch(legal), normForMatch(combined)].filter(Boolean);
  const apnNeedle = normForMatch(apn);
  let checkedFields = 0;
  let sawAnyValue = false;
  for (const f of fields) {
    if (!f) continue;
    const type = String((f.type || '')).toLowerCase();
    const fid = String((f.fieldId || '')).toLowerCase();
    if (type && !/text/i.test(type) && !/sign|date/i.test(fid)) continue;
    if (/sign/i.test(type) || /sign/i.test(fid)) continue; // signature slots carry no merged text
    const val = (f.fieldValue != null ? f.fieldValue : (f.value != null ? f.value : ''));
    const v = normForMatch(val);
    if (!v) continue;
    sawAnyValue = true;
    checkedFields++;
    if (needles.some((n) => n && v.indexOf(n) !== -1)) {
      return { verified: true, mode: 'verified', detail: 'Legal description found rendered in the created document.', checkedFields };
    }
    if (apnNeedle && v.indexOf(apnNeedle) !== -1) {
      return { verified: true, mode: 'verified', detail: 'APN found rendered in the created document.', checkedFields };
    }
  }
  if (!sawAnyValue) {
    return { verified: false, mode: 'no-values', detail: 'The created document lists fillable fields but HighLevel exposed no field values, so rendering could not be proven from the API.', checkedFields: 0 };
  }
  return { verified: false, mode: 'mismatch', detail: 'The created document exposes ' + checkedFields + ' text field value(s) and none contains the legal description or the APN.', checkedFields };
}

// ---- Send gate: legal proof is required before any contract goes out ----
// envelope.legalVerified is the mode verifyLegalRendered returned at
// prepare ('verified' | 'mismatch' | 'no-values' | 'no-fields' |
// 'missing-legal'). The send is allowed only when the legal text was
// PROVEN rendered, or when the API could not prove it AND Troy
// explicitly confirmed he saw it on the draft in HighLevel
// (confirmations.legalConfirmed === true). A mismatch or a missing
// legal description never sends, confirmation or not.
function legalGateDecision(envelope, confirmations) {
  const c = confirmations || {};
  const env = envelope || {};
  const mode = env.legalVerified || '';
  const missing = [];
  if (!env.contract) return { allowed: false, error: 'No contract is recorded on this envelope — prepare it again before sending.', missing: ['legal_description'] };
  if (!env.contract.legal) missing.push('legal_description');
  if (missing.length) return { allowed: false, error: 'Legal description is missing — no contract goes out without it.', missing };
  if (mode === 'verified') return { allowed: true, mode: 'verified' };
  if (mode === 'no-values' || mode === 'no-fields') {
    if (c.legalConfirmed !== true) {
      return { allowed: false, error: 'HighLevel\'s API could not prove the legal description rendered in this draft. Troy must confirm he saw the legal description on the draft in HighLevel before sending (legalConfirmed:true).' };
    }
    return { allowed: true, mode: 'advisory-confirmed' };
  }
  if (mode === 'mismatch') {
    return { allowed: false, error: 'The created document does not show the legal description — re-prepare after fixing the fields in HighLevel. A send is blocked even with confirmation.' };
  }
  return { allowed: false, error: 'No legal-description verification is recorded for this contract — prepare it again before sending.' };
}

module.exports = {
  FIELD_IDS,
  CONTRACT_FIELD_DEFS,
  PRICING_FIELD_DEFS,
  ASSIGNEE_FIELD_DEFS,
  SEND_CONTRACT_FORM_FIELDS,
  normalizeContractFields,
  normalizePricingFields,
  normalizeAssigneeFields,
  isStoredDisplayDate,
  contractFieldsMissing,
  buildLegalDescription,
  verifyLegalRendered,
  legalGateDecision,
};
