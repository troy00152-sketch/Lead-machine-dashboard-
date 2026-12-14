// Dec 14, 2026 — stale buyer-text prefill: Master Buyers > Water Oak
// Properties LLC > Text showed Asking $52,900 / ARV $115,000, no
// repairs, after Troy repriced 2224 W 44th St Dec 13 to $49,000 /
// $110,000 / $23,000. Root: Master Buyers has no Buyer Match subject,
// so the composer never re-read the live deal room and the blast-
// history snapshot rode through. Fix: fall back to the resolved
// deal's address for the room lookup, newest-updated room wins.
const fs = require('fs');
let pass = 0, fail = 0;
const ok = (c, n) => { c ? pass++ : (fail++, console.log('FAIL', n)); };
const html = fs.readFileSync(__dirname + '/index.html', 'utf8');
const api = fs.readFileSync(__dirname + '/netlify/functions/deals-api.js', 'utf8');

// extract preview + merge helpers and run them
function bbMoney(n){ return '$' + Number(n).toLocaleString('en-US'); }
function bmNormAddr(s){ return String(s||'').toLowerCase().replace(/[^a-z0-9 ]/g,' ').replace(/\s+/g,' ').trim(); }
const seg = html.slice(html.indexOf('function bmPreviewMessage'), html.indexOf('function bmRenderTextPreview'));
eval(seg);
const seg2 = html.slice(html.indexOf('function bmMergeRoomDeal'), html.indexOf('async function bmOpenTextComposer'));
eval(seg2);

// stale blast-history deal + current live room -> current numbers win
const stale = { address:'2224 W 44th St', city:'Jacksonville', state:'FL', zip:'32209', price:52900, arv:115000 };
const room = { address:'2224 W 44th St, Jacksonville, FL 32209', askingPrice:49000, arv:110000, estRepairs:23000, roomToken:'tok', updatedAt:2 };
const merged = bmMergeRoomDeal(stale, room);
ok(merged.price === 49000 && merged.arv === 110000 && merged.repairs === 23000, 'room numbers override stale history');
const msg = bmPreviewMessage(merged, 'https://leadmachineapp.com/room.html?token=tok', '');
ok(msg.includes('Asking $49,000') && msg.includes('ARV $110,000') && msg.includes('Est. repairs $23,000'), 'prefill current + repairs: ' + msg);
ok(!msg.includes('52,900') && !msg.includes('115,000'), 'no stale numbers in prefill');

// both entry points share the composer with the address fallback
ok(/function bmTextBuyer[\s\S]{0,900}bmOpenTextComposer/.test(html), 'Buyer Match Text -> composer');
ok(/function mbTextBuyer[\s\S]{0,400}bmOpenTextComposer/.test(html), 'Master Buyers Text -> composer');
ok(html.includes('room = await bmFetchRoomForAddress(resolved.deal.address)'), 'no-subject fallback reads room by deal address');
ok(html.includes('bmMergeRoomDeal(resolved && resolved.deal, room)'), 'composer merges live room numbers');

// newest-updated room outranks stale duplicate; API exposes updatedAt
ok(html.includes('(b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0)'), 'room pick sorts newest-updated first');
ok(api.includes('updatedAt: d.updatedAt || d.createdAt || 0'), 'deals-api list exposes updatedAt');

// header line carries repairs too
ok(html.includes("deal.repairs ? ' · Est. repairs '"), 'modal header shows repairs');

console.log(`buyer-text-prefill-current: ${pass}/${pass+fail}`);
process.exit(fail ? 1 : 0);
