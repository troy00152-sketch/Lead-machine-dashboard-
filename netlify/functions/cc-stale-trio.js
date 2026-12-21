'use strict';
// cc-stale-trio.js — r15 stale-trio closure (LOCAL, no deploy).
// One rule everywhere: a stored ARV/MAO/LAO trio may exist ONLY while
// approval is verified + fresh + not revoked and the verdict is not
// SCREEN/QUARANTINE/INSUFFICIENT. The moment approval is lost,
// expired, revoked, or a SCREEN/QUARANTINE/INSUFFICIENT verdict lands,
// the stored trio is BLANKED (not merely hidden/omitted) so it can
// never reappear from the record, a cache/index snapshot, copy/export,
// or an HL sync that only omits fields. Audit provenance (source /
// actor / evidence ref / checkedAt) survives; trio numbers do not.
const freshness = require('./cc-evidence-freshness');

const TRIO_KEYS = ['arv', 'mao', 'lao'];
const BLOCKING_VERDICTS = ['screen', 'quarantine', 'insufficient',
  'revoked', 'expired', 'listed', 'thin', 'review'];
const VERIFIED_PRICING_TAGS = ['listing-verified', 'priced-verified', 'listing verified'];
const UNTRUSTED_PRICING_SOURCES = ['manual', 'import', 'stored', 'legacy',
  'unknown', 'dashboard', 'panel', 'csv', 'list-import'];

