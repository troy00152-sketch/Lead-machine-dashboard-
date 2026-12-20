# Backup & Rollback — Command Center (sweep E, Dec 20, 2026)

## What exists (verified in code, `netlify/functions/cc-backup.js`)

- **Nightly encrypted backup** 2 AM EST (`cc-backup-scheduled.js`, schedule
  `0 7 * * *` in `netlify.toml` on the wrapper only — the API function
  `cc-backup.js` stays admin-HTTP, full-tier cookie required, spoofed
  scheduler bodies get 401).
- **Vault**: Netlify Blobs store `cc-backups-vault` in Troy's own Netlify
  account. AES-256-GCM, key only from the `BACKUP_ENCRYPTION_KEY` env var
  (never in code/chat/reports). Per-store payload at
  `backup/<YYYY-MM-DD>/<store>`, manifest with timestamp, record counts,
  plain bytes and SHA-256 per store. Retention 14 days (day-folders older
  than that are deleted on each run). Runs are resumable/time-boxed:
  stalest stores first, a partial run continues on the next run.
- **Coverage**: every critical/important store in the `INVENTORY` list
  (conversations, enrollments, contracts, closing tracker, opportunities,
  offers, appointments, deal rooms, buyer records, attorney, learning,
  bot/workflow config, deal stages, calendar, SOP KB, brain/market/
  dominance state, …). Caches are excluded by design (rebuildable).
  Sweep E added 7 previously-missing stores and fixed `list()` cursor
  pagination so large stores are backed up whole, not first-page only.
- **Offsite copy**: encrypted archive exported chunk-by-chunk
  (`export-meta` / `export-chunk`, admin only) to Troy's private Google
  Drive folder; import is chunked into vault staging and the offsite
  drill decrypts the staged import. Recorded via `offsite-record`.
- **Restore drill** (`action=drill` / `offsite-drill`): decrypts the
  latest backup and restores **only** into `cc-restore-test-*` /
  `cc-restore-test-offsite-*` stores, verifying restored key count,
  payload SHA-256 and sample record content. Production is never
  overwritten by a drill. Progress persists, so a timed-out drill
  resumes instead of restarting.

## Rollback procedure (production restore)

There is deliberately **no one-click production-restore endpoint** — an
HTTP-reachable "overwrite production" action is itself a critical risk.
A real rollback is a supervised, manual operation:

1. **Stop the bleeding**: pause send workflows / bot in the Command
   Center so nothing writes while stores are being restored.
2. **Pick the restore point** from the Backup Center status
   (`/.netlify/functions/cc-backup?action=status`, signed in as Troy):
   manifest timestamps + per-store record counts/SHA-256. Note the
   same-day caveat: a second backup run on the same calendar day
   overwrites that day's per-store payload, so intra-day points are
   not separately recoverable. RPO is up to 24 h (nightly).
3. **Prove it first**: run the restore drill for that backup and
   confirm passed = total, checksums match, sample records read back.
   Never restore an un-drilled backup over production.
4. **Export before overwriting**: download the current (damaged)
   production stores' backup first (run backup / export archive) so
   the pre-rollback state is itself recoverable.
5. **Restore**: with Troy's explicit go, copy the verified
   `cc-restore-test-<store>` records into the production store (or
   decrypt the vault/offsite payload with the env key in a supervised
   session and write records back), store by store, critical stores
   first (conversations, enrollments, contracts, closing tracker).
   The encryption key is read from Netlify env by Troy — it is never
   pasted into chat, code, or this document.
6. **Verify on Troy's screen**: open Conversations, Pipeline/closing
   tracker, Contracts and the Backup Center; confirm counts match the
   manifest and a known recent thread/deal reads correctly. Only then
   un-pause sends/bot.
7. **Code rollback** (bad deploy, data fine): redeploy the previous
   known-good commit/build (the preserved-build pattern already used
   Dec 20: keep the prior `index.html` MD5/build stamp recorded before
   deploying, restore that exact file set in one deploy, verify the
   live build stamp). Data stores are untouched by a code rollback.

## Known limits (honest)

- RPO up to 24 h; same-day reruns overwrite that day's payload.
- Manifest is a single vault key updated read-modify-write; concurrent
  manual + nightly runs can race (last writer wins on the manifest,
  payloads themselves are per-store keys). Avoid running a manual
  backup at 2 AM EST.
- Recurring automatic offsite upload is not established; the Drive
  archive is only as fresh as the last manual export.
- If `BACKUP_ENCRYPTION_KEY` is lost, vault/offsite payloads are
  unrecoverable by design. The key must exist in Netlify env and in
  Troy's own safekeeping — nowhere else.
