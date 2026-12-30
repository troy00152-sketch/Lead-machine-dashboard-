'use strict';
/* p0-17 Comp AI watchdog tests */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');

process.env.GATE_SECRET = 'p0-15-unit-test-secret';
const ROOT = path.resolve(__dirname, '..');
const CompAI = require(path.join(ROOT, 'assets/comp-ai.js'));
const gemini = require(path.join(ROOT, 'netlify/functions/gemini-comps.js'));
const T = gemini._test;
const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');

const NOW = Date.parse('2026-12-29T23:30:00-05:00');
const BHAM = { address: '1309 1st Ct W, Birmingham, AL 35204', beds: 4, baths: 1, sqft: 1056 };
const GV = '2110 E 3rd St, Greenville, NC 27858';

function staleBham() {
  return { status: 'ok', deterministic: true, engineVersion: 'p0-15', arv: 130000, mao: 80000, lao: 56000,
    subject: { address: '1309 1st Ct W, Birmingham, AL 35208', county: 'Jefferson County, AL', beds: 4, baths: 1, sqft: 1056 },
    best3: [{ address: '1613 1ST CT W, Birmingham, AL 35208', amount: 130000, date: '2017-09-06', beds: 3, baths: 1, sqft: 1188, distance: 0.27,
      why: 'verified sold comp — WIDENED close-match (120mo verified/any sqft/25mi), LOW, hand-check — pool-adjusted to subject' }] };
}
function goodBham() {
  return { status: 'ok', deterministic: true, engineVersion: 'p0-15', arv: 74323, mao: 31026, lao: 21718,
    subject: { address: '1309 1st Ct W, Birmingham, AL 35208', county: 'Jefferson County, AL', beds: 4, baths: 1, sqft: 1056 },
    best3: [{ address: '1305 4TH AVE W, Birmingham, AL 35208', amount: 72000, date: '2024-06-04', beds: null, baths: 1, sqft: 992, distance: 0.27 }] };
}
function daytonPayload() {
  return { status: 'ok', deterministic: true, engineVersion: 'p0-15', arv: 140900, arvLow: 128000, arvHigh: 150000, mao: 88720, lao: 62104,
    subject: { address: '1329 Lamar St, Dayton, OH 45404', apn: 'R72 05204 0092', county: 'Montgomery County, OH', beds: 2, baths: 1, sqft: 896 },
    best3: [
      { address: '417 Brandt St, Dayton, OH 45404', amount: 128000, date: '2026-12-15', beds: 2, baths: 1, sqft: 886, distance: 0.72 },
      { address: '2120 Bickmore Ave, Dayton, OH 45404', amount: 140900, date: '2026-11-30', beds: 2, baths: 1, sqft: 912, distance: 0.76 },
      { address: '435 Grove Ave, Dayton, OH 45404', amount: 150000, date: '2026-03-12', beds: 2, baths: 1, sqft: 812, distance: 0.14 }] };
}
function greenvilleDayton() {
  const d = daytonPayload();
  d.auditTrail = { subject: GV, marketContext: { county: 'Montgomery County, OH' }, selected: d.best3, rejected: [] };
  return d;
}

test('Comp AI: Birmingham 2017 sale (1613 1ST CT W, 120mo) flagged, then blocked after fresh retry still stale', async () => {
  const v = CompAI.validate(staleBham(), BHAM, { nowMs: NOW });
  assert.equal(v.verdict, 'flag');
  assert.ok(v.reasons.some(r => /Stale comp: 1613 1ST CT W.*2017-09-06.*\$130,000/.test(r)), v.reasons.join(' | '));
  assert.ok(v.reasons.some(r => /120-month/.test(r)));
  assert.ok(!v.reasons.some(r => /Subject mismatch/.test(r)), 'ZIP 35204 vs 35208 same house is not a subject mismatch');
  let calls = 0;
  const out = await CompAI.review(staleBham(), BHAM, { nowMs: NOW, side: 'server', retry: async () => { calls++; return staleBham(); } });
  assert.equal(calls, 1, 'exactly one retry');
  assert.equal(out.blocked, true);
  assert.equal(out.log.outcome, 'blocked');
  assert.equal(out.log.retried, true);
  assert.equal(out.result.arv, null);
  assert.equal(out.result.mao, null);
  assert.equal(out.result.lao, null);
  assert.equal(out.result.best3.length, 0, 'stale comp is not kept');
  const panel = CompAI.panelHtml(out.log);
  assert.match(panel, /Comp AI: blocked/);
  assert.match(panel, /1613 1ST CT W/);
  assert.match(panel, /data-comp-ai-retry/);
});

