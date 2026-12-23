// netlify/functions/cc-enroll-api.js
// lm_auth-gated enrollment API for the Phase 3 workflow engine — used by
// future list imports to feed the mirrored HL market workflows.
//
//   POST {action:'pricing', phone, pricing:{arv, mao, lao},
//         listingVerified?, actor?, evidence?}   MANUAL pricing save:
//                                                never verified/stampable
//                                                (r13-F; requalification
//                                                required, audit kept)
//                                                existing enrollment
//   POST {action:'enroll', contact:{...}}        enroll one contact
//   POST {action:'enroll', contacts:[{...},...]} enroll a batch
//   POST [{...}, {...}]                          a bare array also works
//   GET  ?action=counts                          enrollment counts by
//                                                market/stage
//
// Contacts page actions (contacts.html — the HighLevel Contacts
// mirror). The standalone contact book IS the enrollments store:
//   GET  ?action=list                            every enrollment
//                                                record, normalized
//                                                for the Contacts table
//   GET  ?action=list&limit=&offset=             one newest-first page
//                                                (+ totalKeys/nextOffset;
//                                                &facets=1 adds all-tags
//                                                counts from the server)
//   GET  ?action=list&q=&tag=&limit=&offset=     server-side search /
//                                                tag filter over EVERY
//                                                record (q matches tag
//                                                names too), paged the
//                                                same way (+ matchedTotal)
//   POST {action:'tag', phone, add:[], remove:[]}  tag writes on the
//                                                record (same store
//                                                the engine reads, so
//                                                workflow triggers
//                                                and guards see them)
//   POST {action:'note', phone, body}           append a note to the
//                                                record's notes[]
//   POST {action:'update', phone, fields:{}}    edit name / email /
//                                                address / legal
//                                                description fields
//   POST {action:'delete', phone}               remove the standalone
//                                                record + its index
//                                                entry (does NOT touch
//                                                HighLevel)
//
// A contact enrolls ONLY when it carries the market's trigger tag (the
// engine enforces this, exactly like HL's "Contact Tag Added" trigger);
// anything else comes back in `results` with ok:false and the reason —
// nothing is silently dropped.
//
// ALL actions require the dashboard lm_auth cookie (verified in-function,
// same HMAC as gate.ts / cc-conversations-api.js).
'use strict';

const crypto = require('crypto');

const engine = require('./cc-workflow-engine');
const ccAuth = require('./cc-auth');
const lib = require('./telnyx-lib');
const ccDnd = require('./cc-dnd');
const freshness = require('./cc-evidence-freshness');
const staleTrio = require('./cc-stale-trio');

let blobs = null;
try {
  blobs = require('@netlify/blobs');
} catch (e) {
  blobs = null;
}

// ---- enrollments store plumbing (same pattern as cc-dnd.js) ----
const ENROLL_STORE = 'cc-enrollments';
const ENROLL_INDEX_KEY = 'index';
// Conversation-thread store (cc-conversations) — the note action
// mirrors a note into the thread here (same store + index shape as
// cc-conversations-api.js saveThread / cc-call-api.js
// logCallToThread), so the note shows in the thread timeline.
// Read-only from this file's point of view except the note append.
const CONV_STORE = 'cc-conversations';
const THREAD_INDEX_KEY = 'index';
const MAX_THREAD_MESSAGES = 500;
// Dec 2, 2026 (chunk-07 silent drop): the full list is capped, and
// the cap is a SILENT visibility cutoff — once the total passed
// 2,000, the highest-numbered keys (non-317 area codes sort last)
// fell off the Contacts page and off any diff built on the list.
// 3,000 covers the current 2,626 with headroom. The decisive
// per-phone check is the ?phone= lookup in the list action below —
// it reads the record directly and never touches the cap.
//
// Dec 18, 2026 audit (tag list-import-2026-12-18: 29 visible, 7 added
// today, vs +135 enrolled): the 3,000 cap is long outgrown (merged
// Contacts rows were 6,636 on Dec 10) and allRecordKeys sliced in
// index-insertion order, so the NEWEST enrollments — today's imports
// — were exactly the ones invisible to the tag filter. Fix: cap
// 10,000 (the rebuild safety valve), keys sorted newest-enrolled
// first so any future truncation drops the OLDEST rows, counter-*
// bookkeeping keys excluded from the cap, list() cursors followed,
// and the response carries totalKeys/truncated so the page can say
// the list is partial instead of presenting a slice as the whole.
const LIST_CAP = 10000;
let storeFactory = null; // (name) -> store; tests only
let convStoreFactory = null; // () -> conversations store; tests only
function makeStore(event) {
  if (storeFactory) return storeFactory(ENROLL_STORE);
  if (!blobs) throw new Error('The @netlify/blobs module is not installed.');
  try {
    if (typeof blobs.connectLambda === 'function' && event) blobs.connectLambda(event);
  } catch (e) { /* best-effort */ }
  return blobs.getStore(ENROLL_STORE);
}
function makeConvStore(event) {
  if (convStoreFactory) return convStoreFactory();
  if (!blobs) throw new Error('The @netlify/blobs module is not installed.');
  try {
    if (typeof blobs.connectLambda === 'function' && event) blobs.connectLambda(event);
  } catch (e) { /* best-effort */ }
  return blobs.getStore(CONV_STORE);
}
async function readJson(s, key) {
  try {
    const v = await s.get(key, { type: 'json' });
    return v && typeof v === 'object' ? v : null;
  } catch (e) {
    return null;
  }
}
async function writeJson(s, key, obj) {
  await s.set(key, JSON.stringify(obj), { contentType: 'application/json' });
}
function cleanStr(v, max) {
  const s = String(v == null ? '' : v).trim();
  return s.length > max ? s.slice(0, max) : s;
}
function cleanTags(v) {
  if (!Array.isArray(v)) return [];
  const out = [];
  for (const t of v) {
    const s = cleanStr(t, 80);
    if (s && !out.includes(s)) out.push(s);
  }
  return out;
}

