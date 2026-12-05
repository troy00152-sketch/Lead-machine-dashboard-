/* ============================================================================
 * CC-EARTH3D — Google Earth 3D PIN links for the Command Center
 * Dec 5, 2026. Troy loves the Google Earth 3D view WITH THE PIN dropped
 * directly on the house — "the pin dropped directly on the house."
 *
 * THE PIN (this is the whole point):
 *  The Nov 13 builder used the camera-only URL
 *    https://earth.google.com/web/@lat,lng,80a,55d,50y,0h,60t,0r
 *  which flies the camera to the house but drops NO pin — Troy had to
 *  eyeball which roof was his. The pin lives in the /search/ segment:
 *  real Earth share links look like
 *    https://earth.google.com/web/search/<query>/@lat,lng,alt a,range d,...
 *  e.g. earth.google.com/web/search/851+Wilmar+Road,+Vanceboro,+NC/
 *       @35.38527204,-77.15121591,15.24a,2046.02d,35y,0h,0t,0r
 *  So with coordinates the URL is
 *    https://earth.google.com/web/search/<lat>,<lng>/@<lat>,<lng>,80a,55d,50y,0h,60t,0r
 *  — the search query IS the coordinate pair, so the pin lands exactly on
 *  the property's OWN coordinates (no geocoder variance, no wrong house),
 *  and the camera segment keeps Troy's tight 55d/50y/60t framing (Nov 13
 *  late: "see the house a little bit clearer" — one house fills the
 *  frame). Earth Help confirms coordinate search is supported ("Use
 *  coordinates to search... Google Earth zooms into that location" and
 *  the point is marked). The /data= blob Earth appends to its own share
 *  links is an opaque info-card payload — NOT needed for the pin.
 *  Address-only keeps /search/<encoded address> (pin at the geocoded
 *  address). No coords AND no address -> no URL, and the button renders
 *  DISABLED with the reason in its title — never a dead link, never a
 *  fake target, never a pin on the wrong place.
 *
 *  CENTROID GUARD (coordsOnly): buyer pins and ZIP-centroid portfolio
 *  pins carry a lat/lng that is NOT the house. Pass {coordsOnly:true}
 *  and the builder refuses the address fallback — coords or disabled,
 *  never a pin on a centroid.
 *
 *  US-BOUNDS GUARD (Dec 5, 2026, item 26 — "John Smith" in Indonesia):
 *  all markets are US. Stored coords outside US bounds are NOT real
 *  coords — they are a geocoding artifact (Nominatim answered the
 *  name-only query "John Smith" with a place in Central Java,
 *  -7.1531514, 109.1315726). Such coords build NO link at all — not
 *  even the address fallback, because the record's location is
 *  untrusted (the "address" may itself be the person's name). The
 *  button renders DISABLED ("no location") instead.
 *
 * $0, no key, no function calls — plain outbound links only.
 * ============================================================================ */
(function (global) {
  'use strict';

  function hasCoords(lat, lng) {
    return lat != null && lng != null && lat !== '' && lng !== ''
      && isFinite(Number(lat)) && isFinite(Number(lng));
  }

  /* US bounds (all markets are US): lat 18–71.5, lng -180–-66. Covers
     the contiguous US plus Alaska, Hawaii, Puerto Rico and Guam.
     Anything outside is not a real US location — see the header note.
     (0,0) fails here too (lat 0 < 18), so it needs no special case. */
  function isUSCoords(lat, lng) {
    if (!hasCoords(lat, lng)) return false;
    var la = Number(lat), ln = Number(lng);
    return la >= 18 && la <= 71.5 && ln >= -180 && ln <= -66;
  }

  /* The pin URL. Coords win for BOTH segments (search query + camera);
     address is only the fallback when there are no coords. Coords that
     are present but outside US bounds build NO URL — not even the
     address fallback (the record's location is untrusted). */
  function earthPinUrl(addr, lat, lng, opts) {
    opts = opts || {};
    if (hasCoords(lat, lng)) {
      if (!isUSCoords(lat, lng)) return '';
      var la = Number(lat), ln = Number(lng);
      return 'https://earth.google.com/web/search/' + la + ',' + ln
        + '/@' + la + ',' + ln + ',80a,55d,50y,0h,60t,0r';
    }
    if (opts.coordsOnly) return '';
    var a = (addr || '').trim();
    if (!a) return '';
    return 'https://earth.google.com/web/search/' + encodeURIComponent(a);
  }

  /* Street View, same preference order as the Nov 13 builder. Same
     US-bounds guard: out-of-bounds coords build no link. */
  function streetViewUrl(addr, lat, lng, opts) {
    opts = opts || {};
    if (hasCoords(lat, lng)) {
      if (!isUSCoords(lat, lng)) return '';
      return 'https://www.google.com/maps?q=&layer=c&cbll=' + Number(lat) + ',' + Number(lng);
    }
    if (opts.coordsOnly) return '';
    var a = (addr || '').trim();
    if (!a) return '';
    return 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(a);
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  /* Earth-only button: a live link when buildable, a greyed disabled span
     with the reason in its title when there is nothing to point at. */
  function earthButtonHtml(addr, lat, lng, opts) {
    opts = opts || {};
    var url = earthPinUrl(addr, lat, lng, opts);
    if (url) {
      return '<a class="img-view-link" href="' + esc(url) + '" target="_blank" rel="noopener">🌐 Google Earth 3D ↗</a>';
    }
    var reason = opts.disabledReason || 'No location on file for this property — add an address or coordinates to open it in Google Earth';
    return '<span class="img-view-link disabled" title="' + esc(reason) + '">🌐 Google Earth 3D — no location</span>';
  }

  /* The pair, as the lead modal / subject card / detail view render it:
     Earth ALWAYS renders (link or disabled); Street View only when
     buildable. Callers that used the old viewLinksHtml get the disabled
     state for free by delegating here. */
  function viewLinksHtml(addr, lat, lng, opts) {
    opts = opts || {};
    var sv = streetViewUrl(addr, lat, lng, opts);
    return '<span class="img-view-actions">'
      + earthButtonHtml(addr, lat, lng, opts)
      + (sv ? '<a class="img-view-link secondary" href="' + esc(sv) + '" target="_blank" rel="noopener">📍 Street View ↗</a>' : '')
      + '</span>';
  }

  var api = {
    hasCoords: hasCoords,
    isUSCoords: isUSCoords,
    earthPinUrl: earthPinUrl,
    streetViewUrl: streetViewUrl,
    earthButtonHtml: earthButtonHtml,
    viewLinksHtml: viewLinksHtml
  };

  global.ccEarth3d = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
