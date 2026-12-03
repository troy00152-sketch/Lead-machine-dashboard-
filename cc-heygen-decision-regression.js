// cc-heygen-decision-regression.js — offline regression for
// cc-heygen-decision.js (house-condition judge). No network, no
// real key: fetch is stubbed, the key is a fake TEST value, the
// Blobs store is an in-memory fake injected via _test.setStore.
// Run: node cc-heygen-decision-regression.js
'use strict';

const crypto = require('crypto');
const fn = require('./netlify/functions/cc-heygen-decision');

let passed = 0;
let failed = 0;
function check(name, cond, extra) {
  if (cond) { passed++; }
  else { failed++; console.log('FAIL: ' + name + (extra !== undefined ? ' — ' + JSON.stringify(extra) : '')); }
}

// ---- fake admin cookie (same HMAC as the function checks) ----
process.env.GATE_SECRET = 'test-gate-secret';
function adminCookie() {
  const expiry = String(Math.floor(Date.now() / 1000) + 3600);
  const sig = crypto.createHmac('sha256', 'test-gate-secret').update(expiry).digest('hex');
  return 'lm_auth=' + expiry + '.' + sig;
}
function postEvent(body, withAuth) {
  return {
    httpMethod: 'POST',
    headers: withAuth === false ? {} : { cookie: adminCookie() },
    body: JSON.stringify(body),
  };
}
function getEvent(qs) {
  return { httpMethod: 'GET', headers: {}, queryStringParameters: qs };
}

// ---- in-memory fake Blobs store ----
function fakeStore() {
  const m = new Map();
  return {
    _map: m,
    async get(key, opts) {
      if (!m.has(key)) throw new Error('not found');
      const v = m.get(key);
      if (opts && opts.type === 'json') return typeof v === 'string' ? JSON.parse(v) : v;
      if (opts && opts.type === 'arrayBuffer') return Buffer.isBuffer(v) ? v : Buffer.from(String(v));
      return v;
    },
    async set(key, value) { m.set(key, value); },
    async delete(key) { m.delete(key); },
  };
}

// ---- stubbed fetch ----
let fetchCalls = [];
let fetchImpl = null;
global.fetch = async (url, opts) => {
  fetchCalls.push({ url, opts });
  return fetchImpl(url, opts);
};
function stubJson(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
    arrayBuffer: async () => Buffer.from(typeof body === 'string' ? body : JSON.stringify(body)),
  };
}

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(100, 0x41)]);
const TOKEN = 'testtoken-0123456789abcdef';
const FULL_ANSWERS = {
  needs_work: { noul: 0.92, type: 'noul' },
  condition: { choice: 'good', confidence: 0.88, probabilities: { excellent: 0.05, good: 0.88, fair: 0.06, poor: 0.01 }, type: 'choice' },
  repair_scope: { confidence: 0.81, legend: { 0: 'a', 1: 'b', 2: 'c', 3: 'd', 4: 'e' }, probabilities: { 0: 0.05, 1: 0.8, 2: 0.1, 3: 0.04, 4: 0.01 }, score: 1.12, type: 'score' },
  roof_issue: { noul: 0.08, type: 'noul' },
  exterior_issue: { noul: 0.21, type: 'noul' },
};

function seedManifest(store, photos) {
  const manifest = {
    token: TOKEN, address: '1 Sample St, Testville, NC 27834', sellerFirstName: 'Sam',
    photos: photos || [
      { key: TOKEN + '/front-0', stepId: 'front', contentType: 'image/jpeg', size: JPEG.length, at: '2026-12-03T00:00:00.000Z' },
      { key: TOKEN + '/roof-0', stepId: 'roof', contentType: 'image/jpeg', size: JPEG.length, at: '2026-12-03T00:00:00.000Z' },
    ],
    complete: true,
  };
  store._map.set(TOKEN + '/manifest.json', JSON.stringify(manifest));
  for (const p of manifest.photos) store._map.set(p.key, JPEG);
  return manifest;
}