// The Contacts-table shape for one enrollment record. DND state is
// derived with cc-dnd's own rules (explicit channels win; a legacy
// seal derives all-three-ON) so the page never disagrees with the
// Conversations DND panel.
// r13-F: manual/import/stored pricing never reads back verified. Only
// evidence-backed provenance (non-manual/import/stored source + actor +
// evidence + checkedAt) may present verified/stampable; a stored flag or
// verified tag alone presents unverified + requalification-required.
const VERIFIED_PRICING_TAGS = ['listing-verified', 'priced-verified', 'listing verified'];
// r13-C: backed only while FRESH (one MLS publication cycle, 12h);
// expired evidence presents unverified + requalification-required.
function pricingEvidenceBacked(rec, nowMs) {
  const p = rec && rec.pricingProvenance;
  if (!p || typeof p !== 'object') return false;
  const source = String(p.source || '').trim().toLowerCase();
  if (!source || ['manual', 'import', 'stored', 'legacy', 'unknown', 'dashboard', 'panel', 'csv', 'list-import'].includes(source)) return false;
  const hasEvidence = (typeof p.evidence === 'string' && p.evidence.trim())
    || (p.evidence && typeof p.evidence === 'object' && Object.keys(p.evidence).length)
    || (typeof p.evidenceRef === 'string' && p.evidenceRef.trim());
  return !!(String(p.actor || '').trim() && hasEvidence && freshness.approvalFresh(p.checkedAt, nowMs));
}
function pricingVerifiedOf(rec, nowMs) {
  // r15 stale-trio: revoked evidence or a SCREEN/QUARANTINE/
  // INSUFFICIENT verdict is unapproved even while checkedAt is fresh.
  return !!(rec && rec.listingVerified === true && rec.pricingVerified === true
    && !staleTrio.approvalRevoked(rec) && !staleTrio.verdictBlocks(rec)
    && pricingEvidenceBacked(rec, nowMs));
}
function markManualPricingUnverified(rec, body, fields) {
  const src = (fields && (fields.pricingProvenance || fields.provenance)) || (body && (body.pricingProvenance || body.provenance)) || {};
  const prior = rec.pricingProvenance && typeof rec.pricingProvenance === 'object' ? rec.pricingProvenance : {};
  const actor = String(src.actor || (fields && fields.pricingActor) || (body && (body.actor || body.pricingActor)) || prior.actor || '').trim().slice(0, 200) || null;
  let evidence = src.evidence != null ? src.evidence : ((fields && fields.pricingEvidence) != null ? fields.pricingEvidence : (body && body.evidence));
  if (evidence == null) evidence = prior.evidence != null ? prior.evidence : null;
  if (typeof evidence === 'string') evidence = evidence.trim().slice(0, 1000) || null;
  else if (!evidence || typeof evidence !== 'object' || Array.isArray(evidence)) evidence = null;
  rec.pricingProvenance = {
    source: 'manual', actor, evidence,
    evidenceRef: String(src.evidenceRef || (body && body.evidenceRef) || prior.evidenceRef || '').trim().slice(0, 500) || null,
    checkedAt: null, recordedAt: Date.now(),
    ...(((body && body.listingVerified) || (fields && fields.listingVerified)) ? { assertedListingVerified: true } : {}),
  };
  rec.pricingVerified = false;
  rec.listingVerified = false;
  rec.pricingStampable = false;
  rec.stampable = false;
  rec.pricingRequalificationRequired = true;
  rec.requalificationRequired = true;
  if (Array.isArray(rec.tags)) rec.tags = rec.tags.filter((t) => !VERIFIED_PRICING_TAGS.includes(String(t).trim().toLowerCase()));
  // r15 stale-trio: manual/typed numbers are never stored — blank
  // the trio (audit provenance above survives) so it cannot
  // reappear from the record, HL sync, or any later read.
  staleTrio.blankStoredTrio(rec, 'manual-pricing-unverified');
}
function normalizeContact(rec) {
  if (!rec || typeof rec !== 'object') return null;
  /* City/state/zip legacy fill (Dec 20): records imported with the
     full address in address1 and blank city/state rendered blank
     server-side. Fill from the address text only; stored fields win. */
  const _addrParts = String(rec.address1 || rec.address || '').split(',').map((x) => x.trim()).filter(Boolean);
  const _stZip = _addrParts.slice(1).join(' ').match(/\b([A-Z]{2})\b\s*(\d{5})?/);
  const _city = String(rec.city || '') ||
    ((_addrParts.length >= 2 && !/^[A-Z]{2}(\s+\d{5})?$/.test(_addrParts[1])) ? _addrParts[1] : '');
  const _state = String(rec.state || '') || (_stZip ? _stZip[1] : '');
  const _zip = String(rec.postalCode || rec.zip || '') || ((_stZip && _stZip[2]) || '');
  return {
    key: String(rec.key || ''),
    phone: String(rec.phone || ''),
    name: String(rec.name || ''),
    firstName: String(rec.firstName || ''),
    // Contact / General Info fields (Dec 1, 2026 — fresh parity, HL
    // panel): the side panel edits them; the local record is their
    // home (HL sync stays contract+pricing-only, like the drawer).
    lastName: String(rec.lastName || ''),
    businessName: String(rec.businessName || ''),
    website: String(rec.website || ''),
    country: String(rec.country || ''),
    dob: String(rec.dob || rec.dateOfBirth || ''),
    contactSource: String(rec.contactSource || ''),
    contactType: String(rec.contactType || ''),
    email: String(rec.email || ''),
    address1: String(rec.address1 || rec.address || ''),
    city: _city,
    state: _state,
    postalCode: _zip,
    tags: (Array.isArray(rec.tags) ? rec.tags.map((t) => String(t)) : [])
      .filter((t) => pricingVerifiedOf(rec) || !VERIFIED_PRICING_TAGS.includes(t.trim().toLowerCase())),
    market: String(rec.market || ''),
    stage: String(rec.stage || rec.status || ''),
    path: String(rec.path || ''),
    enrolledAt: rec.enrolledAt || rec.createdAt || null,
    updatedAt: rec.updatedAt || null,
    /* r14 containment: unapproved trio never leaves the API (mirrors
       cc-client getContact strip); verified+fresh evidence only. */
    pricing: (pricingVerifiedOf(rec) && rec.pricing && typeof rec.pricing === 'object') ? rec.pricing : null,
    pricingVerified: pricingVerifiedOf(rec),
    listingVerified: pricingVerifiedOf(rec),
    pricingStampable: pricingVerifiedOf(rec),
    stampable: pricingVerifiedOf(rec),
    pricingRequalificationRequired: !pricingVerifiedOf(rec)
      && (!!(rec.pricing && typeof rec.pricing === 'object' && staleTrio.hasStoredTrio(rec))
        || rec.pricingRequalificationRequired === true || rec.pricingClearedAt != null),
    requalificationRequired: !pricingVerifiedOf(rec)
      && (!!(rec.pricing && typeof rec.pricing === 'object' && staleTrio.hasStoredTrio(rec))
        || rec.requalificationRequired === true || rec.pricingClearedAt != null),
    pricingProvenance: rec.pricingProvenance && typeof rec.pricingProvenance === 'object'
      ? (pricingVerifiedOf(rec) ? rec.pricingProvenance : staleTrio.scrubProvenance(rec.pricingProvenance)) : null,
    pricingEvidenceExpired: freshness.approvalFreshness(
      rec.pricingProvenance && rec.pricingProvenance.checkedAt).reason === 'expired',
    pricingEvidenceExpiresAt: freshness.expiresAtFor(
      rec.pricingProvenance && rec.pricingProvenance.checkedAt, freshness.GOVERNING_COMPONENT),
    notes: Array.isArray(rec.notes) ? rec.notes : [],
    // Legal description — the field the contract-send hard lock
    // depends on (Troy, Nov 17): no contract goes out without it
    // rendered in the document. Stored on the standalone record so
    // the Contacts drawer can show/edit it; HL custom fields carry
    // their own copy through the CRM-record box.
    legalDescription: String(rec.legalDescription || rec.legal_description || ''),
    // APN + contract fields (Mission C, Dec 1): the CC record never
    // carried them, so the drawer could not render them even though
    // the CRM defines them. `apn` aliases the staged record's
    // parcelNumber so both record shapes read the same way.
    apn: String(rec.apn || rec.parcelNumber || rec.parcel_number || ''),
    contractPrice: String(rec.contractPrice || ''),
    emd: String(rec.emd || rec.emdDeposit || ''),
    county: String(rec.county || ''),
    closingDate: String(rec.closingDate || ''),
    // Dec 2, 2026 — R3 (item 8): the contract DATE fields — the
    // Contacts drawer could not render them because the list
    // projection never carried them, even though HL defines both
    // as TEXT custom fields. Same shape as the other contract
    // fields; blanks stay blank.
    originalAgreementDate: String(rec.originalAgreementDate || rec.original_agreement_date || ''),
    contractDate: String(rec.contractDate || rec.contract_date || ''),
    dnd: ccDnd.stateFrom(rec, null),
    source: 'crm',
  };
}

