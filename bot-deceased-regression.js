'use strict';
/* Dec 12, 2026 — JANE HAPPEL (Indianapolis): son Kevin texted 12:04 PM ET
   "Hi Jordan my name is Kevin I am Jane son I am sorry to tell you that
   my mother has passed so there is need to stop by best regards" — NOT
   sealed, bot replied asking for house pictures. "Has passed" matched
   nothing (only "passed away"/"has died"). Fix: person-subject
   passed/passed on/died + deceased + generic has passed (on) seal in
   guards + adapter hook + revival. Benign stays live: passed
   inspection, time has passed, passed by the house, passed on the
   offer, died laughing. */
const assert = require('node:assert/strict');
const g = require('./bot/src/guards');
const hook = require('./netlify/functions/cc-bot-hook');
const revival = require('./netlify/functions/cc-revival-nurture');
let n = 0;
const t = (name, fn) => { fn(); n++; console.log('ok -', name); };

const COLD = "Hi Jane, Alex with Direct Property Buyers. I came across your place and wanted to see if you'd be open to a quick chat about it.";
// Real handler history shape: triggering inbound IS the trailing entry.
const histWith = (body) => [
  { direction: 'outbound', body: COLD },
  { direction: 'inbound', body },
];
const histWithout = () => [{ direction: 'outbound', body: COLD }];

const SEAL = [
  // exact Jane Happel inbound
  'Hi Jordan my name is Kevin I am Jane son I am sorry to tell you that my mother has passed so there is need to stop by best regards',
  'my mother has passed',
  'my father passed',
  'my dad passed on last year',
  'mother has passed away',
  'the owner has passed',
  'the owner passed',
  'owner is deceased',
  'she has passed',
  'he passed',
  'she passed on',
  'my husband died',
  'my wife has died',
  'dad died in March',
  'Jane has passed',
  'she has passed on',
  'passed away last week',
  'he is deceased',
  'my grandmother is no longer with us',
  'my mother has passed, please stop texting',
];
for (const body of SEAL) {
  t(`seals (history w/ trigger): "${body.slice(0, 60)}"`, () => {
    assert.equal(g.classifyInbound(body, histWith(body)).verdict, 'silence-dnd');
    assert.equal(g.isDeceased(body), true);
  });
  t(`seals (history w/o trigger): "${body.slice(0, 60)}"`, () => {
    assert.equal(g.classifyInbound(body, histWithout()).verdict, 'silence-dnd');
  });
  t(`adapter keyword seals: "${body.slice(0, 60)}"`, () => {
    assert.equal(hook._test.optOutKeyword(body), 'DECEASED');
    assert.equal(revival._test.optOutKeyword(body), 'DECEASED');
  });
}

const LIVE = [
  'the house passed inspection',
  'it passed inspection last week',
  'a lot of time has passed since we talked',
  'time has passed',
  'the deadline has passed but I still want to sell',
  'I passed by the house yesterday',
  'mother passed by the house to check on it',
  'I passed on the offer, it was too low',
  'we passed on that deal',
  'I died laughing at that offer',
  'yes I still own it, roof is new',
];
for (const body of LIVE) {
  t(`stays live: "${body.slice(0, 60)}"`, () => {
    assert.equal(g.isDeceased(body), false);
    assert.notEqual(g.classifyInbound(body, histWith(body)).category, 'deceased');
    assert.equal(hook._test.optOutKeyword(body), null);
    assert.equal(revival._test.optOutKeyword(body), null);
  });
}

/* Dec 12, 2026 12:19 PM ET (Troy): ONE condolence, then seal forever.
   Adapter-level (live path): fake stores + fake carrier, no real send. */
const CONDOLENCE = "I'm so sorry for your loss. I'll make sure we don't reach out again. Take care.";
t('condolence text is the exact approved line in guards + adapter', () => {
  assert.equal(g.CONDOLENCE_TEXT, CONDOLENCE);
  assert.equal(hook._test.CONDOLENCE_TEXT, CONDOLENCE);
});
t('condolenceAlreadySent sees prior outbound, ignores inbound/other', () => {
  assert.equal(g.condolenceAlreadySent([{ direction: 'outbound', body: CONDOLENCE }]), true);
  assert.equal(g.condolenceAlreadySent([{ direction: 'inbound', body: CONDOLENCE }]), false);
  assert.equal(g.condolenceAlreadySent(histWith('my mother has passed')), false);
});

function fakeStore(seed) {
  const data = new Map(Object.entries(seed || {}));
  return {
    data,
    async get(key) { const v = data.get(key); return v == null ? null : JSON.parse(JSON.stringify(v)); },
    async set(key, val) { data.set(key, JSON.parse(val)); },
  };
}
const KEY = '13175550199';
function seedThread(messages, botLog) {
  return {
    key: KEY, phone: '+' + KEY, name: 'Jane Happel', market: 'indianapolis',
    unread: 0, updatedAt: 0, messages: messages || [], botLog: botLog || [],
  };
}
const coldMsg = { id: 'out-1', dir: 'out', body: COLD, status: 'delivered', at: 1000, from: '+13175550100', to: '+' + KEY, via: 'bot' };
async function runHook({ thread, enrollment, inbound, sendImpl }) {
  const conv = fakeStore({ [KEY]: thread });
  const enroll = fakeStore(enrollment ? { [KEY]: enrollment } : {});
  const sends = [];
  hook._test.setStores({ conversations: conv, enrollments: enroll });
  hook._test.setSendSms(sendImpl || (async (o) => { sends.push(o); return { id: 'telnyx-' + sends.length, from: o.from || '+13175550100' }; }));
  try {
    const result = await hook.processInbound(KEY, null, inbound);
    return { result, sends, conv, enroll };
  } finally {
    hook._test.reset();
  }
}
const JANE = 'Hi Jordan my name is Kevin I am Jane son I am sorry to tell you that my mother has passed so there is need to stop by best regards';

