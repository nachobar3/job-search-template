#!/usr/bin/env python3
"""
Genera pipeline/estado.html — dashboard + métricas de la búsqueda — desde
pipeline/tracker.csv (ÚNICA fuente de verdad). Correr tras cada cambio:

    python3 pipeline/regen-estado.py

FUNNEL / MÉTRICAS: para medir si el método de postulación funciona. Se calculan
sobre las ENVIADAS usando la columna `resultado` del CSV. Valores de `resultado`:
    (vacío) = esperando respuesta
    sin_respuesta = ghosteada (pasó el tiempo, nunca respondió)
    rechazo       = respondieron rechazando
    screen        = avanzó (recruiter screen / 1a charla)
    entrevista    = entrevista técnica / panel
    oferta        = oferta
Registrar un resultado = editar esa fila del CSV (columnas resultado, fecha_respuesta)
y regenerar. Las fechas de envío/follow-up se parsean del texto de estado/proxima_accion.
"""
import csv, html, re, os
from datetime import datetime, date, timezone, timedelta

HERE = os.path.dirname(os.path.abspath(__file__))
CSV = os.path.join(HERE, "tracker.csv")
OUT = os.path.join(HERE, "estado.html")
TODAY = date.today()

def stage(estado):
    e = (estado or "").lower()
    if re.search(r"enviad|aplicad|aplic[oó]", e):            return "enviadas"
    if re.search(r"listo para|lista para", e):               return "listas"
    if re.search(r"descart|cerrad|no elegible|soltad|retirad|conflicto|reemplaz|pausad", e): return "descartadas"
    return "evaluar"

def find_date(*texts):
    for t in texts:
        m = re.search(r"(20\d\d-\d\d-\d\d)", t or "")
        if m:
            try: return datetime.strptime(m.group(1), "%Y-%m-%d").date()
            except ValueError: pass
    return None

def sent_date(r):
    m = re.search(r"(?:enviad[ao]|aplicad[oa]|aplic[oó])\D*(20\d\d-\d\d-\d\d)", (r.get("estado") or "").lower())
    return datetime.strptime(m.group(1), "%Y-%m-%d").date() if m else None

def followup_date(r):
    m = re.search(r"follow-?up\D*(20\d\d-\d\d-\d\d)", (r.get("proxima_accion") or "").lower())
    return datetime.strptime(m.group(1), "%Y-%m-%d").date() if m else None

def resultado(r):
    return (r.get("resultado") or "").strip().lower() or "pendiente"

PRIO = {"alta": 0, "media": 1, "baja": 2}
def prio_key(r): return PRIO.get((r.get("prioridad") or "").strip().lower(), 3)

SECTIONS = [
    ("listas",      "🟡 Listas para enviar (esperan tu click)"),
    ("enviadas",    "✅ Enviadas"),
    ("evaluar",     "🔧 A evaluar / aplicar"),
    ("descartadas", "🚫 Descartadas / no elegibles / cerradas"),
]
buckets = {k: [] for k, _ in SECTIONS}
n_contactos = 0
with open(CSV, newline="", encoding="utf-8") as f:
    for r in csv.DictReader(f):
        if r.get("tipo") == "contacto_red":
            n_contactos += 1; continue
        if r.get("tipo") not in ("rol_abierto", "empresa_objetivo"):
            continue
        buckets[stage(r.get("estado", ""))].append(r)
for k in buckets:
    buckets[k].sort(key=prio_key)

# ---------- FUNNEL sobre enviadas ----------
env = buckets["enviadas"]
N = len(env)
res_counts = {"pendiente":0,"sin_respuesta":0,"rechazo":0,"screen":0,"entrevista":0,"oferta":0}
for r in env:
    res_counts[resultado(r) if resultado(r) in res_counts else "pendiente"] += 1
respondieron = res_counts["rechazo"]+res_counts["screen"]+res_counts["entrevista"]+res_counts["oferta"]
avanzaron    = res_counts["screen"]+res_counts["entrevista"]+res_counts["oferta"]
def pct(x): return f"{(100*x/N):.0f}%" if N else "—"

def esc(s): return html.escape((s or "").strip())
def linkify(text, url):
    url=(url or "").strip()
    return f'<a href="{esc(url)}" target="_blank" rel="noopener">{esc(text)} ↗</a>' if url.startswith("http") else esc(text)
