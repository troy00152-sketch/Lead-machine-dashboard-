#!/usr/bin/env node
/*
 * Fresh-aerial link regression — REWRITTEN Dec 5, 2026 (Troy: Google
 * Earth + Street View OUT entirely; the fresh aerial is the click
 * target). This file was view3d-regression.js (the Google Earth /
 * Street View deep links, Nov 13); it keeps its name so the deploy
 * gate still finds it, but it now pins the REPLACEMENT builders in
 * index.html inline code + the property detail view.
 *
 * Pins:
 *  - the URL builders live in index.html inline code, extract cleanly and run
 *  - esriSnapshotUrl: house-centered Esri export, 140 m box, 800x500;
 *    coords-only — an address alone builds NO link (no geocoder guess),
 *    out-of-bounds coords build no URL (John Smith guard)
 *  - aerialLinkHtml / viewLinksHtml: coords -> the live "Fresh aerial —
 *    full size ↗" link (county aerial first, else Esri); no location /
 *    coordsOnly (ZIP centroid) / bogus coords -> the DISABLED span with
 *    the reason in its title, never a dead link, never a fake target
 *  - lead modal tabs are satellite / county / photo only (no street/map);
 *    a saved legacy default ('street' / 'map') maps to 'satellite'
 *  - renderImgFrame serves photo / county / satellite only; no coords
 *    -> the no-photo message, never a substitute
 *  - wiring: the lead-modal gallery renders the link right beside the
 *    Zillow listing-photos link, and the comps subject card renders it
 *    under the photo — both bound to the record being displayed
 *  - $0 rule: no API keys, no function calls in the URL builders
 */
const fs = require('fs');
const path = require('path');

let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; /* console.log('  ok  ' + name); */ }
  else { fail++; console.log('FAIL  ' + name + (extra ? ' — ' + extra : '')); }
}

const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
const scripts = [...html.matchAll(/<script(?![^>]*src=)[^>]*>([\s\S]*?)<\/script>/g)].map(m => m[1]).join('\n');

/* --- extract + eval the builder functions verbatim from index.html --- */
const names = ['esc', 'geoHasCoords', 'geoIsUSCoords', 'esriSnapshotUrl', 'aerialLinkHtml', 'viewLinksHtml', 'leadFullAddress', 'countyAerialUrl'];
const fns = {};
for (const n of names) {
  const i = scripts.indexOf('function ' + n + '(');
  if (i < 0) { fns[n] = null; continue; }
  let depth = 0, j = scripts.indexOf('{', i);
  do { if (scripts[j] === '{') depth++; else if (scripts[j] === '}') depth--; j++; } while (depth > 0 && j < scripts.length);
  fns[n] = scripts.slice(i, j);
}
check('all builder functions found in index.html', names.every(n => fns[n]), names.filter(n => !fns[n]).join(', '));
const ctx = {};
if (names.every(n => fns[n])) {
  const factory = new Function(names.map(n => fns[n]).join('\n') + '\nreturn { ' + names.join(', ') + ' };');
  Object.assign(ctx, factory());
}
const { esriSnapshotUrl, aerialLinkHtml, viewLinksHtml, leadFullAddress, countyAerialUrl, geoIsUSCoords } = ctx;

/* --- Esri snapshot: coords-only, 140 m box, house-centered --- */
const BERTHA = { addr: '5121 Bertha St, Indianapolis, IN 46241', lat: 39.76044, lng: -86.24651 };
const EASTERN = { addr: '3051 Eastern Ave, Indianapolis, IN 46218', lat: 39.812248, lng: -86.117855 };
const berthaSnap = esriSnapshotUrl ? esriSnapshotUrl(BERTHA.lat, BERTHA.lng) : '';
check('esri: Bertha builds the World Imagery export URL',
  berthaSnap.indexOf('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/export?bbox=') === 0, berthaSnap);
check('esri: snapshot is 800x500 jpg, Web Mercator in/out',
  berthaSnap.indexOf('bboxSR=3857&imageSR=3857&size=800,500&format=jpg&f=image') > 0);
