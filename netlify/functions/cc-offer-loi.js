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
// OFFER GATE (r13 E/F/G): an offer number exists ONLY when the
// server-side gemini-comps payload itself is stampable approved ARV
// evidence — stampable===true, headlineProvenance 'exact3',
// exact3EvidenceComplete===true, >=3 anchors, no thin/pool/fallback/
// headline-held flags — AND the dedicated server listing check ran
// and returned 'not-found' (searched, no exact-address listing).
// SCREEN reads (thin/widened/pool/manual/import/stored numbers, a
// client-asserted listingVerified/stampable flag) NEVER authorize an
// offer: getOfferNumbers returns {ok:false, code:'screen_only'|
// 'listing_unverified'|'listed'|'comps_unavailable'} with screen
// numbers stripped entirely (no arv/mao/lao anywhere in the reply).
// Fail closed on every throw. Formulas are unchanged: MAO/LAO come
// from gemini-comps offerMath (tier x (ARV-repairs), LAO=70% MAO);
// repairs is an input ($30,000 houses / $0 lots by default), never
// evidence. verifyOffer() is the shared server-side gate the email
// LOI, mail LOI, dossier and buyer-blast lanes call — they re-derive
// evidence here instead of trusting anything the client sent.
//
// Tests inject fakes via buildOfferLoi(log, lambdaEvent,
// {geminiHandler, loiHandle, env}) — see
// standalone-build/tests/cc-offer-loi-test.js.

const freshness = require('./cc-evidence-freshness');

const TROY_CC_EMAIL = 'Troy00152@gmail.com'; // Troy's email — CC'd on the legacy email LOI lane.
const BOT_COMPS_BUDGET_MS = 15000;

// Flags that make a comps payload SCREEN-only, never offerable —
// however good the numbers look.
const SCREEN_FLAGS = ['doNotStamp', 'thin', 'poolDerived', 'ownedFallback',
  'poolAdjusted', 'closeMatchThin', 'headlineHeld', 'historicalHeadline',
  'quarantineHold', 'noAnchor', 'manualEdit'];

function houseNumber(addr) {
  const m = String(addr || '').trim().match(/^(\d+)\b/);
  return m ? m[1] : '';
}
// Address identity beyond the house number (server gate): evidence
// minted for 123 Main St must never authorize/display/send for
// 123 Oak St. Compare house number + first/last street-name tokens
// (suffix/directional/city/state/zip normalized away). A bare house
// number on either side is unverifiable identity — no match.
const STREET_SUFFIX = { street:'st', st:'st', avenue:'ave', ave:'ave', boulevard:'blvd',
  blvd:'blvd', drive:'dr', dr:'dr', road:'rd', rd:'rd', lane:'ln', ln:'ln',
  court:'ct', ct:'ct', place:'pl', pl:'pl', way:'way', terrace:'ter', ter:'ter',
  highway:'hwy', hwy:'hwy', parkway:'pkwy', pkwy:'pkwy', circle:'cir', cir:'cir',
  trail:'trl', trl:'trl' };
const DIRECTIONAL = { n:1, s:1, e:1, w:1, north:1, south:1, east:1, west:1,
  ne:1, nw:1, se:1, sw:1 };
