// netlify/functions/tracker-api.js
// Closing Tracker API — the closing board for the dashboard page
// (/closing-tracker.html). Blobs-backed CRUD for under-contract deals,
// mirroring the Muse-space Closing Tracker (slug closing-tracker) so the
// dashboard page can replace it. Troy-side only: every action requires
// the dashboard lm_auth cookie (same HMAC check as deals-api.js /
// gate.ts). No public actions — the board is owner-only.
//
// Data model (Blobs store 'closing-tracker'):
//   deal:{id}   -> JSON deal {id, address, city, state, zip, seller,
//                  market, titleKey, contractPrice, emdAmount,
//                  contractDate, closingDate, apn, legalDescription,
//                  titleCompany, titlePhone, titleEmail, emdStatus,
//                  status, titleOrderSentAt, titleOrderSentTo,
//                  milestones:[{id, label, done, dueDate}],
//                  createdAt, updatedAt}
//   deal:index  -> {ids: [...]}
//
// Routing: single function, `action` in the query string (GET) or JSON
// body (POST). All actions are ADMIN (lm_auth cookie required):
//   GET  ?action=getBoard                 full board, newest first
//   POST {action:'createDeal', ...fields} create deal -> {id}; seeds the
//                                          6 standard TC milestones
//   POST {action:'updateDeal', id, ...}   update deal fields
//   POST {action:'deleteDeal', id}        delete deal + milestones
//   POST {action:'markTitleOrderSent', id, to}
//                                          stamp titleOrderSentAt/To
//   POST {action:'addMilestone', id, label, dueDate?}
//   POST {action:'setMilestoneDone', id, milestoneId, done}
//   POST {action:'deleteMilestone', id, milestoneId}
//   POST {action:'updateMilestone', id, milestoneId, label, dueDate}
//   POST {action:'setEmdStatus', id, emdStatus}
//   POST {action:'setDealStatus', id, status}
//
// Title companies are resolved server-side from the market key using the
// same defaults as ~/workspace/title-companies/defaults.md (the source of
// truth). Market keys: indianapolis, cleveland, kansas_city, greenville,
// jacksonville, dayton, charlotte. (NOTE: carolina sms -> greenville, NOT
// Charlotte — Charlotte/Harry Marsh is manual-only, no tag.) Each deal
// may also pick a per-market BACKUP (deal.titleKey '<market>:<key>';
// null = the market default). An unknown or mismatched titleKey falls
// back to the default — a bad key never breaks the board.
//
// CREDIT NOTES: Blobs only, no Netlify Database. No lookups of any kind —
// this function never calls any property-data provider.
'use strict';

const crypto = require('crypto');
const closingTracker = require('./cc-closing-tracker-lib');

let blobs = null;
try {
  // Installed via package.json. Netlify injects site credentials at runtime;
  // connectLambda(event) hydrates them for v1 (exports.handler) functions.
  blobs = require('@netlify/blobs');
} catch (e) {
  blobs = null;
}

const STORE_NAME = 'closing-tracker';
const COOKIE_NAME = 'lm_auth';

// ---- title companies (mirror of ~/workspace/title-companies/defaults.md) ----
const TITLE_COMPANIES = {
  indianapolis: {
    market: 'Indianapolis, IN',
    company: 'Momentum Title Agency (formerly Hocker Title)',
    phone: '(317) 578-1630',
    emailOrders: 'ci.orders@momentumclosings.com',
  },
  cleveland: {
    market: 'Cleveland, OH',
    company: 'Ohio Real Title Agency',
    phone: '(216) 373-9900',
    emailOrders: 'info@ohiorealtitle.com',
  },
  kansas_city: {
    market: 'Kansas City, MO/KS',
    company: 'Clear Title Nationwide',
    phone: '(816) 251-4590',
    emailOrders: 'orders@mycleartitle.com',
  },
  greenville: {
    market: 'Greenville, NC (Pitt County)',
    company: 'Innovative Closing Solutions',
    phone: '336-793-1953',
    emailOrders: 'orders@innovativeclosingsolutions.com',
  },
  jacksonville: {
    market: 'Jacksonville, FL',
    company: 'Mockingbird Title Agency LLC',
    phone: '973-800-4818',
    emailOrders: 'francesca@mockingbirdtitlellc.com',
  },
  // Jacksonville default set 2026-11-16: Mockingbird Title replied with a
  // clean yes (assignments + double closings, no price floor) — the first
  // clean yes after Title Company of Florida was removed 2026-11-14.
  dayton: {
    market: 'Dayton, OH',
    company: 'CLOSED Title',
    phone: '800-405-7150',
    emailOrders: 'orders@closedtitle.com',
  },
  charlotte: {
    market: 'Charlotte, NC',
    company: 'Harry Marsh Law',
    phone: '(704) 743-6387',
    emailOrders: 'Closings@HarryMarshLaw.com',
  },
};

