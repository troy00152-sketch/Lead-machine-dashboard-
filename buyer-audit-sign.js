// Buyer audit signing page — SINGLE SRI-PROTECTED BUNDLE.
// This one module contains, in order: (1) the vendored Argon2id/Ed25519/
// wordlist code and (2) the signing-page logic. It has no imports and no
// exports, so the single integrity attribute on its script tag in
// buyer-audit-sign.html pins every byte that can execute on the signing
// path. (Static module imports cannot carry SRI; a separate SRI tag does
// not pin an imported module — that bypass is why this bundle exists.)
// Vendored section provenance: byte-identical to the retained vendored
// source file (SHA-256
// 3938e4e7d12e8573a3fb6826237da027e9b77a80d55b28dab4fe5a91f242f950)
// except the `export ` prefix removed from its five declarations. That
// source file is retained for provenance only and is not referenced or
// loaded by the signing page. Any change to either section changes this
// file's hash and requires a new SRI value in the HTML, proven by the
// signing test suite and a browser tamper re-proof before deploy.
//
// ===== BUNDLED VENDORED CODE (see provenance note above) =====
// argon2id-ed25519.js — Variant D vendored bundle (PREP ASSEMBLY, synthetic phase).
// Assembled deterministically by assemble-bundle.mjs (prep area, never shipped)
// from pinned inputs; rebuild must be byte-identical. Do not hand-edit.
// Contents: @noble/hashes 2.5.1 (Argon2id, pure JS) + @noble/ed25519 3.3.0
// (pure Ed25519, async WebCrypto SHA-512) + EFF Large Wordlist modified v1
// (7,776 words). No network, storage, or logging code is added by assembly.
//
// Input pins (SHA-256):
//   @noble/hashes/utils.js 35236B 5b3845842f4fb7c85cf33eb1071ed1d8db73a7405a72e17223c1d74b6e78f212
//   @noble/hashes/_u64.js 5012B 7d77cd3ac53dff972d8b1287c179a704c073f1699c9b9ecb701bec6d37d29c04
//   @noble/hashes/_blake.js 2357B c96a6beb67b88468af0382109bad1bd81e1262a59d2bbbec389043c388d29f46
//   @noble/hashes/_md.js 11374B 42e514786ef8c7f68c07c9c421a3163541106fd1bec17b97ca3237335cce1807
//   @noble/hashes/blake2.js 35305B 82f0c96f5340aa68ee1c8406c751dea6224077e4016ebe30143d28751649b0de
//   @noble/hashes/argon2.js 36331B 571efbae4b89c5c5ce644fd5baa68e46e216bd072075febde2e5143fadbe0206
//   @noble/hashes/LICENSE 1109B 4f221aee6e072336700c408c68ab3b96a3fc09f6aebe6f48f1bd99e5ef13faec
//   @noble/ed25519/index.js 42114B ab85298d5cd18c9c8809ae638d2f92dcc4632fed89593f72c4f182af54862e80
//   @noble/ed25519/LICENSE 1109B 394c2e6e5552e5dba202bee6390b9d6aa2754d657f5b9869e83b3d265a315501
//   eff-large-modified-v1.txt 62146B 68b2bfb634db5c6b82357caee11c0a6c3bb1551a04c4eda598efbc570ca9fc6f
//
// Wordlist attribution: EFF Large Wordlist, Electronic Frontier Foundation
// (2016), CC BY 3.0 US, https://www.eff.org/files/2016/07/18/eff_large_wordlist.txt
// (original SHA-256 addd35536511597a02fa0a9ff1e5284677b8883b83e986e43f15a3db996b903e).
// Modifications (exactly four): drop-down>dropdown, felt-tip>felttip,
// t-shirt>tshirt, yo-yo>yoyostring. Canonical list SHA-256
// 68b2bfb634db5c6b82357caee11c0a6c3bb1551a04c4eda598efbc570ca9fc6f.
//
// ===== @noble/hashes LICENSE (MIT) =====
// The MIT License (MIT)
//
// Copyright (c) 2022 Paul Miller (https://paulmillr.com)
//
// Permission is hereby granted, free of charge, to any person obtaining a copy
// of this software and associated documentation files (the “Software”), to deal
// in the Software without restriction, including without limitation the rights
// to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
// copies of the Software, and to permit persons to whom the Software is
// furnished to do so, subject to the following conditions:
//
// The above copyright notice and this permission notice shall be included in
// all copies or substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED “AS IS”, WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
// IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
// FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
// AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
// LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
// OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
// THE SOFTWARE.
//
// ===== @noble/ed25519 LICENSE (MIT) =====
// The MIT License (MIT)
//
// Copyright (c) 2019 Paul Miller (https://paulmillr.com)
//
// Permission is hereby granted, free of charge, to any person obtaining a copy
// of this software and associated documentation files (the “Software”), to deal
// in the Software without restriction, including without limitation the rights
// to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
// copies of the Software, and to permit persons to whom the Software is
// furnished to do so, subject to the following conditions:
//
// The above copyright notice and this permission notice shall be included in
// all copies or substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED “AS IS”, WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
// IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
// FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
// AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
// LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
// OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
// THE SOFTWARE.
const hashesModule = (() => {
// ----- vendored @noble/hashes/utils.js (MIT) -----
/**
 * Checks if something is Uint8Array. Be careful: nodejs Buffer will return true.
 * @param a - value to test
 * @returns `true` when the value is a Uint8Array-compatible view.
 * @example
 * Check whether a value is a Uint8Array-compatible view.
 * ```ts
 * isBytes(new Uint8Array([1, 2, 3]));
 * ```
 */
function isBytes(a) {
    // Plain `instanceof Uint8Array` is too strict for some Buffer / proxy / cross-realm cases.
    // The fallback still requires a real ArrayBuffer view, so plain
    // JSON-deserialized `{ constructor: ... }` spoofing is rejected, and
    // `BYTES_PER_ELEMENT === 1` keeps the fallback on byte-oriented views.
    return (a instanceof Uint8Array ||
        (ArrayBuffer.isView(a) &&
            a.constructor.name === 'Uint8Array' &&
            'BYTES_PER_ELEMENT' in a &&
            a.BYTES_PER_ELEMENT === 1));
}
// Shared error-message prefix builder. Only called on throw paths, so assert
// success paths never pay for the string concatenation.
const atitle = (title) => (title ? `"${title}" ` : '');
const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
/**
 * Asserts something is a non-negative integer.
 * @param n - number to validate
 * @param title - label included in thrown errors
 * @returns The validated number.
 * @throws On wrong argument types. {@link TypeError}
 * @throws On wrong argument ranges or values. {@link RangeError}
 * @example
 * Validate a non-negative integer option.
 * ```ts
 * anumber(32, 'length');
 * ```
 */
function anumber(n, title = '') {
    if (typeof n !== 'number')
        throw new TypeError(atitle(title) + 'expected number, got ' + typeof n);
    if (!Number.isSafeInteger(n) || n < 0)
        throw new RangeError(atitle(title) + 'expected integer >= 0, got ' + n);
    return n;
}
/**
 * Validates an output length for APIs that allocate their own output.
 * @param length - Requested number of bytes.
 * @param title - Argument name used in errors.
 * @returns The validated length.
 * @throws If the length is not a number. {@link TypeError}
 * @throws If the length is invalid or reaches 512 MiB. {@link RangeError}
 * @example
 * ```ts
 * import { _checkOutputLength } from '@noble/hashes/utils.js';
 * const out = new Uint8Array(_checkOutputLength(32));
 * ```
 * @internal
 */
function _checkOutputLength(length, title = 'outputLen') {
    anumber(length, title);
    if (length >= 2 ** 29)
        throw new RangeError(atitle(title) + 'expected fewer than 2^29 bytes');
    return length;
}
/**
 * Asserts something is a boolean.
 * @param value - value to validate
 * @param title - label included in thrown errors
 * @returns The validated boolean.
 * @throws On wrong argument types. {@link TypeError}
 * @example
 * Validate a boolean option.
 * ```ts
 * abool(true, 'enableXOF');
 * ```
 */
function abool(value, title = '') {
    if (typeof value !== 'boolean')
        throw new TypeError(atitle(title) + 'expected boolean, got type=' + typeof value);
    return value;
}
/**
 * Asserts something is Uint8Array.
 * @param value - value to validate
 * @param length - optional exact length constraint
 * @param title - label included in thrown errors
 * @returns The validated byte array.
 * @throws On wrong argument types. {@link TypeError}
 * @throws On wrong argument ranges or values. {@link RangeError}
 * @example
 * Validate that a value is a byte array.
 * ```ts
 * abytes(new Uint8Array([1, 2, 3]));
 * ```
 */
function abytes(value, length, title = '') {
    // Success path first: this runs at the start of every update() / digestInto(), and the
    // common `abytes(data)` form must not pay for length handling it does not use.
    if (isBytes(value) && (length === undefined || value.length === length))
        return value;
    // Error path: recompute freely to build the exact message.
    if (length !== undefined)
        anumber(length, 'length');
    const bytes = isBytes(value);
    const ofLen = length !== undefined ? ` of length ${length}` : '';
    const got = bytes ? `length=${value.length}` : `type=${typeof value}`;
    const message = atitle(title) + 'expected Uint8Array' + ofLen + ', got ' + got;
    if (!bytes)
        throw new TypeError(message);
    throw new RangeError(message);
}
/**
 * Copies bytes into a fresh Uint8Array.
 * Buffer-style slices can alias the same backing store, so callers that need ownership should copy.
 * @param bytes - source bytes to clone
 * @returns Freshly allocated copy of `bytes`.
 * @throws On wrong argument types. {@link TypeError}
 * @example
 * Clone a byte array before mutating it.
 * ```ts
 * const copy = copyBytes(new Uint8Array([1, 2, 3]));
 * ```
 */
function copyBytes(bytes) {
    // `Uint8Array.from(...)` would also accept arrays / other typed arrays. Keep this helper strict
    // because callers use it at byte-validation boundaries before mutating the detached copy.
    return Uint8Array.from(abytes(bytes));
}
/**
 * Asserts something is a wrapped hash constructor.
 * @param h - hash constructor to validate
 * @throws On wrong argument types or invalid hash wrapper shape. {@link TypeError}
 * @throws On invalid hash metadata ranges or values. {@link RangeError}
 * @throws If the hash metadata allows empty outputs or block sizes. {@link Error}
 * @example
 * Validate a callable hash wrapper.
 * ```ts
 * import { ahash } from '@noble/hashes/utils.js';
 * import { sha256 } from '@noble/hashes/sha2.js';
 * ahash(sha256);
 * ```
 */
function ahash(h) {
    if (typeof h !== 'function' || typeof h.create !== 'function')
        throw new TypeError('expected hash wrapped by utils.createHasher');
    if (Object.prototype.hasOwnProperty.call(h, 'tupleMode') && h.tupleMode)
        throw new TypeError('expected a byte-stream hash');
    anumber(h.outputLen);
    anumber(h.blockLen);
    // HMAC and KDF callers treat these as real byte lengths; allowing zero lets fake wrappers pass
    // validation and can produce empty outputs instead of failing fast.
    if (h.outputLen < 1 || h.blockLen < 1)
        throw new Error('hash blockLen / outputLen must be >= 1');
}
// Brand check via the built-in tag: plain, null-prototype, class-instance, cross-realm and Proxy
// objects all report "[object Object]"; exotic built-ins (Date, Map, RegExp, Error, Promise, boxed
// primitives, ArrayBuffer, typed arrays, arguments...) report their own tag and are rejected
// instead of being silently treated as an empty options object.
const aobject = (value, label) => {
    if (value === null ||
        typeof value !== 'object' ||
        Array.isArray(value) ||
        Object.prototype.toString.call(value) !== '[object Object]')
        throw new TypeError(atitle(label === 'object' ? '' : label) + 'expected object, got type=' + typeof value);
};
const aopts = (value, label) => {
    aobject(value, label);
    // Prototype does not matter (class instances, null-prototype and cross-realm objects are
    // fine); known keys are checked one by one in checkOpts() instead.
    if (ArrayBuffer.isView(value))
        throw new TypeError(`"${label}" expected object, got ArrayBuffer view`);
    // Object.assign() treats an own "__proto__" source key as a write to the target's legacy
    // prototype setter. Reject it before merging so inherited option values cannot be injected.
    if (hasOwn(value, '__proto__'))
        throw new TypeError(`"${label}.__proto__" is not allowed`);
};
/**
 * Asserts a hash instance has not been destroyed or finished.
 * @param instance - hash instance to validate
 * @param checkFinished - whether to reject finalized instances
 * @throws If `checkFinished` is not a boolean. {@link TypeError}
 * @throws If the hash instance has already been destroyed or finalized. {@link Error}
 * @example
 * Validate that a hash instance is still usable.
 * ```ts
 * import { aexists } from '@noble/hashes/utils.js';
 * import { sha256 } from '@noble/hashes/sha2.js';
 * const hash = sha256.create();
 * aexists(hash);
 * ```
 */
function aexists(instance, checkFinished = true) {
    // Runs on every update()/digestInto(); the flags are library-owned booleans, so only their
    // truthiness is checked - re-validating their type per call was pure hot-path overhead.
    // `checkFinished` is caller-provided, so it must still be a real boolean.
    if (checkFinished !== true && checkFinished !== false)
        throw new TypeError('"checkFinished" expected boolean, got type=' + typeof checkFinished);
    if (instance.destroyed)
        throw new Error('hash was destroyed');
    if (checkFinished && instance.finished)
        throw new Error('digest() was already called');
}
/**
 * Asserts output is a sufficiently-sized byte array.
 * @param out - destination buffer
 * @param instance - hash instance providing output length
 * Oversized buffers are allowed; downstream code only promises to fill the first `outputLen` bytes.
 * @throws On wrong argument types. {@link TypeError}
 * @throws On wrong argument ranges or values. {@link RangeError}
 * @example
 * Validate a caller-provided digest buffer.
 * ```ts
 * import { aoutput } from '@noble/hashes/utils.js';
 * import { sha256 } from '@noble/hashes/sha2.js';
 * const hash = sha256.create();
 * aoutput(new Uint8Array(hash.outputLen), hash);
 * ```
 */
function aoutput(out, instance) {
    abytes(out, undefined, 'output');
    // `outputLen` is a library-owned readonly number; the negated comparison keeps failing fast
    // when it is missing/NaN (comparisons with undefined/NaN are false) without an anumber() call.
    const min = instance.outputLen;
    if (!(out.length >= min)) {
        throw new RangeError('"output" expected length >= ' + min);
    }
}
/**
 * Casts a typed array view to Uint8Array.
 * @param arr - source typed array
 * @returns Uint8Array view over the same buffer.
 * @example
 * Reinterpret a typed array as bytes.
 * ```ts
 * u8(new Uint32Array([1, 2]));
 * ```
 */
function u8(arr) {
    return new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength);
}
/**
 * Casts a typed array view to Uint32Array.
 * `arr.byteOffset` must already be 4-byte aligned or the platform
 * Uint32Array constructor will throw.
 * @param arr - source typed array
 * @returns Uint32Array view over the same buffer.
 * @example
 * Reinterpret a byte array as 32-bit words.
 * ```ts
 * u32(new Uint8Array(8));
 * ```
 */
function u32(arr) {
    return new Uint32Array(arr.buffer, arr.byteOffset, Math.floor(arr.byteLength / 4));
}
/**
 * Signed word view for SHA-3 and scrypt. Keep byte lengths full-width for large inputs.
 * @param arr - source view with a four-byte-aligned offset
 * @returns Signed view over the complete words in the source.
 * @internal
 */
function _i32(arr) {
    return new Int32Array(arr.buffer, arr.byteOffset, Math.floor(arr.byteLength / 4));
}
/**
 * Zeroizes typed arrays in place. Warning: JS provides no guarantees.
 * @param arrays - arrays to overwrite with zeros
 * @example
 * Zeroize sensitive buffers in place.
 * ```ts
 * clean(new Uint8Array([1, 2, 3]));
 * ```
 */
function clean(...arrays) {
    for (let i = 0; i < arrays.length; i++) {
        arrays[i].fill(0);
    }
}
/**
 * Creates a DataView for byte-level manipulation.
 * @param arr - source typed array
 * @returns DataView over the same buffer region.
 * @example
 * Create a DataView over an existing buffer.
 * ```ts
 * createView(new Uint8Array(4));
 * ```
 */
function createView(arr) {
    return new DataView(arr.buffer, arr.byteOffset, arr.byteLength);
}
/**
 * Rotate-right operation for uint32 values.
 * @param word - source word
 * @param shift - shift amount in bits
 * @returns Rotated word.
 * @example
 * Rotate a 32-bit word to the right.
 * ```ts
 * rotr(0x12345678, 8);
 * ```
 */
function rotr(word, shift) {
    return (word << (32 - shift)) | (word >>> shift);
}
/**
 * Rotate-left operation for uint32 values.
 * @param word - source word
 * @param shift - shift amount in bits
 * @returns Rotated word.
 * @example
 * Rotate a 32-bit word to the left.
 * ```ts
 * rotl(0x12345678, 8);
 * ```
 */
function rotl(word, shift) {
    return (word << shift) | ((word >>> (32 - shift)) >>> 0);
}
/** Whether the current platform is little-endian. */
const isLE = /* @__PURE__ */ (() => new Uint8Array(new Uint32Array([0x11223344]).buffer)[0] === 0x44)();
/**
 * Byte-swap operation for uint32 values.
 * @param word - source word
 * @returns Word with reversed byte order.
 * @example
 * Reverse the byte order of a 32-bit word.
 * ```ts
 * byteSwap(0x11223344);
 * ```
 */
function byteSwap(word) {
    return (((word << 24) & 0xff000000) |
        ((word << 8) & 0xff0000) |
        ((word >>> 8) & 0xff00) |
        ((word >>> 24) & 0xff));
}
/**
 * Conditionally byte-swaps one 32-bit word on big-endian platforms.
 * @param n - source word
 * @returns Original or byte-swapped word depending on platform endianness.
 * @example
 * Normalize a 32-bit word for host endianness.
 * ```ts
 * swap8IfBE(0x11223344);
 * ```
 */
const swap8IfBE = isLE
    ? (n) => n
    : (n) => byteSwap(n) >>> 0;
/**
 * Byte-swaps every word of a Uint32Array in place.
 * @param arr - array to mutate
 * @returns The same array after mutation; callers pass live state arrays here.
 * @example
 * Reverse the byte order of every word in place.
 * ```ts
 * byteSwap32(new Uint32Array([0x11223344]));
 * ```
 */
function byteSwap32(arr) {
    for (let i = 0; i < arr.length; i++) {
        arr[i] = byteSwap(arr[i]);
    }
    return arr;
}
/**
 * Conditionally byte-swaps a Uint32Array on big-endian platforms.
 * @param u - array to normalize for host endianness
 * @returns Original or byte-swapped array depending on platform endianness.
 *   On big-endian runtimes this mutates `u` in place via `byteSwap32(...)`.
 * @example
 * Normalize a word array for host endianness.
 * ```ts
 * swap32IfBE(new Uint32Array([0x11223344]));
 * ```
 */
const swap32IfBE = isLE
    ? (u) => u
    : byteSwap32;
// Built-in hex conversion https://caniuse.com/mdn-javascript_builtins_uint8array_fromhex
const hasHexBuiltin = /* @__PURE__ */ (() => 
// @ts-ignore
typeof Uint8Array.from([]).toHex === 'function' && typeof Uint8Array.fromHex === 'function')();
// Array where index 0xf0 (240) is mapped to string 'f0'
const hexes = /* @__PURE__ */ Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, '0'));
/**
 * Convert byte array to hex string.
 * Uses the built-in function when available and assumes it matches the tested
 * fallback semantics.
 * @param bytes - bytes to encode
 * @returns Lowercase hexadecimal string.
 * @throws On wrong argument types. {@link TypeError}
 * @example
 * Convert bytes to lowercase hexadecimal.
 * ```ts
 * bytesToHex(Uint8Array.from([0xca, 0xfe, 0x01, 0x23])); // 'cafe0123'
 * ```
 */
function bytesToHex(bytes) {
    abytes(bytes);
    // @ts-ignore
    if (hasHexBuiltin)
        return bytes.toHex();
    // `hex += hexes[byte]` per byte would keep millions of tiny string pieces alive for large
    // inputs. Joining 4096 bytes at a time adds one flat string per batch instead.
    // for-of (not an index loop) throws TypeError on detached buffers instead of returning ''.
    const batch = [];
    let hex = '';
    for (const byte of bytes) {
        batch.push(hexes[byte]);
        if (batch.length === 4096) {
            hex += batch.join('');
            batch.length = 0;
        }
    }
    return hex + batch.join('');
}
// Strict ASCII nibble parser: non-ASCII hex lookalikes are rejected as undefined.
// ASCII codes: '0'..'9' = 48..57, 'A'..'F' = 65..70, 'a'..'f' = 97..102.
// prettier-ignore
function asciiToBase16(ch) {
    return ch >= 48 && ch <= 57 ? ch - 48 // '2' => 50-48
        : ch >= 65 && ch <= 70 ? ch - (65 - 10) // 'B' => 66-(65-10)
            : ch >= 97 && ch <= 102 ? ch - (97 - 10) // 'b' => 98-(97-10)
                : undefined;
}
/**
 * Convert hex string to byte array. Uses built-in function, when available.
 * @param hex - hexadecimal string to decode
 * @returns Decoded bytes.
 * @throws On wrong argument types. {@link TypeError}
 * @throws On wrong argument ranges or values. {@link RangeError}
 * @example
 * Decode lowercase hexadecimal into bytes.
 * ```ts
 * hexToBytes('cafe0123'); // Uint8Array.from([0xca, 0xfe, 0x01, 0x23])
 * ```
 */
function hexToBytes(hex) {
    if (typeof hex !== 'string')
        throw new TypeError('hex string expected, got ' + typeof hex);
    if (hasHexBuiltin) {
        try {
            return Uint8Array.fromHex(hex);
        }
        catch (error) {
            if (error instanceof SyntaxError)
                throw new RangeError(error.message);
            throw error;
        }
    }
    const hl = hex.length;
    const al = hl / 2;
    if (hl % 2)
        throw new RangeError('hex string expected, got unpadded hex of length ' + hl);
    const array = new Uint8Array(al);
    for (let ai = 0, hi = 0; ai < al; ai++, hi += 2) {
        const n1 = asciiToBase16(hex.charCodeAt(hi)); // parse first char, multiply it by 16
        const n2 = asciiToBase16(hex.charCodeAt(hi + 1)); // parse second char
        if (n1 === undefined || n2 === undefined) {
            const char = hex[hi] + hex[hi + 1];
            throw new RangeError('hex string expected, got non-hex character "' + char + '" at index ' + hi);
        }
        array[ai] = n1 * 16 + n2; // example: 'A9' => 10*16 + 9
    }
    return array;
}
/**
 * Yields to the host task scheduler so timers, I/O, and rendering can make progress.
 * Uses the Web Scheduling API when available or `setTimeout` as a cross-platform fallback.
 * Host-task yields are much slower than microtasks (roughly 1ms with the timer fallback), so
 * async loops should use `asyncTick >= 10` to amortize scheduling overhead to about 10% while
 * still allowing other event-loop work to proceed.
 * @param onReject - optional cleanup invoked only if the host yield fails
 * @example
 * Yield to the next scheduler tick.
 * ```ts
 * await nextTick();
 * ```
 */
function nextTick(onReject) {
    const host = globalThis;
    if (typeof host.scheduler?.yield === 'function') {
        const promise = host.scheduler.yield();
        // Keep the original scheduler rejection; this handler exists only for cleanup.
        if (onReject)
            promise.catch(onReject);
        return promise;
    }
    return new Promise((resolve) => host.setTimeout(resolve, 0));
}
/**
 * Returns control to the host event loop every `tick` milliseconds to avoid blocking long loops.
 * @param iters - number of loop iterations to run
 * @param tick - maximum time slice in milliseconds
 * @param cb - callback executed on each iteration
 * @param onReject - optional cleanup invoked only if a host yield fails
 * @throws On wrong argument types. {@link TypeError}
 * @throws On wrong argument ranges or values. {@link RangeError}
 * @example
 * Run a loop that periodically yields back to the event loop.
 * ```ts
 * await asyncLoop(2, 0, () => {});
 * ```
 */
async function asyncLoop(iters, tick, cb, onReject) {
    anumber(iters, 'iters');
    anumber(tick, 'tick');
    if (typeof cb !== 'function')
        throw new TypeError('callback must be a function');
    // Callback is synchronous by contract; asyncLoop only yields between sync work windows.
    let ts = Date.now();
    for (let i = 0; i < iters; i++) {
        cb(i);
        // Date.now() is not monotonic, so in case if clock goes backwards we return return control too
        const diff = Date.now() - ts;
        if (diff >= 0 && diff < tick)
            continue;
        await nextTick(onReject);
        // Track only synchronous work time; scheduler delay after yielding is outside our budget.
        ts = Date.now();
    }
}
/**
 * Converts string to bytes using UTF8 encoding.
 * Built-in doesn't validate input to be string: we do the check.
 * Non-ASCII details are delegated to the platform `TextEncoder`.
 * @param str - string to encode
 * @returns UTF-8 encoded bytes.
 * @throws On wrong argument types. {@link TypeError}
 * @example
 * Encode a string as UTF-8 bytes.
 * ```ts
 * utf8ToBytes('abc'); // Uint8Array.from([97, 98, 99])
 * ```
 */
function utf8ToBytes(str) {
    if (typeof str !== 'string')
        throw new TypeError('string expected');
    const encoded = new TextEncoder().encode(str);
    try {
        // Copy into the current realm for Firefox extension contexts. Callers that own the returned
        // buffer can then wipe it independently of TextEncoder's temporary result.
        return new Uint8Array(encoded); // https://bugzil.la/1681809
    }
    finally {
        clean(encoded);
    }
}
/**
 * Helper for KDFs: consumes Uint8Array or string.
 * String inputs are UTF-8 encoded; byte-array inputs stay aliased to the caller buffer.
 * @param data - user-provided KDF input
 * @param errorTitle - label included in thrown errors
 * @returns Byte representation of the input.
 * @throws On wrong argument types. {@link TypeError}
 * @example
 * Normalize KDF input to bytes.
 * ```ts
 * kdfInputToBytes('password');
 * ```
 */
function kdfInputToBytes(data, errorTitle = '') {
    if (typeof data === 'string')
        return utf8ToBytes(data);
    return abytes(data, undefined, errorTitle);
}
/**
 * Copies several Uint8Arrays into one.
 * @param arrays - arrays to concatenate
 * @returns Concatenated byte array.
 * @throws On wrong argument types. {@link TypeError}
 * @example
 * Concatenate multiple byte arrays.
 * ```ts
 * concatBytes(new Uint8Array([1]), new Uint8Array([2]));
 * ```
 */
function concatBytes(...arrays) {
    let sum = 0;
    for (let i = 0; i < arrays.length; i++) {
        const a = arrays[i];
        abytes(a);
        sum += a.length;
    }
    const res = new Uint8Array(sum);
    for (let i = 0, pad = 0; i < arrays.length; i++) {
        const a = arrays[i];
        res.set(a, pad);
        pad += a.length;
    }
    return res;
}
/**
 * Validates declared required and optional field types on a plain object.
 * This walks field schemas and formats detailed errors, so avoid it on hot paths; use direct
 * one-line guards such as `abytes()`, `abool()`, or `anumber()` instead.
 * @param object - object to validate
 * @param fields - map of required field names to expected types
 * @param optFields - map of optional field names to expected types
 * @param title - label included in thrown errors
 * @throws On wrong argument types. {@link TypeError}
 * @example
 * Validate required and optional option fields.
 * ```ts
 * validateObject({ N: 1024, dkLen: 32 }, { N: 'number' }, { dkLen: 'number' });
 * ```
 */
const validateObject = (object, fields = {}, optFields = {}, title = 'object') => {
    aobject(object, title);
    aobject(fields, 'fields');
    aobject(optFields, 'optFields');
    function checkField(fieldName, expectedType, isOpt) {
        const label = title === 'object' ? `param "${String(fieldName)}"` : `"${title}.${String(fieldName)}"`;
        // Config fields must be explicit own properties. Optional inherited values are rejected too
        // because callers keep reading the same options object after validation.
        const val = object[fieldName];
        // Runtime objects such as Field instances intentionally satisfy required method slots
        // via their shared prototype.
        if (!hasOwn(object, fieldName) && (isOpt ? val !== undefined : expectedType !== 'function')) {
            throw new TypeError(`${label} is invalid: expected own property`);
        }
        if (isOpt && val === undefined)
            return;
        const current = typeof val;
        if (current !== expectedType || val === null)
            throw new TypeError(`${label} is invalid: expected ${expectedType}, got ${current}`);
    }
    const iter = (f, isOpt) => Object.entries(f).forEach(([k, v]) => checkField(k, v, isOpt));
    iter(fields, false);
    iter(optFields, true);
};
/**
 * Merges default options and passed options.
 * @param defaults - base option object
 * @param opts - user overrides
 * @param title - label included in thrown override errors
 * @param keys - extra option keys the caller reads (besides `defaults` keys). Each must be an own
 *   property of `opts` if present; values inherited from `Object.prototype` are ignored and other
 *   inherited values throw.
 * @returns Fresh merged option object with a null prototype.
 * @throws On wrong argument types. {@link TypeError}
 * @example
 * Merge user overrides onto default options.
 * ```ts
 * checkOpts({ dkLen: 32 }, { asyncTick: 10 });
 * ```
 */
function checkOpts(defaults, opts, title = 'opts', keys = []) {
    aopts(defaults, 'defaults');
    if (opts !== undefined)
        aopts(opts, title);
    // Callers read optional fields directly, so omitted values must not fall through to ambient
    // Object.prototype pollution (for example a forged `dkLen` changing SHAKE's default output).
    const merged = Object.assign(Object.create(null), defaults, opts);
    if (opts === undefined)
        return merged;
    // Fast path: a plain / null-prototype object can only inherit from Object.prototype, whose
    // values Object.assign() already skipped (pollution ignored). Only own non-enumerable keys remain.
    const proto = Object.getPrototypeOf(opts);
    if ((proto === Object.prototype || proto === null) &&
        Object.getOwnPropertyNames(opts).length === Object.keys(opts).length)
        return merged;
    for (const k of keys.concat(Object.keys(defaults))) {
        // Object.assign() only copies own enumerable keys: pick up own non-enumerable ones too.
        if (hasOwn(opts, k)) {
            if (!Object.prototype.propertyIsEnumerable.call(opts, k))
                merged[k] = opts[k];
        }
        else if (k in opts) {
            // Reject inherited option keys unless they come from polluted Object.prototype.
            for (let p = proto; p !== null; p = Object.getPrototypeOf(p)) {
                if (!hasOwn(p, k))
                    continue;
                if (p === Object.prototype)
                    break; // pollution: ignore
                throw new TypeError(`"${k}" option must be an own property`);
            }
        }
    }
    return merged;
}
/**
 * Absorbs a message and digests it, destroying the owned instance if either step throws.
 * @param hash - Owned hash instance.
 * @param message - Message to absorb.
 * @returns Digest bytes.
 * @example
 * ```ts
 * import { sha256 } from '@noble/hashes/sha2.js';
 * import { _hashOnce } from '@noble/hashes/utils.js';
 * const digest = _hashOnce(sha256.create(), Uint8Array.of(1));
 * ```
 * @internal
 */
function _hashOnce(hash, message) {
    try {
        // Fail on an unusable output length (e.g. a huge XOF dkLen) before absorbing a possibly
        // large message, instead of hashing it all and only then rejecting the allocation.
        _checkOutputLength(hash.outputLen);
        return hash.update(message).digest();
    }
    catch (error) {
        hash.destroy();
        throw error;
    }
}
/**
 * Allocates and fills an owned digest buffer, wiping it and the hash on failure.
 * @param hash - Hash instance to finalize.
 * @returns Digest bytes.
 * @throws If the digest size has the wrong type. {@link TypeError}
 * @throws If the digest size is out of range. {@link RangeError}
 * @example
 * ```ts
 * import { shake128 } from '@noble/hashes/sha3.js';
 * import { _digestOutput } from '@noble/hashes/utils.js';
 * const digest = _digestOutput(shake128.create().update(Uint8Array.of(1)));
 * ```
 * @internal
 */
function _digestOutput(hash) {
    let out;
    try {
        out = new Uint8Array(_checkOutputLength(hash.outputLen));
        hash.digestInto(out);
        return out;
    }
    catch (error) {
        if (out)
            clean(out);
        hash.destroy();
        throw error;
    }
}
/**
 * Wraps a stateful hash with a bounded direct path for ordinary byte arrays.
 * Algorithm-specific padding, scratch leasing, reentry, and cleanup remain inside `direct`.
 * @param stateful - Existing createHasher-compatible fallback.
 * @param maxLen - Largest input length accepted by the direct path, inclusive.
 * @param direct - Closed short-input implementation.
 * @param onlyDefaultOpts - Whether any supplied options object must use the stateful path.
 * @returns Frozen callable hash with the stateful wrapper's public metadata.
 * @example
 * Wrap a one-block implementation whose padding accepts at most 55 input bytes.
 * ```ts
 * const hash = _wrapShortHash(stateful, 55, direct);
 * ```
 */
function _wrapShortHash(stateful, maxLen, direct, onlyDefaultOpts = false) {
    const U8_PROTOTYPE = Uint8Array.prototype;
    const GET_PROTOTYPE = Object.getPrototypeOf;
    const IS_VIEW = ArrayBuffer.isView;
    const HAS_OWN = Object.prototype.hasOwnProperty;
    const GET_TAG = Object.getOwnPropertyDescriptor(GET_PROTOTYPE(U8_PROTOTYPE), Symbol.toStringTag).get;
    const oneShot = (msg, opts) => 
    // These intrinsic checks cannot invoke input-controlled code: Proxies fail isView before
    // getPrototypeOf, while subclasses, Buffer, cross-realm views, and forged metadata stay on the
    // stateful path. Passing all checks guarantees a plain Uint8Array, so abytes(msg) is skipped.
    (onlyDefaultOpts && opts !== undefined) ||
        !IS_VIEW(msg) ||
        GET_PROTOTYPE(msg) !== U8_PROTOTYPE ||
        GET_TAG.call(msg) !== 'Uint8Array' ||
        HAS_OWN.call(msg, 'length') ||
        HAS_OWN.call(msg, 'buffer') ||
        HAS_OWN.call(msg, 'byteOffset') ||
        HAS_OWN.call(msg, 'byteLength') ||
        msg.length > maxLen
        ? stateful(msg, opts)
        : direct(msg, msg.length);
    return Object.freeze(Object.assign(oneShot, stateful));
}
function _initHasher(hashC, hashCons, info) {
    const tmp = hashCons(undefined);
    hashC.outputLen = tmp.outputLen;
    hashC.blockLen = tmp.blockLen;
    hashC.canXOF = tmp.canXOF;
    hashC.create = (opts) => hashCons(opts);
    if (info)
        Object.assign(hashC, info);
    return Object.freeze(hashC);
}
/**
 * Internal factory for library-owned fixed-output hashes with static metadata and `outputLen`.
 * Avoids pulling `checkOpts` and `_checkOutputLength` into tree-shaken bundles.
 * @param hashCons - hash constructor or factory
 * @param info - library-owned metadata such as DER OID
 * @returns Frozen callable hash wrapper with `.create()`.
 * @example
 * ```ts
 * import { _createHasher } from '@noble/hashes/utils.js';
 * import { sha256 } from '@noble/hashes/sha2.js';
 * const wrapped = _createHasher(sha256.create);
 * wrapped(new Uint8Array([1]));
 * ```
 * @internal
 */
function _createHasher(hashCons, info) {
    const hashC = (msg, opts) => {
        const h = hashCons(opts);
        try {
            return h.update(msg).digest();
        }
        catch (error) {
            h.destroy();
            throw error;
        }
    };
    return _initHasher(hashC, hashCons, info);
}
/**
 * Internal factory for library-owned XOF / variable-output hashes. Validates `outputLen` before
 * absorbing input via `_hashOnce`, without pulling public `createHasher`'s `info` checks.
 * @param hashCons - hash constructor or factory
 * @param info - library-owned metadata such as DER OID
 * @returns Frozen callable hash wrapper with `.create()`.
 * @example
 * ```ts
 * import { _createXOFHasher } from '@noble/hashes/utils.js';
 * import { shake128 } from '@noble/hashes/sha3.js';
 * const wrapped = _createXOFHasher(shake128.create);
 * wrapped(new Uint8Array([1]));
 * ```
 * @internal
 */
function _createXOFHasher(hashCons, info) {
    const hashC = (msg, opts) => _hashOnce(hashCons(opts), msg);
    return _initHasher(hashC, hashCons, info);
}
/**
 * Creates a callable hash function from a stateful class constructor.
 * @param hashCons - hash constructor or factory
 * @param info - optional metadata such as DER OID
 * @returns Frozen callable hash wrapper with `.create()`.
 *   Wrapper construction eagerly calls `hashCons(undefined)` once to read
 *   `outputLen` / `blockLen`, so constructor side effects happen at module
 *   init time.
 * @throws On wrong argument types. {@link TypeError}
 * @example
 * Wrap a stateful hash constructor into a callable helper.
 * ```ts
 * import { createHasher } from '@noble/hashes/utils.js';
 * import { sha256 } from '@noble/hashes/sha2.js';
 * const wrapped = createHasher(sha256.create, { oid: sha256.oid });
 * wrapped(new Uint8Array([1]));
 * ```
 */
function createHasher(hashCons, info = {}) {
    if (typeof hashCons !== 'function')
        throw new TypeError('"hashCons" expected function, got type=' + typeof hashCons);
    info = checkOpts({}, info, 'info', ['oid']);
    return _createXOFHasher(hashCons, info);
}
/**
 * Cryptographically secure PRNG backed by `crypto.getRandomValues`.
 * @param bytesLength - number of random bytes to generate
 * @returns Random bytes.
 * The platform `getRandomValues()` implementation still defines any
 * single-call length cap, and this helper rejects oversize requests
 * with a stable library `RangeError` instead of host-specific errors.
 * @throws On wrong argument types. {@link TypeError}
 * @throws On wrong argument ranges or values. {@link RangeError}
 * @throws If the current runtime does not provide `crypto.getRandomValues`. {@link Error}
 * @example
 * Generate a fresh random key or nonce.
 * ```ts
 * const key = randomBytes(16);
 * ```
 */
function randomBytes(bytesLength = 32) {
    // Match the repo's other length-taking helpers instead of relying on Uint8Array coercion.
    anumber(bytesLength, 'bytesLength');
    const cr = typeof globalThis === 'object' ? globalThis.crypto : null;
    if (typeof cr?.getRandomValues !== 'function')
        throw new Error('crypto.getRandomValues must be defined');
    // Web Cryptography API Level 2 §10.1.1:
    // if `byteLength > 65536`, throw `QuotaExceededError`.
    // Keep the guard explicit so callers can see the quota in code
    // instead of discovering it by reading the spec or host errors.
    // This wrapper surfaces the same quota as a stable library RangeError.
    if (bytesLength > 65536)
        throw new RangeError(`"bytesLength" expected <= 65536, got ${bytesLength}`);
    return cr.getRandomValues(new Uint8Array(bytesLength));
}
/**
 * Creates OID metadata for NIST hashes with prefix `06 09 60 86 48 01 65 03 04 02`.
 * @param suffix - final OID byte for the selected hash.
 *   The helper accepts any byte even though only the documented NIST hash
 *   suffixes are meaningful downstream.
 * @returns Object containing the DER-encoded OID.
 * @example
 * Build OID metadata for a NIST hash.
 * ```ts
 * oidNist(0x01);
 * ```
 */
