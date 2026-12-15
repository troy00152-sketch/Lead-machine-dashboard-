// cc-dossier-lib.js — Second Brain Phase 1 (Troy go Dec 14, 2026
// 10:34 PM ET): Unified Deal Dossier event store.
//
// One chronological timeline per property address. Stored events live
// in Netlify Blobs store 'cc-dossier', key 'addr:<normalized>', value
// {address, events:[{id, at, type, source, title, body, meta}]}.
// Read-through backfill (thread messages, deal-room offers, seller
// photos) is merged at read time in cc-dossier-api.js — this lib only
// owns stored events + the Troy alert (bell flag + phone push).
//
// Alerts go to TROY only (Troy correction Dec 14: NOT Halima). Bell =
// cc-notifications 'flags' (same store cc-watchdog writes; flag shape
// mirrors watchdog flags so the existing bell renders it). Push =
// cc-push.sendToAll (Troy's subscribed phone). Both fail-soft: a dead
// alert never blocks the dossier write.
'use strict';

const crypto = require('crypto');

let blobs = null;
try { blobs = require('@netlify/blobs'); } catch (e) { blobs = null; }

const STORE_NAME = 'cc-dossier';
const NOTIF_STORE = 'cc-notifications';
const FLAGS_KEY = 'flags';
const MAX_EVENTS = 500;
const EVENT_TYPES = [
  'sms', 'call', 'photo', 'contract', 'underwriting', 'buyer',
  'note', 'county', 'system', 'voice',
];

