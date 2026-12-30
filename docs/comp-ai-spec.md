# Comp AI — comps watchdog for Command Center (p0-17)

Build label: `2026-12-29.p0-17-comp-ai`. Base: p0-16 (`1651cb2`), which sits on live p0-15 (`ad25f2b`).
Status: local commit only. Not deployed. Allister commits and deploys, and only after Troy's explicit approval for the batch.

## Purpose

Comp AI is a watchdog inside the Command Center comps section, shown as **Comp AI**. It checks every comps result before any number is rendered. If a result looks stale, belongs to another house, or is otherwise wrong, Comp AI reruns the comps once with a fresh, uncached read. If the fresh read is still wrong, Comp AI withholds ARV/MAO/LAO and shows the exact reasons.

It is deterministic and rules-based. It makes no LLM call and uses no network of its own. It never changes a number: a result either passes through unchanged, or its valuation is withheld.

Motivating failures:
- Birmingham, 1309 1st Ct W: the selected comp was 1613 1ST CT W, a $130,000 sale from 2017-09-06, labeled "WIDENED close-match (120mo verified/any sqft/25mi)".
- Greenville, 2110 E 3rd St: the page showed Dayton's comps, with "county: Montgomery County, OH".

## Files

| File | Role |
|---|---|
| `assets/comp-ai.js` | Shared UMD module (browser `window.CompAI`, Node `require`). Holds the checks, the retry orchestration, the blocking transform and the panel HTML. |
| `netlify/functions/gemini-comps.js` | Server path. Wraps `exports.handler` so every comps response is reviewed before it leaves the function. On a fresh retry, the cache readers are bypassed. |
| `netlify/functions/cc-county-evidence.js` | `evidenceFor` skips the evidence-cache read when `opts.bypassCache` is set. |
| `index.html` | Client guard in `runGeminiComps`, the Comp AI panel, the blocked notice, and the build label. Loads `assets/comp-ai.js`. |
| `tests/cc-comp-ai.test.js` | Tests. |

`gate.ts` and `netlify.toml` are not touched.

## Checks (for each result, and for each selected comp in `best3`, or `auditTrail.selected` if `best3` is empty)

1. **Subject match.** The result's `subject.address` must be the searched house: street, plus city, state and ZIP when both sides have them. A ZIP difference alone is ignored when city and state agree, because county records carry alternate ZIPs for the same house (Birmingham 35204 vs 35208). The state is also compared against `subject.state`. The county is read from `subject.county`, `countyEvidence.county` and `marketContext.county` (including `auditTrail.marketContext`). It is flagged when the county's state differs from the searched state, or when its name differs from a searched county that is consistent with the searched address. The APN is compared only when both sides have one, the addresses match, and the result was not already flagged as a subject mismatch.
2. **Staleness.** A comp is stale when its sale is more than **60 months** old. That is the engine's outer limit: the p0-15 ultra-fallback cap. A comp is also stale when its reason carries the retired **120mo** label.
3. **Bed/bath/sqft/distance.** These use the engine's widest tolerances:
   - beds: more than ±1 from the subject;
   - baths: more than ±1;
   - sqft: more than ±50% (the widened tolerance), unless the comp is labeled "any sqft" (the 60-month ultra pool);
   - distance: more than 25 mi (the ultra-pool cap).

   Missing beds or baths on county deeds are allowed, as in the engine.
4. **Version mismatch.** Flagged when `engineVersion` is present and is not `p0-15`, when `evidenceCacheVersion` is present and is not `ev9-p0-15`, or when a saved browser copy carries another engine version.
5. **ARV missing or comps empty.** Flagged unless the result is quarantined, which already withholds numbers and explains why.

**Skipped, never retried, never blocked:** non-disclosure-state exclusions (`nonDisclosureExcluded`, or `countyEvidence.excluded`), commercial exclusions, and listing/trulia modes.

## Retry flow

