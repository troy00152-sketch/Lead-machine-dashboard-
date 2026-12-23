// Dec 23, 2026 — 5100 Deveron St flip: appraised $200,165/0 anchors
// one run, $110,738/3 anchors next; units 2->1. Pins merge+units+cache.
'use strict';
const fs = require('fs');
const ev = require('./netlify/functions/cc-county-evidence.js');
let pass = 0, fail = 0;
const ok = (n, c) => { console.log((c ? 'PASS ' : 'FAIL ') + n); c ? pass++ : fail++; };

ok('duplex UseCode units 2', ev.unitsFromUseCode('03-MFR-CONST(08-DUPLEX/TRIPLEX)') === 2);
ok('triplex units 3', ev.unitsFromUseCode('TRIPLEX') === 3);
ok('SFR units 1', ev.unitsFromUseCode('01-SFR') === 1);

const pittThin = { adapter: 'pitt-gis', subjectFacts: { beds: 4, baths: 4, sqft: 2088, units: 2, appraisedValue: 200165 }, anchors: [] };
const ncpts = { adapter: 'nc-onemap-ncpts', subjectFacts: { beds: 4, baths: 4, sqft: 2088, units: 2, apn: 'PIN1' },
  anchors: [{ address: '5101 Deveron St', amount: 110000, date: '2025-06-01' },
            { address: '5101 Deveron St', amount: 110000, date: '2025-06-01' },
            { address: '5103 Deveron St', amount: 115000, date: '2025-07-01' }] };
const m = ev.mergePittNcpts(pittThin, ncpts);
ok('thin Pitt merges NCPTS anchors deduped', m.anchors.length === 2 && m.adapter === 'pitt-gis+ncpts-merge');
ok('merged units stay 2', m.subjectFacts.units === 2);
ok('merged apn filled', m.subjectFacts.apn === 'PIN1');
ok('appraised kept for context', m.subjectFacts.appraisedValue === 200165);
const pittFull = { adapter: 'pitt-gis', subjectFacts: { units: 1 }, anchors: ncpts.anchors };
ok('empty fallback leaves Pitt untouched', ev.mergePittNcpts(pittFull, { subjectFacts: null, anchors: [] }) === pittFull);

const src = fs.readFileSync(__dirname + '/netlify/functions/cc-county-evidence.js', 'utf8');
ok('fallback fires on thin anchors, not only empty', src.includes("(r.anchors || []).length < 3"));
ok('facts-only result never cached', src.includes('_result.verifiedAnchorCount >= 1) { /* Dec23 Deveron'));
ok('facts-only cache never served', !src.includes('(c.verifiedAnchorCount >= 1 || c.subjectFacts)'));
ok('Pitt subject units not hardcoded', !src.includes('manufactured: r.manufactured, units: 1,'));

console.log(`\ncomps-deveron-flip-dec23: ${pass} pass / ${fail} fail`);
process.exit(fail ? 1 : 0);
