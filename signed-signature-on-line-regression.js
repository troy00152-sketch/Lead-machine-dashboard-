// Regression: signature baseline sits ON the rule, zero gap
// (Troy, Dec 11, 2026 1:47 PM ET — Paula script floating above
// the line on the Command Center paper; Brenda/Kamal crossed).
'use strict';
const fs = require('fs');
const path = require('path');
const style = require('./assets/contract-style.js');
const pdf = require('./netlify/functions/contract-pdf.js');
let pass = 0, fail = 0;
function check(name, ok) { console.log((ok ? 'PASS' : 'FAIL') + ' ' + name); ok ? pass++ : fail++; }

// Screen: image signatures are marked for ink-trim + baseline sink.
const html = style.renderSigned(
  'SIGNATURES & EXECUTION:\nBUYER: FITNESS LEAD MACHINE LLC (or assigns)\nSignature: ______________________________   Date: ______________',
  [{ role: 'buyer', name: 'Paula Thomas', status: 'signed', signedDate: '2026-12-11',
     signatureDataUrl: 'data:image/png;base64,iVBORw0KGgo=' }]);
check('screen img carries cc-sig-img fit hook', html.includes('class="cc-sig-img"'));
check('screen span has zero bottom padding (no gap under ink)', html.includes('padding:0 6px 0'));
check('fitSignatures exported', typeof style.fitSignatures === 'function');
const src = fs.readFileSync(path.join(__dirname, 'assets/contract-style.js'), 'utf8');
check('fit trims to ink bbox', src.includes('x1 - x0 + 1') && src.includes('drawImage(cv, x0, y0'));
check('fit sinks by below-baseline amount (negative margin)', /marginBottom = \(-\(\(ih - 1 - base\) \* scale\) - 1\)/.test(src));
check('fit auto-runs on every surface (MutationObserver)', src.includes('MutationObserver') && src.includes('fitSignatures(document)'));
check('typed fallback sits on rule (padding-bottom 0)', src.includes('padding:0 10px 0;margin-bottom:-2px'));

// PDF: placement math — baseline row on rule, descenders below.
function fakeImg(w, h, ink) {
  const rgb = Buffer.alloc(w * h * 3, 255);
  ink.forEach(([x, y]) => { const i = (y * w + x) * 3; rgb[i] = rgb[i+1] = rgb[i+2] = 0; });
  return { w, h, rgb };
}
// Script shape: dense letter body rows 40-58, sparse descenders 59-70.
const ink = [];
for (let y = 40; y <= 58; y++) for (let x = 10; x < 200; x += 2) ink.push([x, y]);
for (let y = 59; y <= 70; y++) ink.push([20, y], [120, y]);
const img = fakeImg(220, 73, ink);
const pl = pdf.signaturePlacement(img);
check('PDF baseline detected at letter-body bottom', pl.baselineRow >= 56 && pl.baselineRow <= 60);
check('PDF descenders cross below rule (belowRule > 0)', pl.belowRule > 1);
check('PDF sink capped (not buried)', pl.belowRule <= pl.h * 0.2 + 1);
const pdfSrc = fs.readFileSync(path.join(__dirname, 'netlify/functions/contract-pdf.js'), 'utf8');
check('PDF image placed baseline-minus-belowRule', pdfSrc.includes('(baseline - pl.belowRule)'));
check('PDF typed fallback baseline exactly on rule', pdfSrc.includes("baseline.toFixed(1) +\n          ' Td ' + pdfString(typed)"));

const contracts=fs.readFileSync(path.join(__dirname,'contracts.html'),'utf8');
const sign=fs.readFileSync(path.join(__dirname,'sign.html'),'utf8');
check('contracts signing-fields img fitted on rule', contracts.includes('border-bottom:1px solid #111;padding:0 6px 0;background:#fff"><img class="cc-sig-img"'));
check('sign signed-seller box trimmed', sign.includes('sigimg cc-sig-img" data-cc-sig="box"'));
check('no unfitted signatureDataUrl img', !/<img(?![^>]*cc-sig-img)[^>]*signatureDataUrl/.test(contracts+sign));
console.log(pass + '/' + (pass + fail) + ' passed');
process.exit(fail ? 1 : 0);
