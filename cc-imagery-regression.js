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
  !!snap && snap.src.indexOf('server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/export?bbox=-9601057.3,4831050.5,-9600777.3,4831330.5') > 0,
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

/* --- NAIP tile source (Dec 5, 2026 — verified live: z16 tile +
   exportImage return real JPEG bytes over 5121 Bertha St; z17+ 404) --- */
check('tiles: naip is the USGS National Map imagery tile endpoint',
  ccImagery.TILES.naip.url === 'https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile/{z}/{y}/{x}');
check('tiles: naip caps at zoom 16 (the cache is built to ~1:9,028; z17+ 404s)',
  ccImagery.TILES.naip.maxZoom === 16 && ccImagery.TILES.naip.maxNativeZoom === 16);
check('tiles: naip attribution names USDA/USGS + public domain',
  ccImagery.TILES.naip.attribution.indexOf('NAIP, public domain') > 0);
check('tiles: satellite keeps the Esri URL (licence flag is a comment, not a URL change)',
  ccImagery.TILES.satellite.url.indexOf('server.arcgisonline.com') > 0);

/* --- photo chips + address label --- */
check('chip: KartaView photo chip names date + source + distance + view + bearing',
  ccImagery.photoChip({ source: 'kartaview', capturedAt: '2021-07-17', distanceM: 262, bearing: 4, view: 'Front' })
    === 'Photo: 17 Jul 2021 · KartaView · 262 m away · Front view · looking N toward the house',
  ccImagery.photoChip({ source: 'kartaview', capturedAt: '2021-07-17', distanceM: 262, bearing: 4, view: 'Front' }));
check('chip: Mapillary photo chip',
  ccImagery.photoChip({ source: 'mapillary', capturedAt: '2023-05-01T10:00:00Z', distanceM: 17, bearing: 270, view: 'Front' })
    === 'Photo: 1 May 2023 · Mapillary · 17 m away · Front view · looking W toward the house');
check('chip: Marion aerial chip is the spring-2026 county aerial',
  ccImagery.photoChip(ccImagery.photoList(39.7604374, -86.2465078, null, '5121 Bertha St, Indianapolis, IN 46241')[0])
    === 'Aerial: spring 2026 · Marion County · Top-down view');
check('chip: Esri aerial chip names the latest release',
  ccImagery.photoChip(ccImagery.photoList(41.4993, -81.6944, null, 'Cleveland, OH')[0])
    === 'Aerial: latest release (Nov 18, 2026) · Esri · Top-down view');
check('chip: provider photo with no date -> no chip (nothing invented)',
  ccImagery.photoChip({ source: 'provider', capturedAt: null }) === '');
check('chip: item with no source -> no chip',
  ccImagery.photoChip({ src: 'x', label: 'Property photo' }) === '');
check('chip: photoList items carry source + capturedAt + distanceM + view',
  (function (ps) {
    return ps[0].source === 'marion' && ps[0].capturedAt === 'spring 2026' && ps[0].distanceM === 0 && ps[0].view === 'Top-down'
      && ps[1].source === 'esri' && ps[1].distanceM === 0 && ps[1].view === 'Top-down';
  })(ccImagery.photoList(39.7604374, -86.2465078, null, '5121 Bertha St, Indianapolis, IN 46241')));
check('chip: provider item carries source=provider, no distance',
  (function (ps) { return ps[0].source === 'provider' && ps[0].distanceM === null; })(
    ccImagery.photoList(39.7604374, -86.2465078, 'https://example.com/feed-photo.jpg', '5121 Bertha St, Indianapolis, IN 46241')));
check('chipHtml: chip html escapes markup in the date',
  (function (h) { return h.indexOf('&lt;b&gt;') > 0 && h.indexOf('<b>') < 0; })(
    ccImagery.photoChipHtml({ source: 'esri', capturedAt: '<b>x</b>', distanceM: 0, view: 'Top-down' })));
check('chipHtml: empty chip -> empty html',
  ccImagery.photoChipHtml({ source: 'provider', capturedAt: null }) === '');
check('date: KartaView shotDate formats to 17 Jul 2021',
  ccImagery.formatPhotoDate('2021-07-17 16:05:51.000') === '17 Jul 2021');
check('date: Mapillary captured_at formats to 1 May 2023',
  ccImagery.formatPhotoDate('2023-05-01T10:00:00Z') === '1 May 2023');
check('date: display strings pass through (spring 2026 / latest flight)',
  ccImagery.formatPhotoDate('spring 2026') === 'spring 2026' && ccImagery.formatPhotoDate('latest flight') === 'latest flight');
check('date: empty -> empty', ccImagery.formatPhotoDate('') === '' && ccImagery.formatPhotoDate(null) === '');
check('math: Tyson KartaView photo is 262 m from the house (live API fixture)',
  Math.round(ccImagery.haversineM(35.615341, -77.386734, 35.612988, -77.386918)) === 262);
check('math: bearing from the Tyson photo to the house is ~north',
  Math.round(ccImagery.bearingDeg(35.612988, -77.386918, 35.615341, -77.386734)) === 4);
