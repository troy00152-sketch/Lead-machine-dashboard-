'use strict';
/* Weekly Buyer Hunter support (Dec 31, 2026).
   - Runs the hunt once per ISO week (Monday-start, America/New_York).
   - Hard dedupe of 4+ repeat buyers against every buyer store Command
     Center holds (bundled Master Buyers / BuyerVault snapshots + Blobs
     stores), on normalized owner/entity name and mailing address.
   - Persistent seen-ledger: a buyer staged or skipped once is never
     pulled again in a later week.
   - Weekly report: new buyers vs duplicates skipped, per market.
   Candidates stay unverified (no skip trace, no phone check, no buy box),
   no contact, no blast, no sending. This module never traces. */
const fs = require('fs');
const path = require('path');

const MIN_PURCHASES = 4;
const SEEN_KEY = 'seen-ledger';
const REPORTS_KEY = 'weekly-reports';
const CURSORS_KEY = 'source-cursors';

/* ---------------- weeks (ET) ---------------- */
const WD = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
function etWeek(now) {
  const p = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York',
    year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'short' }).formatToParts(now || new Date());
  const g = t => p.find(x => x.type === t).value;
  const date = g('year') + '-' + g('month') + '-' + g('day');
  const wd = WD[g('weekday')];
  const d = new Date(date + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() - ((wd + 6) % 7)); // back to Monday
  return { date, weekday: wd, week: d.toISOString().slice(0, 10) };
}

/* ---------------- normalization ---------------- */
const SUFFIX = new Set(['LLC', 'LC', 'INC', 'INCORPORATED', 'CORP', 'CORPORATION', 'CO', 'COMPANY',
  'LTD', 'LP', 'LLP', 'PLLC', 'PA', 'TR', 'TRUST', 'TRUSTEE', 'TRUSTEES', 'ETAL', 'ET', 'AL']);
function normName(s) {
  let t = String(s || '').toUpperCase();
  t = t.replace(/\([^)]*\)/g, ' ');            // "Kevin Hicks (InvestorLift)"
  t = t.replace(/&/g, ' AND ');
  t = t.replace(/[^A-Z0-9 ]/g, ' ');
  t = t.replace(/\bL L C\b/g, 'LLC').replace(/\bL L P\b/g, 'LLP').replace(/\bP L L C\b/g, 'PLLC');
  const toks = t.split(/\s+/).filter(Boolean).filter(w => !SUFFIX.has(w));
  return toks.join(' ');
}
const nameTokens = s => normName(s).split(' ').filter(Boolean);
const nameSorted = s => nameTokens(s).slice().sort().join(' ');

const DIR = { NORTH: 'N', SOUTH: 'S', EAST: 'E', WEST: 'W', NORTHEAST: 'NE', NORTHWEST: 'NW', SOUTHEAST: 'SE', SOUTHWEST: 'SW' };
const STREET = { STREET: 'ST', AVENUE: 'AVE', AV: 'AVE', BOULEVARD: 'BLVD', DRIVE: 'DR', ROAD: 'RD', LANE: 'LN',
  COURT: 'CT', PLACE: 'PL', TERRACE: 'TER', PARKWAY: 'PKWY', HIGHWAY: 'HWY', CIRCLE: 'CIR', TRAIL: 'TRL',
  SQUARE: 'SQ', POINT: 'PT', CROSSING: 'XING', SUITE: 'STE', APARTMENT: 'APT' };
function normAddr(street, zip) {
  const t = String(street || '').toUpperCase().replace(/[^A-Z0-9 ]/g, ' ').split(/\s+/).filter(Boolean)
    .map(w => DIR[w] || STREET[w] || w);
  if (!t.length || !/^\d/.test(t[0])) return '';   // needs a house number to be a real address
  const z = String(zip || '').replace(/\D/g, '').slice(0, 5);
  return t.join(' ') + (z ? '|' + z : '');
}
const addrNoZip = a => String(a || '').split('|')[0];

