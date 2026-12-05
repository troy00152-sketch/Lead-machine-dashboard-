#!/usr/bin/env node
/*
 * cc-imagery regression — Dec 5, 2026 (Troy: Google Earth shows OLD
 * pictures; 5121 Bertha St street view is blocked by a tree).
 *
 * Pins:
 *  - Tile sources: street = OSM, satellite = Esri World Imagery (same URL
 *    the buyer maps already use), osip = Ohio OSIP cached tiles.
 *  - County aerial: Marion URL is BYTE-IDENTICAL to the existing
 *    countyAerialUrl for the same point (same service, same bbox math);
 *    Greenville NC gets the NC OneMap latest ortho; Cleveland gets NO
 *    county export (cached tiles only) — Esri snapshot covers it.
 *  - photoList order, freshest first: provider -> county aerial -> fresh
 *    Esri snapshot. Google Street View REMOVED Dec 5, 2026 (Troy) —
 *    no Street View angles, no Google key, no address fallback.
 *    No coords + no address -> [] (no-photo state).
 *  - freshAerialLink / aerialLinkHtml: the click target that replaced
 *    the Google Earth 3D button — county aerial first, else Esri
 *    snapshot; coords-only, coordsOnly refuses centroids.
 *  - Tile math: latLngToTile matches the tiles actually fetched + viewed
 *    Dec 5 (Bertha / Eastern / Cleveland z19).
 *  - Basemap switcher: idempotent (no stacked controls on re-render),
 *    defaults the map to the requested base, remembers Troy's pick, and
 *    applyBaseKind restores it through the existing setUrl flow.
 *  - Seller photos: matched by normalized address against photo-link
 *    sessions, photos via listPhotos, getPhoto stream URLs, step titles.
 *    Fail-closed: no match / fetch error / no fetch -> [].
 *  - Tests run on fixtures + injected fakes only — zero live calls.
 *
 * Run: node cc-imagery-regression.js
 */
const fs = require('fs');
const path = require('path');

const ccImagery = require('./cc-imagery.js');

let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; }
  else { fail++; console.log('FAIL  ' + name + (extra ? ' — ' + extra : '')); }
}

/* --- tile sources --- */
check('tiles: street is OSM', ccImagery.TILES.street.url === 'https://tile.openstreetmap.org/{z}/{x}/{y}.png');
check('tiles: satellite is Esri World Imagery (same as buyer maps)',
  ccImagery.TILES.satellite.url === 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}');
check('tiles: osip is the Ohio cached MapServer tile endpoint',
  ccImagery.TILES.osip.url === 'https://maps.ohio.gov/image/rest/services/osip_most_current_cache/MapServer/tile/{z}/{y}/{x}');
check('tiles: satellite attribution names Esri/Maxar',
  ccImagery.TILES.satellite.attribution.indexOf('Esri, Maxar') === 0);

/* --- bbox / tile math (values fetched + viewed live Dec 5) --- */
check('bbox: Bertha 140m box matches the county export fetched Dec 5',
  ccImagery.bboxAround(39.7604374, -86.2465078, 70) === '-9600987.3,4831120.5,-9600847.3,4831260.5');
check('bbox: Eastern 140m box matches the county export fetched Dec 5',
  ccImagery.bboxAround(39.8122470, -86.1179479, 70) === '-9586676.1,4838625.9,-9586536.1,4838765.9');
check('tile: Bertha z19 is the tile fetched + viewed Dec 5',
  JSON.stringify(ccImagery.latLngToTile(39.7604374, -86.2465078, 19)) === JSON.stringify({ x: 136538, y: 198939 }));
check('tile: Eastern z19 is the tile fetched + viewed Dec 5',
  JSON.stringify(ccImagery.latLngToTile(39.8122470, -86.1179479, 19)) === JSON.stringify({ x: 136725, y: 198840 }));
check('tile: Cleveland z19 is the OSIP tile fetched Dec 5',
  JSON.stringify(ccImagery.latLngToTile(41.4993, -81.6944, 19)) === JSON.stringify({ x: 143167, y: 195602 }));
check('coords: 0,0 is not a location', ccImagery.hasCoords(0, 0) === false);
check('coords: out-of-range rejected', ccImagery.hasCoords(91, -86) === false && ccImagery.hasCoords(39.7, -186) === false);
check('coords: Bertha accepted', ccImagery.hasCoords(39.7604374, -86.2465078) === true);

