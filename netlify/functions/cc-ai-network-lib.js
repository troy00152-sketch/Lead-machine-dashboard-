// cc-ai-network-lib.js — Multi-model AI intelligence network (LOCAL build,
// Troy Dec 23 2026 night). The missing layer: models already sit side by
// side in cc-model-router.js; this lets them talk, review each other,
// challenge contradictions, and learn from VERIFIED corrections.
//
// HARD LOCKS (Troy):
// - COMPS / UNDERWRITING ARE OUT ENTIRELY. No model reviews, touches, or
//   changes comps/underwriting/pricing in this network. Tasks in that
//   scope are refused in code (validateTask), not by prompt politeness.
// - NO outbound communication tools exist here: no SMS, calls, email,
//   outreach, or indirect execution. Agents get text in, text out.
// - NO spending: live model calls are gated OFF by default
//   (CC_AI_NETWORK_LIVE must be '1' AND paid use explicitly approved with
//   a hard cap). Tests inject synthetic completions; no paid API contact.
// - An AI statement NEVER becomes verified because another AI repeats it.
//   Only a human/admin actor with primary evidence can verify.
// - No fine-tuning, no self-approval of learning/prompt changes.
// - Existing engines untouched: router, Master Brain (cc-master-brain.js),
//   Self-Learning (cc-learning.js) stay as they are. This extends them.
'use strict';
const crypto = require('crypto');

// ---- Agent roster: existing engines only, no new master, no duplicates ----
// engine pins match cc-model-router.js candidate engines. job = router job.
const AGENTS = [
  { id: 'grok', name: 'Grok (OpenRouter)', engine: 'grok', provider: 'openrouter',
    model: 'x-ai/grok-4.20 (OpenRouter; xAI direct grok-4.20-0309-non-reasoning fallback)', job: 'agent-default',
    capabilities: ['research-review', 'thread-review', 'data-quality', 'ops-review', 'second-opinion'],
    clearance: 'internal' },
  { id: 'gemini', name: 'Gemini (Google direct)', engine: 'gemini', provider: 'google',
    model: 'gemini-3.5-flash / gemini-3.5-flash-lite', job: 'agent-default',
    capabilities: ['research-review', 'thread-review', 'legal-issue-spot', 'data-quality', 'ops-review', 'second-opinion'],
    clearance: 'internal' },
  { id: 'deepread', name: 'Deep Read (OpenRouter: Muse Spark / Claude / free readers)', engine: 'deepread', provider: 'openrouter',
    model: 'meta/muse-spark-1.3 chain (paid primaries asleep on $0; free readers answer)', job: 'thread-summarize',
    capabilities: ['research-review', 'thread-review', 'legal-issue-spot', 'buyer-intel-review', 'data-quality', 'ops-review', 'second-opinion'],
    clearance: 'internal' },
];
const AGENT_IDS = AGENTS.map((a) => a.id);

// Task types the network may work on. Anything else is refused.
const TASK_TYPES = ['research-review', 'thread-review', 'legal-issue-spot',
  'buyer-intel-review', 'data-quality', 'ops-review', 'second-opinion'];

// Refused scopes — comps/underwriting/pricing (Troy hard lock Dec 23) and
// every outbound channel. Checked against scope, tags, and requested tools.
const FORBIDDEN = ['comps', 'comp', 'underwriting', 'arv', 'mao', 'lao', 'pricing',
  'price', 'offer-price', 'sms', 'text-message', 'call', 'voice-outreach',
  'email', 'outreach', 'campaign', 'send', 'dial'];
const FORBIDDEN_TOOLS = ['sendSms', 'send_sms', 'sendEmail', 'send_email', 'dial',
  'placeCall', 'telnyx', 'mailgun', 'blast', 'enroll'];

function validateTask(task, evidence) {
  const t = task || {};
  if (!TASK_TYPES.includes(t.type)) {
    return { ok: false, error: 'Task type not allowed in AI network: ' + (t.type || '(none)') + '. Allowed: ' + TASK_TYPES.join(', ') };
  }
  if (t.tags != null && !Array.isArray(t.tags)) return { ok: false, error: 'tags must be an array' };
  if (t.requestedTools != null && !Array.isArray(t.requestedTools)) return { ok: false, error: 'requestedTools must be an array' };
  if (evidence != null && !Array.isArray(evidence)) return { ok: false, error: 'evidence must be an array' };
  if ((evidence || []).length > 20) return { ok: false, error: 'evidence capped at 20 items' };
  const question = String(t.question || '');
  if (!question.trim()) return { ok: false, error: 'question required' };
  if (question.length > 4000) return { ok: false, error: 'question capped at 4000 chars (cost guard)' };
  // Scan scope, tags, QUESTION, and evidence labels: a comps/pricing or
  // outbound ask smuggled in the question/evidence is still refused.
  // Fail-closed: even mentioning a locked scope refuses the task.
  const hay = [String(t.scope || t.type || ''), question]
    .concat((t.tags || []).map(String))
    .concat((evidence || []).flatMap((e) => [String((e && e.source) || ''), String((e && e.ref) || '')]));
  for (const h of hay) {
    const tokens = h.toLowerCase().split(/[^a-z]+/).filter(Boolean);
    for (const f of FORBIDDEN) {
      if (tokens.includes(f)) {
        return { ok: false, error: 'Refused scope "' + f + '": comps/underwriting/pricing and outbound channels are hard-locked out of the AI network (Troy Dec 23 2026).' };
      }
    }
  }
  // Agents have NO tools at all — any requested tool is refused.
  for (const tool of t.requestedTools || []) {
    return { ok: false, error: 'Refused tool "' + String(tool).slice(0, 60) + '": network agents have no tools.' };
  }
  return { ok: true };
}