test('Comp AI: Greenville 2110 E 3rd St showing Dayton comps / Montgomery County, OH flagged as subject mismatch', async () => {
  const v = CompAI.validate(greenvilleDayton(), GV, { nowMs: NOW });
  assert.equal(v.verdict, 'flag');
  assert.equal(v.subjectMismatch, true);
  assert.ok(v.reasons.some(r => /Subject mismatch.*Dayton/.test(r)), v.reasons.join(' | '));
  assert.ok(v.reasons.some(r => /Montgomery County, OH/.test(r)));
  const sameAddrWrongCounty = Object.assign(greenvilleDayton(), { subject: { address: GV, county: 'Montgomery County, OH' } });
  const v2 = CompAI.validate(sameAddrWrongCounty, GV, { nowMs: NOW });
  assert.equal(v2.verdict, 'flag');
  assert.ok(v2.reasons.some(r => /county "Montgomery County, OH"/.test(r)));
  const out = await CompAI.review(greenvilleDayton(), GV, { nowMs: NOW, retry: async () => greenvilleDayton() });
  assert.equal(out.blocked, true);
  assert.equal(out.result.arv, null);
  assert.equal(out.result.best3.length, 0, 'other-house comps are never kept');
});

test('Comp AI: good Birmingham result passes (1305 4th Ave W, $72,000, 2024-06-04, ARV $74,323)', async () => {
  const g = goodBham();
  const out = await CompAI.review(g, BHAM, { nowMs: NOW, retry: async () => { throw new Error('must not retry a pass'); } });
  assert.equal(out.blocked, false);
  assert.equal(out.log.outcome, 'pass');
  assert.equal(out.result.arv, 74323);
  assert.equal(out.result.best3[0].amount, 72000);
  assert.equal(g.compAi, undefined, 'input not mutated');
});

test('Comp AI: good Dayton result passes (1329 Lamar St, ARV $140,900)', async () => {
  const out = await CompAI.review(daytonPayload(), '1329 Lamar St, Dayton, OH 45404', { nowMs: NOW });
  assert.equal(out.log.outcome, 'pass');
  assert.equal(out.result.arv, 140900);
  assert.equal(out.result.mao, 88720);
});

test('Comp AI: retry success — flagged first run, fresh retry good -> fixed', async () => {
  let calls = 0;
  const out = await CompAI.review(staleBham(), BHAM, { nowMs: NOW, retry: async () => { calls++; return goodBham(); } });
  assert.equal(calls, 1);
  assert.equal(out.blocked, false);
  assert.equal(out.log.outcome, 'fixed');
  assert.equal(out.log.retried, true);
  assert.ok(out.log.reasons.some(r => /1613 1ST CT W/.test(r)));
  assert.equal(out.result.arv, 74323);
  assert.match(CompAI.panelHtml(out.log), /fresh retry fixed it/);
});

test('Comp AI: retry still bad — blocked, keeps only good comps, withholds numbers', async () => {
  const mixed = goodBham();
  mixed.arv = 99000; mixed.mao = 50000; mixed.lao = 35000;
  mixed.best3 = mixed.best3.concat(staleBham().best3, [{ address: '1321 2ND AVE W, Birmingham, AL 35208', amount: 99500, date: '2025-11-06', beds: 1, baths: 1, sqft: 1000, distance: 0.3 }]);
  const out = await CompAI.review(staleBham(), BHAM, { nowMs: NOW, retry: async () => mixed });
  assert.equal(out.blocked, true);
  assert.equal(out.result.arv, null);
  assert.equal(out.result.mao, null);
  assert.equal(out.result.lao, null);
  assert.deepEqual(out.result.best3.map(c => c.address), ['1305 4TH AVE W, Birmingham, AL 35208']);
  assert.ok(out.log.retryReasons.some(r => /Bed mismatch: 1321 2ND AVE W/.test(r)), out.log.retryReasons.join(' | '));
  assert.deepEqual(out.log.keptComps, ['1305 4TH AVE W, Birmingham, AL 35208']);
});