/* --- US-bounds guard (Dec 5, 2026, item 26 — "John Smith" in Indonesia) ---
 * Coords outside US bounds are NOT real coords: no aerial snapshot,
 * no photo at all — the address is never geocoded into a substitute
 * (Dec 5, 2026: Google Street View REMOVED; address-only builds
 * nothing). With no address at all there is nothing either — never a
 * substitute photo of the wrong place. */
check('us: Bertha / Eastern / Greenville / Cleveland are in US bounds',
  ccImagery.isUSCoords(39.7604374, -86.2465078) === true && ccImagery.isUSCoords(39.8122470, -86.1179479) === true
  && ccImagery.isUSCoords(35.6076081, -77.3839124) === true && ccImagery.isUSCoords(41.4993, -81.6944) === true);
check('us: Central Java (-7.15, 109.13) is OUT of US bounds',
  ccImagery.isUSCoords(-7.1531514, 109.1315726) === false);
check('us: 0,0 is OUT of US bounds', ccImagery.isUSCoords(0, 0) === false);
check('snapshot: bogus coords (Indonesia) -> null, never a substitute aerial',
  ccImagery.freshAerialSnapshot(-7.1531514, 109.1315726) === null);
check('photoList: bogus coords + a real address -> empty (address is never geocoded)',
  ccImagery.photoList(-7.1531514, 109.1315726, null, '5121 Bertha St, Indianapolis, IN 46241').length === 0);
check('photoList: bogus coords + no address -> empty list (no-photo state)',
  ccImagery.photoList(-7.1531514, 109.1315726, null, '').length === 0);
check('normAddress: case/punctuation-insensitive',
  ccImagery.normAddress('5121 Bertha St, Indianapolis, IN 46241') === '5121 bertha st indianapolis in 46241');

/* --- county aerial --- */
const marion = ccImagery.countyAerial(39.7604374, -86.2465078);
check('county: Bertha gets the Marion spring-2026 aerial',
  !!marion && marion.source === 'marion' && marion.src.indexOf('gis.indy.gov/server/rest/services/Imagery/IMAGE2026_SPRING_WebMercator/ImageServer/exportImage') > 0,
  marion && marion.src);
check('county: Bertha aerial label says spring 2026',
  !!marion && marion.label === 'County aerial — spring 2026, leaves off');
const eastern = ccImagery.countyAerial(39.8122470, -86.1179479);
check('county: Eastern Ave gets the Marion aerial', !!eastern && eastern.source === 'marion');
const greenville = ccImagery.countyAerial(35.6076081, -77.3839124);
check('county: 1209 Myrtle St Greenville gets NC OneMap latest ortho',
  !!greenville && greenville.source === 'nc-latest' && greenville.src.indexOf('services.gis.nc.gov/secure/rest/services/Imagery/Orthoimagery_Latest/ImageServer/exportImage') > 0,
  greenville && greenville.src);
check('county: Greenville aerial is NOT the Indy service',
  !!greenville && greenville.src.indexOf('gis.indy.gov') < 0);
check('county: Cleveland gets NO county export (tiles only; Esri covers it)',
  ccImagery.countyAerial(41.4993, -81.6944) === null);
check('county: Birmingham gets NO county export (no free service verified)',
  ccImagery.countyAerial(33.5186, -86.8104) === null);
check('county: no coords -> null', ccImagery.countyAerial(null, null) === null);

/* --- Marion URL byte-identical to the existing countyAerialUrl --- */
(function () {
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
  const geoFn = extractFn(scripts, 'geoHasCoords');
  const countyFn = extractFn(scripts, 'countyAerialUrl');
  if (geoFn && countyFn) {
    const factory = new Function(geoFn + '\n' + countyFn + '\nreturn countyAerialUrl;');
    const oldCountyAerialUrl = factory();
    check('compat: Marion URL identical to existing countyAerialUrl (Bertha)',
      ccImagery.countyAerial(39.7604374, -86.2465078).src === oldCountyAerialUrl(39.7604374, -86.2465078));
    check('compat: Marion URL identical to existing countyAerialUrl (Eastern)',
      ccImagery.countyAerial(39.8122470, -86.1179479).src === oldCountyAerialUrl(39.8122470, -86.1179479));
    check('compat: old function returns empty outside Marion (Greenville)',
      oldCountyAerialUrl(35.6076081, -77.3839124) === '');
  } else {
    check('compat: countyAerialUrl + geoHasCoords found in index.html', false);
  }
})();

