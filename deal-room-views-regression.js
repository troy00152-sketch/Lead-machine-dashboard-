// Deal room buyer-views badge — editable count + admin opens don't count.
// Troy, Dec 12, 2026: reset 2224 W 44th St badge 30 -> 3; editor had
// no views field. Run: node deal-room-views-regression.js
'use strict';
const fs = require('fs');
const path = require('path');
const api = require('./netlify/functions/deals-api.js')._test;

let pass = 0, fail = 0;
function check(name, cond) {
  if (cond) { pass++; console.log('  ok  ' + name); }
  else { fail++; console.log('FAIL  ' + name); }
}

// in-memory blob store fake (same shape deals-api uses)
function fakeStore(seed) {
  const m = new Map(Object.entries(seed || {}));
  return {
    _m: m,
    async get(k, opts) {
      if (!m.has(k)) return null;
      const v = m.get(k);
      return opts && opts.type === 'json' ? JSON.parse(v) : v;
    },
    async set(k, v) { m.set(k, typeof v === 'string' ? v : String(v)); },
    async delete(k) { m.delete(k); },
    async list({ prefix }) {
      return { blobs: [...m.keys()].filter(k => k.startsWith(prefix)).map(key => ({ key })) };
    },
  };
}
const deal = {
  id: 'dl_test', roomToken: 'tok123', address: '2224 W 44th St, Jacksonville, FL 32209',
  arv: 115000, askingPrice: 52900, estRepairs: 23000, mao: 50000,
  compSummary: 'notes', photos: [], viewCount: 30, createdAt: 1, updatedAt: 1,
};
function seeded() {
  return fakeStore({
    'deal:dl_test': JSON.stringify(deal),
    'room:tok123': JSON.stringify({ id: 'dl_test' }),
    'deal:index': JSON.stringify({ ids: ['dl_test'] }),
    'deal:dl_test:offers': '[]',
  });
}
const readDeal = (s) => JSON.parse(s._m.get('deal:dl_test'));

(async () => {
  // cleanViewCount
  check('cleanViewCount 3 -> 3', api.cleanViewCount(3) === 3);
  check('cleanViewCount "3" -> 3', api.cleanViewCount('3') === 3);
  check('cleanViewCount 0 -> 0', api.cleanViewCount(0) === 0);
  check('cleanViewCount blank -> null (keep)', api.cleanViewCount('') === null);
  check('cleanViewCount negative -> null', api.cleanViewCount(-5) === null);
  check('cleanViewCount junk -> null', api.cleanViewCount('abc') === null);
  check('cleanViewCount floors', api.cleanViewCount(3.9) === 3);

  // adminUpdate sets exact count, leaves numbers untouched
  let s = seeded();
  let r = await api.adminUpdate(s, { id: 'dl_test', viewCount: 3 });
  check('update 30 -> 3 ok', r.statusCode === 200 && readDeal(s).viewCount === 3);
  check('arv/asking/repairs untouched',
    readDeal(s).arv === 115000 && readDeal(s).askingPrice === 52900 && readDeal(s).estRepairs === 23000);
  check('update echoes viewCount 3', JSON.parse(r.body).viewCount === 3);

  // blank viewCount keeps existing (editor save without touching it)
  s = seeded();
  await api.adminUpdate(s, { id: 'dl_test', viewCount: '' });
  check('blank keeps 30', readDeal(s).viewCount === 30);
  s = seeded();
  await api.adminUpdate(s, { id: 'dl_test', arv: 115000 });
  check('omitted keeps 30', readDeal(s).viewCount === 30);

  // buyer open increments from the set value
  s = seeded();
  await api.adminUpdate(s, { id: 'dl_test', viewCount: 3 });
  r = await api.publicRoom(s, 'tok123', { headers: {} });
  check('buyer open 3 -> 4', readDeal(s).viewCount === 4);
  check('buyer payload shows 4', JSON.parse(r.body).deal.viewCount === 4);
  check('buyer payload never carries mao', !('mao' in JSON.parse(r.body).deal));

  // signed-in admin open does NOT increment
  process.env.GATE_SECRET = 'test-secret';
  const crypto = require('crypto');
  const expiry = String(Math.floor(Date.now() / 1000) + 3600);
  const sig = crypto.createHmac('sha256', 'test-secret').update(expiry).digest('hex');
  s = seeded();
  await api.adminUpdate(s, { id: 'dl_test', viewCount: 3 });
  r = await api.publicRoom(s, 'tok123', { headers: { cookie: `lm_auth=${expiry}.${sig}` } });
  check('admin open keeps 3', readDeal(s).viewCount === 3);
  check('admin payload shows 3', JSON.parse(r.body).deal.viewCount === 3);
  // forged cookie still counts as buyer
  r = await api.publicRoom(s, 'tok123', { headers: { cookie: `lm_auth=${expiry}.deadbeef` } });
  check('forged cookie counts as buyer 3 -> 4', readDeal(s).viewCount === 4);
  delete process.env.GATE_SECRET;

  // editor wiring in index.html
  const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
  check('editor has drViews field', html.includes('id="drViews"'));
  check('save sends viewCount', html.includes("viewCount: document.getElementById('drViews').value"));
  check('edit prefill from d.viewCount', html.includes("document.getElementById('drViews').value = d.viewCount"));
  check('new form clears drViews', html.includes("'drComp','drViews'"));

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
