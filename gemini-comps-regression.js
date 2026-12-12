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
check('router: fed chain flash first, short caps, Pro last (Dec 11 starvation fix)', /'gemini-comps': \[\s*\n\s*\{ engine: 'gemini'[^}]*gemini-3.5-flash'[^}]*attemptTimeoutMs: 7000/.test(router) && router.includes('gemini-pro-latest'));
check('budget: total 24s inside Netlify 26s, grounding Pro cap 14s', T.TOTAL_BUDGET_MS === 24000 && T.GROUNDING_ATTEMPTS[0].model === 'gemini-pro-latest' && T.GROUNDING_ATTEMPTS[0].capMs === 14000);
check('diag line names model/status/time', /live search: gemini-pro-latest timeout/.test(T.diagLine([{ model: 'gemini-pro-latest', error: 'timeout', ms: 14000 }], [{ model: 'gemini-3.5-flash', httpStatus: 429 }])));
check('index+conv: diag rendered on failure', index.includes('d.diag') && conv.includes('d.diag'));
const toml = fs.readFileSync(path.join(__dirname, 'netlify.toml'), 'utf8');
check('toml: gemini-comps timeout 26', /\[functions\."gemini-comps"\]\s*\n\s*timeout = 26/.test(toml));

// Handler: no key + no sales -> honest no_sales, nothing invented
(async () => {
  const old = process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_API_KEY;
  const res = await g.handler({ httpMethod: 'POST', body: JSON.stringify({ subject, sales: [] }) });
  const body = JSON.parse(res.body);
  check('handler: no sales + no grounding = no_sales labeled', body.status === 'no_sales' && body.mode === 'none');
  const res2 = await g.handler({ httpMethod: 'POST', body: JSON.stringify({ sales }) });
  check('handler: missing address 400', res2.statusCode === 400);
  if (old) process.env.GEMINI_API_KEY = old;
  console.log('\ngemini-comps-regression: ' + pass + '/' + (pass + fail) + ' passed');
  process.exit(fail ? 1 : 0);
})();
