// openrouter-assist-regression.js — OpenRouter deep-read assist wiring,
// Nov 21 2026, routing update Nov 28 2026. Fixture tests for
// netlify/functions/openrouter-assist.js + the Conversations page control.
// NO live calls: global fetch is stubbed and the only key used is an
// obviously fake TEST value.
// Run: node openrouter-assist-regression.js (exit non-zero on any failure).
//
// What it proves:
//   1. No key at all (OpenRouter, xAI, Gemini all absent) -> 503
//      { status: 'not_configured' } and fetch is never called (dormant,
//      not an error dump).
//   2. Bad JSON / bad action / empty text -> clean 400s; GET -> 405.
//      'send' and 'price' are refused — draft only by design.
//   3. Zero-balance key: OpenRouter 402 on EVERY candidate -> 
//      { status: 'no_credit' } with no stack trace in the body; a 400
//      naming credits maps the same.
//   4. Funded key: 200 { status: 'ok', result } and the request really
//      went to openrouter.ai/api/v1/chat/completions as Bearer <key>,
//      model meta/muse-spark-1.3 (thread-summarize leads with full
//      Spark 1.3 — careful job, Dec 2), with the summarize/draft
//      prompts built from the text. Models come from cc-model-router.js.
//   4b. 402 on the paid primary falls through to the best FREE model and
//      still answers 200 (fallback: true) — the box never goes dead on
//      an empty balance while a free model can answer.
//   4c. New actions 'check' (deal sanity-check, FLAGS ONLY, never
//      prices) and 'loi' (LOI draft, Gemini-led, 1500 tokens) take the
//      deal facts through formatDeal and carry them in the request.
//   4d. Thread-stated facts (seller name, property address) fill the
//      deal gaps for check/loi — the page only sends {sellerName,
//      phone} and the panel is often blank; a bare "325k" is never an
//      offer price. 4e. A router failure carries per-candidate
//      attempts detail (model + HTTP status) in the 502 body. 4f.
//      The LOI missing-facts list is decided IN CODE before any
//      model call (Nov 28 round 3: five identical clicks gave five
//      different model-generated lists) — no model call when facts
//      are incomplete, and the list is identical every time.
//   5. Self-test route runs the fixed sample on the FREE router model
//      (openrouter/free) so verification never burns paid credits;
//      reasoning is capped low and an empty first reply is retried.
//   6. Upstream 500 -> clean 502, no stack trace leaked.
//   7. conversations.html carries the Deep read control: endpoint, all
//      four buttons, calm dormant copy, drafts-only note, no send path.
'use strict';

const fs = require('fs');
const path = require('path');

let pass = 0;
let fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log('PASS ' + name); }
  else { fail++; console.log('FAIL ' + name + (extra ? ' — ' + extra : '')); }
}

const or = require('./netlify/functions/openrouter-assist.js');
const T = or._test;
// The router keeps a 10-minute unfunded flag per provider in memory;
// a 402 in one section must not make the next section's paid primary
// look dead. Reset between sections that need a clean slate.
const router = require('./netlify/functions/cc-model-router.js');

const realFetch = global.fetch;
const realKeys = {
  OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY,
  XAI_API_KEY: process.env.XAI_API_KEY,
  GEMINI_API_KEY: process.env.GEMINI_API_KEY,
};
function restoreKeys() {
  for (const k of Object.keys(realKeys)) {
    if (realKeys[k] === undefined) delete process.env[k]; else process.env[k] = realKeys[k];
  }
}
let fetchCalls = [];
let fetchImpl = null;
function stubFetch(impl) {
  fetchCalls = [];
  fetchImpl = impl;
  global.fetch = async (url, opts) => {
    fetchCalls.push({ url, opts });
    return fetchImpl(url, opts);
  };
}
function fakeRes(status, bodyText) {
  return { ok: status >= 200 && status < 300, status, text: async () => bodyText };
}
function post(body) {
  return { httpMethod: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body) };
}
function noStack(body) {
  return !/\n\s+at\s/.test(body) && !body.includes('node_modules');
}