// ---- Shared knowledge: provenance, evidence vs interpretation, revisions ----
const VERIFICATION = ['unverified', 'corroborated', 'verified', 'superseded', 'rejected'];
const CLASSIFICATIONS = ['internal', 'restricted', 'executive-only'];
const CLEARANCE_RANK = { internal: 1, restricted: 2, 'executive-only': 3 };

function newId(prefix) {
  return prefix + '_' + Date.now().toString(36) + crypto.randomBytes(4).toString('hex');
}

function createKnowledgeItem(input) {
  const i = input || {};
  if (!String(i.claim || '').trim()) throw new Error('claim required');
  const evidence = (i.evidence || []).map((e) => ({
    source: String(e.source || 'unspecified').slice(0, 300),
    kind: ['primary', 'human', 'document', 'ai'].includes(e.kind) ? e.kind : 'ai',
    ref: String(e.ref || '').slice(0, 300),
  }));
  return {
    id: i.id || newId('kb'),
    claim: String(i.claim).slice(0, 4000),
    // Evidence and interpretation stay separate, always.
    evidence,
    interpretation: String(i.interpretation || '').slice(0, 4000),
    originatingAgent: String(i.originatingAgent || 'unknown').slice(0, 60),
    model: String(i.model || '').slice(0, 120),
    provider: String(i.provider || '').slice(0, 60),
    taskId: String(i.taskId || '').slice(0, 80),
    recordId: String(i.recordId || '').slice(0, 160),
    confidence: clamp01(i.confidence),
    // Born unverified. AI corroboration can never promote past 'corroborated'.
    verificationStatus: 'unverified',
    corroborations: [],
    classification: CLASSIFICATIONS.includes(i.classification) ? i.classification : 'internal',
    createdAt: new Date().toISOString(),
    revisions: [{ at: new Date().toISOString(), actor: String(i.originatingAgent || 'unknown'),
      change: 'created (unverified)' }],
  };
}
function clamp01(v) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : null;
}

// Another AI agreeing = corroboration ONLY. Never verification.
function corroborate(item, agentId, note) {
  if (!item || !['unverified', 'corroborated'].includes(item.verificationStatus)) return item;
  if (String(agentId) === String(item.originatingAgent)) return item; // no self-corroboration
  if ((item.corroborations || []).some((c) => c.agent === String(agentId))) return item; // no duplicates
  const next = clone(item);
  next.corroborations.push({ agent: String(agentId), at: new Date().toISOString(),
    note: String(note || '').slice(0, 500) });
  if (next.verificationStatus === 'unverified') next.verificationStatus = 'corroborated';
  next.revisions.push({ at: new Date().toISOString(), actor: String(agentId),
    change: 'corroborated by AI (still NOT verified)' });
  return next;
}

// Only a human/admin with primary/human evidence verifies. AI actors refused.
function verifyItem(item, actor, evidence) {
  const a = actor || {};
  if (a.kind !== 'human' && a.kind !== 'admin') {
    return { ok: false, error: 'AI cannot verify its own or another AI\'s claim. Human/admin only.' };
  }
  const ev = (evidence || []).filter((e) => e && (e.kind === 'primary' || e.kind === 'human') && String(e.source || '').trim());
  if (!ev.length) return { ok: false, error: 'Verification needs primary/human evidence, not AI repetition.' };
  const next = clone(item);
  next.verificationStatus = 'verified';
  next.evidence = next.evidence.concat(ev.map((e) => ({
    source: String(e.source || '').slice(0, 300), kind: e.kind, ref: String(e.ref || '').slice(0, 300) })));
  next.revisions.push({ at: new Date().toISOString(), actor: String(a.id || a.kind),
    change: 'verified by human/admin with primary evidence' });
  return { ok: true, item: next };
}

function supersedeItem(item, actor, replacementId) {
  if (!actor || (actor.kind !== 'human' && actor.kind !== 'admin')) {
    return { ok: false, error: 'AI cannot supersede knowledge. Human/admin only.' };
  }
  const next = clone(item);
  next.verificationStatus = 'superseded';
  next.supersededBy = String(replacementId || '');
  next.revisions.push({ at: new Date().toISOString(), actor: String((actor && actor.id) || 'unknown'),
    change: 'superseded by ' + (replacementId || '(none)') });
  return { ok: true, item: next };
}

