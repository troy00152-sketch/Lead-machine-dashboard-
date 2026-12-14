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
ok(rec && rec.unmarkedAt && !rec.calledAt && !rec.textedAt, 'last unmark leaves tombstone, no mark');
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

// Master Buyers scope (Dec 14, 2026 — Troy: calling from Master
// Buyers must show ✓ Called there too)
ok(cc.keyFor('master', '', '') === 'contacted:master-buyers', 'master scope global key, no address needed');
ok(cc.keyFor('', '2224 W 44th St', '32209') === cc.dealKeyFor('2224 W 44th St', '32209'), 'deal scope unchanged');
ok(cc.keyFor('master', '2224 W 44th St', '32209') === 'contacted:master-buyers', 'master scope never lands on a deal blob');
ok(html.includes("source: 'master'") && html.includes("bmCallCtx.source === 'master'"), 'master dial routes to master mark');
ok(html.includes("source: 'match'"), 'buyer match dial keeps deal mark');
ok(html.includes('phone !== bmCallCtx.phone'), 'dialed number must match panel buyer exactly');
ok(html.includes('mbSaveCalledMark(phone, bmCallCtx.name'), 'auto-mark on dialed master call');
ok(html.includes("scope: 'master'") && html.includes('scope=master'), 'master marks save/load via server store');
ok(html.includes('data-mb-phone=') && html.includes('mb-called-slot'), 'master rows carry phone + badge slot');
ok(html.includes('mbApplyContactedMarks();'), 'marks applied on render/pagination');
const detail = fs.readFileSync(__dirname + '/assets/buyer-detail.js', 'utf8');
ok(detail.includes('id="mbCalledBadge"'), 'detail called-badge slot');
ok(html.includes('✓ Mark called') && html.includes('mbToggleCalled'), 'master manual mark/undo in detail');
// open-no-dial: mbCallBuyer itself must not save a mark
const mbCall = html.slice(html.indexOf('function mbCallBuyer'), html.indexOf('function closeBmCallPanel'));
ok(!mbCall.includes('mbSaveCalledMark') && !mbCall.includes('bmSaveMark'), 'opening master panel does not mark — dial only');

// Inside-detail call marks the BUYER (Dec 14, 2026 — Troy screenshot:
// buyer with several CONTACTS numbers, called 786…0890 inside the
// detail, no mark showed). Card/detail must look across ALL numbers.
ok(html.includes('function bmBuyerPhones10(b)') && html.includes('function bmBuyerMarkRec(b)'), 'buyer-level mark lookup across all numbers');
ok(html.includes('var rec = bmBuyerMarkRec(bmResults[i])'), 'card badge checks every buyer number, not just primary');
ok(html.includes('id="bmProfileMark"'), 'called badge slot inside buyer detail');
ok(html.includes("document.getElementById('bmProfileMark')"), 'detail badge filled by apply-marks');
const prof = html.slice(html.indexOf('function openBuyerProfile'), html.indexOf('function closeBuyerProfile'));
ok(prof.includes('bmApplyContactedMarks();'), 'opening detail paints existing mark');
ok(html.includes('allPhones: bmBuyerPhones10(b)'), 'dial context carries all buyer numbers');
ok(html.includes('mbSaveCalledMarks(all,'), 'master cross-mark covers every number in one batch');
const tog = html.slice(html.indexOf('function bmToggleCalled'), html.indexOf('/* The in-page dialer posts'));
ok(tog.includes('bmBuyerMarkRec(b)') && tog.includes('allPhones'), 'undo clears mark on every number');
ok(tog.includes("action: 'unmark'") && tog.includes('phones: allPhones'), 'undo persists batched, not per-number parallel');
// DNC inside detail stays uncallable: buttons delegate with dnc flag and
// bmCallBuyer re-checks before opening the panel.
ok(html.includes("if (ph.dnc === true) { toast('📵 DNC — do not call this number'); return; }"), 'inside DNC number cannot dial');
// open-no-dial for Buyer Match too: bmCallBuyer itself saves no mark
const bmCall = html.slice(html.indexOf('function bmCallBuyer'), html.indexOf('/* Master Buyers detail Call button'));
ok(!bmCall.includes('bmSaveMark') && !bmCall.includes('mbSaveCalledMark'), 'opening buyer-match panel does not mark — dial only');


