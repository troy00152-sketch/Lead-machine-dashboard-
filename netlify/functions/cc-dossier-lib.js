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

const deps = { storeFactory: null, notifStoreFactory: null, push: null, buyerStoreFactory: null, sopStoreFactory: null };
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
  // Phase 3 dedupe: identical kind+amount+address within 5 minutes is
  // one bid logged twice (Dec 14 0985 reload-lag duplicate), not two.
  const dupe = cur.activity.find((a) => a && a.kind === rec.kind && a.addressKey === rec.addressKey
    && Number(a.amount || 0) === Number(rec.amount || 0) && Math.abs((a.at || 0) - rec.at) <= 5 * 60 * 1000);
  if (dupe) return { record: dupe, deduped: true, duplicateOf: dupe.id };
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

// ---- Phase 3: bid delete/dedupe cleanup ----
async function deleteBuyerActivity(buyerPhone, buyerName, id, event) {
  const key = buyerKeyOf({ buyerPhone, buyerName });
  if (!key || !id) return { deleted: false };
  const s = buyerStore(event);
  const cur = await readJson(s, key);
  if (!cur || !Array.isArray(cur.activity)) return { deleted: false };
  const before = cur.activity.length;
  cur.activity = cur.activity.filter((a) => a && a.id !== id);
  if (cur.activity.length === before) return { deleted: false };
  cur.updatedAt = Date.now();
  await writeJson(s, key, cur);
  return { deleted: true, count: cur.activity.length };
}
// Remove identical kind+amount+address bids within 5 min, keep earliest.
async function dedupeBuyerActivity(address, event) {
  const s = buyerStore(event);
  const idx = address ? await readJson(s, 'addr-index:' + (dossierKey(address) || '')) : null;
  let keys = idx && Array.isArray(idx.buyers) ? idx.buyers : [];
  if (!keys.length && typeof s.list === 'function') {
    try { const l = await s.list(); keys = ((l && l.blobs) || []).map((b) => b.key).filter((k) => k && k.startsWith('buyer:')); } catch (e) { keys = []; }
  }
  let removed = 0; const kept = [];
  for (const key of keys) {
    const cur = await readJson(s, key);
    if (!cur || !Array.isArray(cur.activity)) continue;
    const sorted = cur.activity.slice().sort((a, b) => (a.at || 0) - (b.at || 0));
    const out = [];
    for (const a of sorted) {
      const dup = out.find((b) => b.kind === a.kind && b.addressKey === a.addressKey
        && Number(b.amount || 0) === Number(a.amount || 0) && Math.abs((b.at || 0) - (a.at || 0)) <= 5 * 60 * 1000);
      if (dup) { removed++; } else { out.push(a); kept.push(a.id); }
    }
    if (out.length !== cur.activity.length) { cur.activity = out; cur.updatedAt = Date.now(); await writeJson(s, key, cur); }
  }
  return { removed, kept: kept.length };
}

