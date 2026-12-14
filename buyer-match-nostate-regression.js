// buyer-match-nostate-regression.js — Dec 14, 2026 (Troy, live 1:17 PM):
// Buyer Match for "2224 W 44th st Jacksonville 32209" (no comma, no
// state) returned 5 investors — same-ZIP only — while the same search
// as "2224 W 44th St, Jacksonville, FL" returned 1,163. Root cause:
// bmParseAddress parsed city+ZIP with state blank, and the same-city
// guard added that morning (Birmingham MI trap) requires a state, so
// every city/state check failed and only same-ZIP survived.
// Fix: a ZIP resolves the state (ZIP3 table, all three scorers);
// city-only input resolves the state from the buyer dataset majority
// for that city (Jacksonville FL, Birmingham AL not MI). Typed state
// always wins — wrong-state same-name protection unchanged.
// Run: node buyer-match-nostate-regression.js
'use strict';
const fs = require('fs');
const path = require('path');
global.window = global;
const M = require('./assets/buyer-match-score.js');
const BM = require('./netlify/functions/buyer-match.js');
const AI = require('./netlify/functions/dashboard-ai.js')._test;

// Extract the real bmParseAddress from index.html (window stubbed above).
const idx = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
const fnSrc = idx.match(/function bmParseAddress\(a\)\{[\s\S]*?\n\}/)[0];
const bmParseAddress = eval('(' + fnSrc.replace('function bmParseAddress', 'function') + ')');

let pass = 0, fail = 0;
function check(name, ok, extra) {
  if (ok) { pass++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra ? ' — ' + extra : '')); }
}

async function totalFor(address, price) {
  const subj = bmParseAddress(address);
  const r = await BM.handler({ httpMethod: 'POST', body: JSON.stringify({ zip: subj.zip, city: subj.city, state: subj.state, price: price || 49000, limit: 100 }) });
  return { subj, d: JSON.parse(r.body) };
}

(async () => {
  console.log('Troy input variants — 2224 W 44th St (was 5, full form 1,163):');
  const variants = [
    '2224 W 44th st Jacksonville 32209',
    '2224 W 44th St Jacksonville',
    '2224 W 44th St, Jacksonville 32209',
    '2224 W 44th St, Jacksonville, FL 32209',
    '2224 W 44th St, Jacksonville, FL',
  ];
  for (const v of variants) {
    const { subj, d } = await totalFor(v);
    check(v + ' -> 1,100+ buyers (got ' + d.total + ')', d.total >= 1100, JSON.stringify(subj));
    check(v + ' -> Water Oak in top 100', d.buyers.some(b => /water oak/i.test(b.name)));
    check(v + ' -> top buyer Jacksonville FL', d.buyers[0] && d.buyers[0].city === 'jacksonville' && d.buyers[0].state === 'FL');
  }

  console.log('Birmingham variants — AL buyers, zero MI:');
  for (const v of ['825 18th Pl SW Birmingham 35218', '825 18th Pl SW Birmingham', '825 18th Pl SW, Birmingham, AL']) {
    const { d } = await totalFor(v);
    check(v + ' -> 60+ buyers (got ' + d.total + ')', d.total >= 60);
    check(v + ' -> no MI buyers', d.buyers.every(b => b.state !== 'MI'));
  }

  console.log('Greenville / Indianapolis no-state:');
  for (const v of ['1209 Myrtle St Greenville 27834', '1209 Myrtle St Greenville']) {
    const { d } = await totalFor(v);
    check(v + ' -> NC top buyer', d.buyers[0] && d.buyers[0].state === 'NC', 'total ' + d.total);
  }
  const indy = await totalFor('3326 w Michigan st Indianapolis 46222');
  check('Indianapolis no-state -> 400+ (got ' + indy.d.total + ')', indy.d.total >= 400);

  console.log('stateFromZip table (all three copies agree):');
  for (const [zip, st] of [['32209', 'FL'], ['35218', 'AL'], ['27834', 'NC'], ['46222', 'IN'], ['48009', 'MI'], ['29601', 'SC'], ['28540', 'NC']]) {
    check(zip + ' -> ' + st, M.stateFromZip(zip) === st && BM._test.stateFromZip(zip) === st && AI.stateFromZip(zip) === st);
  }

  console.log('Client scorer — no-state deal, traps intact:');
  const buyer = (city, state, zip) => ({ name: 'X', city, state, zip, avgPurchase: 50000, portfolioCount: 5, flips: 2, isFlipper: true, verified: false });
  check('Jax no-state+ZIP: FL buyer 210', M.buyerMatchScore({ city: 'Jacksonville', state: '', zip: '32209', price: 49000 }, buyer('Jacksonville', 'FL', '32224')).marketPts === 210);
  check('Jax no-state+ZIP: NC buyer 0', M.buyerMatchScore({ city: 'Jacksonville', state: '', zip: '32209', price: 49000 }, buyer('Jacksonville', 'NC', '28540')).marketPts === 0);
  check('Bham no-state+ZIP: MI buyer 0', M.buyerMatchScore({ city: 'Birmingham', state: '', zip: '35218', price: 49000 }, buyer('Birmingham', 'MI', '48009')).marketPts === 0);
  check('Bham AL typed: MI buyer 0', M.buyerMatchScore({ city: 'Birmingham', state: 'AL', zip: '35218', price: 49000 }, buyer('Birmingham', 'MI', '48009')).marketPts === 0);

  console.log('Server normalizeSubject derivation:');
  check('city+ZIP no state -> FL', BM._test.normalizeSubject({ city: 'Jacksonville', state: '', zip: '32209' }).state === 'FL');
  check('city only -> FL (dataset majority)', BM._test.normalizeSubject({ city: 'Jacksonville', state: '', zip: '' }).state === 'FL');
  check('Birmingham city only -> AL not MI', BM._test.normalizeSubject({ city: 'Birmingham', state: '', zip: '' }).state === 'AL');
  check('typed state wins over ZIP', BM._test.normalizeSubject({ city: 'Jacksonville', state: 'NC', zip: '32209' }).state === 'NC');

  console.log('dashboard-ai mirror:');
  check('AI Troy exact -> 1,000+ (got ' + AI.matchBuyersLookup({ address: '2224 W 44th st Jacksonville 32209', price: 49000 }).count + ')',
    AI.matchBuyersLookup({ address: '2224 W 44th st Jacksonville 32209', price: 49000 }).count >= 1000);
  check('AI city only -> 900+', AI.matchBuyersLookup({ address: '2224 W 44th St Jacksonville', price: 49000 }).count >= 900);
  check('AI parse SW directional city', AI.parseAddress('825 18th Pl SW Birmingham 35218').city === 'Birmingham');

  console.log('\n' + pass + '/' + (pass + fail) + ' passed');
  process.exit(fail ? 1 : 0);
})();
