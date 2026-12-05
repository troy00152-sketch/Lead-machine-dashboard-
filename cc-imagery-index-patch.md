# Fresh imagery — staged index.html patch (Dec 5, 2026)

**Status: STAGED, NOT applied.** index.html is in the deploy currently in
flight (buyer-blast Send fix) — do NOT apply this patch until that deploy
has landed. Apply it in the next ONE batched deploy, together with the
files listed at the bottom. The new module `cc-imagery.js` is already
written + tested (67/67); `command-center.html` is already wired (see
"Already applied" below). Every edit below degrades gracefully: if
`cc-imagery.js` fails to load, the page behaves exactly as before.

**What it does:** comps map defaults to Esri satellite (house as it is
today) with a Street/Satellite switcher; property-search map keeps street
as default with the same switcher; comp pin popups show the fresh aerial
first (county, then Esri snapshot) and Street View last; seller walkthrough
photos load alongside in the popup when a session exists for the address.

**Voice gate:** does NOT apply — no voice files touched (index.html and
command-center.html are not in the voice-gate list).

## Already applied (in this working copy — include in the same deploy)

- `cc-imagery.js` (new) — imagery module, 67/67 regression green.
- `cc-imagery-regression.js` (new) — node regression, fixtures only.
- `command-center.html` (modified) — `<script src="cc-imagery.js">`
  after `assets/sellability.js`; `initMap()` keeps the OSM base layer and
  adds the Street/Satellite switcher (default street — overview map).
- This file (`cc-imagery-index-patch.md`).

## Edit 1 — load the module (index.html, after line 26)

Old:
```html
<script src="assets/buyervault.js"></script>
```
New (insert one line after it):
```html
<script src="assets/buyervault.js"></script>
<script src="cc-imagery.js"></script>
```
Head includes load before the inline script at line 28, so `ccImagery`
is available to all inline code.

## Edit 2 — propMapTiles() gains an optional kind (~line 2041)

Old:
```js
function propMapTiles(){
  // OpenStreetMap standard tiles need no key. The previous basemap provider
  // now gates tiles behind an API key and renders watermark tiles — do not use.
  return 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
}
```
New:
```js
function propMapTiles(kind){
  // OpenStreetMap standard tiles need no key. The previous basemap provider
  // now gates tiles behind an API key and renders watermark tiles — do not use.
  // kind 'satellite' returns the Esri World Imagery tiles (same source the
  // buyer maps already use). cc-imagery.js is optional: without it every
  // map stays on street, exactly as before.
  if(kind === 'satellite' && typeof ccImagery !== 'undefined' && ccImagery.TILES) return ccImagery.TILES.satellite.url;
  return 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
}
```

## Edit 3 — property-search map: street default + switcher (~line 2121)

Old:
```js
  const tileUrl = propMapTiles();
  if(propMapTileLayer){ propMapTileLayer.setUrl(tileUrl); }
  else{
    propMapTileLayer = L.tileLayer(tileUrl, {
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
      maxZoom: 19
    }).addTo(propMap);
  }
```
New:
```js
  const tileUrl = propMapTiles();
  if(propMapTileLayer){
    if(typeof ccImagery !== 'undefined' && ccImagery.applyBaseKind) ccImagery.applyBaseKind(propMap, propMapTileLayer, 'street');
    else propMapTileLayer.setUrl(tileUrl);
  }
  else{
    propMapTileLayer = L.tileLayer(tileUrl, {
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
      maxZoom: 19
    }).addTo(propMap);
    if(typeof ccImagery !== 'undefined' && ccImagery.addBasemapSwitcher){
      ccImagery.addBasemapSwitcher(propMap, propMapTileLayer, { defaultKind: 'street' });
      ccImagery.watchPopups(propMap);
    }
  }
```

## Edit 4 — comps map: SATELLITE default + switcher (~line 6697)

Old:
```js
  const tileUrl = propMapTiles();
  if(compMapTileLayer){ compMapTileLayer.setUrl(tileUrl); }
  else{
    compMapTileLayer = L.tileLayer(tileUrl, {
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
      maxZoom: 19
    }).addTo(compMap);
  }
```
New:
```js
  const tileUrl = propMapTiles('satellite');
  if(compMapTileLayer){
    if(typeof ccImagery !== 'undefined' && ccImagery.applyBaseKind) ccImagery.applyBaseKind(compMap, compMapTileLayer, 'satellite');
    else compMapTileLayer.setUrl(tileUrl);
  }
  else{
    compMapTileLayer = L.tileLayer(tileUrl, {
      attribution: (typeof ccImagery !== 'undefined' && ccImagery.TILES) ? ccImagery.TILES.satellite.attribution : '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
      maxZoom: 19
    }).addTo(compMap);
    if(typeof ccImagery !== 'undefined' && ccImagery.addBasemapSwitcher){
      ccImagery.addBasemapSwitcher(compMap, compMapTileLayer, { defaultKind: 'satellite' });
      ccImagery.watchPopups(compMap);
    }
  }
```
First render creates the layer on satellite; the switcher remembers
Troy's pick (Street/Satellite/Ohio) across re-renders via applyBaseKind.
Cleveland maps get the Ohio OSIP aerial as a third base automatically
(the switcher adds it when the map center is in Ohio).

