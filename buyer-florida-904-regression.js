// buyer-florida-904-regression.js — Buyer-card Call + Text from the
// market buyer number, all markets (Dec 11, 2026, Troy).
// Run: node buyer-florida-904-regression.js
// Fixtures + stubbed sends only — zero live API calls, zero network,
// zero real calls/texts. The stubbed Telnyx send proves the from-number
// and body; nothing leaves this process. Exits 1 on any failure.
//
// Covers:
//   1. telnyx-lib pools: 904 in SENDER_POOLS.florida + BUYER_BLAST_SENDERS;
//      the other three buyer numbers stay OUT of SENDER_POOLS (live
//      seller rotation would burn them) and ride BUYER_BLAST_SENDERS.
//   2. buyer-contact-actions: per-market from-number, dialer deep link,
//      DNC blocks Call AND Text (no link of any kind), KC/Cleveland
//      (no buyer number) keep the old tel: link.
//   3. cc-buyer-blast 'send-requested': one-to-one buyer-requested send
//      from the market buyer number, logged as buyer-requested (never a
//      blast, never a test); 'jacksonville' folds to 'florida'; room
//      link required; 'send-test' path unregressed.
//   4. Static checks: Buyer Match card/profile + Master Buyers detail
//      render the new buttons (no bare tel: handoff for the primary
//      phone), Dialer deep link + Jacksonville option, cc-call-api
//      accepts buyer numbers as caller-chosen `from`, Blast History
//      Delete control exists with a confirm step.
const fs = require('fs');
const path = require('path');

let pass = 0, fail = 0;
function check(name, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (ok) { pass++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name + ' — expected ' + JSON.stringify(expected) + ', got ' + JSON.stringify(actual)); }
}
function has(name, hay, needle) { check(name, String(hay).includes(needle), true); }
function lacks(name, hay, needle) { check(name, String(hay).includes(needle), false); }

const SRC = __dirname;
const read = (p) => fs.readFileSync(path.join(SRC, p), 'utf8');

// ---- 1. telnyx-lib pools ----
console.log('telnyx-lib pools:');
const lib = require('./netlify/functions/telnyx-lib.js');
check('florida pool is exactly the 904', lib.SENDER_POOLS.florida, ['+19045611969']);
check('BUYER_BLAST_SENDERS.florida', lib.BUYER_BLAST_SENDERS.florida, '+19045611969');
check('BUYER_BLAST_SENDERS.alabama', lib.BUYER_BLAST_SENDERS.alabama, '+12058809829');
check('BUYER_BLAST_SENDERS.carolina', lib.BUYER_BLAST_SENDERS.carolina, '+12527511885');
check('BUYER_BLAST_SENDERS.indianapolis', lib.BUYER_BLAST_SENDERS.indianapolis, '+13174636743');
check('205 buyer number NOT in alabama seller pool', lib.SENDER_POOLS.alabama.includes('+12058809829'), false);
check('252 buyer number NOT in carolina seller pool', lib.SENDER_POOLS.carolina.includes('+12527511885'), false);
check('317 buyer number NOT in indianapolis seller pool', lib.SENDER_POOLS.indianapolis.includes('+13174636743'), false);
check('904 NOT in any other seller pool', ['indianapolis', 'carolina', 'alabama'].every((m) => !lib.SENDER_POOLS[m].includes('+19045611969')), true);

