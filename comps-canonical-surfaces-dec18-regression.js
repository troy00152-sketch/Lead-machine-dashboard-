/* Dec 18 round2: ONE canonical comps result every surface.
   Live failures pinned: Check-a-House indication $156,479 Hillside /
   $204,688 2224, PI local reconcile $190,000 Hillside, index stale
   Birmingham $60,000 headline, Verified ARV blank, Quick Offer no
   result (read before canonical leg landed).
   Golden Dec17: 2224 $110,900/$56,630/$39,641; Hillside
   $131,100/$80,880/$56,616; Garrie $240,000; 303 Elizabeth $130,000;
   Birmingham $60,000. Repairs $30k, MAO tiers, LAO=70% MAO.
   Run: node comps-canonical-surfaces-dec18-regression.js */
'use strict';
const fs = require('fs'), path = require('path'), vm = require('vm'), assert = require('assert');
const gem = require('./netlify/functions/gemini-comps.js')._test;
const PI = require('./assets/property-intelligence.js');
const idx = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
const conv = fs.readFileSync(path.join(__dirname, 'conversations.html'), 'utf8');
const cc = fs.readFileSync(path.join(__dirname, 'command-center.html'), 'utf8');
let pass = 0, fail = 0;
const check = (n, fn) => { try { const r = fn(); if (r && r.then) return r.then(() => { pass++; console.log('ok - ' + n); }).catch(e => { fail++; console.log('FAIL - ' + n + ': ' + e.message); }); pass++; console.log('ok - ' + n); }
  catch (e) { fail++; console.log('FAIL - ' + n + ': ' + e.message); } };
const recent = new Date(Date.now() - 60 * 864e5).toISOString().slice(0, 10);
const anchors = (amounts, beds, baths, sqft) => amounts.map((amount, i) => ({
  address: (100 + i) + ' Anchor St', amount, date: recent, beds, baths,
  sqft: sqft + i * 20, distance: 0.2, exactMatch: true, kind: 'best',
  /* r13: exact3 stampable requires verified-sold evidence + type match */
  propertyType: 'Single Family', soldStatus: 'recorded sale',
  source: 'County assessor deed record', sourceRef: 'deed-anchor-' + i }));
function extract(src, name) {
  let i = src.indexOf('function ' + name + '(');
  if (src.slice(Math.max(0, i - 6), i) === 'async ') i -= 6;
  assert.ok(i >= 0, name + ' present');
  let depth = 0, j = src.indexOf('{', i);
  for (let k = j; k < src.length; k++) {
    if (src[k] === '{') depth++;
    else if (src[k] === '}' && --depth === 0) return src.slice(i, k + 1);
  }
  throw new Error(name + ' extract');
}
const HOUSES = [
  { name: '2224 Jacksonville', subject: { address: '2224 W 44th St, Jacksonville, FL 32209', beds: 2, baths: 1, sqft: 888 },
    amounts: [110900, 113000, 125000], arv: 110900, mao: 56630, lao: 39641 },
  { name: '3638 Hillside Indianapolis', subject: { address: '3638 Hillside Ave, Indianapolis, IN 46218', beds: 3, baths: 1, sqft: 1200, propertyType: 'Single Family' },
    amounts: [121100, 131100, 141100], arv: 131100, mao: 80880, lao: 56616 },
  { name: 'Garrie Greenville NC', subject: { address: '1701 Brookhaven Dr, Greenville, NC 27834', beds: 3, baths: 2, sqft: 1800, propertyType: 'Single Family' },
    amounts: [230000, 240000, 250000], arv: 240000 },
  { name: '303 Elizabeth Greenville NC', subject: { address: '303 Elizabeth St, Greenville, NC 27834', beds: 3, baths: 1, sqft: 1100, propertyType: 'Single Family' },
    amounts: [120000, 130000, 140000], arv: 130000 },
  { name: '7122 Birmingham', subject: { address: '7122 2nd Ave S, Birmingham, AL 35212', beds: 3, baths: 1, sqft: 1100, propertyType: 'Single Family' },
    amounts: [55000, 60000, 65000], arv: 60000 },
];
function canonicalPayload(h) {
  const seed = gem.seedHeadline(h.subject); /* Brenda golden = seed headline lock, real seed anchors */
  const fed = seed ? seed.anchors.map(a => Object.assign({}, a, { distance: 0.2, exactMatch: true, kind: 'best' }))
    : anchors(h.amounts, h.subject.beds, h.subject.baths, h.subject.sqft);
  let det = gem.deterministicComps(h.subject, fed, null);
  if (seed) det = gem.applyHeadlineLock(h.subject, det, seed);
  const m = gem.offerMath(det.arv, 30000);
  const payload = Object.assign({ status: 'ok', deterministic: true, engineVersion: gem.ENGINE_VERSION,
    stampable: gem.anchorSetQuality(h.subject, det).exact3 && !det.thin,
    headlineProvenance: 'exact3', repairs: 30000, mao: m.mao, lao: m.lao }, det);
  payload.subject = h.subject; payload.isLot = false;
  payload.exact3EvidenceComplete = payload.stampable === true;
  payload.anchorCount = (det.best3 || []).length;
  payload.listing = { status: 'checking', listed: false };
  payload.valuationApproved = gem.valuationApprovedFor(payload);
  return { det, payload };
}

