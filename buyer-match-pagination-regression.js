// buyer-match-pagination-regression.js — Buyer Match Ai Next-button
// pagination (Dec 11, 2026, Troy: the list stopped at the top 100 with
// no way to see the rest of the 1,000+ matches in the Command Center).
// Run: node buyer-match-pagination-regression.js
// Fixtures + stubbed DOM/fetch only — the fetch stub calls the REAL
// local buyer-match handler, zero network, zero real calls/texts.
// Exits 1 on any failure.
//
// Covers:
//   1. Server (netlify/functions/buyer-match.js): offset/limit slice the
//      ranked list in order — page 2 is buyers 101-200, no repeats, none
//      skipped; last partial page; offset past the end; limit clamped to
//      100; negative offset treated as 0; no offset/limit = old top-100.
//   2. Static checks (index.html): 100/page state, pagination container,
//      Next/Back controls with buyer ranges, page indicator, offset in
//      the fetch body, filter-change resets to page 1, intro copy no
//      longer says "up to 100".
//   3. Page flow (the REAL extracted runBuyerMatch + pagination code
//      from index.html, run in a stubbed DOM): fresh search for
//      2224 W 44th St, Jacksonville, FL 32209 renders 100 cards on page
//      1; Next renders buyers 101-200; Next again 201-300; Back returns
//      to page 2 then page 1 with the SAME buyers (deterministic); a
//      filter change on a page turn resets to page 1; Call/Text buttons
//      (from the 904) and the DNC block still render on page 2.
const fs = require('fs');
const path = require('path');
const vm = require('vm');

let pass = 0, fail = 0;
function check(name, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (ok) { pass++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name + ' — expected ' + JSON.stringify(expected) + ', got ' + JSON.stringify(actual)); }
}
function has(name, hay, needle) { check(name, String(hay).includes(needle), true); }
function lacks(name, hay, needle) { check(name, String(hay).includes(needle), false); }

const SRC = __dirname;
const read = (p) => fs.readFileSync(path.join(SRC, p), 'utf8');
const indexHtml = read('index.html');
const match = require('./netlify/functions/buyer-match.js');

const DEAL = { zip: '32209', city: 'Jacksonville', state: 'FL', price: 52900, filters: {} };
async function callMatch(body) {
  const r = await match.handler({ httpMethod: 'POST', body: JSON.stringify(body) });
  return JSON.parse(r.body);
}
const ident = (b) => b.name + '|' + ((b.phones || [])[0] || {}).phone;

