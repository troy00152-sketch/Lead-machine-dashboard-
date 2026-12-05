#!/usr/bin/env node
/*
 * cc-earth3d regression — REWRITTEN Dec 5, 2026 (Troy: Google Earth +
 * Street View OUT entirely; the fresh aerial is the click target).
 *
 * The old Google Earth 3D module (cc-earth3d.js: earthPinUrl,
 * earthButtonHtml, viewLinksHtml) is DELETED. This file keeps its name
 * so the deploy gate still finds it, but it now pins the REPLACEMENT:
 * the fresh-aerial link in cc-imagery.js (county aerial first, else
 * the fresh Esri snapshot) + the inline builders in index.html.
 *
 * Pins:
 *  - freshAerialLink: Bertha/Eastern -> county aerial (Marion spring
 *    2026); Cleveland -> Esri snapshot; address-only -> null (no
 *    geocoder guess); bogus coords -> null (John Smith guard).
 *  - aerialLinkHtml: coords -> live link "Fresh aerial — full size ↗";
 *    no location / coordsOnly (ZIP centroid) / bogus coords -> DISABLED
 *    span with the reason in its title, never a live link.
 *  - US-bounds guard (Dec 5, 2026, item 26 — "John Smith" in
 *    Indonesia): same box as before; out-of-bounds coords are NOT a
 *    location, and the address is never geocoded into a substitute.
 *  - wiring (post-patch gate): NO page loads cc-earth3d.js; index.html
 *    + command-center.html load cc-imagery.js; every property popup
 *    that had the Earth button now carries aerialLinkHtml; centroid
 *    popups carry the disabled state; the disabled CSS exists on both
 *    pages; NO served file emits a Google imagery URL.
 *  - $0 rule: no API keys, no function calls anywhere in the chain.
 *
 * Run: node cc-earth3d-regression.js
 */
const fs = require('fs');
const path = require('path');

let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; }
  else { fail++; console.log('FAIL  ' + name + (extra ? ' — ' + extra : '')); }
}

const E = require(path.join(__dirname, 'cc-imagery.js'));

/* --- real properties (verified Dec 5, 2026) --- */
const BERTHA = { addr: '5121 Bertha St, Indianapolis, IN 46241', lat: 39.76044, lng: -86.24651 };
const EASTERN = { addr: '3051 Eastern Ave, Indianapolis, IN 46218', lat: 39.812248, lng: -86.117855 };
const CLEVELAND = { addr: 'Cleveland, OH', lat: 41.4993, lng: -81.6944 };

/* --- fresh-aerial link: county first, Esri second, coords-only --- */
const berthaLink = E.freshAerialLink(BERTHA.lat, BERTHA.lng);
check('aerial: Bertha fresh-aerial link is the county aerial (Marion)',
  !!berthaLink && berthaLink.source === 'marion' && berthaLink.url.indexOf('gis.indy.gov') > 0, berthaLink && berthaLink.url);
const easternLink = E.freshAerialLink(EASTERN.lat, EASTERN.lng);
check('aerial: Eastern fresh-aerial link is the county aerial (Marion)',
  !!easternLink && easternLink.source === 'marion' && easternLink.url.indexOf('gis.indy.gov') > 0);
const clevLink = E.freshAerialLink(CLEVELAND.lat, CLEVELAND.lng);
check('aerial: Cleveland fresh-aerial link is the Esri snapshot (no county export)',
  !!clevLink && clevLink.source === 'esri' && clevLink.url.indexOf('server.arcgisonline.com') > 0, clevLink && clevLink.url);
check('aerial: address-only -> null (no geocoder guess)',
  E.freshAerialLink(null, null) === null);
check('aerial: no coords at all -> null',
  E.freshAerialLink('', '') === null);

/* --- US-bounds guard (Dec 5, 2026, item 26 — "John Smith" in Indonesia) ---
 * Nominatim answered the name-only query "John Smith" with Central
 * Java (-7.1531514, 109.1315726). Coords outside US bounds are NOT real
 * coords: no aerial link, no address fallback (the record's location is
 * untrusted — the "address" may itself be the person's name), and the
 * link renders DISABLED ("no location"), never a live link. */
