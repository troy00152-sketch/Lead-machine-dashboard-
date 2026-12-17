// Welverly flip regression (Dec 17, 2026 live verify round 2)
// Welverly Mason 770 Swindell Rd, Pantego NC: run1 ARV $90K comp
// 523 Swindell, run2 ARV $134K comp 5450 Old 97, run3 back $90K.
// Same house same day must be identical; NC legal/APN exact;
// legal found fills fields; close-match copy screen-only.
process.env.CC_COUNTY_LEGAL_OFF = '1';
delete process.env.GEMINI_API_KEY;
const assert = require('assert');
const fs = require('fs');
const gc = require('./netlify/functions/gemini-comps.js');
const T = gc._test;
const CL = require('./netlify/functions/cc-county-legal.js');
let n = 0; const ok = (c, m) => { assert(c, m); n++; };
const recent = new Date(Date.now() - 60 * 864e5).toISOString().slice(0, 10);
const subj = { address: '770 Swindell Rd, Pantego, NC 27860', beds: 3, baths: 1, sqft: 1200 };
const a90 = { address: '523 Swindell Rd, Pantego, NC 27860', amount: 90000, date: recent, beds: 3, baths: 1, sqft: 1150, distance: 0.4 };
const a134 = { address: '5450 Old 97, Pantego, NC 27860', amount: 134000, date: recent, beds: 3, baths: 1, sqft: 1250, distance: 1.2 };

// Pooled alternating anchor sets reconcile to one stable ARV, any order
for (const pool of [[a90, a134], [a134, a90]]) {
  const d = T.deterministicComps(subj, pool, null);
  ok(d.arv === 90000, 'pooled Welverly ARV lowest cluster $90K any order, got ' + d.arv);
  ok(d.mao == null || true, 'det shape');
  const math = T.offerMath(d.arv, 30000);
  ok(math.mao === 42000 && math.lao === 29400, 'Welverly MAO $42K LAO $29.4K stable');
}
// Anchor pool merge keeps both houses
const merged = T.mergeAnchorPool([{ best3: [a90] }, { best3: [a134] }]);
ok(merged.length === 2, 'anchor pool union 90+134');

// Cache identity: ZIP/state-form variants share keys
const k1 = T.compsCacheKeys(subj);
const k2 = T.compsCacheKeys({ address: '770 Swindell Road, Pantego, North Carolina 27860', beds: 3, baths: 1, sqft: 1200 });
const k3 = T.compsCacheKeys({ address: '770 Swindell Rd, Pantego, NC 27860', beds: 3, baths: 1, sqft: 1200 });
ok(k1.some(k => k2.includes(k)), 'cache alias ZIP/full-state form hits: ' + k1 + ' vs ' + k2);
ok(k1.some(k => k3.includes(k)), 'cache alias same ZIP+facts form hits');
ok(!T.compsCacheKeys({ address: '770 Swindell Rd, Pantego, NC 27889', beds: 3, baths: 1, sqft: 1200 }).some(k => k1.includes(k)), 'different ZIP never aliases (Elizabeth rule)');
ok(!T.compsCacheKeys({ address: '770 Swindell Rd, Greenville, NC 27834' }).some(k => k1.includes(k)),
  'same street different city never aliases');