const esriBbox = (berthaSnap.split('bbox=')[1] || '').split('&')[0].split(',').map(Number);
check('esri: bbox is 140 projected meters square', esriBbox.length === 4 && Math.abs((esriBbox[2] - esriBbox[0]) - 140) < 0.3 && Math.abs((esriBbox[3] - esriBbox[1]) - 140) < 0.3);
check('esri: bbox centered on the property (Web Mercator)',
  esriBbox.length === 4 && Math.abs((esriBbox[0] + esriBbox[2]) / 2 - (-9600917.3)) < 1 && Math.abs((esriBbox[1] + esriBbox[3]) / 2 - 4831190.5) < 1,
  berthaSnap);
check('esri: string coords accepted',
  esriSnapshotUrl && esriSnapshotUrl('39.76044', '-86.24651') === berthaSnap);
check('esri: address-only builds NO url (no geocoder guess)',
  esriSnapshotUrl && esriSnapshotUrl(null, null) === '');
check('esri: bogus coords (Indonesia) build NO url (John Smith guard)',
  esriSnapshotUrl && esriSnapshotUrl(-7.1531514, 109.1315726) === '');
check('esri: non-numeric coords build NO url',
  esriSnapshotUrl && esriSnapshotUrl('abc', 'def') === '');

/* --- aerial link: live or disabled, never dead --- */
const rendered = aerialLinkHtml ? aerialLinkHtml('6540 Ryefield Dr, Fayetteville, NC 28311', 35.05, -78.87) : '';
check('aerialLink: coords render the live fresh-aerial link', rendered.indexOf('<a ') === 0 && rendered.indexOf('Fresh aerial — full size ↗') > 0, rendered);
check('aerialLink: link opens in a new tab', (rendered.match(/target="_blank"/g) || []).length === 1);
check('aerialLink: Fayetteville href is the Esri snapshot (no county aerial there)',
  rendered.indexOf('server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/export?bbox=') > 0, rendered);
const berthaLink = aerialLinkHtml ? aerialLinkHtml(BERTHA.addr, BERTHA.lat, BERTHA.lng) : '';
check('aerialLink: Bertha href is the county aerial (Marion first)',
  berthaLink.indexOf('gis.indy.gov') > 0, berthaLink);
check('aerialLink: address-only renders DISABLED, never a link',
  aerialLinkHtml && (function (h) { return h.indexOf('<span') === 0 && h.indexOf('href=') < 0 && h.indexOf('disabled') > 0 && h.indexOf('no location') > 0; })(
    aerialLinkHtml('6540 Ryefield Dr, Fayetteville, NC 28311', null, null)));
check('aerialLink: no location at all renders DISABLED with the reason in its title',
  aerialLinkHtml && (function (h) { return h.indexOf('title="No location on file') > 0; })(aerialLinkHtml('', null, null)));
check('aerialLink: coordsOnly (ZIP centroid) renders DISABLED even with coords',
  aerialLinkHtml && (function (h) { return h.indexOf('href=') < 0 && h.indexOf('Plotted at ZIP centroid') > 0; })(
    aerialLinkHtml('', BERTHA.lat, BERTHA.lng, { coordsOnly: true, disabledReason: 'Plotted at ZIP centroid — no exact location' })));
check('aerialLink: bogus coords render DISABLED, never a link to Indonesia',
  aerialLinkHtml && aerialLinkHtml('John Smith', -7.1531514, 109.1315726).indexOf('href=') < 0);
check('aerialLink: no Google imagery URL in any rendered link',
  [rendered, berthaLink].every(h => h.indexOf('google') < 0));

/* --- viewLinksHtml: the same link, same shape --- */
check('viewLinksHtml: coords render the fresh-aerial link',
  viewLinksHtml && viewLinksHtml('6540 Ryefield Dr, Fayetteville, NC 28311', 35.05, -78.87).indexOf('Fresh aerial — full size ↗') > 0);
check('viewLinksHtml: no location renders DISABLED (not nothing)',
  viewLinksHtml && viewLinksHtml('', null, null).indexOf('disabled') > 0);
check('viewLinksHtml: delegates to ccImagery when present (single source of truth)',
  fns.viewLinksHtml && fns.viewLinksHtml.indexOf('aerialLinkHtml(addr, lat, lng, opts)') > 0
  && fns.aerialLinkHtml && fns.aerialLinkHtml.indexOf('ccImagery.aerialLinkHtml') > 0);

