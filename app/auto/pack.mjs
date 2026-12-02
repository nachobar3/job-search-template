// pack.mjs — Claude (headless, suscripción) arma el context pack SELECTIVO para GPT y elige el CV.
// Escribe app/data/packs/<slug>.json y devuelve el objeto. Claude lee el banco y pasa secciones, no archivos enteros
// (salvo reglas de voz y landmines, que van siempre).
import { spawn } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT, CANDIDATE, PROFILE, CANDIDATE_FILE } from '../db.js';

export const PACKS_DIR = join(REPO_ROOT, 'app', 'data', 'packs');

export function runClaude(prompt, { maxTurns = 25, timeoutMs = 10 * 60 * 1000, model } = {}) {
  return new Promise((resolve) => {
    const args = ['-p', prompt, '--output-format', 'json', '--dangerously-skip-permissions', '--max-turns', String(maxTurns)];
    if (model) args.push('--model', model);
    const child = spawn('claude', args, { cwd: REPO_ROOT, env: process.env });
    let out = '', err = '';
    const to = setTimeout(() => { try { child.kill('SIGKILL'); } catch {} }, timeoutMs);
    child.stdin.end();
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.on('close', (code) => {
      clearTimeout(to);
      let j = null; try { j = JSON.parse(out); } catch {}
      resolve({ ok: code === 0 && j && !j.is_error, result: j?.result ?? out, cost: j?.total_cost_usd ?? 0, err: err.slice(0, 500) });
    });
    child.on('error', (e) => { clearTimeout(to); resolve({ ok: false, result: '', err: String(e.message || e) }); });
  });
}

