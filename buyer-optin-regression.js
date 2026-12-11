// buyer-optin-regression.js — run: node buyer-optin-regression.js
'use strict';
const fs = require('fs'), path = require('path');
const fn = require('./netlify/functions/cc-buyer-optin.js');
const T = fn._test;
let pass = 0, fail = 0;
function ok(name, cond) { cond ? pass++ : (fail++, console.log('FAIL', name)); }

const html = fs.readFileSync(path.join(__dirname, 'buyers.html'), 'utf8');
const src = fs.readFileSync(path.join(__dirname, 'netlify/functions/cc-buyer-optin.js'), 'utf8');

// Page: unchecked by default, optional, exact disclosure, links, no home address
const box = html.match(/<input type="checkbox" id="smsConsent"[^>]*>/);
ok('consent box exists', !!box);
ok('unchecked by default', box && !/checked/.test(box[0]));
ok('not required attr', box && !/required/.test(box[0]));
for (const s of ['up to 8 messages per month','Message and data rates may apply',
  'Reply STOP to end, HELP for help','Consent is not required to buy any property',
  '/privacy-policy','/terms-of-service','investor deal alerts from Direct Property Buyers'])
  ok('page disclosure: ' + s.slice(0, 32), html.includes(s));
ok('no home address page', !/Burgundy|208 Burgundy/.test(html));
ok('no home address fn', !/Burgundy/.test(src));
ok('approved address present page', html.includes('5113 Town Pl, Middletown, CT 06457'));
ok('no 557 Prospect page', !/557 Prospect/.test(html));
ok('no 557 Prospect fn', !/557 Prospect/.test(src));
ok('no Glastonbury brand-record address page', !/2389 Main/.test(html));
ok('contact email still marked unproven', html.includes('[CONTACT EMAIL — CONFIG]'));
ok('Paula managing member line exact', html.includes('Owned and operated by Paula Thomas, Managing Member of Fitness Lead Machine LLC'));
ok('Troy not owner page', !/owned (and operated )?by Troy|Troy[^<]{0,40}(Managing Member|owner)/i.test(html));
ok('Troy not owner fn', !/owned (and operated )?by Troy|Troy[^\n]{0,40}(Managing Member|owner)/i.test(src));
ok('no sends in endpoint', !/sendSms|telnyx-lib|fetch\(/.test(src));
for (const m of T.MARKETS) ok('market on page ' + m, html.includes('value="' + m + '"'));

// Phone normalization
ok('e164', T.normalizePhone('(904) 555-0123').e164 === '+19045550123');
ok('11-digit', T.normalizePhone('19045550123').digits10 === '9045550123');
ok('short rejected', T.normalizePhone('5550123') === null);
ok('bad area rejected', T.normalizePhone('1045550123') === null);

const meta = { now: '2026-12-11T20:30:00.000Z', source: 'web-form:/buyers',
  ip: '203.0.113.9', userAgent: 'test' };
const base = { firstName: 'Yong', lastName: 'Li', company: 'Example LLC',
  mobile: '9045550123', email: '', markets: ['jacksonville', 'bogus'],
  priceRange: 'Under $50,000', propertyType: 'Single family', condition: 'Full rehab / distressed' };

// No consent = no SMS consent record, not textable
let v = T.validateSubmission({ ...base, smsConsent: false });
ok('unchecked is valid submission', v.errors.length === 0);
ok('bogus market dropped', v.markets.join() === 'jacksonville');
let rec = T.buildRecord(null, base, v, meta);
ok('no consent record', rec.consent === null);
ok('not textable no consent', T.isTextable(rec, 'jacksonville').reason === 'no_sms_consent');
ok('truthy string is not consent',
  T.validateSubmission({ ...base, smsConsent: 'true' }).consented === false);

// Checked = exact consent record
v = T.validateSubmission({ ...base, smsConsent: true });
rec = T.buildRecord(rec, base, v, meta);
ok('consent sms true', rec.consent.sms === true);
ok('timestamp', rec.consent.timestamp === meta.now);
ok('source', rec.consent.source === 'web-form:/buyers');
ok('ip logged', rec.consent.ip === '203.0.113.9');
ok('disclosure version', rec.consent.disclosureVersion === 'buyer-optin-v1-2026-12-11');
ok('disclosure exact', rec.consent.disclosureText === T.DISCLOSURE_TEXT &&
  T.DISCLOSURE_TEXT.includes('up to 8 messages per month'));
ok('mobile in record', rec.consent.mobile === '+19045550123');
ok('textable own market', T.isTextable(rec, 'jacksonville').ok === true);
ok('blocked other market', T.isTextable(rec, 'birmingham').reason === 'market_not_selected');

// Unchecked resubmit never downgrades; STOP does, across all buyer numbers
let v2 = T.validateSubmission({ ...base, smsConsent: false });
ok('consent kept on unchecked resubmit',
  T.buildRecord(rec, base, v2, meta).consent.sms === true);
let stopped = T.applyStop(rec, 'stop', '+19045611969', '2026-12-12T00:00:00Z');
ok('STOP suppresses', T.isTextable(stopped, 'jacksonville').reason === 'stopped');
ok('STOP scope all numbers', stopped.suppression.scope === 'all-buyer-numbers');
for (const kw of T.STOP_KEYWORDS)
  ok('keyword ' + kw, T.applyStop(rec, kw, '+12058809829', meta.now).suppression.stopped === true);
ok('non-stop word ignored', !T.applyStop(rec, 'INTERESTED', null, meta.now).suppression);
ok('fresh checked opt-in rejoins',
  T.isTextable(T.buildRecord(stopped, base, v, meta), 'jacksonville').ok === true);

// Blast gate fails closed
const g = T.gateBlast([rec, stopped, null, { phone: '+19045559999', consent: null }], 'jacksonville');
ok('gate allows only opted-in', g.allowed.length === 1 && g.blocked.length === 3);
ok('unknown buyer blocked', T.isTextable(null).ok === false);

// All markets, one campaign (Troy Dec 11 ~3:28 PM ET)
ok('seven market choices', T.MARKETS.length === 7);
for (const m of ['jacksonville','birmingham','indianapolis','greenville-nc','kansas-city','cleveland','other'])
  ok('endpoint accepts ' + m, T.validateSubmission({ ...base, markets: [m] }).markets.join() === m);
ok('page names Kansas City', html.includes('Kansas City'));
ok('page names Cleveland OH', html.includes('Cleveland OH') || html.includes('Cleveland, OH'));
ok('page expansion line', html.includes('additional U.S. markets as we expand'));
let kcV = T.validateSubmission({ ...base, markets: ['kansas-city'], smsConsent: true });
let kc = T.buildRecord(null, { ...base, markets: ['kansas-city'] }, kcV, meta);
ok('textable Kansas City selected', T.isTextable(kc, 'kansas-city').ok === true);
ok('KC buyer blocked Cleveland', T.isTextable(kc, 'cleveland').reason === 'market_not_selected');
let cleV = T.validateSubmission({ ...base, markets: ['cleveland'], smsConsent: true });
let cle = T.buildRecord(null, { ...base, markets: ['cleveland'] }, cleV, meta);
ok('textable Cleveland selected', T.isTextable(cle, 'cleveland').ok === true);
let noneV = T.validateSubmission({ ...base, markets: [], smsConsent: true });
let none = T.buildRecord(null, { ...base, markets: [] }, noneV, meta);
ok('no market selected = no market texts', T.isTextable(none, 'jacksonville').reason === 'market_not_selected');
let othV = T.validateSubmission({ ...base, markets: ['other'], smsConsent: true });
let oth = T.buildRecord(null, { ...base, markets: ['other'] }, othV, meta);
ok('other hears KC and Cleveland', T.isTextable(oth, 'kansas-city').ok && T.isTextable(oth, 'cleveland').ok);
ok('consent text unchanged 8/mo', T.DISCLOSURE_TEXT === 'Yes, text me investor deal alerts from Direct Property Buyers at the mobile number above, up to 8 messages per month. Message and data rates may apply. Reply STOP to end, HELP for help. Consent is not required to buy any property. See our Privacy Policy and Terms.');

// Validation
ok('name required', T.validateSubmission({ mobile: '9045550123' }).errors.includes('name_required'));
ok('mobile required', T.validateSubmission({ firstName: 'A' }).errors.includes('valid_mobile_required'));
ok('bad email', T.validateSubmission({ ...base, email: 'nope' }).errors.includes('email_invalid'));

// Handler end-to-end with in-memory store
(async () => {
  const mem = new Map();
  T.setStores({ consent: { get: async (k) => mem.get(k) || null,
    set: async (k, val) => mem.set(k, JSON.parse(val)) } });
  const post = (body) => fn.handler({ httpMethod: 'POST', headers: {},
    body: JSON.stringify(body) });
  let r = await post({ ...base, smsConsent: false });
  ok('handler no-consent 200 not opted in',
    r.statusCode === 200 && JSON.parse(r.body).smsOptedIn === false);
  ok('store has no consent', mem.get('9045550123').consent === null);
  r = await post({ ...base, smsConsent: true });
  ok('handler consent 200 opted in', JSON.parse(r.body).smsOptedIn === true);
  ok('store consent logged', mem.get('9045550123').consent.disclosureVersion === T.DISCLOSURE_VERSION);
  ok('GET refused', (await fn.handler({ httpMethod: 'GET' })).statusCode === 405);
  ok('bad mobile 400', (await post({ firstName: 'A', mobile: '123' })).statusCode === 400);
  const before = mem.size;
  await post({ ...base, mobile: '9045550777', website: 'spam', smsConsent: true });
  ok('honeypot stores nothing', mem.size === before);
  console.log(`\nbuyer-optin: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