/* --- Esri snapshot identical to index.html's inline esriSnapshotUrl --- */
(function () {
  const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
  const scripts = [...html.matchAll(/<script(?![^>]*src=)[^>]*>([\s\S]*?)<\/script>/g)].map(m => m[1]).join('\n');
  function extractFn(src, name) {
    const i = src.indexOf('function ' + name + '(');
    if (i < 0) return null;
    let depth = 0, j = src.indexOf('{', i);
    do { if (src[j] === '{') depth++; else if (src[j] === '}') depth--; j++; } while (depth > 0 && j < src.length);
    return src.slice(i, j);
  }
  const geoFn = extractFn(scripts, 'geoHasCoords');
  const usFn = extractFn(scripts, 'geoIsUSCoords');
  const esriFn = extractFn(scripts, 'esriSnapshotUrl');
  if (geoFn && usFn && esriFn) {
    const factory = new Function(geoFn + '\n' + usFn + '\n' + esriFn + '\nreturn esriSnapshotUrl;');
    const inlineEsri = factory();
    check('compat: Esri snapshot identical to index.html inline esriSnapshotUrl (Bertha)',
      ccImagery.freshAerialSnapshot(39.7604374, -86.2465078).src === inlineEsri(39.7604374, -86.2465078));
    check('compat: Esri snapshot identical to index.html inline esriSnapshotUrl (Cleveland)',
      ccImagery.freshAerialSnapshot(41.4993, -81.6944).src === inlineEsri(41.4993, -81.6944));
    check('compat: inline esriSnapshotUrl refuses bogus coords',
      inlineEsri(-7.1531514, 109.1315726) === '');
  } else {
    check('compat: esriSnapshotUrl + geoHasCoords + geoIsUSCoords found in index.html', false);
  }
})();

/* --- fresh Esri snapshot --- */
const snap = ccImagery.freshAerialSnapshot(39.7604374, -86.2465078);
check('snapshot: Bertha Esri export uses the fetched bbox',
  !!snap && snap.src.indexOf('server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/export?bbox=-9600987.3,4831120.5,-9600847.3,4831260.5') > 0,
  snap && snap.src);
check('snapshot: 800x500 jpg', !!snap && snap.src.indexOf('size=800,500&format=jpg') > 0);
check('snapshot: no coords -> null', ccImagery.freshAerialSnapshot(null, null) === null);
check('inOhio: Cleveland true, Indy false, Birmingham false',
  ccImagery.inOhio(41.4993, -81.6944) === true && ccImagery.inOhio(39.76, -86.24) === false && ccImagery.inOhio(33.51, -86.81) === false);

/* --- photoList order + real-house rules (Dec 5, 2026: Google OUT) --- */
const marionPhotos = ccImagery.photoList(39.7604374, -86.2465078, null, '5121 Bertha St, Indianapolis, IN 46241');
check('photoList: Marion comp has 2 photos (county + Esri, no Street View)',
  marionPhotos.length === 2, JSON.stringify(marionPhotos.map(p => p.label)));
check('photoList: county aerial is FIRST (freshest, leaves off)',
  marionPhotos[0] && marionPhotos[0].label.indexOf('spring 2026') > 0);
check('photoList: Esri snapshot is SECOND and LAST',
  marionPhotos[1] && marionPhotos[1].label.indexOf('Fresh aerial') === 0);
check('photoList: no Street View / Google urls anywhere in the list',
  marionPhotos.every(p => p.src.indexOf('streetview') < 0 && p.src.indexOf('google') < 0));
const withProvider = ccImagery.photoList(39.7604374, -86.2465078, 'https://example.com/feed-photo.jpg', '5121 Bertha St, Indianapolis, IN 46241');
check('photoList: provider photo stays first when present',
  withProvider.length === 3 && withProvider[0].src === 'https://example.com/feed-photo.jpg');
const gPhotos = ccImagery.photoList(35.6076081, -77.3839124, null, '1209 Myrtle St, Greenville, NC 27834');
check('photoList: Greenville has 2 photos, NC aerial first, no Indy service',
  gPhotos.length === 2 && gPhotos[0].label.indexOf('NC ortho') === 0 && gPhotos.every(p => p.src.indexOf('gis.indy.gov') < 0),
  JSON.stringify(gPhotos.map(p => p.label)));
