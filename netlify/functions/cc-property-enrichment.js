// cc-property-enrichment.js — national property-record enrichment
// (Troy Dec 20, 2026). Connects verified sold transactions to
// verified property characteristics from FREE official county /
// state assessor, GIS, appraiser and recorder records only.
// No Realie, no paid APIs, no skip-tracing, no subscriptions.
//
// Matching law: parcel/APN first (exact, normalized), normalized
// address second (exact house number + street core + suffix,
// city/ZIP consistent), county/jurisdiction validated. Never merge
// on similar address or owner name. Ambiguous = no merge, conflict
// preserved. Provenance is recorded per filled field; conflicting
// values are preserved, never silently overwritten.
'use strict';

const SUFFIX = { STREET: 'ST', ST: 'ST', AVENUE: 'AVE', AVE: 'AVE', ROAD: 'RD', RD: 'RD',
  DRIVE: 'DR', DR: 'DR', LANE: 'LN', LN: 'LN', COURT: 'CT', CT: 'CT', PLACE: 'PL', PL: 'PL',
  BOULEVARD: 'BLVD', BLVD: 'BLVD', CIRCLE: 'CIR', CIR: 'CIR', TRAIL: 'TRL', TRL: 'TRL',
  PARKWAY: 'PKWY', PKWY: 'PKWY', HIGHWAY: 'HWY', HWY: 'HWY', TERRACE: 'TER', TER: 'TER',
  ALLEY: 'ALY', SQUARE: 'SQ', LOOP: 'LOOP', WAY: 'WAY', COVE: 'CV', POINT: 'PT', RIDGE: 'RDG' };
const DIR = { NORTH: 'N', SOUTH: 'S', EAST: 'E', WEST: 'W', NORTHEAST: 'NE', NORTHWEST: 'NW',
  SOUTHEAST: 'SE', SOUTHWEST: 'SW', N: 'N', S: 'S', E: 'E', W: 'W', NE: 'NE', NW: 'NW', SE: 'SE', SW: 'SW' };

function normApnKey(apn) {
  const s = String(apn == null ? '' : apn).toUpperCase().replace(/[^A-Z0-9]/g, '');
  return s || null;
}
/* Street-only normalized key: "2224 W 44th Street" -> "2224 W 44 ST".
   Ordinals collapse (44TH -> 44). Unit/apt designators are kept —
   a unit is a different property, never merged into the building. */
