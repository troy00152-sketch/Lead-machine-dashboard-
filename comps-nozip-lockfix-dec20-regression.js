/* Dec 20 cert FAIL fixtures (build 0022 live 7:10 AM):
   Plaza full -> "2224 W 44th Street, Jacksonville, Florida" (no ZIP)
   dead-ended Add-ZIP, panel showed Hillside seed + Plaza $461,012;
   next Hillside inherited $461,012 lock over own $138,187.
   Run: node comps-nozip-lockfix-dec20-regression.js */
'use strict';
const fs = require('fs'); const assert = require('assert'); const vm = require('vm');
const idx = fs.readFileSync('index.html', 'utf8');
let pass = 0, fail = 0;
const check = (n, fn) => { try { fn(); pass++; console.log('ok - ' + n); }
  catch (e) { fail++; console.log('FAIL - ' + n + ': ' + e.message); } };
function extractFn(name) {
  const start = idx.indexOf('function ' + name + '(');
  assert.ok(start >= 0, name + ' present');
  let i = idx.indexOf('{', start), depth = 0;
  for (let j = i; j < idx.length; j++) {
    if (idx[j] === '{') depth++;
    else if (idx[j] === '}') { depth--; if (!depth) return idx.slice(start, j + 1); }
  } throw new Error('unbalanced ' + name);
}
const els = {};
const mkEl = () => ({ value:'', textContent:'', innerHTML:'', style:{}, classList:{add(){},remove(){}} });
['compListAddr','qoAddr','compARV','compSubjectCard','geminiCompsBox','countyVerifyBox','compMapPanel','compSubjectHead']
  .forEach(id => els[id] = mkEl());
const store = {};
const ctx = { console, location:{ hash:'' },
  history:{ replaceState:(a,b,url)=>{ ctx.location.hash = url; } },
  sessionStorage:{ getItem:k=>store[k]||null, setItem:(k,v)=>store[k]=v, removeItem:k=>delete store[k] },
  document:{ getElementById:id=>els[id]||null, querySelector:()=>null },
  compLoadedAddr:'', compHeadlineArv:0, compCanonicalArv:0, compPanelSeq:0, geminiPanelSeq:0, compServerApproved:null, compPendingApproved:null,
  compSubjectSqft:null, compSubjectBeds:null, compSubjectBaths:null,
  clearQuickOfferResult(){}, clearPiUnderwritingFor(){}, resetCompListingGate(){},
  esc:s=>String(s) };
ctx.window = ctx; vm.createContext(ctx);
/* COMP_STATE_NAMES var rides with compParseTypedAddress */
const stateVar = idx.slice(idx.indexOf('var COMP_STATE_NAMES'), idx.indexOf('function compParseTypedAddress'));
vm.runInContext(stateVar + ['compParseTypedAddress','compNormStreet','compExactZip','compAddrSameHouse','compHashFor','compExplicitSubject','compCountyForCard','compClearServerApproved']
  .map(extractFn).join('\n'), ctx);

const PLAZA = '229 Plaza Ave, Waterbury, CT 06710';
const PLAZA_ABBR = '229 Plaza Avenue, Waterbury, Connecticut';
const JAX = '2224 W 44th St, Jacksonville, FL 32209';
const JAX_ABBR = '2224 W 44th Street, Jacksonville, Florida';
const HILL = '3638 Hillside Ave, Indianapolis, IN 46218';

