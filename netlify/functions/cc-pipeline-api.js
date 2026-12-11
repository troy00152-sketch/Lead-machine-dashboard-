// netlify/functions/cc-pipeline-api.js
// One Command Center pipeline truth (Dec 10, 2026, Troy: CC only).
// No external CRM fetch of any kind. Real CC records only, highest
// stage wins, dedupe by phone (fallback normalized property address):
//   closed          closing-tracker deal:* status 'closed'
//   under-contract  cc-contract-signing doc-* kind 'purchase', not
//                   test, EVERY seller signer signed
//   offer-made      proven LOI sends only: cc-email-loi-log
//                   sends/* mode 'live' status 'sent', or
//                   direct-mail-log sends/* live:true. SMS offers
//                   leave no structured record in the thread store,
//                   so they are never guessed from message text.
//   appointment-set cc-appointments live record starting today (ET)
//                   or later
//   replied         cc-conversations thread with a seller inbound
//                   (messages[] dir 'in'), not sealed/listed
//   new-lead        cc-enrollments queued/sent/ended-already-texted,
//                   not replied, not sealed/staged/stub
// Manual moves persist in cc-deal-stages 'overrides' and win over
// the derived stage (source 'manual') — Troy's own move.
//   GET  ?action=board
//   POST {action:'move', dealId|phone, stageId}  (stageId 'auto' clears)
// Full login only; calling login gets 403. 60s in-memory + Blobs
// cache; a timed-out scan serves the last good board flagged stale,
// never a false zero board.
'use strict';
const ccAuth = require('./cc-auth');
let blobs = null;
try { blobs = require('@netlify/blobs'); } catch (e) { blobs = null; }

const STAGES = [
  { id: 'new-lead', label: 'New Lead' },
  { id: 'replied', label: 'Replied / Warm' },
  { id: 'appointment-set', label: 'Appointment Set' },
  { id: 'offer-made', label: 'Offer Made' },
  { id: 'under-contract', label: 'Under Contract' },
  { id: 'closed', label: 'Closed' },
].map((s) => ({ ...s, name: s.label }));
const RANK = {}; STAGES.forEach((s, i) => { RANK[s.id] = i; });
const ACTIVE_MARKETS = [
  { id: 'indianapolis', label: 'Indianapolis' },
  { id: 'carolina', label: 'Carolina' },
  { id: 'alabama', label: 'Birmingham' },
];
const INACTIVE = new Set(['kansascity', 'cleveland', 'florida', 'dayton', 'charlotte', 'jacksonville']);
const NEW_LEAD_CAP = 200;
const SCAN_CAP = 6000;
const CACHE_MS = 60000;
const SCAN_DEADLINE_MS = 18000;
let storeFactory = null;
let memCache = null; // {at, payload}
let nowFn = () => Date.now();

