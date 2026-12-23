// cc-dossier-api.js — Second Brain Phase 1 (Troy go Dec 14, 2026
// 10:34 PM ET): Unified Deal Dossier + AI Pre-Call & Dispo Brief.
//
//   GET  ?address=..&phone=..   merged chronological timeline:
//        stored dossier events (cc-dossier-lib) + read-through
//        backfill from existing stores — Amber/manual SMS + notes +
//        call/voicemail rows from the cc-conversations thread,
//        deal-room offers/walkthroughs (VICTORIA dispo), seller-photo
//        sessions. Read-through never writes; nothing is invented.
//   POST {action:'brief', address, phone, numbers}  4-line brief.
//        Gemini via cc-model-router (engine pinned 'gemini', key in
//        Netlify env only). Gemini down/capped/unparseable -> honest
//        fallback built from dossier facts, labeled as fallback.
//   POST {action:'note', address, phone, body}  manual note event +
//        bell/push alert to Troy only (never Halima).
//   POST {action:'event', address, type, title, body, meta}
//        generic stored event (hooks: underwriting/buyer/county).
//   POST {action:'delete-event', address, id}  remove stored event.
//
// OFFER GATE (r13 E/F/G): headline numbers come ONLY from
// underwriting events the SERVER verified at write time
// (meta.serverEvidence: stampable exact3 approved ARV + listing
// not-found, re-derived via cc-offer-loi). Client-posted
// stampable/headlineProvenance claims, deal-room/manual/import/
// stored ARV and client brief numbers are SCREEN/reference only —
// never headline, never MAO/LAO derivation, never offerable.
// Rules locked: sold comps only (brief never prices), $749 admin,
// buyer copy never shows contract price (brief is internal-only and
// still never prints contract price), $10-15K assignment floor is a
// FLAG only — never blocks/kills a deal (Troy decision pending).
// All actions require lm_auth cookie. Sends nothing to sellers/buyers.
'use strict';

const crypto = require('crypto');
const lib = require('./cc-dossier-lib');
const freshness = require('./cc-evidence-freshness');

let blobs = null;
try { blobs = require('@netlify/blobs'); } catch (e) { blobs = null; }

const JSON_HEADERS = {
  'Content-Type': 'application/json',
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Cache-Control': 'no-store',
};
const json = (status, obj) => ({ statusCode: status, headers: JSON_HEADERS, body: JSON.stringify(obj) });
const ok = (obj) => json(200, obj);
const bad = (msg) => json(400, { error: msg });
const unauth = () => json(401, { error: 'Not signed in — open the dashboard and sign in first.' });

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
  if (!secret) return false;
  const headers = event.headers || {};
  const cookie = getCookie(headers.cookie || headers.Cookie || '', 'lm_auth');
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

const deps = { stores: {}, router: null, geminiAudio: null, verifyOffer: null, geminiHandler: null };
function store(name, event) {
  if (deps.stores[name]) return deps.stores[name]();
  if (!blobs) throw new Error('The @netlify/blobs module is not installed.');
  try { if (typeof blobs.connectLambda === 'function' && event) blobs.connectLambda(event); } catch (e) { /* best-effort */ }
  return blobs.getStore(name);
}
async function readJson(s, key) {
  try {
    const v = await s.get(key, { type: 'json' });
    return v && typeof v === 'object' ? v : null;
  } catch (e) { return null; }
}
function phoneKey(phone) {
  const d = String(phone || '').replace(/\D/g, '');
  return d.length === 11 && d[0] === '1' ? d.slice(1) : d;
}
const money = (v) => {
  const n = Number(v);
  return v != null && v !== '' && isFinite(n) && n > 0 ? '$' + Math.round(n).toLocaleString() : null;
};

// r13: only a server-minted evidence record headlines. Shape is
// cc-offer-loi's evidence (stampable exact3, evidence-complete,
// >=3 anchors, listing not-found, provenance wrapper). A stored
// event claiming stampable/exact3/troy-edit without this record —
// or with numbers that do not match it — is SCREEN.
// r13-C: headline evidence must also be FRESH (one MLS publication
// cycle, 12h). Expired server evidence headlines nothing — numbers
// ride as SCREEN with requalification required until re-derived.
function serverEvidenceValid(ev, meta, nowMs, address) {
  if (!ev || typeof ev !== 'object' || !meta) return false;
  // One authority (Task C): cc-offer-loi evidenceComplete — fresh,
  // trio match, isLot/repairs, land anchors for lots, and the
  // evidence must be for THIS property (street identity, not just
  // house number).
  return require('./cc-offer-loi.js').evidenceComplete(ev, {
    address: address || undefined,
    arv: meta.arv, mao: meta.mao, lao: meta.lao,
    repairs: meta.repairs != null ? meta.repairs : undefined,
    isLot: typeof meta.isLot === 'boolean' ? meta.isLot : undefined,
    nowMs,
  }) && ev.source === 'gemini-comps-server';
}
async function verifyServerOffer(address, offerAmount, opts) {
  const verify = deps.verifyOffer
    || ((addr, amt, o) => require('./cc-offer-loi.js')
      .verifyOfferServer(addr, amt, o, { geminiHandler: deps.geminiHandler }));
  try { return await verify(address, offerAmount, opts || {}); }
  catch (e) { return { ok: false, code: 'comps_unavailable' }; }
}

// ---- server gate: display/copy/export sanitizers ----
// Unapproved ARV/MAO/LAO never leave in a dossier response: stored
// underwriting meta/body, deal-room ARV, voice proposals, brief and
// CEO-audit text are all re-checked against fresh server evidence
// for this address on every read, however they were written.
const TRIO_TEXT_RE = /\b(ARV|MAO|LAO|after[- ]repair value)\b([^0-9$]{0,20})\$?[\d,]+(?:\.\d+)?\s?k?/gi;
function redactTrioText(text) {
  return String(text || '').replace(TRIO_TEXT_RE, '$1 withheld (not approved)');
}
function sanitizeEvent(e, address) {
  if (!e || typeof e !== 'object') return e;
  const out = Object.assign({}, e, { meta: Object.assign({}, e.meta || {}) });
  const meta = out.meta;
  if (e.type === 'underwriting') {
    if (serverEvidenceValid(meta.serverEvidence, meta, undefined, address)) {
      meta.arv = meta.serverEvidence.arv;
      meta.mao = meta.serverEvidence.mao;
      meta.lao = meta.serverEvidence.lao;
      out.body = 'ARV ' + money(meta.arv) + ' · repairs ' + money(meta.repairs)
        + ' · MAO ' + money(meta.mao) + ' · LAO ' + money(meta.lao) + ' (approved)';
      return out;
    }
    for (const k of ['arv','mao','lao','range','comps','serverEvidence',
      'pricingEvidence','pricingProvenance','basis','confidence']) delete meta[k];
    meta.screenOnly = true;
    meta.requalificationRequired = true;
    meta.pricingWithheld = true;
    out.title = redactTrioText(out.title);
    out.body = 'Underwriting numbers withheld — not server-approved (SCREEN). Re-derive approved evidence before offering.';
    return out;
  }
  if (meta.proposed) {
    const pr = meta.proposed;
    const ok = pr && serverEvidenceValid(pr.serverEvidence, pr, undefined, address);
    if (!ok) meta.proposed = null;
  }
  delete meta.serverEvidence; delete meta.pricingEvidence;
  out.title = redactTrioText(out.title);
  out.body = redactTrioText(out.body);
  return out;
}
function redactTrioTextSafe(numbers) {
  const approved = numbers && numbers.stampable && numbers.pricingEvidence;
  return (line) => (approved ? line : redactTrioText(line));
}
function sanitizeAudit(audit) {
  if (!audit || typeof audit !== 'object') return audit;
  const walk = (v) => {
    if (typeof v === 'string') {
      return v.replace(/(?<!approved )\b(ARV|MAO|LAO)\b([^0-9$]{0,15})\$[\d,]+/gi,
        '$1 withheld (not approved)');
    }
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') {
      const o = {}; for (const [k, val] of Object.entries(v)) o[k] = walk(val); return o;
    }
    return v;
  };
  return walk(audit);
}

