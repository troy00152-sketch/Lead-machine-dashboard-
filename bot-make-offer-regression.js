'use strict';
/* Dec 10, 2026 — Suzanna Moore, Troy correction: seller giving HER
   number ("will 300k work?") is NOT make-offer. Make-offer only when
   they ask for OUR offer. Named-price = one ack+qualify+times reply,
   no LOI/priced path. Wrong turn was the second deflection reply. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const g = require('./bot/src/guards');
const wf = require('./bot/src/wordfilter');
let n = 0;
const t = (name, fn) => { fn(); n++; console.log('ok -', name); };

// Suzanna exact + variants: named-price ask, NOT make-offer
for (const s of ['No call will 300k work?', 'will 300k work', '300k work?',
  'can you do 250k', 'could you do $250,000?', 'would you pay 200k']) {
  t(`named-price not make-offer: ${s}`, () => {
    assert.equal(g.isPriceAsk(s), false);
    assert.equal(g.isNamedPriceAsk(s), true);
  });
}
// True make-offer phrasings still enter make-offer path
for (const s of ['Tell me the offer', 'make me an offer', "what's your offer",
  'how much would you pay', 'give me a number']) {
  t(`make-offer: ${s}`, () => {
    assert.equal(g.isPriceAsk(s), true);
    assert.equal(g.isNamedPriceAsk(s), false);
  });
}
// Named price alone is neither (Diane lesson)
for (const s of ['I want 300k', 'my price is $150k', "I'd take 180k"]) {
  t(`named-price statement neither: ${s}`, () => {
    assert.equal(g.isPriceAsk(s), false);
    assert.equal(g.isNamedPriceAsk(s), false);
  });
}
// Handler wiring: named-price branch acks+qualifies+times, reads no
// verified price / LOI, counts no strike.
t('handler named-price branch: ack+qualify+times, no LOI', () => {
  const h = fs.readFileSync('./bot/src/handler.js', 'utf8');
  const start = h.indexOf('8.655');
  const end = h.indexOf('8.66 — Nelson', start);
  assert.ok(start > 0 && end > start);
  const branch = h.slice(start, end);
  assert.match(branch, /isNamedPriceAsk\(inboundText\)/);
  assert.match(branch, /Got it on the/);
  assert.match(branch, /shape of the place/);
  assert.match(branch, /formatOfferQuestion/);
  assert.doesNotMatch(branch, /getVerifiedPrice|verifiedPrice|countPriceAsks|ai-hot-lead/);
  assert.match(branch, /outcome=named-price/);
});
// Suzanna deflection copy banned outbound (second-reply content)
t('deflection banned', () => {
  const hits = wf.scanOutbound("I can't say for sure without a quick call—my partner handles the numbers directly. If you ever change your mind, we're easy to reach.");
  assert.ok(hits.length >= 3, JSON.stringify(hits));
});
t('see-first stall banned', () => {
  assert.ok(wf.scanOutbound("I can't give a real number without seeing the place first.").length >= 1);
});
// Per-inbound second-reply guard present in cc-client final re-check
t('cc-client per-inbound re-check', () => {
  const c = fs.readFileSync('./netlify/functions/cc-client.js', 'utf8');
  assert.match(c, /per-inbound/);
});
console.log(`${n}/${n} passed`);
