'use strict';
/*
 * contacts-regression.js — the Contacts page (contacts.html), its
 * backend actions, and the Contacts BUTTON on every main page.
 *
 * Covers:
 *   A. cc-enroll-api contacts actions (list / tag / note / update /
 *      delete) — auth, round-trips against a fake enrollments store
 *      shared with the real workflow engine; existing actions
 *      (counts) unharmed.
 *   B. cc-data normalizers for the Custom Fields tab + the HL
 *      contact lookup (pure functions, fixture payloads, no network).
 *   C. contacts.html pure logic (extracted from the page): lead
 *      mapping, CRM/lead merge + dedupe, filters, CSV export,
 *      smart-list save/apply data, task create/complete/delete,
 *      enroll CSV chunking (Dec 2, 2026 — the ~20-row cutoff).
 *   D. Page wiring: endpoints, tabs, bulk bar, drawer, DND pattern.
 *   E. THE CONTACTS BUTTON: present + linking to /contacts.html on
 *      contacts.html AND index, conversations, workflows, calendar,
 *      dialer, closing-tracker, command-center; in index.html it is
 *      a sidebar nav-item between Conversations and Calendar.
 *
 * Fixtures only — no live HighLevel calls, no real contacts.
 * Run: node contacts-regression.js
 */
process.env.DASHBOARD_PASSWORD = process.env.DASHBOARD_PASSWORD || 'test-pw';
const SECRET = process.env.DASHBOARD_PASSWORD;

const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const enrollApi = require('./netlify/functions/cc-enroll-api');
const engine = require('./netlify/functions/cc-workflow-engine');
const wfStore = require('./netlify/functions/cc-workflows-store');
const ccData = require('./netlify/functions/cc-data');

let passed = 0;
let failed = 0;
const failures = [];
async function check(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log('  PASS ' + name);
  } catch (e) {
    failed += 1;
    failures.push(name + ': ' + e.message);
    console.log('  FAIL ' + name + ' — ' + e.message);
  }
}

// ---- fake Blobs store (same shape as the other suites) ----
class FakeStore {
  constructor() { this.data = new Map(); }
  async get(key, opts) {
    if (!this.data.has(key)) return null;
    const v = this.data.get(key);
    return opts && opts.type === 'json' ? JSON.parse(v) : v;
  }
  async set(key, val) { this.data.set(key, String(val)); }
  async delete(key) { this.data.delete(key); }
  async list() { return { blobs: [...this.data.keys()].map((key) => ({ key })) }; }
}
const enFake = new FakeStore();
const wfFake = new FakeStore();
const convFake = new FakeStore();
enrollApi._test.setStoreFactory(() => enFake);
enrollApi._test.setConvStoreFactory(() => convFake);
wfStore._test.setStoreFactory(() => wfFake);
engine._test.setStores({ enrollments: enFake, conversations: convFake });
engine._test.setSendSms(async () => ({ id: 'test', from: '+14632783964' }));
engine._test.setRandom(() => 0);

function adminCookie() {
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const sig = crypto.createHmac('sha256', SECRET).update(String(exp)).digest('hex');
  return 'lm_auth=' + exp + '.' + sig;
}
function irishCookie() {
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const sig = crypto.createHmac('sha256', SECRET).update(exp + '.irish').digest('hex');
  return 'lm_irish=' + exp + '.irish.' + sig;
}
function callEnroll({ method = 'GET', action, body, cookie }) {
  const qs = {};
  if (action) qs.action = action;
  return enrollApi.handler({
    httpMethod: method,
    headers: cookie ? { cookie } : {},
    queryStringParameters: qs,
    body: body ? JSON.stringify(body) : null,
  });
}
const bodyOf = (res) => JSON.parse(res.body);
const readPage = (name) => fs.readFileSync(path.join(__dirname, name), 'utf8');

