// signed-copy-regression.js — Troy, Dec 11, 2026: Brenda Onfroy and
// Kamal Malik signed 2224 W 44th St and the signed copy came back a
// plain .txt with BLANK signature lines, the Command Center preview
// blank too, and the header said Dec 10 for a Dec 11 signing.
// Run: node signed-copy-regression.js   (fixture only — nobody is
// messaged, nothing is signed, no live record is touched)
'use strict';
const fs = require('fs');
const zlib = require('zlib');
const style = require('./assets/contract-style.js');
const { contractPdf, decodePng } = require('./netlify/functions/contract-pdf.js');

let pass = 0, fail = 0;
function t(name, cond, extra) {
  if (cond) pass++;
  else { fail++; console.error('FAIL:', name, extra || ''); }
}

// A real drawn-signature-shaped PNG (RGBA, transparent, ink strokes),
// the way sign.html's canvas stores it.
function crc32(buf) {
  let c, table = crc32.table;
  if (!table) { table = crc32.table = []; for (let n = 0; n < 256; n++) { c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; table[n] = c; } }
  let crc = 0xffffffff;
  for (const b of buf) crc = table[(crc ^ b) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
function signaturePng(seed) {
  const w = 760, h = 220, raw = Buffer.alloc((w * 4 + 1) * h);
  for (let x = 40; x < 720; x++) {
    const y = Math.round(120 + Math.sin((x + seed) / 38) * 55 + Math.sin((x + seed) / 9) * 12);
    for (let dy = -2; dy <= 2; dy++) {
      const at = (y + dy) * (w * 4 + 1) + 1 + x * 4;
      raw[at] = 17; raw[at + 1] = 24; raw[at + 2] = 60; raw[at + 3] = 255;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
  return 'data:image/png;base64,' + png.toString('base64');
}

const FLORIDA = [
  'AGREEMENT TO PURCHASE REAL ESTATE',
  '',
  '1. PROPERTY. Seller agrees to sell and Buyer agrees to buy the real property at 2224 W 44th St, Jacksonville, FL 32209, parcel 086329-0000 (18-26 39-1S-26E ROYAL TERRACE ADDN 2 LOT 4 BLK 3), for $40,000 with $100 earnest money, closing on or before 30 days after the Effective Date through a licensed title company/closing attorney of Buyer\'s choice.',
  '',
  '2. SIGNATURES & EXECUTION. The parties sign below.',
  '',
  'Seller 1: Brenda Onfroy',
  'Signature: ______________________________ Date: ______________',
  '',
  'Seller 2: Kamal Malik',
  'Signature: ______________________________ Date: ______________',
  '',
  'BUYER: FITNESS LEAD MACHINE LLC (or assigns)',
  'Signature: ______________________________ Date: ______________',
  'Paula Thomas, Authorized Representative',
].join('\n');
const signer = (role, label, name, over) => Object.assign(
  { role, label, name, status: 'pending', typedName: '', signatureDataUrl: '', signedDate: '', signedAt: '' }, over || {});
const brenda = signer('seller1', 'Seller 1', 'Brenda Onfroy', { status: 'signed', typedName: 'Brenda Onfroy',
  signatureDataUrl: signaturePng(11), signedDate: '2026-12-11', signedAt: '2026-12-11T17:36:36.000Z' });
const kamal = signer('seller2', 'Seller 2', 'Kamal Malik', { status: 'signed', typedName: 'Kamal Malik',
  signatureDataUrl: signaturePng(97), signedDate: '2026-12-11', signedAt: '2026-12-11T17:38:46.000Z' });
const paulaReserved = signer('buyer', 'Buyer', 'Paula Thomas', { status: 'reserved' });
const doc = { id: 'ccsign-fixture-brenda', kind: 'purchase', templateName: 'AGREEMENT TO PURCHASE REAL ESTATE FLORIDA',
  propertyAddress: '2224 W 44th St, Jacksonville, FL 32209', contractText: FLORIDA,
  signers: [brenda, kamal, paulaReserved] };

// --- the date bug: Dec 11 is Dec 11 in every timezone ---
t('signer-entered date never shifts a day', style.formatSignedDate('2026-12-11') === 'December 11, 2026');
t('new year date holds', style.formatSignedDate('2027-01-01') === 'January 1, 2027');

// --- Brenda-shaped: 2 sellers signed, Buyer reserved ---
const html = style.renderSigned(FLORIDA, doc.signers);
t('Brenda drawn signature on the paper', html.includes(brenda.signatureDataUrl));
t('Kamal drawn signature on the paper', html.includes(kamal.signatureDataUrl));
const lines = html.split('\n');
const sigLine = (img) => lines.find((l) => l.includes(img)) || '';
t('Brenda signature sits ON her signature line with her date',
  /Signature:/.test(sigLine(brenda.signatureDataUrl)) && sigLine(brenda.signatureDataUrl).includes('December 11, 2026'));
t('Kamal signature sits ON his signature line with his date',
  /Signature:/.test(sigLine(kamal.signatureDataUrl)) && sigLine(kamal.signatureDataUrl).includes('December 11, 2026'));
t('signatures are not swapped', html.indexOf(brenda.signatureDataUrl) < html.indexOf(kamal.signatureDataUrl));
const buyerLine = lines[lines.findIndex((l) => l.includes('BUYER:')) + 1] || '';
t('Paula reserved Buyer line stays blank', /_{6,}/.test(buyerLine) && !buyerLine.includes('<img'), buyerLine);
t('legal wording verbatim', html.includes('086329-0000') && html.includes('licensed title company'));
t('no $749 on seller paper', !html.includes('749'));
t('audit record names all three truthfully', (() => {
  const r = style.signatureRecordLines(doc).join('\n');
  return r.includes('Brenda Onfroy — signed December 11, 2026') &&
    r.includes('Kamal Malik — signed December 11, 2026') &&
    r.includes('Paula Thomas — reserved — not yet signed');
})());

// --- fully signed / unsigned / typed fallback ---
const paulaSigned = signer('buyer', 'Buyer', 'Paula Thomas', { status: 'signed', typedName: 'Paula Thomas',
  signatureDataUrl: signaturePng(41), signedDate: '2026-12-12', signedAt: '2026-12-12T15:00:00.000Z' });
const full = style.renderSigned(FLORIDA, [brenda, kamal, paulaSigned]);
t('fully signed: Paula on the Buyer line with her own date',
  full.split('\n').some((l) => l.includes(paulaSigned.signatureDataUrl) && l.includes('December 12, 2026')));
t('fully signed: no blank signature line left', !/Signature:\s*(?:<\/strong>)?\s*_{6,}/.test(full));
const unsigned = style.renderSigned(FLORIDA, [signer('seller1', 'Seller 1', 'Brenda Onfroy'),
  signer('seller2', 'Seller 2', 'Kamal Malik'), paulaReserved]);
t('unsigned contract is untouched blank paper', unsigned === style.render(FLORIDA));
const typedOnly = Object.assign({}, brenda, { signatureDataUrl: '' });
t('missing drawn image renders the typed signature, never blank',
  style.renderSigned(FLORIDA, [typedOnly, kamal, paulaReserved]).includes('cursive'));

// --- every template shape places its own signer ---
function placed(name, text, signers, roleImg) {
  const out = style.renderSigned(text, signers);
  t(name, out.includes(roleImg), out.slice(0, 200));
  return out;
}
placed('Alabama purchase: seller By/Signature + separate Date',
  ['IN WITNESS WHEREOF, the parties sign.', '', 'BUYER: Fitness Lead Machine LLC', 'By: ______________________________',
   'Paula Thomas, Authorized Representative', 'Date: ______________', '',
   'SELLER 1:', 'Signature: ______________________________', 'Printed Name: Brenda Onfroy', 'Date: ______________'].join('\n'),
  [brenda, paulaReserved], brenda.signatureDataUrl);
const alInitials = style.renderSigned(
  ['Seller Initials: ________ Date: ______________', '', 'IN WITNESS WHEREOF', 'SELLER 1:',
   'Signature: ______________________________', 'Date: ______________'].join('\n'), [brenda]);
t('Alabama initials line never faked', alInitials.split('\n')[0].includes('________') && !alInitials.split('\n')[0].includes('<img'));
placed('Alabama assignment: assignee is the signing party',
  ['ASSIGNOR: Fitness Lead Machine LLC', 'By: ______________________________', 'Date: ______________', '',
   'ASSIGNEE: End Buyer LLC', 'By: ______________________________', 'Date: ______________'].join('\n'),
  [brenda, paulaReserved], brenda.signatureDataUrl);
placed('Ohio disclosure: Seller Signature block',
  ['Seller Signature:', 'Signature: ______________________________ Date: ______________', '',
   'Buyer Authorized Signature: Fitness Lead Machine LLC', 'Signature: ______________________________ Date: ______________'].join('\n'),
  [brenda, paulaReserved], brenda.signatureDataUrl);
placed('Alabama notice: seller acknowledgment',
  ['ACKNOWLEDGMENT OF RECEIPT BY SELLER', 'Received on: ______________', 'Seller Signature: ______________________________'].join('\n'),
  [brenda], brenda.signatureDataUrl);
placed('plain SELLER/BUYER addendum',
  ['SELLER:', 'Signature: ______________________________ Date: ______________', '',
   'BUYER:', 'Signature: ______________________________ Date: ______________'].join('\n'),
  [brenda, paulaReserved], brenda.signatureDataUrl);

// --- the PDF Troy and the title company actually get ---
const pdf = contractPdf(doc);
t('PDF is a real PDF', pdf.slice(0, 5).toString() === '%PDF-' && pdf.includes(Buffer.from('%%EOF')));
t('PDF embeds both drawn signatures as images',
  (pdf.toString('latin1').match(/\/Subtype \/Image/g) || []).length === 2);
function pdfText(buf) {
  const out = []; const s = buf.toString('latin1');
  let at = 0;
  while (true) {
    const a = s.indexOf('stream\n', at); if (a < 0) break;
    const b = s.indexOf('\nendstream', a); if (b < 0) break;
    try { out.push(zlib.inflateSync(buf.slice(a + 7, b)).toString('latin1')); } catch (e) { /* image */ }
    at = b + 10;
  }
  return out.join('\n');
}
const drawn = pdfText(pdf);
t('PDF draws Brenda signature on the paper', drawn.includes('/Sig_seller1 Do'));
t('PDF draws Kamal signature on the paper', drawn.includes('/Sig_seller2 Do'));
t('PDF does not draw a Buyer signature nobody made', !drawn.includes('/Sig_buyer'));
t('PDF shows the entered date Dec 11, not Dec 10',
  drawn.includes('December 11, 2026') && !drawn.includes('December 10, 2026'));
t('PDF keeps the audit record', drawn.includes('(ELECTRONIC )') && drawn.includes('(SIGNATURE )') && drawn.includes('(RECORD)'));
t('PDF keeps the legal description', drawn.includes('086329-0000'));
t('canvas PNG decodes to paper RGB', (() => {
  const img = decodePng(Buffer.from(brenda.signatureDataUrl.split(',')[1], 'base64'));
  return img && img.w === 760 && img.h === 220 && img.rgb.length === 760 * 220 * 3;
})());
const fullPdf = pdfText(contractPdf(Object.assign({}, doc, { signers: [brenda, kamal, paulaSigned] })));
t('fully signed PDF draws all three', fullPdf.includes('/Sig_buyer Do') && fullPdf.includes('December 12, 2026'));
t('long contract paginates', (() => {
  const long = Object.assign({}, doc, { contractText: FLORIDA.replace('2. SIGNATURES',
    Array.from({ length: 60 }, (_, i) => (i + 2) + '. TERM. ' + 'The parties agree to the written terms of this agreement. '.repeat(4)).join('\n\n') + '\n\n99. SIGNATURES') });
  const p = contractPdf(long).toString('latin1');
  return /\/Count [3-9]/.test(p);
})());

// --- wiring: email, download, preview, gate ---
const server = fs.readFileSync('./netlify/functions/cc-contract-sign.js', 'utf8');
const contracts = fs.readFileSync('./contracts.html', 'utf8');
const sign = fs.readFileSync('./sign.html', 'utf8');
t('signed email attaches PDF, never txt', server.includes("attachmentType: 'application/pdf'") &&
  !server.includes("signed-contract-' + doc.id + '.txt'") && !server.includes('signed-purchase-contract.txt'));
t('email says who signed, when, next step, Paula link',
  server.includes('Paula Thomas signs the reserved Buyer line') && server.includes('/contracts.html?doc=') &&
  server.includes('SIGNED ') && server.includes('FULLY SIGNED'));
t('both completion paths use the one signed-copy sender',
  (server.match(/sendSignedCopyEmail\(doc, event(?:, \{ corrected: true \})?\)/g) || []).length >= 3);
t('manual resend exists and is confirm-gated', server.includes("action === 'email-signed-copy'") && server.includes('body.confirm !== true'));
t('PDF download route is admin document by id', server.includes("action === 'signed-pdf'"));
t('capture still requires the drawn PNG', /signatureDataUrl/.test(server) && server.includes('data:image\\/png;base64'));
t('admin preview renders signed paper', contracts.includes('contractBodyHtml(parts.rest, d.nativeSigners)'));
t('download is the server PDF', contracts.includes('action=signed-pdf'));
t('header date from signer records, calendar-parsed',
  contracts.includes('doc.nativeSigners') && contracts.includes('calendar date a signer entered'));
t('email deep link opens the exact contract', contracts.includes("get('doc')"));
t('seller page shows their signature on the paper', sign.includes('renderSigned(heads.rest, doc.signers)'));
t('PDF has no logo image beyond signatures', (pdf.toString('latin1').match(/\/Subtype \/Image/g) || []).length === 2);

t('PDF + resend routes sit behind isAdmin', server.indexOf('if (!isAdmin(event))') < server.indexOf("action === 'signed-pdf'") && server.indexOf('if (!isAdmin(event))') < server.indexOf("action === 'email-signed-copy'"));
console.log('\nsigned-copy regression: ' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
