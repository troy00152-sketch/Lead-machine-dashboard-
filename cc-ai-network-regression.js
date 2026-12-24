// cc-ai-network-regression.js — Multi-model AI network, Troy Dec 23 2026.
// Synthetic/mocked completions ONLY: no network, no paid API contact, no
// outbound anything. Run: node cc-ai-network-regression.js
// Covers assignment tests A-G (comps scope REMOVED by Troy hard lock —
// instead we prove comps/underwriting tasks are REFUSED):
//  A architecture  B Grok synthetic  C collaboration  D learning
//  E comps lockout (refused, untouched)  F security  G cost
'use strict';
const fs = require('fs');
const path = require('path');
let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log('PASS ' + name); }
  else { fail++; console.log('FAIL ' + name + (extra ? ' — ' + extra : '')); }
}
const lib = require('./netlify/functions/cc-ai-network-lib.js');
const router = require('./netlify/functions/cc-model-router.js');

const finding = (stance, claim) => JSON.stringify({
  stance, claim, confidence: 0.8, evidenceRefs: ['[0]'], unsupported: [] });

(async () => {
  // ---- A. Existing architecture intact ----
  check('A1 router jobs intact', router.JOBS.includes('agent-default') && router.JOBS.includes('thread-summarize'));
  const grokChain = router.routeFor('draft-followup', 'grok');
  check('A2 Grok direct first when pinned', grokChain[0].model === 'grok-4.20-0309-non-reasoning' && grokChain[0].provider === 'xai');
  check('A3 master brain + learning files present',
    fs.existsSync(path.join(__dirname, 'netlify/functions/cc-master-brain.js')) &&
    fs.existsSync(path.join(__dirname, 'netlify/functions/cc-learning.js')));
  const inv = lib.inventory(router.JOBS);
  check('A4 inventory lists xAI/OpenRouter/Google/OpenAI', inv.providers.length === 4);
  check('A5 no duplicate master: roster = 3 existing engines', lib.AGENTS.length === 3);
  check('A6 page exists with back-to-dashboard',
    fs.readFileSync(path.join(__dirname, 'ai-network.html'), 'utf8').includes('Back to Dashboard'));

  // ---- B. Grok synthetic task + shared context + failure isolation ----
  const evidence = [{ source: 'County record extract', kind: 'document', ref: 'doc-1' }];
  let grokPrompt = '';
  const mockAgree = async (agent, messages) => {
    if (agent.id === 'grok') grokPrompt = messages[0].content;
    return { content: finding('agree', 'Owner mailing address differs from property address'),
      model: agent.id === 'grok' ? 'grok-4.20-0309-non-reasoning' : 'synthetic-' + agent.id,
      provider: agent.provider, usage: { promptTokens: 1000, completionTokens: 200 } };
  };
  const r1 = await lib.runCollaboration({
    task: { type: 'research-review', question: 'Is the owner absentee based on evidence?' },
    evidence, completeFn: mockAgree });
  check('B1 Grok synthetic task completes', r1.ok && r1.findings.some((f) => f.agent === 'grok' && f.ok));
  check('B2 Grok received authorized shared context', grokPrompt.includes('County record extract'));
  check('B3 findings returned to coordinator', r1.summary.majority === 'agree');
  check('B4 knowledge corroborated (never verified) with provenance',
    r1.knowledge.length >= 1 && r1.knowledge.every((k) => k.verificationStatus === 'corroborated' && k.originatingAgent && k.taskId));
  check('B5 intelligent routing: not every model (2 of 3)', r1.agentsUsed.length === 2);
  const mockGrokDown = async (agent) => {
    if (agent.id === 'grok') throw new Error('xAI unavailable (synthetic)');
    return { content: finding('agree', 'still works'), model: 'synthetic', provider: agent.provider };
  };
  const rDown = await lib.runCollaboration({
    task: { type: 'research-review', question: 'q' }, evidence, completeFn: mockGrokDown });
  check('B6 Grok failure isolated, network continues', rDown.ok && rDown.findings.some((f) => f.ok));

  // ---- C. Collaboration: contradiction + second opinion + no promotion ----
  const mockSplit = async (agent, messages) => {
    const secondRound = messages[0].content.includes('OTHER REVIEWERS DISAGREED');
    if (secondRound) return { content: finding('uncertain', 'Need mailing record to settle'),
      model: 'synthetic-' + agent.id, provider: agent.provider };
    return { content: finding(agent.id === 'grok' ? 'agree' : 'disagree', 'claim by ' + agent.id),
      model: 'synthetic-' + agent.id, provider: agent.provider };
  };
  const r2 = await lib.runCollaboration({
    task: { type: 'research-review', question: 'Absentee?' }, evidence, completeFn: mockSplit });
  check('C1 contradiction detected', r2.contradictions.length >= 1);
  check('C2 exchange second opinion recorded', !!r2.secondOpinion && r2.exchange.length >= 1);
  check('C3 unresolved labeled, not settled by vote', r2.summary.unresolved.length >= 1);
  let item = lib.createKnowledgeItem({ claim: 'X is true', originatingAgent: 'grok',
    evidence: [{ source: 'ai guess', kind: 'ai' }] });
  item = lib.corroborate(item, 'gemini', 'agree');
  item = lib.corroborate(item, 'deepread', 'agree too');
  check('C4 AI repeat = corroborated, NEVER verified', item.verificationStatus === 'corroborated');
  check('C5 AI cannot verify', !lib.verifyItem(item, { kind: 'ai', id: 'grok' },
    [{ source: 's', kind: 'primary' }]).ok);
  check('C6 human + AI-only evidence cannot verify',
    !lib.verifyItem(item, { kind: 'human', id: 'troy' }, [{ source: 's', kind: 'ai' }]).ok);
  const verified = lib.verifyItem(item, { kind: 'human', id: 'troy' },
    [{ source: 'County deed', kind: 'primary', ref: 'deed-9' }]);
  check('C7 human + primary evidence verifies', verified.ok && verified.item.verificationStatus === 'verified');
  check('C8 revision history kept', verified.item.revisions.length >= 4);
  const retrieved = lib.retrieveKnowledge([verified.item,
    lib.createKnowledgeItem({ claim: 'X maybe', originatingAgent: 'gemini' })], 'grok', 'true maybe');
  check('C9 retrieval labels unverified', retrieved.some((x) => /UNVERIFIED/.test(x.label)));
  const secret = lib.createKnowledgeItem({ claim: 'floor info', classification: 'executive-only' });
  check('C10 executive-only withheld from agents', !lib.canRead('grok', secret));

  // ---- D. Learning ----
  const fb = lib.recordFeedback({ agent: 'grok', verdict: 'inaccurate', errorKind: 'invented-fact' });
  check('D1 feedback born pending', fb.status === 'pending');
  check('D2 AI cannot approve feedback', !lib.decideFeedback(fb, { kind: 'ai', id: 'gemini' }, 'approved').ok);
  check('D3 human approves feedback', lib.decideFeedback(fb, { kind: 'human', id: 'troy' }, 'approved').ok);
  check('D4 unverified eval case refused', !lib.createEvalCase({ question: 'q' }).ok);
  const ev = lib.createEvalCase({ question: 'Absentee?', expectedStance: 'agree', synthetic: true });
  check('D5 synthetic eval case accepted', ev.ok);
  check('D6 eval scoring works', lib.scoreAgainstEval({ stance: 'agree', claim: 'yes' }, ev.evalCase) === true &&
    lib.scoreAgainstEval({ stance: 'disagree', claim: 'no' }, ev.evalCase) === false);
  check('D7 error analysis honest under sample', /invented/.test(lib.errorAnalysis([]).note));
  let pp = lib.createPromptProposal({ agent: 'grok', proposedBy: 'grok', change: 'cite evidence' });
  check('D8 untested proposal cannot be approved',
    !lib.decidePromptProposal(pp, { kind: 'human', id: 'troy' }, 'approved').ok);
  pp = lib.testPromptProposal(pp, [ev.evalCase], () => ({ stance: 'agree', claim: 'yes' }));
  check('D9 proposal tested against evals', pp.testResult.passed === 1 && pp.testResult.total === 1);
  check('D10 proposer cannot self-approve',
    !lib.decidePromptProposal(pp, { kind: 'human', id: 'grok' }, 'approved').ok);
  check('D11 AI cannot approve prompt change',
    !lib.decidePromptProposal(pp, { kind: 'ai', id: 'gemini' }, 'approved').ok);
  check('D12 human approves tested proposal',
    lib.decidePromptProposal(pp, { kind: 'human', id: 'troy' }, 'approved').ok);

  // ---- E. Comps lockout: refused, untouched ----
  check('E1 comps task refused', !lib.validateTask({ type: 'research-review', scope: 'comps', question: 'review ARV' }).ok);
  check('E2 underwriting task refused', !lib.validateTask({ type: 'research-review', tags: ['underwriting'], question: 'x' }).ok);
  check('E3 pricing task refused', !lib.validateTask({ type: 'research-review', scope: 'pricing', question: 'x' }).ok);
  const libSrc = fs.readFileSync(path.join(__dirname, 'netlify/functions/cc-ai-network-lib.js'), 'utf8');
  const epSrc = fs.readFileSync(path.join(__dirname, 'netlify/functions/cc-ai-network.js'), 'utf8');
  check('E4 no comps engine imports', !/require\([^)]*(comps|resideline|gemini-comps)/i.test(libSrc + epSrc));

  // ---- F. Security ----
  check('F1 SMS tool refused', !lib.validateTask({ type: 'research-review', question: 'x', requestedTools: ['sendSms'] }).ok);
  check('F2 email scope refused', !lib.validateTask({ type: 'research-review', scope: 'email', question: 'x' }).ok);
  check('F3 unknown task type refused', !lib.validateTask({ type: 'blast-sellers', question: 'x' }).ok);
  check('F4 no outbound imports in new files',
    !/require\([^)]*(telnyx|mailgun|mail-send|cc-buyer-blast|cc-workflow)/i.test(libSrc + epSrc));
  check('F5 endpoint full-tier gated', epSrc.includes('ccAuth.isAdmin') && epSrc.includes('403'));
  const ops = lib.opsHealth({ routerJobs: router.JOBS, storeOk: true });
  check('F6 ops health synthetic all pass', ops.passed === ops.total, JSON.stringify(ops.checks.filter((c) => !c.pass)));

  // ---- G. Cost ----
  check('G1 live off by default', !lib.costGate({}, 0, 0).ok);
  check('G2 paid not approved = refused', !lib.costGate({ live: true, dailyCapUsd: 5 }, 0, 0.01).ok);
  check('G3 no cap = refused', !lib.costGate({ live: true, allowPaid: true }, 0, 0.01).ok);
  check('G4 cap exceeded = refused',
    !lib.costGate({ live: true, allowPaid: true, dailyCapUsd: 1 }, 0.99, 0.05).ok);
  check('G5 within approved cap = allowed',
    lib.costGate({ live: true, allowPaid: true, dailyCapUsd: 1 }, 0.10, 0.05).ok);
  check('G6 cost estimate from catalogue price',
    lib.estimateCost('grok-4.20-0309-non-reasoning', { promptTokens: 1e6, completionTokens: 0 }) === 1.25);
  check('G7 unknown model cost = null, not invented', lib.estimateCost('nope', { promptTokens: 10 }) === null);
  const card = lib.buildScorecard(r1.runs.concat(r2.runs), []);
  check('G8 scorecard from recorded runs only', card.grok.tasks >= 2 && card.grok.accuracy === null);
  const empty = lib.buildScorecard([], []);
  check('G9 empty scorecard = insufficient evidence, no invented rank',
    empty.grok.tasks === 0 && /Insufficient/.test(empty.grok.note));


  // ---- H. Audit fixes (Dec 23 night verify pass) ----
  check('H1 comps in QUESTION refused', !lib.validateTask({ type: 'research-review', question: 'Review the comps and ARV' }).ok);
  check('H2 outbound in QUESTION refused', !lib.validateTask({ type: 'thread-review', question: 'Send an SMS to the seller' }).ok);
  check('H3 comps in evidence label refused',
    !lib.validateTask({ type: 'research-review', question: 'review this' }, [{ source: 'comps packet', kind: 'document' }]).ok);
  check('H4 non-array tags refused, no crash', !lib.validateTask({ type: 'research-review', question: 'x', tags: 'comps' }).ok);
  check('H5 any requested tool refused', !lib.validateTask({ type: 'research-review', question: 'x', requestedTools: ['webSearch'] }).ok);
  check('H6 verify needs named primary source',
    !lib.verifyItem(lib.createKnowledgeItem({ claim: 'x' }), { kind: 'admin', id: 'troy' }, [{ kind: 'primary', source: '' }]).ok);
  check('H7 AI cannot supersede', !lib.supersedeItem(lib.createKnowledgeItem({ claim: 'x' }), { kind: 'ai', id: 'grok' }, 'kb2').ok);
  let selfItem = lib.createKnowledgeItem({ claim: 'y', originatingAgent: 'grok' });
  selfItem = lib.corroborate(selfItem, 'grok'); selfItem = lib.corroborate(selfItem, 'gemini'); selfItem = lib.corroborate(selfItem, 'gemini');
  check('H8 no self/duplicate corroboration', selfItem.corroborations.length === 1);
  let failPp = lib.createPromptProposal({ agent: 'grok', proposedBy: 'grok', change: 'x' });
  failPp = lib.testPromptProposal(failPp, [ev.evalCase], () => ({ stance: 'disagree', claim: 'no' }));
  check('H9 failing-eval proposal cannot be approved',
    !lib.decidePromptProposal(failPp, { kind: 'human', id: 'troy' }, 'approved').ok);
  const rNone = await lib.runCollaboration({ task: { type: 'buyer-intel-review', question: 'q' },
    evidence, unavailable: ['deepread'], completeFn: mockAgree });
  check('H10 zero capable agents = honest failure', !rNone.ok);
  const mockInvented = async (agent) => ({ content: JSON.stringify({ stance: 'agree', claim: 'c',
    confidence: 1, evidenceRefs: ['[99]'], unsupported: [] }), model: 'synthetic', provider: agent.provider });
  const rInv = await lib.runCollaboration({ task: { type: 'research-review', question: 'q' },
    evidence, completeFn: mockInvented });
  check('H11 invented evidence ref not counted', rInv.findings.every((f) => f.evidenceQuality === 0));
  check('H12 knowledge provenance carries provider', rInv.knowledge.every((k) => k.provider));
  check('H13 reservation pre-charge math', lib.reservationUsd(3) === 0.15 &&
    !lib.costGate({ live: true, allowPaid: true, dailyCapUsd: 0.10 }, 0, lib.reservationUsd(3)).ok);
  check('H14 endpoint pre-charges + whitelists proposer',
    epSrc.includes('reservationUsd(6)') && epSrc.includes('AGENT_IDS.includes(b.proposedBy)'));
  const pageSrc = fs.readFileSync(path.join(__dirname, 'ai-network.html'), 'utf8');
  check('H15 page numeric-escapes + refresh toggle both ways',
    pageSrc.includes('num(m.succeeded)') && pageSrc.includes("disabled=true") && pageSrc.includes("disabled=false"));

  check('I1 UI runner present', pageSrc.includes('id="btn-run"') && pageSrc.includes('action=collaborate') && pageSrc.includes('run-type'));
  check('I2 cap/spend cards', pageSrc.includes('Daily cap') && pageSrc.includes('Spent today') && pageSrc.includes('todayUsd'));
  check('I3 home returns usage', epSrc.includes('todayUsd'));
  check('I4 runner renders disagreement+knowledge', pageSrc.includes('Disagreement') && pageSrc.includes('Knowledge recorded:'));
  check('I5 runner toggle both ways', pageSrc.includes("$('btn-run').disabled=true") && pageSrc.includes("$('btn-run').disabled=false"));
  // ---- J. Dec 24 exchange fix: all models talk, identity, timeout ----
  check('J1 ops-review matches all 3 agents', lib.selectAgents({type:'ops-review'},{allAgents:true}).length===3 &&
    lib.AGENTS.every(a=>a.capabilities.includes('ops-review')));
  check('J2 onlyEngine route = own engine only',
    router.routeFor('agent-default','grok',true).every(c=>c.engine==='grok') &&
    router.routeFor('agent-default','gemini',true).every(c=>c.engine==='gemini') &&
    router.routeFor('thread-summarize','deepread',true).every(c=>c.engine==='deepread'));
  let calls=0;
  const mockAll=async(agent,messages)=>{calls++;const ex=messages[0].content.includes('EXCHANGE ROUND');
    return {content:JSON.stringify({stance:'agree',claim:'lesson by '+agent.id,confidence:.8,evidenceRefs:['[0]'],unsupported:[],
      corroborates:ex?lib.AGENT_IDS.filter(x=>x!==agent.id):[],disputes:[]}),
      model:'synthetic-'+agent.id,provider:agent.provider,engine:agent.engine};};
  const rAll=await lib.runCollaboration({task:{type:'ops-review',question:'Are models talking?'},evidence,completeFn:mockAll,allAgents:true});
  check('J3 all 3 round1 + all 3 exchange', rAll.exchangeProof.round1Ok.length===3 && rAll.exchangeProof.round2Ok.length===3 && calls===6);
  check('J4 lessons corroborated by other models, never verified',
    rAll.knowledge.length===3 && rAll.knowledge.every(k=>k.verificationStatus==='corroborated'&&k.corroborations.length===2));
  const mockIdentity=async(agent)=>({content:finding('agree','x'),model:'nvidia/nemotron-3.5-super-vl:free',provider:'openrouter',engine:agent.id==='grok'?'deepread':agent.engine});
  const rId=await lib.runCollaboration({task:{type:'ops-review',question:'q'},evidence,completeFn:mockIdentity,allAgents:true});
  check('J5 identity mismatch = failed leg, no finding', !rId.findings.some(f=>f.agent==='grok'&&f.ok) &&
    rId.runs.some(r=>r.agent==='grok'&&/identity mismatch/.test(r.error||'')));
  const mockHang=async(agent)=>{if(agent.id==='gemini')return new Promise(()=>{});
    return {content:finding('agree','ok'),model:'synthetic-'+agent.id,provider:agent.provider,engine:agent.engine};};
  const t0=Date.now();
  const rHang=await lib.runCollaboration({task:{type:'ops-review',question:'q'},evidence,completeFn:mockHang,allAgents:true,legTimeoutMs:300});
  check('J6 hung leg times out, others exchange, no 504 hang', Date.now()-t0<3000 &&
    rHang.exchangeProof.round1Failed.some(f=>f.agent==='gemini') && rHang.exchangeProof.round2Ok.length===2);
  check('J7 endpoint settle/refund + onlyEngine + allAgents',
    epSrc.includes('onlyEngine: true') && epSrc.includes('allAgents: true') && epSrc.includes('settledUsd'));
  // K: no_credit diagnosis (Dec 24: Grok $5 funded yet no_credit,
  // generic label hid provider reason)
  check('K1 google 429 prepayment-depleted = billing', router._test.isBillingError(429,'RESOURCE_EXHAUSTED: prepayment credits depleted'));
  check('K2 plain 429 quota != billing', !router._test.isBillingError(429,'quota exceeded, retry later'));
  check('K3 provider detail extracted + key redacted', router._test.providerErrorDetail(JSON.stringify({error:{message:'team balance empty sk-abc123'}})).includes('team balance empty') && !router._test.providerErrorDetail(JSON.stringify({error:{message:'x sk-abc123'}})).includes('sk-abc123'));
  process.env.XAI_API_KEY='"quoted-key"';
  check('K4 env key wrapping quotes stripped', router._test.keyFor('xai')==='quoted-key');
  delete process.env.XAI_API_KEY;
  check('K5 endpoint surfaces attempt detail', epSrc.includes("a.httpStatus") && epSrc.includes('det ?'));
  // L: Grok via OpenRouter (Troy Dec 24 2026 — xAI team balance empty,
  // $20 min refused, OpenRouter has credits). Exact non-reasoning ID is
  // xAI-direct only; closest OpenRouter model x-ai/grok-4.20 same price.
  const grokOnly = router.routeFor('agent-default','grok',true);
  check('L1 Grok leg leads OpenRouter x-ai/grok-4.20 paid', grokOnly[0].provider==='openrouter' && grokOnly[0].model==='x-ai/grok-4.20' && grokOnly[0].paid===true && grokOnly[0].engine==='grok');
  check('L2 xAI direct remains Grok fallback second', grokOnly[1].provider==='xai' && grokOnly[1].model==='grok-4.20-0309-non-reasoning');
  check('L3 roster labels Grok via OpenRouter honestly', lib.AGENTS[0].provider==='openrouter' && /x-ai\/grok-4\.20/.test(lib.AGENTS[0].model));
  // Mocked complete(): OpenRouter key only, fetch stubbed — no network/spend.
  process.env.OPENROUTER_API_KEY='test-or-key'; delete process.env.XAI_API_KEY;
  router.resetFundingCache();
  const realFetch = global.fetch; let seenUrl='', seenModel='', seenAuth='';
  global.fetch = async (url, opts) => { seenUrl=String(url); seenAuth=(opts.headers||{}).Authorization||'';
    seenModel=JSON.parse(opts.body).model;
    return { ok:true, status:200, text: async()=>JSON.stringify({choices:[{message:{content:'{"stance":"agree","claim":"or grok ok","confidence":0.8,"evidenceRefs":[],"unsupported":[]}'}}]}) }; };
  const rOr = await router.complete({ job:'agent-default', engine:'grok', onlyEngine:true,
    messages:[{role:'user',content:'ops check'}], maxTokens:100, timeoutMs:5000 });
  global.fetch = realFetch; delete process.env.OPENROUTER_API_KEY;
  check('L4 mocked Grok leg answers via OpenRouter URL+model+key', rOr.ok && rOr.provider==='openrouter' && rOr.model==='x-ai/grok-4.20' && rOr.engine==='grok' && seenUrl==='https://openrouter.ai/api/v1/chat/completions' && seenModel==='x-ai/grok-4.20' && seenAuth==='Bearer test-or-key');
  check('L5 no xAI attempt when OpenRouter answers', !(rOr.tried||[]).some(t=>/0309/.test(t)));
  console.log('\n' + pass + '/' + (pass + fail) + ' PASS' + (fail ? ' — ' + fail + ' FAIL' : ''));
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('CRASH', e); process.exit(1); });
