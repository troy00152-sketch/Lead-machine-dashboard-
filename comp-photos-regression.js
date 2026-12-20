#!/usr/bin/env node
/*
 * Comp / property photos regression — Dec 4, 2026 (Troy: "when you click
 * a comp pin you should be able to see pictures of the house" + "wire it
 * everywhere in the Command Center where we could see house images").
 *
 * Pins:
 *  - ONE photo source (compPhotoList): provider photo first, then the
 *    county aerial (Marion County bbox only), then the fresh Esri
 *    snapshot. Google Street View REMOVED Dec 5, 2026 (Troy) — no
 *    Street View angles, no Google key, no address fallback. The comp
 *    feed carries no photo, so the fresh aerial is what shows the real
 *    house for a comp address.
 *  - REAL HOUSE ONLY: the aerial URLs carry THAT property's own coords
 *    (never the subject's, never a centroid). A ZIP centroid plot gets
 *    NO photo (buyer map popup is excluded on purpose). An address
 *    alone builds NO photo — the address is never geocoded.
 *  - County aerial is Marion-only for the Indy service: a Greenville NC
 *    comp gets the NC ortho + Esri, never a wrong-county aerial.
 *  - No coords and no address -> empty list -> the no-photo state, never
 *    a broken <img> and never a substitute. A failed load swaps to the
 *    no-photo message (compPhotoFailed), never a broken-image icon.
 *  - Wiring: the comp pin popup, the subject pin popup, the comps table,
 *    the comp report table, the property-search map popup and the
 *    portfolio map popup (exact plots only) all call the same helpers.
 *  - The ARV math is untouched: compPickAvg still averages the picked
 *    comps (Christiana best-3: 62000 + 74500 + 120000 -> 85500).
 *  - Tests run on fixtures only — zero live calls, zero Google requests.
 *    The aerial URLs are asserted as strings, never fetched.
 *
 * Run: node comp-photos-regression.js
 */
const fs = require('fs');
const path = require('path');

/* Fresh imagery (Dec 5, 2026): load cc-imagery.js so the extracted
   compPhotoList delegates to it, exactly as in the browser (the module
   is a <script src> in index.html). Without this the harness would
   exercise only the no-module fallback path. */
require('./cc-imagery.js');

let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; }
  else { fail++; console.log('FAIL  ' + name + (extra ? ' — ' + extra : '')); }
}

const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
const scripts = [...html.matchAll(/<script(?![^>]*src=)[^>]*>([\s\S]*?)<\/script>/g)].map(m => m[1]).join('\n');

/* --- extract functions verbatim from index.html (view3d pattern) --- */
function extractFn(src, name) {
  const i = src.indexOf('function ' + name + '(');
  if (i < 0) return null;
  let depth = 0, j = src.indexOf('{', i);
  const start = j;
  do { if (src[j] === '{') depth++; else if (src[j] === '}') depth--; j++; } while (depth > 0 && j < src.length);
  return src.slice(i, j);
}
const names = ['esc', 'geoHasCoords', 'geoIsUSCoords', 'countyAerialUrl', 'esriSnapshotUrl', 'compPhotoList', 'compPhotoRegister', 'compPhotoFailed', 'compPhotoPopupHtml', 'compPhotoCellHtml', 'compPickedRows', 'compPickAvg'];
const fns = {};
for (const n of names) fns[n] = extractFn(scripts, n);
check('all photo + math functions found in index.html', names.every(n => fns[n]), names.filter(n => !fns[n]).join(', '));

/* Globals the extracted functions resolve at call time. */
global.GOOGLE_MAPS_KEY = 'TESTKEY123';
global.window = {};
global.compRows = [];
global.compPicks = [];

let ctx = {};
if (names.every(n => fns[n])) {
  const factory = new Function(names.map(n => fns[n]).join('\n') + '\nreturn { ' + names.join(', ') + ' };');
  ctx = factory();
}
const { compPhotoList, compPhotoRegister, compPhotoFailed, compPhotoPopupHtml, compPhotoCellHtml, compPickAvg, countyAerialUrl } = ctx;

