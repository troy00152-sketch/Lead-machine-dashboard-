'use strict';

// cc-offer-loi.js — dashboard-side wiring for the bot's dedicated
// make-me-an-offer flow (Dec 12, 2026, Troy: "make me an offer" ->
// Gemini comps -> LOI by SMS in the seller's thread; the condition
// deflection ends). The brain (bot/src/offer-loi.js + handler step
// 8.65) decides WHEN and WHETHER; this module is the HOW:
//
//   getOfferNumbers(address, opts) -> {ok, arv, mao, lao, repairs,
//     isLot, confidence, source:'gemini', listing}
//     | {ok:false, code:'listed', listing}
//     | {ok:false, code:'comps_unavailable'}
//     Gemini is the comps engine (Troy, Dec 12): one in-process
//     gemini-comps call (live-search grounding, always numbers,
//     $30,000 repairs houses / $0 lots, lot auto-detect) raced in
//     PARALLEL with the dedicated Gemini listing check — the same
//     two calls the Comps tab / Run Comps button make. Realie is
//     capped and is NOT called here; no PropertyReach credits, ever.
//     Listed (exact-address gate in gemini-comps) = PASS, no LOI.
//     Budget: the bot hook is 22s end-to-end, so both calls carry
//     budgetMs (default 15s) and run at once, never in series.
//
//   sendLoi({...}) — the older Mailgun email LOI lane, kept for
//     compatibility only. The make-offer flow does NOT use it: the
//     LOI goes by SMS in the seller's own thread (handler step 8.65).
//
// Fail closed: a comps failure or any throw returns {ok:false} — the
// handler then falls back (verified price on file, else the existing
// ack+qualify reply) and no number is invented. A listing check that
// cannot answer reads 'not-checked' and does NOT block the LOI
// (unknown is not listed; Troy: always numbers, no stall) — the
// handler logs it loudly on every such send.
//
// Tests inject fakes via buildOfferLoi(log, lambdaEvent,
// {geminiHandler, loiHandle, env}) — see
// standalone-build/tests/cc-offer-loi-test.js.

const TROY_CC_EMAIL = 'Troy00152@gmail.com'; // Troy's email — CC'd on the legacy email LOI lane.
const BOT_COMPS_BUDGET_MS = 15000;

