/**
 * handler.js — the webhook pipeline. All hard rules live here, in code.
 *
 * Order of operations (deliberate, do not reorder casually):
 *   0. Kill switch + shared-secret verification (fail closed).
 *   1. Parse the Customer Replied event; ignore non-inbound / non-SMS.
 *   2. Dedupe (HL can fire a webhook more than once).
 *   3. Load the contact.           → can't load = send nothing.
 *   4. DND check.                  → DND = total silence, no generation.
 *   5. Landline flag check.        → flagged landline = silence.
 *   5.5 Appointment-reply check (Nov 7, Troy): a seller with a PAST
 *       appointment on the calendar gets total silence + the
 *       `appointment-reply` tag (Troy is notified separately) — NO reply,
 *       NO DND, NO dnc tag. Runs before every guard seal, so a bare "No"
 *       answering the bot's own yes/no question can never seal them.
 *       Genuine opt-outs are carved out: they still take the guard path
 *       and are DND'd immediately.
 *   6. Guard classification of the inbound text (opt-out / hostile / spam /
 *      wrong-number / not-an-owner) → silence + set DND + add `dnc` tag.
 *      This runs 24/7, BEFORE the hours gate: an opt-out at 2 AM is still
 *      DND'd immediately; we just never SEND anything.
 *      Nov 9, Charday Cooke round 2: a BARE "wrong number" in a LIVE
 *      negotiation (window stated, price discussed, or time picked) is
 *      frustration at the bot's own bad offers — it flags Troy and stays
 *      silent, it never seals. Clear wrong-person declarations and
 *      first-reply "wrong number" still seal here.
 *      Step 6.2 (Nov 11 late): an ESTABLISHED firm/absurd position —
 *      the tag on the contact, or the evidence in earlier turns (the
 *      Jada Aderiye cross-burst shape) — seals any further message the
 *      same way: no reply, DND + dnc. First detection stays with the
 *      burst guards (6.5 absurd silence, 6.6 one firm walkaway).
 *      Step 6.15 (Nov 20, 30007 fix): BUYER SILENCE — a contact carrying
 *      buyer tags (`cash buyer` / any `buyer…` tag) gets NO reply at
 *      all. Runs after the guard seals, so a buyer's own opt-out still
 *      DNDs first (compliance beats lane discipline).
 *   7. Hours gate (8 AM–9 PM ET).  → outside = no generation, no send.
 *   7.7 NO-PROPERTY GATE (Nov 20, 30007 fix): no property address on
 *       file (address1 empty, or a PO Box — a mailing address is not a
 *       property) → silence + flag for Troy. The bot sells ONE place;
 *       with none on file it must never improvise a generic pitch.
 *   7.5 Existing bookings (Paula Thomas calendar). → feeds the silence rule.
 *       A failed fetch = "no known booking": never a reason to silence
 *       or mis-book.
 *   7.6 TOTAL SILENCE AFTER BOOKING (Nov 3, 2026, Troy): a seller with an
 *       appointment on the calendar gets NO reply to anything — Troy
 *       handles all communication after the booking. The confirmation
 *       itself ("You're all set for...") is the last word the bot speaks.
 *   8. Build context (history, ballpark from MAO/LAO, live calendar slots).
 *      A decline of the offered day(s) from an UNBOOKED seller re-fetches
 *      slots EXCLUDING those days, so the next offer is genuinely new
 *      days — never the "I'll check back" brush-off that lost the Oct 24
 *      2:44 PM reschedule. A decline from a BOOKED seller is NOT a
 *      reschedule anymore (Oct 24, 6:12 PM, Troy: the bot ONLY books) —
 *      it is acknowledged and the booking is left exactly as it is.
 *      Nov 9, Charday Cooke round 2: the seller's availability window is
 *      recovered from the thread (not just the current message) — pick
 *      verification and EVERY fallback offer use the window pool. When the
 *      window has ZERO bookable slots, the bot hands the lead to Troy
 *      (flagForTroy) and stays silent: it never offers other times and
 *      never says "that time isn't open" and walks away.
 *   9. Generate. ANY failure → SILENCE (never a fallback message — that is
 *      the entire reason this bot exists).
 *  10. Post-process: one question max; spam-safe word filter (regenerate
 *      once, then soften by substitution, then strip); number guard
 *      (figures only from the MAO/LAO range); vague-pitch screen (Nov 20,
 *      30007 fix: a generic "any house or land you own" pitch that does
 *      not name the property on file is regenerated once, then stripped;
 *      still vague = silence + flag for Troy, never sent); future-outreach
 *      promises stripped on EVERY text (the bot cannot follow up, so it
 *      must never promise to); claim–reality guard (prose cancellation/booking
 *      claims are reconciled with real actions — a claim never goes out unmatched).
 *  11. Book via Calendar API when the model returns a book action with a
 *      real offered slot — but NEVER for a seller who already has a
 *      booking (Oct 24, 6:12 PM no-reschedule rule: a book action there
 *      is a move request and is ignored). A cancel action is NEVER
 *      executed (Oct 24, 7:44 PM no-cancel rule: Troy cancels bookings
 *      himself) — it is acknowledged for Troy to handle.
 *      A book naming an unoffered time sends the honest team-confirm line
 *      instead of a false confirmation.
 *  12. Send via Conversations API.
 */
'use strict';

const { classifyInbound, isOptOut, isHardOptOut, isListed, contactIsDnd, contactIsLandline, contactIsBuyer, contactPropertyAddress, withinHours, detectDecline, isAcknowledgment, lastOutboundWasBookingConfirmation, lastOutboundConfirmedCall, offerAlreadySent, replyAlreadySent, replyAlreadySentForInbound, lastOutboundInfo, historyTailDebug, weekdayOf, isAbsurdPrice, absurdPriceBranches, ABSURD_PRICE_MULTIPLE, isFirmPrice, isFirmPriceBurst, isConditionalFirmPriceBurst, establishedPriceSeal, isVisitInvitation, hasExplicitTimeMention, lastOutboundAskedForPhotos, isPhotoSendReply, countPriceAsks, isPriceAsk, isNamedPriceAsk, sellerEngagedQualify, sellerAsksCall, inboundBurst, normalize, isClearWrongPerson, isBareWrongNumber, threadShowsNegotiation, detectOwnerReferral, detectOwnOtherProperty, isQualifyFirstQuestion, isTimesRejectedAskWindow, isPostClosingPushback, closingAlreadySent, stripForeignMonth, detectClosingCostsQuestion, detectWholesalerQuestion, detectAddressQuestion, COMPANY_WEBSITE_TEXT, detectLocalQuestion, LOCAL_PRESENCE_TEXT, detectCompanyQuestion, detectIdentityQuestion, establishedListedSeal, isDeceased, CONDOLENCE_TEXT, condolenceAlreadySent, threadHasContractorIntent, isInPersonServiceConfirmation, hasExplicitSellingIntent, CONTRACTOR_CLOSE_TEXT, contractorCloseAlreadySent } = require('./guards');
const { getBallpark, getVerifiedPrice, normalizePhoneDigits } = require('./hl');
const { buildSystemPrompt, parseModelOutput, loadKnowledge } = require('./prompt');
const { matchObjection } = require('./objections');
const { memoryContextLines } = require('./memory');
const { getOfferSlots, getBookableSlots, getDaySlots, getMonthSlots, getSyntheticDaySlots, getSyntheticMonthSlots, verifySyntheticDatePick, resolveNamedDay, resolveDayFromHistory, findBareTimePickSlot, buildInSchedulePickSlot, resolveNamedMonth, resolveSchedulingMonth, hasSchedulingMonthIntent, findDatePick, findInboundPickSlot, displayTimeZoneFor, tzShortName, relabelSlots, resolveAvailabilityWindow, resolveWindowFromHistory, getWindowSlots, formatOfferQuestion, ashleyLabel, formatSlot, parseCounterTimes, findCounterTimeSlot, inWindowHour24, etDateParts, matchOfferedPick, resolveDaypartWindow, spreadWindowSlots, sellerChoseSlot } = require('./booking');
const { ensureLeadOpportunity } = require('./pipeline');
const wf = require('./wordfilter');
const { isMakeOfferAsk, loiAlreadySent, loiSentAmount, parseNamedAsk, counterDecision, buildLoiSms, buildCounterSms, buildLoiPointerSms } = require('./offer-loi');

// r13-B lot LOI gate: offer numbers are sendable ONLY as complete
// server-approved evidence — ok + stampable exact3 evidence-complete
// + listing 'not-found' + evidence trio/isLot/repairs exactly
// matching the numbers (lot => repairs $0) + same house number.
// SCREEN, incomplete, forged, stored/cache, or mismatched numbers
// can neither stamp nor send; there is no verified-on-file fallback.
function approvedOfferNumbers(numbers, address, nowMsArg) {
  if (!numbers || numbers.ok !== true) return false;
  const ev = numbers.evidence || numbers.pricingEvidence;
  if (!ev || typeof ev !== 'object') return false;
  if (ev.approved !== true || ev.stampable !== true) return false;
  if (numbers.stampable !== true && ev.stampable !== true) return false;
  if (ev.headlineProvenance !== 'exact3' || ev.exact3EvidenceComplete !== true) return false;
  if (!(Number(ev.anchorCount) >= 3)) return false;
  if (ev.listingStatus !== 'not-found') return false;
  if (!numbers.listing || numbers.listing.status !== 'not-found' || numbers.listing.listed === true) return false;
  if (typeof numbers.isLot !== 'boolean' || typeof ev.isLot !== 'boolean') return false;
  if (numbers.isLot !== ev.isLot) return false;
  if (numbers.repairs == null || ev.repairs == null) return false;
  if (!Number.isFinite(Number(numbers.repairs)) || Number(numbers.repairs) < 0) return false;
  if (Math.round(Number(numbers.repairs)) !== Math.round(Number(ev.repairs))) return false;
  if (numbers.isLot && Number(numbers.repairs) !== 0) return false;
  for (const k of ['arv', 'mao', 'lao']) {
    if (!(Number(numbers[k]) > 0)) return false;
    if (Math.round(Number(numbers[k])) !== Math.round(Number(ev[k]))) return false;
  }
  if (!(numbers.lao <= numbers.mao && numbers.mao <= numbers.arv)) return false;
  const prov = ev.provenance;
  if (!prov || String(prov.source || '').trim().toLowerCase() !== 'gemini-comps-server') return false;
  if (!String(prov.actor || '').trim()) return false;
  // Freshness + land (Task C): expired/future evidence and lot
  // evidence without minted verified sold-land anchors never send.
  const nowMs = Number(nowMsArg) > 0 ? Number(nowMsArg) : Date.now();
  const fresh = (t) => Number(t) > 0 && Number(t) <= nowMs && nowMs < Number(t) + 12 * 60 * 60 * 1000;
  if (!fresh(prov.checkedAt) || !fresh(ev.checkedAt)) return false;
  if (ev.isLot) {
    const rows = Array.isArray(ev.landAnchors) ? ev.landAnchors : [];
    const seen = new Set(); let n = 0;
    for (const a of rows) {
      if (!a || !(Number(a.amount) > 0) || !a.date || !String(a.source || '').trim()
          || !String(a.sourceRef || '').trim() || Number(a.beds) > 0 || Number(a.baths) > 0) continue;
      const k = String(a.address || '').toLowerCase().replace(/[^a-z0-9]/g, '');
      if (!k || seen.has(k)) continue;
      seen.add(k); n++;
    }
    if (n < 3 || ev.landEvidenceComplete !== true) return false;
  }
  const house = (a) => { const m = String(a || '').trim().match(/^(\d+)\b/); return m ? m[1] : ''; };
  if (!house(ev.propertyAddress) || !house(address)) return false;
  if (house(ev.propertyAddress) !== house(address)) return false;
  return true;
}

// NO-RESCHEDULE acknowledgment (Oct 24, 6:12 PM, Troy): the bot ONLY
// books. A booked seller's change request is acknowledged and the booking
// is left exactly as it is — never moved, cancelled, or re-offered.
// Names the booking's own day (not the declined day: a day-less "I cant
// make it" falls back to the offered days, which are not the booking).
function noRescheduleAck(existing) {
  const first = existing && existing[0];
  const day = first && first.startTime ? weekdayOf(first.startTime) : '';
  return day
    ? `No problem — your ${day} appointment is still on the calendar. Just let us know if anything changes.`
    : 'No problem — thanks for letting us know.';
}