/* --- compPhotoList: source order + real-house coords --- */
if (compPhotoList) {
  // Marion County comp, no provider photo: county aerial + fresh Esri snapshot.
  const marion = compPhotoList(39.77, -86.17, null, '3051 Eastern Ave, Indianapolis, IN 46205');
  check('marion comp: 2 photos (county + fresh aerial, no street view)', marion.length === 2, JSON.stringify(marion.map(p => p.label)));
  check('marion comp: labels are [county aerial, fresh aerial]', marion[0].label.indexOf('County aerial') === 0 && marion[1].label === 'Fresh aerial — Esri World Imagery', JSON.stringify(marion.map(p => p.label)));
  check('marion comp: 2nd photo is the Esri export snapshot', marion[1] && marion[1].src.indexOf('server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/export?bbox=') > 0, marion[1] && marion[1].src);
  check('marion comp: county aerial is first (gis.indy.gov)', marion[0] && marion[0].src.indexOf('gis.indy.gov') > 0, marion[0] && marion[0].src);
  check('marion comp: no Street View urls anywhere', marion.every(p => p.src.indexOf('streetview') < 0 && p.src.indexOf('google') < 0));
  check('marion comp: Esri snapshot is centered on the comp coords', marion[1] && marion[1].src.indexOf('39.77,-86.17') < 0 && marion[1].src.indexOf('bbox=') > 0);

  // Greenville NC comp (517 McKinley, Troy's screenshot): NC ortho + Esri, no Indy aerial.
  const greenville = compPhotoList(35.6027, -77.3735, null, '517 McKinley Ave, Greenville, NC 27834');
  check('greenville comp: 2 photos, no county aerial', greenville.length === 2 && greenville.every(p => p.src.indexOf('gis.indy.gov') < 0), JSON.stringify(greenville.map(p => p.label)));
  check('greenville comp: first photo is the NC ortho (latest flight)', greenville[0] && greenville[0].label === 'NC ortho — latest flight', greenville[0] && greenville[0].label);
  check('greenville comp: second photo is the fresh Esri snapshot', greenville[1] && greenville[1].label === 'Fresh aerial — Esri World Imagery' && greenville[1].src.indexOf('server.arcgisonline.com') > 0);
  check('greenville comp: no Street View urls, no subject coords', greenville.every(p => p.src.indexOf('streetview') < 0 && p.src.indexOf('39.77') < 0));

  // Provider photo goes first when the feed carries one.
  const withProvider = compPhotoList(39.77, -86.17, 'https://example.com/feed-photo.jpg', '3051 Eastern Ave, Indianapolis, IN 46205');
  check('provider photo first when present', withProvider.length === 3 && withProvider[0].src === 'https://example.com/feed-photo.jpg' && withProvider[0].label === 'Property photo');

  // Address-only comp (no coords): NO photos — the address is never geocoded.
  const addrOnly = compPhotoList(null, null, null, '517 McKinley Ave, Greenville, NC 27834');
  check('address-only comp: no photos (address is never geocoded)', addrOnly.length === 0);

  // Nothing to locate: empty list -> the caller renders the no-photo state.
  check('no coords + no address: empty list', compPhotoList(null, null, null, '').length === 0);
  check('no coords + no address: empty list (undefined address)', compPhotoList(null, null, null, null).length === 0);

  // No Google key: the SAME list — the key is irrelevant now.
  global.GOOGLE_MAPS_KEY = undefined;
  const noKey = compPhotoList(39.77, -86.17, null, '3051 Eastern Ave, Indianapolis, IN 46205');
  check('no google key: same county + fresh aerial list (key irrelevant now)', noKey.length === 2 && JSON.stringify(noKey) === JSON.stringify(marion) && noKey.every(p => p.src.indexOf('streetview') < 0));
  global.GOOGLE_MAPS_KEY = 'TESTKEY123';
}
if (countyAerialUrl) {
  check('county aerial: outside Marion bbox returns empty (Greenville)', countyAerialUrl(35.6027, -77.3735) === '');
  check('county aerial: inside Marion bbox returns a url', countyAerialUrl(39.77, -86.17).indexOf('gis.indy.gov') > 0);
}

/* --- popup + cell html --- */
if (compPhotoPopupHtml) {
  const photos = compPhotoList(35.6027, -77.3735, null, '517 McKinley Ave, Greenville, NC 27834');
  const pop = compPhotoPopupHtml(photos);
  check('popup: has an <img> of the first photo (NC ortho)', pop.indexOf('<img') >= 0 && pop.indexOf('services.gis.nc.gov') > 0 && pop.indexOf('NC ortho') > 0);
  check('popup: shows the photo count (2 photos)', pop.indexOf('2 photos') > 0);
  check('popup: tap opens the lightbox', pop.indexOf('openCompLightbox(') > 0);
  check('popup: failed load swaps to no-photo (compPhotoFailed)', pop.indexOf('compPhotoFailed(this)') > 0);
  check('popup: gallery registered for the lightbox', Object.keys(global.window._compGalleries || {}).length > 0);
  const popEmpty = compPhotoPopupHtml([]);
  check('popup: no photos -> no-photo text, no <img>', popEmpty.indexOf('<img') < 0 && popEmpty.indexOf('No house photo') > 0);
}
if (compPhotoCellHtml) {
  const photos = compPhotoList(35.6027, -77.3735, null, '517 McKinley Ave, Greenville, NC 27834');
  const cell = compPhotoCellHtml(photos);
  check('cell: has a thumbnail <img>', cell.indexOf('<img') > 0);
  check('cell: shows the photo count', cell.indexOf('2 photos') > 0);
  check('cell: tap opens the lightbox', cell.indexOf('openCompLightbox(') > 0);
  const cellEmpty = compPhotoCellHtml([]);
  check('cell: no photos -> dash, no <img>', cellEmpty.indexOf('<img') < 0 && cellEmpty.indexOf('No photo') >= 0);
}
if (compPhotoFailed) {
  const img = { outerHTML: '<img src="x">' };
  compPhotoFailed(img);
  check('compPhotoFailed: swaps the img for the no-photo message', img.outerHTML.indexOf('House photo not available') > 0);
}