function normAddressKey(address) {
  let s = String(address || '').split(',')[0].toUpperCase()
    .replace(/#/g, ' UNIT ').replace(/[^A-Z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!s) return null;
  const toks = s.split(' ').map(t => {
    const ord = t.match(/^(\d+)(ST|ND|RD|TH)$/);
    if (ord) return ord[1];
    return SUFFIX[t] || DIR[t] || t;
  });
  if (!/^\d+$/.test(toks[0])) return null; /* no house number = no identity */
  return toks.join(' ');
}
function cityKey(c) { return String(c || '').toUpperCase().replace(/[^A-Z ]+/g, ' ').replace(/\s+/g, ' ').trim() || null; }
function zipKey(z) { const m = String(z || '').match(/\d{5}/); return m ? m[0] : null; }

/* Match one sale/subject record to parcel characteristic records.
   Returns { parcel, method: 'apn'|'address'|null, conflicts[] }.
   ctx: { state, county, city, zip } jurisdiction validation. */
function matchParcel(record, parcels, ctx) {
  ctx = ctx || {};
  const list = (parcels || []).filter(Boolean);
  const conflicts = [];
  const recApn = normApnKey(record && (record.apn || record.parcel));
  if (recApn) {
    const hits = list.filter(p => normApnKey(p.apn || p.parcel) === recApn);
    const distinct = [...new Set(hits.map(p => normAddressKey(p.address) || recApn))];
    if (hits.length && distinct.length === 1) return { parcel: hits[0], method: 'apn', conflicts };
    if (hits.length && distinct.length > 1) {
      conflicts.push('APN ' + recApn + ' matches ' + distinct.length + ' different addresses — ambiguous, not merged');
      return { parcel: null, method: null, conflicts };
    }
    /* APN present but no parcel carries it: fall through to address
       only if the address match is exact AND jurisdiction-consistent;
       the APN mismatch is preserved as a conflict. */
    if (list.length) conflicts.push('sale APN ' + recApn + ' not found in parcel records — address match required');
  }
  const recKey = normAddressKey(record && record.address);
  if (!recKey) return { parcel: null, method: null, conflicts };
  const recCity = cityKey(record.city || ctx.city), recZip = zipKey(record.zip || ctx.zip);
  const hits = list.filter(p => {
    if (normAddressKey(p.address) !== recKey) return false;
    const pCity = cityKey(p.city), pZip = zipKey(p.zip);
    if (recZip && pZip && recZip !== pZip) return false;
    if (recCity && pCity && recCity !== pCity) return false;
    if (ctx.county && p.county && cityKey(p.county) !== cityKey(ctx.county)) return false;
    if (ctx.state && p.state && String(p.state).toUpperCase() !== String(ctx.state).toUpperCase()) return false;
    return true;
  });
  const distinctApns = [...new Set(hits.map(p => normApnKey(p.apn || p.parcel)).filter(Boolean))];
  if (hits.length === 1 || (hits.length > 1 && distinctApns.length <= 1))
    return { parcel: hits[0], method: 'address', conflicts };
  if (hits.length > 1) conflicts.push('address ' + recKey + ' matches ' + distinctApns.length + ' parcels — ambiguous, not merged');
  return { parcel: null, method: null, conflicts };
}

const FILL_FIELDS = ['beds', 'baths', 'sqft', 'yearBuilt', 'propertyType', 'manufactured',
  'units', 'buildings', 'lotAcres', 'lotSizeSqft', 'subdivision', 'neighborhood',
  'construction', 'legal', 'apn', 'appraisedValue'];
function materiallyDifferent(field, a, b) {
  if (a == null || b == null) return false;
  if (field === 'sqft') return Math.abs(a - b) > Math.max(50, 0.05 * Math.max(a, b));
  if (field === 'beds' || field === 'baths' || field === 'units' || field === 'buildings') return Number(a) !== Number(b);
  if (field === 'yearBuilt') return Math.abs(a - b) > 2;
  if (field === 'lotAcres') return Math.abs(a - b) > Math.max(0.05, 0.1 * Math.max(a, b));
  return String(a).toUpperCase() !== String(b).toUpperCase();
}
/* Fill missing characteristics from a matched parcel record.
   Existing values are never overwritten; material disagreements
   land in record.enrichmentConflicts with both values + sources. */
function enrichRecord(record, parcel, source, method) {
  const out = Object.assign({}, record || {});
  if (!parcel) {
    out.enrichment = { matched: false, method: null, source: source || null, fieldsFilled: [] };
    return out;
  }
  const filled = [], conflicts = (out.enrichmentConflicts || []).slice();
  const provenance = Object.assign({}, out.fieldProvenance || {});
  const retrievedAt = new Date().toISOString().slice(0, 10);
  for (const f of FILL_FIELDS) {
    const pv = parcel[f];
    if (pv == null || pv === '') continue;
    if (f === 'propertyType' && out[f] && String(out[f]).trim().length <= 3 && String(pv).trim().length > 3) {
      conflicts.push({ field: f, recordValue: out[f], parcelValue: pv, parcelSource: source, matchMethod: method, note: 'coded type replaced by descriptive assessor type' });
      out[f] = pv; filled.push(f);
      provenance[f] = { source, apn: parcel.apn || null, matchMethod: method, retrievedAt };
    } else if (out[f] == null || out[f] === '') {
      out[f] = pv; filled.push(f);
      provenance[f] = { source, apn: parcel.apn || null, matchMethod: method, retrievedAt };
    } else if (materiallyDifferent(f, out[f], pv)) {
      conflicts.push({ field: f, recordValue: out[f], parcelValue: pv, parcelSource: source, matchMethod: method });
    }
  }
  if (!out.subdivision && !out.neighborhood) {
    const sub = subdivisionFromLegal(out.legal || parcel.legal);
    if (sub) { out.subdivision = sub; filled.push('subdivision');
      provenance.subdivision = { source: source + ' legal description', apn: parcel.apn || null, matchMethod: method, retrievedAt }; }
  }
  out.fieldProvenance = provenance;
  if (conflicts.length) out.enrichmentConflicts = conflicts;
  out.enrichment = { matched: true, method, source, parcelApn: parcel.apn || null, fieldsFilled: filled, retrievedAt };
  return out;
}
/* Subdivision name out of a legal description, only when the legal
   actually names one ("ROYAL TERRACE ADDN 2 LOT 4 BLK 3",
   "BANCROFTS BLVD HTS L39"). Never invented from street name. */
function subdivisionFromLegal(legal) {
  const s = String(legal || '').toUpperCase().replace(/\s+/g, ' ').trim();
  if (!s) return null;
  let m = s.match(/^(.+?)\s+(?:ADDN|ADDITION|SUBDIVISION|SUBD|PLAT)\b/);
  if (m && m[1].length >= 3 && !/^\d/.test(m[1])) return titleCase(m[1]);
  m = s.match(/^([A-Z][A-Z ]{2,}?)\s+(?:LOT|L)\s*\d+\s+(?:BLK|BLOCK)\s*\d+/);
  if (m) return titleCase(m[1].trim());
  m = s.match(/^([A-Z][A-Z ]{2,}?)\s+(?:HTS|HEIGHTS|ESTATES|EST|MANOR|GARDENS|PARK|TERRACE|HILLS|VILLAGE|COMMONS|LANDING|POINT|COVE|RIDGE|TRACE|RUN|CHASE|CROSSING)\s+(?:LOT|L)\s*\d+/);
  if (m) return titleCase(m[1].trim());
  return null;
}
function titleCase(s) {
  return String(s).toLowerCase().replace(/\b[a-z]/g, c => c.toUpperCase());
}
/* Coverage over sold records — Troy's required percentages.
   qualifyFn(record) -> true when the record qualifies as a comp
   under the r8 gate (caller supplies subject-aware check). */
function coverageStats(records, qualifyFn) {
  const list = records || [], n = list.length;
  const pct = c => n ? Math.round(1000 * c / n) / 10 : null;
  const has = (r, f) => r && r[f] != null && r[f] !== '' && (f !== 'sqft' || r[f] > 0);
  const stats = {
    soldRecords: n,
    matchedToParcel: list.filter(r => r.enrichment && r.enrichment.matched).length,
    withSqft: list.filter(r => has(r, 'sqft')).length,
    withBeds: list.filter(r => has(r, 'beds')).length,
    withBaths: list.filter(r => has(r, 'baths')).length,
    withBedsBaths: list.filter(r => has(r, 'beds') && has(r, 'baths')).length,
    withType: list.filter(r => has(r, 'propertyType')).length,
    withSubdivision: list.filter(r => has(r, 'subdivision') || has(r, 'neighborhood')).length,
    qualifiedComps: qualifyFn ? list.filter(r => { try { return !!qualifyFn(r); } catch (e) { return false; } }).length : null,
  };
  stats.pct = {
    matchedToParcel: pct(stats.matchedToParcel), withSqft: pct(stats.withSqft),
    withBeds: pct(stats.withBeds), withBaths: pct(stats.withBaths), withBedsBaths: pct(stats.withBedsBaths), withType: pct(stats.withType),
    withSubdivision: pct(stats.withSubdivision),
    qualifiedComps: stats.qualifiedComps == null ? null : pct(stats.qualifiedComps),
  };
  return stats;
}
/* Economical legitimate source registry — what is wired, what is
   honest Screen, per state. Free official sources only. */
const SOURCE_REGISTRY_NOTE = 'Free official county/state assessor, GIS, property-appraiser and recorder records only. ' +
  'No Realie, no paid API, no skip-tracing charge, no subscription. States without a queryable free official ' +
  'source or with legally non-public sale prices stay honest Screen with the named reason (see cc-county-evidence STATE_SCREEN / NON_DISCLOSURE).';

module.exports = { normApnKey, normAddressKey, matchParcel, enrichRecord, subdivisionFromLegal,
  coverageStats, FILL_FIELDS, SOURCE_REGISTRY_NOTE };
