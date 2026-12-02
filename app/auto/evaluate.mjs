// evaluate.mjs — validación por respuesta (spec §10) y evaluación global (spec §11).
//   deterministicChecks → formato, largo, idioma, patrones prohibidos, claims disputados, IDs internos (código, sin LLM)
//   evaluateField       → checks + evaluador LLM independiente (recibe fuentes originales, no el claim_map como prueba) + decisión por código
//   evaluateApplication → contradicciones / redundancia entre campos → repair_field_refs
import { callJson, LIMITS } from './llm.mjs';
import { loadModule, STRATEGIES, scoreRubric, strategyFor, evaluatorModule } from './strategies.mjs';
import { OVERRIDES } from './context.mjs';

const EN = /\b(the|and|with|that|have|for|this|from|would|which|been|about)\b/gi;
const ES = /\b(que|con|para|una|los|las|del|por|como|pero|donde|también|más)\b/gi;
export function detectLanguage(text = '') { const en = (text.match(EN) || []).length, es = (text.match(ES) || []).length; return en + es < 4 ? null : es > en ? 'es' : 'en'; }

export function deterministicChecks({ text, field, language, ctx }) {
  const issues = [];
  const add = (type, severity, span, reason, target = 'writer') => issues.push({ type, severity, span, reason, target, source: 'code' });
  if (!text || !text.trim()) { add('format', 'blocker', '', 'texto vacío'); return issues; }
  if (field.max_chars && text.length > field.max_chars) add('format', 'blocker', text.slice(field.max_chars - 40, field.max_chars + 40), `tiene ${text.length} caracteres; máximo ${field.max_chars}. Recortar sin cortar frases ni perder los hechos.`);
  const lang = detectLanguage(text); if (lang && language && lang !== language) add('language', 'blocker', text.slice(0, 80), `idioma detectado ${lang}; se pidió ${language}`);
  for (const d of (ctx?.overrides || OVERRIDES).disputed_claims || []) { const m = text.match(new RegExp(d.pattern, 'i')); if (m && !(d.exception_pattern && new RegExp(d.exception_pattern, 'i').test(text))) add('factual', 'blocker', m[0], `afirmación disputada (${d.id}): ${d.scope}`, 'planner'); }
  for (const f of (ctx?.overrides || OVERRIDES).forbidden_patterns || []) { const m = text.match(new RegExp(f.pattern, 'i')); if (m) add(f.id === 'fp-internal-ids' ? 'format' : /agents-production|cofounded|years-programming|trading|code-daily|present-simplefi|plus30/.test(f.id) ? 'factual' : 'voice', f.severity, m[0], `${f.id}: ${f.reason}`); }
  if (/\[[^\]]{2,40}\]/.test(text) && !/^\s*\[/.test(text)) add('format', 'major', text.match(/\[[^\]]{2,40}\]/)[0], 'placeholder entre corchetes');
  return issues;
}

export const blockers = (issues) => issues.filter((i) => i.severity === 'blocker');

// grounding sin LLM para respuestas informativas: todo número del texto tiene que aparecer en la evidencia elegible, los datos
// fijos o las respuestas del candidato; los claim_refs del writer tienen que ser claims verificados.
export function informativeGrounding({ text, composed, application, ctx }) {
  const issues = [];
  const corpus = [JSON.stringify(composed?.resolved?.evidence || []), JSON.stringify(application?.fixed_data || {}), JSON.stringify(application?.qa_previas || []), composed?.resolved?.constraints || ''].join(' ').toLowerCase().replace(/[,.]/g, '');
  const nums = [...new Set((text.match(/\d[\d,.]*\+?%?/g) || []).map((n) => n.replace(/[,.](?=\d{3}\b)/g, '').replace(/[.,]$/, '')))];
  for (const n of nums) { const core = n.replace(/[+%]/g, ''); if (core.length < 1) continue; if (!corpus.includes(core.toLowerCase())) issues.push({ type: 'factual', severity: 'blocker', span: n, reason: `número sin respaldo en la evidencia elegible, los datos fijos ni las respuestas del candidato: "${n}"`, target: 'writer', source: 'code' }); }
  for (const ref of composed?.claim_refs || []) for (const id of ref.claim_ids || []) { const c = ctx?.claimById?.get(id) || ctx?.byId?.get(id); if (!c) issues.push({ type: 'factual', severity: 'major', span: ref.span, reason: `claim_ref a un id inexistente (${id})`, target: 'writer', source: 'code' }); else if (c.status !== 'verified') issues.push({ type: 'factual', severity: 'blocker', span: ref.span, reason: `claim_ref a un claim no elegible (${id}, ${c.status})`, target: 'writer', source: 'code' }); }
  return issues;
}

