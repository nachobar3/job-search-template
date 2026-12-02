// server.js — API + estáticos, sobre node:http (sin deps). Backend de la app de revisión.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { readFileSync, readdirSync, openSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join, extname } from 'node:path';
import {
  REPO_ROOT, listPostings, getPosting, updateAnswerFinal, setAnswerApproved,
  resolveFlag, setFlagNota, deleteFlag, archivePrevAndSetFinal,
  setState, addEvent, readyToSubmit, db,
} from './db.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PUBLIC = join(__dirname, 'public');
const PORT = process.env.PORT || 5173;
const profile = JSON.parse(await readFile(join(__dirname, 'config', 'profile.json'), 'utf8'));

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json' };
const json = (res, code, obj) => {
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(obj));
};
const body = (req) => new Promise((resolve) => {
  let d = ''; req.on('data', (c) => (d += c)); req.on('end', () => { try { resolve(d ? JSON.parse(d) : {}); } catch { resolve({}); } });
});

// campos exactos que se enviarían (para la pantalla de preview/confirmación)
function buildPreview(id) {
  const p = getPosting(id);
  if (!p) return null;
  const cvKey = (p.cv || 'EN').toUpperCase();
  return {
    posting: { empresa: p.empresa, rol: p.rol, url: p.url, ats: p.ats },
    campos_fijos: {
      'Nombre': `${profile.nombre} ${profile.apellido}`,
      'Email': profile.email,
      'Teléfono': profile.telefono,
      'Ciudad': profile.ciudad,
      'País': profile.pais,
      'LinkedIn': profile.linkedin,
      'Portfolio': profile.portfolio,
      'CV': profile.cv[cvKey] || profile.cv.EN,
      'Salario': p.salario_pedido || '(definir)',
    },
    respuestas: p.answers.map((a) => ({ pregunta: a.pregunta, aprobado: !!a.aprobado, texto: a.v_final })),
    listo: readyToSubmit(id),
  };
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  const path = url.pathname;
  const m = (re) => path.match(re);

  try {
    // ---------- API ----------
    if (path === '/api/postings' && req.method === 'GET') return json(res, 200, listPostings());
    if (path === '/api/templates' && req.method === 'GET') return json(res, 200, readTemplates());
    if (path === '/api/tools/grammar' && req.method === 'POST') {
      const b = await body(req); const r = await runClaudeText(b.text || '', { systemText: GRAMMAR_SYS });
      return json(res, r.ok ? 200 : 500, r);
    }
    if (path === '/api/tools/translate' && req.method === 'POST') {
      const b = await body(req); const r = await runClaudeText(b.text || '', { systemText: translateSys(b.to || 'inglés') });
      return json(res, r.ok ? 200 : 500, r);
    }

    let g;
    if ((g = m(/^\/api\/postings\/(\d+)$/)) && req.method === 'GET') {
      const p = getPosting(+g[1]); return p ? json(res, 200, p) : json(res, 404, { error: 'no existe' });
    }
    if ((g = m(/^\/api\/postings\/(\d+)\/preview$/)) && req.method === 'GET') {
      const pv = buildPreview(+g[1]); return pv ? json(res, 200, pv) : json(res, 404, { error: 'no existe' });
    }
    if ((g = m(/^\/api\/answers\/(\d+)$/)) && req.method === 'PUT') {
      const b = await body(req); updateAnswerFinal(+g[1], b.v_final ?? '');
      addEvent(null, 'edit', { answer: +g[1] }); return json(res, 200, { ok: true });
    }
    // fija un texto (p.ej. la traducción) como v_final y archiva el anterior en v_prev (recuperable)
    if ((g = m(/^\/api\/answers\/(\d+)\/final$/)) && req.method === 'POST') {
      const b = await body(req); archivePrevAndSetFinal(+g[1], b.text ?? '');
      addEvent(null, 'edit', { answer: +g[1], commit: true }); return json(res, 200, { ok: true });
    }
    if ((g = m(/^\/api\/answers\/(\d+)\/approve$/)) && req.method === 'POST') {
      const b = await body(req); setAnswerApproved(+g[1], b.approved !== false); return json(res, 200, { ok: true });
    }
    if ((g = m(/^\/api\/flags\/(\d+)\/resolve$/)) && req.method === 'POST') {
      const b = await body(req); resolveFlag(+g[1], b.resolucion ?? ''); return json(res, 200, { ok: true });
    }
    if ((g = m(/^\/api\/flags\/(\d+)\/nota$/)) && req.method === 'POST') {
      const b = await body(req); setFlagNota(+g[1], b.nota ?? ''); return json(res, 200, { ok: true });
    }
    if ((g = m(/^\/api\/flags\/(\d+)$/)) && req.method === 'DELETE') {
      deleteFlag(+g[1]); return json(res, 200, { ok: true });
    }
    if ((g = m(/^\/api\/postings\/(\d+)\/rewrite$/)) && req.method === 'POST') {
      return runRewrite(+g[1], res);
    }
    if ((g = m(/^\/api\/postings\/(\d+)\/deslop$/)) && req.method === 'POST') {
      return runDeslop(+g[1], res);
    }
    if ((g = m(/^\/api\/postings\/(\d+)\/run$/)) && req.method === 'POST') {
      const b = await body(req); return runFill(+g[1], b.mode || 'dry', res);
    }
    if ((g = m(/^\/api\/postings\/(\d+)\/sent$/)) && req.method === 'POST') {
      return markSent(+g[1], res);
    }

    // ---------- pipeline (HTML de estados, read-only) ----------
    if ((g = m(/^\/pipeline(?:\/([\w.\-]+\.html))?$/)) && req.method === 'GET') {
      const pdir = join(REPO_ROOT, 'pipeline');
      const pfull = join(pdir, g[1] || 'estado.html');
      if (!pfull.startsWith(pdir)) return json(res, 403, { error: 'forbidden' });
      const pbuf = await readFile(pfull).catch(() => null);
      if (!pbuf) return json(res, 404, { error: 'not found' });
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      return res.end(pbuf);
    }

    // ---------- estáticos ----------
    let file = path === '/' ? '/index.html' : path;
    const full = join(PUBLIC, file);
    if (!full.startsWith(PUBLIC)) return json(res, 403, { error: 'forbidden' });
    const buf = await readFile(full).catch(() => null);
    if (!buf) return json(res, 404, { error: 'not found' });
    res.writeHead(200, { 'content-type': MIME[extname(full)] || 'application/octet-stream' });
    res.end(buf);
  } catch (e) {
    json(res, 500, { error: String(e && e.message || e) });
  }
});