function makeStore(name, event) {
  if (storeFactory) return storeFactory(name);
  if (!blobs) throw new Error('The @netlify/blobs module is not installed.');
  try { if (typeof blobs.connectLambda === 'function' && event) blobs.connectLambda(event); } catch (e) {}
  return blobs.getStore(name);
}
async function readJson(s, key) {
  try { const v = await s.get(key, { type: 'json' }); return v && typeof v === 'object' ? v : null; }
  catch (e) { return null; }
}
async function writeJson(s, key, obj) { await s.set(key, JSON.stringify(obj), { contentType: 'application/json' }); }
async function pmap(items, n, fn) {
  const out = new Array(items.length); let next = 0;
  await Promise.all(Array.from({ length: Math.max(1, Math.min(n, items.length || 1)) }, async () => {
    while (next < items.length) { const i = next++; try { out[i] = await fn(items[i], i); } catch (e) { out[i] = null; } }
  }));
  return out;
}
async function listKeys(s, prefix) {
  try {
    const r = prefix ? await s.list({ prefix }) : await s.list();
    return ((r && (r.blobs || r.keys)) || []).map((b) => (typeof b === 'string' ? b : b && b.key)).filter(Boolean);
  } catch (e) { return []; }
}
const str = (v) => String(v == null ? '' : v).trim();
function phoneKey(v) { const d = str(v).replace(/\D/g, ''); return d.length === 10 ? '1' + d : (d.length === 11 && d[0] === '1' ? d : ''); }
function normAddr(v) {
  return str(v).toLowerCase().replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/\b(street|st|avenue|ave|road|rd|drive|dr|court|ct|lane|ln|place|pl|boulevard|blvd|parkway|pkwy|highway|hwy|circle|cir|trail|trl|terrace|ter|apartment|apt|suite|ste|unit)\b/g, ' ')
    .replace(/\s+/g, ' ').trim();
}
// Address identity = house number + first street words. Full lines
// ("306 Tyson St, Greenville, NC 27834") and street-only records
// ("306 Tyson St") must land on the same deal, so city/state/zip
// tails are dropped when a house number leads.
function addrKey(v) {
  const first = str(v).split(',')[0];
  const n = normAddr(first);
  return /^\d+\s+\S+/.test(n) ? n : '';
}
function normalizeMarket(m) {
  const s = str(m).toLowerCase().replace(/[^a-z]/g, '');
  if (!s) return '';
  if (['alabama', 'birmingham'].includes(s)) return 'alabama';
  if (['carolina', 'greenville', 'northcarolina', 'nc'].includes(s)) return 'carolina';
  if (['indianapolis', 'indy', 'indiana', 'in'].includes(s)) return 'indianapolis';
  if (s === 'kansascity' || s === 'kc') return 'kansascity';
  if (s === 'jacksonville') return 'florida';
  return s;
}
function etDate(ms) {
  if (!Number.isFinite(ms)) return '';
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));
}
// Naive ISO (no Z / offset) is a wall-clock booking time, not UTC:
// Date.parse would shift a 4:30 PM seller call by the server offset
// and can push it off its ET day. Interpret naive times in ET.
function parseMs(v) {
  if (v == null || v === '') return null;
  if (typeof v === 'number') return Number.isFinite(v) && v > 0 ? v : null;
  const s = str(v);
  const naive = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/.exec(s);
  if (naive) {
    const [, y, mo, d, h, mi, sec] = naive;
    let guess = Date.UTC(+y, +mo - 1, +d, +h, +mi, +(sec || 0));
    for (let i = 0; i < 2; i++) {
      const p = {};
      for (const part of new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(guess))) p[part.type] = part.value;
      const seen = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second);
      guess += Date.UTC(+y, +mo - 1, +d, +h, +mi, +(sec || 0)) - seen;
    }
    return guess;
  }
  const ms = Date.parse(s);
  return Number.isFinite(ms) ? ms : null;
}
function num(v) { const n = Number(str(v).replace(/[$,]/g, '')); return Number.isFinite(n) && n > 0 ? n : null; }
function lowerTags(r) { return (Array.isArray(r && r.tags) ? r.tags : []).map((t) => str(t).toLowerCase()); }
function isSealed(rec, thread) {
  if (thread && thread.dnd === true) return true;
  if (!rec) return false;
  const t = lowerTags(rec);
  return rec.dnd === true || rec.sealedAt != null || rec.sealReason != null ||
    (rec.dndChannels && rec.dndChannels.sms === true) ||
    t.some((x) => ['dnc', 'opted-out', 'opted out', 'bad-number', 'listed', 'sold'].includes(x));
}
// Test / placeholder exclusion. Family test phones are recognized
// through cc-contract-sign's own TEST hard lock (never re-typed
// here); CC_TEST_PHONES (comma list) adds more. Fail-soft if that
// module cannot load: name/flag rules still apply.
let testPhoneCheck = null;
function isTestPhone(phone) {
  const k = phoneKey(phone); if (!k) return false;
  const extra = str(process.env.CC_TEST_PHONES).split(',').map(phoneKey).filter(Boolean);
  if (extra.includes(k)) return true;
  if (testPhoneCheck === null) {
    try { const m = require('./cc-contract-sign'); testPhoneCheck = typeof m.testRecipientOk === 'function' ? m.testRecipientOk : false; }
    catch (e) { testPhoneCheck = false; }
  }
  try { return !!(testPhoneCheck && testPhoneCheck('', phone)); } catch (e) { return false; }
}
function isJunk(name, address, phone) {
  const n = str(name), a = str(address);
  if (!n && !a) return true;
  if (isTestPhone(phone)) return true;
  if (/\btest\b/i.test(n) || /\btest\b/i.test(a)) return true;
  if (/^john\s+smith$/i.test(n) || /^(placeholder|sample|demo|example|unknown|n\/?a|none)$/i.test(n)) return true;
  if (/^(troy|paula)\s+(allister\s+)?thomas$/i.test(n) || /^halima\s+hutchinson$/i.test(n)) return true;
  if (/^\+?1?[\s().-]*\d{3}[\s().-]*\d{3}[\s.-]*\d{4}$/.test(n) && !a) return true; // phone-as-name, no property
  return false;
}
function apptStart(r) { return r.startMs != null && Number(r.startMs) > 0 ? Number(r.startMs) : parseMs(r.startISO || r.startTime); }
function apptEnd(r, start) { const e = r.endMs != null && Number(r.endMs) > 0 ? Number(r.endMs) : parseMs(r.endISO || r.endTime); return e != null ? e : (start != null ? start + 30 * 60000 : null); }
const deadAppt = (r) => ['cancelled', 'canceled', 'invalid', 'deleted'].includes(str(r.status).toLowerCase());
function publicAppt(r) {
  const startMs = apptStart(r);
  const createdMs = parseMs(r.createdAt);
  return {
    id: r.id, name: str(r.name), contactName: str(r.name),
    title: str(r.title) || (r.name ? 'Seller call — ' + r.name : 'Appointment'),
    phone: str(r.phone), address: str(r.address1 || r.address), address1: str(r.address1 || r.address),
    city: str(r.city), state: str(r.state), zip: str(r.postalCode || r.zip),
    market: normalizeMarket(r.market), status: str(r.status) || 'confirmed', source: str(r.source) || 'command-center',
    startMs, endMs: apptEnd(r, startMs),
    startISO: startMs != null ? new Date(startMs).toISOString() : null,
    startTime: startMs != null ? new Date(startMs).toISOString() : null,
    createdAt: createdMs, bookedAt: createdMs ? new Date(createdMs).toISOString() : null,
  };
}

