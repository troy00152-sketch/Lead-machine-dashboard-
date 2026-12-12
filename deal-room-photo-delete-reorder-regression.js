// Deal Rooms photo delete/reorder — Dec 12, 2026.
// Native confirm() auto-cancelled in automation browser made glare
// photos undeletable in the 2224 room. Two-tap arm replaces confirm;
// ◀ ▶ reorder persists via admin reorderPhotos (exact permutation).
// Run: node deal-room-photo-delete-reorder-regression.js
'use strict';
const fs = require('fs');
const path = require('path');
const api = require('./netlify/functions/deals-api.js')._test;

let pass = 0, fail = 0;
function check(name, cond) {
  if (cond) { pass++; console.log('  ok  ' + name); }
  else { fail++; console.log('FAIL  ' + name); }
}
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
  arv: 115000, askingPrice: 52900, estRepairs: 23000, mao: 50000, viewCount: 3,
  photos: [
    { id: 'p_clean_front', caption: 'Front', isCover: true },
    { id: 'p_glare_front', caption: '', isCover: false },
    { id: 'p_glare_side', caption: '', isCover: false },
    { id: 'p_interior', caption: 'Kitchen', isCover: false },
    { id: 'p_clean_side', caption: 'Side', isCover: false },
  ],
  createdAt: 1, updatedAt: 1,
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
const ids = (s) => readDeal(s).photos.map(p => p.id);

(async () => {
  // reorder: move clean side to position 2 (index 1)
  let s = seeded();
  let r = await api.adminReorderPhotos(s, {
    id: 'dl_test',
    photoIds: ['p_clean_front', 'p_clean_side', 'p_glare_front', 'p_glare_side', 'p_interior'],
  });
  check('reorder ok', r.statusCode === 200);
  check('clean side now 2nd', ids(s)[1] === 'p_clean_side');
  check('clean front still cover 1st', ids(s)[0] === 'p_clean_front' && readDeal(s).photos[0].isCover);
  check('numbers untouched', readDeal(s).askingPrice === 52900 && readDeal(s).arv === 115000 && readDeal(s).estRepairs === 23000);

  // reorder rejects non-permutations whole
  s = seeded();
  r = await api.adminReorderPhotos(s, { id: 'dl_test', photoIds: ['p_clean_front'] });
  check('short list rejected', r.statusCode === 400 && ids(s).length === 5 && ids(s)[1] === 'p_glare_front');
  r = await api.adminReorderPhotos(s, { id: 'dl_test', photoIds: ['p_clean_front','p_clean_front','p_glare_side','p_interior','p_clean_side'] });
  check('dupe rejected', r.statusCode === 400);
  r = await api.adminReorderPhotos(s, { id: 'dl_test', photoIds: ['p_clean_front','p_nope','p_glare_side','p_interior','p_clean_side'] });
  check('unknown id rejected', r.statusCode === 400);
  r = await api.adminReorderPhotos(s, { id: 'dl_missing', photoIds: [] });
  check('missing deal 404', r.statusCode === 404);
  r = await api.adminReorderPhotos(s, { id: 'dl_test' });
  check('missing photoIds 400', r.statusCode === 400);

  // delete glare pair after reorder -> clean front, clean side, interior
  s = seeded();
  await api.adminReorderPhotos(s, { id: 'dl_test', photoIds: ['p_clean_front','p_clean_side','p_glare_front','p_glare_side','p_interior'] });
  r = await api.adminDeletePhoto(s, { id: 'dl_test', photoId: 'p_glare_front' });
  check('delete glare front ok', r.statusCode === 200 && ids(s).length === 4);
  r = await api.adminDeletePhoto(s, { id: 'dl_test', photoId: 'p_glare_side' });
  check('delete glare side ok', r.statusCode === 200);
  check('final order front/side/interior', ids(s).join(',') === 'p_clean_front,p_clean_side,p_interior');
  check('cover intact', readDeal(s).photos[0].isCover === true);

  // deleting cover promotes first remaining
  s = seeded();
  await api.adminDeletePhoto(s, { id: 'dl_test', photoId: 'p_clean_front' });
  check('cover promoted', readDeal(s).photos[0].isCover === true);

  // index.html wiring: no native confirm in deal-room deletes, arm + arrows
  const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
  const drPhoto = html.slice(html.indexOf('async function drDeletePhoto'), html.indexOf('async function drSetCover'));
  check('drDeletePhoto no confirm()', !drPhoto.includes('confirm('));
  check('drDeletePhoto two-tap arm', drPhoto.includes('Tap again to delete') && drPhoto.includes('drArmedDeletePhotoId'));
  const drRoom = html.slice(html.indexOf('async function drDeleteCurrent'), html.indexOf('async function drRenderOffers'));
  check('drDeleteCurrent no confirm()', !drRoom.includes('confirm('));
  check('drDeleteCurrent two-tap arm', drRoom.includes('Tap again to delete room') && drRoom.includes('drArmedDeleteRoomId'));
  check('move buttons rendered', html.includes('drMovePhoto') && html.includes('◀') && html.includes('▶'));
  check('move posts reorderPhotos', html.includes("action:'reorderPhotos'"));
  check('delete button passes btn', html.includes("drDeletePhoto(\\'' + p.id + '\\',this)"));
  check('room delete passes btn', html.includes('onclick="drDeleteCurrent(this)"'));

  // api wiring
  const apiSrc = fs.readFileSync(path.join(__dirname, 'netlify/functions/deals-api.js'), 'utf8');
  check('reorderPhotos admin action', apiSrc.includes("'reorderPhotos'") && apiSrc.includes('adminReorderPhotos(s, body)'));

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
