// node --test app/auto/test/   — integración del orquestador con LLM simulado (casos de la spec §13)
import { test as __t } from 'node:test';
import { loadContext as __lc } from '../context.mjs';
// los tests de datos usan el perfil del autor original (fixtures UENI/NaturalOrder); con otro perfil se saltean
const __skip = !__lc().items.some((i) => /muvinai/i.test(i.title)) && 'perfil distinto al de las fixtures';
const test = (name, fn) => __t(name, { skip: __skip }, fn);
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
process.env.WF_TRACES_DIR = mkdtempSync(join(tmpdir(), 'wf-traces-')); // las trazas de test no van a app/data/traces
process.env.WF_COVER_MODE = 'legacy'; // estos casos ejercitan planner→writer→evaluador sobre la cover (campo 5); el flujo libre se testea en cover.test.mjs
import { setLlm } from '../llm.mjs';
import { runApplication } from '../workflow.mjs';
import { makeMock } from './mock-llm.mjs';

const fixture = () => JSON.parse(readFileSync(new URL('./fixtures/ueni.json', import.meta.url), 'utf8'));
const DISPUTED = 'At SimpleFi we built payment infrastructure for merchants, and NaturalOrder now includes tools for small card stores to keep their online inventory in sync.';
const CLEAN = 'Dear UENI team,\n\nOver the past few years I have led engineering teams and owned product decisions. I would like to keep doing both as AI becomes part of how we build software.\n\nAt Muvinai I developed an AI customer service agent and an evaluation platform; during the internal pilot the support team rated around 90% of its responses satisfactory.\n\nBest,\nIgnacio Barbero';
const run = async (opts, mutate) => { const app = fixture(); app.slug = 'test-' + (opts.slug || 'x'); mutate?.(app); const m = makeMock(opts); setLlm(m.fn); const r = await runApplication(app, {}); return { r, m }; };

test('UENI normalizado: el dato disputado de NaturalOrder se bloquea y se repara aunque el writer lo escriba', async () => {
  const { r, m } = await run({ slug: 'ueni-disputed', writerText: (ref, n) => (ref === 5 && n === 1 ? `Dear UENI team,\n\n${DISPUTED}\n\nBest,\nIgnacio Barbero` : CLEAN) });
  const cover = r.respuestas.find((x) => x.field_ref === 5);
  assert.equal(cover.estado, 'validated');
  assert.ok(!/inventory in sync/.test(cover.texto));
  const tf = r.trace.fields.find((f) => f.field_ref === 5);
  assert.equal(tf.attempts.filter((a) => a.kind === 'write' || a.kind === 'repair').length, 2, 'una escritura + una reparación');
  assert.ok(tf.attempts[0].evaluation.det.some((i) => /disputada/.test(i.reason)), 'el check de código lo detectó antes del evaluador');
  assert.equal(tf.attempts[0].evaluation.decision.target, 'planner', 'error de fuente → re-selección (re-plan), no retoque');
  assert.ok(tf.attempts.some((a) => a.kind === 'replan'), 'hubo re-plan del campo');
  assert.ok(m.counts.planner >= 2);
  assert.ok(existsSync(r.trace_files.html) && existsSync(r.trace_files.json));
});

test('dato disputado persistente: tras los ciclos máximos la respuesta queda bloqueada, nunca "exitosa"', async () => {
  const { r } = await run({ slug: 'ueni-blocked', writerText: (ref) => (ref === 5 ? `Dear UENI team,\n\n${DISPUTED}\n\nBest,\nIgnacio Barbero` : CLEAN) });
  const cover = r.respuestas.find((x) => x.field_ref === 5);
  assert.equal(cover.estado, 'blocked');
  assert.equal(cover.texto, '', 'bloqueada → texto vacío en el contrato');
  assert.ok(cover.blockers.length >= 1 && /disputada/.test(cover.blockers[0]));
  assert.ok(/\[5\] blocked/.test(r.notas));
  assert.equal(r.trace.fields.find((f) => f.field_ref === 5).final.repairs, 2, 'máximo 2 reparaciones por campo');
  assert.equal(r.respuestas.find((x) => x.field_ref === 11).estado, 'validated', 'el otro campo conserva su validez');
});

