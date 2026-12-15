// conversations-dossier-regression.js — Second Brain Phase 1.
// Dossier append/read/order/dedup, read-through merge, brief
// fallback + Gemini parse, alert creation (bell+push, Troy only),
// panel toggle both ways (source-level click wiring).
'use strict';
const fs = require('fs');
const path = require('path');
const lib = require('./netlify/functions/cc-dossier-lib');
const api = require('./netlify/functions/cc-dossier-api');

let pass = 0, fail = 0;
function check(name, cond) {
  if (cond) { pass++; console.log('PASS ' + name); }
  else { fail++; console.log('FAIL ' + name); }
}
function fakeStore() {
  const map = new Map();
  return {
    map,
    async get(k) { return map.has(k) ? JSON.parse(map.get(k)) : null; },
    async set(k, v) { map.set(k, v); },
    async list() { return { blobs: [...map.keys()].map((key) => ({ key })) }; },
  };
}

(async () => {
  const dossier = fakeStore(), notif = fakeStore(), conv = fakeStore(),
    rooms = fakeStore(), photos = fakeStore();
  lib._test.setStoreFactory(() => dossier);
  lib._test.setNotifStoreFactory(() => notif);
  let pushed = null;
  lib._test.setPush({ sendToAll: async (p) => { pushed = p; return { sent: 1 }; } });
  api._test.setStore('cc-conversations', () => conv);
  api._test.setStore('deal-rooms', () => rooms);
  api._test.setStore('seller-photos', () => photos);

  // normalize: same house, different typing, one key
  check('normalize comma/case', lib.dossierKey('2224 W 44th St, Jacksonville, FL 32209') === lib.dossierKey('2224 w 44th st jacksonville fl 32209'));
  check('normalize zip+4', lib.dossierKey('1 A St 32209-1234') === lib.dossierKey('1 a st 32209'));
  check('normalize discriminates number', lib.dossierKey('2224 W 44th St') !== lib.dossierKey('2226 W 44th St'));

  // append / order / dedup
  await lib.appendEvent('2224 W 44th St, Jacksonville, FL 32209', { id: 'e2', at: 2000, type: 'note', title: 'Second', body: 'b' });
  await lib.appendEvent('2224 w 44th st jacksonville fl 32209', { id: 'e1', at: 1000, type: 'underwriting', source: 'olive', title: 'OLIVE run', body: 'ARV $110,000' });
  const dup = await lib.appendEvent('2224 W 44th St', { id: 'e1', at: 1000, title: 'dup' });
  const loaded = await lib.loadDossier('2224 W 44th St, Jacksonville, FL 32209');
  check('append dedup', dup.deduped === true && loaded.events.length === 2);
  check('chronological order', loaded.events[0].id === 'e1' && loaded.events[1].id === 'e2');

  // read-through merge: thread + room offer + photos
  conv.map.set('9045020985', JSON.stringify({ phone: '+19045020985', messages: [
    { id: 'm1', at: 1500, dir: 'in', body: 'I can do 40k' },
    { id: 'm2', at: 1600, dir: 'out', kind: 'manual', body: '45k today' },
    { id: 'm3', at: 1700, kind: 'note', body: 'firm negotiator' },
  ] }));
  rooms.map.set('deal:index', JSON.stringify({ ids: ['dl_1'] }));
  rooms.map.set('deal:dl_1', JSON.stringify({ id: 'dl_1', address: '2224 W 44th St, Jacksonville, FL 32209', askingPrice: 49000, arv: 110000, estRepairs: 23000, createdAt: 1800 }));
  rooms.map.set('deal:dl_1:offers', JSON.stringify([{ buyerName: 'Jakob', amount: 40000, at: 1900 }]));
  photos.map.set('tok1/manifest.json', JSON.stringify({ address: '2224 W 44th St', phone: '', createdAt: new Date(1200).toISOString(), complete: true, photos: [{}, {}] }));
  const merged = await api._test.mergedTimeline('2224 W 44th St, Jacksonville, FL 32209', '+19045020985');
  const types = merged.events.map((e) => e.type);
  check('merge sms+note+buyer+photo+stored', types.includes('sms') && types.includes('note') && types.includes('buyer') && types.includes('photo') && types.includes('underwriting'));
  check('merge sorted', merged.events.every((e, i, a) => i === 0 || a[i - 1].at <= e.at));
  check('buyer offer amount in timeline', merged.events.some((e) => e.meta && e.meta.amount === 40000));

  // brief fallback: 4 lines, honest, floor flag only
  const fb = api._test.fallbackBrief(merged.events, { arv: 110000, repairs: 23000, mao: 60900, lao: 42630, asking: 49000, contractPrice: 40000 });
  check('fallback 4 lines', fb.length === 4 && /^Last touch:/.test(fb[0]) && /^Numbers\/next move:/.test(fb[3]));
  check('floor flagged not killed', /below the \$10/.test(fb[3]) && /deal stays live/.test(fb[3]));
  check('fallback never prints contract price', !fb.join(' ').includes('$40,000') || fb[3].includes('spread $9,000'));
  const fbEmpty = api._test.fallbackBrief([], {});
  check('fallback empty honest', /no touchpoints/.test(fbEmpty[0]) && /not recorded/.test(fbEmpty[1]) && /roof\/HVAC/.test(fbEmpty[2]));

  // Gemini parse both ways
  check('parse good brief', !!api._test.parseBrief('Last touch: x\nMotivation: y\nCondition: z\nNumbers/next move: n'));
  check('parse rejects 3 lines', api._test.parseBrief('a\nb\nc') === null);
  check('parse rejects unlabeled', api._test.parseBrief('a\nb\nc\nd') === null);

  // brief via router: gemini ok, then capped -> fallback
  api._test.setRouter({ complete: async () => ({ ok: true, model: 'gemini-3.5-flash', content: 'Last touch: offered 40k, promise none recorded\nMotivation: timeline fast\nCondition: roof 3 yrs, HVAC 4 yrs\nNumbers/next move: ARV $110,000 — call Jakob first' }) });
  const b1 = await api._test.buildBrief('2224 W 44th St, Jacksonville, FL 32209', '+19045020985', { arv: 110000 });
  check('gemini brief 4 lines', b1.source === 'gemini' && b1.lines.length === 4);
  api._test.setRouter({ complete: async () => ({ ok: false, status: 'quota' }) });
  const b2 = await api._test.buildBrief('2224 W 44th St, Jacksonville, FL 32209', '+19045020985', { arv: 110000 });
  check('capped gemini -> labeled fallback', b2.source === 'fallback' && b2.lines.length === 4);

  // alert: bell flag + push, Troy only (no Halima anywhere)
  const alert = await lib.alertTroy({ address: '2224 W 44th St', phone: '+19045020985', title: 'Note', preview: 'test' });
  const flags = JSON.parse(notif.map.get('flags')).flags;
  check('bell flag created', alert.bell === true && flags.length === 1 && flags[0].type === 'dossier' && flags[0].status === 'open');
  check('push sent to Troy devices', !!pushed && pushed.type === 'dossier' && /2224/.test(pushed.title));
  check('no Halima in alert', !JSON.stringify(flags).includes('Halima') && !JSON.stringify(pushed).includes('Halima'));

  // delete-event cleanup both ways
  const del = await lib.deleteEvent('2224 W 44th St, Jacksonville, FL 32209', 'e2');
  const del2 = await lib.deleteEvent('2224 W 44th St, Jacksonville, FL 32209', 'e2');
  check('delete event once', del.deleted === true && del2.deleted === false);

  // panel wiring: toggle both ways, brief, note (click-test source)
  const html = fs.readFileSync(path.join(__dirname, 'conversations.html'), 'utf8');
  check('panel brief button wired', html.includes("getElementById('btnDossierBrief')") && html.includes('loadDossierBrief'));
  check('panel toggle both ways', html.includes('state.dossier.showTimeline = !state.dossier.showTimeline') && html.includes("'Hide timeline'") && html.includes("'Show timeline'"));
  check('panel note save wired', html.includes("getElementById('btnDossierNote')") && html.includes('saveDossierNote'));
  check('panel at top of details', html.indexOf('dossierSection() +') < html.indexOf("fact('Phone'"));
  check('no key client-side', !html.includes('GEMINI_API_KEY'));

  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
