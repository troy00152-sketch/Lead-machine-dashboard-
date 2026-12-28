'use strict';
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');

function makeMemStore(initial = {}) {
  const map = new Map(Object.entries(initial).map(([k, v]) => [k, JSON.stringify(v)]));
  return {
    async get(key, opts) {
      if (!map.has(key)) return null;
      const raw = map.get(key);
      if (opts && opts.type === 'json') return JSON.parse(raw);
      return raw;
    },
    async setJSON(key, val) { map.set(key, JSON.stringify(val)); },
    async set(key, val) { map.set(key, typeof val === 'string' ? val : JSON.stringify(val)); },
    async delete(key) { map.delete(key); },
    async list() { return { blobs: [...map.keys()].map((key) => ({ key })) }; },
    _raw: map,
  };
}

function makeCookie(secret, tier = 'admin') {
  const expiry = String(Math.floor(Date.now() / 1000) + 3600);
  if (tier === 'irish') {
    const sig = crypto.createHmac('sha256', secret).update(expiry + '.irish').digest('hex');
    return 'lm_irish=' + expiry + '.irish.' + sig;
  }
  const sig = crypto.createHmac('sha256', secret).update(expiry).digest('hex');
  return 'lm_auth=' + expiry + '.' + sig;
}

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log('PASS:', name);
  } catch (e) {
    failed++;
    console.error('FAIL:', name, '-', e && e.stack ? e.stack : e);
  }
}

