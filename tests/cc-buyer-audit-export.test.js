// tests/cc-buyer-audit-export.test.js
// Synthetic-only suite for netlify/functions/cc-buyer-audit-export.js.
// Run: node tests/cc-buyer-audit-export.test.js
// An ephemeral Ed25519 keypair is generated in-run, injected as the pin
// of a synthetic handler instance, and discarded with the process. No
// private key is committed, logged, or stored in the fixture. The
// shipped handler (empty pins, environment window, no stores) is also
// exercised directly for its default-closed behavior.
'use strict';

const assert = require('assert');
const crypto = require('crypto');
const ep = require('../netlify/functions/cc-buyer-audit-export.js');
const fx = require('./fixtures/cc-buyer-audit-export.synthetic.json');

let passed = 0;
let failed = 0;
const failures = [];
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log('PASS ' + name);
  } catch (err) {
    failed++;
    failures.push(name + ': ' + (err && err.message));
    console.log('FAIL ' + name + ' -- ' + (err && err.message));
  }
}
const sha256 = (b) => crypto.createHash('sha256').update(b).digest();
const b64u = (b) => Buffer.from(b).toString('base64url');

// ---- frozen vectors -------------------------------------------------
function vectorFields(maxVersions) {
  const f = fx.canonical_vector.fields;
  const out = { ...f };
  out.kid = Buffer.from(f.kid_hex, 'hex');
  out.window_id = Buffer.from(f.window_id_hex, 'hex');
  out.run_nonce = Buffer.from(f.run_nonce_hex, 'hex');
  out.merkle_root = Buffer.from(f.merkle_root_hex, 'hex');
  out.ephemeral_key_commitment = Buffer.from(f.ephemeral_key_commitment_hex, 'hex');
  for (const ch of ['phone', 'email']) {
    for (const b of ['E', 'Q', 'T', 'P']) out['band_counts.' + ch + '.' + b] = f.band_counts[ch][b];
  }
  if (maxVersions) {
    for (const k of ['registry_version', 'classifier_version', 'normalization_version',
      'flag_band_version', 'allowlist_version', 'suppression_version']) out[k] = 'a'.repeat(64);
  }
  return out;
}

// ---- synthetic instance ---------------------------------------------
const NOW = 1767225750;
const WINDOW_ID = Buffer.alloc(16, 0x22);
const EPHEMERAL = Buffer.alloc(32, 0x07);
const GATE_SECRET = 'synthetic-gate-secret-for-tests-only';
const keypair = crypto.generateKeyPairSync('ed25519');
const spki = keypair.publicKey.export({ format: 'der', type: 'spki' });
const kidBytes = ep.kidBytesForSpki(spki);
const KID = b64u(kidBytes);
const PIN = {
  kid: KID,
  spki_base64url: b64u(spki),
  not_before: NOW - 3600,
  not_after: NOW + 3600,
  revoked: false,
};
const WINDOW = {
  enabled: true,
  window_id: b64u(WINDOW_ID),
  registry_epoch: 1,
  environment: 'production',
  starts_at: NOW - 600,
  expires_at: NOW + 1800,
  min_total_points: 1,
};

