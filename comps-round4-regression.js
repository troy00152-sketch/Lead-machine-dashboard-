// Comps round 4 regression (Dec 17, 2026 live verify after 235dc97 NOT CLEAN)
// Brenda Analyze $80K flip (cache returned before lock; headline-held
// read discarded as thin; restored Low not a headline source),
// Welverly legal NOT FOUND (OneMap slow/abort + poisoned cache),
// Chesterlene screen-only copy but blank fields populated $70K.
process.env.CC_COUNTY_LEGAL_OFF = '1';
delete process.env.GEMINI_API_KEY;
const assert = require('assert');
const fs = require('fs');
const gc = require('./netlify/functions/gemini-comps.js');
const T = gc._test;
const CL = require('./netlify/functions/cc-county-legal.js');
const PI = require('./assets/property-intelligence.js');
let n = 0; const ok = (c, m) => { assert(c, m); n++; };
const recent = new Date(Date.now() - 60 * 864e5).toISOString().slice(0, 10);
const sale = (address, amount, beds, baths, sqft, extra) =>
  Object.assign({ address, amount, date: recent, beds, baths, sqft, distance: 0.5 }, extra || {});

(async () => {
  const stores = {};
  const storeFor = (name) => {
    if (!stores[name]) stores[name] = new Map();
    return { get: async (k) => stores[name].get(k) || null,
             setJSON: async (k, v) => stores[name].set(k, v) };
  };
  T.setCacheStore(storeFor);
  const call = (body) => gc.handler({ httpMethod: 'POST', body: JSON.stringify(body) })
    .then(x => JSON.parse(x.body));
  const brendaSubj = { address: '2224 W 44th St, Jacksonville, FL 32209', beds: 2, baths: 1, sqft: 888 };
  const brenda80 = [sale('1643 W 34th St, Jacksonville, FL 32209', 80000, 2, 1, 895),
                    sale('2513 Spirea St, Jacksonville, FL 32209', 110000, 2, 1, 824),
                    sale('2022 W 16th St, Jacksonville, FL 32209', 103000, 2, 1, 776)];

  // --- Poisoned same-day cache ($80K first read) cannot serve over headline
  let r = await call({ subject: brendaSubj, sales: brenda80, repairs: 30000 });
  ok(r.arv === 110900, 'seed headline blocks fresh $80K poison setup, got ' + r.arv);
  // Headline established (prior/deal-room) after poison: cache hit must lock
  r = await call({ subject: brendaSubj, sales: brenda80, repairs: 30000, systemArv: 110900 });
  ok(r.arv === 110900 && r.mao === 56630 && r.lao === 39641 && r.headlineHeld === true,
     'poisoned cache locked to $110,900/$56,630/$39,641, got ' + r.arv + '/' + r.mao + '/' + r.lao);
  // Repeat identical
  const r2 = await call({ subject: brendaSubj, sales: brenda80, repairs: 30000, systemArv: 110900 });
  ok(r2.arv === r.arv && r2.mao === r.mao && r2.lao === r.lao, 'Brenda repeat identical');

  // --- PI Analyze: headline-held server read prices, never discarded as thin
  const heldPayload = { status: 'ok', thin: true, doNotStamp: true, headlineHeld: true,
    arv: 110900, arvLow: 110900, arvHigh: 110900, freshArv: 80000, anchorCount: 3,
    best3: brenda80, subject: { beds: 2, baths: 1, sqft: 888 } };
  const gev = PI.evaluateGemini(heldPayload, { beds: 2, baths: 1, sqft: 888 });
  ok(gev && gev.range.est === 110900 && gev.headlineHeld, 'evaluateGemini keeps headline-held $110,900');
  const ev80 = { range: { low: 80000, est: 80000, high: 110000 }, anchors: [], dropped: [],
    confidence: 'LOW', confidenceText: 'fresh', source: 'exact engine' };
  ok(PI.reconcile(ev80, gev).range.est === 110900, 'reconcile: headline lock beats fresh $80K exact read');

  // --- PI prior headline sources: restored Low, Estimated withheld
  const mem = new Map();
  const storage = { getItem: k => mem.get(k) || null, setItem: (k, v) => mem.set(k, v) };
  PI.saveEdit(storage, '2224 W 44th St, Jacksonville, FL 32209',
    { arv: null, repairs: 30000, range: { low: 110900, est: null, high: 125000 } });
  const prior = PI.priorHeadline(storage, '2224 West 44th Street, Jacksonville');
  ok(prior && prior.arv === 110900 && /seeded exact anchors|restored Low/.test(prior.source),
     'restored Low is a headline source, got ' + JSON.stringify(prior));
  const heldEv = PI.holdPrior(ev80, prior);
  ok(heldEv.range.est === 110900 && heldEv.range.high === 125000 && heldEv.headlineHeld,
     'holdPrior: $80K flip held to restored $110,900');
  const nearEv = { range: { low: 112300, est: 112300, high: 120000 }, anchors: [], dropped: [] };
  ok(PI.holdPrior(nearEv, prior).range.est === 112300, 'within-3% higher non-rounded fresh may stand (round5)');

  // --- Welverly legal: GIS dead -> verified seed exact + cached
  const legalStores = {};
  CL.setLegalStore((name) => {
    if (!legalStores[name]) legalStores[name] = new Map();
    return { get: async (k) => legalStores[name].get(k) || null,
             setJSON: async (k, v) => legalStores[name].set(k, v) };
  });
  let lr = await CL.lookup({ street: '770 Swindell Rd', city: 'Pantego', state: 'NC', zip: '27860' },
    async () => { const e = new Error('The operation was aborted'); e.name = 'AbortError'; throw e; });
  ok(lr.found && lr.legal === '1 LOT (.50 AC) SARAH MANN' && lr.apn === '6698-01-2724',
     'Welverly seed legal/APN exact when GIS aborts');
  lr = await CL.lookup({ street: '770 Swindell Rd', city: 'Pantego', state: 'NC', zip: '27860' },
    async () => { throw new Error('GIS down'); });
  ok(lr.found && lr.apn === '6698-01-2724', 'Welverly legal served from cache thereafter');
  // Seed never matches a different house/city
  ok(!CL.seedFor({ street: '771 Swindell Rd', city: 'Pantego', state: 'NC' }), 'seed exact-address only');
  ok(!CL.seedFor({ street: '770 Swindell Rd', city: 'Belhaven', state: 'NC' }), 'seed exact-city only');
  CL.setLegalStore(null);

  // --- Chesterlene screen-only: surface guard present, cache orphaned
  const conv = fs.readFileSync(__dirname + '/conversations.html', 'utf8');
  ok(/P0 STAMP GATE/.test(conv) && /d\.stampable !== true/.test(conv),
     'Conversations: no headline = no field populate');
  ok(/ccGeminiCompsCacheV18shared/.test(conv), 'Conversations browser cache V18 orphans poisoned reads');
  const idx = fs.readFileSync(__dirname + '/index.html', 'utf8');
  ok(/ccGeminiCompsCacheV18shared/.test(idx), 'Index browser cache V18');
  const gsrc = fs.readFileSync(__dirname + '/netlify/functions/gemini-comps.js', 'utf8');
  ok(/'v12:' \+ ENGINE_VERSION \+ ':' \+ day/.test(gsrc) && /lockCachedPayload/.test(gsrc) && /legalPromise/.test(gsrc),
     'server cache v12 P0 + cache-hit lock + parallel legal');

  console.log('comps-round4-regression: ' + n + '/' + n + ' pass');
})().catch(e => { console.error(e); process.exit(1); });
