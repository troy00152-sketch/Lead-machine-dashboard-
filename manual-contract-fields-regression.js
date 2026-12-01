// manual-contract-fields-regression.js — fixture tests for the manual
// contract fields build (Mission C, Dec 1, 2026, REVISED scope per the
// verified browser finding Dec 1, 2:34–2:38 PM + HL sidebar spec).
// Run: node manual-contract-fields-regression.js
// FIXTURE-ONLY: no live HighLevel calls, no live sends, no money, no Blobs.
// Covers the new pure module netlify/functions/contract-fields.js
// (normalize / missing / pricing / assignee / legal read-back / legal
// send gate) plus the existing esign.js contractFieldCheck behavior the
// gate relies on (missing legal or APN blocks prepare today), plus the
// NO-DUPLICATE-LEGAL guard (the drawer ALREADY has one editable legal
// box — the patch must never build a second). The UI-gap section at the
// end prints what is still missing on the pages — informational only,
// it never fails the run; the patch file closes those gaps.
// Elenora Hayes mirror: CANCELLED by Troy Dec 1 ~2:40 PM — not built,
// not tested here, not run.
'use strict';

const fs = require('fs');
const path = require('path');
const cf = require('./netlify/functions/contract-fields.js');
const esign = require('./netlify/functions/esign.js');

let pass = 0, fail = 0;
const failures = [];
function t(name, cond, extra) {
  if (cond) { pass++; }
  else { fail++; failures.push(name + (extra ? ' — ' + extra : '')); console.error('FAIL:', name, extra || ''); }
}
function eq(a, b) { return JSON.stringify(a) === JSON.stringify(b); }

// ---- fixtures ----
function fullFields(over) {
  return Object.assign({
    contractPrice: '60000', emd: '100', apn: '008539',
    legal: 'LINCOLN PARK ADDITION 1', county: 'Pitt County',
    closingDate: '2026-12-07',
  }, over || {});
}
function docWithValues(values) {
  return {
    documentId: 'doc-1', name: 'AGREEMENT TO PURCHASE REAL ESTATE NC',
    fillableFields: values.map(function (v, i) {
      return { fieldId: 'text-' + i, type: 'Text', value: v };
    }),
    recipients: [{ id: 'c1', contactName: 'Willard Gatlin', role: 'signer' }],
  };
}
function hlContact(over) {
  const c = {
    id: 'QNFTFhtDD6QkRB1hkRgK',
    firstName: 'Willard', lastName: 'Gatlin',
    contactName: 'Willard Gatlin',
    email: 'wgatlin2@cox.net', phone: '+17573104762',
    address1: '705 McDowell St', city: 'Greenville', state: 'NC', postalCode: '27834',
    tags: [],
    customFields: [
      { id: esign.FIELD_IDS.county, fieldValue: 'Pitt County' },
      { id: esign.FIELD_IDS.contractPrice, fieldValue: '60000' },
      { id: esign.FIELD_IDS.emd, fieldValue: '100' },
      { id: esign.FIELD_IDS.apn, fieldValue: '008539' },
      { id: esign.FIELD_IDS.legal, fieldValue: 'LINCOLN PARK ADDITION 1' },
      { id: esign.FIELD_IDS.closingDate, fieldValue: '2026-12-07' },
    ],
  };
  return Object.assign(c, over || {});
}

// ---- 1. field defs: the six hand-typed inputs, production HL ids ----
t('defs: six fields in HighLevel panel order',
  eq(cf.CONTRACT_FIELD_DEFS.map(function (d) { return d.key; }),
    ['contractPrice', 'emd', 'apn', 'legal', 'county', 'closingDate']));
t('defs: ids match esign.js FIELD_IDS (never invented)',
  cf.FIELD_IDS.apn === esign.FIELD_IDS.apn
  && cf.FIELD_IDS.legal === esign.FIELD_IDS.legal
  && cf.FIELD_IDS.contractPrice === esign.FIELD_IDS.contractPrice
  && cf.FIELD_IDS.emd === esign.FIELD_IDS.emd
  && cf.FIELD_IDS.county === esign.FIELD_IDS.county
  && cf.FIELD_IDS.closingDate === esign.FIELD_IDS.closingDate);
