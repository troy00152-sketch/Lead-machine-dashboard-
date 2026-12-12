// gemini-comps.js — Gemini second reader for Command Center comps.
// Troy order Dec 11, 2026 ~9:29 PM ET: "Build Gemini with the tighter
// handoff so it can actually [pull live data]... test it and watch it
// give you ARV and stuff very, very close." Troy gets better comps in
// standalone Gemini because it pulls live data; he locked up his
// August 2026 Indianapolis closing running comps in Gemini.
//
// How this works (proven Dec 11 night):
//   1. TRY google_search grounding first (live web sales, sources
//      returned) when GEMINI_API_KEY is present. The current API key is
//      FREE tier — grounding answered HTTP 429 RESOURCE_EXHAUSTED on
//      flash/flash-lite, and Troy's Gemini Pro APP subscription does
//      not unlock Pro/grounding on the API key (pro limit 0). So:
//   2. FALL BACK cleanly to fed-sales mode: the live sales the comps
//      engine already pulled (Realie/county) are handed to Gemini
//      flash with the tight prompt below. That handoff tested on
//      825 18th Pl SW gave ARV $65,000 (range $60-72K) vs Command
//      Center $61,807 — ~5% close.
// The mode that ran is ALWAYS labeled in the response. Never blank
// when sales exist, never an invented sale: every best-3 address
// Gemini names is checked against the fed list (fed mode) and dropped
// if it is not in it.
//
// Troy's tier MAO/LAO stays the system of record. This read is shown
// ALONGSIDE the stamped numbers; it never overwrites them. MAO/LAO
// here are computed server-side from Gemini's ARV with Troy's exact
// formula — MAO = (ARV - repairs) x tier, LAO = 70% of MAO, tier
// table identical to index.html compTier / conversations.html
// panelCompsTier — never trusted from the model's own arithmetic.
//
// Read-only: no sends, no stamps, no payments. Key only in Netlify
// env GEMINI_API_KEY, never browser code, never hardcoded.
'use strict';

const router = require('./cc-model-router');

const MAX_SALES = 40;
// Dec 11 9:45 PM ET live failure (825 18th Pl SW): panel showed only
// "unavailable right now". Root cause was budget starvation, not the
// key: Pro+grounding takes 11s+ even on a trivial prompt (measured
// locally 11.3s), so the old 13s shared grounding budget aborted it;
// then the fed fallback gave Pro a 12s attempt cap inside an 11s total
// budget, so Pro ate the whole fallback and flash/lite/OpenRouter
// NEVER got a turn. Fix: one 24s deadline inside Netlify's 26s,
// grounding capped per-model, fed fallback gets whatever time is left
// with fast models first (see cc-model-router gemini-comps chain).
const TOTAL_BUDGET_MS = 24000;
const GROUNDING_ATTEMPTS = [
  { model: 'gemini-pro-latest', capMs: 14000 },
  { model: 'gemini-3.5-flash', capMs: 6000 },
];
const MAX_TOKENS = 1400;
const GROUNDING_MAX_TOKENS = 4096; // thinking tokens count against this on Pro; 1400 truncated the JSON

// Troy tier table — identical to compTier (index.html).
function tierFor(arv) {
  if (arv < 120000) return 0.70;
  if (arv < 220000) return 0.80;
  if (arv < 300000) return 0.815;
  if (arv < 400000) return 0.829;
  return 0.849;
}
function tierLabel(arv) {
  if (arv < 120000) return '70% tier (under $120K)';
  if (arv < 220000) return '80% tier ($120–220K)';
  if (arv < 300000) return '81.5% tier ($220–300K)';
  if (arv < 400000) return '82.9% tier ($300–400K)';
  return '84.9% tier ($400K+)';
}
function offerMath(arv, repairs) {
  const tier = tierFor(arv);
  const mao = Math.round((arv - repairs) * tier);
  return { tier, tierLabel: tierLabel(arv), mao, lao: Math.round(mao * 0.70) };
}

