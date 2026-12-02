// run.mjs — orquestador del flujo automático de postulación. Determinístico; Claude y GPT solo en pasos de criterio.
//   node app/auto/run.mjs --mocks 3            # toma hasta 3 puestos no aplicados del tracker y arma sus mocks
//   node app/auto/run.mjs --posting <id>       # re-arma un puesto (tras una duda respondida o un "pedir cambio")
//   node app/auto/run.mjs --link <url>         # arma un puesto puntual del tracker
// Imprime al final una línea JSON con el resumen (la lee rutinas/modules/trabajo-apply.mjs).
import { spawnSync, execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync, appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from './csv.mjs';
import { classifyAll } from './classify.mjs';
import { buildPack } from './pack.mjs';
import { reviewAnswers } from './review.mjs';
import { researchCompany } from './research.mjs';
import { planWithClaude } from '../worker/plan.mjs';
import { runApplication } from './workflow.mjs';
import { factsSummary } from './facts.mjs';
import { send } from './tg.mjs';
import {
  db, REPO_ROOT, detectAts, getPosting, setState, addEvent, setFieldMap, setPostingFields, replaceAnswers,
  upsertPostingFromTracker, addPregunta, setPreguntaTg, preguntasPendientes, preguntasDe, findPostingByLinkOrSlug,
} from '../db.js';

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const profile = JSON.parse(readFileSync(join(REPO_ROOT, 'app', 'config', 'profile.json'), 'utf8'));
const LOG = join(REPO_ROOT, 'app', 'data', `auto-${new Date().toISOString().slice(0, 10)}.log`);
mkdirSync(join(REPO_ROOT, 'app', 'data'), { recursive: true });
const log = (...a) => { const l = `${new Date().toISOString()} ${a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ')}`; console.log(l); appendFileSync(LOG, l + '\n'); };
const slugify = (s) => s.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 70);
const WORKFLOW = process.env.APPLY_WORKFLOW || 'v2'; // 'legacy' = pack curado + gpt_answer.py + review.mjs (rollback)
const ACTIVE = new Set(['sin_form', 'cerrado', 'inventariado', 'esperando_input', 'rearmando', 'cv_pendiente', 'mock', 'aprobado', 'llenando', 'lleno_frenado', 'revision_manual', 'verificar_envio', 'enviado', 'rechazado']);

