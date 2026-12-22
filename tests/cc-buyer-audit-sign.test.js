// Synthetic tests for the buyer audit signing page. Published test vectors
// only; no real passphrase or key. Run: node tests/cc-buyer-audit-sign.test.js
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
// Retained vendored source, imported by this test only for provenance
// comparison. The shipped page must not reference or load it.
import { WORDLIST as VENDOR_WORDLIST } from '../vendor/argon2id-ed25519.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const html = readFileSync(join(root, 'buyer-audit-sign.html'), 'utf8');
const pageSrc = readFileSync(join(root, 'buyer-audit-sign.js'), 'utf8');
const vendorBytes = readFileSync(join(root, 'vendor/argon2id-ed25519.js'));
const headers = readFileSync(join(root, '_headers'), 'utf8');
const selfSrc = readFileSync(fileURLToPath(import.meta.url), 'utf8');

let passed = 0;
let failed = 0;
function check(id, cond, detail = '') {
  if (cond) { passed++; console.log('PASS', id, detail); }
  else { failed++; console.log('FAIL', id, detail); }
}
const hex = (b) => Buffer.from(b).toString('hex');
const unhex = (h) => Uint8Array.from(Buffer.from(h, 'hex'));
const sha256hex = (b) => createHash('sha256').update(b).digest('hex');
const sri384 = (b) =>
  'sha384-' + createHash('sha384').update(b).digest('base64');

// The shipped page is one SRI-protected bundle: vendored code plus signing
// logic, no imports, no exports. Load it whole, without a document, so the
// pure functions can be exercised exactly as shipped.
let randomQueue = [];
const pageCrypto = {
  subtle: globalThis.crypto.subtle,
  getRandomValues(arr) {
    if (randomQueue.length > 0) { arr[0] = randomQueue.shift(); return arr; }
    return globalThis.crypto.getRandomValues(arr);
  },
};
check('PAGE-NO-IMPORTS-OR-EXPORTS',
  !/^import /m.test(pageSrc) && !/^export /m.test(pageSrc) &&
  !pageSrc.includes("from './vendor/"));
const context = vm.createContext({
  crypto: pageCrypto, btoa, atob, TextEncoder, Uint8Array, Uint16Array,
  DataView, BigInt, Number, String, Array, Object, Math, Date, RegExp,
  Error, Promise, Set, Map, JSON, performance, setTimeout, clearTimeout,
});
vm.runInContext(pageSrc + '\n;this.api = { FIELDS, encodeManifest,' +
  ' decodeManifest, validateManifest, approveCheck, parsePasteCode,' +
  ' displayValue, normalizePassphrase, deriveSeed, kidFromSeed,' +
  ' validatePinnedRecord, deviceSupported, generateWords, benchmarkGate,' +
  ' bytesToB64url, b64urlToBytes, bytesToHex, hexToBytes, hashCheck12,' +
  ' argon2idAsync, getPublicKeyAsync, signAsync, verifyAsync, WORDLIST };',
  context);
const api = context.api;

// ---------- wordlist ----------
check('WORDLIST-COUNT-UNIQUE-SHAPE', api.WORDLIST.length === 7776 &&
  new Set(api.WORDLIST).size === 7776 &&
  api.WORDLIST.every((w) => /^[a-z]{1,32}$/.test(w)));
check('WORDLIST-BUNDLE-EQUALS-VENDOR-SOURCE',
  api.WORDLIST.join('\n') === VENDOR_WORDLIST.join('\n'));
check('WORDLIST-SHA256-PINNED',
  sha256hex(api.WORDLIST.join('\n') + '\n') ===
  '68b2bfb634db5c6b82357caee11c0a6c3bb1551a04c4eda598efbc570ca9fc6f');
check('WORDLIST-MODIFIED-ENTRIES',
  ['dropdown', 'felttip', 'tshirt', 'yoyostring', 'yoyo']
    .every((w) => api.WORDLIST.includes(w)) &&
  !api.WORDLIST.some((w) => w.includes('-')));

