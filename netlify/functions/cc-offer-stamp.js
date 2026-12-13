'use strict';
// cc-offer-stamp.js — structured record of a REAL offer that already
// went out (Dec 10, 2026). The Pipeline "Offer Made" column reads
// these; it never guesses an offer from message text.
//
// Who writes here:
//   - the text bot's priced-offer reply (bot/src/handler.js step
//     8.65, wired in cc-bot-runner.js) — only AFTER the text send
//     succeeded, with the exact verified amount that was stated;
//   - cc-pipeline-api POST {action:'record-offer'} (full login) for
//     a Command Center offer send that carries its amount.
// Email LOIs already leave their own structured log
// (cc-email-loi-log) and direct mail its own (direct-mail-log);
// the pipeline reads all three, so nothing is double-written here.
//
// One record per seller (key offer:<phone digits>, fallback
// offer:addr:<normalized street>) holding the latest offer plus a
// short history. A repeat of the same amount/channel within ten
// minutes is the same send seen twice and is dropped.
//
// FAIL-SAFE BY CONTRACT: recordOffer never throws and never blocks
// or repeats a send — a stamp failure returns {ok:false} and the
// send that already happened stands. Nothing here sends anything.

let blobs = null;
try { blobs = require('@netlify/blobs'); } catch (e) { blobs = null; }

const STORE = 'cc-offers';
const CHANNELS = new Set(['sms', 'email', 'mail']);
const DEDUPE_MS = 10 * 60 * 1000;
const HISTORY_MAX = 20;
let storeFactory = null;

const str = (v) => String(v == null ? '' : v).trim();
function phoneKey(v) {
  const d = str(v).replace(/\D/g, '');
  return d.length === 10 ? '1' + d : (d.length === 11 && d[0] === '1' ? d : '');
}
// Same street identity the pipeline uses (cc-pipeline-api addrKey):
// house number + street words, city/state/zip tail dropped.
function addrKey(v) {
  const n = str(v).split(',')[0].toLowerCase().replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/\b(street|st|avenue|ave|road|rd|drive|dr|court|ct|lane|ln|place|pl|boulevard|blvd|parkway|pkwy|highway|hwy|circle|cir|trail|trl|terrace|ter|apartment|apt|suite|ste|unit)\b/g, ' ')
    .replace(/\s+/g, ' ').trim();
  return /^\d+\s+\S+/.test(n) ? n : '';
}
function offerKey(rec) {
  const pk = phoneKey(rec && rec.phone);
  if (pk) return 'offer:' + pk;
  const ak = addrKey(rec && rec.address);
  return ak ? 'offer:addr:' + ak : '';
}
function makeStore(event) {
  if (storeFactory) return storeFactory(STORE);
  if (!blobs) throw new Error('blobs unavailable');
  try { if (typeof blobs.connectLambda === 'function' && event) blobs.connectLambda(event); } catch (e) {}
  return blobs.getStore(STORE);
}

// recordOffer(event, {phone, name, address, city, state, zip, market,
//   amount, channel, sentAt, source}) -> {ok, key?, deduped?}
// Requires a real amount and a seller identity (phone or street
// address); anything less is not proof and is refused.
async function recordOffer(event, input) {
  try {
    const r = input || {};
    const amount = Number(String(r.amount == null ? '' : r.amount).replace(/[$,]/g, ''));
    if (!Number.isFinite(amount) || amount <= 0) return { ok: false, reason: 'no-amount' };
    const channel = str(r.channel).toLowerCase() || 'sms';
    if (!CHANNELS.has(channel)) return { ok: false, reason: 'bad-channel' };
    const key = offerKey(r);
    if (!key) return { ok: false, reason: 'no-identity' };
    let sentAt = Number(r.sentAt);
    if (!Number.isFinite(sentAt) || sentAt <= 0) {
      const parsed = Date.parse(str(r.sentAt));
      sentAt = Number.isFinite(parsed) ? parsed : Date.now();
    }
    const entry = {
      amount: Math.round(amount), channel, sentAt,
      ...(Number(r.arv) > 0 ? { arv: Math.round(Number(r.arv)) } : {}),
      ...(Number(r.mao) > 0 ? { mao: Math.round(Number(r.mao)) } : {}),
      source: str(r.source) || 'command-center',
    };
    const s = makeStore(event);
    let prev = null;
    try { prev = await s.get(key, { type: 'json' }); } catch (e) { prev = null; }
    const history = prev && Array.isArray(prev.history) ? prev.history : [];
    if (history.some((h) => h && h.amount === entry.amount && h.channel === channel &&
        Math.abs((Number(h.sentAt) || 0) - sentAt) < DEDUPE_MS)) {
      return { ok: true, key, deduped: true };
    }
    history.push(entry);
    history.sort((a, b) => (Number(a.sentAt) || 0) - (Number(b.sentAt) || 0));
    const latest = history[history.length - 1];
    const keep = (field) => str(r[field]) || str(prev && prev[field]);
    const doc = {
      kind: 'offer-sent', key,
      phone: keep('phone'), name: keep('name'), address: keep('address'),
      city: keep('city'), state: keep('state'), zip: keep('zip'), market: keep('market'),
      amount: latest.amount, channel: latest.channel, sentAt: latest.sentAt,
      source: latest.source,
      history: history.slice(-HISTORY_MAX),
      updatedAt: Date.now(),
    };
    await s.set(key, JSON.stringify(doc), { contentType: 'application/json' });
    return { ok: true, key, deduped: false };
  } catch (e) {
    return { ok: false, reason: String((e && e.message) || e).slice(0, 120) };
  }
}

module.exports = { recordOffer, offerKey, phoneKey, addrKey, STORE };
module.exports._test = { setStoreFactory(fn) { storeFactory = fn || null; } };
