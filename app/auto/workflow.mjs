// workflow.mjs — orquestador v2 de respuestas de desarrollo (spec §3–§12). Etapas lógicas, pocas llamadas:
//   context → planner (router+planner, 1 llamada) → por campo: composer (código) → writer → checks (código) + evaluador
//   → decisión (código) → reparación acotada (writer o re-plan del campo) → evaluación global → contrato + traza.
// Contrato de salida = el del flujo anterior: { respuestas:[{field_ref, texto}], preguntas_para_ignacio:[...], notas }
// más `estados` por campo y `trace` (app/data/traces/<slug>.json|.html) para inspeccionar cada decisión.
import { writeFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT } from '../db.js';
import { callJson, LIMITS, stageConfig } from './llm.mjs';
import { loadContext } from './context.mjs';
import { planApplication, validatePlan } from './planner.mjs';
import { buildPrompt } from './composer.mjs';
import { evaluateField, evaluateApplication } from './evaluate.mjs';
import { resolveFactual, yearsOf } from './facts.mjs';
import { STRATEGIES, loadModule, moduleVersions, strategyFor, routingMode, evaluatorModule } from './strategies.mjs';
import { writeCover, checkCover, coverMode } from './cover.mjs';

export const tracesDir = () => process.env.WF_TRACES_DIR || join(REPO_ROOT, 'app', 'data', 'traces'); // leído al escribir: los tests usan un dir temporal
const now = () => new Date().toISOString();

function fixedData() {
  try { const p = JSON.parse(readFileSync(join(REPO_ROOT, 'app', 'config', 'profile.json'), 'utf8')); return { nombre: `${p.nombre} ${p.apellido}`, email: p.email, telefono: p.telefono, ciudad: p.ciudad, pais: p.pais, linkedin: p.linkedin, portfolio: p.portfolio, github: p.github, situacion_actual: p.situacion_actual, defaults: p.decisiones }; } catch { return {}; }
}

async function write({ application, field, fp, plan, ctx, llm, repair }) {
  const composed = buildPrompt({ application, field, fieldPlan: fp, plan, ctx, repair });
  const r = await llm('writer', { system: composed.system, user: composed.user });
  const j = r.ok ? r.json : null;
  const out = { status: j?.status || (r.ok ? 'generated' : 'error'), texto: typeof j?.texto === 'string' ? j.texto.trim() : '', claim_refs: j?.claim_refs || [], missing_facts: j?.missing_facts || [], issues: j?.issues || [], plan_error: j?.plan_error || null };
  if (out.status === 'generated' && !out.texto) out.status = 'error';
  composed.claim_refs = out.claim_refs;
  return { composed, writer: out, meta: { model: r.model, backend: r.backend, ms: r.ms, usage: r.usage, cost: r.cost, err: r.err, raw: (r.raw || '').slice(0, 12000) } };
}

