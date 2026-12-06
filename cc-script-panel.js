// cc-script-panel.js — Live AI script panel (Dec 5, 2026 — Troy: line-for-line on every call).
//
// ONE panel, mounted in every dialer: the conversation-thread dialer
// (conversations.html, beside the call box) and the triple-line dialer
// (dialer.html, the Live coach pane). Same panel, same behavior.
//
// HOW IT WORKS
// - Opener pre-rendered at dial time: startCall() renders the opener
//   synchronously from the deterministic script tree — zero network,
//   zero wait at answer.
// - Six moves, one at a time: Open, Person, Pain, Paths, Number,
//   Next Step. The current move is highlighted; done moves tick off.
// - Live listening (cc-live-listen.js, Dec 5, 2026 — Troy: the next
//   line must ALREADY be there the moment the seller stops): the
//   listener taps the seller's remote audio, transcribes rolling
//   interim chunks as he speaks, and feeds this panel two ways —
//   previewSellerSaid (interim: the reply renders instantly, before
//   he stops — zero wait at the stop) and sellerSaid (final turn:
//   the move advances). The panel itself never listens; it only
//   takes text, so the no-AI-voice rule below still holds in full.
// - Instant lines: tapping what the seller just said swaps the next
//   line immediately from the tree (zero LLM wait). Newest line on top,
//   earlier lines below (Trellus pattern).
// - Objections are triggered cards from a vetted keyword map —
//   including Troy's approved "let me think about it" line. The AI is
//   the backup, only for seller lines nothing matches.
// - AI (DeepSeek v4.1 Flash on OpenRouter, via the cc-script-suggest
//   function) answers ONLY off-script turns. It never blocks the
//   scripted line: if it is slow or down, the line on screen stands.
// - Tone: the panel reads the seller's words — including grief — and
//   slows down with softer words, never rushing them. Manual override
//   buttons too. Dec 5, 2026 (Troy): sad/grieving -> the soft line,
//   aggressive/upset -> the calm, de-escalating line, re-classified
//   from the seller's actual words on EVERY turn (never a stale tone),
//   and the detected tone shows in the amber cue above SAY THIS.
//   A failed AI suggest shows a LOUD banner above SAY THIS — the
//   scripted line on screen is never silently left up.
// - TEXT ONLY. The panel NEVER speaks: no speech synthesis, no audio,
//   no TTS, no voice. It shows Troy (or Irish) the next line to READ
//   himself. There is no AI voice on calls, ever.
//
// DOM: built with createElement/textContent only (no innerHTML), so the
// panel is testable in a vm with a fake DOM and seller text can never
// inject markup.
(function (global) {
  'use strict';

  var SUGGEST_URL = '/.netlify/functions/cc-script-suggest';
  var SUGGEST_TIMEOUT_MS = 10000;
  // History is capped at the last 6 turns (Dec 5, 2026 — PIN FIX:
  // the box must never move; history below it gets its own scroll
  // region instead of growing the panel without bound).
  var HISTORY_MAX = 6;

  // ------------------------------------------------------------------
  // Helpers
  // ------------------------------------------------------------------
  function firstName(name) {
    var n = String(name || '').trim();
    return n ? n.split(/\s+/)[0] : '';
  }
  function streetOf(address) {
    var a = String(address || '').trim();
    if (!a) return '';
    return a.split(',')[0].trim();
  }
  function fmtMoney(v) {
    if (v === undefined || v === null || v === '') return '';
    var n = Number(String(v).replace(/[^0-9.]/g, ''));
    if (isNaN(n) || !n) return String(v);
    return '$' + Math.round(n).toLocaleString('en-US');
  }
  function fill(tpl, ctx) {
    var c = ctx || {};
    var out = String(tpl || '');
    var map = {
      caller: c.caller || 'Troy',
      firstName: firstName(c.sellerName),
      sellerName: c.sellerName || '',
      street: streetOf(c.address),
      address: c.address || '',
      city: c.city || '',
      lao: fmtMoney(c.lao),
      mao: fmtMoney(c.mao),
      arv: fmtMoney(c.arv),
    };
    Object.keys(map).forEach(function (k) {
      out = out.split('{' + k + '}').join(map[k]);
    });
    return out;
  }
  function norm(s) {
    return String(s || '').toLowerCase().replace(/[^a-z0-9$ ]+/g, ' ').replace(/\s+/g, ' ').trim();
  }

  // ------------------------------------------------------------------
  // Tone detection — reads the seller's words, including grief.
  // Dec 5, 2026 (Troy): the line must match HOW the seller is
  // speaking, every turn. Sad words land in the grieving family
  // (softer, slower, never rushing them); aggressive / upset words
  // land in the firm family (calm, non-confrontational, de-escalate).
  // Labels stay the four the spec names — grieving / firm / rushed /
  // warm — classified only from the seller's actual words.
  // ------------------------------------------------------------------
  var TONE_RE = {
    grieving: /\b(passed away|passed|died|death|funeral|buried|lost my (mom|mother|dad|father|husband|wife|brother|sister|son|daughter)|grieving|just lost|she died|he died|sad|sadness|depress(ed|ing)?|crying|tears|heartbroken|heartbreak|i miss (him|her|them|mom|dad)|it'?s been (so )?hard|really hard|difficult time|tough time|struggling)\b/i,
    firm: /\b(insulting|scam|stop calling|don't call|leave me alone|take me off|remove me|harassing|angry|mad|furious|upset|frustrated|annoyed|yelling|shouting|screaming|how dare|ridiculous|waste of (my )?time|don'?t waste|this is stupid|you people)\b/i,
    rushed: /\b(busy|in a hurry|in a rush|running late|no time|gotta go|got to go|make it quick|hurry)\b/i,
    warm: /\b(sure|happy to|go ahead|sounds good|okay,? what|let'?s do it)\b/i,
  };
  var TONE_CUE = {
    grieving: 'Slow down — they\u2019re grieving. Softer words, no rush. Let them finish.',
    firm: 'They\u2019re firm — don\u2019t push. Short, respectful, one question at most.',
    rushed: 'They\u2019re rushed — keep it to thirty seconds and one question.',
    warm: 'They\u2019re warm — keep moving, don\u2019t stall.',
    neutral: '',
  };
  function detectTone(text) {
    var t = String(text || '');
    if (TONE_RE.grieving.test(t)) return 'grieving';
    if (TONE_RE.firm.test(t)) return 'firm';
    if (TONE_RE.rushed.test(t)) return 'rushed';
    if (TONE_RE.warm.test(t)) return 'warm';
    return 'neutral';
  }

  // ------------------------------------------------------------------
  // The six moves — Troy's voice: plain, direct, short sentences.
  // {caller} = Troy/Irish. {firstName}/{street}/{city} from the deal.
  // {lao}/{mao} only render when the contact panel has verified numbers.
  // ------------------------------------------------------------------
  var MOVES = [
    {
      id: 'open', label: 'Open',
      line: 'Hi, is this {firstName}? This is {caller} \u2014 I was calling about your house on {street}. I know this is out of the blue, but do you have about 30 seconds?',
      lineNoName: 'Hi, this is {caller} with Direct Property Buyers \u2014 I\u2019m calling about your place at {address}. Do you have about 30 seconds?',
      lineBare: 'Hi, this is {caller} with Direct Property Buyers \u2014 we buy houses in the area for cash, as-is. Is now an okay time for two quick questions?',
      soft: 'Hi, is this {firstName}? This is {caller} \u2014 I know this might not be the best time. I\u2019m calling about the house on {street}. Is it okay if I ask you one quick thing?',
      calm: 'Hi, is this {firstName}? This is {caller} \u2014 I\u2019ll keep this quick, I promise. I\u2019m calling about your house on {street}. Do you have about 30 seconds?',
      replies: [
        { say: 'Yes, go ahead', match: 'yes', next: 1 },
        { say: 'Who is this?', match: 'who is this', next: null, line: 'I\u2019m {caller} with Direct Property Buyers \u2014 we take on a handful of places a year around {city}, as-is, and we cover the closing costs. Is yours something you\u2019d ever consider selling?' },
        { say: 'I\u2019m busy', match: 'busy', next: null, line: 'No problem \u2014 thirty seconds. Are you the owner of {address}, and would you ever consider selling it?' },
        { say: 'How\u2019d you get my number?', match: 'number', next: null, line: 'Your name came up on a county list for the area \u2014 we take on a handful of places a year around {city}. I\u2019m just calling to ask if selling is something you\u2019d ever consider.' },
        { say: 'Not interested', match: 'not interested', next: null, line: 'Totally understand \u2014 thanks for your time.', end: true },
      ],
    },
    {
      id: 'person', label: 'Person',
      line: 'Are you the owner of the place \u2014 and would you be the one to decide on selling it?',
      soft: 'No rush at all \u2014 whenever you\u2019re ready. Are you the one who\u2019d decide on selling it, or is that someone else in the family?',
      calm: 'Understood \u2014 I\u2019ll keep this short. Are you the owner of the place, and would you be the one to decide on selling it?',
      replies: [
        { say: 'Yes, I\u2019m the owner', match: 'yes', next: 2 },
        { say: 'Someone else decides', match: 'someone else', next: null, line: 'Totally fair. Who\u2019s the one who\u2019d decide \u2014 and when can we get all of you on one call?' },
        { say: 'I don\u2019t own it', match: 'don\u2019t own', next: null, line: 'My mistake. Do you know who does, by any chance?', end: true },
      ],
    },
    {
      id: 'pain', label: 'Pain',
      line: 'What\u2019s the situation with it \u2014 are you living there, renting it out, or is it sitting empty? And what\u2019s got you thinking about selling?',
      soft: 'Take your time \u2014 there\u2019s no hurry here. What\u2019s the situation with the place, and what\u2019s got you thinking about it?',
      calm: 'Fair enough \u2014 one quick question and I\u2019ll let you go. Are you living there, renting it out, or is it sitting empty?',
      replies: [
        { say: 'They explain the situation', match: 'situation', next: 3 },
        { say: 'Not sure about selling', match: 'not sure', next: null, line: 'Have you considered what your home could sell for in today\u2019s market? Prices are strong in your area.' },
        { say: 'It needs a lot of work', match: 'work', next: null, line: 'That\u2019s what we take on. Walk me through it \u2014 roof, A/C, kitchen, floors. What\u2019s the worst of it?' },
      ],
    },
    {
      id: 'paths', label: 'Paths',
      line: 'Here\u2019s how it works with us \u2014 we take it as-is, no repairs, no commissions, we cover the closing costs, and you pick the closing date. Sound like something worth talking through?',
      soft: 'Whenever you\u2019re ready \u2014 we take it as-is, no repairs, no commissions, we cover the closing costs, and you pick the date. No pressure at all.',
      calm: 'I hear you. Here\u2019s the short version: as-is, no repairs, no commissions, we cover the closing costs, you pick the date. That\u2019s it.',
      replies: [
        { say: 'Sounds fair \u2014 what\u2019s the number?', match: 'number', next: 4 },
        { say: 'How does this work?', match: 'how does', next: null, line: 'Straightforward \u2014 we look at the place, if it\u2019s the right fit we agree on a number, we sign a two-page agreement, it goes to the title company, and you close on your date. As-is, no repairs, no commissions.' },
        { say: 'I need to think about it', match: 'think', next: null, line: 'What part would you want to think through \u2014 the process, the paperwork, or the price?' },
      ],
    },
    {
      id: 'number', label: 'Number',
      line: 'If the numbers work, we\u2019d open at {lao} \u2014 that\u2019s where we\u2019d have to be to take it as-is and close fast. What were you thinking?',
      soft: 'If the numbers work, we\u2019d open at {lao} \u2014 and only if that feels right to you. There\u2019s no rush to decide anything today.',
      calm: 'I understand. To take it as-is and close fast, we\u2019d be at {lao}. That\u2019s where the numbers put us \u2014 no pressure either way.',
      lineNoPrice: 'My partner mentioned a range, but he never saw the place. Where are you at on it?',
      noteNoPrice: 'No verified number yet \u2014 run comps first, then open at LAO. Don\u2019t guess a price on the call.',
      replies: [
        { say: 'That\u2019s too low', match: 'too low', next: null, line: 'I understand. To take it as-is and close fast, that\u2019s where we have to be. A realtor may get you more if you want to go the fixed-up, open-market route.' },
        { say: 'Let me think about it', match: 'think', next: null, line: 'What part would you want to think through \u2014 the process, the paperwork, or the price?' },
        { say: 'Make me an offer', match: 'offer', next: null, line: 'I can \u2014 with the numbers we\u2019ve got, we\u2019d be at {lao}. If that works, let\u2019s get my partner over to walk it and put it in writing.' },
        { say: 'Okay, let\u2019s do it', match: 'let\u2019s do it', next: 5 },
      ],
    },
    {
      id: 'next', label: 'Next Step',
      line: 'Let\u2019s lock in a time for my partner to walk it \u2014 would tomorrow work? After that I\u2019ll get you a firm number in writing.',
      soft: 'Whenever you\u2019re ready, we could lock in a time for my partner to walk it \u2014 your pace, no rush. Would sometime this week work?',
      calm: 'Understood \u2014 just one thing: would tomorrow work for my partner to walk it? After that you\u2019ll have a firm number in writing.',
      replies: [
        { say: 'Yes, set it', match: 'yes', next: null, line: 'Done \u2014 my partner will call to confirm the time. Thanks, {firstName}, talk soon.', end: true },
        { say: 'Call me back next week', match: 'next week', next: null, line: 'No problem. Before we set that up \u2014 is this a no, or is there a number that would make it a yes?' },
        { say: 'Send it in writing', match: 'writing', next: null, line: 'My partner can get the agreement over to you once we\u2019ve got the details sorted \u2014 what\u2019s the best email?' },
      ],
    },
  ];

  // ------------------------------------------------------------------
  // Objection map — vetted lines, keyword-triggered, instant.
  // Checked before the LLM. `next: null` = line swaps, move stays.
  // `pass: true` = listed with a realtor: no offer, no chase.
  // `dnc: true` = do-not-call: close respectfully, file it after.
  // ------------------------------------------------------------------
  var OBJECTIONS = [
    { re: /let me think|need to think|think about it|sleep on it/i, tag: 'Stall', line: 'What part would you want to think through \u2014 the process, the paperwork, or the price?' },
    { re: /too low|that'?s low|insulting|lowball/i, tag: 'Price', line: 'I understand. To take it as-is and close fast, that\u2019s where we have to be. A realtor may get you more if you want to go the fixed-up, open-market route.' },
    { re: /listed|with a realtor|with an agent|my realtor|my agent/i, tag: 'Listed \u2014 PASS', pass: true, line: 'Got it \u2014 if it\u2019s listed, I\u2019ll step back. If it doesn\u2019t sell, give me a shout.' },
    { re: /are you a (realtor|agent)/i, tag: 'Trust', line: 'No \u2014 I\u2019m not an agent. We work directly with owners, no middleman, and we cover the closing costs.' },
    { re: /wholesaler/i, tag: 'Trust', line: 'We work directly with owners and take places as-is. Sometimes we keep them, sometimes my partner handles the rehab. Either way you get paid at closing.' },
    { re: /scam|legit|is this real/i, tag: 'Trust', line: 'Fair question. Everything goes through a licensed title company \u2014 you\u2019d never hand us a dollar, they\u2019d hand you one at closing.' },
    { re: /who is this|who are you|who'?s this/i, tag: 'Trust', line: 'I\u2019m {caller} with Direct Property Buyers \u2014 we take on a handful of places a year around {city}, as-is, and we cover the closing costs.' },
    { re: /i'?m busy|not a good time|bad time/i, tag: 'Timing', line: 'No problem \u2014 thirty seconds. Are you the owner of {address}, and would you ever consider selling it?' },
    { re: /don'?t own|not my property|not the owner|wrong number/i, tag: 'Wrong person', line: 'My mistake. Do you know who does, by any chance?' },
    { re: /zillow|redfin|worth more/i, tag: 'Price', line: 'Zillow\u2019s never been inside. It doesn\u2019t know the roof, the A/C, or the flooring. What would it take to make it move-in ready?' },
    { re: /neighbor sold|next door sold/i, tag: 'Price', line: 'Was theirs updated? Ours has to work after repairs, and that\u2019s usually the whole difference.' },
    { re: /i need \$|i want \$|i'?m asking|my price is|have to get/i, tag: 'Price', line: 'Okay \u2014 help me understand where that number comes from, because ours is built off what it\u2019ll sell for after repairs.' },
    { re: /what'?s your (offer|price)|what is your (offer|price)|what'?s the price|what are you offering|what would you pay|how much would you pay/i, tag: 'Price', line: 'If the numbers work, we\u2019d open at {lao} \u2014 that\u2019s where we\u2019d have to be to take it as-is and close fast.', needsPrice: true },
    { re: /make me an offer|just give me|give me a number/i, tag: 'Price', line: 'I can \u2014 with the numbers we\u2019ve got, we\u2019d be at {lao}. If that works, let\u2019s get my partner over to walk it and put it in writing.', needsPrice: true },
    { re: /is that your best|best you can do|best number/i, tag: 'Price', line: 'That\u2019s where the numbers put us today. If something about the place changes what we know, tell me and I\u2019ll take another look.' },
    { re: /do a little better|can you do better|come up a bit|move up/i, tag: 'Price', line: 'Maybe. What number gets this signed today?' },
    { re: /talk to my (wife|husband|spouse)|check with my (wife|husband|spouse)/i, tag: 'Third party', line: 'Totally fair. When can we get back on a call with both of you?' },
    { re: /my (kids|son|daughter) handle/i, tag: 'Third party', line: 'Makes sense. What\u2019s the best way to get all of us on one call?' },
    { re: /my lawyer|my attorney|lawyer has to|attorney review/i, tag: 'Third party', line: 'Totally fair \u2014 once we\u2019ve talked through the details, my partner can get the agreement to your lawyer to look over.' },
    { re: /how does (this|it) work/i, tag: 'Process', line: 'Straightforward \u2014 we look at the place, if it\u2019s the right fit we agree on a number, we sign a two-page agreement, it goes to the title company, and you close on your date. As-is, no repairs, no commissions.' },
    { re: /pay any fees|any fees|who pays closing|closing costs/i, tag: 'Process', line: 'No commissions, and we cover the closing costs. What the agreement says is what you walk away with.' },
    { re: /have to fix|fix anything|make repairs|clean it out/i, tag: 'Condition', line: 'Nothing. We take it exactly as it sits \u2014 leave whatever you don\u2019t want.' },
    // Dec 5, 2026 (Troy, live Halima test): "Somebody's renting the
    // place right now" MUST match — bare "renting"/"rented"/"tenant(s)"
    // and somebody/someone('s) renting all count. Word boundaries so
    // "rent" never matches "different".
    { re: /\btenants?\b|\brented\b|\brenting\b|\brenters?\b|\bsome(one|body)(['’]?s)? renting\b/i, tag: 'Condition', line: 'Not a problem \u2014 we take places with tenants in them. Are they on a lease, month-to-month, or behind?' },
    { re: /mold|fire damage|water damage|flood damage/i, tag: 'Condition', line: 'We take those. Most fire damage is one room with a good place around it. What happened?' },
    { re: /can'?t let you inside|can'?t come inside|won'?t let you in|no showings/i, tag: 'Condition', line: 'That\u2019s alright. Can you walk me through it on the phone, or send a few photos?' },
    { re: /vacant|out of state|i live out of state/i, tag: 'Condition', line: 'That\u2019s the easiest kind for us. Want my partner to sort out access with you on the call?' },
    { re: /divorce|getting divorced/i, tag: 'Situation', line: 'Understood. Do you both have to sign, and are you both on the same page about selling?' },
    { re: /higher offer|better offer|another offer|got a higher/i, tag: 'Competing', line: 'That\u2019s great \u2014 why haven\u2019t you closed with them? Send it over.' },
    { re: /already signed|signed with (another|someone)/i, tag: 'Competing', line: 'Then I\u2019ll stay out of it \u2014 that\u2019s their deal. If it falls through, call me, that happens more than you\u2019d think.' },
    { re: /don'?t call (again|me)|take me off|remove me|stop calling/i, tag: 'DNC', dnc: true, line: 'Understood \u2014 I\u2019ll take you off my list right now. Sorry for the trouble.' },
    { re: /call me back next week|call me next week|call back next week/i, tag: 'Stall', line: 'No problem. Before we set that up \u2014 is this a no, or is there a number that would make it a yes?' },
    { re: /send me something in writing|something in writing|send it in writing|put it in writing|just email me|email me the offer/i, tag: 'Stall', line: 'My partner can get the agreement over to you once we\u2019ve got the details sorted \u2014 what\u2019s the best email?' },
    { re: /not in a rush|no rush/i, tag: 'Stall', line: 'That\u2019s fine \u2014 then let\u2019s not waste each other\u2019s time. If the number were right, would you sell today or would you still wait?' },
    { re: /how'?d you get my number|where'?d you get my number|where did you get/i, tag: 'Trust', line: 'Your name came up on a county list for the area \u2014 we take on a handful of places a year around {city}. I\u2019m just calling to ask if selling is something you\u2019d ever consider.' },
    { re: /not interested|don'?t want to sell/i, tag: 'Close', line: 'Totally understand \u2014 thanks for your time.', end: true },
    { re: /do you (actually )?have the money|proof of funds|send me proof/i, tag: 'Trust', line: 'Yes \u2014 and we\u2019ll put earnest money into escrow so you\u2019re not taking our word for it.' },
    { re: /my mortgage|what happens to the mortgage/i, tag: 'Process', line: 'It gets paid off at closing out of the sale proceeds. The title company handles it.' },
  ];
  // A line that quotes a number must never render with an empty price:
  // with no verified LAO/MAO on the deal, fall back to the reverse
  // anchor instead of inventing (or blanking) a figure.
  var NO_PRICE_LINE = 'My partner mentioned a range, but he never saw the place. Where are you at on it?';
  function resolveLine(tpl, ctx) {
    if (/\{(lao|mao)\}/.test(String(tpl || '')) && !ctx.lao && !ctx.mao) return NO_PRICE_LINE;
    return fill(tpl, ctx);
  }

  // Grief is checked FIRST, before every other objection: a grieving
  // seller gets the soft line and the slow-down cue, never a pitch.
  var GRIEF_RE = TONE_RE.grieving;
  var GRIEF_LINE = 'I\u2019m sorry \u2014 that\u2019s a hard thing. I don\u2019t want to add to it. Whenever you\u2019re ready, I\u2019m happy to talk about the place.';

  // ------------------------------------------------------------------
  // CSS — injected once. Uses the page's own variables (both dialer
  // pages define --panel/--line/--text/--muted/--accent) with fallbacks.
  // ------------------------------------------------------------------
  var CSS = [
    '.ccsp{font-family:inherit;color:var(--text,#e8f4ff)}',
    '.ccsp-head{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:8px}',
    '.ccsp-title{font-weight:800;font-size:15px}',
    '.ccsp-move{margin-left:auto;font-size:11px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:var(--accent,#00d4ff);border:1px solid var(--line,rgba(0,212,255,.22));border-radius:20px;padding:3px 9px}',
    '.ccsp-caller{display:flex;gap:4px}',
    '.ccsp-caller button{background:transparent;color:var(--muted,#7a9cc6);border:1px solid var(--line,rgba(0,212,255,.22));border-radius:20px;padding:3px 9px;font-size:11px;font-weight:700;cursor:pointer}',
    '.ccsp-caller button.on{background:rgba(0,212,255,.12);color:var(--accent,#00d4ff);border-color:var(--accent,#00d4ff)}',
    '.ccsp-moves{list-style:none;display:flex;gap:4px;flex-wrap:wrap;margin:0 0 10px;padding:0}',
    '.ccsp-moves li{font-size:11px;font-weight:700;color:var(--muted,#7a9cc6);border:1px solid var(--line,rgba(0,212,255,.22));border-radius:20px;padding:3px 8px}',
    '.ccsp-moves li.on{color:#001220;background:var(--accent,#00d4ff);border-color:var(--accent,#00d4ff)}',
    '.ccsp-moves li.done{color:var(--green,#00ffaa);border-color:var(--green,#00ffaa)}',
    '.ccsp-tone{display:none;margin:0 0 10px;padding:9px 11px;border:1px solid #ffb020;border-radius:8px;background:rgba(255,176,32,.10);color:#ffd9a0;font-size:13px;font-weight:700}',
    '.ccsp-tone.show{display:block}',
    '.ccsp-listen{display:none;margin:0 0 10px;font-size:12px;font-weight:700;color:var(--muted,#7a9cc6)}',
    '.ccsp-listen.show{display:block}',
    '.ccsp-listen.on{color:var(--green,#00ffaa)}',
    // PINNED UNIT (Dec 5, 2026 — Troy, live call: the SAY THIS box
    // scrolled up out of view as the seller kept talking and never
    // came back). Sticky inside the scrolling mount, docked at its
    // top, solid background + z-index so history scrolling underneath
    // never shows through or covers it.
    '.ccsp-pin{position:sticky;top:0;z-index:5;background:var(--panel,#161e2b);padding-bottom:2px}',
    '.ccsp-say{background:rgba(0,212,255,.08);border-left:4px solid var(--accent,#00d4ff);border-radius:6px;padding:12px 13px;margin-bottom:10px}',
    '.ccsp-say label{font-size:10px;font-weight:700;letter-spacing:.12em;text-transform:uppercase;color:var(--muted,#7a9cc6)}',
    '.ccsp-line{font-size:16px;line-height:1.5;font-weight:600;margin:4px 0 0}',
    '.ccsp-why{font-size:12px;color:var(--muted,#7a9cc6);margin-top:6px}',
    '.ccsp-ainote{font-size:12px;color:#ffb020;margin-top:6px}',
    // LOUD AI-failure banner (Dec 5, 2026 — Troy: a failed suggest
    // must not silently leave the old line up). 15px bold, amber,
    // directly above SAY THIS — unmissable mid-call.
    '.ccsp-aifail{display:none;margin:0 0 10px;padding:10px 12px;border:1px solid #ffb020;border-radius:8px;background:rgba(255,176,32,.16);color:#ffe1a8;font-weight:700;font-size:15px;line-height:1.4}',
    '.ccsp-aifail.show{display:block}',
    '.ccsp-pass{display:none;margin:0 0 10px;padding:10px 12px;border:1px solid var(--red,#ff4466);border-radius:8px;background:rgba(255,68,102,.14);color:#ffb3c0;font-weight:700;font-size:13px}',
    '.ccsp-pass.show{display:block}',
    '.ccsp-seller label{font-size:10px;font-weight:700;letter-spacing:.12em;text-transform:uppercase;color:var(--muted,#7a9cc6)}',
    '.ccsp-btns{display:grid;grid-template-columns:repeat(auto-fill,minmax(180px,1fr));gap:6px;margin:6px 0 10px}',
    '.ccsp-btns button{background:var(--panel2,rgba(20,35,65,.45));color:var(--text,#e8f4ff);border:1px solid var(--line,rgba(0,212,255,.22));border-radius:8px;padding:8px 10px;font-size:13px;cursor:pointer;text-align:left}',
    '.ccsp-btns button:hover{border-color:var(--accent,#00d4ff)}',
    '.ccsp-ask{display:flex;gap:6px;margin-bottom:10px}',
    '.ccsp-ask input{flex:1;min-width:0;background:rgba(10,18,38,.7);color:var(--text,#e8f4ff);border:1px solid var(--line,rgba(0,212,255,.22));border-radius:8px;padding:8px 10px;font-size:13px;font-family:inherit}',
    '.ccsp-ask button{background:transparent;color:var(--accent,#00d4ff);border:1px solid var(--line,rgba(0,212,255,.22));border-radius:8px;padding:8px 12px;font-size:13px;font-weight:700;cursor:pointer;white-space:nowrap}',
    // History has its OWN scroll region (Dec 5, 2026 — PIN FIX):
    // it scrolls inside itself and can never push the pinned SAY
    // THIS box or grow the panel without bound.
    '.ccsp-hist{border-top:1px solid var(--line,rgba(0,212,255,.22));padding-top:8px;max-height:180px;overflow-y:auto}',
    '.ccsp-hist .h{font-size:12.5px;line-height:1.45;color:var(--muted,#7a9cc6);padding:5px 0;border-bottom:1px solid rgba(0,212,255,.08)}',
    '.ccsp-hist .h b{color:var(--text,#e8f4ff)}',
    '.ccsp-hist .h .tag{font-size:10px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:var(--accent,#00d4ff)}',
    '.ccsp-foot{font-size:11.5px;color:var(--muted,#7a9cc6);margin-top:10px}',
    '.ccsp-idle{color:var(--muted,#7a9cc6);font-size:13px;line-height:1.5}',
    '.call-row{display:flex;gap:12px;align-items:flex-start}',
    '.call-row .call-box{flex:0 0 340px;min-width:0}',
    '.call-row .script-panel-mount{flex:1;min-width:0}',
    '@media (max-width:900px){.call-row{flex-direction:column}.call-row .call-box{flex:1 1 auto;width:100%}}',
  ].join('\n');
  var cssInjected = false;
  function injectCss(doc) {
    if (cssInjected) return;
    try {
      var st = doc.createElement('style');
      st.setAttribute('data-ccsp', '1');
      st.textContent = CSS;
      (doc.head || doc.getElementsByTagName('head')[0]).appendChild(st);
      cssInjected = true;
    } catch (e) { /* panel still works unstyled */ }
  }

  // ------------------------------------------------------------------
  // Panel
  // ------------------------------------------------------------------
  function el(doc, tag, cls, text) {
    var n = doc.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = text;
    return n;
  }

  function createPanel(mount, opts) {
    var doc = mount.ownerDocument || document;
    injectCss(doc);
    var options = opts || {};
    var state = {
      caller: options.caller || 'Troy',
      ctx: {},
      move: 0,
      done: {},
      tone: 'neutral',
      toneOverride: null,
      line: '',
      lineTag: '',
      lineSource: 'tree',
      history: [],
      aiNote: '',
      aiFail: '',
      aiDormant: false,
      lineVersion: 0,
      listening: false,
      listenNote: '',
      lastPreviewText: '',
      suggestFor: '',
      suggestQueued: '',
      pass: false,
      dnc: false,
      callActive: false,
      dialing: false,
      suggestBusy: false,
    };
    var fetchFn = (typeof fetch === 'function') ? fetch : null;

    // ---- build DOM ----
    var root = el(doc, 'div', 'ccsp');
    var head = el(doc, 'div', 'ccsp-head');
    var title = el(doc, 'span', 'ccsp-title', '\uD83D\uDCAC What should I say?');
    var callerBox = el(doc, 'span', 'ccsp-caller');
    var callerTroy = el(doc, 'button', '', 'Troy');
    callerTroy.setAttribute('type', 'button');
    callerTroy.setAttribute('data-action', 'caller');
    callerTroy.setAttribute('data-caller', 'Troy');
    var callerIrish = el(doc, 'button', '', 'Irish');
    callerIrish.setAttribute('type', 'button');
    callerIrish.setAttribute('data-action', 'caller');
    callerIrish.setAttribute('data-caller', 'Irish');
    callerBox.appendChild(callerTroy);
    callerBox.appendChild(callerIrish);
    var movePill = el(doc, 'span', 'ccsp-move', 'Ready');
    head.appendChild(title);
    head.appendChild(callerBox);
    head.appendChild(movePill);
    root.appendChild(head);

    var movesEl = el(doc, 'ol', 'ccsp-moves');
    root.appendChild(movesEl);

    // PINNED UNIT (Dec 5, 2026 — Troy, live call: the SAY THIS box
    // scrolled up out of view as the seller kept talking and never
    // came back). The listen status, tone cue, PASS/DNC banner,
    // AI-failure banner and SAY THIS box ride in ONE sticky unit
    // docked at the top of the scrolling mount: the current line
    // stays in the same place on screen for the whole call, no
    // matter how many turns the seller talks or how far the history
    // below grows. Order inside the pin is unchanged.
    var pinEl = el(doc, 'div', 'ccsp-pin');
    root.appendChild(pinEl);

    var toneEl = el(doc, 'div', 'ccsp-tone');
    pinEl.appendChild(toneEl);

    var listenEl = el(doc, 'div', 'ccsp-listen');
    pinEl.appendChild(listenEl);

    var passEl = el(doc, 'div', 'ccsp-pass');
    pinEl.appendChild(passEl);

    // LOUD AI-failure banner — above SAY THIS, so Troy sees at a
    // glance that the line on screen is the scripted one, not AI.
    var aiFailEl = el(doc, 'div', 'ccsp-aifail');
    pinEl.appendChild(aiFailEl);

    var sayBox = el(doc, 'div', 'ccsp-say');
    var sayLabel = el(doc, 'label', '', 'Say this');
    var lineEl = el(doc, 'p', 'ccsp-line');
    var whyEl = el(doc, 'div', 'ccsp-why');
    var aiNoteEl = el(doc, 'div', 'ccsp-ainote');
    sayBox.appendChild(sayLabel);
    sayBox.appendChild(lineEl);
    sayBox.appendChild(whyEl);
    sayBox.appendChild(aiNoteEl);
    pinEl.appendChild(sayBox);

    var sellerBox = el(doc, 'div', 'ccsp-seller');
    var sellerLabel = el(doc, 'label', '', 'Seller just said\u2026');
    var btnsEl = el(doc, 'div', 'ccsp-btns');
    sellerBox.appendChild(sellerLabel);
    sellerBox.appendChild(btnsEl);
    root.appendChild(sellerBox);

    var askBox = el(doc, 'div', 'ccsp-ask');
    var askInput = el(doc, 'input', '');
    askInput.setAttribute('type', 'text');
    askInput.setAttribute('placeholder', 'Type what the seller just said\u2026');
    askInput.setAttribute('aria-label', 'What the seller just said');
    var askBtn = el(doc, 'button', '', 'What should I say?');
    askBtn.setAttribute('type', 'button');
    askBtn.setAttribute('data-action', 'ask');
    askBox.appendChild(askInput);
    askBox.appendChild(askBtn);
    root.appendChild(askBox);

    var histEl = el(doc, 'div', 'ccsp-hist');
    root.appendChild(histEl);

    var foot = el(doc, 'div', 'ccsp-foot',
      'Text only \u2014 the panel never speaks for you. Read the line yourself. No AI voice on calls, ever.');
    root.appendChild(foot);

    mount.appendChild(root);

    // ---- rendering ----
    function effTone() { return state.toneOverride || state.tone; }
    function currentMove() { return MOVES[state.move] || MOVES[0]; }
    function openerLine(ctx) {
      var m = MOVES[0];
      var tone = effTone();
      if (tone === 'grieving' && m.soft) return fill(m.soft, ctx);
      if (tone === 'firm' && m.calm) return fill(m.calm, ctx);
      if (ctx.sellerName && ctx.address) return fill(m.line, ctx);
      if (ctx.address) return fill(m.lineNoName, ctx);
      return fill(m.lineBare, ctx);
    }
    function numberLine(ctx) {
      var m = MOVES[4];
      var tone = effTone();
      if (ctx.lao) {
        if (tone === 'grieving' && m.soft) return fill(m.soft, ctx);
        if (tone === 'firm' && m.calm) return fill(m.calm, ctx);
        return fill(m.line, ctx);
      }
      return m.lineNoPrice;
    }
    function moveLine(idx, ctx) {
      if (idx === 0) return openerLine(ctx);
      if (idx === 4) return numberLine(ctx);
      var m = MOVES[idx];
      var tone = effTone();
      if (tone === 'grieving' && m.soft) return fill(m.soft, ctx);
      if (tone === 'firm' && m.calm) return fill(m.calm, ctx);
      return fill(m.line, ctx);
    }
    function pushHistory(text, tag, kind) {
      state.history.unshift({ text: text, tag: tag || '', kind: kind || 'line' });
      if (state.history.length > HISTORY_MAX) state.history.length = HISTORY_MAX;
    }
    function render() {
      // caller toggle
      callerTroy.className = state.caller === 'Troy' ? 'on' : '';
      callerIrish.className = state.caller === 'Irish' ? 'on' : '';
      movePill.textContent = state.dialing
        ? 'Dialing\u2026'
        : (state.callActive
          ? (state.move + 1) + ' \u00B7 ' + currentMove().label
          : 'Ready');
      // moves
      while (movesEl.firstChild) movesEl.removeChild(movesEl.firstChild);
      MOVES.forEach(function (m, i) {
        var li = el(doc, 'li', i === state.move && state.callActive ? 'on' : (state.done[i] ? 'done' : ''), (state.done[i] ? '\u2713 ' : '') + m.label);
        movesEl.appendChild(li);
      });
      // tone cue
      var tone = effTone();
      var cue = TONE_CUE[tone] || '';
      toneEl.textContent = cue;
      toneEl.className = 'ccsp-tone' + (cue ? ' show' : '');
      // live-listening status — only while a call is live.
      if (state.callActive) {
        if (state.listening) {
          listenEl.textContent = '\u25CF Listening \u2014 lines update as the seller talks';
          listenEl.className = 'ccsp-listen show on';
        } else if (state.listenNote) {
          listenEl.textContent = state.listenNote;
          listenEl.className = 'ccsp-listen show';
        } else {
          listenEl.textContent = '';
          listenEl.className = 'ccsp-listen';
        }
      } else {
        listenEl.textContent = '';
        listenEl.className = 'ccsp-listen';
      }
      // pass / dnc banner
      if (state.pass) {
        passEl.textContent = '\u26A0 Listed with a realtor \u2014 PASS. No offer, no chase. Step back gracefully.';
        passEl.className = 'ccsp-pass show';
      } else if (state.dnc) {
        passEl.textContent = 'DNC \u2014 they asked not to be called again. Close respectfully and file it after the call.';
        passEl.className = 'ccsp-pass show';
      } else {
        passEl.textContent = '';
        passEl.className = 'ccsp-pass';
      }
      // AI-failure banner — LOUD. Shown when the last suggest failed;
      // cleared by the next fresh line (setLine / setLinePreview).
      aiFailEl.textContent = state.aiFail || '';
      aiFailEl.className = 'ccsp-aifail' + (state.aiFail ? ' show' : '');
      // current line
      lineEl.textContent = state.line || (state.callActive
        ? moveLine(state.move, state.ctx)
        : 'Ready \u2014 dial a seller and the opener appears here, before they answer.');
      // why / ceiling
      var why = '';
      if (state.callActive) {
        if (state.lineSource === 'ai') why = 'AI suggestion \u00B7 ' + (state.lineTag || 'DeepSeek');
        else if (state.lineTag) why = state.lineTag;
        if (state.ctx.lao || state.ctx.mao) {
          why += (why ? ' \u00B7 ' : '') + 'Open at ' + fmtMoney(state.ctx.lao) + ' \u00B7 never above ' + fmtMoney(state.ctx.mao);
        }
        if (state.move === 4 && !state.ctx.lao) why += (why ? ' \u00B7 ' : '') + MOVES[4].noteNoPrice;
      }
      whyEl.textContent = why;
      aiNoteEl.textContent = state.aiNote || '';
      // seller buttons for the current move
      while (btnsEl.firstChild) btnsEl.removeChild(btnsEl.firstChild);
      if (state.callActive) {
        currentMove().replies.forEach(function (r, i) {
          var b = el(doc, 'button', '', '\u201C' + r.say + '\u201D');
          b.setAttribute('type', 'button');
          b.setAttribute('data-action', 'seller');
          b.setAttribute('data-index', String(i));
          btnsEl.appendChild(b);
        });
      }
      // history, newest on top
      while (histEl.firstChild) histEl.removeChild(histEl.firstChild);
      state.history.forEach(function (h) {
        var row = el(doc, 'div', 'h');
        var tag = el(doc, 'span', 'tag', h.tag ? h.tag + ' \u00B7 ' : '');
        var txt = el(doc, 'b', '', '');
        txt.textContent = h.text;
        row.appendChild(tag);
        row.appendChild(txt);
        histEl.appendChild(row);
      });
    }

    // PIN GUARD (Dec 5, 2026): after every new line, make sure the
    // pinned SAY THIS box is actually inside the mount's viewport.
    // Sticky positioning normally holds it there; this is the
    // fallback for any browser/scroll state that leaves it out
    // (e.g. scroll-anchoring drift while render() rebuilds history).
    // It only scrolls when the box is ALREADY out of view, and lands
    // it exactly at the top — it never scrolls a visible box away.
    // Fully guarded: the vm-sandbox gate stubs have no layout, so
    // a missing getBoundingClientRect is a silent no-op.
    function ensureSayVisible() {
      try {
        if (!pinEl || !mount || typeof mount.getBoundingClientRect !== 'function' || typeof pinEl.getBoundingClientRect !== 'function') return;
        var mr = mount.getBoundingClientRect();
        var pr = pinEl.getBoundingClientRect();
        if (!mr || !pr) return;
        if (pr.top < mr.top - 1 || pr.bottom > mr.bottom + 1) {
          mount.scrollTop = Math.max(0, (mount.scrollTop || 0) + (pr.top - mr.top));
        }
      } catch (e) { /* never break a live call for a scroll nudge */ }
    }

    function setLine(text, tag, source) {
      // A preview line that the final turn confirms word-for-word was
      // already on screen — do not push it into history twice.
      if (state.line && !(state.lineSource === 'preview' && text === state.line)) pushHistory(state.line, state.lineTag, state.lineSource);
      state.line = text;
      state.lineTag = tag || '';
      state.lineSource = source || 'tree';
      state.aiNote = '';
      state.aiFail = '';
      state.lineVersion += 1;
      render();
      ensureSayVisible();
    }
    // Preview (live listening, interim transcript): render the reply
    // NOW, while the seller is still talking — no move advance, no
    // history push. The final turn confirms it (sellerSaid runs the
    // full logic then, and a word-for-word confirmation does not
    // duplicate the line in history).
    function setLinePreview(text, tag) {
      state.line = text;
      state.lineTag = tag || '';
      state.lineSource = 'preview';
      state.aiNote = '';
      state.aiFail = '';
      state.lineVersion += 1;
      render();
      ensureSayVisible();
    }
    function setMove(idx, lineOverride, tag) {
      if (idx !== null && idx !== undefined && idx !== state.move) {
        state.done[state.move] = true;
        state.move = idx;
      }
      var line = lineOverride !== undefined && lineOverride !== null
        ? resolveLine(lineOverride, state.ctx)
        : moveLine(state.move, state.ctx);
      setLine(line, tag || ('Move ' + (state.move + 1) + ' \u00B7 ' + currentMove().label), 'tree');
    }

    // ---- AI suggest (off-script turns only) ----
    function requestSuggest(sellerLine) {
      if (!fetchFn) {
        state.aiNote = 'AI suggestions aren\u2019t available in this browser \u2014 the line above still stands.';
        state.aiFail = 'AI suggestions aren\u2019t available in this browser \u2014 the line above is the scripted line. Tap a reply or type what they said.';
        render();
        return;
      }
      // A suggest is already in flight: queue the newest text (latest
      // wins) and fire it when the in-flight call lands — the interim
      // preview may have fired on partial words, the final turn on the
      // whole turn. Never two in flight, never a dropped final turn.
      if (state.suggestBusy) {
        state.suggestQueued = String(sellerLine || '');
        return;
      }
      state.suggestBusy = true;
      state.suggestFor = String(sellerLine || '');
      state.aiNote = 'Asking the AI\u2026 the line above still stands.';
      render();
      var transcript = state.history.slice(0, 6).map(function (h) { return h.text; }).reverse().join('\n');
      var payload = {
        sellerLine: String(sellerLine || '').slice(0, 500),
        move: currentMove().id,
        transcript: transcript.slice(0, 4000),
        deal: {
          address: state.ctx.address || '', city: state.ctx.city || '',
          arv: state.ctx.arv || '', mao: state.ctx.mao || '', lao: state.ctx.lao || '',
        },
        tone: effTone(),
        caller: state.caller,
      };
      var controller = null;
      var timer = null;
      var signal;
      // Stale-AI guard: a suggest fired on an early interim ('yeah')
      // can resolve AFTER a later interim already previewed the tree
      // line ('tenants'). The AI must never overwrite a newer line —
      // capture the line version at fire time and drop the response
      // if anything has replaced the line since.
      var lineVersionAtFire = state.lineVersion;
      try {
        if (typeof AbortController === 'function') {
          controller = new AbortController();
          signal = controller.signal;
          timer = setTimeout(function () { try { controller.abort(); } catch (e) {} }, SUGGEST_TIMEOUT_MS);
        }
      } catch (e) { /* no abort support — the fetch still resolves or rejects */ }
      var done = function () {
        state.suggestBusy = false;
        state.suggestFor = '';
        if (timer) { try { clearTimeout(timer); } catch (e) {} }
        if (state.suggestQueued) {
          var q = state.suggestQueued;
          state.suggestQueued = '';
          requestSuggest(q);
        }
      };
      fetchFn(SUGGEST_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: signal,
      }).then(function (res) {
        return res.text().then(function (raw) {
          var body = null;
          try { body = JSON.parse(raw); } catch (e) { /* handled below */ }
          if (!res.ok) {
            if (res.status === 503 || res.status === 402) state.aiDormant = true;
            if (state.lineVersion === lineVersionAtFire) {
              if (res.status === 503 || res.status === 402) {
                state.aiNote = 'AI suggestions aren\u2019t funded yet \u2014 scripted lines still work.';
                state.aiFail = 'AI suggestions aren\u2019t funded yet \u2014 the line above is the scripted line. Tap a reply or type what they said.';
              } else {
                state.aiNote = 'AI didn\u2019t answer \u2014 use the line above.';
                state.aiFail = 'AI didn\u2019t answer \u2014 the line above is the scripted line. Tap a reply or type what they said.';
              }
            }
            done();
            render();
            return;
          }
          var line = body && typeof body.line === 'string' ? body.line.trim() : '';
          if (!line) {
            if (state.lineVersion === lineVersionAtFire) {
              state.aiNote = 'AI came back empty \u2014 use the line above.';
              state.aiFail = 'AI came back empty \u2014 the line above is the scripted line. Tap a reply or type what they said.';
            }
            done();
            render();
            return;
          }
          done();
          if (state.lineVersion !== lineVersionAtFire) { render(); return; }
          setLine(line, 'AI \u00B7 ' + (body.model || 'DeepSeek'), 'ai');
        });
      }).catch(function (err) {
        if (state.lineVersion === lineVersionAtFire) {
          state.aiNote = (err && err.name === 'AbortError')
            ? 'AI took too long \u2014 use the line above.'
            : 'AI didn\u2019t answer \u2014 use the line above.';
          state.aiFail = (err && err.name === 'AbortError')
            ? 'AI took too long \u2014 the line above is the scripted line. Tap a reply or type what they said.'
            : 'AI didn\u2019t answer \u2014 the line above is the scripted line. Tap a reply or type what they said.';
        }
        done();
        render();
      });
    }

    // ---- entry points ----
    function startCall(ctx, opts) {
      var o = opts || {};
      state.ctx = Object.assign({}, ctx || {});
      if (!state.ctx.caller) state.ctx.caller = state.caller;
      state.caller = state.ctx.caller;
      state.move = 0;
      state.done = {};
      state.tone = 'neutral';
      state.toneOverride = null;
      state.history = [];
      state.pass = false;
      state.dnc = false;
      state.aiNote = '';
      state.aiFail = '';
      state.lastPreviewText = '';
      state.suggestQueued = '';
      state.callActive = true;
      state.dialing = !!o.dialing;
      state.line = '';
      state.lineTag = '';
      state.lineSource = 'tree';
      setLine(openerLine(state.ctx), 'Opener \u00B7 ready before they answer', 'tree');
    }
    function updateContext(ctx) {
      state.ctx = Object.assign({}, state.ctx, ctx || {});
      state.dialing = false; // we know who answered now — no longer dialing
      if (state.callActive && state.move === 0 && state.history.length === 0) {
        // Still on the opener and nobody has spoken yet: re-personalize it.
        state.line = openerLine(state.ctx);
      }
      render();
    }
    // Pure matching, shared by the final turn (sellerSaid) and the
    // interim preview (previewSellerSaid): grief first, then the
    // current move's replies, then the objection map, else off-script.
    // Returns { kind, ... } and changes no panel state.
    function matchSeller(text) {
      var raw = String(text || '').trim();
      if (!raw) return null;
      if (GRIEF_RE.test(raw)) {
        return { kind: 'grief', raw: raw, tone: 'grieving', line: GRIEF_LINE, tag: 'Grieving \u2014 slow down' };
      }
      var tone = detectTone(raw);
      var mv = currentMove();
      var n = norm(raw);
      for (var i = 0; i < mv.replies.length; i++) {
        var r = mv.replies[i];
        if (r.match && n.indexOf(norm(r.match)) !== -1) {
          return { kind: 'branch', raw: raw, tone: tone, index: i, reply: r };
        }
      }
      for (var j = 0; j < OBJECTIONS.length; j++) {
        var ob = OBJECTIONS[j];
        if (!ob.re.test(raw)) continue;
        if (ob.needsPrice && !state.ctx.lao) {
          return { kind: 'objection', raw: raw, tone: tone, ob: ob, line: NO_PRICE_LINE, tag: ob.tag + ' \u00B7 no verified number' };
        }
        return { kind: 'objection', raw: raw, tone: tone, ob: ob, line: resolveLine(ob.line, state.ctx), tag: ob.tag };
      }
      return { kind: 'ai', raw: raw, tone: tone };
    }
    // The line a branch reply leads to, without advancing the move.
    function branchLine(m) {
      var r = m.reply;
      if (r.line) return resolveLine(r.line, state.ctx);
      var next = (r.next !== undefined && r.next !== null) ? r.next : state.move;
      return moveLine(next, state.ctx);
    }
    function sellerSaid(text) {
      var m = matchSeller(text);
      if (!m) return false;
      // The seller's words, on screen: the live transcript, newest on
      // top with the reply that follows it.
      pushHistory('\u201C' + m.raw + '\u201D', 'Seller said', 'seller');
      // Tone is re-classified on EVERY turn from this turn's words
      // (Dec 5, 2026 — Troy: the line must match how the seller is
      // speaking right now). A neutral turn clears a tone set by an
      // earlier turn; a grieving/aggressive turn sets it again.
      state.tone = m.tone;
      if (m.kind === 'grief') {
        state.tone = 'grieving';
        state.pass = false;
        state.dnc = false;
        setLine(m.line, m.tag, 'tree');
        return true;
      }
      if (m.kind === 'branch') return sayBranch(m.index);
      if (m.kind === 'objection') {
        state.pass = !!m.ob.pass;
        state.dnc = !!m.ob.dnc;
        setLine(m.line, m.tag, 'tree');
        return true;
      }
      // Off-script: ask the AI. The scripted line stays until it answers.
      requestSuggest(m.raw);
      return true;
    }
    // Interim preview (live listening): the seller is STILL TALKING.
    // Run the same match on the partial transcript and put the reply
    // on screen NOW, so it is already waiting when he stops. No move
    // advance, no history push — the final turn confirms it (sellerSaid
    // runs the full logic then, and a word-for-word confirmation does
    // not duplicate the line in history). Off-script turns pre-fire
    // the AI, so its line may already be there at the stop too.
    function previewSellerSaid(text) {
      var raw = String(text || '').trim();
      if (!raw) return false;
      if (raw === state.lastPreviewText) return false;
      state.lastPreviewText = raw;
      var m = matchSeller(raw);
      if (!m) return false;
      // Tone follows the latest words, every interim (see sellerSaid).
      state.tone = m.tone;
      render();
      if (m.kind === 'grief') {
        state.tone = 'grieving';
        setLinePreview(m.line, m.tag);
        return true;
      }
      if (m.kind === 'branch') {
        setLinePreview(branchLine(m), 'Ready \u00B7 ' + currentMove().label);
        return true;
      }
      if (m.kind === 'objection') {
        setLinePreview(m.line, m.tag);
        return true;
      }
      requestSuggest(raw);
      return true;
    }
    function sayBranch(i) {
      var mv = currentMove();
      var r = mv.replies[i];
      if (!r) return false;
      if (r.end) state.done[state.move] = true;
      setMove(r.next !== undefined && r.next !== null ? r.next : null, r.line || null, r.line ? 'Seller: \u201C' + r.say + '\u201D' : undefined);
      return true;
    }
    function endCall() {
      state.callActive = false;
      state.dialing = false;
      state.suggestBusy = false;
      if (state.line) pushHistory(state.line, state.lineTag, state.lineSource);
      state.line = '';
      state.lineTag = '';
      render();
    }

    // ---- events (one delegated listener) ----
    root.addEventListener('click', function (ev) {
      var t = ev.target && ev.target.closest ? ev.target.closest('[data-action]') : null;
      if (!t) return;
      var action = t.getAttribute('data-action');
      if (action === 'seller') {
        var idx = parseInt(t.getAttribute('data-index') || '-1', 10);
        if (idx >= 0) sayBranch(idx);
      } else if (action === 'ask') {
        var v = askInput.value ? askInput.value.trim() : '';
        if (v) {
          askInput.value = '';
          sellerSaid(v);
        }
      } else if (action === 'caller') {
        var c = t.getAttribute('data-caller');
        if (c && c !== state.caller) {
          state.caller = c;
          state.ctx.caller = c;
          if (state.callActive) {
            // Re-render the current line in the new voice.
            state.line = state.move === 0 && state.history.length === 0
              ? openerLine(state.ctx)
              : moveLine(state.move, state.ctx);
          }
          render();
        }
      }
      if (ev.preventDefault) ev.preventDefault();
    });
    askInput.addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter') {
        var v = askInput.value ? askInput.value.trim() : '';
        if (v) {
          askInput.value = '';
          sellerSaid(v);
        }
        if (ev.preventDefault) ev.preventDefault();
      }
    });

    render();
    var api = {
      startCall: startCall,
      updateContext: updateContext,
      sellerSaid: sellerSaid,
      previewSellerSaid: previewSellerSaid,
      sayBranch: sayBranch,
      endCall: endCall,
      setListening: function (on, note) { state.listening = !!on; state.listenNote = on ? '' : (note || ''); render(); },
      setTone: function (tone) { state.toneOverride = tone || null; render(); },
      setCaller: function (c) { if (c) { state.caller = c; state.ctx.caller = c; render(); } },
      getState: function () {
        return {
          caller: state.caller, move: state.move, moveId: currentMove().id,
          tone: effTone(), line: state.line, lineTag: state.lineTag,
          lineSource: state.lineSource, callActive: state.callActive,
          dialing: state.dialing, listening: state.listening,
          pass: state.pass, dnc: state.dnc,
          history: state.history.map(function (h) { return h.text; }),
        };
      },
      _root: root,
    };
    return api;
  }

  var instances = new WeakMap();
  function mount(mountEl, opts) {
    if (!mountEl) return null;
    if (instances.has(mountEl)) return instances.get(mountEl);
    var panel = createPanel(mountEl, opts);
    instances.set(mountEl, panel);
    return panel;
  }

  global.CCScriptPanel = {
    mount: mount,
    create: createPanel,
    MOVES: MOVES,
    OBJECTIONS: OBJECTIONS,
    detectTone: detectTone,
    SUGGEST_URL: SUGGEST_URL,
    SUGGEST_TIMEOUT_MS: SUGGEST_TIMEOUT_MS,
  };
})(typeof window !== 'undefined' ? window : this);