function num(v) {
  const n = Number(v);
  return (v != null && v !== '' && isFinite(n)) ? n : null;
}
function cleanSale(r) {
  if (!r || !r.address) return null;
  const amount = num(r.amount != null ? r.amount : r.price);
  if (!amount || amount <= 0) return null;
  return {
    address: String(r.address).slice(0, 160),
    amount: Math.round(amount),
    date: r.date ? String(r.date).slice(0, 20) : null,
    beds: num(r.beds), baths: num(r.baths), sqft: num(r.sqft),
    distance: num(r.distance),
    exactMatch: r.exactMatch === true || r.starred === true,
    note: r.reason ? String(r.reason).slice(0, 160) : null,
  };
}

// The tight prompt — same rules that tested ~5% close on 825 18th Pl SW.
function buildPrompt(subject, sales, opts) {
  const s = subject || {};
  const repairs = opts.repairs;
  const lines = [];
  lines.push('You are the comps reader inside Troy\'s Command Center. Troy is a real estate wholesaler. Read the subject and the recorded sales below like an appraiser and give him numbers he can lock a deal on over the phone.');
  lines.push('');
  lines.push('SUBJECT: ' + s.address);
  const facts = [];
  if (s.beds != null || s.baths != null) facts.push((s.beds != null ? s.beds : '?') + ' bed / ' + (s.baths != null ? s.baths : '?') + ' bath');
  if (s.sqft) facts.push(Number(s.sqft).toLocaleString() + ' sqft');
  if (s.yearBuilt) facts.push('built ' + s.yearBuilt);
  if (s.propertyType) facts.push(String(s.propertyType));
  if (s.isLot) facts.push('VACANT LOT — land math, repairs $0');
  if (facts.length) lines.push('Subject facts: ' + facts.join(' · '));
  if (opts.askingPrice) lines.push('Seller asking / price being considered: $' + Number(opts.askingPrice).toLocaleString());
  if (opts.systemArv) lines.push('Command Center ARV (for comparison only — do not just copy it): $' + Number(opts.systemArv).toLocaleString());
  lines.push('Repairs figure for offer math: $' + Number(repairs).toLocaleString() + (s.isLot ? ' (lot)' : ' (Troy standard $30,000 houses unless changed)'));
  lines.push('');
  if (opts.grounding) {
    lines.push('Use Google Search to find RECENT RECORDED SALES near the subject (same neighborhood/ZIP, last 12 months preferred), including COUNTY RECORDS / assessor sales where available — the standalone Gemini pulls county records and that is the read to match. Only use sales you actually found in search results — cite them. Never invent a sale, price, or date.');
  } else {
    lines.push('RECORDED SALES handed to you (live sales already pulled by the comps engine — this is your ONLY sales data):');
    sales.forEach((r, i) => {
      const bits = ['$' + r.amount.toLocaleString()];
      if (r.date) bits.push('sold ' + r.date);
      if (r.beds != null || r.baths != null) bits.push((r.beds != null ? r.beds : '?') + 'bd/' + (r.baths != null ? r.baths : '?') + 'ba');
      if (r.sqft) bits.push(Number(r.sqft).toLocaleString() + ' sqft');
      if (r.distance != null) bits.push(Number(r.distance).toFixed(2) + ' mi');
      if (r.exactMatch) bits.push('EXACT bed/bath match');
      if (r.note) bits.push('note: ' + r.note);
      lines.push((i + 1) + '. ' + r.address + ' — ' + bits.join(' · '));
    });
    lines.push('');
    lines.push('Use ONLY the sales above. Never invent a sale, price, date, bed/bath, or sqft that is not in the list. If a fact is missing, say it is missing.');
  }
  lines.push('');
  lines.push('TROY\'S RULES — follow exactly:');
  lines.push('- Exact bed/bath matches FIRST. A 2-bed/1-bath house gets only 2-bed/1-bath comps; never stretch to bigger houses — bigger means higher price means wrong offers.');
  lines.push('- Stay close on square footage. Adjust for sqft differences and say the adjustment.');
  lines.push('- Exclude distressed / non-arm\'s-length / outlier sales (fire sales, nominal prices, wild highs) and NAME each exclusion with the reason.');
  lines.push('- ARV ALWAYS comes back with a number, appraiser style: exact first, widen radius/time and adjust when exact sales are thin, then a labeled close-match low-confidence ARV if still thin. Never blank, never "cannot determine" when sales exist.');
  lines.push('- Flag any asking/considered price that is unsafe at the repairs figure (all-in over ARV, or no room for the end buyer).');
  lines.push('- ARV means AFTER-REPAIR renovated retail value — what the house sells for fixed up. Prefer renovated/retail sales for the ARV. Distressed/as-is investor sales are NOT the ARV; name them separately as the distressed read.');
  lines.push('- If the sales split into renovated retail vs distressed/as-is, SHOW BOTH reads and explain the gap in plain words. If a Command Center ARV was given and yours differs, explain why (retail vs distressed basis) — never silently overwrite it.');
  lines.push('');
  lines.push('Reply with ONLY this JSON object, no markdown, no extra text:');
  lines.push('{"arv": <single number>, "arvLow": <number>, "arvHigh": <number>, "confidence": "high|medium|low", "best3": [{"address": "...", "amount": <number>, "why": "one short line"}], "excluded": [{"address": "...", "reason": "one short line"}], "basis": "renovated retail|distressed|mixed", "distressedRead": "<one line: distressed/as-is sales read if different from ARV, else empty>", "unsafe": "<one line if the asking/considered price is unsafe, else empty string>", "verify": ["short item", "..."], "read": "<2-3 plain sentences: how you got the ARV and what it means for the offer>"}');
  return lines.join('\n');
}