// ---- Phase 3: SOP knowledge base ----
// Seeded from Troy's locked rules. Roles: cold-caller (Irish, no
// financials/contracts), dispo (NOT Halima), contracts (Paula),
// admin (Troy, all). Retrieval = keyword scoring + Gemini in api
// (embeddings not available in Blobs; honest label in UI).
const SOP_SEED = [
  { id:'sop-first-text', roles:['cold-caller','dispo','admin'], markets:['IN','NC','AL','FL'], stage:'first-touch', title:'First text rules', body:'First name only. No "Buyers", no company name, no drive-by claim. "Hi {name}, Alex. I came across…" Ends "reply OUT to opt out" appended at send. Mobile numbers only in text lanes; landline/untyped goes to email if one exists. Never drop zips. Buyer-tagged contacts never get seller SMS.' },
  { id:'sop-qualification', roles:['cold-caller','admin'], markets:['IN','NC','AL','FL'], stage:'qualification', title:'Cold caller qualification checklist', body:'Motivation first, one question at a time, condition before any number. Confirm: owner/decision maker, timeline, condition (roof/HVAC ages exact), occupancy, price expectation (pull seller price first). Red-flag disqualifiers: condos, townhomes, mobile homes, red tags, flood zones, failed perc tests. Listed with a realtor = PASS, no offer. Seller picks the call time — offer 4 spread times, never book a time they did not pick.' },
  { id:'sop-objections-seller', roles:['cold-caller','dispo','admin'], markets:['IN','NC','AL','FL'], stage:'objection', title:'Seller objection responses', body:'"Too low": hold the line, restate condition math, never chase. Firm price: one walkaway, then silence. Have-offer/under-contract: respect it, silence + seal, never offer call times. Death in family: one condolence, then seal. Plain "No" seals; a "no" answering a live question stays live. Never say "too far apart" without numbers. Never bundle condition questions with booking times.' },
  { id:'sop-underwriting', roles:['dispo','contracts','admin'], markets:['IN','NC','AL','FL'], stage:'underwriting', title:'OLIVE underwriting standards', body:'Sold comps only, exact bed/bath first, never invent. Repairs $30,000 standard on houses unless verified otherwise; $0 lots. MAO = (ARV − repairs) × tier: 70% under $120K, 80% $120–220K, 81.5% $220–300K, 82.9% $300–400K, 84.9% $400K+. LAO = 70% of MAO. $10,000–$15,000 minimum assignment + $749 admin fee is the target floor (flag below, Troy decides). Zero condos/townhomes/mobile/red tags/flood/failed perc.' },
  { id:'sop-dispo', roles:['dispo','admin'], markets:['IN','NC','AL','FL'], stage:'dispo', title:'Dispo / VICTORIA buyer rules', body:'Direct end buyers only — zero wholesalers. Verify phone + buy box; proof of funds + earnest money before lock; offer before walk/lockbox (Troy exceptions only). Buyer outreach NEVER discloses underlying contract purchase price, assignment fee, or Troy cell. One blast text: real front photo + asking + ARV + room link. No buyer blast without opt-in — call instead; "send me the info" permits that text. Rank by Proven Strike Range and bid-to-close, not buy-box tags alone.' },
  { id:'sop-contracts', roles:['contracts','admin'], markets:['IN','NC','AL','FL'], stage:'contracts', title:'Contracts & legal description hard lock', body:'No contract leaves without the legal description rendered in the document: pull it (property detail + county cross-check), set it before creating, read the created document back to prove it rendered. Paula signs for Fitness Lead Machine LLC; Troy name/address/email/phone never on contracts. Seller contracts never name the title company ("of Buyer\'s choice"); assignment may. No exploding-offer clause. One seller = Seller 1 only. Signing link goes straight to sign, no password. Assignment fee disclosed in agreement Section 2, $749 admin fee its own line.' },
  { id:'sop-title-in', roles:['contracts','admin'], markets:['IN'], stage:'title', title:'Indiana title/closing checklist', body:'Indianapolis: Momentum Title, Meridian backup. Marion County legal description cross-check via gis.indy.gov Parcel layer LEGAL_DESCRIPTION_ by STATEPARCELNUMBER. Indiana solicitation sentence stays OUT of all texts until Troy approves it back. Confirm municipal/code liens and tax payoff before closing.' },
  { id:'sop-title-nc', roles:['contracts','admin'], markets:['NC'], stage:'title', title:'North Carolina title/closing checklist', body:'Greenville/Carolina: Innovative Closing. Confirm deed signer authority (probate heirs, LLC members), tax payoff, municipal liens. Carolina seller market runs Mon–Sat 11 AM–5 PM ET sends, never Sundays.' },
  { id:'sop-title-fl', roles:['contracts','admin'], markets:['FL'], stage:'title', title:'Florida title/closing checklist', body:'Jacksonville: Mockingbird Title, Marina backup. Never Title Company of Florida, never Empora. Confirm vacant-at-closing in writing, tax split agreed in writing before closing, lockbox/access only after offer + POF + EMD.' },
  { id:'sop-title-al', roles:['contracts','admin'], markets:['AL'], stage:'title', title:'Alabama title/closing checklist', body:'Alabama Act 2023-201: three written disclosures, Troy language verbatim (~/workspace/alabama-contracts/), formatting only. Locked deal gets Alabama closing-attorney sign-off. Magic City + Battles Law: confirm fees/sign-off on first deal. Birmingham sends start 11 AM Central.' },
  { id:'sop-title-oh-mo', roles:['contracts','admin'], markets:['OH','MO'], stage:'title', title:'Ohio / Missouri (inactive markets)', body:'Dayton OH and Kansas City MO are PAUSED/inactive. No SMS to Dayton until FTC registry covers 937 + Ohio SB 155 disclosure handled. Do not open these markets without Troy word. Checklists here are reference only.' },
  { id:'sop-compliance', roles:['cold-caller','dispo','contracts','admin'], markets:['IN','NC','AL','FL','OH','MO'], stage:'compliance', title:'Compliance & sealing rules', body:'Seal (silence + DND + dnc): booked, have-offer, listed, sold/not-my-property, don\'t-want-to-sell, firm price after one walkaway, $500K+ ask, ask over 2× MAO, stop-sign emoji, wrong number, hostile/legal. Bad numbers (30003/30005) tag bad-number, never re-text, never DND. Bot replies 8 AM–9 PM. Cold sends Mon–Sat 11–5 ET, never Sundays. Amber texts sellers only, never buyer lines; Sam voice inbound only, never texts.' },
];
const SOP_ROLES = ['cold-caller', 'dispo', 'contracts', 'admin'];
function sopVisible(entry, role) {
  if (role === 'admin') return true;
  return (entry.roles || []).includes(role);
}
function sopSearch(entries, query, role, market) {
  const q = String(query || '').toLowerCase();
  const terms = q.split(/[^a-z0-9]+/).filter((t) => t.length > 2);
  return (entries || []).filter((e) => sopVisible(e, role))
    .map((e) => {
      const hay = (e.title + ' ' + e.body + ' ' + (e.markets || []).join(' ') + ' ' + e.stage).toLowerCase();
      let score = 0;
      for (const t of terms) if (hay.includes(t)) score += hay.split(t).length - 1;
      if (market && (e.markets || []).includes(String(market).toUpperCase())) score += 2;
      return { entry: e, score };
    })
    .filter((x) => x.score > 0 || !terms.length)
    .sort((a, b) => b.score - a.score)
    .slice(0, 6)
    .map((x) => x.entry);
}
async function sopLoad(event) {
  const s = makeStore('cc-sop-kb', deps.sopStoreFactory, event);
  const rec = await readJson(s, 'entries');
  const saved = rec && Array.isArray(rec.entries) ? rec.entries : [];
  const ids = new Set(saved.map((e) => e.id));
  return SOP_SEED.filter((e) => !ids.has(e.id)).concat(saved);
}
async function sopSave(entry, event) {
  const s = makeStore('cc-sop-kb', deps.sopStoreFactory, event);
  const rec = (await readJson(s, 'entries')) || { entries: [] };
  if (!Array.isArray(rec.entries)) rec.entries = [];
  const clean = {
    id: entry.id || ('sop-' + crypto.randomUUID()),
    roles: (entry.roles || ['admin']).filter((r) => SOP_ROLES.includes(r)),
    markets: (entry.markets || []).map((m) => String(m).toUpperCase().slice(0, 2)).slice(0, 8),
    stage: String(entry.stage || 'general').slice(0, 40),
    title: String(entry.title || 'Winning response').slice(0, 160),
    body: String(entry.body || '').slice(0, 4000),
    savedAt: Date.now(), source: 'troy-winning-response',
  };
  if (!clean.body) throw new Error('SOP body required');
  if (!clean.roles.length) clean.roles = ['admin'];
  rec.entries = rec.entries.filter((e) => e.id !== clean.id).concat([clean]).slice(-500);
  await writeJson(s, 'entries', rec);
  return clean;
}

module.exports = {
  STORE_NAME, EVENT_TYPES, MAX_EVENTS,
  normalizeAddress, dossierKey, cleanEvent,
  loadDossier, appendEvent, deleteEvent, alertTroy, linkPhone, updateEventMeta,
  logBuyerActivity, buyerActivityFor, strikeSummary, buyerKeyOf, phoneKeyOf, BID_KINDS,
  deleteBuyerActivity, dedupeBuyerActivity, SOP_SEED, SOP_ROLES, sopSearch, sopVisible, sopLoad, sopSave,
  _test: {
    setStoreFactory(fn) { deps.storeFactory = fn || null; },
    setNotifStoreFactory(fn) { deps.notifStoreFactory = fn || null; },
    setPush(p) { deps.push = p || null; },
    setBuyerStoreFactory(fn) { deps.buyerStoreFactory = fn || null; },
    setSopStoreFactory(fn) { deps.sopStoreFactory = fn || null; },
    reset() { deps.storeFactory = null; deps.notifStoreFactory = null; deps.push = null; deps.buyerStoreFactory = null; deps.sopStoreFactory = null; },
  },
};
