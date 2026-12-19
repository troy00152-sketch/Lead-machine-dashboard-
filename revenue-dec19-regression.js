// Expected Revenue double-count regression (Troy Dec 19, 2026).
// Brenda fixture: buyer $40,000 total, seller $37,000, +$749 admin
// = $3,749 expected. Never $77,000 (seller+buyer summed).
const fs = require('fs');
const s = fs.readFileSync(__dirname + '/index.html', 'utf8');
let n = 0, f = 0;
const t = (name, ok) => { n++; if (!ok) { f++; console.log('FAIL', name); } };

// Pull the real helpers out of index.html and run them.
const m = s.match(/function bpExpectedRevenue[\s\S]*?\n}\nfunction bpRevenueDeals[\s\S]*?\n}/);
t('helpers present in index.html', !!m);
const bpExpectedRevenue = eval('(' + m[0].split('\nfunction bpRevenueDeals')[0].replace('function bpExpectedRevenue', 'function') + ')');
const bpRevenueDeals = eval('(function(){' + m[0] + ';return bpRevenueDeals;})()');

const brenda = { address: '2224 W 44th St', zip: '32209', contractPrice: 37000, assigneeTotal: 40000 };
t('Brenda expected = 3749', bpExpectedRevenue(brenda) === 3749);
t('never 77000 double-count', bpExpectedRevenue(brenda) !== 77000);
t('missing buyer price = null (never invented)', bpExpectedRevenue({ contractPrice: 37000 }) === null);
t('missing seller price = null', bpExpectedRevenue({ assigneeTotal: 40000 }) === null);
t('TEST deal excluded', bpExpectedRevenue({ ...brenda, test: true }) === null);
// Duplicate tracker records for same house count once; complete record wins.
const dup = bpRevenueDeals([
  { address: '2224 W. 44th St', zip: '32209', contractPrice: 37000 },
  brenda,
  { address: '1 Other St', zip: '32209', contractPrice: 50000, assigneeTotal: 60000 },
  { ...brenda, address: '9 Test St', test: true },
]);
t('dedupe same property + drop test (2 deals)', dup.length === 2);
t('deduped total = 3749 + 10749', dup.reduce((a, x) => a + (bpExpectedRevenue(x) || 0), 0) === 14498);
t('KPI labeled Expected Revenue', s.includes('<div class="lb">Expected Revenue</div>'));
t('chart labeled Expected Revenue', s.includes('<h3>Expected Revenue</h3>'));
t('no contractPrice sum as revenue', !/rev=tDeals\.reduce/.test(s) && !/byM\[k\]\)\+\(Number\(x\.contractPrice\)/.test(s));
t('footnote explains formula', s.includes('buyer − seller + $749 admin'));
let bad = 0;
for (const mm of s.matchAll(/<script(?![^>]*src)[^>]*>([\s\S]*?)<\/script>/g)) { try { new Function(mm[1]); } catch (e) { bad++; } }
t('inline syntax 0 bad (' + bad + ')', bad === 0);
console.log(`revenue-dec19 ${n - f}/${n}`);
process.exit(f ? 1 : 0);
