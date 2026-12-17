// Comps round 3 regression (Dec 17, 2026 live verify NOT CLEAN)
// Brenda Analyze flipped $110,900 -> $80,000; Loviette widened
// $153K stamped over $74,900 close-match; Apasra/Matthew restamped;
// Welverly NC legal NOT FOUND on OneMap abort.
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

  // --- Brenda: alternating anchor sets incl. $80K set, prior headline wins
  const brendaSubj = { address: '2224 W 44th St, Jacksonville, FL 32209', beds: 2, baths: 1, sqft: 888 };
  const brendaGood = [sale('2245 W 43rd St, Jacksonville, FL 32209', 110900, 2, 1, 868),
                      sale('3316 Marlo St, Jacksonville, FL 32209', 125000, 2, 1, 854),
                      sale('1559 W 31st St, Jacksonville, FL 32209', 113000, 2, 1, 759)];
  const brenda80 = [sale('1643 W 34th St, Jacksonville, FL 32209', 80000, 2, 1, 850),
                    sale('1701 W 35th St, Jacksonville, FL 32209', 84000, 2, 1, 870),
                    sale('1805 W 36th St, Jacksonville, FL 32209', 88000, 2, 1, 860)];
  let r = await call({ subject: brendaSubj, sales: brendaGood, repairs: 30000, systemArv: 110900 });
  ok(r.arv === 110900 && r.mao === 56630 && r.lao === 39641,
     'Brenda established $110,900/$56,630/$39,641 got ' + r.arv + '/' + r.mao + '/' + r.lao);
  // Simulate next day: clear same-day cache only, headline+pool persist
  stores['cc-comps-cache'] = new Map([...stores['cc-comps-cache']].filter(([k]) => !k.startsWith('v8:')));
  r = await call({ subject: brendaSubj, sales: brenda80, repairs: 30000, systemArv: 110900 });
  ok(r.arv === 110900 && r.mao === 56630 && r.lao === 39641,
     'Brenda $80K set cannot flip headline, got ' + r.arv + '/' + r.mao + '/' + r.lao);
  ok(r.arv === 110900, 'Brenda repeat money holds (same-day cache/pool/lock)');
  // Lock unit: fresh $80K deterministic set vs established headline
  const det80 = T.deterministicComps(brendaSubj, brenda80, 110900);
  ok(det80.arv === 80000, 'fresh Brenda set alone prices $80K (the flip)');
  const locked80 = T.applyHeadlineLock(brendaSubj, det80, { arv: 110900, source: 'prior' });
  ok(locked80.arv === 110900 && locked80.headlineHeld === true && locked80.doNotStamp === true && locked80.freshArv === 80000,
     'Brenda fresh set screen-only headlineHeld');
  ok(/headline lock/i.test(locked80.basis) && /Headline lock/.test((locked80.verify || []).join(' ')),
     'Brenda supersede denial documented');
  // No prior sent at all: persisted headline still holds
  stores['cc-comps-cache'] = new Map([...stores['cc-comps-cache']].filter(([k]) => !k.startsWith('v8:')));
  r = await call({ subject: brendaSubj, sales: brenda80, repairs: 30000 });
  ok(r.arv === 110900, 'Brenda persisted headline holds without prior, got ' + r.arv);

  // --- Loviette: widened $153K set must not stamp over $74,900 close-match
  const lovSubj = { address: '108 N Dover St, Kinston, NC 28501' }; // specs unproven
  const lovWidened = [sale('1513 Stroud Ave, Kinston, NC 28501', 153000, 3, 2, 1400, { widenedArea: true }),
                      sale('1600 Stroud Ave, Kinston, NC 28501', 180000, 3, 2, 1450, { widenedArea: true }),
                      sale('1700 Stroud Ave, Kinston, NC 28501', 210000, 3, 2, 1500, { widenedArea: true })];
  r = await call({ subject: lovSubj, sales: lovWidened, repairs: 30000, systemArv: 74900 });
  ok(r.arv === 74900 && r.doNotStamp === true && r.headlineHeld === true,
     'Loviette widened $153K cannot stamp over $74,900, got ' + r.arv);
  ok(!/verified comps unavailable/i.test(r.modeLabel + ' ' + r.basis),
     'Loviette copy: deterministic anchors, not unavailable: ' + r.modeLabel);
  // Widened/spec-unproven with NO prior: screen-only, never stamps
  const freshSubj = { address: '999 Test St, Kinston, NC 28501' };
  r = await call({ subject: freshSubj, sales: lovWidened, repairs: 30000 });
  ok(r.doNotStamp === true, 'widened/spec-unproven first read screen-only');

  // --- Stronger exact set within 3% supersedes, documented
  const supSubj = { address: '500 Exact St, Indianapolis, IN 46203', beds: 3, baths: 1, sqft: 1200 };
  const supSales = [sale('501 Exact St, Indianapolis, IN 46203', 102000, 3, 1, 1180),
                    sale('502 Exact St, Indianapolis, IN 46203', 108000, 3, 1, 1210),
                    sale('503 Exact St, Indianapolis, IN 46203', 112000, 3, 1, 1190)];
  r = await call({ subject: supSubj, sales: supSales, repairs: 30000, systemArv: 100000 });
  ok(r.arv === 102000 && r.supersededHeadline && r.supersededHeadline.from === 100000 && !r.doNotStamp,
     'exact set within 3% supersedes documented, got ' + r.arv);
  // Material exact set does NOT supersede (Matthew $190K->$199K pattern)
  const matSubj = { address: '1421 Churchman Ave, Indianapolis, IN 46203', beds: 3, baths: 1, sqft: 1300 };
  const matSales = [sale('2165 Napoleon St, Indianapolis, IN 46203', 230000, 3, 1, 1320),
                    sale('1921 E Minnesota St, Indianapolis, IN 46203', 199000, 3, 1, 1280),
                    sale('2137 Napoleon St, Indianapolis, IN 46203', 205000, 3, 1, 1310)];
  r = await call({ subject: matSubj, sales: matSales, repairs: 30000, systemArv: 190000 });
  ok(r.arv === 190000 && r.headlineHeld === true && r.doNotStamp === true,
     'Matthew material exact set cannot restamp $190K, got ' + r.arv);

  // --- PI Analyze guard: fresh deterministic $80K cannot flip cached $110,900
  const cached = { ts: Date.now(), range: { low: 110900, est: 110900, high: 125000 },
    confidence: 'LOW', confidenceText: 'verified', source: 'deterministic verified comps',
    anchors: brendaGood.map(a => ({ address: a.address, piPrice: a.amount, date: a.date, beds: 2, baths: 1, sqft: a.sqft })) };
  const fresh80 = { range: { low: 80000, est: 80000, high: 88000 }, confidence: 'LOW',
    confidenceText: 'fresh', source: 'deterministic verified comps',
    anchors: brenda80.map(a => ({ address: a.address, piPrice: a.amount, date: a.date, beds: 2, baths: 1, sqft: a.sqft })) };
  const held = PI.applyCached(fresh80, cached);
  ok(held.range.est === 110900 && held._fromCache, 'PI Analyze Brenda guard holds $110,900 over fresh $80K');
  const freshNear = Object.assign({}, fresh80, { range: { low: 112300, est: 112300, high: 120000 } });
  ok(PI.applyCached(freshNear, cached).range.est === 112300, 'PI fresh deterministic within 3% higher non-rounded may supersede (round5)');

  // --- Welverly NC legal: abort retry succeeds; cache serves thereafter
  const legalStores = {};
  CL.setLegalStore((name) => {
    if (!legalStores[name]) legalStores[name] = new Map();
    return { get: async (k) => legalStores[name].get(k) || null,
             setJSON: async (k, v) => legalStores[name].set(k, v) };
  });
  let calls = 0;
  const abortThenOk = async () => {
    calls++;
    if (calls === 1) { const e = new Error('The operation was aborted'); e.name = 'AbortError'; throw e; }
    return { ok: true, json: async () => ({ features: [{ attributes: {
      parno: '37013_6698-01-2724', legdecfull: '1 LOT (.50 AC) SARAH MANN',
      ownname: 'MASON WELVERLY A', siteadd: '770 SWINDELL RD', scity: null, szip: null, cntyname: 'Beaufort' } }] }) };
  };
  let lr = await CL.lookup({ street: '770 Swindell Rd', city: 'Pantego', state: 'NC', zip: '27860' }, abortThenOk);
  ok(lr.found && lr.apn === '6698-01-2724' && /SARAH MANN/.test(lr.legal) && calls === 2,
     'Welverly legal exact after OneMap abort retry, calls=' + calls);
  // Cache: even a dead GIS now serves the confirmed legal
  lr = await CL.lookup({ street: '770 Swindell Rd', city: 'Pantego', state: 'NC', zip: '27860' },
    async () => { throw new Error('GIS down'); });
  ok(lr.found && lr.apn === '6698-01-2724', 'Welverly legal cached, abort cannot erase it');
  // Kinston exact through same path (fresh address, no cache)
  lr = await CL.lookup({ street: '108 N Dover St', city: 'Kinston', state: 'NC', zip: '28501' },
    async () => ({ ok: true, json: async () => ({ features: [{ attributes: {
      parno: '4525-92-4515', legdecfull: '108 N DOVER ST', siteadd: '108 N DOVER ST',
      scity: null, szip: null, cntyname: 'Lenoir' } }] }) }));
  ok(lr.found && lr.apn === '4525-92-4515', 'Kinston legal/APN exact');
  CL.setLegalStore(null);

  // --- Surfaces carry the lock + copy
  const conv = fs.readFileSync(__dirname + '/conversations.html', 'utf8');
  ok(/HEADLINE LOCK \(round 3\)/.test(conv) && /materialFlip/.test(conv), 'Conversations verified stamp guard present');
  ok(/deterministic verified-anchor read below/.test(conv), 'Conversations copy consistency present');
  const idx = fs.readFileSync(__dirname + '/index.html', 'utf8');
  ok(/Headline lock — established ARV/.test(idx), 'Quick Offer headline lock present');

  console.log('comps-round3-regression: ' + n + '/' + n + ' pass');
})().catch(e => { console.error(e); process.exit(1); });
