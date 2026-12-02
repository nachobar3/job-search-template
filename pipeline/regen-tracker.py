#!/usr/bin/env python3
"""
Genera pipeline/tracker.html — el MEDIO DE GESTIÓN de la búsqueda de empleo —
desde pipeline/tracker.csv (input/seed) + los company_brief de
pipeline/respuestas/*.json. Correr tras agregar puestos nuevos al CSV:

    python3 pipeline/regen-tracker.py

Enfoque (2026-08-25, decidido por Ignacio):
- Ya NO se usa la app para armar respuestas; Ignacio llena las aplicaciones a mano.
- tracker.html es el tablero vivo de puestos. Separa DOS estados:
    * estado_envio  : no-aplicado | aplicado | descartado | cerrado
    * estado_resp   : sin-respuesta | rechazado | entrevista | oferta  (solo si aplicado)
  Así se puede filtrar "aplicadas sin respuesta aún".
- Abre con filtro default = no-aplicado.
- Cada fila tiene botones de acción: ✓ Aplicado · ✕ Descartar · ↺ Reset.
  Los cambios se guardan en localStorage (sobreviven reinicio) y se pueden
  bajar con "Exportar CSV" para volcar al tracker.csv.
- El research por empresa (about us, valores, noticias) vive en
  pipeline/empresas/<slug>.html (generado desde company_brief) y se linkea 📄.

tracker.csv sigue siendo el input; el estado_envio/resp se DERIVA del texto libre
de la columna `estado` al generar. Cuando Ignacio marca cosas en el HTML, esos
overrides mandan (localStorage). Para persistir al CSV: Exportar CSV → reingerir.
"""
import csv, html, json, os, re, glob, unicodedata
from datetime import datetime, timezone, timedelta
from collections import Counter

HERE = os.path.dirname(os.path.abspath(__file__))
CSV = os.path.join(HERE, "tracker.csv")
OUT = os.path.join(HERE, "tracker.html")
RESP = os.path.join(HERE, "respuestas")
EMPRESAS_DIR = os.path.join(HERE, "empresas")

def esc(s): return html.escape((s or "").strip())

def norm(s):
    s = unicodedata.normalize("NFKD", (s or "").lower())
    s = "".join(c for c in s if not unicodedata.combining(c))
    return re.sub(r"[^a-z0-9]", "", s)

def slugify(s):
    s = unicodedata.normalize("NFKD", (s or "").lower())
    s = "".join(c for c in s if not unicodedata.combining(c))
    s = re.sub(r"[^a-z0-9]+", "-", s).strip("-")
    return s or "empresa"

# ---------- 1) clasificación estado libre -> (estado_envio, estado_resp) ----------
def clasificar(estado):
    e = (estado or "").lower()
    # respuesta (solo relevante si terminó aplicado)
    if re.search(r"rechaz|declinad|no move forward|not to move forward|posici[oó]n cubierta|cubierta|decided not", e):
        resp = "rechazado"
    elif re.search(r"entrevista|avanz[oó]|\binterview\b|call\b|agendad|screening", e):
        resp = "entrevista"
    elif re.search(r"oferta|\boffer\b", e):
        resp = "oferta"
    else:
        resp = "sin-respuesta"

    # envío (orden importa: enviada/aplicada gana sobre "soltada" posterior)
    if re.search(r"enviad|aplicad|aplic[oó]", e):
        envio = "aplicado"
    elif re.search(r"cerrad|board vacio|retirad|no aceptaba|ausente del board|404", e):
        envio = "cerrado"
        resp = "—"
    elif re.search(r"descart|no elegible|soltad|conflicto|reemplaz|pausad|en pausa|declinad|dudoso|incierto|watchlist|sin form", e):
        envio = "descartado"
        resp = "—"
    else:  # Nuevo, detectado, backlog, En armado, Verificado OPEN, Inbound…
        envio = "no-aplicado"
        resp = "—"
    if envio != "aplicado":
        resp = "—"
    return envio, resp

def ultima_fecha(estado):
    fechas = re.findall(r"\d{4}-\d{2}-\d{2}", estado or "")
    return fechas[-1] if fechas else ""

