// node --test app/auto/test/cover.test.mjs — flujo LIBRE de cover letters (COVER-EXP.md): una llamada autónoma, sin plan ni evaluador editorial
import { test as __t } from 'node:test';
import { loadContext as __lc } from '../context.mjs';
// los tests de datos usan el perfil del autor original (fixtures UENI/NaturalOrder); con otro perfil se saltean
const __skip = !__lc().items.some((i) => /muvinai/i.test(i.title)) && 'perfil distinto al de las fixtures';
const test = (name, fn) => __t(name, { skip: __skip }, fn);
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
process.env.WF_TRACES_DIR = mkdtempSync(join(tmpdir(), 'wf-traces-'));
delete process.env.WF_COVER_MODE; // default = free
import { setLlm } from '../llm.mjs';
import { runApplication } from '../workflow.mjs';
import { makeMock } from './mock-llm.mjs';

const fixture = () => JSON.parse(readFileSync(new URL('./fixtures/ueni.json', import.meta.url), 'utf8'));
const run = async (opts) => { const app = fixture(); app.slug = 'cover-' + opts.slug; const m = makeMock(opts); setLlm(m.fn); return { r: await runApplication(app, {}), m }; };

test('cover libre: una sola llamada al writer con el prompt mínimo y el contexto completo; sin evaluador; validada si el checker no observa nada', async () => {
  const { r, m } = await run({ slug: 'ok' });
  const cover = r.respuestas.find((x) => x.field_ref === 5);
  assert.equal(cover.estado, 'validated');
  assert.ok(/Muvinai/.test(cover.texto));
  const w = m.calls.filter((c) => c.stage === 'writer' && /^Help me write a cover letter/.test(c.system));
  assert.equal(w.length, 1, 'una llamada libre para la cover');
  for (const b of ['JOB DESCRIPTION', 'PROFESSIONAL BACKGROUND', 'INTERESTS', 'FACTUAL CONSTRAINTS', 'FEEDBACK ON PREVIOUS COVER LETTERS', 'DETAIL VERIFIED AGAINST CODE']) assert.ok(w[0].user.includes(b), b);
  assert.ok(w[0].user.includes('tengo claro que quiero seguir liderando equipos'), 'interés declarado del puesto en INTERESTS');
  assert.ok(!/US market|Mercado US/i.test(w[0].user), 'la preferencia privada (mercado US) no viaja');
  assert.ok(!/argument_units|central_idea|hard_constraints/.test(w[0].user), 'nada del planner en el prompt');
  assert.equal(m.counts.factual_checker, 1);
  const evalsOnCover = m.calls.filter((c) => c.stage === 'evaluator' && /"field_ref": 5\b/.test(c.user));
  assert.equal(evalsOnCover.length, 0, 'sin evaluador editorial sobre la cover');
  const tf = r.trace.fields.find((f) => f.field_ref === 5);
  assert.equal(tf.attempts[0].kind, 'cover_free');
  assert.equal(r.trace.flags.cover_mode, 'free');
});

test('cover libre: observaciones del checker → revisión humana con el texto visible, sin reescritura automática', async () => {
  const { r, m } = await run({ slug: 'flag', checkerIssues: () => [{ span: 'I led product and engineering at Muvinai', type: 'scope', explanation: 'prueba' }] });
  const cover = r.respuestas.find((x) => x.field_ref === 5);
  assert.equal(cover.estado, 'needs_human_review');
  assert.ok(cover.texto.length > 0, 'el texto se muestra para revisar');
  assert.ok(cover.notas.some((n) => /checker factual: 1 observación/.test(n)));
  assert.equal(m.calls.filter((c) => c.stage === 'writer' && /^Help me/.test(c.system)).length, 1, 'no se reescribe');
});

test('cover libre: writer caído → revisión humana, nunca aprobación por default', async () => {
  const { r } = await run({ slug: 'down', coverText: () => '' });
  assert.equal(r.respuestas.find((x) => x.field_ref === 5).estado, 'needs_human_review');
});

test('WF_COVER_MODE=legacy: la cover vuelve por planner → writer JSON → evaluador', async () => {
  process.env.WF_COVER_MODE = 'legacy';
  try {
    const { r, m } = await run({ slug: 'legacy' });
    assert.equal(r.trace.flags.cover_mode, 'legacy');
    assert.equal(m.counts.factual_checker || 0, 0);
    assert.ok(m.calls.some((c) => c.stage === 'evaluator' && /"field_ref": 5\b/.test(c.user)));
    assert.equal(r.respuestas.find((x) => x.field_ref === 5).estado, 'validated');
  } finally { delete process.env.WF_COVER_MODE; }
});
