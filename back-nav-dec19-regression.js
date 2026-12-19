'use strict';
// Troy Dec 19 2026: County Import had no back button to dashboard.
// Audit: every nav-linked department page must carry a visible
// back-to-dashboard anchor (href /index.html, index.html, or /).
const fs = require('fs');
const path = require('path');
const dir = __dirname;
const index = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');
const linked = [...new Set([...index.matchAll(/href="\/([a-z-]+\.html)(?:\?[^"]*)?"/g)].map(m => m[1]))]
  .filter(f => f !== 'index.html');
let pass = 0, fail = 0;
const check = (name, ok) => { ok ? pass++ : fail++; console.log((ok ? 'PASS' : 'FAIL') + ' ' + name); };
check('nav departments found (' + linked.length + ')', linked.length >= 15);
for (const f of linked) {
  const html = fs.readFileSync(path.join(dir, f), 'utf8');
  const m = html.match(/<a[^>]*href="(?:\/index\.html|index\.html|\/)"[^>]*>([^<]*)/);
  check(f + ' has back-to-dashboard anchor', !!m && /←|Back|Dashboard|Command Center/.test(m[0] + m[1]));
}
// Exact Troy fixtures
for (const f of ['county-import.html', 'skiptrace.html']) {
  const html = fs.readFileSync(path.join(dir, f), 'utf8');
  check(f + ' exact ← Back to Dashboard -> /index.html',
    html.includes('<a class="back" href="/index.html"') && html.includes('← Back to Dashboard'));
  check(f + ' back link above h1', html.indexOf('← Back to Dashboard') < html.indexOf('<h1'));
}
console.log(pass + '/' + (pass + fail));
process.exit(fail ? 1 : 0);
