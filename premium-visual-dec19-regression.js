/* Premium Enterprise Visual Upgrade — Dec 19, 2026 (Troy spec).
   One design system (cc-design.css premium layer + cc-design.js
   collapsible nav) across departments. Functionality untouched:
   safety-state buttons never recolored, light theme excluded,
   dialer/live-call/coach keep Troy's approved elite look,
   seller-facing sign/room/cash-offer never touched, charts real. */
const fs = require('fs'), assert = require('assert'), vm = require('vm');
const R = f => fs.readFileSync(__dirname + '/' + f, 'utf8');
let pass = 0, fail = 0;
const t = (name, fn) => { try { fn(); pass++; console.log('ok -', name); }
  catch (e) { fail++; console.log('FAIL -', name, '-', e.message); } };

const css = R('cc-design.css'), js = R('cc-design.js'), idx = R('index.html');
const layer = css.slice(css.indexOf('PREMIUM ENTERPRISE LAYER'));
assert(layer.length > 3000, 'premium layer present');

t('tokens: midnight navy / royal / cyan / status colors', () => {
  for (const v of ['--cc-bg:#040b1a', '--cc-bg2:#071126', '--cc-accent:#22d3ee',
    '--cc-accent2:#3987ff', '--cc-royal:#1d4ed8', '--cc-success:#16c784',
    '--cc-amber:#f59e0b', '--cc-danger:#f43f5e', '--cc-text:#f8fafc', '--cc-muted:#9db4d8'])
    assert(css.includes(v), v);
});
t('page-local vars remapped, light theme explicitly excluded', () => {
  assert(layer.includes('html:not([data-theme="light"])'), 'light guard');
  assert(layer.includes('--accent:#22d3ee') && layer.includes('--bg:#040b1a'), 'remap');
  assert(!/\[data-theme="light"\]\s*\{[^}]*--bg:#040b1a/.test(layer), 'light not darkened');
});
t('bare button backgrounds never recolored (armed/call safety states)', () => {
  assert(!/(^|\n)\s*button\s*\{[^}]*background/.test(layer), 'no bare button bg');
  assert(layer.includes('.btn.danger'), 'danger stays red');
  assert(!layer.includes('button.live') && !layer.includes('button.armed'), 'county armed untouched');
});
t('nav: active pill, icon chips, collapsible + tooltip CSS', () => {
  assert(layer.includes('.nav-item.active{') && layer.includes('rgba(34,211,238,.30)'), 'active');
  assert(layer.includes('.nav-item .ico{'), 'icon chip');
  assert(layer.includes('body.cc-nav-collapsed .sidebar{width:78px'), 'collapsed width');
  assert(layer.includes('attr(data-tip)'), 'tooltip');
  assert(idx.includes('📊'), 'nav emoji preserved (pipeline regression fixture)');
});
t('cards/KPI/buttons/inputs/tables/modals premium skin', () => {
  for (const s of ['.bp-kpi', '.cards .num', '.btn.primary', 'input:focus',
    'tbody tr:hover', '.modal-overlay', '.dropdown-menu', '.cc-skeleton'])
    assert(css.includes(s), s);
});
t('charts real data only: Expected Revenue polyline reskinned, no fake series', () => {
  assert(layer.includes('#bpChart polyline{stroke:var(--cc-accent)'), 'chart cyan');
  assert(idx.includes('Expected Revenue') && idx.includes('bpChart'), 'real chart surface');
  assert(!/fake|sample data|demo data/i.test(layer.replace(/\/\*[\s\S]*?\*\//g,'')), 'no fake chart data');
});
t('reduced motion + phone bottom nav respected', () => {
  assert(layer.includes('prefers-reduced-motion:reduce'), 'reduced motion');
  assert(layer.includes('#ccBottomNav a.on'), 'phone nav');
});
t('20 department pages load the shared system', () => {
  const pages = ['index.html','conversations.html','contacts.html','pipeline.html','kpi.html',
    'calendar.html','closing-tracker.html','workflows.html','command-center.html',
    'clients-admin.html','title-companies.html','attorney.html','commander.html',
    'contracts.html','skiptrace.html','conversation-ai.html','frontier.html',
    'training.html','county-import.html','photos-admin.html'];
  for (const p of pages) assert(R(p).includes('/cc-design.css'), p + ' linked');
});
t('approved/seller surfaces untouched (no cc-design link added)', () => {
  for (const p of ['dialer.html','live-call.html','coach.html','room.html','sign.html',
    'cash-offer.html','privacy-policy.html','terms-of-service.html'])
    assert(!R(p).includes('/cc-design.css'), p + ' untouched');
});
t('CSS braces balanced', () => {
  assert.strictEqual((css.match(/\{/g) || []).length, (css.match(/\}/g) || []).length);
});

/* Behavioral: run cc-design.js against a fake DOM, click collapse
   both ways, assert class + persistence + tooltips + nav untouched. */
t('nav collapse click-test both directions + persists', () => {
  const store = {};
  const classes = new Set();
  const items = ['🏠 Dashboard', '📊 Pipeline', '📁 My Leads 0'].map(txt => ({
    textContent: txt, attrs: {},
    setAttribute(k, v) { this.attrs[k] = v; }
  }));
  const foot = { children: [], appendChild(el) { this.children.push(el); } };
  const sidebar = {
    querySelectorAll: () => items,
    querySelector: () => foot
  };
  const btn = { attrs: {}, setAttribute(k, v) { this.attrs[k] = v; } };
  const document = {
    readyState: 'complete',
    querySelector: sel => sel === '.sidebar' ? sidebar : null,
    querySelectorAll: () => [],
    getElementById: () => null,
    createElement: () => btn,
    body: { classList: {
      add: c => classes.add(c),
      contains: c => classes.has(c),
      toggle: c => { classes.has(c) ? classes.delete(c) : classes.add(c); return classes.has(c); }
    }, appendChild() {} },
    addEventListener() {}
  };
  const sandbox = {
    document, console, module: { exports: {} },
    localStorage: { getItem: k => store[k] ?? null, setItem: (k, v) => { store[k] = v; } },
    navigator: {},
    location: { pathname: '/index.html', search: '' }
  };
  sandbox.window = { innerWidth: 1400, addEventListener() {},
    matchMedia: () => ({ matches: false }), localStorage: sandbox.localStorage };
  sandbox.window.document = document;
  vm.createContext(sandbox);
  vm.runInContext(js, sandbox);
  assert.strictEqual(items[0].attrs['data-tip'], 'Dashboard');
  assert.strictEqual(items[1].attrs['data-tip'], 'Pipeline');
  assert.strictEqual(items[2].attrs['data-tip'], 'My Leads');
  assert.strictEqual(foot.children[0], btn, 'toggle mounted in sidebar foot');
  btn.onclick();
  assert(classes.has('cc-nav-collapsed') && store.ccNavCollapsed === '1', 'collapsed + saved');
  btn.onclick();
  assert(!classes.has('cc-nav-collapsed') && store.ccNavCollapsed === '0', 'expanded + saved');
});

console.log(`\npremium-visual: ${pass}/${pass + fail}`);
process.exit(fail ? 1 : 0);
