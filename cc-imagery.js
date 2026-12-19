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
 *
 *  STREET LADDER (Dec 5, 2026 — free street-level plan, research
 *  free-street-view-all-houses-20261205-1754): Mapillary (free client
 *  token, window.MAPILLARY_TOKEN — NO token exists yet, so Mapillary
 *  is skipped cleanly until Troy registers one free at
 *  mapillary.com/dashboard/developers) nearest image within ~50 m,
 *  pano preferred, bearing from the camera to the house; then
 *  KartaView (no key) within 500 m, accepted only ≤150 m AND shot
 *  2019 or later. Coverage is patchy (1 of 6 test streets on-street)
 *  so the honest empty state names the nearest rejected photo
 *  instead of a blank. See streetPhotos() + streetEmptyHtml().
 *
 *  NAIP AERIAL (Dec 5, 2026 — verified live: USGSImageryOnly tiles
 *  z15/z16 return real JPEG bytes over 5121 Bertha St; z17+ 404, so
 *  the layer caps at zoom 16 and Leaflet upscales beyond it):
 *  TILES.naip, "Aerial (NAIP, public domain)" in the switcher.
 *  Esri World Imagery stays as the satellite default BUT its
 *  commercial-use licence is DISPUTED (research §6: Esri's 2011
 *  statement says free for any use; a later Esri staff answer says
 *  it needs an ArcGIS licence and is not for commercial use) — NAIP
 *  is the cleanly-free aerial; Esri is kept only as a view layer
 *  with attribution, pending a licence check.
 *
 *  GOOGLE EARTH — BACKUP LINK-OUT ONLY (Dec 5, 2026, Troy: Earth
 *  returns as a backup link, never an embed). earthViewUrl /
 *  earthLinkHtml build the pin URL; Street View stays OUT of the
 *  Command Center entirely — no Street View URL anywhere in served
 *  code. COUNTY GIS LINK-OUTS (one per market, link-out only):
 *  COUNTY_GIS + countyGisLinkHtml().
 *
 *  PHOTO CHIPS + ADDRESS LABEL: every photo item carries
 *  {source, capturedAt, distanceM, view} (view: Front / Back / Side
 *  / Top-down); photoChipHtml() renders the date + source +
 *  distance chip on every photo view. addressLabelHtml() is the
 *  permanent 📍 + full-address chip overlaid top-left on every
 *  photo popup and the lightbox caption; the Leaflet marker pin
 *  stays on the exact subject-house coords on every map.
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
      /* LICENCE FLAG (Dec 5, 2026, research §6): Esri World Imagery
         commercial-use terms are DISPUTED — Esri's 2011 ArcWatch
         statement says the basemaps are free "regardless of
         commercial, noncommercial, internal, or external use", but a
         later Esri Community staff answer says the service "is not
         free, it can only be used with an ArcGIS Online or ArcGIS
         Enterprise license" and "is not available for commercial
         use". A revenue-generating wholesaling dashboard should not
         assume Esri is cleanly free. NAIP (TILES.naip below) is the
         cleanly-free aerial; Esri stays as the satellite default /
         snapshot source only as a view layer with attribution,
         pending a licence check. */
      url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
      attribution: 'Esri, Maxar, Earthstar Geographics, and the GIS User Community',
      maxZoom: 19
    },
    /* USDA NAIP via the USGS National Map (public domain, 0.6 m).
       VERIFIED LIVE Dec 5, 2026: tile z16 over 5121 Bertha St
       (136538/198939 z19 equivalent; z16 17067/24867) returns real
       JPEG bytes of the house's own neighborhood, and the
       exportImage endpoint returns a real 800x500 house-centered
       JPEG. z17+ tiles 404 (the cache is built to ~1:9,028, z16),
       so maxZoom/maxNativeZoom are 16 — Leaflet upscales the z16
       tiles when the map is zoomed further in. Copyright:
       "USDA, USGS The National Map: Orthoimagery. Data refreshed
       June, 2024." */
    naip: {
      url: 'https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile/{z}/{y}/{x}',
      attribution: 'USDA, USGS The National Map: Orthoimagery (NAIP, public domain)',
      maxZoom: 16,
      maxNativeZoom: 16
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
          + bboxAround(lat, lng, 200) + '&bboxSR=3857&imageSR=3857&size=1000,1000&format=jpg&f=image';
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
          + bboxAround(lat, lng, 200) + '&bboxSR=3857&imageSR=3857&size=1000,1000&format=jpg&f=image';
      }
    }
  ];

  /* ---------------- county GIS viewers (link-outs only) --------------- */
  /* One viewer per market (research §5). Free to LINK OUT to; none
     has a documented embed / redistribution right, so these are
     never embedded — countyGisLinkHtml() renders a plain outbound
     link in popups. Bboxes are the county bounds (approx); the first
     match wins — none of the six overlap. */
  /* Dec 19, 2026 (Troy live click-test): every generic county viewer
     homepage removed — MapIndy opened county-wide with an empty search
     box, no parcel (same failure as Birmingham GISWEB, removed Dec 9).
     Doctrine: a GIS link lands on the house/parcel or it does not ship.
     Marion is the one verified parcel source (gis.indy.gov MapIndyProperty
     Parcel layer + spring aerial, CORS-open, fixture-verified Dec 19), so
     Marion renders an in-Command-Center parcel view; other counties get
     NO GIS link until a parcel deep-link / overlay is verified live. */
  var COUNTY_GIS = [
    { id: 'marion', name: 'Marion County GIS (parcel)', bbox: [39.63, -86.34, 39.94, -85.93],
      parcelExport: 'https://gis.indy.gov/server/rest/services/MapIndy/MapIndyProperty/MapServer/export',
      parcelQuery: 'https://gis.indy.gov/server/rest/services/MapIndy/MapIndyProperty/MapServer/10/query',
      viewer: 'https://maps.indy.gov/MapIndy/' }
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
  /* ---------------- street-photo math + chips ------------------------- */
  /* Great-circle distance in meters between two WGS84 points. */
  function haversineM(lat1, lng1, lat2, lng2) {
    var R = 6371000;
    var p1 = Number(lat1) * Math.PI / 180, p2 = Number(lat2) * Math.PI / 180;
    var dp = (Number(lat2) - Number(lat1)) * Math.PI / 180;
    var dl = (Number(lng2) - Number(lng1)) * Math.PI / 180;
    var h = Math.sin(dp / 2) * Math.sin(dp / 2) + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) * Math.sin(dl / 2);
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
  }
  /* Compass bearing (deg, 0 = north) FROM the camera position TO the
     house — the viewer's initial compass angle (research §9: set the
     viewer to look AT the house). Worked example: 5121 Bertha St,
     south side, front facing north — the front view is from the
     street on the north side looking south (bearing ~180). */
  function bearingDeg(fromLat, fromLng, toLat, toLng) {
    var p1 = Number(fromLat) * Math.PI / 180, p2 = Number(toLat) * Math.PI / 180;
    var dl = (Number(toLng) - Number(fromLng)) * Math.PI / 180;
    var y = Math.sin(dl) * Math.cos(p2);
    var x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
    return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
  }
  function compassPoint(deg) {
    var pts = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
    return pts[Math.round(((Number(deg) || 0) % 360) / 45) % 8];
  }
  /* '2021-07-17 16:05:51.000' / '2021-07-17T...' -> '17 Jul 2021'.
     A display string that is already words ('spring 2026', 'latest
     flight') passes through unchanged; unparseable -> ''. */
  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  function formatPhotoDate(s) {
    if (s == null || String(s).trim() === '') return '';
    var m = String(s).match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (!m) return String(s);
    return String(Number(m[3])) + ' ' + MONTHS[Number(m[2]) - 1] + ' ' + m[1];
  }
  /* Front / Back / Side from the camera's heading vs the bearing to
     the house: facing the house = Front, facing away = Back, across
     = Side. The viewer's direction controls (Front / Back / Side /
     Side / Top-down) are these labels — aerials are always Top-down. */
  function streetViewKind(compassAngle, bearing) {
    if (compassAngle == null || isNaN(Number(compassAngle)) || bearing == null) return null;
    var diff = Math.abs(((Number(bearing) - Number(compassAngle) + 540) % 360) - 180);
    if (diff <= 45) return 'Front';
    if (diff >= 135) return 'Back';
    return 'Side';
  }
  var SOURCE_NAMES = {
    mapillary: 'Mapillary', kartaview: 'KartaView',
    marion: 'Marion County', 'nc-latest': 'NC OneMap', esri: 'Esri',
    provider: 'Provider', seller: 'Seller photo'
  };
  function sourceName(s) { return SOURCE_NAMES[s] || (s ? String(s) : ''); }
  /* Capture-date + distance chip text for ONE photo item, e.g.
     "Photo: 17 Jul 2021 · Mapillary · 262 m away" /
     "Aerial: spring 2026 · Marion County". Returns '' when the item
     carries no source info (plain provider/feed photos). */
  function photoChip(item) {
    if (!item || !item.source) return '';
    var name = sourceName(item.source);
    var date = formatPhotoDate(item.capturedAt);
    var view = item.view ? ' · ' + item.view + ' view' : '';
    if (item.source === 'mapillary' || item.source === 'kartaview') {
      var dist = (item.distanceM != null) ? ' · ' + Math.round(item.distanceM) + ' m away' : '';
      var brg = (item.bearing != null) ? ' · looking ' + compassPoint(item.bearing) + ' toward the house' : '';
      return 'Photo: ' + (date || 'date unknown') + ' · ' + name + dist + view + brg;
    }
    if (item.source === 'provider' || item.source === 'seller') {
      return date ? 'Photo: ' + date + ' · ' + name : '';
    }
    /* Aerials: centered on the house, so no distance — vintage + source. */
    return 'Aerial: ' + (date || item.vintage || 'latest') + ' · ' + name + view;
  }
  function photoChipHtml(item) {
    var c = photoChip(item);
    if (!c) return '';
    return '<div style="font-size:11px;color:var(--muted);margin-top:2px">' + escHtml(c) + '</div>';
  }
  /* Permanent address label — 📍 + full address chip, always
     visible, overlaid top-left on every photo popup and the
     lightbox caption. The overlay is ours, so identity never
     depends on the photo provider (research §9). */
  function addressLabelHtml(address) {
    var a = String(address || '').trim();
    if (!a) return '';
    return '<div style="display:inline-block;max-width:260px;background:rgba(0,212,255,.12);border:1px solid var(--line);border-radius:8px;padding:4px 8px;font-size:12px;font-weight:700;margin-bottom:6px">📍 ' + escHtml(a) + '</div>';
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
        return {
          src: s.exportUrl(lat, lng), label: s.label, source: s.id, vintage: s.vintage,
          capturedAt: s.id === 'marion' ? 'spring 2026' : 'latest flight',
          distanceM: 0, view: 'Top-down'
        };
      }
    }
    return null;
  }
  /* House-centered Esri World Imagery snapshot — works everywhere in the
     US, no key. 280 m box, 800x500. Dec 9, 2026: the old 140 m box at
     800px exceeded Esri's export scale limit and returned ArcGIS REST
     Code 500 (825 18th Pl SW, Troy screenshot) — 280 m verified 200. */
  function freshAerialSnapshot(lat, lng) {
    if (!hasCoords(lat, lng)) return null;
    if (!isUSCoords(lat, lng)) return null; // bogus point: no substitute photo
    return {
      src: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/export?bbox='
        + bboxAround(lat, lng, 140) + '&bboxSR=3857&imageSR=3857&size=800,500&format=jpg&f=image',
      label: 'Fresh aerial — Esri World Imagery',
      source: 'esri',
      vintage: 'Latest release Nov 18, 2026; 0.5 m across the US',
      capturedAt: 'latest release (Nov 18, 2026)',
      distanceM: 0,
      view: 'Top-down'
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
    if (photoUrl) out.push({ src: photoUrl, label: 'Property photo', source: 'provider', capturedAt: null, distanceM: null, view: null });
    var aerial = countyAerial(lat, lng);
    if (aerial) out.push({ src: aerial.src, label: aerial.label, source: aerial.source, capturedAt: aerial.capturedAt, distanceM: 0, view: 'Top-down' });
    var fresh = freshAerialSnapshot(lat, lng);
    if (fresh) out.push({ src: fresh.src, label: fresh.label, source: fresh.source, capturedAt: fresh.capturedAt, distanceM: 0, view: 'Top-down' });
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
    if (aerial) return { url: aerial.src, label: aerial.label, source: aerial.source, capturedAt: aerial.capturedAt };
    var fresh = freshAerialSnapshot(lat, lng);
    if (fresh) return { url: fresh.src, label: fresh.label, source: 'esri', capturedAt: fresh.capturedAt };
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
        /* Dec 9, 2026: full size opens IN-PAGE with a pin on the house
           (image center = property coords) + address label — the raw
           ArcGIS export has neither, and Troy must always know which
           house he is looking at. href stays as the no-JS fallback. */
        return '<a class="img-view-link" href="' + escHtml(link.url) + '" target="_blank" rel="noopener"'
          + ' data-aerial-url="' + escHtml(link.url) + '" data-aerial-address="' + escHtml(addr || '') + '"'
          + ' data-aerial-lat="' + escHtml(lat) + '" data-aerial-lng="' + escHtml(lng) + '"'
          + ' onclick="return ccImagery.openAerialFullSize(this)">🛰️ Fresh aerial — full size ↗</a>';
      }
    }
    var reason = opts.disabledReason || 'No location on file for this property — add an address or coordinates to open the fresh aerial';
    return '<span class="img-view-link disabled" title="' + escHtml(reason) + '">🛰️ Fresh aerial — no location</span>';
  }

  /* ---- Aerial zoom + fly-around (Dec 10, 2026 — Troy: Realtor-style) ----
     Zoom re-exports the SAME free source (county aerial / Esri) at a
     tighter box around the property coords; pin + address never move.
     Sizes shrink with the box (Esri 500s on tight box + big image). */
  var AERIAL_ZOOMS = [560, 280, 140, 70];
  var AERIAL_SIZES = { 560: '800,500', 280: '800,500', 140: '512,320', 70: '384,240' };
  function aerialZoomHalf(current, dir) {
    var i = AERIAL_ZOOMS.indexOf(Number(current));
    if (i < 0) i = 1;
    i = Math.max(0, Math.min(AERIAL_ZOOMS.length - 1, i + (Number(dir) > 0 ? 1 : -1)));
    return AERIAL_ZOOMS[i];
  }
  /* Rebuild an export URL at a new half-box: swap bbox + size params.
     Works for county ImageServer and Esri MapServer exports alike. */
  function aerialUrlAtHalf(url, lat, lng, half) {
    if (!url || !hasCoords(lat, lng)) return url;
    var h = AERIAL_ZOOMS.indexOf(Number(half)) >= 0 ? Number(half) : 280;
    var out = String(url).replace(/([?&]bbox=)[^&]*/, '$1' + bboxAround(lat, lng, h));
    out = out.replace(/([?&]size=)[^&]*/, '$1' + AERIAL_SIZES[h]);
    return out;
  }
  function aerialOverlayHtml(addr, url, half) {
    return (addr ? '<div style="color:#fff;font-size:16px;font-weight:800;margin-bottom:10px">📍 ' + escHtml(addr) + '</div>' : '')
      + '<div style="position:relative;max-width:94vw">'
      + '<img data-aerial-img="1" src="' + escHtml(url) + '" alt="Fresh aerial" style="width:min(94vw,960px);max-height:76vh;object-fit:contain;border-radius:14px;display:block;background:#111">'
      + '<div style="position:absolute;left:50%;top:50%;transform:translate(-50%,-100%);font-size:38px;line-height:1;text-shadow:0 1px 6px rgba(0,0,0,.9)">📍</div>'
      + '</div>'
      + '<div style="color:rgba(255,255,255,.7);margin-top:10px;font-size:12px">Pin = this house · zoom re-centers on the property</div>'
      + '<div style="margin-top:12px;display:flex;gap:8px;align-items:center">'
      + '<button type="button" onclick="event.stopPropagation();return ccImagery.aerialZoom(this,-1)" style="padding:9px 18px;border-radius:10px;border:1px solid rgba(255,255,255,.4);background:transparent;color:#fff;font-size:17px;font-weight:800;cursor:pointer">−</button>'
      + '<span style="color:rgba(255,255,255,.75);font-size:12px">' + half + ' m view</span>'
      + '<button type="button" onclick="event.stopPropagation();return ccImagery.aerialZoom(this,1)" style="padding:9px 18px;border-radius:10px;border:1px solid rgba(255,255,255,.4);background:transparent;color:#fff;font-size:17px;font-weight:800;cursor:pointer">+</button>'
      + '<button type="button" data-aerial-close="1" style="padding:9px 18px;border-radius:10px;border:1px solid rgba(255,255,255,.4);background:transparent;color:#fff;font-size:13px;font-weight:800;cursor:pointer">Close</button>'
      + '</div>';
  }
  /* Full-size aerial overlay: house centered, red pin, address label,
     click-to-zoom −/+ (Dec 9 ask). ESC / Close / backdrop closes. */
  function openAerialFullSize(el) {
    try {
      var url = el && el.getAttribute('data-aerial-url');
      var addr = el && el.getAttribute('data-aerial-address');
      var lat = el && el.getAttribute('data-aerial-lat');
      var lng = el && el.getAttribute('data-aerial-lng');
      if (!url || typeof document === 'undefined') return true;
      var old = document.getElementById('ccAerialFull');
      if (old) old.remove();
      var ov = document.createElement('div');
      ov.id = 'ccAerialFull';
      ov.setAttribute('data-aerial-base-url', url);
      ov.setAttribute('data-aerial-lat', lat || '');
      ov.setAttribute('data-aerial-lng', lng || '');
      ov.setAttribute('data-aerial-address', addr || '');
      ov.setAttribute('data-aerial-half', '280');
      ov.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.93);z-index:99999;display:flex;align-items:center;justify-content:center;flex-direction:column;padding:16px';
      ov.innerHTML = aerialOverlayHtml(addr, aerialUrlAtHalf(url, lat, lng, 280), 280);
      ov.addEventListener('click', function (ev) {
        if (ev.target === ov || (ev.target && ev.target.getAttribute && ev.target.getAttribute('data-aerial-close'))) ov.remove();
      });
      document.body.appendChild(ov);
      return false;
    } catch (e) { return true; }
  }
  function aerialZoom(btn, dir) {
    try {
      var ov = document.getElementById('ccAerialFull');
      if (!ov) return false;
      var half = aerialZoomHalf(ov.getAttribute('data-aerial-half'), dir);
      ov.setAttribute('data-aerial-half', String(half));
      ov.innerHTML = aerialOverlayHtml(ov.getAttribute('data-aerial-address'),
        aerialUrlAtHalf(ov.getAttribute('data-aerial-base-url'),
          ov.getAttribute('data-aerial-lat'), ov.getAttribute('data-aerial-lng'), half), half);
      return false;
    } catch (e) { return false; }
  }

  /* Fly-around: smooth orbit-in over free aerial exports. Frames circle
     the property (center offset rotates around the coords) while the
     box tightens 560m -> 70m, crossfading, pin + address locked on
     screen, landing tight on the house/lot. Honest label: aerial
     fly-around, not 3D — free imagery only, no paid tiles. */
  function flyFrames(lat, lng, baseUrl) {
    if (!hasCoords(lat, lng) || !isUSCoords(lat, lng)) return [];
    var frames = [], steps = 16;
    for (var i = 0; i < steps; i++) {
      var t = i / (steps - 1);
      var half = Math.round(560 * Math.pow(70 / 560, t));
      var ang = t * Math.PI * 1.5;               /* 270-degree orbit-in */
      var orbitM = 180 * (1 - t);                /* circle closes to center */
      var dLat = Math.cos(ang) * orbitM / 111320;
      var dLng = Math.sin(ang) * orbitM / (111320 * Math.cos(Number(lat) * Math.PI / 180));
      var url = baseUrl
        ? aerialUrlAtHalf(baseUrl, Number(lat) + dLat, Number(lng) + dLng,
            AERIAL_ZOOMS.reduce(function (a, b) { return Math.abs(b - half) < Math.abs(a - half) ? b : a; }))
        : null;
      frames.push({ url: url, half: half, t: t });
    }
    return frames;
  }
  function flyLinkHtml(addr, lat, lng, opts) {
    opts = opts || {};
    if (!opts.coordsOnly) {
      var link = freshAerialLink(lat, lng);
      if (link) {
        return '<a class="img-view-link secondary" href="' + escHtml(link.url) + '" target="_blank" rel="noopener"'
          + ' data-fly-url="' + escHtml(link.url) + '" data-fly-address="' + escHtml(addr || '') + '"'
          + ' data-fly-lat="' + escHtml(lat) + '" data-fly-lng="' + escHtml(lng) + '"'
          + ' onclick="return ccImagery.openFlyAround(this)">🎥 Fly-around</a>';
      }
    }
    var reason = opts.disabledReason || 'No exact location on file — add coordinates for the fly-around';
    return '<span class="img-view-link disabled" title="' + escHtml(reason) + '">🎥 Fly-around — no location</span>';
  }
  function openFlyAround(el) {
    try {
      var lat = el && el.getAttribute('data-fly-lat'), lng = el && el.getAttribute('data-fly-lng');
      var addr = el && el.getAttribute('data-fly-address');
      var base = el && el.getAttribute('data-fly-url');
      var frames = flyFrames(lat, lng, base);
      if (!frames.length || typeof document === 'undefined') return true;
      var old = document.getElementById('ccFlyFull'); if (old) old.remove();
      var ov = document.createElement('div'); ov.id = 'ccFlyFull';
      ov.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.94);z-index:99999;display:flex;align-items:center;justify-content:center;flex-direction:column;padding:16px';
      ov.innerHTML = (addr ? '<div style="color:#fff;font-size:16px;font-weight:800;margin-bottom:10px">📍 ' + escHtml(addr) + '</div>' : '')
        + '<div style="position:relative;width:min(94vw,960px);aspect-ratio:16/10;overflow:hidden;border-radius:14px;background:#111">'
        + '<img data-fly-img="1" alt="Aerial fly-around" style="width:100%;height:100%;object-fit:cover;display:block;transition:opacity .45s ease,transform .9s ease">'
        + '<div style="position:absolute;left:50%;top:50%;transform:translate(-50%,-100%);font-size:42px;line-height:1;text-shadow:0 1px 6px rgba(0,0,0,.9)">📍</div>'
        + '<div style="position:absolute;left:12px;bottom:12px;background:rgba(0,0,0,.65);color:#fff;border-radius:999px;padding:5px 12px;font-size:12px;font-weight:700">📍 ' + escHtml(addr || 'This property') + '</div>'
        + '</div>'
        + '<div style="color:rgba(255,255,255,.7);margin-top:10px;font-size:12px">Animated aerial fly-in — still aerial photos zooming in, not 3D video. Pin lands on this house/lot.</div>'
        + '<div style="margin-top:12px;display:flex;gap:8px">'
        + '<button type="button" data-fly-replay="1" style="padding:9px 18px;border-radius:10px;border:1px solid rgba(255,255,255,.4);background:transparent;color:#fff;font-size:13px;font-weight:800;cursor:pointer">↻ Replay</button>'
        + '<button type="button" data-fly-close="1" style="padding:9px 18px;border-radius:10px;border:1px solid rgba(255,255,255,.4);background:transparent;color:#fff;font-size:13px;font-weight:800;cursor:pointer">Close</button>'
        + '</div>';
      document.body.appendChild(ov);
      var img = ov.querySelector('[data-fly-img]');
      var timer = null, idx = 0;
      /* Dec 19 sweep: it showed the same static JPG — frames swapped
         on a timer whether or not the export had loaded (tight-box
         exports are slow/500), so nothing visibly moved. Now: real
         animation always (CSS transform orbit-in on the loaded
         aerial), and a frame only swaps in after it has LOADED. */
      var loaded = {};
      frames.forEach(function (f, i) {
        var pre = new Image();
        pre.onload = function () { loaded[i] = f.url; };
        pre.src = f.url;
      });
      function play() {
        idx = 0; if (timer) clearInterval(timer);
        img.style.transition = 'none';
        img.style.transform = 'scale(1.02) translate(2.5%,1.5%)';
        img.style.opacity = '1';
        img.src = frames[0].url;
        /* Force reflow so the transition below actually animates. */
        void img.offsetWidth;
        img.style.transition = 'transform 9.5s ease-in-out, opacity .45s ease';
        img.style.transform = 'scale(1.85) translate(-1.5%,-1%)';
        timer = setInterval(function () {
          idx++;
          if (idx >= frames.length) { clearInterval(timer); timer = null; return; }
          if (loaded[idx] && img.src !== loaded[idx]) img.src = loaded[idx];
        }, 620);
      }
      play();
      ov.addEventListener('click', function (ev) {
        var t = ev.target;
        if (t && t.getAttribute && t.getAttribute('data-fly-replay')) { play(); return; }
        if (t === ov || (t && t.getAttribute && t.getAttribute('data-fly-close'))) {
          if (timer) clearInterval(timer);
          ov.remove();
        }
      });
      return false;
    } catch (e) { return true; }
  }

  /* ---------------- Google Earth — backup link-out ONLY --------------- */
  /* Dec 5, 2026 (Troy): Earth returns to the Command Center ONLY as
     a backup link-out — never an embed, never a Street View URL.
     Same pin URL as the deleted Earth module: the pin lives
     in the /search/ segment (query IS the coordinate pair, so the pin
     lands on the property's own coords); the camera segment keeps
     the tight 55d/50y framing. Address-search is the fallback for
     address-only records; '' when unbuildable. Coords present but
     outside US bounds -> '' (untrusted location — same John Smith
     guard as the aerial link; never fall back to an address search
     off bad coords). */
  function earthViewUrl(addr, lat, lng) {
    if (hasCoords(lat, lng)) {
      if (!isUSCoords(lat, lng)) return '';
      return 'https://earth.google.com/web/search/' + Number(lat) + ',' + Number(lng)
        + '/@' + Number(lat) + ',' + Number(lng) + ',80a,55d,50y,0h,60t,0r';
    }
    var a = String(addr || '').trim();
    if (!a) return '';
    return 'https://earth.google.com/web/search/' + encodeURIComponent(a);
  }
  /* Live link "🌐 Google Earth 3D ↗ (backup)" or the disabled span.
     opts.coordsOnly (ZIP centroid) refuses the link even when coords
     exist — a centroid's lat/lng is NOT the house. opts
     .allowAddressFallback === false (property detail view, item 17)
     refuses the address-search fallback too — a matched record
     without coords gets disabled, never a geocoder guess. */
  function earthLinkHtml(addr, lat, lng, opts) {
    opts = opts || {};
    if (opts.coordsOnly) {
      var reasonC = opts.disabledReason || 'Plotted at ZIP centroid — no exact location';
      return '<span class="img-view-link disabled" title="' + escHtml(reasonC) + '">🌐 Google Earth 3D — no location</span>';
    }
    if (opts.allowAddressFallback === false && !hasCoords(lat, lng)) {
      var reasonA = opts.disabledReason || 'No location on file for this property — add coordinates to open Google Earth';
      return '<span class="img-view-link disabled" title="' + escHtml(reasonA) + '">🌐 Google Earth 3D — no location</span>';
    }
    var u = earthViewUrl(addr, lat, lng);
    if (u) {
      return '<a class="img-view-link secondary" href="' + escHtml(u) + '" target="_blank" rel="noopener">🌐 Google Earth 3D ↗ (backup)</a>';
    }
    var reason = opts.disabledReason || 'No location on file for this property — add an address or coordinates to open Google Earth';
    return '<span class="img-view-link disabled" title="' + escHtml(reason) + '">🌐 Google Earth 3D — no location</span>';
  }


  /* ---------------- LiDAR hillshade (Dec 10, 2026 — Troy) ------------- */
  /* Free bare-earth LiDAR DEM hillshade, wired like Google Earth:
     button on the property, click opens in-page centered on the
     house/lot, red pin + address, zoomable. Coverage verified live
     Dec 10: Indiana GIO 2016-2020 QL2 DEM (IN), NC OneMap statewide
     LiDAR DEM03 hillshade (NC), USGS 3DEP 1m DEM everywhere else in
     the US (nationwide — new markets inherit it). Bare-earth only:
     terrain shape, NOT roof/interior condition, no tarps/canopy.
     3DEP export is slow/flaky (504s Dec 10 at 140m/800px; 280m and
     smaller sizes returned 200) — fetch on click only, retry once,
     then a clear retry state, never a broken image. */
  var LIDAR_ZOOMS = [560, 280, 140, 70]; /* half-box meters, out -> in */
  var LIDAR_SIZES = { 560: '800,500', 280: '800,500', 140: '512,320', 70: '384,240' };
  function lidarRoute(lat, lng) {
    if (!hasCoords(lat, lng) || !isUSCoords(lat, lng)) return null;
    if (inBbox(lat, lng, [37.7, -88.1, 41.8, -84.8])) {
      return { id: 'indiana-dem', label: 'Indiana 2016–2020 QL2 LiDAR DEM',
        base: 'https://di-ingov.img.arcgis.com/arcgis/rest/services/DynamicWebMercator/Indiana_2016_2020_DEM/ImageServer/exportImage',
        hillshadeRule: true };
    }
    if (inBbox(lat, lng, [33.8, -84.4, 36.6, -75.4])) {
      return { id: 'nc-dem03', label: 'NC OneMap statewide LiDAR DEM',
        base: 'https://services.nconemap.gov/secure/rest/services/Elevation/DEM03_hillshade/ImageServer/exportImage',
        hillshadeRule: false };
    }
    return { id: 'usgs-3dep', label: 'USGS 3DEP DEM',
      base: 'https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer/exportImage',
      hillshadeRule: true };
  }
  function lidarUrl(lat, lng, halfMeters) {
    var route = lidarRoute(lat, lng);
    if (!route) return null;
    var half = LIDAR_ZOOMS.indexOf(Number(halfMeters)) >= 0 ? Number(halfMeters) : 280;
    var url = route.base + '?bbox=' + bboxAround(lat, lng, half)
      + '&bboxSR=3857&imageSR=3857&size=' + LIDAR_SIZES[half] + '&format=jpg&f=image';
    if (route.hillshadeRule) url += '&renderingRule=' + encodeURIComponent('{"rasterFunction":"Hillshade"}');
    return { url: url, label: route.label, source: route.id, halfMeters: half };
  }
  /* Next half-box when zooming: dir +1 = in (smaller box), -1 = out.
     Clamped at both ends; unknown current -> default 280. */
  function lidarZoomHalf(current, dir) {
    var i = LIDAR_ZOOMS.indexOf(Number(current));
    if (i < 0) i = 1;
    i = Math.max(0, Math.min(LIDAR_ZOOMS.length - 1, i + (Number(dir) > 0 ? 1 : -1)));
    return LIDAR_ZOOMS[i];
  }
  function lidarErrorHtml(addr) {
    return '<div data-lidar-error="1" style="color:#fff;text-align:center;max-width:520px;padding:24px">'
      + '<div style="font-size:16px;font-weight:700;margin-bottom:8px">LiDAR view didn\'t load for this property</div>'
      + '<div style="color:rgba(255,255,255,.75);font-size:13px;line-height:1.5">The county is covered — the free map service timed out. '
      + 'Retry, or use Fresh aerial / Google Earth for this house.</div></div>';
  }
  /* Live "⛰️ LiDAR" button or disabled span. Coords-only like the
     aerial: ZIP centroid / no coords / non-US -> disabled with reason,
     never a pin on the wrong place. Address is never geocoded. */

  /* Trulia (Dec 11, 2026 — Troy likes Trulia view; Dec 19 no-slip fix).
     Live click-test Dec 19: /for_sale/<zip>_zip/<street-slug>/ DROPS the
     address and lands on a generic ZIP page (3638 Hillside -> 46218,
     200 homes). Trulia has NO deterministic address URL: house pages are
     /home/<slug>-<zpid> and need the ID, so only the server resolver
     (gemini-comps mode:'trulia', slug+body verified) may produce a link.
     Until it verifies a house page, render an honest DISABLED chip with
     no href — never a generic search/homepage landing. applyTruliaHouseUrl
     (index.html) upgrades [data-trulia-addr] chips in place. */
  function truliaUrl(addr) { return ''; }
  function truliaLinkHtml(addr, lat, lng, opts) {
    if (!String(addr || '').trim()) return '';
    return '<a class="img-view-link secondary disabled" data-trulia-addr="' + escHtml(addr)
      + '" aria-disabled="true" title="No verified Trulia house page for this address yet">🏠 Trulia — no house page found</a>';
  }
  function lidarLinkHtml(addr, lat, lng, opts) {
    opts = opts || {};
    if (!opts.coordsOnly) {
      var link = lidarUrl(lat, lng, 280);
      if (link) {
        return '<a class="img-view-link secondary" href="' + escHtml(link.url) + '" target="_blank" rel="noopener"'
          + ' data-lidar-lat="' + escHtml(lat) + '" data-lidar-lng="' + escHtml(lng) + '"'
          + ' data-lidar-address="' + escHtml(addr || '') + '" data-lidar-half="280"'
          + ' onclick="return ccImagery.openLidar(this)">⛰️ LiDAR</a>';
      }
    }
    var reason = opts.disabledReason || 'No exact location on file — add coordinates to open LiDAR';
    return '<span class="img-view-link disabled" title="' + escHtml(reason) + '">⛰️ LiDAR — no location</span>';
  }
  /* Structures view (Dec 19, 2026 — Troy: LiDAR must show structures,
     not bare-earth hillshade). No free DSM/first-return ImageServer
     exists for IN/NC/US (probed Dec 19: Indiana elevation services are
     bare-earth DEM only), so structures = free aerial (county spring
     flight where verified, else Esri) + verified parcel-line overlay
     (Marion) at the same bbox, pin centered. Terrain hillshade stays
     as the toggle, honestly labeled. Square frame so aerial and
     parcel overlay register exactly. */
  function structuresView(lat, lng, half) {
    if (!hasCoords(lat, lng) || !isUSCoords(lat, lng)) return null;
    var h = LIDAR_ZOOMS.indexOf(Number(half)) >= 0 ? Number(half) : 140;
    var bbox = bboxAround(lat, lng, h);
    var aerial, label, source;
    if (inBbox(lat, lng, [39.63, -86.34, 39.94, -85.93])) {
      aerial = 'https://gis.indy.gov/server/rest/services/Imagery/IMAGE2026_SPRING_WebMercator/ImageServer/exportImage?bbox='
        + bbox + '&bboxSR=3857&imageSR=3857&size=900,900&format=jpg&f=image';
      label = 'Marion County aerial — spring 2026, leaves off'; source = 'marion';
    } else if (inBbox(lat, lng, [33.84, -84.32, 36.59, -75.41])) {
      aerial = 'https://services.gis.nc.gov/secure/rest/services/Imagery/Orthoimagery_Latest/ImageServer/exportImage?bbox='
        + bbox + '&bboxSR=3857&imageSR=3857&size=900,900&format=jpg&f=image';
      label = 'NC OneMap ortho — latest flight'; source = 'nc-latest';
    } else {
      /* Esri export 500s below a 280 m box (Dec 9) — clamp. */
      var eh = Math.max(h, 140);
      aerial = 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/export?bbox='
        + bboxAround(lat, lng, eh) + '&bboxSR=3857&imageSR=3857&size=900,900&format=jpg&f=image';
      label = 'Esri World Imagery aerial'; source = 'esri';
      if (eh !== h) bbox = bboxAround(lat, lng, eh);
    }
    var parcel = null;
    if (source === 'marion') {
      parcel = COUNTY_GIS[0].parcelExport + '?bbox=' + bbox
        + '&bboxSR=3857&imageSR=3857&size=900,900&format=png32&transparent=true&layers=show:10&f=image';
    }
    return { aerial: aerial, parcel: parcel, label: label, source: source, halfMeters: h };
  }
  function lidarOverlayHtml(addr, lat, lng, half, mode) {
    mode = mode === 'terrain' ? 'terrain' : 'structures';
    var h = Number(half) || (mode === 'structures' ? 140 : 280);
    var frame, caption, sub;
    if (mode === 'structures') {
      var sv = structuresView(lat, lng, h);
      if (!sv) return lidarErrorHtml(addr);
      h = sv.halfMeters;
      frame = '<img data-lidar-img="1" src="' + escHtml(sv.aerial) + '" alt="Aerial view with structures" '
        + 'onerror="ccImagery.lidarImgError(this)" '
        + 'style="width:min(94vw,76vh,900px);aspect-ratio:1;object-fit:cover;border-radius:12px;display:block;background:#222">'
        + (sv.parcel ? '<img data-parcel-overlay="1" src="' + escHtml(sv.parcel) + '" alt="" '
          + 'onerror="this.style.display=\'none\'" '
          + 'style="position:absolute;inset:0;width:100%;height:100%;border-radius:12px;pointer-events:none">' : '');
      caption = 'Structures — ' + sv.label + (sv.parcel ? ' + parcel lines' : '');
      sub = (sv.parcel ? 'Roofs + parcel boundaries. ' : 'Roofs visible; no verified parcel overlay for this county yet. ')
        + 'Pin = this property.';
    } else {
      var link = lidarUrl(lat, lng, h);
      if (!link) return lidarErrorHtml(addr);
      h = link.halfMeters;
      frame = '<img data-lidar-img="1" src="' + escHtml(link.url) + '" alt="LiDAR hillshade" '
        + 'onerror="ccImagery.lidarImgError(this)" '
        + 'style="width:min(94vw,900px);max-height:76vh;object-fit:contain;border-radius:12px;display:block;background:#222">';
      caption = 'LiDAR hillshade — ' + link.label;
      sub = 'Bare-earth LiDAR — terrain only, not condition. Pin = this property.';
    }
    var btn = 'padding:8px 16px;border-radius:8px;border:1px solid rgba(255,255,255,.4);background:transparent;color:#fff;font-size:13px;font-weight:700;cursor:pointer';
    return (addr ? '<div style="color:#fff;font-size:15px;font-weight:700;margin-bottom:10px">📍 ' + escHtml(addr) + '</div>' : '')
      + '<div style="position:relative;max-width:94vw" data-lidar-frame="1" data-lidar-mode="' + mode + '">'
      + frame
      + '<div style="position:absolute;left:50%;top:50%;transform:translate(-50%,-100%);font-size:34px;line-height:1;text-shadow:0 1px 4px rgba(0,0,0,.8);pointer-events:none">📍</div>'
      + '</div>'
      + '<div style="color:#fff;margin-top:10px;font-size:13px;font-weight:700">' + escHtml(caption) + '</div>'
      + '<div style="color:rgba(255,255,255,.65);margin-top:4px;font-size:12px">' + escHtml(sub) + '</div>'
      + '<div style="margin-top:12px;display:flex;gap:8px;align-items:center;flex-wrap:wrap;justify-content:center">'
      + '<button type="button" data-lidar-mode-btn="structures" onclick="event.stopPropagation();return ccImagery.lidarMode(this,\'structures\')" style="' + btn + (mode === 'structures' ? ';background:rgba(255,255,255,.25)' : '') + '">🏠 Structures</button>'
      + '<button type="button" data-lidar-mode-btn="terrain" onclick="event.stopPropagation();return ccImagery.lidarMode(this,\'terrain\')" style="' + btn + (mode === 'terrain' ? ';background:rgba(255,255,255,.25)' : '') + '">⛰️ Terrain (LiDAR)</button>'
      + '<button type="button" data-lidar-zoom="-1" onclick="event.stopPropagation();return ccImagery.lidarZoom(this,-1)" style="' + btn + ';font-size:16px">−</button>'
      + '<span data-lidar-half-label="1" style="color:rgba(255,255,255,.75);font-size:12px">' + h + ' m view</span>'
      + '<button type="button" data-lidar-zoom="1" onclick="event.stopPropagation();return ccImagery.lidarZoom(this,1)" style="' + btn + ';font-size:16px">+</button>'
      + '<button type="button" data-lidar-close="1" style="' + btn + '">Close</button>'
      + '</div>';
  }
  function openLidar(el) {
    try {
      var lat = el && el.getAttribute('data-lidar-lat');
      var lng = el && el.getAttribute('data-lidar-lng');
      var addr = el && el.getAttribute('data-lidar-address');
      if (!structuresView(lat, lng, 140) || typeof document === 'undefined') return true;
      var old = document.getElementById('ccLidarFull');
      if (old) old.remove();
      var ov = document.createElement('div');
      ov.id = 'ccLidarFull';
      ov.setAttribute('data-lidar-lat', lat);
      ov.setAttribute('data-lidar-lng', lng);
      ov.setAttribute('data-lidar-address', addr || '');
      ov.setAttribute('data-lidar-half', '140');
      ov.setAttribute('data-lidar-mode', 'structures');
      ov.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.92);z-index:99999;display:flex;align-items:center;justify-content:center;flex-direction:column;padding:16px;overflow:auto';
      ov.innerHTML = lidarOverlayHtml(addr, lat, lng, 140, 'structures');
      ov.addEventListener('click', function (ev) {
        if (ev.target === ov || (ev.target && ev.target.getAttribute && ev.target.getAttribute('data-lidar-close'))) ov.remove();
      });
      document.body.appendChild(ov);
      return false;
    } catch (e) { return true; }
  }
  function lidarMode(btn, mode) {
    try {
      var ov = document.getElementById('ccLidarFull');
      if (!ov) return false;
      mode = mode === 'terrain' ? 'terrain' : 'structures';
      ov.setAttribute('data-lidar-mode', mode);
      ov.innerHTML = lidarOverlayHtml(ov.getAttribute('data-lidar-address'),
        ov.getAttribute('data-lidar-lat'), ov.getAttribute('data-lidar-lng'),
        ov.getAttribute('data-lidar-half'), mode);
      return false;
    } catch (e) { return false; }
  }
  function lidarZoom(btn, dir) {
    try {
      var ov = document.getElementById('ccLidarFull');
      if (!ov) return false;
      var lat = ov.getAttribute('data-lidar-lat'), lng = ov.getAttribute('data-lidar-lng');
      var addr = ov.getAttribute('data-lidar-address');
      var half = lidarZoomHalf(ov.getAttribute('data-lidar-half'), dir);
      ov.setAttribute('data-lidar-half', String(half));
      ov.innerHTML = lidarOverlayHtml(addr, lat, lng, half, ov.getAttribute('data-lidar-mode'));
      return false;
    } catch (e) { return false; }
  }
  /* Image failed (3DEP 504 etc.): retry the export once with a cache
     buster; second failure swaps in the clear retry state with a
     Retry button — never a broken-image icon. */
  function lidarImgError(img) {
    try {
      if (!img) return;
      if (!img.getAttribute('data-lidar-retried')) {
        img.setAttribute('data-lidar-retried', '1');
        img.src = img.src + (img.src.indexOf('?') >= 0 ? '&' : '?') + '_retry=' + Date.now();
        return;
      }
      var ov = document.getElementById('ccLidarFull');
      if (!ov) { img.style.display = 'none'; return; }
      var addr = ov.getAttribute('data-lidar-address');
      ov.innerHTML = (addr ? '<div style="color:#fff;font-size:15px;font-weight:700;margin-bottom:10px">📍 ' + escHtml(addr) + '</div>' : '')
        + lidarErrorHtml(addr)
        + '<div style="margin-top:12px;display:flex;gap:8px">'
        + '<button type="button" data-lidar-retry="1" onclick="event.stopPropagation();return ccImagery.lidarRetry(this)" style="padding:8px 16px;border-radius:8px;border:1px solid rgba(255,255,255,.4);background:transparent;color:#fff;font-size:13px;font-weight:700;cursor:pointer">Retry</button>'
        + '<button type="button" data-lidar-close="1" style="padding:8px 16px;border-radius:8px;border:1px solid rgba(255,255,255,.4);background:transparent;color:#fff;font-size:13px;font-weight:700;cursor:pointer">Close</button>'
        + '</div>';
    } catch (e) { if (img) img.style.display = 'none'; }
  }
  function lidarRetry(btn) {
    try {
      var ov = document.getElementById('ccLidarFull');
      if (!ov) return false;
      ov.innerHTML = lidarOverlayHtml(ov.getAttribute('data-lidar-address'),
        ov.getAttribute('data-lidar-lat'), ov.getAttribute('data-lidar-lng'),
        ov.getAttribute('data-lidar-half'), ov.getAttribute('data-lidar-mode'));
      return false;
    } catch (e) { return false; }
  }

  /* ---------------- county GIS link-outs ------------------------------ */
  /* The county viewer covering this point, or null. Link-out only —
     no county viewer has a documented embed / redistribution right. */
  function countyGisLink(lat, lng, address) {
    if (!hasCoords(lat, lng) || !isUSCoords(lat, lng)) return null;
    for (var i = 0; i < COUNTY_GIS.length; i++) {
      var g = COUNTY_GIS[i];
      if (inBbox(lat, lng, g.bbox)) {
        /* MapIndy is an Esri Web AppBuilder app; ?find= is its documented
           address-search parameter. It is the SECONDARY link only — the
           primary click opens the in-CC parcel view, which is verified
           to land on the parcel. No address -> viewer root. */
        var find = address ? g.viewer + '?find=' + encodeURIComponent(address) : g.viewer;
        return { url: find, label: g.name, county: g.id, inCc: true };
      }
    }
    return null;
  }
  /* Marion: in-CC parcel modal (aerial + parcel lines + parcel record
     fetched by point). opts.coordsOnly (ZIP centroid) renders ''.
     opts.address feeds the MapIndy ?find= secondary link. */
  function countyGisLinkHtml(lat, lng, opts) {
    opts = opts || {};
    if (opts.coordsOnly) return '';
    var link = countyGisLink(lat, lng, opts.address);
    if (!link) return '';
    return '<a class="img-view-link secondary" href="' + escHtml(link.url) + '" target="_blank" rel="noopener"'
      + ' data-gis-lat="' + escHtml(lat) + '" data-gis-lng="' + escHtml(lng) + '"'
      + ' data-gis-address="' + escHtml(opts.address || '') + '"'
      + ' onclick="return ccImagery.openCountyGis(this)">🏛️ ' + escHtml(link.label) + '</a>';
  }
  function countyGisOverlayHtml(addr, lat, lng, half) {
    var sv = structuresView(lat, lng, half || 140);
    if (!sv) return lidarErrorHtml(addr);
    var find = addr ? COUNTY_GIS[0].viewer + '?find=' + encodeURIComponent(addr) : COUNTY_GIS[0].viewer;
    var btn = 'padding:8px 16px;border-radius:8px;border:1px solid rgba(255,255,255,.4);background:transparent;color:#fff;font-size:13px;font-weight:700;cursor:pointer';
    return (addr ? '<div style="color:#fff;font-size:15px;font-weight:700;margin-bottom:10px">📍 ' + escHtml(addr) + '</div>' : '')
      + '<div style="position:relative;max-width:94vw" data-gis-frame="1">'
      + '<img data-gis-img="1" src="' + escHtml(sv.aerial) + '" alt="County aerial with parcel lines" '
      + 'onerror="ccImagery.lidarImgError(this)" '
      + 'style="width:min(94vw,72vh,900px);aspect-ratio:1;object-fit:cover;border-radius:12px;display:block;background:#222">'
      + (sv.parcel ? '<img data-parcel-overlay="1" src="' + escHtml(sv.parcel) + '" alt="" '
        + 'onerror="this.style.display=\'none\'" '
        + 'style="position:absolute;inset:0;width:100%;height:100%;border-radius:12px;pointer-events:none">' : '')
      + '<div style="position:absolute;left:50%;top:50%;transform:translate(-50%,-100%);font-size:34px;line-height:1;text-shadow:0 1px 4px rgba(0,0,0,.8);pointer-events:none">📍</div>'
      + '</div>'
      + '<div data-gis-parcel-info="1" style="color:#fff;margin-top:10px;font-size:13px;font-weight:700;text-align:center">Marion County parcel — loading record…</div>'
      + '<div style="color:rgba(255,255,255,.65);margin-top:4px;font-size:12px;text-align:center">County aerial (spring 2026) + parcel lines, Marion County GIS. Pin = this property.</div>'
      + '<div style="margin-top:12px;display:flex;gap:8px;align-items:center;flex-wrap:wrap;justify-content:center">'
      + '<button type="button" data-gis-zoom="-1" onclick="event.stopPropagation();return ccImagery.countyGisZoom(this,-1)" style="' + btn + ';font-size:16px">−</button>'
      + '<span data-gis-half-label="1" style="color:rgba(255,255,255,.75);font-size:12px">' + sv.halfMeters + ' m view</span>'
      + '<button type="button" data-gis-zoom="1" onclick="event.stopPropagation();return ccImagery.countyGisZoom(this,1)" style="' + btn + ';font-size:16px">+</button>'
      + '<a href="' + escHtml(find) + '" target="_blank" rel="noopener" style="' + btn + ';text-decoration:none">Open in MapIndy ↗</a>'
      + '<button type="button" data-gis-close="1" style="' + btn + '">Close</button>'
      + '</div>';
  }
  function openCountyGis(el) {
    try {
      var lat = el && el.getAttribute('data-gis-lat');
      var lng = el && el.getAttribute('data-gis-lng');
      var addr = el && el.getAttribute('data-gis-address');
      if (!countyGisLink(lat, lng, addr) || typeof document === 'undefined') return true;
      var old = document.getElementById('ccCountyGisFull');
      if (old) old.remove();
      var ov = document.createElement('div');
      ov.id = 'ccCountyGisFull';
      ov.setAttribute('data-gis-lat', lat);
      ov.setAttribute('data-gis-lng', lng);
      ov.setAttribute('data-gis-address', addr || '');
      ov.setAttribute('data-gis-half', '140');
      ov.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.92);z-index:99999;display:flex;align-items:center;justify-content:center;flex-direction:column;padding:16px;overflow:auto';
      ov.innerHTML = countyGisOverlayHtml(addr, lat, lng, 140);
      ov.addEventListener('click', function (ev) {
        if (ev.target === ov || (ev.target && ev.target.getAttribute && ev.target.getAttribute('data-gis-close'))) ov.remove();
      });
      document.body.appendChild(ov);
      fetchParcelInfo(ov, lat, lng);
      return false;
    } catch (e) { return true; }
  }
  /* Parcel record by point (CORS-open county service, verified Dec 19).
     Failure is honest text, never a guessed parcel. */
  function fetchParcelInfo(ov, lat, lng) {
    try {
      var url = COUNTY_GIS[0].parcelQuery + '?geometry=' + encodeURIComponent(lng + ',' + lat)
        + '&geometryType=esriGeometryPoint&inSR=4326&spatialRel=esriSpatialRelIntersects'
        + '&outFields=STATEPARCELNUMBER,STNUMBER,FULL_STNAME,FULLOWNERNAME&returnGeometry=false&f=json';
      fetch(url).then(function (r) { return r.ok ? r.json() : null; }).then(function (d) {
        var info = ov.querySelector('[data-gis-parcel-info]');
        if (!info) return;
        var f = d && d.features && d.features[0] && d.features[0].attributes;
        if (!f) { info.textContent = 'Marion County parcel — no parcel record at this pin'; return; }
        info.textContent = 'Parcel ' + (f.STATEPARCELNUMBER || '—')
          + ' · ' + ((f.STNUMBER || '') + ' ' + (f.FULL_STNAME || '')).trim()
          + (f.FULLOWNERNAME ? ' · ' + String(f.FULLOWNERNAME).replace(/[,\s]+$/, '') : '');
      }).catch(function () {
        var info = ov.querySelector('[data-gis-parcel-info]');
        if (info) info.textContent = 'Marion County parcel — record didn\'t load, parcel lines still shown';
      });
    } catch (e) { /* honest loading text stays */ }
  }
  function countyGisZoom(btn, dir) {
    try {
      var ov = document.getElementById('ccCountyGisFull');
      if (!ov) return false;
      var half = lidarZoomHalf(ov.getAttribute('data-gis-half'), dir);
      ov.setAttribute('data-gis-half', String(half));
      var lat = ov.getAttribute('data-gis-lat'), lng = ov.getAttribute('data-gis-lng');
      ov.innerHTML = countyGisOverlayHtml(ov.getAttribute('data-gis-address'), lat, lng, half);
      fetchParcelInfo(ov, lat, lng);
      return false;
    } catch (e) { return false; }
  }

  /* ---------------- street ladder: Mapillary -> KartaView ------------- */
  /* Thresholds (research §1–§2, confirmed Dec 5, 2026): Mapillary
     ≤50 m on the house's own street; KartaView ≤150 m AND shot 2019
     or later. Neither API returns a street NAME, so the "own street"
     preference is approximated by proximity + pano preference — the
     nearest image is the best proxy for the house's own street, and
     is_pano images are preferred because a 360° frame can be turned
     to face the house. The bearing from the camera to the house is
     computed for every accepted image so the viewer can be aimed at
     the house (research §9). Coverage is patchy — 1 of 6 test
     streets on-street — so the nearest REJECTED photo is always
     reported too (see nearest), for the honest empty state. */
  function mapillaryToken() {
    if (typeof window !== 'undefined' && window.MAPILLARY_TOKEN) return String(window.MAPILLARY_TOKEN);
    return '';
  }
  /* 'ready' when a token is set, 'no-token' otherwise. NO token
     exists yet: Troy registers one free at
     mapillary.com/dashboard/developers (create account -> developer
     dashboard -> register app -> client token) and sets
     window.MAPILLARY_TOKEN before the dashboard loads. Never
     register / sign up from here, never invent or hardcode a token. */
  function mapillaryStatus() { return mapillaryToken() ? 'ready' : 'no-token'; }
  var _streetCache = {};
  /* Mapillary nearest-image search. Returns {items, nearest} where
     items are accepted photos and nearest is the closest image found
     even when rejected (or null). Skipped cleanly when no token. */
  function mapillarySearch(lat, lng, token, fetchFn) {
    var url = 'https://graph.mapillary.com/images?lat=' + Number(lat) + '&lng=' + Number(lng)
      + '&fields=id,captured_at,computed_geometry,compass_angle,is_pano,thumb_1024_url'
      + '&access_token=' + encodeURIComponent(token);
    return fetchFn(url).then(function (r) { return r.ok ? r.json() : null; }).then(function (data) {
      var rows = (data && data.data) || [];
      var items = [], nearest = null;
      rows.forEach(function (row) {
        if (!row || !row.computed_geometry || !row.computed_geometry.coordinates) return;
        var clng = Number(row.computed_geometry.coordinates[0]);
        var clat = Number(row.computed_geometry.coordinates[1]);
        if (!isFinite(clat) || !isFinite(clng)) return;
        var d = haversineM(lat, lng, clat, clng);
        var brg = bearingDeg(clat, clng, lat, lng);
        var cand = {
          src: row.thumb_1024_url || null,
          label: 'Street photo — Mapillary',
          source: 'mapillary',
          capturedAt: row.captured_at || null,
          distanceM: Math.round(d),
          street: null,
          bearing: Math.round(brg),
          compassAngle: (row.compass_angle != null) ? Number(row.compass_angle) : null,
          isPano: !!row.is_pano,
          view: streetViewKind(row.compass_angle, brg),
          viewerUrl: row.id ? 'https://www.mapillary.com/app/?pKey=' + encodeURIComponent(row.id) : null
        };
        if (!cand.src) return; /* no image URL -> not usable, not nearest either */
        if (!nearest || d < nearest._d) nearest = { _d: d, nearestM: Math.round(d), nearestStreet: null, nearestDate: formatPhotoDate(cand.capturedAt), nearestSource: 'mapillary' };
        if (d <= 50) items.push(cand);
      });
      /* Pano first, then nearest — a 360° frame can be turned to
         face the house; a flat frame only shows its own heading. */
      items.sort(function (a, b) { return (a.isPano === b.isPano ? a.distanceM - b.distanceM : (a.isPano ? -1 : 1)); });
      return { items: items.slice(0, 3), nearest: nearest };
    }).catch(function () { return { items: [], nearest: null }; });
  }
  /* KartaView photo search (no key, 100 req/hr anonymous).
     Image URL: imageProcUrl — the CDN-processed photo, VERIFIED
     LIVE Dec 5, 2026 (306 Tyson St fixture: 3840x2160 JPEG, real
     bytes). The raw storage13 fileurl was NOT reachable from this
     VM, so it is never used. shotDate is 'YYYY-MM-DD HH:MM:SS'. */
  function kartaviewSearch(lat, lng, fetchFn) {
    var url = 'https://api.kartaview.org/2.0/photo/?lat=' + Number(lat) + '&lng=' + Number(lng) + '&radius=500';
    return fetchFn(url).then(function (r) { return r.ok ? r.json() : null; }).then(function (data) {
      var rows = (data && data.result && data.result.data) || [];
      var items = [], nearest = null;
      rows.forEach(function (row) {
        if (!row || row.lat == null || row.lng == null) return;
        var clat = Number(row.lat), clng = Number(row.lng);
        if (!isFinite(clat) || !isFinite(clng)) return;
        var d = haversineM(lat, lng, clat, clng);
        var shot = row.shotDate ? String(row.shotDate).slice(0, 10) : null;
        var brg = bearingDeg(clat, clng, lat, lng);
        var cand = {
          src: row.imageProcUrl || null,
          label: 'Street photo — KartaView',
          source: 'kartaview',
          capturedAt: shot,
          distanceM: Math.round(d),
          street: null,
          bearing: Math.round(brg),
          compassAngle: (row.heading != null) ? Number(row.heading) : null,
          isPano: false,
          view: streetViewKind(row.heading, brg),
          viewerUrl: row.sequenceId ? 'https://kartaview.org/map/' + encodeURIComponent(row.sequenceId) : null
        };
        if (!cand.src) return;
        if (!nearest || d < nearest._d) nearest = { _d: d, nearestM: Math.round(d), nearestStreet: null, nearestDate: formatPhotoDate(cand.capturedAt), nearestSource: 'kartaview' };
        /* Accept only ≤150 m AND shot 2019 or later — most KartaView
           hits are 2016–2019 and 120–260 m away, so most fail this. */
        if (d <= 150 && shot && shot >= '2019-01-01') items.push(cand);
      });
      items.sort(function (a, b) { return a.distanceM - b.distanceM; });
      return { items: items.slice(0, 3), nearest: nearest };
    }).catch(function () { return { items: [], nearest: null }; });
  }
  /* The street ladder. Cached per coords (rounded to 5dp, ~1 m).
     Returns Promise<{photos, nearest, mapillary}> where photos are
     the accepted street photos (Mapillary first, then KartaView),
     nearest is the closest photo found by EITHER source even when
     rejected ({nearestM, nearestStreet, nearestDate, nearestSource}
     or null), and mapillary is 'ready' | 'no-token' | 'error'.
     Fail-closed: no coords / non-US coords / no fetch / any error
     -> {photos: [], nearest: null}. Never throws. */
  function streetPhotos(lat, lng, fetchImpl) {
    var empty = { photos: [], nearest: null, mapillary: mapillaryStatus() };
    if (!hasCoords(lat, lng) || !isUSCoords(lat, lng)) return Promise.resolve(empty);
    var key = Number(lat).toFixed(5) + ',' + Number(lng).toFixed(5);
    if (_streetCache[key]) return _streetCache[key];
    var fetchFn = fetchImpl || (typeof fetch !== 'undefined' ? fetch : null);
    if (!fetchFn) return Promise.resolve(empty);
    var token = mapillaryToken();
    var jobs = [];
    jobs.push(token ? mapillarySearch(lat, lng, token, fetchFn) : Promise.resolve({ items: [], nearest: null }));
    jobs.push(kartaviewSearch(lat, lng, fetchFn));
    var p = Promise.all(jobs).then(function (parts) {
      var m = parts[0], k = parts[1];
      var nearest = null;
      [m.nearest, k.nearest].forEach(function (n) {
        if (n && (!nearest || n._d < nearest._d)) nearest = n;
      });
      if (nearest) delete nearest._d;
      return {
        photos: m.items.concat(k.items),
        nearest: nearest,
        mapillary: token ? 'ready' : 'no-token'
      };
    }).catch(function () { return empty; });
    _streetCache[key] = p;
    return p;
  }
  /* Honest empty state — never a blank, never a substitute photo.
     Names the nearest rejected photo (distance + road + date) when
     one exists within 500 m, so Troy knows how far off the coverage
     is instead of seeing nothing. */
  function streetEmptyHtml(nearest) {
    if (!nearest) return 'No street photo found near this address.';
    var src = sourceName(nearest.nearestSource);
    var road = nearest.nearestStreet ? ' on ' + nearest.nearestStreet : ' on a nearby road';
    var date = nearest.nearestDate ? ', ' + nearest.nearestDate : '';
    return 'No street photo — nearest ' + src + ' is ' + nearest.nearestM + ' m away' + road + date + '.';
  }
  /* Placeholder slot for a pin popup. watchPopups() fills it when
     the popup opens; until then it reads as "checking" — never a
     broken img. Carries the coords so the fill can run the ladder. */
  function streetPhotosSlotHtml(address, lat, lng, gid) {
    return '<div data-cc-street-photos data-address="' + escHtml(address || '') + '" data-lat="' + escHtml(lat) + '" data-lng="' + escHtml(lng) + '" data-gid="' + escHtml(gid || '') + '" '
      + 'style="font-size:12px;color:var(--muted);margin-top:6px">🛣️ Checking for street photos…</div>';
  }

  /* ---------------- Leaflet basemap switcher ---------------------------- */
  function leafletTile(kind) {
    if (typeof L === 'undefined' || !L.tileLayer) return null;
    var t = TILES[kind];
    if (!t) return null;
    /* maxNativeZoom caps the zoom the service actually serves
       (NAIP: 16 — beyond it Leaflet upscales the z16 tiles instead
       of requesting 404s). */
    return L.tileLayer(t.url, { attribution: t.attribution, maxZoom: t.maxZoom, maxNativeZoom: t.maxNativeZoom || t.maxZoom });
  }
  function kindOfTileUrl(url) {
    if (!url) return null;
    if (String(url).indexOf('server.arcgisonline.com') >= 0) return 'satellite';
    if (String(url).indexOf('maps.ohio.gov') >= 0) return 'osip';
    if (String(url).indexOf('basemap.nationalmap.gov') >= 0) return 'naip';
    if (String(url).indexOf('tile.openstreetmap.org') >= 0) return 'street';
    return null;
  }
  /* Adds a Street / Satellite / NAIP (+ OSIP over Ohio) layers
     control to a Leaflet map. Idempotent: a second call on the same
     map returns the existing switcher instead of stacking controls
     (render functions re-run on every comps load). The map remembers
     Troy's choice in map._ccImagery.kind so re-renders restore it
     via applyBaseKind(). */
  function addBasemapSwitcher(map, tileLayer, opts) {
    if (!map || typeof L === 'undefined' || !L.control || !L.control.layers) return null;
    opts = opts || {};
    if (map._ccImagery && map._ccImagery.control) return map._ccImagery;
    var currentKind = (tileLayer && tileLayer._url) ? kindOfTileUrl(tileLayer._url) : null;
    var defKind = opts.defaultKind || currentKind || 'street';
    var baseMaps = {};
    var layers = {};
    var baseLabels = { street: 'Street map', satellite: 'Satellite (current aerial)', naip: 'Aerial (NAIP, public domain)' };
    ['street', 'satellite', 'naip'].forEach(function (kind) {
      if (kind === currentKind && tileLayer) { layers[kind] = tileLayer; }
      else { layers[kind] = leafletTile(kind); }
      if (layers[kind]) baseMaps[baseLabels[kind]] = layers[kind];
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
     no-ops when the map has no popups or the popup has no slots.
     Street slots (data-cc-street-photos) fill FIRST, in DOM order,
     before seller slots: street photos splice into the gallery right
     after the provider photo (ahead of the aerial), and the seller
     thumbnails appended after them need the post-splice indices.
     Slots are processed SEQUENTIALLY (awaited in order) so a slow
     street fetch cannot let a seller fill land first with stale
     indices. When a street photo lands at gallery index 0 (no
     provider photo), the popup's main image + caption swap to it —
     the street photo is ahead of the aerial, so it is what Troy sees
     first. */
  function watchPopups(map) {
    if (!map || typeof map.on !== 'function') return;
    if (map._ccImageryPopupsWatched) return;
    map._ccImageryPopupsWatched = true;
    map.on('popupopen', function (e) {
      var el = e && e.popup && e.popup.getElement ? e.popup.getElement() : null;
      if (!el || typeof el.querySelectorAll !== 'function') return;
      var slots = el.querySelectorAll('[data-cc-seller-photos], [data-cc-street-photos]');
      var list = Array.prototype.slice.call(slots);
      var chain = Promise.resolve();
      list.forEach(function (slot) {
        chain = chain.then(function () {
          if (slot.getAttribute('data-cc-filled')) return;
          slot.setAttribute('data-cc-filled', '1');
          /* Street slots carry data-lat; seller slots do not — that
             is the discriminator (a bare data-cc-street-photos
             attribute reads as '' via getAttribute, so it cannot
             be tested for presence alone). */
          if (slot.getAttribute('data-lat') != null && slot.getAttribute('data-lat') !== '') return fillStreetSlot(slot, el);
          return fillSellerSlot(slot, el);
        });
      });
      chain.catch(function () { /* never break a popup over a photo fill */ });
    });
  }
  function fillStreetSlot(slot, el) {
    var addr = slot.getAttribute('data-address') || '';
    var gid = slot.getAttribute('data-gid') || '';
    var lat = parseFloat(slot.getAttribute('data-lat'));
    var lng = parseFloat(slot.getAttribute('data-lng'));
    return streetPhotos(lat, lng).then(function (res) {
      if (!res.photos.length) {
        slot.textContent = '🛣️ ' + streetEmptyHtml(res.nearest);
        return;
      }
      var gallery = (typeof window !== 'undefined' && window._compGalleries && gid) ? window._compGalleries[gid] : null;
      var insertIdx = 0;
      if (gallery) {
        insertIdx = (gallery[0] && gallery[0].source === 'provider') ? 1 : 0;
        for (var i = res.photos.length - 1; i >= 0; i--) gallery.splice(insertIdx, 0, res.photos[i]);
      }
      var html = '<div style="font-size:12px;color:var(--muted);margin-top:4px">🛣️ Street photo' + (res.photos.length === 1 ? '' : 's') + ' (' + res.photos.length + ') — tap to view</div><div style="display:flex;gap:4px;flex-wrap:wrap;margin-top:4px">';
      res.photos.forEach(function (ph, i) {
        var idx = insertIdx + i;
        html += '<img src="' + escHtml(ph.src) + '" alt="' + escHtml(ph.label) + '" title="' + escHtml(photoChip(ph) || ph.label) + '" '
          + 'onclick="openCompLightbox(\'' + escHtml(gid) + '\',' + idx + ')" '
          + 'style="width:72px;height:54px;object-fit:cover;border-radius:6px;border:1px solid var(--line);cursor:zoom-in" '
          + 'onerror="this.style.display=\'none\'">';
      });
      html += '</div>';
      res.photos.forEach(function (ph) {
        var c = photoChip(ph);
        if (c) html += '<div style="font-size:11px;color:var(--muted);margin-top:2px">' + escHtml(c) + '</div>';
      });
      slot.innerHTML = html;
      /* The street photo is ahead of the aerial: when it lands at
         index 0 it becomes the popup's main image, and the caption
         count grows by the inserted photos either way. */
      if (el && typeof el.querySelector === 'function' && gallery) {
        var main = el.querySelector('[data-cc-main-photo]');
        var cap = el.querySelector('[data-cc-photo-caption]');
        if (main && insertIdx === 0) {
          main.src = res.photos[0].src;
          main.setAttribute('alt', res.photos[0].label || 'Street photo');
        }
        if (cap) cap.textContent = (gallery[0] ? gallery[0].label : 'Property photo') + ' · ' + gallery.length + ' photo' + (gallery.length === 1 ? '' : 's') + ' — tap to view 🔍';
      }
    }).catch(function () {
      slot.textContent = '🛣️ No street photo found near this address.';
    });
  }
  function fillSellerSlot(slot, el) {
    var addr = slot.getAttribute('data-address') || '';
    var gid = slot.getAttribute('data-gid') || '';
    return sellerPhotos(addr).then(function (photos) {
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
      /* The seller photos grow the gallery — the caption count
         grows with them (same update the street fill makes). */
      if (el && typeof el.querySelector === 'function' && gallery) {
        var cap = el.querySelector('[data-cc-photo-caption]');
        if (cap) cap.textContent = (gallery[0] ? gallery[0].label : 'Property photo') + ' · ' + gallery.length + ' photo' + (gallery.length === 1 ? '' : 's') + ' — tap to view 🔍';
      }
    });
  }

  var api = {
    TILES: TILES,
    COUNTY_SOURCES: COUNTY_SOURCES,
    COUNTY_GIS: COUNTY_GIS,
    hasCoords: hasCoords,
    isUSCoords: isUSCoords,
    normAddress: normAddress,
    bboxAround: bboxAround,
    latLngToTile: latLngToTile,
    haversineM: haversineM,
    bearingDeg: bearingDeg,
    compassPoint: compassPoint,
    formatPhotoDate: formatPhotoDate,
    streetViewKind: streetViewKind,
    countyAerial: countyAerial,
    freshAerialSnapshot: freshAerialSnapshot,
    freshAerialLink: freshAerialLink,
    aerialLinkHtml: aerialLinkHtml,
    openAerialFullSize: openAerialFullSize,
    aerialZoom: aerialZoom,
    aerialZoomHalf: aerialZoomHalf,
    aerialUrlAtHalf: aerialUrlAtHalf,
    flyFrames: flyFrames,
    flyLinkHtml: flyLinkHtml,
    openFlyAround: openFlyAround,
    earthViewUrl: earthViewUrl,
    earthLinkHtml: earthLinkHtml,
    lidarRoute: lidarRoute,
    lidarUrl: lidarUrl,
    lidarZoomHalf: lidarZoomHalf,
    lidarLinkHtml: lidarLinkHtml,
    truliaUrl: truliaUrl,
    truliaLinkHtml: truliaLinkHtml,
    lidarOverlayHtml: lidarOverlayHtml,
    lidarMode: lidarMode,
    structuresView: structuresView,
    lidarErrorHtml: lidarErrorHtml,
    openLidar: openLidar,
    lidarZoom: lidarZoom,
    lidarImgError: lidarImgError,
    lidarRetry: lidarRetry,
    countyGisLink: countyGisLink,
    countyGisLinkHtml: countyGisLinkHtml,
    countyGisOverlayHtml: countyGisOverlayHtml,
    openCountyGis: openCountyGis,
    countyGisZoom: countyGisZoom,
    addressLabelHtml: addressLabelHtml,
    photoChip: photoChip,
    photoChipHtml: photoChipHtml,
    streetEmptyHtml: streetEmptyHtml,
    mapillaryToken: mapillaryToken,
    mapillaryStatus: mapillaryStatus,
    streetPhotos: streetPhotos,
    streetPhotosSlotHtml: streetPhotosSlotHtml,
    inOhio: inOhio,
    photoList: photoList,
    addBasemapSwitcher: addBasemapSwitcher,
    currentBaseKind: currentBaseKind,
    applyBaseKind: applyBaseKind,
    sellerPhotos: sellerPhotos,
    sellerPhotosSlotHtml: sellerPhotosSlotHtml,
    watchPopups: watchPopups,
    _clearSellerCache: function () { _sellerCache = {}; },
    _clearStreetCache: function () { _streetCache = {}; }
  };

  global.ccImagery = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