/* --- lead address assembly --- */
check('leadFullAddress joins street/city/state/zip',
  leadFullAddress && leadFullAddress({ address: '236 N Mount St', city: 'Indianapolis', state: 'IN', zip: '46222' })
    === '236 N Mount St, Indianapolis, IN, 46222');
check('leadFullAddress skips blanks',
  leadFullAddress && leadFullAddress({ address: '1 Main St', state: 'NC' }) === '1 Main St, NC');

/* --- modal tabs + default view: street/map are gone --- */
check('tabs: modal has a Photo tab (conditional on a provider photo)',
  scripts.indexOf("data-mode=\"photo\"") > 0);
check('tabs: modal has NO Street tab', scripts.indexOf("data-mode=\"street\"") < 0);
check('tabs: modal has NO Map tab', scripts.indexOf("data-mode=\"map\"") < 0);
check('tabs: settings picker has County + Photo buttons, no Street/Map',
  html.indexOf("data-mode=\"county\"") > 0 && html.indexOf("data-mode=\"photo\"") > 0
  && html.indexOf("data-mode=\"street\"") < 0 && html.indexOf("data-mode=\"map\"") < 0);
(function () {
  const gv = (function (src) {
    const i = src.indexOf('function getDefaultImgView(');
    if (i < 0) return null;
    let depth = 0, j = src.indexOf('{', i);
    do { if (src[j] === '{') depth++; else if (src[j] === '}') depth--; j++; } while (depth > 0 && j < src.length);
    return src.slice(i, j);
  })(scripts);
  check('default view: getDefaultImgView found in index.html', !!gv);
  if (!gv) return;
  global.localStorage = { _v: null, getItem() { return this._v; }, setItem(k, v) { this._v = v; } };
  const getDefaultImgView = new Function(gv + '\nreturn getDefaultImgView;')();
  global.localStorage._v = 'street';
  check('default view: legacy saved "street" maps to "satellite"', getDefaultImgView() === 'satellite');
  global.localStorage._v = 'map';
  check('default view: legacy saved "map" maps to "satellite"', getDefaultImgView() === 'satellite');
  global.localStorage._v = 'county';
  check('default view: saved "county" stays "county"', getDefaultImgView() === 'county');
  global.localStorage._v = null;
  check('default view: no saved value defaults to "satellite"', getDefaultImgView() === 'satellite');
  delete global.localStorage;
})();

/* --- renderImgFrame: photo / county / satellite only --- */
(function () {
  function extract(src, name) {
    const i = src.indexOf('function ' + name + '(');
    if (i < 0) return null;
    let depth = 0, j = src.indexOf('{', i);
    do { if (src[j] === '{') depth++; else if (src[j] === '}') depth--; j++; } while (depth > 0 && j < src.length);
    return src.slice(i, j);
  }
  const rif = extract(scripts, 'renderImgFrame');
  check('frame: renderImgFrame found in index.html', !!rif);
  if (!rif) return;
  check('frame: serves the photo mode (provider photo only)',
    rif.indexOf("imgMode==='photo'") > 0 && rif.indexOf("prImgUrl(l, 'photo')") > 0);
  check('frame: serves the county mode with the Esri fallback',
    rif.indexOf("imgMode==='county'") > 0 && rif.indexOf('countyAerialUrl(l.latitude, l.longitude) || esriSnapshotUrl(l.latitude, l.longitude)') > 0);
  check('frame: satellite mode is the fresh Esri snapshot',
    rif.indexOf("imgMode='satellite'") > 0 && rif.indexOf("url = esriSnapshotUrl(l.latitude, l.longitude)") > 0);
  check('frame: no street/map modes left',
    rif.indexOf("imgMode==='street'") < 0 && rif.indexOf("imgMode==='map'") < 0
    && rif.indexOf('streetViewUrl') < 0 && rif.indexOf('satelliteUrl(') < 0 && rif.indexOf('mapUrl(') < 0);
  check('frame: no-photo state is the clear aerial message',
    rif.indexOf('No aerial imagery for this address yet.') > 0);
  check('frame: load failure message names the aerial, not Street View',
    rif.indexOf('Aerial imagery failed to load for this address.') > 0);
  check('frame: gallery thumbs are provider + Esri + county (no street/map)',
    rif.indexOf("title=\"Property photo\"") > 0 && rif.indexOf("title=\"Satellite view\"") > 0
    && rif.indexOf("title=\"County aerial — spring, leaves off\"") > 0);
})();

