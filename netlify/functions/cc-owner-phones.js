// Section 19 — AI Property Owner Phone Lookup (Troy blueprint Dec 15, 2026).
// HARD RULE (Troy, Dec 3): skip trace ONLY from PropertyReach Core 60K
// free trace. This function NEVER calls a skip-trace provider, never
// touches the PropertyReach API 1,000 credits, and never fabricates a
// number. It only surfaces phones ALREADY in Command Center contacts
// (traced/imported earlier). No match = honest empty + trace route.
'use strict';
const ccAuth = require('./cc-auth');
const ccDnd = require('./cc-dnd');
let blobs = null;
try { blobs = require('@netlify/blobs'); } catch (e) { blobs = null; }

const ENROLL_STORE = 'cc-enrollments';
const LIST_CAP = 3000;
// Single trace-route wording everywhere. PropertyReach Core 60K ONLY.
const TRACE_ROUTE = 'Trace route: PropertyReach Core 60K free trace only \u2014 no other skip-trace source.';

function norm(s) {
  return String(s || '').toLowerCase()
    .replace(/\b(street|st)\b/g, 'st').replace(/\b(avenue|ave)\b/g, 'ave')
    .replace(/\b(road|rd)\b/g, 'rd').replace(/\b(drive|dr)\b/g, 'dr')
    .replace(/\b(lane|ln)\b/g, 'ln').replace(/\b(place|pl)\b/g, 'pl')
    .replace(/\b(court|ct)\b/g, 'ct').replace(/\b(boulevard|blvd)\b/g, 'blvd')
    .replace(/[^a-z0-9]+/g, ' ').trim();
}
function digits(s) { const d = String(s || '').replace(/\D/g, ''); return d.length === 11 && d[0] === '1' ? d.slice(1) : d; }
function fmt(d) { return d.length === 10 ? '(' + d.slice(0, 3) + ') ' + d.slice(3, 6) + '-' + d.slice(6) : d; }
function phoneType(t) {
  const s = String(t || '').toLowerCase();
  if (/mob|cell|wireless/.test(s)) return 'Mobile';
  if (/land|residential|home|voip/.test(s)) return 'Landline';
  return 'Unknown';
}

/* Pure matcher — exported for tests. query {street,city,state,zip,owner}.
   Confidence: High = exact street (+zip/city agree), Medium = exact
   street only or owner-name+zip, Low = owner-name only. */
