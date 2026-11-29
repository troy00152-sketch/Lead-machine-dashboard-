// coach-suggest.js — Live Call Coach suggestion endpoint (Ginn #4, live coach).
// POST { system, user } -> { suggestions: [up to 3 short spoken replies] }.
// The client (live-call.js / coach.html) builds the prompt: deal facts +
// transcript + the matched vetted line, with the grounding rules in the
// system prompt (open at LAO, never above MAO, walk away gracefully,
// silence on opt-out). This function is a thin routed LLM call: 10s
// timeout — a suggestion that takes longer is useless mid-call. Cost per
// call is a few hundred tokens, fractions of a cent. No property data,
// no credits, no writes.
//
// Models come from cc-model-router.js ('coach-suggest') — this file
// hardcodes no model for the job. The chain is latency-first: Grok
// direct first (non-reasoning, answers in seconds), then Gemini flash /
// flash-lite, then the best small free model; paid top-of-the-line sits
// last as a backstop only. The old direct-OpenAI call (dashboard OpenAI
// key + base URL) is gone. The router carries the JSON requirement:
// response_format json_object on the OpenRouter/xAI legs, a JSON-only
// instruction on Google legs; the line-split fallback below still
// covers a model that ignores the shape.
// The seller bot is untouched — it still runs its own model in
// bot/src/llm.js by design.
const router = require('./cc-model-router');
const COACH_JOB = 'coach-suggest';
const TIMEOUT_MS = 10000;
const MAX_TOKENS = 300;

exports.handler = async (event) => {
  const corsHeaders = {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  };
  if (event.httpMethod === 'OPTIONS') {
    return { statusCode: 204, headers: corsHeaders, body: '' };
  }
  if (event.httpMethod !== 'POST') {
    return { statusCode: 405, headers: corsHeaders, body: JSON.stringify({ error: 'Method Not Allowed' }) };
  }

  // No API-key gate here any more: the router reports 'not_configured'
  // itself when none of OPENROUTER_API_KEY / XAI_API_KEY / GEMINI_API_KEY
  // is set, and complete() surfaces it as result.status (mapped below).
  // The old DASHBOARD_AI_API_KEY / LLM_API_KEY gate belonged to the
  // direct-OpenAI call and is gone with it.
  let body;
  try {
    body = JSON.parse(event.body || '{}');
  } catch (e) {
    return { statusCode: 400, headers: corsHeaders, body: JSON.stringify({ error: 'Bad JSON body' }) };
  }
  const system = String(body.system || '').slice(0, 4000);
  const user = String(body.user || '').slice(0, 4000);
  if (!system || !user) {
    return { statusCode: 400, headers: corsHeaders, body: JSON.stringify({ error: 'Body needs system + user strings' }) };
  }

  try {
    const result = await router.complete({
      job: COACH_JOB,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
      maxTokens: MAX_TOKENS,
      timeoutMs: TIMEOUT_MS,
      json: true,
    });
    if (!result.ok) {
      if (result.status === 'not_configured') {
        return {
          statusCode: 503,
          headers: corsHeaders,
          body: JSON.stringify({
            error: 'AI not wired yet',
            setup: 'Add OPENROUTER_API_KEY, XAI_API_KEY or GEMINI_API_KEY to this Netlify site\u2019s environment variables (Functions scope), then redeploy.',
          }),
        };
      }
      if (result.status === 'no_credit') {
        return {
          statusCode: 402,
          headers: corsHeaders,
          body: JSON.stringify({ error: 'AI has no credit yet', detail: 'No funded provider answered — add prepaid credits and the coach wakes up on its own. Free models still work.' }),
        };
      }
      throw new Error(result.error || 'AI request failed');
    }
    const content = String(result.content || '').trim();
    const model = result.model;
    let suggestions = [];
    try {
      const parsed = JSON.parse(content);
      if (parsed && Array.isArray(parsed.suggestions)) suggestions = parsed.suggestions;
    } catch (e) {
      // Model ignored the JSON shape — fall back to one suggestion per line.
      suggestions = content.split('\n').map((l) => l.replace(/^[-•\d.)\s]+/, '').trim()).filter(Boolean);
    }
    suggestions = suggestions.map((s) => String(s || '').trim()).filter(Boolean).slice(0, 3);
    return {
      statusCode: 200,
      headers: corsHeaders,
      body: JSON.stringify({ suggestions, model }),
    };
  } catch (err) {
    console.error('[coach-suggest]', err.message);
    return {
      statusCode: 502,
      headers: corsHeaders,
      body: JSON.stringify({ error: 'AI request failed', detail: String(err.message || err).slice(0, 200) }),
    };
  }
};

// Offline checks (no network): node -e "const c=require('./coach-suggest.js'); console.log(c._test.COACH_JOB)"
exports._test = { COACH_JOB, TIMEOUT_MS, MAX_TOKENS };