test('UENI: motivación declarada preservada; el planner la recibe y el writer también', async () => {
  const { r, m } = await run({ slug: 'ueni-interest' });
  const planUser = m.calls.find((c) => c.stage === 'planner').user;
  assert.ok(planUser.includes('tengo claro que quiero seguir liderando equipos'), 'interés declarado en el payload del planner');
  const writerUser = m.calls.find((c) => c.stage === 'writer').user;
  assert.ok(writerUser.includes('declared_interest'));
  assert.deepEqual(r.trace.planner.plan.declared_motivation_refs, ['declared_interest']);
  assert.equal(m.counts.global_evaluator, 1, 'dos respuestas de prosa → una evaluación global');
});

test('conductual sin anécdota: se pide el hecho, no se fabrica', async () => {
  const { r, m } = await run({ slug: 'behavioral', writerText: (ref) => (ref === 11 ? '__needs_input__' : CLEAN) }, (app) => { app.fields[1].label = 'Tell us about a time you resolved a conflict in your team'; });
  const beh = r.respuestas.find((x) => x.field_ref === 11);
  assert.equal(beh.estado, 'needs_candidate_input'); assert.equal(beh.texto, '');
  assert.ok(r.preguntas_para_ignacio.some((q) => /anécdota/.test(q.pregunta) && q.para_field_refs.includes(11)));
  assert.equal(m.counts.evaluator, 1, 'no se evalúa lo que no se escribió');
});

test('evaluador caído → revisión humana, no aprobación por default', async () => {
  const { r } = await run({ slug: 'eval-down', failStages: ['evaluator'] });
  for (const x of r.respuestas) { assert.equal(x.estado, 'needs_human_review'); assert.ok(x.texto.length > 0, 'el texto se muestra marcado para revisar'); }
  assert.ok(/needs_human_review/.test(r.notas));
});

test('planner caído dos veces → plan de respaldo, nada se escribe sin plan', async () => {
  const { r, m } = await run({ slug: 'planner-down', failStages: ['planner'] });
  assert.equal(m.counts.planner, 2); assert.equal(m.counts.writer || 0, 0);
  assert.ok(r.respuestas.every((x) => x.estado === 'needs_human_review' && x.texto === ''));
  assert.equal(r.trace.planner.fallback, true);
});

test('pack solo factual: se resuelve por código sin planner, writer ni evaluador', async () => {
  const { r, m } = await run({ slug: 'factual-only' }, (app) => { app.fields = [{ field_ref: 20, label: 'How many years of experience do you have with Python?', field_type: 'text', max_chars: 10 }]; });
  assert.deepEqual(Object.keys(m.counts), []);
  assert.equal(r.respuestas[0].texto, '5'); assert.equal(r.respuestas[0].estado, 'validated');
  assert.equal(r.trace.planner.skipped, true);
});

test('años sin período verificable → pregunta al candidato (no se extrapola)', async () => {
  const { r } = await run({ slug: 'years-ts' }, (app) => { app.fields = [{ field_ref: 21, label: 'How many years of experience with TypeScript?', field_type: 'text', max_chars: 10 }]; });
  assert.equal(r.respuestas[0].estado, 'needs_candidate_input'); assert.equal(r.respuestas[0].texto, '');
  assert.equal(r.preguntas_para_ignacio.length, 1);
});

test('campo reservado (EEOC) no se responde', async () => {
  const { r, m } = await run({ slug: 'eeoc' }, (app) => { app.fields = [{ field_ref: 30, label: 'Gender', field_type: 'text', max_chars: 50 }, ...app.fields]; });
  assert.equal(r.respuestas.find((x) => x.field_ref === 30).estado, 'skipped_by_policy');
  assert.equal(m.calls.filter((c) => c.stage === 'writer').length, 2, 'solo los dos campos de prosa van al writer');
});

