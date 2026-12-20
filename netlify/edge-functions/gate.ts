// Password gate for the Acquisition Command Center.
// Runs on every request (/*). Real server-side check — the password lives
// only in the DASHBOARD_PASSWORD env var, never in client code.
// Sets X-Robots-Tag: noindex so the dashboard never lands in search results.

export const config = { path: "/*" };

const COOKIE_NAME = "lm_auth";
// Irish's calling-only login (Nov 16, 2026, Troy): a separate cookie
// minted when the login attempt matches IRISH_ACCESS_CODE. It opens
// ONLY the dialer surface (page + its two functions); everything else
// answers 403. The full multi-user/roles layer is later — this is a
// two-tier split: full / irish-calling-only.
const IRISH_COOKIE_NAME = "lm_irish";
// Who is signed in (Dec 10, 2026): identity only, never access.
// "<expiry>.<user>.<sig>", sig = HMAC("<expiry>.user.<user>") —
// cc-auth.js verifies the same construction. The tier cookies above
// are unchanged, so sessions minted before this deploy keep working
// and read as their tier's default person.
const USER_COOKIE_NAME = "lm_user";
const COOKIE_MAX_AGE = 60 * 60 * 24 * 30; // 30 days

const te = new TextEncoder();

async function hmacHex(message: string, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    te.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", key, te.encode(message));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// Constant-time string compare to avoid timing leaks.
function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function getCookie(req: Request, name: string): string | null {
  const header = req.headers.get("cookie");
  if (!header) return null;
  for (const part of header.split(";")) {
    const [k, ...rest] = part.trim().split("=");
    if (k === name) return rest.join("=");
  }
  return null;
}

async function isAuthed(req: Request, secret: string): Promise<boolean> {
  const cookie = getCookie(req, COOKIE_NAME);
  if (!cookie) return false;
  const [expiry, sig] = cookie.split(".");
  if (!expiry || !sig) return false;
  const exp = parseInt(expiry, 10);
  if (!Number.isFinite(exp) || exp * 1000 < Date.now()) return false;
  const expected = await hmacHex(expiry, secret);
  return safeEqual(sig, expected);
}

// Irish tier: cookie is "<expiry>.irish.<sig>" with
// sig = HMAC("<expiry>.irish") — the same construction the functions
// verify in cc-auth.js.
async function isIrishAuthed(req: Request, secret: string): Promise<boolean> {
  const cookie = getCookie(req, IRISH_COOKIE_NAME);
  if (!cookie) return false;
  const parts = cookie.split(".");
  if (parts.length !== 3 || parts[1] !== "irish") return false;
  const [expiry, , sig] = parts;
  if (!expiry || !sig) return false;
  const exp = parseInt(expiry, 10);
  if (!Number.isFinite(exp) || exp * 1000 < Date.now()) return false;
  const expected = await hmacHex(expiry + ".irish", secret);
  return safeEqual(sig, expected);
}

// What Irish's session may reach: the dialer page, ONLY the static
// assets that page loads, and the calling functions the dialer uses
// (each enforces her tier in-function too). Everything else is 403.
// Dec 9, 2026 audit (Troy: "only seeing the dialer nothing else"):
// /assets/* was blanket-allowed, which exposed buyer data files
// (assets/master-buyers.js etc. — buyer names + phones) to her
// session; narrowed to the three assets dialer.html references.
// The script-panel/coach scripts and cc-call-api / cc-script-suggest
// / cc-scribe were gate-blocked, so her coach + manual dial could
// never load — allowed now, with in-function Irish scoping.
function irishAllowed(pathname: string): boolean {
  return (
    pathname === "/dialer.html" ||
    pathname === "/dialer" ||
    pathname === "/manifest.webmanifest" ||
    pathname === "/assets/pwa.js" ||
    pathname === "/assets/ringtone-inbound.wav" ||
    pathname.startsWith("/assets/icons/") ||
    pathname === "/assets/elite-dialer.js" ||
    pathname === "/assets/cc-elite-tokens.css" ||
    pathname === "/cc-script-panel.js" ||
    pathname === "/cc-account.js" ||
    pathname === "/.netlify/functions/cc-account-api" ||
    pathname === "/cc-live-listen.js" ||
    pathname === "/.netlify/functions/cc-dialer-api" ||
    pathname === "/.netlify/functions/cc-voice-token" ||
    pathname === "/.netlify/functions/cc-call-api" ||
    pathname === "/.netlify/functions/cc-script-suggest" ||
    pathname === "/.netlify/functions/cc-scribe"
  );
}

// ===== CREDIT DIET: static cache + conditional requests (Dec 10, 2026) =====
// Troy: every page/feature stays, pages load smarter. Measured live
// Dec 10/11: Netlify serves static files as
// "Cache-Control: public,max-age=0,must-revalidate" with an ETag and
// gzip, but a conditional request (If-None-Match with that exact
// ETag) came back 200 with the FULL body, twice, Cache-Status
// fwd=miss every time — because this gate runs on /* and answers via
// context.next(), the usual CDN 304 never happens. So every reload
// re-downloaded every page, script and data file in full (the
// dashboard alone was ~3.3 MB gzipped per load). The fix lives here,
// in the one place that already touches every response, because
// Netlify header patterns cannot express file extensions safely
// ("/*.js" silently means "/*" — everything after the splat is
// discarded), and a wrong toml rule would long-cache the HTML.
//
// Policy — freshness first, Troy's deploys must show immediately:
// - HTML, JS, CSS, JSON, manifest, sw.js: max-age=0, must-revalidate.
//   The browser still asks on EVERY load (a deploy lands instantly,
//   exactly as before); unchanged files now answer 304 with no body
//   instead of re-sending the whole file. No stale-code window at all.
// - Images, ringtone, training video: 7 days. They change rarely and
//   the service worker already cache-firsts images indefinitely, so
//   this is strictly fresher than today for images and new cover for
//   the .wav/.mp4 the worker never cached.
// - Fonts (none shipped today): 30 days, immutable.
// - PRIVATE on everything gated: buyer data, pages and scripts are
//   behind this login and must never sit in a shared cache. The three
//   public website pages keep public (still max-age=0 + 304).
// - /.netlify/functions/* is NEVER touched: live CRM data, sends,
//   bot, calls and alerts keep their own headers, byte for byte.
// - Range requests (video seeking) never get a 304 from us; only the
//   Cache-Control is stamped on 200/206.
// - Errors, redirects, login/logout: untouched (200/206 only).
// [credit-diet-static:helper-start]
function staticCacheControl(pathname: string, isPublic: boolean): string {
  const scope = isPublic ? "public" : "private";
  const m = /\.([a-z0-9]+)$/i.exec(pathname);
  const ext = m ? m[1].toLowerCase() : "";
  if (["png","jpg","jpeg","gif","svg","webp","ico","avif"].includes(ext))
    return scope + ", max-age=604800"; // 7 days
  if (["mp4","webm","wav","mp3","ogg","m4a"].includes(ext))
    return scope + ", max-age=604800"; // 7 days
  if (["woff","woff2","ttf","otf","eot"].includes(ext))
    return scope + ", max-age=2592000, immutable"; // 30 days
  // HTML (incl. extensionless routes like / and /dialer), JS, CSS,
  // JSON, webmanifest, txt, md, and anything unknown: revalidate
  // every load — fresh always, 304 when unchanged.
  return scope + ", max-age=0, must-revalidate";
}

function etagMatches(ifNoneMatch: string | null, etag: string | null): boolean {
  if (!ifNoneMatch || !etag) return false;
  const norm = (t: string) => t.trim().replace(/^W\//i, "");
  const want = norm(etag);
  return ifNoneMatch.split(",").some((t: string) => t.trim() === "*" || norm(t) === want);
}

// Stamp the cache policy on a static response and answer 304 when
// the browser already holds this exact version. Returns the response
// to send (the original, or a bodyless 304 carrying the same ETag /
// Cache-Control / Vary / robots headers).
function applyStaticDiet(req: Request, res: Response, pathname: string, isPublic: boolean): Response {
  if (pathname.startsWith("/.netlify/functions/")) return res;
  if (res.status !== 200 && res.status !== 206) return res;
  const cc = staticCacheControl(pathname, isPublic);
  res.headers.set("cache-control", cc);
  if (res.status !== 200) return res;               // 206: range slice
  if (req.method !== "GET" && req.method !== "HEAD") return res;
  if (req.headers.get("range")) return res;          // seeking: never 304
  const etag = res.headers.get("etag");
  if (!etagMatches(req.headers.get("if-none-match"), etag)) return res;
  const headers = new Headers();
  for (const h of ["etag","cache-control","vary","x-robots-tag"]) {
    const v = res.headers.get(h);
    if (v) headers.set(h, v);
  }
  try { if (res.body) res.body.cancel(); } catch { /* body already gone */ }
  return new Response(null, { status: 304, headers });
}
// [credit-diet-static:helper-end]

function irishDeniedPage(): Response {
  const html = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<title>Calling access only</title>
<style>body{background:#0d1117;color:#e6edf3;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:20px}.card{background:#161b22;border:1px solid #30363d;border-radius:12px;padding:36px 32px;max-width:380px;text-align:center}a{color:#ff6b1a}</style></head><body>
<div class="card"><h2 style="margin-bottom:10px">Calling access only</h2><p style="color:#8b949e;font-size:14px">This login can only open the dialer.</p><p style="margin-top:16px"><a href="/dialer.html">Go to the dialer →</a></p></div></body></html>`;
  return new Response(html, {
    status: 403,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "x-robots-tag": "noindex, nofollow",
      "cache-control": "no-store",
    },
  });
}

// Raw API hits signed-out (Dec 20, 2026): a protected
// /.netlify/functions/* endpoint must answer 401 JSON, never the
// HTML login page (200/redirect shapes broke API clients and hid
// auth state). Public funnel/webhook/token paths are exempted
// above and never reach this. Pages keep the login page.
function functionJsonError(status: number, error: string): Response {
  return new Response(JSON.stringify({ error }), {
    status,
    headers: {
      "content-type": "application/json",
      "x-robots-tag": "noindex, nofollow",
      "cache-control": "no-store",
    },
  });
}
function isFunctionPath(pathname: string): boolean {
  return pathname.startsWith("/.netlify/functions/");
}

async function userCookie(user: string, expiry: string, secret: string): Promise<string> {
  const sig = await hmacHex(expiry + ".user." + user, secret);
  return `${USER_COOKIE_NAME}=${expiry}.${user}.${sig}; Path=/; Max-Age=${COOKIE_MAX_AGE}; HttpOnly; Secure; SameSite=None`;
}
function clearedCookie(name: string): string {
  return `${name}=; Path=/; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; Secure; SameSite=None`;
}

function loginPage(error: boolean): Response {
  const html = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<title>Acquisition Command Center — Sign in</title>
<style>
*{box-sizing:border-box;margin:0;padding:0}
body{background:#0d1117;color:#e6edf3;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:20px}
.card{background:#161b22;border:1px solid #30363d;border-radius:12px;padding:36px 32px;width:100%;max-width:380px;text-align:center}
.logo{font-size:15px;font-weight:700;margin-bottom:6px}.logo span{color:#ff6b1a}
.sub{color:#8b949e;font-size:13px;margin-bottom:24px}
input{width:100%;background:#0d1117;border:1px solid #30363d;border-radius:8px;color:#e6edf3;padding:12px 14px;font-size:15px;outline:none;margin-bottom:12px}
input:focus{border-color:#ff6b1a}
button{width:100%;background:#ff6b1a;border:0;border-radius:8px;color:#fff;font-weight:600;font-size:15px;padding:12px;cursor:pointer}
button:hover{background:#e55f16}
.err{color:#f85149;font-size:13px;margin-bottom:12px;min-height:18px}
</style></head><body>
<div class="card">
<div class="logo">Acquisition <span>Command Center</span></div>
<div class="sub">Direct Property Buyers · Private</div>
<div class="err">${error ? "Wrong password — try again." : ""}</div>
<form method="POST" action="/__login" id="loginForm">
<input type="password" name="password" placeholder="Password" autocomplete="current-password" autofocus>
<button type="submit">Sign in</button>
</form>
<div id="frameNote" style="display:none;margin-top:16px;font-size:13px;color:#8b949e">Opening inside another site? <a href="https://leadmachineapp.com" target="_top" style="color:#ff6b1a">Open the dashboard directly</a> and sign in there.</div>
<script>
if (window.self !== window.top) {
  document.getElementById('frameNote').style.display = 'block';
  document.getElementById('loginForm').setAttribute('target', '_top');
}
</script></div></body></html>`;
  return new Response(html, {
    status: 401,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "x-robots-tag": "noindex, nofollow",
      "cache-control": "no-store",
    },
  });
}

export default async function handler(req: Request, context: any) {
  const getEnv = (k: string): string => {
    try {
      const v = (Deno as any).env.get(k);
      if (v) return v;
    } catch { /* Deno.env not available */ }
    return "";
  };
  const password = getEnv("DASHBOARD_PASSWORD");
  const secret = getEnv("GATE_SECRET") || password; // No fallback: with no env vars set the gate fails closed (503) below — never a publicly-known secret.

  const url = new URL(req.url);

  // Log out (Dec 10, 2026): the gate owns the HttpOnly session
  // cookies, so only the gate can clear them. All three go, then the
  // sign-in page. Client caches are dropped by cc-account.js first.
  if (url.pathname === "/__logout") {
    const headers = new Headers({ location: "/", "x-robots-tag": "noindex, nofollow", "cache-control": "no-store" });
    headers.append("set-cookie", clearedCookie(COOKIE_NAME));
    headers.append("set-cookie", clearedCookie(IRISH_COOKIE_NAME));
    headers.append("set-cookie", clearedCookie(USER_COOKIE_NAME));
    return new Response(null, { status: 303, headers });
  }

  // Login submission.
  if (url.pathname === "/__login" && req.method === "POST") {
    const form = await req.formData().catch(() => null);
    const attempt = (form?.get("password") || "").toString();
    if (password && attempt && safeEqual(attempt, password)) {
      const expiry = String(Math.floor(Date.now() / 1000) + COOKIE_MAX_AGE);
      const sig = await hmacHex(expiry, secret);
      const headers = new Headers({
        location: "/",
        "x-robots-tag": "noindex, nofollow",
        "cache-control": "no-store",
      });
      headers.append("set-cookie", `${COOKIE_NAME}=${expiry}.${sig}; Path=/; Max-Age=${COOKIE_MAX_AGE}; HttpOnly; Secure; SameSite=None`);
      // One tier per browser: a full login retires any Irish cookie
      // (and vice versa below) so a stale second cookie can never
      // widen or confuse the session tier.
      headers.append("set-cookie", `${IRISH_COOKIE_NAME}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=None`);
      headers.append("set-cookie", await userCookie("troy", expiry, secret));
      return new Response(null, { status: 303, headers });
    }
    // Paula's own code (Dec 10, 2026): same full access as Troy, her
    // own identity/avatar. Fail closed when PAULA_ACCESS_CODE is
    // unset; exact match (trimmed), like the dashboard password.
    const paulaCode = getEnv("PAULA_ACCESS_CODE");
    if (paulaCode && attempt && safeEqual(attempt.trim(), paulaCode.trim())) {
      const expiry = String(Math.floor(Date.now() / 1000) + COOKIE_MAX_AGE);
      const sig = await hmacHex(expiry, secret);
      const headers = new Headers({ location: "/", "x-robots-tag": "noindex, nofollow", "cache-control": "no-store" });
      headers.append("set-cookie", `${COOKIE_NAME}=${expiry}.${sig}; Path=/; Max-Age=${COOKIE_MAX_AGE}; HttpOnly; Secure; SameSite=None`);
      headers.append("set-cookie", `${IRISH_COOKIE_NAME}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=None`);
      headers.append("set-cookie", await userCookie("paula", expiry, secret));
      return new Response(null, { status: 303, headers });
    }
    // Irish's calling-only code: mints the restricted cookie and lands
    // her on the dialer. Fail closed when IRISH_ACCESS_CODE is unset.
    // Dec 9, 2026 ROOT CAUSE of the failed fresh-profile check: the
    // configured code is capitalised while the code Troy gave her is
    // lowercase — exact match 401'd, the browser then fell back to a
    // saved full login, and the "Irish" session was really Troy's.
    // Her code therefore matches case-insensitively (trimmed); the
    // dashboard password above stays exact-match.
    const irishCode = getEnv("IRISH_ACCESS_CODE");
    if (irishCode && attempt && safeEqual(attempt.trim().toLowerCase(), irishCode.trim().toLowerCase())) {
      const expiry = String(Math.floor(Date.now() / 1000) + COOKIE_MAX_AGE);
      const sig = await hmacHex(expiry + ".irish", secret);
      const headers = new Headers({
        location: "/dialer.html",
        "x-robots-tag": "noindex, nofollow",
        "cache-control": "no-store",
      });
      headers.append("set-cookie", `${IRISH_COOKIE_NAME}=${expiry}.irish.${sig}; Path=/; Max-Age=${COOKIE_MAX_AGE}; HttpOnly; Secure; SameSite=None`);
      headers.append("set-cookie", `${COOKIE_NAME}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=None`);
      headers.append("set-cookie", await userCookie("irish", expiry, secret));
      return new Response(null, { status: 303, headers });
    }
    return loginPage(true);
  }

  // Public buyer deal rooms — no dashboard login needed.
  // The deals-api function enforces its own per-action auth: admin actions
  // verify the lm_auth cookie in-function; room / offer / photo actions are
  // open by design (unguessable 64-char room tokens, mao never exposed).
  if (url.pathname === "/room.html" || url.pathname === "/.netlify/functions/deals-api") {
    const res = await context.next();
    res.headers.set("x-robots-tag", "noindex, nofollow");
    return applyStaticDiet(req, res, url.pathname, false);
  }

  // Irish's Live Coach — suggestion service only (added Nov 12, Troy's call:
  // her coach page is unlisted + no-login by design and is hosted off-site,
  // so it can never carry the dashboard cookie). coach-suggest is stateless
  // text-in/text-out: no CRM access, no stored data, nothing behind it but
  // AI reply suggestions. Everything else on this site stays gated.
  if (url.pathname === "/.netlify/functions/coach-suggest") {
    const res = await context.next();
    res.headers.set("x-robots-tag", "noindex, nofollow");
    return res;
  }

  // Public seller-facing website pages + the cash-offer funnel endpoint
  // (added Nov 16, 2026 — standalone mirror of the HL site on
  // directpropertybuyersllc.com). These are PUBLIC by design: the funnel
  // is the A2P opt-in proof page and must be reachable with no login.
  // The pages pass through untouched (no noindex — they are the public
  // website); the function only ever accepts a form POST and stores a
  // lead + consent record (cc-funnel-api.js) — it reads nothing back.
  if (
    url.pathname === "/cash-offer" ||
    url.pathname === "/cash-offer.html" ||
    url.pathname === "/privacy-policy" ||
    url.pathname === "/privacy-policy.html" ||
    url.pathname === "/terms-of-service" ||
    url.pathname === "/terms-of-service.html"
  ) {
    return applyStaticDiet(req, await context.next(), url.pathname, true);
  }

  // Telnyx webhooks (added Nov 25, 2026 — ROOT CAUSE of the Paula test
  // failure): Telnyx POSTs here with NO dashboard cookie, so the gate
  // answered 401 and every inbound reply + delivery receipt died before
  // the function ever ran. Both functions verify the Telnyx Ed25519
  // signature themselves when TELNYX_PUBLIC_KEY is set (telnyx-webhook.js
  // / telnyx-voice-webhook.js); with the key unset they process
  // unverified and warn (pre-launch TODO: set the key). NEVER re-gate
  // these paths — gating them breaks SMS-in, SMS status updates, and
  // inbound calls with no visible error in the app.
  // Sam (added Nov 27, 2026): ElevenLabs posts here with no dashboard
  // cookie either — the initiation webhook (cc-sam-init), the post-call
  // webhook (cc-sam-webhook), and the server tools (cc-sam-tools).
  // Each verifies its own secret (SAM_INIT_SECRET / ElevenLabs HMAC /
  // SAM_TOOL_SECRET) in-function. NEVER re-gate these paths — gating
  // them breaks Sam's greeting context, call transcripts, and booking
  // with no visible error in the app.
  if (
    url.pathname === "/.netlify/functions/telnyx-webhook" ||
    url.pathname === "/.netlify/functions/telnyx-voice-webhook" ||
    url.pathname === "/.netlify/functions/cc-sam-init" ||
    url.pathname === "/.netlify/functions/cc-sam-webhook" ||
    url.pathname === "/.netlify/functions/cc-sam-tools" ||
    // Guarded admin import (Dec 9, 2026): verifies SAM_INIT_SECRET
    // in-function, fail-closed when unset.
    url.pathname === "/.netlify/functions/cc-sam-number-import"
  ) {
    const res = await context.next();
    res.headers.set("x-robots-tag", "noindex, nofollow");
    return res;
  }
  if (url.pathname === "/.netlify/functions/cc-funnel-api") {
    const res = await context.next();
    res.headers.set("x-robots-tag", "noindex, nofollow");
    return res;
  }

  // Revival / nurture follow-up (added Dec 2, 2026): the daily cron
  // calls this function with ONLY the scoped runner token
  // (Authorization: Bearer CC_REVIVAL_RUNNER_SECRET) — it never carries
  // the dashboard lm_auth cookie, so the gate answered 401 and the run
  // died before the function ever ran. The function still enforces auth
  // in-function (isAdmin: runner Bearer or gate cookie) — this exemption
  // only lets the request reach it. NEVER re-gate this path — gating it
  // breaks the daily revival/nurture follow-up with no visible error.
  if (url.pathname === "/.netlify/functions/cc-revival-nurture") {
    const res = await context.next();
    res.headers.set("x-robots-tag", "noindex, nofollow");
    return res;
  }

  // Background backup worker (added Dec 20, 2026 — r2 Run-now timeout
  // x4, cycle stuck 7/42): the nightly scheduler triggers this
  // 15-minute background function with ONLY the x-cc-tick-secret
  // header (CC_TICK_SECRET) — no dashboard cookie — so without this
  // exemption the gate 401s it and the nightly backup dies before
  // the function runs, same shape as cc-revival-nurture above. The
  // function enforces auth in-function (admin cookie OR tick secret,
  // fail closed when the secret is unset) before any work, so this
  // exemption opens no dashboard data. NEVER re-gate this path —
  // gating it breaks the nightly backup with no visible error.
  if (url.pathname === "/.netlify/functions/cc-backup-run-background") {
    const res = await context.next();
    res.headers.set("x-robots-tag", "noindex, nofollow");
    return res;
  }

  // Seller photo walkthrough (added Nov 18, 2026): photos.html is a
  // per-seller private link (photos.html?k=TOKEN) Troy texts out — the
  // unguessable token IS the credential, checked server-side by
  // photo-upload.js on every call. The page and its POST endpoint pass
  // through with noindex (private links, not the public website);
  // photo-upload's admin GET actions still require the lm_auth cookie
  // inside the function, and photo-link + photos-admin.html stay
  // behind this gate like every other dashboard surface.
  if (
    url.pathname === "/photos" ||
    url.pathname === "/photos.html" ||
    url.pathname === "/.netlify/functions/photo-upload"
  ) {
    const res = await context.next();
    res.headers.set("x-robots-tag", "noindex, nofollow");
    return applyStaticDiet(req, res, url.pathname, false);
  }

  // Contract signing links (added Dec 11, 2026 — Brenda Onfroy live
  // deal): the emailed/texted signing link (/sign.html?token=TOKEN)
  // was NEVER exempted here, so a seller with no dashboard cookie hit
  // the dashboard password screen instead of her contract. The
  // function was public-token by design all along; this gate was the
  // only blocker. Earlier test sends never caught it because every
  // link was opened in a browser already signed in to the dashboard.
  // The unguessable 32-byte document token IS the credential, scoped
  // to that one document, checked server-side by cc-contract-sign.js
  // on every call (no/invalid token = 404, expired = 410). Admin
  // actions inside that function (list/create/create-test/buyer-sign)
  // still require the lm_auth cookie or gate Bearer in-function, so
  // this exemption opens no dashboard data. The logo is the one asset
  // sign.html loads. NEVER re-gate these paths — a seller must go
  // mailbox -> contract -> sign, no password, ever. Guarded by
  // sign-gate-regression.js.
  if (
    url.pathname === "/sign" ||
    url.pathname === "/sign.html" ||
    url.pathname === "/.netlify/functions/cc-contract-sign" ||
    url.pathname === "/assets/dpb-logo.png"
  ) {
    const res = await context.next();
    res.headers.set("x-robots-tag", "noindex, nofollow");
    return applyStaticDiet(req, res, url.pathname, false);
  }

  // Not configured yet — fail closed with a clear message, not an open door.
  if (!password) {
    if (isFunctionPath(url.pathname)) return functionJsonError(503, "Dashboard lock not configured.");
    return new Response(
      "<h1 style='font-family:sans-serif'>Dashboard lock not configured — set DASHBOARD_PASSWORD.</h1>",
      { status: 503, headers: { "content-type": "text/html", "x-robots-tag": "noindex, nofollow" } }
    );
  }

  if (await isAuthed(req, secret)) {
    const res = await context.next();
    res.headers.set("x-robots-tag", "noindex, nofollow");
    return applyStaticDiet(req, res, url.pathname, false);
  }

  // Irish's calling-only session: the dialer surface only, and only
  // while IRISH_ACCESS_CODE stays configured (unsetting it retires
  // her access even before her cookie expires).
  if (getEnv("IRISH_ACCESS_CODE") && (await isIrishAuthed(req, secret))) {
    // Her login lands ONLY on the dialer: the site root / dashboard
    // home bounce straight there instead of showing a dead end.
    if (url.pathname === "/" || url.pathname === "/index.html" || url.pathname === "/index") {
      return new Response(null, {
        status: 303,
        headers: { location: "/dialer.html", "x-robots-tag": "noindex, nofollow", "cache-control": "no-store" },
      });
    }
    if (irishAllowed(url.pathname)) {
      const res = await context.next();
      res.headers.set("x-robots-tag", "noindex, nofollow");
      return applyStaticDiet(req, res, url.pathname, false);
    }
    return isFunctionPath(url.pathname)
      ? functionJsonError(403, "Calling access only — that endpoint is not part of the calling login.")
      : irishDeniedPage();
  }

  return isFunctionPath(url.pathname)
    ? functionJsonError(401, "Not signed in.")
    : loginPage(false);
}
