// db.js — capa de datos sobre node:sqlite (integrado en Node >=22).
// Fuente de verdad de la app. Seed inicial desde pipeline/respuestas/*.json.
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { readdirSync, readFileSync, mkdirSync } from 'node:fs';

const __dirname = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = join(__dirname, '..');
const DATA_DIR = join(__dirname, 'data');
const DB_PATH = join(DATA_DIR, 'apps.db');
const RESPUESTAS_DIR = join(REPO_ROOT, 'pipeline', 'respuestas');
// identidad del candidato: app/config/profile.json es la única fuente; los prompts usan {{CANDIDATE}}
export const PROFILE = JSON.parse(readFileSync(join(REPO_ROOT, 'app', 'config', 'profile.json'), 'utf8'));
export const CANDIDATE = `${PROFILE.nombre} ${PROFILE.apellido}`.trim();
export const CANDIDATE_FILE = CANDIDATE.replace(/\s+/g, '_').normalize('NFKD').replace(/[\u0300-\u036f]/g, '') || 'Candidate';
export const personalize = (t) => String(t).replaceAll('{{CANDIDATE}}', CANDIDATE);

mkdirSync(DATA_DIR, { recursive: true });

export const ESTADOS = [
  'backlog', 'escrito', 'deslopeado', 'en_revision',
  // flujo automático (app/auto): inventariado → esperando_input|cv_pendiente → mock → aprobado → llenando → enviado|lleno_frenado
  'inventariado', 'esperando_input', 'rearmando', 'cv_pendiente', 'mock', 'rechazado', 'sin_form',
  'aprobado', 'llenando', 'lleno_frenado', 'enviado', 'error', 'cerrado',
];

export const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');

db.exec(`
CREATE TABLE IF NOT EXISTS postings (
  id INTEGER PRIMARY KEY,
  slug TEXT UNIQUE NOT NULL,
  empresa TEXT, rol TEXT, url TEXT, ats TEXT,
  salario_pedido TEXT, idioma TEXT, cv TEXT,
  estado TEXT NOT NULL DEFAULT 'en_revision',
  que_falta TEXT,
  company_brief TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS answers (
  id INTEGER PRIMARY KEY,
  posting_id INTEGER NOT NULL REFERENCES postings(id) ON DELETE CASCADE,
  pregunta TEXT, tipo TEXT,
  v1_writer TEXT, v_final TEXT,
  diag_gpt TEXT, diag_claude TEXT, notas_deslop TEXT,
  aprobado INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS flags (
  id INTEGER PRIMARY KEY,
  answer_id INTEGER NOT NULL REFERENCES answers(id) ON DELETE CASCADE,
  claim TEXT, duda TEXT, opciones TEXT,
  resolucion TEXT, resolved_at TEXT
);
CREATE TABLE IF NOT EXISTS field_map (
  posting_id INTEGER PRIMARY KEY REFERENCES postings(id) ON DELETE CASCADE,
  map TEXT
);
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY,
  posting_id INTEGER REFERENCES postings(id) ON DELETE CASCADE,
  type TEXT NOT NULL, payload TEXT,
  created_at TEXT NOT NULL
);
`);

// migraciones idempotentes para DBs ya creadas
try { db.exec('ALTER TABLE postings ADD COLUMN company_brief TEXT'); } catch { /* ya existe */ }
try { db.exec('ALTER TABLE flags ADD COLUMN nota TEXT'); } catch { /* ya existe */ }
try { db.exec('ALTER TABLE answers ADD COLUMN v_prev TEXT'); } catch { /* ya existe */ }
// flujo automático (2026-11-18)
for (const sql of [
  'ALTER TABLE postings ADD COLUMN tracker_link TEXT',
  'ALTER TABLE postings ADD COLUMN jd_text TEXT',
  'ALTER TABLE postings ADD COLUMN cv_file TEXT',
  'ALTER TABLE postings ADD COLUMN cv_motivo TEXT',
  'ALTER TABLE postings ADD COLUMN cambio_pedido TEXT',
  'ALTER TABLE postings ADD COLUMN enviado_at TEXT',
  'ALTER TABLE answers ADD COLUMN origen TEXT',
  'ALTER TABLE answers ADD COLUMN field_ref INTEGER',
  'ALTER TABLE answers ADD COLUMN field_type TEXT',
  `CREATE TABLE IF NOT EXISTS preguntas (
    id INTEGER PRIMARY KEY,
    posting_id INTEGER NOT NULL REFERENCES postings(id) ON DELETE CASCADE,
    pregunta TEXT NOT NULL, contexto TEXT, respuesta TEXT,
    tg_message_id INTEGER, created_at TEXT NOT NULL, answered_at TEXT)`,
]) { try { db.exec(sql); } catch { /* ya existe */ } }