async function replanField({ application, ctx, plan, fp, field, findings, llm }) {
  // re-plan acotado: mismo prompt del planner + instrucción de re-planificar SOLO este campo con los hallazgos
  const system = loadModule('planner').text + `\n\nRE-PLAN MODE: re-plan ONLY field_ref ${field.field_ref}. Keep every other field plan exactly as given in current_plan. Address the findings by ADDING or complementing evidence; keep the evidence already selected unless you state a concrete reason to drop an item (false, irrelevant, contradictory, or a justified change of focus) in "removed_evidence": [{"id": "...", "reason": "..."}]. Return the full plan object.`;
  const user = 'APPLICATION (data):\n' + JSON.stringify({ as_of: application.as_of, posting: { company: application.posting.company, role: application.posting.title, text: (application.posting.text || '').slice(0, 9000) }, field: { field_ref: field.field_ref, label: field.label, max_chars: field.max_chars, forced_intent: field.forced_intent }, current_plan: plan, findings, rejected_ids: [...(fp.evidence_ids || []), ...(fp.claim_ids || [])].filter((id) => findings.some((f) => /evidence|planner/.test(f))), declared_interest: application.declared_interest || undefined, candidate_instruction: application.candidate_instruction || undefined, framing_constraints: ctx.factsToProtect, disputed_blocked: ctx.disputed, evidence_index: ctx.index() }, null, 1);
  const r = await llm('planner', { system, user });
  if (!r.ok) return { ok: false, err: r.err, meta: { ms: r.ms, model: r.model } };
  const v = validatePlan(r.json, application.fields.map((f) => ({ ...f, forced_intent: plan.field_plans.find((p) => p.field_ref === Number(f.field_ref))?.forced_intent })), ctx);
  const nfp = v.plan?.field_plans?.find((p) => Number(p.field_ref) === Number(field.field_ref));
  if (!nfp) return { ok: false, err: 'el re-plan no trajo el campo', meta: { ms: r.ms, model: r.model } };
  // la evidencia previa se conserva salvo remoción justificada (nunca se pierde lo que ya sustentaba el argumento)
  const removed = (r.json.removed_evidence || nfp.removed_evidence || []).filter((x) => x && x.id && x.reason);
  const keep = (key) => [...new Set([...(fp[key] || []).filter((id) => !removed.some((x) => x.id === id || id.startsWith(x.id + '.'))), ...(nfp[key] || [])])];
  const merged = { ...nfp, evidence_ids: keep('evidence_ids'), claim_ids: keep('claim_ids'), perspective_ids: keep('perspective_ids'), replanned: true, removed_evidence: removed };
  return { ok: true, fp: merged, warnings: v.warnings, meta: { ms: r.ms, model: r.model, usage: r.usage, cost: r.cost } };
}

