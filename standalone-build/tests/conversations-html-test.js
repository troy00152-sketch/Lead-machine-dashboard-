// Basic well-formedness sanity check for conversations.html (Phase 4).
// Run: node ~/workspace/standalone-build/tests/conversations-html-test.js
// Strips <script>/<style> bodies, then verifies the main structural
// elements are balanced and the API wiring hooks are present.
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const file = path.join(__dirname, '..', '..', 'dashboard-src', 'conversations.html');
const raw = fs.readFileSync(file, 'utf8');
const markup = raw
  .replace(/<script[\s\S]*?<\/script>/gi, '')
  .replace(/<style[\s\S]*?<\/style>/gi, '');

let passed = 0;
function check(name, fn) {
  try {
    fn();
    passed += 1;
    console.log('  ok -', name);
  } catch (e) {
    console.error('FAIL -', name);
    console.error(e);
    process.exitCode = 1;
    throw e;
  }
}

// Async checks (refreshAll execution test below): collected and awaited
// at the tail of the file before the summary prints.
const pending = [];
function checkAsync(name, fn) {
  pending.push((async () => {
    try {
      await fn();
      passed += 1;
      console.log('  ok -', name);
    } catch (e) {
      console.error('FAIL -', name);
      console.error(e);
      process.exitCode = 1;
      throw e;
    }
  })());
}

check('doctype + html/head/body skeleton present', () => {
  assert.ok(/^\s*<!DOCTYPE html>/i.test(raw));
  for (const tag of ['html', 'head', 'body']) {
    assert.ok(new RegExp('<' + tag + '[\\s>]', 'i').test(markup), 'missing <' + tag + '>');
    assert.ok(markup.includes('</' + tag + '>'), 'missing </' + tag + '>');
  }
});

for (const tag of ['div', 'section', 'main', 'aside', 'form', 'button', 'textarea', 'span', 'label']) {
  check('balanced <' + tag + '> tags', () => {
    const open = (markup.match(new RegExp('<' + tag + '(\\s|>)', 'gi')) || []).length;
    const close = (markup.match(new RegExp('</' + tag + '>', 'gi')) || []).length;
    assert.strictEqual(open, close, '<' + tag + '> open=' + open + ' close=' + close);
  });
}

check('three panes + key element ids present', () => {
  for (const id of ['statCards', 'marketChips', 'searchBox', 'unreadOnly', 'threadList', 'threadTitle', 'messages', 'sendForm', 'sendText', 'sendBtn', 'contactPanel']) {
    assert.ok(markup.includes('id="' + id + '"'), 'missing #' + id);
  }
});

check('wired to cc-conversations-api actions', () => {
  assert.ok(raw.includes('/.netlify/functions/cc-conversations-api'));
  for (const action of ['threads', 'thread', 'send', 'stats']) {
    assert.ok(raw.includes("'" + action + "'") || raw.includes('action=' + action) || raw.includes('action: \'') || raw.includes("action: '" + action + "'"), 'missing action ' + action);
  }
});

check('no sample/demo seller data baked in', () => {
  assert.ok(!/demo|sample seller|lorem/i.test(markup.replace(/Sample/g, '')), 'static markup should not carry demo content');
});

check('thread Call button opens the dialer pod pre-filled, never dials (HighLevel)', () => {
  const start = raw.indexOf('async function onCallClick()');
  assert.ok(start !== -1, 'onCallClick not found');
  const fn = raw.slice(start, raw.indexOf('/* Dialer pod', start));
  assert.ok(!fn.includes('await startCall'), 'thread Call must not dial directly');
  assert.ok(fn.includes('dialer-flash'), 'pod is flashed so the call start is obvious');
  assert.ok(fn.includes('input.value = fmtPhone(t.phone)'), 'number pre-filled from the thread');
});

check('call-history entries render as HighLevel grey bubbles + Details dialog', () => {
  assert.ok(raw.includes("m.kind === 'call'"), 'renderMessages branches on call entries');
  assert.ok(raw.includes('Call completed'), 'completed label');
  assert.ok(raw.includes('Missed call'), 'missed label');
  assert.ok(raw.includes('showCallDetails'), 'Details dialog');
  assert.ok(markup.includes('id="callDetailsModal"'), 'missing #callDetailsModal');
});

check('quiet-hours warning before dialing (9pm–8am)', () => {
  assert.ok(markup.includes('id="qhModal"'), 'missing #qhModal');
  assert.ok(raw.includes('Call Anyway'), 'Call Anyway button');
  assert.ok(raw.includes('QUIET_START_HOUR = 21'), 'quiet hours start 9pm');
  assert.ok(raw.includes('quietHoursCheck('), 'startCall gates on quietHoursCheck');
});

check('post-call disposition offers HighLevel six', () => {
  assert.ok(markup.includes('id="dispRow"'), 'missing #dispRow');
  for (const d of ['No Answer', 'Voicemail', 'Follow Up', 'Requested Appointment', 'Not Interested', 'Incorrect Number']) {
    assert.ok(raw.includes("'" + d + "'"), 'missing disposition ' + d);
  }
  assert.ok(raw.includes("action: 'disposition'"), 'disposition files via cc-call-api');
  assert.ok(!raw.includes('Voicemail Drop'), 'no voicemail-drop action');
});

check('DND panel surfaces the HighLevel mirror outcome (hlSync from dnd-set)', () => {
  assert.ok(raw.includes('function hlSyncLine'), 'missing hlSyncLine');
  assert.ok(raw.includes('Synced to HighLevel'), 'missing ok line');
  assert.ok(raw.includes('HighLevel sync failed: '), 'missing failed line');
  assert.ok(raw.includes('HighLevel contact not found — local seal only'), 'missing unresolved line');
  assert.ok(raw.includes('HighLevel not configured — local seal only'), 'missing skipped-no-config line');
  assert.ok(raw.includes('hlSyncLine(d)'), 'dndSection must render the HL line');
});