// ---- cola desde tracker.csv ----
const CLOSED_RX = /sin form|enviad|aplicad|aplic[oó]|cerrad|retirad|descart|soltad|conflicto|pausad|declinad|watchlist|no elegible|reemplaz|dudoso|incierto|board vacio|404|ausente/i;
const AGG = /web3\.career|remotejobleads|remoterocketship|linkedin\.com|theladders|matcha\.fm/i;
// Preferencia de Ignacio (2026-11-19): producto antes que ingeniería. 0 = producto, 1 = liderazgo/transformación, 2 = ingeniería/IC
const PRODUCT_RX = /product (manager|lead|owner|director|ops|operations)|head of product|director of product|chief product|\bPM\b|\bTPM\b|technical product|product strategy/i;
const ENG_RX = /engineer\b|engineering manager|developer|architect|\bSRE\b|devops|data scientist|ML\b|backend|full[- ]?stack|forward deployed/i;
const ORDEN = profile.orden_roles || ['producto', 'liderazgo', 'ingenieria']; // preferencia del candidato (profile.json → orden_roles)
const rolCat = (r) => PRODUCT_RX.test(r.rol_o_titulo || '') ? 'producto' : (r.track || '').toLowerCase() === 'liderazgo' ? 'liderazgo' : ENG_RX.test(r.rol_o_titulo || '') ? 'ingenieria' : 'liderazgo';
const rolScore = (r) => { const i = ORDEN.indexOf(rolCat(r)); return i < 0 ? ORDEN.length : i; };
function queue(n) {
  const rows = parse(readFileSync(join(REPO_ROOT, 'pipeline', 'tracker.csv'), 'utf8'));
  const prio = { alta: 0, media: 1, baja: 2 };
  // Ignacio (2026-11-27): empresas con una aplicación ENVIADA en los últimos 30 días van al final de la cola
  const cutoff = Date.now() - 30 * 86400000;
  const recent = new Set(rows.filter((r) => { const m = /ENVIADA (\d{4}-\d{2}-\d{2})/i.exec(r.estado || ''); return m && Date.parse(m[1]) >= cutoff; }).map((r) => cleanName(r.nombre).toLowerCase()));
  const sentRecently = (r) => recent.has(cleanName(r.nombre).toLowerCase()) ? 1 : 0;
  return rows
    .filter((r) => r.tipo !== 'contacto_red' && /^https?:\/\/\S+$/.test((r.link_o_contacto || '').trim()) && !CLOSED_RX.test(r.estado || ''))
    .filter((r) => !db.prepare('SELECT estado FROM postings WHERE tracker_link=? OR url=?').all(r.link_o_contacto, r.link_o_contacto).some((ex) => ACTIVE.has(ex.estado)))
    // agregadores (web3.career, remotejobleads, linkedin…) no tienen form propio: van al final de la cola
    .sort((a, b) => (sentRecently(a) - sentRecently(b)) || (AGG.test(a.link_o_contacto) - AGG.test(b.link_o_contacto)) || (rolScore(a) - rolScore(b)) || (prio[(a.prioridad || '').toLowerCase()] ?? 3) - (prio[(b.prioridad || '').toLowerCase()] ?? 3))
    .slice(0, n);
}
// el prospector a veces mete notas en `nombre` ("Supabase (plataforma Postgres…; ya figura…)"): solo el nombre
const cleanName = (n) => String(n || '').replace(/\s*\((?=[^)]{25,})[^)]*\)/g, '').replace(/\s+-\s+.{20,}$/, '').trim();
function postingFromRow(r) {
  const nombre = cleanName(r.nombre);
  const slug = slugify(`${nombre}-${r.rol_o_titulo}`);
  return upsertPostingFromTracker({ slug, empresa: nombre, rol: r.rol_o_titulo, url: r.link_o_contacto, salario_pedido: '', idioma: 'en' });
}

// ---- pasos ----
function inventory(p) {
  const r = spawnSync(process.execPath, [join(REPO_ROOT, 'app', 'worker', 'inventory.mjs'), p.url, p.ats], { cwd: REPO_ROOT, encoding: 'utf8', timeout: 180000 });
  try { return JSON.parse(r.stdout.trim().split('\n').pop()); } catch { return { vivo: false, motivo: `inventory falló: ${(r.stderr || '').slice(0, 200)}` }; }
}
function py(script, argv, input) {
  const r = spawnSync('python3', [join(REPO_ROOT, script), ...argv], { cwd: REPO_ROOT, encoding: 'utf8', input, timeout: 300000, env: process.env });
  if (r.status !== 0) throw new Error(`${script}: ${(r.stderr || r.stdout).slice(0, 400)}`);
  return r.stdout;
}
function markTracker(link, estado) {
  try { execFileSync('python3', [join(REPO_ROOT, 'pipeline', 'mark-estado.py'), '--link', link, '--estado', estado], { cwd: REPO_ROOT, stdio: 'pipe' }); } catch (e) { log('mark-estado error', String(e.message).slice(0, 200)); }
}
function briefFor(p) {
  const f = join(REPO_ROOT, 'pipeline', 'respuestas', `${p.slug}.json`);
  if (existsSync(f)) { try { const j = JSON.parse(readFileSync(f, 'utf8')); const cb = j.company_brief; if (cb?.brief) return `${cb.brief}\n\nSources: ${(cb.fuentes || []).join('; ')}`; if (cb?.about_us?.length) return JSON.stringify(cb); } catch {} }
  return '';
}
// interés explícito de Ignacio para ESTE puesto (sus palabras): pipeline/respuestas/<slug>.json → interes_declarado
function interesDeclarado(p) {
  const f = join(REPO_ROOT, 'pipeline', 'respuestas', `${p.slug}.json`);
  if (existsSync(f)) { try { return String(JSON.parse(readFileSync(f, 'utf8')).interes_declarado || ''); } catch {} }
  return '';
}
function deslop(texto, label, empresa) {
  try { return JSON.parse(py('tools/deslop_gpt.py', ['--question', label, '--company', empresa], texto)); } catch (e) { log('deslop error', e.message); return null; }
}