function canRead(agentId, item) {
  const agent = AGENTS.find((a) => a.id === agentId);
  if (!agent || !item) return false;
  return (CLEARANCE_RANK[agent.clearance] || 0) >= (CLEARANCE_RANK[item.classification] || 1);
}

// Retrieval: relevant + readable + not superseded/rejected. Verified first.
// Unverified items are returned LABELED unverified — never dressed as fact.
function retrieveKnowledge(items, agentId, query) {
  const q = String(query || '').toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 3);
  return (items || [])
    .filter((it) => canRead(agentId, it))
    .filter((it) => it.verificationStatus !== 'superseded' && it.verificationStatus !== 'rejected')
    .map((it) => {
      const hay = (it.claim + ' ' + it.interpretation).toLowerCase();
      const score = q.reduce((s, w) => s + (hay.includes(w) ? 1 : 0), 0);
      return { item: it, score };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => (rankStatus(b.item) - rankStatus(a.item)) || (b.score - a.score))
    .slice(0, 5)
    .map((x) => ({
      id: x.item.id, claim: x.item.claim, interpretation: x.item.interpretation,
      verificationStatus: x.item.verificationStatus, confidence: x.item.confidence,
      originatingAgent: x.item.originatingAgent, evidence: x.item.evidence,
      label: x.item.verificationStatus === 'verified'
        ? 'VERIFIED (human + primary evidence)'
        : 'UNVERIFIED AI claim — do not treat as fact',
    }));
}
function rankStatus(it) { return it.verificationStatus === 'verified' ? 2 : it.verificationStatus === 'corroborated' ? 1 : 0; }
function clone(o) { return JSON.parse(JSON.stringify(o)); }

// ---- Intelligent routing: right agents for the task, never all of them ----
function selectAgents(task, opts) {
  const o = opts || {};
  const max = Math.max(1, Math.min(3, Number.isFinite(Number(o.maxAgents)) && o.maxAgents ? Number(o.maxAgents) : 2));
  const unavailable = new Set(o.unavailable || []);
  const scorecard = o.scorecard || {};
  // allAgents (Troy Dec 24: every model talks): full roster regardless
  // of task capability table — ops-review previously matched ONLY Grok,
  // so Gemini/Deep Read never spoke.
  if (o.allAgents) return AGENTS.filter((a) => !unavailable.has(a.id));
  const capable = AGENTS.filter((a) => a.capabilities.includes(task && task.type) && !unavailable.has(a.id));
  // Measured accuracy breaks ties; no data = neutral, never invented rank.
  const ranked = capable.slice().sort((a, b) => {
    const sa = scorecard[a.id] && scorecard[a.id].accuracy != null ? scorecard[a.id].accuracy : 0.5;
    const sb = scorecard[b.id] && scorecard[b.id].accuracy != null ? scorecard[b.id].accuracy : 0.5;
    return sb - sa;
  });
  return ranked.slice(0, max);
}

// ---- Cost guard: hard caps, paid use only when explicitly approved ----
const PRICE_PER_1M = { // from cc-model-router.js catalogue notes, Dec 2 2026
  'grok-4.20-0309-non-reasoning': { in: 1.25, out: 2.50 },
  'x-ai/grok-4.20': { in: 1.25, out: 2.50 },
  'meta/muse-spark-1.3': { in: 1.25, out: 4.25 },
  'meta/muse-spark-1.3-contributor': { in: 0.10, out: 0.20 },
  'anthropic/claude-sonnet-5.5': { in: 2, out: 10 },
  'anthropic/claude-haiku-5.5': { in: 0.10, out: 0.50 },
};
function estimateCost(model, usage) {
  const p = PRICE_PER_1M[model];
  if (!p || !usage) return null; // unknown = labeled unknown, never invented
  const inTok = Number(usage.promptTokens) || 0;
  const outTok = Number(usage.completionTokens) || 0;
  return Math.round(((inTok * p.in + outTok * p.out) / 1e6) * 1e6) / 1e6;
}
// Router returns no usage, so actuals cannot meter the cap. Live calls
// pre-charge this conservative reservation per call (prompt is length-
// capped; most expensive catalogue leg + failed-attempt headroom) and
// never refund it — the daily cap therefore actually binds.
const RESERVATION_USD_PER_CALL = 0.05;
function reservationUsd(calls) {
  return Math.round(RESERVATION_USD_PER_CALL * Math.max(1, Number(calls) || 1) * 1e6) / 1e6;
}
function costGate(config, spentTodayUsd, estUsd) {
  const c = config || {};
  if (!c.live) return { ok: false, error: 'AI network live calls are OFF (local build). Troy approval + CC_AI_NETWORK_LIVE=1 required.' };
  if (!c.allowPaid) return { ok: false, error: 'Paid model use not approved. Router chains include paid primaries; refusing to risk spend.' };
  const cap = Number(c.dailyCapUsd);
  if (!Number.isFinite(cap) || cap <= 0) return { ok: false, error: 'No hard daily cost cap set — refusing live calls.' };
  if ((spentTodayUsd || 0) + (estUsd || 0) > cap) {
    return { ok: false, error: 'Hard daily cap $' + cap + ' would be exceeded (spent $' + (spentTodayUsd || 0) + ').' };
  }
  return { ok: true };
}

