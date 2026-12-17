// Search fast-find (Dec 17, 2026): Apasra Hayes / Ya Chen / full-name
// misses. Weak substring hits must not stop the enrollment scan or
// outrank the named person; 2-char name queries search; client
// match is token order-proof; search results are all-market.
process.env.GATE_SECRET = 'test-secret';
const assert = require('assert'), fs = require('fs'), crypto = require('crypto');
const convApi = require('./netlify/functions/cc-conversations-api.js');
const T = convApi._test;
let n = 0; const ok = (c, m) => { assert(c, m); n++; };

const mkStore = (seed) => {
  const data = new Map(Object.entries(seed || {}).map(([k, v]) => [k, JSON.stringify(v)]));
  return { get: async (k, o) => { const v = data.get(k); return v == null ? null : (o && o.type === 'json' ? JSON.parse(v) : v); },
    set: async (k, v) => data.set(k, String(v)), setJSON: async (k, v) => data.set(k, JSON.stringify(v)),
    list: async () => ({ blobs: [...data.keys()].map(key => ({ key })) }), _data: data };
};
const auth = () => {
  const expiry = String(Math.floor(Date.now() / 1000) + 3600);
  const sig = crypto.createHmac('sha256', 'test-secret').update(expiry).digest('hex');
  return { cookie: 'lm_auth=' + expiry + '.' + sig };
};
const search = async (q) => {
  const res = await convApi.handler({ httpMethod: 'GET', headers: auth(),
    queryStringParameters: { action: 'search', q }, body: '' });
  return JSON.parse(res.body);
};

