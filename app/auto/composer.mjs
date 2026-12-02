// composer.mjs — Prompt Composer determinista (spec §8): combina módulos versionados + plan de campo + contexto resuelto.
// Instrucciones en system (módulos propios + notas de framing del candidato); TODO lo de terceros (posting, brief) va
// como DATOS en el mensaje de usuario, serializado. Nunca trunca: la pregunta, las restricciones, los claims
// seleccionados ni los qualifiers. Devuelve referencias a fuentes para auditoría.
import { STRATEGIES, modulesFor, loadModule, strategyFor, routingMode } from './strategies.mjs';
import { feedbackExamplesBlock } from './feedback.mjs';

// modo experimental (2026-11-24): WF_WRITER_MODE=simple → cover letters con un prompt mínimo y un banco amplio de evidencia
export const writerMode = () => process.env.WF_WRITER_MODE || 'brief';

const CAP = { jd_full: 7000, jd_short: 2500, brief: 3500, cv: 4500, item_text: 3500 };
// unidades argumentales (máx. 3): acepta el esquema nuevo (argument_units) y el viejo (outline)
const units = (fp) => ((fp.argument_units || fp.outline || []).slice(0, 3)).map((u) => ({ purpose: (u.objective || u.point) ? `${u.purpose ? u.purpose + ': ' : ''}${u.objective || u.point}` : u.purpose, evidence_refs: u.evidence_ids || u.evidence_refs || [] }));
const cut = (s, n) => (s && s.length > n ? s.slice(0, n).replace(/\s+\S*$/, '') + ' […]' : s || '');

export function buildPrompt({ application, field, fieldPlan, plan, ctx, repair = null }) {
  const intent = fieldPlan.intent;
  if (writerMode() === 'simple' && intent === 'cover_letter') return buildSimplePrompt({ application, field, fieldPlan, plan, ctx, repair });
  const strategy = strategyFor(fieldPlan);
  const mods = strategy === STRATEGIES.fact_description ? [loadModule('base'), loadModule('factual_integrity'), loadModule(strategy.module)] : modulesFor(intent);
  const resolved = ctx.resolve(fieldPlan);
  const sys = [...mods.map((m) => m.text)];
  if (strategy.prose) sys.push('CANDIDATE FRAMING NOTES (his own notes on how to name delicate facts; authoritative):\n' + ctx.framing);
  if (strategy.prose) { const ex = feedbackExamplesBlock({ empresa: application.posting.company }); if (ex) sys.push(ex); } // correcciones de Ignacio (feedback.mjs)
  if (strategy.style_sample && ctx.styleOnly.length) sys.push('STYLE SAMPLE (a letter he wrote himself; register and tone only — EVERY FACT IN IT IS OUTDATED OR INCOMPATIBLE WITH CURRENT FRAMING; use none of them):\n' + ctx.styleOnly.map((s) => s.text).join('\n\n'));
  const payload = {
    field: { field_ref: field.field_ref, label: field.label, field_type: field.field_type || 'textarea', max_chars: field.max_chars, required: field.required ?? null, options: field.options?.length ? field.options : undefined, response_mode: routingMode() === 'r1' ? fieldPlan.response_mode : undefined, answer_format: routingMode() === 'r1' ? fieldPlan.answer_format : undefined, language: fieldPlan.language || plan.language || application.posting.language || 'en' },
    job: { company: application.posting.company, role: application.posting.title, posting_excerpt: strategy.jd === 'none' ? undefined : cut(application.posting.text, strategy.jd === 'full' ? CAP.jd_full : CAP.jd_short) },
    company_brief: strategy.brief && application.company_brief ? { note: 'optional context; verified facts vs interpretation are labelled inside; never state interpretations as facts; do not cite it to prove research', text: cut(application.company_brief, CAP.brief) } : undefined,
    // HARD: obligatorio. SOFT: brief editorial (el writer puede omitir, reordenar o simplificar). El detalle del plan queda en la traza.
    hard_constraints: {
      language: fieldPlan.language || plan.language || application.posting.language || 'en', max_chars: field.max_chars,
      candidate_instruction: application.candidate_instruction || undefined,
      declared_interest: application.declared_interest ? { text: application.declared_interest, rule: 'his own words for this role: the real reason he is interested; keep its meaning intact (where and how it appears is your call)' } : undefined,
      factual_constraints: [...new Set(resolved.evidence.flatMap((e) => e.qualifiers))],
      framing_constraints: resolved.constraints,
      disputed_do_not_state: resolved.disputed.map((d) => d.scope),
      other_fields: (fieldPlan.complementary_to || []).length ? `this form has other answers (${(fieldPlan.complementary_to || []).join(', ')}): do not repeat a paragraph or an opening verbatim; any pertinent verified fact may be used here even if it also appears there` : undefined,
    },
    brief: {
      intent, secondary_intents: fieldPlan.secondary_intents || [],
      primary_hiring_need: strategy.prose ? plan.primary_hiring_need : undefined,
      objective: fieldPlan.objective, central_idea: fieldPlan.central_idea,
      argument_units: units(fieldPlan),
      relevant_motivations: resolved.perspectives.map((p) => ({ id: p.id, title: p.title, text: cut(p.text, CAP.item_text) })),
      note: 'editorial brief, not a script: selected evidence and motivations are available to you, not mandatory',
    },
    fixed_candidate_data: !strategy.prose && application.fixed_data ? application.fixed_data : undefined,
    evidence: resolved.evidence.map((e) => ({ id: e.id, title: e.title, claims: e.claims })),
    cv_excerpt: strategy.cv ? { file: ctx.cvFile, note: 'what the reader already has: do not repeat, complement', text: cut(ctx.cvText, CAP.cv) } : undefined,
    candidate_answers: (application.qa_previas || []).length ? application.qa_previas : undefined,
    previous_version: application.version_anterior?.find?.((v) => v.field_ref === field.field_ref)?.texto || undefined,
    repair: repair ? { instructions: repair.instructions, previous_text: repair.previous_text, note: 'Fix ONLY what the instructions say; keep everything else; do not add new facts.' } : undefined,
  };
  for (const k of Object.keys(payload)) if (payload[k] === undefined) delete payload[k];
  return {
    system: sys.join('\n\n---\n\n'),
    user: 'FIELD TASK (data):\n' + JSON.stringify(payload, null, 1),
    versions: Object.fromEntries(mods.map((m) => [m.name, m.version])),
    context_refs: { evidence: resolved.evidence.map((e) => ({ id: e.id, claims: e.claims.map((c) => c.id) })), perspectives: resolved.perspectives.map((p) => p.id), rejected: resolved.rejected, cv: ctx.cvFile },
    resolved,
  };
}