(async () => {
  console.log('— A. cc-enroll-api contacts actions —');
  await check('list without a cookie -> 401', async () => {
    const res = await callEnroll({ action: 'list' });
    assert.strictEqual(res.statusCode, 401);
  });
  await check('list with the Irish cookie -> 403', async () => {
    const res = await callEnroll({ action: 'list', cookie: irishCookie() });
    assert.strictEqual(res.statusCode, 403);
  });
  await check('list on an empty store -> 200 with zero contacts', async () => {
    const res = await callEnroll({ action: 'list', cookie: adminCookie() });
    assert.strictEqual(res.statusCode, 200);
    const d = bodyOf(res);
    assert.deepStrictEqual(d.contacts, []);
    assert.strictEqual(d.count, 0);
  });

  // Seed two real enrollments through the engine (published seed
  // workflow: indianapolis, trigger tag "indianapolis sms").
  await engine.enroll({
    phone: '+13175550111', name: 'Alice Able', firstName: 'Alice',
    address1: '1 Main St', city: 'Indianapolis',
    tags: ['indianapolis sms', 'lead - sms'],
  }, {});
  await engine.enroll({
    phone: '+13175550222', name: 'Bob Baker', firstName: 'Bob',
    address1: '2 Oak Ave', city: 'Indianapolis',
    tags: ['indianapolis sms', 'lead - sms', 'dnc'],
  }, {});

  let listed = null;
  await check('list returns the enrolled contacts, normalized', async () => {
    const res = await callEnroll({ action: 'list', cookie: adminCookie() });
    assert.strictEqual(res.statusCode, 200);
    listed = bodyOf(res).contacts;
    assert.strictEqual(listed.length, 2);
    const a = listed.find((c) => c.key === '13175550111');
    assert.ok(a, 'Alice present');
    assert.strictEqual(a.name, 'Alice Able');
    assert.strictEqual(a.phone, '+13175550111');
    assert.strictEqual(a.address1, '1 Main St');
    assert.strictEqual(a.market, 'indianapolis');
    assert.strictEqual(a.stage, 'queued');
    assert.ok(a.tags.includes('indianapolis sms'));
    assert.strictEqual(a.source, 'crm');
  });
  await check('list derives DND from the record (dnc tag -> sealed)', async () => {
    const b = listed.find((c) => c.key === '13175550222');
    assert.ok(b.dnd && b.dnd.allOn === true, 'Bob sealed');
    const a = listed.find((c) => c.key === '13175550111');
    assert.ok(a.dnd && a.dnd.anyOn === false, 'Alice open');
  });
  await check('list returns every record from a larger store (Nov 28: parallel chunked reads drop nothing)', async () => {
    for (let i = 0; i < 10; i++) {
      await engine.enroll({
        phone: '+131755503' + String(10 + i), name: 'Bulk ' + i, firstName: 'Bulk',
        address1: (100 + i) + ' Test St', city: 'Indianapolis',
        tags: ['indianapolis sms', 'lead - sms'],
      }, {});
    }
    const res = await callEnroll({ action: 'list', cookie: adminCookie() });
    assert.strictEqual(res.statusCode, 200);
    const all = bodyOf(res).contacts;
    assert.strictEqual(all.length, 12, 'all 12 records return — the 20-wide parallel chunks lose none');
    const keys = all.map((c) => c.key);
    assert.strictEqual(new Set(keys).size, 12, 'no duplicates from the parallel read');
    assert.ok(keys.includes('13175550310') && keys.includes('13175550319'), 'first and last bulk rows present');
    // Self-cleaning: the checks below assume exactly Alice + Bob in
    // the store, so remove the bulk rows through the delete action.
    for (let i = 0; i < 10; i++) {
      const del = await callEnroll({ method: 'POST', cookie: adminCookie(), body: { action: 'delete', phone: '+131755503' + String(10 + i) } });
      assert.strictEqual(del.statusCode, 200, 'bulk row ' + i + ' deleted');
    }
    const after = await callEnroll({ action: 'list', cookie: adminCookie() });
    assert.strictEqual(bodyOf(after).count, 2, 'store back to Alice + Bob for the checks below');
  });
  await check('existing counts action still answers', async () => {
    const res = await callEnroll({ action: 'counts', cookie: adminCookie() });
    assert.strictEqual(res.statusCode, 200);
    assert.strictEqual(bodyOf(res).total, 2);
  });
  await check('tag add + remove round-trips on the record', async () => {
    let res = await callEnroll({ method: 'POST', cookie: adminCookie(), body: { action: 'tag', phone: '+13175550111', add: ['hot lead'], remove: [] } });
    assert.strictEqual(res.statusCode, 200);
    assert.ok(bodyOf(res).tags.includes('hot lead'));
    res = await callEnroll({ method: 'POST', cookie: adminCookie(), body: { action: 'tag', phone: '3175550111', add: [], remove: ['HOT LEAD'] } });
    assert.strictEqual(res.statusCode, 200);
    assert.ok(!bodyOf(res).tags.some((t) => t.toLowerCase() === 'hot lead'), 'remove is case-insensitive');
    const rec = JSON.parse(enFake.data.get('13175550111'));
    assert.ok(!rec.tags.some((t) => t.toLowerCase() === 'hot lead'), 'persisted on the engine record');
  });
  await check('tag on an unknown phone -> 400', async () => {
    const res = await callEnroll({ method: 'POST', cookie: adminCookie(), body: { action: 'tag', phone: '+13175559999', add: ['x'] } });
    assert.strictEqual(res.statusCode, 400);
  });
  await check('note appends to the record', async () => {
    const res = await callEnroll({ method: 'POST', cookie: adminCookie(), body: { action: 'note', phone: '+13175550111', body: 'Seller wants a callback Friday.' } });
    assert.strictEqual(res.statusCode, 200);
    const notes = bodyOf(res).notes;
    assert.strictEqual(notes.length, 1);
    assert.strictEqual(notes[0].body, 'Seller wants a callback Friday.');
    assert.ok(typeof notes[0].at === 'number');
  });
  await check('note also mirrors into the conversation thread as kind:note', async () => {
    // No thread existed for Alice before the note above — the note
    // action creates it (logCallToThread pattern), with the
    // enrollment's name + market carried over.
    const thread = JSON.parse(convFake.data.get('13175550111'));
    assert.ok(thread, 'thread record created');
    assert.strictEqual(thread.key, '13175550111');
    assert.strictEqual(thread.name, 'Alice Able');
    assert.strictEqual(thread.market, 'indianapolis');
    assert.strictEqual(thread.messages.length, 1);
    assert.strictEqual(thread.messages[0].kind, 'note');
    assert.strictEqual(thread.messages[0].body, 'Seller wants a callback Friday.');
    assert.strictEqual(thread.messages[0].via, 'note');
    assert.ok(typeof thread.messages[0].at === 'number');
    const idx = JSON.parse(convFake.data.get('index'));
    assert.ok(idx.threads['13175550111'], 'thread index entry written');
    assert.ok(idx.threads['13175550111'].preview.includes('callback Friday'), 'index preview is the note');
  });
  await check('second note appends to the existing thread (no duplicate thread)', async () => {
    const res = await callEnroll({ method: 'POST', cookie: adminCookie(), body: { action: 'note', phone: '+13175550111', body: 'Second note.' } });
    assert.strictEqual(res.statusCode, 200);
    assert.strictEqual(bodyOf(res).notes.length, 2);
    assert.strictEqual(bodyOf(res).threadNote, true);
    const thread = JSON.parse(convFake.data.get('13175550111'));
    assert.strictEqual(thread.messages.length, 2);
    assert.strictEqual(thread.messages[1].kind, 'note');
    assert.strictEqual(thread.messages[1].body, 'Second note.');
  });
  await check('update edits fields (email/state/zip land on the record)', async () => {
    const res = await callEnroll({
      method: 'POST', cookie: adminCookie(),
      body: { action: 'update', phone: '+13175550111', fields: { email: 'alice@example.com', state: 'IN', postalCode: '46201' } },
    });
    assert.strictEqual(res.statusCode, 200);
    const c = bodyOf(res).contact;
    assert.strictEqual(c.email, 'alice@example.com');
    assert.strictEqual(c.state, 'IN');
    assert.strictEqual(c.postalCode, '46201');
  });
  await check('update edits the legal description (contract-send hard lock field)', async () => {
    const res = await callEnroll({
      method: 'POST', cookie: adminCookie(),
      body: { action: 'update', phone: '+13175550111', fields: { legalDescription: 'TACOMA VILLAGE L140' } },
    });
    assert.strictEqual(res.statusCode, 200);
    assert.strictEqual(bodyOf(res).contact.legalDescription, 'TACOMA VILLAGE L140');
    const rec = JSON.parse(enFake.data.get('13175550111'));
    assert.strictEqual(rec.legalDescription, 'TACOMA VILLAGE L140', 'persisted on the engine record');
    const listed = await callEnroll({ action: 'list', cookie: adminCookie() });
    const a = bodyOf(listed).contacts.find((c) => c.key === '13175550111');
    assert.strictEqual(a.legalDescription, 'TACOMA VILLAGE L140', 'list carries it to the drawer');
  });
  await check('normalizeContact carries legalDescription (+ legacy legal_description)', async () => {
    const n = enrollApi._test.normalizeContact;
    assert.strictEqual(n({ key: 'k', phone: '+13175550111', legalDescription: 'LOT 12 BLK 3' }).legalDescription, 'LOT 12 BLK 3');
    assert.strictEqual(n({ key: 'k', phone: '+13175550111', legal_description: 'LOT 9' }).legalDescription, 'LOT 9');
    assert.strictEqual(n({ key: 'k', phone: '+13175550111' }).legalDescription, '', 'missing -> empty string, never undefined');
  });
  await check('delete removes the record AND its index entry', async () => {
    const res = await callEnroll({ method: 'POST', cookie: adminCookie(), body: { action: 'delete', phone: '+13175550222' } });
    assert.strictEqual(res.statusCode, 200);
    assert.strictEqual(enFake.data.has('13175550222'), false);
    const idx = JSON.parse(enFake.data.get('index'));
    assert.ok(!idx.enrollments['13175550222'], 'index entry removed');
    const after = await callEnroll({ action: 'list', cookie: adminCookie() });
    assert.strictEqual(bodyOf(after).count, 1);
  });
  await check('unknown action still -> 400', async () => {
    const res = await callEnroll({ method: 'POST', cookie: adminCookie(), body: { action: 'bogus' } });
    assert.strictEqual(res.statusCode, 400);
  });

  console.log('— B. cc-data normalizers (Custom Fields + HL lookup) —');
  await check('normalizeCustomFieldDefs maps name + type', async () => {
    const out = ccData._test.normalizeCustomFieldDefs({
      customFields: [
        { id: 'f1', name: 'ARV', fieldType: 'NUMERICAL' },
        { id: 'f2', name: 'Lead Source', dataType: 'TEXT' },
        { name: 'No id field' },
        null,
      ],
    });
    assert.strictEqual(out.length, 3);
    assert.deepStrictEqual(out[0], { id: 'f1', name: 'ARV', type: 'NUMERICAL' });
    assert.strictEqual(out[1].type, 'TEXT');
  });
  await check('normalizeContactLookup picks the exact phone match', async () => {
    const out = ccData._test.normalizeContactLookup({
      contacts: [
        { id: 'c1', contactName: 'Someone Else', phone: '+13175550000' },
        {
          id: 'c2', contactName: 'Alice Able', phone: '+1 (317) 555-0111',
          email: 'alice@example.com', tags: ['seller'],
          dndSettings: { SMS: { status: 'active' }, Email: { status: 'inactive' }, Call: true },
          customFields: [{ id: 'f1', fieldValue: '120000' }, { id: 'f2', value: 42 }],
        },
      ],
    }, '3175550111');
    assert.strictEqual(out.found, true);
    assert.strictEqual(out.id, 'c2');
    assert.deepStrictEqual(out.dndChannels, { sms: true, email: false, call: true });
    assert.strictEqual(out.customFields[0].value, '120000');
    assert.strictEqual(out.customFields[1].value, '42');
  });
  await check('normalizeContactLookup on an empty page -> found:false', async () => {
    assert.deepStrictEqual(ccData._test.normalizeContactLookup({ contacts: [] }, 'x'), { found: false });
    assert.deepStrictEqual(ccData._test.normalizeContactLookup(null, 'x'), { found: false });
  });

  console.log('— C. contacts.html pure logic —');
  const html = readPage('contacts.html');
  const m = html.match(/\/\* ==PURE== \*\/([\s\S]*?)\/\* ==\/PURE== \*\//);
  assert.ok(m, 'pure block markers present');
  const P = new Function(m[1] + '; return { contactFromLead, contactFromThread, ctPhoneKey, ctMarketKey, ctMarketSlug, ctMarketLabel, REAL_MARKETS, mergeContacts, applyFilters, contactsToCsv, loadSmartLists, addSmartList, removeSmartList, loadTasks, addTask, setTaskDone, removeTask, SMART_KEY, TASK_KEY, LEADS_KEY, chunkContacts, enrollInChunks, ENROLL_CHUNK };')();
  function fakeStorage() {
    return {
      data: {},
      getItem(k) { return Object.prototype.hasOwnProperty.call(this.data, k) ? this.data[k] : null; },
      setItem(k, v) { this.data[k] = String(v); },
      removeItem(k) { delete this.data[k]; },
    };
  }
  const crmRows = [
    { key: '13175550111', phone: '+13175550111', name: 'Alice Able', email: '', address1: '1 Main St', city: 'Indianapolis', state: 'IN', postalCode: '46201', tags: ['indianapolis sms'], market: 'indianapolis', stage: 'queued', enrolledAt: 100, notes: [], dnd: { anyOn: false, allOn: false, channels: { sms: false, email: false, call: false } }, source: 'crm' },
    { key: '13175550222', phone: '+13175550222', name: 'Bob Baker', email: 'bob@x.com', address1: '2 Oak Ave', city: 'Indianapolis', state: 'IN', postalCode: '46202', tags: ['dnc'], market: 'indianapolis', stage: 'queued', enrolledAt: 200, notes: [], dnd: { anyOn: true, allOn: true, channels: { sms: true, email: true, call: true } }, source: 'crm' },
  ];
  const leadRows = [
    { id: 'L1', owner: 'Alice A.', address: '1 Main St', city: 'Indianapolis', state: 'IN', zip: '46201', market: 'Indianapolis', distressSignal: 'Code Violation', status: 'New Lead', phones: [{ number: '(317) 555-0111', type: 'Mobile' }], addedAt: '2026-11-01T00:00:00Z' },
    { id: 'L2', owner: 'Carol Coe', address: '9 Pine Rd', city: 'Gary', state: 'IN', zip: '46401', market: 'Gary', distressSignal: 'Tax Lien', status: 'Skip Traced', phones: [{ number: '+13175550333', type: 'Mobile' }], addedAt: '2026-11-02T00:00:00Z' },
  ];
  await check('contactFromLead maps the My Leads shape', async () => {
    const r = P.contactFromLead(leadRows[1]);
    assert.strictEqual(r.source, 'lead');
    assert.strictEqual(r.name, 'Carol Coe');
    assert.strictEqual(r.phone, '+13175550333');
    assert.strictEqual(r.postalCode, '46401');
    assert.strictEqual(r.signal, 'Tax Lien');
    assert.strictEqual(r.stage, 'Skip Traced');
  });
  await check('contactFromLead: production owner-object shape (index.html writes {names:[...]})', async () => {
    const prod = { id: 'L9', owner: { names: ['Dave Dole', 'Dana Dole'], mailingAddress: { addressLine1: '2647 Denver Ave' } }, address: '2647 Denver Ave', city: 'Indianapolis', state: 'IN', zip: '46204', market: 'Indianapolis', status: 'New Lead', phones: [{ number: '(317) 555-0144', type: 'Mobile' }], addedAt: '2026-11-03T00:00:00Z' };
    const r = P.contactFromLead(prod);
    assert.strictEqual(r.name, 'Dave Dole, Dana Dole');
    assert.ok(!/\[object/.test(r.name), 'name must never render as [object Object]');
    assert.strictEqual(r.phone, '(317) 555-0144');
    const noOwner = P.contactFromLead({ id: 'L10', owner: null, address: '1600 Pennsylvania Ave', phones: [] });
    assert.strictEqual(noOwner.name, '');
    const legacy = P.contactFromLead({ id: 'L11', owner: 'Legacy String', phones: [] });
    assert.strictEqual(legacy.name, 'Legacy String');
  });
  await check('mergeContacts dedupes by phone — CRM wins, marked both', async () => {
    const merged = P.mergeContacts(crmRows, leadRows);
    assert.strictEqual(merged.length, 3);
    const alice = merged.find((r) => r.name === 'Alice Able');
    assert.strictEqual(alice.source, 'both');
    assert.strictEqual(alice.leadId, 'L1');
    const carol = merged.find((r) => r.name === 'Carol Coe');
    assert.strictEqual(carol.source, 'lead');
  });
  await check('ctPhoneKey: 10 digits -> 11-digit thread key', async () => {
    assert.strictEqual(P.ctPhoneKey('(317) 555-0111'), '13175550111');
    assert.strictEqual(P.ctPhoneKey('+13175550111'), '13175550111');
    assert.strictEqual(P.ctPhoneKey(''), '');
  });
  await check('contactFromThread maps the threads index entry', async () => {
    const r = P.contactFromThread({ key: '13175550444', phone: '+13175550444', name: 'Thread Tess', market: 'indianapolis', preview: 'hi', lastAt: 500, unread: 2 });
    assert.strictEqual(r.id, 'thread:13175550444');
    assert.strictEqual(r.source, 'thread');
    assert.strictEqual(r.name, 'Thread Tess');
    assert.strictEqual(r.phone, '+13175550444');
    assert.strictEqual(r.market, 'indianapolis');
    assert.strictEqual(r.enrolledAt, 500);
  });
  await check('mergeContacts third source: thread-only rows appear, deduped by phone', async () => {
    const threads = [
      { key: '13175550111', phone: '+13175550111', name: 'Alice Able', market: 'indianapolis', lastAt: 900 }, // dup of CRM Alice
      { key: '13175550333', phone: '+13175550333', name: 'Carol Coe', market: 'gary', lastAt: 800 }, // dup of lead Carol
      { key: '13175550444', phone: '+13175550444', name: 'Thread Tess', market: 'indianapolis', lastAt: 700 }, // thread-only
    ];
    const merged = P.mergeContacts(crmRows, leadRows, threads);
    assert.strictEqual(merged.length, 4, 'only the thread-only phone adds a row');
    const tess = merged.find((r) => r.name === 'Thread Tess');
    assert.ok(tess, 'thread-only row present');
    assert.strictEqual(tess.source, 'thread');
    const alice = merged.find((r) => r.name === 'Alice Able');
    assert.strictEqual(alice.threadKey, '13175550111', 'matched CRM row keeps its thread key for the drawer link');
    const carol = merged.find((r) => r.name === 'Carol Coe');
    assert.strictEqual(carol.threadKey, '13175550333', 'matched lead row keeps its thread key');
  });
  await check('contactFromLead carries the legal description', async () => {
    const r = P.contactFromLead({ id: 'L5', owner: 'Legal Lou', phones: [], legalDescription: 'LOT 4 BLK 2' });
    assert.strictEqual(r.legalDescription, 'LOT 4 BLK 2');
    assert.strictEqual(P.contactFromLead({ id: 'L6', owner: 'No Legal', phones: [] }).legalDescription, '');
  });
  await check('applyFilters: search, market, tag, stage, dnd', async () => {
    const merged = P.mergeContacts(crmRows, leadRows);
    assert.strictEqual(P.applyFilters(merged, { q: 'alice' }).length, 1);
    assert.strictEqual(P.applyFilters(merged, { q: '5550222' }).length, 1, 'phone digits search');
    assert.strictEqual(P.applyFilters(merged, { market: 'indianapolis' }).length, 2);
    assert.strictEqual(P.applyFilters(merged, { tag: 'DNC' }).length, 1, 'tag match is case-insensitive');
    assert.strictEqual(P.applyFilters(merged, { stage: 'Skip Traced' }).length, 1);
    assert.strictEqual(P.applyFilters(merged, { dnd: 'on' }).length, 1);
    assert.strictEqual(P.applyFilters(merged, { dnd: 'off' }).length, 1, 'lead rows (unknown DND) excluded from both DND filters');
    assert.strictEqual(P.applyFilters(merged, {}).length, 3);
  });
  await check('ctMarketKey: workflow ids never leak into the Market filter (Nov 28)', async () => {
    const workflows = [
      { id: 'indianapolis', name: 'Indianapolis SMS' },
      { id: 'bot-reply-carolina', name: 'Custom Bot Reply — Carolina', market: 'carolina' },
      { id: 'carolina', name: 'Carolina sms' },
      { id: 'bot-reply-dayton', name: 'Custom Bot Reply — Dayton', market: 'dayton' },
    ];
    // Plain market slug passes through.
    assert.strictEqual(P.ctMarketKey({ market: 'indianapolis' }, workflows), 'indianapolis');
    // Bot-reply workflow id resolves to its market, not the id itself.
    assert.strictEqual(P.ctMarketKey({ market: 'bot-reply-carolina' }, workflows), 'carolina');
    // A workflow name stored as the market (old pollution) resolves too.
    assert.strictEqual(P.ctMarketKey({ market: 'Carolina sms' }, workflows), 'carolina');
    assert.strictEqual(P.ctMarketKey({ market: 'Custom Bot Reply — Dayton' }, workflows), 'dayton');
    // Dayton has no SMS workflow — its bot-reply row is the only source.
    assert.strictEqual(P.ctMarketKey({ market: 'bot-reply-dayton' }, workflows), 'dayton');
    // Unknowns resolve to '' (filter excludes them from every market).
    assert.strictEqual(P.ctMarketKey({ market: 'Custom Bot Reply — Nowhere' }, workflows), '');
    assert.strictEqual(P.ctMarketKey({ market: 'gary' }, workflows), '');
    assert.strictEqual(P.ctMarketKey({}, workflows), '');
    // No workflows list at all: slug + tag + city fallbacks still work.
    assert.strictEqual(P.ctMarketKey({ market: 'cleveland' }), 'cleveland');
    assert.strictEqual(P.ctMarketKey({ tags: ['oh sms'] }), 'cleveland', "Cleveland's trigger tag is 'oh sms'");
    assert.strictEqual(P.ctMarketKey({ tags: ['carolina sms'] }), 'carolina');
    assert.strictEqual(P.ctMarketKey({ city: 'Greenville', state: 'NC' }), 'carolina');
    assert.strictEqual(P.ctMarketKey({ city: 'Dayton', state: 'OH' }), 'dayton');
    assert.strictEqual(P.ctMarketKey({ market: 'Carolina SMS' }), 'carolina', 'case-insensitive slug');
  });
  await check('ctMarketSlug / ctMarketLabel: the six real markets only', async () => {
    assert.deepStrictEqual(P.REAL_MARKETS.map((m) => m.id), ['indianapolis', 'carolina', 'kansascity', 'cleveland', 'florida', 'dayton']);
    assert.strictEqual(P.ctMarketSlug('bot-reply-kansascity'), 'kansascity');
    assert.strictEqual(P.ctMarketSlug('Custom Bot Reply — Florida'), 'florida');
    assert.strictEqual(P.ctMarketSlug('Custom Bot Reply — Nowhere'), '');
    assert.strictEqual(P.ctMarketLabel('carolina'), 'Carolina');
    assert.strictEqual(P.ctMarketLabel('kansascity'), 'Kansas City');
    assert.strictEqual(P.ctMarketLabel(''), '—');
    assert.strictEqual(P.ctMarketLabel('gary'), '—');
  });
  await check('applyFilters market: bot-reply + tag + city rows match the real market', async () => {
    const rows = [
      { name: 'Bot Carolina', market: 'bot-reply-carolina', phone: '+19195550101' },
      { name: 'Tagged Cleve', market: 'unknown', tags: ['oh sms'], phone: '+12165550102' },
      { name: 'Dayton City', market: '', city: 'Dayton', state: 'OH', phone: '+19375550103' },
      { name: 'Gary', market: 'gary', phone: '+12195550104' },
    ];
    assert.strictEqual(P.applyFilters(rows, { market: 'carolina' }).length, 1, 'bot-reply id matches Carolina');
    assert.strictEqual(P.applyFilters(rows, { market: 'cleveland' }).length, 1, 'trigger tag matches Cleveland');
    assert.strictEqual(P.applyFilters(rows, { market: 'dayton' }).length, 1, 'city fallback matches Dayton');
    assert.strictEqual(P.applyFilters(rows, { market: 'indianapolis' }).length, 0, 'Gary and the others do not match Indianapolis');
    assert.strictEqual(P.applyFilters(rows, {}).length, 4, 'no market filter shows all');
  });
  await check('mergeContacts email fill: blank CRM email rescued from the matched lead row (Nov 28)', async () => {
    const crm = [{ name: 'No Email', phone: '+13175550111', email: '', market: 'indianapolis' }];
    const leads = [{ id: 'L9', owner: 'No Email', email: 'seller@example.com', phones: ['+13175550111'] }];
    const merged = P.mergeContacts(crm, leads);
    assert.strictEqual(merged.length, 1);
    assert.strictEqual(merged[0].email, 'seller@example.com', 'blank CRM email filled from the lead');
    // A CRM email that exists is never overwritten; a lead with no
    // email leaves the blank alone (missing data, not a render bug).
    const crm2 = [{ name: 'Has Email', phone: '+13175550111', email: 'crm@example.com', market: 'indianapolis' }];
    assert.strictEqual(P.mergeContacts(crm2, leads)[0].email, 'crm@example.com');
    const leads3 = [{ id: 'L10', owner: 'No Email', email: '', phones: ['+13175550111'] }];
    assert.strictEqual(P.mergeContacts(crm, leads3)[0].email, '', 'no lead email -> stays blank');
  });
  await check('contactsToCsv: header, rows, quoting', async () => {
    const csv = P.contactsToCsv([{ name: 'Doe, Jane', phone: '+13175550111', email: '', address1: '1 "A" St', city: 'Indy', state: 'IN', postalCode: '46201', tags: ['a', 'b'], market: 'indianapolis', stage: 'queued', source: 'crm' }]);
    const lines = csv.split('\n');
    assert.strictEqual(lines[0], 'Name,Phone,Email,Address,City,State,ZIP,Tags,Market,Stage,Source');
    assert.ok(lines[1].startsWith('"Doe, Jane",+13175550111'));
    assert.ok(lines[1].includes('"1 ""A"" St"'));
    assert.ok(lines[1].includes('a; b'));
  });
  await check('smart lists: save / load / delete via storage', async () => {
    const st = fakeStorage();
    assert.deepStrictEqual(P.loadSmartLists(st), []);
    assert.strictEqual(P.addSmartList(st, '  ', {}), null, 'blank name refused');
    const e = P.addSmartList(st, 'Indy queued', { market: 'indianapolis', stage: 'queued' });
    assert.ok(e && e.id);
    const lists = P.loadSmartLists(st);
    assert.strictEqual(lists.length, 1);
    assert.strictEqual(lists[0].name, 'Indy queued');
    assert.strictEqual(lists[0].filters.market, 'indianapolis');
    assert.ok(st.data[P.SMART_KEY], 'persisted under acc_smart_lists');
    P.removeSmartList(st, e.id);
    assert.deepStrictEqual(P.loadSmartLists(st), []);
  });
  await check('tasks: create / complete / reopen / delete via storage', async () => {
    const st = fakeStorage();
    assert.strictEqual(P.addTask(st, { title: ' ' }), null, 'blank title refused');
    const t = P.addTask(st, { contactId: 'crm:13175550111', contactName: 'Alice Able', title: 'Call back', due: '2026-11-25' });
    assert.ok(t && t.id && t.done === false);
    assert.strictEqual(P.loadTasks(st).length, 1);
    assert.ok(st.data[P.TASK_KEY], 'persisted under acc_contact_tasks');
    P.setTaskDone(st, t.id, true);
    assert.strictEqual(P.loadTasks(st)[0].done, true);
    P.setTaskDone(st, t.id, false);
    assert.strictEqual(P.loadTasks(st)[0].done, false);
    P.removeTask(st, t.id);
    assert.deepStrictEqual(P.loadTasks(st), []);
  });
  await check('storage keys follow the dashboard acc_* pattern', async () => {
    assert.strictEqual(P.SMART_KEY, 'acc_smart_lists');
    assert.strictEqual(P.TASK_KEY, 'acc_contact_tasks');
    assert.strictEqual(P.LEADS_KEY, 'acc_leads');
  });
  await check('enroll chunking (Dec 2, 2026 — ~20-row server cutoff): 276 contacts split into 19 batches of <=15, order kept', async () => {
    assert.strictEqual(P.ENROLL_CHUNK, 15, 'chunk size is 15');
    const mk = (n) => Array.from({ length: n }, (_, i) => ({ phone: '+1317555' + String(1000 + i), name: 'C' + i }));
    const chunks = P.chunkContacts(mk(276), P.ENROLL_CHUNK);
    assert.strictEqual(chunks.length, 19, '276 rows -> 19 batches, got ' + chunks.length);
    assert.ok(chunks.every((c) => c.length <= 15), 'no batch over 15');
    assert.strictEqual(chunks.slice(0, 18).every((c) => c.length === 15), true, 'first 18 batches are full 15s');
    assert.strictEqual(chunks[18].length, 6, 'last batch holds the 6 remainder rows');
    assert.deepStrictEqual(chunks.flat().map((c) => c.phone), mk(276).map((c) => c.phone), 'order preserved, nothing dropped or duplicated');
    assert.deepStrictEqual(P.chunkContacts(mk(15), 15).length, 1, 'exactly 15 -> 1 batch');
    assert.deepStrictEqual(P.chunkContacts(mk(16), 15).map((c) => c.length), [15, 1], '16 -> 15+1');
    assert.deepStrictEqual(P.chunkContacts([], 15), [], 'empty -> no batches');
  });
  await check('enrollInChunks posts batches in order and sums totals + progress', async () => {
    const seen = [];
    const progress = [];
    const postFn = async (body) => {
      seen.push(body.contacts.map((c) => c.phone));
      return { data: { enrolled: body.contacts.length, skipped: 0, results: body.contacts.map((c) => ({ phone: c.phone, ok: true })) } };
    };
    const contacts = Array.from({ length: 40 }, (_, i) => ({ phone: '+1317555' + String(2000 + i) }));
    const totals = await P.enrollInChunks(postFn, contacts, 15, (i, n) => progress.push([i, n]));
    assert.strictEqual(seen.length, 3, '40 contacts -> 3 posts');
    assert.deepStrictEqual(seen.map((b) => b.length), [15, 15, 10], 'batches are 15/15/10');
    assert.strictEqual(totals.enrolled, 40, 'enrolled sums across batches');
    assert.strictEqual(totals.results.length, 40, 'results concatenate');
    assert.strictEqual(totals.batches, 3, 'batch count reported');
    assert.deepStrictEqual(progress, [[1, 3], [2, 3], [3, 3]], 'progress fires per batch');
    assert.ok(seen.flat().join() === contacts.map((c) => c.phone).join(), 'order preserved across posts');
  });
  await check('enrollInChunks falls back to counting ok results when enrolled is missing', async () => {
    const postFn = async (body) => ({ data: { results: body.contacts.map((c) => ({ phone: c.phone, ok: true })) } });
    const totals = await P.enrollInChunks(postFn, [{ phone: 'a' }, { phone: 'b' }], 15);
    assert.strictEqual(totals.enrolled, 2, 'counts ok results');
  });
  await check('enrollInChunks mid-loop failure keeps partials: earlier batches stand', async () => {
    let calls = 0;
    const postFn = async (body) => {
      calls += 1;
      if (calls === 3) throw new Error('function wall-clock');
      return { data: { enrolled: body.contacts.length, skipped: 0, results: body.contacts.map((c) => ({ phone: c.phone, ok: true })) } };
    };
    const contacts = Array.from({ length: 40 }, (_, i) => ({ phone: '+1317555' + String(3000 + i) }));
    let err = null;
    try { await P.enrollInChunks(postFn, contacts, 15); } catch (e) { err = e; }
    assert.ok(err, 'must reject');
    assert.strictEqual(err.message, 'function wall-clock', 'original error survives');
    assert.ok(err.partial, 'error carries partial totals');
    assert.strictEqual(err.partial.enrolled, 30, 'first two batches (30) already landed');
    assert.strictEqual(err.partial.batchesDone, 2, 'two batches done before the failure');
    assert.strictEqual(calls, 3, 'third batch was attempted once');
  });

  console.log('— D. contacts.html wiring —');
  await check('page loads: structure, tabs, table, bulk bar, drawer', async () => {
    for (const needle of ['id="contactsTable"', 'id="contactsBody"', 'id="bulkBar"', 'id="selectAll"',
      'data-tab="contacts"', 'data-tab="smart"', 'data-tab="fields"', 'data-tab="tasks"',
      'id="tab-contacts"', 'id="tab-smart"', 'id="tab-fields"', 'id="tab-tasks"',
      'id="drawer"', 'id="fSearch"', 'id="fMarket"', 'id="fTag"', 'id="fStage"', 'id="fDnd"']) {
      assert.ok(html.includes(needle), 'missing ' + needle);
    }
  });
  await check('page is wired to the real endpoints', async () => {
    for (const needle of ['cc-enroll-api', "action: 'tag'", "action: 'note'", "action: 'update'",
      "action: 'delete'", "action: 'enroll'", 'cc-conversations-api', "action: 'dnd-set'",
      'cc-data', 'customfields', 'contactlookup', 'cc-workflows-api', 'cc-calendar-api']) {
      assert.ok(html.includes(needle), 'missing ' + needle);
    }
  });
  await check('bulk actions present: tag, workflow, export, delete', async () => {
    for (const needle of ['id="bulkAddTag"', 'id="bulkRemoveTag"', 'id="bulkAddWorkflow"', 'id="bulkExport"', 'id="bulkDelete"', 'contactsToCsv', "a.download = 'contacts-export.csv'"]) {
      assert.ok(html.includes(needle), 'missing ' + needle);
    }
  });
  await check('detail view: DND channels mirror conversations.html', async () => {
    for (const needle of ["{ id: 'sms', label: 'Text Messages' }", "{ id: 'email', label: 'Email' }", "{ id: 'call', label: 'Calls & voicemail' }", 'DNC this contact', 'data-dnd-channel', 'data-dnd-action']) {
      assert.ok(html.includes(needle), 'missing ' + needle);
    }
  });
  await check('detail opens from a row click; tasks + smart lists render', async () => {
    assert.ok(html.includes('function openDetail('), 'openDetail');
    assert.ok(html.includes("addEventListener('click'"), 'click wiring');
    assert.ok(html.includes('function renderTasks('), 'renderTasks');
    assert.ok(html.includes('function renderSmartChips('), 'renderSmartChips');
    assert.ok(html.includes('function renderSmartListTab('), 'renderSmartListTab');
    assert.ok(html.includes('function loadFields('), 'loadFields');
  });
  await check('drawer: legal description field, prominent, saved via update', async () => {
    for (const needle of ["fieldInput('dLegal', 'Legal description'", 'legalDescription', "getElementById('dLegal')", 'Legal description is required before any contract goes out']) {
      assert.ok(html.includes(needle), 'missing ' + needle);
    }
    assert.ok(html.includes('cc-enroll-api') && html.includes("action: 'update'"), 'update path present');
  });
  await check('drawer: Conversation section (thread + Open conversation link)', async () => {
    for (const needle of ['id="convBox"', 'function loadDetailConversation(', 'cc-conversations-api?action=thread&phone=', 'Open conversation', 'conversations.html?thread=', 'Incoming', 'Outgoing']) {
      assert.ok(html.includes(needle), 'missing ' + needle);
    }
  });
  await check('drawer: Opportunities section (stage, value, status; No opportunities)', async () => {
    for (const needle of ['id="oppBox"', 'function loadDetailOpportunities(', "dataGet('overview')", 'No opportunities', 'Value ']) {
      assert.ok(html.includes(needle), 'missing ' + needle);
    }
  });
  await check('list merges conversation threads as a third source', async () => {
    for (const needle of ["api('cc-conversations-api?action=threads')", 'mergeContacts(crm, readLeads(), threads)', 'Thread only', 'contactFromThread']) {
      assert.ok(html.includes(needle), 'missing ' + needle);
    }
  });
  await check('Market filter pollution fix (Nov 28): options are the six real markets only', async () => {
    assert.ok(html.includes('REAL_MARKETS'), 'REAL_MARKETS whitelist present');
    assert.ok(!html.includes('markets[w.id] = true'), 'workflow-id pollution line is gone');
    assert.ok(html.includes('REAL_MARKETS.map(function (m)'), 'Market select built from REAL_MARKETS');
    assert.ok(html.includes('ctMarketKey(r, state.workflows)'), 'Market column resolves through ctMarketKey');
    assert.ok(html.includes('ctMarketLabel(ctMarketKey(r, state.workflows))'), 'Market column labels the resolved market');
    assert.ok(html.includes('applyFilters(state.contacts, f, state.workflows)'), 'filters run with the workflow list');
    // The bulk-workflow select is the ONLY place workflow names still
    // belong; it is unchanged by the filter fix.
    assert.ok(html.includes('id="bulkWorkflow"') || html.includes("getElementById('bulkWorkflow')"), 'bulk workflow select still present');
  });
  await check('20s stall fix (Nov 28): parallel enroll+threads, 15s timeout, skeleton, Retry', async () => {
    assert.ok(html.includes('await Promise.allSettled([') && html.includes("enrollGet('list'),"), 'enroll list and threads fire together');
    assert.ok(html.includes('Promise.allSettled([loadContacts(), syncTasksFromServer()])'), 'contacts and tasks boot in parallel');
    assert.ok(html.includes('AbortController'), 'api() has an abort controller');
    assert.ok(html.includes('15000'), '15s read timeout');
    assert.ok(html.includes('class="skel"'), 'skeleton row renders while loading');
    assert.ok(html.includes('onclick="loadContacts()"'), 'Retry button re-runs the load');
    assert.ok(html.includes('timed out'), 'timeout ends in an honest error, not a stuck spinner');
  });
  await check('enroll CSV chunking (Dec 2, 2026): handler posts 15-row batches, never one big paste', async () => {
    assert.ok(html.includes('enrollInChunks(enrollPost, parsed.contacts, ENROLL_CHUNK'), 'handler enrolls through enrollInChunks');
    assert.ok(!html.includes("enrollPost({ action: 'enroll', contacts: parsed.contacts })"), 'single big-batch post is gone');
    assert.ok(html.includes('ENROLL_CHUNK = 15'), 'chunk size pinned at 15');
    assert.ok(html.includes('(batch ') && html.includes(' of '), 'progress shows the batch count');
    assert.ok(html.includes('e.partial') && html.includes('re-paste only the rest'), 'mid-loop failure reports how many rows already landed');
  });

  console.log('— E. THE CONTACTS BUTTON on every main page —');
  const NAV_PAGES = ['index.html', 'contacts.html', 'conversations.html', 'workflows.html', 'calendar.html', 'dialer.html', 'closing-tracker.html', 'command-center.html'];
  for (const page of NAV_PAGES) {
    await check(page + ': Contacts button present, linking to /contacts.html', async () => {
      const h = readPage(page);
      assert.ok(h.includes('href="/contacts.html"'), page + ' has no link to /contacts.html');
      assert.ok(h.includes('Contacts</a>'), page + ' link is not labeled Contacts');
    });
  }
  await check('index.html: sidebar nav-item styled like Conversations, right after it', async () => {
    const h = readPage('index.html');
    const conv = h.indexOf('href="/conversations.html"');
    const contacts = h.indexOf('href="/contacts.html"');
    const cal = h.indexOf('href="/calendar.html"');
    assert.ok(conv > -1 && contacts > conv, 'Contacts must follow Conversations in the sidebar');
    assert.ok(cal > contacts, 'Contacts must sit before Calendar');
    const anchor = h.slice(h.lastIndexOf('<a', contacts), h.indexOf('</a>', contacts));
    assert.ok(anchor.includes('class="nav-item"'), 'Contacts entry must be a sidebar nav-item like Conversations');
    assert.ok(anchor.includes('👥'), 'Contacts entry carries its icon');
  });
  await check('contacts.html: its own Contacts button is the active nav entry', async () => {
    assert.ok(html.includes('class="back active" href="/contacts.html"'), 'contacts.html topbar Contacts button');
  });
  await check('contacts.html topbar links to the Pipeline page', async () => {
    assert.ok(html.includes('href="/pipeline.html"'), 'contacts.html has no link to /pipeline.html');
    assert.ok(fs.existsSync(path.join(__dirname, 'pipeline.html')), 'pipeline.html missing');
    const pipe = readPage('pipeline.html');
    assert.ok(pipe.includes('href="/contacts.html"'), 'pipeline.html links back to Contacts');
  });

  console.log('');
  console.log('contacts-regression: ' + passed + ' passed, ' + failed + ' failed');
  if (failures.length) {
    console.log('FAILURES:');
    for (const f of failures) console.log('  - ' + f);
    process.exit(1);
  }
  console.log('ALL CONTACTS CHECKS PASS');
})().catch((e) => {
  console.error('REGRESSION CRASHED: ' + (e && e.stack || e));
  process.exit(1);
});
