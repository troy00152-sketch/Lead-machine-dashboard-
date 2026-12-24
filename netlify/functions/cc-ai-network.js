// cc-ai-network.js — Multi-model AI intelligence network endpoint (LOCAL
// build, Troy Dec 23 2026 night). Full-tier admin only. Internal review
// only: NO outbound tools, NO comps/underwriting/pricing scope, NO live
// model calls unless CC_AI_NETWORK_LIVE=1 AND paid use + hard cap are set
// in env by Troy. Default = dormant for live calls; knowledge/feedback/
// eval/scorecard records work locally. Nothing here deploys itself.
'use strict';
const ccAuth = require('./cc-auth');
const lib = require('./cc-ai-network-lib');
const router = require('./cc-model-router');
let blobs = null; try { blobs = require('@netlify/blobs'); } catch (e) {}
const STORE = 'cc-ai-network';
const KEYS = ['knowledge', 'runs', 'feedback', 'evals', 'proposals', 'audit', 'usage'];

function storeFor(event) {
  if (!blobs) throw new Error('@netlify/blobs unavailable');
  try { if (blobs.connectLambda) blobs.connectLambda(event); } catch (e) {}
  return blobs.getStore(STORE);
}
async function readJson(s, k, def) {
  try { const v = await s.get(k, { type: 'json' }); return v && typeof v === 'object' ? v : def; }
  catch (e) { return def; }
}
function liveConfig() {
  return {
    live: process.env.CC_AI_NETWORK_LIVE === '1',
    allowPaid: process.env.CC_AI_NETWORK_ALLOW_PAID === '1',
    dailyCapUsd: Number(process.env.CC_AI_NETWORK_DAILY_CAP_USD) || 0,
  };
}