function streetTokens(addr) {
  const head = String(addr || '').split(',')[0].toLowerCase()
    .replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter(Boolean);
  if (!head.length || !/^\d+$/.test(head[0])) return [];
  let toks = head.slice(1);
  const unitAt = toks.findIndex((t) => ['apt','unit','ste','suite','trlr'].includes(t));
  if (unitAt >= 0) toks = toks.slice(0, unitAt);
  const suffixAt = toks.findIndex((t, i) => i > 0 && STREET_SUFFIX[t]);
  if (suffixAt > 0) toks = toks.slice(0, suffixAt);
  return toks.filter((t) => !DIRECTIONAL[t]);
}
const STATE_NAMES = { alabama:'al',alaska:'ak',arizona:'az',arkansas:'ar',california:'ca',
  colorado:'co',connecticut:'ct',delaware:'de','district of columbia':'dc',florida:'fl',
  georgia:'ga',hawaii:'hi',idaho:'id',illinois:'il',indiana:'in',iowa:'ia',kansas:'ks',
  kentucky:'ky',louisiana:'la',maine:'me',maryland:'md',massachusetts:'ma',michigan:'mi',
  minnesota:'mn',mississippi:'ms',missouri:'mo',montana:'mt',nebraska:'ne',nevada:'nv',
  'new hampshire':'nh','new jersey':'nj','new mexico':'nm','new york':'ny',
  'north carolina':'nc','north dakota':'nd',ohio:'oh',oklahoma:'ok',oregon:'or',
  pennsylvania:'pa','rhode island':'ri','south carolina':'sc','south dakota':'sd',
  tennessee:'tn',texas:'tx',utah:'ut',vermont:'vt',virginia:'va',washington:'wa',
  'west virginia':'wv',wisconsin:'wi',wyoming:'wy' };
function cityStateZip(addr) {
  const raw = String(addr || '').toLowerCase();
  const zip = (raw.match(/\b(\d{5})(?:-\d{4})?\b/) || [])[1] || '';
  const parts = raw.replace(/\b\d{5}(?:-\d{4})?\b/g, ' ').split(',')
    .map((x) => x.trim()).filter(Boolean);
  let city = ''; let state = '';
  if (parts.length >= 2) {
    city = parts[1].replace(/[^a-z ]/g, ' ').split(/\s+/).filter(Boolean).join(' ');
    const tail = parts.slice(2).join(' ').trim();
    state = STATE_NAMES[tail] || ((tail.match(/\b([a-z]{2})\b/) || [])[1] || '');
    if (!Object.values(STATE_NAMES).includes(state)) state = '';
  }
  return { city, state, zip };
}
// r14 containment: full identity, mirroring frontend compAddrSameHouse —
// exact street tokens (not first/last) + city/state/ZIP must agree when
// both sides carry them; street-only on both sides is unproven identity.
// Same street in another city/state/ZIP can never inherit approval.
function addressesMatch(a, b) {
  if (!houseNumber(a) || houseNumber(a) !== houseNumber(b)) return false;
  const ta = streetTokens(a); const tb = streetTokens(b);
  if (!ta.length || ta.length !== tb.length) return false;
  if (!ta.every((t, i) => t === tb[i])) return false;
  const x = cityStateZip(a); const y = cityStateZip(b);
  if (x.city && y.city && x.city !== y.city) return false;
  if (x.state && y.state && x.state !== y.state) return false;
  if (x.zip && y.zip && x.zip !== y.zip) return false;
  if (!x.city && !y.city && !x.zip && !y.zip) return false;
  return true;
}
// Revocation is part of the one authority: revoked evidence is
// unapproved everywhere, not only in the email lane.
function approvalRevoked(ev) {
  if (!ev || typeof ev !== 'object') return false;
  if (ev.revoked === true || ev.approvalRevoked === true || ev.withdrawn === true) return true;
  if (String(ev.status || '').toLowerCase() === 'revoked') return true;
  const prov = ev.provenance || {};
  return prov.revoked === true || String(prov.status || '').toLowerCase() === 'revoked';
}

