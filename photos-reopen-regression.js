// photos-reopen-regression.js — Seller photo walkthrough reopen, Dec 3 2026.
// Loads the REAL photos.html inline script in a minimal DOM shim (no live
// page, no network, no Blobs) and drives first-open vs REOPEN states.
// Run: node photos-reopen-regression.js (exit non-zero on any failure).
//
// Bug it pins: on reopen, a completed multi-photo step (kitchen / damage /
// extra) rendered with NO advance control at all. renderStep() hid
// multiBox ("Add Another Photo" / "Done With This One") unconditionally
// and the only path that ever showed it was the in-memory upload-success
// branch — state that is lost when the seller closes the link. The
// persisted server counts (getSession stepsWithPhotos) were already in
// renderStep for nextBtn / the sent flag, but never consulted for
// multiBox. Worst case was `damage`: multi (so nextBtn stays hidden) and
// not skippable (so skipBtn stays hidden) — a dead end; the seller could
// not advance without taking another photo. Fix (photos.html renderStep):
// when step.multi && counts[step.id] > 0, render multiBox and hide
// captureBox — exactly the state the upload-success branch renders on
// first open, so first-open and reopen are now identical.
// Repro proof: this suite fails 7 checks on the pre-fix page
// (T3 multiBox/Done/Add Another, T3c forward-to-kitchen multiBox,
// T4 damage multiBox + the no-advance-control check) and passes 26/26
// on the fixed page.
'use strict';
const fs = require('fs');
const vm = require('vm');

const html = fs.readFileSync(__dirname + '/photos.html', 'utf8');
const m = html.match(/<script>([\s\S]*?)<\/script>/);
if (!m) { console.error('no inline script found'); process.exit(2); }
const script = m[1];

// ---------- minimal DOM shim ----------
function makeClassList(el) {
  const s = new Set();
  return {
    _set: s,
    add(c) { s.add(c); },
    remove(c) { s.delete(c); },
    toggle(c, force) {
      if (force === undefined) { if (s.has(c)) s.delete(c); else s.add(c); }
      else if (force) s.add(c); else s.delete(c);
    },
    contains(c) { return s.has(c); },
  };
}
function makeEl(tag) {
  const classes = makeClassList(null);
  const el = {
    tagName: (tag || 'div').toUpperCase(),
    nodeType: 1,
    children: [],
    parentNode: null,
    attrs: {},
    style: {},
    textContent: '',
    value: '',
    disabled: false,
    src: '',
    alt: '',
    title: '',
    files: null,
    classList: classes,
    _html: '',
    _listeners: {},
    get className() { return Array.from(classes._set).join(' '); },
    set className(v) {
      classes._set.clear();
      String(v || '').split(/\s+/).filter(Boolean).forEach((c) => classes._set.add(c));
    },
    get innerHTML() { return this._html; },
    set innerHTML(v) { this._html = String(v == null ? '' : v); this.children = []; },
    appendChild(child) { child.parentNode = this; this.children.push(child); return child; },
    setAttribute(k, v) { this.attrs[k] = String(v); },
    getAttribute(k) { return this.attrs[k] === undefined ? null : this.attrs[k]; },
    addEventListener(type, fn) { (this._listeners[type] = this._listeners[type] || []).push(fn); },
    removeEventListener() {},
    querySelectorAll(sel) {
      const out = [];
      const want = sel === '[data-step]' ? 'data-step' : null;
      (function walk(node) {
        for (const ch of node.children) {
          if (ch.nodeType === 1) {
            if (want && ch.attrs[want] !== undefined) out.push(ch);
            walk(ch);
          }
        }
      })(this);
      return out;
    },
    click() { (this._listeners.click || []).forEach((fn) => fn.call(this, { target: this })); },
    focus() {}, select() {},
  };
  return el;
}
// Tiny HTML parser: builds the element tree so visibility can walk ancestors.
const VOID = new Set(['meta', 'link', 'input', 'img', 'br', 'hr', 'source']);
function parseBody(src) {
  const body = src.match(/<body>([\s\S]*?)<\/body>/)[1];
  const byId = {};
  const stack = [];
  let root = null;
  const tagRe = /<\/?([a-zA-Z][a-zA-Z0-9]*)((?:\s+[^>]*?)?)\/?>|([^<]+)/g;
  let tok;
  while ((tok = tagRe.exec(body))) {
    if (tok[3] !== undefined) continue; // text
    const raw = tok[0];
    const tag = tok[1].toLowerCase();
    if (raw.startsWith('</')) { stack.pop(); continue; }
    const el = makeEl(tag);
    const attrStr = tok[2] || '';
    const idM = attrStr.match(/id="([^"]+)"/);
    if (idM) { el.attrs.id = idM[1]; byId[idM[1]] = el; }
    const clsM = attrStr.match(/class="([^"]+)"/);
    if (clsM) el.className = clsM[1];
    const styleM = attrStr.match(/style="([^"]*)"/);
    if (styleM) {
      styleM[1].split(';').forEach((pair) => {
        const kv = pair.split(':');
        if (kv.length === 2) el.style[kv[0].trim()] = kv[1].trim();
      });
    }
    if (stack.length) stack[stack.length - 1].appendChild(el);
    else if (!root) root = el;
    if (!VOID.has(tag) && !raw.endsWith('/>')) stack.push(el);
  }
  return { root, byId };
}