check('?openNotifications=1 auto-opens the notifications panel on load', () => {
  assert.ok(raw.includes("get('openNotifications')"), 'init must read the openNotifications param');
  assert.ok(raw.includes("document.getElementById('notifPanel').classList.remove('hidden')"), 'param must open the panel like a bell tap');
});

// ---- functional: renderMessages / threadText (Nov 27 fixes) ----
// Extract the real page functions and drive them against a stub DOM,
// like notif-tap-test.js does for the notification panel.
const script = raw.match(/<script>([\s\S]*?)<\/script>/g)
  .map((s) => s.replace(/^<script>/, '').replace(/<\/script>$/, ''))
  .join('\n');
function extractFn(src, name) {
  let i = src.indexOf('function ' + name + '(');
  if (i < 0) throw new Error('missing ' + name);
  let j = src.indexOf('{', i);
  let depth = 0;
  for (let k = j; k < src.length; k++) {
    if (src[k] === '{') depth++;
    if (src[k] === '}') { depth--; if (!depth) return src.slice(i, k + 1); }
  }
  throw new Error('unbalanced ' + name);
}
// Async-aware variant: extractFn slices from "function", which drops
// the `async` keyword — keep it, or `await` inside is a SyntaxError.
function extractAsyncFn(src, name) {
  let i = src.indexOf('function ' + name + '(');
  if (i < 0) throw new Error('missing ' + name);
  if (src.slice(Math.max(0, i - 6), i) === 'async ') i -= 6;
  let j = src.indexOf('{', i);
  let depth = 0;
  for (let k = j; k < src.length; k++) {
    if (src[k] === '{') depth++;
    if (src[k] === '}') { depth--; if (!depth) return src.slice(i, k + 1); }
  }
  throw new Error('unbalanced ' + name);
}
const box = { innerHTML: '', scrollTop: 0, scrollHeight: 0 };
const renderSandbox = {
  document: {
    getElementById(id) {
      if (id === 'messages') return box;
      return { classList: { add() {}, remove() {}, toggle() {} }, textContent: '' };
    },
  },
  state: { selectedThread: null },
  console,
};
vm.createContext(renderSandbox);
vm.runInContext(
  extractFn(script, 'esc') + '\n' + extractFn(script, 'fmtTime') + '\n' + extractFn(script, 'fmtDay') + '\n' + extractFn(script, 'fmtClock') + '\n' +
  extractFn(script, 'avatarHue') + '\n' + extractFn(script, 'avatarInitials') + '\n' + extractFn(script, 'avatarHtml') + '\n' +
  extractFn(script, 'failureCodeFromReason') + '\n' + extractFn(script, 'statusTick') + '\n' + extractFn(script, 'filterThreadMessages') + '\n' + extractFn(script, 'newDividerIndex') + '\n' + extractFn(script, 'renderMessages') + '\n' + extractFn(script, 'threadText'),
  renderSandbox, { filename: 'render-check.js' });
renderSandbox.state.selectedThread = {
  phone: '+13175550101', name: 'Test Seller',
  messages: [
    { id: 'in-1', dir: 'in', body: 'Yes, still mine', at: Date.UTC(2026, 10, 16, 17, 0, 0) },
    { id: 'out-1', dir: 'out', via: 'bot', body: 'Great — what works tomorrow?', at: Date.UTC(2026, 10, 16, 17, 1, 0), status: 'delivered' },
    { id: 'out-2', dir: 'out', body: 'I will call you at 5.', at: Date.UTC(2026, 10, 16, 17, 2, 0), status: 'sent' },
    { dir: 'in', kind: 'call', callStatus: 'missed', body: 'Missed call', at: Date.UTC(2026, 10, 16, 17, 3, 0) },
    { id: 'note-1', kind: 'note', via: 'sam', body: 'Sam call — seller wants $60k, roof needed.', at: Date.UTC(2026, 10, 16, 17, 4, 0) },
    { id: 'sug-1', kind: 'suggestion', via: 'bot', status: 'draft', body: 'Offer $107,070 cash, as-is.', at: Date.UTC(2026, 10, 16, 17, 5, 0) },
  ],
};
check('renderMessages: Sam note + draft suggestion render as grey system notes, never Incoming/Outgoing', () => {
  vm.runInContext('renderMessages();', renderSandbox);
  const html = box.innerHTML;
  assert.ok(html.includes('class="msg note"'), 'note must use .msg.note');
  assert.ok(html.includes('Sam note'), 'Sam note labelled');
  assert.ok(html.includes('Draft suggestion'), 'suggestion labelled as a draft note');
  assert.ok(!html.includes('Incoming · Sam'), 'a Sam note is not an incoming text');
  assert.ok(html.includes('Outgoing · Amber'), 'bot reply carries the Amber attribution');
  assert.ok(html.includes('>Outgoing</div>'), 'manual text shows plain Outgoing with no attribution');
  assert.ok(html.includes('Missed call'), 'call entry still renders');
});
check('renderMessages: DND panel HL line renders per hlSync value', () => {
  vm.runInContext(
    extractFn(script, 'hlSyncLine'),
    renderSandbox, { filename: 'hlsync-check.js' });
  const out = vm.runInContext(
    'hlSyncLine({hlSync:"ok"}) + "|" + hlSyncLine({hlSync:"failed",hlError:"boom"}) + "|" + ' +
    'hlSyncLine({hlSync:"unresolved"}) + "|" + hlSyncLine({hlSync:"skipped-no-config"}) + "|" + hlSyncLine({})',
    renderSandbox);
  assert.ok(out.includes('Synced to HighLevel'), 'ok: ' + out);
  assert.ok(out.includes('HighLevel sync failed: boom'), 'failed carries the error: ' + out);
  assert.ok(out.includes('HighLevel contact not found — local seal only'), 'unresolved: ' + out);
  assert.ok(out.includes('HighLevel not configured — local seal only'), 'skipped: ' + out);
  assert.ok(out.endsWith('|'), 'no hlSync means no line: ' + out);
});
check('threadText: call entries are system lines, notes are notes, never Us:/Seller:', () => {
  const text = vm.runInContext('threadText();', renderSandbox);
  assert.ok(text.includes('Call: Missed call'), 'call line: ' + text);
  assert.ok(!text.includes('Us: Missed call') && !text.includes('Seller: Missed call'), 'call must not read as a spoken line: ' + text);
  assert.ok(text.includes('Note: Sam call'), 'note line: ' + text);
  assert.ok(!text.includes('Seller: Sam call'), 'note must not read as a seller text: ' + text);
  assert.ok(text.includes('Seller: Yes, still mine'), 'seller line: ' + text);
  assert.ok(text.includes('Us: Great — what works tomorrow?'), 'bot line: ' + text);
});