test('Comp AI: other checks — distance, sqft, engine/cache version, ARV missing, comps empty; exclusions skipped', async () => {
  const far = goodBham(); far.best3 = [Object.assign({}, far.best3[0], { distance: 31 })];
  assert.ok(CompAI.validate(far, BHAM, { nowMs: NOW }).reasons.some(r => /Distance/.test(r)));
  const sq = goodBham(); sq.best3 = [Object.assign({}, sq.best3[0], { sqft: 2400 })];
  assert.ok(CompAI.validate(sq, BHAM, { nowMs: NOW }).reasons.some(r => /Sqft mismatch/.test(r)));
  const ev = goodBham(); ev.engineVersion = 'p0-13';
  assert.ok(CompAI.validate(ev, BHAM, { nowMs: NOW }).reasons.some(r => /Engine version mismatch/.test(r)));
  const cv = goodBham(); cv.evidenceCacheVersion = 'ev8-density2';
  assert.ok(CompAI.validate(cv, BHAM, { nowMs: NOW }).reasons.some(r => /cache version mismatch/.test(r)));
  const noArv = goodBham(); noArv.arv = null;
  assert.ok(CompAI.validate(noArv, BHAM, { nowMs: NOW }).reasons.some(r => /ARV missing/.test(r)));
  const empty = goodBham(); empty.best3 = [];
  assert.ok(CompAI.validate(empty, BHAM, { nowMs: NOW }).reasons.some(r => /Comps empty/.test(r)));
  const nd = { status: 'ok', nonDisclosureExcluded: true, arv: null, best3: [], subject: { address: '1 Main St, Austin, TX 78701' } };
  assert.equal(CompAI.validate(nd, '1 Main St, Austin, TX 78701').verdict, 'skip');
  const ndOut = await CompAI.review(nd, '1 Main St, Austin, TX 78701', { retry: async () => { throw new Error('no retry for excluded'); } });
  assert.equal(ndOut.blocked, false);
  assert.equal(ndOut.result.nonDisclosureExcluded, true);
  const q = { status: 'ok', quarantineHold: true, arv: null, best3: [], subject: { address: BHAM.address } };
  assert.equal(CompAI.validate(q, BHAM).verdict, 'pass');
});

test('Comp AI: deferred server retry asks client for the one fresh retry', async () => {
  const out = await CompAI.review(staleBham(), BHAM, { nowMs: NOW, retry: async () => ({ __compAiRetryDeferred: true }) });
  assert.equal(out.blocked, true);
  assert.equal(out.result.arv, null);
  assert.equal(out.log.clientRetry, true);
  assert.equal(out.log.retried, false);
});

function cookie() {
  const exp = Math.floor(Date.now() / 1000) + 3600;
  return 'lm_auth=' + exp + '.' + crypto.createHmac('sha256', process.env.GATE_SECRET).update(String(exp)).digest('hex');
}
function memStore() {
  const mem = new Map();
  return { mem,
    async get(k) { return mem.has(k) ? JSON.parse(mem.get(k)) : null; },
    async setJSON(k, v) { mem.set(k, JSON.stringify(v)); },
    async delete(k) { mem.delete(k); },
    async list() { return { blobs: [] }; } };
}
async function call(body) {
  const r = await gemini.handler({ httpMethod: 'POST', headers: { cookie: cookie() }, body: JSON.stringify(body) });
  return JSON.parse(r.body);
}

