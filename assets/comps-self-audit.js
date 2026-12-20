/*
 * comps-self-audit.js — measurable AI self-audit / learning module for comps.
 *
 * LOCAL / PURE MODULE. Browser + Node compatible (UMD).
 *
 * Hard boundaries (locked, Dec 20 2026):
 *  - This module NEVER computes or changes ARV / MAO / LAO, formulas, tiers,
 *    or accuracy thresholds. Values passed in are passed through unchanged;
 *    it only labels their status and audits the evidence behind them.
 *  - No paid APIs, no network, no fabricated data. Missing evidence is
 *    reported as missing — never filled in.
 *  - Realie is disconnected ($0): a comp sourced from Realie (or any
 *    estimate/model/AI source) is flagged questionable, not trusted.
 *  - Learning records ONLY verified resale outcomes. Unverified outcomes
 *    are rejected from the ledger, not stored as learning data.
 *  - Rule changes are PROPOSALS ONLY. This module has no apply path:
 *    every proposal requires Troy's approval and a separate, tested,
 *    human-directed implementation. Nothing here silently changes a rule.
 *
 * All core functions are pure (inputs are never mutated). Persistence is
 * via injected storage (localStorage-compatible) so it is testable in Node
 * and safe when storage is unavailable/corrupt/full.
 */
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.CompsSelfAudit = api;
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var VERSION = '2026-12-20.1';
  var LEDGER_VERSION = 1;
  var DEFAULT_STORAGE_KEY = 'cc-comps-self-audit-ledger-v1';

  /* ------------------------------------------------------------------ *
   * Valuation status: insufficient / Screen / verified / Approved.
   * These are four DIFFERENT things and must never be conflated:
   *  - insufficient : not enough evidence for a confident ARV at all.
   *  - screen       : a Screen estimate exists, but it is NOT solid /
   *                   NOT gate-PASS. Never present as approved.
   *  - verified     : gate PASS + SOLID + >=3 distinct evidence-
   *                   verified SOLD selected comps recounted from the
   *                   CURRENT audit trail, but Troy has not approved
   *                   it. Verified is still not Approved. PASS/SOLID/
   *                   scores/seed/context/historical/stored counts or
   *                   a stored status string never substitute.
   *  - approved     : verified AND Troy's explicit approval is recorded
   *                   (approver + timestamp). Approval can never override
   *                   missing/weak evidence.
   * ------------------------------------------------------------------ */
  var STATUS = {
    INSUFFICIENT: 'insufficient',
    SCREEN: 'screen',
    VERIFIED: 'verified',
    APPROVED: 'approved'
  };
  var STATUS_LABELS = {
    insufficient: 'INSUFFICIENT DATA',
    screen: 'Screen',
    verified: 'Verified — awaiting Troy approval',
    approved: 'Approved'
  };

  function isNum(v) { return typeof v === 'number' && isFinite(v); }
  function numOrNull(v) {
    if (isNum(v)) return v;
    if (typeof v === 'string' && v.trim() !== '') {
      var n = Number(v.replace(/[$,]/g, ''));
      return isFinite(n) ? n : null;
    }
    return null;
  }
  function str(v) { return (v === null || v === undefined) ? '' : String(v).trim(); }
  function clone(v) { return v === undefined ? undefined : JSON.parse(JSON.stringify(v)); }
  function round2(v) { return isNum(v) ? Math.round(v * 100) / 100 : null; }

  var GENERIC_SOURCES = /^(verified feed|gemini live search|canonical.*|seed.*|feed|source|source not recorded|not recorded|unavailable|missing|unknown|n\/a|public record)$/i;
  function saleEvidenceVerified(r) {
    r = r || {};
    if (!str(r.address)) return false;
    var amt = numOrNull(r.amount !== undefined ? r.amount : r.price);
    if (!(amt > 0)) return false;
    var status = str(r.soldStatus || r.saleStatus || r.listingStatus || r.status).toLowerCase();
    if (!(r.sold === true || /^(sold|closed|sale closed|recorded sale)$/.test(status))) return false;
    if (!str(r.source) || GENERIC_SOURCES.test(str(r.source))) return false;
    if (!(r.sourceRef || r.sourceRecordId || r.recordId || r.parcel || r.parcelId ||
          r.apn || r.pin || r.mlsId || r.mlsNumber || r.mls || r.deedRef || r.sourceUrl)) return false;
    var date = r.date || r.saleDate || r.soldDate;
    if (date && !(Date.parse(String(date).slice(0, 10) + 'T12:00:00Z') <= Date.now() + 864e5)) return false;
    return true;
  }
  /* Recount verified selected from the CURRENT audit only. A saved/
     restored/historical trail, a trail for another house, duplicate
     rows, the subject itself, and stored counts/status strings all
     count as zero — provenance cannot create current verified. */
  function currentVerifiedSelectedCount(input) {
    input = input || {};
    var audit = input.auditTrail || input.audit || null;
    var selected = audit && Array.isArray(audit.selected) ? audit.selected
      : (Array.isArray(input.selected) ? input.selected : null);
    if (!selected) return 0;
    if (audit && (audit.historical === true || audit.restoredHistorical === true ||
        audit.unverified === true)) return 0;
    var subjectAddr = str(input.subjectAddress || (input.subject && input.subject.address));
    if (audit && str(audit.subject) && subjectAddr &&
        normalizeAddress(audit.subject) !== normalizeAddress(subjectAddr)) return 0;
    var subjKey = subjectAddr ? normalizeAddress(subjectAddr)
      : (audit && str(audit.subject) ? normalizeAddress(audit.subject) : '');
    var seen = {}, n = 0;
    selected.forEach(function (r) {
      if (!saleEvidenceVerified(r)) return;
      var k = normalizeAddress(r.address);
      if (!k || k === subjKey || seen[k]) return;
      seen[k] = 1; n++;
    });
    return n;
  }

  function deriveValuationStatus(input) {
    input = input || {};
    var reasons = [];
    var arv = numOrNull(input.arv);
    var gate = str(input.gate).toUpperCase(); // PASS | REVIEW | INSUFFICIENT DATA | ''
    var solid = input.solid === true;
    var approval = input.approval || null;
    var troyApproved = input.troyApproved === true ||
      !!(approval && str(approval.approvedBy) && str(approval.approvedAt));

    if (arv === null || arv <= 0) {
      reasons.push('No ARV value present — nothing to approve.');
      return statusResult(STATUS.INSUFFICIENT, reasons);
    }
    if (gate === 'INSUFFICIENT DATA' || gate === 'INSUFFICIENT' || input.insufficient === true) {
      reasons.push('Accuracy gate reports INSUFFICIENT DATA.');
      if (troyApproved) reasons.push('Recorded approval cannot override insufficient evidence.');
      return statusResult(STATUS.INSUFFICIENT, reasons);
    }
    if (input.evidenceComplete === false) {
      reasons.push('Evidence is incomplete (missing selected/rejected audit trail or comp evidence).');
      if (troyApproved) reasons.push('Recorded approval cannot override incomplete evidence.');
      return statusResult(STATUS.SCREEN, reasons);
    }
    var verifiedSelected = currentVerifiedSelectedCount(input);
    var verifiedEvidence = gate === 'PASS' && solid && verifiedSelected >= 3;
    if (!verifiedEvidence) {
      if (gate !== 'PASS') reasons.push('Accuracy gate is not PASS' + (gate ? ' (gate: ' + gate + ')' : ' (no gate result recorded)') + '.');
      if (!solid) reasons.push('Comp set is NOT SOLID.');
      if (verifiedSelected < 3) reasons.push('Only ' + verifiedSelected +
        ' evidence-verified SOLD selected comp(s) in the current audit — 3 required; PASS/SOLID/scores/seed/context/historical/stored counts never substitute.');
      reasons.push('Screen estimate only — not verified, not Approved.');
      if (troyApproved) reasons.push('Recorded approval cannot promote a non-solid / non-PASS / unverified-evidence valuation to Approved.');
      return statusResult(STATUS.SCREEN, reasons, verifiedSelected);
    }
    reasons.push('Accuracy gate PASS, comp set SOLID, and ' + verifiedSelected +
      ' evidence-verified SOLD selected comps recounted from the current audit.');
    if (!troyApproved) {
      reasons.push('No Troy approval recorded — Verified is not Approved.');
      return statusResult(STATUS.VERIFIED, reasons, verifiedSelected);
    }
    reasons.push('Troy approval recorded' +
      (approval && str(approval.approvedBy) ? ' by ' + str(approval.approvedBy) : '') +
      (approval && str(approval.approvedAt) ? ' at ' + str(approval.approvedAt) : '') + '.');
    return statusResult(STATUS.APPROVED, reasons, verifiedSelected);
  }

  function statusResult(status, reasons, verifiedSelected) {
    var n = isNum(verifiedSelected) ? verifiedSelected : 0;
    return {
      status: status,
      label: STATUS_LABELS[status],
      isApproved: status === STATUS.APPROVED,
      isVerified: status === STATUS.VERIFIED || status === STATUS.APPROVED,
      verifiedSelectedCount: n,
      /* 0 (or <3) verified selected is NEVER verified-sold-supported,
         whatever PASS/SOLID/score/seed/context/historical claims say. */
      verifiedSoldSupported: n >= 3 &&
        (status === STATUS.VERIFIED || status === STATUS.APPROVED),
      reasons: reasons
    };
  }

  /*
   * MAO / LAO inherit the ARV's status. Values pass through UNCHANGED
   * (this module does not compute them). A Screen ARV can never produce
   * an "Approved" MAO/LAO.
   */
  function inheritStatus(valuation, amounts) {
    valuation = valuation || {};
    amounts = amounts || {};
    /* A stored status string is provenance, never proof: always
       re-derive from gate/SOLID + the current audit recount. */
    var derived = deriveValuationStatus({
          arv: amounts.arv !== undefined ? amounts.arv : valuation.arv,
          gate: valuation.gate,
          solid: valuation.solid,
          evidenceComplete: valuation.evidenceComplete,
          insufficient: valuation.insufficient,
          troyApproved: valuation.troyApproved,
          approval: valuation.approval,
          auditTrail: valuation.auditTrail || valuation.audit,
          selected: valuation.selected,
          subjectAddress: valuation.subjectAddress,
          subject: valuation.subject
        });
    function wrap(value) {
      return {
        value: value === undefined ? null : value, // untouched, exactly as given
        status: derived.status,
        label: derived.label,
        isApproved: derived.isApproved
      };
    }
    return {
      status: derived.status,
      label: derived.label,
      isApproved: derived.isApproved,
      reasons: derived.reasons,
      arv: wrap(amounts.arv !== undefined ? amounts.arv : valuation.arv),
      mao: wrap(amounts.mao !== undefined ? amounts.mao : valuation.mao),
      lao: wrap(amounts.lao !== undefined ? amounts.lao : valuation.lao)
    };
  }

  /* ------------------------------------------------------------------ *
   * Comp normalization (read-only; tolerant of the field-name variants
   * already used across the Command Center).
   * ------------------------------------------------------------------ */
  function normalizeAddress(a) {
    return str(a).toLowerCase()
      .replace(/[.,#]/g, ' ')
      .replace(/\b(street|st|avenue|ave|road|rd|drive|dr|lane|ln|court|ct|place|pl|boulevard|blvd)\b/g, function (m) {
        return { street: 'st', avenue: 'ave', road: 'rd', drive: 'dr', lane: 'ln', court: 'ct', place: 'pl', boulevard: 'blvd' }[m] || m;
      })
      .replace(/\s+/g, ' ').trim();
  }

  function parseDate(v) {
    if (!v) return null;
    var d = (v instanceof Date) ? v : new Date(v);
    return isNaN(d.getTime()) ? null : d;
  }

  function normalizeComp(raw, index) {
    raw = raw || {};
    var price = numOrNull(raw.salePrice !== undefined ? raw.salePrice :
      (raw.price !== undefined ? raw.price : raw.soldPrice));
    var sqft = numOrNull(raw.sqft !== undefined ? raw.sqft :
      (raw.livingArea !== undefined ? raw.livingArea : raw.squareFeet));
    var saleDate = parseDate(raw.saleDate || raw.soldDate || raw.date || raw.closeDate);
    return {
      index: index,
      id: str(raw.id || raw.parcelId || raw.apn || raw.pin || raw.mlsNumber || raw.mls) || null,
      address: str(raw.address) || null,
      normalizedAddress: normalizeAddress(raw.address),
      parcelId: str(raw.parcelId || raw.apn || raw.pin) || null,
      price: price,
      sqft: sqft,
      pricePerSqft: (price !== null && sqft !== null && sqft > 0) ? price / sqft : null,
      beds: numOrNull(raw.beds !== undefined ? raw.beds : raw.bedrooms),
      baths: numOrNull(raw.baths !== undefined ? raw.baths : raw.bathrooms),
      saleDate: saleDate ? saleDate.toISOString().slice(0, 10) : null,
      distanceMiles: numOrNull(raw.distanceMiles !== undefined ? raw.distanceMiles : raw.distance),
      propertyType: str(raw.propertyType || raw.type) || null,
      status: str(raw.status || raw.saleStatus).toLowerCase() || null,
      source: str(raw.source) || null,
      sourceUrl: str(raw.sourceUrl || raw.url) || null,
      mlsNumber: str(raw.mlsNumber || raw.mls) || null,
      verified: raw.verified === true,
      armsLength: raw.armsLength,
      distressed: raw.distressed === true || raw.isDistressed === true,
      rejectionReason: str(raw.rejectionReason || raw.reason || raw.whyRejected) || null,
      selectionReason: str(raw.selectionReason || raw.whySelected) || null,
      raw: raw
    };
  }

  /* Sources that are estimates/models/AI or disconnected feeds. A comp
   * whose only provenance is one of these is questionable, not evidence. */
  var QUESTIONABLE_SOURCE_PATTERNS = [
    { re: /zestimate|zillow estimate|redfin estimate|realtor.*estimate/i, why: 'automated estimate, not a recorded sale' },
    { re: /\b(estimate|model|avm|ai[- ]generated|gemini|gpt|openai|grok)\b/i, why: 'model/AI estimate, not a recorded sale' },
    { re: /realie/i, why: 'Realie is disconnected ($0) — stale/unverifiable feed data' },
    { re: /rentcast/i, why: 'RentCast is not an authorized comp source here' },
    { re: /^(unknown|n\/?a|none|manual|guess)$/i, why: 'source is unknown/unrecorded' }
  ];

  function median(nums) {
    if (!nums.length) return null;
    var s = nums.slice().sort(function (a, b) { return a - b; });
    var mid = Math.floor(s.length / 2);
    return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
  }

  /*
   * Audit a comp selection. Audit-only flag thresholds (staleness window,
   * outlier deviation, distance) are parameters with defaults; they only
   * raise flags for review — they never change the canonical engine,
   * its formulas, or its thresholds.
   */
  function auditCompSelection(input) {
    input = input || {};
    var opts = input.options || {};
    var staleDays = isNum(opts.staleDays) ? opts.staleDays : 365;
    var agingDays = isNum(opts.agingDays) ? opts.agingDays : 180;
    var outlierWarnPct = isNum(opts.outlierWarnPct) ? opts.outlierWarnPct : 35;
    var outlierCriticalPct = isNum(opts.outlierCriticalPct) ? opts.outlierCriticalPct : 50;
    var farMiles = isNum(opts.farMiles) ? opts.farMiles : 2;
    var asOf = parseDate(input.asOfDate) || new Date();

    var subject = input.subject || {};
    var subjectSqft = numOrNull(subject.sqft);
    var subjectBeds = numOrNull(subject.beds);
    var subjectBaths = numOrNull(subject.baths);
    var subjectType = str(subject.propertyType || subject.type).toLowerCase() || null;

    var hasRejectedTrail = Array.isArray(input.rejected);
    var selected = (Array.isArray(input.selected) ? input.selected : [])
      .map(function (c, i) { return normalizeComp(c, i); });
    var rejected = (hasRejectedTrail ? input.rejected : [])
      .map(function (c, i) { return normalizeComp(c, i); });

    var flags = [];
    function flag(code, severity, comp, message) {
      flags.push({
        code: code, severity: severity, message: message,
        compAddress: comp ? comp.address : null,
        compIndex: comp ? comp.index : null,
        pool: comp ? comp._pool : null
      });
    }
    selected.forEach(function (c) { c._pool = 'selected'; });
    rejected.forEach(function (c) { c._pool = 'rejected'; });
    var all = selected.concat(rejected);

    /* ---- audit-trail completeness (the Dec 20 build-0032 failure) ---- */
    if (!hasRejectedTrail) {
      flag('MISSING_REJECTED_AUDIT_TRAIL', 'critical', null,
        'No rejected-comp list supplied — selected/rejected audit trail is absent, so the selection cannot be verified.');
    }
    if (selected.length === 0) {
      flag('NO_SELECTED_COMPS', 'critical', null, 'No selected comps — insufficient evidence for an ARV.');
    } else if (selected.length < 3) {
      flag('TOO_FEW_SELECTED_COMPS', 'warning', null,
        'Only ' + selected.length + ' selected comp(s); fewer than 3 anchors is thin evidence.');
    }

    /* ---- duplicate sales (across selected + rejected) ---- */
    var seen = {};
    all.forEach(function (c) {
      var keys = [];
      if (c.parcelId && c.saleDate) keys.push('parcel:' + c.parcelId.toLowerCase() + '|' + c.saleDate);
      if (c.normalizedAddress && c.saleDate && c.price !== null) {
        keys.push('addr:' + c.normalizedAddress + '|' + c.saleDate + '|' + c.price);
      }
      if (c.mlsNumber) keys.push('mls:' + c.mlsNumber.toLowerCase());
      var dupOf = null;
      keys.forEach(function (k) { if (seen[k] && !dupOf) dupOf = seen[k]; });
      if (dupOf) {
        flag('DUPLICATE_SALE', 'critical', c,
          'Duplicate of an earlier comp (' + (dupOf.address || dupOf.parcelId || 'same parcel/MLS') +
          ', sold ' + (c.saleDate || 'unknown date') + ') — the same sale must never count twice.');
        c._duplicate = true;
      } else {
        keys.forEach(function (k) { seen[k] = c; });
      }
    });
    /* same comp in both pools */
    var selectedKeys = {};
    selected.forEach(function (c) {
      if (c.normalizedAddress) selectedKeys[c.normalizedAddress] = c;
      if (c.parcelId) selectedKeys['p:' + c.parcelId.toLowerCase()] = c;
    });
    rejected.forEach(function (c) {
      if ((c.normalizedAddress && selectedKeys[c.normalizedAddress]) ||
          (c.parcelId && selectedKeys['p:' + c.parcelId.toLowerCase()])) {
        flag('SELECTED_AND_REJECTED', 'critical', c,
          'Comp appears in BOTH selected and rejected pools — selection state is contradictory.');
      }
      if (!c.rejectionReason) {
        flag('REJECTED_WITHOUT_REASON', 'warning', c,
          'Rejected comp has no recorded rejection reason — audit trail gap.');
      }
    });

    /* ---- $/sqft outliers among selected (robust, median-based) ---- */
    var ppsf = selected.map(function (c) { return c.pricePerSqft; })
      .filter(function (v) { return v !== null && v > 0; });
    var medianPpsf = ppsf.length >= 3 ? median(ppsf) : null;
    var limitations = [];
    if (selected.length >= 3 && medianPpsf === null) {
      limitations.push('Outlier check could not run: fewer than 3 selected comps have both price and sqft.');
    }

    /* ---- per-comp checks ---- */
    all.forEach(function (c) {
      var isSel = c._pool === 'selected';
      var sev = function (s) { return isSel ? s : 'info'; };

      /* missing evidence */
      var missing = [];
      if (!c.address) missing.push('address');
      if (c.price === null || c.price <= 0) missing.push('sale price');
      if (!c.saleDate) missing.push('sale date');
      if (c.sqft === null || c.sqft <= 0) missing.push('sqft');
      if (c.beds === null) missing.push('beds');
      if (c.baths === null) missing.push('baths');
      if (!c.source) missing.push('source');
      c._missing = missing;
      if (missing.length) {
        flag('MISSING_EVIDENCE', sev(missing.indexOf('sale price') >= 0 || missing.indexOf('sale date') >= 0 ? 'critical' : 'warning'), c,
          'Missing evidence: ' + missing.join(', ') + '.');
      }

      /* questionable source */
      if (c.source) {
        for (var i = 0; i < QUESTIONABLE_SOURCE_PATTERNS.length; i++) {
          if (QUESTIONABLE_SOURCE_PATTERNS[i].re.test(c.source)) {
            flag('QUESTIONABLE_SOURCE', sev('critical'), c,
              'Questionable source "' + c.source + '": ' + QUESTIONABLE_SOURCE_PATTERNS[i].why + '.');
            c._questionableSource = true;
            break;
          }
        }
      }
      if (isSel && !c.verified && !c.sourceUrl && !c.mlsNumber && !c.parcelId) {
        flag('UNVERIFIED_PRICE', 'warning', c,
          'Selected comp price is unverified: no verification flag, source URL, MLS#, or parcel id recorded.');
      }

      /* not actually sold */
      if (c.status && /^(active|listed|pending|contingent|for sale|coming soon)$/.test(c.status)) {
        flag('NOT_A_SALE', sev('critical'), c,
          'Comp status is "' + c.status + '" — a listing/pending is not a sold comp.');
      }

      /* staleness / future date */
      if (c.saleDate) {
        var ageDays = Math.floor((asOf - parseDate(c.saleDate)) / 86400000);
        c._ageDays = ageDays;
        if (ageDays < 0) {
          flag('FUTURE_SALE_DATE', sev('critical'), c,
            'Sale date ' + c.saleDate + ' is in the future relative to ' + asOf.toISOString().slice(0, 10) + '.');
        } else if (ageDays > staleDays) {
          flag('STALE_SALE', sev('warning'), c,
            'Sale is ' + ageDays + ' days old (> ' + staleDays + ') — stale evidence.');
        } else if (ageDays > agingDays) {
          flag('AGING_SALE', 'info', c,
            'Sale is ' + ageDays + ' days old (> ' + agingDays + ').');
        }
      }

      /* distressed / non-arm's-length */
      if (c.distressed || c.armsLength === false) {
        flag('DISTRESSED_OR_NON_ARMS_LENGTH', sev('warning'), c,
          'Distressed or non-arm\'s-length sale — must never anchor ARV.');
      }

      /* subject comparability (selected only) */
      if (isSel) {
        if (c.distanceMiles !== null && c.distanceMiles > farMiles) {
          flag('DISTANCE_FAR', 'warning', c,
            'Comp is ' + c.distanceMiles + ' miles away (> ' + farMiles + ').');
        }
        if (subjectSqft && c.sqft) {
          var ratio = Math.abs(c.sqft - subjectSqft) / subjectSqft;
          if (ratio > 0.4) {
            flag('SIZE_MISMATCH', 'warning', c,
              'Comp sqft ' + c.sqft + ' differs from subject ' + subjectSqft +
              ' by ' + Math.round(ratio * 100) + '% (> 40%).');
          }
        }
        if ((subjectBeds !== null && c.beds !== null && c.beds !== subjectBeds) ||
            (subjectBaths !== null && c.baths !== null && c.baths !== subjectBaths)) {
          flag('BED_BATH_MISMATCH', 'info', c,
            'Bed/bath differs from subject (comp ' + c.beds + 'bd/' + c.baths +
            'ba vs subject ' + subjectBeds + 'bd/' + subjectBaths + 'ba).');
        }
        if (subjectType && c.propertyType && c.propertyType.toLowerCase() !== subjectType) {
          flag('TYPE_MISMATCH', 'warning', c,
            'Property type "' + c.propertyType + '" differs from subject "' + subjectType + '".');
        }
        if (medianPpsf && c.pricePerSqft) {
          var devPct = Math.abs(c.pricePerSqft - medianPpsf) / medianPpsf * 100;
          c._ppsfDeviationPct = round2(devPct);
          if (devPct > outlierCriticalPct) {
            flag('OUTLIER_PRICE_PER_SQFT', 'critical', c,
              '$/sqft ' + round2(c.pricePerSqft) + ' deviates ' + round2(devPct) +
              '% from selected median ' + round2(medianPpsf) + ' (> ' + outlierCriticalPct + '%).');
          } else if (devPct > outlierWarnPct) {
            flag('OUTLIER_PRICE_PER_SQFT', 'warning', c,
              '$/sqft ' + round2(c.pricePerSqft) + ' deviates ' + round2(devPct) +
              '% from selected median ' + round2(medianPpsf) + ' (> ' + outlierWarnPct + '%).');
          }
        }
      }
    });

    var counts = { critical: 0, warning: 0, info: 0, byCode: {} };
    flags.forEach(function (f) {
      counts[f.severity]++;
      counts.byCode[f.code] = (counts.byCode[f.code] || 0) + 1;
    });

    var verdict = selected.length === 0 || !hasRejectedTrail ? 'insufficient'
      : counts.critical > 0 ? 'review'
      : 'pass';

    /* evidence completeness: descriptive only, never an accuracy score */
    var evidenceFields = ['address', 'price', 'saleDate', 'sqft', 'beds', 'baths', 'source'];
    var present = 0, total = selected.length * evidenceFields.length;
    selected.forEach(function (c) {
      evidenceFields.forEach(function (f) {
        if (c[f] !== null && c[f] !== undefined && c[f] !== '') present++;
      });
    });

    var explanation = explainSelection({ selected: selected, rejected: rejected, flags: flags, subject: subject });

    return {
      version: VERSION,
      asOfDate: asOf.toISOString().slice(0, 10),
      verdict: verdict, // pass | review | insufficient (audit verdict only)
      ok: verdict === 'pass',
      selectedCount: selected.length,
      rejectedCount: rejected.length,
      hasRejectedAuditTrail: hasRejectedTrail,
      medianPricePerSqft: medianPpsf === null ? null : round2(medianPpsf),
      evidenceCompletenessPct: total ? round2(present / total * 100) : null,
      flags: flags,
      counts: counts,
      limitations: limitations,
      explanation: explanation
    };
  }

  /*
   * Explain selected / rejected. Reasons are derived ONLY from recorded
   * facts and audit flags — if nothing supports a selection, it says so.
   * Accepts either raw comps or normalized comps from auditCompSelection.
   */
  function explainSelection(input) {
    input = input || {};
    var subject = input.subject || {};
    var subjectBeds = numOrNull(subject.beds);
    var subjectBaths = numOrNull(subject.baths);
    var subjectSqft = numOrNull(subject.sqft);
    var flags = input.flags || [];

    function normList(list) {
      return (Array.isArray(list) ? list : []).map(function (c, i) {
        return (c && c.normalizedAddress !== undefined && 'pricePerSqft' in c) ? c : normalizeComp(c, i);
      });
    }
    function flagsFor(c, pool) {
      return flags.filter(function (f) {
        return f.pool === pool && f.compIndex === c.index;
      });
    }

    var selected = normList(input.selected).map(function (c) {
      var why = [];
      if (c.selectionReason) why.push('Recorded selection reason: ' + c.selectionReason);
      if (c.status === 'sold' || c.status === 'closed') why.push('Recorded as a closed sale.');
      if (c.price !== null && c.saleDate) why.push('Sale price $' + c.price.toLocaleString('en-US') + ' on ' + c.saleDate + '.');
      if (c.distanceMiles !== null) why.push(c.distanceMiles + ' miles from subject.');
      if (subjectBeds !== null && c.beds === subjectBeds && subjectBaths !== null && c.baths === subjectBaths) {
        why.push('Exact bed/bath match (' + c.beds + 'bd/' + c.baths + 'ba).');
      }
      if (subjectSqft && c.sqft && Math.abs(c.sqft - subjectSqft) / subjectSqft <= 0.2) {
        why.push('Similar size (' + c.sqft + ' sqft vs subject ' + subjectSqft + ').');
      }
      if (c.verified) why.push('Price marked verified.');
      if (c.source && !c._questionableSource) why.push('Source: ' + c.source + '.');
      var compFlags = flagsFor(c, 'selected');
      if (!why.length) why.push('No supporting evidence recorded for this selection.');
      return {
        address: c.address, price: c.price, saleDate: c.saleDate,
        whySelected: why,
        concerns: compFlags.map(function (f) { return f.message; })
      };
    });

    var rejected = normList(input.rejected).map(function (c) {
      var why = [];
      if (c.rejectionReason) why.push(c.rejectionReason);
      flagsFor(c, 'rejected').forEach(function (f) {
        why.push(f.message); // includes REJECTED_WITHOUT_REASON — the gap must be visible
      });
      if (!why.length) why.push('No rejection reason recorded — audit trail gap.');
      return {
        address: c.address, price: c.price, saleDate: c.saleDate,
        whyRejected: why
      };
    });

    var lines = [];
    selected.forEach(function (s) {
      lines.push('SELECTED ' + (s.address || '(no address)') + ': ' + s.whySelected.join(' ') +
        (s.concerns.length ? ' CONCERNS: ' + s.concerns.join(' ') : ''));
    });
    rejected.forEach(function (r) {
      lines.push('REJECTED ' + (r.address || '(no address)') + ': ' + r.whyRejected.join(' '));
    });

    return { selected: selected, rejected: rejected, summaryLines: lines };
  }

  /* ------------------------------------------------------------------ *
   * Predicted ARV vs actual resale outcome ledger.
   * Pure + immutable: every write returns a NEW ledger.
   * Only VERIFIED outcomes (verified flag + verification source +
   * evidence reference + price + date) enter the ledger. Anything else
   * is rejected with reasons and the ledger is returned unchanged.
   * ------------------------------------------------------------------ */
  function createLedger() {
    return { version: LEDGER_VERSION, records: [] };
  }

  function recordPrediction(ledger, prediction) {
    ledger = validLedger(ledger) ? ledger : createLedger();
    prediction = prediction || {};
    var reasons = [];
    var predictedArv = numOrNull(prediction.predictedArv !== undefined ? prediction.predictedArv : prediction.arv);
    if (!str(prediction.address)) reasons.push('Prediction requires an address.');
    if (predictedArv === null || predictedArv <= 0) reasons.push('Prediction requires a positive predicted ARV.');
    if (!str(prediction.market)) reasons.push('Prediction requires a market (needed for per-market accuracy).');
    if (!str(prediction.propertyType)) reasons.push('Prediction requires a property type (needed for per-type accuracy).');
    var id = str(prediction.id) || (normalizeAddress(prediction.address) + '|' + str(prediction.predictedAt || 'undated'));
    if (ledger.records.some(function (r) { return r.prediction.id === id; })) {
      reasons.push('Duplicate prediction id "' + id + '" — predictions are recorded once, never overwritten.');
    }
    if (reasons.length) return { ledger: ledger, accepted: false, reasons: reasons };

    var next = clone(ledger);
    next.records.push({
      prediction: {
        id: id,
        address: str(prediction.address),
        market: str(prediction.market),
        propertyType: str(prediction.propertyType),
        predictedArv: predictedArv,
        mao: numOrNull(prediction.mao),
        lao: numOrNull(prediction.lao),
        statusAtPrediction: STATUS_LABELS[prediction.statusAtPrediction] ? prediction.statusAtPrediction : null,
        predictedAt: str(prediction.predictedAt) || null
      },
      outcome: null
    });
    return { ledger: next, accepted: true, reasons: [], predictionId: id };
  }

  function recordOutcome(ledger, outcome) {
    ledger = validLedger(ledger) ? ledger : createLedger();
    outcome = outcome || {};
    var reasons = [];
    var actual = numOrNull(outcome.actualResalePrice !== undefined ? outcome.actualResalePrice : outcome.actualPrice);
    var resaleDate = parseDate(outcome.resaleDate || outcome.soldDate);

    /* verified-only gate — this is the learning-integrity lock */
    if (outcome.verified !== true) reasons.push('Outcome is not marked verified — unverified outcomes never enter learning data.');
    if (!str(outcome.verificationSource)) reasons.push('Outcome requires a verification source (e.g. county deed record, title closing disclosure).');
    if (!str(outcome.evidenceRef)) reasons.push('Outcome requires an evidence reference (deed/book-page, closing file, or record id).');
    if (actual === null || actual <= 0) reasons.push('Outcome requires a positive actual resale price.');
    if (!resaleDate) reasons.push('Outcome requires a valid resale date.');

    var idx = -1;
    for (var i = 0; i < ledger.records.length; i++) {
      var p = ledger.records[i].prediction;
      if ((outcome.predictionId && p.id === outcome.predictionId) ||
          (!outcome.predictionId && outcome.address &&
           normalizeAddress(p.address) === normalizeAddress(outcome.address))) { idx = i; break; }
    }
    if (idx < 0) reasons.push('No matching prediction found for this outcome.');
    if (idx >= 0 && ledger.records[idx].outcome && outcome.supersedes !== true) {
      reasons.push('An outcome is already recorded for this prediction — duplicate outcomes are rejected (use supersedes:true with a correction reason for a verified correction).');
    }
    if (idx >= 0 && ledger.records[idx].outcome && outcome.supersedes === true && !str(outcome.correctionReason)) {
      reasons.push('Superseding an outcome requires a correction reason.');
    }
    if (reasons.length) return { ledger: ledger, accepted: false, reasons: reasons };

    var next = clone(ledger);
    next.records[idx].outcome = {
      actualResalePrice: actual,
      resaleDate: resaleDate.toISOString().slice(0, 10),
      verified: true,
      verificationSource: str(outcome.verificationSource),
      evidenceRef: str(outcome.evidenceRef),
      correctionReason: str(outcome.correctionReason) || null
    };
    return { ledger: next, accepted: true, reasons: [], predictionId: next.records[idx].prediction.id };
  }

  function validLedger(l) {
    return !!l && l.version === LEDGER_VERSION && Array.isArray(l.records) &&
      l.records.every(function (r) { return r && r.prediction && isNum(r.prediction.predictedArv); });
  }

  /* localStorage-safe serialization: never throws. */
  function serializeLedger(ledger) {
    return JSON.stringify(validLedger(ledger) ? ledger : createLedger());
  }
  function deserializeLedger(text) {
    if (!text || typeof text !== 'string') {
      return { ledger: createLedger(), ok: false, error: 'No stored ledger text.' };
    }
    try {
      var parsed = JSON.parse(text);
      if (!validLedger(parsed)) {
        return { ledger: createLedger(), ok: false, error: 'Stored ledger failed validation; starting empty rather than trusting corrupt data.' };
      }
      return { ledger: parsed, ok: true, error: null };
    } catch (e) {
      return { ledger: createLedger(), ok: false, error: 'Stored ledger is not valid JSON; starting empty.' };
    }
  }
  function saveLedger(storage, ledger, key) {
    try {
      if (!storage || typeof storage.setItem !== 'function') {
        return { saved: false, error: 'No storage available.' };
      }
      storage.setItem(key || DEFAULT_STORAGE_KEY, serializeLedger(ledger));
      return { saved: true, error: null };
    } catch (e) {
      return { saved: false, error: 'Storage write failed (' + (e && e.name ? e.name : 'error') + '); ledger kept in memory only.' };
    }
  }
  function loadLedger(storage, key) {
    try {
      if (!storage || typeof storage.getItem !== 'function') {
        return { ledger: createLedger(), ok: false, error: 'No storage available.' };
      }
      return deserializeLedger(storage.getItem(key || DEFAULT_STORAGE_KEY));
    } catch (e) {
      return { ledger: createLedger(), ok: false, error: 'Storage read failed; starting empty.' };
    }
  }
  /* Safe browser localStorage accessor (returns null in Node / privacy mode). */
  function browserStorage() {
    try {
      if (typeof localStorage === 'undefined') return null;
      var probe = '__cc_self_audit_probe__';
      localStorage.setItem(probe, '1');
      localStorage.removeItem(probe);
      return localStorage;
    } catch (e) { return null; }
  }

  /* ------------------------------------------------------------------ *
   * Accuracy metrics. Only matched prediction + VERIFIED outcome pairs
   * count. Small samples are labeled insufficient — metrics are shown
   * for transparency but flagged not-reliable, never dressed up.
   * ------------------------------------------------------------------ */
  function accuracyForGroup(key, pairs, minSample) {
    var n = pairs.length;
    if (n === 0) {
      return {
        key: key, n: 0, mape: null, medianAbsPctError: null,
        medianSignedPctError: null, meanSignedPctError: null,
        within10Rate: null, within5Rate: null,
        sufficientSample: false,
        label: 'no verified outcomes yet (n=0) — no accuracy claim possible'
      };
    }
    var absErr = [], signedErr = [], within10 = 0, within5 = 0;
    pairs.forEach(function (p) {
      var err = (p.predicted - p.actual) / p.actual * 100;
      signedErr.push(err);
      absErr.push(Math.abs(err));
      if (Math.abs(err) <= 10) within10++;
      if (Math.abs(err) <= 5) within5++;
    });
    var mape = absErr.reduce(function (a, b) { return a + b; }, 0) / n;
    var sufficient = n >= minSample;
    return {
      key: key,
      n: n,
      mape: round2(mape),
      medianAbsPctError: round2(median(absErr)),
      medianSignedPctError: round2(median(signedErr)),
      meanSignedPctError: round2(signedErr.reduce(function (a, b) { return a + b; }, 0) / n),
      within10Rate: round2(within10 / n * 100),
      within5Rate: round2(within5 / n * 100),
      sufficientSample: sufficient,
      label: sufficient
        ? 'n=' + n + ' verified outcomes'
        : 'INSUFFICIENT SAMPLE (n=' + n + ', need ' + minSample + ') — figures are directional only, not a reliable accuracy claim'
    };
  }

  function computeAccuracy(ledger, options) {
    options = options || {};
    var minSample = isNum(options.minSample) && options.minSample > 0 ? options.minSample : 5;
    var records = validLedger(ledger) ? ledger.records : [];
    var pairs = [];
    var pendingPredictions = 0;
    records.forEach(function (r) {
      if (r.outcome && r.outcome.verified === true && isNum(r.outcome.actualResalePrice)) {
        pairs.push({
          predicted: r.prediction.predictedArv,
          actual: r.outcome.actualResalePrice,
          market: r.prediction.market || '(unknown market)',
          propertyType: r.prediction.propertyType || '(unknown type)'
        });
      } else {
        pendingPredictions++;
      }
    });
    function groupBy(field) {
      var groups = {};
      pairs.forEach(function (p) {
        (groups[p[field]] = groups[p[field]] || []).push(p);
      });
      var out = {};
      Object.keys(groups).sort().forEach(function (k) {
        out[k] = accuracyForGroup(k, groups[k], minSample);
      });
      return out;
    }
    var byMarketAndType = {};
    var mt = {};
    pairs.forEach(function (p) {
      var k = p.market + ' | ' + p.propertyType;
      (mt[k] = mt[k] || []).push(p);
    });
    Object.keys(mt).sort().forEach(function (k) {
      byMarketAndType[k] = accuracyForGroup(k, mt[k], minSample);
    });

    return {
      minSample: minSample,
      verifiedOutcomeCount: pairs.length,
      pendingPredictionCount: pendingPredictions,
      overall: accuracyForGroup('overall', pairs, minSample),
      byMarket: groupBy('market'),
      byPropertyType: groupBy('propertyType'),
      byMarketAndType: byMarketAndType
    };
  }

  /* ------------------------------------------------------------------ *
   * Rule-change PROPOSALS ONLY. Deterministic, evidence-cited, frozen,
   * pending Troy approval, never auto-applied. Insufficient evidence
   * produces NO proposal (and says why).
   * ------------------------------------------------------------------ */
  function hashId(s) {
    var h = 5381;
    for (var i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
    return 'prop-' + h.toString(36);
  }

  function makeProposal(fields) {
    var p = {
      id: hashId(fields.title + '|' + JSON.stringify(fields.evidence)),
      type: 'RULE_CHANGE_PROPOSAL',
      status: 'pending_troy_approval',
      requiresTroyApproval: true,
      autoApplied: false,
      applied: false,
      title: fields.title,
      rationale: fields.rationale,
      evidence: fields.evidence,
      suggestedChange: fields.suggestedChange,
      risk: fields.risk,
      nextStep: 'Troy approves or rejects. If approved, implementation is a separate tested change with regression fixtures — this module never applies it.'
    };
    return Object.freeze(p);
  }

  function summarizeAudits(audits) {
    var byCode = {}, total = 0;
    (Array.isArray(audits) ? audits : []).forEach(function (a) {
      if (!a || !Array.isArray(a.flags)) return;
      total++;
      var seenInAudit = {};
      a.flags.forEach(function (f) {
        if (!seenInAudit[f.code]) { byCode[f.code] = (byCode[f.code] || 0) + 1; seenInAudit[f.code] = true; }
      });
    });
    return { auditCount: total, auditsWithFlagByCode: byCode };
  }

  function proposeRuleChanges(input) {
    input = input || {};
    var proposals = [];
    var notes = [];
    var accuracy = input.accuracy || (input.ledger ? computeAccuracy(input.ledger, input.options) : null);
    var auditSummary = input.auditSummary ||
      (input.audits ? summarizeAudits(input.audits) : null);
    var repeatThreshold = isNum(input.repeatThreshold) ? input.repeatThreshold : 3;

    if (accuracy) {
      var o = accuracy.overall;
      if (!o.sufficientSample) {
        notes.push('No accuracy-based proposal: ' + o.label + '.');
      } else {
        if (o.mape !== null && o.mape > 15) {
          proposals.push(makeProposal({
            title: 'Review comp-selection rules: overall MAPE is ' + o.mape + '%',
            rationale: 'Verified resale outcomes show mean absolute ARV error above 15%.',
            evidence: { n: o.n, mape: o.mape, medianAbsPctError: o.medianAbsPctError, within10Rate: o.within10Rate },
            suggestedChange: 'Human review of selection criteria (distance/recency/size windows) against the verified-outcome set; any change ships with regression fixtures. No threshold is changed by this proposal itself.',
            risk: 'Tightening windows on a small verified set can overfit; widening can admit weak comps.'
          }));
        }
        if (o.meanSignedPctError !== null && Math.abs(o.meanSignedPctError) > 10) {
          proposals.push(makeProposal({
            title: 'Review for systematic ' + (o.meanSignedPctError > 0 ? 'over' : 'under') +
              '-prediction: mean signed error ' + o.meanSignedPctError + '%',
            rationale: 'Predictions are biased in one direction across verified outcomes, which suggests a selection or adjustment bias rather than random noise.',
            evidence: { n: o.n, meanSignedPctError: o.meanSignedPctError, medianSignedPctError: o.medianSignedPctError },
            suggestedChange: 'Human investigation of bias source by market/type before any rule change; formulas and MAO tiers stay locked unless Troy directs otherwise.',
            risk: 'Correcting bias from outcomes alone can mask a data-quality problem upstream.'
          }));
        }
        if (o.within10Rate !== null && o.within10Rate < 50) {
          proposals.push(makeProposal({
            title: 'Review comp-selection rules: only ' + o.within10Rate + '% of ARVs land within 10% of resale',
            rationale: 'Fewer than half of verified outcomes fall within ±10% of predicted ARV.',
            evidence: { n: o.n, within10Rate: o.within10Rate, within5Rate: o.within5Rate, mape: o.mape },
            suggestedChange: 'Human review of the worst verified misses to find a common, fixable cause before proposing a specific rule.',
            risk: 'Chasing within-10% on few outcomes can degrade performance on unseen houses.'
          }));
        }
        Object.keys(accuracy.byMarket || {}).forEach(function (m) {
          var g = accuracy.byMarket[m];
          if (g.sufficientSample && g.mape !== null && g.mape > 20) {
            proposals.push(makeProposal({
              title: 'Review ' + m + ' comp rules: market MAPE is ' + g.mape + '%',
              rationale: 'One market is materially less accurate than the overall book.',
              evidence: { market: m, n: g.n, mape: g.mape, within10Rate: g.within10Rate },
              suggestedChange: 'Market-specific human review (data sources, neighborhood boundaries, comp windows) for ' + m + ' only.',
              risk: 'Market-specific rules fragment the engine; keep changes minimal and fixture-tested.'
            }));
          }
        });
      }
    }

    if (auditSummary && auditSummary.auditCount >= repeatThreshold) {
      var codeTitles = {
        DUPLICATE_SALE: 'Add/strengthen duplicate-sale guard in comp intake',
        QUESTIONABLE_SOURCE: 'Block questionable comp sources at intake',
        STALE_SALE: 'Review staleness handling in comp selection',
        OUTLIER_PRICE_PER_SQFT: 'Review $/sqft outlier handling in comp selection',
        MISSING_REJECTED_AUDIT_TRAIL: 'Require selected+rejected audit trail on every valuation',
        MISSING_EVIDENCE: 'Require complete comp evidence fields at intake',
        NOT_A_SALE: 'Block listings/pendings from sold-comp pools at intake'
      };
      Object.keys(codeTitles).forEach(function (code) {
        var count = auditSummary.auditsWithFlagByCode[code] || 0;
        if (count >= repeatThreshold) {
          proposals.push(makeProposal({
            title: codeTitles[code],
            rationale: code + ' appeared in ' + count + ' of ' + auditSummary.auditCount + ' audited selections.',
            evidence: { flagCode: code, auditsWithFlag: count, auditCount: auditSummary.auditCount },
            suggestedChange: 'Human-reviewed intake/selection guard for ' + code + ', shipped with a regression fixture reproducing a flagged selection.',
            risk: 'Over-blocking can starve thin markets of comps; guard must fail honest (REVIEW/INSUFFICIENT), not silent.'
          }));
        }
      });
    } else if (auditSummary) {
      notes.push('No audit-pattern proposal: only ' + auditSummary.auditCount +
        ' audit(s) summarized, need ' + repeatThreshold + ' before a pattern is claimed.');
    }

    if (!accuracy && !auditSummary) {
      notes.push('No proposal: no accuracy data or audit summary supplied. This module does not invent evidence.');
    }
    return { proposals: proposals, notes: notes };
  }

  /* Recording Troy's decision on a proposal. Still never applies it. */
  function recordProposalDecision(proposal, decision) {
    proposal = proposal || {};
    decision = decision || {};
    if (!str(decision.decidedBy) || !str(decision.decidedAt) ||
        (decision.decision !== 'approved' && decision.decision !== 'rejected')) {
      return {
        proposal: proposal, recorded: false,
        reasons: ['Decision requires decidedBy, decidedAt, and decision "approved" or "rejected".']
      };
    }
    var next = clone(proposal);
    next.status = decision.decision === 'approved'
      ? 'approved_by_troy_not_applied' : 'rejected_by_troy';
    next.decision = {
      decision: decision.decision,
      decidedBy: str(decision.decidedBy),
      decidedAt: str(decision.decidedAt),
      note: str(decision.note) || null
    };
    next.applied = false;
    next.autoApplied = false;
    next.nextStep = decision.decision === 'approved'
      ? 'Approved for separate human implementation with tests and one batched deploy. Not applied by this module.'
      : 'Rejected. No change.';
    return { proposal: Object.freeze(next), recorded: true, reasons: [] };
  }

  /* There is deliberately no apply path. */
  function applyProposal() {
    return {
      applied: false,
      reason: 'Refused: rule changes are proposals only. They require Troy approval plus a separate tested implementation; this module never applies them.'
    };
  }

  return {
    VERSION: VERSION,
    STATUS: STATUS,
    STATUS_LABELS: STATUS_LABELS,
    DEFAULT_STORAGE_KEY: DEFAULT_STORAGE_KEY,
    deriveValuationStatus: deriveValuationStatus,
    currentVerifiedSelectedCount: currentVerifiedSelectedCount,
    saleEvidenceVerified: saleEvidenceVerified,
    inheritStatus: inheritStatus,
    normalizeComp: normalizeComp,
    normalizeAddress: normalizeAddress,
    auditCompSelection: auditCompSelection,
    explainSelection: explainSelection,
    createLedger: createLedger,
    recordPrediction: recordPrediction,
    recordOutcome: recordOutcome,
    validLedger: validLedger,
    serializeLedger: serializeLedger,
    deserializeLedger: deserializeLedger,
    saveLedger: saveLedger,
    loadLedger: loadLedger,
    browserStorage: browserStorage,
    computeAccuracy: computeAccuracy,
    summarizeAudits: summarizeAudits,
    proposeRuleChanges: proposeRuleChanges,
    recordProposalDecision: recordProposalDecision,
    applyProposal: applyProposal
  };
});