test('reparación global: solo el campo señalado se regenera; el otro conserva su versión', async () => {
  const { r, m } = await run({ slug: 'global-repair', global: (data, n) => (n === 1 ? { verdict: 'repair', issues: [{ field_refs: [11], type: 'redundant_argument', severity: 'major', spans: ['x'], repair_target: 'writer', instruction: 'quitar el argumento repetido' }], repair_field_refs: [11], summary: 'repetido' } : { verdict: 'pass', issues: [], repair_field_refs: [], summary: 'ok' }) });
  const f11 = r.trace.fields.find((f) => f.field_ref === 11), f5 = r.trace.fields.find((f) => f.field_ref === 5);
  assert.equal(f11.attempts.filter((a) => a.kind === 'global_repair').length, 1);
  assert.equal(f5.attempts.length, 1, 'el campo válido no se toca');
  assert.equal(m.counts.global_evaluator, 2, 'se repite la revisión global tras reparar');
  assert.ok(f11.attempts[1].repair_instructions.some((i) => /repetido/.test(i)));
});

test('score bajo persistente: tope de ciclos y revisión humana (sin aprobar)', async () => {
  const { r, m } = await run({ slug: 'low-score', evalScores: () => ({ relevance: 2, evidence: 2, coherence: 2, seniority: 2, voice: 2, core_capabilities: 2, evidence_quality: 2 }) });
  for (const x of r.respuestas) { assert.equal(x.estado, 'needs_human_review'); assert.equal(x.repairs, 2); }
  assert.ok(m.counts.writer <= 6, 'reparaciones acotadas por campo y por aplicación');
});

test('max_chars: el largo excedido se repara, nunca se corta a mitad de frase por código', async () => {
  const { r } = await run({ slug: 'maxchars', writerText: (ref, n) => (ref === 11 && n === 1 ? 'I ' + 'developed products with teams and this is quite long. '.repeat(60) : CLEAN) });
  const x = r.respuestas.find((f) => f.field_ref === 11);
  assert.equal(x.estado, 'validated'); assert.ok(x.texto.length <= 1800);
  const tf = r.trace.fields.find((f) => f.field_ref === 11);
  assert.ok(tf.attempts[0].evaluation.det.some((i) => /caracteres/.test(i.reason)));
});

test('writer pide re-plan → el planner re-planifica el campo y se vuelve a escribir', async () => {
  const { r, m } = await run({ slug: 'replan', writerText: (ref, n) => (ref === 11 && n === 1 ? '__needs_replan__' : CLEAN) });
  const tf = r.trace.fields.find((f) => f.field_ref === 11);
  assert.ok(tf.attempts.some((a) => a.kind === 'replan' && a.ok));
  assert.equal(r.respuestas.find((f) => f.field_ref === 11).estado, 'validated');
  assert.equal(m.counts.planner, 2);
});

test('contrato externo: forma de salida intacta y sin IDs internos en los textos', async () => {
  const { r } = await run({ slug: 'contract' });
  for (const x of r.respuestas) { assert.ok(typeof x.field_ref === 'number' && typeof x.texto === 'string'); assert.ok(!/\b(ev|claim|per|int|ans)-[a-z0-9-]+/.test(x.texto)); }
  assert.ok(Array.isArray(r.preguntas_para_ignacio) && typeof r.notas === 'string');
  for (const f of r.trace.fields) { assert.ok(f.routing.intent && 'central_idea' in f.plan && Array.isArray(f.plan.evidence_ids) && Array.isArray(f.plan.rejected_evidence) && f.attempts[0].prompt.system && f.attempts[0].writer && f.attempts[0].evaluation.decision, 'traza por pregunta: intención, idea central, evidencia elegida/descartada, prompt, respuesta, evaluación'); }
});

test('best_candidate: se conserva la mejor versión válida, no la última', async () => {
  const sc = (n) => ({ core_capabilities: n, evidence_quality: n, seniority: n, voice: n, relevance: n, evidence: n, coherence: n });
  const { r } = await run({ slug: 'best-candidate',
    writerText: (ref, n) => (ref === 11 ? `Attempt ${n}: I led product and engineering teams and built an AI agent that stayed an internal test.` : CLEAN),
    evalScores: (data) => (/^Attempt 1/.test(data.answer) ? sc(3) : sc(2)) }); // 75 → 50 → 50
  const x = r.respuestas.find((f) => f.field_ref === 11);
  assert.ok(/^Attempt 1/.test(x.texto), 'se conserva el intento 1 (score 75) y no el último (50)');
  assert.equal(x.estado, 'needs_human_review');
  assert.equal(r.trace.fields.find((f) => f.field_ref === 11).final.best_attempt, 1);
  assert.ok(x.notas.some((n) => /best_candidate/.test(n)));
});