// ---- title-company backups (mirror of ~/workspace/title-companies/defaults.md) ----
// Per-market backups, selectable per deal. `key` is the titleKey suffix:
// deal.titleKey = '<market>:<key>' (null = the market default).
// emailOrders is null for phone-only backups (no published orders inbox —
// never invent one); those deals record the company + phone, but the title
// order cannot be emailed to them. 15 unique companies, 16 listings:
// CLOSED Title is the Dayton primary and is ALSO listed as a Cleveland
// backup in defaults.md (same firm, Ohio statewide). Do NOT re-add the
// do-not-use list here: Empora Title, Alpha Title (KC), Title Company of
// Florida. Keep this in sync with defaults.md + closing-tracker.html.
const TITLE_BACKUPS = {
  indianapolis: [
    { key: 'investors-title-service', company: 'Investors Title Service, Inc.', phone: '(317) 755-1000', emailOrders: 'info@itsclosing.com' },
    { key: 'monument-title', company: 'Monument Title Insurance Company', phone: '(317) 218-9908', emailOrders: null },
    // Meridian Title Corporation — PROVEN CLOSER, not a cold lead: closed + funded Troy's
    // 1211 N Tibbs Ave, Indianapolis (seller Iona Brannon, file 26-18268) Aug 18, 2026.
    // Escrow officer Brandy Dale, Central Indiana Escrow Manager, bdale@meridiantitle.com,
    // direct 765-421-6032 ext 8806, fax 317-566-9521; also Kimberly Jors KJors@meridiantitle.com.
    // Indy office 251 E Ohio St Ste 100, Indianapolis IN 46204. meridiantitle.com.
    { key: 'meridian-title', company: 'Meridian Title Corporation', phone: '(317) 983-1791', emailOrders: 'bdale@meridiantitle.com' },
  ],
  cleveland: [
    { key: 'titleco', company: 'TitleCo Title Agency Ltd', phone: '(440) 239-1540', emailOrders: 'service@titlecotitle.com' },
    { key: 'closed-title', company: 'CLOSED Title', phone: '800-405-7150', emailOrders: 'orders@closedtitle.com' },
  ],
  kansas_city: [
    { key: 'trulink', company: 'TruLink Title', phone: '(816) 962-0009', emailOrders: 'info@trulinktitlellc.com' },
    { key: 'tallgrass', company: 'Tallgrass Title', phone: '(913) 427-6364', emailOrders: 'order@tallgrasstitleks.com' },
    { key: 'kc-real-estate-lawyer', company: 'KC Real Estate Lawyer (Mark A. Roy)', phone: '(816) 545-9708', emailOrders: null },
  ],
  dayton: [
    { key: 'nwi-title', company: 'NWI Title (Nationwide Investment Title)', phone: '(734) 32-CLOSE / 586-256-1125', emailOrders: 'frank@nwi-title.com' },
    { key: 'rise-title', company: 'Rise Title and Escrow', phone: '330-899-2111', emailOrders: null },
    { key: 'title-inc', company: 'Title, Inc.', phone: '(248) 665-8800', emailOrders: 'title@title-inc.com' },
  ],
  greenville: [
    { key: 'taylor-law', company: 'The Taylor Law Firm', phone: '919-867-4530', emailOrders: 'info@taylorlawfirmnc.com' },
    { key: 'cloud-law', company: 'The Cloud Law Firm, LLC', phone: '(803) 693-5721', emailOrders: 'admin@cloudlawsc.com' },
  ],
  charlotte: [
    { key: 'montgomery-hart', company: 'Law Office of Montgomery and Hart, PLLC', phone: '(980) 372-1575', emailOrders: 'closings@montgomeryandhart.com' },
    { key: 'mcmillan', company: 'McMillan, Psaroudis & Markey, P.A.', phone: '(704) 552-9997', emailOrders: 'info@mplawcarolinas.com' },
  ],
  jacksonville: [
    { key: 'marina-title', company: 'Marina Title', phone: '(855) 513-5880', emailOrders: 'info@marinatitle.com' },
  ],
};

