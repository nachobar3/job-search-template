// facts.mjs — resolver factual determinista (spec §9): años de experiencia desde intervalos verificables
// (app/config/evidence-overrides.json → intervals), unión de solapamientos, redondeo conservador, nunca inventar meses.
//   yearsOf('python', '2026-11-24') → { years: 5.9, floor: 5, precision: 'year', spans: [...], note }
//   resolveFactual(field, asOf) → { status: 'resolved'|'needs_candidate_input'|'needs_human_review', texto, fact_key, detail }
import { OVERRIDES } from './context.mjs';

const INT = OVERRIDES.intervals || {};
const ALIAS = OVERRIDES.interval_aliases || {};
const ym = (s) => { const [y, m] = s.split('-').map(Number); return y * 12 + (m || 1) - 1; };

export function mergeSpans(spans, asOf) {
  const end = ym(asOf.slice(0, 7));
  const list = spans.map(([a, b]) => [ym(a), b ? ym(b) : end]).filter(([a, b]) => b >= a).sort((x, y) => x[0] - y[0]);
  const out = [];
  for (const s of list) { const last = out[out.length - 1]; if (last && s[0] <= last[1]) last[1] = Math.max(last[1], s[1]); else out.push([...s]); }
  return out;
}

export function yearsOf(key, asOf = new Date().toISOString().slice(0, 10)) {
  const k = INT[key] ? key : ALIAS[key?.toLowerCase?.()];
  const def = INT[k];
  if (!def) return null;
  if (def.value != null) return { key: k, label: def.label, value: def.value, precision: 'exact', note: def.note };
  if (!def.spans?.length) return { key: k, label: def.label, years: null, precision: def.precision || 'unknown', note: def.note };
  const merged = mergeSpans(def.spans, asOf);
  const months = merged.reduce((n, [a, b]) => n + (b - a + 1), 0);
  const years = Math.round((months / 12) * 10) / 10;
  return { key: k, label: def.label, years, floor: Math.floor(months / 12), months, precision: def.precision || 'month', note: def.note, spans: def.spans };
}

// qué sujeto pregunta el campo ("How many years of Python experience?") → key de intervalo
export function subjectOf(label = '') {
  const l = label.toLowerCase();
  const keys = Object.keys(ALIAS).sort((a, b) => b.length - a.length); // alias más largo primero; los genéricos (carrera total) al final
  for (const a of keys) if (l.includes(a)) return ALIAS[a];
  // carrera total SOLO cuando el label no nombra ningún otro tema ("years of professional experience"); si nombra un tema
  // desconocido (data platforms, client-facing…) no se extrapola: se pregunta
  if (/^\W*(how many |cu[aá]ntos )?(years|años)( of| de)? (professional |work |total |overall |profesional |laboral )?(experience|experiencia)( do you have| ten[eé]s| in total)?[\s?*.]*$/i.test(l.trim())) return 'career_total';
  return null;
}
const ASKS_YEARS = /(how many|cu[aá]ntos) (years|años)|years? of (experience|exp)|años de experiencia|years with|years in|experience \(years\)|\byears\b.*\?/i;

// Elige la opción de un select/radio que contiene el valor (conservador: la que cubre el piso). null si no se puede.
export function pickOption(years, options = []) {
  const v = Math.floor(years);
  for (const o of options) {
    const nums = (String(o).match(/\d+/g) || []).map(Number);
    if (!nums.length) continue;
    if (/\+|more|más|or more|over/i.test(o) && nums.length === 1 && v >= nums[0]) return o;
    if (/less|under|menos|fewer/i.test(o) && nums.length === 1 && v < nums[0]) return o;
    if (nums.length >= 2 && v >= nums[0] && v <= nums[1]) return o;
    if (nums.length === 1 && v === nums[0]) return o;
  }
  return null;
}

// datos fijos del perfil (profile.json → decisiones) por etiqueta del campo. Devuelve {value, key} o null.
const FIXED = [
  [/english|ingl[eé]s/i, 'english_level'], [/spanish|español|castellano/i, 'spanish_level'], [/notice period|availability|disponibilidad|start date|cu[aá]ndo pod/i, 'notice_period'],
  [/relocat|reubic/i, 'willing_to_relocate'], [/travel|viaj/i, 'willing_to_travel'], [/remote|remoto/i, 'remote_ok'], [/sponsor|visa/i, 'requires_visa_sponsorship'],
  [/authori[sz]ed to work|work authori|permiso de trabajo/i, 'work_authorization_argentina'], [/pronoun/i, 'preferred_pronouns'], [/how did you (hear|find)|c[oó]mo (nos )?conociste/i, 'how_did_you_hear'],
  [/referr|refer[ií]/i, 'referral_who_referred_you'], [/know anyone|conoc[eé]s a alguien/i, 'know_anyone_at_company'],
];
export function resolveFixed(label = '', fixed = {}) {
  const defaults = fixed?.defaults || fixed || {};
  for (const [rx, key] of FIXED) if (rx.test(label) && defaults[key]) return { key, value: String(defaults[key]) };
  return null;
}
// elige la opción que contiene el valor fijo (ej. "C1" / "Advanced"); null si no hay opciones o ninguna calza
export function matchOption(value, options = []) {
  const toks = String(value).toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length > 1);
  return options.find((o) => toks.some((t) => String(o).toLowerCase().includes(t))) || null;
}

