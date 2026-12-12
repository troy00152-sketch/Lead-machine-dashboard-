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
 * Covers what is testable without the live page: vm-sandbox runs of
 * the comps functions with stubbed fetch (Realie + data provider),
 * stubbed savePanelFields (records the stamp the real one performs),
 * and source pins for the button placement + existing panel pieces.
 * The live proof (button on a real thread, real comps, stamped values
 * visible in the panel) still has to be seen on the real page after
 * deploy — this suite only proves the code cannot re-introduce the
 * break.
 *
 * Falsification discipline: every check below FAILS on the pre-fix
 * file (the PR #147 base at conversations-messages-room-dec2/fixed/)
 * and PASSES after the fix. A check that cannot fail with its fix
 * disabled proves nothing.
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
  'panelCompsFmtDate', 'panelCompsReason', 'panelCompsListing', 'panelCompsMergeListing',
  'panelCompsBestRows', 'panelCompsResultHtml', 'panelCompsSection',
  'panelCompsRepairsChanged', 'runPanelComps', 'esc',
  // Dec 3, 2026 — HL 429 round: panelCompsSection() calls
  // panelCompsAddress(), which was never in this list, so 4 checks
  // failed pre-existing with "panelCompsAddress is not defined".
  // Pure helper (joins address parts), no deps.
  'panelCompsAddress',
  // Dec 5, 2026 — 303 Elizabeth St: runPanelComps calls
  // rankCompCandidates() (subject-aware winner ranking); without it the
  // vm sandbox throws ReferenceError and every run returns 'error'.
  'rankCompCandidates',
  // Dec 8, 2026 — 825 18th Pl SW: runPanelComps calls
  // panelThinSubjectMessage() for a found subject with 0 verified
  // exact matches; without it the sandbox throws ReferenceError.
  'panelThinSubjectMessage',
  // Dec 8, 2026 ~9:47 PM — all comparable sales, starred exact three.
  'panelAllSalesRows', 'panelContextSales', 'panelCompsAllRows',
  // Dec 9/10 — lot auto-detect + close-match label helpers.
  'panelCompsIsLot', 'panelCompsLotBanner',
  // Dec 9, 2026 — frontier strip in-thread (PR #168 live-check miss:
  // strip only rendered post-run; now pre-run too, from contact pricing).
  'panelFrontierStrip', 'panelFrontierLoad',
  // Dec 11, 2026 — Gemini second read + dedicated parallel listing
  // check: panelCompsResultHtml renders panelGeminiHtml, which renders
  // panelGeminiListingHtml; without them the sandbox throws.
  'panelGeminiListingHtml', 'panelGeminiHtml',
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
  const calls = { fetch: [], savePanelFields: 0, renderContactPanel: 0, toast: [], listing: [] };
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
    /* Dec 10, 2026 — 3122 Ruckle St: listing feed stub.
       scenario.listingFeed: mapped feed object | null (feed failed /
       not loaded) | 'throw'. Default null = fail-open old behavior. */
    window: scenario.noListingInsights ? {} : {
      ListingInsights: {
        fetchListingInsights: async function (addr) {
          calls.listing.push(addr);
          if (scenario.listingFeed === 'throw') throw new Error('rentcast down');
          return scenario.listingFeed === undefined ? null : scenario.listingFeed;
        },
      },
    },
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
  COMPS_FNS.forEach(function (name) {
    const fn = extractFn(script, name);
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
  const best = (opts.providerBest || [compRow('900 S East St, Indianapolis, IN', 95000, '2026-01-05', 0.4, 3, 2, 1300)]);
  return {
    matched: true,
    property: Object.assign({
      apn: '49-05-17-110-001.000-101', legalDescription: 'LOT 1', owner: 'EAST ST APOSTOLIC CHURCH',
      beds: 3, baths: 2, sqft: 1400, yearBuilt: 1960, propertyType: 'single_family',
      listingStatus: opts.listingStatus || 'not-listed', onMarket: !!opts.onMarket,
    }, opts.property || {}),
    comps: {
      best, excluded: [],
      /* Dec 5, 2026 — 303 Elizabeth St: the panel ranks by VERIFIED
         exact matches, so fixtures must carry the bedBathMatch block
         the real engines return (matched = exact 3bd/2ba rows in best). */
      bedBathMatch: bbMatch(best, 3, 2),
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
      bedBathMatch: bbMatch(best, 3, 2),
    },
    tokensSpent: 2,
  };
}
/* The engines' bedBathMatch block, computed honestly from the fixture
   rows: matched counts only the rows that survived the exact bed/bath
   screen for the 3bd/2ba subject. A fixture without this block is the
   pre-screen shape — the ranking correctly treats it as unscreened. */
function bbMatch(best, beds, baths) {
  const matched = best.filter((c) => c.beds === beds && c.baths === baths).length;
  return {
    subjectBeds: beds, subjectBaths: baths, matched: matched, required: 3,
    shortfall: matched < 3, skipped: null,
    message: matched < 3
      ? 'Only ' + matched + ' verified ' + beds + 'bd/' + baths + 'ba match' + (matched === 1 ? '' : 'es') + ' — need 3 exact matches for MAO/LAO (no bigger-house substitutes)'
      : null,
  };
}
const BEST3 = [
  compRow('1004 Ward St, Indianapolis, IN', 100000, '2026-01-05', 0.42, 3, 2, 1200),
  compRow('510 Contentnea St, Indianapolis, IN', 110000, '2025-12-18', 0.55, 3, 2, 1150),
  compRow('1200 S East St, Indianapolis, IN', 120000, '2025-11-30', 0.31, 3, 2, 1500),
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
    assert.strictEqual(g.repairs, 30000, 'repairs default $30,000 (Troy, Dec 5) — never $0');
    assert.strictEqual(g.mao, 56000, 'MAO = (110000 - 30000) x 0.70');
    assert.strictEqual(g.lao, 39200, 'LAO = MAO x 0.70');
    assert.strictEqual(g.stamped, true, 'stamp must verify against state.selectedContact.pricing');
    assert.strictEqual(sb.__calls.savePanelFields, 1, 'savePanelFields must run exactly once');
    assert.deepStrictEqual(sb.state.selectedContact.pricing, { arv: '110000', mao: '56000', lao: '39200' });
    assert.ok(sb.__calls.fetch.some((u) => u.indexOf('realie-comps') !== -1), 'Realie never called');
    assert.ok(sb.__calls.fetch.some((u) => u.indexOf('data-api') !== -1), 'data provider never called');
    const out = vm.runInContext('panelCompsSection()', sb);
    assert.ok(out.indexOf('1004 Ward St') !== -1 && out.indexOf('510 Contentnea St') !== -1 && out.indexOf('1200 S East St') !== -1, 'best-3 addresses missing from panel');
    assert.ok(out.indexOf('$100,000') !== -1 && out.indexOf('$110,000') !== -1 && out.indexOf('$120,000') !== -1, 'comp prices missing from panel');
    assert.ok(out.indexOf('sold Jan 5, 2026') !== -1, 'sold date / why line missing');
    assert.ok(out.indexOf('0.42 mi') !== -1 && out.indexOf('3bd/2ba') !== -1, 'why line (distance/beds/baths) missing');
    assert.ok(out.indexOf('$56,000') !== -1 && out.indexOf('$39,200') !== -1, 'MAO/LAO missing from panel');
    assert.ok(out.indexOf('value="30000"') !== -1, 'repairs input must show the $30,000 default');
    assert.ok(out.indexOf('Saved to contact') !== -1, 'stamped note missing');
    assert.ok(out.indexOf('Realie') !== -1, 'source line missing');
  });

  await check('repairs default $30,000: fresh panel, blank means $30K, explicit 0 means $0', async () => {
    const sb = makeSandbox();
    const fresh = vm.runInContext('freshPanelComps()', sb);
    assert.strictEqual(fresh.repairs, 30000, 'fresh panel repairs must default to 30000');
    const sb2 = makeSandbox({ provider: providerPayload(), realie: realiePayload(BEST3) });
    await vm.runInContext('runPanelComps()', sb2);
    assert.strictEqual(sb2.state.panelComps.repairs, 30000, 'a run prices off $30,000');
    /* Blank the field: the math falls back to $30,000, never $0. */
    vm.runInContext("panelCompsRepairsChanged('')", sb2);
    assert.strictEqual(sb2.state.panelComps.repairs, 30000, 'blank repairs must mean $30,000');
    assert.strictEqual(sb2.state.panelComps.mao, 56000, 'MAO = (110000 - 30000) x 0.70 on blank');
    /* Explicit 0 is Troy's override and still means $0. */
    vm.runInContext("panelCompsRepairsChanged('0')", sb2);
    assert.strictEqual(sb2.state.panelComps.repairs, 0, 'explicit 0 must stay 0');
    assert.strictEqual(sb2.state.panelComps.mao, 77000, 'MAO = (110000 - 0) x 0.70 on explicit 0');
    /* 6418 5th Ct S (Dec 5): ARV $333,600 at the 82.9% tier off $30K
       repairs — MAO $251,684, LAO $176,179 (not the $276,554 / $193,588
       the $0-repairs screen showed). */
    const m = vm.runInContext('panelCompsMath(333600, 30000)', sb2);
    assert.strictEqual(m.tier, 0.829, 'ARV $333,600 = 82.9% tier');
    assert.strictEqual(m.mao, 251684, 'MAO = (333600 - 30000) x 0.829');
    assert.strictEqual(m.lao, 176179, 'LAO = MAO x 0.70');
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
    /* Realie returns only 2 best — both verified exact for the 3bd/2ba
       subject, so it wins the ranking over the provider's 1-exact set;
       the 2-row set is thin either way (same $105,000 mean). */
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
    assert.ok(out.indexOf('$77,000') === -1 && out.indexOf('$53,900') === -1 && out.indexOf('$56,000') === -1 && out.indexOf('$39,200') === -1, 'MAO/LAO numbers leaked into the panel on thin comps');
  });

  await check('listed with a realtor passes immediately: reference numbers only, no stamp/offer', async () => {
    const sb = makeSandbox({ provider: providerPayload({ listingStatus: 'active', onMarket: true }), realie: realiePayload(BEST3) });
    await vm.runInContext('runPanelComps()', sb);
    const g = sb.state.panelComps;
    assert.strictEqual(g.status, 'listed');
    assert.ok(g.mao > 0 && g.lao > 0, 'reference MAO/LAO shown (Dec 10 Ruckle), never stamped');
    assert.strictEqual(sb.__calls.savePanelFields, 0, 'listed pass must not stamp the contact');
    assert.deepStrictEqual(sb.state.selectedContact.pricing, {}, 'pricing must be untouched on a listed pass');
    const out = vm.runInContext('panelCompsSection()', sb);
    assert.ok(out.indexOf('PASS') !== -1, 'PASS copy missing');
    assert.ok(out.indexOf('Listed-first: no offer') !== -1, 'pass copy missing');
    assert.ok(out.indexOf('MAO (reference)') !== -1 && out.indexOf('not stamped') !== -1, 'reference-only copy missing');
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
    assert.ok(after.indexOf('$110,000') !== -1 && after.indexOf('$56,000') !== -1, 'result lost across a re-render');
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
       MAO/LAO follow panelCompsMath at the 70% tier with the $30,000
       repairs default (Troy, Dec 5): (85500-30000) x 0.70 = $38,850,
       LAO $27,195. The ARV and best-3 match the tab exactly. */
    const tysonBest = [
      compRow('305 Tyson St, Greenville, NC', 82000, '2026-01-08', 0.3, 3, 2, 1250),
      compRow('1205 Fleming St, Greenville, NC', 85500, '2025-12-12', 0.6, 3, 2, 1300),
      compRow('400 Tyson St, Greenville, NC', 89000, '2025-11-20', 0.4, 3, 2, 1180),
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
    assert.strictEqual(g.mao, 38850, 'MAO = (85500 - 30000) x 0.70');
    assert.strictEqual(g.lao, 27195, 'LAO = MAO x 0.70');
    assert.strictEqual(g.stamped, true, 'stamp must verify against state.selectedContact.pricing');
    assert.strictEqual(sb.__calls.savePanelFields, 1, 'savePanelFields must run exactly once');
    assert.deepStrictEqual(sb.state.selectedContact.pricing, { arv: '85500', mao: '38850', lao: '27195' });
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

  await check('frontier strip + Sam ladder visible PRE-RUN, honest empty state', async () => {
    const sb = makeSandbox();
    const out = vm.runInContext('panelCompsSection()', sb);
    assert.ok(out.indexOf('id="panelFrontierStrip"') !== -1, 'frontier strip missing pre-run');
    assert.ok(out.indexOf('Buyer Liquidity') !== -1 && out.indexOf('Deed-Watch') !== -1 && out.indexOf('Title Pre-Clearance') !== -1, 'frontier title missing pre-run');
    assert.ok(out.indexOf('Sam ladder: no ARV/MAO/LAO on this contact yet') !== -1, 'honest empty ladder state missing');
    assert.ok(out.indexOf('Load frontier signals for this ZIP') !== -1, 'frontier load button missing pre-run');
    assert.strictEqual((out.match(/id="panelFrontierStrip"/g) || []).length, 1, 'strip must render exactly once');
  });

  await check('frontier strip pre-run populates Sam ladder from contact ARV/MAO/LAO', async () => {
    const sb = makeSandbox();
    sb.state.selectedContact.pricing = { arv: '61807', mao: '22265', lao: '15585' };
    const out = vm.runInContext('panelCompsSection()', sb);
    assert.ok(out.indexOf('Sam ladder (ARV $61,807)') !== -1, 'ladder ARV from contact missing');
    assert.ok(out.indexOf('open <b>$15,585</b>') !== -1, 'ladder open (LAO) missing');
    assert.ok(out.indexOf('ceiling <b>$22,265</b>') !== -1, 'ladder ceiling (MAO) missing');
    assert.ok(out.indexOf('No exploding offer') !== -1, 'no-exploding rule missing from ladder');
  });

  await check('frontier strip after ok run: single strip, ladder from run numbers', async () => {
    const sb = makeSandbox({ provider: providerPayload(), realie: realiePayload(BEST3) });
    await vm.runInContext('runPanelComps()', sb);
    const out = vm.runInContext('panelCompsSection()', sb);
    assert.strictEqual((out.match(/id="panelFrontierStrip"/g) || []).length, 1, 'strip duplicated after run');
    assert.strictEqual((out.match(/id="panelFrontierBox"/g) || []).length, 1, 'frontier box id duplicated after run');
    assert.ok(out.indexOf('open <b>$39,200</b>') !== -1 && out.indexOf('ceiling <b>$56,000</b>') !== -1, 'ladder not populated from run MAO/LAO');
  });

  await check('frontier ladder withheld on listed PASS, strip still visible', async () => {
    const sb = makeSandbox({ provider: providerPayload({ listingStatus: 'active', onMarket: true }), realie: realiePayload(BEST3) });
    sb.state.selectedContact.pricing = { arv: '61807', mao: '22265', lao: '15585' };
    await vm.runInContext('runPanelComps()', sb);
    assert.strictEqual(sb.state.panelComps.status, 'listed');
    const out = vm.runInContext('panelCompsSection()', sb);
    assert.ok(out.indexOf('id="panelFrontierStrip"') !== -1, 'strip missing on listed PASS');
    assert.ok(out.indexOf('Sam ladder withheld') !== -1, 'ladder must be withheld on listed PASS');
    assert.ok(out.indexOf('open <b>$15,585</b>') === -1, 'stale contact ladder must not show on listed PASS');
  });


  await check('listing-insights.js loaded in conversations.html (same relative path as index.html)', async () => {
    assert.ok(html.indexOf('<script src="assets/listing-insights.js"></script>') !== -1,
      'conversations.html does not load assets/listing-insights.js');
  });

  await check('Ruckle: feed ACTIVE beats empty provider status — LISTED PASS, price/MLS shown, no stamp', async () => {
    /* 3122 Ruckle St live Dec 10: listed $170K MLS #22136348, provider
       subject listingStatus empty. Pre-fix this rendered + SAVED
       MAO/LAO; the Comps tab PASSed via the listing feed. */
    const sb = makeSandbox({
      contact: { name: 'Ruckle Seller', address1: '3122 Ruckle St', city: 'Indianapolis', state: 'IN', zip: '46205' },
      provider: providerPayload({ property: { listingStatus: '', onMarket: false, beds: 2, baths: 1, sqft: 1135 } }),
      realie: (function () {
        const best = [
          compRow('3100 Ruckle St, Indianapolis, IN', 160000, '2026-01-05', 0.3, 2, 1, 1100),
          compRow('3110 Ruckle St, Indianapolis, IN', 167000, '2025-12-18', 0.4, 2, 1, 1150),
          compRow('3130 Ruckle St, Indianapolis, IN', 174000, '2025-11-30', 0.5, 2, 1, 1200),
        ];
        return { matched: true, property: { beds: 2, baths: 1, sqft: 1135 },
          comps: { best, excluded: [], confidence: 'LOW', bedBathMatch: bbMatch(best, 2, 1) } };
      })(),
      listingFeed: { status: 'active', price: 170000, mls: '22136348' },
    });
    await vm.runInContext('runPanelComps()', sb);
    const g = sb.state.panelComps;
    assert.strictEqual(sb.__calls.listing.length, 1, 'exactly one listing-feed call per Run comps click');
    assert.ok(sb.__calls.listing[0].indexOf('3122 Ruckle St') !== -1, 'feed asked for the panel address: ' + sb.__calls.listing[0]);
    assert.strictEqual(g.status, 'listed', 'feed ACTIVE must PASS, got ' + g.status);
    assert.strictEqual(g.listingStatus, 'active');
    assert.strictEqual(g.listingChecked, true);
    assert.strictEqual(g.listingPrice, 170000);
    assert.strictEqual(g.listingMls, '22136348');
    assert.ok(g.mao > 0 && g.lao > 0, 'reference numbers only on a PASS');
    assert.strictEqual(sb.__calls.savePanelFields, 0, 'listed PASS must never stamp MAO/LAO');
    assert.deepStrictEqual(sb.state.selectedContact.pricing, {}, 'pricing untouched on feed PASS');
    const out = vm.runInContext('panelCompsSection()', sb);
    assert.ok(out.indexOf('LISTED — PASS') !== -1, 'PASS banner missing');
    assert.ok(out.indexOf('$170,000') !== -1, 'list price missing from banner');
    assert.ok(out.indexOf('MLS #22136348') !== -1, 'MLS # missing from banner');
    assert.ok(out.indexOf('reference only') !== -1 && out.indexOf('not stamped') !== -1, 'reference-only copy missing');
    assert.ok(out.indexOf('Listing status not checked') === -1, 'stale not-checked note on a checked PASS');
  });

  await check('feed checked + not listed: numbers run, stamp, checked note (not "not checked")', async () => {
    const sb = makeSandbox({
      provider: providerPayload({ property: { listingStatus: '', onMarket: false } }),
      realie: realiePayload(BEST3),
      listingFeed: { status: '', checked: true, found: false },
    });
    await vm.runInContext('runPanelComps()', sb);
    const g = sb.state.panelComps;
    assert.strictEqual(g.status, 'ok');
    assert.strictEqual(g.listingStatus, 'not-listed');
    assert.strictEqual(g.listingChecked, true);
    assert.ok(/Listing checked — not listed/.test(g.listingNote), 'checked note missing: ' + g.listingNote);
    assert.strictEqual(sb.__calls.savePanelFields, 1, 'not-listed run stamps');
    assert.strictEqual(g.stamped, true);
    const out = vm.runInContext('panelCompsSection()', sb);
    assert.ok(out.indexOf('Listing checked — not listed') !== -1, 'checked note not rendered');
    assert.ok(out.indexOf('not checked') === -1, 'not-checked copy leaked after a checked feed');
  });

  await check('feed INACTIVE: proceeds with reason-unknown note, never PASS, never "clear"', async () => {
    const sb = makeSandbox({
      provider: providerPayload({ property: { listingStatus: '', onMarket: false } }),
      realie: realiePayload(BEST3),
      listingFeed: { status: 'inactive', price: 170000, mls: '22136348' },
    });
    await vm.runInContext('runPanelComps()', sb);
    const g = sb.state.panelComps;
    assert.strictEqual(g.status, 'ok', 'inactive is not a PASS');
    assert.strictEqual(g.listingStatus, 'inactive');
    assert.ok(/inactive, reason unknown \(confirm before offering\)/.test(g.listingNote), 'inactive note: ' + g.listingNote);
    assert.strictEqual(sb.__calls.savePanelFields, 1);
    const out = vm.runInContext('panelCompsSection()', sb);
    assert.ok(out.indexOf('reason unknown') !== -1, 'inactive warning not rendered');
  });

  await check('listing feed failure fails open: comps still run + stamp, not-checked note', async () => {
    for (const feed of ['throw', null]) {
      const sb = makeSandbox({
        provider: providerPayload({ property: { listingStatus: '', onMarket: false } }),
        realie: realiePayload(BEST3),
        listingFeed: feed,
      });
      await vm.runInContext('runPanelComps()', sb);
      const g = sb.state.panelComps;
      assert.strictEqual(g.status, 'ok', 'feed ' + feed + ' must not break comps');
      assert.strictEqual(g.arv, 110000);
      assert.ok(g.listingNote.indexOf('not checked') !== -1, 'fail-open keeps not-checked note');
      assert.strictEqual(sb.__calls.savePanelFields, 1);
    }
    /* ListingInsights not loaded at all: same fail-open. */
    const sb = makeSandbox({
      provider: providerPayload({ property: { listingStatus: '', onMarket: false } }),
      realie: realiePayload(BEST3),
      noListingInsights: true,
    });
    await vm.runInContext('runPanelComps()', sb);
    assert.strictEqual(sb.state.panelComps.status, 'ok');
    assert.ok(sb.state.panelComps.listingNote.indexOf('not checked') !== -1);
  });

  await check('provider PASS beats a not-listed feed read; feed PASS beats provider not-listed', async () => {
    let sb = makeSandbox({
      provider: providerPayload({ listingStatus: 'active', onMarket: true }),
      realie: realiePayload(BEST3),
      listingFeed: { status: '', checked: true, found: false },
    });
    await vm.runInContext('runPanelComps()', sb);
    assert.strictEqual(sb.state.panelComps.status, 'listed', 'provider PASS must stand');
    assert.strictEqual(sb.__calls.savePanelFields, 0);
    sb = makeSandbox({
      provider: providerPayload({ listingStatus: 'not-listed' }),
      realie: realiePayload(BEST3),
      listingFeed: { status: 'pending', price: 170000, mls: '22136348' },
    });
    await vm.runInContext('runPanelComps()', sb);
    const g = sb.state.panelComps;
    assert.strictEqual(g.status, 'listed', 'feed PENDING must beat stale provider not-listed');
    assert.ok(/Under contract/.test(g.message), 'pending reason: ' + g.message);
    assert.strictEqual(sb.__calls.savePanelFields, 0);
  });

  await check('feed PASS with no comp record still PASSes, no numbers, no stamp', async () => {
    const sb = makeSandbox({
      provider: { matched: false }, realie: { matched: false, error: 'not_found' },
      listingFeed: { status: 'active', price: 170000, mls: '22136348' },
    });
    await vm.runInContext('runPanelComps()', sb);
    const g = sb.state.panelComps;
    assert.strictEqual(g.status, 'listed');
    assert.strictEqual(g.arv, null);
    assert.strictEqual(sb.__calls.savePanelFields, 0);
    const out = vm.runInContext('panelCompsSection()', sb);
    assert.ok(out.indexOf('LISTED — PASS') !== -1 && out.indexOf('$170,000') !== -1, 'PASS banner/price missing');
  });

  await check('panelCompsMergeListing unit: sold/expired/unrecognized honesty', async () => {
    const sb = makeSandbox();
    const merge = (lg, feed) => vm.runInContext(
      'panelCompsMergeListing(' + JSON.stringify(lg) + ',' + JSON.stringify(feed) + ')', sb);
    assert.strictEqual(merge({ status: '', pass: false, reason: '' }, { status: 'sold' }).pass, true);
    const exp = merge({ status: '', pass: false, reason: '' }, { status: 'expired' });
    assert.strictEqual(exp.pass, false);
    assert.ok(/checked — expired, no live listing/.test(exp.note), exp.note);
    const unk = merge({ status: '', pass: false, reason: '' }, { status: 'weird', price: 5 });
    assert.strictEqual(unk.pass, false);
    assert.ok(/status unknown/.test(unk.note), unk.note);
    const none = merge({ status: 'not-listed', pass: false, reason: '' }, null);
    assert.strictEqual(none.note, '', 'provider not-listed + no feed keeps old quiet behavior');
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
