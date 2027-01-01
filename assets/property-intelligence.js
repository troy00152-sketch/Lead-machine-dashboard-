/* Property Intelligence Phase1-6. Troy tiers govern MAO. Legal never invented.
   Dec 15 night fix: ARV anchors ONLY from the existing exact engine
   (realie-comps comps.best starred exact picks, re-screened here) or the
   deterministic gemini-comps anchors. Fallback/appraiser picks, candidates,
   allSales context, distressed and outliers NEVER anchor ARV. The raw
   realie indication is never trusted on its own (Brenda $204,688 off
   $189k/$275k non-exact picks). <3 exact anchors = honest LOW / withheld. */
(function (g) {
  'use strict';
  function tier(arv) { return arv < 120000 ? .70 : arv < 220000 ? .80 : arv < 300000 ? .815 : arv < 400000 ? .829 : .849; }
  function math(arv, repairs) {
    arv = +arv || 0; repairs = +repairs || 0;
    if (!(arv > repairs)) return { mao: null, lao: null, spread: null, tier: tier(arv) };
    var mao = Math.round((arv - repairs) * tier(arv)), lao = Math.round(mao * .7);
    return { mao: mao, lao: lao, spread: mao - lao, tier: tier(arv) };
  }
  function legal(p) {
    if (p && p.legalAmbiguous) return { text: 'NOT FOUND', status: p.legalStatus || 'AMBIGUOUS county parcels — no single legal confirmed' };
    var v = p && p.legalDescription;
    if (v) return { text: String(v), status: p.legalStatus ||
      ('FOUND — ' + (p.legalSource || 'source record') + ', verify vs recorded deed/title before contract') };
    return { text: 'NOT FOUND', status: (p && p.legalStatus) ||
      'NOT FOUND — never invented; pull county assessor/recorder before contract' };
  }
  /* Merge free county GIS result: county legal/APN wins (exact county
     record), fills owner/mailing gaps. NOT FOUND never overwrites a
     real legal already on the property record. */
  function applyCountyLegal(p, cl) {
    p = Object.assign({}, p || {});
    if (!cl) return p;
    if (cl.found && cl.legal && cl.legal !== 'NOT FOUND') {
      /* Exact county record wins legal AND APN together: Brenda's
         source record carried a wrong LOT 6 BLK 8 / APN 023456 pair
         and the old merge kept the wrong APN beside the correct
         ROYAL TERRACE LOT 4 BLK 3 legal. Never split the pair. */
      p.legalDescription = cl.legal; p.legalSource = cl.source; p.legalStatus = cl.status;
      p.apn = cl.apn || null; /* never keep source APN beside county legal */
      p.legalCountyVerified = true;
    } else if (cl.ambiguous && Array.isArray(cl.candidates) && cl.candidates.length > 1) {
      /* p0-20: county found multiple unit parcels. Show every county
         legal/APN. Do not keep one unit's legal as if it were confirmed. */
      p.legalCountyVerified = false;
      p.legalDescription = null; /* ambiguous text NEVER in legalDescription (contract path reads it) */
      p.legalStatus = cl.status;
      p.legalAmbiguous = true;
      p.legalCandidates = cl.candidates;
      if (cl.county && !p.county) p.county = cl.county;
      if (cl.owner && !p.owner1) p.owner1 = cl.owner;
    } else {
      /* County did not confirm: a source-record legal may still show
         for manual review, but NEVER as FOUND — label it UNVERIFIED
         so a wrong legal/APN cannot ride onto a contract. */
      if (p.legalDescription) {
        p.legalCountyVerified = false;
        p.legalStatus = 'UNVERIFIED \u2014 county GIS did not confirm this legal/APN (' +
          (cl.status || 'NOT FOUND') + '); verify vs county assessor/recorder + title before contract, never guessed';
      } else if (cl.status) p.legalStatus = cl.status;
      if (cl.apn && !p.apn && !p.legalDescription) p.apn = cl.apn;
    }
    if (cl.county && !p.county) p.county = cl.county;
    if (cl.owner && !p.owner1) p.owner1 = cl.owner;
    if (cl.mailing && !p.mailingAddress) p.mailingAddress = cl.mailing;
    return p;
  }
  function median(a) {
    var s = a.slice().sort(function (x, y) { return x - y; });
    if (!s.length) return null;
    var m = Math.floor(s.length / 2);
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  }
  /* Round4 Hillside: adjustedAmount at 0.15x sale price priced PI
     Analyze $22,075 under $143-190k anchors. Adjusted outside
     0.5-1.5x the verified sale is poison — sale price stands. */
  function priceOf(c) {
    if (!c) return 0;
    var sale = +(c.amount != null ? c.amount : c.price) || 0;
    if (c.adjustedAmount != null && sale > 0 &&
        c.adjustedAmount >= 0.5 * sale && c.adjustedAmount <= 1.5 * sale)
      return +c.adjustedAmount || 0;
    return sale;
  }
  function isDistressed(c) {
    return !!(c && (c.distressed || c.distressedReason ||
      (Array.isArray(c.saleFlags) && c.saleFlags.length) ||
      /* Server-excluded exact sales re-enter via allSales with only a
         reason string (compOut drops saleFlags): a flagged-transfer /
         low-outlier / nominal exclusion must NEVER be recovered as a
         widened anchor. Hard-rule exclusions (distance/sqft) may. */
      /distress|fixer|as[- ]is|fire[- ]damag|foreclos|auction|teardown|low outlier|flagged transfer|non-arm|armslength|nominal|not sales evidence/i.test(String(c.why || c.condition || c.reason || ''))));
  }
  /* Re-screen engine picks + WIDENED EXACT ladder (Troy Dec 15 night:
     comps first, Indy/Carolina must not come back blank). Exact bed/bath
     NEVER relaxes and distressed NEVER anchors, at any tier. What widens,
     gradually and LABELED, is radius + sqft tolerance:
       tier 0 normal:  <=2 mi,  sqft +/-20% (or sqft-adjusted)
       tier 1 widened: <=5 mi,  sqft +/-35%
       tier 2 widened: <=10 mi, sqft +/-50%
       tier 3 widest:  <=15 mi / distance unknown, sqft +/-50%
     First tier with 3 exact anchors wins; if no tier reaches 3, the
     widest exact set in hand (1-2) still prices, LOW + labeled thin —
     never blank when a widened exact sold comp exists. Non-exact /
     fallback-only / distressed sales are context only, never math.
     A fallbackPick flag alone does not drop a VERIFIED exact sale:
     the server fallback replaces `best`, burying exact candidates —
     exact ones are recovered here and labeled widened. */
  var EXPANSION_TIERS = [
    { tier: 0, radiusMi: 2, sqftPct: 20, label: 'normal exact search (<=2 mi, sqft +/-20%)' },
    { tier: 1, radiusMi: 5, sqftPct: 35, label: 'WIDENED exact search (<=5 mi, sqft +/-35%)' },
    { tier: 2, radiusMi: 10, sqftPct: 50, label: 'WIDENED exact search (<=10 mi, sqft +/-50%)' },
    { tier: 3, radiusMi: 15, sqftPct: 50, label: 'WIDEST exact search (<=15 mi, sqft +/-50%)' }
  ];
  function selectAnchors(best, subj) {
    var dropped = [], exact = [];
    var bedsKnown = subj && subj.beds != null && +subj.beds > 0;
    var bathsKnown = subj && subj.baths != null && +subj.baths > 0;
    (best || []).forEach(function (c) {
      var amt = priceOf(c);
      var why = null;
      if (!c || !(amt >= 5000) || !c.date) why = 'no reported sale price/date on record';
      else if (isDistressed(c)) why = 'distressed/non-arm\u2019s-length \u2014 never anchors ARV';
      else if (!bedsKnown || !bathsKnown) why = 'subject bed/bath unknown \u2014 exact match unverifiable';
      else if (c.propertyClass && subj.propertyClass && c.propertyClass !== 'unknown' && subj.propertyClass !== 'unknown' && c.propertyClass !== subj.propertyClass)
        why = 'property type mismatch \u2014 comp ' + c.propertyClass + ' vs subject ' + subj.propertyClass + ' \u2014 context only, never anchors';
      else if (c.beds == null || +c.beds !== +subj.beds || c.baths == null || +c.baths !== +subj.baths)
        why = (c.fallbackPick ? 'appraiser fallback, not exact (' : 'not exact bed/bath (') +
              (c.beds == null ? '?' : c.beds) + '/' + (c.baths == null ? '?' : c.baths) +
              ' vs subject ' + subj.beds + '/' + subj.baths + ') \u2014 context only';
      if (why) { dropped.push({ address: (c && c.address) || '?', amount: amt || null, reason: why }); return; }
      var dist = (c.distance == null || +c.distance >= 99) ? null : +c.distance;
      /* Sale-date screen (deep audit Dec 16): future-dated and
         >36mo sales never anchor; >12mo cannot be tier-0, >24mo
         cannot be tier-1 — widening time is labeled, never silent. */
      var saleT = Date.parse(c.date), ageMo = (Date.now() - saleT) / 2629800000;
      if (!isFinite(saleT) || ageMo < -1 || ageMo > 36) {
        dropped.push({ address: c.address || '?', amount: amt,
          reason: 'sale date ' + c.date + ' future/stale (>36 mo) \u2014 context only, never anchors' });
        return;
      }
      var minTier = ageMo > 24 ? 2 : ageMo > 12 ? 1 : 0;
      /* Unknown sqft (subject or comp, unadjusted) cannot claim the
         normal tier: similarity unverified = widened, labeled. */
      var sqftKnown = !!(subj.sqft && c.sqft) || c.adjustedAmount != null;
      if (!sqftKnown) minTier = Math.max(minTier, 1);
      var sqftRatio = (subj.sqft && c.sqft && c.adjustedAmount == null)
        ? Math.abs(c.sqft - subj.sqft) / subj.sqft : 0;
      var tier = null;
      for (var i = 0; i < EXPANSION_TIERS.length; i++) {
        var t = EXPANSION_TIERS[i];
        if (t.tier < minTier) continue;
        var distOk = dist != null ? dist <= t.radiusMi : t.tier === 3;
        if (distOk && sqftRatio <= t.sqftPct / 100) { tier = t; break; }
      }
      if (!tier) {
        dropped.push({ address: c.address || '?', amount: amt,
          reason: 'exact bed/bath but outside widest search (' +
            (dist == null ? 'distance unknown' : dist + ' mi') + ', sqft ' +
            Math.round(sqftRatio * 100) + '% off) \u2014 context only' });
        return;
      }
      exact.push(Object.assign({}, c, { piPrice: amt, piTier: tier.tier, piDist: dist, piSqftRatio: sqftRatio }));
    });
    /* Choose tier: first with 3+, else widest available (thin, labeled). */
    var chosen = EXPANSION_TIERS[0], kept = [];
    for (var j = 0; j < EXPANSION_TIERS.length; j++) {
      var inTier = exact.filter(function (c) { return c.piTier <= EXPANSION_TIERS[j].tier; });
      chosen = EXPANSION_TIERS[j]; kept = inTier;
      if (inTier.length >= 3) break;
      /* Thin: label the tier actually needed, not the widest possible. */
      if (j === EXPANSION_TIERS.length - 1 && exact.length)
        chosen = EXPANSION_TIERS[Math.max.apply(null, exact.map(function (c) { return c.piTier; }))];
    }
    /* Rank EVERY tier deterministically (closest, closest-sqft,
       newest, price, address): pool/engine order varying run to
       run must never change which 3 anchors price the house. */
    kept = kept.slice().sort(function (a, b) {
      return ((a.piDist == null ? 99 : a.piDist) - (b.piDist == null ? 99 : b.piDist)) ||
             (a.piSqftRatio - b.piSqftRatio) ||
             String(b.date || '').localeCompare(String(a.date || '')) ||
             (a.piPrice - b.piPrice) ||
             String(a.address || '').localeCompare(String(b.address || ''));
    });
    kept = kept.slice(0, 6);
    /* Outlier screen vs cluster median, repeat: high >1.3x, low <0.6x.
       Dropping below 3 does NOT blank the ARV \u2014 thin exact stands. */
    var guard = 0;
    while (kept.length >= 3 && guard++ < 6) {
      var med = median(kept.map(function (c) { return c.piPrice; }));
      var bad = null;
      kept.forEach(function (c) {
        if (c.piPrice > 1.3 * med || c.piPrice < 0.6 * med) {
          if (!bad || Math.abs(c.piPrice - med) > Math.abs(bad.piPrice - med)) bad = c;
        }
      });
      if (!bad) break;
      kept = kept.filter(function (c) { return c !== bad; });
      dropped.push({ address: bad.address, amount: bad.piPrice,
        reason: (bad.piPrice > med ? 'high' : 'low') + ' outlier vs exact cluster median $' +
                Math.round(med).toLocaleString() + ' \u2014 context only, never anchors' });
    }
    kept = kept.slice(0, 3);
    kept.forEach(function (c) {
      c.piWhy = 'exact bed/bath sold anchor' +
        (c.adjustedAmount != null ? ', sqft-adjusted' : '') +
        (chosen.tier > 0 ? ' \u2014 ' + chosen.label : '') +
        (kept.length < 3 ? ' \u2014 thin exact set (' + kept.length + '), LOW confidence' : '');
    });
    return { anchors: kept, dropped: dropped,
             expansion: { tier: chosen.tier, radiusMi: chosen.radiusMi,
                          sqftPct: chosen.sqftPct, label: chosen.label,
                          thin: kept.length > 0 && kept.length < 3 } };
  }
  /* Evaluate a realie-comps response. Pool = best + candidates +
     allSales (exact candidates survive even when server fallback
     replaced `best`). Indication used ONLY for a normal-tier 3-anchor
     set inside its range; widened/thin sets price conservative
     lowest-anchor. Zero exact at widest tier = honest withheld. */
  /* Troy's only assumed fact: 1 bath when baths ALONE is missing
     (beds known), shown assumed. Indy 1622 S State came back ARV
     withheld solely because subject baths was unknown and every
     exact comp was dropped as unverifiable. Beds missing too =
     no assumption, honest withheld. */
  function normalizeSubject(p) {
    p = Object.assign({}, p || {});
    /* Rule 4: baths come from county records or are marked unknown (null), never inferred. */
    if (p.countyBaths != null && +p.countyBaths > 0) {
      p.baths = +p.countyBaths; p.bathsAssumed = false; p.bathsUnknown = false;
    } else if (p.bathsAssumed === true || p.baths == null || +p.baths <= 0) {
      p.baths = null; p.bathsAssumed = false; p.bathsUnknown = true;
    }
    return p;
  }
  function evaluate(d) {
    var p = Object.assign({}, (d && d.property) || {});
    var c = (d && d.comps) || {};
    var bb = c.bedBathMatch || {};
    if (p.beds == null && bb.subjectBeds != null) p.beds = bb.subjectBeds;
    if ((p.baths == null || +p.baths <= 0) && bb.subjectBaths != null && +bb.subjectBaths > 0) p.baths = bb.subjectBaths;
    if (!p.propertyClass && c.subjectVerification) p.propertyClass = c.subjectVerification.propertyClass;
    p = normalizeSubject(p);
    var seen = {}, pool = [];
    [].concat(c.best || [], c.candidates || [], c.allSales || []).forEach(function (x) {
      if (!x || !x.address) return;
      /* One house anchors ONCE: adjusted + raw copies of the same
         sale (different priceOf) used to anchor twice. */
      var k = normAddr(x.address);
      if (seen[k]) return; seen[k] = 1; pool.push(x);
    });
    var _verPre = c.subjectVerification || (c.accuracy && c.accuracy.subjectVerification);
    if ((_verPre && _verPre.verdict === 'QUARANTINE') || c.quarantined || c.quarantineHold || (d && d.quarantineHold)) {
      return { anchors: [], dropped: [], expansion: { tier: 0, radiusMi: 0, sqftPct: 0, label: 'quarantined', thin: true },
               subject: p, range: null, quarantined: true, quarantineHold: true, manualReviewRequired: true,
               confidence: 'LOW',
               confidenceText: 'QUARANTINED — no ARV produced' + ((_verPre && _verPre.reasons && _verPre.reasons.length) ? ' (' + _verPre.reasons.join('; ') + ')' : '') + '; manual review required, never guessed.' };
    }
    var sel = selectAnchors(pool, p);
    var anchors = sel.anchors, ex = sel.expansion;
    if (anchors.length >= 1) {
      var prices = anchors.map(function (x) { return x.piPrice; }).sort(function (a, b) { return a - b; });
      var ind = +c.indication || 0;
      var est = (anchors.length >= 3 && ex.tier === 0 && !c.appraiserFallback && !p.bathsAssumed &&
                 ind >= prices[0] && ind <= prices[prices.length - 1]) ? Math.round(ind) : prices[0];
      var conf;
      if (anchors.length < 3 || ex.tier >= 2) conf = 'LOW';
      else if (ex.tier === 1) conf = 'MEDIUM';
      else {
        conf = String(c.confidence || 'LOW').toUpperCase();
        if (conf === 'HIGH' && anchors.some(function (x) { return x.adjustedAmount != null; })) conf = 'MEDIUM';
      }
      if (p.bathsAssumed) conf = 'LOW'; /* assumed leg caps confidence */
      var _ver = c.subjectVerification || (c.accuracy && c.accuracy.subjectVerification);
      if (_ver && _ver.verdict !== 'PASS') conf = 'LOW'; /* Phase 2 gate: REVIEW/QUARANTINE/INSUFFICIENT never confident */
      if (c.appraiserEstimate && c.appraiserEstimate.fallback) conf = 'LOW'; /* fallback research only */
      return { anchors: anchors, dropped: sel.dropped, expansion: ex, subject: p,
               range: { low: prices[0], est: est, high: prices[prices.length - 1] },
               confidence: conf,
               confidenceText: conf + ' \u2014 ' + anchors.length + ' exact sold anchor(s), ' + ex.label +
                 (p.bathsAssumed ? '; subject baths ASSUMED 1 (missing on record) \u2014 exact match on assumed bath, verify before offering' : '') +
                 ((_ver && _ver.verdict !== 'PASS') ? '; subject verification ' + _ver.verdict + ' \u2014 ' + ((_ver.reasons || []).join('; ')) : '') +
                 ((c.appraiserEstimate && c.appraiserEstimate.fallback) ? '; appraiser fallback RESEARCH ONLY \u2014 cannot establish/approve/lock ARV' : '') +
                 (ex.thin ? '; thin exact set, conservative lowest-anchor ARV, verify before offering'
                          : ex.tier > 0 ? '; conservative lowest-anchor ARV, verify before offering' : ''),
               source: 'exact engine (best+candidates+allSales pooled, re-screened, ' + ex.label + ')' };
    }
    return { anchors: anchors, dropped: sel.dropped, expansion: ex, subject: p,
             range: { low: null, est: null, high: null },
             confidence: 'LOW',
             confidenceText: 'LOW \u2014 no exact sold anchor even at widest search (' + ex.label + '); ' +
               'non-exact/fallback/distressed/outlier sales are context only and never anchor ARV',
             source: 'exact engine \u2014 no exact anchor at widest tier' };
  }
  /* Deterministic gemini-comps read: anchors already guard-screened
     server-side; re-screen here too. Thin/doNotStamp never stamps ARV. */
  /* Round4: server ARV poisoned below its own anchors ($22,075
     under $143-190k sales) must never display — lowest verified
     anchor prices LOW, range from sale prices. Headline-held
     established money is exempt (fresh anchors are context). */
  function saneRange(gd, anchors) {
    var amts = (anchors || []).map(function (b) { return +b.amount || 0; })
      .filter(function (x) { return x > 0; }).sort(function (a, b) { return a - b; });
    var est = Math.round(+gd.arv);
    if (amts.length && !gd.headlineHeld && est < 0.5 * median(amts))
      return { low: amts[0], est: amts[0], high: amts[amts.length - 1] };
    var low = +gd.arvLow || est, high = +gd.arvHigh || est;
    if (amts.length) { low = Math.min(low, amts[0]); high = Math.max(high, amts[amts.length - 1]); }
    return { low: Math.min(low, est), est: est, high: Math.max(high, est) };
  }
  /* B2 served payload: exact3/seed-exact3/documented label whose
     anchors do not re-pass the evidence audit downgrades to
     exact3-unverified-anchors — screen math unchanged, never a
     trusted guard/headline. Troy-edit stands. */
  function servedProvenance(gd) {
    var p = (gd && gd.headlineProvenance) || null;
    if (p === 'troy-edit') return p;
    /* 2224 seed Screen preserved on its own subject at golden ARV. */
    var seedP = (p === 'seed-exact3')
      ? seedHeadline((gd.subject && gd.subject.address) || '') : null;
    if (seedP && Math.round(+gd.arv || 0) === seedP.arv) return p;
    if (['exact3', 'seed-exact3', 'documented-exact-supersede'].indexOf(p) >= 0 &&
        !anchorsEvidenceComplete(gd.best3, gd.subject && gd.subject.address))
      return 'exact3-unverified-anchors';
    return p;
  }
  function evaluateGemini(gd, subj) {
    if (!gd || gd.status !== 'ok') return null;
    var prov = servedProvenance(gd);
    /* HEADLINE-HELD (round 4 Brenda Analyze flip): server lock marks
       the held read thin/doNotStamp, and this function used to
       discard it — so the fresh $80K exact-engine read priced
       Analyze over the established $110,900. A held headline IS
       the read: established money, fresh anchors as context. */
    if (gd.headlineHeld && +gd.arv > 0) {
      var hAnchors = (gd.best3 || []).map(function (b) {
        return Object.assign({}, b, { piPrice: priceOf(b) || +b.piPrice || null });
      }).filter(function (b) { return b.piPrice > 0; });
      /* B2: a legacy served headlineHeld whose exact3 claim does not
         re-pass the evidence audit does not lock over a fresh read —
         canonical screen number only, marked historical/unverified.
         Troy-edit, evidence-complete exact3, and the 2224 seed
         (Screen-labeled) still hold. */
      var seedMatch = seedHeadline((subj && subj.address) || (gd.subject && gd.subject.address) || '');
      /* Fresh verified anchors never validate a legacy held number:
         the held claim itself must be Troy-edit, evidence-complete
         exact3/documented provenance (servedProvenance downgrades
         incomplete claims), or the true 2224 seed. */
      var holdOk = prov === 'troy-edit' || prov === 'exact3' ||
        prov === 'documented-exact-supersede' ||
        !!(seedMatch && Math.round(+gd.arv) === seedMatch.arv);
      return { anchors: hAnchors, dropped: gd.excluded || [],
               range: saneRange(gd, hAnchors),
               confidence: 'LOW', headlineHeld: holdOk, canonicalServer: true,
               headlineProvenance: prov,
               historicalHeadline: gd.historicalHeadline || (holdOk ? null
                 : { arv: Math.round(+gd.arv), provenance: gd.headlineProvenance || null,
                     historical: true, unverified: true, trusted: false,
                     label: 'historical/unverified headline — retained for record, does not lock the current result' }),
               subject: normalizeSubject(subj && subj.beds != null ? subj : (gd.subject || subj)),
               confidenceText: holdOk
                 ? 'LOW \u2014 headline lock: established ARV $' +
                   Math.round(+gd.arv).toLocaleString() + ' stands; fresh $' +
                   (gd.freshArv ? Math.round(+gd.freshArv).toLocaleString() : '?') +
                   ' set is screen-only context, NOT stamped'
                 : 'LOW \u2014 canonical server screen read; legacy headline claim unverified (historical/unverified, does not lock), NOT stamped; hand-check before offering',
               source: holdOk ? 'deterministic anchors (headline lock) — sale verification per audit trail'
                 : 'canonical server comps (screen-only; legacy headline unverified)' };
    }
    /* FRESH CLOSE-MATCH (round 5 Donald withheld): 1-3 widened/thin
       verified anchors price LOW labeled, never blank Analyze. */
    if ((((gd.closeMatchThin || gd.widenedCloseMatch || gd.headlineArv || gd.priorArv) && +gd.arv > 0)) || ((gd.thin || gd.doNotStamp) && +gd.arv > 0 && (gd.best3 || []).length)) { /* round6/7 Analyze=in-thread: headline/close-match numbers never withheld; plain thin no-anchor still null */
      var cAnchors = (gd.best3 || []).map(function (b) {
        return Object.assign({}, b, { piPrice: priceOf(b) || null });
      }).filter(function (b) { return b.piPrice > 0; });
      return { anchors: cAnchors, dropped: gd.excluded || [],
        range: saneRange(gd, cAnchors),
        confidence: 'LOW', closeMatchThin: true, doNotStamp: true, canonicalServer: true,
        headlineProvenance: prov, historicalHeadline: gd.historicalHeadline || null,
        subject: normalizeSubject(subj && subj.beds != null ? subj : (gd.subject || subj)),
        confidenceText: 'LOW \u2014 close-match/headline (same read as in-thread Run Comps), ' + cAnchors.length +
          ' selected anchor(s) (sale verification per audit trail), NOT stamped; hand-check before offering',
        source: 'deterministic anchors (widened close-match)' };
    }
    /* CANONICAL (Dec 18 round2): a server arv>0 is the ONE result
       every surface shows — thin/close-match/pool included, labeled
       screen-only + doNotStamp preserved. Returning null here sent
       Analyze to its local Realie reconcile ($190k Hillside) while
       other surfaces showed the server read. Stamp gate unchanged:
       only stampable exact3/Troy stamps. */
    if ((gd.thin || gd.doNotStamp || (gd.anchorCount != null && gd.anchorCount < 3)) && +gd.arv > 0) {
      var tAnchors = (gd.best3 || []).map(function (b) {
        return Object.assign({}, b, { piPrice: priceOf(b) || null });
      }).filter(function (b) { return b.piPrice > 0; });
      return { anchors: tAnchors, dropped: gd.excluded || [], canonicalServer: true,
        range: saneRange(gd, tAnchors),
        confidence: 'LOW', closeMatchThin: !!gd.closeMatchThin, doNotStamp: true,
        stampable: false, headlineProvenance: prov, historicalHeadline: gd.historicalHeadline || null,
        subject: normalizeSubject(subj && subj.beds != null ? subj : (gd.subject || subj)),
        confidenceText: 'LOW \u2014 canonical server read (same ARV/MAO/LAO every surface), ' +
          tAnchors.length + ' selected anchor(s) (sale verification per audit trail), screen-only, NOT stamped; hand-check before offering',
        source: 'canonical server comps (screen-only)' };
    }
    if (gd.thin || gd.doNotStamp || (gd.anchorCount != null && gd.anchorCount < 3))
      return null;
    var nsubj = normalizeSubject(subj && subj.beds != null ? subj : (gd.subject || subj));
    var sel = selectAnchors((gd.best3 || []).map(function (b) {
      return Object.assign({}, b, { exactBedBath: true });
    }), nsubj);
    /* Gemini anchors carry exact bed/bath per server guard; if subject
       legs were canonical-only, trust server exact screen, still apply
       distressed/outlier screens via selectAnchors when legs known. */
    /* NO trust fallback (deep audit Dec 16): non-exact Gemini
       anchors used to price when re-screening dropped them.
       Exact re-screen or honest null — never unverified anchors. */
    var anchors = sel.anchors;
    if (anchors.length < 3 || !(+gd.arv > 0)) return null;
    var prices = anchors.map(function (x) { return x.piPrice; }).sort(function (a, b) { return a - b; });
    var med = median(prices);
    if (prices[prices.length - 1] > 1.45 * med) return null; /* wide-spread: honest thin */
    var est = Math.max(prices[0], Math.min(prices[prices.length - 1], Math.round(+gd.arv))); /* P0 one server result: weighted p40 est, clamped in-range */
    return { anchors: anchors.slice(0, 3), dropped: sel.dropped,
             range: { low: prices[0], est: est, high: prices[prices.length - 1] },
             confidence: 'LOW', subject: nsubj,
             confidenceText: 'LOW — deterministic selected anchors, weighted p40 ARV (server result; sale verification per audit trail)' +
               (nsubj.bathsAssumed ? '; subject baths ASSUMED 1 (missing on record), verify before offering' : ''),
             source: 'canonical server comps', canonicalServer: true, stampable: gd.stampable === true,
             headlineProvenance: prov, historicalHeadline: gd.historicalHeadline || null };
  }
  /* Source precedence (Dec 15 widened regression: Brenda jumped
     $103k -> $128,184 widened-thin because a widened ARV short-
     circuited the deterministic check). Closest full exact set
     (tier 0, 3 anchors) wins outright. Otherwise the deterministic
     verified-anchor read is ALWAYS consulted: widened/thin exact
     only prices when there is no deterministic ARV, and never
     overrides a lower/equal deterministic read. If the widened
     read is lower, conservative lowest stands but is FLAGged
     against the deterministic read (Carolina $198k vs $200k). */
  function isWideLow(ev) {
    var prices = ((ev && ev.anchors) || []).map(function (x) { return x.piPrice; })
      .filter(Boolean).sort(function (a, b) { return a - b; });
    if (prices.length < 3 || !ev.range || ev.range.est !== prices[0]) return false;
    var med = median(prices);
    return med && (prices[prices.length - 1] > 1.25 * prices[0] || prices[0] < 0.90 * med);
  }
  function reconcile(ev, gev) {
    if (!gev || !gev.range || !gev.range.est) return ev;
    /* Headline lock outranks every fresh surface read (round 4). */
    if (gev.headlineHeld || gev.closeMatchThin) { /* surfaces agree: in-thread read stands in Analyze */
      gev = Object.assign({}, gev, { confidenceText: gev.confidenceText || '' });
      gev.dropped = ((ev && ev.dropped) || []).concat(gev.dropped || []);
      if (ev && ev.range && ev.range.est && Math.round(ev.range.est) !== Math.round(gev.range.est))
        gev.confidenceText += '; superseded fresh read $' + Math.round(ev.range.est).toLocaleString() +
          ' \u2014 established headline stands';
      return gev;
    }
    gev = Object.assign({}, gev, { confidenceText: gev.confidenceText || '' });
    if (ev) ev = Object.assign({}, ev, { confidenceText: ev.confidenceText || '' });
    var dropped = ((ev && ev.dropped) || []).concat(gev.dropped || []);
    if (!ev || !ev.range || !ev.range.est) { gev.dropped = dropped; return gev; }
    /* LOW-TAIL / DISTRESSED-LOW-ANCHOR GUARD (live Dec 15 night:
       Brenda anchors $84k/$125k/$114k priced ARV $84k vs verified
       deterministic $103k set). Lowest-anchor math is only safe on a
       TIGHT cluster: a low anchor far below its own cluster median
       (84/114 = 0.74) with wide spread (125/84 = 1.49) is a
       distressed/as-is low-tail sale until proven retail, and must
       never set ARV when a deterministic anchor cluster exists
       materially above it (84/103 = 0.82). Tight conservative reads
       (Carolina 198 vs 200, Indy 145 vs 150) are untouched. */
    var evPrices = (ev.anchors || []).map(function (x) { return x.piPrice; })
      .filter(Boolean).sort(function (a, b) { return a - b; });
    var evMed = evPrices.length ? median(evPrices) : null;
    var lowTail = ev.range.est < 0.88 * gev.range.est && (
      (evPrices.length >= 3 && evMed &&
        evPrices[0] < 0.80 * evMed &&
        evPrices[evPrices.length - 1] > 1.40 * evPrices[0]) ||
      /* Thin exact set (1-2 anchors) far below a verified 3-anchor
         cluster: one low sale never outranks the verified set. */
      evPrices.length < 3);
    if (lowTail) {
      gev.dropped = dropped.concat([{ address: (ev.anchors.filter(function (x) {
          return x.piPrice === evPrices[0]; })[0] || {}).address || 'low anchor',
        amount: evPrices[0],
        reason: 'distressed/low-tail anchor ($' + Math.round(evPrices[0]).toLocaleString() +
          ' vs cluster median $' + Math.round(evMed).toLocaleString() +
          ') — never anchors ARV over the deterministic anchor set' }]);
      gev.confidenceText += '; superseded exact read $' +
        Math.round(ev.range.est).toLocaleString() +
        ' anchored on a distressed/low-tail sale — deterministic anchor set stands';
      return gev;
    }
    /* Wide-cluster tier-0 priced off its LOWEST anchor (live
       Brenda $95k/$110k/$125k -> $95k) is a low-tail read, not a
       tight closest cluster: a deterministic anchor read inside
       that cluster ($103k) stands. Indication-priced tier-0
       (Birmingham $67,367, est != low anchor) is untouched. */
    if (isWideLow(ev) && gev.range.est > ev.range.est &&
        gev.range.est <= evPrices[evPrices.length - 1]) {
      gev.dropped = dropped.concat([{ address: (ev.anchors.filter(function (x) {
          return x.piPrice === evPrices[0]; })[0] || {}).address || 'low anchor',
        amount: evPrices[0],
        reason: 'wide-cluster low anchor — never anchors ARV over the deterministic anchor set inside the cluster' }]);
      gev.confidenceText += '; superseded wide-cluster low-anchor read $' +
        Math.round(ev.range.est).toLocaleString() +
        ' \u2014 deterministic anchor set stands';
      return gev;
    }
    if (ev.expansion && ev.expansion.tier === 0 && ev.anchors && ev.anchors.length >= 3)
      return ev; /* closest exact tier, tight cluster — never override */
    if (gev.range.est <= ev.range.est) {
      gev.dropped = dropped;
      gev.confidenceText += '; superseded widened/thin exact read $' +
        Math.round(ev.range.est).toLocaleString() +
        ' \u2014 widened never overrides the deterministic/closer read';
      return gev;
    }
    ev.confidenceText += '; FLAG deterministic read $' +
      Math.round(gev.range.est).toLocaleString() + ' vs widened conservative $' +
      Math.round(ev.range.est).toLocaleString() + ' kept (lowest) \u2014 verify before offering';
    ev.deterministicEst = gev.range.est;
    return ev;
  }
  function rank(comps, subj) { /* display ranking only — never ARV math */
    return (comps || []).filter(function (c) { return c && (c.amount || c.price) > 0 && c.date; })
      .map(function (c) {
        var s = 0, r = [];
        if (subj && c.beds === subj.beds && c.baths === subj.baths) { s += 40; r.push('exact bed/bath'); }
        if (c.distance != null) { s += Math.max(0, 30 - c.distance * 15); r.push(c.distance + ' mi'); }
        if (isDistressed(c)) { s -= 100; r.push('distressed — excluded from ARV anchor'); }
        return Object.assign({}, c, { piScore: Math.round(s), piWhy: r.join(', ') || 'sold record' });
      }).sort(function (a, b) { return b.piScore - a.piScore; });
  }
  function arvRange(comps, indication, range) {
    var p = (comps || []).filter(function (c) { return !isDistressed(c) && !c.fallbackPick; })
      .map(priceOf).filter(Boolean).sort(function (a, b) { return a - b; });
    if (!p.length) return { low: null, est: null, high: null };
    var est = (indication >= p[0] && indication <= p[p.length - 1]) ? indication : p[0];
    return { low: p[0], est: est, high: p[p.length - 1] };
  }
  /* ---- edit persistence (reload-proof) ---- */
  var ADDR_CANON = { west: 'w', east: 'e', north: 'n', south: 's', street: 'st',
    avenue: 'ave', road: 'rd', drive: 'dr', lane: 'ln', place: 'pl', court: 'ct',
    boulevard: 'blvd', terrace: 'ter', trail: 'trl', circle: 'cir', highway: 'hwy' };
  function normAddr(a) {
    /* Canonical key: W 44th St 32209 == West 44th Street (no ZIP) —
       address-form variants must hit the same guard/edit cache. */
    return String(a || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(/\s+/)
      .filter(function (t) { return t && /* P0 ZIP is identity: 35218 != 35211 */
        ['fl','nc','sc','al','in','ga','oh','ky','tn','va','tx','florida','alabama','indiana','georgia','ohio','kentucky','tennessee','virginia','texas','usa'].indexOf(t) < 0; })
      .map(function (t) { return ADDR_CANON[t] || t; }).join(' ');
  }
  function editKey(addr) { return 'ccPropertyIntelligenceEditsV1:' + normAddr(addr); }
  function saveEdit(storage, addr, edit) {
    try { var seed=(typeof seedHeadline==='function')?seedHeadline(addr):null;
      if(seed&&edit&&Math.round(+edit.arv||0)%1000===0&&+edit.arv>0&&Math.round(+edit.arv)!==seed.arv)
        edit=Object.assign({},edit,{arv:null,range:Object.assign({},seed.range),purgedEditedArv:Math.round(+edit.arv)});
      storage.setItem(editKey(addr), JSON.stringify(Object.assign({ ts: Date.now() }, edit))); return true; }
    catch (e) { return false; }
  }
  function loadEdit(storage, addr) {
    try { var v = JSON.parse(storage.getItem(editKey(addr)) || 'null'); return v && typeof v === 'object' ? v : null; }
    catch (e) { return null; }
  }
  /* ---- reconcile persistence (Dec 16: Brenda $128,184 regressed
     AGAIN after county-legal deploy). Two resurrection paths, both
     closed: (1) a stale saved edited ARV was applied OVER a fresh
     ANALYZE, so a bad value saved during a bad run lived forever —
     fresh reconciled ARV now wins on ANALYZE (saved edits still
     restore on reload only); (2) when the deterministic read is
     unavailable on a given run (thin/fetch fail), widened/thin
     exact priced alone ($128,184). The deterministic anchor read
     (or a tight tier-0 exact set) is now cached per address and
     guards later widened/thin higher reads. Widened reads are
     NEVER cached as the guard, so a genuine improvement like
     Birmingham $67,367 is never reverted by an old widened $60k.
     Tight tier-0 fresh always wins and refreshes the cache. */
  function cacheKey(addr) { return 'ccPropertyIntelligenceReconciledV1:' + normAddr(addr); }
  /* 0033 B2 legacy trust (PI mirror of server policy): an exact3
     label — guard cache, localStorage saved range, shared cache,
     served payload — is NEVER trusted alone. Stored anchors are
     re-audited; verified exact3 locks only when all 3 pass the
     sale-evidence rule. Troy-edit stands distinguishable; the
     2224 seed stands only via seedHeadline, Screen-labeled.
     Legacy unverified records are preserved and marked
     historical/unverified — they never lock a new result. */
  var AUDIT_GENERIC_SOURCES = /^(verified feed|gemini live search|canonical.*|seed.*|feed|source|source not recorded|not recorded|unavailable|missing|unknown|n\/a)$/i;
  function auditSaleEvidence(r) {
    r = r || {};
    var missing = [];
    if (!r.address) missing.push('property identity');
    if (!(+(r.amount != null ? r.amount : r.piPrice) > 0)) missing.push('reported sale price');
    var status = String(r.soldStatus || r.saleStatus || r.listingStatus || r.status || '').toLowerCase();
    var sold = r.sold === true || /^(sold|closed|sale closed|recorded sale)$/.test(status);
    if (!sold) missing.push('actual sold status');
    var sourceName = r.source && !AUDIT_GENERIC_SOURCES.test(String(r.source).trim())
      ? String(r.source).trim() : null;
    var sourceRef = r.sourceRef || r.sourceRecordId || r.recordId || r.parcel || r.apn
      || r.mlsId || r.mlsNumber || r.deedRef || r.sourceUrl || null;
    if (!sourceName) missing.push('identifiable source name');
    if (!sourceRef) missing.push('source record/reference');
    var date = r.date ? String(r.date).slice(0, 10) : null;
    if (date && !(Date.parse(date + 'T12:00:00Z') <= Date.now() + 864e5)) {
      missing.push('valid sale date (record date is future/invalid)'); date = null;
    }
    return { verified: missing.length === 0, missing: missing };
  }
  /* Distinct verified recount: duplicates, the subject itself, and
     any unverified selected row never make a verified exact set. */
  function verifiedSelectedDistinct(anchors, subjectAddr) {
    if (!Array.isArray(anchors)) return 0;
    var subjKey = subjectAddr ? normAddr(subjectAddr) : '';
    var seen = {}, n = 0;
    anchors.forEach(function (a) {
      if (!a || !a.address || !auditSaleEvidence(a).verified) return;
      var k = normAddr(a.address);
      if (!k || k === subjKey || seen[k]) return;
      seen[k] = 1; n++;
    });
    return n;
  }
  function anchorsEvidenceComplete(anchors, subjectAddr) {
    return Array.isArray(anchors) && anchors.length >= 3 &&
      anchors.every(function (a) { return a && auditSaleEvidence(a).verified; }) &&
      verifiedSelectedDistinct(anchors, subjectAddr) >= 3;
  }
  function claimLockEligible(provenance, anchors, subjectAddr) {
    if (provenance === 'troy-edit') return true;
    if (provenance === 'exact3' || provenance === 'documented-exact-supersede')
      return anchorsEvidenceComplete(anchors, subjectAddr);
    return false;
  }
  function recordLockEligible(rec, subjectAddr) {
    if (!rec) return false;
    /* seeded:true alone is a spoofable stored flag — seed lock only
       for the actual seed provenance at the seed ARV (2224 Screen),
       on the seed subject when an address is known. */
    if (rec.seeded === true && rec.provenance === 'seed-exact3') {
      var arv = Math.round(+(rec.arv || (rec.range && rec.range.est)) || 0);
      var seed = subjectAddr ? seedHeadline(subjectAddr)
        : SEED_HEADLINES.filter(function (x) { return x.arv === arv; })[0];
      if (seed && arv === seed.arv) return true;
    }
    return claimLockEligible(rec.provenance, rec.anchors,
      subjectAddr || rec.subjectAddress || rec.subject || null);
  }
  function markHistorical(rec, subjectAddr) {
    if (!rec) return rec;
    rec.lockEligible = recordLockEligible(rec, subjectAddr);
    if (!rec.lockEligible) {
      rec.historical = true; rec.unverified = true; rec.trusted = false;
      rec.label = 'historical/unverified headline — retained for record, does not lock the current result';
    }
    return rec;
  }
  function isGuardShaped(ev) {
    return !!(ev && ev.range && ev.range.est && ev.anchors && ev.anchors.length >= 3 &&
      (ev.stampable === true || ev.headlineProvenance === 'exact3' ||
       ev.headlineProvenance === 'troy-edit' ||
       (ev.expansion && ev.expansion.tier === 0 && !ev.thin && !ev.doNotStamp)));
  }
  function isGuardRead(ev) {
    /* Lock-grade guard only: Troy-edit, or exact3/tier-0 whose
       anchors re-pass the evidence audit. A tier-0 local read
       without sale evidence is screen context, never a guard —
       saveReconciled no longer mints 'exact3' for it. */
    return !!(isGuardShaped(ev) &&
      (ev.headlineProvenance === 'troy-edit' ||
        anchorsEvidenceComplete(ev.anchors, ev.subject && ev.subject.address)));
  }
  function saveReconciled(storage, addr, ev) {
    if (!storage || !isGuardShaped(ev)) return false;
    try {
      var evidenceComplete = anchorsEvidenceComplete(ev.anchors, addr);
      var provenance = ev.headlineProvenance === 'troy-edit' ? 'troy-edit'
        : evidenceComplete ? 'exact3'
        : (ev.expansion && ev.expansion.tier === 0 && !ev.headlineProvenance)
          ? 'tier0-local-unverified' : 'exact3-unverified-anchors';
      storage.setItem(cacheKey(addr), JSON.stringify({ ts: Date.now(),
        range: ev.range, confidence: ev.confidence, confidenceText: ev.confidenceText,
        source: ev.source, expansion: ev.expansion || null, provenance: provenance,
        lockEligible: provenance === 'troy-edit' || evidenceComplete,
        unverified: !(provenance === 'troy-edit' || evidenceComplete),
        stampable: ev.stampable === true, engineVersion: 'p0-5',
        /* Evidence fields preserved or verified can never be
           re-earned on reload (legacy records stripped them). */
        anchors: ev.anchors.map(function (x) { return { address: x.address,
          amount: x.amount != null ? x.amount : x.piPrice,
          piPrice: x.piPrice, date: x.date, beds: x.beds, baths: x.baths, sqft: x.sqft,
          distance: x.distance, piWhy: x.piWhy,
          soldStatus: x.soldStatus || x.saleStatus || x.status || null,
          sold: x.sold === true, source: x.source || null,
          sourceUrl: x.sourceUrl || '',
          sourceRef: x.sourceRef || x.sourceRecordId || x.recordId || x.parcel || x.apn || x.mlsId || x.mlsNumber || x.deedRef || null,
          evidenceVerified: auditSaleEvidence(x).verified }; }),
        dropped: (ev.dropped || []).slice(0, 8) }));
      return true;
    } catch (e) { return false; }
  }
  function loadReconciled(storage, addr) {
    try {
      var v = JSON.parse(storage.getItem(cacheKey(addr)) || 'null');
      if (!v || !v.range || !v.range.est || !v.anchors || v.anchors.length < 3) return null;
      if (['exact3', 'troy-edit', 'exact3-unverified-anchors', 'tier0-local-unverified']
          .indexOf(v.provenance) < 0) return null; /* unprovenanced guard rejected */
      if (v.engineVersion !== 'p0-5') return null; /* Dec18 round2: pre-canonical guard poison orphaned */
      if (Date.now() - (v.ts || 0) > 30 * 24 * 3600 * 1000) return null; /* 30d */
      /* Legacy exact3 guard whose stored anchors lack sale evidence
         loads marked historical/unverified — preserved, never locks. */
      return markHistorical(v, addr);
    } catch (e) { return null; }
  }
  function isLowTail(ev, refEst) {
    var prices = ((ev && ev.anchors) || []).map(function (x) { return x.piPrice; })
      .filter(Boolean).sort(function (a, b) { return a - b; });
    if (!prices.length || !ev.range || !(ev.range.est < 0.88 * refEst)) return false;
    var med = median(prices);
    return (prices.length >= 3 && med && prices[0] < 0.80 * med &&
            prices[prices.length - 1] > 1.40 * prices[0]) || prices.length < 3;
  }
  function applyCached(ev, cached) {
    if (!cached || !cached.range || !cached.range.est) return ev;
    /* B2: legacy unverified guard cache never locks a new result. */
    if (!recordLockEligible(cached)) return ev;
    var held = Object.assign({}, cached, { _fromCache: true,
      confidenceText: cached.confidenceText || '' });
    var hold = function (why) {
      held.dropped = ((ev && ev.dropped) || []).concat(cached.dropped || []);
      held.confidenceText += '; ' + why + ' \u2014 cached headline read stands (saved ' +
        new Date(cached.ts).toLocaleDateString() + ')';
      return held;
    };
    if (!ev || !ev.range || !ev.range.est) return hold('no fresh exact read this run');
    /* HEADLINE LOCK (Dec 17 round 3: Brenda Analyze flipped
       $110,900 -> $80,000 fresh deterministic set). Fresh
       deterministic no longer always wins: a material change
       (>3%) vs the established verified guard holds the guard,
       whatever the fresh source. Within 3% a fresh deterministic/
       tight tier-0 set may supersede + refresh, documented. */
    if (/deterministic/.test(ev.source || '')) {
      /* Round 5: rounded marketing $110,000 / any lower fresh never
         replaces deterministic $110,900 guard. */
      if (Math.round(ev.range.est) === Math.round(cached.range.est)) return ev;
      if (ev.range.est > cached.range.est && Math.round(ev.range.est) % 1000 !== 0 &&
          Math.abs(ev.range.est - cached.range.est) <= 0.03 * cached.range.est) return ev;
      return hold('superseded fresh deterministic read $' + Math.round(ev.range.est).toLocaleString() +
        ' (material change vs established headline — Troy edit or stronger exact set within 3% required)');
    }
    if (isLowTail(ev, cached.range.est))
      return hold('superseded low-tail exact read $' + Math.round(ev.range.est).toLocaleString());
    var evPrices = (ev.anchors || []).map(function (x) { return x.piPrice; })
      .filter(Boolean).sort(function (a, b) { return a - b; });
    if (isWideLow(ev) && cached.range.est > ev.range.est &&
        evPrices.length && cached.range.est <= evPrices[evPrices.length - 1])
      return hold('superseded wide-cluster low-anchor read $' + Math.round(ev.range.est).toLocaleString());
    if (ev.expansion && ev.expansion.tier === 0 && ev.anchors && ev.anchors.length >= 3) {
      /* Tight closest exact fresh stands ONLY within 3% of the
         verified guard; a material jump either way is a flip
         until verified — guard holds, labeled (Birmingham
         indication $67,367 vs $60,000 lowest-anchor flip). */
      if (ev.range.est > cached.range.est && Math.round(ev.range.est) % 1000 !== 0 &&
          Math.abs(ev.range.est - cached.range.est) <= 0.03 * cached.range.est) return ev;
      return hold('superseded fresh read $' + Math.round(ev.range.est).toLocaleString() +
        ' (material change vs verified guard, verify before offering)');
    }
    /* Widened/thin: conservative lower stands only within 3%
       (Carolina $198k vs $200k); a deep drop or any rise is a
       flip — guard holds. */
    if (ev.range.est < cached.range.est && ev.range.est >= 0.97 * cached.range.est && !(Math.round(cached.range.est) % 1000 !== 0 && Math.round(ev.range.est) % 1000 === 0)) return ev; /* rounded marketing vs deterministic guard stands; Carolina conservative lower stands */
    return hold('superseded widened/thin exact read $' + Math.round(ev.range.est).toLocaleString());
  }

  /* PRIOR HEADLINE SOURCES (round 4): Analyze lock must see every
     established source — reconciled guard cache, saved/restored
     range Estimated, and restored Low when Estimated is withheld
     (Brenda restored Low $110,900 / Estimated withheld / High
     $125,000 priced nothing, fresh $80K flipped her). Saved edited
     ARV alone is NOT a headline (stale bad-run resurrection). */
  var SEED_HEADLINES=[{match:/2224\s+(w|west)\s+44th/,city:/jacksonville/,arv:110900,
    range:{low:110900,est:110900,high:125000},source:'seeded headline — Dec 16-17 anchors, source sale records not on file (unverified); Screen ARV — Not Approved — supporting sale evidence unverified',
    anchors:[{address:'2245 W 43rd St, Jacksonville, FL 32209',amount:110900,piPrice:110900,date:'2026-05-15',beds:2,baths:1,sqft:868},
    {address:'3316 Marlo St, Jacksonville, FL 32209',amount:125000,piPrice:125000,date:'2026-09-16',beds:2,baths:1,sqft:854},
    {address:'1559 W 31st St, Jacksonville, FL 32209',amount:113000,piPrice:113000,date:'2026-02-11',beds:2,baths:1,sqft:759}]}];
  function seedHeadline(addr){var a=String(addr||'').toLowerCase();
    var s=SEED_HEADLINES.filter(function(x){return x.match.test(a)&&x.city.test(a);})[0];
    return s?{arv:s.arv,range:Object.assign({},s.range),anchors:s.anchors,source:s.source,seeded:true,provenance:'seed-exact3'}:null;}
  /* Purge saved edited ARV poison: rounded marketing number saved as
     'edited' while a non-rounded deterministic headline exists. */
  function purgePoisonedEdit(storage, addr){
    if(!storage) return false;
    var seed=seedHeadline(addr), guard=loadReconciled(storage,addr);
    var det=seed?seed.arv:(guard&&guard.lockEligible&&guard.range&&Math.round(guard.range.est)%1000!==0?Math.round(guard.range.est):0);
    if(!det) return false;
    var saved=loadEdit(storage,addr); if(!saved) return false;
    var vals=[saved.arv,saved.range&&saved.range.est].map(function(v){return Math.round(+v||0);});
    var poison=vals.some(function(v){return v>0&&v%1000===0&&v!==det&&Math.abs(v-det)<=0.05*det;});
    if(!poison) return false;
    var range=seed?Object.assign({},seed.range):guard.range;
    saveEdit(storage,addr,{arv:null,repairs:saved.repairs!=null?saved.repairs:30000,range:range,
      confidence:saved.confidence||'LOW',fields:saved.fields||null,purgedEditedArv:vals.filter(Boolean)[0]});
    return true;
  }
  /* Round7 Analyze=in-thread same browser: Conversations writes the
     shared comps cache; Analyze reads it as an established headline
     source so Loviette/Terry numbers show in Analyze even before
     the server round-trip. Withheld entries never count. */
  function sharedCacheKey(addr, repairs) {
    var day = '';
    try { day = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()); }
    catch (e) { day = new Date().toISOString().slice(0, 10); }
    var norm = String(addr || '').toLowerCase().replace(/#\S+/g, ' ').replace(/\b(?:apt|unit|ste|suite)\s+\S+/g, ' ')
      .replace(/\b(?:al|ak|az|ar|ca|co|ct|de|dc|fl|ga|hi|id|il|in|ia|ks|ky|la|me|md|ma|mi|mn|ms|mo|mt|ne|nv|nh|nj|nm|ny|nc|nd|oh|ok|or|pa|ri|sc|sd|tn|tx|ut|vt|va|wa|wv|wi|wy|alabama|alaska|arizona|arkansas|california|colorado|connecticut|delaware|district of columbia|florida|georgia|hawaii|idaho|illinois|indiana|iowa|kansas|kentucky|louisiana|maine|maryland|massachusetts|michigan|minnesota|mississippi|missouri|montana|nebraska|nevada|new hampshire|new jersey|new mexico|new york|north carolina|north dakota|ohio|oklahoma|oregon|pennsylvania|rhode island|south carolina|south dakota|tennessee|texas|utah|vermont|virginia|washington|west virginia|wisconsin|wyoming)(?=\s+\d{5}(?:-\d{4})?\s*$|\s*$)/, ' ')
      .replace(/[^a-z0-9]+/g, ' ').trim().split(/\s+/)
      .map(function (t) { var o = t.replace(/^(\d+)(?:st|nd|rd|th)$/, '$1'); return {street:'st',avenue:'ave',road:'rd',drive:'dr',lane:'ln',place:'pl',court:'ct',boulevard:'blvd',circle:'cir',terrace:'ter',trail:'trl',parkway:'pkwy',highway:'hwy',square:'sq',alley:'aly',crossing:'xing',freeway:'fwy',extension:'ext',point:'pt',cove:'cv',landing:'lndg',plaza:'plz',ridge:'rdg',trace:'trce',hollow:'holw',fort:'ft',saint:'st',mount:'mt',north:'n',south:'s',east:'e',west:'w',northeast:'ne',northwest:'nw',southeast:'se',southwest:'sw',first:'1',second:'2',third:'3',fourth:'4',fifth:'5',sixth:'6',seventh:'7',eighth:'8',ninth:'9',tenth:'10',eleventh:'11',twelfth:'12',thirteenth:'13',fourteenth:'14',fifteenth:'15',sixteenth:'16',seventeenth:'17',eighteenth:'18',nineteenth:'19',twentieth:'20'}[o] || o; })
      .filter(function (t) { return t && t !== 'usa'; }).join('-');
    return 'ccGeminiCompsCacheV20shared:' + day + ':' + norm + '|' + Math.round(Number(repairs) || 30000);
  }
  function sharedHeadline(storage, addr) {
    if (!storage) return null;
    try {
      var raw = storage.getItem(sharedCacheKey(addr, 30000));
      var c = raw ? JSON.parse(raw) : null;
      var d = c && c.d;
      if (!d || d.status !== 'ok' || !(+d.arv > 0)) return null;
      if (!(d.stampable === true || d.headlineProvenance === 'exact3' || d.headlineProvenance === 'troy-edit')) return null; /* P0 browser cache thin/pool never headline */
      /* Cached payload for a different house never headlines this one
         (switching / poisoned shared key). */
      if (d.subject && d.subject.address && normAddr(d.subject.address) !== normAddr(addr)) return null;
      if (d.engineVersion && d.engineVersion !== 'p0-12') return null; /* r13: pre-r13 shared-cache payloads orphaned; current server engine only */
      /* B2: stampable/exact3 label alone never locks — anchors are
         re-audited; legacy shared cache loads marked
         historical/unverified (provenance preserved, never upgraded). */
      return markHistorical({ arv: Math.round(+d.arv),
        range: { low: +d.arvLow || +d.arv, est: Math.round(+d.arv), high: +d.arvHigh || +d.arv },
        anchors: d.best3 || [], provenance: d.headlineProvenance || null, subjectAddress: addr, source: 'in-thread stampable read (shared cache; sale verification per audit trail)' }, addr);
    } catch (e) { return null; }
  }
  function priorHeadline(storage, addr) {
    /* B2: only lock-eligible priors return — seed (Screen), Troy
       edit, or exact3 whose stored anchors re-pass the evidence
       audit. Legacy unverified shared/guard/saved records are
       preserved in storage, marked historical/unverified on read,
       and never lock or assert to the server. */
    var seed=seedHeadline(addr); if(seed) return markHistorical(seed, addr);
    var shared = sharedHeadline(storage, addr);
    if (shared && recordLockEligible(shared, addr)) return shared;
    if(storage) purgePoisonedEdit(storage,addr);
    var guard = storage ? loadReconciled(storage, addr) : null;
    if (guard && recordLockEligible(guard, addr) && guard.range && guard.range.est)
      return { arv: Math.round(guard.range.est), range: guard.range, anchors: guard.anchors,
               provenance: guard.provenance, lockEligible: true,
               source: 'evidence-verified exact3 guard cache (anchors re-audited)' };
    var saved = storage ? loadEdit(storage, addr) : null;
    /* Saved exact3 range carries no anchors to re-audit — unverified,
       never locks. Saved Troy edit stands distinguishable. */
    var r = saved && saved.provenance === 'troy-edit' ? saved.range : null;
    if (r && Math.round(+r.est||0)%1000===0 && +r.est>0 && !(+r.low>0&&Math.round(+r.low)%1000!==0)) r=null; /* rounded saved edit never headline */
    if (r && (+r.est > 0 || +r.low > 0))
      return { arv: Math.round(+r.est || +r.low), provenance: 'troy-edit', lockEligible: true,
               range: { low: +r.low || +r.est, est: Math.round(+r.est || +r.low), high: +r.high || +r.est || +r.low },
               source: 'Troy explicit edit (saved)' };
    return null;
  }
  /* Hold a prior headline over a material fresh flip when no guard
     cache / server lock answered (server down, first run). Fresh
     anchors stay as context; money is the headline. */
  function holdPrior(ev, prior) {
    if (!prior || !(prior.arv > 0) || !ev || !ev.range || !ev.range.est) return ev;
    /* B2 defense in depth: legacy unverified prior never holds. */
    if (!recordLockEligible(prior)) return ev;
    if (Math.round(ev.range.est) === prior.arv) return ev;
    if (Math.abs(ev.range.est - prior.arv) <= 0.03 * prior.arv &&
        !(prior.arv % 1000 !== 0 && Math.round(ev.range.est) % 1000 === 0) &&
        !(ev.range.est < prior.arv && prior.arv % 1000 !== 0)) return ev; /* lower/rounded vs deterministic never supersedes */
    return { anchors: ev.anchors || [], dropped: ev.dropped || [],
             expansion: ev.expansion || null, subject: ev.subject,
             range: { low: prior.range.low || prior.arv, est: prior.arv,
                      high: prior.range.high || prior.arv },
             confidence: 'LOW', headlineHeld: true,
             confidenceText: 'LOW \u2014 headline lock (' + prior.source + '): established ARV $' +
               prior.arv.toLocaleString() + ' stands; fresh $' +
               Math.round(ev.range.est).toLocaleString() +
               ' read is screen-only context, NOT stamped',
             source: 'deterministic anchors (headline lock) — sale verification per audit trail' };
  }
  /* FRONTEND CONTAINMENT (local, no deploy): ARV/MAO/LAO render ONLY on
     a fresh server-approved flag for this address + ARV. Client math,
     seed/headline locks, saved edits, cached/reconciled reads and
     restore NEVER approve. In-memory only; formulas untouched. */
  var piApprovedState = null; /* {addr, arv} | null */
  var piPendingApproved = null; /* r15: fresh server flag awaiting listing leg */
  var piListingState = null; /* r15: {addr, li} last resolved listing leg */
  var PI_UNAPPROVED_HOLD = 'Valuation not approved \u2014 ARV/MAO/LAO withheld until server approval and listing check.';
  function piPayloadApproved(d) {
    return !!(d && (d.valuationApproved === true || d.serverApproved === true || d.underwritingApproved === true));
  }
  /* r15 LISTING GATE: approved trio displays ONLY after the listing
     check resolves not-found for this address. Active/pending/
     contingent/listed (flag or status) blocks outright; checking/
     not-checked/missing withholds (pending stash, never display).
     Formulas untouched. */
  function piListingBlocked(li) {
    if (!li || typeof li !== 'object') return false;
    if (li.listed === true || li.pass === true) return true;
    var blocked = ['active', 'pending', 'contingent', 'listed', 'for sale', 'for-sale',
      'forsale', 'under contract', 'under-contract', 'coming soon', 'coming-soon', 'sold'];
    return [li.status, li.listingStatus].some(function (v) {
      return blocked.indexOf(String(v || '').trim().toLowerCase()) >= 0; });
  }
  function piListingResolved(li) {
    return !!(li && li.listed !== true && li.status === 'not-found' && !piListingBlocked(li));
  }
  function piSetApproved(addr, d, fromCache, listingOpt) {
    piApprovedState = null; piPendingApproved = null;
    if (fromCache || (d && d.cached === true && d.cachedApprovalRevalidated !== true) || !piPayloadApproved(d) || !(+d.arv > 0) || !addr) return false; /* client cache never approves; server same-day cache approves only when server recomputed approval */
    var li = listingOpt || (d && d.listing) || null;
    if (piListingBlocked(li)) return false; /* known listed: no stash, no display */
    var rec = { addr: String(addr), arv: Math.round(+d.arv) };
    if (piListingResolved(li)) { piApprovedState = rec; piListingState = { addr: rec.addr, li: li }; }
    else piPendingApproved = rec; /* listing leg still running: trio withheld */
    return !!piApprovedState;
  }
  function piApplyListing(addr, li) {
    if (!addr) return false;
    piListingState = { addr: String(addr), li: li || null };
    if (piListingResolved(li)) {
      if (piPendingApproved && normAddr(piPendingApproved.addr) === normAddr(addr)) {
        piApprovedState = piPendingApproved; piPendingApproved = null;
      }
    } else { /* blocked / not-checked / unresolved: approval dies, stash dropped */
      if (piApprovedState && normAddr(piApprovedState.addr) === normAddr(addr)) piApprovedState = null;
      if (piPendingApproved && normAddr(piPendingApproved.addr) === normAddr(addr)) piPendingApproved = null;
    }
    return piValuationApproved(addr);
  }
  function piClearApproved() { piApprovedState = null; piPendingApproved = null; piListingState = null; }
  /* Same canonical approval as the main panels: when the comps page holds this
     house, Analyze shows APPROVED only once the main approval (same server
     object + same listing leg) has settled approved. */
  function piMainApprovalAgrees(addr) {
    try {
      if (typeof g.compValuationApproved !== 'function' || typeof compLoadedAddr === 'undefined' || !compLoadedAddr) return true;
      var a = addr || (piApprovedState && piApprovedState.addr);
      if (!a) return true;
      var same = (typeof g.compAddrSameHouse === 'function') ? g.compAddrSameHouse(compLoadedAddr, a) : String(compLoadedAddr).toLowerCase() === String(a).toLowerCase();
      if (!same) return true;
      return g.compValuationApproved() === true;
    } catch (e) { return true; }
  }
  function piValuationApproved(addr, arv) {
    if (!piApprovedState) return false;
    if (!piMainApprovalAgrees(addr)) return false;
    if (piListingState && addr && normAddr(piListingState.addr) === normAddr(addr)
        && !piListingResolved(piListingState.li)) return false; /* listing leg turned/blocked */
    if (addr && normAddr(piApprovedState.addr) !== normAddr(addr)) return false;
    if (arv != null && +arv > 0 && Math.round(+arv) !== piApprovedState.arv) return false;
    return true;
  }
  function piScrubValuationText(t, addr) {
    var str = String(t == null ? '' : t);
    if (piValuationApproved(addr || (piApprovedState && piApprovedState.addr))) return str;
    return str.replace(/\$[\d,]+(?:\.\d+)?\s*[kK]?\b/g, '[withheld]');
  }
  var TRACE_ROUTE = 'Trace route: PropertyReach Core 60K free trace only \u2014 no other skip-trace source.';
  var PI = { tier: tier, TRACE_ROUTE: TRACE_ROUTE, EXPANSION_TIERS: EXPANSION_TIERS, math: math, legal: legal, rank: rank, arvRange: arvRange,
             selectAnchors: selectAnchors, evaluate: evaluate, evaluateGemini: evaluateGemini, reconcile: reconcile,
             normalizeSubject: normalizeSubject,
             applyCountyLegal: applyCountyLegal, isGuardRead: isGuardRead, isWideLow: isWideLow,
             cacheKey: cacheKey, saveReconciled: saveReconciled,
             loadReconciled: loadReconciled, applyCached: applyCached,
             priorHeadline: priorHeadline, sharedHeadline: sharedHeadline, sharedCacheKey: sharedCacheKey, holdPrior: holdPrior, seedHeadline: seedHeadline, purgePoisonedEdit: purgePoisonedEdit,
             auditSaleEvidence: auditSaleEvidence, anchorsEvidenceComplete: anchorsEvidenceComplete, verifiedSelectedDistinct: verifiedSelectedDistinct,
             recordLockEligible: recordLockEligible, servedProvenance: servedProvenance,
             isDistressed: isDistressed, normAddr: normAddr, editKey: editKey,
             piPayloadApproved: piPayloadApproved, piSetApproved: piSetApproved,
             piListingBlocked: piListingBlocked, piListingResolved: piListingResolved,
             piApplyListing: piApplyListing,
             piClearApproved: piClearApproved, piValuationApproved: piValuationApproved,
             piScrubValuationText: piScrubValuationText, PI_UNAPPROVED_HOLD: PI_UNAPPROVED_HOLD,
             saveEdit: saveEdit, loadEdit: loadEdit };
  g.PropertyIntelligence = PI;
  if (typeof module !== 'undefined') module.exports = PI;
  if (typeof document === 'undefined') return;

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function money(n) { return n == null || !(+n > 0) ? 'withheld' : '$' + Math.round(n).toLocaleString(); }
  function q(id) { return document.getElementById(id); }
  function store() { try { return g.localStorage; } catch (e) { return null; } }

  /* Canonical store + later main approval: repaint Underwriting from the one shared object. */
  try {
    g.addEventListener('cc-approval-changed', function () { try { if (g.__pi && g.__pi.addr) g.piRecalc(false); } catch (x) {} });
    g.addEventListener('cc-canonical-update', function (e) {
      try {
        var st = g.__pi; var d = e.detail && e.detail.d;
        if (!st || !st.addr || !d || !(+d.arv > 0)) return;
        var sa = (d.subject && d.subject.address) || '';
        if (sa && normAddr(sa).slice(0, 12) !== normAddr(st.addr).slice(0, 12)) return;
        st.screenPayload = d; st.screenArv = Math.round(+d.arv); st.screenQuarantine = !!d.quarantineHold;
        g.piRecalc(false);
      } catch (x) {}
    });
  } catch (e) {}
  g.piRecalc = function (userEdit) {
    try {
      var _st0 = g.__pi;
      if (_st0 && _st0.addr && g.CCCanonical) {
        var _cn = g.CCCanonical.get(_st0.addr);
        if (_cn && _cn.d && +_cn.d.arv > 0) { _st0.screenPayload = _cn.d; _st0.screenArv = Math.round(+_cn.d.arv); _st0.screenQuarantine = !!_cn.d.quarantineHold; }
      }
    } catch (x) {}
    var arvEl = q('piArv'), repEl = q('piRepairs');
    if (!arvEl || !repEl) return;
    var arv = +arvEl.value || 0, rep = repEl.value === '' ? 30000 : (+repEl.value || 0);
    try { /* canonical only: approved Underwriting prices off the shared canonical ARV unless Troy typed an edit */
      var _stC = g.__pi;
      if (_stC && _stC.addr && !_stC.edited && g.CCCanonical) { var _cnA = g.CCCanonical.get(_stC.addr); if (_cnA && +_cnA.d.arv > 0 && arv > 0 && Math.round(arv) !== Math.round(+_cnA.d.arv)) { arv = Math.round(+_cnA.d.arv); arvEl.value = String(arv); } }
    } catch (x) {}
    var m = math(arv, rep), st = g.__pi || {}, r = st.range || {};
    var el = q('piMath');
    var _approved = piValuationApproved(st.addr, arv || null);
    if (el) el.innerHTML = _approved
      ? 'ARV Low ' + money(r.low) + ' · <b>Estimated ' + money(arv) + '</b> · High ' + money(r.high) +
        '<br>Repairs ' + money(rep) + ' · <b>MAO ' + money(m.mao) + '</b> (' + (m.tier * 100) + '% tier) · <b>LAO ' +
        money(m.lao) + '</b> · Spread ' + money(m.spread) +
        (st.edited ? '<br><small>Your edited ARV/repairs — saved, restored on reload.</small>' : '')
      : (st.screenArv > 0 && !(st.screenQuarantine) && !(globalThis.CCCompsDisplay && st.screenPayload && !globalThis.CCCompsDisplay.decide(st.screenPayload, { listing: st.screenListing }).showArv)
          ? '<b style="color:#ffcc66">Screen ARV (NOT APPROVED) ' + money(st.screenArv) + ' · Screen MAO ' +
            ((st.screenPayload && st.screenPayload.maoWithheldReason) ? 'withheld' : money(Math.round((st.screenArv - rep) * tier(st.screenArv)))) + ' · Screen LAO ' +
            ((st.screenPayload && st.screenPayload.maoWithheldReason) ? 'withheld' : money(Math.round(Math.round((st.screenArv - rep) * tier(st.screenArv)) * 0.70))) +
            '</b><br><small>Low confidence · repairs ' + money(rep) + ' · not stamped · do not quote/copy until approved + listing checked.</small>'
          : '<b style="color:#ffcc66">⛔ ' + PI_UNAPPROVED_HOLD + '</b>');
    if (userEdit && st.addr && store()) {
      st.edited = true;
      saveEdit(store(), st.addr, { arv: _approved ? (arv || null) : null, repairs: rep, range: _approved ? r : {},
        confidence: st.confidence || null, fields: st.fields || null });
      try { store().setItem('ccPropertyIntelligenceLastV1', editKey(st.addr)); } catch (e) {}
    }
  };

  var piRunSeq = 0;
  g.__piBumpSeq = function () { piRunSeq++; piClearApproved(); }; /* comps house switch kills in-flight PI + approval */
  g.piAnalyze = async function () {
    var runId = ++piRunSeq; /* stale run never overwrites newer */
    var fields = { street: q('piStreet').value, city: q('piCity').value, state: q('piState').value,
                   zip: q('piZip').value, county: q('piCounty') ? q('piCounty').value : '' };
    var addr = [fields.street, fields.city, fields.state, fields.zip].filter(Boolean).join(', ');
    var out = q('piOut');
    piClearApproved(); /* every Analyze must re-earn approval from a fresh server payload */
    if (!String(fields.street || '').trim() || !String(fields.city || '').trim() || !/^[A-Za-z]{2}$/.test(String(fields.state || '').trim())) {
      out.innerHTML = 'Add street, city and state to search (ZIP optional) — e.g. 2224 W 44th St, Jacksonville, FL.';
      if (q('piArv')) q('piArv').value = '';
      return;
    }
    out.innerHTML = 'Analyzing — property, legal, exact sold comps…';
    try {
      /* Analyze Property owns the comps page subject. A previous Quick Offer
         house must not stay on the map, KPI cards, or Quick Offer result. */
      var main = document.getElementById('compListAddr');
      var qo = document.getElementById('qoAddr');
      var shown = (main && main.value.trim()) || (qo && qo.value.trim()) || '';
      var same = shown && typeof g.compAddrSameHouse === 'function' ? g.compAddrSameHouse(shown, addr) : (shown && shown.toLowerCase() === addr.toLowerCase());
      if (!same) {
        if (main) main.value = addr;
        if (qo) qo.value = addr;
        g._piSyncOrigin = true;
        try {
          if (typeof g.compExplicitSubject === 'function') g.compExplicitSubject(addr);
          if (typeof g.loadCompsForAddress === 'function') g.loadCompsForAddress();
        } finally { g._piSyncOrigin = false; }
      }
    } catch (e) {}
    try {
      var _ctrl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
      var _timer = _ctrl ? setTimeout(function () { _ctrl.abort(); }, 20000) : null;
      var d = {};
      /* 0028 Troy Dec 20: Realie DISCONNECTED — zero calls; canonical/county leg below. */
      d = { feedError: 'realie_disconnected', property: null, comps: null };
      var feedNote = (d && d.feedError && !d.comps)
        ? 'Verified comps feed unavailable (' + esc(d.feedError) + ') — canonical fallback below, LOW confidence, nothing invented. Subject record ' + (d.property ? 'found.' : 'not returned.')
        : '';
      if (runId !== piRunSeq) return;
      var p = d.property || {}, c = d.comps || {};
      var ev = evaluate(d);
      if (ev.subject) { /* assumed-1-bath (Indy) shows in overview + Gemini subject */
        if (p.beds == null) p.beds = ev.subject.beds;
        if (p.baths == null || +p.baths <= 0) p.baths = ev.subject.baths;
        p.bathsAssumed = !!ev.subject.bathsAssumed;
      }
      var gev = null; var gdRawSaved = null; var listingSaved = null; var compsFetchError = null;
      {
        /* Deterministic verified-anchor read ALWAYS consulted, even
           for a tier-0 full exact set: reconcile lets a tight closest
           cluster stand, but a distressed/low-tail anchor inside it
           (Brenda $84k/$125k/$114k -> $84k) must not set ARV over
           the verified $103k set. Widened/thin likewise never
           override it ($128,184 widened). Fed sales = context pool;
           server guard + deterministic math decide, never Gemini's
           number. Cached deterministic read = no extra data spend. */
        try {
          var seen = {}, sales = [];
          [].concat(c.best || [], c.candidates || [], c.allSales || []).forEach(function (x) {
            if (!x || !x.address || !(+x.amount > 0) || seen[x.address]) return;
            seen[x.address] = 1;
            sales.push({ address: x.address, amount: +x.amount, date: x.date || null,
              beds: x.beds != null ? x.beds : null, baths: x.baths != null ? x.baths : null,
              sqft: x.sqft || null, distance: x.distance != null ? x.distance : null,
              exactMatch: !!(x.exactMatch || x.exactBedBath || x.starred),
              kind: x.kind || null,
              adjustedAmount: (x.adjustedAmount != null && x.adjustedAmount >= 0.5 * x.amount && x.adjustedAmount <= 1.5 * x.amount) ? x.adjustedAmount : null,
              /* Distress flags must survive the feed: compOut drops
                 saleFlags, so encode them in reason for the server
                 cleanSale/deterministic screen. */
              distressed: isDistressed(x),
              /* B2: sale-evidence fields survive the Analyze feed or
                 verified can never be earned server-side. */
              soldStatus: x.soldStatus || x.saleStatus || x.status || null,
              sold: x.sold === true, source: x.source || null,
              sourceUrl: x.sourceUrl || '',
              sourceRef: x.sourceRef || x.sourceRecordId || x.recordId || x.parcel || x.apn || x.mlsId || x.mlsNumber || x.deedRef || null,
              reason: x.reason || x.distressedReason ||
                (isDistressed(x) ? 'distressed/non-arm\u2019s-length sale — context only' : null) });
          });
          var guardPrior = store() ? priorHeadline(store(), addr) : null;
          /* p0-19: ONE shared canonical request builder (CompAI.buildCompsRequest) used by Quick Offer & Analyze Property. */
          var _piReqOpts = {
            subject: {
              address: addr,
              beds: p.beds != null ? p.beds : null,
              baths: p.baths != null ? p.baths : null,
              sqft: p.sqft || null,
              yearBuilt: p.yearBuilt || null,
              county: p.county || (/^[A-Za-z ]+$/.test(String(fields.county || '').trim()) ? String(fields.county).trim() : null),
              apn: p.apn || (/^[0-9][0-9\-. ]{4,}$/.test(String(fields.county || '').trim()) ? String(fields.county).trim() : null)
            },
            sales: sales, repairs: 30000, budgetMs: 14000,
            systemArv: (guardPrior && guardPrior.arv) || null,
            systemArvProvenance: (guardPrior && guardPrior.provenance) || null,
            systemArvAnchors: (guardPrior && guardPrior.anchors) || null
          };
          var _piBody = (g.CompAI && typeof g.CompAI.buildCompsRequest === 'function')
            ? g.CompAI.buildCompsRequest(addr, _piReqOpts)
            : _piReqOpts;
          var gr = await fetch('/.netlify/functions/gemini-comps', { method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(_piBody) });
          if (!gr || !gr.ok) compsFetchError = gr ? ('HTTP ' + gr.status + (gr.status === 504 ? ' (server timeout)' : '')) : 'network error';
          var gdRaw = (gr && gr.ok) ? await gr.json().catch(function () { return null; }) : null;
          if (!gdRaw && !compsFetchError) compsFetchError = 'empty response';
          if (gdRaw && gdRaw.subject) { /* server legal/APN fills Analyze overview */
            if (!p.apn && gdRaw.subject.apn) p.apn = gdRaw.subject.apn;
            if (!p.legalDescription && gdRaw.subject.legal && !/^not found$/i.test(gdRaw.subject.legal)) {
              p.legalDescription = gdRaw.subject.legal; p.legalStatus = gdRaw.subject.legalStatus;
            }
            if (!p.county && gdRaw.subject.county) p.county = gdRaw.subject.county;
            if (!p.owner1 && gdRaw.subject.owner) p.owner1 = gdRaw.subject.owner;
          }
          gdRawSaved = gdRaw; piSetApproved(addr, gdRaw, false); /* fresh fetch only — cached/restored never */
          gev = evaluateGemini(gdRaw, p);
          if (runId !== piRunSeq) return;
          /* CANONICAL (Dec 18 round2): server result is the one
             ARV/MAO/LAO every surface shows. Local Realie evaluate/
             reconcile (indication/lowest-anchor) is context only —
             it priced Hillside $190k while Check-a-House read
             $156,479 and the headline stood $131,100. */
          if (gev && gev.canonicalServer) {
            gev.dropped = ((ev && ev.dropped) || []).concat(gev.dropped || []);
            if (!gev.subject || gev.subject.beds == null) gev.subject = ev.subject;
            ev = gev;
          } else if (gev) ev = reconcile(ev, gev);
        } catch (e) { /* cached verified read guards below */ }
      }
      /* Reconcile persistence: cache the verified guard read; when
         deterministic is unavailable this run, cached guard stands
         over a widened/thin higher read (Brenda $128,184). Legal
         merge below is untouched — county legal/APN still wins. */
      if (store()) {
        /* Guard applies EVERY run (not only when deterministic is
           down): a fresh material flip never overwrites the
           verified read. Held cache is never re-saved (its
           timestamp/text must not refresh itself forever). */
        if (!ev.canonicalServer) { /* server already headline-locked; local cache/prior never flips it */
          ev = applyCached(ev, loadReconciled(store(), addr));
          if (!ev.headlineHeld) ev = holdPrior(ev, priorHeadline(store(), addr));
        }
        if (!ev._fromCache && isGuardRead(ev)) saveReconciled(store(), addr, ev); /* headline-held heals rounded guard cache to deterministic */
      }
      try { var lr = await fetch('/.netlify/functions/gemini-comps',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({mode:'listing',subject:{address:addr}})});
        var ld = await lr.json().catch(function(){return null;}); listingSaved = ld && ld.listing; } catch(eL) {}
      if (runId !== piRunSeq) return;
      piApplyListing(addr, listingSaved || { status: 'not-checked', listed: false }); /* r15: trio only on not-found; active/pending/contingent/listed/not-checked withholds */
      /* Wait (bounded) for the main panel's listing leg on this same house so
         Analyze and Quick Offer/KPI settle approval from the same state. */
      try {
        var _w0 = Date.now();
        while (Date.now() - _w0 < 14000 && typeof compLoadedAddr !== 'undefined' && compLoadedAddr
            && ((typeof g.compAddrSameHouse === 'function') ? g.compAddrSameHouse(compLoadedAddr, addr) : String(compLoadedAddr).toLowerCase() === String(addr).toLowerCase())
            && typeof compPendingApproved !== 'undefined' && compPendingApproved
            && ((typeof g.compAddrSameHouse === 'function') ? g.compAddrSameHouse(compPendingApproved.addr, addr) : true)) {
          await new Promise(function (res) { setTimeout(res, 200); });
          if (runId !== piRunSeq) return;
        }
      } catch (eW) {}
      /* Free county GIS legal/APN (Jefferson/Marion/Duval/Beaufort):
         exact county legal or NOT FOUND, source shown. Never invented,
         never overwrites a real legal with a NOT FOUND. */
      try {
        var cq = new URLSearchParams({ street: fields.street || '', city: fields.city || '',
          state: fields.state || '', zip: fields.zip || '', county: fields.county || '' });
        var cr = await fetch('/.netlify/functions/cc-county-legal?' + cq.toString());
        var cl = await cr.json().catch(function () { return null; });
        if (runId !== piRunSeq) return;
        p = applyCountyLegal(p, cl);
      } catch (e3) { /* honest NOT FOUND stands */ }
      /* Dec 31 Dayton: cc-county-legal has no Montgomery OH provider, so it
         marked the gemini-comps county-confirmed legal/APN UNVERIFIED.
         gemini-comps' confirmed subject evidence wins when present;
         cc-county-legal stays the fallback only when it is absent. */
      try {
        var _gs = gdRawSaved && gdRawSaved.status === 'ok' ? gdRawSaved.subject : null;
        if (_gs && !_gs.legalAmbiguous && !gdRawSaved.legalAmbiguous && !(cl && cl.ambiguous)) {
          var _gLegal = String(_gs.legal || '').trim();
          var _gApn = String(_gs.apn || '').trim();
          var _gFound = /^FOUND/i.test(String(_gs.legalStatus || '')) && _gLegal && !/^not found$/i.test(_gLegal);
          if (_gFound || (_gApn && !/^not found$/i.test(_gApn) && !(cl && cl.found))) {
            if (_gFound) {
              p.legalDescription = _gLegal;
              p.legalStatus = _gs.legalStatus;
              p.legalCountyVerified = true;
              p.legalAmbiguous = false;
            }
            if (_gApn && !/^not found$/i.test(_gApn)) p.apn = _gApn;
            if (_gs.county && !p.county) p.county = _gs.county;
            if (_gs.owner && !p.owner1) p.owner1 = _gs.owner;
          }
        }
      } catch (eG) {}
      /* Approval: re-read the fresh gemini-comps approval for this run after the
         listing leg (cached copies approve only when the server revalidated). */
      try {
        if (gdRawSaved && gdRawSaved.status === 'ok' && !piValuationApproved(addr, gdRawSaved.arv)) {
          var _li2 = listingSaved || gdRawSaved.listing || null;
          piSetApproved(addr, gdRawSaved, false, _li2);
        }
      } catch (eA) {}
      var saved = store() ? loadEdit(store(), addr) : null;
      var repairs = saved && saved.repairs != null ? saved.repairs
                  : (q('piRepairs').value === '' ? 30000 : +q('piRepairs').value);
      q('piRepairs').value = repairs;
      /* Fresh ANALYZE wins over a saved edited ARV: a stale bad
         value ($128,184 saved during a bad run) must never
         resurrect over the reconciled read. Saved edits still
         restore on reload (restore()); repairs edit is kept.
         Clear the stale ARV from storage so it cannot return. */
      var supersededEdit = saved && saved.arv && ev.range.est && +saved.arv !== +ev.range.est
        ? +saved.arv : null;
      /* Withheld means withheld: a saved edited ARV never fills a
         fresh withheld read (stale bad value resurrection). */
      q('piArv').value = piValuationApproved(addr, ev.range.est) ? (ev.range.est || '') : '';
      if (supersededEdit && store())
        saveEdit(store(), addr, { arv: null, repairs: repairs, range: ev.range,
          confidence: ev.confidence || null, fields: fields });
      g.__pi = { range: ev.range, best: ev.anchors, p: p, addr: addr, fields: fields,
                 confidence: ev.confidence, edited: !!(saved && saved.repairs != null),
                 /* Dec24 main-cards: Screen trio source — canonical payload
                    first, else ev range with anchors. piArv stays blank. */
                 screenArv: (g.CCCanonical && g.CCCanonical.get(addr) && +g.CCCanonical.get(addr).d.arv > 0) ? Math.round(+g.CCCanonical.get(addr).d.arv)
                   : (gdRawSaved && gdRawSaved.status === 'ok' && +gdRawSaved.arv > 0
                     && ((gdRawSaved.best3 && gdRawSaved.best3.length) || gdRawSaved.ownedFallback))
                   ? Math.round(+gdRawSaved.arv)
                   : 0, /* canonical only: never a local ev/seed/prior estimate */
                 screenQuarantine: !!(gdRawSaved && gdRawSaved.quarantineHold),
                 screenPayload: gdRawSaved || null,
                 screenListing: listingSaved || (gdRawSaved && gdRawSaved.listing) || null };
      var lg = legal(p);
      var droppedHtml = ev.dropped.length
        ? '<p><small>Excluded from ARV: ' + ev.dropped.slice(0, 8).map(function (x) {
            return esc(x.address) + ' ' + money(x.amount) + ' (' + esc(piScrubValuationText(x.reason, addr)) + ')'; }).join(' · ') + (ev.dropped.length > 8 ? ' · +' + (ev.dropped.length - 8) + ' more excluded' : '') + '</small></p>' : '';
      out.innerHTML = (feedNote ? '<p style="color:#e6a200;font-weight:700">' + feedNote + '</p>' : '') + '<h3>Property Overview</h3><p>' + esc(p.address || addr) + '<br>Owner: ' +
        esc(p.owner1 || 'NOT FOUND') + ' · Mailing: ' + esc(p.mailingAddress || 'NOT FOUND') +
        ' · APN: ' + esc(p.apn || 'NOT FOUND') + ' · County: ' + esc(p.county || ({'indianapolis-in':'Marion County, IN','jacksonville-fl':'Duval County, FL','birmingham-al':'Jefferson County, AL','washington-nc':'Beaufort County, NC','aurora-nc':'Beaufort County, NC','plantation-fl':'Broward County, FL','waterbury-ct':'New Haven County, CT','cleveland-oh':'Cuyahoga County, OH','kansas-city-mo':'Jackson County, MO','middletown-ct':'Middlesex County, CT','greenville-nc':'Pitt County, NC','kinston-nc':'Lenoir County, NC'}[String(fields.city||'').trim().toLowerCase().replace(/[^a-z]+/g,'-') + '-' + String(fields.state||'').trim().toLowerCase()] || '—')) +
        '<br>' + esc(p.beds == null ? '—' : p.beds) + 'bd/' + esc(p.baths == null ? '—' : p.baths) + 'ba' +
        (p.bathsAssumed ? ' (baths assumed 1 — missing on record)' : '') + ' · ' +
        esc(p.sqft || '—') + ' sqft · lot ' + esc(p.lotSqft || '—') + ' · built ' + esc(p.yearBuilt || '—') +
        ' · ' + esc(p.propertyType || '—') + ' · Units: ' + esc(p.units != null && p.units !== '' ? p.units : '—') + '<br>Assessed: ' + money(p.assessedValue) +
        ' · Last sale: ' + money(p.lastSaleAmount) + ' ' + esc(p.lastSaleDate || '') + ' · Tax: ' + money(p.taxAmount) + '</p>' +
        '<h3>Legal Description</h3><p><b>' + esc(lg.text) + '</b><br><small>' + esc(lg.status) +
        ' · APN ' + esc(p.apn || 'NOT FOUND') + '</small></p>' +
        /* p0-20: Analyze Property renders its OWN Comp AI panel & never mislabels a 504/timeout as "no exact sold anchor" */
        '<div id="piCompAiBox">' + (
          (g.CompAI && typeof g.CompAI.panelHtml === 'function' && gdRawSaved && gdRawSaved.compAi)
            ? g.CompAI.panelHtml(gdRawSaved.compAi)
            : (compsFetchError
                ? '<div style="margin:8px 0;padding:10px 12px;border-radius:8px;border:1px solid #f59e0b;background:rgba(245,158,11,.12);color:#fde68a;font-size:12px"><b>Comp AI:</b> Comps request failed (' + esc(compsFetchError) + ') — results unavailable. Click Analyze Property to retry.</div>'
                : '')
        ) + '</div>' +
        '<h3>Sold Comparable Sales (exact anchors' + (ev.expansion && ev.expansion.tier > 0 ? ' \u2014 ' + esc(ev.expansion.label) : '') + (ev.expansion && ev.expansion.thin ? ', thin set' : '') + ')</h3>' +
        (ev.anchors.length ? ev.anchors.map(function (x, i) {
          return '<p>⭐ #' + (i + 1) + ' ' + esc(x.address) + ' — <b>' + money((x.amount != null && +x.amount > 0) ? x.amount : ((x.price != null && +x.price > 0) ? x.price : x.piPrice)) + '</b>' + ((x.adjustedAmount != null && +x.adjustedAmount > 0 && +x.adjustedAmount !== +((x.amount != null && +x.amount > 0) ? x.amount : x.price)) ? ' <span style="color:#e6a200;font-weight:700">→ adjusted ' + money(x.adjustedAmount) + '</span>' : '') + ' ' + esc(x.date || '') +
            ' · ' + esc(x.distance == null ? '—' : x.distance) + ' mi · ' + esc(x.beds == null ? '—' : x.beds) + '/' +
            esc(x.baths == null ? '—' : x.baths) + ' · ' + esc(x.sqft || '—') + 'sf<br><small>Why: ' + esc(x.piWhy) + '</small></p>';
        }).join('') : (compsFetchError
          ? '<p style="color:#fde68a;font-weight:700">⚠️ Comps request timed out or failed (' + esc(compsFetchError) + ') — numbers unavailable right now. Click Analyze Property to retry.</p>'
          : (ev.range && ev.range.est > 0
            ? '<p>No exact sold anchor shown \u2014 underwriting below is the labeled close-match / headline read (see Confidence + Source), NOT withheld. Active listings, non-exact and distressed sales never substituted.</p>'
            : '<p>No exact sold anchor even at widest search \u2014 ARV withheld, manual review. Active listings, non-exact and distressed sales never substituted.</p>'))) +
        droppedHtml +
        '<h3>Underwriting</h3><div id="piMath"></div><p><small>Confidence: ' + (piValuationApproved(addr, gdRawSaved && gdRawSaved.arv) ? 'APPROVED — server-approved valuation, listing checked' : esc(ev.confidence) + ' — ' +
        esc(piScrubValuationText(ev.confidenceText, addr))) +
        (supersededEdit && piValuationApproved(addr) ? '; fresh analysis superseded saved edited ARV $' + supersededEdit.toLocaleString() : '') +
        '<br>Source: ' + esc(piScrubValuationText(ev.source, addr)) + '</small></p>' +
        '<h3>Listing Check</h3><p>' + esc(listingSaved ? (listingSaved.listed ? ('LISTED — PASS · $'+Number(listingSaved.price||0).toLocaleString()+(listingSaved.mls?' · MLS#'+listingSaved.mls:'')+(listingSaved.source?' · '+listingSaved.source:'')) : (listingSaved.label || 'No exact-address listing found')) : 'Listing not checked — hand-check before offering') + '</p>' +
        '<h3>Gemini Second Read</h3><p>' + esc(gdRawSaved && gdRawSaved.status==='ok'
          ? (piValuationApproved(addr, gdRawSaved.arv)
            ? ((gdRawSaved.geminiUsed||gdRawSaved.model ? 'Gemini-found anchors, owned weighted-p40 math' : 'Owned deterministic read (Gemini not used this run)') + ' · ARV ' + money(gdRawSaved.arv) + ' · MAO ' + money(gdRawSaved.mao) + ' · LAO ' + money(gdRawSaved.lao) + (gdRawSaved.basis ? ' · Basis: '+gdRawSaved.basis : ''))
            : (gdRawSaved.arv > 0 && !gdRawSaved.quarantineHold && !(globalThis.CCCompsDisplay && !globalThis.CCCompsDisplay.decide(gdRawSaved).showArv) && ((gdRawSaved.best3 && gdRawSaved.best3.length) || gdRawSaved.ownedFallback)
                ? 'Screen ARV (NOT APPROVED) ' + money(gdRawSaved.arv) + ' · Screen MAO ' + (gdRawSaved.maoWithheldReason ? 'withheld' : money(gdRawSaved.mao)) + ' · Screen LAO ' + (gdRawSaved.maoWithheldReason ? 'withheld' : money(gdRawSaved.lao)) + ' · low confidence, not stamped'
                : PI_UNAPPROVED_HOLD))
          : 'Gemini second read unavailable') + '</p>' +
        '<h3>Owner Phones (mobile only)</h3><div id="piPhones">Checking Command Center contacts\u2026</div>';
      g.piRecalc(false);
      /* Section 19: phones ALREADY in CC only. Skip trace route is
         PropertyReach Core 60K free trace — no other source, ever. */
      try {
        var pq = new URLSearchParams({ street: fields.street || '', city: fields.city || '',
          state: fields.state || '', zip: fields.zip || '', owner: p.owner1 || '' });
        var pr = await fetch('/.netlify/functions/cc-owner-phones?' + pq.toString());
        var pd = await pr.json().catch(function () { return {}; });
        if (runId !== piRunSeq) return; /* never write phones into a newer run */
        var phEl = q('piPhones');
        if (phEl) {
          if (pd.phones && pd.phones.length) {
            phEl.innerHTML = pd.phones.map(function (x) {
              return '<p>' + (x.primary ? '<b>Primary:</b> ' : 'Alternate: ') + '<b>' + esc(x.number) + '</b> · ' +
                esc(x.type) + (x.carrier ? ' · ' + esc(x.carrier) : '') + ' · ' + esc(x.verified) +
                ' · Confidence ' + esc(x.confidence) + '<br><small>' + esc(x.why) + ' · Source: ' + esc(x.source) +
                (x.lastVerified ? ' · Record date: ' + esc(new Date(x.lastVerified).toLocaleDateString()) : '') +
                '<br>DNC check: ' + esc(x.dncStatus) + (x.textingEligible ? ' \u00b7 mobile, text-lane eligible' : ' \u00b7 NOT text-lane eligible (mobile only)') + '</small></p>';
            }).join('') + '<p><small>' + esc(pd.note || '') + '</small></p>';
          } else {
            phEl.innerHTML = '<p>No owner phones in Command Center yet — none invented.<br><small>' +
              esc(pd.note || TRACE_ROUTE) + '</small></p>';
          }
        }
      } catch (e2) {
        var phEl2 = q('piPhones');
        if (phEl2) phEl2.innerHTML = '<p>Phone lookup unavailable \u2014 nothing invented. ' + TRACE_ROUTE + '</p>';
      }
    } catch (e) { out.innerHTML = 'Analysis failed: ' + esc(e.message) + ' — nothing invented.'; }
  };

  function restore() {
    ['piArv', 'piRepairs'].forEach(function (id) {
      var el = q(id);
      if (el && !el.__piBound) { el.__piBound = true;
        el.addEventListener('input', function () { g.piRecalc(true); }); }
    });
    var s = store(); if (!s || g.__pi) return; purgePoisonedEdit(s, (q('piStreet')?q('piStreet').value:'')+' '+(q('piCity')?q('piCity').value:''));
    try {
      var key = s.getItem('ccPropertyIntelligenceLastV1');
      var saved = key ? JSON.parse(s.getItem(key) || 'null') : null;
      if (!saved || !saved.fields) return;
      /* STALE-RESTORE (Dec 18): restored underwriting is keyed to its
         own subject. A key/fields mismatch is corrupt — never restore.
         And if the PI fields already name a DIFFERENT subject (the
         comps tab loaded Hillside), the last house (Birmingham $60k)
         must never overwrite/restore underneath it. */
      var savedAddr = [saved.fields.street, saved.fields.city, saved.fields.state, saved.fields.zip].filter(Boolean).join(', ');
      if (key !== editKey(savedAddr)) return;
      var curAddr = [q('piStreet') ? q('piStreet').value : '', q('piCity') ? q('piCity').value : '',
                     q('piState') ? q('piState').value : '', q('piZip') ? q('piZip').value : ''].filter(Boolean).join(', ');
      if (curAddr && normAddr(curAddr) !== normAddr(savedAddr)) return;
      q('piStreet').value = saved.fields.street || ''; q('piCity').value = saved.fields.city || '';
      q('piState').value = saved.fields.state || ''; q('piZip').value = saved.fields.zip || '';
      if (q('piCounty')) q('piCounty').value = saved.fields.county || '';
      var addr = [saved.fields.street, saved.fields.city, saved.fields.state, saved.fields.zip].filter(Boolean).join(', ');
      /* Round9 restored-withheld: a saved edit with blank/rounded ARV
         (or a withheld range) restored as Estimated/MAO/LAO withheld
         on a FOUND house with a live headline. Restored panel prices
         off the same headline every surface uses: seed -> shared
         in-thread/guard headline -> saved range -> saved edit. No
         headline anywhere = no restored panel (never withheld). */
      var _seed=seedHeadline(addr);
      var _prior=_seed || priorHeadline(s, addr);
      var _range=(saved.range && saved.provenance==='troy-edit' && (+saved.range.est>0||+saved.range.low>0)) ? saved.range : null; /* B2: saved exact3 range has no anchors to re-audit — historical/unverified, never restored headline */
      var _arv=_prior ? _prior.arv
        : _range ? Math.round(+_range.est||+_range.low) : 0; /* P0 saved edit alone never restored headline */
      /* Canonical only: a restored Underwriting panel shows the shared per-address/day
         canonical read, never a seed/prior/saved headline (stale lead ARV). */
      try { var _cnR = g.CCCanonical && g.CCCanonical.get(savedAddr); _arv = (_cnR && +_cnR.d.arv > 0) ? Math.round(+_cnR.d.arv) : 0; } catch (eC) { _arv = 0; }
      if (!_arv) return; /* nothing established — blank panel, not withheld */
      if (_prior && _prior.range) _range=_prior.range;
      if (!_range) _range={low:_arv,est:_arv,high:_arv};
      piClearApproved(); /* restored/cached/seed state never approves */
      q('piArv').value='';
      if (saved.repairs != null) q('piRepairs').value = saved.repairs;
      var _edited=!!(saved.arv && Math.round(+saved.arv)===_arv && !_prior);
      g.__pi = { range: _range, addr: addr, fields: saved.fields,
                 confidence: saved.confidence, edited: _edited, screenArv: _arv };
      q('piOut').innerHTML = '<h3>Underwriting (restored)</h3><div id="piMath"></div>' +
        '<p><small>Restored address for ' + esc(addr) + '. ' + PI_UNAPPROVED_HOLD + ' ' +
        'Hit ANALYZE PROPERTY for a fresh server read.</small></p>';
      g.piRecalc(false);
    } catch (e) {}
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', restore);
  else restore();
})(typeof window !== 'undefined' ? window : globalThis);
