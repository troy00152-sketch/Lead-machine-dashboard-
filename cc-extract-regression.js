// cc-extract-regression.js — offline regression for cc-extract.js
// (ScaleDown Extract field reading via the Extractions API). No
// network, no real key: fetch is stubbed, the key is a fake TEST
// value. Run: node cc-extract-regression.js
'use strict';

const crypto = require('crypto');
const fn = require('./netlify/functions/cc-extract');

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

const IMG = 'data:image/jpeg;base64,' + Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(50, 0x41)]).toString('base64');
const IMG_B64 = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(50, 0x41)]).toString('base64');
const TAX_TEXT = [
  'CITY OF GREENVILLE — PROPERTY TAX BILL 2026',
  'Owner: Latoya Lender',
  'Property: 306 Tyson St, Greenville, NC 27834',
  'Parcel: 12345-67-8901',
  'Assessed value: $85,500',
  'Total tax due: $612.40',
].join('\n');
const EXTRACT_URL = 'https://openrouter.ai/api/alpha/extractions';

function extractOk(answers, cost, extra) {
  return stubJson(200, Object.assign({
    id: 'gen-dec-test',
    provider: 'ScaleDown',
    answers,
    truncated: false,
    usage: { input_tokens: 3972, output_tokens: 0, cost },
  }, extra || {}));
}

