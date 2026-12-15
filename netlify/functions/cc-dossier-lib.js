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
  'note', 'county', 'system',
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

const deps = { storeFactory: null, notifStoreFactory: null, push: null };
function makeStore(name, factory, event) {
  if (factory) return factory();
  if (!blobs) throw new Error('The @netlify/blobs module is not installed.');
  try { if (typeof blobs.connectLambda === 'function' && event) blobs.connectLambda(event); } catch (e) { /* best-effort */ }
  return blobs.getStore(name);
}
function dossierStore(event) { return makeStore(STORE_NAME, deps.storeFactory, event); }
function notifStore(event) { return makeStore(NOTIF_STORE, deps.notifStoreFactory, event); }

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

module.exports = {
  STORE_NAME, EVENT_TYPES, MAX_EVENTS,
  normalizeAddress, dossierKey, cleanEvent,
  loadDossier, appendEvent, deleteEvent, alertTroy,
  _test: {
    setStoreFactory(fn) { deps.storeFactory = fn || null; },
    setNotifStoreFactory(fn) { deps.notifStoreFactory = fn || null; },
    setPush(p) { deps.push = p || null; },
    reset() { deps.storeFactory = null; deps.notifStoreFactory = null; deps.push = null; },
  },
};