export async function runApplication(application, { llm = callJson, log = () => {} } = {}) {
  const t0 = Date.now();
  const ctx = loadContext({ cvFile: application.cv_file });
  application.fixed_data = application.fixed_data || fixedData();
  const trace = { application_id: application.application_id, slug: application.slug, started_at: now(), as_of: application.as_of, posting: { company: application.posting.company, title: application.posting.title, url: application.posting.url, language: application.posting.language }, cv_file: ctx.cvFile, models: Object.fromEntries(['planner', 'writer', 'evaluator', 'global_evaluator'].map((s) => [s, stageConfig(s)])), flags: { routing: routingMode(), evaluator: evaluatorModule(), writer_mode: process.env.WF_WRITER_MODE || 'brief', cover_mode: coverMode() }, prompt_versions: moduleVersions(), context: { items: ctx.items.length, disputed: ctx.disputed, unverified: ctx.items.filter((i) => i.status !== 'verified').map((i) => `${i.id} [${i.status}]`) }, declared_interest: application.declared_interest || null, candidate_instruction: application.candidate_instruction || null, fields: [], global: [], repairs_total: 0 };
  const limits = { perField: LIMITS.repair_cycles_per_field ?? 2, perApp: LIMITS.repair_cycles_per_application ?? 6 };

  // 1) router + planner
  const planning = await planApplication({ application, ctx, llm });
  const plan = planning.plan;
  trace.planner = { ...planning.trace, ok: planning.ok, skipped: !!planning.skipped, skipped_reason: planning.trace.skipped || null, err: planning.err, plan: { language: plan.language, primary_hiring_need: plan.primary_hiring_need, core_requirements: plan.core_requirements, application_positioning: plan.application_positioning, declared_motivation_refs: plan.declared_motivation_refs, cross_field_rules: plan.cross_field_rules, rejected_evidence: plan.rejected_evidence, candidate_questions: plan.candidate_questions } };
  log('planner:', planning.skipped ? 'omitido (todo factual)' : planning.ok ? `ok · ${plan.field_plans.length} campos · ${plan.language}` : `FALLÓ (${planning.err}) → plan de respaldo`);

  const states = new Map();
  for (const f of planning.fields) {
    const fp = plan.field_plans.find((p) => Number(p.field_ref) === Number(f.field_ref));
    states.set(Number(f.field_ref), { field: f, fp, status: 'planned', texto: '', attempts: [], questions: [], repairs: 0, notes: [] });
  }
  const traceOf = (st) => ({ field_ref: st.field.field_ref, label: st.field.label, max_chars: st.field.max_chars, required: st.field.required ?? null,
    routing: { intent: st.fp.intent, response_mode: st.fp.response_mode || null, answer_format: st.fp.answer_format || null, secondary_intents: st.fp.secondary_intents || [], confidence: st.fp.confidence, reason: st.fp.classification_reason, pre_route: st.field.pre_route_reason || null, fallback: !!st.fp.fallback },
    plan: { objective: st.fp.objective, central_idea: st.fp.central_idea, outline: st.fp.outline, requirement_ids: st.fp.required_requirement_ids, evidence_ids: st.fp.evidence_ids, claim_ids: st.fp.claim_ids, perspective_ids: st.fp.perspective_ids, avoid_topics: st.fp.avoid_topics, complementary_to: st.fp.complementary_to, missing_facts: st.fp.missing_facts, removed_ids: st.fp.removed_ids || [], rejected_evidence: plan.rejected_evidence || [], fact_key: st.fp.fact_key || null, replanned: !!st.fp.replanned },
    attempts: st.attempts, questions: st.questions, final: { status: st.status, texto: st.texto, best_attempt: st.best_attempt ?? null, score: st.evaluation?.decision?.score ?? null, verdict: st.evaluation?.decision?.verdict ?? null, grounding: st.evaluation?.decision?.grounding ?? null, repairs: st.repairs, notes: st.notes } });

  const answeredFor = (st) => (application.qa_previas || []).filter((q) => (q.pregunta || '').toLowerCase().includes((st.field.label || '').toLowerCase().slice(0, 40)));
  const addQuestion = (st, q, why) => { if (!q || st.questions.length) return; st.questions.push({ pregunta: q, por_que: `para el campo "${st.field.label}"${why ? ' · ' + why : ''}` }); }; // una sola por campo
  const stepEval = async (st, attempt) => {
    const ev = await evaluateField({ application, field: st.field, fieldPlan: st.fp, plan, text: st.texto, composed: attempt.composed, ctx, llm });
    attempt.evaluation = { det: ev.det, llm: ev.llm, llm_ok: ev.llm_ok, llm_err: ev.llm_err, llm_meta: ev.llm_meta, decision: ev.decision };
    st.evaluation = ev; st.status = ev.decision.verdict === 'pass' ? 'validated' : ev.decision.verdict === 'repair' ? 'needs_repair' : 'needs_human_review';
    log(`[${st.field.field_ref}] eval: ${ev.decision.verdict}${ev.decision.score != null ? ` · score ${ev.decision.score}` : ''}${ev.decision.blockers.length ? ` · ${ev.decision.blockers.length} blocker(s)` : ''}${ev.decision.target ? ` → ${ev.decision.target}` : ''}`);
  };
  const generate = async (st, { repair = null, kind = 'write' } = {}) => {
    const t = Date.now();
    const w = await write({ application, field: st.field, fp: st.fp, plan, ctx, llm, repair });
    const attempt = { n: st.attempts.length + 1, kind, target: repair?.target || null, at: now(), prompt: { system: w.composed.system, user: w.composed.user, versions: w.composed.versions }, context_refs: w.composed.context_refs, repair_instructions: repair?.instructions || null, writer: w.writer, writer_meta: w.meta, composed: w.composed, ms: Date.now() - t };
    st.attempts.push(attempt);
    if (w.writer.status === 'generated') { st.texto = w.writer.texto; st.status = 'generated'; await stepEval(st, attempt); }
    else if (w.writer.status === 'needs_candidate_input') { st.status = 'needs_candidate_input'; for (const m of w.writer.missing_facts) addQuestion(st, m.question || m.pregunta, m.why || m.por_que); if (!w.writer.missing_facts.length) addQuestion(st, `¿Qué dato me falta para responder "${st.field.label}"? (el writer pidió input sin especificar)`); }
    else if (w.writer.status === 'needs_replan') { st.status = 'needs_repair'; st.evaluation = { decision: { verdict: 'repair', target: 'planner', instructions: [`writer needs_replan: ${w.writer.plan_error || w.writer.issues.join('; ') || 'plan incompatible con los hechos'}`], blockers: [], issues: [] } }; }
    else { st.status = 'needs_human_review'; st.notes.push(`writer sin respuesta válida: ${w.meta.err || w.writer.status}`); }
    delete attempt.composed;
    return attempt;
  };
  const repairLoop = async (st) => {
    const maxField = strategyFor(st.fp).prose ? limits.perField : 1; // informativas: una sola reparación (consistencia/veracidad), nunca editorial
    while (st.status === 'needs_repair' && st.repairs < maxField && trace.repairs_total < limits.perApp) {
      st.repairs++; trace.repairs_total++;
      const d = st.evaluation.decision; const findings = d.instructions;
      if (d.target === 'candidate') { st.status = 'needs_candidate_input'; for (const i of d.issues.filter((x) => x.target === 'candidate')) addQuestion(st, i.repair || i.reason); break; }
      if (d.target === 'planner') {
        const rp = await replanField({ application, ctx, plan, fp: st.fp, field: st.field, findings, llm });
        st.attempts.push({ n: st.attempts.length + 1, kind: 'replan', at: now(), ok: rp.ok, err: rp.err, warnings: rp.warnings, meta: rp.meta, new_plan: rp.ok ? { central_idea: rp.fp.central_idea, evidence_ids: rp.fp.evidence_ids, claim_ids: rp.fp.claim_ids, perspective_ids: rp.fp.perspective_ids, outline: rp.fp.outline } : null, findings });
        if (rp.ok) { st.fp = rp.fp; const i = plan.field_plans.findIndex((p) => Number(p.field_ref) === Number(st.field.field_ref)); if (i >= 0) plan.field_plans[i] = rp.fp; }
        else { st.notes.push(`re-plan falló: ${rp.err}`); }
      }
      // lo que el evaluador pide (better_evidence_ids) tiene que estar en el prompt siguiente del writer
      const extra = (d.better_evidence_ids || []).filter((id) => ctx.has(id) && !ctx.blockedIds([id]).length);
      if (extra.length) { st.fp = { ...st.fp, evidence_ids: [...new Set([...st.fp.evidence_ids, ...extra.filter((id) => ctx.byId.has(id))])], claim_ids: [...new Set([...st.fp.claim_ids, ...extra.filter((id) => ctx.claimById.has(id))])] }; st.notes.push(`evidencia agregada por pedido del evaluador: ${extra.join(', ')}`); }
      await generate(st, { kind: 'repair', repair: { target: d.target, instructions: findings, previous_text: st.texto } });
    }
    pickBest(st);
    if (st.status === 'needs_repair') { // ciclos agotados
      const factual = st.evaluation.decision.blockers.some((b) => b.type === 'factual' || b.type === 'language');
      st.status = factual ? 'blocked' : 'needs_human_review';
      st.notes.push(factual ? `bloqueada tras ${st.repairs} reparaciones: quedan blockers factuales (${st.evaluation.decision.blockers.map((b) => b.reason).join(' | ').slice(0, 300)})` : `revisión humana tras ${st.repairs} reparaciones (score ${st.evaluation.decision.score ?? 'n/a'})`);
    }
  };

  // best_candidate: entre todos los intentos con texto y evaluación, el mejor VÁLIDO (sin blockers) por score; una reparación
  // global válida se prefiere si no pierde más de 5 puntos (corrigió redundancia entre campos). Veracidad antes que score.
  const pickBest = (st) => {
    const cands = st.attempts.filter((a) => a.writer?.status === 'generated' && a.writer.texto && a.evaluation?.decision);
    if (cands.length < 2) return;
    const valid = cands.filter((a) => !a.evaluation.decision.blockers.length && a.evaluation.llm_ok !== false);
    if (!valid.length) return;
    const score = (a) => a.evaluation.decision.score ?? -1;
    let best = valid.reduce((b, a) => (score(a) > score(b) ? a : b));
    const g = valid.filter((a) => a.kind === 'global_repair').pop(); if (g && score(g) >= score(best) - 5) best = g;
    const last = cands[cands.length - 1];
    if (best !== last) {
      st.texto = best.writer.texto; st.evaluation = { decision: best.evaluation.decision, llm: best.evaluation.llm };
      st.status = best.evaluation.decision.verdict === 'pass' ? 'validated' : 'needs_human_review';
      st.notes.push(`best_candidate: se conserva el intento ${best.n} (score ${score(best)}, sin blockers) en vez del último (intento ${last.n}, score ${score(last)}${last.evaluation.decision.blockers.length ? ', con blockers' : ''})`);
    }
    st.best_attempt = best.n;
  };
  // cover letter LIBRE (2026-11-25, variante A del experimento; COVER-EXP.md): una llamada autónoma a GPT con el contexto completo en
  // prosa; el plan del planner se ignora para este campo; sin evaluador editorial ni reparaciones; checker factual que solo registra.
  const isFreeCover = (st) => st.fp.intent === 'cover_letter' && coverMode() === 'free';
  const freeCover = async (st) => {
    const t = Date.now();
    const posting = { empresa: application.posting.company, rol: application.posting.title, jd_text: application.posting.text, idioma: application.posting.language };
    const prev = application.version_anterior?.find?.((v) => v.field_ref === st.field.field_ref)?.texto;
    const w = await writeCover({ posting, variant: 'A', declaredInterest: application.declared_interest || '', maxChars: st.field.max_chars, change: application.candidate_instruction ? { instruction: application.candidate_instruction, previous: prev } : null });
    const attempt = { n: 1, kind: 'cover_free', at: now(), prompt: { system: w.system, user: w.user, versions: { cover_free: w.prompt_version } }, writer: { status: w.ok ? 'generated' : 'error', texto: w.texto }, writer_meta: { model: w.model, backend: w.backend, params: w.params, ms: w.ms, usage: w.usage, cost: w.cost_usd, err: w.err }, ms: Date.now() - t };
    st.attempts.push(attempt);
    st.notes.push('cover letter libre: el plan del planner no se usó para este campo');
    if (!w.ok) { st.status = 'needs_human_review'; st.notes.push(`writer libre sin respuesta: ${w.err}`); return; }
    st.texto = w.texto; st.status = 'generated';
    const chk = await checkCover({ texto: w.texto, posting, llm });
    attempt.factual_check = chk;
    if (!chk.ok) { st.status = 'needs_human_review'; st.notes.push(`checker factual no disponible (${chk.err}): revisar a mano`); }
    else if (chk.issues.length) { st.status = 'needs_human_review'; st.notes.push(`checker factual: ${chk.issues.length} observación(es) → ` + chk.issues.map((i) => `[${i.type || 'issue'}] "${(i.span || '').slice(0, 80)}": ${i.explanation || ''}`).join(' | ').slice(0, 700)); }
    else st.status = 'validated';
    log(`[${st.field.field_ref}] cover libre: ${st.status}${chk.issues?.length ? ` · ${chk.issues.length} observación(es) del checker` : ''}`);
  };

  // 2) por campo: factual por código / sensible → humano / prosa → writer (en paralelo) + evaluación + reparación
  await Promise.all([...states.values()].map(async (st) => {
    if (isFreeCover(st)) return freeCover(st);
    const strat = strategyFor(st.fp);
    if (strat.resolver === 'human') { st.status = 'skipped_by_policy'; st.notes.push('campo reservado al candidato: lo decide el candidato en el form'); return; }
    if (strat.resolver === 'code' && answeredFor(st).length) { st.notes.push('El candidato ya respondió por este campo: lo redacta el writer con su respuesta, sin volver a preguntar'); }
    else if (strat.resolver === 'code') {
      const fr = resolveFactual(st.field, application.as_of, application.fixed_data);
      st.attempts.push({ n: 1, kind: 'resolver', at: now(), result: fr });
      if (fr.status === 'resolved') { st.texto = fr.texto; st.status = 'validated'; st.notes.push(`resuelto por código: ${fr.fact_key} = ${fr.texto}`); return; }
      if (fr.status === 'needs_candidate_input') { st.status = 'needs_candidate_input'; addQuestion(st, fr.question); return; }
      if ((st.fp.fact_key && yearsOf(st.fp.fact_key, application.as_of)) || (/years|años/i.test(st.field.label || '') && !/^(do|did|have|are|were|can|could|is|would) you\b/i.test(st.field.label || ''))) { st.status = 'needs_human_review'; st.notes.push(`factual sin resolver: ${JSON.stringify(fr.detail).slice(0, 200)}`); return; }
      // administrativo no numérico (notice period, ubicación…): writer con la estrategia factual + datos fijos, sin voz
    }
    if (st.fp.fallback) { st.status = 'needs_human_review'; st.notes.push('sin plan (planner no disponible): no se escribe sin plan'); return; }
    await generate(st);
    await repairLoop(st);
  }));

  // 3) evaluación global + reparación selectiva (solo si hay ≥2 respuestas de prosa validadas)
  const proseAnswers = () => [...states.values()].filter((s) => !isFreeCover(s) && (s.status === 'validated' || s.status === 'needs_human_review') && s.texto).map((s) => ({ field_ref: s.field.field_ref, label: s.field.label, intent: s.fp.intent, response_mode: s.fp.response_mode, texto: s.texto }));
  for (let round = 0; round < 2; round++) {
    const g = await evaluateApplication({ application, plan, answers: proseAnswers(), ctx, llm });
    trace.global.push({ round: round + 1, ...g });
    if (g.skipped || g.verdict !== 'repair' || trace.repairs_total >= limits.perApp) { if (g.verdict === 'needs_human_review') for (const s of states.values()) if (s.status === 'validated' && strategyFor(s.fp).prose) { s.status = 'needs_human_review'; s.notes.push(`evaluador global no disponible: ${g.err}`); } break; }
    log('global:', g.summary, '→ reparar', g.repair_field_refs);
    let changed = 0;
    for (const ref of g.repair_field_refs) {
      const st = states.get(Number(ref)); if (!st || st.repairs >= (strategyFor(st.fp).prose ? limits.perField : 1) || trace.repairs_total >= limits.perApp) continue;
      const informative = !strategyFor(st.fp).prose;
      const issues = g.issues.filter((i) => (i.field_refs || []).map(Number).includes(Number(ref)) && (!informative || /contradiction|cv_inconsistency/.test(i.type))); // informativas: solo consistencia factual
      if (!issues.length) continue;
      st.repairs++; trace.repairs_total++; changed++;
      await generate(st, { kind: 'global_repair', repair: { target: issues.some((i) => i.repair_target === 'planner') ? 'planner' : 'writer', instructions: issues.map((i) => `[${i.type}/${i.severity}] ${(i.spans || []).join(' | ').slice(0, 160)}: ${i.instruction}`), previous_text: st.texto } });
      await repairLoop(st);
    }
    if (!changed) break;
  }

  // 4) contrato de salida (sin estados internos en el texto; bloqueado ≠ éxito)
  const respuestas = [], preguntas = [], notas = [];
  for (const st of states.values()) {
    const ok = st.status === 'validated';
    const show = ok || st.status === 'needs_human_review'; // revisión humana: se muestra el texto marcado; bloqueado/pendiente: vacío
    respuestas.push({ field_ref: st.field.field_ref, texto: show ? st.texto : '', estado: st.status, intent: st.fp.intent, score: st.evaluation?.decision?.score ?? null, grounding: st.evaluation?.decision?.grounding ?? null, repairs: st.repairs, notas: st.notes, blockers: (st.evaluation?.decision?.blockers || []).map((b) => `${b.type}: ${b.reason}`) });
    for (const q of st.questions) { const prev = preguntas.find((p) => p.pregunta.toLowerCase() === q.pregunta.toLowerCase()); if (prev) prev.para_field_refs.push(st.field.field_ref); else preguntas.push({ ...q, para_field_ref: st.field.field_ref, para_field_refs: [st.field.field_ref] }); }
    if (!ok) notas.push(`[${st.field.field_ref}] ${st.status}${st.notes.length ? ': ' + st.notes.join(' · ') : ''}`);
  }
  // preguntas del planner: solo si el campo no quedó resuelto/validado por código ni ya tiene una pregunta propia
  const settled = new Set([...states.values()].filter((s) => s.status === 'validated' || s.questions.length).map((s) => Number(s.field.field_ref)));
  for (const q of plan.candidate_questions || []) if (q.question && !(q.for_field_refs || []).length || (q.for_field_refs || []).some((r) => !settled.has(Number(r)))) if (q.question && !preguntas.some((p) => p.pregunta.toLowerCase() === q.question.toLowerCase())) preguntas.push({ pregunta: q.question, por_que: q.why || 'lo pidió el planner', para_field_ref: (q.for_field_refs || [])[0] ?? null, para_field_refs: q.for_field_refs || [] });
  trace.fields = [...states.values()].map(traceOf);
  trace.finished_at = now(); trace.ms = Date.now() - t0;
  trace.usage = summarizeUsage(trace);
  const files = writeTrace(trace);
  return { respuestas, preguntas_para_ignacio: preguntas, notas: notas.join('\n'), plan, trace, trace_files: files, usage: trace.usage };
}

