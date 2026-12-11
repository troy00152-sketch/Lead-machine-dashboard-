// sign-gate-regression.js — Dec 11, 2026 (Brenda Onfroy live deal).
// A seller clicked her emailed signing link and hit the DASHBOARD
// PASSWORD screen: cc-contract-sign.js was public-token by design, but
// the edge gate (netlify/edge-functions/gate.ts, path /*) never exempted
// /sign.html or its function. Every earlier test send (Paula/Halima
// Dec 8, sender test Dec 10) was opened in a browser already signed in
// to the dashboard, so the gate never showed itself. This test opens
// every seller signing route with NO cookie at all — the way a seller
// actually arrives — and proves the rest of the dashboard stays gated.
// Run: node sign-gate-regression.js
'use strict';
const fs = require('fs');
const path = require('path');

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; } else { fail++; console.log('FAIL:', name, extra || ''); }
}

globalThis.Deno = { env: { get: (k) => (k === 'DASHBOARD_PASSWORD' ? 'test-only-password' : undefined) } };

(async () => {
  const gatePath = process.env.GATE_PATH || path.join(__dirname, 'netlify/edge-functions/gate.ts');
  const gate = (await import('file://' + gatePath)).default;
  const next = async () => new Response('UPSTREAM', { status: 200, headers: { 'content-type': 'text/html' } });
  const hit = async (p, init) => {
    const res = await gate(new Request('https://leadmachineapp.com' + p, init), { next });
    return { status: res.status, body: await res.text(), robots: res.headers.get('x-robots-tag') };
  };

  // Seller routes, NO cookie: must reach the page/function, never login.
  for (const p of [
    '/sign.html?token=' + 'A'.repeat(43),
    '/sign?token=' + 'A'.repeat(43),
    '/sign.html',
    '/.netlify/functions/cc-contract-sign?action=document&token=' + 'A'.repeat(43),
    '/assets/dpb-logo.png',
    '/assets/contract-style.js',
  ]) {
    const r = await hit(p);
    ok('public no-cookie ' + p.split('?')[0], r.body === 'UPSTREAM' && r.status === 200, r.status);
    ok('noindex ' + p.split('?')[0], /noindex/.test(r.robots || ''));
  }
  const post = await hit('/.netlify/functions/cc-contract-sign?action=sign',
    { method: 'POST', body: JSON.stringify({ token: 'A'.repeat(43) }), headers: { 'content-type': 'application/json' } });
  ok('public no-cookie POST sign', post.body === 'UPSTREAM' && post.status === 200, post.status);

  // Dashboard stays gated with no cookie.
  for (const p of ['/', '/index.html', '/contracts.html', '/conversations.html', '/contacts.html',
    '/.netlify/functions/cc-conversations-api', '/.netlify/functions/cc-data',
    '/.netlify/functions/esign', '/sign.htmlx', '/assets/master-buyers.js', '/assets/contract-templates.js']) {
    const r = await hit(p);
    ok('gated no-cookie ' + p, r.body !== 'UPSTREAM' && /Sign in|Password/.test(r.body), r.status);
  }

  // Function-side contract: token is the credential, admin still admin.
  const fnPath = path.join(__dirname, 'netlify/functions/cc-contract-sign.js');
  if (fs.existsSync(fnPath)) {
    const src = fs.readFileSync(fnPath, 'utf8');
    const pub = src.indexOf("action === 'document'");
    const sign = src.indexOf("action === 'sign'");
    const admin = src.indexOf('if (!isAdmin(event)) return unauth();');
    ok('document+sign handled before admin gate', pub > -1 && sign > pub && admin > sign);
    ok('admin list/create/buyer-sign after admin gate',
      src.indexOf("action === 'list'") > admin && src.indexOf("action === 'buyer-sign'") > admin &&
      src.indexOf("action === 'create'") > admin);
    ok('token = 32 random bytes', /crypto\.randomBytes\(32\)/.test(src));
    ok('token scoped by hash key, shape-checked', /doc-' \+ tokenHash/.test(src) && /\{32,\}/.test(src));
    ok('no token = 404, expired = 410', /404, \{ error: 'This signing link is not valid\.'/.test(src) && /410/.test(src));
    ok('emailed URL is /sign.html?token=', /\/sign\.html\?token=/.test(src));
  }

  // sign.html loads nothing gated besides the exempted logo + function.
  const pagePath = path.join(__dirname, 'sign.html');
  if (fs.existsSync(pagePath)) {
    const page = fs.readFileSync(pagePath, 'utf8');
    const refs = [...page.matchAll(/(?:src|href)="(\/[^"]+)"/g)].map(m => m[1]);
    ok('sign.html assets all public', refs.every(r => r === '/assets/dpb-logo.png' || r === '/assets/contract-style.js'), refs.join(','));
    ok('sign.html calls only cc-contract-sign', [...page.matchAll(/\/\.netlify\/functions\/([a-z-]+)/g)].every(m => m[1] === 'cc-contract-sign'));
  }

  console.log(`sign-gate: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