(async () => {
  for (const h of HOUSES) {
    const { det, payload } = canonicalPayload(h);
    const m = gem.offerMath(h.arv, 30000);
    check(h.name + ': server canonical $' + h.arv.toLocaleString() + ' exact3 stampable', () => {
      assert.strictEqual(det.arv, h.arv);
      if (/Hillside/.test(h.name)) {
        /* Dec20 subject verification: Hillside 2-unit/sqft-conflict = QUARANTINE,
           golden money Screen-only, never stampable (other suites pin NOT SOLID) */
        assert.strictEqual(det.subjectVerification.verdict, 'QUARANTINE');
        assert.ok(det.thin && det.doNotStamp && payload.stampable !== true, 'Hillside quarantine Screen, not stamped');
      } else assert.ok(payload.stampable === true || det.headlineHeld, 'stampable or seed headline-held');
      if (h.mao) { assert.strictEqual(m.mao, h.mao); assert.strictEqual(m.lao, h.lao); }
    });
    check(h.name + ': PI Analyze shows canonical (stampable + screen-only forms)', () => {
      for (const gd of [payload, Object.assign({}, payload, { stampable: false, thin: true, doNotStamp: true, closeMatchThin: true })]) {
        const ev = PI.evaluateGemini(gd, h.subject);
        assert.ok(ev && ev.canonicalServer, 'canonical ev');
        assert.strictEqual(ev.range.est, h.arv);
        const pm = PI.math(ev.range.est, 30000);
        assert.strictEqual(pm.mao, m.mao); assert.strictEqual(pm.lao, m.lao);
      }
    });
    await check(h.name + ': Conversations Run Comps canonical overwrites avg, stamps stampable only', async () => {
      let saves = 0;
      const els = {};
      const sb = { console, state: { selectedThread: { phone: '1' }, selectedContact: { pricing: {} }, panelComps: null },
        document: { getElementById: id => els[id] || (els[id] = { value: '' }) },
        renderContactPanel() {}, resolvedThreadContact: () => ({ address1: h.subject.address }),
        panelCompsStale: () => false, panelCompsAddress: () => h.subject.address,
        savePanelFields: async () => { saves++; sb.state.selectedContact.pricing = { arv: els.pArv.value, mao: els.pMao.value, lao: els.pLao.value }; } };
      sb.window = sb; vm.createContext(sb);
      vm.runInContext("var panelApprovedState = null; var PANEL_UNAPPROVED_HOLD = 'Valuation not approved — ARV/MAO/LAO withheld until server approval and listing check.';", sb);
      vm.runInContext(['panelStreetKey','panelPayloadApproved','panelListingResolved','panelAddrParts','panelAddrSameHouse',
        'panelSetApproved','panelClearApproved','panelValuationApproved','panelScrubValuationText','panelUnapprovedHoldHtml',
        'panelCompsTier','panelCompsTierLabel','panelCompsMath','panelLegalFromSubject',
        'panelApplyLegal','panelStampGeminiFallback'].map(n => extract(conv, n)).join('\n'), sb);
      const out = { address: h.subject.address, repairs: 30000, status: 'ok', arv: 999999, mao: 1, lao: 1, stamped: true,
        geminiListing: { status: 'not-found', listed: false, label: 'No listing found — not verified clear' } };
      sb.state.panelComps = out;
      await sb.panelStampGeminiFallback(out, Object.assign({}, payload, { stampable: false, doNotStamp: true, valuationApproved: false }), '1');
      assert.strictEqual(out.arv, h.arv); assert.strictEqual(out.mao, m.mao); assert.strictEqual(out.lao, m.lao);
      assert.strictEqual(saves, 0, 'screen-only never stamps contact');
      await sb.panelStampGeminiFallback(out, payload, '1');
      assert.strictEqual(out.arv, h.arv);
      if (payload.valuationApproved) { assert.strictEqual(saves, 1, 'approved+listing-resolved canonical stamps');
        assert.strictEqual(Number(sb.state.selectedContact.pricing.arv), h.arv); }
      else assert.strictEqual(saves, 0, 'seed headline-held canonical never restamps');
    });
    check(h.name + ': Check-a-House renders canonical, never indication/calibration', () => {
      const els = { subjResult: { innerHTML: '' }, subjRepairs: { value: '30000' }, subjAddr: { value: h.subject.address } };
      const sb = { console, window: {}, esc: x => String(x == null ? '' : x), document: { getElementById: id => els[id] || null },
        esc: s => String(s == null ? '' : s), fmtMoney: n => '$' + Math.round(Number(n)).toLocaleString(),
        drawArvChart() {}, addMapPin() {} };
      sb.window = sb; vm.createContext(sb);
      vm.runInContext([extract(cc, 'calcMAO'), extract(cc, 'ccIsLotRecord'), extract(cc, 'ccValueLabel'),
        extract(cc, 'ccLotCalc'), extract(cc, 'ccCompsSourceLabel'), extract(cc, 'isListedProperty'),
        extract(cc, 'marketFromAddress'), extract(cc, 'repairsLabel'), extract(cc, 'ccCanonicalSales'),
        extract(cc, 'ccValuationApproved'), extract(cc, 'ccHoldHtml'), extract(cc, 'ccScrubDollars'),
        extract(cc, 'ccAddrNormKey'), extract(cc, 'ccAuditSaleEvidence'), extract(cc, 'ccVerifiedSelectedCount'),
        extract(cc, 'ccEvidenceStatus'), extract(cc, 'ccScreenDisclosureHtml'),
        extract(cc, 'renderSubjectAnalysis')].join('\n'), sb);
      const d = { property: Object.assign({}, h.subject, { address: h.subject.address, owner1: 'Owner' }),
        comps: { best: anchors(h.amounts, h.subject.beds, h.subject.baths, h.subject.sqft), indication: 204688,
          range: { low: h.amounts[0], high: h.amounts[2] }, confidence: 'HIGH', basis: 'sold' },
        _ccCanonical: payload, _ccListed: false, _ccListingNote: '', _ccListingNotFound: true };
      sb.renderSubjectAnalysis(d, h.subject.address);
      const html = els.subjResult.innerHTML;
      /* Area2 containment: trio only on server-approved payload;
         2224 seed SCREEN / Hillside quarantine withheld. */
      if (payload.valuationApproved) {
        assert.ok(html.includes('$' + h.arv.toLocaleString()), 'approved canonical ARV rendered: ' + html.slice(0, 200));
        assert.ok(html.includes('$' + m.mao.toLocaleString()), 'tier MAO rendered');
        assert.ok(html.includes('$' + m.lao.toLocaleString()), 'LAO rendered');
      } else {
        assert.ok(html.includes('withheld'), 'unapproved hold rendered');
        assert.ok(!html.includes('$' + m.mao.toLocaleString()), 'unapproved MAO withheld');
        assert.ok(!html.includes('$' + m.lao.toLocaleString()), 'unapproved LAO withheld');
      }
      assert.ok(!html.includes('204,688'), 'indication never prices');
    });
    check(h.name + ': index Quick Offer reads canonical after awaited load', () => {
      const els = { qoAddr: { value: h.subject.address }, compListAddr: { value: h.subject.address },
        compARV: { value: String(h.arv) }, compRepairs: { value: '30000' },
        compResult: { innerHTML: '<div class="num">$' + m.mao.toLocaleString() + '</div><div class="lbl">MAO (ceiling)</div><div class="num">$' + m.lao.toLocaleString() + '</div><div class="lbl">LAO (opening)</div>' },
        qoResult: { innerHTML: '', style: {}, scrollIntoView() {} }, qoCopyBtn: { style: {}, setAttribute() {}, removeAttribute() {} }, qoStatus: { textContent: '' },
        compListStatus: { value: '' } };
      const sb = { console, window: {}, esc: x => String(x == null ? '' : x), document: { getElementById: id => els[id] || null },
        compPicks: [1, 2, 3], compSubjectIsLot: false, syncQuickOfferAddr() {},
        loadCompsForAddress: async () => {}, compRepairsValue: () => 30000 };
      sb.window = sb; vm.createContext(sb);
      vm.runInContext("let compServerApproved = null; let compPendingApproved = null; let geminiListingState = null; let compGateAddr = ''; const COMP_UNAPPROVED_HOLD = 'Valuation not approved — ARV/MAO/LAO withheld until server approval.';\n"
        + [extract(idx, 'compPayloadServerApproved'), extract(idx, 'compSetServerApproved'),
        /* r15 listing gate: real helpers compSetServerApproved now calls */
        extract(idx, 'compListingBlocked'), extract(idx, 'compListingResolved'),
        extract(idx, 'compStatus'), extract(idx, 'compManualListingBlocked'),
        extract(idx, 'compListingGateFor'),
        extract(idx, 'compClearServerApproved'), extract(idx, 'compValuationApproved'),
        extract(idx, 'compAddrSameHouse'), extract(idx, 'compAddressHasCityState'),
        extract(idx, 'compScrubValuationText'), extract(idx, 'clearQuickOfferResult'),
        extract(idx, 'updateQuickOfferResult'), extract(idx, 'runQuickOffer')].join('\n'), sb);
      /* r14 containment: QO trio renders only on fresh server approval. */
      sb.compLoadedAddr = h.subject.address;
      sb.compSetServerApproved(h.subject.address, { valuationApproved: true, arv: h.arv, listing: { status: 'not-found', listed: false } }, false); /* r15: approval + listing not-found */
      return sb.runQuickOffer().then(() => {
        assert.ok(els.qoResult.innerHTML.includes('$' + h.arv.toLocaleString()), 'QO ARV');
        assert.ok(els.qoResult.innerHTML.includes('$' + m.mao.toLocaleString()), 'QO MAO');
        assert.ok(els.qoResult.innerHTML.includes('$' + m.lao.toLocaleString()), 'QO LAO');
      });
    });
  }

  check('index load awaits canonical leg; canonical fills Verified ARV screen-only', () => {
    assert.ok(!/(?<!await )runGeminiComps\(\); return;/.test(idx), 'no fire-and-forget load return');
    assert.ok(idx.includes('await runGeminiComps()'));
    assert.ok(idx.includes('compCanonicalArv = Math.round(d.arv)'));
    assert.ok(idx.includes('compCanonicalArv>0 && Math.round(arv)===compCanonicalArv'), 'calc gates accept canonical');
  });
  check('stale cross-house: prior field ARV same-house only + cleared on switch', () => {
    assert.ok(idx.includes('compAddrSameHouse(compLoadedAddr, addr)) ? (parseFloat(arvEl.value)')); /* Dec20: same-house via compAddrSameHouse, not exact string */
    assert.ok(idx.includes("arvPrev.value = ''"));
    assert.ok(!cc.includes('Number(d.comps.indication)') && !cc.includes('offerCalc(d.arv'), 'Check-a-House indication/calibration gone');
    assert.ok(!conv.includes('out.status === \'ok\' && out.stamped) return'), 'avg stamp never blocks canonical');
  });
  check('pre-canonical poison rejected: browser cache + saved headline engine gate', () => {
    for (const src of [idx, conv]) assert.ok(src.includes("c.d.engineVersion !== 'p0-13'")); /* Dec24 cache gate = server engine p0-13 */
    assert.ok(idx.includes("savedRec.engineVersion==='p0-11'")); /* client headline-store version */
    assert.strictEqual(gem.ENGINE_VERSION, 'p0-13');
  });
  check('reload: established headline same house only', () => {
    const store = { _m: {}, getItem(k) { return this._m[k] || null; }, setItem(k, v) { this._m[k] = v; }, removeItem(k) { delete this._m[k]; } };
    const sb = { console, window: { PropertyIntelligence: PI, localStorage: store }, localStorage: store };
    sb.window.window = sb.window; vm.createContext(sb);
    vm.runInContext('let compHeadlineArv=0, compCanonicalArv=0;\n' +
      extract(idx, 'compEstablishedHeadline') + '\n' + extract(idx, 'compSaveHeadline'), sb);
    sb.compSaveHeadline('7122 2nd Ave S, Birmingham, AL 35212', 60000, 'exact3');
    assert.strictEqual(sb.compEstablishedHeadline('7122 2nd Ave S, Birmingham, AL 35212'), 60000);
    assert.strictEqual(sb.compEstablishedHeadline('3638 Hillside Ave, Indianapolis, IN 46218'), 0, 'Birmingham never headlines Hillside');
  });
  check('canonical identity joins county/APN forms; ZIP differentiates', () => {
    const a = gem.compsCacheKeys({ address: '3638 Hillside Ave, Indianapolis, IN 46218' })[0];
    const b = gem.compsCacheKeys({ address: '3638 Hillside Avenue, Indianapolis, IN 46218', county: 'Marion County, IN' })[0];
    assert.strictEqual(a, b);
    assert.notStrictEqual(gem.compsCacheKeys({ address: '100 Elizabeth St, Birmingham, AL 35218' })[0],
      gem.compsCacheKeys({ address: '100 Elizabeth St, Birmingham, AL 35211' })[0]);
  });

  console.log('\ncomps-canonical-surfaces-dec18: ' + pass + ' pass, ' + fail + ' fail');
  if (fail) process.exit(1);
})().catch(e => { console.error(e); process.exit(1); });
