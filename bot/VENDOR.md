# Vendored bot brain — standalone Command Center

Verbatim copies of the proven seller-bot source from
`~/workspace/playbook-system/custom-bot/`, vendored 2026-11-16 for the
standalone Command Center build (ONE BUILD directive):

- `bot/src/*.js` ← `custom-bot/src/*.js` (handler.js, guards.js,
  booking.js, hl.js, config.js, prompt.js, llm.js, pipeline.js,
  wordfilter.js, objections.js, watchdog-check.js)
- `knowledge/prompt.md`, `knowledge/kb.json` ← `custom-bot/knowledge/`
  (the prompt.md backup files were intentionally not copied)

The standalone port swaps only the transport:
`netlify/functions/cc-client.js` implements the exact `src/hl.js`
interface against the standalone stores (cc-conversations,
cc-enrollments, cc-appointments, cc-opportunities), and
`netlify/functions/cc-bot-runner.js` wires config + client + LLM into
the vendored `createHandler`. Nothing in this tree talks to HighLevel.

CANONICAL COPY (Dec 18, 2026 — B13 two-copy drift fix): this
dashboard copy is now the single source of truth and the deployed
one — `netlify/functions/cc-bot-runner.js` requires
`../../bot/src/handler`, and every bot fix since the Nov 16 vendoring
(Dec 12 opt-outs, Dec 17 contractor/selling-intent gate, Dec 18
conditional firm-price gate) landed here, while
`playbook-system/custom-bot/src/` went stale (guards Dec 15, handler
Dec 10). The old "brain is NOT edited here / update custom-bot and
re-copy" direction is reversed: edit `dashboard-src/bot/src/`, then
sync the mirror at `playbook-system/custom-bot/src/` to match
(byte-identical guards.js + handler.js, enforced by the B13 check in
`standalone-build/tests/cc-bot-deep-fix-test.js`; booking.js and
offer-loi.js synced with them Dec 18 because the canonical handler
requires both). Re-run the standalone bot suites before deploying.
