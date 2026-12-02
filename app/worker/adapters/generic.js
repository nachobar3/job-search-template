// generic.js — fallback heurístico para ATS sin adaptador propio.
// Llena por atributos/label comunes. Menos confiable: siempre DRY-RUN la primera vez.
import { tryFill, tryClick, tryUpload, fillByLabel } from './helpers.js';

export default {
  async fill(page, { profile, answers, cvPath, log }) {
    const done = {};
    done.first = await tryFill(page, ['input[name*="first" i]', 'input[autocomplete="given-name"]'], profile.nombre)
      || await fillByLabel(page, 'first name|nombre', profile.nombre);
    done.last = await tryFill(page, ['input[name*="last" i]', 'input[autocomplete="family-name"]'], profile.apellido)
      || await fillByLabel(page, 'last name|apellido', profile.apellido);
    done.email = await tryFill(page, ['input[type="email"]', 'input[name*="email" i]'], profile.email)
      || await fillByLabel(page, 'email|correo', profile.email);
    done.phone = await tryFill(page, ['input[type="tel"]', 'input[name*="phone" i]'], profile.telefono)
      || await fillByLabel(page, 'phone|tel', profile.telefono);
    done.linkedin = await fillByLabel(page, 'linkedin', profile.linkedin);
    done.website = await fillByLabel(page, 'website|portfolio', profile.portfolio);
    if (cvPath) done.cv = await tryUpload(page, ['input[type="file"]'], cvPath);

    for (const [key, val] of Object.entries(answers)) {
      const ok = await fillByLabel(page, key.slice(0, 40), val)
        || await tryFill(page, [`textarea[name*="${key.slice(0, 12)}" i]`], val);
      if (ok) done[key] = true;
    }
    log('generic_fields', done);
    return done;
  },

  async submit(page, { log }) {
    const ok = await tryClick(page, ['button[type="submit"]', 'input[type="submit"]', 'button:has-text("Submit")', 'button:has-text("Enviar")']);
    log('generic_submit', { clicked: ok });
    return ok;
  },
};
