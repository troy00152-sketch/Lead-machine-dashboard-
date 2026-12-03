# SWEEP-WIRING.md — OpenRouter full-catalog sweep: top finds wired into the Command Center
## Dec 3, 2026 · Troy approved Dec 2, 11:19 PM (voice): "Just add to the command center all the ones that you think we need. Just add them."

Sweep: `~/workspace/openrouter-models-dec2/catalog-sweep-dec2.md` (zero spend). 469 chat IDs / 372 distinct base models; "700+" counts 1,620 provider endpoints + modality models. Verified totals: 30 video, 65 image, 31 transcription, 44 TTS, 40 embeddings.

This doc covers the FIVE sweep additions. The two HeyGen jobs (Avatar 6 Turbo + Decision 1 Turbo) are documented separately in `HEYGEN-WIRING.md` — same repo, same pattern, same deploy set.

## Models wired

| # | Model | Use | Endpoint | Price (verified) |
|---|-------|-----|----------|------------------|
| 3 | `heygen/heygen-video-1` | Training/onboarding/buyer clips; prompt-driven scene video | `POST /api/v1/videos` (async) | **$0.02/s @480p** (cheapest video in the catalog) to $0.075/s @2K; reference-to-video $0.025–0.095/s; $0.04/reference image after first 2 |
| 4 | `elevenlabs/scribe-v2` | Auto-transcribe Sam's inbound seller calls + Troy's calls; transcripts feed summarize / deal-check | `POST /api/v1/audio/transcriptions` (sync) | **$0.000061/audio second ($0.00366/min)** — model-page FAQ, verified before budgeting |
| 5 | `google/gemini-2.5-flash-image` (Nano Banana) | Generate + edit images (up to 3 references): clean up seller photos, marketing/flyer images, labeled "after repair" renderings | `POST /api/v1/chat/completions` with `modalities: ["image","text"]` (sync) | **~$0.039/image** — DEPRECATED by Google, shutdown Mar 15, 2027; still live today |
| 6 | `scaledown/extract` | Pull fields off seller photos/documents (tax bill, deed, HUD) | `POST /api/alpha/extractions` (sync) | **$0.04/M in, $0 out** |
| 7 | `heygen/heygen-voice-1-turbo:free` | **Fallback voice leg ONLY** — if ElevenLabs' 10k-char/mo free tier runs out. Never a primary. | `POST /api/v1/audio/speech` (sync, raw bytes) | **$0** — the `:free` slug. The bare `heygen/heygen-voice-1-turbo` slug bills $4/M characters. |

## NOT wired

- **Embeddings** (40 models) — needs a vector store first; nothing to embed into yet.
- **Lyria music** — no fit for the Command Center.
- **Avatar 6 non-turbo / Decision 1 non-turbo** — slower, pricier tiers of models already wired.
- **Glimmer / Qwen** reasoning models — came back EMPTY in the Dec 2 six-model probe (burned the whole 500-token budget thinking); do NOT wire.
- **Ember** — failed the comps question in the Dec 2 probe (interrupted at 500 tokens); tool-call proof from the Command Center still unproven.

## New functions

### `netlify/functions/cc-heygen-video.js` — HeyGen Video 1
Actions: `submit` / `status` / `list` / `download` + `?selftest=1`.
- Body: `model`, prompt, `duration` (5–30 s int), `resolution` (480p/768p/1080p/2K), `aspect_ratio`, optional `frame_images` (first frame). `generate_audio` is NEVER sent — heygen-video-1 rejects it with a 400 (Dec 3 live failure, fixed same round).
- Rates held: only the published {480p: $0.02, 2K: $0.075}; 768p/1080p estimates are `null` (rate unpublished — the live probe LEARNS the 1080p rate; update RATES from the verbatim probe cost). Cost cap uses the ceiling ($0.095/s reference rate × 30 s = $3.00 max per clip).
- Shared `heygen-videos` Blobs store with the avatar function; jobs carry `kind: 'video'` (avatar jobs carry `kind: 'avatar'`).
- Polling: 202 → `polling_url`; poll to `completed`; download stores a best-effort backup copy (≤6 MB) because signed URLs expire.
- Never send `frame_images` + `input_references` together (OpenRouter 400s) — this function sends a first frame only, never both.
- Regression: `cc-heygen-video-regression.js` — **44/44 PASS**.

