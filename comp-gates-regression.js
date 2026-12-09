#!/usr/bin/env node
/*
 * Comp gates regression — Dec 5, 2026 (Troy, ~4:06 PM, voice).
 *
 * Two gates that belong together because they both stop a number from
 * being locked on a comp set that does not back it:
 *
 * (a) DIVERGENCE HOLD in calcComp. The warn bar (renderCompWarnBar)
 * already flags a >10% disagreement between the price-average ARV
 * and the $/sqft method — but calcComp still rendered the MAO/LAO
 * cards anyway (numbers locked + "do not lock a number" on the same
 * screen). Now a >10% divergence WITHHOLDS MAO/LAO in calcComp,
 * keeps the banner, and a hand-typed ARV bypasses the hold (Troy's
 * choice). Case: Daniel Jones, 1209 Myrtle St — price-average
 * $87,667 vs $/sqft $140,834 (60.7% gap).
 *
 * (b) <3 GATE in analyzeDeal (the lead-modal Deal Analysis). The
 * Comps tab withholds MAO/LAO under 3 picked comps; analyzeDeal
 * priced off l.estimatedValue || l.arv with NO count check, so an
 * ARV from 1–2 comps still showed (and the repairs edit recomputed)
 * MAO/LAO. Now the count is stamped on the lead when a comp run
 * finishes (stampLeadCompCount, called from load completion and from
 * toggleCompPick), and analyzeDeal withholds MAO/LAO below 3
 * verified comps — same threshold, same message style — unless the
 * ARV is Troy's own hand-typed number (no provider estimate).
 * analyzeDeal also prices repairs off the $30,000 default (Troy's
 * standing rule), never $0, when the lead carries no repairs figure.
 *
 * Fixtures only — zero live calls. Helpers are extracted verbatim
 * from index.html and run against a document stub; wholesaleScore is
 * stubbed (its fields are display-only in analyzeDeal).
 *
 * Run: node comp-gates-regression.js
 */
'use strict';

const fs = require('fs');
const path = require('path');

let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; }
  else { fail++; console.log('FAIL  ' + name + (extra ? ' — ' + extra : '')); }
}

const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
const scripts = [...html.matchAll(/<script(?![^>]*src=)[^>]*>([\s\S]*?)<\/script>/g)].map(m => m[1]).join('\n');

function extractFn(src, name) {
  const i = src.indexOf('function ' + name + '(');
  if (i < 0) return null;
  let depth = 0, j = src.indexOf('{', i);
  const start = j;
  do { if (src[j] === '{') depth++; else if (src[j] === '}') depth--; j++; } while (depth > 0 && j < src.length);
  return src.slice(i, j);
}

/* ================= (a) DIVERGENCE HOLD — source pins ================= */
const calcCompSrc = extractFn(scripts, 'calcComp');
check('calcComp: found in index.html', !!calcCompSrc);
if (calcCompSrc) {
  check('calcComp: consults the shared compArvDivergence()',
    calcCompSrc.indexOf('compArvDivergence()') > 0);
  check('calcComp: hold renders the ARV METHODS DIVERGE banner',
    calcCompSrc.indexOf('ARV METHODS DIVERGE') > 0);
  check('calcComp: hold bypasses on a manual ARV (Troy\'s choice)',
    calcCompSrc.indexOf('compArvIsManual(arv)') > 0);
  check('calcComp: hold returns BEFORE the MAO tier is computed',
    calcCompSrc.indexOf('ARV METHODS DIVERGE') < calcCompSrc.indexOf('const tier = compTier(arv)'));
  check('calcComp: hold keeps the warn banner up',
    calcCompSrc.indexOf('renderCompWarnBar()') > 0);
  check('calcComp: hold clears the stale quick-offer result',
    calcCompSrc.indexOf('clearQuickOfferResult()') > 0);
}
const warnSrc = extractFn(scripts, 'renderCompWarnBar');
check('warn bar: uses the shared compArvDivergence() computation (one computation, two consumers)',
  warnSrc && warnSrc.indexOf('compArvDivergence()') > 0);
check('warn bar: banner text unchanged',
  warnSrc && warnSrc.indexOf('Price average and $/sqft methods disagree — do not lock a number until reconciled.') > 0);

/* ================= (a) DIVERGENCE HOLD — functional ================= */
const divNames = ['compPickedRows', 'compPickedCount', 'compLoadForAddr', 'compPickAvg', 'compArvDivergence', 'compArvIsManual'];
const divSrc = {};
for (const n of divNames) divSrc[n] = extractFn(scripts, n);
check('divergence helpers extract from index.html', divNames.every(n => divSrc[n]), divNames.filter(n => !divSrc[n]).join(', '));
let DIV = null;
if (divNames.every(n => divSrc[n])) {
  const factory = new Function(divNames.map(n => divSrc[n]).join('\n') + '\nreturn { ' + divNames.join(', ') + ' };');
  DIV = factory();
}
function setCompState(rows, picks, sqft, loadedAddr, listAddrValue, arvValue) {
  global.compRows = rows;
  global.compPicks = picks;
  global.compSubjectSqft = sqft;
  global.compLoadedAddr = loadedAddr;
  global.document = {
    getElementById(id) {
      if (id === 'compListAddr') return { value: listAddrValue || '' };
      if (id === 'compARV') return { value: arvValue || '' };
      return null;
    },
  };
}
function compRow(address, amount, ppsf) {
  return { address, amount, ppsf, kind: 'best' };
}
if (DIV) {
  // Daniel Jones, 1209 Myrtle St: amounts 80000/90000/93000 (avg 87667),
  // $/sqft 140.834 on 1,000 sqft -> 140,834 — a 60.7% gap.
  setCompState(
    [compRow('A', 80000, 140.834), compRow('B', 90000, 140.834), compRow('C', 93000, 140.834)],
    ['A', 'B', 'C'], 1000, '', '', '');
  const jones = DIV.compArvDivergence();
  check('divergence: Jones case avg is $87,667', jones.avg === 87667, String(jones.avg));
  check('divergence: Jones case $/sqft method is $140,834', jones.ppsfVal === 140834, String(jones.ppsfVal));
  check('divergence: Jones case diverges (60.7% gap, over the 10% limit)', jones.diverges === true);
  // Same rows, $/sqft $90 -> $90,000 — a 2.7% gap, no hold.
  setCompState(
    [compRow('A', 80000, 90), compRow('B', 90000, 90), compRow('C', 93000, 90)],
    ['A', 'B', 'C'], 1000, '', '', '');
  const close = DIV.compArvDivergence();
  check('divergence: 2.7% gap does not diverge', close.diverges === false && close.ppsfVal === 90000, JSON.stringify(close));
  // 10.5% gap: over the limit, hold applies.
  setCompState(
    [compRow('A', 80000, 96.87), compRow('B', 90000, 96.87), compRow('C', 93000, 96.87)],
    ['A', 'B', 'C'], 1000, '', '', '');
  check('divergence: 10.5% gap diverges', DIV.compArvDivergence().diverges === true);
  // The $/sqft method cannot run without subject sqft or without a ppsf on a picked comp.
  setCompState(
    [compRow('A', 80000, 140.834), compRow('B', 90000, 140.834)],
    ['A', 'B'], null, '', '', '');
  const noSqft = DIV.compArvDivergence();
  check('divergence: no subject sqft -> ppsfVal null, no hold', noSqft.ppsfVal === null && noSqft.diverges === false);
  setCompState(
    [{ address: 'A', amount: 80000, kind: 'best' }, { address: 'B', amount: 90000, kind: 'best' }],
    ['A', 'B'], 1000, '', '', '');
  const noPpsf = DIV.compArvDivergence();
  check('divergence: no picked comp carries a $/sqft -> ppsfVal null, no hold', noPpsf.ppsfVal === null && noPpsf.diverges === false);
  // No picks at all: avg 0, no hold.
  setCompState([], [], 1000, '', '', '');
  const noPicks = DIV.compArvDivergence();
  check('divergence: no picks -> avg 0, no hold', noPicks.avg === 0 && noPicks.diverges === false);
  // WIDENED APPRAISER TIER (Dec 9, 2026 — 825 18th Pl SW, live
  // cross-surface mismatch): sqft-adjusted exact picks average
  // $61,807, but the RAW $/sqft method said $53,569 (13% apart) and
  // the Comps tab withheld MAO/LAO while Conversations Run Comps
  // showed MAO $22,265 / LAO $15,585. Adjusted prices are already
  // sqft-normalized to the subject, so the $/sqft cross-check runs
  // on the adjusted basis and reconciles — no hold, same numbers
  // both surfaces. Raw ppsf fixture averages $54.22/sqft on the
  // 988 sqft subject = $53,569, the live raw-method value.
  setCompState(
    [{ address: '1313 4th Ter W', amount: 80000, adjustedAmount: 67331, ppsf: 54.22, kind: 'best' },
     { address: '3441 Ellis Ave SW', amount: 65500, adjustedAmount: 53411, ppsf: 54.22, kind: 'best' },
     { address: '701 4th Ct W', amount: 68000, adjustedAmount: 64680, ppsf: 54.22, kind: 'best' }],
    ['1313 4th Ter W', '3441 Ellis Ave SW', '701 4th Ct W'], 988,
    '825 18th Pl SW, Birmingham, AL 35211', '825 18th Pl SW, Birmingham, AL 35211', '61807');
  const widened = DIV.compArvDivergence();
  check('divergence: widened 825 adjusted avg is $61,807', widened.avg === 61807, String(widened.avg));
  check('divergence: widened 825 $/sqft method on adjusted basis reconciles ($61,807, not raw $53,569)',
    widened.ppsfVal === 61807, String(widened.ppsfVal));
  check('divergence: widened 825 does NOT diverge — MAO/LAO produced, matching Run Comps',
    widened.diverges === false);
  // Same rows WITHOUT adjustments (normal tier): raw $/sqft method
  // still diverges and the hold still applies — gate unchanged.
  setCompState(
    [compRow('1313 4th Ter W', 80000, 54.22), compRow('3441 Ellis Ave SW', 65500, 54.22), compRow('701 4th Ct W', 68000, 54.22)],
    ['1313 4th Ter W', '3441 Ellis Ave SW', '701 4th Ct W'], 988, '', '', '');
  check('divergence: same sales unadjusted still diverge (normal gate unchanged)',
    DIV.compArvDivergence().diverges === true, JSON.stringify(DIV.compArvDivergence()));
  // Offer math both surfaces share: ARV $61,807, repairs $30,000,
  // 70% tier (under $120K) -> MAO $22,265, LAO 70% of MAO $15,585.
  const tier825 = extractFn(scripts, 'compTier');
  check('divergence: compTier extracts for 825 offer-math pin', !!tier825);
  if (tier825) {
    const compTierFn = new Function(tier825 + '\nreturn compTier;')();
    const mao825 = Math.round((61807 - 30000) * compTierFn(61807));
    check('divergence: 825 MAO $22,265 at $30K repairs (70% tier)', mao825 === 22265, String(mao825));
    check('divergence: 825 LAO $15,585 (70% of MAO)', Math.round(mao825 * 0.70) === 15585, String(Math.round(mao825 * 0.70)));
  }
  // Manual-ARV detection: no load means manual (nothing auto-filled it).
  setCompState(
    [compRow('A', 80000, 90), compRow('B', 90000, 90), compRow('C', 93000, 90)],
    ['A', 'B', 'C'], 1000, '', '', '87667');
  check('manual: no comp load -> the ARV is treated as manual (hold bypasses)', DIV.compArvIsManual(87667) === true);
  // Load completed, ARV equals the auto average -> NOT manual.
  setCompState(
    [compRow('A', 80000, 90), compRow('B', 90000, 90), compRow('C', 93000, 90)],
    ['A', 'B', 'C'], 1000, '1209 Myrtle St, Greenville, NC 27834', '1209 Myrtle St, Greenville, NC 27834', '87667');
  check('manual: load + ARV equals the auto average -> not manual', DIV.compArvIsManual(87667) === false);
  // Load completed, ARV differs by more than $0.50 -> manual.
  setCompState(
    [compRow('A', 80000, 90), compRow('B', 90000, 90), compRow('C', 93000, 90)],
    ['A', 'B', 'C'], 1000, '1209 Myrtle St, Greenville, NC 27834', '1209 Myrtle St, Greenville, NC 27834', '90000');
  check('manual: load + ARV differs from the average -> manual', DIV.compArvIsManual(90000) === true);
  // Load completed, ARV differs by $0.40 (rounding noise) -> not manual.
  setCompState(
    [compRow('A', 80000, 90), compRow('B', 90000, 90), compRow('C', 93000, 90)],
    ['A', 'B', 'C'], 1000, '1209 Myrtle St, Greenville, NC 27834', '1209 Myrtle St, Greenville, NC 27834', '87667.4');
  check('manual: load + ARV within $0.50 of the average -> not manual', DIV.compArvIsManual(87667.4) === false);
}

