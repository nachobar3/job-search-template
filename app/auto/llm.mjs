// llm.mjs — único punto de contacto con los LLMs del workflow v2. Un modelo por etapa (app/config/models.json).
//   callJson(stage, { system, user }) → { json, raw, model, backend, usage, ms, ok, err }
// Backends: 'openai' (chat.completions, response_format json_object; mismo contrato que tools/deslop_gpt.py)
//           'claude' (claude -p sin herramientas, suscripción). Nunca lanza: devuelve ok=false para que el
// orquestador decida (revisión humana, nunca aprobación por default). setLlm(fn) inyecta un mock para tests.
import { spawn } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT } from '../db.js';

export const MODELS = JSON.parse(readFileSync(join(REPO_ROOT, 'app', 'config', 'models.json'), 'utf8'));
export const LIMITS = MODELS.limits || {};

function loadDotenv() {
  for (const p of [join(REPO_ROOT, 'tools', '.env'), join(REPO_ROOT, '.env')]) {
    if (!existsSync(p)) continue;
    for (const line of readFileSync(p, 'utf8').split('\n')) {
      const l = line.trim(); if (!l || l.startsWith('#') || !l.includes('=')) continue;
      const [k, ...v] = l.split('='); const val = v.join('=').trim().replace(/^["']|["']$/g, '');
      if (!(k.trim() in process.env)) process.env[k.trim()] = val;
    }
  }
}
loadDotenv();

export function stageConfig(stage) {
  const c = { ...(MODELS[stage] || MODELS.writer) };
  if (stage === 'writer') {
    if (process.env.GPT_WRITER_MODEL) c.model = process.env.GPT_WRITER_MODEL;
    if (process.env.GPT_WRITER_REASONING) c.reasoning = process.env.GPT_WRITER_REASONING;
    if (process.env.GPT_WRITER_VERBOSITY) c.verbosity = process.env.GPT_WRITER_VERBOSITY;
  }
  const env = process.env[`WF_${stage.toUpperCase()}_MODEL`]; // ej. WF_PLANNER_MODEL=sonnet, WF_EVALUATOR_MODEL=openai:gpt-5
  if (env) { const [b, m] = env.includes(':') ? env.split(':') : [c.backend, env]; c.backend = b; c.model = m; }
  return c;
}

export function parseJsonLoose(s) {
  if (s == null) return null;
  if (typeof s === 'object') return s;
  try { return JSON.parse(s); } catch {}
  const a = s.indexOf('{'), b = s.lastIndexOf('}');
  if (a >= 0 && b > a) { try { return JSON.parse(s.slice(a, b + 1)); } catch {} }
  return null;
}

async function openai(cfg, system, user) {
  const key = process.env.OPENAI_API_KEY;
  if (!key) return { ok: false, err: 'falta OPENAI_API_KEY' };
  const body = { model: cfg.model, messages: [{ role: 'system', content: system }, { role: 'user', content: user }] };
  if (!cfg.text) body.response_format = { type: 'json_object' };
  if (cfg.reasoning) body.reasoning_effort = cfg.reasoning;
  if (cfg.verbosity) body.verbosity = cfg.verbosity;
  const ctl = new AbortController(); const to = setTimeout(() => ctl.abort(), cfg.timeout_ms || 240000);
  try {
    const r = await fetch('https://api.openai.com/v1/chat/completions', { method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: JSON.stringify(body), signal: ctl.signal });
    const j = await r.json();
    if (!r.ok) return { ok: false, err: `openai ${r.status}: ${JSON.stringify(j).slice(0, 400)}` };
    const raw = j.choices?.[0]?.message?.content ?? '';
    return { ok: true, raw, usage: j.usage || null };
  } catch (e) { return { ok: false, err: String(e.message || e) }; }
  finally { clearTimeout(to); }
}

function claude(cfg, system, user) {
  return new Promise((resolve) => {
    // WF_CLAUDE_BARE=1: system prompt propio (sin CLAUDE.md, memoria, skills ni ~300 tools MCP del CLI, que sumaban ~45k tokens por llamada)
    const bare = process.env.WF_CLAUDE_BARE !== '0'; // default ON desde 2026-11-24 (medido: mismo veredicto, −46% tokens, −15% latencia); WF_CLAUDE_BARE=0 vuelve al modo anterior
    const args = bare
      ? ['-p', user, '--system-prompt', system, '--tools', '', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}', '--output-format', 'json', '--dangerously-skip-permissions', '--max-turns', '2']
      : ['-p', user, '--append-system-prompt', system, '--output-format', 'json', '--dangerously-skip-permissions', '--max-turns', '3',
      '--disallowedTools', 'Bash', 'Read', 'Edit', 'Write', 'WebFetch', 'WebSearch', 'Glob', 'Grep', 'Agent', 'Task', 'NotebookEdit'];
    if (cfg.model) args.push('--model', cfg.model);
    const child = spawn('claude', args, { cwd: REPO_ROOT, env: { ...process.env, GSTACK_SKILL_ROUTING: 'off' } }); // sin el hook de ruteo de gstack: inyectaba texto al prompt y el modelo lo comentaba en la salida (visto en cover C, 2026-11-25)
    let out = '', err = '';
    const to = setTimeout(() => { try { child.kill('SIGKILL'); } catch {} }, cfg.timeout_ms || 300000);
    child.stdin.end();
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.on('close', (code) => {
      clearTimeout(to);
      const j = parseJsonLoose(out);
      if (code !== 0 || !j || j.is_error) return resolve({ ok: false, err: (err || j?.result || out).slice(0, 500) });
      resolve({ ok: true, raw: typeof j.result === 'string' ? j.result : JSON.stringify(j.result), usage: j.usage || null, cost: j.total_cost_usd ?? 0 });
    });
    child.on('error', (e) => { clearTimeout(to); resolve({ ok: false, err: String(e.message || e) }); });
  });
}

let override = null;
export function setLlm(fn) { override = fn; } // fn(stage, {system,user}) → objeto JSON (o {__error}) — para tests

export async function callJson(stage, { system, user }) {
  const cfg = stageConfig(stage);
  const t0 = Date.now();
  if (override) {
    try { const j = await override(stage, { system, user }); return { ok: !j?.__error, json: j, raw: JSON.stringify(j), model: 'mock', backend: 'mock', usage: null, ms: Date.now() - t0, err: j?.__error }; }
    catch (e) { return { ok: false, json: null, raw: '', model: 'mock', backend: 'mock', usage: null, ms: Date.now() - t0, err: String(e.message || e) }; }
  }
  const r = cfg.backend === 'claude' ? await claude(cfg, system, user) : await openai(cfg, system, user);
  const json = r.ok ? parseJsonLoose(r.raw) : null;
  return { ok: r.ok && !!json, json, raw: r.raw || '', model: cfg.model || `${cfg.backend}-default`, backend: cfg.backend, usage: r.usage || null, cost: r.cost || 0, ms: Date.now() - t0, err: r.err || (r.ok && !json ? 'respuesta sin JSON parseable' : undefined) };
}

// Texto plano (sin JSON): flujo libre de cover letters (cover.mjs). cfg explícito o el de la etapa.
export async function callText(stage, { system, user }, cfgOverride = null) {
  const cfg = { ...stageConfig(stage), ...(cfgOverride || {}), text: true };
  const t0 = Date.now();
  if (override) { const j = await override(stage, { system, user }); const texto = typeof j === 'string' ? j : (j?.texto || ''); return { ok: !!texto && !j?.__error, texto, model: 'mock', backend: 'mock', params: {}, usage: null, cost: 0, ms: Date.now() - t0, err: j?.__error }; }
  const r = cfg.backend === 'claude' ? await claude(cfg, system, user) : await openai(cfg, system, user);
  return { ok: r.ok && !!(r.raw || '').trim(), texto: (r.raw || '').trim(), model: cfg.model || `${cfg.backend}-default`, backend: cfg.backend, params: { reasoning: cfg.reasoning, verbosity: cfg.verbosity }, usage: r.usage || null, cost: r.cost || 0, ms: Date.now() - t0, err: r.err };
}