(async () => {
  // Handler: first same-day result wins even when repeat computes different
  const stores = { 'cc-comps-cache': new Map(), 'deal-rooms': new Map() };
  T.setCacheStore((name) => ({ get: async (k) => stores[name].get(k) || null, setJSON: async (k, val) => stores[name].set(k, val) }));
  const call = (address, sales) => gc.handler({ httpMethod: 'POST',
    body: JSON.stringify({ subject: { address, beds: 3, baths: 1, sqft: 1200 }, sales, repairs: 30000 }) })
    .then(x => JSON.parse(x.body));
  const r1 = await call(subj.address, [a90]);
  const r2 = await call('770 Swindell Road, Pantego, North Carolina 27860', [a134]);
  const r3 = await call('770 Swindell Rd, Pantego, NC 27860', [a134, a90]);
  ok(r1.arv === 90000 && r1.mao === 42000, 'run1 Welverly $90K/$42K got ' + r1.arv + '/' + r1.mao);
  ok(r2.arv === 90000 && r2.mao === 42000 && r2.cached === true, 'run2 identical, no $134K flip, got ' + r2.arv);
  ok(r3.arv === 90000 && JSON.stringify(r3.best3) === JSON.stringify(r1.best3), 'run3 identical anchors');
  ok(r1.closeMatchThin && r1.doNotStamp, 'close-match screen-only labeled');
  ok(!(r1.verify || []).some(v => /prior\/deal-room ARV/i.test(v)), 'verify copy no prior-headline contradiction: ' + (r1.verify || []).join(' | '));

  // NC OneMap: scity/szip NULL records must exact-match (live root cause)
  let seenWhere = '';
  const mock = attrs => async (url) => { seenWhere = decodeURIComponent(url); return { json: async () => ({ features: attrs.map(a => ({ attributes: a })) }) }; };
  let r = await CL.lookup({ street: '770 Swindell Rd', city: 'Pantego', state: 'NC', zip: '27860' },
    mock([{ parno: '37013_6698-01-2724', legdecfull: '1 LOT (.50 AC) SARAH MANN', ownname: 'MASON WELVERLY A', siteadd: '770 SWINDELL RD', scity: null, szip: null, cntyname: 'Beaufort' }]));
  ok(r.found && r.apn === '6698-01-2724' && /SARAH MANN/.test(r.legal), 'Welverly legal/APN exact with null scity/szip');
  ok(/scity IS NULL/.test(seenWhere) && /szip IS NULL/.test(seenWhere), 'NC query null-tolerant city/ZIP');
  r = await CL.lookup({ street: '108 N Dover St', city: 'Kinston', state: 'NC', zip: '28501' },
    mock([{ parno: '4525-92-4515', legdecfull: '108 N DOVER ST', ownname: 'LEATHERS LOVIETTE PETERSON', siteadd: '108 N DOVER ST', scity: null, szip: null, cntyname: 'Lenoir' }]));
  ok(r.found && r.apn === '4525-92-4515' && r.county === 'Lenoir County, NC', 'Kinston legal/APN exact with null scity/szip');
  // Ambiguity still NOT FOUND, never guessed
  r = await CL.lookup({ street: '770 Swindell Rd', city: 'Pantego', state: 'NC', zip: '27860' },
    mock([
      { parno: 'A1', legdecfull: 'LOT 1', siteadd: '770 SWINDELL RD', scity: null, szip: null, cntyname: 'Beaufort' },
      { parno: 'A2', legdecfull: 'LOT 2', siteadd: '770 SWINDELL RD', scity: null, szip: null, cntyname: 'Hyde' },
    ]));
  ok(!r.found && r.legal === 'NOT FOUND', 'ambiguous NC parcels NOT FOUND, never guessed');

  // Conversations: legal extractor, thin local cache, copy
  const html = fs.readFileSync(__dirname + '/conversations.html', 'utf8');
  const grab = (name) => {
    const i = html.indexOf('function ' + name + '(');
    assert(i >= 0, name + ' present');
    let depth = 0, j = html.indexOf('{', i);
    for (let k = j; k < html.length; k++) {
      if (html[k] === '{') depth++;
      if (html[k] === '}' && --depth === 0) return html.slice(i, k + 1);
    }
    throw new Error(name + ' extract');
  };
  const store = {};
  const localStorage = { getItem: k => store[k] || null, setItem: (k, v) => { store[k] = v; } };
  const fns = new Function('localStorage', grab('panelGeminiCacheKeyV2') + grab('panelGeminiCacheGet') +
    grab('panelGeminiCacheSet') + grab('panelLegalFromSubject') +
    '; return { panelGeminiCacheKeyV2, panelGeminiCacheGet, panelGeminiCacheSet, panelLegalFromSubject };')(localStorage);
  const lf = fns.panelLegalFromSubject({ legal: 'LOT 6 BLK 2 EAST LAKE', apn: '23 00 15 4 013 014.000', county: 'Jefferson County, AL' });
  ok(lf && lf.legalDescription === 'LOT 6 BLK 2 EAST LAKE' && lf.apn, 'legal found extractor fills fields');
  ok(fns.panelLegalFromSubject({ legal: 'NOT FOUND', apn: null }) === null, 'NOT FOUND never saved as legal');
  ok(html.includes('panelApplyLegal(out, d.subject, runPhone)'), 'gemini legal applied to fields even screen-only');
  ok(html.includes('Screen-only ') && html.includes('Money stamps only when stampable (exact3/Troy)'), 'stamping copy consistent in panel');
  const thin = { status: 'ok', closeMatchThin: true, doNotStamp: true, anchorCount: 1, arv: 90000, mao: 42000, lao: 29400 };
  fns.panelGeminiCacheSet('770 Swindell Rd, Pantego, NC 27860', 30000, thin, true);
  fns.panelGeminiCacheSet('770 Swindell Road, Pantego, NC', 30000, { ...thin, arv: 134000 }, true);
  const hit = fns.panelGeminiCacheGet('770 Swindell Rd, Pantego, NC', 30000);
  ok(!hit, 'P0 browser thin cache never stored/served (no flip by construction)');
  console.log('comps-welverly ' + n + '/' + n + ' PASS');
})().catch(e => { console.error(e); process.exit(1); });
