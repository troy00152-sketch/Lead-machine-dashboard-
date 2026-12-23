// Dec 23, 2026: 8 AM rescue never fired (Yusuf Abdullah Tue 9:57 PM
// "Make an offer", Jasper Kiel Tue 11:05 PM). Root cause: the
// after-hours bot-local entry counted as a bot DECISION, so the retry
// drain dropped the rescue queue entry and processInbound returned
// 'already-evaluated'. After-hours is a deferral, not a decision.
'use strict';
const assert = require('assert');
const path = require('path');
const SRC = path.join(__dirname, '..');
const hook = require(path.join(SRC, 'netlify/functions/cc-bot-hook.js'));
const sweep = require(path.join(SRC, 'netlify/functions/cc-inbound-sweep.js'));
let pass = 0; const ok = (c, m) => { assert.ok(c, m); pass++; console.log('ok -', m); };

// Yusuf shape: Tue Dec 22 9:57 PM ET = Dec 23 02:57 UTC; Wed 8:05 AM ET = 13:05 UTC
const tue2157 = Date.UTC(2026, 11, 23, 2, 57), wed0805 = Date.UTC(2026, 11, 23, 13, 5);
const yusuf = {
  messages: [{ id: 'y1', dir: 'in', body: 'Make an offer', at: tue2157 }],
  botLog: [{ messageId: 'y1', type: 'bot-local', decision: 'bot-local: after-hours', at: tue2157 + 5000 }],
};
ok(hook.isBotDecisionEntry(yusuf.botLog[0]) === false, 'after-hours entry is not a bot decision');
ok(hook.hasBotDecisionFor(yusuf, yusuf.messages[0]) === false, 'drain/hook dedupe does not swallow after-hours inbound');
ok(sweep._test.preHoursRescueEligible(yusuf, yusuf.messages[0], wed0805) === true, 'Yusuf rescue-eligible Wed 8:05 AM');
// Jasper shape: Tue 11:05 PM ET = Dec 23 04:05 UTC, with sweep trails from a prior enqueue attempt
const tue2305 = Date.UTC(2026, 11, 23, 4, 5);
const jasper = {
  messages: [{ id: 'j1', dir: 'in', body: 'ok', at: tue2305 }],
  botLog: [
    { messageId: 'j1', type: 'bot-local', decision: 'bot-local: after-hours', at: tue2305 + 5000 },
    { messageId: 'j1', type: 'bot-missed', decision: 'bot-missed: sweep found unevaluated inbound — queued for retry', at: wed0805 },
    { messageId: 'j1', type: 'already-evaluated', decision: 'already-evaluated: clause a (bot already decided this inbound)', at: wed0805 + 60000 },
  ],
};
ok(sweep._test.preHoursRescueEligible(jasper, jasper.messages[0], wed0805 + 120000) === true, 'sweep trails do not disqualify rescue');
// Real decisions still dedupe / block rescue
const replied = { messages: yusuf.messages, botLog: [{ messageId: 'y1', type: 'bot-local', decision: 'bot-local: amber-replied' }] };
ok(hook.hasBotDecisionFor(replied, replied.messages[0]) === true, 'real reply decision still dedupes');
ok(sweep._test.preHoursRescueEligible(replied, replied.messages[0], wed0805) === false, 'decided inbound not rescued');
const sealed = { messages: yusuf.messages, botLog: [{ messageId: 'y1', type: 'opt-out-seal', decision: 'sealed: opt-out' }] };
ok(sweep._test.preHoursRescueEligible(sealed, sealed.messages[0], wed0805) === false, 'sealed inbound not rescued');

(async () => {
  const store = () => { const m = new Map(); return { _m: m, async get(k) { return m.has(k) ? JSON.parse(m.get(k)) : null; }, async set(k, v) { m.set(k, v); }, async delete(k) { m.delete(k); }, async list() { return { blobs: [...m.keys()].map(key => ({ key })) }; } }; };
  const q = store(), conv = store();
  await conv.set('index', JSON.stringify({ threads: { t1: { lastAt: tue2157 } } }));
  await conv.set('t1', JSON.stringify(yusuf));
  sweep._test.setBotRetryStores({ retryQueue: q, conversations: conv });
  const s = await sweep._test.sweepUnevaluatedInbounds({}, { now: wed0805 });
  sweep._test.setBotRetryStores(null);
  ok(s.enqueued === 1 && q._m.has('y1'), 'sweep enqueues Yusuf at 8:05 AM');
  console.log(`\n${pass}/${pass} PASS`);
})().catch(e => { console.error(e); process.exit(1); });
