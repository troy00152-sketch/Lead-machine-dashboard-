// netlify/functions/cc-email-loi-template.js
// LOI EMAIL template for the Command Center (cc-email-loi-send.js).
// Pure data + pure functions — no keys, no I/O — so the regression suite
// can require it directly.
//
// COPY SOURCE — the approved Nov 13, 2026 pilot LOI email
// (~/workspace/playbook-system/dealbreeze-takeaways/loi-email-drafts-cumberland-2026-11-13/).
// The email carries the same terms as the PostGrid LOI letter
// (mail-loi-template.js) in plain-text email form. Keep the two in sync
// when the copy changes. The number is ALWAYS the lead's OPENING offer —
// the LAO the auto-pricing engine wrote (LAO = MAO x 0.70). MAO is the
// walk-to ceiling and is NEVER printed. Google Voice (860) 452-6497 is
// the ONLY callback number. NO home address anywhere in the email.
'use strict';

const { BRAND, PHONE, money, escHtml } = require('./mail-loi-template.js');

const SENDER_NAME = 'Direct Property Buyers';
const SENDER_EMAIL = 'offers@mail.directpropertybuyersllc.com';
const SENDING_DOMAIN = 'mail.directpropertybuyersllc.com';

// Warmup ramp for the dedicated sending domain — count SEND days only.
// Day 1 ≤50, day 2 ≤75, day 3 ≤100, day 4 ≤150, day 5 ≤200, day 6+ ≤300.
// Only while bounces stay under 2% and spam complaints are zero; any
// complaint or a bounce spike halves the cap (enforced by the caller).
const WARMUP_CAPS = [50, 75, 100, 150, 200, 300];
function warmupCapForDay(day) {
  if (!Number.isFinite(day) || day < 1) return WARMUP_CAPS[0];
  return WARMUP_CAPS[Math.min(day, WARMUP_CAPS.length) - 1];
}

function subjectFor(propertyAddress) {
  return `Cash Offer for ${propertyAddress}`;
}

/** Render the approved LOI email. Throws on a missing required variable —
 *  an email with a blank offer or address must never render, let alone send. */