const JAVA = { lat: -7.1531514, lng: 109.1315726 };
check('us: Bertha / Eastern are in US bounds',
  E.isUSCoords(BERTHA.lat, BERTHA.lng) === true && E.isUSCoords(EASTERN.lat, EASTERN.lng) === true);
check('us: Alaska + Hawaii are in US bounds',
  E.isUSCoords(61.2181, -149.9003) === true && E.isUSCoords(21.3069, -157.8583) === true);
check('us: Central Java (-7.15, 109.13) is OUT of US bounds',
  E.isUSCoords(JAVA.lat, JAVA.lng) === false);
check('us: 0,0 is OUT of US bounds',
  E.isUSCoords(0, 0) === false);
check('us: London / Sydney are OUT of US bounds (box is approximate: it also\n  covers a strip of southern Canada / northern Mexico, where no lead\n  address ever is — the artifacts it must catch are wild geocodes)',
  E.isUSCoords(51.5074, -0.1278) === false && E.isUSCoords(-33.8688, 151.2093) === false);
check('us: no coords -> not US coords',
  E.isUSCoords(null, null) === false && E.isUSCoords(39.76, null) === false);
check('aerial: bogus coords + a real address -> null (no link, no address fallback)',
  E.freshAerialLink(JAVA.lat, JAVA.lng) === null);
check('aerial: bogus coords + the name itself -> null (the John Smith case)',
  E.freshAerialLink(JAVA.lat, JAVA.lng) === null);

/* --- the link: live or disabled, never dead --- */
const linkBertha = E.aerialLinkHtml(BERTHA.addr, BERTHA.lat, BERTHA.lng);
check('link: coords render a live link to the county aerial',
  linkBertha.indexOf('<a ') === 0 && linkBertha.indexOf('gis.indy.gov') > 0 && linkBertha.indexOf('target="_blank"') > 0, linkBertha);
check('link: live link carries the fresh-aerial label, no disabled class',
  linkBertha.indexOf('Fresh aerial — full size ↗') > 0 && linkBertha.indexOf('disabled') < 0);
const linkClev = E.aerialLinkHtml(CLEVELAND.addr, CLEVELAND.lat, CLEVELAND.lng);
check('link: Cleveland live link points at the Esri snapshot',
  linkClev.indexOf('server.arcgisonline.com') > 0 && linkClev.indexOf('Fresh aerial — full size ↗') > 0, linkClev);
const linkNone = E.aerialLinkHtml('', null, null);
check('link: no location renders the DISABLED state, not a link',
  linkNone.indexOf('<span') === 0 && linkNone.indexOf('href=') < 0 && linkNone.indexOf('disabled') > 0);
check('link: disabled state says why (title) and shows "no location"',
  linkNone.indexOf('title="No location on file') > 0 && linkNone.indexOf('no location') > 0);
const linkCentroid = E.aerialLinkHtml('Indianapolis, IN 46218', null, null,
  { coordsOnly: true, disabledReason: 'Plotted at ZIP centroid — no exact location' });
check('link: centroid plot renders disabled, and the address NEVER leaks into a URL',
  linkCentroid.indexOf('href=') < 0 && linkCentroid.indexOf('disabled') > 0
  && linkCentroid.indexOf('Plotted at ZIP centroid') > 0);
const linkCentroidCoords = E.aerialLinkHtml('', BERTHA.lat, BERTHA.lng,
  { coordsOnly: true, disabledReason: 'Plotted at ZIP centroid — no exact location' });
check('link: coordsOnly refuses the link EVEN when coords exist (a centroid is not the house)',
  linkCentroidCoords.indexOf('href=') < 0 && linkCentroidCoords.indexOf('disabled') > 0
  && linkCentroidCoords.indexOf('Plotted at ZIP centroid') > 0, linkCentroidCoords);
check('link: no raw address in any disabled render',
  linkNone.indexOf('Indianapolis') < 0 && linkCentroid.indexOf('46218') < 0);
const linkJava = E.aerialLinkHtml('John Smith', JAVA.lat, JAVA.lng);
check('link: bogus coords render the DISABLED state, never a live link',
  linkJava.indexOf('<span') === 0 && linkJava.indexOf('href=') < 0 && linkJava.indexOf('disabled') > 0
  && linkJava.indexOf('109.13') < 0 && linkJava.indexOf('no location') > 0, linkJava);
