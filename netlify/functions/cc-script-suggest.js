// cc-script-suggest.js — Live script panel suggestion endpoint (Dec 5, 2026).
//
// POST { sellerLine, move, transcript, deal, tone, caller }
//   -> { line, model, fallback }
//
// The panel's deterministic script tree answers everything it matches.
// This function answers ONLY the off-script turns: seller lines no
// branch and no vetted objection line covers. One short spoken line,
// in Troy's voice, for Troy to read himself.
//
// MODEL — DeepSeek v4.1 Flash on OpenRouter ONLY for this job, pinned
// to the snapshot (research report §5: $0.02/$0.20 per 1M, ~0.2s p50,
// BenchLeader voice rank #1). Fallbacks are the report's two picks,
// tried in order when DeepSeek errors. No other model is ever used
// here — the panel never routes through the shared model router, so a
// router change can never swap the voice.
//
// The key lives ONLY in the Netlify env var OPENROUTER_API_KEY — never
// in browser code, never hardcoded. No key -> 503 'not_configured';
// an unfunded key (402, or a credit-worded 400/403) -> 402 'no_credit'.
// The panel treats both as dormant: the scripted line on screen stands.
//
// SELF-TEST COST GUARD: GET ?selftest=1 runs a fixed sample on the
// FREE router model (openrouter/free) so verifying the wiring never
// burns paid credits.
//
// TEXT ONLY: this function returns a line to READ. It never speaks,
// never dials, never sends anything anywhere.
'use strict';

const OPENROUTER_URL = 'https://openrouter.ai/api/v1/chat/completions';
const SELFTEST_MODEL = 'openrouter/free';
const TIMEOUT_MS = 10000;
const MAX_TOKENS = 80;

// Pinned primary + the research report's two fallbacks, in order.
const MODELS = [
  'deepseek/deepseek-v4.1-flash-1017',
  'openai/gpt-5.4-nano',
  'anthropic/claude-haiku-5.5',
];

const SYSTEM_PROMPT = [
  'You write ONE live-call line for Troy Thomas, a real estate wholesaler on a phone call with a home seller.',
  'The line is read aloud by Troy himself — you never speak to the seller.',
  'Reply with the line ONLY — no quotes, no label, no explanation. At most 25 words.',
  'Voice: plain, direct, warm. Short sentences. Sound like Troy: no corporate words, no fluff.',
  'Hard rules:',
  '- Never quote a price above the MAO ceiling given. If no MAO is given, never quote any price.',
  '- If verified numbers (LAO/MAO) are given and the seller asks for an offer, give the number — never stall with "I have to see the house first".',
  '- Never send the seller to Zillow, never argue about Zillow, never say "check Zillow".',
  '- Never invent an address, a price, an appointment time, or the seller\u2019s name. Use only the facts given.',
  '- If the seller is grieving (a death in the family), slow down: softer words, no rush, let them finish.',
  '- If the seller says stop / do not call / take me off, reply with one short respectful close and nothing else.',
  '- If the seller is listed with a realtor, do not make an offer — step back gracefully.',
].join('\n');

const MAX_SELLER_LINE = 500;
const MAX_TRANSCRIPT = 4000;
const MAX_DEAL_CHARS = 1000;

const SELFTEST = {
  sellerLine: "That's too low.",
  move: 'number',
  transcript: 'Troy: If the numbers work, we\u2019d open at $56,000 \u2014 that\u2019s where we\u2019d have to be to take it as-is and close fast. What were you thinking?\nSeller: That\u2019s too low.',
  deal: { address: '306 Tyson St, Greenville, NC', city: 'Greenville', arv: '85500', mao: '59850', lao: '41895' },
  tone: 'neutral',
  caller: 'Troy',
};

