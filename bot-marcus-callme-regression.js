'use strict';
/* Dec 12, 2026 4:00 PM ET — MARCUS RICKS (Birmingham) recurrence.
   Seller: "Call me". Bot offered "Would Monday at 8:00 AM Central,
   10:00 AM Central, or 1:00 PM Central work for a quick chat?" then
   SAME MINUTE confirmed "You're all set for Monday at 10:00 AM
   Central. Talk then!" — no seller pick in between (5-message
   thread, reaction only after). Same failure as Aiman "You can
   call" -> 3:30, after the sellerChoseSlot gate (7774b07) landed.
   Root cause class: the gate covered only the model book action +
   prose claim. The deterministic pick path was ungated and lacked
   the per-inbound send-once check; no final invariant stopped a
   confirmation text without a booking in the same invocation.
   Fix (seller-pick-gate v2, handler.js):
     1. deterministic pickSlot gated by sellerChoseSlot;
     2. per-inbound reply-already-sent check before pick booking;
     3. confirmation invariant at send: booking claim + no booking
        created this run = offer of times, never a confirmation.
   Legit picks must still book: named time, bare shorthand,
   which-day clarification answer. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHandler } = require('./bot/src/handler');
const { loadConfig } = require('./bot/src/config');
const b = require('./bot/src/booking');
require('./bot/src/prompt').loadKnowledge.cache({
  promptBody: 'test', kb: { faqs: [], objections: [] },
});

let n = 0;
const t = async (name, fn) => { await fn(); n++; console.log('ok -', name); };

const tz = 'America/Chicago';
const nowDate = new Date('2026-12-12T21:00:00Z'); // Sat 4 PM ET
const slotISO = (d, h, mi = 0) =>
  new Date(b.zonedTimeToUtc(2026, 11, d, h, mi, tz)).toISOString();
const FREE = [slotISO(14, 8), slotISO(14, 10), slotISO(14, 13), slotISO(15, 9)];
const MON10 = FREE[1];

const COLD = {
  direction: 'outbound',
  body: 'Hi Marcus, Riley. I came across 756 Test St and wanted to see if you would be open to a quick chat about it? Reply OUT to opt out.',
};
const OFFER = {
  direction: 'outbound',
  body: 'Would Monday at 8:00 AM Central, 10:00 AM Central, or 1:00 PM Central work for a quick chat?',
  replyTo: 'in1',
};
const inbound = (body, id = 'in1') => ({
  direction: 'inbound', body, id, to: '+12059279237',
});

async function run({ history, body, model, id = 'in1' }) {
  const sends = [];
  const books = [];
  const config = loadConfig({
    HL_API_TOKEN: 'x', HL_LOCATION_ID: 'x',
    WEBHOOK_SHARED_SECRET: 's', HL_CALENDAR_ID: 'cal',
    BOT_PERSONA: 'amber',
  });
  config.centralMarketNumbers.add('2059279237');
  const hl = {
    getContact: async () => ({
      id: 'c1', firstName: 'Marcus', name: 'Marcus Ricks',
      phone: '+12055550100', address1: '756 Test St',
      city: 'Birmingham', state: 'AL', postalCode: '35212', tags: [],
    }),
    findConversationId: async () => 'conv1',
    getMessages: async () => history,
    getPastAppointments: async () => [],
    getUpcomingAppointments: async () => [],
    getCalendarEvents: async () => [],
    getFreeSlots: async () => FREE,
    sendSms: async (o) => { sends.push(o.message); return { id: 'm' + sends.length }; },
    createAppointment: async (o) => { books.push(o); return { id: 'a1' }; },
    addTags: async () => {}, setDnd: async () => {},
  };
  const llm = { generate: async () => JSON.stringify(model) };
  const h = createHandler({
    config, hl, llm, logger: { log: () => {} }, now: () => nowDate,
  });
  const res = await h({
    httpMethod: 'POST', headers: { 'x-bot-secret': 's' },
    body: JSON.stringify({
      contactId: 'c1', conversationId: 'conv1', messageId: id,
      body, type: 'SMS', toNumber: '+12059279237',
    }),
  });
  return { res: JSON.parse(res.body), sends, books };
}

const BOOK10 = {
  action: 'book', slotStart: MON10,
  text: "You're all set for Monday at 10:00 AM Central. Talk then!",
};

(async () => {
  await t('Marcus exact: "Call me" + model book Mon 10 -> offer, no booking, no confirmation', async () => {
    const r = await run({ history: [COLD, inbound('Call me')], body: 'Call me', model: BOOK10 });
    assert.equal(r.books.length, 0);
    assert.equal(r.sends.length, 1);
    assert.ok(!/all set/i.test(r.sends[0]), r.sends[0]);
    assert.ok(/Monday/.test(r.sends[0]) && /\?/.test(r.sends[0]), r.sends[0]);
  });

  await t('Marcus second evaluation: offer already sent for this inbound -> suppressed, no booking on top', async () => {
    const r = await run({
      history: [COLD, inbound('Call me'), OFFER], body: 'Call me', model: BOOK10,
    });
    assert.equal(r.books.length, 0);
    assert.equal(r.sends.length, 0);
  });

  await t('Marcus prose claim: reply action claiming Mon 10 -> offer, no booking', async () => {
    const r = await run({
      history: [COLD, inbound('Call me')], body: 'Call me',
      model: { action: 'reply', text: "You're all set for Monday at 10:00 AM Central. Talk then!" },
    });
    assert.equal(r.books.length, 0);
    assert.ok(!r.sends.some((s) => /all set/i.test(s)), JSON.stringify(r.sends));
  });

  await t('"You can call" (Aiman shape) + model book -> no booking', async () => {
    const r = await run({ history: [COLD, inbound('You can call')], body: 'You can call', model: BOOK10 });
    assert.equal(r.books.length, 0);
    assert.ok(!r.sends.some((s) => /all set/i.test(s)));
  });

  await t('legit pick: "10:00 AM" after the offer books Mon 10 + confirms', async () => {
    const offer2 = { ...OFFER, replyTo: 'in0' };
    const r = await run({
      history: [COLD, inbound('Call me', 'in0'), offer2, inbound('10:00 AM', 'in2')],
      body: '10:00 AM', id: 'in2',
      model: { action: 'reply', text: 'unused' },
    });
    assert.equal(r.books.length, 1);
    assert.equal(r.books[0].startISO, MON10);
    assert.ok(r.sends.some((s) => /all set for Monday at 10:00 AM/i.test(s)), JSON.stringify(r.sends));
  });

  await t('legit pick: bare "10" after the offer books Mon 10', async () => {
    const offer2 = { ...OFFER, replyTo: 'in0' };
    const r = await run({
      history: [COLD, inbound('Call me', 'in0'), offer2, inbound('10', 'in2')],
      body: '10', id: 'in2',
      model: { action: 'reply', text: 'unused' },
    });
    assert.equal(r.books.length, 1, JSON.stringify(r));
    assert.equal(r.books[0].startISO, MON10);
  });

  await t('sellerChoseSlot unit: "Call me" chose nothing, any history shape', () => {
    const slot = { startISO: MON10, endISO: slotISO(14, 10, 30), label: 'Monday at 10:00 AM Central' };
    for (const h of [
      [COLD, inbound('Call me')],
      [COLD, inbound('Call me'), OFFER],
      [OFFER, inbound('Call me')],
    ]) assert.equal(b.sellerChoseSlot('Call me', h, slot, nowDate, tz), false);
  });

  await t('handler wiring: deterministic gate + per-inbound + invariant present, gate before pick create', () => {
    const h = fs.readFileSync(path.join(__dirname, 'bot/src/handler.js'), 'utf8');
    assert.ok(h.includes('deterministic pick blocked'));
    assert.ok(h.includes('seller-pick-gate v2'));
    assert.ok(h.includes('confirmation invariant'));
    assert.ok(h.indexOf('deterministic pick blocked') < h.indexOf('await hl.createAppointment'));
    assert.ok(h.indexOf('confirmation invariant') > h.lastIndexOf('await hl.createAppointment'));
  });

  console.log(`\n${n}/${n} Marcus call-me seller-pick-gate v2 regression tests passed`);
})().catch((e) => { console.error(e); process.exit(1); });
