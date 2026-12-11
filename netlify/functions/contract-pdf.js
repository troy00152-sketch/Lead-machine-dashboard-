// netlify/functions/contract-pdf.js
// A real PDF of a Command Center contract, signatures ON the lines
// (Troy, Dec 11, 2026 — Brenda Onfroy signed 2224 W 44th St and the
// signed-copy email attached a plain .txt with blank signature lines;
// title companies save these documents, so the signed copy has to be
// a proper document). No new dependency and no paid service: the PDF
// is written directly (Helvetica, the same bold map as the screen
// paper via assets/contract-style.js), and each signer's stored
// drawn-signature PNG is decoded and embedded on their own line with
// the date they entered. Unsigned lines stay blank. The electronic
// signature record rides at the end as the audit section — never
// instead of the signatures.
'use strict';

const zlib = require('zlib');
const style = require('../../assets/contract-style.js');

// ---------- PNG decode (canvas signatures: 8-bit, non-interlaced) --
function decodePng(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 8 || buf.readUInt32BE(0) !== 0x89504e47) return null;
  let pos = 8, w = 0, h = 0, bitDepth = 0, colorType = -1, interlace = 0;
  let palette = null, trns = null; const idat = [];
  while (pos + 8 <= buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString('ascii', pos + 4, pos + 8);
    const data = buf.slice(pos + 8, pos + 8 + len);
    if (type === 'IHDR') {
      w = data.readUInt32BE(0); h = data.readUInt32BE(4);
      bitDepth = data[8]; colorType = data[9]; interlace = data[12];
    } else if (type === 'PLTE') palette = data;
    else if (type === 'tRNS') trns = data;
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    pos += 12 + len;
  }
  if (!w || !h || bitDepth !== 8 || interlace !== 0 || !idat.length) return null;
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[colorType];
  if (!channels) return null;
  let raw;
  try { raw = zlib.inflateSync(Buffer.concat(idat)); } catch (e) { return null; }
  const stride = w * channels;
  if (raw.length < (stride + 1) * h) return null;
  const px = Buffer.alloc(stride * h);
  for (let y = 0; y < h; y++) {
    const filter = raw[y * (stride + 1)];
    const row = raw.slice(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const out = px.slice(y * stride, (y + 1) * stride);
    const prev = y ? px.slice((y - 1) * stride, y * stride) : null;
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? out[x - channels] : 0;
      const b = prev ? prev[x] : 0;
      const c = prev && x >= channels ? prev[x - channels] : 0;
      let v = row[x];
      if (filter === 1) v += a;
      else if (filter === 2) v += b;
      else if (filter === 3) v += (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        v += (pa <= pb && pa <= pc) ? a : (pb <= pc ? b : c);
      }
      out[x] = v & 0xff;
    }
  }
  // Composite onto white paper -> plain RGB for the PDF image.
  const rgb = Buffer.alloc(w * h * 3);
  for (let i = 0; i < w * h; i++) {
    let r, g, b, a = 255;
    if (colorType === 6) { r = px[i * 4]; g = px[i * 4 + 1]; b = px[i * 4 + 2]; a = px[i * 4 + 3]; }
    else if (colorType === 2) { r = px[i * 3]; g = px[i * 3 + 1]; b = px[i * 3 + 2]; }
    else if (colorType === 4) { r = g = b = px[i * 2]; a = px[i * 2 + 1]; }
    else if (colorType === 3) {
      const idx = px[i];
      r = palette ? palette[idx * 3] : 0; g = palette ? palette[idx * 3 + 1] : 0; b = palette ? palette[idx * 3 + 2] : 0;
      if (trns && idx < trns.length) a = trns[idx];
    } else { r = g = b = px[i]; }
    rgb[i * 3] = Math.round((r * a + 255 * (255 - a)) / 255);
    rgb[i * 3 + 1] = Math.round((g * a + 255 * (255 - a)) / 255);
    rgb[i * 3 + 2] = Math.round((b * a + 255 * (255 - a)) / 255);
  }
  return { w, h, rgb };
}
// Canvas PNGs carry big transparent padding (tap-to-sign centres the
// script, hand-drawing rarely fills the box). Placing the raw canvas
// bottom on the rule therefore floats the ink well above the line
// (Paula, Dec 11, 2026, Brenda deal). Trim to the ink itself so the
// padding is gone. The ink bottom is still NOT the baseline (see
// signatureBaselineRow below).
function trimToInk(img) {
  if (!img) return null;
  let x0=img.w,y0=img.h,x1=-1,y1=-1;
  for (let y=0;y<img.h;y++) for (let x=0;x<img.w;x++) {
    const i=(y*img.w+x)*3;
    if (img.rgb[i]<245||img.rgb[i+1]<245||img.rgb[i+2]<245) {
      if(x<x0)x0=x; if(x>x1)x1=x; if(y<y0)y0=y; if(y>y1)y1=y;
    }
  }
  if (x1<0) return null;
  x0=Math.max(0,x0-2); y0=Math.max(0,y0-2);
  x1=Math.min(img.w-1,x1+2); y1=Math.min(img.h-1,y1+2);
  const w=x1-x0+1,h=y1-y0+1,rgb=Buffer.alloc(w*h*3);
  for(let y=0;y<h;y++) img.rgb.copy(rgb,y*w*3,((y+y0)*img.w+x0)*3,((y+y0)*img.w+x0+w)*3);
  return {w,h,rgb};
}
// Troy, Dec 11, 2026 round 2: ink-bottom-on-rule left Paula's tap
// script floating -- only the descender tip of the P touched the
// line, the body of "Paula Thomas" hovered above it. Real signing
// puts the letter BASELINE on the rule and descenders cross below.
// Stored PNGs carry no baseline metadata (tap script is drawn
// textBaseline:'middle'), so measure it from the ink: descender
// rows are sparse, letter-body rows are dense. Scan up from the
// lowest ink while rows stay under 75% of the lower-half peak
// density; the first dense row is the baseline. Measured on the
// live Brenda deal: Paula script 441x73 -> baseline row 63 of 73
// (letters sit, P/T/s descenders cross); Brenda hand-drawn sinks
// 4% of height; Kamal hand-drawn, dense to the bottom, sinks 0.
// Sink capped at 18% of ink height so a stray flourish or dot
// under a hand signature can never bury it.
function signatureBaselineRow(img) {
  if (!img) return 0;
  const rows = new Array(img.h).fill(0);
  for (let y = 0; y < img.h; y++) for (let x = 0; x < img.w; x++) {
    const i = (y * img.w + x) * 3;
    if (img.rgb[i] < 200 || img.rgb[i + 1] < 200 || img.rgb[i + 2] < 200) rows[y]++;
  }
  let bot = img.h - 1;
  while (bot > 0 && !rows[bot]) bot--;
  const peak = Math.max(1, ...rows.slice(Math.floor(img.h / 2)));
  const cap = Math.floor(img.h * 0.18);
  let y = bot;
  while (y > 0 && bot - y < cap && rows[y] < peak * 0.75) y--;
  return y;
}
// Display size + how far the image box extends below the rule.
// 32pt max height / 190pt max width: the old 36pt/230pt tap script
// was oversized against an 11pt contract line.
function signaturePlacement(img) {
  const scale = Math.min(32 / img.h, 190 / img.w);
  const base = signatureBaselineRow(img);
  return { w: img.w * scale, h: img.h * scale, scale,
    baselineRow: base, belowRule: (img.h - 1 - base) * scale };
}
function signatureImage(signer) {
  const m = String((signer && signer.signatureDataUrl) || '').match(/^data:image\/png;base64,([A-Za-z0-9+/=]+)$/);
  if (!m) return null;
  try { return trimToInk(decodePng(Buffer.from(m[1], 'base64'))); } catch (e) { return null; }
}