function verdictOf(rec) {
  if (!rec || typeof rec !== 'object') return '';
  const raw = rec.valuationVerdict || rec.pricingVerdict || rec.verdict
    || rec.valuationStatus || rec.pricingStatus || '';
  return String(raw || '').trim().toLowerCase();
}
function verdictBlocks(rec) {
  /* Normalize separators: client-supplied verdict text arrives as
     SCREEN / screen-only / INSUFFICIENT_EVIDENCE / QUARANTINE_HOLD —
     an underscore variant must not evade the blank. */
  const v = verdictOf(rec).replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
  return !!v && BLOCKING_VERDICTS.some((b) => v === b || v.startsWith(b + ' '));
}
function approvalRevoked(rec) {
  if (!rec || typeof rec !== 'object') return false;
  if (rec.approvalRevoked === true || rec.revoked === true || rec.withdrawn === true) return true;
  for (const ev of [rec.pricingEvidence, rec.evidence, rec.pricingProvenance]) {
    if (!ev || typeof ev !== 'object') continue;
    if (ev.revoked === true || ev.approvalRevoked === true || ev.withdrawn === true) return true;
    if (String(ev.status || '').trim().toLowerCase() === 'revoked') return true;
    const prov = ev.provenance;
    if (prov && typeof prov === 'object'
      && (prov.revoked === true || String(prov.status || '').trim().toLowerCase() === 'revoked')) return true;
  }
  return false;
}
function hasStoredTrio(rec) {
  if (!rec || typeof rec !== 'object') return false;
  const p = rec.pricing && typeof rec.pricing === 'object' ? rec.pricing : {};
  return TRIO_KEYS.some((k) => {
    const v = p[k] != null ? p[k] : rec[k];
    return v != null && String(v).trim() !== '' && Number(String(v).replace(/[$,]/g, '')) > 0;
  });
}
// Evidence-backed + fresh provenance (mirrors cc-enroll-api r13-F/C).
function pricingEvidenceBacked(rec, nowMs) {
  const p = rec && rec.pricingProvenance;
  if (!p || typeof p !== 'object') return false;
  const source = String(p.source || '').trim().toLowerCase();
  if (!source || UNTRUSTED_PRICING_SOURCES.includes(source)) return false;
  const hasEvidence = (typeof p.evidence === 'string' && p.evidence.trim())
    || (p.evidence && typeof p.evidence === 'object' && Object.keys(p.evidence).length)
    || (typeof p.evidenceRef === 'string' && p.evidenceRef.trim());
  return !!(String(p.actor || '').trim() && hasEvidence && freshness.approvalFresh(p.checkedAt, nowMs));
}
// Approved = verified flags + listing verified + fresh evidence-backed
// provenance + not revoked + no blocking verdict + trio present.
function pricingApprovedOf(rec, nowMs) {
  return !!(rec && rec.pricingVerified === true && rec.listingVerified === true
    && !approvalRevoked(rec) && !verdictBlocks(rec)
    && pricingEvidenceBacked(rec, nowMs) && hasStoredTrio(rec));
}
// Blank the stored trio in place. Keeps non-trio pricing facts
// (propertyType/isLot/beds/...) and audit provenance; drops the
// evidence record (it embeds the trio), verified flags/tags, and
// top-level arv/mao/lao aliases. Returns true if a trio was present.
function blankStoredTrio(rec, reason) {
  if (!rec || typeof rec !== 'object') return false;
  const had = hasStoredTrio(rec);
  if (rec.pricing && typeof rec.pricing === 'object') {
    const kept = { ...rec.pricing };
    for (const k of TRIO_KEYS) delete kept[k];
    rec.pricing = Object.keys(kept).length ? kept : null;
  } else if (rec.pricing != null) rec.pricing = null;
  for (const k of TRIO_KEYS) delete rec[k];
  rec.pricingEvidence = null;
  rec.pricingVerified = false;
  rec.listingVerified = false;
  rec.pricingStampable = false;
  rec.stampable = false;
  rec.pricingRequalificationRequired = true;
  rec.requalificationRequired = true;
  if (Array.isArray(rec.tags)) {
    rec.tags = rec.tags.filter((t) => !VERIFIED_PRICING_TAGS.includes(String(t).trim().toLowerCase()));
  }
  if (had || reason) {
    rec.pricingClearedAt = Date.now();
    rec.pricingClearedReason = String(reason || 'approval-lost').slice(0, 80);
  }
  return had;
}
// Blank iff approval is not currently valid. The write-path sweeper:
// any record write re-checks and cleans a stale trio before saving.
function blankIfUnapproved(rec, reason, nowMs) {
  if (!rec || typeof rec !== 'object') return false;
  if (pricingApprovedOf(rec, nowMs)) return false;
  if (!hasStoredTrio(rec) && !approvalRevoked(rec) && !verdictBlocks(rec)) {
    // No trio to blank; still drop stale verified flags/tags so a
    // flag alone can never resurrect numbers downstream.
    if (rec.pricingVerified === true || rec.listingVerified === true) {
      return blankStoredTrio(rec, reason || 'approval-lost');
    }
    return false;
  }
  return blankStoredTrio(rec, reason
    || (approvalRevoked(rec) ? 'revoked' : verdictBlocks(rec) ? verdictOf(rec) : 'approval-lost-or-expired'));
}
// Provenance copy with trio numbers scrubbed (evidence objects can
// embed arv/mao/lao); audit fields survive.
function scrubProvenance(p) {
  if (!p || typeof p !== 'object') return p || null;
  const out = { ...p };
  for (const k of TRIO_KEYS) delete out[k];
  if (out.evidence && typeof out.evidence === 'object' && !Array.isArray(out.evidence)) {
    out.evidence = { ...out.evidence };
    for (const k of TRIO_KEYS) delete out.evidence[k];
  }
  if (out.priorProvenance && typeof out.priorProvenance === 'object') {
    out.priorProvenance = scrubProvenance(out.priorProvenance);
  }
  return out;
}
module.exports = {
  TRIO_KEYS, BLOCKING_VERDICTS, VERIFIED_PRICING_TAGS,
  verdictOf, verdictBlocks, approvalRevoked, hasStoredTrio,
  pricingEvidenceBacked, pricingApprovedOf,
  blankStoredTrio, blankIfUnapproved, scrubProvenance,
};
