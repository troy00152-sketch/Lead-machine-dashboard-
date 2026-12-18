// cc-closing-tracker-lib.js — automatic Closing Tracker sync
// (Dec 17, 2026, Troy: tracker works BOTH ways — automatic + manual.
// Troy does 5%: call sellers, lock deals. A signed Command Center
// contract drops into the Closing Tracker by itself and moves stages
// itself; manual edits on the board still work and are never
// clobbered by a later auto-sync.)
//
// Shared by cc-contract-sign.js (seller/Paula/assignment signed events)
// and tracker-api.js (title order sent, EMD/status manual moves,
// backfill). One deal per property: dedupe by source document id,
// then APN, then normalized street+zip — Brenda's existing deal is
// updated, never duplicated. TEST docs sync as TEST deals (Troy-only
// paper, clearly flagged) so the flow is provable without touching a
// real seller/buyer.
'use strict';

const crypto = require('crypto');

const AUTO_STAGES = [
  { key: 'seller-signed', label: 'Seller signed purchase contract' },
  { key: 'paula-signed', label: 'Paula signed (Fitness Lead Machine LLC)' },
  { key: 'assignment-signed', label: 'Assignment signed by buyer' },
  { key: 'title-opened', label: 'Title opened — contract sent to title company' },
  { key: 'emd', label: 'EMD collected and confirmed at title' },
  { key: 'closing', label: 'Closing scheduled and funded' },
];