async function main() {
  const realKey = process.env.OPENROUTER_API_KEY;

  // --- unit: pickPhotos priority + size skip ---
  const picked = fn._test.pickPhotos([
    { key: 'k1', stepId: 'bedroom1', size: 100 },
    { key: 'k2', stepId: 'front', size: 100 },
    { key: 'k3', stepId: 'roof', size: 9 * 1024 * 1024 },
    { key: 'k4', stepId: 'damage', size: 100 },
    { key: 'k5', stepId: 'kitchen', size: 100 },
    { key: 'k6', stepId: 'living', size: 100 },
  ]);
  check('pickPhotos: front first, roof skipped as too large, max 4', picked.picked.map((p) => p.stepId).join(',') === 'front,damage,kitchen,living', picked.picked.map((p) => p.stepId));
  check('pickPhotos: skipped names the roof', picked.skipped.length === 1 && /roof/.test(picked.skipped[0]), picked.skipped);

  // --- unit: deriveVerdict ---
  const v1 = fn._test.deriveVerdict(FULL_ANSWERS);
  check('verdict: good + cosmetic', v1.verdict.indexOf('Good condition') === 0 && v1.verdict.indexOf('cosmetic work') !== -1, v1.verdict);
  check('verdict: needsWork true, roof/ext false', v1.needsWork === true && v1.roofIssue === false && v1.exteriorIssue === false, v1);
  check('verdict: no unanswered on full answers', v1.unanswered.length === 0, v1.unanswered);
  const v2 = fn._test.deriveVerdict({
    needs_work: { type: 'refusal' },
    condition: { choice: 'poor', confidence: 0.45, type: 'choice' },
    repair_scope: { score: 3.4, type: 'score' },
  });
  check('verdict: refusal fails closed (unanswered listed)', v2.unanswered.indexOf('needs_work') !== -1 && /review the photos by hand/.test(v2.verdict), v2.verdict);
  check('verdict: poor + heavy, low-confidence note', /Poor condition/.test(v2.verdict) && /heavy work/.test(v2.verdict) && /uncertain/.test(v2.verdict), v2.verdict);
  const v3 = fn._test.deriveVerdict({});
  check('verdict: empty answers = could not judge', /Could not judge condition/.test(v3.verdict) && v3.unanswered.length === 5, v3.verdict);

  // --- unit: sniffImageType ---
  check('sniff: JPEG magic', fn._test.sniffImageType(JPEG) === 'image/jpeg');
  check('sniff: PNG magic', fn._test.sniffImageType(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0])) === 'image/png');
  check('sniff: garbage is null', fn._test.sniffImageType(Buffer.from('hello world')) === null);

  // --- handler: no key -> 503 (admin passes, key missing) ---
  delete process.env.OPENROUTER_API_KEY;
  fetchCalls = [];
  let r = await fn.handler(postEvent({ action: 'assess', token: TOKEN }));
  check('no key -> 503 not_configured', r.statusCode === 503 && JSON.parse(r.body).status === 'not_configured', r.statusCode);
  check('no key -> no fetch call', fetchCalls.length === 0);

  // --- handler: no admin cookie -> 401 ---
  process.env.OPENROUTER_API_KEY = 'test-key';
  r = await fn.handler(postEvent({ action: 'assess', token: TOKEN }, false));
  check('no admin cookie -> 401', r.statusCode === 401, r.statusCode);

  // --- handler: bad action -> 400 ---
  r = await fn.handler(postEvent({ action: 'judge', token: TOKEN }));
  check('bad action -> 400', r.statusCode === 400, r.statusCode);

  // --- handler: full assess via session, stubbed 200 ---
  const store = fakeStore();
  fn._test.setStore(store);
  seedManifest(store);
  fetchCalls = [];
  fetchImpl = async () => stubJson(200, {
    answers: FULL_ANSWERS, id: 'gen-dec-test1', model: 'heygen/heygen-decision-1-turbo',
    provider: 'HeyGen', usage: { cost: 0.00021, input_tokens: 2341, output_tokens: 0 },
  });
  r = await fn.handler(postEvent({ action: 'assess', token: TOKEN }));
  const b = JSON.parse(r.body);
  check('assess session -> 200 ok', r.statusCode === 200 && b.status === 'ok', r.statusCode + ' ' + r.body.slice(0, 200));
  check('assess: calls the Decisions endpoint (not chat)', fetchCalls.length === 1 && fetchCalls[0].url === 'https://openrouter.ai/api/alpha/decisions', fetchCalls.map((c) => c.url));
  check('assess: sends model + questions + image state', (() => {
    const sent = JSON.parse(fetchCalls[0].opts.body);
    return sent.model === 'heygen/heygen-decision-1-turbo'
      && Object.keys(sent.questions).length === 5
      && Array.isArray(sent.state)
      && sent.state.filter((p) => p.type === 'image_url').length === 2;
  })());
  check('assess: verdict derived + cost verbatim', /Good condition/.test(b.verdict) && b.cost_usd === 0.00021 && b.input_tokens === 2341, b);
  check('assess: assessed 2 photos, steps named', b.assessed === 2 && b.steps.join(',') === 'front,roof', b);
  check('assess: assessment stamped on manifest', (() => {
    const m = JSON.parse(store._map.get(TOKEN + '/manifest.json'));
    return m.assessment && m.assessment.verdict === b.verdict && m.assessment.model === 'heygen/heygen-decision-1-turbo';
  })());

  // --- handler: refusal answer fails closed, still 200 ---
  fetchImpl = async () => stubJson(200, {
    answers: {
      needs_work: { type: 'refusal' },
      condition: { choice: 'fair', confidence: 0.7, type: 'choice' },
      repair_scope: { score: 2.1, type: 'score' },
      roof_issue: { noul: 0.1, type: 'noul' },
      exterior_issue: { noul: 0.1, type: 'noul' },
    },
    id: 'gen-dec-test2', model: 'heygen/heygen-decision-1-turbo', usage: { cost: 0.00019, input_tokens: 2100, output_tokens: 0 },
  });
  r = await fn.handler(postEvent({ action: 'assess', token: TOKEN }));
  const b2 = JSON.parse(r.body);
  check('refusal: still 200, verdict says review by hand', r.statusCode === 200 && /Could not judge: needs_work/.test(b2.verdict), b2.verdict);

  // --- handler: 402 -> no_credit, no stamp ---
  fetchImpl = async () => stubJson(402, { error: { message: 'Insufficient credits', code: 402 } });
  r = await fn.handler(postEvent({ action: 'assess', token: TOKEN }));
  check('402 -> no_credit', r.statusCode === 402 && JSON.parse(r.body).status === 'no_credit', r.statusCode);

  // --- handler: ad-hoc images path ---
  const dataUrl = 'data:image/jpeg;base64,' + JPEG.toString('base64');
  fetchCalls = [];
  fetchImpl = async () => stubJson(200, {
    answers: FULL_ANSWERS, id: 'gen-dec-test3', model: 'heygen/heygen-decision-1-turbo', usage: { cost: 0.00015, input_tokens: 1500, output_tokens: 0 },
  });
  r = await fn.handler(postEvent({ action: 'assess', images: [dataUrl] }));
  const b3 = JSON.parse(r.body);
  check('ad-hoc images -> 200, 1 assessed', r.statusCode === 200 && b3.assessed === 1 && b3.steps[0] === 'photo1', b3);
  check('ad-hoc: no manifest stamp attempted', b3.stored === undefined);

  // --- handler: ad-hoc bad image -> 400, no fetch ---
  fetchCalls = [];
  r = await fn.handler(postEvent({ action: 'assess', images: ['data:text/plain;base64,aGVsbG8='] }));
  check('ad-hoc non-image -> 400, no fetch', r.statusCode === 400 && fetchCalls.length === 0, r.statusCode);

  // --- handler: session with no photos -> 200, could not judge ---
  const store2 = fakeStore();
  fn._test.setStore(store2);
  store2._map.set(TOKEN + '/manifest.json', JSON.stringify({ token: TOKEN, address: 'x', photos: [] }));
  fetchCalls = [];
  r = await fn.handler(postEvent({ action: 'assess', token: TOKEN }));
  check('empty session -> 200, no fetch, could not judge', r.statusCode === 200 && fetchCalls.length === 0 && /No photos to judge/.test(JSON.parse(r.body).verdict), r.body.slice(0, 160));

  // --- handler: GET selftest (key present) -> 200, no fetch ---
  fetchCalls = [];
  r = await fn.handler(getEvent({ selftest: '1' }));
  const sb = JSON.parse(r.body);
  check('selftest -> 200, model named, no fetch', r.statusCode === 200 && sb.selftest === true && sb.model === 'heygen/heygen-decision-1-turbo' && fetchCalls.length === 0, r.body.slice(0, 160));
  delete process.env.OPENROUTER_API_KEY;
  r = await fn.handler(getEvent({ selftest: '1' }));
  check('selftest without key -> 503', r.statusCode === 503, r.statusCode);

  // --- cleanup ---
  fn._test.setStore(null);
  if (realKey === undefined) delete process.env.OPENROUTER_API_KEY;
  else process.env.OPENROUTER_API_KEY = realKey;

  console.log('cc-heygen-decision-regression: ' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error('REGRESSION CRASH: ' + (e && e.stack || e)); process.exit(1); });
