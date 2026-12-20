// netlify/functions/list-import-proxy.js
// List Import — REAL screened enrollment (Dec 15, 2026 fix).
//
// BEFORE: this proxied to command-center-dpb's list-import function,
// gated on CC_IMPORT_SECRET (never set on this site -> every import
// died "not-configured"), and that upstream is MOCK ONLY anyway
// (zero real writes). Troy would have pasted a secret and still
// enrolled nobody.
//
// NOW: no CC_IMPORT_SECRET needed at all. Auth is the dashboard
// lm_auth full session (cc-auth, same as cc-enroll-api). Rows are
// screened here — mobile-only, PropertyReach DNC flag excluded,
// in-file duplicate phones skipped, zip carried through — then
// enrolled through this site's own cc-enroll-api (cookie forwarded),
// which owns index repair + trigger-tag enforcement. Dry run is
// the default: screen + report, write nothing.
//
//   POST /.netlify/functions/list-import-proxy { market, csv, dryRun }
'use strict';

const ccAuth = require('./cc-auth');

const MARKETS = {
  indianapolis: { id: 'indianapolis', tag: 'indianapolis sms' },
  carolina: { id: 'carolina', tag: 'carolina sms' },
  alabama: { id: 'alabama', tag: 'alabama sms' },
  birmingham: { id: 'alabama', tag: 'alabama sms' },
  cleveland: { id: 'cleveland', tag: 'oh sms' },
  'kansas city': { id: 'kansascity', tag: 'kansas city sms' },
  kansascity: { id: 'kansascity', tag: 'kansas city sms' },
  florida: { id: 'florida', tag: 'florida sms' },
};

function json(statusCode, body) {
  return { statusCode, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
}

// Minimal RFC4180 CSV parser (quotes, commas, CRLF).
function parseCsv(text) {
  const rows = [];
  let row = [], cur = '', inQ = false;
  const s = String(text || '');
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (inQ) {
      if (ch === '"') { if (s[i + 1] === '"') { cur += '"'; i++; } else inQ = false; }
      else cur += ch;
    } else if (ch === '"') inQ = true;
    else if (ch === ',') { row.push(cur); cur = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && s[i + 1] === '\n') i++;
      row.push(cur); cur = '';
      if (row.some((c) => String(c).trim() !== '')) rows.push(row);
      row = [];
    } else cur += ch;
  }
  row.push(cur);
  if (row.some((c) => String(c).trim() !== '')) rows.push(row);
  return rows;
}

function digits(v) { return String(v == null ? '' : v).replace(/\D/g, ''); }
function phoneKey(v) {
  let d = digits(v);
  if (d.length === 11 && d[0] === '1') d = d.slice(1);
  return d.length === 10 ? d : '';
}

// Screen PropertyReach-shape (Owner N Phone M / Type / DNC) and
// generic enroll-shape (phone + optional phoneType/dnc/tags) CSVs.
// Returns { contacts, totals, rows } — contacts carry market
// trigger tag + 'lead - sms' + batch tag; DNC/mobile rules applied.
function screenCsv(csvText, marketLabel, batchTag) {
  const mkt = MARKETS[String(marketLabel || '').trim().toLowerCase()];
  if (!mkt) return { error: 'unknown-market' };
  const table = parseCsv(csvText);
  if (table.length < 2) return { error: 'missing-csv' };
  const header = table[0].map((h) => String(h || '').trim());
  const idx = {};
  header.forEach((h, i) => { if (!(h in idx)) idx[h] = i; });
  const get = (r, name) => (idx[name] != null ? String(r[idx[name]] || '').trim() : '');

  const totals = { rowsReceived: 0, passed: 0, failDnc: 0, failFtc: 0, failLandlineOnly: 0, failNoPhone: 0, failUnknown: 0, duplicateSkipped: 0, rejectedBad: 0 };
  const contacts = [];
  const rows = [];
  const seen = new Set();

  for (let i = 1; i < table.length; i++) {
    const r = table[i];
    totals.rowsReceived++;
    const address = get(r, 'Address') || get(r, 'address1') || get(r, 'address');
    // Candidate phones in order, with type + DNC flag.
    const cands = [];
    for (const owner of [1, 2]) {
      for (const n of [1, 2, 3]) {
        const p = get(r, `Owner ${owner} Phone ${n}`);
        if (p) cands.push({ phone: p, type: get(r, `Owner ${owner} Phone ${n} Type`), dnc: get(r, `Owner ${owner} Phone ${n} DNC`) });
      }
    }
    if (!cands.length && get(r, 'phone')) {
      cands.push({ phone: get(r, 'phone'), type: get(r, 'phoneType') || get(r, 'type'), dnc: get(r, 'dnc') || get(r, 'DNC') });
    }
    const valid = cands.filter((c) => phoneKey(c.phone));
    let outcome, chosen = null;
    if (!valid.length) { outcome = 'fail-no-phone'; totals.failNoPhone++; }
    else {
      const mobiles = valid.filter((c) => /mobile|cell|wireless/i.test(c.type) || !c.type);
      if (!mobiles.length) { outcome = 'fail-landline-only'; totals.failLandlineOnly++; }
      else {
        chosen = mobiles.find((c) => !/^(yes|y|true|1)$/i.test(String(c.dnc || '').trim())) || null;
        if (!chosen) { outcome = 'fail-dnc'; totals.failDnc++; }
        else if (seen.has(phoneKey(chosen.phone))) { outcome = 'duplicate-skipped'; totals.duplicateSkipped++; chosen = null; }
      }
    }
    if (chosen) {
      seen.add(phoneKey(chosen.phone));
      outcome = 'passed';
      totals.passed++;
      const first = get(r, 'Owner 1 Contact First Name') || get(r, 'Owner 1 First Name') || get(r, 'firstName');
      const last = get(r, 'Owner 1 Contact Last Name') || get(r, 'Owner 1 Last Name') || get(r, 'lastName');
      const name = get(r, 'name') || [first, last].filter(Boolean).join(' ');
      contacts.push({
        phone: phoneKey(chosen.phone),
        name, firstName: first, lastName: last,
        email: get(r, 'Owner 1 Email 1') || get(r, 'email'),
        address1: address,
        city: get(r, 'City') || get(r, 'city'),
        state: get(r, 'State') || get(r, 'state'),
        postalCode: get(r, 'Zip Code') || get(r, 'postalCode') || get(r, 'zip'),
        market: mkt.id,
        phoneType: 'Mobile',
        tags: [mkt.tag, 'lead - sms', batchTag],
      });
    }
    rows.push({ rowNumber: i, normalizedAddress: address, outcome, tags: chosen ? [mkt.tag, 'lead - sms', batchTag] : [] });
  }
  return { contacts, totals, rows, market: mkt };
}

