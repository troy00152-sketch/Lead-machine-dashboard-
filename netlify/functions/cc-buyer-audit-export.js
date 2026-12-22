// netlify/functions/cc-buyer-audit-export.js
// Buyer-audit aggregate export endpoint (R9 endpoint half, local/synthetic
// build only; not deployed by this file).
//
// Default state is closed three ways, each sufficient alone:
//   1. PINNED_KIDS is empty: no signing key is enrolled, so step 8a
//      rejects every manifest. A real pin is inserted only by a later
//      reviewed deploy after enrollment authorization, and that changed
//      artifact must be re-verified before deployment.
//   2. No window config in the environment: step 5 answers disabled.
//      Window config is read per request, never module-cached.
//   3. Four RO-1 store adapters are wired in code (deployment #2
//      preparation) but read() is first called at step 11, after
//      auth/tier/kill-window/signature gates. Closed gate = zero
//      store reads/writes. D-10 leg (b), W-4, CW-6 remain separate.
//
// Gate: exact 12-step authenticate-before-window order. Tier (step 4)
// before kill/window (step 5), so unauthenticated 401 and Irish-tier 403
// are identical whether the window is open or closed; only a full-tier
// caller can learn window state (403 disabled). Duplicate-digest
// detection is step 8d, after signature verification; Merkle root/count
// recompute is step 8e. Every failure in steps 1-10 is generic with zero
// store reads. Signed manifest is mandatory; there is no unsigned mode
// and no runtime toggle for one.
//
// createHandler(deps) exists so the synthetic test suite can run the
// identical gate code with an ephemeral in-run key, a synthetic window,
// and fake stores. It is not reachable from a request, an environment
// variable, or any caller input: the exported handler below is built
// once from the shipped defaults (empty pins, environment window config,
// no stores). No passphrase, seed, private key, or signing capability
// exists in this file; verification is pure Ed25519 only.
'use strict';

const crypto = require('crypto');

// ---------------------------------------------------------------------
// Constants and pins (reviewed code, never config, never Host-derived)
// ---------------------------------------------------------------------
const ORIGIN_PIN = 'https://leadmachineapp.com';
const CUSTOM_HEADER = 'x-cc-audit-export';
const MANIFEST_DOMAIN = 'CC-BUYER-AUDIT-EXPORT-MANIFEST-v1';
const COMMITMENT_DOMAIN = 'cc-buyer-audit-export/key-commitment/v1';
const AUDIENCE = 'cc-buyer-audit-export'; // 21 bytes
const ENVIRONMENT = 'production';
const SCHEMA_VERSION = '1.0';

// R6 companion version pins (exact match; mismatch rejects at step 8a
// before any store read; no dual-version mode).
const EXPECTED_VERSIONS = Object.freeze({
  registry_version: 'cc-buyer-registry-g3-p16-v1',
  classifier_version: 'classifier-eqtpomn-v1',
  normalization_version: 'phone10-email-cw5-v1',
  flag_band_version: 'flagband-pqte-p16-v1',
  allowlist_version: 'allowlist-cw5b-v1',
  suppression_version: 'suppression-k5-ambig-v1',
});

// Pinned signing keys by kid. EMPTY BY DESIGN in this build: no real kid
// is enrolled. Entry shape when enrollment is separately authorized:
// { kid, spki_base64url, not_before, not_after, revoked } with kid the
// 22-char base64url of SHA-256(SPKI DER)[0:16], SPKI DER exactly 44 B.
// Maximum 2 active (non-revoked) kids; environment can never add a pin.
const PINNED_KIDS = Object.freeze([]);

const CAPS = Object.freeze({
  body_bytes: 4 * 1024 * 1024,
  total_points: 90000,
  phone_points: 60000,
  email_points: 40000,
  canonical_bytes: 920,
});
const MANIFEST_LIFE_S = 600;
const CLOCK_SKEW_S = 60;
const WINDOW_MAX_S = 3600; // budget window: at most 60 minutes
const MAX_RUN_INDEX = 3; // at most 3 signed issuances per window
const SUPPRESSION_K = 5;
const SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');
const BANDS = ['E', 'Q', 'T', 'P'];
const CHANNELS = ['phone', 'email'];
const CHANNEL_BYTE = { email: 0x45, phone: 0x50 }; // email leaves sort first

// Frozen 36-field table, tags 0x01-0x24. type: int|string|raw16|raw32.
const FIELDS = Object.freeze([
  [0x01, 'manifest_version', 'int'], [0x02, 'audience', 'string'],
  [0x03, 'environment', 'string'], [0x04, 'kid', 'raw16'],
  [0x05, 'window_id', 'raw16'], [0x06, 'run_nonce', 'raw16'],
  [0x07, 'run_index', 'int'], [0x08, 'issued_at', 'int'],
  [0x09, 'expires_at', 'int'], [0x0a, 'registry_version', 'string'],
  [0x0b, 'registry_epoch', 'int'], [0x0c, 'classifier_version', 'string'],
  [0x0d, 'normalization_version', 'string'], [0x0e, 'flag_band_version', 'string'],
  [0x0f, 'allowlist_version', 'string'], [0x10, 'suppression_version', 'string'],
  [0x11, 'schema_version', 'string'], [0x12, 'issued', 'int'],
  [0x13, 'live', 'int'], [0x14, 'tombstones', 'int'],
  [0x15, 'unresolved', 'int'], [0x16, 'parked_items', 'int'],
  [0x17, 'links', 'int'], [0x18, 'separations', 'int'],
  [0x19, 'phone_points', 'int'], [0x1a, 'email_points', 'int'],
  [0x1b, 'band_counts.phone.E', 'int'], [0x1c, 'band_counts.phone.Q', 'int'],
  [0x1d, 'band_counts.phone.T', 'int'], [0x1e, 'band_counts.phone.P', 'int'],
  [0x1f, 'band_counts.email.E', 'int'], [0x20, 'band_counts.email.Q', 'int'],
  [0x21, 'band_counts.email.T', 'int'], [0x22, 'band_counts.email.P', 'int'],
  [0x23, 'merkle_root', 'raw32'], [0x24, 'ephemeral_key_commitment', 'raw32'],
]);