// Decide por código, nunca por autoevaluación: blockers → repair/blocked; score bajo → repair; evaluador caído → revisión humana.
export function decide({ strategy, det, llmEval, llmOk, limits = LIMITS }) {
  const issues = [...det, ...(llmEval?.issues || []).map((i) => ({ ...i, source: 'llm' }))];
  const bl = blockers(issues);
  const rub = scoreRubric(strategy.rubric, llmEval?.scores || {}, limits.min_dimension ?? 3);
  const grounding = llmEval?.grounding;
  let verdict = 'pass'; let target = null;
  // re-plan solo por problemas sustanciales de enfoque o selección de evidencia; lo demás se repara en el writer
  const substantial = bl.some((b) => b.target === 'planner') || issues.some((i) => i.source === 'llm' && i.target === 'planner' && i.severity !== 'minor' && /evidence|objective/.test(i.type) && (llmEval?.better_evidence_ids || []).length);
  if (!llmOk && strategy.prose) { verdict = 'needs_human_review'; }
  else if (bl.length || grounding === 'FAIL') { verdict = 'repair'; target = substantial ? 'planner' : bl.some((b) => b.target === 'candidate') ? 'candidate' : 'writer'; }
  else if (strategy.prose && (rub.score == null || rub.score < (limits.pass_score ?? 80) || rub.low.length)) { verdict = 'repair'; target = substantial ? 'planner' : 'writer'; }
  else if (llmEval?.review_required) verdict = 'needs_human_review';
  if (verdict === 'pass' && issues.some((i) => i.severity === 'major' && i.source === 'code')) { verdict = 'repair'; target = 'writer'; } // prohibidos "major" del código también se corrigen
  const instructions = issues.filter((i) => i.severity !== 'minor').map((i) => `[${i.type}/${i.severity}] "${(i.span || '').slice(0, 120)}": ${i.reason}${i.repair ? ' → ' + i.repair : ''}`);
  return { verdict, target, score: rub.score, low_dimensions: rub.low, missing_dimensions: rub.missing, blockers: bl, issues, instructions, grounding: grounding || (strategy.prose ? 'UNKNOWN' : 'N/A'), better_evidence_ids: llmEval?.better_evidence_ids || [] };
}

export async function evaluateField({ application, field, fieldPlan, plan, text, composed, ctx, llm = callJson, evaluator = evaluatorModule() }) {
  const strategy = strategyFor(fieldPlan);
  const language = fieldPlan.language || plan.language || application.posting.language;
  const det = deterministicChecks({ text, field, language, ctx: null });
  if (!strategy.prose) { det.push(...informativeGrounding({ text, composed, application, ctx })); return { strategy_prose: false, det, llm: null, llm_ok: true, decision: decide({ strategy, det, llmEval: null, llmOk: true }) }; }
  const system = loadModule(evaluator).text;
  const payload = {
    field: { field_ref: field.field_ref, label: field.label, max_chars: field.max_chars, language, intent: fieldPlan.intent, response_mode: fieldPlan.response_mode, secondary_intents: fieldPlan.secondary_intents || [] },
    rubric: strategy.rubric, answer: text,
    posting: { company: application.posting.company, role: application.posting.title, excerpt: (application.posting.text || '').slice(0, 6000) },
    company_brief: application.company_brief ? application.company_brief.slice(0, 3500) : undefined,
    planner_brief: { note: 'a brief, not a script: do not judge fidelity to it', objective: fieldPlan.objective, central_idea: fieldPlan.central_idea, other_fields_in_form: fieldPlan.complementary_to },
    declared_interest: application.declared_interest || undefined, candidate_instruction: application.candidate_instruction || undefined,
    eligible_sources: { evidence: composed.resolved.evidence, perspectives: composed.resolved.perspectives, framing_constraints: composed.resolved.constraints, candidate_answers: application.qa_previas || [] },
    disputed_blocked: composed.resolved.disputed,
    other_eligible_items_summary: ctx ? ctx.items.filter((i) => i.status === 'verified' && !composed.resolved.evidence.some((e) => e.id === i.id)).map((i) => `${i.id}: ${i.title}`) : undefined, // para detectar evidencia mejor descartada
    cv_excerpt: strategy.cv && ctx ? ctx.cvText.slice(0, 4500) : undefined,
    writer_claim_map: composed.claim_refs || [],
    voice_guide: loadModule('voice').text.split('\nREFERENCIAS DE VOZ')[0],
  };
  let r = await llm('evaluator', { system, user: 'EVALUATION TASK (data):\n' + JSON.stringify(payload, null, 1) });
  if (!r.ok) { const first = r; r = await llm('evaluator', { system, user: 'EVALUATION TASK (data):\n' + JSON.stringify(payload, null, 1) }); r.retry_of = { err: first.err, raw_head: (first.raw || '').slice(0, 600) }; } // un reintento ante JSON inválido / fallo
  const llmEval = r.ok ? r.json : null;
  return { strategy_prose: true, det, llm: llmEval, llm_ok: r.ok, llm_err: r.err, llm_meta: { model: r.model, backend: r.backend, ms: r.ms, usage: r.usage, cost: r.cost, module: evaluator, version: loadModule(evaluator).version, retry_of: r.retry_of, raw_head: r.ok ? undefined : (r.raw || '').slice(0, 600) }, decision: decide({ strategy, det, llmEval, llmOk: r.ok }) };
}

