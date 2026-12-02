// research.mjs — Claude (headless, con WebSearch/WebFetch) investiga la empresa ANTES de escribir, siguiendo
// app/auto/research-prompt.md. Guarda el brief (prosa, ≤500 palabras, con fuentes) en
// pipeline/respuestas/<slug>.json → company_brief.brief (de ahí regen-tracker genera pipeline/empresas/<slug>.html)
// y en la DB. Va al pack de GPT como contexto OPCIONAL. Solo corre si hay preguntas de desarrollo.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT, setCompanyBrief } from '../db.js';
import { runClaude } from './pack.mjs';

const PROMPT_FILE = join(REPO_ROOT, 'app', 'auto', 'research-prompt.md');

export async function researchCompany(posting, jd) {
  const file = join(REPO_ROOT, 'pipeline', 'respuestas', `${posting.slug}.json`);
  let existing = null;
  if (existsSync(file)) { try { existing = JSON.parse(readFileSync(file, 'utf8')); } catch {} }
  if (existing?.company_brief?.brief || existing?.company_brief?.about_us?.length) return { ok: true, cached: true, brief: existing.company_brief };
  if (!existing) { existing = { empresa: posting.empresa, rol: posting.rol, url: posting.url, fecha_deteccion: new Date().toISOString().slice(0, 10), respuestas: [] }; writeFileSync(file, JSON.stringify(existing, null, 1)); }
  const instrucciones = readFileSync(PROMPT_FILE, 'utf8').split('---').slice(1).join('---').trim();
  const prompt = `Company: ${posting.empresa}. Role being applied for: "${posting.rol}" (${posting.url}).
Job description, for context only: <<<${jd.slice(0, 4000)}>>>

${instrucciones}

Use WebSearch and WebFetch (official site, blog, newsroom, leadership interviews/posts, X). Write the brief in English.
Save it by editing the JSON file ${file}: set the field "company_brief" to {"brief": "<the brief, plain text, max 500 words>", "fuentes": ["url (date)", ...], "fecha": "${new Date().toISOString().slice(0, 10)}"}. Keep every other field of that file as is. Do not touch any other file. Reply only: RESEARCH_OK`;
  const r = await runClaude(prompt, { maxTurns: 30, timeoutMs: 8 * 60 * 1000 });
  try {
    const j = JSON.parse(readFileSync(file, 'utf8'));
    if (j.company_brief?.brief) { setCompanyBrief(posting.id, j.company_brief); return { ok: true, brief: j.company_brief, cost: r.cost }; }
  } catch {}
  return { ok: false, err: r.err || 'brief no escrito' };
}