const oidNist = (suffix) => ({
    // Current NIST hashAlgs suffixes used here fit in one DER subidentifier octet.
    // Larger suffix values would need base-128 OID encoding and a different length byte.
    oid: Uint8Array.from([0x06, 0x09, 0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x02, suffix]),
});

// ----- vendored @noble/hashes/_u64.js (MIT) -----
/**
 * Internal helpers for u64.
 * BigUint64Array is too slow as per 2026, so we implement it using
 * Uint32Array.
 * @privateRemarks TODO: re-check {@link https://issues.chromium.org/issues/42212588}
 * @module
 */
const U32_MASK64 = /* @__PURE__ */ (() => BigInt(2 ** 32 - 1))();
const _32n = /* @__PURE__ */ BigInt(32);
// Split bigint into two 32-bit halves. With `le=true`, returned fields become `{ h: low, l: high
// }` to match little-endian word order rather than the property names.
function fromBig(n, le = false) {
    if (le)
        return { h: Number(n & U32_MASK64), l: Number((n >> _32n) & U32_MASK64) };
    return { h: Number((n >> _32n) & U32_MASK64) | 0, l: Number(n & U32_MASK64) | 0 };
}
// Split bigint list into `[highWords, lowWords]` when `le=false`; with `le=true`, the first array
// holds the low halves because `fromBig(...)` swaps the semantic meaning of `h` and `l`.
function split(lst, le = false) {
    const len = lst.length;
    let Ah = new Uint32Array(len);
    let Al = new Uint32Array(len);
    for (let i = 0; i < len; i++) {
        const { h, l } = fromBig(lst[i], le);
        [Ah[i], Al[i]] = [h, l];
    }
    return [Ah, Al];
}
// Combine explicit `(high, low)` 32-bit halves into a bigint; `>>> 0` normalizes signed JS
// bitwise results back to uint32 first, and little-endian callers must swap.
const toBig = (h, l) => (BigInt(h >>> 0) << _32n) | BigInt(l >>> 0);
// Split a JS number into u32 halves without a BigInt allocation. Exact only for integers
// `0 <= n < 2**53`; callers use it on byte / bit counters, which JS length math caps far below
// that (an ArrayBuffer cannot exceed 2**53 - 1 bytes).
const fromNumH = (n) => (n / 2 ** 32) | 0;
const fromNumL = (n) => n >>> 0;
// Drop-in replacement for `view.setBigUint64(byteOffset, BigInt(n), isLE)` without the per-call
// BigInt allocation. Same `n < 2**53` precondition as `fromNumH`/`fromNumL`.
function setU64FromNum(view, byteOffset, n, isLE) {
    const h = fromNumH(n);
    const l = fromNumL(n);
    view.setUint32(byteOffset, isLE ? l : h, isLE);
    view.setUint32(byteOffset + 4, isLE ? h : l, isLE);
}
// High 32-bit half of a 64-bit logical right shift for `s` in `0..31`.
const shrSH = (h, _l, s) => h >>> s;
// Low 32-bit half of a 64-bit logical right shift, valid for `s` in `1..31`.
const shrSL = (h, l, s) => (h << (32 - s)) | (l >>> s);
// High 32-bit half of a 64-bit right rotate, valid for `s` in `1..31`.
const rotrSH = (h, l, s) => (h >>> s) | (l << (32 - s));
// Low 32-bit half of a 64-bit right rotate, valid for `s` in `1..31`.
const rotrSL = (h, l, s) => (h << (32 - s)) | (l >>> s);
// High 32-bit half of a 64-bit right rotate, valid for `s` in `33..63`; `32` uses `rotr32*`.
const rotrBH = (h, l, s) => (h << (64 - s)) | (l >>> (s - 32));
// Low 32-bit half of a 64-bit right rotate, valid for `s` in `33..63`; `32` uses `rotr32*`.
const rotrBL = (h, l, s) => (h >>> (s - 32)) | (l << (64 - s));
// High 32-bit half of a 64-bit right rotate for `s === 32`; this is just the swapped low half.
const rotr32H = (_h, l) => l;
// Low 32-bit half of a 64-bit right rotate for `s === 32`; this is just the swapped high half.
const rotr32L = (h, _l) => h;
// 64-bit left rotates (rotl*) are not defined here: sha3.ts, their only consumer, keeps
// local copies so V8 inlines them into keccakP.
// Add two split 64-bit words and return the split `{ h, l }` sum.
// JS uses 32-bit signed integers for bitwise operations, so we cannot simply shift the carry out
// of the low sum and instead use division.
function add(Ah, Al, Bh, Bl) {
    const l = (Al >>> 0) + (Bl >>> 0);
    return { h: (Ah + Bh + ((l / 2 ** 32) | 0)) | 0, l: l | 0 };
}
// Addition with more than 2 elements
// Unmasked low-word accumulator for 3-way addition; pass the raw result into `add3H(...)`.
const add3L = (Al, Bl, Cl) => (Al >>> 0) + (Bl >>> 0) + (Cl >>> 0);
// High-word finalize step for 3-way addition; `low` must be the untruncated output of `add3L(...)`.
const add3H = (low, Ah, Bh, Ch) => (Ah + Bh + Ch + ((low / 2 ** 32) | 0)) | 0;
// Unmasked low-word accumulator for 4-way addition; pass the raw result into `add4H(...)`.
const add4L = (Al, Bl, Cl, Dl) => (Al >>> 0) + (Bl >>> 0) + (Cl >>> 0) + (Dl >>> 0);
// High-word finalize step for 4-way addition; `low` must be the untruncated output of `add4L(...)`.
const add4H = (low, Ah, Bh, Ch, Dh) => (Ah + Bh + Ch + Dh + ((low / 2 ** 32) | 0)) | 0;
// Unmasked low-word accumulator for 5-way addition; pass the raw result into `add5H(...)`.
const add5L = (Al, Bl, Cl, Dl, El) => (Al >>> 0) + (Bl >>> 0) + (Cl >>> 0) + (Dl >>> 0) + (El >>> 0);
// High-word finalize step for 5-way addition; `low` must be the untruncated output of `add5L(...)`.
const add5H = (low, Ah, Bh, Ch, Dh, Eh) => (Ah + Bh + Ch + Dh + Eh + ((low / 2 ** 32) | 0)) | 0;
// prettier-ignore


// ----- vendored @noble/hashes/_blake.js (MIT) -----
/**
 * Internal helpers for blake hash.
 * @module
 */

// Unrealized speed-up: a file-local copy of rotr measured ~1-2% faster blake2s/blake256/blake3
// on Node 24 (V8 does not inline it into G1s/G2s across the module boundary). Reused from
// utils for deduplication.
/**
 * Internal blake permutation table.
 * Rows `0..9` serve BLAKE2s, rows `0..11` serve BLAKE2b with `10..11 = 0..1`, and Blake1 also
 * reuses the later rows shown below. Blake1 expands rounds `10..15` as `SIGMA[i % 10]`, so rows
 * `10..15` intentionally repeat rows `0..5` for the 14-round (256) and 16-round (512) variants.
 */
const BSIGMA = /* @__PURE__ */ (() => {
    // 10 unique RFC 7693 / BLAKE rows (160 nibbles); rows 10..15 repeat 0..5.
    const hex = '0123456789abcdef' +
        'ea489fd61c02b753' +
        'b8c052fdae367194' +
        '7931dcbe265a40f8' +
        '905724afe1bc683d' +
        '2c6a0b834d75fe19' +
        'c51fed4a0763928b' +
        'db7ec13950f4862a' +
        '6fe9b308c2d714a5' +
        'a2847615fb9e3cd0';
    const t = new Uint8Array(256);
    for (let i = 0; i < 256; i++)
        t[i] = parseInt(hex[i % 160], 16);
    return t;
})();
// Unrealized speed-up: G1s/G2s return a fresh {a,b,c,d} per call (160×/blake2s block), which
// V8's escape analysis does not eliminate when G stays a real call. Writing into one reused
// module-level slot instead measured +4-6% blake2s/blake256 1MB throughput on Node 24 — but
// ~2% slower blake3 (whose profile inlines G and scalar-replaces the fresh object) and no
// difference on 32-byte inputs. Kept simple.
// 32-bit / BLAKE2s first half of G, with the fixed `(16, 12)` rotation pair.
// Parameter `x` is the RFC 7693 first-half message word, or Blake1's pre-mixed
// `m[sigma[r][2i]] ^ u[sigma[r][2i+1]]` addend in the 32-bit path.
function G1s(a, b, c, d, x) {
    a = (a + b + x) | 0;
    d = rotr(d ^ a, 16);
    c = (c + d) | 0;
    b = rotr(b ^ c, 12);
    return { a, b, c, d };
}
// 32-bit / BLAKE2s second half of G.
// Parameter `x` is the RFC 7693 second-half (`y`) message word, or Blake1's pre-mixed
// `m[sigma[r][2i + 1]] ^ u[sigma[r][2i]]` addend in the 32-bit path.
function G2s(a, b, c, d, x) {
    a = (a + b + x) | 0;
    d = rotr(d ^ a, 8);
    c = (c + d) | 0;
    b = rotr(b ^ c, 7);
    return { a, b, c, d };
}

// ----- vendored @noble/hashes/_md.js (MIT) -----
/**
 * Internal Merkle-Damgard hash utils.
 * @module
 */


/**
 * Shared 32-bit conditional boolean primitive reused by SHA-256, SHA-1, and MD5 `F`.
 * Returns bits from `b` when `a` is set, otherwise from `c`.
 * The XOR form is equivalent to MD5's `F(X,Y,Z) = XY v not(X)Z` because the masked terms never
 * set the same bit.
 * @param a - selector word
 * @param b - word chosen when selector bit is set
 * @param c - word chosen when selector bit is clear
 * @returns Mixed 32-bit word.
 * @example
 * Combine three words with the shared 32-bit choice primitive.
 * ```ts
 * Chi(0xffffffff, 0x12345678, 0x87654321);
 * ```
 */
function Chi(a, b, c) {
    return (a & b) ^ (~a & c);
}
/**
 * Shared 32-bit majority primitive reused by SHA-256 and SHA-1.
 * Returns bits shared by at least two inputs.
 * @param a - first input word
 * @param b - second input word
 * @param c - third input word
 * @returns Mixed 32-bit word.
 * @example
 * Combine three words with the shared 32-bit majority primitive.
 * ```ts
 * Maj(0xffffffff, 0x12345678, 0x87654321);
 * ```
 */
function Maj(a, b, c) {
    return (a & b) ^ (a & c) ^ (b & c);
}
/**
 * Merkle-Damgard hash construction base class.
 * Could be used to create MD5, RIPEMD, SHA1, SHA2.
 * Accepts only byte-aligned `Uint8Array` input, even when the underlying spec describes bit
 * strings with partial-byte tails.
 * @param blockLen - internal block size in bytes
 * @param outputLen - digest size in bytes
 * @param padOffset - trailing length field size in bytes
 * @param isLE - whether length and state words are encoded in little-endian
 * @example
 * Use a concrete subclass to get the shared Merkle-Damgard update/digest flow.
 * ```ts
 * import { _SHA1 } from '@noble/hashes/legacy.js';
 * const hash = new _SHA1();
 * hash.update(new Uint8Array([97, 98, 99]));
 * hash.digest();
 * ```
 */
class HashMD {
    blockLen;
    outputLen;
    canXOF = false;
    padOffset;
    isLE;
    // For partial updates less than block size
    buffer;
    view;
    finished = false;
    length = 0;
    pos = 0;
    destroyed = false;
    constructor(blockLen, outputLen, padOffset, isLE) {
        anumber(blockLen, 'blockLen');
        anumber(outputLen, 'outputLen');
        anumber(padOffset, 'padOffset');
        abool(isLE, 'isLE');
        this.blockLen = blockLen;
        this.outputLen = outputLen;
        this.padOffset = padOffset;
        this.isLE = isLE;
        this.buffer = new Uint8Array(blockLen);
        this.view = createView(this.buffer);
    }
    update(data) {
        aexists(this);
        abytes(data);
        const { view, buffer, blockLen } = this;
        const len = data.length;
        let processed = false;
        for (let pos = 0; pos < len;) {
            const take = Math.min(blockLen - this.pos, len - pos);
            // Fast path only when there is no buffered partial block: `take === blockLen` implies
            // `this.pos === 0`, so we can process full blocks directly from the input view.
            if (take === blockLen) {
                // A lone full block (e.g. HMAC's key pad) is cheaper to copy through the internal buffer
                // than to wrap in a fresh DataView. Wipe the copy: it may be key material. The byteLength
                // check keeps the DataView RangeError for inputs whose `length` overstates their bytes.
                if (len - pos < 2 * blockLen && data.byteLength - pos >= blockLen) {
                    buffer.set(len === blockLen ? data : data.subarray(pos, pos + blockLen));
                    this.process(view, 0);
                    buffer.fill(0);
                    pos += blockLen;
                    processed = true;
                    continue;
                }
                const dataView = createView(data);
                for (; blockLen <= len - pos; pos += blockLen)
                    this.process(dataView, pos);
                processed = true;
                continue;
            }
            // When the whole input is buffered in one go (common for short messages), passing `data`
            // directly avoids allocating a subarray view.
            buffer.set(pos === 0 && take === len ? data : data.subarray(pos, pos + take), this.pos);
            this.pos += take;
            pos += take;
            if (this.pos === blockLen) {
                this.process(view, 0);
                this.pos = 0;
                processed = true;
            }
        }
        this.length += data.length;
        // Shared schedule buffers only pick up input-derived words inside process(); if everything
        // was buffered without processing, there is nothing to zero.
        if (processed)
            this.roundClean();
        return this;
    }
    digestInto(out) {
        aexists(this);
        aoutput(out, this);
        this.finished = true;
        // Padding
        // We can avoid allocation of buffer for padding completely if it
        // was previously not allocated here. But it won't change performance.
        const { buffer, view, blockLen, isLE } = this;
        let { pos } = this;
        // append the bit '1' to the message, then zero-pad the rest of the block
        buffer[pos++] = 0b10000000;
        buffer.fill(0, pos);
        // we have less than padOffset left in buffer, so we cannot put length in
        // current block, need process it and pad again
        if (this.padOffset > blockLen - pos) {
            this.process(view, 0);
            buffer.fill(0);
        }
        // `padOffset` reserves the whole length field. For SHA-384/512 the high 64 bits stay zero from
        // the padding fill above, and JS will overflow before user input can make that half non-zero.
        // So we only need to write the low 64 bits here (`length * 8` only scales the exponent of an
        // integer below 2**53, so the split inside the helper stays exact).
        setU64FromNum(view, blockLen - 8, this.length * 8, isLE);
        this.process(view, 0);
        // The final block above is processed outside update(), so the shared message-schedule
        // buffers (e.g. SHA256_W) would otherwise retain input-derived words after digest().
        this.roundClean();
        const len = this.outputLen;
        // NOTE: we do division by 4 later, which must be fused in single op with modulo by JIT
        const outLen = len / 4;
        const state = this.get();
        // Subclass-misconfiguration invariant: outputLen must be 32-bit aligned and fit the state.
        if (len % 4 || outLen > state.length)
            throw new Error('invalid outputLen');
        // Plain byte stores: a DataView over `out` would be a fresh allocation on every digest.
        for (let i = 0, p = 0; i < outLen; i++, p += 4) {
            const w = state[i];
            if (isLE) {
                out[p] = w;
                out[p + 1] = w >>> 8;
                out[p + 2] = w >>> 16;
                out[p + 3] = w >>> 24;
            }
            else {
                out[p] = w >>> 24;
                out[p + 1] = w >>> 16;
                out[p + 2] = w >>> 8;
                out[p + 3] = w;
            }
        }
    }
    digest() {
        const { buffer, outputLen } = this;
        this.digestInto(buffer);
        // Copy before destroy(): subclasses wipe `buffer` during cleanup, but `digest()` must return
        // fresh bytes to the caller.
        const res = buffer.slice(0, outputLen);
        this.destroy();
        return res;
    }
    _cloneIntoMeta(to) {
        const { buffer, length, finished, destroyed, pos } = this;
        to.destroyed = destroyed;
        to.finished = finished;
        to.length = length;
        to.pos = pos;
        // Only partial-block bytes need copying: when `length % blockLen === 0`, `pos === 0` and
        // later `update()` / `digestInto()` overwrite `to.buffer` from the start before reading it.
        if (pos)
            to.buffer.set(buffer); // Avoid a hot modulo guard.
        return to;
    }
    clone() {
        return this._cloneInto();
    }
}
/**
 * Initial SHA-2 state: fractional parts of square roots of first 16 primes 2..53.
 * Check out `test/misc/sha2-gen-iv.js` for recomputation guide.
 */
/**
 * Derives the first 32 fractional bits of `fn(p)` for the first `out.length` primes `p`, verified
 * against a 32-bit rolling checksum (`31 * h + w`) so a broken root implementation fails fast.
 * @param out - destination typed array to fill
 * @param fn - root function (`Math.sqrt` or `Math.cbrt`)
 * @param check - expected 32-bit signed polynomial checksum over the derived words
 * @returns The filled `out` array.
 * @throws If the derived words fail the integrity checksum. {@link Error}
 * @example
 * ```ts
 * import { _primeRoots } from '@noble/hashes/_md.js';
 * const iv = _primeRoots(new Uint32Array(8), Math.sqrt, -1516613119);
 * ```
 * @internal
 */
function _primeRoots(out, fn, check) {
    let h = 0;
    for (let p = 2, i = 0; i < out.length; p++) {
        let d = 2;
        while (p % d)
            d++;
        if (d === p) {
            const w = ((fn(p) % 1) * 2 ** 32) | 0;
            out[i++] = w;
            h = ((h << 5) - h + w) | 0;
        }
    }
    if (h !== check)
        throw new Error('invalid SHA2 constants');
    return out;
}
/** Initial SHA256 state from RFC 6234 §6.1: the first 32 bits of the fractional parts of the
 * square roots of the first eight prime numbers. Exported as a shared table; callers must treat
 * it as read-only because constructors copy words from it by index. */
const SHA256_IV = /* @__PURE__ */ _primeRoots(
/* @__PURE__ */ new Uint32Array(8), Math.sqrt, -1516613119);
/** Initial SHA224 state `H(0)` from RFC 6234 §6.1. Exported as a shared table; callers must
 * treat it as read-only because constructors copy words from it by index. */
const SHA224_IV = /* @__PURE__ */ Uint32Array.from([
    0xc1059ed8, 0x367cd507, 0x3070dd17, 0xf70e5939, 0xffc00b31, 0x68581511, 0x64f98fa7, 0xbefa4fa4,
]);
/** Initial SHA384 state from RFC 6234 §6.3: eight RFC 64-bit `H(0)` words stored as sixteen
 * big-endian 32-bit halves. Derived from the fractional parts of the square roots of the ninth
 * through sixteenth prime numbers. Exported as a shared table; callers must treat it as read-only
 * because constructors copy halves from it by index. */
const SHA384_IV = /* @__PURE__ */ Uint32Array.from([
    0xcbbb9d5d, 0xc1059ed8, 0x629a292a, 0x367cd507, 0x9159015a, 0x3070dd17, 0x152fecd8, 0xf70e5939,
    0x67332667, 0xffc00b31, 0x8eb44a87, 0x68581511, 0xdb0c2e0d, 0x64f98fa7, 0x47b5481d, 0xbefa4fa4,
]);
/** Initial SHA512 state from RFC 6234 §6.3: eight RFC 64-bit `H(0)` words stored as sixteen
 * big-endian 32-bit halves. Derived from the fractional parts of the square roots of the first
 * eight prime numbers. Exported as a shared table; callers must treat it as read-only because
 * constructors copy halves from it by index. */
const SHA512_IV = /* @__PURE__ */ Uint32Array.from([
    0x6a09e667, 0xf3bcc908, 0xbb67ae85, 0x84caa73b, 0x3c6ef372, 0xfe94f82b, 0xa54ff53a, 0x5f1d36f1,
    0x510e527f, 0xade682d1, 0x9b05688c, 0x2b3e6c1f, 0x1f83d9ab, 0xfb41bd6b, 0x5be0cd19, 0x137e2179,
]);

// ----- vendored @noble/hashes/blake2.js (MIT) -----
/**
 * blake2b (64-bit) & blake2s (8 to 32-bit) hash functions.
 * BLAKE2s is generally faster in JS because the language has no native u64 arithmetic.
 * @module
 */


// prettier-ignore

// Option keys read by the BLAKE2 constructors.
const B2_KEYS = ['dkLen', 'key', 'salt', 'personalization'];
// Same IV words as `SHA512_IV`, stored as signed Int32Array LE low/high halves for int32 loads.
const B2B_IV = /* @__PURE__ */ Int32Array.from([
    0xf3bcc908, 0x6a09e667, 0x84caa73b, 0xbb67ae85, 0xfe94f82b, 0x3c6ef372, 0x5f1d36f1, 0xa54ff53a,
    0xade682d1, 0x510e527f, 0x2b3e6c1f, 0x9b05688c, 0xfb41bd6b, 0x1f83d9ab, 0x137e2179, 0x5be0cd19,
]);
// Pre-doubled BLAKE2b SIGMA schedule (`2 * BSIGMA[k]`) for direct split-u64 word indexing.
const BSIGMA2 = /* @__PURE__ */ (() => {
    const t = new Uint8Array(192);
    for (let i = 0; i < 192; i++)
        t[i] = BSIGMA[i] << 1;
    return t;
})();
// byteSwap32 swaps element-wise, so it is equally correct on Int32Array views.
const swapWordsIfBE = swap32IfBE;
function checkBlake2Opts(outputLen, opts = {}, keyLen, saltLen, persLen) {
    anumber(keyLen);
    // RFC 7693 §2.1 requires digest length nn in 1..keyLen (keyLen doubles as
    // the per-variant max for both key and digest lengths: 64 for b, 32 for s).
    if (outputLen <= 0 || outputLen > keyLen)
        throw new Error('"dkLen" must be 1..' + keyLen + ', got ' + outputLen);
    const { key, salt, personalization } = opts;
    // This API uses `undefined` for the RFC 7693 `kk = 0` case, so a provided key must be non-empty.
    if (key !== undefined) {
        // Validate the type before reading `.length`: null/number keys must get the abytes() error.
        abytes(key, undefined, 'key');
        if (key.length < 1 || key.length > keyLen)
            throw new Error('"key" expected to be undefined or of length=1..' + keyLen);
    }
    if (salt !== undefined)
        abytes(salt, saltLen, 'salt');
    if (personalization !== undefined)
        abytes(personalization, persLen, 'personalization');
}
/** Internal base class for BLAKE2. */
class _BLAKE2 {
    S;
    buffer;
    buffer32;
    words;
    finished = false;
    destroyed = false;
    length = 0;
    pos = 0;
    blockLen;
    outputLen;
    canXOF = false;
    constructor(blockLen, outputLen, words) {
        anumber(blockLen);
        anumber(outputLen);
        this.blockLen = blockLen;
        this.outputLen = outputLen;
        this.buffer = new Uint8Array(blockLen);
        this.words = words || Uint32Array;
        this.buffer32 = new this.words(this.buffer.buffer, 0, blockLen >>> 2);
    }
    update(data) {
        aexists(this);
        abytes(data);
        // Main difference with other hashes: there is flag for last block,
        // so we cannot process current block before we know that there
        // is the next one. This significantly complicates logic and reduces ability
        // to do zero-copy processing
        const { blockLen, buffer, buffer32 } = this;
        const len = data.length;
        const offset = data.byteOffset;
        const buf = data.buffer;
        for (let pos = 0; pos < len;) {
            // If buffer is full and we still have input (don't process last block, same as blake2s)
            if (this.pos === blockLen) {
                swapWordsIfBE(buffer32);
                this.compress(buffer32, 0, false);
                swapWordsIfBE(buffer32);
                this.pos = 0;
            }
            const take = Math.min(blockLen - this.pos, len - pos);
            const dataOffset = offset + pos;
            // Zero-copy only on LE for full, 4-byte-aligned, non-final blocks:
            // on BE, byte-swapping a view over `data.buffer` would mutate caller/shared memory in place.
            if (isLE && take === blockLen && !(dataOffset % 4) && pos + take < len) {
                const data32 = new this.words(buf, dataOffset, Math.floor((len - pos) / 4));
                for (let pos32 = 0; pos + blockLen < len; pos32 += buffer32.length, pos += blockLen) {
                    this.length += blockLen;
                    this.compress(data32, pos32, false);
                }
                continue;
            }
            // When the whole input is buffered in one go (common for short messages), passing `data`
            // directly avoids allocating a subarray view.
            buffer.set(pos === 0 && take === len ? data : data.subarray(pos, pos + take), this.pos);
            this.pos += take;
            this.length += take;
            pos += take;
        }
        return this;
    }
    digestInto(out) {
        aexists(this);
        aoutput(out, this);
        // Reject unaligned views explicitly instead of hiding them behind a full scratch copy.
        if (out.byteOffset & 3)
            throw new RangeError('"output" expected 4-byte aligned byteOffset, got ' + out.byteOffset);
        const { pos, buffer32 } = this;
        this.finished = true;
        // Padding
        this.buffer.fill(0, pos);
        swapWordsIfBE(buffer32);
        this.compress(buffer32, 0, true);
        swapWordsIfBE(buffer32);
        const state = this.get();
        // digest() passes our own `buffer` as `out`; reuse its cached u32 view instead of allocating.
        const out32 = out === this.buffer ? buffer32 : u32(out);
        const full = Math.floor(this.outputLen / 4);
        for (let i = 0; i < full; i++)
            out32[i] = swap8IfBE(state[i]);
        const tail = this.outputLen % 4;
        if (!tail)
            return;
        const off = full * 4;
        const word = state[full];
        for (let i = 0; i < tail; i++)
            out[off + i] = word >>> (8 * i);
    }
    digest() {
        const { buffer, outputLen } = this;
        this.digestInto(buffer);
        // Return a copy so callers do not alias the instance scratch buffer used during finalization.
        const res = buffer.slice(0, outputLen);
        this.destroy();
        return res;
    }
    _cloneInto(to) {
        const { buffer, length, finished, destroyed, outputLen, pos } = this;
        // Recreate only `dkLen`; key/salt/personalization are already absorbed into the copied state.
        to ||= new this.constructor({ dkLen: outputLen });
        if (this.S)
            to.S.set(this.S);
        // Last-block-aware lazy compression keeps the pending block live even when full.
        to.buffer.set(buffer);
        to.destroyed = destroyed;
        to.finished = finished;
        to.length = length;
        to.pos = pos;
        // @ts-ignore
        to.outputLen = outputLen;
        return to;
    }
    clone() {
        return this._cloneInto();
    }
}
/** Internal blake2b hash class with state stored as LE u32 low/high halves. */
class _BLAKE2b extends _BLAKE2 {
    // Same IV words as SHA-512 / BLAKE2b, encoded as LE u32 low/high halves.
    S = B2B_IV.slice();
    constructor(opts = {}) {
        opts = checkOpts({}, opts, 'opts', B2_KEYS);
        const olen = opts.dkLen === undefined ? 64 : opts.dkLen;
        super(128, olen, Int32Array);
        checkBlake2Opts(olen, opts, 64, 16, 16);
        let { key, personalization, salt } = opts;
        let keyLength = 0;
        if (key !== undefined) {
            abytes(key, undefined, 'key');
            keyLength = key.length;
        }
        const H = this.S;
        // RFC 7693 §2.5: xor `p[0] = 0x0101kknn` into the low 32 bits of `h[0]`;
        // the high 32 bits stay at `IV[0]`.
        H[0] ^= this.outputLen | (keyLength << 8) | (0x01 << 16) | (0x01 << 24);
        if (salt !== undefined) {
            // Copy: u32() would throw on views with byteOffset not divisible by 4.
            const slt = u32(copyBytes(salt));
            for (let i = 0; i < 4; i++)
                H[8 + i] ^= swap8IfBE(slt[i]);
        }
        if (personalization !== undefined) {
            // Copy: u32() would throw on views with byteOffset not divisible by 4.
            const pers = u32(copyBytes(personalization));
            for (let i = 0; i < 4; i++)
                H[12 + i] ^= swap8IfBE(pers[i]);
        }
        if (key !== undefined) {
            // Pad to blockLen and update
            const tmp = new Uint8Array(this.blockLen);
            tmp.set(key);
            this.update(tmp);
            // The padded copy holds key material; buffer/state keep what they need.
            clean(tmp);
        }
    }
    get() {
        return this.S;
    }
    // BEGIN generated BLAKE2b compression
    // Generated by test/misc/unrolled-blake2.js from RFC 7693 SIGMA. Do not edit by hand.
    // Work vector in 32 scalar locals, one round body looped twelve times with pure int32
    // unsigned-compare carries and pre-doubled BSIGMA2 (avoids float64 carries and divisions).
    // prettier-ignore
    compress(msg, offset, isLast) {
        const length = this.length, H = this.S;
        let v0l = H[0], v0h = H[1];
        let v1l = H[2], v1h = H[3];
        let v2l = H[4], v2h = H[5];
        let v3l = H[6], v3h = H[7];
        let v4l = H[8], v4h = H[9];
        let v5l = H[10], v5h = H[11];
        let v6l = H[12], v6h = H[13];
        let v7l = H[14], v7h = H[15];
        let v8l = B2B_IV[0], v8h = B2B_IV[1];
        let v9l = B2B_IV[2], v9h = B2B_IV[3];
        let v10l = B2B_IV[4], v10h = B2B_IV[5];
        let v11l = B2B_IV[6], v11h = B2B_IV[7];
        let v12l = B2B_IV[8] ^ (length | 0), v12h = B2B_IV[9] ^ ((length / 4294967296) | 0);
        let v13l = B2B_IV[10], v13h = B2B_IV[11];
        let v14l = isLast ? ~B2B_IV[12] : B2B_IV[12], v14h = isLast ? ~B2B_IV[13] : B2B_IV[13];
        let v15l = B2B_IV[14], v15h = B2B_IV[15];
        let xh = 0, xl = 0, m = 0;
        const S = BSIGMA2;
        for (let j = 0; j < 192; j += 16) {
            m = S[j];
            xl = (v0l + v4l) | 0;
            xh = +((xl >>> 0) < (v0l >>> 0));
            v0l = (xl + msg[offset + m]) | 0;
            xh = (xh + +((v0l >>> 0) < (xl >>> 0))) | 0;
            v0h = (((((v0h + v4h) | 0) + msg[offset + m + 1]) | 0) + xh) | 0;
            xh = v12h ^ v0h;
            xl = v12l ^ v0l;
            v12h = xl;
            v12l = xh;
            xl = (v8l + v12l) | 0;
            v8h = (((v8h + v12h) | 0) + +((xl >>> 0) < (v8l >>> 0))) | 0;
            v8l = xl;
            xh = v4h ^ v8h;
            xl = v4l ^ v8l;
            v4h = (xh >>> 24) | (xl << 8);
            v4l = (xh << 8) | (xl >>> 24);
            m = S[j + 1];
            xl = (v0l + v4l) | 0;
            xh = +((xl >>> 0) < (v0l >>> 0));
            v0l = (xl + msg[offset + m]) | 0;
            xh = (xh + +((v0l >>> 0) < (xl >>> 0))) | 0;
            v0h = (((((v0h + v4h) | 0) + msg[offset + m + 1]) | 0) + xh) | 0;
            xh = v12h ^ v0h;
            xl = v12l ^ v0l;
            v12h = (xh >>> 16) | (xl << 16);
            v12l = (xh << 16) | (xl >>> 16);
            xl = (v8l + v12l) | 0;
            v8h = (((v8h + v12h) | 0) + +((xl >>> 0) < (v8l >>> 0))) | 0;
            v8l = xl;
            xh = v4h ^ v8h;
            xl = v4l ^ v8l;
            v4h = (xh << 1) | (xl >>> 31);
            v4l = (xh >>> 31) | (xl << 1);
            m = S[j + 2];
            xl = (v1l + v5l) | 0;
            xh = +((xl >>> 0) < (v1l >>> 0));
            v1l = (xl + msg[offset + m]) | 0;
            xh = (xh + +((v1l >>> 0) < (xl >>> 0))) | 0;
            v1h = (((((v1h + v5h) | 0) + msg[offset + m + 1]) | 0) + xh) | 0;
            xh = v13h ^ v1h;
            xl = v13l ^ v1l;
            v13h = xl;
            v13l = xh;
            xl = (v9l + v13l) | 0;
            v9h = (((v9h + v13h) | 0) + +((xl >>> 0) < (v9l >>> 0))) | 0;
            v9l = xl;
            xh = v5h ^ v9h;
            xl = v5l ^ v9l;
            v5h = (xh >>> 24) | (xl << 8);
            v5l = (xh << 8) | (xl >>> 24);
            m = S[j + 3];
            xl = (v1l + v5l) | 0;
            xh = +((xl >>> 0) < (v1l >>> 0));
            v1l = (xl + msg[offset + m]) | 0;
            xh = (xh + +((v1l >>> 0) < (xl >>> 0))) | 0;
            v1h = (((((v1h + v5h) | 0) + msg[offset + m + 1]) | 0) + xh) | 0;
            xh = v13h ^ v1h;
            xl = v13l ^ v1l;
            v13h = (xh >>> 16) | (xl << 16);
            v13l = (xh << 16) | (xl >>> 16);
            xl = (v9l + v13l) | 0;
            v9h = (((v9h + v13h) | 0) + +((xl >>> 0) < (v9l >>> 0))) | 0;
            v9l = xl;
            xh = v5h ^ v9h;
            xl = v5l ^ v9l;
            v5h = (xh << 1) | (xl >>> 31);
            v5l = (xh >>> 31) | (xl << 1);
            m = S[j + 4];
            xl = (v2l + v6l) | 0;
            xh = +((xl >>> 0) < (v2l >>> 0));
            v2l = (xl + msg[offset + m]) | 0;
            xh = (xh + +((v2l >>> 0) < (xl >>> 0))) | 0;
            v2h = (((((v2h + v6h) | 0) + msg[offset + m + 1]) | 0) + xh) | 0;
            xh = v14h ^ v2h;
            xl = v14l ^ v2l;
            v14h = xl;
            v14l = xh;
            xl = (v10l + v14l) | 0;
            v10h = (((v10h + v14h) | 0) + +((xl >>> 0) < (v10l >>> 0))) | 0;
            v10l = xl;
            xh = v6h ^ v10h;
            xl = v6l ^ v10l;
            v6h = (xh >>> 24) | (xl << 8);
            v6l = (xh << 8) | (xl >>> 24);
            m = S[j + 5];
            xl = (v2l + v6l) | 0;
            xh = +((xl >>> 0) < (v2l >>> 0));
            v2l = (xl + msg[offset + m]) | 0;
            xh = (xh + +((v2l >>> 0) < (xl >>> 0))) | 0;
            v2h = (((((v2h + v6h) | 0) + msg[offset + m + 1]) | 0) + xh) | 0;
            xh = v14h ^ v2h;
            xl = v14l ^ v2l;
            v14h = (xh >>> 16) | (xl << 16);
            v14l = (xh << 16) | (xl >>> 16);
            xl = (v10l + v14l) | 0;
            v10h = (((v10h + v14h) | 0) + +((xl >>> 0) < (v10l >>> 0))) | 0;
            v10l = xl;
            xh = v6h ^ v10h;
            xl = v6l ^ v10l;
            v6h = (xh << 1) | (xl >>> 31);
            v6l = (xh >>> 31) | (xl << 1);
            m = S[j + 6];
            xl = (v3l + v7l) | 0;
            xh = +((xl >>> 0) < (v3l >>> 0));
            v3l = (xl + msg[offset + m]) | 0;
            xh = (xh + +((v3l >>> 0) < (xl >>> 0))) | 0;
            v3h = (((((v3h + v7h) | 0) + msg[offset + m + 1]) | 0) + xh) | 0;
            xh = v15h ^ v3h;
            xl = v15l ^ v3l;
            v15h = xl;
            v15l = xh;
            xl = (v11l + v15l) | 0;
            v11h = (((v11h + v15h) | 0) + +((xl >>> 0) < (v11l >>> 0))) | 0;
            v11l = xl;
            xh = v7h ^ v11h;
            xl = v7l ^ v11l;
            v7h = (xh >>> 24) | (xl << 8);
            v7l = (xh << 8) | (xl >>> 24);
            m = S[j + 7];
            xl = (v3l + v7l) | 0;
            xh = +((xl >>> 0) < (v3l >>> 0));
            v3l = (xl + msg[offset + m]) | 0;
            xh = (xh + +((v3l >>> 0) < (xl >>> 0))) | 0;
            v3h = (((((v3h + v7h) | 0) + msg[offset + m + 1]) | 0) + xh) | 0;
            xh = v15h ^ v3h;
            xl = v15l ^ v3l;
            v15h = (xh >>> 16) | (xl << 16);
            v15l = (xh << 16) | (xl >>> 16);
            xl = (v11l + v15l) | 0;
            v11h = (((v11h + v15h) | 0) + +((xl >>> 0) < (v11l >>> 0))) | 0;
            v11l = xl;
            xh = v7h ^ v11h;
            xl = v7l ^ v11l;
            v7h = (xh << 1) | (xl >>> 31);
            v7l = (xh >>> 31) | (xl << 1);
            m = S[j + 8];
            xl = (v0l + v5l) | 0;
            xh = +((xl >>> 0) < (v0l >>> 0));
            v0l = (xl + msg[offset + m]) | 0;
            xh = (xh + +((v0l >>> 0) < (xl >>> 0))) | 0;
            v0h = (((((v0h + v5h) | 0) + msg[offset + m + 1]) | 0) + xh) | 0;
            xh = v15h ^ v0h;
            xl = v15l ^ v0l;
            v15h = xl;
            v15l = xh;
            xl = (v10l + v15l) | 0;
            v10h = (((v10h + v15h) | 0) + +((xl >>> 0) < (v10l >>> 0))) | 0;
            v10l = xl;
            xh = v5h ^ v10h;
            xl = v5l ^ v10l;
            v5h = (xh >>> 24) | (xl << 8);
            v5l = (xh << 8) | (xl >>> 24);
            m = S[j + 9];
            xl = (v0l + v5l) | 0;
            xh = +((xl >>> 0) < (v0l >>> 0));
            v0l = (xl + msg[offset + m]) | 0;
            xh = (xh + +((v0l >>> 0) < (xl >>> 0))) | 0;
            v0h = (((((v0h + v5h) | 0) + msg[offset + m + 1]) | 0) + xh) | 0;
            xh = v15h ^ v0h;
            xl = v15l ^ v0l;
            v15h = (xh >>> 16) | (xl << 16);
            v15l = (xh << 16) | (xl >>> 16);
            xl = (v10l + v15l) | 0;
            v10h = (((v10h + v15h) | 0) + +((xl >>> 0) < (v10l >>> 0))) | 0;
            v10l = xl;
            xh = v5h ^ v10h;
            xl = v5l ^ v10l;
            v5h = (xh << 1) | (xl >>> 31);
            v5l = (xh >>> 31) | (xl << 1);
            m = S[j + 10];
            xl = (v1l + v6l) | 0;
            xh = +((xl >>> 0) < (v1l >>> 0));
            v1l = (xl + msg[offset + m]) | 0;
            xh = (xh + +((v1l >>> 0) < (xl >>> 0))) | 0;
            v1h = (((((v1h + v6h) | 0) + msg[offset + m + 1]) | 0) + xh) | 0;
            xh = v12h ^ v1h;
            xl = v12l ^ v1l;
            v12h = xl;
            v12l = xh;
            xl = (v11l + v12l) | 0;
            v11h = (((v11h + v12h) | 0) + +((xl >>> 0) < (v11l >>> 0))) | 0;
            v11l = xl;
            xh = v6h ^ v11h;
            xl = v6l ^ v11l;
            v6h = (xh >>> 24) | (xl << 8);
            v6l = (xh << 8) | (xl >>> 24);
            m = S[j + 11];
            xl = (v1l + v6l) | 0;
            xh = +((xl >>> 0) < (v1l >>> 0));
            v1l = (xl + msg[offset + m]) | 0;
            xh = (xh + +((v1l >>> 0) < (xl >>> 0))) | 0;
            v1h = (((((v1h + v6h) | 0) + msg[offset + m + 1]) | 0) + xh) | 0;
            xh = v12h ^ v1h;
            xl = v12l ^ v1l;
            v12h = (xh >>> 16) | (xl << 16);
            v12l = (xh << 16) | (xl >>> 16);
            xl = (v11l + v12l) | 0;
            v11h = (((v11h + v12h) | 0) + +((xl >>> 0) < (v11l >>> 0))) | 0;
            v11l = xl;
            xh = v6h ^ v11h;
            xl = v6l ^ v11l;
            v6h = (xh << 1) | (xl >>> 31);
            v6l = (xh >>> 31) | (xl << 1);
            m = S[j + 12];
            xl = (v2l + v7l) | 0;
            xh = +((xl >>> 0) < (v2l >>> 0));
            v2l = (xl + msg[offset + m]) | 0;
            xh = (xh + +((v2l >>> 0) < (xl >>> 0))) | 0;
            v2h = (((((v2h + v7h) | 0) + msg[offset + m + 1]) | 0) + xh) | 0;
            xh = v13h ^ v2h;
            xl = v13l ^ v2l;
            v13h = xl;
            v13l = xh;
            xl = (v8l + v13l) | 0;
            v8h = (((v8h + v13h) | 0) + +((xl >>> 0) < (v8l >>> 0))) | 0;
            v8l = xl;
            xh = v7h ^ v8h;
            xl = v7l ^ v8l;
            v7h = (xh >>> 24) | (xl << 8);
            v7l = (xh << 8) | (xl >>> 24);
            m = S[j + 13];
            xl = (v2l + v7l) | 0;
            xh = +((xl >>> 0) < (v2l >>> 0));
            v2l = (xl + msg[offset + m]) | 0;
            xh = (xh + +((v2l >>> 0) < (xl >>> 0))) | 0;
            v2h = (((((v2h + v7h) | 0) + msg[offset + m + 1]) | 0) + xh) | 0;
            xh = v13h ^ v2h;
            xl = v13l ^ v2l;
            v13h = (xh >>> 16) | (xl << 16);
            v13l = (xh << 16) | (xl >>> 16);
            xl = (v8l + v13l) | 0;
            v8h = (((v8h + v13h) | 0) + +((xl >>> 0) < (v8l >>> 0))) | 0;
            v8l = xl;
            xh = v7h ^ v8h;
            xl = v7l ^ v8l;
            v7h = (xh << 1) | (xl >>> 31);
            v7l = (xh >>> 31) | (xl << 1);
            m = S[j + 14];
            xl = (v3l + v4l) | 0;
            xh = +((xl >>> 0) < (v3l >>> 0));
            v3l = (xl + msg[offset + m]) | 0;
            xh = (xh + +((v3l >>> 0) < (xl >>> 0))) | 0;
            v3h = (((((v3h + v4h) | 0) + msg[offset + m + 1]) | 0) + xh) | 0;
            xh = v14h ^ v3h;
            xl = v14l ^ v3l;
            v14h = xl;
            v14l = xh;
            xl = (v9l + v14l) | 0;
            v9h = (((v9h + v14h) | 0) + +((xl >>> 0) < (v9l >>> 0))) | 0;
            v9l = xl;
            xh = v4h ^ v9h;
            xl = v4l ^ v9l;
            v4h = (xh >>> 24) | (xl << 8);
            v4l = (xh << 8) | (xl >>> 24);
            m = S[j + 15];
            xl = (v3l + v4l) | 0;
            xh = +((xl >>> 0) < (v3l >>> 0));
            v3l = (xl + msg[offset + m]) | 0;
            xh = (xh + +((v3l >>> 0) < (xl >>> 0))) | 0;
            v3h = (((((v3h + v4h) | 0) + msg[offset + m + 1]) | 0) + xh) | 0;
            xh = v14h ^ v3h;
            xl = v14l ^ v3l;
            v14h = (xh >>> 16) | (xl << 16);
            v14l = (xh << 16) | (xl >>> 16);
            xl = (v9l + v14l) | 0;
            v9h = (((v9h + v14h) | 0) + +((xl >>> 0) < (v9l >>> 0))) | 0;
            v9l = xl;
            xh = v4h ^ v9h;
            xl = v4l ^ v9l;
            v4h = (xh << 1) | (xl >>> 31);
            v4l = (xh >>> 31) | (xl << 1);
        }
        H[0] ^= v0l ^ v8l;
        H[1] ^= v0h ^ v8h;
        H[2] ^= v1l ^ v9l;
        H[3] ^= v1h ^ v9h;
        H[4] ^= v2l ^ v10l;
        H[5] ^= v2h ^ v10h;
        H[6] ^= v3l ^ v11l;
        H[7] ^= v3h ^ v11h;
        H[8] ^= v4l ^ v12l;
        H[9] ^= v4h ^ v12h;
        H[10] ^= v5l ^ v13l;
        H[11] ^= v5h ^ v13h;
        H[12] ^= v6l ^ v14l;
        H[13] ^= v6h ^ v14h;
        H[14] ^= v7l ^ v15l;
        H[15] ^= v7h ^ v15h;
    }
    // END generated BLAKE2b compression
    destroy() {
        this.destroyed = true;
        clean(this.buffer32, this.S);
    }
}
/**
 * Blake2b hash function. 64-bit.
 * @param msg - message that would be hashed
 * @param opts - Optional output, MAC, salt, and personalization settings.
 *   `dkLen` must be 1..64 bytes; `salt` and `personalization`, if present,
 *   must be 16 bytes each. See {@link Blake2Opts}.
 * @returns Digest bytes.
 * @example
 * Hash a message with Blake2b.
 * ```ts
 * blake2b(new Uint8Array([97, 98, 99]));
 * ```
 * @example
 * Hash a message with Blake2b while selecting output, MAC, salt, and personalization settings.
 * ```ts
 * blake2b(new Uint8Array([97, 98, 99]), {
 *   dkLen: 32,
 *   key: new Uint8Array(32),
 *   salt: new Uint8Array(16),
 *   personalization: new Uint8Array(16),
 * });
 * ```
 */