check('math: compass points (0=N, 90=E, 180=S, 270=W)',
  ccImagery.compassPoint(4) === 'N' && ccImagery.compassPoint(90) === 'E'
  && ccImagery.compassPoint(180) === 'S' && ccImagery.compassPoint(270) === 'W');
check('view: facing the house = Front, facing away = Back, across = Side',
  ccImagery.streetViewKind(324.93, 4) === 'Front'
  && ccImagery.streetViewKind(4, 184) === 'Back'
  && ccImagery.streetViewKind(0, 90) === 'Side'
  && ccImagery.streetViewKind(null, 90) === null);

/* --- permanent address label --- */
check('label: carries the pin + full address',
  (function (h) { return h.indexOf('📍') === 0 || h.indexOf('📍') > 0; })(ccImagery.addressLabelHtml('5121 Bertha St, Indianapolis, IN 46241'))
  && ccImagery.addressLabelHtml('5121 Bertha St, Indianapolis, IN 46241').indexOf('5121 Bertha St, Indianapolis, IN 46241') > 0);
check('label: no address -> empty (no empty chip)',
  ccImagery.addressLabelHtml('') === '' && ccImagery.addressLabelHtml(null) === '');
check('label: address is HTML-escaped',
  (function (h) { return h.indexOf('&quot;') > 0 && h.indexOf('"Quoted"') < 0; })(
    ccImagery.addressLabelHtml('1 "Quoted" St')));

/* --- Google Earth backup link-out (Dec 5, 2026, second pass) --- */
check('earth: coords build the pin URL',
  ccImagery.earthViewUrl('5121 Bertha St, Indianapolis, IN 46241', 39.76044, -86.24651)
    === 'https://earth.google.com/web/search/39.76044,-86.24651/@39.76044,-86.24651,80a,55d,50y,0h,60t,0r');
check('earth: address-only builds the address-search URL',
  ccImagery.earthViewUrl('5121 Bertha St, Indianapolis, IN 46241', null, null)
    === 'https://earth.google.com/web/search/5121%20Bertha%20St%2C%20Indianapolis%2C%20IN%2046241');
check('earth: nothing -> empty string',
  ccImagery.earthViewUrl('', null, null) === '');
check('earth: bogus coords -> empty (John Smith guard)',
  ccImagery.earthViewUrl('John Smith', -7.1531514, 109.1315726) === '');
check('earth: link html is the live backup link with the pin URL',
  (function (h) { return h.indexOf('<a ') === 0 && h.indexOf('Google Earth 3D ↗ (backup)') > 0 && h.indexOf('earth.google.com/web/search/39.76044,-86.24651/') > 0; })(
    ccImagery.earthLinkHtml('5121 Bertha St, Indianapolis, IN 46241', 39.76044, -86.24651)));
check('earth: coordsOnly (ZIP centroid) -> disabled, never a link',
  (function (h) { return h.indexOf('<a ') < 0 && h.indexOf('disabled') > 0 && h.indexOf('Plotted at ZIP centroid') > 0; })(
    ccImagery.earthLinkHtml('', 39.76044, -86.24651, { coordsOnly: true, disabledReason: 'Plotted at ZIP centroid — no exact location' })));
check('earth: no location -> disabled span',
  ccImagery.earthLinkHtml('', null, null).indexOf('disabled') > 0);
check('earth: allowAddressFallback false + no coords -> disabled, never an address link',
  ccImagery.earthLinkHtml('6540 Ryefield Dr, Fayetteville, NC 28311', null, null, { allowAddressFallback: false }).indexOf('href=') < 0);
check('earth: no Street View URL in any Earth render',
  [ccImagery.earthLinkHtml('5121 Bertha St, Indianapolis, IN 46241', 39.76044, -86.24651),
   ccImagery.earthLinkHtml('', null, null)].every(h => h.indexOf('streetview') < 0 && h.indexOf('google.com/maps') < 0));

/* --- county GIS link-outs --- */
check('gis: Bertha -> Marion in-CC parcel view (Dec 19, no generic homepage)',
  (function (l) { return !!l && l.county === 'marion' && l.inCc === true && l.url.indexOf('?find=') > 0; })(ccImagery.countyGisLink(39.76044, -86.24651, '5121 Bertha St, Indianapolis, IN')));
check('gis: Greenville generic OPIS removed (Dec 19 doctrine)',
  ccImagery.countyGisLink(35.6076, -77.3839) === null);
check('gis: Birmingham GISWEB removed (generic homepage only, Dec 9)',
  ccImagery.countyGisLink(33.5186, -86.8104) === null
  && ccImagery.countyGisLinkHtml(33.5186, -86.8104) === '');
check('gis: KC/Cleveland/Jacksonville generic viewers removed (Dec 19)',
  ccImagery.countyGisLink(39.0997, -94.5786) === null
  && ccImagery.countyGisLink(41.4993, -81.6944) === null
  && ccImagery.countyGisLink(30.3322, -81.6557) === null);
check('gis: no county covers the point -> null',
  ccImagery.countyGisLink(41.0, -100.0) === null);
