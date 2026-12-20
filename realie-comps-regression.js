#!/usr/bin/env node
// realie-comps regression — Nov 19, 2026.
//
// Pins netlify/functions/realie-comps.js, the Command Center's Realie
// feed (Realie replaced Resideline as the property-data + comps feed
// on Nov 19, 2026, on Troy's order: "take everything that API has to
// offer and wire it up into the system").
//
// Everything runs against the REAL payloads captured live on Nov 19,
// 2026 and saved in ~/workspace/realie-test/ (4 tokens total):
//   eastern-property.json / eastern-comps.json — 3051 Eastern Ave,
//     Indianapolis, IN 46218 (2 bd, 720 sqft, 1947; Realie baths 0/0 —
//     the known 0-baths gap; parcelId 49-07-20-115-077.000-101 and
//     legalDescription "TACOMA VILLAGE L140" match the signed
//     contract's parcel + legal).
//   kc-property.json / kc-comps.json — 1619 E 33rd St, Kansas City, MO
//     (2 bd / 1 ba, 1,052 sqft, 1997; comp set carries $2,355 / $2,898
//     non-arm's-length transfers the selection engine must screen).
// All upstream Realie calls are stubbed — this suite spends 0 tokens.
//
// Covered:
//   1. Address parsing / normalization and URL building (street line 1
//      + state only; comps lat/lon, radius, timeFrame, full=true).
//   2. Subject mapping: APN, legal description, owner + owner-occupied,
//      beds, sqft, year built, type, lot, lat/lon, last sale, assessed
//      / market value, tax, mortgage, free-and-clear.
//   3. Baths gap: Realie 0 baths = missing, never a fact; the
//      existing-record rescue keeps the caller's count and flags it
//      (bathsFromExisting, audit 'from-existing-record').
//   4. Comp mapping: price/date/address/facts, haversine distance
//      computed server-side, per-comp APN + legal.
//   5. Selection engine: nominal transfers out, median outliers both
//      directions out, best-3, indication + confidence; Realie's own
//      valuation is reference-only (vendorArv / avm), never the
//      indication.
//   6. Handler end-to-end on both fixtures + per-address cache: a
//      repeat view costs 0 upstream calls (cached: true,
//      tokensSpent: 0); insufficient_comps still carries the subject
//      record so APN/legal land on the page.
//   7. Error mapping: no key -> 503 not_configured; 402 ->
//      credits_exhausted; 401 -> invalid_key; 404 -> not_found;
//      missing state -> 400 STATE_REQUIRED; missing address -> 400.
//   8. index.html wiring: realie-comps is the page's primary feed,
//      the subject is captured even on thin comps, provider-path
//      blanks are filled from Realie, APN + legal rows render on the
//      subject card, the field-audit "Not on record" line exists, the
//      Realie baths note exists, and no key material is in the page.
//   9. ARV accuracy screens (Nov 19, 2026, county-audit fix): a
//      transfer Realie's own sales history flags distressedSale:
//      true or armsLength: false on the MATCHING sale is excluded
//      with the flag named (3220 N Keystone Ave — county Valid=N);
//      flags on older sales of the same parcel do not leak. A
//      fact-less comp (no sqft AND no beds — 3808 E 31st St) cannot
//      anchor the best 3 while 3+ factual candidates survive, may
//      fill a thin set, and caps confidence at MEDIUM when it does.
//   10. Bed/bath exact match (Dec 5, 2026, Troy's hard lock — 6418
//      5th Ct S, Birmingham: a 2bd/1ba subject pulled 3bd/4bd comps):
//      a comp must match the subject EXACTLY on beds AND baths;
//      fewer than 3 verified exact matches prices the Dec 9 always-LOA
//      fallback; an unknown subject bed/bath leg (Dec 10, 3122 Ruckle
//      St) prices a close-match fallback LOW — never withheld;
//      lots skip the screen.
'use strict';

const fs = require('fs');
const path = require('path');

let pass = 0;
let fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log('PASS ' + name); }
  else { fail++; console.log('FAIL ' + name + (extra ? ' — ' + extra : '')); }
}

const fn = require('./netlify/functions/realie-comps.js');
const T = fn._test;
const FAKE_KEY = 're-TEST-FAKE-KEY';

const FIX = '/home/hatch/workspace/realie-test';
const easternPropBody = JSON.parse(fs.readFileSync(path.join(FIX, 'eastern-property.json'), 'utf8')).data;
const easternCompsBody = JSON.parse(fs.readFileSync(path.join(FIX, 'eastern-comps.json'), 'utf8')).data;
const kcPropBody = JSON.parse(fs.readFileSync(path.join(FIX, 'kc-property.json'), 'utf8')).data;
const kcCompsBody = JSON.parse(fs.readFileSync(path.join(FIX, 'kc-comps.json'), 'utf8')).data;

let fetchCalls = [];
function stubFetch(routes) {
  fetchCalls = [];
  global.fetch = async (url, opts) => {
    fetchCalls.push({ url, opts });
    const kind = url.includes('premium/comparables') ? 'comps' : 'subject';
    const impl = routes[kind];
    if (!impl) throw new Error('unexpected upstream call: ' + kind + ' ' + url);
    return impl(url, opts);
  };
}
function fakeRes(status, body) {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  return { ok: status >= 200 && status < 300, status, text: async () => text };
}
function memStore() {
  const m = new Map();
  return { get: async (k) => (m.has(k) ? m.get(k) : null), set: async (k, v) => { m.set(k, v); } };
}
function get(qs) { return { httpMethod: 'GET', queryStringParameters: qs || {}, body: '' }; }
function post(body) { return { httpMethod: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body) }; }

const EAST = '3051 Eastern Ave, Indianapolis, IN 46218';
const KC = '1619 E 33rd St, Kansas City, MO 64109';

