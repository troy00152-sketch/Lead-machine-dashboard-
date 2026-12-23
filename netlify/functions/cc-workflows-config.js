// netlify/functions/cc-workflows-config.js
// Data module: the five market SMS workflows, encoded EXACTLY as captured
// from HighLevel on 2026-11-16 (see ~/workspace/standalone-build/
// hl-workflow-steps.md). This is the mirror source for the Phase 3
// workflow engine — change HL first, then change this to match.
//
// Shared structure (identical across all five markets):
//   Trigger: market tag added
//   -> Create Opportunity (Pipeline: Lead, Stage: New Lead, value 0,
//      status Open, source = per-market opportunitySource)
//   -> Drip Mode: 300 per day (batch 300, interval 1 day)
//   -> Wait: advance window, resume Mon–Sat 11:00 AM–5:00 PM
//      America/New_York (account timezone in HL)
//   -> Drip Mode: batch 1, interval 1 minute
//   -> If/Else "Is Active lead?": proceeds only if the contact carries at
//      least one of activeLeadTags, else END. (Quirk preserved from HL:
//      'bad-number' is itself one of the gate tags — a bad-number-only
//      contact passes this gate and is then stopped by the per-path
//      bad-number guard below, exactly as in HL.)
//   -> Remove Assigned User -> Assign round-robin (5 users, equally)
//   -> Random Split A–E, 20% each
//   -> Per-path guard: if contact has 'bad-number' tag -> END (no send)
//   -> ONE first-text SMS (per-path body below) -> END
//
// Dec 12, 2026 (Troy): NO company name / "Buyers" in any first text
// — spam-like word. Opens first-name only: "Hi {{first_name}}, Alex.
// I came across..." Enforced by scanTemplate in cc-workflows-store.
//
// First-text bodies are verbatim from HL with placeholders normalized to
// {{first_name}} / {{address1}} / {{city}} — EXCEPT paths B and D.
// Nov 28, 2026: the B ("talk numbers") and D ("sell as-is / no fix-up
// needed") bodies were blocked by the carrier spam filter on ~45% of
// Carolina sends while the Riley soft opener delivered clean, so B and
// D now use that opener with each path's own name. HighLevel's copies
// still carry the old B/D bodies (HL is Draft, not sending); if HL
// ever resumes, update them there too.
//
// FLORIDA: HL's own controls disagree (Wait resumes Mon–Fri, Settings
// window is Tue–Sat). Per the build plan we do NOT replicate that —
// Florida uses Mon–Sat 11:00–17:00 in both controls, Troy's standing
// Mon–Sat rule.
'use strict';

const WAIT_WINDOW = {
  timezone: 'America/New_York',
  days: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'], // Sun off
  start: '11:00',
  end: '17:00',
};

const ACTIVE_LEAD_TAGS = ['lead - cold call', 'lead - ppl', 'lead - sms', 'bad-number'];

// Alabama (Birmingham) send window — Dec 3, 2026: SAME Mon–Sat 11:00–
// 17:00 hours as every market, but in America/Chicago (Birmingham is
// Central; Alabama calling hours are 8 AM–8 PM, no Sundays/holidays —
// PSC rule 770-X-5-.31). cc-workflow-engine windowOpen evaluates the
// window in window.timezone; without that patch this would silently run
// on ET (11:00–17:00 ET = 10:00–16:00 CT).
const AL_WAIT_WINDOW = {
  timezone: 'America/Chicago',
  days: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'], // Sun off
  start: '11:00',
  end: '17:00',
};

// Seller follow-ups (Troy, Dec 15, 2026): Day 30/60/90/120/150/180 after the
// FIRST text, active markets only. Same rules as first texts: first
// name + Alex, no company / "Buyers", opt-out line appended at render.
// The engine shares the market's daily drip cap + Mon-Sat 11-5 window
// and excludes sealed/DNC/bad-number/replied/booked sellers.
const FOLLOW_UPS = [
  { day: 30, text: "Hi {{first_name}}, Alex again. Just circling back on {{address1}} — open to a quick chat about it?" },
  { day: 60, text: "Hi {{first_name}}, Alex. Still thinking about {{address1}} on my end. Would a quick call this week work?" },
  { day: 90, text: "Hi {{first_name}}, Alex. Checking back on {{address1}} — want me to close the loop, or is a quick chat worth it?" },
  { day: 120, text: "Hi {{first_name}}, Alex. Checking back on {{address1}} — has anything changed on your end?" },
  { day: 150, text: "Hi {{first_name}}, Alex. Still open to a quick chat about {{address1}}, or should I leave it alone?" },
  { day: 180, text: "Hi {{first_name}}, Alex. Final check-in from me on {{address1}} — if timing ever changes, just reply here." },
]; // stops after Day 180 unless Troy says more
function followUps() { return JSON.parse(JSON.stringify(FOLLOW_UPS)); }

