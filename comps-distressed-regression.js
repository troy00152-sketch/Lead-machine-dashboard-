// comps-distressed-regression.js — Dec 14, 2026 night comps fix.
// Troy live catch: 2224 W 44th St exact 2bd/1ba sales $10,000 /
// $20,100 / $26,100 (distressed) anchored ARV $19,359 / MAO $0.
// Rule (Rick+Zach Ginn framework + Troy): distressed/non-arm's
// sales NEVER anchor ARV; renovated retail cluster anchors; one
// reconciled ARV + range + confidence; distressed = labeled
// context; only-distressed pool = LOW distressed-basis numbers,
// never blank/$0. Same engine: Deal Sheet Analyze, Comps tab,
// Conversations Run Comps (all realie-comps analyzeComps).
'use strict';
const fs = require('fs');
const path = require('path');
const R = require('./netlify/functions/realie-comps.js')._test;
const G = require('./netlify/functions/gemini-comps.js')._test;
let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log('PASS ' + name); }
  else { fail++; console.log('FAIL ' + name + (extra ? ' — ' + extra : '')); }
}
function dp(d) { const [a, b, c] = d.split('-').map(Number); return { y: a, mo: b, d: c }; }
function C(address, amount, sqft, beds, baths, distance, date) {
  return { address, amount, sqft, beds, baths, distance, date, dateParts: dp(date),
    ppsf: amount / sqft, saleFlags: [], buildings: 1 };
}
const TODAY = { y: 2026, mo: 12, d: 14 };
const clone = (x) => JSON.parse(JSON.stringify(x));

// --- 2224 W 44th fixture: distressed exact + retail exact + area ---
const subj2224 = { beds: 2, baths: 1, sqft: 888, propertyType: 'Single Family' };
const sales2224 = [
  C('1930 BULLOCK CT', 10000, 892, 2, 1, 0.54, '2026-10-21'),
  C('2033 W 10TH ST', 20100, 910, 2, 1, 1.49, '2026-10-14'),
  C('844 LYNTON ST', 26100, 732, 2, 1, 1.87, '2026-10-14'),
  C('2100 W 44TH ST', 102000, 900, 2, 1, 0.8, '2026-09-10'),
  C('2250 W 45TH ST', 110000, 880, 2, 1, 1.1, '2026-08-22'),
  C('1980 W 43RD ST', 115000, 920, 2, 1, 1.3, '2026-10-02'),
  C('2400 W 46TH ST', 108000, 860, 2, 1, 1.6, '2026-07-15'),
  C('A 3/2', 150000, 1200, 3, 2, 0.5, '2026-09-01'),
  C('B 3/1', 130000, 1100, 3, 1, 0.6, '2026-09-05'),
  C('C 4/2', 180000, 1500, 4, 2, 0.7, '2026-08-01'),
  C('D 3/2', 145000, 1250, 3, 2, 0.9, '2026-10-01'),
  C('E 2/2', 120000, 950, 2, 2, 1.0, '2026-09-20'),
];
const r = R.analyzeComps(subj2224, clone(sales2224), TODAY, { widened: true, radiusMi: 2, months: 24 });
check('2224: distressed exact sales excluded from best',
  r.best.every(c => c.amount >= 100000), JSON.stringify(r.best.map(c => c.amount)));
check('2224: ARV sane retail ~$105-115K, not $19,359',
  r.indication >= 100000 && r.indication <= 120000, String(Math.round(r.indication)));
check('2224: basis renovated retail + range + confidence',
  r.basis === 'renovated retail' && r.rangeLow > 90000 && r.rangeHigh >= r.rangeLow && !!r.confidence);
check('2224: 3 distressed sales labeled context, never anchor',
  r.distressedContext.length === 3
  && r.excluded.filter(e => /distressed/.test(e.reason)).length >= 3);
const mao2224 = Math.round((r.indication - 23000) * 0.70);
check('2224: MAO at verified $23K repairs is real money, not $0', mao2224 > 50000, String(mao2224));
// Narrow pool (distressed exact only + area): candidates <3 so the
// widening ladder keeps going instead of anchoring distressed.
const narrow = R.analyzeComps(subj2224, clone(sales2224.slice(0, 3).concat(sales2224.slice(7))), TODAY, {});
check('2224 narrow: distressed-only exact pool yields <3 candidates (widen, never anchor)',
  narrow.candidates.length < 3 && narrow.best.every(c => !c.distressedReason),
  'candidates=' + narrow.candidates.length);

// --- Stephanie 521 80th fixture ---
const steph = [
  C('816 VANDERBILT', 81500, 980, 2, 1, 0.4, '2026-03-12'),
  C('833 79TH', 95000, 1010, 2, 1, 0.5, '2026-09-08'),
  C('8242 VASSAR', 80000, 960, 2, 1, 0.6, '2026-06-01'),
  C('8029 3RD AVE S', 86500, 1000, 2, 1, 0.7, '2026-05-01'),
  C('740 81ST PL', 40000, 990, 2, 1, 0.3, '2026-08-01'),
  C('X 3/2', 110000, 1200, 3, 2, 0.5, '2026-07-01'),
  C('Y 3/1', 98000, 1150, 3, 1, 0.6, '2026-07-02'),
  C('Z 3/2', 105000, 1180, 3, 2, 0.8, '2026-06-15'),
];
const r2 = R.analyzeComps({ beds: 2, baths: 1, sqft: 992, propertyType: 'Single Family' }, clone(steph), TODAY, {});
check('Stephanie: ARV retail ~$82-90K, $40K distressed excluded',
  r2.indication >= 78000 && r2.indication <= 92000
  && r2.best.every(c => c.amount !== 40000)
  && r2.distressedContext.some(c => c.amount === 40000),
  String(Math.round(r2.indication)));