const now = () => new Date().toISOString();

export function detectAts(url = '') {
  const u = url.toLowerCase();
  if (u.includes('greenhouse.io')) return 'greenhouse';
  if (u.includes('ashbyhq.com')) return 'ashby';
  if (u.includes('lever.co')) return 'lever';
  if (u.includes('getonbrd') || u.includes('getonboard')) return 'getonbrd';
  if (u.includes('oraclecloud.com')) return 'oracle';
  if (u.includes('workday')) return 'workday';
  return 'generic';
}

export function addEvent(postingId, type, payload = null) {
  db.prepare('INSERT INTO events (posting_id, type, payload, created_at) VALUES (?,?,?,?)')
    .run(postingId, type, payload ? JSON.stringify(payload) : null, now());
}

// ---- lecturas ----
export function listPostings() {
  // 'enviado' (ya en el tracker/estado.html) y 'cerrado' (la empresa dejó de aceptar) se ocultan de la cola de trabajo
  const rows = db.prepare(`SELECT * FROM postings WHERE estado NOT IN ('enviado', 'cerrado') ORDER BY created_at DESC`).all();
  return rows.map((p) => {
    const answers = db.prepare('SELECT id, aprobado FROM answers WHERE posting_id=?').all(p.id);
    const flagsPend = db.prepare(
      `SELECT COUNT(*) c FROM flags f JOIN answers a ON a.id=f.answer_id
       WHERE a.posting_id=? AND (f.resolucion IS NULL OR f.resolucion='')`).get(p.id).c;
    return {
      ...p,
      n_answers: answers.length,
      n_aprobadas: answers.filter((a) => a.aprobado).length,
      flags_pendientes: flagsPend,
    };
  });
}

export function getPosting(id) {
  const p = db.prepare('SELECT * FROM postings WHERE id=?').get(id);
  if (!p) return null;
  const answers = db.prepare('SELECT * FROM answers WHERE posting_id=? ORDER BY id').all(id);
  for (const a of answers) {
    a.diag_gpt = a.diag_gpt ? JSON.parse(a.diag_gpt) : null;
    a.diag_claude = a.diag_claude ? JSON.parse(a.diag_claude) : null;
    a.flags = db.prepare('SELECT * FROM flags WHERE answer_id=? ORDER BY id').all(a.id);
  }
  const fm = db.prepare('SELECT map FROM field_map WHERE posting_id=?').get(id);
  const events = db.prepare('SELECT * FROM events WHERE posting_id=? ORDER BY id DESC LIMIT 30').all(id);
  const company_brief = p.company_brief ? JSON.parse(p.company_brief) : null;
  return { ...p, company_brief, answers, field_map: fm ? JSON.parse(fm.map) : null, events };
}