check('spelled-state no-ZIP parses street/city/ST (2224/Plaza/825/6418)', () => {
  assert.deepStrictEqual({...ctx.compParseTypedAddress(JAX_ABBR)},
    { street:'2224 W 44th Street', city:'Jacksonville', state:'FL' });
  assert.deepStrictEqual({...ctx.compParseTypedAddress(PLAZA_ABBR)},
    { street:'229 Plaza Avenue', city:'Waterbury', state:'CT' });
  assert.strictEqual(ctx.compParseTypedAddress('825 18th Place Southwest, Birmingham, Alabama').state, 'AL');
  assert.strictEqual(ctx.compParseTypedAddress('6418 5th Court South, Birmingham, Alabama').city, 'Birmingham');
  assert.strictEqual(ctx.compParseTypedAddress('3324 Cherry Run Road, Washington, North Carolina').state, 'NC');
});
check('abbreviated = full same house (2224/Plaza/825/6418)', () => {
  assert.ok(ctx.compAddrSameHouse(JAX_ABBR, JAX));
  assert.ok(ctx.compAddrSameHouse(PLAZA_ABBR, PLAZA));
  assert.ok(ctx.compAddrSameHouse('825 18th Place Southwest, Birmingham, Alabama', '825 18th Pl SW, Birmingham, AL 35211'));
  assert.ok(ctx.compAddrSameHouse('6418 Fifth Court South, Birmingham, Alabama', '6418 5th Ct S, Birmingham, AL 35212'));
  assert.ok(!ctx.compAddrSameHouse(JAX_ABBR, HILL));
});
check('county from spelled-state form (Duval/New Haven)', () => {
  assert.strictEqual(ctx.compCountyForCard(null, JAX_ABBR), 'Duval County, FL');
  assert.strictEqual(ctx.compCountyForCard(null, PLAZA_ABBR), 'New Haven County, CT');
});
check('ZIP resolve exact match across Street/St + spelled state', () => {
  const zip = ctx.compExactZip(JAX_ABBR,
    [{ street:'2224 W 44th St', city:'Jacksonville', state:'FL', zip:'32209' }]);
  assert.strictEqual(zip, '32209');
});
check('Plaza loaded -> explicit 2224 no-ZIP abbreviated: lock/field cleared, fields name 2224', () => {
  ctx.compLoadedAddr = PLAZA; ctx.compHeadlineArv = 461012; ctx.compCanonicalArv = 461012;
  els.compARV.value = '461012'; els.compListAddr.value = PLAZA; els.qoAddr.value = PLAZA;
  ctx.compExplicitSubject(JAX_ABBR);
  assert.strictEqual(ctx.compHeadlineArv, 0);
  assert.strictEqual(ctx.compCanonicalArv, 0);
  assert.strictEqual(els.compARV.value, '');
  assert.strictEqual(els.compListAddr.value, JAX_ABBR);
});
check('blocked search (loaded blank, stale lock) -> Hillside explicit: $461,012 never inherits', () => {
  ctx.compLoadedAddr = ''; ctx.compHeadlineArv = 461012; ctx.compCanonicalArv = 461012;
  els.compARV.value = '461012';
  ctx.compExplicitSubject(HILL);
  assert.strictEqual(ctx.compHeadlineArv, 0, 'approved must rebuild from Hillside $138,187, not Plaza');
  assert.strictEqual(ctx.compCanonicalArv, 0);
  assert.strictEqual(els.compARV.value, '');
});
check('same-house re-run keeps lock (2224 golden $110,900)', () => {
  ctx.compLoadedAddr = JAX; ctx.compHeadlineArv = 110900; ctx.compCanonicalArv = 110900;
  els.compARV.value = '110900';
  ctx.compExplicitSubject(JAX_ABBR);
  assert.strictEqual(ctx.compHeadlineArv, 110900);
  assert.strictEqual(els.compARV.value, '110900');
});
check('dead-end branch clears lock/panel/snapshot in source; seed panel gated on no explicit search', () => {
  assert.ok(idx.includes("compCanonicalArv = 0; compScreenPayload = null; compScreenPayloadAddr = ''; compExact3Stampable = false;"));
  assert.ok(idx.includes("sessionStorage.removeItem('ccCompsStateV1')"));
  assert.ok(idx.includes('explicit/blocked search never seeds Hillside panel'));
  assert.ok(idx.includes('stale field never prices a seed/other house'));
  assert.ok(/2026-12-2\d\.(?:0033-canonical-audit-r\d+|final-elite-r\d+-[a-z0-9-]+)/.test(idx));
});
check('realie server parse: spelled state, no ZIP, ordinal street', () => {
  const r = require('./netlify/functions/realie-comps.js')._test;
  assert.deepStrictEqual(r.parseAddress(r.normalizeAddress(JAX_ABBR)),
    { street:'2224 W 44th St', city:'Jacksonville', state:'FL', zip:'' });
  assert.strictEqual(r.normalizeAddress(JAX_ABBR), '2224 W 44th St, Jacksonville, FL');
  assert.strictEqual(r.normalizeAddress('825 18th Place Southwest Birmingham Alabama'),
    '825 18th Place SW, Birmingham, AL');
  assert.strictEqual(r.parseAddress('6418 5th Court South, Birmingham, Alabama 35212').state, 'AL');
  assert.strictEqual(r.parseAddress(JAX).zip, '32209');
});

