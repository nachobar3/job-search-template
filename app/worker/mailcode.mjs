// mailcode.mjs — lee por IMAP (Gmail, app password) el código de seguridad que Greenhouse manda al enviar una aplicación.
// Mail: from no-reply@us.greenhouse-mail.io · subject "Security code for your application to <Empresa>" · cuerpo con 8 dígitos.
// Env (tools/.env): GMAIL_USER (default: email de profile.json), GMAIL_APP_PASSWORD.
import { ImapFlow } from 'imapflow';
import { loadEnv } from '../auto/tg.mjs';
import { PROFILE } from '../db.js';
loadEnv();

export async function fetchSecurityCode({ since, empresa = '', timeoutMs = 20000 } = {}) {
  const user = process.env.GMAIL_USER || PROFILE.email, pass = process.env.GMAIL_APP_PASSWORD;
  if (!pass) return { ok: false, reason: 'falta GMAIL_APP_PASSWORD en tools/.env' };
  const client = new ImapFlow({ host: 'imap.gmail.com', port: 993, secure: true, auth: { user, pass }, logger: false, socketTimeout: timeoutMs, greetingTimeout: timeoutMs, connectionTimeout: timeoutMs });
  try { await client.connect(); } catch (e) { return { ok: false, reason: `IMAP: ${String(e.message || e).slice(0, 120)}` }; }
  try {
    const lock = await client.getMailboxLock('INBOX');
    try {
      const uids = await client.search({ from: 'greenhouse-mail.io', since: since || new Date(Date.now() - 15 * 60 * 1000) }, { uid: true });
      let best = null;
      for await (const msg of client.fetch((uids || []).slice(-10), { envelope: true, internalDate: true, source: true }, { uid: true })) {
        const subj = msg.envelope?.subject || '';
        if (!/security code/i.test(subj)) continue;
        if (empresa && !subj.toLowerCase().includes(empresa.toLowerCase().split(/\s|\(/)[0])) continue;
        // quoted-printable: quitar saltos suaves "=\r\n" y decodificar =XX; después sacar HTML
        const body = msg.source.toString('utf8').replace(/=\r?\n/g, '').replace(/=([0-9A-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
          .replace(/<[^>]+>/g, ' ').replace(/&nbsp;|&#\d+;/g, ' ').replace(/\s+/g, ' ');
        const m = body.match(/application\s*:\s*(\d{6,8})\b/i) || body.match(/code[^\d]{0,80}\b(\d{8})\b/i)
          || { 1: (body.match(/\b\d{8}\b/g) || []).find((d) => !/^20[12]\d/.test(d)) };
        if (m && (!best || msg.internalDate > best.date)) best = { code: m[1], date: msg.internalDate, subject: subj };
      }
      return best ? { ok: true, ...best } : { ok: false, reason: 'sin mail de código todavía' };
    } finally { lock.release(); }
  } finally { await client.logout().catch(() => {}); }
}

// Mail de confirmación de postulación (cualquier ATS): asunto tipo "Thank you for applying / application received /
// postulación recibida" y la empresa en asunto o remitente. Devuelve {ok, subject, from, date}.
export async function fetchConfirmation({ since, empresa = '', timeoutMs = 20000 } = {}) {
  const user = process.env.GMAIL_USER || PROFILE.email, pass = process.env.GMAIL_APP_PASSWORD;
  if (!pass) return { ok: false, reason: 'falta GMAIL_APP_PASSWORD en tools/.env' };
  const client = new ImapFlow({ host: 'imap.gmail.com', port: 993, secure: true, auth: { user, pass }, logger: false, socketTimeout: timeoutMs, greetingTimeout: timeoutMs, connectionTimeout: timeoutMs });
  try { await client.connect(); } catch (e) { return { ok: false, reason: `IMAP: ${String(e.message || e).slice(0, 120)}` }; }
  const key = empresa.toLowerCase().split(/\s|\(/)[0];
  const RX = /appl(ication|ying|ied)|received|recibid|postulaci|candidatura|thank you|gracias|confirm/i;
  try {
    const lock = await client.getMailboxLock('INBOX');
    try {
      const uids = await client.search({ since: since || new Date(Date.now() - 30 * 60 * 1000) }, { uid: true });
      let best = null;
      for await (const msg of client.fetch((uids || []).slice(-40), { envelope: true, internalDate: true }, { uid: true })) {
        const subj = msg.envelope?.subject || '', from = (msg.envelope?.from || []).map((f) => `${f.name || ''} ${f.address || ''}`).join(' ');
        if (!RX.test(subj) || /security code/i.test(subj)) continue;
        if (key && !(subj + ' ' + from).toLowerCase().includes(key)) continue;
        if (!best || msg.internalDate > best.date) best = { subject: subj, from, date: msg.internalDate };
      }
      return best ? { ok: true, ...best } : { ok: false, reason: 'sin mail de confirmación' };
    } finally { lock.release(); }
  } finally { await client.logout().catch(() => {}); }
}
export async function waitForConfirmation(opts, maxMs = 180000) {
  const t0 = Date.now(); let last = null;
  while (Date.now() - t0 < maxMs) {
    last = await fetchConfirmation(opts);
    if (last.ok || /falta GMAIL_APP_PASSWORD|IMAP:/.test(last.reason || '')) return last;
    await new Promise((r) => setTimeout(r, 15000));
  }
  return last;
}

// Espera hasta `maxMs` a que llegue el código (poll cada 10 s).
export async function waitForSecurityCode(opts, maxMs = 150000) {
  const t0 = Date.now(); let last = null;
  while (Date.now() - t0 < maxMs) {
    last = await fetchSecurityCode(opts);
    if (last.ok || /falta GMAIL_APP_PASSWORD|IMAP:/.test(last.reason || '')) return last;
    await new Promise((r) => setTimeout(r, 10000));
  }
  return last;
}

if (process.argv[1]?.endsWith('mailcode.mjs')) {
  const a = process.argv.slice(2); const g = (k) => { const i = a.indexOf(k); return i >= 0 ? a[i + 1] : undefined; };
  const since = g('--since') ? new Date(g('--since')) : new Date(Date.now() - 10 * 60 * 1000);
  const r = a.includes('--confirm') ? await (a.includes('--wait') ? waitForConfirmation : fetchConfirmation)({ since, empresa: g('--empresa') || '' }) : a.includes('--wait') ? await waitForSecurityCode({ since, empresa: g('--empresa') || '' }, 150000) : await fetchSecurityCode({ since, empresa: g('--empresa') || '' });
  console.log(JSON.stringify(r));
}