/* ================= (b) <3 GATE — source pins ================= */
const analyzeSrc = extractFn(scripts, 'analyzeDeal');
check('analyzeDeal: found in index.html', !!analyzeSrc);
if (analyzeSrc) {
  check('analyzeDeal: counts verified comps via leadVerifiedCompCount(l)',
    analyzeSrc.indexOf('leadVerifiedCompCount(l)') > 0);
  check('analyzeDeal: thin hold computed from the count',
    analyzeSrc.indexOf('thinHold') > 0);
  check('analyzeDeal: thin hold renders the THIN COMPS message',
    analyzeSrc.indexOf('THIN COMPS — do not offer on this set') > 0);
  check('analyzeDeal: thin message names the verified count',
    analyzeSrc.indexOf('verified comp(s) back this ARV') > 0);
  check('analyzeDeal: MAO is null while the hold applies',
    analyzeSrc.indexOf('const mao = (!thinHold') > 0);
  check('analyzeDeal: manual ARV bypass (no provider estimate -> Troy\'s own number)',
    analyzeSrc.indexOf("const arvManual = l.estimatedValue == null && l.arv != null") > 0);
  check('analyzeDeal: repairs default $30,000 when the lead carries no repairs figure',
    analyzeSrc.indexOf('const repairs = (l.repairs != null) ? Math.max(0, Number(l.repairs) || 0) : 30000') > 0);
}
const setRepairsSrc = extractFn(scripts, 'setLeadRepairs');
check('setLeadRepairs: found in index.html', !!setRepairsSrc);
if (setRepairsSrc) {
  check('setLeadRepairs: blank repairs mean $30,000 (never $0)',
    setRepairsSrc.indexOf("(val === '' || val == null) ? 30000") > 0);
  check('setLeadRepairs: a repairs edit never resurrects withheld MAO/LAO',
    setRepairsSrc.indexOf('leadVerifiedCompCount(l)') > 0 && setRepairsSrc.indexOf('THIN COMPS — MAO/LAO withheld') > 0);
}
const stampSrc = extractFn(scripts, 'stampLeadCompCount');
check('stampLeadCompCount: found in index.html', !!stampSrc);
if (stampSrc) {
  check('stampLeadCompCount: stamps the live picked count on the lead',
    stampSrc.indexOf('verifiedCompCount = compPickedCount()') > 0);
  check('stampLeadCompCount: only stamps while the tab is on the lead\'s address',
    stampSrc.indexOf('compLeadFacts.address !== tabAddr') > 0);
}
const openCompsSrc = extractFn(scripts, 'openCompsForLead');
check('openCompsForLead: records the lead id for stamping',
  openCompsSrc && openCompsSrc.indexOf('compLeadId = id;') > 0);
const toggleSrc = extractFn(scripts, 'toggleCompPick');
check('toggleCompPick: re-stamps the count after a pick change',
  toggleSrc && toggleSrc.indexOf('stampLeadCompCount();') > 0);
check('load completion: stamps the count after the comp load finishes',
  scripts.indexOf("stampLeadCompCount(); /* the load's picked count backs the lead's ARV */") > 0);

/* ================= (b) <3 GATE — functional ================= */
const gateNames = ['esc', 'fmtMoney', 'roundHalfEven', 'maoTier', 'maoPriceBand', 'leadMarket', 'effectiveMaoMultiplier',
  'compPickedRows', 'compPickedCount', 'compLoadForAddr', 'leadVerifiedCompCount', 'stampLeadCompCount', 'setLeadRepairs', 'analyzeDeal'];