function makeSandbox(sessionPayload) {
  const { root, byId } = parseBody(html);
  const fetchCalls = [];
  const sandbox = {
    console,
    setTimeout, clearTimeout,
    URLSearchParams,
    document: {
      getElementById(id) { if (!byId[id]) byId[id] = makeEl('div'); return byId[id]; },
      createElement(tag) { return makeEl(tag); },
      createTextNode(t) { return { nodeType: 3, textContent: String(t), parentNode: null }; },
      body: root,
    },
    window: null,
    URL: { createObjectURL() { return 'blob:fake'; }, revokeObjectURL() {} },
    fetch(url, opts) {
      fetchCalls.push(opts ? opts.body : url);
      let body = {};
      try { body = JSON.parse((opts && opts.body) || '{}'); } catch (e) {}
      if (body.action === 'getSession') {
        return Promise.resolve({ status: 200, json: async () => sessionPayload });
      }
      return Promise.resolve({ status: 200, json: async () => ({ ok: true, stepCount: 1 }) });
    },
    __byId: byId,
    __fetchCalls: fetchCalls,
  };
  sandbox.window = { location: { search: '?k=testtoken123' }, scrollTo() {} };
  sandbox.__win = sandbox.window;
  vm.createContext(sandbox);
  // The page script uses bare `window` and `document` — expose them.
  vm.runInContext('var window = this.__win; var document = this.document;', sandbox);
  return sandbox;
}

function shown(el) {
  let n = el;
  while (n) {
    if (n.classList && n.classList.contains && n.classList.contains('hidden')) return false;
    if (n.style && n.style.display === 'none') return false;
    n = n.parentNode;
  }
  return true;
}
function tick() { return new Promise((r) => setImmediate(r)); }

async function boot(counts, complete) {
  const sb = makeSandbox({
    ok: true, address: '1 Test St, Indianapolis, IN 46218', sellerFirstName: 'Test',
    complete: !!complete, stepsWithPhotos: counts, photoCount: 0,
  });
  sb.__win = sb.window;
  vm.runInContext(script, sb);
  // let the getSession promise resolve
  for (let i = 0; i < 10; i++) await tick();
  return sb;
}
function click(sb, id) {
  const el = sb.__byId[id];
  // A real tap cannot land on a hidden control — fail loudly instead
  // of letting a hidden click silently drive the flow (that vacuous
  // pass hid this bug's T3c leg on the pre-fix page).
  if (!shown(el)) throw new Error('click(' + id + ') on a control that is not rendered');
  el.click();
}

let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log('PASS ' + name); }
  else { fail++; console.log('FAIL ' + name + (extra ? ' — ' + extra : '')); }
}

