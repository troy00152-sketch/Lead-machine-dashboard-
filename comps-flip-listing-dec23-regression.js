// Dec 23, 2026 — Troy: 0/5 numbers, solve it, no deploy.
// Pins: (1) exact tiers require proven specs (enrichment flip),
// (2) listing parse tolerance + parallel race, (3) Duval ZIP widen,
// (4) appraised-fallback Screen trio shows. No fake Approved.
'use strict';
const fs = require('fs');
const g = require('./netlify/functions/gemini-comps.js')._test;
let pass = 0, fail = 0;
const ok = (n, c) => { console.log((c ? 'PASS ' : 'FAIL ') + n); c ? pass++ : fail++; };

const subj = { address: '1110 Busac Ave, Jacksonville, FL 32205', beds: 3, baths: 2, sqft: 1542 };
const mk = (addr, amt, beds, baths, sqft, dist) => ({ address: addr, amount: amt,
  date: '2026-09-01', beds, baths, sqft, distance: dist, sold: true,
  soldStatus: 'recorded sale', source: 'Duval County PAO GIS', sourceRef: 'RE ' + addr,
  propertyType: 'Single Family' });
const exact = [mk('1124 Busac Ave', 140000, 3, 2, 1585, 0.1),
  mk('1130 Busac Ave', 150000, 3, 2, 1500, 0.2), mk('1140 Busac Ave', 160000, 3, 2, 1600, 0.3)];
const specLess = [mk('1200 Busac Ave', 213000, null, null, null, 0.2),
  mk('1210 Busac Ave', 220000, null, null, null, 0.3), mk('1220 Busac Ave', 230000, null, null, null, 0.4)];

// (1) spec-less verified sales never lock exact tier; exact set prices same
// with or without spec-less pool present (flip invariance)
const d1 = g.deterministicComps(subj, exact, null);
const d2 = g.deterministicComps(subj, exact.concat(specLess), null);
ok('exact set locks T0/T1', d1.tier <= 1 && d1.arv > 0);
ok('spec-less pool cannot flip exact ARV', d2.arv === d1.arv && d2.tier === d1.tier);
const d3 = g.deterministicComps(subj, specLess, null);
ok('spec-less only = widened Screen numbers, not blank', d3.arv > 0 && d3.tier >= 2 && d3.doNotStamp === true);
const t0 = g.tierAnchors(subj, specLess, g.COMP_TIERS[0], 0, Date.now());
ok('tierAnchors T0 rejects spec-less', t0.length === 0);

// (2) listing parse: trailing prose, string boolean, fenced JSON
ok('listing parse trailing prose', !!g.parseListingRead(
  '{"found":false,"address":"","status":"unknown","price":null,"mls":"","source":"Redfin"} Hope that helps {note}'));
const lf = g.parseListingRead('```json\n{"found":"true","address":"1110 Busac Ave, Jacksonville, FL 32205","status":"active","price":225000,"mls":"A4692050","source":"Redfin"}\n```');
ok('listing parse string found + fence', lf && lf.found === true && lf.price === 225000);
const gated = g.gateListing(lf, subj.address, 'listing');
ok('Busac listed gate PASS', gated.listed === true && gated.mls === 'A4692050');
ok('listing race caps inside budget', g.LISTING_ATTEMPTS[0].capMs <= 19000 &&
  fs.readFileSync(__dirname + '/netlify/functions/gemini-comps.js', 'utf8')
    .includes('firstOk(LISTING_ATTEMPTS.slice(0, 2).map(one))'));

// (3)+(4) source pins
const ev = fs.readFileSync(__dirname + '/netlify/functions/cc-county-evidence.js', 'utf8');
ok('Duval FDOR ZIP widen when thin', ev.includes('anchors.length < 12') && ev.includes('ZIP widened'));
const conv = fs.readFileSync(__dirname + '/conversations.html', 'utf8');
const idx = fs.readFileSync(__dirname + '/index.html', 'utf8');
ok('appraised fallback trio shows both surfaces',
  conv.includes('d.ownedFallback ||') && conv.includes('data-insufficient-reason') &&
  idx.includes('d.ownedFallback ||') && idx.includes('data-insufficient-reason'));
ok('index listing timeout 25s', idx.includes('}, 25000) /* Dec 23'));
ok('stamp gates untouched', conv.includes('panelValuationApproved') && idx.includes('compValuationApproved'));

console.log(`\ncomps-flip-listing-dec23: ${pass} pass / ${fail} fail`);
process.exit(fail ? 1 : 0);