async function loadRecords(event) {
  const enrollS = makeStore('cc-enrollments', event);
  const convS = makeStore('cc-conversations', event);
  const apptS = makeStore('cc-appointments', event);
  const signS = makeStore('cc-contract-signing', event);
  const trackS = makeStore('closing-tracker', event);
  const stageS = makeStore('cc-deal-stages', event);
  const truncated = {};
  async function keyed(s, indexKey, indexField, keyRe) {
    const keys = new Set();
    const idx = await readJson(s, indexKey);
    const bag = idx && idx[indexField];
    if (bag && typeof bag === 'object' && !Array.isArray(bag)) Object.keys(bag).forEach((k) => keys.add(k));
    (await listKeys(s)).forEach((k) => { if (keyRe.test(k)) keys.add(k); });
    const all = [...keys].filter((k) => keyRe.test(k));
    if (all.length > SCAN_CAP) truncated[indexField] = all.length;
    return (await pmap(all.slice(0, SCAN_CAP), 50, (k) => readJson(s, k))).filter(Boolean);
  }
  const [enrollments, threads, apptIdx, docKeys, dealIdx, overridesDoc, emailKeys, mailKeys] = await Promise.all([
    keyed(enrollS, 'index', 'enrollments', /^\d{10,11}$/),
    keyed(convS, 'index', 'threads', /^\d{10,11}$/),
    readJson(apptS, 'index'),
    listKeys(signS, 'doc-'),
    readJson(trackS, 'deal:index'),
    readJson(stageS, 'overrides'),
    listKeys(makeStore('cc-email-loi-log', event), 'sends/'),
    listKeys(makeStore('direct-mail-log', event), 'sends/'),
  ]);
  const apptIds = apptIdx && Array.isArray(apptIdx.ids) ? apptIdx.ids : [];
  const dealIds = dealIdx && Array.isArray(dealIdx.ids) ? dealIdx.ids : [];
  const emailS = makeStore('cc-email-loi-log', event), mailS = makeStore('direct-mail-log', event);
  const [appointments, docs, tracker, emailLoi, mailLoi] = await Promise.all([
    pmap(apptIds.slice(0, SCAN_CAP), 50, (id) => readJson(apptS, String(id).startsWith('appt-') ? id : 'appt-' + id)),
    pmap(docKeys.slice(0, 1000), 50, (k) => readJson(signS, k)),
    pmap(dealIds.slice(0, 1000), 50, (id) => readJson(trackS, 'deal:' + id)),
    pmap(emailKeys.slice(0, 2000), 50, (k) => readJson(emailS, k)),
    pmap(mailKeys.slice(0, 2000), 50, (k) => readJson(mailS, k)),
  ]);
  return {
    enrollments, threads, truncated,
    appointments: appointments.filter(Boolean), docs: docs.filter(Boolean),
    tracker: tracker.filter(Boolean), emailLoi: emailLoi.filter(Boolean), mailLoi: mailLoi.filter(Boolean),
    overrides: (overridesDoc && overridesDoc.overrides) || {},
  };
}