/* --- wiring: every surface calls the same helpers --- */
const renderCompMap = extractFn(scripts, 'renderCompMap');
const compMapDetailHtml = extractFn(scripts, 'compMapDetailHtml');
check('wiring: comps map comp pin popup builds photos + popup html',
  renderCompMap && renderCompMap.indexOf('compMapDetailHtml(r, picked, exclReason)') > 0
  && compMapDetailHtml && compMapDetailHtml.indexOf('compHousePhotoList(r.latitude, r.longitude') > 0
  && compMapDetailHtml.indexOf('compPhotoPopupHtml(photos, r.address, r.latitude, r.longitude)') > 0);
check('wiring: comps map subject pin popup builds photos from subject coords',
  renderCompMap && renderCompMap.indexOf('compPhotoList(subjLat, subjLng') > 0 && renderCompMap.indexOf('compPhotoPopupHtml(subjPhotos, addr, null, null)') > 0 /* Dec 19: no Mapillary slot under subject strip */);
check('wiring: comps map popups append the Earth backup link + county GIS link-out',
  renderCompMap && renderCompMap.indexOf('earthLinkHtml(addr, subjLat, subjLng)') > 0
  && compMapDetailHtml && compMapDetailHtml.indexOf('earthLinkHtml(r.address') > 0
  && renderCompMap.indexOf('countyGisLinkHtml(subjLat, subjLng, { address: addr })') > 0
  && compMapDetailHtml.indexOf('countyGisLinkHtml(r.latitude, r.longitude, { address: r.address') > 0);

const renderCompList = extractFn(scripts, 'renderCompList');
check('wiring: comps table has a Photo column', renderCompList && renderCompList.indexOf('<th>Photo</th>') > 0);
check('wiring: comps table row renders the photo cell', renderCompList && renderCompList.indexOf('compPhotoCellHtml(compHousePhotoList(r.latitude') > 0);

const renderCompBest3 = extractFn(scripts, 'renderCompBest3');
check('wiring: best-3 card renders the photo cell', renderCompBest3 && renderCompBest3.indexOf('compPhotoCellHtml(compHousePhotoList(r.latitude') > 0);

const downloadCompReport = extractFn(scripts, 'downloadCompReport');
check('wiring: comp report table has a Photo column', downloadCompReport && downloadCompReport.indexOf('<th>Photo</th>') > 0);
check('wiring: comp report row renders the first photo', downloadCompReport && downloadCompReport.indexOf('compHousePhotoList(r.latitude') > 0);

const renderPropMapSrc = scripts;
check('wiring: property-search map popup builds photos',
  renderPropMapSrc.indexOf('compPhotoPopupHtml(compPhotoList(p.latitude') > 0);
check('wiring: property-search popup passes coords (street slot) + Earth/county link-outs',
  renderPropMapSrc.indexOf('p.latitude, p.longitude)') > 0
  && renderPropMapSrc.indexOf('earthLinkHtml([p.addressLine1') > 0
  && renderPropMapSrc.indexOf('countyGisLinkHtml(p.latitude, p.longitude, { address:') > 0);

const mbPfPopupHtml = extractFn(scripts, 'mbPfPopupHtml');
check('wiring: portfolio map popup gates photos on exact-address plots only',
  mbPfPopupHtml && mbPfPopupHtml.indexOf("p.plot === 'exact'") > 0 && mbPfPopupHtml.indexOf('compPhotoList(p.lat, p.lon') > 0);
check('wiring: portfolio popup passes exact coords only + centroid-guarded Earth/county links',
  mbPfPopupHtml && mbPfPopupHtml.indexOf("compPhotoPopupHtml(compPhotoList(p.lat, p.lon, null, (p.st || '') + (place ? ', ' + place : '')), (p.st || '') + (place ? ', ' + place : ''), p.lat, p.lon)") > 0
  && mbPfPopupHtml.indexOf("coordsOnly: p.plot !== 'exact'") > 0
  && mbPfPopupHtml.indexOf('earthLinkHtml((p.st') > 0
  && mbPfPopupHtml.indexOf("countyGisLinkHtml(p.lat, p.lon, { coordsOnly: p.plot !== 'exact', address:") > 0);

/* --- deliberate exclusion: buyer map pins are ZIP centroids --- */
const buyerMap = fs.readFileSync(path.join(__dirname, 'assets', 'buyer-map.js'), 'utf8');
check('exclusion: buyer map popup has NO photo (ZIP centroid would be a different house)',
  buyerMap.indexOf('compPhoto') < 0 && buyerMap.indexOf('Plotted at ZIP centroid') > 0);

