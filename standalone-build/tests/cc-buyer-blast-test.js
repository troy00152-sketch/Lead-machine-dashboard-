// cc-buyer-blast-test.js — Command Center buyer-blast send engine (F-6, Nov 30, 2026).
//
// Buyer blasts existed ONLY in HighLevel (bodies browser-only, endpoint
// 403s) — nothing to rewire. This is the CC-native build:
// cc-buyer-blast.js sends buyer SMS via telnyx-lib (the workflow
// engine's send path) and buyer email via Mailgun, with the buyer rules
// hard-wired: buyers reach Troy direct on (203) 565-7810 (never Google
// Voice, never Sam), assignment fee disclosed, MAO/LAO never printed,
// DND fail-closed, same buyer+deal blasted once, dry-run by default.
//
// Run: node cc-buyer-blast-test.js (exit non-zero on any failure)
// No live calls, no network: Telnyx + Mailgun are stubbed; the Blobs
// store is an in-memory fake. Dry-run mode never touches a provider.
'use strict';
const assert = require('assert');
const path = require('path');

const FN = path.join(__dirname, '..', '..', 'dashboard-src', 'netlify', 'functions');
const mod = require(path.join(FN, 'cc-buyer-blast.js'));
const { handle } = mod._test;

process.env.GATE_SECRET = 'test-secret';
const AUTH = { Authorization: 'Bearer test-secret' };
// Monday 2026-11-30, noon ET — inside the Mon–Sat 11:00–17:00 ET window.
const NOW = new Date('2026-11-30T17:00:00Z');
// Sunday 2026-11-29, noon ET — outside the window.
const SUNDAY = new Date('2026-11-29T17:00:00Z');

let passed = 0;
let failed = 0;
const failures = [];
async function check(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log('  PASS ' + name);
  } catch (e) {
    failed += 1;
    failures.push(name + ': ' + e.message);
    console.log('  FAIL ' + name + ' — ' + e.message);
  }
}

// ---- in-memory Blobs store fake ----
function makeStore() {
  const map = new Map();
  return {
    _map: map,
    async list({ prefix }) {
      const blobs = [];
      for (const key of map.keys()) if (key.startsWith(prefix)) blobs.push({ key });
      return { blobs };
    },
    async get(key, opts) {
      if (!map.has(key)) throw new Error('not found');
      return map.get(key);
    },
    async setJSON(key, val) { map.set(key, val); },
  };
}
function event(method, body, qs) {
  return {
    httpMethod: method, headers: AUTH, body: typeof body === 'string' ? body : JSON.stringify(body || {}),
    queryStringParameters: qs || {},
  };
}
function testEnv(over = {}) {
  return {
    mode: 'test', mailgunKey: '', mailgunDomain: 'mail.directpropertybuyersllc.com',
    mailgunBase: 'https://api.mailgun.net/v3', telnyxKey: '',
    dailyCap: 300, runCap: 100, ...over,
  };
}
function call(body, env, store, extra = {}) {
  return handle(event('POST', body), { env, store, now: () => NOW, ...extra });
}
function bodyOf(res) { return JSON.parse(res.body); }

