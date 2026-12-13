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

// ---- Dec 12, 2026 dedicated make-me-an-offer flow (Troy) ----
// Exact trigger -> Gemini comps -> LOI SMS. No condition stall.
const ol = require('./bot/src/offer-loi');

for (const s of ['make me an offer', 'Make me an offer', 'make me and offer',
  'make an offer', 'send me an offer', 'give me an offer', 'tell me the offer',
  "what's your offer", 'what is your offer', 'make me an offer please',
  'ok make me an offer then']) {
  t(`make-offer trigger: ${s}`, () => assert.equal(ol.isMakeOfferAsk(s), true));
}
for (const s of ['will 300k work?', 'can you do 250k', 'I want 300k',
  'my price is $150k', 'how much would you pay', 'give me a number',
  'your offer is too low', 'I have an offer already', 'make me a sandwich']) {
  t(`no LOI trigger: ${s}`, () => assert.equal(ol.isMakeOfferAsk(s), false));
}

// LOI copy: every Troy term present, MAO/ARV absent, signed DPB only.
t('LOI sms terms', () => {
  const sms = ol.buildLoiSms({
    firstName: 'Aiman', address: '5611 Stantonsburg Rd, Farmville, NC 27828',
    amount: 70000, now: new Date('2026-12-12T20:00:00Z'), timeZone: 'America/New_York',
  });
  for (const bit of ['Letter of Intent — Direct Property Buyers',
    'Purchase price: $70,000 cash, as-is', 'Earnest money: $100',
    'Due diligence: 15 days', 'within 30 days after the Effective Date',
    'we pay the closing costs', 'clear title at closing',
    'possession at closing', 'expires tomorrow, Sun, Dec 13 at 11:59 PM',
    '— Direct Property Buyers', '5611 Stantonsburg Rd']) {
    assert.ok(sms.includes(bit), bit);
  }
  assert.doesNotMatch(sms, /MAO|ARV|repairs figure|condition of|shape of the place|see the house|without seeing/i);
});

// Counter only within MAO.
t('counter accept at/below MAO', () => {
  assert.deepEqual(ol.counterDecision({ ask: 80000, mao: 100000, lao: 70000 }), { action: 'accept', amount: 80000 });
  assert.deepEqual(ol.counterDecision({ ask: 100000, mao: 100000, lao: 70000 }), { action: 'accept', amount: 100000 });
});
t('counter above MAO capped at MAO', () => {
  const d = ol.counterDecision({ ask: 140000, mao: 100000, lao: 70000 });
  assert.equal(d.action, 'counter');
  assert.ok(d.amount <= 100000, String(d.amount));
  assert.equal(ol.counterDecision({ ask: 90000, mao: null, lao: 70000 }), null);
});
t('parseNamedAsk shapes', () => {
  assert.equal(ol.parseNamedAsk('I need 80k'), 80000);
  assert.equal(ol.parseNamedAsk('can you do $85,000?'), 85000);
  assert.equal(ol.parseNamedAsk('built in 1998, 1200 sqft'), null);
});

// cc-offer-loi: Gemini comps + listing parallel, listed = PASS.
const { buildOfferLoi } = require('./netlify/functions/cc-offer-loi');
const geminiFake = (listing) => async (event) => {
  const b = JSON.parse(event.body);
  if (b.mode === 'listing') {
    return { statusCode: 200, body: JSON.stringify({ status: 'ok', listing }) };
  }
  assert.equal(b.repairs, 30000);
  assert.ok(b.budgetMs >= 5000 && b.budgetMs <= 20000);
  return { statusCode: 200, body: JSON.stringify({
    status: 'ok', mode: 'grounding', arv: 155000, mao: 100000, lao: 70000,
    repairs: 30000, isLot: false, confidence: 'low',
    listing: { status: 'not-found', listed: false },
  }) };
};

// Handler integration: real handler, fake hl/llm/offerLoi.
const { createHandler } = require('./bot/src/handler');
const { loadConfig } = require('./bot/src/config');
function fakeRun({ body, history = [], numbers, contact = {} }) {
  const sends = []; const stamps = []; const tags = []; const dnds = [];
  const config = loadConfig({ WEBHOOK_SHARED_SECRET: 's3cret', HL_CALENDAR_ID: 'cal1' });
  const hl = {
    getContact: async () => ({
      id: '12525550100', phone: '+12525550100', name: 'Aiman Elkassabany',
      firstName: 'Aiman', address1: '5611 Stantonsburg Rd', city: 'Farmville',
      state: 'NC', postalCode: '27828', tags: [], dnd: false, customFields: [],
      ...contact,
    }),
    findConversationId: async () => '12525550100',
    getMessages: async () => history,
    getPastAppointments: async () => [],
    getUpcomingAppointments: async () => [],
    getFreeSlots: async () => [],
    getCalendarEvents: async () => [],
    sendSms: async (o) => { sends.push(o); return { id: 'm' + sends.length }; },
    addTags: async (id, t2) => { tags.push(...t2); },
    setDnd: async (id) => { dnds.push(id); },
    stampPricing: async (id, p) => { stamps.push(p); },
  };
  const handler = createHandler({
    config, hl,
    llm: { generate: async () => { throw new Error('llm must not run on LOI path'); } },
    logger: { log: () => {} },
    now: () => new Date('2026-12-12T20:00:00Z'), // Sat 3 PM ET, in hours
    offerLoi: { getOfferNumbers: async () => numbers },
    recordOffer: async (r) => { stamps.push({ offer: r }); },
  });
  return handler({
    headers: { 'x-bot-secret': 's3cret' },
    body: JSON.stringify({ contactId: '12525550100', conversationId: '12525550100', messageId: 'in-' + Math.random(), body, type: 'SMS' }),
  }).then((res) => ({ res, sends, stamps, tags, dnds, outcome: JSON.parse(res.body).outcome }));
}
const OK_NUMBERS = { ok: true, source: 'gemini', arv: 155000, mao: 100000, lao: 70000, repairs: 30000, isLot: false, confidence: 'low', listing: { status: 'not-found', listed: false } };