async function main() {
  // --- unit: presets ---
  check('presets: tax-bill has 6 fields incl parcel + assessed', fn._test.PRESETS['tax-bill'].fields.length === 6
    && fn._test.PRESETS['tax-bill'].fields.some((f) => f.name === 'parcel_number')
    && fn._test.PRESETS['tax-bill'].fields.some((f) => f.name === 'assessed_value'), fn._test.PRESETS['tax-bill']);
  check('presets: deed + hud exist', Boolean(fn._test.PRESETS.deed) && Boolean(fn._test.PRESETS.hud));
  check('parseDataUri: jpeg ok', (() => { const p = fn._test.parseDataUri(IMG); return p && p.mime === 'image/jpeg'; })());

  // --- handler: no key -> 503 ---
  delete process.env.OPENROUTER_API_KEY;
  fetchCalls = [];
  let r = await fn.handler(postEvent({ action: 'extract', text: TAX_TEXT }));
  check('no key -> 503 not_configured', r.statusCode === 503 && JSON.parse(r.body).status === 'not_configured', r.statusCode);
  check('no key -> no fetch call', fetchCalls.length === 0);

  // --- handler: no admin cookie -> 401 ---
  process.env.OPENROUTER_API_KEY = 'sk-or-v1-TEST';
  r = await fn.handler(postEvent({ action: 'extract', text: TAX_TEXT }, false));
  check('no admin cookie -> 401', r.statusCode === 401, r.statusCode);

  // --- handler: validation guards (no fetch) ---
  fetchCalls = [];
  r = await fn.handler(postEvent({ action: 'extract' }));
  check('no image, no text -> 400', r.statusCode === 400, r.statusCode);
  r = await fn.handler(postEvent({ action: 'extract', preset: 'invoice' }));
  check('unknown preset -> 400', r.statusCode === 400, r.statusCode);
  r = await fn.handler(postEvent({ action: 'extract', text: TAX_TEXT, fields: [{ name: 'Bad Name', description: 'x' }] }));
  check('bad custom field name -> 400', r.statusCode === 400, r.statusCode);
  r = await fn.handler(postEvent({ action: 'extract', text: TAX_TEXT, fields: Array.from({ length: 13 }, (_, i) => ({ name: 'f' + i, description: 'x' })) }));
  check('13 custom fields -> 400 (cap 12)', r.statusCode === 400, r.statusCode);
  r = await fn.handler(postEvent({ action: 'extract', images: [IMG, IMG] }));
  check('2 images -> 400 (one document per call)', r.statusCode === 400, r.statusCode);
  r = await fn.handler(postEvent({ action: 'extract', images: [IMG], text: TAX_TEXT }));
  check('image + text together -> 400', r.statusCode === 400, r.statusCode);
  r = await fn.handler(postEvent({ action: 'extract', images: ['data:text/plain;base64,aGVsbG8='] }));
  check('non-image -> 400', r.statusCode === 400, r.statusCode);
  r = await fn.handler(postEvent({ action: 'extract', images: ['data:image/webp;base64,aGVsbG8='] }));
  check('webp image -> 400 (jpeg/png only)', r.statusCode === 400, r.statusCode);
  r = await fn.handler(postEvent({ action: 'extract', text: 'x'.repeat(20001) }));
  check('text over 20000 chars -> 400', r.statusCode === 400, r.statusCode);
  check('validation guards made no fetch calls', fetchCalls.length === 0);

  // --- handler: extract on text, tax-bill preset ---
  fetchCalls = [];
  fetchImpl = async () => extractOk({
    parcel_number: { type: 'text', value: '12345-67-8901', confidence: 0.97, source: 'document' },
    owner_name: { type: 'text', value: 'Latoya Lender', confidence: 0.99, source: 'document' },
    assessed_value: { type: 'text', value: '$85,500', confidence: 0.95, source: 'document' },
    tax_due: { type: 'text', value: '$612.40', confidence: 0.93, source: 'document' },
    property_address: { type: 'text', value: null, confidence: 0, source: 'document' },
    tax_year: { type: 'text', value: null, confidence: 0, source: 'document' },
  }, 0.00016);
  r = await fn.handler(postEvent({ action: 'extract', text: TAX_TEXT, preset: 'tax-bill' }));
  let b = JSON.parse(r.body);
  check('extract text -> 200 ok', r.statusCode === 200 && b.status === 'ok' && b.preset === 'tax-bill', r.body.slice(0, 200));
  check('extract: posts to /api/alpha/extractions (not chat)', fetchCalls.length === 1 && fetchCalls[0].url === EXTRACT_URL, fetchCalls.map((c) => c.url));
  check('extract: body has scaledown/extract + state text + fields map', (() => {
    const sent = JSON.parse(fetchCalls[0].opts.body);
    return sent.model === 'scaledown/extract'
      && sent.state === TAX_TEXT
      && sent.assets === undefined
      && sent.fields.parcel_number && sent.fields.parcel_number.type === 'text'
      && typeof sent.fields.parcel_number.instructions === 'string'
      && Object.keys(sent.fields).length === 6;
  })());
  check('extract: fields mapped with printed-string values', b.fields.parcel_number && b.fields.parcel_number.value === '12345-67-8901'
    && b.fields.owner_name.value === 'Latoya Lender'
    && b.fields.assessed_value.value === '$85,500'
    && b.fields.tax_due.value === '$612.40', b.fields);
  check('extract: confidence + source kept', b.fields.parcel_number.confidence === 0.97 && b.fields.parcel_number.source === 'document', b.fields.parcel_number);
  check('extract: null values land in missing, never invented', Array.isArray(b.missing) && b.missing.indexOf('property_address') !== -1 && b.missing.indexOf('tax_year') !== -1 && !b.fields.property_address && !b.fields.tax_year, b.missing);
  check('extract: verbatim cost $0.00016', b.cost_usd === 0.00016, b.cost_usd);
  check('extract: truncated false', b.truncated === false, b.truncated);

  // --- handler: extract on an image (tax-bill photo) ---
  fetchCalls = [];
  fetchImpl = async () => extractOk({
    parcel_number: { type: 'text', value: '12345-67-8901', confidence: 0.9, source: 'document' },
  }, 0.00008);
  r = await fn.handler(postEvent({ action: 'extract', images: [IMG], preset: 'tax-bill' }));
  b = JSON.parse(r.body);
  check('extract image -> 200 ok', r.statusCode === 200 && b.status === 'ok', r.statusCode);
  check('extract image: body carries one image asset + state doc', (() => {
    const sent = JSON.parse(fetchCalls[0].opts.body);
    return sent.state === 'doc'
      && sent.assets && sent.assets.doc
      && sent.assets.doc.type === 'image' && sent.assets.doc.format === 'jpeg'
      && sent.assets.doc.data_base64 === IMG_B64;
  })());

  // --- handler: custom field list + truncated flag ---
  fetchCalls = [];
  fetchImpl = async () => extractOk({
    roof_age: { type: 'text', value: '12 years', confidence: 0.88, source: 'document' },
  }, 0.00003, { truncated: true });
  r = await fn.handler(postEvent({
    action: 'extract', text: 'Roof age: 12 years.',
    fields: [{ name: 'roof_age', description: 'the age of the roof in years' }],
  }));
  b = JSON.parse(r.body);
  check('custom fields -> 200, preset custom', r.statusCode === 200 && b.preset === 'custom' && b.fields.roof_age.value === '12 years', r.body.slice(0, 160));
  check('custom fields: truncated flag passed through', b.truncated === true, b.truncated);

  // --- handler: 402 -> 402 no_credit; no answers -> 502 ---
  fetchImpl = async () => stubJson(402, { error: { message: 'insufficient credits' } });
  r = await fn.handler(postEvent({ action: 'extract', text: TAX_TEXT }));
  check('402 -> 402 no_credit', r.statusCode === 402 && JSON.parse(r.body).status === 'no_credit', r.statusCode);
  fetchImpl = async () => stubJson(200, { id: 'gen-dec-test', usage: { cost: 0.0001 } });
  r = await fn.handler(postEvent({ action: 'extract', text: TAX_TEXT }));
  check('no answers object -> 502', r.statusCode === 502, r.statusCode);

  // --- handler: presets + selftest ---
  fetchCalls = [];
  r = await fn.handler(postEvent({ action: 'presets' }));
  b = JSON.parse(r.body);
  check('presets -> 200, three presets', r.statusCode === 200 && b.presets && b.presets['tax-bill'] && b.presets.deed && b.presets.hud, r.statusCode);
  check('presets made no fetch call', fetchCalls.length === 0, fetchCalls.length);
  r = await fn.handler(postEvent({ action: 'explode' }));
  check('unknown action -> 400', r.statusCode === 400, r.statusCode);
  fetchCalls = [];
  r = await fn.handler(getEvent({ selftest: '1' }));
  b = JSON.parse(r.body);
  check('selftest -> 200, key configured, no fetch', r.statusCode === 200 && b.key_configured === true && fetchCalls.length === 0, r.body.slice(0, 160));
  r = await fn.handler(getEvent({}));
  check('GET without selftest -> 405', r.statusCode === 405, r.statusCode);

  console.log('cc-extract: ' + passed + ' passed, ' + failed + ' failed');
  if (failed) process.exitCode = 1;
}

main().catch((e) => { console.error(e); process.exitCode = 1; });