// re-corre el detector GPT sobre el v_final actual de cada respuesta (tras editar)
function runDeslop(id, res) {
  const p = getPosting(id);
  if (!p) return json(res, 404, { error: 'no existe' });
  const results = [];
  let pending = p.answers.length;
  if (!pending) return json(res, 200, { results });
  for (const a of p.answers) {
    const py = spawn('python3', [join(REPO_ROOT, 'tools', 'deslop_gpt.py'),
      '--question', a.pregunta || '', '--company', p.empresa || ''], { cwd: REPO_ROOT });
    let out = '', err = '';
    py.stdout.on('data', (d) => (out += d));
    py.stderr.on('data', (d) => (err += d));
    py.stdin.end(a.v_final || '');
    py.on('close', (code) => {
      let diag = null;
      try { diag = JSON.parse(out); } catch { /* deja err */ }
      if (diag) db.prepare('UPDATE answers SET diag_gpt=?, updated_at=? WHERE id=?')
        .run(JSON.stringify(diag), new Date().toISOString(), a.id);
      results.push({ answer: a.id, ok: code === 0 && !!diag, error: diag ? null : (err.trim() || 'sin JSON') });
      if (--pending === 0) { addEvent(id, 'deslop_rerun', { n: results.length }); json(res, 200, { results }); }
    });
  }
}

