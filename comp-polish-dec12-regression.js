// Dec 12, 2026 polish after 400a1f8 live verify (5611 Stantonsburg Rd):
// 1 screen said "(invalid_key)" for Realie spending cap
// 2 Gemini ARV changed per button (165/171/175K)
// 3 heading LOW vs ARV line high confidence
// 4 Trulia landed ZIP page, not house page
// 5 both Quick Offer + listing fields filled -> blank/no Gemini/no Trulia
'use strict';
const fs = require('fs');
const path = require('path');
const root = __dirname;
let pass = 0, fail = 0;
function ok(cond, name) { if (cond) { pass++; } else { fail++; console.log('FAIL: ' + name); } }

const realie = require(path.join(root, 'netlify/functions/realie-comps.js'));
const map = realie._test.mapUpstreamError;
// 1: every cap body shape maps to credits_exhausted, never invalid_key
ok(map(403, { error: { code: 'overage_limit_exceeded' } }).body.error === 'credits_exhausted', 'cap nested code');
ok(map(403, { error: 'overage_limit_exceeded' }).body.error === 'credits_exhausted', 'cap string error');
ok(map(403, { message: "You've reached your overage spending cap for this billing period" }).body.error === 'credits_exhausted', 'cap message only');
ok(map(403, { detail: 'quota limit exceeded' }).body.error === 'credits_exhausted', 'cap detail');
ok(map(403, { error: { code: 'invalid' } }).body.error === 'invalid_key', 'plain 403 stays invalid_key server-side');

const idx = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const conv = fs.readFileSync(path.join(root, 'conversations.html'), 'utf8');
const gem = fs.readFileSync(path.join(root, 'netlify/functions/gemini-comps.js'), 'utf8');
ok(!idx.includes("' + realieFeedError + '"), 'tab: raw feed error code never rendered');
ok(idx.includes('Realie spending cap'), 'tab: cap wording on screen');

// 2: one reconciled read, shared cache key both pages + in-flight dedupe
ok(idx.includes("ccGeminiCompsCacheV2:") && conv.includes("ccGeminiCompsCacheV2:"), 'shared Gemini cache key tab+panel');
ok(idx.includes('geminiCacheGet(addr, geminiRepairs)') && idx.includes('geminiCacheSet(addr, geminiRepairs'), 'tab cache get/set address+repairs');
ok(conv.includes('panelGeminiCacheGet(out.address, out.repairs)'), 'panel cache get address+repairs');
ok(idx.includes('_geminiFlight'), 'tab dedupes concurrent Gemini asks');
ok(idx.includes('one reconciled read') && conv.includes('one reconciled read'), 'reconciled label both pages');
ok(gem.includes('temperature: 0, thinkingConfig'), 'grounding temperature 0');

// 3: confidence aligned LOW in fallback, both pages
ok(idx.includes("d.confidence = 'low'") && idx.includes("esc(geminiFallback ? 'low' : d.confidence)"), 'tab LOW heading = low ARV line');
ok(conv.includes("d.confidence = 'low'") && conv.includes("esc(g.geminiFallback ? 'low' : d.confidence)"), 'panel LOW heading = low ARV line');

// 4: Trulia house-page resolver, slug-validated exact house
const g = require(path.join(root, 'netlify/functions/gemini-comps.js'));
ok(g._test.truliaSlugOk('https://www.trulia.com/home/5611-stantonsburg-rd-farmville-nc-27828-51436738', '5611 Stantonsburg Rd, Farmville, NC 27828'), 'exact 5611 house slug ok');
ok(!g._test.truliaSlugOk('https://www.trulia.com/home/5612-stantonsburg-rd-farmville-nc-27828-51436738', '5611 Stantonsburg Rd, Farmville, NC 27828'), 'wrong house number rejected');
ok(!g._test.truliaSlugOk('https://www.trulia.com/for_sale/27828_zip/5611-stantonsburg-rd/', '5611 Stantonsburg Rd, Farmville, NC 27828'), 'ZIP search URL not a house page');
ok(g._test.parseTruliaRead('{"url":"https://www.trulia.com/home/5611-stantonsburg-rd-farmville-nc-27828-51436738"}', '5611 Stantonsburg Rd, Farmville, NC 27828') === 'https://www.trulia.com/home/5611-stantonsburg-rd-farmville-nc-27828-51436738', 'parse exact house URL');
ok(gem.includes("body.mode === 'trulia'") && gem.includes('verifyTruliaUrl'), 'server trulia mode + verify');
ok(idx.includes('resolveTruliaHouse(v)') && idx.includes('ccTruliaHouseV2:'), 'tab resolves + caches house URL');
const imagery = fs.readFileSync(path.join(root, 'cc-imagery.js'), 'utf8');
ok(imagery.includes('data-trulia-addr'), 'imagery Trulia anchors updatable to house page');

// 5: both-fields blank sequence — sync either way, links always, load dedupe
ok(idx.includes('else if(main.value.trim() && !qo.value.trim()) qo.value = main.value.trim();'), 'sync listing -> Quick Offer');
ok(idx.includes('_compLoadFlight'), 'concurrent same-address loads deduped');
ok(idx.includes('loadCompsForAddressInner'), 'load inner split for dedupe');
ok(idx.includes("const qoEl = document.getElementById('qoAddr')"), 'reset clears Quick Offer too');
ok(idx.includes("const gbEl = document.getElementById('geminiCompsBox')"), 'reset clears Gemini box');

console.log('comp-polish-dec12: ' + pass + '/' + (pass + fail));
process.exit(fail ? 1 : 0);
