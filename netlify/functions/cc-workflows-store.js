// netlify/functions/cc-workflows-store.js
// Runtime persistence + resolution for the standalone workflow
// builder (workflows.html / cc-workflows-api.js).
//
// The static seeds in cc-workflows-config.js remain the DEFAULTS —
// they are the exact HighLevel mirror and are never mutated. Builder
// edits live in Netlify Blobs:
//
//   store 'cc-workflows', key 'definitions'
//     -> { updatedAt, workflows: { <id>: <stored definition> } }
//
// Resolution (what the engine runs):
//   effective(id) = stored definition, when one exists, sanitized
//                   over its base; otherwise the static seed.
//   base          = the static seed for the five markets; for a
//                   builder-created workflow, a blank definition
//                   built from the same shared structure
//                   (cc-workflows-config's `market()` factory).
//
// LOCKED STEPS — sanitized by construction, not by trust:
// sanitizeWorkflow() starts from a deep clone of the BASE and
// overlays ONLY the builder-editable fields (name, tag, dripPerDay,
// window, settingsWindow, firstTexts, status). Everything else —
// the bad-number guard, the active-lead gate (tags + rule), the
// random split, pipeline/stage, telnyxMarket — comes from the base
// no matter what a save payload contains, and the same sanitize runs
// again on every read, so even a hand-corrupted stored document
// resolves with the guards intact.
//
// STATUS: a stored definition carries status 'draft' | 'published'.
// Static seeds carry no status and resolve 'published' (the engine's
// behavior before the builder existed — unchanged). The engine
// refuses to enroll into, and never sends for, a 'draft' workflow.
'use strict';

let blobs = null;
try {
  blobs = require('@netlify/blobs');
} catch (e) {
  blobs = null;
}

const cfg = require('./cc-workflows-config');

const STORE_NAME = 'cc-workflows';
const DOC_KEY = 'definitions';
const PATHS = ['A', 'B', 'C', 'D', 'E'];
const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const ID_RE = /^[a-z0-9][a-z0-9-]*$/;