const blake2b = /* @__PURE__ */ _createHasher((opts) => new _BLAKE2b(opts));
/**
 * BLAKE2-compress core method.
 * Runs only the round function over a caller-supplied local vector; callers initialize `v0..v15`
 * and apply the final `h[i] ^= v[i] ^ v[i + 8]` fold themselves.
 * @param s - flattened sigma schedule bytes
 * @param offset - starting word offset inside `msg`, not a byte offset
 * @param msg - message words
 * @param rounds - round count to execute
 * @param v0 - state word 0
 * @param v1 - state word 1
 * @param v2 - state word 2
 * @param v3 - state word 3
 * @param v4 - state word 4
 * @param v5 - state word 5
 * @param v6 - state word 6
 * @param v7 - state word 7
 * @param v8 - state word 8
 * @param v9 - state word 9
 * @param v10 - state word 10
 * @param v11 - state word 11
 * @param v12 - state word 12
 * @param v13 - state word 13
 * @param v14 - state word 14
 * @param v15 - state word 15
 * @returns Updated compression state words.
 * @example
 * Run the BLAKE2 compression core on zeroed state and message words.
 * ```ts
 * import { _compress } from '@noble/hashes/blake2.js';
 * const state = _compress(
 *   new Uint8Array(16),
 *   0,
 *   new Uint32Array(16),
 *   1,
 *   0, 0, 0, 0, 0, 0, 0, 0,
 *   0, 0, 0, 0, 0, 0, 0, 0
 * );
 * state.v0;
 * ```
 */
// prettier-ignore
function _compress(s, offset, msg, rounds, v0, v1, v2, v3, v4, v5, v6, v7, v8, v9, v10, v11, v12, v13, v14, v15) {
    let j = 0;
    for (let i = 0; i < rounds; i++) {
        ({ a: v0, b: v4, c: v8, d: v12 } = G1s(v0, v4, v8, v12, msg[offset + s[j++]]));
        ({ a: v0, b: v4, c: v8, d: v12 } = G2s(v0, v4, v8, v12, msg[offset + s[j++]]));
        ({ a: v1, b: v5, c: v9, d: v13 } = G1s(v1, v5, v9, v13, msg[offset + s[j++]]));
        ({ a: v1, b: v5, c: v9, d: v13 } = G2s(v1, v5, v9, v13, msg[offset + s[j++]]));
        ({ a: v2, b: v6, c: v10, d: v14 } = G1s(v2, v6, v10, v14, msg[offset + s[j++]]));
        ({ a: v2, b: v6, c: v10, d: v14 } = G2s(v2, v6, v10, v14, msg[offset + s[j++]]));
        ({ a: v3, b: v7, c: v11, d: v15 } = G1s(v3, v7, v11, v15, msg[offset + s[j++]]));
        ({ a: v3, b: v7, c: v11, d: v15 } = G2s(v3, v7, v11, v15, msg[offset + s[j++]]));
        ({ a: v0, b: v5, c: v10, d: v15 } = G1s(v0, v5, v10, v15, msg[offset + s[j++]]));
        ({ a: v0, b: v5, c: v10, d: v15 } = G2s(v0, v5, v10, v15, msg[offset + s[j++]]));
        ({ a: v1, b: v6, c: v11, d: v12 } = G1s(v1, v6, v11, v12, msg[offset + s[j++]]));
        ({ a: v1, b: v6, c: v11, d: v12 } = G2s(v1, v6, v11, v12, msg[offset + s[j++]]));
        ({ a: v2, b: v7, c: v8, d: v13 } = G1s(v2, v7, v8, v13, msg[offset + s[j++]]));
        ({ a: v2, b: v7, c: v8, d: v13 } = G2s(v2, v7, v8, v13, msg[offset + s[j++]]));
        ({ a: v3, b: v4, c: v9, d: v14 } = G1s(v3, v4, v9, v14, msg[offset + s[j++]]));
        ({ a: v3, b: v4, c: v9, d: v14 } = G2s(v3, v4, v9, v14, msg[offset + s[j++]]));
    }
    return { v0, v1, v2, v3, v4, v5, v6, v7, v8, v9, v10, v11, v12, v13, v14, v15 };
}
// Blake2s reuses the SHA-256 IV words as signed int32 snapshot.
const B2S_IV = /* @__PURE__ */ Int32Array.from(SHA256_IV);
/** Internal blake2s hash class. */
class _BLAKE2s extends _BLAKE2 {
    // Internal state, same as SHA-256
    S = B2S_IV.slice();
    constructor(opts = {}) {
        opts = checkOpts({}, opts, 'opts', B2_KEYS);
        const olen = opts.dkLen === undefined ? 32 : opts.dkLen;
        super(64, olen, Int32Array);
        checkBlake2Opts(olen, opts, 32, 8, 8);
        let { key, personalization, salt } = opts;
        let keyLength = 0;
        if (key !== undefined) {
            abytes(key, undefined, 'key');
            keyLength = key.length;
        }
        const H = this.S;
        // RFC 7693 §2.5: xor `p[0] = 0x0101kknn` directly into `h[0]`, since
        // BLAKE2s stores each state word as one `u32`.
        H[0] ^= this.outputLen | (keyLength << 8) | (0x01 << 16) | (0x01 << 24);
        if (salt !== undefined) {
            // Copy: u32() would throw on views with byteOffset not divisible by 4.
            const slt = u32(copyBytes(salt));
            H[4] ^= swap8IfBE(slt[0]);
            H[5] ^= swap8IfBE(slt[1]);
        }
        if (personalization !== undefined) {
            // Copy: u32() would throw on views with byteOffset not divisible by 4.
            const pers = u32(copyBytes(personalization));
            H[6] ^= swap8IfBE(pers[0]);
            H[7] ^= swap8IfBE(pers[1]);
        }
        if (key !== undefined) {
            // Pad to blockLen and update
            const tmp = new Uint8Array(this.blockLen);
            tmp.set(key);
            this.update(tmp);
            // The padded copy holds key material; buffer/state keep what they need.
            clean(tmp);
        }
    }
    get() {
        return this.S;
    }
    // BEGIN generated BLAKE2s compression
    // Generated by test/misc/unrolled-blake2.js from RFC 7693 SIGMA. Do not edit by hand.
    // Loop form with binary `| 0` additions and separate `^=` before shifts; smaller than ten
    // unrolled rounds while keeping both V8 and JSC in int32 arithmetic.
    // prettier-ignore
    compress(msg, offset, isLast) {
        const length = this.length, H = this.S;
        let v0 = H[0], v1 = H[1], v2 = H[2], v3 = H[3];
        let v4 = H[4], v5 = H[5], v6 = H[6], v7 = H[7];
        // B2S_IV is a module-evaluation snapshot of exported mutable SHA256_IV; retain those semantics.
        let v8 = B2S_IV[0], v9 = B2S_IV[1], v10 = B2S_IV[2], v11 = B2S_IV[3];
        let v12 = B2S_IV[4] ^ (length | 0), v13 = B2S_IV[5] ^ ((length / 4294967296) | 0);
        let v14 = isLast ? ~B2S_IV[6] : B2S_IV[6], v15 = B2S_IV[7];
        const S = BSIGMA;
        for (let j = 0; j < 160; j += 16) {
            v0 = (((v0 + (msg[offset + S[j]] | 0)) | 0) + v4) | 0;
            v1 = (((v1 + (msg[offset + S[j + 2]] | 0)) | 0) + v5) | 0;
            v2 = (((v2 + (msg[offset + S[j + 4]] | 0)) | 0) + v6) | 0;
            v3 = (((v3 + (msg[offset + S[j + 6]] | 0)) | 0) + v7) | 0;
            v12 ^= v0;
            v12 = (v12 >>> 16) | (v12 << 16);
            v13 ^= v1;
            v13 = (v13 >>> 16) | (v13 << 16);
            v14 ^= v2;
            v14 = (v14 >>> 16) | (v14 << 16);
            v15 ^= v3;
            v15 = (v15 >>> 16) | (v15 << 16);
            v8 = (v8 + v12) | 0;
            v9 = (v9 + v13) | 0;
            v10 = (v10 + v14) | 0;
            v11 = (v11 + v15) | 0;
            v4 ^= v8;
            v4 = (v4 >>> 12) | (v4 << 20);
            v5 ^= v9;
            v5 = (v5 >>> 12) | (v5 << 20);
            v6 ^= v10;
            v6 = (v6 >>> 12) | (v6 << 20);
            v7 ^= v11;
            v7 = (v7 >>> 12) | (v7 << 20);
            v0 = (((v0 + (msg[offset + S[j + 1]] | 0)) | 0) + v4) | 0;
            v1 = (((v1 + (msg[offset + S[j + 3]] | 0)) | 0) + v5) | 0;
            v2 = (((v2 + (msg[offset + S[j + 5]] | 0)) | 0) + v6) | 0;
            v3 = (((v3 + (msg[offset + S[j + 7]] | 0)) | 0) + v7) | 0;
            v12 ^= v0;
            v12 = (v12 >>> 8) | (v12 << 24);
            v13 ^= v1;
            v13 = (v13 >>> 8) | (v13 << 24);
            v14 ^= v2;
            v14 = (v14 >>> 8) | (v14 << 24);
            v15 ^= v3;
            v15 = (v15 >>> 8) | (v15 << 24);
            v8 = (v8 + v12) | 0;
            v9 = (v9 + v13) | 0;
            v10 = (v10 + v14) | 0;
            v11 = (v11 + v15) | 0;
            v4 ^= v8;
            v4 = (v4 >>> 7) | (v4 << 25);
            v5 ^= v9;
            v5 = (v5 >>> 7) | (v5 << 25);
            v6 ^= v10;
            v6 = (v6 >>> 7) | (v6 << 25);
            v7 ^= v11;
            v7 = (v7 >>> 7) | (v7 << 25);
            v0 = (((v0 + (msg[offset + S[j + 8]] | 0)) | 0) + v5) | 0;
            v1 = (((v1 + (msg[offset + S[j + 10]] | 0)) | 0) + v6) | 0;
            v2 = (((v2 + (msg[offset + S[j + 12]] | 0)) | 0) + v7) | 0;
            v3 = (((v3 + (msg[offset + S[j + 14]] | 0)) | 0) + v4) | 0;
            v15 ^= v0;
            v15 = (v15 >>> 16) | (v15 << 16);
            v12 ^= v1;
            v12 = (v12 >>> 16) | (v12 << 16);
            v13 ^= v2;
            v13 = (v13 >>> 16) | (v13 << 16);
            v14 ^= v3;
            v14 = (v14 >>> 16) | (v14 << 16);
            v10 = (v10 + v15) | 0;
            v11 = (v11 + v12) | 0;
            v8 = (v8 + v13) | 0;
            v9 = (v9 + v14) | 0;
            v5 ^= v10;
            v5 = (v5 >>> 12) | (v5 << 20);
            v6 ^= v11;
            v6 = (v6 >>> 12) | (v6 << 20);
            v7 ^= v8;
            v7 = (v7 >>> 12) | (v7 << 20);
            v4 ^= v9;
            v4 = (v4 >>> 12) | (v4 << 20);
            v0 = (((v0 + (msg[offset + S[j + 9]] | 0)) | 0) + v5) | 0;
            v1 = (((v1 + (msg[offset + S[j + 11]] | 0)) | 0) + v6) | 0;
            v2 = (((v2 + (msg[offset + S[j + 13]] | 0)) | 0) + v7) | 0;
            v3 = (((v3 + (msg[offset + S[j + 15]] | 0)) | 0) + v4) | 0;
            v15 ^= v0;
            v15 = (v15 >>> 8) | (v15 << 24);
            v12 ^= v1;
            v12 = (v12 >>> 8) | (v12 << 24);
            v13 ^= v2;
            v13 = (v13 >>> 8) | (v13 << 24);
            v14 ^= v3;
            v14 = (v14 >>> 8) | (v14 << 24);
            v10 = (v10 + v15) | 0;
            v11 = (v11 + v12) | 0;
            v8 = (v8 + v13) | 0;
            v9 = (v9 + v14) | 0;
            v5 ^= v10;
            v5 = (v5 >>> 7) | (v5 << 25);
            v6 ^= v11;
            v6 = (v6 >>> 7) | (v6 << 25);
            v7 ^= v8;
            v7 = (v7 >>> 7) | (v7 << 25);
            v4 ^= v9;
            v4 = (v4 >>> 7) | (v4 << 25);
        }
        H[0] ^= v0 ^ v8;
        H[1] ^= v1 ^ v9;
        H[2] ^= v2 ^ v10;
        H[3] ^= v3 ^ v11;
        H[4] ^= v4 ^ v12;
        H[5] ^= v5 ^ v13;
        H[6] ^= v6 ^ v14;
        H[7] ^= v7 ^ v15;
    }
    // END generated BLAKE2s compression
    destroy() {
        this.destroyed = true;
        clean(this.buffer32, this.S);
    }
}
function blake2sWrap(stateful) {
    const sharedState = { length: 0, S: new Int32Array(8) };
    // Off-heap Int32Array keeps compress() monomorphic with _BLAKE2.buffer32.
    const sharedMsg = new Int32Array(new ArrayBuffer(64));
    let busy = false;
    // Capture the generated method before callers can mutate the exported class prototype. Its
    // receiver is our closed numeric record, never an exported or externally reachable instance.
    const compress = Function.prototype.call.bind(_BLAKE2s.prototype.compress);
    function core(input, len, msg, state) {
        let pos = 0;
        for (; pos + 4 <= len; pos += 4)
            msg[pos >>> 2] =
                input[pos] | (input[pos + 1] << 8) | (input[pos + 2] << 16) | (input[pos + 3] << 24);
        let word = 0;
        for (let shift = 0; pos < len; pos++, shift += 8)
            word |= input[pos] << shift;
        if (pos & 3)
            msg[pos >>> 2] = word;
        const S = state.S;
        state.length = len;
        S.set(B2S_IV);
        S[0] ^= 0x01010020;
        compress(state, msg, 0, true);
        const out = new Uint8Array(32);
        for (let i = 0; i < 8; i++) {
            const v = S[i];
            const off = i << 2;
            out[off] = v;
            out[off + 1] = v >>> 8;
            out[off + 2] = v >>> 16;
            out[off + 3] = v >>> 24;
        }
        return out;
    }
    const hashOneShot = (input, len) => {
        const shared = !busy;
        const state = shared ? sharedState : { length: 0, S: new Int32Array(8) };
        const words = shared ? sharedMsg : new Int32Array(16);
        if (shared)
            busy = true;
        try {
            return core(input, len, words, state);
        }
        finally {
            for (let i = 0; i < 16; i++)
                words[i] = 0;
            for (let i = 0; i < 8; i++)
                state.S[i] = 0;
            state.length = 0;
            if (shared)
                busy = false;
        }
    };
    // Even an empty options object stays stateful: validating it is part of the existing API.
    return _wrapShortHash(stateful, 64, hashOneShot, true);
}
/**
 * Blake2s hash function. Focuses on 8-bit to 32-bit platforms.
 * @param msg - message that would be hashed
 * @param opts - Optional output, MAC, salt, and personalization settings.
 *   `dkLen` must be 1..32 bytes; `salt` and `personalization`, if present,
 *   must be 8 bytes each. See {@link Blake2Opts}.
 * @returns Digest bytes.
 * @example
 * Hash a message with Blake2s.
 * ```ts
 * blake2s(new Uint8Array([97, 98, 99]));
 * ```
 * @example
 * Hash a message with Blake2s while selecting output, MAC, salt, and personalization settings.
 * ```ts
 * blake2s(new Uint8Array([97, 98, 99]), {
 *   dkLen: 16,
 *   key: new Uint8Array(32),
 *   salt: new Uint8Array(8),
 *   personalization: new Uint8Array(8),
 * });
 * ```
 */
const blake2s = /* @__PURE__ */ blake2sWrap(
/* @__PURE__ */ _createHasher((opts) => new _BLAKE2s(opts)));

// ----- vendored @noble/hashes/argon2.js (MIT) -----
/**
 * Argon2 KDF from RFC 9106. Can be used to create a key from password and salt.
 * We suggest to use Scrypt. JS Argon is 3-4x slower than native code because of 64-bitness:
 * * argon uses uint64, but JS doesn't have fast uint64array: each u64 lives as two u32 halves
 * * u64 multiply-high is emulated; the exact high half is recovered from a f64 product (see `P`)
 * * the permutation `P` keeps its whole 16-word state in 32 u32 locals per register group,
 *   with the four independent G chains interleaved so the CPU can overlap their latency chains;
 *   one half-round of code runs twice, with the diagonal step reached by renaming locals
 * @module
 */