// ---------------------------------------------------------------------
// Byte / encoding helpers
// ---------------------------------------------------------------------
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest();
const b64urlEncode = (buf) => Buffer.from(buf).toString('base64url');

// Strict base64url-nopad: exact alphabet, no padding/whitespace, and
// re-encoding the decoded bytes must reproduce the input exactly
// (canonical trailing bits). Optional exact decoded length.
function b64urlDecodeStrict(text, exactBytes) {
  if (typeof text !== 'string' || !/^[A-Za-z0-9_-]*$/.test(text)) return null;
  if (text.length % 4 === 1) return null;
  let buf;
  try { buf = Buffer.from(text, 'base64url'); } catch { return null; }
  if (b64urlEncode(buf) !== text) return null;
  if (exactBytes !== undefined && buf.length !== exactBytes) return null;
  return buf;
}

function timingSafeEq(a, b) {
  return Buffer.isBuffer(a) && Buffer.isBuffer(b) &&
    a.length === b.length && crypto.timingSafeEqual(a, b);
}

// Canonical signed bytes: domain || 0x00 || per tag ascending:
// tag(1) || uint32BE length || value bytes. Integers uint64BE; raw
// fields are decoded bytes, never transport characters.
function encodeManifest(fields) {
  const parts = [Buffer.from(MANIFEST_DOMAIN, 'ascii'), Buffer.from([0])];
  for (const [tag, name, type] of FIELDS) {
    let value;
    if (type === 'int') {
      value = Buffer.alloc(8);
      value.writeBigUInt64BE(BigInt(fields[name]), 0);
    } else if (type === 'string') {
      value = Buffer.from(String(fields[name]), 'ascii');
    } else {
      value = Buffer.from(fields[name]);
    }
    const len = Buffer.alloc(4);
    len.writeUInt32BE(value.length, 0);
    parts.push(Buffer.from([tag]), len, value);
  }
  return Buffer.concat(parts);
}

// Inverse of encodeManifest for the frozen vector tests. Rejects any
// deviation: wrong domain, missing/reordered/extra tag, bad length,
// trailing bytes, integer above the safe range.
function decodeManifest(bytes) {
  const head = Buffer.concat([Buffer.from(MANIFEST_DOMAIN, 'ascii'), Buffer.from([0])]);
  if (!Buffer.isBuffer(bytes) || bytes.length < head.length ||
      !bytes.subarray(0, head.length).equals(head)) return null;
  let off = head.length;
  const out = {};
  for (const [tag, name, type] of FIELDS) {
    if (off + 5 > bytes.length || bytes[off] !== tag) return null;
    const len = bytes.readUInt32BE(off + 1);
    off += 5;
    if (off + len > bytes.length) return null;
    const value = bytes.subarray(off, off + len);
    off += len;
    if (type === 'int') {
      if (len !== 8) return null;
      const n = value.readBigUInt64BE(0);
      if (n > BigInt(Number.MAX_SAFE_INTEGER)) return null;
      out[name] = Number(n);
    } else if (type === 'string') {
      out[name] = value.toString('ascii');
    } else {
      out[name] = Buffer.from(value);
    }
  }
  return off === bytes.length ? out : null;
}

// Pure Ed25519 verification against a pinned SPKI DER. Exactly 44 B with
// the frozen prefix; signature exactly 64 B raw. No pre-hash, no context;
// Ed25519ph/ctx variants and packet-wrapped signatures cannot verify
// under this call shape and are rejected by length/shape before it.
function verifySignature(spkiDer, signedBytes, signature) {
  if (!Buffer.isBuffer(spkiDer) || spkiDer.length !== 44) return false;
  if (!spkiDer.subarray(0, 12).equals(SPKI_PREFIX)) return false;
  if (!Buffer.isBuffer(signature) || signature.length !== 64) return false;
  try {
    const key = crypto.createPublicKey({ key: spkiDer, format: 'der', type: 'spki' });
    if (key.asymmetricKeyType !== 'ed25519') return false;
    return crypto.verify(null, signedBytes, key, signature);
  } catch { return false; }
}

const kidBytesForSpki = (spkiDer) => sha256(spkiDer).subarray(0, 16);

function ephemeralCommitment(keyRaw32) {
  return sha256(Buffer.concat([
    Buffer.from(COMMITMENT_DOMAIN, 'ascii'), Buffer.from([0]), keyRaw32,
  ]));
}