(async () => {
  // ---- 1. address parsing + URL building ----
  let pa = T.parseAddress(EAST);
  check('parseAddress: comma form', pa.street === '3051 Eastern Ave' && pa.city === 'Indianapolis' && pa.state === 'IN' && pa.zip === '46218', JSON.stringify(pa));
  check('parseAddress: no state -> state blank (handler 400s)', T.parseAddress('3051 Eastern Ave, Indianapolis').state === '');
  check('normalizeAddress: comma-less typed address rebuilt', T.normalizeAddress('3051 eastern ave indianapolis in 46218') === '3051 Eastern Ave, Indianapolis, IN 46218', T.normalizeAddress('3051 eastern ave indianapolis in 46218'));
  check('normalizeAddress: comma form untouched', T.normalizeAddress(EAST) === EAST);
  check('cacheKeyFor: case/space-insensitive', T.cacheKeyFor('  3051  Eastern Ave, Indianapolis, IN 46218 ') === T.cacheKeyFor(EAST.toLowerCase()));
  check('cacheKeyFor: version is v14 (Dec 19 live-15 fix; v13 outlier-indication bodies orphaned)',
    T.cacheKeyFor(EAST).indexOf('v15:') === 0, T.cacheKeyFor(EAST));
  check('comps pool: maxResults=50 (exact matches beyond closest 10)',
    T.buildCompsUrl(33.5, -86.85).indexOf('maxResults=50') > 0, T.buildCompsUrl(33.5, -86.85));
  const su = T.buildSubjectUrl('3051 Eastern Ave', 'IN');
  check('subject URL: street line 1 + state only', su.includes('address=3051%20Eastern%20Ave') && su.includes('state=IN') && !su.includes('Indianapolis'), su);
  const cu = T.buildCompsUrl(39.81224175, -86.11784574999996);
  check('comps URL: lat/lon + radius/timeFrame/full', cu.includes('latitude=39.81224175') && cu.includes('longitude=-86.11784574999996') && cu.includes('radius=1') && cu.includes('timeFrame=18') && cu.includes('full=true'), cu);

  // ---- 2. subject mapping (Eastern) ----
  const em = T.mapRealieSubject(easternPropBody.property, {}, EAST);
  const es = em.property;
  check('subject: APN from parcelId', es.apn === '49-07-20-115-077.000-101', es.apn);
  check('subject: legal description exact', es.legalDescription === 'TACOMA VILLAGE L140', es.legalDescription);
  check('subject: owner name', es.owner1 === 'HAYES ELENORA T', es.owner1);
  check('subject: owner-occupied -> absentee false', es.absentee === false);
  check('subject: beds', es.beds === 2);
  check('subject: sqft from livingArea', es.sqft === 720);
  check('subject: year built', es.yearBuilt === 1947);
  check('subject: type from classification', es.propertyType === 'Single Family', es.propertyType);
  check('subject: lot', es.lotSqft === 7318 && es.lotAcres === 0.168, es.lotSqft + '/' + es.lotAcres);
  check('subject: lat/lon from the record', es.latitude === 39.81224175 && es.longitude === -86.11784574999996);
  check('subject: last sale from salesHistory', es.lastSaleAmount === 62000 && es.lastSaleDate === '2005-10-10', es.lastSaleAmount + ' ' + es.lastSaleDate);
  check('subject: assessed + market value', es.assessedValue === 59000 && es.marketValue === 59000);
  check('subject: tax amount/year', es.taxAmount === 1093.96 && es.taxYear === 2024);
  check('subject: mortgage mapped', !!es.mortgage && es.mortgage.lender === 'THE UNION SAVINGS BANK' && es.mortgage.amount === 2000 && es.mortgage.dueDate === '2028-10-01' && es.freeAndClear === false, JSON.stringify(es.mortgage));
  check('subject: flags carry mortgage + long-term owner', es.flags.includes('mortgage_on_record') && es.flags.includes('long_term_owner'), JSON.stringify(es.flags));

  // ---- 3. baths gap + rescue ----
  check('baths: Realie 0/0 -> null (never a fact)', es.baths === null);
  check('baths: gap recorded', Array.isArray(em.realieGaps) && em.realieGaps.includes('baths'));
  check('baths: no rescue -> bathsFromExisting false', em.bathsFromExisting === false);
  const ea = T.buildFieldAudit(es, em.bathsFromExisting);
  check('audit: baths missing, everything else ok, missingFields=[Baths]', ea.audit.baths === 'missing' && ea.audit.beds === 'ok' && ea.audit.apn === 'ok' && ea.audit.legalDescription === 'ok' && JSON.stringify(ea.missingFields) === JSON.stringify(['Baths']), JSON.stringify(ea));
  const rm = T.mapRealieSubject(easternPropBody.property, { baths: 1 }, EAST);
  const ra = T.buildFieldAudit(rm.property, rm.bathsFromExisting);
  check('baths: existing-record count kept when Realie has none', rm.property.baths === 1 && rm.bathsFromExisting === true);
  check('baths: audit marks from-existing-record, not missing', ra.audit.baths === 'from-existing-record' && ra.missingFields.length === 0, JSON.stringify(ra.audit));

  // ---- 3b. beds gap + rescue (Dec 5, 2026 — 303 Elizabeth St) ----
  // The tab passes beds via factParams, but only baths was ever rescued —
  // a beds gap skipped the screen even when the caller knew the count.
  const noBedsProp = JSON.parse(JSON.stringify(easternPropBody.property));
  noBedsProp.roomInformation.bedCount = null;
  noBedsProp.buildingInformation.buildings[0].totalBedrooms = null;
  const nb0 = T.mapRealieSubject(noBedsProp, {}, EAST);
  check('beds: Realie no beds -> null (never a fact)', nb0.property.beds === null);
  check('beds: gap recorded', Array.isArray(nb0.realieGaps) && nb0.realieGaps.includes('beds'));
  check('beds: no rescue -> bedsFromExisting false', nb0.bedsFromExisting === false);
  const nb = T.mapRealieSubject(noBedsProp, { beds: 3 }, EAST);
  const na = T.buildFieldAudit(nb.property, nb.bathsFromExisting, nb.bedsFromExisting);
  check('beds: existing-record count kept when Realie has none', nb.property.beds === 3 && nb.bedsFromExisting === true);
  check('beds: audit marks from-existing-record, not missing', na.audit.beds === 'from-existing-record' && !na.missingFields.includes('Beds'), JSON.stringify(na.audit));

  // KC subject: baths present, no owner-occupied flag on record, free & clear
  const km = T.mapRealieSubject(kcPropBody.property, {}, KC);
  const ks = km.property;
  check('KC subject: baths from full count', ks.baths === 1);
  check('KC subject: legal', ks.legalDescription === 'LINWOOD ANNEX LOT 3', ks.legalDescription);
  check('KC subject: APN', ks.apn === '29-730-16-03-00-0-00-000');
  check('KC subject: owner-occupied not on record -> absentee null (never invented)', ks.absentee === null);
  check('KC subject: empty mortgage array -> freeAndClear, no mortgage object', ks.freeAndClear === true && ks.mortgage === null);
  check('KC subject: no realieGaps when baths present', km.realieGaps.length === 0);
  check('KC subject: last sale', ks.lastSaleAmount === 16000 && ks.lastSaleDate === '2009-12-03');

  // ---- 4. comp mapping + haversine ----
  const keystone = easternCompsBody.comparables.find((c) => c.transferPrice === 96143);
  const ec = T.mapRealieComp(keystone, em.lat, em.lon);
  check('comp: price/date/address', ec.amount === 96143 && ec.date === '2026-04-21' && ec.address === '3220 N KEYSTONE AVE, INDIANAPOLIS, IN 46218', JSON.stringify({ a: ec.amount, d: ec.date, addr: ec.address }));
  check('comp: distance computed (~0.29 mi)', ec.distance != null && Math.abs(ec.distance - 0.29) < 0.03, String(ec.distance));
  check('comp: per-comp APN + legal carried', ec.apn === '49-07-19-114-004.000-101' && ec.legalDescription === 'F L PALMERS N KEYSTONE ADD L4', JSON.stringify({ apn: ec.apn, legal: ec.legalDescription }));
  check('haversine: identical points = 0', T.haversineMiles(39.81, -86.11, 39.81, -86.11) === 0);
  check('haversine: missing coords -> null', T.haversineMiles(null, -86.11, 39.81, -86.11) === null);

  // ---- 4b. sale flags + fact-less identification (ARV accuracy screens) ----
  check('saleFlags: Keystone matching sale carries distressedSale: true', JSON.stringify(ec.saleFlags) === JSON.stringify(['distressedSale: true']), JSON.stringify(ec.saleFlags));
  const rural = easternCompsBody.comparables.find((c) => c.transferPrice === 71500);
  const rc = T.mapRealieComp(rural, em.lat, em.lon);
  check('saleFlags: flags on OLDER sales do not leak (Rural had a distressed 2025 sale; its 2026 transfer is clean)', JSON.stringify(rc.saleFlags) === JSON.stringify([]), JSON.stringify(rc.saleFlags));
  check('saleFlags: armsLength: false on the matching sale is captured', JSON.stringify(T.saleFlagsFor({ transferPrice: 50000, transferDateObject: '2026-01-10', property: { salesHistory: [{ saleDate: '2026-01-10', salePrice: 50000, armsLength: false }] } }, 50000, '2026-01-10')) === JSON.stringify(['armsLength: false']));
  const e31Row = T.mapRealieComp(easternCompsBody.comparables.find((c) => c.transferPrice === 62000), em.lat, em.lon);
  check('fact-less: E 31st (0 bd / 0 sqft) is fact-less; Keystone is not', T.isFactLessComp(e31Row) === true && T.isFactLessComp(ec) === false);

  // ---- 5. selection engine on the real fixtures ----
  const eRows = easternCompsBody.comparables.map((c) => T.mapRealieComp(c, em.lat, em.lon));
  const eShaped = T.shapeCompsResult(T.analyzeComps(em.subject, eRows), eRows.length);
  check('engine (Eastern): best 3 are the screened set', JSON.stringify(eShaped.best.map((c) => c.amount).sort((a, b) => a - b)) === JSON.stringify([71500, 72000, 73600]), JSON.stringify(eShaped.best.map((c) => c.amount)));
  check('engine (Eastern): indication + confidence', eShaped.indication === 72367 && eShaped.indication >= 72000 && eShaped.indication <= 77000 && eShaped.confidence === 'LOW' /* Dec19 accuracy: baths assumed in fixture = NOT solid LOW */, eShaped.indication + ' ' + eShaped.confidence);
  check('engine (Eastern): $250K excluded as above-pocket outlier', eShaped.excluded.some((c) => c.amount === 250000 && /outlier above pocket/.test(c.reason)), JSON.stringify(eShaped.excluded));
  check('engine (Eastern): Keystone $96,143 excluded — Realie flags its sale distressedSale: true (county Valid=N)', eShaped.excluded.some((c) => c.amount === 96143 && /distressedSale: true/.test(c.reason)) && !eShaped.best.some((c) => c.amount === 96143), JSON.stringify(eShaped.excluded));
  check('engine (Eastern): fact-less E 31st $62,000 excluded (Phase 2 type gate: Vacant Land comp vs SFR subject; was beds-unverified pre-0025)', !eShaped.best.some((c) => c.amount === 62000) && eShaped.candidateCount === 4 && eShaped.excluded.some((c) => c.amount === 62000 && /type mismatch/.test(c.reason)), 'candidates=' + eShaped.candidateCount);
  check('engine (Eastern): best comps carry APN + legal through shaping', eShaped.best.every((c) => !!c.apn && !!c.legalDescription));
  const kRows = kcCompsBody.comparables.map((c) => T.mapRealieComp(c, km.lat, km.lon));
  const kShaped = T.shapeCompsResult(T.analyzeComps(km.subject, kRows), kRows.length);
  check('engine (KC): nominal $2,355/$2,898 transfers screened out', kShaped.excluded.some((c) => c.amount === 2355 && /nominal/.test(c.reason)) && kShaped.excluded.some((c) => c.amount === 2898) && !kShaped.best.some((c) => c.amount < 5000), JSON.stringify(kShaped.excluded.map((c) => c.amount)));
  check('engine (KC): distressed-flagged sales excluded with the flag named (Agnes/Garfield/Paseo)', [44100, 143500, 200000].every((a) => kShaped.excluded.some((c) => c.amount === a && /distressedSale: true/.test(c.reason))), JSON.stringify(kShaped.excluded));
  check('engine (KC): no verified 2bd/1ba matches — best empty, LOW, shortfall named (the old 3bd best-2 is gone)', kShaped.best.length === 0 && kShaped.indication == null && kShaped.confidence === 'LOW' && /No verified 2bd\/1ba matches/.test(kShaped.confidenceText || '') && kShaped.bedBathMatch && kShaped.bedBathMatch.shortfall === true && kShaped.bedBathMatch.matched === 0, JSON.stringify(kShaped.best.map((c) => c.amount)) + ' ' + kShaped.indication + ' ' + kShaped.confidence);

  // ---- 5b. fact-less rule mechanics (synthetic rows, fixed "today") ----
  const FT = { y: 2026, mo: 11, d: 19 };
  const mkRow = (amount, sqft, beds, dist, baths) => ({
    address: amount + ' Synthetic St', amount, date: '2026-09-15',
    dateParts: { y: 2026, mo: 9, d: 15, iso: '2026-09-15' },
    ppsf: sqft ? amount / sqft : null, sqft, beds, baths: baths === undefined ? 1 : baths,
    distance: dist, latitude: null, longitude: null, similarityScore: null, apn: null, legalDescription: null,
  });
  const barSubj = { address: 'S', beds: 2, baths: 1, sqft: 1000, yearBuilt: 1950, propertyType: 'Single Family' };
  const barFactless = mkRow(101000, 0, 0, 0.1);
  const barRes = T.analyzeComps(barSubj, [mkRow(100000, 2000, 2, 0.5), mkRow(102000, 2100, 2, 0.6), mkRow(98000, 1900, 3, 0.7), barFactless], FT);
  check('fact-less rule: with a known 2bd subject the bed/bath screen excludes the fact-less row first (beds unverified) — best is the 2 exact matches only', barRes.best.length === 2 && JSON.stringify(barRes.best.map((c) => c.amount).sort((a, b) => a - b)) === JSON.stringify([100000, 102000]) && barRes.candidates.length === 2 && barRes.excluded.some((e) => e.comp.amount === 101000 && /beds unverified/.test(e.reason)) && barRes.excluded.some((e) => e.comp.amount === 98000 && /bed\/bath mismatch/.test(e.reason)), JSON.stringify(barRes.best.map((c) => c.amount)));
  const fillSubj = { address: 'S', beds: null, baths: null, sqft: null, yearBuilt: null, propertyType: '' };
  const fillFactless = mkRow(101000, 0, 0, 0.4);
  const fillRes = T.analyzeComps(fillSubj, [mkRow(100000, 1000, 2, 0.5), mkRow(102000, 1100, 2, 0.6), fillFactless], FT);
  check('fact-less rule: fills a thin set (<3 factual); Phase 2 unknown subject = INSUFFICIENT, confidence LOW (was MEDIUM pre-0025)', fillRes.best.length === 3 && fillRes.best.includes(fillFactless) && fillRes.confidence === 'LOW' && fillRes.subjectVerification.verdict === 'INSUFFICIENT', fillRes.confidence + ' ' + fillRes.confidenceText);
  const ctrlRes = T.analyzeComps(fillSubj, [mkRow(100000, 1000, 2, 0.5), mkRow(102000, 1100, 2, 0.6), mkRow(101000, 1050, 2, 0.4)], FT);
  check('fact-less rule: control set, unknown subject facts — Phase 2 INSUFFICIENT caps LOW, never HIGH (was HIGH pre-0025)', ctrlRes.confidence === 'LOW' && ctrlRes.subjectVerification.verdict === 'INSUFFICIENT' && ctrlRes.accuracy.solid === false, ctrlRes.confidence);

  // ---- 5c. bed/bath exact match (Dec 5, 2026, Troy's hard lock — 6418 5th Ct S, Birmingham) ----
  const bbSubj = { address: 'S', beds: 2, baths: 1, sqft: 1000, yearBuilt: 1950, propertyType: 'Single Family' };
  const bbRes = T.analyzeComps(bbSubj, [mkRow(150000, 1000, 3, 0.5), mkRow(180000, 1000, 4, 0.6), mkRow(100000, 1000, 2, 0.4), mkRow(102000, 1000, 2, 0.5), mkRow(98000, 1000, 2, 0.6)], FT);
  check('bed/bath: 2bd/1ba subject REJECTS 3bd and 4bd candidates', JSON.stringify(bbRes.best.map((c) => c.amount).sort((a, b) => a - b)) === JSON.stringify([98000, 100000, 102000]) && bbRes.excluded.some((e) => e.comp.amount === 150000 && /bed\/bath mismatch/.test(e.reason)) && bbRes.excluded.some((e) => e.comp.amount === 180000 && /bed\/bath mismatch/.test(e.reason)), JSON.stringify(bbRes.best.map((c) => c.amount)));
  check('bed/bath: ARV comes from the exact matches only (indication = mean of the 2bd/1ba best-3)', bbRes.indication === 100000 && bbRes.bedBathMatch && bbRes.bedBathMatch.matched === 3 && bbRes.bedBathMatch.shortfall === false, String(bbRes.indication) + ' ' + JSON.stringify(bbRes.bedBathMatch));
  const shortRes = T.analyzeComps(bbSubj, [mkRow(100000, 1000, 2, 0.4), mkRow(102000, 1000, 2, 0.5), mkRow(150000, 1000, 3, 0.6), mkRow(160000, 1000, 3, 0.7)], FT);
  check('bed/bath: fewer than 3 exact matches -> best short, LOW, shortfall named, MAO/LAO withheld', shortRes.best.length === 2 && shortRes.indication === 101000 && shortRes.confidence === 'LOW' && shortRes.bedBathMatch.shortfall === true && shortRes.bedBathMatch.matched === 2 && /Only 2 verified 2bd\/1ba matches/.test(shortRes.confidenceText), shortRes.confidenceText);
  // 6418 5th Ct S regression: three 3bd/1ba comps priced like the screenshot's set + two 2bd/1ba comps — the ARV must come from the 2 exact matches only, never the bigger houses.
  const bhmSubj = { address: '6418 5th Ct S, Birmingham, AL 35212', beds: 2, baths: 1, sqft: 1100, yearBuilt: 1960, propertyType: 'Single Family' };
  const bhmRes = T.analyzeComps(bhmSubj, [mkRow(300000, 1100, 3, 0.5), mkRow(320000, 1100, 3, 0.6), mkRow(350000, 1100, 3, 0.7), mkRow(190000, 1100, 2, 0.4), mkRow(200000, 1100, 2, 0.5)], FT);
  check('bed/bath: 6418 5th Ct S — best is the 2 exact 2bd/1ba matches only, never the three 3bd houses', JSON.stringify(bhmRes.best.map((c) => c.amount).sort((a, b) => a - b)) === JSON.stringify([190000, 200000]) && bhmRes.indication === 195000 && bhmRes.bedBathMatch.shortfall === true && [300000, 320000, 350000].every((a) => bhmRes.excluded.some((e) => e.comp.amount === a && /bed\/bath mismatch/.test(e.reason))), JSON.stringify(bhmRes.best.map((c) => c.amount)) + ' ' + bhmRes.indication);
  // Bath precision: 1 vs 1.5 differ; 1 vs 1.0 are the same bath count.
  const bathRes = T.analyzeComps(bbSubj, [mkRow(100000, 1000, 2, 0.4, 1.5), mkRow(110000, 1000, 2, 0.5, 1), mkRow(105000, 1000, 2, 0.6, 1.0)], FT);
  check('bed/bath: 1ba subject rejects 1.5ba, accepts 1ba and 1.0ba', JSON.stringify(bathRes.best.map((c) => c.amount).sort((a, b) => a - b)) === JSON.stringify([105000, 110000]) && bathRes.excluded.some((e) => e.comp.amount === 100000 && /bed\/bath mismatch/.test(e.reason)), JSON.stringify(bathRes.best.map((c) => c.amount)));
  const bath15Subj = { address: 'S', beds: 2, baths: 1.5, sqft: 1000, yearBuilt: 1950, propertyType: 'Single Family' };
  const bath15Res = T.analyzeComps(bath15Subj, [mkRow(100000, 1000, 2, 0.4, 1.5), mkRow(110000, 1000, 2, 0.5, 1)], FT);
  check('bed/bath: 1.5ba subject accepts 1.5ba and rejects 1ba', bath15Res.best.length === 1 && bath15Res.best[0].amount === 100000 && bath15Res.excluded.some((e) => e.comp.amount === 110000 && /bed\/bath mismatch/.test(e.reason)), JSON.stringify(bath15Res.best.map((c) => c.amount)));
  // A comp that doesn't carry baths the subject has is unverifiable, not a match.
  const unvRes = T.analyzeComps(bbSubj, [mkRow(100000, 1000, 2, 0.4, null), mkRow(110000, 1000, 2, 0.5, 1)], FT);
  check('bed/bath: comp with missing baths (subject baths known) is excluded as baths-unverified', unvRes.best.length === 1 && unvRes.best[0].amount === 110000 && unvRes.excluded.some((e) => e.comp.amount === 100000 && /baths unverified/.test(e.reason)), JSON.stringify(unvRes.best.map((c) => c.amount)));
  // Lot subject: no beds/baths to match — sold-lot comps flow, no bed/bath exclusion.
  const lotSubj = { address: 'L', beds: null, baths: null, sqft: null, yearBuilt: null, propertyType: 'Vacant Land' };
  const lotRes = T.analyzeComps(lotSubj, [mkRow(15000, 0, 0, 0.4, null), mkRow(18000, 0, 0, 0.5, null), mkRow(20000, 0, 0, 0.6, null)], FT);
  check('bed/bath: lot subject still gets sold-lot comps (screen skipped, no bed/bath exclusion)', lotRes.best.length === 3 && lotRes.bedBathMatch.skipped === 'lot' && !lotRes.excluded.some((e) => /bed\/bath|beds unverified|baths unverified/.test(e.reason)), JSON.stringify(lotRes.best.map((c) => c.amount)));
  // Unknown subject bed/bath at the engine level: screen skipped, block says so.
  const unkRes = T.analyzeComps({ address: 'S', beds: null, baths: null, sqft: 1000, yearBuilt: 1950, propertyType: 'Single Family' }, [mkRow(150000, 1000, 3, 0.5), mkRow(100000, 1000, 2, 0.4), mkRow(120000, 1050, 3, 0.6)], FT, { widened: true, radiusMi: 1, months: 18, allowFallback: true });
  check('bed/bath: unknown subject bed/bath -> close-match fallback prices LOW, never withheld', unkRes.best.length === 3 && unkRes.indication > 0 && unkRes.confidence === 'LOW' && unkRes.bedBathMatch.matched === 0 && unkRes.bedBathMatch.subjectBedBathUnknown === true && /close-match/.test(unkRes.bedBathMatch.message) && /Close-match estimate/.test(unkRes.appraiserFallback.label) && unkRes.appraiserFallback && unkRes.appraiserFallback.closeMatch === true, JSON.stringify(unkRes.bedBathMatch));

  // ---- 6. handler end-to-end + cache ----
  process.env.REALIE_API_KEY = FAKE_KEY;
  T._setStore(memStore()); T._clearMemCache();
  stubFetch({
    subject: async (url) => fakeRes(200, /state=MO/.test(url) ? kcPropBody : easternPropBody),
    comps: async (url) => fakeRes(200, /latitude=39\.0/.test(url) ? kcCompsBody : easternCompsBody),
  });
  let r = await fn.handler(get({ address: EAST, baths: '1' }));
  let b = JSON.parse(r.body);
  check('handler: Eastern matched end-to-end', r.statusCode === 200 && b.matched === true && b.source === 'realie', r.statusCode + ' ' + (b.error || ''));
  check('handler: subject carries APN + legal', b.property.apn === '49-07-20-115-077.000-101' && b.property.legalDescription === 'TACOMA VILLAGE L140');
  check('handler: caller baths rescue surfaced', b.bathsFromExisting === true && b.property.baths === 1 && b.fieldAudit.baths === 'from-existing-record', JSON.stringify({ f: b.bathsFromExisting, fa: b.fieldAudit && b.fieldAudit.baths }));
  check('handler: vendor valuation reference-only (vendorArv/avm, indication differs)', b.vendorArv === 98920 && b.avm && b.avm.value === 98920 && b.comps.indication === 65164 /* Dec19 live-15: fallback best contained a >1.7x-median outlier — indication is median-screened, not outlier-dragged mean 83101 */, JSON.stringify({ v: b.vendorArv, ind: b.comps && b.comps.indication }));
  check('handler: Eastern 2 verified exact -> always-LOA fallback prices LOW (never withheld)', b.comps.bedBathMatch && b.comps.bedBathMatch.subjectBeds === 2 && b.comps.bedBathMatch.subjectBaths === 1 && b.comps.bedBathMatch.matched === 2 && b.comps.best.length === 3 && b.comps.confidence === 'LOW' && b.comps.appraiserEstimate && b.comps.appraiserEstimate.fallback === true, JSON.stringify(b.comps.bedBathMatch));
  check('handler: tokens spent = 7 (subject + 6 widening comps calls to 15mi/60mo; Eastern exact=2 <3)', b.tokensSpent === 7 && fetchCalls.length === 7, 'calls=' + fetchCalls.length);
  check('handler: auth header is the raw env key', fetchCalls[0].opts.headers.Authorization === FAKE_KEY);
  check('handler: comps URL used subject lat/lon + full=true', fetchCalls[1].url.includes('latitude=39.81224175') && fetchCalls[1].url.includes('full=true'), fetchCalls[1].url);
  r = await fn.handler(get({ address: EAST, baths: '1' }));
  b = JSON.parse(r.body);
  check('cache: repeat view served from cache, 0 new upstream calls', b.cached === true && b.tokensSpent === 0 && fetchCalls.length === 7, 'calls=' + fetchCalls.length);
  r = await fn.handler(post({ address: KC, baths: '1' }));
  check('handler: a different address is a cache miss (7 more calls incl. widening)', fetchCalls.length === 14, 'calls=' + fetchCalls.length);
  // Beds rescue end-to-end (Dec 5, 2026 — 303 Elizabeth St): a subject
  // record with no beds, caller supplies beds=3 — the gate must NOT fire
  // and the rescued count surfaces flagged. (Placed after the cache-miss
  // check: this block re-stubs the subject route, which the KC check above
  // depends on for its gate-pass + 2-call count.)
  const noBedsBody = JSON.parse(JSON.stringify(easternPropBody));
  noBedsBody.property.roomInformation.bedCount = null;
  noBedsBody.property.buildingInformation.buildings[0].totalBedrooms = null;
  T._setStore(memStore()); T._clearMemCache();
  stubFetch({
    subject: async () => fakeRes(200, noBedsBody),
    comps: async () => fakeRes(200, easternCompsBody),
  });
  r = await fn.handler(get({ address: EAST, beds: '3', baths: '1' }));
  b = JSON.parse(r.body);
  check('handler: caller beds rescue surfaced (beds=3, flagged, audit from-existing-record)',
    b.bedsFromExisting === true && b.property.beds === 3 && b.fieldAudit.beds === 'from-existing-record',
    JSON.stringify({ f: b.bedsFromExisting, beds: b.property && b.property.beds, fa: b.fieldAudit && b.fieldAudit.beds }));
  check('handler: beds rescue keeps the gate from firing (no bed_bath_unknown)',
    b.error !== 'bed_bath_unknown' && b.bedBathUnknown !== true,
    JSON.stringify({ e: b.error, u: b.bedBathUnknown }));

  // Dec 10 (3122 Ruckle St): unknown baths leg never dead-ends — the
  // ladder runs; with only 2 sales returned it is insufficient_comps
  // (no usable set to price), subject record still lands.
  T._setStore(memStore()); T._clearMemCache();
  stubFetch({
    subject: async () => fakeRes(200, easternPropBody),
    comps: async () => fakeRes(200, { comparables: easternCompsBody.comparables.slice(0, 2) }),
  });
  r = await fn.handler(get({ address: EAST }));
  b = JSON.parse(r.body);
  check('handler: unknown baths leg -> ladder runs, thin set is insufficient_comps WITH subject (no bed_bath_unknown dead-end)', r.statusCode === 200 && b.matched === false && b.error === 'insufficient_comps' && b.bedBathUnknown !== true && JSON.stringify(b.unknownBedBathLegs) === '["baths"]' && b.comps === null && b.tokensSpent === 7 && fetchCalls.length === 7 && b.property && b.property.apn === '49-07-20-115-077.000-101' && b.property.legalDescription === 'TACOMA VILLAGE L140', r.statusCode + ' ' + JSON.stringify({ e: b.error, calls: fetchCalls.length, t: b.tokensSpent }));
  r = await fn.handler(get({ address: EAST, baths: '1' }));
  b = JSON.parse(r.body);
  check('handler: thin comps -> 200 insufficient_comps WITH subject (APN/legal land)', r.statusCode === 200 && b.matched === false && b.error === 'insufficient_comps' && b.comps === null && b.tokensSpent === 7 && fetchCalls.length === 14 && b.property && b.property.apn === '49-07-20-115-077.000-101' && b.property.legalDescription === 'TACOMA VILLAGE L140', r.statusCode + ' ' + JSON.stringify({ e: b.error, calls: fetchCalls.length }));

  // Lot subject end-to-end: no beds/baths/sqft on record, land only —
  // the gate sees the lot and the sold-lot comps flow, unfiltered by
  // bed/bath. Built from the Eastern fixtures (same coords/APN/legal).
  const lotProp = JSON.parse(JSON.stringify(easternPropBody.property));
  lotProp.propertyClassification = {};
  lotProp.roomInformation = {};
  lotProp.buildingInformation = { buildings: [{}] };
  lotProp.landInformation = { totalLandArea: 8000, acres: 0.18 };
  const lotCompBase = easternCompsBody.comparables[0];
  function lotComp(price, addr) {
    const c = JSON.parse(JSON.stringify(lotCompBase));
    c.transferPrice = price;
    c.transferDateObject = '2026-09-15T00:00:00.000Z';
    c.totalBedrooms = 0;
    c.totalBathrooms = 0;
    c.realieSquareFootage = null;
    c.address = addr;
    c.property.propertyLocation.address = addr;
    c.property.propertyLocation.addressFull = addr + ', INDIANAPOLIS, IN 46218';
    c.property.roomInformation = {};
    c.property.buildingInformation = { buildings: [{}] };
    return c;
  }
  T._setStore(memStore()); T._clearMemCache();
  stubFetch({
    subject: async () => fakeRes(200, { property: lotProp }),
    comps: async () => fakeRes(200, { comparables: [lotComp(15000, '100 LOT ST'), lotComp(18000, '200 LOT ST'), lotComp(20000, '300 LOT ST')] }),
  });
  r = await fn.handler(get({ address: EAST }));
  b = JSON.parse(r.body);
  check('handler: lot subject skips the bed/bath gate and gets sold-lot comps (best-3, indication = mean)', r.statusCode === 200 && b.matched === true && b.comps && JSON.stringify(b.comps.best.map((c) => c.amount).sort((a, b) => a - b)) === JSON.stringify([15000, 18000, 20000]) && b.comps.indication === 17667 && !b.bedBathUnknown, r.statusCode + ' ' + JSON.stringify(b.comps && b.comps.best.map((c) => c.amount)));
  check('handler: lot gate helper sees the lot (no building facts + lotSqft)', T.isLotForBedBathGate(lotProp, b.property, {}) === true && T.isLotForBedBathGate(easternPropBody.property, em.property, {}) === false);

  // ---- 7. error mapping ----
  T._setStore(memStore()); T._clearMemCache();
  stubFetch({ subject: async () => fakeRes(404, { error: 'Property not found' }) });
  r = await fn.handler(get({ address: '1 Missing St, Indianapolis, IN 46218' }));
  b = JSON.parse(r.body);
  check('error: subject 404 -> 404 not_found', r.statusCode === 404 && b.error === 'not_found', r.statusCode + ' ' + b.error);
  stubFetch({ subject: async () => fakeRes(402, { error: 'Payment Required' }) });
  r = await fn.handler(get({ address: '2 Broke St, Indianapolis, IN 46218' }));
  b = JSON.parse(r.body);
  check('error: 402 -> 402 credits_exhausted', r.statusCode === 402 && b.error === 'credits_exhausted', r.statusCode + ' ' + b.error);
  stubFetch({ subject: async () => fakeRes(401, { error: 'Unauthorized' }) });
  r = await fn.handler(get({ address: '3 Badkey St, Indianapolis, IN 46218' }));
  b = JSON.parse(r.body);
  check('error: 401 -> 403 invalid_key', r.statusCode === 403 && b.error === 'invalid_key', r.statusCode + ' ' + b.error);
  r = await fn.handler(get({ address: '3051 Eastern Ave, Indianapolis' }));
  b = JSON.parse(r.body);
  check('error: address without state -> 400 STATE_REQUIRED', r.statusCode === 400 && b.code === 'STATE_REQUIRED', r.statusCode + ' ' + (b.code || b.error));
  r = await fn.handler(get({}));
  check('error: missing address -> 400', r.statusCode === 400);
  delete process.env.REALIE_API_KEY;
  r = await fn.handler(get({ address: EAST }));
  b = JSON.parse(r.body);
  check('error: no env key -> 503 not_configured', r.statusCode === 503 && b.error === 'not_configured', r.statusCode + ' ' + b.error);
  process.env.REALIE_API_KEY = FAKE_KEY;

  // ---- 11. ALL comparable sales + starred exact (Dec 8, 2026 ~9:47 PM) ----
  const b825Prop = JSON.parse(fs.readFileSync(path.join(FIX, '825-18th-pl-sw-property.json'), 'utf8')).data;
  const b825Comps = JSON.parse(fs.readFileSync(path.join(FIX, '825-18th-pl-sw-comps.json'), 'utf8')).data;
  const bm = T.mapRealieSubject(b825Prop.property, {}, '825 18th Pl SW, Birmingham, AL 35211');
  check('subject 825: city/state/zip/county + mailing composed for Property Detail',
    bm.property.city === 'BIRMINGHAM' && bm.property.state === 'AL' && bm.property.zipCode === '35211'
    && bm.property.county === 'JEFFERSON'
    && bm.property.mailingAddress === '50 SPRING VALLEY CT, NEWNAN, GA 30265',
    JSON.stringify([bm.property.city, bm.property.zipCode, bm.property.mailingAddress]));
  check('subject 825: facts + assessor values (market $67,400 / assessed $13,480, 2025)',
    bm.property.beds === 3 && bm.property.baths === 1.5 && bm.property.sqft === 988
    && bm.property.yearBuilt === 1973 && bm.property.apn === '29-00-08-4-031-001.000'
    && bm.property.marketValue === 67400 && bm.property.assessedValue === 13480
    && bm.property.assessedYear === 2025 && Math.abs(bm.property.latitude - 33.4814295) < 0.000001);
  const bRows = b825Comps.comparables.map((c) => T.mapRealieComp(c, bm.lat, bm.lon));
  const bShaped = T.shapeCompsResult(T.analyzeComps(bm.subject, bRows), bRows.length);
  check('allSales 825: all 10 sales returned, 0 exact, 0 starred, best empty',
    bShaped.allSales.length === 10 && bShaped.best.length === 0 &&
    bShaped.allSales.every((r) => !r.starred && !r.exactMatch && r.disposition === 'context') &&
    bShaped.bedBathMatch.matched === 0 && bShaped.bedBathMatch.shortfall === true,
    'all=' + bShaped.allSales.length + ' best=' + bShaped.best.length);
  check('allSales 825: closest-first order (0.22mi 1017 19th first, 0.98mi 1249 14th last)',
    bShaped.allSales[0].address.indexOf('1017 19TH PL SW') === 0 &&
    bShaped.allSales[9].address.indexOf('1249 14TH PL SW') === 0 &&
    bShaped.allSales.every((r, i, a) => i === 0 || a[i - 1].distance <= r.distance),
    bShaped.allSales.map((r) => r.distance).join(','));
  const mkS = (addr, amount, beds, baths, dist) => ({
    address: addr, amount, date: '2026-09-15', dateParts: { y: 2026, mo: 9, d: 15, iso: '2026-09-15' },
    ppsf: amount / 1000, sqft: 1000, beds, baths, distance: dist,
    latitude: null, longitude: null, similarityScore: null, apn: null, legalDescription: null });
  const sSubj = { address: 'S', beds: 3, baths: 1.5, sqft: 988, yearBuilt: 1973, propertyType: 'Single Family' };
  const sRows = [mkS('1 Exact St', 70000, 3, 1.5, 0.3), mkS('2 Exact St', 74000, 3, 1.5, 0.2),
                 mkS('3 Exact St', 78000, 3, 1.5, 0.4), mkS('4 Big St', 150000, 4, 2, 0.1),
                 mkS('5 Small St', 40000, 2, 1, 0.5)];
  const sShaped = T.shapeCompsResult(T.analyzeComps(sSubj, sRows), sRows.length);
  check('allSales 3-exact: exact three starred/inBest, non-exact context unstarred',
    sShaped.best.length === 3 && sShaped.allSales.length === 5 &&
    sShaped.allSales.filter((r) => r.starred && r.exactMatch && r.disposition === 'best').length === 3 &&
    sShaped.allSales.filter((r) => !r.starred && r.disposition === 'context').length === 2 &&
    sShaped.allSales[0].address === '4 Big St',
    JSON.stringify(sShaped.allSales.map((r) => [r.address, r.starred, r.disposition])));
  // data-api engine carries the same additive shape
  const da = require('./netlify/functions/data-api.js');
  const daAll = da._test.allSalesOut(da._test.analyzeComps(sSubj, sRows.map((r) => Object.assign({}, r))));
  const daShaped = { allSales: daAll };
  check('data-api allSales: same starred-exact + context shape',
    daShaped.allSales.length === 5 &&
    daShaped.allSales.filter((r) => r.starred && r.exactMatch).length === 3 &&
    daShaped.allSales.filter((r) => !r.starred && r.disposition === 'context').length === 2,
    JSON.stringify(daShaped.allSales.map((r) => [r.address, r.starred, r.disposition])));

  // ---- 8. index.html wiring ----
  const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
  const fnStart = html.indexOf('async function loadCompsForAddress');
  const fnEnd = html.indexOf('function openLiveCallForLead', fnStart);
  const seg = html.slice(fnStart, fnEnd > fnStart ? fnEnd : undefined);
  check('wiring: loadCompsForAddress calls realie-comps', seg.includes("/.netlify/functions/realie-comps?address="));
  check('wiring: Realie subject captured even on thin comps', seg.includes('realieSubject = rj.property'));
  check('wiring: provider-path blanks filled from Realie', seg.includes('Object.assign({}, realieSubject, d.property)'));
  check('wiring: baths note text present (white-labeled)', html.includes('Baths not on the property record — showing the count from the existing property record.'));
  check('wiring: subject card renders APN row', html.includes('APN:</span>') && html.includes('prop.apn'));
  check('wiring: subject card renders legal description row', html.includes('Legal description:</span>') && html.includes('prop.legalDescription'));
  check('wiring: field-audit "Not on record" line present', html.includes('compMissingFieldsHtml') && html.includes('Not on record: '));
  check('wiring: audit helper reads the ok/missing audit shape', html.includes("fa[k] === 'missing'"));
  check('wiring: no Realie key material in index.html', !html.includes('REALIE_API_KEY'));

  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('SUITE ERROR', e); process.exit(1); });