async function processOne(id, { cambio = '', reuse = false } = {}) {
  let p = getPosting(id);
  log('>>>', p.empresa, '·', p.rol, p.url);
  // 1) inventario + vigencia (en un re-armado reutilizamos el inventario guardado)
  let inv = reuse && p.field_map?.fields?.length && p.jd_text ? { vivo: true, ...p.field_map, jd_text: p.jd_text } : null;
  if (!inv) {
    inv = inventory(p);
    if (!inv.vivo) {
      setState(id, 'cerrado'); addEvent(id, 'cerrado_auto', { motivo: inv.motivo });
      markTracker(p.tracker_link || p.url, `Cerrado ${new Date().toISOString().slice(0, 10)} (auto: ${inv.motivo})`);
      log('cerrado:', inv.motivo); return { estado: 'cerrado' };
    }
    setFieldMap(id, { fields: inv.fields, captcha: inv.captcha, form_url: inv.form_url, has_file: inv.has_file, screenshot: inv.screenshot || '' });
    setPostingFields(id, { jd_text: inv.jd_text });
    // si el aviso era un agregador y el form real está en otro dominio, fill.js tiene que ir directo ahí
    if (inv.form_url && new URL(inv.form_url).host !== new URL(p.url).host) { setPostingFields(id, { url: inv.form_url, ats: detectAts(inv.form_url) }); p = getPosting(id); log('form real en', inv.form_url); }
    setState(id, 'inventariado');
  }
  // campos sin label ni name (inputs técnicos/ocultos de los ATS): no se llenan ni se preguntan
  const sinLabel = (f) => !f.label && (!f.name || /^[0-9a-f-]{20,}$/i.test(f.name)) && (!f.optionLabel || f.optionLabel === 'on');
  const fields = classifyAll(inv.fields).map((f) => (sinLabel(f) ? { ...f, clase: 'skip' } : f));
  const desarrollo = fields.filter((f) => f.clase === 'desarrollo' || f.clase === 'cover_file').map((f) => ({ field_ref: f.ref, label: f.clase === 'cover_file' ? `Cover letter (${f.label || 'adjunto'})` : (f.label || f.name), max_chars: f.maxlength || (/cover|carta|letter/i.test(f.label || '') || f.clase === 'cover_file' ? 3500 : 1800), field_type: f.type, required: f.required ?? null, options: f.options?.length ? f.options : undefined, clase: f.clase }));
  // ¿es un form de postulación real? (agregadores como remotejobleads/web3.career muestran newsletter/búsqueda)
  const esAplicacion = inv.has_file || desarrollo.length > 0 || fields.some((f) => /name|nombre|apellido|resume|cv\b/i.test(f.label || f.name || ''));
  if (!esAplicacion) {
    setState(id, 'sin_form'); addEvent(id, 'form_no_aplicable', { campos: fields.map((f) => f.label || f.name) });
    markTracker(p.tracker_link || p.url, `Sin form online ${new Date().toISOString().slice(0, 10)} (auto: agregador/sin postulación directa; buscar link real o aplicar a mano)`);
    log('sin form de postulación en', p.url); return { estado: 'sin_form' };
  }
  const qaPrevias = preguntasDe(id).filter((q) => q.respuesta).map((q) => ({ pregunta: q.pregunta, respuesta: q.respuesta }));
  // 1b) research de empresa (Claude con web): solo si hay preguntas de desarrollo; va al pack como contexto opcional
  if (desarrollo.length && !briefFor(p)) {
    const rs = await researchCompany(p, inv.jd_text);
    addEvent(id, 'research_empresa', { ok: rs.ok, cached: !!rs.cached, err: rs.err, palabras: (rs.brief?.brief || '').split(/\s+/).length });
    log('research:', rs.ok ? `brief de ${(rs.brief.brief || '').split(/\s+/).length} palabras${rs.cached ? ' (ya existía)' : ''}` : `falló (${rs.err}); sigo sin brief`);
  }
  // 2) pack (Claude): CV + idioma + salario. En el flujo legacy además cura el material para GPT; en v2 el contexto lo arma
  //    app/auto/context.mjs + el planner (ver app/auto/WORKFLOW.md). APPLY_WORKFLOW=legacy vuelve al flujo anterior.
  const versionAnterior = cambio ? p.answers.filter((a) => a.origen === 'gpt').map((a) => ({ field_ref: a.field_ref, label: a.pregunta, texto: a.v_final })) : null;
  const pk = await buildPack({ posting: p, jd: inv.jd_text, preguntas: desarrollo, qaPrevias, brief: briefFor(p), cambio, versionAnterior, salaryFields: fields.filter((f) => f.clase === 'salary').map((f) => (f.label || f.name) + (f.desc ? ` — ${f.desc}` : '')), lite: WORKFLOW !== 'legacy' });
  if (!pk.ok) { setState(id, 'error'); addEvent(id, 'error', { paso: 'pack', err: pk.err }); log('pack error', pk.err); return { estado: 'error' }; }
  const pack = pk.pack;
  // overrides explícitos de Ignacio (ej. `--posting 82 --idioma es --cv cv-master-es`): mandan sobre lo que eligió el pack
  if (opt('--idioma')) pack.idioma = opt('--idioma');
  if (opt('--cv')) pack.cv = { ...(pack.cv || {}), file: opt('--cv'), motivo: `forzado por el candidato (--cv)` };
  if (WORKFLOW === 'legacy') {
    // la historia profesional va ENTERA y cronológica (perfil/bio-profesional-en.md), sin la línea de fuentes internas
    try {
      pack.bio = readFileSync(join(REPO_ROOT, 'perfil', 'bio-profesional-en.md'), 'utf8').split('\n').filter((l) => !/^Sources:/.test(l)).join('\n');
      try { pack.perspectivas = readFileSync(join(REPO_ROOT, 'perfil', 'professional-perspectives.md'), 'utf8'); } catch {}
      writeFileSync(pk.path, JSON.stringify(pack, null, 1));
    } catch (e) { log('bio no encontrada', e.message); }
  }
  setPostingFields(id, { cv_file: pack.cv?.file || null, cv_motivo: pack.cv?.motivo || '', idioma: pack.idioma || p.idioma });
  if (pack.salario_sugerido && !p.salario_pedido) { setPostingFields(id, { salario_pedido: String(pack.salario_sugerido) }); addEvent(id, 'salario', { monto: pack.salario_sugerido, motivo: pack.salario_motivo || '' }); log('salario:', pack.salario_sugerido, '·', pack.salario_motivo || ''); }
  p = getPosting(id);
  // 3) respuestas de desarrollo + dudas
  let gpt = { respuestas: [], preguntas_para_ignacio: [] };
  if (desarrollo.length && WORKFLOW !== 'legacy') {
    const application = {
      application_id: id, slug: p.slug, as_of: new Date().toISOString().slice(0, 10),
      posting: { title: p.rol, company: p.empresa, url: p.url, text: inv.jd_text || '', language: pack.idioma || p.idioma || 'en' },
      company_brief: briefFor(p), cv_file: pack.cv?.file || 'cv-master-en',
      fields: desarrollo, declared_interest: interesDeclarado(p), candidate_instruction: cambio || '', version_anterior: versionAnterior, qa_previas: qaPrevias,
    };
    const wf = await runApplication(application, { log });
    gpt = { respuestas: wf.respuestas, preguntas_para_ignacio: wf.preguntas_para_ignacio, usage: wf.usage, notas: wf.notas };
    addEvent(id, 'workflow_v2', { estados: wf.respuestas.map((r) => `${r.field_ref}:${r.estado}${r.score != null ? '(' + r.score + ')' : ''}`), reparaciones: wf.trace.repairs_total, planner_ok: wf.trace.planner?.ok, dudas: wf.preguntas_para_ignacio.length, usage: wf.usage, trace: wf.trace_files.html });
    log('workflow v2:', wf.respuestas.map((r) => `[${r.field_ref}] ${r.estado}${r.score != null ? ' ' + r.score : ''}`).join(' · '), '· traza', wf.trace_files.html);
    // el detector anti-slop sigue como DIAGNÓSTICO del texto final (se ve en el tracker); no reescribe
    for (const r of gpt.respuestas) if (r.texto) r.diag_gpt = deslop(r.texto, desarrollo.find((x) => x.field_ref === r.field_ref)?.label || '', p.empresa);
  } else if (desarrollo.length) {
    gpt = JSON.parse(py('tools/gpt_answer.py', ['--pack', pk.path, ...(cambio ? ['--cambio', cambio] : [])]));
    // segundo pase: detector anti-slop; hallazgos altos → una reescritura más
    // revisión de fondo (Claude, con todo el banco): ¿faltó un proyecto/hecho que calzaba? → material extra + una ronda más de GPT
    const rev = await reviewAnswers({ posting: p, packPath: pk.path, respuestas: gpt.respuestas.filter((r) => r.texto), preguntas: desarrollo });
    addEvent(id, 'review_claude', { ok: rev.ok, motivo: rev.motivo, material_extra: rev.extra, skipped: !!rev.skipped, err: rev.err });
    if (!rev.ok && rev.instruccion) {
      log('review: ronda extra de GPT →', rev.motivo);
      const g3 = JSON.parse(py('tools/gpt_answer.py', ['--pack', pk.path, '--cambio', `REVISIÓN DEL EQUIPO (aplicala; mantené lo que no se menciona):\n${rev.instruccion}`]));
      for (const r of g3.respuestas) { const prev = gpt.respuestas.find((x) => x.field_ref === r.field_ref); if (prev && r.texto) { prev.v1 = prev.v1 || prev.texto; prev.texto = r.texto; } }
    }
    // corrección: hasta 2 pasadas si hay hallazgos altos, 2+ medios, o largo excedido
    let reescrito = false;
    for (let pasada = 0; pasada < 1; pasada++) {
      const fixes = []; let medios = 0, altos = 0;
      for (const r of gpt.respuestas) {
        if (!r.texto) continue;
        const d = desarrollo.find((x) => x.field_ref === r.field_ref);
        r.diag_gpt = deslop(r.texto, d?.label || '', p.empresa);
        for (const f of r.diag_gpt?.findings || []) {
          if (f.severity === 'alto') altos++; else if (f.severity === 'medio') medios++; else continue;
          fixes.push(`[${r.field_ref}] "${f.quote}": ${f.why}. ${f.suggestion || ''}`);
        }
        if (d && r.texto.length > d.max_chars) fixes.push(`[${r.field_ref}] tiene ${r.texto.length} caracteres; máximo ${d.max_chars}. Recortá sin perder los hechos.`);
      }
      reescrito = false;
      // el detector solo DIAGNOSTICA (se ve en el tracker); reescritura automática solo si se excede el largo
      if (!fixes.some((x) => /caracteres/.test(x))) break;
      reescrito = true;
      log(`deslop pasada ${pasada + 1}: ${altos} altos, ${medios} medios, ${fixes.length} correcciones`);
      const g2 = JSON.parse(py('tools/gpt_answer.py', ['--pack', pk.path, '--cambio', `Corregí SOLO esto (mantené todo lo demás igual):\n${fixes.filter((x) => /caracteres/.test(x)).join('\n')}`]));
      for (const r of g2.respuestas) { const prev = gpt.respuestas.find((x) => x.field_ref === r.field_ref); if (prev && r.texto) { prev.v1 = prev.v1 || prev.texto; prev.texto = r.texto; } }
      // las dudas salen SOLO de la primera escritura: las rondas de corrección re-preguntan lo mismo con otras palabras
    }
    // el diagnóstico que ve Ignacio en el tracker es el del TEXTO FINAL
    if (reescrito) for (const r of gpt.respuestas) if (r.texto) r.diag_gpt = deslop(r.texto, desarrollo.find((x) => x.field_ref === r.field_ref)?.label || '', p.empresa);
  }
  // 4) campos objetivos + screening: plan de Claude (sonnet) sobre el inventario, con las respuestas GPT ya puestas
  const answersMap = {}; for (const r of gpt.respuestas) { const d = desarrollo.find((x) => x.field_ref === r.field_ref); if (d && r.texto) answersMap[d.label] = r.texto; }
  const ctx = { profile: { nombre: profile.nombre, apellido: profile.apellido, nombre_completo: `${profile.nombre} ${profile.apellido}`, email: profile.email, telefono: profile.telefono, linkedin: profile.linkedin, github: profile.github, x_twitter: profile.x_twitter, portfolio: profile.portfolio, ciudad: profile.ciudad, pais: profile.pais, salario: p.salario_pedido || undefined, situacion_actual: profile.situacion_actual, decisiones: profile.decisiones, hechos_verificados: factsSummary(new Date().toISOString().slice(0, 10)) }, answers: answersMap, screenshot: inv.screenshot || p.field_map?.screenshot || '' };
  // los campos de desarrollo ya los resolvió el workflow (o quedaron con una duda propia): el plan de llenado no los decide ni pregunta por ellos
  const plan = await planWithClaude(fields.filter((f) => f.clase !== 'skip' && f.clase !== 'desarrollo' && f.clase !== 'cover_file'), ctx);
  const planBy = new Map((plan.ok ? plan.plan : []).map((s) => [s.ref, s]));
  // 5) persistir TODO el form como respuestas (lo que ve Ignacio en el tracker = lo que se envía)
  const rows = []; const dudasPlan = [];
  for (const f of fields) {
    if (f.clase === 'skip') continue;
    const stAsk = planBy.get(f.ref);
    if (stAsk && stAsk.action === 'ask' && f.clase !== 'personal') dudasPlan.push({ pregunta: stAsk.question || `¿Qué respondo en "${f.label || f.name}"?`, por_que: `decision:${f.label || f.name}` });
    const label = f.optionLabel && f.optionLabel !== 'on' && (f.type === 'radio' || f.type === 'checkbox') ? `${f.label} → ${f.optionLabel}` : (f.label || f.name);
    const g = gpt.respuestas.find((r) => r.field_ref === f.ref);
    const st = planBy.get(f.ref);
    if (f.clase === 'desarrollo' || f.clase === 'cover_file') rows.push({ field_ref: f.ref, field_type: f.type, pregunta: f.clase === 'cover_file' ? `Cover letter (${f.label || 'adjunto'})` : label, tipo: 'desarrollo', origen: 'gpt', texto: g?.texto || '', v1: g?.v1 || g?.texto || '', diag_gpt: g?.diag_gpt || null, diag_claude: g?.estado ? { estado: g.estado, intent: g.intent, score: g.score, grounding: g.grounding, repairs: g.repairs, blockers: g.blockers || [], notas: g.notas || [] } : null });
    else if (f.clase === 'personal') {
      if (st && st.action === 'ask') { rows.push({ field_ref: f.ref, field_type: f.type, pregunta: label, tipo: 'personal', origen: 'ignacio', texto: '' }); dudasPlan.push({ pregunta: st.question || `¿Qué respondo en "${label}"?`, por_que: `decision:${label}` }); }
      else if (st && st.action !== 'skip') rows.push({ field_ref: f.ref, field_type: f.type, pregunta: label, tipo: 'personal', origen: 'plan', texto: st.action === 'check' ? (f.optionLabel && f.optionLabel !== 'on' ? f.optionLabel : (/^no$/i.test(String(st.value || '')) ? 'No' : 'Yes')) : String(st.value ?? '') });
      else if (f.type !== 'radio' && f.type !== 'checkbox') rows.push({ field_ref: f.ref, field_type: f.type, pregunta: label, tipo: 'personal', origen: 'ignacio', texto: '' }); // la opción NO elegida de un radio no se lista
    }
    else if (f.clase === 'salary') rows.push({ field_ref: f.ref, field_type: f.type, pregunta: label, tipo: 'salary', origen: 'profile', texto: p.salario_pedido || '' });
    else if (f.type === 'radio' || f.type === 'checkbox') { if (st && st.action === 'check') rows.push({ field_ref: f.ref, field_type: f.type, pregunta: label, tipo: f.clase, origen: 'plan', texto: f.optionLabel && f.optionLabel !== 'on' ? f.optionLabel : (/^no$/i.test(String(st.value || '')) ? 'No' : 'Yes') }); }
    else rows.push({ field_ref: f.ref, field_type: f.type, pregunta: label, tipo: f.clase, origen: f.clase === 'profile' ? 'profile' : 'plan', texto: st && st.action !== 'skip' ? String(st.value ?? '') : '' });
  }
  replaceAnswers(id, rows);
  // 6) dudas → Telegram
  const dudas = [...(gpt.preguntas_para_ignacio || []), ...dudasPlan];
  const salaryField = fields.find((f) => f.clase === 'salary');
  if (salaryField && !p.salario_pedido && !preguntasDe(id).some((q) => /salari/i.test(q.pregunta))) dudas.push({ pregunta: `¿Qué salario pido? (el form lo pide: "${salaryField.label}")`, por_que: 'no hay salario anotado para este puesto' });
  // nunca repetir una pregunta ya hecha (pendiente O respondida: lo respondido ya está en qa_previas) ni hacer dos por el mismo campo
  const previas = preguntasDe(id);
  const norm = (t) => (t || '').toLowerCase().replace(/[^a-z0-9áéíóúñü]+/g, ' ').trim();
  const campoDe = (d) => { const m = (d.por_que || '').match(/^decision:(.+)$|para el campo "([^"]+)"/); return norm(m ? (m[1] || m[2]) : ''); };
  const yaPreguntado = (d) => previas.some((q) => norm(q.pregunta) === norm(d.pregunta) || (campoDe(d) && (campoDe({ por_que: q.contexto }) === campoDe(d))));
  const pendientesPrevias = previas.filter((q) => !q.answered_at).map((q) => norm(q.pregunta));
  let nuevas = 0;
  for (const d of dudas) {
    if (pendientesPrevias.includes(norm(d.pregunta)) || yaPreguntado(d)) { log('duda omitida (ya preguntada):', (d.pregunta || '').slice(0, 80)); continue; }
    if (campoDe(d) && dudas.slice(0, dudas.indexOf(d)).some((x) => campoDe(x) === campoDe(d))) continue; // una por campo
    const qid = addPregunta(id, d.pregunta, d.por_que || '');
    try { const mid = await send(`❓ ${p.empresa} · ${p.rol}\n\n${d.pregunta}\n\n(${d.por_que || 'lo necesito para una respuesta'})\n\nRespondé citando este mensaje.`); setPreguntaTg(qid, mid); nuevas++; }
    catch (e) { log('telegram error', e.message); }
  }
  const estado = preguntasPendientes(id).length ? 'esperando_input' : (pack.cv?.crear_nuevo ? 'cv_pendiente' : 'mock');
  setState(id, estado); setPostingFields(id, { cambio_pedido: null });
  addEvent(id, 'mock_armado', { respuestas: rows.length, desarrollo: desarrollo.length, dudas: nuevas, cv: pack.cv?.file, costo_claude: pk.cost, gpt_usage: gpt.usage || null });
  markTracker(p.tracker_link || p.url, `En armado (auto) ${new Date().toISOString().slice(0, 10)}`);
  log('estado:', estado, '· respuestas:', rows.length, '· dudas nuevas:', nuevas, '· cv:', pack.cv?.file);
  return { estado, dudas: nuevas };
}