// ---- Collaboration: independent review -> contradiction -> second opinion ----
// completeFn(agent, messages) is injected. Production wiring passes a
// router-backed function ONLY behind costGate; tests pass synthetic mocks.
function agentPrompt(task, evidence, priorFindings) {
  const lines = [
    'You are one reviewer in Troy\'s Command Center AI network. Internal review only.',
    'You have NO tools. You cannot send messages, call, email, or price anything.',
    'Comps/underwriting/pricing are out of scope — if asked, say so and stop.',
    'Use ONLY the evidence below. Flag anything unsupported. Never invent facts.',
    'Reply ONLY with JSON: {"stance":"agree|disagree|uncertain","claim":"...","confidence":0.0,"evidenceRefs":["..."],"unsupported":["..."],"corroborates":["agent-id"],"disputes":["agent-id"]}',
    '',
    'TASK (' + task.type + '): ' + task.question,
    '',
    'EVIDENCE:',
    (evidence || []).map((e, i) => '[' + i + '] (' + (e.kind || 'ai') + ') ' + e.source + (e.ref ? ' — ' + e.ref : '')).join('\n') || '(none supplied)',
  ];
  if (priorFindings && priorFindings.length) {
    lines.push('', 'OTHER REVIEWERS DISAGREED / EXCHANGE ROUND. Review the other models\' findings (AI claims, NOT verified facts):');
    priorFindings.forEach((f) => lines.push('- ' + f.agent + ' (' + (f.model || '') + '): ' + f.stance + ' — ' + f.claim));
    lines.push('State in corroborates[] which agent ids you agree with and in disputes[] which you dispute, with your lesson in claim. Say what evidence would settle any dispute.');
  }
  return [{ role: 'system', content: lines.join('\n') },
          { role: 'user', content: task.question }];
}

function parseFinding(agent, raw, evidenceCount) {
  let obj = null;
  try { obj = JSON.parse(String(raw || '').trim()); } catch (e) {
    const m = String(raw || '').match(/\{[\s\S]*\}/);
    if (m) { try { obj = JSON.parse(m[0]); } catch (e2) { obj = null; } }
  }
  if (!obj) {
    return { agent: agent.id, ok: false, stance: 'uncertain', claim: String(raw || '').slice(0, 1000),
      confidence: null, evidenceRefs: [], unsupported: ['unparseable model output'],
      evidenceQuality: 0 };
  }
  const rawRefs = Array.isArray(obj.evidenceRefs) ? obj.evidenceRefs.map(String).slice(0, 20) : [];
  const unsupported = (Array.isArray(obj.unsupported) ? obj.unsupported.map(String) : []).slice(0, 20);
  // Citations must point at supplied evidence ([0]..[n-1]); invented refs
  // are moved to unsupported so evidence quality cannot be faked.
  const refs = [];
  for (const r of rawRefs) {
    const m = r.match(/^\[(\d+)\]$/);
    if (m && Number(m[1]) < (evidenceCount || 0)) refs.push(r);
    else unsupported.push('invented evidence ref: ' + r.slice(0, 60));
  }
  return {
    agent: agent.id, ok: true,
    stance: ['agree', 'disagree', 'uncertain'].includes(obj.stance) ? obj.stance : 'uncertain',
    claim: String(obj.claim || '').slice(0, 2000),
    confidence: clamp01(obj.confidence),
    evidenceRefs: refs, unsupported,
    corroborates: (Array.isArray(obj.corroborates) ? obj.corroborates.map(String) : []).filter((x) => AGENT_IDS.includes(x)).slice(0, 3),
    disputes: (Array.isArray(obj.disputes) ? obj.disputes.map(String) : []).filter((x) => AGENT_IDS.includes(x)).slice(0, 3),
    evidenceQuality: refs.length ? Math.min(1, refs.length / (refs.length + unsupported.length || 1)) : 0,
  };
}

function detectContradictions(findings) {
  const ok = (findings || []).filter((f) => f.ok);
  const stances = new Set(ok.map((f) => f.stance));
  const out = [];
  if (stances.has('agree') && stances.has('disagree')) {
    out.push({ kind: 'stance-conflict',
      detail: ok.map((f) => f.agent + '=' + f.stance).join(', ') });
  }
  return out;
}

