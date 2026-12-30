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
const recover = process.argv.includes('--recover-lost');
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
        const { status, data } = await post({ action: 'import-seed', market, leads: chunk, chunk: c + 1, totalChunks, dryRun, recoverLostSeed: recover });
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
  // Verify what is actually stored, not what the import reported.
  // Blob reads are eventually consistent for up to about 60 seconds, so retry
  // each market that looks short before declaring a mismatch.
  let verifyFailed = false;
  const verification = {};
  const verifyWaitMs = Number(arg('verify-wait-ms', process.env.MARCUS_VERIFY_WAIT_MS || '90000'));
  const verifyIntervalMs = Number(arg('verify-interval-ms', process.env.MARCUS_VERIFY_INTERVAL_MS || '5000'));
  if (!Number.isFinite(verifyWaitMs) || verifyWaitMs < 0 || !Number.isFinite(verifyIntervalMs) || verifyIntervalMs <= 0) {
    throw new Error('verification wait and interval must be non-negative numbers');
  }
  if (!dryRun) {
    for (const market of Object.keys(seed.byMarket || {})) {
      const leads = seed.byMarket[market] || [];
      if (!leads.length) continue;
      const started = Date.now();
      let attempts = 0;
      let v;
      for (;;) {
        attempts += 1;
        v = { checked: 0, stored: 0, invalid: 0, duplicates: 0, missing: 0, missingDeleted: 0, missingProtected: 0, marketStored: 0, samples: [], attempts };
        let error = null;
        let previousSeedKeys = [];
        for (let c = 0; c < leads.length; c += chunkSize) {
          try {
            const { status, data } = await post({ action: 'verify-seed', market, leads: leads.slice(c, c + chunkSize), previousSeedKeys });
            if (status !== 200 || !data || !data.ok) { error = 'verify-seed FAILED ' + market + ' HTTP ' + status + ' ' + (data && data.error); break; }
            v.checked += data.checked;
            v.stored += data.stored;
            v.invalid += data.invalid || 0;
            v.duplicates += data.duplicates || 0;
            v.missing += data.missing;
            v.missingDeleted += data.missingDeleted;
            v.missingProtected += data.missingProtected || 0;
            v.marketStored = data.marketStored;
            if (Array.isArray(data.aliases)) previousSeedKeys = previousSeedKeys.concat(data.aliases);
            v.samples = v.samples.concat(data.missingSample || []).slice(0, 10);
          } catch (e) {
            error = 'verify-seed FAILED ' + market + ': ' + String((e && e.message) || e);
            break;
          }
        }
        // missing already excludes deleted, protected and invalid leads.
        v.ok = !error && v.checked === leads.length && v.missing === 0;
        if (error) { v.error = error; console.error(error); }
        if (v.ok) break;
        const remaining = verifyWaitMs - (Date.now() - started);
        if (remaining <= 0) break;
        console.log('verify retry', market, JSON.stringify({ attempt: attempts, missing: v.missing, error: v.error || null }));
        await new Promise((r) => setTimeout(r, Math.min(verifyIntervalMs, remaining)));
      }
      if (!v.ok) verifyFailed = true;
      verification[market] = v;
      console.log('verify', market, JSON.stringify(v));
    }
  }
  const sum = await fetch(base + '/.netlify/functions/cc-marcus-leads-api?action=summary', { headers: adminToken ? { Authorization: 'Bearer ' + adminToken } : { Cookie: cookie } });
  const summary = await sum.json().catch(() => null);
  console.log(JSON.stringify({ dryRun, recover, totals, verification, serverSummary: summary && { total: summary.total, byMarket: summary.byMarket, protectedIndex: summary.protectedIndex } }, null, 2));
  if (verifyFailed) { console.error('VERIFY FAILED: stored leads do not match the seed. Nothing else was changed by this check.'); process.exit(3); }
})().catch((e) => { console.error(String((e && e.message) || e)); process.exit(1); });