function market(cfg) {
  return Object.assign(
    {
      pipeline: 'Lead',
      stage: 'New Lead',
      opportunityValue: 0,
      opportunityStatus: 'Open',
      dripPerDay: 300,
      dripBatch: { size: 300, intervalDays: 1 },
      sendDrip: { batchSize: 1, intervalMinutes: 1 },
      window: WAIT_WINDOW,
      settingsWindow: WAIT_WINDOW, // Settings-tab time window (same Mon–Sat 11–5)
      activeLeadTags: ACTIVE_LEAD_TAGS.slice(),
      activeLeadGate:
        'Proceed only if contact has at least one of activeLeadTags; otherwise END.',
      badNumberGuard: {
        tag: 'bad-number',
        appliesToPaths: ['A', 'B', 'C', 'D', 'E'],
        action: 'end', // guard sits before EVERY path's SMS send
      },
      split: { type: 'random', paths: { A: 20, B: 20, C: 20, D: 20, E: 20 } },
      allowReentry: true,
      allowMultipleOpportunities: false,
      stopOnResponse: false,
      followUps: [],
      markAsRead: true,
    },
    cfg
  );
}

const PATH_C =
  "{{first_name}}, quick question — is {{address1}} still yours? I may have a way to take it off your hands with no hassle.";
const PATH_E =
  "{{first_name}}, {{address1}} came across my desk — it fits what we're working on in your area. Open to a quick chat about it?";