// ---------- text: WinAnsi, widths, wrapping -------------------------
const WINANSI = { '—': 0x97, '–': 0x96, '‘': 0x91, '’': 0x92, '“': 0x93, '”': 0x94,
  '•': 0x95, '…': 0x85, '§': 0xa7, ' ': 0x20, '✓': 0x20, '⛔': 0x20, '→': 0x20 };
function winAnsi(s) {
  const out = [];
  for (const ch of String(s == null ? '' : s)) {
    const code = ch.codePointAt(0);
    if (WINANSI[ch] != null) out.push(WINANSI[ch]);
    else if (code >= 0x20 && code <= 0x7e) out.push(code);
    else if (code >= 0xa0 && code <= 0xff) out.push(code);
    else if (ch === '\t') out.push(0x20, 0x20);
    else out.push(0x3f);
  }
  return Buffer.from(out);
}
function pdfString(s) {
  return '(' + winAnsi(s).toString('latin1').replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)') + ')';
}
// Helvetica / Helvetica-Bold advance widths (Adobe AFM), so words
// sit where the font really puts them and wrapping is honest.
const AFM = {
  regular: 'A667 B667 C722 D722 E667 F611 G778 H722 I278 J500 K667 L556 M833 N722 O778 P667 Q778 R722 S667 T611 U722 V667 W944 X667 Y667 Z611 a556 b556 c500 d556 e556 f278 g556 h556 i222 j222 k500 l222 m833 n556 o556 p556 q556 r333 s500 t278 u556 v500 w722 x500 y500 z500',
  bold: 'A722 B722 C722 D722 E667 F611 G778 H722 I278 J556 K722 L611 M833 N722 O778 P667 Q778 R722 S667 T611 U722 V667 W944 X667 Y667 Z611 a556 b600 c556 d556 e556 f333 g600 h600 i278 j278 k556 l278 m889 n600 o600 p600 q600 r389 s556 t333 u600 v556 w722 x556 y556 z500',
};
for (const key of Object.keys(AFM)) {
  const map = {};
  for (const part of AFM[key].split(' ')) map[part[0]] = parseInt(part.slice(1), 10);
  AFM[key] = map;
}
const PUNCT = { ' ': 278, '!': 278, '"': 355, '#': 556, '$': 556, '%': 889, '&': 667, "'": 222,
  '(': 333, ')': 333, '*': 389, '+': 584, ',': 278, '-': 333, '.': 278, '/': 278, ':': 278, ';': 278,
  '<': 584, '=': 584, '>': 584, '?': 556, '@': 1015, '[': 278, ']': 278, '^': 469, '_': 556, '`': 333,
  '{': 334, '|': 260, '}': 334, '~': 584, '—': 1000, '–': 556, '§': 556, '’': 222, '‘': 222,
  '“': 400, '”': 400, '•': 350, '·': 278 };
