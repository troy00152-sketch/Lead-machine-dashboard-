// cc-image-studio-regression.js — offline regression for
// cc-image-studio.js (Nano Banana image generate/edit via chat
// completions). No network, no real key: fetch is stubbed, the key
// is a fake TEST value, the Blobs store is an in-memory fake
// injected via _test.setStore. Run: node cc-image-studio-regression.js
'use strict';

const crypto = require('crypto');
const fn = require('./netlify/functions/cc-image-studio');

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
  return { httpMethod: 'GET', headers: { cookie: adminCookie() }, queryStringParameters: qs };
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
    async list(opts) {
      const prefix = (opts && opts.prefix) || '';
      const blobsList = [];
      for (const k of m.keys()) if (k.startsWith(prefix)) blobsList.push({ key: k });
      return { blobs: blobsList };
    },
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

const REF = 'data:image/jpeg;base64,' + Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(50, 0x41)]).toString('base64');
const IMG_BYTES = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.alloc(200, 0x43)]);
const IMG_DATA_URL = 'data:image/png;base64,' + IMG_BYTES.toString('base64');

function chatOk(cost) {
  return stubJson(200, {
    id: 'gen-chat-test',
    choices: [{ message: { role: 'assistant', content: '', images: [{ image_url: { url: IMG_DATA_URL } }] }, finish_reason: 'stop' }],
    usage: { cost: cost == null ? 0.039 : cost, prompt_tokens: 100, completion_tokens: 1290, total_tokens: 1390 },
  });
}

