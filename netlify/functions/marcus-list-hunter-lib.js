'use strict';
// netlify/functions/marcus-list-hunter-lib.js
// Marcus List Hunter v3 — Monday-only per-market/per-list distress-list pull,
// stacking, airtight dedupe/never-re-pull guard, fail-closed Blobs I/O,
// full cursor-paginated Contacts + Conversations opt-out/contacted checks,
// US Census Batch Geocoder ZIP enrichment, and staging into acc_leads.
//
// Safety invariants:
// 1. Writes ONLY to Blobs store 'acc_leads' (market:<id>, marcus-seen:<id>,
//    marcus-manifest, manual-leads). NEVER writes to 'cc-enrollments' or
//    'cc-conversations'. No SMS/dialer/nurture/skip-trace/workflow reads
//    'acc_leads', so staged leads can NEVER trigger outreach automation.
// 2. Phones are NEVER populated (phones: [], traced: false; no 1000 API;
//    waits for Jan 2 PropertyReach Core 60K trace + Troy's explicit OK).
// 3. Fail-closed Blobs reads: any store error aborts immediately with ZERO
//    writes; a failed read is NEVER treated as empty and can NEVER overwrite
//    existing data.
// 4. Full cursor pagination on cc-enrollments AND cc-conversations with NO
//    silent 1000-contact cap; if a deadline is hit before scanning all
//    contacts/conversations, the run fails closed with ZERO writes.
// 5. Persistent seen-house ledger (marcus-seen:<marketId>): any house once
//    staged or deleted in My Leads is sealed forever and never re-pulled.
// 6. Live writes gated by MARCUS_LIST_HUNTER_LIVE === '1' (off by default).

const crypto = require('crypto');

const ACC_LEADS_STORE = 'acc_leads';
const CONTACTS_STORE = 'cc-enrollments';
const CONVERSATIONS_STORE = 'cc-conversations';
const SEEN_KEY_PREFIX = 'marcus-seen:';
const MARKET_KEY_PREFIX = 'market:';
const MANUAL_LEADS_KEY = 'manual-leads';
const MANIFEST_KEY = 'marcus-manifest';
const SOURCE_TAG = 'marcus-list-hunter';
const STAGED_STATUS = 'Staged (Address Only)';

const MARKETS = {
  indianapolis: { id: 'indianapolis', label: 'Indianapolis', county: 'Marion County', state: 'IN', market: 'Indianapolis' },
  greenville: { id: 'greenville', label: 'Greenville', county: 'Pitt County', state: 'NC', market: 'Greenville' },
  birmingham: { id: 'birmingham', label: 'Birmingham', county: 'Jefferson County', state: 'AL', market: 'Birmingham' },
  jacksonville: { id: 'jacksonville', label: 'Jacksonville', county: 'Duval County', state: 'FL', market: 'Jacksonville' },
};

const LISTS = [
  'code violation',
  'probate',
  'tax delinquent',
  'fire damage',
  'water shutoff',
  'eviction',
  'bankruptcy',
  'pre-foreclosure',
];
const MANUAL_TAGS = ['driving for dollars'];

const SIGNAL_DISPLAY = {
  'pre-foreclosure': 'Pre-Foreclosure',
  'bankruptcy': 'Bankruptcy',
  'tax delinquent': 'Tax Delinquent',
  'code violation': 'Code Violations',
  'probate': 'Probate / Inherited',
  'eviction': 'Eviction',
  'water shutoff': 'Water Shutoff',
  'fire damage': 'Fire Damage',
  'driving for dollars': 'Driving for Dollars',
};

const SIGNAL_RANK = [
  'pre-foreclosure',
  'bankruptcy',
  'tax delinquent',
  'code violation',
  'probate',
  'eviction',
  'water shutoff',
  'driving for dollars',
  'fire damage',
];

const COURT_REASON = 'court records are search-only (no free bulk feed); bankruptcy dockets are PACER (paid) and the CourtListener API requires an account token';
const PREFORECLOSURE_REASONS = {
  indianapolis: 'Marion County lis pendens are in the recorder interactive online search and Indiana MyCase court search; no free bulk or API feed, and the index has no property street address',
  greenville: 'Pitt County lis pendens are in the Register of Deeds Cott eSearch, an interactive index search; no free bulk or API feed, and no property street address',
  birmingham: 'Jefferson County lis pendens are in the Probate Court Landmark Web official-records search, interactive only; no free bulk or API feed, and no property street address',
  jacksonville: 'Duval County lis pendens are in the Clerk Acclaim official-records search, which requires JavaScript and cookies and is interactive only; no free bulk or API feed, and no property street address',
};
const WATER_REASON = 'utility shutoff lists are not published as public data';

// Per-market/per-list scheduled sources — Monday-only (cron dow 1),
// staggered 5 min apart starting 6:00 AM EST / 11:00 UTC.
const SOURCES = [
  {
    id: 'indy-code',
    fnName: 'marcus-indy-code-scheduled',
    schedule: '0 11 * * 1',
    market: 'indianapolis',
    list: 'code violation',
    status: 'available',
    url: 'https://gis.indy.gov/server/rest/services/OpenData/OpenData_NonSpatial/MapServer/1',
    note: 'Indianapolis Code Enforcement Violations and Investigations (gis.indy.gov open data)',
  },
  {
    id: 'indy-tax',
    fnName: 'marcus-indy-tax-scheduled',
    schedule: '5 11 * * 1',
    market: 'indianapolis',
    list: 'tax delinquent',
    status: 'available',
    url: 'https://gis.indy.gov/server/rest/services/TaxSaleViewer/TaxSaleParcels_BuildingBlocks/MapServer/0',
    note: 'Marion County tax sale parcels (TaxSaleViewer), latest payable year, unresolved statuses only',
  },
  {
    id: 'pitt-tax',
    fnName: 'marcus-greenville-tax-scheduled',
    schedule: '10 11 * * 1',
    market: 'greenville',
    list: 'tax delinquent',
    status: 'available',
    url: 'https://gis.pittcountync.gov/gis/rest/services/PittOpenData/Tables/MapServer/9',
    note: 'Pitt County Delinquent Taxes table, joined to PittParcelsPOD (table 1) for the street address',
  },
  {
    id: 'bham-condemn',
    fnName: 'marcus-bham-code-scheduled',
    schedule: '15 11 * * 1',
    market: 'birmingham',
    list: 'code violation',
    status: 'available',
    url: 'https://gisweb.birminghamal.gov/arcgis/rest/services/Condemnation/ComplaintInsp/MapServer/0',
    note: 'Birmingham condemnation complaint inspections, status Posted or Will Post only',
  },
  {
    id: 'bham-burned',
    fnName: 'marcus-bham-fire-scheduled',
    schedule: '20 11 * * 1',
    market: 'birmingham',
    list: 'fire damage',
    status: 'available',
    url: 'https://gisweb.birminghamal.gov/arcgis/rest/services/Condemnation/Residential_Exception_Inspection/MapServer/0',
    note: 'Birmingham residential condemnation inspections with Burned_Percentage > 0, excluding closed/demolished/void (low priority unless stacked)',
  },
];

const NOT_AVAILABLE = [];
for (const m of Object.keys(MARKETS)) {
  for (const l of LISTS) {
    if (SOURCES.some((s) => s.market === m && s.list === l)) continue;
    let reason;
    if (l === 'probate' || l === 'eviction' || l === 'bankruptcy') reason = COURT_REASON;
    else if (l === 'water shutoff') reason = WATER_REASON;
    else if (m === 'jacksonville' && l !== 'pre-foreclosure') reason = 'no free public machine-readable feed found; Jacksonville code compliance has no open GIS layer, and Duval delinquent taxes are sold via lienhub (HTTP 403 to automated fetch) or by paid data request';
    else if (m === 'greenville' && l === 'code violation') reason = 'Greenville/Pitt GIS publishes code-enforcement zones only, not case records';
    else if (m === 'birmingham' && l === 'tax delinquent') reason = 'Jefferson County delinquent parcel list is on jccal.org, which returned HTTP 403 (Cloudflare) to automated fetch; no GIS delinquency layer found';
    else if (l === 'fire damage') reason = 'no free public fire-damage property list found for this county';
    else if (l === 'pre-foreclosure') reason = PREFORECLOSURE_REASONS[m];
    else reason = 'no free public machine-readable source found';
    NOT_AVAILABLE.push({ market: m, list: l, status: 'not-available', reason });
  }
}

// ---------- normalization (airtight address+zip + parcel) ----------
const SUFFIX_MAP = {
  STREET: 'ST', STR: 'ST', ST: 'ST',
  AVENUE: 'AVE', AV: 'AVE', AVE: 'AVE',
  ROAD: 'RD', RD: 'RD',
  DRIVE: 'DR', DRV: 'DR', DR: 'DR',
  LANE: 'LN', LN: 'LN',
  COURT: 'CT', CRT: 'CT', CT: 'CT',
  CIRCLE: 'CIR', CIR: 'CIR',
  BOULEVARD: 'BLVD', BLVD: 'BLVD',
  PLACE: 'PL', PL: 'PL',
  TERRACE: 'TER', TERR: 'TER', TER: 'TER',
  TRAIL: 'TRL', TRL: 'TRL',
  PARKWAY: 'PKWY', PKY: 'PKWY', PKWY: 'PKWY',
  HIGHWAY: 'HWY', HWY: 'HWY',
  PLAZA: 'PLZ', PLZ: 'PLZ',
  ALLEY: 'ALY', ALY: 'ALY',
  WAY: 'WAY',
  PIKE: 'PIKE',
  SQUARE: 'SQ', SQ: 'SQ',
  POINT: 'PT', PT: 'PT',
  CROSSING: 'XING', XING: 'XING',
};
const DIR_MAP = {
  NORTH: 'N', SOUTH: 'S', EAST: 'E', WEST: 'W',
  NORTHEAST: 'NE', NORTHWEST: 'NW', SOUTHEAST: 'SE', SOUTHWEST: 'SW',
  'N.E': 'NE', 'N.W': 'NW', 'S.E': 'SE', 'S.W': 'SW',
};

function clean(v, n) {
  return String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, n || 200);
}

