// cc-comps-ai-reader.js — AI reader layer for Command Center comps.
// Troy Dec 25, 2026: "hook an AI up to our existing comping system
// so we could get some 100% comp." LOCAL ONLY — not wired into any
// live surface, no deploy without Troy's explicit go for that build.
//
// DESIGN (own system, existing keys only, no new spend):
//   county evidence (cc-county-evidence, free)  ->  fed sales S1..Sn
//   AI reader (Gemini / Grok / OpenRouter free, via cc-model-router
//   existing Netlify env keys) SELECTS sale IDs only — it never
//   outputs an address, price, date, bed/bath or sqft. Any numeric
//   fact field in the model's selection invalidates that engine leg.
//   Code rehydrates every selected sale from the fed county record,
//   recomputes ARV/MAO/LAO itself (model arithmetic never trusted),
//   and the UNCHANGED gate in gemini-comps.js decides Approved:
//   valuationApprovedFor + exact3EvidenceComplete + compQualification.
//   Reader adds one stricter rule, never a looser one: Approved also
//   requires a proven listing status of 'not-found' (not-checked,
//   listed, or missing listing can never approve here).
//
// The AI cannot create evidence. If free county records hold fewer
// than 3 exact sales (exact bed/bath, sqft +-20%, <=12mo, <=1mi
// proven distance, not widened, verified sold), the read is Screen
// NOT APPROVED with the exact reason — same as today. What the AI
// adds: appraiser selection/exclusion reasoning over the exact fed
// pool, cross-engine fallback, and a hard never-invent contract.
//
// Paid legs: Grok via OpenRouter spends EXISTING OpenRouter credit.
// It runs only when the caller passes allowExistingCredit:true
// (Troy's go at wiring time). Default: Gemini + Grok-xAI + free
// OpenRouter legs only. No signup, no purchase, no auto-recharge.
'use strict';

// Lazy: gemini-comps requires this reader in its handler, so a
// top-level require here would see a half-loaded gemini-comps
// (_test undefined) and silently lose the gate. Resolve per use.
let gemini = null;
function geminiTest() {
  if (gemini) return gemini;
  try { gemini = require('./gemini-comps.js')._test || null; } catch (e) { gemini = null; }
  return gemini;
}
let router = null;
try { router = require('./cc-model-router.js'); } catch (e) { router = null; }

const READER_ENGINES = [
  // engine label -> existing router job chain (keys already in Netlify)
  { engine: 'gemini', job: 'gemini-comps', paidExisting: false },
  { engine: 'grok', job: 'agent-default', paidExisting: true },
  { engine: 'deepread', job: 'gemini-comps', paidExisting: false },
];

