// fill-agent.mjs — llenado AGÉNTICO: una sesión headless de Claude controla el browser (Playwright MCP sobre CDP),
// con todo el contexto de la postulación, itera hasta ENVIAR y solo frena si necesita a Ignacio (captcha visual).
//   node app/worker/fill-agent.mjs <postingId> [auto|dry]
// Node abre Chromium headed con puerto CDP (sobrevive a la sesión: si frena, queda abierto para Ignacio), lanza
// `claude -p` con el MCP de Playwright apuntado a ese browser, espera el resultado en app/data/fill-<id>.result.json
// y actualiza la base + tracker. El viejo worker determinístico (fill.js) queda como alternativa: FILL_MODE=script.
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync, copyFileSync, mkdirSync, unlinkSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { REPO_ROOT, CANDIDATE, CANDIDATE_FILE, getPosting, setState, addEvent, setPostingFields } from '../db.js';
import { loadEnv } from '../auto/tg.mjs';
import { waitForConfirmation } from './mailcode.mjs';

loadEnv();
const __dirname = dirname(fileURLToPath(import.meta.url));
const profile = JSON.parse(readFileSync(join(__dirname, '..', 'config', 'profile.json'), 'utf8'));
const postingId = Number(process.argv[2]);
const mode = process.argv[3] === 'dry' ? 'dry' : 'auto';
const CDP_PORT = Number(process.env.FILL_CDP_PORT || (9333 + (postingId % 60)));
const HEADLESS = !!process.env.FILL_HEADLESS; // rutina: sin ventana; si frena, se cierra y queda en revision_manual
const TMP = join(REPO_ROOT, 'app', 'data', 'tmp'); mkdirSync(TMP, { recursive: true });
const resultFile = join(REPO_ROOT, 'app', 'data', `fill-${postingId}.result.json`);

const p = getPosting(postingId);
if (!p) { console.error('posting no existe'); process.exit(1); }
// guardas: nunca sobre un puesto ya enviado; nunca dos agentes a la vez sobre el mismo puesto
if (p.estado === 'enviado') { console.error(`posting ${postingId} ya está ENVIADO: no se llena ni se envía de nuevo`); process.exit(0); }
const pidFile = join(REPO_ROOT, 'app', 'data', `fill-${postingId}.pid`);
if (existsSync(pidFile)) { const old = Number(readFileSync(pidFile, 'utf8')); try { process.kill(old, 0); console.error(`ya hay un agente corriendo para ${postingId} (pid ${old}); usá Detener primero`); process.exit(0); } catch {} }
writeFileSync(pidFile, String(process.pid));
process.on('exit', () => { try { unlinkSync(pidFile); } catch {} });
const log = (type, payload) => { addEvent(postingId, type, payload); console.log(type, JSON.stringify(payload || {})); };

// CV con nombre neutro
const cvSrc = p.cv_file && existsSync(join(REPO_ROOT, 'perfil', 'cv', `${p.cv_file}.pdf`)) ? join(REPO_ROOT, 'perfil', 'cv', `${p.cv_file}.pdf`) : join(REPO_ROOT, profile.cv[(p.cv || 'EN').toUpperCase()] || profile.cv.EN);
const cvPath = join(TMP, `${CANDIDATE_FILE}_CV.pdf`); copyFileSync(cvSrc, cvPath);
const coverRow = p.answers.find((a) => /^cover letter/i.test(a.pregunta || '') && a.v_final);
const coverPath = join(TMP, `${CANDIDATE_FILE}_Cover_Letter_${postingId}.txt`); if (coverRow) writeFileSync(coverPath, coverRow.v_final);

function afterSent(verificado = true) {
  try {
    setPostingFields(p.id, { enviado_at: new Date().toISOString() });
    const link = p.tracker_link || p.url;
    // el CSV se marca SIEMPRE que el sitio aceptó el envío, verificado por mail o no: si no se marca,
    // el tracker queda diciendo "En armado" sobre una postulación ya enviada (caso Addi Marketplace, nov 2026).
    if (link) execFileSync('python3', verificado
      ? [join(REPO_ROOT, 'pipeline', 'mark-enviada.py'), '--link', link, '--nombre', p.empresa || '', '--rol', p.rol || '']
      : [join(REPO_ROOT, 'pipeline', 'mark-estado.py'), '--link', link, '--nombre', p.empresa || '', '--rol', p.rol || '',
         '--estado', `ENVIADA ${new Date().toISOString().slice(0, 10)} (via app; el sitio confirmó el envío pero NO llegó mail del ATS - verificar)`,
         '--prox', 'Verificar que la postulación entró (mail del ATS, portal de la empresa o pedido posterior tipo disclosure); después confirmar el envío en la app.'],
      { cwd: REPO_ROOT, stdio: 'pipe' });
    execFileSync('python3', [join(REPO_ROOT, 'pipeline', 'regen-tracker.py')], { cwd: REPO_ROOT, stdio: 'pipe' });
  } catch (e) { log('after_sent_error', { err: String(e.message || e).slice(0, 200) }); }
}