async function loadRecord(s, key) {
  const rec = await readJson(s, key);
  return rec && typeof rec === 'object' ? rec : null;
}
/* FAIL CLOSED for mutations (Dec 20, 2026 ELITE sweep F): readJson
   swallows a storage error into null, which the tag/note/update/
   delete path read as "no record" — update then UPSERTED an inert
   stub over a live enrollment (stage/market/tags/seal wiped), and
   tag/note reported not-found. Missing key = null; error = throw. */
async function loadRecordStrict(s, key) {
  const rec = await s.get(key, { type: 'json' });
  return rec && typeof rec === 'object' ? rec : null;
}

// Append a note to the contact's conversation thread as
// {kind:'note', body, at, via:'note'} — the write side of the
// thread timeline (rendering lives in conversations.html, owned
// elsewhere). Mirrors cc-conversations-api.js saveThread (thread
// record + 'index' entry) and cc-call-api.js logCallToThread
// (create the thread when none exists yet). Fail-soft: returns
// false on any thread-store failure so the enrollment note itself
// (already saved) still succeeds.
// Word-safe preview (Dec 1, 2026 — Conversations parity, P7d): same rule
// as cc-conversations-api.js / telnyx-webhook.js — duplicated, not
// imported, like the ET helpers. Verified Dec 1: line 191 IS a
// thread-list preview (conversations index entry), not a diagnostic.
function previewText(text, max) {
  const s = String(text == null ? '' : text).trim().replace(/\s+/g, ' ');
  if (!s || s.length <= max) return s;
  const cut = s.slice(0, max);
  const lastSpace = cut.lastIndexOf(' ');
  const head = lastSpace > max / 2 ? cut.slice(0, lastSpace) : cut;
  return head + '…';
}
// Last MANUAL outbound timestamp (Dec 1, 2026 — Conversations
// parity, "Manual Messages" sort): the newest message with
// dir 'out' AND kind 'manual' — the kind the Conversations
// composer stamps on a human send (cc-conversations-api.js).
// A note (kind 'note') never counts; the scan over the loaded
// thread preserves a manual timestamp already on the thread
// instead of wiping it when a note lands. Same helper shape as
// cc-conversations-api.js — duplicated, not imported, like
// previewText. 0 when none.
function lastManualAtOf(messages) {
  let at = 0;
  for (const m of messages || []) {
    if (m && m.dir === 'out' && m.kind === 'manual' && typeof m.at === 'number' && m.at > at) at = m.at;
  }
  return at;
}
async function appendNoteToThread(event, rec, text) {
  try {
    const key = phoneKeyOf(rec.phone);
    const cs = makeConvStore(event);
    /* Strict read: a swallowed error here rebuilt the thread from
       scratch and overwrote the seller's whole message history with
       one note. Throw -> caught below -> threadNote:false, history
       intact. */
    let thread = await loadRecordStrict(cs, key);
    if (!thread || !Array.isArray(thread.messages)) {
      let phone = String(rec.phone || '');
      try { phone = lib.toE164(rec.phone); } catch (e) { /* keep raw phone */ }
      thread = {
        phone: (thread && thread.phone) || phone,
        key,
        name: (thread && thread.name) || String(rec.name || ''),
        market: (thread && thread.market) || String(rec.market || ''),
        unread: (thread && thread.unread) || 0,
        updatedAt: 0,
        messages: [],
      };
    }
    const entry = { kind: 'note', body: text, at: Date.now(), via: 'note' };
    thread.messages.push(entry);
    if (thread.messages.length > MAX_THREAD_MESSAGES) {
      thread.messages = thread.messages.slice(-MAX_THREAD_MESSAGES);
    }
    thread.updatedAt = Date.now();
    await writeJson(cs, key, thread);
    const idx = (await loadRecordStrict(cs, THREAD_INDEX_KEY)) || { updatedAt: 0, threads: {} };
    if (!idx.threads || typeof idx.threads !== 'object') idx.threads = {};
    /* Preserve the existing index entry's fields (address1/city/
       archived/dnd ride it for other surfaces) — a note must not
       strip them. */
    idx.threads[key] = Object.assign({}, idx.threads[key] || {}, {
      phone: thread.phone,
      name: thread.name || '',
      market: thread.market || '',
      preview: previewText(text, 120),
      lastAt: entry.at,
      lastDir: null,
      // Dec 1, 2026 — Conversations parity ("Manual Messages" sort):
      // ms epoch of the last MANUAL outbound (kind 'manual'), else 0.
      // Scanned from the loaded thread so a note never wipes a
      // manual timestamp already on the thread. (No lastStatus
      // line in this writer — the line sits after lastDir, same
      // shape as the other writers.)
      lastManualAt: lastManualAtOf(thread.messages),
      unread: thread.unread || 0,
    });
    idx.updatedAt = Date.now();
    await writeJson(cs, THREAD_INDEX_KEY, idx);
    return true;
  } catch (e) {
    return false;
  }
}