function buildBoardFrom(data, nowMs) {
  const today = etDate(nowMs);
  const deals = new Map();      // id -> deal
  const byPhone = new Map(), byAddr = new Map();
  function register(d) {
    deals.set(d.id, d);
    const pk = phoneKey(d.phone); if (pk) byPhone.set(pk, d);
    const ak = addrKey(d.address); if (ak && !byAddr.has(ak)) byAddr.set(ak, d);
    return d;
  }
  function find(phone, address) {
    const pk = phoneKey(phone);
    if (pk && byPhone.has(pk)) return byPhone.get(pk);
    const ak = addrKey(address);
    return ak ? byAddr.get(ak) || null : null;
  }
  function ensure(phone, address, seed) {
    let d = find(phone, address);
    if (d) {
      if (!d.phone && phone) { d.phone = str(phone); const pk = phoneKey(phone); if (pk) byPhone.set(pk, d); }
      if (!d.address && address) { d.address = str(address); const ak = addrKey(address); if (ak && !byAddr.has(ak)) byAddr.set(ak, d); }
      for (const k of ['name', 'city', 'state', 'zip', 'market']) if (!d[k] && seed && seed[k]) d[k] = seed[k];
      return d;
    }
    const pk = phoneKey(phone), ak = addrKey(address);
    d = {
      id: pk || (ak ? 'addr:' + ak : 'rec:' + deals.size),
      phone: str(phone), name: '', address: str(address), city: '', state: '', zip: '', market: '',
      stageId: null, lastActivityAt: null, source: '', ...(seed || {}),
    };
    if (!d.address) d.address = str(address);
    return register(d);
  }
  function raise(d, stageId, source, at, extra) {
    if (extra) for (const [k, v] of Object.entries(extra)) if (v != null && v !== '') d[k] = v;
    if (at && (!d.lastActivityAt || at > d.lastActivityAt)) d.lastActivityAt = at;
    if (!d.stageId || RANK[stageId] > RANK[d.stageId]) { d.stageId = stageId; d.source = source; }
  }
  const threadByKey = new Map();
  for (const t of data.threads) { const k = phoneKey(t.phone) || str(t.key); if (k) threadByKey.set(k, t); }

  // Enrollments = identity + pricing; stage decided below.
  const enrollByKey = new Map();
  for (const r of data.enrollments) {
    const k = phoneKey(r.phone) || str(r.key); if (k) enrollByKey.set(k, r);
  }
  function seedFrom(rec, thread) {
    const p = (rec && rec.pricing) || {};
    return {
      name: str(rec && rec.name) || str(thread && thread.name),
      city: str(rec && rec.city), state: str(rec && rec.state),
      zip: str(rec && (rec.postalCode || rec.zip)),
      market: normalizeMarket((rec && rec.market) || (thread && thread.market)),
      ...(num(p.arv) ? { arv: num(p.arv) } : {}),
      ...(num(p.mao) ? { mao: num(p.mao) } : {}),
      ...(num(p.lao) ? { lao: num(p.lao) } : {}),
      ...(rec && (rec.lat ?? rec.latitude) != null && Number.isFinite(Number(rec.lat ?? rec.latitude)) ? { lat: Number(rec.lat ?? rec.latitude) } : {}),
      ...(rec && (rec.lng ?? rec.longitude) != null && Number.isFinite(Number(rec.lng ?? rec.longitude)) ? { lng: Number(rec.lng ?? rec.longitude) } : {}),
    };
  }
  // Replied + new leads first (identity), higher stages raise them.
  const repliedKeys = new Set();
  for (const t of data.threads) {
    const msgs = Array.isArray(t.messages) ? t.messages : [];
    const inbound = msgs.filter((m) => m && m.dir === 'in');
    if (!inbound.length || t.archived === true) continue;
    const k = phoneKey(t.phone) || str(t.key);
    const rec = enrollByKey.get(k) || null;
    if (isSealed(rec, t)) continue;
    const address = str(rec && (rec.address1 || rec.address));
    const name = str(rec && rec.name) || str(t.name);
    if (isJunk(name, address, t.phone)) continue;
    const market = normalizeMarket((rec && rec.market) || t.market);
    if (INACTIVE.has(market)) continue;
    repliedKeys.add(k);
    const d = ensure(t.phone, address, seedFrom(rec, t));
    d.threadId = k;
    raise(d, 'replied', 'thread-inbound', Math.max(...inbound.map((m) => Number(m.at) || 0), Number(t.updatedAt) || 0) || null);
  }
  for (const r of data.enrollments) {
    const stage = str(r.stage || r.status).toLowerCase();
    if (!['queued', 'sent', 'ended-already-texted'].includes(stage) || r.stub === true) continue;
    const k = phoneKey(r.phone) || str(r.key);
    if (repliedKeys.has(k)) continue;
    const t = threadByKey.get(k) || null;
    if (t && (t.messages || []).some((m) => m && m.dir === 'in')) continue; // replied but sealed/inactive: not new
    if (isSealed(r, t)) continue;
    const address = str(r.address1 || r.address);
    if (isJunk(r.name, address, r.phone)) continue;
    if (INACTIVE.has(normalizeMarket(r.market))) continue;
    const d = ensure(r.phone, address, seedFrom(r, t));
    if (t) d.threadId = k;
    raise(d, 'new-lead', stage === 'queued' ? 'enrolled' : 'texted',
      parseMs(r.sentAt) || parseMs(r.updatedAt) || parseMs(r.enrolledAt) || parseMs(r.createdAt));
  }
  // Appointments (CC store only). Missing endMs never drops a call.
  const liveAppts = data.appointments.filter((r) => r && !deadAppt(r) && apptStart(r) != null && !isJunk(r.name, r.address1 || r.address, r.phone));
  for (const r of liveAppts) {
    const start = apptStart(r);
    if (etDate(start) < today) continue; // past calls keep their derived stage
    const rec = enrollByKey.get(phoneKey(r.phone)) || null;
    const d = ensure(r.phone, r.address1 || r.address || (rec && (rec.address1 || rec.address)),
      { ...seedFrom(rec, threadByKey.get(phoneKey(r.phone))), name: str(r.name) || str(rec && rec.name), city: str(r.city) || str(rec && rec.city), state: str(r.state) || str(rec && rec.state), zip: str(r.postalCode || r.zip) || str(rec && (rec.postalCode || rec.zip)), market: normalizeMarket(r.market || (rec && rec.market)) });
    if (phoneKey(r.phone) && threadByKey.has(phoneKey(r.phone))) d.threadId = phoneKey(r.phone);
    raise(d, 'appointment-set', 'cc-appointment', parseMs(r.createdAt) || start, { appointmentAt: start, appointmentId: r.id });
  }
  // Proven LOI sends only.
  const offers = [
    ...data.emailLoi.filter((e) => e.mode === 'live' && e.status === 'sent' && e.testOnly !== true)
      .map((e) => ({ name: e.ownerName, address: e.propertyAddress, price: num(e.offerAmount), at: parseMs(e.date), contactId: e.contactId, source: 'loi-email' })),
    ...data.mailLoi.filter((e) => e.live === true && e.kind === 'loi')
      .map((e) => ({ name: e.ownerName || '', address: e.propertyAddress, price: num(e.offerAmount), at: parseMs(e.date), contactId: e.contactId, source: 'loi-mail' })),
  ];
  for (const o of offers) {
    if (isJunk(o.name, o.address, '')) continue;
    const phone = phoneKey(o.contactId) ? o.contactId : '';
    const d = ensure(phone, o.address, { name: str(o.name) });
    raise(d, 'offer-made', o.source, o.at, { price: o.price, offerAmount: o.price });
  }
  // Signed purchase contracts only — every seller, never TEST.
  for (const doc of data.docs) {
    if (doc.test === true || str(doc.kind || 'purchase') !== 'purchase') continue;
    const sellers = (doc.signers || []).filter((s) => s.role === 'seller1' || s.role === 'seller2');
    if (!sellers.length || !sellers.every((s) => s.status === 'signed')) continue;
    const name = str(sellers[0].name);
    if (isJunk(name, doc.propertyAddress, doc.recipientPhone)) continue;
    const d = ensure(doc.recipientPhone, doc.propertyAddress, { name, market: normalizeMarket(doc.market) });
    raise(d, 'under-contract', 'signed-contract',
      Math.max(...sellers.map((s) => parseMs(s.signedAt) || 0), parseMs(doc.updatedAt) || 0) || null,
      { price: num(doc.price), contractId: doc.id });
  }
  // Closing tracker closed only (no phone on tracker records).
  for (const r of data.tracker) {
    if (str(r.status).toLowerCase() !== 'closed') continue;
    if (isJunk(r.seller, r.address, '')) continue;
    const d = ensure('', r.address, { name: str(r.seller), city: str(r.city), state: str(r.state), zip: str(r.zip), market: normalizeMarket(r.market) });
    raise(d, 'closed', 'closing-tracker', parseMs(r.closingDate) || parseMs(r.updatedAt),
      { price: num(r.contractPrice), contractPrice: num(r.contractPrice), trackerId: r.id });
  }
  // Manual overrides win.
  for (const [key, o] of Object.entries(data.overrides || {})) {
    if (!o || RANK[o.stageId] == null) continue;
    const d = deals.get(key) || byPhone.get(phoneKey(key)) || byAddr.get(key.replace(/^addr:/, '')) || null;
    if (!d) continue;
    d.stageId = o.stageId; d.source = 'manual'; d.manualAt = o.at || null;
  }
  const all = [...deals.values()].filter((d) => d.stageId);
  for (const d of all) d.stage = (STAGES.find((s) => s.id === d.stageId) || {}).label || d.stageId;
  const byStage = {}, byMarket = {};
  STAGES.forEach((s) => { byStage[s.id] = 0; });
  const blankStages = () => Object.fromEntries(STAGES.map((x) => [x.id, 0]));
  ACTIVE_MARKETS.forEach((m) => { byMarket[m.id] = { total: 0, byStage: blankStages() }; });
  for (const d of all) {
    byStage[d.stageId]++;
    const m = d.market || 'unknown';
    if (!byMarket[m]) byMarket[m] = { total: 0, byStage: blankStages() };
    byMarket[m].total++; byMarket[m].byStage[d.stageId]++;
  }
  const sorted = all.slice().sort((a, b) => (b.lastActivityAt || 0) - (a.lastActivityAt || 0));
  const shown = [], newLeads = sorted.filter((d) => d.stageId === 'new-lead');
  for (const d of sorted) if (d.stageId !== 'new-lead') shown.push(d);
  shown.push(...newLeads.slice(0, NEW_LEAD_CAP));
  const booked = liveAppts.filter((r) => { const c = parseMs(r.createdAt); return c && etDate(c) === today; })
    .sort((a, b) => parseMs(a.createdAt) - parseMs(b.createdAt)).map(publicAppt);
  const happening = liveAppts.filter((r) => etDate(apptStart(r)) === today)
    .sort((a, b) => apptStart(a) - apptStart(b)).map(publicAppt);
  const closedDeals = all.filter((d) => d.stageId === 'closed');
  const uc = all.filter((d) => d.stageId === 'under-contract');
  return {
    ok: true, updatedAt: new Date(nowMs).toISOString(), dateEt: today, source: 'command-center',
    markets: ACTIVE_MARKETS, stages: STAGES, deals: shown,
    counts: { total: all.length, byStage, byMarket, newLeadShown: Math.min(newLeads.length, NEW_LEAD_CAP), newLeadTotal: newLeads.length },
    bookedToday: { count: booked.length, names: booked.map((a) => a.name).filter(Boolean), appointments: booked },
    todayAppointments: happening,
    closed: { count: closedDeals.length, volume: closedDeals.reduce((n, d) => n + (num(d.contractPrice ?? d.price) || 0), 0), names: closedDeals.map((d) => d.name).filter(Boolean) },
    underContract: { count: uc.length, names: uc.map((d) => d.name).filter(Boolean) },
    ...(data.truncated && Object.keys(data.truncated).length ? { truncated: data.truncated } : {}),
  };
}