check('gis: no coords -> null', ccImagery.countyGisLink(null, null) === null);
check('gis: bogus coords -> null', ccImagery.countyGisLink(-7.1531514, 109.1315726) === null);
check('gis: link html opens in-CC parcel modal for Bertha',
  ccImagery.countyGisLinkHtml(39.76044, -86.24651, { address: '5121 Bertha St' }).indexOf('ccImagery.openCountyGis') > 0
  && ccImagery.countyGisLinkHtml(39.76044, -86.24651).indexOf('Marion County GIS (parcel)') > 0);
check('gis: link html empty where no county covers the point',
  ccImagery.countyGisLinkHtml(41.0, -100.0) === '');
check('gis: coordsOnly (ZIP centroid) -> empty',
  ccImagery.countyGisLinkHtml(39.76044, -86.24651, { coordsOnly: true }) === '');
check('gis: table entries (1, Marion verified only, Dec 19)',
  ccImagery.COUNTY_GIS.length === 1);

/* --- Mapillary token status: NO token exists yet --- */
check('mapillary: no token set -> status is no-token (skip cleanly, never invent one)',
  (function () { const w = global.window || {}; const had = w.MAPILLARY_TOKEN; delete w.MAPILLARY_TOKEN; const s = ccImagery.mapillaryStatus(); if (had !== undefined) w.MAPILLARY_TOKEN = had; return s; })() === 'no-token');
check('mapillary: token set -> status is ready',
  (function () { global.window = global.window || {}; global.window.MAPILLARY_TOKEN = 'TEST_TOKEN'; const s = ccImagery.mapillaryStatus(); delete global.window.MAPILLARY_TOKEN; return s; })() === 'ready');

/* --- street ladder (stubbed fetch — fixtures only, zero live calls) --- */
/* Real imageProcUrl for the live Tyson St photo (seq 3730769,
   2021-07-17): taken verbatim from the live KartaView API response
   for those coords (api.kartaview.org/2.0/photo, re-verified live
   Dec 5, 2026 — HTTP 200, real 3840x2160 JPEG). The old synthetic
   stub (cdn.kartaview.org/pr:sharp/kv-3730769) returned HTTP 400. */