// ---- land evidence (Task C): a lot approval needs >=3 DISTINCT
// verified SOLD LAND anchors on the server payload itself — a
// stampable flag over residential anchors, or a subject carrying
// inherited beds/baths, is SCREEN. Each anchor: house-numbered
// address (not the subject), reported price, actual past sale date,
// sold status, identifiable source + record reference, and land
// identity (vacant/land/lot type, or no beds/baths/living sqft).
// Residential beds/baths on any anchor disqualify it as land.
const GENERIC_SOURCES = /^(verified feed|gemini live search|canonical.*|seed.*|feed|source|source not recorded|not recorded|unavailable|missing|unknown|n\/a)$/i;
function landAnchorOf(a, subjectAddr) {
  if (!a || typeof a !== 'object') return null;
  const address = String(a.address || '').trim();
  if (!houseNumber(address)) return null;
  if (houseNumber(address) === houseNumber(subjectAddr)
      && address.toLowerCase().replace(/[^a-z0-9]/g, '') === String(subjectAddr || '').toLowerCase().replace(/[^a-z0-9]/g, '')) return null;
  const amount = Number(a.amount != null ? a.amount : a.price);
  if (!(amount > 0)) return null;
  const date = a.date ? String(a.date).slice(0, 10) : '';
  if (!date || !(Date.parse(date + 'T12:00:00Z') <= Date.now() + 864e5)) return null;
  const status = String(a.soldStatus || a.saleStatus || a.listingStatus || a.status || '').toLowerCase();
  if (/active|pending|contingent|listed|for sale|asking|apprais|estimate|zestimate/.test(status)) return null;
  if (!(/sold|closed|recorded/.test(status) || a.sold === true)) return null;
  const source = String(a.source || '').trim();
  if (!source || GENERIC_SOURCES.test(source)) return null;
  const sourceRef = a.sourceRef || a.sourceRecordId || a.recordId || a.parcel || a.apn
    || a.mlsId || a.mlsNumber || a.deedRef || a.sourceUrl || null;
  if (!sourceRef) return null;
  if (Number(a.beds) > 0 || Number(a.baths) > 0) return null; // residential inheritance
  const type = String(a.propertyType || a.type || a.propType || '').toLowerCase();
  const landType = /vacant|land|\blot\b|acreage/.test(type);
  const noResidential = !(Number(a.beds) > 0) && !(Number(a.baths) > 0) && !(Number(a.sqft) > 0);
  if (!landType && !noResidential) return null;
  if (/single family|residential|condo|townhouse|duplex|multi/.test(type)) return null;
  return { address: address.slice(0, 200), amount: Math.round(amount), date,
    propertyType: String(a.propertyType || a.type || 'Vacant Land').slice(0, 60),
    source: source.slice(0, 120), sourceRef: String(sourceRef).slice(0, 300),
    soldStatus: 'sold' };
}
function verifiedLandAnchors(b, subjectAddr) {
  const rows = Array.isArray(b && b.best3) ? b.best3
    : (Array.isArray(b && b.anchors) ? b.anchors : []);
  const seen = new Set(); const out = [];
  for (const r of rows) {
    const a = landAnchorOf(r, subjectAddr);
    if (!a) continue;
    const k = a.address.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (seen.has(k)) continue;
    seen.add(k); out.push(a);
  }
  return out;
}
// Minted-evidence land check for downstream readers (hl/cc-client/
// email/mail/buyer/dossier/deals): lot evidence must carry the
// landAnchors summary minted here — legacy/forged lot evidence
// without it is SCREEN until re-derived.
function landEvidenceComplete(ev) {
  if (!ev || ev.isLot !== true) return false;
  const rows = Array.isArray(ev.landAnchors) ? ev.landAnchors : [];
  const seen = new Set(); let n = 0;
  for (const a of rows) {
    if (!a || !houseNumber(a.address) || !(Number(a.amount) > 0) || !a.date
        || !String(a.source || '').trim() || !String(a.sourceRef || '').trim()
        || Number(a.beds) > 0 || Number(a.baths) > 0) continue;
    const k = String(a.address).toLowerCase().replace(/[^a-z0-9]/g, '');
    if (seen.has(k)) continue;
    seen.add(k); n++;
  }
  return n >= 3 && ev.landEvidenceComplete === true;
}