1. Validate the result.
2. If it passes, attach a Comp AI log with outcome `pass` and return it unchanged.
3. If it is flagged, retry **once** with a fresh run:
   - **Server:** the wrapper calls the engine again with `compAiFresh: true`, inside `CompAI.runFresh()`. In that context, `canonicalFreezeGet`, `compsCacheGet`, `screenFallbackGet`, `anchorPoolGet` and `headlineGet` return empty, and county evidence is fetched with `bypassCache`. The server retries only if the first run took at most 9 s, which keeps the retry inside the 26 s function limit. Otherwise the result is blocked with `compAi.clientRetry: true`, and the browser does the one retry.
   - **Client:** `compAiGuard` in `runGeminiComps` runs after the response or saved copy is obtained and before any caching or rendering. It sends one POST with `compAiFresh: true`, bypassing the browser caches. If the server already retried and reached a final outcome (`fixed`, or `blocked` without `clientRetry`), the client does not retry again.
4. If the retry passes, the fresh result is returned with log outcome `fixed`.
5. If the retry is still flagged, the result is blocked:
   - `arv`, `arvLow`, `arvHigh`, `mao`, `lao`, `spread`, `headlineArv` and `screenArv` are set to null;
   - `best3` keeps only the comps that passed every check, and none are kept on a subject mismatch;
   - `deterministicRefactor` is cleared, `stampable` is false, and `compAiBlocked` is true;
   - `panelStatus` becomes `COMP AI BLOCKED — REVIEW`.

   On the client, a blocked result is not replaced by a saved Screen (`compScreenCacheGet`/`compScreenPriorGet`), `compScreenMain()` returns null for that house, the ARV fields are cleared, and the Gemini box shows the Comp AI notice with the exact reasons, the good comps kept, and a **Retry** button.

## UI

- The Comp AI panel appears in the comps verification panel, right after the Comp Audit Trail, and inside the Gemini box when a result is blocked.
- Titles:
  - "🤖 Comp AI: passed"
  - "🤖 Comp AI: flagged, fresh retry fixed it", followed by the first-run reasons
  - "🤖 Comp AI: blocked — ARV/MAO/LAO withheld", followed by the reasons and Retry
  - "🤖 Comp AI: skipped"

## Log format (`payload.compAi`, one entry per run)

```json
{ "agent": "Comp AI", "version": "comp-ai-1", "at": "ISO time", "subject": "searched address",
  "side": "server|client", "outcome": "pass|fixed|blocked|skipped", "retried": true,
  "reasons": ["first-run flags"], "retryReasons": ["flags after retry"], "keptComps": ["addresses"],
  "clientRetry": false }
```

## How Allister wires it in

1. Apply this patch on top of p0-16 (`1651cb2`). If p0-16 is not deployed yet, ship p0-16 and p0-17 together as ONE deploy.
2. Make sure `assets/comp-ai.js` is published as a static file. The site root is published, and the other `assets/*.js` files load the same way. Also make sure the function bundle includes it: `gemini-comps.js` requires `../../assets/comp-ai.js`, the same pattern `contract-pdf.js` uses for `assets/contract-style.js`.
3. Run `node --test tests/cc-comp-ai.test.js tests/cc-comps-p015.test.js tests/cc-comps-p016.test.js tests/cc-buyer-hunter.test.js`.
4. Do not deploy without Troy's explicit approval for this batch.
5. After the deploy, check that the build stamp reads `2026-12-29.p0-17-comp-ai`. Then check:
   - Birmingham 1309 1st Ct W shows 1305 4th Ave W and ARV $74,323, with "Comp AI: passed";
   - Dayton 1329 Lamar St shows ARV $140,900;
   - Greenville 2110 E 3rd St never shows Dayton comps or Montgomery County, OH.

## Known limits

- Bed/bath tolerance is the widest tier's ±1. A 3 bd comp for a 4 bd subject is within ±1, and the engine's own p0-15 guard already rejects that pairing in the widened fallback.
- When the server defers the retry, the browser makes the fresh call. If that call also fails, the result stays blocked, which is the safe outcome.
- Conversations and other surfaces get the server-side check. The client guard and panel are in `index.html` only.