// ---- escrituras ----
export function updateAnswerFinal(answerId, vFinal) {
  db.prepare('UPDATE answers SET v_final=?, updated_at=? WHERE id=?').run(vFinal, now(), answerId);
}
export function setAnswerApproved(answerId, approved) {
  db.prepare('UPDATE answers SET aprobado=?, updated_at=? WHERE id=?').run(approved ? 1 : 0, now(), answerId);
}
export function resolveFlag(flagId, resolucion) {
  db.prepare('UPDATE flags SET resolucion=?, resolved_at=? WHERE id=?').run(resolucion, now(), flagId);
}
export function setFlagNota(flagId, nota) {
  db.prepare('UPDATE flags SET nota=? WHERE id=?').run(nota ?? '', flagId);
}
export function deleteFlag(flagId) {
  db.prepare('DELETE FROM flags WHERE id=?').run(flagId);
}
// guarda el v_final actual como v_prev y setea el nuevo (para "actualizar cover letter")
export function archivePrevAndSetFinal(answerId, newFinal) {
  const cur = db.prepare('SELECT v_final FROM answers WHERE id=?').get(answerId);
  db.prepare('UPDATE answers SET v_prev=?, v_final=?, updated_at=? WHERE id=?')
    .run(cur ? cur.v_final : null, newFinal, now(), answerId);
}
export function setState(postingId, estado, event = true) {
  db.prepare('UPDATE postings SET estado=? WHERE id=?').run(estado, postingId);
  if (event) addEvent(postingId, 'estado', { estado });
}
export function setCompanyBrief(postingId, brief) {
  db.prepare('UPDATE postings SET company_brief=? WHERE id=?')
    .run(brief ? JSON.stringify(brief) : null, postingId);
}
export function setFieldMap(postingId, map) {
  db.prepare(`INSERT INTO field_map (posting_id, map) VALUES (?,?)
    ON CONFLICT(posting_id) DO UPDATE SET map=excluded.map`).run(postingId, JSON.stringify(map));
}

// posting listo para enviar? = todas las respuestas aprobadas y sin flags pendientes
export function readyToSubmit(postingId) {
  const total = db.prepare('SELECT COUNT(*) c FROM answers WHERE posting_id=?').get(postingId).c;
  const aprob = db.prepare('SELECT COUNT(*) c FROM answers WHERE posting_id=? AND aprobado=1').get(postingId).c;
  const flagsPend = db.prepare(
    `SELECT COUNT(*) c FROM flags f JOIN answers a ON a.id=f.answer_id
     WHERE a.posting_id=? AND (f.resolucion IS NULL OR f.resolucion='')`).get(postingId).c;
  return { ok: total > 0 && aprob === total && flagsPend === 0, total, aprob, flagsPend };
}

