#!/usr/bin/env node
'use strict';
// scripts/marcus-seed-import.js
// Imports the Marcus seed (marcus-seed-acc_leads.json) into the server-side
// acc_leads store through the authenticated cc-marcus-leads-api import-seed
// action, in chunks, using the same dedupe / seen-ledger / protected rules.
//
// Usage:
//   MARCUS_ADMIN_COOKIE='lm_auth=<session>' node scripts/marcus-seed-import.js \
//     --file /workspace/marcus-out/marcus-seed-acc_leads.json \
//     --base https://leadmachineapp.com [--chunk 500] [--dry-run]
//
// The cookie value is read from the environment and never printed.
const fs = require('fs');

function arg(name, def) {
  const i = process.argv.indexOf('--' + name);
  return i !== -1 && process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[i + 1] : def;
}
const file = arg('file', '/workspace/marcus-out/marcus-seed-acc_leads.json');
const base = String(arg('base', 'https://leadmachineapp.com')).replace(/\/$/, '');
const chunkSize = Math.min(1000, Math.max(1, parseInt(arg('chunk', '500'), 10) || 500));
const dryRun = process.argv.includes('--dry-run');
const cookie = process.env.MARCUS_ADMIN_COOKIE || '';
const adminToken = process.env.MARCUS_ADMIN_TOKEN || '';
if (!cookie && !adminToken) { console.error('Set MARCUS_ADMIN_COOKIE (lm_auth session) or MARCUS_ADMIN_TOKEN (Allister inbox token).'); process.exit(2); }

async function post(body) {
  const res = await fetch(base + '/.netlify/functions/cc-marcus-leads-api', {
    method: 'POST',
    headers: Object.assign({ 'Content-Type': 'application/json' }, adminToken ? { Authorization: 'Bearer ' + adminToken } : { Cookie: cookie }),
    body: JSON.stringify(body),
  });
  let data = null;
  try { data = await res.json(); } catch (e) { data = null; }
  return { status: res.status, data };
}

(async () => {
  const seed = JSON.parse(fs.readFileSync(file, 'utf8'));
  const totals = {};
  for (const market of Object.keys(seed.byMarket || {})) {
    const leads = seed.byMarket[market] || [];
    if (!leads.length) { totals[market] = { leads: 0 }; continue; }
    const totalChunks = Math.ceil(leads.length / chunkSize);
    const t = { leads: leads.length, created: 0, merged: 0, unchanged: 0, skippedProtected: 0, skippedPreviouslySeen: 0 };
    for (let c = 0; c < totalChunks; c += 1) {
      const chunk = leads.slice(c * chunkSize, (c + 1) * chunkSize);
      let attempt = 0;
      let lastPending = Infinity;
      let lastDropAt = Date.now();
      for (;;) {
        attempt += 1;
        const { status, data } = await post({ action: 'import-seed', market, leads: chunk, chunk: c + 1, totalChunks, dryRun });
        if (status === 503 && data && data.retryable !== false) {
          const pend = Number(data.pending);
          // Keep retrying while the index is still making progress (pending falls)
          // or the background builder is running; stop if nothing moves for 3 minutes.
          if (Number.isFinite(pend) && pend < lastPending) { lastPending = pend; lastDropAt = Date.now(); }
          const bg = data.background || {};
          console.log(market, 'chunk', c + 1, 'indexing:', JSON.stringify({ code: data.code, pending: data.pending, read: data.recordsReadThisCall, progressSaved: data.progressSaved, background: bg.started ? 'started' : (bg.running ? 'running' : (bg.reason || null)) }));
          if (Date.now() - lastDropAt < 180000 && attempt < 200) { await new Promise((r) => setTimeout(r, 3000)); continue; }
        }
        if (status !== 200 || !data || !data.ok) {
          console.error(market, 'chunk', c + 1, 'FAILED HTTP', status, data && data.error);
          process.exit(1);
        }
        t.created += data.created; t.merged += data.merged; t.unchanged += data.unchanged;
        t.skippedProtected += (data.skippedProtected && data.skippedProtected.total) || 0;
        t.skippedPreviouslySeen += data.skippedPreviouslySeen || 0;
        console.log(market, 'chunk', (c + 1) + '/' + totalChunks, JSON.stringify({ created: data.created, merged: data.merged, unchanged: data.unchanged, skippedPreviouslySeen: data.skippedPreviouslySeen }));
        break;
      }
    }
    totals[market] = t;
  }
  const sum = await fetch(base + '/.netlify/functions/cc-marcus-leads-api?action=summary', { headers: adminToken ? { Authorization: 'Bearer ' + adminToken } : { Cookie: cookie } });
  const summary = await sum.json().catch(() => null);
  console.log(JSON.stringify({ dryRun, totals, serverSummary: summary && { total: summary.total, byMarket: summary.byMarket, protectedIndex: summary.protectedIndex } }, null, 2));
})().catch((e) => { console.error(String((e && e.message) || e)); process.exit(1); });
