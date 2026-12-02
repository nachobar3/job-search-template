// node --test app/auto/test/   — unidades deterministas: contexto, facts, router/plan, composer, checks y decisión
import { test as __t } from 'node:test';
import { loadContext as __lc } from '../context.mjs';
// los tests de datos usan el perfil del autor original (fixtures UENI/NaturalOrder); con otro perfil se saltean
const __skip = !__lc().items.some((i) => /muvinai/i.test(i.title)) && 'perfil distinto al de las fixtures';
const test = (name, fn) => __t(name, { skip: __skip }, fn);
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadContext } from '../context.mjs';
import { yearsOf, resolveFactual, pickOption, mergeSpans, resolveFixed, matchOption } from '../facts.mjs';
import { preRoute, validatePlan } from '../planner.mjs';
import { buildPrompt } from '../composer.mjs';
import { deterministicChecks, decide, detectLanguage, informativeGrounding } from '../evaluate.mjs';
import { STRATEGIES, scoreRubric, modulesFor, moduleVersions } from '../strategies.mjs';

const ctx = loadContext({ cvFile: 'cv-zapp-ai-pm-en' });
const app = JSON.parse(readFileSync(new URL('./fixtures/ueni.json', import.meta.url), 'utf8'));
const MUVINAI = ctx.items.find((i) => /muvinai/i.test(i.title) && i.kind === 'professional_experience')?.id;

test('contexto: estados reales; el sync de NaturalOrder solo es elegible con la dirección correcta (tiendas → NaturalOrder)', () => {
  const no = ctx.byId.get('ev-own-naturalorder-app');
  assert.ok(no && no.status === 'verified' && /into its NaturalOrder collection/.test(no.text), 'la bio trae el hecho con la dirección correcta y queda elegible');
  assert.ok(ctx.disputed.some((d) => /NaturalOrder/.test(d.scope)), 'el framing invertido sigue bloqueado para el writer');
  const dsp = ctx.items.flatMap((i) => i.claims).filter((c) => c.status !== 'verified');
  assert.ok(dsp.length >= 1, 'hay claims no elegibles (draft)');
  assert.equal(ctx.items.filter((i) => i.kind === 'portfolio').length, 0, 'el portfolio no se indexa (derivado; sus hechos únicos ya están en la bio)');
  assert.ok(ctx.byId.get('ev-own-others')?.text.includes('falls back to a VLM'), 'el detalle del binder-scanner (umbral → VLM) ahora es evidencia verificada');
  assert.ok(ctx.items.find((i) => i.id === 'per-draft-topics-to-fill-in-in-his-own-words')?.status === 'draft', 'perspectivas [draft] marcadas');
  assert.ok(!ctx.items.some((i) => /ripio/i.test(i.source)), 'la carta de Ripio no es evidencia (solo estilo)');
  assert.equal(ctx.styleOnly.length, 0, 'la carta de Ripio no se usa ni como estilo (Ignacio 2026-11-24)');
  assert.equal(ctx.blockedIds(dsp.map((c) => c.id)).length, dsp.length, 'blockedIds detecta los disputados');
  assert.deepEqual(ctx.validateIds(['ev-no-existe', MUVINAI]), ['ev-no-existe']);
});

test('contexto: qualifiers preservados en el agente de SportClub y en SimpleFi', () => {
  const m = ctx.byId.get(MUVINAI);
  assert.ok(m.qualifiers.some((q) => /never went to production/.test(q)), 'piloto interno, nunca producción');
  const sf = ctx.items.find((i) => /simplefi/i.test(i.title) && i.kind === 'professional_experience');
  assert.ok(sf.qualifiers.some((q) => /not a founder/.test(q)), 'no fundador');
  const r = ctx.resolve({ evidence_ids: [MUVINAI], claim_ids: [] });
  assert.ok(r.evidence[0].claims.length > 3 && r.evidence[0].qualifiers.length >= 1);
  assert.ok(r.disputed.length >= 1, 'el writer recibe la lista de disputados');
});

