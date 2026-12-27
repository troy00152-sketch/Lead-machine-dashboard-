// Nationwide comps validation gates (local dev)
// Pure validation gates around canonical comps math.
// NEVER alters canonical ARV/MAO/LAO formulas or tier tables.
//
// Rules enforced on every nationwide comps pull:
// 1. Quarantined properties produce no ARV — flag and stop, never guess.
// 2. Square footage conflicts — largest discrepancy kills the comp or
//    forces manual review; never average conflicting sqft readings.
// 3. Price-per-square-foot sanity band rejects outlier comps before ARV math.
// 4. Assumed fields (like baths) come from county records or are marked
//    unknown (null), never inferred.
'use strict';

const SQFT_CONFLICT_PCT = 0.15;
const ABS_MIN_PPSF = 15;
const ABS_MAX_PPSF = 1500;
const REL_LOW_PPSF_FACTOR = 0.50;
const REL_HIGH_PPSF_FACTOR = 1.75;
const TWO_COMP_SPREAD_CAP = 2.5;

function numVal(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return isFinite(n) ? n : null;
}

function medianVal(nums) {
  const a = nums.filter(v => isFinite(v) && v > 0).sort((x, y) => x - y);
  if (!a.length) return null;
  const m = a.length >> 1;
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}

/**
 * Rule 4: Assumed fields (baths, beds, sqft, yearBuilt) must come from
 * county records or be marked unknown (null), never inferred.
 */
function sanitizeAssumedFields(record, countyFacts) {
  const out = Object.assign({}, record || {});
  const cf = countyFacts || {};

  // Baths: county record wins; otherwise never infer (no assumed 1 or 2 bath).
  const countyBaths = numVal(cf.baths != null ? cf.baths : out.countyBaths);
  if (countyBaths != null && countyBaths > 0) {
    out.baths = countyBaths;
    out.bathsAssumed = false;
    out.bathsUnknown = false;
    if (!out.bathsSource) out.bathsSource = 'county record';
  } else if (out.bathsAssumed === true || !(numVal(out.baths) > 0)) {
    out.baths = null;
    out.bathsAssumed = false;
    out.bathsUnknown = true;
  } else {
    out.baths = numVal(out.baths);
    out.bathsAssumed = false;
    out.bathsUnknown = false;
  }

  // Other assumed fields if flagged: county record or unknown (null), never inferred.
  for (const field of ['beds', 'sqft', 'yearBuilt']) {
    const assumedFlag = field + 'Assumed';
    const unknownFlag = field + 'Unknown';
    const countyKey = 'county' + field[0].toUpperCase() + field.slice(1);
    const countyVal = numVal(cf[field] != null ? cf[field] : out[countyKey]);
    if (out[assumedFlag] === true) {
      if (countyVal != null && countyVal > 0) {
        out[field] = countyVal;
        out[assumedFlag] = false;
        out[unknownFlag] = false;
      } else {
        out[field] = null;
        out[assumedFlag] = false;
        out[unknownFlag] = true;
      }
    }
  }

  return out;
}

/**
 * Collect all positive numeric square-footage readings on a subject or comp.
 * Never averages readings.
 */
function collectSqftReadings(record) {
  if (!record || typeof record !== 'object') return [];
  const raw = [];
  const add = (val, source) => {
    const n = numVal(val);
    if (n != null && n > 0) raw.push({ sqft: Math.round(n), source });
  };
  add(record.sqft, record.sqftSource || 'sqft');
  add(record.countySqft, 'countySqft');
  add(record.assessorSqft, 'assessorSqft');
  add(record.taxSqft, 'taxSqft');
  add(record.mlsSqft, 'mlsSqft');
  add(record.totalSqft, 'totalSqft');
  add(record.livingArea, 'livingArea');
  if (Array.isArray(record.sqftAlternates)) {
    record.sqftAlternates.forEach((alt, idx) => {
      if (typeof alt === 'number' || typeof alt === 'string') {
        add(alt, 'alternate#' + (idx + 1));
      } else if (alt && typeof alt === 'object') {
        add(alt.sqft != null ? alt.sqft : alt.value, alt.source || ('alternate#' + (idx + 1)));
      }
    });
  }
  // Deduplicate exact same sqft value while preserving distinct readings.
  const seen = new Set();
  const distinct = [];
  for (const r of raw) {
    if (!seen.has(r.sqft)) {
      seen.add(r.sqft);
      distinct.push(r);
    }
  }
  return distinct;
}