// ---------- normalization ----------
const PHRASE = 'synthetic vector alpha bravo charlie delta echo';
for (const v of [PHRASE, '  SYNTHETIC   VECTOR alpha\tbravo  charlie delta echo  ',
  '\tSynthetic Vector Alpha Bravo Charlie Delta Echo\t',
  'synthetic vector alpha bravo charlie delta ECHO']) {
  check('NORMALIZE-VALID', api.normalizePassphrase(v) === PHRASE,
    JSON.stringify(v.slice(0, 24)));
}
const invalid = [
  'synthetic vector alpha bravo charlie delta',
  'synthetic vector alpha bravo charlie delta echo foxtrot',
  'synthetic vector alpha bravo charlie delta echo1',
  'synthetic vector alpha bravo charlie delta ech-o',
  'synthetic vector alpha bravo charlie delta echo\u2019',
  'synthetic\u00a0vector alpha bravo charlie delta echo',
  'synth\u00e9tic vector alpha bravo charlie delta echo',
  'synthetic vector alpha bravo charlie delta echo\n',
  '', '   \t  ',
  'a'.repeat(33) + ' vector alpha bravo charlie delta echo',
];
invalid.forEach((v, i) => {
  let refused = false;
  try { api.normalizePassphrase(v); } catch { refused = true; }
  check('NORMALIZE-INVALID-' + i, refused);
});

// ---------- derivation vectors V1-V4 ----------
const SALT1 = '000102030405060708090a0b0c0d0e0f';
const SALT2 = '101112131415161718191a1b1c1d1e1f';
async function pageVector(phrase, saltHex) {
  const seed = await api.deriveSeed(phrase, unhex(saltHex));
  const derived = await api.kidFromSeed(seed);
  return { seed, ...derived };
}
const v1 = await pageVector(PHRASE, SALT1);
check('V1-SEED', hex(v1.seed) ===
  '39fb59d3a43c031a66425ebddedb3370006d29ff2c10f2fb14d566c9f76df02d');
check('V1-SPKI', hex(v1.spki) ===
  '302a300506032b6570032100ebc317635e1e1d1c35adefeda51d0b39e69fd7c5c6470a7489e3c4cc00a18dd1');
check('V1-KID', hex(v1.kid) === 'ba1ee9de68f8398eb67273cabe2c35bd' &&
  api.bytesToB64url(v1.kid) === 'uh7p3mj4OY62cnPKviw1vQ');
check('V1-SPKI-SHA256', hex(v1.digest) ===
  'ba1ee9de68f8398eb67273cabe2c35bd6838a8cf810c72938f3ba309f39f73c4');
// V2 floor parameters bind the output; page itself never derives at floor.
{
  const domain = Buffer.from('CC-BUYER-AUDIT-SIGN-DERIVATION-v1', 'ascii');
  const msg = Buffer.concat([domain, Buffer.from([0]),
    Buffer.from(PHRASE, 'ascii')]);
  const seed = await api.argon2idAsync(msg, unhex(SALT1), {
    t: 3, m: 65536, p: 1, dkLen: 32, version: 0x13,
    maxmem: 256 * 1024 * 1024,
  });
  check('V2-FLOOR-SEED', hex(seed) ===
    'e68f29dc524f1e82f020d701fe7240e19b272681fda5c65939df8559ecce3d02');
  const derived = await api.kidFromSeed(seed);
  check('V2-FLOOR-KID', hex(derived.kid) ===
    'c44f3c185150c008bff3c1994d6f2262');
}
const v3 = await pageVector(PHRASE, SALT2);
check('V3-SEED-KID', hex(v3.seed) ===
  '7de0b4908c243c0acf1a459ef70b955666f4cc3f23c5f8e3cb384d80b12a71ea' &&
  hex(v3.kid) === 'e0a8abb79f7d81c1fa1493c64458d703');
const v4 = await pageVector(
  'synthetic vector alpha bravo charlie delta foxtrot', SALT1);
check('V4-WRONG-PASSPHRASE-KID', hex(v4.seed) ===
  'd961481bbdd498f68e1ce03fcaa321d3072ff1aa4fd3485405794a920a475a27' &&
  hex(v4.kid) === 'f8c5cc9faa40148070c9963c60d5cc62' &&
  hex(v4.kid) !== hex(v1.kid));
check('WRONG-PASSPHRASE-GENERIC-REFUSAL-SOURCE',
  pageSrc.includes("const GENERIC_REFUSAL = 'Refused. No signature produced.'") &&
  pageSrc.includes('setStatus(GENERIC_REFUSAL)'));
{
  const message = Buffer.from(
    'variant-d-derivation-freeze-synthetic-message-v1', 'ascii');
  const sig = await api.signAsync(message, v1.seed);
  check('SIGNATURE-VECTOR', hex(sig) ===
    '3fc069cf28f91afe691478b39ddd9ed277ba55e1c98324ec9758d4dc734b8cc860d334f580ed877055d6b10e879685c8da3b471466f84eda71dd48a13543ba03');
  check('SIGNATURE-VERIFIES', await api.verifyAsync(sig, message, v1.pub));
}