// ---- read-through backfill ----
function threadEvents(thread) {
  const out = [];
  const msgs = thread && Array.isArray(thread.messages) ? thread.messages : [];
  for (const m of msgs) {
    if (!m || typeof m.at !== 'number') continue;
    const body = String(m.body || '').slice(0, 1000);
    if (m.kind === 'note') {
      out.push({ id: 'thread-note-' + (m.id || m.at), at: m.at, type: 'note', source: 'thread', title: 'Internal note', body, meta: {} });
    } else if (m.kind === 'dnd-event') {
      continue;
    } else if (/voicemail|call/i.test(String(m.kind || m.type || '')) || m.voicemail) {
      out.push({ id: 'thread-call-' + (m.id || m.at), at: m.at, type: 'call', source: 'sam/voice', title: m.dir === 'in' ? 'Inbound call / voicemail' : 'Call', body, meta: {} });
    } else if (body) {
      out.push({
        id: 'thread-sms-' + (m.id || m.at), at: m.at, type: 'sms',
        source: m.dir === 'in' ? 'seller' : (m.kind === 'manual' ? 'troy' : 'amber'),
        title: m.dir === 'in' ? 'Seller text' : 'Text sent', body, meta: {},
      });
    }
  }
  return out;
}

async function dealRoomEvents(address, event, collect) {
  const out = [];
  try {
    const s = store('deal-rooms', event);
    const idx = await readJson(s, 'deal:index');
    const ids = idx && Array.isArray(idx.ids) ? idx.ids.slice(-60) : [];
    const want = lib.normalizeAddress(address);
    for (const id of ids) {
      const d = await readJson(s, 'deal:' + id);
      if (!d || lib.dossierKey(d.address) !== lib.dossierKey(address)) continue;
      out.push({
        id: 'room-' + id, at: d.createdAt || d.updatedAt || 0, type: 'buyer',
        source: 'victoria', title: 'Deal room opened (VICTORIA dispo)',
        body: [money(d.askingPrice) ? 'Asking ' + money(d.askingPrice) : '',
          (Number(d.arv) > 0 && require('./cc-offer-loi.js').evidenceComplete(d.pricingEvidence,
            { address: d.address, arv: Math.round(Number(d.arv)) }))
            ? 'ARV ' + money(d.pricingEvidence.arv) + ' (approved)' : '',
          money(d.estRepairs) ? 'Repairs ' + money(d.estRepairs) : ''].filter(Boolean).join(' · '),
        meta: { dealId: id },
      });
      if (collect) {
        if (!collect.numbers) collect.numbers = {};
        if (d.askingPrice) collect.numbers.asking = d.askingPrice;
        // Server-stored contract price (deal room) feeds the brief
        // $10-15K floor flag; client brief numbers stay ignored (r13),
        // so without this the flag could never fire.
        if (Number(d.contractPrice) > 0) collect.numbers.contractPrice = Number(d.contractPrice);
        // Deal-room ARV is stored/manual reference — withheld from
        // every response unless fresh server evidence approves it.
        if (d.arv) {
          if (require('./cc-offer-loi.js').evidenceComplete(d.pricingEvidence,
            { address: d.address, arv: Math.round(Number(d.arv)) })) {
            collect.numbers.arv = d.pricingEvidence.arv;
            collect.numbers.mao = d.pricingEvidence.mao;
            collect.numbers.lao = d.pricingEvidence.lao;
            collect.numbers.arvSource = 'Server-verified stampable exact3 ARV (approved)';
            collect.numbers.stampable = true;
            collect.numbers.pricingEvidence = d.pricingEvidence;
            collect.numbers.pricingProvenance = d.pricingEvidence.provenance;
            // Evidence repairs are the verified input the trio was
            // computed on — surface them (brief/Deal Sheet) instead
            // of leaving repairs blank when estRepairs is absent.
            if (Number(d.pricingEvidence.repairs) >= 0) {
              collect.numbers.repairs = Number(d.pricingEvidence.repairs);
              collect.numbers.repairsSource = 'Repairs input on verified run';
            }
          } else {
            collect.numbers.pricingWithheld = true;
            collect.numbers.requalificationRequired = true;
          }
        }
        if (d.estRepairs && collect.numbers.repairs == null) { collect.numbers.repairs = d.estRepairs; collect.numbers.repairsSource = 'Deal-room repairs (stored)'; }
      }
      const offers = await readJson(s, 'deal:' + id + ':offers');
      for (const o of Array.isArray(offers) ? offers : []) {
        out.push({
          id: 'offer-' + id + '-' + (o.at || o.amount), at: o.at || 0, type: 'buyer',
          source: 'victoria', title: 'Buyer offer — ' + String(o.buyerName || 'buyer').slice(0, 80),
          body: money(o.amount) || '', meta: { amount: o.amount || null, buyerPhone: o.buyerPhone || o.phone || '' },
        });
      }
      const walks = await readJson(s, 'deal:' + id + ':walkthroughs');
      for (const w of Array.isArray(walks) ? walks : []) {
        out.push({
          id: 'walk-' + id + '-' + (w.at || w.buyerName), at: w.at || 0, type: 'buyer',
          source: 'victoria', title: 'Walkthrough — ' + String(w.buyerName || 'buyer').slice(0, 80),
          body: String(w.notes || w.feedback || '').slice(0, 1000), meta: {},
        });
      }
    }
  } catch (e) { /* backfill is best-effort */ }
  return out;
}

