#!/usr/bin/env python3
"""
Marca una postulación como ENVIADA en tracker.csv (ÚNICA fuente de verdad) y
regenera estado.html. Lo dispara la app de postulaciones al tocar "Marcar como
enviado" (server.js → markSent), pero también sirve a mano.

Uso:
    python3 pipeline/mark-enviada.py --link URL [--nombre N] [--rol R] [--comp C] [--canal K]

Si existe una fila con ese link_o_contacto, le actualiza el `estado` a
"ENVIADA <hoy> (via app)" y la `proxima_accion` al follow-up. Si no existe,
agrega una fila nueva al final. Después corre regen-estado.py.

Edita de forma QUIRÚRGICA: toca sólo la línea que corresponde (preservando su
cantidad exacta de columnas, porque el CSV es "ragged" — muchas filas omiten las
columnas vacías del final). Así el diff en git queda mínimo.
"""
import csv, io, os, sys, argparse, subprocess
from datetime import date

HERE = os.path.dirname(os.path.abspath(__file__))
CSV = os.path.join(HERE, "tracker.csv")
COLS = ["tipo", "nombre", "rol_o_titulo", "canal", "prioridad", "estado",
        "fit_notes", "comp_estimada", "link_o_contacto", "proxima_accion",
        "resultado", "fecha_respuesta"]
I_ESTADO, I_LINK, I_PROX = 5, 8, 9


def serialize_row(fields):
    buf = io.StringIO()
    csv.writer(buf, lineterminator="").writerow(fields)
    return buf.getvalue()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--link", required=True)
    ap.add_argument("--nombre", default="")
    ap.add_argument("--rol", default="")
    ap.add_argument("--comp", default="")
    ap.add_argument("--canal", default="")
    a = ap.parse_args()

    hoy = date.today().isoformat()
    estado = f"ENVIADA {hoy} (via app)"
    followup = f"Enviada {hoy} (via app). Follow-up ~2 semanas"
    link = (a.link or "").strip()

    with open(CSV, encoding="utf-8", newline="") as f:
        content = f.read()
    trailing_nl = content.endswith("\n")
    lines = content.split("\n")
    if trailing_nl:
        lines = lines[:-1]  # descartamos el "" que deja el split final

    found = False
    if link:
        for i, line in enumerate(lines[1:], start=1):  # saltamos el header
            fields = next(csv.reader([line]))
            if len(fields) > I_LINK and fields[I_LINK].strip() == link:
                fields[I_ESTADO] = estado
                if len(fields) > I_PROX:
                    fields[I_PROX] = followup
                lines[i] = serialize_row(fields)  # sólo esta línea cambia
                found = True
                break

    if not found:
        row = {"tipo": "rol_abierto", "nombre": a.nombre, "rol_o_titulo": a.rol,
               "canal": a.canal or "app", "prioridad": "", "estado": estado,
               "fit_notes": "", "comp_estimada": a.comp, "link_o_contacto": link,
               "proxima_accion": followup, "resultado": "", "fecha_respuesta": ""}
        lines.append(serialize_row([row[c] for c in COLS]))

    out = "\n".join(lines) + ("\n" if trailing_nl else "")
    with open(CSV, "w", encoding="utf-8", newline="") as f:
        f.write(out)

    # regenerar estado.html desde el CSV actualizado
    regen = os.path.join(HERE, "regen-estado.py")
    try:
        subprocess.run([sys.executable, regen], check=True, cwd=HERE)
    except Exception as e:  # el mark igual quedó guardado; avisamos
        print(f"tracker actualizado pero regen-estado falló: {e}", file=sys.stderr)

    print(("actualizada" if found else "agregada") + f": {a.nombre or link}")


if __name__ == "__main__":
    main()
