#!/usr/bin/env bash
# Genera PDFs de CV desde los markdown editables en perfil/cv/src/.
# Mismo formato que regen-pdfs.sh (1 página A4, chromium), pero editable a mano en .md.
#
# Uso:
#   ./build-cv.sh                 # genera master EN + ES
#   ./build-cv.sh cv-master-en    # genera solo ese (src/cv-master-en.md -> cv-master-en.pdf)
#   ./build-cv.sh all             # genera todos los .md que haya en src/
#
#   ./build-cv.sh output          # src/cv-output.md -> cv-ignacio-barbero.pdf  (el CV a ENVIAR)
#   ./build-cv.sh output tether   # src/cv-output.md -> cv-ignacio-barbero-tether.pdf
set -euo pipefail
cd "$(dirname "$0")"

build() { python3 md2pdf.py "src/$1.md"; }

if [ $# -eq 0 ]; then
  build cv-master-en
  build cv-master-es
elif [ "$1" = "output" ]; then
  # El CV adaptado a un puesto (src/cv-output.md) -> PDF con nombre presentable para enviar.
  suffix="${2:-}"
  out="cv-ignacio-barbero${suffix:+-$suffix}.pdf"
  python3 md2pdf.py src/cv-output.md "$out"
elif [ "$1" = "all" ]; then
  for f in src/*.md; do python3 md2pdf.py "$f"; done
else
  for name in "$@"; do build "$name"; done
fi
