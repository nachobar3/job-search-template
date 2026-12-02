// telegram.mjs — bot de dudas puntuales. Proceso largo (systemd user service trabajo-telegram).
// Long polling. Solo escucha al chat de Ignacio. Cuando responde CITANDO una pregunta pendiente:
//   1. guarda la respuesta en `preguntas`
//   2. la agrega a memoria-agente/anecdotas.md (banco de aprendizaje)
//   3. si el puesto no tiene más dudas pendientes, re-arma el mock: node app/auto/run.mjs --posting <id>
// Comandos: /pendientes, /estado
import { spawn } from 'node:child_process';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { db, REPO_ROOT, answerPreguntaByTg, preguntasPendientes, addEvent, setState } from '../db.js';
import { tg, send, CHAT_ID } from './tg.mjs';

const ANECDOTAS = join(REPO_ROOT, 'memoria-agente', 'anecdotas.md');
let offset = 0;
const log = (...a) => console.log(new Date().toISOString(), ...a);

function rearmar(postingId) {
  setState(postingId, 'rearmando'); // visible en el tracker mientras corre run.mjs (~8 min)
  const child = spawn(process.execPath, [join(REPO_ROOT, 'app', 'auto', 'run.mjs'), '--posting', String(postingId)], { cwd: REPO_ROOT, stdio: 'inherit', detached: true });
  child.unref();
}

async function handle(msg) {
  if (!msg || msg.chat?.id !== CHAT_ID) return; // ignora cualquier otro chat
  const text = (msg.text || '').trim();
  if (text === '/pendientes') {
    const rows = db.prepare(`SELECT q.id, q.pregunta, p.empresa, p.rol FROM preguntas q JOIN postings p ON p.id=q.posting_id WHERE q.answered_at IS NULL ORDER BY q.id`).all();
    return send(rows.length ? rows.map((r) => `#${r.id} ${r.empresa} · ${r.rol}\n${r.pregunta}`).join('\n\n') : 'Sin dudas pendientes.');
  }
  if (text === '/estado') {
    const rows = db.prepare(`SELECT estado, COUNT(*) c FROM postings WHERE estado IN ('mock','esperando_input','rearmando','cv_pendiente','aprobado','llenando','lleno_frenado') GROUP BY estado`).all();
    return send(rows.length ? rows.map((r) => `${r.estado}: ${r.c}`).join('\n') : 'Nada en curso.');
  }
  const replyTo = msg.reply_to_message?.message_id;
  if (!replyTo) {
    const rows = db.prepare(`SELECT q.pregunta, p.empresa FROM preguntas q JOIN postings p ON p.id=q.posting_id WHERE q.answered_at IS NULL ORDER BY q.id`).all();
    return send(rows.length
      ? `No entendí a qué duda responde eso. Dudas pendientes (respondé citando el mensaje de cada una):\n\n${rows.map((r) => `• ${r.empresa}: ${r.pregunta.slice(0, 140)}`).join('\n')}`
      : 'No hay dudas pendientes. Todo lo demás se maneja en el tracker: http://localhost:8123/tracker.html');
  }
  const q = answerPreguntaByTg(replyTo, text);
  if (!q) return send('Ese mensaje no es una duda pendiente (o ya fue respondida).');
  const p = db.prepare('SELECT * FROM postings WHERE id=?').get(q.posting_id);
  if (!/^decision:/.test(q.contexto || '')) appendFileSync(ANECDOTAS, `\n## ${new Date().toISOString().slice(0, 10)} · ${p.empresa} · ${p.rol}\n**Pregunta:** ${q.pregunta}\n**Candidato:** ${text}\n`);
  addEvent(p.id, 'duda_respondida', { pregunta_id: q.id });
  // decisión de form (EEOC/consentimiento/screening): queda como default para todas las próximas postulaciones
  if (/^decision:/.test(q.contexto || '')) {
    try {
      const pf = join(REPO_ROOT, 'app', 'config', 'profile.json'); const prof = JSON.parse(readFileSync(pf, 'utf8'));
      prof.decisiones = prof.decisiones || {}; prof.decisiones[q.contexto.slice(9).trim().slice(0, 120)] = text;
      writeFileSync(pf, JSON.stringify(prof, null, 2));
    } catch (e) { log('profile.json no actualizado', e.message); }
  }
  const faltan = preguntasPendientes(p.id).length;
  await send(faltan ? `Anotado. Quedan ${faltan} dudas de ${p.empresa}.` : `Anotado. Re-armo el mock de ${p.empresa} · ${p.rol}.`);
  if (!faltan) rearmar(p.id);
}

log('bot escuchando chat', CHAT_ID);
for (;;) {
  try {
    const updates = await tg('getUpdates', { offset, timeout: 50, allowed_updates: ['message'] });
    for (const u of updates) { offset = u.update_id + 1; await handle(u.message).catch((e) => log('handle error', e.message)); }
  } catch (e) { log('poll error', e.message); await new Promise((r) => setTimeout(r, 5000)); }
}