/* ---------------- held-buyer index ---------------- */
function createIndex() {
  return { names: new Map(), sorted: new Map(), tokset: new Map(), addr: new Map(), counts: {}, unavailable: [] };
}
function addHeld(ix, source, name, opts = {}) {
  const n = normName(name);
  if (!n) return;
  const rec = { source, name: String(name), state: String(opts.state || '').toUpperCase() };
  if (!ix.names.has(n)) ix.names.set(n, rec);
  const so = nameSorted(name);
  if (so && !ix.sorted.has(so)) ix.sorted.set(so, rec);
  const tk = nameTokens(name);
  if (tk.length >= 2) {
    const k = tk.slice().sort().join(' ');
    if (!ix.tokset.has(k)) ix.tokset.set(k, rec);
  }
  ix.counts[source] = (ix.counts[source] || 0) + 1;
  const a = opts.mail ? normAddr(opts.mail, opts.mailZip) : '';
  if (a) {
    if (!ix.addr.has(a)) ix.addr.set(a, []);
    ix.addr.get(a).push({ ...rec, tokens: tk });
    const nz = addrNoZip(a);
    if (nz !== a) { if (!ix.addr.has(nz)) ix.addr.set(nz, []); ix.addr.get(nz).push({ ...rec, tokens: tk }); }
  }
}
function overlap(a, b) {
  const B = new Set(b); let n = 0; const A = new Set(a);
  A.forEach(x => { if (B.has(x)) n++; });
  return { shared: n, min: Math.min(A.size, B.size) };
}
function editDistance(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++)
    d[i][j] = Math.min(d[i-1][j] + 1, d[i][j-1] + 1, d[i-1][j-1] + (a[i-1] === b[j-1] ? 0 : 1));
  return d[a.length][b.length];
}
/* Returns {dup:true, source, how} or {dup:false}. */
function matchHeld(ix, cand) {
  const n = normName(cand.name);
  if (!n) return { dup: false };
  if (ix.names.has(n)) return { dup: true, source: ix.names.get(n).source, how: 'name' };
  const so = nameSorted(cand.name);
  if (ix.sorted.has(so)) return { dup: true, source: ix.sorted.get(so).source, how: 'name_reordered' };
  const tk = nameTokens(cand.name);
  const mails = (cand.mailings || []).map(m => normAddr(m.street, m.zip)).filter(Boolean);
  for (const a of mails) {
    const hits = (ix.addr.get(a) || []).concat(a.includes('|') ? (ix.addr.get(addrNoZip(a)) || []) : []);
    for (const h of hits) {
      const o = overlap(tk, h.tokens);
      /* Same mailing address counts only with near-identical names
         (e.g. HOLDING/HOLDINGS). Shared generic words such as WEEK in
         "WEEK ONE"/"WEEK TWO" must not merge different buyers. */
      const lev = editDistance(tk.join(' '), (h.tokens || []).join(' '));
      if (o.shared >= 1 && lev <= 2 && tk.join(' ').length >= 6)
        return { dup: true, source: h.source, how: 'mailing_address+name' };
    }
  }
  return { dup: false };
}

/* Bundled snapshots shipped with the functions. */
function readJsonSafe(p) { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (e) { return null; } }
function loadBundled(ix, dir = __dirname) {
  const loaded = {};
  const bd = (() => { try { return require(path.join(dir, 'buyers-data.js')); } catch (e) { return null; } })();
  if (Array.isArray(bd)) bd.forEach(b => addHeld(ix, 'master-buyers(buyers-data)', b.n, { state: (b.st || [])[0], mail: b.ma, mailZip: b.z }));
  loaded.buyersData = Array.isArray(bd) ? bd.length : 'unavailable';
  // assets/master-buyers.js (window.MASTER_BUYERS = [...]) when bundled; buyer-index.json is its server copy.
  let master = null;
  for (const p of [path.join(dir, '..', '..', 'assets', 'master-buyers.js'), path.join(dir, 'master-buyers.js')]) {
    try { const s = fs.readFileSync(p, 'utf8'); master = JSON.parse(s.slice(s.indexOf('['), s.lastIndexOf(']') + 1)); break; } catch (e) {}
  }
  if (Array.isArray(master)) master.forEach(b => addHeld(ix, 'master-buyers', b.n, { state: b.s }));
  loaded.masterBuyersFile = Array.isArray(master) ? master.length : 'not_bundled_using_buyer_index';
  const bi = readJsonSafe(path.join(dir, 'buyer-index.json'));
  if (Array.isArray(bi)) bi.forEach(r => addHeld(ix, 'master-buyers(buyer-index)', r[0], { state: r[3] }));
  loaded.buyerIndex = Array.isArray(bi) ? bi.length : 'unavailable';
  const sy = readJsonSafe(path.join(dir, 'buyervault-sync-index.json'));
  if (Array.isArray(sy)) sy.forEach(r => addHeld(ix, 'buyervault-sync-index', r[0], { state: r[6] }));
  loaded.buyerVaultSyncIndex = Array.isArray(sy) ? sy.length : 'unavailable';
  for (const [f, label] of [['buyervault-candidates-fl.json', 'buyervault-candidates-fl'], ['buyervault-candidates-nc.json', 'buyervault-candidates-nc']]) {
    const c = readJsonSafe(path.join(dir, f));
    if (Array.isArray(c)) c.forEach(r => addHeld(ix, label, r[0], { state: r[1] }));
    loaded[label] = Array.isArray(c) ? c.length : 'unavailable';
  }
  const en = readJsonSafe(path.join(dir, 'buyervault-entities.json'));
  if (Array.isArray(en)) en.forEach(e => {
    const m = e.mail || e.principal || null;
    addHeld(ix, 'buyervault-entities', e.name, m ? { state: m.state, mail: m.addr, mailZip: m.zip } : {});
  });
  loaded.buyerVaultEntities = Array.isArray(en) ? en.length : 'unavailable';
  return loaded;
}