var KV_TYSON_PROC_URL = 'https://cdn.kartaview.org/pr:sharp/aHR0cHM6Ly9zdG9yYWdlMTMub3BlbnN0cmVldGNhbS5vcmcvZmlsZXMvcGhvdG8vMjAyMS83LzE3L3Byb2MvMzczMDc2OV8yNmQ0MThmZmY1MmNkNWU3YzA4Y2YyYzdlOGUwMmU0NC5qcGc';
function kvPhoto(lat, lng, shotDate, heading, seq, imageProcUrl) {
  return {
    id: 'kv-' + seq, lat: String(lat), lng: String(lng), shotDate: shotDate + ' 12:00:00.000',
    heading: String(heading), sequenceId: String(seq),
    imageProcUrl: imageProcUrl || ('https://cdn.kartaview.org/pr:sharp/kv-' + seq)
  };
}
function kvResponse(photos) {
  return { status: { apiCode: 600, httpCode: 200 }, result: { data: photos, hasMoreData: false } };
}
async function streetTests() {
  /* Live KartaView fixture: 306 Tyson St, Greenville NC — the real
     API returned exactly one photo, 2021-07-17, 262 m away (research
     §2, re-verified live Dec 5, 2026). 262 m > 150 m, so it is
     REJECTED — but it must still be reported as the nearest photo. */
  ccImagery._clearStreetCache();
  global.window = global.window || {};
  delete global.window.MAPILLARY_TOKEN;
  let calls = [];
  function kvTysonFetch(url) {
    calls.push(url);
    if (url.indexOf('kartaview') >= 0) {
      return Promise.resolve({ ok: true, json: () => Promise.resolve(kvResponse([
        kvPhoto(35.612988, -77.386918, '2021-07-17', 324.93, 3730769, KV_TYSON_PROC_URL)
      ])) });
    }
    return Promise.resolve({ ok: false });
  }
  const tyson = await ccImagery.streetPhotos(35.615341, -77.386734, kvTysonFetch);
  check('street: Tyson KartaView photo at 262 m is REJECTED (>150 m)',
    tyson.photos.length === 0, JSON.stringify(tyson.photos));
  check('street: Tyson nearest is still reported (262 m, KartaView, 17 Jul 2021)',
    !!tyson.nearest && tyson.nearest.nearestM === 262 && tyson.nearest.nearestSource === 'kartaview'
    && tyson.nearest.nearestDate === '17 Jul 2021' && tyson.nearest.nearestStreet === null,
    JSON.stringify(tyson.nearest));
  check('street: Tyson honest empty state names the nearest photo',
    ccImagery.streetEmptyHtml(tyson.nearest)
      === 'No street photo — nearest KartaView is 262 m away on a nearby road, 17 Jul 2021.',
    ccImagery.streetEmptyHtml(tyson.nearest));
  check('street: Mapillary skipped with no token (no mapillary fetch at all)',
    calls.every(u => u.indexOf('mapillary') < 0) && tyson.mapillary === 'no-token');
  check('street: empty state with no nearest at all',
    ccImagery.streetEmptyHtml(null) === 'No street photo found near this address.');
  const callsAfterFirst = calls.length;
  await ccImagery.streetPhotos(35.615341, -77.386734, kvTysonFetch);
  check('street: second call for the same coords is cached (no re-fetch)', calls.length === callsAfterFirst);

  /* KartaView accept: 40 m away, shot 2022 — accepted, Front view
     (camera faces south, house is south of the camera). */
  ccImagery._clearStreetCache();
  const near = await ccImagery.streetPhotos(35.615341, -77.386734, function (url) {
    if (url.indexOf('kartaview') >= 0) {
      return Promise.resolve({ ok: true, json: () => Promise.resolve(kvResponse([
        kvPhoto(35.615701, -77.386734, '2022-05-01', 180, 999001)
      ])) });
    }
    return Promise.resolve({ ok: false });
  });
  check('street: KartaView 40 m / 2022 photo is ACCEPTED',
    near.photos.length === 1 && near.photos[0].source === 'kartaview', JSON.stringify(near.photos));
  check('street: accepted photo carries src + date + distance + bearing + view',
    near.photos[0] && near.photos[0].src.indexOf('cdn.kartaview.org') > 0
    && near.photos[0].capturedAt === '2022-05-01' && near.photos[0].distanceM === 40
    && near.photos[0].view === 'Front' && near.photos[0].bearing === 180,
    JSON.stringify(near.photos[0]));
  check('street: accepted photo chip reads right',
    ccImagery.photoChip(near.photos[0]) === 'Photo: 1 May 2022 · KartaView · 40 m away · Front view · looking S toward the house',
    ccImagery.photoChip(near.photos[0]));

  /* KartaView reject: 100 m away but shot 2016 — too old. */
  ccImagery._clearStreetCache();
  const old = await ccImagery.streetPhotos(35.615341, -77.386734, function (url) {
    if (url.indexOf('kartaview') >= 0) {
      return Promise.resolve({ ok: true, json: () => Promise.resolve(kvResponse([
        kvPhoto(35.616241, -77.386734, '2016-08-23', 180, 999002)
      ])) });
    }
    return Promise.resolve({ ok: false });
  });
  check('street: KartaView 100 m / 2016 photo is REJECTED (shot before 2019)',
    old.photos.length === 0);
  check('street: old photo is still the nearest (100 m, 23 Aug 2016)',
    !!old.nearest && old.nearest.nearestM === 100 && old.nearest.nearestDate === '23 Aug 2016',
    JSON.stringify(old.nearest));

  /* Bertha: zero KartaView photos in 500 m (live API: data:[]) — the
     honest state is "no street photo found", not a substitute. */
  ccImagery._clearStreetCache();
  const bertha = await ccImagery.streetPhotos(39.760437, -86.24651, function (url) {
    if (url.indexOf('kartaview') >= 0) {
      return Promise.resolve({ ok: true, json: () => Promise.resolve(kvResponse([])) });
    }
    return Promise.resolve({ ok: false });
  });
  check('street: Bertha has no KartaView photo in 500 m -> [] + null nearest',
    bertha.photos.length === 0 && bertha.nearest === null);

  /* Mapillary with a token: pano at 17 m beats a nearer flat frame;
     both within 50 m are accepted, pano first. */
  ccImagery._clearStreetCache();
  global.window.MAPILLARY_TOKEN = 'TEST_TOKEN';
  let mlyCalls = [];
  const mly = await ccImagery.streetPhotos(39.760437, -86.24651, function (url) {
    mlyCalls.push(url);
    if (url.indexOf('mapillary') >= 0) {
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ data: [
        { id: 'flat10', captured_at: '2022-01-09T10:00:00Z', computed_geometry: { coordinates: [-86.24638, 39.760437] }, compass_angle: 270, is_pano: false, thumb_1024_url: 'https://example.com/mly-flat.jpg' },
        { id: 'pano17', captured_at: '2023-05-01T10:00:00Z', computed_geometry: { coordinates: [-86.24631, 39.760437] }, compass_angle: 270, is_pano: true, thumb_1024_url: 'https://example.com/mly-pano.jpg' }
      ] }) });
    }
    if (url.indexOf('kartaview') >= 0) {
      return Promise.resolve({ ok: true, json: () => Promise.resolve(kvResponse([])) });
    }
    return Promise.resolve({ ok: false });
  });
  check('street: Mapillary fetch uses the token (access_token present)',
    mlyCalls.some(u => u.indexOf('mapillary') >= 0 && u.indexOf('access_token=TEST_TOKEN') > 0));
  check('street: Mapillary pano (17 m) sorts ahead of the nearer flat frame (10 m)',
    mly.photos.length === 2 && mly.photos[0].isPano === true && mly.photos[0].src.indexOf('mly-pano') > 0
    && mly.photos[1].isPano === false, JSON.stringify(mly.photos.map(p => p.src)));
  check('street: Mapillary photo carries bearing toward the house + viewer link',
    mly.photos[0] && mly.photos[0].bearing === 270 && mly.photos[0].view === 'Front'
    && mly.photos[0].viewerUrl === 'https://www.mapillary.com/app/?pKey=pano17',
    JSON.stringify(mly.photos[0]));
  check('street: Mapillary status is ready with a token', mly.mapillary === 'ready');
  delete global.window.MAPILLARY_TOKEN;

  /* Mapillary beyond 50 m: rejected, nearest recorded. */
  ccImagery._clearStreetCache();
  global.window.MAPILLARY_TOKEN = 'TEST_TOKEN';
  const mlyFar = await ccImagery.streetPhotos(39.760437, -86.24651, function (url) {
    if (url.indexOf('mapillary') >= 0) {
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ data: [
        { id: 'far100', captured_at: '2023-05-01T10:00:00Z', computed_geometry: { coordinates: [-86.24536, 39.760437] }, compass_angle: 270, is_pano: false, thumb_1024_url: 'https://example.com/mly-far.jpg' }
      ] }) });
    }
    if (url.indexOf('kartaview') >= 0) {
      return Promise.resolve({ ok: true, json: () => Promise.resolve(kvResponse([])) });
    }
    return Promise.resolve({ ok: false });
  });
  check('street: Mapillary photo at ~100 m is REJECTED (>50 m)',
    mlyFar.photos.length === 0);
  check('street: far Mapillary photo is still the nearest (~100 m)',
    !!mlyFar.nearest && mlyFar.nearest.nearestSource === 'mapillary' && mlyFar.nearest.nearestM >= 95 && mlyFar.nearest.nearestM <= 105,
    JSON.stringify(mlyFar.nearest));
  delete global.window.MAPILLARY_TOKEN;

  /* Fail-closed: fetch throws / no fetch / no coords / bogus coords. */
  ccImagery._clearStreetCache();
  const boom = await ccImagery.streetPhotos(39.760437, -86.24651, () => Promise.reject(new Error('down')));
  check('street: fetch failure -> [] + null nearest (never throws)', boom.photos.length === 0 && boom.nearest === null);
  ccImagery._clearStreetCache();
  const noFetch = await ccImagery.streetPhotos(39.760437, -86.24651, null);
  check('street: no fetch implementation -> [] (fail-closed)', noFetch.photos.length === 0);
  const noCoords = await ccImagery.streetPhotos(null, null, kvTysonFetch);
  check('street: no coords -> [] without fetching', noCoords.photos.length === 0);
  const bogus = await ccImagery.streetPhotos(-7.1531514, 109.1315726, kvTysonFetch);
  check('street: bogus coords -> [] (John Smith guard)', bogus.photos.length === 0);

  /* Street slot html. */
  const streetSlot = ccImagery.streetPhotosSlotHtml('5121 Bertha St, Indianapolis, IN 46241', 39.760437, -86.24651, 'gid123');
  check('street slot: carries data-cc-street-photos + lat/lng + gid, no <img>',
    streetSlot.indexOf('data-cc-street-photos') >= 0 && streetSlot.indexOf('data-lat="39.760437"') >= 0
    && streetSlot.indexOf('data-lng="-86.24651"') >= 0 && streetSlot.indexOf('gid123') >= 0 && streetSlot.indexOf('<img') < 0);
}

