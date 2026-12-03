// tool-loop-cap-regression.js — tool-loop output cap + corrected Dec 2 scope pins.
// Dec 2, 2026: Haiku 5.5 ran twice live on the tool loops ($0.00117 each)
// and BOTH hit the 900-token output cap, so the displayed answers fell
// through to Grok. The cap lives in dashboard-ai.js / bread-hl.js as
// MAX_TOKENS (900) and is passed verbatim as the router's max_tokens for
// jobs dashboard-assist / bread-hl — one ceiling per call, shared by every
// leg in the loop. The fix raises it to 1500 in both files (the codebase's
// own reasoning threshold; openrouter-assist already uses 1500; still below
// the 2048 floor the Google legs get). Ceiling, not spend: a model that
// finishes in 300 tokens still costs 300 tokens.
// The same file pins the corrected Dec 2 scope: Ember is already wired
// (exactly twice, after the Grok legs in the two tool loops — no new leg);
// the six probe-only models were NOT probed (no key retrievable) and are
// NOT wired; loi-draft stays Gemini-led with zero paid legs.
// NO live calls: global fetch is stubbed and the only key used is an
// obviously fake TEST value.
// Run: node tool-loop-cap-regression.js (exit non-zero on any failure).
// Path overrides (falsification / staged-copy checks):
//   ROUTER_PATH, DASHBOARD_AI_PATH, BREAD_HL_PATH
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROUTER_PATH = process.env.ROUTER_PATH
  || path.join(__dirname, 'netlify', 'functions', 'cc-model-router.js');
const DASHBOARD_AI_PATH = process.env.DASHBOARD_AI_PATH
  || path.join(__dirname, 'netlify', 'functions', 'dashboard-ai.js');
const BREAD_HL_PATH = process.env.BREAD_HL_PATH
  || path.join(__dirname, 'netlify', 'functions', 'bread-hl.js');

const EXPECTED_CAP = 1500;

// Probe-only models (Dec 2): probed never, wired never — the probe
// battery is still owed (browser path, key unobtainable from here).
// None of these may appear in any ROUTES chain until a probe proves
// one reads as carefully as Muse/Haiku on a real seller thread.
const PROBE_ONLY = [
  'muse-glimmer', // meta/muse-glimmer-30b
  'gpt-6-luna', // openai/gpt-6-luna
  'deepseek-v4.1-flash', // deepseek/deepseek-v4.1-flash-1017
  'qwen3.7-flash', // qwen/qwen3.7-flash
  'solar-mini', // upstage/solar-mini-4-5
  'glm-5.3-flash', // z-ai/glm-5.3-flash
  'flint-v1.1', // recursive/flint-v1.1:free — unbenchmarked
  'nemotron-3.5-lightning', // nvidia/nemotron-3.5-lightning:free — JSON-unsafe at small caps
];

let pass = 0;
let fail = 0;
function check(name, cond, detail) {
  if (cond) { pass++; console.log('  ok - ' + name); }
  else { fail++; console.log('FAIL - ' + name + (detail ? ' :: ' + detail : '')); }
}

function readCap(filePath, label) {
  const src = fs.readFileSync(filePath, 'utf8');
  const m = src.match(/const\s+MAX_TOKENS\s*=\s*(\d+)\s*;/);
  return { src, value: m ? Number(m[1]) : null };
}

