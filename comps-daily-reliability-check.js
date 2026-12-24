// Daily comps reliability check (Troy Dec 24: every day, no exception).
// Production-shaped handler runs, 5 markets x2 (2nd = cache-hit shape
// that blanked live). PASS = Screen numbers OR exact insufficientReason,
// <20s each, APN/legal present or exact NOT FOUND. No spend: county GIS
// free, no Gemini/Grok key locally. Exit 1 on any blank/hang.
'use strict';
process.env.GATE_SECRET = process.env.GATE_SECRET || 'daily-check-local';
const crypto = require('crypto');
const exp = Math.floor(Date.now() / 1000) + 3600;
const sig = crypto.createHmac('sha256', process.env.GATE_SECRET).update(String(exp)).digest('hex');
const handler = require('./netlify/functions/gemini-comps.js').handler;
const HOUSES = [
  '5153 Plainfield Ave, Indianapolis, IN 46241',
  '2224 W 44th St, Jacksonville, FL 32209',
  '1309 1st Ct W, Birmingham, AL 35208',
  '2207 E 3rd St, Greenville, NC 27858',
  '1310 Taylor Rd, Chocowinity, NC 27817',
];
(async () => {
  let fail = 0;
  for (const a of HOUSES) { let first = null; for (let run = 1; run <= 2; run++) {
    const t0 = Date.now();
    const ev = { httpMethod: 'POST', headers: { cookie: `lm_auth=${exp}.${sig}` },
      body: JSON.stringify({ subject: { address: a }, sales: [], repairs: 30000,
        budgetMs: 14000, systemArv: 99999, systemArvProvenance: 'headline' }) };
    try {
      const r = await handler(ev); const d = JSON.parse(r.body);
      const secs = (Date.now() - t0) / 1000;
      const numbers = d.arv > 0 && d.mao != null && d.lao != null;
      const exact = !!d.insufficientReason;
      /* Troy Dec24: cache-hit identical Screen trio + anchors,
         no pool adjustment on cache (Plainfield $145,400->$124,673). */
      const sig = JSON.stringify([d.arv, d.mao, d.lao,
        (d.best3 || []).map(x => [x.address, x.amount, x.adjustedAmount || null])]);
      const identical = run === 1 ? (first = sig, true) : sig === first;
      const ok = r.statusCode === 200 && secs < 20 && (numbers || exact) && identical
        && d.subject && (d.subject.apn || d.subject.legal === 'NOT FOUND');
      if (!identical) console.log(`FAIL ${a} cache-hit trio/anchors differ run1=${first} run2=${sig}`);
      if (!ok) fail++;
      console.log(`${ok ? 'PASS' : 'FAIL'} ${a} run${run} ${secs.toFixed(1)}s arv=${d.arv} mao=${d.mao} lao=${d.lao} apn=${d.subject && d.subject.apn} legal=${d.subject && String(d.subject.legal).slice(0, 32)}${exact ? ' reason=' + d.insufficientReason : ''}`);
    } catch (e) { fail++; console.log(`FAIL ${a} run${run} ERR ${e.message}`); }
  } }
  console.log(fail ? `DAILY COMPS CHECK: ${fail} FAIL` : 'DAILY COMPS CHECK: ALL PASS');
  process.exit(fail ? 1 : 0);
})();