## Edit 5 — compPhotoList delegates to the fresh order (~line 2863)

Old body starts:
```js
function compPhotoList(lat, lng, photoUrl, address){
  var out = [];
  if(photoUrl) out.push({src: photoUrl, label: 'Property photo'});
  var aerial = countyAerialUrl(lat, lng);
  if(aerial) out.push({src: aerial, label: 'County aerial — spring, leaves off'});
```
New — insert the delegation at the top of the function, keep the old body
below it as the fallback:
```js
function compPhotoList(lat, lng, photoUrl, address){
  /* Fresh imagery (Dec 5, 2026): cc-imagery.js puts the fresh aerial first
     (county, then Esri snapshot) and Street View last. Without the module
     the old order stands — provider, county, Street View. */
  if(typeof ccImagery !== 'undefined' && ccImagery.photoList){
    return ccImagery.photoList(lat, lng, photoUrl, address,
      (typeof GOOGLE_MAPS_KEY !== 'undefined' && GOOGLE_MAPS_KEY) ? GOOGLE_MAPS_KEY : null);
  }
  var out = [];
  if(photoUrl) out.push({src: photoUrl, label: 'Property photo'});
  var aerial = countyAerialUrl(lat, lng);
  if(aerial) out.push({src: aerial, label: 'County aerial — spring, leaves off'});
  // ... rest of the existing body unchanged ...
```
Effect on photo order: Marion comp 5 photos -> 6 (county + Esri + 4 SV);
Greenville comp 4 -> 6 (NC ortho + Esri + 4 SV); Cleveland comp 4 -> 5
(Esri + 4 SV). Street View is still there — last, as the street-level
front — but no longer the first thing Troy sees.

## Edit 6 — compPhotoPopupHtml gains the seller-photo slot (~line 2898)

Old signature + empty branch:
```js
function compPhotoPopupHtml(photos){
  if(!photos || !photos.length){
    return '<div style="font-size:12px;color:var(--muted);margin-top:6px">📷 No house photo available for this address.</div>';
  }
```
New — full function (the non-empty branch reuses its existing `gid` for
the slot, so the gallery is registered exactly once):
```js
function compPhotoPopupHtml(photos, address){
  var slotFor = function(gid){
    return (typeof ccImagery !== 'undefined' && ccImagery.sellerPhotosSlotHtml && address)
      ? ccImagery.sellerPhotosSlotHtml(address, gid) : '';
  };
  if(!photos || !photos.length){
    return '<div style="font-size:12px;color:var(--muted);margin-top:6px">📷 No house photo available for this address.</div>'
      + slotFor('');
  }
  var gid = compPhotoRegister(photos);
  var main = photos[0];
  return '<img src="' + esc(main.src) + '" alt="' + esc(main.label || 'Property photo') + '" '
    + 'onclick="openCompLightbox(\'' + gid + '\',0)" title="Tap to view all photos" '
    + 'style="width:100%;max-width:240px;border-radius:8px;border:1px solid var(--line);display:block;cursor:zoom-in;margin-top:6px" '
    + 'onerror="compPhotoFailed(this)">'
    + '<div style="font-size:11px;color:var(--muted);margin-top:2px">' + esc(main.label || 'Property photo') + ' · ' + photos.length + ' photo' + (photos.length === 1 ? '' : 's') + ' — tap to view 🔍</div>'
    + slotFor(gid);
}
```
(The empty-branch slot uses gid '' — watchPopups only appends to a
gallery when a gid exists, so a no-photo popup shows the seller line as
text only. A popup WITH photos gets the seller thumbnails appended into
its lightbox gallery.)

## Edit 7 — call sites pass the address (4 sites)

- ~line 2164 (property-search map popup): append the joined address as
  the 2nd arg — repeat the address expression already in the call:
  `compPhotoPopupHtml(compPhotoList(p.latitude, p.longitude, (p.images && p.images.primary) || p.photoUrl || null, [p.addressLine1 || p.address, p.city, p.state, p.zipCode || p.zip].filter(Boolean).join(', ')), [p.addressLine1 || p.address, p.city, p.state, p.zipCode || p.zip].filter(Boolean).join(', '))`
- ~line 4710 (portfolio map popup):
  `h += compPhotoPopupHtml(compPhotoList(p.lat, p.lon, null, (p.st || '') + (place ? ', ' + place : '')), (p.st || '') + (place ? ', ' + place : ''));`
