// Comps accuracy final (Dec 15, 2026): unified but wrong —
// 2224 ARV $88K anchors 95/98/88 (JV ~110K, exact street
// 109/115/122.7); 521 ARV $155K widened 155/179/175.
// Gemini anchors must be source-verified or rejected.
const gem = require('./netlify/functions/gemini-comps.js')._test;
let pass = 0, fail = 0;
const check = (n, c) => { if (c) pass++; else { fail++; console.log('FAIL', n); } };
const clone = (o) => JSON.parse(JSON.stringify(o));
const d = (mo) => new Date(Date.now() - mo * 2629800000).toISOString().slice(0, 10);
const anchor = (address, amount, extra) => Object.assign({
  address, amount, date: d(3), beds: 2, baths: 1, sqft: 900,
  source: 'county', sourceUrl: 'https://example.com/sale', why: 'renovated',
}, extra || {});
const opts2224 = { priorArv: 110000, subjectSqft: 888, subjectBeds: 2, subjectBaths: 1, requireVerified: true };

// 2224 exact-street verified anchors -> ARV 105-115K
let r = { arv: 115000, excluded: [], best3: [
  anchor('2205 W 44th St, Jacksonville, FL 32209', 109000),
  anchor('2108 W 44th St, Jacksonville, FL 32209', 115000),
  anchor('1807 W 44th St, Jacksonville, FL 32209', 122700)] };
gem.guardRead(r, '2224 W 44th St, Jacksonville, FL 32209', [], clone(opts2224));
check('2224 verified ARV 105-115K', r.arv >= 105000 && r.arv <= 115000 && r.anchorCount === 3);

// Unverifiable anchors (88K set, no source/date/facts) rejected
r = { arv: 88000, excluded: [], best3: [
  { address: 'A St', amount: 95000, why: 'renovated' },
  { address: 'B St', amount: 98000, why: 'renovated' },
  { address: 'C St', amount: 88000, why: 'renovated' }] };
gem.guardRead(r, '2224 W 44th St, Jacksonville, FL 32209', [], clone(opts2224));
check('unverifiable rejected', r.anchorCount === 0);

// 521 widened Queenstown-style anchors (different ZIP) rejected
r = { arv: 155000, excluded: [], best3: [
  anchor('1 Queenstown Rd, Birmingham, AL 35223', 155000),
  anchor('2 Queenstown Rd, Birmingham, AL 35223', 179000),
  anchor('3 Queenstown Rd, Birmingham, AL 35223', 175000)] };
gem.guardRead(r, '521 80th St S, Birmingham, AL 35206', [],
  { priorArv: 111500, subjectSqft: 900, subjectBeds: 2, subjectBaths: 1, requireVerified: true });
check('widened neighborhood rejected', r.anchorCount === 0);

// 521 verified same-ZIP anchors -> ARV <=115K
r = { arv: 111500, excluded: [], best3: [
  anchor('607 78th St S, Birmingham, AL 35206', 97800),
  anchor('518 80th St S, Birmingham, AL 35206', 111500),
  anchor('507 80th St S, Birmingham, AL 35206', 129900)] };
gem.guardRead(r, '521 80th St S, Birmingham, AL 35206', [],
  { priorArv: 111500, subjectSqft: 900, subjectBeds: 2, subjectBaths: 1, requireVerified: true });
check('521 verified ARV <=115K', r.arv <= 115000 && r.anchorCount === 3);

// Non-exact bed/bath + sqft outside ±20% + stale date rejected
r = { arv: 120000, excluded: [], best3: [
  anchor('1 A St, Jacksonville, FL 32209', 120000, { beds: 3 }),
  anchor('2 A St, Jacksonville, FL 32209', 120000, { sqft: 1400 }),
  anchor('3 A St, Jacksonville, FL 32209', 120000, { date: d(18) })] };
gem.guardRead(r, '2224 W 44th St, Jacksonville, FL 32209', [], clone(opts2224));
check('non-exact/sqft/stale rejected', r.anchorCount === 0);

// Fed verified sales anchor without sourceUrl (Realie feed)
const fed = [{ address: '2205 W 44th St', amount: 109000, date: d(2), beds: 2, baths: 1, sqft: 900 },
  { address: '2108 W 44th St', amount: 115000, date: d(2), beds: 2, baths: 1, sqft: 888 },
  { address: '1807 W 44th St', amount: 122700, date: d(2), beds: 2, baths: 1, sqft: 910 }];
r = { arv: 115000, excluded: [], best3: fed.map((f) => ({ address: f.address, amount: f.amount, why: 'renovated' })) };
gem.guardRead(r, '2224 W 44th St, Jacksonville, FL 32209', fed, clone(opts2224));
check('fed-sale anchors verified', r.anchorCount === 3 && r.arv >= 105000 && r.arv <= 115000);

// Cache v3 orphans 88/155
const keys = gem.compsCacheKeys({ address: '2224 W 44th St, Jacksonville, FL 32209' });
check('cache v12 P0', keys.every((k) => k.startsWith("v12:")));

// Prompts demand verification fields
check('prompt sourceUrl', /sourceUrl/.test(gem.buildPrompt({ address: 'x' }, [], { repairs: 30000, grounding: true })));
check('widen time not radius', /widen TIME/.test(gem.widenPrompt({ address: 'x' })));

console.log('comps-accuracy ' + pass + '/' + (pass + fail));
process.exit(fail ? 1 : 0);