function summarizeUsage(trace) {
  const acc = {}; const add = (stage, m) => { if (!m) return; const a = (acc[stage] ||= { calls: 0, ms: 0, prompt_tokens: 0, completion_tokens: 0, cost_usd: 0 }); a.calls++; a.ms += m.ms || 0; a.prompt_tokens += m.usage?.prompt_tokens || ((m.usage?.input_tokens || 0) + (m.usage?.cache_creation_input_tokens || 0) + (m.usage?.cache_read_input_tokens || 0)); a.completion_tokens += m.usage?.completion_tokens || m.usage?.output_tokens || 0; a.cost_usd += m.cost || 0; };
  for (const a of trace.planner?.attempts || []) add('planner', a);
  for (const f of trace.fields) for (const a of f.attempts) { if (a.kind === 'replan') add('planner', a.meta); if (a.writer_meta) add('writer', a.writer_meta); if (a.evaluation?.llm_meta) add('evaluator', a.evaluation.llm_meta); }
  for (const g of trace.global) add('global_evaluator', g.meta);
  return acc;
}

// ---- traza: JSON completo + HTML navegable (lo sirve tracker-server en /mocks/<id>/trace) ----
export function writeTrace(trace) {
  const dir = tracesDir(); mkdirSync(dir, { recursive: true });
  const base = join(dir, trace.slug || `app-${trace.application_id}`);
  writeFileSync(base + '.json', JSON.stringify(trace, null, 1));
  writeFileSync(base + '.html', renderTraceHtml(trace));
  return { json: base + '.json', html: base + '.html' };
}
const esc = (s) => String(s ?? '').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
const pre = (x) => `<pre>${esc(typeof x === 'string' ? x : JSON.stringify(x, null, 1))}</pre>`;
const det = (title, body, open = false) => `<details${open ? ' open' : ''}><summary>${title}</summary>${body}</details>`;
export function renderTraceHtml(t) {
  const badge = (s) => `<span class="st ${esc(s)}">${esc(s)}</span>`;
  const fields = t.fields.map((f) => {
    const att = f.attempts.map((a) => {
      if (a.kind === 'resolver') return det(`Intento ${a.n} · resolver determinista`, pre(a.result));
      if (a.kind === 'replan') return det(`Intento ${a.n} · RE-PLAN ${a.ok ? 'ok' : 'falló'}`, pre({ findings: a.findings, new_plan: a.new_plan, warnings: a.warnings, err: a.err, meta: a.meta }));
      const ev = a.evaluation;
      return det(`Intento ${a.n} · ${a.kind}${a.target ? ' → ' + a.target : ''} · writer ${esc(a.writer?.status)}${ev?.decision ? ' · eval ' + esc(ev.decision.verdict) + (ev.decision.score != null ? ' ' + ev.decision.score : '') : ''} · ${a.ms} ms`,
        (a.repair_instructions ? det('Instrucciones de reparación', pre(a.repair_instructions), true) : '')
        + det('Prompt · system (' + Object.entries(a.prompt.versions).map(([k, v]) => `${k}@${v}`).join(', ') + ')', pre(a.prompt.system))
        + det('Prompt · user (datos)', pre(a.prompt.user))
        + det('Respuesta del writer', pre(a.writer), true)
        + (a.factual_check ? det('Checker factual (solo veracidad; registra, no repara)', pre(a.factual_check), true) : '')
        + (ev ? det('Evaluación · checks de código', pre(ev.det)) + det('Evaluación · evaluador independiente' + (ev.llm_ok ? '' : ' (NO DISPONIBLE: ' + esc(ev.llm_err) + ')'), pre(ev.llm)) + det('Decisión (código)', pre(ev.decision), true) : ''));
    }).join('');
    return `<section class="field"><h2>[${f.field_ref}] ${esc(f.label)} ${badge(f.final.status)}${f.final.score != null ? ` <span class="sc">score ${f.final.score}</span>` : ''}${f.final.grounding ? ` <span class="sc">grounding ${esc(f.final.grounding)}</span>` : ''}</h2>
      <div class="grid"><div><h3>Intención detectada</h3>${pre({ intent: f.routing.intent, secondary: f.routing.secondary_intents, confidence: f.routing.confidence, reason: f.routing.reason, pre_route: f.routing.pre_route, fallback: f.routing.fallback })}</div>
      <div><h3>Idea central y plan</h3>${pre({ central_idea: f.plan.central_idea, objective: f.plan.objective, outline: f.plan.outline, requirement_ids: f.plan.requirement_ids, avoid_topics: f.plan.avoid_topics, complementary_to: f.plan.complementary_to, fact_key: f.plan.fact_key, replanned: f.plan.replanned })}</div></div>
      <h3>Evidencia elegida</h3>${pre({ evidence_ids: f.plan.evidence_ids, claim_ids: f.plan.claim_ids, perspective_ids: f.plan.perspective_ids })}
      <h3>Evidencia descartada / removida</h3>${pre({ rejected_by_planner: f.plan.rejected_evidence, removed_by_validation: f.plan.removed_ids, missing_facts: f.plan.missing_facts })}
      ${f.questions.length ? '<h3>Preguntas al candidato</h3>' + pre(f.questions) : ''}
      <h3>Intentos (prompt → respuesta → evaluación → correcciones)</h3>${att}
      <h3>Resultado final</h3>${pre(f.final)}</section>`;
  }).join('');
  const style = `body{font:14px/1.45 system-ui,sans-serif;margin:0 auto;max-width:1200px;padding:16px;color:#222;background:#fafaf8}pre{white-space:pre-wrap;word-break:break-word;background:#f1f1ee;padding:8px;border-radius:6px;font-size:12px;max-height:520px;overflow:auto}details{margin:6px 0;border-left:3px solid #ddd;padding-left:10px}summary{cursor:pointer;font-weight:600}.field{border-top:2px solid #333;margin-top:24px;padding-top:8px}.grid{display:grid;grid-template-columns:1fr 1fr;gap:12px}.st{font-size:12px;padding:2px 8px;border-radius:10px;background:#ddd}.st.validated{background:#c9efc9}.st.blocked,.st.needs_human_review{background:#f6c9c9}.st.needs_candidate_input{background:#f8e3b0}.sc{font-size:12px;color:#555}h3{margin:14px 0 4px;font-size:14px}`;
  return `<!doctype html><meta charset="utf-8"><title>Traza · ${esc(t.posting.company)} · ${esc(t.posting.title)}</title><style>${style}</style>
<h1>Traza del workflow · ${esc(t.posting.company)} · ${esc(t.posting.title)}</h1>
<p>${esc(t.started_at)} · ${t.ms} ms · CV ${esc(t.cv_file)} · reparaciones ${t.repairs_total} · <a href="${esc(t.posting.url)}" target="_blank">aviso ↗</a></p>
${det('Modelos por etapa / versiones de prompts / uso', pre({ models: t.models, prompt_versions: t.prompt_versions, usage: t.usage, context: t.context }))}
${det('Interés declarado / instrucción del candidato', pre({ declared_interest: t.declared_interest, candidate_instruction: t.candidate_instruction }), !!(t.declared_interest || t.candidate_instruction))}
${det('Planner · plan de aplicación' + (t.planner?.skipped ? ' (omitido: todo factual)' : t.planner?.ok ? '' : ' (FALLÓ → respaldo)'), pre(t.planner?.plan) + det('Pre-ruteo determinista', pre(t.planner?.pre_route)) + (t.planner?.attempts || []).map((a) => det(`Intento ${a.attempt} · ${a.ok ? 'ok' : 'inválido'} · ${a.model} · ${a.ms} ms`, pre({ errors: a.errors, warnings: a.warnings }) + det('Prompt user (datos)', pre(a.user)) + det('Respuesta cruda', pre(a.raw)))).join(''), true)}
${fields}
<section class="field"><h2>Evaluación global de la aplicación</h2>${t.global.length ? t.global.map((g) => pre(g)).join('') : '<p>no corrió</p>'}</section>`;
}