const clevPhotos = ccImagery.photoList(41.4993, -81.6944, null, 'Cleveland, OH');
check('photoList: Cleveland has 1 photo (Esri snapshot only, no county export)',
  clevPhotos.length === 1 && clevPhotos[0].label.indexOf('Fresh aerial') === 0,
  JSON.stringify(clevPhotos.map(p => p.label)));
const addrOnly = ccImagery.photoList(null, null, null, '1209 Myrtle St, Greenville, NC 27834');
check('photoList: address-only comp gets NO photos (address is never geocoded)',
  addrOnly.length === 0);
check('photoList: no coords + no address -> empty list (no-photo state)',
  ccImagery.photoList(null, null, null, '').length === 0);
const noKey = ccImagery.photoList(39.7604374, -86.2465078, null, '5121 Bertha St, Indianapolis, IN 46241');
check('photoList: same list with or without a key (the key is irrelevant now)',
  noKey.length === 2 && JSON.stringify(noKey) === JSON.stringify(marionPhotos));

/* --- fresh-aerial click target (Dec 5, 2026 — replaces the Earth button) --- */
const berthaLink = ccImagery.freshAerialLink(39.7604374, -86.2465078);
check('aerialLink: Bertha fresh-aerial link is the county aerial',
  !!berthaLink && berthaLink.source === 'marion' && berthaLink.url.indexOf('gis.indy.gov') > 0, berthaLink && berthaLink.url);
const clevLink = ccImagery.freshAerialLink(41.4993, -81.6944);
check('aerialLink: Cleveland fresh-aerial link is the Esri snapshot (no county export)',
  !!clevLink && clevLink.source === 'esri' && clevLink.url.indexOf('arcgisonline') > 0, clevLink && clevLink.url);
check('aerialLink: address-only -> null (no geocoder guess)',
  ccImagery.freshAerialLink(null, null) === null);
check('aerialLink: bogus coords -> null (John Smith guard)',
  ccImagery.freshAerialLink(-7.1531514, 109.1315726) === null);
const berthaHtml = ccImagery.aerialLinkHtml('5121 Bertha St, Indianapolis, IN 46241', 39.7604374, -86.2465078);
check('aerialLinkHtml: coords -> live link with the county aerial URL',
  berthaHtml.indexOf('<a ') === 0 && berthaHtml.indexOf('Fresh aerial — full size') > 0 && berthaHtml.indexOf('gis.indy.gov') > 0, berthaHtml);
check('aerialLinkHtml: address-only -> disabled span, no link',
  (function (h) { return h.indexOf('<a ') < 0 && h.indexOf('Fresh aerial — no location') > 0; })(
    ccImagery.aerialLinkHtml('1209 Myrtle St, Greenville, NC 27834', null, null)));
check('aerialLinkHtml: coordsOnly (ZIP centroid) -> disabled even with coords',
  (function (h) { return h.indexOf('<a ') < 0 && h.indexOf('Plotted at ZIP centroid') > 0; })(
    ccImagery.aerialLinkHtml('', 39.7604374, -86.2465078, { coordsOnly: true, disabledReason: 'Plotted at ZIP centroid — exact address not geocoded yet' })));
check('aerialLinkHtml: bogus coords -> disabled span',
  ccImagery.aerialLinkHtml('John Smith', -7.1531514, 109.1315726).indexOf('<a ') < 0);
check('aerialLinkHtml: no Google imagery URL in any rendered link',
  [berthaHtml, ccImagery.aerialLinkHtml('', 41.4993, -81.6944)].every(h => h.indexOf('google') < 0));