const gateSrc = {};
for (const n of gateNames) gateSrc[n] = extractFn(scripts, n);
check('gate functions extract from index.html', gateNames.every(n => gateSrc[n]), gateNames.filter(n => !gateSrc[n]).join(', '));
let GATE = null;
if (gateNames.every(n => gateSrc[n])) {
  const preamble = 'var MAO_CAL = null;\n'
    + 'function wholesaleScore(l){ return { score: 2, score100: 50, label: "WORTH A LOOK", color: "orange", distressPts: 0, equityPts: 0, ownPts: 0, stackPts: 0 }; }\n'
    + 'function listingPassBanner(){ return ""; }\n';
  const factory = new Function(preamble + gateNames.map(n => gateSrc[n]).join('\n') + '\nreturn { ' + gateNames.join(', ') + ' };');
  GATE = factory();
}
let saveCalls = 0;
function setGateState(leads, compLeadId, compLeadFacts, listAddrValue, rows, picks, loadedAddr) {
  global.leads = leads;
  global.compLeadId = compLeadId;
  global.compLeadFacts = compLeadFacts;
  global.compLoadedAddr = loadedAddr || '';
  global.compRows = rows || [];
  global.compPicks = picks || [];
  global.saveState = () => { saveCalls++; };
  global.document = {
    getElementById(id) {
      if (id === 'compListAddr') return { value: listAddrValue || '' };
      if (id === 'compARV') return { value: '' };
      if (id === 'analysisBox') return gateEls.analysisBox;
      if (id === 'anMaoLao') return gateEls.anMaoLao;
      return null;
    },
  };
}
const gateEls = {
  analysisBox: { innerHTML: '', scrollIntoView() {} },
  anMaoLao: { innerHTML: '' },
};
function lead(id, overrides) {
  return Object.assign({
    id, address: '1209 Myrtle St, Greenville, NC 27834', city: 'Greenville', state: 'NC',
    estimatedValue: 87667, arv: 87667, listed: false, dmNumMortgages: 0, phones: [],
  }, overrides || {});
}
if (GATE) {
  // leadVerifiedCompCount: stamped count wins; live tab count when stamped
  // is absent and the tab is on this lead; 0 otherwise (unknown = unverified).
  setGateState([], null, null, '', [], [], '');
  check('count: stamped 2 -> 2', GATE.leadVerifiedCompCount({ verifiedCompCount: 2 }) === 2);
  check('count: stamped 3 -> 3', GATE.leadVerifiedCompCount({ verifiedCompCount: 3 }) === 3);
  check('count: stamped 0 -> 0', GATE.leadVerifiedCompCount({ verifiedCompCount: 0 }) === 0);
  check('count: null lead -> 0', GATE.leadVerifiedCompCount(null) === 0);
  check('count: no stamp + no live tab -> 0', GATE.leadVerifiedCompCount({}) === 0);
  setGateState([], 'L2', null, '1209 Myrtle St, Greenville, NC 27834',
    [compRow('A', 80000, 90), compRow('B', 90000, 90)], ['A', 'B'],
    '1209 Myrtle St, Greenville, NC 27834');
  check('count: no stamp + live tab for this lead -> tab picks (2)',
    GATE.leadVerifiedCompCount({ id: 'L2' }) === 2);
  check('count: no stamp + live tab for ANOTHER lead -> 0',
    GATE.leadVerifiedCompCount({ id: 'L9' }) === 0);
  // stampLeadCompCount: stamps the live count, persists, refuses a foreign address.
  const l2 = lead('L2', { verifiedCompCount: undefined });
  saveCalls = 0;
  setGateState([l2], 'L2', { address: '1209 Myrtle St, Greenville, NC 27834' },
    '1209 Myrtle St, Greenville, NC 27834',
    [compRow('A', 80000, 90), compRow('B', 90000, 90)], ['A', 'B'],
    '1209 Myrtle St, Greenville, NC 27834');
  GATE.stampLeadCompCount();
  check('stamp: 2 picks stamp verifiedCompCount 2 and persist', l2.verifiedCompCount === 2 && saveCalls === 1, 'count=' + l2.verifiedCompCount + ' saves=' + saveCalls);
  setGateState([l2], 'L2', { address: '1209 Myrtle St, Greenville, NC 27834' },
    '999 Other St, Greenville, NC 27834',
    [compRow('A', 80000, 90), compRow('B', 90000, 90), compRow('C', 93000, 90)], ['A', 'B', 'C'],
    '999 Other St, Greenville, NC 27834');
  saveCalls = 0;
  GATE.stampLeadCompCount();
  check('stamp: tab on a different address stamps nothing', l2.verifiedCompCount === 2 && saveCalls === 0, 'count=' + l2.verifiedCompCount + ' saves=' + saveCalls);
  // analyzeDeal renders: 2 comps -> withheld; 3 comps -> MAO/LAO off $30K;
  // manual ARV -> bypass; no ARV -> "Need ARV".
  const two = lead('L2', { verifiedCompCount: 2 });
  setGateState([two], null, null, '', [], [], '');
  gateEls.analysisBox.innerHTML = '';
  GATE.analyzeDeal('L2');
  check('panel: 1-2 comp lead shows the THIN COMPS hold, no MAO/LAO',
    gateEls.analysisBox.innerHTML.indexOf('THIN COMPS — do not offer on this set') > 0
    && gateEls.analysisBox.innerHTML.indexOf('Only 2 verified comp(s) back this ARV') > 0
    && gateEls.analysisBox.innerHTML.indexOf('id="anMaoLao"') < 0,
    gateEls.analysisBox.innerHTML.slice(0, 200));
  check('panel: thin lead still shows the $30,000 repairs input',
    gateEls.analysisBox.innerHTML.indexOf('value="30000"') > 0);
  // A repairs edit on a thin lead keeps the numbers withheld.
  gateEls.anMaoLao.innerHTML = '';
  GATE.setLeadRepairs('L2', '');
  check('panel: repairs edit on a thin lead keeps MAO/LAO withheld',
    gateEls.anMaoLao.innerHTML.indexOf('THIN COMPS') > 0, gateEls.anMaoLao.innerHTML);
  const three = lead('L3', { verifiedCompCount: 3 });
  setGateState([three], null, null, '', [], [], '');
  gateEls.analysisBox.innerHTML = '';
  GATE.analyzeDeal('L3');
  check('panel: 3-comp lead stamps MAO/LAO off $30K repairs — $40,367 / $28,257',
    gateEls.analysisBox.innerHTML.indexOf('id="anMaoLao"') > 0
    && gateEls.analysisBox.innerHTML.indexOf('$40,367 / $28,257') > 0
    && gateEls.analysisBox.innerHTML.indexOf('THIN COMPS') < 0,
    gateEls.analysisBox.innerHTML.slice(0, 300));
  check('panel: 3-comp lead prices the $30,000 default (not $0)',
    gateEls.analysisBox.innerHTML.indexOf('$30,000 repairs') > 0);
  const manual = lead('L4', { estimatedValue: null, arv: 150000, verifiedCompCount: 1 });
  setGateState([manual], null, null, '', [], [], '');
  gateEls.analysisBox.innerHTML = '';
  GATE.analyzeDeal('L4');
  check('panel: hand-typed ARV bypasses the hold — $96,000 / $67,200',
    gateEls.analysisBox.innerHTML.indexOf('$96,000 / $67,200') > 0
    && gateEls.analysisBox.innerHTML.indexOf('THIN COMPS') < 0);
  const noArv = lead('L5', { estimatedValue: null, arv: null, verifiedCompCount: 3 });
  setGateState([noArv], null, null, '', [], [], '');
  gateEls.analysisBox.innerHTML = '';
  GATE.analyzeDeal('L5');
  check('panel: no ARV -> "Need ARV to calculate", no MAO/LAO',
    gateEls.analysisBox.innerHTML.indexOf('Need ARV to calculate') > 0
    && gateEls.analysisBox.innerHTML.indexOf('id="anMaoLao"') < 0);
  const unknown = lead('L6', { verifiedCompCount: undefined });
  setGateState([unknown], null, null, '', [], [], '');
  gateEls.analysisBox.innerHTML = '';
  GATE.analyzeDeal('L6');
  check('panel: no comp run at all -> hold (0 verified comps)',
    gateEls.analysisBox.innerHTML.indexOf('THIN COMPS — do not offer on this set') > 0
    && gateEls.analysisBox.innerHTML.indexOf('Only 0 verified comp(s)') > 0);
}

/* ================= (c) LISTING-STATUS WITHHOLD — E1 + E2 + banner (Dec 5, 2026 — 6418 5th Ct S) =================
   6418 was LISTED/ACTIVE at $120,000 on MLS #21469702 while the tab said
   "Not listed — clear to comp" because the lead record carried a stale
   listingStatus 'not-listed'. The fix: only a record 'listed' is trusted
   for the prefill (E1); a blank status withholds MAO/LAO/offer (E2); the
   lead-panel banner reads the same tab status as the comps engine. */

check('E1 source: prefill trusts record listed only',
  openCompsSrc.indexOf("const hasListingStatus = l.listingStatus === 'listed';") > 0);
check('E1 source: stale not-listed leaves the select blank',
  openCompsSrc.indexOf("st.value = hasListingStatus ? 'active' : '';") > 0);
check('E1 source: no not-listed trust left in the prefill',
  openCompsSrc.indexOf("l.listingStatus === 'not-listed'") < 0);
check('E1 source: 6418 comment (MLS 21469702) present',
  openCompsSrc.indexOf('21469702') > 0);
check('E1 source: agent/price/DOM prefill still gated on listed',
  openCompsSrc.indexOf("ag.value = hasListingStatus ? (l.listingAgent || '') : '';") > 0);

const withholdSrc = calcCompSrc.slice(calcCompSrc.indexOf("if(compStatus() === '')"), calcCompSrc.indexOf('/* LAND MODE'));
check('E2 source: calcComp withholds on blank listing status',
  calcCompSrc.indexOf("if(compStatus() === '')") > 0);
check('E2 source: withhold clears MAO/LAO + tier table + quick offer, then returns',
  withholdSrc.indexOf("el.innerHTML = ''") > 0 && withholdSrc.indexOf('compTierTable') > 0 &&
  withholdSrc.indexOf('renderCompWarnBar()') > 0 && withholdSrc.indexOf('clearQuickOfferResult()') > 0 &&
  withholdSrc.indexOf('return;') > 0);
check('E2 source: withhold sits after the listed-PASS return, before the tier math',
  calcCompSrc.indexOf('No MAO, no LAO, no offer. Move on.') < calcCompSrc.indexOf("if(compStatus() === '')") &&
  calcCompSrc.indexOf("if(compStatus() === '')") < calcCompSrc.indexOf('const tier = compTier(arv)'));

const listingGateSrc = extractFn(scripts, 'listingGateHtml');
check('banner source: found in index.html', !!listingGateSrc);
if (listingGateSrc) {
  check('banner source: derives from the tab select (compStatus / compGateAddr)',
    listingGateSrc.indexOf('compStatus()') > 0 && listingGateSrc.indexOf('compGateAddr') > 0);
  check('banner source: never trusts a stale record not-listed',
    listingGateSrc.indexOf("l.listingStatus === 'not-listed'") < 0);
  check('banner source: record listed is the only trusted record value',
    listingGateSrc.indexOf("l.listingStatus === 'listed'") > 0);
}
const setListingSrc = extractFn(scripts, 'setListingStatus');
check('banner source: hand-set status writes through to the tab select',
  !!setListingSrc && setListingSrc.indexOf('compListStatus') > 0 && setListingSrc.indexOf('compGateAddr = leadAddr') > 0);

