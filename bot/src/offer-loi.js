'use strict';

// offer-loi.js — the AUTO-LOI trigger (Dec 3, 2026, Troy, voice: when a
// seller says "make me an offer", the bot AUTOMATICALLY sends them the
// LOI — no waiting for Troy, no manual send. Troy's instruction IS the
// approval for the auto-send; no per-LOI approval is needed once the
// gates hold).
//
// The trigger lives at handler step 8.65.1, inside the priced-offer
// path: it fires ONLY on an explicit written-offer ask (isOfferAsk —
// narrower than isPriceAsk, which also matches "what's your offer" /
// "how much will you give me" and only ever earns the LAO text reply).
// The LOI itself goes out through the existing LOI lane
// (cc-email-loi-send.js via the runner's deps.offerLoi) — this module
// never sends mail, never calls a vendor, never invents a number.
//
// GATES — all must hold or NO LOI sends and the bot does whatever it
// does today (priced-offer text when a verified price is on file, else
// the strike/model flow). No invented fallback reply, ever:
//   1. Verified comps — for a HOUSE, a verified price on file
//      (MAO/LAO/ARV + listing-verified marker, the stamped product
//      of a Run Comps that had 3+ verified comps) AND a fresh comps
//      pull whose best list still holds 3+ verified comps. Fewer
//      than 3 = no LOI. For a LOT (flag on), the fresh pull must hold
//      3+ sold-lot comps and the land path prices itself — no house
//      MAO/LAO is required, or wanted, on file.
//   2. Listing status — the listing-verified marker on the contact
//      (listed-first hard lock). The LOI lane re-checks
//      listingVerified === true before sending; an unverified /
//      unknown / listed status never clears.
//   3. House vs lot (Dec 3 hard lock, same as the comps engine): the
//      fresh comps subject must carry a KNOWN property type. A lot /
//      vacant-land type HOLDS by default — lot auto-sends stay held
//      until the comps-engine lot auto-detect fix is LIVE + VERIFIED,
//      which is what `lotAutoSendEnabled` (config, env
//      LOT_AUTO_SEND_ENABLED, default false) marks. A MISSING property
//      type HOLDS too, flag or no flag — never silently send a
//      house-priced LOI on a lot. Holds are flagged with the
//      `offer-loi-hold` tag (best-effort, no DND, no silence) so Troy
//      can see them. With the flag on, a lot takes the LAND path:
//      Land Value = average of the 3 best sold-lot comps, offer =
//      buyer pay price − Troy's target fee (land doctrine, Oct 11:
//      no house MAO tiers, no repairs; no buyer price on file = no
//      offer, buyer needed first).
//   4. Seller email — a valid email on the contact. The LOI is an
//      email; without an address there is nothing to send to.
//
// The offer figure: HOUSE — ALWAYS the on-file verified LAO (the
// opening offer, same number the priced-offer text states). The
// trigger never recomputes house pricing: a fresh-comps LAO could
// differ from the stamped LAO the LOI lane cross-checks against the
// CRM, and the lane refuses a mismatch (409) — so fresh comps gate,
// they never price. LOT (flag on only) — the land offer, buyer pay
// price − target fee. The lane's CRM-LAO cross-check still applies:
// it only fires when a CRM LAO exists, so a lot with no LAO on file
// passes it, and a lot carrying a stale house-math LAO is refused
// fail-closed (offer_mismatch) until the lot fix re-stamps land
// pricing onto the contact.

const { contactListingVerified, customFieldValue } = require('./hl');

const OFFER_LOI_HOLD_TAG = 'offer-loi-hold';
const OFFER_LOI_SENT_TAG = 'loi-auto-sent';

// Explicit written-offer asks. Narrow by design: "what's your offer"
// and "how much" ask for the NUMBER (priced-offer text only, no LOI);
// these ask for the offer IN WRITING. The "and" typo variant is
// covered ("Make me and offer" — the Nov 13 live miss).
const OFFER_ASK_PATTERNS = [
  /\bmake (me |us )?(an?|and|the)? ?offer\b/,
  /\b(give|send|shoot) (me |us )?(an?|your|the)? ?offer\b/,
  /\bsend (me |us )?(the )?loi\b/,
  /\bput (it|the offer|your offer|an offer) in writing\b/,
  /\bput (an? )?offer in writing\b/,
];

function normalizeOfferText(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s']/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function isOfferAsk(text) {
  const t = normalizeOfferText(text);
  return OFFER_ASK_PATTERNS.some((re) => re.test(t));
}

function validEmail(e) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(e || '').trim());
}

function contactEmail(contact) {
  if (!contact) return '';
  const raw = contact.email || contact.emailAddress || '';
  return String(raw || '').trim();
}

function contactOwnerName(contact) {
  if (!contact) return '';
  const name = String(contact.name || '').trim();
  if (name) return name;
  const first = String(contact.firstName || '').trim();
  const last = String(contact.lastName || '').trim();
  return [first, last].filter(Boolean).join(' ').trim();
}

// Land math (Dec 3, 2026, lot gate — land doctrine, Oct 11,
// land-comp-prompt.md): Land Value = average of the 3 best verified
// sold-lot comps. The offer runs BACKWARDS from the buyer: offer =
// buyer's pay price − Troy's target fee (typical land fees $5K–$10K).
// No house MAO tiers, no repairs — never run the house formula on a
// parcel. Null when the amounts cannot price 3 comps (thin or
// unpriced) — the gate holds instead of forcing a number.
function computeLandValue(bestAmounts) {
  const amounts = (Array.isArray(bestAmounts) ? bestAmounts : [])
    .filter((a) => typeof a === 'number' && Number.isFinite(a) && a > 0)
    .slice(0, 3);
  if (amounts.length < 3) return null;
  return Math.round(amounts.reduce((s, a) => s + a, 0) / amounts.length);
}

