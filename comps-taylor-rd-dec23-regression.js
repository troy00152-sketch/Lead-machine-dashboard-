// Dec 23, 2026 11:51 PM ET — Troy: "No we are not deploy shit till
// I know this is fix and never going to happen." Taylor Rd
// Chocowinity panel: no numbers, listing not checked x2, busy hang.
// Pins: county identity (city+ZIP), county pool widening, listing
// fallback (Gemini depleted, exact LISTED gate), warning dedupe,
// 30s client timeout, exact INSUFFICIENT reason. Local only.
'use strict';
const fs = require('fs');
const gc = require('./netlify/functions/gemini-comps.js');
const t = gc._test;
let pass = 0, fail = 0;
const ok = (name, cond) => { console.log((cond ? 'PASS ' : 'FAIL ') + name); cond ? pass++ : fail++; };

(async () => {
// --- Taylor Rd identity: never nocounty again ---
const taylor = { address: '110 Taylor Rd, Chocowinity, NC 27817' };
const id = t.canonicalIdentity(taylor);
ok('Taylor Rd county=beaufort', id.county === 'beaufort');
ok('Taylor Rd base carries beaufort', id.base.endsWith('-beaufort'));
ok('Bath county=beaufort', t.canonicalIdentity({ address: '10 Main St, Bath, NC 27808' }).county === 'beaufort');
ok('Belhaven county=beaufort', t.canonicalIdentity({ address: '10 Main St, Belhaven, NC 27810' }).county === 'beaufort');
ok('ZIP fallback: unknown town 27817 -> beaufort',
  t.canonicalIdentity({ address: '10 Taylor Rd, Nowhere, NC 27817' }).county === 'beaufort');
ok('ZIP fallback does not invent county elsewhere',
  t.canonicalIdentity({ address: '10 Main St, Nowhere, NC 99999' }).county === 'nocounty');
const keys = t.subjectMarketKeys(taylor);
ok('Taylor pool keys zip+city+county', keys.includes('market:zip:27817') &&
  keys.includes('market:city:chocowinity-nc') && keys.includes('market:county:beaufort-nc'));

// --- County pool: Washington NC anchor prices Chocowinity (widened) ---
const storeData = new Map();
const mockStore = {
  get: async (k) => storeData.get(k) || null,
  setJSON: async (k, v) => { storeData.set(k, v); },
  list: async () => ({ blobs: [] }),
};
t.setCacheStore(() => mockStore);
const washAnchor = { address: '500 W Main St, Washington, NC 27889', amount: 150000,
  date: '2026-09-01', beds: 3, baths: 2, sqft: 1400, sold: true,
  soldStatus: 'recorded sale', source: 'Beaufort County assessor', sourceRef: 'PIN 9' };
await t.marketPoolWrite(null, [washAnchor]);
const countyPool = await t.marketPoolGet(null, taylor, 'county');
ok('county pool returns same-county other-town anchor', countyPool.length === 1);
const cityPool = await t.marketPoolGet(null, taylor, 'city');
ok('city pool does NOT leak other town', cityPool.length === 0);
const pittAnchor = { address: '500 W 5th St, Greenville, NC 27834', amount: 160000,
  date: '2026-09-01', beds: 3, baths: 2, sqft: 1400, sold: true,
  soldStatus: 'recorded sale', source: 'Pitt County assessor', sourceRef: 'PIN 10' };
await t.marketPoolWrite(null, [pittAnchor]);
const countyPool2 = await t.marketPoolGet(null, taylor, 'county');
ok('county pool excludes other county (Pitt)', countyPool2.length === 1 &&
  /Washington/.test(countyPool2[0].address));
t.setCacheStore(null);

// --- Listing: depleted state + exact gate unchanged ---
ok('402 prepayment = exhausted', t.geminiCreditState([{ httpStatus: 402, error: 'prepayment credits are depleted' }]) === 'exhausted');
ok('429 quota = exhausted', t.geminiCreditState([{ httpStatus: 429, error: 'quota' }]) === 'exhausted');
const listed = t.gateListing({ found: true, address: '110 Taylor Rd, Chocowinity, NC 27817',
  status: 'active', price: 199000, mls: '123', source: 'MLS' }, taylor.address, 'listing');
ok('exact LISTED gate still PASSes', listed.listed === true && listed.pass === true);
const lookalike = t.gateListing({ found: true, address: '112 Taylor Rd, Chocowinity, NC 27817',
  status: 'active', price: 199000, mls: '123', source: 'MLS' }, taylor.address, 'listing');
ok('lookalike never LISTED, never fake-clear', lookalike.listed === false &&
  /not verified clear/.test(lookalike.label));

// --- Client extraction: fallback, dedupe, timeout, trio/reason ---
const conv = fs.readFileSync(__dirname + '/conversations.html', 'utf8');
const idx = fs.readFileSync(__dirname + '/index.html', 'utf8');
const grab = (src, name) => {
  const i = src.indexOf('function ' + name + '(');
  if (i < 0) return '';
  let depth = 0, j = src.indexOf('{', i);
  for (let k = j; k < src.length; k++) {
    if (src[k] === '{') depth++;
    if (src[k] === '}' && --depth === 0) return src.slice(i, k + 1);
  }
  return '';
};
const esc = (x) => String(x == null ? '' : x).replace(/&/g, '&amp;').replace(/</g, '&lt;');
const PANEL_UNAPPROVED_HOLD = 'HOLD';
const panelUnapprovedHoldHtml = eval(grab(conv, 'panelUnapprovedHoldHtml') + ';panelUnapprovedHoldHtml');
const panelListingFallback = eval(grab(conv, 'panelListingFallback') + ';panelListingFallback');
const panelScreenTrioHtml = eval(grab(conv, 'panelScreenTrioHtml') + ';panelScreenTrioHtml');
const panelFetchJsonTimeout = eval(grab(conv, 'panelFetchJsonTimeout') + ';panelFetchJsonTimeout');

let fb = panelListingFallback({ listingChecked: true, listingStatus: 'not-listed',
  listingNote: 'Listing checked — not listed, no live listing found.' },
  'Listing not checked — Gemini credits depleted; hand-check before offering');
ok('exact not-checked failure beats feed not-listed (Dec24, no fake-clear)', fb.listed === false &&
  fb.status === 'not-checked' && /not checked/i.test(fb.label));
fb = panelListingFallback({ listingChecked: true, listingStatus: 'active',
  listingPrice: 199000, listingMls: '123' }, null);
ok('feed PASS fallback = LISTED', fb.listed === true && fb.pass === true && fb.price === 199000);
fb = panelListingFallback({ listingChecked: false },
  'Listing not checked — Gemini credits depleted; hand-check before offering');
ok('no feed = honest not-checked with cause', fb.status === 'not-checked' &&
  /credits depleted/.test(fb.label));

ok('dedupe: listingWarn0 suppressed when gemini leg renders',
  conv.includes('g.listingNote && !g.gemini && g.geminiListing === undefined'));
ok('30s timeout wired listing + canonical',
  (conv.match(/panelFetchJsonTimeout\('\/\.netlify\/functions\/gemini-comps'/g) || []).length === 2 &&
  conv.includes('}, 30000)') && conv.includes('timed out after 30s'));
ok('timeout never retries into second hang', conv.includes('if (e && e.panelTimeout) throw e;'));

// timeout helper actually aborts (fake fetch honoring signal)
global.fetch = (url, opts) => new Promise((_, rej) => {
  opts.signal.addEventListener('abort', () => { const e = new Error('aborted'); e.name = 'AbortError'; rej(e); });
});
let timedOut = false;
try { await panelFetchJsonTimeout('/x', {}, 30); } catch (e) { timedOut = !!e.panelTimeout; }
ok('timeout helper aborts + tags panelTimeout', timedOut);
global.fetch = async () => ({ json: async () => ({ status: 'ok' }) });
ok('timeout helper passes fast response', (await panelFetchJsonTimeout('/x', {}, 30000)).status === 'ok');

// --- 8 houses, 4 markets + rural: trio or exact reason, never blank ---
const houses = [
  '5153 Plainfield Ave, Indianapolis, IN 46241',
  '3638 Hillside Ave, Indianapolis, IN 46218',
  '1309 1st Ct W, Birmingham, AL 35208',
  '825 18th Pl SW, Birmingham, AL 35211',
  '2224 W 44th St, Jacksonville, FL 32209',
  '2857 Ripley Ave, Jacksonville, FL 32207',
  '110 Taylor Rd, Chocowinity, NC 27817',
  '118 Big Hill Rd, Aurora, NC 27806',
];
for (const addr of houses) {
  const hid = t.canonicalIdentity({ address: addr });
  ok(addr + ' county resolved (' + hid.county + ')', hid.county !== 'nocounty');
  // Screen trio from one anchor
  const trio = panelScreenTrioHtml({}, { arv: 150000, mao: 84000, lao: 58800, repairs: 30000,
    best3: [{ address: '1 Comp St', amount: 150000 }] });
  ok(addr + ' screen trio renders NOT APPROVED', /Screen ARV \(NOT APPROVED\)/.test(trio));
  // Zero evidence: exact reason, no trio, no blank
  const zero = panelScreenTrioHtml({}, { arv: 0, best3: [],
    insufficientReason: 'INSUFFICIENT — 0 qualified sold anchors in owned evidence; no county appraised record matched this address; Gemini credits depleted (live search unavailable); paid comp feed disconnected (Troy, Dec 20).' });
  ok(addr + ' zero-evidence exact INSUFFICIENT reason',
    /data-insufficient-reason/.test(zero) && /0 qualified/.test(zero) && !/Screen ARV/.test(zero));
}
// Rural appraised fallback trio
const rural = panelScreenTrioHtml({}, { arv: 120000, mao: 63000, lao: 44100, repairs: 30000,
  best3: [], ownedFallback: 'county appraised value' });
ok('rural appraised fallback trio renders', /county appraised fallback, 0 anchors/.test(rural));
// Listed/quarantine still hold, no trio
ok('listed holds trio', !/Screen ARV/.test(panelScreenTrioHtml(
  { geminiListing: { listed: true, status: 'active' } },
  { arv: 150000, mao: 1, lao: 1, best3: [{ address: 'x', amount: 1 }] })));
ok('quarantine holds trio', !/Screen ARV/.test(panelScreenTrioHtml({},
  { arv: 150000, mao: 1, lao: 1, quarantineHold: true, best3: [{ address: 'x', amount: 1 }] })));
ok('index exact reason wired', idx.includes('data-insufficient-reason') &&
  idx.includes('d.insufficientReason'));
ok('server insufficientReason wired', fs.readFileSync(__dirname + '/netlify/functions/gemini-comps.js', 'utf8')
  .includes('payload.insufficientReason'));

// --- Grok listing fallback (Dec 24 Troy: why triangle if Grok carrying) ---
const grokFetch = (payload) => async () => ({ ok: true, json: async () => payload });
let g = await t.tryListingGrok(taylor.address, Date.now() + 20000, grokFetch({
  output: [{ type: 'web_search_call' }, { content: [{ text: '{"found":false,"address":"","status":"unknown","price":null,"mls":"","source":"","sourceUrl":""}',
    annotations: [{ url: 'https://example.com/search' }] }] }] }));
ok('Grok searched not-found resolves listing', !!g.listing && g.listing.found === false);
ok('Grok checked label, no triangle wording', /checked by Grok/.test(t.grokListingLabel(
  t.gateListing(g.listing, taylor.address, 'listing'), g.model).label));
g = await t.tryListingGrok(taylor.address, Date.now() + 20000, grokFetch({
  output_text: '{"found":false,"address":"","status":"unknown","price":null,"mls":"","source":"","sourceUrl":""}' }));
ok('Grok no citations = unproven, never fake-clear', g.listing === null);
g = await t.tryListingGrok('1110 Busac Ave, Jacksonville, FL 32205', Date.now() + 20000, grokFetch({
  output: [{ type: 'web_search_call' }, { content: [{ text: '{"found":true,"address":"1110 Busac Ave, Jacksonville, FL 32205","status":"active","price":225000,"mls":"A4692050","source":"MLS","sourceUrl":"https://example.com/listing"}',
    annotations: [{ url: 'https://example.com/listing' }] }] }] }));
ok('Grok exact LISTED gate PASS', t.gateListing(g.listing, '1110 Busac Ave, Jacksonville, FL 32205', 'listing').listed === true);
ok('listing mode wires Grok fallback', fs.readFileSync(__dirname + '/netlify/functions/gemini-comps.js', 'utf8')
  .includes('tryListingGrok(subject.address'));


// --- Dec24 clean: Plainfield vacant-substring flip + 2224 canonical ---
const ev2=require('./netlify/functions/cc-county-evidence.js');
const fin=ev2.finalizeAnchors([{address:'4875 Plainfield Avenue, Indianapolis, IN 46241',amount:118000,date:'2025-12-09',beds:3,baths:0.5,sqft:2190,propertyType:'RES ONE FAMILY PLATTED LOT-510',sold:true,soldStatus:'recorded sale',source:'Indiana DLGF Gateway Sales Disclosure (official SDF)',sourceRef:'SDF x parcel y',apn:'y'}],'5153 Plainfield Ave, Indianapolis, IN 46241',Date.now(),{beds:3,sqft:816,propertyType:'RES ONE FAMILY PLATTED LOT-510'});
ok('Marion 510 house not vacant, verified stands', fin[0].verified===true);
ok('propertyClassOf 510 = sfr', t.propertyClassOf({propertyType:'RES ONE FAMILY PLATTED LOT-510',beds:3,sqft:816})==='sfr');
const seed=t.seedHeadline({address:'2224 W 44th St, Jacksonville, FL 32209'});
const locked=t.applyHeadlineLock({address:'2224 W 44th St, Jacksonville, FL 32209',beds:2,baths:1,sqft:876},{arv:151500,best3:[{address:'2204 W 44TH ST',amount:151500,date:'2022-01-06'}],thin:true,doNotStamp:true},seed);
ok('2224 canonical $110,900 wins, direct labeled fresh', locked.arv===110900 && locked.freshArv===151500 && /headline lock/.test(locked.basis));
ok('Grok request shape pinned', (()=>{const src=fs.readFileSync(__dirname+'/netlify/functions/gemini-comps.js','utf8');return src.includes("https://api.x.ai/v1/responses")&&src.includes("tools: [{ type: 'web_search' }]")&&src.includes('grok-4.20-0309-non-reasoning')&&src.includes('max_output_tokens');})());

console.log(`\ncomps-taylor-rd-dec23: ${pass} pass / ${fail} fail`);
process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