function renderLoiEmail(vars) {
  const required = ['ownerName', 'propertyAddress', 'offerAmount', 'letterDate'];
  const merged = {
    phone: PHONE,
    closingDays: '14',
    reviewDays: '10',
    ...vars,
  };
  for (const k of required) {
    if (merged[k] === undefined || merged[k] === null || String(merged[k]).trim() === '') {
      throw new Error(`LOI email variable missing: ${k}`);
    }
  }
  const offer = money(merged.offerAmount);
  if (!offer) throw new Error('LOI email variable missing: offerAmount');

  const text = [
    BRAND,
    'We Buy Houses — Cash, As-Is',
    BRAND,
    PHONE,
    '',
    merged.letterDate,
    '',
    `Dear ${merged.ownerName},`,
    '',
    `We are local cash buyers, and we would like to buy your property at ${merged.propertyAddress}. This letter is our written intent to purchase it on the terms below — a real number, in writing, that you can hold us to during the review window.`,
    '',
    `OUR CASH OFFER: ${offer}`,
    `For the property at ${merged.propertyAddress}, sold as-is.`,
    '',
    `Purchase price: ${offer} (cash — no bank financing, no lender delays)`,
    'Condition: As-is. No repairs, no cleaning, no showings. Leave anything you don\'t want.',
    `Closing: On your timeline — as fast as ${merged.closingDays} days, or later if you need time. Closing through a licensed local title company.`,
    'Costs: We cover the standard closing costs. No commissions, no fees charged to you.',
    `Review window: This intent stays open for ${merged.reviewDays} days from the date above so you can review it with anyone you trust.`,
    '',
    'If the price works, the next step is simple: we put it in a standard purchase agreement so everything is in writing and reviewed by the title company before anything is final. If it doesn\'t work, no pressure at all — a quick call still helps us understand what would.',
    '',
    `Call us at ${PHONE} anytime. We are happy to answer questions with zero obligation.`,
    '',
    `${BRAND} — ${BRAND}`,
    '',
    'This letter of intent is a good-faith statement of proposed terms and is not a binding purchase contract. A binding agreement exists only when both parties sign a written purchase agreement. Offer figures are based on a review of comparable sales for the property as of the date above.',
    '',
  ].join('\n');

  // Email-safe HTML mirror of the same copy. Inline styles only, no
  // external assets, no images — nothing that hurts deliverability.
  const html = [
    '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">',
    `<title>${escHtml(subjectFor(merged.propertyAddress))}</title></head>`,
    '<body style="font-family: Georgia, \'Times New Roman\', serif; color: #1a2332; font-size: 14px; line-height: 1.55; margin: 0; padding: 24px;">',
    `<div style="border-bottom: 3px solid #0f2a4a; padding-bottom: 10px; margin-bottom: 20px;"><div style="font-family: Helvetica, Arial, sans-serif; font-size: 19px; font-weight: 800; color: #0f2a4a;">${escHtml(BRAND)}<br><span style="font-size: 10px; font-weight: 600; color: #b8892e; letter-spacing: 2px;">WE BUY HOUSES — CASH, AS-IS</span></div>`,
    `<div style="font-family: Helvetica, Arial, sans-serif; font-size: 11px; color: #44506a; margin-top: 6px;">${escHtml(BRAND)} · ${escHtml(PHONE)}</div></div>`,
    `<div>${escHtml(merged.letterDate)}</div>`,
    `<p>Dear ${escHtml(merged.ownerName)},</p>`,
    `<p>We are local cash buyers, and we would like to buy your property at <strong>${escHtml(merged.propertyAddress)}</strong>. This letter is our written intent to purchase it on the terms below — a real number, in writing, that you can hold us to during the review window.</p>`,
    `<div style="border: 2px solid #0f2a4a; border-radius: 8px; padding: 16px 20px; margin: 20px 0; background: #f4f7fb;"><div style="font-family: Helvetica, Arial, sans-serif; font-size: 10px; letter-spacing: 2px; text-transform: uppercase; color: #44506a;">Our Cash Offer</div><div style="font-family: Helvetica, Arial, sans-serif; font-size: 26px; font-weight: 800; color: #0f2a4a; margin: 2px 0;">${escHtml(offer)}</div><div>For the property at ${escHtml(merged.propertyAddress)}, sold as-is.</div></div>`,
    '<table style="border-collapse: collapse; width: 100%; margin: 14px 0 6px;">',
    `<tr><td style="padding: 6px 10px; border-bottom: 1px solid #d8dee9; font-family: Helvetica, Arial, sans-serif; font-size: 11px; font-weight: 700; color: #0f2a4a; width: 34%;">PURCHASE PRICE</td><td style="padding: 6px 10px; border-bottom: 1px solid #d8dee9;">${escHtml(offer)} (cash — no bank financing, no lender delays)</td></tr>`,
    `<tr><td style="padding: 6px 10px; border-bottom: 1px solid #d8dee9; font-family: Helvetica, Arial, sans-serif; font-size: 11px; font-weight: 700; color: #0f2a4a;">CONDITION</td><td style="padding: 6px 10px; border-bottom: 1px solid #d8dee9;">As-is. No repairs, no cleaning, no showings. Leave anything you don\'t want.</td></tr>`,
    `<tr><td style="padding: 6px 10px; border-bottom: 1px solid #d8dee9; font-family: Helvetica, Arial, sans-serif; font-size: 11px; font-weight: 700; color: #0f2a4a;">CLOSING</td><td style="padding: 6px 10px; border-bottom: 1px solid #d8dee9;">On your timeline — as fast as ${escHtml(merged.closingDays)} days, or later if you need time. Closing through a licensed local title company.</td></tr>`,
    `<tr><td style="padding: 6px 10px; border-bottom: 1px solid #d8dee9; font-family: Helvetica, Arial, sans-serif; font-size: 11px; font-weight: 700; color: #0f2a4a;">COSTS</td><td style="padding: 6px 10px; border-bottom: 1px solid #d8dee9;">We cover the standard closing costs. No commissions, no fees charged to you.</td></tr>`,
    `<tr><td style="padding: 6px 10px; border-bottom: 1px solid #d8dee9; font-family: Helvetica, Arial, sans-serif; font-size: 11px; font-weight: 700; color: #0f2a4a;">REVIEW WINDOW</td><td style="padding: 6px 10px; border-bottom: 1px solid #d8dee9;">This intent stays open for ${escHtml(merged.reviewDays)} days from the date above so you can review it with anyone you trust.</td></tr>`,
    '</table>',
    '<p>If the price works, the next step is simple: we put it in a standard purchase agreement so everything is in writing and reviewed by the title company before anything is final. If it doesn\'t work, no pressure at all — a quick call still helps us understand what would.</p>',
    `<p>Call us at <strong>${escHtml(PHONE)}</strong> anytime. We are happy to answer questions with zero obligation.</p>`,
    `<p>${escHtml(BRAND)} — ${escHtml(BRAND)}</p>`,
    '<p style="margin-top: 30px; font-size: 10px; color: #6a7590; line-height: 1.5; border-top: 1px solid #d8dee9; padding-top: 10px;">This letter of intent is a good-faith statement of proposed terms and is not a binding purchase contract. A binding agreement exists only when both parties sign a written purchase agreement. Offer figures are based on a review of comparable sales for the property as of the date above.</p>',
    '</body></html>',
  ].join('\n');

  return { subject: subjectFor(merged.propertyAddress), text, html };
}

module.exports = {
  BRAND, PHONE, SENDER_NAME, SENDER_EMAIL, SENDING_DOMAIN,
  WARMUP_CAPS, warmupCapForDay, subjectFor, renderLoiEmail, money,
};
