# Deploy note — HeyGen: talking avatar clips + photo judge (Dec 3, 2026)

## Why
Troy approved wiring two HeyGen models into the Command Center on a
live call Dec 2, 2026 (after the dialer fix verified working): the
assistant's face should actually talk on screen, and seller photos
should be screened for condition before he gets on a call. Both run
through the ONE existing OpenRouter key (ends 59ec) — no new signup,
no new key, no new env var.

## What it is
- **Avatar 6 Turbo** (`heygen/heygen-avatar-6-turbo`): Sam's photo +
  a spoken line from his ElevenLabs voice (Roger) becomes a
  lip-synced talking-head video. Render-as-file, not instant text:
  submit returns a job, the page polls until it completes.
- **Decision 1 Turbo** (`heygen/heygen-decision-1-turbo`): a
  multimodal judge. It reads seller photos and answers 5 fixed
  questions (needs work? overall condition? repair scope? roof
  issue? exterior issue?) with probabilities. The verdict is
  derived IN CODE from those answers — the model writes no prose
  and never prices anything.

## API shapes (verified live against OpenRouter's own docs, Dec 3)
Neither model uses `/api/v1/chat/completions` — that is why neither
goes through `cc-model-router.js` `complete()` (the router header now
indexes both jobs; its chains are untouched).
- Avatar: `POST https://openrouter.ai/api/v1/videos` with `{model,
  prompt, resolution: '1080p'|'2K', input_references: [{image_url},
  {audio_url}], provider: {options: {heygen: {motion_expressiveness:
  'default'}}}}`. 202 returns `{id, polling_url, status}`; poll `GET
  {polling_url}` to `completed`; `urls[]` are signed downloads
  (expire), `unsigned_urls[]` need the key. $0.05/s at 1080p,
  $0.0875/s at 2K. Audio length = video length.
- Decision: `POST https://openrouter.ai/api/alpha/decisions` with
  `{model, state: [text part, image_url parts], questions: {noul |
  choice | score}}`. Synchronous 200 returns `{answers, usage}`.
  Images ride as inline `image_url` data-URL parts. **Pricing:
  $0.09 per 1M INPUT tokens, $0 output — a single photo + 5
  questions costs a fraction of a cent, NOT $0.09 per decision.**
  (Several mirrors show $0.042/M input; the live openrouter.ai page
  and its FAQ both say $0.09/M — trust the live page, re-check at
  build time.)
  Exact charge rides in `usage.cost` on every call.

## Files changed (in ~/workspace/dashboard-src/) — ONE commit
- `netlify/functions/cc-heygen-decision.js` — NEW. POST
  `{action:'assess', token}` (judges a seller-photos session, up to
  4 photos, front/roof/damage first, >3 MB photos skipped and
  named) or `{action:'assess', images:[data URLs]}`. Stamps the
  assessment on the session manifest so the gallery shows it
  without re-judging. GET `?selftest=1` = key + wiring check, $0.
- `netlify/functions/cc-heygen-avatar.js` — NEW. POST
  `{action:'submit'|'status'|'list'}` + GET `?action=download&job=`
  / `?selftest=1`. Submit caps audio at 60 s ($3.00 max at 1080p)
  and requires audioSeconds up front so the page can show the
  estimate before Troy confirms. Status polls OpenRouter and, on
  completion, stores the signed URL + cost and attempts a best-effort
  Blobs backup copy (small clips only). List feeds training.html
  and the assistant-panel hook.
- `netlify/functions/cc-model-router.js` — header comments ONLY:
  HeyGen section added, stale "HeyGen has NO model ID" line
  corrected. No behavior change.
- `photos-admin.html` — "Assess condition" button + results in the
  session gallery; a stored assessment renders on open.
- `training.html` — "Make a talking clip — Sam" card (script →
  Roger's voice via cc-voice-tts → cost estimate → confirm → poll
  → clip) + "Talking clips" list with players.
- `ai-assistant.js` — "Watch Sam introduce himself" hook: appears
  only when a completed clip exists; silent when none does.
