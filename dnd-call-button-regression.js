// Dec 12, 2026 — DND Calls seal: every Call button in a sealed
// Conversations thread must be disabled + visibly greyed
// (Harriett Lucas: header + pod Call stayed green/blue clickable
// under the DNC banner; Jermale Sullivan's seal had Call disabled).
const fs = require('fs');
let pass = 0, fail = 0;
const ok = (c, n) => { c ? pass++ : (fail++, console.log('FAIL', n)); };

const html = fs.readFileSync(__dirname + '/conversations.html', 'utf8');

// --- fake DOM ---
function mkBtn() {
  const classes = new Set();
  return {
    disabled: false, title: '', attrs: {},
    classList: {
      toggle: (c, on) => { on ? classes.add(c) : classes.delete(c); },
      contains: (c) => classes.has(c),
    },
    setAttribute(k, v) { this.attrs[k] = v; },
    removeAttribute(k) { delete this.attrs[k]; },
  };
}
const els = { callBtn: mkBtn(), dialCallBtn: mkBtn(), dialNumber: { value: '(317) 555-0100' } };
const document = { getElementById: (id) => els[id] || null };
const state = { selectedThread: { phone: '+13175550100' }, selectedDnd: null };
const callState = { dialing: false, active: false };
const fmtPhone = (p) => p;

// extract the real functions from conversations.html and run them
const seg = html.slice(html.indexOf('function dialDigits()'),
  html.indexOf('function finishCallUI'));
eval(seg);

// 1. sealed (call channel on): BOTH buttons disabled + greyed
state.selectedDnd = { anyOn: true, allOn: true, channels: { sms: true, email: true, call: true } };
refreshDialButtons();
ok(els.callBtn.disabled === true, 'sealed: header Call disabled');
ok(els.dialCallBtn.disabled === true, 'sealed: pod Call disabled');
ok(els.callBtn.classList.contains('dnd-call-off'), 'sealed: header Call greyed');
ok(els.dialCallBtn.classList.contains('dnd-call-off'), 'sealed: pod Call greyed');
ok(els.callBtn.attrs['aria-disabled'] === 'true' && els.dialCallBtn.attrs['aria-disabled'] === 'true', 'sealed: aria-disabled both');
ok(/DND is enabled for Calls/.test(els.callBtn.title) && /DND is enabled for Calls/.test(els.dialCallBtn.title), 'sealed: DND title both');

// 2. typing a dialable number must NOT re-enable a sealed thread
els.dialNumber.value = '3175550199';
refreshDialButtons();
ok(els.dialCallBtn.disabled === true && els.callBtn.disabled === true, 'sealed: typing does not re-enable');

// 3. call-only seal (sms open) still disables Call
state.selectedDnd = { anyOn: true, allOn: false, channels: { sms: false, email: false, call: true } };
refreshDialButtons();
ok(els.callBtn.disabled && els.dialCallBtn.disabled, 'call-only seal: both disabled');

// 4. sms-only seal leaves Call alone
state.selectedDnd = { anyOn: true, allOn: false, channels: { sms: true, email: false, call: false } };
refreshDialButtons();
ok(!els.callBtn.disabled && !els.dialCallBtn.disabled, 'sms-only seal: Call enabled');
ok(!els.callBtn.classList.contains('dnd-call-off') && !els.dialCallBtn.classList.contains('dnd-call-off'), 'sms-only seal: no grey');

// 5. unblocked: enabled, grey cleared
state.selectedDnd = { anyOn: false, allOn: false, channels: { sms: false, email: false, call: false } };
refreshDialButtons();
ok(!els.callBtn.disabled && !els.dialCallBtn.disabled, 'unblocked: both enabled');
ok(!els.callBtn.attrs['aria-disabled'] && !els.dialCallBtn.attrs['aria-disabled'], 'unblocked: aria cleared');

// 6. no thread / no DND record: standalone dialer still works
state.selectedThread = null; state.selectedDnd = null;
refreshDialButtons();
ok(!els.callBtn.disabled && !els.dialCallBtn.disabled, 'no thread: standalone dialer enabled');

// 7. live call on a sealed thread: End call stays enabled
state.selectedThread = { phone: '+13175550100' };
state.selectedDnd = { anyOn: true, allOn: true, channels: { sms: true, email: true, call: true } };
callState.active = true;
refreshDialButtons();
ok(!els.callBtn.disabled && !els.dialCallBtn.disabled, 'live call: End call enabled despite seal');
callState.active = false;

// 8. wiring: header render + setDnd re-apply the seal; click/start guards
ok(html.slice(html.indexOf('function renderThreadHeaderIcons'), html.indexOf('function renderDndBanner')).includes('refreshDialButtons();'), 'header render refreshes dial buttons');
const setDndSeg = html.slice(html.indexOf('async function setDnd'), html.indexOf('function threadText'));
ok(setDndSeg.includes('renderThreadHead()'), 'setDnd re-renders head immediately');
ok((html.match(/if \(callDndOn\(\)\) \{ toast\('DND is enabled for Calls/g) || []).length === 2, 'both click handlers guard sealed');
const startSeg = html.slice(html.indexOf('async function startCall'), html.indexOf('async function onCallClick'));
ok(startSeg.includes('callDndOn()') && startSeg.includes('this contact is sealed'), 'startCall hard guard');
ok(html.includes('.btn.dnd-call-off'), 'grey CSS present');

console.log(`${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