function matchContacts(contacts, query) {
  const qStreet = norm(query.street), qZip = digits(query.zip).slice(0, 5),
        qCity = norm(query.city), qOwner = norm(query.owner);
  const byPhone = new Map();
  for (const rec of contacts || []) {
    if (!rec || typeof rec !== 'object') continue;
    const rStreet = norm(rec.address1 || rec.address);
    const rZip = digits(rec.postalCode || rec.zip).slice(0, 5);
    const rCity = norm(rec.city);
    const rName = norm(rec.name || [rec.firstName, rec.lastName].filter(Boolean).join(' '));
    let conf = null, why = '';
    if (qStreet && rStreet && qStreet === rStreet) {
      if ((qZip && rZip && qZip === rZip) || (qCity && rCity && qCity === rCity)) { conf = 'High'; why = 'exact property address match'; }
      else { conf = 'Medium'; why = 'street match, city/ZIP unconfirmed'; }
    } else if (qOwner && rName && (rName === qOwner || qOwner.split(' ').filter(w => w.length > 2).every(w => rName.includes(w)))) {
      conf = (qZip && rZip && qZip === rZip) ? 'Medium' : 'Low';
      why = 'owner name match' + (conf === 'Medium' ? ' + ZIP' : ' only — verify before use');
    }
    if (!conf) continue;
    const tags = (Array.isArray(rec.tags) ? rec.tags : []).map(t => String(t).toLowerCase());
    let dnd = null;
    try { dnd = ccDnd.stateFrom(rec, null); } catch (e) { dnd = null; }
    const dnc = rec.dnc === true || tags.includes('dnc') || !!(dnd && (dnd.anyOn || dnd.tag));
    const bad = tags.includes('bad-number');
    const rawPhones = [];
    if (rec.phone) rawPhones.push({ phone: rec.phone, type: rec.phoneType || rec.type, carrier: rec.carrier });
    if (Array.isArray(rec.phones)) for (const p of rec.phones)
      rawPhones.push(typeof p === 'string' ? { phone: p } : { phone: p.phone || p.number, type: p.type || p.phoneType, carrier: p.carrier, dnc: p.dnc, verified: p.verified });
    for (const rp of rawPhones) {
      const d = digits(rp.phone);
      if (d.length !== 10) continue;
      const entry = {
        number: fmt(d), digits: d, type: phoneType(rp.type),
        carrier: rp.carrier || null,
        // Verified ONLY with explicit proof on the record — never assumed.
        verified: (rp.verified === true || rec.phoneVerified === true) ? 'Verified' : 'Unverified',
        confidence: conf, why,
        dnc: rp.dnc === true || dnc, badNumber: bad,
        dncStatus: bad ? 'BAD NUMBER — do not text/call' : (rp.dnc === true || dnc) ? 'DNC / opted out — do not market' : 'No DNC flag in Command Center (not a registry clearance)',
        source: rec.contactSource || rec.source || 'Command Center contacts (previously traced/imported)',
        lastVerified: rec.phoneVerifiedAt || rec.updatedAt || rec.enrolledAt || rec.createdAt || null,
        ownerName: rec.name || [rec.firstName, rec.lastName].filter(Boolean).join(' ') || null,
        mailingAddress: rec.mailingAddress || null,
      };
      const prev = byPhone.get(d);
      const rank = { High: 3, Medium: 2, Low: 1 };
      if (!prev || rank[conf] > rank[prev.confidence]) byPhone.set(d, entry);
      else if (prev.type === 'Unknown' && entry.type !== 'Unknown') prev.type = entry.type;
    }
  }
  const rank = { High: 3, Medium: 2, Low: 1 };
  // MOBILE ONLY (Troy Dec 15): landlines never surface for outreach.
  // Unknown type stays visible but is NOT text-lane eligible.
  const phones = [...byPhone.values()].filter(p => p.type !== 'Landline').sort((a, b) =>
    (rank[b.confidence] - rank[a.confidence]) ||
    ((a.type === 'Mobile' ? 0 : 1) - (b.type === 'Mobile' ? 0 : 1)));
  phones.forEach((p, i) => { p.primary = i === 0; p.textingEligible = p.type === 'Mobile' && !p.dnc && !p.badNumber; });
  return phones;
}

function makeStore(event) {
  if (!blobs) throw new Error('@netlify/blobs unavailable');
  try { if (blobs.connectLambda) blobs.connectLambda(event); } catch (e) {}
  return blobs.getStore(ENROLL_STORE);
}
async function readJson(s, k) { try { const v = await s.get(k, { type: 'json' }); return v && typeof v === 'object' ? v : null; } catch (e) { return null; } }

exports.handler = async (event) => {
  const headers = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' };
  const json = (c, o) => ({ statusCode: c, headers, body: JSON.stringify(o) });
  if (!ccAuth.isAdmin(event)) return json(401, { error: 'Not signed in.' });
  const q = event.queryStringParameters || {};
  if (!q.street && !q.owner) return json(400, { error: 'street or owner required' });
  try {
    const s = makeStore(event);
    const idx = (await readJson(s, 'index')) || { enrollments: {} };
    const keys = new Set(Object.keys(idx.enrollments || {}));
    if (typeof s.list === 'function') {
      try { const res = await s.list(); for (const b of ((res && (res.blobs || res.keys)) || [])) { const k = typeof b === 'string' ? b : b && b.key; if (k && k !== 'index') keys.add(String(k)); } } catch (e) {}
    }
    const list = [...keys].slice(0, LIST_CAP);
    const contacts = [];
    for (let i = 0; i < list.length; i += 20) {
      const recs = await Promise.all(list.slice(i, i + 20).map(k => readJson(s, k)));
      for (const r of recs) if (r) contacts.push(r);
    }
    const phones = matchContacts(contacts, q);
    return json(200, { phones, count: phones.length, scanned: contacts.length,
      note: phones.length ? 'Mobile phones already in Command Center \u2014 no new trace run. Landlines excluded (mobile only).'
        : 'No mobile phones in Command Center for this property yet. ' + TRACE_ROUTE + ' Then import.' });
  } catch (e) { return json(500, { error: 'Phone lookup failed: ' + e.message }); }
};
module.exports = { matchContacts, norm, digits, phoneType, TRACE_ROUTE, handler: exports.handler };
