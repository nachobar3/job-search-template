// classify.mjs — clasifica cada campo del inventario del form:
//   profile    → dato fijo de Ignacio (se llena directo desde config/profile.json)
//   personal   → decisión personal/EEOC/consentimiento: NO se responde, se lista para Ignacio
//   desarrollo → pregunta abierta: la escribe GPT con el pack
//   screening  → radio/select/checkbox factual: lo resuelve el plan de llenado de Claude (fill.js)
//   skip       → file (CV se sube aparte), hidden, etc.
const RX = {
  personal: /gender|género|genero|race|ethnic|hispanic|latino|veteran|disabilit|discapacidad|pronoun|sexual|orientation|diversity|diversidad|eeo|consent|consentimiento|gdpr|privacy|privacidad|how did you hear|cómo nos conociste|como nos conociste|referr|know anyone|conoc[eé]s a alguien|relocat|reubic|travel|viajar|on[- ]?site|office|oficina|background check|antecedentes|cv\.lab|t&c|terms|you agree|acept[oa]|i agree|privacy policy/i,
  salary: /salary|salario|compensation|compensaci[oó]n|pretensi[oó]n|expectation|expectativa|remuneraci/i,
  profile: /^(first|last|full)?\s*name|nombre|apellido|^e-?mail|correo|phone|tel[eé]fono|linkedin|portfolio|website|sitio|github|city|ciudad|location|ubicaci[oó]n|country|pa[ií]s|current (company|title)|empresa actual|cargo actual|pronouns?$/i,
};
export function classify(f) {
  const label = (f.label || f.name || '').trim();
  const t = (f.type || '').toLowerCase();
  if (t === 'file') return /cover|carta|motivation|letter/i.test(label) ? 'cover_file' : 'skip';
  if (['hidden', 'submit', 'button'].includes(t)) return 'skip';
  if (RX.personal.test(label)) return 'personal';
  if (RX.salary.test(label)) return 'salary';
  if (t === 'textarea') return 'desarrollo';
  if (['radio', 'checkbox', 'select', 'select-one'].includes(t) || (f.options && f.options.length)) return 'screening';
  if (RX.profile.test(label) || ['email', 'tel', 'url'].includes(t)) return 'profile';
  // texto corto con pregunta abierta (ej. "Why us?" en input text): si parece pregunta, es desarrollo
  if (/\?|describe|explain|tell us|cont[aá]|por qu[eé]|why|what|how|experience|experiencia/i.test(label) && label.length > 12) return 'desarrollo';
  return 'profile';
}
export function classifyAll(fields) {
  return fields.map((f) => ({ ...f, clase: classify(f) }));
}
// self-check: node app/auto/classify.mjs
if (process.argv[1] && process.argv[1].endsWith('classify.mjs')) {
  const assert = (await import('node:assert')).default;
  assert.equal(classify({ type: 'text', label: 'First name' }), 'profile');
  assert.equal(classify({ type: 'textarea', label: 'Why do you want to work here?' }), 'desarrollo');
  assert.equal(classify({ type: 'text', label: 'Describe your experience with payments' }), 'desarrollo');
  assert.equal(classify({ type: 'select', label: 'Gender', options: ['M', 'F'] }), 'personal');
  assert.equal(classify({ type: 'radio', label: 'Are you authorized to work in Argentina?' }), 'screening');
  assert.equal(classify({ type: 'text', label: 'Salary expectations (USD/month)' }), 'salary');
  assert.equal(classify({ type: 'select', label: 'Years of experience', options: ['1', '2'] }), 'screening');
  assert.equal(classify({ type: 'file', label: 'Resume' }), 'skip');
  assert.equal(classify({ type: 'file', label: 'Cover Letter' }), 'cover_file');
  console.log('classify ok');
}