// RFC 9106 §3.1 type `y`: 0 = Argon2d, 1 = Argon2i, 2 = Argon2id. The numeric values are the
// spec-bound part here; the object keys are internal labels.
const AT = { Argon2d: 0, Argon2i: 1, Argon2id: 2 };
// RFC 9106 sync points constant `SL = 4`, fixed by the design rather than exposed as a tuning knob.
const ARGON2_SYNC_POINTS = 4;
// Preserve Argon2's `LE32(len(X)) || X` encoding for omitted
// optional fields by emitting empty bytes.
const abytesOrZero = (buf, errorTitle = '') => {
    if (buf === undefined)
        return Uint8Array.of();
    return kdfInputToBytes(buf, errorTitle);
};
// Scratch buffer holding three 1 KiB blocks: `[R(0..255), Q^T(256..511), Z(512..767)]`.
// Each block is 256 i32 = 128 interleaved low/high halves = RFC's 8x8 matrix of 16-byte registers.
// Only live inside a single synchronous `block()` call; wiped in `finally` and before any callback
// or `nextTick()` yield so concurrent async runs and aborted tasks never share or leak state.
const A2_BUF = /* @__PURE__ */ new Int32Array(768);
// Permutation P from RFC 9106 §3.6 over 8 16-byte registers (16 u64 words, each a pair of
// adjacent low/high i32s). The whole state is loaded into 32 i32 locals up front and stored
// once at the end, instead of paying per-quarter-round memory traffic.
//
// `P(s, d)` reads a contiguous 32-word row at `A2_BUF[s..s+31]` and writes its output transposed
// into column `d` (`A2_BUF[d + 32j + {0..3}]`). Running `P` on the 8 rows of R into `Q^T` and
// then on the 8 rows of `Q^T` into Z performs both row and column passes with one branchless
// function and leaves Z back in row-major order for sequential reads/writes on memory `B`.
//
// Each BlaMka step `A = A + B + 2 * trunc(A) * trunc(B)` (trunc = low 32 bits) computes the exact
// low word `rl` in int32, then recovers the exact high word (including the low-sum carry) in one
// float64 expression using `2ab + a + b = 2(a + 0.5)(b + 0.5) - 0.5` and `(rl ^ -2^31) =
// (rl >>> 0) - 2^31` (exact powers of two `2^-31` and `2^-32` avoid float64 division and bundler
// `var` lowering). RFC 9106 Figure 19 GB then rotates by 32, 24, 16, and 63 bits after each XOR.
//
// RFC 9106 Figure 18 runs G(0,4,8,12)..G(3,7,11,15), then G(0,5,10,15)..G(3,4,9,14). Only the
// column half is emitted, with four interleaved chains; a two-iteration loop rotates rows 1..3
// left by 1..3 slots between halves so the same code computes the diagonals, and the transposed
// stores undo that single rotation directly.
// BEGIN generated Argon2 permutation
// Generated by test/misc/unrolled-argon2.js. Do not edit by hand.
// prettier-ignore
const fHi = (a, b, rl) => ((((a >>> 0) + 0.5) * 4.6566128730773926e-10) * ((b >>> 0) + 0.5) - (rl ^ -2147483648) * 2.3283064365386963e-10) | 0;
// prettier-ignore
function P(s, d) {
    // No-op for valid offsets (s <= 480, d <= 540), lets the JIT drop overflow/bounds checks.
    s &= 0x1ff;
    d &= 0x3ff;
    let rl = 0, xl = 0, xh = 0;
    let V00l = A2_BUF[s], V00h = A2_BUF[s + 1];
    let V01l = A2_BUF[s + 2], V01h = A2_BUF[s + 3];
    let V02l = A2_BUF[s + 4], V02h = A2_BUF[s + 5];
    let V03l = A2_BUF[s + 6], V03h = A2_BUF[s + 7];
    let V04l = A2_BUF[s + 8], V04h = A2_BUF[s + 9];
    let V05l = A2_BUF[s + 10], V05h = A2_BUF[s + 11];
    let V06l = A2_BUF[s + 12], V06h = A2_BUF[s + 13];
    let V07l = A2_BUF[s + 14], V07h = A2_BUF[s + 15];
    let V08l = A2_BUF[s + 16], V08h = A2_BUF[s + 17];
    let V09l = A2_BUF[s + 18], V09h = A2_BUF[s + 19];
    let V10l = A2_BUF[s + 20], V10h = A2_BUF[s + 21];
    let V11l = A2_BUF[s + 22], V11h = A2_BUF[s + 23];
    let V12l = A2_BUF[s + 24], V12h = A2_BUF[s + 25];
    let V13l = A2_BUF[s + 26], V13h = A2_BUF[s + 27];
    let V14l = A2_BUF[s + 28], V14h = A2_BUF[s + 29];
    let V15l = A2_BUF[s + 30], V15h = A2_BUF[s + 31];
    // r = 0: G(0, 4, 8, 12), G(1, 5, 9, 13), G(2, 6, 10, 14), G(3, 7, 11, 15), four chains
    // interleaved; rows 1..3 then rotate left by 1..3 so r = 1 computes the diagonals.
    for (let r = 0;; r++) {
        // step 1: A += B + 2*AlBl; D = rotr64(D^A, 32) - all 4 chains
        rl = (((V00l + V04l) | 0) + (Math.imul(V00l, V04l) << 1)) | 0;
        V00h = (((V00h + V04h) | 0) + fHi(V00l, V04l, rl)) | 0;
        V00l = rl;
        xh = V12h ^ V00h;
        V12h = V12l ^ V00l;
        V12l = xh;
        rl = (((V01l + V05l) | 0) + (Math.imul(V01l, V05l) << 1)) | 0;
        V01h = (((V01h + V05h) | 0) + fHi(V01l, V05l, rl)) | 0;
        V01l = rl;
        xh = V13h ^ V01h;
        V13h = V13l ^ V01l;
        V13l = xh;
        rl = (((V02l + V06l) | 0) + (Math.imul(V02l, V06l) << 1)) | 0;
        V02h = (((V02h + V06h) | 0) + fHi(V02l, V06l, rl)) | 0;
        V02l = rl;
        xh = V14h ^ V02h;
        V14h = V14l ^ V02l;
        V14l = xh;
        rl = (((V03l + V07l) | 0) + (Math.imul(V03l, V07l) << 1)) | 0;
        V03h = (((V03h + V07h) | 0) + fHi(V03l, V07l, rl)) | 0;
        V03l = rl;
        xh = V15h ^ V03h;
        V15h = V15l ^ V03l;
        V15l = xh;
        // step 2: C += D + 2*ClDl; B = rotr64(B^C, 24) - all 4 chains
        rl = (((V08l + V12l) | 0) + (Math.imul(V08l, V12l) << 1)) | 0;
        V08h = (((V08h + V12h) | 0) + fHi(V08l, V12l, rl)) | 0;
        V08l = rl;
        xh = V04h ^ V08h;
        xl = V04l ^ V08l;
        V04h = (xh >>> 24) | (xl << 8);
        V04l = (xh << 8) | (xl >>> 24);
        rl = (((V09l + V13l) | 0) + (Math.imul(V09l, V13l) << 1)) | 0;
        V09h = (((V09h + V13h) | 0) + fHi(V09l, V13l, rl)) | 0;
        V09l = rl;
        xh = V05h ^ V09h;
        xl = V05l ^ V09l;
        V05h = (xh >>> 24) | (xl << 8);
        V05l = (xh << 8) | (xl >>> 24);
        rl = (((V10l + V14l) | 0) + (Math.imul(V10l, V14l) << 1)) | 0;
        V10h = (((V10h + V14h) | 0) + fHi(V10l, V14l, rl)) | 0;
        V10l = rl;
        xh = V06h ^ V10h;
        xl = V06l ^ V10l;
        V06h = (xh >>> 24) | (xl << 8);
        V06l = (xh << 8) | (xl >>> 24);
        rl = (((V11l + V15l) | 0) + (Math.imul(V11l, V15l) << 1)) | 0;
        V11h = (((V11h + V15h) | 0) + fHi(V11l, V15l, rl)) | 0;
        V11l = rl;
        xh = V07h ^ V11h;
        xl = V07l ^ V11l;
        V07h = (xh >>> 24) | (xl << 8);
        V07l = (xh << 8) | (xl >>> 24);
        // step 3: A += B + 2*AlBl; D = rotr64(D^A, 16) - all 4 chains
        rl = (((V00l + V04l) | 0) + (Math.imul(V00l, V04l) << 1)) | 0;
        V00h = (((V00h + V04h) | 0) + fHi(V00l, V04l, rl)) | 0;
        V00l = rl;
        xh = V12h ^ V00h;
        xl = V12l ^ V00l;
        V12h = (xh >>> 16) | (xl << 16);
        V12l = (xh << 16) | (xl >>> 16);
        rl = (((V01l + V05l) | 0) + (Math.imul(V01l, V05l) << 1)) | 0;
        V01h = (((V01h + V05h) | 0) + fHi(V01l, V05l, rl)) | 0;
        V01l = rl;
        xh = V13h ^ V01h;
        xl = V13l ^ V01l;
        V13h = (xh >>> 16) | (xl << 16);
        V13l = (xh << 16) | (xl >>> 16);
        rl = (((V02l + V06l) | 0) + (Math.imul(V02l, V06l) << 1)) | 0;
        V02h = (((V02h + V06h) | 0) + fHi(V02l, V06l, rl)) | 0;
        V02l = rl;
        xh = V14h ^ V02h;
        xl = V14l ^ V02l;
        V14h = (xh >>> 16) | (xl << 16);
        V14l = (xh << 16) | (xl >>> 16);
        rl = (((V03l + V07l) | 0) + (Math.imul(V03l, V07l) << 1)) | 0;
        V03h = (((V03h + V07h) | 0) + fHi(V03l, V07l, rl)) | 0;
        V03l = rl;
        xh = V15h ^ V03h;
        xl = V15l ^ V03l;
        V15h = (xh >>> 16) | (xl << 16);
        V15l = (xh << 16) | (xl >>> 16);
        // step 4: C += D + 2*ClDl; B = rotr64(B^C, 63) - all 4 chains
        rl = (((V08l + V12l) | 0) + (Math.imul(V08l, V12l) << 1)) | 0;
        V08h = (((V08h + V12h) | 0) + fHi(V08l, V12l, rl)) | 0;
        V08l = rl;
        xh = V04h ^ V08h;
        xl = V04l ^ V08l;
        V04h = (xh << 1) | (xl >>> 31);
        V04l = (xh >>> 31) | (xl << 1);
        rl = (((V09l + V13l) | 0) + (Math.imul(V09l, V13l) << 1)) | 0;
        V09h = (((V09h + V13h) | 0) + fHi(V09l, V13l, rl)) | 0;
        V09l = rl;
        xh = V05h ^ V09h;
        xl = V05l ^ V09l;
        V05h = (xh << 1) | (xl >>> 31);
        V05l = (xh >>> 31) | (xl << 1);
        rl = (((V10l + V14l) | 0) + (Math.imul(V10l, V14l) << 1)) | 0;
        V10h = (((V10h + V14h) | 0) + fHi(V10l, V14l, rl)) | 0;
        V10l = rl;
        xh = V06h ^ V10h;
        xl = V06l ^ V10l;
        V06h = (xh << 1) | (xl >>> 31);
        V06l = (xh >>> 31) | (xl << 1);
        rl = (((V11l + V15l) | 0) + (Math.imul(V11l, V15l) << 1)) | 0;
        V11h = (((V11h + V15h) | 0) + fHi(V11l, V15l, rl)) | 0;
        V11l = rl;
        xh = V07h ^ V11h;
        xl = V07l ^ V11l;
        V07h = (xh << 1) | (xl >>> 31);
        V07l = (xh >>> 31) | (xl << 1);
        if (r)
            break;
        // rows 1..3: rotate left by 1, 2, 3 slots
        xl = V04l;
        V04l = V05l;
        V05l = V06l;
        V06l = V07l;
        V07l = xl;
        xh = V04h;
        V04h = V05h;
        V05h = V06h;
        V06h = V07h;
        V07h = xh;
        xl = V08l;
        V08l = V10l;
        V10l = xl;
        xl = V09l;
        V09l = V11l;
        V11l = xl;
        xh = V08h;
        V08h = V10h;
        V10h = xh;
        xh = V09h;
        V09h = V11h;
        V11h = xh;
        xl = V15l;
        V15l = V14l;
        V14l = V13l;
        V13l = V12l;
        V12l = xl;
        xh = V15h;
        V15h = V14h;
        V14h = V13h;
        V13h = V12h;
        V12h = xh;
    }
    // Row r sits rotated left by r slots; transposed column stores undo that and transpose the
    // 8x8 matrix of 16-byte registers in one pass.
    A2_BUF[d] = V00l;
    A2_BUF[d + 1] = V00h;
    A2_BUF[d + 2] = V01l;
    A2_BUF[d + 3] = V01h;
    A2_BUF[d + 32] = V02l;
    A2_BUF[d + 33] = V02h;
    A2_BUF[d + 34] = V03l;
    A2_BUF[d + 35] = V03h;
    A2_BUF[d + 64] = V07l;
    A2_BUF[d + 65] = V07h;
    A2_BUF[d + 66] = V04l;
    A2_BUF[d + 67] = V04h;
    A2_BUF[d + 96] = V05l;
    A2_BUF[d + 97] = V05h;
    A2_BUF[d + 98] = V06l;
    A2_BUF[d + 99] = V06h;
    A2_BUF[d + 128] = V10l;
    A2_BUF[d + 129] = V10h;
    A2_BUF[d + 130] = V11l;
    A2_BUF[d + 131] = V11h;
    A2_BUF[d + 160] = V08l;
    A2_BUF[d + 161] = V08h;
    A2_BUF[d + 162] = V09l;
    A2_BUF[d + 163] = V09h;
    A2_BUF[d + 192] = V13l;
    A2_BUF[d + 193] = V13h;
    A2_BUF[d + 194] = V14l;
    A2_BUF[d + 195] = V14h;
    A2_BUF[d + 224] = V15l;
    A2_BUF[d + 225] = V15h;
    A2_BUF[d + 226] = V12l;
    A2_BUF[d + 227] = V12h;
}
// END generated Argon2 permutation
// Computes `out ^= G(X, Y)` (`xorOut`) or `out = G(X, Y)`. All reads and writes on `x` are
// sequential 1 KiB sweeps; `A2_BUF` holds `[R, Q^T, Z]` so outputs never collide with inputs.
function block(x, xPos, yPos, outPos, xorOut) {
    xPos &= 0x3fffffff;
    yPos &= 0x3fffffff;
    outPos &= 0x3fffffff;
    for (let i = 0; i < 256; i += 4) {
        A2_BUF[i] = x[xPos + i] ^ x[yPos + i];
        A2_BUF[i + 1] = x[xPos + i + 1] ^ x[yPos + i + 1];
        A2_BUF[i + 2] = x[xPos + i + 2] ^ x[yPos + i + 2];
        A2_BUF[i + 3] = x[xPos + i + 3] ^ x[yPos + i + 3];
    }
    // Row pass: R -> Q^T (transposed), then column pass: Q^T -> Z (transposed back to row-major).
    P(0, 256);
    P(32, 260);
    P(64, 264);
    P(96, 268);
    P(128, 272);
    P(160, 276);
    P(192, 280);
    P(224, 284);
    P(256, 512);
    P(288, 516);
    P(320, 520);
    P(352, 524);
    P(384, 528);
    P(416, 532);
    P(448, 536);
    P(480, 540);
    if (xorOut) {
        for (let i = 0; i < 256; i += 4) {
            x[outPos + i] ^= A2_BUF[i] ^ A2_BUF[512 + i];
            x[outPos + i + 1] ^= A2_BUF[i + 1] ^ A2_BUF[513 + i];
            x[outPos + i + 2] ^= A2_BUF[i + 2] ^ A2_BUF[514 + i];
            x[outPos + i + 3] ^= A2_BUF[i + 3] ^ A2_BUF[515 + i];
        }
    }
    else {
        for (let i = 0; i < 256; i += 4) {
            x[outPos + i] = A2_BUF[i] ^ A2_BUF[512 + i];
            x[outPos + i + 1] = A2_BUF[i + 1] ^ A2_BUF[513 + i];
            x[outPos + i + 2] = A2_BUF[i + 2] ^ A2_BUF[514 + i];
            x[outPos + i + 3] = A2_BUF[i + 3] ^ A2_BUF[515 + i];
        }
    }
}
// Variable-Length Hash Function H'
// Returns bytes, not words; 1024-byte block callers explicitly reinterpret with `u32(...)`.
function Hp(A, dkLen) {
    const A8 = u8(A);
    const T = new Uint32Array(1);
    const T8 = u8(T);
    // Argon2 H' prefixes dkLen as LE32; native Uint32Array writes would serialize as BE on s390x.
    T[0] = swap8IfBE(dkLen);
    const first = blake2b.create({ dkLen: Math.min(dkLen, 64) });
    let V;
    try {
        // Fast path
        V = first.update(T8).update(A8).digest();
    }
    catch (error) {
        first.destroy();
        throw error;
    }
    if (dkLen <= 64)
        return V;
    let out;
    try {
        out = new Uint8Array(dkLen);
        // RFC 9106 Figure 8: each intermediate `V_i` contributes only `W_i`, its first 32 bytes; only
        // `V_{r+1}` is emitted in full at the remaining length.
        out.set(V.subarray(0, 32));
        let pos = 32;
        // Rest blocks. Each V_i is a fresh unkeyed BLAKE2b-512; restoring one hasher from a pristine
        // template skips per-block construction and option validation.
        const init = blake2b.create();
        const Vh = blake2b.create();
        try {
            for (; dkLen - pos > 64; pos += 32) {
                init._cloneInto(Vh).update(V).digestInto(V);
                out.set(V.subarray(0, 32), pos);
            }
        }
        finally {
            Vh.destroy();
            init.destroy();
        }
        // Last block
        const last = blake2b.create({ dkLen: dkLen - pos });
        try {
            last.update(V).digestInto(out.subarray(pos));
        }
        finally {
            last.destroy();
        }
        // H' is byte-oriented; returning `u32(out)` would silently drop dkLen % 4 tail bytes.
        return out;
    }
    catch (error) {
        if (out)
            clean(out);
        throw error;
    }
    finally {
        clean(V, T);
    }
}
// Used only inside argon2 / argon2Async!
function indexAlpha(r, s, laneLen, segmentLen, index, randL, sameLane = false) {
    // RFC 9106 §3.4.2 Figures 12-13: map `J1` / `J2` into the current lane's reference area `W`.
    let area;
    if (r === 0) {
        if (s === 0)
            area = index - 1;
        else if (sameLane)
            area = s * segmentLen + index - 1;
        else
            area = s * segmentLen + (index == 0 ? -1 : 0);
    }
    else if (sameLane)
        area = laneLen - segmentLen + index - 1;
    else
        area = laneLen - segmentLen + (index == 0 ? -1 : 0);
    const startPos = r !== 0 && s !== ARGON2_SYNC_POINTS - 1 ? (s + 1) * segmentLen : 0;
    // Exact floor(|W| * floor(J1^2 / 2^32) / 2^32) via exact low product and `* 2^-32`.
    const randLow = Math.imul(randL, randL);
    const randHigh = ((randL * randL - (randLow >>> 0)) * 2.3283064365386963e-10 + 0.5) >>> 0;
    const areaLow = Math.imul(area, randHigh);
    const areaHigh = ((area * randHigh - (areaLow >>> 0)) * 2.3283064365386963e-10 + 0.5) | 0;
    const pos = startPos + (area - 1 - areaHigh);
    return pos >= laneLen ? pos - laneLen : pos;
}
// Exclusive `2^32` sentinel used by `isU32(...)`, not the inclusive maximum u32 value.
const maxUint32 = 0x100000000;
const ARGON2_DEFAULT_MEMORY = 0x100000; // 1024 ** 2 KiB (1 GiB)
const ARGON2_DEFAULT_MAXMEM = 0x40000000; // 1024 ** 3 B (1 GiB)
// Validate safe JS integers in `[0, 2^32 - 1]`.
function isU32(num) {
    return Number.isSafeInteger(num) && num >= 0 && num < maxUint32;
}
// prettier-ignore
const ARGON2_KEYS = [
    't', 'm', 'p', 'version', 'key', 'personalization', 'dkLen', 'asyncTick', 'maxmem', 'onProgress',
];
function argon2Opts(opts = {}) {
    opts = checkOpts({}, opts, 'opts', ARGON2_KEYS);
    // Null-prototype copy: omitted `key` / `personalization` / `onProgress` are read directly
    // from `merged` later, so they must not fall through to Object.prototype pollution.
    const merged = Object.assign(Object.create(null), {
        t: 3,
        m: ARGON2_DEFAULT_MEMORY,
        p: 1,
        version: 0x13,
        dkLen: 32,
        maxmem: ARGON2_DEFAULT_MAXMEM,
        asyncTick: 10,
    });
    // Unknown keys are copied through unchanged here and later ignored unless
    // destructuring consumes them.
    for (let [k, v] of Object.entries(opts))
        if (v !== undefined)
            merged[k] = v;
    const { dkLen, p, m, t, version, onProgress, asyncTick } = merged;
    anumber(dkLen, 'dkLen');
    anumber(p, 'p');
    anumber(m, 'm');
    anumber(t, 't');
    // RFC 9106 §3.1: tag length `T` MUST be an integer number of bytes from 4 to 2^32-1.
    if (!isU32(dkLen) || dkLen < 4)
        throw new RangeError('"dkLen" must be 4..');
    _checkOutputLength(dkLen, 'dkLen');
    if (!isU32(p) || p < 1 || p >= Math.pow(2, 24))
        throw new RangeError('"p" must be 1..2^24');
    if (!isU32(m))
        throw new RangeError('"m" must be 0..2^32');
    if (!isU32(t) || t < 1)
        throw new RangeError('"t" (iterations) must be 1..2^32');
    if (onProgress !== undefined && typeof onProgress !== 'function')
        throw new TypeError('"onProgress" must be a function');
    anumber(asyncTick, 'asyncTick');
    /*
    Memory size m MUST be an integer number of kibibytes from 8*p
    to 2^(32)-1. The actual number of blocks is m', which is m
    rounded down to the nearest multiple of 4*p.
    */
    if (!isU32(m) || m < 8 * p)
        throw new RangeError('"m" (memory) must be at least 8*p bytes');
    anumber(version, 'version');
    // Accept legacy `0x10` for compatibility even though RFC 9106 profiles standardize `0x13`.
    if (version !== 0x10 && version !== 0x13)
        throw new RangeError('"version" must be 0x10 or 0x13, got ' + version);
    return merged;
}
function argon2InitialHash(password, salt, type, opts) {
    const ownedInputs = [];
    const BUF = new Uint32Array(1);
    const BUF8 = u8(BUF);
    let h;
    let H0;
    let succeeded = false;
    const rememberOwned = (input, bytes) => {
        if (typeof input === 'string')
            ownedInputs.push(bytes);
        return bytes;
    };
    try {
        const passwordBytes = rememberOwned(password, kdfInputToBytes(password, 'password'));
        const saltBytes = rememberOwned(salt, kdfInputToBytes(salt, 'salt'));
        if (!isU32(passwordBytes.length))
            throw new RangeError('"password" must be less of length 1..4Gb');
        // RFC 9106 §3.1 only requires S <= 2^32-1 bytes and says 16 bytes is RECOMMENDED for password
        // hashing; this library intentionally takes the stricter common >=8-byte salt path.
        if (!isU32(saltBytes.length) || saltBytes.length < 8)
            throw new RangeError('"salt" must be of length 8..4Gb');
        if (!Object.values(AT).includes(type))
            throw new Error('"type" was invalid');
        let { p, dkLen, m, t, version, key, personalization, maxmem, onProgress, asyncTick } = argon2Opts(opts);
        // Validation
        const keyInput = key;
        key = rememberOwned(keyInput, abytesOrZero(keyInput, 'key'));
        const personalizationInput = personalization;
        personalization = rememberOwned(personalizationInput, abytesOrZero(personalizationInput, 'personalization'));
        // RFC 9106 §3.1: K and X are 0..2^32-1 bytes; longer values would wrap LE32(length) below.
        if (!isU32(key.length))
            throw new RangeError('"key" must be of length 0..4Gb');
        if (!isU32(personalization.length))
            throw new RangeError('"personalization" must be of length 0..4Gb');
        // H_0 = H^(64)(LE32(p) || LE32(T) || LE32(m) || LE32(t) ||
        //       LE32(v) || LE32(y) || LE32(length(P)) || P ||
        //       LE32(length(S)) || S ||  LE32(length(K)) || K ||
        //       LE32(length(X)) || X)
        h = blake2b.create();
        for (let item of [p, dkLen, m, t, version, type]) {
            // RFC 9106 H0 encodes these scalars as LE32, so normalize the host word before
            // exposing bytes.
            BUF[0] = swap8IfBE(item);
            h.update(BUF8);
        }
        for (let i of [passwordBytes, saltBytes, key, personalization]) {
            BUF[0] = swap8IfBE(i.length); // BUF is u32 array, this is valid once normalized to LE bytes
            h.update(BUF8).update(i);
        }
        // Reserve two extra LE32 words after the 64-byte `H_0` so Figures 3-4 can append
        // `LE32(0 or 1) || LE32(i)` in place for the lane-starting blocks.
        H0 = new Uint32Array(18);
        h.digestInto(u8(H0));
        succeeded = true;
        return { H0, p, dkLen, m, t, version, maxmem, onProgress, asyncTick };
    }
    finally {
        // digestInto() does not destroy BLAKE2 state. It and all string-derived inputs contain secrets.
        if (h)
            h.destroy();
        clean(BUF, ...ownedInputs);
        if (!succeeded && H0)
            clean(H0);
    }
}
function argon2Init(password, salt, type, opts) {
    const { H0, p, dkLen, m, t, version, maxmem, onProgress, asyncTick } = argon2InitialHash(password, salt, type, opts);
    // 256 i32 = 1024 (BLOCK_SIZE), fills A2_BUF on processing
    let B;
    try {
        // Params
        const lanes = p;
        // m' = 4 * p * floor (m / 4p)
        const mP = 4 * p * Math.floor(m / (ARGON2_SYNC_POINTS * p));
        //q = m' / p columns
        const laneLen = Math.floor(mP / p);
        const segmentLen = Math.floor(laneLen / ARGON2_SYNC_POINTS);
        const memUsed = mP * 1024;
        anumber(maxmem, 'maxmem');
        if (!isU32(maxmem))
            throw new RangeError('"maxmem" expected <2**32, got ' + maxmem);
        if (memUsed > maxmem)
            throw new RangeError('"maxmem" limit was hit: memUsed(mP*1024)=' + memUsed + ', maxmem=' + maxmem);
        if (dkLen > maxmem)
            throw new RangeError('"maxmem" limit was hit: dkLen=' + dkLen + ', maxmem=' + maxmem);
        B = new Int32Array(memUsed / 4);
        // Fill first blocks
        for (let l = 0; l < p; l++) {
            const i = 256 * laneLen * l;
            H0[17] = swap8IfBE(l);
            for (let j = 0; j < 2; j++) {
                H0[16] = swap8IfBE(j);
                const block = Hp(H0, 1024);
                try {
                    B.set(swap32IfBE(u32(block)), i + j * 256);
                }
                finally {
                    clean(block);
                }
            }
        }
        let perBlock;
        if (onProgress) {
            // The first segment of the first pass skips two preinitialized blocks per lane.
            const totalBlock = t * ARGON2_SYNC_POINTS * p * segmentLen - 2 * p;
            // Invoke callback if progress changes from 10.01 to 10.02
            // Allows to draw smooth progress bar on up to 8K screen
            const callbackPer = Math.max(Math.floor(totalBlock / 10000), 1);
            let blockCnt = 0;
            perBlock = () => {
                blockCnt++;
                if (onProgress && (!(blockCnt % callbackPer) || blockCnt === totalBlock))
                    onProgress(blockCnt / totalBlock);
            };
        }
        return { type, mP, p, t, version, B, laneLen, lanes, segmentLen, dkLen, perBlock, asyncTick };
    }
    catch (error) {
        if (B)
            clean(B);
        throw error;
    }
    finally {
        clean(H0);
    }
}
function argon2Output(B, p, laneLen, dkLen) {
    const B_final = new Uint32Array(256);
    try {
        for (let l = 0; l < p; l++)
            for (let j = 0; j < 256; j++)
                B_final[j] ^= B[256 * (laneLen * l + laneLen - 1) + j];
        // RFC 9106 feeds the final XOR block into H' in little-endian byte order.
        return Hp(swap32IfBE(B_final), dkLen);
    }
    finally {
        clean(B_final);
    }
}
function argon2(type, password, salt, opts) {
    // [address, input, zero_block, tmp] format so a single Int32Array feeds `block()`.
    const address = new Int32Array(4 * 256);
    const ctx = argon2Init(password, salt, type, opts);
    const { mP, p, t, version, B, laneLen, lanes, segmentLen, perBlock } = ctx;
    try {
        address[256 + 6] = mP;
        address[256 + 8] = t;
        address[256 + 10] = type;
        for (let r = 0; r < t; r++) {
            // RFC 9106 step 6 XORs onto prior passes only for version `0x13`; pass 0 and `0x10` write.
            const xorOut = r > 0 && version === 0x13;
            address[256 + 0] = r;
            for (let s = 0; s < ARGON2_SYNC_POINTS; s++) {
                address[256 + 4] = s;
                // RFC 9106 §3.4.1.3: Argon2id uses data-independent addressing only in pass 0, slices 0-1.
                const dataIndependent = type == AT.Argon2i || (type == AT.Argon2id && r === 0 && s < 2);
                for (let l = 0; l < p; l++) {
                    address[256 + 2] = l;
                    address[256 + 12] = 0;
                    let startPos = 0;
                    if (r === 0 && s === 0) {
                        startPos = 2;
                        if (dataIndependent) {
                            address[256 + 12]++;
                            block(address, 256, 2 * 256, 3 * 256, false);
                            block(address, 3 * 256, 2 * 256, 0, false);
                        }
                    }
                    const laneStart = l * laneLen;
                    const laneEnd = laneStart + laneLen - 1;
                    let offset = laneStart + s * segmentLen + startPos;
                    let prev = offset === laneStart ? laneEnd : offset - 1;
                    for (let index = startPos; index < segmentLen; index++, offset++) {
                        if (perBlock) {
                            clean(A2_BUF);
                            perBlock();
                        }
                        let randL, randH;
                        if (dataIndependent) {
                            const i128 = index & 127;
                            // RFC 9106 §3.4.1.2: regenerate the 128-(J1, J2) address block every 128 blocks.
                            if (i128 === 0) {
                                address[256 + 12]++;
                                block(address, 256, 2 * 256, 3 * 256, false);
                                block(address, 3 * 256, 2 * 256, 0, false);
                            }
                            randL = address[2 * i128] >>> 0;
                            randH = address[2 * i128 + 1] >>> 0;
                        }
                        else {
                            const T = 256 * prev;
                            randL = B[T] >>> 0;
                            randH = B[T + 1] >>> 0;
                        }
                        const refLane = r === 0 && s === 0 ? l : lanes === 1 ? 0 : randH % lanes;
                        const refPos = indexAlpha(r, s, laneLen, segmentLen, index, randL, refLane === l);
                        const refBlock = laneLen * refLane + refPos;
                        block(B, 256 * prev, 256 * refBlock, offset * 256, xorOut);
                        prev = offset;
                    }
                }
            }
        }
        return argon2Output(B, p, laneLen, ctx.dkLen);
    }
    finally {
        clean(A2_BUF, address, B);
    }
}
/**
 * Argon2d GPU-resistant version.
 * @param password - password or input key material
 * @param salt - unique salt value
 * @param opts - Argon2 cost and optional tuning parameters. See {@link ArgonOpts}.
 * @returns Derived key bytes.
 * @throws On wrong argument types. {@link TypeError}
 * @throws On wrong argument ranges or values. {@link RangeError}
 * @example
 * Derive a key with Argon2d.
 * ```ts
 * argon2d('password', 'salt1234', { t: 1, m: 8, p: 1, dkLen: 32 });
 * ```
 * @example
 * Derive a key with optional secret and scheduler controls.
 * ```ts
 * const progressLog: number[] = [];
 * argon2d('password', 'salt1234', {
 *   t: 1,
 *   m: 8,
 *   p: 1,
 *   dkLen: 32,
 *   version: 0x13,
 *   key: 'secret',
 *   personalization: 'application',
 *   maxmem: 1024 * 1024,
 *   asyncTick: 1,
 *   onProgress(progress) {
 *     progressLog.push(progress);
 *   },
 * });
 * ```
 */
const argon2d = (password, salt, opts = {}) => argon2(AT.Argon2d, password, salt, opts);
/**
 * Argon2i side-channel-resistant version.
 * @param password - password or input key material
 * @param salt - unique salt value
 * @param opts - Argon2 cost and optional tuning parameters. See {@link ArgonOpts}.
 * @returns Derived key bytes.
 * @throws On wrong argument types. {@link TypeError}
 * @throws On wrong argument ranges or values. {@link RangeError}
 * @example
 * Derive a key with Argon2i.
 * ```ts
 * argon2i('password', 'salt1234', { t: 1, m: 8, p: 1, dkLen: 32 });
 * ```
 */
const argon2i = (password, salt, opts = {}) => argon2(AT.Argon2i, password, salt, opts);
/**
 * Argon2id, combining i+d, the most popular version from RFC 9106.
 * @param password - password or input key material
 * @param salt - unique salt value
 * @param opts - Argon2 cost and optional tuning parameters. See {@link ArgonOpts}.
 * @returns Derived key bytes.
 * @throws On wrong argument types. {@link TypeError}
 * @throws On wrong argument ranges or values. {@link RangeError}
 * @example
 * Derive a key with Argon2id.
 * ```ts
 * argon2id('password', 'salt1234', { t: 1, m: 8, p: 1, dkLen: 32 });
 * ```
 */
const argon2id = (password, salt, opts = {}) => argon2(AT.Argon2id, password, salt, opts);
async function argon2Async(type, password, salt, opts) {
    const address = new Int32Array(4 * 256);
    const ctx = argon2Init(password, salt, type, opts);
    const { mP, p, t, version, B, laneLen, lanes, segmentLen, perBlock, asyncTick } = ctx;
    try {
        address[256 + 6] = mP;
        address[256 + 8] = t;
        address[256 + 10] = type;
        let ts = Date.now();
        for (let r = 0; r < t; r++) {
            const xorOut = r > 0 && version === 0x13;
            address[256 + 0] = r;
            for (let s = 0; s < ARGON2_SYNC_POINTS; s++) {
                address[256 + 4] = s;
                const dataIndependent = type == AT.Argon2i || (type == AT.Argon2id && r === 0 && s < 2);
                for (let l = 0; l < p; l++) {
                    address[256 + 2] = l;
                    address[256 + 12] = 0;
                    let startPos = 0;
                    if (r === 0 && s === 0) {
                        startPos = 2;
                        if (dataIndependent) {
                            address[256 + 12]++;
                            block(address, 256, 2 * 256, 3 * 256, false);
                            block(address, 3 * 256, 2 * 256, 0, false);
                        }
                    }
                    const laneStart = l * laneLen;
                    const laneEnd = laneStart + laneLen - 1;
                    let offset = laneStart + s * segmentLen + startPos;
                    let prev = offset === laneStart ? laneEnd : offset - 1;
                    for (let index = startPos; index < segmentLen; index++, offset++) {
                        if (perBlock) {
                            clean(A2_BUF);
                            perBlock();
                        }
                        let randL, randH;
                        if (dataIndependent) {
                            const i128 = index & 127;
                            if (i128 === 0) {
                                address[256 + 12]++;
                                block(address, 256, 2 * 256, 3 * 256, false);
                                block(address, 3 * 256, 2 * 256, 0, false);
                            }
                            randL = address[2 * i128] >>> 0;
                            randH = address[2 * i128 + 1] >>> 0;
                        }
                        else {
                            const T = 256 * prev;
                            randL = B[T] >>> 0;
                            randH = B[T + 1] >>> 0;
                        }
                        const refLane = r === 0 && s === 0 ? l : lanes === 1 ? 0 : randH % lanes;
                        const refPos = indexAlpha(r, s, laneLen, segmentLen, index, randL, refLane === l);
                        const refBlock = laneLen * refLane + refPos;
                        block(B, 256 * prev, 256 * refBlock, offset * 256, xorOut);
                        prev = offset;
                        // Yield if the clock goes backwards or the work budget has elapsed.
                        const diff = Date.now() - ts;
                        if (diff >= 0 && diff < asyncTick)
                            continue;
                        clean(A2_BUF);
                        await nextTick();
                        // Scheduler delay is outside the synchronous work budget.
                        ts = Date.now();
                    }
                }
            }
        }
        return argon2Output(B, p, laneLen, ctx.dkLen);
    }
    finally {
        clean(A2_BUF, address, B);
    }
}
/**
 * Argon2d async GPU-resistant version.
 * @param password - password or input key material
 * @param salt - unique salt value
 * @param opts - Argon2 cost and optional tuning parameters. See {@link ArgonOpts}.
 * @returns Promise resolving to derived key bytes.
 * @throws On wrong argument types. {@link TypeError}
 * @throws On wrong argument ranges or values. {@link RangeError}
 * @example
 * Derive a key with Argon2d asynchronously.
 * ```ts
 * await argon2dAsync('password', 'salt1234', { t: 1, m: 8, p: 1, dkLen: 32 });
 * ```
 * @example
 * Derive a key asynchronously with optional secret and scheduler controls.
 * ```ts
 * await argon2dAsync('password', 'salt1234', {
 *   t: 1,
 *   m: 8,
 *   p: 1,
 *   dkLen: 32,
 *   version: 0x13,
 *   key: 'secret',
 *   personalization: 'application',
 *   maxmem: 1024 * 1024,
 *   asyncTick: 1,
 *   onProgress(progress) {
 *     if (progress > 1) throw new Error('invalid progress');
 *   },
 * });
 * ```
 */
const argon2dAsync = (password, salt, opts = {}) => argon2Async(AT.Argon2d, password, salt, opts);
/**
 * Argon2i async side-channel-resistant version.
 * @param password - password or input key material
 * @param salt - unique salt value
 * @param opts - Argon2 cost and optional tuning parameters. See {@link ArgonOpts}.
 * @returns Promise resolving to derived key bytes.
 * @throws On wrong argument types. {@link TypeError}
 * @throws On wrong argument ranges or values. {@link RangeError}
 * @example
 * Derive a key with Argon2i asynchronously.
 * ```ts
 * await argon2iAsync('password', 'salt1234', { t: 1, m: 8, p: 1, dkLen: 32 });
 * ```
 */
const argon2iAsync = (password, salt, opts = {}) => argon2Async(AT.Argon2i, password, salt, opts);
/**
 * Argon2id async, combining i+d, the most popular version from RFC 9106.
 * @param password - password or input key material
 * @param salt - unique salt value
 * @param opts - Argon2 cost and optional tuning parameters. See {@link ArgonOpts}.
 * @returns Promise resolving to derived key bytes.
 * @throws On wrong argument types. {@link TypeError}
 * @throws On wrong argument ranges or values. {@link RangeError}
 * @example
 * Derive a key with Argon2id asynchronously.
 * ```ts
 * await argon2idAsync('password', 'salt1234', { t: 1, m: 8, p: 1, dkLen: 32 });
 * ```
 */
const argon2idAsync = (password, salt, opts = {}) => argon2Async(AT.Argon2id, password, salt, opts);

