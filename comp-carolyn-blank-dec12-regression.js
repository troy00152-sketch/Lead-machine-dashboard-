// Dec 12, 2026 Carolyn Doak 756 45Th St N blank comps regression.
'use strict';
const fs = require('fs');
const g = require('./netlify/functions/gemini-comps.js');
const T = g._test;
let pass = 0, fail = 0;
const ok = (n, c) => { c ? (pass++, console.log('  ok  ' + n)) : (fail++, console.log('FAIL  ' + n)); };

// Parallel grounding race, not Pro-only single point of failure
ok('grounding race flash+lite+pro parallel', T.GROUNDING_ATTEMPTS.length === 3
  && T.GROUNDING_ATTEMPTS[0].model === 'gemini-3.5-flash'
  && T.GROUNDING_ATTEMPTS[2].model === 'gemini-pro-latest');
const gem = fs.readFileSync('./netlify/functions/gemini-comps.js', 'utf8');
ok('wave2 short retry exists', gem.includes('buildShortGroundingPrompt') && gem.includes('short retry'));
ok('short prompt always number', /ALWAYS a number/.test(T.buildShortGroundingPrompt({ address: '756 45Th St N, Birmingham, AL 35212' }, {})));
ok('trulia parallel race + chunk scan', gem.includes('truliaOne') && gem.includes('chunkText'));

// Truncated JSON salvage -> numbers, never blank
const trunc = T.parseRead('{"arv": 85000, "arvLow": 75000, "arvHigh": 95000, "confidence":"low","best3":[{"address":"1 A St","amou');
ok('truncated salvage arv', trunc && trunc.arv === 85000 && trunc.arvLow === 75000 && trunc.confidence === 'low');
ok('garbage still null', T.parseRead('no json') === null);
const math = T.offerMath(trunc.arv, 30000);
ok('salvage math MAO/LAO', math.mao === 38500 && math.lao === 26950);

// Trulia slug ordinal street
ok('carolyn slug ok', T.truliaSlugOk('https://www.trulia.com/home/756-45th-st-n-birmingham-al-35212-12345678', '756 45Th St N, Birmingham, AL 35212'));

// Client retry once both pages + honest Trulia label
const conv = fs.readFileSync('./conversations.html', 'utf8');
const idx = fs.readFileSync('./index.html', 'utf8');
ok('panel retry once', conv.includes('geminiAsk') && conv.includes('Retry ONCE'));
ok('tab retry once', idx.includes('geminiAsk') && idx.includes('retry ONCE'));
ok('trulia honest no-page label', idx.includes('no house page found') && idx.includes('Trulia house'));

// Bot walkaway: no MAO = no too-far claim
const handler = fs.readFileSync('./bot/src/handler.js', 'utf8');
ok('walkaway neutral without MAO', handler.includes('bpFirm') && handler.includes('appreciate you letting me know'));

console.log(`comp-carolyn-blank-dec12 ${pass}/${pass + fail}`);
process.exit(fail ? 1 : 0);