test('contexto: resolve devuelve solo los claims pedidos y nunca uno no elegible', () => {
  const dsp = ctx.items.flatMap((i) => i.claims).find((c) => c.status !== 'verified');
  const item = ctx.byId.get(dsp.id.split('.c')[0]);
  const r = ctx.resolve({ evidence_ids: [item.id], claim_ids: [dsp.id] });
  assert.ok(!r.evidence.some((e) => e.claims.some((c) => c.id === dsp.id)));
  const m = ctx.byId.get(MUVINAI);
  const r2 = ctx.resolve({ evidence_ids: [MUVINAI], claim_ids: [m.claims[0].id] });
  assert.deepEqual(r2.evidence[0].claims.map((c) => c.id), [m.claims[0].id]);
});

test('facts: años por intervalos, sin extrapolar ni inventar meses', () => {
  const asOf = '2026-11-24';
  assert.equal(yearsOf('python', asOf).floor, 5);
  assert.equal(yearsOf('career_total', asOf).floor, 18);
  assert.equal(yearsOf('software_building', asOf).floor, yearsOf('python', asOf).floor, 'python no se extiende a toda la carrera');
  assert.equal(mergeSpans([['2024-01', '2025-06'], ['2025-01', '2026-08']], asOf).length, 1, 'solapados no se suman dos veces');
  assert.equal(yearsOf('typescript', asOf).years, null);
  assert.equal(resolveFactual({ label: 'How many years of Python experience do you have?' }, asOf).texto, '5');
  assert.equal(resolveFactual({ label: 'Years of experience with TypeScript?' }, asOf).status, 'needs_candidate_input');
  assert.equal(resolveFactual({ label: 'Years of experience building LLM agents?' }, asOf).status, 'needs_candidate_input', 'approx sin opciones → pedir dato');
  assert.equal(resolveFactual({ label: 'Years of experience building LLM agents?', options: ['0-1', '2-5', '5+'] }, asOf).texto, '2-5');
  assert.equal(pickOption(5, ['Less than 3 years', '3-5 years', 'More than 5 years']), '3-5 years');
  assert.equal(pickOption(18, ['0-2', '3-5']), null, 'sin opción que cubra → null → revisión humana');
});

test('router: pre-ruteo determinista', () => {
  assert.equal(preRoute({ label: 'Cover letter (Cover letter)', clase: 'cover_file' }).intent, 'cover_letter');
  assert.equal(preRoute({ label: 'How many years of experience with Python?' }).intent, 'factual');
  assert.equal(preRoute({ label: 'How many years of experience with Python?' }).fact_key, 'python');
  assert.equal(preRoute({ label: 'Gender' }).intent, 'unsupported_or_sensitive');
  const lst = preRoute({ label: 'What production-grade LLM applications do you have experience with? Please list them and indicate how many years of experience you have with each.' });
  assert.deepEqual([lst.intent, lst.response_mode, lst.answer_format], ['experience', 'fact_description', 'list'], 'una lista con años es descripción de hechos, no un número ni narrativa');
  const us = preRoute({ label: 'Do you have experience working with U.S. clients?*' });
  assert.deepEqual([us.intent, us.response_mode, us.answer_format], ['factual', 'direct_fact', 'boolean']);
  assert.equal(preRoute({ label: 'Which of the following statements best describes your English proficiency?*', options: ['A2', 'B2', 'C1'] }).response_mode, 'direct_fact');
  assert.equal(preRoute({ label: 'Cover letter (Cover Letter)', clase: 'cover_file' }).response_mode, 'subjective');
  assert.equal(preRoute({ label: 'Why do you want to work here?' }), null, 'las de criterio van al planner');
  assert.equal(preRoute({ label: 'Why this role? Please attach a motivation letter' }), null, '"why" no se fuerza a cover');
});