export function resolveFactual(field, asOf, fixed = null) {
  const label = field.label || '';
  const fx = resolveFixed(label, fixed);
  if (fx) {
    if (/blanco|blank/i.test(fx.value)) return { status: 'resolved', fact_key: fx.key, texto: '', detail: 'dato fijo: dejar en blanco' };
    const opt = field.options?.length ? matchOption(fx.value, field.options) : null;
    if (field.options?.length && !opt) return { status: 'needs_human_review', fact_key: fx.key, texto: fx.value, detail: `dato conocido (${fx.value}) pero ninguna opción capturada coincide: ${field.options.join(' | ')}` };
    return { status: 'resolved', fact_key: fx.key, texto: opt || fx.value, detail: field.options?.length ? 'dato fijo → opción' : 'dato fijo del perfil (si el form tiene opciones no capturadas, el agente de llenado elige la más cercana)' };
  }
  if (!ASKS_YEARS.test(label)) return { status: 'needs_human_review', detail: 'no es una pregunta de años; sin resolver determinista' };
  // años "lanzando/en producción/shipped": el intervalo de agentes mide experiencia construyendo, no lanzamientos; se pide el dato
  if (/production|launch|ship|deploy|live/i.test(label)) return { status: 'needs_candidate_input', question: `¿Cuántos años pongo en "${label}"? Distingo entre construir algo pensado para producción y lanzarlo efectivamente; no lo infiero de los intervalos. Decime el número que querés declarar.`, detail: 'lanzamiento a producción: no se infiere del intervalo de agentes' };
  const key = subjectOf(label);
  if (!key) return { status: 'needs_candidate_input', question: `¿Cuántos años de experiencia respondo en "${label}"? (no tengo un período verificable para ese tema)`, detail: 'sujeto no mapeado a un intervalo' };
  const y = yearsOf(key, asOf);
  if (!y || y.years == null) return { status: 'needs_candidate_input', fact_key: key, question: `¿Cuántos años de experiencia respondo en "${label}"? (${y?.note || 'sin período verificable'})`, detail: y };
  if (y.precision === 'approx' && !(field.options?.length)) return { status: 'needs_candidate_input', fact_key: key, question: `¿Cuántos años pongo en "${label}"? Mi cálculo aproximado da ${y.floor} (${y.label}; ${y.note || 'fecha de inicio aproximada'}). Confirmá el número.`, detail: y };
  if (field.options?.length) {
    const opt = pickOption(y.floor, field.options);
    return opt ? { status: 'resolved', fact_key: key, texto: opt, detail: y } : { status: 'needs_human_review', fact_key: key, detail: { ...y, options: field.options, motivo: 'ninguna opción cubre el valor calculado' } };
  }
  return { status: 'resolved', fact_key: key, texto: String(y.floor), detail: y };
}

// resumen para el plan de llenado (planWithClaude): que no adivine años
export function factsSummary(asOf) {
  return Object.keys(INT).filter((k) => !k.startsWith('_')).map((k) => yearsOf(k, asOf)).filter(Boolean)
    .map((y) => y.value != null ? `${y.label}: ${y.value}` : y.years == null ? `${y.label}: unknown (${y.note || 'do not claim'})` : `${y.label}: ${y.floor} years${y.precision === 'approx' ? ' (approx., confirm with candidate if exact number required)' : ''}`);
}

// self-check: node app/auto/facts.mjs
if (process.argv[1] && process.argv[1].endsWith('facts.mjs')) {
  const assert = (await import('node:assert')).default;
  const asOf = '2026-11-24';
  assert.equal(yearsOf('python', asOf).floor, 5);
  assert.equal(yearsOf('career_total', asOf).floor, 18);
  assert.equal(mergeSpans([['2024-01', '2025-06'], ['2025-01', '2026-08']], asOf).length, 1); // solapados → uno
  assert.equal(yearsOf('crypto_professional', asOf).floor, 2); // 3 meses 2019 + 2024-01..2026-08 ≈ 2.9 → piso 2
  assert.equal(yearsOf('typescript', asOf).years, null);
  assert.equal(resolveFactual({ label: 'How many years of Python experience do you have?' }, asOf).texto, '5');
  assert.equal(resolveFactual({ label: 'How many years of professional experience do you have?' }, asOf).texto, '18');
  assert.equal(resolveFactual({ label: 'How many years of experience do you have utilizing data and analytics platforms (Databricks, SQL)?' }, asOf).status, 'needs_candidate_input', 'tema desconocido: no se extrapola a la carrera');
  assert.equal(resolveFactual({ label: 'How many years of experience working in client-facing consulting or directly managing enterprise stakeholders?' }, asOf).status, 'needs_candidate_input');
  assert.equal(resolveFactual({ label: 'Years of experience with TypeScript?' }, asOf).status, 'needs_candidate_input');
  assert.equal(resolveFactual({ label: 'Years of experience building LLM agents?' }, asOf).status, 'needs_candidate_input'); // approx sin opciones → pedir
  assert.equal(resolveFactual({ label: 'Years of experience with payments', options: ['0-2', '3-5', '5+'] }, asOf).texto, '3-5'); // ambiguo (5 cae en los dos): el bucket conservador
  assert.equal(pickOption(5, ['Less than 3 years', '3-5 years', 'More than 5 years']), '3-5 years'); // conservador: 5.9 → 5 → "3-5"
  console.log('facts ok', factsSummary(asOf).slice(0, 4));
}