def prio_badge(p):
    p=(p or "").strip().lower()
    return f'<span class="badge {"p-alta" if p=="alta" else "p-media" if p=="media" else "p-baja"}">{esc(p or "—")}</span>'
RES_LABEL={"pendiente":"esperando","sin_respuesta":"sin respuesta","rechazo":"rechazo","screen":"screen","entrevista":"entrevista","oferta":"OFERTA"}
def res_badge(res):
    cls={"pendiente":"r-wait","sin_respuesta":"r-ghost","rechazo":"r-no","screen":"r-go","entrevista":"r-go","oferta":"r-off"}.get(res,"r-wait")
    return f'<span class="badge {cls}">{RES_LABEL.get(res,res)}</span>'

now = datetime.now(timezone(timedelta(hours=-3))).strftime("%Y-%m-%d %H:%M (BA)")
total = sum(len(v) for v in buckets.values())

P=[f"""<!DOCTYPE html><html lang="es"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>Estado de la búsqueda</title>
<style>
 :root{{--ink:#1a1a1a;--muted:#666;--line:#e3e3e3;--link:#1257d6;}}
 *{{box-sizing:border-box}} body{{font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:var(--ink);
  line-height:1.45;max-width:1080px;margin:0 auto;padding:24px 20px 80px}}
 h1{{font-size:1.5rem;margin:0 0 2px}} .sub{{color:var(--muted);font-size:.85rem;margin:0 0 16px}}
 h2{{font-size:1.1rem;margin:26px 0 8px;padding-bottom:5px;border-bottom:2px solid var(--line)}}
 table{{border-collapse:collapse;width:100%;font-size:.9rem}}
 th,td{{text-align:left;vertical-align:top;padding:6px 9px;border-bottom:1px solid var(--line)}}
 th{{font-size:.72rem;text-transform:uppercase;letter-spacing:.4px;color:var(--muted)}}
 td.emp{{font-weight:600;white-space:nowrap}} td.comp,td.num{{white-space:nowrap;color:#333}}
 td.det{{color:#333;font-size:.86rem}} a{{color:var(--link);text-decoration:none}} a:hover{{text-decoration:underline}}
 .badge{{font-size:.68rem;padding:1px 7px;border-radius:10px;text-transform:uppercase;letter-spacing:.3px;white-space:nowrap}}
 .p-alta{{background:#fde7e7;color:#a01818}} .p-media{{background:#fff2d6;color:#8a5a00}} .p-baja{{background:#eef0f2;color:#555}}
 .r-wait{{background:#eef0f2;color:#555}} .r-ghost{{background:#e3e3e3;color:#444}} .r-no{{background:#fde7e7;color:#a01818}}
 .r-go{{background:#e2eefe;color:#1257d6}} .r-off{{background:#e3f7e8;color:#127a2e}}
 .count{{color:var(--muted);font-weight:400;font-size:.9rem}} .over{{color:#a01818;font-weight:600}}
 .cards{{display:flex;flex-wrap:wrap;gap:10px;margin:6px 0 4px}}
 .card{{border:1px solid var(--line);border-radius:10px;padding:10px 14px;min-width:120px}}
 .card .n{{font-size:1.5rem;font-weight:700;line-height:1}} .card .l{{font-size:.72rem;color:var(--muted);text-transform:uppercase;letter-spacing:.4px;margin-top:3px}}
 .foot{{margin-top:30px;color:var(--muted);font-size:.8rem;border-top:1px solid var(--line);padding-top:10px}}
</style></head><body>
<h1>Estado de la búsqueda de empleo</h1>
<p class="sub">Generado {now} · fuente <code>tracker.csv</code> · {total} roles · {n_contactos} contactos de red (aparte)</p>

<h2>📈 Funnel / métricas <span class="count">(sobre {N} enviadas)</span></h2>
<div class="cards">
 <div class="card"><div class="n">{N}</div><div class="l">Enviadas</div></div>
 <div class="card"><div class="n">{respondieron} · {pct(respondieron)}</div><div class="l">Respondieron</div></div>
 <div class="card"><div class="n">{avanzaron} · {pct(avanzaron)}</div><div class="l">Avanzaron (screen+)</div></div>
 <div class="card"><div class="n">{res_counts['entrevista']}</div><div class="l">Entrevistas</div></div>
 <div class="card"><div class="n">{res_counts['oferta']}</div><div class="l">Ofertas</div></div>
 <div class="card"><div class="n">{res_counts['rechazo']}</div><div class="l">Rechazos</div></div>
 <div class="card"><div class="n">{res_counts['pendiente']}</div><div class="l">Esperando</div></div>
 <div class="card"><div class="n">{res_counts['sin_respuesta']}</div><div class="l">Sin respuesta</div></div>
</div>
<p class="sub"><b>Tasa de respuesta {pct(respondieron)}</b> · tasa de avance {pct(avanzaron)}. Se actualiza al cargar
<code>resultado</code> en el CSV (valores: sin_respuesta / rechazo / screen / entrevista / oferta) y regenerar.</p>"""]