test('plan: cobertura exacta de field_refs, IDs inexistentes y claims bloqueados', () => {
  const fields = app.fields.map((f) => ({ ...f, forced_intent: f.clase === 'cover_file' ? 'cover_letter' : undefined }));
  const dsp = ctx.items.flatMap((i) => i.claims).find((c) => c.status !== 'verified');
  const plan = { field_plans: [
    { field_ref: 5, intent: 'fit', evidence_ids: [MUVINAI, 'ev-nope'], claim_ids: [dsp.id], perspective_ids: [], central_idea: 'x' },
    { field_ref: 11, intent: 'best_fit_whatever', evidence_ids: [MUVINAI], claim_ids: [], perspective_ids: [], central_idea: 'y' },
    { field_ref: 99, intent: 'fit' }] };
  const v = validatePlan(plan, fields, ctx);
  assert.equal(v.ok, true);
  assert.equal(v.plan.field_plans.length, 2, 'el field_ref inexistente se descarta');
  assert.equal(v.plan.field_plans[0].intent, 'cover_letter', 'el intent forzado gana');
  assert.equal(v.plan.field_plans[1].intent, 'fit', 'intent desconocido → fit con warning');
  assert.ok(!v.plan.field_plans[0].claim_ids.includes(dsp.id), 'claim no elegible (unverified/disputed) removido');
  assert.ok(!v.plan.field_plans[0].evidence_ids.includes('ev-nope'));
  assert.ok(v.warnings.some((w) => /no elegibles/.test(w)) && v.warnings.some((w) => /inexistentes/.test(w)));
  const v2 = validatePlan({ field_plans: [{ field_ref: 5, intent: 'cover_letter' }] }, fields, ctx);
  assert.equal(v2.ok, false, 'falta el 11 → inválido');
  const v3 = validatePlan({ field_plans: [{ field_ref: 5, intent: 'cover_letter' }, { field_ref: 5, intent: 'fit' }, { field_ref: 11, intent: 'fit' }] }, fields, ctx);
  assert.equal(v3.ok, false, 'duplicado → inválido');
});

test('composer: módulos por estrategia, datos de terceros fuera del system, versiones y refs', () => {
  const plan = { language: 'en', core_requirements: [{ id: 'r1', text: 'evaluate AI trade-offs' }], application_positioning: 'pos', cross_field_rules: [] };
  const fpCover = { intent: 'cover_letter', central_idea: 'ci', evidence_ids: [MUVINAI], claim_ids: [], perspective_ids: [], required_requirement_ids: ['r1'] };
  const c = buildPrompt({ application: app, field: app.fields[0], fieldPlan: fpCover, plan, ctx });
  assert.ok(/VOZ/.test(c.system) && !/STYLE SAMPLE/.test(c.system) && /CANDIDATE FRAMING/.test(c.system));
  assert.ok(!c.system.includes('ueni.com is looking for'), 'el posting no va al system');
  assert.ok(c.user.includes('ueni.com is looking for') && c.user.includes('disputed_do_not_state') && c.user.includes('declared_interest'));
  assert.deepEqual(Object.keys(c.versions).sort(), ['base', 'factual_integrity', 'strategies/cover_letter', 'voice']);
  assert.deepEqual(c.context_refs.evidence.map((e) => e.id), [MUVINAI]);
  const fpFact = { intent: 'factual', evidence_ids: [], claim_ids: [], perspective_ids: [] };
  const f = buildPrompt({ application: app, field: { field_ref: 7, label: 'Notice period?', max_chars: 100 }, fieldPlan: fpFact, plan, ctx });
  assert.ok(!/REFERENCIAS DE VOZ/.test(f.system), 'sin módulo de voz en un campo factual');
  assert.ok(!f.user.includes('posting_excerpt'), 'factual no lleva JD');
  assert.ok(!f.user.includes('cv_excerpt'));
  const fpMot = { intent: 'motivation_role', evidence_ids: [], claim_ids: [], perspective_ids: ['per-what-he-is-drawn-to-interview-2026-07-04'] };
  const m = buildPrompt({ application: app, field: app.fields[1], fieldPlan: fpMot, plan, ctx });
  assert.ok(m.user.includes('per-what-he-is-drawn-to') && !m.user.includes('cv_excerpt'), 'motivación: perspectivas sí, CV no');
  assert.ok(Object.keys(moduleVersions()).length >= 10);
});

