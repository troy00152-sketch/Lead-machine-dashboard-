// SMS daily count accuracy (Dec 19, 2026 — "63 sent today" audit).
// Census must reconcile: totals = sum(departments) = sum(markets)
// for conversation departments, dedupe by id, ET window, accepted
// vs delivered vs queued vs failed separated, unknown flagged.
const assert = require('assert');
const api = require('./netlify/functions/cc-conversations-api');
const { smsDailyCensus, etDateString } = api._test;
let n = 0; const ok = (name, fn) => { fn(); n++; console.log('ok -', name); };

// 2026-12-19 ET: 11:00 ET = 16:00Z; 2026-12-18 23:30 ET = 04:30Z Dec19
const T = (h, m) => Date.UTC(2026, 11, 19, h, m || 0);
const today = '2026-12-19';
const threads = [
  { key: '1', market: 'indianapolis', messages: [
    { id: 'a', dir: 'out', kind: 'first-text', status: 'delivered', at: T(16), body: 'hi' },
    { id: 'b', dir: 'out', kind: 'first-text', status: 'sent', at: T(16, 1), body: 'hi' },
    { id: 'c', dir: 'out', kind: 'first-text', status: 'failed', at: T(16, 2), body: 'hi' },
    { id: 'd', dir: 'in', status: 'received', at: T(17), body: 'yes' },
    { id: 'old', dir: 'out', kind: 'first-text', status: 'delivered', at: Date.UTC(2026, 11, 19, 4, 30), body: 'yesterday ET' },
  ]},
  { key: '2', market: 'carolina', messages: [
    { id: 'e', dir: 'out', via: 'bot', status: 'delivered', at: T(18), body: 'amber' },
    { id: 'f', dir: 'out', kind: 'manual', status: 'queued', at: T(18, 5), body: 'manual' },
    { id: 'a', dir: 'out', kind: 'first-text', status: 'delivered', at: T(16), body: 'hi' }, // duplicate id
    { id: 'g', dir: 'out', kind: 'revival-nurture', status: 'pending', at: T(19), body: 'revival' },
    { id: 'h', dir: 'out', kind: 'missed-call-texter', status: 'undelivered', at: T(19, 5), body: 'mc' },
    { id: 'i', dir: 'out', status: 'mystery', at: T(19, 10), body: '?' },
    { id: 'note1', dir: 'out', kind: 'note', status: 'sent', at: T(19, 15), body: 'note' },
    { id: 'iso', dir: 'out', kind: 'follow-up', status: 'sent', at: '2026-12-19T20:00:00.000Z', body: 'iso' },
  ]},
];
const c = smsDailyCensus(threads, today);

ok('ET window excludes Dec 18 23:30 ET send', () => assert.strictEqual(etDateString(Date.UTC(2026, 11, 19, 4, 30)), '2026-12-18'));
ok('ISO timestamps parse into ET date', () => assert.strictEqual(etDateString('2026-12-19T20:00:00.000Z'), today));
ok('accepted = delivered + sent-awaiting', () => { assert.strictEqual(c.totals.delivered, 2); assert.strictEqual(c.totals.awaiting, 4); assert.strictEqual(c.totals.sent, 4); });
ok('queued/pending separate from accepted', () => assert.strictEqual(c.totals.queued, 2));
ok('failed/undelivered separate', () => assert.strictEqual(c.totals.failed, 2));
ok('attempts identity', () => assert.strictEqual(c.totals.attempts, c.totals.sent + c.totals.failed + c.totals.queued));
ok('duplicate message id counted once', () => assert.strictEqual(c.completeness.duplicatesSkipped, 1));
ok('unknown status flagged incomplete, not guessed', () => { assert.strictEqual(c.completeness.unknownStatus, 1); assert.strictEqual(c.completeness.complete, false); });
ok('notes are not SMS', () => assert.strictEqual(c.totals.sent, 4));
ok('departments split', () => {
  assert.strictEqual(c.perDepartment.workflow.sent, 3); // a,b,iso
  assert.strictEqual(c.perDepartment.amber.sent, 1);
  assert.strictEqual(c.perDepartment.manual.queued, 1);
  assert.strictEqual(c.perDepartment.revival.queued, 1);
  assert.strictEqual(c.perDepartment['missed-call'].failed, 1);
});
ok('totals reconcile with departments and markets', () => {
  const sum = (o, f) => Object.values(o).reduce((a, b) => a + b[f], 0);
  for (const f of ['sent', 'failed', 'queued', 'attempts']) {
    assert.strictEqual(sum(c.perDepartment, f), c.totals[f], 'dept ' + f);
    assert.strictEqual(sum(c.perMarket, f), c.totals[f], 'market ' + f);
  }
});
ok('replies counted, not in sent', () => assert.strictEqual(c.totals.replies, 1));
ok('empty census is zero and complete', () => {
  const e = smsDailyCensus([], today);
  assert.strictEqual(e.totals.sent, 0); assert.strictEqual(e.completeness.complete, true);
});
console.log(`sms-daily-count ${n}/${n} passed`);

