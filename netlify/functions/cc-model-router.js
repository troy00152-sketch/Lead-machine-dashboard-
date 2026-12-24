// cc-model-router.js — ONE central model router for every AI job in the
// Command Center.
//
// Troy's order (Nov 28, 2026): every AI job uses the best model for that
// job, routed through the one OpenRouter key, with Grok direct + Gemini
// kept where they fit. This file is the single place that decides
// job -> model. No other function hardcodes a model for a job: the three
// Conversations assist functions (grok-assist, gemini-assist,
// openrouter-assist) all call router.complete() here, as do the three
// rewired assistants — dashboard-ai ('dashboard-assist'), bread-hl
// ('bread-hl') and coach-suggest ('coach-suggest', latency-first chain).
// Any future agent (e.g. the inbound agent) picks its model by calling
// complete('agent-default', ...) with a job name — no new wiring.
// Tool-loop jobs pass their OpenAI-shape tools through complete():
// they ride verbatim on OpenRouter/xAI and are converted to Gemini
// functionDeclarations on Google legs, and a tool call comes back as
// result.toolCalls in OpenAI shape. The seller bot (Sam/Amber) is NOT
// routed — it stays on OpenAI gpt-4.1 in bot/src/llm.js by design.
//
// HOW IT WORKS
// Each job has an ordered candidate chain, best first. complete() walks
// the chain until one answers:
//   - a candidate whose provider key is absent is skipped (never called);
//   - a PAID candidate is skipped fast while its provider is flagged
//     unfunded (in-memory flag, 10-minute TTL, set when that provider
//     answers with a billing error: HTTP 402, or 400/403 naming credits);
//   - any other failure (HTTP error, empty reply, timeout, Gemini 429
//     quota) moves to the next candidate — never an error dump.
//   - a transient HTTP failure (429 / 5xx) is retried ONCE on the
//     same candidate after a 1s pause, when the total budget still
//     holds a full attempt after the pause — a brief upstream spike
//     (Gemini 503 under load, Nov 28) must not demote the best
//     model. A TIMEOUT or network failure is never retried: a model
//     that hangs for its whole attempt will hang again, and the
//     retry would eat the budget the rest of the chain needs (Nov
//     28: flash hangs 15s+; retrying it starved lite and the LOI
//     went dead twice before answering). Billing failures (402)
//     and empty replies are never retried.
//   - Google legs run on a 6s per-attempt cap (candidate
//     attemptTimeoutMs): flash either 503s fast or hangs
//     indefinitely, lite answers in ~1s — a hanging flash must not
//     eat the 15s default attempt and leave the chain no time.
//   - complete() reports per-candidate attempts (model + HTTP
//     status + error) on failure, so a live failure can be
//     diagnosed from the response instead of guessed at.
//   - reasoning models are capped at effort 'low' on OpenRouter, and
//     Google attempts get a 2048-token floor: max_tokens /
//     maxOutputTokens counts internal thinking tokens, and a default
//     high/medium effort can burn a small budget on thinking and
//     return a cut-off or empty visible answer (the Nov 28 LOI
//     truncation). Gemma entries carry no reasoning flag — they are
//     not reasoning models.
// So the moment Troy funds OpenRouter credits, the paid primaries start
// answering with zero code change; while the balance is $0 the best
// FREE model answers instead. Nothing here ever buys credits and nothing
// here ever prices a deal.
//
// MODEL IDs — every one verified in the live OpenRouter catalogue on
// Dec 1, 2026 (free roster re-crawled Dec 1; the Nov 28 catalogue
// stands where unchanged). Deliberately NOT routed: x-ai/grok-4.1-fast:free, x-ai/grok-4-fast, x-ai/grok-code-fast-1
// (listed but no provider has served them since Jul 6, 2026),
// x-ai/grok-4.7 (reasoning is mandatory with default effort high — the
// class of model that timed out past 25s on Nov 18; also $2/$6 paid),
// openai/gpt-4.1 (the seller bot's brain — never routed, never touched).
//
// FREE ROSTER (Dec 2, 2026 — verified live against the OpenRouter
// models catalogue: 468 models listed, 13 at $0 prompt + $0
// completion, 11 of them usable chat models — the other two are
// Google Lyria music models. The website's "700+" counts endpoints
// and variants beyond the API listing; routing uses the API list):
// only ~11 :free chat models are $0-usable on the key. There are NO
// DeepSeek, Llama or Qwen :free variants any more (all gone from the
// Dec 2026 free lists), and gemini-2.0-flash-exp:free /
// llama-3.3-70b:free were already gone Nov 28. Rate limit: 20
// req/min, 50 req/day PER :free model (rises to 1,000/day only after
// a $10 lifetime purchase) — so primaries are SPREAD across
// different models per job; one model first everywhere would
// exhaust its 50/day cap by mid-morning. Free-model caveat: some
// free endpoints may use prompts for training (noted for
// NVIDIA/LFM) — seller threads already flow to free Gemma today, so
// this is a standing caveat, not a new exposure.
// particle-ai/particle-1:free DELISTED Dec 2, 2026 (verified live —
// the catalogue now carries only paid particle-ai/particle-1,
// $0.07/1M in, $0.50/1M out; the :free legs were removed from the
// three chains that carried them rather than routing a paid leg
// mid-chain on a $0 balance).
//
// META MUSE (Dec 2, 2026 — Troy: "get the Muse API key from inside
// OpenRouter and hook it into the Command Center so the Command
// Center uses the Meta Muse key"). What is actually there: there is
// NO separate Muse provider key — the Muse family lives in the
// OpenRouter catalogue as ordinary model IDs under meta/ (Ember,
// Spark 1.1–1.3, Spark Open, Wonder, Glimmer 30B), and the ONE
// existing OpenRouter key (ends 59ec) already reaches them all. The
// "Muse key" IS the OpenRouter key; the wiring is the model ID.
// meta/muse-spark-1.3 leads the five deepread-first chains (the
// careful jobs). There is NO free Muse — every meta/muse-* model is
// paid, so Muse is a paid primary: asleep on the $0 balance, and the
// existing 402 → free-fallback + 10-min unfunded flag covers it
// exactly like Claude/Grok.
// CHEAP LEGS (Dec 2, 2026 evening — Troy-approved, probe-verified):
// one tiny summarize call each, same thread, $0.0044 total —
// contributor $0.000173/call (answer near-identical to the Spark 1.3
// baseline, ~22x cheaper), Ember $0.000357, Haiku 5.5 $0.000073
// (fastest, 1.2s, best 'Next move'). No model invented facts, none
// failed format. The contributor is Meta-only, so it was BLOCKED by
// the account's 'Paid model training' guardrail until Troy approved
// relaxing it permanently Dec 2 ('the cheap muse actually run comps
// and it pull good comps') — seller threads sent to Meta models may
// be used by Meta for training; that is the accepted trade. The
// probe verified SUMMARIZE quality only, not tool-call correctness
// for the contributor on the tool loops — a failed tool attempt
// falls through to full Spark 1.3 in the same chain, so the worst
// case is one wasted cheap attempt. Promotion rule, per Troy: the
// contributor leads the HIGH-VOLUME jobs (agent-default,
// dashboard-assist, bread-hl); the two CAREFUL jobs
// (thread-summarize, deal-check) keep full Spark 1.3 first with
// the contributor second, because the probe was one tiny test.
// HEYGEN (Dec 3, 2026 — Troy: wire the talking avatar + the photo
// judge). The catalogue DOES carry HeyGen (9 models, found Dec 2
// evening after the earlier "no model ID" note below was written).
// Neither HeyGen job is a chat completion, so neither goes through
// complete() — each has its own function following this file's
// pattern (key from OPENROUTER_API_KEY only, 402 -> no_credit,
// 503 not_configured, lm_auth cookie on the endpoint):
//   heygen/heygen-avatar-6-turbo — cc-heygen-avatar.js. Photo +
//     audio -> lip-synced talking-head video via POST
//     /api/v1/videos (async: submit returns a polling_url, the
//     function polls it to completed). 1080p $0.05/s, 2K $0.0875/s.
//     Audio length = video length; submit capped at 60 s ($3.00).
//   heygen/heygen-decision-1-turbo — cc-heygen-decision.js. Seller
//     photos -> condition verdict via POST /api/alpha/decisions
//     (synchronous, typed noul/choice/score answers + probabilities,
//     NO free-form text). $0.09 per 1M INPUT tokens, $0 output — a
//     single photo + 5 questions costs a fraction of a cent, NOT
//     $0.09 per decision. Exact charge rides in usage.cost.
// SWEEP (Dec 3, 2026 — Troy: "Just add to the command center all
// the ones that you think we need"). Five more jobs, same pattern —
// none is a chat completion, so none goes through complete(); each
// has its own function, key from OPENROUTER_API_KEY only, 402 ->
// no_credit, 503 not_configured, lm_auth cookie on the endpoint:
//   heygen/heygen-video-1 — cc-heygen-video.js. Prompt (and an
//     optional first-frame image) -> short business/training clip
//     via POST /api/v1/videos (async, same polling as the avatar).
//     NOT an avatar: no lip-sync/script step, the prompt drives the
//     scene and the audio is synthesized. 480p $0.02/s (cheapest
//     video in the catalogue), 2K $0.075/s; 1080p rate UNPUBLISHED
//     (the probe learns it); clips 5-30 s. Never send frame_images
//     + input_references together (400) — this function sends a
//     first frame only, never both.
//   elevenlabs/scribe-v2 — cc-scribe.js. Call recordings ->
//     transcript via POST /api/v1/audio/transcriptions (JSON
//     base64 audio, synchronous). $0.000061/audio second
//     ($0.00366/min — a 4-min call ~$0.015). One-pass cap 240 s:
//     a Netlify sync function must answer in 26 s and Scribe runs
//     ~10.7x real-time. Transcripts feed thread-summarize /
//     deal-check through complete() (same prompts as
//     openrouter-assist.js, "call transcript" for "thread").
//   google/gemini-2.5-flash-image (Nano Banana) —
//     cc-image-studio.js. Prompt + up to 3 reference images ->
//     generated image via chat completions with modalities
//     ["image","text"] (synchronous, image back inline as a data
//     URL). ~$0.039/image. DEPRECATED by Google, shutdown Mar 15,
//     2027 — still live today; migrate to Nano Banana 2 Lite only
//     after verifying it on OpenRouter. HARD
//     RULE: generated images live ONLY in the 'generated-images'
//     store, never among real seller photos, and every record
//     carries generated: true — the page badges them GENERATED.
//   scaledown/extract — cc-extract.js. Document/photo + a plain-
//     English field list -> extracted values via POST
//     /api/alpha/extractions (fields map name -> {type, instructions};
//     answers carry value + confidence + source; one document per
//     call, photo OR text). $0.04/M input, $0 output. Presets: tax
//     bill, deed, HUD.
//   heygen/heygen-voice-1-turbo:free — fallback voice leg ONLY,
//     inside cc-voice-tts.js (not a primary, never selected by the
//     page). ElevenLabs 401/402 (free tier out) -> OpenRouter
//     POST /api/v1/audio/speech, voice 'bram', mp3, $0. PRICE
//     CORRECTION: the free variant is the :free slug — the bare
//     heygen/heygen-voice-1-turbo bills $4/M characters.
//     Longevity risk: a Nov 3, 2026 screenshot showed a "going away
//     Nov 30" banner on the :free page; the live page Dec 3 still
//     serves it as Free — the probe's voice leg proves it alive or
//     dead. Fallback only, so a dead :free costs nothing.
// NOT wired (Troy, Dec 2): embeddings (needs a vector store),
// Lyria music, Avatar 6 non-turbo, Decision 1 non-turbo.
// Muse reasoning note (Dec 2):
// Muse entries carry reasoning:'low' like Claude. If OpenRouter
// rejects 'low' for Muse it fails fast (400) and the chain walks on
// to Claude; the attempt is visible in attempts[]. A live probe (one
// tiny summarize call post-deploy, via the openrouter-assist
// self-test pattern — a 402 on the $0 balance proves the key, the
// model ID and the routing without spending) confirms which
// behavior it has.
//
// PRICES (live catalogue, Dec 2, 2026, per 1M tokens in/out):
//   meta/muse-spark-1.3                  $1.25 / $4.25, 1M ctx (PAID — asleep on $0; leads the 5 deepread chains)
//   meta/muse-spark-1.3-contributor      $0.10 / $0.20, 1M ctx (PAID — cheap Muse, leads the 3 high-volume chains, 2nd on the 2 careful jobs)
//   meta/muse-ember                      $0.10 / $0.50, 1M ctx (PAID — cheapest Muse tool-caller, in the 2 tool-loop chains after the Grok legs)
//   anthropic/claude-haiku-5.5           $0.10 / $0.50, 1M ctx (PAID — cheap Claude, after Sonnet in every Sonnet chain + the fast-draft backstop)
//   meta/muse-wonder                     $4 / $20, 1M ctx (PAID — priciest Muse, not routed)
//   anthropic/claude-sonnet-5.5            $2 / $10,  1M ctx (PAID — asleep on $0)
//   x-ai/grok-4.20                         $1.25 / $2.50, 2M ctx (PAID — asleep on $0)
//   baidu/ernie-5.5-flash-preview:free     $0, 1M ctx
//   nvidia/nemotron-3-ultra-550b-a55b:free $0, 1M ctx (reasoning)
//   nvidia/nemotron-3.5-super-vl:free     $0, 1M ctx (tool-call best)
//   nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free $0, 256K ctx (reasoning)
//   google/gemma-4-31b-it:free             $0, 262K ctx
//   google/gemma-4-26b-a4b-it:free         $0, 262K ctx
//   particle-ai/particle-1:free            DELISTED Dec 2, 2026 (paid particle-ai/particle-1 remains, $0.07/$0.50 — not routed)
//   scaledown/toolcall:free                $0, 1M ctx (tool-call specialist)
//   openrouter/free                        $0 (router picks a servable free model)
//   NOT routed: nvidia/nemotron-3.5-lightning:free ($0, 1M ctx) — the
//     fastest free model, but a reasoning model: 0/7 JSON answers at a
//     400-token cap in the Nov benchmark, and coach-suggest runs
//     maxTokens 300 — it cannot answer inside that budget. Do not
//     promote it until a job runs maxTokens >= 1500.
//   NOT routed: recursive/flint-v1.0:free (8/20 answered in Nov
//     benchmark — fallback-only at best, skipped),
//     liquid/lfm-3-1.7b:free (5/20 answered, too unreliable).
//   ERNIE reasoning note (Dec 1): ERNIE entries carry reasoning:'low'
//     like every other reasoning free model here. OpenRouter's ERNIE
//     page lists reasoning as mandatory with only 'high' shown — if
//     'low' is rejected it fails fast (400) and the chain walks on;
//     the attempt is visible in attempts[]. A live probe (one tiny
//     summarize call post-deploy, via openrouter-assist self-test
//     pattern) confirms which behavior it has.
// Direct (not OpenRouter): grok-4.20-0309-non-reasoning via xAI
//   ($1.25/$2.50, billed from the $5 prepaid xAI credits) and
//   gemini-3.5-flash via Google (free tier, quota-limited), with
//   gemini-3.5-flash-lite right behind it in every chain — flash
//   returns 503 "high demand" under load (Nov 28), lite answers.
'use strict';

