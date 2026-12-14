// buyer-match-city-state-regression.js — Dec 14, 2026 (Troy, live):
// (1) Buyer Match for 825 18th Pl SW, Birmingham, AL ranked
// Birmingham, MI 48009 buyers on top credited "Same city Birmingham
// (+210)" ahead of Birmingham, AL buyers. Same-city credit now
// requires the same state in ALL THREE scorers (client 0-1000,
// server buyer-match geo, dashboard-ai mirror). Same-name traps:
// Birmingham MI/AL, Greenville SC/NC, Jacksonville NC/FL.
// (2) Text button tooltip claimed "deal-room link prefilled" when no
// deal room existed and the modal blocked sending. Tooltip now
// claims the link only when one resolves.
// Run: node buyer-match-city-state-regression.js — fixtures only.
const fs = require('fs');
const path = require('path');
const M = require('./assets/buyer-match-score.js');
const A = require('./assets/buyer-contact-actions.js');
const BM = require('./netlify/functions/buyer-match.js')._test;
const AI = require('./netlify/functions/dashboard-ai.js')._test;

let pass = 0, fail = 0;
function check(name, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (ok) { pass++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name + ' — expected ' + JSON.stringify(expected) + ', got ' + JSON.stringify(actual)); }
}
const buyer = (city, state, zip) => ({ name: 'X LLC', city, state, zip, avgPurchase: 50000, portfolioCount: 5, flips: 2, isFlipper: true, verified: false });

console.log('Client score — same city requires same state:');
const BHAM_AL = { city: 'Birmingham', state: 'AL', zip: '35218', price: 50000 };
check('Birmingham MI on AL deal: no market pts', M.buyerMatchScore(BHAM_AL, buyer('Birmingham', 'MI', '48009')).marketPts, 0);
check('Birmingham MI: no Same city reason', M.buyerMatchScore(BHAM_AL, buyer('Birmingham', 'MI', '48009')).topReasons.some(r => /Same city/.test(r)), false);
check('Birmingham AL on AL deal: 210', M.buyerMatchScore(BHAM_AL, buyer('Birmingham', 'AL', '35205')).marketPts, 210);
check('Bessemer AL (same state, nearby ZIP3): 150 beats MI 0', M.buyerMatchScore(BHAM_AL, buyer('Bessemer', 'AL', '35211')).marketPts, 150);
check('full state name deal Alabama + AL buyer: 210', M.buyerMatchScore({ city: 'Birmingham', state: 'Alabama', zip: '35218', price: 50000 }, buyer('Birmingham', 'AL', '35205')).marketPts, 210);
const GVL_NC = { city: 'Greenville', state: 'NC', zip: '27834', price: 50000 };
check('Greenville SC on NC deal: 0', M.buyerMatchScore(GVL_NC, buyer('Greenville', 'SC', '29601')).marketPts, 0);
check('Greenville NC on NC deal: 210', M.buyerMatchScore(GVL_NC, buyer('Greenville', 'NC', '27858')).marketPts, 210);
const JAX_FL = { city: 'Jacksonville', state: 'FL', zip: '32209', price: 49000 };
check('Jacksonville NC on FL deal: 0', M.buyerMatchScore(JAX_FL, buyer('Jacksonville', 'NC', '28540')).marketPts, 0);
check('Jacksonville FL on FL deal: 210', M.buyerMatchScore(JAX_FL, buyer('Jacksonville', 'FL', '32224')).marketPts, 210);
check('areas+states buyer buying in Birmingham AL: 210',
  M.buyerMatchScore(BHAM_AL, { name: 'Y', city: 'Atlanta', state: 'GA', zip: '30301', areas: ['birmingham'], states: ['AL'], avgPurchase: 50000, portfolioCount: 3, verified: false }).marketPts, 210);
check('rankBuyers: AL buyer above MI buyer',
  M.rankBuyers(BHAM_AL, [buyer('Birmingham', 'MI', '48009'), buyer('Birmingham', 'AL', '35205')])[0].buyer.state, 'AL');

