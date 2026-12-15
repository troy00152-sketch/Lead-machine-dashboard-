'use strict';
/* Dec 11, 2026 — Steven Turner (Carolina): bare "No" to the cold
   first text at 11:14 AM never sealed, while "Not for sale" (Earl
   Cook) and "Stop" (David Jones) sealed the same hour. Root cause:
   the Nov 11 bare-"No" exemption sealed only when the last outbound
   asked a yes/no question, and none of the five cold first-text
   variants passes that grammar test. Fix: context decides — first
   inbound after our cold text = refusal (seal); mid-conversation
   bare "No" = an answer (no seal) unless the last outbound question
   was the sell-interest ask itself. */
const assert = require('node:assert/strict');
const g = require('./bot/src/guards');
let n = 0;
const t = (name, fn) => { fn(); n++; console.log('ok -', name); };

// All five cold first-text shapes (cc-workflows-config.js, rendered):
// a bare "No"/"Nope"/"Nah" as the FIRST inbound seals on every one.
const COLD = [
  "Hi Steven, Alex with Direct Property Buyers. I came across 123 Main St and wanted to see if you'd be open to a quick chat about it.",
  "Hey Steven, Jordan here. I came across 123 Main St and wanted to see if you'd be open to a quick chat about it.",
  'Steven, quick question — is 123 Main St still yours? I may have a way to take it off your hands with no hassle.',
  "Hi Steven, Morgan here — I came across 123 Main St and wanted to see if you'd be open to a quick chat about it.",
  "Steven, 123 Main St came across my desk — it fits what we're working on in your area. Open to a quick chat about it?",
];
for (const body of COLD) {
  for (const reply of ['No', 'Nope', 'Nah.', 'no']) {
    t(`cold first reply "${reply}" seals: ${body.slice(0, 40)}...`, () => {
      const v = g.classifyInbound(reply, [{ direction: 'outbound', body }]);
      assert.equal(v.verdict, 'silence-dnd');
      assert.equal(v.category, 'rejection');
    });
  }
}

// Mid-conversation factual answers never seal (Gatlin shape included).
const FACTUAL = [
  'Is it listed with a realtor right now?',
  'Do you still owe anything on the place?',
  'Are you the owner?',
  'How old is the roof?',
  'What price are you thinking?',
  'Would Monday at 9:00 AM work for a quick chat?',
];
for (const q of FACTUAL) {
  t(`mid-conversation "No" after "${q}" stays live`, () => {
    const hist = [
      { direction: 'outbound', body: COLD[0] },
      { direction: 'inbound', body: 'maybe, depends on price' },
      { direction: 'outbound', body: q },
    ];
    // Includes the Monday time offer: declining a time is not
    // declining the deal.
    assert.equal(g.classifyInbound('No', hist).verdict, 'proceed');
  });
}

// Mid-conversation refusal of the sell-interest ask itself seals.
for (const q of [
  'Would you consider selling it as-is?',
  'Are you open to a quick chat about selling?',
  'Want to talk numbers on it?',
]) {
  t(`mid-conversation "No" after sell ask "${q}" seals`, () => {
    const hist = [
      { direction: 'outbound', body: COLD[0] },
      { direction: 'inbound', body: 'who is this' },
      { direction: 'outbound', body: q },
    ];
    assert.equal(g.classifyInbound('No', hist).verdict, 'silence-dnd');
  });
}

// No context = fail open, exactly as before.
t('bare No with no history proceeds', () => {
  assert.equal(g.classifyInbound('No').verdict, 'proceed');
  assert.equal(g.classifyInbound('No', []).verdict, 'proceed');
  assert.equal(g.classifyInbound('No', [{ direction: 'inbound', body: 'hello' }]).verdict, 'proceed');
});

// The rest of the refusal family still seals on words alone.
t('non-bare refusals seal context-free', () => {
  assert.equal(g.classifyInbound('Not interested').verdict, 'silence-dnd');
  assert.equal(g.classifyInbound('Not for sale').verdict, 'silence-dnd');
  assert.equal(g.classifyInbound('Stop').verdict, 'silence-dnd');
  assert.equal(g.classifyInbound("I don't want to sell").verdict, 'silence-dnd');
  assert.equal(g.classifyInbound('No thanks').verdict, 'silence-dnd');
});