/* ---- (c) functional: fake-element doc shared by the prefill + banner factories ---- */
function fakeDoc(){
  const els = {};
  function fakeEl(){ return { value: '', textContent: '', innerHTML: '', disabled: false, style: {}, classList: { add(){}, remove(){}, toggle(){}, contains(){ return false; } }, setAttribute(){}, getAttribute(){ return null; }, addEventListener(){}, querySelector(){ return null; }, querySelectorAll(){ return []; }, appendChild(){}, remove(){}, focus(){}, click(){}, scrollIntoView(){} }; }
  return { els: els, getElementById: function(id){ if(!els[id]) els[id] = fakeEl(); return els[id]; } };
}
function prefillLead(listingStatus){
  return { id: 'L1', name: 'Kyle Harry', phone: '205-555-0100', address: '6418 5th Ct S', city: 'Birmingham', state: 'AL', zip: '35212', owner: 'KYLE HARRY', price: 120000, sqft: 750, yearBuilt: 1940, bedBath: '2bd/1ba', zillow: '', lastContact: '', lastResult: '', listingStatus: listingStatus, listingAgent: 'Terri Jones', listingPrice: 120000, listingDom: 20, dmNumMortgages: 0, dmMortgage: null, dmTotalBalance: 0, latitude: null, longitude: null };
}
const LEAD_ADDR_6418 = '6418 5th Ct S, Birmingham, AL, 35212'; /* address as openCompsForLead composes it: [address, city, state, zip].join(', ') */

/* ---- (c) functional: E1 prefill ---- */
let PREFILL = null;
const prefillSrc = extractFn(scripts, 'openCompsForLead');
check('E1 functional: openCompsForLead found in index.html', !!prefillSrc);
if (prefillSrc) {
  const pre = [
    'let compLeadId = null, compLeadFacts = null, compGateAddr = "", compLastAddr = "", compMortFreeClear = false;',
    'let compMortLoadedAddr = "", compMortManualMode = false, compMortDetail = null, compMortSource = "";',
    'let compSubjectLat = null, compSubjectLng = null;',
    'let leads = [];',
    'var __calcCalls = 0, __mapCalls = 0, __loadCalls = 0;',
    'function closeModal(){}',
    'function showPage(){}',
    'function updateCompLinks(){}',
    'function calcComp(){ __calcCalls++; }',
    'function renderCompMap(){ __mapCalls++; }',
    'function loadCompsForAddress(){ __loadCalls++; }'
  ].join('\n');
  PREFILL = new Function(pre + '\n' + prefillSrc + '\nreturn { openCompsForLead: openCompsForLead, __get: function(){ return { compLeadId: compLeadId, compGateAddr: compGateAddr, compLastAddr: compLastAddr, calcCalls: __calcCalls, mapCalls: __mapCalls, loadCalls: __loadCalls }; }, __set: function(ls){ leads = ls; } };')();
}
if (PREFILL) {
  let d1 = fakeDoc(); global.document = d1;
  PREFILL.__set([prefillLead('not-listed')]);
  PREFILL.openCompsForLead('L1');
  check('E1 functional: stale not-listed lead leaves compListStatus blank (not-checked)',
    d1.els.compListStatus.value === '');
  check('E1 functional: stale not-listed lead prefills no agent/price/DOM',
    d1.els.compListAgent.value === '' && d1.els.compListPrice.value === '' && d1.els.compListDom.value === '');
  check('E1 functional: compGateAddr still stamps the lead address',
    PREFILL.__get().compGateAddr === LEAD_ADDR_6418);
  let d2 = fakeDoc(); global.document = d2;
  PREFILL.__set([prefillLead('listed')]);
  PREFILL.openCompsForLead('L1');
  check('E1 functional: listed lead prefills active + agent/price/DOM',
    d2.els.compListStatus.value === 'active' && d2.els.compListAgent.value === 'Terri Jones' &&
    String(d2.els.compListPrice.value) === '120000' && String(d2.els.compListDom.value) === '20');
  let d3 = fakeDoc(); global.document = d3;
  PREFILL.__set([prefillLead('')]);
  PREFILL.openCompsForLead('L1');
  check('E1 functional: no-status lead leaves compListStatus blank',
    d3.els.compListStatus.value === '');
}

/* ---- (c) functional: banner + setListingStatus write-through ---- */
global.window = { ListingInsights: { isPassStatus: function(s){ return ['active','pending','sold','listed'].indexOf(s) >= 0; }, passReason: function(){ return 'Listed with a realtor'; }, statusLabel: function(s){ return s; }, statusDateLabel: function(){ return 'status change'; }, fetchListingInsights: async function(){ return null; }, applyListingInsights: function(){ return 0; } } };
let BANNER = null;
const bannerFns = ['listingGateHtml', 'listingPassBanner', 'listingGateFields', 'esc', 'fmtMoney', 'zillowUrl', 'compStatus', 'setListingStatus'].map(function(n){ return extractFn(scripts, n); });
check('banner functional: all banner functions found in index.html',
  bannerFns.every(Boolean));
if (bannerFns.every(Boolean)) {
  const pre = [
    "let compGateAddr = '';",
    'let leads = [];',
    'let currentLeadId = null;',
    'var __saveCalls = 0, __calcCalls = 0, __openCalls = 0;',
    'function saveState(){ __saveCalls++; }',
    'function calcComp(){ __calcCalls++; }',
    'function openLead(id){ __openCalls++; currentLeadId = id; }'
  ].join('\n');
  BANNER = new Function(pre + '\n' + bannerFns.join('\n') + '\nreturn { listingGateHtml: listingGateHtml, setListingStatus: setListingStatus, __get: function(){ return { compGateAddr: compGateAddr, saveCalls: __saveCalls, calcCalls: __calcCalls, openCalls: __openCalls }; }, __set: function(ls, cid){ leads = ls; currentLeadId = cid; }, __setGate: function(g){ compGateAddr = g; } };')();
}
if (BANNER) {
  // case 1: listed record + empty tab → PASS
  let bd1 = fakeDoc(); global.document = bd1;
  const bl1 = prefillLead('listed');
  BANNER.__set([bl1], 'L1'); BANNER.__setGate('');
  const h1 = BANNER.listingGateHtml(bl1);
  check('banner functional: listed record + empty tab → PASS banner',
    h1.indexOf('⛔ PASS — Listed with a realtor') > 0 && h1.indexOf('No MAO, no LAO, no offer') > 0);
  check('banner functional: listed record + empty tab → shows the record agent',
    h1.indexOf('Terri Jones') > 0);
  check('banner functional: listed record + empty tab → no "Not listed"',
    h1.indexOf('Not listed — clear to comp') < 0);
  // case 2: stale not-listed record + empty tab → not-checked, never "Not listed"
  let bd2 = fakeDoc(); global.document = bd2;
  const bl2 = prefillLead('not-listed');
  BANNER.__set([bl2], 'L1'); BANNER.__setGate('');
  const h2 = BANNER.listingGateHtml(bl2);
  check('banner functional: stale not-listed record + empty tab → not-checked state',
    h2.indexOf('Listing status not checked') > 0);
  check('banner functional: stale not-listed record + empty tab → no "Not listed — clear to comp"',
    h2.indexOf('Not listed — clear to comp') < 0);
  // case 3: hand-set listed → tab select active + PASS banner
  let bd3 = fakeDoc(); global.document = bd3;
  const bl3 = prefillLead('');
  BANNER.__set([bl3], 'L1'); BANNER.__setGate('');
  BANNER.setListingStatus('L1', 'listed');
  check('banner functional: hand-set listed writes tab select to active',
    bd3.els.compListStatus.value === 'active' && BANNER.__get().compGateAddr === LEAD_ADDR_6418);
  const h3 = BANNER.listingGateHtml(bl3);
  check('banner functional: hand-set listed → PASS banner with the record agent',
    h3.indexOf('⛔ PASS — Listed with a realtor') > 0 && h3.indexOf('Terri Jones') > 0);
  // case 4: hand-set not-listed → tab select not-listed + clear banner
  let bd4 = fakeDoc(); global.document = bd4;
  const bl4 = prefillLead('');
  BANNER.__set([bl4], 'L1'); BANNER.__setGate('');
  BANNER.setListingStatus('L1', 'not-listed');
  check('banner functional: hand-set not-listed writes tab select to not-listed',
    bd4.els.compListStatus.value === 'not-listed' && BANNER.__get().compGateAddr === LEAD_ADDR_6418);
  const h4 = BANNER.listingGateHtml(bl4);
  check('banner functional: hand-set not-listed → "✓ Not listed — clear to comp"',
    h4.indexOf('✓ Not listed — clear to comp') > 0);
  // case 5: tab stamped for ANOTHER address + stale not-listed record → not-checked
  let bd5 = fakeDoc(); global.document = bd5;
  bd5.getElementById('compListStatus').value = 'not-listed';
  const bl5 = prefillLead('not-listed');
  BANNER.__set([bl5], 'L1'); BANNER.__setGate('999 Other St, Birmingham, AL 35212');
  const h5 = BANNER.listingGateHtml(bl5);
  check('banner functional: tab on another address + stale not-listed record → not-checked',
    h5.indexOf('Listing status not checked') > 0 && h5.indexOf('Not listed — clear to comp') < 0);
  // case 6: blank record + blank tab → not-checked
  let bd6 = fakeDoc(); global.document = bd6;
  const bl6 = prefillLead('');
  BANNER.__set([bl6], 'L1'); BANNER.__setGate('');
  const h6 = BANNER.listingGateHtml(bl6);
  check('banner functional: blank record + blank tab → not-checked state',
    h6.indexOf('Listing status not checked') > 0 && h6.indexOf('Not listed — clear to comp') < 0);
}