/* --- wiring in the page --- */
check('lead modal: link renders beside the Zillow listing-photos link',
  /zillowUrl\(l\)[\s\S]{0,220}viewLinksHtml\(leadFullAddress\(l\), l\.latitude, l\.longitude\)/.test(scripts));
check('comps subject card: link renders under the photo, bound to the subject record',
  scripts.indexOf("photoHtml\n    + viewLinksHtml(showAddr, prop.latitude, prop.longitude)") > 0);
check('button CSS present (.img-view-link)', html.indexOf('.img-view-link{') > 0);

/* --- property detail view (lower Comps detail section, Nov 16, Troy) ---
 * The detail panel under the comps form was the one place the Earth /
 * Street View buttons were missing. The module carries its own builders
 * (self-contained IIFE); index.html must hand it the subject coords. */
const PDV = require(path.join(__dirname, 'assets', 'property-detail-view.js'));
const pdvSrc = fs.readFileSync(path.join(__dirname, 'assets', 'property-detail-view.js'), 'utf8');
const dv = PDV.viewLinksHtml({ address: '236 N Mount St', city: 'Indianapolis', state: 'IN', zip: '46222', latitude: 39.77, longitude: -86.17 });
check('detail view: renders the fresh-aerial link', dv.indexOf('Fresh aerial — full size ↗') > 0);
check('detail view: inline (no-module) href is the Esri snapshot (county rides the module)',
  dv.indexOf('server.arcgisonline.com') > 0, dv);
check('detail view: renders NO Street View link', dv.indexOf('Street View') < 0 && dv.indexOf('streetview') < 0);
check('detail view: matched record without coords renders DISABLED (no address fallback)',
  (function () { const o = PDV.viewLinksHtml({ address: '6540 Ryefield Dr, Fayetteville, NC 28311' }); return o.indexOf('disabled') > 0 && o.indexOf('href=') < 0; })());
check('detail view: no address and no coords renders DISABLED, not nothing',
  PDV.viewLinksHtml({}).indexOf('disabled') > 0 && PDV.viewLinksHtml({}).indexOf('href=') < 0);
check('detail view: header wires the links under the carousel',
  pdvSrc.indexOf("carouselHtml(v.photos || [], v.zillowUrl || '')\n      + viewLinksHtml(v)") > 0);
check('comps detail data carries the subject coords to the view',
  scripts.indexOf('latitude: prop ? prop.latitude : null, longitude: prop ? prop.longitude : null') > 0);
const dvFull = PDV.detailViewHtml({ address: '236 N Mount St', city: 'Indianapolis', state: 'IN', zip: '46222', latitude: 39.77, longitude: -86.17, photos: [], ownerPhones: [] });
check('detail view: full render includes the fresh-aerial link', dvFull.indexOf('Fresh aerial — full size ↗') > 0);

/* --- county aerial (Nov 16, Troy: command center does everything) ---
 * Marion County's own leaf-off spring ImageServer, free/keyless. Gated
 * to the county bbox; the bbox math is pinned against the hand-computed
 * Web Mercator center for 3051 Eastern Ave (39.812248, -86.117855). */
const caUrl = countyAerialUrl ? countyAerialUrl(39.812248, -86.117855) : '';
check('county: Marion coords build the Indy ImageServer export URL',
  caUrl.indexOf('https://gis.indy.gov/server/rest/services/Imagery/IMAGE2026_SPRING_WebMercator/ImageServer/exportImage?bbox=') === 0);
const caBbox = (caUrl.split('bbox=')[1] || '').split('&')[0].split(',').map(Number);
check('county: bbox is 140 projected meters square', caBbox.length === 4 && Math.abs((caBbox[2] - caBbox[0]) - 140) < 0.3 && Math.abs((caBbox[3] - caBbox[1]) - 140) < 0.3);
check('county: bbox centered on the property (Web Mercator)',
  caBbox.length === 4 && Math.abs((caBbox[0] + caBbox[2]) / 2 - (-9586595.8)) < 1 && Math.abs((caBbox[1] + caBbox[3]) / 2 - 4838696.1) < 1,
  caUrl);