/* --- seller photos (fake fetch) --- */
async function sellerTests() {
  ccImagery._clearSellerCache();
  let calls = [];
  function fakeFetch(url) {
    calls.push(url);
    if (url.indexOf('photo-link') >= 0) {
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true, sessions: [
        { token: 'TOK123', address: '5121 Bertha St, Indianapolis, IN 46241', photoCount: 2 },
        { token: 'TOK999', address: '999 Other St, Indianapolis, IN 46201', photoCount: 1 }
      ] }) });
    }
    if (url.indexOf('listPhotos') >= 0) {
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true, photos: [
        { key: 'TOK123/front-0', stepId: 'front' },
        { key: 'TOK123/kitchen-0', stepId: 'kitchen' }
      ] }) });
    }
    return Promise.resolve({ ok: false });
  }
  const photos = await ccImagery.sellerPhotos('5121 Bertha St, Indianapolis, IN 46241', fakeFetch);
  check('seller: matching address returns 2 photos', photos.length === 2, JSON.stringify(photos));
  check('seller: photo url is the getPhoto stream with token + encoded key',
    photos[0] && photos[0].src.indexOf('/.netlify/functions/photo-upload?action=getPhoto&token=TOK123&key=TOK123%2Ffront-0') >= 0,
    photos[0] && photos[0].src);
  check('seller: label uses the walkthrough step title',
    photos[0] && photos[0].label === 'Seller photo — Front of the house' && photos[1].label === 'Seller photo — Kitchen');
  const callsAfterFirst = calls.length;
  await ccImagery.sellerPhotos('5121 Bertha St, Indianapolis, IN 46241', fakeFetch);
  check('seller: second call for the same address is cached (no re-fetch)', calls.length === callsAfterFirst);
  const noMatch = await ccImagery.sellerPhotos('1 Nowhere Rd, Indianapolis, IN 46201', fakeFetch);
  check('seller: no session for the address -> []', noMatch.length === 0);
  const boom = await ccImagery.sellerPhotos('5121 Bertha St, Indianapolis, IN 46241', () => Promise.reject(new Error('down')));
  check('seller: fetch failure still returns the cached photos (never throws)', boom.length === 2);
  ccImagery._clearSellerCache();
  const errOnly = await ccImagery.sellerPhotos('5121 Bertha St, Indianapolis, IN 46241', () => Promise.reject(new Error('down')));
  check('seller: fetch failure with empty cache -> [] (fail-closed)', errOnly.length === 0);
  const empty = await ccImagery.sellerPhotos('', fakeFetch);
  check('seller: no address -> [] without fetching', empty.length === 0);
}

/* --- seller slot html --- */
(function () {
  const slot = ccImagery.sellerPhotosSlotHtml('5121 Bertha St, Indianapolis, IN 46241', 'gid123');
  check('slot: carries data-cc-seller-photos + address + gid, no <img>',
    slot.indexOf('data-cc-seller-photos') >= 0 && slot.indexOf('5121 Bertha St') >= 0 && slot.indexOf('gid123') >= 0 && slot.indexOf('<img') < 0);
  const slotEsc = ccImagery.sellerPhotosSlotHtml('1 "Quoted" St', 'g');
  check('slot: address is HTML-escaped', slotEsc.indexOf('&quot;') >= 0 && slotEsc.indexOf('"Quoted"') < 0);
})();

/* --- basemap switcher (fake Leaflet + fake map) --- */
function fakeLeaflet() {
  function tileLayer(url, opts) {
    const l = {
      _url: url, options: Object.assign({}, opts),
      _added: false,
      setUrl(u) { this._url = u; },
      addTo() { this._added = true; return this; }
    };
    return l;
  }
  return {
    tileLayer,
    control: {
      layers() { return { addTo(m) { m._controls = (m._controls || 0) + 1; return {}; } }; }
    }
  };
}
function fakeMap() {
  const handlers = {};
  return {
    _handlers: handlers,
    _controls: 0,
    _center: { lat: 39.76, lng: -86.24 },
    getCenter() { return this._center; },
    hasLayer(l) { return !!l._added; },
    removeLayer(l) { l._added = false; },
    on(evt, fn) { handlers[evt] = fn; },
    attributionControl: {
      added: [], removed: [],
      addAttribution(s) { this.added.push(s); },
      removeAttribution(s) { this.removed.push(s); }
    }
  };
}
(function () {
  global.L = fakeLeaflet();
  const map = fakeMap();
  const street = global.L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {});
  street._added = true;
  const rec = ccImagery.addBasemapSwitcher(map, street, { defaultKind: 'satellite' });
  check('switcher: returns a record with control + layers', !!rec && !!rec.control && !!rec.layers.satellite);
  check('switcher: defaults the map to satellite (street removed, satellite added)',
    rec.kind === 'satellite' && street._added === false && rec.layers.satellite._added === true);
  check('switcher: adds exactly one layers control', map._controls === 1);
  const rec2 = ccImagery.addBasemapSwitcher(map, street, { defaultKind: 'satellite' });
  check('switcher: second call is idempotent (same record, no second control)',
    rec2 === rec && map._controls === 1);
  check('switcher: currentBaseKind reports satellite', ccImagery.currentBaseKind(map) === 'satellite');
  /* Troy flips to street; a re-render must restore his pick, not the default.
     (Leaflet would add the street layer on the flip — mirror that here.) */
  map._handlers.baselayerchange({ layer: rec.layers.street });
  check('switcher: baselayerchange remembers the pick', ccImagery.currentBaseKind(map) === 'street');
  street._added = true;
  street._url = 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}';
  const applied = ccImagery.applyBaseKind(map, street, 'satellite');
  check('applyBaseKind: restores the picked street base via setUrl',
    applied === 'street' && street._url === 'https://tile.openstreetmap.org/{z}/{x}/{y}.png', street._url);
  check('applyBaseKind: attribution control gets the street attribution',
    map.attributionControl.added.some(s => s.indexOf('OpenStreetMap') >= 0));
  /* Off-map layer: its URL must stay untouched, or flipping back to it
     would show the wrong tiles. */
  street._added = false;
  street._url = 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}';
  const appliedOff = ccImagery.applyBaseKind(map, street, 'satellite');
  check('applyBaseKind: off-map layer URL untouched (flip-back stays correct)',
    appliedOff === 'street' && street._url.indexOf('arcgisonline') >= 0, street._url);
  /* Ohio map gets the OSIP layer. */
  const ohMap = fakeMap();
  ohMap._center = { lat: 41.49, lng: -81.69 };
  const ohStreet = global.L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {});
  ohStreet._added = true;
  const ohRec = ccImagery.addBasemapSwitcher(ohMap, ohStreet, { defaultKind: 'street' });
  check('switcher: Ohio map gets the OSIP layer', !!ohRec.layers.osip && ohRec.layers.osip._url.indexOf('maps.ohio.gov') >= 0);
  check('switcher: Ohio map stays on street by default', ohRec.kind === 'street' && ohStreet._added === true);
  /* No Leaflet at all -> null, never throws. */
  delete global.L;
  check('switcher: no Leaflet -> null', ccImagery.addBasemapSwitcher(fakeMap(), null, {}) === null);
  check('applyBaseKind: no tile layer -> null', ccImagery.applyBaseKind(fakeMap(), null, 'satellite') === null);
})();

