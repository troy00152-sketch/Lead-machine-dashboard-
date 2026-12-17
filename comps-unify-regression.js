// Comps unify regression (Dec 15, 2026 live mismatch).
// Deal Sheet $86,300/2 anchors vs Conversations+Dashboard
// $123,000/3 anchors same house; 521 $119K. Exact surface payloads:
//  CC:   addr+ZIP, beds/baths/sqft null, sales [], systemArv 110000
//  Conv: addr no ZIP, 2/1/888 facts, sales [], systemArv 115000
//  Dash: addr+ZIP, facts, systemArv 123000
// Root: v1 cache key included ZIP -> CC/Conv key miss; 2-anchor
// reads cacheable; prior/sqft changed guard pricing by surface.
const fs = require('fs'); const path = require('path');
const gem = require('./netlify/functions/gemini-comps.js')._test;
let pass = 0, fail = 0;
const check = (n, ok) => { ok ? pass++ : fail++; console.log((ok ? 'ok - ' : 'FAIL - ') + n); };
const clone = (o) => JSON.parse(JSON.stringify(o));

(async () => {
  const cc = { address: '2224 W 44th St, Jacksonville, FL 32209', beds: 2, baths: 1, sqft: 888 };
  const conv = { address: '2224 W 44th St, Jacksonville, FL 32209', beds: 2, baths: 1, sqft: 888 };
  const dash = { address: '2224 West 44th Street, Jacksonville, FL 32209', beds: 2, baths: 1, sqft: 888 };
  const streetOnly = { address: '2224 W 44th St' };
  check('CC/Conv/Dash canonical key identical (same ZIP+facts)',
    gem.compsCacheKeys(cc)[0] === gem.compsCacheKeys(conv)[0] &&
    gem.compsCacheKeys(cc)[0] === gem.compsCacheKeys(dash)[0]);
  check('street-only form NO alias (wrong-city guard, Dec 16)',
    !gem.compsCacheKeys(streetOnly).some(k => gem.compsCacheKeys(cc).includes(k)));

  // First valid 3-anchor wins all surfaces; never overwritten
  const mem = new Map();
  gem.setCacheStore({ get: async k => mem.get(k) || null, setJSON: async (k, v) => mem.set(k, v) });
  const good = { status: 'ok', deterministic: true, engineVersion: gem.ENGINE_VERSION, arv: 109000, anchorCount: 3, best3: [
    { address: '2205 W 44th St', amount: 109000 }, { address: '2108 W 44th St', amount: 115000 },
    { address: '1807 W 44th St', amount: 122700 }] };
  check('Conv writes 3-anchor result', (await gem.compsCacheSet(null, conv, good)).stored === true);
  const hitCc = await gem.compsCacheGet(null, cc);
  const hitDash = await gem.compsCacheGet(null, dash);
  check('CC+Dash read identical ARV/anchors', hitCc.arv === 109000 && hitDash.arv === 109000 &&
    JSON.stringify(hitCc.best3) === JSON.stringify(hitDash.best3));
  const rival = clone(good); rival.arv = 123000;
  const rivalRes = await gem.compsCacheSet(null, cc, rival);
  check('second 3-anchor cannot overwrite first, returns winner', rivalRes.stored === false && rivalRes.existing.arv === 109000 &&
    (await gem.compsCacheGet(null, conv)).arv === 109000);

  // 2-anchor ($86,300 live CC) never cached/read
  const two = { status: 'ok', deterministic: true, engineVersion: gem.ENGINE_VERSION, arv: 86300, anchorCount: 2, best3: [
    { address: '2715 Myrtle Ave', amount: 98000 }, { address: '1643 W 34th St', amount: 80000 }] };
  check('2-anchor thin cached same-day screen-only', (await gem.compsCacheSet(null, { address: '9 Thin St, Jacksonville, FL' }, two)).stored === true);
  mem.set(gem.compsCacheKeys({ address: '8 Thin St, Jacksonville, FL' })[0], two);
  check('2-anchor thin read back identical same day', (await gem.compsCacheGet(null, { address: '8 Thin St, Jacksonville, FL' })).arv === 86300);
  gem.setCacheStore(null);

  // Guard identical under CC opts vs Conv opts (prior/sqft differ)
  const base = { arv: 115000, excluded: [], best3: clone(good.best3) };
  const rCc = clone(base), rConv = clone(base);
  gem.guardRead(rCc, cc.address, [], { priorArv: 110000, subjectSqft: 0 });
  gem.guardRead(rConv, conv.address, [], { priorArv: 80000, subjectSqft: 888 });
  check('guard ARV/anchors identical CC vs Conv payloads',
    rCc.arv === rConv.arv && rCc.arv === 109000 &&
    JSON.stringify(rCc.best3) === JSON.stringify(rConv.best3));

  // Wide spread 151.5/123/79: both extremes out -> thin, widen
  const wide = { arv: 123000, excluded: [], best3: [
    { address: '2204 W 44th St', amount: 151500, why: 'renovated' },
    { address: '1130 W 21st St', amount: 123000, why: 'renovated' },
    { address: '1585 W 15th St', amount: 79000, why: 'renovated' }] };
  gem.guardRead(wide, cc.address, [], { priorArv: 110000 });
  check('wide-spread extremes excluded, <3 anchors (widen, no cache)',
    wide.anchorCount < 3 && wide.excluded.length === 2);

  // 521 129.9/119/115 -> conservative ARV $115K exact
  const r521 = { arv: 119000, excluded: [], best3: [
    { address: '507 80th St S', amount: 129900, why: 'renovated' },
    { address: '515 80th St S', amount: 119000, why: 'renovated' },
    { address: '518 80th St S', amount: 115000, why: 'renovated' }] };
  gem.guardRead(r521, '521 80th St S, Birmingham, AL 35206', [], { priorArv: 111500 });
  check('521 ARV <=115K lowest anchor', r521.arv === 115000 && r521.anchorCount === 3);

  // Wiring: widen <3, fresh ignored, clients <3 + v6 cache
  const g = fs.readFileSync(path.join(__dirname, 'netlify/functions/gemini-comps.js'), 'utf8');
  check('server widen <3 + thin doNotStamp', /anchorN\(\) < 3/.test(g) && /thin read, NOT saved\/stamped\/cached/.test(g));
  check('fresh/force cannot bypass shared cache', /fresh\/force ignored/.test(g) && !/body\.fresh !== true/.test(g));
  for (const f of ['conversations.html', 'index.html']) {
    const h = fs.readFileSync(path.join(__dirname, f), 'utf8');
    check(f + ' V18 cache + stampable guard', /ccGeminiCompsCacheV18shared/.test(h) && /stampable/.test(h));
  }
  const ccHtml = fs.readFileSync(path.join(__dirname, 'command-center.html'), 'utf8');
  check('CC dossier save stampable guard', /stampable/.test(ccHtml));
  const doss = fs.readFileSync(path.join(__dirname, 'netlify/functions/cc-dossier-api.js'), 'utf8');
  check('dossier <3 never headline', /anchorCount\) < 3/.test(doss));

  console.log(`\n${pass} pass / ${fail} fail`); process.exit(fail ? 1 : 0);
})();