// ---- main ----
const resumen = { mocks: 0, esperando: 0, cerrados: 0, errores: 0, cv_pendiente: 0, sin_form: 0 };
async function runOne(id, opts) {
  try { const r = await processOne(id, opts); resumen[{ mock: 'mocks', esperando_input: 'esperando', cerrado: 'cerrados', error: 'errores', cv_pendiente: 'cv_pendiente', sin_form: 'sin_form' }[r.estado]]++; }
  catch (e) { resumen.errores++; setState(id, 'error'); addEvent(id, 'error', { msg: String(e.message || e).slice(0, 500) }); log('ERROR', e.message); }
}
if (opt('--posting')) {
  const id = Number(opt('--posting')); const p = getPosting(id);
  if (p && ['enviado', 'rechazado'].includes(p.estado)) { console.error(`posting ${id} está ${p.estado}: no se re-arma (las respuestas enviadas quedan congeladas)`); console.log(JSON.stringify({ resumen })); process.exit(0); }
  await runOne(id, { cambio: p?.cambio_pedido || '', reuse: true });
  try { execFileSync('python3', [join(REPO_ROOT, 'pipeline', 'regen-tracker.py')], { cwd: REPO_ROOT, stdio: 'pipe' }); } catch {}
} else if (opt('--link')) {
  const link = opt('--link');
  const rows = parse(readFileSync(join(REPO_ROOT, 'pipeline', 'tracker.csv'), 'utf8'));
  const r = rows.find((x) => (x.link_o_contacto || '').trim() === link.trim());
  if (!r) { console.error('link no está en tracker.csv'); process.exit(1); }
  await runOne(postingFromRow(r));
} else if (args.includes('--cola')) {
  for (const r of queue(Number(opt('--mocks', 15)))) console.log(`${r.prioridad}\t${cleanName(r.nombre)}\t${r.rol_o_titulo}`);
} else {
  const n = Number(opt('--mocks', 3));
  const q = queue(n);
  log('cola:', q.map((r) => `${r.prioridad} ${r.nombre} · ${r.rol_o_titulo}`));
  for (const r of q) await runOne(postingFromRow(r));
  if (q.length) {
    try { await send(`Corrida de postulaciones: ${resumen.mocks} mocks nuevos para revisar en el tracker, ${resumen.esperando} esperando tu respuesta, ${resumen.cv_pendiente} con CV nuevo a aprobar, ${resumen.cerrados} cerrados, ${resumen.sin_form} sin form online, ${resumen.errores} errores. http://localhost:8123/tracker.html`); } catch (e) { log('telegram error', e.message); }
  }
  try { execFileSync('python3', [join(REPO_ROOT, 'pipeline', 'regen-tracker.py')], { cwd: REPO_ROOT, stdio: 'pipe' }); } catch {}
}
console.log(JSON.stringify({ resumen }));
