// planner.mjs — Question Router + Application Planner (spec §6–§7) en UNA llamada estructurada, con pre-ruteo
// determinista y validación del plan por código (cobertura exacta de field_refs, IDs existentes, claims no bloqueados).
import { callJson } from './llm.mjs';
import { loadModule, STRATEGIES, normalizeIntent, MODES, FORMATS, routingMode } from './strategies.mjs';
import { resolveFactual, subjectOf } from './facts.mjs';

const YEARS_RX = /(how many|cu[aá]ntos) (years|años)|years? of (experience|exp)|años de experiencia|years (with|in) /i;
const COVER_RX = /cover|carta|letter|motivation letter|carta de (presentaci[oó]n|motivaci[oó]n)/i;
const SENSITIVE_RX = /gender|g[eé]nero|race|ethnic|veteran|disabilit|discapacidad|pronoun|sexual|orientation|consent|i agree|terms|privacy|know anyone|conoc[eé]s a alguien|referr/i;

// ruteo determinista previo: lo que no necesita criterio no va al LLM
export function preRoute(field) {
  const l = (field.label || '').trim();
  const asks = /\b(list|enumerate|describe|which .* have you|what .* (do you|have you)|please (list|describe))/i.test(l);
  if (field.clase === 'cover_file' || (COVER_RX.test(l) && !/why|por qu[eé]/i.test(l))) return { intent: 'cover_letter', response_mode: 'subjective', answer_format: 'prose', reason: 'campo explícito de cover letter' };
  if (SENSITIVE_RX.test(l)) return { intent: 'unsupported_or_sensitive', response_mode: 'direct_fact', answer_format: 'option', reason: 'campo reservado al candidato' };
  if (YEARS_RX.test(l) && !asks && l.length < 160) return { intent: 'factual', response_mode: 'direct_fact', answer_format: 'number', fact_key: subjectOf(l), reason: 'pregunta de años de experiencia' };
  if (field.options?.length) return { intent: 'administrative', response_mode: 'direct_fact', answer_format: 'option', reason: 'campo de opciones' };
  // "Do you have experience with X?" → confirmación directa (sí/no + los nombres pertinentes), no narrativa
  if (routingMode() === 'r1' && /^(do|did|have|are|were|can|could|is|would) you\b/i.test(l) && !asks && !/why|how|tell us|describe/i.test(l)) return { intent: 'factual', response_mode: 'direct_fact', answer_format: 'boolean', reason: 'confirmación sí/no' };
  // "What X do you have experience with? Please list…" → descripción de hechos, sin evaluación editorial
  if (routingMode() === 'r1' && asks && /experience|experiencia|tools|technolog|applications|projects|languages|platforms/i.test(l) && !/why|how would|approach|motivat/i.test(l)) return { intent: 'experience', response_mode: 'fact_description', answer_format: YEARS_RX.test(l) || /list|enumerate/i.test(l) ? 'list' : 'short_text', reason: 'enumerar/describir hechos de experiencia' };
  return null;
}

