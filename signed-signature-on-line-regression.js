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


// Signing-fields list fit (Troy, Dec 11, 2026 2:08 PM ET live
// verify): Paula script very large, bottoms clipped by the white
// box, right edge cut at phone width ("Paula Thom"); Brenda/Kamal
// bottom-clipped too. Cause: the PAPER fit (280px fixed width +
// negative-margin baseline sink) inside a table cell. The list is
// a boxed thumbnail: field mode, no sink, responsive box.
const contracts = fs.readFileSync(path.join(__dirname, 'contracts.html'), 'utf8');
check('field img marked data-cc-sig=field', contracts.includes('class="cc-sig-img" data-cc-sig="field"'));
check('field box is block, capped, padded, overflow visible',
  contracts.includes('display:block;box-sizing:border-box;max-width:260px;margin-top:6px;padding:8px 10px;background:#fff') &&
  contracts.includes('overflow:visible'));
check('field img pre-fit responsive (no overflow flash)',
  contracts.includes('style="display:block;width:auto;height:auto;max-width:100%;max-height:46px;object-fit:contain"'));
check('signing table fixed layout (cell cannot be pushed wide)',
  contracts.includes('Signing fields</div><table class="kv" style="table-layout:fixed">'));
check('no paper sink markup left on field img',
  !/border-bottom:1px solid #111;padding:0 6px 0;background:#fff"><img class="cc-sig-img"/.test(contracts));
const fieldBranch = src.slice(src.indexOf("img.dataset.ccSig === 'field'"), src.indexOf("img.style.maxWidth = '280px'"));
check('field fit: max-width 100%, height auto, height cap',
  fieldBranch.includes("img.style.maxWidth = '100%'") && fieldBranch.includes("img.style.height = 'auto'") &&
  fieldBranch.includes("img.style.maxHeight = '46px'"));
check('field fit: zero margin and returns before paper sink',
  fieldBranch.includes("img.style.margin = '0'") && !fieldBranch.includes('marginBottom') &&
  src.indexOf("img.style.margin = '0'") < src.indexOf('img.style.marginBottom'));
// Fit math, caps read from the shipped source: wide script, tall
// scrawl, and small signature all land fully inside 238x46 (the
// 260px box minus padding/border), and max-width:100% shrinks
// further in a ~390px phone cell instead of clipping.
const caps = src.match(/field \? Math\.min\((\d+) \/ ih, (\d+) \/ iw\)/);
check('field caps present in source', !!caps);
[[700, 90], [760, 220], [200, 180], [120, 40], [500, 60]].forEach(([iw, ih]) => {
  const sc = Math.min(+caps[1] / ih, +caps[2] / iw);
  check('field ink ' + iw + 'x' + ih + ' fits box (' + (iw * sc).toFixed(0) + 'x' + (ih * sc).toFixed(0) + ')',
    iw * sc <= 238.01 && ih * sc <= 46.01);
});
check('paper fit untouched (52/280 + sink)', src.includes('Math.min(52 / ih, 280 / iw)') &&
  /marginBottom = \(-\(\(ih - 1 - base\) \* scale\) - 1\)/.test(src));

console.log(pass + '/' + (pass + fail) + ' passed');
process.exit(fail ? 1 : 0);