t('defs: labels are the HighLevel panel labels',
  eq(cf.CONTRACT_FIELD_DEFS.map(function (d) { return d.label; }),
    ['Contract Price', 'EMD Deposit', 'APN', 'Legal Description', 'County', 'Closing Date']));

// ---- 2. normalize: hand-typed values, never silently fixed ----
t('normalize: "$60,000" price stores as "60000"',
  cf.normalizeContractFields({ contractPrice: '$60,000' }).fields.contractPrice === '60000');
t('normalize: EMD "$100" stores as "100"',
  cf.normalizeContractFields({ emd: '$100' }).fields.emd === '100');
t('normalize: non-numeric price errors, never guesses',
  cf.normalizeContractFields({ contractPrice: 'sixty thousand' }).errors.join(' ').indexOf('contractPrice') !== -1
  && cf.normalizeContractFields({ contractPrice: 'sixty thousand' }).fields.contractPrice === '');
t('normalize: bad closing date errors (use YYYY-MM-DD)',
  cf.normalizeContractFields({ closingDate: 'Dec 7' }).errors.join(' ').indexOf('closingDate') !== -1
  && cf.normalizeContractFields({ closingDate: 'Dec 7' }).fields.closingDate === '');
t('normalize: stored HL display date passes through verbatim, never reformatted',
  (function () {
    var r = cf.normalizeContractFields({ closingDate: 'January 15, 2027' });
    return r.fields.closingDate === 'January 15, 2027' && r.errors.length === 0
      && r.storedDisplayDates.indexOf('closingDate') !== -1;
  })());
t('normalize: stored contract display date passes through too',
  (function () {
    var r = cf.normalizeContractFields({ closingDate: 'November 17, 2026' });
    return r.fields.closingDate === 'November 17, 2026' && r.errors.length === 0;
  })());
t('normalize: good closing date passes through',
  cf.normalizeContractFields({ closingDate: '2026-12-07' }).fields.closingDate === '2026-12-07');
t('normalize: legal text is trimmed and capped at 500, APN at 64',
  cf.normalizeContractFields({ legal: '  LINCOLN PARK ADDITION 1  ', apn: '008539' }).fields.legal === 'LINCOLN PARK ADDITION 1'
  && cf.normalizeContractFields({ legal: 'x'.repeat(600) }).fields.legal.length === 500
  && cf.normalizeContractFields({ apn: 'x'.repeat(80) }).fields.apn.length === 64);
t('normalize: blank inputs stay blank (missing, not invented)',
  eq(cf.normalizeContractFields({}).fields,
    { contractPrice: '', emd: '', apn: '', legal: '', county: '', closingDate: '' }));

// ---- 3. missing: same names the server reports ----
t('missing: full set reports nothing missing',
  eq(cf.contractFieldsMissing(fullFields()), []));
t('missing: blank legal reports legal_description',
  cf.contractFieldsMissing(fullFields({ legal: '' })).indexOf('legal_description') !== -1);
t('missing: blank APN reports APN',
  cf.contractFieldsMissing(fullFields({ apn: '' })).indexOf('APN') !== -1);
t('missing: blank price / EMD / county named',
  eq(cf.contractFieldsMissing(fullFields({ contractPrice: '', emd: '', county: '' })),
    ['contract_price', 'emd_deposit', 'county']));
t('missing: blank closing excused by a contract date (+30d rule)',
  cf.contractFieldsMissing(fullFields({ closingDate: '' }), { contractDate: '2026-11-07' }).indexOf('closing_date (or a contract date so it can be computed as contract date + 30 days)') === -1);