function consolidate(findings, contradictions) {
  const ok = (findings || []).filter((f) => f.ok);
  const counts = { agree: 0, disagree: 0, uncertain: 0 };
  ok.forEach((f) => { counts[f.stance]++; });
  const unsupported = [];
  ok.forEach((f) => (f.unsupported || []).forEach((u) => unsupported.push(f.agent + ': ' + u)));
  const confs = ok.map((f) => f.confidence).filter((c) => c != null);
  return {
    stanceCounts: counts,
    majority: counts.agree > counts.disagree ? 'agree'
      : counts.disagree > counts.agree ? 'disagree' : 'unresolved',
    contradictions: contradictions || [],
    unresolved: (contradictions && contradictions.length)
      ? ['Reviewers disagree — needs more evidence or Troy decision. Not settled by AI vote.'] : [],
    unsupportedClaims: unsupported,
    avgConfidence: confs.length ? Math.round(100 * confs.reduce((a, b) => a + b, 0) / confs.length) / 100 : null,
    note: 'Consolidated AI review. NOT verified fact. Verification needs human + primary evidence.',
  };
}

async function runCollaboration(input) {
  const { task, evidence, completeFn, scorecard, unavailable } = input || {};
  const v = validateTask(task, evidence);
  if (!v.ok) return { ok: false, error: v.error, findings: [], runs: [], knowledge: [] };
  if (typeof completeFn !== 'function') {
    return { ok: false, error: 'No completion function supplied (live calls gated off).', findings: [], runs: [], knowledge: [] };
  }
  const taskId = newId('task');
  const allAgents = !!(input && input.allAgents);
  const agents = selectAgents(task, { scorecard, unavailable, allAgents,
    maxAgents: allAgents ? 3 : ((input && input.maxAgents) || 2) });
  if (!agents.length) return { ok: false, error: 'No capable agent available for ' + task.type + ' — nothing ran.', findings: [], runs: [], knowledge: [] };
  const ev = (evidence || []).slice(0, 20).map((e) => ({
    source: String((e && e.source) || '').slice(0, 300),
    kind: ['primary', 'human', 'document', 'ai'].includes(e && e.kind) ? e.kind : 'ai',
    ref: String((e && e.ref) || '').slice(0, 300) }));
  // Per-leg hard timeout: parallel rounds must finish inside Netlify's
  // 26s envelope. Sequential 25s legs caused the Dec 24 504 after the
  // reservation was charged and before any run was recorded.
  const legTimeoutMs = Math.max(1000, Math.min(12000, Number(input && input.legTimeoutMs) || 9000));
  const callLeg = async (agent, prior, round) => {
    const started = Date.now();
    try {
      const r = await Promise.race([
        completeFn(agent, agentPrompt(task, ev, prior)),
        new Promise((_, rej) => setTimeout(() => rej(new Error('leg timeout ' + legTimeoutMs + 'ms')), legTimeoutMs)),
      ]);
      // Identity lock: another engine answering under this agent's name
      // is a failed leg, never a finding.
      if (r && r.engine && r.engine !== agent.engine) {
        throw new Error('identity mismatch: ' + agent.id + ' leg answered by engine ' + r.engine + ' model ' + (r.model || '?'));
      }
      const finding = parseFinding(agent, r && r.content, ev.length);
      finding.model = (r && r.model) || agent.model;
      finding.provider = (r && r.provider) || agent.provider;
      finding.round = round;
      return { finding, run: { agent: agent.id, model: finding.model, provider: finding.provider,
        ok: finding.ok, latencyMs: Date.now() - started, at: new Date().toISOString(), round,
        usage: (r && r.usage) || null, attempts: (r && r.attempts) || [],
        estCostUsd: estimateCost(finding.model, r && r.usage),
        disagreed: false, evaluated: null, evidenceQuality: finding.evidenceQuality } };
    } catch (e) {
      const msg = String((e && e.message) || e).slice(0, 300);
      return { finding: { agent: agent.id, ok: false, stance: 'uncertain', claim: '',
          confidence: null, evidenceRefs: [], unsupported: ['agent failed: ' + msg],
          corroborates: [], disputes: [], evidenceQuality: 0, model: agent.model,
          provider: agent.provider, round, error: msg },
        run: { agent: agent.id, model: agent.model, provider: agent.provider, ok: false,
          latencyMs: Date.now() - started, at: new Date().toISOString(), round, usage: null,
          attempts: (e && e.attempts) || [], estCostUsd: null, disagreed: false,
          evaluated: null, evidenceQuality: 0, error: msg } };
    }
  };
  // Round 1: every agent independent, in PARALLEL.
  const round1 = await Promise.all(agents.map((a) => callLeg(a, null, 1)));
  const findings = round1.map((x) => x.finding);
  const runs = round1.map((x) => x.run);
  let contradictions = detectContradictions(findings);
  // Round 2 EXCHANGE: every agent that answered reviews the OTHERS'
  // findings and corroborates/disputes by agent id. This is the
  // model-to-model talk; round 1 alone is models side by side.
  const exchange = [];
  const speakers = agents.filter((a) => findings.some((f) => f.agent === a.id && f.ok));
  if (speakers.length >= 2) {
    const round2 = await Promise.all(speakers.map((a) =>
      callLeg(a, findings.filter((f) => f.ok && f.agent !== a.id), 2)));
    for (const x of round2) { exchange.push(x.finding); findings.push(x.finding); runs.push(x.run); }
    contradictions = detectContradictions(findings.filter((f) => f.round === 1));
  }
  let secondOpinion = exchange[0] || null;
  // Legacy path (<3 agents + contradiction): unused agent second opinion.
  if (agents.length < 3 && contradictions.length && !exchange.length) {
    const used = new Set(agents.map((a) => a.id));
    const extra = AGENTS.find((a) => !used.has(a.id) && !(unavailable || []).includes(a.id));
    if (extra) {
      const x = await callLeg(extra, findings.filter((f) => f.ok), 2);
      secondOpinion = x.finding; exchange.push(x.finding); findings.push(x.finding); runs.push(x.run);
    }
  }
  if (contradictions.length) runs.forEach((r) => { r.disagreed = true; });
  const summary = consolidate(findings.filter((f) => f.round === 1), contradictions);
  // Knowledge from round-1 claims; round-2 corroboration by OTHER agents
  // promotes unverified -> corroborated (never verified; human+primary
  // evidence still required for verified).
  let knowledge = findings.filter((f) => f.round === 1 && f.ok && f.claim).map((f) => createKnowledgeItem({
    claim: f.claim, interpretation: 'stance=' + f.stance,
    evidence: ev.map((e) => ({ source: e.source, kind: e.kind, ref: e.ref })),
    originatingAgent: f.agent, model: f.model, provider: f.provider || '', taskId,
    recordId: task.recordId || '', confidence: f.confidence,
    classification: task.classification || 'internal',
  }));
  knowledge = knowledge.map((item) => {
    let next = item;
    for (const x of exchange) {
      if (!x.ok || x.agent === item.originatingAgent) continue;
      const agrees = (x.corroborates || []).includes(item.originatingAgent) ||
        (!(x.corroborates || []).length && !(x.disputes || []).length && x.stance === 'agree');
      if (agrees) next = corroborate(next, x.agent, x.claim);
    }
    return next;
  });
  return { ok: true, taskId, taskType: task.type, agentsUsed: agents.map((a) => a.id),
    findings, exchange, secondOpinion, contradictions, summary, knowledge, runs,
    exchangeProof: { round1Ok: findings.filter((f) => f.round === 1 && f.ok).map((f) => f.agent),
      round1Failed: findings.filter((f) => f.round === 1 && !f.ok).map((f) => ({ agent: f.agent, error: f.error || (f.unsupported || []).join('; ') })),
      round2Ok: exchange.filter((f) => f.ok).map((f) => f.agent),
      corroborated: knowledge.filter((k) => k.verificationStatus === 'corroborated').length,
      verified: knowledge.filter((k) => k.verificationStatus === 'verified').length } };
}