function num(v) {
  const n = Number(v);
  return (v != null && v !== '' && isFinite(n)) ? n : null;
}
function normAddr(a) {
  return String(a || '').toLowerCase()
    .replace(/\b(street|st|avenue|ave|road|rd|court|ct|place|pl|drive|dr|lane|ln|boulevard|blvd)\b/g, '')
    .replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
}
function sameHouse(a, b) {
  const x = normAddr(a), y = normAddr(b);
  if (!x || !y) return false;
  const hx = x.split(' ')[0], hy = y.split(' ')[0];
  return hx === hy && (x === y || x.startsWith(y) || y.startsWith(x));
}
function median(xs) {
  const s = xs.slice().sort((a, b) => a - b);
  if (!s.length) return null;
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

// Exact T1 test — mirrors the standing gate, never loosens it.
function exactT1(subject, r, nowMs) {
  const s = subject || {}; r = r || {};
  const reasons = [];
  if (s.beds == null || r.beds == null || Number(r.beds) !== Number(s.beds)) reasons.push('beds not exact/on record');
  if (s.baths == null || r.baths == null || Number(r.baths) !== Number(s.baths)) reasons.push('baths not exact/on record');
  if (!(s.sqft > 0) || !(r.sqft > 0) || Math.abs(r.sqft - s.sqft) > 0.20 * s.sqft) reasons.push('sqft outside +-20% or missing');
  const t = r.date ? Date.parse(r.date) : NaN;
  if (!isFinite(t)) reasons.push('sale date missing');
  else if (t > nowMs) reasons.push('sale date in future');
  else if (nowMs - t > 366 * 864e5) reasons.push('sale older than 12 months');
  if (r.distance == null || !(Number(r.distance) <= 1)) reasons.push('distance not proven <=1mi');
  if (r.widenedArea === true) reasons.push('widened-area sale');
  if (r.distressed === true) reasons.push('distressed sale');
  if (sameHouse(r.address, s.address)) reasons.push('subject itself');
  let qualified = false;
  const gemini = geminiTest();
  if (gemini && gemini.compQualification) {
    const q = gemini.compQualification(s, r);
    qualified = q.qualified === true;
    if (!qualified) reasons.push('qualification: ' + (q.reasons || []).join('; '));
  }
  return { exact: reasons.length === 0, qualified, reasons };
}

function buildReaderPrompt(subject, sales) {
  const s = subject || {};
  const lines = [];
  lines.push('You are the comps reader inside Troy\'s own Command Center. Select comparable sales ONLY from the recorded county sales below.');
  lines.push('HARD RULES: never invent a sale, address, price, date, bed/bath, sqft or distance. You output sale IDs only (S1, S2, ...). Do NOT output any address, amount, date, beds, baths or sqft anywhere in your answer — code rehydrates facts from county records and rejects any answer carrying invented facts.');
  lines.push('Exact bed/bath matches first, close sqft, recent, close distance. Distressed/widened sales are context, never anchors. Never select the subject itself.');
  lines.push('');
  lines.push('SUBJECT: ' + (s.address || ''));
  const facts = [];
  if (s.beds != null || s.baths != null) facts.push((s.beds != null ? s.beds : '?') + ' bed / ' + (s.baths != null ? s.baths : '?') + ' bath');
  if (s.sqft) facts.push(Number(s.sqft).toLocaleString() + ' sqft');
  if (s.isLot) facts.push('VACANT LOT');
  if (facts.length) lines.push('Subject facts: ' + facts.join(' · '));
  lines.push('');
  lines.push('RECORDED COUNTY SALES (your only data):');
  (sales || []).forEach((r, i) => {
    const bits = ['$' + Number(r.amount).toLocaleString()];
    if (r.date) bits.push('sold ' + r.date);
    bits.push((r.beds != null ? r.beds : '?') + 'bd/' + (r.baths != null ? r.baths : '?') + 'ba');
    bits.push(r.sqft ? Number(r.sqft).toLocaleString() + ' sqft' : 'sqft ?');
    bits.push(r.distance != null ? Number(r.distance).toFixed(2) + ' mi' : 'distance ?');
    if (r.widenedArea) bits.push('WIDENED-AREA');
    if (r.distressed) bits.push('DISTRESSED-CONTEXT');
    if (r.source) bits.push('src ' + r.source);
    lines.push('S' + (i + 1) + '. ' + r.address + ' — ' + bits.join(' · '));
  });
  lines.push('');
  lines.push('Reply with ONLY this JSON, no markdown:');
  lines.push('{"selectedIds":["S1","S2","S3"],"excluded":[{"id":"S4","reason":"one short line"}],"read":"1-2 plain sentences","verify":["max 3 short items"]}');
  lines.push('Select up to 6, best first. Fewer than 3 exact matches is an honest answer — say so in read, never stretch.');
  return lines.join('\n');
}

const FACT_FIELDS = ['address', 'amount', 'price', 'date', 'beds', 'baths', 'sqft', 'distance', 'arv', 'mao', 'lao'];
function parseReaderSelection(text, subject, sales) {
  if (!text) return { ok: false, error: 'empty model answer' };
  const m = String(text).match(/\{[\s\S]*\}/);
  let j;
  try { j = JSON.parse(m[0]); } catch (e) { return { ok: false, error: 'unparseable model answer' }; }
  // Never-invent contract: model may not carry fact fields at all.
  for (const k of FACT_FIELDS) {
    if (j[k] != null) return { ok: false, error: 'model output carried fact field "' + k + '" — rejected, facts come from county records only' };
  }
  const raw = Array.isArray(j.selectedIds) ? j.selectedIds : [];
  if (!raw.length) return { ok: false, error: 'model selected no sales' };
  const seen = new Set(); const picked = [];
  for (const item of raw.slice(0, 6)) {
    if (item && typeof item === 'object') {
      for (const k of FACT_FIELDS) {
        if (item[k] != null) return { ok: false, error: 'model selection carried fact field "' + k + '" — rejected' };
      }
    }
    const id = String((item && item.id) || item || '').trim().toUpperCase();
    const mm = id.match(/^S(\d+)$/);
    if (!mm) return { ok: false, error: 'model selected unknown id "' + id + '"' };
    const idx = Number(mm[1]) - 1;
    if (idx < 0 || idx >= (sales || []).length) return { ok: false, error: 'model invented sale id "' + id + '" — not in fed county sales' };
    if (seen.has(idx)) return { ok: false, error: 'model selected ' + id + ' twice' };
    seen.add(idx);
    const sale = sales[idx];
    if (sameHouse(sale.address, subject && subject.address)) {
      return { ok: false, error: 'model selected the subject itself (' + id + ')' };
    }
    picked.push({ id, index: idx, sale });
  }
  const excluded = (Array.isArray(j.excluded) ? j.excluded : []).slice(0, 8)
    .map(x => ({ id: String((x && x.id) || '').slice(0, 8), reason: String((x && x.reason) || '').slice(0, 220) }))
    .filter(x => /^S\d+$/.test(x.id));
  return {
    ok: true, picked, excluded,
    read: String(j.read || '').slice(0, 900),
    verify: (Array.isArray(j.verify) ? j.verify : []).slice(0, 3).map(v => String(v).slice(0, 200)),
  };
}

function buildReaderResult(subject, sales, selection, opts) {
  opts = opts || {};
  const nowMs = opts.nowMs || Date.now();
  const repairs = opts.repairs != null ? Number(opts.repairs)
    : (subject && subject.isLot ? 0 : 30000);
  const scored = selection.picked.map(p => Object.assign({}, p, exactT1(subject, p.sale, nowMs)));
  // Best 3: exact first, then qualified, then nearest / most recent.
  const ranked = scored.slice().sort((a, b) =>
    (b.exact - a.exact) || (b.qualified - a.qualified) ||
    (specDistance(subject, a.sale) - specDistance(subject, b.sale)));
  const best = ranked.slice(0, 3);
  const best3 = best.map(p => p.sale);
  const exactCount = scored.filter(p => p.exact).length;
  const exactBest = best.filter(p => p.exact).length;
  // ARV recomputed by code from fed county amounts only.
  let arv = null, arvLow = null, arvHigh = null;
  if (best3.length) {
    const adj = best3.map(r => (subject && subject.sqft > 0 && r.sqft > 0)
      ? (r.amount / r.sqft) * subject.sqft : r.amount);
    arv = Math.round(median(adj));
    arvLow = Math.round(Math.min.apply(null, adj));
    arvHigh = Math.round(Math.max.apply(null, adj));
  }
  const gemini = geminiTest();
  const math = (gemini && gemini.offerMath && arv)
    ? gemini.offerMath(arv, repairs)
    : { mao: null, lao: null, tier: null };
  const listing = opts.listing || { status: 'not-checked', listed: false };
  const listingProvenClear = String(listing.status || '').toLowerCase() === 'not-found' && listing.listed !== true;
  const exact3Complete = !!(gemini && gemini.exact3EvidenceComplete &&
    gemini.exact3EvidenceComplete(best3, subject && subject.address));
  const payload = {
    status: arv ? 'ok' : 'insufficient', cached: false,
    arv, mao: math.mao, lao: math.lao, repairs,
    stampable: exactBest >= 3,
    headlineProvenance: exactBest >= 3 ? 'exact3' : 'screen',
    exact3EvidenceComplete: exact3Complete,
    anchorCount: best3.length,
    isLot: !!(subject && subject.isLot),
    subject: { address: subject && subject.address, beds: subject && subject.beds,
      baths: subject && subject.baths, sqft: subject && subject.sqft },
    best3, listing,
  };
  // Gate unchanged: gemini-comps decides; reader only adds the
  // proven-not-found listing requirement on top.
  const gateApproved = !!(gemini && gemini.valuationApprovedFor &&
    gemini.valuationApprovedFor(payload));
  const valuationApproved = gateApproved && listingProvenClear;
  const confidence = exactBest >= 3 ? 'high'
    : (best.filter(p => p.qualified).length >= 3 ? 'medium' : 'low');
  const reviewReasons = [];
  if (exactBest < 3) reviewReasons.push('only ' + exactBest + ' exact T1 anchor(s) in fed county sales (need 3) — Screen NOT APPROVED');
  if (!exact3Complete) reviewReasons.push('exact3 sale-evidence audit incomplete');
  if (!listingProvenClear) reviewReasons.push('listing not proven not-found (status: ' + (listing.status || 'unknown') + ')');
  scored.filter(p => !p.exact).forEach(p =>
    reviewReasons.push(p.id + ' ' + p.sale.address + ': ' + p.reasons.join('; ')));
  return {
    status: payload.status, arv, arvLow, arvHigh,
    mao: math.mao, lao: math.lao, tier: math.tier, repairs,
    confidence, valuationApproved, gateApproved, listingProvenClear,
    exactCount, exactBest, best3,
    selected: scored.map(p => ({ id: p.id, address: p.sale.address, exact: p.exact, qualified: p.qualified, reasons: p.reasons })),
    excluded: selection.excluded || [], read: selection.read || '',
    verify: selection.verify || [], reviewReasons,
    label: valuationApproved ? 'APPROVED' : 'Screen — NOT APPROVED / low-confidence / do-not-quote',
  };
}

// Deterministic fallback selection (no AI answered): exact first.
// Same gate applies — fallback can never manufacture Approved.
function specDistance(subject, r) {
  // Lower = closer comp. Missing facts penalized, never assumed.
  const s = subject || {}; let d = 0;
  d += (s.beds != null && r.beds != null) ? Math.abs(r.beds - s.beds) * 2 : 2;
  d += (s.baths != null && r.baths != null) ? Math.abs(r.baths - s.baths) * 2 : 2;
  d += (s.sqft > 0 && r.sqft > 0) ? Math.abs(r.sqft - s.sqft) / s.sqft * 3 : 2;
  const st = String(s.propertyType || '').toLowerCase(), rt = String(r.propertyType || '').toLowerCase();
  if (st && rt && st !== rt) d += 3;
  if (r.widenedArea) d += 2;
  if (r.distressed) d += 5;
  d += r.distance != null ? Math.min(Number(r.distance), 5) : 2;
  const t = r.date ? Date.parse(r.date) : NaN;
  d += isFinite(t) ? Math.min((Date.now() - t) / (365 * 864e5), 3) : 2;
  return d;
}
function deterministicSelection(subject, sales, nowMs) {
  const scored = (sales || []).map((sale, i) => ({ id: 'S' + (i + 1), index: i, sale, ...exactT1(subject, sale, nowMs || Date.now()) }))
    .filter(p => !sameHouse(p.sale.address, subject && subject.address) && p.sale.amount > 0);
  scored.sort((a, b) => (b.exact - a.exact) || (b.qualified - a.qualified) ||
    (specDistance(subject, a.sale) - specDistance(subject, b.sale)));
  return { ok: scored.length > 0, picked: scored.slice(0, 6), excluded: [],
    read: 'Deterministic county-evidence selection (no AI leg answered).', verify: [] };
}

async function readCompsWithAI(opts) {
  opts = opts || {};
  const subject = opts.subject || {};
  const sales = (opts.sales || []).filter(r => r && r.address && Number(r.amount) > 0);
  const nowMs = opts.nowMs || Date.now();
  if (!sales.length) {
    return { status: 'insufficient', arv: null, valuationApproved: false,
      label: 'Screen — NOT APPROVED / low-confidence / do-not-quote',
      reviewReasons: ['0 fed county sales — no comp, no business; identity/evidence must be supplied'],
      attempts: [], ai: null };
  }
  const completeFn = opts.completeFn || (router && router.complete);
  const prompt = buildReaderPrompt(subject, sales);
  const attempts = [];
  const engines = (opts.engines || READER_ENGINES)
    .filter(e => !e.paidExisting || opts.allowExistingCredit === true);
  if (completeFn) {
    for (const leg of engines) {
      let res;
      try {
        res = await completeFn({ job: leg.job, engine: leg.engine, onlyEngine: true,
          messages: [{ role: 'user', content: prompt }],
          maxTokens: 900, timeoutMs: opts.timeoutMs || 20000, json: true });
      } catch (e) { res = { ok: false, error: String(e && e.message || e) }; }
      if (!res || !res.ok) {
        attempts.push({ engine: leg.engine, ok: false, status: (res && res.status) || 'error',
          error: String((res && res.error) || 'no answer').slice(0, 220) });
        continue;
      }
      // Identity lock: leg labeled Gemini/Grok/DeepRead must be
      // answered by that engine or fail honestly (Dec 24 lesson).
      if (res.engine && res.engine !== leg.engine) {
        attempts.push({ engine: leg.engine, ok: false, status: 'identity-mismatch',
          error: 'answered by ' + res.engine + '/' + (res.model || '?') });
        continue;
      }
      const sel = parseReaderSelection(res.content, subject, sales);
      if (!sel.ok) {
        attempts.push({ engine: leg.engine, ok: false, status: 'rejected', error: sel.error });
        continue;
      }
      attempts.push({ engine: leg.engine, ok: true, model: res.model || null, provider: res.provider || null });
      const out = buildReaderResult(subject, sales, sel, opts);
      out.ai = { engine: leg.engine, model: res.model || null, provider: res.provider || null };
      out.attempts = attempts;
      return out;
    }
  }
  const sel = deterministicSelection(subject, sales, nowMs);
  const out = buildReaderResult(subject, sales, sel, opts);
  out.ai = null;
  out.attempts = attempts;
  out.reviewReasons.push('no AI leg answered — deterministic county selection, same gate');
  return out;
}

module.exports = { READER_ENGINES, buildReaderPrompt, parseReaderSelection,
  buildReaderResult, deterministicSelection, readCompsWithAI, exactT1, sameHouse };