return { argon2idAsync };
})();
const ed25519Module = (() => {
// ----- vendored @noble/ed25519/index.js (MIT) -----
/*! noble-ed25519 - MIT License (c) 2019 Paul Miller (paulmillr.com) */
/**
 * 5KB JS implementation of ed25519 EdDSA signatures.
 * Targets RFC8032, FIPS 186-5, and ZIP215 behavior.
 * @module
 * @example
 * ```js

(async () => {
  const secretKey = ed.utils.randomSecretKey();
  const message = Uint8Array.from([0xab, 0xbc, 0xcd, 0xde]);
  const pubKey = await ed.getPublicKeyAsync(secretKey); // Sync methods are also present
  const signature = await ed.signAsync(message, secretKey);
  const isValid = await ed.verifyAsync(signature, message, pubKey);
})();
```
 */
/**
 * Curve params. edwards25519 uses the RFC equation `-x² + y² = 1 + dx²y²`.
 * The stored `a` literal below is `p - 1`, i.e. the field-element encoding of RFC `a = -1`.
 * * P = `2n**255n - 19n` // field over which calculations are done
 * * N = `2n**252n + 27742317777372353535851937790883648493n` // prime-order subgroup order
 * * h = 8 // cofactor
 * * a = `Fp.create(BigInt(-1))` // equation param, stored here as `p - 1`
 * * d = -121665/121666 a.k.a. `Fp.neg(121665 * Fp.inv(121666))` // equation param
 * * Gx, Gy are coordinates of Generator / base point
 *
 * Mirror noble-curves: Point.CURVE() exposes shared params, but callers must not be able to mutate
 * that shared view and desynchronize it from the arithmetic constants captured below.
 */
const freeze = Object.freeze;
const P = 0x7fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffedn;
const N = 0x1000000000000000000000000000000014def9dea2f79cd65812631a5cf5d3edn;
const _d = 0x52036cee2b6ffe738cc740797779e89800700a4d4141d8ab75eb4dca135978a3n;
const Gx = 0x216936d3cd6e53fec0a4e231fdd6dc5c692cc7609525a7b2c9562d608f25d51an;
const Gy = 0x6666666666666666666666666666666666666666666666666666666666666658n;
const _a = P - 1n; // field-element encoding of RFC `a = -1`
const ed25519_CURVE = freeze({
    p: P,
    n: N,
    h: 8n,
    a: _a,
    d: _d,
    Gx,
    Gy,
});
// Shared 32-byte encoded width for Ed25519 points, scalars, signatures/2, and keys. Named LEN
// rather than RFC 8032's `L`, which names the group order (stored here as `N`).
const LEN = 32;
// Helpers and Precomputes sections are reused between libraries
// ## Helpers
// ----------
/** Checks if something is Uint8Array. Be careful: nodejs Buffer will return true. */
const isBytes = (a) => {
    // Plain `instanceof Uint8Array` is too strict for some Buffer / proxy / cross-realm cases.
    // The fallback still requires a real ArrayBuffer view, so plain
    // JSON-deserialized `{ constructor: ... }` spoofing is rejected, and
    // `BYTES_PER_ELEMENT === 1` keeps the fallback on byte-oriented views.
    return (a instanceof Uint8Array ||
        (ArrayBuffer.isView(a) &&
            a.constructor.name === 'Uint8Array' &&
            a.BYTES_PER_ELEMENT === 1));
};
/** Asserts something is Bytes. */
const abytes = (value, length, title = '') => {
    // Success path first: this runs at the start of every update() / digestInto(), and the
    // common `abytes(data)` form must not pay for length handling it does not use.
    if (isBytes(value) && (length === undefined || value.length === length))
        return value;
    // Error path: recompute freely to build the exact message.
    const bytes = isBytes(value);
    const ofLen = length !== undefined ? ` of length ${length}` : '';
    const got = bytes ? `length=${value.length}` : `type=${typeof value}`;
    const message = (title ? `"${title}" ` : '') + 'expected Uint8Array' + ofLen + ', got ' + got;
    if (!bytes)
        throw new TypeError(message);
    throw new RangeError(message);
};
// Validate, then take one owned copy, so later caller mutation cannot be observed — e.g. cannot
// make sign()'s nonce derivation and challenge derivation see different messages.
const snapshotBytes = (value, title = '', length) => Uint8Array.from(abytes(value, length, title));
// Callers keep values non-negative and within the requested width; padStart() won't truncate over-wide inputs.
const padh = (n, pad) => n.toString(16).padStart(pad, '0');
// hexes[0xf0] === 'f0'
const hexes = /* @__PURE__ */ Array.from({ length: 256 }, (_, i) => padh(i, 2));
/** Convert byte array to hex string. */
const bytesToHex = (bytes) => {
    // `hex += hexes[byte]` per byte would keep millions of tiny string pieces alive for large
    // inputs. Joining 4096 bytes at a time adds one flat string per batch instead.
    // for-of (not an index loop) throws TypeError on detached buffers instead of returning ''.
    const batch = [];
    let hex = '';
    for (const byte of abytes(bytes)) {
        batch.push(hexes[byte]);
        if (batch.length === 4096) {
            hex += batch.join('');
            batch.length = 0;
        }
    }
    return hex + batch.join('');
};
/** Convert hex string to byte array. */
const hexToBytes = (hex) => {
    const e = 'hex invalid'; // Strict ASCII hex only, with one generic error for parse failures.
    if (typeof hex !== 'string')
        throw new TypeError(e);
    if (hex.length % 2 || !/^[\da-f]*$/i.test(hex))
        throw new RangeError(e);
    const array = new Uint8Array(hex.length / 2);
    for (let ai = 0, hi = 0; ai < array.length; ai++, hi += 2) {
        const n1 = hex.charCodeAt(hi);
        const n2 = hex.charCodeAt(hi + 1);
        // Regex guarantees ASCII. For 0..9/A..F/a..f, this maps char codes to 0..15.
        array[ai] = ((n1 & 15) + (n1 >> 6) * 9) * 16 + (n2 & 15) + (n2 >> 6) * 9;
    }
    return array;
};
// WebCrypto is available in all modern environments
/** Copies several Uint8Arrays into one. */
const concatBytes = (...arrays) => {
    let sum = 0;
    for (const a of arrays)
        sum += abytes(a).length;
    const res = new Uint8Array(sum);
    let pad = 0;
    for (const a of arrays) {
        res.set(a, pad);
        pad += a.length;
    }
    return res;
};
/**
 * WebCrypto OS-level CSPRNG (random number generator).
 * Will throw when not available; large-request ceilings are delegated to getRandomValues().
 */
const randomBytes = (len = LEN) => {
    if (typeof len !== 'number')
        throw new TypeError('"len" expected number, got ' + typeof len);
    if (!Number.isSafeInteger(len) || len < 0)
        throw new RangeError('"len" expected non-negative safe integer, got ' + len);
    const c = globalThis?.crypto;
    if (typeof c?.getRandomValues !== 'function')
        throw new Error('crypto.getRandomValues must be defined, consider polyfill');
    return c.getRandomValues(new Uint8Array(len));
};
/** Inclusive-lower, exclusive-upper bigint range assertion. */
const arange = (n, min, max, msg = 'bad number: out of range') => {
    if (typeof n !== 'bigint')
        throw new TypeError(msg);
    if (min <= n && n < max)
        return n;
    throw new RangeError(msg);
};
const abool = (value, title) => {
    if (typeof value !== 'boolean')
        throw new TypeError(`"${title}" expected boolean, got type=${typeof value}`);
    return value;
};
/** Canonical modular reduction. Callers must provide a positive modulus. */
const mod = (a, b = P) => {
    if (typeof a !== 'bigint' || typeof b !== 'bigint')
        throw new TypeError('mod: expected bigint');
    return (a %= b) >= 0n ? a : b + a;
};
// Low-255-bit mask used by the `2^255 - 19` fast reduction in `modP(...)`.
const P_MASK = (1n << 255n) - 1n;
// Fast reduction for the special prime `2^255 - 19`. This path assumes nonnegative inputs; the
// generic fallback would simply be `mod(num, P)`.
const modP = (num) => {
    if (num < 0n)
        throw new RangeError('negative coordinate');
    let r = (num >> 255n) * 19n + (num & P_MASK);
    r = (r >> 255n) * 19n + (r & P_MASK);
    return r % P;
};
// Reduce modulo the subgroup order stored in implementation constant `N` (RFC 8032's `L`).
const modN = (a) => mod(a, N);
/** Modular inversion using extended euclidean GCD. Variable-time (non-CT). */
const invert = (number, modulo) => {
    if (number === 0n)
        throw new Error('invert: expected non-zero number');
    // modulo = 1 is the zero ring: gcd(x, 1) = 1 makes the loop below "succeed" and return the
    // useless inverse 0. Reject it like pow() and invertCt() do.
    if (modulo <= 1n)
        throw new Error('invert: expected modulus > 1, got ' + modulo);
    // This is variable-time: the loop count depends on `number`.
    let a = mod(number, modulo);
    let b = modulo;
    // Only the Bézout coefficient of `number` (x/u chain) is tracked; the coefficient of `modulo`
    // never affects the output, so it is not computed.
    // prettier-ignore
    let x = 0n, u = 1n;
    while (a !== 0n) {
        const q = b / a;
        const r = b - a * q;
        const m = x - u * q;
        // prettier-ignore
        b = a, a = r, x = u, u = m;
    }
    const gcd = b;
    if (gcd !== 1n)
        throw new Error('invert: does not exist');
    return mod(x, modulo);
};
// Dynamic lookup keeps sync/async hash providers configurable at runtime. Both exported slots are
// caller-owned and may be unset; wrapper helpers use this lookup first and then enforce the digest
// contract instead of trusting provider output.
const _hash = (name) => {
    const fn = hashes[name];
    if (typeof fn !== 'function')
        throw new Error('hashes.' + name + ' not set');
    return fn;
};
// All exported provider slots are caller-configurable and may be unset or return arbitrary values,
// so wrapper helpers must enforce the exact 64-byte SHA-512 digest contract instead of trusting providers.
const callHash = (...m) => abytes(_hash('sha512')(concatBytes(...m)), 64, 'digest');
const callHashAsync = async (...m) => abytes(await _hash('sha512Async')(concatBytes(...m)), 64, 'digest');
/**
 * SHA-512 helper used by the synchronous API.
 * @param msg - Message bytes to hash.
 * @returns 64-byte SHA-512 digest.
 * @example
 * Hash message bytes after wiring the synchronous SHA-512 implementation.
 *
 * ```ts
 * import * as ed from '@noble/ed25519';
 * import { sha512 } from '@noble/hashes/sha2.js';
 *
 * ed.hashes.sha512 = sha512;
 * const digest = ed.hash(new Uint8Array([1, 2, 3]));
 * ```
 */
// Public helper validates the message boundary explicitly; the configured provider is still looked
// up dynamically and its output is checked with `callHash(...)`.
const hash = (msg) => callHash(abytes(msg, undefined, 'message'));
// Runtime class guard: this is `instanceof Point`, so cross-realm / duplicate-bundle Point objects
// are rejected even if they are structurally identical.
const apoint = (p) => {
    if (p instanceof Point)
        return p;
    throw new TypeError('Point expected');
};
// ## End of Helpers
// -----------------
// Exclusive upper bound `2^256` used by 32-byte decode/serialization range checks.
const B256 = 2n ** 256n;
const TWO_P = 2n * P;
/**
 * Point in XYZT extended coordinates.
 * @param X - X coordinate.
 * @param Y - Y coordinate.
 * @param Z - Projective Z coordinate.
 * @param T - Cached cross-product term.
 * @example
 * Do point arithmetic with the built-in base point and encode the result as hex.
 *
 * ```ts
 * const hex = Point.BASE.double().toHex();
 * ```
 */
class Point {
    static BASE;
    static ZERO;
    X;
    Y;
    Z;
    T;
    // The constructor checks coordinate bounds and that Z is invertible. Use assertValidity()
    // to check the curve equation and the relation between the extended coordinates.
    constructor(X, Y, Z, T) {
        const max = B256;
        this.X = arange(X, 0n, max);
        this.Y = arange(Y, 0n, max);
        this.Z = arange(Z, 1n, max);
        if (Z === P || Z === TWO_P)
            throw new RangeError('bad point: projective Z is zero modulo p');
        this.T = arange(T, 0n, max);
        freeze(this);
    }
    static CURVE() {
        return ed25519_CURVE;
    }
    static fromAffine(p) {
        return new Point(p.x, p.y, 1n, modP(p.x * p.y));
    }
    /** RFC8032 5.1.3: Uint8Array to Point. */
    static fromBytes(bytes, zip215 = false) {
        const normed = snapshotBytes(bytes, 'point', LEN); // owned copy: sign-bit mask below mutates it
        abool(zip215, 'zip215');
        // adjust first LE byte = last BE byte
        const lastByte = normed[31];
        normed[31] = lastByte & ~0x80;
        const y = bytesToNumberLE(normed);
        // After clearing the sign bit, parsed `y` is always < 2^255. ZIP-215 still accepts the full
        // post-mask range here, while strict RFC8032 decoding further requires `y < p`.
        if (!zip215)
            arange(y, 0n, P);
        const y2 = modP(y * y); // y²
        const u = mod(y2 - 1n); // u=y²-1
        const v = modP(_d * y2 + 1n); // v=dy²+1
        let { isValid, value: x } = uvRatio(u, v); // (uv³)(uv⁷)^(p-5)/8; square root
        if (!isValid)
            throw new Error('bad point: y not sqrt'); // not square root: bad point
        const isLastByteOdd = !!(lastByte & 0x80); // x_0, last bit
        // ZIP-215-compatible decoding keeps the x=0 / sign-bit=1 encoding accepted; strict RFC 8032
        // rejects it, but the vendored ZIP-215 compliance vectors include this form in A/R bytes.
        if (!zip215 && x === 0n && isLastByteOdd)
            throw new Error('bad point: x==0, isLastByteOdd'); // x=0, x_0=1
        if (isLastByteOdd !== !!(x & 1n))
            x = mod(-x); // adjust sign of x coordinate
        return new Point(x, y, 1n, modP(x * y)); // Z=1, T=xy
    }
    static fromHex(hex, zip215) {
        return Point.fromBytes(hexToBytes(hex), zip215);
    }
    get x() {
        return this.toAffine().x;
    }
    get y() {
        return this.toAffine().y;
    }
    /** Checks if the point is valid and on-curve. */
    assertValidity() {
        const a = _a;
        const d = _d;
        const p = this;
        // Intentional stricter-than-on-curve policy: reject ZERO by default because many protocols
        // require a non-zero point, and silently accepting identity points is a common caller mistake.
        if (p.is0())
            throw new Error('bad point: ZERO');
        // Equation in affine coordinates: ax² + y² = 1 + dx²y²
        // Equation in projective coordinates (X/Z, Y/Z, Z):  (aX² + Y²)Z² = Z⁴ + dX²Y²
        const { X, Y, Z, T } = p;
        const X2 = modP(X * X); // X²
        const Y2 = modP(Y * Y); // Y²
        const Z2 = modP(Z * Z); // Z²
        const Z4 = modP(Z2 * Z2); // Z⁴
        const aX2 = modP(X2 * a); // aX²
        const left = modP(Z2 * (aX2 + Y2)); // (aX² + Y²)Z²
        const right = mod(Z4 + modP(d * modP(X2 * Y2))); // Z⁴ + dX²Y²
        if (left !== right)
            throw new Error('bad point: equation left != right (1)');
        // In Extended coordinates we also have T, which is x*y=T/Z: check X*Y == Z*T
        const XY = modP(X * Y);
        const ZT = modP(Z * T);
        if (XY !== ZT)
            throw new Error('bad point: equation left != right (2)');
        return this;
    }
    /** Equality check: compare points P&Q. */
    equals(other) {
        const { X: X1, Y: Y1, Z: Z1 } = this;
        const { X: X2, Y: Y2, Z: Z2 } = apoint(other); // checks class equality
        return modP(X1 * Z2) === modP(X2 * Z1) && modP(Y1 * Z2) === modP(Y2 * Z1);
    }
    is0() {
        return this.equals(I);
    }
    /** Flip point over y coordinate. */
    negate() {
        return new Point(mod(-this.X), this.Y, this.Z, mod(-this.T));
    }
    /** Point doubling. Complete formula. Cost: `4M + 4S + 1*a + 6add + 1*2`. */
    double() {
        const { X: X1, Y: Y1, Z: Z1 } = this;
        const a = _a;
        // https://hyperelliptic.org/EFD/g1p/auto-twisted-extended.html#doubling-dbl-2008-hwcd
        const A = modP(X1 * X1);
        const B = modP(Y1 * Y1);
        const C = modP(2n * Z1 * Z1);
        const D = modP(a * A);
        const x1y1 = mod(X1 + Y1);
        const E = mod(modP(x1y1 * x1y1) - A - B);
        const G = mod(D + B);
        const F = mod(G - C);
        const H = mod(D - B);
        const X3 = modP(E * F);
        const Y3 = modP(G * H);
        const T3 = modP(E * H);
        const Z3 = modP(F * G);
        return new Point(X3, Y3, Z3, T3);
    }
    /** Point addition. Complete formula. Cost: `9M + 1*a + 1*d + 7add`. */
    add(other) {
        const { X: X1, Y: Y1, Z: Z1, T: T1 } = this;
        const { X: X2, Y: Y2, Z: Z2, T: T2 } = apoint(other); // doesn't check if other on-curve
        const a = _a;
        const d = _d;
        // https://hyperelliptic.org/EFD/g1p/auto-twisted-extended.html#addition-add-2008-hwcd
        const A = modP(X1 * X2);
        const B = modP(Y1 * Y2);
        const C = modP(modP(T1 * d) * T2);
        const D = modP(Z1 * Z2);
        const E = mod(modP(mod(X1 + Y1) * mod(X2 + Y2)) - A - B);
        const F = mod(D - C);
        const G = mod(D + C);
        const H = mod(B - modP(a * A));
        const X3 = modP(E * F);
        const Y3 = modP(G * H);
        const T3 = modP(E * H);
        const Z3 = modP(F * G);
        return new Point(X3, Y3, Z3, T3);
    }
    subtract(other) {
        return this.add(apoint(other).negate());
    }
    /**
     * Point-by-scalar multiplication. Safe mode requires `1 <= n < CURVE.n`.
     * Unsafe mode additionally permits `n = 0` and returns the identity point for that case.
     * Uses {@link wNAF} for base point.
     * Uses fake point to mitigate side-channel leakage.
     * @param n - scalar by which point is multiplied
     * @param safe - safe mode guards against timing attacks; unsafe mode is faster
     */
    multiply(n, safe = true) {
        abool(safe, 'safe');
        // Mirror noble-curves: unsafe mode still validates scalar range first, but intentionally keeps
        // `n = 0` as the one extra accepted case used by verification-style callers.
        if (!safe && n === 0n)
            return I;
        arange(n, 1n, N);
        if (!safe && this.is0())
            return I;
        if (n === 1n)
            return this;
        if (this.equals(G))
            return wNAF(n).p;
        // init result point & fake point
        let p = I;
        let f = G;
        let d = this;
        // Safe mode always runs 256 iterations so ladder length can't leak the scalar's
        // leading zero bits; unsafe mode stops at the top set bit for speed.
        for (let i = 0; safe ? i < 256 : n > 0n; i++) {
            // if bit is present, add to point
            // if not present, add to fake, for timing safety
            if (n & 1n)
                p = p.add(d);
            else if (safe)
                f = f.add(d);
            d = d.double();
            n >>= 1n;
        }
        return p;
    }
    multiplyUnsafe(scalar) {
        return this.multiply(scalar, false);
    }
    /** Convert point to 2d xy affine point. (X, Y, Z) ∋ (x=X/Z, y=Y/Z) */
    toAffine() {
        const { X, Y, Z } = this;
        // Fast-path only for the identity point; all other inputs still go through inversion.
        if (this.equals(I))
            return { x: 0n, y: 1n };
        const iz = invert(Z, P);
        // (Z * Z^-1) must be 1, otherwise bad math
        if (modP(Z * iz) !== 1n)
            throw new Error('invalid inverse');
        // x = X*Z^-1; y = Y*Z^-1
        return { x: modP(X * iz), y: modP(Y * iz) };
    }
    toBytes() {
        const { x, y } = this.toAffine();
        const b = numTo32bLE(y);
        // store sign in first LE byte
        b[31] |= x & 1n ? 0x80 : 0;
        return b;
    }
    toHex() {
        return bytesToHex(this.toBytes());
    }
    clearCofactor() {
        return this.multiply(8n, false); // h = 8
    }
    isSmallOrder() {
        return this.clearCofactor().is0();
    }
    isTorsionFree() {
        // Multiply by big number N. We can't `mul(N)` because of checks. Instead, we `mul(N/2)*2+1`;
        // N is odd, so N/2 truncates and the final `add(this)` is always needed.
        return this.multiply(N / 2n, false)
            .double()
            .add(this)
            .is0();
    }
}
/** Generator / base point */
const G = new Point(Gx, Gy, 1n, mod(Gx * Gy));
/** Identity / zero point */
const I = new Point(0n, 1n, 1n, 0n);
// Static aliases
Point.BASE = G;
Point.ZERO = I;
const numTo32bLE = (num) => hexToBytes(padh(arange(num, 0n, B256), 64)).reverse();
// Caller-enforced width: some sites require 32-byte RFC encodings, while others intentionally feed
// wider SHA-512 output chunks through the same little-endian parser.
const bytesToNumberLE = (b) => BigInt('0x' + bytesToHex(Uint8Array.from(abytes(b)).reverse()));
const pow2 = (x, power) => {
    // pow2(x, 4) == x^(2^4)
    // Negative `power` values are not rejected here and currently leave `x` unchanged.
    let r = x;
    while (power-- > 0) {
        r = modP(r * r);
    }
    return r;
};
// prettier-ignore
const pow_2_252_3 = (x) => {
    const x2 = modP(x * x); // x^2,       bits 1
    const b2 = modP(x2 * x); // x^3,       bits 11
    const b4 = modP(pow2(b2, 2) * b2); // x^(2^4-1), bits 1111
    const b5 = modP(pow2(b4, 1) * x); // x^(2^5-1), bits 11111
    const b10 = modP(pow2(b5, 5) * b5); // x^(2^10-1)
    const b20 = modP(pow2(b10, 10) * b10); // x^(2^20-1)
    const b40 = modP(pow2(b20, 20) * b20); // x^(2^40-1)
    const b80 = modP(pow2(b40, 40) * b40); // x^(2^80-1)
    const b160 = modP(pow2(b80, 80) * b80); // x^(2^160-1)
    const b240 = modP(pow2(b160, 80) * b80); // x^(2^240-1)
    const b250 = modP(pow2(b240, 10) * b10); // x^(2^250-1)
    return modP(pow2(b250, 2) * x); // x^((p-5)/8), used by RFC8032 point decode
};
const RM1 = 0x2b8324804fc1df0b2b4d00993dfbd7a72f431806ad2fe478c4ee1b274a0ea0b0n; // 2^((p-1)/4) = sqrt(-1)
// RFC8032 §5.1.3 square-root helper for point decompression. `value` is only meaningful when
// `isValid` is true; callers are also expected to pass canonical field elements with non-zero `v`.
// prettier-ignore
const uvRatio = (u, v) => {
    const v3 = modP(v * modP(v * v)); // v³
    const v7 = modP(modP(v3 * v3) * v); // v⁷
    const pow = pow_2_252_3(modP(u * v7)); // (uv⁷)^(p-5)/8
    let x = modP(u * modP(v3 * pow)); // (uv³)(uv⁷)^(p-5)/8
    const vx2 = modP(v * modP(x * x)); // vx²
    const root1 = x; // First root candidate
    const root2 = modP(x * RM1); // Second root candidate; RM1 is √-1
    const useRoot1 = vx2 === u; // If vx² = u (mod p), x is a square root
    const useRoot2 = vx2 === mod(-u); // If vx² = -u, set x <-- x * 2^((p-1)/4)
    const noRoot = vx2 === mod(-u * RM1); // There is no valid root, vx² = -u√-1
    if (useRoot1)
        x = root1;
    if (useRoot2 || noRoot)
        x = root2; // We return root2 anyway, for const-time
    if ((mod(x) & 1n) === 1n)
        x = mod(-x); // edIsNegative
    return { isValid: useRoot1 || useRoot2, value: x };
};
// Reduce a little-endian byte string modulo the subgroup order `N` (RFC 8032's `L`); the `hash`
// param name reflects the common caller shape, not an input restriction.
const modL_LE = (hash) => modN(bytesToNumberLE(hash));
// RFC8032 5.1.5. Split the 64-byte hashed seed into the clamped scalar half and nonce prefix.
const hashedToExtK = (hashed) => {
    // slice creates a copy, unlike subarray
    const copy = snapshotBytes(hashed);
    const head = copy.slice(0, 32);
    head[0] &= 248; // Clamp bits: 0b1111_1000
    head[31] &= 127; // 0b0111_1111
    head[31] |= 64; // 0b0100_0000
    const prefix = copy.slice(32); // secret key "prefix"
    // RFC words this as `[s]B`; reducing the clamped little-endian scalar modulo `N` is equivalent
    // for base-point multiplication because `G` already has subgroup order `N`.
    const scalar = modL_LE(head);
    const point = G.multiply(scalar); // public key point
    const pointBytes = point.toBytes(); // point serialized to Uint8Array
    return { head, prefix, scalar, point, pointBytes };
};
// RFC8032 5.1.5; getPublicKey async, sync. Hash secret key and extract point.
const getExtendedPublicKeyAsync = (secretKey) => callHashAsync(abytes(secretKey, LEN, 'secretKey')).then(hashedToExtK);
const getExtendedPublicKey = (secretKey) => hashedToExtK(callHash(abytes(secretKey, LEN, 'secretKey')));
/**
 * Creates a 32-byte Ed25519 public key from the RFC 8032 32-byte secret-key seed. Async.
 * @param secretKey - 32-byte RFC 8032 secret-key seed, not a 64-byte expanded secret key.
 * @returns 32-byte public key.
 * @throws On wrong argument types. {@link TypeError}
 * @throws On wrong argument ranges or values. {@link RangeError}
 * @example
 * Derive the public key bytes for a newly generated signer secret.
 *
 * ```ts
 * import * as ed from '@noble/ed25519';
 *
 * const secretKey = ed.utils.randomSecretKey();
 * const publicKey = await ed.getPublicKeyAsync(secretKey);
 * ```
 */
const getPublicKeyAsync = (secretKey) => getExtendedPublicKeyAsync(secretKey).then((p) => p.pointBytes);
/**
 * Creates a 32-byte Ed25519 public key from the RFC 8032 32-byte secret-key seed.
 * To use, set `hashes.sha512` first.
 * @param secretKey - 32-byte RFC 8032 secret-key seed, not a 64-byte expanded secret key.
 * @returns 32-byte public key.
 * @throws If synchronous SHA-512 has not been configured in `hashes`. {@link Error}
 * @throws On wrong argument types. {@link TypeError}
 * @throws On wrong argument ranges or values. {@link RangeError}
 * @example
 * Derive the public key entirely through the synchronous API.
 *
 * ```ts
 * import * as ed from '@noble/ed25519';
 * import { sha512 } from '@noble/hashes/sha2.js';
 *
 * ed.hashes.sha512 = sha512;
 * const secretKey = ed.utils.randomSecretKey();
 * const publicKey = ed.getPublicKey(secretKey);
 * ```
 */
const getPublicKey = (secretKey) => getExtendedPublicKey(secretKey).pointBytes;
const hashFinishAsync = async ({ input, finish }) => finish(await callHashAsync(input));
const hashFinishSync = ({ input, finish }) => finish(callHash(input));
// Code, shared between sync & async sign
const _sign = (e, rBytes, msg) => {
    const { pointBytes: A, scalar: s } = e;
    const r = modL_LE(rBytes); // r was created outside, reduce it modulo L
    // RFC 8032 5.1.6 allows r mod L = 0, and SUPERCOP ref10 accepts the resulting identity-point
    // signature.
    // We intentionally keep the safe multiply() rejection here so a miswired all-zero SHA-512 provider
    // fails loudly instead of silently producing a degenerate signature.
    const R = G.multiply(r).toBytes(); // R = [r]B
    const hashable = concatBytes(R, A, msg); // dom2(F, C) || R || A || PH(M)
    const finish = (hashed) => {
        // k = SHA512(dom2(F, C) || R || A || PH(M))
        const S = modN(r + modL_LE(hashed) * s); // S = (r + k * s) mod L; 0 <= s < l
        return abytes(concatBytes(R, numTo32bLE(S)), 64); // 64-byte sig: 32-byte encoded R point || 32-byte LE(S)
    };
    return { input: hashable, finish };
};
/**
 * Signs message using secret key. Async.
 * Follows RFC8032 5.1.6.
 * @param message - Message bytes to sign.
 * @param secretKey - 32-byte RFC 8032 secret-key seed, not a 64-byte expanded secret key.
 * @returns 64-byte Ed25519 signature.
 * @throws On wrong argument types. {@link TypeError}
 * @throws On wrong argument ranges or values. {@link RangeError}
 * @example
 * Sign an arbitrary message with a fresh Ed25519 secret key.
 *
 * ```ts
 * import * as ed from '@noble/ed25519';
 *
 * const secretKey = ed.utils.randomSecretKey();
 * const message = new Uint8Array([1, 2, 3]);
 * const signature = await ed.signAsync(message, secretKey);
 * ```
 */
const signAsync = async (message, secretKey) => {
    const m = snapshotBytes(message, 'message');
    const e = await getExtendedPublicKeyAsync(secretKey);
    // r = SHA512(dom2(F, C) || prefix || PH(M)); then generate R, k, S and the signature.
    return hashFinishAsync(_sign(e, await callHashAsync(e.prefix, m), m));
};
/**
 * Signs message using secret key. To use, set `hashes.sha512` first.
 * Follows RFC8032 5.1.6.
 * @param message - Message bytes to sign.
 * @param secretKey - 32-byte RFC 8032 secret-key seed, not a 64-byte expanded secret key.
 * @returns 64-byte Ed25519 signature.
 * @throws If synchronous SHA-512 has not been configured in `hashes`. {@link Error}
 * @throws On wrong argument types. {@link TypeError}
 * @throws On wrong argument ranges or values. {@link RangeError}
 * @example
 * Use the sync API when you've wired a SHA-512 implementation yourself.
 *
 * ```ts
 * import * as ed from '@noble/ed25519';
 * import { sha512 } from '@noble/hashes/sha2.js';
 *
 * ed.hashes.sha512 = sha512;
 * const secretKey = ed.utils.randomSecretKey();
 * const signature = ed.sign(new Uint8Array([1, 2, 3]), secretKey);
 * ```
 */
const sign = (message, secretKey) => {
    const m = snapshotBytes(message, 'message');
    const e = getExtendedPublicKey(secretKey);
    // r = SHA512(dom2(F, C) || prefix || PH(M)); then generate R, k, S and the signature.
    return hashFinishSync(_sign(e, callHash(e.prefix, m), m));
};
const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
// Reads an options key. Own properties win; keys inherited from `Object.prototype` are treated as
// absent (prototype pollution must never be consumed), keys inherited from anything else throw.
const getOwnOption = (opts, key) => {
    if (hasOwn(opts, key))
        return opts[key];
    if (!(key in opts))
        return undefined;
    for (let p = Object.getPrototypeOf(opts); p !== null; p = Object.getPrototypeOf(p)) {
        if (!hasOwn(p, key))
            continue;
        if (p === Object.prototype)
            return undefined; // pollution: ignore
        throw new TypeError(`"${key}" option must be an own property`);
    }
    return undefined;
};
// Exported defaults favor ZIP-215 interoperability semantics; callers must opt into the stricter
// branch with `{ zip215: false }`.
// Preserves the exported ZIP-215 default for `{}` / `{ zip215: undefined }`, not just omitted opts.
// Any ordinary object is accepted regardless of prototype (class instances, null-prototype objects,
// objects from other realms); exotic built-ins (Date, Map, boxed primitives...) are rejected via
// their built-in tag instead of being treated as an empty options object.
const getZip215 = (options) => {
    if (options === null ||
        typeof options !== 'object' ||
        Array.isArray(options) ||
        ArrayBuffer.isView(options) ||
        Object.prototype.toString.call(options) !== '[object Object]')
        throw new TypeError('expected valid options object');
    const zip215 = getOwnOption(options, 'zip215');
    return zip215 === undefined ? true : abool(zip215, 'zip215');
};
const _verify = (sig, msg, publicKey, options) => {
    // Point decoding and the challenge hash must use the same signature and public-key bytes.
    sig = snapshotBytes(sig, 'signature', 64);
    msg = abytes(msg, undefined, 'message');
    publicKey = snapshotBytes(publicKey, 'publicKey', LEN);
    const zip215 = getZip215(options);
    const r = sig.subarray(0, LEN);
    const s = bytesToNumberLE(sig.subarray(LEN, 64)); // Decode second half as an integer S;
    let A, R, SB;
    try {
        // zip215=true is good for consensus-critical apps. =false follows RFC8032 / NIST186-5.
        // zip215=true:  0 <= y < MASK (2^256 for ed25519)
        // zip215=false: 0 <= y < P (2^255-19 for ed25519)
        A = Point.fromBytes(publicKey, zip215);
        R = Point.fromBytes(r, zip215);
        SB = G.multiply(s, false); // 0 <= s < l is done inside
    }
    catch {
        // Even a decode failure goes through the provider, so hash errors still reach the caller.
        return { input: Uint8Array.of(), finish: () => false };
    }
    // Use the original encodings, including ZIP215's unreduced points. Message-copy failures
    // propagate to the caller.
    const hashable = concatBytes(r, publicKey, msg); // dom2(F, C) || R || A || PH(M)
    const finish = (hashed) => {
        // Policy: strict mode intentionally rejects all small-order public keys, even though the raw RFC
        // equation text is looser here. This matches libsodium and avoids weak / ambiguous verification
        // outcomes where unusual low-order public keys can make distinct key/signature combinations verify.
        if (!zip215 && A.isSmallOrder())
            return false;
        // k = SHA512(dom2(F, C) || R || A || PH(M))
        const k = modL_LE(hashed);
        const RkA = R.add(A.multiply(k, false));
        // Extended group equation
        // [8][S]B = [8]R + [8][k]A'
        return RkA.subtract(SB).clearCofactor().is0();
    };
    return { input: hashable, finish };
};
/**
 * Verifies a signature on message and public key. Async.
 * The implementation is based on RFC8032 5.1.7, but default opts use ZIP-215 semantics; pass
 * `{ zip215: false }` for the library's stricter branch.
 * @param signature - 64-byte signature.
 * @param message - Signed message bytes.
 * @param publicKey - 32-byte public key.
 * @param opts - Verification options. Defaults to ZIP-215 semantics. See {@link EdDSAVerifyOpts}.
 * @returns `true` when the signature is valid.
 * @throws On wrong argument types. {@link TypeError}
 * @throws On wrong argument ranges or values. {@link RangeError}
 * @example
 * Verify the signature against the same message and derived public key.
 *
 * ```ts
 * import * as ed from '@noble/ed25519';
 *
 * const secretKey = ed.utils.randomSecretKey();
 * const message = new Uint8Array([1, 2, 3]);
 * const publicKey = await ed.getPublicKeyAsync(secretKey);
 * const signature = await ed.signAsync(message, secretKey);
 * const isValid = await ed.verifyAsync(signature, message, publicKey);
 * ```
 */
const verifyAsync = async (signature, message, publicKey, opts = {}) => hashFinishAsync(_verify(signature, message, publicKey, opts));
/**
 * Verifies a signature on message and public key using the synchronous hash path.
 * The implementation is based on RFC8032 5.1.7, but default opts use ZIP-215 semantics; pass
 * `{ zip215: false }` for the library's stricter branch.
 * @param signature - 64-byte signature.
 * @param message - Signed message bytes.
 * @param publicKey - 32-byte public key.
 * @param opts - Verification options. Defaults to ZIP-215 semantics. See {@link EdDSAVerifyOpts}.
 * @returns `true` when the signature is valid.
 * @throws If synchronous SHA-512 has not been configured in `hashes`. {@link Error}
 * @throws On wrong argument types. {@link TypeError}
 * @throws On wrong argument ranges or values. {@link RangeError}
 * @example
 * Verify a signature entirely through the synchronous API.
 *
 * ```ts
 * import * as ed from '@noble/ed25519';
 * import { sha512 } from '@noble/hashes/sha2.js';
 *
 * ed.hashes.sha512 = sha512;
 * const secretKey = ed.utils.randomSecretKey();
 * const message = new Uint8Array([1, 2, 3]);
 * const publicKey = ed.getPublicKey(secretKey);
 * const signature = ed.sign(message, secretKey);
 * const isValid = ed.verify(signature, message, publicKey);
 * ```
 */
const verify = (signature, message, publicKey, opts = {}) => hashFinishSync(_verify(signature, message, publicKey, opts));
/**
 * Math, hex, byte helpers. Not in `utils` because utils share API with noble-curves.
 * Exposes the same low-level field-default `mod` reducer and non-CT `invert` helper used
 * internally.
 * @example
 * Convert bytes to a hex string with the low-level helper namespace.
 *
 * ```ts
 * const hex = etc.bytesToHex(new Uint8Array([1, 2, 3]));
 * ```
 */
const etc = /* @__PURE__ */ freeze({
    bytesToHex,
    hexToBytes,
    concatBytes,
    mod,
    invert,
    randomBytes,
});
/**
 * Hash implementations used by the synchronous API plus the default async WebCrypto provider.
 * Both slots are configurable API surface; wrapper helpers revalidate that providers still return
 * 64-byte SHA-512 digests.
 * @example
 * Provide a SHA-512 implementation before calling synchronous helpers.
 *
 * ```ts
 * import * as ed from '@noble/ed25519';
 * import { sha512 } from '@noble/hashes/sha2.js';
 *
 * ed.hashes.sha512 = sha512;
 * const { publicKey } = ed.keygen();
 * ```
 */
const hashes = {
    sha512Async: async (message) => {
        const s = globalThis?.crypto?.subtle;
        if (!s)
            throw new Error('crypto.subtle must be defined, consider polyfill');
        return new Uint8Array(await s.digest('SHA-512', concatBytes(message)));
    },
    sha512: undefined,
};
// Returns the final 32-byte Ed25519 secret-key seed verbatim, generating fresh random bytes only
// when omitted.
const randomSecretKey = (seed) => {
    return abytes(seed === undefined ? randomBytes() : seed, LEN, 'seed');
};
/**
 * Generates a secret/public keypair.
 * @param seed - Optional 32-byte Ed25519 secret-key seed, returned verbatim as `secretKey`.
 * @returns Keypair with `secretKey` and `publicKey`.
 * @throws If synchronous SHA-512 has not been configured in `hashes`. {@link Error}
 * @throws On wrong argument types. {@link TypeError}
 * @throws On wrong argument ranges or values. {@link RangeError}
 * @example
 * Generate a new keypair through the synchronous API after wiring SHA-512.
 *
 * ```ts
 * import * as ed from '@noble/ed25519';
 * import { sha512 } from '@noble/hashes/sha2.js';
 *
 * ed.hashes.sha512 = sha512;
 * const { secretKey, publicKey } = ed.keygen();
 * ```
 */
const keygen = (seed) => {
    const secretKey = randomSecretKey(seed);
    const publicKey = getPublicKey(secretKey);
    return { secretKey, publicKey };
};
/**
 * Generates a secret/public keypair asynchronously.
 * @param seed - Optional 32-byte Ed25519 secret-key seed, returned verbatim as `secretKey`.
 * @returns Keypair with `secretKey` and `publicKey`.
 * @throws On wrong argument types. {@link TypeError}
 * @throws On wrong argument ranges or values. {@link RangeError}
 * @example
 * Generate a new keypair through the asynchronous WebCrypto-backed path.
 *
 * ```ts
 * import * as ed from '@noble/ed25519';
 *
 * const { secretKey, publicKey } = await ed.keygenAsync();
 * ```
 */
const keygenAsync = async (seed) => {
    const secretKey = randomSecretKey(seed);
    const publicKey = await getPublicKeyAsync(secretKey);
    return { secretKey, publicKey };
};
/**
 * Ed25519-specific key utilities.
 * `utils.getExtendedPublicKey*` expose secret-derived internals (`head`, `prefix`, `scalar`, and
 * point objects), not just public-key bytes.
 * @example
 * Generate a new Ed25519 secret key and derive the matching public key.
 *
 * ```ts
 * import * as ed from '@noble/ed25519';
 *
 * const secretKey = ed.utils.randomSecretKey();
 * const publicKey = await ed.getPublicKeyAsync(secretKey);
 * ```
 */
const utils = /* @__PURE__ */ freeze({
    getExtendedPublicKeyAsync,
    getExtendedPublicKey,
    randomSecretKey,
});
// ## Precomputes
// --------------
// Fixed W=8 window: 33 windows (ceil(256/8) + 1, NOT 32 - see wNAF loop), 128 points per window.
// Layout is grouped by window: each block stores the positive multiples `1*base .. 128*base` for
// that window, and the extra `+1` window absorbs carries from signed-digit recoding.
const precompute = () => {
    const points = [];
    let p = G;
    let b;
    for (let w = 0; w < 33; w++) {
        b = p;
        points.push(b);
        for (let i = 1; i < 128; i++) {
            b = b.add(p);
            points.push(b);
        } // i=1, bc we skip 0
        p = b.double();
    }
    return points;
};
let Gpows; // One complete base-point table per module instance.
// Branch-based negate helper used for JS/JIT mitigation symmetry, not a strict constant-time claim.
const ctneg = (cnd, p) => {
    const n = p.negate();
    return cnd ? n : p;
};
/**
 * Precomputes give 12x faster getPublicKey(), 10x sign(), 2x verify() by
 * caching multiples of G (base point). Cache is stored in 32MB of RAM.
 * Any time `G.multiply` is done, precomputes are used.
 * Not used for getSharedSecret, which instead multiplies random pubkey `P.multiply`.
 *
 * w-ary non-adjacent form (wNAF) precomputation method is 10% slower than windowed method,
 * but takes 2x less RAM. RAM reduction is possible by utilizing `.subtract`.
 * Returns the real accumulator `p` plus a fake accumulator `f`; callers only care about `p`, while
 * `f` exists to keep similar work in zero-digit branches as a JS/JIT side-channel mitigation.
 *
 * !! Precomputes can be disabled by commenting-out call of the wNAF() inside Point#multiply().
 */
const wNAF = (n) => {
    const comp = (Gpows ??= precompute());
    let p = I;
    let f = G; // f must be G, or could become I in the end
    for (let w = 0; w < 33; w++) {
        let wbits = Number(n & 255n); // extract W=8 bits.
        n >>= 8n; // shift number by W=8 bits.
        // We use negative indexes to reduce size of precomputed table by 2x.
        // Instead of needing precomputes 0..256, we only calculate them for 0..128.
        // If an index > 128 is found, we do (256-index) - where 256 is next window.
        // Naive: index +127 => 127, +224 => 224
        // Optimized: index +127 => 127, +224 => 256-32
        if (wbits > 128) {
            wbits -= 256;
            n += 1n;
        }
        const off = w * 128; // offset of this window's block; also the fake-add index
        const offP = off + Math.abs(wbits) - 1; // real-add index; both offsets always evaluated
        const isOddW = w % 2 !== 0; // conditions, evaluate both; alternates fake-add sign per window
        const isNeg = wbits < 0;
        if (wbits === 0) {
            // wbits == 0 means the real index would be I: can't add it. Add window offset `off` instead.
            f = f.add(ctneg(isOddW, comp[off])); // bits are 0: add garbage to fake point
        }
        else {
            p = p.add(ctneg(isNeg, comp[offP])); // bits are 1: add to result point
        }
    }
    if (n !== 0n)
        throw new Error('invalid wnaf');
    return { p, f }; // return both real and fake points for JIT/leakage-shape symmetry
};
// !! Remove the export to easily use in REPL / browser console


return { getPublicKeyAsync, signAsync, verifyAsync };
})();
const argon2idAsync = hashesModule.argon2idAsync;
const getPublicKeyAsync = ed25519Module.getPublicKeyAsync;
const signAsync = ed25519Module.signAsync;
const verifyAsync = ed25519Module.verifyAsync;
// EFF Large Wordlist modified v1, one word per line (see header attribution).
const WORDLIST_TEXT = "abacus\nabdomen\nabdominal\nabide\nabiding\nability\nablaze\nable\nabnormal\nabrasion\nabrasive\nabreast\nabridge\nabroad\nabruptly\nabsence\nabsentee\nabsently\nabsinthe\nabsolute\nabsolve\nabstain\nabstract\nabsurd\naccent\nacclaim\nacclimate\naccompany\naccount\naccuracy\naccurate\naccustom\nacetone\nachiness\naching\nacid\nacorn\nacquaint\nacquire\nacre\nacrobat\nacronym\nacting\naction\nactivate\nactivator\nactive\nactivism\nactivist\nactivity\nactress\nacts\nacutely\nacuteness\naeration\naerobics\naerosol\naerospace\nafar\naffair\naffected\naffecting\naffection\naffidavit\naffiliate\naffirm\naffix\nafflicted\naffluent\nafford\naffront\naflame\nafloat\naflutter\nafoot\nafraid\nafterglow\nafterlife\naftermath\naftermost\nafternoon\naged\nageless\nagency\nagenda\nagent\naggregate\naghast\nagile\nagility\naging\nagnostic\nagonize\nagonizing\nagony\nagreeable\nagreeably\nagreed\nagreeing\nagreement\naground\nahead\nahoy\naide\naids\naim\najar\nalabaster\nalarm\nalbatross\nalbum\nalfalfa\nalgebra\nalgorithm\nalias\nalibi\nalienable\nalienate\naliens\nalike\nalive\nalkaline\nalkalize\nalmanac\nalmighty\nalmost\naloe\naloft\naloha\nalone\nalongside\naloof\nalphabet\nalright\nalthough\naltitude\nalto\naluminum\nalumni\nalways\namaretto\namaze\namazingly\namber\nambiance\nambiguity\nambiguous\nambition\nambitious\nambulance\nambush\namendable\namendment\namends\namenity\namiable\namicably\namid\namigo\namino\namiss\nammonia\nammonium\namnesty\namniotic\namong\namount\namperage\nample\namplifier\namplify\namply\namuck\namulet\namusable\namused\namusement\namuser\namusing\nanaconda\nanaerobic\nanagram\nanatomist\nanatomy\nanchor\nanchovy\nancient\nandroid\nanemia\nanemic\naneurism\nanew\nangelfish\nangelic\nanger\nangled\nangler\nangles\nangling\nangrily\nangriness\nanguished\nangular\nanimal\nanimate\nanimating\nanimation\nanimator\nanime\nanimosity\nankle\nannex\nannotate\nannouncer\nannoying\nannually\nannuity\nanointer\nanother\nanswering\nantacid\nantarctic\nanteater\nantelope\nantennae\nanthem\nanthill\nanthology\nantibody\nantics\nantidote\nantihero\nantiquely\nantiques\nantiquity\nantirust\nantitoxic\nantitrust\nantiviral\nantivirus\nantler\nantonym\nantsy\nanvil\nanybody\nanyhow\nanymore\nanyone\nanyplace\nanything\nanytime\nanyway\nanywhere\naorta\napache\napostle\nappealing\nappear\nappease\nappeasing\nappendage\nappendix\nappetite\nappetizer\napplaud\napplause\napple\nappliance\napplicant\napplied\napply\nappointee\nappraisal\nappraiser\napprehend\napproach\napproval\napprove\napricot\napril\napron\naptitude\naptly\naqua\naqueduct\narbitrary\narbitrate\nardently\narea\narena\narguable\narguably\nargue\narise\narmadillo\narmband\narmchair\narmed\narmful\narmhole\narming\narmless\narmoire\narmored\narmory\narmrest\narmy\naroma\narose\naround\narousal\narrange\narray\narrest\narrival\narrive\narrogance\narrogant\narson\nart\nascend\nascension\nascent\nascertain\nashamed\nashen\nashes\nashy\naside\naskew\nasleep\nasparagus\naspect\naspirate\naspire\naspirin\nastonish\nastound\nastride\nastrology\nastronaut\nastronomy\nastute\natlantic\natlas\natom\natonable\natop\natrium\natrocious\natrophy\nattach\nattain\nattempt\nattendant\nattendee\nattention\nattentive\nattest\nattic\nattire\nattitude\nattractor\nattribute\natypical\nauction\naudacious\naudacity\naudible\naudibly\naudience\naudio\naudition\naugmented\naugust\nauthentic\nauthor\nautism\nautistic\nautograph\nautomaker\nautomated\nautomatic\nautopilot\navailable\navalanche\navatar\navenge\navenging\navenue\naverage\naversion\navert\naviation\naviator\navid\navoid\nawait\nawaken\naward\naware\nawhile\nawkward\nawning\nawoke\nawry\naxis\nbabble\nbabbling\nbabied\nbaboon\nbackache\nbackboard\nbackboned\nbackdrop\nbacked\nbacker\nbackfield\nbackfire\nbackhand\nbacking\nbacklands\nbacklash\nbackless\nbacklight\nbacklit\nbacklog\nbackpack\nbackpedal\nbackrest\nbackroom\nbackshift\nbackside\nbackslid\nbackspace\nbackspin\nbackstab\nbackstage\nbacktalk\nbacktrack\nbackup\nbackward\nbackwash\nbackwater\nbackyard\nbacon\nbacteria\nbacterium\nbadass\nbadge\nbadland\nbadly\nbadness\nbaffle\nbaffling\nbagel\nbagful\nbaggage\nbagged\nbaggie\nbagginess\nbagging\nbaggy\nbagpipe\nbaguette\nbaked\nbakery\nbakeshop\nbaking\nbalance\nbalancing\nbalcony\nbalmy\nbalsamic\nbamboo\nbanana\nbanish\nbanister\nbanjo\nbankable\nbankbook\nbanked\nbanker\nbanking\nbanknote\nbankroll\nbanner\nbannister\nbanshee\nbanter\nbarbecue\nbarbed\nbarbell\nbarber\nbarcode\nbarge\nbargraph\nbarista\nbaritone\nbarley\nbarmaid\nbarman\nbarn\nbarometer\nbarrack\nbarracuda\nbarrel\nbarrette\nbarricade\nbarrier\nbarstool\nbartender\nbarterer\nbash\nbasically\nbasics\nbasil\nbasin\nbasis\nbasket\nbatboy\nbatch\nbath\nbaton\nbats\nbattalion\nbattered\nbattering\nbattery\nbatting\nbattle\nbauble\nbazooka\nblabber\nbladder\nblade\nblah\nblame\nblaming\nblanching\nblandness\nblank\nblaspheme\nblasphemy\nblast\nblatancy\nblatantly\nblazer\nblazing\nbleach\nbleak\nbleep\nblemish\nblend\nbless\nblighted\nblimp\nbling\nblinked\nblinker\nblinking\nblinks\nblip\nblissful\nblitz\nblizzard\nbloated\nbloating\nblob\nblog\nbloomers\nblooming\nblooper\nblot\nblouse\nblubber\nbluff\nbluish\nblunderer\nblunt\nblurb\nblurred\nblurry\nblurt\nblush\nblustery\nboaster\nboastful\nboasting\nboat\nbobbed\nbobbing\nbobble\nbobcat\nbobsled\nbobtail\nbodacious\nbody\nbogged\nboggle\nbogus\nboil\nbok\nbolster\nbolt\nbonanza\nbonded\nbonding\nbondless\nboned\nbonehead\nboneless\nbonelike\nboney\nbonfire\nbonnet\nbonsai\nbonus\nbony\nboogeyman\nboogieman\nbook\nboondocks\nbooted\nbooth\nbootie\nbooting\nbootlace\nbootleg\nboots\nboozy\nborax\nboring\nborough\nborrower\nborrowing\nboss\nbotanical\nbotanist\nbotany\nbotch\nboth\nbottle\nbottling\nbottom\nbounce\nbouncing\nbouncy\nbounding\nboundless\nbountiful\nbovine\nboxcar\nboxer\nboxing\nboxlike\nboxy\nbreach\nbreath\nbreeches\nbreeching\nbreeder\nbreeding\nbreeze\nbreezy\nbrethren\nbrewery\nbrewing\nbriar\nbribe\nbrick\nbride\nbridged\nbrigade\nbright\nbrilliant\nbrim\nbring\nbrink\nbrisket\nbriskly\nbriskness\nbristle\nbrittle\nbroadband\nbroadcast\nbroaden\nbroadly\nbroadness\nbroadside\nbroadways\nbroiler\nbroiling\nbroken\nbroker\nbronchial\nbronco\nbronze\nbronzing\nbrook\nbroom\nbrought\nbrowbeat\nbrownnose\nbrowse\nbrowsing\nbruising\nbrunch\nbrunette\nbrunt\nbrush\nbrussels\nbrute\nbrutishly\nbubble\nbubbling\nbubbly\nbuccaneer\nbucked\nbucket\nbuckle\nbuckshot\nbuckskin\nbucktooth\nbuckwheat\nbuddhism\nbuddhist\nbudding\nbuddy\nbudget\nbuffalo\nbuffed\nbuffer\nbuffing\nbuffoon\nbuggy\nbulb\nbulge\nbulginess\nbulgur\nbulk\nbulldog\nbulldozer\nbullfight\nbullfrog\nbullhorn\nbullion\nbullish\nbullpen\nbullring\nbullseye\nbullwhip\nbully\nbunch\nbundle\nbungee\nbunion\nbunkbed\nbunkhouse\nbunkmate\nbunny\nbunt\nbusboy\nbush\nbusily\nbusload\nbust\nbusybody\nbuzz\ncabana\ncabbage\ncabbie\ncabdriver\ncable\ncaboose\ncache\ncackle\ncacti\ncactus\ncaddie\ncaddy\ncadet\ncadillac\ncadmium\ncage\ncahoots\ncake\ncalamari\ncalamity\ncalcium\ncalculate\ncalculus\ncaliber\ncalibrate\ncalm\ncaloric\ncalorie\ncalzone\ncamcorder\ncameo\ncamera\ncamisole\ncamper\ncampfire\ncamping\ncampsite\ncampus\ncanal\ncanary\ncancel\ncandied\ncandle\ncandy\ncane\ncanine\ncanister\ncannabis\ncanned\ncanning\ncannon\ncannot\ncanola\ncanon\ncanopener\ncanopy\ncanteen\ncanyon\ncapable\ncapably\ncapacity\ncape\ncapillary\ncapital\ncapitol\ncapped\ncapricorn\ncapsize\ncapsule\ncaption\ncaptivate\ncaptive\ncaptivity\ncapture\ncaramel\ncarat\ncaravan\ncarbon\ncardboard\ncarded\ncardiac\ncardigan\ncardinal\ncardstock\ncarefully\ncaregiver\ncareless\ncaress\ncaretaker\ncargo\ncaring\ncarless\ncarload\ncarmaker\ncarnage\ncarnation\ncarnival\ncarnivore\ncarol\ncarpenter\ncarpentry\ncarpool\ncarport\ncarried\ncarrot\ncarrousel\ncarry\ncartel\ncartload\ncarton\ncartoon\ncartridge\ncartwheel\ncarve\ncarving\ncarwash\ncascade\ncase\ncash\ncasing\ncasino\ncasket\ncassette\ncasually\ncasualty\ncatacomb\ncatalog\ncatalyst\ncatalyze\ncatapult\ncataract\ncatatonic\ncatcall\ncatchable\ncatcher\ncatching\ncatchy\ncaterer\ncatering\ncatfight\ncatfish\ncathedral\ncathouse\ncatlike\ncatnap\ncatnip\ncatsup\ncattail\ncattishly\ncattle\ncatty\ncatwalk\ncaucasian\ncaucus\ncausal\ncausation\ncause\ncausing\ncauterize\ncaution\ncautious\ncavalier\ncavalry\ncaviar\ncavity\ncedar\ncelery\ncelestial\ncelibacy\ncelibate\nceltic\ncement\ncensus\nceramics\nceremony\ncertainly\ncertainty\ncertified\ncertify\ncesarean\ncesspool\nchafe\nchaffing\nchain\nchair\nchalice\nchallenge\nchamber\nchamomile\nchampion\nchance\nchange\nchannel\nchant\nchaos\nchaperone\nchaplain\nchapped\nchaps\nchapter\ncharacter\ncharbroil\ncharcoal\ncharger\ncharging\nchariot\ncharity\ncharm\ncharred\ncharter\ncharting\nchase\nchasing\nchaste\nchastise\nchastity\nchatroom\nchatter\nchatting\nchatty\ncheating\ncheddar\ncheek\ncheer\ncheese\ncheesy\nchef\nchemicals\nchemist\nchemo\ncherisher\ncherub\nchess\nchest\nchevron\nchevy\nchewable\nchewer\nchewing\nchewy\nchief\nchihuahua\nchildcare\nchildhood\nchildish\nchildless\nchildlike\nchili\nchill\nchimp\nchip\nchirping\nchirpy\nchitchat\nchivalry\nchive\nchloride\nchlorine\nchoice\nchokehold\nchoking\nchomp\nchooser\nchoosing\nchoosy\nchop\nchosen\nchowder\nchowtime\nchrome\nchubby\nchuck\nchug\nchummy\nchump\nchunk\nchurn\nchute\ncider\ncilantro\ncinch\ncinema\ncinnamon\ncircle\ncircling\ncircular\ncirculate\ncircus\ncitable\ncitadel\ncitation\ncitizen\ncitric\ncitrus\ncity\ncivic\ncivil\nclad\nclaim\nclambake\nclammy\nclamor\nclamp\nclamshell\nclang\nclanking\nclapped\nclapper\nclapping\nclarify\nclarinet\nclarity\nclash\nclasp\nclass\nclatter\nclause\nclavicle\nclaw\nclay\nclean\nclear\ncleat\ncleaver\ncleft\nclench\nclergyman\nclerical\nclerk\nclever\nclicker\nclient\nclimate\nclimatic\ncling\nclinic\nclinking\nclip\nclique\ncloak\nclobber\nclock\nclone\ncloning\nclosable\nclosure\nclothes\nclothing\ncloud\nclover\nclubbed\nclubbing\nclubhouse\nclump\nclumsily\nclumsy\nclunky\nclustered\nclutch\nclutter\ncoach\ncoagulant\ncoastal\ncoaster\ncoasting\ncoastland\ncoastline\ncoat\ncoauthor\ncobalt\ncobbler\ncobweb\ncocoa\ncoconut\ncod\ncoeditor\ncoerce\ncoexist\ncoffee\ncofounder\ncognition\ncognitive\ncogwheel\ncoherence\ncoherent\ncohesive\ncoil\ncoke\ncola\ncold\ncoleslaw\ncoliseum\ncollage\ncollapse\ncollar\ncollected\ncollector\ncollide\ncollie\ncollision\ncolonial\ncolonist\ncolonize\ncolony\ncolossal\ncolt\ncoma\ncome\ncomfort\ncomfy\ncomic\ncoming\ncomma\ncommence\ncommend\ncomment\ncommerce\ncommode\ncommodity\ncommodore\ncommon\ncommotion\ncommute\ncommuting\ncompacted\ncompacter\ncompactly\ncompactor\ncompanion\ncompany\ncompare\ncompel\ncompile\ncomply\ncomponent\ncomposed\ncomposer\ncomposite\ncompost\ncomposure\ncompound\ncompress\ncomprised\ncomputer\ncomputing\ncomrade\nconcave\nconceal\nconceded\nconcept\nconcerned\nconcert\nconch\nconcierge\nconcise\nconclude\nconcrete\nconcur\ncondense\ncondiment\ncondition\ncondone\nconducive\nconductor\nconduit\ncone\nconfess\nconfetti\nconfidant\nconfident\nconfider\nconfiding\nconfigure\nconfined\nconfining\nconfirm\nconflict\nconform\nconfound\nconfront\nconfused\nconfusing\nconfusion\ncongenial\ncongested\ncongrats\ncongress\nconical\nconjoined\nconjure\nconjuror\nconnected\nconnector\nconsensus\nconsent\nconsole\nconsoling\nconsonant\nconstable\nconstant\nconstrain\nconstrict\nconstruct\nconsult\nconsumer\nconsuming\ncontact\ncontainer\ncontempt\ncontend\ncontented\ncontently\ncontents\ncontest\ncontext\ncontort\ncontour\ncontrite\ncontrol\ncontusion\nconvene\nconvent\ncopartner\ncope\ncopied\ncopier\ncopilot\ncoping\ncopious\ncopper\ncopy\ncoral\ncork\ncornball\ncornbread\ncorncob\ncornea\ncorned\ncorner\ncornfield\ncornflake\ncornhusk\ncornmeal\ncornstalk\ncorny\ncoronary\ncoroner\ncorporal\ncorporate\ncorral\ncorrect\ncorridor\ncorrode\ncorroding\ncorrosive\ncorsage\ncorset\ncortex\ncosigner\ncosmetics\ncosmic\ncosmos\ncosponsor\ncost\ncottage\ncotton\ncouch\ncough\ncould\ncountable\ncountdown\ncounting\ncountless\ncountry\ncounty\ncourier\ncovenant\ncover\ncoveted\ncoveting\ncoyness\ncozily\ncoziness\ncozy\ncrabbing\ncrabgrass\ncrablike\ncrabmeat\ncradle\ncradling\ncrafter\ncraftily\ncraftsman\ncraftwork\ncrafty\ncramp\ncranberry\ncrane\ncranial\ncranium\ncrank\ncrate\ncrave\ncraving\ncrawfish\ncrawlers\ncrawling\ncrayfish\ncrayon\ncrazed\ncrazily\ncraziness\ncrazy\ncreamed\ncreamer\ncreamlike\ncrease\ncreasing\ncreatable\ncreate\ncreation\ncreative\ncreature\ncredible\ncredibly\ncredit\ncreed\ncreme\ncreole\ncrepe\ncrept\ncrescent\ncrested\ncresting\ncrestless\ncrevice\ncrewless\ncrewman\ncrewmate\ncrib\ncricket\ncried\ncrier\ncrimp\ncrimson\ncringe\ncringing\ncrinkle\ncrinkly\ncrisped\ncrisping\ncrisply\ncrispness\ncrispy\ncriteria\ncritter\ncroak\ncrock\ncrook\ncroon\ncrop\ncross\ncrouch\ncrouton\ncrowbar\ncrowd\ncrown\ncrucial\ncrudely\ncrudeness\ncruelly\ncruelness\ncruelty\ncrumb\ncrummiest\ncrummy\ncrumpet\ncrumpled\ncruncher\ncrunching\ncrunchy\ncrusader\ncrushable\ncrushed\ncrusher\ncrushing\ncrust\ncrux\ncrying\ncryptic\ncrystal\ncubbyhole\ncube\ncubical\ncubicle\ncucumber\ncuddle\ncuddly\ncufflink\nculinary\nculminate\nculpable\nculprit\ncultivate\ncultural\nculture\ncupbearer\ncupcake\ncupid\ncupped\ncupping\ncurable\ncurator\ncurdle\ncure\ncurfew\ncuring\ncurled\ncurler\ncurliness\ncurling\ncurly\ncurry\ncurse\ncursive\ncursor\ncurtain\ncurtly\ncurtsy\ncurvature\ncurve\ncurvy\ncushy\ncusp\ncussed\ncustard\ncustodian\ncustody\ncustomary\ncustomer\ncustomize\ncustoms\ncut\ncycle\ncyclic\ncycling\ncyclist\ncylinder\ncymbal\ncytoplasm\ncytoplast\ndab\ndad\ndaffodil\ndagger\ndaily\ndaintily\ndainty\ndairy\ndaisy\ndallying\ndance\ndancing\ndandelion\ndander\ndandruff\ndandy\ndanger\ndangle\ndangling\ndaredevil\ndares\ndaringly\ndarkened\ndarkening\ndarkish\ndarkness\ndarkroom\ndarling\ndarn\ndart\ndarwinism\ndash\ndastardly\ndata\ndatebook\ndating\ndaughter\ndaunting\ndawdler\ndawn\ndaybed\ndaybreak\ndaycare\ndaydream\ndaylight\ndaylong\ndayroom\ndaytime\ndazzler\ndazzling\ndeacon\ndeafening\ndeafness\ndealer\ndealing\ndealmaker\ndealt\ndean\ndebatable\ndebate\ndebating\ndebit\ndebrief\ndebtless\ndebtor\ndebug\ndebunk\ndecade\ndecaf\ndecal\ndecathlon\ndecay\ndeceased\ndeceit\ndeceiver\ndeceiving\ndecember\ndecency\ndecent\ndeception\ndeceptive\ndecibel\ndecidable\ndecimal\ndecimeter\ndecipher\ndeck\ndeclared\ndecline\ndecode\ndecompose\ndecorated\ndecorator\ndecoy\ndecrease\ndecree\ndedicate\ndedicator\ndeduce\ndeduct\ndeed\ndeem\ndeepen\ndeeply\ndeepness\ndeface\ndefacing\ndefame\ndefault\ndefeat\ndefection\ndefective\ndefendant\ndefender\ndefense\ndefensive\ndeferral\ndeferred\ndefiance\ndefiant\ndefile\ndefiling\ndefine\ndefinite\ndeflate\ndeflation\ndeflator\ndeflected\ndeflector\ndefog\ndeforest\ndefraud\ndefrost\ndeftly\ndefuse\ndefy\ndegraded\ndegrading\ndegrease\ndegree\ndehydrate\ndeity\ndejected\ndelay\ndelegate\ndelegator\ndelete\ndeletion\ndelicacy\ndelicate\ndelicious\ndelighted\ndelirious\ndelirium\ndeliverer\ndelivery\ndelouse\ndelta\ndeluge\ndelusion\ndeluxe\ndemanding\ndemeaning\ndemeanor\ndemise\ndemocracy\ndemocrat\ndemote\ndemotion\ndemystify\ndenatured\ndeniable\ndenial\ndenim\ndenote\ndense\ndensity\ndental\ndentist\ndenture\ndeny\ndeodorant\ndeodorize\ndeparted\ndeparture\ndepict\ndeplete\ndepletion\ndeplored\ndeploy\ndeport\ndepose\ndepraved\ndepravity\ndeprecate\ndepress\ndeprive\ndepth\ndeputize\ndeputy\nderail\nderanged\nderby\nderived\ndesecrate\ndeserve\ndeserving\ndesignate\ndesigned\ndesigner\ndesigning\ndeskbound\ndesktop\ndeskwork\ndesolate\ndespair\ndespise\ndespite\ndestiny\ndestitute\ndestruct\ndetached\ndetail\ndetection\ndetective\ndetector\ndetention\ndetergent\ndetest\ndetonate\ndetonator\ndetoxify\ndetract\ndeuce\ndevalue\ndeviancy\ndeviant\ndeviate\ndeviation\ndeviator\ndevice\ndevious\ndevotedly\ndevotee\ndevotion\ndevourer\ndevouring\ndevoutly\ndexterity\ndexterous\ndiabetes\ndiabetic\ndiabolic\ndiagnoses\ndiagnosis\ndiagram\ndial\ndiameter\ndiaper\ndiaphragm\ndiary\ndice\ndicing\ndictate\ndictation\ndictator\ndifficult\ndiffused\ndiffuser\ndiffusion\ndiffusive\ndig\ndilation\ndiligence\ndiligent\ndill\ndilute\ndime\ndiminish\ndimly\ndimmed\ndimmer\ndimness\ndimple\ndiner\ndingbat\ndinghy\ndinginess\ndingo\ndingy\ndining\ndinner\ndiocese\ndioxide\ndiploma\ndipped\ndipper\ndipping\ndirected\ndirection\ndirective\ndirectly\ndirectory\ndireness\ndirtiness\ndisabled\ndisagree\ndisallow\ndisarm\ndisarray\ndisaster\ndisband\ndisbelief\ndisburse\ndiscard\ndiscern\ndischarge\ndisclose\ndiscolor\ndiscount\ndiscourse\ndiscover\ndiscuss\ndisdain\ndisengage\ndisfigure\ndisgrace\ndish\ndisinfect\ndisjoin\ndisk\ndislike\ndisliking\ndislocate\ndislodge\ndisloyal\ndismantle\ndismay\ndismiss\ndismount\ndisobey\ndisorder\ndisown\ndisparate\ndisparity\ndispatch\ndispense\ndispersal\ndispersed\ndisperser\ndisplace\ndisplay\ndisplease\ndisposal\ndispose\ndisprove\ndispute\ndisregard\ndisrupt\ndissuade\ndistance\ndistant\ndistaste\ndistill\ndistinct\ndistort\ndistract\ndistress\ndistrict\ndistrust\nditch\nditto\nditzy\ndividable\ndivided\ndividend\ndividers\ndividing\ndivinely\ndiving\ndivinity\ndivisible\ndivisibly\ndivision\ndivisive\ndivorcee\ndizziness\ndizzy\ndoable\ndocile\ndock\ndoctrine\ndocument\ndodge\ndodgy\ndoily\ndoing\ndole\ndollar\ndollhouse\ndollop\ndolly\ndolphin\ndomain\ndomelike\ndomestic\ndominion\ndominoes\ndonated\ndonation\ndonator\ndonor\ndonut\ndoodle\ndoorbell\ndoorframe\ndoorknob\ndoorman\ndoormat\ndoornail\ndoorpost\ndoorstep\ndoorstop\ndoorway\ndoozy\ndork\ndormitory\ndorsal\ndosage\ndose\ndotted\ndoubling\ndouche\ndove\ndown\ndowry\ndoze\ndrab\ndragging\ndragonfly\ndragonish\ndragster\ndrainable\ndrainage\ndrained\ndrainer\ndrainpipe\ndramatic\ndramatize\ndrank\ndrapery\ndrastic\ndraw\ndreaded\ndreadful\ndreadlock\ndreamboat\ndreamily\ndreamland\ndreamless\ndreamlike\ndreamt\ndreamy\ndrearily\ndreary\ndrench\ndress\ndrew\ndribble\ndried\ndrier\ndrift\ndriller\ndrilling\ndrinkable\ndrinking\ndripping\ndrippy\ndrivable\ndriven\ndriver\ndriveway\ndriving\ndrizzle\ndrizzly\ndrone\ndrool\ndroop\ndropdown\ndropbox\ndropkick\ndroplet\ndropout\ndropper\ndrove\ndrown\ndrowsily\ndrudge\ndrum\ndry\ndubbed\ndubiously\nduchess\nduckbill\nducking\nduckling\nducktail\nducky\nduct\ndude\nduffel\ndugout\nduh\nduke\nduller\ndullness\nduly\ndumping\ndumpling\ndumpster\nduo\ndupe\nduplex\nduplicate\nduplicity\ndurable\ndurably\nduration\nduress\nduring\ndusk\ndust\ndutiful\nduty\nduvet\ndwarf\ndweeb\ndwelled\ndweller\ndwelling\ndwindle\ndwindling\ndynamic\ndynamite\ndynasty\ndyslexia\ndyslexic\neach\neagle\nearache\neardrum\nearflap\nearful\nearlobe\nearly\nearmark\nearmuff\nearphone\nearpiece\nearplugs\nearring\nearshot\nearthen\nearthlike\nearthling\nearthly\nearthworm\nearthy\nearwig\neaseful\neasel\neasiest\neasily\neasiness\neasing\neastbound\neastcoast\neaster\neastward\neatable\neaten\neatery\neating\neats\nebay\nebony\nebook\necard\neccentric\necho\neclair\neclipse\necologist\necology\neconomic\neconomist\neconomy\necosphere\necosystem\nedge\nedginess\nedging\nedgy\nedition\neditor\neducated\neducation\neducator\neel\neffective\neffects\nefficient\neffort\neggbeater\negging\neggnog\neggplant\neggshell\negomaniac\negotism\negotistic\neither\neject\nelaborate\nelastic\nelated\nelbow\neldercare\nelderly\neldest\nelectable\nelection\nelective\nelephant\nelevate\nelevating\nelevation\nelevator\neleven\nelf\neligible\neligibly\neliminate\nelite\nelitism\nelixir\nelk\nellipse\nelliptic\nelm\nelongated\nelope\neloquence\neloquent\nelsewhere\nelude\nelusive\nelves\nemail\nembargo\nembark\nembassy\nembattled\nembellish\nember\nembezzle\nemblaze\nemblem\nembody\nembolism\nemboss\nembroider\nemcee\nemerald\nemergency\nemission\nemit\nemote\nemoticon\nemotion\nempathic\nempathy\nemperor\nemphases\nemphasis\nemphasize\nemphatic\nempirical\nemployed\nemployee\nemployer\nemporium\nempower\nemptier\nemptiness\nempty\nemu\nenable\nenactment\nenamel\nenchanted\nenchilada\nencircle\nenclose\nenclosure\nencode\nencore\nencounter\nencourage\nencroach\nencrust\nencrypt\nendanger\nendeared\nendearing\nended\nending\nendless\nendnote\nendocrine\nendorphin\nendorse\nendowment\nendpoint\nendurable\nendurance\nenduring\nenergetic\nenergize\nenergy\nenforced\nenforcer\nengaged\nengaging\nengine\nengorge\nengraved\nengraver\nengraving\nengross\nengulf\nenhance\nenigmatic\nenjoyable\nenjoyably\nenjoyer\nenjoying\nenjoyment\nenlarged\nenlarging\nenlighten\nenlisted\nenquirer\nenrage\nenrich\nenroll\nenslave\nensnare\nensure\nentail\nentangled\nentering\nentertain\nenticing\nentire\nentitle\nentity\nentomb\nentourage\nentrap\nentree\nentrench\nentrust\nentryway\nentwine\nenunciate\nenvelope\nenviable\nenviably\nenvious\nenvision\nenvoy\nenvy\nenzyme\nepic\nepidemic\nepidermal\nepidermis\nepidural\nepilepsy\nepileptic\nepilogue\nepiphany\nepisode\nequal\nequate\nequation\nequator\nequinox\nequipment\nequity\nequivocal\neradicate\nerasable\nerased\neraser\nerasure\nergonomic\nerrand\nerrant\nerratic\nerror\nerupt\nescalate\nescalator\nescapable\nescapade\nescapist\nescargot\neskimo\nesophagus\nespionage\nespresso\nesquire\nessay\nessence\nessential\nestablish\nestate\nesteemed\nestimate\nestimator\nestranged\nestrogen\netching\neternal\neternity\nethanol\nether\nethically\nethics\neuphemism\nevacuate\nevacuee\nevade\nevaluate\nevaluator\nevaporate\nevasion\nevasive\neven\neverglade\nevergreen\neverybody\neveryday\neveryone\nevict\nevidence\nevident\nevil\nevoke\nevolution\nevolve\nexact\nexalted\nexample\nexcavate\nexcavator\nexceeding\nexception\nexcess\nexchange\nexcitable\nexciting\nexclaim\nexclude\nexcluding\nexclusion\nexclusive\nexcretion\nexcretory\nexcursion\nexcusable\nexcusably\nexcuse\nexemplary\nexemplify\nexemption\nexerciser\nexert\nexes\nexfoliate\nexhale\nexhaust\nexhume\nexile\nexisting\nexit\nexodus\nexonerate\nexorcism\nexorcist\nexpand\nexpanse\nexpansion\nexpansive\nexpectant\nexpedited\nexpediter\nexpel\nexpend\nexpenses\nexpensive\nexpert\nexpire\nexpiring\nexplain\nexpletive\nexplicit\nexplode\nexploit\nexplore\nexploring\nexponent\nexporter\nexposable\nexpose\nexposure\nexpress\nexpulsion\nexquisite\nextended\nextending\nextent\nextenuate\nexterior\nexternal\nextinct\nextortion\nextradite\nextras\nextrovert\nextrude\nextruding\nexuberant\nfable\nfabric\nfabulous\nfacebook\nfacecloth\nfacedown\nfaceless\nfacelift\nfaceplate\nfaceted\nfacial\nfacility\nfacing\nfacsimile\nfaction\nfactoid\nfactor\nfactsheet\nfactual\nfaculty\nfade\nfading\nfailing\nfalcon\nfall\nfalse\nfalsify\nfame\nfamiliar\nfamily\nfamine\nfamished\nfanatic\nfancied\nfanciness\nfancy\nfanfare\nfang\nfanning\nfantasize\nfantastic\nfantasy\nfascism\nfastball\nfaster\nfasting\nfastness\nfaucet\nfavorable\nfavorably\nfavored\nfavoring\nfavorite\nfax\nfeast\nfederal\nfedora\nfeeble\nfeed\nfeel\nfeisty\nfeline\nfelttip\nfeminine\nfeminism\nfeminist\nfeminize\nfemur\nfence\nfencing\nfender\nferment\nfernlike\nferocious\nferocity\nferret\nferris\nferry\nfervor\nfester\nfestival\nfestive\nfestivity\nfetal\nfetch\nfever\nfiber\nfiction\nfiddle\nfiddling\nfidelity\nfidgeting\nfidgety\nfifteen\nfifth\nfiftieth\nfifty\nfigment\nfigure\nfigurine\nfiling\nfilled\nfiller\nfilling\nfilm\nfilter\nfilth\nfiltrate\nfinale\nfinalist\nfinalize\nfinally\nfinance\nfinancial\nfinch\nfineness\nfiner\nfinicky\nfinished\nfinisher\nfinishing\nfinite\nfinless\nfinlike\nfiscally\nfit\nfive\nflaccid\nflagman\nflagpole\nflagship\nflagstick\nflagstone\nflail\nflakily\nflaky\nflame\nflammable\nflanked\nflanking\nflannels\nflap\nflaring\nflashback\nflashbulb\nflashcard\nflashily\nflashing\nflashy\nflask\nflatbed\nflatfoot\nflatly\nflatness\nflatten\nflattered\nflatterer\nflattery\nflattop\nflatware\nflatworm\nflavored\nflavorful\nflavoring\nflaxseed\nfled\nfleshed\nfleshy\nflick\nflier\nflight\nflinch\nfling\nflint\nflip\nflirt\nfloat\nflock\nflogging\nflop\nfloral\nflorist\nfloss\nflounder\nflyable\nflyaway\nflyer\nflying\nflyover\nflypaper\nfoam\nfoe\nfog\nfoil\nfolic\nfolk\nfollicle\nfollow\nfondling\nfondly\nfondness\nfondue\nfont\nfood\nfool\nfootage\nfootball\nfootbath\nfootboard\nfooter\nfootgear\nfoothill\nfoothold\nfooting\nfootless\nfootman\nfootnote\nfootpad\nfootpath\nfootprint\nfootrest\nfootsie\nfootsore\nfootwear\nfootwork\nfossil\nfoster\nfounder\nfounding\nfountain\nfox\nfoyer\nfraction\nfracture\nfragile\nfragility\nfragment\nfragrance\nfragrant\nfrail\nframe\nframing\nfrantic\nfraternal\nfrayed\nfraying\nfrays\nfreckled\nfreckles\nfreebase\nfreebee\nfreebie\nfreedom\nfreefall\nfreehand\nfreeing\nfreeload\nfreely\nfreemason\nfreeness\nfreestyle\nfreeware\nfreeway\nfreewill\nfreezable\nfreezing\nfreight\nfrench\nfrenzied\nfrenzy\nfrequency\nfrequent\nfresh\nfretful\nfretted\nfriction\nfriday\nfridge\nfried\nfriend\nfrighten\nfrightful\nfrigidity\nfrigidly\nfrill\nfringe\nfrisbee\nfrisk\nfritter\nfrivolous\nfrolic\nfrom\nfront\nfrostbite\nfrosted\nfrostily\nfrosting\nfrostlike\nfrosty\nfroth\nfrown\nfrozen\nfructose\nfrugality\nfrugally\nfruit\nfrustrate\nfrying\ngab\ngaffe\ngag\ngainfully\ngaining\ngains\ngala\ngallantly\ngalleria\ngallery\ngalley\ngallon\ngallows\ngallstone\ngalore\ngalvanize\ngambling\ngame\ngaming\ngamma\ngander\ngangly\ngangrene\ngangway\ngap\ngarage\ngarbage\ngarden\ngargle\ngarland\ngarlic\ngarment\ngarnet\ngarnish\ngarter\ngas\ngatherer\ngathering\ngating\ngauging\ngauntlet\ngauze\ngave\ngawk\ngazing\ngear\ngecko\ngeek\ngeiger\ngem\ngender\ngeneric\ngenerous\ngenetics\ngenre\ngentile\ngentleman\ngently\ngents\ngeography\ngeologic\ngeologist\ngeology\ngeometric\ngeometry\ngeranium\ngerbil\ngeriatric\ngermicide\ngerminate\ngermless\ngermproof\ngestate\ngestation\ngesture\ngetaway\ngetting\ngetup\ngiant\ngibberish\ngiblet\ngiddily\ngiddiness\ngiddy\ngift\ngigabyte\ngigahertz\ngigantic\ngiggle\ngiggling\ngiggly\ngigolo\ngilled\ngills\ngimmick\ngirdle\ngiveaway\ngiven\ngiver\ngiving\ngizmo\ngizzard\nglacial\nglacier\nglade\ngladiator\ngladly\nglamorous\nglamour\nglance\nglancing\nglandular\nglare\nglaring\nglass\nglaucoma\nglazing\ngleaming\ngleeful\nglider\ngliding\nglimmer\nglimpse\nglisten\nglitch\nglitter\nglitzy\ngloater\ngloating\ngloomily\ngloomy\nglorified\nglorifier\nglorify\nglorious\nglory\ngloss\nglove\nglowing\nglowworm\nglucose\nglue\ngluten\nglutinous\nglutton\ngnarly\ngnat\ngoal\ngoatskin\ngoes\ngoggles\ngoing\ngoldfish\ngoldmine\ngoldsmith\ngolf\ngoliath\ngonad\ngondola\ngone\ngong\ngood\ngooey\ngoofball\ngoofiness\ngoofy\ngoogle\ngoon\ngopher\ngore\ngorged\ngorgeous\ngory\ngosling\ngossip\ngothic\ngotten\ngout\ngown\ngrab\ngraceful\ngraceless\ngracious\ngradation\ngraded\ngrader\ngradient\ngrading\ngradually\ngraduate\ngraffiti\ngrafted\ngrafting\ngrain\ngranddad\ngrandkid\ngrandly\ngrandma\ngrandpa\ngrandson\ngranite\ngranny\ngranola\ngrant\ngranular\ngrape\ngraph\ngrapple\ngrappling\ngrasp\ngrass\ngratified\ngratify\ngrating\ngratitude\ngratuity\ngravel\ngraveness\ngraves\ngraveyard\ngravitate\ngravity\ngravy\ngray\ngrazing\ngreasily\ngreedily\ngreedless\ngreedy\ngreen\ngreeter\ngreeting\ngrew\ngreyhound\ngrid\ngrief\ngrievance\ngrieving\ngrievous\ngrill\ngrimace\ngrimacing\ngrime\ngriminess\ngrimy\ngrinch\ngrinning\ngrip\ngristle\ngrit\ngroggily\ngroggy\ngroin\ngroom\ngroove\ngrooving\ngroovy\ngrope\nground\ngrouped\ngrout\ngrove\ngrower\ngrowing\ngrowl\ngrub\ngrudge\ngrudging\ngrueling\ngruffly\ngrumble\ngrumbling\ngrumbly\ngrumpily\ngrunge\ngrunt\nguacamole\nguidable\nguidance\nguide\nguiding\nguileless\nguise\ngulf\ngullible\ngully\ngulp\ngumball\ngumdrop\ngumminess\ngumming\ngummy\ngurgle\ngurgling\nguru\ngush\ngusto\ngusty\ngutless\nguts\ngutter\nguy\nguzzler\ngyration\nhabitable\nhabitant\nhabitat\nhabitual\nhacked\nhacker\nhacking\nhacksaw\nhad\nhaggler\nhaiku\nhalf\nhalogen\nhalt\nhalved\nhalves\nhamburger\nhamlet\nhammock\nhamper\nhamster\nhamstring\nhandbag\nhandball\nhandbook\nhandbrake\nhandcart\nhandclap\nhandclasp\nhandcraft\nhandcuff\nhanded\nhandful\nhandgrip\nhandgun\nhandheld\nhandiness\nhandiwork\nhandlebar\nhandled\nhandler\nhandling\nhandmade\nhandoff\nhandpick\nhandprint\nhandrail\nhandsaw\nhandset\nhandsfree\nhandshake\nhandstand\nhandwash\nhandwork\nhandwoven\nhandwrite\nhandyman\nhangnail\nhangout\nhangover\nhangup\nhankering\nhankie\nhanky\nhaphazard\nhappening\nhappier\nhappiest\nhappily\nhappiness\nhappy\nharbor\nhardcopy\nhardcore\nhardcover\nharddisk\nhardened\nhardener\nhardening\nhardhat\nhardhead\nhardiness\nhardly\nhardness\nhardship\nhardware\nhardwired\nhardwood\nhardy\nharmful\nharmless\nharmonica\nharmonics\nharmonize\nharmony\nharness\nharpist\nharsh\nharvest\nhash\nhassle\nhaste\nhastily\nhastiness\nhasty\nhatbox\nhatchback\nhatchery\nhatchet\nhatching\nhatchling\nhate\nhatless\nhatred\nhaunt\nhaven\nhazard\nhazelnut\nhazily\nhaziness\nhazing\nhazy\nheadache\nheadband\nheadboard\nheadcount\nheaddress\nheaded\nheader\nheadfirst\nheadgear\nheading\nheadlamp\nheadless\nheadlock\nheadphone\nheadpiece\nheadrest\nheadroom\nheadscarf\nheadset\nheadsman\nheadstand\nheadstone\nheadway\nheadwear\nheap\nheat\nheave\nheavily\nheaviness\nheaving\nhedge\nhedging\nheftiness\nhefty\nhelium\nhelmet\nhelper\nhelpful\nhelping\nhelpless\nhelpline\nhemlock\nhemstitch\nhence\nhenchman\nhenna\nherald\nherbal\nherbicide\nherbs\nheritage\nhermit\nheroics\nheroism\nherring\nherself\nhertz\nhesitancy\nhesitant\nhesitate\nhexagon\nhexagram\nhubcap\nhuddle\nhuddling\nhuff\nhug\nhula\nhulk\nhull\nhuman\nhumble\nhumbling\nhumbly\nhumid\nhumiliate\nhumility\nhumming\nhummus\nhumongous\nhumorist\nhumorless\nhumorous\nhumpback\nhumped\nhumvee\nhunchback\nhundredth\nhunger\nhungrily\nhungry\nhunk\nhunter\nhunting\nhuntress\nhuntsman\nhurdle\nhurled\nhurler\nhurling\nhurray\nhurricane\nhurried\nhurry\nhurt\nhusband\nhush\nhusked\nhuskiness\nhut\nhybrid\nhydrant\nhydrated\nhydration\nhydrogen\nhydroxide\nhyperlink\nhypertext\nhyphen\nhypnoses\nhypnosis\nhypnotic\nhypnotism\nhypnotist\nhypnotize\nhypocrisy\nhypocrite\nibuprofen\nice\niciness\nicing\nicky\nicon\nicy\nidealism\nidealist\nidealize\nideally\nidealness\nidentical\nidentify\nidentity\nideology\nidiocy\nidiom\nidly\nigloo\nignition\nignore\niguana\nillicitly\nillusion\nillusive\nimage\nimaginary\nimagines\nimaging\nimbecile\nimitate\nimitation\nimmature\nimmerse\nimmersion\nimminent\nimmobile\nimmodest\nimmorally\nimmortal\nimmovable\nimmovably\nimmunity\nimmunize\nimpaired\nimpale\nimpart\nimpatient\nimpeach\nimpeding\nimpending\nimperfect\nimperial\nimpish\nimplant\nimplement\nimplicate\nimplicit\nimplode\nimplosion\nimplosive\nimply\nimpolite\nimportant\nimporter\nimpose\nimposing\nimpotence\nimpotency\nimpotent\nimpound\nimprecise\nimprint\nimprison\nimpromptu\nimproper\nimprove\nimproving\nimprovise\nimprudent\nimpulse\nimpulsive\nimpure\nimpurity\niodine\niodize\nion\nipad\niphone\nipod\nirate\nirk\niron\nirregular\nirrigate\nirritable\nirritably\nirritant\nirritate\nislamic\nislamist\nisolated\nisolating\nisolation\nisotope\nissue\nissuing\nitalicize\nitalics\nitem\nitinerary\nitunes\nivory\nivy\njab\njackal\njacket\njackknife\njackpot\njailbird\njailbreak\njailer\njailhouse\njalapeno\njam\njanitor\njanuary\njargon\njarring\njasmine\njaundice\njaunt\njava\njawed\njawless\njawline\njaws\njaybird\njaywalker\njazz\njeep\njeeringly\njellied\njelly\njersey\njester\njet\njiffy\njigsaw\njimmy\njingle\njingling\njinx\njitters\njittery\njob\njockey\njockstrap\njogger\njogging\njohn\njoining\njokester\njokingly\njolliness\njolly\njolt\njot\njovial\njoyfully\njoylessly\njoyous\njoyride\njoystick\njubilance\njubilant\njudge\njudgingly\njudicial\njudiciary\njudo\njuggle\njuggling\njugular\njuice\njuiciness\njuicy\njujitsu\njukebox\njuly\njumble\njumbo\njump\njunction\njuncture\njune\njunior\njuniper\njunkie\njunkman\njunkyard\njurist\njuror\njury\njustice\njustifier\njustify\njustly\njustness\njuvenile\nkabob\nkangaroo\nkaraoke\nkarate\nkarma\nkebab\nkeenly\nkeenness\nkeep\nkeg\nkelp\nkennel\nkept\nkerchief\nkerosene\nkettle\nkick\nkiln\nkilobyte\nkilogram\nkilometer\nkilowatt\nkilt\nkimono\nkindle\nkindling\nkindly\nkindness\nkindred\nkinetic\nkinfolk\nking\nkinship\nkinsman\nkinswoman\nkissable\nkisser\nkissing\nkitchen\nkite\nkitten\nkitty\nkiwi\nkleenex\nknapsack\nknee\nknelt\nknickers\nknoll\nkoala\nkooky\nkosher\nkrypton\nkudos\nkung\nlabored\nlaborer\nlaboring\nlaborious\nlabrador\nladder\nladies\nladle\nladybug\nladylike\nlagged\nlagging\nlagoon\nlair\nlake\nlance\nlanded\nlandfall\nlandfill\nlanding\nlandlady\nlandless\nlandline\nlandlord\nlandmark\nlandmass\nlandmine\nlandowner\nlandscape\nlandside\nlandslide\nlanguage\nlankiness\nlanky\nlantern\nlapdog\nlapel\nlapped\nlapping\nlaptop\nlard\nlarge\nlark\nlash\nlasso\nlast\nlatch\nlate\nlather\nlatitude\nlatrine\nlatter\nlatticed\nlaunch\nlaunder\nlaundry\nlaurel\nlavender\nlavish\nlaxative\nlazily\nlaziness\nlazy\nlecturer\nleft\nlegacy\nlegal\nlegend\nlegged\nleggings\nlegible\nlegibly\nlegislate\nlego\nlegroom\nlegume\nlegwarmer\nlegwork\nlemon\nlend\nlength\nlens\nlent\nleotard\nlesser\nletdown\nlethargic\nlethargy\nletter\nlettuce\nlevel\nleverage\nlevers\nlevitate\nlevitator\nliability\nliable\nliberty\nlibrarian\nlibrary\nlicking\nlicorice\nlid\nlife\nlifter\nlifting\nliftoff\nligament\nlikely\nlikeness\nlikewise\nliking\nlilac\nlilly\nlily\nlimb\nlimeade\nlimelight\nlimes\nlimit\nlimping\nlimpness\nline\nlingo\nlinguini\nlinguist\nlining\nlinked\nlinoleum\nlinseed\nlint\nlion\nlip\nliquefy\nliqueur\nliquid\nlisp\nlist\nlitigate\nlitigator\nlitmus\nlitter\nlittle\nlivable\nlived\nlively\nliver\nlivestock\nlividly\nliving\nlizard\nlubricant\nlubricate\nlucid\nluckily\nluckiness\nluckless\nlucrative\nludicrous\nlugged\nlukewarm\nlullaby\nlumber\nluminance\nluminous\nlumpiness\nlumping\nlumpish\nlunacy\nlunar\nlunchbox\nluncheon\nlunchroom\nlunchtime\nlung\nlurch\nlure\nluridness\nlurk\nlushly\nlushness\nluster\nlustfully\nlustily\nlustiness\nlustrous\nlusty\nluxurious\nluxury\nlying\nlyrically\nlyricism\nlyricist\nlyrics\nmacarena\nmacaroni\nmacaw\nmace\nmachine\nmachinist\nmagazine\nmagenta\nmaggot\nmagical\nmagician\nmagma\nmagnesium\nmagnetic\nmagnetism\nmagnetize\nmagnifier\nmagnify\nmagnitude\nmagnolia\nmahogany\nmaimed\nmajestic\nmajesty\nmajorette\nmajority\nmakeover\nmaker\nmakeshift\nmaking\nmalformed\nmalt\nmama\nmammal\nmammary\nmammogram\nmanager\nmanaging\nmanatee\nmandarin\nmandate\nmandatory\nmandolin\nmanger\nmangle\nmango\nmangy\nmanhandle\nmanhole\nmanhood\nmanhunt\nmanicotti\nmanicure\nmanifesto\nmanila\nmankind\nmanlike\nmanliness\nmanly\nmanmade\nmanned\nmannish\nmanor\nmanpower\nmantis\nmantra\nmanual\nmany\nmap\nmarathon\nmarauding\nmarbled\nmarbles\nmarbling\nmarch\nmardi\nmargarine\nmargarita\nmargin\nmarigold\nmarina\nmarine\nmarital\nmaritime\nmarlin\nmarmalade\nmaroon\nmarried\nmarrow\nmarry\nmarshland\nmarshy\nmarsupial\nmarvelous\nmarxism\nmascot\nmasculine\nmashed\nmashing\nmassager\nmasses\nmassive\nmastiff\nmatador\nmatchbook\nmatchbox\nmatcher\nmatching\nmatchless\nmaterial\nmaternal\nmaternity\nmath\nmating\nmatriarch\nmatrimony\nmatrix\nmatron\nmatted\nmatter\nmaturely\nmaturing\nmaturity\nmauve\nmaverick\nmaximize\nmaximum\nmaybe\nmayday\nmayflower\nmoaner\nmoaning\nmobile\nmobility\nmobilize\nmobster\nmocha\nmocker\nmockup\nmodified\nmodify\nmodular\nmodulator\nmodule\nmoisten\nmoistness\nmoisture\nmolar\nmolasses\nmold\nmolecular\nmolecule\nmolehill\nmollusk\nmom\nmonastery\nmonday\nmonetary\nmonetize\nmoneybags\nmoneyless\nmoneywise\nmongoose\nmongrel\nmonitor\nmonkhood\nmonogamy\nmonogram\nmonologue\nmonopoly\nmonorail\nmonotone\nmonotype\nmonoxide\nmonsieur\nmonsoon\nmonstrous\nmonthly\nmonument\nmoocher\nmoodiness\nmoody\nmooing\nmoonbeam\nmooned\nmoonlight\nmoonlike\nmoonlit\nmoonrise\nmoonscape\nmoonshine\nmoonstone\nmoonwalk\nmop\nmorale\nmorality\nmorally\nmorbidity\nmorbidly\nmorphine\nmorphing\nmorse\nmortality\nmortally\nmortician\nmortified\nmortify\nmortuary\nmosaic\nmossy\nmost\nmothball\nmothproof\nmotion\nmotivate\nmotivator\nmotive\nmotocross\nmotor\nmotto\nmountable\nmountain\nmounted\nmounting\nmourner\nmournful\nmouse\nmousiness\nmoustache\nmousy\nmouth\nmovable\nmove\nmovie\nmoving\nmower\nmowing\nmuch\nmuck\nmud\nmug\nmulberry\nmulch\nmule\nmulled\nmullets\nmultiple\nmultiply\nmultitask\nmultitude\nmumble\nmumbling\nmumbo\nmummified\nmummify\nmummy\nmumps\nmunchkin\nmundane\nmunicipal\nmuppet\nmural\nmurkiness\nmurky\nmurmuring\nmuscular\nmuseum\nmushily\nmushiness\nmushroom\nmushy\nmusic\nmusket\nmuskiness\nmusky\nmustang\nmustard\nmuster\nmustiness\nmusty\nmutable\nmutate\nmutation\nmute\nmutilated\nmutilator\nmutiny\nmutt\nmutual\nmuzzle\nmyself\nmyspace\nmystified\nmystify\nmyth\nnacho\nnag\nnail\nname\nnaming\nnanny\nnanometer\nnape\nnapkin\nnapped\nnapping\nnappy\nnarrow\nnastily\nnastiness\nnational\nnative\nnativity\nnatural\nnature\nnaturist\nnautical\nnavigate\nnavigator\nnavy\nnearby\nnearest\nnearly\nnearness\nneatly\nneatness\nnebula\nnebulizer\nnectar\nnegate\nnegation\nnegative\nneglector\nnegligee\nnegligent\nnegotiate\nnemeses\nnemesis\nneon\nnephew\nnerd\nnervous\nnervy\nnest\nnet\nneurology\nneuron\nneurosis\nneurotic\nneuter\nneutron\nnever\nnext\nnibble\nnickname\nnicotine\nniece\nnifty\nnimble\nnimbly\nnineteen\nninetieth\nninja\nnintendo\nninth\nnuclear\nnuclei\nnucleus\nnugget\nnullify\nnumber\nnumbing\nnumbly\nnumbness\nnumeral\nnumerate\nnumerator\nnumeric\nnumerous\nnuptials\nnursery\nnursing\nnurture\nnutcase\nnutlike\nnutmeg\nnutrient\nnutshell\nnuttiness\nnutty\nnuzzle\nnylon\noaf\noak\noasis\noat\nobedience\nobedient\nobituary\nobject\nobligate\nobliged\noblivion\noblivious\noblong\nobnoxious\noboe\nobscure\nobscurity\nobservant\nobserver\nobserving\nobsessed\nobsession\nobsessive\nobsolete\nobstacle\nobstinate\nobstruct\nobtain\nobtrusive\nobtuse\nobvious\noccultist\noccupancy\noccupant\noccupier\noccupy\nocean\nocelot\noctagon\noctane\noctober\noctopus\nogle\noil\noink\nointment\nokay\nold\nolive\nolympics\nomega\nomen\nominous\nomission\nomit\nomnivore\nonboard\noncoming\nongoing\nonion\nonline\nonlooker\nonly\nonscreen\nonset\nonshore\nonslaught\nonstage\nonto\nonward\nonyx\noops\nooze\noozy\nopacity\nopal\nopen\noperable\noperate\noperating\noperation\noperative\noperator\nopium\nopossum\nopponent\noppose\nopposing\nopposite\noppressed\noppressor\nopt\nopulently\nosmosis\nother\notter\nouch\nought\nounce\noutage\noutback\noutbid\noutboard\noutbound\noutbreak\noutburst\noutcast\noutclass\noutcome\noutdated\noutdoors\nouter\noutfield\noutfit\noutflank\noutgoing\noutgrow\nouthouse\nouting\noutlast\noutlet\noutline\noutlook\noutlying\noutmatch\noutmost\noutnumber\noutplayed\noutpost\noutpour\noutput\noutrage\noutrank\noutreach\noutright\noutscore\noutsell\noutshine\noutshoot\noutsider\noutskirts\noutsmart\noutsource\noutspoken\nouttakes\noutthink\noutward\noutweigh\noutwit\noval\novary\noven\noveract\noverall\noverarch\noverbid\noverbill\noverbite\noverblown\noverboard\noverbook\noverbuilt\novercast\novercoat\novercome\novercook\novercrowd\noverdraft\noverdrawn\noverdress\noverdrive\noverdue\novereager\novereater\noverexert\noverfed\noverfeed\noverfill\noverflow\noverfull\novergrown\noverhand\noverhang\noverhaul\noverhead\noverhear\noverheat\noverhung\noverjoyed\noverkill\noverlabor\noverlaid\noverlap\noverlay\noverload\noverlook\noverlord\noverlying\novernight\noverpass\noverpay\noverplant\noverplay\noverpower\noverprice\noverrate\noverreach\noverreact\noverride\noverripe\noverrule\noverrun\novershoot\novershot\noversight\noversized\noversleep\noversold\noverspend\noverstate\noverstay\noverstep\noverstock\noverstuff\noversweet\novertake\noverthrow\novertime\novertly\novertone\noverture\noverturn\noveruse\novervalue\noverview\noverwrite\nowl\noxford\noxidant\noxidation\noxidize\noxidizing\noxygen\noxymoron\noyster\nozone\npaced\npacemaker\npacific\npacifier\npacifism\npacifist\npacify\npadded\npadding\npaddle\npaddling\npadlock\npagan\npager\npaging\npajamas\npalace\npalatable\npalm\npalpable\npalpitate\npaltry\npampered\npamperer\npampers\npamphlet\npanama\npancake\npancreas\npanda\npandemic\npang\npanhandle\npanic\npanning\npanorama\npanoramic\npanther\npantomime\npantry\npants\npantyhose\npaparazzi\npapaya\npaper\npaprika\npapyrus\nparabola\nparachute\nparade\nparadox\nparagraph\nparakeet\nparalegal\nparalyses\nparalysis\nparalyze\nparamedic\nparameter\nparamount\nparasail\nparasite\nparasitic\nparcel\nparched\nparchment\npardon\nparish\nparka\nparking\nparkway\nparlor\nparmesan\nparole\nparrot\nparsley\nparsnip\npartake\nparted\nparting\npartition\npartly\npartner\npartridge\nparty\npassable\npassably\npassage\npasscode\npassenger\npasserby\npassing\npassion\npassive\npassivism\npassover\npassport\npassword\npasta\npasted\npastel\npastime\npastor\npastrami\npasture\npasty\npatchwork\npatchy\npaternal\npaternity\npath\npatience\npatient\npatio\npatriarch\npatriot\npatrol\npatronage\npatronize\npauper\npavement\npaver\npavestone\npavilion\npaving\npawing\npayable\npayback\npaycheck\npayday\npayee\npayer\npaying\npayment\npayphone\npayroll\npebble\npebbly\npecan\npectin\npeculiar\npeddling\npediatric\npedicure\npedigree\npedometer\npegboard\npelican\npellet\npelt\npelvis\npenalize\npenalty\npencil\npendant\npending\npenholder\npenknife\npennant\npenniless\npenny\npenpal\npension\npentagon\npentagram\npep\nperceive\npercent\nperch\npercolate\nperennial\nperfected\nperfectly\nperfume\nperiscope\nperish\nperjurer\nperjury\nperkiness\nperky\nperm\nperoxide\nperpetual\nperplexed\npersecute\npersevere\npersuaded\npersuader\npesky\npeso\npessimism\npessimist\npester\npesticide\npetal\npetite\npetition\npetri\npetroleum\npetted\npetticoat\npettiness\npetty\npetunia\nphantom\nphobia\nphoenix\nphonebook\nphoney\nphonics\nphoniness\nphony\nphosphate\nphoto\nphrase\nphrasing\nplacard\nplacate\nplacidly\nplank\nplanner\nplant\nplasma\nplaster\nplastic\nplated\nplatform\nplating\nplatinum\nplatonic\nplatter\nplatypus\nplausible\nplausibly\nplayable\nplayback\nplayer\nplayful\nplaygroup\nplayhouse\nplaying\nplaylist\nplaymaker\nplaymate\nplayoff\nplaypen\nplayroom\nplayset\nplaything\nplaytime\nplaza\npleading\npleat\npledge\nplentiful\nplenty\nplethora\nplexiglas\npliable\nplod\nplop\nplot\nplow\nploy\npluck\nplug\nplunder\nplunging\nplural\nplus\nplutonium\nplywood\npoach\npod\npoem\npoet\npogo\npointed\npointer\npointing\npointless\npointy\npoise\npoison\npoker\npoking\npolar\npolice\npolicy\npolio\npolish\npolitely\npolka\npolo\npolyester\npolygon\npolygraph\npolymer\nponcho\npond\npony\npopcorn\npope\npoplar\npopper\npoppy\npopsicle\npopulace\npopular\npopulate\nporcupine\npork\nporous\nporridge\nportable\nportal\nportfolio\nporthole\nportion\nportly\nportside\nposer\nposh\nposing\npossible\npossibly\npossum\npostage\npostal\npostbox\npostcard\nposted\nposter\nposting\npostnasal\nposture\npostwar\npouch\npounce\npouncing\npound\npouring\npout\npowdered\npowdering\npowdery\npower\npowwow\npox\npraising\nprance\nprancing\npranker\nprankish\nprankster\nprayer\npraying\npreacher\npreaching\npreachy\npreamble\nprecinct\nprecise\nprecision\nprecook\nprecut\npredator\npredefine\npredict\npreface\nprefix\npreflight\npreformed\npregame\npregnancy\npregnant\npreheated\nprelaunch\nprelaw\nprelude\npremiere\npremises\npremium\nprenatal\npreoccupy\npreorder\nprepaid\nprepay\npreplan\npreppy\npreschool\nprescribe\npreseason\npreset\npreshow\npresident\npresoak\npress\npresume\npresuming\npreteen\npretended\npretender\npretense\npretext\npretty\npretzel\nprevail\nprevalent\nprevent\npreview\nprevious\nprewar\nprewashed\nprideful\npried\nprimal\nprimarily\nprimary\nprimate\nprimer\nprimp\nprincess\nprint\nprior\nprism\nprison\nprissy\npristine\nprivacy\nprivate\nprivatize\nprize\nproactive\nprobable\nprobably\nprobation\nprobe\nprobing\nprobiotic\nproblem\nprocedure\nprocess\nproclaim\nprocreate\nprocurer\nprodigal\nprodigy\nproduce\nproduct\nprofane\nprofanity\nprofessed\nprofessor\nprofile\nprofound\nprofusely\nprogeny\nprognosis\nprogram\nprogress\nprojector\nprologue\nprolonged\npromenade\nprominent\npromoter\npromotion\nprompter\npromptly\nprone\nprong\npronounce\npronto\nproofing\nproofread\nproofs\npropeller\nproperly\nproperty\nproponent\nproposal\npropose\nprops\nprorate\nprotector\nprotegee\nproton\nprototype\nprotozoan\nprotract\nprotrude\nproud\nprovable\nproved\nproven\nprovided\nprovider\nproviding\nprovince\nproving\nprovoke\nprovoking\nprovolone\nprowess\nprowler\nprowling\nproximity\nproxy\nprozac\nprude\nprudishly\nprune\npruning\npry\npsychic\npublic\npublisher\npucker\npueblo\npug\npull\npulmonary\npulp\npulsate\npulse\npulverize\npuma\npumice\npummel\npunch\npunctual\npunctuate\npunctured\npungent\npunisher\npunk\npupil\npuppet\npuppy\npurchase\npureblood\npurebred\npurely\npureness\npurgatory\npurge\npurging\npurifier\npurify\npurist\npuritan\npurity\npurple\npurplish\npurposely\npurr\npurse\npursuable\npursuant\npursuit\npurveyor\npushcart\npushchair\npusher\npushiness\npushing\npushover\npushpin\npushup\npushy\nputdown\nputt\npuzzle\npuzzling\npyramid\npyromania\npython\nquack\nquadrant\nquail\nquaintly\nquake\nquaking\nqualified\nqualifier\nqualify\nquality\nqualm\nquantum\nquarrel\nquarry\nquartered\nquarterly\nquarters\nquartet\nquench\nquery\nquicken\nquickly\nquickness\nquicksand\nquickstep\nquiet\nquill\nquilt\nquintet\nquintuple\nquirk\nquit\nquiver\nquizzical\nquotable\nquotation\nquote\nrabid\nrace\nracing\nracism\nrack\nracoon\nradar\nradial\nradiance\nradiantly\nradiated\nradiation\nradiator\nradio\nradish\nraffle\nraft\nrage\nragged\nraging\nragweed\nraider\nrailcar\nrailing\nrailroad\nrailway\nraisin\nrake\nraking\nrally\nramble\nrambling\nramp\nramrod\nranch\nrancidity\nrandom\nranged\nranger\nranging\nranked\nranking\nransack\nranting\nrants\nrare\nrarity\nrascal\nrash\nrasping\nravage\nraven\nravine\nraving\nravioli\nravishing\nreabsorb\nreach\nreacquire\nreaction\nreactive\nreactor\nreaffirm\nream\nreanalyze\nreappear\nreapply\nreappoint\nreapprove\nrearrange\nrearview\nreason\nreassign\nreassure\nreattach\nreawake\nrebalance\nrebate\nrebel\nrebirth\nreboot\nreborn\nrebound\nrebuff\nrebuild\nrebuilt\nreburial\nrebuttal\nrecall\nrecant\nrecapture\nrecast\nrecede\nrecent\nrecess\nrecharger\nrecipient\nrecital\nrecite\nreckless\nreclaim\nrecliner\nreclining\nrecluse\nreclusive\nrecognize\nrecoil\nrecollect\nrecolor\nreconcile\nreconfirm\nreconvene\nrecopy\nrecord\nrecount\nrecoup\nrecovery\nrecreate\nrectal\nrectangle\nrectified\nrectify\nrecycled\nrecycler\nrecycling\nreemerge\nreenact\nreenter\nreentry\nreexamine\nreferable\nreferee\nreference\nrefill\nrefinance\nrefined\nrefinery\nrefining\nrefinish\nreflected\nreflector\nreflex\nreflux\nrefocus\nrefold\nreforest\nreformat\nreformed\nreformer\nreformist\nrefract\nrefrain\nrefreeze\nrefresh\nrefried\nrefueling\nrefund\nrefurbish\nrefurnish\nrefusal\nrefuse\nrefusing\nrefutable\nrefute\nregain\nregalia\nregally\nreggae\nregime\nregion\nregister\nregistrar\nregistry\nregress\nregretful\nregroup\nregular\nregulate\nregulator\nrehab\nreheat\nrehire\nrehydrate\nreimburse\nreissue\nreiterate\nrejoice\nrejoicing\nrejoin\nrekindle\nrelapse\nrelapsing\nrelatable\nrelated\nrelation\nrelative\nrelax\nrelay\nrelearn\nrelease\nrelenting\nreliable\nreliably\nreliance\nreliant\nrelic\nrelieve\nrelieving\nrelight\nrelish\nrelive\nreload\nrelocate\nrelock\nreluctant\nrely\nremake\nremark\nremarry\nrematch\nremedial\nremedy\nremember\nreminder\nremindful\nremission\nremix\nremnant\nremodeler\nremold\nremorse\nremote\nremovable\nremoval\nremoved\nremover\nremoving\nrename\nrenderer\nrendering\nrendition\nrenegade\nrenewable\nrenewably\nrenewal\nrenewed\nrenounce\nrenovate\nrenovator\nrentable\nrental\nrented\nrenter\nreoccupy\nreoccur\nreopen\nreorder\nrepackage\nrepacking\nrepaint\nrepair\nrepave\nrepaying\nrepayment\nrepeal\nrepeated\nrepeater\nrepent\nrephrase\nreplace\nreplay\nreplica\nreply\nreporter\nrepose\nrepossess\nrepost\nrepressed\nreprimand\nreprint\nreprise\nreproach\nreprocess\nreproduce\nreprogram\nreps\nreptile\nreptilian\nrepugnant\nrepulsion\nrepulsive\nrepurpose\nreputable\nreputably\nrequest\nrequire\nrequisite\nreroute\nrerun\nresale\nresample\nrescuer\nreseal\nresearch\nreselect\nreseller\nresemble\nresend\nresent\nreset\nreshape\nreshoot\nreshuffle\nresidence\nresidency\nresident\nresidual\nresidue\nresigned\nresilient\nresistant\nresisting\nresize\nresolute\nresolved\nresonant\nresonate\nresort\nresource\nrespect\nresubmit\nresult\nresume\nresupply\nresurface\nresurrect\nretail\nretainer\nretaining\nretake\nretaliate\nretention\nrethink\nretinal\nretired\nretiree\nretiring\nretold\nretool\nretorted\nretouch\nretrace\nretract\nretrain\nretread\nretreat\nretrial\nretrieval\nretriever\nretry\nreturn\nretying\nretype\nreunion\nreunite\nreusable\nreuse\nreveal\nreveler\nrevenge\nrevenue\nreverb\nrevered\nreverence\nreverend\nreversal\nreverse\nreversing\nreversion\nrevert\nrevisable\nrevise\nrevision\nrevisit\nrevivable\nrevival\nreviver\nreviving\nrevocable\nrevoke\nrevolt\nrevolver\nrevolving\nreward\nrewash\nrewind\nrewire\nreword\nrework\nrewrap\nrewrite\nrhyme\nribbon\nribcage\nrice\nriches\nrichly\nrichness\nrickety\nricotta\nriddance\nridden\nride\nriding\nrifling\nrift\nrigging\nrigid\nrigor\nrimless\nrimmed\nrind\nrink\nrinse\nrinsing\nriot\nripcord\nripeness\nripening\nripping\nripple\nrippling\nriptide\nrise\nrising\nrisk\nrisotto\nritalin\nritzy\nrival\nriverbank\nriverbed\nriverboat\nriverside\nriveter\nriveting\nroamer\nroaming\nroast\nrobbing\nrobe\nrobin\nrobotics\nrobust\nrockband\nrocker\nrocket\nrockfish\nrockiness\nrocking\nrocklike\nrockslide\nrockstar\nrocky\nrogue\nroman\nromp\nrope\nroping\nroster\nrosy\nrotten\nrotting\nrotunda\nroulette\nrounding\nroundish\nroundness\nroundup\nroundworm\nroutine\nrouting\nrover\nroving\nroyal\nrubbed\nrubber\nrubbing\nrubble\nrubdown\nruby\nruckus\nrudder\nrug\nruined\nrule\nrumble\nrumbling\nrummage\nrumor\nrunaround\nrundown\nrunner\nrunning\nrunny\nrunt\nrunway\nrupture\nrural\nruse\nrush\nrust\nrut\nsabbath\nsabotage\nsacrament\nsacred\nsacrifice\nsadden\nsaddlebag\nsaddled\nsaddling\nsadly\nsadness\nsafari\nsafeguard\nsafehouse\nsafely\nsafeness\nsaffron\nsaga\nsage\nsagging\nsaggy\nsaid\nsaint\nsake\nsalad\nsalami\nsalaried\nsalary\nsaline\nsalon\nsaloon\nsalsa\nsalt\nsalutary\nsalute\nsalvage\nsalvaging\nsalvation\nsame\nsample\nsampling\nsanction\nsanctity\nsanctuary\nsandal\nsandbag\nsandbank\nsandbar\nsandblast\nsandbox\nsanded\nsandfish\nsanding\nsandlot\nsandpaper\nsandpit\nsandstone\nsandstorm\nsandworm\nsandy\nsanitary\nsanitizer\nsank\nsanta\nsapling\nsappiness\nsappy\nsarcasm\nsarcastic\nsardine\nsash\nsasquatch\nsassy\nsatchel\nsatiable\nsatin\nsatirical\nsatisfied\nsatisfy\nsaturate\nsaturday\nsauciness\nsaucy\nsauna\nsavage\nsavanna\nsaved\nsavings\nsavior\nsavor\nsaxophone\nsay\nscabbed\nscabby\nscalded\nscalding\nscale\nscaling\nscallion\nscallop\nscalping\nscam\nscandal\nscanner\nscanning\nscant\nscapegoat\nscarce\nscarcity\nscarecrow\nscared\nscarf\nscarily\nscariness\nscarring\nscary\nscavenger\nscenic\nschedule\nschematic\nscheme\nscheming\nschilling\nschnapps\nscholar\nscience\nscientist\nscion\nscoff\nscolding\nscone\nscoop\nscooter\nscope\nscorch\nscorebook\nscorecard\nscored\nscoreless\nscorer\nscoring\nscorn\nscorpion\nscotch\nscoundrel\nscoured\nscouring\nscouting\nscouts\nscowling\nscrabble\nscraggly\nscrambled\nscrambler\nscrap\nscratch\nscrawny\nscreen\nscribble\nscribe\nscribing\nscrimmage\nscript\nscroll\nscrooge\nscrounger\nscrubbed\nscrubber\nscruffy\nscrunch\nscrutiny\nscuba\nscuff\nsculptor\nsculpture\nscurvy\nscuttle\nsecluded\nsecluding\nseclusion\nsecond\nsecrecy\nsecret\nsectional\nsector\nsecular\nsecurely\nsecurity\nsedan\nsedate\nsedation\nsedative\nsediment\nseduce\nseducing\nsegment\nseismic\nseizing\nseldom\nselected\nselection\nselective\nselector\nself\nseltzer\nsemantic\nsemester\nsemicolon\nsemifinal\nseminar\nsemisoft\nsemisweet\nsenate\nsenator\nsend\nsenior\nsenorita\nsensation\nsensitive\nsensitize\nsensually\nsensuous\nsepia\nseptember\nseptic\nseptum\nsequel\nsequence\nsequester\nseries\nsermon\nserotonin\nserpent\nserrated\nserve\nservice\nserving\nsesame\nsessions\nsetback\nsetting\nsettle\nsettling\nsetup\nsevenfold\nseventeen\nseventh\nseventy\nseverity\nshabby\nshack\nshaded\nshadily\nshadiness\nshading\nshadow\nshady\nshaft\nshakable\nshakily\nshakiness\nshaking\nshaky\nshale\nshallot\nshallow\nshame\nshampoo\nshamrock\nshank\nshanty\nshape\nshaping\nshare\nsharpener\nsharper\nsharpie\nsharply\nsharpness\nshawl\nsheath\nshed\nsheep\nsheet\nshelf\nshell\nshelter\nshelve\nshelving\nsherry\nshield\nshifter\nshifting\nshiftless\nshifty\nshimmer\nshimmy\nshindig\nshine\nshingle\nshininess\nshining\nshiny\nship\nshirt\nshivering\nshock\nshone\nshoplift\nshopper\nshopping\nshoptalk\nshore\nshortage\nshortcake\nshortcut\nshorten\nshorter\nshorthand\nshortlist\nshortly\nshortness\nshorts\nshortwave\nshorty\nshout\nshove\nshowbiz\nshowcase\nshowdown\nshower\nshowgirl\nshowing\nshowman\nshown\nshowoff\nshowpiece\nshowplace\nshowroom\nshowy\nshrank\nshrapnel\nshredder\nshredding\nshrewdly\nshriek\nshrill\nshrimp\nshrine\nshrink\nshrivel\nshrouded\nshrubbery\nshrubs\nshrug\nshrunk\nshucking\nshudder\nshuffle\nshuffling\nshun\nshush\nshut\nshy\nsiamese\nsiberian\nsibling\nsiding\nsierra\nsiesta\nsift\nsighing\nsilenced\nsilencer\nsilent\nsilica\nsilicon\nsilk\nsilliness\nsilly\nsilo\nsilt\nsilver\nsimilarly\nsimile\nsimmering\nsimple\nsimplify\nsimply\nsincere\nsincerity\nsinger\nsinging\nsingle\nsingular\nsinister\nsinless\nsinner\nsinuous\nsip\nsiren\nsister\nsitcom\nsitter\nsitting\nsituated\nsituation\nsixfold\nsixteen\nsixth\nsixties\nsixtieth\nsixtyfold\nsizable\nsizably\nsize\nsizing\nsizzle\nsizzling\nskater\nskating\nskedaddle\nskeletal\nskeleton\nskeptic\nsketch\nskewed\nskewer\nskid\nskied\nskier\nskies\nskiing\nskilled\nskillet\nskillful\nskimmed\nskimmer\nskimming\nskimpily\nskincare\nskinhead\nskinless\nskinning\nskinny\nskintight\nskipper\nskipping\nskirmish\nskirt\nskittle\nskydiver\nskylight\nskyline\nskype\nskyrocket\nskyward\nslab\nslacked\nslacker\nslacking\nslackness\nslacks\nslain\nslam\nslander\nslang\nslapping\nslapstick\nslashed\nslashing\nslate\nslather\nslaw\nsled\nsleek\nsleep\nsleet\nsleeve\nslept\nsliceable\nsliced\nslicer\nslicing\nslick\nslider\nslideshow\nsliding\nslighted\nslighting\nslightly\nslimness\nslimy\nslinging\nslingshot\nslinky\nslip\nslit\nsliver\nslobbery\nslogan\nsloped\nsloping\nsloppily\nsloppy\nslot\nslouching\nslouchy\nsludge\nslug\nslum\nslurp\nslush\nsly\nsmall\nsmartly\nsmartness\nsmasher\nsmashing\nsmashup\nsmell\nsmelting\nsmile\nsmilingly\nsmirk\nsmite\nsmith\nsmitten\nsmock\nsmog\nsmoked\nsmokeless\nsmokiness\nsmoking\nsmoky\nsmolder\nsmooth\nsmother\nsmudge\nsmudgy\nsmuggler\nsmuggling\nsmugly\nsmugness\nsnack\nsnagged\nsnaking\nsnap\nsnare\nsnarl\nsnazzy\nsneak\nsneer\nsneeze\nsneezing\nsnide\nsniff\nsnippet\nsnipping\nsnitch\nsnooper\nsnooze\nsnore\nsnoring\nsnorkel\nsnort\nsnout\nsnowbird\nsnowboard\nsnowbound\nsnowcap\nsnowdrift\nsnowdrop\nsnowfall\nsnowfield\nsnowflake\nsnowiness\nsnowless\nsnowman\nsnowplow\nsnowshoe\nsnowstorm\nsnowsuit\nsnowy\nsnub\nsnuff\nsnuggle\nsnugly\nsnugness\nspeak\nspearfish\nspearhead\nspearman\nspearmint\nspecies\nspecimen\nspecked\nspeckled\nspecks\nspectacle\nspectator\nspectrum\nspeculate\nspeech\nspeed\nspellbind\nspeller\nspelling\nspendable\nspender\nspending\nspent\nspew\nsphere\nspherical\nsphinx\nspider\nspied\nspiffy\nspill\nspilt\nspinach\nspinal\nspindle\nspinner\nspinning\nspinout\nspinster\nspiny\nspiral\nspirited\nspiritism\nspirits\nspiritual\nsplashed\nsplashing\nsplashy\nsplatter\nspleen\nsplendid\nsplendor\nsplice\nsplicing\nsplinter\nsplotchy\nsplurge\nspoilage\nspoiled\nspoiler\nspoiling\nspoils\nspoken\nspokesman\nsponge\nspongy\nsponsor\nspoof\nspookily\nspooky\nspool\nspoon\nspore\nsporting\nsports\nsporty\nspotless\nspotlight\nspotted\nspotter\nspotting\nspotty\nspousal\nspouse\nspout\nsprain\nsprang\nsprawl\nspray\nspree\nsprig\nspring\nsprinkled\nsprinkler\nsprint\nsprite\nsprout\nspruce\nsprung\nspry\nspud\nspur\nsputter\nspyglass\nsquabble\nsquad\nsquall\nsquander\nsquash\nsquatted\nsquatter\nsquatting\nsqueak\nsquealer\nsquealing\nsqueamish\nsqueegee\nsqueeze\nsqueezing\nsquid\nsquiggle\nsquiggly\nsquint\nsquire\nsquirt\nsquishier\nsquishy\nstability\nstabilize\nstable\nstack\nstadium\nstaff\nstage\nstaging\nstagnant\nstagnate\nstainable\nstained\nstaining\nstainless\nstalemate\nstaleness\nstalling\nstallion\nstamina\nstammer\nstamp\nstand\nstank\nstaple\nstapling\nstarboard\nstarch\nstardom\nstardust\nstarfish\nstargazer\nstaring\nstark\nstarless\nstarlet\nstarlight\nstarlit\nstarring\nstarry\nstarship\nstarter\nstarting\nstartle\nstartling\nstartup\nstarved\nstarving\nstash\nstate\nstatic\nstatistic\nstatue\nstature\nstatus\nstatute\nstatutory\nstaunch\nstays\nsteadfast\nsteadier\nsteadily\nsteadying\nsteam\nsteed\nsteep\nsteerable\nsteering\nsteersman\nstegosaur\nstellar\nstem\nstench\nstencil\nstep\nstereo\nsterile\nsterility\nsterilize\nsterling\nsternness\nsternum\nstew\nstick\nstiffen\nstiffly\nstiffness\nstifle\nstifling\nstillness\nstilt\nstimulant\nstimulate\nstimuli\nstimulus\nstinger\nstingily\nstinging\nstingray\nstingy\nstinking\nstinky\nstipend\nstipulate\nstir\nstitch\nstock\nstoic\nstoke\nstole\nstomp\nstonewall\nstoneware\nstonework\nstoning\nstony\nstood\nstooge\nstool\nstoop\nstoplight\nstoppable\nstoppage\nstopped\nstopper\nstopping\nstopwatch\nstorable\nstorage\nstoreroom\nstorewide\nstorm\nstout\nstove\nstowaway\nstowing\nstraddle\nstraggler\nstrained\nstrainer\nstraining\nstrangely\nstranger\nstrangle\nstrategic\nstrategy\nstratus\nstraw\nstray\nstreak\nstream\nstreet\nstrength\nstrenuous\nstrep\nstress\nstretch\nstrewn\nstricken\nstrict\nstride\nstrife\nstrike\nstriking\nstrive\nstriving\nstrobe\nstrode\nstroller\nstrongbox\nstrongly\nstrongman\nstruck\nstructure\nstrudel\nstruggle\nstrum\nstrung\nstrut\nstubbed\nstubble\nstubbly\nstubborn\nstucco\nstuck\nstudent\nstudied\nstudio\nstudy\nstuffed\nstuffing\nstuffy\nstumble\nstumbling\nstump\nstung\nstunned\nstunner\nstunning\nstunt\nstupor\nsturdily\nsturdy\nstyling\nstylishly\nstylist\nstylized\nstylus\nsuave\nsubarctic\nsubatomic\nsubdivide\nsubdued\nsubduing\nsubfloor\nsubgroup\nsubheader\nsubject\nsublease\nsublet\nsublevel\nsublime\nsubmarine\nsubmerge\nsubmersed\nsubmitter\nsubpanel\nsubpar\nsubplot\nsubprime\nsubscribe\nsubscript\nsubsector\nsubside\nsubsiding\nsubsidize\nsubsidy\nsubsoil\nsubsonic\nsubstance\nsubsystem\nsubtext\nsubtitle\nsubtly\nsubtotal\nsubtract\nsubtype\nsuburb\nsubway\nsubwoofer\nsubzero\nsucculent\nsuch\nsuction\nsudden\nsudoku\nsuds\nsufferer\nsuffering\nsuffice\nsuffix\nsuffocate\nsuffrage\nsugar\nsuggest\nsuing\nsuitable\nsuitably\nsuitcase\nsuitor\nsulfate\nsulfide\nsulfite\nsulfur\nsulk\nsullen\nsulphate\nsulphuric\nsultry\nsuperbowl\nsuperglue\nsuperhero\nsuperior\nsuperjet\nsuperman\nsupermom\nsupernova\nsupervise\nsupper\nsupplier\nsupply\nsupport\nsupremacy\nsupreme\nsurcharge\nsurely\nsureness\nsurface\nsurfacing\nsurfboard\nsurfer\nsurgery\nsurgical\nsurging\nsurname\nsurpass\nsurplus\nsurprise\nsurreal\nsurrender\nsurrogate\nsurround\nsurvey\nsurvival\nsurvive\nsurviving\nsurvivor\nsushi\nsuspect\nsuspend\nsuspense\nsustained\nsustainer\nswab\nswaddling\nswagger\nswampland\nswan\nswapping\nswarm\nsway\nswear\nsweat\nsweep\nswell\nswept\nswerve\nswifter\nswiftly\nswiftness\nswimmable\nswimmer\nswimming\nswimsuit\nswimwear\nswinger\nswinging\nswipe\nswirl\nswitch\nswivel\nswizzle\nswooned\nswoop\nswoosh\nswore\nsworn\nswung\nsycamore\nsympathy\nsymphonic\nsymphony\nsymptom\nsynapse\nsyndrome\nsynergy\nsynopses\nsynopsis\nsynthesis\nsynthetic\nsyrup\nsystem\ntshirt\ntabasco\ntabby\ntableful\ntables\ntablet\ntableware\ntabloid\ntackiness\ntacking\ntackle\ntackling\ntacky\ntaco\ntactful\ntactical\ntactics\ntactile\ntactless\ntadpole\ntaekwondo\ntag\ntainted\ntake\ntaking\ntalcum\ntalisman\ntall\ntalon\ntamale\ntameness\ntamer\ntamper\ntank\ntanned\ntannery\ntanning\ntantrum\ntapeless\ntapered\ntapering\ntapestry\ntapioca\ntapping\ntaps\ntarantula\ntarget\ntarmac\ntarnish\ntarot\ntartar\ntartly\ntartness\ntask\ntassel\ntaste\ntastiness\ntasting\ntasty\ntattered\ntattle\ntattling\ntattoo\ntaunt\ntavern\nthank\nthat\nthaw\ntheater\ntheatrics\nthee\ntheft\ntheme\ntheology\ntheorize\nthermal\nthermos\nthesaurus\nthese\nthesis\nthespian\nthicken\nthicket\nthickness\nthieving\nthievish\nthigh\nthimble\nthing\nthink\nthinly\nthinner\nthinness\nthinning\nthirstily\nthirsting\nthirsty\nthirteen\nthirty\nthong\nthorn\nthose\nthousand\nthrash\nthread\nthreaten\nthreefold\nthrift\nthrill\nthrive\nthriving\nthroat\nthrobbing\nthrong\nthrottle\nthrowaway\nthrowback\nthrower\nthrowing\nthud\nthumb\nthumping\nthursday\nthus\nthwarting\nthyself\ntiara\ntibia\ntidal\ntidbit\ntidiness\ntidings\ntidy\ntiger\ntighten\ntightly\ntightness\ntightrope\ntightwad\ntigress\ntile\ntiling\ntill\ntilt\ntimid\ntiming\ntimothy\ntinderbox\ntinfoil\ntingle\ntingling\ntingly\ntinker\ntinkling\ntinsel\ntinsmith\ntint\ntinwork\ntiny\ntipoff\ntipped\ntipper\ntipping\ntiptoeing\ntiptop\ntiring\ntissue\ntrace\ntracing\ntrack\ntraction\ntractor\ntrade\ntrading\ntradition\ntraffic\ntragedy\ntrailing\ntrailside\ntrain\ntraitor\ntrance\ntranquil\ntransfer\ntransform\ntranslate\ntranspire\ntransport\ntranspose\ntrapdoor\ntrapeze\ntrapezoid\ntrapped\ntrapper\ntrapping\ntraps\ntrash\ntravel\ntraverse\ntravesty\ntray\ntreachery\ntreading\ntreadmill\ntreason\ntreat\ntreble\ntree\ntrekker\ntremble\ntrembling\ntremor\ntrench\ntrend\ntrespass\ntriage\ntrial\ntriangle\ntribesman\ntribunal\ntribune\ntributary\ntribute\ntriceps\ntrickery\ntrickily\ntricking\ntrickle\ntrickster\ntricky\ntricolor\ntricycle\ntrident\ntried\ntrifle\ntrifocals\ntrillion\ntrilogy\ntrimester\ntrimmer\ntrimming\ntrimness\ntrinity\ntrio\ntripod\ntripping\ntriumph\ntrivial\ntrodden\ntrolling\ntrombone\ntrophy\ntropical\ntropics\ntrouble\ntroubling\ntrough\ntrousers\ntrout\ntrowel\ntruce\ntruck\ntruffle\ntrump\ntrunks\ntrustable\ntrustee\ntrustful\ntrusting\ntrustless\ntruth\ntry\ntubby\ntubeless\ntubular\ntucking\ntuesday\ntug\ntuition\ntulip\ntumble\ntumbling\ntummy\nturban\nturbine\nturbofan\nturbojet\nturbulent\nturf\nturkey\nturmoil\nturret\nturtle\ntusk\ntutor\ntutu\ntux\ntweak\ntweed\ntweet\ntweezers\ntwelve\ntwentieth\ntwenty\ntwerp\ntwice\ntwiddle\ntwiddling\ntwig\ntwilight\ntwine\ntwins\ntwirl\ntwistable\ntwisted\ntwister\ntwisting\ntwisty\ntwitch\ntwitter\ntycoon\ntying\ntyke\nudder\nultimate\nultimatum\nultra\numbilical\numbrella\numpire\nunabashed\nunable\nunadorned\nunadvised\nunafraid\nunaired\nunaligned\nunaltered\nunarmored\nunashamed\nunaudited\nunawake\nunaware\nunbaked\nunbalance\nunbeaten\nunbend\nunbent\nunbiased\nunbitten\nunblended\nunblessed\nunblock\nunbolted\nunbounded\nunboxed\nunbraided\nunbridle\nunbroken\nunbuckled\nunbundle\nunburned\nunbutton\nuncanny\nuncapped\nuncaring\nuncertain\nunchain\nunchanged\nuncharted\nuncheck\nuncivil\nunclad\nunclaimed\nunclamped\nunclasp\nuncle\nunclip\nuncloak\nunclog\nunclothed\nuncoated\nuncoiled\nuncolored\nuncombed\nuncommon\nuncooked\nuncork\nuncorrupt\nuncounted\nuncouple\nuncouth\nuncover\nuncross\nuncrown\nuncrushed\nuncured\nuncurious\nuncurled\nuncut\nundamaged\nundated\nundaunted\nundead\nundecided\nundefined\nunderage\nunderarm\nundercoat\nundercook\nundercut\nunderdog\nunderdone\nunderfed\nunderfeed\nunderfoot\nundergo\nundergrad\nunderhand\nunderline\nunderling\nundermine\nundermost\nunderpaid\nunderpass\nunderpay\nunderrate\nundertake\nundertone\nundertook\nundertow\nunderuse\nunderwear\nunderwent\nunderwire\nundesired\nundiluted\nundivided\nundocked\nundoing\nundone\nundrafted\nundress\nundrilled\nundusted\nundying\nunearned\nunearth\nunease\nuneasily\nuneasy\nuneatable\nuneaten\nunedited\nunelected\nunending\nunengaged\nunenvied\nunequal\nunethical\nuneven\nunexpired\nunexposed\nunfailing\nunfair\nunfasten\nunfazed\nunfeeling\nunfiled\nunfilled\nunfitted\nunfitting\nunfixable\nunfixed\nunflawed\nunfocused\nunfold\nunfounded\nunframed\nunfreeze\nunfrosted\nunfrozen\nunfunded\nunglazed\nungloved\nunglue\nungodly\nungraded\nungreased\nunguarded\nunguided\nunhappily\nunhappy\nunharmed\nunhealthy\nunheard\nunhearing\nunheated\nunhelpful\nunhidden\nunhinge\nunhitched\nunholy\nunhook\nunicorn\nunicycle\nunified\nunifier\nuniformed\nuniformly\nunify\nunimpeded\nuninjured\nuninstall\nuninsured\nuninvited\nunion\nuniquely\nunisexual\nunison\nunissued\nunit\nuniversal\nuniverse\nunjustly\nunkempt\nunkind\nunknotted\nunknowing\nunknown\nunlaced\nunlatch\nunlawful\nunleaded\nunlearned\nunleash\nunless\nunleveled\nunlighted\nunlikable\nunlimited\nunlined\nunlinked\nunlisted\nunlit\nunlivable\nunloaded\nunloader\nunlocked\nunlocking\nunlovable\nunloved\nunlovely\nunloving\nunluckily\nunlucky\nunmade\nunmanaged\nunmanned\nunmapped\nunmarked\nunmasked\nunmasking\nunmatched\nunmindful\nunmixable\nunmixed\nunmolded\nunmoral\nunmovable\nunmoved\nunmoving\nunnamable\nunnamed\nunnatural\nunneeded\nunnerve\nunnerving\nunnoticed\nunopened\nunopposed\nunpack\nunpadded\nunpaid\nunpainted\nunpaired\nunpaved\nunpeeled\nunpicked\nunpiloted\nunpinned\nunplanned\nunplanted\nunpleased\nunpledged\nunplowed\nunplug\nunpopular\nunproven\nunquote\nunranked\nunrated\nunraveled\nunreached\nunread\nunreal\nunreeling\nunrefined\nunrelated\nunrented\nunrest\nunretired\nunrevised\nunrigged\nunripe\nunrivaled\nunroasted\nunrobed\nunroll\nunruffled\nunruly\nunrushed\nunsaddle\nunsafe\nunsaid\nunsalted\nunsaved\nunsavory\nunscathed\nunscented\nunscrew\nunsealed\nunseated\nunsecured\nunseeing\nunseemly\nunseen\nunselect\nunselfish\nunsent\nunsettled\nunshackle\nunshaken\nunshaved\nunshaven\nunsheathe\nunshipped\nunsightly\nunsigned\nunskilled\nunsliced\nunsmooth\nunsnap\nunsocial\nunsoiled\nunsold\nunsolved\nunsorted\nunspoiled\nunspoken\nunstable\nunstaffed\nunstamped\nunsteady\nunsterile\nunstirred\nunstitch\nunstopped\nunstuck\nunstuffed\nunstylish\nunsubtle\nunsubtly\nunsuited\nunsure\nunsworn\nuntagged\nuntainted\nuntaken\nuntamed\nuntangled\nuntapped\nuntaxed\nunthawed\nunthread\nuntidy\nuntie\nuntil\nuntimed\nuntimely\nuntitled\nuntoasted\nuntold\nuntouched\nuntracked\nuntrained\nuntreated\nuntried\nuntrimmed\nuntrue\nuntruth\nunturned\nuntwist\nuntying\nunusable\nunused\nunusual\nunvalued\nunvaried\nunvarying\nunveiled\nunveiling\nunvented\nunviable\nunvisited\nunvocal\nunwanted\nunwarlike\nunwary\nunwashed\nunwatched\nunweave\nunwed\nunwelcome\nunwell\nunwieldy\nunwilling\nunwind\nunwired\nunwitting\nunwomanly\nunworldly\nunworn\nunworried\nunworthy\nunwound\nunwoven\nunwrapped\nunwritten\nunzip\nupbeat\nupchuck\nupcoming\nupcountry\nupdate\nupfront\nupgrade\nupheaval\nupheld\nuphill\nuphold\nuplifted\nuplifting\nupload\nupon\nupper\nupright\nuprising\nupriver\nuproar\nuproot\nupscale\nupside\nupstage\nupstairs\nupstart\nupstate\nupstream\nupstroke\nupswing\nuptake\nuptight\nuptown\nupturned\nupward\nupwind\nuranium\nurban\nurchin\nurethane\nurgency\nurgent\nurging\nurologist\nurology\nusable\nusage\nuseable\nused\nuselessly\nuser\nusher\nusual\nutensil\nutility\nutilize\nutmost\nutopia\nutter\nvacancy\nvacant\nvacate\nvacation\nvagabond\nvagrancy\nvagrantly\nvaguely\nvagueness\nvaliant\nvalid\nvalium\nvalley\nvaluables\nvalue\nvanilla\nvanish\nvanity\nvanquish\nvantage\nvaporizer\nvariable\nvariably\nvaried\nvariety\nvarious\nvarmint\nvarnish\nvarsity\nvarying\nvascular\nvaseline\nvastly\nvastness\nveal\nvegan\nveggie\nvehicular\nvelcro\nvelocity\nvelvet\nvendetta\nvending\nvendor\nveneering\nvengeful\nvenomous\nventricle\nventure\nvenue\nvenus\nverbalize\nverbally\nverbose\nverdict\nverify\nverse\nversion\nversus\nvertebrae\nvertical\nvertigo\nvery\nvessel\nvest\nveteran\nveto\nvexingly\nviability\nviable\nvibes\nvice\nvicinity\nvictory\nvideo\nviewable\nviewer\nviewing\nviewless\nviewpoint\nvigorous\nvillage\nvillain\nvindicate\nvineyard\nvintage\nviolate\nviolation\nviolator\nviolet\nviolin\nviper\nviral\nvirtual\nvirtuous\nvirus\nvisa\nviscosity\nviscous\nviselike\nvisible\nvisibly\nvision\nvisiting\nvisitor\nvisor\nvista\nvitality\nvitalize\nvitally\nvitamins\nvivacious\nvividly\nvividness\nvixen\nvocalist\nvocalize\nvocally\nvocation\nvoice\nvoicing\nvoid\nvolatile\nvolley\nvoltage\nvolumes\nvoter\nvoting\nvoucher\nvowed\nvowel\nvoyage\nwackiness\nwad\nwafer\nwaffle\nwaged\nwager\nwages\nwaggle\nwagon\nwake\nwaking\nwalk\nwalmart\nwalnut\nwalrus\nwaltz\nwand\nwannabe\nwanted\nwanting\nwasabi\nwashable\nwashbasin\nwashboard\nwashbowl\nwashcloth\nwashday\nwashed\nwasher\nwashhouse\nwashing\nwashout\nwashroom\nwashstand\nwashtub\nwasp\nwasting\nwatch\nwater\nwaviness\nwaving\nwavy\nwhacking\nwhacky\nwham\nwharf\nwheat\nwhenever\nwhiff\nwhimsical\nwhinny\nwhiny\nwhisking\nwhoever\nwhole\nwhomever\nwhoopee\nwhooping\nwhoops\nwhy\nwick\nwidely\nwiden\nwidget\nwidow\nwidth\nwieldable\nwielder\nwife\nwifi\nwikipedia\nwildcard\nwildcat\nwilder\nwildfire\nwildfowl\nwildland\nwildlife\nwildly\nwildness\nwilled\nwillfully\nwilling\nwillow\nwillpower\nwilt\nwimp\nwince\nwincing\nwind\nwing\nwinking\nwinner\nwinnings\nwinter\nwipe\nwired\nwireless\nwiring\nwiry\nwisdom\nwise\nwish\nwisplike\nwispy\nwistful\nwizard\nwobble\nwobbling\nwobbly\nwok\nwolf\nwolverine\nwomanhood\nwomankind\nwomanless\nwomanlike\nwomanly\nwomb\nwoof\nwooing\nwool\nwoozy\nword\nwork\nworried\nworrier\nworrisome\nworry\nworsening\nworshiper\nworst\nwound\nwoven\nwow\nwrangle\nwrath\nwreath\nwreckage\nwrecker\nwrecking\nwrench\nwriggle\nwriggly\nwrinkle\nwrinkly\nwrist\nwriting\nwritten\nwrongdoer\nwronged\nwrongful\nwrongly\nwrongness\nwrought\nxbox\nxerox\nyahoo\nyam\nyanking\nyapping\nyard\nyarn\nyeah\nyearbook\nyearling\nyearly\nyearning\nyeast\nyelling\nyelp\nyen\nyesterday\nyiddish\nyield\nyin\nyippee\nyoyostring\nyodel\nyoga\nyogurt\nyonder\nyoyo\nyummy\nzap\nzealous\nzebra\nzen\nzeppelin\nzero\nzestfully\nzesty\nzigzagged\nzipfile\nzipping\nzippy\nzips\nzit\nzodiac\nzombie\nzone\nzoning\nzookeeper\nzoologist\nzoology\nzoom";
const WORDLIST = Object.freeze(WORDLIST_TEXT.split('\n'));

