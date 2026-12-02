// cover.mjs — flujo LIBRE de cover letters (diseño: COVER-EXP.md). Un prompt mínimo, contexto en prosa, sin planner,
// sin evaluador, sin reparaciones. El modelo decide qué contar y cómo. Independiente de workflow/composer/strategies.
//   node app/auto/cover.mjs --experiment --postings 59,60,66   → app/data/exp-cover/<slug>-{A,B,C}.json + D (histórico) + review.md
//   import { writeCover } from './cover.mjs'                    → { texto, model, params, usage, ms, cost, system, user }
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { db, REPO_ROOT, personalize } from '../db.js';
import { callText, callJson } from './llm.mjs';
import { scrub, OVERRIDES } from './context.mjs';
import { feedbackExamplesBlock } from './feedback.mjs';

const P = (...x) => join(REPO_ROOT, ...x);
const read = (p) => (existsSync(p) ? readFileSync(p, 'utf8') : '');
const stripFront = (t) => t.replace(/^---[\s\S]*?\n---\n/, '');

// Cinco categorías de contexto (COVER-EXP.md §2.1). Las preferencias privadas (memoria-agente/preferencias-busqueda-privadas.md) NUNCA entran.
export function loadCoverContext(level = 'reduced') {
  const bio = read(P('perfil', 'bio-profesional-en.md'));
  const cut = bio.search(/^## Facts to protect/m);
  const background = [scrub(cut >= 0 ? bio.slice(0, cut) : bio)];
  if (level === 'full') {
    background.push('DETAIL VERIFIED AGAINST CODE REPOSITORIES:\n' + scrub(stripFront(read(P('memoria-agente', 'experiencia-verificada.md')))));
    background.push("CANDIDATE'S OWN CORRECTIONS AND ANSWERS (highest authority):\n" + scrub(read(P('memoria-agente', 'anecdotas.md'))));
  }
  const perspectives = read(P('perfil', 'professional-perspectives.md')).split(/^## /m).slice(1).filter((s) => !/^\[draft\]/i.test(s.trim())).map((s) => '## ' + s).join('\n');
  const interests = scrub(perspectives) + '\n\n' + scrub(stripFront(read(P('memoria-agente', 'intereses-motivaciones.md'))));
  const constraints = [cut >= 0 ? scrub(bio.slice(cut)) : '', read(P('app', 'auto', 'prompts', 'factual_integrity.md')).trim(),
    (OVERRIDES.disputed_claims || []).length ? 'Blocked claims (never state, in any form):\n' + OVERRIDES.disputed_claims.map((d) => '- ' + d.scope).join('\n') : ''].filter(Boolean).join('\n\n');
  const feedback = scrub(read(P('perfil', 'feedback-editorial.md')));
  return { level, background: background.join('\n\n'), interests, constraints, feedback };
}

// WF_COVER_MODE: 'free' (default desde 2026-11-25 = variante A del experimento) | 'legacy' (planner → composer → writer → evaluador)
export const coverMode = () => (process.env.WF_COVER_MODE === 'legacy' ? 'legacy' : 'free');

export function composeCover({ posting, ctx, declaredInterest = '', maxChars = null, change = null }) {
  const lang = /^es/i.test(posting.idioma || '') ? 'Spanish' : 'English';
  const system = read(P('app', 'auto', 'prompts', 'cover_free.md')).trim().replace('in English', `in ${lang}`);
  const blocks = [
    `JOB DESCRIPTION — ${posting.empresa} · ${posting.rol}\n\n${(posting.jd_text || '').trim()}`,
    `PROFESSIONAL BACKGROUND\n\n${ctx.background}`,
    `INTERESTS\n\n${declaredInterest ? `Specific interest I expressed for THIS role (my words):\n${declaredInterest}\n\n` : ''}${ctx.interests}`,
    `FACTUAL CONSTRAINTS\n\n${ctx.constraints}`,
    `FEEDBACK ON PREVIOUS COVER LETTERS\n\n${ctx.feedback}`,
  ];
  const ex = feedbackExamplesBlock({ empresa: posting.empresa }); if (ex) blocks.push(ex); // pares de corrección de Ignacio (feedback.mjs)
  if (maxChars) blocks.push(`MAX LENGTH: ${maxChars} characters (form limit).`);
  if (change?.instruction) blocks.push(`CHANGE I ASKED FOR ON THE PREVIOUS VERSION (apply it; keep what I did not mention)\n\n${change.instruction}${change.previous ? `\n\nPrevious version:\n${change.previous}` : ''}`);
  return { system, user: blocks.join('\n\n=====\n\n'), prompt_version: createHash('sha1').update(system).digest('hex').slice(0, 8) };
}

// Variantes del experimento (COVER-EXP.md §3). A/B mismo modelo y parámetros; C = Claude Opus bare.
export const VARIANTS = {
  A: { level: 'full', cfg: null },
  B: { level: 'reduced', cfg: null },
  C: { level: 'reduced', cfg: { backend: 'claude', model: 'opus', timeout_ms: 300000 } },
};

export async function writeCover({ posting, variant = 'A', declaredInterest = '', maxChars = null, change = null }) {
  const v = VARIANTS[variant] || VARIANTS.A;
  const { system, user, prompt_version } = composeCover({ posting, ctx: loadCoverContext(v.level), declaredInterest, maxChars, change });
  const r = await callText('writer', { system, user }, v.cfg);
  return { variant, context_level: v.level, system, user, prompt_version, texto: r.texto, ok: r.ok, err: r.err, model: r.model, backend: r.backend, params: r.params, usage: r.usage, ms: r.ms, cost_usd: r.cost, input_chars: system.length + user.length };
}

// Checker factual (COVER-EXP.md §2.5): solo veracidad/atribución/métricas/alcance; nunca estilo; nunca reescribe. Registra, no repara.
export async function checkCover({ texto, posting, llm = callJson }) {
  const ctx = loadCoverContext('full');
  const system = personalize(read(P('app', 'auto', 'prompts', 'factual_checker.md')).trim());
  const user = ['COVER LETTER TO CHECK\n\n' + texto, `JOB (for context only) — ${posting.empresa} · ${posting.rol}`, 'VERIFIED PROFESSIONAL BACKGROUND\n\n' + ctx.background, 'FACTUAL CONSTRAINTS\n\n' + ctx.constraints].join('\n\n=====\n\n');
  const r = await llm('factual_checker', { system, user });
  const issues = Array.isArray(r.json?.issues) ? r.json.issues.filter((i) => i && (i.span || i.explanation)) : [];
  return { ok: r.ok, issues, model: r.model, ms: r.ms, usage: r.usage, cost: r.cost, err: r.err, raw: r.ok ? undefined : (r.raw || '').slice(0, 2000) };
}

const declaredFor = (slug) => { try { return String(JSON.parse(read(P('pipeline', 'respuestas', `${slug}.json`))).interes_declarado || ''); } catch { return ''; } };

async function experiment(ids, variants = Object.keys(VARIANTS), force = false) {
  const dir = P('app', 'data', 'exp-cover'); mkdirSync(dir, { recursive: true });
  const postings = ids.map((id) => db.prepare('SELECT id, slug, empresa, rol, idioma, jd_text FROM postings WHERE id=?').get(id)).filter(Boolean);
  const letters = [];
  await Promise.all(postings.flatMap((p) => Object.keys(VARIANTS).map(async (variant) => {
    const file = join(dir, `${p.slug}-${variant}.json`);
    if (!variants.includes(variant) || (!force && existsSync(file))) { const prev = existsSync(file) ? JSON.parse(read(file)) : null; if (prev?.ok) letters.push({ posting: p, variant, texto: prev.texto }); return; } // reusa lo ya generado
    const t = Date.now();
    const r = await writeCover({ posting: p, variant, declaredInterest: declaredFor(p.slug) });
    writeFileSync(file, JSON.stringify({ posting: { id: p.id, empresa: p.empresa, rol: p.rol }, ...r }, null, 1));
    console.log(`${p.id} ${variant} ${r.ok ? 'ok' : 'ERROR ' + r.err} · ${r.model} · ${Date.now() - t} ms · ${r.usage ? JSON.stringify(r.usage).slice(0, 120) : ''}`);
    if (r.ok) letters.push({ posting: p, variant, texto: r.texto });
  })));
  for (const p of postings) { // D = histórico del pipeline (no se re-ejecuta)
    const d = db.prepare(`SELECT v_final FROM answers WHERE posting_id=? AND tipo='desarrollo' AND (pregunta LIKE '%over%etter%' OR pregunta LIKE '%carta%') AND v_final<>'' ORDER BY updated_at DESC LIMIT 1`).get(p.id);
    if (d) letters.push({ posting: p, variant: 'D', texto: d.v_final });
    const ref = read(join(dir, `reference-${p.slug}.md`)).trim(); // carta externa (ChatGPT UI) si Ignacio la dejó
    if (ref) letters.push({ posting: p, variant: 'REF', texto: ref });
  }
  // review ciego: por puesto, orden aleatorio, sin variante ni modelo; la clave va aparte
  let n = 0; const key = {}; const md = ['# Review ciego de cover letters · ' + new Date().toISOString().slice(0, 10), '', 'Por carta: ¿la enviaría? · ¿me representa? · ¿elige los mejores argumentos? · ¿natural? Anotá al lado de cada etiqueta.', ''];
  for (const p of postings) {
    md.push(`\n## ${p.empresa} · ${p.rol}`, '', `JD (resumen): ${(p.jd_text || '').replace(/\s+/g, ' ').slice(0, 600)}…`, '');
    const mine = letters.filter((l) => l.posting.id === p.id).sort(() => Math.random() - 0.5);
    for (const l of mine) { const tag = `L${String(++n).padStart(2, '0')}`; key[tag] = { posting_id: p.id, variant: l.variant }; md.push(`### ${tag}`, '', l.texto.trim(), ''); }
  }
  writeFileSync(join(dir, 'review.md'), md.join('\n'));
  writeFileSync(join(dir, 'key.json'), JSON.stringify(key, null, 1));
  console.log(`\n${letters.length} cartas → ${join(dir, 'review.md')} (clave en key.json)`);
}

if (process.argv[1] && process.argv[1].endsWith('cover.mjs')) {
  const a = process.argv.slice(2);
  const ids = (a[a.indexOf('--postings') + 1] || '').split(',').map(Number).filter(Boolean);
  if (a.includes('--dry')) { const p = db.prepare('SELECT * FROM postings WHERE id=?').get(ids[0]); const c = composeCover({ posting: p, ctx: loadCoverContext(a.includes('--full') ? 'full' : 'reduced'), declaredInterest: declaredFor(p.slug) }); console.log(c.system, '\n\n#####\n\n', c.user); }
  else if (a.includes('--experiment') && ids.length) experiment(ids, a.includes('--variants') ? a[a.indexOf('--variants') + 1].split(',') : undefined, a.includes('--force'));
  else console.log('uso: node app/auto/cover.mjs --experiment --postings 59,60 [--variants C] [--force] | --dry --postings 59 [--full]');
}
