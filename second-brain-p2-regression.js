// second-brain-p2-regression.js — Phase 2: Deal Sheet dossier,
// brief numbers wiring, linked-phone attach, buyer bid/strike,
// voice-memo proposed/approve/reject. Click wiring both ways.
'use strict';
const fs = require('fs');
const path = require('path');
const lib = require('./netlify/functions/cc-dossier-lib');
const api = require('./netlify/functions/cc-dossier-api');
let pass = 0, fail = 0;
const check = (n, c) => { if (c) { pass++; console.log('PASS ' + n); } else { fail++; console.log('FAIL ' + n); } };
function fakeStore() {
  const map = new Map();
  return { map,
    async get(k) { return map.has(k) ? JSON.parse(map.get(k)) : null; },
    async set(k, v) { map.set(k, v); },
    async list() { return { blobs: [...map.keys()].map((key) => ({ key })) }; } };
}
(async () => {
  const dossier = fakeStore(), notif = fakeStore(), conv = fakeStore(),
    rooms = fakeStore(), photos = fakeStore(), buyers = fakeStore();
  lib._test.setStoreFactory(() => dossier);
  lib._test.setNotifStoreFactory(() => notif);
  lib._test.setBuyerStoreFactory(() => buyers);
  let pushes = [];
  lib._test.setPush({ sendToAll: async (p) => { pushes.push(p); return { sent: 1 }; } });
  api._test.setStore('cc-conversations', () => conv);
  api._test.setStore('deal-rooms', () => rooms);
  api._test.setStore('seller-photos', () => photos);
  api._test.setRouter({ complete: async () => ({ ok: false, status: 'capped' }) });

  const ADDR = '2224 W 44th St, Jacksonville, FL 32209';
  // deal room with numbers (asking/arv/repairs) — brief must use them
  await rooms.set('deal:index', JSON.stringify({ ids: ['d1'] }));
  await rooms.set('deal:d1', JSON.stringify({ address: ADDR, askingPrice: 49000, arv: 110000, estRepairs: 23000, createdAt: 1000 }));
  await rooms.set('deal:d1:offers', JSON.stringify([]));
  await rooms.set('deal:d1:walkthroughs', JSON.stringify([]));
  // buyer thread with NO property address on contact (0985 case)
  await conv.set('9045020985', JSON.stringify({ messages: [
    { id: 'm1', at: 2000, dir: 'in', kind: 'sms', body: 'I can do 40k' },
    { id: 'm2', at: 3000, dir: 'in', kind: 'voicemail', body: 'voicemail transcript' },
  ] }));

  // before linking: thread must NOT attach (no guessing)
  let tl = await api._test.mergedTimeline(ADDR, '', null);
  check('unlinked buyer thread not attached', !tl.events.some((e) => /40k/.test(e.body || '')));
  check('numbers from deal room', tl.numbers.asking === 49000 && tl.numbers.arv === 110000 && tl.numbers.repairs === 23000);

  // seed exact Dec 14 bids -> links phones
  process.env.GATE_SECRET = 'test-secret';
  const crypto = require('crypto');
  const exp = String(Math.floor(Date.now() / 1000) + 3600);
  const sig = crypto.createHmac('sha256', 'test-secret').update(exp).digest('hex');
  const auth = { headers: { cookie: 'lm_auth=' + exp + '.' + sig } };
  const post = (body) => api.handler(Object.assign({ httpMethod: 'POST', body: JSON.stringify(body) }, auth));
  let r = await post({ action: 'seed-dec14' });
  check('seed ok', r.statusCode === 200 && JSON.parse(r.body).seeded.length === 4);
  r = await post({ action: 'seed-dec14' });
  check('seed idempotent', JSON.parse(r.body).seeded.every((x) => x.deduped));

  tl = await api._test.mergedTimeline(ADDR, '', null);
  check('linked 0985 sms attaches', tl.events.some((e) => /40k/.test(e.body || '')));
  check('linked voicemail attaches', tl.events.some((e) => e.type === 'call'));
  check('bid events on timeline', tl.events.filter((e) => /Buyer (bid|pass|walk)/.test(e.title)).length === 4);

  // brief numbers: fallback must show asking/ARV, never "no numbers", no contract price
  const brief = await api._test.buildBrief(ADDR, '', { contractPrice: 40000 }, null);
  const line4 = brief.lines[3];
  check('brief 4 lines', brief.lines.length === 4);
  check('brief shows asking+ARV', /\$49,000/.test(line4) && /\$110,000/.test(line4));
  check('brief never no-numbers when present', !/No underwriting numbers/.test(line4));
  check('brief floor flag only', /below the \$10/.test(line4) && /deal stays live/.test(line4));

  // strike summary
  const bl = await post({ action: 'bid-list', phones: ['9048590568', '9045020985', '9042405902', '9045711962', '5550001111'] });
  const by = JSON.parse(bl.body).buyers;
  check('jakob strike $40K', by['9048590568'].summary.strikeRange.low === 40000 && by['9048590568'].summary.strikeRange.high === 40000);
  check('0985 last bid behavior', by['9045020985'].summary.lastBehavior.kind === 'bid' && by['9045020985'].summary.lastBehavior.amount === 40000);
  check('brad pass no strike', by['9042405902'].summary.hasHistory && !by['9042405902'].summary.strikeRange);
  check('unknown buyer absent (honest no history)', !by['5550001111']);
  check('victoria boost proven only', by['9048590568'].summary.victoriaBoost > 0);

  // manual bid log + alert Troy only
  pushes = [];
  r = await post({ action: 'bid-log', address: ADDR, buyerName: 'Test Buyer', buyerPhone: '9045551212', kind: 'objection', amount: 38000, note: 'fire damage too heavy', rehabTolerance: 'cosmetic only' });
  check('bid-log ok + push Troy', r.statusCode === 200 && pushes.length === 1 && !/halima/i.test(JSON.stringify(pushes)));

  // voice memo: Gemini stub extract -> proposed, approve writes OLIVE, reject writes nothing
  api._test.setGeminiAudio(async () => ({ transcript: 'Roof 3 years, HVAC 4, repairs about 23000', updated_repair_estimate: 23000, repair_line_items: ['kitchen fire'], roof_age: '3 years', hvac_age: '4 years', property_condition_notes: 'light fire damage kitchen', access_instructions: 'lockbox' }));
  r = await post({ action: 'voice-memo', address: ADDR, audioBase64: 'AAAA', mimeType: 'audio/webm' });
  const vm = JSON.parse(r.body);
  check('voice proposed pending', vm.event.meta.status === 'pending');
  check('voice recalc MAO/LAO', vm.event.meta.proposed.mao === Math.round((110000 - 23000) * 0.70) && vm.event.meta.proposed.lao === Math.round(vm.event.meta.proposed.mao * 0.7));
  check('victoria draft not sent, no contract price', /not sent/.test(vm.event.meta.victoriaDraft) && !/40,000/.test(vm.event.meta.victoriaDraft));
  r = await post({ action: 'voice-decide', address: ADDR, id: vm.event.id, decision: 'approve' });
  check('approve writes underwriting', JSON.parse(r.body).underwriting && JSON.parse(r.body).status === 'approved');
  r = await post({ action: 'voice-decide', address: ADDR, id: vm.event.id, decision: 'approve' });
  check('double approve blocked', JSON.parse(r.body).decided === false);
  r = await post({ action: 'voice-memo', address: ADDR, audioBase64: 'AAAA', mimeType: 'audio/webm' });
  const vm2 = JSON.parse(r.body);
  r = await post({ action: 'voice-decide', address: ADDR, id: vm2.event.id, decision: 'reject' });
  check('reject no underwriting', JSON.parse(r.body).status === 'rejected' && !JSON.parse(r.body).underwriting);
  check('recalc tiers', api._test.recalc(110000, 30000).mao === 56000 && api._test.recalc(150000, 30000).mao === 96000);

  // UI wiring both ways (source-level click test)
  const cc = fs.readFileSync(path.join(__dirname, 'command-center.html'), 'utf8');
  const convHtml = fs.readFileSync(path.join(__dirname, 'conversations.html'), 'utf8');
  const idx = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
  check('deal sheet mounts dossier', /sbMount\(sheet\)/.test(cc) && /id='sbDossier'/.test(cc));
  check('deal sheet brief+toggle+note+bid+record', ['sbBriefBtn', 'sbToggleBtn', 'sbNoteBtn', 'sbBidBtn', 'sbRecordBtn', 'sbAudioFile'].every((x) => cc.includes(x)));
  check('toggle both ways cc', /showTimeline=!sbState\.showTimeline/.test(cc) && /Hide timeline/.test(cc) && /Show timeline/.test(cc));
  check('approve+reject wired cc', /data-sb-approve/.test(cc) && /data-sb-reject/.test(cc));
  check('conversations record+upload+decide', ['btnDossierRecord', 'dossierAudioFile', 'data-voice-approve', 'data-voice-reject'].every((x) => convHtml.includes(x)));
  check('buyer match strike line', /bmStrike-/.test(idx) && /Proven Strike Range/.test(idx) && /no bid history yet/.test(idx));
  check('no halima in new UI', !/halima/i.test(cc.slice(cc.indexOf('Second Brain Phase 2'), cc.indexOf('function dealSheetCompsFor'))));

  console.log('\n' + pass + '/' + (pass + fail) + ' passed');
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