// ===== SIGNING PAGE LOGIC (first-party) =====
// Buyer audit signing page logic. Browser-local only: after page load this
// code makes no network requests and stores nothing. The manifest is pasted
// in, all 36 fields are displayed, and only the kid.signature line is copied
// out. Passphrase and derived seed live in memory only and are cleared after
// use (best effort: immutable strings and GC copies may persist in browser
// memory). Supported device/browser only: Galaxy S25 Ultra, Chrome proper.
// Derivation is frozen v1: the domain string is framed into the Argon2id
// message, kid is output-only and is never a derivation input, and the
// pinned parameters below are the only parameters this page will ever use.

const DERIVATION_DOMAIN = 'CC-BUYER-AUDIT-SIGN-DERIVATION-v1';
const MANIFEST_DOMAIN = 'CC-BUYER-AUDIT-EXPORT-MANIFEST-v1';
const DERIVATION_VERSION = 1;
// Pinned at enrollment, never lowered, no fallback, no retry at other values.
const PINNED_M_KIB = 131072;
const PINNED_T = 3;
const PINNED_P = 1;
const BENCHMARK_RUNS = 5;
const BENCHMARK_MEDIAN_LIMIT_MS = 2000;
// Published benchmark vector only. This phrase is public, is never enrolled,
// and enrollment refuses to generate it.
const BENCHMARK_PHRASE = 'synthetic vector alpha bravo charlie delta echo';
const BENCHMARK_SALT_HEX = '000102030405060708090a0b0c0d0e0f';
const BENCHMARK_SEED_HEX =
  '39fb59d3a43c031a66425ebddedb3370006d29ff2c10f2fb14d566c9f76df02d';
