// second-brain-p3-regression.js — Phase 3: Deal Sheet numbers sync,
// brief on top, bid dedupe/delete, SOP Copilot roles, CEO Audit.
'use strict';
const fs = require('fs');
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
    rooms = fakeStore(), photos = fakeStore(), buyers = fakeStore(),
    sop = fakeStore(), auditStore = fakeStore();
  lib._test.setStoreFactory(() => dossier);
  lib._test.setNotifStoreFactory(() => notif);
  lib._test.setBuyerStoreFactory(() => buyers);
  lib._test.setSopStoreFactory(() => sop);
  let pushes = [];
  lib._test.setPush({ sendToAll: async (p) => { pushes.push(p); return { sent: 1 }; } });
  api._test.setStore('cc-conversations', () => conv);
  api._test.setStore('deal-rooms', () => rooms);
  api._test.setStore('seller-photos', () => photos);
  api._test.setStore('cc-buyer-activity', () => buyers);
  api._test.setStore('cc-ceo-audit', () => auditStore);
  api._test.setRouter({ complete: async () => ({ ok: false, status: 'capped' }) });

  const ADDR = '2224 W 44th St, Jacksonville, FL 32209';
  await rooms.set('deal:index', JSON.stringify({ ids: ['d1'] }));
  await rooms.set('deal:d1', JSON.stringify({ address: ADDR, askingPrice: 49000, arv: 110000, estRepairs: 23000, createdAt: Date.now() - 11 * 86400000 }));
  await rooms.set('deal:d1:offers', JSON.stringify([]));
  await rooms.set('deal:d1:walkthroughs', JSON.stringify([]));

  // numbers sync: ARV 110K, verified repairs 23K, tier 70% -> MAO 60900, LAO 42630
  let tl = await api._test.mergedTimeline(ADDR, '', null);
  check('numbers arv from deal room labeled', tl.numbers.arv === 110000 && /Deal-room/.test(tl.numbers.arvSource));
  check('numbers repairs verified 23K labeled', tl.numbers.repairs === 23000 && /Verified/.test(tl.numbers.repairsSource));
  check('MAO tier math (110-23)*70%', tl.numbers.mao === 60900);
  check('LAO 70% of MAO', tl.numbers.lao === 42630);

  // standard repairs when none verified
  await rooms.set('deal:d1', JSON.stringify({ address: ADDR, askingPrice: 49000, arv: 110000, createdAt: 1000 }));
  tl = await api._test.mergedTimeline(ADDR, '', null);
  check('standard 30K repairs labeled', tl.numbers.repairs === 30000 && /Standard/.test(tl.numbers.repairsSource) && tl.numbers.mao === 56000);
  await rooms.set('deal:d1', JSON.stringify({ address: ADDR, askingPrice: 49000, arv: 110000, estRepairs: 23000, createdAt: Date.now() - 11 * 86400000 }));

  // saved sold comps surface, never invented
  await lib.appendEvent(ADDR, { type: 'underwriting', source: 'olive', title: 'OLIVE comps', body: 'x',
    meta: { arv: 110000, repairs: 23000, comps: [{ address: '1 A St', date: '2026-11-01', amount: 108000 }] } }, null);
  tl = await api._test.mergedTimeline(ADDR, '', null);
  check('saved comps returned + OLIVE source', tl.comps.length === 1 && /OLIVE/.test(tl.numbers.arvSource));

  // bid dedupe within 5 min + cleanup of pre-existing duplicate
  const t0 = Date.now();
  let r = await lib.logBuyerActivity({ buyerPhone: '9045020985', address: ADDR, kind: 'bid', amount: 40000, at: t0 }, null);
  check('first 0985 bid logged', !r.deduped);
  r = await lib.logBuyerActivity({ buyerPhone: '9045020985', address: ADDR, kind: 'bid', amount: 40000, at: t0 + 28000 }, null);
  check('identical bid 28s later deduped', r.deduped === true);
  r = await lib.logBuyerActivity({ buyerPhone: '9045020985', address: ADDR, kind: 'bid', amount: 41000, at: t0 + 60000 }, null);
  check('different amount not deduped', !r.deduped);
  // force a legacy duplicate straight into store, then cleanup keeps one
  const cur = JSON.parse(buyers.map.get('buyer:9045020985'));
  cur.activity.push({ id: 'legacy-dupe', at: t0 + 10000, kind: 'bid', buyerPhone: '9045020985', address: ADDR, addressKey: lib.dossierKey(ADDR), amount: 40000, note: '', source: 'manual' });
  buyers.map.set('buyer:9045020985', JSON.stringify(cur));
  let dd = await lib.dedupeBuyerActivity(ADDR, null);
  check('dedupe cleanup removes legacy dupe', dd.removed === 1);
  dd = await lib.dedupeBuyerActivity(ADDR, null);
  check('dedupe cleanup idempotent', dd.removed === 0);
  const after = JSON.parse(buyers.map.get('buyer:9045020985'));
  check('0985 single 40K remains', after.activity.filter((a) => a.amount === 40000).length === 1);
  // delete bid both ways
  const delId = after.activity.find((a) => a.amount === 41000).id;
  check('delete-bid works', (await lib.deleteBuyerActivity('9045020985', '', delId, null)).deleted === true);
  check('delete-bid again no-op', (await lib.deleteBuyerActivity('9045020985', '', delId, null)).deleted === false);

  // SOP roles
  check('cold-caller cannot see contracts SOP', !lib.sopSearch(lib.SOP_SEED, 'legal description contract', 'cold-caller').some((e) => e.id === 'sop-contracts'));
  check('contracts sees legal lock', lib.sopSearch(lib.SOP_SEED, 'legal description', 'contracts').some((e) => e.id === 'sop-contracts'));
  check('dispo sees buyer rules, not Halima label', lib.sopSearch(lib.SOP_SEED, 'wholesalers contract price', 'dispo').some((e) => e.id === 'sop-dispo'));
  check('admin sees all', lib.SOP_SEED.every((e) => lib.sopVisible(e, 'admin')));
  check('OH/MO labeled inactive', /PAUSED/.test(lib.SOP_SEED.find((e) => e.id === 'sop-title-oh-mo').body));
  let ask = await api._test.sopAsk({ role: 'cold-caller', question: 'seller firm price objection' }, { headers: {} });
  check('sop-ask fallback extractive + role', ask.role === 'cold-caller' && ask.answer.length > 20 && ask.source === 'sop-kb');
  const saved = await lib.sopSave({ title: 'Probate heir out of state', body: 'Get heirship affidavit, mail signing link.', roles: ['contracts', 'admin'], markets: ['FL'] }, null);
  check('save winning response', saved.id.startsWith('sop-'));
  check('saved SOP searchable', lib.sopSearch(await lib.sopLoad(null), 'probate heir', 'contracts').some((e) => e.id === saved.id));

  // CEO audit 4 sections + stored + alert
  const audit = await api._test.runCeoAudit(null, {});
  check('audit bottlenecks day-11 + buyer target', audit.sections.bottlenecks.some((x) => /day 11/.test(x)) && audit.sections.bottlenecks.some((x) => /20/.test(x)));
  check('audit roi honest gap', audit.sections.roi.some((x) => /honest gap/.test(x)));
  check('audit accuracy OLIVE vs bids', audit.sections.accuracy.some((x) => /2224/.test(x) && /\$40,000/.test(x)));
  check('audit top5', audit.sections.top5.length === 5);
  check('audit email draft not sent', audit.email.status === 'draft-stored-not-sent');
  check('audit stored latest', JSON.parse(auditStore.map.get('latest')).id === audit.id);
  check('audit alerted Troy bell+push', pushes.length >= 1);

  // UI wiring checks (click-test both ways in markup)
  const cc = fs.readFileSync('command-center.html', 'utf8');
  const convHtml = fs.readFileSync('conversations.html', 'utf8');
  const idx = fs.readFileSync('index.html', 'utf8');
  check('brief mounts at TOP (insertBefore firstChild)', /insertBefore\(host,modal\.firstChild\)/.test(cc));
  check('header ids dsArv/dsMao/dsLao/dsRepairs', ['dsArv', 'dsMao', 'dsLao', 'dsRepairs'].every((i) => cc.includes('id="' + i + '"')));
  check('Analyze button wired to analyzeSubject', /dsAnalyzeBtn/.test(cc) && /analyzeSubject\(\)/.test(cc));
  check('delete buttons wired', /data-sb-del-bid/.test(cc) && /sbDeleteEvent/.test(cc));
  check('timeline toggle both ways', /Hide timeline/.test(cc) && /Show timeline/.test(cc));
  for (const [name, html] of [['command-center', cc], ['conversations', convHtml], ['index', idx]]) {
    check(name + ' SOP drawer open/close', /sb3SopBtn/.test(html) && /sb3Close/.test(html) && /sop-ask/.test(html) && /sop-save/.test(html));
    check(name + ' audit run/latest', /audit-run/.test(html) && /audit-latest/.test(html));
  }
  check('scheduled function exists', fs.existsSync('netlify/functions/cc-ceo-audit-scheduled.js'));
  check('netlify schedule Sunday 8PM EST', /cc-ceo-audit-scheduled/.test(fs.readFileSync('netlify.toml', 'utf8')));

  console.log('\n' + pass + '/' + (pass + fail) + ' passed');
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