// --- Distressed-only pool: labeled LOW numbers, never blank ---
const dOnly = [
  C('D1', 15000, 900, 2, 1, 0.3, '2026-10-01'), C('D2', 18000, 920, 2, 1, 0.4, '2026-09-01'),
  C('D3', 22000, 880, 2, 1, 0.5, '2026-08-01'), C('D4 3/1', 25000, 1100, 3, 1, 0.6, '2026-09-15'),
  C('D5 3/2', 30000, 1200, 3, 2, 0.7, '2026-07-01'),
];
const r3 = R.analyzeComps(subj2224, clone(dOnly), TODAY,
  { widened: true, radiusMi: 15, months: 60, allowFallback: true });
check('distressed-only: numbers given, LOW, distressed basis labeled',
  r3.indication > 0 && r3.confidence === 'LOW' && r3.basis === 'distressed'
  && /distressed/i.test(r3.confidenceText), r3.confidenceText);

// --- Generic healthy market unchanged ---
const gen = [
  C('G1', 200000, 1500, 3, 2, 0.3, '2026-10-01'), C('G2', 210000, 1550, 3, 2, 0.4, '2026-09-01'),
  C('G3', 195000, 1480, 3, 2, 0.5, '2026-11-01'), C('G4', 205000, 1520, 3, 2, 0.6, '2026-08-01'),
  C('G5 4/2', 260000, 1900, 4, 2, 0.5, '2026-09-10'), C('G6 2/1', 140000, 1000, 2, 1, 0.4, '2026-10-10'),
];
const r4 = R.analyzeComps({ beds: 3, baths: 2, sqft: 1500, propertyType: 'Single Family' }, clone(gen), TODAY, {});
check('generic: ARV ~$202K retail, HIGH/MEDIUM, no distressed flags',
  r4.indication > 190000 && r4.indication < 215000 && r4.basis === 'renovated retail'
  && r4.distressedContext.length === 0, String(Math.round(r4.indication)));

// --- Cache orphaned ---
check('cache v11 orphans distressed-anchored v10 bodies',
  R.cacheKeyFor('2224 W 44th St, Jacksonville, FL 32209').indexOf('v11:') === 0);

// --- Gemini guard: distressed fed sale cannot be best-3 anchor ---
const read = { confidence: 'high', best3: [
  { address: '1930 Bullock Ct', amount: 10000, why: 'exact' },
  { address: '2250 W 45th St', amount: 110000, why: 'retail' },
] };
const dropped = G.verifyBest3(read, [
  { address: '1930 BULLOCK CT', amount: 10000, distressed: true },
  { address: '2250 W 45TH ST', amount: 110000, distressed: false },
]);
check('gemini: distressed best-3 pick dropped, retail kept, confidence capped',
  read.best3.length === 1 && read.best3[0].amount === 110000
  && dropped.length === 1 && read.confidence === 'medium');
check('gemini: cleanSale carries distressed flag from engine reason',
  G.cleanSale({ address: 'X St', amount: 10000, reason: 'distressed/low-tail sale — context' }).distressed === true);

// --- Surface wiring: same engine + truthful labels everywhere ---
const readFile = (f) => fs.readFileSync(path.join(__dirname, f), 'utf8');
const cc = readFile('command-center.html');
const idx = readFile('index.html');
const conv = readFile('conversations.html');
check('Deal Sheet: footer truthful (no hardcoded "ARV is from 3 sold comps")',
  !cc.includes("'ARV is from 3 sold comps.'") && cc.includes('ARV source: '));
check('Deal Sheet Analyze: distressed context + range/confidence/basis shown',
  cc.includes('distressed/as-is sale(s) excluded from ARV') && cc.includes('ARV range '));
check('Deal Sheet Analyze: OLIVE run saved to dossier (one number set)',
  cc.includes("type:'underwriting',source:'olive'") && cc.includes('cc-dossier-api'));
check('Deal Sheet: MAO no-room label, never $0',
  cc.includes('— no room at these repairs'));
check('Comps tab: basis + distressed context rendered',
  idx.includes('distressed sales never anchor ARV') && idx.includes('Distressed/as-is context (excluded from ARV)'));
check('Conversations Run Comps: same realie engine + basis/distressed rendered',
  conv.includes('/.netlify/functions/realie-comps?address=')
  && conv.includes('distressed sales never anchor ARV')
  && conv.includes('out.distressedContext'));
const dossier = readFile('netlify/functions/cc-dossier-api.js');
check('brief numbers carry range/confidence/basis from OLIVE run',
  dossier.includes('numbers.basis') && dossier.includes('ARV range '));

console.log('\ncomps-distressed-regression: ' + pass + '/' + (pass + fail) + ' passed');
process.exit(fail ? 1 : 0);