// ---- flujo automático ----
export function upsertPostingFromTracker(row) {
  // row: {slug, empresa, rol, url, salario_pedido, idioma}
  const ex = db.prepare('SELECT id FROM postings WHERE slug=? OR tracker_link=?').get(row.slug, row.url);
  if (ex) return ex.id;
  const info = db.prepare(`INSERT INTO postings (slug, empresa, rol, url, tracker_link, ats, salario_pedido, idioma, cv, estado, created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(row.slug, row.empresa, row.rol, row.url, row.url, detectAts(row.url),
    row.salario_pedido ?? '', row.idioma ?? 'en', 'EN', 'backlog', now());
  addEvent(info.lastInsertRowid, 'auto_backlog', { from: 'tracker.csv' });
  return info.lastInsertRowid;
}
export function setPostingFields(id, fields) {
  const keys = Object.keys(fields); if (!keys.length) return;
  db.prepare(`UPDATE postings SET ${keys.map((k) => `${k}=?`).join(', ')} WHERE id=?`).run(...keys.map((k) => fields[k]), id);
}
// reemplaza TODAS las respuestas del posting (el mock se re-arma entero en cada ronda)
export function replaceAnswers(postingId, list) {
  db.prepare('DELETE FROM answers WHERE posting_id=?').run(postingId);
  const ins = db.prepare(`INSERT INTO answers (posting_id, pregunta, tipo, v1_writer, v_final, diag_gpt, diag_claude, origen, field_ref, field_type, updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`);
  for (const a of list) ins.run(postingId, a.pregunta ?? '', a.tipo ?? '', a.v1 ?? a.texto ?? '', a.texto ?? '',
    a.diag_gpt ? JSON.stringify(a.diag_gpt) : null, a.diag_claude ? JSON.stringify(a.diag_claude) : null, a.origen ?? 'gpt', a.field_ref ?? null, a.field_type ?? null, now());
}
export function addPregunta(postingId, pregunta, contexto) {
  return db.prepare('INSERT INTO preguntas (posting_id, pregunta, contexto, created_at) VALUES (?,?,?,?)')
    .run(postingId, pregunta, contexto ?? '', now()).lastInsertRowid;
}
export function setPreguntaTg(id, tgMessageId) {
  db.prepare('UPDATE preguntas SET tg_message_id=? WHERE id=?').run(tgMessageId, id);
}
export function answerPreguntaByTg(tgMessageId, respuesta) {
  const q = db.prepare('SELECT * FROM preguntas WHERE tg_message_id=? AND answered_at IS NULL').get(tgMessageId);
  if (!q) return null;
  db.prepare('UPDATE preguntas SET respuesta=?, answered_at=? WHERE id=?').run(respuesta, now(), q.id);
  return { ...q, respuesta };
}
export function preguntasPendientes(postingId) {
  return db.prepare('SELECT * FROM preguntas WHERE posting_id=? AND answered_at IS NULL').all(postingId);
}
export function preguntasDe(postingId) {
  return db.prepare('SELECT * FROM preguntas WHERE posting_id=? ORDER BY id').all(postingId);
}
export function findPostingByLinkOrSlug(v) {
  return db.prepare('SELECT id FROM postings WHERE tracker_link=? OR url=? OR slug=?').get(v, v, v);
}

// ---- seed desde JSON ----
export function seed() {
  let files;
  try {
    files = readdirSync(RESPUESTAS_DIR).filter((f) => f.endsWith('.json') && !f.startsWith('_'));
  } catch { files = []; }
  let added = 0, skipped = 0;
  for (const f of files) {
    const slug = f.replace(/\.json$/, '');
    if (db.prepare('SELECT id FROM postings WHERE slug=?').get(slug)) { skipped++; continue; }
    const data = JSON.parse(readFileSync(join(RESPUESTAS_DIR, f), 'utf8'));
    const info = db.prepare(`INSERT INTO postings
      (slug, empresa, rol, url, ats, salario_pedido, idioma, cv, estado, que_falta, company_brief, created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      slug, data.empresa ?? '', data.rol ?? '', data.url ?? '',
      detectAts(data.url), data.salario_pedido ?? '', data.idioma ?? 'en', data.cv ?? 'EN',
      data.estado ?? 'en_revision', data.que_falta_para_submit ?? '',
      data.company_brief ? JSON.stringify(data.company_brief) : null, now());
    const pid = info.lastInsertRowid;
    for (const a of data.respuestas ?? []) {
      const ai = db.prepare(`INSERT INTO answers
        (posting_id, pregunta, tipo, v1_writer, v_final, diag_gpt, diag_claude, notas_deslop, updated_at)
        VALUES (?,?,?,?,?,?,?,?,?)`).run(
        pid, a.pregunta ?? '', a.tipo ?? '', a.v1_writer ?? '', a.v_final ?? a.v1_writer ?? '',
        a.diag_gpt ? JSON.stringify(a.diag_gpt) : null,
        a.diag_claude ? JSON.stringify(a.diag_claude) : null,
        a.notas_deslop ?? '', now());
      const aid = ai.lastInsertRowid;
      for (const fl of a.flags ?? []) {
        db.prepare('INSERT INTO flags (answer_id, claim, duda, opciones, nota) VALUES (?,?,?,?,?)')
          .run(aid, fl.claim ?? '', fl.duda ?? '', fl.opciones ?? '', fl.nota ?? '');
      }
    }
    addEvent(pid, 'seed', { slug });
    added++;
  }
  return { added, skipped, total: files.length };
}

// CLI: node db.js --seed
if (process.argv.includes('--seed')) {
  const r = seed();
  console.log(`[db] seed: +${r.added} nuevos, ${r.skipped} ya existían (de ${r.total} archivos).`);
}