/* --- wire: index.html popups carry the label + street slot + lightbox caption --- */
(function () {
  const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
  const scripts = [...html.matchAll(/<script(?![^>]*src=)[^>]*>([\s\S]*?)<\/script>/g)].map(m => m[1]).join('\n');
  check('wire: compPhotoPopupHtml prepends the permanent address label',
    scripts.indexOf('addressLabelHtml(address)') > 0);
  check('wire: compPhotoPopupHtml renders the street-photo slot',
    scripts.indexOf('streetPhotosSlotHtml(address, lat, lng, gid)') > 0);
  check('wire: compPhotoPopupHtml main image + caption carry the street-fill hooks',
    scripts.indexOf('data-cc-main-photo') > 0 && scripts.indexOf('data-cc-photo-caption') > 0);
  check('wire: lightbox carries the permanent address label div',
    scripts.indexOf('id="compLbAddr"') > 0 && scripts.indexOf("window._compGalleryAddr[gid]") > 0);
  check('wire: lightbox caption appends the photo chip',
    scripts.indexOf("ccImagery.photoChip(photos[i])") > 0);
  check('wire: compPhotoRegister remembers the gallery address',
    scripts.indexOf('window._compGalleryAddr[gid] = address') > 0);
  /* Dec 5 comps-card restore + Dec 7/8 Street View back (Troy): the
     Street View URL builder lives ONLY in compSubjectStreetView
     (subject card + Property Detail house photo); cc-imagery itself
     still builds no Street View URL. */
  check('wire: Street View URL only in subject + verified-comp builders',
    (scripts.match(/maps\.googleapis\.com\/maps\/api\/streetview\?size=/g) || []).length === 2
    && scripts.indexOf('function compSubjectStreetView(') > 0
    && scripts.indexOf('function compMapSvPhotoFromMetadata(') > 0
    && scripts.includes('radius=50&source=outdoor'));
})();