function normStreet(s) {
  let out = String(s || '').toUpperCase();
  out = out.replace(/[.,#;:'"()\/\-]+/g, ' ').replace(/\s+/g, ' ').trim();
  out = out.replace(/\b(APT|APARTMENT|UNIT|STE|SUITE|LOT|BLDG|BUILDING|FL|FLOOR|RM|ROOM)\b.*$/, '').trim();
  return out
    .split(' ')
    .filter(Boolean)
    .map((p) => SUFFIX_MAP[p] || DIR_MAP[p] || p)
    .join(' ');
}

function normCity(s) {
  return String(s || '').toUpperCase().replace(/[^A-Z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
}

function normState(s) {
  return String(s || '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 2);
}

function normZip(s) {
  const m = String(s == null ? '' : s).trim().match(/(\d{5})/);
  return m ? m[1] : '';
}

function normParcel(p) {
  return String(p || '').toUpperCase().replace(/[^A-Z0-9]+/g, '');
}

function slug(s) {
  return String(s || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

function normAddrZipKey(address, zip) {
  const st = normStreet(address);
  const z = normZip(zip);
  if (!st || !z) return '';
  return 'AZ:' + st + '|' + z;
}

function normAddrCityKey(address, city, state) {
  const st = normStreet(address);
  const c = normCity(city);
  const s = normState(state);
  if (!st) return '';
  return 'AC:' + st + '|' + c + '|' + s;
}

function addressKeyOf(street, city, zip, state) {
  const az = normAddrZipKey(street, zip);
  if (az) return az;
  return normAddrCityKey(street, city, state);
}

function parcelKeyOf(marketOrCounty, parcel) {
  const np = normParcel(parcel);
  if (!np) return '';
  const mk = resolveMarketId(marketOrCounty);
  const prefix = mk ? MARKETS[mk].county : String(marketOrCounty || '');
  return 'P:' + slug(prefix || 'unknown') + ':' + np;
}

function leadIdFromKey(primaryKey) {
  return 'marcus_' + crypto.createHash('sha256').update(String(primaryKey || '')).digest('hex').slice(0, 12);
}

function resolveMarketId(v) {
  const s = String(v || '').trim().toLowerCase();
  if (!s) return '';
  if (MARKETS[s]) return s;
  if (s === 'carolina' || s.includes('greenville') || s.includes('pitt')) return 'greenville';
  if (s === 'alabama' || s.includes('birmingham') || s.includes('jefferson')) return 'birmingham';
  if (s === 'florida' || s.includes('jacksonville') || s.includes('duval')) return 'jacksonville';
  if (s.includes('indianapolis') || s.includes('marion') || s === 'indy') return 'indianapolis';
  return '';
}

function marketLabelFor(v) {
  const id = resolveMarketId(v);
  return id ? MARKETS[id].label : clean(v, 60);
}

function canonicalDistressList(v) {
  const s = String(v || '').trim().toLowerCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ');
  if (!s) return '';
  if (s.includes('code') && (s.includes('violat') || s.includes('condemn'))) return 'code violation';
  if (s.includes('tax') && (s.includes('delinq') || s.includes('sale') || s.includes('lien'))) return 'tax delinquent';
  if (s.includes('fire') || s.includes('burn')) return 'fire damage';
  if (s.includes('pre') && s.includes('foreclos')) return 'pre-foreclosure';
  if (s.includes('lis pendens') || s === 'nod' || s.includes('notice of default')) return 'pre-foreclosure';
  if (s.includes('probate') || s.includes('deceased') || s.includes('inherited')) return 'probate';
  if (s.includes('bankrupt')) return 'bankruptcy';
  if (s.includes('evict')) return 'eviction';
  if (s.includes('water') && s.includes('shut')) return 'water shutoff';
  if (s === 'd4d' || s.includes('driving for dollar')) return 'driving for dollars';
  return '';
}

function displaySignalFor(listName) {
  return SIGNAL_DISPLAY[listName] || clean(listName, 80) || 'General Distressed';
}

function primarySignalFor(lists) {
  const arr = Array.isArray(lists) ? lists : [];
  for (const r of SIGNAL_RANK) {
    if (arr.includes(r)) return displaySignalFor(r);
  }
  return arr.length ? displaySignalFor(arr[0]) : 'General Distressed';
}

function computePriority(lists) {
  const arr = Array.isArray(lists) ? lists : [];
  if (arr.length >= 2) return 'high';
  if (arr.length === 1 && arr[0] === 'fire damage') return 'low';
  return 'normal';
}

function unionList(a, b) {
  const out = [];
  const seen = new Set();
  for (const item of [...(Array.isArray(a) ? a : []), ...(Array.isArray(b) ? b : [])]) {
    const s = String(item || '').trim();
    if (!s) continue;
    const key = s.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(s);
    }
  }
  return out;
}

const GOV_OWNER = /\b(CITY OF|COUNTY OF|TOWN OF|STATE OF|INDPLS CITY|INDIANAPOLIS HOUSING|HOUSING AUTHORITY|UNITED STATES|SECRETARY OF|DEPT|DEPARTMENT|BOARD OF|SCHOOL|CHURCH|MINISTR)/i;
function isGovOwner(name) { return GOV_OWNER.test(String(name || '')); }
function hasStreetNumber(street) { return /^\d/.test(String(street || '').trim()); }

function manualMotivationTags(tags) {
  const out = [];
  for (const t of Array.isArray(tags) ? tags : []) {
    const c = canonicalDistressList(t);
    if (c) out.push(c);
  }
  return unionList([], out);
}

// ---------- Protected record detection (contacted / opted-out / bad-number) ----------
const CONTACTED_STATUS_RE = /\b(contacted|reached|replied|engaged|responded|appointment|under[\s_-]*contract|closed|offer[\s_-]*sent|warm|hot|in[\s_-]*conversation|active[\s_-]*conversation|ended[\s_-]*replied|ended[\s_-]*booked|ended[\s_-]*converted)\b/i;
const OPTOUT_STATUS_RE = /\b(dnc|dnd|opt[\s_-]*out|opted[\s_-]*out|do[\s_-]*not[\s_-]*contact|unsubscribed|stop|ended[\s_-]*dnc|dead)\b/i;
const BADNUM_STATUS_RE = /\b(bad[\s_-]*num(?:ber)?|wrong[\s_-]*num(?:ber)?|invalid[\s_-]*num(?:ber)?|disconnected|bad[\s_-]*phone|ended[\s_-]*bad[\s_-]*number)\b/i;
const INBOUND_OPTOUT_TEXT_RE = /\b(stop|unsubscribe|remove me|take me off|do not (text|call|contact)|don't (text|call|contact)|opt ?out|reply out|^out$)\b/i;

function protectedReason(rec) {
  if (!rec || typeof rec !== 'object') return null;

  const tags = (Array.isArray(rec.tags) ? rec.tags : []).map((t) => String(t || '').toLowerCase());
  const statusStr = [rec.status, rec.stage, rec.sealReason, rec.disposition, rec.outcome]
    .filter(Boolean)
    .map((x) => String(x))
    .join(' ');

  // 1. Opted-out / DND / sealed (enrollment OR conversation thread)
  const dndChannels = rec.dndChannels && typeof rec.dndChannels === 'object' ? rec.dndChannels : null;
  const anyDndChannel = !!(dndChannels && (dndChannels.sms === true || dndChannels.email === true || dndChannels.call === true));
  const msgs = Array.isArray(rec.messages) ? rec.messages : [];
  const hasInboundOptOut = msgs.some(
    (m) => m && String(m.direction || m.dir || '').toLowerCase() === 'inbound' && INBOUND_OPTOUT_TEXT_RE.test(String(m.body || m.text || ''))
  );
  if (
    rec.dnd === true ||
    rec.dnc === true ||
    rec.optedOut === true ||
    rec.optOut === true ||
    Boolean(rec.sealedAt) ||
    anyDndChannel ||
    hasInboundOptOut ||
    OPTOUT_STATUS_RE.test(statusStr) ||
    tags.some((t) => OPTOUT_STATUS_RE.test(t))
  ) {
    return 'optedOut';
  }

  // 2. Bad number
  if (
    rec.badNumber === true ||
    rec.wrongNumber === true ||
    rec.invalidNumber === true ||
    BADNUM_STATUS_RE.test(statusStr) ||
    tags.some((t) => BADNUM_STATUS_RE.test(t))
  ) {
    return 'badNumber';
  }

  // 3. Contacted (enrollment OR conversation thread with outbound/inbound messages)
  const hasRealMessage = msgs.some(
    (m) => m && String(m.status || '').toLowerCase() !== 'failed' && Boolean(m.body || m.text || m.direction || m.dir)
  );
  if (
    rec.contacted === true ||
    Boolean(rec.sentAt) ||
    Boolean(rec.lastContactedAt) ||
    Boolean(rec.firstContactedAt) ||
    Boolean(rec.lastOutboundAt) ||
    Boolean(rec.lastInboundAt) ||
    (Array.isArray(rec.calls) && rec.calls.length > 0) ||
    hasRealMessage ||
    CONTACTED_STATUS_RE.test(statusStr) ||
    tags.some((t) => CONTACTED_STATUS_RE.test(t))
  ) {
    return 'contacted';
  }

  return null;
}

function recordLookupKeys(rec) {
  if (!rec || typeof rec !== 'object') return [];
  if (Array.isArray(rec.dedupeKeys)) return rec.dedupeKeys.slice();
  const addr = rec.address || rec.address1 || rec.street || rec.propertyAddress || '';
  const city = rec.city || '';
  const state = rec.state || '';
  const zip = rec.zip || rec.postalCode || '';
  const parcel = rec.apn || rec.parcel || '';
  const marketOrCounty = rec.county || rec.market || rec.marketId || '';

  const keys = [];
  const az = normAddrZipKey(addr, zip);
  if (az) keys.push(az);
  const ac = normAddrCityKey(addr, city, state);
  if (ac) keys.push(ac);
  if (parcel) {
    const pk = parcelKeyOf(marketOrCounty, parcel);
    if (pk) keys.push(pk);
    const np = normParcel(parcel);
    if (np) keys.push('PB:' + np);
  }
  return keys;
}

function extractDistressLists(rec) {
  if (!rec || typeof rec !== 'object') return [];
  const raw = [
    ...(Array.isArray(rec.distressLists) ? rec.distressLists : []),
    ...(Array.isArray(rec.motivations) ? rec.motivations : []),
    ...(Array.isArray(rec.stackSignals) ? rec.stackSignals : []),
    ...(Array.isArray(rec._stackSignals) ? rec._stackSignals : []),
    ...(Array.isArray(rec.listSources) ? rec.listSources : []),
    ...(Array.isArray(rec.tags) ? rec.tags : []),
    rec.distressSignal || '',
  ];
  const out = [];
  const seen = new Set();
  for (const item of raw) {
    const c = canonicalDistressList(item);
    if (c && !seen.has(c)) {
      seen.add(c);
      out.push(c);
    }
  }
  return out;
}

// ---------- Official US Census Batch Geocoder ZIP enrichment (never guesses) ----------
function csvEscapeCell(v) {
  const s = String(v == null ? '' : v);
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

async function enrichMissingZips(rows, fetchFn, opts = {}) {
  const f = fetchFn || fetch;
  const timeoutMs = opts.timeoutMs || 8000;
  const targets = [];
  for (let i = 0; i < rows.length; i += 1) {
    const r = rows[i];
    if (!normZip(r.zip) && r.street && /^[1-9]/.test(String(r.street).trim())) {
      targets.push({ idx: i, r });
    }
  }
  if (!targets.length) return { attempted: 0, filled: 0 };

  let filled = 0;
  const CHUNK = 500;
  for (let start = 0; start < targets.length; start += CHUNK) {
    const batch = targets.slice(start, start + CHUNK);
    const csvLines = batch.map(({ idx, r }) => {
      let city = clean(r.city, 80);
      if (city.toUpperCase() === 'PITT COUNTY') city = 'GREENVILLE';
      return [idx, clean(r.street, 150), city, normState(r.state), ''].map(csvEscapeCell).join(',');
    });
    const csvBody = csvLines.join('\n') + '\n';
    const boundary = '----MarcusCensusBoundary' + crypto.randomBytes(8).toString('hex');
    const body =
      '--' + boundary + '\r\n' +
      'Content-Disposition: form-data; name="benchmark"\r\n\r\nPublic_AR_Current\r\n' +
      '--' + boundary + '\r\n' +
      'Content-Disposition: form-data; name="addressFile"; filename="addrs.csv"\r\n' +
      'Content-Type: text/csv\r\n\r\n' + csvBody + '\r\n' +
      '--' + boundary + '--\r\n';

    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
    try {
      const res = await f('https://geocoding.geo.census.gov/geocoder/locations/addressbatch', {
        method: 'POST',
        headers: {
          'Content-Type': 'multipart/form-data; boundary=' + boundary,
          'User-Agent': 'MarcusListHunter/3.0 (Command Center)',
        },
        body,
        signal: controller ? controller.signal : undefined,
      });
      if (!res.ok) continue;
      const text = await res.text();
      for (const line of text.split(/\r?\n/)) {
        if (!line.trim()) continue;
        // Parse RFC4180 CSV line
        const cols = [];
        let cur = '';
        let inQ = false;
        for (let ci = 0; ci < line.length; ci += 1) {
          const ch = line[ci];
          if (inQ) {
            if (ch === '"' && line[ci + 1] === '"') { cur += '"'; ci += 1; }
            else if (ch === '"') inQ = false;
            else cur += ch;
          } else if (ch === '"') {
            inQ = true;
          } else if (ch === ',') {
            cols.push(cur); cur = '';
          } else {
            cur += ch;
          }
        }
        cols.push(cur);
        if (cols.length >= 5 && cols[2].trim() === 'Match') {
          const idx = parseInt(cols[0].trim(), 10);
          const parts = cols[4].split(',').map((p) => p.trim());
          const z = parts.length ? normZip(parts[parts.length - 1]) : '';
          if (Number.isInteger(idx) && rows[idx] && z && !normZip(rows[idx].zip)) {
            rows[idx].zip = z;
            filled += 1;
          }
        }
      }
    } catch (e) {
      // Fail-open on Census geocoder timeout so county pull never fails
      break;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
  return { attempted: targets.length, filled };
}

// ---------- ArcGIS paging ----------
async function arcgisQuery(url, params, fetchFn, timeoutMs = 15000) {
  const f = fetchFn || fetch;
  const qs = new URLSearchParams(Object.assign({ f: 'json', returnGeometry: 'false' }, params));
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    const res = await f(url + '/query?' + qs.toString(), {
      headers: { 'User-Agent': 'MarcusListHunter/3.0 (Command Center)' },
      signal: controller ? controller.signal : undefined,
    });
    if (!res.ok) throw new Error('HTTP ' + res.status + ' from ' + url);
    const j = await res.json();
    if (j.error) throw new Error('ArcGIS error ' + JSON.stringify(j.error).slice(0, 200));
    return j;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function arcgisAll(url, params, pageSize, fetchFn, opts = {}) {
  const maxRows = opts.maxRows || 0;
  const concurrency = opts.concurrency || 6;
  const countJ = await arcgisQuery(url, { where: params.where, returnCountOnly: 'true' }, fetchFn);
  const total = Number(countJ.count) || 0;
  const cap = maxRows ? Math.min(total, maxRows) : total;
  const offsets = [];
  for (let o = 0; o < cap; o += pageSize) offsets.push(o);
  const pages = new Array(offsets.length);
  let next = 0;
  async function worker() {
    while (next < offsets.length) {
      const i = next;
      next += 1;
      const j = await arcgisQuery(
        url,
        Object.assign({}, params, {
          resultOffset: String(offsets[i]),
          resultRecordCount: String(pageSize),
        }),
        fetchFn
      );
      pages[i] = (j.features || []).map((x) => x.attributes || {});
    }
  }
  const workers = [];
  const count = Math.min(concurrency, Math.max(1, offsets.length));
  for (let w = 0; w < count; w += 1) workers.push(worker());
  await Promise.all(workers);
  return pages.flat();
}

function isoDate(ms) {
  const n = Number(ms);
  return Number.isFinite(n) && n > 0 ? new Date(n).toISOString().slice(0, 10) : '';
}

// ---------- County source adapters ----------
const INDY_CLOSED = /^(closed|vio-closed|violation\(s\) corrected|violations corrected|complied|void|paid)/i;
async function pullIndyCode(fetchFn, now = new Date(), opts = {}) {
  const src = SOURCES.find((s) => s.id === 'indy-code');
  const lookbackDays = Number(opts.lookbackDays) > 0 ? Number(opts.lookbackDays) : 90;
  const since = new Date(now.getTime() - lookbackDays * 86400000).toISOString().slice(0, 10);
  const rows = await arcgisAll(
    src.url,
    {
      where:
        "opendate>=DATE '" +
        since +
        "' AND casetype NOT LIKE '%Vehicle%' AND NOT (UPPER(casestatus) LIKE 'CLOSED%' OR UPPER(casestatus) LIKE 'VIO-CLOSED' OR UPPER(casestatus) LIKE 'VIOLATION%CORRECTED' OR casestatus IN ('Complied','Void','Paid'))",
      outFields: 'casenumber,casetype,casestatus,opendate,streetaddress,city,state,zip,owner',
      orderByFields: 'OBJECTID ASC',
    },
    1000,
    fetchFn,
    { concurrency: 8 }
  );
  const out = [];
  let skippedClosed = 0;
  let skippedGov = 0;
  let skippedAddr = 0;
  for (const r of rows) {
    if (INDY_CLOSED.test(String(r.casestatus || '').trim())) { skippedClosed += 1; continue; }
    if (isGovOwner(r.owner)) { skippedGov += 1; continue; }
    const street = clean(r.streetaddress);
    if (!hasStreetNumber(street)) { skippedAddr += 1; continue; }
    out.push({
      market: 'indianapolis',
      list: 'code violation',
      sourceId: src.id,
      street,
      city: clean(r.city, 80) || 'INDIANAPOLIS',
      state: 'IN',
      zip: normZip(r.zip),
      parcel: '',
      owner: clean(r.owner, 120),
      detail: clean([r.casenumber, r.casetype, r.casestatus, isoDate(r.opendate)].filter(Boolean).join(' | '), 140),
      recordDate: isoDate(r.opendate),
    });
  }
  return { rows: out, fetched: rows.length, skippedClosed, skippedGov, skippedAddr };
}

const INDY_TAX_OPEN = new Set(['Sold', 'Not Sold', 'County Lien', 'Payment Plan', 'On List', 'Bankruptcy', 'Pending', 'Sold Lien']);
async function pullIndyTax(fetchFn) {
  const src = SOURCES.find((s) => s.id === 'indy-tax');
  const years = await arcgisQuery(src.url, { where: '1=1', outFields: 'TAXYEAR', returnDistinctValues: 'true' }, fetchFn);
  const labels = (years.features || []).map((f) => String(f.attributes.TAXYEAR || ''));
  const latest = labels.sort((a, b) => (parseInt(a.slice(-4), 10) || 0) - (parseInt(b.slice(-4), 10) || 0)).pop() || '';
  const rows = await arcgisAll(
    src.url,
    {
      where: "TAXYEAR='" + latest.replace(/'/g, "''") + "'",
      outFields: 'STNUMBER,PRE_DIR,FULL_STNAME,CITY,ZIPCODE,PARCELNUMBER,STATUSNAME,STATUSDATE,TAXYEAR',
      orderByFields: 'OBJECTID ASC',
    },
    1000,
    fetchFn,
    { concurrency: 6 }
  );
  const out = [];
  let skippedResolved = 0;
  let skippedAddr = 0;
  for (const r of rows) {
    const status = String(r.STATUSNAME || '').trim();
    if (!INDY_TAX_OPEN.has(status)) { skippedResolved += 1; continue; }
    const street = clean([r.STNUMBER, r.PRE_DIR, r.FULL_STNAME].map((x) => clean(x)).filter(Boolean).join(' '));
    if (!hasStreetNumber(street)) { skippedAddr += 1; continue; }
    const base = {
      market: 'indianapolis',
      sourceId: src.id,
      street,
      city: clean(r.CITY, 80) || 'INDIANAPOLIS',
      state: 'IN',
      zip: normZip(r.ZIPCODE),
      parcel: clean(r.PARCELNUMBER, 60),
      owner: '',
      detail: clean([r.TAXYEAR, status].join(' | '), 140),
      recordDate: isoDate(r.STATUSDATE),
    };
    out.push(Object.assign({ list: 'tax delinquent' }, base));
    if (status === 'Bankruptcy') {
      out.push(Object.assign({ list: 'bankruptcy' }, base, { detail: clean(base.detail + ' | Bankruptcy', 140) }));
    }
  }
  return { rows: out, fetched: rows.length, skippedResolved, skippedAddr, taxYear: latest };
}

async function pullPittTax(fetchFn) {
  const src = SOURCES.find((s) => s.id === 'pitt-tax');
  const parcelsUrl = 'https://gis.pittcountync.gov/gis/rest/services/PittOpenData/Tables/MapServer/1';
  const yearsJ = await arcgisQuery(src.url, { where: '1=1', outFields: 'TAX_YEAR', returnDistinctValues: 'true' }, fetchFn);
  const latest = (yearsJ.features || []).map((f) => String(f.attributes.TAX_YEAR || '')).sort().pop() || '';
  const del = await arcgisAll(
    src.url,
    {
      where: "TAX_YEAR='" + latest.replace(/'/g, "''") + "'",
      outFields: 'PARCEL_ID,TAX_YEAR,BILL_DUE_AMT',
      orderByFields: 'OBJECTID ASC',
    },
    2000,
    fetchFn,
    { concurrency: 6 }
  );
  const due = new Map();
  for (const r of del) {
    const id = String(r.PARCEL_ID || '').trim();
    if (!id) continue;
    const amt = parseFloat(r.BILL_DUE_AMT) || 0;
    due.set(id, Math.max(due.get(id) || 0, amt));
  }
  const ids = [...due.keys()].map((id) => id.padStart(6, '0'));
  const chunks = [];
  for (let i = 0; i < ids.length; i += 150) chunks.push(ids.slice(i, i + 150));

  const found = new Map();
  let next = 0;
  async function parcelWorker() {
    while (next < chunks.length) {
      const i = next;
      next += 1;
      const chunk = chunks[i];
      const j = await arcgisQuery(
        parcelsUrl,
        {
          where: 'ParcelNumber IN (' + chunk.map((x) => "'" + x.replace(/'/g, '') + "'").join(',') + ')',
          outFields: 'ParcelNumber,PhysicalAddress,ParcelAddress,OwnerName,Municipality,CityStateZip',
        },
        fetchFn
      );
      for (const f of j.features || []) {
        found.set(String(f.attributes.ParcelNumber).trim(), f.attributes);
      }
    }
  }
  const pWorkers = [];
  for (let w = 0; w < Math.min(6, Math.max(1, chunks.length)); w += 1) pWorkers.push(parcelWorker());
  await Promise.all(pWorkers);

  const out = [];
  let skippedAddr = 0;
  let skippedGov = 0;
  let unmatched = 0;
  for (const [id, amt] of due) {
    if (amt <= 0) continue;
    const p = found.get(id.padStart(6, '0'));
    if (!p) { unmatched += 1; continue; }
    if (isGovOwner(p.OwnerName)) { skippedGov += 1; continue; }
    const street = clean(p.PhysicalAddress) || clean(p.ParcelAddress);
    if (!hasStreetNumber(street)) { skippedAddr += 1; continue; }
    const muni = clean(p.Municipality, 60);
    const csz = clean(p.CityStateZip, 80);
    const m = csz.match(/^(.*?)\s+([A-Z]{2})\s+(\d{5})/);
    let city = muni;
    let zip = '';
    if (m && m[2] === 'NC') {
      if (!city) city = clean(m[1], 60);
      zip = m[3];
    }
    if (!city) city = 'PITT COUNTY';
    out.push({
      market: 'greenville',
      list: 'tax delinquent',
      sourceId: src.id,
      street,
      city,
      state: 'NC',
      zip,
      parcel: id.padStart(6, '0'),
      owner: clean(p.OwnerName, 120),
      detail: clean('tax year ' + latest + ' | due $' + amt.toFixed(2), 140),
      recordDate: '',
    });
  }
  return { rows: out, fetched: del.length, parcels: due.size, unmatched, skippedGov, skippedAddr, taxYear: latest };
}

async function pullBhamCondemn(fetchFn, _now, opts = {}) {
  const src = SOURCES.find((s) => s.id === 'bham-condemn');
  const rows = await arcgisAll(
    src.url,
    {
      where: "InspStatus IN ('Posted','Will Post')",
      outFields: 'OBJECTID,Address,InspStatus,ComplaintSource',
      orderByFields: 'OBJECTID ASC',
    },
    2000,
    fetchFn,
    { concurrency: 4 }
  );
  const out = [];
  let skippedAddr = 0;
  for (const r of rows) {
    const street = clean(r.Address).replace(/\s+(ENS|BHAM)$/i, '');
    if (!hasStreetNumber(street)) { skippedAddr += 1; continue; }
    out.push({
      market: 'birmingham',
      list: 'code violation',
      sourceId: src.id,
      street,
      city: 'BIRMINGHAM',
      state: 'AL',
      zip: '',
      parcel: '',
      owner: '',
      detail: clean(['condemnation', r.InspStatus, r.ComplaintSource].filter(Boolean).join(' | '), 140),
      recordDate: '',
    });
  }
  let zipEnriched = 0;
  if (opts.enrichZips !== false) {
    try {
      const zRes = await enrichMissingZips(out, fetchFn, { timeoutMs: 8000 });
      zipEnriched = zRes.filled;
    } catch (e) {
      zipEnriched = 0; // Census failure never aborts the county pull
    }
  }
  return { rows: out, fetched: rows.length, skippedAddr, zipEnriched };
}

async function pullBhamBurned(fetchFn) {
  const src = SOURCES.find((s) => s.id === 'bham-burned');
  const rows = await arcgisAll(
    src.url,
    {
      where: "Burned_Percentage>0 AND CaseStatus NOT IN ('CLO','DEM','VOI')",
      outFields: 'CaseNo,ParcelID,Address,Burned_Percentage,CaseStatus,created_date,last_edited_date',
      orderByFields: 'OBJECTID ASC',
    },
    2000,
    fetchFn,
    { concurrency: 4 }
  );
  const out = [];
  let skippedAddr = 0;
  for (const r of rows) {
    let street = clean(r.Address);
    let zip = '';
    const m = street.match(/^(.*\S)\s+(\d{5})$/);
    if (m) { street = m[1]; zip = m[2]; }
    if (!hasStreetNumber(street)) { skippedAddr += 1; continue; }
    out.push({
      market: 'birmingham',
      list: 'fire damage',
      sourceId: src.id,
      street,
      city: 'BIRMINGHAM',
      state: 'AL',
      zip,
      parcel: clean(r.ParcelID, 60),
      owner: '',
      detail: clean(
        [r.CaseNo, 'burned ' + r.Burned_Percentage + '%', 'status ' + r.CaseStatus].filter(Boolean).join(' | '),
        140
      ),
      recordDate: isoDate(r.created_date),
    });
  }
  return { rows: out, fetched: rows.length, skippedAddr };
}

const ADAPTERS = {
  'indy-code': pullIndyCode,
  'indy-tax': pullIndyTax,
  'pitt-tax': pullPittTax,
  'bham-condemn': pullBhamCondemn,
  'bham-burned': pullBhamBurned,
};

// ---------- stacking raw rows ----------
function stackRows(rows) {
  const parent = rows.map((_, i) => i);
  const find = (i) => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]];
      i = parent[i];
    }
    return i;
  };
  const union = (a, b) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };
  const seen = new Map();
  rows.forEach((r, i) => {
    const mk = MARKETS[resolveMarketId(r.market)] || MARKETS.indianapolis;
    const keys = [];
    if (r.parcel && normParcel(r.parcel)) keys.push(parcelKeyOf(mk.county, r.parcel));
    if (r.street) {
      const az = normAddrZipKey(r.street, r.zip);
      if (az) keys.push(az);
      const ac = normAddrCityKey(r.street, r.city, r.state || mk.state);
      if (ac) keys.push(ac);
    }
    for (const k of keys) {
      if (seen.has(k)) union(seen.get(k), i);
      else seen.set(k, i);
    }
  });

  const groups = new Map();
  rows.forEach((r, i) => {
    const root = find(i);
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root).push(r);
  });

  const leads = [];
  for (const g of groups.values()) {
    const withParcel = g.find((r) => r.parcel && normParcel(r.parcel));
    const withZip = g.find((r) => normZip(r.zip));
    const pick = withParcel || withZip || g[0];
    const mk = MARKETS[resolveMarketId(pick.market)] || MARKETS.indianapolis;
    const motivations = [];
    const sources = [];
    const details = [];
    const dates = [];
    let owner = '';
    let parcel = '';
    let zip = '';
    let city = '';
    for (const r of g) {
      const c = canonicalDistressList(r.list) || clean(r.list, 60).toLowerCase();
      if (c && !motivations.includes(c)) motivations.push(c);
      if (r.sourceId && !sources.includes(r.sourceId)) sources.push(r.sourceId);
      if (r.detail) {
        const d = clean(c + ': ' + r.detail, 140);
        if (!details.includes(d) && details.length < 3) details.push(d);
      }
      if (r.recordDate) dates.push(r.recordDate);
      if (!owner && r.owner) owner = clean(r.owner, 120);
      if (!parcel && r.parcel && normParcel(r.parcel)) parcel = clean(r.parcel, 60);
      if (!zip && normZip(r.zip)) zip = normZip(r.zip);
      if (!city && r.city) city = clean(r.city, 80);
    }
    dates.sort();
    const street = clean(pick.street, 150);
    const state = normState(pick.state || mk.state);
    const finalCity = city || clean(pick.city, 80) || mk.label.toUpperCase();
    const addrKey = addressKeyOf(street, finalCity, zip, state);
    leads.push({
      marketId: mk.id,
      market: mk.label,
      county: mk.county,
      street,
      city: finalCity,
      state,
      zip,
      parcel,
      owner,
      motivations,
      sources,
      details,
      recordDate: dates.length ? dates[dates.length - 1] : '',
      stackCount: motivations.length,
      superStack: motivations.length >= 2,
      priority: computePriority(motivations),
      sourceRows: g.length,
      parcelKey: parcel ? parcelKeyOf(mk.county, parcel) : '',
      addressKey: addrKey,
    });
  }
  leads.sort((a, b) => b.stackCount - a.stackCount || (b.recordDate || '').localeCompare(a.recordDate || '') || a.street.localeCompare(b.street));
  return leads;
}

// ---------- Slimmed acc_leads record builder (exact parity, compact size) ----------
function buildTagsForLead(marketId, lists, superStack, priority, existingTags) {
  const base = [
    'source:' + SOURCE_TAG,
    SOURCE_TAG,
    'staged',
    'address-only',
    'market:' + (marketId || 'unknown'),
    ...lists.map((l) => slug(l)),
  ];
  if (superStack) base.push('super-stack');
  if (priority === 'low') base.push('low-priority');
  const filteredExisting = (Array.isArray(existingTags) ? existingTags : []).filter(
    (t) => !(superStack && String(t || '').toLowerCase() === 'low-priority')
  );
  return unionList(filteredExisting, base);
}

function buildAccLeadRecord(lead, nowMs) {
  const iso = new Date(nowMs || Date.now()).toISOString();
  const marketId = resolveMarketId(lead.marketId || lead.market);
  const mk = MARKETS[marketId] || { id: marketId || 'unknown', label: marketLabelFor(lead.market), county: clean(lead.county, 80), state: normState(lead.state) };
  const street = clean(lead.street || lead.address, 150);
  const city = clean(lead.city, 80) || mk.label.toUpperCase();
  const state = normState(lead.state || mk.state);
  const zip = normZip(lead.zip || lead.postalCode);
  const parcel = clean(lead.parcel || lead.apn, 60);
  const owner = clean(lead.owner || lead.owner1Name, 120);

  const lists = unionList(
    [],
    (Array.isArray(lead.motivations) ? lead.motivations : Array.isArray(lead.distressLists) ? lead.distressLists : [])
      .map((x) => canonicalDistressList(x) || clean(x, 60).toLowerCase())
      .filter(Boolean)
  );
  const stackCount = lists.length;
  const superStack = stackCount >= 2;
  const priority = computePriority(lists);
  const stackSignals = lists.map(displaySignalFor);
  const addressKey = addressKeyOf(street, city, zip, state);
  const primaryKey = normAddrZipKey(street, zip) || addressKey || (parcel ? parcelKeyOf(mk.county, parcel) : street);

  // Slimmed notes (max 3 entries, <=140 chars) keeps Indianapolis shard ~3.2 MB
  const rawNotes = Array.isArray(lead.details) ? lead.details : Array.isArray(lead.notes) ? lead.notes : [];
  const notes = rawNotes.slice(0, 3).map((n) => clean(n, 140)).filter(Boolean);

  return {
    id: leadIdFromKey(primaryKey),
    address: street,
    city,
    state,
    zip,
    market: mk.label,
    distressSignal: primarySignalFor(lists),
    status: STAGED_STATUS,
    phones: [],
    traced: false,
    addedAt: iso,
    updatedAt: iso,
    owner,
    owner1Name: owner,
    email: '',
    apn: parcel,
    parcel,
    county: mk.county,
    source: SOURCE_TAG,
    distressLists: lists,
    stackSignals,
    stackCount,
    superStack,
    priority,
    tags: buildTagsForLead(mk.id, lists, superStack, priority, []),
    notes,
    addressKey,
    marcusSources: unionList([], lead.sources || lead.marcusSources || []),
    recordDate: clean(lead.recordDate, 20),
    taxDelinquent: lists.includes('tax delinquent'),
    bankruptcy: lists.includes('bankruptcy'),
    preforeclosure: lists.includes('pre-foreclosure'),
  };
}

// ---------- Persistent seen-house ledger ----------
function buildSeenLedger(accLeads) {
  const keys = {};
  for (const rec of Array.isArray(accLeads) ? accLeads : []) {
    if (!rec || typeof rec !== 'object') continue;
    const entry = {
      id: String(rec.id || ''),
      firstStagedAt: String(rec.addedAt || new Date().toISOString()),
      lists: extractDistressLists(rec),
      addressKey: String(rec.addressKey || addressKeyOf(rec.address, rec.city, rec.zip, rec.state)),
    };
    if (rec.parcel || rec.apn) entry.parcel = clean(rec.parcel || rec.apn, 60);
    for (const k of recordLookupKeys(rec)) {
      if (!keys[k]) keys[k] = entry;
      else keys[k] = Object.assign({}, keys[k], { lists: unionList(keys[k].lists, entry.lists) });
    }
  }
  return { version: 1, updatedAt: new Date().toISOString(), count: Object.keys(keys).length, keys };
}

function registerInSeenLedger(ledger, rec, nowIso, extra) {
  if (!ledger.keys || typeof ledger.keys !== 'object') ledger.keys = {};
  const lists = extractDistressLists(rec);
  const entry = Object.assign({
    id: String(rec.id || ''),
    firstStagedAt: String(rec.addedAt || nowIso),
    lists,
    addressKey: String(rec.addressKey || addressKeyOf(rec.address, rec.city, rec.zip, rec.state)),
  }, extra || {});
  if (rec.parcel || rec.apn) entry.parcel = clean(rec.parcel || rec.apn, 60);
  for (const k of recordLookupKeys(rec)) {
    const prev = ledger.keys[k];
    ledger.keys[k] = prev
      ? Object.assign({}, prev, { lists: unionList(prev.lists, lists), updatedAt: nowIso }, extra || {})
      : entry;
  }
  ledger.updatedAt = nowIso;
  ledger.count = Object.keys(ledger.keys).length;
}

// ---------- Airtight dedupe + merge + skip planner ----------
function planAccLeadsStaging(stackedLeads, opts = {}) {
  const nowMs = opts.nowMs || Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const existingLeads = Array.isArray(opts.existingLeads) ? opts.existingLeads : [];
  const contacts = Array.isArray(opts.contacts) ? opts.contacts : [];
  const conversations = Array.isArray(opts.conversations) ? opts.conversations : [];
  const seenLedger = opts.seenLedger && typeof opts.seenLedger === 'object'
    ? { version: 1, updatedAt: opts.seenLedger.updatedAt || nowIso, keys: Object.assign({}, opts.seenLedger.keys || {}) }
    : { version: 1, updatedAt: nowIso, keys: {} };

  const existingByKey = new Map();
  const existingById = new Map();
  for (const rec of existingLeads) {
    if (!rec || typeof rec !== 'object') continue;
    const id = String(rec.id || ('existing_' + existingById.size));
    existingById.set(id, rec);
    for (const k of recordLookupKeys(rec)) {
      if (!existingByKey.has(k)) existingByKey.set(k, id);
    }
  }

  // Index contacts (cc-enrollments) AND conversation threads (cc-conversations)
  const contactByKey = new Map();
  for (const c of [...contacts, ...conversations]) {
    if (!c || typeof c !== 'object') continue;
    for (const k of recordLookupKeys(c)) {
      const prev = contactByKey.get(k);
      // Protected record always wins over non-protected record for the same key
      if (!prev || (protectedReason(c) && !protectedReason(prev))) {
        contactByKey.set(k, c);
      }
    }
  }

  const plan = {
    create: [],
    merge: [],
    unchanged: 0,
    skippedProtected: { contacted: 0, optedOut: 0, badNumber: 0, total: 0 },
    skippedPreviouslySeen: 0,
    seenLedger,
  };

  for (const lead of stackedLeads) {
    const candidate = buildAccLeadRecord(lead, nowMs);
    const keys = recordLookupKeys(candidate);

    let matchedContact = null;
    for (const k of keys) {
      if (contactByKey.has(k)) { matchedContact = contactByKey.get(k); break; }
    }
    if (matchedContact) {
      const reason = protectedReason(matchedContact);
      if (reason) {
        plan.skippedProtected[reason] += 1;
        plan.skippedProtected.total += 1;
        continue;
      }
    }

    let matchedId = null;
    for (const k of keys) {
      if (existingByKey.has(k)) { matchedId = existingByKey.get(k); break; }
    }

    if (matchedId) {
      const ex = existingById.get(matchedId);
      const reason = protectedReason(ex);
      if (reason) {
        plan.skippedProtected[reason] += 1;
        plan.skippedProtected.total += 1;
        continue;
      }

      const exLists = extractDistressLists(ex);
      const contactLists = matchedContact ? extractDistressLists(matchedContact) : [];
      const newLists = unionList(unionList(exLists, contactLists), candidate.distressLists);
      const hasNewList = newLists.length > exLists.length;

      if (!hasNewList) {
        plan.unchanged += 1;
        registerInSeenLedger(seenLedger, ex, nowIso);
        continue;
      }

      const stackCount = newLists.length;
      const superStack = stackCount >= 2;
      const priority = computePriority(newLists);
      const marketId = resolveMarketId(ex.market || candidate.market);
      const merged = Object.assign({}, ex, {
        address: ex.address || candidate.address,
        city: ex.city || candidate.city,
        state: ex.state || candidate.state,
        zip: ex.zip || candidate.zip,
        apn: ex.apn || ex.parcel || candidate.apn,
        parcel: ex.parcel || ex.apn || candidate.parcel,
        owner: ex.owner || candidate.owner,
        owner1Name: ex.owner1Name || ex.owner || candidate.owner1Name,
        distressSignal: primarySignalFor(newLists),
        distressLists: newLists,
        stackSignals: newLists.map(displaySignalFor),
        stackCount,
        superStack,
        priority,
        tags: buildTagsForLead(marketId, newLists, superStack, priority, ex.tags),
        notes: unionList(ex.notes, candidate.notes).slice(0, 5),
        marcusSources: unionList(ex.marcusSources, candidate.marcusSources),
        addressKey: ex.addressKey || candidate.addressKey,
        recordDate: [ex.recordDate || '', candidate.recordDate || ''].sort().pop() || '',
        taxDelinquent: Boolean(ex.taxDelinquent || newLists.includes('tax delinquent')),
        bankruptcy: Boolean(ex.bankruptcy || newLists.includes('bankruptcy')),
        preforeclosure: Boolean(ex.preforeclosure || newLists.includes('pre-foreclosure')),
        updatedAt: nowIso,
      });

      plan.merge.push({ id: matchedId, before: ex, after: merged });
      existingById.set(matchedId, merged);
      for (const k of recordLookupKeys(merged)) existingByKey.set(k, matchedId);
      registerInSeenLedger(seenLedger, merged, nowIso);
      continue;
    }

    // Check persistent seen ledger (deleted/removed house stays gone forever!)
    let previouslySeen = false;
    for (const k of keys) {
      if (seenLedger.keys[k]) { previouslySeen = true; break; }
    }
    if (previouslySeen) {
      plan.skippedPreviouslySeen += 1;
      continue;
    }

    let finalRec = candidate;
    if (matchedContact) {
      const contactLists = extractDistressLists(matchedContact);
      const combinedLists = unionList(contactLists, candidate.distressLists);
      if (combinedLists.length > candidate.distressLists.length) {
        const stackCount = combinedLists.length;
        const superStack = stackCount >= 2;
        const priority = computePriority(combinedLists);
        const marketId = resolveMarketId(candidate.market);
        finalRec = Object.assign({}, candidate, {
          distressSignal: primarySignalFor(combinedLists),
          distressLists: combinedLists,
          stackSignals: combinedLists.map(displaySignalFor),
          stackCount,
          superStack,
          priority,
          tags: buildTagsForLead(marketId, combinedLists, superStack, priority, matchedContact.tags),
          taxDelinquent: combinedLists.includes('tax delinquent'),
          bankruptcy: combinedLists.includes('bankruptcy'),
          preforeclosure: combinedLists.includes('pre-foreclosure'),
        });
      }
    }

    plan.create.push(finalRec);
    existingById.set(finalRec.id, finalRec);
    for (const k of recordLookupKeys(finalRec)) existingByKey.set(k, finalRec.id);
    registerInSeenLedger(seenLedger, finalRec, nowIso);
  }

  return plan;
}

// ---------- Fail-closed Blobs I/O ----------
// Matches cc-buyer-hunter-lib.js / cc-reliability-lib.js (confirmed working on Netlify Scheduled Functions).
function openBlobStore(name, event) {
  const blobs = require('@netlify/blobs');
  try {
    if (typeof blobs.connectLambda === 'function' && event) blobs.connectLambda(event);
  } catch (e) { /* best-effort */ }
  return blobs.getStore({ name });
}

// STRICT read: returns null ONLY when key does not exist; THROWS on any store error!
// A failed read is NEVER treated as empty and can NEVER overwrite data.
async function readStoreJsonStrict(store, key, consistency) {
  // Never strong consistency: production Lambda-compat Blobs throws on it (see deals-api.js).
  const v = await store.get(key, { type: 'json' });
  if (v === null || v === undefined) return null;
  return v;
}

async function writeStoreJson(store, key, obj) {
  if (typeof store.setJSON === 'function') {
    await store.setJSON(key, obj);
  } else {
    await store.set(key, JSON.stringify(obj), { contentType: 'application/json' });
  }
}

async function loadExistingAccLeadsStrict(accStore, marketId) {
  const marketKey = MARKET_KEY_PREFIX + marketId;
  const [mergedShard, manual, shared] = await Promise.all([
    loadMarketLeadsMerged(accStore, marketId),
    readStoreJsonStrict(accStore, MANUAL_LEADS_KEY),
    readStoreJsonStrict(accStore, 'leads'),
  ]);

  const marketLeads = mergedShard.marketLeads;
  const manualLeads = Array.isArray(manual) ? manual : manual && Array.isArray(manual.leads) ? manual.leads : [];
  const sharedLeads = Array.isArray(shared) ? shared : shared && Array.isArray(shared.leads) ? shared.leads : [];

  const combined = [];
  const seenIds = new Set();
  for (const r of [...marketLeads, ...manualLeads, ...sharedLeads]) {
    if (!r || typeof r !== 'object') continue;
    const id = String(r.id || '');
    if (id && seenIds.has(id)) continue;
    if (id) seenIds.add(id);
    combined.push(r);
  }
  return { marketLeads, existingLeads: combined, marketKey };
}

// List ALL keys in a store. @netlify/blobs 11.x: store.list() with no
// options follows every next_cursor internally and returns the complete set
// (no cursor is ever returned), so one call is a full listing. If a future
// version returns a cursor, follow it explicitly.
async function listAllKeysStrict(store) {
  const keys = [];
  const etags = new Map();
  let cursor;
  do {
    const page = cursor ? await store.list({ cursor }) : await store.list();
    if (!page || !Array.isArray(page.blobs)) throw new Error('Fail-closed: store list returned no blob list');
    for (const b of page.blobs) {
      const k = typeof b === 'string' ? b : b && b.key;
      if (!k || k.startsWith('counter-') || k === 'index') continue;
      keys.push(k);
      if (b && typeof b === 'object' && b.etag) etags.set(k, String(b.etag));
    }
    cursor = page.cursor || undefined;
  } while (cursor);
  return { keys, etags };
}

// ---------- Protected-contact index (bounded cost) ----------
// Instead of reading every cc-enrollments + cc-conversations blob on every
// run, keep a compact index in acc_leads ('marcus-protected-index'):
//   { version, complete, builtAt, updatedAt,
//     stores: { <store>: { entries: { <blobKey>: { etag, keys:[lookupKeys], reason, lists } } } } }
// Each refresh lists keys (cheap), re-reads ONLY new/changed blobs (etag),
// drops deleted blobs, and stops cleanly at its time budget while saving
// progress. Staging is allowed ONLY when the index is complete, so a
// contacted/opted-out record can never be missed; an incomplete index fails
// closed (zero lead writes) and is recorded in marcus-manifest.
const PROTECTED_INDEX_KEY = 'marcus-protected-index';

function summarizeProtectedRecord(rec) {
  if (!rec || typeof rec !== 'object') return { keys: [], reason: null, lists: [] };
  return { keys: recordLookupKeys(rec), reason: protectedReason(rec), lists: extractDistressLists(rec) };
}

async function refreshProtectedIndex(accStore, stores, opts = {}) {
  const deadlineAt = opts.deadlineAt || 0;
  const concurrency = opts.concurrency || 25;
  // Progress is ALWAYS persisted, including dry runs: the index is a derived
  // cache, not lead data, and a dry run that saved nothing restarted from
  // zero on every retry (Dec 30 seed-import 503 loop).
  const persist = opts.persist !== false;
  // Checkpoint by time, not by record count: rewriting the whole ~35k-entry
  // index every 250 reads wasted budget.
  const checkpointMs = opts.checkpointMs || 4000;
  let lastCheckpointAt = Date.now();
  // Strong consistency so the next call (or the background builder) sees the
  // progress already saved.
  const idx = (await readStoreJsonStrict(accStore, PROTECTED_INDEX_KEY, 'strong')) || { version: 1, complete: false, stores: {} };
  idx.stores = idx.stores || {};
  let pending = 0;
  let read = 0;
  let unreadable = 0;
  let sinceCheckpoint = 0;
  let checkpoints = 0;
  const outOfTime = () => deadlineAt && Date.now() > deadlineAt;
  async function checkpoint() {
    if (!persist) return;
    idx.updatedAt = new Date().toISOString();
    await writeStoreJson(accStore, PROTECTED_INDEX_KEY, idx);
    checkpoints += 1;
    sinceCheckpoint = 0;
    lastCheckpointAt = Date.now();
  }
  for (const [name, store] of Object.entries(stores)) {
    if (!store) continue;
    const bucket = idx.stores[name] || { entries: {} };
    bucket.entries = bucket.entries || {};
    idx.stores[name] = bucket;
    const { keys, etags } = await listAllKeysStrict(store);
    const present = new Set(keys);
    for (const k of Object.keys(bucket.entries)) if (!present.has(k)) delete bucket.entries[k];
    const stale = keys.filter((k) => {
      const prev = bucket.entries[k];
      if (!prev) return true;
      const et = etags.get(k);
      return et ? prev.etag !== et : false;
    });
    let next = 0;
    let stopped = false;
    let fatal = null;
    async function worker() {
      while (next < stale.length && !stopped && !fatal) {
        if (outOfTime()) { stopped = true; break; }
        const i = next;
        next += 1;
        const k = stale[i];
        let rec;
        try {
          rec = await readStoreJsonStrict(store, k);
        } catch (e) {
          // A blob that is not valid JSON can never be indexed; record it and
          // keep it pending (fail closed) instead of aborting all progress.
          if (e instanceof SyntaxError) {
            bucket.entries[k] = { etag: etags.get(k) || null, unreadable: true, keys: [], reason: null, lists: [] };
            unreadable += 1;
            continue;
          }
          fatal = e; // store error: stop, save progress, rethrow (fail closed)
          break;
        }
        read += 1;
        bucket.entries[k] = Object.assign({ etag: etags.get(k) || null }, summarizeProtectedRecord(rec));
        sinceCheckpoint += 1;
        if (sinceCheckpoint > 0 && Date.now() - lastCheckpointAt >= checkpointMs && !outOfTime()) {
          try { await checkpoint(); } catch (e) { fatal = e; break; }
        }
      }
    }
    const ws = [];
    for (let w = 0; w < Math.min(concurrency, Math.max(1, stale.length)); w += 1) ws.push(worker());
    await Promise.all(ws);
    const unread = keys.filter((k) => bucket.entries[k] && bucket.entries[k].unreadable).length;
    const missing = keys.filter((k) => !bucket.entries[k]).length;
    bucket.keyCount = keys.length;
    bucket.unreadable = unread;
    pending += missing + unread;
    if (fatal) {
      try { await checkpoint(); } catch (e2) { /* original error wins */ }
      throw fatal;
    }
    if (stopped) {
      // Remaining stores not scanned this call still count as pending.
      for (const [other, st] of Object.entries(stores)) {
        if (other !== name && st && !(idx.stores[other] && idx.stores[other].scanned)) pending += 1;
      }
      break;
    }
    bucket.scanned = true;
  }
  idx.complete = pending === 0;
  idx.updatedAt = new Date().toISOString();
  if (idx.complete) idx.builtAt = idx.updatedAt;
  if (persist) await writeStoreJson(accStore, PROTECTED_INDEX_KEY, idx);
  return { index: idx, complete: idx.complete, pending, read, unreadable, checkpoints };
}


// Lock so only one background index builder runs at a time.
const PROTECTED_INDEX_LOCK_KEY = 'marcus-protected-index-lock';
const PROTECTED_INDEX_LOCK_STALE_MS = 3 * 60 * 1000;
async function readProtectedIndexLock(accStore) {
  return readStoreJsonStrict(accStore, PROTECTED_INDEX_LOCK_KEY, 'strong');
}
async function acquireProtectedIndexLock(accStore, owner, nowMs = Date.now()) {
  const cur = await readProtectedIndexLock(accStore);
  if (cur && cur.owner && nowMs - (cur.heartbeatAt || cur.startedAt || 0) < PROTECTED_INDEX_LOCK_STALE_MS) {
    return { acquired: false, lock: cur };
  }
  const lock = { owner, startedAt: nowMs, heartbeatAt: nowMs };
  await writeStoreJson(accStore, PROTECTED_INDEX_LOCK_KEY, lock);
  return { acquired: true, lock };
}
async function releaseProtectedIndexLock(accStore, owner) {
  const cur = await readProtectedIndexLock(accStore);
  if (cur && cur.owner === owner) await writeStoreJson(accStore, PROTECTED_INDEX_LOCK_KEY, { owner: null, releasedAt: Date.now() });
}


// ---------- Append-only Marcus storage (Dec 30, 2026 lost-update fix) ----------
// Production Lambda-compat Blobs cannot use strong reads, so a read right
// after another call's write can return the older copy. Read-modify-write of
// one shared key (market shard, seen ledger, manifest) then loses the earlier
// write. Instead every change is written to its own new key and readers merge
// the base key with all delta keys. No writer ever rewrites another writer's key.
const BATCH_PREFIX = 'marcus-batch:';
const SEEN_DELTA_PREFIX = 'marcus-seen-delta:';
const MANIFEST_EVENT_PREFIX = 'marcus-manifest-event:';

function newDeltaId() {
  return Date.now().toString(36).padStart(9, '0') + '-' + Math.random().toString(36).slice(2, 10);
}

async function listKeysWithPrefix(store, prefix) {
  const keys = [];
  let cursor;
  do {
    const opts = cursor ? { prefix, cursor } : { prefix };
    const page = await store.list(opts);
    if (!page || !Array.isArray(page.blobs)) throw new Error('Fail-closed: store list returned no blob list');
    for (const b of page.blobs) {
      const k = typeof b === 'string' ? b : b && b.key;
      if (k && k.startsWith(prefix)) keys.push(k);
    }
    cursor = page.cursor || undefined;
  } while (cursor);
  return keys.sort();
}

async function readManyJson(store, keys) {
  const out = new Array(keys.length);
  let next = 0;
  async function worker() {
    while (next < keys.length) {
      const i = next++;
      out[i] = await readStoreJsonStrict(store, keys[i]);
    }
  }
  const ws = [];
  for (let w = 0; w < Math.min(20, Math.max(1, keys.length)); w += 1) ws.push(worker());
  await Promise.all(ws);
  return out;
}

function leadMatchesDelete(l, d) {
  if (!l || !d) return false;
  if (d.id && String(l.id || '') === String(d.id)) return true;
  if (Array.isArray(d.keys) && d.keys.length) {
    const ks = recordLookupKeys(l);
    return ks.some((k) => d.keys.includes(k));
  }
  return false;
}

// Returns { marketLeads, deltaCount }.
async function loadMarketLeadsMerged(accStore, marketId) {
  const base = await readStoreJsonStrict(accStore, MARKET_KEY_PREFIX + marketId);
  let leads = Array.isArray(base) ? base.slice() : base && Array.isArray(base.leads) ? base.leads.slice() : [];
  const keys = await listKeysWithPrefix(accStore, BATCH_PREFIX + marketId + ':');
  const deltas = await readManyJson(accStore, keys);
  for (const d of deltas) {
    if (!d || typeof d !== 'object') continue;
    for (const del of Array.isArray(d.deletes) ? d.deletes : []) {
      leads = leads.filter((l) => !leadMatchesDelete(l, del));
    }
    for (const u of Array.isArray(d.upserts) ? d.upserts : []) {
      if (!u || typeof u !== 'object') continue;
      const id = String(u.id || '');
      const i = id ? leads.findIndex((l) => l && String(l.id || '') === id) : -1;
      if (i >= 0) leads[i] = u;
      else leads.push(u);
    }
    for (const p of Array.isArray(d.patches) ? d.patches : []) {
      if (!p || !p.id) continue;
      const i = leads.findIndex((l) => l && String(l.id || '') === String(p.id));
      if (i >= 0) leads[i] = Object.assign({}, leads[i], p.fields || {});
    }
  }
  return { marketLeads: leads, deltaCount: keys.length };
}

async function appendMarketDelta(accStore, marketId, delta) {
  const key = BATCH_PREFIX + marketId + ':' + newDeltaId();
  await writeStoreJson(accStore, key, Object.assign({ v: 1, at: new Date().toISOString() }, delta));
  return key;
}

async function loadSeenLedgerMerged(accStore, marketId) {
  const base = await readStoreJsonStrict(accStore, SEEN_KEY_PREFIX + marketId);
  const ledger = base && typeof base === 'object' ? JSON.parse(JSON.stringify(base)) : null;
  const keys = await listKeysWithPrefix(accStore, SEEN_DELTA_PREFIX + marketId + ':');
  if (!keys.length) return ledger;
  const out = ledger || { version: 1, keys: {} };
  out.keys = out.keys && typeof out.keys === 'object' ? out.keys : {};
  const deltas = await readManyJson(accStore, keys);
  for (const d of deltas) {
    if (!d || !d.keys) continue;
    for (const [k, v] of Object.entries(d.keys)) {
      const prev = out.keys[k];
      // A deletion mark is never cleared by a later non-deletion entry.
      out.keys[k] = prev ? Object.assign({}, prev, v, prev.deletedAt && !v.deletedAt ? { deletedAt: prev.deletedAt } : {}) : v;
    }
  }
  out.count = Object.keys(out.keys).length;
  return out;
}

async function appendSeenDelta(accStore, marketId, before, after) {
  const prevKeys = (before && before.keys) || {};
  const changed = {};
  for (const [k, v] of Object.entries((after && after.keys) || {})) {
    if (JSON.stringify(prevKeys[k]) !== JSON.stringify(v)) changed[k] = v;
  }
  if (!Object.keys(changed).length) return null;
  const key = SEEN_DELTA_PREFIX + marketId + ':' + newDeltaId();
  await writeStoreJson(accStore, key, { v: 1, at: new Date().toISOString(), keys: changed });
  return key;
}

async function appendManifestEvent(accStore, event) {
  const key = MANIFEST_EVENT_PREFIX + newDeltaId();
  await writeStoreJson(accStore, key, Object.assign({ v: 1, at: new Date().toISOString() }, event));
  return key;
}

async function loadManifestMerged(accStore) {
  const base = await readStoreJsonStrict(accStore, MANIFEST_KEY);
  const manifest = base && typeof base === 'object' ? JSON.parse(JSON.stringify(base)) : { runs: {} };
  manifest.runs = manifest.runs || {};
  const keys = await listKeysWithPrefix(accStore, MANIFEST_EVENT_PREFIX);
  const events = await readManyJson(accStore, keys);
  for (const e of events) {
    if (!e) continue;
    if (e.kind === 'seedImport') {
      manifest.seedImport = manifest.seedImport || {};
      const prev = manifest.seedImport[e.market] || { created: 0, merged: 0, chunks: 0 };
      manifest.seedImport[e.market] = { created: prev.created + (e.created || 0), merged: prev.merged + (e.merged || 0), chunks: prev.chunks + 1, lastChunk: e.chunk || null, totalChunks: e.totalChunks || null, updatedAt: e.at };
    } else if (e.kind === 'run' && e.sourceId) {
      manifest.runs[e.sourceId] = e.entry;
      if (e.entry && e.entry.ok === false) {
        manifest.failures = Array.isArray(manifest.failures) ? manifest.failures : [];
        manifest.failures.push(Object.assign({ sourceId: e.sourceId }, e.entry));
        manifest.failures = manifest.failures.slice(-50);
      }
    }
  }
  return manifest;
}

// Flatten the index into pseudo-records the planner understands.
function protectedRecordsFromIndex(idx) {
  const out = [];
  for (const bucket of Object.values((idx && idx.stores) || {})) {
    for (const e of Object.values((bucket && bucket.entries) || {})) {
      if (!e) continue;
      const rec = { dedupeKeys: e.keys || [], distressLists: e.lists || [] };
      if (e.reason === 'optedOut') rec.dnd = true;
      else if (e.reason === 'badNumber') rec.badNumber = true;
      else if (e.reason === 'contacted') rec.contacted = true;
      out.push(rec);
    }
  }
  return out;
}

async function recordRunStatus(accStore, sourceId, entry) {
  try {
    // Append-only: never rewrite the shared manifest key.
    await appendManifestEvent(accStore, { kind: 'run', sourceId, entry });
  } catch (e) { /* status recording must never mask the original error */ }
}

// ---------- Single-source runner ----------
// opts.live: write staged leads. opts.readStores: also read real stores when
// not live (verification dry run against live data, zero writes).
async function runSource(sourceId, opts = {}) {
  const src = SOURCES.find((s) => s.id === sourceId);
  if (!src) throw new Error('Unknown Marcus source: ' + sourceId);
  const env = opts.env || process.env;
  const live = opts.live !== undefined ? Boolean(opts.live) : String(env.MARCUS_LIST_HUNTER_LIVE || '') === '1';
  const readStores = live || opts.readStores === true;
  const now = opts.now || new Date();
  const nowMs = now.getTime();
  const t0 = Date.now();
  const deadlineAt = opts.deadlineMs ? t0 + opts.deadlineMs : t0 + 22000;
  const scanDeadlineAt = deadlineAt - 4000; // leave room to write results

  const adapter = ADAPTERS[src.id];
  const pulled = await adapter(opts.fetchFn, now, opts);
  const stacked = stackRows(pulled.rows);
  const pullMs = Date.now() - t0;

  let plan = null;
  let wroteLiveData = false;
  let indexInfo = null;
  let accStore = null;

  if (readStores) {
    accStore = opts.accStore || openBlobStore(ACC_LEADS_STORE, opts.event);
    const contactsStore = opts.contactsStore !== undefined ? opts.contactsStore : openBlobStore(CONTACTS_STORE, opts.event);
    const convStore = opts.convStore !== undefined ? opts.convStore : openBlobStore(CONVERSATIONS_STORE, opts.event);
    try {
      const [{ marketLeads, existingLeads, marketKey }, seenLedger] = await Promise.all([
        loadExistingAccLeadsStrict(accStore, src.market),
        loadSeenLedgerMerged(accStore, src.market),
      ]);
      indexInfo = await refreshProtectedIndex(
        accStore,
        { [CONTACTS_STORE]: contactsStore, [CONVERSATIONS_STORE]: convStore },
        { deadlineAt: scanDeadlineAt, persist: live }
      );
      if (!indexInfo.complete) {
        const err = new Error('Fail-closed: protected-contact index incomplete (' + indexInfo.pending + ' records still to scan); no leads written');
        err.code = 'PROTECTED_INDEX_INCOMPLETE';
        throw err;
      }
      const contacts = protectedRecordsFromIndex(indexInfo.index);
      plan = planAccLeadsStaging(stacked, { existingLeads, contacts, conversations: [], seenLedger, nowMs });

      if (live && (plan.create.length > 0 || plan.merge.length > 0)) {
        const mergedById = new Map(plan.merge.map((m) => [m.id, m.after]));
        const nextLeads = marketLeads.map((l) => mergedById.get(String(l.id || '')) || l);
        const presentIds = new Set(nextLeads.map((l) => String(l.id || '')));
        for (const m of plan.merge) {
          if (!presentIds.has(String(m.id))) { nextLeads.push(m.after); presentIds.add(String(m.id)); }
        }
        for (const c of plan.create) {
          if (!presentIds.has(String(c.id))) { nextLeads.push(c); presentIds.add(String(c.id)); }
        }
        await appendMarketDelta(accStore, src.market, { upserts: plan.merge.map((m) => m.after).concat(plan.create) });
        wroteLiveData = true;
      }
      if (live && (plan.create.length > 0 || plan.merge.length > 0 || (!seenLedger && Object.keys(plan.seenLedger.keys).length > 0))) {
        await appendSeenDelta(accStore, src.market, seenLedger, plan.seenLedger);
        wroteLiveData = true;
      }
      if (live) {
        await recordRunStatus(accStore, src.id, {
          ok: true, ranAt: new Date(nowMs).toISOString(), market: src.market, list: src.list, schedule: src.schedule,
          pulledRows: pulled.rows.length, uniqueProperties: stacked.length, created: plan.create.length, merged: plan.merge.length,
          unchanged: plan.unchanged, skippedProtected: plan.skippedProtected, skippedPreviouslySeen: plan.skippedPreviouslySeen,
          protectedIndexRead: indexInfo.read, ms: Date.now() - t0, error: null,
        });
      }
    } catch (e) {
      if (live && accStore) {
        await recordRunStatus(accStore, src.id, {
          ok: false, failedAt: new Date().toISOString(), market: src.market, list: src.list,
          code: e && e.code ? e.code : 'RUN_FAILED', error: String((e && e.message) || e).slice(0, 300), wroteLiveData,
        });
      }
      throw e;
    }
  } else {
    plan = planAccLeadsStaging(stacked, {
      existingLeads: opts.existingLeads || [],
      contacts: opts.contacts || [],
      conversations: opts.conversations || [],
      seenLedger: opts.seenLedger || null,
      nowMs,
    });
  }

  const totalMs = Date.now() - t0;
  const { rows: _omit, ...adapterStats } = pulled;
  return {
    ok: true,
    agent: 'Marcus List Hunter',
    version: 4,
    sourceId: src.id,
    market: src.market,
    marketLabel: MARKETS[src.market].label,
    list: src.list,
    schedule: src.schedule,
    store: ACC_LEADS_STORE,
    ranAt: new Date(nowMs).toISOString(),
    live,
    dryRun: !live,
    readRealStores: readStores,
    wroteLiveData,
    pullMs,
    ms: totalMs,
    pulledRows: pulled.rows.length,
    uniqueProperties: stacked.length,
    superStackCount: stacked.filter((l) => l.superStack).length,
    lowPriorityFireCount: stacked.filter((l) => l.priority === 'low').length,
    created: plan.create.length,
    merged: plan.merge.length,
    unchanged: plan.unchanged,
    skippedProtected: plan.skippedProtected,
    skippedPreviouslySeen: plan.skippedPreviouslySeen,
    protectedIndex: indexInfo ? { complete: indexInfo.complete, pending: indexInfo.pending, recordsRead: indexInfo.read } : null,
    stats: adapterStats,
    leads: opts.includeLeads ? stacked : undefined,
  };
}

async function pullAll(opts = {}) {
  const fetchFn = opts.fetchFn;
  const now = opts.now || new Date();
  const report = { sources: [], notAvailable: NOT_AVAILABLE };
  const rows = [];
  const results = await Promise.all(
    SOURCES.map(async (s) => {
      const t0 = Date.now();
      try {
        const r = await ADAPTERS[s.id](fetchFn, now, opts);
        const { rows: rr, ...stats } = r;
        return {
          rows: rr,
          rep: Object.assign(
            { id: s.id, fnName: s.fnName, schedule: s.schedule, market: s.market, list: s.list, status: 'ok', kept: rr.length, ms: Date.now() - t0 },
            stats
          ),
        };
      } catch (e) {
        return {
          rows: [],
          rep: { id: s.id, fnName: s.fnName, schedule: s.schedule, market: s.market, list: s.list, status: 'error', error: String((e && e.message) || e), kept: 0, ms: Date.now() - t0 },
        };
      }
    })
  );
  for (const x of results) {
    rows.push(...x.rows);
    report.sources.push(x.rep);
  }
  for (const m of opts.manualRows || []) rows.push(m);
  return { rows, report };
}

function createScheduledModule(sourceId) {
  const src = SOURCES.find((s) => s.id === sourceId);
  if (!src) throw new Error('Unknown Marcus source: ' + sourceId);

  async function runScheduled(event, deps = {}) {
    const headers = (event && event.headers) || {};
    if (headers['x-nf-event'] !== 'schedule') {
      return { statusCode: 403, body: JSON.stringify({ error: 'Scheduled only' }) };
    }
    const env = deps.env || process.env;
    const live = String(env.MARCUS_LIST_HUNTER_LIVE || '') === '1';
    if (!live) {
      return {
        statusCode: 200,
        body: JSON.stringify({
          ok: true,
          ran: false,
          live: false,
          dryRun: true,
          wroteLiveData: false,
          sourceId: src.id,
          schedule: src.schedule,
          reason: 'MARCUS_LIST_HUNTER_LIVE not enabled',
        }),
      };
    }
    const summary = await runSource(src.id, Object.assign({ event, env, live: true }, deps));
    return { statusCode: 200, body: JSON.stringify(summary) };
  }

  const handler = async (event) => {
    try {
      return await runScheduled(event);
    } catch (e) {
      return {
        statusCode: 500,
        body: JSON.stringify({ ok: false, sourceId: src.id, error: String((e && e.message) || e) }),
      };
    }
  };

  const config = { schedule: src.schedule };
  return { handler, runScheduled, config, sourceId: src.id, schedule: src.schedule };
}

module.exports = {
  ACC_LEADS_STORE,
  CONTACTS_STORE,
  CONVERSATIONS_STORE,
  SEEN_KEY_PREFIX,
  MARKET_KEY_PREFIX,
  MANUAL_LEADS_KEY,
  MANIFEST_KEY,
  BATCH_PREFIX,
  loadMarketLeadsMerged,
  appendMarketDelta,
  loadSeenLedgerMerged,
  appendSeenDelta,
  appendManifestEvent,
  loadManifestMerged,
  SOURCE_TAG,
  STAGED_STATUS,
  MARKETS,
  LISTS,
  MANUAL_TAGS,
  SIGNAL_DISPLAY,
  SOURCES,
  NOT_AVAILABLE,
  ADAPTERS,
  clean,
  normStreet,
  normCity,
  normState,
  normZip,
  normParcel,
  normAddrZipKey,
  normAddrCityKey,
  addressKeyOf,
  parcelKeyOf,
  leadIdFromKey,
  resolveMarketId,
  marketLabelFor,
  canonicalDistressList,
  displaySignalFor,
  primarySignalFor,
  computePriority,
  isGovOwner,
  hasStreetNumber,
  manualMotivationTags,
  protectedReason,
  recordLookupKeys,
  extractDistressLists,
  enrichMissingZips,
  stackRows,
  buildAccLeadRecord,
  buildSeenLedger,
  registerInSeenLedger,
  planAccLeadsStaging,
  openBlobStore,
  readStoreJsonStrict,
  writeStoreJson,
  loadExistingAccLeadsStrict,
  listAllKeysStrict,
  PROTECTED_INDEX_KEY,
  PROTECTED_INDEX_LOCK_KEY,
  acquireProtectedIndexLock,
  releaseProtectedIndexLock,
  readProtectedIndexLock,
  refreshProtectedIndex,
  protectedRecordsFromIndex,
  recordRunStatus,
  runSource,
  pullAll,
  createScheduledModule,
};