// ---- spam-trigger scan (Nov 28, 2026) ----
// The carrier spam filter blocked the old B ("talk numbers") and D
// ("sell as-is / no fix-up needed") first texts on ~45% of Carolina
// sends while the Riley soft opener delivered clean. These patterns
// must never appear in a first text again — in a seed, in a
// builder-stored override, or in a rendered body. scanTemplate(body)
// returns the matched trigger labels (empty = clean). The engine
// checks every rendered body at the send site (tick) and refuses to
// send a tripped body, so even a builder edit that reintroduces a
// trigger can never go out; the standalone tests fail the suite if
// any seed or effective body ever trips the scan again.
//
// L14(1) ROOT CAUSE (Nov 28, 2026, PR #123 verification): the Nov 28
// audit rewrote B/D to the Riley opener in the static seeds
// (cc-workflows-config.js), but the LIVE site kept serving the old
// Florida B ("talk numbers") and D ("sell as-is / no fix-up").
// The live copy is NOT the seed: resolveWorkflows() lets a stored
// Blobs document (store 'cc-workflows', key 'definitions') override
// the seed, and sanitizeWorkflow() used to overlay stored firstTexts
// verbatim — no spam check. Any stored Florida definition saved
// before the rewrite (a builder save, or setStatus() materializing
// the then-effective def into the store) froze the banned bodies in
// Blobs, and every later seed fix was silently shadowed. Other
// markets had no stored override, so they served the clean seeds.
// FIX: cleanFirstTexts() now falls back to the base (seed) text for
// any path whose stored value trips scanTemplate(). A stored
// "Reply OUT to opt out." line is KEPT (Dec 4, 2026 — Troy, Dec 2:
// every first-text BODY must carry the opt-out line; the render-time
// append is only the backstop, never the excuse). The Nov 28 version
// stripped the line on every save/read, which made a builder edit
// that added it silently revert — the save toasted success while the
// stored copy kept the line-less text. renderFirstTextFrom /
// renderFirstText still guard against a double append (/opt out/i),
// so a stored line renders exactly once. The clean text is what gets
// served — list, get, enroll, and tick all resolve through here —
// even while the stale Blobs document still holds the old strings.
// The next builder save / status flip rewrites the stored doc clean.
const SPAM_TRIGGER_PATTERNS = [
  { re: /talk numbers/i, label: 'talk numbers' },
  { re: /sell as-is/i, label: 'sell as-is' },
  { re: /\bas-is\b/i, label: 'as-is' },
  { re: /no fix-?up/i, label: 'no fix-up' },
  { re: /moving on from/i, label: 'moving on from' },
  { re: /we buy houses for cash/i, label: 'we buy houses for cash' },
  // Dec 12, 2026 (Troy): "Buyers" is a spam-like word — never in a
  // first text to any seller. First name only ("Hi Vicky, Alex.").
  // This also heals stored overrides: a stored first text carrying
  // the company name trips the scan and falls back to the seed.
  { re: /\bbuyers\b/i, label: 'buyers (spam-like, Troy Dec 12)' },
  // Dec 28, 2026: full Oct 16 banned list (Dec 27 audit gap) so a
  // builder edit can never reintroduce a trigger word.
  { re: /\b(buy|purchase|offer|cash|investor|loan|credit|debt|free|urgent|guarantee|property|homeowner|listing|mortgage|interested|congratulations)\b/i, label: 'banned trigger word (Oct 16 list)' },
  { re: /limited time|out of the blue|you've been selected|click here|claim your prize/i, label: 'banned trigger phrase (Oct 16 list)' },
  // Dec 28, 2026 (40002 10/47): retired first-text fingerprints.
  // Stored Blobs overrides with the old copy trip these and fall
  // back to the new diversified seeds in cc-workflows-config.
  { re: /I came across \{\{address1\}\} and wanted to see if you'd be open to a quick chat/i, label: 'retired Dec 28 fingerprint (A/B/D identical body)' },
  { re: /take it off your hands|no hassle|came across my desk/i, label: 'retired Dec 28 fingerprint (C/E)' },
];
function scanTemplate(body) {
  const s = String(body == null ? '' : body);
  const hits = [];
  for (const p of SPAM_TRIGGER_PATTERNS) {
    if (p.re.test(s)) hits.push(p.label);
  }
  return hits;
}

// ---- store plumbing (same pattern as cc-dnd.js / the engine) ----
let storeFactory = null; // tests only: (name) -> store
function makeStore(event) {
  if (storeFactory) return storeFactory(STORE_NAME);
  if (!blobs) throw new Error('The @netlify/blobs module is not installed.');
  try {
    if (typeof blobs.connectLambda === 'function' && event) blobs.connectLambda(event);
  } catch (e) { /* best-effort */ }
  return blobs.getStore(STORE_NAME);
}
/* FAIL CLOSED (Dec 20, 2026 ELITE sweep F): a storage read error is
   NOT an empty document. The old swallow-to-null meant one failed
   read resolved every seed as 'published' — resurrecting workflows
   Troy had drafted (e.g. the Dec 21 birthday draft) in the engine —
   and the next save overwrote the whole definitions doc from that
   empty base, losing every stored draft/customization. A missing
   key still reads null (Blobs get returns null); an error throws,
   so list/enroll/tick fail closed and nothing sends. */
async function readJson(s, key) {
  const v = await s.get(key, { type: 'json' });
  return v && typeof v === 'object' ? v : null;
}
async function readJsonMeta(s, key) {
  if (typeof s.getWithMetadata === 'function') {
    const r = await s.getWithMetadata(key, { type: 'json' });
    if (!r) return { value: null, etag: '' };
    return { value: r.data && typeof r.data === 'object' ? r.data : null, etag: String(r.etag || '') };
  }
  return { value: await readJson(s, key), etag: '' };
}
async function writeJson(s, key, obj) {
  await s.set(key, JSON.stringify(obj), { contentType: 'application/json' });
}
/* Conditional write when the store gave us an etag: returns false on
   a lost race (modified:false) so the caller re-reads and retries
   instead of clobbering a concurrent save/publish/unpublish. Stores
   without etags (test fakes) keep the plain write. */
async function writeJsonCas(s, key, obj, etag) {
  if (!etag) { await writeJson(s, key, obj); return true; }
  const r = await s.set(key, JSON.stringify(obj), { contentType: 'application/json', onlyIfMatch: etag });
  return !(r && r.modified === false);
}

// ---- pure helpers ----
function clone(o) {
  return o == null ? o : JSON.parse(JSON.stringify(o));
}
function cleanStr(v, max, fallback) {
  const s = String(v == null ? '' : v).trim();
  if (!s) return fallback;
  return s.length > max ? s.slice(0, max) : s;
}
function validTime(s) {
  return typeof s === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(s);
}
function cleanWindow(w, base) {
  const b = base || cfg.WAIT_WINDOW;
  if (!w || typeof w !== 'object') return clone(b);
  const days = DAYS.filter((d) => Array.isArray(w.days) && w.days.includes(d));
  const start = validTime(w.start) ? w.start : b.start;
  const end = validTime(w.end) ? w.end : b.end;
  if (!days.length || start >= end) return clone(b);
  return { timezone: b.timezone || 'America/New_York', days, start, end };
}
// The opt-out line is appended at render time (renderFirstText /
// renderFirstTextFrom) when a stored template lacks it, and the
// renderers never double-append (/opt out/i guard). A stored
// template MAY carry the line (Troy, Dec 2) — it is stored verbatim
// and rendered exactly once. Do NOT strip it here: stripping is what
// made builder first-text edits silently revert (Dec 4, 2026).
function cleanFirstTexts(ft, base) {
  const out = {};
  for (const p of PATHS) {
    const v = ft && typeof ft === 'object' ? ft[p] : undefined;
    let candidate = typeof v === 'string' ? v.slice(0, 1600) : (base && typeof base[p] === 'string' ? base[p] : '');
    candidate = candidate.trim();
    // L14(1): a stored value that trips the spam scan never gets
    // served — fall back to the base (seed) text for that path.
    // This is what heals a stale pre-rewrite Blobs document: the
    // old Florida B/D stay in storage but resolve to the clean
    // Riley-opener seeds on every read, until a later save rewrites
    // the stored doc itself.
    if (candidate && scanTemplate(candidate).length) {
      candidate = base && typeof base[p] === 'string' ? base[p] : '';
    }
    out[p] = candidate;
  }
  return out;
}
// Follow-ups: days are LOCKED to the base cadence (30-180 on active
// markets, none elsewhere); only the copy is builder-editable, and a
// stored copy tripping the spam scan falls back to the seed copy.
function cleanFollowUps(fu, base) {
  const b = Array.isArray(base) ? base : [];
  return b.map((step) => {
    const hit = Array.isArray(fu) ? fu.find((f) => f && Number(f.day) === step.day) : null;
    let text = hit && typeof hit.text === 'string' && hit.text.trim() ? hit.text.trim().slice(0, 1600) : step.text;
    if (scanTemplate(text).length) text = step.text;
    return { day: step.day, text };
  });
}
function cleanDrip(v, base) {
  const n = Math.floor(Number(v));
  if (!Number.isFinite(n)) return base;
  return Math.min(5000, Math.max(1, n));
}
function cleanStatus(v, fallback) {
  // Normalize case/space: a stored 'Draft'/' draft ' must freeze,
  // never fall back to a seed's 'published' and resurrect sends.
  const n = typeof v === 'string' ? v.trim().toLowerCase() : v;
  return n === 'draft' || n === 'published' ? n : fallback;
}

// The blank base for a builder-created workflow: the shared market
// structure with empty first texts. telnyxMarket may be carried over
// (duplicates keep the source market's sender pool).
function blankBase(id, raw) {
  const r = raw || {};
  return cfg.market({
    id,
    name: cleanStr(r.name, 120, id),
    tag: cleanStr(r.tag, 80, ''),
    opportunitySource: cleanStr(r.tag, 80, id),
    telnyxMarket: cleanStr(r.telnyxMarket, 80, id),
    firstTexts: { A: '', B: '', C: '', D: '', E: '' },
    followUps: [],
  });
}

// sanitizeWorkflow(input, base, defaultStatus) -> definition.
// Starts from a clone of base; overlays ONLY editable fields. The
// locked/structural fields of the result always equal the base's.
function sanitizeWorkflow(input, base, defaultStatus) {
  const inp = input && typeof input === 'object' ? input : {};
  const def = clone(base);
  def.id = base.id;
  def.name = cleanStr(inp.name, 120, base.name);
  def.tag = cleanStr(inp.tag, 80, base.tag);
  def.dripPerDay = cleanDrip(inp.dripPerDay, base.dripPerDay);
  def.dripBatch = Object.assign({}, base.dripBatch, { size: def.dripPerDay });
  def.window = cleanWindow(inp.window, base.window);
  def.settingsWindow = cleanWindow(inp.settingsWindow, base.settingsWindow || base.window);
  def.firstTexts = cleanFirstTexts(inp.firstTexts, base.firstTexts);
  def.followUps = cleanFollowUps(inp.followUps, base.followUps);
  def.status = cleanStatus(inp.status, cleanStatus(base.status, defaultStatus || 'published'));
  return def;
}

// resolveWorkflows(doc) -> { map: {id: def}, list: [def, ...] }.
// Pure: doc is the stored definitions document (or null). Static
// order first (config order), then builder-created ids in stored
// order. Every def carries `status` and `source` ('static'|'stored').
function resolveWorkflows(doc) {
  const stored = (doc && typeof doc === 'object' && doc.workflows) || {};
  const map = {};
  const list = [];
  for (const seed of Object.values(cfg.WORKFLOWS)) {
    let def;
    if (stored[seed.id]) {
      def = sanitizeWorkflow(stored[seed.id], seed, 'published');
      def.source = 'stored';
    } else {
      def = clone(seed);
      def.status = cleanStatus(def.status, 'published');
      def.source = 'static';
    }
    map[def.id] = def;
    list.push(def);
  }
  for (const id of Object.keys(stored)) {
    if (map[id]) continue;
    const def = sanitizeWorkflow(stored[id], blankBase(id, stored[id]), 'draft');
    def.source = 'stored';
    map[id] = def;
    list.push(def);
  }
  return { map, list };
}

function workflowByTagFrom(map, tag) {
  const t = String(tag || '').trim().toLowerCase();
  if (!t) return null;
  const hits = Object.values(map).filter((w) => String(w.tag || '').trim().toLowerCase() === t);
  if (!hits.length) return null;
  /* A drafted seed must not shadow a published workflow carrying the
     same trigger tag (duplicate-then-publish): routing prefers the
     published one; with none published the first hit still answers,
     so the draft refusal reason names a real workflow. */
  return hits.find((w) => w.status !== 'draft') || hits[0];
}
/* Two PUBLISHED workflows may not share a trigger tag: enroll routing
   can only pick one, so the other would publish clean and silently
   never enroll (or steal the first's leads). Drafts may share a tag
   (duplicate starts as a draft copy); publishing is the gate. */
function assertNoPublishedTagClash(map, selfId, tag, status) {
  if (status !== 'published') return;
  const t = String(tag || '').trim().toLowerCase();
  if (!t) return;
  for (const w of Object.values(map)) {
    if (w.id !== selfId && w.status === 'published' && String(w.tag || '').trim().toLowerCase() === t) {
      throw new Error('Trigger tag "' + tag + '" is already published on workflow "' + (w.name || w.id) +
        '" — change this workflow\'s trigger tag (or unpublish the other) before publishing.');
    }
  }
}

// Same placeholder fill as cc-workflows-config.renderFirstText, but
// against an arbitrary (effective) definition.
function renderFirstTextFrom(workflow, path, contact) {
  if (!workflow) throw new Error('Unknown workflow');
  const tpl = (workflow.firstTexts || {})[String(path || '').toUpperCase()];
  if (tpl == null) throw new Error('Unknown path ' + path + ' for workflow ' + workflow.id);
  const c = contact || {};
  const vals = {
    first_name: c.first_name || c.firstName || '',
    address1: c.address1 || c.address || '',
    city: c.city || '',
  };
  const body = String(tpl).replace(/\{\{(first_name|address1|city)\}\}/g, (m, k) => String(vals[k] || ''));
  // A2P opt-out line on EVERY first text (Troy, Nov 25: "put reply out").
  // OUT is a recognized opt-out keyword in cc-bot-hook (seals the enrollment).
  return /opt out/i.test(body) ? body : body + ' Reply OUT to opt out.';
}

function renderFollowUpFrom(workflow, day, contact) {
  if (!workflow) throw new Error('Unknown workflow');
  const step = (workflow.followUps || []).find((f) => f.day === Number(day));
  if (!step) throw new Error('Unknown follow-up day ' + day + ' for workflow ' + workflow.id);
  return cfg.renderTemplate(step.text, contact);
}

// ---- persistence ----
function normalizeDoc(doc) {
  if (!doc || typeof doc !== 'object' || !doc.workflows || typeof doc.workflows !== 'object') {
    return { updatedAt: 0, workflows: {} };
  }
  return doc;
}
async function loadDefinitions(event) {
  const s = makeStore(event);
  return normalizeDoc(await readJson(s, DOC_KEY));
}
async function saveDefinitions(event, doc) {
  const s = makeStore(event);
  doc.updatedAt = Date.now();
  await writeJson(s, DOC_KEY, doc);
  return doc;
}
/* Every definitions mutation runs through here: re-read, apply,
   conditional-write on the etag actually read, retry on a lost race.
   Concurrent builder saves / publish flips used to read-modify-write
   the whole doc blind — the later writer silently reverted the
   earlier one's status (a birthday unpublish could come back). */
async function mutateDefinitions(event, fn) {
  const s = makeStore(event);
  for (let attempt = 0; attempt < 4; attempt++) {
    const meta = await readJsonMeta(s, DOC_KEY);
    const doc = normalizeDoc(meta.value);
    const result = fn(doc);
    doc.updatedAt = Date.now();
    if (await writeJsonCas(s, DOC_KEY, doc, meta.etag)) return { doc, result };
  }
  throw new Error('Workflow definitions changed under this save — reload and try again.');
}
async function loadEffective(event) {
  return resolveWorkflows(await loadDefinitions(event));
}

function slugify(name) {
  const s = String(name || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return s || 'workflow';
}
function uniqueId(baseId, taken) {
  if (!taken[baseId]) return baseId;
  let i = 2;
  while (taken[baseId + '-' + i]) i += 1;
  return baseId + '-' + i;
}

// Upsert a builder save. input must carry a valid id; the base is the
// static seed or a blank for a new id. Returns the effective def.
async function upsertWorkflow(event, input) {
  const inp = input && typeof input === 'object' ? input : {};
  const id = String(inp.id || '').trim();
  if (!ID_RE.test(id)) throw new Error('Invalid workflow id.');
  if (!cleanStr(inp.tag, 80, '')) throw new Error('A trigger tag is required.');
  const seed = cfg.getWorkflow(id);
  const { doc } = await mutateDefinitions(event, (doc) => {
    const base = seed || blankBase(id, doc.workflows[id] || inp);
    const def = sanitizeWorkflow(inp, base, seed ? 'published' : 'draft');
    assertNoPublishedTagClash(resolveWorkflows(doc).map, id, def.tag, def.status);
    const storedDef = clone(def);
    delete storedDef.source;
    doc.workflows[id] = storedDef;
  });
  return resolveWorkflows(doc).map[id];
}

// Create a brand-new workflow (Draft, shared structure, empty texts).
async function createWorkflow(event, input) {
  const inp = input && typeof input === 'object' ? input : {};
  const name = cleanStr(inp.name, 120, '');
  const tag = cleanStr(inp.tag, 80, '');
  if (!name) throw new Error('A workflow name is required.');
  if (!tag) throw new Error('A trigger tag is required.');
  let id = '';
  const { doc } = await mutateDefinitions(event, (doc) => {
    const taken = Object.assign({}, cfg.WORKFLOWS, doc.workflows);
    id = uniqueId(slugify(name), taken);
    const def = sanitizeWorkflow({ name, tag, status: 'draft' }, blankBase(id, { name, tag }), 'draft');
    const storedDef = clone(def);
    delete storedDef.source;
    doc.workflows[id] = storedDef;
  });
  return resolveWorkflows(doc).map[id];
}

// Duplicate an existing (effective) workflow under a fresh id.
// The copy starts as Draft and keeps the source's sender pool.
async function duplicateWorkflow(event, id, name) {
  let newId = '';
  const { doc } = await mutateDefinitions(event, (doc) => {
    const eff = resolveWorkflows(doc);
    const src = eff.map[id];
    if (!src) throw new Error('Unknown workflow: ' + id);
    const taken = Object.assign({}, cfg.WORKFLOWS, doc.workflows);
    const newName = cleanStr(name, 120, (src.name || id) + ' (copy)');
    newId = uniqueId(slugify(newName), taken);
    const base = blankBase(newId, { name: newName, tag: src.tag, telnyxMarket: src.telnyxMarket });
    const def = sanitizeWorkflow(Object.assign(clone(src), { name: newName, status: 'draft' }), base, 'draft');
    const storedDef = clone(def);
    delete storedDef.source;
    doc.workflows[newId] = storedDef;
  });
  return resolveWorkflows(doc).map[newId];
}

// Flip ONLY the status of a workflow, materializing a stored
// definition from the seed when none exists yet (so unpublishing a
// seed market actually stops it). Returns the effective def or null.
async function setStatus(event, id, status) {
  if (!ID_RE.test(String(id || ''))) throw new Error('Invalid workflow id.');
  let found = false;
  const { doc } = await mutateDefinitions(event, (doc) => {
    const eff = resolveWorkflows(doc);
    const cur = eff.map[id];
    found = !!cur;
    if (!cur) return;
    assertNoPublishedTagClash(eff.map, id, cur.tag, status);
    const storedDef = clone(cur);
    delete storedDef.source;
    storedDef.status = status;
    doc.workflows[id] = storedDef;
  });
  return found ? resolveWorkflows(doc).map[id] : null;
}

module.exports = {
  STORE_NAME,
  DOC_KEY,
  PATHS,
  SPAM_TRIGGER_PATTERNS,
  scanTemplate,
  sanitizeWorkflow,
  resolveWorkflows,
  workflowByTagFrom,
  renderFirstTextFrom,
  renderFollowUpFrom,
  cleanFollowUps,
  blankBase,
  slugify,
  loadDefinitions,
  saveDefinitions,
  loadEffective,
  upsertWorkflow,
  createWorkflow,
  duplicateWorkflow,
  setStatus,
  _test: {
    setStoreFactory(fn) {
      storeFactory = fn || null;
    },
  },
};
