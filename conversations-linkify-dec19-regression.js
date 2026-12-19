'use strict';
/* Dec 19, 2026 — linkify split: directpropertybuyersllc.com rendered
   with ".com" outside the href. Bare domains must linkify whole
   (TLD inside anchor + href), https URLs unchanged, escape-first. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const h = fs.readFileSync('./conversations.html', 'utf8');
function extract(name) {
  const i = h.indexOf(`function ${name}(`);
  assert.ok(i >= 0, name);
  let depth = 0;
  for (let j = h.indexOf('{', i); j < h.length; j++) {
    if (h[j] === '{') depth++;
    if (h[j] === '}' && --depth === 0) return h.slice(i, j + 1);
  }
  throw new Error(name);
}
const esc = eval(`(${extract('esc')})`);
const linkifyBody = eval(`(${extract('linkifyBody')})`);
let n = 0;
const t = (name, fn) => { fn(); n++; console.log('ok -', name); };

t('exact company text: full domain incl .com inside href+anchor', () => {
  const out = linkifyBody("We're Direct Property Buyers — you can find us at https://directpropertybuyersllc.com.");
  assert.ok(out.includes('<a href="https://directpropertybuyersllc.com" target="_blank" rel="noopener">https://directpropertybuyersllc.com</a>.'), out);
});
t('bare domain linkifies whole, .com inside', () => {
  const out = linkifyBody('find us at directpropertybuyersllc.com today');
  assert.ok(out.includes('<a href="https://directpropertybuyersllc.com" target="_blank" rel="noopener">directpropertybuyersllc.com</a> today'), out);
  assert.ok(!out.includes('</a>.com'), out);
});
t('bare domain sentence-final: period outside, .com inside', () => {
  const out = linkifyBody('find us at directpropertybuyersllc.com.');
  assert.ok(out.includes('>directpropertybuyersllc.com</a>.'), out);
});
t('www domain whole', () => {
  const out = linkifyBody('www.directpropertybuyersllc.com');
  assert.ok(out.includes('<a href="https://www.directpropertybuyersllc.com"'), out);
  assert.ok(out.includes('>www.directpropertybuyersllc.com</a>'), out);
});
t('https with path unchanged', () => {
  const out = linkifyBody('see https://leadmachineapp.com/photos.html?x=1 now');
  assert.ok(out.includes('<a href="https://leadmachineapp.com/photos.html?x=1"'), out);
});
t('escape-first: injected markup inert', () => {
  const out = linkifyBody('<script>alert(1)</script> directpropertybuyersllc.com');
  assert.ok(!out.includes('<script>'), out);
  assert.ok(out.includes('&lt;script&gt;'), out);
});
t('plain text untouched', () => {
  assert.equal(linkifyBody('the house on 44th St. needs work'), 'the house on 44th St. needs work');
});

t('Maria exact stored spaced-TLD text links whole .com', () => {
  const out = linkifyBody("We're Direct Property Buyers — you can find us at https://directpropertybuyersllc. com. What's got you thinking about selling 2105 N Meridian St #100?");
  assert.ok(out.includes('<a href="https://directpropertybuyersllc.com" target="_blank" rel="noopener">https://directpropertybuyersllc.com</a>.'), out);
  assert.ok(!out.includes('. com'), out);
});
t('spaced TLD bare + space-before-dot variants', () => {
  assert.ok(linkifyBody('at directpropertybuyersllc. com today').includes('>directpropertybuyersllc.com</a> today'));
  assert.ok(linkifyBody('at directpropertybuyersllc .com today').includes('>directpropertybuyersllc.com</a> today'));
});
t('canonical Amber text: URL not sentence-final', () => {
  const g = require('./bot/src/guards.js');
  assert.ok(g.COMPANY_WEBSITE_TEXT.includes('https://directpropertybuyersllc.com anytime.'), g.COMPANY_WEBSITE_TEXT);
  assert.ok(!/\.com\.$/.test(g.COMPANY_WEBSITE_TEXT));
});

console.log(`\n${n}/${n} linkify regression checks passed`);