function buildMessages(body) {
  var deal = body.deal || {};
  var dealLines = [];
  if (deal.address) dealLines.push('Property: ' + String(deal.address).slice(0, 200));
  if (deal.city) dealLines.push('City: ' + String(deal.city).slice(0, 80));
  if (deal.arv) dealLines.push('ARV: $' + String(deal.arv).slice(0, 20));
  if (deal.mao) dealLines.push('MAO (ceiling — never above this): $' + String(deal.mao).slice(0, 20));
  if (deal.lao) dealLines.push('LAO (opening): $' + String(deal.lao).slice(0, 20));
  var user = [
    'Caller: ' + (body.caller === 'Irish' ? 'Irish' : 'Troy'),
    'Current move: ' + String(body.move || 'open'),
    'Seller tone: ' + String(body.tone || 'neutral'),
    dealLines.length ? 'Deal facts:\n' + dealLines.join('\n') : 'Deal facts: none verified — do not quote any price.',
    body.transcript ? 'What was said so far:\n' + String(body.transcript).slice(0, MAX_TRANSCRIPT) : '',
    'Seller just said: "' + String(body.sellerLine || '').slice(0, MAX_SELLER_LINE) + '"',
    'Reply with the next line only.',
  ].filter(Boolean).join('\n\n');
  return [
    { role: 'system', content: SYSTEM_PROMPT },
    { role: 'user', content: user },
  ];
}

// OpenRouter bills from prepaid credits: an unfunded key surfaces as
// HTTP 402, or occasionally a 400/403 whose message names credits.
function isBillingError(httpStatus, bodyText) {
  if (httpStatus === 402) return true;
  if (httpStatus !== 400 && httpStatus !== 403) return false;
  return /credit|insufficient|balance|payment/i.test(String(bodyText || ''));
}

function cleanLine(raw) {
  var line = String(raw || '').trim();
  // One line only: keep the first non-empty line, then strip one layer
  // of wrapping quotes if the model added them.
  var first = line.split(/\r?\n/).map(function (l) { return l.trim(); }).filter(Boolean)[0] || '';
  if (first.length >= 2 && ((first[0] === '"' && first[first.length - 1] === '"') || (first[0] === '\u201C' && first[first.length - 1] === '\u201D'))) {
    first = first.slice(1, -1).trim();
  }
  return first.slice(0, 300);
}

async function callModel(apiKey, model, messages) {
  var controller = new AbortController();
  var timer = setTimeout(function () { controller.abort(); }, TIMEOUT_MS);
  try {
    var res = await fetch(OPENROUTER_URL, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        Authorization: 'Bearer ' + apiKey,
        'Content-Type': 'application/json',
        'X-Title': 'Command Center — Live Script Panel',
      },
      body: JSON.stringify({
        model: model,
        temperature: 0.5,
        max_tokens: MAX_TOKENS,
        provider: { sort: 'latency' },
        messages: messages,
      }),
    });
    var raw = await res.text().catch(function () { return ''; });
    if (!res.ok) {
      return { ok: false, status: res.status, billing: isBillingError(res.status, raw), raw: raw };
    }
    var data = null;
    try { data = JSON.parse(raw); } catch (e) { /* handled below */ }
    var content = data && data.choices && data.choices[0] && data.choices[0].message
      ? String(data.choices[0].message.content || '').trim() : '';
    return { ok: true, content: content };
  } catch (err) {
    return { ok: false, thrown: true, message: String((err && err.message) || err) };
  } finally {
    clearTimeout(timer);
  }
}

function json(statusCode, headers, obj) {
  return { statusCode: statusCode, headers: headers, body: JSON.stringify(obj) };
}

