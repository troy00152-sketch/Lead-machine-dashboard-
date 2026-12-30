// property-detail-view.js — Property detail view (Nov 9, 2026).
// Models the XLeads property page Troy pointed at (3326 W Michigan St,
// read Nov 9, 8:37 PM): search an address -> single-column detail panel
// with a Menu bar (Collapse All), photo carousel on top, and accordion
// sections in this order: Overview, Listing Insights, Deal Insights,
// Owner Insights, Before & After, Property Insights, Financial Insights,
// Building Insights, Construction & Materials, Loans, Transactions,
// Pre-Foreclosures. White-labeled: no XLeads/DealMachine branding anywhere
// ("Deal Insights" and "Deal AI" are our own Sellability/AI signals).
// Pure HTML builders over a `view` object — the page supplies real lookup
// data; missing data renders "—", never invented. Photos: the carousel
// shows the real house first — provider photo, then Street View
// headings (back Dec 7/8, 2026, Troy: house picture pops up on
// screen), then fresh aerials (county + Esri snapshot, pin + address
// label in header); the Zillow link-out is the path to the full set.
// Tests run on fixtures only — zero live calls.
(function (root) {
  'use strict';

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function dash(v) { return (v === null || v === undefined || v === '') ? '—' : esc(String(v)); } /* chip values are HTML — always escape shared-record text */
  function money(n) {
    var v = Number(n);
    return (isFinite(v) && v > 0) ? '$' + Math.round(v).toLocaleString('en-US') : '—'; /* $0/Infinity is missing data, never a value */
  }
  function fmtDate(v) {
    if (!v) return '—';
    var p = String(v).split('-');
    if (p.length === 3 && /^\d{4}$/.test(p[0]) && /^\d{1,2}$/.test(p[1]) && /^\d{1,2}$/.test(p[2])) return p[1] + '/' + p[2] + '/' + p[0];
    return esc(String(v));
  }
  function yearsOwned(lastSaleDate) {
    if (!lastSaleDate) return null;
    var d = new Date(String(lastSaleDate).slice(0, 10) + 'T00:00:00');
    if (isNaN(d.getTime())) return null;
    return Math.max(0, Math.floor((Date.now() - d.getTime()) / (365.25 * 24 * 3600 * 1000)));
  }
  function chip(k, v) {
    return '<div class="prop-chip" style="min-width:0;overflow-wrap:anywhere"><span class="k">' + esc(k) + '</span><span class="v">' + v + '</span></div>';
  }
  function section(id, title, inner, isOpen) {
    return '<details data-detail-section="' + esc(id) + '"' + (isOpen ? ' open' : '') + ' style="background:var(--panel2);border:1px solid var(--line);border-radius:10px;padding:12px;margin-bottom:10px">'
      + '<summary style="font-weight:800;font-size:14px;cursor:pointer;list-style:none">' + esc(title) + '</summary>'
      + '<div style="margin-top:10px">' + inner + '</div></details>';
  }

  // ---- Photo carousel ----
  // photos: [{src, label}]. Provider photo first, then Street View
  // headings, then fresh aerials (county, then Esri snapshot).
  // Registers the gallery for the page lightbox (same mechanism as the
  // subject-card gallery) when running in the browser.
  function carouselHtml(photos, zillowUrl, address) {
    photos = (photos || []).filter(function (p) { return p && p.src; });
    var out = '';
    if (!photos.length) {
      out = '<div style="padding:12px;border:1px dashed var(--line);border-radius:10px;color:var(--muted);font-size:13px">📷 No property photo available from the feed — check the listing on Zillow for photos.</div>';
    } else {
      var gid = 'pdv' + Math.random().toString(36).slice(2, 8);
      if (typeof window !== 'undefined') {
        if (!window._compGalleries) window._compGalleries = {};
        window._compGalleries[gid] = photos;
      }
      var main = photos[0];
      var thumbs = '';
      if (photos.length > 1) {
        thumbs = '<div style="display:flex;gap:8px;margin-top:8px;flex-wrap:wrap">';
        photos.forEach(function (p, i) {
          thumbs += '<img src="' + esc(p.src) + '" alt="' + esc(p.label || '') + '" onclick="compGalleryThumb(\'' + gid + '\',' + i + ')" '
            + 'style="width:72px;height:54px;object-fit:cover;border-radius:8px;border:2px solid ' + (i === 0 ? 'var(--cyan)' : 'var(--line)') + ';cursor:pointer" '
            + 'id="' + gid + '_thumb' + i + '" onerror="this.style.display=\'none\'">';
        });
        thumbs += '</div>';
      }
      var svPhoto = photos.filter(function (p) { return p.sv && p.metaLoc; })[0];
      out = '<div id="' + gid + '_wrap"' + (svPhoto ? ' data-sv-meta="' + esc(svPhoto.metaLoc) + '"' : '') + ' style="margin-bottom:10px">'
        + '<div style="position:relative;width:100%;max-width:520px">'
        + '<img id="' + gid + '_main" src="' + esc(main.src) + '" alt="' + esc(main.label || 'Property photo') + '" '
        + 'onclick="openCompLightbox(\'' + gid + '\',0)" title="Click to zoom" '
        + 'style="width:100%;border-radius:10px;border:1px solid var(--line);display:block;cursor:zoom-in" '
        + 'onerror="this.style.display=\'none\'">'
        /* Pin + address label overlay (Dec 8, 2026): identity on the
           image itself, aerial or Street View — never guess which
           house this is. */
        + (address ? '<div style="position:absolute;top:8px;left:8px;max-width:90%;overflow-wrap:anywhere;background:rgba(0,0,0,.65);color:#fff;border-radius:8px;padding:4px 8px;font-size:12px;font-weight:700">📍 ' + esc(address) + '</div>' : '')
        + '</div>'
        + '<div id="' + gid + '_label" style="font-size:12px;color:var(--muted);margin-top:4px">' + esc(main.label || 'Property photo') + ' — ' + photos.length + ' photo' + (photos.length === 1 ? '' : 's') + ' · click to zoom 🔍</div>'
        + (function () {
            /* Capture-date + distance chip for the main photo (Dec 5,
               2026): the carousel photos carry {source, capturedAt,
               distanceM, view} from compDetailPhotos. */
            var c = (typeof root !== 'undefined' && root.ccImagery && root.ccImagery.photoChip) ? root.ccImagery.photoChip(main) : '';
            return c ? '<div style="font-size:12px;color:var(--muted);margin-top:2px">' + esc(c) + '</div>' : '';
          })()
        + thumbs + '</div>';
    }
    if (zillowUrl) {
      out += '<div style="font-size:12px;color:var(--muted);margin-bottom:4px"><a href="' + esc(zillowUrl) + '" target="_blank" rel="noopener">🏠 Full listing photos — inside the house, when it was listed (Zillow) ↗</a></div>';
    }
    return out;
  }

  // ---- Fresh-aerial link (Dec 5, 2026 — Troy: Google OUT) ----
  // Replaces the old Google Earth / Street View deep links (Nov 16).
  // Same role as the lead modal / subject card link in index.html: the
  // clickable fresh aerial (county first, else Esri snapshot), built
  // from the property's OWN coords only. Delegates to cc-imagery.js
  // when loaded; the inline path below covers the no-module case and
  // builds the Esri snapshot only (the county aerial rides the module).
  // A matched record WITHOUT coords gets the DISABLED span — an address
  // alone is never geocoded into a link. No address and no coords also
  // renders disabled (was: returned ''), so every path returns the
  // same wrapped shape.
  function pdvHasCoords(lat, lng) {
    return lat != null && lng != null && lat !== '' && lng !== ''
      && isFinite(Number(lat)) && isFinite(Number(lng));
  }
  function pdvIsUSCoords(lat, lng) {
    if (!pdvHasCoords(lat, lng)) return false;
    var la = Number(lat), ln = Number(lng);
    return la >= 18 && la <= 71.5 && ln >= -180 && ln <= -66;
  }
  function pdvEsriSnapshotUrl(lat, lng) {
    if (!pdvIsUSCoords(lat, lng)) return '';
    var la = Number(lat), ln = Number(lng);
    var R = 6378137;
    var x = R * ln * Math.PI / 180;
    var y = R * Math.log(Math.tan(Math.PI / 4 + la * Math.PI / 360));
    var h = 140; /* Dec 9: 70m half-box at 800px = ArcGIS Code 500 */
    var bbox = [x - h, y - h, x + h, y + h].map(function (v) { return v.toFixed(1); }).join(',');
    return 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/export?bbox='
      + bbox + '&bboxSR=3857&imageSR=3857&size=800,500&format=jpg&f=image';
  }
  function pdvFullAddr(v) {
    var addr2 = ([v.city, v.state].filter(Boolean).join(', ') + (v.zip ? ' ' + v.zip : '')).trim();
    return ((v.address || '') + (addr2 ? ', ' + addr2 : '')).trim();
  }
  function pdvAerialLinkHtml(addr, lat, lng, opts) {
    opts = opts || {};
    if (opts.coordsOnly) {
      return '<span class="img-view-link disabled" title="' + esc(opts.disabledReason || 'No exact location on file') + '">🛰️ Fresh aerial — no location</span>';
    }
    var u = pdvEsriSnapshotUrl(lat, lng);
    if (u) return '<a class="img-view-link" href="' + esc(u) + '" target="_blank" rel="noopener">🛰️ Fresh aerial — full size ↗</a>';
    return '<span class="img-view-link disabled" title="' + esc(opts.disabledReason || 'No location on file for this property — add an address or coordinates to open the fresh aerial') + '">🛰️ Fresh aerial — no location</span>';
  }
  function pdvEarthViewUrl(addr, lat, lng) {
    if (pdvHasCoords(lat, lng)) {
      if (!pdvIsUSCoords(lat, lng)) return '';
      return 'https://earth.google.com/web/search/' + Number(lat) + ',' + Number(lng)
        + '/@' + Number(lat) + ',' + Number(lng) + ',80a,55d,50y,0h,60t,0r';
    }
    var a = String(addr || '').trim();
    if (!a) return '';
    return 'https://earth.google.com/web/search/' + encodeURIComponent(a);
  }
  /* Google Earth 3D — BACKUP LINK-OUT ONLY (Dec 5, 2026, Troy).
     Same contract as cc-imagery.js earthLinkHtml; the inline path
     covers the no-module case. allowAddressFallback === false here
     ALWAYS (this view never geocodes an address into a link —
     item 17); coordsOnly (unverified location) renders disabled. */
  function pdvEarthLinkHtml(addr, lat, lng, opts) {
    opts = opts || {};
    if (opts.coordsOnly) {
      return '<span class="img-view-link disabled" title="' + esc(opts.disabledReason || 'No exact location on file') + '">🌐 Google Earth 3D — no location</span>';
    }
    if (opts.allowAddressFallback === false && !pdvHasCoords(lat, lng)) {
      return '<span class="img-view-link disabled" title="' + esc(opts.disabledReason || 'No location on file for this property — add coordinates to open Google Earth') + '">🌐 Google Earth 3D — no location</span>';
    }
    var u = pdvEarthViewUrl(addr, lat, lng);
    if (u) return '<a class="img-view-link secondary" href="' + esc(u) + '" target="_blank" rel="noopener">🌐 Google Earth 3D ↗ (backup)</a>';
    return '<span class="img-view-link disabled" title="' + esc(opts.disabledReason || 'No location on file for this property — add an address or coordinates to open Google Earth') + '">🌐 Google Earth 3D — no location</span>';
  }
  /* Trulia (Dec 19, 2026 no-slip): keyword/ZIP search drops the address
     (live-verified Hillside) and house pages need a zpid ID only the
     server resolver can verify. Disabled chip, no href, until then —
     same contract as cc-imagery.js truliaLinkHtml. */
  function pdvTruliaLinkHtml(addr) {
    if (!String(addr || '').trim()) return '';
    return '<a class="img-view-link secondary disabled" data-trulia-addr="' + esc(addr)
      + '" aria-disabled="true" title="No verified Trulia house page for this address yet">🏠 Trulia — no house page found</a>';
  }
  function viewLinksHtml(v) {
    v = v || {};
    var full = pdvFullAddr(v);
    /* Dec 5, 2026 (item 17 — "9999 Fake Street"): no matched property
       record (noVerifiedLocation, set by compDetailViewData when the
       lookup matched nothing) means there is NO verified location —
       the typed address is unverified and may not exist, so an
       address-fallback link would be a geocoder guess at an unrelated
       street. Render the fresh-aerial link DISABLED, never a live link. */
    if (v.noVerifiedLocation) {
      var reason = 'No property record found for this address — no verified location to open the fresh aerial';
      if (typeof root !== 'undefined' && root.ccImagery && root.ccImagery.aerialLinkHtml) {
        return '<span class="img-view-actions" style="display:flex;flex-wrap:wrap;gap:8px;margin:0 0 12px">'
          + root.ccImagery.aerialLinkHtml(full, v.latitude, v.longitude,
            { coordsOnly: true, disabledReason: reason })
          + root.ccImagery.earthLinkHtml(full, v.latitude, v.longitude,
            { coordsOnly: true, disabledReason: reason }) + '</span>';
      }
      return '<span class="img-view-actions" style="display:flex;flex-wrap:wrap;gap:8px;margin:0 0 12px">'
        + pdvAerialLinkHtml(full, v.latitude, v.longitude, { coordsOnly: true, disabledReason: reason })
        + pdvEarthLinkHtml(full, v.latitude, v.longitude, { coordsOnly: true, disabledReason: reason }) + '</span>';
    }
    /* Delegate to cc-imagery.js when loaded — county aerial first, else
       the Esri snapshot, with the same disabled states. The Earth
       backup link-out and the county GIS link-out ride alongside.
       allowAddressFallback is false here: a matched record without
       coords gets DISABLED Earth, never an address-search link. */
    if (typeof root !== 'undefined' && root.ccImagery && root.ccImagery.aerialLinkHtml) {
      return '<span class="img-view-actions" style="display:flex;flex-wrap:wrap;gap:8px;margin:0 0 12px">'
        + root.ccImagery.aerialLinkHtml(full, v.latitude, v.longitude)
        + (root.ccImagery.flyLinkHtml ? root.ccImagery.flyLinkHtml(full, v.latitude, v.longitude) : '')
        + root.ccImagery.earthLinkHtml(full, v.latitude, v.longitude, { allowAddressFallback: false })
        + (root.ccImagery.lidarLinkHtml ? root.ccImagery.lidarLinkHtml(full, v.latitude, v.longitude) : '')
        + (root.ccImagery.truliaLinkHtml ? root.ccImagery.truliaLinkHtml(full, v.latitude, v.longitude) : '')
        + root.ccImagery.countyGisLinkHtml(v.latitude, v.longitude, { address: full }) + '</span>';
    }
    return '<span class="img-view-actions" style="display:flex;flex-wrap:wrap;gap:8px;margin:0 0 12px">'
      + pdvAerialLinkHtml(full, v.latitude, v.longitude)
      + pdvEarthLinkHtml(full, v.latitude, v.longitude, { allowAddressFallback: false })
      + pdvTruliaLinkHtml(full) + '</span>';
  }

  // ---- Header ----
  function headerHtml(v) {
    var facts = [];
    if (v.beds != null && v.beds !== '') facts.push(v.beds + ' bed');
    if (v.baths != null && v.baths !== '') facts.push(v.baths + ' bath');
    if (v.sqft) facts.push(Number(v.sqft).toLocaleString('en-US') + ' sqft');
    if (v.units != null && v.units !== '') facts.push(v.units + ' unit'); /* 0030: unknown units never default 1 */
    if (v.type) facts.push(v.type);
    var phones = '';
    (v.ownerPhones || []).forEach(function (p) {
      if (!p || !p.number) return;
      phones += '<div>📞 ' + esc(p.label ? p.label + ': ' : '') + esc(p.number)
        + (p.dnc ? ' <span style="background:#3d0d0d;border:1px solid #ff4d4d;color:#ff8080;font-size:11px;font-weight:800;border-radius:6px;padding:1px 6px">DO NOT CALL</span>' : '') + '</div>';
    });
    var addr2 = ([v.city, v.state].filter(Boolean).join(', ') + (v.zip ? ' ' + v.zip : '')).trim();
    var ai = '';
    if (v.sellability && v.sellability.score != null) {
      ai = '<div style="background:var(--panel2);border:1px solid var(--line);border-radius:10px;padding:10px;margin:10px 0;font-size:13px">🤖 <strong>Deal AI:</strong> Sellability ' + esc(String(v.sellability.score)) + '/1000 · ' + esc(v.sellability.label || '')
        + (v.sellability.reasons && v.sellability.reasons.length ? ' — ' + esc(v.sellability.reasons.slice(0, 2).join('; ')) : '') + '</div>';
    }
    var gq = encodeURIComponent((v.address || '') + ' ' + addr2);
    /* Permanent address label (Dec 5, 2026): the 📍 + full-address
       chip sits at the very top of the detail view, above the title
       — the viewer always knows which house this is. */
    var fullAddr = pdvFullAddr(v);
    var addrLabel = (typeof root !== 'undefined' && root.ccImagery && root.ccImagery.addressLabelHtml)
      ? root.ccImagery.addressLabelHtml(fullAddr)
      : (fullAddr ? '<div style="display:inline-block;max-width:520px;background:rgba(0,212,255,.12);border:1px solid var(--line);border-radius:8px;padding:4px 8px;font-size:12px;font-weight:700;margin-bottom:6px">📍 ' + esc(fullAddr) + '</div>' : '');
    return addrLabel
      + '<div style="font-size:19px;font-weight:800;overflow-wrap:anywhere">' + esc(v.address || 'Property') + '</div>'
      + '<div style="color:var(--muted);font-size:13px;margin:2px 0 8px">' + esc(addr2) + (v.county ? ' · ' + esc(v.county) : '') + '</div>'
      + '<div style="font-size:13px;margin-bottom:8px">' + esc(facts.join(' · ') || '—') + '</div>'
      + carouselHtml(v.photos || [], v.zillowUrl || '', fullAddr)
      + viewLinksHtml(v)
      + '<div style="font-size:13px;line-height:1.6;margin-bottom:8px">'
      + '<div>👤 <strong>' + esc(v.owner || '—') + '</strong></div>'
      + (phones || '<div>📞 —</div>')
      + '<div>✉️ ' + esc(v.ownerEmail || '—') + '</div>'
      + '</div>'
      + ai
      + '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:4px">'
      + '<button class="btn" onclick="detailAddToLeads()">➕ Add to My Leads</button>'
      + '<button class="btn" onclick="detailGoBuyerMatch()">🤝 Buyer Match AI</button>'
      + '<button class="btn" onclick="detailGoogleResults()">🔍 Google Results</button>'
      + '<button class="btn" onclick="detailPostDeal()">📣 Post My Deal</button>'
      + '</div>';
  }

  // ---- Sections ----
  function overviewHtml(v) {
    var lot = v.lotSqft ? Number(v.lotSqft).toLocaleString('en-US') + ' sq ft' : (v.lotAcres ? v.lotAcres + ' acres' : '—');
    return '<div class="prop-grid" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(min(150px,100%),1fr));gap:8px;min-width:0">'
      + chip('Beds', dash(v.beds)) + chip('Baths', dash(v.baths))
      + chip('Sq Ft', v.sqft ? Number(v.sqft).toLocaleString('en-US') : '—')
      + chip('Year Built', dash(v.yearBuilt)) + chip('Type', dash(v.type))
      + chip('Units', dash(v.units != null && v.units !== '' ? v.units : null)) + chip('Lot Size', lot)
      + chip('Owner', dash(v.owner)) + chip('Last Sale', v.lastSale && v.lastSale.amount != null ? money(v.lastSale.amount) + (v.lastSale.date ? ' · ' + fmtDate(String(v.lastSale.date).slice(0, 10)) : '') : '—')
      + chip('APN', v.legalAmbiguous ? ('AMBIGUOUS — ' + ((v.legalCandidates && v.legalCandidates.length) || 2) + ' parcels match') : dash(v.apn))
      + chip('Assessor Market Value', v.countyValue != null ? money(v.countyValue) + (v.assessedYear ? ' (' + esc(String(v.assessedYear)) + ')' : '') : '—')
      + '</div>'
      + '<div style="font-size:13px;line-height:1.5;margin-top:10px"><span style="color:var(--muted)">Legal Description:</span> '
      + (v.legalAmbiguous
          ? ('<span style="color:#ffcc66;font-weight:700">' + esc(v.legalStatus || ('AMBIGUOUS — ' + ((v.legalCandidates && v.legalCandidates.length) || 2) + ' county parcels match (specify unit/owner)')) + '</span>'
            + ((v.legalCandidates && v.legalCandidates.length) ? '<ul style="margin:4px 0 0 18px;padding:0;font-size:12px">' + v.legalCandidates.map(function(c){ return '<li>' + esc([c.address, c.apn ? 'APN ' + c.apn : '', c.owner, c.legal].filter(Boolean).join(' · ')) + '</li>'; }).join('') + '</ul>' : ''))
          : (v.legalDescription ? esc(v.legalDescription) : '—'))
      + '</div>';
  }
  function dealInsightsHtml(v) {
    var s = v.sellability || {};
    if (s.score == null) return '<p style="color:var(--muted);font-size:13px">No deal signals on this record yet.</p>';
    return '<div class="prop-grid" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(min(150px,100%),1fr));gap:8px;min-width:0">'
      + chip('Sellability Score', esc(String(s.score)) + ' / 1000')
      + chip('Tier', dash(s.label))
      + '</div>'
      + ((s.reasons && s.reasons.length) ? '<div style="font-size:13px;margin-top:8px">' + s.reasons.map(function (r) { return '• ' + esc(r); }).join('<br>') + '</div>' : '');
  }
  function ownerInsightsHtml(v) {
    var yrs = yearsOwned(v.lastSale && v.lastSale.date);
    var linked = v.linkedProperties || [];
    var linkedHtml = linked.length
      ? '<div style="font-size:13px;margin-top:8px">Other properties (' + linked.length + '):<br>' + linked.map(function (p) { return '• ' + esc(p.address || p); }).join('<br>') + '</div>'
      : '<div style="font-size:13px;color:var(--muted);margin-top:8px">Other properties: —</div>';
    return '<div class="prop-grid" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(min(150px,100%),1fr));gap:8px;min-width:0">'
      + chip('Owner', dash(v.owner))
      + chip('Years Owned', yrs != null ? yrs + ' years' : '—')
      + chip('Mailing Address', dash(v.ownerMailing))
      + chip('Age Range', '—') + chip('Homeowner %', '—')
      + chip('Name Variations', '—')
      + '</div>' + linkedHtml;
  }
  function beforeAfterHtml(v) {
    var b = (v.listingHistory && v.listingHistory.before) || null;
    var a = (v.listingHistory && v.listingHistory.after) || null;
    // Fallback: Before = last sale, After = current listing.
    if (!b && v.lastSale && v.lastSale.amount != null) {
      b = { price: v.lastSale.amount, date: v.lastSale.date, beds: v.beds, baths: v.baths, description: '' };
    }
    if (!a && v.listing && v.listing.price) {
      a = { price: v.listing.price, date: v.listing.statusDate || v.listing.listedDate, dom: v.listing.dom, beds: v.beds, baths: v.baths, description: v.listing.description || '', mls: v.listing.mls, agent: v.listing.agent };
    }
    var col = function (title, x) {
      if (!x) return '<div><div style="font-weight:800;margin-bottom:6px">' + esc(title) + '</div><p style="color:var(--muted);font-size:13px">—</p></div>';
      return '<div><div style="font-weight:800;margin-bottom:6px">' + esc(title) + '</div>'
        + '<div style="font-size:13px;line-height:1.6">'
        + (x.price != null ? '<div><strong>' + money(x.price) + '</strong>' + (x.date ? ' · ' + fmtDate(String(x.date).slice(0, 10)) : '') + '</div>' : '')
        + (x.dom ? '<div>' + esc(String(x.dom)) + ' days on market</div>' : '')
        + ((x.beds != null || x.baths != null) ? '<div>' + dash(x.beds) + 'bd / ' + dash(x.baths) + 'ba</div>' : '')
        + (x.mls ? '<div>MLS#' + esc(String(x.mls)) + '</div>' : '')
        + (x.agent ? '<div>Agent: ' + esc(x.agent) + '</div>' : '')
        + (x.description ? '<div style="color:var(--muted);margin-top:6px;white-space:pre-wrap;overflow-wrap:anywhere">' + esc(x.description) + '</div>' : '')
        + '</div></div>';
    };
    return '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(min(220px,100%),1fr));gap:16px;min-width:0">' + col('Before', b) + col('After', a) + '</div>';
  }
  function propertyInsightsHtml(v) {
    return '<div class="prop-grid" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(min(150px,100%),1fr));gap:8px;min-width:0">'
      + chip('Beds', dash(v.beds)) + chip('Baths', dash(v.baths))
      + chip('Sq Ft', v.sqft ? Number(v.sqft).toLocaleString('en-US') : '—')
      + chip('Year Built', dash(v.yearBuilt)) + chip('Type', dash(v.type))
      + chip('Lot Size', v.lotSqft ? Number(v.lotSqft).toLocaleString('en-US') + ' sq ft' : (v.lotAcres ? v.lotAcres + ' acres' : '—'))
      + chip('Condition', dash(v.condition)) + chip('Stories', dash(v.stories))
      + chip('Basement', dash(v.basement)) + chip('Garage', dash(v.garage))
      + chip('Pool', dash(v.pool)) + chip('Units', dash(v.units != null && v.units !== '' ? v.units : null))
      + '</div>';
  }
  function financialInsightsHtml(v) {
    var avm = v.avm || {};
    var county = (v.countyValue != null) ? Number(v.countyValue) : null;
    var avmV = (avm.value != null) ? Number(avm.value) : null;
    var value = null; /* ELITE sweep A: no blended AVM+county 'Value' — canonical comps ARV (Screen/Approved) is the only headline value; AVM and county stay separate context below. */
    return '<div class="prop-grid" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(min(150px,100%),1fr));gap:8px;min-width:0">'
      + chip('Value', '— <span style="color:var(--muted);font-size:11px">(canonical comps ARV only — AVM/county are context, not value)</span>')
      + chip('AVM', avmV != null ? money(avmV) : '—')
      + chip('County (assessor market)', county != null ? money(county) + (v.assessedYear ? ' (' + esc(String(v.assessedYear)) + ')' : '') : '—')
      + chip('Assessed', v.assessedValue != null ? money(v.assessedValue) : '—')
      + chip('Listing', v.listing && v.listing.price ? money(v.listing.price) : '—')
      + chip('Rent', v.rent != null ? money(v.rent) + ' /mo' : '—')
      + chip('Tax', v.tax != null ? money(v.tax) + (v.taxYear ? ' (' + esc(String(v.taxYear)) + ')' : '') : '—')
      + chip('AVM Range', (avm.low != null && avm.high != null) ? money(avm.low) + ' – ' + money(avm.high) : '—')
      + chip('AVM Source', dash(avm.source) + (avm.date ? ' · ' + fmtDate(String(avm.date).slice(0, 10)) : ''))
      + '</div>';
  }
  function buildingInsightsHtml(v) {
    return '<div class="prop-grid" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(min(150px,100%),1fr));gap:8px;min-width:0">'
      + chip('Beds', dash(v.beds)) + chip('Baths', dash(v.baths))
      + chip('Sq Ft', v.sqft ? Number(v.sqft).toLocaleString('en-US') : '—')
      + chip('Year Built', dash(v.yearBuilt)) + chip('Stories', dash(v.stories))
      + chip('Basement', dash(v.basement)) + chip('Garage', dash(v.garage))
      + chip('Pool', dash(v.pool)) + chip('Lot Size', v.lotSqft ? Number(v.lotSqft).toLocaleString('en-US') + ' sq ft' : (v.lotAcres ? v.lotAcres + ' acres' : '—'))
      + '</div>';
  }
  function constructionHtml(v) {
    return '<div class="prop-grid" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(min(150px,100%),1fr));gap:8px;min-width:0">'
      + chip('Construction', dash(v.construction)) + chip('Exterior', dash(v.exterior))
      + chip('Roof', dash(v.roof)) + chip('Heating', dash(v.heating))
      + chip('Cooling', dash(v.cooling)) + chip('Condition', dash(v.condition))
      + '</div>';
  }
  function loansHtml(v) {
    var m = v.mortgage || {};
    if (m.freeClear) return '<p style="font-size:13px"><strong>Free &amp; Clear</strong> — no mortgage on record, no payoff to clear at closing.</p>';
    if (m.amount == null && !m.lender) return '<p style="color:var(--muted);font-size:13px">No mortgage data on file for this address.</p>';
    return '<div class="prop-grid" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(min(150px,100%),1fr));gap:8px;min-width:0">'
      + chip('Amount Owed', m.amount != null ? money(m.amount) : '—')
      + chip('Lender', dash(m.lender)) + chip('Loan Type', dash(m.loanType))
      + chip('Term', dash(m.termMonths != null ? m.termMonths + ' mo' : ''))
      + chip('Recorded', m.recordedDate ? fmtDate(String(m.recordedDate).slice(0, 10)) : '—')
      + chip('Due', m.dueDate ? fmtDate(String(m.dueDate).slice(0, 10)) : '—')
      + '</div>';
  }
  function transactionsHtml(v) {
    var rows = v.saleHistory || [];
    if (!rows.length && v.lastSale && v.lastSale.amount != null) rows = [v.lastSale];
    if (!rows.length) return '<p style="color:var(--muted);font-size:13px">No recorded sales on file for this address.</p>';
    var sq = Number(v.sqft) || 0;
    var trs = rows.map(function (r) {
      var ps = (r.amount != null && sq) ? '$' + Math.round(Number(r.amount) / sq) + '/sqft' : '—';
      return '<tr><td>' + (r.date ? fmtDate(String(r.date).slice(0, 10)) : '—') + '</td>'
        + '<td><strong>' + (r.amount != null ? money(r.amount) : '—') + '</strong></td>'
        + '<td>' + ps + '</td><td>' + esc(r.deedType || '—') + '</td>'
        + '<td>' + esc(r.seller || '—') + '</td><td>' + esc(r.buyer || '—') + '</td></tr>';
    }).join('');
    return '<div style="overflow-x:auto;max-width:100%"><table style="width:100%;min-width:520px;font-size:13px;border-collapse:collapse"><thead><tr><th style="text-align:left">Date</th><th style="text-align:left">Price</th><th style="text-align:left">$/Sqft</th><th style="text-align:left">Deed</th><th style="text-align:left">Seller</th><th style="text-align:left">Buyer</th></tr></thead><tbody>' + trs + '</tbody></table></div>';
  }
  function preForeclosureHtml(v) {
    var d = v.distress || {};
    if (d.preForeclosure) return '<p style="font-size:13px"><strong>⚠️ Pre-Foreclosure on record</strong>' + (d.detail ? ' — ' + esc(d.detail) : '') + '</p>';
    return '<p style="color:var(--muted);font-size:13px">No pre-foreclosure on record for this address.</p>';
  }

  var SECTIONS = [
    ['overview', 'Overview', overviewHtml],
    ['listing', 'Listing Insights', function (v) { return listingHtml(v); }],
    ['deal', 'Deal Insights', dealInsightsHtml],
    ['owner', 'Owner Insights', ownerInsightsHtml],
    ['before-after', 'Before & After', beforeAfterHtml],
    ['property', 'Property Insights', propertyInsightsHtml],
    ['financial', 'Financial Insights', financialInsightsHtml],
    ['building', 'Building Insights', buildingInsightsHtml],
    ['construction', 'Construction & Materials', constructionHtml],
    ['loans', 'Loans', loansHtml],
    ['transactions', 'Transactions', transactionsHtml],
    ['preforeclosure', 'Pre-Foreclosures', preForeclosureHtml]
  ];
  function listingHtml(v) {
    if (typeof root !== 'undefined' && root.ListingInsights) return root.ListingInsights.panelHtml(v.listing || {});
    return '<p style="color:var(--muted);font-size:13px">Listing Insights failed to load.</p>';
  }

  // Full view: header + menu bar + accordion sections.
  // openSections: array of section ids to render open (preserved across
  // re-renders by the page). Default: Overview + Listing Insights open.
  function detailViewHtml(v, openSections) {
    v = v || {};
    var open = {};
    (openSections || ['overview', 'listing']).forEach(function (id) { open[id] = true; });
    var secs = SECTIONS.map(function (s) { return section(s[0], s[1], s[2](v), !!open[s[0]]); }).join('');
    return '<div style="border:1px solid var(--line);border-radius:12px;padding:12px;margin-bottom:12px">'
      + '<div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;justify-content:space-between;margin-bottom:10px">'
      + '<span style="font-weight:800;font-size:13px">☰ Property Detail</span>'
      + '<span><button class="btn ghost" style="padding:4px 8px" onclick="detailCollapseAll()">Collapse All</button> '
      + '<button class="btn ghost" style="padding:4px 8px" onclick="detailExpandAll()">Expand All</button></span>'
      + '</div>'
      + headerHtml(v)
      + '<div style="margin-top:12px">' + secs + '</div>'
      + '</div>';
  }

  var api = {
    SECTIONS: SECTIONS.map(function (s) { return s[0]; }),
    carouselHtml: carouselHtml,
    viewLinksHtml: viewLinksHtml,
    headerHtml: headerHtml,
    detailViewHtml: detailViewHtml,
    yearsOwned: yearsOwned,
    money: money,
    fmtDate: fmtDate
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.PropertyDetailView = api;
})(typeof window !== 'undefined' ? window : globalThis);
