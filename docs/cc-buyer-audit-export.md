# cc-buyer-audit-export — operator runbook

Endpoint half of the R9 nine-file build. Local/synthetic build only:
this document does not authorize deployment, enrollment, a live window,
or production data access. Each remains its own gate, in order.

## What shipped in this build

- `netlify/functions/cc-buyer-audit-export.js` — the endpoint.
- `tests/cc-buyer-audit-export.test.js` — synthetic suite (ephemeral
  in-run keypair; no committed private key).
- `tests/fixtures/cc-buyer-audit-export.synthetic.json` — frozen
  vectors and goldens. Synthetic values only; the version strings inside
  the 674-byte vector are vector values, never real version strings.
- This runbook.

## Default state: closed three ways

Any one of these alone prevents publication; all three hold as built.

1. **Empty pin list.** `PINNED_KIDS` is empty; no signing key is
   enrolled, so step 8a rejects every manifest. There is no placeholder
   kid to mistake for a real one.
2. **No window config.** Without the environment window config below,
   step 5 answers `403 disabled` to a full-tier caller. Unauthenticated
   callers still get 401 and Irish-tier callers 403, identical open or
   closed; only full tier can learn window state.
3. **No store reader wired.** Step 11 answers generic INCOMPLETE
   (`503 incomplete`) with zero cells. Live store enumeration,
   per-store parity/shape handling, D-10 leg (b) non-persistence proof,
   W-4 deployed-platform proof, and the CW-6 deployed re-benchmark are
   separate gates and are **not** claimed by this build.

## Gate summary (exact order, first failure wins)

| Step | Check | Reject |
|---|---|---|
| 1 | POST only | 405 `method_not_allowed` |
| 2 | No query string, no `Authorization` header | 400 `invalid_request` |
| 3 | Origin exactly `https://leadmachineapp.com` (pinned in code, never Host-derived, preview never allowlisted, no CORS), `X-CC-Audit-Export: 1`, exact JSON content type, `Sec-Fetch-Site` absent or `same-origin` | 403 `origin` |
| 4 | Full-tier `lm_auth` verified in-function, timing-safe; both tier cookies present rejects; Irish-only 403; otherwise 401 | 401 `unauthenticated` / 403 `insufficient_tier` |
| 5 | Kill/window config present, enabled, unexpired, window at most 60 minutes, window id + registry epoch + environment configured; read per request, never cached; invalid pin table also disables | 403 `disabled` |
| 6 | Body at most 4 MiB, pre-parse | 413 `bound_exceeded` |
| 7 | Fixed schema, duplicate JSON keys reject, unknown/missing fields reject, declared counts over D-04 caps (90,000 total / 60,000 phone / 40,000 email) | 400 `invalid_request` / 413 `bound_exceeded` |
| 8 | Signed manifest, generic 422, zero store reads: 8a field bindings + pinned kid in validity + pure Ed25519 signature; 8b ephemeral-key commitment; 8c blob lengths vs signed counts; 8d decode + strict ascent + duplicate `(channel, digest)`; 8e Merkle root + count equations | 422 `manifest_mismatch` |
| 9 | Configured set floor; single-flight; at most one cell-publishing response per window (partial publish terminal) | 400 `set_floor` / 429 `budget` |
| 10 | Normalization self-check on fixed constants | 500 `internal`, zero reads |
| 11 | Store reads; kill/window re-checked before each store; closed mid-run aborts generic INCOMPLETE, no partial rates | 503 `incomplete` / per-store `unavailable` |
| 12 | Classification (record precedence M>N>P>Q>T>E>O) then k=5 suppression, suppressed-only | fixed-schema response |

Manifest rules enforced at 8a include: frozen 36-field encoding (tags
0x01-0x24, domain-separated, length-prefixed, uint64BE integers,
raw-byte identifiers, canonical maximum 920 bytes), audience
`cc-buyer-audit-export` (21 bytes), environment `production`, schema
`1.0`, exact R6 version pins (`registry_version`,
`classifier_version`, `normalization_version` = `phone10-email-cw5-v1`,
`flag_band_version`, `allowlist_version`, `suppression_version` as
pinned in code), manifest life at most 600 s with 60 s skew, issued and
expiry inside the configured window, `run_index` 1-3, count equations,
and signature verification against the SPKI DER (exactly 44 bytes)
pinned by kid in reviewed code. Environment can never add a trust
anchor. Maximum 2 active kids.

Budget: at most 3 signed issuances per window of at most 60 minutes,
counted at issuance on the coordinator side (`run_index` range is
enforced server-side); at most 1 cell-publishing response per window;
partial publish is terminal with no fill-in retry; retry only after
zero-cell outcomes. Server-side single-flight/publish state is
best-effort in-memory per instance; cross-instance counting is not
claimed. Bounded replay inside manifest life is the accepted residual;
a second cell response to a replayed manifest is an incident and
responses must never be combined.

