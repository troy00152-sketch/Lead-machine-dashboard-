#!/usr/bin/env node
/*
 * Comp thin-subject regression — Dec 8, 2026 ~9:41 PM ET (Troy, voice
 * + screenshot).
 *
 * Troy searched 825 18th Pl SW, Birmingham, AL 35211 on the Comps tab
 * and got the red "No property record found for this address — check
 * the address and ZIP" line. He said EVERY property does this.
 * Direct Realie lookup proved the house exists: 3bd/1.5ba, 988 sq ft,
 * built 1973, parcel 29-00-08-4-031-001.000, owner T & J REAL ESTATE
 * EQUITIES LLC; 10 sales returned, ZERO exact 3bd/1.5ba matches.
 *
 * Root cause: rankCompCandidates returns null when best is empty /
 * 0 verified exact; the data-api fallback is dead (credits 0 since
 * Dec 4); loadCompsForAddress then did `d = { matched:false }`,
 * discarding realieSubject (kept only for bed_bath_unknown), and the
 * !d.matched branch rendered renderCompSubjectCard(null, ...) — the
 * red no-record message. Same discard for realie-comps
 * insufficient_comps responses that still carry the property, and
 * the same bug in the Conversations in-thread Run Comps button
 * (runPanelComps -> status 'norecord' / "No ownership records
 * found" for a found house).
 *
 * Fix guarded here (both surfaces):
 *   1. Subject found + 0 verified exact -> subject card / facts line
 *      shown, plain shortfall message, MAO/LAO withheld, NO red
 *      no-record text, NO retry loop burning another lookup.
 *   2. Subject found + 1-2 verified exact -> thin gate, shortfall
 *      shown, MAO/LAO withheld (exact-match hard lock unchanged).
 *   3. Subject truly not found -> red no-record message still correct.
 *   4. Bed/bath unknown (Dec 10, 3122 Ruckle St) -> close-match
 *      fallback prices LOW, MAO/LOA shown, never withheld.
 *   5. insufficient_comps carrying property -> house found, not
 *      no-record.
 *   6. A non-empty set screened for a DIFFERENT bed/bath is stripped,
 *      never displayed as a bigger-house substitute.
 *
 * Fixtures only — zero live calls, zero credits. Helpers extracted
 * verbatim from index.html / conversations.html.
 *
 * Run: node comp-thin-subject-regression.js
 */
'use strict';

const fs = require('fs');
const path = require('path');

let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra ? ' — ' + extra : '')); }
}

const indexHtml = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
const convHtml = fs.readFileSync(path.join(__dirname, 'conversations.html'), 'utf8');
const indexScripts = [...indexHtml.matchAll(/<script(?![^>]*src=)[^>]*>([\s\S]*?)<\/script>/g)].map(m => m[1]).join('\n');
const convScripts = [...convHtml.matchAll(/<script(?![^>]*src=)[^>]*>([\s\S]*?)<\/script>/g)].map(m => m[1]).join('\n');

function extractFn(src, name) {
  let i = src.indexOf('function ' + name + '(');
  if (i < 0) return null;
  if (src.slice(Math.max(0, i - 6), i) === 'async ') i -= 6;
  let depth = 0, j = src.indexOf('{', i);
  const start = j;
  do { if (src[j] === '{') depth++; else if (src[j] === '}') depth--; j++; } while (depth > 0 && j < src.length);
  return src.slice(i, j);
}

function fakeDoc() {
  const els = {};
  function fakeEl() {
    return {
      value: '', textContent: '', innerHTML: '', disabled: false, style: {},
      classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
      setAttribute() {}, getAttribute() { return null; },
      addEventListener() {}, querySelector() { return null; }, querySelectorAll() { return []; },
      appendChild() {}, remove() {}, focus() {}, click() {}, scrollIntoView() {}
    };
  }
  return { els, getElementById(id) { if (!els[id]) els[id] = fakeEl(); return els[id]; } };
}

