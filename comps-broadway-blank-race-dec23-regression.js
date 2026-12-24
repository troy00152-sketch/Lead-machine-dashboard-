// Dec 23, 2026 — 2175 Broadway Ave, Jacksonville blank race.
// Core Duval evidence finished in ~2.4s but PAO enrichment
// stragglers hung to 8s aborts, anchor branch then subject branch
// SEQUENTIALLY: evidence 18-22s, handler 17s race discarded
// anchors/facts already in hand, house blanked 2 of 5 runs.
// Pins: PAO fetch cap 3.5s + subject retry, parallel deadline-
// bounded enrichment with partial salvage (never blank), partial
// cache hold same-day only, handler grace-wait (no discard/retry
// re-pay), grounding capped inside function budget.
'use strict';
const fs = require('fs');
const ev = require('./netlify/functions/cc-county-evidence.js');
let pass = 0, fail = 0;
const ok = (name, cond) => { console.log((cond ? 'PASS ' : 'FAIL ') + name); cond ? pass++ : fail++; };

const PAO_HTML = 'Property Detail RE # 999999-0001 2175 BROADWAY AVE Property Use 0100 SINGLE FAMILY ' +
  '# of Buildings 1 Bedrooms 3 Baths 2 Total 1500 1220 1220 Year Built 1950 Subdivision 1 TEST Total Area 5000';
const saleFeat = (no, price, re, lat) => ({ attributes: {
  RE: re, STREET_NO: no, ST_DIR: '', ST_NAME: 'BROADWAY', ST_TYPE: 'AVE', ZIPCODE: 32209,
  CAMA_VAL: price, SALESLDD: 15, SALESLMM: 6, SALESLYY: 2025, LAT: lat, LONG: -81.68, DESCPU: 'SINGLE FAMILY' } });
const parcelFeat = (digits, addr) => ({ attributes: {
  PARCEL_ID: digits, PHY_ADDR1: addr, PHY_CITY: 'JACKSONVILLE', PHY_ZIPCD: 32209,
  TOT_LVG_AR: 1220, ACT_YR_BLT: 1950, NO_RES_UNT: 1, NO_BULDNG: 1, DOR_UC: '01', JV: 110000 } });

function mockFetch(paoMode) {
  return (url, opts) => {
    const u = String(url);
    if (u.includes('paopropertysearch')) {
      if (paoMode === 'hang') {
        return new Promise((_, reject) => {
          const sig = opts && opts.signal;
          if (sig) sig.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
        });
      }
      return Promise.resolve({ ok: true, text: async () => PAO_HTML, json: async () => ({}) });
    }
    const where = (() => { try { return new URL(u).searchParams.get('where') || ''; } catch (e) { return ''; } })();
    let features = [];
    if (u.includes('maps.coj.net') && where.includes("STREET_NO='2175'")) {
      features = [{ attributes: { RE: '999999 0001', STREET_NO: '2175', ST_DIR: '', ST_NAME: 'BROADWAY',
        ST_TYPE: 'AVE', ADDRCITY: 'JACKSONVILLE', ZIPCODE: '32209', CAMA_VAL: 90000,
        DESCPU: 'SINGLE FAMILY', LEGAL1: 'LOT 1', LNAMEOWNER: 'OWNER', ACRES: 0.2 } }];
    } else if (u.includes('maps.coj.net')) {
      features = [saleFeat('2175', 90000, '999999 0001', 30.3300),
        saleFeat('2101', 95000, '111111 0001', 30.3310),
        saleFeat('2133', 99000, '222222 0001', 30.3320),
        saleFeat('2205', 105000, '333333 0001', 30.3330)];
    } else if (u.includes('Florida_Statewide') && where.includes('PHY_ZIPCD')) {
      features = [];
    } else if (u.includes('Florida_Statewide')) {
      const digits = [...where.matchAll(/PARCEL_ID LIKE '(\d+)%'/g)].map(m => m[1]);
      features = digits.map(d => parcelFeat(d, d === '9999990001' ? '2175 BROADWAY AVE' : '2101 BROADWAY AVE'));
    }
    return Promise.resolve({ ok: true, json: async () => ({ features }), text: async () => '' });
  };
}
const QUERY = { address: '2175 Broadway Ave, Jacksonville, FL 32209', city: 'Jacksonville', state: 'FL', zip: '32209' };

(async () => {
  // 1) PAO hangs + tight deadline: salvage anchors/facts, never blank
  let t0 = Date.now();
  let r = await ev.evidenceFor(QUERY, mockFetch('hang'), null, { deadlineMs: 1200 });
  let ms = Date.now() - t0;
  ok('hanging PAO + deadline returns fast (' + ms + 'ms < 3000)', ms < 3000);
  ok('anchors salvaged verified despite PAO hang', r.verifiedAnchorCount >= 3);
  ok('subject facts salvaged despite PAO hang', !!(r.subjectFacts && r.subjectFacts.sqft > 0));
  ok('partial enrichment flagged', r.enrichmentPartial === true && /enrichment partial/.test(r.status));

  // 2) PAO hangs + normal deadline: 3.5s cap + parallel branches
  //    (old sequential 8s+8s aborts = 16s+ enrichment alone)
  t0 = Date.now();
  r = await ev.evidenceFor(QUERY, mockFetch('hang'), null, { deadlineMs: 16000 });
  ms = Date.now() - t0;
  // subject branch worst = PAO cap 3.5s + one retry 3.5s, anchor
  // branch 3.5s in parallel (old sequential aborts: 16s+)
  ok('PAO cap + parallel branches bounded (' + ms + 'ms < 8000)', ms < 8000);
  ok('still verified anchors + partial flag', r.verifiedAnchorCount >= 3 && r.enrichmentPartial === true);

  // 3) PAO fast: full enrichment, no partial flag
  r = await ev.evidenceFor(QUERY, mockFetch('fast'), null, { deadlineMs: 16000 });
  ok('fast PAO enriches subject beds/baths', r.subjectFacts && r.subjectFacts.beds === 3 && r.subjectFacts.baths === 2);
  ok('fast PAO enriches anchor beds', (r.anchors || []).some(a => a.verified && a.beds === 3));
  ok('fast PAO not partial', r.enrichmentPartial === false);

  // 4) source pins: handler grace-wait + deadline + grounding cap,
  //    partial cache same-day only
  const gc = fs.readFileSync(__dirname + '/netlify/functions/gemini-comps.js', 'utf8');
  const evSrc = fs.readFileSync(__dirname + '/netlify/functions/cc-county-evidence.js', 'utf8');
  ok('handler passes evidence deadline 16s', gc.includes('deadlineMs: 16000'));
  ok('handler grace-waits same promise to 21s, no discard', gc.includes('EVIDENCE_TIMEOUT') && gc.includes('21000 - (Date.now() - evidenceStart)'));
  ok('grounding capped inside function budget', gc.includes('evidenceStart + 20000'));
  ok('PAO fetch capped 3.5s (was 8s abort)', evSrc.includes('fetchFn, 3500') && !evSrc.includes("Detail.aspx?RE=' + re, null, fetchFn, 8000"));
  ok('partial set never 7-day cached', evSrc.includes('!c.enrichmentPartial && Date.now() - (c._cachedAt || 0) < 7 * 864e5'));
  ok('enrichment arcgis legs no-retry, core retry kept',
    (evSrc.match(/fetchFn, 4000, 0/g) || []).length >= 3 && evSrc.includes('retryMs !== 0'));

  console.log(`\ncomps-broadway-blank-race-dec23: ${pass} pass / ${fail} fail`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
