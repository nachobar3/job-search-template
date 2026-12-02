// inventory.mjs — abre el aviso, verifica que siga vivo, captura el JD y el inventario de campos
// del form SIN llenar nada. Headless. Imprime JSON por stdout:
//   {vivo, motivo?, jd_text, fields[], captcha, form_url}
// Uso: node worker/inventory.mjs <url> [ats]
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { REPO_ROOT } from '../db.js';
import { detectAts } from '../db.js';
import { detectCaptcha, ensureForm, extractFields, closedMarkers, pageText } from './page.mjs';

const url = process.argv[2];
const ats = process.argv[3] || detectAts(url);
if (!url) { console.error('uso: inventory.mjs <url> [ats]'); process.exit(2); }

const out = { vivo: false, motivo: '', jd_text: '', fields: [], captcha: false, form_url: '', has_file: false };
const log = () => {};
const browser = await chromium.launch({ headless: true });
try {
  const page = await (await browser.newContext()).newPage();
  const resp = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => null);
  await page.waitForTimeout(2500); // getonbrd pinta "Closed job" con JS
  const status = resp ? resp.status() : 0;
  const text = await pageText(page);
  const closed = closedMarkers.find((re) => re.test(text.slice(0, 4000)));
  if (status >= 400 || (closed && !/404/.test(String(closed)) ) || (status === 404)) {
    out.motivo = status >= 400 ? `http ${status}` : `marcador: ${closed}`;
  } else {
    // ponytail: JD = innerText de la página del aviso recortado; suficiente para el pack
    out.jd_text = text.replace(/\n{3,}/g, '\n\n').slice(0, 12000);
    let ok = await ensureForm(page, url, ats, log);
    // agregadores (web3.career, remoterocketship, etc.): el "Apply" es un link externo al ATS real → seguirlo
    const esAplicacion = async () => ok && (await page.locator('input[type="file"], textarea').count().catch(() => 0)) > 0;
    if (!(await esAplicacion())) {
      // el "Apply" principal (texto "Apply Now" o el primero "Apply"); suele ser un redirect (web3.career/i/…) al ATS real
      const ext = await page.evaluate(() => {
        const as = [...document.querySelectorAll('a[href]')].filter((a) => /^\s*(apply( now)?|postular(me)?|aplicar)\s*$/i.test(a.innerText || ''));
        const e = as.find((a) => /now/i.test(a.innerText)) || as[0];
        return e ? e.href : null;
      }).catch(() => null);
      const host0 = new URL(page.url()).host;
      if (ext) {
        out.apply_url = ext;
        await page.goto(ext, { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
        await page.waitForTimeout(2500);
        if (new URL(page.url()).host === host0 && !(await page.locator('input[type="file"], textarea').count().catch(() => 0))) { out.motivo = 'apply no lleva a un form'; }
        const t2 = await pageText(page);
        if (t2.length > 500) out.jd_text = t2.replace(/\n{3,}/g, '\n\n').slice(0, 12000);
        ok = await ensureForm(page, page.url(), detectAts(page.url()), log);
      }
    }
    if (!ok) { out.motivo = 'form no detectado (login, iframe, bot-block o cerrado)'; }
    else {
      out.vivo = true;
      out.form_url = page.url();
      out.fields = await extractFields(page);
      // captura del form: Claude la mira (Read) cuando un campo es ambiguo, antes de preguntar
      try {
        const dir = join(REPO_ROOT, 'app', 'data', 'inv'); mkdirSync(dir, { recursive: true });
        out.screenshot = join(dir, createHash('md5').update(url).digest('hex').slice(0, 12) + '.png');
        await page.screenshot({ path: out.screenshot, fullPage: true });
      } catch { out.screenshot = ''; }
      out.captcha = await detectCaptcha(page);
      out.has_file = await page.locator('input[type="file"]').count().then((n) => n > 0).catch(() => false);
    }
  }
} catch (e) {
  out.motivo = `error: ${String(e.message || e).slice(0, 200)}`;
} finally {
  await browser.close().catch(() => {});
}
console.log(JSON.stringify(out));