// Engagement is not a refusal.
t('engaged replies stay live', () => {
  const hist = [{ direction: 'outbound', body: COLD[0] }];
  assert.equal(g.classifyInbound('No, it is not listed', hist).verdict, 'proceed');
  assert.equal(g.classifyInbound('Not yet, maybe in spring', hist).verdict, 'proceed');
});

// Dec 11, 2026 — Ronald Kelly (Birmingham): plain "No" 1:39 PM after
// the 1:38 PM cold text, unsealed at 1:46 PM. Root cause: the handler
// loads history after the webhook, so the triggering "No" is the
// trailing inbound IN history; bareNoSeals counted it as prior
// engagement and fell into the mid-conversation branch, where cold
// variants A/B/C/D have no sell-interest question. The cases above
// fed history without the current inbound — the shape that never
// happens live. These feed the real handler shape.
const BIRMINGHAM_COLD = [
  "Hi Ronald, Riley with Direct Property Buyers. I came across 123 Main St and wanted to see if you'd be open to a quick chat about it.",
  "Hey Ronald, Avery here. I came across 123 Main St and wanted to see if you'd be open to a quick chat about it.",
  'Ronald, quick question — is 123 Main St still yours? I may have a way to take it off your hands with no hassle.',
  "Hi Ronald, Casey here — I came across 123 Main St and wanted to see if you'd be open to a quick chat about it.",
  "Ronald, 123 Main St came across my desk — it fits what we're working on in your area. Open to a quick chat about it?",
];
for (const body of BIRMINGHAM_COLD) {
  for (const reply of ['No', 'Nope', 'Nah.']) {
    t(`Ronald shape (current inbound in history) "${reply}" seals: ${body.slice(0, 40)}...`, () => {
      const hist = [
        { direction: 'outbound', body },
        { direction: 'inbound', body: reply },
      ];
      const v = g.classifyInbound(reply, hist);
      assert.equal(v.verdict, 'silence-dnd');
      assert.equal(v.category, 'rejection');
    });
  }
}

// Mid-conversation factual "No" with current inbound in history
// still stays live (the exclusion removes only the triggering one).
for (const q of FACTUAL) {
  t(`mid-conversation "No" in-history after "${q}" stays live`, () => {
    const hist = [
      { direction: 'outbound', body: COLD[0] },
      { direction: 'inbound', body: 'maybe, depends on price' },
      { direction: 'outbound', body: q },
      { direction: 'inbound', body: 'No' },
    ];
    assert.equal(g.classifyInbound('No', hist).verdict, 'proceed');
  });
}

// Sell-interest refusal with current inbound in history still seals.
t('mid-conversation sell-ask "No" in-history seals', () => {
  const hist = [
    { direction: 'outbound', body: COLD[0] },
    { direction: 'inbound', body: 'who is this' },
    { direction: 'outbound', body: 'Would you consider selling it as-is?' },
    { direction: 'inbound', body: 'No' },
  ];
  assert.equal(g.classifyInbound('No', hist).verdict, 'silence-dnd');
});