// ---- thread opens at the TOP, like GoHighLevel (Nov 28, 2026) ----
// Troy: "You have to scroll all the way past where the dialogue is to
// actually read the conversation... I need that in the beginning."
// Three causes, all fixed together: (1) the dialer pod sat in the
// pane-head ABOVE the messages and pushed the conversation ~400px
// down the page; (2) renderMessages pinned every open to the BOTTOM
// (scrollTop = scrollHeight); (3) selectThread never brought the open
// thread into view at all, so on a phone (one-column layout) the
// thread sat below the whole thread list.
check('thread opens at top: dialer pod lives below the send box, thread pane has an id', () => {
  assert.ok(raw.includes('id="threadPane"'), 'center pane needs id="threadPane" for scrollThreadIntoView');
  assert.ok(raw.indexOf('id="dialerPod"') > raw.indexOf('id="sendForm"'), 'dialer pod must sit BELOW the send box, not above the messages');
  assert.ok(raw.indexOf('id="dialerPod"') > raw.indexOf('id="messages"'), 'dialer pod must sit below the messages');
  assert.ok(raw.indexOf('id="messages"') < raw.indexOf('id="sendForm"'), 'messages stay above the send box');
});

check('thread opens at top: row tap, bell tap and deep link all open at the top', () => {
  assert.ok(raw.includes('function scrollThreadIntoView()'), 'missing scrollThreadIntoView');
  assert.ok(raw.includes("block: 'start'"), 'pane must scroll to the top of the view (block start)');
  assert.ok(raw.includes("selectThread(item.getAttribute('data-key'), { atTop: true })"), 'row click must open at the top');
  assert.ok(raw.includes('await selectThread(target, { atTop: true })'), 'bell tap must open at the top');
  assert.ok(raw.includes('selectThread(deep, { atTop: true })'), '?thread= deep link must open at the top');
  assert.ok(raw.includes('if (opts && opts.atTop) scrollThreadIntoView();'), 'selectThread must bring the thread into view on an open');
});