(async () => {
  try {
    // ---- 1. the cap itself ----
    const dai = readCap(DASHBOARD_AI_PATH, 'dashboard-ai.js');
    const bhl = readCap(BREAD_HL_PATH, 'bread-hl.js');
    check('dashboard-ai.js MAX_TOKENS is 1500 (was 900: Haiku $0.00117 x2 truncated)', dai.value === EXPECTED_CAP, 'got ' + dai.value);
    check('bread-hl.js MAX_TOKENS is 1500 (was 900)', bhl.value === EXPECTED_CAP, 'got ' + bhl.value);
    check('no MAX_TOKENS = 900 remains in dashboard-ai.js', !/const\s+MAX_TOKENS\s*=\s*900\s*;/.test(dai.src));
    check('no MAX_TOKENS = 900 remains in bread-hl.js', !/const\s+MAX_TOKENS\s*=\s*900\s*;/.test(bhl.src));
    check('dashboard-ai.js passes MAX_TOKENS as the router maxTokens', /maxTokens:\s*MAX_TOKENS/.test(dai.src));
    check('bread-hl.js passes MAX_TOKENS as the router maxTokens', /maxTokens:\s*MAX_TOKENS/.test(bhl.src));

    // ---- 2. router chains: corrected Dec 2 scope ----
    const router = require(ROUTER_PATH);
    const routes = router.ROUTES;
    const allModels = [];
    Object.keys(routes).forEach((job) => {
      routes[job].forEach((c) => allModels.push(job + ':' + c.model));
    });
    PROBE_ONLY.forEach((frag) => {
      const hit = allModels.filter((m) => m.indexOf(frag) !== -1);
      check('probe-only model absent from all chains: ' + frag, hit.length === 0, 'found in ' + hit.join(', '));
    });
    const emberJobs = Object.keys(routes).filter((job) =>
      routes[job].some((c) => c.model === 'meta/muse-ember'));
    check('Ember appears in exactly the two tool loops (already wired PR #148, no duplicate)',
      emberJobs.length === 2 && emberJobs.indexOf('dashboard-assist') !== -1 && emberJobs.indexOf('bread-hl') !== -1,
      'found in: ' + emberJobs.join(', '));
    Object.keys(routes).forEach((job) => {
      const chain = routes[job];
      const idx = chain.findIndex((c) => c.model === 'meta/muse-ember');
      if (idx !== -1) {
        check(job + ': Ember sits right after the Grok legs',
          chain[idx - 1] && chain[idx - 1].model === 'x-ai/grok-4.20',
          'leg before Ember is ' + (chain[idx - 1] && chain[idx - 1].model));
        check(job + ': the leg after Ember is free',
          chain[idx + 1] && !chain[idx + 1].paid,
          'leg after Ember is ' + (chain[idx + 1] && chain[idx + 1].model));
      }
    });
    const loi = routes['loi-draft'] || [];
    check('loi-draft stays Gemini-led with zero paid legs',
      loi.length > 0 && loi[0].model === 'gemini-3.5-flash' && loi.every((c) => !c.paid),
      'first: ' + (loi[0] && loi[0].model) + ', paid legs: ' + loi.filter((c) => c.paid).length);
    check('seller bot brain gpt-4.1 is not a routed leg anywhere',
      !allModels.some((m) => m.indexOf('gpt-4.1') !== -1));

    // ---- 3. the cap actually reaches the API call ----
    const realFetch = global.fetch;
    const realKey = process.env.OPENROUTER_API_KEY;
    process.env.OPENROUTER_API_KEY = 'test-key-never-real';
    router.resetFundingCache();
    let captured = null;
    global.fetch = async (url, opts) => {
      captured = { url, body: JSON.parse(opts.body) };
      return {
        ok: true, status: 200,
        text: async () => JSON.stringify({ choices: [{ message: { content: 'ok', tool_calls: [] } }] }),
      };
    };
    const toolDef = {
      type: 'function',
      function: {
        name: 'get_comps',
        description: 'test tool',
        parameters: { type: 'object', properties: { address: { type: 'string' } } },
      },
    };
    const result = await router.complete({
      job: 'dashboard-assist',
      messages: [{ role: 'user', content: 'comps for 306 Tyson St, Greenville, NC' }],
      maxTokens: EXPECTED_CAP,
      tools: [toolDef],
    });
    check('dashboard-assist serves first leg (contributor) with max_tokens 1500 on the wire',
      result.ok && result.model === 'meta/muse-spark-1.3-contributor'
        && captured && captured.body && captured.body.max_tokens === EXPECTED_CAP,
      'model: ' + (result && result.model) + ', max_tokens: ' + (captured && captured.body && captured.body.max_tokens));
    check('tool defs ride verbatim on the request',
      captured && Array.isArray(captured.body.tools)
        && captured.body.tools.length === 1
        && captured.body.tools[0].function.name === 'get_comps',
      'tools: ' + JSON.stringify(captured && captured.body && captured.body.tools));
    global.fetch = realFetch;
    if (realKey === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = realKey;

    console.log('\ntool-loop-cap-regression: ' + pass + ' passed, ' + fail + ' failed.');
    process.exit(fail ? 1 : 0);
  } catch (e) {
    console.error('REGRESSION CRASHED: ' + (e && e.stack || e));
    process.exit(1);
  }
})();
