/**
 * guards.js — the hard rules, enforced in code BEFORE any generation.
 *
 * From the build spec:
 *  - Opt-out / hostile / spam / wrong-number / not-an-owner → NO reply, ever.
 *    The handler sets DND + `dnc` tag via the API immediately.
 *  - DND contacts: never send. Checked on every inbound before generating.
 *  - Hours gate: no outbound outside 8 AM–9 PM America/New_York.
 *  - Mobile-only: never text a number flagged landline.
 *
 * Classification lessons baked in from the XLeads Ashley era:
 *  - Elongated spellings ("stooooop") must still read as opt-outs.
 *  - "Not selling" / "Not interested" ARE opt-outs (do-not-contact expressions,
 *    typos included; when in doubt, treat as rejection).
 */
'use strict';

const { extractMoneyFigures } = require('./wordfilter');
// booking.js requires nothing from guards.js — no import cycle.
const { resolveAvailabilityWindow, resolveNamedDay, findDatePick, parseTimeMentions, inWindowHour24 } = require('./booking');

/** Collapse elongated spellings: 3+ repeated letters → 1 ("stooop" → "stop"). */
function collapseElongated(text) {
  return text.replace(/([a-z])\1{2,}/gi, '$1');
}

/** Lowercase, collapse elongated spellings, trim punctuation for matching. */
function normalize(text) {
  return collapseElongated(String(text || '').toLowerCase()).trim();
}

// Single-word carrier opt-out keywords (whole message only).
const SINGLE_WORD_OPTOUT = new Set([
  'stop', 'end', 'quit', 'cancel', 'unsubscribe', 'stopall', 'revoke', 'optout', 'out',
]);