check('send re-select goes to the bottom, never the top', () => {
  // sendCurrent re-selects after every outcome — note save, send ok,
  // 409 DND refusal, generic failure, and the catch tail — and every
  // one must go to the bottom (newest visible), never the top. The
  // count grows as outcomes are added (2 at first, 5 now); the pin
  // is the direction, not the count.
  const start = raw.indexOf('async function sendCurrent(ev)');
  const fn = raw.slice(start, raw.indexOf('function getTelnyxRTC', start));
  const bottom = (fn.match(/await selectThread\(state\.selectedKey, \{ toBottom: true \}\)/g) || []).length;
  const top = (fn.match(/selectThread\(state\.selectedKey, \{ atTop/g) || []).length;
  assert.ok(bottom >= 2, 'sendCurrent must re-select to the bottom on every outcome, found ' + bottom);
  assert.strictEqual(top, 0, 'no sendCurrent re-select may go to the top, found ' + top);
  assert.ok(raw.includes('renderMessages({ atTop: !!(opts && opts.atTop), toBottom: !!(opts && opts.toBottom) })'), 'selectThread must pass its open/send intent into renderMessages');
});

check('renderMessages: atTop opens at the FIRST message, toBottom at the newest', () => {
  box.scrollTop = 900; box.scrollHeight = 1000; box.clientHeight = 100;
  vm.runInContext('renderMessages({atTop:true});', renderSandbox);
  assert.strictEqual(box.scrollTop, 0, 'open must start at the first message, got scrollTop ' + box.scrollTop);
  assert.ok(box.innerHTML.includes('Yes, still mine'), 'first message must be rendered');
  vm.runInContext('renderMessages({toBottom:true});', renderSandbox);
  assert.strictEqual(box.scrollTop, 1000, 'send must land on the newest message, got scrollTop ' + box.scrollTop);
});

check('renderMessages: a live re-render keeps the reader where they were', () => {
  // Mid-thread, reading the start: a 30s refresh tick must not yank
  // Troy to the bottom when a new message lands.
  box.scrollTop = 200; box.scrollHeight = 2000; box.clientHeight = 400;
  vm.runInContext('renderMessages();', renderSandbox);
  assert.strictEqual(box.scrollTop, 200, 'mid-thread reader must keep their place, got scrollTop ' + box.scrollTop);
  // Already at the bottom: the new message still shows.
  box.scrollTop = 1600; box.scrollHeight = 2000; box.clientHeight = 400;
  vm.runInContext('renderMessages();', renderSandbox);
  assert.strictEqual(box.scrollTop, 2000, 'reader at the bottom must stay at the bottom, got scrollTop ' + box.scrollTop);
});

check('thread opens at top: row tap works on touch (phone), not click-only', () => {
  assert.ok(raw.includes("addEventListener('touchend'"), 'thread list needs a touchend handler — click alone is swallowed on touch when the 30s refresh re-renders the list');
  assert.ok(raw.includes("addEventListener('touchstart'"), 'touchstart must record the finger position so a scroll is not mistaken for a tap');
  assert.ok(raw.includes('lastTouchOpenAt'), 'touch-open must be remembered so the duplicate synthesized click is ignored');
  assert.ok(raw.includes('Date.now() - lastTouchOpenAt < 600'), 'click after a touch-open must be deduped');
  assert.ok(raw.includes('touch-action:manipulation'), 'rows need touch-action manipulation so taps dispatch promptly');
});

check('AI assist box carries offer-price + terms fields for Draft LOI (Nov 28, 2026)', () => {
  // The LOI never invents a price or a term, so without these fields
  // it could only ever list them as missing — the draft needs Troy's
  // numbers typed here first.
  assert.ok(raw.includes('id="loiOfferPrice"'), 'missing #loiOfferPrice');
  assert.ok(raw.includes('id="loiTerms"'), 'missing #loiTerms');
  assert.ok(raw.includes('data-loi-field="offerPrice"'), 'price field must feed state');
  assert.ok(raw.includes('data-loi-field="offerTerms"'), 'terms field must feed state');
  assert.ok(raw.includes("openrouter: { busy: false, status: null, text: '', model: '', provider: '', offerPrice: '', offerTerms: '' }"), 'typed price/terms + answering model must live in state so the 30s refresh never wipes them');
  assert.ok(raw.includes('payload.deal = buildAssistDeal();'), 'check/loi must build the deal from the resolved contact');
  assert.ok(raw.includes('deal.offerAmount = op'), 'check/loi must send the typed offer price');
  assert.ok(raw.includes('deal.terms = ot'), 'check/loi must send the typed terms');
});

check('assist runner has an in-flight guard (Nov 28, 2026)', () => {
  // Five rapid Draft LOI taps fired five overlapping fetches and the
  // panel showed a different answer per click. Grok + Gemini runners
  // are gone (Nov 28 consolidation) — only the single AI assist
  // runner (runOpenRouter) remains.
  for (const fn of ['runOpenRouter']) {
    const start = raw.indexOf('async function ' + fn + '(');
    assert.ok(start !== -1, fn + ' not found');
    const body = raw.slice(start, raw.indexOf('var text = threadText();', start));
    assert.ok(body.includes('.busy) return;'), fn + ' must return early while busy');
  }
});

check('refreshAll survives a failed stats load (Nov 28, 2026)', () => {
  // A slow stats scan used to throw and abort the whole refresh,
  // freezing the header at the page-load count while sends kept going.
  // Shape, Nov 28, 2026 (sweep defect 2): stats and threads BOTH
  // start before either is awaited, and settle together — neither
  // load gates the other. The old shape awaited loadThreads() first,
  // so a slow/failing thread load delayed the stats render past the
  // point where the cards looked stuck at "…".
  const start = raw.indexOf('async function refreshAll()');
  assert.ok(start !== -1, 'refreshAll not found');
  const fn = raw.slice(start, start + 2500);
  assert.ok(fn.includes('try { await loadStats(); } catch'), 'loadStats must ride in its own try/catch');
  assert.ok(fn.includes('var threadsP = loadThreads();'), 'threads must start as their own promise, not behind an await');
  assert.ok(fn.includes('await Promise.allSettled([statsP, threadsP])'), 'both loads must settle together — neither gates the other');
  assert.ok(fn.indexOf('var statsP') < fn.indexOf('var threadsP'), 'stats must start before threads');
  assert.ok(fn.includes("if (settled[1].status === 'rejected') throw settled[1].reason;"), 'a threads failure must still surface via handleLoadError');
  assert.ok(!fn.includes('await loadThreads();'), 'no bare await on loadThreads may remain — it would re-gate stats on threads');
});

checkAsync('stats failure shows "—", never a stuck "…" or 0 (Nov 28, 2026 — sweep defect 2)', async () => {
  // The sweep found the cards frozen at "…" until a manual Refresh:
  // a failed scan was swallowed with no error state at all. Now a
  // failed scan (after one retry) flips the cards to "—", and the
  // next good load clears the error. Runs the REAL loadStats in a
  // vm (the retry costs ~2s — that wait is the behavior under test).
  const el = { innerHTML: '' };
  const sb = {
    document: {
      getElementById(id) {
        if (id === 'statCards') return el;
        return { textContent: '' };
      },
    },
    state: { stats: null, statsError: false },
    MARKET_LABELS: { indianapolis: 'Indianapolis', carolina: 'Carolina', kansascity: 'Kansas City', cleveland: 'Cleveland', florida: 'Florida' },
    api() { return Promise.reject(new Error('stats scan timed out')); },
    setTimeout,
    console,
  };
  vm.createContext(sb);
  vm.runInContext(
    extractFn(script, 'esc') + '\n' + extractFn(script, 'fmtTime') + '\n' + extractFn(script, 'statCard') + '\n' + extractFn(script, 'renderStats') + '\n' +
    extractAsyncFn(script, 'loadStats'),
    sb, { filename: 'stats-fail-check.js' });
  await assert.rejects(vm.runInContext('loadStats()', sb), /timed out/);
  assert.strictEqual(sb.state.statsError, true, 'a twice-failed scan must set statsError');
  assert.strictEqual((el.innerHTML.match(/>—</g) || []).length, 30, '6 cards x 5 numbers must all be "—" (counting number cells only — the "All markets — today" label carries one more), got ' + el.innerHTML);
  assert.ok(!el.innerHTML.includes('…'), 'a failed load must not keep "…" placeholders: ' + el.innerHTML);
  assert.ok(!el.innerHTML.includes('>0<'), 'a failed load must never read as 0: ' + el.innerHTML);
  // A good load after the failure clears the error and renders values.
  sb.api = () => Promise.resolve({
    totals: { sent: 104, queued: 0, failed: 107, replies: 24, attempts: 211 },
    perMarket: {},
  });
  await vm.runInContext('loadStats()', sb);
  assert.strictEqual(sb.state.statsError, false, 'a good load must clear statsError');
  assert.ok(el.innerHTML.includes('>24<'), 'replies must render after recovery: ' + el.innerHTML);
  assert.ok(el.innerHTML.includes('>211<'), 'attempts must render after recovery: ' + el.innerHTML);
  assert.ok(!el.innerHTML.includes('>—<'), 'recovered stats must not keep dashes in number cells: ' + el.innerHTML);
});

check('loadStats retries once before giving up (Nov 28, 2026)', () => {
  const start = raw.indexOf('async function loadStats()');
  assert.ok(start !== -1, 'loadStats not found');
  const fn = raw.slice(start, raw.indexOf('async function loadThreads()', start));
  assert.ok(fn.includes('setTimeout(resolve, 2000)'), 'first failure must wait 2s and retry once on the warm scan');
  assert.ok(fn.includes('state.statsError = true;'), 'a twice-failed scan must set the error state');
  assert.ok(fn.includes('state.statsError = false;'), 'a good scan must clear the error state');
});

// ---- search by phone fragment + name (Nov 28, 2026 — sweep defect 3) ----
check('visibleThreads: hyphenated phone fragment + name search match open threads', () => {
  const searchBox = { value: '' };
  const unreadOnly = { checked: false };
  const sb = {
    document: {
      getElementById(id) {
        if (id === 'searchBox') return searchBox;
        if (id === 'unreadOnly') return unreadOnly;
        return { textContent: '' };
      },
    },
    state: {
      selectedThread: null,
      selectedContact: null,
      threads: [
        { key: '12523411375', phone: '+12523411375', name: '', address1: '', preview: 'Hi, is 12 Oak St still yours?' },
        { key: '12525550101', phone: '+12525550101', name: 'Sylvia Hart', address1: '418 Elm St', preview: 'Yes, still mine' },
        { key: '13175550101', phone: '+13175550101', name: 'Marcus Reed', address1: '', preview: 'Not interested', unread: 0 },
      ],
    },
    console,
  };
  vm.createContext(sb);
  vm.runInContext(
    extractFn(script, 'esc') + '\n' + extractFn(script, 'fmtPhone') + '\n' +
    extractFn(script, 'threadSearchHay') + '\n' + extractFn(script, 'visibleThreads'),
    sb, { filename: 'search-check.js' });
  const run = (q) => {
    searchBox.value = q;
    unreadOnly.checked = false;
    return vm.runInContext('visibleThreads().map(function (t) { return t.key; })', sb);
  };
  // The sweep failure, verbatim: "341-1375" for an open thread
  // returned "No conversations match" — the raw query carries a
  // hyphen the stored E.164 phone never has.
  assert.deepStrictEqual(run('341-1375'), ['12523411375'], 'hyphenated digit fragment must match the phone');
  assert.deepStrictEqual(run('(252) 341-1375'), ['12523411375'], 'fully formatted phone must match');
  assert.deepStrictEqual(run('3411375'), ['12523411375'], 'bare digit fragment must match');
  assert.deepStrictEqual(run('Sylvia'), ['12525550101'], 'name search must match the enriched list name');
  assert.deepStrictEqual(run('sylvia'), ['12525550101'], 'name search is case-insensitive');
  assert.deepStrictEqual(run('Elm'), ['12525550101'], 'property address is searchable');
  assert.deepStrictEqual(run('oak'), ['12523411375'], 'message preview is searchable');
  assert.deepStrictEqual(run('999-9999'), [], 'a non-matching fragment matches nothing');
  assert.deepStrictEqual(run(''), ['12523411375', '12525550101', '13175550101'], 'empty search shows everything');
  // The existing filter chips still work alongside search.
  searchBox.value = 'Marcus';
  unreadOnly.checked = true;
  assert.deepStrictEqual(
    vm.runInContext('visibleThreads().map(function (t) { return t.key; })', sb),
    [], 'unread-only still filters a matching thread with 0 unread');
  sb.state.threads[2].unread = 3;
  assert.deepStrictEqual(
    vm.runInContext('visibleThreads().map(function (t) { return t.key; })', sb),
    ['13175550101'], 'the same thread matches once it has unread messages');
});

// ---- thread header name + address resolution (Nov 28, 2026 — sweep defect 4) ----
check('resolvedThreadContact: enrollment contact wins, then the address named in the messages', () => {
  const sb = { state: { selectedThread: null, selectedContact: null }, console };
  vm.createContext(sb);
  vm.runInContext(
    extractFn(script, 'threadAddressFromMessages') + '\n' + extractFn(script, 'resolvedThreadContact'),
    sb, { filename: 'header-check.js' });
  sb.state.selectedThread = {
    key: '12525550101', phone: '+12525550101', name: '', address1: '',
    messages: [{ id: 'm1', dir: 'in', body: 'Yes — 418 Elm St is still mine', at: 1000 }],
  };
  sb.state.selectedContact = { name: 'Sylvia Hart', address1: '418 Elm St', city: 'Greenville', state: 'NC' };
  let rc = vm.runInContext('resolvedThreadContact()', sb);
  assert.strictEqual(rc.name, 'Sylvia Hart', 'enrollment name resolves the header');
  assert.strictEqual(rc.address1, '418 Elm St', 'enrollment address resolves the header');
  // No enrollment: the address named in the message text itself.
  sb.state.selectedContact = null;
  rc = vm.runInContext('resolvedThreadContact()', sb);
  assert.strictEqual(rc.name, '', 'no name is invented when nothing knows one');
  assert.strictEqual(rc.address1, '418 Elm St', 'the message text carries the address as a last resort');
  // Nothing anywhere: both stay blank (the panel renders "—").
  sb.state.selectedThread = { key: 'x', phone: '+13175550101', name: '', messages: [{ id: 'm1', dir: 'in', body: 'Stop texting me', at: 1000 }] };
  rc = vm.runInContext('resolvedThreadContact()', sb);
  assert.strictEqual(rc.name, '');
  assert.strictEqual(rc.address1, '');
  // A thread-carried name is never overwritten by the contact.
  sb.state.selectedThread = { key: 'x', phone: '+13175550101', name: 'Known Name', messages: [] };
  sb.state.selectedContact = { name: 'Other Name', address1: '9 Pine Ave' };
  rc = vm.runInContext('resolvedThreadContact()', sb);
  assert.strictEqual(rc.name, 'Known Name', 'thread name wins when present');
  assert.strictEqual(rc.address1, '9 Pine Ave', 'contact address still fills a blank address');
});

check('thread header + contact panel render the resolved contact (Nov 28, 2026)', () => {
  assert.ok(raw.includes('function resolvedThreadContact()'), 'missing resolvedThreadContact');
  assert.ok(raw.includes('function threadAddressFromMessages'), 'missing threadAddressFromMessages');
  const head = raw.indexOf('function renderThreadHead()');
  assert.ok(head !== -1, 'renderThreadHead not found');
  const headFn = raw.slice(head, raw.indexOf('async function selectThread', head));
  assert.ok(headFn.includes('resolvedThreadContact()'), 'header must use the resolved contact');
  assert.ok(headFn.includes('rc.name'), 'header title must use the resolved name');
  assert.ok(headFn.includes('rc.address1'), 'header subtitle must carry the resolved address');
  const panel = raw.indexOf('function renderContactPanel()');
  assert.ok(panel !== -1, 'renderContactPanel not found');
  const panelFn = raw.slice(panel, raw.indexOf('/* Manual DND', panel));
  // FP11 (Dec 1, 2026 — HL mirror): the panel is editable inputs now,
  // not fact rows — the Name is First/Last inputs split from the
  // RESOLVED name (rc.name), never invented, never the raw list name.
  assert.ok(panelFn.includes('resolvedThreadContact()'), 'contact panel must use the resolved contact');
  assert.ok(panelFn.includes('rc.name'), 'First/Last name must split from the resolved name');
  assert.ok(panelFn.includes("fact('Property address', rc.address1)"), 'contact panel address must use the resolved address');
  const selects = (raw.match(/state\.selectedContact = data\.contact \|\| null;/g) || []).length;
  assert.strictEqual(selects, 2, 'selectThread AND the refresh re-select must carry data.contact, found ' + selects);
});

check('one AI assist box: single heading, Grok + Gemini gone (Nov 28, 2026)', () => {
  const headings = raw.match(/<h3>[^<]*AI assist<\/h3>/g) || [];
  assert.strictEqual(headings.length, 1, 'exactly one AI assist heading, found ' + headings.length + ': ' + headings.join(' | '));
  assert.ok(raw.includes('🤖 AI assist</h3>'), 'the single assist heading must be the robot AI assist box');
  for (const dead of ['function grokSection', 'function geminiSection', 'async function runGrok',
    'async function runGemini', 'data-grok-action', 'data-gemini-action', 'state.grok', 'state.gemini',
    'GROK_API', 'GEMINI_API']) {
    assert.ok(!raw.includes(dead), 'dead assist code still present: ' + dead);
  }
  assert.ok(raw.includes('function openrouterSection'), 'openrouterSection must remain');
  assert.ok(raw.includes('data-openrouter-action="loi"'), 'Draft LOI button must remain');
  assert.ok(raw.includes('id="loiOfferPrice"') && raw.includes('id="loiTerms"'), 'LOI price/terms fields must remain');
});

check('statCard: Attempts total + "…" placeholders before stats load (Nov 28, 2026)', () => {
  const el = { innerHTML: '' };
  const statsSandbox = {
    document: {
      getElementById(id) {
        if (id === 'statCards') return el;
        return { textContent: '' };
      },
    },
    state: { stats: null },
    MARKET_LABELS: { indianapolis: 'Indianapolis', carolina: 'Carolina', kansascity: 'Kansas City', cleveland: 'Cleveland', florida: 'Florida' },
    console,
  };
  vm.createContext(statsSandbox);
  vm.runInContext(
    extractFn(script, 'esc') + '\n' + extractFn(script, 'statCard') + '\n' + extractFn(script, 'renderStats'),
    statsSandbox, { filename: 'stats-check.js' });
  // Not loaded yet: every number is a placeholder, never a 0.
  vm.runInContext('renderStats();', statsSandbox);
  assert.ok(el.innerHTML.includes('Attempts'), 'stat card must show Attempts');
  assert.strictEqual((el.innerHTML.match(/…/g) || []).length, 30, '6 cards x 5 numbers must all be placeholders, got ' + el.innerHTML);
  assert.ok(!el.innerHTML.includes('>0<'), 'unloaded stats must not flash zeros: ' + el.innerHTML);
  // Loaded: Attempts comes from the server when present, else it is
  // computed as sent + failed + queued.
  statsSandbox.state.stats = {
    totals: { sent: 60, queued: 5, failed: 2, replies: 24 },
    perMarket: { indianapolis: { sent: 10, queued: 1, failed: 0, replies: 4, attempts: 12 } },
  };
  vm.runInContext('renderStats();', statsSandbox);
  assert.ok(el.innerHTML.includes('>67<'), 'totals Attempts must be 60+5+2=67 when the server omits it: ' + el.innerHTML);
  assert.ok(el.innerHTML.includes('>12<'), 'a server-sent attempts value must be used as-is: ' + el.innerHTML);
  assert.ok(el.innerHTML.includes('>60<'), 'Sent today must still render: ' + el.innerHTML);
  assert.ok(!el.innerHTML.includes('…'), 'loaded stats must not keep placeholders: ' + el.innerHTML);
});

check('notification panel: close button + Resolved section (Nov 28, 2026)', () => {
  assert.ok(raw.includes('data-notif-close'), 'panel must render its own close button');
  assert.ok(raw.includes('notif-resolved-head'), 'resolved flags need a Resolved section heading');
  assert.ok(raw.includes('function closeNotifPanel'), 'missing closeNotifPanel');
  assert.ok(raw.includes('function wireNotifPanelClose'), 'missing wireNotifPanelClose');
  assert.ok(raw.includes("if (ev.key === 'Escape') closeNotifPanel();"), 'Escape must close the panel');
  assert.ok(raw.includes("t.closest('#notifPanel') || t.closest('#notifBtn')"), 'outside-click close must ignore clicks inside the panel or on the bell');
  assert.ok(raw.includes('state.resolvedFlags'), 'panel state must carry resolvedFlags');
});

// ---- refreshAll loads stats + threads in parallel (Nov 28, 2026) ----
// EXECUTION test (real page function in a vm, cc-webrtc-answer-test.js
// pattern): the stats scan is gated behind a promise that only the
// test releases, so if refreshAll still awaited stats first, the
// threads would never start while the gate is shut.
checkAsync('refreshAll: threads render before the ~10s stats scan lands', async () => {
  function extractAsyncFn(src, name) {
    let i = src.indexOf('function ' + name + '(');
    if (i < 0) throw new Error('missing ' + name);
    if (src.slice(Math.max(0, i - 6), i) === 'async ') i -= 6; // keep `async`
    let j = src.indexOf('{', i);
    let depth = 0;
    for (let k = j; k < src.length; k++) {
      if (src[k] === '{') depth++;
      if (src[k] === '}') { depth--; if (!depth) return src.slice(i, k + 1); }
    }
    throw new Error('unbalanced ' + name);
  }
  const order = [];
  let statsRelease;
  const statsGate = new Promise((resolve) => { statsRelease = resolve; });
  let statsResolved = false;
  const sb = {
    document: {
      getElementById() {
        return { classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } }, textContent: '' };
      },
    },
    state: { selectedKey: null, stats: null, flags: [], resolvedFlags: [] },
    loadNotifications() { order.push('notifications'); return Promise.resolve(); },
    loadStats() {
      order.push('stats-start');
      return statsGate.then(() => { statsResolved = true; order.push('stats-done'); });
    },
    loadThreads() {
      order.push('threads');
      return Promise.resolve();
    },
    hideError() {},
    handleLoadError(e) { throw e; },
    console,
  };
  vm.createContext(sb);
  vm.runInContext(extractAsyncFn(script, 'refreshOpenThread') + '\n' + extractAsyncFn(script, 'refreshAll'), sb, { filename: 'refresh-check.js' });
  const p = vm.runInContext('refreshAll()', sb);
  // Let the microtasks run: loadThreads resolves on the next tick,
  // the stats gate is still shut.
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(order.includes('threads'), 'threads must start while stats is still pending, got ' + order);
  assert.ok(!statsResolved, 'threads must not wait for stats: stats still pending but refreshAll already moved on');
  // Release stats; refreshAll must now finish cleanly.
  statsRelease();
  await p;
  assert.deepStrictEqual(order, ['notifications', 'stats-start', 'threads', 'stats-done'],
    'stats fires first but threads completes first, got ' + order);
});

