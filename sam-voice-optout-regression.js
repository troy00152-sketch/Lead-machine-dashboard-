// sam-voice-optout-regression.js — Dec 12, 2026 (Annerose Strodtbeck)
// Sam voice call 1:48 PM ET: note said "property is not for sale and
// requested that the agent not call them again" — thread NOT sealed.
// Voice not-for-sale / don't-call-again / opt-out must seal DNC same
// as a text opt-out. Real post_call_transcription shape, fake stores.
'use strict';
const store = require('./netlify/functions/cc-sam-store');
const webhook = require('./netlify/functions/cc-sam-webhook');

let pass = 0, fail = 0;
function ok(cond, label) {
  if (cond) { pass++; } else { fail++; console.log('FAIL:', label); }
}

function freshStores() {
  const data = { 'cc-conversations': new Map(), 'cc-enrollments': new Map() };
  store._test.setStoreFactory((name) => ({
    async get(key) { const v = data[name].get(key); return v ? JSON.parse(v) : null; },
    async set(key, val) { data[name].set(key, val); },
  }));
  return data;
}
function seed(data, key) {
  data['cc-conversations'].set(key, JSON.stringify({
    key, phone: '+13175550142', name: 'ANNEROSE STRODTBECK', market: 'indianapolis',
    messages: [{ id: 'm1', dir: 'out', body: 'Hi ANNEROSE…', at: 1 }], unread: 0,
  }));
  data['cc-enrollments'].set(key, JSON.stringify({
    key, phone: '+13175550142', name: 'ANNEROSE STRODTBECK', market: 'indianapolis',
    tags: ['indianapolis sms'], stage: 'active',
  }));
}
async function runCall(data, key, summary, transcript) {
  seed(data, key);
  webhook._test.setPushLib({ notifyReply: async () => {} });
  webhook._test.setCallApi(null);
  const body = {
    type: 'post_call_transcription',
    data: {
      conversation_id: 'conv-test',
      user_id: key,
      duration_secs: 95,
      analysis: { transcript_summary: summary, call_successful: false },
      transcript: transcript || [],
      metadata: { phone_call: { caller_id: '+13175550142' } },
    },
  };
  const res = await webhook.handler({ body: JSON.stringify(body), headers: {} });
  const enroll = JSON.parse(data['cc-enrollments'].get(key));
  const thread = JSON.parse(data['cc-conversations'].get(key));
  return { res, enroll, thread };
}
const sealed = (e, t) => e.dnd === true && (e.tags || []).includes('dnc') &&
  e.dndChannels && e.dndChannels.sms && e.dndChannels.email && e.dndChannels.call &&
  t.dnd === true && !!e.sealedAt;

(async () => {
  const KEY = '13175550142';
  // 1. Annerose exact summary shape
  let data = freshStores();
  let r = await runCall(data, KEY,
    'The caller stated the property is not for sale and requested that the agent not call them again.');
  ok(r.res.statusCode === 200, 'annerose 200');
  ok(sealed(r.enroll, r.thread), 'annerose sealed all channels + thread.dnd');
  ok(/^sam-voice-/.test(r.enroll.sealReason || ''), 'annerose sealReason sam-voice-*');
  ok(r.thread.messages.some((m) => m.kind === 'note' && /not for sale/.test(m.body)), 'annerose note still appended');

  // 2. Seller transcript turn, neutral summary
  data = freshStores();
  r = await runCall(data, KEY, 'The caller declined.', [
    { role: 'agent', message: 'Hi, this is Sam…' },
    { role: 'user', message: "I'm not selling. Don't call me again." },
  ]);
  ok(sealed(r.enroll, r.thread), 'seller dont-call-again seals');

  // 3. Variants seal
  for (const [label, summary] of [
    ['asked not to be called', 'The seller asked not to be called again.'],
    ['stop calling', 'Caller said stop calling this number.'],
    ['remove from list', 'She asked to be removed from your list.'],
    ['opted out', 'The owner opted out of further calls.'],
    ['wrong number', 'Caller said this is the wrong number.'],
    ['not interested in selling', 'Owner is not interested in selling at this time.'],
    ['do not contact', 'He said do not contact him again.'],
  ]) {
    data = freshStores();
    r = await runCall(data, KEY, summary);
    ok(sealed(r.enroll, r.thread), 'seals: ' + label);
  }

  // 4. Benign stays live
  for (const [label, summary, transcript] of [
    ['booked-ish interested', 'Seller is interested and wants an offer.', []],
    ['call back later', 'Property is not for sale right now; seller said call me back in the spring.', []],
    ['time window', "Seller said don't call before eleven in the morning.", [
      { role: 'user', message: "Don't call before 11, I'm at work." },
    ]],
    ['agent promise only', 'Sam wrapped up politely.', [
      { role: 'agent', message: "Understood, I won't call again. Take care." },
      { role: 'user', message: 'Okay, thanks.' },
    ]],
    ['price talk', 'Seller wants $180,000 and asked Sam to call back tomorrow with numbers.', []],
  ]) {
    data = freshStores();
    r = await runCall(data, KEY, summary, transcript);
    ok(!sealed(r.enroll, r.thread) && r.enroll.dnd !== true, 'stays live: ' + label);
  }

  // 5. Hard opt-out beats callback language
  data = freshStores();
  r = await runCall(data, KEY, 'Seller said do not call again, no need to call back later.');
  ok(sealed(r.enroll, r.thread), 'hard opt-out beats callback words');

  // 6. detect unit checks
  const d = webhook._test.detectVoiceOptOut;
  ok(d({ analysis: { transcript_summary: 'requested that the agent not call them again' } }) === 'do-not-call', 'detect summary third-person');
  ok(d({ transcript: [{ role: 'agent', message: 'do not call again' }] }) === null, 'agent turn never scanned');
  ok(d({}) === null, 'empty data null');

  store._test.reset(); webhook._test.reset();
  console.log(`sam-voice-optout: ${pass}/${pass + fail}`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
