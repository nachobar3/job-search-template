// page.mjs — funciones de página compartidas por fill.js (llenar) e inventory.mjs (inventariar sin llenar).
import { adapters } from './adapters/index.js';

// Marcadores de "puesto cerrado" por plataforma (ver memoria job-liveness-verification-method).
export const closedMarkers = [
  /closed job|no longer accepting applications/i,          // getonbrd
  /this job opening is no longer available/i,              // remoterocketship
  /this job is no longer (available|accepting)/i,
  /the job you are looking for (is no longer|could not be found)/i,
  /position has been filled|esta b[uú]squeda (fue|est[aá]) cerrad/i,
  /job not found|404/i,
];
export async function pageText(page) {
  return page.evaluate(() => document.body?.innerText || '').catch(() => '');
}

// ¿Hay un captcha que REQUIERA acción humana (desafío visible)? El badge de reCAPTCHA invisible (Greenhouse) no cuenta:
// ese se resuelve solo al hacer click en Submit. Si tras el submit aparece el desafío de imágenes, ahí sí frenamos.
export async function detectCaptcha(page) {
  return page.evaluate(() => {
    const visible = (el) => { if (!el) return false; const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return r.width > 30 && r.height > 30 && cs.visibility !== 'hidden' && cs.display !== 'none' && cs.opacity !== '0'; };
    // desafío de reCAPTCHA (bframe) o checkbox "No soy un robot" (anchor) visibles; hCaptcha / Turnstile visibles
    const ifr = [...document.querySelectorAll('iframe[src*="recaptcha"], iframe[src*="hcaptcha"], iframe[src*="turnstile"], iframe[src*="challenges.cloudflare"]')];
    if (ifr.some((f) => visible(f) && !f.closest('.grecaptcha-badge'))) return true;
    const w = [...document.querySelectorAll('.g-recaptcha, .h-captcha, .cf-turnstile, [data-sitekey]')];
    return w.some((x) => visible(x) && !x.closest('.grecaptcha-badge'));
  }).catch(() => false);
}

export async function waitForForm(page) {
  const sel = 'form input:visible, form textarea:visible, input[type="email"]:visible, input[type="text"]:visible, textarea:visible';
  try { await page.locator(sel).first().waitFor({ state: 'visible', timeout: 20000 }); return true; }
  catch { return false; }
}

// Navega al form real. Muchos ATS tienen el form en una URL distinta a la del aviso
// (Ashby: /application) o detrás de un botón "Apply". Probamos variantes hasta ver campos.
export async function ensureForm(page, url, ats, log) {
  const adapter = adapters[ats];
  const candidates = [];
  if (adapter && adapter.formUrl) candidates.push(adapter.formUrl(url));
  // Teamtailor (dominio propio, ej. work.belo.app/jobs/717282-slug): el aviso trae un input de email (talent pool) que engaña a waitForForm; el form real es /applications/new
  if (/\/jobs\/\d{4,}-[\w-]+\/?$/.test(url)) candidates.push(url.replace(/\/$/, '') + '/applications/new');
  candidates.push(url);
  if (!/\/application$/.test(url)) candidates.push(url.replace(/\/$/, '') + '/application');
  for (const c of [...new Set(candidates)]) {
    log('nav', { url: c, ats });
    try { await page.goto(c, { waitUntil: 'domcontentloaded', timeout: 60000 }); } catch { continue; }
    if (await waitForForm(page)) return true;
    // por si el form está detrás de un botón "Apply"
    const applied = await page.locator('a:has-text("Apply"), button:has-text("Apply")').first()
      .click({ timeout: 3000 }).then(() => true).catch(() => false);
    if (applied && await waitForForm(page)) return true;
  }
  log('form_no_detectado', { aviso: 'no aparecieron campos (¿login, iframe, bot-block?)' });
  return false;
}