const WORKFLOWS = {
  indianapolis: market({
    id: 'indianapolis',
    name: 'Indianapolis sms',
    tag: 'indianapolis sms',
    opportunitySource: 'Indianapolis SMS',
    hlWorkflowId: '815cb6dc-fca0-4aa4-b36a-a27297b80b59',
    hlFromNumber: '+14632783964', // HL LC number — reference only, Telnyx pool replaces it
    telnyxMarket: 'indianapolis',
    followUps: followUps(),
    firstTexts: {
      A: "Hi {{first_name}}, Alex. I came across {{address1}} and wanted to see if you'd be open to a quick chat about it.",
      B: "Hey {{first_name}}, Jordan here. I came across {{address1}} and wanted to see if you'd be open to a quick chat about it.",
      C: PATH_C,
      D: "Hi {{first_name}}, Morgan here — I came across {{address1}} and wanted to see if you'd be open to a quick chat about it.",
      E: PATH_E,
    },
  }),

  carolina: market({
    id: 'carolina',
    name: 'Carolina sms',
    tag: 'carolina sms',
    opportunitySource: 'carolina sms',
    hlWorkflowId: 'a8605341-a779-4c16-bba2-a656c0f82691',
    hlFromNumber: '+19803721662',
    telnyxMarket: 'carolina',
    followUps: followUps(),
    firstTexts: {
      A: "Hi {{first_name}}, Riley. I came across {{address1}} and wanted to see if you'd be open to a quick chat about it.",
      B: "Hey {{first_name}}, Avery here. I came across {{address1}} and wanted to see if you'd be open to a quick chat about it.",
      C: PATH_C,
      D: "Hi {{first_name}}, Casey here — I came across {{address1}} and wanted to see if you'd be open to a quick chat about it.",
      E: PATH_E,
    },
  }),

  kansascity: market({
    id: 'kansascity',
    name: 'Kansas City sms',
    tag: 'kansas city sms',
    opportunitySource: 'kansas city sms',
    hlWorkflowId: '73594bc6-9c95-4f83-b3ba-b701d2b84d60',
    hlFromNumber: '+18167205099',
    telnyxMarket: 'kansascity',
    firstTexts: {
      A: "Hi {{first_name}}, Casey. I came across {{address1}} and wanted to see if you'd be open to a quick chat about it.",
      B: "Hey {{first_name}}, Morgan here. I came across {{address1}} and wanted to see if you'd be open to a quick chat about it.",
      C: PATH_C,
      D: "Hi {{first_name}}, Jordan here — I came across {{address1}} and wanted to see if you'd be open to a quick chat about it.",
      E: PATH_E,
    },
  }),

  cleveland: market({
    id: 'cleveland',
    name: 'Cleveland sms',
    tag: 'oh sms', // HL trigger tag really is "oh sms", not "cleveland sms"
    opportunitySource: 'oh sms',
    hlWorkflowId: '1df10762-aea3-41a2-a9cc-ffeade5a3b8c',
    hlFromNumber: '+12165288706',
    telnyxMarket: 'cleveland',
    firstTexts: {
      A: "Hi {{first_name}}, Jordan. I came across {{address1}} and wanted to see if you'd be open to a quick chat about it.",
      B: "Hey {{first_name}}, Casey here. I came across {{address1}} and wanted to see if you'd be open to a quick chat about it.",
      C: PATH_C,
      D: "Hi {{first_name}}, Parker here — I came across {{address1}} and wanted to see if you'd be open to a quick chat about it.",
      E: PATH_E,
    },
  }),

  florida: market({
    id: 'florida',
    name: 'FLORIDA SMS',
    tag: 'florida sms',
    opportunitySource: 'florida sms',
    hlWorkflowId: 'f9789909-4ac3-4f37-8d11-655e8ef50cf3',
    hlFromNumber: '+19043952638',
    telnyxMarket: 'florida',
    followUps: followUps(), // Florida ACTIVE again Dec 19, 2026 — active markets carry the 30-180 cadence (was [] while inactive; Dec 22 double-check)
    // NOTE: window/settingsWindow stay Mon–Sat (shared WAIT_WINDOW) on
    // purpose — HL Florida's Mon–Fri Wait vs Tue–Sat Settings mismatch is
    // an HL inconsistency, not a rule. See header comment.
    firstTexts: {
      A: "Hi {{first_name}}, Avery. I came across {{address1}} and wanted to see if you'd be open to a quick chat about it.",
      B: "Hey {{first_name}}, Taylor here. I came across {{address1}} and wanted to see if you'd be open to a quick chat about it.",
      C: PATH_C,
      D: "Hi {{first_name}}, Riley here — I came across {{address1}} and wanted to see if you'd be open to a quick chat about it.",
      E: PATH_E,
    },
  }),

  alabama: market({
    id: 'alabama',
    name: 'Alabama sms',
    tag: 'alabama sms',
    opportunitySource: 'alabama sms',
    hlWorkflowId: null, // CC-native — no HighLevel workflow (Troy is cancelling HL)
    hlFromNumber: null, // Telnyx 205 pool replaces it — fill after purchase
    telnyxMarket: 'alabama',
    followUps: followUps(),
    // Drip: 500/day — RESOLVED Dec 3, 2026 per Troy's standing never-dry
    // re-lock (500/day Mon–Sat 11 AM–5 PM Central), applied by the
    // bot-patch deploy-readiness task. Staged value was 100/day (plan §6
    // proposal, pending Troy's §7 decision); superseded by the 500/day
    // order. NOTE: main's live markets still read 300 in this file —
    // the Dec 3 ~2:23 PM 500/day raise is not visible here — so confirm
    // the 500/day figure with Troy if the deploy order is ever re-cut.
    dripPerDay: 500,
    dripBatch: { size: 500, intervalDays: 1 },
    window: AL_WAIT_WINDOW,
    settingsWindow: AL_WAIT_WINDOW,
    firstTexts: {
      A: "Hi {{first_name}}, Riley. I came across {{address1}} and wanted to see if you'd be open to a quick chat about it.",
      B: "Hey {{first_name}}, Avery here. I came across {{address1}} and wanted to see if you'd be open to a quick chat about it.",
      C: PATH_C,
      D: "Hi {{first_name}}, Casey here — I came across {{address1}} and wanted to see if you'd be open to a quick chat about it.",
      E: PATH_E,
    },
  }),
};

function getWorkflow(id) {
  return WORKFLOWS[id] || null;
}