// Writer experimental simplificado: JD + motivación declarada + idea central + banco amplio de evidencia verificada + restricciones
// factuales de esa evidencia + voz compacta. Sin outline, sin reparto entre campos, sin brief de empresa, sin frases obligatorias.
function buildSimplePrompt({ application, field, fieldPlan, plan, ctx, repair }) {
  const mod = loadModule('writer_simple');
  const resolved = ctx.resolve(fieldPlan);
  const bankKinds = new Set(['profile', 'professional_experience', 'own_product', 'candidate_answer']);
  const bankIds = new Set([...ctx.items.filter((i) => bankKinds.has(i.kind) && i.status === 'verified').map((i) => i.id), ...(fieldPlan.evidence_ids || [])]);
  const bank = [...bankIds].map((id) => ctx.byId.get(id)).filter(Boolean).map((i) => ({ id: i.id, title: i.title, claims: i.claims.filter((c) => c.status === 'verified').map((c) => ({ id: c.id, text: c.text })), factual_constraints: i.qualifiers }));
  const motivations = [...(application.declared_interest ? [{ source: 'declared for this role (his words)', text: application.declared_interest }] : []), ...resolved.perspectives.map((p) => ({ source: p.title, text: cut(p.text, 1500) }))];
  const payload = {
    field: { field_ref: field.field_ref, label: field.label, max_chars: field.max_chars, language: fieldPlan.language || plan.language || application.posting.language || 'en' },
    job: { company: application.posting.company, role: application.posting.title, description: cut(application.posting.text, CAP.jd_full) },
    declared_motivation: motivations.length ? motivations : undefined,
    central_idea_suggested: fieldPlan.central_idea || undefined,
    evidence_bank: bank,
    global_factual_constraints: resolved.constraints,
    disputed_do_not_state: resolved.disputed.map((d) => d.scope),
    candidate_instruction: application.candidate_instruction || undefined,
    repair: repair ? { instructions: repair.instructions, previous_text: repair.previous_text, note: 'Fix the defects described; keep what works; do not add new facts.' } : undefined,
  };
  for (const k of Object.keys(payload)) if (payload[k] === undefined) delete payload[k];
  return {
    system: mod.text,
    user: 'COVER LETTER TASK (data):\n' + JSON.stringify(payload, null, 1),
    versions: { writer_simple: mod.version },
    context_refs: { evidence: bank.map((e) => ({ id: e.id, claims: e.claims.map((c) => c.id) })), perspectives: resolved.perspectives.map((p) => p.id), rejected: resolved.rejected, cv: ctx.cvFile, mode: 'simple' },
    resolved,
  };
}