(async () => {
  const at = async (name, fn) => { await fn(); n++; console.log('ok -', name); };

  await at('Jane exact: one condolence sent, then sealed', async () => {
    const inbound = { id: 'in-jane', body: JANE, at: 2000, from: '+' + KEY, to: '+13175550100' };
    const { result, sends, conv, enroll } = await runHook({
      thread: seedThread([coldMsg, { id: 'in-jane', dir: 'in', body: JANE, at: 2000, from: '+' + KEY, to: '+13175550100' }]),
      enrollment: { key: KEY, phone: '+' + KEY, market: 'indianapolis', tags: [] },
      inbound,
    });
    assert.equal(result.action, 'sealed-opt-out');
    assert.equal(result.keyword, 'DECEASED');
    assert.equal(sends.length, 1);
    assert.equal(sends[0].body, CONDOLENCE);
    assert.equal(sends[0].to, '+' + KEY);
    const rec = enroll.data.get(KEY);
    assert.equal(rec.dnd, true);
    assert.ok(rec.tags.includes('dnc'));
    const th = conv.data.get(KEY);
    assert.equal(th.dnd, true);
    assert.equal(th.messages.filter((m) => m.dir === 'out' && m.body === CONDOLENCE).length, 1);
  });

  await at('wife passed away: one condolence + seal', async () => {
    const body = 'my wife passed away last month';
    const { sends, enroll } = await runHook({
      thread: seedThread([coldMsg, { id: 'in-2', dir: 'in', body, at: 2000, from: '+' + KEY, to: '+13175550100' }]),
      enrollment: { key: KEY, phone: '+' + KEY, market: 'indianapolis', tags: [] },
      inbound: { id: 'in-2', body, at: 2000, from: '+' + KEY, to: '+13175550100' },
    });
    assert.equal(sends.length, 1);
    assert.equal(sends[0].body, CONDOLENCE);
    assert.equal(enroll.data.get(KEY).dnd, true);
  });

  await at('second deceased message: no second condolence, stays sealed', async () => {
    const body = 'my mother has passed';
    const prior = { id: 'out-c', dir: 'out', body: CONDOLENCE, status: 'sent', at: 1500, from: '+13175550100', to: '+' + KEY, via: 'bot' };
    const { sends, enroll } = await runHook({
      thread: seedThread([coldMsg, prior, { id: 'in-3', dir: 'in', body, at: 3000, from: '+' + KEY, to: '+13175550100' }]),
      enrollment: { key: KEY, phone: '+' + KEY, market: 'indianapolis', tags: ['dnc'], dnd: true },
      inbound: { id: 'in-3', body, at: 3000, from: '+' + KEY, to: '+13175550100' },
    });
    assert.equal(sends.length, 0);
    assert.equal(enroll.data.get(KEY).dnd, true);
  });

  await at('already sealed before deceased report: silence, no condolence', async () => {
    const body = 'my dad died';
    const { sends } = await runHook({
      thread: seedThread([coldMsg, { id: 'in-4', dir: 'in', body, at: 2000, from: '+' + KEY, to: '+13175550100' }]),
      enrollment: { key: KEY, phone: '+' + KEY, market: 'indianapolis', tags: ['dnc'], dnd: true },
      inbound: { id: 'in-4', body, at: 2000, from: '+' + KEY, to: '+13175550100' },
    });
    assert.equal(sends.length, 0);
  });

  await at('condolence send failure: seal still lands', async () => {
    const body = 'the owner is deceased';
    const { result, enroll, conv } = await runHook({
      thread: seedThread([coldMsg, { id: 'in-5', dir: 'in', body, at: 2000, from: '+' + KEY, to: '+13175550100' }]),
      enrollment: { key: KEY, phone: '+' + KEY, market: 'indianapolis', tags: [] },
      inbound: { id: 'in-5', body, at: 2000, from: '+' + KEY, to: '+13175550100' },
      sendImpl: async () => { throw new Error('carrier down'); },
    });
    assert.equal(result.action, 'sealed-opt-out');
    assert.equal(enroll.data.get(KEY).dnd, true);
    assert.ok(enroll.data.get(KEY).tags.includes('dnc'));
    assert.equal(conv.data.get(KEY).dnd, true);
  });

  await at('benign passed inspection: no condolence, no seal (adapter keyword null)', async () => {
    assert.equal(hook._test.optOutKeyword('the house passed inspection'), null);
    assert.equal(hook._test.condolenceAlreadyHandled(seedThread([coldMsg])), false);
  });

  await at('opt-out only (STOP): silent seal, no condolence', async () => {
    const { sends, enroll } = await runHook({
      thread: seedThread([coldMsg, { id: 'in-6', dir: 'in', body: 'STOP', at: 2000, from: '+' + KEY, to: '+13175550100' }]),
      enrollment: { key: KEY, phone: '+' + KEY, market: 'indianapolis', tags: [] },
      inbound: { id: 'in-6', body: 'STOP', at: 2000, from: '+' + KEY, to: '+13175550100' },
    });
    assert.equal(sends.length, 0);
    assert.equal(enroll.data.get(KEY).dnd, true);
  });

  console.log(`\nbot-deceased-regression: ${n}/${n} passed`);
})().catch((e) => { console.error(e); process.exit(1); });