// ---- 1. Server pagination ----
(async () => {
  console.log('server pagination:');
  const p1 = await callMatch(DEAL);
  check('default total is the live total (>1000)', p1.total > 1000, true);
  check('default returns 100 buyers', p1.buyers.length, 100);
  check('default echoes offset 0', p1.offset, 0);
  check('default echoes limit 100', p1.limit, 100);
  const p1ids = p1.buyers.map(ident);

  const p2 = await callMatch({ ...DEAL, offset: 100, limit: 100 });
  check('page 2 returns 100 buyers', p2.buyers.length, 100);
  check('page 2 echoes offset 100', p2.offset, 100);
  check('page 2 first buyer differs from page 1 first', p2.buyers[0].name !== p1.buyers[0].name, true);
  check('page 1 and page 2 do not overlap', p2.buyers.map(ident).filter((id) => p1ids.includes(id)).length, 0);
  check('page 2 total matches page 1 total', p2.total, p1.total);

  const p2again = await callMatch({ ...DEAL, offset: 100, limit: 100 });
  check('page 2 is deterministic', p2again.buyers.map(ident), p2.buyers.map(ident));

  const lastPage = Math.floor((p1.total - 1) / 100) * 100;
  const plast = await callMatch({ ...DEAL, offset: lastPage, limit: 100 });
  check('last page is the partial remainder', plast.buyers.length, p1.total - lastPage);
  check('last page + page 1 still no overlap', plast.buyers.map(ident).filter((id) => p1ids.includes(id)).length, 0);

  const past = await callMatch({ ...DEAL, offset: p1.total + 500, limit: 100 });
  check('offset past the end returns 0 buyers', past.buyers.length, 0);
  check('offset past the end keeps the total', past.total, p1.total);

  const big = await callMatch({ ...DEAL, limit: 500 });
  check('limit 500 clamps to 100', big.limit, 100);
  check('limit 500 returns 100 buyers', big.buyers.length, 100);
  const neg = await callMatch({ ...DEAL, offset: -5 });
  check('negative offset treated as 0', neg.offset, 0);
  check('negative offset returns page 1', neg.buyers.map(ident), p1ids);

  const noArgs = await callMatch({ zip: '32209', city: 'Jacksonville', state: 'FL', price: 52900, filters: {} });
  check('no offset/limit (blast caller) still gets page 1', noArgs.buyers.map(ident), p1ids);

  // ---- 2. Static checks on the page ----
  console.log('page static checks:');
  has('BM_PER_PAGE is 100', indexHtml, 'const BM_PER_PAGE = 100;');
  has('bmPagination container exists', indexHtml, 'id="bmPagination"');
  has('bmRenderPagination defined', indexHtml, 'function bmRenderPagination(){');
  has('bmGoPage defined', indexHtml, 'function bmGoPage(n){');
  has('Next button shows the next buyer range', indexHtml, 'Next → buyers');
  has('Back button present', indexHtml, '← Back');
  has('page indicator with buyer range', indexHtml, 'Page ${bmPage + 1} of ${totalPages} · buyers');
  has('fetch sends offset', indexHtml, 'offset: bmPage * BM_PER_PAGE');
  has('fetch sends limit', indexHtml, 'limit: BM_PER_PAGE');
  has('filter change resets to page 1', indexHtml, "if(bmFiltersKey() !== bmLastReq.filtersKey){");
  has('status shows the buyer range', indexHtml, 'showing buyers ${bmStartN}–${bmEndN} of');
  lacks('intro no longer says "up to 100"', indexHtml, 'ranks up to 100 real cash buyers');
  has('intro says 100 per page', indexHtml, '100 per page — use Next → to see them all');

  // ---- 3. Page flow in a stubbed DOM ----
  console.log('page flow (stubbed DOM, real page code + real handler):');
  const start = indexHtml.indexOf('let bmResults = [];');
  const end = indexHtml.indexOf('function openBuyerProfile(i){');
  if (start < 0 || end < 0 || end <= start) { fail++; console.log('  FAIL could not extract Buyer Match code from index.html'); finish(); return; }
  const code = indexHtml.slice(start, end);

  const els = {};
  function el(id, value) {
    if (!els[id]) els[id] = { value: value === undefined ? '' : value, innerHTML: '', textContent: '', checked: false, style: {}, scrollIntoView: function () {} };
    return els[id];
  }
  el('bmFInvestor', 'all'); el('bmFEntity', 'all');
  const sandbox = {
    console,
    window: { addEventListener: function () {} }, // called-marker message listener in extracted slice
    leads: [],
    buyerMatchScore: require('./assets/buyer-match-score.js').buyerMatchScore,
    BuyerContactActions: require('./assets/buyer-contact-actions.js'),
    document: { getElementById: (id) => el(id) },
    esc: (s) => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'),
    toast: () => {},
    bmFetchRoomForAddress: async () => null, // room lookup lives outside extracted slice
    bmHeaderPrice: (roomAsking, typed) => (Number(roomAsking) > 0 ? Number(roomAsking) : (Number(typed) || 0)),
    fetch: async (url, opts) => {
      const res = await match.handler({ httpMethod: 'POST', body: opts.body });
      return { json: async () => JSON.parse(res.body) };
    },
  };
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox);
  const run = (expr) => vm.runInContext(expr, sandbox);
  const cards = () => (el('bmResults').innerHTML.match(/onclick="openBuyerProfile\(/g) || []).length;
  const firstName = () => { const m = el('bmResults').innerHTML.match(/font-weight:700;font-size:15px">([^<]+)</); return m ? m[1] : ''; };

  el('bmAddress').value = '2224 W 44th St, Jacksonville, FL 32209';
  el('bmPrice').value = '52900';
  await run('runBuyerMatch()');
  check('page 1 renders 100 cards', cards(), 100);
  has('page 1 status shows buyers 1-100', el('bmStatus').innerHTML, 'buyers 1–100 of');
  has('page 1 pagination says Page 1', el('bmPagination').innerHTML, 'Page 1 of');
  has('page 1 has Next to buyers 101-200', el('bmPagination').innerHTML, 'Next → buyers 101–200');
  lacks('page 1 has no Back button', el('bmPagination').innerHTML, '← Back');
  const page1First = firstName();
  check('page 1 first buyer is not blank', page1First.length > 0, true);

  await run('bmGoPage(1)');
  check('page 2 renders 100 cards', cards(), 100);
  has('page 2 status shows buyers 101-200', el('bmStatus').innerHTML, 'buyers 101–200 of');
  has('page 2 pagination says Page 2', el('bmPagination').innerHTML, 'Page 2 of');
  has('page 2 has Back button', el('bmPagination').innerHTML, '← Back');
  has('page 2 has Next to buyers 201-300', el('bmPagination').innerHTML, 'Next → buyers 201–300');
  const page2First = firstName();
  check('page 2 first buyer differs from page 1', page2First !== page1First, true);
  has('page 2 cards still call from the 904', el('bmResults').innerHTML, 'Call from (904) 561-1969');
  has('page 2 cards still have a Text button', el('bmResults').innerHTML, '💬 Text');
  has('page 2 still blocks DNC buyers', el('bmResults').innerHTML, '📵 DNC');

  await run('bmGoPage(2)');
  check('page 3 renders 100 cards', cards(), 100);
  has('page 3 status shows buyers 201-300', el('bmStatus').innerHTML, 'buyers 201–300 of');
  const page3First = firstName();
  check('page 3 first buyer differs from page 2', page3First !== page2First, true);

  await run('bmGoPage(1)');
  check('Back to page 2 returns the same first buyer', firstName(), page2First);
  has('back on page 2 status shows buyers 101-200', el('bmStatus').innerHTML, 'buyers 101–200 of');

  await run('bmGoPage(0)');
  check('Back to page 1 returns the same first buyer', firstName(), page1First);

  // Filter change on a page turn resets to page 1.
  await run('bmGoPage(1)');
  el('bmFInvestor').value = 'flipper';
  await run('bmGoPage(2)');
  check('filter change resets the page turn to page 1', run('bmPage'), 0);
  has('after filter reset status shows buyers 1-100', el('bmStatus').innerHTML, 'buyers 1–100 of');
  check('filtered total is smaller than unfiltered', Number(run('bmTotal')) < p1.total, true);
  check('filtered page 1 still renders buyers', cards() > 0, true);

  // Last page: partial, Next gone.
  const totalPages = Math.ceil(p1.total / 100);
  el('bmFInvestor').value = 'all';
  await run('runBuyerMatch()');
  await run('bmGoPage(' + (totalPages - 1) + ')');
  check('last page renders the remainder', cards(), p1.total - (totalPages - 1) * 100);
  has('last page indicator', el('bmPagination').innerHTML, 'Page ' + totalPages + ' of ' + totalPages);
  lacks('last page has no Next button', el('bmPagination').innerHTML, 'Next → buyers');
  has('last page has Back button', el('bmPagination').innerHTML, '← Back');

  finish();
  function finish() {
    console.log('\n' + pass + ' passed, ' + fail + ' failed');
    process.exit(fail ? 1 : 0);
  }
})().catch((e) => { console.log('  FAIL harness error — ' + (e && e.stack || e)); process.exit(1); });