- ~line 6712 (comps subject pin): `compPhotoPopupHtml(subjPhotos, addr)`
- ~line 6727 (comps comp pin): `compPhotoPopupHtml(compPhotos, r.address)`

## Edit 8 — comp-photos-regression.js updates (after this patch lands)

Photo counts change; update these assertions (nothing else):
- 'marion comp: 5 photos (aerial + 4 street view)' -> 6 photos,
  labels `[county aerial, fresh aerial, 4x street view]`; county aerial
  still first; add a check the 2nd photo is the Esri export
  (`server.arcgisonline.com/.../MapServer/export?bbox=`).
- 'greenville comp: 4 photos, no county aerial' -> 6 photos, first label
  `NC ortho — latest flight`, still no `gis.indy.gov`.
- 'no google key: county aerial only, no street view' -> 2 photos
  (county + Esri), no streetview.
- 'popup: shows the photo count (4 photos)' -> 6 photos (Greenville
  fixture); 'cell: shows the photo count' -> 6 photos.
- The wiring checks (renderCompMap / renderCompList / renderCompBest3 /
  downloadCompReport / renderPropMap / mbPfPopupHtml) still pass —
  call sites are unchanged apart from the added address arg.

## Files for the batched deploy

- `cc-imagery.js` (new)
- `cc-imagery-regression.js` (new)
- `cc-imagery-index-patch.md` (this file — docs only, NOT deployed to the site)
- `command-center.html` (modified — switcher wired)
- `index.html` (patched per Edits 1–7)
- `comp-photos-regression.js` (updated per Edit 8)

## Live-verification checklist (run after the deploy publishes)

1. Comps tab -> 5121 Bertha St -> Search: map opens on SATELLITE;
   subject pin popup shows the county aerial FIRST (spring 2026,
   house dead-center, tree does not block it), then the Esri snapshot,
   then Street View; the seller line reads "No seller photos for this
   address yet." (no session exists for Bertha yet).
2. Click a Greenville comp pin (e.g. 517 McKinley Ave): popup shows the
   NC ortho aerial first, then Esri, then Street View — the real house.
3. Property-search map: Street/Satellite toggle flips the base; flip to
   satellite, re-run a search — the map stays on satellite (pick sticks).
4. Command Center overview map: switcher present, street default,
   satellite available.
5. 3051 Eastern Ave: same checks as (1).
6. A no-coordinate address still renders the clear no-photo message —
   no broken image, no substitute photo.
7. No new spend: no new key, no new service; photo-link/photo-upload
   calls only fire when a popup opens AND a session exists.

## Caveats / not verified

- **Seller photos need their backend deployed first.** photo-link.js /
  photo-upload.js / photos.html were built Nov 18 and are still
  "NOT deployed, NOT committed" per SELLER-PHOTOS-BUILD.md. Until that
  deploy lands, `sellerPhotos()` fails closed to [] and popups show the
  "No seller photos" line — the aerial half works regardless. If the
  seller-photos deploy goes in the SAME batched deploy, the whole
  feature lights up together.
- **No live in-browser visual check was possible from this VM** (no
  headless browser binary on PATH). What WAS verified live: real image
  bytes fetched + viewed for both test addresses from every wired
  source (Marion spring-2026 aerial, Esri tiles + export snapshot, NC
  latest ortho for 1209 Myrtle St, OSIP tile for Cleveland, Esri tiles
  for Birmingham / KC / Jacksonville), and the module + switcher logic
  under node regression (67/67). The checklist above is the live pass
  to run in the browser after deploy.
- **JaxGIS (Jacksonville)**: the city publishes 2019–2026 aerials per
  public references, but maps.coj.net did not answer a direct probe
  from this VM — NOT wired. Esri covers Jacksonville in the meantime.
- **Birmingham / KC**: no free county imagery service verified — Esri
  is the fresh aerial there. Vexcel sells Alabama aerials (commercial,
  pricing on request) — NOT bought, NOT wired; needs Troy's word if he
  ever wants it.
- **Google Earth 3D pin wiring**: deliberately NOT done here — separate
  queued item, untouched.

## Dec 5, 2026 — Google removed (Troy, voice: "pull Google Earth + Street View out entirely")
- Google Street View is GONE from the photo list (provider photo -> county aerial -> fresh Esri snapshot only); the Google Maps key is no longer read by any imagery path (kept defined in index.html for compatibility only).
- New API in this module: `freshAerialLink(lat, lng)` (county first, else Esri; coords-only, null otherwise) and `aerialLinkHtml(addr, lat, lng, opts)` (live link "Fresh aerial — full size ↗" or the disabled span; `opts.coordsOnly` refuses ZIP-centroid coords). This is the click target that replaced the Google Earth 3D button everywhere.
- `cc-earth3d.js` is DELETED; its call sites now use `ccImagery.aerialLinkHtml`. Regression: `node cc-imagery-regression.js` (84/84).