// Bell-63 follow-up (Dec 19, 2026): bell badge = open alerts, never
// SMS sent; every surface must agree and never ride browser cache.
const fs = require('fs'); const path = require('path');
const read = (f) => fs.readFileSync(path.join(__dirname, f), 'utf8');
const { isStaleTerminalCallFlag, groupNotifFlags, bellDerivedRows } = api._test;
const NOW = Date.UTC(2026, 11, 19, 2, 55);
ok('stale terminal call >48h hidden from bell', () => {
  assert.strictEqual(isStaleTerminalCallFlag({ type: 'stuck-call', dir: 'call', preview: 'Call has not connected', flaggedAt: NOW - 49 * 3600000 }, NOW), true);
  assert.strictEqual(isStaleTerminalCallFlag({ type: 'stuck-call', dir: 'call', preview: 'Call has not connected', flaggedAt: NOW - 3600000 }, NOW), false);
  assert.strictEqual(isStaleTerminalCallFlag({ type: 'new-reply', dir: 'in', preview: 'yes', flaggedAt: NOW - 99 * 3600000 }, NOW), false);
  assert.strictEqual(isStaleTerminalCallFlag({ type: 'silent-call', dir: 'call', preview: 'unbridged 516010s' }, NOW), true);
});
ok('grouped open count excludes dismissed', () => {
  const g = groupNotifFlags([
    { id: '1', phone: '3175550001', status: 'open', flaggedAt: NOW },
    { id: '2', phone: '3175550002', status: 'dismissed', flaggedAt: NOW },
  ]);
  assert.strictEqual(g.filter((x) => x.count > 0).length, 1);
});
ok('stats/bell fetches are no-store on every surface', () => {
  assert.ok(read('conversations.html').includes("cache: 'no-store'"));
  assert.ok(read('kpi.html').includes("action=stats',{credentials:'include',cache:'no-store'}"));
  assert.ok(read('command-center.html').includes("action=stats', { credentials:'include', cache:'no-store' }"));
  const idx = read('index.html');
  assert.ok(idx.includes("action=stats', { credentials:'include', cache:'no-store' }"));
  assert.ok(!idx.includes("action=stats', { credentials:'include' }"));
});
ok('dashboard labels SMS sent + stale, bell says alerts not SMS', () => {
  const idx = read('index.html');
  assert.ok(idx.includes('SMS sent today'));
  assert.ok(idx.includes('STALE count from'));
  assert.ok(idx.includes('open alerts — not SMS sent'));
});
ok('permanent photo map preserved in index deploy file', () => {
  const idx = read('index.html');
  assert.ok(idx.includes('Photo coverage'));
  assert.ok(idx.includes('🏠 Exterior') && idx.includes('🛰 Aerial'));
});

ok('bell all-sources: unread + missed-call rows, merged by phone', () => {
  const idx = {
    '3175550001': { phone: '+13175550001', unread: 3, preview: 'yes interested', lastDir: 'in', lastAt: NOW },
    '3175550002': { phone: '+13175550002', unread: 1, preview: 'Missed call', lastDir: 'in', lastAt: NOW - 1000 },
    '3175550003': { phone: '+13175550003', unread: 0, preview: 'ok', lastDir: 'out', lastAt: NOW },
    '3175550004': { phone: '+13175550004', unread: 5, preview: 'hi', lastDir: 'in', lastAt: NOW, archived: true },
    '3175550005': { phone: '+13175550005', unread: 2, preview: 'already flagged', lastDir: 'in', lastAt: NOW },
  };
  const rows = bellDerivedRows(idx, ['3175550005']);
  assert.strictEqual(rows.length, 2);
  assert.strictEqual(rows[0].type, 'unread-conversation');
  assert.strictEqual(rows[1].type, 'missed-call');
  assert.strictEqual(rows[1].dir, 'call');
  assert.ok(rows.every((r) => r.count === 1 && r.status === 'open'));
});
ok('bell count equals rows incl derived (63 flags + unread/missed > 63)', () => {
  const flags = Array.from({ length: 63 }, (_, i) => ({ id: String(i), phone: '3175551' + String(i).padStart(3, '0'), status: 'open', flaggedAt: NOW }));
  const groups = groupNotifFlags(flags).filter((g) => g.count > 0);
  const derived = bellDerivedRows({ '9045550001': { phone: '+19045550001', unread: 1, preview: 'Missed call', lastDir: 'in', lastAt: NOW } },
    groups.map((g) => g.phone));
  assert.strictEqual(groups.length + derived.length, 64);
});
console.log(`sms-daily-count+bell ${n}/${n} passed`);
