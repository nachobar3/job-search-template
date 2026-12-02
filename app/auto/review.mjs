// review.mjs — Claude (headless, con toda la memoria) revisa lo que escribió GPT contra el JD y el banco completo:
// ¿faltó un proyecto o un hecho que calzaba? ¿hay algo mal elegido o un claim que falla el test de entrevista?
// Si hay que corregir, agrega el material faltante al pack y devuelve la instrucción para una ronda más de GPT.
import { readFileSync, writeFileSync, existsSync, unlinkSync } from 'node:fs';
import { runClaude } from './pack.mjs';
import { CANDIDATE } from '../db.js';

export async function reviewAnswers({ posting, packPath, respuestas, preguntas }) {
  const out = packPath.replace(/\.json$/, '.review.json');
  if (existsSync(out)) unlinkSync(out);
  const prompt = `Sos el revisor de UNA postulación de ${CANDIDATE}. GPT escribió las respuestas de desarrollo a partir del pack ${packPath} (leelo: tiene el JD, el material que se le pasó y el CV elegido). Vos tenés acceso a TODO el banco (memoria-agente/*.md, perfil/, portfolio/*.html, pipeline/respuestas/, borradores) y GPT solo vio el pack.

PUESTO: ${posting.empresa} · ${posting.rol}
PREGUNTAS DEL FORM: ${JSON.stringify(preguntas)}
RESPUESTAS DE GPT:
${respuestas.map((r) => `[field_ref ${r.field_ref}]\n${r.texto}`).join('\n\n')}

Evaluá cada respuesta como EVALUADOR, no como coautor:
0. Cover letters: FALLA si abre con una tesis o reflexión sobre el problema de la empresa en vez de con algo personal y específico del candidato (relación con la empresa/dominio, o su arco). FALLA si repite párrafos de firma de otras cartas ("I use Claude Code constantly…", el párrafo de gap) sin que vengan al caso.
1. Pertinencia y CALIDAD DEL ARGUMENTO: ¿responde exactamente lo que se preguntó? En "why this company"/motivación: ¿la razón es sustantiva (el problema que resuelven, el producto, la industria, el equipo, algo que él vivió) o trivial (que sea remoto, la ubicación, beneficios, "me interesa porque es grande")? Una razón trivial o que podría decir cualquier candidato es FALLA aunque sea verdad. Preguntate: ¿un Senior Director serio diría esto en una entrevista como motivo? Si no, FALLA. (una pregunta de motivación no se responde con un inventario de experiencia ni con cómo implementaría algo). ¿Tiene una idea central clara?
2. Naturalidad y concisión: ¿suena a algo que el candidato diría espontáneamente en una entrevista? ¿Hay detalles técnicos, métricas o credenciales que se podrían borrar sin perder significado? ¿El largo es el que la pregunta pide (motivación: 60-130 palabras)?
3. Veracidad: títulos, roles y tiempos verbales exactos según perfil/bio-profesional-en.md (sección "Facts to protect") y memoria-agente/voz-gpt.md; frases prohibidas y claims disputados de app/config/evidence-overrides.json son FALLA; backtrack test (¿tendría que retroceder en entrevista?). Verificá contra el banco cualquier dato que GPT haya usado.
4. Hecho faltante: SOLO si un hecho del banco responde la pregunta claramente mejor que lo usado (no "podría agregar"). Pasalo como hecho en material_extra; NO dictes el ángulo ni la opinión.
No sugieras agregar credenciales, métricas ni detalle técnico. No reescribas vos. No impongas una apertura ni una estructura.

Escribí el resultado en ${out} como JSON:
{"ok": true|false,
 "material_extra": [{"fuente":"archivo#sección","texto":"<hechos citables, sin referencias a archivos ni notas internas>"}],
 "instruccion": "<qué corregir, en términos de pertinencia/naturalidad/veracidad/largo; sin dictar ángulo ni frases. Vacía si ok>",
 "motivo": "<1-3 líneas>"}
Sé conservador: ok=true si las respuestas ya usan lo mejor que hay. No pidas inventar nada. No toques ningún otro archivo. Respondé solo: REVIEW_OK`;
  const r = await runClaude(prompt, { maxTurns: 25 });
  if (!existsSync(out)) return { ok: true, skipped: true, err: r.err };
  let rev; try { rev = JSON.parse(readFileSync(out, 'utf8')); } catch (e) { return { ok: true, skipped: true, err: `review JSON inválido: ${e.message}` }; }
  if (!rev.ok && rev.material_extra?.length) {
    const pack = JSON.parse(readFileSync(packPath, 'utf8'));
    pack.material = [...(pack.material || []), ...rev.material_extra];
    writeFileSync(packPath, JSON.stringify(pack, null, 1));
  }
  return { ok: !!rev.ok, instruccion: rev.instruccion || '', motivo: rev.motivo || '', extra: rev.material_extra?.length || 0, cost: r.cost };
}