const SPKI_PREFIX_HEX = '302a300506032b6570032100';
const GENERIC_REFUSAL = 'Refused. No signature produced.';

// Pinned public records, filled by the reviewed pin deploy after enrollment.
// Each record: derivation_version, kid_text, spki_b64url, salt_hex, m_kib, t,
// p. Empty means no key is pinned yet and signing refuses every manifest.
const PINNED_RECORDS = [];

// Frozen 36-field table (tags 0x01..0x24). type: int|string|raw16|raw32
const FIELDS = [
  [0x01, 'manifest_version', 'int'], [0x02, 'audience', 'string'],
  [0x03, 'environment', 'string'], [0x04, 'kid', 'raw16'],
  [0x05, 'window_id', 'raw16'], [0x06, 'run_nonce', 'raw16'],
  [0x07, 'run_index', 'int'], [0x08, 'issued_at', 'int'],
  [0x09, 'expires_at', 'int'], [0x0a, 'registry_version', 'string'],
  [0x0b, 'registry_epoch', 'int'], [0x0c, 'classifier_version', 'string'],
  [0x0d, 'normalization_version', 'string'],
  [0x0e, 'flag_band_version', 'string'], [0x0f, 'allowlist_version', 'string'],
  [0x10, 'suppression_version', 'string'], [0x11, 'schema_version', 'string'],
  [0x12, 'issued', 'int'], [0x13, 'live', 'int'],
  [0x14, 'tombstones', 'int'], [0x15, 'unresolved', 'int'],
  [0x16, 'parked_items', 'int'], [0x17, 'links', 'int'],
  [0x18, 'separations', 'int'], [0x19, 'phone_points', 'int'],
  [0x1a, 'email_points', 'int'], [0x1b, 'band_counts.phone.E', 'int'],
  [0x1c, 'band_counts.phone.Q', 'int'], [0x1d, 'band_counts.phone.T', 'int'],
  [0x1e, 'band_counts.phone.P', 'int'], [0x1f, 'band_counts.email.E', 'int'],
  [0x20, 'band_counts.email.Q', 'int'], [0x21, 'band_counts.email.T', 'int'],
  [0x22, 'band_counts.email.P', 'int'], [0x23, 'merkle_root', 'raw32'],
  [0x24, 'ephemeral_key_commitment', 'raw32'],
];

