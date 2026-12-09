#!/usr/bin/env node
/* Investor Scrub regression — Dec 9, 2026 (Troy: scrub 144 Birmingham
   investors from Alabama queue). Pins eligibility: only queued,
   same-market, no reply/appointment tag -> remove. Protected parsing
   + phone normalization. Fixtures only, zero live calls.
   Run: node investor-scrub-regression.js */
const fs = require('fs');
const path = require('path');
const html = fs.readFileSync(path.join(__dirname, 'contacts.html'), 'utf8');

let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; } else { fail++; console.log('FAIL  ' + name + (extra ? ' — ' + extra : '')); }
}

// Extract pure functions from the page so the test runs shipped code.
function extract(name) {
  const start = html.indexOf('function ' + name + '(');
  if (start < 0) throw new Error('missing ' + name);
  let depth = 0, i = html.indexOf('{', start);
  for (let j = i; j < html.length; j++) {
    if (html[j] === '{') depth++;
    if (html[j] === '}' && --depth === 0) return html.slice(start, j + 1);
  }
  throw new Error('unbalanced ' + name);
}
eval(extract('scrubNormPhone'));
eval(extract('scrubParsePhones'));
eval(extract('scrubEligibility'));

// UI wiring pins
for (const id of ['scrubCard', 'scrubPhones', 'scrubProtected', 'scrubMarket', 'scrubTag', 'btnScrub', 'scrubResult', 'scrubRemoved']) {
  check('ui #' + id, html.includes('id="' + id + '"'));
}
check('market default alabama', /<option value="alabama" selected>/.test(html));
check('gate tags exact', html.includes("['lead - sms', 'lead - cold call', 'lead - ppl', 'bad-number']"));
check('tag POST shape', html.includes("enrollPost({ action: 'tag', phone: phone, remove: SCRUB_GATE_TAGS, add: [scrubTag] })"));
check('lookup GET shape', html.includes("api('cc-enroll-api?action=list&phone=' + encodeURIComponent(phone))"));
check('no hardcoded phones', !/\+1\d{10}/.test(html.slice(html.indexOf('scrubCard'), html.indexOf('tab-smart'))));

// Phone parsing
check('parse comma+newline+dedupe', JSON.stringify(scrubParsePhones('+12055550100, 2055550101\n+1 (205) 555-0100;205-555-0102')) ===
  JSON.stringify(['+12055550100', '+12055550101', '+12055550102']));
check('parse empty', scrubParsePhones('').length === 0 && scrubParsePhones(' , \n ').length === 0);
check('norm 10-digit', scrubNormPhone('2055550100') === '+12055550100');
check('norm 11-digit', scrubNormPhone('12055550100') === '+12055550100');

// Eligibility
const base = { market: 'alabama', stage: 'queued', tags: ['alabama sms', 'lead - sms'] };
check('queued alabama -> remove', scrubEligibility(base, 'alabama') === 'remove');
check('market case-insensitive', scrubEligibility({ ...base, market: 'Alabama' }, 'alabama') === 'remove');
check('null -> notFound', scrubEligibility(null, 'alabama') === 'notFound');
check('reply tag -> skippedReplied', scrubEligibility({ ...base, tags: ['lead - sms', 'seller-reply'] }, 'alabama') === 'skippedReplied');
check('appointment tag -> skippedReplied', scrubEligibility({ ...base, tags: ['appointment-reply'] }, 'alabama') === 'skippedReplied');
check('sent stage -> notQueued', scrubEligibility({ ...base, stage: 'sent' }, 'alabama') === 'notQueued');
check('ended stage -> notQueued', scrubEligibility({ ...base, stage: 'ended-inactive' }, 'alabama') === 'notQueued');
check('wrong market -> notQueued', scrubEligibility({ ...base, market: 'carolina' }, 'alabama') === 'notQueued');
check('no tags queued -> remove', scrubEligibility({ market: 'alabama', stage: 'queued' }, 'alabama') === 'remove');
check('reply beats queued', scrubEligibility({ ...base, stage: 'sent', tags: ['reply'] }, 'alabama') === 'skippedReplied');

console.log('investor-scrub: ' + pass + ' pass, ' + fail + ' fail');
process.exit(fail ? 1 : 0);
