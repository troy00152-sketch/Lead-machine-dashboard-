// Bot-core port end-to-end tests (ONE BUILD, task item 1 + 8):
// the REAL vendored bot brain (dashboard-src/bot/src/handler.js,
// verbatim from custom-bot) running through cc-bot-runner -> cc-client
// against the standalone stores only. Stub LLM + stub Telnyx send —
// nothing is sent, HighLevel is never touched.
// Run: node ~/workspace/standalone-build/tests/cc-botport-test.js
'use strict';

const assert = require('assert');
const path = require('path');

// Knowledge loading resolves <cwd>/knowledge — run from dashboard-src,
// exactly like the deployed bundle's task-root candidate.
const SRC = path.join(__dirname, '..', '..', 'dashboard-src');
process.chdir(SRC);

process.env.CC_BOT_SECRET = 'botport-test-secret';
process.env.LLM_API_KEY = 'botport-test-key';
delete process.env.BOT_PERSONA; // runner defaults to amber (the live twin)
delete process.env.CC_BOT_WEBHOOK_URL;
delete process.env.CC_BOT_LOCAL;

const FN = path.join(SRC, 'netlify', 'functions');
const runner = require(path.join(FN, 'cc-bot-runner.js'));
const botHook = require(path.join(FN, 'cc-bot-hook.js'));
const apptsMod = require(path.join(FN, 'cc-appointments.js'));
const slots = require(path.join(FN, 'cc-slots.js'));

let passed = 0;
function check(name, fn) {
  return Promise.resolve()
    .then(fn)
    .then(() => {
      passed += 1;
      console.log('  ok -', name);
    })
    .catch((e) => {
      console.error('FAIL -', name);
      console.error(e);
      process.exitCode = 1;
      throw e;
    });
}

function memStore() {
  const data = new Map();
  return {
    async get(key, opts) {
      const v = data.get(key);
      if (v == null) return null;
      return opts && opts.type === 'json' ? JSON.parse(v) : v;
    },
    async set(key, value) {
      data.set(key, String(value));
    },
    async delete(key) {
      data.delete(key);
    },
    _data: data,
  };
}

// Tuesday Nov 17, 2026, 15:00 ET — inside the 8 AM–9 PM ET bot hours.
const NOW = new Date('2026-11-17T20:00:00Z');

let stores;
let sends;
let llmReply;
let llmCalls;
let llmReplyFn;
let llmSystems;

function setup() {
  stores = {
    conversations: memStore(),
    enrollments: memStore(),
    opportunities: memStore(),
    appointments: memStore(),
  };
  sends = [];
  llmReply = '{"text":"Thanks for getting back to me."}';
  llmCalls = 0;
  llmReplyFn = null;
  llmSystems = [];
  runner._test.reset();
  runner._test.setOverrides({
    stores,
    sendSms: async (opts) => {
      sends.push(opts);
      return { id: 'telnyx-test-' + sends.length, from: opts.from || '+13175550101', to: opts.to, status: 'queued' };
    },
    llm: {
      generate: async (args) => {
        llmCalls += 1;
        if (args && args.system) llmSystems.push(args.system);
        return typeof llmReplyFn === 'function' ? llmReplyFn(llmCalls) : llmReply;
      },
    },
    now: () => new Date(NOW.getTime()),
    secret: process.env.CC_BOT_SECRET,
  });
}

async function seedEnrollment(key, rec) {
  await stores.enrollments.set(key, JSON.stringify(rec));
}
async function seedThread(key, messages, market) {
  const thread = {
    key,
    phone: '+' + key,
    name: 'Test Seller',
    market: market || 'indianapolis',
    unread: 1,
    updatedAt: Date.now(),
    messages,
    botLog: [],
  };
  await stores.conversations.set(key, JSON.stringify(thread));
  await stores.conversations.set('index', JSON.stringify({ updatedAt: Date.now(), threads: { [key]: { phone: thread.phone, name: thread.name, market: thread.market, preview: '', lastAt: Date.now(), lastDir: 'in', unread: 1 } } }));
  return thread;
}
async function readEnrollment(key) {
  const raw = stores.enrollments._data.get(key);
  return raw ? JSON.parse(raw) : null;
}
async function readThread(key) {
  const raw = stores.conversations._data.get(key);
  return raw ? JSON.parse(raw) : null;
}
function inbound(id, body, extra) {
  return Object.assign({ id, dir: 'in', body, at: NOW.getTime(), from: '+13175550123', to: '+13175550101', status: 'delivered' }, extra || {});
}
function payload(key, msg) {
  return { contactId: key, conversationId: key, messageId: msg.id, body: msg.body, type: 'SMS', toNumber: msg.to };
}

const PRICED = { arv: 244225, mao: 152957, lao: 107070 };

