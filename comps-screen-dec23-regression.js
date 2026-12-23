// Dec 23, 2026 — Troy: "fix it in screen, no deploy, run it again,
// make sure my comping works." Pins the four root causes found on
// the 0/5 Screen run: (1) Screen trio computed but withheld in UI,
// (2) Birmingham unique county parcel rejected on stale ZIP/dir,
// (3) Pitt GIS failure with no NCPTS fallback + fuzzy NC street
// search stamping wrong-street anchors, (4) vacant land sale
// counting as verified house anchor. No fake Approved anywhere.
'use strict';
const fs = require('fs');
const ev = require('./netlify/functions/cc-county-evidence.js');
const cl = require('./netlify/functions/cc-county-legal.js');
let pass = 0, fail = 0;
const ok = (name, cond) => { console.log((cond ? 'PASS ' : 'FAIL ') + name); cond ? pass++ : fail++; };

// (4) vacant anchor never verifies for a house subject; lot subject keeps it
const vacant = { address: '0 VICTORIA DR, Chocowinity, NC 27817', amount: 360000,
  date: '2026-06-11', sold: true, soldStatus: 'recorded sale', propertyType: 'VACANT',
  source: 'Beaufort County, NC assessor (NCPTS) + NC OneMap parcels', sourceRef: 'PIN 1' };
const houseFacts = { beds: 3, baths: 1, sqft: 2406, propertyType: 'Single Family Residence' };
let out = ev.finalizeAnchors([vacant], '43 Cherry Ln', Date.now(), houseFacts);
ok('vacant sale NOT verified for house subject', out[0].verified === false &&
  out[0].verifyMissing.join(' ').includes('vacant'));
out = ev.finalizeAnchors([vacant], '43 Cherry Ln', Date.now(), { propertyType: 'Vacant land' });
ok('vacant sale still verifies for lot subject', out[0].verified === true);

// (3a) ordinal street equivalence 3RD == THIRD, wrong street still rejected
const ps = cl.parseStreet('2207 E 3rd St');
ok('3RD matches county THIRD', cl.exactMatch(
  { address: '2207 E THIRD ST', city: 'Greenville', zip: '27858' }, ps,
  { city: 'Greenville', zip: '27858' }));
ok('3RD does not match FOURTH', !cl.exactMatch(
  { address: '2207 E FOURTH ST', city: 'Greenville', zip: '27858' }, ps,
  { city: 'Greenville', zip: '27858' }));

// (1)+(2)+(3b) source pins: screen trio wired, unique-parcel and
// Pitt fallback + same-street anchor filter present
const conv = fs.readFileSync(__dirname + '/conversations.html', 'utf8');
const idx = fs.readFileSync(__dirname + '/index.html', 'utf8');
const evSrc = fs.readFileSync(__dirname + '/netlify/functions/cc-county-evidence.js', 'utf8');
ok('conversations shows labeled Screen trio', conv.includes('panelScreenTrioHtml(g, d)') &&
  conv.includes('Screen ARV (NOT APPROVED)') && conv.includes('do not quote/copy'));
ok('index shows labeled Screen trio', idx.includes('compScreenTrioHtml(d, dispArv') &&
  idx.includes('Screen ARV (NOT APPROVED)'));
ok('screen trio requires anchors or appraised fallback, listed still holds',
  conv.includes('(d.best3 && d.best3.length) || d.ownedFallback') && conv.includes('geminiListing.listed'));
ok('unique county parcel relaxed match present', evSrc.includes('relaxedNote') &&
  evSrc.includes('cands.length === 1'));
ok('AL anchors search parcel ZIP first', evSrc.includes('effZip'));
ok('Pitt NCPTS fallback present', evSrc.includes('pitt-gis+ncpts-merge'));
ok('NC anchors same-street filtered', evSrc.includes('subjStreetKey') &&
  evSrc.includes('streetKey(detail.locationAddress'));
ok('stamp/copy gates untouched (approved-only remains)',
  conv.includes('panelValuationApproved') && idx.includes('compValuationApproved'));

console.log(`\ncomps-screen-dec23: ${pass} pass / ${fail} fail`);
process.exit(fail ? 1 : 0);