function parseRead(text) {
  if (!text) return null;
  const m = String(text).match(/\{[\s\S]*\}/);
  if (!m) return null;
  let j;
  try { j = JSON.parse(m[0]); } catch (e) { return null; }
  const arv = num(j.arv);
  if (!arv || arv <= 0) return null;
  const best3 = (Array.isArray(j.best3) ? j.best3 : []).slice(0, 3).map((b) => ({
    address: String((b && b.address) || '').slice(0, 160),
    amount: num(b && b.amount),
    why: String((b && b.why) || '').slice(0, 220),
  })).filter((b) => b.address);
  const excluded = (Array.isArray(j.excluded) ? j.excluded : []).slice(0, 8).map((b) => ({
    address: String((b && b.address) || '').slice(0, 160),
    reason: String((b && b.reason) || '').slice(0, 220),
  })).filter((b) => b.address);
  const conf = ['high', 'medium', 'low'].indexOf(String(j.confidence || '').toLowerCase()) >= 0
    ? String(j.confidence).toLowerCase() : 'low';
  return {
    arv: Math.round(arv),
    arvLow: num(j.arvLow) ? Math.round(num(j.arvLow)) : null,
    arvHigh: num(j.arvHigh) ? Math.round(num(j.arvHigh)) : null,
    confidence: conf,
    best3, excluded,
    basis: String(j.basis || '').slice(0, 60), distressedRead: String(j.distressedRead || '').slice(0, 300), unsafe: String(j.unsafe || '').slice(0, 300),
    verify: (Array.isArray(j.verify) ? j.verify : []).slice(0, 6).map((v) => String(v).slice(0, 200)),
    read: String(j.read || '').slice(0, 900),
  };
}

// Fed mode honesty gate: a best-3 address Gemini names must be in the
// fed list (street-number + first street word match). Anything else is
// an invented sale and is dropped, never shown.
function streetKey(addr) {
  const m = String(addr || '').toLowerCase().match(/^\s*(\d+)\s+([a-z]+)/);
  return m ? m[1] + ' ' + m[2] : String(addr || '').toLowerCase().trim();
}
function verifyBest3(read, sales) {
  const keys = {};
  sales.forEach((r) => { keys[streetKey(r.address)] = r; });
  const kept = [];
  const dropped = [];
  read.best3.forEach((b) => {
    const hit = keys[streetKey(b.address)];
    if (hit) kept.push({ address: hit.address, amount: hit.amount, why: b.why });
    else dropped.push(b.address);
  });
  read.best3 = kept;
  return dropped;
}