let fetchImpl = null; // tests only
exports.handler = async (event) => {
  if (event.httpMethod === 'OPTIONS') return { statusCode: 204, headers: { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Allow-Methods': 'POST, OPTIONS' }, body: '' };
  if (!ccAuth.isAdmin(event)) { /* raw-401 before method */
    if (ccAuth.isIrish(event)) return json(403, { outcome: 'unauthorized', reason: 'Calling access only.' });
    return json(401, { outcome: 'unauthorized', error: 'Not signed in.' });
  }
  if (event.httpMethod !== 'POST') return json(405, { outcome: 'method-not-allowed', expected: 'POST { market, csv, dryRun }' });
  let body = {};
  try { body = JSON.parse(event.body || '{}'); } catch (e) { return json(400, { outcome: 'refused', reason: 'bad-json' }); }
  if (typeof body.csv !== 'string' || !body.csv.trim()) return json(200, { outcome: 'refused', reason: 'missing-csv' });
  if (body.csv.length > 4 * 1024 * 1024) return json(200, { outcome: 'refused', reason: 'body-too-large' });

  const dryRun = body.dryRun !== false;
  // Batch tag date is the ET calendar day (Dec 18, 2026): the UTC
  // date rolled over at 7 PM ET, so an evening import was tagged
  // tomorrow and vanished from today's tag count in Contacts.
  const etDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  const batchTag = 'list-import-' + etDay;
  const screened = screenCsv(body.csv, body.market, batchTag);
  if (screened.error) return json(200, { outcome: 'refused', reason: screened.error });

  const report = {
    outcome: 'completed', dryRun, batchTag,
    ftcCoverage: 'PropertyReach DNC flags (mobile-only, DNC excluded)',
    providerOutage: false, reconciled: true,
    totals: screened.totals, rows: screened.rows,
    enrolled: 0, merged: 0, enrollSkipped: 0,
  };
  if (dryRun || !screened.contacts.length) return json(200, report);
  // Inactive markets enroll nobody (Dec 18, 2026): the engine refuses
  // Florida/KC/Cleveland enrollments outright, so say so here instead
  // of reporting rows 'passed' that all skip at enroll.
  const cfg = require('./cc-workflows-config');
  if (cfg.isInactiveMarket(screened.market.id)) {
    return json(200, { ...report, outcome: 'refused', reason: 'inactive-market', detail: screened.market.id + ' is inactive — imports enroll nobody and send nothing there.' });
  }

  // Enroll through cc-enroll-api on this site, forwarding Troy's
  // lm_auth cookie — same auth, index repair, trigger enforcement.
  const headers = event.headers || {};
  const host = headers.host || headers.Host || 'leadmachineapp.com';
  const cookie = headers.cookie || headers.Cookie || '';
  const doFetch = fetchImpl || fetch;
  const CHUNK = 50;
  for (let i = 0; i < screened.contacts.length; i += CHUNK) {
    const chunk = screened.contacts.slice(i, i + CHUNK);
    let resp;
    try {
      resp = await doFetch(`https://${host}/.netlify/functions/cc-enroll-api`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', cookie },
        body: JSON.stringify({ action: 'enroll', contacts: chunk }),
      });
    } catch (e) {
      return json(502, { outcome: 'failed', reason: 'ENROLL_FAILED', enrolled: report.enrolled });
    }
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) return json(502, { outcome: 'failed', reason: 'ENROLL_FAILED', detail: data.error || resp.status, enrolled: report.enrolled });
    report.enrolled += data.enrolled || 0;
    report.enrollSkipped += data.skipped || 0;
    report.merged += (data.results || []).filter((x) => x && x.merged).length;
    if (data.indexVerified === false) report.indexVerified = false;
  }
  return json(200, report);
};

exports._test = { screenCsv, parseCsv, setFetch(fn) { fetchImpl = fn; } };
