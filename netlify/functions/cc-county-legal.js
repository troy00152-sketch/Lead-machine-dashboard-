// Free county GIS legal/APN for Property Intelligence (Troy Dec 15/16).
// Legal exact from county parcel layer or NOT FOUND — never invented,
// never a wrong-parcel guess: returned house number + street must match.
// GIS is not title proof: verify vs recorded deed/title before contract.
'use strict';
const ccAuth = require('./cc-auth');

const PROVIDERS = {
  jefferson: {
    county: 'Jefferson County, AL', source: 'Jefferson County AL GIS (jccgis.jccal.org) Basemap Parcels',
    url: 'https://jccgis.jccal.org/server/rest/services/Basemap/Parcels/MapServer/0/query',
    outFields: 'ParcelNo,PID,PARCELID,Legal_Desc,OWNERNAME,ADDR_APR,Bldg_Number,Street_Name,Street_Type,Street_Dir,Property_City,ZIP,SUBDIV_NAME,LegalRemarks,PrevParcelTotal,PrevParcelLand,PrevParcelImp,ACRES_APR,GIS_ACRES,AssdValue',
    /* Bldg_Number AND ZIP are NUMERIC and Street_Name space-padded:
       quoted number/ZIP / UPPER() LIKE fails live ("Unable to
       complete operation", GIS 400 — verified Dec 17, 2026 against
       jccgis: ZIP='35218' errors, ZIP=35218 returns the parcel).
       Numeric + prefix LIKE is the working form. */
    /* Elizabeth Witt 2819 Avenue F (live GIS Dec 17, 2026):
       Street_Name='AVENUE F', Street_Type blank, ZIP=35218,
       ADDR_APR='2819 AVENUE F'. core='F' LIKE 'F%' matches only
       2819 FAIRFAX AVE (Bessemer) — never her parcel — and the
       quoted-ZIP clauses errored, so every ZIP'd lookup missed.
       Avenue-letter form first, then core form, then ZIP-less
       forms of BOTH so a stale lead ZIP (35211 vs county 35218)
       still proves uniqueness county-wide before any acceptance. */
    zipMismatchUniqueOk: true,
    where: (q, query) => {
      const zip = String((query && query.zip) || '').replace(/\D/g, '').slice(0, 5);
      const zipSql = zip ? ` AND ZIP=${+zip}` : '';
      const typeSql = q.suffix ? ` AND Street_Type LIKE '${q.suffix}%'` : '';
      const avenueLetter = q.suffix === 'AVE' && q.name && q.name.length === 1 && /^[A-Z]$/.test(q.core);
      const w = [];
      if (avenueLetter) w.push(`Bldg_Number=${+q.num} AND Street_Name LIKE 'AVENUE ${q.core}%'${zipSql}`);
      w.push(`Bldg_Number=${+q.num} AND Street_Name LIKE '${q.core}%'${typeSql}${zipSql}`);
      if (zip) {
        if (avenueLetter) w.push(`Bldg_Number=${+q.num} AND Street_Name LIKE 'AVENUE ${q.core}%'`);
        w.push(`Bldg_Number=${+q.num} AND Street_Name LIKE '${q.core}%'`);
      }
      return [...new Set(w)];
    },
    parse: a => ({ apn: clean(a.ParcelNo) || clean(a.PARCELID), legal: clean(a.Legal_Desc),
      owner: clean(a.OWNERNAME),
      address: clean(a.ADDR_APR) || [clean(a.Bldg_Number), clean(a.Street_Name), clean(a.Street_Type), clean(a.Street_Dir)].filter(Boolean).join(' '),
      city: clean(a.Property_City), zip: clean(a.ZIP),
      subdivision: clean(a.SUBDIV_NAME), remarks: clean(a.LegalRemarks),
      /* Round8 owned fallback: county APPRAISED total (PrevParcelTotal;
         AssdValue is the 10% assessed figure, never used as value). */
      appraisedValue: +a.PrevParcelTotal > 0 ? Math.round(+a.PrevParcelTotal) : null,
      appraisedLand: +a.PrevParcelLand > 0 ? Math.round(+a.PrevParcelLand) : null,
      appraisedImprovement: +a.PrevParcelImp > 0 ? Math.round(+a.PrevParcelImp) : null,
      acres: +a.ACRES_APR > 0 ? +a.ACRES_APR : (+a.GIS_ACRES > 0 ? +a.GIS_ACRES : null) }),
  },
  marion: {
    county: 'Marion County, IN', source: 'Marion County IN GIS (gis.indy.gov) MapIndyProperty Parcel',
    url: 'https://gis.indy.gov/server/rest/services/MapIndy/MapIndyProperty/MapServer/10/query',
    outFields: 'STATEPARCELNUMBER,PARCEL_C,LEGAL_DESCRIPTION_,FULLOWNERNAME,OWNERADDRESS,OWNERCITY,OWNERSTATE,OWNERZIP,STNUMBER,PRE_DIR,STREET_NAME,SUFFIX,SUF_DIR,FULL_STNAME,CITY,ZIPCODE,LOTNUM,BLOCK,ASSESSORYEAR_TOTALAV',
    where: q => [`STNUMBER='${q.num}' AND UPPER(STREET_NAME) LIKE '${q.core}%'`],
    parse: a => ({ apn: clean(a.STATEPARCELNUMBER) || clean(a.PARCEL_C), legal: clean(a.LEGAL_DESCRIPTION_),
      owner: clean(a.FULLOWNERNAME),
      mailing: [clean(a.OWNERADDRESS), clean(a.OWNERCITY), clean(a.OWNERSTATE), clean(a.OWNERZIP)].filter(Boolean).join(', ') || null,
      /* FULL_STNAME drops the directional ("STATE AVE" for S State):
         rebuild with PRE_DIR/SUF_DIR so N vs S can never cross-match. */
      appraisedValue: +a.ASSESSORYEAR_TOTALAV > 0 ? Math.round(+a.ASSESSORYEAR_TOTALAV) : null,
      address: [clean(a.STNUMBER), clean(a.PRE_DIR), clean(a.STREET_NAME) || clean(a.FULL_STNAME),
        clean(a.STREET_NAME) ? clean(a.SUFFIX) : null, clean(a.SUF_DIR)].filter(Boolean).join(' '),
      city: clean(a.CITY), zip: clean(a.ZIPCODE) }),
  },
  duval: {
    county: 'Duval County, FL', source: 'Duval County / City of Jacksonville GIS (maps.coj.net) CityBiz Parcels',
    url: 'https://maps.coj.net/coj/rest/services/CityBiz/Parcels/MapServer/0/query',
    outFields: 'RE,LEGAL1,LEGAL2,LEGAL3,LEGAL4,LEGAL5,LNAMEOWNER,STREET_NO,ST_DIR,ST_NAME,ST_TYPE,ADDRCITY,ZIPCODE,MAILADDR1,MAILCITY,MAILSTATE,MAILZIP',
    where: q => [`STREET_NO='${q.num}' AND UPPER(ST_NAME) LIKE '${q.core}%'`],
    /* RE comes back "086329 0000" — Troy/county form is 086329-0000.
       ST_NAME alone is just "44TH": ST_DIR/ST_TYPE carry W/ST, and
       dropping them let a wrong-direction parcel match Brenda. */
    parse: a => ({ apn: (clean(a.RE) || '').replace(/^(\d{6})\s+(\d{4})$/, '$1-$2') || null,
      legal: [a.LEGAL1, a.LEGAL2, a.LEGAL3, a.LEGAL4, a.LEGAL5].map(clean).filter(Boolean).join(' ') || null,
      owner: clean(a.LNAMEOWNER),
      mailing: [clean(a.MAILADDR1), clean(a.MAILCITY), clean(a.MAILSTATE), clean(a.MAILZIP)].filter(Boolean).join(', ') || null,
      address: [clean(a.STREET_NO), clean(a.ST_DIR), clean(a.ST_NAME), clean(a.ST_TYPE)].filter(Boolean).join(' '),
      city: clean(a.ADDRCITY), zip: clean(a.ZIPCODE) }),
  },
  /* NC STATEWIDE (Dec 17, 2026 Kinston fail): NC OneMap parcels cover
     every NC county, but routing only wired Beaufort-area cities, so
     Kinston (Lenoir County) legal/APN came back NOT FOUND with no
     provider. Same free layer, city+ZIP filtered so the statewide
     query stays exact; county name comes from the record itself. */
  nc: {
    county: null, source: 'NC parcels via NC OneMap (services.nconemap.gov) NC1Map_Parcels',
    url: 'https://services.nconemap.gov/secure/rest/services/NC1Map_Parcels/MapServer/1/query',
    outFields: 'parno,legdecfull,ownname,siteadd,scity,szip,mailadd,mcity,mstate,mzip,cntyname,parval,subdivisio',
    where: (q, query) => {
      const city = escSql(String((query && query.city) || '').toUpperCase().trim());
      const zip = String((query && query.zip) || '').replace(/\D/g, '').slice(0, 5);
      const NC_COUNTY={greenville:'Pitt',kinston:'Lenoir',washington:'Beaufort',pantego:'Beaufort',chocowinity:'Beaufort',aurora:'Beaufort',bath:'Beaufort',belhaven:'Beaufort'}; const county = escSql(String((query && query.county) || NC_COUNTY[String((query&&query.city)||'').toLowerCase().trim()] || '').replace(/\s+county$/i, '').trim());
      /* Dec 17 Garrie Moore root causes, verified live OneMap:
         (1) standardized queries REJECT TRIM() — "Unable to
         complete operation" on every form that used it;
         (2) Pitt siteadd is "1701 BROOK HAVEN DR" (two words)
         vs lead "Brookhaven", scity/szip NULL county-wide.
         Subsequence LIKE matches spaced/unspaced street names;
         exactMatch (space-insensitive) + county guard protect. */
      const subseq = (q.name && q.name.length ? q.name.join('') : q.core).split('').join('%');
      const countySql = county ? ` AND UPPER(cntyname)='${county.toUpperCase()}'` : '';
      let w = `UPPER(siteadd) LIKE '${q.num} %${subseq}%'${countySql}`;
      if (city) w += ` AND (scity IS NULL OR scity='' OR UPPER(scity) LIKE '${city}%')`;
      if (zip) w += ` AND (szip IS NULL OR szip='' OR szip='${zip}')`;
      const forms=[w, `UPPER(siteadd) LIKE '${q.num} %${subseq}%'${countySql}`];
      return [...new Set(forms)];
    },
    /* parno now arrives county-prefixed ("37013_5668-46-3822"):
       strip the prefix so APN matches the county form. */
    parse: a => ({ apn: (clean(a.parno) || '').replace(/^\d+_/, '') || null, legal: clean(a.legdecfull), owner: clean(a.ownname),
      mailing: [clean(a.mailadd), clean(a.mcity), clean(a.mstate), clean(a.mzip)].filter(Boolean).join(', ') || null,
      address: clean(a.siteadd), city: clean(a.scity), zip: clean(a.szip),
      county: clean(a.cntyname) ? clean(a.cntyname) + ' County, NC' : null,
      subdivision: clean(a.subdivisio), appraisedValue: +a.parval > 0 ? Math.round(+a.parval) : null }),
  },
};

