'use strict';
/* Dec 12, 2026 Troy: Amber = Ashley smooth. One question at a time.
   Edison Banks bundled condition+3 times = WRONG. Carolyn blind
   too-far-apart = WRONG (neutral walkaway kept). */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const g = require('./bot/src/guards');
let n=0; const t=(name,fn)=>{fn();n++;console.log('ok -',name);};
const out=b=>({direction:'outbound',body:b}), inn=b=>({direction:'inbound',body:b});

// Edison exact shape: no engagement yet -> no times allowed
const edison=[out("Hi EDISON, Alex. I came across your place. Reply OUT to opt out."),
 inn('What about it'),
 out("I'm with Direct Property Buyers — we work directly with owners to see if they'd ever consider moving on from their place. Is selling something you'd even think about?")];
t('Edison price ask detected',()=>assert.equal(g.isPriceAsk('How much do you want it for?'),true));
t('Edison not engaged -> qualify only, no times',()=>{
  assert.equal(g.sellerEngagedQualify([...edison,inn('How much do you want it for?')],'How much do you want it for?'),false);
  assert.equal(g.sellerAsksCall('How much do you want it for?'),false);});
// Engaged: condition answered, then price ask -> times allowed
t('condition answer = engaged',()=>{
  const h=[out("What's the shape of the place — any big repairs needed?"),inn('Roof is old, kitchen needs work'),inn("what's your offer")];
  assert.equal(g.sellerEngagedQualify(h,"what's your offer"),true);});
t('motivation answer = engaged',()=>{
  const h=[out("What's got you thinking about selling?"),inn('Inherited it, tenants moved out'),inn('how much would you pay')];
  assert.equal(g.sellerEngagedQualify(h,'how much would you pay'),true);});
t('seller asks call = times allowed',()=>assert.equal(g.sellerAsksCall('you can call me'),true));
t('current price ask alone never engagement',()=>{
  assert.equal(g.sellerEngagedQualify([inn('how much would you pay')],'how much would you pay'),false);});
// Carolyn: firm, neutral walkaway in handler, too-far only with ballpark
t('Carolyn firm detected',()=>assert.equal(g.isFirmPriceBurst(['Really? Ok it\'s 90k','Place is in good shape,90k is what I want for it,contact me only if you have the money, thanks']),true));
t('handler neutral walkaway gated on ballpark',()=>{
  const h=fs.readFileSync('./bot/src/handler.js','utf8');
  assert.match(h,/bpFirm\s*\n?\s*\? "Totally understand — sounds like we're just too far apart/);
  assert.match(h,/: "Totally understand — appreciate you letting me know\./);});
// No bundled qualify+times in deterministic branches
t('no qualify+times bundle in handler',()=>{
  const h=fs.readFileSync('./bot/src/handler.js','utf8');
  assert.doesNotMatch(h,/\$\{ack\} \$\{qualify\} \$\{offerQ\}/);
  assert.match(h,/sellerEngagedQualify\(history, inboundText\)/);});
t('prompt one-question rule',()=>{
  const p=fs.readFileSync('./bot/src/prompt.js','utf8');
  assert.match(p,/ASHLEY SMOOTH FLOW/);
  assert.doesNotMatch(p,/qualify condition and situation in one short line and offer the open times/);});
// Benign booking untouched: seller-pick guard still exported/present
t('seller-pick booking guard intact',()=>{
  const b=fs.readFileSync('./bot/src/booking.js','utf8');
  assert.match(b,/sellerChoseSlot/);});
console.log(`${n}/${n} passed`);