t('missing: blank closing with no contract date is reported',
  cf.contractFieldsMissing(fullFields({ closingDate: '' })).join(' ').indexOf('closing_date') !== -1);

// ---- 3b. pricing trio (ARV / MAO / LAO) + buyer assignee fields ----
t('pricing: defs are ARV/MAO/LAO in order, ids match the live HL list',
  eq(cf.PRICING_FIELD_DEFS.map(function (d) { return d.key; }), ['arv', 'mao', 'lao'])
  && cf.FIELD_IDS.arv === 'cOE6XmJNOdVKsDNpiGqR'
  && cf.FIELD_IDS.mao === 'B8Mfg1TQfjjo4Dl214A2'
  && cf.FIELD_IDS.lao === 'JUPzLFhe7VG0PCJqL0n8');
t('pricing: "$72,367" stores as "72367"',
  cf.normalizePricingFields({ arv: '$72,367' }).fields.arv === '72367');
t('pricing: non-numeric MAO errors, never guesses',
  cf.normalizePricingFields({ mao: 'lots' }).errors.join(' ').indexOf('mao') !== -1
  && cf.normalizePricingFields({ mao: 'lots' }).fields.mao === '');
t('pricing: blank trio stays blank',
  eq(cf.normalizePricingFields({}).fields, { arv: '', mao: '', lao: '' }));
t('assignee: defs are name/EMD/total/fee, ids match the live HL list',
  eq(cf.ASSIGNEE_FIELD_DEFS.map(function (d) { return d.key; }),
    ['assigneeName', 'assigneeEmd', 'assigneeTotalPrice', 'assignmentFee'])
  && cf.FIELD_IDS.assigneeName === 'J7UF9hiYmuyjy0VBL5kV'
  && cf.FIELD_IDS.assigneeEmd === 'flDpvrIrhY87VntSevoQ'
  && cf.FIELD_IDS.assigneeTotalPrice === 'ohVn4ZxSx7sAKL8NLrma'
  && cf.FIELD_IDS.assignmentFee === 'OzXe3Ro49hgbRsYmOsyP');
t('assignee: "$749" fee stores as "749", bad EMD errors',
  cf.normalizeAssigneeFields({ assignmentFee: '$749' }).fields.assignmentFee === '749'
  && cf.normalizeAssigneeFields({ assigneeEmd: 'none' }).errors.join(' ').indexOf('assigneeEmd') !== -1);
t('form: send-contract form lists doc fields then the pricing trio',
  eq(cf.SEND_CONTRACT_FORM_FIELDS,
    ['contractPrice', 'emd', 'apn', 'legal', 'county', 'closingDate', 'arv', 'mao', 'lao']));
t('stored-date: isStoredDisplayDate only matches "Month D, YYYY"',
  cf.isStoredDisplayDate('January 15, 2027') === true
  && cf.isStoredDisplayDate('2026-12-07') === false
  && cf.isStoredDisplayDate('Dec 7') === false);

// ---- 4. combined legal text ----
t('legal: "[APN] ([legal])"',
  cf.buildLegalDescription('008539', 'LINCOLN PARK ADDITION 1') === '008539 (LINCOLN PARK ADDITION 1)');
t('legal: already-prefixed text is not doubled',
  cf.buildLegalDescription('008539', '008539 (LINCOLN PARK ADDITION 1)') === '008539 (LINCOLN PARK ADDITION 1)');
t('legal: missing half -> empty, never a half-built line',
  cf.buildLegalDescription('', 'LINCOLN PARK ADDITION 1') === ''
  && cf.buildLegalDescription('008539', '') === '');

// ---- 5. read-back: prove the legal description rendered ----
t('readback: text field carrying the raw legal text -> verified',
  cf.verifyLegalRendered(docWithValues(['LINCOLN PARK ADDITION 1']), 'LINCOLN PARK ADDITION 1', '008539').verified === true);