// Dec 11, 2026 — Leo Jolly (Carolina) 2:35 PM: leading-"No" sentence
// rejection mid-conversation. "No and I quote: I'm Amber with Direct
// Property Buyers - a local team that works directly with owners
// around here." drew two bot re-pitches; sealed only on the 2:36 PM
// "No take me off the list". Leading No + quote/mock/rhetorical
// context seals like plain No; factual leading-No stays live.
const LEO_HIST = [
  { direction: 'outbound', body: COLD[0] },
  { direction: 'inbound', body: 'who is this' },
  { direction: 'outbound', body: 'Is selling the place on Reedy Branch even on your mind?' },
];
for (const reply of [
  "No and I quote: I'm Amber with Direct Property Buyers - a local team that works directly with owners around here.",
  'Why would I be thinking about the place on reedy branch',
  'No, why would I be thinking about selling it?',
  'Nope, why would anyone sell to a text?',
  "Nah, I quote: 'local team that works directly with owners' — sure.",
  'No — quoting you: "works directly with owners around here"',
  'No, what makes you think I want to sell?',
  "No, I'm not selling it.",
  'No, not interested in any offer.',
  "Nope, don't want to talk numbers.",
  'No and don\'t text me again.',
  'No, leave me alone.',
  'No, how did you get my number?',
  'No take me off the list',
]) {
  t(`Leo leading-No rejection seals: "${reply.slice(0, 48)}..."`, () => {
    const hist = [...LEO_HIST, { direction: 'inbound', body: reply }];
    const v = g.classifyInbound(reply, hist);
    assert.equal(v.verdict, 'silence-dnd');
    // "take me off the list" seals as opt-out, the rest as rejection.
    assert.ok(['rejection', 'opt-out'].includes(v.category), v.category);
  });
}
for (const reply of [
  'No, the roof is new',
  'No, I own it free and clear',
  'No tenants, vacant',
  'No, it is not listed',
  "No, I'm not listed with anyone",
  "No, I don't owe anything on it",
  'No and it\'s vacant, nobody living there',
  'Nope, roof is about 3 years old',
  'Nah, I own it outright — what number are you thinking?',
  'No, why do you ask? What are you offering?',
  'No, "as-is" means what exactly?',
]) {
  t(`factual leading-No stays live: "${reply.slice(0, 48)}"`, () => {
    const hist = [...LEO_HIST, { direction: 'inbound', body: reply }];
    assert.equal(g.classifyInbound(reply, hist).verdict, 'proceed');
  });
}


// Dec 15, 2026 — PAUL SPEARS (Indianapolis): plain "No" mid-thread
// after a statement (no live question) drew a polite close, no seal.
// Bare "No" not answering a live factual/price/time question seals.
for (const lastOut of [
  "I'm Amber with Direct Property Buyers - a local team that works directly with owners around here.",
  'Got it, thanks for getting back to me.',
  'No worries at all, appreciate your time.',
]) {
  t(`Paul shape: bare "No" after statement seals: "${lastOut.slice(0, 40)}..."`, () => {
    const hist = [
      { direction: 'outbound', body: COLD[0] },
      { direction: 'inbound', body: 'who is this' },
      { direction: 'outbound', body: lastOut },
      { direction: 'inbound', body: 'No' },
    ];
    const v = g.classifyInbound('No', hist);
    assert.equal(v.verdict, 'silence-dnd');
    assert.equal(v.category, 'rejection');
  });
}

// Dec 15, 2026 — Nidia Martinez (Carolina): "Not really" answering
// sell-interest must seal silent, never draw a referral question.
for (const reply of ['Not really', 'not really.', 'No, not really']) {
  t(`Nidia shape: "${reply}" to sell-interest seals`, () => {
    const hist = [
      { direction: 'outbound', body: COLD[0] },
      { direction: 'inbound', body: 'what is this about' },
      { direction: 'outbound', body: 'Would you consider selling 118 Minuteman Ln as-is?' },
      { direction: 'inbound', body: reply },
    ];
    const v = g.classifyInbound(reply, hist);
    assert.equal(v.verdict, 'silence-dnd');
    assert.equal(v.category, 'rejection');
  });
  t(`cold first reply "${reply}" seals`, () => {
    const v = g.classifyInbound(reply, [{ direction: 'outbound', body: COLD[0] }]);
    assert.equal(v.verdict, 'silence-dnd');
  });
}
// Factual answer stays live.
t('"Not really" answering a factual question stays live', () => {
  const hist = [
    { direction: 'outbound', body: COLD[0] },
    { direction: 'inbound', body: 'maybe' },
    { direction: 'outbound', body: 'Is the house vacant right now?' },
  ];
  assert.equal(g.classifyInbound('Not really', hist).verdict, 'proceed');
});

console.log(`\n${n} passed, 0 failed`);
