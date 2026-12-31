/* One display decision for Quick Offer, Analyze Property, KPI cards,
   Property Intelligence, and Conversations. Listed blocks approval and
   offers, not the Screen trio. Missing subject identity withholds all
   dollars. Ambiguous different-owner parcels show Screen ARV and withhold
   MAO/LAO. While a server approval is waiting on the listing check, the
   label is a neutral "Checking listing…" — never "not approved". */
(function (root) {
  function listedOf(li) {
    if (!li || typeof li !== 'object') return false;
    if (li.listed === true || li.pass === true) return true;
    var blocked = ['active', 'pending', 'contingent', 'listed', 'for sale', 'for-sale', 'forsale', 'under contract', 'under-contract', 'coming soon', 'coming-soon'];
    return blocked.indexOf(String(li.status || '').trim().toLowerCase()) >= 0
      || blocked.indexOf(String(li.listingStatus || '').trim().toLowerCase()) >= 0;
  }
  function identityMissing(d) {
    if (!d || typeof d !== 'object') return false;
    if (d.identityWithheld) return true;
    var s = d.subject || {};
    if (s.legalAmbiguous || d.legalAmbiguous) return false;
    var apn = String(s.apn || d.apn || '').trim();
    if (apn && apn.toUpperCase() !== 'NOT FOUND') return false;
    var legal = String(s.legal || '');
    var st = String(s.legalStatus || '');
    if (/^NOT FOUND/i.test(legal) || /NOT FOUND|identity unverified/i.test(st)) return true;
    if (!s.apn && !s.legal && !s.legalStatus && d.subject) return true;
    return false;
  }
  function decide(d, opts) {
    opts = opts || {};
    var out = {
      showArv: false, showMao: false, showLao: false,
      arv: null, mao: null, lao: null,
      listed: false, withholdMao: false, checking: false,
      phase: 'withheld', label: 'Valuation not approved — ARV/MAO/LAO withheld until server approval and listing check.',
      reason: ''
    };
    if (!d || typeof d !== 'object') { out.reason = 'no payload'; return out; }
    out.listed = listedOf(opts.listing) || listedOf(d.listing);
    if (opts.approvalPending && !out.listed) out.checking = true;
    if (d.quarantineHold) { out.reason = 'quarantine'; return out; }
    if (identityMissing(d)) { out.reason = 'subject identity unverified (APN NOT FOUND)'; return out; }
    var ce = d.countyEvidence || {};
    if ((ce.sourceUnavailable || d.sourceUnavailable) && !ce.lastGoodFallback && !(+d.arv > 0)) {
      out.reason = 'county source unavailable';
      return out;
    }
    var arv = +d.arv > 0 ? Math.round(+d.arv) : (+d.screenArv > 0 ? Math.round(+d.screenArv) : 0);
    if (!(arv > 0)) { out.reason = d.insufficientReason || 'no screen ARV'; return out; }
    if (d.insufficientReason && /identity unverified|APN NOT FOUND/i.test(String(d.insufficientReason))) {
      out.reason = d.insufficientReason;
      return out;
    }
    out.showArv = true;
    out.arv = arv;
    if (opts.approved && !out.listed && !out.checking) {
      out.phase = 'approved';
      out.label = 'Approved ARV';
    } else if (out.checking) {
      out.phase = 'checking';
      out.label = 'Checking listing…';
    } else {
      out.phase = 'screen';
      out.label = out.listed ? 'Screen ARV (NOT APPROVED) · LISTED — PASS' : 'Screen ARV (NOT APPROVED)';
    }
    if (d.maoWithheldReason) {
      out.withholdMao = true;
      out.reason = d.maoWithheldReason;
      return out;
    }
    out.showMao = true;
    out.showLao = true;
    out.mao = d.mao != null && +d.mao > 0 ? Math.round(+d.mao) : null;
    out.lao = d.lao != null && +d.lao > 0 ? Math.round(+d.lao) : null;
    return out;
  }
  root.CCCompsDisplay = { decide: decide, identityMissing: identityMissing, listedOf: listedOf };
})(typeof globalThis !== 'undefined' ? globalThis : this);
if (typeof module !== 'undefined' && module.exports) module.exports = globalThis.CCCompsDisplay;
