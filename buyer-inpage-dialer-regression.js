// buyer-inpage-dialer-regression.js — Dec 12, 2026 (Troy live):
// Buyer Match Call opens the dialer IN PAGE (no navigation to the
// triple-line Dialer), and the all-buyers "do not text" block is fixed.
// Run: node buyer-inpage-dialer-regression.js
const fs = require('fs');
const path = require('path');
let pass = 0, fail = 0;
function check(name, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (ok) { pass++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name + ' — expected ' + JSON.stringify(expected) + ', got ' + JSON.stringify(actual)); }
}
const read = (p) => fs.readFileSync(path.join(__dirname, p), 'utf8');
const BCA = require('./assets/buyer-contact-actions.js');
const index = read('index.html');
const dialer = read('dialer.html');

// 1. Call with in-page handler = button, never a navigating link
const html = BCA.actionsHtml({
  phone: '8088882428', dnc: false, phoneType: 'Mobile', dealState: 'FL',
  callOnclick: "bmCallBuyer(0, '+18088882428')",
  textOnclick: "bmTextBuyer(0, '+18088882428')",
});
check('call is a button opening in-page panel', html.includes('<button') && html.includes('bmCallBuyer'), true);
check('no dialer.html navigation link', html.includes('dialer.html'), false);
check('no target=_blank navigation', html.includes('_blank'), false);
check('call from 904 shown', html.includes('Call from (904) 561-1969'), true);
check('mobile buyer gets Text button', html.includes('💬 Text'), true);

// 2. Landline: Call ok, Text disabled with reason on card
const ll = BCA.actionsHtml({
  phone: '9045551234', dnc: false, phoneType: 'Landline', dealState: 'FL',
  callOnclick: "bmCallBuyer(1, '+19045551234')",
  textOnclick: "bmTextBuyer(1, '+19045551234')",
});
check('landline keeps Call', ll.includes('bmCallBuyer'), true);
check('landline text blocked with reason', ll.includes("Landline — can't text"), true);
check('landline has no live Text button', ll.includes('bmTextBuyer'), false);

// 3. DNC: no Call, no Text
const dnc = BCA.actionsHtml({
  phone: '9045551234', dnc: true, phoneType: 'Mobile', dealState: 'FL',
  callOnclick: "bmCallBuyer(2, '+19045551234')",
  textOnclick: "bmTextBuyer(2, '+19045551234')",
});
check('DNC label shown', dnc.includes('DNC — do not call/text'), true);
check('DNC has no call/text handler', dnc.includes('bmCallBuyer') || dnc.includes('bmTextBuyer'), false);

// 4. Text DNC re-check compares last 10 digits, no phones[0] fallback
check('bmTextBuyer last-10 compare', /function bmTextBuyer[\s\S]{0,900}slice\(-10\)/.test(index), true);
check('bmTextBuyer no phones[0] fallback', /function bmTextBuyer[\s\S]{0,900}phones \|\| \[\]\)\[0\]/.test(index), false);
// Simulate the fixed lookup: first phone DNC, tapped second phone mobile
const phones = [{ phone: '9041112222', type: 'Mobile', dnc: true }, { phone: '8088882428', type: 'Mobile', dnc: false }];
const last10 = '+18088882428'.replace(/\D/g, '').slice(-10);
const found = phones.find((p) => String(p.phone).replace(/\D/g, '').slice(-10) === last10);
check('tapped mobile found despite DNC first phone', found && found.dnc, false);

// 5. In-page panel wiring in index.html
check('bmCallOverlay exists', index.includes('id="bmCallOverlay"'), true);
check('bmCallBuyer embeds dialer embed=buyer + cache-bust v=', /'\/dialer\.html\?embed=buyer&v=[^']+&to='/.test(index), true);
check('panel presets from-number', index.includes("'&from=' + encodeURIComponent(from)"), true);
check('close clears iframe', index.includes("frame.src = 'about:blank'"), true);
check('card passes callOnclick', index.includes('callOnclick: e164'), true);

// 6. Dialer embed mode: only manual pane, same stack
check('dialer embed class hook', dialer.includes("get('embed')==='buyer'"), true);
check('manual pane id', dialer.includes('id="manualDialPane"'), true);
check('embed hides non-manual sections', dialer.includes('section:not(#manualDialPane)'), true);
check('v2 answer on callUpdate ringing present', dialer.includes('callUpdate') && dialer.includes('ringing'), true);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
