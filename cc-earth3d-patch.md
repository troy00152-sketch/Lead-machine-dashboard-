# Google Earth 3D pin — staged patch (Dec 5, 2026)

**Status: STAGED, NOT applied.** index.html is in the deploy currently in
flight (buyer-blast Send fix) and other builds are in progress — do NOT
apply this patch until that deploy has landed. Apply it in the next ONE
batched deploy, together with the files listed at the bottom. The new
module `cc-earth3d.js` is already written + tested (29/29 module checks
green; the 20 `wire:` checks in its regression are the post-patch gate
and fail until this patch lands — except one, the no-module fallback
check, which passes either way by design). Every edit below degrades gracefully:
if `cc-earth3d.js` fails to load, every page behaves exactly as it did
Nov 13 — links still work and still carry the pin URL, only the disabled
state is missing.

**What it does:** every "Google Earth 3D" button in the Command Center
now opens Earth with the PIN dropped directly on the property — and the
button now exists everywhere a property is shown with real coordinates,
not just the two places that had it.

**The pin (the whole point):** the Nov 13 builder used the camera-only
URL `https://earth.google.com/web/@lat,lng,80a,55d,50y,0h,60t,0r`,
which flies the camera to the house but drops NO pin — Troy had to
eyeball which roof was his. The pin lives in the `/search/` segment:
real Earth share links look like
`https://earth.google.com/web/search/<query>/@lat,lng,alt a,range d,...`
(e.g. `earth.google.com/web/search/851+Wilmar+Road,+Vanceboro,+NC/
@35.38527204,-77.15121591,15.24a,2046.02d,35y,0h,0t,0r` — NC DEQ
filing; same shape on real-estate listings and permitting docs). So
with coordinates the URL is now
`https://earth.google.com/web/search/<lat>,<lng>/@<lat>,<lng>,80a,55d,50y,0h,60t,0r`
— the search query IS the coordinate pair, so the pin lands exactly on
the property's OWN coordinates (no geocoder variance, no wrong house),
and the camera segment keeps Troy's tight 55d/50y/60t framing. Earth
Help confirms coordinate search is supported ("Use coordinates to
search... Google Earth zooms into that location" and the point is
marked). The `/data=` blob Earth appends to its own share links is an
opaque info-card payload — NOT needed for the pin.

**Voice gate:** does NOT apply — no voice files touched (index.html,
command-center.html, property-detail-view.js, buyer-map.js are not in
the voice-gate list).

**Ordering note (imagery patch):** if `cc-imagery-index-patch.md`
applied first, the four `compPhotoPopupHtml(...)` anchor lines in
Edits 6–9 carry a second address argument — the insertion point is
unchanged (the Earth-button line goes immediately AFTER that call in
every case). Both variants of each anchor line are given below.

## Already applied (in this working copy — include in the same deploy)

- `cc-earth3d.js` (new) — pin-URL builders + button builders, 29/29
  module checks green. Single source of truth; `window.ccEarth3d`.
- `cc-earth3d-regression.js` (new) — node regression. Module checks
  29/29 green now; the 20 `wire:` checks fail until this patch lands
  (that is the gate — re-run after applying; all green = go). One wire
  check (the no-module fallback) passes either way by design, so the
  pre-patch read is 30 passed / 19 failed.
- This file (`cc-earth3d-patch.md` — docs only, NOT deployed to the site).

## Edit 1 — load the module (index.html, after line 26)

Old:
```html
<script src="assets/buyervault.js"></script>
```
New (insert one line after it):
```html
<script src="assets/buyervault.js"></script>
<script src="cc-earth3d.js"></script>
```
Head includes load before the inline script at line 28, so `ccEarth3d`
is available to all inline code. (If the imagery patch applied first,
insert after its `cc-imagery.js` line instead — either order works;
there is no dependency between the two modules.)

## Edit 2 — disabled-state CSS (index.html, after line 479)

Old:
```css
.img-view-link.secondary{background:transparent;color:var(--accent)}
```
New (append the disabled rule after it):
```css
.img-view-link.secondary{background:transparent;color:var(--accent)}
.img-view-link.disabled{background:rgba(122,156,198,.12);border-color:rgba(122,156,198,.35);color:var(--muted);cursor:not-allowed}
```