export async function buildPack({ posting, jd, preguntas, qaPrevias, brief, cambio, versionAnterior, salaryFields = [], lite = false }) {
  if (lite) return buildPackLite({ posting, jd, preguntas, salaryFields, cambio });
  const compensacion = JSON.parse(readFileSync(join(REPO_ROOT, 'app', 'config', 'profile.json'), 'utf8')).compensacion || {};
  const out = join(PACKS_DIR, `${posting.slug}.json`);
  const prompt = `Armá el CONTEXT PACK para que ChatGPT escriba las respuestas de desarrollo de UNA postulación de ${CANDIDATE}, y elegí el CV. Escribí el resultado como JSON en ${out} (creá el archivo; sobreescribí si existe). No escribas las respuestas: eso lo hace GPT. No toques ningún otro archivo salvo lo indicado para CV nuevo.

PUESTO: ${posting.empresa} · ${posting.rol} · ${posting.url}
IDIOMA DEL POSTING: detectalo del JD (en/es).
JD (texto del aviso):
<<<
${jd.slice(0, 9000)}
>>>
PREGUNTAS DE DESARROLLO DEL FORM (field_ref, label, max_chars):
${JSON.stringify(preguntas, null, 1)}
${qaPrevias.length ? `RESPUESTAS PREVIAS DE IGNACIO (ya verificadas; incluilas en qa_previas):\n${JSON.stringify(qaPrevias, null, 1)}` : ''}
${brief ? `COMPANY BRIEF (research hecho; copialo TAL CUAL en company_brief_opcional, sin resumir ni reescribir):\n${brief.slice(0, 6000)}` : ''}
${cambio ? `IGNACIO PIDIÓ ESTE CAMBIO sobre la versión anterior (ponelo en "cambio" y la versión anterior en "version_anterior"):\n${cambio}\n${JSON.stringify(versionAnterior)}` : ''}

LA HISTORIA PROFESIONAL (perfil/bio-profesional-en.md) y LAS PERSPECTIVAS (perfil/professional-perspectives.md) SE INYECTAN ENTERAS Y AUTOMÁTICAMENTE en el pack (campos "bio" y "perspectivas"): NO las copies ni resumas en "material". Leelas para saber qué ya está cubierto. En "material" va SOLO lo que no está ahí.
REGLA CLAVE: el material son HECHOS y anécdotas en sus palabras. NO incluyas instrucciones de qué ángulo tomar, qué nombrar de la empresa, con qué abrir, ni opiniones que GPT deba sostener: GPT decide qué vale la pena decir. Nada de "si se nombra algo de la empresa, que sea X" ni "abrir con Y".
FUENTES (leelas; sé SELECTIVO: pasá las SECCIONES pertinentes a este JD, no los archivos enteros):
- memoria-agente/voz-gpt.md → va ENTERO y SIN CAMBIOS en reglas_escritura (notas de framing y veracidad). NO uses otras notas de estilo con historia o referencias que GPT no puede usar.
- memoria-agente/experiencia-verificada.md → SOLO detalle que la bio no trae y que el JD pide (ej. la concurrencia del listener EVM 10s→2s, el issue-management de EdgeOS como "plataforma adoptada por varios equipos", cómo se armó el ground-truth de los 2000 casos). En TODO el material: pasá solo hechos y frases citables; quitá referencias a archivos, repos, sesiones, fechas de feedback y notas para Claude (GPT no ve nada fuera del pack).
- memoria-agente/intereses-motivaciones.md → la fórmula del "why" si hay pregunta de why/cover, MÁS la sección de motivación del dominio del puesto si hay una que aplique (ej. seguridad informática).
- el resto de memoria-agente/*.md (si existen) → solo si aportan algo que la bio no dice.
- memoria-agente/anecdotas.md → TODO lo que toque este dominio/empresa/rol (son sus palabras; valen oro).
- perfil/cv/src/cvs-meta.json + perfil/cv/src/<cv>.md → elegí el CV por tags/idioma; poné un resumen de 10 líneas del CV elegido en cv_resumen.
- Portfolio público: ${PROFILE.portfolio || '(sin portfolio)'}. GPT NO puede navegar: en "portfolio" poné el link + un EXTRACTO (hasta ~1500 chars) del case study pertinente leído de portfolio/0*-*.html (texto, sin HTML), más qué referenciar y qué no.

${cambio ? `EL CANDIDATO PIDIÓ (manda sobre cualquier regla de abajo, incluida idioma y CV):\n${cambio}\n\n` : ''}ELECCIÓN DE CV: elegí el .md de perfil/cv/src que mejor calce (tags en cvs-meta.json; ES solo si el posting está en español y es rol argentino). Si NINGUNO calza razonablemente y el puesto lo amerita, creá uno nuevo copiando el master más cercano a perfil/cv/src/cv-${posting.slug}.md, ajustando SOLO orden/énfasis de bullets reales (nada inventado), corré python3 perfil/cv/md2pdf.py sobre él, agregalo a cvs-meta.json con label/lang/tags, y marcá crear_nuevo=true con cv_motivo. Sé conservador: lo normal es usar uno existente. El PDF se sube SIEMPRE con nombre neutro (${CANDIDATE_FILE}_CV.pdf), así que el nombre del archivo NUNCA es motivo para crear un CV nuevo.

FORMATO EXACTO DEL JSON (todas las claves):
{"cv":{"file":"<nombre sin .md>","motivo":"...","crear_nuevo":false},
 "idioma":"en|es",
 "jd":"<JD recortado a lo relevante, <6000 chars>",
 "reglas_escritura":"<voz-gpt.md entero>",
 "material":[{"fuente":"archivo#sección","texto":"..."}],
 "portfolio":"...",
 "cv_resumen":"...",
 "qa_previas":[{"pregunta":"...","respuesta":"..."}],
 "company_brief_opcional":"... o \\"\\"",
 "cambio":"... o \\"\\"",
 "version_anterior":null,
 "preguntas":[{"field_ref":N,"label":"...","max_chars":N}],
 "salario_sugerido":"<EXACTAMENTE lo que va en el campo, en la unidad/moneda/formato que pide su label+descripción (ej. 8000 si pide USD/mes; 96000 si pide anual; 'ARS 13.500.000 – 15.500.000 / month' si pide moneda local y rango); \\"\\" solo si el form no pide salario>",
 "salario_motivo":"<1 línea: seniority estimado, banda publicada si hay, regla aplicada>"}
SALARIO: determinalo VOS (no se le pregunta al candidato). Si el tracker/respuestas previas ya traen un monto acordado para este puesto, usá ese. Si no, aplicá estas reglas al JD (seniority real del rol, mercado, banda publicada si la hay):
${JSON.stringify(compensacion, null, 1)}
Campo(s) de salario del form (label — descripción/ayuda; LEELA: si dice moneda local, rango, anual, etc., respetalo): ${JSON.stringify(salaryFields)}
Al terminar respondé solo: PACK_OK`;
  const r = await runClaude(prompt, { maxTurns: 30 });
  if (!existsSync(out)) return { ok: false, err: `pack no escrito: ${r.err || r.result?.slice?.(0, 300)}` };
  try { return { ok: true, pack: JSON.parse(readFileSync(out, 'utf8')), path: out, cost: r.cost }; }
  catch (e) { return { ok: false, err: `pack JSON inválido: ${e.message}` }; }
}