// Word-form clock time ("nine o'clock", "eleven o'clock") — the digit
// patterns below miss these, and a seller countering in words is still
// talking about WHEN to talk.
const WORD_OCLOCK_RE = /\b(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\s+o'?clock\b/i;

// Offer fallback (Nov 9, 2026, Troy): a booking conversation NEVER ends in
// "the team will confirm that time" — it ends in concrete times in Ashley's
// format, or, when no real slot exists to offer, the handoff question
// (which asks permission — it does not promise a callback).
function offerOrHandoff(slots, prefix, max = 4) {
  const q = formatOfferQuestion(slots, max);
  if (q) return prefix ? `${prefix} ${q}` : q;
  return "I'm not sure on the exact times right now — want me to have my partner call you?";
}


// Dec 9, 2026 (Troy, Michael Sosebee — PICKED TIME = BOOK + CONFIRM):
// a seller picking a time Amber offered books THAT slot and gets the
// all-set confirmation. A calendar-create failure must never turn into
// "I couldn't lock that one in" + a re-offer that drops the chosen
// slot (that is exactly what Michael got for his bare "3:30", then no
// confirmation at all for "1:00 PM"). Only a GENUINE conflict (another
// booking already holds the start) may offer the remaining times.
// Any other backend failure preserves the chosen slot: honest holding
// ack naming it, flag for Troy, LLM never reached, no re-offer.
function isSlotTakenError(e) {
  return /slot_taken|already booked|slot taken|double.?book/i.test(String((e && e.message) || e || ''));
}
function bookingHoldText(slot) {
  return `Got it — ${ashleyLabel(slot.label)} works. We'll lock that in and confirm right back.`;
}

// Confirmation label (Dec 10, 2026, GUTIERREZ HOLDINGS LLC): the
// all-set line names the picked slot exactly as offered — a same-day
// pick reads "today at 2:30 PM", never a recombined weekday.
function confirmLabel(slot) {
  return ashleyLabel(slot.label).replace(/^Today at /, 'today at ');
}

/** Simple in-memory idempotency store (best-effort; functions are stateless). */
function createDedupe(ttlMs = 10 * 60 * 1000, max = 500) {
  const seen = new Map();
  return {
    checkAndMark(id, ttlOverrideMs) {
      if (!id) return false; // no id → cannot dedupe → process
      const effectiveTtl = ttlOverrideMs || ttlMs;
      const now = Date.now();
      for (const [k, t] of seen) {
        if (now - t > ttlMs || seen.size > max) seen.delete(k);
      }
      if (seen.has(id)) {
        // A key past its EFFECTIVE ttl counts as new, even if the global
        // eviction sweep has not removed it yet.
        if (now - seen.get(id) <= effectiveTtl) return true;
      }
      seen.set(id, now);
      return false;
    },
  };
}

/**
 * Normalize the many shapes a HighLevel "Customer Replied" webhook can take.
 * The CANONICAL shape is the custom payload defined in WIRING.md:
 *   { contactId, conversationId, messageId, body, type: "SMS" }
 * The fallbacks below accept the common nested variants. If a future HL
 * payload stops matching, this is the one function to adjust (see WIRING.md).
 */
function parseEvent(payload) {
  if (!payload || typeof payload !== 'object') return null;
  const msg = payload.message && typeof payload.message === 'object' ? payload.message : {};
  const contactId =
    payload.contactId || payload.contact_id || (payload.contact && payload.contact.id) || msg.contactId || null;
  if (!contactId) return null;

  const direction = String(payload.direction || msg.direction || 'inbound').toLowerCase();
  const rawType = String(payload.messageType || payload.type || msg.type || msg.messageType || 'SMS');
  const isSms = /sms|text|inboundmessage/i.test(rawType) || rawType === '2';

  let body = payload.body || payload.messageBody || payload.text || msg.body || msg.message || '';
  if (body && typeof body === 'object') body = body.body || body.text || '';

  // HighLevel's custom payload renders a missing conversation.id as the
  // literal string "null" (proven Oct 24: history fetch went to
  // /conversations/null and 400'd on every call). Normalize that to real
  // null so the findConversationId fallback below runs.
  // NOTE: messageId is deliberately NOT normalized the same way — the
  // dedupe key needs a stable value, and the body in the key is what
  // separates distinct messages sharing one id.
  const rawConversationId = payload.conversationId || payload.conversation_id || msg.conversationId || null;
  const conversationId =
    rawConversationId && !['null', 'undefined'].includes(String(rawConversationId).trim().toLowerCase())
      ? String(rawConversationId)
      : null;

  return {
    contactId: String(contactId),
    conversationId,
    messageId: payload.messageId || payload.message_id || msg.id || payload.id || null,
    // Direct-path inbound id (Dec 5, 2026 — David re-diagnosis):
    // the hook's payload (assembleBotInput) carries the inbound id
    // under `inbound.messageId`, not top-level `messageId`. It is
    // deliberately NOT promoted into messageId above: messageId
    // feeds the in-memory dedupe key, and a sweep/diag retry of a
    // FAILED run must not be swallowed for 10 min by a key the
    // failed run marked. The per-inbound send-once lock (step 12 +
    // replyTo stamping) reads this field instead — it needs the id,
    // not the dedupe. Webhook payloads carry no `inbound` object,
    // so this is null there and messageId is used.
    inboundMessageId: (payload.inbound && payload.inbound.messageId) || null,
    // Passthrough for a future trigger-picker route: if the workflow ever
    // carries the inbound's destination number, it flows straight into
    // reply-number derivation with no further handler change. No trigger
    // token name is guessed here — only the plain toNumber field is read.
    toNumber: payload.toNumber || msg.toNumber || null,
    body: String(body || ''),
    isInbound: direction !== 'outbound',
    isSms,
  };
}

/**
 * Destination (business) number of a history message, read defensively.
 * The API's exact From/To field names are NOT confirmed from public
 * docs, so To-side candidates are tried in order and normalized to
 * digits. From-side fields are NEVER read here: for an inbound message
 * the From side is the seller, and sending from the seller's number
 * would be the wrong side of the message entirely.
 */
function messageDestination(m) {
  if (!m || typeof m !== 'object') return null;
  const candidates = [m.toNumber, m.to_number, m.to, m.destination, m.recipient, m.toPhone, m.phoneTo];
  for (const c of candidates) {
    const n = normalizePhoneDigits(c);
    if (n) return n;
  }
  return null;
}

/**
 * Resolve the reply's From number ONCE per webhook, or null when it
 * cannot be learned (caller then omits fromNumber → thread routing).
 * Order (Oct 27, 2026 dynamic-reply-number rule):
 *   (1) webhook toNumber, when parseEvent carries one;
 *   (2) the triggering inbound's destination — the history message
 *       matching evt.messageId when that id is real and found (body
 *       used to disambiguate non-unique ids), else the LATEST inbound
 *       (mandatory fallback: messageId is proven sometimes the literal
 *       string "null" or non-unique);
 *   (3) null.
 * A candidate equal to the seller's/contact phone number is REJECTED
 * (wrong side of the message) and derivation falls through to the next
 * source. Never defaults to any market number, never silences over an
 * unlearned number — the reply still goes out on the thread's number.
 */
function resolveReplyFromNumber(evt, history, contact) {
  const seller = normalizePhoneDigits(
    contact && (contact.phone || contact.phoneNumber || contact.mobile || contact.phone_number)
  );
  const usable = (n) => n && n !== seller;

  const hook = normalizePhoneDigits(evt.toNumber);
  if (usable(hook)) return hook;

  const inbounds = (history || []).filter((m) => m.direction === 'inbound');
  const hasRealId =
    evt.messageId && !['null', 'undefined'].includes(String(evt.messageId).trim().toLowerCase());
  let target = null;
  if (hasRealId) {
    const matches = inbounds.filter((m) => String(m.id) === String(evt.messageId));
    if (matches.length) {
      const body = (evt.body || '').trim();
      const bodyMatches = body ? matches.filter((m) => String(m.body || '').trim() === body) : [];
      const pool = bodyMatches.length ? bodyMatches : matches;
      target = pool[pool.length - 1];
    }
  }
  if (!target && inbounds.length) target = inbounds[inbounds.length - 1];
  if (target) {
    const dest = messageDestination(target);
    if (usable(dest)) return dest;
    // Rejected or unusable target (e.g. mislabeled seller number): try
    // the latest inbound when it is a different message, then give up.
    const latest = inbounds[inbounds.length - 1];
    if (latest && latest !== target) {
      const dest2 = messageDestination(latest);
      if (usable(dest2)) return dest2;
    }
  }
  return null;
}

function createHandler(deps) {
  const { config, hl, llm } = deps;
  const logger = deps.logger || console;
  const now = deps.now || (() => new Date());
  const dedupe = deps.dedupe || createDedupe();
  const log = (...a) => logger.log('[custom-bot]', ...a);

  // ── Conversation AI guardrail toggles (Nov 27, 2026) ────────────────
  // The stored config's guardrails gate the seal/silence rules below.
  // The runner (cc-bot-runner.js) copies botConfig.guardrails onto
  // config.guardrails on EVERY invocation and clears it when the store
  // can't be read, so a warm container can never carry a stale OFF
  // across a failed config load. Fail-closed: a rule is skipped ONLY
  // when its toggle is explicitly `false` — true, absent, or an
  // unreadable config all mean ON, the long-standing doctrine.
  // A bypass is recorded twice: a log line here, and the ids in the
  // response body (guardrailsBypassed), which cc-bot-hook writes onto
  // the thread's botLog entry — a disabled rule stays visible.
  // `bypassed` is per-invocation: reset at the top of handle().
  let bypassed = [];
  function guardOn(id) {
    const g = config && config.guardrails;
    return !(g && typeof g === 'object' && g[id] === false);
  }
  function guardOpts() {
    return {
      optout: guardOn('optout'),
      listed: guardOn('listed'),
      bigAsk: guardOn('big-ask'),
      overMao: guardOn('over-mao'),
    };
  }
  function logGuardrailBypassed(id, contactId, note) {
    if (!bypassed.includes(id)) bypassed.push(id);
    log(`guardrail-bypassed ${id} for ${contactId} — toggle OFF, rule skipped${note ? ' (' + note + ')' : ''}`);
  }

  function respond(statusCode, outcome, extra = {}) {
    const body = { outcome, ...extra };
    if (bypassed.length) body.guardrailsBypassed = [...bypassed];
    return {
      statusCode,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    };
  }

  async function applySilenceWithDnd(contactId, category) {
    // Guard actions are best-effort: even if a write fails we NEVER reply.
    try {
      await hl.setDnd(contactId);
    } catch (e) {
      log(`GUARD-ACTION-FAILED setDnd ${contactId}: ${e.message}`);
    }
    try {
      await hl.addTags(contactId, ['dnc']);
    } catch (e) {
      log(`GUARD-ACTION-FAILED addTags ${contactId}: ${e.message}`);
    }
    return respond(200, 'silenced-guard', { category });
  }

  // Dec 12, 2026 (Troy, 12:19 PM ET): deceased report = ONE condolence,
  // then seal forever. Exactly once — a condolence already in history
  // is never re-sent; the seal lands even when the send fails. The
  // adapter (cc-bot-hook) owns this on the live CC path and seals
  // before the bot runs; this covers the direct/HL path and any
  // adapter miss. No sales language, no house mention.
  async function applyDeceasedCondolence(contactId, ctx) {
    const { conversationId, history, fromNumber, replyTo } = ctx || {};
    if (!condolenceAlreadySent(history)) {
      try {
        await hl.sendSms({ contactId, conversationId, message: CONDOLENCE_TEXT, fromNumber, replyTo });
        log(`condolence sent for ${contactId} — sealing`);
      } catch (e) {
        log(`GUARD-ACTION-FAILED condolence sendSms ${contactId}: ${e.message} — sealing anyway`);
      }
    } else {
      log(`condolence already in history for ${contactId} — no second send, sealing`);
    }
    return applySilenceWithDnd(contactId, 'deceased');
  }

  // Nov 9, 2026, Charday Cooke round 2 — hand the lead to Troy and stay
  // silent. The `appointment-reply` tag is the system's existing
  // bot-silence + Troy-owns-the-thread signal: the notifier surfaces new
  // inbound from tagged contacts to Troy in the main chat, and the
  // watchdog skips tagged contacts. No new channel — same tag, widened
  // meaning (see DECISIONS.md). Used when the bot cannot book what the
  // seller asked for (no slots in their window) and when a frustrated
  // "wrong number" must not seal a live negotiation. NO DND, NO dnc.
  async function flagForTroy(contactId, reason, windowLabel) {
    try {
      await hl.addTags(contactId, ['appointment-reply']);
    } catch (e) {
      log(`GUARD-ACTION-FAILED addTags appointment-reply ${contactId}: ${e.message}`);
    }
    log(`handoff-to-troy ${contactId}: ${reason}${windowLabel ? ` window=${windowLabel}` : ''}`);
    return respond(200, 'silence-handoff', { category: reason });
  }

  async function generate(system, messages) {
    const raw = await llm.generate({ system, messages });
    return parseModelOutput(raw);
  }

  // Nov 14, 2026, Douglas Pope: true when a referral inbound in the
  // history was already followed by an outbound — the referral was
  // already answered (rightly or wrongly), so a repeat of it gets
  // silence + the Troy flag, never a second acknowledgment and never
  // a fresh times offer. A referral sitting as the LAST history entry
  // (the live webhook already carrying the current inbound) has no
  // outbound after it and does not count as answered.
  function referralAlreadyAnswered(history) {
    const msgs = Array.isArray(history) ? history : [];
    for (let i = 0; i < msgs.length - 1; i++) {
      const m = msgs[i];
      if (!m || m.direction !== 'inbound' || !m.body) continue;
      if (!detectOwnerReferral(m.body)) continue;
      for (let j = i + 1; j < msgs.length; j++) {
        if (msgs[j] && msgs[j].direction === 'outbound') return true;
      }
    }
    return false;
  }

  async function handle(event) {
    bypassed = [];
    if (!config.botEnabled) return respond(200, 'disabled');

    // 0 — shared-secret verification (header preferred, query fallback)
    const headers = event.headers || {};
    const provided =
      headers['x-bot-secret'] || headers['X-Bot-Secret'] || (event.queryStringParameters || {}).secret || '';
    if (!config.webhookSecret || provided !== config.webhookSecret) {
      return respond(401, 'unauthorized');
    }

    let payload;
    try {
      payload = JSON.parse(event.body || '{}');
    } catch {
      return respond(400, 'bad-json');
    }

    // 1 — parse + basic shape gates
    const evt = parseEvent(payload);
    if (!evt) return respond(400, 'unrecognized-payload');
    if (!evt.isInbound || !evt.isSms) return respond(200, 'ignored-not-inbound-sms');
    // Per-inbound identity for the send-once lock (Dec 5, 2026 —
    // David re-diagnosis): the webhook path carries the id top-level
    // (messageId); the hook/sweep/diag path carries it under
    // inbound.messageId (see parseEvent — deliberately NOT promoted
    // into messageId, so the in-memory dedupe never swallows a
    // sweep/diag retry of a failed run). Either channel gives the
    // lock the id it keys on; neither is ever null on a real run.
    const inboundId = evt.messageId || evt.inboundMessageId || null;
    // Dedupe key includes the body: HighLevel's {{message.id}} is NOT unique
    // per message in this trigger (proven Oct 24: two distinct seller texts
    // arrived with the same messageId, and the second was swallowed as a
    // "duplicate"). A genuine double-fire carries the identical body, so it
    // is still deduped; a distinct follow-up is not.
    // Degraded id (HL's literal "null"/"undefined" string, proven Oct 24
    // 4:21 PM: the "8" double-fire carried messageId "null"): the key
    // degrades to contact+body, so a genuine re-send of the same words
    // would be swallowed for the full 10 minutes. Short TTL (60s) for
    // degraded keys: HL double-fires land seconds apart (proven 19s),
    // genuine re-sends do not.
    const hasRealId = evt.messageId && evt.messageId !== 'null' && evt.messageId !== 'undefined';
    const dedupeKey = evt.messageId ? `${evt.contactId}|${evt.messageId}|${evt.body.trim()}` : null;
    if (dedupe.checkAndMark(dedupeKey, hasRealId ? undefined : 60 * 1000)) {
      log(`duplicate webhook ignored: messageId=${evt.messageId} body=${JSON.stringify(evt.body.trim().slice(0, 80))}`);
      return respond(200, 'duplicate');
    }

    // 3 — load contact (fail closed)
    let contact;
    try {
      contact = await hl.getContact(evt.contactId);
    } catch (e) {
      log(`contact load failed ${evt.contactId}: ${e.message}`);
      return respond(200, 'error-contact-load');
    }
    if (!contact) return respond(200, 'error-contact-load');

    // 4 — DND: never send, never generate
    if (contactIsDnd(contact)) return respond(200, 'dnd');

    // 5 — landline flag: never text a flagged landline
    if (contactIsLandline(contact, config.phoneTypeFieldId)) {
      return respond(200, 'landline');
    }

    // Resolve conversation + inbound text (fetch from API if the webhook
    // didn't carry the body, e.g. a minimal custom payload).
    let conversationId = evt.conversationId;
    let history = [];
    try {
      if (!conversationId) conversationId = await hl.findConversationId(evt.contactId);
      if (conversationId) history = await hl.getMessages(conversationId, 100);
    } catch (e) {
      log(`history load failed: ${e.message}`);
    }
    let inboundText = evt.body.trim();
    if (!inboundText) {
      const lastInbound = [...history].reverse().find((m) => m.direction === 'inbound');
      inboundText = lastInbound ? String(lastInbound.body || '').trim() : '';
    }
    if (!inboundText) {
      // Image-only / empty inbound: zero output (KB junk rule), no DND.
      return respond(200, 'ignored-no-body');
    }

    // Reply From number (Oct 27, 2026 dynamic rule): resolved once from
    // the triggering inbound's destination; null → thread routing (the
    // reply still goes out, on the thread's number). Logged as
    // derived|thread only — never the digits themselves.
    const replyFromNumber = resolveReplyFromNumber(evt, history, contact);
    log(`reply-from for ${evt.contactId}: ${replyFromNumber ? 'derived' : 'thread'}`);

    // 6.0 — APPOINTMENT-REPLY (Nov 7, 2026, Troy): a seller Troy already
    // had a previous appointment with gets NO bot reply at all — the bot
    // stays completely silent and Troy gets a notification instead (the
    // notifier reads the `appointment-reply` tag; it is built separately
    // from this deploy). Runs BEFORE every guard seal and before the LLM,
    // 24/7, so a bare "No" answering the bot's own yes/no question
    // (Gatlin, Nov 7: "Do you still owe anything?" → "No" → wrongly
    // sealed as a rejection, DND + dnc) can never seal an appointment
    // contact. NO DND, NO dnc tag — Troy owns the thread.
    // One carve-out: a genuine opt-out ("STOP"/"Out"/"remove me") still
    // takes the normal guard path and is DND'd immediately — an opt-out
    // is a legal compliance signal, not a conversation to own. The
    // appointment verdict itself never DNDs anyone. When the optout
    // guardrail is OFF, an opt-out is NOT a carve-out any more: the
    // past-appointment silence applies instead (the guard step below
    // skips the seal the same way).
    // Fail-open like step 7.5: a calendar outage must not silence every
    // seller — a failed check is logged and treated as "no known past
    // appointment".
    // Dec 12, 2026 (Troy): a deceased report also carves out — it gets
    // the one condolence + seal at step 6, never appointment silence.
    if (!(guardOn('optout') && isOptOut(inboundText)) && !isDeceased(inboundText)) {
      let pastAppt = null;
      const apptCalendars = [config.calendarId, config.legacyCalendarId].filter(Boolean);
      for (const calId of apptCalendars) {
        try {
          const list = await hl.getPastAppointments(calId, contact, now().getTime());
          if (list && list.length) {
            pastAppt = list[0];
            break;
          }
        } catch (e) {
          log(`past appointment check failed (${calId}): ${e.message} — proceeding without it`);
        }
      }
      if (pastAppt) {
        log(`appointment-reply silence for ${evt.contactId}: past appointment ${pastAppt.id} — Troy handles`);
        const alreadyTagged = Array.isArray(contact.tags) && contact.tags.includes('appointment-reply');
        if (!alreadyTagged) {
          try {
            await hl.addTags(evt.contactId, ['appointment-reply']);
          } catch (e) {
            log(`GUARD-ACTION-FAILED addTags appointment-reply ${evt.contactId}: ${e.message}`);
          }
        }
        return respond(200, 'silence-appointment', { category: 'appointment-reply' });
      }
    }

    // 6.05 — CONTRACTOR/SERVICE DISQUALIFY (Dec 17, 2026, Patrick
    // Flaherty, Indianapolis): three trim-work quote/price/charge
    // asks, never a word about selling — Amber said not-a-contractor
    // twice, pushed "when ideally?", read his repair-visit "Yes,
    // Saturday morning, 9am" as a seller-call pick and booked it.
    // Contractor/repair/service-request intent anywhere in the
    // thread with NO explicit selling intent seals here: ONE polite
    // not-contractor close max (never a second/third), no times
    // offer, no booking, DND + dnc. "Meet at property / do not
    // call / bring materials" after a booking is the same signal —
    // flag Troy (appointment-reply) + seal, no further texts; the
    // bot never cancels (Troy does), so a wrong booking is flagged,
    // never silently cancelled or confirmed. A seller who ALSO
    // explicitly wants to sell stays live (selling intent wins).
    if (!contactIsBuyer(contact) && !isDeceased(inboundText)
      && !(isHardOptOut(inboundText) && !isInPersonServiceConfirmation(inboundText))
      && !hasExplicitSellingIntent(history, inboundText)
      && (threadHasContractorIntent(history, inboundText)
        || isInPersonServiceConfirmation(inboundText))) {
      const inPerson = isInPersonServiceConfirmation(inboundText);
      log(`guard: contractor-service from contact ${evt.contactId}${inPerson ? ' (in-person service confirmation)' : ''} — no selling intent, sealing`);
      try {
        await hl.addTags(evt.contactId, inPerson
          ? ['contractor-service', 'appointment-reply']
          : ['contractor-service']);
      } catch (e) {
        log(`GUARD-ACTION-FAILED addTags contractor-service ${evt.contactId}: ${e.message}`);
      }
      if (!inPerson && !contractorCloseAlreadySent(history)) {
        try {
          await hl.sendSms({ contactId: evt.contactId, conversationId, message: CONTRACTOR_CLOSE_TEXT, fromNumber: replyFromNumber, replyTo: inboundId });
          log(`contractor close sent for ${evt.contactId} — sealing`);
        } catch (e) {
          log(`GUARD-ACTION-FAILED contractor close sendSms ${evt.contactId}: ${e.message} — sealing anyway`);
        }
      }
      return applySilenceWithDnd(evt.contactId, 'contractor-service');
    }

    // 6 — guard classification (24/7, before hours gate). The thread
    // history rides along so the bare-"No" question-context exemption
    // (Nov 11, Gatlin gap) can see the last outbound question.
    // Guardrail toggles (Nov 27): classifyInbound skips the opt-out /
    // listed buckets whose toggle is OFF (see guards.js); a skipped
    // rule that WOULD have fired is logged + recorded as bypassed, so
    // a disabled rule is visible instead of silently absent.
    const opts = guardOpts();
    if (!opts.optout && isOptOut(inboundText)) logGuardrailBypassed('optout', evt.contactId, 'opt-out wording ignored');
    if (!opts.listed && isListed(inboundText)) logGuardrailBypassed('listed', evt.contactId, 'listing signal ignored');
    const verdict = classifyInbound(inboundText, history, opts);
    // Dec 11, 2026 (Christopher Suk): a 'silence' verdict (SMS
    // reaction / tapback) fell through here — only 'silence-dnd'
    // was handled — so a Like reaction drew a bot closing reply.
    // Reactions are never answered and never DND'd.
    if (verdict.verdict === 'silence') {
      log(`guard: ${verdict.category} from contact ${evt.contactId} — no reply, no DND`);
      return respond(200, 'silence', { category: verdict.category });
    }
    if (verdict.verdict === 'silence-dnd') {
      // Nov 9, Charday Cooke round 2: a bare "wrong number" in a LIVE
      // negotiation is frustration at the bot's own bad offers, not a
      // wrong-person declaration — sealing it (DND + dnc) runs the seller
      // off. Flag Troy and stay silent instead. Clear wrong-person
      // declarations and first-reply "wrong number" (no prior
      // engagement) still seal below.
      if (verdict.category === 'wrong-number-or-not-owner'
        && isBareWrongNumber(inboundText)
        && threadShowsNegotiation(history)) {
        log(`guard: bare wrong-number in live negotiation for ${evt.contactId} — flagging Troy, no seal`);
        return flagForTroy(evt.contactId, 'wrong-number-live-negotiation');
      }
      log(`guard: ${verdict.category} from contact ${evt.contactId}`);
      if (verdict.category === 'deceased') {
        return applyDeceasedCondolence(evt.contactId, {
          conversationId, history, fromNumber: replyFromNumber, replyTo: inboundId,
        });
      }
      return applySilenceWithDnd(evt.contactId, verdict.category);
    }

    // 6.1 — burst scan (Nov 6, 2026, Jessica Landis): the seller's earlier
    // message in this unanswered burst may carry the seal signal — a
    // Zillow link, a "sold", an opt-out — while the webhook carried only
    // the follow-up ("That good for you?"). Check the whole burst, not
    // just the triggering text. Messages before the last outbound are
    // already handled and never re-trigger (see inboundBurst).
    for (const body of inboundBurst(history)) {
      if (normalize(body) === normalize(inboundText)) continue;
      if (!opts.optout && isOptOut(body)) logGuardrailBypassed('optout', evt.contactId, 'opt-out wording ignored (burst)');
      if (!opts.listed && isListed(body)) logGuardrailBypassed('listed', evt.contactId, 'listing signal ignored (burst)');
      const burstVerdict = classifyInbound(body, history, opts);
      if (burstVerdict.verdict === 'silence-dnd') {
        // Same narrowing as step 6: a bare "wrong number" inside a live
        // negotiation is frustration, not a wrong-person declaration.
        if (burstVerdict.category === 'wrong-number-or-not-owner'
          && isBareWrongNumber(body)
          && threadShowsNegotiation(history)) {
          log(`guard (burst): bare wrong-number in live negotiation for ${evt.contactId} — flagging Troy, no seal`);
          return flagForTroy(evt.contactId, 'wrong-number-live-negotiation');
        }
        log(`guard (burst): ${burstVerdict.category} from contact ${evt.contactId}`);
        if (burstVerdict.category === 'deceased') {
          return applyDeceasedCondolence(evt.contactId, {
            conversationId, history, fromNumber: replyFromNumber, replyTo: inboundId,
          });
        }
        return applySilenceWithDnd(evt.contactId, burstVerdict.category);
      }
    }

    // 6.12 — established listed seal (Dec 10, 2026, WILLIAMSMAR RE1
    // LLC, Indianapolis): "is on listing MLS" drew a polite close at
    // 11:19 AM and a SECOND closing at 11:20 AM with no seal visible.
    // A listed/MLS disclosure seals like sold (step 6); when an
    // earlier turn already disclosed it and the bot already answered,
    // any further inbound seals here — one polite close max, silence
    // after, never a second closing. Own-other-property and
    // no-longer-listed carve-outs live in establishedListedSeal.
    if (establishedListedSeal(history, inboundText)) {
      if (!opts.listed) {
        logGuardrailBypassed('listed', evt.contactId, 'established listed disclosure ignored');
      } else {
        log(`guard: listed-established from contact ${evt.contactId} — no second closing, DND`);
        return applySilenceWithDnd(evt.contactId, 'listed-established');
      }
    }

    // 6.15 — BUYER SILENCE (Nov 20, 2026, Troy — the 30007 fix):
    // Brightcasa LLC is a BUYER (tags: cash buyer, buyer - nc, 100-200k,
    // flipper, landlord) that was sitting in the Carolina seller flow.
    // The bot chatted with it as if it were a seller, improvised vague
    // pitches, and one reply was carrier-blocked (error 30007). A
    // contact carrying buyer tags is on the other side of the business:
    // the seller bot sends NOTHING — no reply, no pitch, no times.
    // No DND, no dnc: buying-side communication is a different lane and
    // is not this bot's call. Placement is deliberate: AFTER the guard
    // seals (steps 6/6.1), so a buyer texting STOP still gets DND'd
    // immediately — compliance beats lane discipline — and BEFORE every
    // sending path below (6.6 walkaway, 6.7 referral ack, booking,
    // priced offer, model), so no path can leak a seller text to a buyer.
    if (contactIsBuyer(contact)) {
      log(`buyer-silence for ${evt.contactId}: buyer-tagged contact in the seller flow — no reply`);
      return respond(200, 'buyer-silence', { category: 'buyer-contact' });
    }

    // 6.2 — established firm/absurd seal (Nov 11 late, 2026, Troy): once a
    // seller's firm or absurd position is ESTABLISHED — the firm-price or
    // absurd-price tag is on the contact, or the evidence sits in earlier
    // turns of this thread — any further message seals: NO reply, DND +
    // dnc, exactly like a guard seal. Troy: "after like one respond and
    // they still come back with some nonsense… just don't even respond
    // back. You know just DND."
    // Why this exists (Jada Aderiye, Nov 11): the $470,000 ask and the
    // "not a penny less" landed in SEPARATE bursts with bot replies
    // between them, so steps 6.5/6.6 — which only see the current burst —
    // never fired, and after the (fixed) walkaway a follow-up like
    // "hello?" re-entered the normal reply flow because nothing re-checked
    // the tag. This step also makes the walkaway one-and-done: a second
    // firm burst seals here instead of drawing a second walkaway at 6.6.
    // Runs before 6.5/6.6 and before the hours gate, 24/7 like the other
    // seals. First detection is unchanged: 6.5/6.6 below still own the
    // turn where firm/absurd evidence first appears in one burst.
    {
      const contactTags = Array.isArray(contact.tags) ? contact.tags : [];
      let sealCategory = null;
      let sealSource = null;
      // Guardrail toggles (Nov 27): the absurd-price tag was written
      // when the absurd rule fired — it only still seals while at
      // least one absurd branch is ON. With big-ask AND over-mao both
      // OFF the tag is a record of a disabled rule, not a live seal
      // (logged as bypassed; a firm-price tag or history evidence can
      // still seal below — firm has no toggle).
      if (contactTags.includes('absurd-price') && !guardOn('big-ask') && !guardOn('over-mao')) {
        logGuardrailBypassed('big-ask', evt.contactId, 'absurd-price tag ignored');
        logGuardrailBypassed('over-mao', evt.contactId, 'absurd-price tag ignored');
      }
      if (contactTags.includes('absurd-price') && (guardOn('big-ask') || guardOn('over-mao'))) {
        sealCategory = 'absurd-price';
        sealSource = 'tag';
      } else if (contactTags.includes('firm-price')) {
        sealCategory = 'firm-price';
        sealSource = 'tag';
      } else {
        const bpSeal = getBallpark(contact, config, now().getTime());
        sealCategory = establishedPriceSeal(history, bpSeal ? bpSeal.mao : null, guardOpts());
        if (sealCategory) sealSource = 'history';
      }
      if (sealCategory) {
        log(`established ${sealCategory} seal for ${evt.contactId} (source=${sealSource}) — no reply, DND`);
        if (sealSource === 'history') {
          // Land the tag the burst guards would have written, so the
          // thread carries the same reporting marker (best-effort).
          try {
            await hl.addTags(evt.contactId, [sealCategory]);
          } catch (e) {
            log(`GUARD-ACTION-FAILED addTags ${sealCategory} ${evt.contactId}: ${e.message}`);
          }
        }
        return applySilenceWithDnd(evt.contactId, `${sealCategory}-established`);
      }
    }

    // 6.5 — absurd-price silence (Oct 30, 2026, Troy; absolute gate Nov 3):
    // a seller naming an ask above ABSURD_PRICE_MULTIPLE × the MAO on file
    // gets total silence — no reply, no walkaway message, no nurture. Tagged
    // `absurd-price` for reporting. Nov 3: an ask at/above ABSURD_PRICE_ABSOLUTE
    // ($500K) is absurd on its face — fires even with no MAO on file. Runs
    // 24/7 like the other guards: an absurd ask at 2 AM is still sealed
    // immediately, and the tag lands even outside the send window.
    // Burst (Nov 6, Jessica Landis): the absurd ask may sit in an earlier
    // message of this unanswered burst ("5 million" then "That good for
    // you?") — check the whole burst, not just the triggering text.
    {
      const bp65 = getBallpark(contact, config, now().getTime());
      const mao = bp65 ? bp65.mao : null;
      const burstBodies = [inboundText, ...inboundBurst(history)];
      // Guardrail toggles (Nov 27): each absurd branch is gated
      // separately (big-ask = $500K+ gate, over-mao = >2x-MAO gate).
      // A burst that would have sealed under a disabled toggle is
      // logged + recorded as bypassed instead of silencing.
      const wouldFire = burstBodies.some((t) => isAbsurdPrice(t, mao));
      const gatedFire = burstBodies.some((t) => isAbsurdPrice(t, mao, guardOpts()));
      if (wouldFire && !gatedFire) {
        if (burstBodies.some((t) => absurdPriceBranches(t, mao).absolute) && !guardOn('big-ask')) {
          logGuardrailBypassed('big-ask', evt.contactId, '$500K+ ask ignored');
        }
        if (burstBodies.some((t) => absurdPriceBranches(t, mao).relative) && !guardOn('over-mao')) {
          logGuardrailBypassed('over-mao', evt.contactId, 'over-2x-MAO ask ignored');
        }
      }
      if (gatedFire) {
        // Dec 18, 2026 (Wesley $550k / Healal $850k / Jordan $500k):
        // the $500K+ ask only got the absurd-price TAG — no DND, no
        // dnc — so the watchdog/watch-lib kept flagging the thread
        // unanswered/bot-silent forever (price alerts open 30+ min)
        // and the contact was never sealed. Seal now, same as every
        // other seal family: silence + DND + dnc (+ absurd-price tag
        // for reporting). No walkaway — absurd asks get no reply.
        log(`absurd-price silence for ${evt.contactId}: ask absurd (mao=${mao}) — sealing DND + dnc`);
        try {
          await hl.addTags(evt.contactId, ['absurd-price']);
        } catch (e) {
          log(`GUARD-ACTION-FAILED addTags absurd-price ${evt.contactId}: ${e.message}`);
        }
        try {
          await hl.setDnd(evt.contactId);
        } catch (e) {
          log(`GUARD-ACTION-FAILED setDnd absurd-price ${evt.contactId}: ${e.message}`);
        }
        try {
          await hl.addTags(evt.contactId, ['dnc']);
        } catch (e) {
          log(`GUARD-ACTION-FAILED addTags dnc absurd-price ${evt.contactId}: ${e.message}`);
        }
        return respond(200, 'absurd-price-silent', { category: 'absurd-price' });
      }
    }

    // 6.6 — firm-price walkaway (Nov 3, 2026, Troy): a seller naming a price
    // with firm / non-negotiable language ("nothing less", "firm", "final price")
    // gets ONE graceful exit message, then silence. Not absurd like $1M — the
    // price could be real — but they're not negotiating, so probing wastes time.
    // Message is the prompt's WALKAWAY TRAP line verbatim.
    // Burst (Nov 11, Troy: "$70K, not a penny less" kept getting probed):
    // the price and the firm language may sit in different messages of one
    // unanswered burst — check the whole burst for the combination, like the
    // absurd-price guard above. Runs before the hours gate and every booking
    // path below, so a firm-price seller can never be booked in this turn.
    {
      const burstBodies = [inboundText, ...inboundBurst(history)];
      if (isFirmPriceBurst(burstBodies)) {
        // Dec 12, 2026 Carolyn Doak $90K firm, NO comps/MAO on file:
        // walkaway claimed "too far apart" blind — violates standing
        // rule (guards.js) never claim too far apart with no MAO/LAO.
        // No numbers = neutral one walkaway, no distance claim.
        // Numbers on file and ask over MAO = too-far wording stands.
        const bpFirm = getBallpark(contact, config, now().getTime());
        const walkawayMsg = bpFirm
          ? "Totally understand — sounds like we're just too far apart right now. If things change, we're an easy call away."
          : "Totally understand — appreciate you letting me know. If things change, we're an easy call away.";
        // Dec 18, 2026 (Chad Roland): a conditional gate — "continue
        // only if there is a 300k offer, if not then no" — is firm
        // price AND an explicit contact gate. One walkaway, then seal
        // immediately (DND + dnc, silence after): no repairs question,
        // no booking, no times, no nurture tail. A plain firm price
        // keeps the long-standing tag-only behavior (seal lands on a
        // follow-up via 6.2). The seal lands even if the walkaway
        // send fails — the gate was stated either way.
        const conditionalGate = isConditionalFirmPriceBurst(burstBodies);
        log(`firm-price walkaway for ${evt.contactId}${conditionalGate ? ' (conditional gate — sealing DND + dnc)' : ''}`);
        try {
          await hl.addTags(evt.contactId, ['firm-price']);
        } catch (e) {
          log(`GUARD-ACTION-FAILED addTags firm-price ${evt.contactId}: ${e.message}`);
        }
        let walkawaySent = true;
        try {
          await hl.sendSms({ contactId: evt.contactId, conversationId: evt.conversationId, message: walkawayMsg, replyTo: inboundId });
        } catch (e) {
          walkawaySent = false;
          log(`GUARD-ACTION-FAILED sendSms firm-price ${evt.contactId}: ${e.message}`);
        }
        if (conditionalGate) {
          try {
            await hl.setDnd(evt.contactId);
          } catch (e) {
            log(`GUARD-ACTION-FAILED setDnd firm-price ${evt.contactId}: ${e.message}`);
          }
          try {
            await hl.addTags(evt.contactId, ['dnc']);
          } catch (e) {
            log(`GUARD-ACTION-FAILED addTags dnc firm-price ${evt.contactId}: ${e.message}`);
          }
        }
        return respond(200, walkawaySent ? 'firm-price-walkaway' : 'firm-price-walkaway-failed',
          conditionalGate ? { category: 'firm-price-conditional' } : undefined);
      }
    }

    // 6.7 — owner referral (Nov 14, 2026, Troy — Douglas Pope, KC): the
    // texter handed over the real decision-maker's number ("Call my ex
    // douglas Pope. He loves to wheel and deal and owns all of our
    // properties right now. 816-616-7825") and the bot ignored it and
    // repeated its booking-times offer word for word. That ends here:
    // a referral inbound (a third-party phone number + referral/owner
    // language, number ≠ the texter's own) NEVER gets times, never
    // gets qualified, never gets pitched. The bot acknowledges the
    // number ONCE, tags the thread for Troy (appointment-reply — he
    // owns it from here, and the notifier surfaces it), and stops.
    // No DND, no dnc: the texter may be a co-owner (Douglas's ex-wife
    // is) and did us a favor. A repeat referral after any outbound
    // answer gets silence + the flag, never a second ack. After hours
    // the flag still lands but nothing is sent, like every other path.
    // Burst-aware like 6.1/6.5: the number may sit in an earlier
    // message of this unanswered burst.
    {
      let referral = detectOwnerReferral(inboundText);
      if (!referral) {
        for (const body of inboundBurst(history)) {
          referral = detectOwnerReferral(body);
          if (referral) break;
        }
      }
      if (!referral) {
        // Split across the burst: "talk to my husband" in one text,
        // his number in the next — neither message alone carries both
        // halves, so the burst is also checked as one combined text.
        const combined = [inboundText, ...inboundBurst(history)].join('\n');
        referral = detectOwnerReferral(combined);
      }
      const contactDigits = normalizePhoneDigits(
        contact && (contact.phone || contact.phoneNumber || contact.mobile || contact.phone_number)
      );
      // Guardrail toggle (Nov 27): referral OFF means the referral
      // rule is skipped entirely — no ack, no flag, no tag. The
      // message falls through to the normal reply path, and the skip
      // is logged + recorded as bypassed.
      if (referral && referral.phone && referral.phone !== contactDigits && !guardOn('referral')) {
        logGuardrailBypassed('referral', evt.contactId, 'owner referral ignored');
        referral = null;
      }
      if (referral && referral.phone && referral.phone !== contactDigits) {
        if (referralAlreadyAnswered(history) || !withinHours(now(), config)) {
          log(`owner-referral for ${evt.contactId}: flagging Troy, no send (${referralAlreadyAnswered(history) ? 'already answered' : 'after-hours'})`);
          return flagForTroy(evt.contactId, 'owner-referral');
        }
        try {
          await hl.addTags(evt.contactId, ['appointment-reply']);
        } catch (e) {
          log(`GUARD-ACTION-FAILED addTags appointment-reply ${evt.contactId}: ${e.message}`);
        }
        const ackText = referral.name
          ? `Got it — thanks for that. I'll pass ${referral.name}'s number along to my partner so he can talk with him directly.`
          : "Got it — thanks for that. I'll pass that number along to my partner so he can talk with them directly.";
        try {
          await hl.sendSms({ contactId: evt.contactId, conversationId, message: ackText, fromNumber: replyFromNumber, replyTo: inboundId });
        } catch (e) {
          log(`send failed for ${evt.contactId}: ${e.message}`);
          return respond(200, 'send-failed');
        }
        log(`outcome=referral-acknowledged action=owner-referral booked=false moved=false cancelled=false`);
        return respond(200, 'referral-acknowledged', { category: 'owner-referral' });
      }
    }

    // 7 — hours gate (8 AM–9 PM ET, all contacts, no exceptions)
    if (!withinHours(now(), config)) return respond(200, 'after-hours');

    // 7.5 — existing bookings on the bot calendar AND the legacy calendar
    // (best-effort). Oct 28 lesson: checking only the bot calendar made
    // old-calendar bookings invisible after the Oct 27 repoint, so a
    // booked seller drew the deferral line instead of the no-reschedule
    // ack. Union both, deduped by appointment id; a failed calendar
    // still yields the other's results, never a silent "none".
    let existing = [];
    {
      const calendars = [config.calendarId, config.legacyCalendarId].filter(Boolean);
      const seen = new Set();
      for (const calId of calendars) {
        try {
          const list = await hl.getUpcomingAppointments(calId, evt.contactId, now().getTime());
          for (const appt of list) {
            if (appt && appt.id && !seen.has(appt.id)) {
              seen.add(appt.id);
              existing.push(appt);
            }
          }
        } catch (e) {
          log(`existing bookings load failed (${calId}): ${e.message} — proceeding with what loaded`);
        }
      }
    }

    // 7.6 — TOTAL SILENCE AFTER BOOKING (Nov 3, 2026, Troy): a seller with
    // an appointment on the calendar gets NO reply to anything. Troy
    // handles all communication after the booking. The guards above
    // (opt-out, hostile, etc.) still run — compliance is not "talking".
    // Guardrail toggle (Nov 27): booked OFF skips ONLY this silence —
    // the seller falls through to the normal reply path (the booking
    // itself is untouched: nothing here reschedules or cancels, and
    // the no-reschedule ack below still applies). The skip is logged +
    // recorded as bypassed.
    // FIX C (Nov 27, 2026): name the tripping appointment id(s) in
    // the log AND the response — a bare 'booked-silent' with no ids
    // is unactionable (Paula's cancelled Sat Nov 28 11 AM row tripped
    // this and nobody could tell which booking it was). The ids flow
    // through the runner into the thread botLog.
    if (existing.length) {
      const ids = existing.map((a) => a && a.id).filter(Boolean);
      if (!guardOn('booked')) {
        logGuardrailBypassed('booked', evt.contactId, `${existing.length} existing booking(s) [${ids.join(',')}] ignored`);
      } else {
        log(`booked-silent for ${evt.contactId}: ${existing.length} existing booking(s) [${ids.join(',')}] — Troy handles`);
        return respond(200, 'booked-silent', { appointmentIds: ids });
      }
    }

    // 7.6.5 — POST-CONFIRMATION ACK SILENCE (Dec 1, 2026, Michael
    // Wilson): the bot already confirmed the call ("my partner will
    // give you a quick call this afternoon") and the seller answers
    // with a bare acknowledgment ("okay"). The turn is closed —
    // silence, never a re-offer. Without this, the model path below
    // re-reads the still-unresolved pick ("9:30 could work") and
    // offers the same times again — the exact loop that ran Wilson
    // off at 1:53 PM. Runs after the guards and the booked-silence
    // rule (a booked seller is already silent there), and only on a
    // bare ack answering a CONFIRMATION — an ack answering an OFFER
    // ("Would today at 3:00...?") is an acceptance-shaped reply and
    // still reaches the model (the §12 idempotency guard stops any
    // identical re-offer there). No DND, no tag: the thread stays live.
    if (!existing.length && isAcknowledgment(inboundText) && lastOutboundConfirmedCall(history)) {
      log(`ack-after-confirmation silence for ${evt.contactId} — turn already closed`);
      return respond(200, 'ack-after-confirmation-silent');
    }

    // 7.7 — NO-PROPERTY GATE (Nov 20, 2026, Troy — the 30007 fix): the
    // bot sells ONE place — the property on the contact's file. When no
    // property is known (address1 empty, or only a PO Box, which is a
    // mailing address and not a property), there is nothing grounded
    // for the bot to talk about, and the Brightcasa lesson is what it
    // does instead: it improvises a generic "any house or land you
    // might own in <city>" pitch — the exact shape carrier content
    // filters block (error 30007). So: silence + flag for Troy (the
    // appointment-reply tag — he owns the thread, the notifier surfaces
    // it, the watchdog stays silent behind it). NO DND, NO dnc: the
    // contact may be a perfectly good lead whose property simply is
    // not on the record yet. Runs after the deterministic non-pitch
    // paths above (guard seals, firm walkaway, referral ack) and the
    // booked-silence rule, and before every pitch/booking/model path
    // below — including the priced offer, which is a pitch.
    const propertyAddress = contactPropertyAddress(contact);
    if (!propertyAddress) {
      log(`no-property-on-file for ${evt.contactId} — flagging Troy, no pitch`);
      return flagForTroy(evt.contactId, 'no-property-on-file');
    }

    // 8 — context: ballpark + live slots
    // Listing-verification gate (Nov 13, 2026): the MODEL path may only
    // see and state the ballpark when the contact's price is VERIFIED —
    // getVerifiedPrice (MAO/LAO + ARV on file AND the listing-verified
    // marker, §8.65's contract). Prices written with an unverified /
    // listed / unknown listing status yield ballpark=null here, so the
    // system prompt carries "Ballpark on file: NONE" and the §10 number
    // guard blocks any figure the model tries anyway — one fail-closed
    // rule on every path, deterministic or model. Without the marker the
    // seller gets the existing no-number behavior (strike flow /
    // deflection / Troy handoff), exactly as a contact with no prices.
    const ballpark = getVerifiedPrice(contact, config, now().getTime()) ? getBallpark(contact, config, now().getTime()) : null;

    // 8.0 — MAKE-ME-AN-OFFER early start (Dec 12, 2026, Troy): exact
    // "make me an offer" variants run Gemini comps + the listing
    // check AUTOMATICALLY. Started here — after every seal/silence/
    // booked path above (steps 6-7.6) and the no-property gate — so
    // Gemini runs in parallel with the slot fetches below instead of
    // stacking on top of them inside the 22s hook budget. Awaited at
    // step 8.65. No LOI already in the thread = no duplicate run.
    const cityStateZip = [String(contact.city || '').trim(),
      [String(contact.state || '').trim(), String(contact.postalCode || '').trim()].filter(Boolean).join(' ')]
      .filter(Boolean).join(', ');
    const fullPropertyAddress = [propertyAddress, cityStateZip].filter(Boolean).join(', ');
    let offerNumbersPromise = null;
    if (isMakeOfferAsk(inboundText) && !loiAlreadySent(history)
      && deps && deps.offerLoi && typeof deps.offerLoi.getOfferNumbers === 'function') {
      const lotHint = (Array.isArray(contact.tags) ? contact.tags : [])
        .some((t) => /^(vacant[- ]land|vacant[- ]lot)$/i.test(String(t).trim()));
      offerNumbersPromise = Promise.resolve()
        .then(() => deps.offerLoi.getOfferNumbers(fullPropertyAddress, { isLot: lotHint }))
        .catch((e) => { log(`make-offer comps failed: ${e.message}`); return null; });
    }
    let slots = [];
    try {
      slots = await getOfferSlots(hl, config, now());
    } catch (e) {
      // One retry: a transient HL failure must not cost the seller their
      // times — without slots the model is told to defer, and Troy's Nov 9
      // rule is that a booking conversation never ends in a deferral.
      log(`slots load failed, retrying once: ${e.message}`);
      try {
        slots = await getOfferSlots(hl, config, now());
      } catch (e2) {
        log(`slots load failed: ${e2.message}`);
      }
    }

    // Bookable window (Oct 24, 4:56 PM lesson): picks are verified
    // against EVERY free slot, not just the 4 on offer — the seller may
    // be answering an offer from an earlier message. Falls back to the
    // offer list if the fetch fails, so a failure degrades to the old
    // behavior instead of breaking booking.
    let bookable = slots;
    try {
      bookable = await getBookableSlots(hl, config, now());
      if (!bookable.length) bookable = slots;
    } catch (e) {
      log(`bookable slots load failed: ${e.message} — verifying against offer list`);
      bookable = slots;
    }

    // The seller's market timezone (Central ONLY for Kansas City) is
    // needed by the window-aware paths below (moved up from the window
    // block: the decline re-fetch and the window block both need it).
    const displayTz = displayTimeZoneFor(evt.toNumber, config);
    // Availability window recovered from the THREAD (Nov 9, Charday
    // Cooke round 2): the window lives in the message that stated it,
    // not just the current turn — a later pick ("5:30 is perfect") is
    // verified against it and fallbacks stay inside it. The current
    // message's own window wins; a new day-part word the parser cannot
    // resolve ("can we do afternoon?") does NOT inherit a stale window —
    // the seller may be changing it. Day/month/date (resolved below)
    // still beat the window.
    const currentWindow = resolveAvailabilityWindow(inboundText);
    const recoveredWindow = currentWindow
      || (/\b(mornings?|afternoons?|evenings?|nights?)\b/i.test(inboundText) ? null : resolveWindowFromHistory(history));

    // Decline of the offered day(s).
    let extraNote = '';
    // The ORIGINAL offer (before any decline re-fetch reassigns `slots`):
    // a seller countering with their own time books on the offered day,
    // and the counter-time branch below needs the day the offer was on.
    const offeredSlots = slots;
    const offerDay = offeredSlots.length ? (() => {
      const p = etDateParts(new Date(offeredSlots[0].startISO), config.timezone);
      return { date: new Date(Date.UTC(p.y, p.m - 1, p.d, 12)) };
    })() : null;
    // How many times the deterministic offer sites may render (Dec 4,
    // Troy): 4 for the first offer, 8 for a decline follow-up's longer
    // list. The model path has no cap — it lists every slot it is given.
    let offerMax = config.slotOfferCount || 4;
    const decline = detectDecline(inboundText, slots);
    // A TIME decline (the seller refused specific times, not a day) —
    // days stay offered, only the named times are refused.
    const isTimeDecline = decline.declined && (decline.times || []).length > 0;
    // NO-RESCHEDULE RULE (Oct 24, 6:12 PM, Troy): the bot ONLY books. A
    // decline from a BOOKED seller is acknowledged and the booking is
    // left exactly as it is — no new days, no move, no cancel. Changes
    // are Troy's to handle, not the bot's to improvise.
    if (existing.length && decline.declined) {
      try {
        await hl.sendSms({ contactId: evt.contactId, conversationId, message: noRescheduleAck(existing), fromNumber: replyFromNumber, replyTo: inboundId });
      } catch (e) {
        log(`send failed for ${evt.contactId}: ${e.message}`);
        return respond(200, 'send-failed');
      }
      log(`outcome=booking-unchanged action=decline-ack booked=false moved=false cancelled=false`);
      return respond(200, 'booking-unchanged');
    }
    if (decline.declined && decline.days.length) {
      // Unbooked seller declining an offered day: offer other days. This
      // is still booking, not rescheduling — nothing is on the calendar
      // yet. Never answer a decline with a deferral. Nov 9, Charday
      // Cooke round 2: the re-fetch stays INSIDE the seller's window —
      // an evenings-only seller declining Monday gets Tuesday evening,
      // never Tuesday morning.
      try {
        const nextSlots = recoveredWindow
          ? await getWindowSlots(hl, config, recoveredWindow, now(), { excludeDays: decline.days, timeZone: displayTz })
          : await getOfferSlots(hl, config, now(), { excludeDays: decline.days });
        if (nextSlots.length) slots = nextSlots;
      } catch (e) {
        log(`decline re-fetch failed: ${e.message} — keeping original slots`);
      }
      extraNote +=
        `The seller just said they can't make ${decline.days.join(' / ')} — do NOT offer ` +
        `${decline.days.join(' / ')} again. Offer the other times below instead. `;
    } else if (isTimeDecline) {
      // Dec 4, 2026 (Troy — time-decline): the seller refused specific
      // TIMES, not the day — offer MORE times across the day (the longer
      // list, 9/10/11/1/2/3/3:30/4:30), never the refused ones. The
      // window stays the constraint for a windowed seller.
      try {
        const nextSlots = recoveredWindow
          ? await getWindowSlots(hl, config, recoveredWindow, now(), { excludeDays: decline.days, excludeTimes: decline.times, more: true, timeZone: displayTz })
          : await getOfferSlots(hl, config, now(), { excludeDays: decline.days, excludeTimes: decline.times, more: true });
        if (nextSlots.length) { slots = nextSlots; offerMax = 8; }
      } catch (e) {
        log(`decline re-fetch failed: ${e.message} — keeping original slots`);
      }
      const refusedLabels = (decline.times || [])
        .map((iso) => formatSlot(iso, config.timezone, now()))
        .join(', ');
      extraNote +=
        `The seller just said they can't make ${refusedLabels || 'those times'} — do NOT offer those times again. ` +
        `Offer the MORE times below instead — all of them, across the day. `;
    }
    if (existing.length) {
      const labels = existing.map((a) => a.title || a.startTime).join('; ');
      const bookedDay = existing[0] && existing[0].startTime ? weekdayOf(existing[0].startTime) : '';
      extraNote +=
        `Existing booking on file: ${labels}. They are ALREADY booked — do NOT offer a new call or ` +
        `new times as if they have none (Oct 24, 3:58 PM lesson: the bot offered a fresh call to a ` +
        `seller who already had Monday booked). The bot does NOT reschedule: if they ask to change ` +
        `the time, acknowledge briefly and leave the booking exactly as it is. If the seller asks to ` +
        `cancel, acknowledge it for Troy to handle — you NEVER cancel bookings yourself. ` +
        (bookedDay
          ? `If they ask about price, point to their existing ${bookedDay} call for numbers — never offer to set up a call as if they have none. `
          : '');
    }

    // Day-targeted offers (Oct 24, 8:06 PM lesson): the seller naming a
    // day ("Friday") must see THAT day's times. The model only ever sees
    // the list it is given, so a Friday request answered with the next-4
    // Monday slots talked the seller back to Monday and deferred Friday
    // to Troy. Working days are Mon–Sat, and the named day may sit
    // beyond the 5-day windows (next Friday from a Saturday is 6 days
    // out), so the day's slots are fetched directly. Booked sellers skip
    // this entirely — they get acknowledgments, never fresh offers.
    let daySlots = [];
    const declinedSet = new Set((decline.days || []).map((d) => String(d).toLowerCase()));
    // SCHEDULING month only (Nov 14, 2026, Paula root cause; widened
    // Dec 2, 2026, Daryl Jarman): the raw resolveNamedMonth matched ANY
    // month name, so "trying to move in february" — a MOVE timeline, not
    // a scheduling request — fetched February's (synthetic) slots and
    // step 8.6's deterministic offer sent them as "...in February",
    // returning BEFORE the model path and its step-11.9 foreign-month
    // guard ever ran. Dec 2 proved the hole was wider than moves:
    // "I just had it appraised in April it appraised for 465k" became
    // "Thursday at 8:00 AM ... in April". resolveSchedulingMonth now
    // resolves a month ONLY when the seller directs the CALL to it
    // (hasSchedulingMonthIntent) — any other month mention (move,
    // appraisal, purchase, closing, lease) resolves to null and the
    // seller hears the real near-term times in Ashley's exact shape.
    const namedMonth = resolveSchedulingMonth(inboundText, now(), config.timezone);
    // Dec 1, 2026, Michael Wilson: the seller's stated day lives in an
    // EARLIER message ("Friday is my day off") — the current message
    // ("9:30 could work") names no day, so the old code fell back to the
    // generic today list and offered weekday times to a Friday-only
    // seller. Recover the day from the thread ONLY when the current
    // message carries a clock time (a pick attempt): a day-less,
    // time-less message ("Can we do afternoon?") must NOT inherit a
    // stale offered day — same no-stale-inheritance rule as the
    // availability window (Nov 9 Charday round 2). The current
    // message's own day still wins.
    const hasBareTime = /\b\d{1,2}:\d{2}\b/.test(inboundText)
      || /\b\d{1,2}\s*([ap])\.?m\.?\b/i.test(inboundText)
      || WORD_OCLOCK_RE.test(inboundText);
    const historyDay = !existing.length && hasBareTime ? resolveDayFromHistory(history, now(), config.timezone) : null;
    const namedDay = !existing.length ? (resolveNamedDay(inboundText, now(), config.timezone) || historyDay) : null;
    if (namedDay && !declinedSet.has(namedDay.weekday) && !namedMonth) {
      const dayLabel = namedDay.weekday[0].toUpperCase() + namedDay.weekday.slice(1);
      if (namedDay.weekday === 'sunday') {
        extraNote += `The seller asked about Sunday — we book Monday through Saturday only, so offer the next available times below instead. `;
      } else {
        let dayFetchOk = false;
        try {
          daySlots = await getDaySlots(hl, config, namedDay, now(), { excludeTimes: decline.times, more: isTimeDecline });
          dayFetchOk = true;
        } catch (e) {
          log(`day slots load failed: ${e.message}`);
        }
        // Far-out fallback (Oct 24, 8:35 PM lesson): the feed returns
        // nothing past ~5 days, so an empty feed for the named day is
        // checked against real events instead — never used to override
        // feed data, only when the feed has none.
        if (!daySlots.length) {
          try {
            daySlots = await getSyntheticDaySlots(hl, config, namedDay, now(), { excludeTimes: decline.times, more: isTimeDecline });
          } catch (e) {
            log(`synthetic day slots load failed: ${e.message}`);
          }
        }
        if (daySlots.length) {
          slots = daySlots;
          if (isTimeDecline) offerMax = 8;
          extraNote += `The seller asked about ${dayLabel} — offer ONLY these ${dayLabel} times below. Do NOT fall back to other days, and do NOT defer ${dayLabel} to Troy. `;
        } else if (dayFetchOk) {
          // Dec 1, 2026, Michael Wilson: zero slots on the seller's
          // stated day hands off to Troy — never offer other days (same
          // rule as a zero-slot availability window, Nov 9 Charday
          // round 2). A non-booking message in the same thread still
          // gets its answer, with no times at all. Booking talk here is
          // the current message naming the day, carrying a clock time,
          // or using booking words — a price question from a
          // Friday-thread seller is not booking talk.
          const dayBookingTalk = !!resolveNamedDay(inboundText, now(), config.timezone)
            || /\b\d{1,2}:\d{2}\b/.test(inboundText)
            || /\b\d{1,2}\s*([ap])\.?m\.?\b/i.test(inboundText)
            || WORD_OCLOCK_RE.test(inboundText)
            || /\b(call|talk|chat|set ?up|schedule|book|appointment|meet)\b/i.test(inboundText)
            || decline.declined;
          if (dayBookingTalk) {
            return flagForTroy(evt.contactId, 'no-slots-on-day', dayLabel);
          }
          slots = [];
          extraNote += `The seller asked about ${dayLabel}, but ${dayLabel} is fully booked — do NOT offer times outside ${dayLabel}. `;
        }
      }
    }

    // Month-targeted offers (Oct 24, 8:17 PM lesson): a seller out of
    // the country until December/January must still be bookable FOR
    // that month — the 5-day windows can never reach it. Same shape as
    // day-targeted: the model sees only that month's times, and a
    // month offer the model shows must be bookable (see verifyPool).
    let monthSlots = [];
    if (namedMonth && !existing.length && !daySlots.length) {
      let monthFetchOk = false;
      try {
        monthSlots = await getMonthSlots(hl, config, namedMonth, now());
        monthFetchOk = true;
      } catch (e) {
        log(`month slots load failed: ${e.message}`);
      }
      // Far-out fallback (same Oct 24, 8:35 PM lesson as the day block):
      // when the feed has no data for the month, verify against real
      // events instead of telling the seller the month is full.
      if (!monthSlots.length) {
        try {
          monthSlots = await getSyntheticMonthSlots(hl, config, namedMonth, now());
        } catch (e) {
          log(`synthetic month slots load failed: ${e.message}`);
        }
      }
      if (monthSlots.length) {
        slots = monthSlots;
        extraNote += `The seller asked about ${namedMonth.label} — offer ONLY these ${namedMonth.label} times below. Do NOT fall back to other months, and do NOT defer ${namedMonth.label} to Troy. `;
      } else if (monthFetchOk) {
        extraNote += `The seller asked about ${namedMonth.label}, but ${namedMonth.label} is fully booked — say so plainly and offer the next available times below instead. `;
      }
    }

    // Explicit calendar-date pick (Oct 24, 8:17 PM lesson): "December 15
    // at 9 am" IS the booking, same as a weekday pick — resolved to its
    // date and verified against that date's own slots, however far out.
    let dateDaySlots = [];
    let datePickSlot = null;
    const datePick = findDatePick(inboundText, now(), config.timezone);
    if (datePick) {
      try {
        // `all`: the pick verifies against the FULL day's feed, not the
        // spread offer — a "December 15 at 8:00 am" pick must match the
        // feed's 8:00 AM, and the synthetic-fallback gate below ("feed
        // returned NOTHING for the date") must see the real day list.
        dateDaySlots = await getDaySlots(hl, config, { date: new Date(Date.UTC(datePick.year, datePick.month, datePick.day, 12)) }, now(), { all: true });
        const matches = dateDaySlots.filter((s) => datePick.times.some((t) => s.label.includes(t)));
        if (matches.length === 1) datePickSlot = matches[0];
      } catch (e) {
        log(`date-pick slots load failed: ${e.message}`);
      }
      // Far-out fallback: only when the feed returned NOTHING for the
      // date (a feed that HAS the date but not the time means the time
      // is genuinely taken — never override that). Verifies the exact
      // requested time against real events.
      if (!datePickSlot && !dateDaySlots.length) {
        try {
          const synth = await verifySyntheticDatePick(hl, config, datePick, now());
          if (synth) {
            datePickSlot = synth;
            dateDaySlots = [synth];
          }
        } catch (e) {
          log(`synthetic date-pick load failed: ${e.message}`);
        }
      }
    }

    // Availability-window offers (Nov 9, 2026, Charday Cooke lesson): a
    // seller stating a window ("available after 5p only") must see times
    // INSIDE that window. The old path showed the generic daytime list
    // and the model deferred with "I'll let my partner know" instead of
    // offering evening times. Same offer shape as every other path (the
    // model composes the question from the slots list); only the slots
    // change. A named day/month/date is more specific than a window, so
    // the window only runs when none of those fired.
    // Round 2: the window is recovered from the THREAD, not just this
    // message (see recoveredWindow above) — a later pick ("5:30 is
    // perfect") is verified against the window pool, and fallbacks stay
    // inside it. (displayTz was computed above the decline block.)
    let windowSlots = [];
    const window = !existing.length && !daySlots.length && !monthSlots.length && !datePick
      ? recoveredWindow
      : null;
    // Booking talk: the seller is talking about WHEN to talk. A zero-slot
    // window only hands off on these — a price question from an
    // evenings-only seller still gets its ballpark answer (with no times
    // to offer, the model answers the question and stops there).
    const isBookingTalk = !!currentWindow || !!datePick || !!namedDay || !!namedMonth
      || /\b\d{1,2}:\d{2}\b/.test(inboundText)
      || /\b\d{1,2}\s*([ap])\.?m\.?\b/i.test(inboundText)
      || WORD_OCLOCK_RE.test(inboundText)
      || /\b(call|talk|chat|set ?up|schedule|book|appointment|meet)\b/i.test(inboundText)
      || decline.declined;
    if (window) {
      let windowFetchOk = false;
      try {
        windowSlots = await getWindowSlots(hl, config, window, now(), { excludeDays: decline.days, excludeTimes: decline.times, more: isTimeDecline, timeZone: displayTz });
        windowFetchOk = true;
      } catch (e) {
        log(`window slots load failed: ${e.message}`);
      }
      if (windowSlots.length) {
        slots = windowSlots;
        if (isTimeDecline) offerMax = 8;
        extraNote += `The seller is only available ${window.label} — offer ONLY these times below. Do NOT fall back to other times, and do NOT defer ${window.label} to Troy. `;
      } else if (windowFetchOk && isBookingTalk) {
        // Round 2: the window has NO bookable slots (the Seller Calls
        // calendar ends at 5 PM — no evening slots exist). Offering
        // other times runs the seller off; saying "that time isn't
        // open" and walking away does the same. Hand the lead to Troy
        // and stay silent — he owns the thread from here.
        return flagForTroy(evt.contactId, 'no-slots-in-window', window.label);
      } else {
        // No slots and either the fetch failed or this message is not
        // about booking (e.g. a price question): answer it, but never
        // offer times outside the seller's window while doing so — and
        // with no window slots to show, the model has no times to offer.
        slots = [];
        extraNote += `The seller is only available ${window.label} — do NOT offer times outside ${window.label}. `;
      }
    }

    // Dec 10, 2026 (Michael Larson Living Trust): a stated daypart
    // window ("tomorrow afternoon") must offer concrete times INSIDE
    // that window, on that day — never a stall, never morning times
    // for an afternoon seller. The named-day block above replaces
    // slots with the whole day's spread and skips the window block,
    // so re-filter here: in-window, spread, pinned to the stated day.
    // The draft guard at step 11.95 is the backstop when the model
    // still stalls with no times.
    const statedWindow = !existing.length ? resolveDaypartWindow(inboundText) : null;
    const statedDay = statedWindow ? resolveNamedDay(inboundText, now(), config.timezone) : null;
    const statedDateKey = statedDay
      ? (() => { const p = etDateParts(statedDay.date, displayTz); return `${p.y}-${p.m}-${p.d}`; })()
      : null;
    let statedWindowSlots = [];
    if (statedWindow) {
      const poolAll = [...new Map(
        [...slots, ...windowSlots, ...daySlots, ...bookable].map((s) => [s.startISO, s])
      ).values()];
      statedWindowSlots = spreadWindowSlots(poolAll, statedWindow, displayTz, {
        dateKey: statedDateKey,
        max: offerMax,
      });
      if (statedWindowSlots.length) {
        slots = statedWindowSlots;
        extraNote += `The seller stated a window (${statedWindow.label}${statedDay ? ` on ${statedDay.weekday}` : ''}) — offer ONLY these in-window times below, concretely, in Ashley's format. Never stall, never ask open-ended when works, never offer times outside the window. `;
      } else {
        extraNote += `The seller stated a window (${statedWindow.label}) with no open times inside it — do NOT offer times outside the window. `;
      }
    }

    // Dec 4, 2026 (Troy): refused times NEVER appear in the offer again
    // — a backstop for any path that did not re-fetch (a failed fetch
    // leaves the original offer in `slots`). The verification pools
    // (bookable / pickPool) are NOT filtered: a pick is verified against
    // real free slots, and a seller changing their mind is their choice.
    if (isTimeDecline && (decline.times || []).length) {
      const refusedSet = new Set(decline.times);
      slots = slots.filter((s) => !refusedSet.has(s.startISO));
    }

    // Market timezone (Oct 29, 2026, Troy): the seller sees times in their
    // market's local timezone — Central ONLY for Kansas City, Eastern for
    // the other four markets. Labels are re-rendered here; every ISO
    // underneath is an absolute instant, so the calendar booking lands on
    // the correct moment automatically. (displayTz was computed above the
    // window block; the window hours themselves were evaluated in it.)
    const tzName = tzShortName(displayTz);
    // Nov 11: the injected clock rides along — relabeling against
    // wall-clock "now" made same-day labels go stale the next day and
    // broke pick/claim matching in tests (Nov 2/9 slots stopped reading
    // as "Today"). In production now() IS real time, so behavior is
    // unchanged there.
    const relabelNow = now();
    slots = relabelSlots(slots, displayTz, relabelNow);
    bookable = relabelSlots(bookable, displayTz, relabelNow);
    daySlots = relabelSlots(daySlots, displayTz, relabelNow);
    monthSlots = relabelSlots(monthSlots, displayTz, relabelNow);
    dateDaySlots = relabelSlots(dateDaySlots, displayTz, relabelNow);
    windowSlots = relabelSlots(windowSlots, displayTz, relabelNow);
    statedWindowSlots = relabelSlots(statedWindowSlots, displayTz, relabelNow);

    // 8.5 — inbound pick (Oct 24, 5:19 PM lesson): the seller naming a
    // real time outright IS the booking. The model only ever sees the 4
    // current offer slots, so it talked a Tuesday pick back to Monday
    // instead of booking it. This bypasses model judgment entirely: an
    // explicit pick matching a bookable slot books it and confirms from
    // the booking. Anything ambiguous (or a declined day) falls through
    // to the model. Runs after the hours gate and quiet check above, so
    // those protections still apply.
    // The pick pool is the bookable window PLUS the named day's, month's,
    // and explicit date's slots (deduped): a Friday pick from a Saturday
    // or a December pick verifies against its own day's slots even
    // though both sit outside the 5-day window. An explicit date pick
    // wins over a weekday pick — it names the exact day.
    // Nov 9, Charday Cooke round 2: same window constraint as verifyPool
    // — an evenings-only seller naming "Monday at 9:00 AM" must not book
    // a daytime slot from the generic bookable list.
    const pickPool = window
      ? [...new Map([...windowSlots, ...daySlots, ...monthSlots, ...dateDaySlots].map((s) => [s.startISO, s])).values()]
      : [...new Map([...bookable, ...daySlots, ...monthSlots, ...dateDaySlots, ...windowSlots].map((s) => [s.startISO, s])).values()];
    // Dec 10, 2026 (GUTIERREZ HOLDINGS LLC): a bare time pick matches
    // the OFFERED slot carrying that time — day + time exactly as
    // offered, never recombined (today 2:30 offered + Friday 4:30
    // offered + bare "2:30" = today 2:30, NEVER Friday 2:30). This
    // runs before every bare-time / in-schedule branch below, and
    // when it matches (or is ambiguous) those branches are skipped:
    // they verify against whole-day pools, which is exactly how the
    // recombination happened.
    const offeredPick = (!decline.declined && !datePick && !existing.length)
      ? matchOfferedPick(
        inboundText,
        history,
        [...new Map([...pickPool, ...bookable, ...slots].map((s) => [s.startISO, s])).values()],
        now(),
        displayTz
      )
      : null;
    let pickSlot = datePickSlot
      || (offeredPick && offeredPick.status === 'matched' ? offeredPick.slot : null)
      || (!offeredPick ? findInboundPickSlot(inboundText, pickPool, {
        declinedDays: decline.days || [],
        now: now(),
        timeZone: config.timezone,
      }) : null);
    // Dec 1, 2026, Michael Wilson: a bare time ("9:30 could work")
    // names no weekday, so the pick parser above returns null — but the
    // seller is answering the stated day's offer (Friday, recovered
    // from the thread above). Match the bare time against that day's
    // own slots (or the window's, when a window is active); a unique
    // match books it, an ambiguous one falls through to the model.
    // NEVER on a decline: "3:00 doesn't work for me" names the time
    // being REFUSED, and the bare-time branch booked it live in the
    // first Wilson battery run. A decline — even one naming a time —
    // falls through to the model, which has the decline context.
    if (!pickSlot && !offeredPick && !decline.declined && daySlots.length) {
      pickSlot = findBareTimePickSlot(inboundText, daySlots);
    }
    if (!pickSlot && !offeredPick && !decline.declined && windowSlots.length) {
      pickSlot = findBareTimePickSlot(inboundText, windowSlots);
    }
    // Same-day offers: the generic offer list is the pick pool — a bare
    // time matching exactly one offered slot is a pick, not a question.
    // Dec 4, 2026 (Troy, spread rule): NOT on an explicit date pick —
    // "December 15 at 9:00 am" names a DATE, and the date path above
    // already decided it (booked, or conflict → model). The spread
    // offer often holds exactly one slot at that time, so the bare-time
    // match would hijack the date pick and book the WRONG day (the old
    // 4-slot offer masked this by matching the time on two days and
    // returning null as ambiguous). An ordinal date ("the 15th") the
    // date parser does not resolve is the same hijack — skip it too.
    // The model still sees the date + the slots, so nothing is lost.
    if (!pickSlot && !offeredPick && !decline.declined && !datePick && !/\b\d{1,2}(?:st|nd|rd|th)\b/i.test(inboundText) && slots.length) {
      pickSlot = findBareTimePickSlot(inboundText, slots);
    }
    // Dec 1, 2026, Troy (hard lock) — BOT BOOKS IN-SCHEDULE TIMES: a
    // seller-named time inside the work schedule is NEVER rejected
    // because it matched no slot list. Friday 9:30 AM was inside work
    // hours and the bot said "that time isn't open" — that cost the
    // seller. Construct the slot from the resolved day + time and let
    // the calendar create decide; only a real create failure falls
    // through to the model. Skipped on a declined day (the day block
    // already refused it), on a decline (same rule as the bare-time
    // branches above), and on explicit date picks (a feed that HAS
    // the date but not the time means the time is genuinely taken).
    if (!pickSlot && !offeredPick && !decline.declined && namedDay && !datePick && !declinedSet.has(namedDay.weekday)) {
      pickSlot = buildInSchedulePickSlot(inboundText, namedDay, now(), displayTz, config.slotDaysAhead || 5, config.timezone);
    }
    // Dec 4, 2026 (Troy — SELLER NAMES A TIME → BOOK IT): a seller
    // answering the offer with their own time ("I can't make nine
    // o'clock. How about eleven o'clock?") BOOKS that time. The pick
    // branches above are all gated on !decline.declined, which is why
    // a decline+proposal fell through to the model — this branch runs
    // ONLY on a decline. The counter day is the named day when one
    // was resolved, else the day of the first ORIGINAL offered slot.
    // A proposed time with no free slot at that exact start is a
    // genuine calendar conflict — the ONLY refusal Troy allows — so it
    // is NOT booked; counterTaken (below) tells the model to offer the
    // remaining times instead. Existing bookings are untouched here:
    // the pick block below acks a booked seller and never moves them.
    let counterTaken = [];
    if (!pickSlot && decline.declined && !existing.length) {
      const counterDay = namedDay || offerDay;
      const counter = findCounterTimeSlot(inboundText, counterDay, pickPool, now(), config.timezone);
      if (counter) {
        pickSlot = counter;
      } else {
        counterTaken = parseCounterTimes(inboundText).proposed;
      }
    }
    // Dec 10, 2026 (GUTIERREZ HOLDINGS LLC): the offered-pick outcomes
    // that must never reach the model or a recombination branch.
    // Ambiguous (same time offered on two days) = ask which day.
    // Matched but no longer free = offer the remaining OFFERED times.
    if (offeredPick && offeredPick.status === 'ambiguous') {
      const labels = offeredPick.pairs.map((p) => p.label);
      const listed = labels.length > 1
        ? `${labels.slice(0, -1).join(', ')}, or ${labels[labels.length - 1]}`
        : labels[0];
      const clarifyText = `Just to make sure I lock the right one — did you mean ${listed}?`;
      try {
        await hl.sendSms({ contactId: evt.contactId, conversationId, message: clarifyText, fromNumber: replyFromNumber, replyTo: inboundId });
      } catch (e) {
        log(`send failed for ${evt.contactId}: ${e.message}`);
        return respond(200, 'send-failed');
      }
      log(`outcome=pick-clarification action=offered-pick booked=false moved=false cancelled=false`);
      return respond(200, 'pick-clarification');
    }
    if (offeredPick && offeredPick.status === 'matched' && !offeredPick.slot) {
      const remaining = offeredPick.offered
        .filter((o) => o.slot && o.pair !== offeredPick.pair)
        .map((o) => o.slot);
      const takenText = offerOrHandoff(
        remaining.length ? remaining : slots,
        'That time just got taken.',
        offerMax
      );
      try {
        await hl.sendSms({ contactId: evt.contactId, conversationId, message: takenText, fromNumber: replyFromNumber, replyTo: inboundId });
      } catch (e) {
        log(`send failed for ${evt.contactId}: ${e.message}`);
        return respond(200, 'send-failed');
      }
      log(`outcome=pick-conflict-reoffer action=offered-pick booked=false moved=false cancelled=false`);
      return respond(200, 'pick-conflict-reoffer');
    }
    // Dec 12, 2026 (Marcus Ricks recurrence, 4:00 PM ET): "Call me"
    // drew an offer of Monday 8/10/1 Central and, same minute, a
    // confirmation for Monday 10:00 AM Central with no seller pick.
    // The sellerChoseSlot gate (7774b07) covered only the MODEL book
    // action + prose claim — the deterministic pick path below was
    // never gated, and it also lacked the per-inbound send-once
    // check the model path runs at step 12. Defense in depth, every
    // booking path, no exceptions:
    //  (1) a reply to THIS inbound already went out (the offer) —
    //      a second evaluation of the same inbound never books or
    //      confirms on top of it;
    //  (2) a deterministic pickSlot the seller's own words did not
    //      choose is not a pick — permission to call ("call me",
    //      "you can call") is never a time. Legit picks all pass:
    //      named time matching the slot, bare shorthand, position
    //      pick, which-day answer, yes to a single offered time.
    if (pickSlot && inboundId && replyAlreadySentForInbound(inboundId, history)) {
      log(`duplicate-reply-inbound suppressed for ${evt.contactId} — pick path, a reply to this inbound already sent, no booking on top of it`);
      return flagForTroy(evt.contactId, 'duplicate-reply-suppressed');
    }
    if (pickSlot && !sellerChoseSlot(inboundText, history, pickSlot, now(), displayTz)) {
      log(`deterministic pick blocked for ${evt.contactId}: seller did not choose ${pickSlot.label} (inbound ${JSON.stringify(inboundText.slice(0, 60))}) — offering times instead, seller-pick-gate v2`);
      pickSlot = null;
    }
    // Dec 17, 2026 (Patrick Flaherty): a chosen time is not selling
    // intent. Booking requires explicit confirmed selling intent in
    // the thread BEFORE any date/time can book — affirmative +
    // date/time alone never books, and a seller-supplied time only
    // books when selling intent is already confirmed. Blocked picks
    // fall through to the model (qualify/offer), never confirm.
    if (pickSlot && !hasExplicitSellingIntent(history, inboundText)) {
      log(`deterministic pick blocked for ${evt.contactId}: no explicit selling intent in thread for ${pickSlot.label} (inbound ${JSON.stringify(inboundText.slice(0, 60))}) — not booking, selling-intent gate`);
      pickSlot = null;
    }
    if (pickSlot) {
      // NO-RESCHEDULE RULE: a booked seller naming a new time is a move
      // request, not a booking — acknowledge and leave the calendar alone.
      if (existing.length) {
        try {
          await hl.sendSms({ contactId: evt.contactId, conversationId, message: noRescheduleAck(existing), fromNumber: replyFromNumber, replyTo: inboundId });
        } catch (e) {
          log(`send failed for ${evt.contactId}: ${e.message}`);
          return respond(200, 'send-failed');
        }
        log(`outcome=booking-unchanged action=pick-ack booked=false moved=false cancelled=false`);
        return respond(200, 'booking-unchanged');
      }
      let pickBooked = false;
      let pickError = null;
      // Dec 1, 2026 — booking-address permanent fix (Christiana
      // Alston): never book a contact with no property address — the
      // booking would confirm bare and comps could never run from it.
      // The 7.7 no-property gate above normally catches this first;
      // this is the last-chance guard at the booking site itself, so
      // no path can confirm a bare appointment. Blocked: fall through
      // to the model, which asks for the address instead.
      if (!contactPropertyAddress(contact)) {
        log(`inbound-pick booking blocked for ${evt.contactId}: no property address on the contact — asking for the address instead of confirming bare`);
      } else {
        for (let attempt = 0; attempt < 2 && !pickBooked; attempt++) {
          try {
            await hl.createAppointment({
              contactId: evt.contactId,
              startISO: pickSlot.startISO,
              endISO: pickSlot.endISO,
              title: `Seller call — ${contact.firstName || contact.name || 'seller'} — ${pickSlot.label}`,
              ignoreDateRange: pickSlot.synthetic === true,
            });
            pickBooked = true;
            pickError = null;
          } catch (e) {
            pickError = e;
            log(`inbound-pick booking failed for ${evt.contactId} (attempt ${attempt + 1}): ${e.message}`);
            if (isSlotTakenError(e)) break; // genuine conflict — retry cannot help
          }
        }
      }
      if (pickBooked) {
        // 8.5.1 — pipeline auto-move (Oct 30, 2026, Troy): the booking
        // succeeded, so the deal drops itself into the Lead pipeline at
        // "Appointment Set" — no hand-dragging. Fail-safe: the booking
        // already happened; an opportunity failure is logged here and
        // never breaks the booking or the confirmation text below.
        try {
          const pipeResult = await ensureLeadOpportunity(hl, config, {
            contactId: evt.contactId,
            contact,
            slotLabel: pickSlot.label,
          });
          log(`pipeline auto-move for ${evt.contactId}: ${JSON.stringify(pipeResult)}`);
        } catch (e) {
          log(`PIPELINE-AUTO-MOVE-FAILED for ${evt.contactId}: ${e.message}`);
        }
        const pickText = `You're all set for ${confirmLabel(pickSlot)}. Talk then!`;
        try {
          await hl.sendSms({ contactId: evt.contactId, conversationId, message: pickText, fromNumber: replyFromNumber, replyTo: inboundId });
        } catch (e) {
          log(`send failed for ${evt.contactId}: ${e.message}`);
          return respond(200, 'send-failed');
        }
        log(`outcome=booked-and-replied action=${datePickSlot ? 'date-pick' : 'inbound-pick'} booked=true moved=false cancelled=false`);
        return respond(200, 'booked-and-replied');
      }
      // Dec 9, 2026 (Michael Sosebee): a picked offered slot whose
      // create failed NEVER falls through to the model — the model
      // re-booked, failed again, and sent "I couldn't lock that one
      // in" with the chosen slot dropped. Deterministic outcomes only:
      // genuine conflict -> remaining times; other backend failure ->
      // holding ack preserving the chosen slot + Troy flag. The
      // no-address case above still falls through (model asks for it).
      if (!pickBooked && pickError) {
        const failText = isSlotTakenError(pickError)
          ? offerOrHandoff((slots || []).filter((x) => x.startISO !== pickSlot.startISO), 'That time just got taken.', offerMax)
          : bookingHoldText(pickSlot);
        try {
          await hl.sendSms({ contactId: evt.contactId, conversationId, message: failText, fromNumber: replyFromNumber, replyTo: inboundId });
        } catch (e) {
          log(`send failed for ${evt.contactId}: ${e.message}`);
          return respond(200, 'send-failed');
        }
        if (!isSlotTakenError(pickError)) {
          try { await hl.addTags(evt.contactId, ['appointment-reply']); } catch (e) { /* flag best-effort */ }
          log(`BOOKING-FAILED-HOLD ${evt.contactId}: chose ${pickSlot.label}, create failed: ${pickError.message}`);
        }
        log(`outcome=${isSlotTakenError(pickError) ? 'pick-conflict-reoffer' : 'pick-booking-hold'} action=inbound-pick booked=false moved=false cancelled=false`);
        return respond(200, isSlotTakenError(pickError) ? 'pick-conflict-reoffer' : 'pick-booking-hold');
      }
    }

    // Dec 4, 2026 (Troy): the seller countered with times that are NOT
    // open — genuinely booked, or outside working hours (the only
    // refusals allowed). Tell the model plainly so it offers the
    // remaining free times below instead of re-offering the taken ones
    // (or the refused ones).
    if (counterTaken.length) {
      const takenLabels = counterTaken.map((m) => {
        const mm = String(m.minute).padStart(2, '0');
        if (m.meridiem) return `${m.hour12}:${mm} ${m.meridiem}M`;
        const reading = inWindowHour24(m.hour12, m.minute, null);
        if (reading) {
          const h12 = reading.hour24 % 12 || 12;
          return `${h12}:${mm} ${reading.hour24 >= 12 ? 'PM' : 'AM'}`;
        }
        return `${m.hour12}:${mm}`;
      }).join(', ');
      extraNote +=
        `The seller asked for ${takenLabels}, but ${counterTaken.length > 1 ? 'those times are' : 'that time is'} not open — do NOT offer ${counterTaken.length > 1 ? 'them' : 'it'} again. Offer the remaining times below instead. `;
    }

    // 8.6 — deterministic month offer (Oct 25, 8:03 AM lesson): a seller
    // naming a month ("Can we talk in December") must see THAT month's
    // times. The model path had the December slots and the "do NOT defer"
    // note in front of it and still deferred to Troy, so a month with
    // times to show is offered deterministically, never composed by the
    // model. Runs after the inbound-pick block so explicit date/weekday
    // picks still book first, and only for unbooked sellers (booked
    // sellers get acknowledgments, never fresh offers). Explicit date
    // picks are excluded: a named date+time that failed to book (taken
    // time) stays with the model for taken-time handling, not a generic
    // month offer.
    // Dec 2, 2026 (Daryl Jarman widening): the "in <Month>" suffix below
    // may only fire for a genuine scheduling month — the trigger re-checks
    // call-direction intent here, so even if resolveSchedulingMonth's
    // contract ever widens again, a non-scheduling month can never reach
    // this template.
    if (namedMonth && monthSlots.length && !existing.length && !daySlots.length && !datePick && hasSchedulingMonthIntent(inboundText, namedMonth)) {
      // Nov 7, Nancy Wise: the month offer listed ALL slots as a wall of
      // full timestamps ("Tuesday, December 1 at 8:00 AM, ...") — Troy:
      // "the time table looks stupid." Offer at most 3, in short
      // "Weekday at time" form. Slot data and the pick flow are unchanged
      // — only the presentation. The date is dropped from the label text
      // only; the underlying slots keep their full labels/ISOs.
      // Same weekday+time on different dates (e.g. Tue Dec 1 and Tue Dec 15
      // both read "Tuesday at 9:00 AM") would be indistinguishable, so in
      // that case keep the short date ("Tuesday, Dec 15 at 9:00 AM") —
      // findDatePick parses abbreviated months, so the pick still resolves.
      const shortLabel = (label) => String(label).replace(/, [A-Z][a-z]+ \d+/, '');
      const datedShortLabel = (label) => String(label).replace(/, ([A-Z][a-z]+) (\d+)/, (_, m, d) => `, ${m.slice(0, 3)} ${d}`);
      const shown = monthSlots.slice(0, 3);
      let labels = shown.map((s) => shortLabel(s.label));
      if (new Set(labels).size !== labels.length) {
        labels = shown.map((s) => datedShortLabel(s.label));
      }
      const listed = labels.length > 1
        ? `${labels.slice(0, -1).join(', ')}, or ${labels[labels.length - 1]}`
        : labels[0];
      // Oct 28, Joseph Puig lesson: the deterministic offer must also
      // acknowledge a seller-named price — the prompt-level price-ack rule
      // never runs on this path, so $250K was ignored outright.
      const priceMatch = inboundText.match(/\$[\d,]+(?:\.\d+)?\s*[KkMm]?/);
      const priceAck = priceMatch ? `Got it — ${priceMatch[0]} noted. ` : '';
      const offerText = `${priceAck}I have ${listed} in ${namedMonth.label} — which works for you?`;
      try {
        await hl.sendSms({ contactId: evt.contactId, conversationId, message: offerText, fromNumber: replyFromNumber, replyTo: inboundId });
      } catch (e) {
        log(`send failed for ${evt.contactId}: ${e.message}`);
        return respond(200, 'send-failed');
      }
      log(`outcome=month-offer action=month-offer booked=false moved=false cancelled=false`);
      return respond(200, 'month-offer');
    }

    // 8.6.5 — photos instead of visits (Nov 11 late, 2026, Troy): Troy
    // works virtual. A seller inviting a visit ("you can come by and
    // look at the house anytime") gets asked for the SELLER's pictures —
    // inside and outside, texted over — framed as the fastest way for my
    // partner to look it over properly. That saves the trip money, and
    // the same photos market the deal later. Deterministic, like the
    // month offer: the KB's photo ask only covered sellers refusing a
    // call, and the model otherwise read an invitation as call-booking
    // intent. Appointment intent is carved out hard: a named day, month,
    // or date, or any clock time in the message ("come by Saturday at
    // 2") means the seller is SETTING a meeting — the booking paths
    // (pick verification above, the model below) govern those untouched.
    // Runs after the pick/month deterministic paths, so a real pick has
    // already booked before this can fire.
    if (lastOutboundAskedForPhotos(history) && isPhotoSendReply(inboundText)) {
      // The seller is sending the pictures we asked for: a brief human
      // thanks, nothing more. No seal, no DND — the thread stays live
      // for the photos and whatever follows.
      const ackText = "Perfect — send them whenever you're ready. Thanks!";
      try {
        await hl.sendSms({ contactId: evt.contactId, conversationId, message: ackText, fromNumber: replyFromNumber, replyTo: inboundId });
      } catch (e) {
        log(`send failed for ${evt.contactId}: ${e.message}`);
        return respond(200, 'send-failed');
      }
      log(`outcome=photos-acknowledged action=photo-ack booked=false moved=false cancelled=false`);
      return respond(200, 'photos-acknowledged');
    }
    if (
      isVisitInvitation(inboundText)
      && !hasExplicitTimeMention(inboundText)
      && !namedDay && !namedMonth && !datePick
    ) {
      const photoAskText =
        'That works — the quickest way for my partner to look it over properly is pictures. ' +
        'Could you text me a few of the inside and outside when you get a chance? That helps him a lot.';
      try {
        await hl.sendSms({ contactId: evt.contactId, conversationId, message: photoAskText, fromNumber: replyFromNumber, replyTo: inboundId });
      } catch (e) {
        log(`send failed for ${evt.contactId}: ${e.message}`);
        return respond(200, 'send-failed');
      }
      log(`outcome=photos-requested action=photo-ask booked=false moved=false cancelled=false`);
      return respond(200, 'photos-requested');
    }

    // 8.64 — OWN OTHER PROPERTY (Dec 8, 2026, Troy — Maher Qashou,
    // Birmingham): the seller declines the texted property but offers
    // ANOTHER property of their own ("Not that one. I have another
    // one that is 125 2nd Ave south"). Amber generalized the referral
    // brush-off and closed the thread ("I'll pass your number and
    // that address along to my partner"). Troy: "The bot job is to
    // get appointment scheduled." Deterministic engage-and-book:
    // acknowledge the new property by address and offer concrete
    // times in Ashley's format — the model never improvises here.
    // Runs after every seal/silence path and the referral ack (6.7 —
    // a third-party number still gets the ack, never times; the
    // detector itself refuses any message carrying a phone number),
    // after booked-silence, and with the final window-aware slots.
    {
      const burstText = [inboundText, ...inboundBurst(history)].join('\n');
      const otherProp = detectOwnOtherProperty(inboundText) || detectOwnOtherProperty(burstText);
      if (otherProp) {
        // Dec 12, 2026 (Troy, Ashley standard): ONE question at a time.
        // Situation first, react to the answer, THEN times next turn —
        // never bundle situation + time offer in one text.
        const ackLine = otherProp.address
          ? `Got it — let's talk about ${otherProp.address} instead. What's the situation with that one?`
          : "Got it — happy to look at that one instead. What's the situation with it?";
        const engageText = ackLine;
        try {
          await hl.sendSms({ contactId: evt.contactId, conversationId, message: engageText, fromNumber: replyFromNumber, replyTo: inboundId });
        } catch (e) {
          log(`send failed for ${evt.contactId}: ${e.message}`);
          return respond(200, 'send-failed');
        }
        log(`outcome=other-property-engaged action=other-property address=${otherProp.address || 'none'} booked=false moved=false cancelled=false`);
        return respond(200, 'other-property-engaged', { category: 'own-other-property' });
      }
    }

    // 8.65 — priced offer reply (Nov 13, 2026, DealBreeze takeaways): a
    // seller asking for our number ("make me an offer", "what's your
    // offer") gets the lead's REAL auto-priced number plus concrete
    // times in Ashley's format — deterministically, not the model's
    // deflection dance. Fires ONLY when a verified price exists on the
    // contact (getVerifiedPrice: MAO/LAO + ARV on file AND the
    // listing-verified marker stamped by the auto-pricing rollout when
    // the listed-first gate returned a verified not-listed). The number
    // stated is the LAO — the opening offer — exactly the figure the
    // number guard already allows. No verified price (unverified
    // listing, or no price at all) → this path does not fire and the
    // seller falls through to the existing strike flow untouched; a
    // number is never invented and an unverified listing status is
    // never treated as cleared. Slots here are the final, window-aware
    // offer list: an evenings-only seller hears the number with NO
    // times rather than daytime times outside their window (Nov 9
    // doctrine), and zero slots with no window falls back to asking
    // when works — never a deferral, never invented times.
    // 8.65.0 — DEDICATED MAKE-ME-AN-OFFER -> GEMINI COMPS -> LOI SMS
    // (Dec 12, 2026, Troy): exact "make me an offer" variants end the
    // condition deflection. Gemini comps (started at step 8.0, in
    // parallel with slots) + listing check already ran; the LOI goes
    // out by SMS in this thread, signed Direct Property Buyers, at
    // the LAO. Listed = PASS + silence, no LOI. One LOI per thread —
    // a repeat ask gets a pointer, never a duplicate. Gemini down +
    // a verified price on file = LOI at that LAO. Neither = fall
    // through to the existing ack+qualify below; no number invented.
    if (isMakeOfferAsk(inboundText)) {
      if (loiAlreadySent(history)) {
        const pointerText = buildLoiPointerSms({ amount: loiSentAmount(history) });
        try {
          await hl.sendSms({ contactId: evt.contactId, conversationId, message: pointerText, fromNumber: replyFromNumber, replyTo: inboundId });
        } catch (e) {
          log(`send failed for ${evt.contactId}: ${e.message}`);
          return respond(200, 'send-failed');
        }
        log(`outcome=make-offer-loi-pointer action=loi-pointer booked=false moved=false cancelled=false`);
        return respond(200, 'make-offer-loi-pointer');
      }
      let numbers = offerNumbersPromise ? await offerNumbersPromise : null;
      if (numbers && numbers.code === 'listed') {
        if (!guardOn('listed')) {
          logGuardrailBypassed('listed', evt.contactId, 'gemini listing PASS ignored');
          numbers = null;
        } else {
          log(`make-offer listed PASS for ${evt.contactId}: ${(numbers.listing && numbers.listing.label) || 'listed'} — silence, no LOI`);
          return applySilenceWithDnd(evt.contactId, 'listed');
        }
      }
      // r13-B: NO stored/cache fallback. SCREEN/incomplete numbers
      // (ok:false, or ok:true without complete matching evidence)
      // fall through to ack+qualify — never stamped, never sent.
      if (numbers && numbers.ok && !approvedOfferNumbers(numbers, fullPropertyAddress, now().getTime())) {
        log(`make-offer SCREEN/incomplete numbers refused for ${evt.contactId} code=${numbers.code || 'incomplete-evidence'} — no stamp, no LOI`);
        numbers = null;
      }
      if (numbers && numbers.ok) {
        // Stamp FIRST with the full evidence packet; the LOI sends
        // only when the stamp verifies. A refused/failed stamp
        // means no send (never send-then-discover-unapproved).
        let stamp = null;
        try {
          if (typeof hl.stampPricing === 'function') {
            stamp = await hl.stampPricing(evt.contactId, {
              arv: numbers.arv, mao: numbers.mao, lao: numbers.lao,
              address: fullPropertyAddress,
              evidence: numbers.evidence || numbers.pricingEvidence,
              isLot: numbers.isLot === true,
              repairs: numbers.repairs,
            });
          }
        } catch (e) { log(`pricing stamp failed (LOI withheld): ${e.message}`); }
        if (!stamp || stamp.pricingVerified !== true) {
          log(`make-offer stamp not verified for ${evt.contactId} refused=${(stamp && stamp.refused) || 'stamp-unavailable'} — LOI withheld, no number sent`);
        } else {
        const loiText = buildLoiSms({
          firstName: contact.firstName || String(contact.name || '').split(/\s+/)[0] || '',
          address: fullPropertyAddress,
          amount: numbers.lao,
          now: now(),
          timeZone: config.timezone,
        });
        try {
          await hl.sendSms({ contactId: evt.contactId, conversationId, message: loiText, fromNumber: replyFromNumber, replyTo: inboundId });
        } catch (e) {
          log(`send failed for ${evt.contactId}: ${e.message}`);
          return respond(200, 'send-failed');
        }
        try { await hl.addTags(evt.contactId, ['loi-sent']); } catch (e) { log(`loi-sent tag failed: ${e.message}`); }
        try {
          if (deps && typeof deps.recordOffer === 'function') {
            await deps.recordOffer({
              phone: contact.phone || evt.contactId,
              name: contact.name || '',
              address: contact.address1 || '',
              city: contact.city || '', state: contact.state || '',
              zip: contact.postalCode || '',
              amount: numbers.lao, arv: numbers.arv, mao: numbers.mao, channel: 'sms',
              sentAt: +now(), source: 'bot-make-offer-loi',
            });
          }
        } catch (e) { log(`offer stamp failed (LOI stands): ${e.message}`); }
        log(`outcome=make-offer-loi action=make-offer-loi lao=${numbers.lao} mao=${numbers.mao} arv=${numbers.arv} source=${numbers.source} isLot=${!!numbers.isLot} repairs=${numbers.repairs} listing=${(numbers.listing && numbers.listing.status) || 'unknown'} confidence=${numbers.confidence} booked=false moved=false cancelled=false`);
        return respond(200, 'make-offer-loi');
        }
      }
      log(`make-offer comps unavailable for ${evt.contactId} — falling through to ack+qualify, no number invented`);
    }

    if (isPriceAsk(inboundText)) {
      const verifiedPrice = getVerifiedPrice(contact, config, now().getTime());
      if (verifiedPrice) {
        const offerQ = formatOfferQuestion(slots, offerMax);
        const priceLine = `I can give you a straight number on it — we could do $${verifiedPrice.lao.toLocaleString('en-US')} cash for the place, as-is.`;
        const pricedText = offerQ
          ? `${priceLine} ${offerQ}`
          : (window ? priceLine : `${priceLine} When's a good time for a quick chat with my partner?`);
        try {
          await hl.sendSms({ contactId: evt.contactId, conversationId, message: pricedText, fromNumber: replyFromNumber, replyTo: inboundId });
        } catch (e) {
          log(`send failed for ${evt.contactId}: ${e.message}`);
          return respond(200, 'send-failed');
        }
        // Structured offer stamp (Dec 10, 2026): the text above really
        // went out with this exact verified amount, so the Pipeline
        // "Offer Made" column gets a record, never a guess from message
        // text. Optional dep (cc-bot-runner wires it on the LIVE path
        // only — Suggest/dry-run captures never stamp), and fail-safe:
        // a stamp failure never blocks, repeats or undoes the send.
        try {
          if (deps && typeof deps.recordOffer === 'function') {
            await deps.recordOffer({
              phone: contact.phone || evt.contactId,
              name: contact.name || '',
              address: contact.address1 || '',
              city: contact.city || '', state: contact.state || '',
              zip: contact.postalCode || '',
              amount: verifiedPrice.lao, channel: 'sms',
              sentAt: +now(), source: 'bot-priced-offer',
            });
          }
        } catch (e) { log(`offer stamp failed (send stands): ${e.message}`); }
        log(`outcome=priced-offer action=priced-offer lao=${verifiedPrice.lao} booked=false moved=false cancelled=false`);
        return respond(200, 'priced-offer');
      }
      // Dec 10, 2026: a true make-offer ask with NO verified price
      // must not fall through to the model — that is where the
      // deflection stall came from. Deterministic ack+qualify+times,
      // no invented number.
      const offerQ = formatOfferQuestion(slots, offerMax);
      const named = String(inboundText || '').match(/\$\s?([\d,]{2,})(\s?k\b)?/i)
        || String(inboundText || '').match(/\b(\d{2,3})\s?k\b/i);
      let ack = 'Happy to talk numbers straight.';
      if (named) {
        let amt = named[1].replace(/,/g, '');
        if (/k\b/i.test(named[0]) && Number(amt) < 1000) amt = String(Number(amt) * 1000);
        ack = `Got it on the $${Number(amt).toLocaleString('en-US')} — appreciate you telling me straight.`;
      }
      if (countPriceAsks(history, inboundText) >= 3) {
        try { await hl.addTags(evt.contactId, ['ai-hot-lead']); } catch (e) { log(`GUARD-ACTION-FAILED addTags ai-hot-lead ${evt.contactId}: ${e.message}`); }
      }
      const qualify = "What's the shape of the place — any big repairs needed?";
      // Dec 12, 2026 (Troy, Edison Banks): Ashley = one question at a
      // time. Price ask gets ack + ONE qualify question; times only
      // after condition/motivation engagement or a call request.
      const engaged = sellerEngagedQualify(history, inboundText) || sellerAsksCall(inboundText);
      const makeOfferText = engaged
        ? (offerQ ? `${ack} ${offerQ}` : (window ? `${ack} What times work best for you for a quick chat?` : `${ack} When's a good time for a quick chat with my partner?`))
        : `${ack} ${qualify}`;
      try {
        await hl.sendSms({ contactId: evt.contactId, conversationId, message: makeOfferText, fromNumber: replyFromNumber, replyTo: inboundId });
      } catch (e) {
        log(`send failed for ${evt.contactId}: ${e.message}`);
        return respond(200, 'send-failed');
      }
      log(`outcome=make-offer action=make-offer booked=false moved=false cancelled=false`);
      return respond(200, 'make-offer');
    }

    // 8.654 — LOI COUNTER, only within MAO (Dec 12, 2026, Troy):
    // after our LOI is out, a seller naming their number gets a
    // straight answer capped at MAO — accept at/below MAO, counter
    // at the midpoint capped at MAO, never a dollar above it. No
    // MAO on file = no counter number (falls to 8.655 ack+qualify).
    // A named price with NO LOI out is not a counter and never
    // triggers this (Dec 10 Suzanna rule stands).
    if (loiAlreadySent(history) && !isMakeOfferAsk(inboundText)) {
      const ask = parseNamedAsk(inboundText);
      // r13-B: counter ONLY within server-approved MAO. Stored/
      // client/manual/cache trio (ballpark without evidence) = no
      // counter number, however the contact was loaded.
      const verifiedCounter = getVerifiedPrice(contact, config, now().getTime());
      const bpCounter = verifiedCounter ? getBallpark(contact, config, now().getTime()) : null;
      const decision = ask && verifiedCounter && bpCounter
        ? counterDecision({ ask, mao: verifiedCounter.mao, lao: loiSentAmount(history) || verifiedCounter.lao })
        : null;
      if (decision) {
        const counterText = buildCounterSms({ decision });
        try {
          await hl.sendSms({ contactId: evt.contactId, conversationId, message: counterText, fromNumber: replyFromNumber, replyTo: inboundId });
        } catch (e) {
          log(`send failed for ${evt.contactId}: ${e.message}`);
          return respond(200, 'send-failed');
        }
        try {
          if (deps && typeof deps.recordOffer === 'function') {
            await deps.recordOffer({
              phone: contact.phone || evt.contactId,
              name: contact.name || '',
              address: contact.address1 || '',
              city: contact.city || '', state: contact.state || '',
              zip: contact.postalCode || '',
              amount: decision.amount, mao: bpCounter.mao, channel: 'sms',
              sentAt: +now(), source: 'bot-loi-counter',
            });
          }
        } catch (e) { log(`offer stamp failed (counter stands): ${e.message}`); }
        log(`outcome=loi-counter action=loi-counter ask=${ask} amount=${decision.amount} mao=${bpCounter.mao} decision=${decision.action} booked=false moved=false cancelled=false`);
        return respond(200, 'loi-counter');
      }
    }

    // 8.655 — seller-named price (Dec 10, 2026, Troy correction —
    // Suzanna Moore "No call will 300k work?"): she gave HER number,
    // she did NOT say make an offer. This is NOT the make-offer/LOI
    // path: no verified price is read, no number of ours is stated,
    // no strike counted. One reply only — acknowledge her number
    // without agreeing, qualify condition/situation, offer times.
    // (The wrong Dec 10 turn was the SECOND deflection reply; the
    // per-inbound guard in cc-client + wordfilter ban cover that.)
    if (isNamedPriceAsk(inboundText)) {
      const offerQ = formatOfferQuestion(slots, offerMax);
      const named = String(inboundText || '').match(/\$\s?([\d,]{2,})(\s?k\b)?/i)
        || String(inboundText || '').match(/\b(\d{2,3})\s?k\b/i);
      let ack = 'Got it — appreciate you telling me straight.';
      if (named) {
        let amt = named[1].replace(/,/g, '');
        if (/k\b/i.test(named[0]) && Number(amt) < 1000) amt = String(Number(amt) * 1000);
        ack = `Got it on the $${Number(amt).toLocaleString('en-US')} — appreciate you telling me straight.`;
      }
      const qualify = "What's the shape of the place — any big repairs needed?";
      const engaged = sellerEngagedQualify(history, inboundText) || sellerAsksCall(inboundText);
      const namedText = engaged
        ? (offerQ ? `${ack} ${offerQ}` : (window ? `${ack} What times work best for you for a quick chat?` : `${ack} When's a good time for a quick chat with my partner?`))
        : `${ack} ${qualify}`;
      try {
        await hl.sendSms({ contactId: evt.contactId, conversationId, message: namedText, fromNumber: replyFromNumber, replyTo: inboundId });
      } catch (e) {
        log(`send failed for ${evt.contactId}: ${e.message}`);
        return respond(200, 'send-failed');
      }
      log(`outcome=named-price action=named-price booked=false moved=false cancelled=false`);
      return respond(200, 'named-price');
    }

    // 8.66 — Nelson thread (Dec 8, 2026, Troy — 7316 Scenic View Dr,
    // Fayetteville NC): three deterministic turns the model must
    // never improvise. (3) After a closing, "I cannot reach out at
    // another time" gets silence — never a second generic closing.
    // (2) Rejected times / "what time is best for you?" = ask for
    // THEIR window — never the partner-times stall. (1) No time
    // stated + "what would you like to chat about?" = qualify first
    // — never invent an unavailable time or jump to booking.
    if (isPostClosingPushback(inboundText, history)) {
      log(`post-closing pushback for ${evt.contactId} — silence, no second closing`);
      return respond(200, 'post-closing-silent', { category: 'post-closing' });
    }
    if (isTimesRejectedAskWindow(inboundText) && !counterTaken.length && !existing.length) {
      const windowAskText =
        "No worries at all — what day and time works best for you? Morning, afternoon, or evening is fine, I'll line it up around you.";
      try {
        await hl.sendSms({ contactId: evt.contactId, conversationId, message: windowAskText, fromNumber: replyFromNumber, replyTo: inboundId });
      } catch (e) {
        log(`send failed for ${evt.contactId}: ${e.message}`);
        return respond(200, 'send-failed');
      }
      log(`outcome=window-asked action=window-ask booked=false moved=false cancelled=false`);
      return respond(200, 'window-asked', { category: 'times-rejected' });
    }
    // 8.663 — IDENTITY / COMPANY (Dec 20, 2026, Troy, AI dry-run):
    // "Who is this?" must name the texter directly — Alex, working
    // with sellers in the area (the first-text name; Amber texts,
    // Sam is inbound voice only and never texts). No company/site
    // on a plain identity ask (first-text rules); company +
    // website ONLY when the seller asks for the company, address,
    // or website. Deterministic, before qualify-first (which used
    // to swallow who-is-this into a nameless line) and before the
    // model — so it can never improvise a name or a booking. No
    // times, no booking attempt: identity alone is not selling
    // intent and no time was picked. Outcome stays qualify-first
    // (the established contract for this turn); category names it.
    if (!existing.length && (detectCompanyQuestion(inboundText) || detectIdentityQuestion(inboundText))) {
      const street = String(propertyAddress || '').split(',')[0].trim();
      const identityText = detectCompanyQuestion(inboundText)
        ? (street
          ? `${COMPANY_WEBSITE_TEXT} What's got you thinking about selling ${street}?`
          : COMPANY_WEBSITE_TEXT)
        : (street
          ? `This is Alex — I work with sellers in the area. I reached out about your place on ${street} to see if you'd ever consider moving on from it. Is selling something you'd even consider, or not really?`
          : "This is Alex — I work with sellers in the area, reaching out to owners who might consider selling. Is that something you'd even consider, or not really?");
      try {
        await hl.sendSms({ contactId: evt.contactId, conversationId, message: identityText, fromNumber: replyFromNumber, replyTo: inboundId });
      } catch (e) {
        log(`send failed for ${evt.contactId}: ${e.message}`);
        return respond(200, 'send-failed');
      }
      log(`outcome=qualify-first action=identity-answer booked=false moved=false cancelled=false`);
      return respond(200, 'qualify-first', { category: 'identity' });
    }
    if (isQualifyFirstQuestion(inboundText) && !existing.length) {
      const street = String(propertyAddress || '').split(',')[0].trim();
      const qualifyText = street
        ? `Fair question — we work directly with owners, and ${street} came up as a place we might be able to help with. Is selling it something you'd even consider, or not really?`
        : "Fair question — we work directly with owners who might consider selling. Is that something you'd even consider, or not really?";
      try {
        await hl.sendSms({ contactId: evt.contactId, conversationId, message: qualifyText, fromNumber: replyFromNumber, replyTo: inboundId });
      } catch (e) {
        log(`send failed for ${evt.contactId}: ${e.message}`);
        return respond(200, 'send-failed');
      }
      log(`outcome=qualify-first action=qualify-first booked=false moved=false cancelled=false`);
      return respond(200, 'qualify-first', { category: 'qualify-first' });
    }


    // 8.664 — ARE-YOU-LOCAL (Dec 19, 2026, Troy): honest local
    // presence, NO company/website unless address/site asked
    // (address branch below owns that). Never claim local office.
    if (detectLocalQuestion(inboundText)) {
      const street = String(propertyAddress || '').split(',')[0].trim();
      const localText = street
        ? `${LOCAL_PRESENCE_TEXT} What's got you thinking about selling ${street}?`
        : LOCAL_PRESENCE_TEXT;
      try {
        await hl.sendSms({ contactId: evt.contactId, conversationId, message: localText, fromNumber: replyFromNumber, replyTo: inboundId });
      } catch (e) {
        log(`send failed for ${evt.contactId}: ${e.message}`);
        return respond(200, 'send-failed');
      }
      log(`outcome=local-answer action=local-answer booked=false moved=false cancelled=false`);
      return respond(200, 'local-answer', { category: 'local-presence' });
    }

    // 8.665 — ADDRESS / LOCATION / VISIT-US (Dec 12, 2026, Troy
    // 1:40 PM, Edith 642 Second St "How about I go to your house?"
    // drew "Haha, I work remote..."): ONE short deterministic reply
    // — company + website only, brief redirect to their house. No
    // jokes, no "work remote", never a home/mailing address. Runs
    // after every seal/silence/booked path above.
    if (detectAddressQuestion(inboundText)) {
      const street = String(propertyAddress || '').split(',')[0].trim();
      const addressText = street
        ? `${COMPANY_WEBSITE_TEXT} What's got you thinking about selling ${street}?`
        : COMPANY_WEBSITE_TEXT;
      try {
        await hl.sendSms({ contactId: evt.contactId, conversationId, message: addressText, fromNumber: replyFromNumber, replyTo: inboundId });
      } catch (e) {
        log(`send failed for ${evt.contactId}: ${e.message}`);
        return respond(200, 'send-failed');
      }
      log(`outcome=address-answer action=address-answer booked=false moved=false cancelled=false`);
      return respond(200, 'address-answer', { category: 'address-location' });
    }

    // 8.67 — CLOSING COSTS + WHOLESALER questions (Dec 9, 2026, Troy,
    // live $95K-ask thread): answer BOTH plainly and deterministically
    // — the model never improvises, dodges, or stalls here. Closing
    // costs: YES, buyer pays all closing costs, no commissions/fees
    // out of the seller's pocket (standing LOI term, KB FAQ 30).
    // Wholesaler: honest assignments answer — never deny it, never
    // claim we keep/rehab every place ourselves. A named seller price
    // is acknowledged first (Oct 28 Diane lesson) without agreeing to
    // it and without inventing our number (2 comps = no verified
    // ARV/MAO/LAO, withheld). Then straight to a quick call in
    // Ashley's format. Runs after every seal/silence/booked path, so
    // opt-out/hostile/sold/booked sellers never reach it.
    {
      const asksClosing = detectClosingCostsQuestion(inboundText);
      const asksWholesaler = detectWholesalerQuestion(inboundText);
      if (asksClosing || asksWholesaler) {
        const parts = [];
        const namedPrice = String(inboundText || '').match(/\$\s?([\d,]{2,})(?:\s?k\b)?/i)
          || String(inboundText || '').match(/\b(\d{2,3})\s?k\b/i);
        if (namedPrice) {
          let amt = namedPrice[1].replace(/,/g, '');
          if (/k\b/i.test(namedPrice[0]) && Number(amt) < 1000) amt = String(Number(amt) * 1000);
          parts.push(`Got it on the $${Number(amt).toLocaleString('en-US')} — appreciate you telling me straight.`);
        }
        if (asksWholesaler) {
          parts.push("Straight with you — we work direct with owners, and sometimes we assign the contract to one of our end buyers who does the rehab. Either way you get paid at closing through a licensed title company.");
        }
        if (asksClosing) {
          parts.push("And yes, we pay all the closing costs — no commissions, no fees out of your pocket. What we agree on is what you walk away with.");
        }
        const offerQ = formatOfferQuestion(slots, offerMax);
        const engaged = sellerEngagedQualify(history, inboundText) || sellerAsksCall(inboundText);
        const answerText = engaged
          ? (offerQ ? `${parts.join(' ')} ${offerQ}` : (window ? `${parts.join(' ')} What times work best for you for a quick chat?` : `${parts.join(' ')} When's a good time for a quick chat with my partner?`))
          : `${parts.join(' ')} What's got you thinking about selling?`;
        try {
          await hl.sendSms({ contactId: evt.contactId, conversationId, message: answerText, fromNumber: replyFromNumber, replyTo: inboundId });
        } catch (e) {
          log(`send failed for ${evt.contactId}: ${e.message}`);
          return respond(200, 'send-failed');
        }
        log(`outcome=direct-answer action=direct-answer closing=${asksClosing} wholesaler=${asksWholesaler} booked=false moved=false cancelled=false`);
        return respond(200, 'direct-answer', { category: 'closing-wholesaler' });
      }
    }

    // Verification pool for model bookings and prose claims: the 5-day
    // window PLUS any day/month/date slots fetched for this message, so
    // a December offer the model shows can actually book instead of
    // falling back to the team-confirm line.
    // Nov 9, Charday Cooke round 2: when a window is active, a pick or
    // claim verifies against the WINDOW pool only — the generic daytime
    // bookable list must never verify a time outside the seller's stated
    // window (a model claim of 9:00 AM for an evenings-only seller is
    // not a booking). Without a window, the pool is unchanged.
    const verifyPool = window
      ? [...new Map([...windowSlots, ...daySlots, ...monthSlots, ...dateDaySlots].map((s) => [s.startISO, s])).values()]
      : [...new Map([...bookable, ...daySlots, ...monthSlots, ...dateDaySlots, ...windowSlots].map((s) => [s.startISO, s])).values()];

    // 8.7 — 3-strike price escalation + vetted objection routing (Nov 5,
    // Ginn #3). Counts how many times the seller has asked for OUR number
    // across this conversation (a seller NAMING their own price is not a
    // strike). Strike 1 deflects to condition (kb FAQ #33); strike 2 uses
    // condition/situation qualify + a quick call; strike 3 goes straight to a call
    // and flags the contact HOT. A vetted objection line, when the inbound
    // matches one, is offered to the model as approved wording to adapt —
    // never sent verbatim, never a dollar figure. Runs on the model path
    // only: silenced/guarded sellers and the deterministic pick/month
    // paths return before this point, so opt-outs/hostile/absurd-price
    // never reach it.
    const priceAsks = countPriceAsks(history, inboundText);
    if (priceAsks === 2) {
      extraNote += ' This is the SECOND time the seller has asked for a price/number in this conversation — ask ONE condition or motivation question and wait for the answer — do NOT bundle it with call times in the same text (Dec 12 Ashley standard). NEVER use a vehicle analogy, and NEVER stall on seeing the place first (Dec 9, 2026, Troy — Gbeminiyi Samuel thread). Do NOT give a number over text unless the verified LOI path already handled it.';
    } else if (priceAsks >= 3) {
      extraNote += ' This is the THIRD (or later) time the seller has asked for a price/number — go straight to a call now, no more deflecting, and do NOT give a number over text.';
      // Conservative flag: 'ai-hot-lead' (Ginn tag), NOT Troy's 'hot lead'
      // tag — the latter auto-creates an Acquisitions pipeline deal via the
      // Irish hot-lead chain, which is not what a price-ask streak means.
      try {
        await hl.addTags(evt.contactId, ['ai-hot-lead']);
        log(`strike-3 hot flag for ${evt.contactId}: tagged ai-hot-lead`);
      } catch (e) {
        log(`GUARD-ACTION-FAILED addTags ai-hot-lead ${evt.contactId}: ${e.message}`);
      }
    }
    const objection = matchObjection(
      inboundText,
      (loadKnowledge(config.botPersona).kb.objections || []),
      priceAsks
    );
    if (objection) {
      extraNote += ` The seller's message matches a vetted objection ("${objection.trigger}"). Approved wording — adapt it to plain, spam-safe language, keeping the meaning: "${objection.reply}"`;
    }

    const memLines = memoryContextLines(history);
    if (memLines) extraNote += (extraNote ? '\n' : '') + memLines;
    const system = buildSystemPrompt({ contact, ballpark, slots, extraNote: extraNote || undefined, tzName, persona: config.botPersona });
    const messages = history
      .filter((m) => m.body)
      .map((m) => ({
        role: m.direction === 'inbound' ? 'user' : 'assistant',
        content: String(m.body),
      }));
    const last = messages[messages.length - 1];
    if (!last || last.role !== 'user' || last.content !== inboundText) {
      messages.push({ role: 'user', content: inboundText });
    }

    // 9 — generate (failure = silence, by design)
    let result;
    try {
      result = await generate(system, messages);
    } catch (e) {
      log(`generation failed for ${evt.contactId}: ${e.message}`);
      return respond(200, 'generation-failed');
    }
    // A book/cancel action with no text is NOT silence: the model chose an
    // action but dropped the words. Substitute a confirmation and proceed
    // (Oct 24, 4:21 PM lesson: a missing confirmation text must never
    // swallow the booking itself). Only a silent action, or a plain reply
    // with nothing to say, goes silent.
    if (result.action === 'silent' || (!result.text && result.action !== 'book' && result.action !== 'cancel')) {
      log(`model-silent for ${evt.contactId} action=${result.action}`);
      return respond(200, 'model-silent');
    }
    if (!result.text) {
      const slot = result.slotStart
        ? verifyPool.find((s) => new Date(s.startISO).getTime() === new Date(result.slotStart).getTime())
        : null;
      result = {
        ...result,
        text: result.action === 'book'
          ? (slot ? `You're all set for ${confirmLabel(slot)}. Talk then!` : 'You got it — you are booked in.')
          : 'Got it — Troy will take care of that.',
      };
    }
    log(`model action=${result.action} slot=${result.slotStart || '-'}`);

    // 10 — post-process: one question, spam-safe words, number guard,
    // vague-pitch screen (Nov 20, 30007 fix). One regeneration attempt,
    // then soften/strip.
    let text = wf.enforceOneQuestion(result.text);
    const violationsOf = (t) => ({
      words: wf.scanOutbound(t),
      numbers: wf.checkNumbers(t, ballpark),
      // A generic pitch is only a violation when it fails to name the
      // property on file — a grounded mention of the seller's own place
      // is the bot doing its job (see wordfilter.js vague-pitch screen).
      vague: wf.isVaguePitch(t) && !wf.referencesProperty(t, propertyAddress),
    });
    const dirty = (v) => v.words.length || !v.numbers.ok || v.vague;
    let v = violationsOf(text);
    if (dirty(v)) {
      const badWords = v.words.map((x) => x.term);
      try {
        const retry = await generate(system, [
          ...messages,
          { role: 'assistant', content: text },
          {
            role: 'user',
            content:
              `[System note: rewrite your last reply. It used carrier-flagged words (${badWords.join(', ') || 'none'}) ` +
              `or figures outside the allowed ballpark. Use plain wording: "we work directly with owners", "the place", ` +
              `"a straight number". State NO dollar figure unless it is exactly one of the ballpark range values. ` +
              (v.vague
                ? `It also pitched property in general instead of the seller's place — talk about the specific place on file (${propertyAddress}) by its street, or drop the pitch entirely. `
                : '') +
              `One question max. Same JSON output format.]`,
          },
        ]);
        if (retry.action !== 'silent' && retry.text) {
          const retryText = wf.enforceOneQuestion(retry.text);
          const rv = violationsOf(retryText);
          if (!dirty(rv)) {
            text = retryText;
            v = rv;
            if (retry.action === 'book') result = retry;
          }
        }
      } catch (e) {
        log(`regeneration failed: ${e.message} — falling back to softening`);
      }
    }
    if (dirty(v)) {
      text = wf.softenOutbound(text);
      v = violationsOf(text);
      if (!v.numbers.ok) {
        text = wf.stripSentencesWith(text, (s) => wf.extractMoneyFigures(s).length > 0);
        v = violationsOf(text);
      }
      if (v.words.length) {
        const bad = new Set(v.words.map((x) => x.term));
        text = wf.stripSentencesWith(text, (s) =>
          wf.scanOutbound(s).some((x) => bad.has(x.term))
        );
        v = violationsOf(text);
      }
      // Vague-pitch strip: softening cannot ground a generic pitch, so
      // its sentences come out. If the pitch WAS the whole message,
      // nothing is left — that is the flag case below, not a send.
      let vagueSeen = v.vague;
      if (v.vague) {
        text = wf.stripSentencesWith(text, (s) =>
          wf.isVaguePitch(s) && !wf.referencesProperty(s, propertyAddress)
        );
        v = violationsOf(text);
        vagueSeen = true;
      }
      if (v.vague || (vagueSeen && !text)) {
        // Still a generic pitch (or the pitch was all there was):
        // silence + flag for Troy. Sending it is how 30007 happens.
        log(`vague-pitch blocked for ${evt.contactId} — silence + flag`);
        return flagForTroy(evt.contactId, 'vague-pitch-blocked');
      }
      if (!text || v.words.length || !v.numbers.ok) {
        // Nothing safe left to say → silence beats a filtered message.
        log(`post-filter-silence for ${evt.contactId}`);
        return respond(200, 'post-filter-silence');
      }
    }

    // No future-outreach promises, ever — code-level backstop for the
    // contract line above. This runs on EVERY outbound text, not just
    // ones that tripped the word/number filters (the 3:13 PM cancel text
    // was clean on both and still promised a follow-up that cannot happen).
    // If stripping empties the text, silence beats a broken fragment.
    text = wf.stripFuturePromises(text);
    if (!text) {
      log(`post-filter-silence for ${evt.contactId} (promise strip emptied text)`);
      return respond(200, 'post-filter-silence');
    }

    // Claim–reality guard (Oct 24, 3:11 PM lesson): the bot once told a
    // seller "your Monday call is canceled" in prose while returning a
    // plain reply action, so nothing was cancelled. Reconcile prose claims
    // with real actions BEFORE the booking step, and only for plain
    // replies (structured book actions already do what they say):
    //  - cancellation claim + existing booking → handoff line (NO-CANCEL
    //    rule Oct 24, 7:44 PM: the bot NEVER cancels, so a claim must
    //    never reach the seller as a false confirmation)
    //  - cancellation claim + no booking → honest no-booking line + offer
    //  - booking claim naming an offered slot → book it for real
    //  - booking claim naming nothing offered → offer the real times
    //    (Nov 9, Troy: never the team-confirm deferral)
    if (result.action === 'reply') {
      if (wf.claimsCancellation(text)) {
        if (existing.length) {
          text = 'Got it — Troy will take care of that.';
        } else {
          // Nothing on file: say so honestly — and offer the real times
          // instead of ending on "let me know if you'd like to set a
          // time" (Nov 9, Troy: a booking conversation ends in times).
          const q = formatOfferQuestion(slots, offerMax);
          text = q
            ? `No problem — I don't see a booking on file for you, so there's nothing to cancel. ${q}`
            : "No problem — I don't see a booking on file for you, so there's nothing to cancel. Just let me know if you'd like to set a time.";
        }
      } else {
        const claimedSlot = wf.findClaimedSlot(text, verifyPool);
        if (claimedSlot) {
          if (existing.length) {
            // NO-RESCHEDULE: a prose booking claim from a booked seller
            // is a move request — never execute it, and never send the
            // claim as a false confirmation.
            text = noRescheduleAck(existing);
          } else if (!hasExplicitSellingIntent(history, inboundText)) {
            // Dec 17, 2026 (Patrick Flaherty): prose claim + a picked
            // time still never books without confirmed selling intent.
            log(`booking claim blocked for ${evt.contactId}: no explicit selling intent in thread for ${claimedSlot.label} — offering times instead, selling-intent gate`);
            text = offerOrHandoff(slots, undefined, offerMax);
          } else if (!sellerChoseSlot(inboundText, history, claimedSlot, now(), displayTz)) {
            // Dec 12, 2026 (Aiman Elkassabany): "You can call" named
            // no time, yet a 3:30 confirmation went out. Permission
            // to call is not a pick — a prose claim naming an offered
            // slot the seller never chose becomes an offer, never a
            // confirmation.
            log(`booking claim blocked for ${evt.contactId}: seller did not choose ${claimedSlot.label} — offering times instead`);
            text = offerOrHandoff(slots, undefined, offerMax);
          } else {
            result = { action: 'book', slotStart: claimedSlot.startISO, text };
          }
        } else if (wf.claimsBooking(text)) {
          // The model claimed a booking on a time that was never offered:
          // never send the false confirmation — and never defer to the
          // team either. Offer the real times instead (Nov 9, Troy).
          text = existing.length
            ? noRescheduleAck(existing)
            : offerOrHandoff(slots, "That time isn't open.", offerMax);
        }
      }
    }

    // 11 — booking / cancel. NO-RESCHEDULE backstop: the model was told
    // the seller is ALREADY booked — a structured book action here is a
    // move request. Never execute it, and never send its confirmation
    // for a booking that will not exist.
    if (result.action === 'book' && existing.length) {
      log(`book action ignored for ${evt.contactId} — booked seller, no-reschedule rule`);
      result = { action: 'reply', text: noRescheduleAck(existing) };
      text = result.text;
    }
    let booked = false;
    let moved = false;
    let cancelled = false;
    if (result.action === 'book' && result.slotStart) {
      const slot = verifyPool.find(
        (s) => new Date(s.startISO).getTime() === new Date(result.slotStart).getTime()
      );
      if (slot && !hasExplicitSellingIntent(history, inboundText)) {
        // Dec 17, 2026 (Patrick Flaherty): model book action never
        // executes without explicit confirmed selling intent, even
        // when the seller named a time.
        log(`model booking blocked for ${evt.contactId}: no explicit selling intent in thread for ${slot.label} — offering times instead, selling-intent gate`);
        text = offerOrHandoff(slots, undefined, offerMax);
      } else if (slot && !sellerChoseSlot(inboundText, history, slot, now(), displayTz)) {
        // Dec 12, 2026 (Aiman Elkassabany): the model booked 3:30 PM
        // off "You can call" — no time was ever picked. A model book
        // action is only executed when the seller's own words chose
        // that slot; otherwise offer the times and ask.
        log(`model booking blocked for ${evt.contactId}: seller did not choose ${slot.label} — offering times instead`);
        text = offerOrHandoff(slots, undefined, offerMax);
      } else if (slot) {
        // Dec 1, 2026 — booking-address permanent fix (see pick site
        // above): never confirm a bare booking. Ask for the property
        // address instead — the booking waits until the address is on
        // the contact, and nothing is confirmed that does not exist.
        if (!contactPropertyAddress(contact)) {
          log(`model booking blocked for ${evt.contactId}: no property address — asking for it instead of confirming bare`);
          text = "Before I lock that in, what's the street address of the property? I want to make sure I have the right house on the booking.";
        } else {
        try {
          await hl.createAppointment({
            contactId: evt.contactId,
            startISO: slot.startISO,
            endISO: slot.endISO,
            title: `Seller call — ${contact.firstName || contact.name || 'seller'} — ${slot.label}`,
            ignoreDateRange: slot.synthetic === true,
          });
          booked = true;
          // 11.1 — pipeline auto-move (Oct 30, 2026, Troy): same fail-safe
          // as 8.5.1 — the booking succeeded, so the deal drops itself
          // into the Lead pipeline at "Appointment Set". Any opportunity
          // failure is logged, never surfaced to the seller.
          try {
            const pipeResult = await ensureLeadOpportunity(hl, config, {
              contactId: evt.contactId,
              contact,
              slotLabel: slot.label,
            });
            log(`pipeline auto-move for ${evt.contactId}: ${JSON.stringify(pipeResult)}`);
          } catch (e) {
            log(`PIPELINE-AUTO-MOVE-FAILED for ${evt.contactId}: ${e.message}`);
          }
          // Confirmation comes from the BOOKING, not the model (Oct 24,
          // 4:56 PM lesson): whatever prose the model wrote, the seller
          // hears the real booked slot — so words and calendar can never
          // split again.
          text = `You're all set for ${confirmLabel(slot)}. Talk then!`;
        } catch (e) {
          log(`booking failed for ${evt.contactId}: ${e.message}`);
          // Dec 9, 2026 (Michael Sosebee): "I couldn't lock that one
          // in" + re-offer dropping the chosen slot is BANNED for an
          // offered slot. Genuine conflict only -> remaining times.
          // Any other backend failure -> holding ack preserving the
          // chosen slot, flagged for Troy. Never claim it unavailable.
          if (isSlotTakenError(e)) {
            const remaining = (slots || []).filter((s) => s.startISO !== slot.startISO);
            text = offerOrHandoff(remaining, 'That time just got taken.', offerMax);
          } else {
            text = bookingHoldText(slot);
            try { await hl.addTags(evt.contactId, ['appointment-reply']); } catch (e2) { /* flag best-effort */ }
            log(`BOOKING-FAILED-HOLD ${evt.contactId}: chose ${slot.label}, create failed: ${e.message}`);
          }
        }
        } // end address-guard else
      } else {
        // Structured book naming a time that is not a free slot: do NOT
        // send the model's confirmation for a booking that does not exist.
        // Offer the real times instead of deferring (Nov 9, Troy).
        text = offerOrHandoff(slots, "That time isn't open.", offerMax);
      }
    } else if (result.action === 'cancel') {
      // NO-CANCEL RULE (Oct 24, 7:44 PM, Troy): the bot NEVER cancels an
      // appointment — Troy does that himself. A cancel action is
      // acknowledged for Troy to handle, never executed, and never
      // confirmed as done.
      if (existing.length) {
        text = 'Got it — Troy will take care of that.';
      } else {
        // Nothing on file: say so honestly instead of confirming a
        // cancellation that never existed — and offer the real times
        // instead of ending on "let me know if you'd like to set a
        // time" (Nov 9, Troy: a booking conversation ends in times).
        const q = formatOfferQuestion(slots, offerMax);
        text = q
          ? `No problem — I don't see a booking on file for you, so there's nothing to cancel. ${q}`
          : "No problem — I don't see a booking on file for you, so there's nothing to cancel. Just let me know if you'd like to set a time.";
      }
    }

    // 11.9 — foreign-month guard (Nov 14, Paula test): a seller's move
    // month must never come back as the booking month. The prompt rule
    // alone did not hold live — the model echoed its own earlier reply
    // out of the thread history three times — so the final text is
    // cleaned in code against the loaded slots' real months.
    if (text) {
      // Dec 9, 2026 (Troy): NO month/date attached to seller-facing
      // times, ever — "Thursday, December 10 at 8:00 AM" reached
      // Michael Sosebee (and Jacqueline Davis) because December was
      // the slots' own month, so the foreign-month strip passed it.
      // Strip "Weekday, Month D at" -> "Weekday at" regardless of
      // source (template or model).
      text = text.replace(/\b(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday), (?:January|February|March|April|May|June|July|August|September|October|November|December) \d{1,2}(?= at )/g, '$1');
      // Dec 9, 2026 (Troy): "I couldn't lock that one in" is banned
      // seller-facing, whatever composed it. Strip the sentence; the
      // deterministic pick paths above own booking outcomes.
      if (/couldn't lock that one in/i.test(text)) {
        log(`couldnt-lock phrase stripped for ${evt.contactId}: "${text}"`);
        text = text.replace(/\s*I couldn't lock that one in\.?\s*/gi, ' ').trim();
        if (!text) text = offerOrHandoff(slots, undefined, offerMax);
      }
      const cleanedText = stripForeignMonth(text, slots);
      if (cleanedText !== text) {
        log(`foreign-month stripped for ${evt.contactId}: "${text}" -> "${cleanedText}"`);
        text = cleanedText;
      }
    }

    // 11.95 — window-stall guard (Dec 10, 2026, Michael Larson Living
    // Trust): the seller stated a window ("tomorrow afternoon") and
    // the draft stalls with NO concrete times. Replace the stall
    // with spread in-window times in Ashley's format — never an
    // open-ended ask, never times outside the stated window/day.
    // A draft already carrying clock times is left alone; a booking
    // confirmation is left alone. No in-window slot at all = hand
    // to Troy (the zero-slot window rule), never a stall text.
    if (statedWindow && !existing.length && !booked && text
      && !/\b\d{1,2}:\d{2}\b/.test(text)
      && !/\b\d{1,2}\s*([ap])\.?m\.?\b/i.test(text)) {
      let inWindow = statedWindowSlots;
      if (!inWindow.length) {
        try {
          const fetched = await getWindowSlots(hl, config, statedWindow, now(), {
            excludeDays: decline.days,
            excludeTimes: decline.times,
            timeZone: displayTz,
          });
          inWindow = spreadWindowSlots(
            relabelSlots(fetched, displayTz, now()),
            statedWindow,
            displayTz,
            { dateKey: statedDateKey, max: offerMax }
          );
        } catch (e) {
          log(`window-stall slot fetch failed: ${e.message}`);
        }
      }
      if (inWindow.length) {
        const offerQ = formatOfferQuestion(inWindow, offerMax);
        if (offerQ) {
          log(`window-stall guard for ${evt.contactId}: draft had no times for stated window ${statedWindow.label} — offering in-window times`);
          text = `Got it. ${offerQ}`;
        }
      } else {
        log(`window-stall guard for ${evt.contactId}: no slots inside stated window ${statedWindow.label} — flagging Troy, no stall`);
        return flagForTroy(evt.contactId, 'no-slots-in-window', statedWindow.label);
      }
    }

    // 11.96 — CONFIRMATION INVARIANT (Dec 12, 2026, Marcus Ricks):
    // a booking confirmation may only leave when a booking was
    // actually created in THIS invocation (booked=true, which every
    // path above now gates on the seller choosing the slot). Any
    // surviving all-set/booked claim without a booking — model
    // prose, a substituted confirmation, a future path — becomes an
    // offer of times, never a confirmation of an unpicked time.
    if (text && !booked && wf.claimsBooking(text)) {
      log(`confirmation invariant for ${evt.contactId}: booking claim without a booking in this run — offering times instead, seller-pick-gate v2`);
      text = existing.length
        ? noRescheduleAck(existing)
        : offerOrHandoff(slots, undefined, offerMax);
    }

    // 12 — send (never attempt an empty send: HL rejects it and the
    // silence looks exactly like a dead bot — Oct 24, 4:21 PM lesson)
    if (!text || !text.trim()) {
      // Last-resort empty-send guard: offer real times rather than a
      // deferral (Nov 9, Troy); the handoff question when none exist.
      text = offerOrHandoff(slots, undefined, offerMax);
    }
    // Dec 1, 2026, Michael Wilson — OFFER IDEMPOTENCY: the 1:53 PM
    // "okay" re-fired the byte-identical 1:51 PM offer ("That time
    // isn't open. Would today at 3:00, 3:30, or 4:00 PM work...") because
    // nothing remembered the offer had already been sent. A time offer
    // identical to one already sent in this thread is NEVER sent again —
    // the loop ends here and the lead hands off to Troy instead of
    // re-offering. A seller who declines, re-picks, or asks for the
    // times again is re-engaging, not looping — those still go out (see
    // offerAlreadySent).
    if (text && offerAlreadySent(text, history, inboundText)) {
      log(`duplicate-offer suppressed for ${evt.contactId} — identical offer already sent in this thread`);
      return flagForTroy(evt.contactId, 'duplicate-offer-suppressed');
    }
    // Dec 5, 2026 (David re-diagnosis) — PER-INBOUND pre-check: a
    // bot reply to THIS inbound already went out (replyTo link on a
    // history outbound), so generating + sending again would double
    // the seller even though the texts would differ. Catches the
    // late retries (sweep / diag replay) whose reply landed after
    // step 0.5's read; the send-time guard in CcClient.sendSms is
    // the race-proof layer for concurrent runs, whose reply is not
    // in history yet when this runs. Same flag as the identical-body
    // guard below — one visible outcome for Troy either way.
    if (inboundId && replyAlreadySentForInbound(inboundId, history)) {
      log(`duplicate-reply-inbound suppressed for ${evt.contactId} — a reply to this inbound already sent`);
      return flagForTroy(evt.contactId, 'duplicate-reply-suppressed');
    }
    // Dec 5, 2026, Janel Wilsey — DUPLICATE-REPLY IDEMPOTENCY
    // (same class as the offer guard above): a reply identical to
    // one already sent on this thread within 10 min is a racing
    // second run for a near-duplicate inbound, not a second message
    // the seller needs. Hands off to Troy instead of re-sending.
    // The send-time guard in CcClient.sendSms is the race-proof
    // layer; this catches the non-racing repeats with a visible
    // outcome. The suppressed-send check below covers the case
    // where history was loaded before the other run's reply landed.
    if (text && replyAlreadySent(text, history)) {
      log(`duplicate-reply suppressed for ${evt.contactId} — identical reply already sent in this thread`);
      return flagForTroy(evt.contactId, 'duplicate-reply-suppressed');
    }
    // Dec 11, 2026 (Christopher Suk) — ONE CLOSING MAX: two
    // different-worded closings went out same minute; identical-
    // text idempotency above cannot see that shape. A closing
    // when a closing already went out for this inbound, or within
    // the 10-min duplicate window, is never sent again.
    if (text && closingAlreadySent(text, history, Date.now(), inboundId)) {
      log(`duplicate-closing suppressed for ${evt.contactId} — a closing already sent, one closing max`);
      return flagForTroy(evt.contactId, 'duplicate-closing-suppressed');
    }
    try {
      const sent = await hl.sendSms({ contactId: evt.contactId, conversationId, message: text, fromNumber: replyFromNumber, replyTo: inboundId });
      if (sent && sent.suppressed) {
        if (sent.suppressedReason === 'dnd-sealed') {
          log(`send suppressed for ${evt.contactId} — DND/opt-out seal landed before send, zero reply after seal`);
          return respond(200, 'sealed-before-send');
        }
        log(`duplicate-reply suppressed for ${evt.contactId} — send-time guard stood down (already sent ${sent.id || 'unknown id'})`);
        return flagForTroy(evt.contactId, 'duplicate-reply-suppressed');
      }
    } catch (e) {
      log(`send failed for ${evt.contactId}: ${e.message}`);
      return respond(200, 'send-failed');
    }
    const outcome = cancelled ? 'cancelled-and-replied' : (booked ? (moved ? 'rescheduled-and-replied' : 'booked-and-replied') : 'replied');
    log(`outcome=${outcome} action=${result.action} booked=${booked} moved=${moved} cancelled=${cancelled}`);
    return respond(200, outcome);
  }

  return handle;
}

module.exports = { createHandler, parseEvent, createDedupe };