async function photoEvents(address, phone, event) {
  const out = [];
  try {
    const s = store('seller-photos', event);
    const listing = await s.list();
    const keys = ((listing && listing.blobs) || [])
      .map((b) => b && b.key)
      .filter((k) => typeof k === 'string' && k.endsWith('/manifest.json'))
      .slice(0, 100);
    const want = lib.normalizeAddress(address);
    const pk = phoneKey(phone);
    for (const key of keys) {
      const m = await readJson(s, key);
      if (!m) continue;
      const match = (want && lib.dossierKey(m.address) === lib.dossierKey(address))
        || (pk && phoneKey(m.phone) === pk);
      if (!match) continue;
      const at = Date.parse(m.createdAt || '') || 0;
      out.push({
        id: 'photos-' + key, at, type: 'photo', source: 'seller-photos',
        title: 'Seller photo link' + (m.complete ? ' — completed' : ''),
        body: (Array.isArray(m.photos) ? m.photos.length : 0) + ' photo(s)' + (m.notes ? ' · ' + String(m.notes).slice(0, 300) : ''),
        meta: {},
      });
    }
  } catch (e) { /* best-effort */ }
  return out;
}

async function mergedTimeline(address, phone, event) {
  const stored = await lib.loadDossier(address, event);
  let derived = [];
  const collect = {};
  const roomEvents = await dealRoomEvents(address, event, collect);
  // Safe linkage only: explicit linkedPhones, buyer-activity phones
  // for this address, deal-room offer phones. Never guessed.
  const phones = new Set();
  if (phoneKey(phone)) phones.add(phoneKey(phone));
  for (const pk of (stored.linkedPhones || [])) phones.add(phoneKey(pk));
  let buyers = {};
  try { buyers = await lib.buyerActivityFor([], address, event); } catch (e) { buyers = {}; }
  for (const k of Object.keys(buyers)) if (buyers[k].buyerPhone) phones.add(phoneKey(buyers[k].buyerPhone));
  for (const e of roomEvents) if (e.meta && e.meta.buyerPhone) phones.add(phoneKey(e.meta.buyerPhone));
  for (const pk of phones) {
    if (!pk) continue;
    try {
      const thread = await readJson(store('cc-conversations', event), pk);
      derived = derived.concat(threadEvents(thread).map((e) => Object.assign({}, e, { id: e.id + '-' + pk, meta: Object.assign({}, e.meta, { phone: pk }) })));
    } catch (e) { /* best-effort */ }
  }
  derived = derived.concat(roomEvents);
  derived = derived.concat(await photoEvents(address, phone, event));
  // buyer activity as timeline events
  for (const k of Object.keys(buyers)) {
    for (const a of (buyers[k].activity || [])) {
      if (a.addressKey && a.addressKey !== lib.dossierKey(address)) continue;
      derived.push({ id: 'bid-' + a.id, at: a.at, type: 'buyer', source: 'victoria',
        title: 'Buyer ' + a.kind + ' — ' + (a.buyerName || a.buyerPhone || 'buyer'),
        body: [money(a.amount), a.note].filter(Boolean).join(' · '), meta: { amount: a.amount, kind: a.kind, activityId: a.id, buyerPhone: a.buyerPhone || '', buyerName: a.buyerName || '' } });
    }
  }
  const seen = new Set();
  const all = [];
  for (const e of (stored.events || []).concat(derived)) {
    if (!e || seen.has(e.id)) continue;
    seen.add(e.id);
    all.push(e);
  }
  all.sort((a, b) => (a.at || 0) - (b.at || 0));
  // numbers: deal-room + latest stored underwriting meta
  const numbers = Object.assign({}, collect.numbers || {});
  let comps = [];
  for (const e of all) {
    if (e.type === 'underwriting' && e.meta) {
      // r13: headline ONLY server-verified evidence events. Client
      // stampable/exact3/troy-edit claims and legacy stored events
      // without meta.serverEvidence are SCREEN — reference only.
      if (!serverEvidenceValid(e.meta.serverEvidence, e.meta, undefined, address)) {
        if (Number(e.meta.arv) > 0 || e.meta.screenOnly) {
          const evFresh = freshness.approvalFreshness(
            e.meta.serverEvidence && e.meta.serverEvidence.checkedAt);
          numbers.pricingWithheld = true;
          numbers.requalificationRequired = true;
          if (evFresh.reason === 'expired') {
            numbers.pricingEvidenceExpired = true;
            numbers.pricingEvidenceExpiresAt = evFresh.expiresAt;
            numbers.requalificationRequired = true;
          }
        }
        continue;
      }
      for (const f of ['arv', 'repairs', 'mao', 'lao', 'asking']) if (e.meta[f]) numbers[f] = e.meta[f];
      numbers.arvSource = 'Server-verified stampable exact3 ARV (approved)';
      numbers.headlineProvenance = 'exact3';
      numbers.stampable = true;
      numbers.pricingEvidence = e.meta.serverEvidence;
      numbers.pricingProvenance = e.meta.serverEvidence.provenance;
      if (e.meta.repairs) numbers.repairsSource = 'Repairs input on verified run';
      if (Array.isArray(e.meta.comps) && e.meta.comps.length) comps = e.meta.comps;
      if (e.meta.range) numbers.range = e.meta.range;
      if (e.meta.confidence) numbers.confidence = e.meta.confidence;
      if (e.meta.basis) numbers.basis = e.meta.basis;
      if (e.meta.listingNote) numbers.listingNote = e.meta.listingNote;
    }
  }
  // Phase 3 numbers sync (Troy catch Dec 14: brief had ARV, Deal
  // Sheet header blank): derive MAO/LAO from best verified ARV with
  // Troy tiers. Repairs: verified deal repairs win, else $30K
  // standard — source labeled, never invented comps.
  if (Number(numbers.arv) > 0 && !(Number(numbers.mao) > 0)) { // approved ARV only — SCREEN ARV never derives MAO/LAO
    const repairs = Number(numbers.repairs) > 0 ? Number(numbers.repairs) : 30000;
    if (!(Number(numbers.repairs) > 0)) { numbers.repairs = repairs; numbers.repairsSource = 'Standard $30K repairs (not verified)'; }
    const r = recalc(numbers.arv, repairs);
    if (r) { numbers.mao = r.mao; numbers.lao = r.lao; numbers.maoSource = 'Troy tier math on ' + (numbers.arvSource || 'ARV on file'); }
  }
  if (Number(numbers.arv)) delete numbers.pricingWithheld;
  if (!Number(numbers.arv)) {
    delete numbers.mao; delete numbers.lao; delete numbers.range;
    delete numbers.pricingEvidence; delete numbers.pricingProvenance;
    numbers.stampable = false;
  }
  return { address: stored.address || address,
    events: all.slice(-200).map((e) => sanitizeEvent(e, address)),
    numbers, comps: Number(numbers.arv) ? comps : [], buyers, linkedPhones: [...phones] };
}