// "Actualizar cover letter": corre Claude headless (suscripción de Ignacio) sobre cada
// respuesta que tenga decisiones, aplica los flags + notas, y guarda la versión nueva
// (archivando la anterior en v_prev). NO envía nada; solo reescribe el v_final.
const REWRITE_SYS = join(__dirname, 'worker', 'rewrite-system.md');

function buildRewritePrompt(answer) {
  const decisiones = (answer.flags || []).map((f, i) => {
    const parts = [`Decisión ${i + 1}:`];
    if (f.claim) parts.push(`  Fragmento en discusión: "${f.claim}"`);
    if (f.resolucion) parts.push(`  Resolución de Ignacio: ${f.resolucion}`);
    if (f.nota) parts.push(`  Nota (instrucción explícita de Ignacio, prioridad máxima): ${f.nota}`);
    if (!f.resolucion && !f.nota) parts.push('  (sin resolver — dejá el fragmento como está)');
    return parts.join('\n');
  }).join('\n\n');
  return `Reescribí la siguiente respuesta aplicando las decisiones. Devolvé SOLO el texto final, mismo idioma.

=== TEXTO ACTUAL ===
${answer.v_final || ''}

=== DECISIONES ===
${decisiones || '(ninguna)'}
`;
}

// extrae el texto entre ===BEGIN=== y ===END===; si no hay marcadores, cae al output crudo
function extractFinal(out) {
  const m = out.match(/===BEGIN===\s*([\s\S]*?)\s*===END===/);
  return (m ? m[1] : out).trim();
}

// helper genérico: corre Claude headless (suscripción de Ignacio) con un system prompt
// (archivo o texto inline) y devuelve el texto entre marcadores.
function runClaudeText(prompt, { systemFile, systemText, model = 'sonnet' } = {}) {
  return new Promise((resolve) => {
    const args = ['-p', prompt || '', '--model', model];
    if (systemFile) args.push('--append-system-prompt-file', systemFile);
    else if (systemText) args.push('--append-system-prompt', systemText);
    const child = spawn('claude', args, { cwd: REPO_ROOT });
    let out = '', err = '';
    const to = setTimeout(() => { try { child.kill('SIGKILL'); } catch {} }, 150000);
    child.stdin.end(); // no mandamos stdin: evita el warning y el delay de 3s
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.on('close', (code) => {
      clearTimeout(to);
      const text = extractFinal(out);
      if (code === 0 && text) resolve({ ok: true, text });
      else resolve({ ok: false, error: (err.trim() || `exit ${code} sin texto`).slice(0, 300) });
    });
    child.on('error', (e) => { clearTimeout(to); resolve({ ok: false, error: String(e.message || e) }); });
  });
}

const claudeRewrite = (answer) => runClaudeText(buildRewritePrompt(answer), { systemFile: REWRITE_SYS });

// corrección de gramática (español) — solo ortografía/gramática/puntuación, mantiene la voz
const GRAMMAR_SYS = `Sos un corrector de español rioplatense. Corregí SOLO ortografía, gramática, puntuación, tildes y typos del texto que te paso. NO reescribas el estilo, NO cambies el contenido, el orden ni el registro; NO agregues ni saques ideas. Mantené la voz seca, directa y las expresiones propias del autor (incluidos anglicismos técnicos como "checkout", "off-ramp", "load-bearing"). Dejá los placeholders entre corchetes [...] tal cual. Devolvé el texto corregido entre ===BEGIN=== y ===END===, sin ningún comentario.`;

// traducción al inglés — natural, seca, sin agregar ni quitar
const translateSys = (to = 'inglés') => `Traducí el texto al ${to}. Traducción natural y profesional, con registro seco y directo (nunca marketinero ni con relleno). NO agregues ni quites contenido, NO expliques nada. Mantené nombres propios, métricas, URLs y términos técnicos. Si hay placeholders entre corchetes [...], traducí el texto de adentro pero dejá los corchetes. Devolvé SOLO la traducción entre ===BEGIN=== y ===END===.`;