test('checks deterministas: largo, idioma, disputados, prohibidos, IDs internos', () => {
  const f = { field_ref: 5, max_chars: 200 };
  const long = deterministicChecks({ text: 'a'.repeat(300), field: f, language: 'en' });
  assert.ok(long.some((i) => i.type === 'format' && i.severity === 'blocker'));
  const dsp = deterministicChecks({ text: 'NaturalOrder now includes tools for small card stores to keep their online inventory in sync with Shopify.', field: { max_chars: 1000 }, language: 'en' });
  const okdir = deterministicChecks({ text: 'NaturalOrder syncs each store\'s Shopify inventory into its NaturalOrder collection.', field: { max_chars: 1000 }, language: 'en' });
  assert.ok(!okdir.some((i) => /disputada/.test(i.reason)), 'la dirección correcta (tiendas → NaturalOrder) no se bloquea');
  assert.ok(deterministicChecks({ text: 'At Cabotia I piloted the agent.', field: { max_chars: 500 }, language: 'en' }).some((i) => /fp-cabotia/.test(i.reason)));
  assert.ok(dsp.some((i) => i.type === 'factual' && i.target === 'planner' && /disputada/.test(i.reason)), 'dato disputado → blocker con target planner');
  const fel = deterministicChecks({ text: 'I built fiscal e-invoicing for Shopify stores in Guatemala (FEL).', field: { max_chars: 1000 }, language: 'en' });
  assert.ok(!fel.some((i) => /disputada/.test(i.reason)), 'FEL/Shopify no es el claim disputado');
  const bad = deterministicChecks({ text: 'I co-founded SimpleFi and shipped the agent to production, rather than writing code daily. I write code daily with ev-own-naturalorder.', field: { max_chars: 5000 }, language: 'en' });
  const ids = bad.map((i) => i.reason.split(':')[0]);
  for (const k of ['fp-cofounded', 'fp-agents-production', 'fp-rather-than', 'fp-code-daily', 'fp-internal-ids']) assert.ok(ids.includes(k), k);
  const es = deterministicChecks({ text: 'Soy una persona que trabaja con equipos para que los productos lleguen a más gente, pero también con criterio.', field: { max_chars: 5000 }, language: 'en' });
  assert.ok(es.some((i) => i.type === 'language'), 'castellano en campo inglés → blocker');
  assert.equal(detectLanguage('I have worked with teams that build products for the market and this is about that.'), 'en');
  assert.equal(deterministicChecks({ text: 'Dear UENI team, I developed an AI agent during an internal pilot. Best, Ignacio', field: { max_chars: 5000 }, language: 'en' }).filter((i) => i.severity !== 'minor').length, 0);
});