/* --- watchPopups (fake map + fake popup element) --- */
async function popupTests() {
  global.window = global.window || {};
  global.window._compGalleries = { gid9: [
    { src: 'a', label: 'County aerial — spring 2026, leaves off' },
    { src: 'b', label: 'Fresh aerial — Esri World Imagery' }
  ] };
  ccImagery._clearSellerCache();
  const map = fakeMap();
  let opened = null;
  map.on = (evt, fn) => { opened = fn; };
  ccImagery.watchPopups(map);
  check('watchPopups: registers one popupopen handler', typeof opened === 'function');
  ccImagery.watchPopups(map);
  check('watchPopups: second call does not double-register', typeof opened === 'function');
  const slot = {
    _attrs: { 'data-address': '5121 Bertha St, Indianapolis, IN 46241', 'data-gid': 'gid9' },
    getAttribute(k) { return this._attrs[k] || ''; },
    setAttribute(k, v) { this._attrs[k] = v; },
    textContent: '',
    innerHTML: ''
  };
  const el = { querySelectorAll: () => [slot] };
  function fakeFetch2(url) {
    if (url.indexOf('photo-link') >= 0) {
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true, sessions: [
        { token: 'TOK123', address: '5121 Bertha St, Indianapolis, IN 46241', photoCount: 1 }
      ] }) });
    }
    return Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true, photos: [
      { key: 'TOK123/front-0', stepId: 'front' }
    ] }) });
  }
  /* watchPopups uses the real global fetch; point it at the fake. */
  const realFetch = global.fetch;
  global.fetch = fakeFetch2;
  opened({ popup: { getElement: () => el } });
  await new Promise(r => setTimeout(r, 50));
  check('watchPopups: slot fills with seller thumbnails',
    slot.innerHTML.indexOf('Seller photos (1)') >= 0 && slot.innerHTML.indexOf('getPhoto') >= 0, slot.innerHTML);
  check('watchPopups: seller photo appended to the lightbox gallery',
    global.window._compGalleries.gid9.length === 3 && global.window._compGalleries.gid9[2].label === 'Seller photo — Front of the house');
  check('watchPopups: thumbnail opens the lightbox at the appended index',
    slot.innerHTML.indexOf("openCompLightbox('gid9',2)") >= 0);
  global.fetch = realFetch;
}

(async () => {
  await sellerTests();
  await popupTests();
  console.log('\ncc-imagery: ' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})();