# ---------- 2) briefs por empresa desde respuestas/*.json ----------
def render_brief_html(d, slug):
    empresa = esc(d.get("empresa") or "Empresa")
    rol = esc(d.get("rol") or "")
    cb = d.get("company_brief") or {}
    parts = [f"""<!DOCTYPE html><html lang="es"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Brief — {empresa}</title>
<style>
 :root{{--ink:#1a1a1a;--muted:#666;--line:#e3e3e3;--link:#1257d6;}}
 *{{box-sizing:border-box}} body{{font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;
  color:var(--ink);line-height:1.5;max-width:820px;margin:0 auto;padding:22px 20px 70px}}
 a{{color:var(--link);text-decoration:none}} a:hover{{text-decoration:underline}}
 h1{{font-size:1.5rem;margin:0 0 2px}} .sub{{color:var(--muted);font-size:.9rem;margin:0 0 18px}}
 h2{{font-size:1.05rem;margin:26px 0 8px;border-bottom:1px solid var(--line);padding-bottom:4px}}
 .item{{border:1px solid var(--line);border-radius:10px;padding:11px 14px;margin:8px 0;background:#fafbfc}}
 .item b{{display:block;margin-bottom:3px}} .k{{color:var(--muted);font-size:.75rem;text-transform:uppercase;letter-spacing:.4px}}
 .meta{{color:var(--muted);font-size:.82rem}} ul{{margin:6px 0;padding-left:20px}}
 .back{{font-size:.9rem;font-weight:600}}
</style></head><body>
<p class="back"><a href="../tracker.html">← Tracker</a></p>
<h1>{empresa}</h1>
<p class="sub">{rol}</p>"""]

    if cb.get("brief"):
        parts.append("<h2>Brief de empresa (research para la postulación)</h2>")
        parts.append("<div class=\"item\" style=\"white-space:pre-wrap\">" + esc(cb["brief"]) + "</div>")
        if cb.get("fuentes"):
            parts.append("<h2>Fuentes</h2><ul>" + "".join(f"<li>{esc(u)}</li>" for u in cb["fuentes"]) + "</ul>")
    au = cb.get("about_us") or []
    if au:
        parts.append("<h2>Sobre la empresa · qué la hace única</h2>")
        for a in au:
            parts.append(f"""<div class="item"><b>{esc(a.get('punto'))}</b>
 <div class="meta"><span class="k">único</span> {esc(a.get('unico'))}</div>
 <div class="meta"><span class="k">referenciable</span> {esc(a.get('referenciable'))}</div></div>""")

    act = cb.get("actualidad") or []
    if act:
        parts.append("<h2>Actualidad · noticias recientes</h2>")
        for a in act:
            url = (a.get("url") or "").strip()
            titulo = esc(a.get("item"))
            head = f'<a href="{esc(url)}" target="_blank" rel="noopener">{titulo} ↗</a>' if url.startswith("http") else titulo
            parts.append(f"""<div class="item"><b>{head}</b>
 <div class="meta">{esc(a.get('fuente'))} · {esc(a.get('fecha'))}</div>
 <div class="meta"><span class="k">resonancia</span> {esc(a.get('resonancia'))}</div></div>""")

    usado = cb.get("usado_en_carta") or []
    if usado:
        parts.append("<h2>Ángulos usados en carta</h2><ul>")
        for u in usado:
            parts.append(f"<li><b>{esc(u.get('input'))}</b> → {esc(u.get('en_la_carta'))}</li>")
        parts.append("</ul>")

    fuentes = cb.get("fuentes") or []
    if fuentes:
        parts.append("<h2>Fuentes</h2><ul>")
        for u in fuentes:
            u = (u or "").strip()
            parts.append(f'<li><a href="{esc(u)}" target="_blank" rel="noopener">{esc(u)}</a></li>' if u.startswith("http") else f"<li>{esc(u)}</li>")
        parts.append("</ul>")

    nota = (cb.get("nota_no_verificado") or "").strip()
    if nota:
        parts.append(f'<h2>⚠️ No verificado</h2><div class="item">{esc(nota)}</div>')

    parts.append("</body></html>")
    return "\n".join(parts)

briefs_by_norm = {}   # norm(empresa) -> "slug.html"
os.makedirs(EMPRESAS_DIR, exist_ok=True)
n_briefs = 0
for f in sorted(glob.glob(os.path.join(RESP, "*.json"))):
    try:
        d = json.load(open(f, encoding="utf-8"))
    except Exception:
        continue
    if not d.get("company_brief"):
        continue
    empresa = d.get("empresa") or os.path.basename(f)
    slug = slugify(os.path.basename(f).replace(".json", ""))
    with open(os.path.join(EMPRESAS_DIR, slug + ".html"), "w", encoding="utf-8") as out:
        out.write(render_brief_html(d, slug))
    n_briefs += 1
    # indexar por varias claves para matchear con la columna nombre del CSV
    briefs_by_norm[norm(empresa)] = slug + ".html"
    # primera palabra significativa (Arionkoder, Clara, Cobre, Nango…)
    first = norm((empresa.split("/")[0]).split("(")[0])
    if first:
        briefs_by_norm.setdefault(first, slug + ".html")

def match_brief(nombre):
    n = norm(nombre)
    if not n:
        return ""
    if n in briefs_by_norm:
        return briefs_by_norm[n]
    for k, v in briefs_by_norm.items():
        if len(k) >= 4 and (k in n or n in k):
            return v
    return ""

# ---------- 3) leer CSV y construir registros ----------
rows = []
with open(CSV, newline="", encoding="utf-8") as f:
    for r in csv.DictReader(f):
        rows.append(r)

data = []
for r in rows:
    tipo = (r.get("tipo") or "").strip()
    if tipo == "contacto_red":
        continue  # los contactos de red no son postulaciones; se gestionan aparte
    estado_txt = (r.get("estado") or "").strip()
    envio, resp = clasificar(estado_txt)
    # la columna `resultado` es la fuente explicita: gana sobre la heuristica del texto libre
    # (que falla con negaciones tipo "sin ... ni rechazo")
    res = (r.get("resultado") or "").strip().lower()
    if res.startswith("rechazo"):                       resp = "rechazado"
    elif res.startswith(("entrevista", "screen")):     resp = "entrevista"
    elif res.startswith("oferta"):                      resp = "oferta"
    nombre = (r.get("nombre") or "").strip()
    data.append({
        "nombre": nombre,
        "rol": (r.get("rol_o_titulo") or "").strip(),
        "canal": (r.get("canal") or "").strip(),
        "prioridad": (r.get("prioridad") or "").strip(),
        "estado_txt": estado_txt,       # texto original (referencia)
        "envio": envio,                 # DERIVADO (seed; el override de localStorage manda)
        "resp": resp,                   # DERIVADO
        "fecha": ultima_fecha(estado_txt),
        "fit": (r.get("fit_notes") or "").strip(),
        "comp": (r.get("comp_estimada") or "").strip(),
        "link": (r.get("link_o_contacto") or "").strip(),
        "accion": (r.get("proxima_accion") or "").strip(),
        "resultado": (r.get("resultado") or "").strip(),
        "brief": match_brief(nombre),
        # track = eje de clasificación: "tech" (default, roles dev/IC de AI) vs
        # "liderazgo" (roles de liderazgo/transformación donde no se evalúa hands-on).
        "track": ((r.get("track") or "").strip().lower() or "tech"),
    })

import importlib.util as _ilu
_sp = _ilu.spec_from_file_location("followups", os.path.join(HERE, "followups.py")); _fu = _ilu.module_from_spec(_sp); _sp.loader.exec_module(_fu)
FU = _fu.vencidos()
FU_HTML = "".join(f'<li><b>{esc(x["nombre"])}</b> · {esc(x["rol"][:70])} · <span class="n">vencido {esc(x["fecha"])} ({x["dias"]}d)</span><br>{esc(x["accion"])}</li>' for x in FU)
FU_HTML = f'<div class="fu"><b>⏰ Follow-ups vencidos ({len(FU)})</b><ul>{FU_HTML}</ul></div>' if FU else ""
now = datetime.now(timezone(timedelta(hours=-3))).strftime("%Y-%m-%d %H:%M (BA)")
c_env = Counter(d["envio"] for d in data)
n_sinresp = sum(1 for d in data if d["envio"] == "aplicado" and d["resp"] == "sin-respuesta")
DATA_JSON = json.dumps(data, ensure_ascii=False)

