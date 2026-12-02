// submit.mjs — la rutina toma TODOS los postings aprobados y los envía uno por uno con fill-agent (headless).
//   enviado + mail de confirmación → enviado (CSV marcado) · enviado sin mail → verificar_envio · captcha/frenado → revision_manual
//   node app/auto/submit.mjs            # imprime {"resumen":{...}} al final
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { db, REPO_ROOT, getPosting } from '../db.js';

const ids = db.prepare("SELECT id FROM postings WHERE estado='aprobado' ORDER BY id").all().map((r) => r.id);
const resumen = { aprobados: ids.length, enviados: 0, verificar_envio: 0, revision_manual: 0, errores: 0, detalle: [] };
for (const id of ids) {
  const r = spawnSync(process.execPath, [join(REPO_ROOT, 'app', 'worker', 'fill-agent.mjs'), String(id), 'auto'], { cwd: REPO_ROOT, env: { ...process.env, FILL_HEADLESS: '1' }, encoding: 'utf8', timeout: 35 * 60 * 1000 });
  const p = getPosting(id);
  const est = p?.estado || 'error';
  if (est === 'enviado') resumen.enviados++; else if (est === 'verificar_envio') resumen.verificar_envio++; else if (est === 'revision_manual') resumen.revision_manual++; else resumen.errores++;
  resumen.detalle.push({ id, empresa: p?.empresa, rol: p?.rol, estado: est, code: r.status });
  console.log(`${id} ${p?.empresa} → ${est}`);
}
console.log(JSON.stringify({ resumen }));
