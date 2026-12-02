// tg.mjs — envío a Telegram con fetch, sin libs. Lee TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID de tools/.env.
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
export function loadEnv() {
  for (const f of [join(REPO_ROOT, 'tools', '.env'), join(REPO_ROOT, '.env')]) {
    let txt; try { txt = readFileSync(f, 'utf8'); } catch { continue; }
    for (const line of txt.split('\n')) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/); if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
    }
  }
}
loadEnv();
export const TOKEN = process.env.TELEGRAM_BOT_TOKEN;
export const CHAT_ID = Number(process.env.TELEGRAM_CHAT_ID);
export const API = `https://api.telegram.org/bot${TOKEN}`;

export async function tg(method, body) {
  const r = await fetch(`${API}/${method}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json();
  if (!j.ok) throw new Error(`telegram ${method}: ${j.description}`);
  return j.result;
}
// Manda texto plano (sin parse_mode: evita escapes). Devuelve message_id.
export async function send(text, extra = {}) {
  if (!TOKEN || !CHAT_ID) throw new Error('faltan TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID en tools/.env');
  const r = await tg('sendMessage', { chat_id: CHAT_ID, text: text.slice(0, 4000), ...extra });
  return r.message_id;
}
