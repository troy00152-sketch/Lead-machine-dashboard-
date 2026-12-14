/* buyer-text-consistency-regression.js — Dec 14, 2026 (Troy).
   Two residual buyer-texting mismatches:
   1. Master Buyers detail for a Birmingham buyer (Solace Residential
      Llc) while the Jacksonville deal was loaded: button promised
      texting from (205) 880-9829, composer sent the Jacksonville
      deal from (904) 561-1969, unexplained. Button and modal must
      agree on deal + from-number, both directions, and with no deal
      loaded the buyer's own market number rules.
   2. Master Buyers Text modal warned DNC "not on file" for Water Oak
      (4079278417, dnc=false) while Buyer Match showed no warning.
      Both modals now read DNC from the one server dataset via
      buyer-match dncLookup.
   Run: node buyer-text-consistency-regression.js */
'use strict';
const fs = require('fs');
const path = require('path');
const A = require('./assets/buyer-contact-actions.js');
global.BuyerContactActions = A;
const BuyerDetail = require('./assets/buyer-detail.js');

let pass = 0, fail = 0;
function check(name, cond) {
  if (cond) { pass++; } else { fail++; console.log('FAIL: ' + name); }
}
function has(name, hay, needle) { check(name + ' [missing: ' + needle + ']', String(hay).includes(needle)); }
function hasnt(name, hay, needle) { check(name + ' [unexpected: ' + needle + ']', !String(hay).includes(needle)); }

const JAX_DEAL = { address: '2224 W 44th St, Jacksonville, FL 32209', state: 'FL' };
const BHAM_DEAL = { address: '123 2nd Ave S, Birmingham, AL 35204', state: 'AL' };
const solace = { n: 'Solace Residential Llc', p: '2055001951', c: 'Birmingham', s: 'AL', z: '35244' };
const waterOak = { n: 'Water Oak Properties LLC', p: '4079278417', c: 'Jacksonville', s: 'FL', z: '32224' };

// 1a. Birmingham buyer + Jacksonville deal loaded: buttons promise 904 + deal.
let html = BuyerDetail.mbPhoneActions(solace, JAX_DEAL);
has('AL buyer/JAX deal: Text from 904 visible', html, '💬 Text from (904) 561-1969');
has('AL buyer/JAX deal: Call from 904 visible', html, '📞 Call from (904) 561-1969');
has('AL buyer/JAX deal: tooltip names deal', html, 'about 2224 W 44th St');
has('AL buyer/JAX deal: call onclick uses FL', html, "mbCallBuyer('+12055001951', 'Solace%20Residential%20Llc', 'FL')");
hasnt('AL buyer/JAX deal: no 205 promise', html, '(205) 880-9829');

// 1b. Reverse: Jacksonville buyer + Birmingham deal loaded: 205 + deal.
html = BuyerDetail.mbPhoneActions(waterOak, BHAM_DEAL);
has('FL buyer/BHAM deal: Text from 205 visible', html, '💬 Text from (205) 880-9829');
has('FL buyer/BHAM deal: tooltip names deal', html, 'about 123 2nd Ave S');
hasnt('FL buyer/BHAM deal: no 904 promise', html, '(904) 561-1969');

// 1c. No deal loaded: buyer's own market number.
html = BuyerDetail.mbPhoneActions(solace, null);
has('AL buyer/no deal: Text from 205', html, '💬 Text from (205) 880-9829');
html = BuyerDetail.mbPhoneActions(waterOak, null);
has('FL buyer/no deal: Text from 904 (Water Oak flow intact)', html, '💬 Text from (904) 561-1969');

// 1d. detailHtml threads dealContext through.
html = BuyerDetail.detailHtml(solace, { dealContext: JAX_DEAL });
has('detailHtml dealContext: Text from 904', html, '💬 Text from (904) 561-1969');

// 1e. Buyer Match card buttons (actionsHtml direct): deal wins, named.
html = A.actionsHtml({ phone: '2055001951', dnc: false, dealState: 'FL', dealAddress: JAX_DEAL.address, buyerState: 'AL', textOnclick: 'x()' });
has('match card AL buyer/FL deal: Text from 904', html, '💬 Text from (904) 561-1969');
has('match card: tooltip names deal', html, 'about 2224 W 44th St');

// 2. index.html wiring: one DNC source, no per-path dncNote, clear From line.
const index = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
has('composer fetches DNC status', index, 'bmFetchDncStatus(o.to)');
has('composer blocks send on DNC', index, 'dncStatus !== true');
has('composer red DNC warning', index, 'This number is on the Do-Not-Contact list');
has('composer amber unknown warning', index, 'DNC status is not on file for this number');
hasnt('no per-path dncNote left', index, 'dncNote');
hasnt('no false same-number claim', index, 'buyer number — same number you called from');
has('From line names deal', index, "texting about ' + esc(deal.address)");
has('mbOpenDetail passes dealContext', index, 'dealContext: mbDealCtx');
has('match buttons parse subject address state', index, 'stateFromAddress(bmSubject && bmSubject.address)');

// 3. Server lookup against the real dataset.
(async () => {
  const bm = require('./netlify/functions/buyer-match.js');
  async function lookup(phone) {
    const r = await bm.handler({ httpMethod: 'POST', body: JSON.stringify({ dncLookup: phone }) });
    return JSON.parse(r.body);
  }
  let r = await lookup('4079278417'); // Water Oak, dnc=false
  check('Water Oak DNC clear (no warning either modal)', r.found === true && r.dnc === false);
  r = await lookup('+1 (407) 927-8417');
  check('Water Oak formatted lookup clear', r.found === true && r.dnc === false);
  r = await lookup('2059995168'); // Solace number flagged DNC in dataset
  check('DNC-flagged number reads true', r.found === true && r.dnc === true);
  r = await lookup('2055001951'); // Solace bundle phone, dnc=false
  check('Solace bundle phone clear', r.found === true && r.dnc === false);
  r = await lookup('9995550000');
  check('unknown number -> null (amber warn)', r.found === false && r.dnc === null);

  console.log(pass + '/' + (pass + fail) + ' passed');
  if (fail) process.exit(1);
})();
