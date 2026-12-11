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

console.log(`\n${n} passed, 0 failed`);