// ---------- byte helpers ----------
const asciiBytes = (s) =>
  Uint8Array.from([...s].map((c) => c.charCodeAt(0) & 0x7f));
const hexToBytes = (h) =>
  Uint8Array.from(h.match(/../g).map((x) => parseInt(x, 16)));
const bytesToHex = (b) =>
  [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
function bytesToB64url(b) {
  let s = '';
  for (const x of b) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function b64urlToBytes(s) {
  if (!/^[A-Za-z0-9_-]+$/.test(s)) throw new Error('refused');
  const pad = '='.repeat((4 - (s.length % 4)) % 4);
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/') + pad);
  const out = Uint8Array.from([...bin].map((c) => c.charCodeAt(0)));
  if (bytesToB64url(out) !== s) throw new Error('refused');
  return out;
}
const bytesEqual = (a, b) =>
  a.length === b.length && a.every((x, i) => x === b[i]);
async function sha256(bytes) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
}
async function hashCheck12(bytes) {
  return bytesToHex(await sha256(bytes)).slice(0, 12);
}

// ---------- canonical manifest encode/decode/validate ----------
function valueBytes(type, v) {
  if (type === 'int') {
    const b = new Uint8Array(8);
    new DataView(b.buffer).setBigUint64(0, BigInt(v), false);
    return b;
  }
  if (type === 'string') return asciiBytes(String(v));
  return Uint8Array.from(v);
}
function encodeManifest(fields) {
  const parts = [asciiBytes(MANIFEST_DOMAIN), new Uint8Array([0])];
  for (const [tag, name, type] of FIELDS) {
    const vb = valueBytes(type, fields[name]);
    const len = new Uint8Array(4);
    new DataView(len.buffer).setUint32(0, vb.length, false);
    parts.push(new Uint8Array([tag]), len, vb);
  }
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let off = 0;
  for (const p of parts) { out.set(p, off); off += p.length; }
  return out;
}
function decodeManifest(bytes) {
  if (bytes.length > 920) throw new Error('refused');
  const head = [...asciiBytes(MANIFEST_DOMAIN), 0];
  if (bytes.length < head.length ||
      !head.every((x, i) => bytes[i] === x)) throw new Error('refused');
  let off = head.length;
  const out = {};
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (const [tag, name, type] of FIELDS) {
    if (off + 5 > bytes.length || bytes[off] !== tag) throw new Error('refused');
    const len = dv.getUint32(off + 1, false);
    off += 5;
    if (off + len > bytes.length) throw new Error('refused');
    const vb = bytes.subarray(off, off + len);
    off += len;
    if (type === 'int') {
      if (len !== 8) throw new Error('refused');
      const n = new DataView(vb.buffer, vb.byteOffset, 8).getBigUint64(0, false);
      if (n > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('refused');
      out[name] = Number(n);
    } else if (type === 'string') {
      if (len < 1 || len > 64) throw new Error('refused');
      out[name] = String.fromCharCode(...vb);
    } else {
      out[name] = Uint8Array.from(vb);
    }
  }
  if (off !== bytes.length) throw new Error('refused');
  return out;
}
function validateManifest(f) {
  const bad = () => { throw new Error('refused'); };
  if (f.manifest_version !== 1) bad();
  if (f.audience !== 'cc-buyer-audit-export') bad();
  if (f.environment !== 'production') bad();
  if (f.schema_version !== '1.0') bad();
  if (!(f.run_index >= 1 && f.run_index <= 3)) bad();
  const life = f.expires_at - f.issued_at;
  if (!(life > 0 && life <= 600)) bad();
  for (const name of ['registry_version', 'classifier_version',
    'normalization_version', 'flag_band_version', 'allowlist_version',
    'suppression_version']) {
    if (!/^[A-Za-z0-9._-]{1,64}$/.test(f[name])) bad();
  }
  if (f.issued !== f.live + f.tombstones) bad();
  if (f.unresolved > f.live) bad();
  if (f.phone_points > 60000 || f.email_points > 40000) bad();
  if (f.phone_points + f.email_points > 90000) bad();
  if (f['band_counts.phone.E'] + f['band_counts.phone.Q'] +
      f['band_counts.phone.T'] + f['band_counts.phone.P'] !==
      f.phone_points) bad();
  if (f['band_counts.email.E'] + f['band_counts.email.Q'] +
      f['band_counts.email.T'] + f['band_counts.email.P'] !==
      f.email_points) bad();
  for (const [, name, type] of FIELDS) {
    if (type === 'raw16' && f[name].length !== 16) bad();
    if (type === 'raw32' && f[name].length !== 32) bad();
    if (type === 'int' &&
        (!Number.isSafeInteger(f[name]) || f[name] < 0)) bad();
    if (type === 'string' && (f[name].length < 1 || f[name].length > 64)) bad();
  }
  return true;
}
// Paste code: base64url(canonical bytes) + "." + sha256(bytes)[0:12] hex
async function parsePasteCode(text) {
  const m = /^([A-Za-z0-9_-]+)\.([0-9a-f]{12})$/.exec(String(text).trim());
  if (!m) throw new Error('refused');
  const bytes = b64urlToBytes(m[1]);
  if ((await hashCheck12(bytes)) !== m[2]) throw new Error('refused');
  return bytes;
}
function displayValue(name, type, v) {
  if (type === 'raw16' || type === 'raw32') {
    return bytesToB64url(v) + '  (hex ' + bytesToHex(v) + ')';
  }
  if ((name === 'issued_at' || name === 'expires_at') &&
      Number.isSafeInteger(v)) {
    return String(v) + '  (' + new Date(v * 1000).toISOString() + ')';
  }
  return String(v);
}
// Approval binds to the displayed snapshot: current fields must validate and
// re-encode byte-identical to the displayed bytes. Any mutation refuses.
function approveCheck(displayedBytes, currentFields) {
  try {
    validateManifest(currentFields);
    return bytesEqual(encodeManifest(currentFields), displayedBytes);
  } catch { return false; }
}

// ---------- passphrase normalization (frozen, exact) ----------
function normalizePassphrase(raw) {
  if (typeof raw !== 'string' || /[^A-Za-z \t]/.test(raw)) {
    throw new Error('refused');
  }
  const folded = raw.replace(/[A-Z]/g,
    (c) => String.fromCharCode(c.charCodeAt(0) + 32));
  const collapsed = folded.replace(/^[ \t]+|[ \t]+$/g, '')
    .replace(/[ \t]+/g, ' ');
  if (!/^[a-z]{1,32}( [a-z]{1,32}){6}$/.test(collapsed)) {
    throw new Error('refused');
  }
  return collapsed;
}

// ---------- derivation (domain in message; nothing else is set) ----------
async function deriveSeed(normalized, saltBytes) {
  const msg = new Uint8Array(DERIVATION_DOMAIN.length + 1 + normalized.length);
  msg.set(asciiBytes(DERIVATION_DOMAIN), 0);
  msg[DERIVATION_DOMAIN.length] = 0;
  msg.set(asciiBytes(normalized), DERIVATION_DOMAIN.length + 1);
  try {
    return await argon2idAsync(msg, saltBytes, {
      t: PINNED_T, m: PINNED_M_KIB, p: PINNED_P, dkLen: 32,
      version: 0x13, maxmem: 256 * 1024 * 1024,
    });
  } finally {
    msg.fill(0);
  }
}
async function kidFromSeed(seed) {
  const pub = await getPublicKeyAsync(seed);
  const spki = new Uint8Array(44);
  spki.set(hexToBytes(SPKI_PREFIX_HEX), 0);
  spki.set(pub, 12);
  const digest = await sha256(spki);
  return { pub, spki, kid: Uint8Array.from(digest.subarray(0, 16)), digest };
}

// A pinned record is usable only at the exact pinned parameters and frozen
// derivation version, with a 44-byte SPKI whose hash matches its kid.
async function validatePinnedRecord(record) {
  try {
    if (!record || record.derivation_version !== DERIVATION_VERSION) return false;
    if (record.m_kib !== PINNED_M_KIB || record.t !== PINNED_T ||
        record.p !== PINNED_P) return false;
    if (!/^[0-9a-f]{32}$/.test(record.salt_hex)) return false;
    if (!/^[A-Za-z0-9_-]{22}$/.test(record.kid_text)) return false;
    const spki = b64urlToBytes(record.spki_b64url);
    if (spki.length !== 44 ||
        !bytesEqual(spki.subarray(0, 12), hexToBytes(SPKI_PREFIX_HEX))) {
      return false;
    }
    const kid = (await sha256(spki)).subarray(0, 16);
    return bytesToB64url(Uint8Array.from(kid)) === record.kid_text;
  } catch { return false; }
}
function findPinnedRecord(kidBytes) {
  const kidText = bytesToB64url(kidBytes);
  return PINNED_RECORDS.find((r) => r && r.kid_text === kidText) || null;
}

// ---------- device gate: S25 Ultra + Chrome proper only ----------
function deviceSupported(ua, modelHint) {
  if (typeof ua !== 'string' || ua.length === 0) return false;
  if (/; wv\)/.test(ua)) return false;
  if (!/Android/.test(ua)) return false;
  if (!/Chrome\/\d+/.test(ua)) return false;
  if (/EdgA|OPR\/|SamsungBrowser|Firefox|YaBrowser/.test(ua)) return false;
  const fromUa = /SM-S938[A-Za-z0-9]*/.exec(ua);
  const model = (typeof modelHint === 'string' && modelHint.length > 0)
    ? modelHint : (fromUa ? fromUa[0] : '');
  return /^SM-S938/.test(model);
}

// ---------- enrollment generation ----------
function generateWords() {
  if (WORDLIST.length !== 7776) throw new Error('refused');
  const limit = 0x10000 - (0x10000 % WORDLIST.length);
  const words = [];
  const draw = new Uint16Array(1);
  while (words.length < 7) {
    crypto.getRandomValues(draw);
    if (draw[0] >= limit) continue;
    words.push(WORDLIST[draw[0] % WORDLIST.length]);
  }
  return words.join(' ');
}
function benchmarkGate(timesMs, seedsExact) {
  if (!Array.isArray(timesMs) || timesMs.length !== BENCHMARK_RUNS) return false;
  if (!seedsExact) return false;
  const sorted = [...timesMs].sort((a, b) => a - b);
  return sorted[Math.floor(BENCHMARK_RUNS / 2)] <= BENCHMARK_MEDIAN_LIMIT_MS;
}

// ---------- page wiring (browser only) ----------
if (typeof document !== 'undefined') {
  const el = (id) => document.getElementById(id);
  const manifestEl = el('manifest');
  const displayBtn = el('display');
  const fieldsEl = el('fields');
  const statusEl = el('status');
  const expiryEl = el('expiry');
  const passEl = el('pass');
  const signBtn = el('sign');
  const resultEl = el('result');
  const copyResultBtn = el('copy-result');
  const deviceEl = el('device-status');
  const benchBtn = el('bench');
  const benchOutEl = el('bench-out');
  const enrollBtn = el('enroll-generate');
  const enrollWordsEl = el('enroll-words');
  const enrollWrittenBtn = el('enroll-written');
  const enrollPassEl = el('enroll-pass');
  const enrollVerifyBtn = el('enroll-verify');
  const enrollStatusEl = el('enroll-status');
  const pinOutEl = el('pin-out');
  const copyPinBtn = el('copy-pin');

  let deviceOk = false;
  let displayedBytes = null;
  let displayedFields = null;
  let displayedValid = false;
  let expiryTimer = null;
  let benchmarkPassed = false;
  let enrollPhrase = '';
  let enrollSalt = null;
  let busy = false;

  const setStatus = (t) => { statusEl.textContent = t; };
  const setEnrollStatus = (t) => { enrollStatusEl.textContent = t; };

  function refreshButtons() {
    const canSign = deviceOk && displayedValid && !busy;
    signBtn.disabled = !canSign;
    passEl.disabled = !canSign;
    benchBtn.disabled = !deviceOk || busy;
    enrollBtn.disabled = !(deviceOk && benchmarkPassed && !busy &&
      PINNED_RECORDS.length < 2 && enrollPhrase === '');
    enrollWrittenBtn.disabled = !(enrollPhrase !== '' && !busy);
    enrollPassEl.disabled = !(enrollPhrase !== '' &&
      enrollWordsEl.textContent === '' && !busy);
    enrollVerifyBtn.disabled = enrollPassEl.disabled;
    copyResultBtn.disabled = resultEl.textContent === '';
    copyPinBtn.disabled = pinOutEl.textContent === '';
  }
  function stopExpiryTimer() {
    if (expiryTimer !== null) { clearInterval(expiryTimer); expiryTimer = null; }
  }
  function invalidate(reason) {
    displayedBytes = null;
    displayedFields = null;
    displayedValid = false;
    stopExpiryTimer();
    expiryEl.textContent = '';
    if (reason) setStatus(reason);
    refreshButtons();
  }
  function clearEnrollment(reason) {
    enrollPhrase = '';
    if (enrollSalt) { enrollSalt.fill(0); enrollSalt = null; }
    enrollWordsEl.textContent = '';
    enrollPassEl.value = '';
    benchmarkPassed = false;
    if (reason) setEnrollStatus(reason);
    refreshButtons();
  }

  manifestEl.addEventListener('input', () => {
    resultEl.textContent = '';
    if (displayedBytes) {
      invalidate('Manifest changed after display. Approval invalidated. ' +
        'Display again to review every field.');
    }
    refreshButtons();
  });

  function renderFields(fields) {
    fieldsEl.replaceChildren();
    const table = document.createElement('table');
    for (const [tag, name, type] of FIELDS) {
      const tr = document.createElement('tr');
      const tdTag = document.createElement('td');
      tdTag.textContent = '0x' + tag.toString(16).padStart(2, '0');
      const tdName = document.createElement('td');
      tdName.textContent = name;
      const tdVal = document.createElement('td');
      const text = displayValue(name, type, fields[name]);
      for (let i = 0; i < text.length; i += 16) {
        if (i > 0) tdVal.append(document.createElement('wbr'));
        tdVal.append(document.createTextNode(text.slice(i, i + 16)));
      }
      tr.append(tdTag, tdName, tdVal);
      table.append(tr);
    }
    fieldsEl.append(table);
    return table.rows.length;
  }

  function startExpiryTimer() {
    stopExpiryTimer();
    const tick = () => {
      if (!displayedFields) { stopExpiryTimer(); return; }
      const remaining = displayedFields.expires_at -
        Math.floor(Date.now() / 1000);
      if (remaining <= 0) {
        expiryEl.textContent = '';
        invalidate('Refused: manifest expired. Signing disabled.');
        return;
      }
      expiryEl.textContent = 'Manifest expires in ' + remaining + ' seconds.';
    };
    tick();
    expiryTimer = setInterval(tick, 1000);
  }

  displayBtn.addEventListener('click', async () => {
    resultEl.textContent = '';
    try {
      const bytes = await parsePasteCode(manifestEl.value);
      const fields = decodeManifest(bytes);
      const rows = renderFields(fields);
      if (!bytesEqual(encodeManifest(fields), bytes)) {
        invalidate(GENERIC_REFUSAL);
        return;
      }
      let valid = true;
      try { validateManifest(fields); } catch { valid = false; }
      const record = findPinnedRecord(fields.kid);
      const recordOk = record ? await validatePinnedRecord(record) : false;
      const now = Math.floor(Date.now() / 1000);
      const fresh = fields.expires_at > now && fields.issued_at <= now + 60;
      displayedBytes = Uint8Array.from(bytes);
      displayedFields = fields;
      displayedValid = valid && recordOk && fresh;
      if (!valid) {
        setStatus('Refused: manifest failed validation. Signing disabled.');
      } else if (!recordOk) {
        setStatus('Refused: unknown kid. Signing disabled.');
      } else if (!fresh) {
        setStatus('Refused: manifest expired or not yet valid. ' +
          'Signing disabled.');
      } else if (!deviceOk) {
        setStatus('Displayed ' + rows + ' fields. Signing is disabled on ' +
          'this device/browser.');
      } else {
        setStatus('Displayed ' + rows + ' fields. Re-encode byte-identical. ' +
          'Hash check ' + (await hashCheck12(bytes)) +
          '. Review every field, then enter your passphrase.');
      }
      if (displayedValid) startExpiryTimer();
      refreshButtons();
    } catch {
      fieldsEl.replaceChildren();
      invalidate('Refused: manifest code did not decode or hash check failed.');
    }
  });

  signBtn.addEventListener('click', async () => {
    if (busy) return;
    busy = true;
    resultEl.textContent = '';
    refreshButtons();
    let seed = null;
    try {
      if (!deviceOk || !displayedBytes || !displayedValid) {
        throw new Error('refused');
      }
      const currentBytes = await parsePasteCode(manifestEl.value);
      const currentFields = decodeManifest(currentBytes);
      const now = Math.floor(Date.now() / 1000);
      if (!bytesEqual(currentBytes, displayedBytes) ||
          !approveCheck(displayedBytes, currentFields) ||
          currentFields.expires_at <= now) throw new Error('refused');
      const record = findPinnedRecord(currentFields.kid);
      if (!record || !(await validatePinnedRecord(record))) {
        throw new Error('refused');
      }
      const normalized = normalizePassphrase(passEl.value);
      setStatus('Deriving key on this device. Keep this page open.');
      seed = await deriveSeed(normalized, hexToBytes(record.salt_hex));
      const derived = await kidFromSeed(seed);
      if (!bytesEqual(derived.kid, currentFields.kid) ||
          bytesToB64url(derived.kid) !== record.kid_text) {
        throw new Error('refused');
      }
      const sig = await signAsync(displayedBytes, seed);
      if (sig.length !== 64) throw new Error('refused');
      resultEl.textContent = record.kid_text + '.' + bytesToB64url(sig);
      setStatus('Signed. Copy the kid.signature line only.');
    } catch {
      resultEl.textContent = '';
      setStatus(GENERIC_REFUSAL);
    } finally {
      if (seed) seed.fill(0);
      passEl.value = '';
      busy = false;
      refreshButtons();
    }
  });

  copyResultBtn.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(resultEl.textContent);
      setStatus('Signature line copied.');
    } catch { setStatus('Copy failed. Select the signature line manually.'); }
  });

  benchBtn.addEventListener('click', async () => {
    if (busy || !deviceOk) return;
    busy = true;
    benchmarkPassed = false;
    benchOutEl.textContent = '';
    refreshButtons();
    const times = [];
    let seedsExact = true;
    try {
      for (let i = 0; i < BENCHMARK_RUNS; i++) {
        benchOutEl.textContent = 'Running benchmark ' + (i + 1) + ' of ' +
          BENCHMARK_RUNS + '. Keep this page open.';
        const start = performance.now();
        const seed = await deriveSeed(BENCHMARK_PHRASE,
          hexToBytes(BENCHMARK_SALT_HEX));
        times.push(Math.round(performance.now() - start));
        if (bytesToHex(seed) !== BENCHMARK_SEED_HEX) seedsExact = false;
        seed.fill(0);
      }
      benchmarkPassed = benchmarkGate(times, seedsExact);
      const sorted = [...times].sort((a, b) => a - b);
      benchOutEl.textContent = 'Benchmark runs (ms): ' + times.join(', ') +
        '. Median: ' + sorted[Math.floor(BENCHMARK_RUNS / 2)] +
        ' ms. Exact result: ' + (seedsExact ? 'yes' : 'no') + '. ' +
        (benchmarkPassed
          ? 'PASS. Enrollment is unlocked on this device for this page session.'
          : 'FAIL. Enrollment stays locked. Parameters are never lowered.');
    } catch {
      benchmarkPassed = false;
      benchOutEl.textContent = 'Benchmark failed. Enrollment stays locked. ' +
        'Parameters are never lowered.';
    } finally {
      busy = false;
      refreshButtons();
    }
  });

  enrollBtn.addEventListener('click', () => {
    if (busy || !deviceOk || !benchmarkPassed) return;
    pinOutEl.textContent = '';
    try {
      let phrase = generateWords();
      while (phrase === BENCHMARK_PHRASE) phrase = generateWords();
      enrollPhrase = phrase;
      enrollSalt = new Uint8Array(16);
      crypto.getRandomValues(enrollSalt);
      const saltHex = bytesToHex(enrollSalt);
      if (PINNED_RECORDS.some((r) => r && r.salt_hex === saltHex)) {
        clearEnrollment('Enrollment aborted. Start again with a fresh ' +
          'benchmark.');
        return;
      }
      enrollWordsEl.textContent = phrase;
      setEnrollStatus('Write these 7 words on paper now, in order. They are ' +
        'shown once. No photo, no chat, no cloud copy. Then tap ' +
        '"Written down" and re-enter them from the paper.');
    } catch {
      clearEnrollment('Enrollment aborted. Start again with a fresh benchmark.');
      return;
    }
    refreshButtons();
  });

  enrollWrittenBtn.addEventListener('click', () => {
    enrollWordsEl.textContent = '';
    setEnrollStatus('Re-enter the 7 words from your paper backup.');
    refreshButtons();
    enrollPassEl.focus();
  });

  enrollVerifyBtn.addEventListener('click', async () => {
    if (busy || enrollPhrase === '' || !enrollSalt) return;
    busy = true;
    refreshButtons();
    let seed = null;
    try {
      const reentered = normalizePassphrase(enrollPassEl.value);
      if (reentered !== enrollPhrase) throw new Error('refused');
      setEnrollStatus('Deriving public pin record on this device.');
      seed = await deriveSeed(enrollPhrase, enrollSalt);
      const derived = await kidFromSeed(seed);
      const kidText = bytesToB64url(derived.kid);
      if (PINNED_RECORDS.some((r) => r && r.kid_text === kidText)) {
        throw new Error('refused');
      }
      pinOutEl.textContent = [
        'derivation_version: ' + DERIVATION_VERSION,
        'm_kib: ' + PINNED_M_KIB,
        't: ' + PINNED_T,
        'p: ' + PINNED_P,
        'salt_hex: ' + bytesToHex(enrollSalt),
        'salt_b64url: ' + bytesToB64url(enrollSalt),
        'spki_b64url: ' + bytesToB64url(derived.spki),
        'kid_text: ' + kidText,
        'spki_sha256_hex: ' + bytesToHex(derived.digest),
      ].join('\n');
      setEnrollStatus('Enrollment derivation complete. Send only this public ' +
        'pin record for read-back and pinning. Keep the paper sealed.');
    } catch {
      pinOutEl.textContent = '';
      setEnrollStatus('Enrollment aborted. Nothing was pinned. Start again ' +
        'with a fresh benchmark, fresh words, and a fresh salt.');
    } finally {
      if (seed) seed.fill(0);
      busy = false;
      clearEnrollment();
      refreshButtons();
    }
  });

  copyPinBtn.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(pinOutEl.textContent);
      setEnrollStatus('Public pin record copied.');
    } catch {
      setEnrollStatus('Copy failed. Select the pin record manually.');
    }
  });

  (async () => {
    let modelHint = '';
    try {
      if (navigator.userAgentData &&
          navigator.userAgentData.getHighEntropyValues) {
        const hints = await navigator.userAgentData
          .getHighEntropyValues(['model']);
        modelHint = hints && hints.model ? String(hints.model) : '';
      }
    } catch { modelHint = ''; }
    deviceOk = deviceSupported(navigator.userAgent, modelHint);
    deviceEl.textContent = deviceOk
      ? 'Supported device and browser detected.'
      : 'Signing and enrollment are disabled here. Use the Galaxy S25 Ultra ' +
        'in Chrome, opened from your bookmark. Never follow a link to this page.';
    if (PINNED_RECORDS.length === 0) {
      setStatus('No signing key is pinned yet. Signing refuses every ' +
        'manifest until the pin deploy.');
    } else {
      setStatus('Paste the manifest code, then display all 36 fields.');
    }
    refreshButtons();
  })();
  refreshButtons();
}
