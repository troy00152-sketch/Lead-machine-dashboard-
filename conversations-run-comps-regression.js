'use strict';
/*
 * conversations-run-comps-regression.js — Command Center Conversations
 * "Run comps" button in the contact panel (Dec 2, 2026 evening).
 *
 * The gap (Troy caught it live on his Mac, ~7:50 PM): the Conversations
 * contact panel showed the stamped ARV/MAO/LAO fields and the four AI
 * Assist buttons, but had ZERO comps UI — no way to run comps from a
 * thread and no comp list. Comps only existed on the Comps tab
 * (realie-comps.js) and as the dashboard assistant's get_comps tool.
 * Paula could not hit a button from inside a thread and know what to
 * offer without leaving the conversation.
 *
 * The fix (this file guards it):
 *   1. A "Run comps" button in the Additional Info folder, directly
 *      under the ARV field (folder open by default, so visible without
 *      scrolling), running comps for the contact's PROPERTY ADDRESS.
 *   2. Same engine as the Comps tab (loadCompsForAddress): data
 *      provider first (subject + fact params + fallback comps), Realie
 *      second (realie-comps, deterministic best-3). Realie wins only
 *      with >= 3 best; provider fallback otherwise.
 *   3. Renders IN the panel: best 3 (address, sold price, sold date,
 *      why it was picked) + ARV + MAO + LAO + tier + confidence +
 *      a repairs input that recomputes MAO/LAO in place.
 *   4. Stamps ARV/MAO/LAO on the contact through the panel's own save
 *      path (savePanelFields -> cc-enroll-api update + HighLevel
 *      sync), so the values persist and the panel fields update.
 *   5. Hard rules, same as the Comps tab: listing-first gate (listed
 *      with a realtor / under contract / sold = PASS, no MAO/LAO/no
 *      offer); 3-comp minimum (under 3, MAO/LAO WITHHELD, ARV screen
 *      only); NEVER invent an ARV — no comps/record = say so plainly,
 *      no numbers. Active listings are never comps.
 *   6. The result lives in state.panelComps (like openrouter) so the
 *      30 s refresh re-renders it instead of wiping it; a thread
 *      switch mid-run abandons the stamp — a run never writes another
 *      thread's contact. Repairs typing survives the refresh
 *      (PANEL_FOCUS_IDS) and recomputes in place without a re-render.
 *
 * Dec 2, 2026 — ZIP fix (this file guards it too): the panel built
 * the comps address without the ZIP, so realie-comps 400'd
 * STATE_REQUIRED and the panel reported "No verified sales found"
 * while the Comps tab (ZIP'd address) got best-3, ARV $85,500, for
 * 306 Tyson St. resolvedThreadContact now carries the record's ZIP,
 * both endpoints get the ZIP'd address, and a deterministic bad-input
 * 400 surfaces as an address problem instead of a thin feed.
 *
 * Covers what is testable without the live page: vm-sandbox runs of
 * the comps functions with stubbed fetch (Realie + data provider),
 * stubbed savePanelFields (records the stamp the real one performs),
 * and source pins for the button placement + existing panel pieces.
 * The live proof (button on a real thread, real comps, stamped values
 * visible in the panel) still has to be seen on the real page after
 * deploy — this suite only proves the code cannot re-introduce the
 * break.
 *
 * Falsification discipline: the original 13 checks FAIL on the
 * pre-fix file (the PR #147 base at
 * conversations-messages-room-dec2/fixed/) and PASS after the fix;
 * the 3 Dec 2 ZIP checks FAIL on the PR #150 base (pre-ZIP-fix) and
 * PASS after it. A check that cannot fail with its fix disabled
 * proves nothing.
 *
 * No network, no sends, no store writes. Run:
 *   node conversations-run-comps-regression.js [path/to/conversations.html]
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const HTML_PATH = process.argv[2] || path.join(__dirname, 'conversations.html');
const html = fs.readFileSync(HTML_PATH, 'utf8');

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

function extractFn(src, name) {
  let i = src.indexOf('function ' + name + '(');
  if (i < 0) return null;
  if (src.slice(Math.max(0, i - 6), i) === 'async ') i -= 6;
  let j = src.indexOf('{', i);
  let depth = 0;
  for (let k = j; k < src.length; k++) {
    if (src[k] === '{') depth++;
    if (src[k] === '}') { depth--; if (!depth) return src.slice(i, k + 1); }
  }
  throw new Error('unbalanced ' + name);
}
const script = (function () {
  const blocks = [...html.matchAll(/<script>([\s\S]*?)<\/script>/gi)].map((m) => m[1]);
  const main = blocks.find((b) => b.indexOf('function renderContactPanel') !== -1);
  assert.ok(main, 'main page script not found');
  return main;
})();
const style = (function () {
  const m = html.match(/<style>([\s\S]*?)<\/style>/i);
  assert.ok(m, 'style block not found');
  return m[1];
})();

function makeEl() {
  const el = {
    textContent: '', value: '', checked: false, hidden: false,
    style: {},
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    setAttribute() {}, getAttribute() { return null; },
    addEventListener() {}, closest() { return null; }, querySelectorAll() { return []; },
    focus() {}, select() {},
  };
  let _html = '';
  Object.defineProperty(el, 'innerHTML', {
    get() { return _html; },
    set(v) { _html = String(v == null ? '' : v); },
    configurable: true,
  });
  return el;
}

const COMPS_FNS = [
  'freshPanelComps', 'panelCompsTier', 'panelCompsTierLabel', 'panelCompsMath',
  'panelCompsFmtDate', 'panelCompsReason', 'panelCompsListing',
  'panelCompsBestRows', 'panelCompsResultHtml', 'panelCompsSection',
  'panelCompsRepairsChanged', 'runPanelComps', 'panelCompsAddress', 'esc',
];

function compRow(address, amount, date, distance, beds, baths, sqft) {
  return { address, amount, date, distance, beds, baths, sqft, ppsf: 90, score: 95, deviations: [], similarityScore: 0.9, apn: 'APN-1', legalDescription: 'LOT 1' };
}

/* scenario: { provider: <data-api json|null>, realie: <realie-comps json|null>,
   failAll: bool, contact: {address1, city, state} } */