/* Blobs stores (read-only here). Each: store name + how to pull names. */
async function listKeys(store, prefix) {
  if (!store || typeof store.list !== 'function') return null;
  const keys = []; let cursor;
  for (let i = 0; i < 50; i++) {
    const r = await store.list({ prefix, cursor });
    ((r && r.blobs) || []).forEach(b => keys.push(b.key));
    cursor = r && r.cursor; if (!cursor) break;
  }
  return keys;
}
async function loadBlobStores(ix, openStore) {
  const status = {};
  const get = async (name, key) => { try { return await openStore(name).get(key, { type: 'json' }); } catch (e) { throw e; } };
  const jobs = {
    'buyer-contacted': async () => {
      const s = openStore('buyer-contacted'); const keys = await listKeys(s, 'contacted:');
      if (keys === null) throw new Error('list_unsupported');
      let n = 0;
      for (const k of keys) { const m = await s.get(k, { type: 'json' }); Object.values(m || {}).forEach(r => { if (r && r.name) { addHeld(ix, 'buyer-contacted', r.name); n++; } }); }
      return keys.length + ' blobs, ' + n + ' named marks';
    },
    'cc-buyer-blast-log': async () => {
      const s = openStore('cc-buyer-blast-log'); let n = 0;
      for (const prefix of ['sent/', 'runs/']) {
        const keys = await listKeys(s, prefix); if (keys === null) throw new Error('list_unsupported');
        for (const k of keys) {
          const v = await s.get(k, { type: 'json' }); if (!v) continue;
          if (v.buyer) { addHeld(ix, 'cc-buyer-blast-log', v.buyer); n++; }
          ['sent', 'skipped', 'failed', 'plan', 'recipients'].forEach(f => (Array.isArray(v[f]) ? v[f] : []).forEach(x => {
            const nm = x && (x.buyer || x.name); if (nm) { addHeld(ix, 'cc-buyer-blast-log', nm); n++; } }));
        }
      }
      return n + ' names';
    },
    'cc-buyer-activity': async () => {
      const s = openStore('cc-buyer-activity'); const keys = await listKeys(s, 'buyer:');
      if (keys === null) throw new Error('list_unsupported');
      let n = 0; for (const k of keys) { const v = await s.get(k, { type: 'json' }); if (v && v.buyerName) { addHeld(ix, 'cc-buyer-activity', v.buyerName); n++; } }
      return n + ' names';
    },
    'buyer-verified': async () => {
      const map = await get('buyer-verified', 'map'); const manual = await get('buyer-verified', 'manual');
      let n = 0; Object.values(map || {}).forEach(v => { if (v && v.name) { addHeld(ix, 'buyer-verified', v.name); n++; } });
      (Array.isArray(manual) ? manual : []).forEach(v => { if (v && v.name) { addHeld(ix, 'buyer-verified(manual)', v.name, { state: v.state }); n++; } });
      return n + ' names';
    },
    'cc-buyer-consent': async () => {
      const s = openStore('cc-buyer-consent'); const keys = await listKeys(s, '');
      if (keys === null) throw new Error('list_unsupported');
      let n = 0; for (const k of keys) { const v = await s.get(k, { type: 'json' }); const nm = v && (v.name || [v.firstName, v.lastName].filter(Boolean).join(' ')); if (nm) { addHeld(ix, 'cc-buyer-consent', nm); n++; } }
      return n + ' names';
    },
  };
  for (const [name, fn] of Object.entries(jobs)) {
    try { status[name] = { read: true, detail: await fn() }; }
    catch (e) { status[name] = { read: false, error: String((e && e.message) || e) }; ix.unavailable.push(name); }
  }
  return status;
}

/* Seen-ledger + hunter's own vault/ledger. */
function addSeen(ix, seen, state) {
  Object.values((seen && seen.buyers) || {}).forEach(b => addHeld(ix, 'seen-ledger', b.name, { mail: b.mail, mailZip: b.mailZip }));
  ((state.vault && state.vault.records) || []).forEach(r => addHeld(ix, 'staging-vault', r.name, { mail: r.mailingAddress, mailZip: r.mailingZip }));
  Object.values((state.ledger && state.ledger.buyers) || {}).forEach(b => {
    if (Object.keys(b.purchases || {}).length >= MIN_PURCHASES && b.staged)
      addHeld(ix, 'hunter-ledger', b.name);
  });
}

module.exports = { MIN_PURCHASES, SEEN_KEY, REPORTS_KEY, CURSORS_KEY, etWeek, normName, nameSorted,
  normAddr, createIndex, addHeld, matchHeld, loadBundled, loadBlobStores, addSeen, listKeys };
