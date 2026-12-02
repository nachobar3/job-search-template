#!/usr/bin/env bash
# setup.sh — dependencias + archivos iniciales. Idempotente. Lo corre /onboarding; se puede correr a mano.
set -euo pipefail
cd "$(dirname "$0")"
ok=1
need() { command -v "$1" >/dev/null 2>&1 || { echo "FALTA: $1 — $2"; ok=0; }; }
need node "Node >= 22 (https://nodejs.org)"; need python3 "Python 3"; need claude "Claude Code CLI (npm i -g @anthropic-ai/claude-code)"
command -v chromium >/dev/null 2>&1 || command -v google-chrome-stable >/dev/null 2>&1 || command -v google-chrome >/dev/null 2>&1 || echo "AVISO: sin chromium/google-chrome en PATH: md2pdf.py (CV → PDF) lo necesita"
if command -v node >/dev/null 2>&1; then v=$(node -p 'process.versions.node.split(".")[0]'); [ "$v" -ge 22 ] || { echo "FALTA: Node >= 22 (tenés $v)"; ok=0; }; fi
[ "$ok" = 1 ] || echo "(seguí igual: lo demás se instala; volvé a correr setup.sh después)"

(cd app && npm install --no-audit --no-fund) && (cd app && npx playwright install chromium) || echo "AVISO: npm/playwright fallaron"
# skeleton: solo crea lo que no existe (nunca pisa datos del candidato)
if [ -d onboarding/skeleton ]; then
  (cd onboarding/skeleton && find . -type f ! -name 'CLAUDE.md' ! -name 'README.md' -print0) | while IFS= read -r -d '' f; do
    [ -e "$f" ] || { mkdir -p "$(dirname "$f")"; cp "onboarding/skeleton/$f" "$f"; echo "creado $f"; }
  done
fi
[ -e tools/.env ] || { cp tools/.env.example tools/.env 2>/dev/null && echo "creado tools/.env (completá OPENAI_API_KEY)"; }
mkdir -p app/data onboarding/input pipeline/respuestas pipeline/empresas perfil/cv/src memoria-agente
(cd app && node -e "import('./db.js').then(()=>console.log('db ok'))") 2>/dev/null || echo "AVISO: no se pudo crear app/data/apps.db (¿node < 22?)"
echo "setup listo"
