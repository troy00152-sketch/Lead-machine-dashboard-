// gemini-comps-regression.js — Gemini comps tighter handoff (Dec 11,
// 2026, Troy ~9:29 PM ET). Offline: prompt rules, JSON parse,
// invented-sale drop, Troy tier math, handler fallback labeling with
// a stubbed router/grounding path (no network, no key).
'use strict';
const fs = require('fs');
const path = require('path');
const g = require('./netlify/functions/gemini-comps.js');
const T = g._test;

let pass = 0, fail = 0;
function check(name, cond) {
  if (cond) { pass++; console.log('  ok  ' + name); }
  else { fail++; console.log('FAIL  ' + name); }
}

const subject = { address: '825 18th Pl SW, Birmingham, AL 35211', beds: 3, baths: 1.5, sqft: 988, isLot: false };
const sales = [
  { address: '1679 Woodland Ave SW', amount: 40000, date: '2026-08-01', beds: 3, baths: 1.5, sqft: 1020, distance: 0.4, exactMatch: true },
  { address: '1252 18th Place SW', amount: 70000, date: '2026-09-01', beds: 3, baths: 1, sqft: 950, distance: 0.3 },
  { address: '1216 Woodland Ave SW', amount: 75000, date: '2026-07-01', beds: 3, baths: 1, sqft: 1100, distance: 0.6 },
  { address: '1429 18th Pl SW', amount: 99000, date: '2026-06-01', beds: 4, baths: 2, sqft: 1600, distance: 0.5 },
];

// Prompt carries Troy's rules + fed sales only
const p = T.buildPrompt(subject, sales.map(T.cleanSale), { repairs: 30000, askingPrice: 38000, systemArv: 61807, grounding: false });
check('prompt: exact bed/bath first', /Exact bed\/bath matches FIRST/.test(p));
check('prompt: sqft close', /square footage/.test(p));
check('prompt: exclude outliers named', /Exclude distressed/.test(p));
check('prompt: never invent', /Never invent a sale/.test(p));
check('prompt: ARV always a number', /ARV ALWAYS comes back with a number/.test(p));
check('prompt: $30,000 repairs', /\$30,000/.test(p));
check('prompt: unsafe flag', /unsafe/.test(p));
check('prompt: fed sales listed', p.includes('1679 Woodland Ave SW') && p.includes('$40,000'));
check('prompt: JSON only', /ONLY this JSON object/.test(p));
const pg = T.buildPrompt(subject, [], { repairs: 30000, grounding: true });
check('grounding prompt: search + cite, no invent', /Google Search/.test(pg) && /Never invent/.test(pg));

// Parse
const read = T.parseRead('```json\n{"arv":65000,"arvLow":60000,"arvHigh":72000,"confidence":"medium","best3":[{"address":"1679 Woodland Ave SW","amount":40000,"why":"exact"}],"excluded":[{"address":"1429 18th Pl SW","reason":"4bd outlier"}],"unsafe":"$38K unsafe at $30K repairs","verify":["sqft"],"read":"ARV $65K."}\n```');
check('parse: arv', read && read.arv === 65000);
check('parse: range/confidence', read.arvLow === 60000 && read.confidence === 'medium');
check('parse: garbage -> null', T.parseRead('no json here') === null);
check('parse: no arv -> null', T.parseRead('{"best3":[]}') === null);

// Invented sale dropped, real kept with fed amount
const r2 = T.parseRead(JSON.stringify({ arv: 65000, confidence: 'high', best3: [
  { address: '1679 Woodland Ave', amount: 99999, why: 'exact' },
  { address: '999 Invented St', amount: 50000, why: 'made up' },
] }));
const dropped = T.verifyBest3(r2, sales.map(T.cleanSale));
check('verify: invented dropped', dropped.length === 1 && r2.best3.length === 1);
check('verify: amount from fed list, not model', r2.best3[0].amount === 40000);

// Troy tier math — identical to compTier/panelCompsMath
check('math: 825 system ARV 61807 -> MAO 22265 LAO 15585', (() => { const m = T.offerMath(61807, 30000); return m.mao === 22265 && m.lao === 15585; })());
check('math: Gemini 65000 -> MAO 24500 LAO 17150', (() => { const m = T.offerMath(65000, 30000); return m.mao === 24500 && m.lao === 17150; })());
check('math: tier bands', T.tierFor(119999) === 0.70 && T.tierFor(120000) === 0.80 && T.tierFor(400000) === 0.849);
check('math: lot repairs 0', T.offerMath(9174, 0).mao === Math.round(9174 * 0.70));

// cleanSale drops junk
check('cleanSale: no amount dropped', T.cleanSale({ address: '1 A St' }) === null);
check('cleanSale: price alias', T.cleanSale({ address: '1 A St', price: 50000 }).amount === 50000);