// Combined Merkle root. Leaf SHA-256(0x00 || channel_byte || digest ||
// band_byte); leaves sorted by (channel_byte, digest, band_byte) so all
// email leaves precede phone leaves. Node SHA-256(0x01 || left ||
// right), adjacent pairing, odd trailing node promoted unchanged,
// single-leaf root is that leaf hash. Empty set returns null (rejects).
// entries: [{channel, band, digest(Buffer 32)}], already proven distinct
// per (channel, digest) by step 8d before this runs.
function merkleRoot(entries) {
  if (!entries.length) return null;
  const sorted = [...entries].sort((a, b) => {
    if (CHANNEL_BYTE[a.channel] !== CHANNEL_BYTE[b.channel]) {
      return CHANNEL_BYTE[a.channel] - CHANNEL_BYTE[b.channel];
    }
    const byDigest = Buffer.compare(a.digest, b.digest);
    return byDigest !== 0 ? byDigest : a.band.charCodeAt(0) - b.band.charCodeAt(0);
  });
  let level = sorted.map((e) => sha256(Buffer.concat([
    Buffer.from([0, CHANNEL_BYTE[e.channel]]), e.digest,
    Buffer.from([e.band.charCodeAt(0)]),
  ])));
  while (level.length > 1) {
    const next = [];
    for (let i = 0; i < level.length; i += 2) {
      next.push(i + 1 < level.length
        ? sha256(Buffer.concat([Buffer.from([1]), level[i], level[i + 1]]))
        : level[i]);
    }
    level = next;
  }
  return level[0];
}

// ---------------------------------------------------------------------
// Normalization (phone10-email-cw5-v1) and step-10 self-check constants
// ---------------------------------------------------------------------
function normalizePhone(raw) {
  if (typeof raw !== 'string') return null;
  let digits = raw.replace(/[^0-9]/g, '');
  if (digits.length === 11 && digits[0] === '1') digits = digits.slice(1);
  return digits.length === 10 ? digits : null;
}

// ASCII-only: trim TAB/LF/CR/SPACE, ASCII lowercase, no Unicode
// normalization or IDNA, plus/dots preserved. Lengths: local <= 64,
// label <= 63, domain <= 253, total <= 254. Anything else is malformed.
function normalizeEmail(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.replace(/^[\t\n\r ]+|[\t\n\r ]+$/g, '');
  if (!trimmed || trimmed.length > 254) return null;
  if (/[^\x21-\x7e]/.test(trimmed)) return null;
  const lower = trimmed.replace(/[A-Z]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 32));
  const at = lower.indexOf('@');
  if (at <= 0 || at !== lower.lastIndexOf('@')) return null;
  const local = lower.slice(0, at);
  const domain = lower.slice(at + 1);
  if (local.length > 64 || domain.length > 253 || !domain.includes('.')) return null;
  if (local.startsWith('.') || local.endsWith('.') || local.includes('..')) return null;
  for (const label of domain.split('.')) {
    if (!label || label.length > 63 || !/^[a-z0-9-]+$/.test(label) ||
        label.startsWith('-') || label.endsWith('-')) return null;
  }
  if (!/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+$/.test(local)) return null;
  return lower;
}

const NORMALIZATION_VECTORS = Object.freeze([
  ['phone', '+1 (555) 010-2030', '5550102030'],
  ['phone', '555.010.2030', '5550102030'],
  ['phone', '12345', null],
  ['phone', '155501020300', null],
  ['email', '  Alice.Smith+Tag@Example.COM\t', 'alice.smith+tag@example.com'],
  ['email', 'bob@example', null],
  ['email', 'bob@@example.com', null],
  ['email', 'bob@exam ple.com', null],
]);

function normalizationSelfCheck() {
  return NORMALIZATION_VECTORS.every(([kind, input, expected]) =>
    (kind === 'phone' ? normalizePhone(input) : normalizeEmail(input)) === expected);
}

// ---------------------------------------------------------------------
// Classification and suppression (step 12 primitives)
// ---------------------------------------------------------------------
// One record's contact points, each already resolved against the signed
// registry set: {state:'absent'|'malformed'|'wellformed', band} where
// band is E/Q/T/P for a registry hit and null for a well-formed point
// with no registry entry (O). Record precedence M>N>P>Q>T>E>O: a
// malformed sibling makes the record M even beside a valid point;
// absent/null points never force M or N when a sibling classifies.
// E means identity-unique only, never contactable/consented/verified.
function classifyRecord(points) {
  if (!Array.isArray(points) || points.length === 0) return 'N';
  if (points.some((p) => p && p.state === 'malformed')) return 'M';
  const bands = points.filter((p) => p && p.state === 'wellformed').map((p) => p.band);
  if (!bands.length) return 'N';
  for (const band of ['P', 'Q', 'T', 'E']) if (bands.includes(band)) return band;
  return 'O';
}

const CLASSES = ['E', 'Q', 'T', 'P', 'O', 'M', 'N'];

// k=5 suppression, suppressed-only. The full CW-6 ambiguity solver is
// not proven on the deployed runtime (caps unfrozen), so the approved
// fallback applies: unproven means suppress/drop, never weaken. If any
// cell in a partition holds 1..k-1, every cell and the denominator of
// that partition are suppressed, so no exact value can be recovered by
// subtraction from a published total. Otherwise exact cells (0 or >= k)
// and the denominator publish. No percentages, no 1-4 band.
function suppressPartition(counts) {
  const cells = {};
  let denominator = 0;
  let small = false;
  for (const cls of CLASSES) {
    const n = counts[cls] || 0;
    denominator += n;
    if (n > 0 && n < SUPPRESSION_K) small = true;
  }
  for (const cls of CLASSES) cells[cls] = small ? 'suppressed' : (counts[cls] || 0);
  return { cells, denominator: small ? 'suppressed' : denominator };
}