/* ================= (d) BED/BATH-UNKNOWN MESSAGE — GAP 2 (Dec 5, 2026) =================
   The engine refuses to match comps when the subject record has no beds
   or no baths and returns a clear bedBathMessage — but loadCompsForAddress
   never read it, so Troy saw "No ownership records found" (false — the
   record WAS found) or "the feed may be thin" + a retry that can never
   help. The tab now shows the engine's message and skips the retry. */

const loadSrc = extractFn(scripts, 'loadCompsForAddress');
check('GAP 2 source: loadCompsForAddress found in index.html', !!loadSrc);
if (loadSrc) {
  check('GAP 2 source: Realie unknown signal is stashed',
    loadSrc.indexOf('realieBedBathUnknown') > 0);
  check('GAP 2 source: unknown signal is carried into d when no source produced a result',
    loadSrc.indexOf("d.error = 'bed_bath_unknown'") > 0);
  check('GAP 2 source: unknown branch runs before the not-matched message',
    loadSrc.indexOf("d.error === 'bed_bath_unknown'") > 0 &&
    loadSrc.indexOf("d.error === 'bed_bath_unknown'") < loadSrc.indexOf("'No ownership records found for this address"));
  check('GAP 2 source: engine bedBathMessage is shown, not the false texts',
    loadSrc.indexOf('bedBathMessage') > 0);
  check('GAP 2 source: unknown branch + no-rows defense both present',
    loadSrc.split('bed_bath_unknown').length - 1 >= 4);
  check('GAP 2 source: listing auto-fill still has a single call site (helper, not a second inline fetch)',
    scripts.split('fetchListingInsights((compDetailData').length - 1 === 1 &&
    loadSrc.indexOf('fireListingInsightsForLoad(addr)') > 0);
}

/* ================= (e) 303 ELIZABETH — SCREENED SET NEVER DISPLACED (Dec 5, 2026) =================
   Live failure: 303 Elizabeth St, Greenville, NC 27834 (subject 3bd/1ba,
   1,152 sqft, 1921) showed the Dec 2 trio — 517 McKinley 3bd/1ba $62,000 +
   1211 Fleming 2bd/1ba $74,500 + 1303 Colonial 2bd/1ba $120,000 — two 2bd
   comps for a 3bd subject. Two mechanisms: (1) the Realie Blobs cache
   served the pre-screen Dec 2 response verbatim (cache key v1,
   address-only — the v2 bump is pinned in realie-comps-regression.js);
   (2) the tab's count-only winner rule discarded a screened-short set
   for a set screened against DIFFERENT subject facts. The tab now ranks
   by verified exact matches FOR THE REFERENCE SUBJECT (the lead's known
   beds/baths when present, else the provider record's), strips a set-aside
   set instead of showing it, shows the lead's subject on the card, and
   carries the engine's shortfall message into the thin banner. */
const rankSrc = extractFn(scripts, 'rankCompCandidates');
check('303 source: rankCompCandidates found in index.html', !!rankSrc);
if (rankSrc) {
  check('303 source: ranking is subject-aware (a set screened for a different bed/bath ranks -1)',
    rankSrc.indexOf('subjectBeds != refBeds') > 0 && rankSrc.indexOf('subjectBaths != refBaths') > 0);
  check('303 source: both-unverified returns null (neither set wins)',
    rankSrc.indexOf('rM <= 0 && pM <= 0') > 0);
  check('303 source: unscreened (no bedBathMatch / matched null) ranks -1',
    rankSrc.indexOf('if(!bb) return -1') > 0 && rankSrc.indexOf('if(bb.matched == null) return -1') > 0);
  check('303 source: lots keep the count rule (skipped lot)',
    rankSrc.indexOf("skipped === 'lot'") > 0);
  check('303 source: ties keep Realie first',
    rankSrc.indexOf("return 'realie'; /* tie keeps Realie first */") > 0);
}
if (loadSrc) {
  check('303 source: the winner is the ranking against the reference subject (not the count rule)',
    loadSrc.indexOf('rankCompCandidates(rj, prData, refBeds, refBaths)') > 0);
  check('303 source: the old count-only Realie condition (>= 3 best) is gone from the loader',
    loadSrc.indexOf('(rj.comps.best || []).length >= 3') < 0);
  check('303 source: lead facts ride to data-api (caller facts on the provider URL)',
    loadSrc.indexOf("let prUrl = '/.netlify/functions/data-api?address='") > 0 &&
    loadSrc.indexOf("prUrl += '&' + k + '='") > 0);
  check('303 source: a set-aside set is context-only (compContextSales, no picks) and named (compSetAsideMsg)',
    loadSrc.indexOf('compContextSales(prData.comps.allSales') > 0 && loadSrc.indexOf('compSetAsideMsg') > 0);
  check('303 source: the lead\'s subject wins on the display (subjectBedsFromLead)',
    loadSrc.indexOf('subjectBedsFromLead') > 0);
  check('303 source: the reference subject is the lead\'s facts when present (lead wins)',
    loadSrc.indexOf('refBeds') > 0 && loadSrc.indexOf('Number(leadFacts.beds)') > 0);
}
check('303 source: calcComp thin gate shows the engine shortfall message (bbShort from compBedBathMatch)',
  !!calcCompSrc && calcCompSrc.indexOf('bbShort') > 0 && calcCompSrc.indexOf('compBedBathMatch') > 0);

/* ---- (e) fixtures: the 303 trio + engine responses ---- */
const E303 = '303 Elizabeth St, Greenville, NC 27834';
const MCKINLEY_303 = { address: '517 McKinley St, Greenville, NC 27834', amount: 62000, beds: 3, baths: 1, sqft: 1152, ppsf: 62000 / 1152 };
const FLEMING_303 = { address: '1211 Fleming St, Greenville, NC 27834', amount: 74500, beds: 2, baths: 1, sqft: 1152, ppsf: 74500 / 1152 };
const COLONIAL_303 = { address: '1303 Colonial Ave, Greenville, NC 27834', amount: 120000, beds: 2, baths: 1, sqft: 1152, ppsf: 120000 / 1152 };
const EXACT_B_303 = { address: '303 Exact B St, Greenville, NC 27834', amount: 64000, beds: 3, baths: 1, sqft: 1152, ppsf: 64000 / 1152 };
const EXACT_C_303 = { address: '303 Exact C St, Greenville, NC 27834', amount: 66000, beds: 3, baths: 1, sqft: 1152, ppsf: 66000 / 1152 };
const TIE_A_303 = { address: '303 Tie Data A St, Greenville, NC 27834', amount: 61000, beds: 3, baths: 1, sqft: 1152, ppsf: 61000 / 1152 };
const TIE_B_303 = { address: '303 Tie Data B St, Greenville, NC 27834', amount: 63000, beds: 3, baths: 1, sqft: 1152, ppsf: 63000 / 1152 };
const TIE_C_303 = { address: '303 Tie Data C St, Greenville, NC 27834', amount: 65000, beds: 3, baths: 1, sqft: 1152, ppsf: 65000 / 1152 };
const LOT_A_303 = { address: '303 Lot A St, Greenville, NC 27834', amount: 15000, beds: null, baths: null, sqft: null, ppsf: null };
const LOT_B_303 = { address: '303 Lot B St, Greenville, NC 27834', amount: 18000, beds: null, baths: null, sqft: null, ppsf: null };
const LOT_C_303 = { address: '303 Lot C St, Greenville, NC 27834', amount: 20000, beds: null, baths: null, sqft: null, ppsf: null };
function bb303(beds, baths, matched, shortfall) {
  return {
    subjectBeds: beds, subjectBaths: baths, matched: matched, required: 3, shortfall: shortfall, skipped: null,
    message: shortfall ? ('Only ' + matched + ' verified ' + beds + 'bd/' + baths + 'ba match' + (matched === 1 ? '' : 'es') + ' — need 3 exact matches for MAO/LAO (no bigger-house substitutes)') : null,
  };
}
function prop303(beds, baths, type, sqft) {
  return { beds: beds, baths: baths, sqft: (sqft === undefined ? 1152 : sqft), yearBuilt: 1921, propertyType: type || 'Single Family', latitude: 35.6, longitude: -77.37, address: E303 };
}
function comps303(best, excluded, bb) {
  const confText = (bb && bb.shortfall)
    ? 'LOW — ' + bb.message + '; do not lock a number on this set'
    : 'MEDIUM — 3 comps used, deviations noted per comp';
  return {
    criteria: 'test', candidateCount: bb ? bb.matched : best.length,
    returnedCount: best.length,
    indication: best.length ? Math.round(best.reduce((s, c) => s + c.amount, 0) / best.length) : null,
    confidence: best.length >= 3 ? 'MEDIUM' : 'LOW', confidenceText: confText,
    best: best, excluded: excluded || [], upperPocket: [], asIsAnchor: null, unverified: [],
    bedBathMatch: bb === undefined ? null : bb,
  };
}
function resp303(source, property, comps, matched) {
  return { matched: matched !== false, source: source, address: E303, property: property, comps: comps };
}
function mismatchExcl(comp, subjBeds, subjBaths) {
  return { address: comp.address, amount: comp.amount, reason: 'bed/bath mismatch — comp ' + comp.beds + 'bd/' + comp.baths + 'ba vs subject ' + subjBeds + 'bd/' + subjBaths + 'ba (exact match required)' };
}
function lotComps303(best) {
  return {
    criteria: 'test', candidateCount: best.length, returnedCount: best.length,
    indication: best.length ? Math.round(best.reduce((s, c) => s + c.amount, 0) / best.length) : null,
    confidence: best.length >= 3 ? 'MEDIUM' : 'LOW',
    confidenceText: best.length >= 3 ? 'MEDIUM — 3 comps used' : 'LOW — fewer than 3 usable comps',
    best: best, excluded: [], upperPocket: [], asIsAnchor: null, unverified: [],
    bedBathMatch: { subjectBeds: null, subjectBaths: null, matched: null, required: 3, shortfall: false, skipped: 'lot', message: null },
  };
}

