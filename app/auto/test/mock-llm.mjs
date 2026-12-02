// mock-llm.mjs — LLM simulado para tests: responde por etapa con planes/textos canónicos y permite inyectar fallas.
// makeMock({ writerText(field_ref, attempt), evalScores, failStages, planOverride }) → fn(stage, {system,user}) y su registro de llamadas.
export function makeMock(opts = {}) {
  const calls = [];
  const counts = {};
  const fn = async (stage, { system, user }) => {
    calls.push({ stage, system, user });
    counts[stage] = (counts[stage] || 0) + 1;
    if ((opts.failStages || []).includes(stage)) return { __error: `mock: ${stage} caído` };
    // cover letter libre (cover.mjs): prompt mínimo en prosa, sin JSON
    if (stage === 'writer' && /^Help me write a cover letter/.test(system)) return { texto: opts.coverText ? opts.coverText(user) : 'Dear team,\n\nI led product and engineering at Muvinai for the SportClub platform.\n\nIgnacio Barbero' };
    if (stage === 'factual_checker') return { issues: opts.checkerIssues ? opts.checkerIssues(user) : [] };
    const data = JSON.parse(user.slice(user.indexOf('{')));
    if (stage === 'planner') {
      if (opts.planOverride) return opts.planOverride(data, counts.planner);
      const fields = data.fields || [data.field];
      return {
        language: 'en', primary_hiring_need: 'lead AI product initiatives from discovery to delivery',
        core_requirements: [{ id: 'r1', text: 'evaluate AI solutions and trade-offs', priority: 'core', posting_support: 'evaluate the trade-offs' }],
        application_positioning: 'Product and engineering leader who has built and evaluated an AI agent.',
        declared_motivation_refs: ['declared_interest'],
        field_plans: fields.map((f) => ({
          field_ref: f.field_ref, intent: f.forced_intent || (/best fit/i.test(f.label) ? 'fit' : /why/i.test(f.label) ? 'motivation_company' : 'experience'), secondary_intents: [], confidence: 'high', classification_reason: 'mock',
          objective: f.label, central_idea: 'continuity between leading teams, owning product and adding AI with quality', required_requirement_ids: ['r1'],
          evidence_ids: opts.evidenceIds || ['ev-2021-2025-muvinai-cto-head-of-product-engineerin'], claim_ids: opts.claimIds || [], perspective_ids: [],
          outline: [{ purpose: 'positioning', point: 'declared interest' }], avoid_topics: [], complementary_to: fields.filter((x) => x.field_ref !== f.field_ref).map((x) => x.field_ref), missing_facts: [], fact_key: f.fact_key || null,
        })),
        rejected_evidence: [{ id: 'pf-04', reason: 'unverified portfolio text' }], cross_field_rules: ['letter carries thesis; fit carries detail'], candidate_questions: [],
      };
    }
    if (stage === 'writer') {
      const ref = data.field.field_ref; const n = counts[`w${ref}`] = (counts[`w${ref}`] || 0) + 1;
      const texto = opts.writerText ? opts.writerText(ref, n, data) : `Dear UENI team,\n\nOver the past few years I have led engineering teams and owned product decisions. I would like to keep doing both as AI becomes part of how we build software.\n\nAt Muvinai I developed an AI customer service agent and an evaluation platform; during the internal pilot the support team rated around 90% of its responses satisfactory.\n\nBest,\nIgnacio Barbero`;
      if (texto === '__needs_input__') return { field_ref: ref, status: 'needs_candidate_input', texto: '', claim_refs: [], missing_facts: [{ question: '¿Tenés una anécdota real para esta pregunta?', why: 'no hay ejemplo verificado' }], issues: [] };
      if (texto === '__needs_replan__') return { field_ref: ref, status: 'needs_replan', texto: '', claim_refs: [], missing_facts: [], issues: ['evidence does not support central idea'], plan_error: 'evidence mismatch' };
      return { field_ref: ref, status: 'generated', texto, claim_refs: [{ span: 'developed an AI customer service agent', claim_ids: ['ev-2021-2025-muvinai-cto-head-of-product-engineerin.c6'] }], missing_facts: [], issues: [] };
    }
    if (stage === 'evaluator') {
      const scores = opts.evalScores ? opts.evalScores(data, counts.evaluator) : { relevance: 4, evidence: 4, coherence: 4, seniority: 4, voice: 4, authenticity: 4, specificity: 4, core_capabilities: 4, evidence_quality: 4, scope_accuracy: 4, concreteness: 4, actions_outcomes: 4 };
      return { grounding: opts.grounding ? opts.grounding(data, counts.evaluator) : 'PASS', claim_checks: [], scores, score_notes: {}, issues: opts.evalIssues ? opts.evalIssues(data, counts.evaluator) : [], better_evidence_ids: opts.betterEvidence ? opts.betterEvidence(data, counts.evaluator) : [], review_required: false, summary: 'mock ok' };
    }
    if (stage === 'global_evaluator') return opts.global ? opts.global(data, counts.global_evaluator) : { verdict: 'pass', issues: [], repair_field_refs: [], summary: 'mock: no redundancy' };
    return { __error: `mock: etapa desconocida ${stage}` };
  };
  return { fn, calls, counts };
}