export async function evaluateApplication({ application, plan, answers, ctx, llm = callJson }) {
  // answers: [{field_ref, label, intent, texto}] solo campos de prosa generados
  const prose = answers.filter((a) => strategyFor(a).prose && a.texto);
  const informative = answers.filter((a) => !strategyFor(a).prose && a.texto);
  if (prose.length + informative.length < 2 || !prose.length) return { skipped: true, reason: 'menos de dos respuestas con texto (o ninguna de prosa)', verdict: 'pass', issues: [], repair_field_refs: [] };
  const system = loadModule('global').text;
  const payload = {
    posting: { company: application.posting.company, role: application.posting.title },
    application_plan: { positioning: plan.application_positioning, primary_hiring_need: plan.primary_hiring_need, cross_field_rules: plan.cross_field_rules, fields: plan.field_plans.map((f) => ({ field_ref: f.field_ref, intent: f.intent, central_idea: f.central_idea, complementary_to: f.complementary_to, avoid_topics: f.avoid_topics })) },
    declared_interest: application.declared_interest || undefined,
    answers: prose.map((a) => ({ field_ref: a.field_ref, label: a.label, intent: a.intent, texto: a.texto })),
    informative_answers: informative.length ? { note: 'direct facts / descriptions: check ONLY factual consistency with the other answers and the CV (years, status, attribution); no editorial judgement', items: informative.map((a) => ({ field_ref: a.field_ref, label: a.label, texto: a.texto })) } : undefined,
    cv_excerpt: ctx.cvText.slice(0, 4500),
    framing_constraints: ctx.factsToProtect,
    evidence_qualifiers: Object.fromEntries([...new Set(plan.field_plans.flatMap((f) => f.evidence_ids || []))].map((id) => [id, ctx.byId.get(id)?.qualifiers || []]).filter(([, q]) => q.length)),
  };
  const r = await llm('global_evaluator', { system, user: 'APPLICATION REVIEW (data):\n' + JSON.stringify(payload, null, 1) });
  if (!r.ok) return { skipped: false, available: false, err: r.err, verdict: 'needs_human_review', issues: [], repair_field_refs: [], meta: { model: r.model, ms: r.ms } };
  const j = r.json;
  const refs = [...new Set([...(j.repair_field_refs || []), ...(j.issues || []).filter((i) => i.severity !== 'minor').flatMap((i) => i.field_refs || [])].map(Number))].filter((x) => prose.some((a) => Number(a.field_ref) === x) || (informative.some((a) => Number(a.field_ref) === x) && (j.issues || []).some((i) => (i.field_refs || []).map(Number).includes(x) && /contradiction|cv_inconsistency/.test(i.type))));
  return { skipped: false, available: true, verdict: refs.length ? 'repair' : (j.verdict === 'repair' ? 'repair' : 'pass'), issues: j.issues || [], repair_field_refs: refs, summary: j.summary, meta: { model: r.model, backend: r.backend, ms: r.ms, usage: r.usage, cost: r.cost, version: loadModule('global').version } };
}