// Dec 14 live-bug round: batch race, Master refresh, card Undo, timestamp
const bm2 = {};
cc.applyBatch(bm2, ['7862770890','7862270890','9042810073'], 'mark', 'called', 1000, false, 'Yakov', ['7862270890','9042810073']);
ok(Object.keys(bm2).length === 3 && bm2['7862270890'].calledAt === 1000, 'batch cross-mark writes all numbers at once');
cc.applyBatch(bm2, ['7862770890','7862270890'], 'mark', 'called', 2000, false, 'Yakov', ['7862270890']);
ok(bm2['7862270890'].calledAt === 1000, 'cross-mark preserves original called time');
ok(bm2['7862770890'].calledAt === 2000, 'real dial on exact number updates time');
cc.applyBatch(bm2, ['7862770890','7862270890','9042810073'], 'unmark', 'called', 3000, false, '');
ok(cc.calledCount(bm2) === 0 && bm2['7862770890'].unmarkedAt === 3000, 'batch undo tombstones every number at once');
const bm3 = {}; cc.applyMark(bm3, '9043370609', 'called', 1000, true, 'X', true);
cc.applyMark(bm3, '9043370609', 'called', 5000, true, 'X', true);
ok(bm3['9043370609'].calledAt === 1000, 'manual re-mark preserves original time');
ok(html.includes('function contactedPost(') && html.includes('_contactedQueues'), 'writes queued per scope, no parallel clobber');
ok(!html.includes("all.forEach(function (p) { mbSaveCalledMark"), 'no parallel per-phone cross-mark POSTs');
ok(!tog.includes('fetch('), 'no parallel per-phone undo POSTs (queued batch only)');
ok(tog.includes('mbUnmarkCalled(allPhones)'), 'card undo also clears master scope');
ok(tog.includes('contactedTombstone'), 'card undo tombstoned against stale blob');
ok(html.includes('function mbUnmarkCalled(') && html.includes("contactedTombstone('master'"), 'master undo tombstoned');
ok(html.includes("contactedMerge(d.marks || {}, contactedCacheRead('master')"), 'master load merges cache over stale blob (refresh persistence)');
ok(html.includes('contactedCacheMark(\'master\''), 'master mark cached for refresh');
ok((html.match(/mbLoadContacted\(\);/g) || []).length >= 2 && !html.includes('if (!_mbContactedLoaded) mbLoadContacted'), 'master marks reload on search/detail, not once-only');
ok(html.includes('preservePhones'), 'client sends preserve list for non-dialed numbers');

// Cross-scope agreement (Dec 14 final gap): pre-existing deal-scope
// mark (Yakov 7862770890, cross-mark clobbered) must show in Master;
// master mark must show in Buyer Match; undo tombstone wins both ways.
const dealMarks = { '7862770890': { calledAt: 1111, manual: false, name: 'Yakov  Felikman' },
                    '9542358307': { calledAt: 2222, manual: false, name: 'Tropic Thunder Land Trust' },
                    '9045775117': { calledAt: 3333, manual: false, name: '9256 5th Ave Land Trust' } };
const masterMarks = { '9043370609': { calledAt: 4444, manual: true, name: 'Master Only LLC' } };
let mergedAll = cc.mergeMarks([masterMarks, dealMarks]);
ok(mergedAll['7862770890'].calledAt === 1111, 'deal mark reflected in master merge, original time preserved');
ok(mergedAll['9542358307'].calledAt === 2222 && mergedAll['9045775117'].calledAt === 3333, 'Tropic/9256 deal marks reflected in master merge');
ok(mergedAll['9043370609'].calledAt === 4444, 'master mark reflected in deal merge (reverse)');
ok(cc.mergeMarks([dealMarks, masterMarks])['7862770890'].calledAt === 1111, 'merge order does not matter / no time bump');
// Undo in master (tombstone, scope never held mark) suppresses deal mark
const masterUndo = {}; cc.applyUnmark(masterUndo, '7862770890', 'called', 5000);
ok(masterUndo['7862770890'].unmarkedAt === 5000, 'undo tombstones even when scope held no mark');
ok(!cc.mergeMarks([masterUndo, dealMarks])['7862770890'], 'undone mark does not resurrect from deal scope');
// Later real re-mark beats tombstone
const dealRemark = { '7862770890': { calledAt: 6000, manual: false } };
ok(cc.mergeMarks([masterUndo, dealRemark])['7862770890'].calledAt === 6000, 'later real call beats tombstone');
// applyMark clears own tombstone
const reMark = {}; cc.applyUnmark(reMark, '9043370609', 'called', 7000);
cc.applyMark(reMark, '9043370609', 'called', 8000, false, 'X');
ok(reMark['9043370609'].calledAt === 8000 && !reMark['9043370609'].unmarkedAt, 're-mark clears tombstone');
// server list merges all scopes; client respects unmarkedAt + own-count
const srv = fs.readFileSync(__dirname + '/netlify/functions/cc-buyer-contacted.js', 'utf8');
ok(srv.includes("s.list({ prefix: 'contacted:' })") && srv.includes('mergeMarks(maps)'), 'server list merges every contacted scope on read');
ok(srv.includes('ownMarks'), 'server returns own-scope marks for deal header count');
ok(html.includes('m.unmarkedAt') && html.includes('bmOwnContacted'), 'client merge honors tombstone; header count stays deal-scoped');
console.log(`${pass}/${pass + fail} passed (cross-scope)`);
process.exit(fail ? 1 : 0);