// ---- L14(5) failed bubbles carry the carrier error code (Nov 28, 2026) ----
check('statusTick: failed bubble shows the carrier code, delivered unchanged', () => {
  function tick(m) { return vm.runInContext('statusTick(' + JSON.stringify(m) + ')', renderSandbox); }
  // Webhook-written record: "30003: <detail>" in failureReason.
  const coded = tick({ dir: 'out', status: 'failed', failureReason: '30003: The message was flagged by a SPAM filter and was not delivered. This is a temporary condition.' });
  assert.ok(coded.includes('[30003]'), 'code must surface in brackets: ' + coded);
  assert.ok(coded.includes('✗ Failed'), 'failed tick must stay: ' + coded);
  assert.strictEqual((coded.match(/30003/g) || []).length, 1, 'the code must appear exactly once (no "30003: ..." duplication): ' + coded);
  assert.ok(coded.includes('flagged by a SPAM filter'), 'human prose must stay alongside the code: ' + coded);
  // API-normalized record: failureCode field + bare prose.
  const field = tick({ dir: 'out', status: 'failed', failureCode: '30005', failureReason: 'The destination number is not reachable.' });
  assert.ok(field.includes('[30005]'), 'failureCode field must render: ' + field);
  assert.ok(field.includes('not reachable'), 'prose must stay: ' + field);
  // Legacy prose-only record (failed before the webhook fix): prose
  // as-is, no bracket — the code is never invented.
  const legacy = tick({ dir: 'out', status: 'failed', failureReason: 'The message was flagged by a SPAM filter and was not delivered. This is a temporary condition.' });
  assert.ok(legacy.includes('flagged by a SPAM filter'), 'legacy prose must still show: ' + legacy);
  assert.ok(!legacy.includes('['), 'legacy prose-only record must not gain an invented code bracket: ' + legacy);
  // No reason at all: bare Failed, no dangling dash.
  assert.strictEqual(tick({ dir: 'out', status: 'failed' }), '<span class="st-failed">✗ Failed</span>');
  // Delivered + sent bubbles are untouched.
  assert.strictEqual(tick({ dir: 'out', status: 'delivered' }), '<span>✓✓ Delivered</span>');
  assert.strictEqual(tick({ dir: 'out', status: 'sent' }), '<span>✓ Sent</span>');
  // Inbound messages carry no tick at all.
  assert.strictEqual(tick({ dir: 'in', status: 'failed', failureReason: '30003: x' }), '');
});