function digestFor(channel, normalized) {
  return crypto.createHmac('sha256', EPHEMERAL)
    .update(channel + ':' + normalized, 'ascii').digest();
}
// Registry set: 6 phone E, 5 email E, 1 phone Q (small-cell cases use
// record counts, not registry counts).
function registryEntries() {
  const entries = [];
  for (let i = 0; i < 6; i++) {
    entries.push({ channel: 'phone', band: 'E', digest: digestFor('phone', '555010200' + i) });
  }
  for (let i = 0; i < 5; i++) {
    entries.push({ channel: 'email', band: 'E', digest: digestFor('email', 'user' + i + '@example.com') });
  }
  entries.push({ channel: 'phone', band: 'Q', digest: digestFor('phone', '5550102999') });
  return entries;
}
function blobsFor(entries) {
  const sets = { phone: {}, email: {} };
  for (const ch of ['phone', 'email']) {
    for (const band of ['E', 'Q', 'T', 'P']) {
      const digests = entries.filter((e) => e.channel === ch && e.band === band)
        .map((e) => e.digest).sort(Buffer.compare);
      sets[ch][band] = digests.length ? b64u(Buffer.concat(digests)) : '';
    }
  }
  return sets;
}
function manifestFields(entries, overrides = {}) {
  const count = (ch, band) => entries.filter((e) => e.channel === ch && e.band === band).length;
  const fields = {
    manifest_version: 1,
    audience: 'cc-buyer-audit-export',
    environment: 'production',
    kid: kidBytes,
    window_id: WINDOW_ID,
    run_nonce: Buffer.alloc(16, 0x33),
    run_index: 1,
    issued_at: NOW - 60,
    expires_at: NOW + 240,
    registry_version: fx.expected_versions.registry_version,
    registry_epoch: 1,
    classifier_version: fx.expected_versions.classifier_version,
    normalization_version: fx.expected_versions.normalization_version,
    flag_band_version: fx.expected_versions.flag_band_version,
    allowlist_version: fx.expected_versions.allowlist_version,
    suppression_version: fx.expected_versions.suppression_version,
    schema_version: '1.0',
    issued: 12, live: 11, tombstones: 1, unresolved: 0,
    parked_items: 0, links: 0, separations: 0,
    phone_points: entries.filter((e) => e.channel === 'phone').length,
    email_points: entries.filter((e) => e.channel === 'email').length,
    merkle_root: ep.merkleRoot(entries),
    ephemeral_key_commitment: ep.ephemeralCommitment(EPHEMERAL),
  };
  for (const ch of ['phone', 'email']) {
    for (const band of ['E', 'Q', 'T', 'P']) {
      fields['band_counts.' + ch + '.' + band] = count(ch, band);
    }
  }
  return Object.assign(fields, overrides);
}
function bodyFor(fields, entries, opts = {}) {
  const canonical = ep.encodeManifest(fields);
  const signature = opts.signature ||
    crypto.sign(null, canonical, keypair.privateKey);
  const manifest = {
    manifest_version: fields.manifest_version,
    audience: fields.audience,
    environment: fields.environment,
    kid: b64u(fields.kid),
    window_id: b64u(fields.window_id),
    run_nonce: b64u(fields.run_nonce),
    run_index: fields.run_index,
    issued_at: fields.issued_at,
    expires_at: fields.expires_at,
    registry_version: fields.registry_version,
    registry_epoch: fields.registry_epoch,
    classifier_version: fields.classifier_version,
    normalization_version: fields.normalization_version,
    flag_band_version: fields.flag_band_version,
    allowlist_version: fields.allowlist_version,
    suppression_version: fields.suppression_version,
    schema_version: fields.schema_version,
    issued: fields.issued, live: fields.live, tombstones: fields.tombstones,
    unresolved: fields.unresolved, parked_items: fields.parked_items,
    links: fields.links, separations: fields.separations,
    phone_points: fields.phone_points, email_points: fields.email_points,
    band_counts: {
      phone: { E: fields['band_counts.phone.E'], Q: fields['band_counts.phone.Q'],
        T: fields['band_counts.phone.T'], P: fields['band_counts.phone.P'] },
      email: { E: fields['band_counts.email.E'], Q: fields['band_counts.email.Q'],
        T: fields['band_counts.email.T'], P: fields['band_counts.email.P'] },
    },
    merkle_root: b64u(fields.merkle_root),
    ephemeral_key_commitment: b64u(fields.ephemeral_key_commitment),
    signature: b64u(signature),
  };
  return JSON.stringify({
    schema_version: '1.0',
    manifest,
    ephemeral_key: b64u(opts.ephemeralKey || EPHEMERAL),
    registry_sets: opts.registrySets || blobsFor(entries),
  });
}
function tierCookie(irish) {
  const expiry = String(NOW + 3600);
  const message = irish ? expiry + '.irish' : expiry;
  const sig = crypto.createHmac('sha256', GATE_SECRET).update(message).digest('hex');
  return (irish ? 'lm_irish=' + expiry + '.irish.' : 'lm_auth=' + expiry + '.') + sig;
}
function goodEvent(body, overrides = {}) {
  return {
    httpMethod: 'POST',
    headers: {
      origin: fx.frozen.origin,
      'x-cc-audit-export': '1',
      'content-type': 'application/json',
      'sec-fetch-site': 'same-origin',
      cookie: tierCookie(false),
    },
    body,
    ...overrides,
  };
}
function makeHandler(overrides = {}) {
  const state = { reads: 0, logs: [] };
  const records = [];
  for (let i = 0; i < 6; i++) records.push({ points: [{ state: 'wellformed', channel: 'phone', value: '555010200' + i }] });
  for (let i = 0; i < 5; i++) records.push({ points: [{ state: 'wellformed', channel: 'email', value: 'user' + i + '@example.com' }] });
  const handler = ep.createHandler({
    pins: [PIN],
    getWindowConfig: () => ({ ...WINDOW }),
    getGateSecret: () => GATE_SECRET,
    nowSeconds: () => NOW,
    writeLog: (line) => state.logs.push(line),
    stores: [{
      id: 'synthetic-store',
      read: async () => { state.reads++; return records; },
    }],
    ...overrides,
  });
  return { handler, state };
}
const codeOf = (res) => JSON.parse(res.body).error.code;