// Wiring present in both surfaces, stamped math untouched
const index = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
const conv = fs.readFileSync(path.join(__dirname, 'conversations.html'), 'utf8');
check('index: gemini box + runner + call', index.includes('id="geminiCompsBox"') && index.includes('async function runGeminiComps()') && index.includes('runGeminiComps(); /* Gemini second reader'));
check('index: second-read label', index.includes('stays the number of record'));
check('conv: panel gemini html + runner', conv.includes('function panelGeminiHtml(g)') && conv.includes('function runPanelGemini(out, subjFacts, runPhone)'));
check('conv: rendered in ok/thin/listed', (conv.match(/panelGeminiHtml\(g\)/g) || []).length >= 3);
check('conv: thread-switch guard', conv.includes('state.selectedThread.phone !== runPhone'));
const router = fs.readFileSync(path.join(__dirname, 'netlify/functions/cc-model-router.js'), 'utf8');
check('router: fed flash first generous 15s cap, lite, Pro last', /'gemini-comps': \[\s*\n\s*\{ engine: 'gemini'[^}]*gemini-3.5-flash'[^}]*attemptTimeoutMs: 15000/.test(router) && router.includes('gemini-pro-latest'));
check('budget: total 24s inside Netlify 26s, grounding Pro-only parallel cap 22s', T.TOTAL_BUDGET_MS === 24000 && T.GROUNDING_ATTEMPTS.length === 1 && T.GROUNDING_ATTEMPTS[0].model === 'gemini-pro-latest' && T.GROUNDING_ATTEMPTS[0].capMs === 22000);
check('sales trimmed to closest 15, exact first', (() => { const many = Array.from({length:40},(_,i)=>T.cleanSale({address:(100+i)+' A St',amount:50000,distance:i/10,exactMatch:i===39})); const t=T.trimSales(many); return T.MAX_SALES===15 && t.length===15 && t[0].address==='139 A St'; })());
check('fed maxTokens 1200', T.MAX_TOKENS === 1200);
const gcSrc = fs.readFileSync(path.join(__dirname,'netlify/functions/gemini-comps.js'),'utf8');
check('race: fed + grounding parallel, firstOk, thinking low', gcSrc.includes('firstOk(racers)') && gcSrc.includes("thinkingLevel: 'low'") && gcSrc.includes('raced live search'));
check('diag line names model/status/time', /live search: gemini-pro-latest timeout/.test(T.diagLine([{ model: 'gemini-pro-latest', error: 'timeout', ms: 14000 }], [{ model: 'gemini-3.5-flash', httpStatus: 429 }])));
check('index+conv: diag rendered on failure', index.includes('d.diag') && conv.includes('d.diag'));
const toml = fs.readFileSync(path.join(__dirname, 'netlify.toml'), 'utf8');
check('toml: gemini-comps timeout 26', /\[functions\."gemini-comps"\]\s*\n\s*timeout = 26/.test(toml));


// ---- MLS listing read (Dec 11, 2026 — RentCast OFF, Troy approved) ----
// Fixtures from research test: 1622 S State Ave exact Active $125,000
// MLS#22138468 listed 12/2/2026; 825 18th Pl SW no exact listing,
// lookalikes only (825 Goldwire etc.) must never blend in.
check('prompt grounding: exact-address listing search', /currently listed for sale/.test(pg) && /exact address/.test(pg) && /listing\.found=false/.test(pg));
check('prompt fed: no search, never guess listing', /NO live search/.test(p) && /never guess listing status/.test(p));
check('prompt: listing JSON schema', pg.includes('"listing"') && pg.includes('"mls"') && pg.includes('"sourceUrl"'));
const listed1622 = T.gateListing(
  { found: true, address: '1622 S State Ave, Indianapolis, IN 46203', status: 'active', price: 125000, mls: '22138468', listDate: '2026-12-02', dom: null, source: 'Realtor.com', sourceUrl: 'https://example.com/x' },
  '1622 S State Avenue, Indianapolis, IN 46203', 'grounding');
check('gate: 1622 exact active -> LISTED PASS', listed1622.listed === true && listed1622.pass === true && listed1622.price === 125000 && listed1622.mls === '22138468');
check('gate: 1622 DOM computed from list date', typeof listed1622.dom === 'number' && listed1622.dom >= 9);
const lookalike = T.gateListing(
  { found: true, address: '825 Goldwire St, Birmingham, AL 35211', status: 'active', price: 199000, mls: '123', listDate: '2026-12-01', dom: 10, source: 'Zillow', sourceUrl: '' },
  '825 18th Pl SW, Birmingham, AL 35211', 'grounding');
check('gate: 825 lookalike rejected, no-hit wording', lookalike.listed === false && lookalike.status === 'not-found' && lookalike.label === 'No listing found — not verified clear');
const noHit = T.gateListing({ found: false, address: '', status: 'unknown', price: null, mls: '', listDate: '', dom: null, source: '', sourceUrl: '' },
  '825 18th Pl SW, Birmingham, AL 35211', 'grounding');
check('gate: 825 no hit -> not verified clear, never clear', noHit.listed === false && /not verified clear/.test(noHit.label) && !/clear to comp/.test(noHit.label));
const noPrice = T.gateListing({ found: true, address: '1622 S State Ave, Indianapolis, IN 46203', status: 'active', price: null, mls: '22138468', listDate: '', dom: null, source: 'Zillow', sourceUrl: '' },
  '1622 S State Ave, Indianapolis, IN 46203', 'grounding');
check('gate: exact but no price -> not LISTED', noPrice.listed === false);
const noSource = T.gateListing({ found: true, address: '1622 S State Ave, Indianapolis, IN 46203', status: 'active', price: 125000, mls: '', listDate: '', dom: null, source: '', sourceUrl: '' },
  '1622 S State Ave, Indianapolis, IN 46203', 'grounding');
check('gate: exact+price but no MLS#/source -> not LISTED', noSource.listed === false);
const soldOne = T.gateListing({ found: true, address: '1622 S State Ave, Indianapolis, IN 46203', status: 'sold', price: 125000, mls: '22138468', listDate: '', dom: null, source: 'Zillow', sourceUrl: '' },
  '1622 S State Ave, Indianapolis, IN 46203', 'grounding');
check('gate: sold status -> not LISTED', soldOne.listed === false);
const fedWin = T.gateListing({ found: true, address: '1622 S State Ave, Indianapolis, IN 46203', status: 'active', price: 125000, mls: '22138468', listDate: '', dom: null, source: 'Zillow', sourceUrl: '' },
  '1622 S State Ave, Indianapolis, IN 46203', 'fed-sales');
check('gate: fed-sales win -> not-checked, model claim ignored', fedWin.listed === false && fedWin.status === 'not-checked' && /not verified clear/.test(fedWin.label));
check('exact match: suffix/directional/ZIP', T.exactAddressMatch('825 18th Place SW, Birmingham, AL 35211', '825 18th Pl SW, Birmingham, AL 35211') === true
  && T.exactAddressMatch('825 18th Pl SW, Birmingham, AL 35212', '825 18th Pl SW, Birmingham, AL 35211') === false
  && T.exactAddressMatch('826 18th Pl SW', '825 18th Pl SW') === false);
const parsedListing = T.parseRead(JSON.stringify({ arv: 100000, listing: { found: true, address: '1622 S State Ave', status: 'Active', price: 125000, mls: '#22138468', listDate: '2026-12-02', source: 'Redfin' } }));
check('parse: listing carried, MLS# stripped', parsedListing.listing.found === true && parsedListing.listing.mls === '22138468' && parsedListing.listing.price === 125000);
check('render: index LISTED PASS + not-verified wording', index.includes('LISTED — PASS (listed-first)') && index.includes('not verified clear'));
check('render: conv LISTED PASS + not-verified wording', conv.includes('LISTED — PASS (listed-first)') && conv.includes('not verified clear'));
check('rentcast: gemini flow never calls RentCast', !gcSrc.includes('rentcast') && !index.includes('api.rentcast.io') && !conv.includes('api.rentcast.io'));

// Handler: no key + no sales -> honest no_sales, nothing invented
(async () => {
  const old = process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_API_KEY;
  const res = await g.handler({ httpMethod: 'POST', body: JSON.stringify({ subject, sales: [] }) });
  const body = JSON.parse(res.body);
  check('handler: no sales + no grounding = no_sales labeled', body.status === 'no_sales' && body.mode === 'none');
  const res2 = await g.handler({ httpMethod: 'POST', body: JSON.stringify({ sales }) });
  check('handler: missing address 400', res2.statusCode === 400);
  // Simulated slow grounding (Dec 11 10:04 PM shape): grounding hangs
  // 5s, fed answers in 50ms -> fed wins, no waiting on grounding.
  const t0 = Date.now();
  const race = await T.firstOk([
    new Promise((r) => setTimeout(() => r({ kind: 'grounding', read: { arv: 110000 } }), 5000)),
    new Promise((r) => setTimeout(() => r({ kind: 'fed', read: { arv: 65000 } }), 50)),
  ]);
  check('race: slow grounding does not block fed read', race.winner.kind === 'fed' && race.winner.read.arv === 65000 && Date.now() - t0 < 2000);
  const race2 = await T.firstOk([
    Promise.resolve({ kind: 'fed', read: null }),
    new Promise((r) => setTimeout(() => r({ kind: 'grounding', read: { arv: 110000 } }), 30)),
  ]);
  check('race: fed failure waits for grounding winner', race2.winner.kind === 'grounding');
  if (old) process.env.GEMINI_API_KEY = old;
  console.log('\ngemini-comps-regression: ' + pass + '/' + (pass + fail) + ' passed');
  process.exit(fail ? 1 : 0);
})();
