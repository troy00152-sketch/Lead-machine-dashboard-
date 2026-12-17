'use strict';
/* Dec 17, 2026 1:23-1:28 PM ET — PATRICK FLAHERTY (Indianapolis,
   6615 Townsend Way) bad booking. Seller never said selling; three
   times asked trim-work quote/price/charge. Amber twice said
   not-a-contractor, then pushed "if you were to move on... when
   ideally?"; Patrick "Yes, Saturday morning, 9am" meant a repair
   visit, then "meet you at property, do not call" / "Bring
   materials, I have paint already". Amber booked Sat Dec 19 9 AM
   seller call. Troy: those errors/mistakes not at all.
   Fix (guards.js + handler.js):
     1. contractor/service intent + no explicit selling intent =
        one polite not-contractor close max, seal DND + dnc, no
        times offer, no booking;
     2. booking requires explicit confirmed selling intent BEFORE
        any date/time books — affirmative + date/time alone never
        books (deterministic pick, prose claim, model book action);
     3. meet-at-property/do-not-call/bring-materials = in-person
        service confirmation: flag Troy + seal, no further texts,
        never a seller-call confirmation (bot never cancels). */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHandler } = require('./bot/src/handler');
const { loadConfig } = require('./bot/src/config');
const g = require('./bot/src/guards');
const b = require('./bot/src/booking');
require('./bot/src/prompt').loadKnowledge.cache({
  promptBody: 'test', kb: { faqs: [], objections: [] },
});

let n = 0;
const t = async (name, fn) => { await fn(); n++; console.log('ok -', name); };

const tz = 'America/New_York';
const nowDate = new Date('2026-12-17T18:23:00Z'); // Thu Dec 17, 1:23 PM ET
const slotISO = (d, h, mi = 0) =>
  new Date(b.zonedTimeToUtc(2026, 11, d, h, mi, tz)).toISOString();
const SAT9 = slotISO(19, 9);
const FREE = [slotISO(18, 9), slotISO(18, 11), SAT9, slotISO(19, 11)];

const COLD = {
  direction: 'outbound',
  body: 'Hi Patrick, Alex. I came across 6615 Townsend Way and wanted to see if you would be open to a quick chat about it? Reply OUT to opt out.',
};
const inbound = (body, id) => ({ direction: 'inbound', body, id });
const outbound = (body) => ({ direction: 'outbound', body });

async function run({ history, body, model, id = 'in9' }) {
  const sends = [];
  const books = [];
  const tags = [];
  let dnd = false;
  const config = loadConfig({
    HL_API_TOKEN: 'x', HL_LOCATION_ID: 'x',
    WEBHOOK_SHARED_SECRET: 's', HL_CALENDAR_ID: 'cal',
    BOT_PERSONA: 'amber',
  });
  const hl = {
    getContact: async () => ({
      id: 'c1', firstName: 'Patrick', name: 'Patrick Flaherty',
      phone: '+13175550100', address1: '6615 Townsend Way',
      city: 'Indianapolis', state: 'IN', postalCode: '46237', tags: [],
    }),
    findConversationId: async () => 'conv1',
    getMessages: async () => history,
    getPastAppointments: async () => [],
    getUpcomingAppointments: async () => [],
    getCalendarEvents: async () => [],
    getFreeSlots: async () => FREE,
    sendSms: async (o) => { sends.push(o.message); return { id: 'm' + sends.length }; },
    createAppointment: async (o) => { books.push(o); return { id: 'a1' }; },
    addTags: async (id2, t2) => { tags.push(...t2); },
    setDnd: async () => { dnd = true; },
  };
  const llm = { generate: async () => JSON.stringify(model || { action: 'reply', text: 'unused' }) };
  const h = createHandler({
    config, hl, llm, logger: { log: () => {} }, now: () => nowDate,
  });
  const res = await h({
    httpMethod: 'POST', headers: { 'x-bot-secret': 's' },
    body: JSON.stringify({
      contactId: 'c1', conversationId: 'conv1', messageId: id,
      body, type: 'SMS',
    }),
  });
  return { res: JSON.parse(res.body), sends, books, tags, dnd };
}