t('readback: text field carrying "[APN] (legal)" -> verified',
  cf.verifyLegalRendered(docWithValues(['008539 (LINCOLN PARK ADDITION 1)']), 'LINCOLN PARK ADDITION 1', '008539').verified === true);
t('readback: text field carrying the APN alone -> verified',
  cf.verifyLegalRendered(docWithValues(['Parcel 008539']), 'LINCOLN PARK ADDITION 1', '008539').verified === true);
t('readback: case/whitespace-insensitive match',
  cf.verifyLegalRendered(docWithValues(['  lincoln park addition 1 ']), 'LINCOLN PARK ADDITION 1', '008539').verified === true);
t('readback: exposed text values, none matching -> mismatch (not proof)',
  (function () { var r = cf.verifyLegalRendered(docWithValues(['SOME OTHER LOT 9']), 'LINCOLN PARK ADDITION 1', '008539'); return r.verified === false && r.mode === 'mismatch'; })());
t('readback: fields present but no values exposed -> no-values (advisory, never proof)',
  (function () { var r = cf.verifyLegalRendered(docWithValues(['', '']), 'LINCOLN PARK ADDITION 1', '008539'); return r.verified === false && r.mode === 'no-values'; })());
t('readback: no fillableFields at all -> no-fields',
  (function () { var r = cf.verifyLegalRendered({ documentId: 'doc-1' }, 'LINCOLN PARK ADDITION 1', '008539'); return r.verified === false && r.mode === 'no-fields'; })());
t('readback: no legal supplied -> missing-legal',
  (function () { var r = cf.verifyLegalRendered(docWithValues(['LINCOLN PARK ADDITION 1']), '', '008539'); return r.verified === false && r.mode === 'missing-legal'; })());
t('readback: signature slots are skipped, never counted as text',
  (function () {
    var doc = { fillableFields: [{ fieldId: 'sig-1', type: 'Signature', value: 'LINCOLN PARK ADDITION 1' }] };
    var r = cf.verifyLegalRendered(doc, 'LINCOLN PARK ADDITION 1', '008539');
    return r.verified === false && r.mode === 'no-values';
  })());
t('readback: malformed doc never throws',
  (function () { try { cf.verifyLegalRendered(null, 'LINCOLN PARK ADDITION 1', '008539'); return true; } catch (e) { return false; } })());

// ---- 6. legal send gate ----
function envWith(mode, legal) {
  return { contract: { legal: legal == null ? '008539 (LINCOLN PARK ADDITION 1)' : legal }, legalVerified: mode };
}
t('gate: verified legal sends with no confirmation',
  cf.legalGateDecision(envWith('verified'), {}).allowed === true);
t('gate: unverifiable API + Troy confirmed he saw it -> sends (advisory)',
  cf.legalGateDecision(envWith('no-values'), { legalConfirmed: true }).allowed === true
  && cf.legalGateDecision(envWith('no-fields'), { legalConfirmed: true }).mode === 'advisory-confirmed');
t('gate: unverifiable API without confirmation -> BLOCKED',
  cf.legalGateDecision(envWith('no-values'), {}).allowed === false);
t('gate: mismatch BLOCKS even with confirmation',
  cf.legalGateDecision(envWith('mismatch'), { legalConfirmed: true }).allowed === false);
t('gate: missing legal BLOCKS even with confirmation',
  (function () { var r = cf.legalGateDecision(envWith('missing-legal', ''), { legalConfirmed: true }); return r.allowed === false && (r.missing || []).indexOf('legal_description') !== -1; })());
t('gate: no verification recorded at all -> BLOCKED',
  cf.legalGateDecision({ contract: { legal: '008539 (X)' } }, { legalConfirmed: true }).allowed === false);

// ---- 7. existing server check still agrees (the gate relies on it) ----
t('esign: full HL contact passes contractFieldCheck, legal is "[APN] (legal)"',
  (function () { var c = esign.contractFieldCheck(hlContact(), { contractDate: '2026-11-07' }); return c.ok === true && c.contract.legal === '008539 (LINCOLN PARK ADDITION 1)'; })());