(async function main() {
  // T1 — FIRST OPEN, no photos yet: upload controls render on step 1.
  {
    const sb = await boot({}, false);
    check('T1 welcome shows on first open', shown(sb.__byId.screenWelcome));
    click(sb, 'startBtn');
    check('T1 step screen shows after Start', shown(sb.__byId.screenStep));
    check('T1 captureBox (Take Photo / Choose from Library) renders on first open', shown(sb.__byId.captureBox));
    check('T1 fileCam label renders (parent captureBox visible)', shown(sb.__byId.fileCam));
    check('T1 multiBox hidden on a fresh single step', !shown(sb.__byId.multiBox));
    check('T1 nextBtn hidden on a fresh required step', !shown(sb.__byId.nextBtn));
  }
  // T2 — REOPEN, partial progress, first incomplete is a fresh single step.
  {
    const sb = await boot({ front: 1, back: 1, living: 1, kitchen: 2 }, false);
    click(sb, 'startBtn');
    check('T2 reopen resumes at bedroom1 with captureBox rendered', shown(sb.__byId.captureBox));
    // Back into the completed multi step (kitchen).
    click(sb, 'backBtn');
    // Mirrors the first-open post-upload state exactly: multiBox is
    // the control set, captureBox is one tap away via Add Another.
    check('T3 REOPEN at completed multi step (kitchen): captureBox hidden (post-upload state)', !shown(sb.__byId.captureBox));
    check('T3 REOPEN at completed multi step (kitchen): multiBox (Add Another / Done) renders', shown(sb.__byId.multiBox));
    check('T3 REOPEN at completed multi step (kitchen): Done button reachable', shown(sb.__byId.multiDoneBtn));
    check('T3 REOPEN at completed multi step (kitchen): Add Another button reachable', shown(sb.__byId.addAnotherBtn));
    click(sb, 'addAnotherBtn');
    check('T3b Add Another re-opens the captureBox on reopen', shown(sb.__byId.captureBox));
    check('T3b Add Another hides multiBox until the next upload', !shown(sb.__byId.multiBox));
    // Back to living (single, has a photo) then Next forward to kitchen:
    // renderStep must show multiBox again from persisted counts alone.
    click(sb, 'backBtn'); // kitchen -> living
    check('T3c Back to living shows Next (resumed single step)', shown(sb.__byId.nextBtn));
    click(sb, 'nextBtn'); // living -> kitchen
    check('T3c Forward to kitchen still shows multiBox on reopen', shown(sb.__byId.multiBox));
    click(sb, 'multiDoneBtn');
    check('T3c Done advances off the resumed multi step to bedroom1 with captureBox', shown(sb.__byId.screenStep) && shown(sb.__byId.captureBox));
  }
  // T4 — REOPEN landing on a completed NON-skippable multi step (damage)
  // via Back from extra: the seller must be able to advance without
  // taking another photo.
  {
    const counts = { front: 1, back: 1, living: 1, kitchen: 2, bedroom1: 1, bedroom2: 1, bedroom3: 1, bathroom1: 1, bathroom2: 1, roof: 1, waterheater: 1, furnace: 1, panel: 1, damage: 1 };
    const sb = await boot(counts, false);
    click(sb, 'startBtn'); // lands on extra (first incomplete)
    check('T4 reopen resumes at extra with captureBox rendered', shown(sb.__byId.captureBox));
    click(sb, 'backBtn'); // back to damage (multi, n=1, NOT skippable)
    check('T4 REOPEN at completed damage step: multiBox (Done) renders', shown(sb.__byId.multiBox));
    check('T4 REOPEN at completed damage step: nextBtn hidden (multi rule)', !shown(sb.__byId.nextBtn));
    check('T4 REOPEN at completed damage step: skipBtn hidden (damage not skippable)', !shown(sb.__byId.skipBtn));
    check('T4 REOPEN at completed damage step: SOME advance control renders (multiBox or nextBtn)', shown(sb.__byId.multiBox) || shown(sb.__byId.nextBtn));
  }
  // T5 — REOPEN, all steps done: review renders, Finish renders.
  {
    const counts = { front: 1, back: 1, living: 1, kitchen: 2, bedroom1: 1, bedroom2: 1, bedroom3: 1, bathroom1: 1, bathroom2: 1, roof: 1, waterheater: 1, furnace: 1, panel: 1, damage: 1, extra: 1 };
    const sb = await boot(counts, false);
    click(sb, 'startBtn');
    check('T5 reopen all-done shows review screen', shown(sb.__byId.screenReview));
    check('T5 reopen all-done shows Finish button', shown(sb.__byId.finishBtn));
    check('T5 reopen all-done review has 15 groups', sb.__byId.reviewGroups.children.length === 15);
  }
  // T6 — REOPEN, session already complete.
  {
    const counts = { front: 1, back: 1, living: 1, kitchen: 2, bedroom1: 1, bedroom2: 1, bedroom3: 1, bathroom1: 1, bathroom2: 1, roof: 1, waterheater: 1, furnace: 1, panel: 1, damage: 1, extra: 1 };
    const sb = await boot(counts, true);
    check('T6 reopen complete session: startBtn says See or Add Photos', sb.__byId.startBtn.textContent === 'See or Add Photos');
    click(sb, 'startBtn');
    check('T6 reopen complete session: review renders', shown(sb.__byId.screenReview));
  }
  // Static pins: the fix must survive future edits to renderStep.
  const renderStepSrc = script.match(/function renderStep\(\) \{[\s\S]*?\n  \}/);
  check('S1 renderStep consults persisted counts for multiBox (step.multi && n > 0)', !!renderStepSrc && /if \(step\.multi && n > 0\)/.test(renderStepSrc[0]));
  check('S2 renderStep shows multiBox from persisted counts', !!renderStepSrc && /\$\('multiBox'\)\.classList\.remove\('hidden'\)/.test(renderStepSrc[0]));
  check('S3 first-open upload branch still renders the same state (hide captureBox / show multiBox)', /captureBox'\)\.classList\.add\('hidden'\)[\s\S]*?multiBox'\)\.classList\.remove\('hidden'\)/.test(script));
  check('S4 nextBtn rule unchanged (multi steps never get Next)', script.includes("$('nextBtn').classList.toggle('hidden', !(n > 0 && !step.multi))"));
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.log('FAIL suite aborted — ' + (e && e.message ? e.message : e)); process.exit(1); });
