// ashby.js — adaptador para forms de Ashby (jobs.ashbyhq.com).
// Particularidades de Ashby:
//  - El form vive en <postingUrl>/application, NO en la página del aviso. Por eso `formUrl`.
//  - Usa un ÚNICO campo "Name" (input[name="_systemfield_name"]), no first/last separados.
//  - Email = _systemfield_email; Resume = input[type=file] (_systemfield_resume).
//  - Phone/LinkedIn/preguntas custom son campos con id UUID → se llenan por <label>.
//  - Los radios/checkboxes de screening (work-auth, sponsorship, oficina/remoto, viajar,
//    consentimiento) son DECISIÓN de Ignacio → NO se tocan; los revisa/clickea él.
import { tryFill, tryClick, tryUpload, fillByLabel } from './helpers.js';

// La página del aviso no tiene form; el form está en /application.
function formUrl(url = '') {
  const clean = url.split('#')[0].split('?')[0].replace(/\/$/, '');
  return /\/application$/.test(clean) ? clean : `${clean}/application`;
}

export default {
  formUrl,

  async fill(page, { profile, answers, cvPath, log }) {
    const done = {};
    // Nombre completo en un solo campo.
    const fullName = `${profile.nombre} ${profile.apellido}`.trim();
    done.name = await tryFill(page, ['input[name="_systemfield_name"]', 'input[aria-label="Name" i]'], fullName)
      || await fillByLabel(page, '^name$|full name', fullName);
    done.email = await tryFill(page, ['input[name="_systemfield_email"]', 'input[type="email"]'], profile.email)
      || await fillByLabel(page, 'email', profile.email);
    done.phone = await tryFill(page, ['input[type="tel"]'], profile.telefono)
      || await fillByLabel(page, 'phone|tel', profile.telefono);
    done.linkedin = await fillByLabel(page, 'linkedin', profile.linkedin);
    done.website = await fillByLabel(page, 'website|portfolio', profile.portfolio);

    // CV
    if (cvPath) done.cv = await tryUpload(page, ['input[type="file"]'], cvPath);

    // Respuestas de texto libre → por el texto de la pregunta (label del textarea).
    // fill.js mapea cada respuesta tanto por `tipo` como por `pregunta`; usamos la pregunta
    // (más específica) y evitamos las claves de tipo genéricas para no llenar dos veces.
    const tipos = new Set(['cover_letter', 'Cover letter', 'Cover Letter', 'experiencia', 'why_company', 'otro']);
    for (const [key, val] of Object.entries(answers)) {
      if (tipos.has(key) || !val) continue;
      const ok = await fillByLabel(page, key.slice(0, 40), val);
      if (ok) done[key] = true;
    }

    log('ashby_fields', done);
    return done;
  },

  async submit(page, { log }) {
    const ok = await tryClick(page, [
      'button:has-text("Submit Application")',
      'button:has-text("Submit application")',
      'button[type="submit"]',
    ]);
    log('ashby_submit', { clicked: ok });
    return ok;
  },
};