/**
 * Rule 2: Square footage conflicts — largest discrepancy kills the comp
 * or forces manual review. Never average conflicting square footage values.
 */
function evaluateSqftConflict(record, opts) {
  opts = opts || {};
  const thresholdPct = opts.thresholdPct != null ? opts.thresholdPct : SQFT_CONFLICT_PCT;
  const readings = collectSqftReadings(record);
  const explicitDiscrepancy = !!(record && record.sqftDiscrepancy);

  if (readings.length < 2) {
    if (explicitDiscrepancy) {
      return {
        hasConflict: true,
        readings,
        minSqft: readings[0] ? readings[0].sqft : null,
        maxSqft: readings[0] ? readings[0].sqft : null,
        largestDiscrepancySqft: null,
        largestDiscrepancyPct: null,
        reason: 'sqft conflict flagged (' + String(record.sqftDiscrepancy) + ') — no averaging; manual review / comp rejected',
      };
    }
    return {
      hasConflict: false,
      readings,
      minSqft: readings[0] ? readings[0].sqft : null,
      maxSqft: readings[0] ? readings[0].sqft : null,
      largestDiscrepancySqft: 0,
      largestDiscrepancyPct: 0,
      reason: null,
    };
  }

  const vals = readings.map(r => r.sqft);
  const minSqft = Math.min(...vals);
  const maxSqft = Math.max(...vals);
  const largestDiscrepancySqft = maxSqft - minSqft;
  const largestDiscrepancyPct = minSqft > 0 ? largestDiscrepancySqft / minSqft : 0;
  const hasConflict = explicitDiscrepancy || largestDiscrepancyPct > thresholdPct;

  return {
    hasConflict,
    readings,
    minSqft,
    maxSqft,
    largestDiscrepancySqft,
    largestDiscrepancyPct,
    reason: hasConflict
      ? 'sqft conflict — largest discrepancy ' + minSqft.toLocaleString('en-US') + ' vs ' +
        maxSqft.toLocaleString('en-US') + ' sqft (' + Math.round(largestDiscrepancyPct * 100) +
        '% diff, no averaging)'
      : null,
  };
}

/**
 * Rule 3: Price-per-square-foot sanity band rejects outlier comps
 * BEFORE ARV math runs.
 */
