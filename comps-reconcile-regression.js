// Comps reconcile regression (Dec 15, 2026 live mismatch).
// Deal Sheet 2224 ARV $95K 0 anchors vs Conversations $115K anchors
// 2205 $109K / 2108 $115K / 1807 $122.7K. 521 $111.5K anchors
// 129.9/111.5/97.8. Root: surfaces called Gemini separately.
const fs = require('fs'); const path = require('path');
const gem = require('./netlify/functions/gemini-comps.js')._test;
let pass = 0, fail = 0;
const check = (n, ok) => { ok ? pass++ : fail++; console.log((ok ? 'ok - ' : 'FAIL - ') + n); };

(async () => {
  // Same house, different surface address forms + facts -> same key hit
  const dealSheet = { address: '2224 W 44th St, Jacksonville, FL 32209', beds: 2, baths: 1, sqft: 888 };
  const conv = { address: '2224 West 44th Street, Jacksonville, FL 32209', beds: 2, baths: 1, sqft: 888 };
  const k1 = gem.compsCacheKeys(dealSheet), k2 = gem.compsCacheKeys(conv);
  check('2224 surface keys overlap (W/West, St/Street, same ZIP+facts)', k1.some(k => k2.includes(k)));
  check('canonical v12 ZIP+county+facts+version+ET day', k1[0]===k2[0] && /v12:p0-1:\d{4}-\d{2}-\d{2}:/.test(k2[0]) && /32209/.test(k2[0]) && /2x1x888/.test(k2[0]));

  // Shared cache: first surface writes, second reads identical
  const mem = new Map();
  gem.setCacheStore({ get: async k => mem.get(k) || null, setJSON: async (k, v) => mem.set(k, v) });
  const payload = { status: 'ok', deterministic: true, engineVersion: gem.ENGINE_VERSION, arv: 115000, anchorCount: 3, best3: [
    { address: '2205 W 44th St', amount: 109000 }, { address: '2108 W 44th St', amount: 115000 },
    { address: '1807 W 44th St', amount: 122700 }] };
  check('cache write anchored ok', (await gem.compsCacheSet(null, conv, payload)).stored === true);
  const hit = await gem.compsCacheGet(null, dealSheet);
  check('Deal Sheet reads Conversations result identical', !!hit && hit.arv === 115000 && hit.best3.length === 3 && hit.best3[1].amount === 115000);

  // 0-anchor never saved / never read back
  const zero = { status: 'ok', deterministic: true, engineVersion: gem.ENGINE_VERSION, arv: 95000, anchorCount: 0, best3: [], doNotStamp: true, noAnchor: true };
  check('0-anchor thin cached same-day screen-only (identical repeat)', (await gem.compsCacheSet(null, { address: '1 Nowhere St, Jacksonville, FL 32209' }, zero)).stored === true && zero.doNotStamp === true);
  mem.set(gem.compsCacheKeys({ address: '2 Nowhere St, Jacksonville, FL 32209' })[0], zero);
  check('0-anchor thin read back identical same day', (await gem.compsCacheGet(null, { address: '2 Nowhere St, Jacksonville, FL 32209' })).doNotStamp === true);
  gem.setCacheStore(null);

  // 521 anchors: conservative lower-middle, ARV <= 111.5K median
  let r5 = { arv: 111500, excluded: [], best3: [
    { address: 'A St, Birmingham, AL', amount: 129900, why: '2bd/1ba renovated' },
    { address: 'B St, Birmingham, AL', amount: 111500, why: '2bd/1ba renovated' },
    { address: 'C St, Birmingham, AL', amount: 97800, why: '2bd/1ba renovated' }] };
  gem.guardRead(r5, '521 80th St S, Birmingham, AL 35206', [], {});
  check('521 ARV <=111.5K labeled anchors kept', r5.arv <= 111500 && r5.arv >= 97800 && r5.anchorCount === 3);
  // Non-renovated anchor excluded
  let rf = { arv: 100000, excluded: [], best3: [
    { address: 'Fixer St', amount: 60000, why: 'fixer, as-is' },
    { address: 'B St', amount: 100000, why: 'renovated' },
    { address: 'C St', amount: 105000, why: 'renovated' }] };
  gem.guardRead(rf, '521 80th St S, Birmingham, AL 35206', [], {});
  check('fixer/as-is anchor excluded', rf.best3.length === 2 && rf.excluded.some(e => /not renovated/.test(e.reason)));
  check('widen prompt demands anchors', /widen TIME to 12 months and RADIUS/.test(gem.widenPrompt({ address: 'x' })) && /MUST include city, state, ZIP/.test(gem.widenPrompt({ address: 'x' }))); /* Dec 17 Kinston widened-area */

  // Surface wiring: shared server cache + no-stamp guards everywhere
  const g = fs.readFileSync(path.join(__dirname, 'netlify/functions/gemini-comps.js'), 'utf8');
  check('server shared Blobs cache wired', /cc-comps-cache/.test(g) && /compsCacheGet\(event, subject\)/.test(g) && /compsCacheSet\(event, subject, payload\)/.test(g));
  check('0-anchor widen + doNotStamp wired', /widenPrompt\(subject\)/.test(g) && /doNotStamp: noAnchor/.test(g));
  const convHtml = fs.readFileSync(path.join(__dirname, 'conversations.html'), 'utf8');
  check('conversations v11 cache + stamp guard', /ccGeminiCompsCacheV18shared/.test(convHtml) && /Money stamps only on an exact 3-anchor close set/.test(convHtml));
  const idx = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
  check('index/Quick Offer v11 cache + no-fill guard', /ccGeminiCompsCacheV18shared/.test(idx) && /Money stamps only when stampable \(exact3\/Troy\)/.test(idx));
  const cc = fs.readFileSync(path.join(__dirname, 'command-center.html'), 'utf8');
  check('Deal Sheet no-anchor honest + no dossier save', /No retail anchors found even widened/.test(cc) && /!d\.doNotStamp/.test(cc));
  const doss = fs.readFileSync(path.join(__dirname, 'netlify/functions/cc-dossier-api.js'), 'utf8');
  check('dossier 0-anchor never headline', /<3-anchor never headline/.test(doss));

  console.log(`\n${pass} pass / ${fail} fail`); process.exit(fail ? 1 : 0);
})();