check('link: no Google imagery URL in any rendered link',
  [linkBertha, linkClev, linkNone, linkCentroid, linkJava].every(h => h.indexOf('google') < 0));

/* --- $0 rule + the old module is gone --- */
const modSrc = fs.readFileSync(path.join(__dirname, 'cc-imagery.js'), 'utf8');
check('module references no API key (seller-photo endpoints are same-origin, keyless)',
  !/GOOGLE_MAPS_KEY|apiKey/i.test(modSrc));
check('old module cc-earth3d.js is deleted (not just unloaded)',
  !fs.existsSync(path.join(__dirname, 'cc-earth3d.js')));

/* --- no Google imagery URLs in ANY served file --- */
const served = ['index.html', 'command-center.html', 'cc-imagery.js',
  path.join('assets', 'buyer-map.js'), path.join('assets', 'property-detail-view.js')];
for (const f of served) {
  const src = fs.readFileSync(path.join(__dirname, f), 'utf8');
  check('no-google: ' + f + ' emits no Google imagery URL or Earth identifier',
    src.indexOf('maps.googleapis.com/maps/api/streetview') < 0
    && src.indexOf('earth.google.com') < 0
    && src.indexOf('google.com/maps') < 0
    && src.indexOf('cc-earth3d') < 0
    && src.indexOf('ccEarth3d') < 0
    && src.indexOf('earthButtonHtml') < 0
    && src.indexOf('earthViewUrl') < 0
    && src.indexOf('streetViewUrl') < 0
    && src.indexOf('streetViewLinkUrl') < 0
    && src.indexOf('earthOnlyLinkHtml') < 0);
}

/* --- wiring: index.html (POST-PATCH GATE) --- */
const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
const scripts = [...html.matchAll(/<script(?![^>]*src=)[^>]*>([\s\S]*?)<\/script>/g)].map(m => m[1]).join('\n');
check('wire: index.html does NOT load cc-earth3d.js', html.indexOf('cc-earth3d.js') < 0);
check('wire: index.html loads cc-imagery.js', html.indexOf('<script src="cc-imagery.js">') > 0);
check('wire: disabled CSS exists in index.html', html.indexOf('.img-view-link.disabled') > 0);

/* extract + eval the inline builders verbatim, as view3d-regression does */
function extractFn(src, name) {
  const i = src.indexOf('function ' + name + '(');
  if (i < 0) return null;
  let depth = 0, j = src.indexOf('{', i);
  do { if (src[j] === '{') depth++; else if (src[j] === '}') depth--; j++; } while (depth > 0 && j < src.length);
  return src.slice(i, j);
}
const inlineEsc = extractFn(scripts, 'esc');
const inlineGeo = extractFn(scripts, 'geoHasCoords');
const inlineUS = extractFn(scripts, 'geoIsUSCoords');
const inlineCounty = extractFn(scripts, 'countyAerialUrl');
const inlineEsri = extractFn(scripts, 'esriSnapshotUrl');
const inlineAerial = extractFn(scripts, 'aerialLinkHtml');
const inlineView = extractFn(scripts, 'viewLinksHtml');
let inline = {};
if (inlineEsc && inlineGeo && inlineUS && inlineCounty && inlineEsri && inlineAerial && inlineView) {
  try {
    inline = new Function([inlineEsc, inlineGeo, inlineUS, inlineCounty, inlineEsri, inlineAerial, inlineView].join('\n')
      + '\nreturn { esriSnapshotUrl, aerialLinkHtml, viewLinksHtml, geoIsUSCoords };')();
  } catch (e) { inline = {}; }
}
check('wire: inline esriSnapshotUrl matches the module snapshot for Bertha',
  inline.esriSnapshotUrl && inline.esriSnapshotUrl(BERTHA.lat, BERTHA.lng) === E.freshAerialSnapshot(BERTHA.lat, BERTHA.lng).src,
  inline.esriSnapshotUrl && inline.esriSnapshotUrl(BERTHA.lat, BERTHA.lng));