### `netlify/functions/cc-scribe.js` — ElevenLabs Scribe v2
Actions: `transcribe` / `job` / `transcript` / `list` + `?selftest=1`.
- Ad-hoc audio (base64, ≤3 MB) or a `recordingId` from the `cc-dialer` Blobs store (Telnyx `call.recording.saved` records: id/callControlId, phone, name, market, at, durationSecs, url mp3/wav, format, channels). **Recording downloads send `Authorization: Bearer TELNYX_API_KEY`** (Dec 3 fix — a bare GET 401s on Telnyx media URLs); the key var is the same one telnyx-lib.js uses, and a missing key fails closed with a plain message.
- **One-pass cap 240 s (4 min)** — Netlify sync functions must answer in 26 s; Scribe runs ~10.7× real-time. Longer recordings are refused with a plain message, not a button.
- Request: `{model, input_audio: {data: raw base64, NOT a data: URI, format}, language?, response_format: 'json'|'verbose_json', diarize?}` → `{text, usage: {cost}}`. **The response DOES carry the exact charge in `usage.cost`** (verified Dec 3 from OpenRouter's STT docs/blog — the earlier "no price in the response" premise was wrong).
- Transcripts stored in `cc-dialer` key `transcripts` (max 200). `job` runs `router.complete()` thread-summarize / deal-check on the transcript (same prompts as openrouter-assist.js, "call transcript" for "thread").
- Regression: `cc-scribe-regression.js` — **40/40 PASS**.

### `netlify/functions/cc-image-studio.js` — Nano Banana
Actions: `generate` / `list` + `?selftest=1`.
- Generate from prompt only; edit with 0–3 references (data-URL images as `image_url` content parts). **Chat completions with `modalities: ["image","text"]` + `image_config: {aspect_ratio, image_size: '1K'}` — the VERIFIED path for this model.** The image comes back inline at `choices[0].message.images[0].image_url.url` (base64 data URL) and is stored directly — no signed URL, no download, no expiry. Do NOT use `POST /api/v1/images/generations` (404s for Gemini image models); the newer dedicated `POST /api/v1/images` endpoint's per-model support for Nano Banana was NOT confirmed — it is an untested alternative, not the build path.
- **DEPRECATION (Google, verified Dec 3): Nano Banana is deprecated, shutdown March 15, 2027.** Still live on OpenRouter today. Migration target: Nano Banana 2 Lite (`google/gemini-3.1-flash-lite-image`) or Nano Banana 2 — verify price + availability on OpenRouter BEFORE switching the model constant.
- **HARD RULE (enforced in code): generated images live ONLY in the `generated-images` Blobs store — never among real seller photos. Every record carries `generated: true`.**
- Regression: `cc-image-studio-regression.js` — **34/34 PASS**.

### `netlify/functions/cc-extract.js` — ScaleDown Extract
Actions: `extract` / `presets` + `?selftest=1`.
- Presets: tax-bill / deed / HUD + custom fields (max 12). **One document per call: one photo (JPEG/PNG ≤3 MB) OR text ≤20,000 chars — never both, never more than one photo.** The document rides as `state` (the text itself, or the key `'doc'` of the one image asset in `assets`).
- Request: `POST /api/alpha/extractions` with `{model, state, assets?, fields: {name: {type: 'text', instructions}}}` — the DOCUMENTED PRIMARY path on OpenRouter. **Field types for Extract are ONLY `text` and `list` of `text`** (numbers/dates come back as the printed strings). Do NOT use the chat-completions `provider.options.scaledown.entities` variant — it was NOT verified verbatim on OpenRouter.
- Response: `answers` map — one `{type, value, confidence, source}` per field. A field the model cannot find comes back `value: null` and is reported in `missing`, never invented. `truncated: true` is passed through.
- **Confidence means "a match was found," NOT the chance the value is right** (cookbook warning) — check numbers against the photo.
- Regression: `cc-extract-regression.js` — **35/35 PASS**.

### `netlify/functions/cc-voice-tts.js` — ElevenLabs + HeyGen Voice Turbo fallback (EDITED)
- Fallback leg fires on ANY non-ok ElevenLabs answer (Dec 3 fix — was 401/402 only, but free-tier quota exhaustion answers 422 and 502d twice live with no fallback): OpenRouter `:free` slug, voice `bram` (default male-sounding; verify by ear in the walkthrough, swap if wrong), mp3. Response header `X-Voice-Provider: elevenlabs | heygen-voice-fallback`. Upstream ElevenLabs errors are now logged (status + body) and surfaced as a key-free `detail` on the 502 instead of being swallowed.
- **Longevity risk:** a Nov 3, 2026 screenshot showed a "going away Nov 30" banner on the `:free` page; the live page Dec 3 still serves it as Free. The probe's voice leg proves it alive or dead — fallback only, so a dead `:free` costs nothing.
- Regression: `cc-voice-tts-fallback-regression.js` — **17/17 PASS**.

## Edited support files

- `netlify/functions/cc-heygen-avatar.js` — job record now carries `kind: 'avatar'` (shared store with video jobs). Regression updated with kind assertion — 30/30 PASS.
- `netlify/functions/cc-model-router.js` — header comments ONLY (SWEEP section documenting all five jobs + NOT-wired list). No behavior change.
- `training.html` — clips list renamed "Clips" (kind labels, `durationSeconds` support, per-kind download/check routing via `VIDEO_API`); clip maker warns when the line came from the backup voice; NEW video-maker card (prompt, 5–30 s, 480p/1080p/2K, aspect, optional first frame, estimate, `pollVideoJob`).
- `dialer.html` — Transcribe / Show transcript / Summarize / Check deal per recording; `loadTranscripts()` merges scribe-list flags; over-4-min calls get a plain note, not a button.
- `photos-admin.html` — extract section in the gallery card (document-photo select + preset + results table); image-studio card (mode select with prefilled prompts for cleanup / after-repair / marketing / generate, reference from open session photo or upload, GENERATED badge on every image from the record's `generated` flag, past-images list). **Dec 3 fix:** `setStudioPrompt()` was called before the `var STUDIO_PROMPTS` assignment, throwing at load and leaving the Extract/Generate buttons unbound (Assess worked) — the prefill call now runs after the assignment, and the Extract guard reports on screen instead of dying silently.
- `ai-assistant.js` — "Watch Sam introduce himself" hook filters `kind === 'avatar'` (pre-kind clips default to avatar).

## Offline test results (Dec 3, ~4:20–4:45 AM)

All regression suites green, 229 checks total across the sweep set (44 video + 40 scribe + 34 image-studio + 35 extract + 17 voice-fallback + 30 avatar-kind + 29 decision). Regression is offline (mock fetch — no spend, no live proof of the API shapes).

## Live probe (NOT RUN YET — parent runs it, see the briefs)

- `~/workspace/heygen-dec2/probe-heygen.js` — Decision judge + Avatar clip (cap $1.00, expected ~$0.26). Brief: `probe-heygen-brief.md`.
- `~/workspace/heygen-dec2/probe-sweep.js` — the five new models (cap $2.00, expected ~$0.43–0.66). Brief: `probe-sweep-brief.md`.
- Combined expected spend: ~$0.69–0.92; combined cap: $3.00.
- **The two unverified shapes are the deploy gate:**
  - Avatar `audio_url` reference shape (high-confidence from a field report, not verbatim in OpenRouter's docs) — a 400 is recorded verbatim; fix from the real error.
  - Video `frame_images` shape (mirrors the documented `input_references` item shape; the docs' frame_images child attributes are collapsed) — the 1080p first-frame leg is the live proof; a 400 there does not fail the prompt-only leg.
- The 1080p Video 1 rate is UNPUBLISHED — the probe learns it; update `cc-heygen-video.js` RATES from the verbatim `usage.cost` before or right after the deploy.
- Voice `:free` $0 is proven by the key-usage delta (usage after minus usage before, less the other legs), because `/audio/speech` returns raw audio with no per-call usage object.

## Deploy set (ONE commit, ONE Netlify build — after the probe proves the shapes)

```
netlify/functions/cc-heygen-video.js      NEW
netlify/functions/cc-scribe.js            NEW
netlify/functions/cc-image-studio.js      NEW
netlify/functions/cc-extract.js           NEW
netlify/functions/cc-voice-tts.js         EDITED (fallback leg)
netlify/functions/cc-heygen-avatar.js     EDITED (kind field)
netlify/functions/cc-heygen-decision.js   NEW (HeyGen build — see HEYGEN-WIRING.md)
netlify/functions/cc-model-router.js      EDITED (header comments only)
training.html                             EDITED
dialer.html                               EDITED
photos-admin.html                         EDITED
ai-assistant.js                           EDITED
HEYGEN-WIRING.md                          NEW (doc, dashboard repo root)
SWEEP-WIRING.md                           NEW (this file, dashboard repo root)
cc-heygen-video-regression.js             NEW (test — deploy or keep local, see note)
cc-scribe-regression.js                   NEW
cc-image-studio-regression.js             NEW
cc-extract-regression.js                  NEW
cc-voice-tts-fallback-regression.js       NEW
cc-heygen-avatar-regression.js            EDITED (kind assertion)
cc-heygen-decision-regression.js          NEW
```

Regression suites live beside the functions in the working copy; deploy them with the set only if the repo's existing convention deploys them (check how the earlier suites were handled — `seller-photos-regression.js` and `openrouter-assist-regression.js` were already in the tree). No `netlify.toml` change, no `gate.ts` change, no new env var (`OPENROUTER_API_KEY` already in Netlify Production).

## Demo / walkthrough record

- Judge demo: Decision 1 Turbo on the SAMPLE photo `~/workspace/heygen-dec2/demo-photos/bungalow-cookley-1600.jpg` (Cookley Bungalow, CC BY-SA 2.0) — verbatim answers recorded in `probe-results.json` by the Decision probe. NOT a real seller photo — Troy's call Dec 3.
- Avatar clip: `~/workspace/heygen-dec2/demo-clip.mp4` (5.016 s, Sam's photo + stand-in narration audio; production uses ElevenLabs Roger).
- Video clips: `demo-video-480p.mp4` + `demo-video-1080p-firstframe.mp4` (sweep probe).
- Generated images: `demo-generated-kitchen.jpg` + `demo-generated-bungalow-cleanup.jpg` (sweep probe) — GENERATED, say so on screen.
- Fallback voice: `demo-fallback-voice.mp3` (sweep probe) — Sam's intro line as `bram`; verify by ear, swap the voice constant if it sounds wrong for Sam.
- Scribe transcript + Extract answers: verbatim in `probe-sweep-results.json`.