test('Comp AI server: real engine — good Birmingham ARV $74,323 and Dayton ARV $140,900 pass with Comp AI log', async () => {
  T.setCacheStore(memStore());
  const b = await call({ subject: { address: '1309 1st Ct W, Birmingham, AL 35208', beds: 4, baths: 1, sqft: 1056 }, repairs: 30000,
    sales: [{ address: '1305 4TH AVE W, Birmingham, AL 35208', amount: 72000, date: '2024-06-04', beds: null, baths: 1, sqft: 992, distance: 0.27, source: 'Jefferson County AL CAPture deed record', sourceRef: 'parcel-1305', soldStatus: 'recorded sale', verified: true }] });
  assert.equal(b.arv, 74323);
  assert.equal(b.compAi && b.compAi.outcome, 'pass');
  assert.ok(b.best3.some(c => /1305 4TH AVE W/i.test(c.address) && c.amount === 72000 && c.date === '2024-06-04'));
  const d = await call({ subject: { address: '1329 Lamar St, Dayton, OH 45404', beds: 2, baths: 1, sqft: 896, yearBuilt: 1920 }, repairs: 30000,
    sales: daytonPayload().best3.map(c => Object.assign({ source: 'Montgomery County OH', sourceRef: 'r-' + c.amount, soldStatus: 'recorded sale', verified: true }, c)) });
  assert.equal(d.arv, 140900);
  assert.equal(d.mao, 88720);
  assert.equal(d.lao, 62104);
  assert.equal(d.compAi && d.compAi.outcome, 'pass');
});

test('Comp AI server: stale cached Birmingham 2017 result -> fresh retry bypasses cache -> fixed or blocked, never shows $130,000', async () => {
  const store = memStore();
  T.setCacheStore(store);
  const stale = Object.assign(staleBham(), { stampable: false, subject: { address: '1309 1st Ct W, Birmingham, AL 35208', county: 'Jefferson County, AL', beds: 4, baths: 1, sqft: 1056 } });
  for (const k of T.canonicalFreezeKeys({ address: '1309 1st Ct W, Birmingham, AL 35208' })) await store.setJSON(k, stale);
  for (const k of T.compsCacheKeys({ address: '1309 1st Ct W, Birmingham, AL 35208' })) await store.setJSON(k, stale);
  const d = await call({ subject: { address: '1309 1st Ct W, Birmingham, AL 35208', beds: 4, baths: 1, sqft: 1056 }, repairs: 30000, sales: [] });
  assert.ok(d.compAi, 'Comp AI log attached');
  assert.notEqual(d.arv, 130000, 'stale 2017 ARV never served');
  assert.ok(!(d.best3 || []).some(c => /1613 1ST CT W/i.test(c.address)), '1613 1ST CT W never served');
  assert.ok(['pass', 'fixed', 'blocked'].includes(d.compAi.outcome), d.compAi.outcome);
  if (d.compAi.outcome !== 'pass') assert.equal(d.compAi.reasons.some(r => /1613 1ST CT W/.test(r)), true);
  console.log('    server stale-cache outcome:', d.compAi.outcome, 'retried', d.compAi.retried, 'arv', d.arv, JSON.stringify(d.compAi.reasons));
});

test('Comp AI server: Greenville never returns Dayton numbers and carries a Comp AI log', async () => {
  const store = memStore();
  T.setCacheStore(store);
  const dayton = Object.assign(daytonPayload(), { stampable: true, approved: true });
  const apnSuffix = 'apn-r72052040092-montgomery-oh';
  await store.setJSON('canonical-freeze:p0-15:' + apnSuffix, dayton);
  await store.setJSON('screen-fallback:p0-15:' + apnSuffix, Object.assign({ v: 1, cachedAt: Date.now() }, dayton));
  const d = await call({ subject: { address: GV, apn: 'R72 05204 0092', county: 'Montgomery County, OH' }, sales: [], repairs: 30000, budgetMs: 5000 });
  assert.notEqual(d.arv, 140900);
  assert.ok(!(d.best3 || []).some(b => /Dayton|Brandt|Bickmore|Grove/i.test(b.address)));
  assert.ok(d.compAi && d.compAi.agent === 'Comp AI');
  console.log('    server Greenville outcome:', d.compAi.outcome, 'arv', d.arv, JSON.stringify(d.compAi.reasons), JSON.stringify(d.compAi.retryReasons));
});