Suppression: k=5, suppressed-only everywhere, no percentages, no 1-4
band. The CW-6 solver caps are unfrozen until the deployed
re-benchmark passes, so this build applies the approved fallback —
unproven means suppress/drop, never weaken: if any cell in a partition
holds 1-4, every cell and the denominator of that partition are
suppressed. E means identity-unique only, never contactable, consented,
verified, or eligible. Secondary flags report
`unknown/not_measured_v1`, never zero or exact.

Caps (D-04): breach rejects before reads, or returns generic
INCOMPLETE after work begins; truncation-as-complete never happens.

Logging: exactly nine fields — `event_time_utc`, `tier`, `gate_step`,
`outcome_code`, `response_class`, `duration_ms_bucket`, `run_index`,
`registry_epoch`, `manifest_kid`. No IP, cookie, identity cookie,
Origin, or contact values. No field-name hashing anywhere.

## Window / kill configuration (environment, per request)

- `CC_BUYER_AUDIT_EXPORT_KILL=1` forces closed regardless of window.
- `CC_BUYER_AUDIT_EXPORT_WINDOW` is a JSON object:
  `{"enabled":true,"window_id":"<22-char base64url>","registry_epoch":N,"environment":"production","starts_at":S,"expires_at":S,"min_total_points":N}`
- Missing, partial, unparseable, expired, or longer than 60 minutes is
  closed, never clamped. `min_total_points` (the set-size floor) has no
  frozen numeric value in the approved design, so it must be configured
  explicitly; absent means closed rather than an invented default.
- Gate secret: `GATE_SECRET` (falling back to `DASHBOARD_PASSWORD`),
  the same secret the existing tier cookies are minted under. Missing
  secret fails tier verification closed (401).

Kill/expiry propagation timing on the deployed platform is unproven
until the staging proof runs; do not claim containment from a local
test. Emergency kill is the sole pre-authorized exception to the
separate-authorizations order.

## Pin insertion and re-verification (later, separately authorized)

Enrollment produces only public values for pinning: kid (22-char
base64url of SHA-256(SPKI DER) first 16 bytes), SPKI base64url (44-byte
DER), validity window, plus the signing-page record (salt, parameters,
derivation version) recorded with the page half. Before any pin deploy:

1. Independently recompute kid from SPKI; check 44-byte length and
   frozen prefix, salt/parameter record against the benchmark record,
   active-kid count at most 2, kid not previously active or revoked.
2. Read back kid, SPKI fingerprint, salt, and parameters against the
   enrollment screen character-for-character; any mismatch aborts.
3. Insert the pin into `PINNED_KIDS` in reviewed code. This creates a
   new artifact: diff against the checked candidate must be pin values
   only, the full test suite plus independent checker verification must
   re-run on the exact deploy-candidate bytes, and its hash is recorded
   before deployment authorization is sought.
4. Deploy kill-off first; reject-only smoke expectations are
   unauthenticated 401, Irish 403, full-tier 403 `disabled`. A 401
   alone never proves disabled. Positive-path proof must not spend a
   live run.

Rotation/revocation: kill first (propagation verified), revoke by
deploy, new passphrase and salt, re-pin. Revoked kid/salt/passphrase
are never reused. Recovery is none by design; the sealed paper backup
is the only copy.

## Tests

`node tests/cc-buyer-audit-export.test.js` — synthetic only. Covers the
frozen 674-byte and 920-byte canonical vectors, mini-Merkle root,
frozen verifier positives/negatives, classification and suppression
goldens, shipped-default closure, gate steps 1-9 and 11, all-36-field
mutation refusal with zero store reads, duplicate-digest at 8d,
root/count at 8e, budget terminality, INCOMPLETE paths, partial
publish, canary absence from response and log, and exact nine-field
logging.

Not run by this suite and not claimed: deployed W-4 proof, kill
propagation, CW-6 deployed re-benchmark, D-10 leg (a)/(b) canary proof,
live store parity/classification, enrollment, signing-page behavior
(page half of the build), and any live window.

## Incident notes

- Suspected passphrase compromise or loss: kill first, revoke the kid
  by deploy, then enroll and re-pin under fresh authorization.
- A second cell-publishing response in one window, or a replayed
  manifest producing cells: treat as an incident, do not combine
  responses, preserve the nine-field logs.
- Any manifest failure is generic by design; do not add oracle detail
  to responses to debug a live window. Reproduce synthetically instead.