t('esign: missing legal_description blocks prepare today',
  (function () {
    var c = hlContact();
    c.customFields = c.customFields.filter(function (f) { return f.id !== esign.FIELD_IDS.legal; });
    var r = esign.contractFieldCheck(c, { contractDate: '2026-11-07' });
    return r.ok === false && r.missing.indexOf('legal_description') !== -1;
  })());
t('esign: missing APN blocks prepare today',
  (function () {
    var c = hlContact();
    c.customFields = c.customFields.filter(function (f) { return f.id !== esign.FIELD_IDS.apn; });
    var r = esign.contractFieldCheck(c, { contractDate: '2026-11-07' });
    return r.ok === false && r.missing.indexOf('APN') !== -1;
  })());

// ---- 8. NO-DUPLICATE-LEGAL guard (verified finding: the drawer ALREADY
// has one editable legal box — the patch must NEVER build a second) ----
function countOcc(hay, needle) {
  return String(hay || '').split(needle).length - 1;
}
function readFile(p) { try { return fs.readFileSync(path.join(__dirname, p), 'utf8'); } catch (e) { return ''; } }
function readPatch() { try { return fs.readFileSync(path.join(__dirname, '..', 'cc-finish', 'manual-contract-fields-patch-dec1.md'), 'utf8'); } catch (e) { return ''; } }
t('no-dup-legal: contacts.html drawer has EXACTLY ONE legal input today',
  countOcc(readFile('contacts.html'), "fieldInput('dLegal'") === 1);
t('no-dup-legal: patch file states the no-second-legal rule',
  readPatch().indexOf('NO second legal-description input') !== -1);
t('no-dup-legal: patch keeps the existing dLegal line (old + new text only, no added one)',
  (function () {
    var patch = readPatch();
    var a = patch.indexOf('#### P4a');
    var b = patch.indexOf('#### P4b');
    if (a === -1 || b === -1 || b <= a) return false;
    return countOcc(patch.slice(a, b), "fieldInput('dLegal'") === 2;
  })());
t('no-dup-legal: patch defines EXACTLY ONE panel legal input (pLegal)',
  countOcc(readPatch(), "panelField('pLegal'") === 1);
t('no-dup-legal: patch never introduces a second dLegal id on the panel',
  countOcc(readPatch(), "id === 'pLegal'") >= 1
  && readPatch().indexOf("panelField('dLegal'") === -1);

// ---- 8b. P9 buyer side: assignment branch (deal-contact assumption) ----
t('P9: purchase check does NOT require assignee fields',
  esign.contractFieldCheck(hlContact(), {}).missing.indexOf('assignee_name') === -1
  && esign.contractFieldCheck(hlContact(), {}).missing.indexOf('assignee_total_price') === -1);
t('P9: assignment check requires assignee_name + assignee_total_price',
  (function () {
    var m = esign.contractFieldCheck(hlContact(), { templateName: 'Assignment Agreement TO BUYER — FINAL' }).missing;
    return m.indexOf('assignee_name') !== -1 && m.indexOf('assignee_total_price') !== -1;
  })());
t('P9: assignment check passes with assignee fields on the same contact',
  (function () {
    var c = hlContact();
    c.customFields.push({ id: esign.FIELD_IDS.assigneeName, fieldValue: 'John Sherby' });
    c.customFields.push({ id: esign.FIELD_IDS.assigneeTotalPrice, fieldValue: '75000' });
    return esign.contractFieldCheck(c, { templateName: 'Assignment Agreement TO BUYER — FINAL' }).ok === true;
  })());
t('P9: assignment signers are assignor + assignee + Troy copy (no Paula buyer seat)',
  (function () {
    var c = hlContact();
    c.customFields.push({ id: esign.FIELD_IDS.assigneeName, fieldValue: 'John Sherby' });
    var s = esign.buildSigners(c, 'Assignment Agreement TO BUYER — FINAL');
    return s.length === 3
      && s[0].role === 'assignor' && s[0].name === 'Willard Gatlin'
      && s[1].role === 'assignee' && s[1].name === 'John Sherby'
      && s[2].role === 'copy';
  })());
