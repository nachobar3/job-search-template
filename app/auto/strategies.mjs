// strategies.mjs — registro de estrategias por intención (spec §6/§8) + carga versionada de los módulos de prompt
// (app/auto/prompts/*.md; versión = sha1 del contenido, así cualquier edición queda trazada sin bumps manuales).
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { REPO_ROOT, personalize } from '../db.js';

const DIR = join(REPO_ROOT, 'app', 'auto', 'prompts');
const cache = new Map();
export function loadModule(name) {
  if (!cache.has(name)) {
    const text = personalize(name === 'evaluator_e1' ? `${readFileSync(join(DIR, 'evaluator.md'), 'utf8').trim()}\n\n${readFileSync(join(DIR, 'evaluator_e1.md'), 'utf8').trim()}` : readFileSync(join(DIR, `${name}.md`), 'utf8').trim());
    cache.set(name, { name, text, version: createHash('sha1').update(text).digest('hex').slice(0, 8) });
  }
  return cache.get(name);
}

// rúbricas: dimensiones con peso (suma 100); escala 0–4 (apéndice A.3); score = Σ peso·rating/4; pass ≥ limits.pass_score y ninguna dimensión < limits.min_dimension
const R = (o) => o;
export const STRATEGIES = {
  cover_letter:       { module: 'strategies/cover_letter', prose: true, style_sample: true, jd: 'full',  cv: true,  brief: true,  rubric: R({ relevance: 30, evidence: 25, coherence: 20, seniority: 15, voice: 10 }) },
  motivation_company: { module: 'strategies/motivation',   prose: true, jd: 'full',  cv: false, brief: true,  rubric: R({ authenticity: 30, specificity: 25, relevance: 25, voice: 20 }) },
  motivation_role:    { module: 'strategies/motivation',   prose: true, jd: 'full',  cv: false, brief: false, rubric: R({ authenticity: 30, specificity: 25, relevance: 25, voice: 20 }) },
  fit:                { module: 'strategies/fit',          prose: true, jd: 'full',  cv: true,  brief: false, rubric: R({ core_capabilities: 35, evidence_quality: 30, seniority: 20, voice: 15 }) },
  experience:         { module: 'strategies/experience',   prose: true, jd: 'short', cv: false, brief: false, rubric: R({ scope_accuracy: 35, concreteness: 30, actions_outcomes: 20, voice: 15 }) },
  behavioral:         { module: 'strategies/behavioral',   prose: true, jd: 'short', cv: false, brief: false, rubric: R({ real_story: 35, responsibility: 25, response_to_situation: 25, voice: 15 }) },
  judgment:           { module: 'strategies/judgment',     prose: true, jd: 'short', cv: false, brief: true,  rubric: R({ reasoning_clarity: 30, relevance: 25, tradeoffs: 20, hypothetical_distinction: 10, voice: 15 }) },
  identity:           { module: 'strategies/identity',     prose: true, jd: 'short', cv: true,  brief: false, rubric: R({ positioning: 35, concision: 25, temporal_calibration: 25, voice: 15 }) },
  current_tools:      { module: 'strategies/current_tools', prose: true, jd: 'short', cv: false, brief: false, rubric: R({ currency: 40, concreteness: 40, voice: 20 }) },
  teamwork:           { module: 'strategies/teamwork',     prose: true, jd: 'short', cv: false, brief: false, rubric: R({ human_experience: 40, concreteness: 40, voice: 20 }) },
  factual:            { module: 'strategies/factual',      prose: false, resolver: 'code', jd: 'none', cv: false, brief: false, rubric: null },
  administrative:     { module: 'strategies/factual',      prose: false, resolver: 'code', jd: 'none', cv: false, brief: false, rubric: null },
  unsupported_or_sensitive: { module: 'strategies/factual', prose: false, resolver: 'human', jd: 'none', cv: false, brief: false, rubric: null },
  // R1: respuesta informativa descriptiva (listar/describir hechos): writer sin voz ni evaluador editorial
  fact_description:   { module: 'strategies/fact_description', prose: false, resolver: 'llm', jd: 'short', cv: false, brief: false, rubric: null, informative: true },
};
export const INTENTS = Object.keys(STRATEGIES).filter((k) => k !== 'fact_description');
// flags del experimento (independientes): WF_ROUTING=r1 → response_mode + procesamiento informativo; WF_EVALUATOR=e1 → ajustes A/B/C
// defaults desde 2026-11-24 (decisión de Ignacio tras los experimentos): R1 + E1. Rollback: WF_ROUTING=r0, WF_EVALUATOR=e0.
export const routingMode = () => (process.env.WF_ROUTING === 'r0' ? 'r0' : 'r1');
export const evaluatorModule = () => (process.env.WF_EVALUATOR === 'e0' ? 'evaluator' : 'evaluator_e1');
export const MODES = ['direct_fact', 'fact_description', 'narrative', 'subjective'];
export const FORMATS = ['number', 'boolean', 'option', 'short_text', 'list', 'prose'];
// estrategia efectiva: en r1 el response_mode manda sobre la intención para lo informativo
export function strategyFor(fp) {
  if (fp.intent === 'unsupported_or_sensitive') return STRATEGIES.unsupported_or_sensitive;
  if (routingMode() === 'r1') { if (fp.response_mode === 'direct_fact') return STRATEGIES.factual; if (fp.response_mode === 'fact_description') return STRATEGIES.fact_description; }
  return STRATEGIES[fp.intent] || STRATEGIES.fit;
}
export const normalizeIntent = (i) => (STRATEGIES[i] ? i : /motiv|why.*compan/i.test(i || '') ? 'motivation_company' : /cover/i.test(i || '') ? 'cover_letter' : /fact|admin|year/i.test(i || '') ? 'factual' : null);

export function modulesFor(intent) {
  const s = STRATEGIES[intent] || STRATEGIES.fit;
  const mods = [loadModule('base'), loadModule('factual_integrity'), loadModule(s.module)];
  if (s.prose) mods.push(loadModule('voice'));
  return mods;
}
export function moduleVersions() {
  const out = {};
  for (const n of ['base', 'factual_integrity', 'voice', 'planner', 'evaluator', 'evaluator_e1', 'global', ...new Set(Object.values(STRATEGIES).map((s) => s.module))]) out[n] = loadModule(n).version;
  return out;
}
// score 0–100 desde ratings 0–4; devuelve también las dimensiones bajo el mínimo
export function scoreRubric(rubric, scores = {}, minDim = 3) {
  if (!rubric) return { score: null, low: [] };
  let total = 0, weight = 0; const low = [];
  for (const [dim, w] of Object.entries(rubric)) {
    const r = Number(scores[dim]); if (Number.isNaN(r)) continue;
    total += w * Math.max(0, Math.min(4, r)) / 4; weight += w;
    if (r < minDim) low.push(dim);
  }
  return { score: weight ? Math.round((total / weight) * 100) : null, low, missing: Object.keys(rubric).filter((d) => Number.isNaN(Number(scores[d]))) };
}
