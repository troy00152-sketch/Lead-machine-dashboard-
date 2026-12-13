'use strict';
/* Dec 13, 2026 — CYNTHIA DICKSON (Carolina, 1314 S Creek Rd):
   08:54 AM ET inbound "Yes" -> Amber replied clean. 08:55 inbound
   "Why don't you call 7742006867" -> guard verdict silence-dnd /
   opt-out, thread DNC-sealed, no reply. Root cause: OPTOUT /
   HARD_OPTOUT pattern /\b(don'?t|do not|never)\b[^.]*\b(call|...)\b/
   read the SUGGESTION "why don't you call [number]" as the
   PROHIBITION "don't call". Fix: why-don't-you / why-not call|text
   suggestion clause stripped before opt-out patterns (clause stops
   at comma/semicolon; stop/never language inside it never strips;
   bare again/ever with no number stays conservative). Proceeds as
   callback-number request; sellerAsksCall counts it. True
   prohibitions seal exactly as before. No Sunday gate added. */
const assert = require('node:assert/strict');
const g = require('./bot/src/guards');
let n = 0;
const t = (name, fn) => { fn(); n++; console.log('ok -', name); };

const COLD = 'Hi Cynthia, Alex. I came across 1314 S Creek Rd and wanted to see if you would be open to a quick chat about it. Reply OUT to opt out.';
const histWith = (body) => [
  { direction: 'outbound', body: COLD },
  { direction: 'inbound', body: 'Yes' },
  { direction: 'outbound', body: "Thanks for getting back to me! What's got you thinking about moving on from the place?" },
  { direction: 'inbound', body },
];
const histWithout = () => [{ direction: 'outbound', body: COLD }];

const LIVE = [
  "Why don't you call 7742006867", // exact Cynthia wording
  'why dont you text 5551234567',
  "why don't you call me at 774-200-6867",
  "Why don't you call me?",
  'why do not you call me at (774) 200-6867',
  'why not call me at 7742006867',
  "why don't you message me at 7742006867",
  'Yes',
  "don't call me before eleven", // time window, pre-existing rule
  'call me at 7742006867',
];
for (const body of LIVE) {
  t(`stays live (history w/ trigger): ${JSON.stringify(body)}`, () => {
    assert.notEqual(g.classifyInbound(body, histWith(body)).verdict, 'silence-dnd');
    assert.equal(g.isOptOut(body), false, body);
    assert.equal(g.isHardOptOut(body), false, body);
  });
  t(`stays live (history w/o trigger): ${JSON.stringify(body)}`, () => {
    assert.notEqual(g.classifyInbound(body, histWithout()).verdict, 'silence-dnd');
  });
}
t('Cynthia exact phrase proceeds', () => {
  assert.equal(g.classifyInbound("Why don't you call 7742006867", histWith("Why don't you call 7742006867")).verdict, 'proceed');
});
t('callback suggestion counts as sellerAsksCall', () => {
  assert.equal(g.sellerAsksCall("Why don't you call 7742006867"), true);
  assert.equal(g.sellerAsksCall('why dont you text 5551234567'), true);
  assert.equal(g.sellerAsksCall("why don't you call me at 774-200-6867"), true);
  assert.equal(g.sellerAsksCall('call me at 7742006867'), true);
});

const SEAL = [
  "don't call me",
  'do not text this number',
  'never call again',
  "don't you call me again",
  'do not contact me',
  'never text me again',
  "don't message me",
  'stop texting me',
  // Suggestion clause must not launder trailing opt-out language:
  "why don't you call 7742006867, stop texting this number",
  "why don't you call me and never text again",
  "why don't you call me again", // bare again, no number: conservative seal
];
for (const body of SEAL) {
  t(`seals (history w/ trigger): ${JSON.stringify(body)}`, () => {
    assert.equal(g.classifyInbound(body, histWith(body)).verdict, 'silence-dnd', body);
    assert.equal(g.isOptOut(body), true, body);
    assert.equal(g.isHardOptOut(body), true, body);
  });
  t(`seals (history w/o trigger): ${JSON.stringify(body)}`, () => {
    assert.equal(g.classifyInbound(body, histWithout()).verdict, 'silence-dnd', body);
  });
}

console.log(`\n${n}/${n} callback-suggestion regression checks passed`);