// Address normalization: same house typed different ways must land on
// one dossier. Lowercase, drop punctuation, expand nothing, collapse
// whitespace, strip trailing zip+4 to zip. Street number + name stay
// discriminating (direction/type kept).
function normalizeAddress(address) {
  let s = String(address || '').toLowerCase().trim();
  s = s.replace(/,/g, ' ').replace(/[#.'"]/g, ' ');
  s = s.replace(/\b(\d{5})-\d{4}\b/g, '$1');
  s = s.replace(/\s+/g, ' ').trim();
  return s;
}
const STREET_SUFFIX = ['st', 'street', 'ave', 'avenue', 'blvd', 'rd', 'road', 'dr', 'drive', 'ln', 'lane', 'ct', 'court', 'pl', 'place', 'hwy', 'trl', 'trail', 'cir', 'circle', 'pkwy', 'ter', 'terrace'];
// Canonical key = house number + street tokens through the suffix, so
// "2224 W 44th St" and "2224 W 44th St, Jacksonville, FL 32209" are
// ONE dossier. No suffix found -> full normalized string.
function dossierKey(address) {
  const n = normalizeAddress(address);
  if (!n) return null;
  const tokens = n.split(' ');
  if (/^\d+[a-z]?$/.test(tokens[0])) {
    for (let i = 1; i < Math.min(tokens.length, 6); i++) {
      if (STREET_SUFFIX.includes(tokens[i])) return 'addr:' + tokens.slice(0, i + 1).join(' ');
    }
  }
  return 'addr:' + n;
}

const deps = { storeFactory: null, notifStoreFactory: null, push: null, buyerStoreFactory: null };
function makeStore(name, factory, event) {
  if (factory) return factory();
  if (!blobs) throw new Error('The @netlify/blobs module is not installed.');
  try { if (typeof blobs.connectLambda === 'function' && event) blobs.connectLambda(event); } catch (e) { /* best-effort */ }
  return blobs.getStore(name);
}
function dossierStore(event) { return makeStore(STORE_NAME, deps.storeFactory, event); }
function notifStore(event) { return makeStore(NOTIF_STORE, deps.notifStoreFactory, event); }
function buyerStore(event) { return makeStore('cc-buyer-activity', deps.buyerStoreFactory, event); }
function phoneKeyOf(phone){const d=String(phone||'').replace(/\D/g,'');return d.length===11&&d[0]==='1'?d.slice(1):d;}

async function readJson(s, key) {
  try {
    const v = await s.get(key, { type: 'json' });
    return v && typeof v === 'object' ? v : null;
  } catch (e) { return null; }
}
async function writeJson(s, key, obj) {
  await s.set(key, JSON.stringify(obj), { contentType: 'application/json' });
}

function cleanEvent(input) {
  const r = input || {};
  const type = EVENT_TYPES.includes(r.type) ? r.type : 'note';
  const title = String(r.title || '').trim().slice(0, 200);
  const body = String(r.body || '').trim().slice(0, 4000);
  if (!title && !body) return null;
  return {
    id: r.id && typeof r.id === 'string' ? r.id.slice(0, 80) : crypto.randomUUID(),
    at: typeof r.at === 'number' && r.at > 0 ? r.at : Date.now(),
    type,
    source: String(r.source || 'manual').slice(0, 60),
    title: title || body.slice(0, 120),
    body,
    meta: r.meta && typeof r.meta === 'object' ? r.meta : {},
  };
}

async function loadDossier(address, event) {
  const key = dossierKey(address);
  if (!key) return null;
  const rec = await readJson(dossierStore(event), key);
  if (rec && Array.isArray(rec.events)) return rec;
  return { address: String(address || ''), events: [] };
}

// Append one stored event. Dedup by id (read-through merges use their
// own ids; stored appends with a repeated id are no-ops).
async function appendEvent(address, input, event) {
  const key = dossierKey(address);
  if (!key) throw new Error('Address required.');
  const ev = cleanEvent(input);
  if (!ev) throw new Error('Event needs a title or body.');
  const s = dossierStore(event);
  const rec = (await readJson(s, key)) || { address: String(address || ''), events: [] };
  if (!Array.isArray(rec.events)) rec.events = [];
  if (rec.events.some((e) => e && e.id === ev.id)) return { event: ev, deduped: true, count: rec.events.length };
  rec.events.push(ev);
  rec.events.sort((a, b) => (a.at || 0) - (b.at || 0));
  if (rec.events.length > MAX_EVENTS) rec.events = rec.events.slice(-MAX_EVENTS);
  rec.address = rec.address || String(address || '');
  rec.updatedAt = Date.now();
  await writeJson(s, key, rec);
  return { event: ev, deduped: false, count: rec.events.length };
}

async function deleteEvent(address, id, event) {
  const key = dossierKey(address);
  if (!key || !id) return { deleted: false };
  const s = dossierStore(event);
  const rec = await readJson(s, key);
  if (!rec || !Array.isArray(rec.events)) return { deleted: false };
  const before = rec.events.length;
  rec.events = rec.events.filter((e) => e && e.id !== id);
  if (rec.events.length === before) return { deleted: false };
  rec.updatedAt = Date.now();
  await writeJson(s, key, rec);
  return { deleted: true, count: rec.events.length };
}

// Bell flag (cc-notifications) + phone push, Troy only. Flag shape
// mirrors cc-watchdog flags (id/key/phone/name/market/preview/
// flaggedAt/status) plus type:'dossier' + address so the bell can
// label it; unknown fields are ignored by existing renderers.
async function alertTroy(input, event) {
  const r = input || {};
  const address = String(r.address || '');
  const title = String(r.title || 'Dossier update').slice(0, 160);
  const preview = String(r.preview || r.body || '').slice(0, 200);
  const result = { bell: false, push: null };
  try {
    const ns = notifStore(event);
    const rec = await readJson(ns, FLAGS_KEY);
    const flags = rec && Array.isArray(rec.flags) ? rec.flags : [];
    flags.push({
      id: crypto.randomUUID(),
      type: 'dossier',
      key: dossierKey(address) || '',
      phone: String(r.phone || ''),
      name: address,
      market: String(r.market || ''),
      preview: title + (preview ? ' — ' + preview : ''),
      dir: 'in',
      inboundAt: Date.now(),
      flaggedAt: Date.now(),
      status: 'open',
      address,
    });
    await writeJson(ns, FLAGS_KEY, { flags: flags.slice(-300) });
    result.bell = true;
  } catch (e) {
    result.bellError = String((e && e.message) || e).slice(0, 160);
  }
  try {
    const push = deps.push || require('./cc-push');
    result.push = await push.sendToAll({
      title: 'Dossier — ' + (address || 'property'),
      body: title + (preview ? ' — ' + preview : ''),
      icon: '/assets/icons/icon-192.png',
      badge: '/assets/icons/icon-192.png',
      tag: 'cc-dossier-' + (dossierKey(address) || 'x'),
      url: r.url || '/conversations.html',
      type: 'dossier',
      at: Date.now(),
    }, event);
  } catch (e) {
    result.push = { error: String((e && e.message) || e).slice(0, 160) };
  }
  return result;
}


// ---- Phase 2: linked phones (safe explicit linkage only) ----
async function linkPhone(address, phone, event) {
  const key = dossierKey(address); const pk = phoneKeyOf(phone);
  if (!key || pk.length !== 10) return { linked: false };
  const s = dossierStore(event);
  const rec = (await readJson(s, key)) || { address: String(address || ''), events: [] };
  if (!Array.isArray(rec.events)) rec.events = [];
  if (!Array.isArray(rec.linkedPhones)) rec.linkedPhones = [];
  if (!rec.linkedPhones.includes(pk)) rec.linkedPhones.push(pk);
  rec.updatedAt = Date.now();
  await writeJson(s, key, rec);
  return { linked: true, linkedPhones: rec.linkedPhones };
}
async function updateEventMeta(address, id, metaPatch, event) {
  const key = dossierKey(address);
  if (!key || !id) return { updated: false };
  const s = dossierStore(event);
  const rec = await readJson(s, key);
  if (!rec || !Array.isArray(rec.events)) return { updated: false };
  const ev = rec.events.find((e) => e && e.id === id);
  if (!ev) return { updated: false };
  ev.meta = Object.assign({}, ev.meta || {}, metaPatch || {});
  rec.updatedAt = Date.now();
  await writeJson(s, key, rec);
  return { updated: true, event: ev };
}
// ---- Phase 2: buyer_deal_activity (direct end buyers only) ----
const BID_KINDS = ['bid', 'pass', 'walk', 'objection', 'close', 'sent'];
function buyerKeyOf(rec) {
  const pk = phoneKeyOf(rec && rec.buyerPhone);
  if (pk.length === 10) return 'buyer:' + pk;
  const slug = String((rec && rec.buyerName) || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  return slug ? 'buyer:name:' + slug : null;
}
async function logBuyerActivity(input, event) {
  const r = input || {};
  const kind = BID_KINDS.includes(r.kind) ? r.kind : 'bid';
  const key = buyerKeyOf(r);
  if (!key) throw new Error('Buyer phone or name required.');
  const rec = {
    id: r.id && typeof r.id === 'string' ? r.id.slice(0, 90) : crypto.randomUUID(),
    at: typeof r.at === 'number' && r.at > 0 ? r.at : Date.now(),
    kind, buyerName: String(r.buyerName || '').slice(0, 120),
    buyerPhone: phoneKeyOf(r.buyerPhone), address: String(r.address || '').slice(0, 200),
    addressKey: dossierKey(r.address) || '',
    amount: isFinite(Number(r.amount)) && Number(r.amount) > 0 ? Number(r.amount) : null,
    asking: isFinite(Number(r.asking)) && Number(r.asking) > 0 ? Number(r.asking) : null,
    note: String(r.note || '').slice(0, 1000),
    rehabTolerance: String(r.rehabTolerance || '').slice(0, 60),
    source: String(r.source || 'manual').slice(0, 60),
  };
  const s = buyerStore(event);
  const cur = (await readJson(s, key)) || { buyerName: rec.buyerName, buyerPhone: rec.buyerPhone, activity: [] };
  if (!Array.isArray(cur.activity)) cur.activity = [];
  if (cur.activity.some((a) => a && a.id === rec.id)) return { record: rec, deduped: true };
  cur.activity.push(rec);
  cur.activity.sort((a, b) => (a.at || 0) - (b.at || 0));
  if (cur.activity.length > 500) cur.activity = cur.activity.slice(-500);
  cur.buyerName = cur.buyerName || rec.buyerName;
  cur.updatedAt = Date.now();
  await writeJson(s, key, cur);
  // index by address for deal-side lookup
  if (rec.addressKey) {
    const ik = 'addr-index:' + rec.addressKey;
    const idx = (await readJson(s, ik)) || { buyers: [] };
    if (!Array.isArray(idx.buyers)) idx.buyers = [];
    if (!idx.buyers.includes(key)) { idx.buyers.push(key); await writeJson(s, ik, idx); }
  }
  return { record: rec, deduped: false };
}
function strikeSummary(activity) {
  const acts = Array.isArray(activity) ? activity : [];
  const bids = acts.filter((a) => a && (a.kind === 'bid' || a.kind === 'close') && a.amount > 0);
  const closes = acts.filter((a) => a && a.kind === 'close');
  const bidCount = acts.filter((a) => a && a.kind === 'bid').length;
  const last = acts.length ? acts[acts.length - 1] : null;
  let range = null;
  if (bids.length) {
    const amts = bids.map((b) => b.amount);
    range = { low: Math.min.apply(null, amts), high: Math.max.apply(null, amts), count: bids.length };
  }
  const tol = acts.map((a) => a && a.rehabTolerance).filter(Boolean).slice(-1)[0] || '';
  return {
    hasHistory: acts.length > 0, strikeRange: range, rehabTolerance: tol,
    bidToClose: bidCount ? { bids: bidCount, closes: closes.length, rate: closes.length / bidCount } : null,
    lastBehavior: last ? { kind: last.kind, amount: last.amount, at: last.at, address: last.address, note: last.note } : null,
    // VICTORIA weight: proven bids/closes lift ranking; no history = 0 (honest)
    victoriaBoost: Math.min(15, bids.length * 3 + closes.length * 6),
  };
}
async function buyerActivityFor(phones, address, event) {
  const s = buyerStore(event);
  const keys = new Set();
  for (const ph of (phones || [])) { const pk = phoneKeyOf(ph); if (pk.length === 10) keys.add('buyer:' + pk); }
  if (address) {
    const idx = await readJson(s, 'addr-index:' + (dossierKey(address) || ''));
    for (const k of (idx && Array.isArray(idx.buyers) ? idx.buyers : [])) keys.add(k);
  }
  const out = {};
  for (const k of keys) {
    const rec = await readJson(s, k);
    if (!rec) continue;
    out[k.replace(/^buyer:/, '')] = {
      buyerName: rec.buyerName || '', buyerPhone: rec.buyerPhone || '',
      activity: rec.activity || [], summary: strikeSummary(rec.activity || []),
    };
  }
  return out;
}

module.exports = {
  STORE_NAME, EVENT_TYPES, MAX_EVENTS,
  normalizeAddress, dossierKey, cleanEvent,
  loadDossier, appendEvent, deleteEvent, alertTroy, linkPhone, updateEventMeta,
  logBuyerActivity, buyerActivityFor, strikeSummary, buyerKeyOf, phoneKeyOf, BID_KINDS,
  _test: {
    setStoreFactory(fn) { deps.storeFactory = fn || null; },
    setNotifStoreFactory(fn) { deps.notifStoreFactory = fn || null; },
    setPush(p) { deps.push = p || null; },
    setBuyerStoreFactory(fn) { deps.buyerStoreFactory = fn || null; },
    reset() { deps.storeFactory = null; deps.notifStoreFactory = null; deps.push = null; deps.buyerStoreFactory = null; },
  },
};
