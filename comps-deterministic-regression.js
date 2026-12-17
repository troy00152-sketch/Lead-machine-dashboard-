// Deterministic comps final regression (Dec 15, 2026)
const assert = require('assert');
process.env.CC_COUNTY_LEGAL_OFF='1'; // no network in tests
const gc = require('./netlify/functions/gemini-comps.js');
const T = gc._test;
let n = 0; const ok = (c, m) => { assert(c, m); n++; };
const subj = { address: '2224 W 44th St, Jacksonville, FL 32209', beds: 2, baths: 1, sqft: 888 };
const fed = [
  { address: '2205 W 44th St', amount: 109000, date: '2026-09-01', beds: 2, baths: 1, sqft: 900 },
  { address: '2108 W 44th St', amount: 115000, date: '2026-08-01', beds: 2, baths: 1, sqft: 880 },
  { address: '1807 W 44th St', amount: 122700, date: '2026-10-01', beds: 2, baths: 1, sqft: 920 },
  { address: '1930 Bullock Ct', amount: 10000, date: '2026-10-21', beds: 2, baths: 1, sqft: 850 },
  { address: '2224 W 44th St', amount: 90000, date: '2026-08-10', beds: 2, baths: 1, sqft: 888 },
];
const v = T.deterministicComps(subj, fed, 110000);
ok(!v.thin && v.anchorCount === 3, 'verified 3 anchors');
ok(v.arv >= 105000 && v.arv <= 115000, 'ARV 105-115K got ' + v.arv);
ok(v.best3.every(b => b.verified === 'fed-sale'), 'anchors verified only');
// thin identical regardless surface facts/prior poison handled by cache+deal-room; pure thin:
const t1 = T.deterministicComps(subj, [], 110000);
const t2 = T.deterministicComps({ ...subj, beds: 3, baths: 2, sqft: 1248 }, [], 110000);
ok(t1.thin && t1.doNotStamp && t1.arv === 110000, 'thin prior headline no stamp');
ok(JSON.stringify(t1) === JSON.stringify(t2), 'thin identical across surface facts');

// DEEP AUDIT Dec 16: subject variant / duplicate / missing legs /
// future / stale / far sales never anchor.
const deep=T.deterministicComps(subj,[
  {address:'2224 West 44th Street',amount:90000,date:'2026-10-01',beds:2,baths:1,sqft:888,distance:0},
  {address:'1 A St',amount:100000,date:null,beds:null,baths:null,sqft:900,distance:50},
  {address:'1 A St',amount:100000,date:'2027-01-01',beds:2,baths:1,sqft:900,distance:50},
  {address:'2 B St',amount:105000,date:'2020-01-01',beds:2,baths:1,sqft:900,distance:50}],110000);
ok(deep.thin&&deep.best3.length===0,'deep: subject/dup/missing/future/stale/far never anchor');
ok(T.compsCacheKeys({address:'1622 S State Ave, Indianapolis, IN 46203'}).every(k=>k.includes('indianapolis')),'deep: cache alias carries city (wrong-city guard)');
// handler: surfaces/repeats identical via shared cache, deal-room prior wins poisoned 88
(async () => {
  const stores = { 'cc-comps-cache': new Map(), 'deal-rooms': new Map() };
  stores['deal-rooms'].set('deal:index', { ids: ['d1'] });
  stores['deal-rooms'].set('deal:d1', { address: '2224 W 44th St, Jacksonville, FL 32209', arv: 110000, beds: 2, baths: 1, sqft: 888 });
  T.setCacheStore((name) => ({ get: async (k) => stores[name].get(k) || null, setJSON: async (k, val) => stores[name].set(k, val) }));
  const call = (subject, systemArv, sales) => gc.handler({ httpMethod: 'POST', body: JSON.stringify({ subject, systemArv, sales: sales || [], repairs: 30000 }) }).then(r => JSON.parse(r.body));
  const a = await call({ address: '2224 W 44th St, Jacksonville, FL 32209', beds: 3, baths: 2, sqft: 1248 }, 88000);
  const b = await call({ address: '2224 W 44th St, Jacksonville, FL', beds: 2, baths: 1, sqft: 888 }, 123000);
  const c = await call({ address: '2224 West 44th Street, Jacksonville, FL 32209' }, 88000);
  ok(a.thin && a.arv === 110000 && a.doNotStamp, 'deal-room 110 wins poisoned 88, thin');
  ok(a.arv === b.arv && a.mode === b.mode && b.cached && c.thin && c.doNotStamp && c.cached, 'thin cached 30m identical repeat, then retry (Dec 17 Kinston; never all-day)');
  ok(a.subject.beds === 2 && a.subject.sqft === 888, 'canonical facts 2/1/888');
  console.log('comps-deterministic ' + n + '/' + n + ' PASS');
})().catch(e => { console.error(e); process.exit(1); });