// Every record key: the engine index first, unioned with a store
// listing when the backend offers one (catches records written
// outside saveEnrollment, e.g. cc-dnd stubs).
async function allRecordKeys(s) {
  const idx = (await readJson(s, ENROLL_INDEX_KEY)) || { enrollments: {} };
  const entries = idx.enrollments || {};
  const keys = new Set(Object.keys(entries));
  const etags = {}; // credit diet: storage etags ride along
  if (typeof s.list === 'function') {
    try {
      // Follow list() cursors (same as the engine's rebuild scan) —
      // a single page can silently omit records past the first page.
      let cursor;
      do {
        const res = await s.list(cursor ? { cursor } : {});
        const blobsList = (res && (res.blobs || res.keys)) || [];
        for (const b of blobsList) {
          const k = typeof b === 'string' ? b : (b && b.key);
          if (k) {
            keys.add(String(k));
            if (b && typeof b === 'object' && b.etag) etags[String(k)] = String(b.etag);
          }
        }
        cursor = res && res.cursor ? res.cursor : null;
      } while (cursor);
    } catch (e) { /* index-only fallback */ }
  }
  // Bookkeeping keys are not contacts and must not eat cap slots.
  keys.delete(ENROLL_INDEX_KEY);
  for (const k of [...keys]) {
    if (k.startsWith('counter-') || k.startsWith('stats-cache-') || k.startsWith('prop:')) keys.delete(k);
  }
  // Newest-enrolled first (index enrolledAt; orphans with no index
  // entry sort last): if the cap ever binds again, today's imports
  // stay visible and the truncation is reported, never silent.
  const sorted = [...keys].sort((a, b) =>
    (Number((entries[b] || {}).enrolledAt || 0) - Number((entries[a] || {}).enrolledAt || 0)) ||
    (a < b ? -1 : 1));
  const capped = sorted.slice(0, LIST_CAP);
  capped.etags = etags;
  // Dec 18, 2026 (round 2 — Troy live: Contacts showed 10,010 partial
  // rows, tag filter only "All tags", tag search 0): the unpaged
  // 10,000-row list response outgrew the function response limit, so
  // the CRM list never landed and the page fell back to tag-less
  // thread rows. The list is paged now (limit/offset) and tag/search
  // run server-side over allKeys, so callers need every key (and its
  // etag, for the 304) — not just the capped slice. `keys` keeps its
  // old capped meaning for existing callers/tests.
  sorted.etags = etags;
  return {
    keys: capped,
    allKeys: sorted,
    etags,
    totalKeys: sorted.length,
    truncated: sorted.length > LIST_CAP,
  };
}
// Credit diet (Dec 10, 2026; kept Dec 18 parity merge): the Contacts
// list re-read every record and re-sent the whole book on every page
// load. The store listing's etags prove what changed: an unchanged
// book answers 304 with no body, a warm instance re-reads only
// changed records (etag of the version actually fetched, the
// cc-pipeline-api rule), and reads run 60 in flight. Any key with
// no etag disables the 304 and is always read fresh — the list is
// never served from a guess, and an edit is visible on next load.
// Dec 18: cap is 10,000 newest-first; the etag covers exactly the
// capped key set served, so truncation changes the etag too.
const recordEtagCache = new Map(); // key -> {etag, json}
function listEtagOf(keys, salt) {
  const etags = keys.etags || {};
  if (!keys.length || keys.some((k) => !etags[k])) return '';
  const h = crypto.createHash('sha256');
  // Salt = the query shape (page offset/limit, q/tag, facets): two
  // different views of the same book must never share an etag, or a
  // 304 could answer one view with another view's cached body.
  h.update(String(salt || '') + '|');
  for (const k of keys) h.update(k + ':' + etags[k] + ';');
  return '"contacts-' + h.digest('hex').slice(0, 24) + '"';
}
// Server-side Contacts search/tag match (Dec 18, 2026 round 2): the
// page used to filter only the rows it had loaded, so a tag whose
// rows fell outside the loaded slice searched to 0 — and the search
// haystack never included tag names at all. q matches name / phone
// digits / email / address / market / stage / TAG NAMES; tag is an
// exact case-insensitive tag match (same rule as the page filter).
function contactMatchesQuery(rec, q, tag) {
  const tags = Array.isArray(rec.tags) ? rec.tags.map((t) => String(t)) : [];
  if (tag && !tags.some((t) => t.trim().toLowerCase() === tag)) return false;
  if (!q) return true;
  const hay = [rec.name, rec.firstName, rec.lastName, rec.businessName, rec.phone,
    rec.email, rec.address1 || rec.address, rec.city, rec.state,
    rec.postalCode || rec.zip, rec.market, rec.stage || rec.status,
    tags.join(' ')].join(' ').toLowerCase();
  if (hay.includes(q)) return true;
  const qd = q.replace(/\D/g, '');
  return qd.length >= 4 && String(rec.phone || '').replace(/\D/g, '').includes(qd);
}
// All-tags facet counts over the whole book (Dec 18, 2026 round 2):
// the tag dropdown used to be built from loaded rows only, so a
// partial load showed "All tags" and nothing else. Counts are exact
// over every record scanned; tag spelling keeps its first-seen form.
function tagFacetsOf(records) {
  const byLower = new Map();
  for (const rec of records) {
    const seen = new Set();
    for (const t of (Array.isArray(rec.tags) ? rec.tags : [])) {
      const name = String(t).trim();
      const lower = name.toLowerCase();
      if (!name || seen.has(lower)) continue;
      seen.add(lower);
      const hit = byLower.get(lower);
      if (hit) hit.count += 1;
      else byLower.set(lower, { tag: name, count: 1 });
    }
  }
  return [...byLower.values()].sort((a, b) => a.tag.toLowerCase() < b.tag.toLowerCase() ? -1 : 1);
}
async function loadRecordCached(s, key, etags) {
  const etag = (etags || {})[key] || '';
  const hit = etag && recordEtagCache.get(key);
  if (hit && hit.etag === etag) {
    try { return JSON.parse(hit.json); } catch (e) { /* fresh read below */ }
  }
  let rec = null; let fetched = '';
  try {
    if (typeof s.getWithMetadata === 'function') {
      const r = await s.getWithMetadata(key, { type: 'json' });
      rec = r && r.data && typeof r.data === 'object' ? r.data : null;
      fetched = r && r.etag ? String(r.etag) : '';
    } else rec = await loadRecord(s, key);
  } catch (e) { rec = null; }
  if (rec && fetched) {
    if (recordEtagCache.size > 12000) recordEtagCache.clear();
    recordEtagCache.set(key, { etag: fetched, json: JSON.stringify(rec) });
  }
  return rec;
}

