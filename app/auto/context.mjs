// context.mjs — servicio de contexto del workflow v2: UNA fuente lógica de verdad sobre el candidato, con procedencia,
// estado (verified | unverified | disputed | draft) y qualifiers. No migra la bio a JSON: la indexa en caliente.
//   const ctx = loadContext({ cvFile });  ctx.index() → lo que ve el planner;  ctx.resolve(fieldPlan) → lo que ve el writer.
// Fuentes (ver WORKFLOW.md §fuentes): bio EN (verified), experiencia-verificada (verified, detalle), anecdotas (correcciones
// del candidato = máxima autoridad), perspectivas (approved | draft), intereses-motivaciones; el portfolio NO (derivado público),
// voz-gpt (framing, no evidencia), CV elegido. app/config/evidence-overrides.json manda sobre todo lo anterior.
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT, CANDIDATE } from '../db.js';

const P = (...x) => join(REPO_ROOT, ...x);
const read = (p) => (existsSync(p) ? readFileSync(p, 'utf8') : '');
export const OVERRIDES = JSON.parse(read(P('app', 'config', 'evidence-overrides.json')));
const slug = (s) => s.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48);
const rx = (p) => new RegExp(p, 'i');

// quita lo que GPT no puede usar: links de memoria, emojis de nota, paths de archivos, notas de mantenimiento
export function scrub(t) {
  return t.replace(/\[\[([^\]]+)\]\]/g, '$1').replace(/[⚠️🔥✅🆕🖥️🗂️🖊️]/gu, '').replace(/`([^`]*)`/g, '$1')
    .split('\n').filter((l) => !/(^\*\*Cómo se mantiene|^Sincronizar|^Sources?:|pipeline\/|memoria-agente\/|perfil\/|\.md\b|\.html\b|originSessionId|node_type|^---$|^name:|^description:|^metadata:|^\s+type:)/.test(l)).join('\n')
    .replace(/\n{3,}/g, '\n\n').trim();
}
const stripFront = (t) => t.replace(/^---[\s\S]*?\n---\n/, '');
const claimsOf = (text) => {
  const bullets = text.split('\n').filter((l) => /^\s*[-*]\s+/.test(l)).map((l) => l.replace(/^\s*[-*]\s+/, '').replace(/\*\*/g, '').trim()).filter(Boolean);
  if (bullets.length) return bullets;
  const body = text.split('\n').filter((l) => !/^#/.test(l)).join(' ').replace(/\*\*/g, '').replace(/\s+/g, ' ').trim();
  return body ? body.match(/[^.!?]+[.!?]+(\s|$)|[^.!?]+$/g).map((s) => s.trim()).filter((s) => s.length > 20).reduce((acc, s) => { // chunks ≤ 500 chars
    if (acc.length && (acc[acc.length - 1] + ' ' + s).length < 500) acc[acc.length - 1] += ' ' + s; else acc.push(s); return acc; }, []) : [];
};
function sections(md, level) {
  const re = new RegExp(`^#{1,${level}}\\s+`, 'm'); const parts = md.split(re).filter((s) => s.trim());
  return parts.map((s) => { const nl = s.indexOf('\n'); return { title: (nl < 0 ? s : s.slice(0, nl)).replace(/\*\*/g, '').replace(/#+\s*$/, '').trim(), body: nl < 0 ? '' : s.slice(nl + 1).trim() }; });
}

function disputedFor(text) {
  for (const d of OVERRIDES.disputed_claims || []) if (rx(d.pattern).test(text) && !(d.exception_pattern && rx(d.exception_pattern).test(text))) return d.id;
  return null;
}
function mkItem({ id, kind, status, title, text, source, extraQualifiers = [] }) {
  const clean = scrub(text);
  const claims = claimsOf(clean).map((c, i) => { const dsp = disputedFor(c); return { id: `${id}.c${i + 1}`, text: c, status: dsp ? 'disputed' : status, disputed_id: dsp || undefined }; });
  const qualifiers = [...extraQualifiers, ...(OVERRIDES.qualifiers || []).filter((q) => rx(q.match).test(title + ' ' + clean)).map((q) => q.add)];
  const itemStatus = claims.length && claims.every((c) => c.status === 'disputed') ? 'disputed' : status;
  return { id, kind, status: itemStatus, title, text: clean, source, qualifiers, claims };
}

export function loadContext({ cvFile = 'cv-master-en' } = {}) {
  const items = [];
  const push = (it) => { if (it.text) items.push(it); };

  // 1) bio EN — evidencia verificada; "Facts to protect" → restricciones (framing), no evidencia
  const bio = read(P('perfil', 'bio-profesional-en.md'));
  let factsToProtect = '';
  for (const s of sections(bio, 3)) {
    if (/facts to protect/i.test(s.title)) { factsToProtect = scrub(s.body); continue; }
    if (s.title.toLowerCase().startsWith(CANDIDATE.toLowerCase()) || /timeline$/i.test(s.title) || !s.body) continue;
    if (/own products/i.test(s.title)) { // cada producto propio es un ítem
      const intro = s.body.split('\n').filter((l) => !/^\s*-/.test(l)).join('\n');
      for (const l of s.body.split('\n').filter((l) => /^\s*-\s+\*\*/.test(l))) {
        const name = (l.match(/\*\*([^*]+)\*\*/) || [])[1] || 'own-product';
        push(mkItem({ id: `ev-own-${slug(name.split(/[\s(/]/)[0])}`, kind: 'own_product', status: 'verified', title: `Own product: ${name}`, text: `${l}\n\n${intro}`, source: 'perfil/bio-profesional-en.md#Own products' }));
      }
      continue;
    }
    push(mkItem({ id: `ev-${slug(s.title)}`, kind: /summary|publications|people managed/i.test(s.title) ? 'profile' : 'professional_experience', status: 'verified', title: s.title, text: s.body, source: `perfil/bio-profesional-en.md#${s.title}` }));
  }
  // 2) experiencia-verificada — detalle verificado contra código (complementa la bio; misma autoridad)
  for (const s of sections(stripFront(read(P('memoria-agente', 'experiencia-verificada.md'))), 3)) {
    if (!s.body || !s.title || /^registro profundo|otros repos/i.test(s.title) || /^experiencia-verificada/i.test(s.title)) continue;
    push(mkItem({ id: `ev-xv-${slug(s.title)}`, kind: 'professional_experience_detail', status: 'verified', title: `Detail: ${s.title}`, text: s.body, source: `memoria-agente/experiencia-verificada.md#${s.title}` }));
  }
  // 3) anécdotas y correcciones del candidato — máxima autoridad
  sections(read(P('memoria-agente', 'anecdotas.md')), 2).filter((s) => /^\d{4}-\d{2}-\d{2}/.test(s.title)).forEach((s, i) =>
    push(mkItem({ id: `ans-${i + 1}`, kind: 'candidate_answer', status: 'verified', title: s.title, text: s.body, source: `memoria-agente/anecdotas.md#${s.title}`, extraQualifiers: ['candidate correction: overrides any other source'] })));
  // 4) perspectivas (approved | draft) e intereses
  for (const s of sections(read(P('perfil', 'professional-perspectives.md')), 2)) {
    if (!s.body || s.title.toLowerCase().startsWith(CANDIDATE.toLowerCase())) continue;
    const draft = /\[draft\]/i.test(s.title) || /\[draft\]/i.test(s.body.split('\n')[0]);
    push(mkItem({ id: `per-${slug(s.title)}`, kind: 'perspective', status: draft ? 'draft' : 'verified', title: s.title, text: s.body, source: `perfil/professional-perspectives.md#${s.title}` }));
  }
  stripFront(read(P('memoria-agente', 'intereses-motivaciones.md'))).split(/\n\s*\n/).map((p) => p.trim()).filter((p) => p.length > 80).forEach((p, i) =>
    push(mkItem({ id: `int-${i + 1}`, kind: 'interest', status: 'verified', title: (p.match(/\*\*([^*]{3,90})\*\*/) || [, `Interés ${i + 1}: ${p.slice(0, 60)}…`])[1], text: p, source: 'memoria-agente/intereses-motivaciones.md' })));
  // 5) portfolio/0*.html NO se indexa (decisión 2026-11-24): es un derivado público; sus hechos únicos ya se verificaron y viven en la bio.

  const framing = scrub(read(P('memoria-agente', 'voz-gpt.md')));
  const styleOnly = (OVERRIDES.style_only_sources || []).map((s) => ({ ...s, text: read(P(...s.path.split('/'))).trim() })).filter((s) => s.text);
  const byId = new Map(items.map((i) => [i.id, i]));
  const claimById = new Map(items.flatMap((i) => i.claims.map((c) => [c.id, { ...c, item: i.id }])));
  const cvText = read(P('perfil', 'cv', 'src', `${cvFile}.md`)) || read(P('perfil', 'cv', 'src', 'cv-master-en.md'));
  const eligible = (c) => c.status === 'verified';

  return {
    items, byId, claimById, framing, factsToProtect, styleOnly, cvFile, cvText, overrides: OVERRIDES,
    disputed: (OVERRIDES.disputed_claims || []).map((d) => ({ id: d.id, scope: d.scope, status: d.status })),
    has: (id) => byId.has(id) || claimById.has(id),
    // índice compacto para el planner: todo lo que existe, con estado explícito (lo no elegible se ve, marcado)
    index() {
      return items.map((i) => ({ id: i.id, kind: i.kind, status: i.status, title: i.title, qualifiers: i.qualifiers,
        ...(i.kind === 'perspective' || i.kind === 'interest' || i.kind === 'candidate_answer' ? { text: i.text.slice(0, 1200) } : {}),
        claims: i.claims.map((c) => ({ id: c.id, status: c.status === 'verified' ? undefined : c.status, text: c.text.slice(0, 420) })) }));
    },
    // lo que ve el writer: solo lo seleccionado por el plan, con qualifiers y claims completos (nunca disputados)
    resolve(fieldPlan) {
      const wanted = new Set(fieldPlan.claim_ids || []);
      const evidence = (fieldPlan.evidence_ids || []).map((id) => byId.get(id)).filter(Boolean).map((i) => ({
        id: i.id, title: i.title, status: i.status, qualifiers: i.qualifiers,
        claims: i.claims.filter((c) => eligible(c) && (!wanted.size || wanted.has(c.id) || !i.claims.some((k) => wanted.has(k.id)))).map((c) => ({ id: c.id, text: c.text })),
      })).filter((e) => e.claims.length);
      // claims sueltos cuyo ítem no está en evidence_ids
      for (const cid of wanted) { const c = claimById.get(cid); if (c && eligible(c) && !evidence.some((e) => e.id === c.item)) { const i = byId.get(c.item); evidence.push({ id: i.id, title: i.title, status: i.status, qualifiers: i.qualifiers, claims: [{ id: c.id, text: c.text }] }); } }
      const perspectives = (fieldPlan.perspective_ids || []).map((id) => byId.get(id)).filter((i) => i && i.status !== 'draft').map((i) => ({ id: i.id, title: i.title, text: i.text }));
      return { evidence, perspectives, constraints: factsToProtect, disputed: this.disputed, rejected: fieldPlan.rejected_evidence || [] };
    },
    validateIds(ids) { return (ids || []).filter((id) => !byId.has(id) && !claimById.has(id)); },
    blockedIds(ids) { return (ids || []).filter((id) => { const c = claimById.get(id) || byId.get(id); return c && c.status !== 'verified'; }); },
  };
}

// self-check: node app/auto/context.mjs
if (process.argv[1] && process.argv[1].endsWith('context.mjs')) {
  const ctx = loadContext({});
  const byStatus = {}; for (const i of ctx.items) byStatus[i.status] = (byStatus[i.status] || 0) + 1;
  const dsp = ctx.items.flatMap((i) => i.claims).filter((c) => c.status === 'disputed');
  console.log(`${ctx.items.length} ítems`, byStatus, `· ${ctx.items.reduce((n, i) => n + i.claims.length, 0)} claims · ${dsp.length} disputados`);
  for (const c of dsp) console.log('  DISPUTED', c.id, '→', c.text.slice(0, 110));
  console.log(ctx.items.map((i) => `${i.id} [${i.status}] ${i.title}`).join('\n'));
}
