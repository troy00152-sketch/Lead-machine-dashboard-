// Dec 12, 2026 — Buyer Match header price (Troy: header showed
// "at $65,809" for 2224 W 44th St, the lead's stale estimated value,
// not his $52,900 deal-room asking). Header/matching price must be
// the matched deal room's asking; typed price only as fallback; no
// room + nothing typed = no price shown. Never a system value.
const fs = require('fs');
let pass = 0, fail = 0;
const ok = (c, n) => { c ? pass++ : (fail++, console.log('FAIL', n)); };
const html = fs.readFileSync(__dirname + '/index.html', 'utf8');

// run the real helper + street matching from index.html
const seg = html.slice(html.indexOf('function bmNormAddr'), html.indexOf('/* Deal for the composer'));
eval(seg);
const hp = html.slice(html.indexOf('function bmHeaderPrice'), html.indexOf('async function bmFetchRoomForAddress'));
eval(hp);

ok(bmHeaderPrice(52900, 0) === 52900, 'room asking is the header price');
ok(bmHeaderPrice(52900, 65809) === 52900, 'room asking beats any other number');
ok(bmHeaderPrice(0, 45000) === 45000, 'typed price fills in with no room');
ok(bmHeaderPrice(null, 0) === 0, 'no room, nothing typed = no price');
ok(bmHeaderPrice(undefined, undefined) === 0, 'missing inputs = no price');
ok(bmAddrMatch('2224 w 44th st Jacksonville fl 32209', '2224 W 44th St, Jacksonville, FL 32209'), 'room found by street-core match');

// stale-value price sources are gone from the Buyer Match path
ok(!html.includes('if(!price && val) price = Number(val)'), 'lead value no longer fills price');
ok(!html.includes("(prefill && prefill.price)"), 'prefill price no longer read');
ok(!html.includes('price: l.estimatedValue'), 'lead click no longer prefills estimated value');
ok(!html.includes('On-file value'), 'summary no longer shows stale on-file value');
ok(!html.includes('defaults to property value'), 'price label no longer says property value');

// wiring: room fetched on fresh search, asking stamped into the field,
// header renders asking wording, page turns reuse the stored price
ok(html.includes('const room = await bmFetchRoomForAddress(address);'), 'fresh search fetches deal room');
ok(html.includes('price = bmHeaderPrice(room && room.askingPrice, typedPrice);'), 'price resolved room-first');
ok(html.includes("document.getElementById('bmPrice').value = Number(room.askingPrice)"), 'asking stamped into price field');
ok(html.includes("' at $' + price.toLocaleString() + ' asking'"), 'header says asking');
ok(html.includes('price = bmLastReq.price'), 'page turn keeps stored asking price');
ok(html.includes('bmFetchRoomForSubject'), 'composer room lookup intact');

console.log(`${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
