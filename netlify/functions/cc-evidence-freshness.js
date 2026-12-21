'use strict';

// cc-evidence-freshness.js — r13 Part C: evidence freshness policy.
//
// RULE (source-based, no arbitrary TTL): a stored check stops
// representing its source once that source has published again.
// Evidence therefore expires after ONE publication cycle of its
// most volatile component. Composite approval evidence (stampable
// exact3 ARV + listing 'not-found') is governed by its shortest
// cycle; expiry never deletes numbers — they downgrade to SCREEN /
// requalification-required until re-derived server-side
// (cc-offer-loi verifyOffer/getOfferNumbers, stampPricing).
//
// Cadences (documented source cycles, Dec 20 2026 research):
//  - mls-listing (12h): NAR IDX policy requires the MLS feed and
//    every display fed from it to refresh at least every 12 hours;
//    listing status can change intraday, so a 'not-found' check is
//    only representative until the next guaranteed republication.
//  - county-recorder-deed-index (daily): recorder/deed data is
//    published daily (e.g. ATTOM recorder/assessor tables update
//    daily Mon-Fri; county instruments post within days of
//    recordation). A specific recorded deed is an immutable
//    historical fact and never expires as a fact (deed-record);
//    what expires daily is anchor-set COMPLETENESS — 'no newer
//    recorded sale exists' is only true until the next daily index.
//  - county-monthly-batch (1 calendar month): counties/vendors
//    that publish parcel/ownership/AVM batches monthly (monthly
//    GIS appends; AVM tables monthly) — one monthly cycle.
//  - county-assessor-annual-roll (1 calendar year): tax roll /
//    assessed values / parcel characteristics publish on the
//    annual roll (assessor tax roll annually, rolling by county;
//    NC counties upload parcels to NC OneMap at least every
//    6 months, values reset on reappraisal) — one annual cycle
//    for subject facts/appraised value.
//  - unknown/undeclared cadence: fail closed at the shortest
//    approval cycle (mls-listing). A caller-declared longer
//    cadence NEVER extends approval evidence: approval always
//    contains the listing component, so approvalFreshness() takes
//    no cadence argument.
//
// checkedAt in the future is not fresh (forged or clock-skewed
// evidence must not mint a longer validity window). No skew
// allowance: server-minted evidence and its readers share the
// server clock; tests inject nowMs explicitly.

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

const CADENCES = {
  'mls-listing': {
    label: 'MLS/portal listing status',
    cycle: '12h',
    basis: 'NAR IDX policy: MLS feed + displays refresh at least every 12 hours',
    add: (t) => t + 12 * HOUR_MS,
  },
  'county-recorder-deed-index': {
    label: 'County recorder / deed index (new-sale completeness)',
    cycle: 'daily',
    basis: 'Recorder/deed tables publish daily (Mon-Fri); instruments post within days of recordation',
    add: (t) => t + DAY_MS,
  },
  'deed-record': {
    label: 'Recorded deed fact (price/date/parcel of a recorded sale)',
    cycle: 'immutable',
    basis: 'A recorded deed is a historical fact; it does not expire (comp recency windows govern relevance, not freshness)',
    add: () => null, // never expires as a fact
  },
  'county-monthly-batch': {
    label: 'County monthly batch (parcel/ownership/AVM batch publishers)',
    cycle: 'monthly',
    basis: 'Monthly GIS/ownership appends and monthly AVM tables publish once per calendar month',
    add: (t) => addCalendar(t, { months: 1 }),
  },
  'county-assessor-annual-roll': {
    label: 'County assessor annual roll (subject facts / appraised value)',
    cycle: 'annual',
    basis: 'Assessor tax roll publishes annually (rolling by county); NC parcel uploads at least every 6 months',
    add: (t) => addCalendar(t, { years: 1 }),
  },
};

// Components that make up stampable approval evidence, most
// volatile first. Governing component = shortest cycle.
const APPROVAL_COMPONENTS = [
  'mls-listing',
  'county-recorder-deed-index',
  'county-assessor-annual-roll',
];
const GOVERNING_COMPONENT = 'mls-listing';

function addCalendar(t, { months = 0, years = 0 }) {
  const d = new Date(t);
  const day = d.getUTCDate();
  d.setUTCFullYear(d.getUTCFullYear() + years, d.getUTCMonth() + months, 1);
  // Clamp to the target month's last day (Jan 31 + 1mo -> Feb 28/29).
  const lastDay = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, lastDay));
  return d.getTime();
}

function cadenceOf(kind) {
  return CADENCES[kind] || CADENCES[GOVERNING_COMPONENT]; // unknown -> fail closed
}

// Expiry instant for one component checked at checkedAt.
// null = never expires (deed-record fact). NaN checkedAt -> null
// here; freshness() below rejects missing checkedAt outright.
function expiresAtFor(checkedAt, kind) {
  const at = Number(checkedAt);
  if (!Number.isFinite(at) || at <= 0) return null;
  return cadenceOf(kind).add(at);
}

// freshness(checkedAt, kind, nowMs) ->
//   {fresh, reason:'fresh'|'expired'|'future-checkedAt'|'missing-checkedAt',
//    checkedAt, expiresAt, kind, cycle}
function freshness(checkedAt, kind, nowMs) {
  const at = Number(checkedAt);
  const now = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
  const k = CADENCES[kind] ? kind : GOVERNING_COMPONENT;
  if (!Number.isFinite(at) || at <= 0) {
    return { fresh: false, reason: 'missing-checkedAt', checkedAt: null, expiresAt: null, kind: k, cycle: CADENCES[k].cycle };
  }
  const expiresAt = expiresAtFor(at, k);
  if (at > now) {
    return { fresh: false, reason: 'future-checkedAt', checkedAt: at, expiresAt, kind: k, cycle: CADENCES[k].cycle };
  }
  if (expiresAt != null && now >= expiresAt) {
    return { fresh: false, reason: 'expired', checkedAt: at, expiresAt, kind: k, cycle: CADENCES[k].cycle };
  }
  return { fresh: true, reason: 'fresh', checkedAt: at, expiresAt, kind: k, cycle: CADENCES[k].cycle };
}

// Approval evidence always contains the listing component, so its
// freshness is governed by the 12h MLS cycle regardless of any
// cadence a stored record claims for itself.
function approvalFreshness(checkedAt, nowMs) {
  return freshness(checkedAt, GOVERNING_COMPONENT, nowMs);
}
function approvalFresh(checkedAt, nowMs) {
  return approvalFreshness(checkedAt, nowMs).fresh;
}

// Stamp block minted with approval evidence (cc-offer-loi): every
// component's own expiry, so a reader can see WHY it expired and
// what revalidation must re-check (listing first; deed facts stand).
function approvalFreshnessStamp(checkedAt) {
  const at = Number(checkedAt);
  return {
    policy: 'one-publication-cycle',
    checkedAt: at,
    governing: GOVERNING_COMPONENT,
    expiresAt: expiresAtFor(at, GOVERNING_COMPONENT),
    components: APPROVAL_COMPONENTS.map((kind) => ({
      kind,
      cycle: CADENCES[kind].cycle,
      expiresAt: expiresAtFor(at, kind),
    })),
    revalidate: 're-derive server-side (cc-offer-loi verifyOffer/getOfferNumbers); expired evidence is SCREEN until then',
  };
}

module.exports = {
  CADENCES,
  APPROVAL_COMPONENTS,
  GOVERNING_COMPONENT,
  expiresAtFor,
  freshness,
  approvalFreshness,
  approvalFresh,
  approvalFreshnessStamp,
};