/* --- basemap switcher: NAIP layer --- */
(function () {
  global.L = fakeLeaflet();
  const map = fakeMap();
  const street = global.L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {});
  street._added = true;
  const rec = ccImagery.addBasemapSwitcher(map, street, { defaultKind: 'street' });
  check('switcher: NAIP layer exists in the switcher',
    !!rec.layers.naip && rec.layers.naip._url.indexOf('basemap.nationalmap.gov') >= 0);
  check('switcher: NAIP layer caps at zoom 16 (no z17+ 404s)',
    rec.layers.naip.options && rec.layers.naip.options.maxZoom === 16 && rec.layers.naip.options.maxNativeZoom === 16);
  map._handlers.baselayerchange({ layer: rec.layers.naip });
  check('switcher: flipping to NAIP remembers the pick', ccImagery.currentBaseKind(map) === 'naip');
  street._added = true;
  street._url = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
  const applied = ccImagery.applyBaseKind(map, street, 'satellite');
  check('applyBaseKind: restores the picked NAIP base via setUrl',
    applied === 'naip' && street._url.indexOf('basemap.nationalmap.gov') >= 0, street._url);
  delete global.L;
})();

/* --- watchPopups: street slot fills before seller slot, indices stay right --- */
async function streetPopupTests() {
  global.window = global.window || {};
  global.window._compGalleries = { gidStreet: [
    { src: 'county', label: 'County aerial — spring 2026, leaves off', source: 'marion', capturedAt: 'spring 2026', distanceM: 0, view: 'Top-down' },
    { src: 'esri', label: 'Fresh aerial — Esri World Imagery', source: 'esri', capturedAt: 'latest release (Nov 18, 2026)', distanceM: 0, view: 'Top-down' }
  ] };
  ccImagery._clearSellerCache();
  ccImagery._clearStreetCache();
  delete global.window.MAPILLARY_TOKEN;
  const map = fakeMap();
  let opened = null;
  map.on = (evt, fn) => { opened = fn; };
  ccImagery.watchPopups(map);
  function makeSlot(attrs) {
    return {
      _attrs: Object.assign({}, attrs),
      getAttribute(k) { const v = this._attrs[k]; return v == null ? '' : v; },
      setAttribute(k, v) { this._attrs[k] = v; },
      textContent: '',
      innerHTML: ''
    };
  }
  const streetSlot = makeSlot({ 'data-cc-street-photos': '', 'data-address': '306 Tyson St, Greenville, NC 27834', 'data-lat': '35.615341', 'data-lng': '-77.386734', 'data-gid': 'gidStreet' });
  const sellerSlot = makeSlot({ 'data-address': '306 Tyson St, Greenville, NC 27834', 'data-gid': 'gidStreet' });
  const mainImg = { src: 'county', _alt: '', setAttribute(k, v) { this['_' + k] = v; } };
  const caption = { textContent: 'County aerial — spring 2026, leaves off · 2 photos — tap to view 🔍' };
  const el = {
    querySelectorAll: () => [streetSlot, sellerSlot],
    querySelector: (sel) => (sel === '[data-cc-main-photo]' ? mainImg : (sel === '[data-cc-photo-caption]' ? caption : null))
  };
  const realFetch = global.fetch;
  global.fetch = function (url) {
    if (url.indexOf('kartaview') >= 0) {
      return Promise.resolve({ ok: true, json: () => Promise.resolve(kvResponse([
        kvPhoto(35.615701, -77.386734, '2022-05-01', 180, 999001)
      ])) });
    }
    if (url.indexOf('photo-link') >= 0) {
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true, sessions: [
        { token: 'TOK123', address: '306 Tyson St, Greenville, NC 27834', photoCount: 1 }
      ] }) });
    }
    return Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true, photos: [
      { key: 'TOK123/front-0', stepId: 'front' }
    ] }) });
  };
  opened({ popup: { getElement: () => el } });
  await new Promise(r => setTimeout(r, 150));
  check('streetPopup: street slot fills with the accepted KartaView thumbnail',
    streetSlot.innerHTML.indexOf('cdn.kartaview.org') >= 0 && streetSlot.innerHTML.indexOf('Street photo') >= 0, streetSlot.innerHTML);
  check('streetPopup: street thumbnail opens the lightbox at gallery index 0 (ahead of the aerial)',
    streetSlot.innerHTML.indexOf("openCompLightbox('gidStreet',0)") >= 0, streetSlot.innerHTML);
  check('streetPopup: street photo splices into the gallery ahead of the aerial',
    global.window._compGalleries.gidStreet[0].source === 'kartaview'
    && global.window._compGalleries.gidStreet[1].source === 'marion', JSON.stringify(global.window._compGalleries.gidStreet.map(p => p.source)));
  check('streetPopup: main popup image swaps to the street photo',
    mainImg.src.indexOf('cdn.kartaview.org') > 0, mainImg.src);
  check('streetPopup: caption count grows to 4 photos (street + 2 aerial + seller)',
    caption.textContent.indexOf('4 photos') > 0, caption.textContent);
  check('streetPopup: seller thumbnail opens the lightbox at the post-splice index (3)',
    sellerSlot.innerHTML.indexOf("openCompLightbox('gidStreet',3)") >= 0, sellerSlot.innerHTML);
  check('streetPopup: seller photo appends after the street photo in the gallery',
    global.window._compGalleries.gidStreet.length === 4
    && global.window._compGalleries.gidStreet[3].label === 'Seller photo — Front of the house');

  /* Honest empty state: no street photo anywhere near -> the slot
     says so in plain text, never a blank. */
  ccImagery._clearStreetCache();
  global.window._compGalleries.gidEmpty = [
    { src: 'esri', label: 'Fresh aerial — Esri World Imagery', source: 'esri', capturedAt: 'latest release (Nov 18, 2026)', distanceM: 0, view: 'Top-down' }
  ];
  const emptySlot = makeSlot({ 'data-cc-street-photos': '', 'data-address': '5121 Bertha St, Indianapolis, IN 46241', 'data-lat': '39.760437', 'data-lng': '-86.24651', 'data-gid': 'gidEmpty' });
  const el2 = {
    querySelectorAll: () => [emptySlot],
    querySelector: () => null
  };
  global.fetch = function (url) {
    if (url.indexOf('kartaview') >= 0) {
      return Promise.resolve({ ok: true, json: () => Promise.resolve(kvResponse([])) });
    }
    return Promise.resolve({ ok: false });
  };
  const map2 = fakeMap();
  let opened2 = null;
  map2.on = (evt, fn) => { opened2 = fn; };
  ccImagery.watchPopups(map2);
  opened2({ popup: { getElement: () => el2 } });
  await new Promise(r => setTimeout(r, 150));
  check('streetPopup: no street photo -> honest empty state in the slot, no <img>',
    emptySlot.textContent.indexOf('No street photo found near this address.') > 0 && emptySlot.innerHTML.indexOf('<img') < 0,
    emptySlot.textContent);
  global.fetch = realFetch;
}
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