/* ---------- fixtures: the 825 18th Pl SW shape ---------- */
const ADDR_825 = '825 18th Pl SW, Birmingham, AL 35211';
const PROP_825 = {
  beds: 3, baths: 1.5, sqft: 988, yearBuilt: 1973, propertyType: 'Single Family',
  owner1: 'T & J REAL ESTATE EQUITIES LLC', apn: '29-00-08-4-031-001.000',
  legalDescription: 'LOT 1 BLK 31', latitude: 33.4814295, longitude: -86.8658903,
  address: ADDR_825
};
function bb(beds, baths, matched) {
  return {
    subjectBeds: beds, subjectBaths: baths, matched, required: 3,
    shortfall: matched < 3, skipped: null,
    message: matched < 3
      ? 'Only ' + matched + ' verified ' + beds + 'bd/' + baths + 'ba match' + (matched === 1 ? '' : 'es') + ' — need 3 exact matches for MAO/LAO (no bigger-house substitutes)'
      : null
  };
}
function compRow(address, amount, beds, baths) {
  return { address, amount, beds, baths, sqft: 1000, ppsf: amount / 1000, date: '2026-07-09', distance: 0.5 };
}
const CONTEXT_SALES = [
  Object.assign(compRow('1017 19th Pl SW, Birmingham, AL 35211', 57500, 4, 1), { distance: 0.22 }),
  Object.assign(compRow('1345 17th Way SW, Birmingham, AL 35211', 106200, 3, 1), { distance: 0.44 }),
  Object.assign(compRow('1649 Tuscaloosa Ave SW, Birmingham, AL 35211', 80700, 0, 3),
    { distance: 0.53, reason: 'bed/bath mismatch — exact match required' }),
];
function realieResp(best, matchedCount, extra) {
  return Object.assign({
    matched: true, source: 'realie', address: ADDR_825, property: Object.assign({}, PROP_825),
    comps: {
      best, excluded: [Object.assign(compRow('1649 Tuscaloosa Ave SW, Birmingham, AL 35211', 80700, 0, 3),
        { reason: 'bed/bath mismatch — exact match required' })],
      allSales: best.map((r) => Object.assign({}, r, { starred: true, exactMatch: true, disposition: 'best' }))
        .concat(CONTEXT_SALES.map((r) => Object.assign({}, r, { starred: false, exactMatch: false, disposition: 'context' }))),
      upperPocket: [], asIsAnchor: null, unverified: [],
      confidence: 'LOW', confidenceText: 'thin',
      bedBathMatch: bb(3, 1.5, matchedCount)
    }
  }, extra || {});
}

function closeMatchResp(prop) {
  const rows = [
    Object.assign(compRow('800 18th Pl SW, Birmingham, AL 35211', 70000, 3, 1), { adjustedAmount: 71000, starred: true, fallbackPick: true, exactMatch: false, disposition: 'fallback' }),
    Object.assign(compRow('810 18th Pl SW, Birmingham, AL 35211', 74000, 3, 1.5), { adjustedAmount: 74000, starred: true, fallbackPick: true, exactMatch: false, disposition: 'fallback' }),
    Object.assign(compRow('820 18th Pl SW, Birmingham, AL 35211', 78000, 4, 2), { adjustedAmount: 76000, starred: true, fallbackPick: true, exactMatch: false, disposition: 'fallback' }),
  ];
  const label = 'Close-match estimate — subject bed/bath unknown (beds + baths not on record), LOW confidence';
  return { matched: true, source: 'realie', address: ADDR_825, property: prop,
    unknownBedBathLegs: ['beds', 'baths'], bedBathMessage: label + '. ARV/MAO/LOA shown to work off — not exact matches.',
    comps: { best: rows, allSales: rows.concat(CONTEXT_SALES.map((x) => Object.assign({}, x, { starred: false, exactMatch: false, disposition: 'context' }))),
      excluded: [], upperPocket: [], asIsAnchor: null, unverified: [],
      confidence: 'LOW', confidenceText: 'LOW — ' + label,
      bedBathMatch: { subjectBeds: null, subjectBaths: null, matched: 0, required: 3, shortfall: false, unknownLegs: ['beds', 'baths'], subjectBedBathUnknown: true, fallback: true, message: label },
      appraiserEstimate: { fallback: true, closeMatch: true, subjectBedBathUnknown: true, unknownLegs: ['beds', 'baths'], label } } };
}