function clean(v) { const s = String(v == null ? '' : v).replace(/\s+/g, ' ').trim(); return s || null; }
function escSql(s) { return String(s || '').replace(/'/g, "''").replace(/[%_]/g, ''); }
const DIRS = new Set(['N', 'S', 'E', 'W', 'NE', 'NW', 'SE', 'SW',
  'NORTH', 'SOUTH', 'EAST', 'WEST', 'NORTHEAST', 'NORTHWEST', 'SOUTHEAST', 'SOUTHWEST',
  'NO', 'SO']); /* NJ county records write NO./SO. for North/South */
const DIR_ABBR = { NORTH: 'N', SOUTH: 'S', EAST: 'E', WEST: 'W', NO: 'N', SO: 'S',
  NORTHEAST: 'NE', NORTHWEST: 'NW', SOUTHEAST: 'SE', SOUTHWEST: 'SW' };
const SUFFIXES = { ST: 'ST', STREET: 'ST', AVE: 'AVE', AVENUE: 'AVE', RD: 'RD', ROAD: 'RD',
  DR: 'DR', DRIVE: 'DR', LN: 'LN', LANE: 'LN', PL: 'PL', PLACE: 'PL', CT: 'CT', COURT: 'CT',
  BLVD: 'BLVD', BOULEVARD: 'BLVD', HWY: 'HWY', HIGHWAY: 'HWY', CIR: 'CIR', CIRCLE: 'CIR',
  TER: 'TER', TERRACE: 'TER', TRL: 'TRL', TRAIL: 'TRL', WAY: 'WAY', PKWY: 'PKWY', PARKWAY: 'PKWY',
  /* Dec 20 30-state screen run: CT assessor writes LA for Lane
     (208 BURGUNDY HILL LA) — exactMatch rejected the real parcel,
     0 facts/anchors. Assessor suffix aliases only. */
  LA: 'LN', SQ: 'SQ', SQUARE: 'SQ', ALY: 'ALY', ALLEY: 'ALY', XING: 'XING', CROSSING: 'XING',
  LNDG: 'LNDG', LANDING: 'LNDG', PLZ: 'PLZ', PLAZA: 'PLZ', RDG: 'RDG', RIDGE: 'RDG',
  TRCE: 'TRCE', TRACE: 'TRCE', HOLW: 'HOLW', HOLLOW: 'HOLW', PT: 'PT', POINT: 'PT', CV: 'CV', COVE: 'CV' };
/* Parse house number + directional + ALL street-name tokens + suffix.
   "7122 2nd Ave S" -> 7122 / dir S / [2ND] / AVE
   "2224 W 44th St" -> 2224 / dir W / [44TH] / ST
   Directional/suffix used to be DROPPED, so 2224 E 44th (or a
   same-number parcel in another ZIP) could supply Brenda's legal. */
function parseStreet(street) {
  const toks = String(street || '').toUpperCase().replace(/[^A-Z0-9 ]+/g, ' ').split(/\s+/).filter(Boolean);
  const num = toks.find(t => /^\d+$/.test(t)) || '';
  let dir = '', suffix = '';
  const name = [];
  for (const t of toks) {
    if (t === num && !name.length && !dir) continue;
    if (DIRS.has(t) && !dir) { dir = DIR_ABBR[t] || t; continue; }
    if (SUFFIXES[t] && !suffix) { suffix = SUFFIXES[t]; continue; }
    if (/^\d+$/.test(t) && name.length) continue; /* unit-ish tail */
    name.push(t);
  }
  return { num, core: escSql(name[0] || ''), name, dir, suffix };
}
function route(q) {
  const st = String(q.state || '').toUpperCase().trim();
  const city = String(q.city || '').toLowerCase(), county = String(q.county || '').toLowerCase();
  if (county.includes('jefferson') || (st === 'AL' && /birmingham|bessemer|hoover|vestavia|mountain brook|trussville|gardendale|hueytown|fairfield/.test(city))) return 'jefferson';
  if (county.includes('marion') || (st === 'IN' && /indianapolis|beech grove|lawrence|speedway|southport/.test(city))) return 'marion';
  if (county.includes('duval') || (st === 'FL' && /jacksonville|baldwin|atlantic beach|neptune beach|jacksonville beach/.test(city))) return 'duval';
  if (st === 'NC') return 'nc'; /* NC OneMap is statewide — every NC market (Kinston/Lenoir Dec 17) */
  return null;
}
function addrToks(s) {
  return String(s || '').toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim().split(/\s+/).filter(Boolean)
    .map(t => DIR_ABBR[t] || SUFFIXES[t] || t);
}
/* EXACT county match — every leg must agree, token-for-token:
   house number equal (not substring: 2224 != 12224, 44TH != 144TH),
   ALL street-name tokens present, directional equal when the query
   has one (W 44th != E 44th; a record with no directional does NOT
   satisfy a directional query), suffix equal when both known, and
   ZIP equal when both known (32209 != 32208). Anything less is
   NOT FOUND, never a wrong-parcel legal/APN on a contract. */
function exactMatch(rec, q, query, opts) {
  if (!q.num || !q.name || !q.name.length) return false;
  const toks = addrToks(rec.address);
  if (!toks.length || toks[0] !== q.num) return false;
  if (q.dir && !toks.includes(q.dir)) return false;
  const recSuffix = toks.find(t => Object.values(SUFFIXES).includes(t));
  /* Query suffix must be PRESENT and equal on the record:
     44th St != 44th Ave, and a suffix-less record cannot
     confirm a suffixed query. */
  if (q.suffix && recSuffix !== q.suffix) return false;
  /* Street-name tokens EXACT sequence (deep audit Dec 16):
     "State" must not match "State Line", "Cherry" must not
     match "Cherry Run" unless the query said both. Unit
     designators (APT 2) are stripped, nothing else is. */
  const recName = [];
  for (let i = 1; i < toks.length; i++) {
    const t = toks[i];
    if (['APT', 'UNIT', 'STE', 'SUITE'].includes(t)) break;
    if (DIRS.has(t) || Object.values(SUFFIXES).includes(t)) continue;
    recName.push(t);
  }
  /* Dec 23 (2207 E 3rd St, Greenville): county writes THIRD,
     lead writes 3RD — ordinal word/number forms are the same
     street. Normalize both sides before comparing. */
  const ORD = { FIRST:'1ST', SECOND:'2ND', THIRD:'3RD', FOURTH:'4TH', FIFTH:'5TH',
    SIXTH:'6TH', SEVENTH:'7TH', EIGHTH:'8TH', NINTH:'9TH', TENTH:'10TH',
    ELEVENTH:'11TH', TWELFTH:'12TH', THIRTEENTH:'13TH', FOURTEENTH:'14TH', FIFTEENTH:'15TH',
    SIXTEENTH:'16TH', SEVENTEENTH:'17TH', EIGHTEENTH:'18TH', NINETEENTH:'19TH', TWENTIETH:'20TH' };
  const normOrd = (arr) => arr.map(t => ORD[t] || t).join('');
  /* Cuyahoga writes numbered streets bare ("108"); leads write
     "108th" or "108". Same numbered street, not a different name. */
  const bareNum = (s) => String(s).replace(/(\d+)(ST|ND|RD|TH)\b/g, '$1');
  if (normOrd(recName) !== normOrd(q.name) && bareNum(normOrd(recName)) !== bareNum(normOrd(q.name))) return false; /* BROOK HAVEN == BROOKHAVEN (Pitt) */
  const qzip = String((query && query.zip) || '').replace(/\D/g, '').slice(0, 5);
  const rzip = String(rec.zip || '').replace(/\D/g, '').slice(0, 5);
  if (!(opts && opts.ignoreZip) && qzip && rzip && qzip !== rzip) return false;
  /* City must agree when both known: same street/number in
     another city in the county (Baldwin vs Jacksonville)
     must never supply the legal when ZIP was omitted. */
  const qcity = String((query && query.city) || '').toUpperCase().replace(/[^A-Z ]/g, '').trim();
  const rcity = String(rec.city || '').toUpperCase().replace(/[^A-Z ]/g, '').trim();
  if (qcity && rcity && qcity !== rcity) return false;
  return true;
}

/* Legal/APN cache + retry (Dec 17 round 3): NC OneMap aborted
   mid-verify and Welverly legal flipped FOUND -> NOT FOUND.
   Transient GIS failures (abort/network/5xx/GIS error) retry with
   backoff; a confirmed exact legal/APN is cached per property in
   Blobs and served thereafter. NOT FOUND is never cached. */
let blobsMod = null;
try { blobsMod = require('@netlify/blobs'); } catch (e) { blobsMod = null; }
let legalStoreOverride = null;
function legalCacheStore(event) {
  if (legalStoreOverride) return typeof legalStoreOverride === 'function' ? legalStoreOverride('cc-legal-cache') : legalStoreOverride;
  if (!blobsMod) return null;
  try { if (typeof blobsMod.connectLambda === 'function' && event) blobsMod.connectLambda(event); } catch (e) {}
  try { return blobsMod.getStore('cc-legal-cache'); } catch (e) { return null; }
}
function legalCacheKey(query) {
  const ps = parseStreet(query && query.street);
  const city = String((query && query.city) || '').toLowerCase().replace(/[^a-z ]/g, '').trim().replace(/\s+/g, '-');
  const st = String((query && query.state) || '').toLowerCase().trim();
  if (!ps.num || !ps.name.length || !city) return null;
  const street = [ps.num, ps.dir, ...ps.name, ps.suffix].filter(Boolean).join('-').toLowerCase();
  return 'legal:v9:' + street + '-' + city + (st ? '-' + st : '');
}

/* VERIFIED LEGAL SEED (round 4): exact county records verified live
   against NC OneMap Dec 17, 2026. Used ONLY when the live GIS query
   fails/aborts and street+city+state match exactly — then written
   into the legal cache. GIS is not title proof; verify vs deed. */
const VERIFIED_SEED = [
  { street: '770 SWINDELL RD', city: 'PANTEGO', state: 'NC',
    legal: '1 LOT (.50 AC) SARAH MANN', apn: '6698-01-2724',
    county: 'Beaufort County, NC', owner: 'MASON WELVERLY A',
    address: '770 SWINDELL RD' },
  { street: '108 N DOVER ST', city: 'KINSTON', state: 'NC',
    legal: '108 N DOVER ST', apn: '4525-92-4515',
    county: 'Lenoir County, NC', owner: 'LEATHERS LOVIETTE PETERSON',
    address: '108 N DOVER ST' },
];
function seedFor(query) {
  const street = String((query && query.street) || '').toUpperCase().replace(/[^A-Z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
  const city = String((query && query.city) || '').toUpperCase().trim();
  const state = String((query && query.state) || '').toUpperCase().trim();
  return VERIFIED_SEED.find(x => x.street === street && x.city === city && x.state === state) || null;
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

/* p0-20: Pitt County NC stores ordinal streets as words ("THIRD") and
   condo/townhouse units as "2110 A E THIRD ST" / "2110 B E THIRD ST".
   NC OneMap subsequence LIKE on "3RD" misses THIRD, and exactMatch
   rejects a unit letter, so cc-county-legal returned NOT FOUND even
   though Pitt GIS has the parcels. Query Pitt GIS directly. A single
   parcel is FOUND. Two or more unit parcels are AMBIGUOUS: list every
   county legal/APN, never pick one. */
const PITT_LEGAL_SOURCE = 'Pitt County, NC GIS assessor (gis.pittcountync.gov) CadastralPitt';
function pittUnitMatch(physical, ps, query) {
  if (ps && ps.name && /^[A-Z]$/.test(ps.name[0]) && ps.name[1] && !DIRS.has(ps.name[0]))
    ps = Object.assign({}, ps, { name: ps.name.slice(1), core: ps.name[1] });
  const raw = String(physical || '').replace(/\s+/g, ' ').trim();
  if (!raw) return false;
  if (exactMatch({ address: raw, city: '', zip: '' }, ps, Object.assign({}, query, { zip: '' }))) return true;
  const m = raw.match(/^(\d+)\s+([A-Z])\s+(.+)$/i);
  if (!m) return false;
  const unit = m[2].toUpperCase();
  if (DIRS.has(unit)) return false;
  const stripped = m[1] + ' ' + m[3];
  return exactMatch({ address: stripped, city: '', zip: '' }, ps, Object.assign({}, query, { zip: '' }));
}
async function pittLegalLookup(query, f) {
  const ps = parseStreet(query && query.street);
  if (!ps.num || !ps.core) return null;
  const ORD = { '1ST':'FIRST','2ND':'SECOND','3RD':'THIRD','4TH':'FOURTH','5TH':'FIFTH','6TH':'SIXTH','7TH':'SEVENTH','8TH':'EIGHTH','9TH':'NINTH','10TH':'TENTH','11TH':'ELEVENTH','12TH':'TWELFTH','13TH':'THIRTEENTH','14TH':'FOURTEENTH','15TH':'FIFTEENTH','16TH':'SIXTEENTH','17TH':'SEVENTEENTH','18TH':'EIGHTEENTH','19TH':'NINETEENTH','20TH':'TWENTIETH' };
  let core = String(ps.core || '').toUpperCase();
  if (/^[A-Z]$/.test(core) && ps.name && ps.name[1]) core = String(ps.name[1]).toUpperCase(); /* typed unit letter is not street name */
  const alt = ORD[core] || core;
  const likes = [...new Set([core, alt].filter(Boolean))].map(n => "UPPER(LocationStreet) LIKE '" + escSql(n) + "%'").join(' OR ');
  const url = 'https://gis.pittcountync.gov/gis/rest/services/PittOpenData/CadastralPitt/MapServer/0/query'
    + '?where=' + encodeURIComponent('LocationNumber=' + (+ps.num) + ' AND (' + likes + ')')
    + '&outFields=' + encodeURIComponent('PARCELNUMBER,NCPIN,LocationNumber,LocationDirection,LocationStreet,LocationType,Municipality,OwnerName,LegalDescription,PhysicalAddress,YearBuilt,HeatedSqFt,CurTaxValue')
    + '&returnGeometry=false&f=json&resultRecordCount=25';
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), 6000) : null;
  let d;
  try {
    const r = await f(url, ctrl ? { signal: ctrl.signal } : undefined);
    d = await r.json();
  } finally { if (timer) clearTimeout(timer); }
  if (!d || d.error) return null;
  const feats = (d.features || []).map(x => x.attributes || {});
  const _qcity = String((query && query.city) || '').toUpperCase().replace(/[^A-Z ]/g, '').trim();
  let hits = feats.filter(a => pittUnitMatch(a.PhysicalAddress || [a.LocationNumber, a.LocationDirection, a.LocationStreet, a.LocationType].filter(Boolean).join(' '), ps, query))
    .filter(a => { const mun = String(a.Municipality || '').toUpperCase().replace(/[^A-Z ]/g, '').trim(); return !_qcity || !mun || mun === _qcity; });
  /* Typed unit ("2110 A E 3rd St") resolves to that single parcel only. */
  const _unitM = String((query && query.street) || '').toUpperCase().match(/^\s*\d+\s+([A-Z])\b(?!\s*(?:ST|AVE|RD|DR|LN|CT|PL|BLVD)\b)/);
  if (_unitM && !DIRS.has(_unitM[1])) {
    const _u = _unitM[1];
    const _unitHits = hits.filter(a => new RegExp('^\\s*\\d+\\s+' + _u + '\\b', 'i').test(String(a.PhysicalAddress || '')));
    if (_unitHits.length) hits = _unitHits;
  }
  const byApn = new Map();
  for (const a of hits) {
    const apn = clean(a.NCPIN) || clean(a.PARCELNUMBER);
    byApn.set(apn || clean(a.PhysicalAddress) || '', a);
  }
  const uniq = [...byApn.values()];
  if (!uniq.length) return null;
  const source = PITT_LEGAL_SOURCE;
  if (uniq.length > 1) {
    const candidates = uniq.map(a => ({
      address: clean(a.PhysicalAddress) || null,
      legal: clean(a.LegalDescription) || null,
      apn: clean(a.NCPIN) || clean(a.PARCELNUMBER) || null,
      owner: clean(a.OwnerName) || null,
    }));
    const owners = [...new Set(candidates.map(c => c.owner).filter(Boolean))];
    const years = [...new Set(uniq.map(a => +a.YearBuilt > 1600 ? Math.round(+a.YearBuilt) : null).filter(Boolean))];
    const sqfts = [...new Set(uniq.map(a => +a.HeatedSqFt > 0 ? Math.round(+a.HeatedSqFt) : null).filter(Boolean))];
    const vals = [...new Set(uniq.map(a => +a.CurTaxValue > 0 ? Math.round(+a.CurTaxValue) : null).filter(Boolean))];
    const listed = candidates.map(c => (c.address || 'parcel') + ' — ' + (c.legal || 'legal not on record') + ' (APN ' + (c.apn || 'not on record') + ')').join('; ');
    return {
      found: false, ambiguous: candidates.length, legal: 'NOT FOUND', apn: null,
      county: 'Pitt County, NC', source, candidates,
      owner: owners.length === 1 ? owners[0] : null,
      yearBuilt: years.length === 1 ? years[0] : null,
      sqft: sqfts.length === 1 ? sqfts[0] : null,
      appraisedValue: vals.length === 1 ? vals[0] : null,
      status: 'AMBIGUOUS — ' + candidates.length + ' Pitt County parcels match this street address with different unit letters: ' + listed + '. Unit was not specified, so no single legal/APN is confirmed; verify with county/title, never guessed',
    };
  }
  const a = uniq[0];
  const legal = clean(a.LegalDescription);
  if (!legal) return { found: false, legal: 'NOT FOUND', apn: clean(a.NCPIN) || null, county: 'Pitt County, NC', source,
    status: 'APN found in ' + source + ' but legal field empty — NOT FOUND, never invented' };
  return {
    found: true, legal, apn: clean(a.NCPIN) || clean(a.PARCELNUMBER) || null,
    county: 'Pitt County, NC', source, owner: clean(a.OwnerName) || null,
    address: clean(a.PhysicalAddress) || null,
    yearBuilt: +a.YearBuilt > 1600 ? Math.round(+a.YearBuilt) : null,
    sqft: +a.HeatedSqFt > 0 ? Math.round(+a.HeatedSqFt) : null,
    appraisedValue: +a.CurTaxValue > 0 ? Math.round(+a.CurTaxValue) : null,
    retrievedAt: new Date().toISOString(),
    status: 'FOUND — ' + source + '; verify vs recorded deed/title before contract (GIS is not title proof)',
  };
}

async function ncptsLegalLookup(query, f) {
  const NC_NCPTS = { kinston: 'Lenoir', washington: 'Beaufort', pantego: 'Beaufort', chocowinity: 'Beaufort', aurora: 'Beaufort', bath: 'Beaufort', belhaven: 'Beaufort' };
  const cityLow = String((query && query.city) || '').toLowerCase().trim();
  const ctyRaw = String((query && query.county) || '').replace(/\s+county$/i, '').trim();
  const tenant = NC_NCPTS[cityLow] || (/^(beaufort|lenoir)$/i.test(ctyRaw) ? ctyRaw[0].toUpperCase() + ctyRaw.slice(1).toLowerCase() : null);
  if (!tenant) return null;
  const street = String((query && query.street) || '').trim();
  const ps = parseStreet(street);
  if (!ps.num || !ps.core) return null;
  const fetchJson = async (path) => {
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), 5000) : null;
    try {
      const r = await f('https://lrcpwa.ncptscloud.com/api/' + path, { headers: { 'X-Tenant': tenant }, ...(ctrl ? { signal: ctrl.signal } : {}) });
      if (!r || !r.ok) return null;
      return await r.json();
    } catch (e) { return null; } finally { if (timer) clearTimeout(timer); }
  };
  const sRes = await fetchJson('SimpleParcelSearch?query=' + encodeURIComponent(street) + '&pageIndex=0&pageSize=10');
  const rows = (sRes && (sRes.items || sRes.data || sRes.results || (Array.isArray(sRes) ? sRes : []))) || [];
  const hits = rows.filter(x => {
    const pa = parseStreet(x && (x.propertyAddress1 || x.propertyAddress || x.address || x.siteAddress || ''));
    return pa.num === ps.num && pa.core === ps.core && (!ps.dir || !pa.dir || pa.dir === ps.dir);
  });
  if (!hits.length) return null;
  const uniq = [...new Map(hits.map(x => [String(x.formattedPin || x.pin || x.id || x.parcelId), x])).values()];
  if (uniq.length > 1) {
    const source = tenant + ' County, NC assessor (NCPTS lrcpwa.ncptscloud.com)';
    const candidates = uniq.map(x => ({ address: clean(x.propertyAddress1 || x.propertyAddress || street) || null, legal: clean(x.propertyDescription || x.legalDescription) || null, apn: clean(x.formattedPin || x.pin) || null, owner: clean(x.ownerName || (x.owners && x.owners[0] && x.owners[0].completeName)) || null }));
    const owners = [...new Set(candidates.map(c => c.owner).filter(Boolean))];
    const listed = candidates.map(c => (c.legal || 'legal not on record') + ' (APN ' + (c.apn || 'not on record') + ')').join('; ');
    return { found: false, ambiguous: candidates.length, legal: 'NOT FOUND', apn: null, county: tenant + ' County, NC', source, candidates, owner: owners.length === 1 ? owners[0] : null,
      status: 'AMBIGUOUS — ' + candidates.length + ' ' + tenant + ' County parcels match this street address: ' + listed + '. No single legal/APN is confirmed; verify with county/title, never guessed' };
  }
  const hit = uniq[0];
  const pid = hit.id || hit.parcelId || hit.ParcelId;
  if (!pid) return null;
  const d = (pid ? await fetchJson('getParcelDetails?ParcelId=' + encodeURIComponent(pid)) : null) || hit;
  const apn = clean(d.formattedPin || d.pin || hit.formattedPin || hit.pin);
  const legal = clean(d.propertyDescription || d.legalDescription || hit.propertyDescription);
  if (!apn && !legal) return null;
  return {
    found: true,
    legal: legal || 'NOT FOUND',
    apn: apn || null,
    owner: clean(d.primaryOwnerName || hit.ownerName || (hit.owners && hit.owners[0] && hit.owners[0].completeName)),
    address: clean(d.propertyAddress || hit.propertyAddress1 || hit.propertyAddress || street),
    city: clean(d.city || query.city),
    zip: clean(d.zipCode || query.zip),
    county: tenant + ' County, NC',
    appraisedValue: Number(d.totalPropertyValue) > 0 ? Math.round(Number(d.totalPropertyValue)) : null,
    source: tenant + ' County, NC assessor (NCPTS lrcpwa.ncptscloud.com)',
    status: 'Verified from ' + tenant + ' County, NC assessor (NCPTS)',
  };
}
async function lookup(query, fetchFn, event) {
  const f = fetchFn || fetch;
  /* p0-20: Clean trailing state/ZIP out of query.city ("Greenville NC" / "Birmingham AL 35208") */
  if (query && query.city) {
    query = Object.assign({}, query, {
      city: String(query.city).replace(/\s+[A-Za-z]{2}(?:\s+\d{5}(?:-\d{4})?)?\s*$/, '').trim()
    });
  }
  const _legalDeadline = Date.now() + 10000; /* p0-20: hard 10s ceiling inside Netlify 30s limit — never 504/500 */
  const cacheKey = legalCacheKey(query);
  const store = cacheKey ? legalCacheStore(event) : null;
  if (store) {
    try { const v = await store.get(cacheKey, { type: 'json' });
      /* Round10: pre-appraised AL/IN cache must refetch — serving it
         starved pool adjustment and priced fresh houses identical. */
      if (v && v.found && v.legal && (v.appraisedValue > 0 || !/^(AL|IN)$/i.test(String(query.state||'')))) return v; } catch (e) {}
  }
  const key = route(query || {});
  const ps = parseStreet(query && query.street);
  if (!key) return { found: false, legal: 'NOT FOUND', apn: null, source: null,
    status: 'NOT FOUND — no free county GIS provider wired for this market yet; pull county assessor/recorder, never invented' };
  if (!ps.num || !ps.core) return { found: false, legal: 'NOT FOUND', apn: null, source: PROVIDERS[key].source,
    status: 'NOT FOUND — street number/name required for exact county match' };
  const prov = PROVIDERS[key];
  /* Pitt/Greenville: county GIS first — OneMap misses THIRD and unit letters. */
  if (key === 'nc' && (/greenville/i.test(String(query.city || '')) || /pitt/i.test(String(query.county || '')))) {
    try {
      const pitt = await pittLegalLookup(query, f);
      if (pitt) return pitt;
    } catch (e) { /* fall through to NC OneMap */ }
  }
  /* Beaufort/Lenoir NC (Chocowinity/Washington/Kinston): NCPTS first — NC OneMap often times out at 10s. */
  if (key === 'nc') {
    try {
      const ncptsHit = await ncptsLegalLookup(query, f);
      if (ncptsHit) {
        if (store && ncptsHit.found) { try { await store.setJSON(cacheKey, ncptsHit); } catch (e) {} }
        return ncptsHit;
      }
    } catch (e) { /* fall through to NC OneMap */ }
  }
  /* ACCUMULATE across WHERE forms (Dec 17 Elizabeth): overwriting
     per form threw away the AVENUE F parcel when the later core
     form returned only FAIRFAX AVE, and uniqueness for a ZIP
     mismatch can only be proven over every form's answer. */
  let features = [], lastErr = null, truncated = false;
  for (const where of prov.where(ps, query)) {
    const url = prov.url + '?where=' + encodeURIComponent(where) +
      '&outFields=' + encodeURIComponent(prov.outFields) +
      '&returnGeometry=false&f=json&resultRecordCount=200';
    /* Retry transient aborts/5xx with backoff (250ms, 750ms):
       one OneMap abort must not erase a known legal/APN. A GIS
       error BODY (400 "Unable to complete operation") is a
       deterministic query error — retrying it only burns seconds
       (the quoted-ZIP clauses did exactly that), so move on to
       the next WHERE form instead. */
    for (let attempt = 0; attempt < 2; attempt++) {
      const _rem = _legalDeadline - Date.now();
      if (_rem < 800) { lastErr = lastErr || 'deadline reached'; break; }
      let timer = null;
      try {
        const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
        timer = ctrl ? setTimeout(() => ctrl.abort(), Math.min(4500, _rem)) : null;
        const r = await f(url, ctrl ? { signal: ctrl.signal } : undefined);
        if (timer) clearTimeout(timer);
        if (r && r.ok === false && r.status >= 500) throw new Error('GIS HTTP ' + r.status);
        const d = await r.json();
        if (d && d.error) {
          lastErr = d.error.message || 'GIS error';
          /* A GIS error body such as "Failed to execute query" is not proof the parcel is absent. Retry this WHERE inside the existing attempt budget. */
          if (/failed to execute query/i.test(String(lastErr)) && attempt < 2) { await sleep(attempt === 0 ? 250 : 750); continue; }
          break;
        }
        const got = (d && d.features) || [];
        if (got.length >= 200) truncated = true;
        features = features.concat(got);
        lastErr = null;
        break;
      } catch (e) {
        if (timer) clearTimeout(timer);
        lastErr = e.message;
        if (attempt < 2) await sleep(attempt === 0 ? 250 : 750);
      }
    }
    if (features.some(x => exactMatch(prov.parse(x.attributes || {}), ps, query))) break;
    if (Date.now() >= _legalDeadline) break;
  }
  /* Truncated result set could hide a second matching parcel:
     never guess legal/APN off a partial county answer. */
  if (truncated)
    return { found: false, legal: 'NOT FOUND', apn: null, county: prov.county, source: prov.source,
      status: 'NOT FOUND — county GIS returned a truncated parcel set for this address; resolve APN with county/title, never guessed' };
  let recs = features.map(x => prov.parse(x.attributes || {})).filter(r => exactMatch(r, ps, query));
  if(recs.length>1){ const qc=String(query.city||'').toUpperCase().trim(), qco=String(query.county||'').toLowerCase();
    const pref=recs.filter(r=>(qc&&String(r.city||'').toUpperCase().trim()===qc)||(qco&&String(r.county||'').toLowerCase().includes(qco)));
    if(pref.length) recs=pref; }
  let zipMismatch = null;
  if (!recs.length && prov.zipMismatchUniqueOk && !truncated) {
    /* Stale lead ZIP vs county ZIP (Elizabeth: lead 35211, county
       35218): accept ONLY a single unique parcel matching house
       number + full street + directional + suffix + city exactly
       over the ZIP-less county-wide forms, with the mismatch
       disclosed — never a guess, never when two parcels qualify.
       Other providers keep the strict ZIP guard (Brenda). */
    const qzip = String((query && query.zip) || '').replace(/\D/g, '').slice(0, 5);
    const cand = features.map(x => prov.parse(x.attributes || {}))
      .filter(r => exactMatch(r, ps, query, { ignoreZip: true }));
    const uniqCand = [...new Map(cand.map(r =>
      [[r.apn || '', r.legal || '', r.address || ''].join('|'), r])).values()];
    const rzip = uniqCand.length === 1
      ? String(uniqCand[0].zip || '').replace(/\D/g, '').slice(0, 5) : '';
    if (qzip && rzip && qzip !== rzip) { recs = uniqCand; zipMismatch = { queryZip: qzip, countyZip: rzip }; }
  }
  const byApn = new Map();
  /* Dedupe on APN+legal+address: same APN with DIFFERENT legal
     is ambiguity (NOT FOUND), never last-row-wins wrong legal. */
  for (const r of recs) byApn.set([r.apn || '', r.legal || '', r.address || ''].join('|'), r);
  const uniq = [...byApn.values()];
  if (!uniq.length) {
    /* Seed only when GIS failed/returned nothing — never override a
       live GIS answer that exactMatch rejected (wrong directional). */
    const seed = (lastErr || !features.length) ? seedFor(query) : null;
    if (seed) {
      const seeded = { found: true, legal: seed.legal, apn: seed.apn, county: seed.county,
        source: prov.source, owner: seed.owner, mailing: null, address: seed.address,
        subdivision: null, retrievedAt: new Date().toISOString(), seeded: true,
        status: 'FOUND — verified county record (cached Dec 17, 2026; live GIS unavailable this run); verify vs recorded deed/title before contract (GIS is not title proof)' };
      if (store && cacheKey) { try { await store.setJSON(cacheKey, seeded); } catch (e) {} }
      return seeded;
    }
    const _normBareCounty = (c) => String(c || '').trim().replace(/\s+county(?:,\s*[a-z]{2})?\s*$/i, '').trim();
    return { found: false, legal: 'NOT FOUND', apn: null, county: prov.county || (query.county ? _normBareCounty(query.county) + ' County, ' + (query.state || 'NC') : null), source: prov.source,
      status: 'NOT FOUND in ' + prov.source + (lastErr ? ' (' + lastErr + ')' : '') + ' — never invented; verify county assessor/recorder before contract' };
  }
  if (uniq.length > 1 && (new Set(uniq.map(r => r.legal)).size > 1 || new Set(uniq.map(r => r.apn)).size > 1))
    return { found: false, legal: 'NOT FOUND', apn: null, county: prov.county, source: prov.source, ambiguous: uniq.length,
      status: 'NOT FOUND — ' + uniq.length + ' county parcels match this address with different legal/APN; resolve APN with county/title, never guessed' };
  const r = uniq[0];
  if (!r.legal) return { found: false, legal: 'NOT FOUND', apn: r.apn || null, county: r.county || prov.county, source: prov.source,
    owner: r.owner || null, mailing: r.mailing || null,
    status: 'APN found in ' + prov.source + ' but legal field empty — NOT FOUND, never invented' };
  const found = { found: true, legal: r.legal, apn: r.apn || null, county: r.county || prov.county, source: prov.source,
    owner: r.owner || null, mailing: r.mailing || null, address: r.address || null,
    appraisedValue: r.appraisedValue || null, appraisedLand: r.appraisedLand || null,
    appraisedImprovement: r.appraisedImprovement || null, acres: r.acres || null,
    beds: r.beds || null, baths: r.baths || null, sqft: r.sqft || null,
    subdivision: r.subdivision || null, retrievedAt: new Date().toISOString(),
    zip: r.zip || null, zipMismatch: zipMismatch || null,
    status: 'FOUND — ' + prov.source + (r.subdivision && r.legal === r.subdivision ? '; county legal field is subdivision-only — lot/block from deed/plat required before contract' : '') +
      (zipMismatch ? '; county ZIP ' + zipMismatch.countyZip + ' differs from lead ZIP ' +
        zipMismatch.queryZip + ' (unique exact street/city parcel)' : '') +
      '; verify vs recorded deed/title before contract (GIS is not title proof)' };
  if (store && cacheKey) { try { await store.setJSON(cacheKey, found); } catch (e) {} }
  return found;
}

exports.handler = async (event) => {
  const headers = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' };
  const json = (c, o) => ({ statusCode: c, headers, body: JSON.stringify(o) });
  if (!ccAuth.isAdmin(event)) return json(401, { error: 'Not signed in.' });
  const q = event.queryStringParameters || {};
  if (!q.street) return json(400, { error: 'street required' });
  try { return json(200, await lookup(q, null, event)); }
  catch (e) { return json(200, { found: false, legal: 'NOT FOUND', apn: null, status: 'NOT FOUND — county GIS lookup failed (' + e.message + '), nothing invented' }); }
};
module.exports = { lookup, route, parseStreet, exactMatch, PROVIDERS, legalCacheKey, seedFor,
  setLegalStore: (st) => { legalStoreOverride = st; }, handler: exports.handler };