/* --- Property Search (Dec 5, 2026, item 14 + item 12) ---
 * Item 14: the search ran ONLY on data-api, whose upstream PropertyReach
 * API pool is at 0 credits since Dec 4 — every address answered
 * {matched:false} and the page printed "No property found". The fix
 * tries Realie first (the working feed; its property block carries the
 * same keys data-api returns) and keeps data-api as the fallback. A
 * Realie thin-comp set still carries the subject record, so property
 * presence — not matched — is the test. When BOTH feeds fail, the
 * status says the lookup is unavailable (with the upstream reason),
 * never "No property found" for an address that may exist.
 * Item 12: a ZIP-less search cannot match at either feed — it gets a
 * clear "Add the ZIP" message up front and no lookup is attempted.
 * Fixtures only — zero live calls. fetch is faked per address. */
async function searchTests() {
  /* searchPropertyPR is async — the plain extractor drops the 'async'
     prefix and the body would not compile (await in a sync function). */
  function extractFnAsync(src, name) {
    let i = src.indexOf('function ' + name + '(');
    if (i < 0) return null;
    if (src.slice(i - 6, i) === 'async ') i -= 6;
    let depth = 0, j = src.indexOf('{', i);
    do { if (src[j] === '{') depth++; else if (src[j] === '}') depth--; j++; } while (depth > 0 && j < src.length);
    return src.slice(i, j);
  }
  const snames = ['esc', 'parseDmAddress', 'propertyReachToLead', 'addressHasZip'];
  const sfns = {};
  for (const n of snames) sfns[n] = extractFn(scripts, n);
  sfns.searchPropertyPR = extractFnAsync(scripts, 'searchPropertyPR');
  const allNames = snames.concat(['searchPropertyPR']);
  check('search: search functions found in index.html', allNames.every(n => sfns[n]), allNames.filter(n => !sfns[n]).join(', '));
  if (!allNames.every(n => sfns[n])) return;

  /* Wiring: Realie first, data-api fallback, ZIP gate, sane map. */
  /* Dec 10 hard lock: data-api leg REMOVED (banned API 1,000 pool) —
     Realie is the only search lookup; no data-api fetch may return. */
  check('search: Realie only inside searchPropertyPR (no data-api fetch, banned pool)',
    sfns.searchPropertyPR.indexOf('realie-comps?address=') > 0
    && sfns.searchPropertyPR.indexOf('data-api?address=') < 0);
  check('search: ZIP gate calls addressHasZip before any fetch',
    sfns.searchPropertyPR.indexOf('addressHasZip(address)') > 0
    && sfns.searchPropertyPR.indexOf('addressHasZip(address)') < sfns.searchPropertyPR.indexOf('realie-comps?address='));
  check('search: both-feeds-down renders an "unavailable" message, not "No property found"',
    sfns.searchPropertyPR.indexOf('lookup is unavailable right now') > 0);
  check('search: loadCompsForAddress short-circuits ZIP-less searches with a clear message',
    scripts.indexOf('if(!addressHasZip(addr)){') > 0
    && scripts.indexOf('Add the ZIP to search — comps need the full address with ZIP') > 0);
  const rcm = extractFn(scripts, 'renderCompMap');
  /* Dec 17 big-price map: no-run view is seed pins (Hillside subject
     frame) with an Indy fallback view — never a blank grey map. */
  check('search: comps map seed-pin/Indy view when no run pins (no blank grey map)',
    rcm && rcm.indexOf('seedPins') > 0 && rcm.indexOf('3638 Hillside Ave') > 0
    && rcm.indexOf('setView([39.70,-86.16],11)') > 0);

  /* Fixtures: Realie property blocks (mapRealieSubject keys) + a
     data-api property block (parseSubject keys). */
  const RE_BERTHA = {
    owner1: 'Taylor Henry L', owner2: null, mailingAddress: '5121 Bertha St, Indianapolis, IN 46241',
    absentee: false, apn: '1055555', legalDescription: 'LOT 12 BERTHA SUB', zoning: 'D5',
    propertyType: 'Single Family', beds: 3, baths: 1, sqft: 1104, yearBuilt: 1955,
    lotSqft: 6098, lotAcres: 0.14, latitude: 39.76044, longitude: -86.24651,
    lastSaleAmount: 95000, lastSaleDate: '2024-03-15', assessedValue: 89000, marketValue: 175000,
    taxAmount: 1200, taxYear: 2024, freeAndClear: false,
    mortgage: { lender: 'Test Bank', amount: 60000, loanType: null, termMonths: 360, dueDate: null, recordedDate: '2024-03-15' },
    flags: ['mortgage_on_record'], address: '5121 Bertha St, Indianapolis, IN 46241'
  };
  const RE_EASTERN = {
    owner1: 'Hayes Elenora', owner2: null, mailingAddress: '3051 Eastern Ave, Indianapolis, IN 46218',
    absentee: true, apn: '1066666', legalDescription: 'LOT 4 EASTERN SUB', zoning: 'D5',
    propertyType: 'Single Family', beds: 3, baths: 1, sqft: 980, yearBuilt: 1948,
    lotSqft: 5200, lotAcres: 0.12, latitude: 39.812248, longitude: -86.117855,
    lastSaleAmount: 72000, lastSaleDate: '2021-08-20', assessedValue: 64000, marketValue: 72367,
    taxAmount: 900, taxYear: 2024, freeAndClear: true, mortgage: null,
    flags: ['absentee_owner', 'free_and_clear'], address: '3051 Eastern Ave, Indianapolis, IN 46218'
  };
  const PR_ELIZ = {
    owner1: 'Elizabeth Owner', owner2: null, mailingAddress: '303 Elizabeth St, Greenville, NC 27834',
    absentee: true, apn: '999888', legalDescription: 'LOT 7 ELIZABETH SUB', zoning: null,
    propertyType: 'Single Family', beds: 3, baths: 2, sqft: 1450, yearBuilt: 1962,
    lotSqft: 8000, lotAcres: 0.18, latitude: 35.6027, longitude: -77.3735,
    lastSaleAmount: 110000, lastSaleDate: '2022-05-01', assessedValue: 98000, marketValue: 135000,
    taxAmount: 1100, taxYear: 2024, onMarket: false, listingStatus: null, freeAndClear: true,
    mortgage: null, flags: ['absentee_owner', 'free_and_clear'],
    preForeclosure: false, taxDelinquentYear: null
  };

  let fetchCalls = [];
  const okResp = (body) => ({ ok: true, status: 200, json: async () => body });
  function fakeFetch(url) {
    fetchCalls.push(url);
    const addr = decodeURIComponent(((url.split('address=')[1] || '').split('&')[0] || ''));
    if (url.indexOf('realie-comps') >= 0) {
      if (addr.indexOf('5121 Bertha') >= 0) return Promise.resolve(okResp({ property: RE_BERTHA, address: RE_BERTHA.address, matched: true, source: 'realie' }));
      if (addr.indexOf('3051 Eastern') >= 0) return Promise.resolve(okResp({ property: RE_EASTERN, address: RE_EASTERN.address, matched: false, error: 'insufficient_comps', source: 'realie' }));
      if (addr.indexOf('303 Elizabeth') >= 0) return Promise.resolve({ ok: false, status: 404, json: async () => ({}) });
      if (addr.indexOf('9999 Fake') >= 0) return Promise.resolve({ ok: false, status: 404, json: async () => ({}) });
      if (addr.indexOf('1 Nowhere') >= 0) return Promise.resolve({ ok: false, status: 502, json: async () => ({ source: 'realie', error: 'upstream_failed' }) });
    }
    if (url.indexOf('data-api') >= 0) {
      if (addr.indexOf('303 Elizabeth') >= 0) return Promise.resolve(okResp({ matched: true, address: '303 Elizabeth St, Greenville, NC 27834', property: PR_ELIZ }));
      if (addr.indexOf('9999 Fake') >= 0) return Promise.resolve(okResp({ matched: false, address: addr, source: 'data provider' }));
      if (addr.indexOf('1 Nowhere') >= 0) return Promise.resolve(okResp({ matched: false, address: addr, source: 'data provider', upstream: { status: 403, message: 'quota exceeded' } }));
    }
    return Promise.resolve({ ok: false, status: 404, json: async () => ({}) });
  }

  const prelude = [
    'let propSearchCache = [];',
    'let propSearchExact = false;',
    'let leads = [];',
    'let recentSearches = [];',
    'var __opened = [];',
    'function saveState(){}',
    'function renderLeads(){}',
    'function updateStats(){}',
    'function openLead(id){ __opened.push(id); }',
    'function renderPropSearchResults(){}',
    'function renderRecentSearches(){}'
  ].join('\n');
  let S = null;
  try {
    S = new Function(prelude + '\n' + allNames.map(n => sfns[n]).join('\n')
      + '\nreturn { searchPropertyPR, propertyReachToLead, addressHasZip, __get: function(){ return { cache: propSearchCache, exact: propSearchExact, leads: leads, opened: __opened, recent: recentSearches }; } };')();
  } catch (e) { check('search: factory compiles', false, e.message); return; }

  /* addressHasZip units. */
  check('search: addressHasZip accepts a trailing ZIP and ZIP+4',
    S.addressHasZip('5121 Bertha St, Indianapolis, IN 46241') === true
    && S.addressHasZip('5121 Bertha St, Indianapolis, IN 46241-1234') === true
    && S.addressHasZip('5121 Bertha St Indianapolis IN 46241') === true);
  check('search: addressHasZip rejects ZIP-less addresses',
    S.addressHasZip('5121 Bertha St, Indianapolis, IN') === false
    && S.addressHasZip('5121 Bertha St') === false && S.addressHasZip('') === false);

  const realFetch = global.fetch;
  global.fetch = fakeFetch;
  try {
    /* 5121 Bertha St — Realie match. */
    let st = { innerHTML: '' }, re = { innerHTML: '' };
    fetchCalls = [];
    await S.searchPropertyPR('5121 Bertha St, Indianapolis, IN 46241', st, re);
    let g = S.__get();
    check('search: Bertha via Realie reports "Property found"',
      st.innerHTML.indexOf('Property found') > 0, st.innerHTML);
    check('search: Bertha lead is built from the Realie record (coords + owner + source)',
      g.cache.length === 1 && g.cache[0].address === '5121 Bertha St'
      && g.cache[0].latitude === 39.76044 && g.cache[0].longitude === -86.24651
      && g.cache[0].owner1Name === 'Taylor Henry L' && g.cache[0].source === 'realie-search',
      JSON.stringify(g.cache[0] || {}));
    check('search: Bertha opens the lead detail', g.opened.length === 1 && g.opened[0] === g.cache[0].id);
    check('search: Bertha called realie-comps first',
      fetchCalls.length >= 1 && fetchCalls[0].indexOf('realie-comps?address=') > 0, fetchCalls.join(' | '));

    /* 3051 Eastern Ave — Realie thin-comp set still carries the subject. */
    st = { innerHTML: '' }; re = { innerHTML: '' };
    await S.searchPropertyPR('3051 Eastern Ave, Indianapolis, IN 46218', st, re);
    g = S.__get();
    check('search: Eastern via Realie insufficient_comps still finds the property',
      st.innerHTML.indexOf('Property found') > 0, st.innerHTML);
    check('search: Eastern lead carries the Realie coords + market value',
      g.cache.length === 1 && g.cache[0].latitude === 39.812248
      && g.cache[0].estimatedValue === 72367, JSON.stringify(g.cache[0] || {}));

    /* 303 Elizabeth St — Realie 404 clean miss. Dec 10: NO data-api
       fallback (banned pool), so a clean miss says No property found
       and exactly one lookup fires. */
    st = { innerHTML: '' }; re = { innerHTML: '' };
    fetchCalls = [];
    const cacheBeforeEliz = JSON.stringify(S.__get().cache);
    await S.searchPropertyPR('303 Elizabeth St, Greenville, NC 27834', st, re);
    g = S.__get();
    check('search: Elizabeth Realie 404 is a clean miss (no banned-pool fallback)',
      st.innerHTML.indexOf('No property found') > 0, st.innerHTML);
    check('search: Elizabeth miss creates no lead/cache entry',
      JSON.stringify(g.cache) === cacheBeforeEliz, JSON.stringify(g.cache));
    check('search: Elizabeth called Realie only (one fetch, no data-api)',
      fetchCalls.length === 1 && fetchCalls[0].indexOf('realie-comps') > 0,
      fetchCalls.join(' | '));

    /* 9999 Fake Street — both feeds miss: plain "No property found". */
    st = { innerHTML: '' }; re = { innerHTML: '' };
    const openedBefore = S.__get().opened.length;
    await S.searchPropertyPR('9999 Fake Street, Indianapolis, IN 46201', st, re);
    g = S.__get();
    check('search: fake address reports "No property found" (clean miss)',
      st.innerHTML.indexOf('No property found') > 0, st.innerHTML);
    check('search: fake address opens no lead detail', g.opened.length === openedBefore);

    /* 1 Nowhere Rd — Realie feed error (502): unavailable, not "not
       found" (a dead feed is not a missing house). */
    st = { innerHTML: '' }; re = { innerHTML: '' };
    await S.searchPropertyPR('1 Nowhere Rd, Indianapolis, IN 46201', st, re);
    check('search: feed down reports the lookup unavailable, never not-found',
      st.innerHTML.indexOf('unavailable right now') > 0
      && st.innerHTML.indexOf('No property found') < 0, st.innerHTML);

    /* ZIP-less — clear message, no lookup attempted. */
    st = { innerHTML: '' }; re = { innerHTML: '' };
    fetchCalls = [];
    await S.searchPropertyPR('5121 Bertha St, Indianapolis, IN', st, re);
    check('search: ZIP-less address gets the "Add the ZIP" message',
      st.innerHTML.indexOf('Add the ZIP to search') > 0, st.innerHTML);
    check('search: ZIP-less address attempts NO lookup (no fetch at all)',
      fetchCalls.length === 0, fetchCalls.join(' | '));
  } finally {
    global.fetch = realFetch;
  }
}

