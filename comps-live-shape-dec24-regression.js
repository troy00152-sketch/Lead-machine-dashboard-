// Dec 24 2026 live-blank guard (Troy: never break again).
// Live failure shape: previously-run houses hit cache/freeze,
// lockCachedPayload awaited NC OneMap legal unbounded (61s local),
// Netlify 26s/client 24s killed it -> blank Screen all markets.
// Listing Gemini->Grok sequential fresh deadlines = 48s > limits.
// Pins below fail if any of those shapes return.
'use strict';
const fs = require('fs');
const path = require('path');
const read = f => fs.readFileSync(path.join(__dirname, f), 'utf8');
const srv = read('netlify/functions/gemini-comps.js');
const idx = read('index.html'), conv = read('conversations.html');
let pass = 0, fail = 0;
const check = (name, ok) => { console.log((ok ? 'PASS ' : 'FAIL ') + name); ok ? pass++ : fail++; };

check('legal lookup bounded 6s at subjectCountyLegal (no caller hangs on GIS)',
  /Promise\.race\(\[countyLegal\.lookup/.test(srv) && /setTimeout\(\(\) => res\(null\), 6000\)/.test(srv));
check('cache-hit legal deduped to one bounded call',
  srv.includes('_legalOnce') && !/const cl = await subjectCountyLegal/.test(srv));
check('listing: ONE shared deadline, Grok races Gemini parallel',
  srv.includes('listingDeadline') && /Promise\.all\(\[\s*apiKey \? tryListing/.test(srv)
  && !srv.includes('tryListingGrok(subject.address, Date.now() + budgetMs)'));
check('listing failure label surfaces Grok reason (exact, never generic blank)',
  srv.includes('(Grok: '));
check('owned fallback never skipped by prior systemArv',
  !srv.includes('!(det.arv > 0) && !(opts.systemArv > 0)'));
check('payload APN/legal/county/owner fall back to county evidence facts',
  srv.includes('countyEv.subjectFacts.legal') && srv.includes('countyEv.subjectFacts.apn'));
check('grounding capped inside client budget (evidenceStart+20s, skip if <4s left)',
  srv.includes('evidenceStart + 20000') && srv.includes('(evidenceStart + 20000 - Date.now()) > 4000'));
check('zero-evidence exact insufficientReason (never blank)',
  srv.includes('payload.insufficientReason') && srv.includes('0 qualified sold anchors'));
check('engine version p0-13 server+clients agree (orphans poisoned freeze/cache)',
  srv.includes("ENGINE_VERSION = 'p0-13'") && idx.includes("'p0-13'") && conv.includes("'p0-13'")
  && !idx.includes('p0-12') && !conv.includes('p0-12'));
check('screen trio labeled NOT APPROVED both surfaces',
  idx.includes('Screen ARV (NOT APPROVED)') && conv.includes('Screen ARV (NOT APPROVED)'));
const T = require('./netlify/functions/gemini-comps.js')._test;
check('exported ENGINE_VERSION p0-13', T.ENGINE_VERSION === 'p0-13');
check('no pool adjustment on cache serve (Plainfield flip pin)',
  srv.includes('NO pool adjustment on cache serve')
  && !/poolishCached[\s\S]{0,400}adjustPoolRead\(subject, out/.test(srv));
(async () => {
  /* Behavioral: poolish cached payload serves identical trio/anchors. */
  const payload = { status: 'ok', arv: 145400, mao: 92320, lao: 64624, repairs: 30000,
    basis: 'market pool anchors', ownedFallback: true,
    subject: { legal: 'X', apn: '1' },
    best3: [{ address: 'A St', amount: 145400 }, { address: 'B St', amount: 150000 }, { address: 'C St', amount: 140000 }] };
  const out = await T.lockCachedPayload(null,
    { address: '5153 Plainfield Ave, Indianapolis, IN 46241' }, JSON.parse(JSON.stringify(payload)), {}, null);
  check('lockCachedPayload identical arv/mao/lao/anchors (no pool adjust)',
    out.arv === 145400 && out.mao === 92320 && out.lao === 64624
    && JSON.stringify(out.best3.map(a => [a.address, a.amount])) === JSON.stringify(payload.best3.map(a => [a.address, a.amount]))
    && !out.best3.some(a => a.adjustedAmount != null));
  console.log(`\ncomps-live-shape-dec24: ${pass} pass / ${fail} fail`);
  process.exit(fail ? 1 : 0);
})();