// Grounding attempt: direct Google call with google_search tool.
// Any failure (429 quota, no key, timeout, unparseable) returns null
// and the caller falls back to fed-sales — labeled, never silent.
async function tryGrounding(apiKey, prompt, deadline) {
  const attempts = [];
  for (const att of GROUNDING_ATTEMPTS) {
    const model = att.model;
    try {
      const ctrl = new AbortController();
      const left = Math.min(att.capMs, deadline - Date.now());
      if (left < 2500) { attempts.push({ model, error: 'skipped: budget' }); break; }
      const t0 = Date.now();
      const timer = setTimeout(() => ctrl.abort(), left);
      const res = await fetch(
        'https://generativelanguage.googleapis.com/v1beta/models/' + model + ':generateContent',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
          body: JSON.stringify({
            contents: [{ role: 'user', parts: [{ text: prompt }] }],
            tools: [{ google_search: {} }],
            generationConfig: { maxOutputTokens: GROUNDING_MAX_TOKENS, temperature: 0.2 },
          }),
          signal: ctrl.signal,
        }
      );
      clearTimeout(timer);
      if (!res.ok) {
        // Capture Google's own error message (never carries the key).
        // Dec 11 9:54 PM ET diag: instant HTTP 400 on every model =
        // API_KEY_INVALID class (bad/restricted Netlify key), proven
        // NOT payload shape — identical shapes succeed locally with
        // the connector key. Surface the reason so Troy sees it.
        let detail = '';
        try { const e = await res.json(); detail = String((e && e.error && (e.error.status + ': ' + e.error.message)) || '').slice(0, 220); } catch (x) { /* ignore */ }
        attempts.push({ model, httpStatus: res.status, error: detail || undefined, ms: Date.now() - t0 });
        continue;
      }
      const data = await res.json();
      const cand = data && data.candidates && data.candidates[0];
      const parts = (cand && cand.content && cand.content.parts) || [];
      const text = parts.map((p) => p.text || '').join('');
      const read = parseRead(text);
      if (!read) { attempts.push({ model, error: 'unparseable read', ms: Date.now() - t0 }); continue; }
      const chunks = (cand.groundingMetadata && cand.groundingMetadata.groundingChunks) || [];
      const sources = chunks.map((c) => c.web && c.web.uri).filter(Boolean).slice(0, 8);
      attempts.push({ model, status: 'ok', ms: Date.now() - t0 });
      return { read, model, sources, attempts };
    } catch (e) { attempts.push({ model, error: (e && e.name === 'AbortError') ? 'timeout' : String((e && e.message) || e) }); }
  }
  return { read: null, attempts };
}

function diagLine(groundingAttempts, fedAttempts) {
  const fmt = (a) => a.model + (a.httpStatus ? ' HTTP ' + a.httpStatus : '') + (a.error ? ' ' + a.error : '') + (a.ms != null ? ' ' + Math.round(a.ms / 100) / 10 + 's' : '');
  const parts = [];
  if (groundingAttempts && groundingAttempts.length) parts.push('live search: ' + groundingAttempts.map(fmt).join(', '));
  if (fedAttempts && fedAttempts.length) parts.push('fed sales: ' + fedAttempts.map(fmt).join(', '));
  return parts.join(' · ');
}

function json(statusCode, headers, obj) {
  return { statusCode, headers, body: JSON.stringify(obj) };
}