test('scoring y decisión por código: umbrales, blockers, evaluador caído', () => {
  const cover = STRATEGIES.cover_letter;
  assert.equal(scoreRubric(cover.rubric, { relevance: 4, evidence: 4, coherence: 4, seniority: 4, voice: 4 }).score, 100);
  const r = scoreRubric(cover.rubric, { relevance: 3, evidence: 3, coherence: 3, seniority: 3, voice: 2 });
  assert.equal(r.score, 73); assert.deepEqual(r.low, ['voice']);
  const ok = decide({ strategy: cover, det: [], llmEval: { grounding: 'PASS', scores: { relevance: 4, evidence: 3, coherence: 4, seniority: 3, voice: 3 }, issues: [] }, llmOk: true });
  assert.equal(ok.verdict, 'pass');
  const low = decide({ strategy: cover, det: [], llmEval: { grounding: 'PASS', scores: { relevance: 2, evidence: 4, coherence: 4, seniority: 4, voice: 4 }, issues: [] }, llmOk: true });
  assert.equal(low.verdict, 'repair'); assert.equal(low.target, 'writer');
  const better = decide({ strategy: cover, det: [], llmEval: { grounding: 'FAIL', scores: {}, issues: [{ severity: 'blocker', type: 'factual', reason: 'x', target: 'planner' }], better_evidence_ids: ['ev-x'] }, llmOk: true });
  assert.equal(better.target, 'planner', 'evidencia mejor descartada → re-plan, no retoque');
  const down = decide({ strategy: cover, det: [], llmEval: null, llmOk: false });
  assert.equal(down.verdict, 'needs_human_review', 'evaluador caído → revisión humana, no aprobación');
  const fact = decide({ strategy: STRATEGIES.factual, det: [], llmEval: null, llmOk: true });
  assert.equal(fact.verdict, 'pass', 'factual sin blockers pasa sin evaluador narrativo');
  const majorCode = decide({ strategy: cover, det: [{ severity: 'major', type: 'voice', reason: 'fp-arc-cliche', source: 'code' }], llmEval: { grounding: 'PASS', scores: { relevance: 4, evidence: 4, coherence: 4, seniority: 4, voice: 4 }, issues: [] }, llmOk: true });
  assert.equal(majorCode.verdict, 'repair', 'patrón prohibido "major" también se corrige');
  assert.ok(modulesFor('factual').every((m) => m.name !== 'voice'));
});

test('writer simple (WF_WRITER_MODE=simple): prompt mínimo, banco amplio, sin outline ni reparto entre campos', () => {
  process.env.WF_WRITER_MODE = 'simple';
  try {
    const plan = { language: 'en', core_requirements: [], application_positioning: 'pos', cross_field_rules: ['r1'] };
    const fp = { intent: 'cover_letter', central_idea: 'ci', evidence_ids: [MUVINAI], claim_ids: [], perspective_ids: ['per-what-he-is-drawn-to-interview-2026-07-04'], outline: [{ purpose: 'x', objective: 'y' }], complementary_to: [11] };
    const c = buildPrompt({ application: app, field: app.fields[0], fieldPlan: fp, plan, ctx });
    assert.ok(/strongest reason/.test(c.system) && !/REFERENCIAS DE VOZ/.test(c.system) && c.system.length < 3500, 'system corto');
    const u = JSON.parse(c.user.slice(c.user.indexOf('{')));
    assert.deepEqual(Object.keys(u).sort(), ['central_idea_suggested', 'declared_motivation', 'disputed_do_not_state', 'evidence_bank', 'field', 'global_factual_constraints', 'job'].sort());
    assert.ok(u.evidence_bank.length >= 10 && u.evidence_bank.some((e) => e.id === MUVINAI), 'banco amplio: toda la bio verificada');
    assert.ok(u.evidence_bank.find((e) => e.id === MUVINAI).factual_constraints.some((q) => /never went to production/.test(q)));
    assert.ok(!c.user.includes('outline') && !c.user.includes('cross_field') && !c.user.includes('company_brief'));
    assert.equal(c.context_refs.mode, 'simple');
  } finally { delete process.env.WF_WRITER_MODE; }
});

test('datos fijos: el nivel de inglés confirmado se responde por código; opciones no capturadas ≠ dato desconocido', () => {
  const fixed = { defaults: { english_level: 'Advanced / professional', notice_period: 'None, available immediately', referral_who_referred_you: 'Nadie me refirió: dejar el campo EN BLANCO' } };
  const lbl = 'Which of the following statements best describes your English proficiency?*';
  assert.equal(resolveFixed(lbl, fixed).key, 'english_level');
  assert.equal(resolveFactual({ label: lbl }, '2026-11-24', fixed).status, 'resolved', 'sin opciones capturadas: se responde con el dato conocido, no se pregunta');
  assert.equal(resolveFactual({ label: lbl, options: ['Basic', 'Intermediate', 'Advanced / fluent'] }, '2026-11-24', fixed).texto, 'Advanced / fluent');
  assert.equal(resolveFactual({ label: lbl, options: ['A1', 'B1'] }, '2026-11-24', fixed).status, 'needs_human_review', 'dato conocido pero ninguna opción calza → humano, no pregunta al candidato');
  assert.equal(resolveFactual({ label: 'If someone referred you, write their name' }, '2026-11-24', fixed).texto, '', 'referido → en blanco');
  assert.equal(matchOption('C1 / Advanced', ['B2 - Upper intermediate', 'C1 - Advanced', 'C2']), 'C1 - Advanced');
  assert.equal(resolveFixed('How many years of Python?', fixed), null);
});

