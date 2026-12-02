// greenhouse.js — adaptador para forms de Greenhouse (job-boards.greenhouse.io + embeds).
import { tryFill, tryClick, tryUpload, fillByLabel } from './helpers.js';

export default {
  async fill(page, { profile, answers, cvPath, log }) {
    const done = {};
    done.first = await tryFill(page, ['#first_name', 'input[name="first_name"]', 'input[autocomplete="given-name"]'], profile.nombre);
    done.last = await tryFill(page, ['#last_name', 'input[name="last_name"]', 'input[autocomplete="family-name"]'], profile.apellido);
    done.email = await tryFill(page, ['#email', 'input[name="email"]', 'input[type="email"]'], profile.email);
    done.phone = await tryFill(page, ['#phone', 'input[name="phone"]', 'input[type="tel"]'], profile.telefono);

    // CV
    if (cvPath) done.cv = await tryUpload(page, ['input[type="file"][id*="resume" i]', 'input[type="file"]'], cvPath);

    // Cover letter: en Greenhouse suele haber "Enter manually" que revela un textarea.
    await tryClick(page, ['button:has-text("Enter manually")', 'button:has-text("Escribir")', 'a:has-text("Enter manually")']);
    const cover = answers.cover_letter || answers['Cover letter'] || answers['Cover Letter'];
    done.cover = await tryFill(page, ['#cover_letter_text', 'textarea[name*="cover" i]', 'textarea[id*="cover" i]'], cover);

    // Campos comunes por label (linkedin, website, ubicación).
    done.linkedin = await fillByLabel(page, 'linkedin', profile.linkedin);
    done.website = await fillByLabel(page, 'website|portfolio', profile.portfolio);
    done.city = await fillByLabel(page, 'city.*reside|what city', profile.ciudad);
    done.country = await fillByLabel(page, 'country.*reside|what country', profile.pais);

    // Otras respuestas de texto libre → por label con la pregunta.
    for (const [key, val] of Object.entries(answers)) {
      if (['cover_letter', 'Cover letter', 'Cover Letter'].includes(key)) continue;
      const ok = await fillByLabel(page, key.slice(0, 40), val);
      if (ok) done[key] = true;
    }

    log('gh_fields', done);
    return done;
  },

  async submit(page, { log }) {
    const ok = await tryClick(page, ['#submit_app', 'button:has-text("Submit Application")', 'button[type="submit"]', 'input[type="submit"]']);
    log('gh_submit', { clicked: ok });
    return ok;
  },
};