(async () => {
  const at = async (name, fn) => { await fn(); n++; console.log('ok -', name); };

  await at('cc-offer-loi gemini numbers', async () => {
    const o = buildOfferLoi(() => {}, null, { geminiHandler: geminiFake({ status: 'not-found', listed: false }) });
    const r = await o.getOfferNumbers('5611 Stantonsburg Rd, Farmville, NC 27828');
    assert.equal(r.ok, true); assert.equal(r.lao, 70000); assert.equal(r.source, 'gemini');
  });
  await at('cc-offer-loi listed = PASS no numbers', async () => {
    const o = buildOfferLoi(() => {}, null, { geminiHandler: geminiFake({ status: 'listed', listed: true, label: 'LISTED — PASS' }) });
    const r = await o.getOfferNumbers('5611 Stantonsburg Rd, Farmville, NC 27828');
    assert.equal(r.ok, false); assert.equal(r.code, 'listed');
  });
  await at('handler: make me an offer -> one LOI sms', async () => {
    const r = await fakeRun({ body: 'make me an offer', numbers: OK_NUMBERS });
    assert.equal(r.outcome, 'make-offer-loi');
    assert.equal(r.sends.length, 1);
    assert.match(r.sends[0].message, /Letter of Intent — Direct Property Buyers/);
    assert.match(r.sends[0].message, /Purchase price: \$70,000/);
    assert.ok(r.tags.includes('loi-sent'));
    assert.ok(r.stamps.some((x) => x.mao === 100000 && x.lao === 70000));
  });
  await at('handler: listed -> silence, no LOI', async () => {
    const r = await fakeRun({ body: 'make me an offer', numbers: { ok: false, code: 'listed', listing: { status: 'listed', listed: true } } });
    assert.equal(r.sends.length, 0);
    assert.equal(r.dnds.length, 1);
  });
  await at('handler: repeat ask -> pointer, no duplicate LOI', async () => {
    const loi = ol.buildLoiSms({ firstName: 'Aiman', address: '5611 Stantonsburg Rd', amount: 70000, now: new Date('2026-12-12T20:00:00Z') });
    const r = await fakeRun({ body: 'make me an offer', numbers: OK_NUMBERS, history: [{ direction: 'outbound', body: loi, status: 'delivered' }] });
    assert.equal(r.outcome, 'make-offer-loi-pointer');
    assert.equal(r.sends.length, 1);
    assert.doesNotMatch(r.sends[0].message, /Purchase price:/);
  });
  await at('handler: counter within MAO accepted', async () => {
    const loi = ol.buildLoiSms({ firstName: 'Aiman', address: '5611 Stantonsburg Rd', amount: 70000, now: new Date('2026-12-12T20:00:00Z') });
    const cfg = loadConfig({});
    const r = await fakeRun({
      body: 'I need 80k', numbers: OK_NUMBERS,
      history: [{ direction: 'outbound', body: loi, status: 'delivered' }],
      contact: { customFields: [{ id: cfg.maoFieldId, value: '100000' }, { id: cfg.laoFieldId, value: '70000' }] },
    });
    assert.equal(r.outcome, 'loi-counter');
    assert.match(r.sends[0].message, /\$80,000/);
  });
  await at('handler: counter above MAO never exceeds MAO', async () => {
    const loi = ol.buildLoiSms({ firstName: 'Aiman', address: '5611 Stantonsburg Rd', amount: 70000, now: new Date('2026-12-12T20:00:00Z') });
    const cfg = loadConfig({});
    const r = await fakeRun({
      body: 'can you do $140,000?', numbers: OK_NUMBERS,
      history: [{ direction: 'outbound', body: loi, status: 'delivered' }],
      contact: { customFields: [{ id: cfg.maoFieldId, value: '100000' }, { id: cfg.laoFieldId, value: '70000' }] },
    });
    assert.equal(r.outcome, 'loi-counter');
    const amt = Number(r.sends[0].message.match(/\$([\d,]+)/)[1].replace(/,/g, ''));
    assert.ok(amt <= 100000, String(amt));
  });
  await at('handler: named ask alone never LOIs', async () => {
    const r = await fakeRun({ body: 'will 300k work?', numbers: OK_NUMBERS });
    assert.equal(r.outcome, 'named-price');
    assert.doesNotMatch(r.sends[0].message, /Letter of Intent/);
  });
  await at('handler: comps down -> ack+qualify, no invented number', async () => {
    const r = await fakeRun({ body: 'make me an offer', numbers: { ok: false, code: 'comps_unavailable' } });
    assert.equal(r.outcome, 'make-offer');
    assert.doesNotMatch(r.sends[0].message, /\$[\d,]+|Letter of Intent/);
  });

  console.log(`${n}/${n} passed`);
})().catch((e) => { console.error(e); process.exit(1); });