function makeSandbox(scenario) {
  scenario = scenario || {};
  const els = {};
  const doc = {
    getElementById(id) {
      if (!els[id]) els[id] = makeEl();
      return els[id];
    },
  };
  const contact = Object.assign(
    { name: 'East Street Apostolic Church', address1: '1909 S East St', city: 'Indianapolis', state: 'IN', market: 'Indianapolis', phone: '3174936172' },
    scenario.contact || {}
  );
  const calls = { fetch: [], savePanelFields: 0, renderContactPanel: 0, toast: [] };
  const sb = {
    document: doc,
    state: {
      selectedThread: { phone: '3174936172' },
      selectedContact: { pricing: {} },
      panelComps: null,
      panelSearch: '',
      panelTab: 'fields',
      openrouter: { busy: false, status: null, text: '', model: '', provider: '', offerPrice: '', offerTerms: '' },
    },
    callState: { active: false },
    console,
    toast(msg) { calls.toast.push(msg); },
    /* Stub of the real savePanelFields: reads the panel's pArv/pMao/pLao
       inputs and writes them into state.selectedContact.pricing — the
       same fields the real one sends to cc-enroll-api + HighLevel. */
    async savePanelFields() {
      calls.savePanelFields += 1;
      const arv = els.pArv ? els.pArv.value : '';
      const mao = els.pMao ? els.pMao.value : '';
      const lao = els.pLao ? els.pLao.value : '';
      sb.state.selectedContact.pricing = { arv, mao, lao };
    },
    renderContactPanel() { calls.renderContactPanel += 1; },
    resolvedThreadContact() { return contact; },
    fetch: async function (url) {
      calls.fetch.push(url);
      await new Promise((r) => setTimeout(r, 5));
      if (scenario.failAll) throw new Error('network down');
      let body = null;
      if (String(url).indexOf('data-api') !== -1) body = scenario.provider === undefined ? null : scenario.provider;
      if (String(url).indexOf('realie-comps') !== -1) {
        /* scenario.realieStatus: stub a non-ok Realie leg, e.g. the 400
           STATE_REQUIRED the server returns for a ZIP-less address. */
        if (scenario.realieStatus) return { ok: false, status: scenario.realieStatus, json: async () => scenario.realieBody || {} };
        body = scenario.realie === undefined ? null : scenario.realie;
      }
      if (!body) return { ok: false, json: async () => ({}) };
      return { ok: true, json: async () => body };
    },
  };
  vm.createContext(sb);
  /* panelCompsAddress is optional at load: the Dec 2 ZIP fix adds it,
     so the pre-fix file has no such function — the ZIP checks below
     must fail on their own assertions there, not at harness load. */
  const OPTIONAL_FNS = ['panelCompsAddress'];
  COMPS_FNS.forEach(function (name) {
    const fn = extractFn(script, name);
    if (!fn && OPTIONAL_FNS.indexOf(name) !== -1) return;
    assert.ok(fn, name + ' not found in page script');
    vm.runInContext(fn + '\nthis.' + name + ' = ' + name + ';', sb);
  });
  vm.runInContext('state.panelComps = freshPanelComps();', sb);
  sb.__els = els;
  sb.__calls = calls;
  sb.__contact = contact;
  return sb;
}

