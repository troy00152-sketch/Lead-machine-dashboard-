// sign-ux-regression.js — Troy, Dec 11, 2026 1:25 PM ET live bug:
// Paula's Buyer line showed "Paula Thomas" in GREY (placeholder, field
// empty), red error listed all four items though only the name was
// missing, and the signature canvas overflowed the phone screen.
// Troy's order: typed name prefilled as a REAL value, date prefilled,
// consent clear; sellers tap the signature box and their script
// signature pops in (drag still draws). Fixture only — nothing signed,
// no live document touched. Run: node sign-ux-regression.js
'use strict';
const fs = require('fs');
const vm = require('vm');
let pass = 0, fail = 0;
function t(name, cond, extra) {
  if (cond) pass++; else { fail++; console.error('FAIL:', name, extra || ''); }
}
const contracts = fs.readFileSync('./contracts.html', 'utf8');
const sign = fs.readFileSync('./sign.html', 'utf8');

// --- Paula Buyer line (contracts.html) ---
t('Paula typed name is a real prefilled value', contracts.includes('id="buyerTypedName" type="text" value="Paula Thomas"'));
t('Paula placeholder is an instruction, not a name', contracts.includes('placeholder="Type full name here"'));
t('no name-looking Paula placeholder remains', !contracts.includes('placeholder="Paula Thomas"'));
t('Paula date prefilled with today', /id="buyerDate" type="date" value="' \+ buyerToday/.test(contracts));
t('generic four-item error gone', !contracts.includes('Paula must type her name, draw her signature, enter the date, and check consent'));
t('error names the specific missing item', contracts.includes("Type Paula’s full name in the Typed name box first.") &&
  contracts.includes('Tap the signature box so Paula’s signature pops in') &&
  contracts.includes('Check the box: Paula agrees to sign electronically.'));
t('buyer labels stack (no flex overflow)', contracts.includes('.buyer-signbox label{ display:block;'));
t('buyer canvas fits phone width', contracts.includes('.buyer-signbox canvas{ display:block; width:100%; max-width:100%; min-width:0;'));
t('Paula tap-to-sign script signature', contracts.includes('function adoptScript()') && contracts.includes('if (drawing && !moved && !dirty) adoptScript();'));
t('Paula drag still draws', contracts.includes('moved = true; dirty = true;'));

// --- Seller page (sign.html) ---
t('seller typed name prefilled real value', sign.includes('value="\' + esc(s.name) + \'" placeholder="Type full name here"'));
t('seller name-looking placeholder gone', !sign.includes('placeholder="\' + esc(s.name)'));
t('seller date prefilled today', sign.includes('type="date" value="\' + today + \'"'));
t('seller canvas fits phone width', sign.includes('canvas{display:block;width:100%;max-width:100%;min-width:0;'));
t('seller tap hint shown', sign.includes('Tap the signature box and your signature pops in'));
t('seller specific errors kept', sign.includes('Type your full legal name first.') &&
  sign.includes('Tap the signature box so your signature pops in') &&
  sign.includes('Check the electronic-signature agreement box first.'));

// --- Behavioral: run sign.html script signed-out against a TEST doc ---
async function behavioral() {
  const script = sign.match(/<script>([\s\S]*?)<\/script>/)[1];
  const elements = {};
  function makeEl(id) {
    const el = {
      id, style: {}, className: '', textContent: '', value: '', checked: false,
      listeners: {}, width: 760, height: 220, _innerHTML: '',
      addEventListener(n, fn) { (this.listeners[n] = this.listeners[n] || []).push(fn); },
      getBoundingClientRect() { return { left: 0, top: 0, width: 350, height: 150 }; },
      setPointerCapture() {}, scrollIntoView() {}, focus() {},
      toDataURL() { return 'data:image/png;base64,TEST'; },
      getContext() {
        if (!this._ctx) this._ctx = {
          fillTextCalls: [], clearRect() {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() {},
          measureText(x) { return { width: x.length * 30 }; },
          fillText(x, y, z) { this.fillTextCalls.push([x, y, z]); },
        };
        return this._ctx;
      },
    };
    Object.defineProperty(el, 'innerHTML', {
      get() { return this._innerHTML; },
      set(html) {
        this._innerHTML = html;
        // materialize inputs/canvases the render just created
        for (const m of html.matchAll(/id="([^"]+)"/g)) if (!elements[m[1]]) elements[m[1]] = makeEl(m[1]);
        for (const m of html.matchAll(/id="(name-[^"]+|date-[^"]+)"[^>]*value="([^"]*)"/g)) elements[m[1]].value = m[2];
      },
    });
    return el;
  }
  for (const id of ['testBanner', 'meta', 'topMsg', 'contractCard', 'contractText', 'signCard', 'signers', 'doneMsg'])
    elements[id] = makeEl(id);
  const doc = {
    test: true, status: 'sent', propertyAddress: '1 Test St', price: 40000,
    contractText: 'AGREEMENT TO PURCHASE REAL ESTATE\n\nSeller 1: Test Seller\nSignature: ____ Date: ____',
    signers: [
      { role: 'seller1', label: 'Seller 1', name: 'Test Seller', status: 'pending' },
      { role: 'buyer', label: 'Buyer', name: 'Paula Thomas', status: 'reserved' },
    ],
  };
  const sandbox = {
    console, URLSearchParams, window: {},
    location: { search: '?token=TESTTOKEN' },
    document: {
      getElementById: (id) => elements[id] || null,
      querySelectorAll: () => [],
    },
    fetch: async () => ({ ok: true, json: async () => ({ document: doc }) }),
  };
  vm.createContext(sandbox);
  vm.runInContext(script, sandbox);
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));

  t('TEST doc renders seller box signed-out', elements.signers.innerHTML.includes('box-seller1'));
  t('seller name field carries real value', elements['name-seller1'].value === 'Test Seller', elements['name-seller1'].value);
  const today = new Date();
  const expect = today.getFullYear() + '-' + String(today.getMonth() + 1).padStart(2, '0') + '-' + String(today.getDate()).padStart(2, '0');
  t('seller date field prefilled today', elements['date-seller1'].value === expect, elements['date-seller1'].value);

  const pad = elements['pad-seller1'];
  const fire = (n, ev) => (pad.listeners[n] || []).forEach((fn) => fn(Object.assign({ preventDefault() {}, pointerId: 1 }, ev)));
  // Tap (no drag) -> script signature pops in
  fire('pointerdown', { clientX: 175, clientY: 75 });
  fire('pointerup', { clientX: 175, clientY: 75 });
  const ctx = pad.getContext();
  t('tap places script signature of typed name', ctx.fillTextCalls.length === 1 && ctx.fillTextCalls[0][0] === 'Test Seller',
    JSON.stringify(ctx.fillTextCalls));
  // Second tap does not overwrite
  fire('pointerdown', { clientX: 175, clientY: 75 });
  fire('pointerup', { clientX: 175, clientY: 75 });
  t('second tap does not overwrite signature', ctx.fillTextCalls.length === 1);
}

behavioral().then(() => {
  console.log(`sign-ux-regression: ${pass} pass, ${fail} fail`);
  process.exit(fail ? 1 : 0);
}).catch((e) => { console.error('ERROR', e); process.exit(1); });