// THE one downstream authority check (Task C): every lane that
// states/sends a number re-validates minted evidence through this
// exact predicate — complete exact3 + listing not-found + fresh
// (12h MLS cycle, future fails) + trio/address/isLot/repairs match
// + land anchors for lots. gate.ok alone is never approval.
// expected: {address, arv, mao, lao, offerAmount, isLot, repairs, nowMs}
function evidenceComplete(ev, expected) {
  const x = expected || {};
  if (!ev || typeof ev !== 'object' || approvalRevoked(ev)) return false;
  if (ev.approved !== true || ev.stampable !== true) return false;
  if (ev.headlineProvenance !== 'exact3' || ev.exact3EvidenceComplete !== true) return false;
  if (!(Number(ev.anchorCount) >= 3) || ev.listingStatus !== 'not-found') return false;
  if (typeof ev.isLot !== 'boolean') return false;
  if (ev.repairs == null || !Number.isFinite(Number(ev.repairs)) || Number(ev.repairs) < 0) return false;
  if (ev.isLot && Number(ev.repairs) !== 0) return false;
  if (ev.isLot && !landEvidenceComplete(ev)) return false;
  if (!(Number(ev.arv) > 0) || !(Number(ev.mao) > 0) || !(Number(ev.lao) > 0)) return false;
  if (!(Number(ev.lao) <= Number(ev.mao) && Number(ev.mao) <= Number(ev.arv))) return false;
  const prov = ev.provenance;
  if (!prov || String(prov.source || '').trim().toLowerCase() !== 'gemini-comps-server') return false;
  if (!String(prov.actor || '').trim()) return false;
  if (!freshness.approvalFresh(ev.checkedAt, x.nowMs)) return false;
  if (!freshness.approvalFresh(prov.checkedAt, x.nowMs)) return false;
  if (!houseNumber(ev.propertyAddress)) return false;
  if (x.address && !addressesMatch(ev.propertyAddress, x.address)) return false;
  for (const k of ['arv', 'mao', 'lao']) {
    if (x[k] != null && Math.round(Number(ev[k])) !== Math.round(Number(x[k]))) return false;
  }
  if (x.offerAmount != null && Math.round(Number(ev.lao)) !== Math.round(Number(x.offerAmount))) return false;
  if (typeof x.isLot === 'boolean' && ev.isLot !== x.isLot) return false;
  if (x.repairs != null && Math.round(Number(ev.repairs)) !== Math.round(Number(x.repairs))) return false;
  return true;
}