function providerPayload(opts) {
  opts = opts || {};
  return {
    matched: true,
    property: Object.assign({
      apn: '49-05-17-110-001.000-101', legalDescription: 'LOT 1', owner: 'EAST ST APOSTOLIC CHURCH',
      beds: 3, baths: 2, sqft: 1400, yearBuilt: 1960, propertyType: 'single_family',
      listingStatus: opts.listingStatus || 'not-listed', onMarket: !!opts.onMarket,
    }, opts.property || {}),
    comps: {
      best: ('providerBest' in opts ? opts.providerBest : [compRow('900 S East St, Indianapolis, IN', 95000, '2026-01-05', 0.4, 3, 2, 1300)]),
      excluded: [],
    },
  };
}
function realiePayload(best, opts) {
  opts = opts || {};
  return {
    matched: true,
    property: { apn: '49-05-17-110-001.000-101', legalDescription: 'LOT 1', owner: 'EAST ST APOSTOLIC CHURCH', beds: 3, baths: 2, sqft: 1400, yearBuilt: 1960, latitude: 39.7, longitude: -86.1 },
    avm: { value: 112000, note: 'Realie vendor value — screen only, never ARV' },
    comps: {
      indication: Math.round(best.reduce((s, r) => s + r.amount, 0) / best.length),
      confidence: opts.confidence || 'MEDIUM',
      confidenceText: opts.confidenceText || '3 comps used, deviations noted per comp',
      best, excluded: [],
    },
    tokensSpent: 2,
  };
}
const BEST3 = [
  compRow('1004 Ward St, Indianapolis, IN', 100000, '2026-01-05', 0.42, 3, 2, 1200),
  compRow('510 Contentnea St, Indianapolis, IN', 110000, '2025-12-18', 0.55, 3, 1, 1150),
  compRow('1200 S East St, Indianapolis, IN', 120000, '2025-11-30', 0.31, 4, 2, 1500),
];

