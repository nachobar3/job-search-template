#!/usr/bin/env bash
# rutina/daily.sh — la rutina diaria, autocontenida (la corre el timer de rutina/install.sh o a mano).
#   1. submit.mjs      envía lo que el candidato APROBÓ en el tracker (headless; captcha → revision_manual)
#   2. followups.py    lista reclamos vencidos (→ Telegram si está configurado)
#   3. run.mjs         arma hasta $MOCKS mocks nuevos desde pipeline/tracker.csv
#   4. claude -p       prospección: tría el backlog, busca puestos nuevos, revisa mails si hay conector, actualiza el CSV
#   5. regen           tracker.html + estado.html; commit local (nunca push)
# Env: MOCKS (default 3) · SKIP_PROSPECT=1 · SKIP_SUBMIT=1
set -uo pipefail
cd "$(dirname "$0")/.."
MOCKS="${MOCKS:-3}"; LOG="app/data/rutina-$(date +%F).log"; mkdir -p app/data
log() { echo "$(date -Is) $*" | tee -a "$LOG"; }
last_json() { tac | grep -m1 '"resumen"' || true; }

[ "${SKIP_SUBMIT:-}" = 1 ] || { log "submit"; node app/auto/submit.mjs 2>>"$LOG" | last_json | tee -a "$LOG"; }
[ "$(date +%u)" = 1 ] && { log "repaso semanal"; node app/auto/feedback.mjs --repaso >>"$LOG" 2>&1 || true; }

FU=$(python3 pipeline/followups.py --json 2>/dev/null || echo '[]')
if [ "$FU" != "[]" ] && grep -q '^TELEGRAM_BOT_TOKEN=.\+' tools/.env 2>/dev/null; then
  node -e 'import("./app/auto/tg.mjs").then(m=>m.send("⏰ Follow-ups vencidos:\n"+JSON.parse(process.argv[1]).map(x=>`• ${x.nombre} — ${x.rol.slice(0,50)} (${x.fecha})`).join("\n"))).catch(e=>console.error(e.message))' "$FU" >>"$LOG" 2>&1
fi

log "mocks ($MOCKS)"; node app/auto/run.mjs --mocks "$MOCKS" 2>>"$LOG" | last_json | tee -a "$LOG"

if [ "${SKIP_PROSPECT:-}" != 1 ]; then
  log "prospección (claude -p)"
  claude -p --dangerously-skip-permissions --max-turns 30 --output-format text "$(cat rutina/prospect-prompt.md)" >>"$LOG" 2>&1 || log "prospección terminó con error"
fi

python3 pipeline/regen-tracker.py >>"$LOG" 2>&1; python3 pipeline/regen-estado.py >>"$LOG" 2>&1
git add -A pipeline perfil memoria-agente app/config 2>/dev/null; git commit -qm "rutina: $(date +%F)" 2>/dev/null || true
log "fin"
