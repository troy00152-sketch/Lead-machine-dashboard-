// Dec 10, 2026 — Troy: Conversations still slow on thread click +
// design pass missing from deploy. Guards: fast thread fetch, lazy
// extras, cache/prefetch, deferred panel, cc-design on the page.
const fs = require('fs');
const path = require('path');
const html = fs.readFileSync(path.join(__dirname, 'conversations.html'), 'utf8');
const api = fs.readFileSync(path.join(__dirname, 'netlify/functions/cc-conversations-api.js'), 'utf8');
const css = fs.readFileSync(path.join(__dirname, 'cc-design.css'), 'utf8');
let pass = 0, fail = 0;
function ok(name, cond) { if (cond) { pass++; } else { fail++; console.log('FAIL', name); } }
ok('cc-design css linked', html.includes('<link rel="stylesheet" href="/cc-design.css">'));
ok('cc-design js linked', html.includes('<script src="/cc-design.js" defer></script>'));
ok('design conversations section', css.includes('Conversations design pass') && css.includes('.panes .msg.out'));
ok('fast thread fetch', html.includes("action=thread&fast=1&phone="));
ok('lazy extras fetch', html.includes('action=thread-extras'));
ok('thread cache', html.includes('function cacheThreadData') && html.includes('threadCache()[threadKey]'));
ok('prefetch hover/touch', html.includes('prefetchThread') && html.includes("addEventListener('mouseover'"));
ok('panel deferred', html.includes('deferPanel(myGen, threadKey)'));
ok('opportunity assigned not discarded', html.includes('data.thread.opportunity = data.opportunity'));
ok('server fast skips opportunity', api.includes('fast ? Promise.resolve(null) : loadOpportunity'));
ok('server fast skips flags/failures', api.includes('fast ? Promise.resolve()'));
ok('server extras action', api.includes("action === 'thread-extras'"));
ok('polling fast', (html.match(/action=thread&fast=1/g) || []).length >= 3);
console.log(`conversations-speed-design: ${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);