## Edit 3 — section comment (index.html, lines 2768–2779)

Old:
```js
/* ============ 3D VIEW / STREET VIEW deep links (Nov 13, Troy) ============
 * Pre-targeted per property at render time: the URL is built from the
 * record being displayed, so the moment a lead page or comp card opens the
 * button already points at THAT house — zero typing, zero searching, one
 * click straight into Google Earth 3D. Coords win when present; the full
 * address is the fallback; with neither, no URL is built and callers hide
 * the button (never a dead link, never a fake target). Plain outbound
 * links only — $0, no API keys, no per-hit services. */
```
New:
```js
/* ============ 3D VIEW / STREET VIEW deep links (Nov 13, Troy) ============
 * Pre-targeted per property at render time: the URL is built from the
 * record being displayed, so the moment a lead page or comp card opens the
 * button already points at THAT house — zero typing, zero searching, one
 * click straight into Google Earth 3D, PIN dropped on the house.
 * Dec 5, 2026 (Earth pin): the pin lives in the /search/ segment —
 * the old camera-only @lat,lng URL flew to the house but dropped NO pin.
 * Coords win when present (the query IS the coordinate pair, so the pin
 * lands on the property's own coordinates); the full address is the
 * fallback; with neither, no URL is built and the module renders the
 * button DISABLED with the reason in its title (never a dead link, never
 * a fake target, never a pin on the wrong place). Plain outbound links
 * only — $0, no API keys, no per-hit services. */
```

## Edit 4 — earthViewUrl builds the pin URL (index.html, ~line 2780)

