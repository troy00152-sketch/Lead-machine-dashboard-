// assets/contract-style.js — Troy's bold contract style (Dec 10, 2026
// 11:56 PM ET, voice: "Yeah, that's how it gotta be in all the
// contracts." "Down to the one, two, all that stuff is bold." "And the
// closing terms on and the purchase price, all of those, everywhere you
// see bold letter, bold stuff in that contract in my email, that's how
// all the contracts have to look.").
//
// ONE shared display styler for every Command Center contract surface:
// the Contracts page (template previews + prepared documents), the
// seller signing page, and the Alabama sheet preview. FORMATTING ONLY:
// it never changes a word, a heading, a term, or the stored text —
// it escapes the plain text first, then wraps the bold parts in
// <strong>. The only display differences from the stored text are
// (a) markdown markers (** ** bold, # / ## headings) become real
// bold instead of showing as asterisks and hashes, and (b) a blank line is shown before a
// numbered section / the signatures block when the text runs them
// straight on from the paragraph above. Stored, downloaded and
// signed-copy plain text is untouched.
//
// Bold map (Troy's reference contract): the title (centered by the
// page), EVERY numbered section heading including its number — run-in
// at the paragraph start where the template runs it in ("1. PURCHASE
// PRICE:" then the body on the same line), bold on its own line where
// the template puts it on its own line above a list or party block
// (Alabama, assignment money/closing lists — joining those would
// mangle the structure, and no colon is ever invented); unnumbered
// caps headings (PROPERTY DESCRIPTION:, SIGNATURES & EXECUTION:,
// RECITALS); seller/buyer party names at first mention and the buyer
// entity on party/signature lines; labels (Property Address:,
// Parcel ID / APN:, Legal Description:, closing/money labels);
// dollar amounts (price, earnest, assignment fee, the $749 line);
// the inspection / due-diligence period and the closing deadline
// phrase; SELLER 1: / SELLER 2: / BUYER: / ASSIGNOR: / ASSIGNEE:
// signature labels. Addresses, parcel values and dates stay plain;
// whole paragraphs are never bolded. Clean white page, black
// sans-serif, no logo, no letterhead (Troy, Dec 10, 2026).
(function (root) {
  'use strict';

  var CSS =
    '.cc-contract-paper{background:#fff;color:#111;border:1px solid #d9e0e7;border-radius:12px;padding:34px 40px;margin:12px auto;max-width:860px;box-sizing:border-box}' +
    '.cc-contract-paper .cc-contract-text,div.cc-contract-text{background:#fff;color:#111;border:0;padding:0;margin:14px 0 0;font-family:Arial,Helvetica,sans-serif;font-size:16px;line-height:1.45;white-space:pre-wrap;overflow-wrap:anywhere;text-align:left}' +
    'div.cc-contract-text.cc-contract-standalone{margin:0}' +
    '.cc-contract-text strong{font-weight:700;color:#000}' +
    '@media(max-width:640px){.cc-contract-paper{padding:22px 18px;margin:10px auto}.cc-contract-paper .cc-contract-text,div.cc-contract-text{font-size:16px;line-height:1.5}}' +
    '@media print{.cc-contract-paper{border:0;padding:0}}';

  if (typeof document !== 'undefined' && document.head && !document.getElementById('cc-contract-style')) {
    var styleEl = document.createElement('style');
    styleEl.id = 'cc-contract-style';
    styleEl.textContent = CSS;
    document.head.appendChild(styleEl);
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }

  // Known first-line titles (same list the Contracts page centers).
  var TITLES = [
    'AGREEMENT TO PURCHASE REAL ESTATE',
    'ASSIGNMENT OF REAL ESTATE PURCHASE AND SALE AGREEMENT',
    'REAL ESTATE PURCHASE AND SALE AGREEMENT (STATE OF ALABAMA)',
    'NOTICE OF ASSIGNMENT OF EQUITABLE INTEREST',
    'WHOLESALER DISCLOSURE STATEMENT (State of Ohio — Mandatory Pre-Contractual Disclosure)',
    'Real Estate Agreement Addendum',
    'BACK UP'
  ];

  function splitTitle(text) {
    var t = String(text == null ? '' : text).replace(/^\s+/, '');
    for (var i = 0; i < TITLES.length; i++) {
      var title = TITLES[i];
      var at = t.indexOf(title);
      if (at !== 0 && !(at === 2 && t.slice(0, 2) === '# ')) continue;
      var rest = t.slice(at + title.length);
      if (rest && !/^\s/.test(rest)) continue;
      var subtitle = '';
      var sub = rest.match(/^\n(\(PURSUANT TO CODE OF ALABAMA § 8-42-2\))\n+/);
      if (sub) { subtitle = sub[1]; rest = rest.slice(sub[0].length); }
      else rest = rest.replace(/^[ \t]+/, '').replace(/^\n+/, '');
      // Addendum title in the same ALL CAPS bold as every other
      // contract (Troy Dec 11, 2026 live check) — display case only.
      return { title: title === 'Real Estate Agreement Addendum' ? 'REAL ESTATE AGREEMENT ADDENDUM' : title, subtitle: subtitle, rest: rest };
    }
    return { title: '', subtitle: '', rest: t };
  }

  // Signing-page headings by document kind, so an assignment / notice /
  // disclosure link never shows PURCHASE CONTRACT over its own title.
  // Purchase keeps Troy's centered PURCHASE CONTRACT + agreement title.
  function headingsFor(kind, templateName, text) {
    var parts = splitTitle(text);
    var k = String(kind || '').toLowerCase();
    var name = String(templateName || '').toUpperCase();
    if (!k) {
      k = /NOTICE OF ASSIGNMENT/.test(name) ? 'notice'
        : /ASSIGNMENT/.test(name) ? 'assignment'
        : /DISCLOSURE/.test(name) ? 'disclosure'
        : /ADDENDUM/.test(name) ? 'addendum'
        : /PURCHASE|BACK\s*UP/.test(name) ? 'purchase' : 'document';
    }
    if (k === 'purchase' && parts.title !== 'BACK UP') {
      return { h1: 'PURCHASE CONTRACT', h2: parts.title || 'AGREEMENT TO PURCHASE REAL ESTATE', rest: parts.rest, kind: k };
    }
    var fallback = {
      assignment: 'ASSIGNMENT OF REAL ESTATE PURCHASE AND SALE AGREEMENT',
      notice: 'NOTICE OF ASSIGNMENT OF EQUITABLE INTEREST',
      disclosure: 'WHOLESALER DISCLOSURE STATEMENT',
      addendum: 'REAL ESTATE AGREEMENT ADDENDUM',
      purchase: 'BACK UP'
    }[k] || String(templateName || 'CONTRACT');
    return { h1: parts.title || fallback, h2: parts.subtitle || '', rest: parts.rest, kind: k };
  }

  var KNOWN_LABELS = [
    'Property Street Address:', 'Property Address:', 'Parcel ID / Legal Description:',
    'Parcel ID / Tax Map Number:', 'Parcel Identification Number (PIN):', 'Parcel ID:',
    'Legal Description:', 'APN:', 'Parcel Number:', 'Tax Parcel ID:', 'City / State / ZIP:', 'County:',
    'Total Purchase Price to Assignee:', 'Contract Purchase Price (Original Agreement):',
    'Assignment Fee Payable to Assignor:', 'Administrative Transaction Fee (see Section 4):',
    'Payment Terms:', 'Seller Address:', 'Seller Phone / Email:', 'Assignee Phone / Email:'
  ];
  // Signature field lines stay plain (the SELLER 1: / BUYER: label above
  // them is the bold part; dates are never bold).
  var PLAIN_FIELDS = /^(Signature|Date|Printed Name|Printed Name & Title|Name|Title|By|Authorized Representative|Entity \(if applicable\)|Seller Initials|Assignee Initials|Received on|Seller Signature)$/;

  // Paula signs, no Troy name/number (Troy, Dec 11, 2026 12:03 AM ET:
  // "Take my name off and the number Paula Thomas goes their").
  // Exact-match display backstop, like the letterhead strip: a
  // document created before the change still DISPLAYS Paula Thomas
  // with no 860 number on every surface that renders through here.
  // Stores are never rewritten, and only the exact signer phrase /
  // a line that is only the old number are touched — a seller named
  // Troy, or Troy in any other context, is left alone.
  function stripTroySigner(text) {
    return String(text == null ? '' : text)
      .split('Troy Thomas, Authorized Representative').join('Paula Thomas, Authorized Representative')
      .replace(/^[ \t]*(?:\+?1[\s.-]?)?\(?860\)?[\s.-]?452[\s.-]?6497[ \t]*\n?/gm, '');
  }

  // Paper never shows a merge token for the signer or the date
  // (Troy Dec 11, 2026 live check: IN/NC/KC/OH/disclosure/BACK UP/
  // Addendum previews printed {{user.name}} literally, Alabama
  // purchase printed {{right_now.date}}). The buyer signer is
  // ALWAYS Paula Thomas — never whoever is logged in — and dates
  // are BLANK lines the signer fills in, never pre-filled (Troy's
  // standing no-specific-date rule). Display backstop for any old
  // stored text; the page, Alabama merge and signing server fix
  // the same tokens at the source.
  function paperTokens(text) {
    return String(text == null ? '' : text)
      .replace(/\{\{\s*user\.name\s*\}\}/g, 'Paula Thomas')
      .replace(/\{\{\s*right_now\.date\s*\}\}/g, '______________');
  }

  function render(text) {
    var state = { sellerNamed: false, assigneeNamed: false, entityNamed: false };
    var body = paperTokens(stripTroySigner(text)).replace(/\r\n/g, '\n');
    // Property block on its own lines (whitespace only): captured
    // templates run "Property Address: … County: … Parcel ID: …
    // Legal Description: …" together in one sentence.
    body = body.split(' / ').join('\u0001'); // "Parcel ID / Legal Description:" stays one label
    ['Property Address:', 'Property Street Address:', 'County:',
     'Parcel Identification Number (PIN):', 'Parcel ID / Legal Description:',
     'Parcel ID / Tax Map Number:', 'Parcel ID:', 'Parcel Number:',
     'Legal Description:'].forEach(function (label) {
      body = body.split(' ' + label).join('\n' + label);
    });
    body = body.split('\u0001').join(' / ');
    var lines = body.split('\n');
    var out = [];
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i];
      // Full blank line between sections: a numbered heading or the
      // signatures block never runs straight on from the paragraph above.
      if (out.length && out[out.length - 1].trim() !== '' &&
          (/^\s*(\*\*)?\d{1,2}\.\s/.test(line) || /^\s*SIGNATURES & EXECUTION:/.test(line))) {
        out.push('');
      }
      out.push(renderLine(line, state));
    }
    return out.join('\n');
  }

  function renderLine(raw, state) {
    var intervals = []; // [start, end) in the cleaned line
    function mark(s, e) { if (e > s) intervals.push([s, e]); }
    function markMatch(m, group) {
      if (!m) return;
      var g = group == null ? m[0] : m[group];
      if (!g) return;
      var at = m.index + m[0].indexOf(g);
      mark(at, at + g.length);
    }
    function markAll(re, line, group) {
      var m;
      re.lastIndex = 0;
      while ((m = re.exec(line)) !== null) {
        markMatch(m, group);
        if (re.lastIndex === m.index) re.lastIndex++;
      }
    }

    // Markdown bold markers become real bold (display only); a leading
    // "# " heading marker is not wording and is not shown.
    var line = String(raw);
    var hash = line.match(/^\s*#{1,6}\s+/);
    if (hash) { line = line.slice(hash[0].length); mark(0, line.length); }
    var cleaned = '';
    var rest = line;
    var md;
    while ((md = rest.match(/\*\*([^*]+)\*\*/)) !== null) {
      cleaned += rest.slice(0, md.index);
      mark(cleaned.length, cleaned.length + md[1].length);
      cleaned += md[1];
      rest = rest.slice(md.index + md[0].length);
    }
    line = cleaned + rest;

    var m;
    // --- numbered section heading, number included ---
    var numbered = line.match(/^(\s*\d{1,2}\.\s+)(.*)$/);
    if (numbered) {
      var body = numbered[2];
      // Caps heading words first ("1. PURCHASE PRICE:", BACK UP's
      // colon-less "2. PURCHASE PRICE The agreed…", Alabama's own-line
      // caps): bold the number + caps words, stop where the body
      // sentence starts — never a letter of the body.
      var capsEnd = 0, tokenRe = /\S+/g, tok, capsWords = 0;
      while ((tok = tokenRe.exec(body)) !== null) {
        if (/[a-z]/.test(tok[0]) || !/[A-Z0-9&§/]/.test(tok[0])) break;
        capsWords++;
        capsEnd = tok.index + tok[0].length;
        if (/:$/.test(tok[0])) break;
      }
      var colon = body.indexOf(':');
      if (capsWords >= 1 && /[A-Z]{2}/.test(body.slice(0, capsEnd)) &&
          (body.charAt(capsEnd - 1) === ':' || capsWords >= 2 || capsEnd >= body.trim().length)) {
        mark(0, numbered[1].length + capsEnd);
      } else if (colon > 0 && colon <= 110 && !/\{\{/.test(body.slice(0, colon)) &&
          body.slice(0, colon).split(/\s+/).length <= 12) {
        mark(0, numbered[1].length + colon + 1); // "1. Assignment of Rights:"
      } else if (line.trim().length <= 110) {
        mark(0, line.length);
      }
    } else if ((m = line.match(/^\s*[A-Z][A-Z0-9 &\/()§.,"“”'-]{2,80}(?:\([A-Za-z]+\))?:/)) &&
               m[0].split(/\s+/).length <= 10) {
      // Unnumbered caps heading / signature label: PROPERTY DESCRIPTION:,
      // SIGNATURES & EXECUTION:, SELLER 1:, BUYER:, ASSIGNEE (END BUYER):,
      // TO (SELLER):, EFFECTIVE DATE OF ASSIGNMENT:, RADON-style subheads.
      mark(0, m[0].length);
    } else if (line.trim().length >= 3 && line.trim().length <= 95 &&
               !/[a-z]/.test(line) && /[A-Z]{3}/.test(line) && !/\{\{/.test(line)) {
      // Standalone caps line: RECITALS, the Alabama long title, a title
      // the page did not split off.
      mark(line.indexOf(line.trim()), line.indexOf(line.trim()) + line.trim().length);
    } else if ((m = line.match(/^\s*(?:\([a-z]\)\s+)?([A-Z][^:\n]{1,70}):/)) &&
               m[1].split(/\s+/).length <= 8 && !/\{\{|\./.test(m[1]) &&
               !PLAIN_FIELDS.test(m[1].trim())) {
      // Line-start label: Closing Date:, Administrative Fee:,
      // (a) Purchase Price:, Marketable Title:, Seller Certification:,
      // Date of Notice:, Terms & Conditions:, Assignor:, Seller 1: …
      mark(0, m[0].length);
    }

    // --- known labels anywhere in the line (property block runs in) ---
    KNOWN_LABELS.forEach(function (label) {
      var at = line.indexOf(label);
      while (at !== -1) { mark(at, at + label.length); at = line.indexOf(label, at + label.length); }
    });

    // --- sub-labels inside long sections (Legal Representation:,
    // Arm's-Length Transaction:, Closing Schedule:, RADON GAS: …) ---
    (function () {
      var re = /[A-Z][A-Za-z’'\-]+(?: (?:[A-Z][A-Za-z’'\-]*|&|of|the)){0,5}:/g, sm;
      while ((sm = re.exec(line)) !== null) {
        var before = line.slice(Math.max(0, sm.index - 2), sm.index);
        if (before === '. ' || before === ': ') mark(sm.index, sm.index + sm[0].length);
      }
    })();

    // --- party names at first mention, where safely identifiable ---
    if (!state.sellerNamed) {
      m = line.match(/\b(?:Seller|SELLER)(?: 1)?:\s+([^(\n]+?)\s*\("Seller"\)/) ||
          line.match(/^\s*Seller 1:\s+(\S.*)$/);
      if (m && m[1].trim() && !/_{3,}/.test(m[1])) { markMatch(m, 1); state.sellerNamed = true; }
    }
    if (!state.assigneeNamed) {
      m = line.match(/\b(?:Assignee \(End Buyer\)|ASSIGNEE):\s+([^(\n]+?)(?:\s*\("Assignee"\)|\s*)$/);
      if (m && m[1].trim() && !/_{3,}/.test(m[1])) { markMatch(m, 1); state.assigneeNamed = true; }
    }
    // Buyer entity (+ and/or assigns): first mention, plus party and
    // signature lines that name it.
    var entityRe = /(?:FITNESS LEAD MACHINE LLC|Fitness Lead Machine LLC)(?:,?\s+(?:and\/or assigns|AND\/OR\/ASSIGNS)| \(or assigns\))?/g;
    if (!state.entityNamed || /^\s*(BUYER|ASSIGNOR|Assignor|Buyer Authorized Signature):/.test(line) ||
        /^\s*(?:FITNESS LEAD MACHINE LLC|Fitness Lead Machine LLC)\s*$/.test(line)) {
      var before = intervals.length;
      markAll(entityRe, line);
      if (intervals.length > before) state.entityNamed = true;
    }

    // --- signature field labels + Paula's name (Troy Dec 11, 2026
    // live check: Signature:/Date:/Printed Name: bold like the
    // reference; the blank lines and dates themselves stay plain) ---
    markAll(/\b(?:Seller Signature|Signature|Printed Name & Title|Printed Name|Authorized Representative|Seller Initials|Assignee Initials|Received on|Date|By|Name|Title|Entity \(if applicable\)):/g, line);
    markAll(/\bPaula Thomas\b/g, line);

    // --- dollar amounts: price, earnest, assignment fee, $749 ---
    markAll(/\$\s?\{\{[^}]+\}\}|\$[\d,]+(?:\.\d{2})?/g, line);
    markAll(/\{\{[^}]*(?:contract_price|offer_price|assignee_total_price|assignment_fee|assignee_emd|emd_deposit|earnest)[^}]*\}\}/g, line);
    markAll(/\[(?:Insert[^\]]*(?:Price|Fee|Earnest|Deposit|Amount)[^\]]*)\]/g, line);

    // --- inspection / due-diligence period + closing deadline ---
    if (/inspect|due diligence/i.test(line)) {
      markAll(/(?:strict\s+)?(?:fifteen \(15\)|15)[- ](?:calendar\s+)?(?:days|day)(?:\s+(?:inspection and due diligence period|Due Diligence [Pp]eriod|inspection period))?/g, line);
      markAll(/15-day Due Diligence [Pp]eriod/g, line);
    }
    markAll(/on or before thirty \(30\) (?:calendar )?days (?:after|from) the Effective Date/g, line);

    // --- merge intervals, escape everything, wrap the bold parts ---
    intervals.sort(function (a, b) { return a[0] - b[0] || a[1] - b[1]; });
    var merged = [];
    intervals.forEach(function (iv) {
      var last = merged[merged.length - 1];
      if (last && iv[0] <= last[1]) last[1] = Math.max(last[1], iv[1]);
      else merged.push([iv[0], iv[1]]);
    });
    var html = '';
    var pos = 0;
    merged.forEach(function (iv) {
      html += esc(line.slice(pos, iv[0])) + '<strong>' + esc(line.slice(iv[0], iv[1])) + '</strong>';
      pos = iv[1];
    });
    return html + esc(line.slice(pos));
  }


  // ---- SIGNED paper (Troy, Dec 11, 2026 — Brenda Onfroy live deal) ----
  // A signed contract must LOOK signed: each signer's own drawn
  // signature and the date THEY entered sit ON their signature line,
  // on every surface (Command Center preview, seller signing page,
  // download, signed-copy email PDF). The drawn PNG, typed name,
  // entered date and recorded timestamp were always stored on the
  // signer record (cc-contract-sign requires the PNG before it will
  // record a signature) — nothing ever rendered them onto the paper,
  // so Troy got blank lines with an audit note at the bottom.
  // Data-driven only: the stored agreement wording is never changed,
  // an unsigned line stays a blank underscore line, initials lines
  // stay blank (no initials are captured), and a signer is only ever
  // placed inside their own labeled block — never guessed by order
  // into somebody else's block.
  var MONTHS = ['January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December'];
  // A signer-entered date is a calendar date (YYYY-MM-DD), NOT an
  // instant: parse its parts, never new Date(str) — that reads it as
  // UTC midnight and prints the day BEFORE in Eastern (Brenda signed
  // Dec 11, the header said Dec 10).
  function formatSignedDate(v) {
    var m = String(v == null ? '' : v).match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (!m) return String(v == null ? '' : v);
    var mon = MONTHS[parseInt(m[2], 10) - 1];
    if (!mon) return String(v);
    return mon + ' ' + parseInt(m[3], 10) + ', ' + m[1];
  }
  function signerByRole(signers, role) {
    var list = Array.isArray(signers) ? signers : [];
    for (var i = 0; i < list.length; i++) if (list[i] && list[i].role === role) return list[i];
    return null;
  }
  // Which signer a block label belongs to, across every template
  // shape in the system: Seller 1 / SELLER / Seller Signature /
  // ASSIGNEE / seller acknowledgment = seller1; Seller 2 = seller2;
  // BUYER / Buyer Authorized Signature / ASSIGNOR = Paula's buyer
  // line. Line-start labels only — a sentence mentioning a party
  // never opens a block.
  function blockRole(line) {
    var t = String(line || '').replace(/\*\*/g, '').trim();
    if (/^(?:SELLER|Seller)\s*2\s*:/.test(t)) return 'seller2';
    if (/^(?:SELLER|Seller)\s*1\s*:/.test(t)) return 'seller1';
    if (/^ACKNOWLEDGMENT OF RECEIPT BY SELLER\b/i.test(t)) return 'seller1';
    if (/^(?:Seller Signature)\s*:\s*$/.test(t)) return 'seller1';
    if (/^(?:ASSIGNEE|Assignee)(?:\s*\([^)]*\))?\s*:/.test(t)) return 'seller1';
    if (/^(?:SELLER|Seller)\s*:/.test(t)) return 'seller1';
    if (/^(?:Buyer Authorized Signature)\s*:/i.test(t)) return 'buyer';
    if (/^(?:ASSIGNOR|Assignor)\s*:/.test(t)) return 'buyer';
    if (/^(?:BUYER|Buyer)\s*:/.test(t)) return 'buyer';
    return '';
  }
  var SIG_TOKEN = function (role) { return '\u0002SIG:' + role + '\u0003'; };
  // Returns the agreement text with each SIGNED signer's signature
  // underscore replaced by a sentinel token (the HTML and PDF
  // renderers swap in the drawn image / typed signature) and their
  // date underscore replaced by the date they entered. Unsigned
  // signers, initials, and every word of the agreement are untouched.
  function applySignatures(text, signers) {
    var list = Array.isArray(signers) ? signers : [];
    if (!list.some(function (s) { return s && s.status === 'signed'; })) return String(text == null ? '' : text);
    var lines = String(text == null ? '' : text).replace(/\r\n/g, '\n').split('\n');
    // Signature blocks live after SIGNATURES & EXECUTION / IN WITNESS
    // WHEREOF when the template has one, so party labels at the top
    // of the agreement can never catch a signature. Templates with
    // neither (Ohio disclosure, Alabama assignment/notice) are
    // guarded by the short block window below instead.
    var start = 0;
    for (var i = 0; i < lines.length; i++) {
      if (/SIGNATURES\s*&\s*EXECUTION/i.test(lines[i]) || /IN WITNESS WHEREOF/i.test(lines[i])) { start = i; break; }
    }
    var current = '', currentAt = -99, placed = {};
    for (var n = start; n < lines.length; n++) {
      var line = lines[n];
      var role = blockRole(line);
      if (role) { current = role; currentAt = n; }
      if (n - currentAt > 8) current = '';
      if (/Initials\s*:/i.test(line)) continue; // initials are not captured — never fake them
      // A "Seller Signature: ____" line names its own signer.
      var selfRole = /^\s*(?:\*\*)?Seller Signature(?:\*\*)?\s*:\s*_{3,}/i.test(line) ? 'seller1' : '';
      // The Alabama notice signs off with a bare underscore line
      // right above Paula's Authorized Representative line.
      if (!selfRole && /^\s*_{6,}\s*$/.test(line) &&
          /Authorized Representative/.test(lines[n + 1] || '')) selfRole = 'buyer';
      var useRole = selfRole || current;
      var signer = useRole ? signerByRole(list, useRole) : null;
      if (!signer || signer.status !== 'signed') continue;
      if (!placed[useRole]) {
        var replaced = line.replace(
          /((?:Seller Signature|Signature|By)(?:\*\*)?\s*:\s*)_{3,}/i,
          function (m, label) { return label + SIG_TOKEN(useRole); });
        if (replaced === line && selfRole === 'buyer' && /^\s*_{6,}\s*$/.test(line)) {
          replaced = SIG_TOKEN(useRole);
        }
        if (replaced !== line) { lines[n] = line = replaced; placed[useRole] = true; }
      }
      if (signer.signedDate) {
        lines[n] = line.replace(/((?:Date|Received on)(?:\*\*)?\s*:\s*)_{3,}/i,
          function (m, label) { return label + formatSignedDate(signer.signedDate); });
      }
    }
    return lines.join('\n');
  }
  // Screen placement (Troy, Dec 11, 2026 1:47 PM ET screenshot):
  // Paula's tap-to-sign script FLOATING above the line on the
  // Command Center paper while Brenda/Kamal drawn signatures
  // crossed theirs. Cause: the stored canvas PNG carries big
  // transparent padding (tap script is centred in the box), and
  // height:52px/object-fit:contain rendered the whole padded
  // canvas, so the ink hovered. Same fix as the PDF renderer
  // (contract-pdf.js): trim to the ink, measure the letter
  // baseline from ink density (descender rows sparse, letter-body
  // rows dense), then sink the image by the below-baseline amount
  // so the baseline sits ON the rule and descenders cross it --
  // zero visible gap, not buried. Runs in the browser on the
  // rendered <img>; stored signature data is never touched.
  function fitSignatureImg(img) {
    if (!img || img.dataset.ccSigFitted) return;
    img.dataset.ccSigFitted = '1';
    function run() {
      try {
        var w = img.naturalWidth, h = img.naturalHeight;
        if (!w || !h) return;
        var cv = document.createElement('canvas'); cv.width = w; cv.height = h;
        var cx = cv.getContext('2d'); cx.drawImage(img, 0, 0);
        var px = cx.getImageData(0, 0, w, h).data;
        var rows = new Array(h).fill(0);
        var x0 = w, y0 = h, x1 = -1, y1 = -1;
        for (var y = 0; y < h; y++) for (var x = 0; x < w; x++) {
          var i = (y * w + x) * 4;
          if (px[i + 3] > 24 && (px[i] < 245 || px[i + 1] < 245 || px[i + 2] < 245)) {
            rows[y]++;
            if (x < x0) x0 = x; if (x > x1) x1 = x;
            if (y < y0) y0 = y; if (y > y1) y1 = y;
          }
        }
        if (x1 < 0) return;
        x0 = Math.max(0, x0 - 2); y0 = Math.max(0, y0 - 2);
        x1 = Math.min(w - 1, x1 + 2); y1 = Math.min(h - 1, y1 + 2);
        var iw = x1 - x0 + 1, ih = y1 - y0 + 1;
        // Baseline row within the trimmed ink (mirror of
        // contract-pdf.js signatureBaselineRow, sink capped 18%).
        var trows = rows.slice(y0, y1 + 1);
        var bot = ih - 1;
        while (bot > 0 && !trows[bot]) bot--;
        var peak = 1;
        for (var k = Math.floor(ih / 2); k < ih; k++) if (trows[k] > peak) peak = trows[k];
        var cap = Math.floor(ih * 0.18), base = bot;
        while (base > 0 && bot - base < cap && trows[base] < peak * 0.75) base--;
        var crop = document.createElement('canvas'); crop.width = iw; crop.height = ih;
        crop.getContext('2d').drawImage(cv, x0, y0, iw, ih, 0, 0, iw, ih);
        // Signing-fields list (Troy, Dec 11, 2026 2:08 PM ET live
        // verify): this is a boxed thumbnail in a table cell, NOT
        // paper. The paper fit sank it below its rule (negative
        // margin), so the next row's white background clipped the
        // bottoms, and the fixed 280px paper width ran past the
        // cell at phone width ("Paula Thom" cut off). Field mode:
        // ink-trimmed, capped 46px tall / 238px wide, max-width
        // 100% of its block box, height auto, ZERO margin -- the
        // whole signature always inside the box. Paper/sign/PDF
        // keep the baseline-on-the-rule sink below, untouched.
        var field = img.dataset.ccSig === 'field';
        var scale = field ? Math.min(46 / ih, 238 / iw) : Math.min(52 / ih, 280 / iw);
        img.src = crop.toDataURL('image/png');
        if (field) {
          img.style.width = (iw * scale).toFixed(1) + 'px';
          img.style.height = 'auto';
          img.style.maxWidth = '100%';
          img.style.maxHeight = '46px';
          img.style.margin = '0';
          img.style.objectFit = 'contain';
          return;
        }
        img.style.height = (ih * scale).toFixed(1) + 'px';
        img.style.width = (iw * scale).toFixed(1) + 'px';
        img.style.maxWidth = '280px';
        img.style.objectFit = 'fill';
        // Sink so the letter baseline rests on the rule; the
        // descenders below it cross the line like a real signature.
        img.style.marginBottom = (-((ih - 1 - base) * scale) - 1).toFixed(1) + 'px';
      } catch (e) { /* untrimmed image still shows; never break the paper */ }
    }
    if (img.complete && img.naturalWidth) run();
    else img.addEventListener('load', run, { once: true });
  }
  function fitSignatures(rootEl) {
    if (typeof document === 'undefined') return;
    var scope = rootEl && rootEl.querySelectorAll ? rootEl : document;
    var imgs = scope.querySelectorAll('img.cc-sig-img');
    for (var i = 0; i < imgs.length; i++) fitSignatureImg(imgs[i]);
  }
  // Every surface that renders signed paper gets the fit, even
  // ones that never call fitSignatures explicitly.
  if (typeof document !== 'undefined' && typeof MutationObserver !== 'undefined') {
    var sigObserver = new MutationObserver(function () { fitSignatures(document); });
    var startSigObserver = function () {
      if (document.body) sigObserver.observe(document.body, { childList: true, subtree: true });
      fitSignatures(document);
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', startSigObserver);
    else startSigObserver();
  }
  function signatureImgHtml(signer) {
    if (!signer) return '';
    var url = String(signer.signatureDataUrl || '');
    if (/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(url)) {
      return '<span style="display:inline-block;vertical-align:bottom;border-bottom:1px solid #111;padding:0 6px 0">' +
        '<img class="cc-sig-img" alt="Signature of ' + esc(signer.name || '') + '" src="' + url + '" ' +
        'style="display:block;height:52px;max-width:280px;object-fit:contain"></span>';
    }
    // No drawn image on the record: the typed legal name in signature
    // style, sitting on the rule (no bottom padding gap), never a
    // blank line pretending nobody signed.
    return '<span style="display:inline-block;vertical-align:bottom;border-bottom:1px solid #111;padding:0 10px 0;margin-bottom:-2px;line-height:0.95;' +
      'font-family:\'Segoe Script\',\'Brush Script MT\',cursive;font-size:24px">' +
      esc(signer.typedName || signer.name || '') + '</span>';
  }
  // The bold-styled paper WITH signatures on the lines.
  function renderSigned(text, signers) {
    var html = render(applySignatures(text, signers));
    return html.replace(/\u0002SIG:([a-z0-9]+)\u0003/g, function (m, role) {
      return signatureImgHtml(signerByRole(signers, role));
    });
  }
  // Audit section that rides under the signed paper (never instead
  // of signatures on the lines).
  function signatureRecordLines(doc) {
    var d = doc || {};
    var lines = ['ELECTRONIC SIGNATURE RECORD'];
    (Array.isArray(d.signers) ? d.signers : []).forEach(function (s) {
      lines.push(s.label + ': ' + s.name + ' — ' + (s.status === 'signed'
        ? 'signed ' + formatSignedDate(s.signedDate) + ' (recorded ' + s.signedAt + ')'
        : s.status === 'reserved' ? 'reserved — not yet signed' : 'not yet signed'));
    });
    if (d.id) lines.push('Document ID: ' + d.id);
    if (d.templateName) lines.push('Template: ' + d.templateName);
    if (d.propertyAddress) lines.push('Property: ' + d.propertyAddress);
    return lines;
  }

  var api = { render: render, stripTroySigner: stripTroySigner, paperTokens: paperTokens, splitTitle: splitTitle, headingsFor: headingsFor, css: CSS, esc: esc, formatSignedDate: formatSignedDate, applySignatures: applySignatures, renderSigned: renderSigned, signatureRecordLines: signatureRecordLines, signerByRole: signerByRole, blockRole: blockRole, fitSignatures: fitSignatures };
  root.CCContractStyle = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
