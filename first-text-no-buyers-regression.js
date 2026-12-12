// Dec 12, 2026 (Troy): "Buyers" is a spam-like word — never in a
// first text to any seller. Opens first-name only:
// "Hi {FirstName}, {SenderFirstName}. I came across..."
'use strict';
const fs = require('fs');
const path = require('path');
const cfg = require('./netlify/functions/cc-workflows-config');
const store = require('./netlify/functions/cc-workflows-store');
let pass = 0, fail = 0;
const ok = (c, m) => { c ? pass++ : fail++; console.log((c ? 'PASS' : 'FAIL') + ' ' + m); };

for (const [id, w] of Object.entries(cfg.WORKFLOWS)) {
  for (const [p, tpl] of Object.entries(w.firstTexts)) {
    ok(!/\bbuyers\b/i.test(tpl), `${id} path ${p}: no "Buyers"`);
    const rendered = cfg.renderFirstText(id, p, { firstName: 'Vicky', address1: '123 Main St', city: 'X' });
    ok(!/\bbuyers\b/i.test(rendered), `${id} path ${p}: rendered clean`);
    ok(/Reply OUT to opt out\.$/.test(rendered), `${id} path ${p}: opt-out line intact`);
    ok(store.scanTemplate(rendered).length === 0, `${id} path ${p}: scanTemplate clean`);
  }
  ok(/^Hi \{\{first_name\}\}, [A-Z][a-z]+\. I came across \{\{address1\}\}/.test(w.firstTexts.A),
     `${id} path A: Troy pattern "Hi {name}, {Sender}. I came across..."`);
}
// Stored override carrying old copy must trip scan -> seed fallback
ok(store.scanTemplate('Hi Vicky, Alex with Direct Property Buyers. I came across 123 Main St').length > 0,
   'scanTemplate trips on old "Direct Property Buyers" copy');
// Revival / nurture first-touch copy
const revival = fs.readFileSync(path.join(__dirname, 'netlify/functions/cc-revival-nurture.js'), 'utf8');
const templates = revival.match(/REVIVAL_STEPS = \[[\s\S]*?\];/) [0] + revival.match(/NURTURE_TEMPLATE = '[^']*(?:\\'[^']*)*';/)[0];
ok(!/\bbuyers\b/i.test(templates), 'revival + nurture templates: no "Buyers"');
console.log(`\n${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);