function charWidth(ch, bold) {
  const map = bold ? AFM.bold : AFM.regular;
  if (map[ch]) return map[ch];
  if (PUNCT[ch]) return PUNCT[ch];
  if (/[0-9]/.test(ch)) return 556;
  return 556;
}
function textWidth(s, size, bold) {
  let w = 0;
  for (const ch of String(s)) w += charWidth(ch, bold);
  return (w / 1000) * size;
}
function unescapeHtml(s) {
  return String(s).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
}
// One styled HTML line -> [{text, bold}] segments (sentinel kept).
function segmentsOf(htmlLine) {
  const segs = [];
  const parts = String(htmlLine).split(/(<strong>|<\/strong>)/);
  let bold = false;
  for (const p of parts) {
    if (p === '<strong>') { bold = true; continue; }
    if (p === '</strong>') { bold = false; continue; }
    if (p) segs.push({ text: unescapeHtml(p), bold });
  }
  return segs;
}
function wrapSegments(segs, maxWidth, size) {
  const words = [];
  for (const seg of segs) {
    for (const w of seg.text.split(/(?<=\s)/)) if (w) words.push({ text: w, bold: seg.bold });
  }
  const lines = []; let cur = [], curW = 0;
  for (const w of words) {
    const ww = textWidth(w.text, size, w.bold);
    if (cur.length && curW + ww > maxWidth) { lines.push(cur); cur = []; curW = 0; }
    // A single word longer than the paper is hard-split, never clipped.
    if (!cur.length && ww > maxWidth) {
      let rest = w.text;
      while (textWidth(rest, size, w.bold) > maxWidth) {
        let n = rest.length;
        while (n > 1 && textWidth(rest.slice(0, n), size, w.bold) > maxWidth) n--;
        lines.push([{ text: rest.slice(0, n), bold: w.bold }]);
        rest = rest.slice(n);
      }
      if (rest) { cur = [{ text: rest, bold: w.bold }]; curW = textWidth(rest, size, w.bold); }
      continue;
    }
    cur.push(w); curW += ww;
  }
  if (cur.length) lines.push(cur);
  return lines.length ? lines : [[]];
}

