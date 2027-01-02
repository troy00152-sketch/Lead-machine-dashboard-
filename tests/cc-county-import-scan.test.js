// Regression Jan 2, 2027: county-import 504 on ~18,211 records.
// Scan chunk was 20 (~911 sequential blob rounds). Fix: SCAN_CHUNK
// 100 + candidate-only retention. Dedupe semantics unchanged.
'use strict';
process.env.GATE_SECRET = 'test-secret';
const assert = require('assert');
const mod = require('../netlify/functions/cc-county-import.js');

function mockStore(records) {
  const data = new Map(Object.entries(records));
  let inFlight = 0; let maxInFlight = 0; let gets = 0;
  return {
    data,
    stats: () => ({ maxInFlight, gets }),
    async get(key) {
      gets += 1; inFlight += 1; maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((r) => setTimeout(r, 1));
      inFlight -= 1;
      const v = data.get(key);
      return v == null ? null : JSON.parse(JSON.stringify(v));
    },
    async set(key, value) { data.set(key, JSON.parse(value)); },
    async delete(key) { data.delete(key); },
    async list() { return { blobs: [...data.keys()].map((key) => ({ key })) }; },
  };
}
const ev = (body) => ({
  httpMethod: 'POST',
  headers: { authorization: 'Bearer test-secret' },
  queryStringParameters: {},
  body: JSON.stringify(body),
});

(async () => {
  const records = { index: { enrollments: {} } };
  for (let i = 0; i < 5000; i += 1) {
    const k = 'addr-filler' + i;
    records[k] = { key: k, phone: '', address1: i + ' Filler St', city: 'Indianapolis', postalCode: '46201', addressKey: 'A:' + i + ' FILLER ST|INDIANAPOLIS|46201', stage: 'staged', tags: [] };
    records.index.enrollments[k] = { market: 'indianapolis', stage: 'staged' };
  }
  // Existing address-only record that a phone row must promote.
  const ak = mod._test.addressKeyOf('1358 N Lasalle St', 'Indianapolis', '46201', '');
  const addrKey = mod._test.addrRecordKey(ak);
  records[addrKey] = { key: addrKey, phone: '', address1: '1358 N Lasalle St', city: 'Indianapolis', postalCode: '46201', addressKey: ak, stage: 'staged', tags: ['old-tag'], enrolledAt: 111 };
  records.index.enrollments[addrKey] = { market: 'indianapolis', stage: 'staged' };
  // Existing phone record: same phone = duplicate; same address diff phone = duplicate.
  records['13175550100'] = { key: '13175550100', phone: '+13175550100', address1: '9 Phone St', city: 'Indianapolis', postalCode: '46202', addressKey: mod._test.addressKeyOf('9 Phone St', 'Indianapolis', '46202', ''), stage: 'queued', tags: [] };
  records.index.enrollments['13175550100'] = { market: 'indianapolis', stage: 'queued' };

  const store = mockStore(records);
  const rows = [
    { address1: '1358 N Lasalle St', city: 'Indianapolis', state: 'IN', postalCode: '46201', phone: '3175550199', listName: 'code violation' },
    { address1: '1 New St', city: 'Indianapolis', state: 'IN', postalCode: '46203', listName: 'code violation' },
    { address1: '2 Other St', city: 'Indianapolis', state: 'IN', postalCode: '46203', phone: '3175550100' },
    { address1: '9 Phone St', city: 'Indianapolis', state: 'IN', postalCode: '46202', phone: '3175550177' },
    { city: 'Indianapolis' },
  ];
  const base = { action: 'import', rows, county: 'Marion County', market: 'indianapolis', pullDate: '2027-01-02' };

  const dry = JSON.parse((await mod._test.handle(ev({ ...base, dryRun: true }), { store })).body);
  assert.strictEqual(dry.wouldPromote, 1, JSON.stringify(dry));
  assert.strictEqual(dry.wouldImport, 1);
  assert.strictEqual(dry.duplicates, 2);
  assert.strictEqual(dry.malformed, 1);
  assert.ok(store.data.has(addrKey), 'dry-run wrote nothing');
  assert.ok(store.stats().maxInFlight > 20, 'scan chunk raised above 20, got ' + store.stats().maxInFlight);
  assert.ok(store.stats().maxInFlight <= 100, 'scan chunk capped at 100');

  const live = JSON.parse((await mod._test.handle(ev({ ...base, dryRun: false }), { store })).body);
  assert.strictEqual(live.promoted, 1, JSON.stringify(live));
  assert.strictEqual(live.imported, 1);
  assert.strictEqual(live.duplicates, 2);
  assert.ok(!store.data.has(addrKey), 'address-only record promoted to phone key');
  const promoted = store.data.get('13175550199');
  assert.ok(promoted && promoted.stage === 'staged' && promoted.postalCode === '46201');
  assert.ok(promoted.tags.includes('old-tag'), 'tags carried over');
  const fresh = [...store.data.values()].find((r) => r.address1 === '1 New St');
  assert.ok(fresh && fresh.stage === 'staged' && fresh.postalCode === '46203');
  assert.ok(!fresh.tags.includes('indianapolis sms'), 'no trigger tag on import');

  const status = JSON.parse((await mod._test.handle(
    { httpMethod: 'GET', headers: { authorization: 'Bearer test-secret' }, queryStringParameters: { action: 'status' } },
    { store })).body);
  assert.strictEqual(status.records, 5003, JSON.stringify(status));
  console.log('cc-county-import-scan.test.js PASS maxInFlight=' + store.stats().maxInFlight);
})().catch((e) => { console.error(e); process.exit(1); });