async function buildBoard(event, opts) {
  const nowMs = nowFn();
  if (!(opts && opts.fresh) && memCache && nowMs - memCache.at < CACHE_MS) return { ...memCache.payload, cached: true };
  const stageS = makeStore('cc-deal-stages', event);
  if (!(opts && opts.fresh)) {
    const c = await readJson(stageS, 'board-cache');
    if (c && c.payload && nowMs - c.at < CACHE_MS && c.payload.dateEt === etDate(nowMs)) { memCache = c; return { ...c.payload, cached: true }; }
  }
  if (!storeFactory) {
    // First signed-in board load also runs the one-time legacy
    // appointment import (cc-appointments; flagged, throttled).
    try { await require('./cc-appointments').importLegacyAppointmentsOnce(event); } catch (e) {}
  }
  let payload;
  try {
    let timer;
    try {
      payload = await Promise.race([
        loadRecords(event).then((d) => buildBoardFrom(d, nowMs)),
        new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('pipeline scan timed out')), SCAN_DEADLINE_MS); }),
      ]);
    } finally { clearTimeout(timer); }
  } catch (e) {
    const c = memCache || await readJson(stageS, 'board-cache');
    if (c && c.payload) return { ...c.payload, stale: true, staleReason: String(e.message || e).slice(0, 120) };
    throw e;
  }
  memCache = { at: nowMs, payload };
  try { await writeJson(stageS, 'board-cache', memCache); } catch (e) {}
  return payload;
}
// Small-store guard for follow-ups: signed/closed/manual-blocked
// phone keys + address keys, without scanning the whole board.
async function blockingDeals(event, factory) {
  const save = storeFactory; if (factory) storeFactory = factory;
  try {
    const signS = makeStore('cc-contract-signing', event);
    const trackS = makeStore('closing-tracker', event);
    const [docKeys, dealIdx, ov] = await Promise.all([
      listKeys(signS, 'doc-'), readJson(trackS, 'deal:index'), readJson(makeStore('cc-deal-stages', event), 'overrides')]);
    const docs = (await pmap(docKeys.slice(0, 1000), 50, (k) => readJson(signS, k))).filter(Boolean);
    const tracker = (await pmap(((dealIdx && dealIdx.ids) || []).slice(0, 1000), 50, (id) => readJson(trackS, 'deal:' + id))).filter(Boolean);
    const phones = new Set(), addresses = new Set();
    for (const doc of docs) {
      if (doc.test === true || str(doc.kind || 'purchase') !== 'purchase') continue;
      const sellers = (doc.signers || []).filter((s) => s.role === 'seller1' || s.role === 'seller2');
      if (!sellers.length || !sellers.every((s) => s.status === 'signed')) continue;
      if (phoneKey(doc.recipientPhone)) phones.add(phoneKey(doc.recipientPhone));
      if (addrKey(doc.propertyAddress)) addresses.add(addrKey(doc.propertyAddress));
    }
    for (const r of tracker) if (['closed', 'under contract', 'closing'].includes(str(r.status).toLowerCase()) && addrKey(r.address)) addresses.add(addrKey(r.address));
    for (const [k, o] of Object.entries((ov && ov.overrides) || {})) {
      if (!o || !['under-contract', 'closed'].includes(o.stageId)) continue;
      if (phoneKey(k)) phones.add(phoneKey(k)); else if (k.startsWith('addr:')) addresses.add(k.slice(5));
    }
    return { phones, addresses };
  } finally { storeFactory = save; }
}