function cleanStr(v, max) {
  const s = String(v == null ? '' : v).trim();
  return s.length > (max || 300) ? s.slice(0, max || 300) : s;
}
function money(v) {
  if (v == null || v === '') return null;
  const n = Number(String(v).replace(/[$,\s]/g, ''));
  return Number.isFinite(n) && n > 0 ? n : null;
}
function normAddr(v) {
  return String(v || '').toLowerCase()
    .replace(/\b(street|st)\b/g, 'st').replace(/\b(avenue|ave)\b/g, 'ave')
    .replace(/\b(road|rd)\b/g, 'rd').replace(/\b(drive|dr)\b/g, 'dr')
    .replace(/\b(lane|ln)\b/g, 'ln').replace(/\b(court|ct)\b/g, 'ct')
    .replace(/[^a-z0-9]/g, '');
}
function parseAddress(full) {
  const s = cleanStr(full, 300);
  const parts = s.split(',').map((x) => x.trim()).filter(Boolean);
  const out = { address: parts[0] || s, city: '', state: '', zip: '' };
  if (parts.length >= 2) out.city = parts[1];
  const tail = parts.slice(2).join(' ') || (parts.length === 2 ? '' : '');
  const m = /\b([A-Z]{2})\b\s*(\d{5})?/.exec(tail.toUpperCase());
  if (m) { out.state = m[1]; out.zip = m[2] || ''; }
  if (!out.zip) { const z = /\b(\d{5})\b/.exec(s); if (z) out.zip = z[1]; }
  return out;
}
function marketKey(doc, parsed) {
  const m = cleanStr(doc && doc.market, 40).toLowerCase().replace(/[\s-]+/g, '_');
  const known = ['indianapolis', 'cleveland', 'kansas_city', 'greenville', 'jacksonville', 'dayton', 'charlotte', 'birmingham'];
  if (known.includes(m)) return m;
  const city = String((parsed && parsed.city) || '').toLowerCase();
  const state = String((parsed && parsed.state) || '').toUpperCase();
  if (city.includes('jacksonville')) return 'jacksonville';
  if (city.includes('indianapolis')) return 'indianapolis';
  if (city.includes('birmingham')) return 'birmingham';
  if (city.includes('greenville') || state === 'NC') return 'greenville';
  if (city.includes('cleveland')) return 'cleveland';
  if (city.includes('dayton')) return 'dayton';
  if (city.includes('charlotte')) return 'charlotte';
  if (city.includes('kansas')) return 'kansas_city';
  return null;
}
function seedAutoMilestones() {
  return AUTO_STAGES.map((s) => ({
    id: 'auto_' + s.key, key: s.key, label: s.label, done: false, dueDate: null, auto: true, doneAt: null,
  }));
}
// Existing manual deals carry the old 6 TC milestones (no keys).
// Map them onto auto stages by label so Brenda's board keeps its
// history and gains the missing seller/Paula stages — no duplicates.
const LEGACY_LABEL_TO_KEY = [
  [/title opened/i, 'title-opened'],
  [/emd/i, 'emd'],
  [/assignment|buyer docs/i, 'assignment-signed'],
  [/closing scheduled|funded/i, 'closing'],
];
function ensureAutoMilestones(deal) {
  deal.milestones = Array.isArray(deal.milestones) ? deal.milestones : [];
  for (const m of deal.milestones) {
    if (!m.key) {
      const hit = LEGACY_LABEL_TO_KEY.find(([re]) => re.test(String(m.label || '')));
      if (hit) { m.key = hit[1]; m.auto = true; if (!m.id) m.id = 'auto_' + hit[1]; }
    }
  }
  const have = new Set(deal.milestones.map((m) => m.key).filter(Boolean));
  const seeded = seedAutoMilestones().filter((s) => !have.has(s.key));
  // Auto stages first, in stage order; manual/custom steps after.
  const byKey = {};
  for (const m of deal.milestones) if (m.key && AUTO_STAGES.some((s) => s.key === m.key)) byKey[m.key] = m;
  const ordered = AUTO_STAGES.map((s) => byKey[s.key] || seeded.find((x) => x.key === s.key)).filter(Boolean);
  const rest = deal.milestones.filter((m) => !(m.key && AUTO_STAGES.some((s) => s.key === m.key)));
  deal.milestones = ordered.concat(rest);
  return deal;
}
function setStage(deal, key, done, at) {
  // A stage Troy unchecked by hand stays unchecked (manual both ways).
  if (done && Array.isArray(deal.manualStages) && deal.manualStages.includes(key)) {
    const cur = (deal.milestones || []).find((x) => x.key === key);
    if (cur && !cur.done) return false;
  }
  ensureAutoMilestones(deal);
  const m = deal.milestones.find((x) => x.key === key);
  if (!m) return false;
  if (done && !m.done) { m.done = true; m.doneAt = at || new Date().toISOString(); return true; }
  return false;
}
// Manual edits win: auto-sync only fills blanks / advances stages,
// never overwrites a value Troy (or Allister) set by hand.
function fillBlank(deal, field, value) {
  if (value == null || value === '') return;
  if (deal[field] == null || deal[field] === '') deal[field] = value;
}
// TEST paper detection (Dec 17 live fail): a TEST assignment naming
// "TEST BUYER" $49k merged into Brenda's real deal and won over
// Jakob's real $40k assignment. doc.test alone is not enough —
// test markers in signer/assignee/address/legal also make it TEST,
// and TEST paper never touches a real deal (or vice versa).
function isTestLike(v) { return /\bTEST\b/i.test(String(v == null ? '' : v)); }
function docIsTest(doc) {
  if (!doc) return false;
  if (doc.test === true) return true;
  const a = doc.assignment || {};
  if (isTestLike(a.assignee_name) || isTestLike(a.assignee_signer_name)) return true;
  if (isTestLike(doc.propertyAddress)) return true;
  if (/TEST ONLY/i.test(String(doc.legalDescription || ''))) return true;
  return (doc.signers || []).some((x) => x.role !== 'buyer' && isTestLike(x.name));
}
function isManual(deal, field) {
  return Array.isArray(deal.manualFields) && deal.manualFields.includes(field);
}
// ---- date / evidence parsing (Dec 18, 2026 audit fix) ----
// Root causes found live: (1) the assignment form stores the closing
// date as assignment.original_closing_date in human form
// ("January 5, 2027") but sync only read ISO closing_date/close_date,
// so closingDate stayed TBD and the closing stage never checked;
// (2) EMD stage -> dropdown and EMD-at-title -> title-opened had no
// reverse inference, so a checked EMD stage left the dropdown on
// "due" and title unchecked; (3) title evidence fields
// (titleOrderSentAt/titleFileNumber/notes) are empty when title was
// opened by email outside the tracker, and nothing populated them
// from contract records. All inference below is generic evidence —
// no deal-specific values.
const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
function parseDateLoose(v) {
  const s = cleanStr(v, 60);
  if (!s) return null;
  let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (m) return validYmd(+m[1], +m[2], +m[3]);
  m = /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})\b/i.exec(s);
  if (m) return validYmd(+m[3], MONTHS[m[1].slice(0, 3).toLowerCase()], +m[2]);
  m = /\b(\d{1,2})\/(\d{1,2})\/(\d{4})\b/.exec(s);
  if (m) return validYmd(+m[3], +m[1], +m[2]);
  return null;
}
function validYmd(y, mo, d) {
  if (!(y >= 2000 && y <= 2100 && mo >= 1 && mo <= 12 && d >= 1 && d <= 31)) return null;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  return y + '-' + String(mo).padStart(2, '0') + '-' + String(d).padStart(2, '0');
}
// Explicit closing date from a contract record: structured fields
// first (assignment form's original_closing_date included), then the
// rendered contract text. A "30 days after" clause with no explicit
// date yields null — never compute/invent a closing date.
function extractClosingDate(doc) {
  if (!doc) return null;
  const a = doc.assignment || {};
  const add = doc.addendum || {};
  for (const v of [a.closing_date, a.close_date, a.original_closing_date, a.closingDate,
    doc.closingDate, doc.closing_date, add.closing_date, add.original_closing_date]) {
    const d = parseDateLoose(v);
    if (d) return d;
  }
  const text = String(doc.contractText || '');
  const pats = [
    /closing shall occur on or before\s+([^,.;\n]+)/i,
    /closing date[:\s]+(?:on or before\s+)?([^,.;\n]+)/i,
    /close on or before\s+([^,.;\n]+)/i,
  ];
  for (const re of pats) {
    const m = re.exec(text);
    if (m) { const d = parseDateLoose(m[1]); if (d) return d; }
  }
  return null;
}
// EMD amount from a signed assignment record (Dec 18 round 2 live
// fail: tracker showed $1,000 confirmed, actual signed EMD $2,000).
// Structured keys first (every spelling the creators use), then the
// rendered contract text — the signed paper itself. The assignment
// template reads "deposit $2,000.00 (or agreed amount: $X)": the
// agreed amount X is the deal's EMD when present.
function extractEmdAmount(doc) {
  if (!doc) return null;
  const a = doc.assignment || {};
  for (const v of [a.assignee_emd, a.assigneeEmd, a.emd, a.emd_amount, a.emdAmount,
    a.earnest_money, a.earnestMoney, doc.emdAmount, doc.emd_amount, doc.emd]) {
    const n = money(v);
    if (n) return n;
  }
  const text = String(doc.contractText || '');
  let m = /deposit\s+\$([\d,]+(?:\.\d{2})?)\s*\(or agreed amount:\s*\$?([\d,]+(?:\.\d{2})?)\)/i.exec(text);
  if (m) return money(m[2]) || money(m[1]);
  m = /earnest money deposit \(emd\)[^$\n]{0,80}\$([\d,]+(?:\.\d{2})?)/i.exec(text);
  if (m) return money(m[1]);
  m = /\bemd\b[^$\n]{0,60}\$([\d,]+(?:\.\d{2})?)/i.exec(text);
  if (m) return money(m[1]);
  m = /deposit (?:an earnest money deposit of|the sum of|\$)?\s*\$([\d,]+(?:\.\d{2})?)/i.exec(text);
  if (m) return money(m[1]);
  return null;
}
// Manual-wins, temporal: a hand edit made AFTER the assignment
// signed wins; a value carried on the deal from before signing (or
// frozen by the old mark-every-field-manual edit save, which left
// no per-field timestamp) does not block the signed paper.
function manualAfter(deal, field, iso) {
  if (!isManual(deal, field)) return false;
  const at = deal.manualFieldAt && deal.manualFieldAt[field];
  if (!at) return false; // legacy over-mark, no proof of a hand edit
  const t = Date.parse(at);
  const ref = Date.parse(iso || '');
  return !Number.isNaN(t) && (Number.isNaN(ref) || t > ref);
}
// Title evidence carried on a contract/title record: file number or
// title-order/opened stamps, in structured fields, doc events, or
// notes. A named title company alone is NOT proof title opened.
function extractTitleEvidence(doc) {
  const out = { titleFileNumber: '', titleOrderSentAt: null };
  if (!doc) return out;
  const a = doc.assignment || {};
  out.titleFileNumber = cleanStr(doc.titleFileNumber || doc.title_file_number ||
    a.titleFileNumber || a.title_file_number || a.file_number || a.title_file, 80);
  const sent = doc.titleOrderSentAt || doc.titleOpenedAt || a.title_order_sent_at || a.title_opened_at;
  if (sent && !Number.isNaN(Date.parse(sent))) out.titleOrderSentAt = new Date(sent).toISOString();
  const hay = [doc.notes, a.notes,
    ...(Array.isArray(doc.events) ? doc.events.map((e) => e && e.detail) : [])]
    .filter(Boolean).join('\n');
  if (!out.titleFileNumber) {
    const m = /(?:title\s+)?file\s*(?:#|no\.?|number)?\s*[:#]?\s*((?=[A-Za-z0-9-]*\d)[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*)/i.exec(hay);
    if (m) out.titleFileNumber = cleanStr(m[1], 80);
  }
  if (!out.titleOrderSentAt && /title (opened|order sent)|sent to title|opened with/i.test(hay)) {
    out.titleOrderSentAt = doc.updatedAt && !Number.isNaN(Date.parse(doc.updatedAt))
      ? new Date(doc.updatedAt).toISOString() : new Date().toISOString();
  }
  return out;
}
function stageDone(deal, key) {
  ensureAutoMilestones(deal);
  const m = deal.milestones.find((x) => x.key === key);
  return !!(m && m.done);
}
function stageDoneAt(deal, key) {
  ensureAutoMilestones(deal);
  const m = deal.milestones.find((x) => x.key === key);
  return (m && m.done && m.doneAt) || null;
}
function dealStamp(deal) {
  return deal.updatedAt ? new Date(deal.updatedAt).toISOString() : new Date().toISOString();
}
// Notes are an evidence field Troy/Allister can write by hand:
// "Title opened, file MBTA-…", "EMD received", "Closing Jan 5, 2027"
// populate the structured fields (blanks only, manual fields win).
function inferFromNotes(deal) {
  const notes = String(deal.notes || '');
  if (!notes) return;
  if (!cleanStr(deal.titleFileNumber, 80) && !isManual(deal, 'titleFileNumber')) {
    const m = /(?:title\s+)?file\s*(?:#|no\.?|number)?\s*[:#]?\s*((?=[A-Za-z0-9-]*\d)[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*)/i.exec(notes);
    if (m) deal.titleFileNumber = cleanStr(m[1], 80);
  }
  if (!deal.closingDate && !isManual(deal, 'closingDate')) {
    const m = /closing(?:\s+scheduled)?(?:\s+date)?\s*(?:on|:|is)?\s+([A-Za-z]{3,9}\.?\s+\d{1,2}(?:st|nd|rd|th)?,?\s+\d{4}|\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}\/\d{4})/i.exec(notes);
    if (m) { const d = parseDateLoose(m[1]); if (d) deal.closingDate = d; }
  }
}
function emdAtTitleProof(deal) {
  if (deal.emdStatus === 'confirmed at title') return dealStamp(deal);
  if (deal.emdReceivedAt && !Number.isNaN(Date.parse(deal.emdReceivedAt))) return new Date(deal.emdReceivedAt).toISOString();
  if (deal.emdConfirmedAt && !Number.isNaN(Date.parse(deal.emdConfirmedAt))) return new Date(deal.emdConfirmedAt).toISOString();
  if (stageDone(deal, 'emd')) return stageDoneAt(deal, 'emd') || dealStamp(deal);
  if (/\bemd\b[^.\n]{0,40}\b(received|confirmed|collected|deposited)\b/i.test(String(deal.notes || ''))) return dealStamp(deal);
  return null;
}
// Title opened proof beyond the tracker button: title order stamp,
// a title file number, notes saying title opened/sent, the deal
// already moved to closing/closed, EMD confirmed AT TITLE (title
// must be open for title to hold the EMD — Dec 18 live deal), or
// the closing stage itself done.
function titleOpenedProof(deal) {
  if (deal.titleOrderSentAt) return deal.titleOrderSentAt;
  if (cleanStr(deal.titleFileNumber, 80)) return dealStamp(deal);
  if (/title (opened|order sent)|sent to title|opened with/i.test(String(deal.notes || ''))) return dealStamp(deal);
  if (deal.status === 'closing' || deal.status === 'closed') return dealStamp(deal);
  const emd = emdAtTitleProof(deal);
  if (emd) return emd;
  if (stageDone(deal, 'closing')) return stageDoneAt(deal, 'closing') || dealStamp(deal);
  return null;
}
function inferTitleOpened(deal) {
  ensureAutoMilestones(deal);
  inferFromNotes(deal);
  const at = titleOpenedProof(deal);
  if (at) setStage(deal, 'title-opened', true, at);
  return !!at;
}
// Full board-state inference, both directions, manual wins:
// - EMD stage/dropdown/notes agree (checked stage => dropdown
//   "confirmed at title" unless Troy set the dropdown by hand;
//   a manual stage uncheck is never re-checked by inference).
// - Title opened from any title/EMD-at-title evidence.
// - Closing scheduled from an explicit closing date (stage
//   dueDate carries it); manual uncheck stays unchecked.
function inferDealState(deal) {
  if (!deal) return deal;
  ensureAutoMilestones(deal);
  if (deal.status === 'dead') return deal; // dead deals never advance
  inferFromNotes(deal);
  const emdAt = emdAtTitleProof(deal);
  if (emdAt) {
    setStage(deal, 'emd', true, emdAt);
    if (stageDone(deal, 'emd') && deal.emdStatus !== 'confirmed at title' && !isManual(deal, 'emdStatus')) {
      deal.emdStatus = 'confirmed at title';
    }
  }
  inferTitleOpened(deal);
  const close = parseDateLoose(deal.closingDate);
  if (close) {
    if (deal.closingDate !== close && !isManual(deal, 'closingDate')) deal.closingDate = close;
    const m = deal.milestones.find((x) => x.key === 'closing');
    if (m && !m.dueDate) m.dueDate = close;
    setStage(deal, 'closing', true, dealStamp(deal));
  } else if (deal.status === 'closed') {
    setStage(deal, 'closing', true, dealStamp(deal));
  }
  ensureAutoMilestones(deal);
  return deal;
}
// Real deals first, TEST deals below them; newest first within each
// group (Dec 18: two newer TEST deals sat above the real deal).
function isTestDeal(deal) {
  if (!deal) return false;
  if (deal.test === true) return true;
  return isTestLike(deal.address) || isTestLike(deal.seller) || isTestLike(deal.assigneeName);
}
function sortDeals(deals) {
  return (deals || []).slice().sort((a, b) =>
    (isTestDeal(a) ? 1 : 0) - (isTestDeal(b) ? 1 : 0) ||
    (b.createdAt || 0) - (a.createdAt || 0));
}
// Server tombstones: deleting an auto-synced deal must stick —
// syncContracts on next load recreated deleted TEST deals.
async function loadTombstones(s) {
  const t = await readJson(s, 'deal:tombstones', null);
  return t && Array.isArray(t.docIds) ? t : { docIds: [], keys: [] };
}
function tombstoneKey(test, address, zip) {
  return (test ? 'test:' : 'real:') + normAddr(address) + ':' + cleanStr(zip, 10);
}
async function recordTombstone(s, deal) {
  if (!s || !deal) return;
  const t = await loadTombstones(s);
  for (const id of deal.sourceDocIds || []) if (id && !t.docIds.includes(id)) t.docIds.push(id);
  const k = tombstoneKey(deal.test === true, deal.address, deal.zip);
  if (!t.keys.includes(k)) t.keys.push(k);
  await writeJson(s, 'deal:tombstones', t);
}

async function readJson(s, key, fallback) {
  try { const v = await s.get(key, { type: 'json' }); return v == null ? fallback : v; }
  catch (e) { return fallback; }
}
async function writeJson(s, key, obj) {
  await s.set(key, JSON.stringify(obj), { contentType: 'application/json' });
}
async function loadAllDeals(s) {
  let idx = await readJson(s, 'deal:index', null);
  if (!idx || !Array.isArray(idx.ids)) {
    const ids = [];
    try {
      const listed = await s.list({ prefix: 'deal:' });
      for (const e of (listed && listed.blobs) || []) {
        const m = /^deal:([^:]+)$/.exec(e.key || '');
        if (m && !ids.includes(m[1])) ids.push(m[1]);
      }
    } catch (e) { /* ignore */ }
    idx = { ids };
  }
  const deals = [];
  for (const id of idx.ids) {
    const d = await readJson(s, 'deal:' + id, null);
    if (d) deals.push(d);
  }
  return { idx, deals };
}
function findDeal(allDeals, doc, parsed) {
  // TEST paper never merges into a real deal (same APN/address on a
  // test envelope must not touch Brenda's board), and vice versa.
  const deals = allDeals.filter((d) => (d.test === true) === docIsTest(doc));
  const byDoc = deals.find((d) => Array.isArray(d.sourceDocIds) && d.sourceDocIds.includes(doc.id));
  if (byDoc) return byDoc;
  const apn = cleanStr(doc.apn, 80);
  if (apn) {
    const byApn = deals.find((d) => cleanStr(d.apn, 80) && cleanStr(d.apn, 80) === apn);
    if (byApn) return byApn;
  }
  const street = normAddr(parsed.address);
  const zip = cleanStr(parsed.zip, 10);
  return deals.find((d) => normAddr(d.address) === street && (!zip || !d.zip || cleanStr(d.zip, 10) === zip)) || null;
}

// Main entry: a contract doc changed signing state. Upserts the
// tracker deal and advances every stage the signatures prove.
// Returns {deal, created} or null when there is nothing to track
// (no property address). Never throws into the signing flow —
// caller wraps, and a tracker hiccup must not break a signature.
async function syncContractToTracker(trackerStore, doc, opts) {
  const o = opts || {};
  if (!trackerStore || !doc || !doc.propertyAddress) return null;
  if (doc.draft === true) return null;
  const kind = doc.kind || 'purchase';
  if (!['purchase', 'assignment', 'addendum'].includes(kind)) return null;
  const signers = doc.signers || [];
  const sellers = signers.filter((x) => x.role === 'seller1' || x.role === 'seller2');
  const buyer = signers.find((x) => x.role === 'buyer');
  const sellersDone = sellers.length > 0 && sellers.every((x) => x.status === 'signed');
  const paulaDone = !!(buyer && buyer.status === 'signed');
  if (!sellersDone && !paulaDone) return null; // drops in when signed

  const parsed = parseAddress(doc.propertyAddress);
  const tomb = await loadTombstones(trackerStore);
  if (tomb.docIds.includes(doc.id)) return null; // deleted by hand — stays deleted
  if (tomb.keys.includes(tombstoneKey(docIsTest(doc), parsed.address, parsed.zip))) return null;
  const { idx, deals } = await loadAllDeals(trackerStore);
  let deal = findDeal(deals, doc, parsed);
  const created = !deal;
  const now = Date.now();
  if (!deal) {
    deal = {
      id: 'ct_' + crypto.randomBytes(12).toString('hex'),
      address: parsed.address, city: parsed.city, state: parsed.state, zip: parsed.zip,
      seller: '', market: marketKey(doc, parsed), titleKey: null,
      contractPrice: null, emdAmount: null, contractDate: null, closingDate: null,
      apn: '', legalDescription: '', emdStatus: 'not due', status: 'under contract',
      titleOrderSentAt: null, titleOrderSentTo: null,
      milestones: seedAutoMilestones(), createdAt: now, updatedAt: now,
      autoSynced: true, sourceDocIds: [],
    };
  }
  deal.sourceDocIds = Array.isArray(deal.sourceDocIds) ? deal.sourceDocIds : [];
  if (!deal.sourceDocIds.includes(doc.id)) deal.sourceDocIds.push(doc.id);
  if (docIsTest(doc)) deal.test = true;
  const beforeSync = JSON.stringify(deal);
  deal.autoSynced = true;
  deal.lastAutoSyncAt = new Date(now).toISOString();

  fillBlank(deal, 'city', parsed.city);
  fillBlank(deal, 'state', parsed.state);
  fillBlank(deal, 'zip', parsed.zip);
  fillBlank(deal, 'apn', cleanStr(doc.apn, 80));
  fillBlank(deal, 'legalDescription', cleanStr(doc.legalDescription, 500));
  if (!deal.market) deal.market = marketKey(doc, parsed);
  // Heal a real deal already polluted by TEST paper.
  if (deal.test !== true && isTestLike(deal.assigneeName) && !isManual(deal, 'assigneeName')) {
    deal.assigneeName = ''; deal.assigneeTotal = null; deal.assignmentDocId = null; deal.assignmentSignedAt = null;
  }
  if (deal.test !== true && isTestLike(deal.seller) && !isManual(deal, 'seller')) deal.seller = '';

  const sellerNames = sellers.map((x) => x.name).filter(Boolean).join(' and ');
  const signedAt = (x) => (x && x.signedAt) || new Date(now).toISOString();
  const lastSellerAt = sellersDone ? sellers.map(signedAt).sort().pop() : null;

  if (kind === 'purchase' || kind === 'addendum') {
    if (kind === 'purchase') fillBlank(deal, 'seller', sellerNames);
    const price = money(doc.price) || money(doc.addendum && doc.addendum.amended_price);
    // Addendum price is the amended contract price — it supersedes.
    if (kind === 'addendum' && price) deal.contractPrice = price;
    else fillBlank(deal, 'contractPrice', price);
    if (sellersDone) {
      setStage(deal, 'seller-signed', true, lastSellerAt);
      if (!deal.contractDate && lastSellerAt) deal.contractDate = String(lastSellerAt).slice(0, 10);
    }
  }
  if (kind === 'assignment') {
    const a = doc.assignment || {};
    // Latest signed real assignment wins (Jakob $40k over any older
    // or TEST paper); an older replay never downgrades it, and a
    // manual assignee edit is never overwritten.
    const incomingAt = lastSellerAt || signedAt(buyer) || new Date(now).toISOString();
    const wins = !deal.assignmentSignedAt || incomingAt >= deal.assignmentSignedAt || isTestLike(deal.assigneeName);
    if (wins && sellersDone) {
      if (!isManual(deal, 'assigneeName')) deal.assigneeName = cleanStr(a.assignee_name, 200) || sellerNames;
      if (!isManual(deal, 'assigneeTotal')) deal.assigneeTotal = money(a.assignee_total_price) || money(doc.price);
      deal.assignmentDocId = doc.id;
      deal.assignmentSignedAt = incomingAt;
    } else {
      fillBlank(deal, 'assigneeName', cleanStr(a.assignee_name, 200) || sellerNames);
      fillBlank(deal, 'assigneeTotal', money(a.assignee_total_price) || money(doc.price));
    }
    const emd = extractEmdAmount(doc);
    if (emd && sellersDone && wins && !manualAfter(deal, 'emdAmount', incomingAt)) {
      // Winning signed assignment is the EMD record: it supersedes a
      // stale pre-signing amount ($1,000 carried on the deal vs the
      // signed $2,000). A hand edit after signing still wins above.
      deal.emdAmount = emd;
      if (Array.isArray(deal.manualFields)) deal.manualFields = deal.manualFields.filter((f) => f !== 'emdAmount');
      if (deal.emdStatus === 'not due' && !stageDone(deal, 'emd')) deal.emdStatus = 'due';
    } else if (emd && !isManual(deal, 'emdAmount')) {
      fillBlank(deal, 'emdAmount', emd);
      if (deal.emdStatus === 'not due' && !stageDone(deal, 'emd')) deal.emdStatus = 'due';
    }
    // Closing date: assignment.original_closing_date is human-form
    // ("January 5, 2027") — parse every explicit form, plus the
    // rendered closing sentence. Winning assignment supersedes a
    // purchase-paper date; manual closingDate is never overwritten.
    const close = extractClosingDate(doc);
    if (close && !isManual(deal, 'closingDate')) { if (wins && sellersDone) deal.closingDate = close; else fillBlank(deal, 'closingDate', close); }
    if (sellersDone) setStage(deal, 'assignment-signed', true, lastSellerAt);
  }
  if (kind === 'purchase' || kind === 'addendum') {
    const close = extractClosingDate(doc);
    if (close && !isManual(deal, 'closingDate')) fillBlank(deal, 'closingDate', close);
  }
  // Title evidence from the contract/title record populates the
  // deal's evidence fields (blanks only) so title-opened can check
  // even when title was opened outside the tracker button.
  const tev = extractTitleEvidence(doc);
  if (tev.titleFileNumber && !isManual(deal, 'titleFileNumber')) fillBlank(deal, 'titleFileNumber', tev.titleFileNumber);
  if (tev.titleOrderSentAt && !isManual(deal, 'titleOrderSentAt')) fillBlank(deal, 'titleOrderSentAt', tev.titleOrderSentAt);
  if (paulaDone) setStage(deal, 'paula-signed', true, signedAt(buyer));
  // EMD-at-title / title / closing-scheduled inference, both
  // directions, manual stages + fields preserved.
  inferDealState(deal);
  // No-change sync writes NOTHING. Rewriting the whole deal on
  // every board load clobbered manual status/APN edits when the
  // sync read a lagging pre-edit copy (Dec 17 live fail).
  const changed = created || JSON.stringify(Object.assign({}, deal, { updatedAt: 0, lastAutoSyncAt: 0 })) !== JSON.stringify(Object.assign(JSON.parse(beforeSync), { updatedAt: 0, lastAutoSyncAt: 0 }));
  if (!changed) return { deal, created: false, unchanged: true };
  deal.updatedAt = now;

  await writeJson(trackerStore, 'deal:' + deal.id, deal);
  if (!idx.ids.includes(deal.id)) {
    idx.ids.push(deal.id);
    await writeJson(trackerStore, 'deal:index', idx);
  }
  if (typeof o.onDeal === 'function') o.onDeal(deal, created);
  return { deal, created };
}

module.exports = {
  AUTO_STAGES, parseAddress, normAddr, marketKey, seedAutoMilestones,
  ensureAutoMilestones, setStage, syncContractToTracker, loadAllDeals,
  isTestLike, docIsTest, inferTitleOpened, recordTombstone, loadTombstones,
  parseDateLoose, extractClosingDate, extractTitleEvidence, extractEmdAmount, manualAfter,
  inferDealState, isTestDeal, sortDeals, stageDone,
};