exports.handler = async (event) => {
  const headers = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' };
  const json = (c, o) => ({ statusCode: c, headers, body: JSON.stringify(o) });
  if (!ccAuth.isAdmin(event)) {
    const tier = ccAuth.authTier ? ccAuth.authTier(event) : null;
    return json(tier === 'irish' ? 403 : 401,
      { error: tier === 'irish' ? 'AI network is admin full-tier only.' : 'Not signed in.' });
  }
  const q = event.queryStringParameters || {};
  const action = q.action || 'home';
  const body = () => { try { return JSON.parse(event.body || '{}'); } catch (e) { return {}; } };
  const actor = { kind: 'admin', id: (ccAuth.userId && ccAuth.userId(event)) || 'admin' };
  try {
    const s = storeFor(event);
    const load = async () => {
      const out = {};
      for (const k of KEYS) out[k] = await readJson(s, k, k === 'usage' ? {} : []);
      return out;
    };
    const audit = async (entry) => {
      const log = await readJson(s, 'audit', []);
      log.unshift({ at: new Date().toISOString(), actor: actor.id, ...entry });
      await s.setJSON('audit', log.slice(0, 300));
    };

    if (action === 'home' || action === 'inventory' || action === 'scorecard' || action === 'ops') {
      const d = await load();
      return json(200, {
        at: new Date().toISOString(),
        live: liveConfig(),
        usage: { today: new Date().toISOString().slice(0,10), todayUsd: Number((d.usage||{})[new Date().toISOString().slice(0,10)])||0 },
        inventory: lib.inventory(router.JOBS),
        scorecard: lib.buildScorecard(d.runs, d.feedback),
        ops: lib.opsHealth({ routerJobs: router.JOBS, storeOk: true }),
        counts: { knowledge: d.knowledge.length, runs: d.runs.length,
          feedback: d.feedback.length, evals: d.evals.length, proposals: d.proposals.length },
        knowledge: d.knowledge.slice(0, 50),
        audit: d.audit.slice(0, 50),
        note: 'Local build. Live model calls OFF unless Troy sets CC_AI_NETWORK_LIVE=1 + ALLOW_PAID=1 + DAILY_CAP_USD. Comps/underwriting out entirely.',
      });
    }
    if (event.httpMethod !== 'POST') return json(405, { error: 'POST required.' });
    const b = body();

    if (action === 'knowledge-add') {
      const origin = lib.AGENT_IDS.includes(b.originatingAgent) ? b.originatingAgent : actor.id;
      const item = lib.createKnowledgeItem({ ...b, originatingAgent: origin });
      const all = await readJson(s, 'knowledge', []);
      all.unshift(item); await s.setJSON('knowledge', all.slice(0, 1000));
      await audit({ action, id: item.id });
      return json(200, { recorded: item, note: 'Born UNVERIFIED. AI agreement never verifies it.' });
    }
    if (action === 'knowledge-verify') {
      const all = await readJson(s, 'knowledge', []);
      const i = all.findIndex((x) => x.id === b.id);
      if (i < 0) return json(404, { error: 'Knowledge item not found.' });
      const r = lib.verifyItem(all[i], actor, b.evidence || []);
      if (!r.ok) return json(400, { error: r.error });
      all[i] = r.item; await s.setJSON('knowledge', all);
      await audit({ action, id: b.id });
      return json(200, { recorded: r.item });
    }
    if (action === 'knowledge-retrieve') {
      const all = await readJson(s, 'knowledge', []);
      return json(200, { results: lib.retrieveKnowledge(all, b.agent || 'grok', b.query || '') });
    }
    if (action === 'feedback') {
      if (!lib.AGENT_IDS.includes(b.agent)) return json(400, { error: 'agent must be a network agent: ' + lib.AGENT_IDS.join(', ') });
      const rec = lib.recordFeedback(b);
      const all = await readJson(s, 'feedback', []);
      all.unshift(rec); await s.setJSON('feedback', all.slice(0, 1000));
      await audit({ action, id: rec.id });
      return json(200, { recorded: rec, note: 'Pending human approval before it teaches anything.' });
    }
    if (action === 'feedback-decide') {
      const all = await readJson(s, 'feedback', []);
      const i = all.findIndex((x) => x.id === b.id);
      if (i < 0) return json(404, { error: 'Feedback not found.' });
      const r = lib.decideFeedback(all[i], actor, b.decision);
      if (!r.ok) return json(400, { error: r.error });
      all[i] = r.feedback; await s.setJSON('feedback', all);
      await audit({ action, id: b.id, decision: b.decision });
      return json(200, { recorded: r.feedback, errorAnalysis: lib.errorAnalysis(all) });
    }
    if (action === 'eval-add') {
      const r = lib.createEvalCase({ ...b, verifiedByHuman: b.verifiedByHuman === true });
      if (!r.ok) return json(400, { error: r.error });
      const all = await readJson(s, 'evals', []);
      all.unshift(r.evalCase); await s.setJSON('evals', all.slice(0, 500));
      await audit({ action, id: r.evalCase.id });
      return json(200, { recorded: r.evalCase });
    }
    if (action === 'prompt-propose') {
      // Proposer identity cannot be spoofed past the self-approval gate:
      // only a roster agent / 'ai', otherwise it is the signed-in admin.
      const proposer = (lib.AGENT_IDS.includes(b.proposedBy) || b.proposedBy === 'ai') ? b.proposedBy : actor.id;
      const rec = lib.createPromptProposal({ ...b, proposedBy: proposer });
      const all = await readJson(s, 'proposals', []);
      all.unshift(rec); await s.setJSON('proposals', all.slice(0, 500));
      await audit({ action, id: rec.id });
      return json(200, { recorded: rec, note: 'Proposal only. Needs eval testing + human approval; never self-publishes.' });
    }
    if (action === 'prompt-decide') {
      const all = await readJson(s, 'proposals', []);
      const i = all.findIndex((x) => x.id === b.id);
      if (i < 0) return json(404, { error: 'Proposal not found.' });
      const r = lib.decidePromptProposal(all[i], actor, b.decision);
      if (!r.ok) return json(400, { error: r.error });
      all[i] = r.proposal; await s.setJSON('proposals', all);
      await audit({ action, id: b.id, decision: b.decision });
      return json(200, { recorded: r.proposal });
    }
    if (action === 'collaborate') {
      const v = lib.validateTask(b.task || {}, b.evidence || []);
      if (!v.ok) { await audit({ action, refused: v.error.slice(0, 200) }); return json(400, { error: v.error }); }
      const cfg = liveConfig();
      const usage = await readJson(s, 'usage', {});
      const today = new Date().toISOString().slice(0, 10);
      // All 3 models, 2 rounds (independent + exchange) = max 6 calls.
      // Pre-charge reservation, then SETTLE: refund legs never attempted
      // so a short/failed run cannot leak cap (Dec 24 504 leak).
      const reservation = lib.reservationUsd(6);
      const gate = lib.costGate(cfg, usage[today] || 0, reservation);
      if (!gate.ok) { await audit({ action, refused: gate.error.slice(0, 200) }); return json(403, { error: gate.error, live: cfg }); }
      usage[today] = Math.round(((usage[today] || 0) + reservation) * 1e6) / 1e6;
      await s.setJSON('usage', usage);
      let attempted = 0;
      const completeFn = async (agent, messages) => {
        attempted++;
        const r = await router.complete({ job: agent.job, engine: agent.engine, onlyEngine: true,
          messages, maxTokens: 400, timeoutMs: 9000, attemptTimeoutMs: 7000, json: true });
        if (!r.ok) { const det = (r.attempts || []).map((a) => a.model + ' ' + (a.httpStatus || a.status || '') + ' ' + (a.error || '')).join(' | ').slice(0, 260);
          const e = new Error(r.status + ': ' + r.error + (det ? ' [' + det + ']' : '')); e.attempts = r.attempts || []; throw e; }
        return { content: r.content, model: r.model, provider: r.provider, engine: r.engine,
          attempts: r.attempts || [], usage: null };
      };
      const d = await load();
      let result;
      try {
        result = await lib.runCollaboration({
          task: b.task, evidence: b.evidence || [], completeFn, allAgents: true, legTimeoutMs: 9000,
          scorecard: lib.buildScorecard(d.runs, d.feedback),
        });
      } catch (e) {
        result = { ok: false, error: String(e && e.message || e).slice(0, 300), runs: [], knowledge: [] };
      }
      // Record every leg (incl. failures) BEFORE responding — proof and
      // scorecard must survive even when models fail.
      if ((result.runs || []).length || (result.knowledge || []).length) {
        await s.setJSON('knowledge', (result.knowledge || []).concat(d.knowledge).slice(0, 1000));
        await s.setJSON('runs', (result.runs || []).concat(d.runs).slice(0, 1000));
      }
      const attemptedReservation = lib.reservationUsd(Math.max(1, attempted));
      const spent = (result.runs || []).reduce((sum, r) => sum + (r.estCostUsd || 0), 0);
      const settled = Math.max(attempted ? attemptedReservation : 0, spent);
      usage[today] = Math.max(0, Math.round(((usage[today] || 0) - reservation + settled) * 1e6) / 1e6);
      await s.setJSON('usage', usage);
      result.usage = { reservationUsd: reservation, attemptedLegs: attempted,
        settledUsd: settled, todayUsd: usage[today], dailyCapUsd: cfg.dailyCapUsd };
      if (!result.ok) return json(400, result);
      await audit({ action, taskId: result.taskId, agents: result.agentsUsed });
      return json(200, result);
    }
    return json(400, { error: 'unknown action' });
  } catch (e) {
    return json(500, { error: 'AI network: ' + String(e && e.message || e).slice(0, 300) });
  }
};
exports._test = { liveConfig, STORE };