async function main() {
  const SECRET = 'test-gate-secret-12345';
  const TICK_SECRET = 'test-tick-secret-67890';
  process.env.GATE_SECRET = SECRET;
  process.env.CC_TICK_SECRET = TICK_SECRET;

  const callApi = require(path.join(ROOT, 'netlify/functions/cc-call-api.js'));
  const telnyxLib = require(path.join(ROOT, 'netlify/functions/telnyx-lib.js'));

  const ADMIN_SIP = 'sip:ccvoiceconv@sip.telnyx.com';
  const IRISH_SIP = 'sip:ccvoiceirish@sip.telnyx.com';
  const IRISH_POOL = ['+12055550101', '+12055550102'];

  function setupCallApi(extraDialer = {}, extraConv = {}) {
    const createdCalls = [];
    const createdAgentLegs = [];
    const hungUpLegs = [];
    const dialerStore = makeMemStore(Object.assign({
      'voice-credential-conversations': { sipUri: ADMIN_SIP, username: 'ccvoiceconv' },
      'voice-credential-irish': { sipUri: IRISH_SIP, username: 'ccvoiceirish' },
      'irish-caller': { numbers: IRISH_POOL },
      'irish-access': { enabled: true },
      'thread-calls': { calls: {} },
    }, extraDialer));
    const convStore = makeMemStore(extraConv);
    callApi._test.setStores({ dialer: dialerStore, conversations: convStore });
    callApi._test.setVoiceLib({
      voiceConfig: () => ({ configured: true, missing: [] }),
      createCall: async (opts) => {
        createdCalls.push(opts);
        return { callControlId: 'v3:seller-' + createdCalls.length, from: opts.from };
      },
      createAgentLeg: async (opts) => {
        createdAgentLegs.push(opts);
        return { callControlId: 'v3:agent-' + createdAgentLegs.length };
      },
      bridge: async () => ({}),
      hangup: async (legId) => { hungUpLegs.push(legId); },
    });
    callApi._test.setTelnyxLib(telnyxLib);
    return { createdCalls, createdAgentLegs, hungUpLegs, dialerStore, convStore };
  }

  // ---- FIX 1: Caller ID / NEVER_PICK ----
  await test('Fix 1a: Admin explicit buyer caller ID (+19045611969) is accepted and dialed', async () => {
    const { createdCalls } = setupCallApi();
    const res = await callApi.handler({
      httpMethod: 'POST',
      headers: { cookie: makeCookie(SECRET, 'admin') },
      queryStringParameters: {},
      body: JSON.stringify({
        action: 'start',
        phone: '+19048590568',
        market: 'florida',
        from: '+19045611969',
        agentSipUri: ADMIN_SIP,
      }),
    });
    assert.strictEqual(res.statusCode, 200, res.body);
    assert.strictEqual(createdCalls.length, 1);
    assert.strictEqual(createdCalls[0].from, '+19045611969');
  });

  await test('Fix 1b: Admin blocked old 317 (+13177793263) auto-picks valid caller ID instead of 400', async () => {
    const { createdCalls } = setupCallApi();
    const res = await callApi.handler({
      httpMethod: 'POST',
      headers: { cookie: makeCookie(SECRET, 'admin') },
      queryStringParameters: {},
      body: JSON.stringify({
        action: 'start',
        phone: '+19048590568',
        market: 'carolina',
        from: '+13177793263',
        agentSipUri: ADMIN_SIP,
      }),
    });
    assert.strictEqual(res.statusCode, 200, res.body);
    assert.strictEqual(createdCalls.length, 1);
    assert.notStrictEqual(createdCalls[0].from, '+13177793263');
    assert.ok(createdCalls[0].from, 'should auto-pick a valid sender');
  });

  await test('Fix 1c: Admin thread with stale old 317 ourNumber auto-picks valid caller ID', async () => {
    const key = telnyxLib.phoneKey('+19048590568');
    const { createdCalls } = setupCallApi({}, {
      [key]: { phone: '+19048590568', ourNumber: '+13177793263', market: 'carolina', tags: [] },
    });
    const res = await callApi.handler({
      httpMethod: 'POST',
      headers: { cookie: makeCookie(SECRET, 'admin') },
      queryStringParameters: {},
      body: JSON.stringify({
        action: 'start',
        phone: '+19048590568',
        market: 'carolina',
        agentSipUri: ADMIN_SIP,
      }),
    });
    assert.strictEqual(res.statusCode, 200, res.body);
    assert.notStrictEqual(createdCalls[0].from, '+13177793263');
    assert.ok(createdCalls[0].from);
  });

  await test('Fix 1d: Irish valid assigned caller ID is accepted', async () => {
    const { createdCalls } = setupCallApi();
    const res = await callApi.handler({
      httpMethod: 'POST',
      headers: { cookie: makeCookie(SECRET, 'irish') },
      queryStringParameters: {},
      body: JSON.stringify({
        action: 'start',
        phone: '+12055551234',
        market: 'alabama',
        from: IRISH_POOL[0],
        agentSipUri: IRISH_SIP,
      }),
    });
    assert.strictEqual(res.statusCode, 200, res.body);
    assert.strictEqual(createdCalls[0].from, IRISH_POOL[0]);
  });

  await test('Fix 1e: Irish blocked old 317 auto-picks from Irish assigned pool instead of 400', async () => {
    const { createdCalls } = setupCallApi();
    const res = await callApi.handler({
      httpMethod: 'POST',
      headers: { cookie: makeCookie(SECRET, 'irish') },
      queryStringParameters: {},
      body: JSON.stringify({
        action: 'start',
        phone: '+12055551234',
        market: 'alabama',
        from: '+13177793263',
        agentSipUri: IRISH_SIP,
      }),
    });
    assert.strictEqual(res.statusCode, 200, res.body);
    assert.ok(IRISH_POOL.includes(createdCalls[0].from), 'must pick from Irish pool, got ' + createdCalls[0].from);
  });

  await test('Fix 1f: Irish unassigned foreign number still refused (scope lock intact)', async () => {
    setupCallApi();
    const res = await callApi.handler({
      httpMethod: 'POST',
      headers: { cookie: makeCookie(SECRET, 'irish') },
      queryStringParameters: {},
      body: JSON.stringify({
        action: 'start',
        phone: '+12055551234',
        market: 'alabama',
        from: '+12055559999',
        agentSipUri: IRISH_SIP,
      }),
    });
    assert.strictEqual(res.statusCode, 400, res.body);
  });

  // ---- FIX 2: Harmless hangup without callId ----
  await test('Fix 2a: Server hangup with no callId/agentLeg returns 200 noop (not 400)', async () => {
    const { hungUpLegs } = setupCallApi();
    const res = await callApi.handler({
      httpMethod: 'POST',
      headers: { cookie: makeCookie(SECRET, 'admin') },
      queryStringParameters: {},
      body: JSON.stringify({ action: 'hangup' }),
    });
    assert.strictEqual(res.statusCode, 200, res.body);
    const data = JSON.parse(res.body);
    assert.strictEqual(data.ok, true);
    assert.strictEqual(data.noop, true);
    assert.strictEqual(hungUpLegs.length, 0);
  });

  await test('Fix 2b: Server hangup with real callId still hangs up legs', async () => {
    const { hungUpLegs } = setupCallApi({
      'thread-calls': {
        calls: {
          'v3:s1': { sellerLeg: 'v3:s1', agentLeg: 'v3:a1', status: 'bridged', phone: '+19048590568', key: '9048590568' },
        },
      },
    });
    const res = await callApi.handler({
      httpMethod: 'POST',
      headers: { cookie: makeCookie(SECRET, 'admin') },
      queryStringParameters: {},
      body: JSON.stringify({ action: 'hangup', callId: 'v3:s1' }),
    });
    assert.strictEqual(res.statusCode, 200, res.body);
    assert.deepStrictEqual(hungUpLegs.sort(), ['v3:a1', 'v3:s1']);
  });

  // ---- FIX 3: 409 presence-stale -> fresh heartbeat -> retry succeeds ----
  await test('Fix 3a: Stale presence returns 409, fresh presence heartbeat allows immediate retry to succeed (200)', async () => {
    const { createdCalls } = setupCallApi({
      'voice-presence': {
        byUri: { [ADMIN_SIP]: { at: Date.now() - 60000, rtcLive: false, surface: 'conversations' } },
      },
    });
    const startEv = {
      httpMethod: 'POST',
      headers: { cookie: makeCookie(SECRET, 'admin') },
      queryStringParameters: {},
      body: JSON.stringify({ action: 'start', phone: '+19048590568', market: 'florida', from: '+19045611969', agentSipUri: ADMIN_SIP }),
    };
    const r1 = await callApi.handler(startEv);
    assert.strictEqual(r1.statusCode, 409, r1.body);
    assert.strictEqual(JSON.parse(r1.body).reason, 'presence-stale');
    assert.strictEqual(createdCalls.length, 0);

    const hb = await callApi.handler({
      httpMethod: 'POST',
      headers: { cookie: makeCookie(SECRET, 'admin'), 'user-agent': 'Safari/605.1.15' },
      queryStringParameters: { action: 'presence' },
      body: JSON.stringify({ surface: 'conversations', sipUri: ADMIN_SIP, rtcLive: true }),
    });
    assert.strictEqual(hb.statusCode, 200, hb.body);

    const r2 = await callApi.handler(startEv);
    assert.strictEqual(r2.statusCode, 200, r2.body);
    assert.strictEqual(createdCalls.length, 1);
  });

  callApi._test.reset();

  // ---- FIX 4: Scheduled cc-inbound-sweep & cc-watch auth ----
  await test('Fix 4a: cc-watch accepts Netlify scheduler next_run body (no x-nf-event header) and base64 body, rejects unauth HTTP', async () => {
    const watchLib = require(path.join(ROOT, 'netlify/functions/cc-watch-lib.js'));
    const origScan = watchLib.scanAll;
    watchLib.scanAll = async () => ({ checked: 5, newFlags: 0 });
    try {
      const ccWatch = require(path.join(ROOT, 'netlify/functions/cc-watch.js'));
      // 1. Production Netlify scheduler shape (next_run only, no x-nf-event)
      const r1 = await ccWatch.handler({
        httpMethod: 'POST',
        headers: { 'user-agent': 'Netlify Functions Scheduler' },
        body: JSON.stringify({ next_run: '2026-12-28T22:05:00Z' }),
      });
      assert.strictEqual(r1.statusCode, 200, r1.body);

      // 2. Base64-encoded next_run body
      const r2 = await ccWatch.handler({
        httpMethod: 'POST',
        headers: {},
        isBase64Encoded: true,
        body: Buffer.from(JSON.stringify({ next_run: '2026-12-28T22:06:00Z' })).toString('base64'),
      });
      assert.strictEqual(r2.statusCode, 200, r2.body);

      // 3. Direct unauthenticated HTTP -> still 401!
      const r3 = await ccWatch.handler({
        httpMethod: 'POST',
        headers: {},
        body: '{}',
      });
      assert.strictEqual(r3.statusCode, 401, r3.body);

      // 4. Direct HTTP with CC_TICK_SECRET -> 200
      const r4 = await ccWatch.handler({
        httpMethod: 'POST',
        headers: { 'X-CC-Tick-Secret': TICK_SECRET },
        body: '{}',
      });
      assert.strictEqual(r4.statusCode, 200, r4.body);

      // 5. Missing CC_TICK_SECRET -> 503 fail closed
      delete process.env.CC_TICK_SECRET;
      const r5 = await ccWatch.handler({
        httpMethod: 'POST',
        headers: {},
        body: JSON.stringify({ next_run: '2026-12-28T22:07:00Z' }),
      });
      assert.strictEqual(r5.statusCode, 503, r5.body);
      process.env.CC_TICK_SECRET = TICK_SECRET;
    } finally {
      watchLib.scanAll = origScan;
    }
  });

  await test('Fix 4b: cc-inbound-sweep accepts Netlify scheduler next_run body (no x-nf-event) and rejects unauth HTTP (401)', async () => {
    const sweepMod = require(path.join(ROOT, 'netlify/functions/cc-inbound-sweep.js'));
    // Unauthenticated direct HTTP -> 401
    const rUnauth = await sweepMod.handler({
      httpMethod: 'POST',
      headers: {},
      body: '{}',
    });
    assert.strictEqual(rUnauth.statusCode, 401, rUnauth.body);

    // Production Netlify scheduler shape -> passes auth (does NOT return 401)
    const rSched = await sweepMod.handler({
      httpMethod: 'POST',
      headers: { 'user-agent': 'Netlify Functions Scheduler' },
      body: JSON.stringify({ next_run: '2026-12-28T22:05:00Z' }),
    });
    assert.notStrictEqual(rSched.statusCode, 401, 'scheduler must not get 401, got: ' + rSched.body);

    // Base64-encoded next_run body -> passes auth (does NOT return 401)
    const rB64 = await sweepMod.handler({
      httpMethod: 'POST',
      headers: {},
      isBase64Encoded: true,
      body: Buffer.from(JSON.stringify({ next_run: '2026-12-28T22:06:00Z' })).toString('base64'),
    });
    assert.notStrictEqual(rB64.statusCode, 401, 'base64 scheduler must not get 401, got: ' + rB64.body);
  });

  // ---- FIX 2/3/5: Client HTML + gate.ts + sw.js structural & syntax checks ----
  await test('Fix 2/3/5a: conversations.html & dialer.html inline scripts parse cleanly and contain guards + 409 retry + manifest crossorigin', async () => {
    for (const file of ['conversations.html', 'dialer.html']) {
      const html = fs.readFileSync(path.join(ROOT, file), 'utf8');
      assert.ok(html.includes('<link rel="manifest" href="/manifest.webmanifest" crossorigin="use-credentials" />'), file + ' missing manifest crossorigin');
      assert.ok(html.includes("startErr.status === 409 || (startErr.data && startErr.data.reason === 'presence-stale')"), file + ' missing 409 retry');
      assert.ok(html.includes('if (hangupBody.callId || hangupBody.agentLeg)'), file + ' missing hangup guard');
      const unguarded = html.match(/if \(legId\) hangupBody\.agentLeg = legId;\n\s+try \{ await (?:callApi|manualCallApi)/g);
      assert.strictEqual(unguarded, null, file + ' still has unguarded hangup POST');
      // Syntax-check every inline <script> block
      const scripts = [...html.matchAll(/<script(?:\s+[^>]*)?>([\s\S]*?)<\/script>/gi)];
      assert.ok(scripts.length > 0, file + ' has no script blocks');
      for (let i = 0; i < scripts.length; i++) {
        const tag = scripts[i][0].slice(0, 120);
        if (/\bsrc\s*=/.test(tag)) continue;
        new Function(scripts[i][1]);
      }
    }
  });

  await test('Fix 5b: gate.ts allows /manifest.webmanifest and /assets/icons/ with noindex, and sw.js bumped to v12', async () => {
    const gate = fs.readFileSync(path.join(ROOT, 'netlify/edge-functions/gate.ts'), 'utf8');
    assert.ok(gate.includes('url.pathname === "/manifest.webmanifest"'));
    assert.ok(gate.includes('url.pathname.startsWith("/assets/icons/")'));
    const sw = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
    assert.ok(sw.includes("var CACHE_NAME = 'leadmachine-pwa-v12';"));
  });

  console.log('\nSUMMARY: passed=' + passed + ' failed=' + failed);
  if (failed > 0) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); });