(async () => {
  console.log('cc-botport-test');

  await check('runner reports configured with secret + LLM key', () => {
    assert.strictEqual(runner.configured(), true);
  });

  await check('generic interested reply -> bot replies through cc-client (no pricing)', async () => {
    setup();
    const key = '13175550123';
    await seedEnrollment(key, { key, phone: '+' + key, name: 'Test Seller', address1: '123 Oak St', city: 'Indianapolis', state: 'IN', market: 'indianapolis', tags: ['indianapolis sms', 'lead - sms'], stage: 'sent' });
    const msg = inbound('m-gen-1', "Hi, I'm interested in selling my house.");
    await seedThread(key, [msg]);
    llmReply = '{"text":"Thanks for reaching out — happy to help. Can I ask a couple quick questions about the place?"}';
    const r = await runner.runBot(payload(key, msg));
    assert.strictEqual(r.outcome, 'replied', 'outcome: ' + JSON.stringify(r));
    assert.strictEqual(sends.length, 1);
    assert.strictEqual(sends[0].to, '+' + key);
    const thread = await readThread(key);
    const out = thread.messages.filter((m) => m.dir === 'out');
    assert.strictEqual(out.length, 1);
    assert.ok(/quick questions/.test(out[0].body));
  });

  await check('priced + listing-verified -> the $107,070 auto-offer fires', async () => {
    setup();
    const key = '13175550124';
    await seedEnrollment(key, { key, phone: '+' + key, name: 'Test Seller', address1: '123 Oak St', city: 'Indianapolis', state: 'IN', market: 'indianapolis', tags: ['indianapolis sms', 'lead - sms', 'listing-verified'], pricing: { ...PRICED }, stage: 'sent' });
    const msg = inbound('m-price-1', 'How much can you offer me?');
    await seedThread(key, [msg]);
    llmReply = '{"text":"I can do $107,070 cash, as-is."}';
    const r = await runner.runBot(payload(key, msg));
    assert.ok(sends.length >= 1, 'a send happened: ' + JSON.stringify(r));
    assert.ok(/107,070/.test(sends[0].body), 'offer states the LAO: ' + sends[0].body);
    assert.notStrictEqual(r.outcome, 'send-failed');
  });

  await check('$500K bare-format ask: silence + absurd-price tag, then the established seal (dnd + dnc) on the next message', async () => {
    setup();
    const key = '13175550125';
    await seedEnrollment(key, { key, phone: '+' + key, name: 'Test Seller', address1: '123 Oak St', city: 'Indianapolis', state: 'IN', market: 'indianapolis', tags: ['indianapolis sms', 'lead - sms', 'listing-verified'], pricing: { ...PRICED }, stage: 'sent' });
    const msg = inbound('m-500k-1', "It'll take 500,000.00 for me to even think about selling.");
    await seedThread(key, [msg]);
    const r = await runner.runBot(payload(key, msg));
    assert.strictEqual(sends.length, 0, 'no reply to a $500K ask, got: ' + JSON.stringify(sends));
    assert.strictEqual(r.outcome, 'absurd-price-silent', 'outcome: ' + r.outcome);
    let rec = await readEnrollment(key);
    assert.ok((rec.tags || []).map((t) => String(t).toLowerCase()).includes('absurd-price'), 'absurd-price tag landed');
    // Turn 2: the established-position seal (handler step 6.2) — any
    // further message from a tagged seller seals fully: dnd + dnc,
    // still zero sends. This is the proven two-turn doctrine.
    const msg2 = inbound('m-500k-2', 'Hello? Did you get that?', { at: NOW.getTime() + 60000 });
    const thread = await readThread(key);
    thread.messages.push(msg2);
    await stores.conversations.set(key, JSON.stringify(thread));
    const r2 = await runner.runBot(payload(key, msg2));
    assert.strictEqual(sends.length, 0, 'still no sends after the follow-up');
    assert.strictEqual(r2.outcome, 'silenced-guard', 'outcome: ' + r2.outcome);
    rec = await readEnrollment(key);
    assert.strictEqual(rec.dnd, true, 'sealed with dnd');
    assert.ok((rec.tags || []).map((t) => String(t).toLowerCase()).includes('dnc'), 'dnc tag applied');
  });

  await check('STOP seals via the handler guard path (dnd + dnc, no send)', async () => {
    setup();
    const key = '13175550126';
    await seedEnrollment(key, { key, phone: '+' + key, name: 'Test Seller', address1: '123 Oak St', city: 'Indianapolis', state: 'IN', market: 'indianapolis', tags: ['indianapolis sms', 'lead - sms'], stage: 'sent' });
    const msg = inbound('m-stop-1', 'STOP');
    await seedThread(key, [msg]);
    const r = await runner.runBot(payload(key, msg));
    assert.strictEqual(sends.length, 0);
    const rec = await readEnrollment(key);
    assert.strictEqual(rec.dnd, true);
    assert.ok((rec.tags || []).map((t) => String(t).toLowerCase()).includes('dnc'));
    assert.ok(!/replied/.test(r.outcome), 'outcome: ' + r.outcome);
  });

  await check('book action -> appointment in cc-appointments + opportunity at Appointment Set + confirmation sent', async () => {
    setup();
    const key = '13175550127';
    await seedEnrollment(key, { key, phone: '+' + key, name: 'Test Seller', firstName: 'Test', address1: '123 Oak St', city: 'Indianapolis', state: 'IN', market: 'indianapolis', tags: ['indianapolis sms', 'lead - sms'], stage: 'sent' });
    const msg = inbound('m-book-1', 'Yes, I can do a quick call.');
    await seedThread(key, [msg]);
    const free = slots.generateFreeSlots([], NOW.getTime(), NOW.getTime() + 5 * 24 * 3600 * 1000);
    // booking.js only treats slots more than an hour out as bookable.
    const slotISO = free.find((iso) => new Date(iso).getTime() > NOW.getTime() + 2 * 3600 * 1000);
    assert.ok(slotISO, 'slot provider yields a bookable future slot');
    llmReply = JSON.stringify({ action: 'book', slot_start: slotISO, text: 'Booking you now.' });
    const r = await runner.runBot(payload(key, msg));
    assert.strictEqual(r.outcome, 'booked-and-replied', 'outcome: ' + JSON.stringify(r));
    // Appointment landed in the standalone appointments store.
    const apptKeys = [...stores.appointments._data.keys()].filter((k) => k.startsWith('appt-'));
    assert.strictEqual(apptKeys.length, 1, 'one appointment stored');
    const appt = JSON.parse(stores.appointments._data.get(apptKeys[0]));
    assert.strictEqual(appt.contactId, key);
    assert.strictEqual(appt.status, 'confirmed');
    // Opportunity created in the Lead pipeline at Appointment Set.
    const oppKeys = [...stores.opportunities._data.keys()].filter((k) => k.startsWith('opp-'));
    assert.strictEqual(oppKeys.length, 1, 'one opportunity stored');
    const opp = JSON.parse(stores.opportunities._data.get(oppKeys[0]));
    assert.strictEqual(opp.pipelineId, runner.LEAD_PIPELINE_ID);
    assert.strictEqual(opp.pipelineStageId, runner.LEAD_APPOINTMENT_STAGE_ID);
    assert.strictEqual(opp.contactId, key);
    // Confirmation went out.
    assert.ok(sends.length >= 1 && /all set/.test(sends[sends.length - 1].body), 'confirmation sent: ' + JSON.stringify(sends));
  });

  await check('adapter LOCAL mode: processInbound runs the real bot and records bot-local', async () => {
    setup();
    process.env.CC_BOT_LOCAL = '1';
    botHook._test.reset();
    botHook._test.setStores({ conversations: stores.conversations, enrollments: stores.enrollments });
    const key = '13175550128';
    await seedEnrollment(key, { key, phone: '+' + key, name: 'Test Seller', address1: '123 Oak St', city: 'Indianapolis', state: 'IN', market: 'indianapolis', tags: ['indianapolis sms', 'lead - sms', 'listing-verified'], pricing: { ...PRICED }, stage: 'sent' });
    const msg = inbound('m-local-1', 'How much can you offer me?');
    await seedThread(key, [msg]);
    llmReply = '{"text":"I can do $107,070 cash, as-is."}';
    try {
      const r = await botHook.processInbound(key);
      assert.strictEqual(r.action, 'bot-local', 'adapter routed local: ' + JSON.stringify(r));
      const thread = await readThread(key);
      const out = thread.messages.filter((m) => m.dir === 'out');
      assert.ok(out.length >= 1 && /107,070/.test(out[out.length - 1].body), 'bot reply written to the thread by cc-client');
      assert.ok((thread.botLog || []).some((e) => e.type === 'bot-local'), 'botLog records the local run');
    } finally {
      delete process.env.CC_BOT_LOCAL;
      botHook._test.reset();
    }
  });

  await check('reply-from-number: transport replies go out on the number the seller texted', async () => {
    setup();
    process.env.CC_BOT_WEBHOOK_URL = 'https://bot.example/hook';
    const hookSends = [];
    botHook._test.reset();
    botHook._test.setStores({ conversations: stores.conversations, enrollments: stores.enrollments });
    botHook._test.setFetch(async () => ({ ok: true, status: 200, json: async () => ({ reply: 'Sounds good — thanks!' }) }));
    botHook._test.setSendSms(async (opts) => {
      hookSends.push(opts);
      return { id: 'telnyx-hook-1', from: opts.from || '+13175550101', to: opts.to };
    });
    const key = '13175550129';
    await seedEnrollment(key, { key, phone: '+' + key, name: 'Test Seller', address1: '123 Oak St', city: 'Indianapolis', state: 'IN', market: 'indianapolis', tags: ['indianapolis sms', 'lead - sms'], stage: 'sent' });
    const msg = inbound('m-from-1', 'Ok thanks', { to: '+13175550199' });
    await seedThread(key, [msg]);
    try {
      const r = await botHook.processInbound(key);
      assert.strictEqual(r.action, 'bot', 'transport path taken: ' + JSON.stringify(r));
      assert.strictEqual(hookSends.length, 1);
      assert.strictEqual(hookSends[0].from, '+13175550199', 'reply sent from the inbound destination, not the pool');
    } finally {
      delete process.env.CC_BOT_WEBHOOK_URL;
      botHook._test.reset();
    }
  });

  // ── Nov 20, 2026 — the 30007 fix, mirrored from custom-bot's suite ──
  // Brightcasa LLC (a buyer contact in the Carolina seller flow) drew
  // improvised vague pitches until one was carrier-blocked (error
  // 30007). The vendored brain must carry the same three guards.
  const BLOCKED_BRIGHTCASA = "Any house or land you might own in Greenville or nearby — just seeing if there's anything you'd think about moving on from.";

  await check('30007 fix: buyer contact gets total silence — no reply, no generation, no DND', async () => {
    setup();
    const key = '13175550130';
    await seedEnrollment(key, { key, phone: '+' + key, name: 'Brightcasa LLC', firstName: 'Brightcasa', address1: 'PO Box 2211', city: 'Greenville', state: 'NC', market: 'carolina', tags: ['cash buyer', 'buyer - nc', '100-200k', 'flipper', 'landlord'], stage: 'sent' });
    const msg = inbound('m-30007-1', 'What places?', { to: '+12525387760' });
    await seedThread(key, [msg], 'carolina');
    const r = await runner.runBot(payload(key, msg));
    assert.strictEqual(r.outcome, 'buyer-silence', 'outcome: ' + JSON.stringify(r));
    assert.strictEqual(sends.length, 0, 'no send to a buyer');
    assert.strictEqual(llmCalls, 0, 'model never called');
    const rec = await readEnrollment(key);
    assert.ok(!rec.dnd, 'no DND on a buyer — different lane, not this bot');
  });

  await check('30007 fix: a buyer texting STOP still seals via the guard (compliance runs before lane discipline)', async () => {
    setup();
    const key = '13175550131';
    await seedEnrollment(key, { key, phone: '+' + key, name: 'Brightcasa LLC', firstName: 'Brightcasa', address1: 'PO Box 2211', city: 'Greenville', state: 'NC', market: 'carolina', tags: ['cash buyer', 'buyer - nc'], stage: 'sent' });
    const msg = inbound('m-30007-2', 'STOP', { to: '+12525387760' });
    await seedThread(key, [msg], 'carolina');
    const r = await runner.runBot(payload(key, msg));
    assert.strictEqual(r.outcome, 'silenced-guard', 'outcome: ' + JSON.stringify(r));
    assert.strictEqual(r.category, 'opt-out');
    assert.strictEqual(sends.length, 0);
    const rec = await readEnrollment(key);
    assert.strictEqual(rec.dnd, true);
    assert.ok((rec.tags || []).map((t) => String(t).toLowerCase()).includes('dnc'));
  });

  await check('30007 fix: no property on file (PO Box only) → silence + Troy flag, no pitch', async () => {
    setup();
    const key = '13175550132';
    await seedEnrollment(key, { key, phone: '+' + key, name: 'Test Seller', address1: 'PO Box 2211', city: 'Greenville', state: 'NC', market: 'carolina', tags: ['carolina sms', 'lead - sms'], stage: 'sent' });
    const msg = inbound('m-30007-3', 'Hey, what is this about?', { to: '+12525387760' });
    await seedThread(key, [msg], 'carolina');
    const r = await runner.runBot(payload(key, msg));
    assert.strictEqual(r.outcome, 'silence-handoff', 'outcome: ' + JSON.stringify(r));
    assert.strictEqual(r.category, 'no-property-on-file');
    assert.strictEqual(sends.length, 0);
    assert.strictEqual(llmCalls, 0, 'model never called — nothing grounded to say');
    const rec = await readEnrollment(key);
    assert.ok((rec.tags || []).map((t) => String(t).toLowerCase()).includes('appointment-reply'), 'flagged for Troy');
    assert.ok(!rec.dnd, 'no DND — may be a good lead with no property on file yet');
  });

  await check('30007 fix: no property on file (no address at all) → silence + Troy flag', async () => {
    setup();
    const key = '13175550133';
    await seedEnrollment(key, { key, phone: '+' + key, name: 'Test Seller', market: 'carolina', tags: ['carolina sms', 'lead - sms'], stage: 'sent' });
    const msg = inbound('m-30007-4', 'Who is this?', { to: '+12525387760' });
    await seedThread(key, [msg], 'carolina');
    const r = await runner.runBot(payload(key, msg));
    assert.strictEqual(r.outcome, 'silence-handoff', 'outcome: ' + JSON.stringify(r));
    assert.strictEqual(r.category, 'no-property-on-file');
    assert.strictEqual(sends.length, 0);
    assert.strictEqual(llmCalls, 0);
  });

  await check('30007 fix: the exact blocked Brightcasa text is never sent — still vague after regeneration → silence + flag', async () => {
    setup();
    const key = '13175550134';
    await seedEnrollment(key, { key, phone: '+' + key, name: 'Test Seller', address1: '123 Oak St', city: 'Greenville', state: 'NC', market: 'carolina', tags: ['carolina sms', 'lead - sms'], stage: 'sent' });
    const msg = inbound('m-30007-5', 'I am confused', { to: '+12525387760' });
    await seedThread(key, [msg], 'carolina');
    llmReply = JSON.stringify({ text: BLOCKED_BRIGHTCASA });
    const r = await runner.runBot(payload(key, msg));
    assert.strictEqual(r.outcome, 'silence-handoff', 'outcome: ' + JSON.stringify(r));
    assert.strictEqual(r.category, 'vague-pitch-blocked');
    assert.strictEqual(sends.length, 0);
    const rec = await readEnrollment(key);
    assert.ok((rec.tags || []).map((t) => String(t).toLowerCase()).includes('appointment-reply'), 'flagged for Troy');
  });

  await check('30007 fix: a vague pitch regenerated grounded in the property is sent', async () => {
    setup();
    const key = '13175550135';
    await seedEnrollment(key, { key, phone: '+' + key, name: 'Test Seller', address1: '123 Oak St', city: 'Greenville', state: 'NC', market: 'carolina', tags: ['carolina sms', 'lead - sms'], stage: 'sent' });
    const msg = inbound('m-30007-6', 'I am confused', { to: '+12525387760' });
    await seedThread(key, [msg], 'carolina');
    const grounded = "Got it — the place on Oak St, is that the one you're thinking about?";
    llmReplyFn = (n) => JSON.stringify({ text: n === 1 ? BLOCKED_BRIGHTCASA : grounded });
    const r = await runner.runBot(payload(key, msg));
    assert.strictEqual(r.outcome, 'replied', 'outcome: ' + JSON.stringify(r));
    assert.strictEqual(sends.length, 1);
    assert.strictEqual(sends[0].body, grounded);
  });

  await check('Carolina end-to-end: Greenville seller inbound to a 252 number → bot replies from that 252 number, persona Amber (the live twin)', async () => {
    setup();
    process.env.CC_BOT_LOCAL = '1';
    botHook._test.reset();
    botHook._test.setStores({ conversations: stores.conversations, enrollments: stores.enrollments });
    const key = '12525550199';
    await seedEnrollment(key, { key, phone: '+' + key, name: 'Greenville Seller', firstName: 'Greenville', address1: '1210 E 5th St', city: 'Greenville', state: 'NC', market: 'carolina', tags: ['carolina sms', 'lead - sms'], stage: 'sent' });
    const msg = inbound('m-nc-1', 'Yes I am open to selling, what do you need from me?', { from: '+' + key, to: '+12525387760' });
    await seedThread(key, [msg], 'carolina');
    llmReply = '{"text":"Thanks for getting back to me — happy to chat about the place on E 5th St. Are you thinking of selling soon?"}';
    try {
      const r = await botHook.processInbound(key);
      assert.strictEqual(r.action, 'bot-local', 'adapter routed local: ' + JSON.stringify(r));
      assert.strictEqual(sends.length, 1, 'exactly one reply sent');
      assert.strictEqual(sends[0].to, '+' + key, 'reply goes to the seller');
      assert.strictEqual(sends[0].from, '+12525387760', 'reply goes out on the 252 number the seller texted, not the pool');
      const thread = await readThread(key);
      const out = thread.messages.filter((m) => m.dir === 'out');
      assert.strictEqual(out.length, 1);
      assert.ok(/E 5th St/.test(out[0].body), 'reply names the property street: ' + out[0].body);
      assert.ok((thread.botLog || []).some((e) => e.type === 'bot-local'), 'botLog records the local run');
      // Persona parity with the live HL bot (BOT_PERSONA=amber on the
      // profound-nasturtium site since Nov 5): the system prompt the
      // model saw introduces the bot as Amber, not Ashley.
      assert.ok(llmSystems.length >= 1 && /Amber/.test(llmSystems[0]), 'system prompt introduces Amber (the live twin)');
      assert.ok(!/You are Ashley/.test(llmSystems[0]), 'system prompt does not introduce Ashley');
    } finally {
      delete process.env.CC_BOT_LOCAL;
      botHook._test.reset();
    }
  });

  await check('booked-silent names the tripping appointment id(s) in the response (FIX C, Nov 27 2026)', async () => {
    setup();
    const key = '13175550136';
    await seedEnrollment(key, { key, phone: '+' + key, name: 'Test Seller', address1: '123 Oak St', city: 'Indianapolis', state: 'IN', market: 'indianapolis', tags: ['indianapolis sms', 'lead - sms'], stage: 'sent' });
    const msg = inbound('m-booked-1', 'Hi, still interested in selling.');
    await seedThread(key, [msg]);
    // A confirmed booking in the future for this seller (Paula's
    // cancelled Sat Nov 28 11 AM shape — except this one is live).
    apptsMod._test.setStoreFactory(() => stores.appointments);
    let created;
    try {
      created = await apptsMod.createAppointment({
        contactId: key, calendarId: 'seller-calls', title: 'Seller call',
        address1: '123 Oak St',
        startISO: '2026-11-18T15:00:00.000Z', endISO: '2026-11-18T15:30:00.000Z', source: 'test',
      });
    } finally {
      apptsMod._test.reset();
    }
    const r = await runner.runBot(payload(key, msg));
    assert.strictEqual(r.outcome, 'booked-silent', 'outcome: ' + JSON.stringify(r));
    assert.deepStrictEqual(r.appointmentIds, [created.id], 'the response names the tripping appointment — pre-fix this was absent');
    assert.strictEqual(sends.length, 0, 'booked-silent sends nothing');
    assert.strictEqual(llmCalls, 0, 'booked-silent never reaches the model');
  });

  // ── Nov 27, 2026 — Conversation AI guardrail toggles ──
  // The toggles on conversation-ai.html save to cc-bot-config, and the
  // runner must now ENFORCE them in the live reply path: an explicit
  // false skips that one rule (logged + recorded as guardrailsBypassed);
  // true/absent, or an unreadable config, keeps the vendored doctrine
  // byte-for-byte (fail-closed). One ON + one OFF check per guardrail
  // id, plus fail-closed checks. All through runner.runBot — the live
  // path — so the config → runner → handler chain is what is proven.
  function guardrailConfig(overrides) {
    const all = { optout: true, 'big-ask': true, 'over-mao': true, referral: true, booked: true, listed: true };
    return {
      ashley: { on: true, mode: 'auto' },
      sam: { on: true, mode: 'auto' },
      guardrails: Object.assign(all, overrides || {}),
    };
  }
  const MAO300 = { arv: 400000, mao: 300000, lao: 210000 };
  const MAO100 = { arv: 200000, mao: 100000, lao: 70000 };
  const REFERRAL_TEXT = 'Call my ex Douglas Pope. He loves to wheel and deal and owns all of our properties right now. 816-616-7825';
  const LISTED_TEXT = 'Here is the listing: https://www.zillow.com/homedetails/123-Main-St-Indianapolis-IN-46201/1234567_zpid/';
  function baseSeller(key, extra) {
    return Object.assign({
      key, phone: '+' + key, name: 'Test Seller', address1: '123 Oak St',
      city: 'Indianapolis', state: 'IN', market: 'indianapolis',
      tags: ['indianapolis sms', 'lead - sms'], stage: 'sent',
    }, extra || {});
  }

  await check('guardrails: optout ON (default) — STOP seals via the guard (dnd + dnc, no send, no bypass)', async () => {
    setup();
    runner._test.setBotConfigOverride(guardrailConfig());
    const logs = [];
    const key = '13175550140';
    await seedEnrollment(key, baseSeller(key));
    const msg = inbound('m-g-opt-1', 'STOP');
    await seedThread(key, [msg]);
    const r = await runner.runBot(payload(key, msg), (...a) => logs.push(a.join(' ')));
    assert.strictEqual(r.outcome, 'silenced-guard', 'outcome: ' + JSON.stringify(r));
    assert.strictEqual(r.category, 'opt-out');
    assert.strictEqual(sends.length, 0);
    const rec = await readEnrollment(key);
    assert.strictEqual(rec.dnd, true);
    assert.ok((rec.tags || []).map((t) => String(t).toLowerCase()).includes('dnc'));
    assert.ok(!logs.some((l) => /guardrail-bypassed/.test(l)), 'no bypass logged when the rule is ON: ' + JSON.stringify(logs));
    assert.strictEqual(r.guardrailsBypassed, undefined, 'no bypass recorded when the rule is ON');
  });

  await check('guardrails: optout OFF — STOP is answered like any other message (replied, no DND, bypass logged + recorded)', async () => {
    setup();
    runner._test.setBotConfigOverride(guardrailConfig({ optout: false }));
    const logs = [];
    const key = '13175550141';
    await seedEnrollment(key, baseSeller(key));
    const msg = inbound('m-g-opt-2', 'STOP');
    await seedThread(key, [msg]);
    const r = await runner.runBot(payload(key, msg), (...a) => logs.push(a.join(' ')));
    assert.strictEqual(r.outcome, 'replied', 'outcome: ' + JSON.stringify(r));
    assert.strictEqual(sends.length, 1, 'the bot replies once the opt-out rule is disabled');
    const rec = await readEnrollment(key);
    assert.ok(!rec.dnd, 'no DND when the opt-out rule is off');
    assert.ok(!(rec.tags || []).map((t) => String(t).toLowerCase()).includes('dnc'));
    assert.ok(logs.some((l) => /guardrail-bypassed optout/.test(l)), 'the bypass is logged: ' + JSON.stringify(logs));
    assert.deepStrictEqual(r.guardrailsBypassed, ['optout'], 'the bypass is recorded on the response');
  });

  await check('guardrails: big-ask ON — $500K ask silences (absolute gate only: MAO $300K, so the 2x gate does not fire)', async () => {
    setup();
    runner._test.setBotConfigOverride(guardrailConfig());
    const key = '13175550142';
    await seedEnrollment(key, baseSeller(key, { pricing: { ...MAO300 } }));
    const msg = inbound('m-g-big-1', "It'll take 500,000.00 for me to even think about selling.");
    await seedThread(key, [msg]);
    const r = await runner.runBot(payload(key, msg));
    assert.strictEqual(r.outcome, 'absurd-price-silent', 'outcome: ' + JSON.stringify(r));
    assert.strictEqual(sends.length, 0);
    const rec = await readEnrollment(key);
    assert.ok((rec.tags || []).map((t) => String(t).toLowerCase()).includes('absurd-price'), 'absurd-price tag landed');
  });

  await check('guardrails: big-ask OFF — the same $500K ask is answered (bypass logged + recorded)', async () => {
    setup();
    runner._test.setBotConfigOverride(guardrailConfig({ 'big-ask': false }));
    const logs = [];
    const key = '13175550143';
    await seedEnrollment(key, baseSeller(key, { pricing: { ...MAO300 } }));
    const msg = inbound('m-g-big-2', "It'll take 500,000.00 for me to even think about selling.");
    await seedThread(key, [msg]);
    const r = await runner.runBot(payload(key, msg), (...a) => logs.push(a.join(' ')));
    assert.strictEqual(r.outcome, 'replied', 'outcome: ' + JSON.stringify(r));
    assert.strictEqual(sends.length, 1);
    assert.ok(logs.some((l) => /guardrail-bypassed big-ask/.test(l)), 'the bypass is logged: ' + JSON.stringify(logs));
    assert.deepStrictEqual(r.guardrailsBypassed, ['big-ask']);
  });

  await check('guardrails: over-mao ON — $250K ask on MAO $100K silences (relative gate only: under $500K, so the absolute gate does not fire)', async () => {
    setup();
    runner._test.setBotConfigOverride(guardrailConfig());
    const key = '13175550144';
    await seedEnrollment(key, baseSeller(key, { pricing: { ...MAO100 } }));
    const msg = inbound('m-g-mao-1', 'I would take $250,000.');
    await seedThread(key, [msg]);
    const r = await runner.runBot(payload(key, msg));
    assert.strictEqual(r.outcome, 'absurd-price-silent', 'outcome: ' + JSON.stringify(r));
    assert.strictEqual(sends.length, 0);
    const rec = await readEnrollment(key);
    assert.ok((rec.tags || []).map((t) => String(t).toLowerCase()).includes('absurd-price'));
  });

  await check('guardrails: over-mao OFF — the same $250K ask is answered (bypass logged + recorded)', async () => {
    setup();
    runner._test.setBotConfigOverride(guardrailConfig({ 'over-mao': false }));
    const logs = [];
    const key = '13175550145';
    await seedEnrollment(key, baseSeller(key, { pricing: { ...MAO100 } }));
    const msg = inbound('m-g-mao-2', 'I would take $250,000.');
    await seedThread(key, [msg]);
    const r = await runner.runBot(payload(key, msg), (...a) => logs.push(a.join(' ')));
    assert.strictEqual(r.outcome, 'replied', 'outcome: ' + JSON.stringify(r));
    assert.strictEqual(sends.length, 1);
    assert.ok(logs.some((l) => /guardrail-bypassed over-mao/.test(l)), 'the bypass is logged: ' + JSON.stringify(logs));
    assert.deepStrictEqual(r.guardrailsBypassed, ['over-mao']);
  });

  await check('guardrails: both absurd toggles OFF — a $600K ask on MAO $100K (both branches) is answered, both bypasses recorded', async () => {
    setup();
    runner._test.setBotConfigOverride(guardrailConfig({ 'big-ask': false, 'over-mao': false }));
    const logs = [];
    const key = '13175550146';
    await seedEnrollment(key, baseSeller(key, { pricing: { ...MAO100 } }));
    const msg = inbound('m-g-both-1', "It'll take 600,000 for me to even think about selling.");
    await seedThread(key, [msg]);
    const r = await runner.runBot(payload(key, msg), (...a) => logs.push(a.join(' ')));
    assert.strictEqual(r.outcome, 'replied', 'outcome: ' + JSON.stringify(r));
    assert.strictEqual(sends.length, 1);
    assert.deepStrictEqual((r.guardrailsBypassed || []).sort(), ['big-ask', 'over-mao']);
    assert.ok(logs.some((l) => /guardrail-bypassed big-ask/.test(l)), 'big-ask bypass logged');
    assert.ok(logs.some((l) => /guardrail-bypassed over-mao/.test(l)), 'over-mao bypass logged');
  });

  await check('guardrails: referral ON — owner referral gets the one short ack naming Douglas, no times, flagged for Troy', async () => {
    setup();
    runner._test.setBotConfigOverride(guardrailConfig());
    const key = '13175550147';
    await seedEnrollment(key, baseSeller(key));
    const msg = inbound('m-g-ref-1', REFERRAL_TEXT);
    await seedThread(key, [msg]);
    const r = await runner.runBot(payload(key, msg));
    assert.strictEqual(r.outcome, 'referral-acknowledged', 'outcome: ' + JSON.stringify(r));
    assert.strictEqual(r.category, 'owner-referral');
    assert.strictEqual(sends.length, 1, 'exactly the one ack');
    assert.ok(/Douglas/.test(sends[0].body), 'the ack names the owner: ' + sends[0].body);
    const rec = await readEnrollment(key);
    assert.ok((rec.tags || []).map((t) => String(t).toLowerCase()).includes('appointment-reply'), 'flagged for Troy');
    assert.ok(!rec.dnd, 'no DND on a referral — the texter did us a favor');
  });

  await check('guardrails: referral OFF — the same referral text gets a normal reply (no ack, no Troy flag, bypass recorded)', async () => {
    setup();
    runner._test.setBotConfigOverride(guardrailConfig({ referral: false }));
    const logs = [];
    const key = '13175550148';
    await seedEnrollment(key, baseSeller(key));
    const msg = inbound('m-g-ref-2', REFERRAL_TEXT);
    await seedThread(key, [msg]);
    const r = await runner.runBot(payload(key, msg), (...a) => logs.push(a.join(' ')));
    assert.strictEqual(r.outcome, 'replied', 'outcome: ' + JSON.stringify(r));
    assert.strictEqual(sends.length, 1);
    assert.ok(!/Douglas/.test(sends[0].body), 'no referral ack when the rule is off: ' + sends[0].body);
    const rec = await readEnrollment(key);
    assert.ok(!(rec.tags || []).map((t) => String(t).toLowerCase()).includes('appointment-reply'), 'no Troy flag when the rule is off');
    assert.ok(logs.some((l) => /guardrail-bypassed referral/.test(l)), 'the bypass is logged: ' + JSON.stringify(logs));
    assert.deepStrictEqual(r.guardrailsBypassed, ['referral']);
  });

  await check('guardrails: booked ON — a seller with a future booking stays silent (booked-silent, no model call)', async () => {
    setup();
    runner._test.setBotConfigOverride(guardrailConfig());
    const key = '13175550149';
    await seedEnrollment(key, baseSeller(key));
    const msg = inbound('m-g-book-1', 'Hi, still interested in selling.');
    await seedThread(key, [msg]);
    apptsMod._test.setStoreFactory(() => stores.appointments);
    try {
      await apptsMod.createAppointment({
        contactId: key, calendarId: 'seller-calls', title: 'Seller call',
        address1: '123 Oak St',
        startISO: '2026-11-18T15:00:00.000Z', endISO: '2026-11-18T15:30:00.000Z', source: 'test',
      });
    } finally {
      apptsMod._test.reset();
    }
    const r = await runner.runBot(payload(key, msg));
    assert.strictEqual(r.outcome, 'booked-silent', 'outcome: ' + JSON.stringify(r));
    assert.strictEqual(sends.length, 0);
    assert.strictEqual(llmCalls, 0, 'booked-silent never reaches the model');
  });

  await check('guardrails: booked OFF — the same booked seller is answered (bypass logged + recorded, booking untouched)', async () => {
    setup();
    runner._test.setBotConfigOverride(guardrailConfig({ booked: false }));
    const logs = [];
    const key = '13175550150';
    await seedEnrollment(key, baseSeller(key));
    const msg = inbound('m-g-book-2', 'Hi, still interested in selling.');
    await seedThread(key, [msg]);
    apptsMod._test.setStoreFactory(() => stores.appointments);
    let created;
    try {
      created = await apptsMod.createAppointment({
        contactId: key, calendarId: 'seller-calls', title: 'Seller call',
        address1: '123 Oak St',
        startISO: '2026-11-18T15:00:00.000Z', endISO: '2026-11-18T15:30:00.000Z', source: 'test',
      });
    } finally {
      apptsMod._test.reset();
    }
    const r = await runner.runBot(payload(key, msg), (...a) => logs.push(a.join(' ')));
    assert.strictEqual(r.outcome, 'replied', 'outcome: ' + JSON.stringify(r));
    assert.strictEqual(sends.length, 1);
    assert.ok(logs.some((l) => /guardrail-bypassed booked/.test(l)), 'the bypass is logged: ' + JSON.stringify(logs));
    assert.deepStrictEqual(r.guardrailsBypassed, ['booked']);
    const apptKeys = [...stores.appointments._data.keys()].filter((k) => k.startsWith('appt-'));
    assert.strictEqual(apptKeys.length, 1, 'the booking is still on the calendar — the toggle skips the silence, never the booking');
    assert.ok(JSON.parse(stores.appointments._data.get(apptKeys[0])).id === created.id, 'same appointment id');
  });

  await check('guardrails: listed ON — a Zillow homedetails link seals (silenced-guard, listed, dnd + dnc)', async () => {
    setup();
    runner._test.setBotConfigOverride(guardrailConfig());
    const key = '13175550151';
    await seedEnrollment(key, baseSeller(key));
    const msg = inbound('m-g-list-1', LISTED_TEXT);
    await seedThread(key, [msg]);
    const r = await runner.runBot(payload(key, msg));
    assert.strictEqual(r.outcome, 'silenced-guard', 'outcome: ' + JSON.stringify(r));
    assert.strictEqual(r.category, 'listed');
    assert.strictEqual(sends.length, 0);
    const rec = await readEnrollment(key);
    assert.strictEqual(rec.dnd, true);
    assert.ok((rec.tags || []).map((t) => String(t).toLowerCase()).includes('dnc'));
  });

  await check('guardrails: listed ON — words seal with no link (Paul, Dec 4: "Has been listed for 399k but willing to negotiate")', async () => {
    // Dec 4, 2026: Paul's words alone ("has been listed for 399k")
    // matched no listed pattern, so the bot offered call times on a
    // LISTED property. LISTED-FIRST: words seal, no link needed, and
    // the "willing to negotiate" tail never overrides.
    const variants = [
      'Has been listed for 399k but willing to negotiate',
      "it's listed for 250k",
      'listed with an agent',
      'we listed it last week',
    ];
    for (let i = 0; i < variants.length; i++) {
      setup();
      runner._test.setBotConfigOverride(guardrailConfig());
      const key = '1317555016' + i;
      await seedEnrollment(key, baseSeller(key));
      const msg = inbound('m-g-list-words-' + i, variants[i]);
      await seedThread(key, [msg]);
      const r = await runner.runBot(payload(key, msg));
      assert.strictEqual(r.outcome, 'silenced-guard', 'outcome for "' + variants[i] + '": ' + JSON.stringify(r));
      assert.strictEqual(r.category, 'listed');
      assert.strictEqual(sends.length, 0, 'no send for "' + variants[i] + '"');
      const rec = await readEnrollment(key);
      assert.strictEqual(rec.dnd, true);
      assert.ok((rec.tags || []).map((t) => String(t).toLowerCase()).includes('dnc'));
    }
  });

  await check('time-offer format (Paul, Dec 4): the open-times list is 4 consecutive half-hour slots, like Ashley — no 3h spacing', async () => {
    // Dec 4, 2026: Amber offered Paul only three times ("today at 4:30
    // PM, Saturday at 8:00 AM, or Saturday at 11:00 AM") — the Nov 27
    // spaceSlots mirror (Sam's >=3h-apart booking rule) had leaked into
    // the text bot. Ashley offers EVERY half-hour slot in the window.
    // End-to-end through the vendored brain: a generic interested
    // inbound, and the system prompt's open-times list must be the
    // consecutive half-hour run. At the botport NOW (Tue Nov 17, 3:00 PM
    // ET) that is Tue 4:30 PM, Wed 8:00/8:30/9:00 AM — 4:00 PM is
    // exactly 1h out and the >1h filter excludes it, so it is not in
    // the run.
    setup();
    const key = '13175550160';
    await seedEnrollment(key, baseSeller(key));
    const msg = inbound('m-time-1', "Hi, I'm interested in selling my house.");
    await seedThread(key, [msg]);
    llmReply = '{"text":"Thanks for reaching out — happy to help. Can I ask a couple quick questions about the place?"}';
    const r = await runner.runBot(payload(key, msg));
    assert.strictEqual(r.outcome, 'replied', 'outcome: ' + JSON.stringify(r));
    assert.ok(llmSystems.length >= 1, 'a system prompt was built');
    const system = llmSystems[0];
    assert.ok(system.includes('offer ALL of these SPECIFIC times'), 'prompt says offer ALL');
    const starts = [...system.matchAll(/^\s*\d+\.\s+.+? \[slot_start: ([0-9T:.Z-]+)/gm)].map((m) => m[1]);
    assert.strictEqual(starts.length, 4, 'four slots in the open-times list: ' + JSON.stringify(starts));
    assert.deepStrictEqual(starts, [
      '2026-11-17T21:30:00.000Z', // Tue 4:30 PM ET
      '2026-11-18T13:00:00.000Z', // Wed 8:00 AM ET
      '2026-11-18T13:30:00.000Z', // Wed 8:30 AM ET
      '2026-11-18T14:00:00.000Z', // Wed 9:00 AM ET
    ]);
    // Consecutive half-hours within each day — no 3h-spaced jump.
    const times = starts.map((s) => new Date(s).getTime());
    assert.strictEqual(times[2] - times[1], 30 * 60 * 1000, 'Wed 8:00 -> 8:30 is 30 min');
    assert.strictEqual(times[3] - times[2], 30 * 60 * 1000, 'Wed 8:30 -> 9:00 is 30 min');
  });

  await check('guardrails: listed OFF — the same Zillow link is answered (bypass logged + recorded)', async () => {
    setup();
    runner._test.setBotConfigOverride(guardrailConfig({ listed: false }));
    const logs = [];
    const key = '13175550152';
    await seedEnrollment(key, baseSeller(key));
    const msg = inbound('m-g-list-2', LISTED_TEXT);
    await seedThread(key, [msg]);
    const r = await runner.runBot(payload(key, msg), (...a) => logs.push(a.join(' ')));
    assert.strictEqual(r.outcome, 'replied', 'outcome: ' + JSON.stringify(r));
    assert.strictEqual(sends.length, 1);
    const rec = await readEnrollment(key);
    assert.ok(!rec.dnd, 'no DND when the listed rule is off');
    assert.ok(logs.some((l) => /guardrail-bypassed listed/.test(l)), 'the bypass is logged: ' + JSON.stringify(logs));
    assert.deepStrictEqual(r.guardrailsBypassed, ['listed']);
  });

  await check('guardrails: fail-closed — config unreadable (override null) applies every rule', async () => {
    setup();
    runner._test.setBotConfigOverride(null);
    const key = '13175550153';
    await seedEnrollment(key, baseSeller(key, { pricing: { ...MAO300 } }));
    const msg = inbound('m-g-fc-1', 'STOP');
    await seedThread(key, [msg]);
    const r = await runner.runBot(payload(key, msg));
    assert.strictEqual(r.outcome, 'silenced-guard', 'STOP still seals with no readable config: ' + JSON.stringify(r));
    assert.strictEqual(r.category, 'opt-out');
    assert.strictEqual(sends.length, 0);
    const key2 = '13175550154';
    await seedEnrollment(key2, baseSeller(key2, { pricing: { ...MAO300 } }));
    const msg2 = inbound('m-g-fc-2', "It'll take 500,000.00 for me to even think about selling.");
    await seedThread(key2, [msg2]);
    const r2 = await runner.runBot(payload(key2, msg2));
    assert.strictEqual(r2.outcome, 'absurd-price-silent', '$500K still silences with no readable config: ' + JSON.stringify(r2));
    assert.strictEqual(sends.length, 0);
  });

  await check('guardrails: fail-closed — a stored config with NO guardrails key applies every rule', async () => {
    setup();
    runner._test.setBotConfigOverride({ ashley: { on: true, mode: 'auto' }, sam: { on: true, mode: 'auto' } });
    const key = '13175550155';
    await seedEnrollment(key, baseSeller(key));
    const msg = inbound('m-g-fc-3', LISTED_TEXT);
    await seedThread(key, [msg]);
    const r = await runner.runBot(payload(key, msg));
    assert.strictEqual(r.outcome, 'silenced-guard', 'listed still seals with no guardrails key: ' + JSON.stringify(r));
    assert.strictEqual(r.category, 'listed');
    assert.strictEqual(sends.length, 0);
  });

  await check('guardrails: fail-closed on a WARM container — a stale OFF does not survive a failed config load', async () => {
    setup();
    // Turn 1: big-ask OFF on a fresh handler — the $500K ask is answered.
    runner._test.setBotConfigOverride(guardrailConfig({ 'big-ask': false }));
    const key = '13175550156';
    await seedEnrollment(key, baseSeller(key, { pricing: { ...MAO300 } }));
    const msg = inbound('m-g-warm-1', "It'll take 500,000.00 for me to even think about selling.");
    await seedThread(key, [msg]);
    const r1 = await runner.runBot(payload(key, msg));
    assert.strictEqual(r1.outcome, 'replied', 'OFF turn replies: ' + JSON.stringify(r1));
    assert.deepStrictEqual(r1.guardrailsBypassed, ['big-ask']);
    // Turn 2: the SAME warm handler, a NEW seller, but the config load
    // now fails (override null) — the stale OFF must not carry over.
    runner._test.setBotConfigOverride(null);
    const key2 = '13175550157';
    await seedEnrollment(key2, baseSeller(key2, { pricing: { ...MAO300 } }));
    const msg2 = inbound('m-g-warm-2', "It'll take 500,000.00 for me to even think about selling.");
    await seedThread(key2, [msg2]);
    const r2 = await runner.runBot(payload(key2, msg2));
    assert.strictEqual(r2.outcome, 'absurd-price-silent', 'a failed config load re-arms the rule on the warm handler: ' + JSON.stringify(r2));
    assert.strictEqual(r2.guardrailsBypassed, undefined, 'no bypass recorded once the rule is re-armed');
    assert.strictEqual(sends.length, 1, 'only the OFF turn sent');
  });

  await check('guardrails: dry-run path (cc-bot-config test action) also gates — big-ask OFF answers the $500K ask, nothing sent', async () => {
    setup();
    runner._test.setBotConfigOverride(guardrailConfig({ 'big-ask': false }));
    const logs = [];
    const seed = {
      contact: {
        key: '13175550158', phone: '+13175550158', name: 'Test Seller', firstName: 'Test',
        address1: '123 Oak St', city: 'Indianapolis', state: 'IN', market: 'indianapolis',
      },
      messages: [{ id: 'm-g-dr-1', dir: 'in', body: "It'll take 500,000.00 for me to even think about selling.", at: NOW.getTime() }],
    };
    const r = await runner.runBotDryRun(seed,
      { contactId: '13175550158', conversationId: '13175550158', messageId: 'm-g-dr-1', body: "It'll take 500,000.00 for me to even think about selling.", type: 'SMS', toNumber: '+13175550101' },
      (...a) => logs.push(a.join(' ')));
    assert.strictEqual(r.outcome, 'replied', 'outcome: ' + JSON.stringify(r));
    assert.strictEqual(r.dryRun, true);
    assert.strictEqual(r.sendsAttempted.length, 1, 'the dry-run captures the would-be reply, sends nothing live');
    assert.deepStrictEqual(r.guardrailsBypassed, ['big-ask']);
  });

  await check('guardrails: the bot-local botLog entry carries guardrailsBypassed when a rule is skipped', async () => {
    setup();
    process.env.CC_BOT_LOCAL = '1';
    botHook._test.reset();
    botHook._test.setStores({ conversations: stores.conversations, enrollments: stores.enrollments });
    // big-ask OFF (not optout: the hook itself seals STOP keywords
    // before the runner ever runs, so a STOP bypass can't reach the
    // bot-local path — the $500K ask has no hook-level pre-seal).
    runner._test.setBotConfigOverride(guardrailConfig({ 'big-ask': false }));
    const key = '13175550159';
    await seedEnrollment(key, baseSeller(key, { pricing: { ...MAO300 } }));
    const msg = inbound('m-g-log-1', "It'll take 500,000.00 for me to even think about selling.");
    await seedThread(key, [msg]);
    try {
      const r = await botHook.processInbound(key);
      assert.strictEqual(r.action, 'bot-local', 'adapter routed local: ' + JSON.stringify(r));
      assert.strictEqual(r.outcome, 'replied', 'outcome: ' + JSON.stringify(r));
      const thread = await readThread(key);
      const entry = (thread.botLog || []).find((e) => e.type === 'bot-local');
      assert.ok(entry, 'a bot-local botLog entry exists');
      assert.deepStrictEqual(entry.guardrailsBypassed, ['big-ask'], 'the disabled rule is visible in the botLog: ' + JSON.stringify(entry));
    } finally {
      delete process.env.CC_BOT_LOCAL;
      botHook._test.reset();
    }
  });

  await check('Amber history window is 100 messages (handler + watchdog-check pass 100 explicitly)', async () => {
    const fs = require('fs');
    const handlerSrc = fs.readFileSync(path.join(SRC, 'bot', 'src', 'handler.js'), 'utf8');
    const wdSrc = fs.readFileSync(path.join(SRC, 'bot', 'src', 'watchdog-check.js'), 'utf8');
    assert.ok(handlerSrc.includes('hl.getMessages(conversationId, 100)'), 'handler must fetch 100');
    assert.ok(wdSrc.includes('hl.getMessages(evt.conversationId, 100)'), 'watchdog-check must fetch 100');
    assert.ok(!handlerSrc.includes('getMessages(conversationId, 20)'), 'no 20-message window left in the handler');
    assert.ok(!wdSrc.includes('getMessages(evt.conversationId, 20)'), 'no 20-message window left in watchdog-check');
  });

  console.log('cc-botport-test: ' + passed + ' passed');
})().catch(() => {
  process.exitCode = 1;
});
