// worker/fill.js — llena (y opcionalmente envía) el form de una postulación con Playwright.
// Uso: node worker/fill.js <postingId> <mode>    mode = dry | auto
//
// MECANISMO (2026-08-16): Claude INTERPRETA el form y decide cada campo; Playwright aplica.
//   1. Node abre el browser y navega al form (queda ABIERTO para captcha/submit de Ignacio).
//   2. Se extrae un inventario de campos (label/tipo/opciones) y se le pasa a `claude -p`.
//   3. Claude devuelve un plan JSON (qué campo llenar con qué valor, qué saltear).
//   4. Node aplica el plan. El CV se sube aparte (archivo, no via LLM).
//   Los adaptadores por ATS (adapters/) quedan solo como RED DE SEGURIDAD si el plan falla.
//
// Política HÍBRIDA: si detecta captcha, llena todo y FRENA (lleno_frenado) para el click de Ignacio.
//   mode=auto y sin captcha → click Submit (enviado). mode=dry → nunca envía.
import { chromium } from 'playwright';
import { readFileSync, existsSync, copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { REPO_ROOT, CANDIDATE_FILE, getPosting, setState, addEvent, setPostingFields } from '../db.js';
import { adapters } from './adapters/index.js';
import { detectCaptcha, ensureForm, extractFields, uploadCV } from './page.mjs';
import { planWithClaude, planFromAnswers } from './plan.mjs';
import { waitForSecurityCode } from './mailcode.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const profile = JSON.parse(readFileSync(join(__dirname, '..', 'config', 'profile.json'), 'utf8'));

const postingId = Number(process.argv[2]);
const mode = process.argv[3] === 'auto' ? 'auto' : 'dry';
const TEST_URL = process.env.FILL_TEST_URL || null;
let _browser = null; // para pruebas locales sin tocar ATS reales

// Aplica el plan sobre la página. Devuelve cuántos campos llenó. Al final relee los "fill" y reintenta los vacíos
// (algunos forms React descartan el valor si otra cosa re-renderiza).
async function applyPlan(page, plan, log) {
  let n = await applySteps(page, plan, log);
  const vacios = [];
  for (const step of plan) {
    if (!step) continue;
    const loc = page.locator(`[data-fillref="${step.ref}"]`).first();
    if (step.action === 'check') { if (!(await loc.isChecked().catch(() => true))) vacios.push(step); continue; }
    if (step.action !== 'fill' || !step.value) continue;
    if ((await loc.getAttribute('role').catch(() => null)) === 'combobox') continue;
    const v = await loc.inputValue().catch(() => null);
    if (v !== null && v.trim() === '') vacios.push(step);
  }
  if (vacios.length) { log('reintento_vacios', { refs: vacios.map((s) => s.ref) }); await page.waitForTimeout(800); n += await applySteps(page, vacios, log); }
  return n;
}
async function applySteps(page, plan, log) {
  let n = 0;
  for (const step of plan) {
    if (!step || step.action === 'skip') continue;
    const loc = page.locator(`[data-fillref="${step.ref}"]`).first();
    if (!(await loc.count().catch(() => 0))) continue;
    try {
      if (step.action === 'fill') {
        const role = await loc.getAttribute('role').catch(() => null);
        const isCombo = role === 'combobox' || !!(await loc.getAttribute('aria-autocomplete').catch(() => null));
        if (!isCombo) { await loc.fill(String(step.value ?? ''), { timeout: 4000 }); n++; }
        else {
          // combobox/autocomplete (react-select de Greenhouse, Location de Ashby): fill() NO abre el menú; hay que tipear.
          const want = String(step.value ?? '').trim();
          await loc.click({ timeout: 3000 }).catch(() => {});
          await loc.fill('', { timeout: 2000 }).catch(() => {});
          await loc.pressSequentially(want.slice(0, 24), { delay: 25 });
          await page.waitForTimeout(900);
          const w = want.toLowerCase();
          const picked = await page.evaluate(({ w, ref }) => {
            const el = document.querySelector(`[data-fillref="${ref}"]`);
            const id = el?.getAttribute('aria-controls') || el?.getAttribute('aria-owns');
            const root = id && document.getElementById(id);
            const os = root ? [...root.querySelectorAll('[role="option"]')] : [];
            if (!os.length) return null;
            const t = (o) => o.innerText.trim().toLowerCase();
            const o = os.find((x) => t(x) === w) || os.find((x) => t(x).startsWith(w)) || os.find((x) => t(x).replace(/\s+/g, ' ').includes(w)) || os.find((x) => w.startsWith(t(x).slice(0, 12))) || os[0];
            if (o) { o.scrollIntoView(); o.click(); return o.innerText.trim(); } return null;
          }, { w, ref: step.ref }).catch(() => null);
          if (!picked) { await loc.press('ArrowDown').catch(() => {}); await loc.press('Enter').catch(() => {}); }
          log('combobox', { ref: step.ref, want: want.slice(0, 40), picked });
          n++;
        }
      }
      else if (step.action === 'check') {
        // controles "Yes/No" segmentados (Ashby): el checkbox está oculto; hay que clickear el botón de la opción
        const want = /\bno\b/i.test(String(step.value || '')) && !/\byes\b/i.test(String(step.value || '')) ? 'No' : 'Yes';
        const visible = await loc.isVisible().catch(() => false);
        if (visible) { await loc.check({ timeout: 4000 }).catch(() => loc.click({ timeout: 4000 })); n++; }
        else {
          const btn = loc.locator('xpath=..').locator(`button[data-option="${want.toLowerCase()}"], button:has-text("${want}"), label:has-text("${want}")`).first();
          if (await btn.count().catch(() => 0)) { await btn.click({ timeout: 4000 }); n++; }
          else { await loc.check({ force: true, timeout: 2000 }).catch(() => {}); n++; }
        }
      }
      else if (step.action === 'select') { await loc.selectOption({ label: String(step.value ?? '') }, { timeout: 4000 }); n++; }
      else if (step.action === 'cover') { if (await applyCover(page, loc, String(step.value ?? ''), log)) n++; }
    } catch (e) { log('apply_skip', { ref: step.ref, err: String(e.message || e).slice(0, 120) }); }
  }
  return n;
}

// Tras el envío: congela fecha, marca el CSV (fuente del tracker) y regenera las vistas.
function afterSent(p, log) {
  try {
    setPostingFields(p.id, { enviado_at: new Date().toISOString() });
    if (p.tracker_link || p.url) execFileSync('python3', [join(REPO_ROOT, 'pipeline', 'mark-enviada.py'), '--link', p.tracker_link || p.url, '--nombre', p.empresa || '', '--rol', p.rol || ''], { cwd: REPO_ROOT, stdio: 'pipe' });
    execFileSync('python3', [join(REPO_ROOT, 'pipeline', 'regen-tracker.py')], { cwd: REPO_ROOT, stdio: 'pipe' });
  } catch (e) { log('after_sent_error', { err: String(e.message || e).slice(0, 200) }); }
}

// Cover letter en un campo de adjunto (Greenhouse): preferir "Enter manually" → textarea; si no, subir un .txt.
async function applyCover(page, fileLoc, text, log) {
  if (!text) return false;
  const SEL = 'button:has-text("Enter manually"), a:has-text("Enter manually"), [role=button]:has-text("Enter manually"), button:has-text("Ingresar manualmente")';
  // primero el "Enter manually" dentro del bloque del propio input (Greenhouse: .file-upload__wrapper); si no, el último de la página
  const wrap = fileLoc.locator('xpath=ancestor::*[contains(@class,"file-upload")][1]');
  const manual = (await wrap.count().catch(() => 0)) && (await wrap.locator(SEL).count().catch(() => 0)) ? wrap.locator(SEL) : page.locator(SEL);
  const cands = await manual.count().catch(() => 0);
  for (let i = cands - 1; i >= 0; i--) {
    try {
      await manual.nth(i).click({ timeout: 3000 });
      await page.waitForTimeout(600);
      // el textarea de la cover: por id/name "cover", o el que vive en el mismo bloque; NUNCA "el último visible" (puede ser otra pregunta)
      const ta = page.locator('textarea[id*="cover" i], textarea[name*="cover" i]').first();
      const ta2 = wrap.locator('textarea').first();
      const target = (await ta.count()) ? ta : (await ta2.count().catch(() => 0)) ? ta2 : null;
      if (target) { await target.fill(text, { timeout: 4000 }); log('cover_manual', { via: 'textarea', id: await target.getAttribute('id').catch(() => '') }); return true; }
    } catch { /* siguiente candidato */ }
  }
  try {
    const tmp = join(REPO_ROOT, 'app', 'data', 'tmp', `${CANDIDATE_FILE}_Cover_Letter.txt`);
    writeFileSync(tmp, text);
    await fileLoc.setInputFiles(tmp, { timeout: 5000 }); log('cover_file', { via: 'txt' }); return true;
  } catch (e) { log('cover_error', { err: String(e.message || e).slice(0, 120) }); return false; }
}

async function main() {
  const p = getPosting(postingId);
  if (!p) { console.error('posting no existe'); process.exit(1); }
  const log = (type, payload) => { addEvent(postingId, type, payload); console.log(type, JSON.stringify(payload || {})); };

  const cvKey = (p.cv || 'EN').toUpperCase();
  // CV: el elegido por el flujo automático (perfil/cv/<cv_file>.pdf) o el default del perfil
  const cvAuto = p.cv_file ? join(REPO_ROOT, 'perfil', 'cv', `${p.cv_file}.pdf`) : null;
  const cvPath = cvAuto && existsSync(cvAuto) ? cvAuto : join(REPO_ROOT, profile.cv[cvKey] || profile.cv.EN);
  // respuestas keyed por pregunta (más claro para el LLM); fallback a tipo.
  const answers = {};
  for (const a of p.answers) answers[a.pregunta || a.tipo || 'respuesta'] = a.v_final || '';

  let browser;
  try {
    const headless = process.env.FILL_HEADLESS === '1';
    // --start-maximized + viewport:null → el viewport sigue el tamaño real de la ventana
    // (si no, Playwright fija 1280x720 y la mitad de la ventana queda en blanco al abrir headed).
    // headed: puerto CDP 9333 para poder conectarse al browser abierto desde otra sesión (chromium.connectOverCDP('http://localhost:9333'))
    browser = await chromium.launch({ headless, args: headless ? [] : ['--start-maximized', '--remote-debugging-port=9333'] }); _browser = browser;
    const page = await (await browser.newContext({ viewport: headless ? undefined : null })).newPage();

    const target = TEST_URL || p.url;
    const formOk = await ensureForm(page, target, p.ats, log);

    let nFilled = 0;
    if (formOk) {
      // el CV se sube DESPUÉS del plan: Greenhouse quita el input de archivo al subir y correría los refs del inventario
      const neutral0 = join(REPO_ROOT, 'app', 'data', 'tmp', `${CANDIDATE_FILE}_CV.pdf`);
      mkdirSync(join(REPO_ROOT, 'app', 'data', 'tmp'), { recursive: true }); copyFileSync(cvPath, neutral0);
      const cvFirst = false;
      const fields = await extractFields(page);
      log('campos_detectados', { n: fields.length });
      // Mock aprobado: aplicar EXACTAMENTE lo que Ignacio vio (answers con field_ref). Si el form cambió, re-planificar con Claude.
      let plan = null;
      const fromDb = planFromAnswers(p.answers, fields);
      if (fromDb) { plan = { ok: true, plan: fromDb }; log('plan_db', { pasos: fromDb.length }); }
      else plan = await planWithClaude(fields, { profile: { nombre: profile.nombre, apellido: profile.apellido, nombre_completo: `${profile.nombre} ${profile.apellido}`, email: profile.email, telefono: profile.telefono, linkedin: profile.linkedin, portfolio: profile.portfolio, ciudad: profile.ciudad, pais: profile.pais, salario: p.salario_pedido || undefined }, answers });
      if (plan.ok) {
        nFilled = await applyPlan(page, plan.plan, log);
        log('plan_claude', { pasos: plan.plan.length, llenados: nFilled });
      } else {
        log('plan_error', { error: plan.error });
      }
      // Red de seguridad: si Claude no llenó nada, probamos el adaptador determinístico.
      if (nFilled === 0) {
        const adapter = adapters[p.ats] || adapters.generic;
        const done = await adapter.fill(page, { profile, answers, cvPath: null, log });
        nFilled = Object.values(done).filter(Boolean).length;
        log('fallback_adapter', { llenados: nFilled });
      }
      // CV siempre por separado (archivo).
      // si no se pudo subir antes (el input de archivo apareció después), reintentar ahora
      const cvOk = cvFirst || await uploadCV(page, neutral0);
      await page.waitForTimeout(2500);
      // verificación: ¿el form muestra el archivo? (Greenhouse reemplaza el input por el nombre del archivo)
      const cvVisible = await page.evaluate((n) => document.body.innerText.includes(n), CANDIDATE_FILE + '_CV').catch(() => null);
      log('cv', { subido: cvOk, visible_en_form: cvVisible });
      if (cvOk) nFilled++;
    }

    if (nFilled === 0) {
      log('nada_llenado', { aviso: 'no se llenó ningún campo; revisá el browser (form vacío / login / captcha / otro ATS)' });
    }

    await page.screenshot({ path: join(REPO_ROOT, 'app', 'data', `fill-${postingId}.png`), fullPage: true }).catch(() => {});
    const captcha = await detectCaptcha(page);
    if (captcha) {
      log('captcha_detectado', { accion: 'freno para submit manual' });
      setState(postingId, 'lleno_frenado');
      console.log('\n>>> CAPTCHA: form lleno. El candidato resuelve el captcha y da Submit. Browser abierto.\n');
      return;
    }

    if (mode === 'auto') {
      const adapter = adapters[p.ats] || adapters.generic;
      const sent = await adapter.submit(page, { log });
      if (sent) {
        await page.waitForTimeout(3500);
        if (await detectCaptcha(page)) {
          log('captcha_detectado', { momento: 'tras el submit', accion: 'freno; resolvé el desafío y enviá' });
          setState(postingId, 'lleno_frenado');
          console.log('\n>>> CAPTCHA tras el submit: resolvé el desafío en el browser y enviá.\n');
          return;
        }
        // Greenhouse: tras el submit pide un código de 8 dígitos que manda por mail → lo leemos por IMAP y re-enviamos
        const codeFields = page.locator('input[id*="security" i], input[name*="security" i], input[aria-label*="security code" i], input[autocomplete="one-time-code"], input[placeholder*="code" i]');
        const codeField = codeFields.first();
        if (await codeField.count().catch(() => 0)) {
          log('codigo_seguridad', { accion: 'esperando mail de Greenhouse (IMAP)' });
          const r = await waitForSecurityCode({ since: new Date(Date.now() - 5 * 60 * 1000), empresa: p.empresa });
          if (r.ok) {
            // Greenhouse lo pide en 8 casilleros de un dígito: tipear dígito a dígito (cada tecla avanza al siguiente)
            const nBoxes = await codeFields.count().catch(() => 1);
            await codeField.click({ timeout: 3000 }).catch(() => {});
            if (nBoxes > 1) { for (let i = 0; i < r.code.length; i++) { const box = codeFields.nth(Math.min(i, nBoxes - 1)); await box.click({ timeout: 2000 }).catch(() => {}); await page.keyboard.type(r.code[i], { delay: 60 }); } }
            else await codeField.fill(r.code, { timeout: 4000 });
            log('codigo_seguridad', { ok: true, codigo: r.code, casilleros: nBoxes });
            await page.waitForTimeout(800);
            const btn = page.locator('button[type="submit"]:not([disabled]), #submit_app:not([disabled]), button:has-text("Submit application"):not([disabled])').first();
            if (await btn.count().catch(() => 0)) await btn.click({ timeout: 4000 }).catch(() => {}); else await adapter.submit(page, { log });
            await page.waitForTimeout(4000);
          } else {
            log('codigo_seguridad', { ok: false, motivo: r.reason });
            setState(postingId, 'lleno_frenado'); log('submit_no_confirmado', { accion: 'ingresá el código del mail y enviá' });
            console.log('\n>>> Greenhouse pide código de seguridad (mail). ' + r.reason + '\n');
            return;
          }
        }
        // verificación: ¿el sitio aceptó el envío? captura + texto de la página
        const shot = join(REPO_ROOT, 'app', 'data', `fill-${postingId}.png`);
        await page.screenshot({ path: shot, fullPage: true }).catch(() => {});
        const txt = await page.evaluate(() => document.body?.innerText || '').catch(() => '');
        const errores = (txt.match(/required|obligatorio|requerido|is invalid|inválido|please (fill|complete|accept|check)|debe (completar|aceptar)|error/gi) || []).length;
        const okMsg = /thank you|thanks|gracias|received|recibimos|submitted|enviad[oa]|application (has been|was) (sent|received)|we'll be in touch/i.test(txt);
        const sigueForm = await page.locator('form textarea:visible, form input[type="file"]:visible').count().catch(() => 0);
        log('post_submit', { okMsg, errores, sigueForm, url: page.url(), captura: shot });
        if (okMsg || (!errores && !sigueForm)) {
          setState(postingId, 'enviado'); log('enviado', { ok: true });
          afterSent(p, log);
          await browser.close();
          return;
        }
        setState(postingId, 'lleno_frenado'); log('submit_no_confirmado', { accion: 'freno; revisá el browser: hay errores o el form sigue visible' });
        console.log('\n>>> El sitio no confirmó el envío. Revisá el browser y enviá a mano.\n');
        return;
      }
      setState(postingId, 'lleno_frenado'); log('submit_no_encontrado', { accion: 'freno' });
    } else {
      setState(postingId, 'lleno_frenado');
      log('dry_run', { accion: 'lleno sin enviar; browser abierto para revisión' });
      console.log('\n>>> DRY-RUN: form lleno, SIN enviar. Revisá en el browser.\n');
    }
  } catch (e) {
    setState(postingId, 'error');
    addEvent(postingId, 'error', { msg: String(e && e.message || e) });
    console.error('worker error:', e);
  }
  // El browser queda abierto a propósito: Ignacio revisa / resuelve captcha / envía. (headless: no hay nada que mirar → cerrar)
}
async function run() { try { await main(); } finally { if (process.env.FILL_HEADLESS === '1' && _browser) await _browser.close().catch(() => {}); } }

run();