// ---- brief ----
function numbersLine(numbers) {
  const n = numbers || {};
  const parts = [];
  const approved = money(n.arv) && n.stampable === true && n.pricingEvidence;
  if (approved) parts.push('ARV ' + money(n.arv) + ' (approved)');
  else if (n.pricingWithheld) parts.push('ARV/MAO/LAO withheld (not approved — do not offer)');
  if (money(n.repairs)) parts.push('repairs ' + money(n.repairs));
  if (approved && money(n.mao)) parts.push('MAO ceiling ' + money(n.mao));
  if (approved && money(n.lao)) parts.push('LAO opening ' + money(n.lao));
  if (money(n.asking)) parts.push('asking ' + money(n.asking));
  if (approved && n.range && money(n.range.low) && money(n.range.high)) parts.push('ARV range ' + money(n.range.low) + '–' + money(n.range.high));
  if (n.confidence) parts.push(n.confidence + ' confidence');
  if (n.basis) parts.push('basis ' + n.basis);
  let line = parts.length ? parts.join(' · ') : 'No underwriting numbers on file yet — run OLIVE comps before quoting.';
  // $10-15K floor: flag only, never kill (Troy decision pending).
  const ask = Number(n.asking); const contract = Number(n.contractPrice);
  if (isFinite(ask) && isFinite(contract) && ask > 0 && contract > 0) {
    const spread = ask - contract;
    if (spread < 10000) line += ' · ⚠️ spread ' + money(spread) + ' is below the $10–15K assignment floor (flag only, deal stays live)';
  }
  return line;
}

function fallbackBrief(events, numbers) {
  const last = events.length ? events[events.length - 1] : null;
  const sellerTexts = events.filter((e) => e.type === 'sms' && e.source === 'seller');
  const condition = events.filter((e) => /roof|hvac|ac |furnace|fire|smoke|damage|repair/i.test((e.title || '') + ' ' + (e.body || ''))).slice(-1)[0];
  return [
    'Last touch: ' + (last ? last.title + (last.body ? ' — ' + String(last.body).slice(0, 140) : '') : 'no touchpoints logged yet') + '. Promise on file: none recorded — confirm on the call.',
    'Motivation/timeline: ' + (sellerTexts.length ? 'from seller texts: "' + String(sellerTexts[sellerTexts.length - 1].body).slice(0, 140) + '"' : 'not recorded yet — ask first, condition before a number.'),
    'Condition: ' + (condition ? String(condition.body || condition.title).slice(0, 180) : 'no verified roof/HVAC ages on file — get exact ages and photos.'),
    'Numbers/next move: ' + numbersLine(numbers) + ' Next: pull seller price first, then anchor at LAO.',
  ];
}

const BRIEF_SYSTEM = [
  'You are the Second Brain pre-call briefer for Troy, a real estate wholesaler (Direct Property Buyers).',
  'Given a chronological deal dossier for ONE property, reply with EXACTLY 4 lines, no headings, no extra text:',
  'Line 1 starts "Last touch:" — last touchpoint and any promise made (or "no promise recorded").',
  'Line 2 starts "Motivation:" — seller core motivation and timeline (or "not recorded").',
  'Line 3 starts "Condition:" — verified repair/condition notes including exact roof/HVAC ages if present (or "roof/HVAC ages not on file").',
  'Line 4 starts "Numbers/next move:" — copy the underwriting numbers given verbatim, then the single next tactical move.',
  'Use ONLY facts in the dossier. Never invent a price, age, date, or promise. Never state a contract purchase price. Sold comps only; never suggest condos/townhomes/mobile homes/red tags/flood zones/failed perc.',
].join(' ');

function parseBrief(text) {
  const lines = String(text || '').split('\n').map((l) => l.trim()).filter(Boolean);
  if (lines.length !== 4) return null;
  const labels = [/^last touch:/i, /^motivation:/i, /^condition:/i, /^numbers\/next move:/i];
  for (let i = 0; i < 4; i++) if (!labels[i].test(lines[i])) return null;
  return lines;
}

async function buildBrief(address, phone, numbers, event) {
  const tl = await mergedTimeline(address, phone, event);
  const events = tl.events;
  // r13: client-supplied brief numbers are ignored — only the
  // server-derived dossier numbers (approved ARV or labeled SCREEN)
  // may be quoted. Manual/stored numbers never become verified here.
  numbers = Object.assign({}, tl.numbers || {});
  const fallback = fallbackBrief(events, numbers);
  const router = deps.router || require('./cc-model-router');
  const dossierText = events.slice(-60).map((e) =>
    new Date(e.at || 0).toISOString().slice(0, 16) + ' [' + e.type + '/' + e.source + '] ' + e.title + (e.body ? ': ' + String(e.body).slice(0, 300) : '')
  ).join('\n').slice(0, 12000);
  try {
    const result = await router.complete({
      job: 'thread-summarize',
      engine: 'gemini',
      messages: [
        { role: 'system', content: BRIEF_SYSTEM },
        { role: 'user', content: 'Property: ' + address + '\nUnderwriting (OLIVE, copy verbatim): ' + numbersLine(numbers) + '\n\nDossier:\n' + (dossierText || '(empty)') },
      ],
      maxTokens: 600,
      timeoutMs: 20000,
    });
    if (result && result.ok) {
      const parsed = parseBrief(result.content);
      if (parsed) {
        // Copy gate: the model may only state dollar figures that
        // are approved numbers, asking/repairs, or amounts already
        // in the sanitized dossier (seller asks, buyer bids). Any
        // other figure — an invented or unapproved trio — falls
        // back to the honest server-built brief.
        const allowed = new Set();
        const addAmt = (v) => { if (Number(v) > 0) allowed.add(Math.round(Number(v))); };
        if (numbers.stampable && numbers.pricingEvidence) {
          addAmt(numbers.arv); addAmt(numbers.mao); addAmt(numbers.lao);
          if (numbers.range) { addAmt(numbers.range.low); addAmt(numbers.range.high); }
        }
        addAmt(numbers.asking); addAmt(numbers.repairs);
        for (const e of events) {
          for (const m of String((e.title || '') + ' ' + (e.body || '')).matchAll(/\$([\d,]+)/g)) {
            addAmt(m[1].replace(/,/g, ''));
          }
          if (e.meta && e.meta.amount) addAmt(e.meta.amount);
        }
        const stated = parsed.join(' ').match(/\$([\d,]+)/g) || [];
        const clean = stated.every((t) => allowed.has(Number(t.replace(/[$,]/g, ''))));
        if (clean) return { lines: parsed.map(redactTrioTextSafe(numbers)), source: 'gemini', model: result.model || null, eventCount: events.length };
      }
    }
    return { lines: fallback, source: 'fallback', reason: (result && (result.status || result.error)) || 'unparseable', eventCount: events.length };
  } catch (e) {
    return { lines: fallback, source: 'fallback', reason: String((e && e.message) || e).slice(0, 120), eventCount: events.length };
  }
}