# --- Enviadas: tabla enriquecida con fecha/días/resultado/follow-up ---
if env:
    P.append(f'<h2>✅ Enviadas <span class="count">({N})</span></h2>')
    P.append('<table><thead><tr><th>Prio</th><th>Empresa</th><th>Rol</th><th>Enviada</th><th>Días</th><th>Resultado</th><th>Follow-up</th></tr></thead><tbody>')
    for r in sorted(env, key=lambda x:(sent_date(x) or date(2000,1,1)), reverse=True):
        sd=sent_date(r); fu=followup_date(r); res=resultado(r)
        dias = (TODAY-sd).days if sd else None
        fu_txt = "—"
        if fu:
            overdue = fu < TODAY and res=="pendiente"
            fu_txt = f'<span class="over">{fu.isoformat()} ⚠ vencido</span>' if overdue else fu.isoformat()
        P.append(f"<tr><td>{prio_badge(r.get('prioridad'))}</td><td class='emp'>{esc(r.get('nombre'))}</td>"
                 f"<td class='rol'>{linkify(r.get('rol_o_titulo'), r.get('link_o_contacto'))}</td>"
                 f"<td class='num'>{sd.isoformat() if sd else '—'}</td><td class='num'>{dias if dias is not None else '—'}</td>"
                 f"<td>{res_badge(res)}</td><td class='num'>{fu_txt}</td></tr>")
    P.append('</tbody></table>')

# --- resto de secciones ---
for key, title in SECTIONS:
    if key=="enviadas": continue
    rows=buckets[key]
    if not rows: continue
    P.append(f'<h2>{title} <span class="count">({len(rows)})</span></h2>')
    P.append('<table><thead><tr><th>Prio</th><th>Empresa</th><th>Rol</th><th>Comp</th>'
             + ('<th>Motivo</th>' if key=="descartadas" else '<th>Próxima acción</th>') + '</tr></thead><tbody>')
    for r in rows:
        det = esc(r.get("estado")) if key=="descartadas" else (esc(r.get("proxima_accion")) or "—")
        P.append(f"<tr><td>{prio_badge(r.get('prioridad'))}</td><td class='emp'>{esc(r.get('nombre'))}</td>"
                 f"<td class='rol'>{linkify(r.get('rol_o_titulo'), r.get('link_o_contacto'))}</td>"
                 f"<td class='comp'>{esc(r.get('comp_estimada')) or '—'}</td><td class='det'>{det}</td></tr>")
    P.append('</tbody></table>')

P.append('<p class="foot">Fuente: <code>pipeline/tracker.csv</code> · registrar respuestas en la columna '
         '<code>resultado</code> (sin_respuesta/rechazo/screen/entrevista/oferta) + <code>fecha_respuesta</code>, '
         'luego <code>python3 pipeline/regen-estado.py</code>. Detalle de cada aplicación en '
         '<code>pipeline/borradores-aplicaciones/</code>.</p></body></html>')

with open(OUT,"w",encoding="utf-8") as f:
    f.write("".join(P))
print(f"estado.html · {N} enviadas · respondieron={respondieron} ({pct(respondieron)}) · "
      f"avanzaron={avanzaron} · ofertas={res_counts['oferta']} · esperando={res_counts['pendiente']}")