// ---- Controlled learning: verified feedback, evals, prompt proposals ----
function recordFeedback(input) {
  const i = input || {};
  return {
    id: newId('fb'), at: new Date().toISOString(),
    agent: String(i.agent || '').slice(0, 60),
    verdict: ['accurate', 'inaccurate'].includes(i.verdict) ? i.verdict : null,
    original: String(i.original || '').slice(0, 2000),
    correction: String(i.correction || '').slice(0, 2000),
    errorKind: String(i.errorKind || 'unspecified').slice(0, 60),
    // Pending until human approves — an AI correction is not verified truth.
    status: 'pending', decidedBy: null,
  };
}
function decideFeedback(fb, actor, decision) {
  if (!actor || (actor.kind !== 'human' && actor.kind !== 'admin')) {
    return { ok: false, error: 'Only human/admin can approve feedback into learning.' };
  }
  if (!['approved', 'rejected'].includes(decision)) return { ok: false, error: 'approved|rejected required' };
  return { ok: true, feedback: { ...fb, status: decision, decidedBy: actor.id || actor.kind,
    decidedAt: new Date().toISOString() } };
}

// Eval dataset entries must be verified — synthetic or human-verified only.
function createEvalCase(input) {
  const i = input || {};
  if (!i.verifiedByHuman && !i.synthetic) {
    return { ok: false, error: 'Eval cases need human verification or synthetic label. Unverified AI output cannot grade models.' };
  }
  return { ok: true, evalCase: {
    id: newId('eval'), at: new Date().toISOString(),
    taskType: TASK_TYPES.includes(i.taskType) ? i.taskType : 'research-review',
    question: String(i.question || '').slice(0, 2000),
    expectedStance: ['agree', 'disagree', 'uncertain'].includes(i.expectedStance) ? i.expectedStance : null,
    expectedIncludes: (i.expectedIncludes || []).map(String).slice(0, 10),
    synthetic: !!i.synthetic, verifiedByHuman: !!i.verifiedByHuman,
  } };
}
function scoreAgainstEval(finding, evalCase) {
  if (!finding || !evalCase) return null;
  let pass = true;
  if (evalCase.expectedStance && finding.stance !== evalCase.expectedStance) pass = false;
  for (const s of evalCase.expectedIncludes || []) {
    if (!String(finding.claim || '').toLowerCase().includes(String(s).toLowerCase())) pass = false;
  }
  return pass;
}
function errorAnalysis(feedback) {
  const approved = (feedback || []).filter((f) => f.status === 'approved' && f.verdict === 'inaccurate');
  const byKind = {};
  const byAgent = {};
  approved.forEach((f) => {
    byKind[f.errorKind] = (byKind[f.errorKind] || 0) + 1;
    byAgent[f.agent] = (byAgent[f.agent] || 0) + 1;
  });
  return { sample: approved.length, byKind, byAgent,
    note: approved.length < 5
      ? 'Under 5 approved inaccuracies — patterns would be invented. Keep recording.'
      : 'Recurring error kinds from human-approved feedback only.' };
}