/* ================= Comps tab (index.html) ================= */
async function tabTests() {
  const names = [
    'loadCompsForAddress', 'rankCompCandidates', 'compThinSubjectMessage',
    'compAllSalesRows', 'compContextSales',
    'fireListingInsightsForLoad', 'addressHasZip', 'calcComp',
    'compPickAvg', 'compPickedRows', 'compPickedCount', 'compLoadForAddr',
    'compArvDivergence', 'compArvIsManual', 'compTier', 'compRepairsValue',
    'compListingGroupSet', 'compPassStatus', 'compPassReason', 'compStatus',
    'compStatusLabel', 'compFmtDate', 'esc',
    'renderCompSubjectCard', 'compField', 'compZipOf', 'compMoney',
    'compSubjectStreetView', 'compNoPhotoHtml', 'compMissingFieldsHtml',
    'compDistressRow', 'renderLinkedProperties', 'compIsLotSubject', 'compLotBannerText'
  ];
  const fns = names.map(n => extractFn(indexScripts, n));
  check('tab: all functions extract from index.html', fns.every(Boolean),
    names.filter((n, i) => !fns[i]).join(', '));
  if (!fns.every(Boolean)) return;

  const pre = [
    'let compRows = [], compPicks = [], compExcludedRows = [], compLoadedAddr = "", compLastAddr = "", compSubjectLat = null, compSubjectLng = null, compConfidence = "", compConfidenceText = "", compBedBathMatch = null, compSubjectSqft = null, compSubjectAvm = null, compSubjectBeds = null, compDetailData = null, compStabilityWarns = [], compPrevLoads = {}, compDataSource = "", compListingAddr = "", compLeadFacts = null, compLeadId = null, compGateAddr = "", compMortFreeClear = false, compPropType = "house", compAppraiserFallback = null, compSubjectIsLot = false, compLotMarketValue = null, compLotAcres = null;',
    'function fmtDate(v){ return String(v || ""); }',
    'function resetCompFilters(){}',
    'function resetCompMortgage(){}',
    'function applyCompMortgageFromRecords(){}',
    'function renderCompList(){}',
    'function renderCompMortgage(){}',
    'function renderCompInsights(){}',
    'function renderCompMap(){}',
    'function renderCompWarnBar(){}',
    'function clearQuickOfferResult(){}',
    'function renderCompOfferLine(){}',
    'function renderCompPayoff(){}',
    'function renderCompTierTable(){}',
    'function updateQuickOfferResult(){}',
    'function stampLeadCompCount(){}',
    'function runCountyVerify(){}',
    'function geocodeMissingCompRows(){}',
    'function compStreetViewCheck(){}'
  ].join('\n');
  const L = new Function(pre + '\n' + fns.join('\n') +
    '\nreturn { loadCompsForAddress, compThinSubjectMessage, __get: function(){ return { rows: compRows, picks: compPicks, loadedAddr: compLoadedAddr, detailData: compDetailData }; } };')();

  /* helper unit checks */
  check('tab helper: 0 exact names count + label + withheld',
    L.compThinSubjectMessage(realieResp([], 0), PROP_825, null, null) ===
    'House found — 0 verified exact 3bd/1.5ba matches (need 3). MAO/LAO withheld — no bigger-house substitutes.');
  check('tab helper: insufficient_comps says house found',
    L.compThinSubjectMessage({ error: 'insufficient_comps', comps: null }, PROP_825, null, null)
      .indexOf('House found — fewer than 3 verified sales returned for this 3bd/1.5ba house (need 3)') === 0);

  let scenario = null;
  let fetchCalls = [];
  global.fetch = function (url) {
    fetchCalls.push(url);
    const body = url.indexOf('realie-comps') >= 0 ? scenario.realie : scenario.provider;
    if (!body) return Promise.resolve({ ok: false, status: 404, json: async () => ({}) });
    return Promise.resolve({ ok: true, status: 200, json: async () => JSON.parse(JSON.stringify(body)) });
  };
  global.window = {};

  async function run(addr, scen) {
    scenario = scen; fetchCalls = [];
    const doc = fakeDoc(); global.document = doc;
    doc.getElementById('compListAddr').value = addr;
    doc.getElementById('compListStatus').value = 'not-listed';
    doc.getElementById('compResult').innerHTML = '<div>STALE MAO $100,000</div>';
    await L.loadCompsForAddress();
    return doc;
  }

  /* 1. 825 shape: subject found, 0 exact, provider dead */
  let doc = await run(ADDR_825, { provider: null, realie: realieResp([], 0) });
  let card = doc.getElementById('compSubjectCard').innerHTML;
  let msg = doc.getElementById('compLoadMsg').textContent;
  check('tab 0-exact: subject card shows the found house (owner/APN/beds)',
    card.indexOf('T &amp; J REAL ESTATE EQUITIES LLC') >= 0 || card.indexOf('T & J REAL ESTATE EQUITIES LLC') >= 0);
  check('tab 0-exact: subject card shows APN + 988 sq ft',
    card.indexOf('29-00-08-4-031-001.000') >= 0 && card.indexOf('988') >= 0);
  check('tab 0-exact: NO red no-record message anywhere',
    card.indexOf('No property record found') < 0 && msg.indexOf('No ownership records') < 0);
  check('tab 0-exact: plain shortfall message + all-sales note',
    msg.indexOf('House found — 0 verified exact 3bd/1.5ba matches (need 3). MAO/LAO withheld') === 0 &&
    msg.indexOf('Showing all 3 comparable sale(s), closest first — unstarred context only') > 0, msg);
  check('tab 0-exact: MAO/LAO withheld (stale result cleared, no MAO number)',
    doc.getElementById('compResult').innerHTML.indexOf('STALE') < 0 &&
    doc.getElementById('compResult').innerHTML.indexOf('MAO (ceiling)') < 0);
  check('tab 0-exact: no retry loop (2 fetches, not 4)', fetchCalls.length === 2, String(fetchCalls.length));
  check('tab 0-exact: ALL sales shown closest-first, none starred/picked',
    L.__get().picks.length === 0 && L.__get().rows.length === 3 &&
    L.__get().rows[0].address.indexOf('1017 19th Pl SW') === 0 &&
    L.__get().rows[2].address.indexOf('1649 Tuscaloosa Ave SW') === 0 &&
    L.__get().rows.every((r) => !r.starred && r.kind === 'context'));

  /* 2. 1-2 exact: thin gate + shortfall, withheld */
  const twoExact = [compRow('800 18th Pl SW, Birmingham, AL 35211', 70000, 3, 1.5),
                    compRow('810 18th Pl SW, Birmingham, AL 35211', 74000, 3, 1.5)];
  doc = await run(ADDR_825, { provider: null, realie: realieResp(twoExact, 2) });
  card = doc.getElementById('compSubjectCard').innerHTML;
  check('tab 2-exact: subject card shown, no red message',
    card.indexOf('No property record found') < 0 && card.indexOf('29-00-08-4-031-001.000') >= 0);
  check('tab 2-exact: all 5 sales shown, 2 exact starred/picked, context unstarred',
    L.__get().rows.length === 5 && L.__get().rows.filter((r) => r.starred).length === 2 &&
    L.__get().picks.length === 2);
  check('tab 2-exact: THIN COMPS banner with shortfall, MAO/LAO withheld',
    doc.getElementById('compResult').innerHTML.indexOf('THIN COMPS') >= 0 &&
    doc.getElementById('compResult').innerHTML.indexOf('Only 2 verified 3bd/1.5ba matches') >= 0 &&
    doc.getElementById('compResult').innerHTML.indexOf('MAO (ceiling)') < 0,
    doc.getElementById('compResult').innerHTML.slice(0, 240));

  /* 3. truly not found: red message still correct */
  doc = await run('999 Nowhere St, Birmingham, AL 35211',
    { provider: { matched: false }, realie: { matched: false, error: 'not_found', source: 'realie' } });
  card = doc.getElementById('compSubjectCard').innerHTML;
  msg = doc.getElementById('compLoadMsg').textContent;
  check('tab not-found: red no-record card still renders',
    card.indexOf('No property record found for this address') >= 0);
  check('tab not-found: no-ownership message still renders',
    msg.indexOf('No ownership records found') === 0, msg);

  /* 4. bed/bath unknown (Dec 10): close-match numbers, never withheld */
  const unknownProp = Object.assign({}, PROP_825, { beds: null, baths: null });
  doc = await run(ADDR_825, { provider: null, realie: closeMatchResp(unknownProp) });
  card = doc.getElementById('compSubjectCard').innerHTML;
  msg = doc.getElementById('compLoadMsg').textContent;
  check('tab unknown: close-match label, subject card shown, no red text',
    msg.indexOf('Close-match estimate') > 0 && card.indexOf('No property record found') < 0 &&
    card.indexOf('29-00-08-4-031-001.000') >= 0, msg);
  check('tab unknown: MAO/LAO SHOWN off close-match three',
    doc.getElementById('compResult').innerHTML.indexOf('MAO (ceiling)') >= 0 &&
    L.__get().picks.length === 3, doc.getElementById('compResult').innerHTML.slice(0, 200));

  /* 5. insufficient_comps carrying property */
  doc = await run(ADDR_825, {
    provider: null,
    realie: { matched: false, error: 'insufficient_comps', compsReturned: 2, comps: null,
      allSales: CONTEXT_SALES.slice(0, 2),
      property: Object.assign({}, PROP_825), address: ADDR_825, source: 'realie' }
  });
  card = doc.getElementById('compSubjectCard').innerHTML;
  msg = doc.getElementById('compLoadMsg').textContent;
  check('tab insufficient: returned sales shown context-only, unstarred, no picks',
    L.__get().rows.length === 2 && L.__get().picks.length === 0 &&
    L.__get().rows.every((r) => !r.starred && r.kind === 'context'));
  check('tab insufficient: house found + subject card, never no-record',
    msg.indexOf('House found — fewer than 3 verified sales returned') === 0 &&
    card.indexOf('No property record found') < 0 &&
    card.indexOf('T &amp; J') >= 0 || card.indexOf('T & J') >= 0, msg);
  check('tab insufficient: no retry loop', fetchCalls.length === 2, String(fetchCalls.length));

  /* 6. set screened for a different bed/bath: stripped, named */
  const wrongSet = realieResp([compRow('700 Big House Rd, Birmingham, AL 35211', 150000, 4, 2)], 1);
  wrongSet.comps.bedBathMatch = bb(4, 2, 1);
  /* reference subject comes from the provider record (3bd/1.5ba) */
  doc = await run(ADDR_825, {
    provider: { matched: true, property: Object.assign({}, PROP_825), comps: null, address: ADDR_825 },
    realie: wrongSet
  });
  msg = doc.getElementById('compLoadMsg').textContent;
  check('tab set-aside: bigger-house sales shown context-only, never starred/picked',
    L.__get().picks.length === 0 && L.__get().rows.length === 4 &&
    L.__get().rows.every((r) => !r.starred && r.kind === 'context'));
  check('tab set-aside: message names the mismatch + withheld',
    /screened for 4bd\/2ba/.test(msg) && msg.indexOf('MAO/LAO withheld') >= 0, msg);

  /* 7. 3+ exact: starred three auto-picked, math runs, rest context */
  const threeExact = [compRow('800 18th Pl SW, Birmingham, AL 35211', 70000, 3, 1.5),
                      compRow('810 18th Pl SW, Birmingham, AL 35211', 74000, 3, 1.5),
                      compRow('820 18th Pl SW, Birmingham, AL 35211', 78000, 3, 1.5)];
  doc = await run(ADDR_825, { provider: null, realie: realieResp(threeExact, 3) });
  msg = doc.getElementById('compLoadMsg').textContent;
  check('tab 3-exact: all 6 sales shown, exact three starred/auto-picked',
    L.__get().rows.length === 6 && L.__get().rows.filter((r) => r.starred).length === 3 &&
    L.__get().picks.length === 3 && msg.indexOf('⭐ 3 exact match(es) starred') > 0, msg);
  check('tab 3-exact: math runs off starred three only (MAO ceiling present, no THIN)',
    doc.getElementById('compResult').innerHTML.indexOf('THIN COMPS') < 0 &&
    doc.getElementById('compResult').innerHTML.indexOf('MAO') >= 0,
    doc.getElementById('compResult').innerHTML.slice(0, 240));
}

