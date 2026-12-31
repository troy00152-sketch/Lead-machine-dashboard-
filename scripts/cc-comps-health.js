#!/usr/bin/env node
'use strict';
/* Read-only daily comps health check over the 7 reference houses.
   Local: node scripts/cc-comps-health.js
   Live:  CC_COMPS_HEALTH_URL=https://leadmachineapp.com CC_COMPS_HEALTH_COOKIE='lm_auth=...' node scripts/cc-comps-health.js
   Never prints the cookie. Exit 1 on drift. Does not write caches beyond a normal comps read. */
const crypto = require('crypto');
const path = require('path');
const Display = require(path.join(__dirname, '..', 'assets', 'cc-comps-display.js'));

const HOUSES = [
  { name: 'Plainfield', address: '5153 Plainfield Ave, Indianapolis, IN 46241', arv: 105000, mao: 52500, lao: 36750, approved: false },
  { name: '2224', address: '2224 W 44th St, Jacksonville, FL 32209', arv: 110900, mao: 56630, lao: 39641, approved: false, listedScreen: true },
  { name: 'Birmingham', address: '1309 1st Ct W, Birmingham, AL 35208', arv: 74323, mao: 31026, lao: 21718, approved: false, apn: '29 00 04 2 035 003.000' },
  { name: '2207', address: '2207 E 3rd St, Greenville, NC 27858', arv: null, mao: null, lao: null, approved: false, withholdAll: true },
  { name: '2110', address: '2110 E 3rd St, Greenville, NC 27858', arv: 135000, mao: 84000, lao: 58800, approved: false },
  { name: 'Taylor', address: '1310 Taylor Rd, Chocowinity, NC 27817', arv: 246000, mao: null, lao: null, approved: false, withholdMao: true },
  { name: 'Dayton', address: '1329 Lamar St, Dayton, OH 45404', arv: 140900, mao: 88720, lao: 62104, approved: true, apn: 'R72 05204 0092' },
];

function cookie() {
  if (process.env.CC_COMPS_HEALTH_COOKIE) return process.env.CC_COMPS_HEALTH_COOKIE;
  process.env.GATE_SECRET = process.env.GATE_SECRET || 'daily-check-local';
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const sig = crypto.createHmac('sha256', process.env.GATE_SECRET).update(String(exp)).digest('hex');
  return 'lm_auth=' + exp + '.' + sig;
}

async function runLocal(address) {
  const handler = require('../netlify/functions/gemini-comps.js').handler;
  const CompAI = require('../assets/comp-ai.js');
  const body = CompAI.buildCompsRequest(address, { repairs: 30000 });
  const res = await handler({ httpMethod: 'POST', headers: { 'content-type': 'application/json', cookie: cookie() }, body: JSON.stringify(body) });
  return { status: res.statusCode, body: JSON.parse(res.body) };
}

async function runLive(address) {
  const base = process.env.CC_COMPS_HEALTH_URL.replace(/\/$/, '');
  const CompAI = require('../assets/comp-ai.js');
  const body = CompAI.buildCompsRequest(address, { repairs: 30000 });
  const res = await fetch(base + '/.netlify/functions/gemini-comps', {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: cookie() },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let parsed = null;
  try { parsed = JSON.parse(text); } catch (e) { parsed = { error: text.slice(0, 180) }; }
  return { status: res.status, body: parsed };
}

function check(h, d, ms) {
  const problems = [];
  if (ms > 24000) problems.push('slow ' + ms + 'ms');
  const dec = Display.decide(d || {});
  const arv = d && d.arv > 0 ? Math.round(+d.arv) : null;
  const mao = d && d.mao != null && +d.mao > 0 ? Math.round(+d.mao) : null;
  const lao = d && d.lao != null && +d.lao > 0 ? Math.round(+d.lao) : null;
  if (h.withholdAll) {
    if (arv != null) problems.push('expected withheld ARV, got ' + arv);
    if (dec.showArv) problems.push('display would show ARV');
  } else if (arv !== h.arv) problems.push('arv ' + arv + ' != ' + h.arv);
  if (h.withholdMao) {
    if (mao != null || lao != null) problems.push('expected MAO/LAO withheld, got ' + mao + '/' + lao);
    if (dec.showArv && dec.showMao) problems.push('display would show MAO');
  } else if (!h.withholdAll) {
    if (mao !== h.mao) problems.push('mao ' + mao + ' != ' + h.mao);
    if (lao !== h.lao) problems.push('lao ' + lao + ' != ' + h.lao);
  }
  if (!!d.valuationApproved !== !!h.approved) problems.push('approved ' + !!d.valuationApproved + ' != ' + !!h.approved);
  if (h.apn && String((d.subject && d.subject.apn) || '') !== h.apn) problems.push('apn ' + ((d.subject && d.subject.apn) || '') + ' != ' + h.apn);
  if (h.listedScreen && d.listing && Display.listedOf(d.listing) && !dec.showArv) problems.push('listed screen hidden');
  return problems;
}

(async () => {
  const live = !!process.env.CC_COMPS_HEALTH_URL;
  let fail = 0;
  for (const h of HOUSES) {
    for (let run = 1; run <= 2; run++) {
      const t0 = Date.now();
      try {
        const res = live ? await runLive(h.address) : await runLocal(h.address);
        const ms = Date.now() - t0;
        const problems = res.status !== 200 ? ['http ' + res.status] : check(h, res.body, ms);
        if (problems.length) fail++;
        const d = res.body || {};
        console.log((problems.length ? 'FAIL' : 'PASS') + ' ' + h.name + ' run' + run + ' ' + ms + 'ms arv=' + d.arv + ' mao=' + d.mao + ' lao=' + d.lao + ' approved=' + !!d.valuationApproved + (problems.length ? ' :: ' + problems.join('; ') : ''));
      } catch (e) {
        fail++;
        console.log('FAIL ' + h.name + ' run' + run + ' ERR ' + e.message);
      }
    }
  }
  console.log(fail ? 'COMPS HEALTH: ' + fail + ' FAIL' : 'COMPS HEALTH: ALL PASS');
  process.exit(fail ? 1 : 0);
})();