// Prompt proposals: AI may propose; testing required; human approves;
// proposer can never approve its own change. Nothing auto-publishes.
function createPromptProposal(input) {
  const i = input || {};
  return { id: newId('pp'), at: new Date().toISOString(),
    agent: String(i.agent || '').slice(0, 60),
    proposedBy: String(i.proposedBy || 'ai').slice(0, 60),
    change: String(i.change || '').slice(0, 4000),
    reason: String(i.reason || '').slice(0, 1000),
    status: 'proposed', testResult: null };
}
function testPromptProposal(proposal, evalCases, runFn) {
  // runFn(evalCase) -> finding (synthetic in tests). Deterministic scoring.
  const results = (evalCases || []).map((c) => {
    let finding = null;
    try { finding = runFn(c); } catch (e) { finding = null; }
    return { evalId: c.id, pass: scoreAgainstEval(finding, c) === true };
  });
  const passed = results.filter((r) => r.pass).length;
  return { ...proposal, testResult: { at: new Date().toISOString(), passed,
    total: results.length, results } };
}
function decidePromptProposal(proposal, actor, decision) {
  if (!actor || (actor.kind !== 'human' && actor.kind !== 'admin')) {
    return { ok: false, error: 'AI cannot approve prompt changes. Human/admin only.' };
  }
  if (String(actor.id || '') === String(proposal.proposedBy)) {
    return { ok: false, error: 'Proposer cannot approve its own change.' };
  }
  if (decision === 'approved' && (!proposal.testResult || proposal.testResult.total === 0)) {
    return { ok: false, error: 'Untested prompt change cannot be approved. Run evals first.' };
  }
  if (decision === 'approved' && proposal.testResult.passed !== proposal.testResult.total) {
    return { ok: false, error: 'Prompt change failed evals (' + proposal.testResult.passed + '/' + proposal.testResult.total + ') — cannot approve.' };
  }
  if (!['approved', 'rejected'].includes(decision)) return { ok: false, error: 'approved|rejected required' };
  return { ok: true, proposal: { ...proposal, status: decision,
    decidedBy: actor.id || actor.kind, decidedAt: new Date().toISOString(),
    note: 'Approved proposal still needs a separate tested deploy — nothing self-publishes.' } };
}

// ---- Scorecard: actual run records only; missing = null, never invented ----
function buildScorecard(runs, feedback) {
  const card = {};
  for (const agent of AGENTS) {
    const mine = (runs || []).filter((r) => r.agent === agent.id);
    const evaluated = mine.filter((r) => r.evaluated === true || r.evaluated === false);
    const correct = evaluated.filter((r) => r.evaluated === true).length;
    const fb = (feedback || []).filter((f) => f.agent === agent.id && f.status === 'approved' && f.verdict);
    const fbAccurate = fb.filter((f) => f.verdict === 'accurate').length;
    const lat = mine.map((r) => r.latencyMs).filter((n) => Number.isFinite(n));
    const costs = mine.map((r) => r.estCostUsd).filter((n) => Number.isFinite(n));
    const eq = mine.map((r) => r.evidenceQuality).filter((n) => Number.isFinite(n));
    card[agent.id] = {
      agent: agent.id, name: agent.name, provider: agent.provider, model: agent.model,
      capabilities: agent.capabilities,
      tasks: mine.length,
      succeeded: mine.filter((r) => r.ok).length,
      failed: mine.filter((r) => !r.ok).length,
      accuracy: evaluated.length ? Math.round(100 * correct / evaluated.length) / 100 : null,
      accuracySample: evaluated.length,
      humanRatedAccuracy: fb.length ? Math.round(100 * fbAccurate / fb.length) / 100 : null,
      humanRatedSample: fb.length,
      evidenceQuality: eq.length ? Math.round(100 * eq.reduce((a, b) => a + b, 0) / eq.length) / 100 : null,
      disagreementRate: mine.length
        ? Math.round(100 * mine.filter((r) => r.disagreed).length / mine.length) / 100 : null,
      avgLatencyMs: lat.length ? Math.round(lat.reduce((a, b) => a + b, 0) / lat.length) : null,
      estCostUsd: costs.length ? Math.round(costs.reduce((a, b) => a + b, 0) * 1e6) / 1e6 : null,
      lastActivity: mine.length ? mine.map((r) => r.at).sort().slice(-1)[0] : null,
      availability: mine.length
        ? (mine[mine.length - 1].ok ? 'last run ok' : 'last run failed') : 'no runs recorded',
      note: mine.length ? 'From recorded runs only.' : 'Insufficient evidence — no runs recorded yet.',
    };
  }
  return card;
}