t('P9: purchase signers unchanged (seller + Paula buyer seat + Troy copy)',
  (function () {
    var s = esign.buildSigners(hlContact(), 'AGREEMENT TO PURCHASE REAL ESTATE NC');
    return s.length === 3 && s[0].role === 'seller' && s[1].role === 'buyer' && s[2].role === 'copy';
  })());
t('P9: buyer profile has the Assignment / Contract section + Send Assignment button',
  readFile('index.html').indexOf('Assignment / Contract') !== -1
  && readFile('index.html').indexOf('btnSendBuyerAssign') !== -1
  && readFile('index.html').indexOf('6af9153bdd96ec7856121790') !== -1
  && readFile('index.html').indexOf('loadBuyerAssignment') !== -1);
t('P9: sheet honors an explicit templateId over the state match',
  readFile('assets/esign.js').indexOf('if (c.templateId) current.preferredTemplateId = c.templateId;') !== -1);
t('P9: save-contract-fields writes assignee fields when present',
  readFile('netlify/functions/esign.js').indexOf('ASSIGNEE_FIELD_DEFS') !== -1
  && readFile('netlify/functions/esign.js').indexOf('body.assigneeFields') !== -1);

// ---- 9. UI gap inventory (informational — prints, never fails) ----
(function () {
  var gaps = [];
  var contacts = readFile('contacts.html');
  var conv = readFile('conversations.html');
  var pipe = readFile('pipeline.html');
  var sheet = readFile('assets/esign.js');
  if (contacts.indexOf("fieldInput('dLegal'") !== -1) gaps.push('contacts.html drawer HAS editable Legal description (dLegal) — keep it, never duplicate it');
  if (contacts.indexOf('dApn') === -1) gaps.push('contacts.html drawer has NO APN input (patch P4 adds dApn under Additional Info)');
  if (contacts.indexOf('dArv') === -1) gaps.push('contacts.html drawer has NO ARV/MAO/LAO inputs (patch P4 adds dArv/dMao/dLao)');
  if (contacts.indexOf('dPrice') === -1) gaps.push('contacts.html drawer has NO Contract Price / EMD / County / Closing inputs (patch P4 adds them)');
  if (contacts.indexOf('esignOpenSheetForContact') === -1) gaps.push('contacts.html drawer has NO Send contract button (patch P4 adds it)');
  if (conv.indexOf('pLegal') === -1) gaps.push('conversations.html side panel has NO contract fields at all (patch P5 adds General Info / Additional Info + pLegal, Draft LOI untouched)');
  if (conv.indexOf('esignOpenSheetForContact') === -1) gaps.push('conversations.html side panel has NO Send contract button (patch P5 adds it)');
  if (pipe.indexOf('Send contract') === -1) gaps.push('pipeline.html deal cards have NO Send contract button (patch P7 adds it)');
  if (sheet.indexOf('edits happen on the HL contact') !== -1) gaps.push('esign sheet summary is READ-ONLY today — "edits happen on the HL contact" (patch P6 adds manual override inputs)');
  if (sheet.indexOf('esignOpenSheetForContact') === -1) gaps.push('assets/esign.js has NO contact-based sheet open (patch P6a adds esignOpenSheetForContact)');
  console.log('\nUI gap inventory (what the patch closes — informational):');
  gaps.forEach(function (g) { console.log(' - ' + g); });
  console.log(' - Elenora Hayes mirror: CANCELLED by Troy Dec 1 ~2:40 PM — not built, not run.');
})();

console.log('\nmanual-contract-fields-regression: ' + pass + ' passed, ' + fail + ' failed.');
if (fail) { console.error('Failures:\n- ' + failures.join('\n- ')); process.exit(1); }
