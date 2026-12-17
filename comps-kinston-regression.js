// Kinston not-clean comps regression (Dec 17, 2026)
// Loviette Leathers 108 N Dover St, Kinston NC 28501 twice: verified
// comps unavailable, ARV/MAO/LAO withheld, specs/legal/APN blank,
// rejected Gemini anchors changed between runs.
process.env.CC_COUNTY_LEGAL_OFF = '1'; // no network in tests
delete process.env.GEMINI_API_KEY;
const assert = require('assert');
const gc = require('./netlify/functions/gemini-comps.js');
const T = gc._test;
const CL = require('./netlify/functions/cc-county-legal.js');
let n = 0; const ok = (c, m) => { assert(c, m); n++; };
const recent = new Date(Date.now() - 60 * 864e5).toISOString().slice(0, 10);

// 1) Close-match thin: 2 verified anchors, no prior -> LOW numbers, not blank, not stamped
const kin = { address: '108 N Dover St, Kinston, NC 28501', beds: 3, baths: 1, sqft: 1100 };
const kinSales = [
  { address: '1200 Desmond St, Kinston, NC 28501', amount: 95000, date: recent, beds: 3, baths: 1, sqft: 1050, distance: 0.8 },
  { address: '1105 N East St, Kinston, NC 28501', amount: 102000, date: recent, beds: 3, baths: 1, sqft: 1150, distance: 1.1 },
];
const cm = T.deterministicComps(kin, kinSales, null);
ok(cm.thin && cm.closeMatchThin && cm.doNotStamp, 'kinston close-match thin labeled, no stamp');
ok(cm.arv === 95000 && cm.arvHigh === 102000 && cm.anchorCount === 2, 'kinston LOW arv lowest anchor got ' + cm.arv);
const kinMath = T.offerMath(cm.arv, 30000);
ok(kinMath.mao === Math.round(65000 * 0.70) && kinMath.lao === Math.round(kinMath.mao * 0.70), 'kinston MAO/LAO tier math present');
// prior headline still wins over close-match (Brenda hold rule)
const cmPrior = T.deterministicComps(kin, kinSales, 110000);
ok(cmPrior.arv === 110000 && !cmPrior.closeMatchThin, 'prior headline wins, close-match does not override');
// zero anchors + no prior stays honest withheld, never invented
const zero = T.deterministicComps(kin, [], null);
ok(zero.thin && zero.arv === null && zero.noAnchor, 'zero anchors withheld honestly');

// 1b) Subject specs unknown: mixed bed/bath anchors never price together
const mixed = T.deterministicComps({ address: kin.address, beds: null, baths: null, sqft: null }, kinSales.concat([
  { address: '300 Dover St, Kinston, NC 28501', amount: 140000, date: recent, beds: 4, baths: 2, sqft: 1600, distance: 0.5 }]), null);
ok(mixed.best3.every(b => b.beds === 3 && b.baths === 1), 'unknown subject: single bed/bath cluster only');

// 2) Widened area: same-city adjacent ZIP anchors only on widen pass, labeled
const read = { arv: 100000, best3: [
  { address: '1502 Parker St, Kinston, NC 28504', amount: 98000, date: recent, beds: 3, baths: 1, sqft: 1080, source: 'county', sourceUrl: 'https://example.com/sale', why: 'renovated' },
  { address: '999 Other St, Greenville, NC 27834', amount: 99000, date: recent, beds: 3, baths: 1, sqft: 1080, source: 'county', sourceUrl: 'https://example.com/sale2', why: 'renovated' },
]};
const droppedNarrow = T.guardRead(JSON.parse(JSON.stringify(read)), kin.address, [], { requireVerified: true, subjectBeds: 3, subjectBaths: 1, subjectSqft: 1100 });
ok(droppedNarrow.length === 2, 'narrow pass rejects both different-ZIP anchors');
const r2 = JSON.parse(JSON.stringify(read));
const droppedWide = T.guardRead(r2, kin.address, [], { requireVerified: true, allowWidenedArea: true, subjectBeds: 3, subjectBaths: 1, subjectSqft: 1100 });
ok(r2.best3.length === 1 && r2.best3[0].widenedArea === true, 'widen pass keeps same-city adjacent ZIP labeled');
ok(droppedWide.some(d => /Greenville|999 Other/.test(d)), 'different city still rejected on widen');

// 3) Anchor pool merge: partial sets from different models/waves combine, dedupe, stable order
const pool = T.mergeAnchorPool([
  { best3: [{ address: '1200 Desmond St', amount: 95000 }, { address: '1105 N East St', amount: 102000, date: recent, beds: 3, baths: 1, sqft: 1150, sourceUrl: 'https://x' }] },
  { best3: [{ address: '1502 Parker St', amount: 98000 }, { address: '1105 N East St', amount: 102000 }] },
]);
ok(pool.length === 3, 'pool merges 2+2 deduped to 3 got ' + pool.length);
ok(pool.find(b => /East/.test(b.address)).sourceUrl === 'https://x', 'pool keeps most complete copy');
ok(JSON.stringify(T.mergeAnchorPool([{ best3: pool }])) === JSON.stringify(pool), 'pool order stable on repeat');

