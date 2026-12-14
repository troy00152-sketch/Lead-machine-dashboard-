// Dec 12, 2026 — Buyer Match Text composer: room found by street-core
// match, assignment fee never gates a one-to-one buyer text.
const fs = require('fs');
const blast = require('./netlify/functions/cc-buyer-blast.js')._test;
let pass = 0, fail = 0;
const ok = (c, n) => { c ? pass++ : (fail++, console.log('FAIL', n)); };

// extract bmStreetKey/bmAddrMatch from index.html and run them
const html = fs.readFileSync(__dirname + '/index.html', 'utf8');
const seg = html.slice(html.indexOf('function bmNormAddr'), html.indexOf('/* Deal for the composer'));
eval(seg);
ok(bmAddrMatch('2224 w 44th st Jacksonville fl 32209', '2224 W 44th St, Jacksonville, FL 32209'), 'lowercase full-line vs room title');
ok(bmAddrMatch('2224 W 44th Street', '2224 w 44th st Jacksonville fl 32209'), 'street suffix fold');
ok(!bmAddrMatch('2225 W 44th St', '2224 W 44th St'), 'different house no match');
ok(!bmAddrMatch('2224 E 44th St', '2224 W 44th St'), 'direction matters');

// fee-optional render: full deal text, link, repairs, no fee
const deal = { address: '2224 W 44th St', city: 'Jacksonville', state: 'FL', zip: '32209', price: 52900, arv: 115000, repairs: 23000, roomLink: 'https://leadmachineapp.com/room.html?token=abc' };
const msg = blast.renderSmsBlast(deal, { feeOptional: true });
ok(msg.includes('$52,900') && msg.includes('ARV $115,000') && msg.includes('Est. repairs $23,000'), 'numbers in text: ' + msg);
ok(msg.includes('room.html?token=abc'), 'photo link in text');
ok(!/assignment|fee/i.test(msg), 'no fee in buyer text');
let threw = false;
try { blast.renderSmsBlast(deal); } catch (e) { threw = /assignmentFee/.test(e.message); }
ok(threw, 'blast path still fee-gated');
const dup = blast.renderSmsBlast({ ...deal, address: '2224 w 44th st Jacksonville fl 32209' }, { feeOptional: true });
ok((dup.match(/Jacksonville/gi) || []).length === 1, 'no duplicated city: ' + dup);

// client gates removed / room fetch wired
ok(!html.includes('Assignment fee is missing on this deal'), 'fee warning gone from composer');
ok(html.includes('bmFetchRoomForSubject'), 'room lookup wired');
ok(html.includes('var canSend = !!(from && deal && linkOk && dncStatus !== true)'), 'canSend has no fee gate (DNC gate only, Dec 14)');

// Dec 12 stale-prefill: optional line starts EMPTY, never from deal
// notes; preview shows exactly ONE repairs figure (the room's $23,000).
ok(html.includes('id="bmTextNote"') && /id="bmTextNote"[^>]*value=""/.test(html), 'optional line empty');
ok(!html.includes('esc(deal && deal.notes'), 'no deal.notes prefill wiring');
const bbSeg = html.slice(html.indexOf('function bbMoney'), html.indexOf('\n', html.indexOf('function bbMoney')));
const pvSeg = html.slice(html.indexOf('function bmPreviewMessage'), html.indexOf('function bmRenderTextPreview'));
eval(bbSeg); eval(pvSeg);
const stale = { ...deal, notes: 'Est. Repairs $17,000' };
const pv = bmPreviewMessage(stale, deal.roomLink, '');
ok((pv.match(/repairs \$/gi) || []).length === 1 && pv.includes('Est. repairs $23,000') && !pv.includes('17,000'), 'single repairs figure, no stale note: ' + pv);
const pvTyped = bmPreviewMessage(stale, deal.roomLink, 'Great talking');
ok(pvTyped.includes('Great talking') && !pvTyped.includes('17,000'), 'typed line renders, stale note does not');

console.log(`${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
