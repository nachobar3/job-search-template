// plan.mjs — plan de llenado: {ref, action, value} por campo.
//   planFromAnswers: desde las respuestas ya guardadas en la DB (mock aprobado) si los refs/labels coinciden.
//   planWithClaude : Claude (sonnet) interpreta el inventario y decide cada campo (se usa al armar el mock y como fallback).
import { spawn } from 'node:child_process';
import { REPO_ROOT } from '../db.js';

// answers: filas de `answers` con field_ref, field_type, pregunta(label), v_final. fields: inventario actual.
// Devuelve null si algún ref no coincide con su label (el form cambió) → el caller re-planifica con Claude.
export function planFromAnswers(answers, fields) {
  const byRef = new Map(fields.map((f) => [f.ref, f]));
  const plan = [];
  for (const a of answers) {
    if (a.field_ref == null) continue;
    const f = byRef.get(a.field_ref);
    if (!f) return null;
    const lbl = (x) => (x || '').split(' → ')[0].trim().slice(0, 60).toLowerCase(); // "label → opción" se guarda así en answers
    const isCover = (f.type || '').toLowerCase() === 'file' && /cover/i.test(a.pregunta || '');
    if (!isCover && lbl(f.label || f.optionLabel) !== lbl(a.pregunta) && lbl(f.optionLabel) !== lbl(a.pregunta)) return null;
    if (!a.v_final) { plan.push({ ref: a.field_ref, action: 'skip' }); continue; }
    const t = (a.field_type || f.type || '').toLowerCase();
    const action = t === 'file' ? 'cover' : t === 'radio' || t === 'checkbox' ? 'check' : t.startsWith('select') ? 'select' : 'fill';
    plan.push({ ref: a.field_ref, action, value: a.v_final });
  }
  return plan;
}

// Llama a `claude -p` para que interprete el inventario y devuelva un plan JSON.
export function planWithClaude(fields, ctx) {
  const sys = `Sos un asistente que llena formularios de postulación laboral. Te paso el INVENTARIO de campos de un form (cada uno con "ref", tipo, label, y opciones si es select/radio) y los DATOS del candidato. Devolvé SOLO un JSON entre ===BEGIN=== y ===END===: {"plan":[{"ref":N,"action":"fill|check|select|skip","value":"..."}]}.
REGLAS:
- Llená datos fijos (nombre completo, email, teléfono, LinkedIn, GitHub, portfolio, ciudad, país) en el campo que corresponda por su label.
- Llená las RESPUESTAS de texto libre en el textarea cuyo label matchee la pregunta. Copiá el texto EXACTO, sin reescribir.
- Preguntas personales, de screening, EEOC y consentimientos: DECIDILAS vos con "decisiones" del candidato (claves descriptivas; matcheá por sentido con el label) y con lo razonable para un candidato argentino, senior, remoto: Hispanic/Latino = Yes; consentimientos de contacto (SMS/WhatsApp/email sobre la postulación) = Yes; términos/privacidad = aceptar; autorizado a trabajar en Argentina = Yes; sponsorship = No; español = Native; inglés = Advanced; "cómo nos conociste" = la opción tipo LinkedIn/job board; "¿conocés a alguien?" = No; "if someone referred you / referral name" = NADIE lo refirió → action "skip" (dejar en blanco, nunca "ask"); notice period = inmediato; relocation = No; viajar = ocasionalmente sí; remoto = Yes. Para radios/selects elegí la opción existente más cercana (action "check" sobre el ref de la opción, o "select" con el texto exacto).
- Si una pregunta personal NO se puede decidir razonablemente (ej. género si no está en decisiones, una pregunta subjetiva específica de la empresa, disponibilidad para una fecha concreta, un rango salarial que no te di), NO inventes: devolvé {"ref":N,"action":"ask","question":"<pregunta corta y puntual para el candidato, en español, diciendo para qué campo es>"}.
- Salario: solo si te lo doy (campo "salario" del candidato); si el form lo pide y no lo tenés, action "ask".
- Para select, "value" = el texto exacto de la opción. Para fill, "value" = el texto. Para check de una opción de radio/checkbox, no hace falta value. EXCEPCIÓN: un checkbox único cuyo label es una pregunta sí/no (control "Yes/No" de Ashby, optionLabel "on") se responde SIEMPRE con action "check" y value "Yes" o "No" (nunca skip: el form exige elegir).
- Si un campo no matchea ningún dato ni ninguna decisión y no es obligatorio, salteralo ("skip").
- Si un campo tiene label vacío o ambiguo y hay "captura" en los datos, LEÉ esa imagen (herramienta Read) para ver qué dice el form al lado de ese campo, y decidí con eso. Preguntá al candidato SOLO si ni con la captura se entiende.`;
  const payload = { candidato: ctx.profile, respuestas: ctx.answers, campos: fields, captura: ctx.screenshot || null };
  const prompt = `DATOS Y CAMPOS:\n${JSON.stringify(payload, null, 1)}`;
  return new Promise((resolve) => {
    const child = spawn('claude', ['-p', prompt, '--model', 'sonnet', '--append-system-prompt', sys, '--dangerously-skip-permissions', '--max-turns', '8'], { cwd: REPO_ROOT });
    let out = '', err = '';
    const to = setTimeout(() => { try { child.kill('SIGKILL'); } catch {} }, 140000);
    child.stdin.end();
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.on('close', () => {
      clearTimeout(to);
      const m = out.match(/===BEGIN===\s*([\s\S]*?)\s*===END===/);
      const raw = (m ? m[1] : out).trim();
      try { const j = JSON.parse(raw); resolve({ ok: true, plan: j.plan || [] }); }
      catch { resolve({ ok: false, error: ((err.trim() || 'plan no parseable') + ' | out: ' + out.slice(0, 200)).slice(0, 500) }); }
    });
    child.on('error', (e) => { clearTimeout(to); resolve({ ok: false, error: String(e.message || e) }); });
  });
}