- `cc-heygen-decision-regression.js` — NEW. 29/29 PASS offline.
- `cc-heygen-avatar-regression.js` — NEW. 30/30 PASS offline.
- `HEYGEN-WIRING.md` — this file.

## Files NOT in this deploy
- `~/workspace/heygen-dec2/*` (probe script + brief + sample photos)
  stays local — never commit.
- `conversations.html` / `dialer.html` — re-synced Dec 3 to the
  deployed bytes (main 0bfe58b); no diff, not part of this set.
- No `netlify.toml` change (default 10 s timeout covers every call),
  no `gate.ts` change (both functions check the lm_auth cookie
  themselves, like cc-voice-tts.js), no env var to add
  (OPENROUTER_API_KEY is already in Netlify Production).

## Tests (run locally, no live calls) — all passing Dec 3
- `node cc-heygen-decision-regression.js` — 29/29 PASS (verdict
  derivation incl. refusal fail-closed, photo priority + size skip,
  402 → no_credit, manifest stamp, selftest $0).
- `node cc-heygen-avatar-regression.js` — 30/30 PASS (60 s / $3
  cost guard, submit 202 → job stored, poll state machine,
  completed → videoUrl + cost + backup copy, 402 → no_credit).
- Inline scripts in photos-admin.html, training.html,
  ai-assistant.js parse clean (node new Function).
- Collateral: `node seller-photos-regression.js` — 78/78 PASS;
  `node openrouter-assist-regression.js` — 91/91 PASS.

## Live proof (NOT run yet — needs the key path)
The build sandbox holds no OpenRouter key (same as the Dec 2
probes). The live run is scripted and briefed for the parent:
`~/workspace/heygen-dec2/probe-heygen.js` +
`~/workspace/heygen-dec2/probe-heygen-brief.md` — Decision on the
sample bungalow + a ~5 s Sam clip, cap $1.00, expected ~$0.26.
Run it BEFORE the walkthrough; the verbatim judge output + clip
file are the demo. Do not deploy on the strength of the offline
suites alone — the avatar `audio_url` reference shape is
high-confidence from a field report (not verbatim in OpenRouter's
docs) and only a live 202 proves it.

## After deploy — live verification (required before calling done)
1. https://leadmachineapp.com/.netlify/functions/cc-heygen-decision?selftest=1
   (signed in) — expect `{status:'ok', selftest:true,
   model:'heygen/heygen-decision-1-turbo', questions:[...]}`. $0.
2. https://leadmachineapp.com/.netlify/functions/cc-heygen-avatar?selftest=1
   (signed in) — expect `{status:'ok', selftest:true,
   model:'heygen/heygen-avatar-6-turbo', rates:{...}}`. $0.
3. Photos admin: open any session with photos → "Assess condition"
   → verdict + per-question lines + cost (a fraction of a cent) →
   reload the session, the assessment is still there (manifest).
4. Training page: make one short Sam clip with the default script
   (voice → estimate ~$0.50 for ~10 s → confirm → poll → video
   plays in the list). Check the assistant panel shows the
   "Watch Sam introduce himself" hook afterwards.

## Suggested commit (one commit, all files above)
```
Add HeyGen talking clips + photo judge (Avatar 6 Turbo, Decision 1 Turbo)
```

## Known limits (Dec 3)
- Sam's photo is 256×256 WebP — the 1080p clip is an upscale of a
  small source. A higher-res Sam photo would sharpen it; the clip
  is still clearly lip-synced.
- Signed video URLs expire (expires_at). The page links the stored
  copy when the backup saved, else the signed URL; expired clips
  show a download link that re-fetches a fresh signed URL.
- The clip backup copy is best-effort (≤6 MB, short internal
  timeout) — long clips keep the signed URL only.
- Decision judges at most 4 photos per call, each ≤3 MB — larger
  seller photos are skipped and named, never silently dropped.
- The judge never prices a deal and never sends anything; its
  verdict is a screen, not an offer.