// ---- 2. buyer-contact-actions ----
console.log('buyer-contact-actions:');
const A = require('./assets/buyer-contact-actions.js');
check('fromForState FL', A.fromForState('FL'), '+19045611969');
check('fromForState fl (lowercase)', A.fromForState('fl'), '+19045611969');
check('fromForState AL', A.fromForState('AL'), '+12058809829');
check('fromForState NC', A.fromForState('NC'), '+12527511885');
check('fromForState IN', A.fromForState('IN'), '+13174636743');
check('fromForState MO (no buyer number)', A.fromForState('MO'), '');
check('fromForState Florida (full name)', A.fromForState('Florida'), '+19045611969');
check('fromForState Alabama (full name)', A.fromForState('Alabama'), '+12058809829');
check('fromForState North Carolina (full name)', A.fromForState('North Carolina'), '+12527511885');
check('fromForState Indiana (full name)', A.fromForState('Indiana'), '+13174636743');
check('stateFromAddress 2224 FL zip', A.stateFromAddress('2224 W 44th St, Jacksonville, FL 32209'), 'FL');
check('stateFromAddress full-name state', A.stateFromAddress('2224 W 44th St, Jacksonville, Florida 32209'), 'FL');
check('stateFromAddress Birmingham AL', A.stateFromAddress('521 80th St, Birmingham, AL 35206'), 'AL');
check('stateFromAddress no state', A.stateFromAddress('2224 W 44th St'), '');
check('marketForState FL', A.marketForState('FL'), 'florida');
check('marketForState Florida', A.marketForState('Florida'), 'florida');
check('marketForState AL', A.marketForState('AL'), 'alabama');
check('dialerUrl FL', A.dialerUrl('+19047075275', '+19045611969', 'florida'), '/dialer.html?to=19047075275&from=%2B19045611969&market=florida');
check('formatPhone 904', A.formatPhone('+19045611969'), '(904) 561-1969');

const flBtns = A.actionsHtml({ phone: '904-707-5275', dnc: false, dealState: 'FL', textOnclick: "bmTextBuyer(0, '+19047075275')" });
has('FL card: Call from 904 shown', flBtns, 'Call from (904) 561-1969');
has('FL card: dialer deep link with 904', flBtns, 'dialer.html?to=19047075275&amp;from=%2B19045611969&amp;market=florida');
has('FL card: Text button present', flBtns, '💬 Text');
has('FL card: Text calls bmTextBuyer', flBtns, "bmTextBuyer(0, '+19047075275')");
lacks('FL card: no tel: handoff', flBtns, 'tel:');
const alBtns = A.actionsHtml({ phone: '205-555-0100', dnc: false, dealState: 'AL', textOnclick: "bmTextBuyer(1, '+12055550100')" });
has('AL card: Call from 205 shown', alBtns, 'Call from (205) 880-9829');
has('AL card: dialer deep link with 205', alBtns, 'from=%2B12058809829&amp;market=alabama');
const ncBtns = A.actionsHtml({ phone: '252-555-0100', dnc: false, dealState: 'NC', textOnclick: "bmTextBuyer(2, '+12525550100')" });
has('NC card: Call from 252 shown', ncBtns, 'Call from (252) 751-1885');
const inBtns = A.actionsHtml({ phone: '317-555-0100', dnc: false, dealState: 'IN', textOnclick: "bmTextBuyer(3, '+13175550100')" });
has('IN card: Call from 317 shown', inBtns, 'Call from (317) 463-6743');
const dncBtns = A.actionsHtml({ phone: '904-707-5275', dnc: true, dealState: 'FL', textOnclick: "bmTextBuyer(0, '+19047075275')" });
has('DNC: disabled label shown', dncBtns, 'DNC — do not call/text');
lacks('DNC: no tel: link', dncBtns, 'tel:');
lacks('DNC: no dialer link', dncBtns, 'dialer.html');
lacks('DNC: no Text handler', dncBtns, 'bmTextBuyer');
const kcBtns = A.actionsHtml({ phone: '816-555-0100', dnc: false, dealState: 'MO', textOnclick: "bmTextBuyer(4, '+18165550100')" });
has('KC (no buyer number): old tel: link kept', kcBtns, 'tel:+18165550100');
lacks('KC: no dialer link invented', kcBtns, 'dialer.html');
check('no phone -> No phone on file', A.actionsHtml({ phone: '', dnc: false, dealState: 'FL' }).includes('No phone on file'), true);

// ---- 3. cc-buyer-blast send-requested (stubbed send) ----
console.log('cc-buyer-blast send-requested:');
process.env.CC_BUYER_BLAST_RUNNER_SECRET = 'test-runner-secret';
const blast = require('./netlify/functions/cc-buyer-blast.js');
check('canonicalMarket jacksonville -> florida', blast._test.canonicalMarket('jacksonville'), 'florida');
check('canonicalMarket florida stays', blast._test.canonicalMarket('florida'), 'florida');
check('canonicalMarket dayton stays (no alias)', blast._test.canonicalMarket('dayton'), 'dayton');