// ---------- pinned parameters / records ----------
const signingRegion = pageSrc.slice(
  pageSrc.indexOf('// ===== SIGNING PAGE LOGIC'));
check('PARAMS-PINNED-TARGET-ONLY',
  signingRegion.includes('const PINNED_M_KIB = 131072;') &&
  signingRegion.includes('const PINNED_T = 3;') &&
  signingRegion.includes('const PINNED_P = 1;') &&
  !signingRegion.includes('65536'));
const syntheticRecord = {
  derivation_version: 1, m_kib: 131072, t: 3, p: 1, salt_hex: SALT1,
  kid_text: 'uh7p3mj4OY62cnPKviw1vQ',
  spki_b64url: 'MCowBQYDK2VwAyEA68MXY14eHRw1re_tpR0LOeaf18XGRwp0iePEzAChjdE',
};
check('PINNED-RECORD-ACCEPTS-V1',
  await api.validatePinnedRecord(syntheticRecord));
check('PINNED-RECORD-REJECTS-FLOOR',
  !(await api.validatePinnedRecord({ ...syntheticRecord, m_kib: 65536 })));
check('PINNED-RECORD-REJECTS-VERSION',
  !(await api.validatePinnedRecord(
    { ...syntheticRecord, derivation_version: 2 })));
check('PINNED-RECORD-REJECTS-KID-MISMATCH',
  !(await api.validatePinnedRecord(
    { ...syntheticRecord, kid_text: 'xE88GFFQwAi_88GZTW8iYg' })));
check('NO-PINNED-RECORDS-SHIPPED',
  pageSrc.includes('const PINNED_RECORDS = [];'));

// ---------- manifest WYSIWYS ----------
function fixtureFields() {
  return {
    manifest_version: 1, audience: 'cc-buyer-audit-export',
    environment: 'production', kid: unhex('ba1ee9de68f8398eb67273cabe2c35bd'),
    window_id: new Uint8Array(16).fill(0x22),
    run_nonce: new Uint8Array(16).fill(0x33),
    run_index: 1, issued_at: 1767225600, expires_at: 1767225900,
    registry_version: 'synthetic-registry-v1', registry_epoch: 1,
    classifier_version: 'synthetic-classifier-v1',
    normalization_version: 'synthetic-normalization-v1',
    flag_band_version: 'synthetic-flag-band-v1',
    allowlist_version: 'synthetic-allowlist-v1',
    suppression_version: 'synthetic-suppression-v1', schema_version: '1.0',
    issued: 6545, live: 6522, tombstones: 23, unresolved: 8,
    parked_items: 9, links: 123, separations: 54,
    phone_points: 29830, email_points: 16716,
    'band_counts.phone.E': 29300, 'band_counts.phone.Q': 455,
    'band_counts.phone.T': 50, 'band_counts.phone.P': 25,
    'band_counts.email.E': 16400, 'band_counts.email.Q': 264,
    'band_counts.email.T': 35, 'band_counts.email.P': 17,
    merkle_root: unhex(
      '4042c9df0ed0b5734ee238676bf2a37ab9a541754fe44b528cafe34076cbab54'),
    ephemeral_key_commitment: new Uint8Array(32).fill(0x44),
  };
}
{
  const fields = fixtureFields();
  fields.kid = new Uint8Array(16).fill(0x11);
  const bytes = api.encodeManifest(fields);
  check('VEC-674-ENCODE', bytes.length === 674 && sha256hex(bytes) ===
    'eab5ddef88f5a67dd77e16c55c513766fee86d8b60bc74174a1d4605b254afe7',
    bytes.length + 'B');
}
const fields = fixtureFields();
const displayed = api.encodeManifest(fields);
const decoded = api.decodeManifest(displayed);
check('MANIFEST-36-FIELDS', api.FIELDS.length === 36 &&
  api.FIELDS.every(([, name, type]) =>
    api.displayValue(name, type, decoded[name]).length > 0));
check('MANIFEST-REENCODE-IDENTICAL',
  hex(api.encodeManifest(decoded)) === hex(displayed));
