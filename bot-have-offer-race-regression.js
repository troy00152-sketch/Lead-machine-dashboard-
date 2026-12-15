'use strict';
/* Dec 14, 2026 — STEPHANIE CROCKETT (Birmingham, 521 80th St S).
   8:19 PM ET Troy manually texted the seller-photo link. 8:23 PM ET
   two inbounds landed back-to-back: "I dont have pictures" then
   "I have an offer for 12k". Amber replied the same minute offering
   Tuesday call times. Root cause: the have-offer guard pattern
   itself matched, but the reply was generated off the FIRST inbound
   while the have-offer inbound arrived during generation, and the
   send-time gate in CcClient.sendSms only re-checked for a BARE
   opt-out newer than the answered inbound — have-offer (and every
   other seal category) was never re-checked at send time, and the
   concurrent seal had not landed yet.
   Fix: (1) broaden have-offer phrasing in guards; (2) send-time gate
   classifies EVERY inbound newer than the one being answered and
   suppresses on any seal verdict (+ $500K absurd ask), re-run again
   immediately before the carrier send. Silence + seal, never times. */
const assert = require('node:assert/strict');
const g = require('./bot/src/guards');
const { CcClient } = require('./netlify/functions/cc-client');

let n = 0;
const t = (name, fn) => { fn(); n++; console.log('ok -', name); };
const ta = async (name, fn) => { await fn(); n++; console.log('ok -', name); };

// ---- 1. have-offer phrasing seals ----
const SEAL = [
  'I have an offer for 12k', // exact Stephanie inbound
  'I have an offer',
  'we have an offer',
  'I already have an offer',
  'have an offer',
  'got an offer for 12k',
  'I got an offer',
  "I've got an offer",
  'we got another offer',
  'I have a offer for 12,000',
  'accepted an offer',
  'I accepted an offer for 12k',
  'we accepted the offer',
  'under contract',
  'we are under contract',
  "we're taking an offer",
  'someone offered me 12k',
  'another buyer offered 12k',
  'I have a buyer already',
];
for (const body of SEAL) {
  t(`have-offer seals: ${JSON.stringify(body)}`, () => {
    assert.equal(g.classifyInbound(body, []).verdict, 'silence-dnd', body);
  });
}

// ---- 2. live exemptions stay live ----
const LIVE = [
  'make me an offer',
  'what is your offer',
  'do you have an offer for me',
  'I dont have pictures',
  "why don't you call 7742006867", // Cynthia Dickson callback request
  'call me',
  '3:30 works',
  "I haven't accepted an offer yet",
  'no offer yet, still looking',
];
for (const body of LIVE) {
  t(`stays live: ${JSON.stringify(body)}`, () => {
    assert.equal(g.classifyInbound(body, []).verdict, 'proceed', body);
  });
}
t('plain No answering a live question stays live', () => {
  const hist = [
    { direction: 'outbound', body: 'Hi, Alex. I came across 521 80th St and wanted to see if you would be open to a quick chat about it.' },
    { direction: 'inbound', body: 'maybe, depends on price' },
    { direction: 'outbound', body: 'Is the house vacant right now?' },
  ];
  assert.equal(g.classifyInbound('No', hist).verdict, 'proceed');
});
t('$500K ask is absurd-price seal family', () => {
  assert.equal(g.isAbsurdPrice('$500,000 and it is yours'), true);
});
t('stop-sign seals', () => {
  assert.equal(g.classifyInbound('🛑', []).verdict, 'silence-dnd');
});

// ---- 3. send-time race: queued reply + newer have-offer inbound ----
function memStore(seed) {
  const data = new Map(Object.entries(seed || {}));
  return {
    async get(key) {
      const v = data.get(key);
      return v == null ? null : JSON.parse(JSON.stringify(v));
    },
    async set(key, value) { data.set(key, JSON.parse(value)); },
    _data: data,
  };
}
const KEY = '16626489193';
function threadWith(messages) {
  return {
    key: KEY, phone: '+16626489193', name: 'STEPHANIE CROCKETT',
    market: 'alabama', messages, botLog: [], unread: 0,
  };
}
const IN1 = { id: 'in1', dir: 'in', body: 'I dont have pictures', at: 1000, from: '+16626489193', to: '+12059739511' };
const IN2 = { id: 'in2', dir: 'in', body: 'I have an offer for 12k', at: 2000, from: '+16626489193', to: '+12059739511' };
const TIMES_REPLY = 'No worries at all. My partner can talk through everything on a quick call — what day and time works best for you?';

async function runSend(messages, replyTo, body) {
  const conv = memStore({ [KEY]: threadWith(messages), index: { updatedAt: 0, threads: {} } });
  const enroll = memStore({ [KEY]: { key: KEY, phone: '+16626489193', market: 'alabama' } });
  let carrierCalls = 0;
  const client = new CcClient({
    conversations: conv, enrollments: enroll,
    sendSms: async () => { carrierCalls++; return { id: 'telnyx-1', from: '+12059739511' }; },
  });
  const res = await client.sendSms({
    contactId: KEY, message: body || TIMES_REPLY, replyTo,
    fromNumber: '+12059739511',
  });
  return { res, carrierCalls, conv };
}

(async () => {
  await ta('RACE exact Stephanie: reply to in1 suppressed by newer have-offer in2', async () => {
    const { res, carrierCalls } = await runSend([IN1, IN2], 'in1');
    assert.equal(carrierCalls, 0, 'carrier must never be called');
    assert.equal(res.suppressed, true);
  });
  await ta('RACE variants: newer under-contract suppresses', async () => {
    const in2 = { ...IN2, body: 'we are under contract now' };
    const { res, carrierCalls } = await runSend([IN1, in2], 'in1');
    assert.equal(carrierCalls, 0);
    assert.equal(res.suppressed, true);
  });
  await ta('RACE: newer $500K ask suppresses', async () => {
    const in2 = { ...IN2, body: '$500,000 and it is yours' };
    const { carrierCalls } = await runSend([IN1, in2], 'in1');
    assert.equal(carrierCalls, 0);
  });
  await ta('RACE: newer stop-sign suppresses', async () => {
    const in2 = { ...IN2, body: '🛑' };
    const { carrierCalls } = await runSend([IN1, in2], 'in1');
    assert.equal(carrierCalls, 0);
  });
  await ta('normal booking flow still sends (call-me gets times)', async () => {
    const in1 = { ...IN1, body: 'call me' };
    const { res, carrierCalls } = await runSend([in1], 'in1');
    assert.equal(carrierCalls, 1);
    assert.equal(res.id, 'telnyx-1');
  });
  await ta('newer normal inbound does not suppress', async () => {
    const in2 = { ...IN2, body: 'the kitchen needs work too' };
    const { carrierCalls } = await runSend([IN1, in2], 'in1');
    assert.equal(carrierCalls, 1);
  });
  await ta('newer callback request does not suppress', async () => {
    const in2 = { ...IN2, body: "why don't you call 7742006867" };
    const { carrierCalls } = await runSend([IN1, in2], 'in1');
    assert.equal(carrierCalls, 1);
  });
  await ta('condolence answering the deceased inbound itself still sends', async () => {
    const in1 = { ...IN1, body: 'my mother has passed away' };
    const { carrierCalls } = await runSend([in1], 'in1', g.CONDOLENCE_TEXT);
    assert.equal(carrierCalls, 1);
  });
  console.log(`\n${n} passed, 0 failed`);
})().catch((e) => { console.error('FAIL:', e.message); process.exit(1); });