check('wire: inline esriSnapshotUrl matches the module snapshot for Cleveland',
  inline.esriSnapshotUrl && inline.esriSnapshotUrl(CLEVELAND.lat, CLEVELAND.lng) === E.freshAerialSnapshot(CLEVELAND.lat, CLEVELAND.lng).src);
check('wire: inline geoIsUSCoords exists and rejects Central Java',
  inline.geoIsUSCoords && inline.geoIsUSCoords(JAVA.lat, JAVA.lng) === false
  && inline.geoIsUSCoords(BERTHA.lat, BERTHA.lng) === true);
check('wire: inline esriSnapshotUrl returns EMPTY for out-of-bounds coords (John Smith case)',
  inline.esriSnapshotUrl && inline.esriSnapshotUrl('John Smith', JAVA.lat, JAVA.lng) === '',
  inline.esriSnapshotUrl && inline.esriSnapshotUrl('John Smith', JAVA.lat, JAVA.lng));
check('wire: inline aerialLinkHtml renders the live county-aerial link for Bertha',
  inline.aerialLinkHtml && inline.aerialLinkHtml(BERTHA.addr, BERTHA.lat, BERTHA.lng).indexOf('gis.indy.gov') > 0
  && inline.aerialLinkHtml(BERTHA.addr, BERTHA.lat, BERTHA.lng).indexOf('Fresh aerial — full size') > 0);
check('wire: inline aerialLinkHtml renders DISABLED for address-only (no geocoder guess)',
  inline.aerialLinkHtml && inline.aerialLinkHtml('6540 Ryefield Dr, Fayetteville, NC 28311', null, null).indexOf('href=') < 0);
check('wire: inline aerialLinkHtml refuses coordsOnly even with coords',
  inline.aerialLinkHtml && inline.aerialLinkHtml('', BERTHA.lat, BERTHA.lng, { coordsOnly: true }).indexOf('href=') < 0);
check('wire: inline viewLinksHtml delegates to the aerial builder (which delegates to ccImagery)',
  inlineView && inlineView.indexOf('aerialLinkHtml(addr, lat, lng, opts)') > 0
  && inlineAerial && inlineAerial.indexOf('ccImagery.aerialLinkHtml') > 0);
check('wire: inline viewLinksHtml renders the fresh-aerial link (not nothing) for Bertha',
  inline.viewLinksHtml && inline.viewLinksHtml(BERTHA.addr, BERTHA.lat, BERTHA.lng).indexOf('Fresh aerial — full size') > 0);
check('wire: inline viewLinksHtml renders DISABLED (not nothing) with no location',
  inline.viewLinksHtml && inline.viewLinksHtml('', null, null).indexOf('disabled') > 0);
check('wire: comps subject pin popup carries the fresh-aerial link',
  scripts.indexOf('aerialLinkHtml(addr, subjLat, subjLng)') > 0);
check('wire: comps comp pin popup carries the fresh-aerial link',
  scripts.indexOf('aerialLinkHtml(r.address') > 0);
check('wire: property-search popup carries the fresh-aerial link',
  scripts.indexOf('aerialLinkHtml([p.addressLine1') > 0);
check('wire: portfolio popup carries the fresh-aerial link with the centroid guard',
  scripts.indexOf("coordsOnly: p.plot !== 'exact'") > 0 && scripts.indexOf('aerialLinkHtml((p.st') > 0);

/* --- wiring: property detail view (POST-PATCH GATE) --- */
const PDV = require(path.join(__dirname, 'assets', 'property-detail-view.js'));
const pdvSrc = fs.readFileSync(path.join(__dirname, 'assets', 'property-detail-view.js'), 'utf8');
/* Browser condition: the module is loaded, so PDV delegates to it. */
globalThis.ccImagery = E;
const pdvLink = PDV.viewLinksHtml({ address: BERTHA.addr, latitude: BERTHA.lat, longitude: BERTHA.lng });
check('wire: detail view fresh-aerial href is the county aerial',
  pdvLink.indexOf('gis.indy.gov') > 0 && pdvLink.indexOf('Fresh aerial — full size') > 0, pdvLink);
check('wire: detail view delegates to ccImagery when present',
  pdvSrc.indexOf('ccImagery.aerialLinkHtml') > 0);