// Phrase patterns → opt-out. Tested against the normalized text.
const OPTOUT_PATTERNS = [
  /\bstop\b.*\b(text|texting|messag|contact|call)/,
  /\b(don'?t|do not|never)\b[^.]*\b(text|contact|call|message|bother)\b/,
  /\b(unsubscribe|opt[\s-]?out)\b/,
  /\b(remove|take)\b[^.]*\b(me|my number|this number)\b[^.]*\b(off|from|list)\b/,
  /\bleave me alone\b/,
  /\bnot interested\b/,
  /\bnot selling\b/,
  /\bno longer interested\b/,
  /\bstop texting\b/,
];

// Dec 12, 2026 — HARRIETT LUCAS (Indianapolis) "Lose my number OUT"
// drew NO seal: no pattern covered "lose my number", and OUT only
// seals as the entire message. Lose/delete/remove/erase/drop my|this
// number|info is a hard opt-out, with or without a trailing OUT/STOP.
// Benign negations stay live: "don't lose my number", "save my number".
const LOSE_NUMBER_RE = /\b(lose|delete|remove|erase|drop)\s+(my|this)\s+(number|info|information)\b/;
const LOSE_NUMBER_NEGATED_RE = /\b(don'?t|do not|never|not)\b[^.]{0,24}\b(lose|delete|remove|erase|drop)\s+(my|this)\s+(number|info|information)\b/;
function isLoseNumberOptOut(text) {
  if (!LOSE_NUMBER_RE.test(text)) return false;
  if (LOSE_NUMBER_NEGATED_RE.test(text) && !/\b(out|stop|unsubscribe)\s*[.!]*$/.test(text.trim())) return false;
  return true;
}

// Dec 12, 2026 — NANCY GAGLIANO (Birmingham, 4932 Avenue I) inbound
// 6:27 PM ET "I got your Nancy hanging !\n🛑" drew NO seal and no
// reply: every opt-out pattern is word-based, normalize() keeps the
// emoji but nothing matches it, and the bare-keyword check strips
// non-letters so the garbled words never equal a keyword. A stop
// sign / no-entry / prohibited emoji anywhere in the reply is a
// hard opt-out — the seller is saying STOP without the word.
// Benign emoji (👍, 🏠) never match.
// Dec 19, 2026 — SIETE SANDERS (Birmingham) inbound 1:28 PM ET
// "Dude stop" drew NO seal: bare "stop" only seals as the WHOLE
// message and every phrase pattern needs stop+text/call/contact.
// An imperative stop embedded in a short message ("dude stop",
// "please just stop", "stop it", "I said stop") is the same hard
// opt-out. Benign stop stays live: "stop by Saturday", "don't
// stop", "won't stop", "bus stop", "full stop", "where do we
// stop", "next stop" — negations, question starters, and noun
// modifiers before a trailing stop never seal.
const EMBEDDED_STOP_RES = [
  /\bstop\s+(it|now|already|please|dude|man|bro)\s*[.!]*$/,
  /\b(please|just|seriously|really)\s+(just\s+)?stop\s*[.!]*$/,
  /\b(i said|i told you( to)?|you need to|need to|have to|gotta|must)\s+(just\s+)?stop\s*[.!]*$/,
];
const EMBEDDED_STOP_DENY_PREV = new Set(['dont','wont','cant','couldnt','shouldnt','wouldnt','never','not','a','the','one','bus','full','next','last','first','pit','non','truck','rest','whistle','to']);
const EMBEDDED_STOP_DENY_FIRST = new Set(['when','where','what','why','how','do','does','did','can','could','will','would','should','is','are','if']);
function isEmbeddedStopOptOut(text) {
  if (EMBEDDED_STOP_RES.some((re) => re.test(text))) return true;
  const words = text.replace(/[^a-z' ]/g, ' ').split(/\s+/).filter(Boolean)
    .map((w) => w.replace(/'/g, ''));
  if (words.length < 2 || words.length > 4) return false;
  if (words[words.length - 1] !== 'stop') return false;
  if (EMBEDDED_STOP_DENY_FIRST.has(words[0])) return false;
  if (EMBEDDED_STOP_DENY_PREV.has(words[words.length - 2])) return false;
  return true;
}

const STOP_SIGN_RE = /🛑|⛔|🚫/u;
function isStopSignOptOut(rawText) {
  return STOP_SIGN_RE.test(String(rawText || ''));
}

// Wrong-number / not-an-owner patterns (no sold language — that lives in
// NOT_OWNER_SOLD_PATTERNS below so the not-sold-yet guard can suppress it).
const NOT_OWNER_PATTERNS = [
  // Dec 12, 2026 — MATTHEW LOCCI (Carolina) "Wrong #" drew no seal:
  // every pattern required "number" spelled out, so the # / num
  // abbreviations and bare "wrong person" matched nothing. Object
  // list stays narrow (number/#/num/person/guy) so "wrong price",
  // "that's wrong", and "wrong house?" stay live.
  /\bwrong\s*(?:#|num\b|number\b|person\b|guy\b)/,
  /\byou have the wrong\b/,
  /\byou (?:have|got|'ve got) the wrong\s*(?:#|num\b|number\b|person\b|guy\b)/,
  /\byou'?ve got the wrong (person|number)\b/,
  /\bnot (the )?owner\b/,
  /\bi (don'?t|do not) own\b/,
  /\bthis is not (my|the)\b[^.]*\b(place|house|property|number|num)\b/,
  /\bthis is not my\s*#/,
  /\bnot my (place|house|property|number|num)\b/,
  /\bnot my\s*#/,
  /\b(isn'?t|ain'?t) my\s*(?:#|num\b|number\b)/,
  /\bi rent\b[^.]*\bnot (the )?owner\b/,
  // Nov 6: Shelby Martinez "No longer my property" drew a bot reply —
  // the seller does not own it any more. Seals like any not-owner signal.
  /\bno longer (my|our|the) (property|house|place|home|condo|lot)\b/,
  // Nov 29: Sean Pumphrey "This isn't who you think it is and I don't
  // have any property on Surrey Ln" drew NO seal — neither half matched:
  // "isn't who you think it is" names no name, and "don't have any
  // property" is not "don't own". Both are wrong-person declarations.
  /\bthis isn'?t who you think it is\b/,
  /\b(don'?t|do not) have any (property|house|place|home)\b/,
];

// Sold language that still means "not an owner any more". Kept separate
// from NOT_OWNER_PATTERNS so a not-sold-yet negation can suppress exactly
// these — "I haven't sold it yet" must never seal a live seller.
const NOT_OWNER_SOLD_PATTERNS = [
  // NOTE: "the"/"my" are deliberately NOT bare objects here — "we sold
  // the car" must not seal. Property objects go through
  // SOLD_NOT_FOR_SALE_PATTERNS ("sold the house") instead.
  /\b(i|we) (already )?sold (it|that)\b/,
  /\b(it|the place|the house) (already )?sold\b/,
  /\balready sold\b/,
  /\bit'?s sold\b/,
  // Nov 6: Jamani Williams "That house has been sold" drew a bot reply —
  // "that house" and "has been sold" were both missing from the subjects
  // and verbs above. "It has been sold" is the same signal.
  /\b(that|this) (house|place|property|home|condo) (has been )?sold\b/,
  /\bit has been sold\b/,
];

// Negations: the seller has NOT sold (yet). Suppresses every sold pattern
// in this file — a seller who has not sold is still a prospect. Deliberately
// narrow: it never suppresses opt-out, hostile, spam, or wrong-number
// patterns, so "haven't sold yet, stop texting me" still seals as opt-out.
const NOT_SOLD_YET_PATTERNS = [
  /\bnot (yet )?sold\b/,
  /\b(haven'?t|hasn'?t|hadn'?t|have not|has not|never) sold\b/,
  /\bsold\b[^.]*\bnot yet\b/,
  // Nov 6: the "has been sold" patterns above need "been sold" negations
  // too — "never has been sold" / "has not been sold yet" are live sellers.
  /\bnever (has|have) been sold\b/,
  /\bnot (yet )?been sold\b/,
];

// Sold / not-for-sale family (Oct 28 Karla lesson): Karla Estala replied
// "I sold them" and NO pattern matched — "them" was missing from the old
// object list — so she was never sealed and the watchdog replied at
// 7:12 PM. Every pattern here silences + DNDs + dnc-tags like any opt-out.
// The bare "we sold" pattern is end-anchored on purpose: "we sold the car"
// must NOT match (see "I sold my car" negative case).
const SOLD_NOT_FOR_SALE_PATTERNS = [
  /\b(i|we) (already )?sold (them|this)\b/,
  /\bsold (the|my|this|that) (house|property|place|home|land|lot|condo|duplex|townhouse|townhome|trailer|unit|building)\b/,
  /\b(i|we) sold\s*[.!?]*$/,
  // Nov 11: Christopher Jarman "I sold last October" drew a bot reply —
  // a past-tense sold statement with a TIME phrase instead of an object
  // ("last October", "in June", "back in March") matched nothing. These
  // seal like sold. Narrow by construction: the time word must follow
  // "sold" (or "sold it/that") directly — "I sold my car last October"
  // and "I sold my truck yesterday" (vehicle object first) still stay
  // live, and "I sold my house last October" already seals via the
  // "sold my house" pattern above.
  /\b(i|we) (already )?sold (last|in|back in)\b/,
  /\b(i|we) (already )?sold (it|that|them|this) (last|in|back in)\b/,
  /\bsold (last|in) (january|february|march|april|may|june|july|august|september|october|november|december|spring|summer|fall|winter|year)\b/,
  /\bsold in (19|20)\d{2}\b/,
  /\bno longer selling\b/,
  /\bnot for sale\b/,
  /\bno\b[,.]?\s+(as\s+)?for sale\b/, // Oct 31: Alejandro Resendiz "No, as for sale" (broken English for "not for sale", Spanish speaker) drew a bot reply — seals like "not for sale".
  /\bno longer (for sale|on the market)\b/,
  // Nov 4: Donald Thompson "I have an offer of $90,000 that we will take in
  // December" — the seller ALREADY HAS an offer from someone else. The bot
  // misread $90,000 as his asking price and started offering appointment
  // times. "Have an offer" / "under contract" means the deal is gone —
  // seal like sold, never book.
  /\b(i|we) (already )?(have|got) (an?|another) offers?\b/,
  /\b(i|we)'ve (already )?(got|gotten|received) (an?|another) offers?\b/,
  // Dec 14, 2026 — Stephanie Crockett "I have an offer for 12k" plus a
  // back-to-back inbound race (send-time gate in cc-client.js). Bare
  // fragment forms seal too, start-anchored so "do you have an offer
  // for me" (asking US) stays live; "make me an offer" never matches.
  /^(already )?(have|got) (an?|another) offers?\b/,
  /\b(i|we) (already )?accepted (an?|the|another) offer\b/,
  /^(already )?accepted (an?|the|another) offer\b/,
  /\b(someone|somebody|another buyer|a buyer|an investor|they) offered\b/,
  /\boffered me\b/,
  /\bunder contract\b/,
  /\b(i|we)'?re (already )?(taking|accepting) an offer\b/,
];

// Deceased-owner reports: the seller (or a relative) is reporting a death.
// Narrow by construction — person-death phrasing only, never "the deal is
// dead" or "deadline". "Died laughing" is idiom, explicitly excluded.
// Dec 12, 2026 — JANE HAPPEL (Indianapolis): son Kevin texted "my mother
// has passed so there is need to stop by" and the bot replied asking for
// house pictures — "has passed" matched nothing ("passed away"/"has died"
// only). Person-subject passed/passed on/died now seals, plus generic
// "has passed (on)" with benign exclusions: "passed inspection", "time
// has passed", "passed by the house", "passed on the offer" stay live.
const DECEASED_PERSON = '(mom|dad|mother|father|husband|wife|brother|sister|son|daughter|grandmother|grandfather|grandma|grandpa|aunt|uncle|owner|parent|parents|spouse)';
const DECEASED_STRONG_PATTERNS = [
  /\bdeceased\b/,
  /\bpass(ed)? away\b/,
  new RegExp(`\\b(my|the|our|his|her|their) ${DECEASED_PERSON} (has |have |had )?(passed( away| on)?|died|is dead|is deceased)\\b`),
  new RegExp(`\\b${DECEASED_PERSON} (has |have |had )?(passed( away| on)?|died)\\b`),
  /\b(he'?s|she'?s|they'?re|he is|she is) dead\b/,
  /\b(he|she|they) (died|has died|have died|has passed( away| on)?|have passed( away| on)?|passed)\b/,
  /\bno longer with us\b/,
];
const DECEASED_GENERIC_PATTERNS = [
  /\b(has|have|had) passed( on)?\b/,
];
const DECEASED_EXCLUSIONS = [
  /\bdied laughing\b/,
  /\bpassed (the )?(inspection|test|exam)\b/,
  /\bpassed by\b/,
  /\b(time|deadline|date|inspection|test|exam|moment|opportunity|chance|law|bill|year|month|week|day)\b[^.]{0,24}\b(has|have|had) passed\b/,
  /\bpassed on (the|that|this|your) (house|deal|offer|property|place|home)\b/,
];

// Hostility: profanity / abuse directed at us. Small, deliberate lexicon.
const HOSTILE_PATTERNS = [
  /\bf+u+c+k+\b/,
  /\bpiss off\b/,
  /\b(bitch|asshole|a\*\*hole|dumb\s?ass|idiot|scumbag|shut up)\b/,
  /\b(go to hell|screw you|f off)\b/,
  /\bkiss my (ass\b|a\*\*)/, // Oct 28: Andre Powell "Kiss my ass" drew a watchdog reply because this phrase was missing — silence + DND, never a reply.
  /\b(tits|titties|boobs|nudes)\b/, // Oct 28: Nicholas Whisenant "show me your titties" drew no guard action — sexual harassment silences + DNDs like any hostile inbound.
  /\b(pussy|dick|cock|cocksucker)\b/,
  /\bshow me your (tits|titties|boobs|pussy|ass)\b/,
  /\bsuck my (dick|cock)\b/,
  /\bblow ?job\b/,
  /\b(sue you|report you|you'?re harassing|harassing me)\b/, // legal/report threats → silence + DND per hardening. NOTE: "is this a scam/fraud?" is skepticism (KB 6), NOT hostility — deliberately not matched here.
  // Dec 11, 2026: Peter Beruk (Carolina) "Any further messages result
  // in your agreeing to $5,000 USD payments, due within 10 days. Have
  // a good day." drew no reply (good) but NO seal — no pattern covered
  // further-contact threats or payment demands. Threat + further
  // contact = seal. Bare "my lawyer/attorney" was REMOVED from the
  // pattern above the same day: a seller whose attorney handles
  // closing is a live deal, not hostility — lawyer mentions seal only
  // in threat context below.
  /\bany (further|more|additional) (messages?|texts?|calls?|contact|communication)\b/,
  /\b(further|additional) (messages?|texts?|calls?|contact)\b[^.]*\b(result|agree|charge|fee|payment|legal|lawyer|attorney|sue|court)\b/,
  /\bagree(ing|s|d)? to (pay|a? ?\$)/,
  /\$\s?[\d,]+[^.]*\bper (message|text|call)\b/,
  /\b(charge|bill) you\b[^.]*\b(per|for (each|every)|message|text)\b/,
  /\bcease and desist\b/,
  /\bcease (all )?(contact|communication|messaging|texting|calling)\b/,
  /\bthis is harassment\b/,
  /\bstop harassing\b/,
  /\b(i|we)('ll| will) sue\b/,
  /\b(lawsuit|legal action)\b[^.]*\b(against|if|you)\b/,
  /\bmy (lawyer|attorney) (will|is going to) (contact|call|send|file|sue|deal with (you|this)|be in touch)\b/, // "my attorney will handle closing" stays live
  /\bhear from my (lawyer|attorney)\b/,
  /\b(contacting|calling|getting) my (lawyer|attorney)\b/,
  /\b(lawyer|attorney) will (contact|call|be in touch)\b/,
  /\breport (you|this number|this) to\b/,
  /\bfk\b/, // Nov 11: Rolando Mendoza "Fk" (one-word abbreviated profanity rejection, Nov 4) drew a bot reply — "fk" is profanity, not a word. Seals like any hostile inbound.
  // Nov 11: Carroll Scott "Who in the hell do you think you are addressing
  // me last name only?" (Nov 4) drew a bot reply — angry, personal
  // hostility, not a question to answer. Narrow: the "who do you think
  // you are" / "how dare you" phrasings only; a plain "Who are you?"
  // (asking who we are) still proceeds.
  /\bwho (in the )?hell do you think you are\b/,
  /\bwho do you think you are\b/,
  /\bhow dare you\b/,
];

// Spam signals: a message is spam when it carries >= 2 signals (or 1 strong one).
const SPAM_STRONG = [
  /\b(crypto|bitcoin|forex)\b.*\b(invest|profit|earn)/i,
  /\byou('ve| have) (won|been selected)\b/i,
  /\bclaim your (prize|reward|money)\b/i,
  /\bwork from home\b.*\$\s?\d/i,
];
const SPAM_SIGNALS = [
  /https?:\/\//gi,
  /\b(bit\.ly|tinyurl|t\.co|rb\.gy|shorturl)\b/gi,
  /\$\s?\d{2,}[\d,.]*/g,
  /\b(prize|jackpot|lottery|winner|free money|gift card)\b/gi,
  /\b(viagra|casino|betting bonus|loan approved|you qualify)\b/gi,
  /[A-Z]{12,}/g, // long shouting runs
];

// Dec 10, 2026 audit: "don't call me before eleven" is a TIME WINDOW,
// not an opt-out (Troy rule). A don't-call/text clause bounded by
// before/until/after + a time/daypart must not seal. Any other
// opt-out language in the same message still seals.
const TIME_WINDOW_RESTRICTION = /\b(don'?t|do not|never|no)\b[^.]*\b(call|text|contact|message|ring|phone)\b[^.]*\b(before|until|after|till)\b[^.]*\b(\d{1,2}(:\d{2})?\s*([ap]\.?m\.?)?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|noon|midnight|morning|afternoon|evening|night|tomorrow|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/;
function isOnlyTimeWindowRestriction(text) {
  if (!TIME_WINDOW_RESTRICTION.test(text)) return false;
  const rest = text.replace(TIME_WINDOW_RESTRICTION, ' ');
  return !/\b(stop|unsubscribe|leave me alone|not interested|not selling|remove me|delete my)\b/.test(rest)
    && !/\b(don'?t|do not|never)\b[^.]*\b(text|contact|call|message|bother)\b/.test(rest);
}
// Dec 13, 2026 — CYNTHIA DICKSON (Carolina, 1314 S Creek Rd):
// inbound 8:55 AM ET "Why don't you call 7742006867" was sealed as
// opt-out — the don't-call pattern read the SUGGESTION "why don't
// you call [number]" as the PROHIBITION "don't call". She was asking
// for a call, not refusing one. A why-don't-you / why-not call|text
// suggestion clause is stripped before the opt-out patterns run, so
// it proceeds as a callback-number request. The clause stops at a
// comma/semicolon so trailing opt-out language still seals, and a
// clause carrying stop/never/unsubscribe (or bare "again"/"ever"
// with no number — "why don't you call me again" stays conservative)
// is never stripped. True prohibitions ("don't call me", "do not
// text this number", "never call again", "don't you call me again")
// have no "why" and seal exactly as before.
const CALLBACK_SUGGESTION_RES = [
  /\bwhy\s+(?:don'?t|do not)\s+you\s+(?:call|text|message|contact|ring|phone)\b[^.,?!;]*/g,
  /\bwhy\s+not\s+(?:call|text|message|contact|ring|phone)\b[^.,?!;]*/g,
];
function stripCallbackSuggestion(text) {
  let out = text;
  for (const re of CALLBACK_SUGGESTION_RES) {
    out = out.replace(re, (clause) => {
      if (/\b(stop|never|unsubscribe|leave me alone|not interested|not selling)\b/.test(clause)) return clause;
      const hasNumber = /\d{7,}|(?:\d{3}[-. ]){2}\d{4}/.test(clause);
      if (!hasNumber && /\b(again|ever)\b/.test(clause)) return clause;
      return ' ';
    });
  }
  return out;
}
function isOptOut(rawText) {
  const text = normalize(rawText);
  if (!text) return false;
  const bare = text.replace(/[^a-z]/g, '');
  if (SINGLE_WORD_OPTOUT.has(bare)) return true;
  if (isStopSignOptOut(rawText)) return true;
  if (isEmbeddedStopOptOut(text)) return true;
  if (isLoseNumberOptOut(text)) return true;
  if (isOnlyTimeWindowRestriction(text)) return false;
  return OPTOUT_PATTERNS.some((re) => re.test(stripCallbackSuggestion(text)));
}

// Hard opt-outs: explicit do-not-contact language. These seal even
// when the same message offers another property — compliance beats
// the deal. Soft declines ("not interested", "not selling") are NOT
// hard: "not selling that one but my other house I would" is a live
// seller redirecting to a different house (Dec 8, 2026, Maher
// Qashou family), not an opt-out.
const HARD_OPTOUT_PATTERNS = [
  /\bstop\b.*\b(text|texting|messag|contact|call)/,
  /\b(don'?t|do not|never)\b[^.]*\b(text|contact|call|message|bother)\b/,
  /\b(unsubscribe|opt[\s-]?out)\b/,
  /\b(remove|take)\b[^.]*\b(me|my number|this number)\b[^.]*\b(off|from|list)\b/,
  /\bleave me alone\b/,
  /\bstop texting\b/,
];
function isHardOptOut(rawText) {
  const text = normalize(rawText);
  if (!text) return false;
  const bare = text.replace(/[^a-z]/g, '');
  if (SINGLE_WORD_OPTOUT.has(bare)) return true;
  if (isStopSignOptOut(rawText)) return true;
  if (isEmbeddedStopOptOut(text)) return true;
  if (isLoseNumberOptOut(text)) return true;
  if (isOnlyTimeWindowRestriction(text)) return false;
  return HARD_OPTOUT_PATTERNS.some((re) => re.test(stripCallbackSuggestion(text)));
}

// Dec 12, 2026 — JOYCE GRIMES (Indianapolis): "Never heard of you or
// the address" drew a re-pitch, then "Im not joyce" drew a queued
// "Sorry about that — wrong number on my end" and NO seal. Root
// cause: the identity patterns required a CAPITALIZED name
// ("I'm not Justin") — lowercase "im not joyce" (no apostrophe)
// matched nothing, and "never heard of you" had no pattern at all.
// Identity denial is a CLEAR wrong-person declaration: silence +
// seal, never a sorry-queued reply, never a re-pitch. The name slot
// is case-insensitive with a stopword list so live-seller lines stay
// live: "I'm not sure / ready / home / busy / local", "I'm not
// selling" (opt-out's own bucket), any -ing verb ("not renting"),
// "this is not correct", "not now / not yet".
const IDENTITY_DENIAL_STOPWORDS = new Set([
  'sure', 'interested', 'listed', 'married', 'divorced', 'retired',
  'employed', 'ready', 'available', 'home', 'there', 'here',
  'able', 'happy', 'aware', 'familiar', 'certain', 'convinced', 'opposed',
  'in', 'a', 'an', 'the', 'that', 'this', 'it', 'my', 'your', 'now',
  'yet', 'today', 'tomorrow', 'really', 'very', 'so', 'too', 'just',
  'even', 'still', 'anymore', 'longer', 'for', 'at', 'on', 'with',
  'about', 'against', 'comfortable', 'willing', 'gonna', 'supposed',
  'allowed', 'busy', 'free', 'around', 'local', 'nearby', 'far', 'close',
  'mad', 'angry', 'upset', 'worried', 'concerned', 'bothered', 'offended',
  'impressed', 'satisfied', 'pleased', 'glad', 'sorry', 'afraid', 'scared',
  'nervous', 'correct', 'right', 'true', 'fair', 'good', 'bad', 'ok',
  'okay', 'fine', 'enough', 'one', 'all', 'any', 'much', 'many', 'very',
]);
function identityNameSlot(word) {
  if (!word || word.length < 2) return false;
  if (IDENTITY_DENIAL_STOPWORDS.has(word)) return false;
  if (/ing$/.test(word)) return false; // not selling/renting/moving...
  return true;
}
function isIdentityDenial(rawText) {
  const text = normalize(rawText);
  if (!text) return false;
  if (/\bnever heard of (you|that|the|this|him|her|them)\b/.test(text)) return true;
  if (/\b(i )?(don'?t|do not) know you\b/.test(text)) return true;
  if (/\bnot me\b/.test(text)) return true;
  if (/\bnot (the one|who you'?re looking for|the person you)\b/.test(text)) return true;
  if (/\b(doesn'?t|don'?t|do not) live here\b/.test(text)) return true;
  if (/\bno longer (live|lives|living) here\b/.test(text)) return true;
  let m = text.match(/\b(?:i'?m|i am|im) not ([a-z]+)\b/);
  if (m && identityNameSlot(m[1])) return true;
  m = text.match(/\bthis is not ([a-z]+)\b/);
  if (m && identityNameSlot(m[1])) return true;
  m = text.match(/\b(?:my )?name(?:'s| is)? not ([a-z]+)\b/);
  if (m && identityNameSlot(m[1])) return true;
  m = text.match(/^\s*(?:no|nope|nah)[,.]?\s+not ([a-z]+)\b/);
  if (m && identityNameSlot(m[1])) return true;
  m = text.match(/^\s*not ([a-z]+)\s*[.!]*$/);
  if (m && identityNameSlot(m[1])) return true;
  return false;
}

function isNotOwner(rawText) {
  const text = normalize(rawText);
  // Explicit wrong-person declaration with a capitalized name, tested on the
  // RAW text (normalize() lowercases, which would erase the signal).
  // Oct 29 Justin Smith lesson: "I'm not Justin 🤣" kept the bot chatting
  // with a wrong number for three more turns — this seals it instead.
  // Lowercase "i'm not sure" / "i'm not interested" must NOT match.
  if (/\b[iI](?:'?m| am) not [A-Z][a-z]{1,}\b/.test(String(rawText || ''))) return true;
  // Third-person wrong-name declaration: "This is not Carrie" — the Oct 29
  // Carrie Garris lesson. Bot apologized instead of sealing. Capitalized
  // name required so "this is not my house" / "this is not correct" pass
  // through to their own patterns (or proceed).
  if (/\b[tT]his is not [A-Z][a-z]{1,}\b/.test(String(rawText || ''))) return true;
  if (isIdentityDenial(rawText)) return true;
  if (NOT_OWNER_PATTERNS.some((re) => re.test(text))) return true;
  // A not-sold-yet seller is still a prospect: suppress only the sold
  // patterns, never the wrong-number patterns above.
  if (NOT_SOLD_YET_PATTERNS.some((re) => re.test(text))) return false;
  return NOT_OWNER_SOLD_PATTERNS.some((re) => re.test(text));
}

// Nov 9, 2026, Charday Cooke round 2 — CLEAR wrong-person declarations:
// an explicit statement that the texter is not the owner / not the named
// person / the property is not theirs. These ALWAYS seal, even in a live
// negotiation — they mean the deal is with the wrong human. Everything
// else in the wrong-number family is a BARE "wrong number" (below).
function isClearWrongPerson(rawText) {
  const raw = String(rawText || '');
  if (/\b[iI](?:'?m| am) not [A-Z][a-z]{1,}\b/.test(raw)) return true;
  if (/\b[tT]his is not [A-Z][a-z]{1,}\b/.test(raw)) return true;
  const text = normalize(rawText);
  if (isIdentityDenial(rawText)) return true;
  if (/\byou have the wrong person\b/.test(text)) return true;
  if (/\byou'?ve got the wrong person\b/.test(text)) return true;
  // Dec 12, 2026 (Matthew Locci): bare "wrong person" and
  // "not my #/num/number" are clear wrong-person declarations —
  // they seal even in a live negotiation, unlike bare
  // "wrong number/#" frustration below.
  if (/\bwrong (person|guy)\b/.test(text)) return true;
  if (/\bnot my (number|num)\b/.test(text)) return true;
  if (/\bnot my\s*#/.test(text)) return true;
  if (/\b(isn'?t|ain'?t) my\s*(?:#|num\b|number\b)/.test(text)) return true;
  if (/\bthis is not my\s*(?:#|num\b|number\b)/.test(text)) return true;
  if (/\bnot (the )?owner\b/.test(text)) return true;
  if (/\bi (don'?t|do not) own\b/.test(text)) return true;
  if (/\bthis is not (my|the)\b[^.]*\b(place|house|property)\b/.test(text)) return true;
  if (/\bnot my (place|house|property)\b/.test(text)) return true;
  // Nov 29: Sean Pumphrey — "This isn't who you think it is" names no
  // name and "I don't have any property on Surrey Ln" is not "don't own",
  // but both are clear wrong-person declarations. They seal, even in a
  // live negotiation — never the bare-"wrong number" frustration path.
  if (/\bthis isn'?t who you think it is\b/.test(text)) return true;
  if (/\b(don'?t|do not) have any (property|house|place|home)\b/.test(text)) return true;
  if (/\bi rent\b[^.]*\bnot (the )?owner\b/.test(text)) return true;
  if (/\bno longer (my|our|the) (property|house|place|home|condo|lot)\b/.test(text)) return true;
  return NOT_OWNER_SOLD_PATTERNS.some((re) => re.test(text));
}

// A BARE "wrong number": the two-word phrase (or "you have the wrong
// number") with NO clear wrong-person declaration attached. In a live
// negotiation this is frustration at the bot's own bad offers — it flags
// Troy, it never seals. First-reply bare "wrong number" (no prior
// engagement) still seals via the handler's negotiation check.
const BARE_WRONG_NUMBER_PATTERNS = [
  /\bwrong number\b/,
  // Dec 12, 2026 (Matthew Locci "Wrong #"): abbreviations ride the
  // same bare path — first reply seals, live-negotiation
  // frustration flags Troy instead of sealing.
  /\bwrong\s*(?:#|num\b)/,
  /\byou have the wrong number\b/,
  /\byou (?:have|got|'ve got) the wrong\s*(?:#|num\b|number\b)/,
  /\byou'?ve got the wrong number\b/,
];
function isBareWrongNumber(rawText) {
  const text = normalize(rawText);
  if (!BARE_WRONG_NUMBER_PATTERNS.some((re) => re.test(text))) return false;
  return !isClearWrongPerson(rawText);
}

// Nov 9, Charday Cooke round 2: the thread shows a LIVE negotiation when
// a prior inbound stated an availability window, discussed a price, or
// named a time. A bare "wrong number" after that is frustration at the
// bot's own bad offers — it flags Troy, it never seals. Engagement is
// deliberately over-inclusive: a stranger's "wrong number" that happens
// to mention a time costs Troy one flag to clear; sealing a live seller
// costs the deal.
const TIME_MENTION_PATTERNS = [
  /\b\d{1,2}:\d{2}\s*([ap])\.?m\.?\b/i, // "5:30 pm"
  /\b\d{1,2}:\d{2}\b/, // "5:30"
  /\b\d{1,2}\s*([ap])\.?m\.?\b/i, // "9 am"
  /\b(at|around|about)\s+\d{1,2}\b/i, // "call me at 5"
];
function threadShowsNegotiation(history) {
  const inbounds = (history || []).filter((m) => m && m.direction === 'inbound' && m.body);
  return inbounds.some((m) => {
    const body = String(m.body);
    if (resolveAvailabilityWindow(body)) return true;
    if (/\$\s?[\d,]+/.test(body)) return true;
    return TIME_MENTION_PATTERNS.some((re) => re.test(body));
  });
}

// LISTED-PROPERTY seal (Nov 6, 2026, Troy — Connor Mullen lesson): the
// seller sent a Zillow homedetails link for 7736 Pennycroft Dr and the
// bot replied TWICE — first the "Zillow's never been inside" objection
// line, then a condition probe. A seller sending their listing means the
// property is LISTED (LISTED-FIRST hard lock: pass immediately, no offer,
// no chase). The bot must NEVER respond: total silence + DND + dnc,
// sealed like sold. The link alone is the signal — Troy: "Seller send
// the link that mean this is listed."
//
// Listing-site links seal on their own — no negation can unsend a link.
const LISTED_LINK_PATTERNS = [
  /(zillow|realtor|redfin|trulia|homes)\.com/i,
  /homedetails/i, // Zillow /homedetails/ path
];

// Current-state "listed" phrasing. Narrow by construction: "Zillow says
// it's worth more" (a valuation objection, live) has no ".com" and no
// listed/listing word, so it still proceeds to the model; "my friend is
// a realtor" is advice, not a listing; "are you a realtor?" is a
// question about us, not a listing.
//
// Dec 4, 2026 (Paul, Madison Ave, Indianapolis — Troy: "get that fixed
// immediately"): "Has been listed for 399k but willing to negotiate"
// matched NOTHING below and the bot offered call times on a LISTED
// property. The hole was two missing shapes: the present-perfect
// "been listed" ("has/have/had been listed") and "listed for/at/on"
// (a price or venue follows the verb). Both are now patterns, plus the
// first-person "we/I listed it" and "just/got listed" siblings —
// every shipped listed fix closed one phrasing while a sibling stayed
// open, so the siblings ship with it this time. The "willing to
// negotiate" tail cannot override: no negation pattern matches it, and
// isListed() returns true on the whole message regardless of the tail.
const LISTED_PATTERNS = [
  /\bit'?s (already )?listed\b/,
  /\bis listed\b/,
  /\balready listed\b/,
  /\bbeen listed\b/,
  /\bwas listed\b/,
  /\blisted (with|by|through|for|at|on)\b/,
  /\b(we|i|they|he|she) listed\b/,
  /\bjust listed\b/,
  /\bgot listed\b/,
  /\bin the listing\b/,
  /\b(the|my|our|this|that) listing\b/,
  /\blisting (says|shows|has|states)\b/,
  /\bon the market\b/,
  // Dec 10, 2026 (WILLIAMSMAR RE1 LLC, Indianapolis): "is on listing
  // MLS" matched NOTHING — "on listing" and the MLS shapes were both
  // missing — so the bot politely closed TWICE (11:19 + 11:20 AM) with
  // no seal. An MLS/listing disclosure is a listed disclosure: seal
  // like sold, silence after (one polite close MAX, and the standing
  // listed doctrine is zero). Siblings ship together, per the Dec 4
  // Paul lesson.
  /\bon (the )?(listing|mls)\b/,
  /\blisting mls\b/,
  /\bmls listing\b/,
  /\bin (the )?mls\b/,
  /\bmy (realtor|real estate agent|listing agent)\b/,
  /\bour realtor\b/,
  /\bthe listing agent\b/,
  // Dec 22, 2026 (Marina Graeve, 1110 Busac Ave Jax — listed $225K):
  // "it's for sale" matched NOTHING above, so Amber pitched a listed
  // house. Declarative current-state for-sale = likely listed: seal.
  // FSBO / not-yet / no-longer forms stay live via NOT_LISTED_YET
  // below; a question ("is it for sale?") does not match word order.
  /\b(it'?s|it is|this is|that is|the house is|house is|the home is|home is|the property is|property is|place is) (already |now |currently )?for sale\b/,
  /\balready (up )?for sale\b/,
  /\bup for sale\b/,
  /\bfor sale (with|through|by) (a |an |the )?(realtor|real estate agent|listing agent|agent|broker)\b/,
  /\bfor sale on (the )?(mls|zillow|realtor|redfin|trulia)\b/,
  /^\s*(yes[,. ]*)?for sale[.!]*$/,
];

// Not-listed-yet negations: the seller has NOT listed (yet) — still a
// prospect. Deliberately narrow, same shape as NOT_SOLD_YET_PATTERNS:
// it never suppresses opt-out, hostile, spam, or wrong-number patterns.
// The "(been )?" keeps the new "been listed" pattern from sealing a
// seller who has NOT listed: "hasn't been listed" / "not been listed
// yet" / "never been listed" must all stay live (Dec 4, 2026, Paul fix).
const NOT_LISTED_YET_PATTERNS = [
  /\bnot (yet )?(been )?listed\b/,
  /\b(haven'?t|hasn'?t|have not|has not|never) (been )?listed\b/,
  /\bnot on the market\b/,
  // Dec 10, 2026: the new MLS shapes need their negations too —
  // "not on MLS" / "isn't on the listing" / "never been on MLS" are
  // live sellers, never seals.
  /\bnot (yet )?(on|in) (the )?(listing|mls|market)\b/,
  /\b(haven'?t|hasn'?t|have not|has not|never|isn'?t|is not|aren'?t|ain'?t) (been )?(on|in) (the )?(listing|mls|market)\b/,
  /\bno longer (listed|on (the )?(listing|mls|market))\b/,
  /\b(will|going to|gonna|plan to|want to|thinking of|thinking about|trying to)\s+list(ing)?\b/,
  // For-sale siblings that stay live (Dec 22, 2026 Marina fix): FSBO
  // is a prospect, not a listing; not/no-longer/not-yet for sale and
  // future intent ("will be for sale", "thinking of putting it up
  // for sale") are live sellers. "Not for sale" still seals via the
  // sold-not-for-sale bucket in classifyInbound, just not as listed.
  /\bfor sale by owner\b/,
  /\bfsbo\b/,
  /\b(not|isn'?t|is not|no longer|never been|hasn'?t been|haven'?t been) (yet )?(up )?for sale\b/,
  /\b(will be|going to be|gonna be|put|putting|list it|listing it)\b[^.]{0,30}\bfor sale\b/,
];

function isListed(rawText) {
  const text = normalize(rawText);
  if (LISTED_LINK_PATTERNS.some((re) => re.test(text))) return true;
  if (NOT_LISTED_YET_PATTERNS.some((re) => re.test(text))) return false;
  return LISTED_PATTERNS.some((re) => re.test(text));
}

// AUCTION-EQUIVALENT seal (Dec 11, 2026, DONNA PARKER, Carolina):
// "House is up for public bids at Pitt County Courthouse" drew a
// qualifying reply, then "Brother wouldn't agree to selling" drew
// another. A house up for public bids / courthouse auction / upset
// bid / foreclosure sale is LISTED-equivalent — the sale is already
// in a public process, not ours to chase: silence + DND like listed.
// Narrow by construction: bare "courthouse" (records, deed, works
// there), bare "foreclosure" (distress — a live lead), a past
// foreclosure-sale PURCHASE, and asking what an upset bid is all
// stay live. A cancelled/called-off sale is a live seller again.
const AUCTION_PATTERNS = [
  /\bup for (public )?(bids?|bidding|auction)\b/,
  /\b(public bids?|public bidding)\b[^.]*\b(courthouse|county|house|property)\b/,
  /\b(house|property|home|place|it) is\b[^.]*\b(public bids?|auction)\b/,
  /\bcourthouse\b[^.]*\b(auction|sale|bids?|bidding)\b/,
  /\b(auction|bids?|bidding)\b[^.]*\bcourthouse\b/,
  /\bupset bids?\b/,
  /\bupset bidding\b/,
  /\bforeclosure (sale|auction)\b/,
  /\b(sale|auction) date\b[^.]*\bforeclosure\b/,
  /\bscheduled for (a )?(foreclosure|auction|tax sale|sheriff'?s sale|trustee sale)\b/,
  /\b(sheriff'?s sale|trustee sale|tax sale|tax auction)\b/,
  /\b(going|goes|went) (up )?for auction\b/,
  /\bselling (it |the house |the property )?at auction\b/,
  /\bauction (date|sale) (is|was|on)\b/,
];
const AUCTION_EXCLUSIONS = [
  /\b(auction|sale|bids?|bidding)\b[^.]*\b(cancelled|canceled|called off|stopped|dropped)\b/,
  /\b(cancelled|canceled|called off)\b[^.]*\b(auction|sale|foreclosure)\b/,
  /\bno longer\b[^.]*\b(up for|auction|bids?|foreclosure sale)\b/,
  /\bnot (going|up) for (auction|bids?)\b/,
  /\b(bought|purchased|got it|picked it up)\b[^.]*\b(foreclosure|auction|courthouse|tax sale)\b/,
  /^\s*(what|how|can you explain|do you know what)\b[^.]*\b(upset bid|public bid|foreclosure sale)\b/,
  /\bcourthouse (records?|deed|documents?|paperwork)\b/,
];
function isAuctionSale(rawText) {
  const text = normalize(rawText);
  if (AUCTION_EXCLUSIONS.some((re) => re.test(text))) return false;
  return AUCTION_PATTERNS.some((re) => re.test(text));
}

// CO-OWNER / FAMILY WON'T AGREE seal (Dec 11, 2026, Donna Parker):
// "Brother wouldn't agree to selling" — a co-owner or family member
// who will not agree to sell means there is no sale to qualify:
// silence + DND. Narrow: the family/co-owner subject AND a refusal
// AND a sell/agree/sign object must all be present. "Brother is
// co-owner and agrees", "need to talk to my brother", "brother
// hasn't agreed yet" (pending, not refused) all stay live.
const COOWNER_SUBJECT = '(?:brother|sister|mom|dad|mother|father|husband|wife|son|daughter|co-?owner|other owner|partner|family|heir|heirs|sibling|siblings)';
const COOWNER_NO_AGREE_PATTERNS = [
  new RegExp('\\b' + COOWNER_SUBJECT + '\\b[^.]*\\b(wouldn\'?t|would not|won\'?t|will not|doesn\'?t|does not|didn\'?t|did not|refuses?|refused|isn\'?t going to|not going to|ain\'?t)\\b[^.]*\\b(agree|sell|sign|consent|approve|let (me|us) sell)\\b'),
  new RegExp('\\b' + COOWNER_SUBJECT + '\\b[^.]*\\b(said no|saying no|says no)\\b[^.]*\\b(sell|selling|sale)\\b'),
  /\b(family|heirs|siblings|co-?owners)\b[^.]*\b(can'?t|cannot|couldn'?t|don'?t|do not|won'?t|wouldn'?t)\b[^.]*\bagree\b/,
  /\bwe (can'?t|cannot|couldn'?t|don'?t|do not) agree\b[^.]*\b(sell|selling|sale)\b/,
  new RegExp('\\b' + COOWNER_SUBJECT + '\\b[^.]*\\b(won\'?t|wouldn\'?t|will not|would not|refuses? to|refused to)\\b[^.]*\\bsign\\b'),
];
function isCoOwnerNoAgree(rawText) {
  const text = normalize(rawText);
  return COOWNER_NO_AGREE_PATTERNS.some((re) => re.test(text));
}

// WORKING-WITH-SOMEONE seal (Dec 11, 2026, CHRISTOPHER SUK, Birmingham):
// "I'm in the process of working with someone" drew THREE bot closing
// replies (two same minute, third answering a Like reaction), no seal.
// A seller already working with another buyer/agent/wholesaler is
// have-offer-equivalent: the deal is spoken for — silence + DND like
// have-offer/under-contract, never a closing, never qualifying.
// Narrow by construction: first-person subject (or an explicit
// buyer/agent object) required, so "my brother is working with me on
// selling" stays live; repairs/contractor/attorney work stays live
// ("working with someone on repairs"); "not/no longer working with
// anyone" is a live seller again; a question aimed at us ("are you
// working with someone?") stays live.
const WORKING_WITH_PATTERNS = [
  /\b(i'?m|i am|we'?re|we are|i|we)\b[^.]*\b(in the process of|already|currently|now)?\s*working with (someone|somebody|another|a buyer|an agent|a realtor|a real estate agent|a wholesaler|an investor|a company|a person|them)\b/,
  /\b(in the process of|already|currently) working with\b/,
  /\bworking with (another|someone else|a different) (buyer|agent|realtor|wholesaler|investor|company|person)?\b/,
  /\bin (the )?process with (someone|somebody|another|a buyer|an agent|a realtor|a wholesaler|an investor)\b/,
  /\b(already )?(in talks|talking|negotiating|in negotiations) with (someone|somebody|another|a buyer|an agent|a realtor|a wholesaler|an investor)\b/,
  /\b(i|we) (already )?have (someone|somebody|a buyer|another buyer)\b[^.]*\b(working|buying|interested|on it|lined up)\b/,
  // Dec 14, 2026: plain "I have a buyer already" is spoken-for too.
  /\b(i|we) (already )?have a buyer( already)?\b/,
  /\b(there'?s|there is) already (a buyer|someone|somebody)\b/,
  /\bsomeone else is (buying|taking) (it|the house|the property)\b/,
  /\banother (buyer|investor|wholesaler) is (buying|taking|working)\b/,
  /\b(i|we) (already )?(signed|signing) (up )?with (someone|somebody|another|a realtor|an agent|a buyer|a wholesaler|an investor|a company)\b/,
  /\bunder contract with (someone|somebody|another|a buyer)\b/,
];
const WORKING_WITH_EXCLUSIONS = [
  /\b(not|no longer|never|isn'?t|aren'?t|ain'?t|don'?t|do not|didn'?t|stopped|quit|fell through|backed out)\b[^.]*\bworking with\b/,
  /\bworking with\b[^.]*\b(on (the )?(repairs?|roof|hvac|plumbing|electric|electrical|renovation|remodel|cleaning|cleanup|yard|lawn|painting|flooring|kitchen|bathroom)|contractor|handyman|roofer|plumber|electrician|cleaner|mover|attorney|lawyer|title company)\b/,
  /\bworking with (a|my|our|the) (contractor|handyman|roofer|plumber|electrician|cleaner|mover|attorney|lawyer|title company|brother|sister|mom|dad|mother|father|husband|wife|son|daughter|family)\b/,
  /^\s*(are|were|do|did|would|can|could|is|was)\b[^.]*\bworking with\b/,
  /\bworking with (me|us)\b/,
];
function isWorkingWithSomeone(rawText) {
  const text = normalize(rawText);
  if (WORKING_WITH_EXCLUSIONS.some((re) => re.test(text))) return false;
  return WORKING_WITH_PATTERNS.some((re) => re.test(text));
}

/**
 * Established listed seal (Dec 10, 2026, WILLIAMSMAR RE1 LLC): the
 * seller already disclosed listed/MLS in an EARLIER turn and the bot
 * already answered it (the polite close) — any further inbound seals
 * (DND + dnc, silence), never a second closing. This is the backstop
 * for a close that slipped out before the seal landed; first
 * detection stays with classifyInbound (step 6). Carve-outs mirror
 * classifyInbound: offering their OWN other property, or saying the
 * place is no longer / not listed, is a live seller — never sealed
 * on the old disclosure.
 */
function establishedListedSeal(history, currentText) {
  const earlier = earlierInboundBodies(history);
  // Dec 11, 2026 (Donna Parker): an earlier auction-equivalent or
  // co-owner-won't-agree disclosure is established the same way —
  // any further inbound seals, never a second qualifying reply.
  if (!earlier.some((t) => isListed(t) || isAuctionSale(t) || isCoOwnerNoAgree(t) || isWorkingWithSomeone(t))) return false;
  const current = normalize(currentText);
  if (NOT_LISTED_YET_PATTERNS.some((re) => re.test(current))) return false;
  if (AUCTION_EXCLUSIONS.some((re) => re.test(current))) return false;
  // Dec 11, 2026 (Christopher Suk): "no longer working with them /
  // not working with anyone" after an old disclosure is a live
  // seller again — never sealed on the stale disclosure.
  if (/\b(not|no longer|never|isn'?t|aren'?t|ain'?t|don'?t|do not|didn'?t|stopped|quit|fell through|backed out)\b[^.]*\bworking with\b/.test(current)) return false;
  if (/\b(fell through|backed out|deal (is )?dead|no longer (under contract|with them))\b/.test(current)) return false;
  if (detectOwnOtherProperty(currentText)) return false;
  return true;
}

function isSoldNotForSale(rawText) {
  const text = normalize(rawText);
  if (NOT_SOLD_YET_PATTERNS.some((re) => re.test(text))) return false;
  return SOLD_NOT_FOR_SALE_PATTERNS.some((re) => re.test(text));
}

function isDeceased(rawText) {
  const text = normalize(rawText);
  if (/\bdied laughing\b/.test(text) && !DECEASED_STRONG_PATTERNS.some((re) => re.test(text.replace(/\bdied laughing\b/g, ' ')))) return false;
  // Strong person-death phrasing seals regardless of benign "passed"
  // language elsewhere in the message ("time has passed since mother
  // died" is still a death report). Benign passed-phrases are stripped
  // first so "mother passed inspection / passed by the house / passed
  // on the offer" never reads as a death.
  const cleaned = text
    .replace(/\bpassed (the )?(inspection|test|exam)\b/g, ' ')
    .replace(/\bpassed by\b/g, ' ')
    .replace(/\bpassed on (the|that|this|your) (house|deal|offer|property|place|home)\b/g, ' ');
  if (DECEASED_STRONG_PATTERNS.some((re) => re.test(cleaned))) return true;
  if (DECEASED_EXCLUSIONS.some((re) => re.test(text))) return false;
  return DECEASED_GENERIC_PATTERNS.some((re) => re.test(text));
}

// Dec 12, 2026 (Troy, 12:19 PM ET): a deceased report gets ONE human
// condolence, then the seal — never sales language, never a second
// message. Exact text Troy approved; mirrored in cc-bot-hook.js (the
// adapter seals DECEASED before the bot brain runs, so it owns the
// live send; handler.js covers the direct/HL path).
const CONDOLENCE_TEXT = "I'm so sorry for your loss. I'll make sure we don't reach out again. Take care.";
// Exactly-once check against thread history (handler shape:
// {direction, body}). A prior outbound carrying the condolence text
// means it already went out — never send a second.
function condolenceAlreadySent(history) {
  return (Array.isArray(history) ? history : []).some(
    (m) => m && m.direction === 'outbound' && String(m.body || '').trim() === CONDOLENCE_TEXT
  );
}

function isHostile(rawText) {
  const text = normalize(rawText);
  return HOSTILE_PATTERNS.some((re) => re.test(text));
}

function isSpam(rawText) {
  const text = String(rawText || '');
  if (SPAM_STRONG.some((re) => re.test(text))) return true;
  let signals = 0;
  for (const re of SPAM_SIGNALS) {
    const matches = text.match(re);
    if (matches) signals += matches.length >= 2 ? 2 : 1;
    if (signals >= 2) return true;
  }
  return false;
}

/* ── Rejection silence rule (Nov 3, 2026, Troy) ────────────────────────
 * A plain rejection ("No", "Not interested") is not an opt-out, not hostile,
 * not wrong-number — but the seller is done. Total silence, same as opt-out.
 * The Nov 3 lesson: 4 violations in one day (William Holmes, James Hopkins,
 * Sabrina Ratcliff, Artist Montgomery) — the bot kept replying after "No"
 * because classifyInbound had no rejection check. This seals it.
 */
const BARE_NO_PATTERNS = [
  /^\s*no+\s*[.!]*\s*$/i,                    // "No", "No.", "Nope", "Nah"
  /^\s*nope\s*[.!]*\s*$/i,
  /^\s*nah\s*[.!]*\s*$/i,
  // Dec 15, 2026 (NIDIA MARTINEZ, Carolina): "Not really" answering
  // the sell-interest ask drew a referral question instead of a
  // seal. Same context rule as bare "No": cold / sell-interest /
  // statement seals silent; a factual answer ("Is it vacant?" ->
  // "Not really") stays live.
  /^\s*(no[,\s]+)?not really\s*[.!]*\s*$/i,
  // Dec 15, 2026 (DAWNETIA BOUKNIGHT, Carolina): "Not now" drew a
  // goodbye reply and stayed unsealed. Same context rule as bare No.
  /^\s*(no[,\s]+)?not now\s*[.!]*\s*$/i,
];

// The rest of the rejection family seals on the words alone — no context
// needed ("not interested", "don't want to sell", "not anytime soon").
const REJECTION_PATTERNS = [
  // Dec 15, 2026 (Troy): seller "No I am renting it out. I am the
  // owner" drew an Amber reply — renting it out = not selling, seal.
  /\b(i'?m|i am|we'?re|we are)\s+renting\s+(it|this|the house|the property)?\s*out\b/i,
  /\brenting\s+(it|this)\s+out\b/i,
  /\bnot interested\b/i,
  // Dec 19, 2026 (MARIA LANGSTON, Indianapolis): bare "No interest"
  // was not DND-sealed — family had "not interested" but not the
  // noun form. "No/zero interest" seals; finance talk ("no interest
  // rate/loan/payment") stays live. Conditional firm-price carve-out
  // ("no interest unless 300k") already handled above.
  /\b(no|zero) interest\b(?!\s+(rate|rates|loan|mortgage|payment|payments|charge|charges)\b)/i,
  /\bnot any ?time soon\b/i,              // Nov 6, Johnny Wynne: "Not anytime soon. We love it too!" drew a reply — a soft rejection is still a rejection
  /\bno thanks?\b/i,
  /\bno thank you\b/i,
  /\bi'?m not interested\b/i,
  /\bdon'?t (want|need) (it|this|your)\b/i,
  // Nov 7, Nancy Wise: "I don't want to sell it" drew December booking
  // times — the list had no "don't want to sell" pattern. The whole
  // "don't want to sell" family seals as a rejection. The negation is
  // required, so plain interest ("want to sell", "thinking of selling")
  // still proceeds.
  /\b(don'?t|do not|dont)\s+(want\s+to|wanna)\s+sell\b/i,
  // Dec 2, Sammy (1967 Wexford Ln, (252) 767-7707): "It is mine but we
  // arent looking to sale" drew a walkaway reply and NO seal — the family
  // caught "not looking to sell" but not the aren't/ain't contraction
  // ("aren't/arent/ain't looking to sell"), the noun form ("looking to
  // sale"), or the never / no-longer negations. The negation is required,
  // so plain interest ("looking to sell", "thinking of selling") still
  // proceeds.
  /\b(not|aren'?t|ain'?t|never|no longer)\s+(looking|lookin|planning)\s+to\s+(sell|sale)\b/i,
  // Dec 2: "not gonna sell" (no "to") missed while "not going to sell"
  // sealed — the "to" is optional in the spoken form.
  /\bnot\s+(going|gonna)\s+(to\s+)?sell\b/i,
  // Dec 2: "I'll never sell" / "I'm never selling this house" are
  // rejections — but "never sell ... for <price>" is a firm-price
  // statement for the walkaway path, not a seal, so the rest of the
  // sentence must not carry a "for" (price condition) or a reflexive
  // ("ourselves"/"myself" = won't undersell).
  /\bnever\s+sell(ing)?\b(?![^.!?]*\b(for|ourselves|myself)\b)/i,
  /\bleave me alone\b/i,
  /\bstop (bothering|contacting) me\b/i,
];

/* ── Bare-"No" question-context exemption (Nov 11, 2026 — Gatlin gap) ──
 * A bare "No" is only an answer when the last outbound message asked a
 * yes/no question ("Do you still owe anything?" → "No"). Without that
 * context it is a fragment — "No" after a statement ("Got it, thanks")
 * or a wh-question ("What price are you thinking?") is not a rejection
 * of selling, and sealing it (DND + dnc) runs a live seller off. So a
 * bare "No"/"Nope"/"Nah" seals ONLY when the last outbound asked a
 * yes/no question; otherwise it proceeds to the model. No outbound in
 * history (or no history at all) = no question = no seal: fail open.
 * Gatlin himself is covered twice: his "No" DID answer a yes/no
 * question, so this exemption alone would still seal him — but the
 * appointment-reply check (past appointment → total silence, no DND)
 * runs before every guard seal and protects him there.
 *
 * A yes/no question is the last "?"-terminated sentence of the last
 * outbound message starting with an auxiliary/modal (do/does/is/are/
 * can/could/will/would/should/have/has/...) or a yes/no opener
 * (want/wanna/need/any). "What price are you thinking?" starts with
 * "what" → not yes/no. "Would Monday at 9 work?" starts with "would"
 * → yes/no (a "No" there seals, as before). Only the LAST question
 * counts: "Do you still owe anything? What price are you thinking?"
 * ends on a wh-question, so a "No" after it does not seal. */
const YES_NO_STARTERS = new Set([
  'am', 'are', 'is', 'was', 'were', 'do', 'does', 'did',
  'can', 'could', 'will', 'would', 'shall', 'should',
  'may', 'might', 'have', 'has', 'had',
  'want', 'wanna', 'need', 'any',
]);

function lastOutboundAskedYesNoQuestion(history) {
  const msgs = Array.isArray(history) ? history : [];
  for (let i = msgs.length - 1; i >= 0; i--) {
    const m = msgs[i];
    if (!m || m.direction !== 'outbound' || !m.body) continue;
    const questions = String(m.body).match(/[^.!?]*\?/g);
    if (!questions || !questions.length) return false;
    const lastQ = questions[questions.length - 1].trim().toLowerCase();
    const first = (lastQ.split(/\s+/)[0] || '')
      .replace(/[^a-z']/g, '')
      .replace(/n't$/, '');
    return YES_NO_STARTERS.has(first);
  }
  return false;
}

function isBareNo(rawText) {
  const text = normalize(rawText);
  if (!text) return false;
  return BARE_NO_PATTERNS.some((re) => re.test(text));
}

/* ── Bare-"No" cold-first-reply rule (Dec 11, 2026 — Steven Turner) ──
 * Steven Turner (Carolina) answered the cold first text with a bare
 * "No" at 11:14 AM and was still unsealed ~16 minutes later, while
 * "Not for sale" and "Stop" the same hour sealed correctly. Why: the
 * Nov 11 exemption above seals a bare "No" ONLY when the last
 * outbound asked a yes/no question — and NONE of the five cold
 * first-text variants passes that test (A/B/D carry no question at
 * all; C's "quick question — is {{address}} still yours?" starts
 * with the seller's name; E's "Open to a quick chat about it?"
 * starts with "open"). So a bare "No" to a cold text NEVER sealed.
 *
 * Context is the signal, not the outbound's grammar:
 *  - FIRST inbound ever (no prior inbound in history) after our
 *    cold text = refusal of the pitch itself. Seal, whatever the
 *    template's phrasing.
 *  - Mid-conversation (prior inbound engagement exists): a bare
 *    "No" is usually an ANSWER, not a refusal — "Is it listed?" /
 *    "Do you still owe anything?" (Gatlin) → "No" must NOT seal a
 *    live seller. It seals only when the last outbound question was
 *    itself the sell-interest ask ("Would you consider selling?",
 *    "Open to a quick chat about selling?") — there "No" refuses
 *    the deal, not a fact.
 *  - No history supplied / no outbound in history = no context =
 *    fail open, exactly as before. */
// "chat"/"talk" alone are NOT sell-interest: "Would Monday at 9 work
// for a quick chat?" is a time offer — declining a time is not
// declining the deal. The ask must name selling / an offer / numbers.
const SELL_INTEREST_QUESTION = /\b(sell|selling|offer|consider|interested|open to|numbers)\b/;

function lastOutboundQuestionText(history) {
  const msgs = Array.isArray(history) ? history : [];
  for (let i = msgs.length - 1; i >= 0; i--) {
    const m = msgs[i];
    if (!m || m.direction !== 'outbound' || !m.body) continue;
    const questions = String(m.body).match(/[^.!?]*\?/g);
    if (!questions || !questions.length) return null;
    return questions[questions.length - 1].trim().toLowerCase();
  }
  return null;
}

function bareNoSeals(history, rawText) {
  if (!Array.isArray(history) || !history.length) return false;
  const hasOutbound = history.some((m) => m && m.direction === 'outbound' && m.body);
  if (!hasOutbound) return false;
  // Dec 11, 2026 (Ronald Kelly, Birmingham): the handler loads history
  // AFTER the webhook lands, so the triggering "No" itself is normally
  // the trailing inbound in history. Counting it as "prior inbound
  // engagement" dropped every cold first reply into the
  // mid-conversation branch, where variants A/B/C/D (no sell-interest
  // question) proceeded unsealed — only variant E ("Open to a quick
  // chat about it?") sealed, by accident. The Steven Turner regression
  // fed history WITHOUT the current inbound, so it never saw this.
  // Exclude one trailing inbound matching the triggering text; any
  // OTHER inbound is real prior engagement.
  const msgs = history.filter((m) => m && m.body);
  const last = msgs[msgs.length - 1];
  const excludeIdx = (last && last.direction === 'inbound'
    && normalize(last.body) === normalize(rawText))
    ? msgs.length - 1 : -1;
  const priorInbound = msgs.some((m, i) => i !== excludeIdx && m.direction === 'inbound');
  if (!priorInbound) return true; // cold first reply = refusal
  const q = lastOutboundQuestionText(history);
  // Dec 15, 2026 (PAUL SPEARS, Indianapolis, 9435 Northeastern Ave):
  // plain "No" drew "Thanks for letting me know, PAUL..." and no seal.
  // Mid-conversation, a bare "No" seals UNLESS it answers a live
  // factual / price / time question ("Is it listed?", "Do you owe
  // anything?", "What price...?", "Would Monday at 9 work?"). No
  // question on the last outbound (statement/intro/close) = the "No"
  // refuses the pitch itself — seal, zero reply. Sell-interest asks
  // seal as before.
  if (!q) return true;
  if (SELL_INTEREST_QUESTION.test(q)) return true;
  const LIVE_ANSWER_QUESTION = /^(what|how|when|where|who|why)\b|\b(listed|realtor|owe|mortgage|loan|owner|own it|tenants?|occupied|vacant|roof|hvac|condition|repairs?|work for|work\?|monday|tuesday|wednesday|thursday|friday|saturday|sunday|tomorrow|morning|afternoon|evening|\d{1,2}(:\d{2})?\s*(am|pm))\b/;
  return !LIVE_ANSWER_QUESTION.test(q);
}

/* ── Leading-"No" sentence rejection (Dec 11, 2026 — Leo Jolly) ────
 * Leo Jolly (Carolina), mid-conversation 2:35 PM: "No and I quote:
 * I'm Amber with Direct Property Buyers - a local team that works
 * directly with owners around here." — mocking the bot's own intro
 * back at it. Not a bare "No" (sentence attached), no rejection
 * phrase, so the bot re-pitched twice; sealed only at 2:36 PM on
 * "No take me off the list". A leading No/Nope/Nah followed by
 * quote/mock/rhetorical-rejection context is the same refusal as a
 * plain "No" with the reason attached — seal on the words alone.
 * Factual leading-No answers carry none of these triggers and stay
 * live: "No, the roof is new", "No, I own it free and clear",
 * "No tenants, vacant", "No, it is not listed", "No, I don't owe
 * anything", "No, why do you ask — what are you offering?" */
const LEADING_NO_REJECTION_PATTERNS = [
  // Quoting / mocking the bot back: "No and I quote: ...",
  // "No, I quote ...", "No — quoting you: ...", "No, your words".
  /^(no+|nope|nah)\b[^.!?]*\b(i quote|quoting you|quote:|your words|you said it yourself)\b/,
  // Rhetorical dismissal: "No, why would I...", "why would anyone".
  /^(no+|nope|nah)\b[^.!?]*\bwhy would (i|anyone|anybody|we)\b/,
  /^(no+|nope|nah)\b[^.!?]*\bwhat makes you think\b/,
  // Leading No + refusal object (not factual "I'm not listed" /
  // "I don't owe anything"): not selling/interested/thinking,
  // don't want/need to sell, never selling.
  /^(no+|nope|nah)\b[^.!?]*\b(not|never|ain'?t|aren'?t)\s+(selling|interested|thinking|looking|planning|considering)\b/,
  /^(no+|nope|nah)\b[^.!?]*\b(don'?t|do not|dont|won'?t|will not)\s+(want|need|plan|intend)\b[^.!?]*\b(sell|selling|offer|chat|talk|numbers)\b/,
  /^(no+|nope|nah)\b[^.!?]*\b(not for sale|leave me alone|take me off|remove me|go away|quit (texting|calling|bothering)|stop (texting|calling|bothering|contacting)|how did you get my (number|info)|this is (a )?scam|spam)\b/,
  // "No and ..." + hostile/dismissive continuation (factual
  // "No and it's vacant" has no trigger and stays live).
  /^(no+|nope|nah)\s+and\b[^.!?]*\b(don'?t|do not|never|quit|stop|leave|remove|bother|texting|calling)\b/,
];

function isLeadingNoRejection(rawText) {
  const text = normalize(rawText);
  if (!text) return false;
  if (LEADING_NO_REJECTION_PATTERNS.some((re) => re.test(text))) return true;
  // Leo's other 2:35 PM line, no leading No: rhetorical
  // "Why would I be thinking about the place on reedy branch" —
  // same dismissal, seals on its own. A genuine "why would I sell
  // to you instead of listing?" negotiation question names the
  // alternative; the thinking-about-the-place form does not.
  if (/^why would i be thinking about\b/.test(text)) return true;
  return false;
}

function isRejection(rawText, history) {
  const text = normalize(rawText);
  if (!text) return false;
  // Bare "No" needs the conversation context (see above); everything
  // else in the family seals on the words alone.
  if (isBareNo(rawText)) return bareNoSeals(history, rawText);
  if (isLeadingNoRejection(rawText)) return true;
  return REJECTION_PATTERNS.some((re) => re.test(text));
}

/* ── Absurd-price silence rule (Oct 30, 2026, Troy) ────────────────────
 * Victoria Roberts lesson: "$500,000 and we have a deal" drew continued
 * engagement (a condition probe, then a timeline probe) instead of
 * disengagement. When the seller names an asking price more than
 * ABSURD_PRICE_MULTIPLE × the MAO on file, the bot goes completely
 * silent — no reply, no walkaway message, no nurture tag. The contact is
 * tagged `absurd-price` for reporting.
 * FAIL-SAFE: with no MAO on file (missing/zero/unknown) the rule NEVER
 * fires — the bot cannot judge absurdity without numbers. This preserves
 * the standing rule "never claim too far apart with no MAO/LAO on file".
 * Between 1× and 2× MAO the walkaway-nurture path is unchanged. */

/** Ask multiple of MAO above which the bot goes totally silent. Tunable. */
const ABSURD_PRICE_MULTIPLE = 2.0;

/**
 * Absolute dollar figure at or above which the bot goes totally silent,
 * even with no MAO on file (Nov 3, 2026, Troy: "Seller said one million
 * the bot still reply"). Troy's ceiling is $350K ARV — a half-million
 * ask is absurd on its face. Tunable.
 */
const ABSURD_PRICE_ABSOLUTE = 500000;

/**
 * True when the inbound names a price with firm / non-negotiable language.
 * (Nov 3, 2026, Troy: "some seller say 300k thats what I want nothing less".)
 * $300K isn't absurd like $1M, but "nothing less" means they're not negotiating —
 * the bot should gracefully bow out, not keep probing. Requires BOTH a money
 * figure AND firm language. The walkaway message comes from the prompt's
 * WALKAWAY TRAP section.
 *
 * (Nov 11, 2026, Troy: "$70K, not a penny less" kept getting probed and
 * could book — the seller wants to sell but doesn't need to sell, so any
 * appointment is a waste of time. The old patterns had no "penny" match
 * at all. New patterns below: penny/cent, won't budge, not moving on
 * price, don't need to sell, bottom line, price is the price.)
 */
// Firm / non-negotiable language. Tested against the lowercased text.
const FIRM_PRICE_PATTERNS = [
  /\bnothing\s+less\b/,
  /\bfirm\b/,
  /\bfinal\s+(price|offer|number)\b/,
  /\btake\s+it\s+or\s+leave\s+it\b/,
  /\bnon[-\s]?negotiable\b/,
  /\bnot\s+negotiable\b/,
  /\bthat'?s\s+(what\s+i\s+want|my\s+price)\b/,
  /\bmy\s+price\s+is\b/,
  /\bi\s+want\s+.*\bfor\s+it\b/,
  /\bdon'?t\s+(bother|waste).*lower\b/,
  /\bno\s+lowball/,
  // Nov 11: "not a penny less" / "not one penny less" / "not a cent less"
  /\bnot\s+(a\s+|one\s+)?(penny|cent)\s+(less|more)\b/,
  // Nov 11: "won't budge" / "will not budge" / "not budging"
  /\b(won'?t|will\s+not)\s+budge\b/,
  /\bnot\s+budging\b/,
  // Nov 11: "not moving on the price" / "not moving on my price"
  /\bnot\s+moving\s+on\s+(the\s+|my\s+)?price\b/,
  // Nov 11: "don't need to sell" — wants to sell, doesn't need to
  /\b(don'?t|do\s+not)\s+need\s+to\s+sell\b/,
  // Nov 11: "that's my bottom line" / "bottom line is"
  /\bthat'?s\s+my\s+bottom\s+line\b/,
  /\bmy\s+bottom\s+line\b/,
  /\bbottom\s+line\s+is\b/,
  // Nov 11: "price is the price"
  /\bprice\s+is\s+the\s+price\b/,
];

// Conditional-gate firm price (Dec 18, 2026 — Chad Roland): the seller
// gates CONTINUING the conversation on one number — "continue only if
// there is a 300k offer, if not then no" matched NO firm pattern, so
// Amber asked about repairs instead of walking away. A money figure
// (required separately, same as every firm pattern) plus condition
// language tied to that figure/offer is firm: only if/with/for <money>,
// unless <money>, don't contact unless, otherwise/if-not-then no.
// The condition must be tied to the money or carry an explicit
// rejection tail — a plain price mention ("I'd take 300k"), a price
// question ("thinking around 150k, what can you do?", "can you do
// 300k?"), and a non-price condition ("only if it's after 5, asking
// 300k" — money outside the conditional clause window) stay live.
// Tested against the lowercased text. MONEY = $300,000 / $300k / 300k /
// 300 grand forms.
const CONDITIONAL_MONEY = String.raw`(?:\$\s?\d[\d,]*(?:\.\d+)?\s?(?:k|grand|thousand|million|m)?\b|\b\d+(?:\.\d+)?\s?(?:k|grand)\b)`;
const CONDITIONAL_FIRM_PRICE_PATTERNS = [
  // "continue only if there is a 300k offer" / "only with a $300k
  // offer" / "will only sell for 300k" / "only interested if you can
  // do 300k" — money must sit inside the conditional clause (<=36
  // chars after the gate word), so a time/logistics condition with a
  // price mentioned later in the message does not seal.
  new RegExp(String.raw`\bonly\s+(?:interested\s+|continue\s+|talk\s+|sell\s+|deal\s+)?(?:if|with|for|at)\b[^.,?!]{0,36}?` + CONDITIONAL_MONEY),
  // "only contact/text/call me if ..." (money anywhere in the burst).
  /\bonly\s+(?:contact|text|call|message|reach\s+out)\b[^.?!]{0,40}?\b(?:if|with|when)\b/,
  // "don't contact me unless ..." / "never text me unless ..."
  // (money anywhere in the burst).
  /\b(?:don'?t|do\s+not|never)\s+(?:contact|text|call|message|reach\s+out)\b[^.?!]{0,30}?\bunless\b/,
  // "not interested unless it's 300k" / "unless you can do $300k" /
  // "unless 300k" — the unless clause itself must carry the money,
  // so "unless you want photos first, it's 300k" stays live.
  new RegExp(String.raw`\bunless\s+(?:it'?s|it\s+is|you\s+(?:can|will|are|have|bring|pay|do|offer)|there'?s|there\s+is|the\s+(?:offer|price)\s+is|i\s+get|we\s+get)\b[^.,?!]{0,30}?` + CONDITIONAL_MONEY),
  new RegExp(String.raw`\bunless\s+` + CONDITIONAL_MONEY),
  // "not interested unless ..." (money anywhere in the burst).
  /\b(?:not\s+interested|no\s+interest)\b[^.?!]{0,24}?\bunless\b/,
  // Explicit rejection tails (money anywhere in the burst):
  // "300k, otherwise no" / "if not then no" / "if not, no".
  /\botherwise\s+(?:no\b|not\s+interested|don'?t\b|no\s+thanks)/,
  /\bif\s+not\b[,.]?\s*(?:then\s+)?no\b/,
  // "if you can't do 300k then no" / "if you can't, don't contact me"
  /\bif\s+you\s+can'?t\b[^.?!]{0,36}?\b(?:then\s+no|no\b|don'?t\b|not\s+interested)/,
  // "300k or nothing" / "$300k or no deal"
  new RegExp(CONDITIONAL_MONEY + String.raw`\s+or\s+(?:nothing|no\s+deal|forget\s+it|i\s+walk)\b`),
];

/** True when the text names a money figure ($70,000 or 70k). */
function hasMoneyFigure(rawText) {
  const figures = extractMoneyFigures(rawText);
  if (figures.length) return true;
  // Also catch k-suffix without $ sign ("300k") — extractMoneyFigures needs the $.
  return /\b\d+(?:\.\d+)?k\b/.test(String(rawText).toLowerCase());
}

/** True when the text carries conditional-gate language (above). */
function hasConditionalFirmLanguage(rawText) {
  return CONDITIONAL_FIRM_PRICE_PATTERNS.some((p) => p.test(String(rawText).toLowerCase()));
}

/** True when the text carries firm / non-negotiable language. */
function hasFirmLanguage(rawText) {
  return FIRM_PRICE_PATTERNS.some((p) => p.test(String(rawText).toLowerCase()))
    || hasConditionalFirmLanguage(rawText);
}

function isFirmPrice(rawText) {
  return hasMoneyFigure(rawText) && hasFirmLanguage(rawText);
}

/**
 * True when the text is a conditional-gate firm price (Chad Roland,
 * Dec 18): money figure + condition language. The handler gives this
 * family one walkaway AND an immediate seal (DND + dnc) — the seller
 * explicitly gated further contact on a number we are not meeting,
 * so unlike a plain firm price there is no nurture tail.
 */
function isConditionalFirmPrice(rawText) {
  return hasMoneyFigure(rawText) && hasConditionalFirmLanguage(rawText);
}

/** Burst version: money in any message, gate language in any message. */
function isConditionalFirmPriceBurst(bodies) {
  const list = Array.isArray(bodies) ? bodies : [bodies];
  return list.some((t) => hasMoneyFigure(t)) && list.some((t) => hasConditionalFirmLanguage(t));
}

/**
 * Burst version of isFirmPrice (Nov 11, 2026, Troy): the price and the
 * firm language may sit in DIFFERENT messages of one unanswered burst
 * ("$70k" then "not a penny less"). True when ANY message in `bodies`
 * names a money figure AND ANY message (same or different) carries firm
 * language. The money figure is still required — firm language alone
 * ("not a penny less" with no price anywhere) stays live.
 */
function isFirmPriceBurst(bodies) {
  const list = Array.isArray(bodies) ? bodies : [bodies];
  return list.some((t) => hasMoneyFigure(t)) && list.some((t) => hasFirmLanguage(t));
}
function isAbsurdPrice(rawText, mao, opts) {
  const branches = absurdPriceBranches(rawText, mao);
  // Guardrail toggles (Nov 27, 2026 — Conversation AI screen): the two
  // branches are separately toggleable. `big-ask` gates the absolute
  // $500K+ gate (digit, word and k/grand forms); `over-mao` gates the
  // relative >2x-MAO gate. No opts (or neither set false) = the
  // long-standing behavior, byte-for-byte.
  const bigAskOn = !opts || opts.bigAsk !== false;
  const overMaoOn = !opts || opts.overMao !== false;
  return (bigAskOn && branches.absolute) || (overMaoOn && branches.relative);
}

/**
 * Which absurd-price branch(es) a text hits, before any toggle is
 * applied: { absolute, relative }. `absolute` is the $500K+ gate —
 * digit figures at/above ABSURD_PRICE_ABSOLUTE, or the word forms
 * ("one million", "five hundred thousand", "billion"). `relative` is
 * the > ABSURD_PRICE_MULTIPLE × MAO gate (needs a real MAO). The
 * handler uses this to name the bypassed guardrail in its log when a
 * toggle is OFF and the rule would otherwise have fired.
 */
function absurdPriceBranches(rawText, mao) {
  const text = String(rawText || '');
  const wordMillion = /\b(one|two|three|four|five|six|seven|eight|nine|ten|a|an|\d+(?:\.\d+)?)\s*million\b/i.test(text);
  const wordBillion = /\bmillion\b.*\bbillion\b|\bbillion\b/i.test(text);
  const wordHundredThousand = /\b(five|six|seven|eight|nine)\s+hundred\s+thousand\b/i.test(text);
  const figures = extractMoneyFigures(text);
  const ask = figures.length ? Math.max(...figures) : null;
  return {
    absolute: wordMillion || wordBillion || wordHundredThousand
      || (ask !== null && ask >= ABSURD_PRICE_ABSOLUTE),
    relative: ask !== null && Number.isFinite(mao) && mao > 0
      && ask > ABSURD_PRICE_MULTIPLE * mao,
  };
}

/**
 * Classify an inbound message.
 * Returns { verdict: 'silence-dnd', category } for the five no-reply buckets,
 * or { verdict: 'proceed' }.
 * `history` is the thread ({ direction, body }, chronological) — needed
 * only for the bare-"No" context rule (Nov 11 Gatlin gap; Dec 11, 2026
 * Steven Turner cold-first-reply fix): a bare "No" as the first inbound
 * after our cold text seals as a refusal; mid-conversation it seals only
 * when the last outbound question was the sell-interest ask itself.
 * Callers without history get the fail-open behavior (bare "No" proceeds);
 * every other guard is context-free and unaffected.
 * `opts` carries the Conversation AI guardrail toggles (Nov 27, 2026):
 * opts.optout === false skips ONLY the opt-out check, opts.listed ===
 * false skips ONLY the listed check. Every other bucket (wrong-number /
 * not-owner, sold / not-for-sale, deceased, hostile, spam, rejection)
 * has no toggle and always applies. No opts = the long-standing
 * behavior, byte-for-byte.
 */
// SMS REACTIONS (Nov 4, 2026, Eric Kinsey lesson): iMessage-style "Liked"
// reactions arrive as inbound SMS like 'Liked "You're all set..."'. They
// are NOT messages needing a reply — the watchdog must never treat them
// as unanswered inbound. Returns true for reaction-style messages.
const REACTION_PATTERNS = [
  // Dec 11, 2026 (Christopher Suk): the third bot closing answered a
  // Like reaction. The old patterns only knew straight quotes —
  // curly quotes, "Reacted 👍 to ...", emoji-only, and a bare
  // "Like" all proceeded, AND the handler ignored the 'silence'
  // verdict entirely (fixed in handler step 6). Siblings ship
  // together. A tapback verb still needs a quoted message / image /
  // end-of-message after it, so "Loved the house, want to sell"
  // and "I liked your offer" stay live.
  /^\s*(liked|loved|laughed at|emphasized|disliked|questioned)\s+["'“”‘’]/i,
  /^\s*(liked|loved|laughed at|emphasized|disliked|questioned)\s+(an?|the|this|your)\s+(image|photo|picture|message|text)\b/i,
  /^\s*(like|liked|loved|love it|thumbs up|tapback)\s*[.!]*$/i,
  /^\s*reacted\b[^.]*\bto\b/i, // 'Reacted 👍 to "message text"'
  /^\s*reacted with\b/i,
];

function isReaction(rawText) {
  const raw = String(rawText || '').trim();
  if (!raw) return false;
  const text = normalize(raw);
  if (REACTION_PATTERNS.some((re) => re.test(text))) return true;
  // Emoji-only tapback (👍, ❤️, 😂, 👍🏽): pictographs + joiners /
  // variation selectors / whitespace, nothing else. A lone "?" or
  // "$" has no pictograph and stays live.
  if (/^[\p{Extended_Pictographic}\uFE0F\u200D\u{1F3FB}-\u{1F3FF}\s]+$/u.test(raw)
    && /\p{Extended_Pictographic}/u.test(raw)) return true;
  // Emoji + quoted message: '👍 "message text"'
  if (/^\p{Extended_Pictographic}[\uFE0F\u200D\p{Extended_Pictographic}]*\s+["'“”‘’]/u.test(raw)) return true;
  return false;
}

function classifyInbound(rawText, history, opts) {
  // Stop-sign emoji seals BEFORE the reaction branch: a bare 🛑 is
  // emoji-only, so isReaction would silence it without the DND seal
  // (Nancy Gagliano family, Dec 12, 2026).
  if ((!opts || opts.optout !== false) && isStopSignOptOut(rawText)) return { verdict: 'silence-dnd', category: 'opt-out' };
  if (isReaction(rawText)) return { verdict: 'silence', category: 'reaction' };
  // Own other property (Dec 8, 2026, Maher Qashou): declining the
  // texted house while offering their OWN other property is a live
  // seller, not an opt-out / sold / rejection — "not selling that
  // one but my other house on 5th Ave I would" must reach the
  // engage-and-book path (handler 8.64), never seal. Hard opt-out
  // language, hostility, deceased, spam, and listed signals in the
  // same message still seal exactly as before.
  if (detectOwnOtherProperty(rawText)
    && !isHardOptOut(rawText)
    && !isHostile(rawText)
    && !isDeceased(rawText)
    && !isSpam(rawText)
    && !isListed(rawText)
    && !isAuctionSale(rawText)
    && !isCoOwnerNoAgree(rawText)
    && !isWorkingWithSomeone(rawText)
    && !isIdentityDenial(rawText)) {
    return { verdict: 'proceed' };
  }
  if ((!opts || opts.optout !== false) && isOptOut(rawText)) return { verdict: 'silence-dnd', category: 'opt-out' };
  if (isNotOwner(rawText)) return { verdict: 'silence-dnd', category: 'wrong-number-or-not-owner' };
  if (isSoldNotForSale(rawText)) return { verdict: 'silence-dnd', category: 'sold-not-for-sale' };
  if ((!opts || opts.listed !== false) && isListed(rawText)) return { verdict: 'silence-dnd', category: 'listed' };
  if ((!opts || opts.listed !== false) && isAuctionSale(rawText)) return { verdict: 'silence-dnd', category: 'auction-sale' };
  if (isCoOwnerNoAgree(rawText)) return { verdict: 'silence-dnd', category: 'co-owner-no-agree' };
  if (isWorkingWithSomeone(rawText)) return { verdict: 'silence-dnd', category: 'working-with-someone' };
  if (isDeceased(rawText)) return { verdict: 'silence-dnd', category: 'deceased' };
  if (isHostile(rawText)) return { verdict: 'silence-dnd', category: 'hostile' };
  if (isSpam(rawText)) return { verdict: 'silence-dnd', category: 'spam' };
  if (isRejection(rawText, history)) return { verdict: 'silence-dnd', category: 'rejection' };
  return { verdict: 'proceed' };
}

/**
 * True when the HighLevel contact is DND for SMS purposes: the global flag,
 * or the SMS channel itself. Deliberately NOT "any channel": the API can
 * carry stale per-channel states the UI never shows — e.g. WhatsApp/FB left
 * "active" by an earlier all-channel DND after the UI cleared only
 * Call/SMS/Email (seen live Oct 24, 2026: bot returned outcome "dnd" on a
 * contact whose UI showed every DND box OFF). Those stray channels must
 * never silence SMS replies. A contact DND'd by this bot or by the guard
 * workflow always has the global flag and/or SMS active, so real opt-outs
 * still block.
 */
function contactIsDnd(contact) {
  if (!contact) return false;
  if (contact.dnd === true) return true;
  const settings = contact.dndSettings || {};
  const sms = settings.SMS || settings.sms;
  return !!(sms && (sms.status === 'active' || sms.status === true));
}

/**
 * True when the contact's phone is FLAGGED landline. Sources, in order:
 *  1. a phone-type custom field (id from config, value contains "landline")
 *  2. contact.phoneType / contact.phone_type if the API ever returns one
 * Returns false when there is no landline evidence (unknown = not flagged;
 * the flag source is a wiring-time item — see WIRING.md).
 */
function contactIsLandline(contact, phoneTypeFieldId) {
  if (!contact) return false;
  const t = contact.phoneType || contact.phone_type;
  if (typeof t === 'string' && /landline/i.test(t)) return true;
  if (phoneTypeFieldId && Array.isArray(contact.customFields)) {
    const f = contact.customFields.find((cf) => cf.id === phoneTypeFieldId);
    if (f && /landline/i.test(String(f.value || ''))) return true;
  }
  return false;
}

/**
 * True when the contact carries BUYER tags: the exact `cash buyer` tag
 * or any tag starting with `buyer` ("buyer - nc", "buyer - in", ...).
 * Nov 20, 2026 (Troy — the 30007 fix): Brightcasa LLC, a buyer contact
 * (cash buyer / buyer - nc / flipper / landlord, PO Box address, no
 * property), was sitting in the Carolina seller flow and the bot
 * improvised vague seller pitches at it until one was carrier-blocked
 * (error 30007). A buyer in the seller flow gets TOTAL bot silence —
 * the seller bot exists to talk to sellers, and a buyer tag is the
 * system's own label saying this contact is on the other side.
 */
function contactIsBuyer(contact) {
  if (!contact || !Array.isArray(contact.tags)) return false;
  return contact.tags.some((t) => {
    const s = String(t || '').trim().toLowerCase();
    return s === 'cash buyer' || s.startsWith('buyer');
  });
}

/**
 * The contact's property address on file, or null when no property is
 * known. HL's address1 IS the property for seller contacts (the same
 * field getPastAppointments matches appointments on). A PO Box is a
 * mailing address, NOT a property — Brightcasa's only address was a
 * PO Box, and "no property" is exactly what let the bot improvise.
 * An address counts only when it carries a street number + name: the
 * bot must be able to NAME the place it is talking about.
 */
function contactPropertyAddress(contact) {
  if (!contact) return null;
  const a = String(contact.address1 || '').trim();
  if (!a) return null;
  if (/\b(p\.?\s?o\.?\s?box|post\s+office\s+box)\b/i.test(a)) return null;
  if (!/^\d+\s+\S+/.test(a)) return null;
  return a;
}

/** Current hour (0-23) in the configured timezone, via Intl — no date libs. */
function hourInTimezone(date, timeZone) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour: 'numeric',
    hour12: false,
  }).formatToParts(date);
  const hour = parseInt(parts.find((p) => p.type === 'hour').value, 10);
  return hour % 24;
}

/** Hours gate: [hoursStart, hoursEnd) in the bot timezone. */
function withinHours(date, config) {
  const h = hourInTimezone(date, config.timezone);
  return h >= config.hoursStart && h < config.hoursEnd;
}

/* ── Booking-intent classification (Oct 24: decline / reschedule / quiet) ── */

const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

/** Weekday name (long, ET) of an ISO start — matches the labels sellers see. */
function weekdayOf(iso) {
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'long' }).format(new Date(iso));
  } catch {
    return '';
  }
}

// The seller is declining the offered time(s). Deliberately NOT opt-out
// language: guards run first, so real opt-outs never reach this.
const DECLINE_PATTERNS = [
  /\b(can'?t|cannot|can not)\s+(make|do|attend|be there)\b/,
  /\b(won'?t|will not)\s+work\b/,
  /\b(doesn'?t|does not|don'?t|do not)\s+work\b/,
  /\bnot\s+(available|free)\b/,
  /\b(reschedule|move it|change (it|the time|our call)|another (day|time)|different (day|time))\b/,
  /\bno longer\b/,
  /\bcan'?t make\b/,
];

/** ET hour/minute of an ISO start (same ET convention as weekdayOf). */
function etTimeOfDay(iso) {
  try {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: 'numeric', hour12: false }).formatToParts(new Date(iso));
    const get = (t) => parseInt(parts.find((p) => p.type === t).value, 10);
    return { hour24: get('hour') % 24, minute: get('minute') };
  } catch {
    return null;
  }
}

/**
 * Offered-slot startISOs the message refuses by naming their time.
 * A loose time parse (bare word-hours and bare digits count) is matched
 * against the OFFERED slots only — a number that matches no offered
 * slot is ignored, so a stray count ("I have 2 kids") can never refuse
 * a time that was never offered. When the message names a weekday, the
 * time must be on that day; otherwise any offered slot with that time
 * counts (the seller is answering the offer; its day is implied).
 * Over-refusal is the safe direction: at worst a time is left out of
 * the follow-up offer, never re-offered after being refused.
 */
function refusedOfferedTimes(text, offeredSlots) {
  const mentionedDays = new Set();
  for (const m of text.matchAll(/\b(monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/g)) {
    mentionedDays.add(m[1].charAt(0).toUpperCase() + m[1].slice(1));
  }
  const hits = [];
  for (const mention of parseTimeMentions(text, { looseWords: true, bareHours: true })) {
    const reading = inWindowHour24(mention.hour12, mention.minute, mention.meridiem);
    if (!reading) continue;
    for (const s of offeredSlots) {
      const iso = s.startISO || s;
      if (!iso || hits.includes(iso)) continue;
      if (mentionedDays.size && !mentionedDays.has(weekdayOf(iso))) continue;
      const tod = etTimeOfDay(iso);
      if (tod && tod.hour24 === reading.hour24 && tod.minute === reading.minute) hits.push(iso);
    }
  }
  return hits;
}

/**
 * Detect that the seller just declined the offered slot(s).
 * Returns { declined, days, times }: days = weekday names to stop
 * offering; times = offered-slot startISOs the seller refused by time.
 * A named day wins ("can't make Monday"); otherwise the days of the
 * slots just offered are the declined ones (all-Monday offers → Monday).
 * Dec 4, 2026 (Troy — time-decline): when the message names a clock
 * time that was offered, the refusal is of THAT TIME, not the day —
 * "I can't make nine" does NOT exclude the whole offered day; the
 * follow-up offers MORE times the same day, minus the refused ones.
 * Requires offered slots: with nothing offered, there is nothing to decline.
 */
function detectDecline(rawText, offeredSlots = []) {
  const text = normalize(rawText);
  if (!text || !DECLINE_PATTERNS.some((re) => re.test(text))) return { declined: false, days: [], times: [] };
  if (!offeredSlots.length) return { declined: false, days: [], times: [] };
  const times = refusedOfferedTimes(text, offeredSlots);
  if (times.length) return { declined: true, days: [], times };
  const mentioned = [];
  for (const m of text.matchAll(/\b(monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/g)) {
    const day = m[1].charAt(0).toUpperCase() + m[1].slice(1);
    if (!mentioned.includes(day)) mentioned.push(day);
  }
  if (mentioned.length) return { declined: true, days: mentioned, times: [] };
  const offeredDays = [];
  for (const s of offeredSlots) {
    const day = weekdayOf(s.startISO || s);
    if (day && !offeredDays.includes(day)) offeredDays.push(day);
  }
  return { declined: true, days: offeredDays, times: [] };
}

/** Decline wording without the offered-slots requirement: the
 * offer-idempotency guard has the offer's text but not its slots, so it
 * asks only whether the seller's words decline — which days is the
 * decline block's job, not this one's. */
function isDeclineText(rawText) {
  const text = normalize(rawText);
  if (!text) return false;
  return DECLINE_PATTERNS.some((re) => re.test(text));
}

// Pure acknowledgments after a booking ("Great! 🙌", "Thanks!"). Normalized:
// emoji/punctuation stripped, so "Great! 🙌" reads as "great".
const ACK_SET = new Set([
  'great', 'thanks', 'thank you', 'thank you so much', 'thanks so much',
  'ok', 'okay', 'sounds good', 'sounds great', 'perfect', 'perfect thanks',
  'awesome', 'got it', 'understood', 'see you then', 'looking forward to it',
  'yes', 'yep', 'sure', 'cool', 'wonderful', 'nice', 'great thanks',
  'see you monday', 'see you then thanks', 'thank you see you then',
]);

/**
 * True for a low-content acknowledgment: nothing substantive, no question,
 * no new information. Anything longer or richer is NOT an ack — a seller
 * saying "I need to close fast" or asking anything must still get a reply.
 */
function isAcknowledgment(rawText) {
  const stripped = String(rawText || '')
    .toLowerCase()
    .replace(/[^\p{L}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!stripped || stripped.length > 30) return false;
  return ACK_SET.has(stripped);
}

/* ── Quiet-rule scoping (Oct 24, 3:58 PM lesson) ─────────────────────────
 * "Sure" answering the bot's own call offer was silenced because a booking
 * happened to exist — the old rule silenced ANY ack whenever ANY booking
 * existed. An ack is only a post-booking acknowledgment when it answers
 * the booking CONFIRMATION itself. Offer/question language ("Want to set
 * up a quick call?", "What price are you thinking?") is never a
 * confirmation, so an ack after it is an answer and must get a reply.
 * No outbound history → fail OPEN (reply): silencing blind is worse than
 * one redundant reply. */
const BOOKING_CONFIRM_PHRASES = [
  /all set for/i,
  /you're (all )?set( for)?/i,
  /you are (all )?set( for)?/i,
  /booked (you|for|in)/i,
  /confirmed (you|for)/i,
  /got you (down )?for/i,
  /see you (on|then)/i,
  /talk (to you )?then/i,
  /looking forward to (seeing|talking)/i,
];

function lastOutboundWasBookingConfirmation(history = []) {
  const info = lastOutboundInfo(history);
  return !!(info && info.matched);
}

/** Compact shape of the thread tail for quiet diagnostics: newest-first,
 * up to 5 entries, as direction:bodyLength:matchesConfirmation — no body
 * text, so the log line stays privacy-safe. Oct 25: the ack run logged
 * lastOutboundConfirm=false with lastOutboundDir=outbound, which alone
 * cannot say whether the confirmation was skipped, bodiless, or simply
 * not the last outbound — the tail answers that in one look. */
function historyTailDebug(history = []) {
  const msgs = Array.isArray(history) ? history : [];
  return msgs
    .slice(-5)
    .reverse()
    .map((m) => {
      if (!m) return '?:0:0';
      const dir = m.direction === 'inbound' ? 'i' : 'o';
      const len = String(m.body || '').length;
      const matched = m.direction === 'inbound' ? 0 : (BOOKING_CONFIRM_PHRASES.some((re) => re.test(String(m.body || ''))) ? 1 : 0);
      return `${dir}:${len}:${matched}`;
    })
    .join('|');
}

function lastOutboundInfo(history = []) {
  const msgs = Array.isArray(history) ? history : [];
  for (let i = msgs.length - 1; i >= 0; i--) {
    const m = msgs[i];
    if (!m || !m.body) continue;
    if (m.direction === 'inbound') continue;
    return {
      direction: m.direction || 'unknown',
      matched: BOOKING_CONFIRM_PHRASES.some((re) => re.test(String(m.body))),
    };
  }
  return null;
}

/* ── Call-confirmation scoping (Dec 1, 2026, Michael Wilson) ─────────
 * "Perfect — my partner will give you a quick call this afternoon" is
 * a confirmation even though no appointment sits on the calendar — the
 * seller's bare "okay" after it closes the turn. BOOKING_CONFIRM_PHRASES
 * (above) only matches "all set / booked / talk then" shapes, so the
 * partner-will-call shapes live here. An offer ("Want to set up a quick
 * call?") is never a confirmation — an ack answering it is an answer
 * and still reaches the model. */
const CALL_CONFIRM_PHRASES = [
  /partner will (give you a )?(quick )?call/i,
  /will call you/i,
  /will give you a (quick )?call/i,
  /he'?ll (call|reach out)/i,
  /he will (call|reach out)/i,
  /call you (this|today|tonight|tomorrow)/i,
];

function lastOutboundConfirmedCall(history = []) {
  const msgs = Array.isArray(history) ? history : [];
  for (let i = msgs.length - 1; i >= 0; i--) {
    const m = msgs[i];
    if (!m || !m.body) continue;
    if (m.direction === 'inbound') continue;
    const body = String(m.body);
    return BOOKING_CONFIRM_PHRASES.some((re) => re.test(body)) ||
      CALL_CONFIRM_PHRASES.some((re) => re.test(body));
  }
  return false;
}

/** True when the text carries a time offer (Ashley's question shape) or
 * one of the rejected-pick prefixes that precede it. Scopes the §12
 * idempotency guard to offers — other repeated text is not a loop. */
function isTimeOfferText(text) {
  const t = String(text || '');
  return /work for a quick chat\?/i.test(t) ||
    /which works for you\?/i.test(t) ||
    /^\s*that time isn't open/i.test(t) ||
    /^\s*i couldn't lock that one in/i.test(t);
}

/** Normalize an offer for identity comparison: case + whitespace only.
 * The loop text was byte-identical; this also catches case/space drift
 * without ever equating two different offers. */
function normalizeOfferText(text) {
  return String(text || '').toLowerCase().replace(/\s+/g, ' ').trim();
}

/**
 * True when the seller's message re-engages the times — a decline, a
 * newly named day, a clock time, an explicit date, or a repeat request
 * ("what time was that again?"). A bare "okay" is none of these: the
 * turn is closed and an identical offer must not go out again.
 */
function inboundReengagesTimes(text) {
  const t = String(text || '');
  if (!t.trim()) return false;
  if (isDeclineText(t)) return true;
  if (resolveNamedDay(t)) return true;
  if (/\b\d{1,2}:\d{2}\b/.test(t)) return true;
  if (/\b\d{1,2}\s*([ap])\.?m\.?\b/i.test(t)) return true;
  if (findDatePick(t)) return true;
  return /\b(what time|which time|remind me|again)\b/i.test(t);
}

/**
 * Offer idempotency (Dec 1, 2026, Michael Wilson): true when the
 * text-to-send is the SAME time offer the bot already sent in this
 * thread — the 1:53 PM "okay" re-fired the byte-identical 1:51 PM
 * offer because nothing remembered it. Compares against the most
 * recent outbound time offer only: an older identical offer the seller
 * has since declined, re-picked, or asked to repeat is a NEW offer,
 * not a loop — inboundReengagesTimes above is what tells the two
 * apart. Non-offers never match (isTimeOfferText gates it).
 */
function offerAlreadySent(text, history, currentText) {
  if (!isTimeOfferText(text)) return false;
  if (inboundReengagesTimes(currentText)) return false;
  const target = normalizeOfferText(text);
  if (!target) return false;
  const msgs = Array.isArray(history) ? history : [];
  for (let i = msgs.length - 1; i >= 0; i--) {
    const m = msgs[i];
    if (!m || m.direction !== 'outbound' || !m.body) continue;
    // Dec 5, 2026 (B10 invariant): a FAILED offer never went out —
    // skip it and keep looking; only a send that actually left
    // counts as "already offered". A record with no status still
    // counts (pre-existing behavior for status-less records).
    if (m.status === 'failed') continue;
    if (!isTimeOfferText(m.body)) continue;
    return normalizeOfferText(m.body) === target;
  }
  return false;
}

// Dec 5, 2026, Janel Wilsey — DUPLICATE-REPLY IDEMPOTENCY: two
// near-duplicate inbounds seconds apart ("Assp" / "ASAP") each
// generated the BYTE-IDENTICAL reply, and both went out — the offer
// guard above only covers time offers. A reply identical
// (normalized) to one already sent on this thread within
// REPLY_DUPLICATE_WINDOW_MS is never sent again — the loop ends
// here and the lead hands off to Troy. The window (10 min) is the
// race signature: a seller re-engaging later gets a fresh reply,
// and the send-time guard in CcClient.sendSms is the race-proof
// layer (this one catches the non-racing repeats with a visible
// outcome). An entry with no parseable timestamp is treated as
// outside the window — fail toward sending.
const REPLY_DUPLICATE_WINDOW_MS = 10 * 60 * 1000;
function replyAlreadySent(text, history, nowMs) {
  const target = normalizeOfferText(text);
  if (!target) return false;
  const now = typeof nowMs === 'number' ? nowMs : Date.now();
  const msgs = Array.isArray(history) ? history : [];
  for (let i = msgs.length - 1; i >= 0; i--) {
    const m = msgs[i];
    if (!m || m.direction !== 'outbound' || !m.body) continue;
    // Dec 5, 2026 (B10 invariant): a FAILED reply never went out —
    // it must not suppress its own retry. Only an explicit 'failed'
    // is skipped; a record with no status still counts (pre-existing
    // behavior for status-less records).
    if (m.status === 'failed') continue;
    if (normalizeOfferText(m.body) !== target) continue;
    const at = m.at != null ? Number(m.at) : (m.dateAdded ? Date.parse(m.dateAdded) : NaN);
    if (!Number.isFinite(at)) continue;
    if (now - at <= REPLY_DUPLICATE_WINDOW_MS) return true;
  }
  return false;
}

// Dec 5, 2026 (David re-diagnosis) — PER-INBOUND pre-check: has a
// bot reply to THIS inbound already gone out? The link is replyTo
// (stamped on every bot send at send time), so it catches the shape
// the byte-identical check above cannot: two different texts for
// the same inbound. History entries carry replyTo from
// CcClient.getMessages; a missing replyTo is "unknown", never a
// match — legacy / manual records must never suppress a live reply.
// No time window: a replyTo is a message id (unique per inbound),
// so a match is exact by construction. A null/empty inbound id
// never matches. This is the step-12 pre-check (it saves a send,
// not a generation — the send-time guard in CcClient.sendSms is
// the race-proof layer for concurrent runs, whose reply is not in
// history yet when this runs).
function replyAlreadySentForInbound(inboundId, history) {
  if (!inboundId) return false;
  const target = String(inboundId);
  const msgs = Array.isArray(history) ? history : [];
  for (let i = msgs.length - 1; i >= 0; i--) {
    const m = msgs[i];
    if (!m || m.direction !== 'outbound') continue;
    // Dec 5, 2026 (B10 invariant): a FAILED reply never went out —
    // it must not suppress its own retry. Only an explicit 'failed'
    // is skipped; a record with no status still counts (pre-existing
    // behavior for status-less records — the same rule clause (c)
    // and replyAlreadySent use).
    if (m.status === 'failed') continue;
    if (!m.replyTo || String(m.replyTo) !== target) continue;
    return true;
  }
  return false;
}

// Price-ask patterns (Ginn #3, 3-strike escalation, Nov 5): the seller
// asking for OUR number — "what's your offer", "how much would you pay",
// "make me an offer", "give me a number". A seller NAMING their own price
// ("I want $200k", "my price is $150k", "I'd take $180k") is NOT a price
// ask and must never count: those are answered by acknowledging their
// number first (Oct 28 Diane lesson), not by escalating.
const PRICE_ASK_PATTERNS = [
  /\bwhat'?s (your|the|an?) ?(offer|price|number|figure)\b/,
  /\bwhat is (your|the|an?) ?(offer|price|number|figure)\b/,
  /\bwhat are you (offering|paying|giving)\b/,
  /\bwhat would you (pay|give|offer|do)\b/,
  /\bhow much (would|could|can|will|do|are) you\b/,
  /\bhow much (is it worth|can i get|would i get)\b/,
  /\bmake me (an |and |the )?offer\b/, // Nov 13: typo-hardened — "and" for "an", "the", or no article (Troy's live test texted "Make me and offer" and the exact-phrase pattern missed it)
  /\bjust (make|give) (me )?(an? )?(offer|number)\b/,
  /\b(make|send|give) (me )?(an |and |the )?offer\b/, // Dec 10 audit: bare "make an offer" (no "me") is Troy's literal trigger — was missed
  /\b(give|send|tell) me (a|your|an|the) ?(offer|price|number|figure)\b/,
  /\bwhat'?s it worth\b/,
  /\byour (offer|price|number)\b/,
  /\bname (a|your) (price|number|figure)\b/,
  /\bwhat (price|number) (would|are|can) you\b/,
  /\bhow much (for (it|the (place|house))|will you)\b/,
  /\bwhat'?s (the )?(best|most) you (can|would|could) (do|pay|give|offer)\b/,
  /\bbest you can do\b/,
  /\b(give|tell|send) me your best (number|price|offer)\b/,
];

// Dec 10, 2026 (Troy correction — Suzanna Moore): a seller giving HER
// number ("No call will 300k work?") is NOT a make-offer turn. Make-offer
// is only when they ask for OUR offer ("make me an offer", "tell me the
// offer"). Named-price acceptance asks get one ack+qualify+times reply
// (handler §8.655) — never the priced-offer/LOI path, never a strike.
const NAMED_PRICE_ASK_PATTERNS = [
  /\b(will|would|can|could|does) \$?[\d,]+\s?k? (work|do it)\b/,
  /\$?[\d,]+\s?k? work\?/,
  /\b(can|could|would|will) you do \$?[\d,]+\s?k?\b/,
  /\b(can|could|would) you (pay|give) \$?[\d,]+\s?k?\b/,
];

/** True when the text is the seller asking for our price/number. */
function isPriceAsk(text) {
  const t = normalize(text);
  return PRICE_ASK_PATTERNS.some((re) => re.test(t));
}

/** True when seller names their price as an acceptance ask — NOT make-offer. */
function isNamedPriceAsk(text) {
  const t = normalize(text);
  return !isPriceAsk(text) && NAMED_PRICE_ASK_PATTERNS.some((re) => re.test(t));
}

/**
 * Count how many times the seller has asked for our price/number across
 * the conversation history plus the current inbound. `history` is the HL
 * messages array ({ direction, body }, chronological); only inbound
 * messages count. The current inbound is counted too, unless it is already
 * the newest history entry (the webhook's message is sometimes already in
 * the list) — compared by normalized body so a genuine verbatim repeat
 * earlier in the conversation still counts separately.
 * Returns 0 when there is no price ask at all.
 */
function countPriceAsks(history, currentText) {
  let count = 0;
  const inbounds = (Array.isArray(history) ? history : [])
    .filter((m) => m && m.direction === 'inbound');
  for (const m of inbounds) {
    if (isPriceAsk(m.body)) count += 1;
  }
  const current = normalize(currentText);
  const newest = inbounds.length ? normalize(inbounds[inbounds.length - 1].body) : '';
  if (current && isPriceAsk(current) && current !== newest) count += 1;
  return count;
}


/**
 * Dec 12, 2026 (Troy — Edison Banks): Ashley smooth flow = MCTP, ONE
 * question at a time, react to the answer before the next. Times come
 * only AFTER the seller engaged on condition/motivation/timeline, or
 * asked for a call. True when an earlier seller turn already gave
 * condition/motivation/timeline substance, or answered a qualify
 * question the bot asked. The current inbound alone (a price ask)
 * never counts as engagement.
 */
const ENGAGE_WORDS = /\b(repairs?|roof|hvac|furnace|condition|shape|inherited|probate|tenant|vacant|occupied|moving|move out|divorce|behind on|payments?|tired landlord|landlord|timeline|asap|as soon|months?|weeks?|situation|updated|renovat\w*|kitchen|bathroom|plumbing|electrical|foundation|good shape|bad shape|needs work|fixer|estate|foreclosure|relocat\w*)\b/i;
const QUALIFY_ASK = /(shape of the place|big repairs|thinking about selling|what'?s got you|what has you|situation with|condition of|hoping to sell|when are you hoping)/i;
function sellerEngagedQualify(history, currentText) {
  const msgs = Array.isArray(history) ? history : [];
  const cur = normalize(currentText || '');
  let askedQualify = false;
  for (const m of msgs) {
    if (!m) continue;
    const body = String(m.body || '');
    if (m.direction === 'outbound') { if (QUALIFY_ASK.test(body)) askedQualify = true; continue; }
    if (m.direction !== 'inbound') continue;
    if (cur && normalize(body) === cur) continue; // current turn is not engagement
    if (ENGAGE_WORDS.test(body)) return true;
    if (askedQualify && body.trim().length >= 2 && !isPriceAsk(body)) return true;
  }
  return false;
}
/** Seller explicitly wants a call / times in this message. Dec 13,
 * 2026 Cynthia Dickson: "Why don't you call 7742006867" is a
 * callback-number request — it counts as asking for a call so the
 * handler offers times / acknowledges the number, one reply. */
function sellerAsksCall(text) {
  return /\b(call me|you can call|give me a call|set up a call|quick call|what times|when can (you|he|we)|talk (today|tomorrow|monday|tuesday|wednesday|thursday|friday|saturday))\b/i.test(String(text||''))
    || /\bwhy\s+(?:don'?t|do not)\s+you\s+(?:call|text|message|contact|ring|phone)\b/i.test(String(text||''))
    || /\bwhy\s+not\s+(?:call|text|message|contact|ring|phone)\b/i.test(String(text||''))
    || /\b(?:call|text|message|ring|phone)\s+me\s+at\s+[\d(]/i.test(String(text||''));
}

/**
 * Inbound burst: the bodies of inbound messages that arrived since the
 * last outbound message (chronological), capped at 5. A seller who fires
 * two messages in a row ("5 million" then "That good for you?") is one
 * burst — the guard must see the whole burst, not just the message the
 * webhook happened to carry. Nov 6, 2026, Jessica Landis lesson: the
 * "5 million" run never sealed (its webhook run errored or was lost) and
 * the follow-up's run replied with a condition probe because it only
 * checked the follow-up text. Messages before the last outbound are
 * already handled — they must NOT re-trigger.
 */
function inboundBurst(history) {
  const msgs = Array.isArray(history) ? history : [];
  const burst = [];
  for (let i = msgs.length - 1; i >= 0; i--) {
    const m = msgs[i];
    if (!m) continue;
    if (m.direction === 'outbound') break;
    if (m.direction === 'inbound') burst.unshift(String(m.body || '').trim());
    if (burst.length >= 5) break;
  }
  return burst.filter(Boolean);
}

/**
 * Earlier inbound bodies: every inbound message BEFORE the last outbound
 * (chronological). The current burst (inboundBurst) is what the seller is
 * saying NOW; these are what they said in turns the bot already answered.
 * With no outbound in the thread there are no earlier turns — everything
 * inbound is the current burst — so this returns [].
 * (Nov 11 late, 2026, Jada Aderiye lesson: "$470,000" in one turn and
 * "not a penny less" in the NEXT turn, with a bot reply between them.
 * Each burst alone passed the firm/absurd guards; the combination only
 * ever existed across turns, and nothing read across turns.)
 */
function earlierInboundBodies(history) {
  const msgs = Array.isArray(history) ? history : [];
  let lastOutboundIdx = -1;
  for (let i = msgs.length - 1; i >= 0; i--) {
    if (msgs[i] && msgs[i].direction === 'outbound') {
      lastOutboundIdx = i;
      break;
    }
  }
  if (lastOutboundIdx < 0) return [];
  const bodies = [];
  for (let i = 0; i < lastOutboundIdx; i++) {
    const m = msgs[i];
    if (m && m.direction === 'inbound') {
      const body = String(m.body || '').trim();
      if (body) bodies.push(body);
    }
  }
  return bodies;
}

/**
 * Established firm/absurd seal (Nov 11 late, 2026, Troy: "after like one
 * respond and they still come back with some nonsense… just don't even
 * respond back. You know just DND.").
 *
 * Returns 'absurd-price' or 'firm-price' when the seller's position was
 * ALREADY established in earlier turns (before the last outbound):
 * - any earlier inbound is absurd on its own (same rule as the burst
 *   guard: > ABSURD_PRICE_MULTIPLE × MAO, or ≥ $500K / million-words), or
 * - the earlier inbounds TOGETHER satisfy the firm test — a money figure
 *   in any of them AND firm language in any of them (isFirmPriceBurst
 *   across turns, the Jada shape: price in one turn, "not a penny less"
 *   in another).
 * Returns null when nothing was established. The current burst is NOT
 * consulted here — steps 6.5/6.6 own first detection (one walkaway for
 * firm, silence for absurd); this helper exists so a seller who comes
 * BACK after that gets sealed instead of re-engaged.
 * `opts` carries the Conversation AI guardrail toggles (Nov 27, 2026):
 * the absurd half is gated per branch (opts.bigAsk / opts.overMao, see
 * isAbsurdPrice); the firm half has no toggle and always applies.
 */
function establishedPriceSeal(history, mao, opts) {
  const earlier = earlierInboundBodies(history);
  if (!earlier.length) return null;
  if (earlier.some((t) => isAbsurdPrice(t, mao, opts))) return 'absurd-price';
  if (isFirmPriceBurst(earlier)) return 'firm-price';
  return null;
}

/* ── Photos instead of visits (Nov 11 late, 2026, Troy) ────────────────
 * Troy works virtual: when a seller invites a visit ("you can come by
 * and look at the house"), the money-saving move is the SELLER's own
 * photos — inside and outside — texted over. The same photos market the
 * deal later. There is deliberately NO pattern here for a seller who is
 * SETTING A TIME ("come by Saturday at 2"): that is appointment intent
 * and the booking paths govern it (see hasExplicitTimeMention). */

/** Visit-invitation phrasings. Tested against the lowercased text. */
const VISIT_INVITATION_PATTERNS = [
  /\bcome\s+(by|over)\b/,
  /\bcome\s+(and\s+)?(see|look|check)\b/,
  /\bcome\s+take\s+a\s+look\b/,
  /\bcome\s+out\s+(and\s+)?(see|look|check)\b/,
  /\b(stop|swing|pop|drop)\s+by\b/,
  /\bsee\s+it\s+in\s+person\b/,
  /\blook\s+at\s+it\s+in\s+person\b/,
  /\byou'?re\s+welcome\s+to\s+(come|stop|look|see)\b/,
  /\bfeel\s+free\s+to\s+(come|stop)\b/,
];

/** True when the text invites the buyer to come see the property. */
function isVisitInvitation(rawText) {
  const text = String(rawText || '').toLowerCase();
  return VISIT_INVITATION_PATTERNS.some((re) => re.test(text));
}

/**
 * True when the text names a clock time ("at 2", "2pm", "2:30 PM",
 * "noon"). A visit invitation carrying a time is the seller setting an
 * appointment, not floating an open invite — booking rules govern it,
 * never the photo ask.
 */
function hasExplicitTimeMention(rawText) {
  const text = String(rawText || '').toLowerCase();
  return (
    /\b\d{1,2}(:\d{2})?\s*([ap])\.?m\.?\b/.test(text) ||
    /\bat\s+\d{1,2}\b/.test(text) ||
    /\b(noon|midnight)\b/.test(text)
  );
}

/** True when the bot's most recent outbound asked for pictures/photos. */
function lastOutboundAskedForPhotos(history) {
  const msgs = Array.isArray(history) ? history : [];
  for (let i = msgs.length - 1; i >= 0; i--) {
    const m = msgs[i];
    if (m && m.direction === 'outbound') {
      return /\b(pictures?|photos?|pics)\b/i.test(String(m.body || ''));
    }
  }
  return false;
}

/** Seller agreeing to send pictures ("Ok I'll send them", "sending now"). */
const PHOTO_SEND_PATTERNS = [
  /\bi'?ll\s+(send|text)\s+(them|those|the\s+(pictures|pics|photos)|pictures|pics|photos)\b/,
  /\bi\s+will\s+(send|text)\b/,
  /\b(sending|texting)\s+(them|the\s+(pictures|pics|photos)|pictures|pics|photos|now)\b/,
  /\b(ok|okay|sure|yeah|yes)\b[^.]{0,20}\bi'?ll\s+(send|text)\b/,
  /\bsent\s+(them|the\s+(pictures|pics|photos)|pictures|pics|photos)\b/,
  /\bhere\s+(are|they\s+are)\s+(the\s+)?(pictures|pics|photos)\b/,
];

function isPhotoSendReply(rawText) {
  const text = String(rawText || '').toLowerCase();
  return PHOTO_SEND_PATTERNS.some((re) => re.test(text));
}

/* ── Owner referral (Nov 14, 2026, Troy — Douglas Pope, KC) ──────────
 * The texter hands us the REAL decision-maker: "Call my ex douglas
 * Pope. He loves to wheel and deal and owns all of our properties
 * right now. 816-616-7825" — and the bot ignored it and repeated its
 * booking-times offer word for word (6:17 PM offer re-sent 6:31 PM).
 * The texter is Douglas's ex-wife (Oct 28 thread: divorcing co-owner,
 * NOT a tenant, NOT the owner to book). A phone number for another
 * person + referral/ownership language means: stop pitching THIS
 * texter entirely — no times, no qualification — capture the number,
 * acknowledge it once, and hand the thread to Troy.
 *
 * Narrow by construction, both halves required:
 *  - a real 10-digit phone number in the message, AND
 *  - referral intent: a call/talk verb aimed at a third person, an
 *    ownership claim for that person ("he owns all of our
 *    properties"), or possessive number language ("his number is",
 *    "my husband's number is").
 * A seller giving their OWN callback ("call me at …", "my number
 * is …") never matches: no third-person pattern fits, and the handler
 * additionally rejects a number equal to the contact's own phone.
 * A bare number with no referral language never matches either. */
const REFERRAL_INTENT_PATTERNS = [
  /\bcall my\b/,
  /\b(call|text|contact|talk to|speak (to|with)|reach out to|hit up|ask|try)\b[^.!?]{0,40}\b(ex|husband|wife|brother|sister|son|daughter|mother|father|mom|dad|landlord|owner|partner)\b/,
  /\b(he|she|they) (owns|own|is the owner|makes the decisions|handles (it|that|everything)|does the dealing)\b/,
  /\bowns (all|both|the|our|my)\b/,
  /\b(his|her|their) (number|phone|cell)\b/,
  /\bthat'?s (his|her|their) number\b/,
  /\b(ex|husband|wife|brother|sister|son|daughter|mother|father|mom|dad|landlord|owner|partner)('s|s)? (number|phone|cell)\b/,
  /\bgive (him|her|them) a call\b/,
  /\btalk to (him|her|them)\b/,
  /\byou (need|should|want) to (talk|speak|call|contact) (him|her|them|my)\b/,
];

/** Every 10-digit US phone number in the text, as bare digit strings. */
function extractPhoneNumbers(rawText) {
  const out = [];
  const matches = String(rawText || '').match(/(?:\+?1[\s.\-]?)?\(?\d{3}\)?[\s.\-]?\d{3}[\s.\-]?\d{4}\b/g) || [];
  for (const m of matches) {
    let d = m.replace(/\D/g, '');
    if (d.length === 11 && d.startsWith('1')) d = d.slice(1);
    if (d.length === 10 && !out.includes(d)) out.push(d);
  }
  return out;
}

/**
 * Detect an owner referral: { phone, name } or null.
 * `phone` is the first 10-digit number in the message; `name` is the
 * referred person's first name when the message names them after the
 * referral verb ("call my ex douglas Pope" → "Douglas"), else null.
 */
function detectOwnerReferral(rawText) {
  const phones = extractPhoneNumbers(rawText);
  if (!phones.length) return null;
  const text = normalize(rawText);
  if (!REFERRAL_INTENT_PATTERNS.some((re) => re.test(text))) return null;
  let name = null;
  const raw = String(rawText || '');
  const exMatch = raw.match(/\bex(?:\s+(?:husband|wife))?\s+([A-Za-z]+)\s+([A-Z][a-z]+)/i);
  const verbMatch = raw.match(/\b(?:call|text|contact|talk to|speak to|reach out to|hit up)\s+(?:my\s+(?:ex\s+)?)?([A-Z][a-z]+)\s+([A-Z][a-z]+)/);
  const m = exMatch || verbMatch;
  if (m) name = m[1].charAt(0).toUpperCase() + m[1].slice(1).toLowerCase();
  return { phone: phones[0], name };
}

/* ── Own other property (Dec 8, 2026, Troy — Maher Qashou, Birmingham) ──
 * The seller declines the texted property but offers ANOTHER property
 * of their OWN: "Not that one. I have another one that is 125 2nd Ave
 * south". Amber generalized the referral brush-off and answered
 * "I'll pass your number and that address along to my partner" — a
 * conversation-ender on a hot lead. Troy: "The bot job is to get
 * appointment scheduled." This is the OPPOSITE of a referral: no
 * third person, no third-party number — the seller is still the
 * seller, just on a different house. Detect it deterministically so
 * the handler engages on that property and offers call times; the
 * model never gets the chance to improvise a brush-off.
 *
 * Narrow by construction:
 *  - first-person ownership of a DIFFERENT property ("I have another
 *    one", "my other house", "that's mine too", "wrong house, try
 *    <address>"), AND
 *  - NO third-party phone number in the message (a number for
 *    someone else is the referral guard's case, step 6.7, untouched),
 *    and no referral intent language aimed at another person.
 * A bare address with no ownership/other-property signal never
 * matches — sellers restate their own address all the time. */
const OTHER_PROPERTY_PATTERNS = [
  /\bi (have|got|own) (an?other|a different|one more|a second) (one|house|property|place|home|duplex|rental)?\b/,
  /\bmy other (house|property|place|home|one|rental|duplex)\b/,
  /\bnot that (one|house|property|place)\b[^.!?]{0,80}\b(another|other|different|\d+\s+\w+)\b/,
  /\bthat (one'?s|house is|property is) (sold|gone|not for sale|under contract)\b[^.!?]{0,80}\b(another|other|i have|i got)\b/,
  /\bwrong (house|property|address|one)\b[^.!?]{0,60}\b(try|it'?s|mine|another|\d+\s+\w+)\b/,
  /\bthat'?s mine (too|also)\b/,
  /\bi own (another|a house|a property|one) (at|on|over)\b/,
  /\banother (one|house|property) (at|on) \d/,
];
const STREET_SUFFIX = '(?:st|street|ave|avenue|rd|road|dr|drive|ct|court|ln|lane|blvd|boulevard|pl|place|ter|terrace|hwy|highway|cir|circle|trl|trail|pkwy|parkway)';
function extractStreetAddress(rawText) {
  const raw = String(rawText || '');
  const m = raw.match(new RegExp('\\b(\\d{1,6}\\s+(?:[A-Za-z0-9]+\\s+){0,3}?' + STREET_SUFFIX + '\\b(?:\\s+(?:north|south|east|west|n|s|e|w)\\b)?)', 'i'));
  if (!m) return null;
  return m[1].replace(/\s+/g, ' ').trim();
}
/**
 * Detect a seller offering their OWN other property:
 * { address } (address may be null) or null.
 */
function detectOwnOtherProperty(rawText) {
  const text = normalize(rawText);
  if (!OTHER_PROPERTY_PATTERNS.some((re) => re.test(text))) return null;
  // A third-party number or referral intent = the referral guard's
  // case (Douglas Pope) — never steal it into a booking pitch.
  if (extractPhoneNumbers(rawText).length) return null;
  if (REFERRAL_INTENT_PATTERNS.some((re) => re.test(text))) return null;
  return { address: extractStreetAddress(rawText) };
}

/* ── Nelson thread (Dec 8, 2026, Troy — 7316 Scenic View Dr,
 * Fayetteville NC) ── three slips in one Carolina thread:
 *  1. Seller asked what the chat was about (no time/window stated);
 *     bot invented an unavailable time ("That time isn't open...")
 *     and jumped to booking without qualifying.
 *  2. Seller rejected the offered times and asked what time is best;
 *     bot stalled ("those are the open times my partner has...").
 *     Root cause in part: DECLINE_PATTERNS missed "do not work".
 *  3. After the bot's closing, seller said "I cannot reach out at
 *     another time"; bot sent a second generic closing.
 * Doctrine: qualify first when no time is stated; rejected times =
 * ask for THEIR window; after a closing, silence beats a second
 * closing. Deterministic detectors so the model never improvises. */
const QUALIFY_FIRST_PATTERNS = [
  /\bwhat (would you like|do you want|did you want) to (chat|talk|speak) about\b/,
  /\bwhat('?s| is) this (about|regarding)\b/,
  /\bwhy (are you|you) (texting|messaging|contacting|reaching out)\b/,
  /\bwho is this\b/,
  /\bwhat (do you|would you) want\b/,
  /\bwhat('?s| is) (this|it) regarding\b/,
];
function isQualifyFirstQuestion(rawText) {
  const text = normalize(rawText);
  if (!QUALIFY_FIRST_PATTERNS.some((re) => re.test(text))) return false;
  // A stated time/window/day or a price means scheduling/pricing
  // paths own the turn — never qualify over the top of them.
  if (hasExplicitTimeMention(rawText)) return false;
  if (/\b(monday|tuesday|wednesday|thursday|friday|saturday|sunday|morning|afternoon|evening|tonight|tomorrow)\b/.test(text)) return false;
  if (/\$[\d,]/.test(String(rawText || ''))) return false;
  return true;
}

const TIMES_REJECTED_PATTERNS = [
  /\b(those|these|none of (those|these|them)|the) times? (do not|don'?t|doesn'?t|does not|won'?t|will not) work\b/,
  /\bnone of (those|these|them) work\b/,
  /\bwhat time (is|would be) best (for you)?\b/,
  /\bwhen (works|is) best (for you)?\b/,
  /\bwhat time works (best )?(for you)?\b/,
];
function isTimesRejectedAskWindow(rawText) {
  const text = normalize(rawText);
  if (!TIMES_REJECTED_PATTERNS.some((re) => re.test(text))) return false;
  // Seller already named their window/day/time — the window-aware
  // offer flow owns it; asking again would ignore what they said.
  if (/\b(morning|afternoon|evening|evenings|mornings|afternoons|weekend|weekday)s?\b/.test(text)) return false;
  if (/\b(monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/.test(text)) return false;
  if (hasExplicitTimeMention(rawText)) return false;
  return true;
}

const CLOSING_OUTBOUND_PATTERNS = [
  /open times my partner has/i,
  /let you know when new times open/i,
  /thanks for your time/i,
  /feel free to (reach out|text|call)/i,
  /reach out (anytime|whenever|if you)/i,
  /\btake care\b/i,
  /\bgood luck\b/i,
  /no worries,? those are the open times/i,
  // Dec 10, 2026 (WILLIAMSMAR RE1 LLC): the second closing itself —
  // "Thanks for letting me know! If you ever need anything down the
  // road, just reach out." — must read as a closing so post-closing
  // silence can recognize the turn as already closed.
  /thanks for letting me know/i,
  /if you ever need anything/i,
  /just reach out/i,
  // Dec 11, 2026 (Christopher Suk): two DIFFERENT closings same
  // minute — the identical-text duplicate guard could not see
  // them. These siblings make the second one read as a closing.
  /appreciate you (letting me know|reaching out|getting back)/i,
  /thanks for (getting back|reaching out|the update|letting us know)/i,
  /if you change your mind/i,
  /wish you (the )?best/i,
  /best of luck/i,
  /here if you need/i,
  /no worries at all/i,
];
const POST_CLOSING_PUSHBACK_PATTERNS = [
  /\b(cannot|can'?t|can not|won'?t be able to|will not be able to|unable to)\s+(reach out|call back|call|text back|get back)\b[^.!?]{0,40}\b(another time|later|again)\b/,
  /\b(cannot|can'?t|can not)\s+reach out at another time\b/,
];
function lastOutboundBody(history = []) {
  const msgs = Array.isArray(history) ? history : [];
  for (let i = msgs.length - 1; i >= 0; i--) {
    const m = msgs[i];
    if (!m || !m.body) continue;
    if (m.direction === 'inbound') continue;
    return String(m.body);
  }
  return '';
}
function isPostClosingPushback(rawText, history = []) {
  const text = normalize(rawText);
  if (!POST_CLOSING_PUSHBACK_PATTERNS.some((re) => re.test(text))) return false;
  const last = lastOutboundBody(history);
  return !!last && CLOSING_OUTBOUND_PATTERNS.some((re) => re.test(last));
}

/** True when an outbound text reads as a polite closing. */
function isClosingText(text) {
  const t = String(text || '');
  return !!t.trim() && CLOSING_OUTBOUND_PATTERNS.some((re) => re.test(t));
}

/**
 * One closing max (Dec 11, 2026, Christopher Suk): true when the
 * text-to-send is a closing AND a closing already went out for
 * this inbound (replyTo match, any age) or within the duplicate
 * window (10 min — the same-minute second closing, different
 * wording, that replyAlreadySent's identical-text check cannot
 * see). A closing days later after genuine re-engagement is a new
 * turn, not a duplicate. FAILED closings never went out and never
 * suppress. No parseable timestamp = outside the window (fail
 * toward sending), same rule as replyAlreadySent.
 */
function closingAlreadySent(text, history, nowMs, inboundId) {
  if (!isClosingText(text)) return false;
  const now = typeof nowMs === 'number' ? nowMs : Date.now();
  const msgs = Array.isArray(history) ? history : [];
  for (let i = msgs.length - 1; i >= 0; i--) {
    const m = msgs[i];
    if (!m || m.direction !== 'outbound' || !m.body) continue;
    if (m.status === 'failed') continue;
    if (!isClosingText(m.body)) continue;
    if (inboundId && m.replyTo && String(m.replyTo) === String(inboundId)) return true;
    const at = m.at != null ? Number(m.at) : (m.dateAdded ? Date.parse(m.dateAdded) : NaN);
    if (!Number.isFinite(at)) continue;
    if (now - at <= REPLY_DUPLICATE_WINDOW_MS) return true;
  }
  return false;
}

const MONTH_NAMES = [
  'january', 'february', 'march', 'april', 'may', 'june',
  'july', 'august', 'september', 'october', 'november', 'december',
];
const MONTH_ABBR = {
  jan: 'january', feb: 'february', mar: 'march', apr: 'april', jun: 'june',
  jul: 'july', aug: 'august', sep: 'september', sept: 'september',
  oct: 'october', nov: 'november', dec: 'december',
};

function monthOfToken(tok) {
  const t = String(tok || '').toLowerCase().replace(/\.$/, '');
  if (MONTH_NAMES.includes(t)) return t;
  return MONTH_ABBR[t] || null;
}

/**
 * stripForeignMonth(text, slots) — Nov 14, 2026 (Paula test): the model
 * three times turned a seller's MOVE month into the booking month —
 * Paula: "trying to move in february" / "I need to be out by february" →
 * bot: "Monday at 8:00 AM ... in February". The prompt rule alone did
 * not stop it (the model echoed its own earlier reply out of the thread
 * history), so the check lives in code: in any sentence that offers
 * clock times, an "in <Month>" whose month is not one of the loaded
 * slots' real months is deleted. Slot months come from the slot labels
 * AND their startISO dates, so a legitimate offer for a loaded month is
 * never touched, and a timeline acknowledgment carrying no clock times
 * is never touched either.
 */
function stripForeignMonth(text, slots) {
  if (!text || typeof text !== 'string') return text;
  const allowed = new Set();
  for (const s of slots || []) {
    if (!s) continue;
    for (const tok of String(s.label || '').split(/[^A-Za-z]+/)) {
      const m = monthOfToken(tok);
      if (m) allowed.add(m);
    }
    const iso = Date.parse(s.startISO || '');
    if (!Number.isNaN(iso)) allowed.add(MONTH_NAMES[new Date(iso).getUTCMonth()]);
  }
  return text.replace(/[^.!?]+[.!?]?/g, (sentence) => {
    if (!/\d{1,2}:\d{2}|\d{1,2}\s*(?:AM|PM)\b/i.test(sentence)) return sentence;
    return sentence.replace(/\s+in\s+([A-Za-z]+)\.?/g, (match, tok) => {
      const m = monthOfToken(tok);
      return m && !allowed.has(m) ? '' : match;
    });
  });
}

/* ── Closing-costs + wholesaler questions (Dec 9, 2026, Troy) ──
 * Seller asks "do you pay closing costs?" / "are you a wholesaler?"
 * (live $95K-ask thread Dec 9). The KB had approved wording (FAQ 30,
 * L005/L058) but only as an extraNote the model could adapt, drop, or
 * stall on — and L005 dodged the wholesaler question ("sometimes we
 * keep them"), which misrepresents an assignments-only business
 * (Oct 23 John Sherby denial was already corrected once). Troy:
 * "we do pay closing costs so the bot gotta make sure that it [says]
 * that if a seller say oh and you pay closing costs. Yes we pay
 * closing costs." Deterministic detectors + handler 8.67 answer both
 * plainly, then move to a quick call. Statements are NOT questions:
 * "another wholesaler offered me X", "my closing costs were $4k",
 * "closing date?" never fire. */
const CLOSING_COSTS_QUESTION_PATTERNS = [
  /\b(do|does|will|would|can|could) you (pay|cover|handle) (the |all )?(closing costs?|closing fees?)\b/,
  /\bwho (pays|pay|covers|cover|handles) (the |all )?(closing costs?|closing fees?)\b/,
  /\b(are|is) (the )?closing costs? (included|covered|on you|paid by you)\b/,
  /\bclosing costs?\b[^.!?]{0,30}\b(you pay|you cover|included|on top|out of my pocket|come out)\b/,
  /\b(do i|will i|would i) (have to )?pay (any )?(closing costs?|closing fees?|fees|commissions?)\b/,
  /\b(any|what) (fees|commissions?)\b[^.!?]{0,20}\?/,
  /\bpay closing costs\b[^.!?]{0,10}\?/,
];
function detectClosingCostsQuestion(rawText) {
  const text = normalize(rawText);
  // Embedded opt-out ("STOP. Do you pay closing costs?") is not bare
  // STOP, so classifyInbound misses it — never answer over it.
  if (/\b(stop|unsubscribe|remove me|do not text|dont text|leave me alone)\b/.test(text)) return false;
  return CLOSING_COSTS_QUESTION_PATTERNS.some((re) => re.test(text));
}
const WHOLESALER_QUESTION_PATTERNS = [
  /\bare (you|yall|you guys|youse) (a |an )?(wholesaler|wholesalers|flipper|investor|middleman)\b/,
  /\byou (a |an )?(wholesaler|flipper|middleman)\b[^.!?]{0,10}\?/,
  /\b(is this|are we dealing with) (a )?(wholesaler|wholesale)\b/,
  /\bdo you (wholesale|assign (the )?(contract|deal)|flip (houses|properties|it|them))\b/,
  /\bwill you (assign|flip|resell) (the )?(contract|deal|house|property|it)\b/,
  /\bare you (going to|gonna) (assign|flip|resell)\b/,
];
function detectWholesalerQuestion(rawText) {
  const text = normalize(rawText);
  // A buyer asking to join the buyers list is not a seller question —
  // the buyer path owns that turn, never the seller answer.
  if (/\b(buyers? list|add me|cash buyer|i buy|i am a buyer|im a buyer)\b/.test(text)) return false;
  if (/\b(stop|unsubscribe|remove me|do not text|dont text|leave me alone)\b/.test(text)) return false;
  return WHOLESALER_QUESTION_PATTERNS.some((re) => re.test(text));
}

// Dec 12, 2026 — EDITH (Carolina, 642 Second St) inbound 1:29 PM
// "How about I go to your house?" drew Amber improvising "Haha, I
// work remote so that might be tricky!" Troy (1:40 PM): seller asks
// for address / come to your house / where are you located -> just
// show our company + website, that's it. No jokes, no "work
// remote", no home/mailing address ever. Deterministic in handler;
// prompt line alone did not cover go-to-your-house phrasing.
// Narrow: OUR address/office/location only. Seller inviting us to
// THEIR house ("come to my house", visit invitation) and property
// location questions ("where is the house") never match.
const ADDRESS_QUESTION_PATTERNS = [
  /\b(go|come|stop|swing|drive|head) (by |over )?(to )?(your|ur) (house|home|office|place|location)\b/,
  /\b(can|could|may) i (come|go|stop|visit|swing)\b[^.!?]{0,24}\b(your|ur|office|there|by)\b/,
  /\b(visit|come see) (you|your office|your place)\b/,
  /\bwhat'?s (your|ur|the company'?s|your company'?s) (address|location)\b/,
  /\b(your|company|office|business) address\b/,
  /\bwhere (are|is) (you|yall|you guys|your (company|office|business)) (located|based|at)?\b/,
  /\bwhere (is|are) your (office|company|business)\b/,
  /\bdo you have (an? )?(office|location|address)\b/,
  /\bwhat (city|town|state) are you (in|from|based)\b/,
];
const COMPANY_WEBSITE_TEXT = "We're Direct Property Buyers — you can find us at https://directpropertybuyersllc.com anytime.";
function detectAddressQuestion(rawText) {
  const text = normalize(rawText);
  if (/\b(stop|unsubscribe|remove me|do not text|dont text|leave me alone)\b/.test(text)) return false;
  // Seller's own house/address talk is not asking for ours.
  if (/\b(come|go|stop|swing) (by |over )?(to )?(my|our|the) (house|home|place)\b/.test(text)) return false;
  if (/\bwhere is (the|that|this) (house|property|place|lot)\b/.test(text)) return false;
  return ADDRESS_QUESTION_PATTERNS.some((re) => re.test(text));
}

// Dec 19, 2026 (Troy): "Are you local?" is NOT an address question —
// answer local presence honestly, NO company name / website unless
// the seller asked for address/site. Honest: we buy in their market
// and close through local title, but Amber/Troy are not based in
// town — never claim a local office/team we don't have.
const LOCAL_QUESTION_PATTERNS = [
  /\bare (you|yall|you guys) (local|from (around )?here|in town|based (here|locally))\b/,
  /\bis (this|that) (a )?local (company|business|number)\b/,
  /\b(local company|based locally|from around here)\b/,
  /\bdo you (live|work) (here|locally|in town|around here)\b/,
];
const LOCAL_PRESENCE_TEXT = "We buy houses in your area and close through a local title company, but I'm not based right there in town.";
function detectLocalQuestion(rawText) {
  const text = normalize(rawText);
  if (/\b(stop|unsubscribe|remove me|do not text|dont text|leave me alone)\b/.test(text)) return false;
  // Address/site asked in same breath -> address branch owns it.
  if (detectAddressQuestion(rawText)) return false;
  return LOCAL_QUESTION_PATTERNS.some((re) => re.test(text));
}

// Dec 20, 2026 (Troy, AI dry-run): "Who is this?" drew the
// qualify-first line ("Fair question — we work directly with
// owners…") — no name at all, and in the test panel it wore Sam's
// face/voice. Identity is deterministic now, channel-true: Amber
// texts as Alex (the first-text name), working with sellers in the
// area. Company + website ONLY when the seller asks for the
// company/address/website (detectCompanyQuestion /
// detectAddressQuestion own that turn); a plain who-is-this never
// volunteers them, matching the first-text rules (no company, no
// "Buyers", first name only). Sam is inbound voice only and never
// texts — nothing here names Sam.
const COMPANY_QUESTION_PATTERNS = [
  /\bwhat (company|business) (is this|are you( with)?|do you work for)\b/,
  /\bwho (are you|do you work) with\b/,
  /\bwhat('?s| is) (the |your )?(company|business)( name)?\b/,
  /\b(company|business) name\b/,
  /\b(do you have|what('?s| is) (your|the)) (a )?(website|site|web ?site)\b/,
  /\bwebsite\b/,
];
function detectCompanyQuestion(rawText) {
  const text = normalize(rawText);
  if (/\b(stop|unsubscribe|remove me|do not text|dont text|leave me alone)\b/.test(text)) return false;
  return COMPANY_QUESTION_PATTERNS.some((re) => re.test(text));
}
const IDENTITY_QUESTION_PATTERNS = [
  /\bwho is this\b/,
  /\bwho('?s| is) (this|texting|messaging|calling)\b/,
  /\bwho are you\b/,
  /\bwho am i (talking|speaking|texting) (to|with)\b/,
  /\bwhat('?s| is) your name\b/,
  /\byour name\b[^.!?]{0,16}\?/,
];
function detectIdentityQuestion(rawText) {
  const text = normalize(rawText);
  if (/\b(stop|unsubscribe|remove me|do not text|dont text|leave me alone)\b/.test(text)) return false;
  // Company/address asked in the same breath -> that branch owns
  // the turn (company + website are allowed only then).
  if (detectCompanyQuestion(rawText) || detectAddressQuestion(rawText)) return false;
  return IDENTITY_QUESTION_PATTERNS.some((re) => re.test(text));
}


/* ── Contractor/service intent + selling-intent booking gate ─────────
 * Dec 17, 2026 (Patrick Flaherty, Indianapolis, 6615 Townsend Way):
 * the seller NEVER said selling — three times he asked for a trim-work
 * quote/price/charge. Amber twice said not-a-contractor, then pushed
 * "if you were to move on... when ideally?"; Patrick's "Yes, Saturday
 * morning, 9am" meant a REPAIR visit, and "meet you at property, do
 * not call" / "Bring materials, I have paint already" confirmed it —
 * yet Amber booked a Sat Dec 19 9 AM seller call. Root cause: no
 * contractor-intent disqualifier, and the pick path booked any
 * affirmative + date/time with no confirmed selling intent behind it.
 * Rules (hard):
 *  1. Contractor/repair/service-request intent with NO explicit
 *     selling intent = disqualify/seal (one polite not-contractor
 *     close max, no times offer, no booking, DND + dnc).
 *  2. Booking requires explicit confirmed selling intent in the
 *     thread BEFORE a date/time can book. Affirmative + date/time
 *     alone never books; a seller-supplied time books only when
 *     selling intent is already confirmed.
 *  3. "Meet at property / do not call / bring materials" is an
 *     in-person service confirmation, never a seller-call pick.
 * Narrow by construction: a seller DESCRIBING condition ("needs a
 * new roof, trim is rotting") is not requesting service and stays
 * live; service patterns require request framing (quote/charge for
 * work, can-you-fix, need-a-contractor, bring materials...). */
const SERVICE_WORK = '(trim|repair|fix|paint|roof|hvac|plumbing|electrical|flooring|drywall|siding|gutter|deck|fence|kitchen|bathroom|remodel|renovation|handyman|contractor|work)';
const CONTRACTOR_SERVICE_PATTERNS = [
  // Quote / price / charge FOR WORK (Patrick's three asks).
  new RegExp(`\\b(quote|estimate|bid)\\b[^.!?]{0,40}\\b${SERVICE_WORK}\\b`),
  new RegExp(`\\b${SERVICE_WORK}\\b[^.!?]{0,40}\\b(quote|estimate|bid)\\b`),
  /\bhow much (do|would|will|can) you charge\b/,
  /\bwhat (do|would|will) you charge\b/,
  new RegExp(`\\b(price|cost|charge)\\b[^.!?]{0,30}\\b(for|to)\\b[^.!?]{0,30}\\b${SERVICE_WORK}\\b`),
  new RegExp(`\\bhow much\\b[^.!?]{0,30}\\b(to|for)\\b[^.!?]{0,30}\\b(fix|repair|paint|install|replace|${SERVICE_WORK})\\b`),
  // Can/do/will you do the work.
  /\b(can|could|do|will|would) you (come )?(fix|repair|paint|install|replace|patch|do the work|handle the work)\b/,
  /\bdo you do (repairs?|trim|painting|roofing|plumbing|electrical|handyman|contractor|remodel)/,
  // Need / looking for a tradesperson.
  /\b(need|looking for|hire|hiring|want|get) (a |an |someone|somebody)?(contractor|handyman|plumber|electrician|roofer|painter|carpenter)\b/,
  /\b(need|looking for) someone to (fix|repair|paint|install|replace)\b/,
  /\bare you (a |an )?(contractor|handyman|plumber|electrician|roofer|painter|carpenter)\b/,
  // Trim-work / job framing Patrick used verbatim in substance.
  /\btrim work\b/,
  // In-person service logistics: materials/paint on hand.
  /\bbring (the |your )?(materials|paint|tools|supplies|lumber)\b/,
  /\bi (already )?have (the )?paint( already)?\b/,
  /\bi'?ll (supply|provide|buy) (the )?(materials|paint)\b/,
];

/** True when ONE inbound asks for contractor/repair service. */
function isContractorServiceRequest(rawText) {
  const text = normalize(rawText);
  if (!text) return false;
  return CONTRACTOR_SERVICE_PATTERNS.some((re) => re.test(text));
}

/** Inbound bodies from history + current (deduped newest repeat). */
function threadInboundBodies(history, currentText) {
  const bodies = (Array.isArray(history) ? history : [])
    .filter((m) => m && m.direction === 'inbound' && m.body)
    .map((m) => String(m.body));
  const cur = String(currentText || '').trim();
  if (cur && normalize(bodies[bodies.length - 1] || '') !== normalize(cur)) bodies.push(cur);
  return bodies;
}

/** True when any inbound in the thread requested contractor service. */
function threadHasContractorIntent(history, currentText) {
  return threadInboundBodies(history, currentText).some(isContractorServiceRequest);
}

/* "Meet at the property / do not call / bring materials" — an
 * in-person (service) confirmation. Never a seller-call pick, and
 * after a booking it means the booking is wrong: flag + seal, no
 * further texts (bot never cancels — Troy does; see handler). */
function isInPersonServiceConfirmation(rawText) {
  const text = normalize(rawText);
  if (!text) return false;
  if (/\bbring (the |your )?(materials|paint|tools|supplies|lumber)\b/.test(text)) return true;
  const meetAtProperty = /\bmeet (you |me )?(at|@) (the |my )?(property|house|home|place)\b/.test(text)
    || /\bsee you at (the |my )?(property|house|home|place)\b/.test(text);
  const noCall = /\b(do not|don'?t|dont|no need to|never) call\b/.test(text);
  return meetAtProperty && (noCall || /\bmaterials|paint|tools\b/.test(text));
}

const STRONG_SELL_PATTERNS = [
  /\b(want|wanna|looking|thinking|considering|open|ready|need|have|trying|plan|planning|hoping|interested|willing) (to |in |about )?(sell|selling)\b/,
  /\b(sell|selling) (it|the|my|our|this|that) (house|home|property|place|lot)?\b/,
  /\bfor sale by owner\b/,
  /\bmake me (an |and |the )?offer\b/,
  /\b(make|send|give) (me )?(an |and |the )?offer\b/,
  /\bwant (an |a )?(cash )?offer\b/,
  /\btalk about selling\b/,
  /\bchat about selling\b/,
];
const AFFIRMATIVE_RE = /^\s*(yes|yeah|yep|yup|sure|ok|okay|sounds good|i am|i do|absolutely|definitely)\b/i;
const SELL_QUESTION_RE = /\b(sell|selling|offer|open to (a )?(quick )?(chat|call|talk)|quick chat about|talk about (it|the (house|property|place)))\b/i;

/**
 * Explicit confirmed selling intent in the thread: strong sell/offer
 * language, asking our price/offer, asking for a call about the
 * property, a yes to a sell/chat-about-it question, own-other-
 * property, a visit invitation, or engaged qualify answers
 * (condition/motivation substance in a selling conversation).
 * Affirmative + date/time alone is NOT intent. Contractor-service
 * intent with no strong sell language cancels every weaker signal —
 * Patrick's "Yes, Saturday 9am" can never read as selling intent.
 */
function hasExplicitSellingIntent(history, currentText) {
  const bodies = threadInboundBodies(history, currentText);
  const strong = bodies.some((b) => STRONG_SELL_PATTERNS.some((re) => re.test(normalize(b))))
    || bodies.some((b) => !!detectOwnOtherProperty(b));
  if (threadHasContractorIntent(history, currentText) && !strong) return false;
  if (strong) return true;
  if (bodies.some((b) => isPriceAsk(b) || isNamedPriceAsk(b))) return true;
  if (bodies.some((b) => sellerAsksCall(b))) return true;
  if (bodies.some((b) => isVisitInvitation(b))) return true;
  if (sellerEngagedQualify(history, currentText)) return true;
  // Yes answering a sell / chat-about-the-property question.
  const msgs = Array.isArray(history) ? history : [];
  let lastOutbound = '';
  for (const m of msgs) {
    if (!m || !m.body) continue;
    if (m.direction === 'outbound') { lastOutbound = String(m.body); continue; }
    // Affirmative WITH a time in the same breath is a pick, not a
    // yes to selling — intent must be confirmed separately first.
    if (m.direction === 'inbound' && AFFIRMATIVE_RE.test(String(m.body))
      && !hasExplicitTimeMention(m.body)
      && SELL_QUESTION_RE.test(lastOutbound)) return true;
  }
  const cur = String(currentText || '');
  if (AFFIRMATIVE_RE.test(cur) && !hasExplicitTimeMention(cur) && SELL_QUESTION_RE.test(lastOutbound)) return true;
  return false;
}

/** One polite not-contractor close; sent at most once per thread. */
const CONTRACTOR_CLOSE_TEXT = "Sorry for the mix-up — we're not contractors, so we can't quote or do repair work. I'll make sure we don't reach out again. Take care.";
function contractorCloseAlreadySent(history) {
  return (Array.isArray(history) ? history : []).some((m) => {
    if (!m || m.direction !== 'outbound') return false;
    const body = String(m.body || '');
    return body.trim() === CONTRACTOR_CLOSE_TEXT
      || /\bnot (a )?contractors?\b/i.test(body)
      || /\bwe'?re not contractors\b/i.test(body)
      || /\bdon'?t do (repairs?|contractor|that kind of) work\b/i.test(body);
  });
}

module.exports = {
  classifyInbound,
  isOptOut,
  isHardOptOut,
  isStopSignOptOut,
  isNotOwner,
  isIdentityDenial,
  isSoldNotForSale,
  isListed,
  isAuctionSale,
  isCoOwnerNoAgree,
  isWorkingWithSomeone,
  isDeceased,
  CONDOLENCE_TEXT,
  condolenceAlreadySent,
  isHostile,
  isSpam,
  isRejection,
  isLeadingNoRejection,
  isBareNo,
  bareNoSeals,
  lastOutboundAskedYesNoQuestion,
  isReaction,
  isAbsurdPrice,
  absurdPriceBranches,
  ABSURD_PRICE_MULTIPLE,
  ABSURD_PRICE_ABSOLUTE,
  isFirmPrice,
  isFirmPriceBurst,
  isConditionalFirmPrice,
  isConditionalFirmPriceBurst,
  contactIsDnd,
  contactIsLandline,
  contactIsBuyer,
  contactPropertyAddress,
  withinHours,
  hourInTimezone,
  normalize,
  detectDecline,
  isAcknowledgment,
  lastOutboundWasBookingConfirmation,
  lastOutboundConfirmedCall,
  isTimeOfferText,
  normalizeOfferText,
  inboundReengagesTimes,
  offerAlreadySent,
  replyAlreadySent,
  replyAlreadySentForInbound,
  REPLY_DUPLICATE_WINDOW_MS,
  isDeclineText,
  lastOutboundInfo,
  historyTailDebug,
  weekdayOf,
  isPriceAsk,
  isNamedPriceAsk,
  sellerEngagedQualify,
  sellerAsksCall,
  countPriceAsks,
  inboundBurst,
  earlierInboundBodies,
  establishedPriceSeal,
  establishedListedSeal,
  isVisitInvitation,
  hasExplicitTimeMention,
  lastOutboundAskedForPhotos,
  isPhotoSendReply,
  isClearWrongPerson,
  isBareWrongNumber,
  threadShowsNegotiation,
  extractPhoneNumbers,
  detectOwnerReferral,
  detectOwnOtherProperty,
  isQualifyFirstQuestion,
  isTimesRejectedAskWindow,
  isPostClosingPushback,
  isClosingText,
  closingAlreadySent,
  extractStreetAddress,
  stripForeignMonth,
  detectClosingCostsQuestion,
  detectWholesalerQuestion,
  detectAddressQuestion,
  COMPANY_WEBSITE_TEXT,
  detectLocalQuestion,
  LOCAL_PRESENCE_TEXT,
  detectCompanyQuestion,
  detectIdentityQuestion,
  isContractorServiceRequest,
  threadHasContractorIntent,
  isInPersonServiceConfirmation,
  hasExplicitSellingIntent,
  CONTRACTOR_CLOSE_TEXT,
  contractorCloseAlreadySent,
};