check('MANIFEST-VALIDATES', api.validateManifest(decoded) === true);
check('APPROVE-UNMUTATED', api.approveCheck(displayed, decoded) === true);
for (const [, name, type] of api.FIELDS) {
  const mutated = {};
  for (const [, n, t] of api.FIELDS) {
    mutated[n] = (t === 'raw16' || t === 'raw32')
      ? Uint8Array.from(decoded[n]) : decoded[n];
  }
  if (type === 'int') mutated[name] = decoded[name] + 1;
  else if (type === 'string') {
    mutated[name] = decoded[name].slice(0, -1) +
      (decoded[name].endsWith('x') ? 'y' : 'x');
  } else mutated[name][0] ^= 1;
  check('MUTATION-REFUSED-' + name,
    api.approveCheck(displayed, mutated) === false);
}
{
  const paste = api.bytesToB64url(displayed) + '.' +
    (await api.hashCheck12(displayed));
  check('PASTE-CODE-ROUNDTRIP',
    hex(await api.parsePasteCode(paste)) === hex(displayed));
  let refused = false;
  try {
    await api.parsePasteCode(paste.slice(0, -1) +
      (paste.endsWith('0') ? '1' : '0'));
  } catch { refused = true; }
  check('PASTE-CODE-TAMPER-REFUSED', refused);
}

// ---------- device + benchmark gates ----------
const chromeUa = 'Mozilla/5.0 (Linux; Android 17; SM-S938U) ' +
  'AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Mobile Safari/537.36';
check('DEVICE-S25-CHROME-PASS', api.deviceSupported(chromeUa, '') === true);
check('DEVICE-S25-CHROME-HINT-PASS', api.deviceSupported(
  chromeUa.replace('SM-S938U', 'K'), 'SM-S938U') === true);
check('DEVICE-WEBVIEW-FAIL', api.deviceSupported(
  chromeUa.replace('SM-S938U', 'SM-S938U; wv'), '') === false);
check('DEVICE-SAMSUNG-BROWSER-FAIL', api.deviceSupported(
  chromeUa + ' SamsungBrowser/29.0', '') === false);
check('DEVICE-MAC-SAFARI-FAIL', api.deviceSupported(
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 ' +
  '(KHTML, like Gecko) Version/26.0 Safari/605.1.15', '') === false);
check('DEVICE-OTHER-ANDROID-FAIL', api.deviceSupported(
  chromeUa.replace('SM-S938U', 'Pixel 10'), '') === false);
check('BENCHMARK-GATE-PASS',
  api.benchmarkGate([1800, 1700, 1900, 1750, 1850], true) === true);
check('BENCHMARK-GATE-MEDIAN-FAIL',
  api.benchmarkGate([2100, 2200, 2001, 1900, 1800], true) === false);
check('BENCHMARK-GATE-SEED-FAIL',
  api.benchmarkGate([100, 100, 100, 100, 100], false) === false);
check('BENCHMARK-GATE-COUNT-FAIL',
  api.benchmarkGate([100, 100, 100], true) === false);

// ---------- enrollment word generation (rejection sampling) ----------
{
  randomQueue = [65535, 62208, 0, 1, 2, 3, 4, 5, 6];
  const phrase = api.generateWords();
  check('GENERATE-WORDS-REJECTION-SAMPLING',
    phrase === api.WORDLIST.slice(0, 7).join(' '), phrase);
  check('GENERATE-WORDS-SHAPE',
    /^[a-z]{1,32}( [a-z]{1,32}){6}$/.test(api.generateWords()));
}

// ---------- SRI: one bundle, one integrity attribute ----------
// Static module imports cannot carry SRI, so vendored code and signing
// logic ship as this single module; the one integrity attribute pins both.
const integrityAttrs = [...html.matchAll(/integrity="(sha384-[^"]+)"/g)]
  .map((m) => m[1]);
check('SRI-ONE-ATTR', integrityAttrs.length === 1);
check('SRI-BUNDLE-MATCHES',
  integrityAttrs[0] === sri384(Buffer.from(pageSrc, 'utf8')));
