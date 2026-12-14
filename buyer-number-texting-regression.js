// Dec 13, 2026 — Troy: "make sure that we could text the buyers."
// Exact shape: Conversations SMS From picker listed 15 seller numbers
// + 904, missing buyer 205/252/317; picking 904 on Troy's Carolina
// thread showed Delivered but his phone got it from Carolina seller
// 252-538-7760 — resolveSendFrom overrode the explicit cross-market
// pick to the thread pool. Buyer numbers must be pickable, labeled,
// and an explicit buyer pick must be the actual Telnyx From. Seller
// cross-market guard (Sammy) and seller defaults stay.
const fs = require('fs');
const assert = require('assert');
const api = require('./netlify/functions/cc-conversations-api.js')._test;
const lib = require('./netlify/functions/telnyx-lib.js');
let pass = 0, fail = 0;
const ok = (c, n) => { c ? pass++ : (fail++, console.log('FAIL', n)); };

const BUYERS = {
  alabama: '+12058809829',
  carolina: '+12527511885',
  indianapolis: '+13174636743',
  florida: '+19045611969',
};

(async () => {
  // 1) numbers payload: all 4 buyer numbers in flat, flagged buyer
  ok(typeof api.buildNumbersPayload === 'function', 'buildNumbersPayload exported');
  const payload = api.buildNumbersPayload();
  for (const [market, num] of Object.entries(BUYERS)) {
    const e = payload.flat.find((n) => n.number === num);
    ok(!!e && e.market === market && e.buyer === true, `flat has buyer ${num} (${market}) flagged: ` + JSON.stringify(e));
    ok(payload.flat.filter((n) => n.number === num).length === 1, `buyer ${num} appears once (904 deduped)`);
  }
  // seller pools unchanged: buyer numbers never enter seller rotation
  for (const m of ['alabama', 'carolina', 'indianapolis']) {
    ok(!payload.numbers[m].includes(BUYERS[m]), `seller pool ${m} has no buyer number`);
  }
  ok(payload.numbers.carolina[0] === '+12525387760', 'carolina seller default unchanged');
  ok(payload.flat.filter((n) => !n.buyer).length === 15, '15 seller entries remain, got ' + payload.flat.filter((n) => !n.buyer).length);

  // 2) explicit buyer pick wins on any thread (Troy Carolina-thread shape)
  for (const num of Object.values(BUYERS)) {
    const r = api.resolveSendFrom(num, 'carolina', '+12035657810', 'carolina');
    ok(r.from === num && r.overridden === false, `buyer pick ${num} not overridden on carolina thread: ` + JSON.stringify(r));
  }
  // buyer thread default shape: same-market buyer number passes
  const rb = api.resolveSendFrom(BUYERS.florida, 'florida', '+19049099479', 'florida');
  ok(rb.from === BUYERS.florida && !rb.overridden, 'Casey florida buyer thread keeps 904');

  // 3) seller guard + defaults unchanged
  const rs = api.resolveSendFrom('+13179439205', 'carolina', '+12525559876', 'carolina');
  ok(rs.from === '+12525387760' && rs.overridden === true, 'seller cross-market still overridden (Sammy guard)');
  const rd = api.resolveSendFrom('', 'carolina', '+12525559876', 'carolina');
  ok(rd.from === '+12525387760' && !rd.overridden, 'no pick defaults to thread market seller pool first');
  const rk = api.resolveSendFrom('+12523243038', 'carolina', '+12525559876', 'carolina');
  ok(rk.from === '+12523243038' && !rk.overridden, 'same-market seller pick unchanged');

  // 4) Telnyx payload From equals selected buyer number, each
  for (const num of Object.values(BUYERS)) {
    let sent = null;
    await lib.sendSms({
      to: '+12035657810', body: 'Test from buyer line — Allister checking texting works.',
      market: 'carolina', from: api.resolveSendFrom(num, 'carolina', '+12035657810', 'carolina').from,
      apiKey: 'test-key',
      fetchImpl: async (url, opts) => {
        sent = JSON.parse(opts.body);
        return { ok: true, status: 200, json: async () => ({ data: { id: 'x', from: { phone_number: sent.from }, to: [{ phone_number: sent.to, status: 'queued' }] } }) };
      },
    });
    ok(sent && sent.from === num, `Telnyx payload from=${num}, got ` + (sent && sent.from));
  }

  // 5) frontend: Buyer label in composer + dial pickers, send passes from
  const html = fs.readFileSync(__dirname + '/conversations.html', 'utf8');
  ok((html.match(/n\.buyer \? ' · Buyer'/g) || []).length >= 2, 'Buyer label rendered in composer and dial pickers');
  ok(html.includes("action: 'send', phone: t.phone, body: body, market: t.market || state.market || 'carolina', from: from"),
    'sendCurrent passes picker from to server');

  console.log(`${pass}/${pass + fail} passed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.log('FAIL threw', e && e.stack || e); process.exit(1); });
