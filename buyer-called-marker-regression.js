// Dec 12, 2026 — Buyer Match "called already" marker (Troy: see who
// he already called down the list, never re-call). Server mark logic
// + client wiring: badge, dim, manual toggle, auto-mark on dial/text.
const fs = require('fs');
const cc = require('./netlify/functions/cc-buyer-contacted.js')._test;
let pass = 0, fail = 0;
const ok = (c, n) => { c ? pass++ : (fail++, console.log('FAIL', n)); };

// deal key: address variants land on the same deal; other house differs
ok(cc.dealKeyFor('2224 w 44th st Jacksonville fl 32209', '32209') === cc.dealKeyFor('2224 W 44th St', '32209'), 'address variants same deal key');
ok(cc.dealKeyFor('2224 W 44th Street', '32209') === cc.dealKeyFor('2224 W 44th St', '32209'), 'suffix fold same key');
ok(cc.dealKeyFor('2225 W 44th St', '32209') !== cc.dealKeyFor('2224 W 44th St', '32209'), 'different house different key');
ok(cc.dealKeyFor('', '32209') === '', 'no address no key');

// mark / text / unmark / count
const marks = {};
let rec = cc.applyMark(marks, '+1 (904) 337-0609', 'called', 1000, false, 'Cl Breeze LLC');
ok(rec && rec.calledAt === 1000 && rec.manual === false, 'auto called mark');
rec = cc.applyMark(marks, '9043370609', 'texted', 2000, false);
ok(rec.calledAt === 1000 && rec.textedAt === 2000, 'texted mark keeps called');
ok(cc.calledCount(marks) === 1, 'called count 1');
rec = cc.applyUnmark(marks, '9043370609', 'called');
ok(rec && !rec.calledAt && rec.textedAt === 2000, 'undo called keeps texted');
ok(cc.calledCount(marks) === 0, 'called count back to 0');
rec = cc.applyUnmark(marks, '9043370609', 'texted');
ok(rec === null && !marks['9043370609'], 'last unmark removes record');
rec = cc.applyMark(marks, '6102235888', 'called', 3000, true, 'Gamin LLC');
ok(rec.manual === true && cc.calledCount(marks) === 1, 'manual mark (personal-phone call)');
ok(cc.applyMark(marks, '123', 'called', 1, false) === null, 'bad phone rejected');

// client wiring in index.html
const html = fs.readFileSync(__dirname + '/index.html', 'utf8');
ok(html.includes('data-bm-card=') && html.includes('data-bm-phone='), 'cards carry buyer phone');
ok(html.includes("id=\"bmMark-${i}\""), 'badge slot on card');
ok(html.includes("id=\"bmToggle-${i}\""), 'toggle slot on card');
ok(html.includes('✓ Called ') && html.includes('✓ Texted '), 'badge wording Called/Texted with time');
ok(html.includes('✓ Mark called') && html.includes('↩ Undo called'), 'manual toggle wording');
ok(html.includes("card.style.opacity = done ? '0.72'"), 'called card dimmed, stays in list');
ok(html.includes('bmLoadContacted();'), 'marks load after render (refresh/pagination)');
ok(html.includes("d.type !== 'bm-buyer-called'"), 'auto-mark listener for dialed call');
ok(html.includes("bmSaveMark(ctx.to, 'texted'"), 'auto-mark on sent one-to-one text');
ok(html.includes("cc-buyer-contacted"), 'server store wired');
ok(html.includes('id="bmCalledCount"') || html.includes('bmCalledCount'), 'header called count');
ok(!/bmContacted[\s\S]{0,200}display\s*=\s*'none'/.test(html), 'called buyers never hidden');

// dialer signals parent only after dial start accepted, embed only
const dialer = fs.readFileSync(__dirname + '/dialer.html', 'utf8');
ok(dialer.includes("postMessage({ type: 'bm-buyer-called'"), 'dialer posts called signal');
ok(dialer.includes("get('embed') === 'buyer'"), 'signal embed-only');
const startIdx = dialer.indexOf('manualCall.callId = data.callId;');
const postIdx = dialer.indexOf("type: 'bm-buyer-called'");
ok(startIdx > -1 && postIdx > startIdx, 'signal after start accepted, not on panel open');
ok(html.includes('v=20261212c'), 'iframe cache-bust bumped for new dialer');

console.log(`${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