export function validatePlan(plan, fields, ctx, application = null) {
  const errors = [], warnings = [];
  if (!plan || !Array.isArray(plan.field_plans)) return { ok: false, errors: ['plan sin field_plans'], warnings, plan };
  const seen = new Map();
  for (const fp of plan.field_plans) seen.set(Number(fp.field_ref), (seen.get(Number(fp.field_ref)) || 0) + 1);
  for (const f of fields) { const n = seen.get(Number(f.field_ref)) || 0; if (n === 0) errors.push(`field_ref ${f.field_ref} sin plan`); if (n > 1) errors.push(`field_ref ${f.field_ref} planificado ${n} veces`); }
  for (const fr of seen.keys()) if (!fields.some((f) => Number(f.field_ref) === fr)) { warnings.push(`field_ref ${fr} no existe en el pack: descartado`); }
  plan.field_plans = plan.field_plans.filter((fp) => fields.some((f) => Number(f.field_ref) === Number(fp.field_ref)));
  const dedup = new Set(); plan.field_plans = plan.field_plans.filter((fp) => { const k = Number(fp.field_ref); if (dedup.has(k)) return false; dedup.add(k); fp.field_ref = k; return true; });
  const reqIds = new Set((plan.core_requirements || []).map((r) => r.id));
  for (const fp of plan.field_plans) {
    const field = fields.find((f) => Number(f.field_ref) === fp.field_ref);
    const forced = field?.forced_intent;
    const norm = normalizeIntent(fp.intent);
    if (forced && fp.intent !== forced) { warnings.push(`[${fp.field_ref}] intent ${fp.intent} → forzado ${forced}`); fp.intent = forced; }
    else if (!norm) { warnings.push(`[${fp.field_ref}] intent desconocido "${fp.intent}" → fit`); fp.intent = 'fit'; }
    else fp.intent = norm;
    // response_mode / answer_format (R1): lo pre-ruteado manda; si el planner no lo dio, se deriva de la intención
    if (field?.response_mode) { fp.response_mode = field.response_mode; fp.answer_format = field.answer_format; }
    if (!MODES.includes(fp.response_mode)) fp.response_mode = /factual|administrative|unsupported/.test(fp.intent) ? 'direct_fact' : /motivation|cover_letter|judgment|identity/.test(fp.intent) ? 'subjective' : 'narrative';
    if (!FORMATS.includes(fp.answer_format)) fp.answer_format = fp.response_mode === 'direct_fact' ? (field?.options?.length ? 'option' : 'short_text') : fp.response_mode === 'fact_description' ? 'short_text' : 'prose';
    for (const key of ['evidence_ids', 'claim_ids', 'perspective_ids']) {
      const ids = Array.isArray(fp[key]) ? fp[key] : [];
      const unknown = ctx.validateIds(ids); const blocked = ctx.blockedIds(ids.filter((i) => !unknown.includes(i)));
      if (unknown.length) warnings.push(`[${fp.field_ref}] ${key} inexistentes: ${unknown.join(', ')}`);
      if (blocked.length) { errors.push(`[${fp.field_ref}] ${key} no elegibles (disputed/unverified/draft): ${blocked.join(', ')}`); }
      fp[key] = ids.filter((i) => !unknown.includes(i) && !blocked.includes(i));
      fp.removed_ids = [...(fp.removed_ids || []), ...unknown.map((i) => ({ id: i, why: 'inexistente' })), ...blocked.map((i) => ({ id: i, why: 'no elegible' }))];
    }
    fp.required_requirement_ids = (fp.required_requirement_ids || []).filter((r) => reqIds.has(r));
    if (STRATEGIES[fp.intent]?.prose && !fp.central_idea) warnings.push(`[${fp.field_ref}] sin central_idea`);
    if (STRATEGIES[fp.intent]?.prose && !fp.evidence_ids.length && !fp.perspective_ids.length && !/motivation/.test(fp.intent)) warnings.push(`[${fp.field_ref}] sin evidencia seleccionada`);
  }
  // interés declarado para ESTE puesto: tiene que ser el eje de la cover/motivación (jerarquía obligatoria)
  if (application?.declared_interest || application?.candidate_instruction) {
    const refs = plan.declared_motivation_refs || [];
    const motiv = plan.field_plans.filter((fp) => /cover_letter|motivation/.test(fp.intent));
    if (motiv.length && !refs.some((r) => /declared_interest|candidate_instruction/.test(String(r)))) errors.push('hay declared_interest/candidate_instruction para este puesto y el plan no lo usa como eje de la cover/motivación (declared_motivation_refs)');
  }
  // un claim bloqueado seleccionado no invalida el plan entero: se quitó y queda registrado; el error se convierte en warning
  const hard = errors.filter((e) => !/no elegibles/.test(e)); warnings.push(...errors.filter((e) => /no elegibles/.test(e)));
  return { ok: hard.length === 0, errors: hard, warnings, plan };
}