function phoneKeyOf(raw) {
  return lib.phoneKey(raw);
}

const COOKIE_NAME = 'lm_auth';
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
  if (!secret) return false;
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

const HL_API_BASE = 'https://services.leadconnectorhq.com';
// HL custom-field ids for the contract + pricing fields (verified live
// Dec 1, 2026 — same ids as esign.js FIELD_IDS / contract-fields.js).
// Date-field ids from the Nov 27 HL custom-field inventory
// (standalone-build/hl-inventory.md §5): Contract Date
// ITha2Bx80vDnyOfs6jY3 (contact.contract_date), Original agreement
// date 9lI34RubuUoH8foDGPO0 (contact.original_agreement_date) — both
// TEXT type, so the date picker's yyyy-mm-dd writes back verbatim.
// Uses HL_API_TOKEN (same env var esign.js reads, esign.js:1123).
const HL_CONTRACT_FIELD_IDS = {
  apn: 'eXnXIC0WLOh0ffBC9oGe', legal: 'gsa3WEzQhQvYyQ3zmEBm',
  contractPrice: 'OlLVVtGELgLyze9No9XM', emd: 'vUZZ7T7olTS8BmxPF2Vc',
  county: 'QJD2apbA7gWN64WtJqZP', closingDate: '0vy9CpoFwZqral2vuHs6',
  originalAgreementDate: '9lI34RubuUoH8foDGPO0', contractDate: 'ITha2Bx80vDnyOfs6jY3',
  arv: 'cOE6XmJNOdVKsDNpiGqR', mao: 'B8Mfg1TQfjjo4Dl214A2', lao: 'JUPzLFhe7VG0PCJqL0n8',
};
function hlContractWrites(rec) {
  const writes = [];
  const pairs = [
    ['apn', rec.apn], ['legal', rec.legalDescription],
    ['contractPrice', rec.contractPrice], ['emd', rec.emd],
    ['county', rec.county], ['closingDate', rec.closingDate],
    ['originalAgreementDate', rec.originalAgreementDate], ['contractDate', rec.contractDate],
  ];
  for (const [k, v] of pairs) {
    if (v !== undefined && String(v).trim() !== '') writes.push({ id: HL_CONTRACT_FIELD_IDS[k], fieldValue: String(v).trim() });
  }
  /* r15 stale-trio closure: trio syncs to HL ONLY when verified+
     fresh (pricingVerifiedOf). Otherwise the sync BLANK-CLEARS the
     HL trio fields (explicit '' writes) — omit-only left the old
     approved trio sitting in HL to reappear. Contract fields still
     sync either way. */
  const p = (rec && rec.pricing) || {};
  const approved = pricingVerifiedOf(rec);
  for (const k of ['arv', 'mao', 'lao']) {
    writes.push({ id: HL_CONTRACT_FIELD_IDS[k],
      fieldValue: approved && p[k] !== undefined ? String(p[k]).trim() : '' });
  }
  return writes;
}
async function syncContractFieldsToHl(hlContactId, rec) {
  const token = process.env.HL_API_TOKEN || '';
  if (!token) return 'skipped-no-config';
  const writes = hlContractWrites(rec);
  if (!writes.length) return 'ok-nothing-to-write';
  const res = await fetch(HL_API_BASE + '/contacts/' + encodeURIComponent(hlContactId), {
    method: 'PUT',
    headers: { Authorization: 'Bearer ' + token, Version: '2021-07-28', 'Content-Type': 'application/json' },
    body: JSON.stringify({ customFields: writes }),
  });
  if (!res.ok) return 'failed';
  return 'ok';
}
exports.handler = async (event) => {
  try {
    if (event.httpMethod === 'OPTIONS') return json(200, {});
    if (!isAdmin(event)) {
      // Irish's calling-only session is signed in but restricted —
      // 403, not 401 (cc-auth two-tier split).
      if (ccAuth.isIrish(event)) return json(403, { error: 'Calling access only — enrollments are not part of the calling login.' });
      return unauth();
    }

    const params = event.queryStringParameters || {};
    let body = null;
    if (event.body) {
      try { body = JSON.parse(event.body); } catch (e) { return bad('Bad JSON body.'); }
    }
    const action = params.action || (body && !Array.isArray(body) && body.action) || (event.httpMethod === 'GET' ? 'counts' : 'enroll');

    if (action === 'counts') {
      return ok(await engine.counts(event));
    }

    // ---- rebuild-index (Dec 2, 2026 — Indianapolis probe) ----
    // Deterministic repair for index loss: scans the record store and
    // restores index entries for records the index does not know.
    // Strictly additive — it never deletes an entry. dryRun:true
    // previews without writing. Safe to re-run; already-indexed
    // records are no-ops. Re-invoke while `remaining` > 0.
    if (action === 'rebuild-index') {
      const dryRun = !!(body && body.dryRun === true);
      const limit = Math.min(1000, Math.max(1, Number((body && body.limit) || 500) || 500));
      return ok(await engine.rebuildEnrollIndex(makeStore(event), { dryRun, limit }));
    }

    // ---- retry-failed (spam-filter recovery, Nov 28, 2026) ----
    // Re-queues enrollments whose first text was delivery-blocked
    // (all outbound failed, no inbound, no seal) so the tick sends
    // them again with the current template. dryRun defaults TRUE —
    // a dry run lists the phones that would re-queue; only an
    // explicit dryRun:false executes. The re-send itself still
    // needs Troy's word (it texts real sellers).
    if (action === 'retry-failed') {
      const market = (body && body.market) || params.market || '';
      if (!market) return bad('market is required.');
      const dryRun = !(body && body.dryRun === false);
      return ok(await engine.retryFailedSends(market, event, { dryRun }));
    }

    // ---- Contacts page actions (see header) ----
    if (action === 'list') {
      const s = makeStore(event);
      // Single-record lookup (Dec 2, 2026 — chunk-07 silent drop):
      // the full list is capped at LIST_CAP keys, so a phone whose
      // key sorts past the cap is invisible to the Contacts page and
      // to any diff built on it. ?phone=<digits> bypasses the cap and
      // reads the record directly — the decisive "is this phone
      // enrolled?" check. Same key shape as the enroll path
      // (phoneKeyOf), so a lookup can never disagree with enroll.
      const onlyPhone = String(params.phone || (body && body.phone) || '').trim();
      if (onlyPhone) {
        let key;
        try { key = phoneKeyOf(onlyPhone); } catch (e) { return bad('Invalid phone number.'); }
        const rec = await loadRecord(s, key);
        const found = rec ? [normalizeContact(rec)].filter((n) => n && n.key) : [];
        return ok({ contacts: found, count: found.length });
      }
      // Paged + server-filtered list (Dec 18, 2026 round 2 — Troy
      // live: 10,010 partial rows, tag filter only "All tags", tag
      // search 0). Root cause: the single unpaged response carried
      // up to LIST_CAP (10,000) normalized records and outgrew the
      // function response limit, so the CRM list never landed; the
      // page rendered tag-less thread rows (10,000 thread cap + 10
      // leads) and both the tag dropdown and search ran over that
      // partial set — and the search haystack excluded tag names.
      // Now: limit/offset pages (newest first), q/tag matched on the
      // server over EVERY record, &facets=1 returns all-tags counts.
      // No limit = the old whole-list behavior (capped, truncated
      // reported) for any caller that still asks that way.
      // Credit diet preserved: the etag covers exactly the key set
      // the answer depends on (the page, or the whole book for a
      // q/tag/facets answer) plus the query salt, an unchanged book
      // answers 304 before any record read, and record reads stay
      // etag-cached 60-wide.
      const { keys, allKeys, totalKeys } = await allRecordKeys(s);
      const q = cleanStr(params.q || (body && body.q) || '', 200).toLowerCase();
      const tag = cleanStr(params.tag || (body && body.tag) || '', 80).toLowerCase();
      const wantFacets = String(params.facets || '') === '1';
      const rawLimit = params.limit != null ? Number(params.limit) : null;
      const limit = rawLimit == null || !Number.isFinite(rawLimit)
        ? null : Math.min(2000, Math.max(1, Math.floor(rawLimit)));
      const offset = Math.max(0, Math.floor(Number(params.offset) || 0));
      const filtered = !!(q || tag);
      const scanAll = filtered || wantFacets;
      // Keys whose etags prove this exact answer is unchanged.
      const etagKeys = scanAll ? allKeys : (limit == null ? keys : allKeys.slice(offset, offset + limit));
      const salt = 'q=' + q + '&tag=' + tag + '&facets=' + (wantFacets ? 1 : 0) +
        '&limit=' + (limit == null ? 'all' : limit) + '&offset=' + offset + '&total=' + totalKeys;
      const listEtag = listEtagOf(etagKeys, salt);
      const listHeaders = { ...JSON_HEADERS, 'Cache-Control': 'private, max-age=0, must-revalidate', ...(listEtag ? { ETag: listEtag } : {}) };
      const inm = (event.headers || {})['if-none-match'] || (event.headers || {})['If-None-Match'] || '';
      if (listEtag && inm === listEtag && event.httpMethod === 'GET') {
        return { statusCode: 304, headers: listHeaders, body: '' };
      }
      async function loadKeys(ks) {
        const out = [];
        for (let i = 0; i < ks.length; i += 60) {
          const chunk = ks.slice(i, i + 60);
          const recs = await Promise.all(chunk.map((k) => loadRecordCached(s, k, allKeys.etags)));
          for (const rec of recs) if (rec && rec.key) out.push(rec);
        }
        return out;
      }
      let matchedTotal = null;
      let facets = null;
      let pageRecs;
      let nextOffset = null;
      let truncated = false;
      if (scanAll) {
        const all = await loadKeys(allKeys);
        if (wantFacets) facets = tagFacetsOf(all);
        const matched = filtered ? all.filter((rec) => contactMatchesQuery(rec, q, tag)) : all;
        matchedTotal = matched.length;
        const page = limit == null ? matched.slice(0, LIST_CAP) : matched.slice(offset, offset + limit);
        truncated = limit == null && matched.length > LIST_CAP;
        nextOffset = limit != null && offset + page.length < matched.length ? offset + page.length : null;
        pageRecs = page;
      } else if (limit == null) {
        pageRecs = await loadKeys(keys);
        truncated = totalKeys > LIST_CAP;
      } else {
        const pageKeys = allKeys.slice(offset, offset + limit);
        pageRecs = await loadKeys(pageKeys);
        nextOffset = offset + pageKeys.length < totalKeys ? offset + pageKeys.length : null;
      }
      const contacts = pageRecs.map(normalizeContact).filter((n) => n && n.key);
      contacts.sort((a, b) => (b.enrolledAt || b.updatedAt || 0) - (a.enrolledAt || a.updatedAt || 0));
      const payload = { contacts, count: contacts.length, totalKeys, truncated, nextOffset };
      if (matchedTotal != null) payload.matchedTotal = matchedTotal;
      if (facets) payload.facets = { tags: facets };
      return { statusCode: 200, headers: listEtag && event.httpMethod === 'GET' ? listHeaders : JSON_HEADERS, body: JSON.stringify(payload) };
    }

    if (action === 'tag' || action === 'note' || action === 'update' || action === 'delete') {
      const rawPhone = body && body.phone;
      if (!rawPhone) return bad('Missing phone.');
      let key;
      try {
        key = phoneKeyOf(rawPhone);
      } catch (e) {
        return bad('Invalid phone number.');
      }
      const s = makeStore(event);
      let rec = await loadRecordStrict(s, key);
      let created = false;
      if (!rec) {
        // UPSERT (Dec 3, 2026 — Command Center self-sufficiency): a
        // field save on a thread-only contact has no enrollment
        // record yet, so 'update' creates the Command Center record
        // instead of failing "Contact not found". The record is inert
        // by construction: no market, no stage, no path, no
        // enrolledAt, no trigger tag — and it is NOT added to the
        // enroll index, so no workflow tick, retry scan, counts query
        // or rebuild can ever pick it up, and saving fields enrolls
        // nothing and sends nothing. Tag/note/delete keep the 400
        // below — only the field save upserts.
        if (action !== 'update') return bad('Contact not found.');
        rec = {
          key,
          phone: lib.toE164(rawPhone),
          tags: [],
          createdAt: Date.now(),
          updatedAt: Date.now(),
          createdVia: 'panel-upsert',
        };
        created = true;
      }

      if (action === 'tag') {
        // r13-F: verified-pricing tags are evidence outcomes, not manual
        // labels — adding one must never make pricing verified/stampable.
        const add = cleanTags(body.add).filter((t) => !VERIFIED_PRICING_TAGS.includes(t.trim().toLowerCase()));
        const remove = cleanTags(body.remove).map((t) => t.toLowerCase());
        let tags = Array.isArray(rec.tags) ? rec.tags.map((t) => String(t)) : [];
        tags = tags.filter((t) => !remove.includes(t.trim().toLowerCase()));
        for (const t of add) {
          if (!tags.some((x) => x.trim().toLowerCase() === t.toLowerCase())) tags.push(t);
        }
        rec.tags = tags;
        staleTrio.blankIfUnapproved(rec); // r15: expired/revoked trio blanks on any write
        rec.updatedAt = Date.now();
        await writeJson(s, key, rec);
        return ok({ ok: true, key, tags });
      }

      if (action === 'note') {
        const text = cleanStr(body.body, 2000);
        if (!text) return bad('Note body is empty.');
        const notes = Array.isArray(rec.notes) ? rec.notes : [];
        notes.push({ body: text, at: Date.now() });
        rec.notes = notes;
        staleTrio.blankIfUnapproved(rec); // r15 stale-trio sweep
        rec.updatedAt = Date.now();
        await writeJson(s, key, rec);
        // Also mirror the note into the conversation thread timeline
        // (fail-soft — a thread-store failure never fails the note).
        const threadNote = await appendNoteToThread(event, rec, text);
        return ok({ ok: true, key, notes, threadNote });
      }

      if (action === 'update') {
        const f = (body && body.fields) || {};
        const editable = {
          name: 200, firstName: 100, lastName: 100, email: 200, address1: 300,
          city: 100, state: 40, postalCode: 20, legalDescription: 2000,
          apn: 64, contractPrice: 32, emd: 32, county: 100, closingDate: 40,
          originalAgreementDate: 40, contractDate: 40,
          businessName: 200, website: 300, country: 100, dob: 40,
          contactSource: 100, contactType: 40,
          // Dec 3, 2026 — Alabama (CC-native contracts): the assignee
          // fields the panel saves + the fill-in values the Alabama
          // prepare persists. The HL sync below reads only its own
          // field list, so these stay CC-only unless HL later maps
          // them — no HL field id is added here.
          assigneeName: 200, assigneeAddress: 300, assigneePhone: 32,
          assigneeEmail: 200, assigneeEmd: 32, assigneeTotalPrice: 32,
          assignmentFee: 32, assignmentDate: 40, abContractDate: 40,
          noticeDate: 40, assignmentEffectiveDate: 40, escrowAgent: 200,
          buyerAddress: 300, buyerEmail: 200, buyerPhone: 32,
          deliveryMethod: 40, sellerAddress: 300, sellerContact: 200,
        };
        for (const [field, max] of Object.entries(editable)) {
          if (f[field] !== undefined) rec[field] = cleanStr(f[field], max);
        }
        // Lot/house facts (Dec 10, 2026): the comps panel stamps what
        // the ENGINE returned for the subject, riding the pricing
        // save, so cc-pipeline-api can read lot vs house off the
        // record. Typed, never coerced from junk: a fact that is
        // absent or invalid is skipped (the stored fact stands, the
        // pricing save never fails on a fact), nothing is inferred
        // here, and the HL sync below reads only its own field list,
        // so these stay Command Center-only.
        if (typeof f.propertyType === 'string' && f.propertyType.trim()) {
          rec.propertyType = cleanStr(f.propertyType, 100);
        }
        if (typeof f.isLot === 'boolean') rec.isLot = f.isLot;
        for (const [field, max] of [['beds', 50], ['baths', 50], ['sqft', 500000], ['lotAcres', 100000]]) {
          const n = Number(f[field]);
          if (f[field] != null && f[field] !== '' && Number.isFinite(n) && n > 0 && n <= max) rec[field] = n;
        }
        // r15 stale-trio closure. Explicit clear (pricingClear) or a
        // SCREEN/QUARANTINE/INSUFFICIENT/revoked/expired verdict
        // blanks the stored trio even if it was approved before —
        // approval lost means the numbers are gone, not hidden.
        const clearVerdict = String(f.valuationVerdict || f.pricingVerdict || f.verdict
          || (body && (body.valuationVerdict || body.pricingVerdict)) || '').trim();
        if (clearVerdict) rec.valuationVerdict = clearVerdict.slice(0, 40);
        const explicitClear = f.pricingClear === true || (body && body.pricingClear === true)
          || staleTrio.verdictBlocks({ valuationVerdict: clearVerdict });
        if (explicitClear) {
          markManualPricingUnverified(rec, body, f);
          staleTrio.blankStoredTrio(rec, clearVerdict ? clearVerdict.toLowerCase() : 'explicit-clear');
        } else if (f.pricing && typeof f.pricing === 'object') {
          const incoming = {};
          let pricingTouched = false;
          for (const k of ['arv', 'mao', 'lao']) {
            if (f.pricing[k] !== undefined) { incoming[k] = cleanStr(f.pricing[k], 32); pricingTouched = true; }
          }
          const stored = rec.pricing && typeof rec.pricing === 'object' ? rec.pricing : {};
          const sameTrio = pricingTouched && ['arv', 'mao', 'lao'].every((k) =>
            String(incoming[k] || '') !== '' && Number(incoming[k]) === Number(stored[k]));
          if (sameTrio && pricingVerifiedOf(rec)) {
            // Drawer re-save of the SAME verified trio (legal edit):
            // approval stands, nothing rewritten.
          } else if (pricingTouched && !['arv', 'mao', 'lao'].some((k) => String(incoming[k] || '') !== '')) {
            // Blank trio fields: withheld/unapproved display, not a
            // manual clear of a still-verified trio. Sweep only if
            // the stored trio is already unapproved/expired/revoked.
            staleTrio.blankIfUnapproved(rec);
          } else if (pricingTouched) {
            // Manual/typed trio voids verification (r13-F) and is
            // never stored (r15): blank, audit provenance kept.
            markManualPricingUnverified(rec, body, f);
          }
        } else {
          // No pricing in this save: still sweep a stale trio so an
          // expired/revoked approval blanks on the next write.
          staleTrio.blankIfUnapproved(rec);
        }
        rec.updatedAt = Date.now();
        await writeJson(s, key, rec);
        // HL sync (Mission C, Dec 1): the drawer used to save legal
        // locally ONLY, so the HL contact the e-sign sheet reads never
        // saw it. Sync the contract + pricing fields to HL when the
        // caller supplies the HL contact id (the drawer carries it as
        // state.detailHlId from the CRM-record lookup). Fail-soft:
        // the local save stands; the response reports hlSync so the
        // drawer can say whether HL actually holds the values.
        let hlSync = 'skipped-no-contact';
        const hlContactId = String((body && body.hlContactId) || (f && f.hlContactId) || rec.hlContactId || rec.hlId || '');
        if (hlContactId) {
          try {
            hlSync = await syncContractFieldsToHl(hlContactId, rec);
          } catch (e) { hlSync = 'failed'; }
        }
        return ok({ ok: true, key, hlSync, contact: normalizeContact(rec), created });
      }

      // delete: standalone record only — HighLevel is never touched.
      await s.delete(key);
      const idx = (await readJson(s, ENROLL_INDEX_KEY)) || { enrollments: {} };
      if (idx.enrollments && idx.enrollments[key]) {
        delete idx.enrollments[key];
        idx.updatedAt = Date.now();
        await writeJson(s, ENROLL_INDEX_KEY, idx);
      }
      return ok({ ok: true, key, deleted: true });
    }

    if (action === 'pricing') {
      const phone = body && body.phone;
      if (!phone) return bad('Missing phone.');
      // r13-F: this is the manual/dashboard route — a client-asserted
      // listingVerified is recorded as an assertion in provenance only,
      // never forwarded as verification. Requalification happens only
      // through stampPricing's evidence-backed path, not this API.
      const r = await engine.stampPricing(
        phone,
        (body && body.pricing) || {},
        event,
        {
          propertyAddress: (body && (body.propertyAddress || body.address)) || '',
          provenance: {
            source: 'manual',
            actor: (body && (body.actor || body.pricingActor)) || null,
            evidence: (body && (body.evidence != null ? body.evidence : body.pricingEvidence)) || null,
            evidenceRef: (body && body.evidenceRef) || null,
            assertedListingVerified: !!(body && body.listingVerified),
          },
        }
      );
      if (!r.ok) return bad(r.reason);
      /* r14: manual pricing response carries no unapproved trio. */
      const enr = r.enrollment && typeof r.enrollment === 'object'
        ? Object.assign({}, r.enrollment,
            pricingVerifiedOf(r.enrollment) ? {} : { pricing: null, pricingEvidence: null })
        : r.enrollment;
      return ok(Object.assign({}, r, { enrollment: enr }));
    }

    if (action === 'enroll') {
      let contacts = null;
      if (Array.isArray(body)) contacts = body;
      else if (body && Array.isArray(body.contacts)) contacts = body.contacts;
      else if (body && body.contact) contacts = [body.contact];
      else if (body && body.phone) contacts = [body]; // single contact as the body itself
      if (!contacts || !contacts.length) return bad('No contacts to enroll.');

      const results = [];
      const enrolledRecs = [];
      let enrolled = 0;
      let skipped = 0;
      for (const c of contacts) {
        const r = await engine.enroll(c, event);
        if (r.ok) {
          enrolled += 1;
          enrolledRecs.push(r.enrollment);
          results.push({ phone: r.enrollment.phone, ok: true, market: r.enrollment.market, path: r.enrollment.path, merged: !!r.merged });
        } else {
          skipped += 1;
          results.push({ phone: (c && c.phone) || null, ok: false, reason: r.reason });
        }
      }
      // INDEX REPAIR (Nov 27, 2026; hardened Dec 2, 2026): per-contact
      // read-modify-write index updates lose entries when Blobs reads
      // lag writes — the 50-lead NC batch left only its last enrollee
      // in the index while all 50 records survived. Write the index
      // once from the in-memory set of enrolled keys, so the batch
      // outcome never depends on read freshness. Dec 2: the blind
      // version of this repair itself dropped a whole 15-row batch —
      // its base read lagged the previous batch's write — so the merge
      // now goes through mergeIndexEntriesVerified (stabilized read +
      // verify-after-write, up to 3 attempts). The response reports
      // indexVerified/indexMissing so a silent loss is visible; if
      // verification fails, the rebuild-index action is the repair
      // (re-pasting the same rows is a no-op — enroll upserts by phone).
      let indexVerified = true;
      let indexRepairAttempts = 0;
      let indexMissing = [];
      try {
        const s = makeStore(event);
        const entries = {};
        for (const e of enrolledRecs) {
          // enrolledAt rides the entry (Dec 18, 2026): it is the
          // Contacts list's newest-first sort key and the tick load
          // window's sort key — entries written without it sorted as
          // oldest and fell off the capped list first.
          if (e && e.key) entries[e.key] = { market: e.market, stage: e.stage, enrolledAt: e.enrolledAt || 0 };
        }
        if (Object.keys(entries).length) {
          const w = await engine.mergeIndexEntriesVerified(s, entries, {});
          indexVerified = w.verified;
          indexRepairAttempts = w.attempts;
          indexMissing = w.missing;
        }
      } catch (e) { /* enrollment stands; tick scan recovers */ indexVerified = false; }
      try{await require('./cc-reliability-integrate').autoEnqueue(contacts,{event});}catch(e){}
      return ok({ enrolled, skipped, results, indexVerified, indexRepairAttempts, indexMissing });
    }

    return bad('Unknown action.');
  } catch (e) {
    return json(503, { error: 'Enrollment storage is not ready yet', detail: String((e && e.message) || e) });
  }
};

// Test hooks (not part of the deployed surface).
exports._test = {
  hlContractWrites,
  HL_CONTRACT_FIELD_IDS,
  normalizeContact,
  pricingVerifiedOf,
  markManualPricingUnverified,
  blankStoredTrio: staleTrio.blankStoredTrio,
  blankIfUnapproved: staleTrio.blankIfUnapproved,
  allRecordKeys,
  contactMatchesQuery,
  tagFacetsOf,
  LIST_CAP,
  appendNoteToThread,
  lastManualAtOf,
  setStoreFactory(fn) {
    storeFactory = fn || null;
  },
  setConvStoreFactory(fn) {
    convStoreFactory = fn || null;
  },
};
