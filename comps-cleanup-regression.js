// Comps display/stamp cleanup regression (Dec 15, 2026)
const assert = require('assert');
const fs = require('fs');
process.env.CC_COUNTY_LEGAL_OFF='1';
const gc = require('./netlify/functions/gemini-comps.js');
const T = gc._test;
let n = 0; const ok = (c, m) => { assert(c, m); n++; };
// never $0/negative
ok(T.offerMath(0, 30000).mao === null && T.offerMath(0, 30000).lao === null, 'ARV0 MAO withheld not -21K');
ok(T.offerMath(null, 30000).spread === null, 'null spread');
const m = T.offerMath(110000, 30000);
ok(m.mao === 56000 && m.lao === 39200, '2224 headline math 110K/30K -> 56K/39.2K got ' + m.mao + '/' + m.lao);
const thin521 = T.deterministicComps({ address: '521 80th St S, Birmingham, AL 35206' }, [], null);
ok(thin521.thin && thin521.arv === null, '521 thin arv null not $0');
// client display guards + contact repair wiring
const conv = fs.readFileSync(__dirname + '/conversations.html', 'utf8');
const idx = fs.readFileSync(__dirname + '/index.html', 'utf8');
const cc = fs.readFileSync(__dirname + '/command-center.html', 'utf8');
ok(conv.includes('contact fields repaired to headline'), 'conversations contact repair');
ok(conv.includes("Number(n) > 0") && idx.includes("Number(n) > 0"), 'display money guards');
ok(cc.includes('withheld — thin, no prior ARV'), 'cc thin withheld display');
ok(conv.includes('ccGeminiCompsCacheV18shared') && idx.includes('ccGeminiCompsCacheV18shared'), 'local cache v11 orphans poisoned');
(async () => {
  const stores = { 'cc-comps-cache': new Map(), 'deal-rooms': new Map() };
  stores['deal-rooms'].set('deal:index', { ids: ['d1'] });
  stores['deal-rooms'].set('deal:d1', { address: '2224 W 44th St, Jacksonville, FL 32209', arv: 110000, beds: 2, baths: 1, sqft: 888 });
  T.setCacheStore((name) => ({ get: async (k) => stores[name].get(k) || null, setJSON: async (k, val) => stores[name].set(k, val) }));
  const call = (body) => gc.handler({ httpMethod: 'POST', body: JSON.stringify(body) }).then(r => JSON.parse(r.body));
  const a = await call({ subject: { address: '2224 W 44th St, Jacksonville, FL 32209' }, systemArv: 88000, sales: [], repairs: 30000 });
  ok(a.arv === 110900 && a.mao === 56630 && a.lao === 39641, 'seed deterministic headline 110900/56630/39641 over marketing 110k');
  const b = await call({ subject: { address: '521 80th St S, Birmingham, AL 35206' }, sales: [], repairs: 30000 });
  const b2 = await call({ subject: { address: '521 80th St S, Birmingham, AL' }, sales: [], repairs: 30000 });
  ok(b.arv === null && b.mao === null && b.lao === null && b.spread === null, '521 handler withheld never 0/-21K');
  ok(!b2.cached && b2.arv === null && b2.thin, '521 withheld never caches — repeat retries, never frozen withheld (round7 Ya)');
  // listing cache first gated wins (521 listed PASS MLS591387 stands)
  const subj = { address: '521 80th St S, Birmingham, AL 35206' };
  const listed = { status: 'ok', mode: 'listing', listing: { status: 'listed', listed: true, pass: true, price: 19900, mls: '591387', label: 'LISTED — PASS (listed-first)' } };
  ok(await T.listingCacheSet(null, subj, listed), 'listing cache set');
  ok(!(await T.listingCacheSet(null, subj, { status: 'ok', listing: { status: 'not-found', listed: false } })), 'listing first wins');
  const hit = await T.listingCacheGet(null, subj);
  ok(hit && hit.listing.mls === '591387' && hit.listing.listed, 'listing cached identical same-ZIP surface');
  ok(!(await T.listingCacheGet(null, { address: '521 80th St S, Birmingham, AL 35211' })), 'P0 listing canonical ZIP separate (35211 != 35206)');
  const lc = await call({ mode: 'listing', subject: subj });
  ok(lc.cached && lc.listing.mls === '591387', 'listing handler serves cache deterministic');
  console.log('comps-cleanup ' + n + '/' + n + ' PASS');
})().catch(e => { console.error(e); process.exit(1); });