# ---------- 4) HTML ----------
HTML = r"""<!DOCTYPE html><html lang="es"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>Tracker — puestos</title>
<style>
 :root{--ink:#1a1a1a;--muted:#666;--line:#e3e3e3;--link:#1257d6;}
 *{box-sizing:border-box} body{font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:var(--ink);
  line-height:1.4;max-width:1360px;margin:0 auto;padding:20px 18px 80px}
 h1{font-size:1.5rem;margin:0 0 2px} .sub{color:var(--muted);font-size:.85rem;margin:0 0 12px}
 .topnav{margin:0 0 12px;font-size:.9rem} .topnav a{font-weight:600;color:var(--link);text-decoration:none}
 .tabs{display:flex;gap:6px;margin:6px 0 12px;border-bottom:2px solid var(--line);flex-wrap:wrap}
 .tab{padding:8px 16px;border:none;background:none;font-size:.92rem;font-weight:600;color:var(--muted);cursor:pointer;
   border-bottom:2px solid transparent;margin-bottom:-2px}
 .tab:hover{color:var(--ink)} .tab.active{color:var(--link);border-bottom-color:var(--link)}
 .tab .tc{font-size:.72rem;color:var(--muted);font-weight:500;margin-left:5px}
 .mk{border:1px solid var(--line);border-radius:10px;margin:10px 0;background:#fff}
 .mk>summary{padding:10px 14px;cursor:pointer;display:flex;gap:10px;align-items:center;flex-wrap:wrap;list-style:none}
 .mk>summary::-webkit-details-marker{display:none} .mk>summary b{font-size:1rem}
 .mk .body{padding:4px 14px 14px;border-top:1px solid var(--line)}
 .mkbadge{font-size:.68rem;padding:1px 7px;border-radius:999px;text-decoration:none;margin-left:6px;white-space:nowrap}
 .mk .st{font-size:.72rem;padding:2px 8px;border-radius:999px;background:#eef;color:#225;font-weight:600;text-transform:uppercase}
 .mk .st.mock,.mkbadge.mock{background:#dbeafe;color:#1e3a8a} .mk .st.esperando_input,.mkbadge.esperando_input{background:#fff3cd;color:#7a4e00} .mk .st.cv_pendiente{background:#fde2e2;color:#8a1c1c} .mk .st.rearmando,.mkbadge.rearmando{background:#e5e7eb;color:#374151}
 .mk .st.enviado,.mkbadge.enviado{background:#d4edda;color:#155724} .mk .st.lleno_frenado,.mkbadge.lleno_frenado{background:#ffe5b4;color:#7a3e00} .mk .st.error,.mk .st.rechazado{background:#eee;color:#555}
 .mk .st.aprobado,.mk .st.llenando{background:#ede9fe;color:#4c1d95} .mk .st.revision_manual,.mkbadge.revision_manual{background:#fecaca;color:#7f1d1d} .mk .st.verificar_envio,.mkbadge.verificar_envio{background:#fef3c7;color:#78350f}
 .mk h4{margin:14px 0 6px;font-size:.82rem;color:var(--muted);text-transform:uppercase;letter-spacing:.4px}
 .mk .f{display:grid;grid-template-columns:260px 1fr;gap:6px 12px;padding:6px 0;border-bottom:1px dashed var(--line);font-size:.86rem}
 .mk .f .k{color:var(--muted)} .mk .f .v{white-space:pre-wrap} .mk .f .v.empty{color:#b00;font-style:italic}
 .mk textarea{width:100%;min-height:150px;font:inherit;font-size:.9rem;line-height:1.45;padding:8px;border:1px solid var(--line);border-radius:6px}
 .mk .dev{margin:10px 0 14px} .mk .dev .q{font-weight:600;margin-bottom:4px} .mk .dev .meta{font-size:.76rem;color:var(--muted);margin-top:3px}
 .mk .acts2{display:flex;gap:8px;flex-wrap:wrap;margin-top:12px} .mk .acts2 button{padding:7px 14px;border-radius:7px;border:1px solid var(--line);background:#fafafa;cursor:pointer;font-weight:600}
 .mk .acts2 .ok{background:#1b5e20;color:#fff;border-color:#1b5e20} .mk .acts2 .no{color:#8a1c1c} .mk .acts2 button:disabled{opacity:.4;cursor:not-allowed}
 .mk .diag{font-size:.78rem;color:#7a4e00;background:#fff8e6;padding:6px 8px;border-radius:6px;margin-top:4px}
 .mk .diag.ok{color:#1d5c2a;background:#e9f7ec} .mk .diag.warn{color:#8a1c1c;background:#fdeaea}
 .mk .duda{background:#fff3cd;padding:6px 10px;border-radius:6px;margin:4px 0;font-size:.85rem}
 .bar{position:sticky;top:0;background:#fff;padding:10px 0;border-bottom:1px solid var(--line);z-index:5;
  display:flex;flex-wrap:wrap;gap:8px;align-items:center}
 input[type=search]{flex:1;min-width:220px;padding:7px 11px;border:1px solid var(--line);border-radius:8px;font-size:.9rem}
 select,button.tool{padding:7px 9px;border:1px solid var(--line);border-radius:8px;font-size:.85rem;background:#fff;cursor:pointer}
 button.tool:hover{background:#f4f6f9}
 .n{color:var(--muted);font-size:.82rem;white-space:nowrap}
 th{position:relative} .rz{position:absolute;top:0;right:-3px;width:6px;height:100%;cursor:col-resize;user-select:none}
 .rz:hover{background:var(--link)} table{border-collapse:collapse;width:100%;font-size:.86rem;margin-top:10px}
 th,td{text-align:left;vertical-align:top;padding:6px 8px;border-bottom:1px solid var(--line)}
 th{font-size:.7rem;text-transform:uppercase;letter-spacing:.4px;color:var(--muted);cursor:pointer;user-select:none;position:sticky;top:var(--barh,52px);background:#fff;z-index:4}
 td.emp{font-weight:600;max-width:220px;overflow-wrap:anywhere} a{color:var(--link);text-decoration:none} a:hover{text-decoration:underline}
 .badge{font-size:.66rem;padding:1px 7px;border-radius:10px;text-transform:uppercase;letter-spacing:.3px;white-space:nowrap;display:inline-block}
 .p-alta{background:#fde7e7;color:#a01818} .p-media{background:#fff2d6;color:#8a5a00} .p-baja{background:#eef0f2;color:#555} .p-{background:#f4f5f7;color:#888}
 .ev-aplicado{background:#e3f7e8;color:#127a2e} .ev-no-aplicado{background:#fff2d6;color:#8a5a00}
 .ev-descartado{background:#f0f0f0;color:#999} .ev-cerrado{background:#efe7f7;color:#7a3ea0}
 .re-sin-respuesta{background:#eef2ff;color:#3a52c4} .re-rechazado{background:#fdecec;color:#b03030}
 .re-entrevista{background:#e3f7e8;color:#127a2e} .re-oferta{background:#dff5d8;color:#2a7a12} .re-{background:transparent;color:#bbb}
 tr.row-descartado td,tr.row-cerrado td{opacity:.55}
 .fit{color:#444;max-width:320px} .acts{white-space:nowrap}
 .abtn{font-size:.72rem;padding:3px 7px;border-radius:7px;border:1px solid var(--line);background:#fff;cursor:pointer;margin-right:3px}
 .abtn.apply:hover{background:#e3f7e8;border-color:#9bd8ac} .abtn.discard:hover{background:#fdecec;border-color:#e0a3a3}
 .abtn.reset:hover{background:#eef} .brief{font-size:.8rem}
 .fu{border:1px solid #f0c36d;background:#fff8e6;border-radius:9px;padding:8px 14px;margin:4px 0 10px;font-size:.86rem} .fu ul{margin:6px 0 0;padding-left:18px} .fu li{margin:4px 0}
 .cards{display:flex;flex-wrap:wrap;gap:8px;margin:2px 0 6px}
 .card{border:1px solid var(--line);border-radius:9px;padding:7px 12px} .card b{font-size:1.15rem} .card span{color:var(--muted);font-size:.72rem;text-transform:uppercase;letter-spacing:.3px}
 .foot{margin-top:26px;color:var(--muted);font-size:.8rem;border-top:1px solid var(--line);padding-top:10px}
 #flash{position:fixed;left:50%;bottom:22px;transform:translateX(-50%);z-index:20;padding:9px 16px;border-radius:9px;font-size:.85rem;box-shadow:0 3px 14px rgba(0,0,0,.18);display:none;max-width:80vw}
 #flash.ok{background:#e3f7e8;color:#127a2e;border:1px solid #9bd8ac} #flash.err{background:#fdecec;color:#b03030;border:1px solid #e0a3a3}
</style></head><body>
<div class="topnav"><a href="WORK-LOG.html">&#127968; Índice</a> &nbsp;·&nbsp; <a href="estado.html">📈 Estado / funnel</a> &nbsp;·&nbsp; <a href="cvs.html">📄 CVs</a></div>
<h1>Tracker — puestos</h1>
<p class="sub">Generado __NOW__ · __NTOTAL__ puestos · __NBRIEFS__ briefs de empresa · input <code>tracker.csv</code> · <b id="modo"></b> · regenerar: <code>python3 pipeline/regen-tracker.py</code></p>
<div class="tabs" id="tabs">
 <button class="tab active" data-track="tech">Tech / IC <span class="tc" id="tc_tech"></span></button>
 <button class="tab" data-track="liderazgo">Liderazgo / Transformación <span class="tc" id="tc_lid"></span></button>
 <button class="tab" data-track="">Todos <span class="tc" id="tc_all"></span></button>
 <button class="tab" data-track="mocks">Aplicaciones <span class="tc" id="tc_mocks"></span></button>
</div>
<div id="mocksView" hidden>
 <div class="bar" style="position:static">
  <select id="fmock"><option value="">todas (pendientes arriba, enviadas abajo)</option><option value="para-aplicar">solo para aplicar</option><option value="aplicadas">solo enviadas</option></select>
  <span class="n" id="mcnt"></span>
  <button class="tool" onclick="loadMocks()">↻ Recargar</button>
  <span class="n">corrida manual: <code>node app/auto/run.mjs --mocks 3</code></span>
 </div>
 <div id="mocks"></div>
</div>
<div id="tableView">
__FU__
<div class="cards">
 <div class="card"><b id="c_noap">·</b> <span>no aplicado</span></div>
 <div class="card"><b id="c_ap">·</b> <span>aplicadas</span></div>
 <div class="card"><b id="c_sinresp">·</b> <span>aplicadas sin respuesta</span></div>
 <div class="card"><b id="c_desc">·</b> <span>descartadas / cerradas</span></div>
</div>
<div class="bar">
 <input type="search" id="q" placeholder="Buscar empresa, rol, notas, canal…" autofocus>
 <select id="fenvio">
   <option value="no-aplicado">no aplicado</option>
   <option value="aplicado">aplicadas</option>
   <option value="aplicado-sinresp">aplicadas · sin respuesta</option>
   <option value="descartado">descartadas</option>
   <option value="cerrado">cerradas</option>
   <option value="">— todos —</option>
 </select>
 <select id="fprio"><option value="">toda prioridad</option><option value="Alta">Alta</option><option value="Media">Media</option><option value="Baja">Baja</option></select>
 <span class="n" id="cnt"></span>
 <button class="tool" id="exp">💾 Exportar CSV</button>
</div>
<div class="tw"><table id="t"><thead><tr>
 <th data-k="nombre">Empresa</th><th data-k="rol">Rol</th><th data-k="canal">Canal</th>
 <th data-k="prioridad">Prio</th><th data-k="comp">Comp</th>
 <th data-k="envio">Envío</th><th data-k="resp">Respuesta</th>
 <th data-k="fit">Fit / notas</th><th data-k="fecha">Fecha</th><th>Acciones</th>
</tr></thead><tbody id="tb"></tbody></table></div>
<p class="foot">Input: <code>pipeline/tracker.csv</code> (única fuente de verdad). Los puestos nuevos se cargan al CSV y se regenera esta vista. <b>Para que los botones escriban el estado en el CSV</b>, abrí este tablero servido: <code>python3 pipeline/tracker-server.py</code> → <code>http://localhost:8123/tracker.html</code>. Si lo abrís como archivo suelto (<code>file://</code>), los estados quedan sólo en el navegador (localStorage) y se vuelcan con <b>Exportar CSV</b>. Research por empresa en <code>pipeline/empresas/</code>.</p>
</div>
<script>
const DATA = __DATA__;
new ResizeObserver(()=>document.documentElement.style.setProperty('--barh',document.querySelector('.bar').offsetHeight+'px')).observe(document.querySelector('.bar'));
const LS_KEY = 'tracker_state_v1';
function idOf(d){ return (d.link && d.link.trim()) ? d.link.trim() : (d.nombre+'|'+d.rol); }
function loadState(){ try{return JSON.parse(localStorage.getItem(LS_KEY))||{};}catch(e){return {};} }
function saveState(s){ localStorage.setItem(LS_KEY, JSON.stringify(s)); }
let STATE = loadState();
// merge overrides sobre el seed derivado
// en modo servidor el CSV manda: los overrides de localStorage solo valen abriendo el archivo suelto (file://)
function eff(d){ const o=(location.protocol==='http:'||location.protocol==='https:') ? null : STATE[idOf(d)]; return o ? {envio:o.envio, resp:o.resp, fecha:o.fecha||d.fecha} : {envio:d.envio, resp:d.resp, fecha:d.fecha}; }

const tb=document.getElementById('tb'), q=document.getElementById('q'),
      fenvio=document.getElementById('fenvio'), fprio=document.getElementById('fprio'),
      cnt=document.getElementById('cnt');
let sortK=null, sortAsc=true;
let TRACK='tech';   // pestaña activa: 'tech' | 'liderazgo' | '' (todos)
function trackOf(d){ return (d.track||'tech'); }
function inTrack(d){ return !TRACK || trackOf(d)===TRACK; }
function esc(s){return (s||'').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));}
function prioBadge(p){const k=(p||'').toLowerCase();const cls=k==='alta'?'p-alta':k==='media'?'p-media':k==='baja'?'p-baja':'p-';return `<span class="badge ${cls}">${esc(p||'—')}</span>`;}
function link(text,url){url=(url||'').trim();return url.startsWith('http')?`<a href="${esc(url)}" target="_blank" rel="noopener">${esc(text)} ↗</a>`:esc(text||'—');}
function today(){const d=new Date();return d.toISOString().slice(0,10);}
const CAN_WRITE = location.protocol==='http:'||location.protocol==='https:';
document.getElementById('modo').textContent = CAN_WRITE
  ? 'modo servidor: los botones escriben en tracker.csv'
  : 'modo archivo (file://): los cambios viven en el navegador; para escribir al CSV corré tracker-server.py';

// mini-toast de feedback (éxito / error) — nada de fallos silenciosos
let _flashT=null;
function flash(msg, err){
  let el=document.getElementById('flash');
  if(!el){ el=document.createElement('div'); el.id='flash'; document.body.appendChild(el); }
  el.textContent=msg; el.className=err?'err':'ok'; el.style.display='block';
  clearTimeout(_flashT); _flashT=setTimeout(()=>{el.style.display='none';}, err?6000:2600);
}

// --- fallback file:// : override en localStorage (comportamiento histórico) ---
function setStateLS(d, envio, resp){
  const id=idOf(d);
  if(envio===null){ delete STATE[id]; }
  else { STATE[id]={envio, resp, fecha: envio==='aplicado' ? today() : (eff(d).fecha||'')}; }
  saveState(STATE); render();
}

// --- modo servidor : el estado se ESCRIBE en tracker.csv vía POST /estado ---
function applyLocal(d, action, fecha){
  if(action==='aplicado'){ d.envio='aplicado'; d.resp='sin-respuesta'; d.fecha=fecha; }
  else if(action==='descartado'){ d.envio='descartado'; d.resp='—'; d.fecha=fecha; }
  else { d.envio='no-aplicado'; d.resp='—'; }        // reset -> vuelve a no-aplicado
  delete STATE[idOf(d)]; saveState(STATE);           // el CSV manda: limpiamos override viejo
}
async function persist(d, action){
  const link=(d.link||'').trim();
  if(!CAN_WRITE || !link.startsWith('http')){
    const map={aplicado:['aplicado','sin-respuesta'],descartado:['descartado','—'],reset:[null,null]};
    setStateLS(d, ...map[action]);
    if(CAN_WRITE && !link.startsWith('http')) flash('Fila sin link http: guardado sólo en el navegador', true);
    return;
  }
  try{
    const r=await fetch('estado',{method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({link, action})});
    const j=await r.json().catch(()=>({error:'respuesta no-JSON'}));
    if(!r.ok||!j.ok) throw new Error(j.error||('HTTP '+r.status));
    applyLocal(d, action, j.fecha); render();
    flash(action==='reset' ? 'Reset escrito en el CSV' : ('Escrito en el CSV: '+j.estado));
  }catch(e){
    flash('No se pudo escribir el CSV: '+e.message+' — ¿está corriendo tracker-server.py?', true);
  }
}
window._apply=(i)=>persist(DATA[i],'aplicado');
window._discard=(i)=>persist(DATA[i],'descartado');
window._reset=(i)=>persist(DATA[i],'reset');

function counts(){
  let noap=0,ap=0,sinr=0,desc=0;
  DATA.filter(inTrack).forEach(d=>{const e=eff(d);
    if(e.envio==='no-aplicado')noap++;
    else if(e.envio==='aplicado'){ap++; if(e.resp==='sin-respuesta')sinr++;}
    else if(e.envio==='descartado'||e.envio==='cerrado')desc++;});
  c_noap.textContent=noap; c_ap.textContent=ap; c_sinresp.textContent=sinr; c_desc.textContent=desc;
  // contadores por pestaña (total de puestos en cada track)
  let nt=0,nl=0; DATA.forEach(d=>{ if(trackOf(d)==='liderazgo')nl++; else nt++; });
  tc_tech.textContent=nt; tc_lid.textContent=nl; tc_all.textContent=DATA.length;
}

function render(){
 const term=q.value.toLowerCase().trim(), fe=fenvio.value, pr=fprio.value;
 let list=DATA.map((d,i)=>({d,i,e:eff(d)})).filter(({d,e})=>{
   if(!inTrack(d)) return false;
   if(fe==='aplicado-sinresp'){ if(!(e.envio==='aplicado'&&e.resp==='sin-respuesta'))return false; }
   else if(fe && e.envio!==fe) return false;
   if(pr && (d.prioridad||'').toLowerCase()!==pr.toLowerCase()) return false;
   if(term){const hay=(d.nombre+' '+d.rol+' '+d.fit+' '+d.canal+' '+d.estado_txt+' '+d.accion+' '+d.comp).toLowerCase();if(!hay.includes(term))return false;}
   return true;
 });
 if(sortK){list=list.slice().sort((a,b)=>{const x=(a.d[sortK]||'').toLowerCase(),y=(b.d[sortK]||'').toLowerCase();return (x<y?-1:x>y?1:0)*(sortAsc?1:-1);});}
 tb.innerHTML=list.map(({d,i,e})=>{
   const brief = d.brief ? ` <a class="brief" href="empresas/${esc(d.brief)}" title="Research de empresa">📄</a>` : '';
   const respBadge = e.envio==='aplicado' ? `<span class="badge re-${e.resp}">${e.resp}</span>` : '<span class="badge re-">—</span>';
   return `<tr class="row-${e.envio}">
  <td class="emp">${esc(d.nombre||'—')}${brief}</td>
  <td>${link(d.rol, d.link)}${(()=>{const mk=MOCK_BY_LINK[(d.link||'').trim()]; return mk?` <a href="#" class="mkbadge st ${esc(mk.estado)}" onclick="goMock(${mk.id});return false;" title="esta fila tiene una aplicación armada: ver en Aplicaciones">📋 ${esc(mk.estado.replace('_',' '))}</a>`:'';})()}</td>
  <td>${esc(d.canal||'—')}</td>
  <td>${prioBadge(d.prioridad)}</td>
  <td>${esc(d.comp||'—')}</td>
  <td><span class="badge ev-${e.envio}">${e.envio}</span></td>
  <td>${respBadge}</td>
  <td class="fit">${esc(d.fit||'')}</td>
  <td>${esc(e.fecha||'')}</td>
  <td class="acts">
    <button class="abtn apply" onclick="_apply(${i})" title="Marcar como aplicado">✓ Aplicado</button>
    <button class="abtn discard" onclick="_discard(${i})" title="Descartar">✕</button>
    <button class="abtn reset" onclick="_reset(${i})" title="Volver al estado del CSV">↺</button>
  </td>
 </tr>`;}).join('');
 cnt.textContent=`${list.length} / ${DATA.length}`;
 counts();
}
[q,fenvio,fprio].forEach(el=>el.addEventListener('input',render));
document.querySelectorAll('#tabs .tab').forEach(t=>t.addEventListener('click',()=>{
  TRACK=t.dataset.track;
  document.querySelectorAll('#tabs .tab').forEach(x=>x.classList.toggle('active',x===t));
  const isM = TRACK==='mocks';
  document.getElementById('mocksView').hidden=!isM; document.getElementById('tableView').hidden=isM;
  if(isM) loadMocks(); else render();
}));

// ===== solapa Aplicaciones: mocks del flujo automático (app/data/apps.db vía GET /mocks) =====
let MOCKS=[]; let MOCK_BY_LINK={};
function indexMocks(){ MOCK_BY_LINK={}; MOCKS.forEach(m=>{ [m.tracker_link,m.url].forEach(u=>{ if(u) MOCK_BY_LINK[u.trim()]=m; }); }); }
function goRow(link){ const t=document.querySelector('#tabs .tab[data-track=""]'); t.click(); fenvio.value=''; q.value=link; render(); }
function goMock(id){ const t=document.querySelector('#tabs .tab[data-track="mocks"]'); t.click(); document.getElementById('fmock').value=''; setTimeout(()=>{ renderMocks(); const el=document.getElementById('mk'+id); if(el){ el.open=true; el.scrollIntoView({behavior:'smooth',block:'start'}); } }, 600); }
const PARA_APLICAR=['mock','esperando_input','rearmando','cv_pendiente','aprobado','llenando','error','revision_manual','verificar_envio'];
const APLICADAS=['enviado','lleno_frenado'];
async function loadMocks(){
  const box=document.getElementById('mocks');
  if(!CAN_WRITE){ box.innerHTML='<p class="foot">Esta solapa necesita el servidor: <code>python3 pipeline/tracker-server.py</code> → http://localhost:8123/tracker.html</p>'; return; }
  try{ const r=await fetch('mocks'); const j=await r.json(); if(j.error) throw new Error(j.error); MOCKS=j.mocks||[]; indexMocks(); }
  catch(e){ box.innerHTML='<p class="foot">No pude leer los mocks: '+esc(e.message)+'</p>'; return; }
  tc_mocks.textContent=MOCKS.filter(m=>PARA_APLICAR.includes(m.estado)).length;
  renderMocks();
}
function renderMocks(){
  const f=document.getElementById('fmock').value;
  const rank=m=>PARA_APLICAR.includes(m.estado)?0:APLICADAS.includes(m.estado)?1:2;
  const list=MOCKS.filter(m=>f==='para-aplicar'?PARA_APLICAR.includes(m.estado):f==='aplicadas'?APLICADAS.includes(m.estado):true).sort((a,b)=>rank(a)-rank(b)||b.id-a.id);
  document.getElementById('mcnt').textContent=list.length+' / '+MOCKS.length;
  const box=document.getElementById('mocks');
  if(!list.length){ box.innerHTML='<p class="foot">Nada acá todavía. La rutina de las 06:00 arma hasta 3 mocks por día; a mano: <code>node app/auto/run.mjs --mocks 3</code>.</p>'; return; }
  box.innerHTML=list.map(m=>{
    const dev=m.answers.filter(a=>a.tipo==='desarrollo'), pers=m.answers.filter(a=>a.tipo==='personal'), obj=m.answers.filter(a=>!['desarrollo','personal'].includes(a.tipo));
    const dudas=m.preguntas.filter(q=>!q.answered_at), resp=m.preguntas.filter(q=>q.answered_at);
    const ro = m.estado==='enviado'||m.estado==='rechazado';
    const sal=m.answers.find(a=>a.tipo==='salary');
    return `<details class="mk" id="mk${m.id}"><summary><span class="st ${m.estado}">${m.estado.replace('_',' ')}</span><b>${esc(m.empresa)}</b> · ${esc(m.rol)} <a href="${esc(m.url)}" target="_blank" rel="noopener">↗</a>${m.brief?` <a class="brief" href="${m.brief}" target="_blank" title="Research de empresa">📄 brief</a>`:''}
      ${(()=>{const row=DATA.find(d=>(d.link||'').trim()===(m.tracker_link||m.url||'').trim()); return row?`<a href="#" class="n" onclick="goRow(${JSON.stringify(row.link)});return false;" title="ver la fila en la tabla de puestos">⇢ puesto: ${esc(row.prioridad||'')} · ${esc(row.estado_txt||'')}</a>`:'<span class="n" style="color:#b00">sin fila en tracker.csv</span>';})()}
      <span class="n">${m.answers.length} campos · ${dev.length} desarrollo${dudas.length?' · <b style="color:#7a4e00">'+dudas.length+' duda(s) en Telegram</b>':''}${m.enviado_at?' · enviado '+esc(m.enviado_at.slice(0,10)):''}${m.estado==='lleno_frenado'?' · <b style="color:#7a3e00">browser abierto: revisá y enviá a mano</b>':''}</span></summary>
     <div class="body">
      <h4>CV</h4><div class="f"><span class="k">${m.cv_pdf?`<a href="${m.cv_pdf}" target="_blank">${esc(m.cv_file)} (PDF)</a>`:esc(m.cv_file||'default del perfil')}</span><span class="v">${esc(m.cv_motivo||'')}</span></div>
      ${m.estado==='cv_pendiente'?`<div class="acts2"><button class="ok" onclick="mockAct(${m.id},'aprobar-cv')">Usar este CV nuevo</button><button onclick="mockAct(${m.id},'usar-master')">Usar el master</button></div>`:''}
      ${dudas.length?'<h4>Dudas pendientes (respondé por Telegram citando el mensaje)</h4>'+dudas.map(q=>`<div class="duda">❓ ${esc(q.pregunta)}<div class="meta">${esc(q.contexto||'')}</div></div>`).join(''):''}
      ${resp.length?'<h4>Lo que ya respondiste</h4>'+resp.map(q=>`<div class="f"><span class="k">${esc(q.pregunta)}</span><span class="v">${esc(q.respuesta)}</span></div>`).join(''):''}
      <h4>Respuestas de desarrollo (editables; lo que se envía es lo que queda acá) · ${m.trace?`<a href="${m.trace}" target="_blank" title="intención · plan · evidencia · prompt · respuesta · evaluación · correcciones, por campo">ver traza del workflow ↗</a>`:`<a href="mocks/${m.id}/contexto" target="_blank">ver contexto exacto que recibió GPT ↗</a>`}</h4>
      ${dev.length?dev.map(a=>`<div class="dev"><div class="q">${esc(a.pregunta)}</div>
        <textarea id="a${a.id}" ${ro?'readonly':''}>${esc(a.v_final||'')}</textarea>
        <div class="meta">${a.v_final?a.v_final.length+' caracteres':'<b style="color:#b00">VACÍA</b>'} · origen ${esc(a.origen)}${ro?'':` · <button onclick="saveAns(${a.id})">Guardar</button>`}</div>
       </div>`).join(''):'<div class="f"><span class="v">(el form no tiene preguntas de desarrollo)</span></div>'}
      <h4>Campos objetivos y screening</h4>
      ${obj.map(a=>`<div class="f"><span class="k">${esc(a.pregunta)}</span><span class="v ${a.v_final?'':'empty'}">${esc(a.v_final||'(vacío)')}</span></div>`).join('')}
      ${pers.length?'<h4>Decisiones personales asumidas (revisalas; editá app/config/profile.json → decisiones para cambiar el default)</h4>'+pers.map(a=>`<div class="f"><span class="k">${esc(a.pregunta)}</span><span class="v ${a.v_final?'':'empty'}">${esc(a.v_final||(dudas.some(q=>(q.contexto||'').includes(a.pregunta.slice(0,40)))?'sin decidir: te lo pregunta por Telegram':'se deja en blanco (sin pregunta pendiente)'))}</span></div>`).join(''):''}
      ${ro?'':`<div class="acts2">
        <button class="ok" onclick="mockAct(${m.id},'aprobar')" ${['mock','error','lleno_frenado','revision_manual','verificar_envio'].includes(m.estado)?'':'disabled title="primero resolvé dudas / CV"'} title="queda en cola: la rutina de la mañana lo envía">✅ Aprobar</button>
        <button onclick="mockAct(${m.id},'aprobar-ahora')" ${['mock','error','lleno_frenado','revision_manual','verificar_envio'].includes(m.estado)?'':'disabled'} title="abre el browser y lo envía ya">🚀 Enviar ahora</button>
        <button class="no" onclick="mockReject(${m.id})">✕ Rechazar</button>
        <button onclick="mockChange(${m.id})">✏️ Pedir cambio</button>
        <button onclick="mockAct(${m.id},'rearmar')" title="volver a armar desde cero (inventario nuevo)">↻ Re-armar</button>
        <button class="${['lleno_frenado','revision_manual','verificar_envio'].includes(m.estado)?'ok':''}" onclick="mockAct(${m.id},'enviado')" title="ya lo enviaste vos en el browser: congela las respuestas y marca el tracker">📨 Ya lo envié a mano</button>
        ${['llenando','aprobado'].includes(m.estado)?`<button class="no" onclick="mockAct(${m.id},'detener')" title="mata la sesión de Claude que está llenando este form">⏹ Detener agente</button>`:''}
       </div>`}
      ${(()=>{const ev=m.events.find(e=>e.type==='review_claude'); if(!ev) return ''; let p={}; try{p=JSON.parse(ev.payload||'{}')}catch(e){} return `<h4>Revisión de Claude (contra todo el banco)</h4><div class="f"><span class="k">${p.ok?'sin faltantes':'pidió una ronda más a GPT'}${p.material_extra?' · +'+p.material_extra+' material':''}</span><span class="v">${esc(p.motivo||p.err||'')}</span></div>`;})()}
      <div class="meta" style="margin-top:10px;color:var(--muted);font-size:.74rem">${m.events.slice(0,4).map(e=>esc(e.created_at.slice(0,16))+' '+esc(e.type)).join(' · ')}</div>
     </div></details>`;}).join('');
}
async function mockPost(url, body){
  const r=await fetch(url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body||{})});
  const j=await r.json().catch(()=>({error:'respuesta inválida'}));
  if(!r.ok||j.error){ flash(j.error||('HTTP '+r.status), true); throw new Error(j.error||r.status); }
  return j;
}
async function mockAct(id, action){
  if(action==='aprobar' && !confirm('¿Aprobar? Queda en cola y la rutina de la mañana la envía (si hay captcha pasa a revisión manual).')) return;
  if(action==='aprobar-ahora'){ if(!confirm('¿Enviar AHORA? Se abre el browser, se llena y se envía (frena si hay captcha).')) return; const j=await mockPost('mocks/'+id+'/aprobar',{ahora:true}); flash(j.msg||'ok'); setTimeout(loadMocks,800); return; }
  if(action==='enviado' && !confirm('¿Marcar como ENVIADA (la mandaste vos en el browser)? Se congela y se marca en el tracker.')) return;
  const j=await mockPost(`mocks/${id}/${action}`); flash(j.msg||'ok'); setTimeout(loadMocks, 800);
}
async function mockReject(id){ const motivo=prompt('Motivo del rechazo (queda en el banco de aprendizaje; opcional):')||''; await mockPost(`mocks/${id}/rechazar`,{motivo}); flash('rechazado'); loadMocks(); }
async function mockChange(id){ const instruccion=prompt('¿Qué cambio querés? (va textual a GPT como instrucción tuya)'); if(!instruccion) return; const j=await mockPost(`mocks/${id}/cambio`,{instruccion}); flash(j.msg||'ok'); setTimeout(loadMocks,800); }
async function saveAns(id){ const texto=document.getElementById('a'+id).value; await mockPost('mocks/answer',{id,texto}); flash('guardado'); }
document.getElementById('fmock').addEventListener('change',renderMocks);
if(CAN_WRITE) fetch('mocks').then(r=>r.json()).then(j=>{MOCKS=j.mocks||[]; indexMocks(); tc_mocks.textContent=MOCKS.filter(m=>PARA_APLICAR.includes(m.estado)).length; render();}).catch(()=>{});
// --- ancho de columnas: arrastrar el borde derecho del header; persiste en localStorage ---
(()=>{const T=document.getElementById('t'),K='tracker-colw',ths=[...T.querySelectorAll('thead th')];
 const apply=w=>{if(!w)return;T.style.tableLayout='fixed';T.style.width=w.reduce((a,b)=>a+b,0)+'px';ths.forEach((th,i)=>th.style.width=w[i]+'px');};
 try{apply(JSON.parse(localStorage.getItem(K)));}catch(e){}
 ths.forEach((th,i)=>{const h=document.createElement('span');h.className='rz';th.appendChild(h);
  h.addEventListener('click',e=>e.stopPropagation());
  h.addEventListener('mousedown',e=>{e.preventDefault();e.stopPropagation();
   const w=ths.map(t=>t.offsetWidth),x0=e.clientX,w0=w[i];apply(w);
   const mv=e=>{w[i]=Math.max(40,w0+e.clientX-x0);apply(w);};
   const up=()=>{document.removeEventListener('mousemove',mv);document.removeEventListener('mouseup',up);localStorage.setItem(K,JSON.stringify(w));};
   document.addEventListener('mousemove',mv);document.addEventListener('mouseup',up);});
  h.addEventListener('dblclick',()=>{localStorage.removeItem(K);T.style.tableLayout='';T.style.width='';ths.forEach(t=>t.style.width='');});});
})();
document.querySelectorAll('#t th[data-k]').forEach(th=>th.addEventListener('click',()=>{const k=th.dataset.k;if(sortK===k)sortAsc=!sortAsc;else{sortK=k;sortAsc=true;}render();}));

document.getElementById('exp').addEventListener('click',()=>{
  const cols=['nombre','rol','canal','prioridad','comp','estado_envio','estado_resp','fecha','link','fit'];
  const q=v=>'"'+String(v||'').replace(/"/g,'""')+'"';
  const lines=[cols.join(',')];
  DATA.forEach(d=>{const e=eff(d);lines.push([d.nombre,d.rol,d.canal,d.prioridad,d.comp,e.envio,e.resp,e.fecha,d.link,d.fit].map(q).join(','));});
  const blob=new Blob([lines.join('\n')],{type:'text/csv'});
  const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download='tracker-export.csv';a.click();
});

render();
</script>
</body></html>"""

HTML = (HTML
    .replace("__FU__", FU_HTML).replace("__NOW__", esc(now))
    .replace("__NTOTAL__", str(len(data)))
    .replace("__NBRIEFS__", str(n_briefs))
    .replace("__DATA__", DATA_JSON))

with open(OUT, "w", encoding="utf-8") as f:
    f.write(HTML)

print(f"tracker.html · {len(data)} puestos · briefs={n_briefs} · "
      f"no-aplicado={c_env.get('no-aplicado',0)} aplicado={c_env.get('aplicado',0)} "
      f"(sin-respuesta={n_sinresp}) descartado={c_env.get('descartado',0)} cerrado={c_env.get('cerrado',0)}")
