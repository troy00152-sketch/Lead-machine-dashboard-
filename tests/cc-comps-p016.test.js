'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');

function extract(name) {
  const start = html.indexOf('function ' + name + '(');
  assert.ok(start >= 0, 'missing ' + name);
  let i = html.indexOf('{', start), depth = 0;
  for (; i < html.length; i++) {
    if (html[i] === '{') depth++;
    else if (html[i] === '}') { depth--; if (depth === 0) break; }
  }
  return html.slice(start, i + 1);
}

function makeStorage(init) {
  const m = new Map(Object.entries(init || {}));
  return {
    getItem: k => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { m.set(k, String(v)); },
    removeItem: k => { m.delete(k); },
    _m: m
  };
}

const BHAM = '1309 1st Ct W, Birmingham, AL 35204';
const GV = '2110 E 3rd St, Greenville, NC 27858';
function oldBhamTrail() {
  return { version: 'comp-audit-trail-v2-canonical-0033', at: '2026-12-28T18:00:00.000Z', subject: BHAM,
    selected: [{ address: '1613 1ST CT W', amount: 60000, date: '2017-05-01', soldStatus: 'sold', source: 'county', sourceRef: 'x',
      reason: 'verified sold comp — WIDENED close-match (120mo verified/any sqft/25mi), LOW, hand-check — pool-adjusted to subject' }],
    rejected: [] };
}
function auditKeyLike(addr) { return String(addr || '').toLowerCase().replace(/[^a-z0-9]+/g, '-'); }

function ctxWith(storage) {
  const ctx = {
    localStorage: storage, console,
    compAuditTrail: null, compAuditPropertyId: '',
    compSubjectVerification: null,
    esc: s => String(s == null ? '' : s),
    compScrubValuationText: s => String(s == null ? '' : s),
    document: { getElementById: () => null },
    compAuditKey: auditKeyLike,
    compAuditSameHouse: (a, b) => auditKeyLike(a).split('-').slice(0, 4).join('-') === auditKeyLike(b).split('-').slice(0, 4).join('-'),
    compAuditNormalize: (trail, addr) => {
      if (!trail || typeof trail !== 'object' || (!Array.isArray(trail.selected) && !Array.isArray(trail.rejected))) return null;
      const selected = trail.selected || [], rejected = trail.rejected || [];
      return Object.assign({}, trail, { subject: trail.subject || addr || null, selected, rejected,
        history: trail.history || [], counts: { selected: selected.length, rejected: rejected.length } });
    },
    compAuditMergeHistory: (prev, next) => { next.history = (prev.history || []).concat([{ at: prev.at, selected: prev.selected, rejected: prev.rejected, counts: prev.counts }]); return next; },
    compAuditSaleEvidence: () => ({ verified: true }),
    renderCompInsights: () => {},
    compAuditBuildFromCanonical: () => null,
    compAuditRowHtml: r => '<div>' + (r.address || '') + ' ' + (r.reason || '') + '</div>',
    COMP_FACTOR_LABELS: [], COMP_FACTOR_SCORED: {},
    compScreenDisclosure: () => ''
  };
  vm.createContext(ctx);
  const consts = html.match(/const COMP_AUDIT_STORE_KEY[\s\S]*?let compAuditUnavailable = '';[^\n]*/)[0];
  vm.runInContext(consts + '\n' + ['compAuditEntryCurrent', 'compAuditStoreRead', 'compAuditLegacyRestore', 'compAuditLegacyPrior',
    'compAuditRestoreFor', 'compAuditAdopt', 'compPersistAuditTrail', 'compAuditPriorHtml', 'compAuditTrailHtml', 'compMarkAuditUnavailable'].map(extract).join('\n'), ctx);
  return ctx;
}