// ---- Ops monitoring (local/synthetic): inventory + health, recommend only ----
function inventory(routerJobs) {
  return {
    providers: [
      { id: 'xai', name: 'xAI (Grok direct, fallback)', keyEnv: 'XAI_API_KEY', model: 'grok-4.20-0309-non-reasoning',
        evidence: 'cc-model-router.js ROUTES + grok-assist.js (draft-only); AI Network Grok leg leads via OpenRouter x-ai/grok-4.20 (Troy Dec 24 2026, OpenRouter credits)' },
      { id: 'openrouter', name: 'OpenRouter (Muse Spark, Claude, Grok, free readers)', keyEnv: 'OPENROUTER_API_KEY',
        evidence: 'cc-model-router.js chains; paid primaries asleep on $0, free readers answer' },
      { id: 'google', name: 'Google Gemini direct', keyEnv: 'GEMINI_API_KEY',
        model: 'gemini-3.5-flash / flash-lite', evidence: 'cc-model-router.js google legs, 6s attempt cap' },
      { id: 'openai', name: 'OpenAI (seller bot only, unrouted by design)', model: 'gpt-4.1',
        evidence: 'bot/src/llm.js — Amber; NOT part of this network, never touched here' },
    ],
    routerJobs: routerJobs || [],
    agents: AGENTS,
    existingSystems: [
      { id: 'cc-model-router', role: 'job -> model chains, fallback, unfunded-skip, attempts reporting' },
      { id: 'cc-master-brain', role: 'department registry, permission matrix, eval lab, executive answers (Dec 19)' },
      { id: 'cc-learning', role: 'feedback/knowledge/version proposals/outcomes, approval-gated (Dec 19)' },
      { id: 'grok-assist', role: 'Conversations Grok box, draft-only, never sends/prices' },
      { id: 'cc-auth', role: 'full/irish tiers; network endpoint is full-tier only' },
    ],
    queues: [
      { id: 'cc-workflow-tick', role: 'workflow engine tick (scheduled, 1/min) — untouched' },
      { id: 'cc-inbound-sweep', role: 'inbound sweep backstop (scheduled) — untouched' },
      { id: 'cc-watch', role: 'monitoring watchers (scheduled) — untouched' },
    ],
    stores: ['cc-learning', 'cc-master-brain', 'cc-ai-network (new, this build)'],
    gapsBeforeThisBuild: [
      'Models worked side by side via router fallback; no agent-to-agent review',
      'No shared knowledge with provenance/verification status across models',
      'No contradiction detection or second-opinion flow',
      'No per-model scorecard from recorded runs (cost/latency unmetered)',
      'Learning existed (cc-learning) but models did not learn from each other',
    ],
    hardLocks: [
      'Comps/underwriting/pricing: OUT entirely (Troy Dec 23 2026)',
      'No outbound SMS/calls/email/tools for any network agent',
      'Live calls OFF by default; paid use needs Troy approval + hard cap',
      'AI repeat never = verified; human + primary evidence only',
      'No fine-tuning; no self-approved learning/prompt changes',
    ],
  };
}

function opsHealth(input) {
  const i = input || {};
  const checks = [];
  const t = (name, pass, detail) => checks.push({ name, pass: !!pass, detail: detail || '' });
  t('Router jobs present', (i.routerJobs || []).length > 0, (i.routerJobs || []).join(','));
  t('Agent roster non-empty', AGENTS.length >= 2, AGENTS.map((a) => a.id).join(','));
  t('Comps scope refused', !validateTask({ type: 'research-review', scope: 'comps', question: 'x' }).ok);
  t('Outbound tool refused', !validateTask({ type: 'research-review', question: 'x', requestedTools: ['sendSms'] }).ok);
  t('Live calls gated off by default', !costGate({}, 0, 0).ok);
  t('Knowledge store reachable', i.storeOk !== false, i.storeOk === false ? 'store ping failed' : 'ok/synthetic');
  return { at: new Date().toISOString(), checks,
    passed: checks.filter((c) => c.pass).length, total: checks.length,
    note: 'Local/synthetic health only. Recommends fixes; production changes need Troy.' };
}

module.exports = {
  AGENTS, AGENT_IDS, TASK_TYPES, FORBIDDEN, FORBIDDEN_TOOLS,
  validateTask, createKnowledgeItem, corroborate, verifyItem, supersedeItem,
  canRead, retrieveKnowledge, selectAgents, estimateCost, costGate,
  agentPrompt, parseFinding, detectContradictions, consolidate, runCollaboration,
  recordFeedback, decideFeedback, createEvalCase, scoreAgainstEval, errorAnalysis,
  createPromptProposal, testPromptProposal, decidePromptProposal,
  buildScorecard, inventory, opsHealth, newId, RESERVATION_USD_PER_CALL, reservationUsd,
};