const storeData = new Map();
const fakeStore = {
  get: async (k) => (storeData.has(k) ? storeData.get(k) : null),
  setJSON: async (k, v) => { storeData.set(k, v); },
};
const captured = [];
const stubSendSms = async (args) => { captured.push(args); return { id: 'msg-stub-1', from: args.from || '' }; };
const env = { mode: 'test', telnyxKey: 'test-key', dailyCap: 300, runCap: 100, mailgunKey: '', mailgunDomain: '', mailgunBase: 'https://api.mailgun.net/v3' };
const deps = { env, store: fakeStore, sendSms: stubSendSms, now: () => new Date('2026-12-11T18:00:00-05:00') };
function postEvent(body) {
  return { httpMethod: 'POST', headers: { Authorization: 'Bearer test-runner-secret' }, body: JSON.stringify(body) };
}
const DEAL_2224 = {
  address: '2224 W 44th St', city: 'Jacksonville', state: 'FL', zip: '32209',
  price: 52900, arv: 115000, assignmentFee: 749, beds: 2, baths: 1, sqft: 0,
  propType: 'Single Family', market: 'jacksonville',
  roomLink: 'https://leadmachineapp.com/room.html?token=6d040924fd0600379cb4c4e4c57c2be5a66eac5eee9670bffd8a1a39ebbdf80a',
  photoUrl: 'https://leadmachineapp.com/room-photo.jpg',
};
async function runServerChecks() {
  // 3a. Requested send, Jacksonville key -> 904, logged buyer-requested.
  captured.length = 0;
  let r = await blast._test.handle(postEvent({ action: 'send-requested', confirm: true, channel: 'sms', to: '904-707-5275', deal: DEAL_2224 }), deps);
  let j = JSON.parse(r.body);
  check('send-requested jacksonville: HTTP 200', r.statusCode, 200);
  check('send-requested: requestedSend true', j.requestedSend, true);
  check('send-requested: bulkSend false', j.bulkSend, false);
  check('send-requested: one send captured', captured.length, 1);
  check('send-requested: from is the 904', captured[0] && captured[0].from, '+19045611969');
  check('send-requested: to is the buyer', captured[0] && captured[0].to, '+19047075275');
  check('send-requested: body carries the room link', (captured[0] && captured[0].body || '').includes('room.html?token=6d040924'), true);
  check('send-requested: MMS photo attached', (captured[0] && captured[0].mediaUrls || []).length, 1);
  const runRec = [...storeData.values()].find((v) => v && v.kind === 'buyer-blast-requested');
  check('send-requested: run logged as buyer-requested', !!(runRec && runRec.requestedSend === true && runRec.bulkSend === false), true);
  check('send-requested: run note names the consent', (runRec && runRec.note || '').includes('BUYER-REQUESTED SEND'), true);
  check('send-requested: run id is bb-req-', (runRec && runRec.runId || '').startsWith('bb-req-'), true);

  // 3b. No room link -> 400, nothing sent.
  captured.length = 0;
  const noLink = Object.assign({}, DEAL_2224, { roomLink: '' });
  r = await blast._test.handle(postEvent({ action: 'send-requested', confirm: true, channel: 'sms', to: '904-707-5275', deal: noLink }), deps);
  check('send-requested without roomLink: HTTP 400', r.statusCode, 400);
  check('send-requested without roomLink: nothing captured', captured.length, 0);

  // 3c. Alabama requested send -> 205 buyer number.
  captured.length = 0;
  const alDeal = Object.assign({}, DEAL_2224, { address: '521 80th St', city: 'Birmingham', state: 'AL', zip: '35206', market: 'alabama' });
  r = await blast._test.handle(postEvent({ action: 'send-requested', confirm: true, channel: 'sms', to: '205-555-0100', deal: alDeal }), deps);
  j = JSON.parse(r.body);
  check('send-requested alabama: HTTP 200', r.statusCode, 200);
  check('send-requested alabama: from is the 205', captured[0] && captured[0].from, '+12058809829');

  // 3d. Existing test path unregressed: send-test florida + jacksonville.
  captured.length = 0;
  r = await blast._test.handle(postEvent({ action: 'send-test', confirm: true, channel: 'sms', testNumber: '904-707-5275', deal: Object.assign({}, DEAL_2224, { market: 'florida' }) }), deps);
  j = JSON.parse(r.body);
  check('send-test florida: HTTP 200', r.statusCode, 200);
  check('send-test florida: still testSend', j.testSend, true);
  check('send-test florida: from is the 904', captured[0] && captured[0].from, '+19045611969');
  captured.length = 0;
  r = await blast._test.handle(postEvent({ action: 'send-test', confirm: true, channel: 'sms', testNumber: '904-707-5275', deal: DEAL_2224 }), deps);
  check('send-test jacksonville (alias): HTTP 200', r.statusCode, 200);
  check('send-test jacksonville: from is the 904', captured[0] && captured[0].from, '+19045611969');
}