// ---- L14(5) Deep Read: model label on every result (Nov 28, 2026) ----
check('Deep Read result carries a model label, and it survives re-render', () => {
  const sb = {
    state: { openrouter: { busy: false, status: 'ok', text: 'Summary here.', model: 'anthropic/claude-sonnet-5.5', provider: 'openrouter', offerPrice: '', offerTerms: '' } },
    console,
  };
  vm.createContext(sb);
  vm.runInContext(extractFn(script, 'esc') + '\n' + extractFn(script, 'openrouterSection'), sb, { filename: 'model-label-check.js' });
  const html = vm.runInContext('openrouterSection()', sb);
  assert.ok(html.includes('· anthropic/claude-sonnet-5.5'), 'result must label the answering model verbatim: ' + html);
  // A second render — the 30s refresh re-renders from the same state —
  // must keep the label: it lives in state, not the DOM.
  assert.ok(vm.runInContext('openrouterSection()', sb).includes('· anthropic/claude-sonnet-5.5'), 'model label must survive the refresh re-render');
  // Local rules path: no model call — the label says so, honestly.
  sb.state.openrouter.model = 'rules'; sb.state.openrouter.provider = 'local';
  assert.ok(vm.runInContext('openrouterSection()', sb).includes('· rules (local)'), 'rules path must label itself local: ' + html);
  // No model yet: no label line at all — never an invented name.
  sb.state.openrouter.model = ''; sb.state.openrouter.provider = '';
  assert.ok(!vm.runInContext('openrouterSection()', sb).includes('openrouter-model'), 'no model must mean no label line');
});