check('county: string coords accepted', countyAerialUrl && countyAerialUrl('39.812248', '-86.117855') === caUrl);
check('county: outside Marion (Charlotte NC) -> no URL', countyAerialUrl && countyAerialUrl(35.227, -80.843) === '');
check('county: outside Marion (Kansas City) -> no URL', countyAerialUrl && countyAerialUrl(39.099, -94.578) === '');
check('county: no coords -> no URL', countyAerialUrl && countyAerialUrl(null, null) === '');
check('county: bad coords -> no URL', countyAerialUrl && countyAerialUrl('abc', 'def') === '');
check('county: lead modal seg tab renders only when a URL exists',
  scripts.indexOf('data-mode="county"') > 0 && scripts.indexOf("countyAerialUrl(l.latitude, l.longitude) ? `<div class=\"img-tab") > 0);
check('county: renderImgFrame serves the county mode + Esri fallback',
  scripts.indexOf("imgMode==='county'") > 0 && scripts.indexOf("countyAerialUrl(l.latitude, l.longitude) || esriSnapshotUrl(l.latitude, l.longitude)") > 0);
check('county: comps subject gallery includes the aerial',
  scripts.indexOf("galleryPhotos.push({ src: subjCounty, label: 'County aerial — spring, leaves off' })") > 0);
check('county: comps detail photos include the aerial',
  scripts.indexOf("photos.push({src: detCounty, label: 'County aerial — spring, leaves off'})") > 0);

/* --- $0 rule --- */
check('builders reference no API key / no netlify function',
  names.every(n => !/GOOGLE_MAPS_KEY|netlify\/functions|apiKey/i.test(fns[n] || '')));

/* --- no-coordinate / fake address (Dec 5, 2026, item 17 — "9999 Fake Street") ---
 * The Comps property detail used to render Street View photos of an
 * unrelated street for a fake address (the address-fallback geocode)
 * and kept the Earth button live. With no real coords there must be
 * the no-photo message and a DISABLED fresh-aerial link — never a
 * substitute photo, never a geocoder guess. The gate lives in
 * compDetailPhotos (aerials only from real coords) and in the
 * detail view's noVerifiedLocation flag (no matched record -> the
 * typed address is unverified). A MATCHED record without coords gets
 * the disabled link too — an address alone is never geocoded. */
const FAKE = '9999 Fake Street, Indianapolis, IN 46201';
(function () {
  /* compDetailPhotos: extract + eval verbatim from index.html. */
  const dn = ['geoHasCoords', 'geoIsUSCoords', 'countyAerialUrl', 'esriSnapshotUrl', 'compDetailPhotos'];
  const dfns = {};
  for (const n of dn) {
    const i = scripts.indexOf('function ' + n + '(');
    if (i < 0) { dfns[n] = null; continue; }
    let depth = 0, j = scripts.indexOf('{', i);
    do { if (scripts[j] === '{') depth++; else if (scripts[j] === '}') depth--; j++; } while (depth > 0 && j < scripts.length);
    dfns[n] = scripts.slice(i, j);
  }
  check('detail photos: compDetailPhotos + geoIsUSCoords + esriSnapshotUrl found in index.html',
    dn.every(n => dfns[n]), dn.filter(n => !dfns[n]).join(', '));
  let detailPhotos = null;
  if (dn.every(n => dfns[n])) {
    try {
      const factory = new Function(dn.map(n => dfns[n]).join('\n') + '\nreturn compDetailPhotos;');
      detailPhotos = factory();
    } catch (e) { detailPhotos = null; }
  }
  if (detailPhotos) {
    check('detail photos: fake address, no record -> NO photos (no-photo message)',
      detailPhotos(null, FAKE).length === 0,
      JSON.stringify(detailPhotos(null, FAKE)));
    check('detail photos: matched record with real coords -> county aerial + Esri snapshot',
      (function (ps) { return ps.length === 2 && ps[0].label.indexOf('County aerial') === 0
        && ps[1].label.indexOf('Fresh aerial') === 0
        && ps[1].src.indexOf('server.arcgisonline.com') > 0; })(
        detailPhotos({ latitude: 39.76044, longitude: -86.24651 }, '5121 Bertha St, Indianapolis, IN 46241')));
    check('detail photos: matched record WITHOUT coords -> no aerial (no substitute)',
      detailPhotos({ latitude: null, longitude: null }, '5121 Bertha St, Indianapolis, IN 46241').length === 0);
    check('detail photos: matched record without coords keeps ONLY its feed photo',
      (function (ps) { return ps.length === 1 && ps[0].src === 'https://example.com/feed.jpg'; })(
        detailPhotos({ photoUrl: 'https://example.com/feed.jpg', latitude: null, longitude: null }, '5121 Bertha St, Indianapolis, IN 46241')));
    check('detail photos: bogus coords (Indonesia) -> NO photos at all',
      detailPhotos({ latitude: -7.1531514, longitude: 109.1315726 }, 'John Smith').length === 0);
    check('detail photos: fake address never yields a Street View URL for the typed street',
      detailPhotos(null, FAKE).every(p => p.src.indexOf('streetview') < 0));
    check('detail photos: no Google imagery URL in any result',
      detailPhotos({ latitude: 39.76044, longitude: -86.24651 }, '5121 Bertha St, Indianapolis, IN 46241')
        .every(p => p.src.indexOf('google') < 0));
  }
  /* Wiring: the gate + the flag in index.html. */
  check('wire: compDetailPhotos gates the Esri snapshot on geoIsUSCoords',
    scripts.indexOf('esriSnapshotUrl(prop && prop.latitude, prop && prop.longitude)') > 0);
  check('wire: compDetailPhotos has NO Street View left',
    !/compDetailPhotos[\s\S]{0,1200}streetview/i.test(scripts));
  check('wire: compDetailViewData flags the unverified-location case',
    scripts.indexOf('noVerifiedLocation: !prop') > 0);
})();