function buildOfferLoi(log, lambdaEvent, injected) {
  const deps = injected || {};
  const env = deps.env || process.env;
  const geminiHandler = deps.geminiHandler || require('./gemini-comps.js').handler;
  const loiHandle = deps.loiHandle
    || (() => { try { return require('./cc-email-loi-send.js')._test.handle; } catch (e) { return null; } })();
  const say = (...a) => { try { (log || console.log)(...a); } catch (e) { /* logging never breaks the trigger */ } };

  async function geminiCall(body) {
    const res = await geminiHandler({
      httpMethod: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    let parsed = null;
    try { parsed = JSON.parse((res && res.body) || '{}'); } catch (e) { parsed = null; }
    return { statusCode: res && res.statusCode, body: parsed };
  }

  // Gemini comps + listing check, in parallel, for one address.
  async function getOfferNumbers(address, opts) {
    const o = opts || {};
    const addr = String(address || '').trim();
    if (!addr) return { ok: false, code: 'comps_unavailable', reason: 'no-address' };
    const budgetMs = Math.max(5000, Math.min(20000, Number(o.budgetMs) || BOT_COMPS_BUDGET_MS));
    try {
      const [compsRes, listingRes] = await Promise.all([
        geminiCall({
          subject: { address: addr, isLot: o.isLot === true },
          repairs: o.isLot === true ? 0 : 30000,
          budgetMs,
        }).catch((e) => ({ statusCode: 0, body: null, error: e })),
        geminiCall({
          mode: 'listing',
          subject: { address: addr },
          budgetMs,
        }).catch((e) => ({ statusCode: 0, body: null, error: e })),
      ]);

      const listing = (listingRes.body && listingRes.body.listing)
        || { status: 'not-checked', listed: false, label: 'Listing not checked — hand-check before offering' };
      if (listing.listed === true || listing.status === 'listed') {
        return { ok: false, code: 'listed', listing };
      }

      const b = compsRes.body;
      const arv = b && Number(b.arv);
      const mao = b && Number(b.mao);
      const lao = b && Number(b.lao);
      if (!b || b.status !== 'ok' || !(arv > 0) || !(mao > 0) || !(lao > 0) || lao > mao) {
        say('cc-offer-loi: gemini comps unavailable status=' + (b && b.status) + ' http=' + compsRes.statusCode);
        return { ok: false, code: 'comps_unavailable', listing };
      }
      // The comps read's own listing gate (grounding mode) can also
      // prove listed even when the dedicated call missed it.
      if (b.listing && (b.listing.listed === true || b.listing.status === 'listed')) {
        return { ok: false, code: 'listed', listing: b.listing };
      }
      return {
        ok: true,
        source: 'gemini',
        mode: b.mode || null,
        arv: Math.round(arv),
        mao: Math.round(mao),
        lao: Math.round(lao),
        repairs: Number(b.repairs) || 0,
        isLot: b.isLot === true,
        confidence: b.confidence || 'low',
        listing,
      };
    } catch (e) {
      say('cc-offer-loi: getOfferNumbers failed: ' + (e && e.message ? e.message : e));
      return { ok: false, code: 'comps_unavailable' };
    }
  }

  // Legacy email LOI lane (compat only — see header). Unchanged gates:
  // pre-flight status must read live + key + cap, Troy CC'd.
  async function sendLoi({ toEmail, ownerName, propertyAddress, offerAmount, listingVerified, contactId }) {
    if (!loiHandle) return { ok: false, code: 'loi_lane_unavailable' };
    const secret = String((env.CC_LOI_RUNNER_SECRET || '')).trim();
    if (!secret) return { ok: false, code: 'loi_runner_secret_missing' };
    const base = Object.assign({}, lambdaEvent || {}, {
      headers: { Authorization: 'Bearer ' + secret },
    });
    try {
      const stRes = await loiHandle(Object.assign({}, base, {
        httpMethod: 'GET',
        queryStringParameters: { action: 'status' },
      }));
      let st = null;
      try { st = JSON.parse(stRes.body || '{}'); } catch (e) { st = null; }
      if (!stRes || stRes.statusCode !== 200 || !st) {
        return { ok: false, code: 'loi_lane_unavailable' };
      }
      if (st.mode !== 'live') return { ok: false, code: 'loi_lane_not_live', mode: st.mode || 'unknown' };
      if (!st.mailgunConnected) return { ok: false, code: 'mailgun_key_missing' };
      if (typeof st.remainingToday === 'number' && st.remainingToday <= 0) {
        return { ok: false, code: 'daily_cap_reached' };
      }
      const sendRes = await loiHandle(Object.assign({}, base, {
        httpMethod: 'POST',
        queryStringParameters: {},
        body: JSON.stringify({
          action: 'send', confirm: true,
          toEmail, ccEmail: TROY_CC_EMAIL,
          ownerName, propertyAddress, offerAmount,
          listingVerified: listingVerified === true,
          contactId: contactId || undefined,
          touch: 1,
        }),
      }));
      let sb = null;
      try { sb = JSON.parse(sendRes.body || '{}'); } catch (e) { sb = null; }
      if (!sendRes || sendRes.statusCode !== 200 || !sb) {
        return { ok: false, code: 'loi_send_failed' };
      }
      if (Array.isArray(sb.sent) && sb.sent.length === 1) {
        return { ok: true, mailgunId: sb.sent[0].mailgunId || null, testOnly: !!sb.testMode };
      }
      const blocked = Array.isArray(sb.blocked) && sb.blocked.length ? sb.blocked[0] : null;
      return { ok: false, code: (blocked && blocked.code) || 'loi_send_blocked', error: blocked && blocked.error };
    } catch (e) {
      say('cc-offer-loi: sendLoi failed: ' + (e && e.message ? e.message : e));
      return { ok: false, code: 'loi_send_failed' };
    }
  }

  return { getOfferNumbers, sendLoi, troyCcEmail: TROY_CC_EMAIL };
}

module.exports = { buildOfferLoi, TROY_CC_EMAIL, BOT_COMPS_BUDGET_MS };