test('p0-16: old unstamped V1 trail (Dec 28 Birmingham 120mo) is not current, only prior history', () => {
  const key = auditKeyLike(BHAM);
  const ctx = ctxWith(makeStorage({ ccCompAuditTrailV1: JSON.stringify({ [key]: { addr: BHAM, at: '2026-12-28T18:00:00.000Z', auditTrail: oldBhamTrail() } }) }));
  const cur = ctx.compAuditRestoreFor(BHAM);
  assert.equal(cur, null, 'unstamped saved trail must not be current');
  const out = ctx.compAuditTrailHtml();
  assert.doesNotMatch(out, /Selected Comparable Sales — verified sold/);
  assert.doesNotMatch(out, /120mo verified/);
  assert.match(out, /Prior saved audit \(history only/);
});

test('p0-16: V2 trail stamped with old engine or another subject is not current', () => {
  const key = auditKeyLike(BHAM);
  let ctx = ctxWith(makeStorage({ ccCompAuditTrailV2: JSON.stringify({ [key]: { engineVersion: 'p0-14', addr: BHAM, auditTrail: oldBhamTrail() } }) }));
  assert.equal(ctx.compAuditRestoreFor(BHAM), null);
  ctx = ctxWith(makeStorage({ ccCompAuditTrailV2: JSON.stringify({ [key]: { engineVersion: 'p0-16', addr: GV, auditTrail: Object.assign(oldBhamTrail(), { subject: GV }) } }) }));
  assert.equal(ctx.compAuditRestoreFor(BHAM), null, 'other-subject entry under this key refused');
});

test('p0-16: fresh server audit becomes current and is saved stamped in V2', () => {
  const store = makeStorage({});
  const ctx = ctxWith(store);
  const fresh = { at: '2026-12-30T04:20:00.000Z', subject: BHAM, source: 'canonical gemini-comps',
    selected: [{ address: '1305 4TH AVE W', reason: 'verified sold comp' }], rejected: [] };
  const got = ctx.compAuditAdopt(BHAM, fresh, { status: 'ok', auditTrail: fresh });
  assert.ok(got && got.selected.length === 1);
  assert.match(ctx.compAuditTrailHtml(), /Selected Comparable Sales — verified sold \(1\)/);
  const saved = JSON.parse(store.getItem('ccCompAuditTrailV2'));
  const entry = saved[auditKeyLike(BHAM)];
  assert.equal(entry.engineVersion, 'p0-16');
  assert.equal(entry.addr, BHAM);
  assert.equal(store.getItem('ccCompAuditTrailV1'), null);
  assert.equal(ctx.compAuditRestoreFor(BHAM).selected[0].address, '1305 4TH AVE W');
});

test('p0-16: read with no audit does not promote a saved trail to current', () => {
  const key = auditKeyLike(GV);
  const dayton = { at: '2026-12-28T18:00:00.000Z', subject: GV, marketContext: { county: 'Montgomery County, OH' },
    selected: [{ address: '417 Brandt', reason: 'x' }], rejected: [] };
  const ctx = ctxWith(makeStorage({ ccCompAuditTrailV1: JSON.stringify({ [key]: { addr: GV, auditTrail: dayton } }) }));
  const got = ctx.compAuditAdopt(GV, null, { status: 'ok', best3: [] });
  assert.equal(got, null);
  const out = ctx.compAuditTrailHtml();
  assert.doesNotMatch(out, /Selected Comparable Sales — verified sold/);
  assert.doesNotMatch(out, /Montgomery County/);
});

test('p0-16: failed/timed-out fresh read shows comps unavailable, not the saved trail', () => {
  const store = makeStorage({});
  const ctx = ctxWith(store);
  const fresh = { at: '2026-12-30T04:20:00.000Z', subject: BHAM, selected: [{ address: '1305 4TH AVE W', reason: 'verified sold comp' }], rejected: [] };
  ctx.compAuditAdopt(BHAM, fresh, { status: 'ok' });
  ctx.compMarkAuditUnavailable(BHAM);
  const out = ctx.compAuditTrailHtml();
  assert.match(out, /Comps unavailable/);
  assert.match(out, /data-comps-unavailable/);
  assert.doesNotMatch(out, /Selected Comparable Sales — verified sold/);
  assert.match(html, /if\(typeof compMarkAuditUnavailable === 'function'\) compMarkAuditUnavailable\(addr\);/);
  assert.match(html, /Comps unavailable — the fresh comp read failed or timed out/);
});

test('p0-16: snapshot is engine-stamped, old snapshots refused, restore always reruns fresh comps', () => {
  assert.match(html, /const snap = \{ v:10, engineVersion: COMP_AUDIT_ENGINE/);
  assert.match(html, /s\.v !== 10 \|\| s\.engineVersion !== COMP_AUDIT_ENGINE/);
  assert.match(html, /compAuditTrail = null; \/\* p0-16: snapshot audit is never current/);
  const restore = extract('compRestoreState');
  assert.match(restore, /loadCompsForAddress\(\)/);
  assert.match(html, /window\.CC_BUILD_STAMP = '2026-12-29\.p0-19-comps-unified';/);
});

test('p0-16: inline scripts parse', () => {
  for (const file of ['index.html', 'conversations.html']) {
    const h = fs.readFileSync(path.join(ROOT, file), 'utf8');
    const re = /<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi;
    let m, n = 0;
    while ((m = re.exec(h))) { if (!m[1].trim()) continue; new vm.Script(m[1], { filename: file }); n++; }
    assert.ok(n > 0);
  }
});
