'use strict';

// cc-offer-loi.js — dashboard-side wiring for the bot's AUTO-LOI trigger
// (Dec 3, 2026, Troy: "make me an offer" sends the LOI automatically).
// The brain (bot/src/offer-loi.js + handler step 8.65.1) decides WHEN
// and WHETHER; this module is the HOW — two injectable calls the
// runner hands the handler as deps.offerLoi:
//
//   getComps(address) -> {ok, bestCount, propertyType, bestAmounts} —
//     a fresh verified-comps pull through the Realie engine (realie-comps.js,
//     in-process, same call the Comps tab / Run Comps button makes).
//     The engine caches by address in Blobs, so a recent Run Comps
//     for the same address is a cache hit (0 tokens); a fresh pull
//     costs ~$0.15 on Realie on-demand. Never touches the PropertyReach
//     API 1,000 (total ban) — and never needs to: the data-api leg is
//     dead (pool 0) and the trigger does not use it.
//   sendLoi({...}) -> {ok} | {ok:false, code} — the existing LOI lane
//     (cc-email-loi-send.js, Mailgun), called in-process. The lane
//     enforces its own gates (listingVerified, pricing, suppression,
//     warmup/plan cap, touch dedupe, CRM LAO cross-check); this module
//     adds the pre-flight: the lane must be LIVE with a Mailgun key
//     and cap remaining, or the send is not attempted at all. Troy is
//     CC'd on every auto-sent LOI (TROY_CC_EMAIL below).
//
// Fail closed throughout: a missing runner secret, a non-live lane, a
// missing Mailgun key, a comps failure, or any throw returns
// {ok:false, ...} — the handler then sends the priced-offer text
// exactly as today and no LOI goes out. Nothing here flips MAIL_MODE
// (env only), never invents a number, never sends without the
// listingVerified flag the handler computed.
//
// Tests inject fakes via buildOfferLoi(log, lambdaEvent, {realieHandler,
// loiHandle, env}) — see standalone-build/tests/cc-offer-loi-test.js.

const TROY_CC_EMAIL = 'Troy00152@gmail.com'; // Troy's email — CC'd on every auto-sent LOI.

function buildOfferLoi(log, lambdaEvent, injected) {
  const deps = injected || {};
  const env = deps.env || process.env;
  const realieHandler = deps.realieHandler || require('./realie-comps.js').handler;
  const loiHandle = deps.loiHandle || require('./cc-email-loi-send.js')._test.handle;
  const say = (...a) => { try { (log || console.log)(...a); } catch (e) { /* logging never breaks the trigger */ } };

  // Fresh verified comps for one address. Returns the gates' inputs
  // only — bestCount (verified best list length) + propertyType +
  // bestAmounts (the best list's sold amounts, for the lot Land Value
  // average — computeLandValue in offer-loi.js).
  async function getComps(address) {
    try {
      const event = Object.assign({}, lambdaEvent || {}, {
        httpMethod: 'GET',
        headers: {},
        queryStringParameters: { address: String(address || '') },
      });
      const res = await realieHandler(event);
      let body = null;
      try { body = JSON.parse(res.body || '{}'); } catch (e) { body = null; }
      if (!res || res.statusCode !== 200 || !body || body.matched !== true || !body.comps) {
        return { ok: false, reason: 'comps_unavailable' };
      }
      const best = Array.isArray(body.comps.best) ? body.comps.best : [];
      const propertyType = body.property && body.property.propertyType != null
        ? String(body.property.propertyType) : '';
      const bestAmounts = best
        .map((b) => b && b.amount)
        .filter((a) => typeof a === 'number' && Number.isFinite(a) && a > 0);
      return { ok: true, bestCount: best.length, propertyType, bestAmounts, source: 'realie' };
    } catch (e) {
      say('cc-offer-loi: getComps failed: ' + (e && e.message ? e.message : e));
      return { ok: false, reason: 'comps_unavailable' };
    }
  }

  // One LOI through the existing lane. Pre-flight first (status must
  // read live + key + cap), then the send with Troy CC'd.
  async function sendLoi({ toEmail, ownerName, propertyAddress, offerAmount, listingVerified, contactId }) {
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

  return { getComps, sendLoi, troyCcEmail: TROY_CC_EMAIL };
}

module.exports = { buildOfferLoi, TROY_CC_EMAIL };