// Extrae un inventario compacto de campos del form, asignando data-fillref a cada control.
export async function extractFields(page) {
  const fields = await page.evaluate(() => {
    const labelFor = (el) => {
      if (el.id) { const l = document.querySelector(`label[for="${CSS.escape(el.id)}"]`); if (l && l.innerText.trim()) return l.innerText.trim().slice(0, 160); }
      const wrap = el.closest('label'); if (wrap && wrap.innerText.trim()) return wrap.innerText.trim().slice(0, 160);
      if (el.getAttribute('aria-label')) return el.getAttribute('aria-label').trim();
      const lb = el.getAttribute('aria-labelledby'); if (lb) { const t = lb.split(/\s+/).map((i) => document.getElementById(i)?.innerText || '').join(' ').trim(); if (t) return t.slice(0, 160); }
      // contenedor de "pregunta" del ATS (Ashby: _fieldEntry; Greenhouse/Lever: field/form-group/question): su primera línea es el label
      const fe = el.closest('[class*="fieldEntry" i], [class*="field-entry" i], [class*="form-group" i], [class*="question" i], [class*="field" i], fieldset');
      if (fe) {
        const l = fe.querySelector('label, legend, [class*="label" i]'); if (l && l.innerText.trim()) return l.innerText.trim().slice(0, 160);
        const first = (fe.innerText || '').trim().split('\n').map((x) => x.trim()).find((x) => x);
        if (first && (fe.innerText || '').length < 600) return first.slice(0, 160);
      }
      // último recurso: ancestro corto más cercano, primera línea
      for (let n = el.parentElement, i = 0; n && i < 4; n = n.parentElement, i++) {
        const txt = (n.innerText || '').trim(); if (!txt) continue; if (txt.length > 400) break;
        const first = txt.split('\n').map((x) => x.trim()).find((x) => x); if (first) return first.slice(0, 160);
      }
      return '';
    };
    const out = [];
    let ref = 0;
    const seenRadioGroup = {};
    document.querySelectorAll('input, textarea, select').forEach((el) => {
      const type = (el.type || el.tagName).toLowerCase();
      if (['hidden', 'submit', 'button'].includes(type)) return;
      if (el.offsetParent === null && type !== 'radio' && type !== 'checkbox' && type !== 'file') return; // invisible (los file suelen estar ocultos tras un botón)
      el.setAttribute('data-fillref', String(ref));
      let label = labelFor(el);
      // inputs de archivo: el <label> que los envuelve suele decir "Attach"/"Upload"; el id/name dice qué es (resume, cover_letter)
      if (type === 'file' && (!label || /^(attach|browse|upload|choose|select)( file)?$/i.test(label.trim()))) label = (el.id || el.name || '').replace(/[_-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()) || label;
      const item = { ref, type, label, name: el.name || '', required: el.required || el.getAttribute('aria-required') === 'true', role: el.getAttribute('role') || undefined };
      // texto de ayuda del campo ("in local currency", "indicate a range"): aria-describedby o el resto del contenedor sin el label
      if (['text', 'textarea', 'number', 'select'].includes(type)) {
        const db = el.getAttribute('aria-describedby');
        let desc = db ? db.split(/\s+/).map((i) => document.getElementById(i)?.innerText || '').join(' ') : '';
        if (!desc) {
          const fe = el.closest('[class*="fieldEntry" i], [class*="field-entry" i], [class*="form-group" i], [class*="question" i], [class*="field" i]');
          const txt = (fe?.innerText || '').trim();
          if (txt && txt.length < 600) desc = txt.split('\n').map((x) => x.trim()).filter((x) => x && x !== label && x !== el.value && !/^\*$/.test(x)).join(' ');
        }
        desc = desc.trim().slice(0, 300);
        if (desc && desc !== label) item.desc = desc;
      }
      const prev = out[out.length - 1];
      if (prev && prev.role === 'combobox' && !item.role && type === 'text' && prev.label === item.label) return; // espejo del combobox (Greenhouse)
      if (type === 'radio' || type === 'checkbox') {
        item.optionLabel = (el.closest('label')?.innerText || el.value || '').trim().slice(0, 120);
        item.group = el.name || '';
      }
      if (el.tagName === 'SELECT') item.options = [...el.options].map((o) => o.text.trim()).slice(0, 40);
      out.push(item);
      ref++;
    });
    return out;
  });
  // comboboxes (react-select): las opciones solo existen al abrir → abrir, leer, cerrar. Máx 12 por campo, 12 campos.
  let probed = 0;
  for (const f of fields) {
    if (f.role !== 'combobox' || probed >= 12) continue;
    probed++;
    try {
      const loc = page.locator(`[data-fillref="${f.ref}"]`).first();
      await loc.click({ timeout: 2000 });
      await page.waitForTimeout(400);
      const opts = await page.evaluate((ref) => {
        const el = document.querySelector(`[data-fillref="${ref}"]`);
        const id = el?.getAttribute('aria-controls') || el?.getAttribute('aria-owns');
        const root = (id && document.getElementById(id)) || document;
        return [...root.querySelectorAll('[role="option"]')].map((o) => o.innerText.trim()).filter(Boolean);
      }, f.ref);
      await page.keyboard.press('Escape').catch(() => {});
      await page.mouse.click(2, 2).catch(() => {}); // cerrar cualquier listbox colgado
      await page.waitForTimeout(150);
      if (opts.length && opts.length <= 40) f.options = opts.slice(0, 40);
      else if (opts.length > 40) f.options_hint = `lista larga (${opts.length}): tipear y elegir`;
    } catch { /* sin opciones */ }
  }
  return fields;
}

export async function uploadCV(page, cvPath) {
  const sel = ['input[type="file"][id*="resume" i]', 'input[type="file"][name*="resume" i]', 'input[type="file"]'];
  for (const s of sel) {
    const el = page.locator(s).first();
    if (await el.count().catch(() => 0)) {
      try { await el.setInputFiles(cvPath, { timeout: 5000 }); return true; } catch { /* siguiente */ }
    }
  }
  return false;
}