test('best_candidate: un intento con blockers nunca gana aunque tenga mejor score', async () => {
  const sc = (n) => ({ core_capabilities: n, evidence_quality: n, seniority: n, voice: n, relevance: n, evidence: n, coherence: n });
  const { r } = await run({ slug: 'best-candidate-blockers',
    writerText: (ref, n) => (ref === 11 ? (n === 1 ? 'Attempt 1: I co-founded SimpleFi and led the team.' : `Attempt ${n}: I joined SimpleFi early as Product & Tech Lead.`) : CLEAN),
    evalScores: (data) => (/^Attempt 1/.test(data.answer) ? sc(4) : sc(3)) });
  const x = r.respuestas.find((f) => f.field_ref === 11);
  assert.ok(/^Attempt 2/.test(x.texto) && !/co-founded/.test(x.texto));
});

test('interés declarado: un plan que no lo usa como eje es inválido y se reintenta', async () => {
  const { r, m } = await run({ slug: 'interest-hierarchy', planOverride: (data, n) => {
    const base = makeMock({}).fn; return base('planner', { system: '', user: 'x ' + JSON.stringify(data) }).then((p) => ({ ...p, declared_motivation_refs: n === 1 ? ['per-what-he-is-drawn-to-interview-2026-07-04'] : ['declared_interest'] }));
  } });
  assert.equal(m.counts.planner, 2, 'primer plan rechazado por ignorar el interés declarado; segundo ok');
  assert.ok(r.trace.planner.attempts[0].errors.some((e) => /declared_interest/.test(e)));
  assert.deepEqual(r.trace.planner.plan.declared_motivation_refs, ['declared_interest']);
});

test('preguntas: una sola por campo, y un campo ya respondido por Ignacio no se vuelve a preguntar', async () => {
  const label = 'How many years of experience do you have launching production-grade LLM applications?*';
  const { r: r1 } = await run({ slug: 'ask-once' }, (app) => { app.fields = [{ field_ref: 16, label, field_type: 'text', max_chars: 10 }, ...app.fields]; });
  assert.equal(r1.preguntas_para_ignacio.filter((q) => q.para_field_refs.includes(16)).length, 1, 'ai_agents es approx → una pregunta, no varias');
  const { r: r2, m } = await run({ slug: 'ask-answered', writerText: (ref) => (ref === 16 ? '1' : CLEAN) }, (app) => { app.fields = [{ field_ref: 16, label, field_type: 'text', max_chars: 10 }, ...app.fields]; app.qa_previas = [{ pregunta: `¿Cuántos años pongo en "${label}"?`, respuesta: 'pongamos 1' }]; });
  assert.equal(r2.preguntas_para_ignacio.filter((q) => q.para_field_refs.includes(16)).length, 0, 'ya respondido → no se re-pregunta');
  assert.equal(r2.respuestas.find((x) => x.field_ref === 16).texto, '1', 'lo redacta el writer con la respuesta de Ignacio');
  assert.ok(m.calls.some((c) => c.stage === 'writer' && c.user.includes('pongamos 1')));
});