// ---- Phase 2 voice-memo walkthrough ----
function maoTier(arv) {
  if (!arv || arv <= 0) return null;
  if (arv < 120000) return 0.70;
  if (arv < 220000) return 0.80;
  if (arv < 300000) return 0.815;
  if (arv < 400000) return 0.829;
  return 0.849;
}
function recalc(arv, repairs) {
  const t = maoTier(Number(arv));
  if (!t || !isFinite(Number(repairs))) return null;
  const mao = Math.round((Number(arv) - Number(repairs)) * t);
  return { arv: Number(arv), repairs: Number(repairs), mao, lao: Math.round(mao * 0.70) };
}
function parseVoiceJson(text) {
  try {
    const m = String(text || '').match(/\{[\s\S]*\}/);
    if (!m) return null;
    const j = JSON.parse(m[0]);
    const num = (v) => (isFinite(Number(v)) && Number(v) > 0 ? Number(v) : null);
    return {
      transcript: String(j.transcript || '').slice(0, 6000),
      updated_repair_estimate: num(j.updated_repair_estimate),
      repair_line_items: Array.isArray(j.repair_line_items) ? j.repair_line_items.slice(0, 30).map((x) => String(x).slice(0, 200)) : [],
      roof_age: j.roof_age != null ? String(j.roof_age).slice(0, 60) : '',
      hvac_age: j.hvac_age != null ? String(j.hvac_age).slice(0, 60) : '',
      property_condition_notes: String(j.property_condition_notes || '').slice(0, 2000),
      access_instructions: String(j.access_instructions || '').slice(0, 500),
    };
  } catch (e) { return null; }
}
const VOICE_PROMPT = 'Transcribe this walkthrough voice memo and extract ONLY what was said. Reply with JSON only: {"transcript":"","updated_repair_estimate":null,"repair_line_items":[],"roof_age":"","hvac_age":"","property_condition_notes":"","access_instructions":""}. Numbers only when stated; null/empty when not stated. Never invent.';
async function geminiAudio(body) {
  if (deps.geminiAudio) return deps.geminiAudio(body);
  const key = process.env.GEMINI_API_KEY;
  if (!key) throw new Error('GEMINI_API_KEY not set');
  const models = ['gemini-3.5-flash', 'gemini-3.5-flash-lite'];
  let lastErr = null;
  for (const model of models) {
    try {
      const r = await fetch('https://generativelanguage.googleapis.com/v1beta/models/' + model + ':generateContent', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
        body: JSON.stringify({ contents: [{ parts: [
          { text: VOICE_PROMPT },
          { inlineData: { mimeType: String(body.mimeType || 'audio/webm').slice(0, 60), data: body.audioBase64 } },
        ] }], generationConfig: { maxOutputTokens: 2000 } }),
      });
      const j = await r.json().catch(() => ({}));
      const text = j && j.candidates && j.candidates[0] && j.candidates[0].content && j.candidates[0].content.parts
        ? j.candidates[0].content.parts.map((x) => x.text || '').join('') : '';
      const parsed = parseVoiceJson(text);
      if (parsed) return parsed;
      lastErr = new Error('Gemini audio unparseable (' + r.status + ')');
    } catch (e) { lastErr = e; }
  }
  throw lastErr || new Error('Gemini audio failed');
}
async function voiceMemo(address, body, event) {
  let extracted = null, source = 'gemini';
  if (body.audioBase64) {
    if (String(body.audioBase64).length > 8000000) throw new Error('Recording too large — keep walkthrough notes under ~4 minutes.');
    extracted = await geminiAudio(body);
  } else if (body.transcript) {
    source = 'transcript-only';
    extracted = parseVoiceJson(JSON.stringify({ transcript: body.transcript, property_condition_notes: body.transcript })) || { transcript: String(body.transcript).slice(0, 6000), updated_repair_estimate: null, repair_line_items: [], roof_age: '', hvac_age: '', property_condition_notes: '', access_instructions: '' };
  } else throw new Error('audioBase64 or transcript required');
  const tl = await mergedTimeline(address, body.phone || '', event);
  // r13: body.arv (client/manual) is ignored; recalc only off the
  // approved ARV, and the evidence rides the proposal so approval
  // can stamp a server-verified underwriting event.
  const arv = tl.numbers && tl.numbers.arv;
  const proposed = (extracted.updated_repair_estimate && Number(arv) > 0
    && tl.numbers.pricingEvidence)
    ? Object.assign(recalc(arv, extracted.updated_repair_estimate),
      { serverEvidence: tl.numbers.pricingEvidence }) : null;
  const victoriaDraft = 'VICTORIA draft (not sent): ' + address + ' — ' + (extracted.property_condition_notes || 'condition update on file')
    + (extracted.roof_age ? ' Roof: ' + extracted.roof_age + '.' : '') + (extracted.hvac_age ? ' HVAC: ' + extracted.hvac_age + '.' : '')
    + ' As-is. Reply for photos and access.';
  const saved = await lib.appendEvent(address, {
    type: 'voice', source: 'voice-memo', title: '🎙️ Walkthrough voice note — PROPOSED, awaiting Troy approval',
    body: extracted.transcript || extracted.property_condition_notes,
    meta: { extracted, proposed, status: 'pending', victoriaDraft },
  }, event);
  const alert = await lib.alertTroy({ address, phone: body.phone || '', title: '🎙️ Voice note needs your approval', preview: extracted.property_condition_notes || extracted.transcript }, event);
  return { event: sanitizeEvent(saved.event, address), extracted, source, alert };
}
async function voiceDecide(address, body, event) {
  const approve = body.decision === 'approve';
  if (!approve && body.decision !== 'reject') throw new Error('decision approve|reject required');
  const stored = await lib.loadDossier(address, event);
  const ev = (stored.events || []).find((e) => e && e.id === body.id);
  if (!ev || !ev.meta || ev.meta.status !== 'pending') return { decided: false, status: ev && ev.meta ? ev.meta.status : 'not-found' };
  const status = approve ? 'approved' : 'rejected';
  await lib.updateEventMeta(address, body.id, { status, decidedAt: Date.now() }, event);
  let underwriting = null;
  if (approve && ev.meta.proposed) {
    const p = ev.meta.proposed;
    // Troy approving a repairs recalc does not mint ARV evidence:
    // headline only when the proposal carries server evidence for
    // the same ARV and MAO/LAO match the preserved tier formula.
    // Troy approving a repairs recalc does not mint ARV evidence,
    // and minted evidence is never mutated/re-issued at new
    // repairs: approval re-derives fresh server evidence for the
    // exact proposed LAO/repairs/address, or the numbers are
    // withheld as SCREEN (trio stripped from the stored event).
    const check = recalc(p.arv, p.repairs);
    let gate = null;
    if (check && check.mao === Math.round(Number(p.mao))
        && check.lao === Math.round(Number(p.lao))) {
      gate = await verifyServerOffer(address, Number(p.lao),
        { repairs: p.repairs, isLot: !!(p.serverEvidence && p.serverEvidence.isLot) });
    }
    const evidenceOk = !!(gate && gate.ok
      && serverEvidenceValid(gate.evidence,
        { arv: p.arv, mao: p.mao, lao: p.lao, repairs: p.repairs }, undefined, address));
    const meta = evidenceOk
      ? { arv: gate.evidence.arv, repairs: gate.evidence.repairs,
          mao: gate.evidence.mao, lao: gate.evidence.lao,
          serverEvidence: gate.evidence, stampable: true,
          headlineProvenance: 'exact3', anchorCount: gate.evidence.anchorCount }
      : { repairs: p.repairs, screenOnly: true,
          requalificationRequired: true, pricingWithheld: true };
    const saved = await lib.appendEvent(address, {
      type: 'underwriting', source: 'olive',
      title: evidenceOk ? 'OLIVE recalc approved by Troy (approved ARV)'
        : 'OLIVE recalc approved by Troy (numbers withheld — not approved)',
      body: evidenceOk
        ? 'ARV ' + money(meta.arv) + ' · repairs ' + money(meta.repairs) + ' · MAO ' + money(meta.mao) + ' · LAO ' + money(meta.lao) + ' (approved)'
        : 'Underwriting numbers withheld — not server-approved (SCREEN).',
      meta,
    }, event);
    underwriting = sanitizeEvent(saved.event, address);
  }
  await lib.alertTroy({ address, title: 'Voice note ' + status + ' by Troy', preview: ev.title }, event);
  return { decided: true, status, underwriting };
}