// Workflow v2 (app/auto/workflow.mjs): Claude solo elige CV, idioma y salario. El contexto para el writer lo arma
// context.mjs + el planner (determinista + 1 llamada estructurada), no esta sesión agéntica.
async function buildPackLite({ posting, jd, preguntas, salaryFields, cambio}) {
  const compensacion = JSON.parse(readFileSync(join(REPO_ROOT, 'app', 'config', 'profile.json'), 'utf8')).compensacion || {};
  const out = join(PACKS_DIR, `${posting.slug}.json`);
  const prompt = `Para UNA postulación de ${CANDIDATE}: elegí el CV, detectá el idioma del posting y determiná el salario a pedir. Escribí el resultado como JSON en ${out} (creá el archivo; sobreescribí si existe). No escribas respuestas. No toques ningún otro archivo salvo lo indicado para CV nuevo.

PUESTO: ${posting.empresa} · ${posting.rol} · ${posting.url}
JD (texto del aviso):
<<<
${jd.slice(0, 9000)}
>>>
PREGUNTAS DE DESARROLLO DEL FORM (solo para contexto): ${JSON.stringify(preguntas.map((q) => q.label))}

ELECCIÓN DE CV: elegí el .md de perfil/cv/src que mejor calce (tags en perfil/cv/src/cvs-meta.json; ES solo si el posting está en español y es rol argentino). Si NINGUNO calza razonablemente y el puesto lo amerita, creá uno nuevo copiando el master más cercano a perfil/cv/src/cv-${posting.slug}.md, ajustando SOLO orden/énfasis de bullets reales (nada inventado), corré python3 perfil/cv/md2pdf.py sobre él, agregalo a cvs-meta.json con label/lang/tags, y marcá crear_nuevo=true con cv_motivo. Sé conservador: lo normal es usar uno existente. El PDF se sube SIEMPRE con nombre neutro, así que el nombre del archivo NUNCA es motivo para crear un CV nuevo.

FORMATO EXACTO DEL JSON (todas las claves):
{"cv":{"file":"<nombre sin .md>","motivo":"...","crear_nuevo":false},
 "idioma":"en|es",
 "salario_sugerido":"<EXACTAMENTE lo que va en el campo, en la unidad/moneda/formato que pide su label+descripción (ej. 8000 si pide USD/mes; 96000 si pide anual; 'ARS 13.500.000 – 15.500.000 / month' si pide moneda local y rango); \"\" solo si el form no pide salario>",
 "salario_motivo":"<1 línea: seniority estimado, banda publicada si hay, regla aplicada>"}
SALARIO: determinalo VOS (no se le pregunta al candidato). Si el tracker/respuestas previas ya traen un monto acordado para este puesto, usá ese. Si no, aplicá estas reglas al JD (seniority real del rol, mercado, banda publicada si la hay):
${JSON.stringify(compensacion, null, 1)}
Campo(s) de salario del form (label — descripción/ayuda; LEELA: si dice moneda local, rango, anual, etc., respetalo): ${JSON.stringify(salaryFields)}
Al terminar respondé solo: PACK_OK`;
  const r = await runClaude(prompt, { maxTurns: 20 });
  if (!existsSync(out)) return { ok: false, err: `pack no escrito: ${r.err || r.result?.slice?.(0, 300)}` };
  try { return { ok: true, pack: { ...JSON.parse(readFileSync(out, 'utf8')), preguntas, lite: true }, path: out, cost: r.cost }; }
  catch (e) { return { ok: false, err: `pack JSON inválido: ${e.message}` }; }
}
