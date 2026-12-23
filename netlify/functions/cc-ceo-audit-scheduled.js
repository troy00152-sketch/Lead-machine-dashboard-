// cc-ceo-audit-scheduled.js — Second Brain Phase 3 (Dec 14, 2026).
// Sunday 8 PM ET CEO Pipeline Audit. Netlify schedule in netlify.toml
// is UTC: "0 1 * * 1" = Mon 01:00 UTC = Sun 8 PM EST (9 PM EDT in
// daylight time — known DST drift, Troy told in deploy note).
// Scheduled functions have no public URL; only the scheduler shape
// (x-nf-event: schedule) runs it. Manual run = Run Audit button in
// Command Center (audit-run action, admin auth).
'use strict';
const api = require('./cc-dossier-api');
exports.handler = async (event) => {
  const headers = (event && event.headers) || {};
  if (headers['x-nf-event'] !== 'schedule') {
    return { statusCode: 403, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }, body: JSON.stringify({ error: 'Scheduled only — use Run Audit in Command Center' }) };
  }
  const audit = await api._test.runCeoAudit(event, {});
  return { statusCode: 200, body: JSON.stringify({ ok: true, auditId: audit.id, at: audit.at }) };
};

/* Reliability heartbeat (fail-open, gate-closed default) */
try{const _h=exports.handler;exports.handler=(event)=>require('./cc-reliability-integrate').heartbeat('ceo-audit',()=>_h(event),{event});if(module.exports&&module.exports.handler)module.exports.handler=exports.handler;}catch(e){}