// ---- Phase 3: SOP Copilot + CEO Audit ----
function sopRole(event, requested) {
  let user = null;
  try { user = require('./cc-auth').userId(event); } catch (e) { user = null; }
  if (user === 'irish') return 'cold-caller'; // forced, no financials
  if (user === 'paula' && requested !== 'dispo' && requested !== 'cold-caller') return 'contracts';
  if (lib.SOP_ROLES.includes(requested)) return requested;
  return user === 'paula' ? 'contracts' : 'admin';
}
async function sopAsk(body, event) {
  const role = sopRole(event, body.role);
  const entries = await lib.sopLoad(event);
  const hits = lib.sopSearch(entries, body.question || '', role, body.market || '');
  const extractive = hits.length
    ? hits.map((h) => '• ' + h.title + ': ' + h.body).join('\n')
    : 'No SOP entry matches that yet. Ask Troy, then Save Winning Response so the team has it.';
  let answer = extractive, source = 'sop-kb';
  try {
    const router = deps.router || require('./cc-model-router');
    const result = await router.complete({
      job: 'thread-summarize', engine: 'gemini',
      messages: [
        { role: 'system', content: 'You are the SOP Copilot for Direct Property Buyers. Answer ONLY from the SOP entries given, in plain steps. Role: ' + role + '. Never reveal contract purchase price or financials to cold-caller role. If entries do not cover it, say so. Sold comps only.' },
        { role: 'user', content: 'Property context: ' + String(body.address || 'none') + '\nQuestion: ' + String(body.question || '').slice(0, 1000) + '\n\nSOP entries:\n' + extractive.slice(0, 8000) },
      ], maxTokens: 700, timeoutMs: 20000,
    });
    if (result && result.ok && result.content) { answer = String(result.content).slice(0, 6000); source = 'gemini+sop-kb'; }
  } catch (e) { /* extractive fallback */ }
  return { role, answer, source, hits: hits.map((h) => ({ id: h.id, title: h.title, markets: h.markets, stage: h.stage })) };
}
async function runCeoAudit(event, opts) {
  const now = Date.now(); const weekAgo = now - 7 * 24 * 3600 * 1000;
  const deals = [];
  try {
    const s = store('deal-rooms', event);
    const idx = await readJson(s, 'deal:index');
    for (const id of (idx && Array.isArray(idx.ids) ? idx.ids.slice(-60) : [])) {
      const d = await readJson(s, 'deal:' + id);
      if (!d) continue;
      const offers = await readJson(s, 'deal:' + id + ':offers');
      const arvApproved = Number(d.arv) > 0
        && require('./cc-offer-loi.js').evidenceComplete(d.pricingEvidence,
          { address: d.address, arv: Math.round(Number(d.arv)) });
      deals.push({ id, address: d.address || '', asking: d.askingPrice || null,
        arv: arvApproved ? d.pricingEvidence.arv : null, arvWithheld: Number(d.arv) > 0 && !arvApproved,
        repairs: d.estRepairs || null, createdAt: d.createdAt || d.updatedAt || 0,
        offers: Array.isArray(offers) ? offers : [] });
    }
  } catch (e) { /* honest empty */ }
  let buyers = {};
  try { buyers = await lib.buyerActivityFor([], '', event); } catch (e) { buyers = {}; }
  // buyerActivityFor with no address/phones returns {} — scan store
  if (!Object.keys(buyers).length) {
    try {
      const bs = store('cc-buyer-activity', event);
      if (typeof bs.list === 'function') {
        const l = await bs.list();
        for (const b of ((l && l.blobs) || []).filter((x) => x.key && x.key.startsWith('buyer:')).slice(0, 200)) {
          const rec = await readJson(bs, b.key);
          if (rec) buyers[b.key.replace(/^buyer:/, '')] = { buyerName: rec.buyerName || '', buyerPhone: rec.buyerPhone || '', activity: rec.activity || [], summary: lib.strikeSummary(rec.activity || []) };
        }
      }
    } catch (e) { /* honest */ }
  }
  const allActs = [];
  for (const k of Object.keys(buyers)) for (const a of (buyers[k].activity || [])) allActs.push(a);
  const weekActs = allActs.filter((a) => (a.at || 0) >= weekAgo);
  const bottlenecks = [];
  for (const d of deals) {
    const ageDays = d.createdAt ? Math.floor((now - d.createdAt) / 86400000) : null;
    const contacted = new Set(allActs.filter((a) => a.addressKey === lib.dossierKey(d.address)).map((a) => a.buyerPhone || a.buyerName)).size;
    if (ageDays != null && ageDays >= 10) bottlenecks.push(d.address + ': day ' + ageDays + ' of 15-day diligence window' + (ageDays >= 15 ? ' — PAST window' : ''));
    if (contacted < 20) bottlenecks.push(d.address + ': ' + contacted + ' direct buyers logged (target 20 contacted)');
    if (d.asking && d.arv) { const spreadNote = ''; }
  }
  if (!bottlenecks.length) bottlenecks.push('No deal-room bottlenecks found in stored data this week.');
  const byKind = {};
  for (const a of weekActs) byKind[a.kind] = (byKind[a.kind] || 0) + 1;
  const roi = [
    'Buyer activity this week: ' + weekActs.length + ' events (' + Object.entries(byKind).map(([k, v]) => k + ' ' + v).join(', ') + ').',
    'Deal rooms on file: ' + deals.length + '. Asking total ' + (money(deals.reduce((t, d) => t + (Number(d.asking) || 0), 0)) || '$0') + '.',
    'Market/source ROI needs lead-source + spend feeds not stored yet — honest gap, wire in next phase. No numbers invented.',
  ];
  const accuracy = [];
  for (const d of deals) {
    const bids = allActs.filter((a) => a.addressKey === lib.dossierKey(d.address) && a.kind === 'bid' && a.amount > 0);
    if (d.arv || d.arvWithheld || bids.length) accuracy.push(d.address + ': ' + (d.arv ? 'approved ARV ' + money(d.arv) : 'ARV withheld (not approved)') + ', repairs ' + (money(d.repairs) || 'none')
      + ', asking ' + (money(d.asking) || 'none') + ', buyer bids ' + (bids.length ? bids.map((b) => money(b.amount)).join('/') : 'none yet')
      + (bids.length && d.asking ? ' — strike vs asking ' + money(Math.max.apply(null, bids.map((b) => b.amount)) - d.asking) : ''));
  }
  if (!accuracy.length) accuracy.push('No ARV/bid pairs stored yet — accuracy check fills as OLIVE runs and bids log.');
  const top5 = [];
  for (const d of deals.slice(0, 5)) top5.push('Work ' + d.address + ' — asking ' + (money(d.asking) || 'unset') + ', follow up every logged buyer, log every bid.');
  while (top5.length < 5) top5.push(['Publish/verify seller markets before 11 AM window', 'Call top Proven Strike buyers on live deals', 'Run OLIVE sold comps on every warm lead missing ARV', 'Chase seller photos on warm leads over 48 hours', 'Review sealed threads — no re-texting sealed sellers'][top5.length]);
  const audit = { id: 'audit-' + now, at: now, sections: { bottlenecks, roi, accuracy, top5: top5.slice(0, 5) },
    email: { to: ['troy00152@gmail.com', 'Paula22571@yahoo.com'], status: 'draft-stored-not-sent', note: 'No safe tested email route wired for audit yet — stored + bell/phone alert. Send manually until mail route verified.' } };
  try {
    const s = store('cc-ceo-audit', event);
    const hist = (await readJson(s, 'history')) || { audits: [] };
    hist.audits = (hist.audits || []).concat([audit]).slice(-52);
    await s.set('history', JSON.stringify(hist), { contentType: 'application/json' });
    await s.set('latest', JSON.stringify(audit), { contentType: 'application/json' });
  } catch (e) { audit.storeError = String((e && e.message) || e).slice(0, 160); }
  if (!opts || opts.alert !== false) {
    audit.alert = await lib.alertTroy({ address: 'Weekly CEO Audit', title: '📊 Weekly CEO & Operations Briefing ready', preview: top5[0] || '', url: '/command-center.html' }, event);
  }
  return audit;
}