// ---- "Custom Bot Reply" workflows (Nov 27, P0-3 partial) ----
// HighLevel holds six Published "Custom Bot Reply" workflows — the
// live bot hook that replies to inbound SMS, one per market. There is
// no mirror of them in the Command Center (the engine only runs the
// five market SMS workflows above), so they are represented here as
// READ-ONLY rows: the list shows them as live in HighLevel, with no
// edit / publish / duplicate controls anywhere. HL workflow ids are
// from the Nov 27 mirror audit (~/workspace/
// hl-mirror-audit-2026-11-27.md).
//
// REMAINING GAP (documented, not built): there is NO visual workflow
// builder that can clone an arbitrary HL trigger/action graph — HL's
// workflow definitions have no status-update or definition-read
// operation in the API catalog (see cc-workflows-api.js), so the five
// market shapes above + these six read-only bot-reply rows are the
// supported set. Editing a bot-reply workflow happens in HighLevel.
// Dec 10, 2026 (Troy: CC only) — the bot rows are the REAL Command
// Center bot (cc-bot-runner on inbound SMS), one per active market,
// Birmingham included. Status is NOT hardcoded here:
// cc-workflows-api reads the live cc-bot-config (ashley.on / mode)
// on every list. Inactive markets get no bot row — the bot does not
// run there — and their SMS workflows display INACTIVE.
const ACTIVE_MARKETS = ['indianapolis', 'carolina', 'alabama', 'florida']; // florida/Jacksonville ACTIVE Dec 19, 2026 (Troy reopened; 5x904 pool, window 11-5 ET queue)
// Dec 18, 2026 audit (Florida Sent 5 / Replies 7 while INACTIVE):
// INACTIVE was DISPLAY-ONLY — cc-workflows-api/workflows.html derived
// it from ACTIVE_MARKETS, but the engine only checked draft/published,
// and a seed with no stored override resolves 'published'. A queued
// Florida/KC/Cleveland enrollment therefore still sent first texts
// under an INACTIVE pill. These seed markets are now a hard send gate
// in the engine (enroll + tick + retry) and revival/nurture, not just
// a label. Builder-created workflows on an active market's sender pool
// are unaffected; anything riding an inactive market's pool is gated.
const INACTIVE_MARKETS = ['kansascity', 'cleveland'];
function marketKeyOf(workflowOrMarket) {
  if (!workflowOrMarket) return '';
  if (typeof workflowOrMarket === 'string') return workflowOrMarket.trim().toLowerCase();
  return String(workflowOrMarket.telnyxMarket || workflowOrMarket.market || workflowOrMarket.id || '').trim().toLowerCase();
}
function isInactiveMarket(workflowOrMarket) {
  return INACTIVE_MARKETS.includes(marketKeyOf(workflowOrMarket));
}
function isActiveMarket(workflowOrMarket) {
  return ACTIVE_MARKETS.includes(marketKeyOf(workflowOrMarket));
}
const BOT_REPLY_WORKFLOWS = [
  { id: 'bot-reply-indianapolis', market: 'indianapolis', name: 'Command Center Bot Reply — Indianapolis', trigger: 'Inbound SMS', kind: 'bot-reply', readOnly: true },
  { id: 'bot-reply-carolina', market: 'carolina', name: 'Command Center Bot Reply — Carolina', trigger: 'Inbound SMS', kind: 'bot-reply', readOnly: true },
  { id: 'bot-reply-alabama', market: 'alabama', name: 'Command Center Bot Reply — Birmingham', trigger: 'Inbound SMS', kind: 'bot-reply', readOnly: true },
  { id: 'bot-reply-florida', market: 'florida', name: 'Command Center Bot Reply — Jacksonville', trigger: 'Inbound SMS', kind: 'bot-reply', readOnly: true },
];
function workflowByTag(tag) {
  const t = String(tag || '').trim().toLowerCase();
  for (const w of Object.values(WORKFLOWS)) {
    if (w.tag.toLowerCase() === t) return w;
  }
  return null;
}
// Fill {{first_name}} / {{address1}} / {{city}} from a contact-ish object
// ({firstName|first_name, address1, city}). Missing values become ''.
function renderTemplate(tpl, contact) {
  const c = contact || {};
  const vals = {
    first_name: c.first_name || c.firstName || '',
    address1: c.address1 || c.address || '',
    city: c.city || '',
  };
  const body = String(tpl).replace(/\{\{(first_name|address1|city)\}\}/g, (m, k) => String(vals[k] || ''));
  // A2P opt-out line on EVERY first text (Troy, Nov 25: "put reply out").
  // OUT is a recognized opt-out keyword in cc-bot-hook (seals the enrollment).
  return /opt out/i.test(body) ? body : body + ' Reply OUT to opt out.';
}
function renderFirstText(workflowId, path, contact) {
  const w = getWorkflow(workflowId);
  if (!w) throw new Error('Unknown workflow: ' + workflowId);
  const tpl = w.firstTexts[String(path || '').toUpperCase()];
  if (!tpl) throw new Error('Unknown path ' + path + ' for workflow ' + workflowId);
  return renderTemplate(tpl, contact);
}
function renderFollowUp(workflowId, day, contact) {
  const w = getWorkflow(workflowId);
  if (!w) throw new Error('Unknown workflow: ' + workflowId);
  const step = (w.followUps || []).find((f) => f.day === Number(day));
  if (!step) throw new Error('Unknown follow-up day ' + day + ' for workflow ' + workflowId);
  return renderTemplate(step.text, contact);
}

// `market` is exported for cc-workflows-store.js: the workflow builder
// builds NEW workflow definitions from the same shared structure.
module.exports = { WORKFLOWS, BOT_REPLY_WORKFLOWS, ACTIVE_MARKETS, INACTIVE_MARKETS, isInactiveMarket, isActiveMarket, WAIT_WINDOW, ACTIVE_LEAD_TAGS, FOLLOW_UPS, getWorkflow, workflowByTag, renderFirstText, renderFollowUp, renderTemplate, market };