(async () => {
  // ---- 1. not configured (no key on ANY provider) ----
  delete process.env.OPENROUTER_API_KEY;
  delete process.env.XAI_API_KEY;
  delete process.env.GEMINI_API_KEY;
  stubFetch(async () => { throw new Error('fetch must not be called'); });
  let r = await or.handler(post({ action: 'summarize', text: 'Seller: hi' }));
  let b = JSON.parse(r.body);
  check('no key -> 503', r.statusCode === 503, 'got ' + r.statusCode);
  check('no key -> status not_configured', b.status === 'not_configured');
  check('no key -> setup names OPENROUTER_API_KEY', (b.setup || '').includes('OPENROUTER_API_KEY'));
  check('no key -> fetch never called', fetchCalls.length === 0);
  check('no key -> no stack trace', noStack(r.body));

  // ---- 2. request validation (key set so we reach validation) ----
  process.env.OPENROUTER_API_KEY = 'sk-or-TEST-FAKE-KEY';
  stubFetch(async () => fakeRes(200, '{}'));
  r = await or.handler({ httpMethod: 'GET', body: '' });
  check('GET -> 405', r.statusCode === 405, 'got ' + r.statusCode);
  r = await or.handler(post('{not json'));
  check('bad JSON -> 400', r.statusCode === 400 && JSON.parse(r.body).status === 'error');
  r = await or.handler(post({ action: 'send', text: 'Seller: hi' }));
  check('unknown action -> 400 (draft-only: no send action exists)', r.statusCode === 400);
  r = await or.handler(post({ action: 'price', text: 'Seller: hi' }));
  check('price action -> 400 (never prices deals)', r.statusCode === 400);
  r = await or.handler(post({ action: 'summarize', text: '   ' }));
  check('empty text -> 400', r.statusCode === 400);
  check('validation failures never reach OpenRouter', fetchCalls.length === 0);

  // ---- 3. zero-balance key -> no_credit ----
  stubFetch(async () => fakeRes(402, '{"error":{"message":"Insufficient credits"}}'));
  r = await or.handler(post({ action: 'summarize', text: 'Seller: asking 90k' }));
  b = JSON.parse(r.body);
  check('OpenRouter 402 -> HTTP 402', r.statusCode === 402, 'got ' + r.statusCode);
  check('OpenRouter 402 -> status no_credit', b.status === 'no_credit');
  check('no_credit body has no stack trace', noStack(r.body));
  stubFetch(async () => fakeRes(400, '{"error":{"message":"Insufficient credits for this key"}}'));
  r = await or.handler(post({ action: 'draft', text: 'Seller: hello' }));
  check('OpenRouter 400 naming credits -> no_credit', JSON.parse(r.body).status === 'no_credit');
  check('isBillingError: 402 true', T.isBillingError(402, '') === true);
  check('isBillingError: 400 without credit wording false', T.isBillingError(400, 'bad model') === false);
  check('isBillingError: 500 false', T.isBillingError(500, 'credits') === false);

  // ---- 4. funded key -> ok, correct wire shape ----
  router.resetFundingCache();
  stubFetch(async () => fakeRes(200, JSON.stringify({
    choices: [{ message: { content: 'Seller wants $90K, firm.\nNext move: send the LAO and hold.' } }],
  })));
  r = await or.handler(post({ action: 'summarize', text: 'Seller: asking 90k, firm\nUs: ok' }));
  b = JSON.parse(r.body);
  check('funded -> 200', r.statusCode === 200, 'got ' + r.statusCode);
  check('funded -> status ok + result text', b.status === 'ok' && b.result.includes('Next move:'));
  check('funded -> model reported meta/muse-spark-1.3', b.model === 'meta/muse-spark-1.3');
  check('funded -> fallback false (primary answered)', b.fallback === false);
  check('request URL is the OpenRouter chat completions endpoint', fetchCalls[0].url === 'https://openrouter.ai/api/v1/chat/completions', fetchCalls[0].url);
  check('request carries Bearer TEST key', fetchCalls[0].opts.headers.Authorization === 'Bearer sk-or-TEST-FAKE-KEY');
  const sent = JSON.parse(fetchCalls[0].opts.body);
  check('request model is meta/muse-spark-1.3', sent.model === 'meta/muse-spark-1.3');
  check('request caps reasoning effort low', sent.reasoning && sent.reasoning.effort === 'low', JSON.stringify(sent.reasoning));
  check('request messages carry the thread text', sent.messages[1].content.includes('asking 90k, firm'));
  check('summarize prompt demands the Next move line', sent.messages[0].content.includes('Next move:'));
  stubFetch(async () => fakeRes(200, JSON.stringify({ choices: [{ message: { content: 'Hi — just checking in.' } }] })));
  r = await or.handler(post({ action: 'draft', text: 'Seller: hello' }));
  const draftSent = JSON.parse(fetchCalls[0].opts.body);
  check('draft prompt is review-only (never sends)', /never send/i.test(draftSent.messages[0].content));
  check('draft result returned for review', JSON.parse(r.body).result === 'Hi — just checking in.');

  // ---- 4b. 402 on the paid primary falls through to the best free model ----
  router.resetFundingCache();
  stubFetch(async (url, opts) => {
    const m = JSON.parse(opts.body).model;
    // 402 on EVERY paid OpenRouter leg (Spark 1.3, contributor, Sonnet,
    // Haiku) -> the provider is flagged unfunded and all four are
    // skipped; Grok direct 500s (retried once); ERNIE, the best free
    // reader, answers. (The old stub 402d Sonnet only, which has not
    // been the first leg since the Dec 2 Muse-first wiring.)
    if (['meta/muse-spark-1.3', 'meta/muse-spark-1.3-contributor', 'anthropic/claude-sonnet-5.5', 'anthropic/claude-haiku-5.5'].includes(m)) return fakeRes(402, '{"error":"insufficient credits"}');
    if (m === 'grok-4.20-0309-non-reasoning') return fakeRes(500, 'boom');
    return fakeRes(200, JSON.stringify({ choices: [{ message: { content: 'Free-model summary.\nNext move: call at 2pm.' } }] }));
  });
  r = await or.handler(post({ action: 'summarize', text: 'Seller: asking 90k, firm' }));
  b = JSON.parse(r.body);
  check('402 primary -> still 200 via free fallback', r.statusCode === 200 && b.status === 'ok', 'got ' + r.statusCode);
  check('402 primary -> fallback model is the best free reader', b.model === 'baidu/ernie-5.5-flash-preview:free', b.model);
  check('402 primary -> fallback true', b.fallback === true);
  check('402 primary -> paid model was tried first', JSON.parse(fetchCalls[0].opts.body).model === 'meta/muse-spark-1.3');

  // ---- 4c. check + loi actions carry the deal facts, never price ----
  router.resetFundingCache();
  const deal = { sellerName: 'Test Seller', phone: '+15551234567', arv: 100000, mao: 50000, lao: 35000 };
  stubFetch(async () => fakeRes(200, JSON.stringify({ choices: [{ message: { content: 'No flags — the numbers reconcile and nothing is missing.' } }] })));
  r = await or.handler(post({ action: 'check', text: 'Seller: asking 90k, firm', deal }));
  b = JSON.parse(r.body);
  check('check -> 200 ok', r.statusCode === 200 && b.status === 'ok', 'got ' + r.statusCode);
  check('check -> result returned', b.result.includes('No flags'));
  const checkSent = JSON.parse(fetchCalls[0].opts.body);
  check('check prompt is FLAGS ONLY (never prices)', /FLAGS ONLY/.test(checkSent.messages[0].content) && /NEVER compute/.test(checkSent.messages[0].content));
  check('check request carries the deal facts', checkSent.messages[1].content.includes('arv: 100000') && checkSent.messages[1].content.includes('sellerName: Test Seller'));
  check('formatDeal renders the deal block', T.formatDeal(deal).includes('mao: 50000') && T.formatDeal(deal).includes('lao: 35000'));
  check('formatDeal on junk -> empty', T.formatDeal(null) === '' && T.formatDeal('x') === '');
  stubFetch(async () => fakeRes(200, JSON.stringify({ choices: [{ message: { content: 'Dear Test Seller, …' } }] })));
  r = await or.handler(post({ action: 'loi', text: 'Seller: ok at 35k', deal: { ...deal, address: '123 Main St', offerAmount: 35000, terms: '30-day close' } }));
  b = JSON.parse(r.body);
  check('loi -> 200 ok', r.statusCode === 200 && b.status === 'ok', 'got ' + r.statusCode);
  const loiSent = JSON.parse(fetchCalls[0].opts.body);
  check('loi prompt drafts for review only (never sends)', /letter of intent \(LOI\)/i.test(loiSent.messages[0].content) && /never send anything/i.test(loiSent.messages[0].content));
  check('loi request carries address + offer amount', loiSent.messages[1].content.includes('address: 123 Main St') && loiSent.messages[1].content.includes('offerAmount: 35000'));

  // LOI is Gemini-led: with a Gemini key present the first attempt
  // goes to the Google model, not to Gemma (the Nov 28 bug pinned
  // 'deepread' for every action, so the LOI was Gemma-led and the
  // 800-token budget cut the draft off mid-sentence).
  process.env.GEMINI_API_KEY = 'gemini-TEST-FAKE-KEY';
  stubFetch(async (url) => {
    if (String(url).includes('generativelanguage')) {
      return fakeRes(200, JSON.stringify({ candidates: [{ content: { parts: [{ text: 'Dear Test Seller, …' }] } }] }));
    }
    return fakeRes(200, JSON.stringify({ choices: [{ message: { content: 'fallback' } }] }));
  });
  r = await or.handler(post({ action: 'loi', text: 'Seller: ok at 35k', deal: { ...deal, address: '123 Main St', offerAmount: 35000, terms: '30-day close' } }));
  b = JSON.parse(r.body);
  check('loi -> 200 ok via Gemini', r.statusCode === 200 && b.status === 'ok', 'got ' + r.statusCode);
  check('loi -> Gemini answers first (Gemini-led, not Deep Read)', b.model === 'gemini-3.5-flash' && fetchCalls[0].url.includes('generativelanguage'), b.model);
  check('loi -> LOI budget is 1500 tokens (a full letter fits)', T.ACTIONS.loi.maxTokens === 1500, 'got ' + T.ACTIONS.loi.maxTokens);
  check('loi -> Google attempt uses the 2048-token floor', JSON.parse(fetchCalls[0].opts.body).generationConfig.maxOutputTokens === 2048);
  delete process.env.GEMINI_API_KEY;

  // ---- 4d. thread-stated facts fill the deal gaps (Nov 28 round 2) ----
  // The page only sends {sellerName, phone} for check/loi and the
  // contact panel is often blank, so the LOI listed the seller's name
  // and the property address as missing even when the thread states
  // them ("Hi Stephanie, ... 1905 Chavis Ct"). The server now reads
  // those facts out of the thread itself. A bare number in a seller
  // reply ("325k") is never treated as an offer price.
  const stephanieThread = 'Us: Hi Stephanie, I came across 1905 Chavis Ct and wanted to check if you would consider selling it. Would you be open to a quick call this week?\nSeller: 325k';
  check('extractThreadFacts reads name + address from the thread', JSON.stringify(T.extractThreadFacts(stephanieThread)) === JSON.stringify({ sellerName: 'Stephanie', address: '1905 Chavis Ct' }), JSON.stringify(T.extractThreadFacts(stephanieThread)));
  check('extractThreadFacts finds the address but no name in the sample thread', JSON.stringify(T.extractThreadFacts(T.SELFTEST_TEXT)) === JSON.stringify({ address: '123 Main St' }), JSON.stringify(T.extractThreadFacts(T.SELFTEST_TEXT)));
  check('extractThreadFacts never extracts a price from a seller reply', JSON.stringify(T.extractThreadFacts('Seller: 325k')) === JSON.stringify({}));
  check('extractThreadFacts on an empty thread -> empty', JSON.stringify(T.extractThreadFacts('')) === JSON.stringify({}));
  check('mergeDealFacts: thread fills gaps, deal wins, empty deal fields do not clobber', JSON.stringify(T.mergeDealFacts({ sellerName: 'Stephanie', address: '1905 Chavis Ct' }, { sellerName: '', phone: '+12524129884' })) === JSON.stringify({ sellerName: 'Stephanie', address: '1905 Chavis Ct', phone: '+12524129884' }));
  check('mergeDealFacts: a real deal name wins over the thread name', T.mergeDealFacts({ sellerName: 'Stephanie' }, { sellerName: 'Real Name', phone: '+1' }).sellerName === 'Real Name');
  router.resetFundingCache();
  stubFetch(async () => fakeRes(200, JSON.stringify({ choices: [{ message: { content: 'Please provide the following facts:\n- Offer price\n- Terms' } }] })));
  const callsBefore = fetchCalls.length;
  r = await or.handler(post({ action: 'loi', text: stephanieThread, deal: { sellerName: '', phone: '+12524129884' } }));
  b = JSON.parse(r.body);
  check('loi with a blank contact panel still returns 200 ok', r.statusCode === 200 && b.status === 'ok', 'got ' + r.statusCode);
  // ---- 4f. deterministic LOI missing-facts pre-check (Nov 28 round 3) ----
  // The Nov 28 live check: five identical Draft LOI clicks gave five
  // different lists because the missing-facts list was MODEL-generated
  // and a different fallback model answered each time. The list is
  // now decided in code before any model call: Stephanie's thread
  // states her name + address, so the only missing facts are the
  // offer price and the terms — and no model is called at all.
  check('loi missing facts -> NO model call (deterministic, in code)', fetchCalls.length === callsBefore, 'fetch called ' + (fetchCalls.length - callsBefore) + ' times');
  check('loi missing facts -> exact deterministic list (price + terms only)', b.result === 'Facts needed:\n- Confirmed offer price\n- Offer terms', JSON.stringify(b.result));
  check('loi missing facts -> answered by the rules, not a model', b.model === 'rules' && b.provider === 'local', b.model + '/' + b.provider);
  check('loiMissingFacts: address+price+terms present -> complete', JSON.stringify(T.loiMissingFacts({ address: '1 Main St', offerAmount: 17000, terms: '30-day close' })) === '[]');
  check('loiMissingFacts: nothing present -> all three, in order', JSON.stringify(T.loiMissingFacts({})) === JSON.stringify(['Property address', 'Confirmed offer price', 'Offer terms']));
  check('loiMissingFacts: address only -> price + terms', JSON.stringify(T.loiMissingFacts({ address: '1 Main St' })) === JSON.stringify(['Confirmed offer price', 'Offer terms']));
  check('loiMissingFacts: a bare seller number is never an offer price', T.loiMissingFacts({ address: '1 Main St', price: 0 }).includes('Confirmed offer price'));
  // With complete facts the model IS called, and the request carries
  // the thread-derived name + address alongside the typed price/terms.
  stubFetch(async () => fakeRes(200, JSON.stringify({ choices: [{ message: { content: 'Dear Stephanie, …' } }] })));
  r = await or.handler(post({ action: 'loi', text: stephanieThread, deal: { sellerName: '', phone: '+12524129884', offerAmount: 17000, terms: '30-day close' } }));
  b = JSON.parse(r.body);
  check('loi with complete facts -> 200 ok via a model', r.statusCode === 200 && b.status === 'ok' && b.model !== 'rules', 'got ' + r.statusCode + ' / ' + b.model);
  const loiThreadSent = JSON.parse(fetchCalls[fetchCalls.length - 1].opts.body);
  check('loi request carries the thread-derived seller name', loiThreadSent.messages[1].content.includes('sellerName: Stephanie'), loiThreadSent.messages[1].content.slice(-400));
  check('loi request carries the thread-derived property address', loiThreadSent.messages[1].content.includes('address: 1905 Chavis Ct'));
  check('loi request does not invent an offer price from "325k"', !/offerAmount: 325|price: 325/i.test(loiThreadSent.messages[1].content));
  check('loi request carries the typed offer price + terms', loiThreadSent.messages[1].content.includes('offerAmount: 17000') && loiThreadSent.messages[1].content.includes('terms: 30-day close'));
  check('loi prompt says the thread is a source of facts', /thread is a source of facts too/i.test(loiThreadSent.messages[0].content));
  check('loi prompt says a bare number is not a confirmed offer price', /NOT a confirmed offer price/i.test(loiThreadSent.messages[0].content));
  r = await or.handler(post({ action: 'check', text: stephanieThread, deal: { sellerName: '', phone: '+12524129884' } }));
  const checkThreadSent = JSON.parse(fetchCalls[0].opts.body);
  check('check request also carries the thread-derived facts', checkThreadSent.messages[1].content.includes('sellerName: Stephanie') && checkThreadSent.messages[1].content.includes('address: 1905 Chavis Ct'));

  // ---- 4e. a router failure carries per-candidate attempts detail ----
  router.resetFundingCache();
  stubFetch(async () => fakeRes(500, 'Internal Server Error'));
  r = await or.handler(post({ action: 'summarize', text: 'Seller: hi' }));
  b = JSON.parse(r.body);
  check('500 failure -> 502 still clean', r.statusCode === 502 && b.status === 'error' && noStack(r.body));
  check('500 failure -> attempts detail names the model + HTTP status', Array.isArray(b.attempts) && b.attempts.length > 0 && b.attempts.every((a) => a.model && a.httpStatus === 500), JSON.stringify(b.attempts));
  check('500 failure -> tried list present', Array.isArray(b.tried) && b.tried.length > 0);

  // ---- 5. self-test route (GET ?selftest=1) runs on the FREE model ----
  stubFetch(async () => fakeRes(200, JSON.stringify({ choices: [{ message: { content: 'Seller wants $80,000 and agreed to a 2pm call.\nNext move: call at 2pm.' } }] })));
  r = await or.handler({ httpMethod: 'GET', queryStringParameters: { selftest: '1' }, body: '' });
  b = JSON.parse(r.body);
  check('selftest -> 200 ok + selftest flag', r.statusCode === 200 && b.status === 'ok' && b.selftest === true, 'got ' + r.statusCode);
  check('selftest -> ran the fixed sample thread', JSON.parse(fetchCalls[0].opts.body).messages[1].content.includes('123 Main St'));
  check('selftest -> used the FREE router model (no paid credit burn)', JSON.parse(fetchCalls[0].opts.body).model === 'openrouter/free', JSON.parse(fetchCalls[0].opts.body).model);
  check('selftest -> response reports the free model', b.model === 'openrouter/free');
  check('SELFTEST_MODEL export is openrouter/free', T.SELFTEST_MODEL === 'openrouter/free');
  check('selftest -> reasoning capped low (free router can land on a reasoner)', JSON.parse(fetchCalls[0].opts.body).reasoning && JSON.parse(fetchCalls[0].opts.body).reasoning.effort === 'low');
  // An empty first reply is retried once instead of erroring (the
  // Nov 28 flake: the first self-test attempt came back empty, the
  // retry passed — and its text also ended mid-phrase).
  let selftestCalls = 0;
  stubFetch(async () => {
    selftestCalls += 1;
    if (selftestCalls === 1) {
      return fakeRes(200, JSON.stringify({ choices: [{ message: { content: '' } }] }));
    }
    return fakeRes(200, JSON.stringify({ choices: [{ message: { content: 'Seller wants $80,000 and agreed to a 2pm call.\nNext move: call at 2pm.' } }] }));
  });
  r = await or.handler({ httpMethod: 'GET', queryStringParameters: { selftest: '1' }, body: '' });
  b = JSON.parse(r.body);
  check('selftest -> empty first reply is retried, not an error', r.statusCode === 200 && b.status === 'ok', 'got ' + r.statusCode);
  check('selftest -> the retry actually happened', selftestCalls === 2, 'calls: ' + selftestCalls);
  check('selftest -> retried reply is the full text, not a fragment', b.result.includes('Next move: call at 2pm.'));
  r = await or.handler({ httpMethod: 'GET', queryStringParameters: {}, body: '' });
  check('plain GET (no selftest) -> 405', r.statusCode === 405, 'got ' + r.statusCode);

  // ---- 6. upstream failure -> clean 502 ----
  router.resetFundingCache();
  stubFetch(async () => fakeRes(500, 'Internal Server Error'));
  r = await or.handler(post({ action: 'summarize', text: 'Seller: hi' }));
  b = JSON.parse(r.body);
  check('OpenRouter 500 -> 502 clean error', r.statusCode === 502 && b.status === 'error' && noStack(r.body));
  stubFetch(async () => { throw new Error('socket hang up'); });
  r = await or.handler(post({ action: 'summarize', text: 'Seller: hi' }));
  check('network throw -> 502 clean error', r.statusCode === 502 && noStack(r.body));

  // ---- 7. page wiring ----
  const html = fs.readFileSync(path.join(__dirname, 'conversations.html'), 'utf8');
  check('page points at the openrouter-assist function', html.includes("/.netlify/functions/openrouter-assist"));
  check('page has Summarize + Draft buttons', html.includes('data-openrouter-action="summarize"') && html.includes('data-openrouter-action="draft"'));
  check('page has Check deal + Draft LOI buttons', html.includes('data-openrouter-action="check"') && html.includes('data-openrouter-action="loi"'));
  check('page shows the calm dormant copy', html.includes('AI assist isn') && html.includes('it turns on when the assistant service is configured'));
  check('page states drafts-only next to the control', (html.match(/nothing sends from here/g) || []).length >= 1); // single box carries one note now, not one per vendor box
  check('page renders deep-read results read-only (no send path)', !/runOpenRouter[\s\S]{0,400}action: 'send'/.test(html));
  check('page carries no vendor name in the deep-read box', !/openrouterSection\(\) \{[\s\S]{0,900}OpenRouter/.test(html));

  // restore environment
  global.fetch = realFetch;
  restoreKeys();

  console.log('\nopenrouter-assist-regression: ' + pass + ' passed, ' + fail + ' failed.');
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  global.fetch = realFetch;
  console.error('REGRESSION CRASHED: ' + (e && e.stack || e));
  process.exit(1);
});