// The buyer's pay price for this lot, from the contact (field ID when
// set, else a 'buyer price' / 'buyer pay' key/name match). Null when
// none is on file — and a null buyer price means NO lot offer, ever
// (land doctrine: buyer first, then fill the order). Note the HL API
// returns customFields as {id, value} only, so the key/name fallback
// can never match in production: the lot fix (or a wiring step) must
// stamp the buyer price under BUYER_PRICE_FIELD_ID for the land path
// to price.
function contactBuyerPrice(contact, config) {
  if (!contact) return null;
  return customFieldValue(contact, config && config.buyerPriceFieldId, ['buyer price', 'buyer pay']);
}

// House vs lot, from the comps subject's propertyType (Realie:
// 'Single Family' / 'Multi-Family' / 'Condo', or '' when the record
// is not residential — vacant land returns ''). Anything that is not
// a KNOWN house type is 'unknown' and HOLDS: an unrecognized type is
// never assumed to be a house.
function classifyPropertyType(propertyType) {
  const raw = String(propertyType || '').trim();
  if (!raw) return 'unknown';
  const up = raw.toUpperCase();
  if (up.includes('VACANT') || up.includes('LAND') || /\bLOT\b/.test(up)) return 'lot';
  if (
    up.includes('SINGLE') || up.includes('RESIDENCE') || up.includes('RESIDENTIAL')
    || up.includes('CONDO') || up.includes('TOWNHOUSE') || up.includes('TOWN HOUSE')
    || up.includes('MULTI') || up.includes('DUPLEX') || up.includes('TRIPLEX')
    || up.includes('FOURPLEX') || up.includes('APARTMENT')
  ) return 'house';
  return 'unknown';
}

// Pure gate evaluation. verifiedPrice is the on-file verified price
// ({lao, mao, arv} from getVerifiedPrice, or null — a lot needs none).
// comps is the fresh pull ({ok, bestCount, propertyType, bestAmounts})
// from deps.offerLoi.getComps, or null when the pull failed.
// lotAutoSendEnabled marks the comps-engine lot auto-detect fix as
// LIVE + VERIFIED (config, env LOT_AUTO_SEND_ENABLED, default false —
// lots hold until then). lotTargetFee is Troy's target land fee in
// dollars (config, env LOT_TARGET_FEE); buyerPrice is the buyer's pay
// price for this lot (contactBuyerPrice, or null). Returns
// {ok:true, offerAmount, ...} or {ok:false, reason} — the reason names
// the blocking gate.
function evaluateOfferLoiGates({ verifiedPrice, comps, contact, config, sellerEmail, lotAutoSendEnabled, lotTargetFee, buyerPrice }) {
  if (!sellerEmail || !validEmail(sellerEmail)) return { ok: false, reason: 'missing_seller_email' };
  if (!contactListingVerified(contact, config)) return { ok: false, reason: 'listing_unverified' };
  if (!comps || !comps.ok) return { ok: false, reason: 'comps_unavailable' };
  if (!comps.bestCount || comps.bestCount < 3) return { ok: false, reason: 'thin_comps' };
  const kind = classifyPropertyType(comps.propertyType);
  if (kind === 'lot') {
    // LOT — held until the comps-engine lot auto-detect fix is live +
    // verified (the flag IS that marker). With the flag on, the fresh
    // pull is trusted to be sold-LOT comps: the detect is what makes
    // them lot comps — before it lands, Realie returns house comps
    // for a lot address, so the flag must never be on early.
    if (!lotAutoSendEnabled) return { ok: false, reason: 'lot_hold', propertyKind: kind };
    const landValue = computeLandValue(comps.bestAmounts);
    if (landValue === null) return { ok: false, reason: 'lot_comps_unpriced', propertyKind: kind };
    if (buyerPrice === null || buyerPrice === undefined || !(buyerPrice > 0)) return { ok: false, reason: 'lot_no_buyer_price', propertyKind: kind, landValue };
    const fee = Number(lotTargetFee);
    if (!Number.isFinite(fee) || fee <= 0) return { ok: false, reason: 'lot_no_fee', propertyKind: kind, landValue };
    const offerAmount = Math.round(buyerPrice - fee);
    if (!(offerAmount > 0)) return { ok: false, reason: 'lot_offer_nonpositive', propertyKind: kind, landValue };
    return { ok: true, propertyKind: kind, bestCount: comps.bestCount, landValue, buyerPrice, fee, offerAmount };
  }
  if (kind !== 'house') return { ok: false, reason: 'property_type_unknown', propertyKind: kind };
  if (!verifiedPrice) return { ok: false, reason: 'no_verified_price' };
  return {
    ok: true,
    propertyKind: kind,
    bestCount: comps.bestCount,
    offerAmount: verifiedPrice.lao,
    lao: verifiedPrice.lao,
    mao: verifiedPrice.mao,
    arv: verifiedPrice.arv,
  };
}

module.exports = {
  isOfferAsk,
  classifyPropertyType,
  evaluateOfferLoiGates,
  computeLandValue,
  contactBuyerPrice,
  contactEmail,
  contactOwnerName,
  validEmail,
  OFFER_LOI_HOLD_TAG,
  OFFER_LOI_SENT_TAG,
};