/* --- ARV math untouched --- */
if (compPickAvg) {
  // Christiana Alston best-3 (proven live Dec 2): 62000 + 74500 + 120000 -> ARV 85500.
  global.compRows = [
    { address: '517 McKinley Ave', amount: 62000, kind: 'best' },
    { address: '1211 Fleming St', amount: 74500, kind: 'best' },
    { address: '1303 Colonial Dr', amount: 120000, kind: 'best' },
    { address: '999 Upper St', amount: 200000, kind: 'upper' }
  ];
  global.compPicks = ['517 McKinley Ave', '1211 Fleming St', '1303 Colonial Dr'];
  check('math untouched: picked best-3 average is 85500', compPickAvg() === 85500, String(compPickAvg()));
  global.compPicks = ['517 McKinley Ave'];
  check('math untouched: single pick averages to itself', compPickAvg() === 62000);
  global.compPicks = [];
  check('math untouched: no picks -> 0', compPickAvg() === 0);
}

/* --- Comps subject card: Street View restored (Dec 5, 2026 ~4 PM, Troy) ---
 * "I need to see photo right here of the house... put back the Google
 * Street View or the Google Photos." — REVERSES the Dec 5 11:57 AM
 * "Street View out of the Command Center" order FOR THIS VIEW ONLY
 * (the comps subject card, renderCompSubjectCard). The lead modal /
 * detail view / map pins / Best House Imagery keep the fresh aerial;
 * only this card shows Street View. The card must show the real house
 * photo FIRST (feed photo, then Street View at 4 headings) and must
 * NOT show the broken "Fresh aerial — full size" link, the "Google
 * Earth 3D (backup)" link, or the county GIS button (all three came
 * from the viewLinksHtml call — gone from this card). No aerial, no
 * county, no Earth here. A no-coverage address swaps to the no-photo
 * state instead of grey Street View tiles (metadata check). */
