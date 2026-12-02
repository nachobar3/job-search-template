// feedback.mjs — aprendizaje de las correcciones de Ignacio (2026-12-01).
// Regla: todo par (v_prev de GPT ≠ v_final guardado por Ignacio en el tracker) ES una corrección: la versión original era
// insatisfactoria. No hay marcado manual.
//   import { feedbackExamplesBlock } from './feedback.mjs'  → bloque few-shot para los writers (cover.mjs, composer.mjs)
//   node app/auto/feedback.mjs --pares                      → lista los pares
//   node app/auto/feedback.mjs --repaso                     → semanal: Claude busca patrones en TODOS los pares y propone
//                                                             perfil/feedback-editorial.propuesta.md (Ignacio revisa y mueve)
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { db, REPO_ROOT, CANDIDATE } from '../db.js';
import { callText } from './llm.mjs';
import { scrub } from './context.mjs';

const P = (...x) => join(REPO_ROOT, ...x);
const FEEDBACK_MD = P('perfil', 'feedback-editorial.md');
const PROPUESTA_MD = P('perfil', 'feedback-editorial.propuesta.md');
const STATE = P('app', 'data', 'feedback', 'last-repaso.json');

export function loadPairs() {
  return db.prepare(`SELECT a.id, p.empresa, p.rol, p.idioma, a.pregunta, a.v_prev AS malo, a.v_final AS bueno, a.updated_at
    FROM answers a JOIN postings p ON p.id=a.posting_id
    WHERE a.v_prev IS NOT NULL AND a.v_final IS NOT NULL AND trim(a.v_final)<>'' AND a.v_prev<>a.v_final
      AND (a.field_type IS NULL OR a.field_type<>'file')
    ORDER BY a.updated_at DESC`).all();
}

// Puro (testeable): pares → bloque de prompt. Excluye la empresa actual (que no se filtren hechos de otra carta).
export function pairsBlock(pairs, { empresa = '', k = 4, maxChars = 7000 } = {}) {
  const sel = [];
  let used = 0;
  for (const r of pairs) {
    if (empresa && r.empresa.toLowerCase() === empresa.toLowerCase()) continue;
    const item = `[${r.empresa} · ${r.pregunta}]\nDRAFT I REJECTED:\n${scrub(r.malo)}\nMY VERSION:\n${scrub(r.bueno)}`;
    if (sel.length >= k || used + item.length > maxChars) break;
    sel.push(item); used += item.length;
  }
  if (!sel.length) return '';
  return 'MY CORRECTIONS TO PREVIOUS DRAFTS (each pair: a draft I rejected and what I wrote instead; learn the difference in judgment, length and register. Facts in them belong to OTHER applications and are NOT reusable here. Do not copy sentences.)\n\n' + sel.join('\n\n---\n\n');
}

export const feedbackExamplesBlock = (opts) => pairsBlock(loadPairs(), opts);

// Repaso semanal: patrones entre pares → propuesta de edición del feedback. No toca feedback-editorial.md: escribe la propuesta.
export async function repaso({ force = false } = {}) {
  const pairs = loadPairs();
  const last = existsSync(STATE) ? JSON.parse(readFileSync(STATE, 'utf8')) : { max_id: 0 };
  const nuevos = pairs.filter((r) => r.id > last.max_id).length;
  if (!nuevos && !force) return { ok: true, skipped: true, msg: 'sin pares nuevos desde el último repaso' };
  const feedback = readFileSync(FEEDBACK_MD, 'utf8');
  const system = `You are the editor of a job candidate's writing guidelines. The candidate (${CANDIDATE}) reviews cover letters and application answers drafted by a model; when he rewrites one, the pair (draft → his version) is a correction: the draft was unsatisfactory. Often he removes material the model added that he did not want.
Your job: read ALL pairs, find recurring patterns in what he removes, adds, shortens or rephrases, and compare them with the CURRENT GUIDELINES. Then output the full proposed new version of the guidelines file (Markdown, same structure), with:
- new rules for patterns the current guidelines do not cover (cite the pattern plainly; one line each);
- sharpened wording where an existing rule is being violated anyway;
- nothing removed unless the pairs contradict it (say so in the summary);
- a dated section "## Weekly review (${new Date().toISOString().slice(0, 10)}, from N pairs)" containing ONLY the new/changed rules.
Rules are about judgment, selection, length and register. Never add rules about specific facts. Keep the file concise.
Before the file, write a short summary in Spanish (5-10 bullets): patterns found, with one example quote per pattern. Separate summary and file with a line containing only "=====FILE=====".`;
  const user = `CURRENT GUIDELINES\n\n${feedback}\n\n=====\n\nPAIRS (${pairs.length})\n\n` + pairs.map((r) => `### ${r.empresa} · ${r.pregunta} (${r.updated_at})\nDRAFT:\n${r.malo}\n\nHIS VERSION:\n${r.bueno}`).join('\n\n');
  const r = await callText('repaso', { system, user });
  if (!r.ok) return { ok: false, err: r.err };
  const [resumen, file] = r.texto.split(/\n=====FILE=====\n/);
  mkdirSync(P('app', 'data', 'feedback'), { recursive: true });
  const fecha = new Date().toISOString().slice(0, 10);
  const report = P('app', 'data', 'feedback', `repaso-${fecha}.md`);
  writeFileSync(report, `# Repaso de pares — ${fecha} (${pairs.length} pares, ${nuevos} nuevos)\n\n${resumen.trim()}\n`);
  if (file?.trim()) writeFileSync(PROPUESTA_MD, file.trim() + '\n');
  writeFileSync(STATE, JSON.stringify({ max_id: Math.max(0, ...pairs.map((p) => p.id)), fecha }));
  return { ok: true, pares: pairs.length, nuevos, report, propuesta: file?.trim() ? PROPUESTA_MD : null, resumen: resumen.trim(), model: r.model, cost: r.cost };
}

if (process.argv[1] && process.argv[1].endsWith('feedback.mjs')) {
  const a = process.argv.slice(2);
  if (a.includes('--pares')) { for (const r of loadPairs()) console.log(`#${r.id} ${r.empresa} · ${r.pregunta} · ${r.malo.length}→${r.bueno.length} chars · ${r.updated_at}`); }
  else if (a.includes('--repaso')) {
    const r = await repaso({ force: a.includes('--force') });
    if (r.ok && !r.skipped) {
      try { const { send } = await import('./tg.mjs'); await send(`Repaso semanal de correcciones (${r.pares} pares, ${r.nuevos} nuevos):\n\n${r.resumen.slice(0, 3000)}\n\nPropuesta: perfil/feedback-editorial.propuesta.md → revisá y reemplazá feedback-editorial.md si va.`); } catch (e) { console.error('telegram:', e.message); }
    }
    console.log(JSON.stringify({ resumen: r }));
  } else console.log('uso: node app/auto/feedback.mjs --pares | --repaso [--force]');
}