check('runOpenRouter stores the answering model and keeps it across the busy reset (Nov 28, 2026)', () => {
  assert.ok(raw.includes("model: data.model || ''"), 'ok branch must store data.model in state');
  assert.ok(raw.includes("model: (state.openrouter && state.openrouter.model) || ''"), 'busy reset must preserve the last model like offerPrice/offerTerms');
  assert.ok(raw.includes("if (action === 'draft') resultText = sanitizeDraftText(resultText);"), 'draft results must pass through the sanitizer');
});

// ---- L14(5) Deep Read minor: Check deal reads the panel address ----
check('buildAssistDeal reads the address from the same contact the panel shows (Nov 28, 2026)', () => {
  const sb = {
    state: {
      selectedThread: { phone: '+12525550199', name: '', address1: '', city: '', state: '', market: 'carolina', messages: [{ dir: 'out', body: 'Hi, Riley here — quick chat?' }] },
      selectedContact: { name: 'Rondo Seller', address1: '1406 Rondo Dr', city: 'Greenville', state: 'NC' },
      openrouter: { busy: false, status: null, text: '', model: '', provider: '', offerPrice: '17000', offerTerms: '30-day close' },
    },
    console,
  };
  vm.createContext(sb);
  vm.runInContext(
    extractFn(script, 'threadAddressFromMessages') + '\n' + extractFn(script, 'resolvedThreadContact') + '\n' + extractFn(script, 'buildAssistDeal'),
    sb, { filename: 'deal-check.js' });
  const deal = vm.runInContext('buildAssistDeal()', sb);
  assert.strictEqual(deal.address, '1406 Rondo Dr', 'Check deal must see the panel address, got ' + JSON.stringify(deal));
  assert.strictEqual(deal.sellerName, 'Rondo Seller', 'seller name must come from the same contact');
  assert.strictEqual(deal.city, 'Greenville');
  assert.strictEqual(deal.offerAmount, '17000', 'typed offer price must ride along');
  assert.strictEqual(deal.terms, '30-day close', 'typed terms must ride along');
  // No address anywhere: the deal honestly carries none — the server
  // then lists it as missing instead of the page inventing one.
  sb.state.selectedContact = null;
  sb.state.selectedThread = { phone: '+12525550199', name: '', address1: '', city: '', state: '', market: 'carolina', messages: [{ dir: 'out', body: 'Hi there' }] };
  const deal2 = vm.runInContext('buildAssistDeal()', sb);
  assert.ok(!('address' in deal2), 'no address known must mean no address key, got ' + JSON.stringify(deal2));
});

