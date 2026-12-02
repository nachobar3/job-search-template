#!/usr/bin/env python3
"""
Escribe un `estado` arbitrario en tracker.csv (ÚNICA fuente de verdad) para la fila
cuyo link_o_contacto matchee, y regenera estado.html. Es la versión general de
mark-enviada.py: sirve para "En armado", "Cerrado", "Descartada", etc. — cualquier
proceso (la app, el prospector, o a mano) lo usa para mantener el CSV consistente.

Uso:
    python3 pipeline/mark-estado.py --link URL --estado "Cerrado 2026-08-18" \
        [--prox "..."] [--nombre N] [--rol R] [--comp C] [--canal K] [--notes F]

Si existe una fila con ese link, le actualiza `estado` (y `proxima_accion` si pasás
--prox). Si no existe, agrega una fila nueva. Edita de forma QUIRÚRGICA (preserva la
cantidad de columnas de la fila) para que el diff en git quede mínimo.
"""
import csv, io, os, sys, argparse, subprocess

HERE = os.path.dirname(os.path.abspath(__file__))
CSV = os.path.join(HERE, "tracker.csv")
COLS = ["tipo", "nombre", "rol_o_titulo", "canal", "prioridad", "estado",
        "fit_notes", "comp_estimada", "link_o_contacto", "proxima_accion",
        "resultado", "fecha_respuesta"]
I_ESTADO, I_NOTES, I_LINK, I_PROX = 5, 6, 8, 9


def serialize_row(fields):
    buf = io.StringIO()
    csv.writer(buf, lineterminator="").writerow(fields)
    return buf.getvalue()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--link", required=True)
    ap.add_argument("--estado", required=True)
    ap.add_argument("--prox", default=None)
    ap.add_argument("--notes", default=None)
    ap.add_argument("--nombre", default="")
    ap.add_argument("--rol", default="")
    ap.add_argument("--comp", default="")
    ap.add_argument("--canal", default="")
    a = ap.parse_args()

    link = (a.link or "").strip()

    with open(CSV, encoding="utf-8", newline="") as f:
        content = f.read()
    trailing_nl = content.endswith("\n")
    lines = content.split("\n")
    if trailing_nl:
        lines = lines[:-1]

    found = False
    if link:
        for i, line in enumerate(lines[1:], start=1):  # saltamos el header
            fields = next(csv.reader([line]))
            if len(fields) > I_LINK and fields[I_LINK].strip() == link:
                fields[I_ESTADO] = a.estado
                if a.prox is not None and len(fields) > I_PROX:
                    fields[I_PROX] = a.prox
                if a.notes is not None and len(fields) > I_NOTES:
                    fields[I_NOTES] = a.notes
                lines[i] = serialize_row(fields)  # sólo esta línea cambia
                found = True
                break

    if not found:
        row = {"tipo": "rol_abierto", "nombre": a.nombre, "rol_o_titulo": a.rol,
               "canal": a.canal or "app", "prioridad": "", "estado": a.estado,
               "fit_notes": a.notes or "", "comp_estimada": a.comp,
               "link_o_contacto": link, "proxima_accion": a.prox or "",
               "resultado": "", "fecha_respuesta": ""}
        lines.append(serialize_row([row[c] for c in COLS]))

    out = "\n".join(lines) + ("\n" if trailing_nl else "")
    with open(CSV, "w", encoding="utf-8", newline="") as f:
        f.write(out)

    regen = os.path.join(HERE, "regen-estado.py")
    try:
        subprocess.run([sys.executable, regen], check=True, cwd=HERE)
    except Exception as e:
        print(f"tracker actualizado pero regen-estado falló: {e}", file=sys.stderr)

    print(("actualizada" if found else "agregada") + f": {a.nombre or link} → {a.estado}")


if __name__ == "__main__":
    main()
