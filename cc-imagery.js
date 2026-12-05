/* ============================================================================
 * CC-IMAGERY — fresh aerial imagery + real-house photos for the Command Center
 * Dec 5, 2026. Troy: Google Earth shows OLD pictures — the 5121 Bertha St
 * street view is blocked by a tree. "Give me the best of the best."
 *
 * What this wires (all FREE — no key, no spend, no new billing surface):
 *
 *  MAP BASE LAYERS (Leaflet) — same Esri World Imagery the buyer maps
 *  already use (assets/buyer-map.js BuyerMap.TILES.satellite). The comps
 *  and property maps were street-only (OpenStreetMap); now they get a
 *  Street / Satellite switcher, and the comps map defaults to satellite
 *  so Troy sees the house as it is today. Cleveland also gets the Ohio
 *  OSIP most-current aerial as a third base layer.
 *
 *  PHOTO LIST (per property, freshest first) — provider photo, then the
 *  county aerial, then a fresh Esri aerial snapshot centered on the house.
 *  Google Street View was REMOVED Dec 5, 2026 (Troy: pull Google Earth +
 *  Street View out entirely; the fresh aerial is the click target now).
 *  Seller photos from the seller-photos walkthrough (photo-link /
 *  photo-upload) load alongside, matched by address, when a session exists.
 *
 *  COUNTY / STATE AERIAL SOURCES (verified live Dec 5, 2026 — real tiles
 *  fetched and viewed for the addresses below):
 *   - Marion County IN (Indianapolis): gis.indy.gov IMAGE2026_SPRING —
 *     spring 2026 flight, 1-inch (2.5 cm) resolution. Same service + math
 *     as the existing countyAerialUrl, so Indy behavior is unchanged.
 *     Verified: 5121 Bertha St + 3051 Eastern Ave — house dead-center,
 *     roof/driveway/yard readable, street tree does not block it.
 *   - North Carolina (Greenville / Pitt Co): NC OneMap Orthoimagery_Latest
 *     (services.gis.nc.gov) — 6-inch, the state's most recent flight per
 *     area (4-year cycle). Verified: 1209 Myrtle St, Greenville NC.
 *   - Ohio (Cleveland / Cuyahoga Co): Ohio OSIP most-current cached tiles
 *     (maps.ohio.gov) — 2017–2024, latest per area. Verified: downtown
 *     Cleveland tile (real intersection, crosswalks, roofs).
 *   - Esri World Imagery (everywhere): server.arcgisonline.com, no key.
 *     Latest Wayback release Nov 18, 2026. Verified tiles: Indianapolis
 *     (Bertha + Eastern), Birmingham, Kansas City, Jacksonville + a
 *     house-centered export snapshot of 5121 Bertha St.
 *   - Birmingham AL + Kansas City MO: NO free county imagery service
 *     verified (Jefferson County AL publishes parcels through ArcGIS
 *     Experience Builder on the Esri basemap; Jackson County MO publishes
 *     parcels only). Esri is the fresh aerial there. Vexcel sells Alabama
 *     aerials commercially — NOT wired, NOT bought (paid; needs Troy).
 *   - Jacksonville / Duval FL: JaxGIS publishes 2019–2026 aerials per
 *     public references, but maps.coj.net did not answer a direct probe
 *     from this VM — NOT verified, NOT wired. Esri covers Jacksonville.
 *
 *  REAL HOUSE ONLY: every URL is built from THAT property's own coords /
 *  address. A ZIP-centroid plot gets NO photo. No coords and no address
 *  -> empty list -> callers render the no-photo state, never a broken
 *  image and never a substitute. A photo that fails to load is a no-photo
 *  state (compPhotoFailed), never a broken-image icon.
 *
 *  COST: $0. Esri tiles + county/state GIS services are free public
 *  services. Google Street View is GONE (Dec 5, 2026 — Troy): no Street
 *  View loads at all, no Google key use for imagery. The Google Maps key
 *  stays defined in index.html for compatibility but no imagery path
 *  reads it.
 *
 *  Usage (see cc-imagery-index-patch.md for the staged index.html wiring):
 *   ccImagery.photoList(lat, lng, photoUrl, address)
 *   ccImagery.freshAerialLink(lat, lng)             // {url,label} or null
 *   ccImagery.aerialLinkHtml(addr, lat, lng, opts)  // clickable aerial link
 *   ccImagery.addBasemapSwitcher(map, tileLayer, { defaultKind: 'satellite' })
 *   ccImagery.applyBaseKind(map, tileLayer, 'satellite')   // re-render safe
 *   ccImagery.sellerPhotos(address)                        // Promise<photo[]>
 *   ccImagery.watchPopups(map)                             // fills seller slots
 * ========================================================================== */