function ppsfSanityBand(sales, opts) {
  opts = opts || {};
  const list = Array.isArray(sales) ? sales : [];
  if (opts.isVacant) {
    return { kept: list.slice(), rejected: [], medianPpsf: null, band: null };
  }
  const absMin = opts.absMinPpsf != null ? opts.absMinPpsf : ABS_MIN_PPSF;
  const absMax = opts.absMaxPpsf != null ? opts.absMaxPpsf : ABS_MAX_PPSF;
  const lowFactor = opts.lowFactor != null ? opts.lowFactor : REL_LOW_PPSF_FACTOR;
  const highFactor = opts.highFactor != null ? opts.highFactor : REL_HIGH_PPSF_FACTOR;
  const twoCompCap = opts.twoCompSpreadCap != null ? opts.twoCompSpreadCap : TWO_COMP_SPREAD_CAP;

  const rejected = [];
  const stage1 = [];

  // Step 1: Absolute nationwide residential PPSF sanity bounds
  for (const r of list) {
    const amt = numVal(r && r.amount);
    const sqft = numVal(r && r.sqft);
    if (amt > 0 && sqft > 0) {
      const ppsf = amt / sqft;
      if (ppsf < absMin) {
        rejected.push({
          comp: r,
          ppsf,
          reason: 'PPSF sanity band reject ($' + Math.round(ppsf) + '/sqft below $' + absMin + '/sqft floor — outlier rejected before ARV math)',
        });
        continue;
      }
      if (ppsf > absMax) {
        rejected.push({
          comp: r,
          ppsf,
          reason: 'PPSF sanity band reject ($' + Math.round(ppsf) + '/sqft exceeds $' + absMax + '/sqft ceiling — outlier rejected before ARV math)',
        });
        continue;
      }
    }
    stage1.push(r);
  }

  // Step 2: Relative PPSF sanity band around pool median
  const ppsfRows = stage1
    .filter(r => numVal(r && r.amount) > 0 && numVal(r && r.sqft) > 0 && !r.excluded && !r.distressed)
    .map(r => ({ comp: r, ppsf: Number(r.amount) / Number(r.sqft) }));

  if (ppsfRows.length < 2) {
    const med = ppsfRows.length === 1 ? ppsfRows[0].ppsf : null;
    return {
      kept: stage1,
      rejected,
      medianPpsf: med,
      band: { absMinPpsf: absMin, absMaxPpsf: absMax, lowPpsf: med ? med * lowFactor : absMin, highPpsf: med ? med * highFactor : absMax },
    };
  }

  // Handle 2-comp extreme spread so a high outlier cannot pull the 2-comp median up
  if (ppsfRows.length === 2) {
    const sorted = ppsfRows.slice().sort((a, b) => a.ppsf - b.ppsf);
    const ratio = sorted[0].ppsf > 0 ? sorted[1].ppsf / sorted[0].ppsf : Infinity;
    if (ratio > twoCompCap) {
      const highOut = sorted[1];
      const kept = stage1.filter(r => r !== highOut.comp);
      rejected.push({
        comp: highOut.comp,
        ppsf: highOut.ppsf,
        reason: 'PPSF sanity band reject ($' + Math.round(highOut.ppsf) + '/sqft is ' + ratio.toFixed(1) + 'x peer $' + Math.round(sorted[0].ppsf) + '/sqft — outlier rejected before ARV math)',
      });
      return {
        kept,
        rejected,
        medianPpsf: sorted[0].ppsf,
        band: { absMinPpsf: absMin, absMaxPpsf: absMax, lowPpsf: sorted[0].ppsf * lowFactor, highPpsf: sorted[0].ppsf * highFactor },
      };
    }
    const med2 = medianVal(ppsfRows.map(x => x.ppsf));
    return {
      kept: stage1,
      rejected,
      medianPpsf: med2,
      band: { absMinPpsf: absMin, absMaxPpsf: absMax, lowPpsf: med2 * lowFactor, highPpsf: med2 * highFactor },
    };
  }

  // 3+ comps: robust median PPSF band [lowFactor * med, highFactor * med]
  const medPpsf = medianVal(ppsfRows.map(x => x.ppsf));
  const lowPpsf = Math.max(absMin, medPpsf * lowFactor);
  const highPpsf = Math.min(absMax, medPpsf * highFactor);

  const kept = [];
  for (const r of stage1) {
    const amt = numVal(r && r.amount);
    const sqft = numVal(r && r.sqft);
    if (amt > 0 && sqft > 0) {
      const ppsf = amt / sqft;
      if (ppsf < lowPpsf) {
        rejected.push({
          comp: r,
          ppsf,
          reason: 'PPSF sanity band reject ($' + Math.round(ppsf) + '/sqft below band $' + Math.round(lowPpsf) + '-$' + Math.round(highPpsf) + '/sqft vs median $' + Math.round(medPpsf) + '/sqft — outlier rejected before ARV math)',
        });
        continue;
      }
      if (ppsf > highPpsf) {
        rejected.push({
          comp: r,
          ppsf,
          reason: 'PPSF sanity band reject ($' + Math.round(ppsf) + '/sqft above band $' + Math.round(lowPpsf) + '-$' + Math.round(highPpsf) + '/sqft vs median $' + Math.round(medPpsf) + '/sqft — outlier rejected before ARV math)',
        });
        continue;
      }
    }
    kept.push(r);
  }

  return {
    kept,
    rejected,
    medianPpsf: medPpsf,
    band: { absMinPpsf: absMin, absMaxPpsf: absMax, lowPpsf, highPpsf },
  };
}

/**
 * Rule 1: Quarantined properties produce NO ARV — flag and stop, never guess.
 */
function isQuarantined(subjectVerification, subject) {
  if (subjectVerification && subjectVerification.verdict === 'QUARANTINE') return true;
  if (subject && (subject.quarantined === true || subject.quarantineHold === true)) return true;
  if (subject && evaluateSqftConflict(subject).hasConflict) return true;
  return false;
}

module.exports = {
  SQFT_CONFLICT_PCT,
  ABS_MIN_PPSF,
  ABS_MAX_PPSF,
  REL_LOW_PPSF_FACTOR,
  REL_HIGH_PPSF_FACTOR,
  TWO_COMP_SPREAD_CAP,
  sanitizeAssumedFields,
  collectSqftReadings,
  evaluateSqftConflict,
  ppsfSanityBand,
  isQuarantined,
};
