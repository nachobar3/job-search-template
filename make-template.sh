#!/usr/bin/env bash
# make-template.sh — exporta una copia del repo SIN datos personales, lista para publicar como plantilla.
#   bash make-template.sh ../job-search-template
set -euo pipefail
SRC="$(cd "$(dirname "$0")" && pwd)"; OUT="${1:?destino}"
mkdir -p "$OUT"; OUT="$(cd "$OUT" && pwd)"; [ -z "$(ls -A "$OUT")" ] || { echo "destino no vacío: $OUT"; exit 1; }
(cd "$SRC" && git ls-files -z --cached --others --exclude-standard | tar --null -T - --ignore-failed-read -cf - 2>/dev/null) | tar -xf - -C "$OUT"
cd "$OUT"
# datos personales fuera (todo lo que el onboarding regenera o es historial del autor)
rm -rf perfil memoria-agente portfolio cvs libros loops pipeline/borradores-aplicaciones pipeline/respuestas pipeline/empresas \
  pipeline/adjuntos pipeline/prep-* pipeline/oportunidades-*.md pipeline/*.html pipeline/tracker.csv pipeline/regen-tracker.py.bak \
  app/data app/config/profile.json app/config/evidence-overrides.json app/config/models.json app/public/test-form.html.bak \
  deel_api.json deel_board.json niuro-step1.yml WORK-LOG.html README.html index.html regen-pdfs.sh \
  application-generation-workflow-spec.md cover-letter-workflow-spec.md CLAUDE.md 2>/dev/null || true
# el código de CVs sí (md2pdf.py, css); el contenido no
mkdir -p perfil/cv/src; for f in perfil/cv/md2pdf.py perfil/cv/cv.css perfil/cv/build-cv.sh; do [ -f "$SRC/$f" ] && cp "$SRC/$f" "$f"; done
# skeleton → raíz (CLAUDE.md y README.md genéricos incluidos)
cp -r onboarding/skeleton/. .
# no publicar las memorias de sesión del autor ni este exportador
PAT="$(cd "$SRC" && node -p "const p=require('./app/config/profile.json');[p.email,p.telefono,p.linkedin,p.portfolio].filter(Boolean).join('\\\\|')")"
[ -n "$PAT" ] && grep -rlI "$PAT" . --exclude-dir=node_modules --exclude-dir=.git | sed 's/^/AVISO dato personal en: /' || true
echo "template en $OUT — revisá los AVISO, después: cd $OUT && git init && git add -A && git commit -m 'template'"