check('HTML-REFERENCES-ONLY-BUNDLE',
  !html.includes('vendor/') &&
  html.includes('<script type="module" src="buyer-audit-sign.js"'));
{
  // Bundled vendored region is the retained source with only the five
  // `export ` prefixes removed — nothing else may drift.
  const vendoredRegion = pageSrc.slice(
    pageSrc.indexOf('// ===== BUNDLED VENDORED CODE'),
    pageSrc.indexOf('// ===== SIGNING PAGE LOGIC'));
  const expectedVendored = vendorBytes.toString('utf8')
    .replace(/^export const /gm, 'const ').replace(/\n+$/, '\n');
  check('BUNDLE-VENDORED-REGION-EXACT',
    vendoredRegion.includes(expectedVendored));
  const pageBytes = Buffer.from(pageSrc, 'utf8');
  const vendorTamper = Buffer.from(pageBytes);
  const abacusAt = pageBytes.indexOf('abacus');
  vendorTamper[abacusAt] = 'b'.charCodeAt(0); // abacus -> bbacus, 1 byte
  check('SRI-TAMPERED-VENDORED-REGION-MISMATCH',
    abacusAt > 0 && abacusAt < pageSrc.indexOf('// ===== SIGNING PAGE LOGIC') &&
    sri384(vendorTamper) !== integrityAttrs[0]);
  const signingTamper = Buffer.from(pageBytes);
  signingTamper[signingTamper.length - 2] ^= 1;
  check('SRI-TAMPERED-SIGNING-REGION-MISMATCH',
    sri384(signingTamper) !== integrityAttrs[0]);
}
check('HTML-SCRIPTS-EXTERNAL-MODULES',
  (html.match(/<script /g) || []).length === 1 &&
  (html.match(/<script type="module" src="/g) || []).length === 1 &&
  !html.includes('<form'));
check('HTML-AUTOCOMPLETE-OFF',
  (html.match(/autocomplete="off"/g) || []).length >= 3 &&
  html.includes('type="password"'));

// ---------- headers ----------
const exactCsp = "default-src 'none'; script-src 'self'; style-src 'self'; " +
  "connect-src 'none'; form-action 'none'; base-uri 'none'; " +
  "frame-ancestors 'none'";
check('HEADERS-EXACT-SIGNING-BLOCK', headers ===
  '/buyer-audit-sign.html\n  Content-Security-Policy: ' + exactCsp +
  '\n  Cache-Control: no-store\n');
check('CSP-NO-WASM-EVAL-TOKEN',
  !headers.includes('wasm' + '-unsafe-eval') &&
  !html.includes('wasm' + '-unsafe-eval'));

// ---------- grep-zero ----------
const frag = (...parts) => parts.join('');
const hookPatterns = [
  frag('__', 'VD', '_SYN', 'THETIC__'), frag('__', 'VD', '_'),
  frag('syn', 'thetic-', 'kid'), frag('test', 'Hook'),
  frag('data', '-test'), frag('win', 'dow.__'), frag('glob', 'alThis.__'),
];
const shipped = {
  html, page: pageSrc, vendor: vendorBytes.toString('utf8'),
  headers, test: selfSrc,
};
for (const [label, text] of Object.entries(shipped)) {
  for (const pattern of hookPatterns) {
    check('GREP-ZERO-HOOK-' + label, !text.includes(pattern), pattern);
  }
}
const bannedEverywhere = [
  frag('ev', 'al('), frag('Func', 'tion('), frag('fet', 'ch('),
  frag('XML', 'HttpRequest'), frag('Web', 'Socket'),
  frag('send', 'Beacon'), frag('Wor', 'ker'), frag('Web', 'Assembly'),
  frag('imp', 'ort('), frag('con', 'sole.'), frag('local', 'Storage'),
  frag('session', 'Storage'), frag('indexed', 'DB'),
  frag('document', '.cookie'), frag('service', 'Worker'),
];
for (const label of ['html', 'page', 'vendor']) {
  for (const pattern of bannedEverywhere) {
    check('GREP-ZERO-BANNED-' + label, !shipped[label].includes(pattern),
      pattern);
  }
}
const bannedFirstParty = [
  frag('associated', 'Data'), frag('personali', 'zation'), frag('ke', 'y:'),
];
for (const [label, text] of [['html', html],
  ['page-signing-region', signingRegion]]) {
  for (const pattern of bannedFirstParty) {
    check('GREP-ZERO-FIRSTPARTY-' + label,
      !text.includes(pattern), pattern);
  }
}
check('PAGE-NO-EXPORTS', !/^export /m.test(pageSrc));

console.log('TOTAL PASS ' + passed + ' FAIL ' + failed);
if (failed > 0) process.exit(1);
