// Comps fallback fix regression (Dec 14, 2026 live fail).
// Realie capped -> CC Gemini fallback; Conversations address
// completion; Gemini guard excludes subject + fixer anchors.
const fs = require('fs');
const path = require('path');
const gem = require('./netlify/functions/gemini-comps.js')._test;
let pass = 0, fail = 0;
function check(name, ok) { if (ok) { pass++; console.log('ok -', name); } else { fail++; console.log('FAIL -', name); } }

// 2224 Quick Offer fixture: ARV $135K anchored on subject $90K + fixer $48K
const read = { arv: 135000, arvLow: 48000, arvHigh: 180000, confidence: 'medium', excluded: [],
  best3: [
    { address: '2224 W 44th St, Jacksonville, FL 32209', amount: 90000, why: 'subject sale' },
    { address: '1900 Fixer Ave, Jacksonville, FL 32209', amount: 48000, why: 'fixer' },
    { address: '2100 Retail St, Jacksonville, FL 32209', amount: 110000, why: 'renovated' },
    { address: '2200 Retail St, Jacksonville, FL 32209', amount: 115000, why: 'renovated' },
  ] };
const dropped = gem.guardRead(read, '2224 W 44th St, Jacksonville, FL 32209', []);
check('2224 subject excluded', !read.best3.some(b => /2224/.test(b.address)) && dropped.some(d => /subject itself/.test(d)));
check('2224 fixer excluded', !read.best3.some(b => b.amount === 48000));
check('2224 retail kept', read.best3.length === 2 && read.best3.every(b => b.amount >= 110000));
check('2224 ARV conservative lower-middle', read.arv === 111750);
check('2224 confidence low', read.confidence === 'low');

// 521 fixture: distressed fed sale + subject in fed verify
const sales521 = [
  { address: '521 80th St S, Birmingham, AL 35206', amount: 5500, distressed: true },
  { address: '740 81st Pl S, Birmingham, AL 35206', amount: 40000, distressed: true },
  { address: '816 Vanderbilt St, Birmingham, AL 35206', amount: 81500, sqft: 900 },
  { address: '833 79th St S, Birmingham, AL 35206', amount: 95000, sqft: 950 },
];
const read521 = { arv: 82900, confidence: 'high', excluded: [], best3: [
  { address: '521 80th St S', amount: 5500 }, { address: '740 81st Pl S', amount: 40000 },
  { address: '816 Vanderbilt St', amount: 81500 }, { address: '833 79th St S', amount: 95000 }] };
gem.guardRead(read521, '521 80th St S, Birmingham, AL 35206', sales521);
check('521 subject+distressed excluded', read521.best3.length === 2 && read521.arv === 86225);
const fed = { arv: 110000, confidence: 'high', best3: [{ address: '2224 W 44th St', amount: 90000 }] };
const fedDropped = gem.verifyBest3(fed, [{ address: '2224 W 44th St', amount: 90000 }], '2224 W 44th St, Jacksonville, FL 32209');
check('fed verify drops subject', fed.best3.length === 0 && fedDropped.length === 1);

// Conversations address completion (extract pure fn)
const conv = fs.readFileSync(path.join(__dirname, 'conversations.html'), 'utf8');
const m = conv.match(/function panelCompleteAddress\(rc\) \{[\s\S]*?\n\}\nfunction panelCompsAddress/);
check('panelCompleteAddress present', !!m);
const panelCompleteAddress = eval('(' + m[0].replace(/\nfunction panelCompsAddress$/, '') + ')');
let a = panelCompleteAddress({ address1: '2224 W 44th St', city: 'Jacksonville', state: '', zip: '32209', market: 'florida' });
check('2224 completes FL from ZIP', a.state === 'FL' && a.city === 'Jacksonville' && a.zip === '32209');
a = panelCompleteAddress({ address1: '2224 W 44th St', city: '', state: '', zip: '', market: 'florida' });
check('2224 completes FL from market', a.state === 'FL');
a = panelCompleteAddress({ address1: '521 80th St S, Birmingham, AL 35206', city: '', state: '', zip: '' });
check('521 embedded parse', a.address1 === '521 80th St S' && a.city === 'Birmingham' && a.state === 'AL' && a.zip === '35206');
a = panelCompleteAddress({ address1: '123 Main St', city: '', state: '', zip: '', market: '' });
check('truly unknown stays unknown', a.state === '');

// CC fallback wiring
const cc = fs.readFileSync(path.join(__dirname, 'command-center.html'), 'utf8');
check('CC gemini fallback fn', /ccGeminiFallback/.test(cc) && /Gemini live-search fallback — LOW confidence/.test(cc));
check('CC fallback on feed fail', /await ccGeminiFallback\(addr,\(d&&/.test(cc));
check('CC fallback saves dossier one set', /source:'gemini-fallback'/.test(cc));
check('CC no dead-end could-not-run only', !/or run it on the Comps tab/.test(cc));
check('conv gate uses completion', /panelCompleteAddress\(rc\)\.state/.test(conv));

console.log(`\n${pass} pass / ${fail} fail`);
process.exit(fail ? 1 : 0);
