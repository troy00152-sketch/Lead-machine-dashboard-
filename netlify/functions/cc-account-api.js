// netlify/functions/cc-account-api.js
// Signed-in person + avatar (Dec 10, 2026). Identity comes from the
// gate session (cc-auth userId) — never from the request body, so a
// session can only ever read/write its OWN profile; naming somebody
// else is 403. Profiles: Netlify Blobs 'cc-user-profiles',
// key 'user-<id>' -> {id, avatarDataUrl, updatedAt}.
//   GET  ?action=me                  -> {ok, user:{id,name,role,avatarUrl}}
//   POST {action:'set-avatar'|'upload-avatar', dataUrl|avatar}
//        JPEG data URL only, <=512KB decoded, JPEG magic bytes
//        checked server-side (the client crops to 256x256).
//   POST {action:'remove-avatar'}
// Logout is the gate's /__logout (it owns the HttpOnly cookies).
'use strict';
const ccAuth = require('./cc-auth');
let blobs = null;
try { blobs = require('@netlify/blobs'); } catch (e) { blobs = null; }
const PEOPLE = {
  troy: { id: 'troy', name: 'Troy Thomas', role: 'owner' },
  paula: { id: 'paula', name: 'Paula Thomas', role: 'owner' },
  irish: { id: 'irish', name: 'Irish', role: 'calling' },
};
const MAX_BYTES = 512 * 1024;
let storeFactory = null;
function makeStore(event) {
  if (storeFactory) return storeFactory('cc-user-profiles');
  if (!blobs) throw new Error('The @netlify/blobs module is not installed.');
  try { if (typeof blobs.connectLambda === 'function' && event) blobs.connectLambda(event); } catch (e) {}
  return blobs.getStore('cc-user-profiles');
}
const JSON_HEADERS = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' };
const json = (s, o) => ({ statusCode: s, headers: JSON_HEADERS, body: JSON.stringify(o) });

function validateAvatar(v) {
  const s = String(v == null ? '' : v).trim();
  const m = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(s);
  if (!m) return { error: 'Avatar must be a JPEG image.' };
  let buf;
  try { buf = Buffer.from(m[1], 'base64'); } catch (e) { return { error: 'Avatar image could not be read.' }; }
  if (!buf.length || buf.length > MAX_BYTES) return { error: 'Avatar image is too large (512KB max).' };
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8 || buf[2] !== 0xff) {
    return { error: 'Avatar must be a real JPEG image.' };
  }
  // Re-encode from the decoded bytes: what is stored is exactly what
  // was validated, never the raw request string.
  return { dataUrl: 'data:image/jpeg;base64,' + buf.toString('base64'), bytes: buf.length };
}

exports.handler = async (event) => {
  try {
    if (event.httpMethod === 'OPTIONS') return json(200, {});
    const id = ccAuth.userId(event);
    if (!id || !PEOPLE[id]) return json(401, { error: 'Not signed in — open the dashboard and sign in first.' });
    const params = event.queryStringParameters || {};
    let body = {};
    if (event.body) { try { body = JSON.parse(event.body); } catch (e) { return json(400, { error: 'Bad JSON body.' }); } }
    const action = params.action || body.action || 'me';
    const named = String(body.userId || body.user || params.userId || '').trim().toLowerCase();
    if (named && named !== id) return json(403, { error: 'You can only change your own profile.' });
    const s = makeStore(event);
    const key = 'user-' + id;
    async function me() {
      let rec = null;
      try { rec = await s.get(key, { type: 'json' }); } catch (e) { rec = null; }
      const avatarUrl = rec && typeof rec.avatarDataUrl === 'string' ? rec.avatarDataUrl : '';
      return { ok: true, user: { ...PEOPLE[id], avatarUrl, avatar: avatarUrl } };
    }
    if (action === 'me') return json(200, await me());
    if (action === 'set-avatar' || action === 'upload-avatar') {
      const v = validateAvatar(body.dataUrl != null ? body.dataUrl : body.avatar);
      if (v.error) return json(400, { error: v.error });
      await s.set(key, JSON.stringify({ id, avatarDataUrl: v.dataUrl, updatedAt: Date.now() }), { contentType: 'application/json' });
      return json(200, await me());
    }
    if (action === 'remove-avatar') {
      await s.set(key, JSON.stringify({ id, avatarDataUrl: '', updatedAt: Date.now() }), { contentType: 'application/json' });
      return json(200, await me());
    }
    return json(400, { error: 'Unknown action.' });
  } catch (e) {
    return json(503, { error: 'Account storage is not ready yet', detail: String((e && e.message) || e).slice(0, 200) });
  }
};
exports._test = { validateAvatar, PEOPLE, MAX_BYTES, setStoreFactory(fn) { storeFactory = fn || null; } };