test('grounding informativo por código: números sin respaldo y claim_refs no verificados bloquean', () => {
  const composed = { resolved: { evidence: [{ id: 'x', claims: [{ id: 'x.c1', text: 'Checkout adopted by 180+ merchants; team of 8 engineers.' }] }], constraints: '' }, claim_refs: [] };
  const okIssues = informativeGrounding({ text: 'Yes. A crypto checkout adopted by 180+ merchants, with 8 engineers.', composed, application: { fixed_data: {}, qa_previas: [] }, ctx });
  assert.equal(okIssues.filter((i) => i.severity === 'blocker').length, 0);
  const bad = informativeGrounding({ text: 'Yes. A checkout adopted by 400 merchants since 2019.', composed, application: { fixed_data: {}, qa_previas: [] }, ctx });
  assert.deepEqual(bad.map((i) => i.span), ['400', '2019']);
  const qa = informativeGrounding({ text: 'About 1 year.', composed, application: { fixed_data: {}, qa_previas: [{ pregunta: 'años', respuesta: 'pongamos 1' }] }, ctx });
  assert.equal(qa.length, 0, 'la respuesta de Ignacio respalda el número');
  const badRef = informativeGrounding({ text: 'Yes.', composed: { ...composed, claim_refs: [{ span: 'Yes', claim_ids: ['ev-no-existe'] }] }, application: {}, ctx });
  assert.ok(badRef.some((i) => /inexistente/.test(i.reason)));
});

test('rúbricas: las dimensiones pedidas al evaluador son las que puntúa el código', () => {
  for (const [k, s] of Object.entries(STRATEGIES)) if (s.rubric) { const r = scoreRubric(s.rubric, Object.fromEntries(Object.keys(s.rubric).map((d) => [d, 4]))); assert.equal(r.score, 100, k); assert.deepEqual(r.missing, [], k); }
});

test('rollback r0: los pre-ruteos nuevos (sí/no, listas) no aplican', () => {
  process.env.WF_ROUTING = 'r0';
  try { assert.equal(preRoute({ label: 'Do you have experience working with U.S. clients?*' }), null); assert.equal(preRoute({ label: 'What LLM applications do you have experience with? Please list them.' }), null); }
  finally { delete process.env.WF_ROUTING; }
});

// feedback.mjs — pares de corrección como few-shot
import { pairsBlock } from '../feedback.mjs';
test('pairsBlock: excluye la empresa actual, respeta k y vuelve vacío sin pares', () => {
  const pairs = [
    { empresa: 'Kraken', pregunta: 'Why Kraken?', malo: 'draft A', bueno: 'mine A' },
    { empresa: 'Addi', pregunta: 'Why Addi?', malo: 'draft B', bueno: 'mine B' },
    { empresa: 'Rain', pregunta: 'Why Rain?', malo: 'draft C', bueno: 'mine C' },
  ];
  const b = pairsBlock(pairs, { empresa: 'kraken', k: 1 });
  assert.ok(b.startsWith('MY CORRECTIONS'));
  assert.ok(!b.includes('Kraken') && b.includes('Addi') && !b.includes('Rain'));
  assert.ok(b.includes('DRAFT I REJECTED:\ndraft B\nMY VERSION:\nmine B'));
  assert.equal(pairsBlock([], {}), '');
  assert.equal(pairsBlock(pairs.slice(0, 1), { empresa: 'Kraken' }), '');
});