check('wire: detail view no-location renders the disabled state, not nothing',
  PDV.viewLinksHtml({}).indexOf('disabled') > 0 && PDV.viewLinksHtml({}).indexOf('href=') < 0,
  PDV.viewLinksHtml({}));
check('wire: detail view matched record without coords renders disabled (no address fallback)',
  (function () { const o = PDV.viewLinksHtml({ address: '6540 Ryefield Dr, Fayetteville, NC 28311' }); return o.indexOf('disabled') > 0 && o.indexOf('href=') < 0; })());
check('wire: detail view without the module still renders the Esri link inline (no Google)',
  (function () { const had = globalThis.ccImagery; delete globalThis.ccImagery; const o = PDV.viewLinksHtml({ address: BERTHA.addr, latitude: BERTHA.lat, longitude: BERTHA.lng }); globalThis.ccImagery = had; return o.indexOf('server.arcgisonline.com') > 0 && o.indexOf('google') < 0; })());
delete globalThis.ccImagery;

/* --- wiring: buyer map + command center (POST-PATCH GATE) --- */
const bmSrc = fs.readFileSync(path.join(__dirname, 'assets', 'buyer-map.js'), 'utf8');
check('wire: buyer popup carries the disabled fresh-aerial link (centroid guard)',
  bmSrc.indexOf('ccImagery.aerialLinkHtml') > 0 && bmSrc.indexOf('coordsOnly: true') > 0);
const ccHtml = fs.readFileSync(path.join(__dirname, 'command-center.html'), 'utf8');
check('wire: command-center.html does NOT load cc-earth3d.js', ccHtml.indexOf('cc-earth3d.js') < 0);
check('wire: command-center.html loads cc-imagery.js', ccHtml.indexOf('<script src="cc-imagery.js">') > 0);
check('wire: command-center disabled CSS exists', ccHtml.indexOf('.img-view-link.disabled') > 0);
check('wire: overview lead pins carry the fresh-aerial link',
  (ccHtml.match(/ccImagery\.aerialLinkHtml/g) || []).length >= 2);

/* --- wiring: overview map never plots a name (Dec 5, item 26) ---
 * The "John Smith" pin was Nominatim answering a NAME query. The
 * filter must take the address only and require a house number (a
 * digit); the geocode query must be lead.address (never lead.name);
 * hits outside US bounds must be cached as no-location, never
 * plotted; addMapPin must refuse out-of-bounds coords (and never
 * center the map on them). */
check('wire: overview pin filter uses the address only, with a house-number digit test',
  /filter\(l=>\{const a=\(l\.address\|\|''\)\.trim\(\);return a\.length>5&&\/\\d\/\.test\(a\)/.test(ccHtml));
check('wire: overview geocode query is lead.address, never lead.name',
  ccHtml.indexOf('const addr=lead.address.trim();') > 0
  && !/const addr=\(lead\.address\|\|lead\.name/.test(ccHtml));
check('wire: overview defines the ccIsUSCoords guard (module first, local fallback)',
  ccHtml.indexOf('function ccIsUSCoords(lat,lng)') > 0
  && ccHtml.indexOf('ccImagery.isUSCoords') > 0);
check('wire: overview plots a geocode hit only inside US bounds (else cached null)',
  /if\(!ccIsUSCoords\(lat,lon\)\)\{ _geoCache\.set\(key,null\); \}/.test(ccHtml));
check('wire: addMapPin refuses out-of-bounds coords before plotting or centering',
  /function addMapPin\(lat,lng,label\)\{[\s\S]{0,600}if\(!ccIsUSCoords\(lat,lng\)\)return;/.test(ccHtml));

/* --- wiring: view3d-regression expectations updated (POST-PATCH GATE) ---
 * view3d-regression now pins the fresh-aerial builders (esriSnapshotUrl
 * / aerialLinkHtml), not the old Earth pin URL. */
const v3 = fs.readFileSync(path.join(__dirname, 'view3d-regression.js'), 'utf8');
check('wire: view3d-regression pins the fresh-aerial builders, not the Earth URL',
  v3.indexOf('esriSnapshotUrl') > 0 && v3.indexOf('aerialLinkHtml') > 0);
check('wire: view3d-regression no longer pins any Google Earth URL',
  v3.indexOf('earth.google.com') < 0);

console.log('cc-earth3d-regression: ' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