/* --- detail view links: unverified location -> disabled fresh aerial (item 17) --- */
(function () {
  const fakeLinks = PDV.viewLinksHtml({ address: '9999 Fake Street', city: 'Indianapolis', state: 'IN', zip: '46201', noVerifiedLocation: true });
  check('detail view: unverified location renders DISABLED fresh aerial, never a live link',
    fakeLinks.indexOf('disabled') > 0 && fakeLinks.indexOf('href=') < 0, fakeLinks);
  check('detail view: unverified location shows "no location" and names the missing record',
    fakeLinks.indexOf('no location') > 0 && fakeLinks.indexOf('No property record found') > 0);
  check('detail view: unverified location renders NO Street View link',
    fakeLinks.indexOf('Street View') < 0);
  check('detail view: matched record (no flag) without coords renders DISABLED too (no address fallback)',
    (function () { const o = PDV.viewLinksHtml({ address: '6540 Ryefield Dr, Fayetteville, NC 28311' }); return o.indexOf('disabled') > 0 && o.indexOf('href=') < 0; })());
  const fakeFull = PDV.detailViewHtml({ address: '9999 Fake Street', city: 'Indianapolis', state: 'IN', zip: '46201', noVerifiedLocation: true, photos: [], ownerPhones: [] });
  check('detail view: full render of a fake address shows the no-photo message',
    fakeFull.indexOf('No property photo available') > 0);
  check('detail view: full render of a fake address has disabled fresh aerial and no streetview URL',
    fakeFull.indexOf('disabled') > 0 && fakeFull.indexOf('streetview') < 0 && fakeFull.indexOf('Fresh aerial — no location') > 0);
  /* With the module loaded the unverified-location path still renders
     the disabled state (it does not fall back to a live address link). */
  globalThis.ccImagery = require(path.join(__dirname, 'cc-imagery.js'));
  const fakeMod = PDV.viewLinksHtml({ address: '9999 Fake Street', city: 'Indianapolis', state: 'IN', zip: '46201', noVerifiedLocation: true });
  check('detail view: unverified location with the module still renders disabled, not a link',
    fakeMod.indexOf('disabled') > 0 && fakeMod.indexOf('href=') < 0, fakeMod);
  const berthaMod = PDV.viewLinksHtml({ address: BERTHA.addr, latitude: BERTHA.lat, longitude: BERTHA.lng });
  check('detail view: with the module, Bertha renders the county aerial link',
    berthaMod.indexOf('gis.indy.gov') > 0 && berthaMod.indexOf('Fresh aerial — full size') > 0, berthaMod);
  delete globalThis.ccImagery;
})();

console.log('view3d-regression: ' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