function fallbackPlan(fields, language) {
  return { language, primary_hiring_need: '', core_requirements: [], application_positioning: '', declared_motivation_refs: [], cross_field_rules: [], rejected_evidence: [], candidate_questions: [],
    field_plans: fields.map((f) => ({ field_ref: Number(f.field_ref), intent: f.forced_intent || 'fit', response_mode: f.response_mode || (f.forced_intent === 'factual' ? 'direct_fact' : 'narrative'), answer_format: f.answer_format || 'prose', confidence: 'low', classification_reason: 'fallback: planner no disponible', objective: f.label, central_idea: '', evidence_ids: [], claim_ids: [], perspective_ids: [], outline: [], avoid_topics: [], complementary_to: [], missing_facts: [], fact_key: f.fact_key || null, fallback: true })) };
}

export async function planApplication({ application, ctx, llm = callJson }) {
  const fields = application.fields.map((f) => { const pr = preRoute(f); return { ...f, forced_intent: pr?.intent, response_mode: pr?.response_mode, answer_format: pr?.answer_format, fact_key: pr?.fact_key, pre_route_reason: pr?.reason }; });
  const trace = { routing: routingMode(), pre_route: fields.map((f) => ({ field_ref: f.field_ref, forced_intent: f.forced_intent || null, response_mode: f.response_mode || null, answer_format: f.answer_format || null, reason: f.pre_route_reason || null })), attempts: [] };
  const language = application.posting.language || 'en';
  // pack solo factual/administrativo resoluble por código → sin planner
  const needsLlm = fields.some((f) => !f.forced_intent || STRATEGIES[f.forced_intent].prose || (f.forced_intent === 'factual' && resolveFactual(f, application.as_of).status !== 'resolved' && !f.options?.length));
  if (!needsLlm) { trace.skipped = 'todos los campos se resuelven por código'; return { ok: true, plan: fallbackPlan(fields, language), fields, trace, skipped: true }; }

  const system = loadModule('planner').text;
  const basePayload = {
    as_of: application.as_of, language_hint: language,
    posting: { company: application.posting.company, role: application.posting.title, text: (application.posting.text || '').slice(0, 9000) },
    company_brief: application.company_brief ? { note: 'facts vs INTERPRETATION are labelled inside; interpretations are hypotheses', text: application.company_brief.slice(0, 5000) } : undefined,
    cv_excerpt: { file: ctx.cvFile, text: ctx.cvText.slice(0, 4500) },
    fields: fields.map((f) => ({ field_ref: f.field_ref, label: f.label, field_type: f.field_type, max_chars: f.max_chars, required: f.required ?? null, options: f.options?.length ? f.options : undefined, forced_intent: f.forced_intent, forced_response_mode: f.response_mode, fact_key: f.fact_key })),
    fixed_candidate_data: application.fixed_data ? { note: 'known facts and defaults: never ask the candidate for these', ...application.fixed_data } : undefined,
    candidate_instruction: application.candidate_instruction || undefined,
    declared_interest: application.declared_interest || undefined,
    candidate_answers_for_this_application: application.qa_previas?.length ? application.qa_previas : undefined,
    previous_version: application.version_anterior || undefined,
    framing_constraints: ctx.factsToProtect,
    disputed_blocked: ctx.disputed,
    evidence_index: ctx.index(),
  };
  let errors = [];
  for (let attempt = 1; attempt <= 2; attempt++) {
    const user = 'APPLICATION (data):\n' + JSON.stringify({ ...basePayload, previous_attempt_errors: errors.length ? errors : undefined }, null, 1);
    const r = await llm('planner', { system, user });
    const v = r.ok ? validatePlan(r.json, fields, ctx, application) : { ok: false, errors: [r.err || 'planner sin JSON'], warnings: [] };
    trace.attempts.push({ attempt, ok: v.ok, errors: v.errors, warnings: v.warnings, model: r.model, backend: r.backend, ms: r.ms, usage: r.usage, cost: r.cost, raw: r.raw?.slice(0, 20000), system_version: loadModule('planner').version, user });
    if (v.ok) { v.plan.language = v.plan.language || language; return { ok: true, plan: v.plan, fields, trace, validation: v }; }
    errors = v.errors;
  }
  // dos intentos fallidos: plan de respaldo → los campos de prosa terminan en revisión humana (nunca aprobación por default)
  const plan = fallbackPlan(fields, language);
  trace.fallback = true;
  return { ok: false, plan, fields, trace, err: errors.join('; ') };
}