// ---------- the document ---------------------------------------------
const PAGE_W = 612, PAGE_H = 792, MARGIN = 72, CONTENT = PAGE_W - MARGIN * 2;
const SIZE = 11, LEADING = 15.5;

function contractPdf(doc) {
  const d = doc || {};
  const signers = Array.isArray(d.signers) ? d.signers : [];
  const heads = style.headingsFor(d.kind, d.templateName, d.contractText || '');
  const applied = style.applySignatures(heads.rest, signers);
  const htmlLines = style.render(applied).split('\n');

  const images = {}; // role -> decoded signature
  for (const s of signers) if (s.status === 'signed') images[s.role] = signatureImage(s);

  const pages = [[]]; // each page: array of content-stream strings (latin1)
  let y = PAGE_H - MARGIN;
  const page = () => pages[pages.length - 1];
  function ensure(height) {
    if (y - height < MARGIN) { pages.push([]); y = PAGE_H - MARGIN; }
  }
  function drawSegments(segs, x, baseline, size) {
    let cx = x;
    for (const seg of segs) {
      if (!seg.text) continue;
      page().push('BT /' + (seg.bold ? 'F2' : 'F1') + ' ' + size + ' Tf 0 0 0 rg ' +
        cx.toFixed(1) + ' ' + baseline.toFixed(1) + ' Td ' + pdfString(seg.text) + ' Tj ET');
      cx += textWidth(seg.text, size, seg.bold);
    }
    return cx;
  }
  function centered(text, size, bold) {
    if (!text) return;
    ensure(size + 6);
    y -= size;
    const w = textWidth(text, size, bold);
    page().push('BT /' + (bold ? 'F2' : 'F1') + ' ' + size + ' Tf 0 0 0 rg ' +
      ((PAGE_W - w) / 2).toFixed(1) + ' ' + y.toFixed(1) + ' Td ' + pdfString(text) + ' Tj ET');
    y -= 6;
  }

  if (d.test) centered('TEST ONLY — this is not a seller contract.', 12, true);
  centered(heads.h1, 16, true);
  centered(heads.h2, 13, true);
  y -= 8;

  const SIG_RE = /\u0002SIG:([a-z0-9]+)\u0003/;
  // Keep each signer block together: heading, signature row, date
  // and printed-name/authorized-rep lines never split across pages
  // (Brenda Dec 11: BUYER heading stranded at page-3 bottom, Paula
  // signature alone on page 4). Measure with the same heights the
  // renderer spends, push whole block if it will not fit.
  const flatOf = (l) => segmentsOf(l).map((x) => x.text).join('');
  const isBlockHead = (l) => Boolean(style.blockRole && style.blockRole(flatOf(l).replace(/\u0002SIG:[a-z0-9]+\u0003/g,'')));
  function lineHeight(l) {
    const f = flatOf(l);
    if (!f.trim()) return LEADING * 0.7;
    if (SIG_RE.test(f)) return 62 + LEADING; // row + possible date wrap
    return wrapSegments(segmentsOf(l), CONTENT - 4, SIZE).length * LEADING;
  }
  for (let li = 0; li < htmlLines.length; li++) {
    const htmlLine = htmlLines[li];
    if (isBlockHead(htmlLine)) {
      let end = li + 1, hasSig = false;
      while (end < htmlLines.length && end - li <= 10 && !isBlockHead(htmlLines[end])) {
        if (SIG_RE.test(flatOf(htmlLines[end])) || /(?:Signature|By)\s*:\s*_{3,}/.test(flatOf(htmlLines[end]))) hasSig = true;
        end++;
        if (hasSig && end < htmlLines.length && !flatOf(htmlLines[end-1]).trim()) break;
      }
      if (hasSig) {
        let h = 0;
        for (let k = li; k < end; k++) h += lineHeight(htmlLines[k]);
        if (h <= PAGE_H - MARGIN * 2) ensure(h);
      }
    }
    const segs = segmentsOf(htmlLine);
    const flat = segs.map((s) => s.text).join('');
    if (!flat.trim()) { y -= LEADING * 0.7; continue; }
    const sig = flat.match(SIG_RE);
    if (sig) {
      // Signature row: label, the signer's own drawn signature on a
      // rule, then the rest of the line (their entered date).
      const signer = style.signerByRole(signers, sig[1]) || {};
      const img = images[sig[1]];
      const before = [], after = []; let seen = false;
      for (const s of segs) {
        const m = s.text.match(SIG_RE);
        if (!m) { (seen ? after : before).push(s); continue; }
        const at = s.text.indexOf(m[0]);
        if (at > 0) before.push({ text: s.text.slice(0, at), bold: s.bold });
        const rest = s.text.slice(at + m[0].length);
        if (rest) after.push({ text: rest, bold: s.bold });
        seen = true;
      }
      const rowH = 62;
      ensure(rowH + 4);
      const baseline = y - rowH + 14;
      let x = drawSegments(before, MARGIN, baseline, SIZE);
      if (img) {
        // Ink-trimmed, undistorted, letter baseline ON the rule,
        // descenders crossing below like a real signature.
        const pl = signaturePlacement(img);
        const iw = pl.w, ih = +pl.h.toFixed(1);
        page().push('q ' + iw.toFixed(1) + ' 0 0 ' + ih + ' ' + x.toFixed(1) + ' ' +
          (baseline - pl.belowRule).toFixed(1) + ' cm /Sig_' + sig[1] + ' Do Q');
        page().push('0 0 0 RG 0.7 w ' + x.toFixed(1) + ' ' + baseline.toFixed(1) + ' m ' +
          (x + iw + 8).toFixed(1) + ' ' + baseline.toFixed(1) + ' l S');
        x += iw + 16;
      } else {
        const typed = signer.typedName || signer.name || '';
        page().push('BT /F3 17 Tf 0 0 0 rg ' + (x + 6).toFixed(1) + ' ' + (baseline + 1).toFixed(1) +
          ' Td ' + pdfString(typed) + ' Tj ET');
        const tw = Math.max(170, textWidth(typed, 17, false) + 16);
        page().push('0 0 0 RG 0.7 w ' + x.toFixed(1) + ' ' + baseline.toFixed(1) + ' m ' +
          (x + tw).toFixed(1) + ' ' + baseline.toFixed(1) + ' l S');
        x += tw + 10;
      }
      const afterFlat = after.map((s) => s.text).join('').replace(/^\s+/, ' ');
      if (afterFlat.trim()) {
        if (x + textWidth(afterFlat, SIZE, false) <= MARGIN + CONTENT + 6) {
          drawSegments(after, x, baseline, SIZE);
          y -= rowH;
        } else {
          y -= rowH;
          ensure(LEADING);
          drawSegments(after.map((s, i) => i ? s : { text: s.text.replace(/^\s+/, ''), bold: s.bold }),
            MARGIN, y - SIZE, SIZE);
          y -= LEADING;
        }
      } else y -= rowH;
      continue;
    }
    for (const wrapped of wrapSegments(segs, CONTENT - 4, SIZE)) {
      ensure(LEADING);
      drawSegments(wrapped, MARGIN, y - SIZE, SIZE);
      y -= LEADING;
    }
  }

  // Audit section under the paper.
  const record = style.signatureRecordLines(d);
  ensure(LEADING * (record.length + 2));
  y -= LEADING;
  page().push('0.55 0.55 0.55 RG 0.6 w ' + MARGIN + ' ' + y.toFixed(1) + ' m ' +
    (MARGIN + CONTENT) + ' ' + y.toFixed(1) + ' l S');
  y -= 6;
  record.forEach((line, i) => {
    for (const wrapped of wrapSegments([{ text: line, bold: i === 0 }], CONTENT - 4, 10)) {
      ensure(14);
      drawSegments(wrapped, MARGIN, y - 10, 10);
      y -= 14;
    }
  });

  // Footers, now that the page count is known.
  pages.forEach((ops, i) => {
    const label = 'Page ' + (i + 1) + ' of ' + pages.length + (d.id ? '   ·   ' + d.id : '');
    ops.push('BT /F1 8.5 Tf 0.45 0.45 0.45 rg ' +
      ((PAGE_W - textWidth(label, 8.5, false)) / 2).toFixed(1) + ' 42 Td ' + pdfString(label) + ' Tj ET');
  });

  // ---- assemble objects ----
  const objects = []; // Buffer per object, 1-based
  const add = (buf) => { objects.push(Buffer.isBuffer(buf) ? buf : Buffer.from(buf, 'latin1')); return objects.length; };
  const font1 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  const font2 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
  const font3 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Oblique /Encoding /WinAnsiEncoding >>');
  const xobjects = [];
  for (const role of Object.keys(images)) {
    const img = images[role];
    if (!img) continue;
    const data = zlib.deflateSync(img.rgb);
    const id = add(Buffer.concat([
      Buffer.from('<< /Type /XObject /Subtype /Image /Width ' + img.w + ' /Height ' + img.h +
        ' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /Length ' + data.length +
        ' >>\nstream\n', 'latin1'),
      data, Buffer.from('\nendstream', 'latin1'),
    ]));
    xobjects.push('/Sig_' + role + ' ' + id + ' 0 R');
  }
  const resources = '<< /Font << /F1 ' + font1 + ' 0 R /F2 ' + font2 + ' 0 R /F3 ' + font3 + ' 0 R >>' +
    (xobjects.length ? ' /XObject << ' + xobjects.join(' ') + ' >>' : '') + ' >>';
  const pageIds = [];
  const pagesIdPlaceholder = objects.length + pages.length * 2 + 1;
  for (const ops of pages) {
    const stream = zlib.deflateSync(Buffer.from(ops.join('\n'), 'latin1'));
    const contentId = add(Buffer.concat([
      Buffer.from('<< /Length ' + stream.length + ' /Filter /FlateDecode >>\nstream\n', 'latin1'),
      stream, Buffer.from('\nendstream', 'latin1'),
    ]));
    pageIds.push(add('<< /Type /Page /Parent ' + pagesIdPlaceholder + ' 0 R /MediaBox [0 0 ' +
      PAGE_W + ' ' + PAGE_H + '] /Resources ' + resources + ' /Contents ' + contentId + ' 0 R >>'));
  }
  const pagesId = add('<< /Type /Pages /Kids [' + pageIds.map((id) => id + ' 0 R').join(' ') +
    '] /Count ' + pageIds.length + ' >>');
  const title = (d.test ? 'TEST - ' : '') + (heads.h1 || 'Contract') +
    (d.propertyAddress ? ' - ' + d.propertyAddress : '');
  const catalogId = add('<< /Type /Catalog /Pages ' + pagesId + ' 0 R >>');
  const infoId = add('<< /Title ' + pdfString(title) + ' /Producer (Direct Property Buyers Command Center) >>');

  const chunks = [Buffer.from('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n', 'latin1')];
  const offsets = [0];
  let length = chunks[0].length;
  objects.forEach((body, i) => {
    offsets.push(length);
    const chunk = Buffer.concat([Buffer.from((i + 1) + ' 0 obj\n', 'latin1'), body, Buffer.from('\nendobj\n', 'latin1')]);
    chunks.push(chunk); length += chunk.length;
  });
  let xref = 'xref\n0 ' + (objects.length + 1) + '\n0000000000 65535 f \n';
  for (let i = 1; i <= objects.length; i++) xref += String(offsets[i]).padStart(10, '0') + ' 00000 n \n';
  xref += 'trailer\n<< /Size ' + (objects.length + 1) + ' /Root ' + catalogId + ' 0 R /Info ' + infoId +
    ' 0 R >>\nstartxref\n' + length + '\n%%EOF\n';
  chunks.push(Buffer.from(xref, 'latin1'));
  return Buffer.concat(chunks);
}

module.exports = { contractPdf, decodePng, signatureImage, trimToInk, signatureBaselineRow, signaturePlacement, formatSignedDate: style.formatSignedDate };