test('Comp AI client: index.html loads shared module, guard runs before render, blocked notice + log panel wired, build label p0-17', () => {
  assert.match(html, /<script src="assets\/comp-ai\.js" defer><\/script>/);
  assert.match(html, /window\.CC_BUILD_STAMP = '2026-12-29\.p0-19-comps-unified';/);
  assert.match(html, /d = await compAiGuard\(addr, d, sales, geminiRepairs, _fromCache\)/);
  assert.ok(html.indexOf('compAiGuard(addr, d, sales') < html.indexOf('if(d && !compPayloadMatchesAddr(d, addr)) d = null;'), 'guard runs before subject-mismatch nulling');
  assert.match(html, /compAiBlocked/);
  assert.match(html, /compAuditTrailHtml\(\) \+ compAiPanelHtml\(\)/);
  assert.match(html, /compAiFresh: true/);
  assert.match(html, /!\(d && \(d\.quarantineHold \|\| d\.compAiBlocked\)\)/);
  const re = /<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi;
  let m; while ((m = re.exec(html))) { if (m[1].trim()) new vm.Script(m[1], { filename: 'index.html' }); }
  const srv = fs.readFileSync(path.join(ROOT, 'netlify/functions/gemini-comps.js'), 'utf8');
  assert.match(srv, /require\('\.\.\/\.\.\/assets\/comp-ai\.js'\)/);
  assert.match(srv, /compAiFresh === true/);
});

test('Comp AI client guard: saved stale Birmingham copy retried fresh; still bad -> blocked', async () => {
  const start = html.indexOf('let compAiLastLog = null;');
  const end = html.indexOf('async function runGeminiComps(){', start);
  assert.ok(start > 0 && end > start);
  const src = html.slice(start, end);
  async function run(freshResponse) {
    const calls = [];
    const ctx = { CompAI, console, compLoadedAddr: BHAM.address, compSubjectBeds: 4, compSubjectBaths: 1, compSubjectSqft: 1056, compDetailData: null,
      compAddrSameHouse: (a, b) => String(a).slice(0, 12).toLowerCase() === String(b).slice(0, 12).toLowerCase(),
      ccFetchTimeout: async (url, o) => { calls.push(JSON.parse(o.body)); return { json: async () => freshResponse }; } };
    vm.createContext(ctx);
    vm.runInContext(src, ctx);
    const out = await ctx.compAiGuard(BHAM.address, staleBham(), [], 30000, true);
    return { out, calls, ctx };
  }
  let r = await run(goodBham());
  assert.equal(r.calls.length, 1);
  assert.equal(r.calls[0].compAiFresh, true, 'retry is a fresh uncached run');
  assert.equal(r.out.arv, 74323);
  assert.equal(r.out.compAi.outcome, 'fixed');
  r = await run(staleBham());
  assert.equal(r.calls.length, 1);
  assert.equal(r.out.compAiBlocked, true);
  assert.equal(r.out.arv, null);
  assert.match(r.ctx.compAiPanelHtml(), /Comp AI: blocked/);
  /* Server already retried and blocked: client does not retry again. */
  const blockedByServer = CompAI.blockResult(staleBham(), CompAI.validate(staleBham(), BHAM), { agent: 'Comp AI', side: 'server', outcome: 'blocked', retried: true, reasons: ['x'], retryReasons: ['x'], keptComps: [], at: '' });
  const calls = [];
  const ctx = { CompAI, console, compSubjectBeds: 4, compSubjectBaths: 1, compSubjectSqft: 1056, compDetailData: null, compAddrSameHouse: () => true,
    ccFetchTimeout: async (u, o) => { calls.push(o); return { json: async () => goodBham() }; } };
  vm.createContext(ctx); vm.runInContext(src, ctx);
  const o2 = await ctx.compAiGuard(BHAM.address, blockedByServer, [], 30000, false);
  assert.equal(calls.length, 0);
  assert.equal(o2.compAiBlocked, true);
});