const DEAL = {
  address: '123 Test St', city: 'Greenville', state: 'NC', zip: '27858',
  price: 80000, arv: 145000, mao: 60000, lao: 42000, assignmentFee: 5000,
  beds: 3, baths: 1, sqft: 1100, propType: 'Single Family',
  notes: 'Needs roof, vacant.', market: 'carolina',
  roomLink: 'https://leadmachineapp.com/room.html?token=abc123',
};
function baseBlast(over = {}) {
  return { action: 'send', confirm: true, channel: 'sms', deal: { ...DEAL }, buyers: [goodBuyer()], ...over };
}
// Buyer-match-shaped buyers.
function goodBuyer(over = {}) {
  return {
    name: 'John Sherby', score: 88, avgPurchase: 120000,
    phones: [{ phone: '3175550142', type: 'Mobi', dnc: false }],
    emails: ['john@example.com'], ...over,
  };
}
const dncBuyer = () => goodBuyer({ name: 'DNC Buyer', phones: [{ phone: '3175550143', type: 'Mobi', dnc: true }] });
const unknownDncBuyer = () => goodBuyer({ name: 'Unknown DNC', phones: [{ phone: '3175550144', type: 'Mobi' }] });
const landlineBuyer = () => goodBuyer({ name: 'Landline Only', phones: [{ phone: '3175550145', type: 'Land', dnc: false }] });
const noPhoneBuyer = () => goodBuyer({ name: 'No Phone', phones: [], emails: ['nophone@example.com'] });
const buyerDnd = () => goodBuyer({ name: 'Buyer DND', dnd: true, phones: [{ phone: '3175550146', type: 'Mobi', dnc: false }] });
const emailOkBuyer = () => ({ name: 'Email Buyer', phones: [], emails: ['buyer@example.com'], emailDnd: false });
const emailUnknownBuyer = () => ({ name: 'Email Unknown', phones: [], emails: ['eu@example.com'] });
const emailDndBuyer = () => ({ name: 'Email Opted Out', phones: [], emails: ['ed@example.com'], emailDnd: true });

function smsStub() {
  const calls = [];
  return {
    calls,
    sendSms: async ({ to, body, market }) => {
      calls.push({ to, body, market });
      return { id: 'sm-test-' + calls.length, from: '+12525387760', to, body };
    },
  };
}
function mailgunStub() {
  const calls = [];
  return {
    calls,
    postImpl: async (url, { headers, body }) => {
      calls.push({ url, headers, body });
      return { status: 200, text: JSON.stringify({ id: '<abc123@mail.directpropertybuyersllc.com>', message: 'Queued.' }) };
    },
  };
}