Old:
```js
function earthViewUrl(addr, lat, lng){
  if(geoHasCoords(lat, lng)){
    /* Tight framing (Nov 13 late, Troy: "see the house a little bit
       clearer"): 55d + 50y lands close and oblique — one house and its
       lot fill the frame, roof and front both readable. The original
       120d/35y landed ~140–200 m up, a whole-neighborhood view. The
       address-search fallback below can't carry a zoom; Earth picks its
       own framing there. */
    return 'https://earth.google.com/web/@' + Number(lat) + ',' + Number(lng)
      + ',80a,55d,50y,0h,60t,0r';
  }
  const a = (addr || '').trim();
  if(!a) return '';
  return 'https://earth.google.com/web/search/' + encodeURIComponent(a);
}
```
New (only the coords branch changes — the search segment drops the pin,
the camera segment keeps Troy's tight framing):
```js
function earthViewUrl(addr, lat, lng){
  if(geoHasCoords(lat, lng)){
    /* Dec 5, 2026 (Earth pin): the pin lives in the /search/ segment.
       The old camera-only URL (@lat,lng,...) flew to the house but
       dropped NO pin. The query IS the coordinate pair, so the pin lands
       exactly on the property's own coordinates — no geocoder variance.
       Camera segment keeps the tight framing (Nov 13 late, Troy: "see
       the house a little bit clearer"): 55d + 50y lands close and
       oblique — one house and its lot fill the frame. Real Earth share
       links have this exact shape:
       /search/<query>/@lat,lng,alt a,range d,fov y,heading h,tilt t,roll r */
    return 'https://earth.google.com/web/search/' + Number(lat) + ',' + Number(lng)
      + '/@' + Number(lat) + ',' + Number(lng) + ',80a,55d,50y,0h,60t,0r';
  }
  const a = (addr || '').trim();
  if(!a) return '';
  return 'https://earth.google.com/web/search/' + encodeURIComponent(a);
}
```
This one change upgrades every existing call site (lead modal gallery
~line 2979, comps subject card ~line 6968) to pin-dropping links, with
or without the module loaded.

## Edit 5 — viewLinksHtml delegates to the module + inline fallback helper (index.html, ~line 2806)

Old:
```js
function viewLinksHtml(addr, lat, lng){
  const earth = earthViewUrl(addr, lat, lng);
  if(!earth) return '';
  const sv = streetViewLinkUrl(addr, lat, lng);
  return '<span class="img-view-actions">'
    + '<a class="img-view-link" href="' + earth + '" target="_blank" rel="noopener">🌐 Google Earth 3D ↗</a>'
    + (sv ? '<a class="img-view-link secondary" href="' + sv + '" target="_blank" rel="noopener">📍 Street View ↗</a>' : '')
    + '</span>';
}
```
New (delegate first; the old body stays as the no-module fallback, and
still builds the pin URL via Edit 4):
```js
function viewLinksHtml(addr, lat, lng){
  /* Dec 5, 2026 (Earth pin): delegate to cc-earth3d.js when loaded —
     the module renders the Earth button DISABLED when there is nothing
     to point at. Without the module the old behavior stands (no button
     when unbuildable) — but the pin URL below still applies. */
  if(typeof ccEarth3d !== 'undefined' && ccEarth3d.viewLinksHtml) return ccEarth3d.viewLinksHtml(addr, lat, lng);
  const earth = earthViewUrl(addr, lat, lng);
  if(!earth) return '';
  const sv = streetViewLinkUrl(addr, lat, lng);
  return '<span class="img-view-actions">'
    + '<a class="img-view-link" href="' + earth + '" target="_blank" rel="noopener">🌐 Google Earth 3D ↗</a>'
    + (sv ? '<a class="img-view-link secondary" href="' + sv + '" target="_blank" rel="noopener">📍 Street View ↗</a>' : '')
    + '</span>';
}
/* Earth-only button for map popups (too narrow for the pair above).
   Falls back to the inline builder when cc-earth3d.js is not loaded;
   returns '' when there is nothing to point at. Map popups that can
   only be a centroid must use the module's coordsOnly form instead —
   never this helper with a centroid's lat/lng. */
function earthOnlyLinkHtml(addr, lat, lng){
  const u = earthViewUrl(addr, lat, lng);
  return u ? '<a class="img-view-link" href="' + u + '" target="_blank" rel="noopener">🌐 Google Earth 3D ↗</a>' : '';
}
```

## Edit 6 — property-search map popup gets the Earth button (index.html, ~line 2164)

Old (anchor — the photo line, then the buttons row):
```js
      + compPhotoPopupHtml(compPhotoList(p.latitude, p.longitude, (p.images && p.images.primary) || p.photoUrl || null, [p.addressLine1 || p.address, p.city, p.state, p.zipCode || p.zip].filter(Boolean).join(', ')))
      + '<div style="margin-top:6px;display:flex;gap:6px;flex-wrap:wrap">'
```
If the imagery patch applied first, the anchor line is instead:
```js
      + compPhotoPopupHtml(compPhotoList(p.latitude, p.longitude, (p.images && p.images.primary) || p.photoUrl || null, [p.addressLine1 || p.address, p.city, p.state, p.zipCode || p.zip].filter(Boolean).join(', ')), [p.addressLine1 || p.address, p.city, p.state, p.zipCode || p.zip].filter(Boolean).join(', '))
      + '<div style="margin-top:6px;display:flex;gap:6px;flex-wrap:wrap">'
```
New (insert the Earth-button row between the two lines — search pins
always carry coords, so this always links):
```js
      + compPhotoPopupHtml(compPhotoList(p.latitude, p.longitude, (p.images && p.images.primary) || p.photoUrl || null, [p.addressLine1 || p.address, p.city, p.state, p.zipCode || p.zip].filter(Boolean).join(', ')))
      + '<div style="margin-top:6px">' + (typeof ccEarth3d !== 'undefined' ? ccEarth3d.earthButtonHtml([p.addressLine1 || p.address, p.city, p.state, p.zipCode || p.zip].filter(Boolean).join(', '), p.latitude, p.longitude) : earthOnlyLinkHtml([p.addressLine1 || p.address, p.city, p.state, p.zipCode || p.zip].filter(Boolean).join(', '), p.latitude, p.longitude)) + '</div>'
      + '<div style="margin-top:6px;display:flex;gap:6px;flex-wrap:wrap">'
```

## Edit 7 — portfolio map popup gets the Earth button, centroid-guarded (index.html, ~line 4710)

Old:
```js
  if(p.plot === 'exact'){
    // Exact-address pin only: a ZIP-centroid photo would be a different house.
    h += compPhotoPopupHtml(compPhotoList(p.lat, p.lon, null, (p.st || '') + (place ? ', ' + place : '')));
  }
  h += '<div style="font-size:11px;opacity:.6">' + (p.plot === 'exact' ? '📍 Exact address' : '📍 Plotted at ZIP centroid') + '</div>';
```
If the imagery patch applied first, the photo line is instead:
```js
    h += compPhotoPopupHtml(compPhotoList(p.lat, p.lon, null, (p.st || '') + (place ? ', ' + place : '')), (p.st || '') + (place ? ', ' + place : ''));
```
New (insert the Earth-button line between the photo block and the
centroid note — `coordsOnly` is the guard: a centroid's lat/lng is NOT
the house, so the button links only on exact plots and renders DISABLED
on centroids; the no-module fallback links only on exact plots too):
```js
  if(p.plot === 'exact'){
    // Exact-address pin only: a ZIP-centroid photo would be a different house.
    h += compPhotoPopupHtml(compPhotoList(p.lat, p.lon, null, (p.st || '') + (place ? ', ' + place : '')));
  }
  /* Earth 3D (Dec 5, 2026): coordsOnly — a centroid's lat/lng is NOT the
     house. Exact plot -> pin link; centroid plot -> DISABLED button. */
  h += '<div style="margin-top:6px">' + (typeof ccEarth3d !== 'undefined' ? ccEarth3d.earthButtonHtml((p.st || '') + (place ? ', ' + place : ''), p.lat, p.lon, { coordsOnly: true, disabledReason: 'Plotted at ZIP centroid — no exact location' }) : (p.plot === 'exact' ? earthOnlyLinkHtml((p.st || '') + (place ? ', ' + place : ''), p.lat, p.lon) : '')) + '</div>';
  h += '<div style="font-size:11px;opacity:.6">' + (p.plot === 'exact' ? '📍 Exact address' : '📍 Plotted at ZIP centroid') + '</div>';
```

## Edit 8 — comps subject pin popup gets the Earth button (index.html, ~line 6712)

Old:
```js
    m.bindPopup('<div style="font-size:13px;line-height:1.7;color:#182234"><b>' + esc(addr) + '</b><div>Subject property</div>' + compPhotoPopupHtml(subjPhotos) + '</div>');
```
If the imagery patch applied first, `compPhotoPopupHtml(subjPhotos)`
reads `compPhotoPopupHtml(subjPhotos, addr)` — the insertion is the same.
New (append the button before the closing `</div>`):
```js
    m.bindPopup('<div style="font-size:13px;line-height:1.7;color:#182234"><b>' + esc(addr) + '</b><div>Subject property</div>' + compPhotoPopupHtml(subjPhotos) + '<div style="margin-top:6px">' + (typeof ccEarth3d !== 'undefined' ? ccEarth3d.earthButtonHtml(addr, subjLat, subjLng) : earthOnlyLinkHtml(addr, subjLat, subjLng)) + '</div></div>');
```

## Edit 9 — comps comp pin popup gets the Earth button (index.html, ~line 6727)

Old:
```js
      + compPhotoPopupHtml(compPhotos)
      + '</div>');
```
If the imagery patch applied first, the anchor line is instead:
```js
      + compPhotoPopupHtml(compPhotos, r.address)
      + '</div>');
```
New (insert the Earth-button line between the two lines — comp pins only
exist when the feed gave coords, so this always links):
```js
      + compPhotoPopupHtml(compPhotos)
      + '<div style="margin-top:6px">' + (typeof ccEarth3d !== 'undefined' ? ccEarth3d.earthButtonHtml(r.address || '', num(r.latitude), num(r.longitude)) : earthOnlyLinkHtml(r.address || '', num(r.latitude), num(r.longitude))) + '</div>'
      + '</div>');
```

## Edit 10 — property detail view: pin URL + delegation (assets/property-detail-view.js, ~lines 89–122)

Old (header comment):
```js
  // ---- Google Earth / Street View deep links (Nov 16, Troy) ----
  // Same builders as the lead modal / subject card in index.html, kept
  // local so this module stays self-contained: coords win with the tight
  // 55d/50y framing (one house fills the frame); the full address is the
  // fallback; with neither, no link renders — never a dead link.
```
New:
```js
  // ---- Google Earth / Street View deep links (Nov 16, Troy) ----
  // Same builders as the lead modal / subject card in index.html, kept
  // local so this module stays self-contained: coords win with the tight
  // 55d/50y framing (one house fills the frame); the full address is the
  // fallback; with neither, no link renders — never a dead link.
  // Dec 5, 2026 (Earth pin): the coords URL is now the /search/ form so
  // the pin drops on the house; delegates to cc-earth3d.js when loaded
  // for the disabled state (see viewLinksHtml below).
```
Old (inside `viewLinksHtml`, after `var full = pdvFullAddr(v);`):
```js
    var earth = '';
    if (pdvHasCoords(v.latitude, v.longitude)) {
      earth = 'https://earth.google.com/web/@' + Number(v.latitude) + ',' + Number(v.longitude) + ',80a,55d,50y,0h,60t,0r';
    } else if (full) {
      earth = 'https://earth.google.com/web/search/' + encodeURIComponent(full);
    }
```
New (delegation first, then the same local builders with the pin URL —
the locals stay as the no-module fallback, so a failed module load
never loses the pin):
```js
    /* Dec 5, 2026 (Earth pin): delegate to cc-earth3d.js when loaded —
       it renders the Earth button DISABLED when there is nothing to
       point at. */
    if (typeof root !== 'undefined' && root.ccEarth3d) return root.ccEarth3d.viewLinksHtml(full, v.latitude, v.longitude);
    var earth = '';
    if (pdvHasCoords(v.latitude, v.longitude)) {
      earth = 'https://earth.google.com/web/search/' + Number(v.latitude) + ',' + Number(v.longitude) + '/@' + Number(v.latitude) + ',' + Number(v.longitude) + ',80a,55d,50y,0h,60t,0r';
    } else if (full) {
      earth = 'https://earth.google.com/web/search/' + encodeURIComponent(full);
    }
```

## Edit 11 — buyer map popup gets the DISABLED Earth button (assets/buyer-map.js, ~line 125)

Old:
```js
    h += '<div style="font-size:11px;opacity:.6;margin-top:2px">📍 Plotted at ZIP centroid — exact address not geocoded yet</div>';
    h += '<div style="margin-top:6px;display:flex;gap:6px;flex-wrap:wrap"><button onclick="mbFocusBuyer(' + p.globalIndex + ')" style="background:#ff6b1a;color:#fff;border:0;border-radius:8px;padding:6px 10px;cursor:pointer">📋 View in list →</button><button onclick="mbOpenDetail(' + p.globalIndex + ')" style="background:#00d4ff;color:#04121a;border:0;border-radius:8px;padding:6px 10px;font-weight:700;cursor:pointer">👁 View details</button></div>';
```
New (insert the disabled button between the centroid note and the
action buttons — buyer pins are ZIP centroids, never the house, so
there is deliberately NO link here: `coordsOnly` + null coords renders
the disabled state; if the module is not loaded, nothing renders):
```js
    h += '<div style="font-size:11px;opacity:.6;margin-top:2px">📍 Plotted at ZIP centroid — exact address not geocoded yet</div>';
    /* Earth 3D (Dec 5, 2026): buyer pins are ZIP centroids, never the
       house — the button renders DISABLED (coordsOnly, no address
       fallback) until the exact address is geocoded. */
    if (typeof ccEarth3d !== 'undefined') h += '<div style="margin-top:6px">' + ccEarth3d.earthButtonHtml('', null, null, { coordsOnly: true, disabledReason: 'Plotted at ZIP centroid — exact address not geocoded yet' }) + '</div>';
    h += '<div style="margin-top:6px;display:flex;gap:6px;flex-wrap:wrap"><button onclick="mbFocusBuyer(' + p.globalIndex + ')" style="background:#ff6b1a;color:#fff;border:0;border-radius:8px;padding:6px 10px;cursor:pointer">📋 View in list →</button><button onclick="mbOpenDetail(' + p.globalIndex + ')" style="background:#00d4ff;color:#04121a;border:0;border-radius:8px;padding:6px 10px;font-weight:700;cursor:pointer">👁 View details</button></div>';
```

## Edit 12 — Command Center overview map (command-center.html)

### 12a — load the module (after line 517)

Old:
```html
<script src="cc-imagery.js"></script>
```
New (insert one line after it):
```html
<script src="cc-imagery.js"></script>
<script src="cc-earth3d.js"></script>
```

### 12b — button CSS (after the `a{color:var(--accent)}` rule, ~line 24)

Old:
```css
a{color:var(--accent)}
```
New (append the three Earth-button rules after it — same rules as
index.html, adapted by this page's own `--accent`):
```css
a{color:var(--accent)}
.img-view-link{display:inline-block;padding:7px 12px;border-radius:8px;border:1px solid var(--accent);background:var(--accent);color:#fff;font-size:12.5px;font-weight:700;text-decoration:none}
.img-view-link.secondary{background:transparent;color:var(--accent)}
.img-view-link.disabled{background:rgba(122,156,198,.12);border-color:rgba(122,156,198,.35);color:var(--muted);cursor:not-allowed}
```

### 12c — overview lead pins get the Earth button (~line 1910)

Old:
```js
        const m=L.marker([lat,lon]).addTo(ccMap).bindPopup(esc(lead.address||lead.name)+' — score '+(lead.score!=null?Math.round(lead.score*10):'—'));
```
New (append the button to the popup — `lat`/`lon` are the Nominatim
geocode of the lead address, i.e. the same point the visible pin sits
on, so the pin is honest):
```js
        const m=L.marker([lat,lon]).addTo(ccMap).bindPopup(esc(lead.address||lead.name)+' — score '+(lead.score!=null?Math.round(lead.score*10):'—')+' '+(typeof ccEarth3d!=='undefined'?ccEarth3d.earthButtonHtml(addr,lat,lon):''));
```

### 12d — addMapPin gets the Earth button (~line 1922)

Old:
```js
function addMapPin(lat,lng,label){
  if(!ccMap||!lat||!lng)return;
  const m=L.marker([lat,lng]).addTo(ccMap).bindPopup(esc(label||''));
```
New (its one caller passes a real property + address, so this links):
```js
function addMapPin(lat,lng,label){
  if(!ccMap||!lat||!lng)return;
  const m=L.marker([lat,lng]).addTo(ccMap).bindPopup(esc(label||'')+' '+(typeof ccEarth3d!=='undefined'?ccEarth3d.earthButtonHtml(label||'',lat,lng):''));
```

## Edit 13 — view3d-regression.js expectations move to the pin URL

Three string replacements, nothing else (the "renders nothing" checks
at lines 84 and 130 STAY — the inline fallback in node has no module
loaded, so unbuildable still renders nothing there; the disabled state
is asserted by cc-earth3d-regression.js, not here):

1. Line 56:
Old:
```js
    === 'https://earth.google.com/web/@39.77,-86.17,80a,55d,50y,0h,60t,0r',
```
New:
```js
    === 'https://earth.google.com/web/search/39.77,-86.17/@39.77,-86.17,80a,55d,50y,0h,60t,0r',
```
2. Line 106:
Old:
```js
  rendered.indexOf('https://earth.google.com/web/@35.05,-78.87,') > 0);
```
New:
```js
  rendered.indexOf('https://earth.google.com/web/search/35.05,-78.87/@35.05,-78.87,') > 0);
```
3. Line 126:
Old:
```js
  dv.indexOf('https://earth.google.com/web/@39.77,-86.17,80a,55d,50y,') > 0);
```
New:
```js
  dv.indexOf('https://earth.google.com/web/search/39.77,-86.17/@39.77,-86.17,80a,55d,50y,') > 0);
```

## Files for the batched deploy

- `cc-earth3d.js` (new)
- `cc-earth3d-regression.js` (new — regression only, NOT deployed to the site)
- `cc-earth3d-patch.md` (this file — docs only, NOT deployed to the site)
- `index.html` (patched per Edits 1–9)
- `assets/property-detail-view.js` (patched per Edit 10)
- `assets/buyer-map.js` (patched per Edit 11)
- `command-center.html` (patched per Edit 12)
- `view3d-regression.js` (updated per Edit 13 — regression only, NOT deployed)

## Gates before the deploy goes out

1. `node cc-earth3d-regression.js` → **49 passed, 0 failed** (29 module
   checks + 20 wire checks). Pre-patch it reads 30 passed / 19 failed —
   all 19 are `wire:` checks; that is the gate, not a problem. (The
   30th pre-patch pass is the no-module fallback check, which passes
   either way by design.)
2. `node view3d-regression.js` → **48 passed, 0 failed** (post-Edit 13).
3. `node --check cc-earth3d.js` clean.

## Live-verification checklist (run in the browser after the deploy publishes)

1. **The pin — 5121 Bertha St:** Comps tab → 5121 Bertha St →
   Search → click the SUBJECT pin → "🌐 Google Earth 3D ↗" → Earth
   opens with the pin dropped ON 5121 Bertha St (39.76044,-86.24651),
   tight 3D framing, the house fills the frame. This is the definitive
   proof — the pin must be visible on the house, not just the camera
   over the neighborhood.
2. **The pin — 3051 Eastern Ave:** same checks (39.812248,-86.117855).
3. **Comp pins:** click any comp pin → Earth button → pin on THAT
   comp's coordinates.
4. **Lead modal:** open a lead with coords → Earth button → pin URL;
   open a lead with NO address and NO coords → the button shows
   greyed-out "🌐 Google Earth 3D — no location", not clickable,
   hovering shows the reason. No dead link, no fake target.
5. **Property-search map popup:** Earth button present → pin on the
   searched property.
6. **Portfolio map:** exact-address plot → live pin link; ZIP-centroid
   plot → DISABLED button ("no location"), never a link to the centroid.
7. **Buyer map popup:** DISABLED Earth button under the "ZIP centroid"
   note — never a link.
8. **Command Center overview map:** lead pin popup → Earth button →
   pin on the lead.
9. **Property detail view (comps detail panel):** Earth button under
   the carousel → pin URL.
10. **No new spend:** no key, no service, no function calls — plain
    outbound links only.

## Caveats / not verified

- **No live in-browser check was possible from this VM** (no headless
  browser binary on PATH; subagents cannot drive the live browser).
  What WAS established: Google Earth Help documents coordinate search
  ("Use coordinates to search... Google Earth zooms into that
  location", point marked) and the `/search/<query>/@<lat>,<lng>,...`
  shape appears in real Earth share links in the wild (NC DEQ filing,
  real-estate listings, permitting docs). The combined
  coords-as-query form is assembled from those two documented pieces —
  checklist item 1 is the definitive proof and MUST be run in the
  browser after deploy. If Earth ever ignores the `/search/<lat>,<lng>`
  query, the fallback is the address-search URL (pin at the geocoded
  address) — the patch keeps that fallback for address-only records.
- **The `/data=` blob is deliberately not included.** It is the opaque
  info-card payload Earth appends to its own share links, not the pin.
- **The button is only as good as the feed coordinates.** A wrong
  lat/lng in the comp/property feed puts the pin on the wrong house —
  same caveat as the Nov 13 camera links. The overview-map pins use
  Nominatim geocodes of the lead address (same point as the visible
  pin). Centroid plots are the one place coordinates are knowingly NOT
  the house, and they are guarded (disabled, never linked).
- **Earth web needs a supported browser** (Chrome desktop recommended);
  the link is a plain outbound link, no embed, no key.
- **Voice gate:** does not apply (no voice files touched).

## Dec 5, 2026 — MODULE REMOVED (Troy, voice: "pull Google Earth + Street View out entirely")
- **cc-earth3d.js is DELETED** (recoverable trash, restorable). The Google Earth 3D pin links it built are gone from every served file — no `earth.google.com`, no Street View, no Google imagery URL anywhere in served code.
- Replacement lives in **cc-imagery.js**: `freshAerialLink(lat, lng)` + `aerialLinkHtml(addr, lat, lng, opts)` — county aerial first, else the fresh Esri snapshot; coords-only; ZIP centroids render disabled. The inline builders in index.html (`esriSnapshotUrl`, `aerialLinkHtml`, `viewLinksHtml`) mirror the module with a no-module fallback.
- The regression file keeps its name (`cc-earth3d-regression.js`, 64/64) but now pins the fresh-aerial API + wiring and asserts zero Google imagery URLs in served code. Everything above this note describes the deleted module and is history only.