function extractFnAsync(src, name){
  const i = src.indexOf('async function ' + name + '(');
  if(i < 0) return null;
  let depth = 0, j = src.indexOf('{', i);
  do{ if(src[j] === '{') depth++; else if(src[j] === '}') depth--; j++; }while(depth > 0 && j < src.length);
  return src.slice(i, j);
}

const UNKNOWN_MSG = 'bed/bath unknown — comps not matched: the subject record has no beds on record, so no exact bed/bath match is possible. Supply the beds and baths and re-run; MAO/LAO withheld until then.';
const UNKNOWN_PROP = { sqft: 1100, latitude: 33.52, longitude: -86.81, beds: null, baths: null, address: 'Unknown Beds House, Birmingham, AL 35212' };
const THIN_PROP = { sqft: 1100, latitude: 33.52, longitude: -86.81, beds: 3, baths: 2, address: 'Thin Feed House, Birmingham, AL 35212' };

async function loadTests(){
  /* ---- (d) factory: REAL loadCompsForAddress + REAL calcComp, stubbed renderers ---- */
  const loadFns = [
    extractFnAsync(scripts, 'loadCompsForAddress'),
    extractFn(scripts, 'rankCompCandidates'),
    extractFn(scripts, 'compThinSubjectMessage'), /* Dec 8, 2026 — thin-subject shortfall message */
    extractFn(scripts, 'compAllSalesRows'), /* Dec 8, 2026 ~9:47 PM — all sales, starred exact */
    extractFn(scripts, 'compContextSales'),
    extractFn(scripts, 'fireListingInsightsForLoad'),
    extractFn(scripts, 'addressHasZip'),
    extractFn(scripts, 'calcComp'),
    extractFn(scripts, 'compPickAvg'),
    extractFn(scripts, 'compPickedRows'),
    extractFn(scripts, 'compPickedCount'),
    extractFn(scripts, 'compLoadForAddr'),
    extractFn(scripts, 'compArvDivergence'),
    extractFn(scripts, 'compArvIsManual'),
    extractFn(scripts, 'compTier'),
    extractFn(scripts, 'compRepairsValue'),
    extractFn(scripts, 'compListingGroupSet'),
    extractFn(scripts, 'compPassStatus'),
    extractFn(scripts, 'compPassReason'),
    extractFn(scripts, 'compStatus'),
    extractFn(scripts, 'compStatusLabel'),
    extractFn(scripts, 'compFmtDate'),
    extractFn(scripts, 'esc')
  ];
  check('GAP 2 functional: loadCompsForAddress + calcComp + helpers found in index.html',
    loadFns.every(Boolean));
  if (loadFns.some(function(f){ return !f; })) return;
  const pre = [
    'let compRows = [], compPicks = [], compExcludedRows = [], compLoadedAddr = "", compLastAddr = "", compSubjectLat = null, compSubjectLng = null, compConfidence = "", compConfidenceText = "", compBedBathMatch = null, compSubjectSqft = null, compSubjectAvm = null, compSubjectBeds = null, compDetailData = null, compStabilityWarns = [], compPrevLoads = {}, compDataSource = "", compListingAddr = "", compLeadFacts = null, compLeadId = null, compGateAddr = "", compMortFreeClear = false, compPropType = "house";',
    'var __renderCalls = [];',
    'function fmtDate(v){ return String(v || ""); }',
    'function resetCompFilters(){}',
    'function resetCompMortgage(){}',
    'function renderCompSubjectCard(prop, addr){ __renderCalls.push({ fn: "subjectCard", prop: prop, addr: addr }); }',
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
    'function geocodeMissingCompRows(){}'
  ].join('\n');
  const L = new Function(pre + '\n' + loadFns.join('\n') + '\nreturn { loadCompsForAddress: loadCompsForAddress, calcComp: calcComp, __get: function(){ return { rows: compRows, picks: compPicks, loadedAddr: compLoadedAddr, subjectBeds: compSubjectBeds, detailData: compDetailData, renderCalls: __renderCalls, bedBathMatch: compBedBathMatch, dataSource: compDataSource, confidenceText: compConfidenceText }; }, __setLeadFacts: function(f){ compLeadFacts = f; }, __setState: function(s){ if(s.rows !== undefined) compRows = s.rows; if(s.picks !== undefined) compPicks = s.picks; if(s.loadedAddr !== undefined) compLoadedAddr = s.loadedAddr; if(s.subjectBeds !== undefined) compSubjectBeds = s.subjectBeds; if(s.subjectSqft !== undefined) compSubjectSqft = s.subjectSqft; } };')();

  let fetchCalls = [];
  function okResp(body){ return { ok: true, status: 200, json: async function(){ return body; } }; }
  function failResp(){ return { ok: false, status: 404, json: async function(){ return {}; } }; }
  function fakeFetch(url){
    fetchCalls.push(url);
    const addr = decodeURIComponent(((url.split('address=')[1] || '').split('&')[0] || ''));
    if(url.indexOf('realie-comps') >= 0){
      if(addr.indexOf('Unknown Beds') >= 0) return Promise.resolve(okResp({ matched: false, error: 'bed_bath_unknown', bedBathUnknown: true, bedBathMessage: UNKNOWN_MSG, property: UNKNOWN_PROP, address: addr, source: 'realie' }));
      if(addr.indexOf('Realie Only Unknown') >= 0) return Promise.resolve(okResp({ matched: false, error: 'bed_bath_unknown', bedBathUnknown: true, bedBathMessage: UNKNOWN_MSG, property: UNKNOWN_PROP, address: addr, source: 'realie' }));
      if(addr.indexOf('Thin Feed') >= 0) return Promise.resolve(okResp({ matched: true, property: THIN_PROP, comps: null, address: addr, source: 'realie' }));
      if(addr.indexOf('303 Elizabeth') >= 0) return Promise.resolve(okResp(resp303('realie', prop303(3, 1), comps303([Object.assign({}, MCKINLEY_303)], [mismatchExcl(FLEMING_303, 3, 1), mismatchExcl(COLONIAL_303, 3, 1)], bb303(3, 1, 1, true)))));
      if(addr.indexOf('303 Exact Data') >= 0) return Promise.resolve(okResp(resp303('realie', prop303(3, 1), comps303([Object.assign({}, MCKINLEY_303)], [mismatchExcl(FLEMING_303, 3, 1), mismatchExcl(COLONIAL_303, 3, 1)], bb303(3, 1, 1, true)))));
      if(addr.indexOf('303 Tie') >= 0) return Promise.resolve(okResp(resp303('realie', prop303(3, 1), comps303([Object.assign({}, MCKINLEY_303), Object.assign({}, EXACT_B_303), Object.assign({}, EXACT_C_303)], [], bb303(3, 1, 3, false)))));
      if(addr.indexOf('303 Stale') >= 0) return Promise.resolve(okResp(resp303('realie', prop303(3, 1), comps303([Object.assign({}, MCKINLEY_303), Object.assign({}, FLEMING_303), Object.assign({}, COLONIAL_303)], [], null)))); /* stale shape: bedBathMatch null (pre-screen response) */
      if(addr.indexOf('303 Set Aside') >= 0) return Promise.resolve(okResp(resp303('realie', prop303(2, 1), comps303([Object.assign({}, FLEMING_303), Object.assign({}, COLONIAL_303)], [mismatchExcl(MCKINLEY_303, 2, 1)], bb303(2, 1, 2, true)))));
      if(addr.indexOf('303 Lot') >= 0) return Promise.resolve(okResp(resp303('realie', prop303(null, null, 'Vacant Land', null), lotComps303([Object.assign({}, LOT_A_303), Object.assign({}, LOT_B_303), Object.assign({}, LOT_C_303)]))));
      if(addr.indexOf('303 No Lead') >= 0) return Promise.resolve(okResp(resp303('realie', prop303(3, 1), comps303([Object.assign({}, MCKINLEY_303)], [mismatchExcl(FLEMING_303, 3, 1), mismatchExcl(COLONIAL_303, 3, 1)], bb303(3, 1, 1, true)))));
      return Promise.resolve(failResp());
    }
    if(url.indexOf('data-api') >= 0){
      if(addr.indexOf('Unknown Beds') >= 0) return Promise.resolve(okResp({ matched: true, property: UNKNOWN_PROP, comps: null, bedBathUnknown: true, bedBathMessage: UNKNOWN_MSG, address: addr, source: 'data provider' }));
      if(addr.indexOf('Thin Feed') >= 0) return Promise.resolve(okResp({ matched: true, property: THIN_PROP, comps: null, address: addr, source: 'data provider' }));
      if(addr.indexOf('303 Elizabeth') >= 0) return Promise.resolve(okResp(resp303('data provider', prop303(2, 1), comps303([Object.assign({}, FLEMING_303), Object.assign({}, COLONIAL_303)], [mismatchExcl(MCKINLEY_303, 2, 1)], bb303(2, 1, 2, true)))));
      if(addr.indexOf('303 Exact Data') >= 0) return Promise.resolve(okResp(resp303('data provider', prop303(3, 1), comps303([Object.assign({}, MCKINLEY_303), Object.assign({}, EXACT_B_303), Object.assign({}, EXACT_C_303)], [], bb303(3, 1, 3, false)))));
      if(addr.indexOf('303 Tie') >= 0) return Promise.resolve(okResp(resp303('data provider', prop303(3, 1), comps303([Object.assign({}, TIE_A_303), Object.assign({}, TIE_B_303), Object.assign({}, TIE_C_303)], [], bb303(3, 1, 3, false)))));
      if(addr.indexOf('303 Stale') >= 0) return Promise.resolve(okResp(resp303('data provider', prop303(3, 1), comps303([Object.assign({}, MCKINLEY_303)], [mismatchExcl(FLEMING_303, 3, 1), mismatchExcl(COLONIAL_303, 3, 1)], bb303(3, 1, 1, true)))));
      if(addr.indexOf('303 Set Aside') >= 0) return Promise.resolve(okResp(resp303('data provider', prop303(2, 1), comps303([Object.assign({}, FLEMING_303), Object.assign({}, COLONIAL_303)], [mismatchExcl(MCKINLEY_303, 2, 1)], bb303(2, 1, 2, true)))));
      if(addr.indexOf('303 Lot') >= 0) return Promise.resolve(okResp(resp303('data provider', prop303(null, null, 'Vacant Land', null), lotComps303([Object.assign({}, LOT_A_303), Object.assign({}, LOT_B_303)]))));
      if(addr.indexOf('303 No Lead') >= 0) return Promise.resolve(okResp(resp303('data provider', prop303(2, 1), comps303([Object.assign({}, FLEMING_303), Object.assign({}, COLONIAL_303)], [mismatchExcl(MCKINLEY_303, 2, 1)], bb303(2, 1, 2, true)))));
      return Promise.resolve(failResp());
    }
    return Promise.resolve(failResp());
  }
  global.fetch = fakeFetch;
  try {
    // (d1) data-api unknown + Realie unknown → engine message, no retry, MAO/LAO withheld
    fetchCalls = [];
    let dd1 = fakeDoc(); global.document = dd1;
    dd1.getElementById('compListAddr').value = 'Unknown Beds House, Birmingham, AL 35212';
    dd1.getElementById('compResult').innerHTML = '<div>STALE MAO $100,000</div>';
    dd1.getElementById('compTierTable').innerHTML = '<div>STALE TIER</div>';
    await L.loadCompsForAddress();
    const msg1 = dd1.getElementById('compLoadMsg').textContent;
    check('GAP 2 functional: unknown bed/bath shows the engine message (not "no ownership records")',
      msg1 === UNKNOWN_MSG);
    check('GAP 2 functional: unknown bed/bath never shows the "feed may be thin" text',
      msg1.indexOf('feed') < 0 && msg1.indexOf('No ownership records') < 0);
    check('GAP 2 functional: unknown bed/bath skips the retry loop (2 fetches, not 4)',
      fetchCalls.length === 2);
    check('GAP 2 functional: unknown bed/bath withholds MAO/LAO (compResult empty)',
      dd1.getElementById('compResult').innerHTML === '');
    check('GAP 2 functional: unknown bed/bath withholds MAO/LAO (tier table empty)',
      dd1.getElementById('compTierTable').innerHTML === '');
    check('GAP 2 functional: unknown bed/bath still renders the subject card with the property',
      L.__get().renderCalls.some(function(c){ return c.fn === 'subjectCard' && c.prop && c.prop.sqft === 1100; }));
    // (d2) Realie-only unknown → engine message, no "No ownership records found"
    fetchCalls = [];
    let dd2 = fakeDoc(); global.document = dd2;
    dd2.getElementById('compListAddr').value = 'Realie Only Unknown House, Birmingham, AL 35212';
    await L.loadCompsForAddress();
    const msg2 = dd2.getElementById('compLoadMsg').textContent;
    check('GAP 2 functional: Realie-only unknown shows the engine message',
      msg2 === UNKNOWN_MSG);
    check('GAP 2 functional: Realie-only unknown never says "No ownership records found"',
      msg2.indexOf('No ownership records') < 0);
    check('GAP 2 functional: Realie-only unknown skips the retry loop',
      fetchCalls.length === 2);
    // (d3) control: subject found, feed thin. Dec 8, 2026 (825 18th
    // Pl SW): no retry loop — re-running the same exact screen 1.2s
    // later returns the same shortfall and burns another lookup. The
    // house-found shortfall message shows instead (see
    // comp-thin-subject-regression.js).
    fetchCalls = [];
    let dd3 = fakeDoc(); global.document = dd3;
    dd3.getElementById('compListAddr').value = 'Thin Feed House, Birmingham, AL 35212';
    await L.loadCompsForAddress();
    const msg3 = dd3.getElementById('compLoadMsg').textContent;
    check('GAP 2 functional: thin feed (control) shows house-found shortfall, no retry',
      fetchCalls.length === 2 && msg3.indexOf('House found — 0 verified exact 3bd/2ba matches (need 3)') === 0, msg3);
    // (d4) E2 functional: blank listing status withholds stale MAO/LAO; hand-set not-listed lifts it
    let dd4 = fakeDoc(); global.document = dd4;
    dd4.getElementById('compListAddr').value = LEAD_ADDR_6418;
    dd4.getElementById('compListStatus').value = '';
    dd4.getElementById('compARV').value = '195000';
    dd4.getElementById('compResult').innerHTML = '<div>STALE MAO $100,000</div>';
    dd4.getElementById('compTierTable').innerHTML = '<div>STALE TIER</div>';
    L.__setState({ rows: [
      { address: 'A1', amount: 80000, ppsf: 90, sqft: 889, beds: 2, baths: 1 },
      { address: 'A2', amount: 90000, ppsf: 90, sqft: 1000, beds: 2, baths: 1 },
      { address: 'A3', amount: 93000, ppsf: 90, sqft: 1033, beds: 2, baths: 1 }
    ], picks: ['A1','A2','A3'], loadedAddr: LEAD_ADDR_6418, subjectSqft: 1000 });
    L.calcComp();
    check('E2 functional: blank listing status wipes stale MAO/LAO from the result',
      dd4.getElementById('compResult').innerHTML === '');
    check('E2 functional: blank listing status wipes the tier table',
      dd4.getElementById('compTierTable').innerHTML === '');
    check('E2 functional: blank listing status shows the not-checked gate line',
      dd4.getElementById('compGateMsg').innerHTML.indexOf('not checked') > 0);
    dd4.getElementById('compListStatus').value = 'not-listed';
    L.calcComp();
    check('E2 functional: hand-set not-listed lifts the withhold and renders MAO/LAO',
      dd4.getElementById('compResult').innerHTML.length > 50 && /\$\d/.test(dd4.getElementById('compResult').innerHTML));

    // ---- (e) 303 ELIZABETH functional ----
    const LEAD_303 = { beds: 3, baths: 1, sqft: 1152, yearBuilt: 1921, propertyType: 'Single Family' };
    function lastSubjectCard() {
      const cards = L.__get().renderCalls.filter(function (c) { return c.fn === 'subjectCard'; });
      return cards.length ? cards[cards.length - 1].prop : null;
    }
    // (e1) The live failure, fixed: lead knows 3bd/1ba, provider record
    // says 2bd/1ba. Realie's 1 verified 3bd match wins over the data-api
    // 2bd set; McKinley only, shortfall shown, MAO/LAO withheld.
    fetchCalls = [];
    let dde1 = fakeDoc(); global.document = dde1;
    dde1.getElementById('compListAddr').value = E303;
    dde1.getElementById('compListStatus').value = 'not-listed';
    dde1.getElementById('compResult').innerHTML = '<div>STALE MAO $100,000</div>';
    L.__setLeadFacts({ address: E303, facts: Object.assign({}, LEAD_303) });
    await L.loadCompsForAddress();
    const st1 = L.__get();
    check('303 (e1): Realie screened-short set wins (source Realie+PR), data-api 2bd set set aside',
      st1.dataSource === 'Realie+PR', 'source=' + st1.dataSource);
    check('303 (e1): picks are McKinley only — no 2bd substitutes',
      JSON.stringify(st1.picks) === JSON.stringify([MCKINLEY_303.address]), 'picks=' + JSON.stringify(st1.picks));
    check('303 (e1): subject card shows the lead\'s 3bd, note discloses the provider override',
      lastSubjectCard() && lastSubjectCard().beds === 3 &&
      dde1.getElementById('compAssumedNote').textContent.indexOf('Beds/baths from the lead record') >= 0 &&
      dde1.getElementById('compAssumedNote').textContent.indexOf('2bd/1ba') >= 0,
      'card beds=' + (lastSubjectCard() && lastSubjectCard().beds) + ' note=' + dde1.getElementById('compAssumedNote').textContent);
    check('303 (e1): shortfall reaches the screen (confidence + thin banner), MAO/LAO withheld, no divergence banner',
      st1.confidenceText.indexOf('Only 1 verified 3bd/1ba match') >= 0 &&
      dde1.getElementById('compResult').innerHTML.indexOf('Only 1 verified 3bd/1ba match') >= 0 &&
      dde1.getElementById('compResult').innerHTML.indexOf('THIN COMPS') >= 0 &&
      dde1.getElementById('compResult').innerHTML.indexOf('ARV METHODS DIVERGE') < 0 &&
      dde1.getElementById('compResult').innerHTML.indexOf('MAO (ceiling)') < 0,
      'conf=' + st1.confidenceText + ' result=' + dde1.getElementById('compResult').innerHTML.slice(0, 220));
    check('303 (e1): both engines received the lead\'s known facts (beds=3, not the provider\'s 2bd)',
      fetchCalls.some(function (u) { return u.indexOf('data-api') >= 0 && u.indexOf('beds=3') >= 0 && u.indexOf('baths=1') >= 0; }) &&
      fetchCalls.some(function (u) { return u.indexOf('realie-comps') >= 0 && u.indexOf('beds=3') >= 0 && u.indexOf('beds=2') < 0; }),
      'urls=' + fetchCalls.join(' | '));
    check('303 (e1): the winning set\'s bedBathMatch is stashed (matched=1, shortfall)',
      st1.bedBathMatch && st1.bedBathMatch.matched === 1 && st1.bedBathMatch.shortfall === true,
      JSON.stringify(st1.bedBathMatch));
    // (e2) More verified matches win: data-api 3-exact (same 3bd subject)
    // beats Realie 1-exact — the set prices MAO/LAO.
    fetchCalls = [];
    let dde2 = fakeDoc(); global.document = dde2;
    dde2.getElementById('compListAddr').value = '303 Exact Data St, Greenville, NC 27834';
    dde2.getElementById('compListStatus').value = 'not-listed';
    L.__setLeadFacts({ address: '303 Exact Data St, Greenville, NC 27834', facts: Object.assign({}, LEAD_303) });
    await L.loadCompsForAddress();
    const st2 = L.__get();
    check('303 (e2): more verified matches win — data-api 3-exact beats Realie 1-exact',
      st2.dataSource === 'data provider', 'source=' + st2.dataSource);
    check('303 (e2): picks are the data-api 3-exact set',
      JSON.stringify(st2.picks) === JSON.stringify([MCKINLEY_303.address, EXACT_B_303.address, EXACT_C_303.address]),
      'picks=' + JSON.stringify(st2.picks));
    check('303 (e2): full verified set prices MAO/LAO (not withheld)',
      dde2.getElementById('compResult').innerHTML.indexOf('MAO (ceiling)') >= 0,
      dde2.getElementById('compResult').innerHTML.slice(0, 200));
    // (e3) Tie keeps Realie first: both engines 3-exact for the same 3bd subject.
    fetchCalls = [];
    let dde3 = fakeDoc(); global.document = dde3;
    dde3.getElementById('compListAddr').value = '303 Tie St, Greenville, NC 27834';
    dde3.getElementById('compListStatus').value = 'not-listed';
    L.__setLeadFacts({ address: '303 Tie St, Greenville, NC 27834', facts: Object.assign({}, LEAD_303) });
    await L.loadCompsForAddress();
    const st3 = L.__get();
    check('303 (e3): tie keeps Realie first (both 3-exact)',
      st3.dataSource === 'Realie+PR' &&
      JSON.stringify(st3.picks) === JSON.stringify([MCKINLEY_303.address, EXACT_B_303.address, EXACT_C_303.address]),
      'source=' + st3.dataSource + ' picks=' + JSON.stringify(st3.picks));
    // (e4) A stale unscreened Realie trio (no bedBathMatch) cannot win on
    // count — the data-api 1-exact set wins instead.
    fetchCalls = [];
    let dde4 = fakeDoc(); global.document = dde4;
    dde4.getElementById('compListAddr').value = '303 Stale St, Greenville, NC 27834';
    dde4.getElementById('compListStatus').value = 'not-listed';
    L.__setLeadFacts({ address: '303 Stale St, Greenville, NC 27834', facts: Object.assign({}, LEAD_303) });
    await L.loadCompsForAddress();
    const st4 = L.__get();
    check('303 (e4): unscreened cached trio set aside — data-api 1-exact wins',
      st4.dataSource === 'data provider' &&
      JSON.stringify(st4.picks) === JSON.stringify([MCKINLEY_303.address]),
      'source=' + st4.dataSource + ' picks=' + JSON.stringify(st4.picks));
    check('303 (e4): the kept set\'s shortfall shows (thin banner, no trio)',
      dde4.getElementById('compResult').innerHTML.indexOf('Only 1 verified 3bd/1ba match') >= 0 &&
      dde4.getElementById('compResult').innerHTML.indexOf('THIN COMPS') >= 0,
      dde4.getElementById('compResult').innerHTML.slice(0, 200));
    // (e5) Both sets screened for the WRONG subject (2bd) vs the lead's
    // 3bd — both set aside: no comps, set-aside named, no retry loop.
    fetchCalls = [];
    let dde5 = fakeDoc(); global.document = dde5;
    dde5.getElementById('compListAddr').value = '303 Set Aside St, Greenville, NC 27834';
    dde5.getElementById('compListStatus').value = 'not-listed';
    dde5.getElementById('compResult').innerHTML = '<div>STALE MAO $100,000</div>';
    L.__setLeadFacts({ address: '303 Set Aside St, Greenville, NC 27834', facts: Object.assign({}, LEAD_303) });
    await L.loadCompsForAddress();
    const st5 = L.__get();
    const msg5 = dde5.getElementById('compLoadMsg').textContent;
    check('303 (e5): both-set-aside shows the set-aside truth, not a substitute set',
      msg5.indexOf('No verified 3bd/1ba matches') >= 0 && msg5.indexOf('screened for 2bd/1ba') >= 0,
      'msg=' + msg5);
    check('303 (e5): set-aside skips the retry loop (2 fetches, not 4)',
      fetchCalls.length === 2, 'fetchCalls=' + fetchCalls.length);
    check('303 (e5): set-aside withholds MAO/LAO (thin banner, no ceiling) but keeps the subject card (lead\'s 3bd)',
      dde5.getElementById('compResult').innerHTML.indexOf('THIN COMPS') >= 0 &&
      dde5.getElementById('compResult').innerHTML.indexOf('Ceiling (MAO)') < 0 &&
      lastSubjectCard() && lastSubjectCard().beds === 3,
      'result=' + dde5.getElementById('compResult').innerHTML + ' card beds=' + (lastSubjectCard() && lastSubjectCard().beds));
    check('303 (e5): no picks survive a set-aside',
      JSON.stringify(st5.picks) === JSON.stringify([]), 'picks=' + JSON.stringify(st5.picks));
    // (e6) Lots keep the count rule: Realie 3-lot beats data-api 2-lot.
    fetchCalls = [];
    let dde6 = fakeDoc(); global.document = dde6;
    dde6.getElementById('compListAddr').value = '303 Lot St, Greenville, NC 27834';
    dde6.getElementById('compListStatus').value = 'not-listed';
    L.__setLeadFacts(null);
    await L.loadCompsForAddress();
    const st6 = L.__get();
    check('303 (e6): lots keep the count rule — Realie 3-lot wins',
      st6.dataSource === 'Realie+PR' &&
      JSON.stringify(st6.picks) === JSON.stringify([LOT_A_303.address, LOT_B_303.address, LOT_C_303.address]),
      'source=' + st6.dataSource + ' picks=' + JSON.stringify(st6.picks));
    // (e7) No lead facts — the provider record is the reference: the
    // data-api 2bd set wins and the display stays consistently 2bd.
    fetchCalls = [];
    let dde7 = fakeDoc(); global.document = dde7;
    dde7.getElementById('compListAddr').value = '303 No Lead St, Greenville, NC 27834';
    dde7.getElementById('compListStatus').value = 'not-listed';
    L.__setLeadFacts(null);
    await L.loadCompsForAddress();
    const st7 = L.__get();
    check('303 (e7): no lead facts — provider record is the reference, data-api 2bd set wins',
      st7.dataSource === 'data provider' &&
      JSON.stringify(st7.picks) === JSON.stringify([FLEMING_303.address, COLONIAL_303.address]),
      'source=' + st7.dataSource + ' picks=' + JSON.stringify(st7.picks));
    check('303 (e7): display stays consistently 2bd (no lead to override) with the 2bd shortfall shown',
      lastSubjectCard() && lastSubjectCard().beds === 2 &&
      st7.confidenceText.indexOf('Only 2 verified 2bd/1ba matches') >= 0 &&
      dde7.getElementById('compResult').innerHTML.indexOf('Only 2 verified 2bd/1ba matches') >= 0,
      'card beds=' + (lastSubjectCard() && lastSubjectCard().beds) + ' conf=' + st7.confidenceText);
  } finally {
    delete global.fetch;
  }
}

(async function main(){
  await loadTests();
  console.log('\ncomp-gates: ' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})();