check('0024 heading names current house immediately (blocked->Hillside, 6418->Plantation->2224)', () => {
  els.compSubjectHead.textContent = '📍 123 Main';
  ctx.compLoadedAddr = ''; ctx.compExplicitSubject(HILL);
  assert.strictEqual(els.compSubjectHead.textContent, '📍 ' + HILL);
  ctx.compLoadedAddr = '6418 5th Ct S, Birmingham, AL 35212';
  els.compSubjectHead.textContent = '📍 6418 5th Court South, Birmingham, Alabama';
  ctx.compExplicitSubject('4841 NW 7th Dr, Plantation, FL 33317');
  assert.strictEqual(els.compSubjectHead.textContent, '📍 4841 NW 7th Dr, Plantation, FL 33317');
  ctx.compLoadedAddr = '4841 NW 7th Dr, Plantation, FL 33317';
  ctx.compExplicitSubject(JAX);
  assert.strictEqual(els.compSubjectHead.textContent, '📍 ' + JAX);
  assert.ok(idx.includes("head.textContent = '📍 ' + s.addr"), 'restore derives heading');
  assert.ok(!idx.includes('s.subjectHead ||'), 'stored lagging heading never restored');
});
check('0024 825 spelled Place Southwest = full form identity/county/feed-key', () => {
  const r = require('./netlify/functions/realie-comps.js')._test;
  const spelled = '825 18th Place Southwest, Birmingham, Alabama';
  const full = '825 18th Pl SW, Birmingham, AL 35211';
  assert.strictEqual(r.normalizeAddress(spelled), '825 18th Pl SW, Birmingham, AL');
  assert.strictEqual(r.cacheKeyFor(spelled), r.cacheKeyFor(full), 'same feed cache key');
  const m = r.subjectMatchDetail(
    { address:'825 18th Pl SW', city:'Birmingham', state:'AL', zipCode:'35211' },
    r.parseAddress(r.normalizeAddress(spelled)));
  assert.ok(m.ok, 'identity gate accepts spelled: ' + m.reasons.join(';'));
  const mRaw = r.subjectMatchDetail(
    { address:'825 18th Pl SW', city:'Birmingham', state:'AL', zipCode:'35211' },
    r.parseAddress(spelled));
  assert.ok(mRaw.ok, 'raw spelled parse also matches (compound directional mapped)');
  assert.strictEqual(ctx.compCountyForCard(null, spelled), 'Jefferson County, AL');
  assert.ok(ctx.compAddrSameHouse(spelled, full));
});
check('0024 MAO basis: tier x (displayed ARV - $30k repairs), labeled', () => {
  const tierSrc = idx.slice(idx.indexOf('function compTier('), idx.indexOf('function compTierLabel('));
  const tctx = {}; vm.createContext(tctx); vm.runInContext(tierSrc, tctx);
  const mao = (arv, rep) => Math.round((arv - rep) * tctx.compTier(arv));
  assert.strictEqual(mao(138187, 30000), 86550, 'Hillside canonical MAO');
  assert.strictEqual(Math.round(mao(138187, 30000) * .7), 60585, 'Hillside LAO');
  assert.strictEqual(mao(487500, 30000), 388418, 'Plantation tier MAO at 30k');
  assert.strictEqual(mao(461012, 30000), 365929, 'Plaza tier MAO at 30k');
  assert.strictEqual(mao(110900, 30000), 56630, '2224 golden MAO stands');
  assert.ok(idx.includes('const dispMao = (d.mao != null && dispArv > geminiRepairs)'), 'Gemini MAO recomputed on displayed ARV');
  assert.ok(idx.includes("'% tier on displayed ARV"), 'repairs/tier basis labeled');
  assert.ok(idx.includes('compRepairsValue():30000), picked0.map'), 'panel sig includes repairs');
});

console.log(pass + '/' + (pass + fail) + ' passed');
process.exit(fail ? 1 : 0);