(async function () {
  console.log('conversations-run-comps-regression: ' + HTML_PATH);

  await check('button renders under the ARV field with the panel address', async () => {
    const sb = makeSandbox();
    const out = vm.runInContext('panelCompsSection()', sb);
    assert.ok(out.indexOf('data-panel-comps="run"') !== -1, 'no Run comps button (data-panel-comps="run")');
    assert.ok(out.indexOf('Run comps') !== -1, 'button label missing');
    assert.ok(out.indexOf('1909 S East St, Indianapolis, IN') !== -1, 'button does not name the panel address');
    assert.ok(out.indexOf('Runs verified comps') !== -1, 'hint copy missing');
    /* Placement pin: the comps section is emitted immediately after the
       ARV field inside allFieldsSection — the button is where Troy
       looks first, not buried under the AI Assist box. */
    const fieldsFn = extractFn(script, 'allFieldsSection');
    const arvIdx = fieldsFn.indexOf("panelField('pArv', 'ARV', p.arv)");
    const compsIdx = fieldsFn.indexOf('panelCompsSection()');
    assert.ok(arvIdx !== -1 && compsIdx !== -1 && compsIdx > arvIdx, 'panelCompsSection() is not right after the ARV field');
    assert.ok(compsIdx - arvIdx < 80, 'panelCompsSection() is not immediately after the ARV field');
    /* CSS + focus pins. */
    assert.ok(style.indexOf('.panel-comps{') !== -1, '.panel-comps CSS missing');
    assert.ok(script.indexOf("'panelCompsRepairs'") !== -1, 'repairs input not in PANEL_FOCUS_IDS');
  });

  await check('runs comps for the panel address: best-3 + ARV/MAO/LAO render and stamp', async () => {
    const sb = makeSandbox({ provider: providerPayload(), realie: realiePayload(BEST3) });
    await vm.runInContext('runPanelComps()', sb);
    const g = sb.state.panelComps;
    assert.strictEqual(g.status, 'ok');
    assert.strictEqual(g.best.length, 3);
    assert.strictEqual(g.arv, 110000, 'ARV must be the mean of the best 3 (100k+110k+120k)/3');
    assert.strictEqual(g.tier, 0.70, 'ARV under $120K = 70% tier');
    assert.strictEqual(g.mao, 77000, 'MAO = (110000 - 0) x 0.70');
    assert.strictEqual(g.lao, 53900, 'LAO = MAO x 0.70');
    assert.strictEqual(g.stamped, true, 'stamp must verify against state.selectedContact.pricing');
    assert.strictEqual(sb.__calls.savePanelFields, 1, 'savePanelFields must run exactly once');
    assert.deepStrictEqual(sb.state.selectedContact.pricing, { arv: '110000', mao: '77000', lao: '53900' });
    assert.ok(sb.__calls.fetch.some((u) => u.indexOf('realie-comps') !== -1), 'Realie never called');
    assert.ok(sb.__calls.fetch.some((u) => u.indexOf('data-api') !== -1), 'data provider never called');
    const out = vm.runInContext('panelCompsSection()', sb);
    assert.ok(out.indexOf('1004 Ward St') !== -1 && out.indexOf('510 Contentnea St') !== -1 && out.indexOf('1200 S East St') !== -1, 'best-3 addresses missing from panel');
    assert.ok(out.indexOf('$100,000') !== -1 && out.indexOf('$110,000') !== -1 && out.indexOf('$120,000') !== -1, 'comp prices missing from panel');
    assert.ok(out.indexOf('sold Jan 5, 2026') !== -1, 'sold date / why line missing');
    assert.ok(out.indexOf('0.42 mi') !== -1 && out.indexOf('3bd/2ba') !== -1, 'why line (distance/beds/baths) missing');
    assert.ok(out.indexOf('$77,000') !== -1 && out.indexOf('$53,900') !== -1, 'MAO/LAO missing from panel');
    assert.ok(out.indexOf('Saved to contact') !== -1, 'stamped note missing');
    assert.ok(out.indexOf('Realie') !== -1, 'source line missing');
  });

  await check('repairs input recomputes MAO/LAO in place and marks unsaved', async () => {
    const sb = makeSandbox({ provider: providerPayload(), realie: realiePayload(BEST3) });
    await vm.runInContext('runPanelComps()', sb);
    assert.strictEqual(sb.state.panelComps.status, 'ok');
    vm.runInContext("panelCompsRepairsChanged('20000')", sb);
    const g = sb.state.panelComps;
    assert.strictEqual(g.mao, 63000, 'MAO = (110000 - 20000) x 0.70');
    assert.strictEqual(g.lao, 44100, 'LAO = MAO x 0.70');
    assert.strictEqual(g.stamped, false, 'edited numbers must be unsaved until Save fields');
    assert.strictEqual(sb.__els.pMao.value, '63000', 'panel MAO input not updated');
    assert.strictEqual(sb.__els.pLao.value, '44100', 'panel LAO input not updated');
    assert.strictEqual(sb.__els.panelCompsMao.textContent, '$63,000', 'block MAO not updated in place');
    assert.ok(sb.__els.panelCompsSaveNote.textContent.indexOf('Unsaved') !== -1, 'unsaved note missing');
  });

  await check('thin comps (2 of 3) withhold MAO/LAO and never stamp', async () => {
    /* Realie returns only 2 best, so the engine falls through to the
       provider set (same as the Comps tab) — the provider's 2 rows
       are the thin set. */
    const thinProvider = providerPayload({ providerBest: [
      compRow('900 S East St, Indianapolis, IN', 100000, '2026-01-05', 0.4, 3, 2, 1300),
      compRow('910 S East St, Indianapolis, IN', 110000, '2025-12-18', 0.5, 3, 1, 1150),
    ] });
    const sb = makeSandbox({ provider: thinProvider, realie: realiePayload(BEST3.slice(0, 2)) });
    await vm.runInContext('runPanelComps()', sb);
    const g = sb.state.panelComps;
    assert.strictEqual(g.status, 'thin');
    assert.strictEqual(g.arv, 105000, 'thin ARV is the mean of the 2 found, screen only');
    assert.strictEqual(g.mao, null, 'MAO must be withheld on thin comps');
    assert.strictEqual(g.lao, null, 'LAO must be withheld on thin comps');
    assert.strictEqual(sb.__calls.savePanelFields, 0, 'thin run must not stamp the contact');
    assert.deepStrictEqual(sb.state.selectedContact.pricing, {}, 'pricing must be untouched on thin comps');
    const out = vm.runInContext('panelCompsSection()', sb);
    assert.ok(out.indexOf('THIN COMPS') !== -1, 'thin warning missing');
    assert.ok(out.indexOf('MAO/LAO withheld') !== -1, 'withheld copy missing');
    assert.ok(out.indexOf('screen only') !== -1, 'screen-only ARV copy missing');
    assert.ok(out.indexOf('$77,000') === -1 && out.indexOf('$53,900') === -1, 'MAO/LAO numbers leaked into the panel on thin comps');
  });

  await check('listed with a realtor passes immediately: no MAO/LAO, no stamp', async () => {
    const sb = makeSandbox({ provider: providerPayload({ listingStatus: 'active', onMarket: true }), realie: realiePayload(BEST3) });
    await vm.runInContext('runPanelComps()', sb);
    const g = sb.state.panelComps;
    assert.strictEqual(g.status, 'listed');
    assert.strictEqual(g.mao, null);
    assert.strictEqual(g.lao, null);
    assert.strictEqual(sb.__calls.savePanelFields, 0, 'listed pass must not stamp the contact');
    assert.deepStrictEqual(sb.state.selectedContact.pricing, {}, 'pricing must be untouched on a listed pass');
    const out = vm.runInContext('panelCompsSection()', sb);
    assert.ok(out.indexOf('PASS') !== -1, 'PASS copy missing');
    assert.ok(out.indexOf('No MAO, no LAO, no offer') !== -1, 'pass copy missing');
    assert.ok(out.indexOf('reference only') !== -1, 'comps must be marked reference only on a pass');
  });

  await check('no record says so plainly with no numbers', async () => {
    const sb = makeSandbox({ provider: { matched: false }, realie: { matched: false, error: 'not_found' } });
    await vm.runInContext('runPanelComps()', sb);
    const g = sb.state.panelComps;
    assert.strictEqual(g.status, 'norecord');
    assert.strictEqual(g.arv, null);
    assert.strictEqual(g.mao, null);
    assert.strictEqual(g.lao, null);
    assert.strictEqual(sb.__calls.savePanelFields, 0);
    const out = vm.runInContext('panelCompsSection()', sb);
    assert.ok(out.indexOf('No ownership records found') !== -1, 'no-record copy missing');
    assert.ok(!/\$\d/.test(out.replace('No ownership records found for this address', '')), 'a dollar number leaked into the no-record panel');
  });

  await check('unknown listing status warns and proceeds (Realie-only win)', async () => {
    const sb = makeSandbox({ provider: { matched: false }, realie: realiePayload(BEST3) });
    await vm.runInContext('runPanelComps()', sb);
    const g = sb.state.panelComps;
    assert.strictEqual(g.status, 'ok', 'unknown listing status must not block the run');
    assert.strictEqual(g.arv, 110000);
    assert.ok(g.listingNote.indexOf('not checked') !== -1, 'listing-not-checked warning missing');
    assert.strictEqual(sb.__calls.savePanelFields, 1);
    const out = vm.runInContext('panelCompsSection()', sb);
    assert.ok(out.indexOf('Listing status not checked') !== -1, 'listing warning not rendered');
  });

  await check('fetch failure says so plainly with no numbers and no stamp', async () => {
    const sb = makeSandbox({ failAll: true });
    await vm.runInContext('runPanelComps()', sb);
    const g = sb.state.panelComps;
    assert.strictEqual(g.status, 'error');
    assert.strictEqual(g.arv, null);
    assert.strictEqual(sb.__calls.savePanelFields, 0);
    const out = vm.runInContext('panelCompsSection()', sb);
    assert.ok(out.indexOf('unavailable right now') !== -1, 'error copy missing');
  });

  await check('no property address never calls the feed', async () => {
    const sb = makeSandbox({ contact: { address1: '', city: 'Indianapolis', state: 'IN' } });
    await vm.runInContext('runPanelComps()', sb);
    const g = sb.state.panelComps;
    assert.strictEqual(g.status, 'noaddr');
    assert.strictEqual(sb.__calls.fetch.length, 0, 'feed must not be called without an address');
    assert.strictEqual(sb.__calls.savePanelFields, 0);
  });

  await check('result survives a re-render (lives in state, not just the DOM)', async () => {
    const sb = makeSandbox({ provider: providerPayload(), realie: realiePayload(BEST3) });
    await vm.runInContext('runPanelComps()', sb);
    const before = vm.runInContext('panelCompsSection()', sb);
    vm.runInContext('renderContactPanel()', sb);
    const after = vm.runInContext('panelCompsSection()', sb);
    assert.ok(after.indexOf('$110,000') !== -1 && after.indexOf('$77,000') !== -1, 'result lost across a re-render');
    assert.strictEqual(after, before, 're-render must be byte-identical');
  });

  await check('thread switch mid-run abandons the stamp', async () => {
    const sb = makeSandbox({ provider: providerPayload(), realie: realiePayload(BEST3) });
    const p = vm.runInContext('runPanelComps()', sb);
    sb.state.selectedThread = { phone: '9990001111' };
    await p;
    assert.strictEqual(sb.__calls.savePanelFields, 0, 'a run must never stamp after the thread changed');
    assert.notStrictEqual(sb.state.panelComps.status, 'ok', 'stale result must not land on the new thread');
  });

  await check('ZIP on the record reaches both endpoints: 306 Tyson St returns the tab best-3 + ARV', async () => {
    /* Dec 2, 2026 — the live 306 Tyson St miss: the panel sent
       "306 Tyson St, Greenville, NC" (no ZIP), Realie 400'd
       STATE_REQUIRED, and the panel reported "No verified sales
       found" while the Comps tab (ZIP'd address) got best-3, ARV
       $85,500. The provider leg mirrors production: subject matched,
       zero usable comps. The stubbed Realie best-3 averages exactly
       $85,500 — the ARV is computed from the comps, never hardcoded.
       MAO/LAO follow panelCompsMath at the 70% tier with repairs $0:
       the tab's $38,000/$27,000 MAO/LAO reflect its own ~$31K repairs
       entry, so the panel's zero-repairs values are $59,850/$41,895 —
       the ARV and the best-3 are what must match the tab exactly. */
    const tysonBest = [
      compRow('305 Tyson St, Greenville, NC', 82000, '2026-01-08', 0.3, 3, 2, 1250),
      compRow('1205 Fleming St, Greenville, NC', 85500, '2025-12-12', 0.6, 3, 2, 1300),
      compRow('400 Tyson St, Greenville, NC', 89000, '2025-11-20', 0.4, 3, 1, 1180),
    ];
    const sb = makeSandbox({
      contact: { name: 'Christiana Alston', address1: '306 Tyson St', city: 'Greenville', state: 'NC', zip: '27834', market: 'Carolina', phone: '2525550148' },
      provider: providerPayload({ providerBest: [] }),
      realie: realiePayload(tysonBest),
    });
    await vm.runInContext('runPanelComps()', sb);
    const g = sb.state.panelComps;
    const dataUrl = sb.__calls.fetch.find((u) => u.indexOf('data-api') !== -1);
    const realieUrl = sb.__calls.fetch.find((u) => u.indexOf('realie-comps') !== -1);
    assert.ok(dataUrl && dataUrl.indexOf('27834') !== -1, 'data-api request missing the ZIP: ' + dataUrl);
    assert.ok(realieUrl && realieUrl.indexOf('27834') !== -1, 'Realie request missing the ZIP: ' + realieUrl);
    assert.ok(realieUrl.indexOf('306%20Tyson%20St') !== -1 && realieUrl.indexOf('NC%2027834') !== -1, 'Realie request is not the tab-identical ZIP\'d address: ' + realieUrl);
    assert.strictEqual(g.status, 'ok');
    assert.strictEqual(g.best.length, 3);
    assert.strictEqual(g.arv, 85500, 'ARV must be the mean of the stubbed best-3, the tab figure');
    assert.strictEqual(g.tier, 0.70, 'ARV under $120K = 70% tier');
    assert.strictEqual(g.mao, 59850, 'MAO = (85500 - 0) x 0.70');
    assert.strictEqual(g.lao, 41895, 'LAO = MAO x 0.70');
    assert.strictEqual(g.stamped, true, 'stamp must verify against state.selectedContact.pricing');
    assert.strictEqual(sb.__calls.savePanelFields, 1, 'savePanelFields must run exactly once');
    assert.deepStrictEqual(sb.state.selectedContact.pricing, { arv: '85500', mao: '59850', lao: '41895' });
    const out = vm.runInContext('panelCompsSection()', sb);
    assert.ok(out.indexOf('306 Tyson St, Greenville, NC 27834') !== -1, 'panel does not show the ZIP\'d address');
    assert.ok(out.indexOf('$85,500') !== -1, 'ARV missing from panel');
    assert.ok(out.indexOf('305 Tyson St') !== -1 && out.indexOf('1205 Fleming St') !== -1 && out.indexOf('400 Tyson St') !== -1, 'best-3 addresses missing from panel');
  });

  await check('Realie 400 STATE_REQUIRED surfaces as an address problem, never "No verified sales found"', async () => {
    /* The pre-fix swallow: a 400 left realieAnswered false and the run
       fell through to "No verified sales found" — a deterministic bad
       input presenting as a thin feed. Production shape again: the
       provider matched the subject but returned zero usable comps. */
    const sb = makeSandbox({
      provider: providerPayload({ providerBest: [] }),
      realieStatus: 400,
      realieBody: { error: 'bad_input', code: 'STATE_REQUIRED', suggestion: 'Include the 2-letter state in the address.' },
    });
    await vm.runInContext('runPanelComps()', sb);
    const g = sb.state.panelComps;
    assert.strictEqual(g.status, 'error');
    assert.ok(g.message.indexOf('missing the ZIP/state') !== -1, 'message must name the missing ZIP/state: ' + g.message);
    assert.strictEqual(g.arv, null, 'no ARV on a bad-input refusal');
    assert.strictEqual(g.mao, null);
    assert.strictEqual(g.lao, null);
    assert.strictEqual(sb.__calls.savePanelFields, 0, 'a bad-input refusal must never stamp');
    assert.deepStrictEqual(sb.state.selectedContact.pricing, {}, 'pricing must be untouched on a bad-input refusal');
    const out = vm.runInContext('panelCompsSection()', sb);
    assert.ok(out.indexOf('No verified sales found') === -1, 'bad input presented as a thin feed');
    assert.ok(out.indexOf('missing the ZIP/state') !== -1, 'address-incomplete copy missing from panel');
    assert.ok(!/\$\d/.test(out), 'a dollar number leaked into the bad-input panel');
  });

  await check('resolvedThreadContact carries the ZIP from the contact record', async () => {
    /* The real page function (not the sandbox stub): the ZIP comes
       from the record the panel already reads — HL postalCode first,
       then the enrollment record, then the thread. Never invented. */
    const sb = {
      state: {
        selectedThread: { address1: '306 Tyson St', city: 'Greenville', state: 'NC' },
        selectedContact: { postalCode: '27834' },
        selectedHlContact: null,
      },
      console,
    };
    vm.createContext(sb);
    vm.runInContext(extractFn(script, 'threadAddressFromMessages') + '\nthis.threadAddressFromMessages = threadAddressFromMessages;', sb);
    vm.runInContext(extractFn(script, 'resolvedThreadContact') + '\nthis.resolvedThreadContact = resolvedThreadContact;', sb);
    assert.ok(script.indexOf('function panelCompsAddress(') !== -1, 'panelCompsAddress missing from page script (pre-ZIP-fix file)');
    vm.runInContext(extractFn(script, 'panelCompsAddress') + '\nthis.panelCompsAddress = panelCompsAddress;', sb);
    let rc = vm.runInContext('resolvedThreadContact()', sb);
    assert.strictEqual(rc.zip, '27834', 'zip must come from the enrollment record postalCode');
    assert.strictEqual(rc.address1, '306 Tyson St');
    sb.state.selectedHlContact = { postalCode: '27835' };
    rc = vm.runInContext('resolvedThreadContact()', sb);
    assert.strictEqual(rc.zip, '27835', 'HL postalCode must win when present');
    sb.state.selectedHlContact = null;
    sb.state.selectedContact = {};
    rc = vm.runInContext('resolvedThreadContact()', sb);
    assert.strictEqual(rc.zip, '', 'no ZIP on the record must stay empty, never invented');
    assert.ok(script.indexOf('panelCompsAddress(rc)') !== -1, 'panel does not build comps addresses through panelCompsAddress');
    const addr = vm.runInContext("panelCompsAddress({ address1: '306 Tyson St', city: 'Greenville', state: 'NC', zip: '27834' })", sb);
    assert.strictEqual(addr, '306 Tyson St, Greenville, NC 27834', 'comps address must be the tab-identical ZIP\'d string');
  });

  await check('offer tiers + why-line match the Comps tab table', async () => {
    const sb = makeSandbox();
    const math = (arv, rep) => vm.runInContext('panelCompsMath(' + arv + ', ' + rep + ')', sb);
    assert.strictEqual(math(100000, 0).tier, 0.70);
    assert.strictEqual(math(150000, 0).tier, 0.80);
    assert.strictEqual(math(250000, 0).tier, 0.815);
    assert.strictEqual(math(350000, 0).tier, 0.829);
    assert.strictEqual(math(500000, 0).tier, 0.849);
    assert.strictEqual(math(200000, 30000).mao, 136000);
    assert.strictEqual(math(200000, 30000).lao, 95200);
    const reason = vm.runInContext("panelCompsReason({address:'x', amount:1, date:'2026-01-05', distance:0.42, beds:3, baths:2, sqft:1200})", sb);
    assert.strictEqual(reason, '0.42 mi · 3bd/2ba · 1,200 sqft · sold Jan 5, 2026');
    const listing = (subj) => vm.runInContext('panelCompsListing(' + JSON.stringify(subj) + ')', sb);
    assert.strictEqual(listing({ listingStatus: 'active' }).pass, true);
    assert.strictEqual(listing({ listingStatus: 'pending' }).pass, true);
    assert.strictEqual(listing({ listingStatus: 'sold' }).pass, true);
    assert.strictEqual(listing({ listingStatus: 'expired' }).pass, false);
    assert.strictEqual(listing({ listingStatus: 'withdrawn' }).pass, false);
    assert.strictEqual(listing({ listingStatus: 'not-listed' }).pass, false);
    assert.strictEqual(listing({ onMarket: true }).pass, true);
    assert.strictEqual(listing({}).pass, false);
  });

  await check('existing panel pieces untouched', async () => {
    /* The four AI Assist buttons, the panel fields, the save path, the
       dialer pod and the openrouter delegation must all still be
       exactly as they were — the button touches nothing else. */
    assert.ok(script.indexOf('data-openrouter-action="summarize"') !== -1, 'Summarize button gone');
    assert.ok(script.indexOf('data-openrouter-action="draft"') !== -1, 'Draft follow-up button gone');
    assert.ok(script.indexOf('data-openrouter-action="check"') !== -1, 'Check deal button gone');
    assert.ok(script.indexOf('data-openrouter-action="loi"') !== -1, 'Draft LOI button gone');
    assert.ok(script.indexOf("panelField('pArv', 'ARV', p.arv)") !== -1, 'ARV field gone');
    assert.ok(script.indexOf("panelField('pMao', 'MAO', p.mao)") !== -1, 'MAO field gone');
    assert.ok(script.indexOf("panelField('pLao', 'LAO', p.lao)") !== -1, 'LAO field gone');
    assert.ok(script.indexOf("panelField('pApn', 'APN', c.apn)") !== -1, 'APN field gone');
    assert.ok(script.indexOf("panelField('pLegal', 'Legal Description', legal)") !== -1, 'legal description field gone');
    assert.ok(script.indexOf('function savePanelFields()') !== -1, 'savePanelFields gone');
    assert.ok(script.indexOf("pricing: { arv: v('pArv'), mao: v('pMao'), lao: v('pLao') }") !== -1, 'pricing stamp shape changed');
    assert.ok(script.indexOf('id="dialKeypadWrap"') !== -1 || script.indexOf('dialKeypadWrap') !== -1, 'dialer pod gone');
    assert.ok(script.indexOf("ev.target.closest('[data-openrouter-action]')") !== -1, 'openrouter click delegation gone');
    assert.ok(script.indexOf("ev.target.closest('[data-panel-comps]')") !== -1, 'panel-comps click delegation missing');
    assert.ok(script.indexOf("ev.target.closest('[data-panel-comps-field]')") !== -1, 'repairs input delegation missing');
    assert.strictEqual((html.match(/data-panel-comps/g) || []).length >= 2, true, 'panel-comps hooks missing from markup');
  });

  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  if (failed) {
    console.log('failures:\n' + failures.map((f) => ' - ' + f).join('\n'));
    process.exit(1);
  }
})();