// ---------------------------------------------------------------------
// Strict JSON: duplicate keys at any level reject; fraction/exponent
// number tokens and -0 reject (the fixed schema has no such values);
// string escapes are judged on the decoded value.
// ---------------------------------------------------------------------
function parseJsonStrict(text) {
  let i = 0;
  const fail = () => { throw new Error('invalid'); };
  const ws = () => { while (i < text.length && ' \t\n\r'.includes(text[i])) i++; };
  function value() {
    ws();
    const c = text[i];
    if (c === '{') {
      i++; const obj = {}; ws();
      if (text[i] === '}') { i++; return obj; }
      for (;;) {
        ws(); const k = string();
        if (Object.prototype.hasOwnProperty.call(obj, k)) fail();
        ws(); if (text[i] !== ':') fail(); i++;
        obj[k] = value(); ws();
        if (text[i] === ',') { i++; continue; }
        if (text[i] === '}') { i++; return obj; }
        fail();
      }
    }
    if (c === '[') {
      i++; const arr = []; ws();
      if (text[i] === ']') { i++; return arr; }
      for (;;) {
        arr.push(value()); ws();
        if (text[i] === ',') { i++; continue; }
        if (text[i] === ']') { i++; return arr; }
        fail();
      }
    }
    if (c === '"') return string();
    if (text.startsWith('true', i)) { i += 4; return true; }
    if (text.startsWith('false', i)) { i += 5; return false; }
    if (text.startsWith('null', i)) { i += 4; return null; }
    const m = /^-?(0|[1-9][0-9]*)/.exec(text.slice(i));
    if (!m) fail();
    const next = text[i + m[0].length];
    if (next === '.' || next === 'e' || next === 'E') fail();
    if (m[0] === '-0') fail();
    i += m[0].length;
    const n = Number(m[0]);
    if (!Number.isSafeInteger(n)) fail();
    return n;
  }
  function string() {
    if (text[i] !== '"') fail();
    let j = i + 1;
    while (j < text.length) {
      if (text[j] === '\\') { j += 2; continue; }
      if (text[j] === '"') break;
      if (text[j] < ' ') fail();
      j++;
    }
    if (j >= text.length) fail();
    const s = JSON.parse(text.slice(i, j + 1));
    i = j + 1;
    return s;
  }
  const v = value(); ws();
  if (i !== text.length) fail();
  return v;
}

