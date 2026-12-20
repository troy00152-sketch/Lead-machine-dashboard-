/* Dec 19 post-deploy: persistence must not override explicit subject.
   Hillside persisted -> Run Comps 2224 lead modal -> 2224 wins;
   reload (no explicit flag) -> 2224 snapshot restores.
   Golden 2224 $110,900/$56,630/$39,641 + comp photo cell.
   Run: node comps-persist-explicit-dec19-regression.js */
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
const HILL = '3638 Hillside Ave, Indianapolis, IN 46218';
const JAX = '2224 W 44th St, Jacksonville, FL 32209';
const els = {};
const mkEl = () => ({ value:'', textContent:'', innerHTML:'', style:{}, classList:{add(){},remove(){}} });
['compListAddr','qoAddr','compARV','compSubjectHead','compSubjectCard','compLoadMsg','compMortMsg']
  .forEach(id => els[id] = mkEl());
const store = {};
const ctx = {
  console, window:{}, location:{ hash:'#comps/' + encodeURIComponent(HILL) },
  history:{ replaceState:(a,b,url)=>{ ctx.location.hash = url; } },
  sessionStorage:{ getItem:k=>store[k]||null, setItem:(k,v)=>store[k]=v, removeItem:k=>delete store[k] },
  document:{ getElementById:id=>els[id]||null, querySelector:()=>null },
  compRows:[], compPicks:[], compExcludedRows:[], compLoadedAddr:'', compLastAddr:'',
  compGateAddr:'', compListingAddr:'', compHeadlineArv:0, compCanonicalArv:0,
  compExact3Stampable:false, compConfidence:'', compConfidenceText:'', compBedBathMatch:null,
  compAppraiserFallback:null, compSubjectIsLot:false, compLotMarketValue:null, compLotAcres:null,
  compSubjectSqft:null, compSubjectAvm:null, compSubjectBeds:null, compSubjectBaths:null,
  compDetailData:null, compStabilityWarns:[], compSubjectLat:null, compSubjectLng:null,
  compFilters:{}, compLeadId:null, compLeadFacts:null, compMortFreeClear:false,
  compMortLoadedAddr:'', compMortSource:'', compMortDetail:null, compMortManualMode:false,
  compMortRecordsTried:false, compMortRecordsEmpty:false, compRestoring:false,
  syncCompFilterChips(){}, updateCompLinks(){}, setCompPropType(){},
  renderCompInsights(){}, renderCompMortgage(){}, renderCompList(){}, calcComp(){},
  renderCompMap(){}, updateQuickOfferResult(){},
  esc:s=>String(s), compPhotoRegister:()=>'g1',
};
ctx.window = ctx; vm.createContext(ctx);
vm.runInContext(['compHashFor','compExplicitSubject','compRestoreState','compAddrSameHouse','syncQuickOfferAddr','compPhotoCellHtml']
  .map(extractFn).join('\n'), ctx);

const snap = (addr, arv) => JSON.stringify({ v:2, addr, fields:{compListAddr:addr, qoAddr:addr, compARV:String(arv)},
  html:{}, subjectHead:'📍 '+addr, subjectCardShown:true, rows:[{address:'x',amount:arv}], picks:[],
  headlineArv:arv, canonicalArv:arv, filters:{radius:0,recency:0,beds:'any',sqft:'any'}, propType:'house' });

check('Hillside persisted, explicit 2224 wins: snapshot dropped, both fields 2224, restore refuses Hillside', () => {
  store.ccCompsStateV1 = snap(HILL, 139227);
  els.compListAddr.value = HILL; els.qoAddr.value = HILL; ctx.compLoadedAddr = HILL;
  ctx.compExplicitSubject(JAX);               /* lead modal, before showPage */
  assert.strictEqual(els.compListAddr.value, JAX);
  assert.strictEqual(els.qoAddr.value, JAX);
  assert.strictEqual(store.ccCompsStateV1, undefined, 'Hillside snapshot dropped');
  assert.strictEqual(ctx.location.hash, '#comps/' + encodeURIComponent(JAX));
  store.ccCompsStateV1 = snap(HILL, 139227);  /* even if it reappears */
  assert.strictEqual(ctx.compRestoreState(), false, 'restore refuses other house');
  assert.strictEqual(store.ccCompsStateV1, undefined);
});
check('sync: stale Hillside qoAddr never overwrites explicit 2224 main', () => {
  els.compListAddr.value = JAX; els.qoAddr.value = HILL; ctx.compLoadedAddr = HILL;
  ctx.syncQuickOfferAddr();
  assert.strictEqual(els.compListAddr.value, JAX);
  assert.strictEqual(els.qoAddr.value, JAX);
  delete ctx._compExplicitAddr;               /* typed-search path, no flag */
  els.compListAddr.value = JAX; els.qoAddr.value = HILL;
  ctx.syncQuickOfferAddr();
  assert.strictEqual(els.compListAddr.value, JAX, 'main new house wins over loaded qo');
  assert.strictEqual(els.qoAddr.value, JAX);
});
check('reload 2224: no explicit flag, snapshot restores verbatim golden', () => {
  delete ctx._compExplicitAddr;
  ctx.compRows = []; ctx.compLoadedAddr = '';
  store.ccCompsStateV1 = snap(JAX, 110900);
  ctx.location.hash = '#comps/' + encodeURIComponent(JAX);
  assert.strictEqual(ctx.compRestoreState(), true);
  assert.strictEqual(ctx.compLoadedAddr, JAX);
  assert.strictEqual(els.compListAddr.value, JAX);
  assert.strictEqual(els.compARV.value, '110900');
  const mao = Math.round((110900 - 30000) * 0.70), lao = Math.round(mao * 0.70);
  assert.strictEqual(mao, 56630); assert.strictEqual(lao, 39641);
});
check('comp photo cell: real photo renders, none is honest', () => {
  const html = ctx.compPhotoCellHtml([{src:'https://x/2224.jpg', label:'2224 front'}], JAX);
  assert.ok(html.includes('<img src="https://x/2224.jpg"') && html.includes('1 photo'));
  assert.ok(ctx.compPhotoCellHtml([], JAX).includes('No photo'));
});
check('entry paths explicit: lead modal before showPage, map, one-page, load funnel', () => {
  const lead = idx.slice(idx.indexOf('function openCompsForLead'));
  assert.ok(lead.indexOf('compExplicitSubject(addr)') < lead.indexOf("showPage('comps')"), 'explicit before restore');
  assert.ok(idx.includes("if(addr && typeof compExplicitSubject === 'function') compExplicitSubject(addr);"), 'load funnel');
  assert.ok((idx.match(/compExplicitSubject\(addr\)/g) || []).length >= 4, 'all entries');
});
console.log(pass + '/' + (pass + fail) + ' pass');
process.exit(fail ? 1 : 0);