const OPENROUTER_URL = 'https://openrouter.ai/api/v1/chat/completions';
const XAI_URL = 'https://api.x.ai/v1/chat/completions';
const GOOGLE_URL_BASE = 'https://generativelanguage.googleapis.com/v1beta/models/';

// engine: which Conversations box / engine family the candidate belongs
// to. complete() can pin an engine (a box asks for its own engine first)
// and falls back across engines after that.
// provider: 'openrouter' | 'xai' | 'google'.
// paid: true = needs prepaid credits on that provider.
// attemptTimeoutMs: a candidate may cap its own attempt shorter than
// the 15s default. Google legs run on a 6s cap: flash either 503s fast
// or hangs indefinitely (live Nov 28: 60s+ with no answer), lite
// answers in ~1s — a hanging flash must not eat the default attempt
// and starve the rest of the chain.
const GOOGLE_ATTEMPT_TIMEOUT_MS = 6000;
const ROUTES = {
  // Long seller thread, faithful extraction. Best reader first
  // (Muse Spark 1.3, 1M ctx — Dec 2, 2026, Troy: the Command Center
  // uses Muse; careful job, so full Spark stays first and the cheap
  // contributor sits second), then Claude + cheap Haiku, then
  // fastest funded (Grok direct), then
  // the best free long-context reader (ERNIE 5.5 Flash, 1M ctx — Dec 1
  // free roster), then the 1M-ctx free model, then the best free dense
  // reader (Gemma 4 31B), then the free router, then Gemini direct —
  // flash first, flash-lite right behind it (flash 503s under load;
  // lite answers).
  'thread-summarize': [
    { engine: 'deepread', provider: 'openrouter', model: 'meta/muse-spark-1.3', paid: true, reasoning: 'low' },
    { engine: 'deepread', provider: 'openrouter', model: 'meta/muse-spark-1.3-contributor', paid: true, reasoning: 'low' },
    { engine: 'deepread', provider: 'openrouter', model: 'anthropic/claude-sonnet-5.5', paid: true, reasoning: 'low' },
    { engine: 'deepread', provider: 'openrouter', model: 'anthropic/claude-haiku-5.5', paid: true, reasoning: 'low' },
    { engine: 'grok', provider: 'xai', model: 'grok-4.20-0309-non-reasoning', paid: false },
    { engine: 'deepread', provider: 'openrouter', model: 'baidu/ernie-5.5-flash-preview:free', paid: false, reasoning: 'low' },
    { engine: 'deepread', provider: 'openrouter', model: 'google/gemma-4-31b-it:free', paid: false },
    { engine: 'deepread', provider: 'openrouter', model: 'openrouter/free', paid: false, reasoning: 'low' },
    { engine: 'gemini', provider: 'google', model: 'gemini-3.5-flash', paid: false, attemptTimeoutMs: GOOGLE_ATTEMPT_TIMEOUT_MS },
    { engine: 'gemini', provider: 'google', model: 'gemini-3.5-flash-lite', paid: false, attemptTimeoutMs: GOOGLE_ATTEMPT_TIMEOUT_MS },
  ],
  // Short seller follow-up text. Fastest funded first (Grok direct
  // answers in seconds, non-reasoning on purpose), then the same model
  // through the key, then the best small free model.
  'draft-followup': [
    { engine: 'grok', provider: 'xai', model: 'grok-4.20-0309-non-reasoning', paid: false },
    { engine: 'deepread', provider: 'openrouter', model: 'x-ai/grok-4.20', paid: true, reasoning: 'low' },
    { engine: 'deepread', provider: 'openrouter', model: 'anthropic/claude-haiku-5.5', paid: true, reasoning: 'low' },
    { engine: 'deepread', provider: 'openrouter', model: 'google/gemma-4-26b-a4b-it:free', paid: false },
    { engine: 'deepread', provider: 'openrouter', model: 'nvidia/nemotron-3.5-super-vl:free', paid: false },
    { engine: 'deepread', provider: 'openrouter', model: 'openrouter/free', paid: false, reasoning: 'low' },
    { engine: 'gemini', provider: 'google', model: 'gemini-3.5-flash', paid: false, attemptTimeoutMs: GOOGLE_ATTEMPT_TIMEOUT_MS },
    { engine: 'gemini', provider: 'google', model: 'gemini-3.5-flash-lite', paid: false, attemptTimeoutMs: GOOGLE_ATTEMPT_TIMEOUT_MS },
  ],
  // Second-eyes deal check — FLAGS ONLY, never prices. Best careful
  // reader first (Muse Spark 1.3 — Dec 2, 2026, Troy: the Command
  // Center uses Muse; careful job, so full Spark stays first and the
  // cheap contributor sits second), then Claude + cheap Haiku, then
  // the strongest free reasoner
  // (effort low, so it stays inside the 25s function envelope), then
  // the best free reader.
  'deal-check': [
    { engine: 'deepread', provider: 'openrouter', model: 'meta/muse-spark-1.3', paid: true, reasoning: 'low' },
    { engine: 'deepread', provider: 'openrouter', model: 'meta/muse-spark-1.3-contributor', paid: true, reasoning: 'low' },
    { engine: 'deepread', provider: 'openrouter', model: 'anthropic/claude-sonnet-5.5', paid: true, reasoning: 'low' },
    { engine: 'deepread', provider: 'openrouter', model: 'anthropic/claude-haiku-5.5', paid: true, reasoning: 'low' },
    { engine: 'deepread', provider: 'openrouter', model: 'nvidia/nemotron-3-ultra-550b-a55b:free', paid: false, reasoning: 'low' },
    { engine: 'deepread', provider: 'openrouter', model: 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free', paid: false, reasoning: 'low' },
    { engine: 'deepread', provider: 'openrouter', model: 'google/gemma-4-31b-it:free', paid: false },
    { engine: 'deepread', provider: 'openrouter', model: 'openrouter/free', paid: false, reasoning: 'low' },
    { engine: 'gemini', provider: 'google', model: 'gemini-3.5-flash', paid: false, attemptTimeoutMs: GOOGLE_ATTEMPT_TIMEOUT_MS },
    { engine: 'gemini', provider: 'google', model: 'gemini-3.5-flash-lite', paid: false, attemptTimeoutMs: GOOGLE_ATTEMPT_TIMEOUT_MS },
  ],
  // LOI draft — ONE engine: Gemini. Gemini drafts the contract
  // language; the OpenRouter free candidates below are resilience only,
  // so the button never goes dead if Gemini's free tier is quota-hit.
  // They are not a second LOI engine. Flash first, flash-lite right
  // behind it (flash 503s under load; lite answers).
  'loi-draft': [
    { engine: 'gemini', provider: 'google', model: 'gemini-3.5-flash', paid: false, attemptTimeoutMs: GOOGLE_ATTEMPT_TIMEOUT_MS },
    { engine: 'gemini', provider: 'google', model: 'gemini-3.5-flash-lite', paid: false, attemptTimeoutMs: GOOGLE_ATTEMPT_TIMEOUT_MS },
    { engine: 'deepread', provider: 'openrouter', model: 'google/gemma-4-31b-it:free', paid: false },
    { engine: 'deepread', provider: 'openrouter', model: 'baidu/ernie-5.5-flash-preview:free', paid: false, reasoning: 'low' },
    { engine: 'deepread', provider: 'openrouter', model: 'openrouter/free', paid: false, reasoning: 'low' },
  ],
  // Gemini comps second reader (Dec 11, 2026 — Troy: build Gemini
  // with the tighter handoff, ARV very close). This chain is the
  // FED-SALES racer — runs in PARALLEL with Pro grounding in
  // gemini-comps.js (Dec 11 10:04 PM ET sequential timeouts).
  // Flash gets a generous 15s cap, lite behind it. Earlier:
  // Dec 11 9:45 PM ET live failure was Pro first with a
  // 12s cap inside an 11s budget eating the whole fallback, so
  // flash/lite never ran and the panel went blank. Flash fed-sales
  // tested ~5% close on 825 18th Pl SW; lite answers in ~1s; Pro
  // last. Free OpenRouter readers are resilience only.
  'gemini-comps': [
    { engine: 'gemini', provider: 'google', model: 'gemini-3.5-flash', paid: false, attemptTimeoutMs: 15000 },
    { engine: 'gemini', provider: 'google', model: 'gemini-3.5-flash-lite', paid: false, attemptTimeoutMs: 6000 },
    { engine: 'gemini', provider: 'google', model: 'gemini-pro-latest', paid: false, attemptTimeoutMs: 8000 },
    { engine: 'deepread', provider: 'openrouter', model: 'google/gemma-4-31b-it:free', paid: false },
    { engine: 'deepread', provider: 'openrouter', model: 'baidu/ernie-5.5-flash-preview:free', paid: false, reasoning: 'low' },
    { engine: 'deepread', provider: 'openrouter', model: 'openrouter/free', paid: false, reasoning: 'low' },
  ],
  // Default chain for future agent work (e.g. the inbound agent):
  // cheapest Muse first (contributor — high-volume job, Dec 2 probe),
  // full Spark 1.3 second, Claude + cheap Haiku, fast funded, best free
  // all-rounder (ERNIE, 1M ctx + tools + structured outputs) third.
  'agent-default': [
    { engine: 'deepread', provider: 'openrouter', model: 'meta/muse-spark-1.3-contributor', paid: true, reasoning: 'low' },
    { engine: 'deepread', provider: 'openrouter', model: 'meta/muse-spark-1.3', paid: true, reasoning: 'low' },
    { engine: 'deepread', provider: 'openrouter', model: 'anthropic/claude-sonnet-5.5', paid: true, reasoning: 'low' },
    { engine: 'deepread', provider: 'openrouter', model: 'anthropic/claude-haiku-5.5', paid: true, reasoning: 'low' },
    // Grok leg via OpenRouter FIRST (Troy Dec 24 2026: xAI direct team
    // balance empty, $20 minimum refused, OpenRouter has credits).
    // Exact grok-4.20-0309-non-reasoning is xAI-direct only — NOT sold
    // on OpenRouter. Closest OpenRouter model is x-ai/grok-4.20 (same
    // $1.25/$2.50, reasoning optional -> effort low), verified Dec 24
    // 2026 catalogue. Engine stays 'grok' so AI Network onlyEngine
    // identity lock passes honestly as Grok via OpenRouter; xAI direct
    // remains second if Troy ever funds it / OpenRouter runs dry.
    { engine: 'grok', provider: 'openrouter', model: 'x-ai/grok-4.20', paid: true, reasoning: 'low' },
    { engine: 'grok', provider: 'xai', model: 'grok-4.20-0309-non-reasoning', paid: false },
    { engine: 'deepread', provider: 'openrouter', model: 'baidu/ernie-5.5-flash-preview:free', paid: false, reasoning: 'low' },
    { engine: 'deepread', provider: 'openrouter', model: 'nvidia/nemotron-3.5-super-vl:free', paid: false },
    { engine: 'deepread', provider: 'openrouter', model: 'google/gemma-4-31b-it:free', paid: false },
    { engine: 'deepread', provider: 'openrouter', model: 'openrouter/free', paid: false, reasoning: 'low' },
    { engine: 'gemini', provider: 'google', model: 'gemini-3.5-flash', paid: false, attemptTimeoutMs: GOOGLE_ATTEMPT_TIMEOUT_MS },
    { engine: 'gemini', provider: 'google', model: 'gemini-3.5-flash-lite', paid: false, attemptTimeoutMs: GOOGLE_ATTEMPT_TIMEOUT_MS },
  ],
  // Dashboard AI assistant (dashboard-ai.js): general deal Q&A, text
  // drafts, buyer matching, and Troy's canonical offer math — MAO/LAO
  // from an ARV Troy gave or verified PR comps the code averaged
  // (never an invented ARV; see dashboard-ai.js hard rules 1-2, 10-11).
  // FLAG (Nov 28 audit): this is the ONE pre-existing Troy-approved
  // pricing path (Nov 2) — the router itself never prices anything,
  // and 'deal-check' stays FLAGS ONLY. No NEW pricing job was created
  // here. Cheapest Muse first (contributor — high-volume job, Dec 2
  // probe), then full Spark 1.3, Claude + cheap Haiku, then Grok,
  // then cheap Ember, then the
  // best free tool-callers (Super VL 7/7 correct calls in the Nov
  // benchmark, then ERNIE, then the toolcall specialist) — the chain
  // is a tool loop, so every leg must be able to call functions (the
  // router converts OpenAI tool defs to Gemini functionDeclarations
  // on Google legs).
  'dashboard-assist': [
    { engine: 'deepread', provider: 'openrouter', model: 'meta/muse-spark-1.3-contributor', paid: true, reasoning: 'low' },
    { engine: 'deepread', provider: 'openrouter', model: 'meta/muse-spark-1.3', paid: true, reasoning: 'low' },
    { engine: 'deepread', provider: 'openrouter', model: 'anthropic/claude-sonnet-5.5', paid: true, reasoning: 'low' },
    { engine: 'deepread', provider: 'openrouter', model: 'anthropic/claude-haiku-5.5', paid: true, reasoning: 'low' },
    { engine: 'grok', provider: 'xai', model: 'grok-4.20-0309-non-reasoning', paid: false },
    { engine: 'deepread', provider: 'openrouter', model: 'x-ai/grok-4.20', paid: true, reasoning: 'low' },
    { engine: 'deepread', provider: 'openrouter', model: 'meta/muse-ember', paid: true, reasoning: 'low' },
    { engine: 'deepread', provider: 'openrouter', model: 'nvidia/nemotron-3.5-super-vl:free', paid: false },
    { engine: 'deepread', provider: 'openrouter', model: 'baidu/ernie-5.5-flash-preview:free', paid: false, reasoning: 'low' },
    { engine: 'deepread', provider: 'openrouter', model: 'scaledown/toolcall:free', paid: false },
    { engine: 'deepread', provider: 'openrouter', model: 'google/gemma-4-31b-it:free', paid: false },
    { engine: 'deepread', provider: 'openrouter', model: 'openrouter/free', paid: false, reasoning: 'low' },
    { engine: 'gemini', provider: 'google', model: 'gemini-3.5-flash', paid: false, attemptTimeoutMs: GOOGLE_ATTEMPT_TIMEOUT_MS },
    { engine: 'gemini', provider: 'google', model: 'gemini-3.5-flash-lite', paid: false, attemptTimeoutMs: GOOGLE_ATTEMPT_TIMEOUT_MS },
  ],
  // Bread AI in HighLevel (bread-hl.js): CRM chat with HL tools
  // (look up / tag / note / opportunity / contract-prep, SMS draft
  // only until Troy confirms). Cheapest Muse first (contributor —
  // high-volume job, Dec 2 probe), then full Spark 1.3, Claude +
  // cheap Haiku, then Grok, then cheap Ember, then the best free
  // tool-callers — ERNIE first
  // here so the two tool loops don't share one 50/day cap
  // (dashboard-assist leads with Super VL), then Super VL, then the
  // toolcall specialist. It never prices a deal: monetaryValue on an
  // opportunity comes from Troy, never computed.
  'bread-hl': [
    { engine: 'deepread', provider: 'openrouter', model: 'meta/muse-spark-1.3-contributor', paid: true, reasoning: 'low' },
    { engine: 'deepread', provider: 'openrouter', model: 'meta/muse-spark-1.3', paid: true, reasoning: 'low' },
    { engine: 'deepread', provider: 'openrouter', model: 'anthropic/claude-sonnet-5.5', paid: true, reasoning: 'low' },
    { engine: 'deepread', provider: 'openrouter', model: 'anthropic/claude-haiku-5.5', paid: true, reasoning: 'low' },
    { engine: 'grok', provider: 'xai', model: 'grok-4.20-0309-non-reasoning', paid: false },
    { engine: 'deepread', provider: 'openrouter', model: 'x-ai/grok-4.20', paid: true, reasoning: 'low' },
    { engine: 'deepread', provider: 'openrouter', model: 'meta/muse-ember', paid: true, reasoning: 'low' },
    { engine: 'deepread', provider: 'openrouter', model: 'baidu/ernie-5.5-flash-preview:free', paid: false, reasoning: 'low' },
    { engine: 'deepread', provider: 'openrouter', model: 'nvidia/nemotron-3.5-super-vl:free', paid: false },
    { engine: 'deepread', provider: 'openrouter', model: 'scaledown/toolcall:free', paid: false },
    { engine: 'deepread', provider: 'openrouter', model: 'google/gemma-4-31b-it:free', paid: false },
    { engine: 'deepread', provider: 'openrouter', model: 'openrouter/free', paid: false, reasoning: 'low' },
    { engine: 'gemini', provider: 'google', model: 'gemini-3.5-flash', paid: false, attemptTimeoutMs: GOOGLE_ATTEMPT_TIMEOUT_MS },
    { engine: 'gemini', provider: 'google', model: 'gemini-3.5-flash-lite', paid: false, attemptTimeoutMs: GOOGLE_ATTEMPT_TIMEOUT_MS },
  ],
  // Live Call Coach (coach-suggest.js): spoken replies mid-call, so
  // LATENCY beats depth — fastest funded first (Grok direct,
  // non-reasoning, answers in seconds), then the fastest free legs
  // (Gemini flash, then flash-lite at ~1s), then the best small free
  // model. Paid top-of-the-line sits LAST as a backstop only: a live
  // coach that waits on Claude has already missed the moment — cheap
  // Haiku 5.5 sits after Sonnet as the final backstop (Dec 2). It
  // never prices: the client prompt says "never quote a figure" and
  // the client-side guard drops any $ figure (no MAO known = any $
  // fails closed). The caller passes timeoutMs 10000 — the chain
  // walks on the same budget, it never overruns the call.
  // Lightning NOT routed here (Dec 1): fastest free model, but a
  // reasoning model — 0/7 JSON answers at a 400-token cap in the Nov
  // benchmark, and this job runs maxTokens 300. It cannot answer
  // inside that budget; Gemma-26B (non-reasoning, JSON-safe) stays
  // the free leg.
  'coach-suggest': [
    { engine: 'grok', provider: 'xai', model: 'grok-4.20-0309-non-reasoning', paid: false },
    { engine: 'gemini', provider: 'google', model: 'gemini-3.5-flash', paid: false, attemptTimeoutMs: GOOGLE_ATTEMPT_TIMEOUT_MS },
    { engine: 'gemini', provider: 'google', model: 'gemini-3.5-flash-lite', paid: false, attemptTimeoutMs: GOOGLE_ATTEMPT_TIMEOUT_MS },
    { engine: 'deepread', provider: 'openrouter', model: 'google/gemma-4-26b-a4b-it:free', paid: false },
    { engine: 'deepread', provider: 'openrouter', model: 'openrouter/free', paid: false, reasoning: 'low' },
    { engine: 'deepread', provider: 'openrouter', model: 'x-ai/grok-4.20', paid: true, reasoning: 'low' },
    { engine: 'deepread', provider: 'openrouter', model: 'anthropic/claude-sonnet-5.5', paid: true, reasoning: 'low' },
    { engine: 'deepread', provider: 'openrouter', model: 'anthropic/claude-haiku-5.5', paid: true, reasoning: 'low' },
  ],
};

const JOBS = Object.keys(ROUTES);
const DEFAULT_TIMEOUT_MS = 25000;
const ATTEMPT_TIMEOUT_MS = 15000;
const UNFUNDED_TTL_MS = 10 * 60 * 1000; // 10 minutes
const RETRY_DELAY_MS = 1000; // pause before one retry of a transient failure
const GOOGLE_MIN_TOKENS = 2048; // Google maxOutputTokens floor: thinking
// tokens count against it, so a small budget can starve the visible
// answer on a reasoning model (Gemini 3.5 Flash reasoning is mandatory).

// Provider key env vars. A provider with no key is skipped, never called.
const PROVIDER_KEYS = {
  openrouter: 'OPENROUTER_API_KEY',
  xai: 'XAI_API_KEY',
  google: 'GEMINI_API_KEY',
};

// In-memory "this provider has no prepaid credit" flags, set when a
// provider answers with a billing error. Warm containers honor them;
// a cold start re-probes once, which is the correct self-healing
// behavior when Troy funds the account.
const unfundedUntil = { openrouter: 0, xai: 0 };

function resetFundingCache() {
  unfundedUntil.openrouter = 0;
  unfundedUntil.xai = 0;
}

// A billing error is a 402, or a 400/403 whose message names credits.
function isBillingError(httpStatus, bodyText) {
  if (httpStatus === 402) return true;
  if ((httpStatus === 400 || httpStatus === 403) && /credit|billing|balance/i.test(bodyText || '')) return true;
  // Google prepayment depletion can arrive as 429 RESOURCE_EXHAUSTED
  // naming depleted credits — that is billing, not transient quota:
  // never retry it, never label it a generic error.
  if (httpStatus === 429 && /credit|prepay|billing|balance/i.test(bodyText || '')) return true;
  return false;
}

// Provider error detail, sanitized + truncated, so a no_credit leg
// names the provider's exact reason (team balance vs key ACL vs
// model access) instead of a generic label. Never includes the key.
function providerErrorDetail(raw) {
  let detail = '';
  try {
    const d = JSON.parse(raw || '');
    const e = (d && d.error) || {};
    detail = String(e.message || e.code || (typeof e === 'string' ? e : '') || '').slice(0, 220);
  } catch (err) { detail = String(raw || '').slice(0, 220); }
  return detail.replace(/sk-[A-Za-z0-9_-]+/g, '[redacted]').replace(/\s+/g, ' ').trim();
}

function keyFor(provider) {
  // Strip wrapping quotes: a Netlify env value pasted as "key" must
  // not silently become a different (invalid) credential.
  return String(process.env[PROVIDER_KEYS[provider]] || '').trim()
    .replace(/^[\"']|[\"']$/g, '').trim();
}

function isUnfunded(provider) {
  return Date.now() < (unfundedUntil[provider] || 0);
}

function markUnfunded(provider) {
  if (unfundedUntil[provider] !== undefined) {
    unfundedUntil[provider] = Date.now() + UNFUNDED_TTL_MS;
  }
}

// Ordered chain for a job. When an engine is pinned (a Conversations
// box asking for its own engine), that engine's candidates move to the
// front in their original relative order; the rest follow — but only
// the FREE ones. A pinned box never silently spends another engine's
// paid model: the Gemini box's fallback is Gemma / the free router,
// never paid Claude (Nov 28: Gemini's self-test was served by Claude
// while Gemini was 503). The pinned engine's own paid primary stays
// (e.g. Deep Read's Claude) — that is the box's own model, not a
// cross-engine spend.
function routeFor(job, engine, onlyEngine) {
  const chain = (ROUTES[job] || []).slice();
  if (!engine) return chain;
  const pinned = chain.filter((c) => c.engine === engine);
  // onlyEngine (AI Network identity lock): a leg labeled Grok/Gemini/
  // Deep Read must be answered by that engine or fail honestly — never
  // by another engine's free fallback wearing its name (Dec 24 2026:
  // Nemotron answered under the Grok label).
  if (onlyEngine) return pinned;
  const rest = chain.filter((c) => c.engine !== engine && !c.paid);
  return pinned.concat(rest);
}

function splitMessages(messages) {
  const system = [];
  const user = [];
  (messages || []).forEach((m) => {
    if (!m || typeof m.content !== 'string') return;
    if (m.role === 'system') system.push(m.content);
    else user.push(m.content);
  });
  return { system: system.join('\n'), user: user.join('\n') };
}

async function fetchWithTimeout(url, opts, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, Object.assign({}, opts, { signal: controller.signal }));
  } finally {
    clearTimeout(timer);
  }
}

// Pull the reply text out of an OpenAI-shape or Google-shape response.
// Returns '' when there is no text to pull (empty reply, not a crash).
function extractText(data) {
  return extractMessage(data).content;
}

// Pull the full reply out of an OpenAI-shape or Google-shape response:
// { content, toolCalls }. A tool call arrives as an OpenAI-shape
// tool_calls entry either way — on Google legs the router converts the
// Gemini functionCall part back into that shape, so tool-loop callers
// (dashboard-ai, bread-hl) read one format from every provider.
// Returns { content: '', toolCalls: [] } when there is nothing to pull.
function extractMessage(data) {
  if (!data || typeof data !== 'object') return { content: '', toolCalls: [] };
  const parts = data.candidates && data.candidates[0] &&
    data.candidates[0].content && data.candidates[0].content.parts;
  if (Array.isArray(parts)) {
    const content = parts.map((p) => (p && p.text) || '').join('').trim();
    const toolCalls = [];
    parts.forEach((p, i) => {
      const fc = p && p.functionCall;
      if (!fc || !fc.name) return;
      toolCalls.push({
        id: 'call_' + i,
        type: 'function',
        function: { name: String(fc.name), arguments: JSON.stringify(fc.args || {}) },
      });
    });
    return { content, toolCalls };
  }
  const msg = data.choices && data.choices[0] && data.choices[0].message;
  if (!msg) return { content: '', toolCalls: [] };
  const toolCalls = Array.isArray(msg.tool_calls)
    ? msg.tool_calls.filter((tc) => tc && tc.type === 'function' && tc.function && tc.function.name)
      .map((tc, i) => ({
        id: tc.id || ('call_' + i),
        type: 'function',
        function: {
          name: String(tc.function.name),
          arguments: typeof tc.function.arguments === 'string'
            ? tc.function.arguments
            : JSON.stringify(tc.function.arguments || {}),
        },
      }))
    : [];
  return { content: String(msg.content || '').trim(), toolCalls };
}

// Convert OpenAI-shape tool definitions to Gemini functionDeclarations.
// Gemini takes the same JSON-schema parameters object, minus the
// OpenAI wrapper ({type:'function', function:{...}}) and the
// additionalProperties flag (not in Gemini's schema subset — leaving
// it in risks a 400). Anything else passes through untouched.
function toGeminiTools(tools) {
  if (!Array.isArray(tools)) return null;
  const decls = [];
  tools.forEach((t) => {
    const fn = t && t.function;
    if (!fn || !fn.name) return;
    const params = (fn.parameters && typeof fn.parameters === 'object')
      ? Object.assign({}, fn.parameters) : { type: 'object', properties: {} };
    delete params.additionalProperties;
    decls.push({ name: String(fn.name), description: String(fn.description || ''), parameters: params });
  });
  return decls.length ? { functionDeclarations: decls } : null;
}

// One attempt at one candidate. Returns { ok, content, toolCalls } on
// success or { ok:false, billing, transient, status, error } on failure.
// Never throws for an HTTP-level failure — the caller walks on to the
// next candidate. transient = a 429 / 5xx / timeout / network failure,
// worth one retry; billing failures and empty replies are not transient.
// opts.tools = OpenAI-shape tool definitions (tool-loop jobs only):
// passed through verbatim to OpenAI-compatible providers and converted
// to Gemini functionDeclarations on Google legs. opts.json = the caller
// needs a JSON object back (coach-suggest): response_format json_object
// on OpenAI-compatible providers, a "JSON object only" instruction on
// Google legs (which has no response_format for generateContent).
async function tryCandidate(candidate, messages, maxTokens, timeoutMs, opts) {
  const tools = (opts && opts.tools) || null;
  const jsonMode = !!(opts && opts.json);
  const provider = candidate.provider;
  const apiKey = keyFor(provider);
  if (!apiKey) return { ok: false, billing: false, skipped: 'no_key' };
  if (candidate.paid && isUnfunded(provider)) {
    return { ok: false, billing: true, skipped: 'unfunded' };
  }
  try {
    let res;
    let raw = '';
    if (provider === 'google') {
      const parts = splitMessages(messages);
      const systemText = jsonMode
        ? (parts.system ? parts.system + '\n' : '') + 'Reply with a JSON object only — no other text.'
        : parts.system;
      const body = {
        system_instruction: { parts: [{ text: systemText }] },
        contents: [{ role: 'user', parts: [{ text: parts.user }] }],
        // Floor, not the raw budget: Gemini 3.5 Flash reasoning is
        // mandatory and its thinking tokens count against
        // maxOutputTokens, so a 500-token budget can leave almost
        // nothing for the visible answer.
        generationConfig: { temperature: 0.4, maxOutputTokens: Math.max(maxTokens, (opts && opts.googleTokenFloor) || GOOGLE_MIN_TOKENS) },
      };
      if (opts && opts.thinkingLevel) body.generationConfig.thinkingConfig = { thinkingLevel: opts.thinkingLevel };
      const geminiTools = toGeminiTools(tools);
      if (geminiTools) body.tools = geminiTools;
      res = await fetchWithTimeout(
        GOOGLE_URL_BASE + encodeURIComponent(candidate.model) + ':generateContent',
        {
          method: 'POST',
          headers: { 'x-goog-api-key': apiKey, 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        },
        timeoutMs,
      );
      raw = await res.text().catch(() => '');
      if (!res.ok) {
        // 429 on this API is always quota — transient, not a billing
        // death: walk on to the next candidate. Flag it so the Gemini
        // box can show its calm dormant line instead of an error. A 402
        // here is a billing error like anywhere else.
        const billing = isBillingError(res.status, raw);
        if (billing) markUnfunded(provider);
        // retryable: only an HTTP 429/5xx gets one retry. A timeout or
        // network throw never does (see the catch below).
        const retryable = !billing && (res.status === 429 || res.status >= 500);
        let gDetail = '';
        try { const ge = JSON.parse(raw); gDetail = String((ge && ge.error && (ge.error.status + ': ' + ge.error.message)) || '').slice(0, 220); } catch (e) { /* ignore */ }
        return { ok: false, billing, quota: res.status === 429, status: res.status, transient: retryable, retryable, error: 'google HTTP ' + res.status + (gDetail ? ' ' + gDetail : '') };
      }
      let data = null;
      try { data = JSON.parse(raw); } catch (e) { /* below */ }
      const reply = extractMessage(data);
      if (!reply.content && !reply.toolCalls.length) return { ok: false, billing: false, status: res.status, retryable: false, error: 'empty reply' };
      return { ok: true, content: reply.content, toolCalls: reply.toolCalls };
    }
    // OpenAI-compatible providers: OpenRouter + xAI.
    const url = provider === 'openrouter' ? OPENROUTER_URL : XAI_URL;
    const body = {
      model: candidate.model,
      temperature: 0.4,
      max_tokens: maxTokens,
      messages,
    };
    if (candidate.reasoning) body.reasoning = { effort: candidate.reasoning };
    if (tools) body.tools = tools;
    if (jsonMode) body.response_format = { type: 'json_object' };
    res = await fetchWithTimeout(
      url,
      {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      },
      timeoutMs,
    );
    raw = await res.text().catch(() => '');
    if (!res.ok) {
      const billing = isBillingError(res.status, raw);
      if (billing) markUnfunded(provider);
      const retryable = res.status === 429 || res.status >= 500;
      const detail = providerErrorDetail(raw);
      return { ok: false, billing, status: res.status, transient: retryable, retryable, error: provider + ' HTTP ' + res.status + (detail ? ' ' + detail : '') };
    }
    let data = null;
    try { data = JSON.parse(raw); } catch (e) { /* below */ }
    const reply = extractMessage(data);
    if (!reply.content && !reply.toolCalls.length) return { ok: false, billing: false, status: res.status, retryable: false, error: 'empty reply' };
    return { ok: true, content: reply.content, toolCalls: reply.toolCalls };
  } catch (err) {
    // Timeout / network failure: transient — the chain walks on — but
    // NEVER retried. A model that hangs for its whole attempt will
    // hang again; retrying it would eat the budget the rest of the
    // chain needs (Nov 28: flash hangs 15s+, the retry starved lite).
    return { ok: false, billing: false, transient: true, retryable: false, error: String((err && err.message) || err) };
  }
}

// Run one AI job through its routed chain.
//   complete({ job, messages, engine, maxTokens, timeoutMs, attemptTimeoutMs, tools, json })
// engine pins a Conversations box's own engine first (falls back across
// engines after that); omit it for the canonical best-first chain (the
// inbound-agent hook calls it this way). timeoutMs is the total budget
// (default 25s); attemptTimeoutMs caps one candidate (default 15s) so a
// hung model cannot eat the whole budget before the chain moves on — a
// candidate may cap itself shorter (Google legs: 6s). A transient HTTP
// failure (429 / 5xx) is retried once on the same candidate after a 1s
// pause, only when the budget still holds a full attempt after the
// pause; a timeout / network failure is never retried.
// tools = OpenAI-shape tool definitions (dashboard-assist / bread-hl
// tool loops): passed through to OpenAI-compatible providers, converted
// to Gemini functionDeclarations on Google legs; a tool call comes back
// as result.toolCalls in OpenAI shape. json = the caller needs a JSON
// object back (coach-suggest): response_format json_object where the
// provider supports it, a JSON-only instruction on Google legs.
// Returns { ok:true, content, toolCalls, model, provider, engine, tried, fallback }
// or { ok:false, status:'no_credit'|'error'|'not_configured', error, tried }.
// status 'no_credit' = every attempted candidate failed on billing (or
// every paid candidate was skipped unfunded and no free candidate was
// configured) — the UI shows the calm dormant line for this.
// 'not_configured' = no provider key exists at all.
// One attempt's failure detail for the caller: whether a Google
// free-tier quota (429) was hit anywhere in the chain.
async function complete(opts) {
  const job = String((opts && opts.job) || '');
  const messages = (opts && opts.messages) || [];
  const engine = (opts && opts.engine) || null;
  const maxTokens = (opts && opts.maxTokens) || 500;
  const timeoutMs = (opts && opts.timeoutMs) || DEFAULT_TIMEOUT_MS;
  const attemptTimeoutMs = (opts && opts.attemptTimeoutMs) || ATTEMPT_TIMEOUT_MS;
  const callOpts = { tools: (opts && opts.tools) || null, json: !!(opts && opts.json), thinkingLevel: (opts && opts.thinkingLevel) || null, googleTokenFloor: (opts && opts.googleTokenFloor) || null };
  if (!ROUTES[job]) {
    return { ok: false, status: 'error', error: 'Unknown job: ' + job, tried: [], quotaHit: false };
  }
  const chain = routeFor(job, engine, !!(opts && opts.onlyEngine));
  const deadline = Date.now() + timeoutMs;
  const tried = [];
  // Per-candidate failure detail for the caller (model + HTTP status +
  // error), so a live failure can be diagnosed from the response
  // instead of guessed at: which candidate failed, and how.
  const attempts = [];
  let sawBilling = false;
  let sawNonBilling = false;
  let sawQuota = false;
  let sawAttempt = false;
  let lastError = 'No model answered.';
  for (let i = 0; i < chain.length; i++) {
    const candidate = chain[i];
    if (!keyFor(candidate.provider)) continue; // provider not configured
    if (candidate.paid && isUnfunded(candidate.provider)) {
      sawBilling = true;
      tried.push(candidate.model + ' (skipped: no credit)');
      attempts.push({ model: candidate.model, status: 'skipped', reason: 'no credit' });
      continue;
    }
    const remaining = deadline - Date.now();
    if (remaining <= 100) break; // out of budget — stop, don't half-start
    // A candidate may cap its own attempt shorter than the default:
    // Google legs run on a 6s cap — a hanging flash must not eat the
    // default 15s attempt and leave the chain no time for lite.
    const candTimeout = Math.min(remaining, candidate.attemptTimeoutMs || attemptTimeoutMs);
    sawAttempt = true;
    const attempt = await tryCandidate(candidate, messages, maxTokens, candTimeout, callOpts);
    tried.push(candidate.model);
    attempts.push({ model: candidate.model, status: attempt.ok ? 'ok' : 'error', httpStatus: attempt.status || null, error: attempt.error || null });
    if (attempt.ok) {
      return {
        ok: true,
        content: attempt.content,
        toolCalls: attempt.toolCalls || [],
        model: candidate.model,
        provider: candidate.provider,
        engine: candidate.engine,
        tried,
        fallback: i > 0,
        // Attempts ride on success too: the Gemini self-test's
        // engine-strict 502 reads result.attempts off a SUCCESSFUL
        // fallback answer (Grok served it) — without this the field
        // is undefined, JSON drops it, and the live failure carries
        // no Google HTTP status to diagnose (Nov 28: the 502 named
        // the fallback model but not whether flash/lite 401'd or
        // 503'd). Never omit it again.
        attempts,
      };
    }
    if (attempt.billing) sawBilling = true;
    else sawNonBilling = true;
    if (attempt.quota) sawQuota = true;
    lastError = attempt.error || lastError;
    // One retry on a transient HTTP failure (429 / 5xx) only, and
    // only when the budget still holds a full attempt after the
    // pause — a brief upstream spike must not demote the best model,
    // and the retry must never eat the budget the rest of the chain
    // needs. A timeout / network failure is never retried (see
    // tryCandidate): a hanging model hangs again.
    if (attempt.retryable && deadline - Date.now() > RETRY_DELAY_MS + candTimeout) {
      await new Promise((r) => setTimeout(r, RETRY_DELAY_MS));
      const retryRemaining = deadline - Date.now();
      const retryTimeout = Math.min(retryRemaining, candTimeout);
      const retry = await tryCandidate(candidate, messages, maxTokens, retryTimeout, callOpts);
      tried.push(candidate.model + ' (retry)');
      attempts.push({ model: candidate.model + ' (retry)', status: retry.ok ? 'ok' : 'error', httpStatus: retry.status || null, error: retry.error || null });
      if (retry.ok) {
        return {
          ok: true,
          content: retry.content,
          toolCalls: retry.toolCalls || [],
          model: candidate.model,
          provider: candidate.provider,
          engine: candidate.engine,
          tried,
          fallback: i > 0,
          attempts,
        };
      }
      if (retry.billing) sawBilling = true;
      else sawNonBilling = true;
      if (retry.quota) sawQuota = true;
      lastError = retry.error || lastError;
    }
  }
  if (!sawAttempt && !sawBilling) {
    return { ok: false, status: 'not_configured', error: 'No AI provider is configured yet', tried, attempts };
  }
  // 'no_credit' only when EVERY failure was a billing failure (or a
  // paid skip while unfunded). A free model failing on a 500/timeout
  // is an error, not an empty balance — the UI must not call it dormant.
  if (sawBilling && !sawNonBilling) {
    return { ok: false, status: 'no_credit', error: 'No credit left on any funded provider', tried, quotaHit: sawQuota, attempts };
  }
  return { ok: false, status: 'error', error: lastError, tried, quotaHit: sawQuota, attempts };
}

module.exports = {
  ROUTES,
  JOBS,
  OPENROUTER_URL,
  XAI_URL,
  routeFor,
  complete,
  isBillingError,
  extractText,
  extractMessage,
  toGeminiTools,
  resetFundingCache,
};

// Offline checks (no network): node -e "const r=require('./cc-model-router.js'); console.log(r.JOBS)"
module.exports._test = { ROUTES, JOBS, routeFor, complete, isBillingError, providerErrorDetail, keyFor, extractText, extractMessage, toGeminiTools, resetFundingCache };
