// Dec 12, 2026 — 5611 Stantonsburg Rd, Farmville NC (3:30 PM appointment):
// Realie 403 overage_limit_exceeded (spending cap) rendered as false
// "No property record found", blank ARV/MAO/LAO, no Trulia button, and
// Gemini never fired because both pages bailed when sales were empty.
// Locks: cap maps to credits_exhausted; Gemini fallback fires with zero
// sales on every dead-end path (tab + panel); Trulia always renders.
'use strict';
const fs = require('fs');
const path = require('path');
const root = __dirname;
let pass = 0, fail = 0;
function ok(cond, name) { if (cond) { pass++; } else { fail++; console.log('FAIL: ' + name); } }

const realie = require(path.join(root, 'netlify/functions/realie-comps.js'));
const map = realie._test.mapUpstreamError;
ok(typeof map === 'function', 'mapUpstreamError exported for test');
if (map) {
  const cap = map(403, { error: { code: 'overage_limit_exceeded', error: 'Forbidden: cap' } });
  ok(cap.body.error === 'credits_exhausted' && cap.statusCode === 402, 'overage 403 -> credits_exhausted');
  ok(map(403, { error: { code: 'invalid' } }).body.error === 'invalid_key', 'plain 403 stays invalid_key');
  ok(map(404, null).body.error === 'not_found', '404 stays not_found');
}

const idx = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const conv = fs.readFileSync(path.join(root, 'conversations.html'), 'utf8');

ok(idx.includes('id="compTruliaLink"'), 'tab: Trulia anchor in static HTML (always renders)');
ok(idx.includes("document.getElementById('compTruliaLink')"), 'tab: updateCompLinks drives Trulia href from typed address');
ok(!idx.includes('if(!addr || !sales.length)'), 'tab: runGeminiComps no longer bails on zero sales');
ok(idx.includes('geminiFallback'), 'tab: fallback labeled');
ok((idx.match(/runGeminiComps\(\); return;/g) || []).length >= 4, 'tab: Gemini fires on dead-end returns');
ok(idx.includes("realieFeedError = 'realie_disconnected'") && idx.includes('Paid comp feed disconnected (Troy, Dec 20)'), 'tab: disconnect message truthful, not no-record');
ok(!conv.includes('if (!sales.length || !out.address) return;'), 'panel: runPanelGemini no longer bails on zero sales');
ok(conv.includes('out.geminiFallback = !sales.length'), 'panel: fallback labeled');
ok((conv.match(/runPanelGemini\(out, subjFacts, runPhone\)/g) || []).length >= 6, 'panel: Gemini fires on dead-end returns');
ok(conv.includes('Paid comp feed disconnected (Troy, Dec 20)'), 'panel: disconnect message truthful');
ok(conv.includes("No ownership records found for this address.") && conv.includes('typeof panelGeminiHtml'), 'panel: norecord renders Gemini box');

// Gemini server already supports zero-sales grounding-only read.
const gem = fs.readFileSync(path.join(root, 'netlify/functions/gemini-comps.js'), 'utf8');
ok(gem.includes('if (sales.length) {') && gem.includes('tryGrounding'), 'server: grounding racer runs with zero sales');

console.log('comp-gemini-fallback: ' + pass + '/' + (pass + fail));
process.exit(fail ? 1 : 0);
