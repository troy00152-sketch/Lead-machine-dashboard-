// cc-backup-scheduled.js — Phase 1 Data Protection nightly trigger
// (Dec 19, 2026). Schedule in netlify.toml: "0 7 * * *" = 2 AM EST.
// Separate from cc-backup.js on purpose: a scheduled function has no
// public URL (Netlify 403s direct HTTP), so binding the schedule to
// the Backup Center API function broke its status endpoint live.
// Only the scheduler shape (x-nf-event: schedule) runs this; manual
// runs go through the Backup Center (admin auth in cc-backup.js).
'use strict';
const backup = require('./cc-backup');
exports.handler = async (event) => {
  const headers = (event && event.headers) || {};
  if (headers['x-nf-event'] !== 'schedule') {
    return { statusCode: 403, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }, body: JSON.stringify({ error: 'Scheduled only — use Run backup in the Backup Center' }) };
  }
  // Pass the scheduler event through: cc-backup needs it for
  // connectLambda(event) before getStore(), same as HTTP entry.
  const out = await backup.runNightlyBackup(event);
  return { statusCode: 200, body: JSON.stringify(out) };
};