/* --- LiDAR hillshade (Dec 10, 2026 — Troy: wire it like Google Earth) --- */
(function lidarTests() {
  const indy = ccImagery.lidarUrl(39.7684, -86.1581, 280);
  check('lidar: Indianapolis routes to Indiana DEM', !!indy && indy.source === 'indiana-dem' && indy.url.indexOf('Indiana_2016_2020_DEM') >= 0);
  check('lidar: Indiana label names QL2 vintage', !!indy && indy.label.indexOf('2016') >= 0 && indy.label.indexOf('QL2') >= 0);
  check('lidar: Indiana export carries Hillshade rule', !!indy && indy.url.indexOf('Hillshade') >= 0);
  const greenville = ccImagery.lidarUrl(35.6127, -77.3664, 280);
  check('lidar: Greenville routes to NC OneMap DEM03 hillshade', !!greenville && greenville.source === 'nc-dem03' && greenville.url.indexOf('DEM03_hillshade') >= 0);
  check('lidar: NC hillshade service needs no rendering rule', !!greenville && greenville.url.indexOf('renderingRule') < 0);
  const bham = ccImagery.lidarUrl(33.5207, -86.8025, 280);
  check('lidar: Birmingham routes to USGS 3DEP', !!bham && bham.source === 'usgs-3dep' && bham.url.indexOf('3DEPElevation') >= 0);
  check('lidar: Jacksonville routes to USGS 3DEP', ccImagery.lidarUrl(30.3322, -81.6557, 280).source === 'usgs-3dep');
  check('lidar: Cleveland routes to USGS 3DEP', ccImagery.lidarUrl(41.4993, -81.6944, 280).source === 'usgs-3dep');
  check('lidar: Kansas City routes to USGS 3DEP', ccImagery.lidarUrl(39.0997, -94.5786, 280).source === 'usgs-3dep');
  check('lidar: no coords -> null', ccImagery.lidarUrl(null, null, 280) === null);
  check('lidar: non-US coords -> null', ccImagery.lidarUrl(51.5074, -0.1278, 280) === null);
  check('lidar: default/invalid half -> 280', ccImagery.lidarUrl(33.5207, -86.8025, 999).halfMeters === 280);
  check('lidar: zoom in 280->140->70 clamps', ccImagery.lidarZoomHalf(280, 1) === 140 && ccImagery.lidarZoomHalf(70, 1) === 70);
  check('lidar: zoom out 280->560 clamps', ccImagery.lidarZoomHalf(280, -1) === 560 && ccImagery.lidarZoomHalf(560, -1) === 560);
  const btn = ccImagery.lidarLinkHtml('317 Pleasant Valley Dr, Birmingham, AL 35217', 33.61, -86.68);
  check('lidar: button renders label + overlay handler', btn.indexOf('⛰️ LiDAR') >= 0 && btn.indexOf('ccImagery.openLidar') >= 0);
  check('lidar: button carries coords + address', btn.indexOf('data-lidar-lat="33.61"') >= 0 && btn.indexOf('317 Pleasant Valley Dr') >= 0);
  const dis = ccImagery.lidarLinkHtml('x', null, null);
  check('lidar: no coords -> disabled span with reason', dis.indexOf('⛰️ LiDAR — no location') >= 0 && dis.indexOf('disabled') >= 0 && dis.indexOf('title=') >= 0);
  const centroid = ccImagery.lidarLinkHtml('x', 33.61, -86.68, { coordsOnly: true, disabledReason: 'Plotted at ZIP centroid — no exact location' });
  check('lidar: ZIP centroid -> disabled, never a link', centroid.indexOf('disabled') >= 0 && centroid.indexOf('<a ') < 0 && centroid.indexOf('ZIP centroid') >= 0);
  const ov = ccImagery.lidarOverlayHtml('317 Pleasant Valley Dr, Birmingham, AL 35217', 33.61, -86.68, 280);
  check('lidar: overlay has pin + address label', ov.indexOf('📍 317 Pleasant Valley Dr') >= 0 && ov.indexOf('📍</div>') >= 0);
  check('lidar: overlay defaults to structures, terrain toggle honest (Dec 19)',
    ov.indexOf('Structures — ') >= 0 && ov.indexOf('data-lidar-mode-btn="terrain"') >= 0
    && ccImagery.lidarOverlayHtml('317 Pleasant Valley Dr, Birmingham, AL 35217', 33.61, -86.68, 280, 'terrain').indexOf('Bare-earth LiDAR — terrain only, not condition') >= 0);
  check('lidar: overlay zoom controls present', ov.indexOf('data-lidar-zoom="-1"') >= 0 && ov.indexOf('data-lidar-zoom="1"') >= 0 && ov.indexOf('280 m view') >= 0);
  check('lidar: overlay img has error handler (no broken icon)', ov.indexOf('lidarImgError') >= 0);
  const ovIn = ccImagery.lidarOverlayHtml('5121 Bertha St, Indianapolis, IN', 39.7604, -86.2465, 140);
  check('lidar: Indy structures overlay = county aerial + parcel lines + 140m (Dec 19)',
    ovIn.indexOf('Marion County aerial') >= 0 && ovIn.indexOf('data-parcel-overlay') >= 0 && ovIn.indexOf('140 m view') >= 0
    && ccImagery.lidarOverlayHtml('5121 Bertha St, Indianapolis, IN', 39.7604, -86.2465, 140, 'terrain').indexOf('Indiana 2016') >= 0);
  const err = ccImagery.lidarErrorHtml('x');
  check('lidar: error state is clear + names fallback', err.indexOf("didn't load") >= 0 && err.indexOf('Fresh aerial') >= 0);
  const idx = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
  check('lidar: index.html wires button into imagery row', idx.indexOf('lidarLinkHtml(addr, lat, lng, opts)') >= 0);
  check('lidar: index.html wrapper delegates to cc-imagery', idx.indexOf('ccImagery.lidarLinkHtml') >= 0);
})();