// Pure validator: is this SERVER-generated gemini-comps payload +
// dedicated listing result stampable approved ARV evidence for
// `address`? Returns {approved:true, evidence} or
// {approved:false, code, reason}. Never call this on client input —
// a client can forge every field; callers must pass the payload they
// just got from gemini-comps in-process (getOfferNumbers does).
function approvedEvidenceFromComps(b, listing, address, expected) {
  const no = (code, reason) => ({ approved: false, code, reason });
  if (!b || b.status !== 'ok') return no('comps_unavailable', 'comps status not ok');
  const arv = Number(b.arv); const mao = Number(b.mao); const lao = Number(b.lao);
  if (!(arv > 0) || !(mao > 0) || !(lao > 0) || lao > mao || mao > arv) {
    return no('comps_unavailable', 'arv/mao/lao missing or inconsistent');
  }
  // Lot / repairs completeness (r13-B): isLot must be an explicit
  // boolean, repairs a finite non-negative input, a lot carries
  // $0 repairs, and both must match what was requested — a house
  // payload can never approve a lot LOI (or vice versa), and an
  // incomplete payload is SCREEN, never offerable.
  if (typeof b.isLot !== 'boolean') return no('screen_only', 'isLot missing/not boolean (incomplete)');
  const repairsNum = Number(b.repairs);
  if (b.repairs == null || !Number.isFinite(repairsNum) || repairsNum < 0) {
    return no('screen_only', 'repairs missing/invalid (incomplete)');
  }
  if (b.isLot && repairsNum !== 0) return no('screen_only', 'lot with non-zero repairs (inconsistent)');
  if (expected && typeof expected.isLot === 'boolean' && b.isLot !== expected.isLot) {
    return no('screen_only', 'isLot mismatch vs request (lot/house confusion)');
  }
  if (expected && expected.repairs != null
      && Math.round(repairsNum) !== Math.round(Number(expected.repairs))) {
    return no('screen_only', 'repairs mismatch vs request (formula input changed)');
  }
  if (listing && (listing.listed === true || listing.status === 'listed')) {
    return no('listed', 'dedicated listing check: listed');
  }
  if (b.listing && (b.listing.listed === true || b.listing.status === 'listed')) {
    return no('listed', 'comps listing gate: listed');
  }
  if (!listing || listing.status !== 'not-found') {
    return no('listing_unverified',
      'server listing check did not return not-found (got '
      + ((listing && listing.status) || 'none') + ') — unknown is not cleared');
  }
  if (b.stampable !== true) return no('screen_only', 'payload stampable !== true (SCREEN)');
  if (b.headlineProvenance !== 'exact3') {
    return no('screen_only', 'headlineProvenance is not exact3: ' + (b.headlineProvenance || 'none'));
  }
  if (b.exact3EvidenceComplete !== true) {
    return no('screen_only', 'exact3EvidenceComplete !== true (unverified anchors)');
  }
  const anchorCount = Number(b.anchorCount != null ? b.anchorCount
    : (Array.isArray(b.best3) ? b.best3.length : 0));
  if (!(anchorCount >= 3)) return no('screen_only', 'anchorCount < 3');
  for (const f of SCREEN_FLAGS) {
    if (b[f]) return no('screen_only', 'screen flag set: ' + f);
  }
  const subjAddr = b.subject && b.subject.address;
  if (!subjAddr || !houseNumber(subjAddr) || !houseNumber(address)) {
    return no('screen_only', 'subject address missing (incomplete, wrong-house unverifiable)');
  }
  if (!addressesMatch(address, subjAddr)) {
    return no('screen_only', 'subject address mismatch (wrong house)');
  }
  // Land: verified sold LAND anchors + no residential inheritance
  // on the subject. Stampable-over-houses can never approve a lot.
  let landAnchors = null;
  if (b.isLot) {
    const subj = b.subject || {};
    if (Number(subj.beds) > 0 || Number(subj.baths) > 0) {
      return no('screen_only', 'lot subject carries inherited beds/baths (residential record)');
    }
    landAnchors = verifiedLandAnchors(b, address);
    if (landAnchors.length < 3) {
      return no('screen_only', 'lot approval needs >=3 verified sold land anchors (got '
        + landAnchors.length + ') — residential/unverified anchors never approve land');
    }
  }
  // r13-C freshness: checkedAt starts the one-publication-cycle
  // clock (governing: MLS listing, 12h). expected.nowMs is
  // server/test-only time injection, never request-body supplied.
  const checkedAt = expected && Number.isFinite(Number(expected.nowMs))
    ? Number(expected.nowMs) : Date.now();
  const stamp = freshness.approvalFreshnessStamp(checkedAt);
  return {
    approved: true,
    evidence: {
      approved: true,
      valuationApproved: true, // canonical server approved flag (r14)
      stampable: true,
      source: 'gemini-comps-server',
      actor: 'cc-offer-loi',
      headlineProvenance: 'exact3',
      exact3EvidenceComplete: true,
      anchorCount,
      arv: Math.round(arv), mao: Math.round(mao), lao: Math.round(lao),
      repairs: Number(b.repairs) || 0,
      isLot: b.isLot === true,
      ...(b.isLot ? { landEvidenceComplete: true, landAnchors } : {}),
      propertyAddress: String(address || '').slice(0, 200),
      listingStatus: 'not-found',
      engineVersion: b.engineVersion || null,
      checkedAt,
      expiresAt: stamp.expiresAt,
      freshness: stamp,
      // Provenance wrapper shape shared with cc-workflow-engine /
      // cc-enroll-api (r13-F): non-manual source + actor + evidence
      // + checkedAt. Manual/import/stored can never mint this.
      provenance: {
        source: 'gemini-comps-server',
        actor: 'cc-offer-loi',
        evidence: {
          ref: 'gemini-comps:exact3',
          summary: 'stampable exact3 verified-sold anchors; listing check not-found',
          status: 'approved',
          address: String(address || '').slice(0, 200),
          checkedAt,
        },
        checkedAt,
        expiresAt: stamp.expiresAt,
      },
    },
  };
}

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
  // Returns offerable numbers ONLY on stampable approved evidence
  // (see approvedEvidenceFromComps); SCREEN reads return ok:false
  // with the screen numbers nested, never offerable.
  async function getOfferNumbers(address, opts) {
    const o = opts || {};
    const addr = String(address || '').trim();
    if (!addr) return { ok: false, code: 'comps_unavailable', reason: 'no-address' };
    const budgetMs = Math.max(5000, Math.min(20000, Number(o.budgetMs) || BOT_COMPS_BUDGET_MS));
    const isLot = o.isLot === true;
    // Repairs is an underwriting input, not evidence: bounded, and
    // the MAO/LAO formula itself stays server-side in gemini-comps.
    let repairs = isLot ? 0 : 30000;
    if (o.repairs != null && Number.isFinite(Number(o.repairs))) {
      repairs = Math.max(0, Math.min(500000, Math.round(Number(o.repairs))));
      if (isLot) repairs = 0;
    }
    // Hard deadline (r13-B): a comps/listing call that resolves
    // after the deadline is discarded — approval can never land
    // late and authorize a send after a timeout. opts.timeoutMs is
    // server/test-only (never request-body supplied in lanes).
    const timeoutMs = Math.max(10, Math.min(25000,
      Number(o.timeoutMs) > 0 ? Number(o.timeoutMs) : budgetMs));
    let timer = null;
    const deadline = new Promise((resolve) => {
      timer = setTimeout(() => resolve('__timeout__'), timeoutMs);
      if (timer.unref) timer.unref();
    });
    try {
      const raced = await Promise.race([Promise.all([
        geminiCall({
          subject: { address: addr, isLot },
          repairs,
          budgetMs,
        }).catch((e) => ({ statusCode: 0, body: null, error: e })),
        geminiCall({
          mode: 'listing',
          subject: { address: addr },
          budgetMs,
        }).catch((e) => ({ statusCode: 0, body: null, error: e })),
      ]), deadline]);
      if (timer) clearTimeout(timer);
      if (raced === '__timeout__') {
        say('cc-offer-loi: offer gate timeout after ' + timeoutMs + 'ms — no approval, no send');
        return { ok: false, code: 'approval_timeout',
          reason: 'server approval timed out; late results are discarded',
          listing: { status: 'not-checked', listed: false }, screen: null };
      }
      const [compsRes, listingRes] = raced;

      const listing = (listingRes.body && listingRes.body.listing) || null;
      const b = compsRes.body;
      const verdict = approvedEvidenceFromComps(b, listing, addr, { isLot, repairs, nowMs: o.nowMs });
      if (!verdict.approved) {
        say('cc-offer-loi: offer gate blocked code=' + verdict.code
          + ' reason=' + verdict.reason + ' http=' + compsRes.statusCode);
        // Server gate: unapproved ARV/MAO/LAO are stripped from
        // every response — no screen trio rides along for display,
        // copy or export. Only the verdict + reason survive.
        const screen = (b && b.status === 'ok' && Number(b.arv) > 0) ? {
          stampable: false,
          headlineProvenance: b.headlineProvenance || null,
          pricingWithheld: true,
          label: 'SCREEN — not approved, cannot offer',
        } : null;
        return {
          ok: false, code: verdict.code, reason: verdict.reason,
          listing: listing || { status: 'not-checked', listed: false },
          screen,
        };
      }
      const ev = verdict.evidence;
      return {
        ok: true,
        valuationApproved: true, // canonical server approved flag (r14)
        source: 'gemini',
        mode: b.mode || null,
        arv: ev.arv, mao: ev.mao, lao: ev.lao,
        repairs: ev.repairs,
        isLot: ev.isLot,
        confidence: b.confidence || 'low',
        listing,
        stampable: true,
        headlineProvenance: 'exact3',
        evidence: ev,
        pricingEvidence: ev,
        pricingProvenance: ev.provenance,
      };
    } catch (e) {
      if (timer) clearTimeout(timer);
      say('cc-offer-loi: getOfferNumbers failed: ' + (e && e.message ? e.message : e));
      return { ok: false, code: 'comps_unavailable' };
    }
  }

  // Shared server-side offer gate for the LOI/email/mail/dossier/
  // blast lanes: re-derive stampable approved evidence for the
  // address NOW and (when offerAmount is given) require it to equal
  // the server LAO exactly. Client listingVerified/stampable/stored
  // numbers are never consulted. opts: {repairs, isLot, budgetMs,
  // matchArv} — matchArv checks the approved ARV instead of the LAO
  // (buyer-blast ARV claim). Returns {ok:true, evidence, numbers} |
  // {ok:false, code, reason, screen}.
  async function verifyOffer(address, offerAmount, opts) {
    const o = opts || {};
    const numbers = await getOfferNumbers(address, o);
    if (!numbers.ok) return numbers;
    if (o.matchArv != null && Math.round(Number(o.matchArv)) !== numbers.arv) {
      return { ok: false, code: 'arv_mismatch',
        reason: 'claimed ARV does not match server approved ARV',
        screen: null };
    }
    if (offerAmount != null && Math.round(Number(offerAmount)) !== numbers.lao) {
      return { ok: false, code: 'offer_mismatch',
        reason: 'offerAmount does not equal server LAO from approved ARV',
        screen: null };
    }
    return { ok: true, evidence: numbers.evidence, numbers };
  }

  // Legacy email LOI lane (compat only — see header). Unchanged gates:
  // pre-flight status must read live + key + cap, Troy CC'd.
  async function sendLoi({ toEmail, ownerName, propertyAddress, offerAmount, contactId, repairs, isLot }) {
    // listingVerified from any caller is IGNORED (r13): the offer
    // must re-derive stampable approved evidence server-side and
    // equal the server LAO before the email lane is even touched.
    // (The email lane re-derives again — defense in depth.)
    if (!loiHandle) return { ok: false, code: 'loi_lane_unavailable' };
    const secret = String((env.CC_LOI_RUNNER_SECRET || '')).trim();
    if (!secret) return { ok: false, code: 'loi_runner_secret_missing' };
    const gate = await verifyOffer(propertyAddress, offerAmount, { repairs, isLot });
    if (!gate.ok) return { ok: false, code: gate.code || 'screen_only', reason: gate.reason || null };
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
          repairs, isLot: isLot === true,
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

  return { getOfferNumbers, verifyOffer, sendLoi, troyCcEmail: TROY_CC_EMAIL };
}

// Convenience for lanes that only need the gate: build a verifier
// with an optionally injected gemini handler (tests). Production
// callers pass nothing and get the real in-process gemini-comps.
function verifyOfferServer(address, offerAmount, opts, injected) {
  return buildOfferLoi(null, null, injected || {}).verifyOffer(address, offerAmount, opts);
}

module.exports = {
  buildOfferLoi, verifyOfferServer, approvedEvidenceFromComps,
  evidenceComplete, landEvidenceComplete, verifiedLandAnchors,
  addressesMatch, streetTokens, approvalRevoked,
  TROY_CC_EMAIL, BOT_COMPS_BUDGET_MS,
};