exports.handler = async (event) => {
  var corsHeaders = {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  };
  if (event.httpMethod === 'OPTIONS') {
    return { statusCode: 204, headers: corsHeaders, body: '' };
  }
  var isSelftest = event.httpMethod === 'GET'
    && !!(event.queryStringParameters && event.queryStringParameters.selftest === '1');
  if (event.httpMethod !== 'POST' && !isSelftest) {
    return json(405, corsHeaders, { status: 'error', error: 'Method Not Allowed' });
  }

  var apiKey = process.env.OPENROUTER_API_KEY;
  if (!apiKey) {
    return json(503, corsHeaders, {
      status: 'not_configured',
      error: 'Script suggestions are not configured yet',
      setup: 'Add OPENROUTER_API_KEY to this Netlify site\u2019s environment variables (Functions scope), then redeploy.',
    });
  }

  // Self-test: fixed sample, free router model, direct call — proves
  // the key + wiring for $0 and never touches the paid chain.
  if (isSelftest) {
    var st = await callModel(apiKey, SELFTEST_MODEL, buildMessages(SELFTEST));
    if (!st.ok) {
      if (st.billing) {
        return json(402, corsHeaders, {
          status: 'no_credit',
          error: 'Script suggestions have no credit yet',
          detail: 'The OpenRouter balance is empty — add prepaid credits in OpenRouter (Credits) and suggestions wake up on their own. Free models still work.',
        });
      }
      return json(502, corsHeaders, { status: 'error', error: 'Script suggestion request failed — try again in a moment.' });
    }
    var stLine = cleanLine(st.content);
    if (!stLine) {
      return json(502, corsHeaders, { status: 'error', error: 'Script suggestion came back empty — try again.' });
    }
    return json(200, corsHeaders, { status: 'ok', model: SELFTEST_MODEL, line: stLine, selftest: true });
  }

  var body;
  try {
    body = JSON.parse(event.body || '{}');
  } catch (e) {
    return json(400, corsHeaders, { status: 'error', error: 'Bad JSON body' });
  }
  var sellerLine = String(body.sellerLine || '').slice(0, MAX_SELLER_LINE).trim();
  if (!sellerLine) {
    return json(400, corsHeaders, { status: 'error', error: 'Body needs sellerLine: what the seller just said' });
  }
  var messages = buildMessages({
    sellerLine: sellerLine,
    move: String(body.move || 'open').slice(0, 40),
    transcript: String(body.transcript || '').slice(0, MAX_TRANSCRIPT),
    deal: (body.deal && typeof body.deal === 'object' && !Array.isArray(body.deal)) ? body.deal : {},
    tone: String(body.tone || 'neutral').slice(0, 40),
    caller: body.caller === 'Irish' ? 'Irish' : 'Troy',
  });

  var lastErr = null;
  for (var i = 0; i < MODELS.length; i++) {
    var r = await callModel(apiKey, MODELS[i], messages);
    if (r.ok) {
      var line = cleanLine(r.content);
      if (line) {
        return json(200, corsHeaders, {
          status: 'ok', model: MODELS[i], fallback: i > 0, line: line,
        });
      }
      lastErr = 'empty reply from ' + MODELS[i];
      continue; // empty reply: try the next model
    }
    if (r.billing) {
      return json(402, corsHeaders, {
        status: 'no_credit',
        error: 'Script suggestions have no credit yet',
        detail: 'The OpenRouter balance is empty — add prepaid credits in OpenRouter (Credits) and suggestions wake up on their own. Free models still work.',
      });
    }
    lastErr = (r.thrown ? 'throw: ' : 'HTTP ' + (r.status || '?') + ' from ') + MODELS[i];
    // Transient upstream errors (429/5xx) and throws are worth the
    // next model; a hard 400 means the request itself is wrong.
    if (r.status === 400) break;
  }
  console.error('[cc-script-suggest] all models failed: ' + (lastErr || 'unknown'));
  return json(502, corsHeaders, { status: 'error', error: 'Script suggestion request failed — try again in a moment.' });
};

// Offline checks (no network): node -e "const s=require('./cc-script-suggest.js'); console.log(s._test.MODELS)"
exports._test = { MODELS, MAX_TOKENS, SYSTEM_PROMPT, buildMessages, cleanLine, isBillingError, SELFTEST };