// ---- L14(5) Deep Read minor: Draft follow-up never repeats banned phrasing ----
check('sanitizeDraftText strips banned phrasing even when the thread has it (Nov 28, 2026)', () => {
  const sb = { console };
  vm.createContext(sb);
  const slice = raw.slice(raw.indexOf('var DRAFT_BANNED_REPHRASE'), raw.indexOf('async function runOpenRouter'));
  vm.runInContext(slice, sb, { filename: 'draft-sanitize-check.js' });
  const banned = [/talk numbers/i, /sell as-is/i, /\bas-is\b/i, /no fix-?up/i, /moving on from/i, /we buy houses for cash/i];
  function clean(draft) {
    const out = vm.runInContext('sanitizeDraftText(' + JSON.stringify(draft) + ')', sb);
    for (const re of banned) assert.ok(!re.test(out), 'sanitized draft still trips ' + re + ': ' + out);
    return out;
  }
  // The exact L14(5) case: the draft echoed the original's
  // "as-is with no fix-up needed".
  const out = clean('Hi — just checking in. You can sell as-is with no fix-up needed, and we can talk numbers whenever you are ready.');
  assert.ok(out.includes('in its current condition'), 'as-is phrasing must rephrase, got: ' + out);
  assert.ok(out.includes('have a quick chat'), 'talk numbers must rephrase, got: ' + out);
  clean('We buy houses for cash — thinking of moving on from the place? No fix-up needed on your end.');
  clean('No fix-up, no hassle — sell as-is.');
  // A clean draft passes through untouched.
  assert.strictEqual(
    vm.runInContext('sanitizeDraftText("Hi — still open to a quick chat about 1406 Rondo Dr?")', sb),
    'Hi — still open to a quick chat about 1406 Rondo Dr?');
});

Promise.all(pending.map((p) => p.catch((e) => e))).then((results) => {
  if (results.some((r) => r instanceof Error)) return; // failures already logged above
  console.log('\nAll ' + passed + ' checks passed.');
});