const campos = p.answers.map((a) => ({ campo: a.pregunta, tipo: a.tipo, valor: a.v_final || '', ...(a.tipo === 'personal' && !a.v_final ? { nota: 'sin decidir: usá las decisiones por default o dejalo vacío si es opcional' } : {}) }));
const prompt = `Sos el form-filler de las postulaciones de ${CANDIDATE}. Tenés el browser en la mano (herramientas mcp__playwright__*; ya está conectado a un Chromium abierto en la URL del aviso). Tu trabajo: completar el formulario de postulación ENTERO con los valores de abajo, subir el CV, ${mode === 'auto' ? 'ENVIARLO y verificar que el sitio lo aceptó' : 'DEJARLO LISTO SIN ENVIAR (dry run: no hagas click en Submit)'}. Sos autónomo: iterá, resolvé obstáculos, verificá con snapshots. No pidas confirmación a nadie.

PUESTO: ${p.empresa} · ${p.rol}
URL: ${p.url}   (si el form está detrás de un botón "Apply" o en /application, navegá ahí)

VALORES A CARGAR (ya revisados y aprobados por el candidato; copialos EXACTOS, no los reescribas):
${JSON.stringify(campos, null, 1)}

ARCHIVOS:
- CV (PDF, obligatorio): ${cvPath}   → subilo en el campo Resume/CV con browser_file_upload. Si el sitio pide "Enter manually" en vez de archivo, no aplica al CV.
${coverRow ? `- Cover letter: el texto está arriba en el campo "${coverRow.pregunta}" y también como archivo ${coverPath}. Preferí "Enter manually" (textarea) y pegá el texto; si solo acepta archivo, subí el .txt.` : '- Sin cover letter.'}

DATOS FIJOS: ${JSON.stringify({ nombre: profile.nombre, apellido: profile.apellido, email: profile.email, telefono: profile.telefono, ciudad: profile.ciudad, pais: profile.pais, linkedin: profile.linkedin, github: profile.github, x_twitter: profile.x_twitter, portfolio: profile.portfolio, situacion_actual: profile.situacion_actual })}
DECISIONES POR DEFAULT para preguntas personales/EEOC/consentimientos/screening que no estén en los valores: ${JSON.stringify(profile.decisiones)}
Salario pedido para este puesto: ${p.salario_pedido || '(no anotado: si el form lo exige como número, dejalo vacío y reportalo en faltantes)'}

CÓMO OPERAR
- Empezá con browser_snapshot para ver el form real. Los nombres de campo de arriba son los labels que vimos al inventariar; si el form cambió, matcheá por sentido.
- Selects/combobox tipo react-select (Greenhouse, Ashby): hacé click, TIPEÁ el valor (browser_type) y elegí la opción que aparece; no alcanza con escribir. Controles "Yes/No" segmentados: click en el botón de la opción.
- Checkboxes de idiomas/consentimientos: tildá los que correspondan según valores o defaults.
- Campos obligatorios (*): ninguno puede quedar vacío. Si un obligatorio no tiene valor ni default razonable, elegí lo razonable para un candidante argentino senior remoto y anotalo en "notas".
- Nunca inventes experiencia, números ni relaciones. Nunca cambies el texto de las respuestas.
- Captcha: el badge de reCAPTCHA invisible NO es un obstáculo; hacé Submit igual. Si aparece un desafío visual (imágenes, "no soy un robot", hCaptcha, Turnstile) que no podés resolver, dejá TODO cargado y terminá con estado "frenado" (el browser queda abierto para Ignacio).
- Greenhouse, tras el Submit, pide un código de seguridad de 8 dígitos que manda por mail. Obtenelo con: Bash → node ${join(REPO_ROOT, 'app', 'worker', 'mailcode.mjs')} --wait --since ${new Date().toISOString()} --empresa "${p.empresa}"  (devuelve JSON con "code"; espera hasta 2,5 min). Tipealo dígito a dígito en los casilleros (browser_type en el primero suele avanzar solo) y volvé a hacer click en Submit.
- Verificá el envío: mensaje de confirmación ("Thank you for applying", "application submitted", etc.) o el form desaparece. Si quedan errores de validación, corregilos y reintentá. No des por enviado sin evidencia.
- Máximo ~25 minutos. No cierres el browser.

AL TERMINAR escribí EXACTAMENTE este JSON en ${resultFile} (con la herramienta Write), y respondé solo FILL_DONE:
{"estado":"enviado|frenado|error","motivo":"<por qué frenó o falló; vacío si enviado>","confirmacion":"<texto o señal que confirma el envío>","campos_llenados":N,"faltantes":["campos que no pudiste completar"],"notas":"<decisiones que tomaste sobre la marcha>"}`;

