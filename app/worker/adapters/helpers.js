// helpers.js — utilidades compartidas de los adaptadores.

// Rellena el primer selector que exista y esté visible. Devuelve true si llenó.
export async function tryFill(page, selectors, value) {
  if (value == null || value === '') return false;
  for (const sel of [].concat(selectors)) {
    const el = page.locator(sel).first();
    if (await el.count().catch(() => 0)) {
      try { await el.fill(String(value), { timeout: 4000 }); return true; } catch { /* siguiente */ }
    }
  }
  return false;
}

// Click en el primer selector que exista.
export async function tryClick(page, selectors) {
  for (const sel of [].concat(selectors)) {
    const el = page.locator(sel).first();
    if (await el.count().catch(() => 0)) {
      try { await el.click({ timeout: 4000 }); return true; } catch { /* siguiente */ }
    }
  }
  return false;
}

// Sube un archivo al primer input[type=file] que matchee.
export async function tryUpload(page, selectors, filePath) {
  for (const sel of [].concat(selectors)) {
    const el = page.locator(sel).first();
    if (await el.count().catch(() => 0)) {
      try { await el.setInputFiles(filePath, { timeout: 5000 }); return true; } catch { /* siguiente */ }
    }
  }
  return false;
}

// Busca un input/textarea cuyo <label> contenga `text` (case-insensitive) y lo llena.
export async function fillByLabel(page, text, value) {
  if (value == null || value === '') return false;
  try {
    const field = page.getByLabel(new RegExp(text, 'i')).first();
    if (await field.count()) { await field.fill(String(value), { timeout: 4000 }); return true; }
  } catch { /* fallthrough */ }
  return false;
}