(async () => {
  // Strong vs weak name predicate
  ok(T.searchStrongName('Apasra Hayes', 'Apasra Hayes'), 'exact full name strong');
  ok(T.searchStrongName('Hayes, Apasra', 'Apasra Hayes'), 'reversed full name strong');
  ok(T.searchStrongName('Apasra M Hayes', 'Apasra Hayes'), 'middle-initial full name strong');
  ok(T.searchStrongName('Ya Chen', 'Ya'), '2-char first name strong');
  ok(T.searchStrongName('Apasra Hayes', 'Apasra'), 'first name strong');
  ok(!T.searchStrongName('Yasmin Cheney', 'Ya Chen'), 'Yasmin Cheney is NOT Ya Chen (weak substring only)');
  ok(T.searchHayHit('Yasmin Cheney', 'Ya Chen'), 'weak substring hit still a hit, just weak');

  // Enrollment scan: weak hit scanned FIRST (most recent) must not
  // stop the scan before the real Ya Chen; strong ranks first.
  const enrollSeed = {};
  for (let i = 0; i < 2000; i++)
    enrollSeed['1205555' + String(1000 + i)] = { name: 'Seller ' + i, address1: i + ' Main St', city: 'Birmingham', state: 'AL' };
  enrollSeed['12055559999'] = { name: 'Yasmin Cheney', address1: '1 Weak St', city: 'Birmingham', state: 'AL' };
  enrollSeed['13175550101'] = { name: 'Ya Chen', address1: '2 Real St', city: 'Indianapolis', state: 'IN' };
  enrollSeed['2055550123'] = { name: 'Apasra Hayes', address1: '1763 Mims Ave SW', city: 'Birmingham', state: 'AL' }; // 10-digit key
  const enroll = mkStore(enrollSeed);
  T.setEnrollStoreFactory(() => enroll);
  const byKey = { '12055559999': { key: '12055559999', phone: '12055559999', name: '', lastAt: Date.now(), preview: '' },
                  '13175550101': { key: '13175550101', phone: '13175550101', name: '', lastAt: 1, preview: '' },
                  '12055550123': { key: '12055550123', phone: '12055550123', name: '', lastAt: 2, preview: '' } };
  let t0 = Date.now();
  let hits = await T.searchEnrollmentsByName(null, 'Ya Chen', byKey);
  ok(hits.length >= 2 && hits[0].name === 'Ya Chen',
    'Ya Chen found past weak Yasmin Cheney, ranked first: ' + JSON.stringify(hits.map(h => h.name)));
  ok(Date.now() - t0 < 5000, 'Ya Chen scan fast ' + (Date.now() - t0) + 'ms');
  hits = await T.searchEnrollmentsByName(null, 'Apasra Hayes', byKey);
  ok(hits.length === 1 && hits[0].name === 'Apasra Hayes', 'Apasra Hayes full name among 2000');
  ok(hits[0].key === '12055550123', '10-digit enrollment key canonicalized to thread key, got ' + hits[0].key);

  // Handler: 20 newer weak index hits must not crowd out Apasra;
  // strong hit is the top row (Enter opens it). "Ya" searches too.
  const threads = {};
  for (let i = 0; i < 25; i++) {
    const k = '1205777' + String(1000 + i);
    threads[k] = { phone: k, name: '', market: 'alabama', lastAt: Date.now() + i, unread: 0,
      preview: 'apasra hayes mentioned in a message body preview' };
  }
  threads['13175550101'] = { phone: '13175550101', name: '', market: 'indianapolis', lastAt: 5, unread: 0, preview: 'hi' };
  threads['12055550123'] = { phone: '12055550123', name: '', market: 'alabama', lastAt: 6, unread: 0, preview: 'hi' };
  T.setStoreFactory(() => mkStore({ index: { updatedAt: Date.now(), threads } }));
  let body = await search('Apasra Hayes');
  ok(body.threads && body.threads.length && body.threads[0].key === '12055550123' &&
     /Apasra Hayes/.test(body.threads[0].name || ''),
     'handler Apasra Hayes top row past 25 weak hits: ' +
     JSON.stringify(body.threads && body.threads.slice(0, 3).map(t => [t.key, t.name])));
  body = await search('Ya');
  ok(body.threads && body.threads.some(t => t.key === '13175550101' && /Ya Chen/.test(t.name || '')),
     'handler 2-char "Ya" finds Ya Chen: ' + JSON.stringify(body.threads && body.threads.map(t => t.name)));
  body = await search('Ya Chen');
  ok(body.threads && body.threads[0] && body.threads[0].key === '13175550101',
     'handler Ya Chen top row');
  T.setStoreFactory(null); T.setEnrollStoreFactory(null);

  // Client wiring: token match behavior + all-market + rank preserved
  const html = fs.readFileSync(__dirname + '/conversations.html', 'utf8');
  const seg = html.slice(html.indexOf('function threadSearchHay'), html.indexOf('/* Client matches'));
  const state = {}; const fmtPhone = (p) => String(p || '');
  const tmq = eval(seg + '; threadMatchesQuery;');
  ok(tmq({ key: '1', name: 'Hayes, Apasra', phone: '' }, 'Apasra Hayes'), 'client reversed full name matches');
  ok(tmq({ key: '1', name: 'Apasra M Hayes', phone: '' }, 'Apasra Hayes'), 'client middle-initial matches');
  ok(tmq({ key: '1', name: 'Ya Chen', phone: '' }, 'Ya Chen'), 'client Ya Chen matches');
  ok(!tmq({ key: '1', name: 'Yasmin Cheney', phone: '' }, 'Ya Chen') === false,
     'client weak hit may match but server rank puts strong first');
  ok(!/filterThreadsForMarket\(mergeSearchResults/.test(html) &&
     !/filterThreadsForMarket\(clientSearchMatches/.test(html), 'search results all-market (no market-chip drop)');
  ok(/search-rank/.test(html), 'search rank preserved in visibleThreads');
  ok(/2-char name/.test(html), 'client 2-char name query wired');

  console.log('search-name-regression: ' + n + '/' + n + ' pass');
})().catch(e => { console.error(e); process.exit(1); });