const mcpConfig = { mcpServers: { playwright: { type: 'stdio', command: 'npx', args: ['@playwright/mcp@latest', '--cdp-endpoint', `http://localhost:${CDP_PORT}`] } } };
const mcpFile = join(TMP, `mcp-fill-${postingId}.json`); writeFileSync(mcpFile, JSON.stringify(mcpConfig));
if (existsSync(resultFile)) unlinkSync(resultFile);

let browser;
try {
  setState(postingId, 'llenando');
  browser = await chromium.launch({ headless: HEADLESS, channel: 'chrome', args: ['--start-maximized', `--remote-debugging-port=${CDP_PORT}`] });
  const page = await (await browser.newContext({ viewport: null })).newPage();
  await page.goto(p.url, { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
  log('agente_inicio', { modo: mode, cdp: CDP_PORT, headless: HEADLESS });
  const sentSince = new Date();

  const t0 = Date.now();
  const r = await new Promise((resolve) => {
    const args = ['-p', prompt, '--output-format', 'json', '--dangerously-skip-permissions', '--max-turns', '120', '--mcp-config', mcpFile, '--strict-mcp-config'];
    if (process.env.FILL_AGENT_MODEL) args.push('--model', process.env.FILL_AGENT_MODEL);
    const child = spawn('claude', args, { cwd: REPO_ROOT, env: process.env });
    let out = '', err = '';
    const to = setTimeout(() => { try { child.kill('SIGKILL'); } catch {} }, 28 * 60 * 1000);
    child.stdin.end();
    child.stdout.on('data', (d) => (out += d)); child.stderr.on('data', (d) => (err += d));
    child.on('close', (code) => { clearTimeout(to); let j = null; try { j = JSON.parse(out); } catch {} resolve({ code, j, err: err.slice(0, 600), out: out.slice(0, 600) }); });
    child.on('error', (e) => { clearTimeout(to); resolve({ code: -1, err: String(e.message || e) }); });
  });
  let res = null; try { res = JSON.parse(readFileSync(resultFile, 'utf8')); } catch {}
  log('agente_fin', { min: Math.round((Date.now() - t0) / 60000), code: r.code, costo: r.j?.total_cost_usd, turns: r.j?.num_turns, resultado: res || null, err: res ? undefined : (r.err || r.out) });
  await page.screenshot({ path: join(REPO_ROOT, 'app', 'data', `fill-${postingId}.png`), fullPage: true }).catch(() => {});

  if (res?.estado === 'enviado' && mode === 'auto') {
    await browser.close().catch(() => {});
    // verificación independiente: el mail de confirmación del ATS. Sin mail → verificar_envio (Ignacio confirma con "Ya lo envié")
    const mail = await waitForConfirmation({ since: sentSince, empresa: p.empresa || '' }, Number(process.env.FILL_MAIL_WAIT_MS || 180000));
    log('mail_confirmacion', mail);
    if (mail.ok) { setState(postingId, 'enviado'); afterSent(); }
    else { setState(postingId, 'verificar_envio'); afterSent(false); console.log(`\n>>> el agente reportó envío pero no llegó mail de confirmación (${mail.reason}). Revisar a mano.\n`); }
  }
  else if (res?.estado === 'error') { setState(postingId, 'error'); }
  else if (HEADLESS) { await browser.close().catch(() => {}); setState(postingId, 'revision_manual'); console.log(`\n>>> ${res?.motivo || 'el agente no confirmó el envío'}. Enviar a mano.\n`); }
  else { setState(postingId, 'lleno_frenado'); console.log(`\n>>> ${res?.motivo || 'el agente no confirmó el envío'}. Browser abierto (CDP :${CDP_PORT}).\n`); }
} catch (e) {
  setState(postingId, 'error'); addEvent(postingId, 'error', { msg: String(e && e.message || e).slice(0, 400) }); console.error('fill-agent error:', e);
}
// el browser queda abierto si frenó (Ignacio revisa/envía); el proceso sigue vivo hasta que se cierre la ventana