const PATRICK_HISTORY = [
  COLD,
  inbound('Can you give me a quote for the trim work?', 'in1'),
  outbound("We're not contractors, so we don't do repair work. Were you thinking about selling the place?"),
  inbound('How much do you charge for trim work?', 'in2'),
  outbound("We're not contractors. If you were to move on from the property, when ideally would that be?"),
  inbound('What would the price be for the trim work?', 'in3'),
  outbound('If you were to move on, when ideally?'),
];

(async () => {
  await t('Patrick exact: "Yes, Saturday morning, 9am" after trim quotes -> NO booking, NO send, sealed', async () => {
    const r = await run({
      history: [...PATRICK_HISTORY, inbound('Yes, Saturday morning, 9am', 'in9')],
      body: 'Yes, Saturday morning, 9am',
      model: { action: 'book', slotStart: SAT9, text: "You're all set for Saturday at 9:00 AM. Talk then!" },
    });
    assert.equal(r.books.length, 0, JSON.stringify(r));
    assert.equal(r.sends.length, 0, JSON.stringify(r.sends)); // close already sent twice
    assert.equal(r.dnd, true);
    assert.ok(r.tags.includes('contractor-service') && r.tags.includes('dnc'), JSON.stringify(r.tags));
    assert.equal(r.res.category, 'contractor-service');
  });

  await t('Patrick first ask: trim quote -> ONE not-contractor close, seal, no offer/book', async () => {
    const r = await run({
      history: [COLD, inbound('Can you give me a quote for the trim work?', 'in1')],
      body: 'Can you give me a quote for the trim work?', id: 'in1',
    });
    assert.equal(r.books.length, 0);
    assert.equal(r.sends.length, 1);
    assert.equal(r.sends[0], g.CONTRACTOR_CLOSE_TEXT);
    assert.ok(!/\b(saturday|monday|friday|9:00|work for you)\b/i.test(r.sends[0]), r.sends[0]);
    assert.equal(r.dnd, true);
    assert.ok(r.tags.includes('dnc'));
  });

  await t('after booking: "meet you at property, do not call" -> flag Troy + seal, no text, no new booking', async () => {
    const hist = [
      ...PATRICK_HISTORY,
      inbound('Yes, Saturday morning, 9am', 'in4'),
      outbound("You're all set for Saturday at 9:00 AM. Talk then!"),
      inbound('Just meet you at the property, do not call', 'in9'),
    ];
    const r = await run({ history: hist, body: 'Just meet you at the property, do not call' });
    assert.equal(r.books.length, 0);
    assert.equal(r.sends.length, 0, JSON.stringify(r.sends));
    assert.equal(r.dnd, true);
    assert.ok(r.tags.includes('appointment-reply'), JSON.stringify(r.tags));
  });

  await t('after booking: "Bring materials, I have paint already" -> flag + seal, no text', async () => {
    const hist = [
      ...PATRICK_HISTORY,
      inbound('Yes, Saturday morning, 9am', 'in4'),
      outbound("You're all set for Saturday at 9:00 AM. Talk then!"),
      inbound('Bring materials, I have paint already', 'in9'),
    ];
    const r = await run({ history: hist, body: 'Bring materials, I have paint already' });
    assert.equal(r.books.length, 0);
    assert.equal(r.sends.length, 0);
    assert.equal(r.dnd, true);
    assert.ok(r.tags.includes('appointment-reply'));
  });

  await t('affirmative + time alone (no selling intent, bot offered) never books', async () => {
    const hist = [
      COLD,
      outbound('Would Friday at 9:00 AM, Friday at 11:00 AM, or Saturday at 9:00 AM work for a quick chat?'),
      inbound('Yes, Saturday morning, 9am', 'in9'),
    ];
    const r = await run({
      history: hist, body: 'Yes, Saturday morning, 9am',
      model: { action: 'book', slotStart: SAT9, text: "You're all set for Saturday at 9:00 AM. Talk then!" },
    });
    assert.equal(r.books.length, 0, JSON.stringify(r));
    assert.ok(!r.sends.some((s) => /all set/i.test(s)), JSON.stringify(r.sends));
  });

  await t('positive control: explicit selling yes + picked Saturday 9am books', async () => {
    const hist = [
      COLD,
      inbound('Yes, I want to sell it. Call me', 'in1'),
      outbound('Would Friday at 9:00 AM, Friday at 11:00 AM, or Saturday at 9:00 AM work for a quick chat?'),
      inbound('Saturday at 9am', 'in9'),
    ];
    const r = await run({ history: hist, body: 'Saturday at 9am' });
    assert.equal(r.books.length, 1, JSON.stringify(r));
    assert.equal(r.books[0].startISO, SAT9);
    assert.ok(r.sends.some((s) => /all set for Saturday at 9:00 AM/i.test(s)), JSON.stringify(r.sends));
    assert.equal(r.dnd, false);
  });

  await t('positive control: yes to chat-about-it + picked time books', async () => {
    const hist = [
      COLD,
      inbound('Yes', 'in1'),
      outbound('Would Friday at 9:00 AM or Saturday at 9:00 AM work for a quick chat?'),
      inbound('Saturday 9am', 'in9'),
    ];
    const r = await run({ history: hist, body: 'Saturday 9am' });
    assert.equal(r.books.length, 1, JSON.stringify(r));
    assert.equal(r.books[0].startISO, SAT9);
  });

  await t('seller who wants to sell AND asks repair quote stays live (no seal)', async () => {
    const hist = [
      COLD,
      inbound('I want to sell it, but can you quote the trim work first?', 'in9'),
    ];
    const r = await run({
      history: hist, body: 'I want to sell it, but can you quote the trim work first?',
      model: { action: 'reply', text: 'Got it — what shape is the place in overall?' },
    });
    assert.equal(r.dnd, false, JSON.stringify(r));
    assert.ok(!r.tags.includes('dnc'));
    assert.equal(r.books.length, 0);
  });

  await t('unit: condition description is not contractor intent; request framing is', () => {
    assert.equal(g.isContractorServiceRequest('Needs a new roof, trim is rotting, kitchen is dated'), false);
    assert.equal(g.isContractorServiceRequest('The house needs repairs and paint'), false);
    assert.equal(g.isContractorServiceRequest('How much do you charge for trim work?'), true);
    assert.equal(g.isContractorServiceRequest('Can you fix the roof?'), true);
    assert.equal(g.isContractorServiceRequest('I need a contractor'), true);
    assert.equal(g.isContractorServiceRequest('Bring materials, I have paint already'), true);
  });

  await t('unit: selling intent — Patrick thread false, explicit sell true, yes+time alone false', () => {
    assert.equal(g.hasExplicitSellingIntent(PATRICK_HISTORY, 'Yes, Saturday morning, 9am'), false);
    assert.equal(g.hasExplicitSellingIntent([COLD], 'Yes, Saturday morning, 9am'), false);
    assert.equal(g.hasExplicitSellingIntent([COLD, inbound('I want to sell it', 'x')], 'Saturday 9am'), true);
    assert.equal(g.hasExplicitSellingIntent([COLD, inbound('Make me an offer', 'x')], 'Saturday 9am'), true);
    assert.equal(g.hasExplicitSellingIntent([COLD, inbound('Call me', 'x')], 'Saturday 9am'), true);
  });

  await t('handler wiring: contractor seal before booking paths; intent gate on all book paths', () => {
    const h = fs.readFileSync(path.join(__dirname, 'bot/src/handler.js'), 'utf8');
    assert.ok(h.indexOf('contractor-service from contact') < h.indexOf('await hl.createAppointment'));
    assert.ok((h.match(/selling-intent gate/g) || []).length >= 3);
    assert.ok(h.includes('CONTRACTOR_CLOSE_TEXT'));
  });

  console.log(`\n${n}/${n} contractor bad-booking regression tests passed`);
})().catch((e) => { console.error(e); process.exit(1); });