const JSON_HEADERS = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' };
const json = (s, o) => ({ statusCode: s, headers: JSON_HEADERS, body: JSON.stringify(o) });
exports.handler = async (event) => {
  try {
    if (event.httpMethod === 'OPTIONS') return json(200, {});
    const tier = ccAuth.authTier(event);
    if (tier !== 'full') return json(tier === 'irish' ? 403 : 401, { error: tier === 'irish' ? 'Calling access only.' : 'Not signed in — open the dashboard and sign in first.' });
    const params = event.queryStringParameters || {};
    let body = {};
    if (event.body) { try { body = JSON.parse(event.body); } catch (e) { return json(400, { error: 'Bad JSON body.' }); } }
    const action = params.action || body.action || 'board';
    if (action === 'board') return json(200, await buildBoard(event, { fresh: params.fresh === '1' }));
    if (action === 'move') {
      const stageId = str(body.stageId || body.stage);
      const key = phoneKey(body.phone) || str(body.dealId || body.id);
      if (!key) return json(400, { error: 'dealId or phone is required.' });
      if (stageId !== 'auto' && RANK[stageId] == null) return json(400, { error: 'Unknown stageId: ' + stageId });
      const s = makeStore('cc-deal-stages', event);
      const doc = (await readJson(s, 'overrides')) || { overrides: {} };
      if (!doc.overrides || typeof doc.overrides !== 'object') doc.overrides = {};
      if (stageId === 'auto') delete doc.overrides[key];
      else doc.overrides[key] = { stageId, at: nowFn(), by: ccAuth.userId ? ccAuth.userId(event) : 'troy' };
      doc.updatedAt = nowFn();
      await writeJson(s, 'overrides', doc);
      memCache = null;
      try { await writeJson(s, 'board-cache', { at: 0, payload: null }); } catch (e) {}
      return json(200, { ok: true, dealId: key, stageId });
    }
    return json(400, { error: 'Unknown action.' });
  } catch (e) {
    return json(503, { error: 'Pipeline storage is not ready yet', detail: String((e && e.message) || e).slice(0, 200) });
  }
};
module.exports = { handler: exports.handler, buildBoard, buildBoardFrom, blockingDeals, addrKey, phoneKey, STAGES, ACTIVE_MARKETS };
module.exports._test = {
  setStoreFactory(fn) { storeFactory = fn || null; memCache = null; },
  setNow(fn) { nowFn = fn || (() => Date.now()); memCache = null; },
  parseMs, etDate, isJunk, normalizeMarket, publicAppt,
};