// The 6 standard TC milestones seeded on every new deal (same list as the
// Muse-space tracker and the tc-kickoff cron).
const STANDARD_MILESTONES = [
  'Title opened — contract sent to title company',
  'EMD collected and confirmed at title',
  'Title commitment received and reviewed',
  'Assignment / buyer docs ready',
  'Clear to close confirmed',
  'Closing scheduled and funded',
];

const EMD_STATUSES = ['not due', 'due', 'sent', 'confirmed at title'];
const DEAL_STATUSES = ['under contract', 'closing', 'closed', 'dead'];

// ---- responses ----
const JSON_HEADERS = {
  'Content-Type': 'application/json',
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Cache-Control': 'no-store',
};
function json(status, obj) {
  return { statusCode: status, headers: JSON_HEADERS, body: JSON.stringify(obj) };
}
const ok = (obj) => json(200, obj);
const bad = (msg) => json(400, { error: msg });
const unauth = () => json(401, { error: 'Not signed in — open the dashboard and sign in first.' });
const notFound = (msg) => json(404, { error: msg || 'Not found' });
function serverError(msg) {
  return json(503, {
    error: 'Closing Tracker storage is not ready yet',
    detail: msg,
    setup: 'Deploy with the @netlify/blobs dependency installed (package.json) and redeploy.',
  });
}