(async () => {
  await check('SMS render: deal shape — address, asking, ARV, disclosed fee, buyers-only callback; no GV, no home address, no MAO/LAO', async () => {
    const msg = mod._test.renderSmsBlast(DEAL);
    assert.match(msg, /OFF-MARKET DEAL: 123 Test St, Greenville NC 27858/);
    assert.match(msg, /3bd\/1ba\/1,100 sqft/);
    assert.match(msg, /Asking \$80,000/);
    assert.match(msg, /ARV \$145,000/);
    assert.match(msg, /Assignment fee \$5,000 \(disclosed\)/);
    assert.match(msg, /Needs roof, vacant\./);
    assert.match(msg, /room\.html\?token=abc123/);
    assert.match(msg, /Reply INTERESTED or call Troy direct \(203\) 565-7810/);
    assert.match(msg, /Direct Property Buyers/);
    assert.doesNotMatch(msg, /\(860\) 452-6497/); // Google Voice is sellers only
    assert.doesNotMatch(msg, /208 Burgundy Hill/);
    assert.doesNotMatch(msg, /06705/);
    assert.doesNotMatch(msg, /MAO/);
    assert.doesNotMatch(msg, /LAO/);
    assert.doesNotMatch(msg, /\$60,000/); // MAO figure never printed
    assert.doesNotMatch(msg, /\$42,000/); // LAO figure never printed
  });

  await check('SMS render throws without assignmentFee / address / positive price — a fee is never invented', async () => {
    assert.throws(() => mod._test.renderSmsBlast({ ...DEAL, assignmentFee: undefined }), /assignmentFee/);
    assert.throws(() => mod._test.renderSmsBlast({ ...DEAL, assignmentFee: 0 }), /assignmentFee/);
    assert.throws(() => mod._test.renderSmsBlast({ ...DEAL, address: '' }), /address/);
    assert.throws(() => mod._test.renderSmsBlast({ ...DEAL, price: 0 }), /price/);
  });

  await check('email render: subject, fee disclosed, buyers callback, greets by first name; no GV, no MAO/LAO, no home address', async () => {
    const r = mod._test.renderEmailBlast(DEAL, goodBuyer());
    assert.strictEqual(r.subject, 'Off-market deal: 123 Test St — Asking $80,000');
    assert.match(r.text, /Hi John,/);
    assert.match(r.text, /Asking price: \$80,000/);
    assert.match(r.text, /After-repair value \(ARV\): \$145,000/);
    assert.match(r.text, /Assignment fee: \$5,000 — disclosed, paid by the buyer at closing\./);
    assert.match(r.text, /call Troy direct at \(203\) 565-7810/);
    assert.match(r.text, /disclosed here, never hidden/);
    assert.doesNotMatch(r.text, /\(860\) 452-6497/);
    assert.doesNotMatch(r.text, /208 Burgundy Hill/);
    assert.doesNotMatch(r.text, /MAO/);
    assert.doesNotMatch(r.text, /\$60,000/);
    assert.doesNotMatch(r.text, /\$42,000/);
    assert.match(r.html, /\$5,000/);
    assert.doesNotMatch(r.html, /\(860\) 452-6497/);
    assert.doesNotMatch(r.html, /208 Burgundy Hill/);
  });

  await check('recipient build from buyer-match output: only confirmed-mobile non-DNC selected; rest skipped with honest codes', async () => {
    const store = makeStore();
    const res = await call(baseBlast({
      buyers: [goodBuyer(), dncBuyer(), unknownDncBuyer(), landlineBuyer(), noPhoneBuyer(), buyerDnd()],
    }), testEnv(), store);
    const b = bodyOf(res);
    assert.strictEqual(res.statusCode, 200);
    assert.strictEqual(b.testMode, true);
    assert.strictEqual(b.sent.length, 1);
    assert.strictEqual(b.sent[0].buyer, 'John Sherby');
    assert.strictEqual(b.sent[0].to, '+13175550142');
    assert.strictEqual(b.skipped.length, 5);
    const byName = {};
    for (const s of b.skipped) byName[s.buyer] = s.code;
    assert.strictEqual(byName['DNC Buyer'], 'dnc_flagged');
    assert.strictEqual(byName['Unknown DNC'], 'dnd_unknown');
    assert.strictEqual(byName['Landline Only'], 'not_textable');
    assert.strictEqual(byName['No Phone'], 'not_textable');
    assert.strictEqual(byName['Buyer DND'], 'opted_out');
  });

  await check('dry-run sends nothing: no Telnyx call, no Mailgun call, run logged, NO dedupe record written', async () => {
    const store = makeStore();
    const tel = smsStub();
    const mg = mailgunStub();
    const res = await call(baseBlast({ channel: 'both', buyers: [goodBuyer({ emailDnd: false })] }),
      testEnv(), store, { sendSms: tel.sendSms, postImpl: mg.postImpl });
    const b = bodyOf(res);
    assert.strictEqual(b.testMode, true);
    assert.strictEqual(b.sent.length, 2); // 1 sms + 1 email planned
    assert.strictEqual(tel.calls.length, 0);
    assert.strictEqual(mg.calls.length, 0);
    const keys = [...store._map.keys()];
    assert.ok(keys.some((k) => k.startsWith('runs/')), 'run record logged');
    assert.strictEqual(keys.filter((k) => k.startsWith('sent/')).length, 0, 'dry-run writes no dedupe record');
    assert.strictEqual(keys.filter((k) => k.startsWith('counter-')).length, 0, 'dry-run touches no counter');
  });

  await check('dry-run preview does NOT block the later live fire of the same blast', async () => {
    const store = makeStore();
    const tel = smsStub();
    const liveEnv = testEnv({ mode: 'live', telnyxKey: 'key-test' });
    const dry = await call(baseBlast(), testEnv(), store, { sendSms: tel.sendSms });
    assert.strictEqual(bodyOf(dry).sent.length, 1);
    assert.strictEqual(tel.calls.length, 0);
    const live = await call(baseBlast(), liveEnv, store, { sendSms: tel.sendSms });
    const b = bodyOf(live);
    assert.strictEqual(b.testMode, false);
    assert.strictEqual(b.sent.length, 1);
    assert.strictEqual(b.sent[0].status, 'sent');
    assert.strictEqual(tel.calls.length, 1);
  });

  await check('dedupe: same buyer + same deal live twice -> second run refused duplicate_send, no second Telnyx call', async () => {
    const store = makeStore();
    const tel = smsStub();
    const liveEnv = testEnv({ mode: 'live', telnyxKey: 'key-test' });
    const first = await call(baseBlast(), liveEnv, store, { sendSms: tel.sendSms });
    assert.strictEqual(bodyOf(first).sent.length, 1);
    const second = await call(baseBlast(), liveEnv, store, { sendSms: tel.sendSms });
    const b = bodyOf(second);
    assert.strictEqual(b.sent.length, 0);
    assert.strictEqual(b.skipped.length, 1);
    assert.strictEqual(b.skipped[0].code, 'duplicate_send');
    assert.strictEqual(tel.calls.length, 1);
  });

  await check('dedupe in-run: same buyer listed twice -> blasted once, second duplicate_in_run', async () => {
    const store = makeStore();
    const tel = smsStub();
    const liveEnv = testEnv({ mode: 'live', telnyxKey: 'key-test' });
    const res = await call(baseBlast({ buyers: [goodBuyer(), goodBuyer()] }), liveEnv, store, { sendSms: tel.sendSms });
    const b = bodyOf(res);
    assert.strictEqual(b.sent.length, 1);
    assert.strictEqual(b.skipped.length, 1);
    assert.strictEqual(b.skipped[0].code, 'duplicate_in_run');
    assert.strictEqual(tel.calls.length, 1);
  });

  await check('live SMS with stub: Telnyx called with E.164 to, exact body, carolina market; id + counter logged', async () => {
    const store = makeStore();
    const tel = smsStub();
    const res = await call(baseBlast(), testEnv({ mode: 'live', telnyxKey: 'key-test' }), store, { sendSms: tel.sendSms });
    const b = bodyOf(res);
    assert.strictEqual(b.testMode, false);
    assert.strictEqual(b.sent.length, 1);
    assert.strictEqual(b.sent[0].messageId, 'sm-test-1');
    assert.strictEqual(b.sent[0].from, '+12525387760');
    assert.strictEqual(tel.calls.length, 1);
    assert.strictEqual(tel.calls[0].to, '+13175550142');
    assert.strictEqual(tel.calls[0].market, 'carolina');
    assert.match(tel.calls[0].body, /Assignment fee \$5,000 \(disclosed\)/);
    assert.match(tel.calls[0].body, /\(203\) 565-7810/);
    assert.doesNotMatch(tel.calls[0].body, /\(860\) 452-6497/);
    const counter = store._map.get('counter-2026-11-30-carolina.json');
    assert.strictEqual(counter.sms, 1);
    assert.strictEqual(b.sentToday.sms, 1);
  });

  await check('live SMS without TELNYX_API_KEY -> 503, Telnyx never called', async () => {
    const store = makeStore();
    const tel = smsStub();
    const res = await call(baseBlast(), testEnv({ mode: 'live', telnyxKey: '' }), store, { sendSms: tel.sendSms });
    assert.strictEqual(res.statusCode, 503);
    assert.match(bodyOf(res).error, /TELNYX_API_KEY is not configured/);
    assert.strictEqual(tel.calls.length, 0);
    assert.strictEqual(store._map.size, 0);
  });

  await check('live SMS to a market with an empty sender pool (kansascity) -> 503 no sender numbers, nothing sent', async () => {
    const store = makeStore();
    const tel = smsStub();
    // Dec 1, 2026: the Indianapolis pool was filled with the five
    // 317s (Order 7af2799e) — Kansas City's pool is still empty.
    const deal = { ...DEAL, market: 'kansascity', city: 'Kansas City', state: 'MO', zip: '64109' };
    const res = await call(baseBlast({ deal }), testEnv({ mode: 'live', telnyxKey: 'key-test' }), store, { sendSms: tel.sendSms });
    assert.strictEqual(res.statusCode, 503);
    assert.match(bodyOf(res).error, /No sender numbers configured for market "kansascity"/);
    assert.strictEqual(tel.calls.length, 0);
  });

  await check('SMS market with no Telnyx pool (jacksonville) -> 409 market_unsupported, even in dry-run', async () => {
    const store = makeStore();
    const deal = { ...DEAL, market: 'jacksonville', city: 'Jacksonville', state: 'FL', zip: '32207' };
    const res = await call(baseBlast({ deal }), testEnv(), store);
    assert.strictEqual(res.statusCode, 409);
    assert.strictEqual(bodyOf(res).code, 'market_unsupported');
    assert.strictEqual(store._map.size, 0);
  });

  await check('live email without MAILGUN_API_KEY -> 503 MAILGUN_API_KEY missing, Mailgun never called, nothing logged as sent', async () => {
    const store = makeStore();
    const mg = mailgunStub();
    const res = await call(baseBlast({ channel: 'email', buyers: [emailOkBuyer()] }),
      testEnv({ mode: 'live', mailgunKey: '' }), store, { postImpl: mg.postImpl });
    assert.strictEqual(res.statusCode, 503);
    assert.match(bodyOf(res).error, /MAILGUN_API_KEY missing/);
    assert.strictEqual(mg.calls.length, 0);
    assert.strictEqual(store._map.size, 0);
  });

  await check('live email with key: Mailgun called with right from/to/subject/tag, fee in body, no GV; id logged', async () => {
    const store = makeStore();
    const mg = mailgunStub();
    const res = await call(baseBlast({ channel: 'email', buyers: [emailOkBuyer()] }),
      testEnv({ mode: 'live', mailgunKey: 'key-test123' }), store, { postImpl: mg.postImpl });
    const b = bodyOf(res);
    assert.strictEqual(b.testMode, false);
    assert.strictEqual(b.sent.length, 1);
    assert.strictEqual(b.sent[0].messageId, '<abc123@mail.directpropertybuyersllc.com>');
    assert.strictEqual(mg.calls.length, 1);
    assert.strictEqual(mg.calls[0].url, 'https://api.mailgun.net/v3/mail.directpropertybuyersllc.com/messages');
    assert.match(mg.calls[0].headers.Authorization, /^Basic /);
    const params = new URLSearchParams(mg.calls[0].body);
    assert.strictEqual(params.get('from'), 'Direct Property Buyers <offers@mail.directpropertybuyersllc.com>');
    assert.strictEqual(params.get('to'), 'buyer@example.com');
    assert.strictEqual(params.get('subject'), 'Off-market deal: 123 Test St — Asking $80,000');
    assert.strictEqual(params.get('o:tag'), 'buyer-blast');
    assert.match(params.get('text'), /Assignment fee: \$5,000 — disclosed/);
    assert.match(params.get('text'), /\(203\) 565-7810/);
    assert.doesNotMatch(params.get('text'), /\(860\) 452-6497/);
    assert.doesNotMatch(params.get('text'), /MAO/);
    const counter = store._map.get('counter-2026-11-30-carolina.json');
    assert.strictEqual(counter.email, 1);
  });

  await check('email eligibility is fail-closed: emailDnd false eligible, unknown skipped, true skipped', async () => {
    const store = makeStore();
    const res = await call(baseBlast({
      channel: 'email', buyers: [emailOkBuyer(), emailUnknownBuyer(), emailDndBuyer()],
    }), testEnv(), store);
    const b = bodyOf(res);
    assert.strictEqual(b.sent.length, 1);
    assert.strictEqual(b.sent[0].buyer, 'Email Buyer');
    assert.strictEqual(b.skipped.length, 2);
    const byName = {};
    for (const s of b.skipped) byName[s.buyer] = s.code;
    assert.strictEqual(byName['Email Unknown'], 'dnd_unknown');
    assert.strictEqual(byName['Email Opted Out'], 'opted_out');
  });

  await check('channel both: one buyer with mobile + cleared email gets 1 SMS + 1 email, two dedupe records', async () => {
    const store = makeStore();
    const tel = smsStub();
    const mg = mailgunStub();
    const res = await call(baseBlast({ channel: 'both', buyers: [goodBuyer({ emailDnd: false })] }),
      testEnv({ mode: 'live', telnyxKey: 'key-test', mailgunKey: 'key-test123' }), store,
      { sendSms: tel.sendSms, postImpl: mg.postImpl });
    const b = bodyOf(res);
    assert.strictEqual(b.sent.length, 2);
    assert.strictEqual(tel.calls.length, 1);
    assert.strictEqual(mg.calls.length, 1);
    assert.strictEqual([...store._map.keys()].filter((k) => k.startsWith('sent/')).length, 2);
  });

  await check('per-run cap: 3 eligible, runCap 2 -> 402 batch_over_cap, nothing logged, nothing sent', async () => {
    const store = makeStore();
    const tel = smsStub();
    const buyers = [
      goodBuyer(),
      goodBuyer({ name: 'Buyer Two', phones: [{ phone: '3175550201', type: 'Mobi', dnc: false }] }),
      goodBuyer({ name: 'Buyer Three', phones: [{ phone: '3175550202', type: 'Mobi', dnc: false }] }),
    ];
    const res = await call(baseBlast({ buyers }),
      testEnv({ mode: 'live', telnyxKey: 'key-test', runCap: 2 }), store, { sendSms: tel.sendSms });
    assert.strictEqual(res.statusCode, 402);
    assert.strictEqual(bodyOf(res).code, 'batch_over_cap');
    assert.strictEqual(tel.calls.length, 0);
    assert.strictEqual(store._map.size, 0);
  });

  await check('daily cap: 299 live SMS today, cap 300 -> first of 2 planned sends, second refused daily_cap_reached', async () => {
    const store = makeStore();
    store._map.set('counter-2026-11-30-carolina.json', { date: '2026-11-30', market: 'carolina', sms: 299, email: 0 });
    const tel = smsStub();
    const buyers = [
      goodBuyer(),
      goodBuyer({ name: 'Buyer Two', phones: [{ phone: '3175550201', type: 'Mobi', dnc: false }] }),
    ];
    const res = await call(baseBlast({ buyers }),
      testEnv({ mode: 'live', telnyxKey: 'key-test' }), store, { sendSms: tel.sendSms });
    const b = bodyOf(res);
    assert.strictEqual(b.sent.length, 1);
    assert.strictEqual(b.failed.length, 1);
    assert.strictEqual(b.failed[0].code, 'daily_cap_reached');
    assert.strictEqual(tel.calls.length, 1);
    assert.strictEqual(store._map.get('counter-2026-11-30-carolina.json').sms, 300);
  });

  await check('send window: live on Sunday -> 409 window_closed, nothing sent; dry-run Sunday still plans with windowOpen false', async () => {
    const store = makeStore();
    const tel = smsStub();
    const liveRes = await handle(event('POST', baseBlast()), {
      env: testEnv({ mode: 'live', telnyxKey: 'key-test' }), store, now: () => SUNDAY, sendSms: tel.sendSms,
    });
    assert.strictEqual(liveRes.statusCode, 409);
    assert.strictEqual(bodyOf(liveRes).code, 'window_closed');
    assert.strictEqual(tel.calls.length, 0);
    const dryRes = await handle(event('POST', baseBlast()), {
      env: testEnv(), store, now: () => SUNDAY, sendSms: tel.sendSms,
    });
    const b = bodyOf(dryRes);
    assert.strictEqual(b.windowOpen, false);
    assert.strictEqual(b.sent.length, 1);
    assert.strictEqual(tel.calls.length, 0);
  });

  await check('confirm:false -> 400, nothing logged; no admin auth -> 401, nothing logged', async () => {
    const store = makeStore();
    const res = await call({ ...baseBlast(), confirm: false }, testEnv(), store);
    assert.strictEqual(res.statusCode, 400);
    assert.strictEqual(store._map.size, 0);
    const noAuth = await handle({
      httpMethod: 'POST', headers: {}, body: JSON.stringify(baseBlast()), queryStringParameters: {},
    }, { env: testEnv(), store, now: () => NOW });
    assert.strictEqual(noAuth.statusCode, 401);
    assert.strictEqual(store._map.size, 0);
  });

  await check('deal validation: missing assignmentFee -> 400 (never invented); missing address -> 400; no buyers -> 400', async () => {
    const store = makeStore();
    const noFee = await call(baseBlast({ deal: { ...DEAL, assignmentFee: undefined } }), testEnv(), store);
    assert.strictEqual(noFee.statusCode, 400);
    assert.match(bodyOf(noFee).error, /assignmentFee/);
    const noAddr = await call(baseBlast({ deal: { ...DEAL, address: '' } }), testEnv(), store);
    assert.strictEqual(noAddr.statusCode, 400);
    const noBuyers = await call(baseBlast({ buyers: [] }), testEnv(), store);
    assert.strictEqual(noBuyers.statusCode, 400);
    assert.strictEqual(store._map.size, 0);
  });

  await check('request body can NEVER flip test -> live: body mode live with env test -> still dry-run, Telnyx never called', async () => {
    const store = makeStore();
    const tel = smsStub();
    const res = await call({ ...baseBlast(), mode: 'live' }, testEnv(), store, { sendSms: tel.sendSms });
    const b = bodyOf(res);
    assert.strictEqual(b.testMode, true);
    assert.strictEqual(b.mode, 'test');
    assert.strictEqual(tel.calls.length, 0);
  });

  await check('status: test mode, keys unset, carolina pool 5 / indianapolis pool 5, buyers-only callback', async () => {
    const store = makeStore();
    const res = await handle(event('GET', '', { action: 'status', market: 'carolina' }),
      { env: testEnv(), store, now: () => NOW });
    assert.strictEqual(res.statusCode, 200);
    const b = bodyOf(res);
    assert.strictEqual(b.mode, 'test');
    assert.strictEqual(b.mailgunKeySet, false);
    assert.strictEqual(b.mailgunConnected, false);
    assert.strictEqual(b.telnyxKeySet, false);
    assert.strictEqual(b.dailyCap, 300);
    assert.strictEqual(b.runCap, 100);
    assert.strictEqual(b.windowOpen, true);
    assert.strictEqual(b.marketsWithSenders.carolina, 5);
    // Dec 1, 2026: the Indianapolis pool was filled with the five
    // 317s (Order 7af2799e) — no longer 0.
    assert.strictEqual(b.marketsWithSenders.indianapolis, 5);
    assert.strictEqual(b.buyerCallback, '(203) 565-7810');
    assert.strictEqual(b.sender, 'Direct Property Buyers <offers@mail.directpropertybuyersllc.com>');
    assert.deepStrictEqual(b.sentToday, { sms: 0, email: 0 });
  });

  console.log(`\ncc-buyer-blast-test: ${passed} passed, ${failed} failed`);
  if (failed) {
    console.log('Failures:\n' + failures.map((f) => '  - ' + f).join('\n'));
    process.exit(1);
  }
})().catch((e) => {
  console.error('Harness error:', e);
  process.exit(1);
});