exports.handler = async (event) => {
  try {
    if (event.httpMethod === 'OPTIONS') return { statusCode: 204, headers: JSON_HEADERS, body: '' };
    let earlyBody = {};
    if (event.httpMethod === 'POST') { try { earlyBody = JSON.parse(event.body || '{}'); } catch (e) { earlyBody = {}; } }
    const irishSop = earlyBody.action === 'sop-ask';
    if (!isAdmin(event) && !(irishSop && (() => { try { return require('./cc-auth').isIrish(event); } catch (e) { return false; } })())) return unauth();
    if (event.httpMethod === 'GET') {
      const qs = event.queryStringParameters || {};
      const address = String(qs.address || '').trim();
      if (!address) return bad('address required');
      const t = await mergedTimeline(address, qs.phone || '', event);
      return ok({ ok: true, address: t.address, events: t.events, numbers: t.numbers || {}, comps: t.comps || [], buyers: t.buyers || {}, linkedPhones: t.linkedPhones || [] });
    }
    if (event.httpMethod !== 'POST') return json(405, { error: 'Method not allowed' });
    let body;
    try { body = JSON.parse(event.body || '{}'); } catch (e) { return bad('Bad JSON body'); }
    const address = String(body.address || '').trim();
    if (!address && !['bid-list','seed-dec14','sop-ask','sop-save','sop-list','audit-run','audit-latest','dedupe-bids'].includes(body.action)) return bad('address required');
    if (body.action === 'brief') {
      const brief = await buildBrief(address, body.phone || '', body.numbers || {}, event);
      return ok({ ok: true, brief });
    }
    if (body.action === 'note' || body.action === 'event') {
      let input;
      if (body.action === 'note') {
        input = { type: 'note', source: 'troy', title: 'Note', body: body.body };
      } else {
        const meta = Object.assign({}, body.meta || {});
        // r13: client verification claims are stripped on write —
        // only this server path can mint them, after re-deriving
        // stampable approved evidence for the exact numbers.
        delete meta.serverEvidence;
        delete meta.pricingEvidence;
        delete meta.pricingProvenance;
        meta.stampable = false;
        meta.headlineProvenance = null;
        if (body.type === 'underwriting' && Number(meta.arv) > 0 && Number(meta.lao) > 0) {
          const gate = await verifyServerOffer(address, Number(meta.lao),
            { repairs: meta.repairs, isLot: meta.isLot === true });
          if (gate && gate.ok
              && serverEvidenceValid(gate.evidence, meta, undefined, address)) {
            meta.arv = gate.evidence.arv;
            meta.mao = gate.evidence.mao;
            meta.lao = gate.evidence.lao;
            meta.serverEvidence = gate.evidence;
            meta.stampable = true;
            meta.headlineProvenance = 'exact3';
            meta.anchorCount = gate.evidence.anchorCount;
          } else {
            for (const k of ['arv','mao','lao','range','comps','basis','confidence']) delete meta[k];
            meta.screenOnly = true;
            meta.requalificationRequired = true;
            meta.pricingWithheld = true;
            meta.offerGateCode = (gate && gate.code) || 'comps_unavailable';
          }
        } else if (body.type === 'underwriting') {
          for (const k of ['arv','mao','lao','range','comps','basis','confidence']) delete meta[k];
          meta.screenOnly = true;
          meta.requalificationRequired = true;
          meta.pricingWithheld = true;
        }
        input = { type: body.type, source: body.source, title: body.title, body: body.body, meta, at: body.at, id: body.id };
      }
      const saved = await lib.appendEvent(address, input, event);
      let alert = null;
      const safeEvent = sanitizeEvent(saved.event, address);
      if (!saved.deduped) {
        alert = await lib.alertTroy({
          address, phone: body.phone || '', market: body.market || '',
          title: safeEvent.title, preview: safeEvent.body,
          url: body.phone ? '/conversations.html?thread=' + encodeURIComponent(phoneKey(body.phone)) : '/conversations.html',
        }, event);
      }
      return ok({ ok: true, event: safeEvent, deduped: saved.deduped, alert });
    }

    if (body.action === 'link-phone') {
      const r = await lib.linkPhone(address, body.phone || '', event);
      return ok({ ok: true, linked: r.linked, linkedPhones: r.linkedPhones || [] });
    }
    if (body.action === 'bid-log') {
      const saved = await lib.logBuyerActivity({
        id: body.id, at: body.at, kind: body.kind, buyerName: body.buyerName,
        buyerPhone: body.buyerPhone, address, amount: body.amount, asking: body.asking,
        note: body.note, rehabTolerance: body.rehabTolerance, source: body.source || 'manual',
      }, event);
      if (body.buyerPhone) await lib.linkPhone(address, body.buyerPhone, event);
      let alert = null;
      if (!saved.deduped) alert = await lib.alertTroy({ address, phone: body.buyerPhone || '', title: 'Buyer ' + saved.record.kind + ' — ' + (saved.record.buyerName || saved.record.buyerPhone), preview: [money(saved.record.amount), saved.record.note].filter(Boolean).join(' · ') }, event);
      return ok({ ok: true, record: saved.record, deduped: saved.deduped, alert });
    }
    if (body.action === 'bid-list') {
      const buyers = await lib.buyerActivityFor(Array.isArray(body.phones) ? body.phones.slice(0, 120) : [], body.address || '', event);
      return ok({ ok: true, buyers });
    }
    if (body.action === 'seed-dec14') {
      // Exact Dec 14 records, source-labeled, idempotent by id.
      const seeds = [
        { id: 'seed-20261214-jakob-bid', kind: 'bid', buyerName: 'Jakob Mahler', buyerPhone: '9048590568', address: '2224 W 44th St, Jacksonville, FL 32209', amount: 40000, asking: 49000, note: 'Firm $40K Dec 14; Troy held $45K', source: 'manual-seed-dec14' },
        { id: 'seed-20261214-0985-bid', kind: 'bid', buyerName: '', buyerPhone: '9045020985', address: '2224 W 44th St, Jacksonville, FL 32209', amount: 40000, asking: 49000, note: 'Offered $40,000 Dec 14 (per Troy)', source: 'manual-seed-dec14' },
        { id: 'seed-20261214-brad-pass', kind: 'pass', buyerName: 'Brad Cecil', buyerPhone: '9042405902', address: '2224 W 44th St, Jacksonville, FL 32209', amount: 10000, asking: 49000, note: '$10K offer/pass Dec 14, decline sent', source: 'manual-seed-dec14' },
        { id: 'seed-20261214-arlanda-walk', kind: 'walk', buyerName: 'Arlanda Sistrunk', buyerPhone: '9045711962', address: '2224 W 44th St, Jacksonville, FL 32209', amount: null, asking: 49000, note: 'Walk Tue Dec 15 3:00 PM ET; 3 flips / 2 holds', source: 'manual-seed-dec14' },
      ];
      const out = [];
      for (const sd of seeds) { const r = await lib.logBuyerActivity(sd, event); await lib.linkPhone(sd.address, sd.buyerPhone, event); out.push({ id: sd.id, deduped: r.deduped }); }
      return ok({ ok: true, seeded: out });
    }
    if (body.action === 'voice-memo') {
      const r = await voiceMemo(address, body, event);
      return ok({ ok: true, event: r.event, extracted: r.extracted, source: r.source, alert: r.alert });
    }
    if (body.action === 'voice-decide') {
      const r = await voiceDecide(address, body, event);
      return ok({ ok: true, decided: r.decided, status: r.status, underwriting: r.underwriting || null });
    }
    if (body.action === 'delete-bid') {
      const r = await lib.deleteBuyerActivity(body.buyerPhone || '', body.buyerName || '', String(body.id || ''), event);
      return ok({ ok: true, deleted: r.deleted });
    }
    if (body.action === 'dedupe-bids') {
      const r = await lib.dedupeBuyerActivity(address || body.address || '', event);
      return ok({ ok: true, removed: r.removed, kept: r.kept });
    }
    if (body.action === 'sop-ask') {
      const r = await sopAsk(body, event);
      return ok({ ok: true, role: r.role, answer: r.answer, source: r.source, hits: r.hits });
    }
    if (body.action === 'sop-list') {
      const role = sopRole(event, body.role);
      const entries = (await lib.sopLoad(event)).filter((e) => lib.sopVisible(e, role));
      return ok({ ok: true, role, entries: entries.map((e) => ({ id: e.id, title: e.title, markets: e.markets, stage: e.stage, roles: e.roles })) });
    }
    if (body.action === 'sop-save') {
      const saved = await lib.sopSave({ title: body.title, body: body.body, roles: body.roles, markets: body.markets, stage: body.stage }, event);
      await lib.alertTroy({ address: 'SOP Copilot', title: '📚 Winning response saved to SOPs', preview: saved.title, url: '/command-center.html' }, event);
      return ok({ ok: true, entry: saved });
    }
    if (body.action === 'audit-run') {
      const audit = await runCeoAudit(event, {});
      return ok({ ok: true, audit });
    }
    if (body.action === 'audit-latest') {
      let latest = null;
      try { latest = await readJson(store('cc-ceo-audit', event), 'latest'); } catch (e) { latest = null; }
      return ok({ ok: true, audit: sanitizeAudit(latest) });
    }
    if (body.action === 'delete-event') {
      const r = await lib.deleteEvent(address, String(body.id || ''), event);
      return ok({ ok: true, deleted: r.deleted });
    }
    return bad('Unknown action');
  } catch (e) {
    return json(503, { error: 'Dossier unavailable', detail: String((e && e.message) || e).slice(0, 200) });
  }
};

exports._test = {
  threadEvents, fallbackBrief, parseBrief, numbersLine, mergedTimeline, buildBrief,
  setStore(name, fn) { deps.stores[name] = fn || null; },
  setRouter(r) { deps.router = r || null; },
  setGeminiAudio(fn) { deps.geminiAudio = fn || null; },
  setVerifyOffer(fn) { deps.verifyOffer = fn || null; },
  recalc, parseVoiceJson, voiceMemo, voiceDecide, sopAsk, sopRole, runCeoAudit, serverEvidenceValid, sanitizeEvent, sanitizeAudit, redactTrioText,
  reset() { deps.stores = {}; deps.router = null; deps.geminiAudio = null; deps.verifyOffer = null; deps.geminiHandler = null; },
};