// 4) Benchmarks hold: Brenda $110,900 / Birmingham $67,367 / Indy $140,541
const brenda = T.deterministicComps({ address: '2224 W 44th St, Jacksonville, FL 32209', beds: 2, baths: 1, sqft: 888 }, [
  { address: '2245 W 43rd St', amount: 110900, date: recent, beds: 2, baths: 1, sqft: 900, distance: 0.2 },
  { address: '3316 Marlo St', amount: 125000, date: recent, beds: 2, baths: 1, sqft: 910, distance: 0.9 },
  { address: '1559 W 31st St', amount: 113000, date: recent, beds: 2, baths: 1, sqft: 880, distance: 1.4 },
], 110000);
ok(brenda.thin && brenda.doNotStamp && brenda.arv === 110900, 'Brenda holds $110,900 got ' + brenda.arv);
const bham = T.deterministicComps({ address: '7122 2nd Ave S, Birmingham, AL 35206', beds: 3, baths: 1, sqft: 1100 }, [
  { address: '7100 2nd Ave S', amount: 67367, date: recent, beds: 3, baths: 1, sqft: 1080, distance: 0.3 },
  { address: '7200 3rd Ave S', amount: 72000, date: recent, beds: 3, baths: 1, sqft: 1120, distance: 0.6 },
  { address: '7300 4th Ave S', amount: 75000, date: recent, beds: 3, baths: 1, sqft: 1150, distance: 0.9 },
], null);
ok(!bham.thin && bham.arv === 67367, 'Birmingham holds $67,367 got ' + bham.arv);
const indy = T.deterministicComps({ address: '1622 S State Ave, Indianapolis, IN 46203', beds: 3, baths: null, sqft: 1200 }, [
  { address: '1600 S State Ave', amount: 140541, date: recent, beds: 3, baths: 1, sqft: 1180, distance: 0.2 },
  { address: '1700 S State Ave', amount: 150000, date: recent, beds: 3, baths: 1, sqft: 1220, distance: 0.5 },
  { address: '1800 S State Ave', amount: 155000, date: recent, beds: 3, baths: 1, sqft: 1250, distance: 0.8 },
], null);
ok(!indy.thin && indy.arv === 140541, 'Indy holds $140,541 with assumed 1 bath got ' + indy.arv);

// 5) NC statewide county legal routing + exact Kinston lookup (mock GIS)
ok(CL.route({ city: 'Kinston', state: 'NC' }) === 'nc', 'Kinston routes to NC OneMap');
ok(CL.route({ city: 'Washington', state: 'NC' }) === 'nc', 'Washington NC still routes NC');
ok(CL.route({ city: 'Greenville', state: 'NC' }) === 'nc', 'Greenville NC routes NC statewide');

(async () => {
  const mock = attrs => async () => ({ json: async () => ({ features: attrs.map(a => ({ attributes: a })) }) });
  let r = await CL.lookup({ street: '108 N Dover St', city: 'Kinston', state: 'NC', zip: '28501' },
    mock([{ parno: '54001_1234-56-7890', legdecfull: 'LOT 7 BLK B DOVER HEIGHTS', ownname: 'LEATHERS LOVIETTE', siteadd: '108 N DOVER ST', scity: 'KINSTON', szip: '28501', cntyname: 'Lenoir' }]));
  ok(r.found && r.legal === 'LOT 7 BLK B DOVER HEIGHTS' && r.apn === '1234-56-7890', 'Kinston legal/APN exact from NC OneMap');
  ok(r.county === 'Lenoir County, NC', 'county from record: ' + r.county);
  r = await CL.lookup({ street: '108 N Dover St', city: 'Kinston', state: 'NC', zip: '28501' },
    mock([{ parno: 'X', legdecfull: 'LOT 9', siteadd: '108 S DOVER ST', scity: 'KINSTON', szip: '28501', cntyname: 'Lenoir' }]));
  ok(!r.found && r.legal === 'NOT FOUND', 'wrong directional never supplies legal');

  // 6) Handler repeat stability: thin close-match identical + cached inside 30m
  const stores = { 'cc-comps-cache': new Map(), 'deal-rooms': new Map() };
  T.setCacheStore((name) => ({ get: async (k) => stores[name].get(k) || null, setJSON: async (k, val) => stores[name].set(k, val) }));
  const call = () => gc.handler({ httpMethod: 'POST', body: JSON.stringify({ subject: kin, sales: kinSales, repairs: 30000 }) }).then(x => JSON.parse(x.body));
  const a = await call(); const b = await call();
  ok(a.closeMatchThin && a.arv === 95000 && a.mao > 0 && a.lao > 0, 'handler Kinston numbers present LOW');
  ok(b.cached === true && b.arv === a.arv && JSON.stringify(b.best3) === JSON.stringify(a.best3), 'repeat identical anchors/ARV from thin cache');
  ok(a.subject.legal === 'NOT FOUND' && a.subject.apn === null, 'legal honest NOT FOUND when county lookup off/unavailable');
  console.log('comps-kinston ' + n + '/' + n + ' PASS');
})().catch(e => { console.error(e); process.exit(1); });