console.log('Server geoScore (buyer-match.js):');
const sb = (ct, st, z) => ({ ct, st, z });
check('Birmingham MI buyer, AL subject: 0', BM.geoScore(sb(['birmingham'], ['MI'], '48009'), { city: 'Birmingham', state: 'AL', zip: '35218' }), 0);
check('Birmingham AL buyer, AL subject: 38', BM.geoScore(sb(['birmingham'], ['AL'], '35205'), { city: 'Birmingham', state: 'AL', zip: '35218' }), 38);
check('Greenville SC buyer, NC subject: 0', BM.geoScore(sb(['greenville'], ['SC'], '29601'), { city: 'Greenville', state: 'NC', zip: '27834' }), 0);
check('Jacksonville NC buyer, FL subject: 0', BM.geoScore(sb(['jacksonville'], ['NC'], '28540'), { city: 'Jacksonville', state: 'FL', zip: '32209' }), 0);
check('same ZIP still 40', BM.geoScore(sb(['birmingham'], ['AL'], '35218'), { city: 'Birmingham', state: 'AL', zip: '35218' }), 40);
check('same state nearby ZIP3 still 24', BM.geoScore(sb(['bessemer'], ['AL'], '35211'), { city: 'Birmingham', state: 'AL', zip: '35218' }), 24);

console.log('dashboard-ai buyerGeoScore mirror:');
// row shape: [name, ?, city, state, zip, pc, strategy, avg]
const row = (city, state, zip) => ['X', '', city, state, zip, 5, 'Flipper', 50000];
check('Birmingham MI, AL subject: 0', AI.buyerGeoScore(row('Birmingham', 'MI', '48009'), { city: 'Birmingham', state: 'AL', zip: '35218' }), 0);
check('Birmingham AL, AL subject: 38', AI.buyerGeoScore(row('Birmingham', 'AL', '35205'), { city: 'Birmingham', state: 'AL', zip: '35218' }), 38);
check('Greenville SC, NC subject: 0', AI.buyerGeoScore(row('Greenville', 'SC', '29601'), { city: 'Greenville', state: 'NC', zip: '27834' }), 0);

console.log('Text tooltip truth:');
const btn = (hasRoomLink) => A.actionsHtml({ phone: '2055550100', dealState: 'AL', dealAddress: '825 18th Pl SW, Birmingham', buyerState: 'AL', callOnclick: 'c()', textOnclick: 't()', hasRoomLink });
check('link resolves: claims prefilled', /deal-room link prefilled/.test(btn(true)), true);
check('no room: no prefilled claim', /deal-room link prefilled/.test(btn(false)), false);
check('no room: says link needed first', /deal-room link needed first/.test(btn(false)), true);
check('unknown: no prefilled claim', /deal-room link prefilled/.test(btn(undefined)), false);
check('unknown: neutral composer note', /opens the text composer/.test(btn(undefined)), true);
check('Water Oak FL from 904 preserved', /Text from \(904\) 561-1969/.test(A.actionsHtml({ phone: '4079278417', dealState: 'FL', dealAddress: '2224 W 44th St, Jacksonville, FL 32209', buyerState: 'FL', callOnclick: 'c()', textOnclick: 't()', hasRoomLink: true })), true);
check('Birmingham from 205 preserved', /Text from \(205\) 880-9829/.test(btn(false)), true);

console.log('index.html wiring:');
const idx = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
check('bmSubjectRoom tracked at search', /bmSubjectRoom = room;/.test(idx), true);
check('bmCallTextButtons passes hasRoomLink', /hasRoomLink: \(function\(\)/.test(idx), true);
check('checked-no-room maps to false', /bmSubjectRoom === null \? false : undefined/.test(idx), true);
check('Master ctx carries known link only', /hasRoomLink: mbResolved\.roomLink \? true : undefined/.test(idx), true);
const bd = fs.readFileSync(path.join(__dirname, 'assets/buyer-detail.js'), 'utf8');
check('buyer-detail passes hasRoomLink through', /hasRoomLink: dealCtx \? dealCtx\.hasRoomLink : undefined/.test(bd), true);

console.log('\n' + pass + '/' + (pass + fail) + ' passed');
process.exit(fail ? 1 : 0);
