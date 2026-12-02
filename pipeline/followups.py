#!/usr/bin/env python3
"""Follow-ups vencidos del tracker.csv.

Convención (la misma que lee regen-estado.py): en `proxima_accion` va "follow-up YYYY-MM-DD".
Vencido = fecha <= hoy y la fila no está cerrada (rechazo/descartado/cerrado).
Uso: followups.py [--json]
"""
import csv, json, re, sys
from datetime import date
from pathlib import Path

CSV = Path(__file__).with_name("tracker.csv")
STALE = 45
RX = re.compile(r"follow-?up\D*(20\d\d-\d\d-\d\d)", re.I)

def vencidos(hoy=None):
    hoy = hoy or date.today().isoformat()
    out = []
    for r in csv.DictReader(open(CSV, newline="", encoding="utf-8")):
        m = RX.search(r.get("proxima_accion") or "")
        if not m: continue
        cerrado = (r.get("resultado") or "").lower().startswith(("rechazo", "declin", "sin_resp")) or \
                  re.search(r"descartad|cerrad", (r.get("estado") or "").lower()[:60])
        if cerrado or m.group(1) > hoy: continue
        dias = (date.fromisoformat(hoy) - date.fromisoformat(m.group(1))).days
        if dias > STALE: continue  # ponytail: >45d vencido = proceso muerto, no alertar; subir si hace falta
        out.append({"nombre": r["nombre"], "rol": r["rol_o_titulo"], "fecha": m.group(1), "dias": dias,
                    "accion": r["proxima_accion"], "link": r.get("link_o_contacto", "")})
    return sorted(out, key=lambda x: x["fecha"])

if __name__ == "__main__":
    v = vencidos()
    if "--json" in sys.argv: print(json.dumps(v, ensure_ascii=False)); sys.exit()
    for x in v: print(f"[{x['fecha']} · {x['dias']}d] {x['nombre']} — {x['rol'][:60]}\n    {x['accion'][:200]}")
    if not v: print("sin follow-ups vencidos")
    # check mínimo
    assert RX.search("Follow-up ~2026-01-02; ver 04").group(1) == "2026-01-02"