async function main() {
  // --- unit: parseDataUri ---
  check('parseDataUri: jpeg ok', (() => { const p = fn._test.parseDataUri(REF); return p && p.mime === 'image/jpeg' && p.buf.length > 0; })());
  check('parseDataUri: garbage rejected', fn._test.parseDataUri('not-a-data-uri') === null);

  // --- handler: no key -> 503 ---
  delete process.env.OPENROUTER_API_KEY;
  fetchCalls = [];
  let r = await fn.handler(postEvent({ action: 'generate', prompt: 'A red barn.' }));
  check('no key -> 503 not_configured', r.statusCode === 503 && JSON.parse(r.body).status === 'not_configured', r.statusCode);
  check('no key -> no fetch call', fetchCalls.length === 0);

  // --- handler: no admin cookie -> 401 ---
  process.env.OPENROUTER_API_KEY = 'sk-or-v1-TEST';
  r = await fn.handler(postEvent({ action: 'generate', prompt: 'A red barn.' }, false));
  check('no admin cookie -> 401', r.statusCode === 401, r.statusCode);

  // --- handler: validation guards (no fetch) ---
  const store = fakeStore();
  fn._test.setStore(store);
  fetchCalls = [];
  r = await fn.handler(postEvent({ action: 'generate', prompt: '' }));
  check('empty prompt -> 400', r.statusCode === 400, r.statusCode);
  r = await fn.handler(postEvent({ action: 'generate', prompt: 'x'.repeat(2001) }));
  check('prompt over 2000 chars -> 400', r.statusCode === 400, r.statusCode);
  r = await fn.handler(postEvent({ action: 'generate', prompt: 'ok', purpose: 'fake' }));
  check('bad purpose -> 400', r.statusCode === 400, r.statusCode);
  r = await fn.handler(postEvent({ action: 'generate', prompt: 'ok', aspect_ratio: '7:3' }));
  check('bad aspect_ratio -> 400', r.statusCode === 400, r.statusCode);
  r = await fn.handler(postEvent({ action: 'generate', prompt: 'ok', references: [REF, REF, REF, REF] }));
  check('4 references -> 400 (cap is 3)', r.statusCode === 400, r.statusCode);
  r = await fn.handler(postEvent({ action: 'generate', prompt: 'ok', references: ['data:text/plain;base64,aGVsbG8='] }));
  check('non-image reference -> 400', r.statusCode === 400, r.statusCode);
  check('validation guards made no fetch calls', fetchCalls.length === 0);

  // --- handler: generate success, edit with 1 reference ---
  fetchCalls = [];
  fetchImpl = async () => chatOk(0.039);
  r = await fn.handler(postEvent({
    action: 'generate', prompt: 'Clean up this exterior photo.', references: [REF],
    purpose: 'cleanup', aspect_ratio: '4:3',
  }));
  let b = JSON.parse(r.body);
  check('generate 200 -> 200 ok', r.statusCode === 200 && b.status === 'ok' && b.generated === true, r.body.slice(0, 200));
  check('generate: posts to chat completions (not /images)', fetchCalls.length === 1 && fetchCalls[0].url === 'https://openrouter.ai/api/v1/chat/completions', fetchCalls.map((c) => c.url));
  check('generate: body has Nano Banana model + modalities + image_config', (() => {
    const sent = JSON.parse(fetchCalls[0].opts.body);
    return sent.model === 'google/gemini-2.5-flash-image'
      && Array.isArray(sent.modalities) && sent.modalities.indexOf('image') !== -1 && sent.modalities.indexOf('text') !== -1
      && sent.image_config && sent.image_config.aspect_ratio === '4:3' && sent.image_config.image_size === '1K';
  })());
  check('generate: reference rides as an image_url content part', (() => {
    const sent = JSON.parse(fetchCalls[0].opts.body);
    const parts = sent.messages[0].content;
    return Array.isArray(parts) && parts.length === 2
      && parts[0].type === 'text' && parts[0].text === 'Clean up this exterior photo.'
      && parts[1].type === 'image_url' && parts[1].image_url.url === REF;
  })());
  check('generate: verbatim cost $0.039', b.cost_usd === 0.039, b.cost_usd);
  check('generate: inline data URL returned, storedCopy true', b.storedCopy === true && typeof b.imageUrl === 'string' && b.imageUrl === IMG_DATA_URL, b.imageUrl && b.imageUrl.slice(0, 40));
  // The stored record must carry generated:true (the hard-rule marker).
  const keys = [...store._map.keys()].filter((k) => k.indexOf('images/') === 0);
  check('generate: record stored', keys.length === 1, keys);
  const rec = JSON.parse(store._map.get(keys[0]));
  check('generate: record is marked generated + purpose kept', rec.generated === true && rec.purpose === 'cleanup' && rec.references === 1, rec);
  check('generate: record keeps the prompt + image', rec.prompt === 'Clean up this exterior photo.' && rec.image === IMG_DATA_URL, rec.prompt);

  // --- handler: generate prompt-only (no references) ---
  fetchCalls = [];
  fetchImpl = async () => chatOk(0.039);
  r = await fn.handler(postEvent({ action: 'generate', prompt: 'A blue house at dusk.' }));
  b = JSON.parse(r.body);
  check('prompt-only generate -> 200', r.statusCode === 200 && b.status === 'ok' && b.storedCopy === true, r.body.slice(0, 160));
  check('prompt-only: content has just the text part', (() => {
    const sent = JSON.parse(fetchCalls[0].opts.body);
    const parts = sent.messages[0].content;
    return parts.length === 1 && parts[0].type === 'text';
  })());
  check('prompt-only: one fetch call, no download', fetchCalls.length === 1, fetchCalls.length);

  // --- handler: 402 -> 402 no_credit ---
  fetchImpl = async () => stubJson(402, { error: { message: 'insufficient credits' } });
  r = await fn.handler(postEvent({ action: 'generate', prompt: 'A red barn.' }));
  check('402 -> 402 no_credit', r.statusCode === 402 && JSON.parse(r.body).status === 'no_credit', r.statusCode);

  // --- handler: unreadable response -> 502 ---
  fetchImpl = async () => stubJson(200, { choices: [{ message: { content: 'no image here' } }] });
  r = await fn.handler(postEvent({ action: 'generate', prompt: 'A red barn.' }));
  check('no image in response -> 502', r.statusCode === 502, r.statusCode);

  // --- handler: oversized returned image -> 502, never stored ---
  fetchCalls = [];
  const big = Buffer.alloc(3 * 1024 * 1024 + 1, 0x44);
  fetchImpl = async () => stubJson(200, {
    choices: [{ message: { role: 'assistant', content: '', images: [{ image_url: { url: 'data:image/png;base64,' + big.toString('base64') } }] } }],
    usage: { cost: 0.039 },
  });
  r = await fn.handler(postEvent({ action: 'generate', prompt: 'A red barn.' }));
  check('oversized image -> 502', r.statusCode === 502, r.statusCode);
  check('oversized image -> nothing stored', [...store._map.keys()].filter((k) => k.indexOf('images/') === 0).length === 2);

  // --- handler: store write fails -> 200 with honest storedCopy:false ---
  // (Fix round 2) the old code claimed storedCopy: true even when
  // the write threw, so a failed history write was invisible and
  // the page's "Generated before" list could never show the image.
  const throwingStore = fakeStore();
  throwingStore.set = async () => { throw new Error('blobs down'); };
  fn._test.setStore(throwingStore);
  fetchCalls = [];
  fetchImpl = async () => chatOk(0.039);
  r = await fn.handler(postEvent({ action: 'generate', prompt: 'A red barn.' }));
  b = JSON.parse(r.body);
  check('store write fails -> 200 anyway, storedCopy false + warning', r.statusCode === 200 && b.status === 'ok' && b.storedCopy === false && typeof b.storeWarning === 'string' && b.storeWarning.length > 0, r.body.slice(0, 200));
  check('store write fails -> nothing stored', [...store._map.keys()].filter((k) => k.indexOf('images/') === 0).length === 2);
  fn._test.setStore(store);

  // --- handler: list returns newest first, all marked generated ---
  fetchCalls = [];
  r = await fn.handler(postEvent({ action: 'list' }));
  b = JSON.parse(r.body);
  check('list -> 200 ok', r.statusCode === 200 && b.status === 'ok', r.statusCode);
  check('list: 2 images, all generated:true', Array.isArray(b.images) && b.images.length === 2 && b.images.every((x) => x.generated === true), b.images && b.images.length);
  check('list: newest first', b.images[0].createdAt >= b.images[1].createdAt, b.images.map((x) => x.createdAt));

  // --- handler: unknown action -> 400; GET selftest -> 200, $0 ---
  r = await fn.handler(postEvent({ action: 'explode' }));
  check('unknown action -> 400', r.statusCode === 400, r.statusCode);
  fetchCalls = [];
  r = await fn.handler(getEvent({ selftest: '1' }));
  b = JSON.parse(r.body);
  check('selftest -> 200, key configured, no fetch', r.statusCode === 200 && b.key_configured === true && fetchCalls.length === 0, r.body.slice(0, 160));
  r = await fn.handler(getEvent({}));
  check('GET without selftest -> 405', r.statusCode === 405, r.statusCode);

  console.log('cc-image-studio: ' + passed + ' passed, ' + failed + ' failed');
  if (failed) process.exitCode = 1;
}

main().catch((e) => { console.error(e); process.exitCode = 1; });