function readTemplates() {
  const dir = join(__dirname, 'templates');
  const out = {};
  try {
    for (const f of readdirSync(dir)) {
      if (f.endsWith('.md')) out[f.replace(/\.md$/, '')] = readFileSync(join(dir, f), 'utf8');
    }
  } catch { /* sin dir */ }
  return out;
}

async function runRewrite(id, res) {
  const p = getPosting(id);
  if (!p) return json(res, 404, { error: 'no existe' });
  const targets = p.answers.filter((a) => (a.flags || []).some((f) => f.resolucion || f.nota));
  if (!targets.length) return json(res, 400, { error: 'no hay decisiones (resolución o nota) para aplicar' });
  addEvent(id, 'rewrite_start', { n: targets.length });
  const results = [];
  for (const a of targets) {
    const r = await claudeRewrite(a);
    if (r.ok) { archivePrevAndSetFinal(a.id, r.text); results.push({ answer: a.id, ok: true }); }
    else results.push({ answer: a.id, ok: false, error: r.error });
  }
  addEvent(id, 'rewrite_done', { results });
  return json(res, 200, { results });
}

// "Marcar como enviado": saca la postulación de la app (estado=enviado → se oculta de la cola)
// y la registra en el tracker (pipeline/tracker.csv, que regenera estado.html) vía mark-enviada.py.
// El estado local se marca aunque el tracker falle; se reporta el resultado del tracker aparte.
function markSent(id, res) {
  const p = getPosting(id);
  if (!p) return json(res, 404, { error: 'no existe' });
  setState(id, 'enviado');
  addEvent(id, 'marcado_enviado', { via: 'app' });
  const args = [join(REPO_ROOT, 'pipeline', 'mark-enviada.py'),
    '--link', p.url || '', '--nombre', p.empresa || '', '--rol', p.rol || '',
    '--comp', p.salario_pedido || '', '--canal', p.ats || ''];
  const py = spawn('python3', args, { cwd: REPO_ROOT });
  let out = '', err = '';
  py.stdout.on('data', (d) => (out += d));
  py.stderr.on('data', (d) => (err += d));
  py.on('close', (code) => {
    const detalle = (out.trim() || err.trim()).slice(0, 200);
    addEvent(id, 'tracker_update', { ok: code === 0, detalle });
    json(res, 200, { ok: true, tracker: code === 0, detalle });
  });
  py.on('error', (e) => json(res, 200, { ok: true, tracker: false, detalle: String(e.message || e) }));
}

// dispara el worker Playwright (llenar / híbrido). Corre en background; la UI poll-ea el estado.
function runFill(id, mode, res) {
  const ready = readyToSubmit(id);
  if (mode !== 'dry' && !ready.ok) {
    return json(res, 400, { error: 'no está listo: faltan aprobar respuestas o resolver flags', ready });
  }
  setState(id, 'llenando');
  addEvent(id, 'run_start', { mode });
  // El worker corre detached; sin este log su stdout/stderr (y cualquier error real) se perdía.
  // Queda en app/data/worker-<id>.log para diagnosticar cuando "el llenado falla".
  let stdio = 'ignore';
  try { const fd = openSync(join(__dirname, 'data', `worker-${id}.log`), 'a'); stdio = ['ignore', fd, fd]; } catch { /* si no se puede loguear, seguimos sin log */ }
  const child = spawn('node', [join(__dirname, 'worker', 'fill.js'), String(id), mode], {
    cwd: __dirname, detached: true, stdio,
  });
  child.unref();
  json(res, 202, { started: true, mode });
}

server.listen(PORT, () => {
  console.log(`\n  App de postulaciones → http://localhost:${PORT}\n`);
});