// ---------------------------------------------------------------------
// Tier cookies (lm_auth full / lm_irish calling-only, HMAC expiry form
// minted by the existing gate; verified in-function, timing-safe).
// lm_user is identity-only and is never authority here.
// ---------------------------------------------------------------------
function cookieValue(header, name) {
  if (!header) return null;
  for (const part of String(header).split(';')) {
    const eq = part.indexOf('=');
    if (eq > 0 && part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return null;
}

function verifyTierCookie(cookie, secret, irish, nowS) {
  if (!cookie || !secret) return false;
  const parts = cookie.split('.');
  let expiry; let sig; let message;
  if (irish) {
    if (parts.length !== 3 || parts[1] !== 'irish') return false;
    [expiry, , sig] = parts; message = expiry + '.irish';
  } else {
    if (parts.length !== 2) return false;
    [expiry, sig] = parts; message = expiry;
  }
  if (!/^[0-9]{1,12}$/.test(expiry) || !/^[0-9a-f]{64}$/.test(sig)) return false;
  if (Number(expiry) < nowS) return false;
  const expected = crypto.createHmac('sha256', secret).update(message).digest('hex');
  return timingSafeEq(Buffer.from(sig, 'utf8'), Buffer.from(expected, 'utf8'));
}

// ---------------------------------------------------------------------
// Window / kill config (environment, read per request, never cached)
// CC_BUYER_AUDIT_EXPORT_KILL=1 forces closed regardless of window.
// CC_BUYER_AUDIT_EXPORT_WINDOW is a JSON object:
//   {enabled:true, window_id:"<22-char base64url>", registry_epoch:N,
//    environment:"production", starts_at:S, expires_at:S,
//    min_total_points:N}
// Missing, partial, unparseable, expired, or longer than 60 minutes is
// closed, never clamped. The numeric set floor is not frozen in the
// approved design, so it must be configured explicitly; absent means
// closed rather than an invented default.
// ---------------------------------------------------------------------
function windowConfigFromEnv(env) {
  if (env.CC_BUYER_AUDIT_EXPORT_KILL === '1') return null;
  const raw = env.CC_BUYER_AUDIT_EXPORT_WINDOW;
  if (!raw) return null;
  try { return JSON.parse(raw); } catch { return null; }
}

function validWindowConfig(cfg, nowS) {
  if (!cfg || typeof cfg !== 'object' || cfg.enabled !== true) return false;
  if (cfg.environment !== ENVIRONMENT) return false;
  if (!b64urlDecodeStrict(cfg.window_id, 16)) return false;
  if (!Number.isSafeInteger(cfg.registry_epoch) || cfg.registry_epoch < 1) return false;
  if (!Number.isSafeInteger(cfg.starts_at) || !Number.isSafeInteger(cfg.expires_at)) return false;
  if (cfg.expires_at - cfg.starts_at <= 0) return false;
  if (cfg.expires_at - cfg.starts_at > WINDOW_MAX_S) return false;
  if (nowS < cfg.starts_at || nowS > cfg.expires_at) return false;
  if (!Number.isSafeInteger(cfg.min_total_points) || cfg.min_total_points < 1) return false;
  if (cfg.min_total_points > CAPS.total_points) return false;
  return true;
}

// Pin table cold-start validation: at most 2 active kids, unique kid,
// SPKI exactly 44 B with frozen prefix, kid equals SHA-256(SPKI)[0:16],
// validity window sane. Any defect disables the endpoint (step 5);
// pins are never skipped-and-continued. Empty table is valid and simply
// rejects every manifest at step 8a.
function validatePins(pins) {
  if (!Array.isArray(pins)) return null;
  const active = pins.filter((p) => p && !p.revoked);
  if (active.length > 2) return null;
  const byKid = new Map();
  for (const pin of pins) {
    if (!pin || typeof pin !== 'object') return null;
    const kid = b64urlDecodeStrict(pin.kid, 16);
    const spki = b64urlDecodeStrict(pin.spki_base64url, 44);
    if (!kid || !spki) return null;
    if (!spki.subarray(0, 12).equals(SPKI_PREFIX)) return null;
    if (!timingSafeEq(kidBytesForSpki(spki), kid)) return null;
    if (!Number.isSafeInteger(pin.not_before) || !Number.isSafeInteger(pin.not_after)) return null;
    if (pin.not_after < pin.not_before) return null;
    if (byKid.has(pin.kid)) return null;
    byKid.set(pin.kid, { ...pin, spki });
  }
  return byKid;
}

// ---------------------------------------------------------------------
// Handler factory. Shipped defaults: empty pins, environment window,
// environment gate secret, RO-1 adapters, stdout nine-field log.
// ---------------------------------------------------------------------

// RO-1: exactly four stores; excluded store omitted in v1.
const STORE_IDS = Object.freeze(['buyer-contacted','cc-buyer-activity','cc-buyer-blast-log','deal-rooms']);
function extractPoints(value, points=[], depth=0) {
  if (depth>6 || points.length>=8 || value==null) return points;
  if (Array.isArray(value)) { for (const v of value) extractPoints(v,points,depth+1); return points; }
  if (typeof value==='object') {
    for (const [k,v] of Object.entries(value)) {
      const key=k.toLowerCase();
      if (typeof v==='string' && /(phone|mobile|cell)/.test(key)) points.push({channel:'phone',value:v});
      else if (typeof v==='string' && /email/.test(key)) points.push({channel:'email',value:v});
      else extractPoints(v,points,depth+1);
    }
  }
  return points;
}
function createStoreAdapters(storeFactory) {
  return STORE_IDS.map((id)=>({ id, read: async () => {
    // Lazy: no Blobs client constructed until step 11.
    const factory = storeFactory || ((name)=>require('@netlify/blobs').getStore(name));
    const store = factory(id);
    const listed = await store.list();
    const blobs = (listed && listed.blobs) || [];
    const records=[];
    for (const b of blobs) {
      const raw = await store.get(b.key, {type:'json'});
      records.push({points: extractPoints(raw)});
    }
    return records;
  }}));
}

function createHandler(deps = {}) {
  const pins = deps.pins !== undefined ? deps.pins : PINNED_KIDS;
  const pinMap = validatePins(pins);
  const getWindowConfig = deps.getWindowConfig ||
    (() => windowConfigFromEnv(process.env));
  const getGateSecret = deps.getGateSecret ||
    (() => process.env.GATE_SECRET || process.env.DASHBOARD_PASSWORD || '');
  const stores = deps.stores !== undefined ? deps.stores : createStoreAdapters();
  const nowSeconds = deps.nowSeconds || (() => Math.floor(Date.now() / 1000));
  const writeLog = deps.writeLog ||
    ((line) => process.stdout.write(JSON.stringify(line) + '\n'));

  // Best-effort in-memory budget state per window: single-flight plus
  // the one cell-publishing response. Cross-instance counting is not
  // claimed; issuance counting (at most 3) is coordinator-side and
  // run_index range is enforced at step 8a.
  const budgetByWindow = new Map();

  return async function handler(event) {
    const startedMs = Date.now();
    const nowS = nowSeconds();
    const headersIn = {};
    for (const [k, v] of Object.entries((event && event.headers) || {})) {
      headersIn[k.toLowerCase()] = v;
    }
    const log = {
      event_time_utc: new Date(nowS * 1000).toISOString(),
      tier: 'none',
      gate_step: '1',
      outcome_code: 'internal',
      response_class: 'reject',
      duration_ms_bucket: 'lt10',
      run_index: null,
      registry_epoch: null,
      manifest_kid: null,
    };
    const finish = (status, step, code, payload) => {
      log.gate_step = step;
      log.outcome_code = code;
      log.response_class = status < 300 ? 'ok' : (code === 'incomplete' ? 'incomplete' : 'reject');
      const ms = Date.now() - startedMs;
      log.duration_ms_bucket = ms < 10 ? 'lt10' : ms < 100 ? '10-99' : ms < 1000 ? '100-999' : '1000+';
      try { writeLog({ ...log }); } catch { /* logging never changes the answer */ }
      return {
        statusCode: status,
        headers: {
          'content-type': 'application/json',
          'cache-control': 'no-store',
          vary: 'Cookie, Origin',
        },
        body: JSON.stringify(payload),
      };
    };
    const reject = (status, step, code) => finish(status, step, code, {
      error: { code, request_id: crypto.randomBytes(8).toString('hex') },
    });

    // Step 1: method.
    if (!event || event.httpMethod !== 'POST') return reject(405, '1', 'method_not_allowed');
    // Step 2: no query string, no Authorization header of any value.
    const query = event.queryStringParameters;
    if ((query && Object.keys(query).length > 0) ||
        (event.rawQueryString) || headersIn.authorization !== undefined) {
      return reject(400, '2', 'invalid_request');
    }
    // Step 3: exact pinned Origin (never Host-derived, preview never
    // allowlisted, no CORS), custom header, exact JSON content type,
    // Sec-Fetch-Site absent or same-origin.
    const contentType = headersIn['content-type'] || '';
    if (headersIn.origin !== ORIGIN_PIN ||
        headersIn[CUSTOM_HEADER] !== '1' ||
        !/^application\/json(; charset=utf-8)?$/i.test(contentType.trim()) ||
        (headersIn['sec-fetch-site'] !== undefined &&
          headersIn['sec-fetch-site'] !== 'same-origin')) {
      return reject(403, '3', 'origin');
    }
    // Step 4: tier, before kill/window. Both tier cookies present
    // rejects; Irish-only is 403; anything else unauthenticated is 401,
    // identical whether the window is open or closed.
    const secret = getGateSecret();
    const fullCookie = cookieValue(headersIn.cookie, 'lm_auth');
    const irishCookie = cookieValue(headersIn.cookie, 'lm_irish');
    if (fullCookie && irishCookie) return reject(401, '4', 'unauthenticated');
    if (verifyTierCookie(fullCookie, secret, false, nowS)) {
      log.tier = 'full';
    } else if (verifyTierCookie(irishCookie, secret, true, nowS)) {
      log.tier = 'irish';
      return reject(403, '4', 'insufficient_tier');
    } else {
      return reject(401, '4', 'unauthenticated');
    }
    // Step 5: kill/window, full tier only. Pin-table defect also
    // disables here. Body is not parsed before this step.
    let windowCfg = null;
    try { windowCfg = getWindowConfig(); } catch { windowCfg = null; }
    if (!pinMap || !validWindowConfig(windowCfg, nowS)) {
      return reject(403, '5', 'disabled');
    }
    // Step 6: body byte cap, pre-parse. Breach rejects; never truncate.
    const rawBody = typeof event.body === 'string' ? event.body : '';
    const bodyBytes = event.isBase64Encoded
      ? Buffer.from(rawBody, 'base64').length
      : Buffer.byteLength(rawBody, 'utf8');
    if (bodyBytes > CAPS.body_bytes) return reject(413, '6', 'bound_exceeded');
    const bodyText = event.isBase64Encoded
      ? Buffer.from(rawBody, 'base64').toString('utf8')
      : rawBody;
    // Step 7: fixed schema. Unknown/missing fields at any level,
    // duplicate JSON keys, wrong types reject 400; declared cardinality
    // over a D-04 cap rejects 413. Blobs are type-checked only here;
    // set contents are never evaluated before signature verification.
    let payload;
    try { payload = parseJsonStrict(bodyText); } catch {
      return reject(400, '7', 'invalid_request');
    }
    const schemaBad = () => reject(400, '7', 'invalid_request');
    const exactKeys = (obj, keys) => obj && typeof obj === 'object' && !Array.isArray(obj) &&
      Object.keys(obj).length === keys.length &&
      keys.every((k) => Object.prototype.hasOwnProperty.call(obj, k));
    const isInt = (v) => Number.isSafeInteger(v) && v >= 0 && !Object.is(v, -0);
    const isStr = (v) => typeof v === 'string';
    if (!exactKeys(payload, ['schema_version', 'manifest', 'ephemeral_key', 'registry_sets'])) {
      return schemaBad();
    }
    if (payload.schema_version !== SCHEMA_VERSION || !isStr(payload.ephemeral_key)) {
      return schemaBad();
    }
    const m = payload.manifest;
    const manifestKeys = [
      'manifest_version', 'audience', 'environment', 'kid', 'window_id',
      'run_nonce', 'run_index', 'issued_at', 'expires_at', 'registry_version',
      'registry_epoch', 'classifier_version', 'normalization_version',
      'flag_band_version', 'allowlist_version', 'suppression_version',
      'schema_version', 'issued', 'live', 'tombstones', 'unresolved',
      'parked_items', 'links', 'separations', 'phone_points', 'email_points',
      'band_counts', 'merkle_root', 'ephemeral_key_commitment', 'signature',
    ];
    if (!exactKeys(m, manifestKeys)) return schemaBad();
    const intFields = [
      'manifest_version', 'run_index', 'issued_at', 'expires_at', 'registry_epoch',
      'issued', 'live', 'tombstones', 'unresolved', 'parked_items', 'links',
      'separations', 'phone_points', 'email_points',
    ];
    const strFields = [
      'audience', 'environment', 'kid', 'window_id', 'run_nonce',
      'registry_version', 'classifier_version', 'normalization_version',
      'flag_band_version', 'allowlist_version', 'suppression_version',
      'schema_version', 'merkle_root', 'ephemeral_key_commitment', 'signature',
    ];
    if (!intFields.every((k) => isInt(m[k])) || !strFields.every((k) => isStr(m[k]))) {
      return schemaBad();
    }
    if (!exactKeys(m.band_counts, CHANNELS)) return schemaBad();
    for (const ch of CHANNELS) {
      if (!exactKeys(m.band_counts[ch], BANDS)) return schemaBad();
      if (!BANDS.every((b) => isInt(m.band_counts[ch][b]))) return schemaBad();
    }
    if (!exactKeys(payload.registry_sets, CHANNELS)) return schemaBad();
    for (const ch of CHANNELS) {
      if (!exactKeys(payload.registry_sets[ch], BANDS)) return schemaBad();
      if (!BANDS.every((b) => isStr(payload.registry_sets[ch][b]))) return schemaBad();
    }
    if (m.phone_points > CAPS.phone_points || m.email_points > CAPS.email_points ||
        m.phone_points + m.email_points > CAPS.total_points) {
      return reject(413, '7', 'bound_exceeded');
    }

    // Step 8: signed manifest, generic 422 for every sub-step failure,
    // zero store reads. 8a manifest-only verification first: field
    // bindings, pinned kid in validity, pure Ed25519 signature over the
    // canonical bytes built from decoded values.
    const manifestBad = (sub) => reject(422, '8' + sub, 'manifest_mismatch');
    const fields = {};
    for (const [, name, type] of FIELDS) {
      if (name.startsWith('band_counts.')) {
        const [, ch, band] = name.split('.');
        fields[name] = m.band_counts[ch][band];
      } else if (type === 'raw16' || type === 'raw32') {
        fields[name] = b64urlDecodeStrict(m[name], type === 'raw16' ? 16 : 32);
        if (!fields[name]) return manifestBad('a');
      } else {
        fields[name] = m[name];
      }
    }
    log.run_index = m.run_index;
    log.registry_epoch = m.registry_epoch;
    log.manifest_kid = m.kid;
    const versionCharset = /^[A-Za-z0-9._-]{1,64}$/;
    const bandSum = (ch) => BANDS.reduce((n, b) => n + m.band_counts[ch][b], 0);
    if (m.manifest_version !== 1 || m.audience !== AUDIENCE ||
        m.environment !== ENVIRONMENT || m.schema_version !== SCHEMA_VERSION ||
        m.registry_epoch !== windowCfg.registry_epoch ||
        m.window_id !== windowCfg.window_id ||
        m.run_index < 1 || m.run_index > MAX_RUN_INDEX ||
        !Object.entries(EXPECTED_VERSIONS).every(([k, v]) =>
          versionCharset.test(m[k]) && m[k] === v) ||
        m.issued !== m.live + m.tombstones || m.unresolved > m.live ||
        bandSum('phone') !== m.phone_points || bandSum('email') !== m.email_points ||
        m.expires_at - m.issued_at <= 0 ||
        m.expires_at - m.issued_at > MANIFEST_LIFE_S ||
        m.issued_at > nowS + CLOCK_SKEW_S || nowS > m.expires_at + CLOCK_SKEW_S ||
        m.issued_at < windowCfg.starts_at || m.expires_at > windowCfg.expires_at) {
      return manifestBad('a');
    }
    const canonical = encodeManifest(fields);
    if (canonical.length > CAPS.canonical_bytes) return manifestBad('a');
    const pin = pinMap.get(m.kid);
    if (!pin || pin.revoked || nowS < pin.not_before || nowS > pin.not_after ||
        m.issued_at < pin.not_before || m.expires_at > pin.not_after) {
      return manifestBad('a');
    }
    const signature = b64urlDecodeStrict(m.signature, 64);
    if (!signature || m.signature.length !== 86 ||
        !verifySignature(pin.spki, canonical, signature)) {
      return manifestBad('a');
    }
    // 8b: ephemeral-key commitment against signed tag 0x24.
    const ephemeralKey = b64urlDecodeStrict(payload.ephemeral_key, 32);
    if (!ephemeralKey ||
        !timingSafeEq(ephemeralCommitment(ephemeralKey), fields.ephemeral_key_commitment)) {
      return manifestBad('b');
    }
    // 8c: blob string lengths implied by signed band counts, arithmetic
    // only, no decode yet. Empty group is the empty string.
    for (const ch of CHANNELS) {
      for (const band of BANDS) {
        const count = m.band_counts[ch][band];
        const expectedLen = count === 0 ? 0 : b64urlEncode(Buffer.alloc(count * 32)).length;
        if (payload.registry_sets[ch][band].length !== expectedLen) return manifestBad('c');
      }
    }
    // 8d: decode, within-group strict ascent, merged cross-group
    // duplicate check per channel. Same digest in phone and email is
    // not a duplicate. Any duplicate/conflict/non-ascent rejects whole.
    const entries = [];
    const lookup = new Map();
    for (const ch of CHANNELS) {
      const seen = new Set();
      for (const band of BANDS) {
        const count = m.band_counts[ch][band];
        const blob = count === 0
          ? Buffer.alloc(0)
          : b64urlDecodeStrict(payload.registry_sets[ch][band], count * 32);
        if (!blob) return manifestBad('d');
        let prev = null;
        for (let k = 0; k < count; k++) {
          const digest = Buffer.from(blob.subarray(k * 32, k * 32 + 32));
          if (prev && Buffer.compare(prev, digest) >= 0) return manifestBad('d');
          prev = digest;
          const hex = digest.toString('hex');
          if (seen.has(hex)) return manifestBad('d');
          seen.add(hex);
          entries.push({ channel: ch, band, digest });
          lookup.set(ch + ':' + hex, band);
        }
      }
    }
    // 8e: Merkle root and count equations over the proven-distinct set.
    const root = merkleRoot(entries);
    if (!root || !timingSafeEq(root, fields.merkle_root) ||
        entries.filter((e) => e.channel === 'phone').length !== m.phone_points ||
        entries.filter((e) => e.channel === 'email').length !== m.email_points) {
      return manifestBad('e');
    }
    // Step 9: set floor, single-flight, publish budget. Issuance budget
    // (at most 3 per window) is counted at issuance coordinator-side;
    // run_index range was enforced at 8a. At most one cell-publishing
    // response per window; partial publish is terminal.
    if (entries.length < windowCfg.min_total_points) {
      return reject(400, '9', 'set_floor');
    }
    let budget = budgetByWindow.get(windowCfg.window_id);
    if (!budget) {
      budget = { inFlight: false, published: false };
      budgetByWindow.set(windowCfg.window_id, budget);
    }
    if (budget.inFlight || budget.published) return reject(429, '9', 'budget');
    // Step 10: normalization self-check on fixed constants, zero reads.
    if (!normalizationSelfCheck()) return reject(500, '10', 'internal');

    // Step 11: store reads, first reads in the gate. Kill/window is
    // re-checked before each store; closed mid-run aborts generic
    // INCOMPLETE with no partial rates. A store that cannot complete
    // is unavailable with no cells; other complete stores may publish
    // a labeled partial, which is terminal for the window.
    budget.inFlight = true;
    try {
      if (!stores.length) return reject(503, '11', 'incomplete');
      const storeResults = [];
      for (const store of stores) {
        let current = null;
        try { current = getWindowConfig(); } catch { current = null; }
        if (!validWindowConfig(current, nowSeconds()) ||
            current.window_id !== windowCfg.window_id) {
          return reject(503, '11', 'incomplete');
        }
        let records = null;
        try { records = await store.read(); } catch { records = null; }
        if (!Array.isArray(records)) {
          storeResults.push({ id: store.id, status: 'unavailable', counts: null });
          continue;
        }
        // Step 12 per store: classify each record by HMAC lookup of its
        // normalized points against the signed registry set. Point
        // values are transient; only class counts leave this loop.
        const counts = Object.fromEntries(CLASSES.map((c) => [c, 0]));
        for (const record of records) {
          const points = [];
          for (const point of (record && record.points) || []) {
            if (!point || point.state === 'absent') { points.push({ state: 'absent' }); continue; }
            if (point.state === 'malformed') { points.push({ state: 'malformed' }); continue; }
            const normalized = point.channel === 'phone'
              ? normalizePhone(point.value)
              : point.channel === 'email' ? normalizeEmail(point.value) : null;
            if (!normalized) { points.push({ state: 'malformed' }); continue; }
            const digest = crypto.createHmac('sha256', ephemeralKey)
              .update(point.channel + ':' + normalized, 'ascii').digest('hex');
            points.push({ state: 'wellformed', band: lookup.get(point.channel + ':' + digest) || null });
          }
          counts[classifyRecord(points)]++;
        }
        storeResults.push({ id: store.id, status: 'complete', counts });
      }
      const complete = storeResults.filter((s) => s.status === 'complete');
      if (!complete.length) return reject(503, '11', 'incomplete');
      const publishedStores = storeResults.map((s) => s.status === 'complete'
        ? { id: s.id, status: 'complete', ...suppressPartition(s.counts) }
        : { id: s.id, status: 'unavailable', cells: null, denominator: null });
      const anyCells = publishedStores.some((s) => s.cells &&
        Object.values(s.cells).some((v) => v !== 'suppressed'));
      if (anyCells) budget.published = true; // partial publish is terminal
      return finish(200, '12', 'ok', {
        ok: true,
        run_nonce: m.run_nonce,
        registry_epoch: m.registry_epoch,
        partial: complete.length !== storeResults.length,
        stores: publishedStores,
        caveats: [
          'distinct_points_not_people',
          'E_identity_unique_only',
          'secondary_flags_unknown/not_measured_v1',
          'suppression_k5_suppressed_only',
        ],
      });
    } finally {
      budget.inFlight = false;
    }
  };
}

const handler = createHandler();

module.exports = {
  handler,
  createHandler,
  encodeManifest,
  decodeManifest,
  verifySignature,
  kidBytesForSpki,
  ephemeralCommitment,
  merkleRoot,
  normalizePhone,
  normalizeEmail,
  normalizationSelfCheck,
  classifyRecord,
  createStoreAdapters,
  STORE_IDS,
  suppressPartition,
  parseJsonStrict,
  b64urlDecodeStrict,
  FIELDS,
  EXPECTED_VERSIONS,
  PINNED_KIDS,
  CAPS,
};