async function main() {
  // ---- vectors / verifier primitives ----
  await test('VEC-674 canonical bytes, hash, decode round-trip', () => {
    const bytes = ep.encodeManifest(vectorFields(false));
    assert.strictEqual(bytes.length, fx.canonical_vector.canonical_bytes);
    assert.strictEqual(sha256(bytes).toString('hex'), fx.canonical_vector.canonical_sha256);
    const decoded = ep.decodeManifest(bytes);
    assert.ok(decoded);
    assert.strictEqual(decoded.audience.length, 21);
    assert.ok(ep.encodeManifest(decoded).equals(bytes));
    assert.strictEqual(ep.decodeManifest(Buffer.concat([bytes, Buffer.from([0])])), null);
  });
  await test('VEC-920 maximum construction is exactly 920 bytes', () => {
    assert.strictEqual(ep.encodeManifest(vectorFields(true)).length, 920);
  });
  await test('mini-Merkle root matches frozen vector', () => {
    const entries = fx.mini_merkle.entries.map((e) => ({
      channel: e.channel, band: e.band, digest: sha256(Buffer.from(e.digest_label, 'ascii')),
    }));
    assert.strictEqual(ep.merkleRoot(entries).toString('hex'), fx.mini_merkle.root_hex);
    assert.strictEqual(ep.merkleRoot([]), null);
  });
  await test('frozen verifier: SPKI 44B, kid derivation, sign/verify, negatives', () => {
    assert.strictEqual(spki.length, 44);
    assert.strictEqual(spki.subarray(0, 12).toString('hex'), fx.frozen.spki_prefix_hex);
    assert.strictEqual(KID.length, 22);
    const bytes = ep.encodeManifest(vectorFields(false));
    const sig = crypto.sign(null, bytes, keypair.privateKey);
    assert.strictEqual(sig.length, 64);
    assert.strictEqual(b64u(sig).length, 86);
    assert.ok(ep.verifySignature(spki, bytes, sig));
    assert.ok(!ep.verifySignature(spki, Buffer.concat([bytes, Buffer.from([1])]), sig));
    assert.ok(!ep.verifySignature(spki, bytes, sig.subarray(0, 63)));
    assert.ok(!ep.verifySignature(spki, bytes, Buffer.concat([sig, Buffer.from([0])])));
    assert.ok(!ep.verifySignature(spki.subarray(0, 43), bytes, sig));
    const other = crypto.generateKeyPairSync('ed25519');
    const otherSpki = other.publicKey.export({ format: 'der', type: 'spki' });
    assert.ok(!ep.verifySignature(otherSpki, bytes, sig));
    // Determinism: same key and bytes, identical signature.
    assert.ok(crypto.sign(null, bytes, keypair.privateKey).equals(sig));
  });
  await test('strict base64url rejects padding and non-canonical trailing bits', () => {
    assert.strictEqual(ep.b64urlDecodeStrict('AB=='), null);
    assert.strictEqual(ep.b64urlDecodeStrict('A B'), null);
    assert.ok(ep.b64urlDecodeStrict(KID, 16));
    assert.strictEqual(ep.b64urlDecodeStrict(KID, 32), null);
  });
  await test('classification goldens (precedence M>N>P>Q>T>E>O)', () => {
    const toPoint = (p) => p === 'malformed' ? { state: 'malformed' }
      : p === 'absent' ? { state: 'absent' }
      : p === 'wellformed-no-band' ? { state: 'wellformed', band: null }
      : { state: 'wellformed', band: p };
    for (const g of fx.classification_goldens) {
      assert.strictEqual(ep.classifyRecord(g.points.map(toPoint)), g.expect, g.id);
    }
  });
  await test('suppression goldens (k=5, suppressed-only)', () => {
    for (const g of fx.suppression_goldens) {
      const out = ep.suppressPartition(g.counts);
      assert.strictEqual(out.denominator, g.expect_denominator, g.id);
      const suppressed = Object.entries(out.cells)
        .filter(([, v]) => v === 'suppressed').map(([k]) => k).sort();
      assert.deepStrictEqual(suppressed, [...g.expect_suppressed_cells].sort(), g.id);
    }
  });
  await test('normalization vectors and self-check', () => {
    assert.strictEqual(ep.normalizePhone('+1 (555) 010-2030'), '5550102030');
    assert.strictEqual(ep.normalizePhone('12345'), null);
    assert.strictEqual(ep.normalizeEmail('  Alice+Tag@Example.COM '), 'alice+tag@example.com');
    assert.strictEqual(ep.normalizeEmail('bob@example'), null);
    assert.ok(ep.normalizationSelfCheck());
  });

  // ---- shipped defaults are closed ----
  await test('shipped handler: empty pins, unauth 401, full-tier 403 disabled', async () => {
    assert.strictEqual(ep.PINNED_KIDS.length, 0);
    const saved = { ...process.env };
    process.env.GATE_SECRET = GATE_SECRET;
    delete process.env.CC_BUYER_AUDIT_EXPORT_WINDOW;
    delete process.env.CC_BUYER_AUDIT_EXPORT_KILL;
    try {
      const entries = registryEntries();
      const body = bodyFor(manifestFields(entries), entries);
      // Tier expiry uses wall clock in the shipped handler; mint fresh.
      const expiry = String(Math.floor(Date.now() / 1000) + 3600);
      const sig = crypto.createHmac('sha256', GATE_SECRET).update(expiry).digest('hex');
      const event = goodEvent(body);
      event.headers.cookie = 'lm_auth=' + expiry + '.' + sig;
      const full = await ep.handler(event);
      assert.strictEqual(full.statusCode, 403);
      assert.strictEqual(codeOf(full), 'disabled');
      const unauth = await ep.handler(goodEvent(body, {
        headers: { ...event.headers, cookie: '' },
      }));
      assert.strictEqual(unauth.statusCode, 401);
    } finally {
      process.env = saved;
    }
  });

  // ---- gate order 1-7 ----
  const entries = registryEntries();
  const goodBody = bodyFor(manifestFields(entries), entries);
  await test('gate 1-4: method, query, authorization, origin, header, type, tier', async () => {
    const { handler, state } = makeHandler();
    const cases = [
      [{ httpMethod: 'GET' }, 405, 'method_not_allowed'],
      [{ httpMethod: 'OPTIONS' }, 405, 'method_not_allowed'],
      [{ queryStringParameters: { a: '1' } }, 400, 'invalid_request'],
      [{ headers: { ...goodEvent(goodBody).headers, authorization: 'Bearer x' } }, 400, 'invalid_request'],
      [{ headers: { ...goodEvent(goodBody).headers, origin: 'https://example.com' } }, 403, 'origin'],
      [{ headers: { ...goodEvent(goodBody).headers, 'x-cc-audit-export': '0' } }, 403, 'origin'],
      [{ headers: { ...goodEvent(goodBody).headers, 'content-type': 'text/plain' } }, 403, 'origin'],
      [{ headers: { ...goodEvent(goodBody).headers, 'sec-fetch-site': 'cross-site' } }, 403, 'origin'],
      [{ headers: { ...goodEvent(goodBody).headers, cookie: '' } }, 401, 'unauthenticated'],
      [{ headers: { ...goodEvent(goodBody).headers, cookie: tierCookie(true) } }, 403, 'insufficient_tier'],
      [{ headers: { ...goodEvent(goodBody).headers, cookie: tierCookie(false) + '; ' + tierCookie(true) } }, 401, 'unauthenticated'],
      [{ headers: { ...goodEvent(goodBody).headers, cookie: 'lm_user=' + (NOW + 3600) + '.troy.' + '0'.repeat(64) } }, 401, 'unauthenticated'],
    ];
    for (const [over, status, code] of cases) {
      const res = await handler(goodEvent(goodBody, over));
      assert.strictEqual(res.statusCode, status, JSON.stringify(over));
      assert.strictEqual(codeOf(res), code);
      assert.strictEqual(res.headers.vary, 'Cookie, Origin');
      assert.ok(!('access-control-allow-origin' in res.headers));
    }
    assert.strictEqual(state.reads, 0);
  });
  await test('tier answers identical open vs closed; only full tier learns disabled', async () => {
    const closed = makeHandler({ getWindowConfig: () => null });
    const unauth = await closed.handler(goodEvent(goodBody, {
      headers: { ...goodEvent(goodBody).headers, cookie: '' },
    }));
    assert.strictEqual(unauth.statusCode, 401);
    const irish = await closed.handler(goodEvent(goodBody, {
      headers: { ...goodEvent(goodBody).headers, cookie: tierCookie(true) },
    }));
    assert.strictEqual(irish.statusCode, 403);
    assert.strictEqual(codeOf(irish), 'insufficient_tier');
    const full = await closed.handler(goodEvent(goodBody));
    assert.strictEqual(full.statusCode, 403);
    assert.strictEqual(codeOf(full), 'disabled');
    assert.strictEqual(closed.state.reads, 0);
  });
  await test('window over 60 minutes, expired window, kill config all disabled, never clamped', async () => {
    for (const cfg of [
      { ...WINDOW, expires_at: WINDOW.starts_at + 3601 },
      { ...WINDOW, starts_at: NOW - 7200, expires_at: NOW - 3600 },
      { ...WINDOW, enabled: false },
      { ...WINDOW, min_total_points: undefined },
      null,
    ]) {
      const { handler, state } = makeHandler({ getWindowConfig: () => cfg });
      const res = await handler(goodEvent(goodBody));
      assert.strictEqual(res.statusCode, 403);
      assert.strictEqual(codeOf(res), 'disabled');
      assert.strictEqual(state.reads, 0);
    }
  });
  await test('gate 6 body cap 413 after tier+window; gate 7 schema and duplicate keys', async () => {
    const { handler, state } = makeHandler();
    const big = await handler(goodEvent('x'.repeat(fx.frozen.caps.body_bytes + 1)));
    assert.strictEqual(big.statusCode, 413);
    assert.strictEqual(codeOf(big), 'bound_exceeded');
    const dup = await handler(goodEvent('{"schema_version":"1.0","schema_version":"1.0"}'));
    assert.strictEqual(dup.statusCode, 400);
    const parsed = JSON.parse(goodBody);
    parsed.extra = 1;
    assert.strictEqual((await handler(goodEvent(JSON.stringify(parsed)))).statusCode, 400);
    const parsed2 = JSON.parse(goodBody);
    parsed2.manifest.run_index = 1.5;
    assert.strictEqual((await handler(goodEvent(JSON.stringify(parsed2)))).statusCode, 400);
    const parsed3 = JSON.parse(goodBody);
    parsed3.manifest.phone_points = fx.frozen.caps.phone_points + 1;
    const cap = await handler(goodEvent(JSON.stringify(parsed3)));
    assert.strictEqual(cap.statusCode, 413);
    assert.strictEqual(state.reads, 0);
  });

  // ---- step 8 manifest ----
  await test('positive path publishes suppressed-only aggregate, nine-field log', async () => {
    const { handler, state } = makeHandler();
    const res = await handler(goodEvent(goodBody));
    assert.strictEqual(res.statusCode, 200, res.body);
    const out = JSON.parse(res.body);
    assert.strictEqual(out.ok, true);
    assert.strictEqual(out.partial, false);
    assert.strictEqual(out.stores[0].cells.E, 11);
    assert.strictEqual(out.stores[0].denominator, 11);
    assert.strictEqual(state.reads, 1);
    assert.strictEqual(state.logs.length, 1);
    assert.deepStrictEqual(Object.keys(state.logs[0]).sort(),
      [...fx.frozen.log_fields].sort());
    assert.strictEqual(state.logs[0].tier, 'full');
    assert.strictEqual(state.logs[0].manifest_kid, KID);
    // Second cell-publishing response in the window: budget terminal.
    const again = await handler(goodEvent(goodBody));
    assert.strictEqual(again.statusCode, 429);
    assert.strictEqual(codeOf(again), 'budget');
    assert.strictEqual(state.reads, 1);
  });
  await test('wrong kid, empty pins, revoked pin, third active kid all refuse, zero reads', async () => {
    const wrongKidFields = manifestFields(entries, { kid: Buffer.alloc(16, 0x99) });
    const a = makeHandler();
    const resA = await a.handler(goodEvent(bodyFor(wrongKidFields, entries)));
    assert.strictEqual(resA.statusCode, 422);
    assert.strictEqual(a.state.reads, 0);
    const b = makeHandler({ pins: [] });
    assert.strictEqual((await b.handler(goodEvent(goodBody))).statusCode, 422);
    assert.strictEqual(b.state.reads, 0);
    const c = makeHandler({ pins: [{ ...PIN, revoked: true }] });
    assert.strictEqual((await c.handler(goodEvent(goodBody))).statusCode, 422);
    const mkPin = () => {
      const kp = crypto.generateKeyPairSync('ed25519');
      const s = kp.publicKey.export({ format: 'der', type: 'spki' });
      return { kid: b64u(ep.kidBytesForSpki(s)), spki_base64url: b64u(s),
        not_before: NOW - 10, not_after: NOW + 10, revoked: false };
    };
    const d = makeHandler({ pins: [PIN, mkPin(), mkPin()] });
    const resD = await d.handler(goodEvent(goodBody));
    assert.strictEqual(resD.statusCode, 403); // pin-table defect disables
    assert.strictEqual(codeOf(resD), 'disabled');
    assert.strictEqual(d.state.reads, 0);
  });
  await test('wrong signature, version mismatch, expiry, life, run_index refuse 422', async () => {
    const cases = [
      bodyFor(manifestFields(entries), entries, { signature: Buffer.alloc(64, 1) }),
      bodyFor(manifestFields(entries, { registry_version: 'synthetic-registry-v1' }), entries),
      bodyFor(manifestFields(entries, { issued_at: NOW - 900, expires_at: NOW - 700 }), entries),
      bodyFor(manifestFields(entries, { issued_at: NOW - 60, expires_at: NOW + 541 }), entries),
      bodyFor(manifestFields(entries, { run_index: 4 }), entries),
      bodyFor(manifestFields(entries, { registry_epoch: 2 }), entries),
      bodyFor(manifestFields(entries, { window_id: Buffer.alloc(16, 0x44) }), entries),
    ];
    for (const body of cases) {
      const { handler, state } = makeHandler();
      const res = await handler(goodEvent(body));
      assert.strictEqual(res.statusCode, 422, res.body);
      assert.strictEqual(codeOf(res), 'manifest_mismatch');
      assert.strictEqual(state.reads, 0);
    }
  });
  await test('all 36 fields bound: each mutation refuses, zero reads', async () => {
    const base = manifestFields(entries);
    const canonical = ep.encodeManifest(base);
    const signature = crypto.sign(null, canonical, keypair.privateKey);
    const mutations = {
      manifest_version: 2, audience: 'cc-buyer-audit-exporu',
      environment: 'productiom', kid: Buffer.alloc(16, 0x98),
      window_id: Buffer.alloc(16, 0x98), run_nonce: Buffer.alloc(16, 0x98),
      run_index: 2, issued_at: NOW - 61, expires_at: NOW + 241,
      registry_version: fx.expected_versions.registry_version + 'x',
      registry_epoch: 2,
      classifier_version: fx.expected_versions.classifier_version + 'x',
      normalization_version: fx.expected_versions.normalization_version + 'x',
      flag_band_version: fx.expected_versions.flag_band_version + 'x',
      allowlist_version: fx.expected_versions.allowlist_version + 'x',
      suppression_version: fx.expected_versions.suppression_version + 'x',
      schema_version: '1.1', issued: 13, live: 12, tombstones: 2,
      unresolved: 1, parked_items: 1, links: 1, separations: 1,
      phone_points: base.phone_points + 1, email_points: base.email_points + 1,
      'band_counts.phone.E': base['band_counts.phone.E'] + 1,
      'band_counts.phone.Q': base['band_counts.phone.Q'] + 1,
      'band_counts.phone.T': 1, 'band_counts.phone.P': 1,
      'band_counts.email.E': base['band_counts.email.E'] + 1,
      'band_counts.email.Q': 1, 'band_counts.email.T': 1,
      'band_counts.email.P': 1,
      merkle_root: Buffer.alloc(32, 0x98),
      ephemeral_key_commitment: Buffer.alloc(32, 0x98),
    };
    assert.strictEqual(Object.keys(mutations).length, 36);
    for (const [name, value] of Object.entries(mutations)) {
      const mutated = { ...base, [name]: value };
      const { handler, state } = makeHandler();
      const res = await handler(goodEvent(bodyFor(mutated, entries, { signature })));
      assert.strictEqual(res.statusCode, 422, name + ' -> ' + res.statusCode + ' ' + res.body);
      assert.strictEqual(state.reads, 0, name);
    }
  });
  await test('8b commitment, 8c blob length, 8d duplicate/ascent, 8e root', async () => {
    // 8b: wrong ephemeral key for the signed commitment.
    let h = makeHandler();
    let res = await h.handler(goodEvent(bodyFor(manifestFields(entries), entries,
      { ephemeralKey: Buffer.alloc(32, 0x08) })));
    assert.strictEqual(res.statusCode, 422);
    assert.strictEqual(h.state.logs[0].gate_step, '8b');
    // 8c: blob string length inconsistent with signed count.
    const sets = blobsFor(entries);
    sets.phone.E = sets.phone.E.slice(0, -1);
    h = makeHandler();
    res = await h.handler(goodEvent(bodyFor(manifestFields(entries), entries,
      { registrySets: sets })));
    assert.strictEqual(res.statusCode, 422);
    assert.strictEqual(h.state.logs[0].gate_step, '8c');
    // 8d: duplicate digest across bands of one channel (signed counts
    // and root honestly describe the duplicated set; still rejects).
    const dupEntries = [...entries,
      { channel: 'phone', band: 'T', digest: entries[0].digest }];
    h = makeHandler();
    res = await h.handler(goodEvent(bodyFor(manifestFields(dupEntries), dupEntries)));
    assert.strictEqual(res.statusCode, 422);
    assert.strictEqual(h.state.logs[0].gate_step, '8d');
    assert.strictEqual(h.state.reads, 0);
    // 8d: non-ascending group.
    const sets2 = blobsFor(entries);
    const raw = Buffer.from(sets2.phone.E, 'base64url');
    const swapped = Buffer.concat([raw.subarray(32, 64), raw.subarray(0, 32), raw.subarray(64)]);
    sets2.phone.E = b64u(swapped);
    h = makeHandler();
    res = await h.handler(goodEvent(bodyFor(manifestFields(entries), entries,
      { registrySets: sets2 })));
    assert.strictEqual(res.statusCode, 422);
    assert.strictEqual(h.state.logs[0].gate_step, '8d');
    // Same digest in phone and email is not a duplicate: proceeds.
    const crossEntries = [...entries,
      { channel: 'email', band: 'Q', digest: entries[0].digest }];
    h = makeHandler();
    res = await h.handler(goodEvent(bodyFor(manifestFields(crossEntries), crossEntries)));
    assert.strictEqual(res.statusCode, 200, res.body);
    // 8e: root mismatch with otherwise valid signature over that root.
    h = makeHandler();
    res = await h.handler(goodEvent(bodyFor(
      manifestFields(entries, { merkle_root: Buffer.alloc(32, 0x55) }), entries)));
    assert.strictEqual(res.statusCode, 422);
    assert.strictEqual(h.state.logs[0].gate_step, '8e');
    assert.strictEqual(h.state.reads, 0);
  });
  await test('step 9 floor rejects below configured minimum, zero reads', async () => {
    const { handler, state } = makeHandler({
      getWindowConfig: () => ({ ...WINDOW, min_total_points: entries.length + 1 }),
    });
    const res = await handler(goodEvent(goodBody));
    assert.strictEqual(res.statusCode, 400);
    assert.strictEqual(codeOf(res), 'set_floor');
    assert.strictEqual(state.reads, 0);
  });
  await test('INCOMPLETE paths: no stores, all stores unavailable, kill mid-run', async () => {
    let h = makeHandler({ stores: [] });
    let res = await h.handler(goodEvent(goodBody));
    assert.strictEqual(res.statusCode, 503);
    assert.strictEqual(codeOf(res), 'incomplete');
    assert.ok(!res.body.includes('cells'));
    h = makeHandler({ stores: [{ id: 's1', read: async () => { throw new Error('down'); } }] });
    res = await h.handler(goodEvent(goodBody));
    assert.strictEqual(res.statusCode, 503);
    // Kill lands between stores: generic INCOMPLETE, no partial rates.
    let calls = 0;
    h = makeHandler({
      getWindowConfig: () => (++calls > 1 ? null : { ...WINDOW }),
      stores: [
        { id: 's1', read: async () => [{ points: [] }] },
        { id: 's2', read: async () => [{ points: [] }] },
      ],
    });
    res = await h.handler(goodEvent(goodBody));
    assert.strictEqual(res.statusCode, 503);
    assert.strictEqual(codeOf(res), 'incomplete');
    assert.ok(!res.body.includes('cells'));
  });
  await test('partial publish: one unavailable store, labeled partial, terminal', async () => {
    const records = [];
    for (let i = 0; i < 6; i++) records.push({ points: [{ state: 'wellformed', channel: 'phone', value: '555010200' + i }] });
    const { handler } = makeHandler({
      stores: [
        { id: 'good', read: async () => records },
        { id: 'bad', read: async () => null },
      ],
    });
    const res = await handler(goodEvent(goodBody));
    assert.strictEqual(res.statusCode, 200, res.body);
    const out = JSON.parse(res.body);
    assert.strictEqual(out.partial, true);
    assert.strictEqual(out.stores[1].status, 'unavailable');
    assert.strictEqual(out.stores[1].cells, null);
    const again = await handler(goodEvent(goodBody));
    assert.strictEqual(again.statusCode, 429);
  });
  await test('small cell suppresses whole partition in response', async () => {
    const records = [];
    for (let i = 0; i < 6; i++) records.push({ points: [{ state: 'wellformed', channel: 'phone', value: '555010200' + i }] });
    records.push({ points: [{ state: 'wellformed', channel: 'phone', value: '5550102999' }] }); // Q x1
    const { handler } = makeHandler({
      stores: [{ id: 's', read: async () => records }],
    });
    const res = await handler(goodEvent(goodBody));
    assert.strictEqual(res.statusCode, 200, res.body);
    const out = JSON.parse(res.body);
    assert.strictEqual(out.stores[0].denominator, 'suppressed');
    assert.ok(Object.values(out.stores[0].cells).every((v) => v === 'suppressed'));
  });
  await test('canary values never reach response or log', async () => {
    const canary = 'CANARY-SYN-9f27';
    const { handler, state } = makeHandler();
    const event = goodEvent(goodBody);
    event.headers['x-canary'] = canary;
    const res = await handler(event);
    assert.ok(!res.body.includes(canary));
    assert.ok(!JSON.stringify(state.logs).includes(canary));
    assert.ok(!JSON.stringify(state.logs).includes('5550102000'));
    for (const line of state.logs) {
      assert.deepStrictEqual(Object.keys(line).sort(), [...fx.frozen.log_fields].sort());
    }
  });

  await test('DEPLOY2 RO-1 adapters: four stores, zero access while closed', async () => {
    assert.deepStrictEqual([...ep.STORE_IDS],
      ['buyer-contacted','cc-buyer-activity','cc-buyer-blast-log','deal-rooms']);
    assert.strictEqual(ep.PINNED_KIDS.length, 0);
    let factoryCalls=0, reads=0, writes=0;
    const adapters = ep.createStoreAdapters((name)=>{ factoryCalls++;
      return { list: async()=>{reads++; return {blobs:[{key:'k1'}]};},
               get: async()=>{reads++; return {phone:'5550102000',email:'syn@example.invalid'};},
               set: async()=>{writes++;} }; });
    assert.strictEqual(adapters.length,4);
    assert.strictEqual(factoryCalls,0); // lazy, gate-closed = untouched
    // Closed window: handler rejects at step 5, adapters never read.
    const { handler } = makeHandler({ stores: adapters, getWindowConfig: () => null });
    const res = await handler(goodEvent(goodBody));
    assert.strictEqual(res.statusCode, 403);
    assert.strictEqual(factoryCalls,0); assert.strictEqual(reads,0); assert.strictEqual(writes,0);
    // Synthetic read path only when explicitly invoked (step 11 equivalent).
    const recs = await adapters[0].read();
    assert.strictEqual(factoryCalls,1); assert.ok(reads>0); assert.strictEqual(writes,0);
    assert.strictEqual(recs[0].points.length,2);
  });

  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  if (failed) {
    for (const f of failures) console.log('FAILED: ' + f);
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('suite error: ' + (err && err.stack || err));
  process.exit(1);
});