/* ================= Conversations Run Comps ================= */
async function panelTests() {
  const names = [
    'freshPanelComps', 'panelCompsTier', 'panelCompsTierLabel', 'panelCompsMath', 'panelCompsIsLot', 'panelCompsLotBanner',
    'panelCompsFmtDate', 'panelCompsReason', 'panelCompsListing', 'panelCompsMergeListing',
    'panelCompsBestRows', 'panelCompsAllRows', 'panelAllSalesRows', 'panelContextSales',
    'panelCompsResultHtml', 'panelCompsSection',
    'panelCompsRepairsChanged', 'runPanelComps', 'esc', 'panelCompsAddress',
    'rankCompCandidates', 'panelThinSubjectMessage'
  ];
  const fns = names.map(n => extractFn(convScripts, n));
  check('panel: all functions extract from conversations.html', fns.every(Boolean),
    names.filter((n, i) => !fns[i]).join(', '));
  if (!fns.every(Boolean)) return;

  async function run(scen) {
    const doc = fakeDoc();
    const state = {
      selectedThread: { phone: '2055550100' },
      selectedContact: { pricing: {} },
      panelComps: null
    };
    let saves = 0;
    const sandbox = {
      document: doc, state, console,
      toast() {},
      async savePanelFields() { saves++; },
      renderContactPanel() {},
      resolvedThreadContact() {
        return { name: 'Golden Gazelle Retreat LLC', address1: '825 18th Pl SW', city: 'Birmingham', state: 'AL', zip: '35211' };
      },
      fetch: async function (url) {
        const body = url.indexOf('realie-comps') >= 0 ? scen.realie : scen.provider;
        if (!body) return { ok: false, status: 404, json: async () => ({}) };
        return { ok: true, status: 200, json: async () => JSON.parse(JSON.stringify(body)) };
      }
    };
    const factory = new Function('document', 'state', 'toast', 'savePanelFields',
      'renderContactPanel', 'resolvedThreadContact', 'fetch',
      fns.join('\n') + '\nreturn { runPanelComps, panelCompsResultHtml };');
    const api = factory(sandbox.document, sandbox.state, sandbox.toast,
      sandbox.savePanelFields, sandbox.renderContactPanel,
      sandbox.resolvedThreadContact, sandbox.fetch);
    state.panelComps = null;
    await api.runPanelComps();
    return { g: state.panelComps, html: api.panelCompsResultHtml(state.panelComps), saves: () => saves };
  }

  /* 1. 825 shape: 0 exact, provider dead */
  let r = await run({ provider: null, realie: realieResp([], 0) });
  check('panel 0-exact: status thin (not norecord)', r.g.status === 'thin', r.g.status);
  check('panel 0-exact: house-found shortfall message',
    r.g.message === 'House found — 0 verified exact 3bd/1.5ba matches (need 3). MAO/LAO withheld — no bigger-house substitutes.', r.g.message);
  check('panel 0-exact: found-house facts line (owner/beds/sqft/APN)',
    /T & J REAL ESTATE EQUITIES LLC/.test(r.g.subjectLine || '') &&
    /3bd\/1\.5ba/.test(r.g.subjectLine || '') &&
    /988 sqft/.test(r.g.subjectLine || '') &&
    /29-00-08-4-031-001\.000/.test(r.g.subjectLine || ''), r.g.subjectLine);
  check('panel 0-exact: rendered HTML has no no-record text, MAO/LAO withheld',
    r.html.indexOf('No ownership records') < 0 && r.html.indexOf('THIN COMPS') >= 0 &&
    r.html.indexOf('MAO/LAO withheld') >= 0);
  check('panel 0-exact: no stamp, no numbers', r.saves() === 0 && r.g.mao == null && r.g.lao == null && r.g.arv == null);
  check('panel 0-exact: ALL sales shown closest-first, unstarred, not-exact labeled',
    r.g.allSales.length === 3 && r.g.allSales[0].address.indexOf('1017 19th Pl SW') === 0 &&
    r.g.allSales.every((x) => !x.starred) &&
    r.html.indexOf('All 3 comparable sale(s), closest first') >= 0 &&
    r.html.indexOf('Not exact — context only') >= 0 &&
    r.html.indexOf('⭐ 1017') < 0, r.html.slice(0, 400));

  /* 2. 1-2 exact */
  const twoExact = [compRow('800 18th Pl SW, Birmingham, AL 35211', 70000, 3, 1.5),
                    compRow('810 18th Pl SW, Birmingham, AL 35211', 74000, 3, 1.5)];
  r = await run({ provider: null, realie: realieResp(twoExact, 2) });
  check('panel 2-exact: all sales shown, exact starred, context unstarred',
    r.g.allSales.length === 5 && r.g.allSales.filter((x) => x.starred).length === 2 &&
    r.html.indexOf('⭐ Exact match — starred, in math') >= 0 &&
    r.html.indexOf('Not exact — context only') >= 0,
    JSON.stringify(r.g.allSales.map((x) => [x.address, x.starred])));
  check('panel 2-exact: thin + shortfall message + withheld + no stamp',
    r.g.status === 'thin' && /Only 2 verified 3bd\/1\.5ba matches/.test(r.g.message || '') &&
    r.g.mao == null && r.saves() === 0, r.g.status + ' ' + r.g.message);

  /* 3. truly not found */
  r = await run({ provider: { matched: false }, realie: { matched: false, error: 'not_found' } });
  check('panel not-found: norecord + no-ownership message still correct',
    r.g.status === 'norecord' && r.g.message.indexOf('No ownership records found') === 0, r.g.message);

  /* 4. bed/bath unknown (Dec 10): close-match numbers + stamp */
  r = await run({ provider: null,
    realie: closeMatchResp(Object.assign({}, PROP_825, { beds: null, baths: null })) });
  check('panel unknown: close-match ok + ARV/MAO/LOA + stamp, LOW label shown',
    r.g.status === 'ok' && r.g.arv > 0 && r.g.mao != null && r.g.lao != null && r.saves() === 1 &&
    r.g.isCloseMatch === true && r.html.indexOf('Close-match estimate') >= 0,
    r.g.status + ' arv=' + r.g.arv + ' saves=' + r.saves());

  /* 5. insufficient_comps carrying property */
  r = await run({
    provider: null,
    realie: { matched: false, error: 'insufficient_comps', compsReturned: 2, comps: null,
      allSales: CONTEXT_SALES.slice(0, 2),
      property: Object.assign({}, PROP_825), address: ADDR_825, source: 'realie' }
  });
  check('panel insufficient: returned sales shown context-only, unstarred, withheld',
    r.g.allSales.length === 2 && r.g.allSales.every((x) => !x.starred) && r.g.mao == null && r.saves() === 0);
  check('panel insufficient: thin + house found, never no-record',
    r.g.status === 'thin' && r.g.message.indexOf('House found — fewer than 3 verified sales returned') === 0 &&
    r.html.indexOf('No ownership records') < 0, r.g.status + ' ' + r.g.message);

  /* 6. 3+ exact: starred three, math + stamp, rest context */
  const threeExact = [compRow('800 18th Pl SW, Birmingham, AL 35211', 70000, 3, 1.5),
                      compRow('810 18th Pl SW, Birmingham, AL 35211', 74000, 3, 1.5),
                      compRow('820 18th Pl SW, Birmingham, AL 35211', 78000, 3, 1.5)];
  r = await run({ provider: null, realie: realieResp(threeExact, 3) });
  check('panel 3-exact: ok, starred three in math, context shown unstarred, stamps',
    r.g.status === 'ok' && r.g.allSales.length === 6 &&
    r.g.allSales.filter((x) => x.starred).length === 3 &&
    r.g.arv === 74000 && r.g.mao != null && r.saves() === 1 &&
    r.html.indexOf('⭐ Exact matches — starred three') >= 0 &&
    r.html.indexOf('Not exact — context only') >= 0,
    r.g.status + ' arv=' + r.g.arv + ' saves=' + r.saves());
}

(async function () {
  console.log('comp-thin-subject-regression');
  await tabTests();
  await panelTests();
  console.log('\ncomp-thin-subject: ' + pass + ' passed, ' + fail + ' failed');
  if (fail) process.exit(1);
})();