// ---- admin auth: verify the dashboard lm_auth cookie (same HMAC as gate.ts) ----
function getCookie(header, name) {
  if (!header) return null;
  for (const part of header.split(';')) {
    const [k, ...rest] = part.trim().split('=');
    if (k === name) return rest.join('=');
  }
  return null;
}
function isAdmin(event) {
  const secret = process.env.GATE_SECRET || process.env.DASHBOARD_PASSWORD;
  if (!secret) return false; // fail closed — gate.ts 503s without it too
  const headers = event.headers || {};
  const cookieHeader = headers.cookie || headers.Cookie || '';
  const cookie = getCookie(cookieHeader, COOKIE_NAME);
  if (!cookie) return false;
  const [expiry, sig] = cookie.split('.');
  if (!expiry || !sig) return false;
  const exp = parseInt(expiry, 10);
  if (!Number.isFinite(exp) || exp * 1000 < Date.now()) return false;
  const expected = crypto.createHmac('sha256', secret).update(expiry).digest('hex');
  const a = Buffer.from(sig, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// ---- blob store ----
function store(event) {
  if (!blobs) throw new Error('The @netlify/blobs module is not installed.');
  try {
    if (typeof blobs.connectLambda === 'function') blobs.connectLambda(event);
  } catch (e) {
    // connectLambda is best-effort; getStore may still work if the
    // runtime injected NETLIFY_BLOBS_CONTEXT ambiently.
  }
  return blobs.getStore(STORE_NAME);
}

async function readJson(s, key, fallback) {
  try {
    const v = await s.get(key, { type: 'json' });
    return v == null ? fallback : v;
  } catch (e) {
    return fallback;
  }
}
async function writeJson(s, key, obj) {
  await s.set(key, JSON.stringify(obj), { contentType: 'application/json' });
}

const dealKey = (id) => `deal:${id}`;

function newId(prefix, bytes) {
  return prefix + crypto.randomBytes(bytes).toString('hex');
}
function cleanStr(v, max) {
  const s = String(v == null ? '' : v).trim();
  return s.length > max ? s.slice(0, max) : s;
}
function cleanNum(v) {
  if (v == null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
}
function cleanDate(v) {
  const s = cleanStr(v, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
}
function cleanMarket(v) {
  const s = cleanStr(v, 40).toLowerCase().replace(/[\s-]+/g, '_');
  // Dec 10, 2026 audit: Birmingham is an active market but had no
  // tracker entry at all, so a Birmingham deal was rejected as an
  // "unknown market". No Birmingham closing attorney is confirmed
  // yet (Parmer Law / Access Title replies awaited), so it carries
  // no TITLE_COMPANIES default — resolveTitle returns nulls and the
  // page says so plainly instead of inventing a closer.
  if (s === 'birmingham' || s === 'alabama') return 'birmingham';
  return TITLE_COMPANIES[s] ? s : null;
}
// Resolve the title company for a deal: the market default, or the backup
// named by titleKey ('<market>:<key>'). Unknown market, unknown key, or a
// key for a different market all fall back to the default. Phone-only
// backups resolve with titleEmail null (no orders inbox on file).
function resolveTitle(market, titleKey) {
  if (!market) return { titleCompany: null, titlePhone: null, titleEmail: null };
  const t = TITLE_COMPANIES[market];
  if (!t) return { titleCompany: null, titlePhone: null, titleEmail: null };
  if (titleKey) {
    const m = /^([a-z_]+):([a-z0-9-]+)$/.exec(String(titleKey));
    if (m && m[1] === market) {
      const list = TITLE_BACKUPS[market] || [];
      for (let i = 0; i < list.length; i++) {
        if (list[i].key === m[2]) {
          return { titleCompany: list[i].company, titlePhone: list[i].phone, titleEmail: list[i].emailOrders || null };
        }
      }
    }
  }
  return { titleCompany: t.company, titlePhone: t.phone, titleEmail: t.emailOrders };
}
// Validate a titleKey against its market. Anything invalid (wrong shape,
// wrong market, unknown backup) becomes null = the market default.
function cleanTitleKey(v, market) {
  if (v == null || v === '' || !market) return null;
  const s = String(v).trim().toLowerCase();
  const m = /^([a-z_]+):([a-z0-9-]+)$/.exec(s);
  if (!m || m[1] !== market) return null;
  const list = TITLE_BACKUPS[market] || [];
  for (let i = 0; i < list.length; i++) {
    if (list[i].key === m[2]) return s;
  }
  return null;
}
function seedMilestones() {
  // Dec 17, 2026: the 6 stages Troy named — seller signed, Paula
  // signed, assignment signed, title opened, EMD, closing. Auto-sync
  // checks them; manual checking still works both ways.
  return closingTracker.seedAutoMilestones();
}

async function getIndex(s) {
  let idx = await readJson(s, 'deal:index', null);
  if (idx && Array.isArray(idx.ids)) return idx;
  // rebuild from store listing as a fallback
  const ids = [];
  try {
    const { blobs: entries } = await s.list({ prefix: 'deal:' });
    for (const e of entries || []) {
      const m = /^deal:([^:]+)$/.exec(e.key || '');
      if (m && !ids.includes(m[1])) ids.push(m[1]);
    }
  } catch (e) { /* ignore */ }
  idx = { ids };
  try { await writeJson(s, 'deal:index', idx); } catch (e) { /* ignore */ }
  return idx;
}
async function indexAdd(s, id) {
  const idx = await getIndex(s);
  if (!idx.ids.includes(id)) {
    idx.ids.push(id);
    await writeJson(s, 'deal:index', idx);
  }
}
async function indexRemove(s, id) {
  const idx = await getIndex(s);
  idx.ids = idx.ids.filter((x) => x !== id);
  await writeJson(s, 'deal:index', idx);
}
function markManual(d, fields) {
  d.manualFields = Array.isArray(d.manualFields) ? d.manualFields : [];
  d.manualFieldAt = (d.manualFieldAt && typeof d.manualFieldAt === 'object') ? d.manualFieldAt : {};
  const now = new Date().toISOString();
  for (const f of fields) {
    if (!d.manualFields.includes(f)) d.manualFields.push(f);
    d.manualFieldAt[f] = now;
  }
}
async function loadDeal(s, id) {
  if (!id) return null;
  return readJson(s, dealKey(id), null);
}

// ================= ADMIN =================

async function adminGetBoard(s) {
  const idx = await getIndex(s);
  const deals = [];
  for (const id of idx.ids) {
    const d = await loadDeal(s, id);
    if (d) deals.push(d);
  }
  for (const d of deals) {
    // Display inference (EMD stage<->dropdown, title opened,
    // closing scheduled from date). In-memory only here — a
    // lagging Blobs read must never write back over a manual edit;
    // syncContracts / manual actions persist the same inference.
    closingTracker.inferDealState(d);
    if (!d.titleCompany && d.market) Object.assign(d, resolveTitle(d.market, d.titleKey || null));
  }
  // Real deals first, TEST deals below them (Dec 18 audit).
  return ok({ deals: closingTracker.sortDeals(deals) });
}

async function adminCreateDeal(s, body) {
  const address = cleanStr(body.address, 200);
  if (!address) return bad('Address is required.');
  const market = body.market !== undefined ? cleanMarket(body.market) : null;
  if (body.market !== undefined && body.market !== '' && !market) {
    return bad('Unknown market. Pick one of: indianapolis, greenville, birmingham, cleveland, kansas_city, jacksonville, dayton, charlotte.');
  }
  const titleKey = cleanTitleKey(body.titleKey, market);
  const now = Date.now();
  const deal = Object.assign(
    {
      id: newId('ct_', 12),
      address,
      city: cleanStr(body.city, 100),
      state: cleanStr(body.state, 20),
      zip: cleanStr(body.zip, 20),
      seller: cleanStr(body.seller, 200),
      market,
      titleKey,
      contractPrice: cleanNum(body.contractPrice),
      emdAmount: cleanNum(body.emdAmount),
      contractDate: cleanDate(body.contractDate),
      closingDate: cleanDate(body.closingDate),
      apn: cleanStr(body.apn, 60),
      legalDescription: cleanStr(body.legalDescription, 500),
      emdStatus: 'not due',
      status: 'under contract',
      titleOrderSentAt: null,
      titleOrderSentTo: null,
      assigneeName: cleanStr(body.assigneeName, 200),
      assigneeTotal: cleanNum(body.assigneeTotal),
      titleFileNumber: cleanStr(body.titleFileNumber, 80),
      notes: cleanStr(body.notes, 1000),
      autoSynced: false,
      sourceDocIds: [],
      milestones: seedMilestones(),
      createdAt: now,
      updatedAt: now,
    },
    resolveTitle(market, titleKey),
  );
  if (body.emdStatus !== undefined && EMD_STATUSES.includes(cleanStr(body.emdStatus, 40))) {
    deal.emdStatus = cleanStr(body.emdStatus, 40);
  }
  markManual(deal, ['city', 'state', 'zip', 'seller', 'market', 'titleKey', 'contractPrice',
    'emdAmount', 'contractDate', 'closingDate', 'apn', 'legalDescription', 'assigneeName',
    'assigneeTotal', 'titleFileNumber', 'notes', 'emdStatus']
    .filter((f) => deal[f] !== null && deal[f] !== undefined && deal[f] !== '' && deal[f] !== 'not due'));
  closingTracker.inferDealState(deal);
  await writeJson(s, dealKey(deal.id), deal);
  await indexAdd(s, deal.id);
  return ok({ id: deal.id, deal });
}

async function adminUpdateDeal(s, body) {
  const id = cleanStr(body.id, 64);
  if (!id) return bad('Missing id.');
  const d = await loadDeal(s, id);
  if (!d) return notFound('Deal not found.');
  const beforeEdit = JSON.parse(JSON.stringify(d));
  if (body.address !== undefined) {
    const a = cleanStr(body.address, 200);
    if (!a) return bad('Address cannot be empty.');
    d.address = a;
  }
  for (const f of ['city', 'state', 'zip', 'seller', 'apn', 'legalDescription', 'assigneeName', 'titleFileNumber', 'notes']) {
    if (body[f] !== undefined) d[f] = cleanStr(body[f], f === 'legalDescription' ? 500 : 200);
  }
  for (const f of ['contractPrice', 'emdAmount', 'assigneeTotal']) {
    if (body[f] !== undefined) d[f] = cleanNum(body[f]);
  }
  for (const f of ['contractDate', 'closingDate']) {
    if (body[f] !== undefined) d[f] = cleanDate(body[f]);
  }
  if (body.market !== undefined || body.titleKey !== undefined) {
    const m = body.market === undefined ? d.market : (body.market === '' ? null : cleanMarket(body.market));
    if (body.market !== undefined && body.market !== '' && !m) return bad('Unknown market.');
    const marketChanged = m !== d.market;
    // An explicit title pick wins and must belong to the (possibly new)
    // market. A market change with no pick resets to the new default.
    // Same market + no pick keeps the deal's existing title company.
    const tk = body.titleKey !== undefined ? cleanTitleKey(body.titleKey, m) : (marketChanged ? null : (d.titleKey || null));
    d.market = m;
    d.titleKey = tk;
    Object.assign(d, resolveTitle(m, tk));
  }
  // Manual = actually changed by hand (Dec 18 round 2): the edit
  // form resubmits EVERY field, and marking them all manual froze a
  // stale EMD $1,000 against the signed assignment's $2,000 forever.
  // Unchanged carried-through values stay syncable.
  markManual(d, Object.keys(body).filter((k) => k !== 'id' && k !== 'action' &&
    JSON.stringify(d[k] == null ? null : d[k]) !== JSON.stringify(beforeEdit[k] == null ? null : beforeEdit[k])));
  // Explicit evidence edits move stages both ways: a closing date
  // entered by hand schedules closing (clearing it unchecks); a
  // title file number entered by hand opens title.
  d.manualStages = Array.isArray(d.manualStages) ? d.manualStages : [];
  if (body.closingDate !== undefined) {
    if (d.closingDate) {
      d.manualStages = d.manualStages.filter((k) => k !== 'closing');
    } else {
      closingTracker.ensureAutoMilestones(d);
      const m = d.milestones.find((x) => x.key === 'closing');
      if (m) { m.done = false; m.doneAt = null; m.dueDate = null; }
      if (!d.manualStages.includes('closing')) d.manualStages.push('closing');
    }
  }
  if (body.titleFileNumber !== undefined && cleanStr(body.titleFileNumber, 80)) {
    d.manualStages = d.manualStages.filter((k) => k !== 'title-opened');
  }
  closingTracker.inferDealState(d);
  d.updatedAt = Date.now();
  await writeJson(s, dealKey(id), d);
  return ok({ ok: true, deal: d });
}

async function adminDeleteDeal(s, body) {
  const id = cleanStr(body.id, 64);
  if (!id) return bad('Missing id.');
  // Idempotent: already gone means the delete already landed — report
  // success, not "not found" (Nov 28: Troy's first tap had deleted the
  // deal; the second tap's 404 made it look like the delete failed).
  const existing = await loadDeal(s, id);
  // Server tombstone first: auto-sync must never recreate a deal
  // Troy deleted (Dec 17: deleted TEST deal came back on reload).
  try {
    await closingTracker.recordTombstone(s, existing || {
      test: body.test === true, address: cleanStr(body.address, 200), zip: cleanStr(body.zip, 20),
      sourceDocIds: Array.isArray(body.sourceDocIds) ? body.sourceDocIds.map((x) => cleanStr(x, 120)).filter(Boolean) : [],
    });
  } catch (e) { /* delete still proceeds */ }
  if (!existing) return ok({ ok: true, deleted: id, alreadyDeleted: true });
  let deleteErr = null;
  try { await s.delete(dealKey(id)); } catch (e) { deleteErr = e; }
  // Index cleanup is best-effort: a failure here must not report the
  // delete as failed once the blob itself is gone (Nov 28: indexRemove
  // throwing after s.delete() made the handler 500 even though the deal
  // was already deleted).
  let indexErr = null;
  try { await indexRemove(s, id); } catch (e) { indexErr = e; }
  // Verify against the record itself, not the index (stale-read rule:
  // pass fresh data through, do not trust a lagging re-read).
  const stillThere = await loadDeal(s, id);
  if (!stillThere) {
    const out = { ok: true, deleted: id };
    if (indexErr) out.indexCleanupFailed = true;
    return ok(out);
  }
  const msg = (deleteErr && deleteErr.message) || (indexErr && indexErr.message) || 'delete did not remove the deal';
  return json(500, { error: 'Delete failed: ' + String(msg).slice(0, 200) });
}

async function adminMarkTitleOrderSent(s, body) {
  const id = cleanStr(body.id, 64);
  if (!id) return bad('Missing id.');
  const d = await loadDeal(s, id);
  if (!d) return notFound('Deal not found.');
  const to = cleanStr(body.to, 200).toLowerCase();
  if (!to || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) {
    return bad('A valid recipient email is required to stamp the send.');
  }
  d.titleOrderSentAt = new Date().toISOString();
  d.titleOrderSentTo = to;
  d.manualStages = (d.manualStages || []).filter((k) => k !== 'title-opened');
  closingTracker.setStage(d, 'title-opened', true, d.titleOrderSentAt);
  if (d.status === 'under contract') d.status = 'closing';
  d.updatedAt = Date.now();
  await writeJson(s, dealKey(id), d);
  return ok({ ok: true, titleOrderSentAt: d.titleOrderSentAt, titleOrderSentTo: d.titleOrderSentTo });
}

async function adminAddMilestone(s, body) {
  const id = cleanStr(body.id, 64);
  if (!id) return bad('Missing id.');
  const d = await loadDeal(s, id);
  if (!d) return notFound('Deal not found.');
  const label = cleanStr(body.label, 200);
  if (!label) return bad('Milestone label is required.');
  const m = {
    id: newId('m_', 8),
    label,
    done: false,
    dueDate: cleanDate(body.dueDate),
  };
  d.milestones = Array.isArray(d.milestones) ? d.milestones : [];
  d.milestones.push(m);
  d.updatedAt = Date.now();
  await writeJson(s, dealKey(id), d);
  return ok({ ok: true, milestone: m });
}

async function adminSetMilestoneDone(s, body) {
  const id = cleanStr(body.id, 64);
  const milestoneId = cleanStr(body.milestoneId, 64);
  if (!id || !milestoneId) return bad('Missing id or milestoneId.');
  const d = await loadDeal(s, id);
  if (!d) return notFound('Deal not found.');
  const m = (d.milestones || []).find((x) => x.id === milestoneId);
  if (!m) return notFound('Milestone not found.');
  m.done = body.done === true || body.done === 'true';
  m.doneAt = m.done ? (m.doneAt || new Date().toISOString()) : null;
  if (m.key) { d.manualStages = Array.isArray(d.manualStages) ? d.manualStages : []; if (!d.manualStages.includes(m.key)) d.manualStages.push(m.key); }
  // Both directions (Dec 18): checking EMD by hand moves the EMD
  // dropdown to confirmed-at-title (and title opens via inference);
  // unchecking it moves a non-manual dropdown back to due.
  if (m.key === 'emd') {
    if (m.done) d.emdStatus = 'confirmed at title';
    else if (d.emdStatus === 'confirmed at title' && !(Array.isArray(d.manualFields) && d.manualFields.includes('emdStatus'))) {
      d.emdStatus = d.emdAmount ? 'due' : 'not due';
    }
  }
  closingTracker.inferDealState(d);
  d.updatedAt = Date.now();
  await writeJson(s, dealKey(id), d);
  return ok({ ok: true, deal: d });
}

async function adminDeleteMilestone(s, body) {
  const id = cleanStr(body.id, 64);
  const milestoneId = cleanStr(body.milestoneId, 64);
  if (!id || !milestoneId) return bad('Missing id or milestoneId.');
  const d = await loadDeal(s, id);
  if (!d) return notFound('Deal not found.');
  const before = (d.milestones || []).length;
  d.milestones = (d.milestones || []).filter((x) => x.id !== milestoneId);
  if (d.milestones.length === before) return notFound('Milestone not found.');
  d.updatedAt = Date.now();
  await writeJson(s, dealKey(id), d);
  return ok({ ok: true });
}

async function adminUpdateMilestone(s, body) {
  const id = cleanStr(body.id, 64);
  const milestoneId = cleanStr(body.milestoneId, 64);
  if (!id || !milestoneId) return bad('Missing id or milestoneId.');
  const d = await loadDeal(s, id);
  if (!d) return notFound('Deal not found.');
  const m = (d.milestones || []).find((x) => x.id === milestoneId);
  if (!m) return notFound('Milestone not found.');
  if (body.label !== undefined) {
    const label = cleanStr(body.label, 200);
    if (!label) return bad('Milestone label cannot be empty.');
    m.label = label;
  }
  if (body.dueDate !== undefined) m.dueDate = cleanDate(body.dueDate);
  d.updatedAt = Date.now();
  await writeJson(s, dealKey(id), d);
  return ok({ ok: true });
}

async function adminSetEmdStatus(s, body) {
  const id = cleanStr(body.id, 64);
  if (!id) return bad('Missing id.');
  const d = await loadDeal(s, id);
  if (!d) return notFound('Deal not found.');
  const v = cleanStr(body.emdStatus, 40);
  if (!EMD_STATUSES.includes(v)) return bad('Unknown EMD status.');
  d.emdStatus = v;
  markManual(d, ['emdStatus']);
  d.manualStages = Array.isArray(d.manualStages) ? d.manualStages : [];
  if (v === 'confirmed at title') {
    // Explicit dropdown move wins over an earlier manual uncheck.
    d.manualStages = d.manualStages.filter((k) => k !== 'emd');
    closingTracker.setStage(d, 'emd', true, new Date().toISOString());
  } else {
    // Dropdown moved away from confirmed by hand: stage unchecks
    // and inference must not immediately re-check it.
    closingTracker.ensureAutoMilestones(d);
    const m = d.milestones.find((x) => x.key === 'emd');
    if (m) { m.done = false; m.doneAt = null; }
    if (!d.manualStages.includes('emd')) d.manualStages.push('emd');
  }
  closingTracker.inferDealState(d);
  d.updatedAt = Date.now();
  await writeJson(s, dealKey(id), d);
  return ok({ ok: true, deal: d });
}

async function adminSetDealStatus(s, body) {
  const id = cleanStr(body.id, 64);
  if (!id) return bad('Missing id.');
  const d = await loadDeal(s, id);
  if (!d) return notFound('Deal not found.');
  const v = cleanStr(body.status, 40);
  if (!DEAL_STATUSES.includes(v)) return bad('Unknown deal status.');
  d.status = v;
  markManual(d, ['status']);
  if (v === 'closed') {
    d.manualStages = (Array.isArray(d.manualStages) ? d.manualStages : []).filter((k) => k !== 'closing');
    closingTracker.setStage(d, 'closing', true, new Date().toISOString());
  }
  closingTracker.inferDealState(d);
  d.updatedAt = Date.now();
  await writeJson(s, dealKey(id), d);
  return ok({ ok: true, deal: d });
}

// Backfill / self-heal: every signed Command Center contract drops
// into the tracker (Brenda's existing signed paper included), deduped
// by document/APN/address — opening the board can never duplicate a
// deal, and manual edits are preserved (auto-sync only fills blanks
// and advances stages). Page calls this once on load.
async function adminSyncContracts(event, s) {
  if (!blobs) return serverError('blobs unavailable');
  try { if (typeof blobs.connectLambda === 'function') blobs.connectLambda(event); } catch (e) {}
  const contractStore = blobs.getStore('cc-contract-signing');
  let synced = 0; let created = 0; const dealIds = [];
  const listed = await contractStore.list({ prefix: 'doc-' });
  const docs = [];
  for (const k of (listed && listed.blobs) || []) {
    const key = typeof k === 'string' ? k : k.key;
    if (!key) continue;
    let doc = null;
    try { const raw = await contractStore.get(key, { type: 'text' }); doc = raw ? JSON.parse(raw) : null; } catch (e) { doc = null; }
    if (doc) docs.push(doc);
  }
  // Oldest signed first so the latest real assignment lands last
  // and wins (never TEST BUYER over Jakob).
  const signedKey = (d) => Math.max(0, ...(d.signers || []).map((x) => Date.parse(x.signedAt || '') || 0), Date.parse(d.createdAt || '') || 0);
  docs.sort((a, b) => signedKey(a) - signedKey(b));
  for (const doc of docs) {
    try {
      const out = await closingTracker.syncContractToTracker(s, doc);
      if (out) { synced += 1; if (out.created) created += 1; if (!dealIds.includes(out.deal.id)) dealIds.push(out.deal.id); }
    } catch (e) { /* one bad doc never blocks the board */ }
  }
  return ok({ ok: true, synced, created, dealIds });
}

// ================= HANDLER =================

const ADMIN_ACTIONS = new Set([
  'getBoard', 'createDeal', 'updateDeal', 'deleteDeal', 'markTitleOrderSent',
  'addMilestone', 'setMilestoneDone', 'deleteMilestone', 'updateMilestone',
  'setEmdStatus', 'setDealStatus', 'syncContracts',
]);

exports.handler = async (event) => {
  if (event.httpMethod === 'OPTIONS') {
    return { statusCode: 204, headers: JSON_HEADERS, body: '' };
  }
  if (!isAdmin(event)) return unauth(); /* raw-401 before storage */

  let s;
  try {
    s = store(event);
  } catch (e) {
    return serverError(e.message);
  }

  const qs = event.queryStringParameters || {};
  let action = qs.action || '';
  let body = {};
  if (event.httpMethod === 'POST') {
    try {
      body = JSON.parse(event.body || '{}');
    } catch (e) {
      return bad('Request body must be JSON.');
    }
    action = body.action || action;
  }
  action = String(action);

  try {
    if (!ADMIN_ACTIONS.has(action)) {
      return bad('Unknown action. Pass ?action=getBoard (GET) or {action:...} (POST).');
    }
    if (!isAdmin(event)) return unauth();
    switch (action) {
      case 'getBoard': return await adminGetBoard(s);
      case 'createDeal': return await adminCreateDeal(s, body);
      case 'updateDeal': return await adminUpdateDeal(s, body);
      case 'deleteDeal': return await adminDeleteDeal(s, body);
      case 'markTitleOrderSent': return await adminMarkTitleOrderSent(s, body);
      case 'addMilestone': return await adminAddMilestone(s, body);
      case 'setMilestoneDone': return await adminSetMilestoneDone(s, body);
      case 'deleteMilestone': return await adminDeleteMilestone(s, body);
      case 'updateMilestone': return await adminUpdateMilestone(s, body);
      case 'setEmdStatus': return await adminSetEmdStatus(s, body);
      case 'setDealStatus': return await adminSetDealStatus(s, body);
      case 'syncContracts': return await adminSyncContracts(event, s);
      default: return bad('Unknown action.');
    }
  } catch (err) {
    console.error('[tracker-api]', action, err.message);
    return json(500, { error: 'Closing Tracker hit a snag', detail: String(err.message || err).slice(0, 200) });
  }
};

// Offline sanity checks (no network): node -e "const t=require('./tracker-api.js'); console.log(typeof t.handler)"