// ---- 4. Static checks on the pages ----
console.log('static wiring checks:');
const indexHtml = read('index.html');
const dialerHtml = read('dialer.html');
const buyerDetail = read('assets/buyer-detail.js');
const ccCallApi = read('netlify/functions/cc-call-api.js');
const blastSrc = read('netlify/functions/cc-buyer-blast.js');
has('index: Buyer Match card uses bmCallTextButtons', indexHtml, 'bmCallTextButtons(b, ph, i)');
has('index: profile uses bmCallTextButtons', indexHtml, 'bmCallTextButtons(b, p, i)');
has('index: composer overlay exists', indexHtml, 'id="bmTextOverlay"');
has('index: composer sends send-requested', indexHtml, "action: 'send-requested'");
has('index: Text handler exists', indexHtml, 'function bmTextBuyer(');
has('index: bmTextBuyer passes buyerState', indexHtml, "buyerState: b.state || ''");
has('index: composer falls back to state parsed from deal address', indexHtml, 'stateFromAddress(deal && deal.address)');
has('index: Master Buyers Text handler exists', indexHtml, 'function mbTextBuyer(');
has('index: composer resolves deal from blast history', indexHtml, 'bbLoadHistory()');
has('index: BB_MARKET_SENDERS has jacksonville 904', indexHtml, "jacksonville: '904-561-1969'");
lacks('index: card primary phone is no longer a bare tel: link', indexHtml, 'href="tel:+1${ph.phone');
lacks('index: profile phone is no longer a bare tel: Call link', indexHtml, 'style="text-decoration:none">📞 Call</a>');
has('index: Blast History Delete button', indexHtml, 'bbDeleteHistory(');
has('index: bbDeleteHistory confirms by name', indexHtml, 'Delete this Blast History entry?');
has('index: bbDeleteHistory removes only that entry', indexHtml, 'hist.splice(idx, 1)');
has('index: bbDeleteHistory un-stages a deleted approved blast', indexHtml, 'bbApprovedBlast.id === h.id');
has('dialer: Jacksonville market option', dialerHtml, '<option value="florida">Jacksonville</option>');
has('dialer: deep-link parser', dialerHtml, 'function parseDeepLink()');
has('dialer: deep-link apply', dialerHtml, 'function applyDeepLink()');
has('dialer: buyer-number allowlist', dialerHtml, 'BUYER_DEEP_LINK_NUMBERS');
has('dialer: deep-linked buyer number injected into Call-from', dialerHtml, '· Buyer number');
has('buyer-detail: phone row uses mbPhoneActions', buyerDetail, "kvRow('📞 Phone', mbPhoneActions(b, opts.dealContext || null))");
has('buyer-detail: Text calls mbTextBuyer', buyerDetail, 'mbTextBuyer(');
has('buyer-detail: O\'Brien escaping guard', buyerDetail, ".replace(/'/g, '%27')");
has('cc-call-api: buyer numbers accepted as caller-chosen from', ccCallApi, 'lib.BUYER_BLAST_SENDERS');
has('cc-buyer-blast: send-requested routed', blastSrc, "body.action === 'send-requested'");
has('cc-buyer-blast: requested run kind', blastSrc, "kind: 'buyer-blast-requested'");

runServerChecks().then(() => {
  console.log(`\n${pass} passed, ${fail} failed.`);
  process.exit(fail ? 1 : 0);
}).catch((e) => {
  console.error('REGRESSION CRASH: ' + (e && e.stack || e));
  process.exit(1);
});