const renderCompSubjectCardSrc = extractFn(scripts, 'renderCompSubjectCard');
check('subject card: renderCompSubjectCard found in index.html', !!renderCompSubjectCardSrc);
if (renderCompSubjectCardSrc) {
  check('subject card: gallery built from Street View (compSubjectStreetView)',
    renderCompSubjectCardSrc.indexOf('compSubjectStreetView(') > 0);
  check('subject card: NO viewLinksHtml call (no aerial / Earth / county links in this view)',
    renderCompSubjectCardSrc.indexOf('viewLinksHtml') < 0);
  check('subject card: NO county aerial in the gallery',
    renderCompSubjectCardSrc.indexOf('countyAerialUrl(') < 0);
  check('subject card: NO fresh Esri snapshot in the gallery',
    renderCompSubjectCardSrc.indexOf('esriSnapshotUrl(') < 0);
  check('subject card: coverage check runs after render',
    renderCompSubjectCardSrc.indexOf('compStreetViewCheck(') > 0);
  check('subject card: no-photo state via compNoPhotoHtml',
    renderCompSubjectCardSrc.indexOf('compNoPhotoHtml()') > 0);
}

async function subjectCardTests() {
  const svNames = ['esc', 'geoHasCoords', 'geoIsUSCoords', 'compNoPhotoHtml', 'compSubjectStreetView', 'compStreetViewCheck', 'compStreetViewNoCoverage'];
  const svSrc = {};
  for (const n of svNames) svSrc[n] = extractFn(scripts, n);
  check('subject card: Street View helpers found in index.html', svNames.every(n => svSrc[n]), svNames.filter(n => !svSrc[n]).join(', '));
  if (!svNames.every(n => svSrc[n])) return;
  const svFactory = new Function(svNames.map(n => svSrc[n]).join('\n') + '\nreturn { ' + svNames.join(', ') + ' };');
  const SV = svFactory();

  global.GOOGLE_MAPS_KEY = 'TESTKEY123';
  // 6418 5th Ct S, Birmingham — real coords: 4 Street View angles, front first.
  const bhm = SV.compSubjectStreetView(33.52, -86.77, '6418 5th Ct S, Birmingham, AL 35212');
  check('street view: 4 angles for 6418 5th Ct S (front/right/back/left)',
    bhm.photos.length === 4 && JSON.stringify(bhm.photos.map(p => p.label)) === JSON.stringify(['Street View — front', 'Street View — right', 'Street View — back', 'Street View — left']),
    JSON.stringify(bhm.photos.map(p => p.label)));
  check('street view: urls are the Static API at the property coords, headings 0/90/180/270',
    bhm.photos.every((p, i) => p.src.indexOf('maps.googleapis.com/maps/api/streetview?size=800x500') > 0
      && p.src.indexOf('location=33.52,-86.77') > 0 && p.src.indexOf('heading=' + ([0, 90, 180, 270][i])) > 0
      && p.src.indexOf('key=TESTKEY123') > 0 && p.sv === true),
    bhm.photos[0] && bhm.photos[0].src);
  check('street view: metaLoc is the raw coords (for the coverage check)',
    bhm.metaLoc === '33.52,-86.77', bhm.metaLoc);
  // No coords: the address is the location (the API resolves it server-side).
  const addrOnly = SV.compSubjectStreetView(null, null, '6418 5th Ct S, Birmingham, AL 35212');
  check('street view: address-only falls back to the encoded address',
    addrOnly.photos.length === 4 && addrOnly.photos[0].src.indexOf('location=6418%205th%20Ct%20S%2C%20Birmingham%2C%20AL%2035212') > 0,
    addrOnly.photos[0] && addrOnly.photos[0].src);
  // Bad (non-US) coords never used: address fallback when there is one, nothing when there is not.
  const badCoords = SV.compSubjectStreetView(-7.15, 109.13, '6418 5th Ct S, Birmingham, AL 35212');
  check('street view: non-US coords fall back to the address (John Smith guard)',
    badCoords.photos.length === 4 && badCoords.photos[0].src.indexOf('location=6418%205th') > 0);
  check('street view: non-US coords + no address -> no photos',
    SV.compSubjectStreetView(-7.15, 109.13, '').photos.length === 0);
  check('street view: no coords + no address -> no photos',
    SV.compSubjectStreetView(null, null, '').photos.length === 0);
  // No key: no Street View at all (the feed photo is the only photo then).
  global.GOOGLE_MAPS_KEY = undefined;
  check('street view: no Google key -> no Street View photos',
    SV.compSubjectStreetView(33.52, -86.77, '6418 5th Ct S, Birmingham, AL 35212').photos.length === 0);
  global.GOOGLE_MAPS_KEY = 'TESTKEY123';

  // No-coverage swap: feed photo kept, Street View thumbs hidden.
  const realFetch = global.fetch;
  function stubDocFor(gid, gallery) {
    global.window = global.window || {};
    global.window._compGalleries = {};
    global.window._compGalleries[gid] = gallery;
    const els = {};
    const mk = (id) => { if (!els[id]) els[id] = { src: '', alt: '', textContent: '', innerHTML: '', style: {} }; return els[id]; };
    [gid + '_wrap', gid + '_main', gid + '_label', gid + '_thumb0', gid + '_thumb1', gid + '_thumb2', gid + '_thumb3', gid + '_thumb4'].forEach(mk);
    global.document = { getElementById: (id) => mk(id) };
    return els;
  }
  const gid = 'cpgTEST1';
  const feedPhoto = { src: 'https://example.com/feed-photo.jpg', label: 'Property photo' };
  const svPhotos = SV.compSubjectStreetView(33.52, -86.77, '6418 5th Ct S, Birmingham, AL 35212').photos;
  let els = stubDocFor(gid, [feedPhoto].concat(svPhotos));
  els[gid + '_main'].src = svPhotos[0].src;
  SV.compStreetViewNoCoverage(gid);
  check('no-coverage: feed photo kept as the main image, Street View thumbs hidden',
    global.window._compGalleries[gid].length === 1 && global.window._compGalleries[gid][0].src === feedPhoto.src
    && els[gid + '_main'].src === feedPhoto.src && els[gid + '_thumb1'].style.display === 'none'
    && els[gid + '_thumb4'].style.display === 'none' && els[gid + '_thumb0'].style.display !== 'none',
    JSON.stringify({ kept: global.window._compGalleries[gid].length, main: els[gid + '_main'].src }));
  // No-coverage with no feed photo: the whole gallery becomes the no-photo state.
  els = stubDocFor(gid, svPhotos.slice());
  SV.compStreetViewNoCoverage(gid);
  check('no-coverage: Street View only -> no-photo state, no grey tiles',
    els[gid + '_wrap'].innerHTML.indexOf('No house photo available') > 0 && els[gid + '_wrap'].innerHTML.indexOf('<img') < 0,
    els[gid + '_wrap'].innerHTML);
  // Metadata check: ZERO_RESULTS swaps, OK leaves alone, fetch failure leaves alone.
  global.fetch = async () => ({ json: async () => ({ status: 'ZERO_RESULTS' }) });
  els = stubDocFor(gid, svPhotos.slice());
  SV.compStreetViewCheck('33.52,-86.77', gid);
  await new Promise((r) => setTimeout(r, 20));
  check('coverage check: ZERO_RESULTS swaps the gallery to no-photo',
    els[gid + '_wrap'].innerHTML.indexOf('No house photo available') > 0, els[gid + '_wrap'].innerHTML);
  global.fetch = async () => ({ json: async () => ({ status: 'OK' }) });
  els = stubDocFor(gid, svPhotos.slice());
  SV.compStreetViewCheck('33.52,-86.77', gid);
  await new Promise((r) => setTimeout(r, 20));
  check('coverage check: OK leaves the gallery alone',
    els[gid + '_wrap'].innerHTML === '' && global.window._compGalleries[gid].length === 4);
  global.fetch = async () => { throw new Error('network down'); };
  els = stubDocFor(gid, svPhotos.slice());
  SV.compStreetViewCheck('33.52,-86.77', gid);
  await new Promise((r) => setTimeout(r, 20));
  check('coverage check: metadata failure leaves the gallery alone (fail open)',
    els[gid + '_wrap'].innerHTML === '' && global.window._compGalleries[gid].length === 4);
  global.fetch = realFetch;
  delete global.document;
}

(async () => {
  await searchTests();
  await subjectCardTests();
  console.log('\ncomp-photos: ' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})();