/* ---- Dec 10 design batch: aerial zoom + fly-around ---- */
(function designBatchTests() {
  check('aerial zoom: 280->140 in, clamps at 70/560',
    ccImagery.aerialZoomHalf(280, 1) === 140 && ccImagery.aerialZoomHalf(70, 1) === 70
    && ccImagery.aerialZoomHalf(560, -1) === 560);
  const base = ccImagery.freshAerialLink(33.61, -86.68).url;
  const tight = ccImagery.aerialUrlAtHalf(base, 33.61, -86.68, 70);
  check('aerial zoom: re-export swaps bbox + smaller size', tight !== base && tight.indexOf('size=384,240') >= 0);
  const fly = ccImagery.flyLinkHtml('317 Pleasant Valley Dr, Birmingham, AL 35217', 33.61, -86.68);
  check('fly: button renders with handler + address', fly.indexOf('🎥 Fly-around') >= 0 && fly.indexOf('openFlyAround') >= 0 && fly.indexOf('317 Pleasant Valley Dr') >= 0);
  const flyDis = ccImagery.flyLinkHtml('x', null, null);
  check('fly: no coords -> disabled, never a link', flyDis.indexOf('disabled') >= 0 && flyDis.indexOf('<a ') < 0);
  const frames = ccImagery.flyFrames(33.61, -86.68, base);
  check('fly: 16 frames orbit-in 560m -> 70m', frames.length === 16 && frames[0].half === 560 && frames[15].half === 70);
  const idx2 = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
  check('design: index wires fly-around + design system + Birmingham pill',
    idx2.indexOf('flyLinkHtml(addr, lat, lng, opts)') >= 0 && idx2.indexOf('cc-design.css') >= 0
    && idx2.indexOf('mktPill-alabama') >= 0);
})();

(async () => {
  await sellerTests();
  await streetTests();
  await streetPopupTests();
  await popupTests();
  console.log('\ncc-imagery: ' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})();
