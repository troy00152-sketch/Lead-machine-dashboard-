#!/usr/bin/env node
'use strict';
// scripts/marcus-list-hunter-dry-run.js
const fs = require('fs');
const path = require('path');
const lib = require('../netlify/functions/marcus-list-hunter-lib');

(async () => {
  const outDir = process.argv[2] ? path.resolve(process.argv[2]) : null;
  const t0 = Date.now();
  const { rows, report } = await lib.pullAll();
  const stacked = lib.stackRows(rows);
  const nowMs = Date.now();
  const accLeads = stacked.map((l) => lib.buildAccLeadRecord(l, nowMs));

  const byMarket = {};
  for (const m of Object.keys(lib.MARKETS)) {
    const ml = accLeads.filter((l) => lib.resolveMarketId(l.market) === m);
    const byList = {};
    for (const l of ml) for (const dl of l.distressLists) byList[dl] = (byList[dl] || 0) + 1;
    byMarket[m] = {
      label: lib.MARKETS[m].label,
      uniqueLeads: ml.length,
      stacked2Plus: ml.filter((l) => l.superStack).length,
      lowPriorityFire: ml.filter((l) => l.priority === 'low').length,
      missingZip: ml.filter((l) => !l.zip).length,
      byList,
    };
  }

  const summary = {
    agent: 'Marcus List Hunter',
    version: 3,
    ranAt: new Date(nowMs).toISOString(),
    dryRun: true,
    wroteLiveData: false,
    totalMs: Date.now() - t0,
    sources: report.sources,
    notAvailable: report.notAvailable,
    totalRawRows: rows.length,
    uniqueLeads: accLeads.length,
    superStackLeads: accLeads.filter((l) => l.superStack).length,
    lowPriorityFireLeads: accLeads.filter((l) => l.priority === 'low').length,
    missingZipTotal: accLeads.filter((l) => !l.zip).length,
    byMarket,
  };

  if (outDir) {
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, 'dry-run-v3.json'), JSON.stringify(summary, null, 2));
  }
  console.log(JSON.stringify(summary, null, 2));
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