exports.handler = async (event) => {
  const corsHeaders = {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  };
  if (event.httpMethod === 'OPTIONS') return { statusCode: 204, headers: corsHeaders, body: '' };
  if (event.httpMethod !== 'POST') return json(405, corsHeaders, { status: 'error', error: 'Method Not Allowed' });

  let body;
  try { body = JSON.parse(event.body || '{}'); }
  catch (e) { return json(400, corsHeaders, { status: 'error', error: 'Bad JSON body' }); }

  const subject = (body.subject && typeof body.subject === 'object') ? body.subject : {};
  subject.address = String(subject.address || body.address || '').slice(0, 200);
  if (!subject.address) return json(400, corsHeaders, { status: 'error', error: 'Body needs subject.address' });
  subject.beds = num(subject.beds); subject.baths = num(subject.baths);
  subject.sqft = num(subject.sqft); subject.yearBuilt = num(subject.yearBuilt);
  subject.isLot = subject.isLot === true;
  const sales = (Array.isArray(body.sales) ? body.sales : []).map(cleanSale).filter(Boolean).slice(0, MAX_SALES);
  const repairs = subject.isLot ? 0 : (num(body.repairs) != null ? Math.max(0, num(body.repairs)) : 30000);
  const opts = {
    repairs,
    askingPrice: num(body.askingPrice),
    systemArv: num(body.systemArv),
  };

  // Trim + strip surrounding quotes: a pasted key with whitespace or
  // quotes is an instant Google 400 API_KEY_INVALID on every model.
  const apiKey = String(process.env.GEMINI_API_KEY || '').trim().replace(/^["']|["']$/g, '').trim();

  // 1) Grounding first (live web sales) when the key exists.
  const deadline = Date.now() + TOTAL_BUDGET_MS;
  let mode = null; let read = null; let model = null; let sources = []; let dropped = [];
  let groundingAttempts = [];
  if (apiKey) {
    const g = await tryGrounding(apiKey, buildPrompt(subject, sales, Object.assign({ grounding: true }, opts)), deadline);
    groundingAttempts = g.attempts || [];
    if (g.read) { mode = 'grounding'; read = g.read; model = g.model; sources = g.sources; }
  } else {
    groundingAttempts = [{ model: 'grounding', error: 'GEMINI_API_KEY missing in Netlify' }];
  }

  // 2) Fed-sales fallback: live sales already pulled, tight handoff.
  if (!read) {
    if (!sales.length) {
      return json(200, corsHeaders, {
        status: 'no_sales', mode: 'none',
        error: 'No recorded sales were handed to Gemini and live search grounding is unavailable on the current API key — no read invented.',
      });
    }
    const result = await router.complete({
      job: 'gemini-comps',
      messages: [
        { role: 'system', content: 'You are a precise real-estate comps reader. Reply with only the JSON object requested. Never invent a sale.' },
        { role: 'user', content: buildPrompt(subject, sales, Object.assign({ grounding: false }, opts)) },
      ],
      engine: 'gemini',
      maxTokens: MAX_TOKENS,
      timeoutMs: Math.max(4000, deadline - Date.now()), // whatever the grounding attempt left us
    });
    if (!result.ok) {
      const status = result.status === 'not_configured' ? 'not_configured'
        : (result.quotaHit ? 'quota' : 'error');
      return json(status === 'not_configured' ? 503 : 502, corsHeaders, {
        status, mode: 'fed-sales',
        error: status === 'not_configured'
          ? 'Gemini is not configured — GEMINI_API_KEY is missing in Netlify.'
          : 'Gemini comps read unavailable right now — Command Center numbers above still stand.',
        tried: result.tried, attempts: result.attempts,
        groundingAttempts, diag: diagLine(groundingAttempts, result.attempts),
      });
    }
    read = parseRead(result.content);
    model = result.model;
    if (!read) {
      return json(502, corsHeaders, {
        status: 'error', mode: 'fed-sales', model,
        error: 'Gemini answered but the read did not parse — no numbers invented. Command Center numbers above still stand.',
        groundingAttempts, diag: diagLine(groundingAttempts, result.attempts),
      });
    }
    mode = 'fed-sales';
    dropped = verifyBest3(read, sales);
    if (dropped.length) read.confidence = 'low';
  }

  const math = offerMath(read.arv, repairs);
  return json(200, corsHeaders, {
    status: 'ok',
    mode, // 'grounding' (live web sales) or 'fed-sales' (sales handed in)
    modeLabel: mode === 'grounding'
      ? 'Live web sales (Google Search grounding)'
      : 'Live sales handed in from the comps engine (live search did not answer in time)',
    model,
    sources,
    salesFed: sales.length,
    groundingAttempts, diag: diagLine(groundingAttempts, []),
    droppedInvented: dropped,
    subject: { address: subject.address, beds: subject.beds, baths: subject.baths, sqft: subject.sqft, isLot: subject.isLot },
    repairs,
    arv: read.arv, arvLow: read.arvLow, arvHigh: read.arvHigh,
    confidence: read.confidence,
    best3: read.best3, excluded: read.excluded,
    basis: read.basis, distressedRead: read.distressedRead, unsafe: read.unsafe, verify: read.verify, read: read.read,
    mao: math.mao, lao: math.lao, spread: math.mao - math.lao, tier: math.tier, tierLabel: math.tierLabel,
    note: 'Gemini second read — shown alongside Troy\'s stamped tier MAO/LAO, which stays the system of record. Nothing here overwrites stamped numbers.',
  });
};

exports._test = { buildPrompt, parseRead, verifyBest3, streetKey, offerMath, tierFor, cleanSale, diagLine, MAX_SALES, TOTAL_BUDGET_MS, GROUNDING_ATTEMPTS };
