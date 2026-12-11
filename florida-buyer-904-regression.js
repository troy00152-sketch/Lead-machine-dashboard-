'use strict';
// Florida 904 buyer number Dec 11 2026: buyer-only sender, gate fix,
// jacksonville->florida, ARV "about", seller pool fail-closed.
process.env.DASHBOARD_PASSWORD = 'test-secret';
const assert = require('assert');
const telnyx = require('./netlify/functions/telnyx-lib.js');
const blast = require('./netlify/functions/cc-buyer-blast.js');
const T = blast._test;
let n = 0; const ok = (c, m) => { assert(c, m); n++; console.log('ok', n, m); };

const deal = { address:'2224 W 44th St', city:'Jacksonville', state:'FL', zip:'32209', beds:2, baths:1, sqft:888,
  price:52000, arv:114000, assignmentFee:12000, market:'jacksonville',
  notes:'Vacant. Built 1956. Roof about 3 years old, AC 3-4 years old. Kitchen fire damage - kitchen remodel + smoke remediation needed. Cash, as-is, under contract, licensed title company closing.' };

(async () => {
  ok(telnyx.BUYER_BLAST_SENDERS.florida === '+19045611969', '904 buyer sender wired');
  ok(telnyx.SENDER_POOLS.florida.length === 0, 'florida seller pool still empty');
  assert.throws(() => telnyx.pickSender('florida'), /No sender numbers/); n++; console.log('ok', n, 'florida seller pick fail-closed');
  ok(T.normalizeMarket('jacksonville') === 'florida' && T.normalizeMarket(' Florida ') === 'florida', 'market alias');
  ok(T.hasBuyerSender(telnyx, 'florida') === true, 'buyer-only market passes gate');
  ok(T.hasBuyerSender(telnyx, 'cleveland') === false, 'no-sender market still refused');
  ok(T.hasBuyerSender(telnyx, 'alabama') === true, 'existing market unchanged');
  const body = T.renderSmsBlast(deal);
  console.log(body);
  ok(body.includes('ARV about $114,000.'), 'ARV about in SMS');
  ok(!body.includes('12,000') && !body.includes('749') && !body.includes('40,000') && !body.includes('565-7810'), 'no fee/contract/phone rendered');
  ok(T.renderEmailBlast(deal, {}).text.includes('about $114,000'), 'ARV about in email');

  // Full handler, fake sender only — send-test as jacksonville
  const calls = [];
  const env = { mode:'test', mailgunKey:'', mailgunDomain:'x', mailgunBase:'x', telnyxKey:'fake', dailyCap:300, runCap:100 };
  const store = { get: async () => null, set: async () => {} };
  const ev = { httpMethod:'POST', headers:{ authorization:'Bearer test-secret' }, queryStringParameters:{},
    body: JSON.stringify({ action:'send-test', confirm:true, channel:'sms', testNumber:'2035657810', deal }) };
  const res = await T.handle(ev, { env, store, now: () => new Date('2026-12-11T19:00:00Z'),
    sendSms: async (o) => { calls.push(o); return { id:'fake1', from:o.from, status:'queued' }; } });
  ok(res.statusCode === 200, 'florida send-test 200: ' + res.body.slice(0,200));
  ok(calls.length === 1 && calls[0].from === '+19045611969' && calls[0].market === 'florida', 'sent from 904, market florida');
  ok(calls[0].body === body, 'handler body = render');

  // Cleveland still 503
  const ev2 = JSON.parse(JSON.stringify(ev)); const b2 = JSON.parse(ev.body); b2.deal = { ...deal, market:'cleveland' }; ev2.body = JSON.stringify(b2);
  const r2 = await T.handle(ev2, { env, store, sendSms: async () => { throw new Error('must not send'); } });
  ok(r2.statusCode === 503, 'cleveland test still 503');

  // Status includes florida
  const st = await T.handle({ httpMethod:'GET', headers:{ authorization:'Bearer test-secret' }, queryStringParameters:{ action:'status' } }, { env, store });
  ok(JSON.parse(st.body).marketsWithSenders.florida >= 1, 'status florida sender counted');
  console.log(`\n${n}/${n} passed`);
})().catch(e => { console.error(e); process.exit(1); });