(function (global) {
  'use strict';

  /* ---------------- tile sources (same shape as BuyerMap.TILES) ---------- */
  var TILES = {
    street: {
      url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
      maxZoom: 19
    },
    satellite: {
      url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
      attribution: 'Esri, Maxar, Earthstar Geographics, and the GIS User Community',
      maxZoom: 19
    },
    /* Ohio OSIP most-current cached tiles. Standard Web Mercator scheme;
       verified live at z19 over downtown Cleveland. Export on the cached
       service 500s — tiles only, never exportImage. */
    osip: {
      url: 'https://maps.ohio.gov/image/rest/services/osip_most_current_cache/MapServer/tile/{z}/{y}/{x}',
      attribution: 'Ohio Statewide Imagery Program (OSIP), most current',
      maxZoom: 19
    }
  };

  /* ---------------- county / state aerial photo sources ----------------- */
  /* bbox is [latMin, lonMin, latMax, lonMax]. exportUrl builds a
     house-centered exportImage URL (same shape as the existing
     countyAerialUrl: 140 m box, 1000x1000, jpg). */
  var COUNTY_SOURCES = [
    {
      id: 'marion',
      name: 'Marion County aerial',
      markets: 'Indianapolis / Marion County',
      vintage: 'Spring 2026 flight, 1-inch resolution',
      label: 'County aerial — spring 2026, leaves off',
      bbox: [39.63, -86.34, 39.94, -85.93],
      exportUrl: function (lat, lng) {
        return 'https://gis.indy.gov/server/rest/services/Imagery/IMAGE2026_SPRING_WebMercator/ImageServer/exportImage?bbox='
          + bboxAround(lat, lng, 70) + '&bboxSR=3857&imageSR=3857&size=1000,1000&format=jpg&f=image';
      }
    },
    {
      id: 'nc-latest',
      name: 'NC OneMap latest ortho',
      markets: 'Greenville NC / all of North Carolina',
      vintage: 'NC Orthoimagery Program, most recent flight per area, 6-inch',
      label: 'NC ortho — latest flight',
      bbox: [33.84, -84.32, 36.59, -75.41],
      exportUrl: function (lat, lng) {
        return 'https://services.gis.nc.gov/secure/rest/services/Imagery/Orthoimagery_Latest/ImageServer/exportImage?bbox='
          + bboxAround(lat, lng, 70) + '&bboxSR=3857&imageSR=3857&size=1000,1000&format=jpg&f=image';
      }
    }
  ];

  /* ---------------- seller-photo walkthrough step labels ---------------- */
  var SELLER_STEP_TITLES = {
    front: 'Front of the house', back: 'Back of the house & yard',
    living: 'Living room', kitchen: 'Kitchen',
    bedroom1: 'Bedroom 1', bedroom2: 'Bedroom 2', bedroom3: 'Bedroom 3',
    bathroom1: 'Bathroom', bathroom2: 'Second bathroom', roof: 'Roof',
    waterheater: 'Water heater', furnace: 'Furnace / HVAC unit',
    panel: 'Electrical panel', damage: 'Damage',
    extra: 'Anything else'
  };

  /* ---------------- helpers --------------------------------------------- */
  function hasCoords(lat, lng) {
    var la = Number(lat), ln = Number(lng);
    return isFinite(la) && isFinite(ln) && la >= -90 && la <= 90 && ln >= -180 && ln <= 180
      && !(la === 0 && ln === 0);
  }
  /* US bounds (Dec 5, 2026, item 26 — all markets are US): lat 18–71.5,
     lng -180–-66 (contiguous US + Alaska/Hawaii/PR/Guam). Coords
     outside are NOT real coords — a geocoding artifact (Nominatim put
     the name-only lead "John Smith" in Central Java, -7.15, 109.13).
     Callers treat them as no coords: no aerial snapshot from
     the point — never a substitute photo of the wrong place. */
  function isUSCoords(lat, lng) {
    if (!hasCoords(lat, lng)) return false;
    var la = Number(lat), ln = Number(lng);
    return la >= 18 && la <= 71.5 && ln >= -180 && ln <= -66;
  }
  function normAddress(a) {
    return String(a || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').replace(/\s+/g, ' ').trim();
  }
  function mercatorXY(lat, lng) {
    var R = 6378137;
    return {
      x: R * Number(lng) * Math.PI / 180,
      y: R * Math.log(Math.tan(Math.PI / 4 + Number(lat) * Math.PI / 360))
    };
  }
  /* "xmin,ymin,xmax,ymax" in Web Mercator meters, a square box of
     halfMeters around the point. Same math as countyAerialUrl. */
  function bboxAround(lat, lng, halfMeters) {
    var p = mercatorXY(lat, lng), h = Number(halfMeters) || 70;
    return [p.x - h, p.y - h, p.x + h, p.y + h].map(function (v) { return v.toFixed(1); }).join(',');
  }
  function latLngToTile(lat, lng, z) {
    var n = Math.pow(2, z);
    return {
      x: Math.floor((Number(lng) + 180) / 360 * n),
      y: Math.floor((1 - Math.log(Math.tan(Number(lat) * Math.PI / 180) + 1 / Math.cos(Number(lat) * Math.PI / 180)) / Math.PI) / 2 * n)
    };
  }
  function inBbox(lat, lng, bbox) {
    var la = Number(lat), ln = Number(lng);
    return la >= bbox[0] && la <= bbox[2] && ln >= bbox[1] && ln <= bbox[3];
  }
  function escHtml(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  /* ---------------- fresh aerial photo sources ------------------------- */
  /* County/state aerial export for this point, or null when no county
     source covers it. Marion + NC only — Ohio has no working export
     (cached tiles only), Birmingham / KC / Jacksonville have no free
     county service verified. */
  function countyAerial(lat, lng) {
    if (!hasCoords(lat, lng)) return null;
    for (var i = 0; i < COUNTY_SOURCES.length; i++) {
      var s = COUNTY_SOURCES[i];
      if (inBbox(lat, lng, s.bbox)) {
        return { src: s.exportUrl(lat, lng), label: s.label, source: s.id, vintage: s.vintage };
      }
    }
    return null;
  }
  /* House-centered Esri World Imagery snapshot — works everywhere in the
     US, no key. 140 m box, 800x500. Verified live for 5121 Bertha St. */
  function freshAerialSnapshot(lat, lng) {
    if (!hasCoords(lat, lng)) return null;
    if (!isUSCoords(lat, lng)) return null; // bogus point: no substitute photo
    return {
      src: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/export?bbox='
        + bboxAround(lat, lng, 70) + '&bboxSR=3857&imageSR=3857&size=800,500&format=jpg&f=image',
      label: 'Fresh aerial — Esri World Imagery',
      source: 'esri',
      vintage: 'Latest release Nov 18, 2026; 0.5 m across the US'
    };
  }
  function inOhio(lat, lng) {
    return hasCoords(lat, lng) && inBbox(lat, lng, [38.40, -84.82, 42.32, -80.52]);
  }

  /* ---------------- photo list (same contract as compPhotoList) --------- */
  /* Order, freshest first: provider photo -> county aerial -> fresh Esri
     aerial snapshot. Google Street View was REMOVED Dec 5, 2026 (Troy:
     pull Google Earth + Street View out entirely) — no Street View
     angles, no Google key, no address fallback geocode. Seller photos
     are async and arrive separately via sellerPhotos() / watchPopups().
     No coords and no address -> [] -> callers render the no-photo state. */
  function photoList(lat, lng, photoUrl, address) {
    var out = [];
    if (photoUrl) out.push({ src: photoUrl, label: 'Property photo' });
    var aerial = countyAerial(lat, lng);
    if (aerial) out.push({ src: aerial.src, label: aerial.label });
    var fresh = freshAerialSnapshot(lat, lng);
    if (fresh) out.push({ src: fresh.src, label: fresh.label });
    return out;
  }

  /* ---------------- fresh-aerial click target ------------------------- */
  /* The link that replaces the old Google Earth 3D button (Dec 5, 2026
     — Troy: swap Google out, put the fresh aerial where he can click
     it). County aerial first (Marion / NC), else the fresh Esri
     snapshot. Coords-only: an address alone builds NO link (no
     geocoder guess, never a pin on the wrong place); out-of-bounds
     coords build no link either (same John Smith guard as the photo
     list). Returns {url, label, source} or null. */
  function freshAerialLink(lat, lng) {
    if (!hasCoords(lat, lng)) return null;
    if (!isUSCoords(lat, lng)) return null;
    var aerial = countyAerial(lat, lng);
    if (aerial) return { url: aerial.src, label: aerial.label, source: aerial.source };
    var fresh = freshAerialSnapshot(lat, lng);
    if (fresh) return { url: fresh.src, label: fresh.label, source: 'esri' };
    return null;
  }
  /* Clickable fresh-aerial link for popups / detail views: a live link
     when buildable, a greyed disabled span with the reason in its title
     when there is nothing to point at. opts.coordsOnly refuses the
     link even when coords exist — a ZIP-centroid lat/lng is NOT the
     house, so it renders disabled, never a link to the centroid. The
     address argument is accepted for call-site compatibility and is
     intentionally NEVER geocoded. */
  function aerialLinkHtml(addr, lat, lng, opts) {
    opts = opts || {};
    if (!opts.coordsOnly) {
      var link = freshAerialLink(lat, lng);
      if (link) {
        return '<a class="img-view-link" href="' + escHtml(link.url) + '" target="_blank" rel="noopener">🛰️ Fresh aerial — full size ↗</a>';
      }
    }
    var reason = opts.disabledReason || 'No location on file for this property — add an address or coordinates to open the fresh aerial';
    return '<span class="img-view-link disabled" title="' + escHtml(reason) + '">🛰️ Fresh aerial — no location</span>';
  }

  /* ---------------- Leaflet basemap switcher ---------------------------- */
  function leafletTile(kind) {
    if (typeof L === 'undefined' || !L.tileLayer) return null;
    var t = TILES[kind];
    if (!t) return null;
    return L.tileLayer(t.url, { attribution: t.attribution, maxZoom: t.maxZoom });
  }
  function kindOfTileUrl(url) {
    if (!url) return null;
    if (String(url).indexOf('server.arcgisonline.com') >= 0) return 'satellite';
    if (String(url).indexOf('maps.ohio.gov') >= 0) return 'osip';
    if (String(url).indexOf('tile.openstreetmap.org') >= 0) return 'street';
    return null;
  }
  /* Adds a Street / Satellite (+ OSIP over Ohio) layers control to a
     Leaflet map. Idempotent: a second call on the same map returns the
     existing switcher instead of stacking controls (render functions
     re-run on every comps load). The map remembers Troy's choice in
     map._ccImagery.kind so re-renders restore it via applyBaseKind(). */
  function addBasemapSwitcher(map, tileLayer, opts) {
    if (!map || typeof L === 'undefined' || !L.control || !L.control.layers) return null;
    opts = opts || {};
    if (map._ccImagery && map._ccImagery.control) return map._ccImagery;
    var currentKind = (tileLayer && tileLayer._url) ? kindOfTileUrl(tileLayer._url) : null;
    var defKind = opts.defaultKind || currentKind || 'street';
    var baseMaps = {};
    var layers = {};
    ['street', 'satellite'].forEach(function (kind) {
      if (kind === currentKind && tileLayer) { layers[kind] = tileLayer; }
      else { layers[kind] = leafletTile(kind); }
      if (layers[kind]) baseMaps[kind === 'street' ? 'Street map' : 'Satellite (current aerial)'] = layers[kind];
    });
    var showOsip = !!opts.osip;
    if (!showOsip && map.getCenter) {
      try { var c = map.getCenter(); showOsip = inOhio(c.lat, c.lng); } catch (e) { /* keep false */ }
    }
    if (showOsip) {
      layers.osip = leafletTile('osip');
      if (layers.osip) baseMaps['Ohio aerial (OSIP)'] = layers.osip;
    }
    /* Default the map to the requested base (comps map: satellite). */
    if (defKind && layers[defKind] && layers[defKind] !== tileLayer) {
      try {
        if (tileLayer && map.hasLayer(tileLayer)) map.removeLayer(tileLayer);
        layers[defKind].addTo(map);
      } catch (e) { /* layer already on the map; leave it */ }
    }
    var control = L.control.layers(baseMaps, null, { position: 'topright', collapsed: true }).addTo(map);
    var rec = { control: control, layers: layers, kind: defKind || currentKind || 'street' };
    map._ccImagery = rec;
    map.on('baselayerchange', function (e) {
      var k = null;
      Object.keys(layers).forEach(function (key) { if (layers[key] === e.layer) k = key; });
      if (k) rec.kind = k;
    });
    return rec;
  }
  function currentBaseKind(map) {
    return (map && map._ccImagery && map._ccImagery.kind) || null;
  }
  /* Re-render safe: point the map's tile layer at the base Troy picked
     (or the fallback when he never picked). Only touches the layer that
     is actually on the map — when Troy flipped to another base via the
     layers control, this layer is off-map and its URL must stay untouched,
     or flipping back would show the wrong tiles. Also fixes the
     attribution line, which setUrl alone leaves stale (Leaflet keys
     attributions by their exact string, so the known strings are removed
     by value before the current one is added). Returns the effective kind,
     or null when there is no tile layer to work with. */
  function applyBaseKind(map, tileLayer, fallbackKind) {
    if (!map || !tileLayer || typeof tileLayer.setUrl !== 'function') return null;
    var kind = currentBaseKind(map) || fallbackKind || 'street';
    var t = TILES[kind] || TILES.street;
    try {
      var onMap = (typeof map.hasLayer === 'function') ? map.hasLayer(tileLayer) : true;
      if (!onMap) return kind;
      if (tileLayer._url !== t.url) tileLayer.setUrl(t.url);
      tileLayer.options = tileLayer.options || {};
      tileLayer.options.attribution = t.attribution;
      if (map.attributionControl) {
        Object.keys(TILES).forEach(function (k) {
          try { map.attributionControl.removeAttribution(TILES[k].attribution); } catch (e) {}
        });
        try { map.attributionControl.addAttribution(t.attribution); } catch (e) {}
      }
    } catch (e) { /* never break a map render over attribution */ }
    return kind;
  }

  /* ---------------- seller photos (walkthrough store) ------------------- */
  var _sellerCache = {};
  /* Sessions from photo-link (admin, lm_auth cookie) matched by normalized
     address, then their photos from photo-upload listPhotos, returned as
     {src,label}[] with getPhoto stream URLs. Fail-closed: any error,
     no session, or no photos -> []. Never throws, never blocks the
     aerial list. fetchImpl is injectable for tests. */
  function sellerPhotos(address, fetchImpl) {
    var key = normAddress(address);
    if (!key) return Promise.resolve([]);
    if (_sellerCache[key]) return _sellerCache[key];
    var fetchFn = fetchImpl || (typeof fetch !== 'undefined' ? fetch : null);
    if (!fetchFn) return Promise.resolve([]);
    var p = fetchFn('/.netlify/functions/photo-link', { credentials: 'same-origin' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (data) {
        var sessions = (data && data.sessions) || [];
        var match = null;
        for (var i = 0; i < sessions.length; i++) {
          if (normAddress(sessions[i].address) === key) { match = sessions[i]; break; }
        }
        if (!match || !match.token || !(match.photoCount > 0)) return [];
        return fetchFn('/.netlify/functions/photo-upload?action=listPhotos&token=' + encodeURIComponent(match.token), { credentials: 'same-origin' })
          .then(function (r) { return r.ok ? r.json() : null; })
          .then(function (d2) {
            var photos = (d2 && d2.photos) || [];
            return photos.filter(function (ph) { return ph && ph.key; }).map(function (ph) {
              var title = SELLER_STEP_TITLES[ph.stepId] || ph.stepId || 'Photo';
              return {
                src: '/.netlify/functions/photo-upload?action=getPhoto&token=' + encodeURIComponent(match.token) + '&key=' + encodeURIComponent(ph.key),
                label: 'Seller photo — ' + title
              };
            });
          });
      })
      .catch(function () { return []; });
    _sellerCache[key] = p;
    return p;
  }
  /* Placeholder slot for a pin popup. watchPopups() fills it when the
     popup opens; until then it reads as "checking" — never a broken img. */
  function sellerPhotosSlotHtml(address, gid) {
    return '<div data-cc-seller-photos data-address="' + escHtml(address || '') + '" data-gid="' + escHtml(gid || '') + '" '
      + 'style="font-size:12px;color:var(--muted);margin-top:6px">📸 Checking for seller photos…</div>';
  }
  /* On popup open, fill every seller-photo slot inside it: thumbnails
     that open the same lightbox (appended to the popup's gallery), or a
     plain "no seller photos yet" line. Safe to call on any Leaflet map;
     no-ops when the map has no popups or the popup has no slots. */
  function watchPopups(map) {
    if (!map || typeof map.on !== 'function') return;
    if (map._ccImageryPopupsWatched) return;
    map._ccImageryPopupsWatched = true;
    map.on('popupopen', function (e) {
      var el = e && e.popup && e.popup.getElement ? e.popup.getElement() : null;
      if (!el || typeof el.querySelectorAll !== 'function') return;
      var slots = el.querySelectorAll('[data-cc-seller-photos]');
      Array.prototype.forEach.call(slots, function (slot) {
        if (slot.getAttribute('data-cc-filled')) return;
        slot.setAttribute('data-cc-filled', '1');
        var addr = slot.getAttribute('data-address') || '';
        var gid = slot.getAttribute('data-gid') || '';
        sellerPhotos(addr).then(function (photos) {
          if (!photos.length) {
            slot.textContent = '📸 No seller photos for this address yet.';
            return;
          }
          var gallery = (typeof window !== 'undefined' && window._compGalleries && gid) ? window._compGalleries[gid] : null;
          var base = gallery ? gallery.length : 0;
          if (gallery) photos.forEach(function (ph) { gallery.push(ph); });
          var html = '<div style="font-size:12px;color:var(--muted);margin-top:4px">📸 Seller photos (' + photos.length + ') — tap to view</div><div style="display:flex;gap:4px;flex-wrap:wrap;margin-top:4px">';
          photos.forEach(function (ph, i) {
            var idx = base + i;
            html += '<img src="' + escHtml(ph.src) + '" alt="' + escHtml(ph.label) + '" title="' + escHtml(ph.label) + '" '
              + 'onclick="openCompLightbox(\'' + escHtml(gid) + '\',' + idx + ')" '
              + 'style="width:72px;height:54px;object-fit:cover;border-radius:6px;border:1px solid var(--line);cursor:zoom-in" '
              + 'onerror="this.style.display=\'none\'">';
          });
          html += '</div>';
          slot.innerHTML = html;
        });
      });
    });
  }

  var api = {
    TILES: TILES,
    COUNTY_SOURCES: COUNTY_SOURCES,
    hasCoords: hasCoords,
    isUSCoords: isUSCoords,
    normAddress: normAddress,
    bboxAround: bboxAround,
    latLngToTile: latLngToTile,
    countyAerial: countyAerial,
    freshAerialSnapshot: freshAerialSnapshot,
    freshAerialLink: freshAerialLink,
    aerialLinkHtml: aerialLinkHtml,
    inOhio: inOhio,
    photoList: photoList,
    addBasemapSwitcher: addBasemapSwitcher,
    currentBaseKind: currentBaseKind,
    applyBaseKind: applyBaseKind,
    sellerPhotos: sellerPhotos,
    sellerPhotosSlotHtml: sellerPhotosSlotHtml,
    watchPopups: watchPopups,
    _clearSellerCache: function () { _sellerCache = {}; }
  };

  global.ccImagery = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