test('R1: informativas sin evaluador editorial ni reparación; narrativas con el flujo completo; E1 selecciona el módulo', async () => {
  process.env.WF_ROUTING = 'r1';
  try {
    const { r, m } = await run({ slug: 'r1-modes', writerText: (ref, n, data) => (ref === 12 ? 'Yes. RaveUp festival clients (IllFest) and Infinita (Delaware).' : ref === 18 ? 'Customer-service agent for SportClub, built at Muvinai (about 1 year): designed for production, never launched; tested with the support team.' : CLEAN) },
      (app) => { app.fields = [...app.fields, { field_ref: 12, label: 'Do you have experience working with U.S. clients?*', field_type: 'text', max_chars: 500 }, { field_ref: 18, label: 'What production-grade LLM applications do you have experience with? Please list them and indicate how many years of experience you have with each.', field_type: 'textarea', max_chars: 1800 }, { field_ref: 16, label: 'How many years of experience do you have launching production-grade LLM applications?*', field_type: 'text', max_chars: 10 }]; });
    const by = (ref) => r.trace.fields.find((f) => f.field_ref === ref);
    assert.equal(by(12).routing.response_mode, 'direct_fact'); assert.equal(by(18).routing.response_mode, 'fact_description'); assert.equal(by(5).routing.response_mode, 'subjective');
    for (const ref of [12, 18]) { const f = by(ref); assert.equal(f.final.status, 'validated', `[${ref}] validada`); assert.equal(f.final.score, null, 'sin score narrativo'); assert.ok(f.attempts.every((a) => !a.evaluation?.llm_meta), 'sin evaluador editorial'); assert.equal(f.final.repairs, 0); }
    assert.equal(by(16).final.status, 'needs_candidate_input', 'años "lanzando a producción" no se infieren del intervalo de agentes');
    assert.ok(r.preguntas_para_ignacio.some((q) => /producción/.test(q.pregunta) && q.para_field_refs.includes(16)));
    assert.equal(m.calls.filter((c) => c.stage === 'evaluator').length, 2, 'solo las dos respuestas de prosa pasan por el evaluador');
    const w18 = m.calls.find((c) => c.stage === 'writer' && c.user.includes('"field_ref": 18'));
    assert.ok(/fact_description/.test(w18.system) && !/REFERENCIAS DE VOZ/.test(w18.system), 'writer informativo sin módulo de voz');
  } finally { delete process.env.WF_ROUTING; }
  process.env.WF_EVALUATOR = 'e1';
  try { const { m } = await run({ slug: 'e1' }); assert.ok(m.calls.find((c) => c.stage === 'evaluator').system.includes('Adjustments (E1)')); } finally { delete process.env.WF_EVALUATOR; }
});

test('informativas: una sola reparación y solo por consistencia; el evaluador global no las repara editorialmente', async () => {
  const { r, m } = await run({ slug: 'informative-global', writerText: (ref) => (ref === 18 ? 'Customer-service agent for SportClub at Muvinai, about 1 year; tested with the support team; never launched.' : CLEAN),
    global: (data, n) => ({ verdict: 'repair', issues: [{ field_refs: [18], type: 'redundant_text', severity: 'major', spans: ['x'], repair_target: 'writer', instruction: 'más detalle y personalidad' }, { field_refs: [18], type: 'contradiction', severity: 'major', spans: ['1 year'], repair_target: 'writer', instruction: 'align years with field 16' }], repair_field_refs: [18], summary: 'mock' }) },
    (app) => { app.fields = [...app.fields, { field_ref: 18, label: 'What production-grade LLM applications do you have experience with? Please list them and indicate how many years of experience you have with each.', field_type: 'textarea', max_chars: 1800 }]; app.qa_previas = [{ pregunta: 'años', respuesta: 'pongamos 1' }]; });
  const f = r.trace.fields.find((x) => x.field_ref === 18);
  assert.equal(f.final.repairs, 1, 'tope de una reparación para informativas aunque el global insista');
  assert.ok(f.attempts.every((a) => !a.evaluation?.llm_meta), 'nunca evaluador editorial');
  assert.ok(f.attempts.find((a) => a.kind === 'global_repair').repair_instructions.every((i) => !/personalidad/.test(i)), 'solo la contradicción llega como instrucción');
});

test('evaluador: un reintento ante JSON inválido; si vuelve a fallar → revisión humana con el raw guardado', async () => {
  let n = 0;
  const { r, m } = await run({ slug: 'eval-retry', evalScores: () => { n++; if (n === 1) throw new Error('JSON inválido'); return { relevance: 4, evidence: 4, coherence: 4, seniority: 4, voice: 4, core_capabilities: 4, evidence_quality: 4 }; } });
  assert.equal(m.calls.filter((c) => c.stage === 'evaluator').length, 3, 'dos campos + un reintento');
  assert.ok(r.respuestas.every((x) => x.estado === 'validated'));
  const a = r.trace.fields.flatMap((f) => f.attempts).find((a) => a.evaluation?.llm_meta?.retry_of);
  assert.ok(a && /JSON/.test(a.evaluation.llm_meta.retry_of.err));
});
