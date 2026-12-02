#!/usr/bin/env python3
"""
Servidor local para pipeline/tracker.html — permite marcar aplicado/descartado
desde el navegador y que eso se ESCRIBA en tracker.csv (la única fuente de verdad),
no sólo en localStorage.

    python3 pipeline/tracker-server.py            # abre en :8123
    PORT=9000 python3 pipeline/tracker-server.py  # otro puerto

Luego abrí  http://localhost:8123/tracker.html

- GET /          -> redirige a /tracker.html
- GET /<archivo> -> sirve cualquier archivo de pipeline/ (tracker.html, empresas/*, etc.)
- POST /estado   -> body JSON {link, action}. action ∈ aplicado|descartado|reset.
                    Corre mark-estado.py (escritura QUIRÚRGICA: cambia sólo la celda
                    `estado` de la fila con ese link, preserva las demás columnas y el
                    historial) y luego regen-tracker.py (refresca la vista). Falla ruidoso:
                    si el script no matchea o revienta, devuelve el error, no lo esconde.

Sólo escribe filas que ya existen (match por link). Si el link no está en el CSV,
NO agrega una fila nueva desde acá (para no ensuciar el tracker con duplicados):
devuelve error y el navegador cae al fallback de localStorage.
"""
import csv, io, os, sys, json, subprocess, re, shutil, mimetypes, sqlite3
from datetime import datetime, timezone, timedelta
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HERE = os.path.dirname(os.path.abspath(__file__))
CSV = os.path.join(HERE, "tracker.csv")
MARK = os.path.join(HERE, "mark-estado.py")
REGEN = os.path.join(HERE, "regen-tracker.py")
PORT = int(os.environ.get("PORT", "8123"))
I_LINK = 8  # índice de link_o_contacto (igual que mark-estado.py)

# --- CVs: fuente editable en perfil/cv/src/*.md, PDF con md2pdf.py (mismo look) ---
CV_DIR = os.path.normpath(os.path.join(HERE, "..", "perfil", "cv"))
CV_SRC = os.path.join(CV_DIR, "src")
CV_OLD = os.path.join(CV_SRC, "old")
CV_META = os.path.join(CV_SRC, "cvs-meta.json")   # {name: {label, lang, tags}}
sys.path.insert(0, CV_DIR)
import md2pdf  # noqa: E402  (convert, css, TAIL)


# --- flujo automático: mocks en app/data/apps.db (la escribe app/auto/run.mjs; acá solo se lee + se disparan acciones) ---
REPO = os.path.normpath(os.path.join(HERE, ".."))
APPS_DB = os.path.join(REPO, "app", "data", "apps.db")
ANECDOTAS = os.path.join(REPO, "memoria-agente", "anecdotas.md")
NODE = shutil.which("node") or "node"
MOCK_ESTADOS = ("mock", "esperando_input", "rearmando", "cv_pendiente", "aprobado", "llenando", "lleno_frenado", "revision_manual", "verificar_envio", "enviado", "rechazado", "error")


def adb():
    c = sqlite3.connect(APPS_DB, timeout=10)
    c.row_factory = sqlite3.Row
    return c


def mocks_list():
    if not os.path.isfile(APPS_DB):
        return []
    with adb() as c:
        ps = c.execute(f"SELECT * FROM postings WHERE estado IN ({','.join('?'*len(MOCK_ESTADOS))}) ORDER BY id DESC", MOCK_ESTADOS).fetchall()
        out = []
        for p in ps:
            d = dict(p)
            d.pop("jd_text", None); d.pop("company_brief", None)
            d["answers"] = [dict(a) for a in c.execute("SELECT id, field_ref, field_type, pregunta, tipo, origen, v_final, diag_gpt, diag_claude FROM answers WHERE posting_id=? ORDER BY field_ref, id", (p["id"],))]
            for a in d["answers"]:
                try: a["diag_gpt"] = json.loads(a["diag_gpt"]) if a["diag_gpt"] else None
                except Exception: a["diag_gpt"] = None
                try: a["diag_claude"] = json.loads(a["diag_claude"]) if a["diag_claude"] else None
                except Exception: a["diag_claude"] = None
            d["trace"] = f"mocks/{d['id']}/trace" if os.path.isfile(os.path.join(REPO, "app", "data", "traces", f"{d['slug']}.html")) else None
            d["preguntas"] = [dict(q) for q in c.execute("SELECT id, pregunta, contexto, respuesta, answered_at FROM preguntas WHERE posting_id=? ORDER BY id", (p["id"],))]
            d["events"] = [dict(e) for e in c.execute("SELECT type, payload, created_at FROM events WHERE posting_id=? ORDER BY id DESC LIMIT 8", (p["id"],))]
            d["brief"] = f"empresas/{d['slug']}.html" if os.path.isfile(os.path.join(HERE, "empresas", f"{d['slug']}.html")) else None
            d["cv_pdf"] = f"/cv-pdf/{d['cv_file']}.pdf" if d.get("cv_file") and os.path.isfile(os.path.join(CV_DIR, f"{d['cv_file']}.pdf")) else None
            out.append(d)
        return out


def spawn_bg(args, logname):
    log = open(os.path.join(REPO, "app", "data", logname), "a")
    subprocess.Popen(args, cwd=REPO, stdout=log, stderr=subprocess.STDOUT, start_new_session=True)


def mock_post(path, body):
    m = re.fullmatch(r"/mocks/(\d+)/(aprobar|rechazar|cambio|aprobar-cv|usar-master|rearmar|enviado|detener)", path)
    if path == "/mocks/answer":
        with adb() as c:
            c.execute("UPDATE answers SET v_prev=v_final, v_final=?, updated_at=datetime('now') WHERE id=?", (body.get("texto", ""), int(body.get("id", 0))))
        return 200, {"ok": True}
    if not m:
        return 404, {"error": "not found"}
    pid, action = int(m.group(1)), m.group(2)
    now = __import__("datetime").datetime.utcnow().isoformat()
    with adb() as c:
        p = c.execute("SELECT * FROM postings WHERE id=?", (pid,)).fetchone()
        if not p:
            return 404, {"error": "posting no existe"}
        def ev(t, payload=None):
            c.execute("INSERT INTO events (posting_id, type, payload, created_at) VALUES (?,?,?,?)", (pid, t, json.dumps(payload) if payload else None, now))
        if action == "aprobar":
            if p["estado"] not in ("mock", "lleno_frenado", "revision_manual", "verificar_envio", "error"):
                return 400, {"error": f"no se puede aprobar en estado {p['estado']}"}
            c.execute("UPDATE postings SET estado='aprobado' WHERE id=?", (pid,)); ev("estado", {"estado": "aprobado", "por": "tracker"})
            c.commit()
            if not body.get("ahora"):  # default: queda en cola; la rutina de la mañana (app/auto/submit.mjs) lo envía
                return 200, {"ok": True, "msg": "aprobado: la rutina lo envía (o usá 'Enviar ahora')"}
            worker = "fill.js" if os.environ.get("FILL_MODE") == "script" else "fill-agent.mjs"  # agente Claude por default
            spawn_bg([NODE, os.path.join(REPO, "app", "worker", worker), str(pid), "auto"], f"fill-{pid}.log")
            return 200, {"ok": True, "msg": "un agente Claude está llenando y enviando (browser visible; frena solo si hay captcha)"}
        if action == "detener":  # mata el agente de llenado (node + su sesión claude + su browser) de este puesto
            import signal
            killed = []
            pidf = os.path.join(REPO, "app", "data", f"fill-{pid}.pid")
            pids = []
            if os.path.isfile(pidf):
                try: pids.append(int(open(pidf).read().strip()))
                except Exception: pass
            r = subprocess.run(["pgrep", "-f", f"worker/fill(-agent)?\\.(mjs|js) {pid}( |$)"], capture_output=True, text=True)
            pids += [int(x) for x in r.stdout.split() if x.isdigit()]
            for q in set(pids):
                for fn in (lambda: os.killpg(q, signal.SIGKILL), lambda: os.kill(q, signal.SIGKILL)):
                    try: fn(); killed.append(q); break
                    except Exception: pass
            try: os.remove(pidf)
            except Exception: pass
            if p["estado"] in ("llenando", "aprobado"):
                c.execute("UPDATE postings SET estado='lleno_frenado' WHERE id=?", (pid,))
            ev("detenido", {"pids": killed, "por": "tracker"})
            return 200, {"ok": True, "detenidos": killed, "msg": f"{len(killed)} proceso(s) detenido(s)" if killed else "no había ningún agente corriendo"}
        if action == "enviado":  # Ignacio envió a mano (captcha / sin confirmación): congelar y marcar el CSV
            c.execute("UPDATE postings SET estado='enviado', enviado_at=? WHERE id=?", (now, pid)); ev("enviado", {"por": "candidato (a mano)"})
            c.commit()
            link = p["tracker_link"] or p["url"]
            r = subprocess.run([sys.executable, os.path.join(HERE, "mark-enviada.py"), "--link", link, "--nombre", p["empresa"] or "", "--rol", p["rol"] or ""], cwd=HERE, capture_output=True, text=True)
            subprocess.run([sys.executable, REGEN], cwd=HERE, capture_output=True, text=True)
            return 200, {"ok": True, "csv": r.returncode == 0, "detalle": (r.stderr or r.stdout)[-200:]}
        if action == "rechazar":
            motivo = (body.get("motivo") or "").strip()
            c.execute("UPDATE postings SET estado='rechazado' WHERE id=?", (pid,)); ev("rechazado", {"motivo": motivo})
            if motivo:
                with open(ANECDOTAS, "a", encoding="utf-8") as f:
                    f.write(f"\n## {hoy()} · {p['empresa']} · {p['rol']} · RECHAZO del mock\n**Motivo del candidato:** {motivo}\n")
            return 200, {"ok": True}
        if action in ("cambio", "rearmar") and p["estado"] == "enviado":
            return 400, {"error": "ya fue enviada: sus respuestas quedan congeladas"}
        if action == "cambio":
            instr = (body.get("instruccion") or "").strip()
            if not instr:
                return 400, {"error": "falta instruccion"}
            c.execute("UPDATE postings SET cambio_pedido=?, estado='inventariado' WHERE id=?", (instr, pid)); ev("cambio_pedido", {"instruccion": instr})
            c.commit()
            spawn_bg([NODE, os.path.join(REPO, "app", "auto", "run.mjs"), "--posting", str(pid)], f"auto-rearmado-{pid}.log")
            return 200, {"ok": True, "msg": "re-armando con tu instrucción"}
        if action == "rearmar":  # desde cero: inventario nuevo (el form puede haber cambiado) + respuestas nuevas
            c.execute("DELETE FROM field_map WHERE posting_id=?", (pid,))
            c.execute("UPDATE postings SET estado='inventariado' WHERE id=?", (pid,)); c.commit()
            spawn_bg([NODE, os.path.join(REPO, "app", "auto", "run.mjs"), "--posting", str(pid)], f"auto-rearmado-{pid}.log")
            return 200, {"ok": True}
        if action in ("aprobar-cv", "usar-master"):
            if action == "usar-master":
                c.execute("UPDATE postings SET cv_file=? WHERE id=?", ("cv-master-es" if (p["idioma"] or "en") == "es" else "cv-master-en", pid))
            c.execute("UPDATE postings SET estado='mock' WHERE id=?", (pid,)); ev("cv_decidido", {"action": action})
            return 200, {"ok": True}
    return 404, {"error": "not found"}


def cv_name_ok(name):
    return bool(re.fullmatch(r"[A-Za-z0-9._-]+", name or "")) and not name.startswith(".")


def cv_meta():
    try:
        with open(CV_META, encoding="utf-8") as f:
            return json.load(f)
    except FileNotFoundError:
        return {}


def cv_meta_save(meta):
    with open(CV_META, "w", encoding="utf-8") as f:
        json.dump(meta, f, ensure_ascii=False, indent=1, sort_keys=True)


def cv_list():
    meta = cv_meta()
    out = []
    for fn in sorted(os.listdir(CV_SRC)):
        if not fn.endswith(".md") or fn == "README.md":
            continue
        name = fn[:-3]
        m = meta.get(name, {})
        lang = m.get("lang") or ("es" if name.endswith("-es") else "en")
        pdf = os.path.join(CV_DIR, name + ".pdf")
        out.append({"name": name, "label": m.get("label") or name, "lang": lang,
                    "tags": m.get("tags", []), "mtime": int(os.path.getmtime(os.path.join(CV_SRC, fn))),
                    "pdf": os.path.exists(pdf)})
    return out


def hoy():
    return datetime.now(timezone(timedelta(hours=-3))).strftime("%Y-%m-%d")


def estado_para(action):
    f = hoy()
    if action == "aplicado":
        return f"aplicado {f}", f
    if action == "descartado":
        return f"Descartado {f}", f
    if action == "reset":
        return "", ""
    raise ValueError(f"action inválida: {action!r}")


def link_existe(link):
    """True si hay una fila en el CSV con ese link (para no crear duplicados)."""
    link = (link or "").strip()
    if not link:
        return False
    with open(CSV, encoding="utf-8", newline="") as f:
        for i, row in enumerate(csv.reader(f)):
            if i == 0:
                continue
            if len(row) > I_LINK and row[I_LINK].strip() == link:
                return True
    return False


class H(BaseHTTPRequestHandler):
    def log_message(self, *a):  # silencioso salvo errores
        pass

    def _json(self, code, obj):
        b = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("content-type", "application/json; charset=utf-8")
        self.send_header("content-length", str(len(b)))
        self.end_headers()
        self.wfile.write(b)

    def do_GET(self):
        path = self.path.split("?", 1)[0]
        if path == "/":
            self.send_response(302)
            self.send_header("location", "/tracker.html")
            self.end_headers()
            return
        qs = self.path.split("?", 1)[1] if "?" in self.path else ""
        q = dict(p.split("=", 1) for p in qs.split("&") if "=" in p)
        if path == "/cvs":
            return self._json(200, {"cvs": cv_list()})
        m = re.fullmatch(r"/mocks/(\d+)/trace", path)
        if m:  # traza del workflow v2: intención, plan, evidencia, prompts, respuesta, evaluación y correcciones por campo
            with adb() as c:
                p = c.execute("SELECT slug FROM postings WHERE id=?", (int(m.group(1)),)).fetchone()
            tr = os.path.join(REPO, "app", "data", "traces", f"{p['slug']}.html") if p else ""
            if not p or not os.path.isfile(tr):
                return self._json(404, {"error": "no hay traza para este posting (¿se armó con el flujo legacy?)"})
            with open(tr, "rb") as f:
                data = f.read()
            self.send_response(200); self.send_header("content-type", "text/html; charset=utf-8"); self.send_header("content-length", str(len(data))); self.send_header("cache-control", "no-store"); self.end_headers()
            return self.wfile.write(data)
        m = re.fullmatch(r"/mocks/(\d+)/contexto", path)
        if m:
            with adb() as c:
                p = c.execute("SELECT slug FROM postings WHERE id=?", (int(m.group(1)),)).fetchone()
            pack = os.path.join(REPO, "app", "data", "packs", f"{p['slug']}.json") if p else ""
            if not p or not os.path.isfile(pack):
                return self._json(404, {"error": "no hay pack para este posting"})
            r = subprocess.run([sys.executable, os.path.join(REPO, "tools", "gpt_answer.py"), "--pack", pack, "--dump"], capture_output=True, text=True, cwd=REPO)
            data = (r.stdout or r.stderr).encode("utf-8")
            self.send_response(200); self.send_header("content-type", "text/plain; charset=utf-8"); self.send_header("content-length", str(len(data))); self.end_headers()
            return self.wfile.write(data)
        if path == "/mocks":
            try:
                return self._json(200, {"mocks": mocks_list()})
            except Exception as e:
                return self._json(500, {"error": f"apps.db: {e}"})
        if path == "/cv":
            name = q.get("name", "")
            src = os.path.join(CV_SRC, name + ".md")
            if not cv_name_ok(name) or not os.path.isfile(src):
                return self._json(404, {"error": "cv no existe"})
            with open(src, encoding="utf-8") as f:
                return self._json(200, {"name": name, "md": f.read(), "meta": cv_meta().get(name, {})})
        rel = path.lstrip("/")
        if rel.startswith("cv-pdf/"):
            full = os.path.normpath(os.path.join(CV_DIR, rel[len("cv-pdf/"):]))
            if not full.startswith(CV_DIR):
                return self._json(404, {"error": "not found"})
        else:
            full = os.path.normpath(os.path.join(HERE, rel))
            if not full.startswith(HERE):
                return self._json(404, {"error": "not found"})
        if not os.path.isfile(full):
            return self._json(404, {"error": "not found"})
        ctype = mimetypes.guess_type(full)[0] or "application/octet-stream"
        if ctype.startswith("text/"):
            ctype += "; charset=utf-8"
        with open(full, "rb") as f:
            data = f.read()
        self.send_response(200)
        self.send_header("content-type", ctype)
        self.send_header("content-length", str(len(data)))
        # sin caché: tras un POST /estado el archivo se regenera; si el navegador
        # sirve la copia vieja, el estado "revierte" al refrescar. Forzamos re-fetch.
        self.send_header("cache-control", "no-store, no-cache, must-revalidate, max-age=0")
        self.send_header("pragma", "no-cache")
        self.send_header("expires", "0")
        self.end_headers()
        self.wfile.write(data)

    def do_POST(self):
        path = self.path.split("?", 1)[0]
        try:
            n = int(self.headers.get("content-length", 0))
            body = json.loads(self.rfile.read(n) or b"{}")
        except Exception as e:
            return self._json(400, {"error": f"body inválido: {e}"})
        if path.startswith("/cv"):
            return self.cv_post(path, body)
        if path.startswith("/mocks"):
            try:
                code, obj = mock_post(path, body)
            except Exception as e:
                code, obj = 500, {"error": str(e)}
            return self._json(code, obj)
        if path != "/estado":
            return self._json(404, {"error": "not found"})

        link = (body.get("link") or "").strip()
        action = body.get("action")
        try:
            estado, fecha = estado_para(action)
        except ValueError as e:
            return self._json(400, {"error": str(e)})

        if not link:
            return self._json(400, {"error": "fila sin link: no se puede persistir en el CSV desde acá"})
        if not link_existe(link):
            return self._json(404, {"error": f"link no está en tracker.csv: {link}"})

        # 1) escritura quirúrgica al CSV (mark-estado.py regenera estado.html adentro)
        r = subprocess.run([sys.executable, MARK, "--link", link, "--estado", estado],
                           cwd=HERE, capture_output=True, text=True)
        if r.returncode != 0:
            return self._json(500, {"error": "mark-estado falló", "detalle": (r.stderr or r.stdout)[:400]})

        # 2) regenerar tracker.html para que la próxima carga refleje el CSV
        rt = subprocess.run([sys.executable, REGEN], cwd=HERE, capture_output=True, text=True)
        if rt.returncode != 0:
            return self._json(500, {"error": "regen-tracker falló (CSV sí se actualizó)",
                                    "detalle": (rt.stderr or rt.stdout)[:400]})

        return self._json(200, {"ok": True, "action": action, "estado": estado, "fecha": fecha})


    # ---------------- CVs ----------------
    def cv_post(self, path, body):
        name = (body.get("name") or "").strip()
        if path == "/cv/preview":   # HTML con el mismo CSS del PDF, sin guardar
            md = body.get("md") or ""
            html = md2pdf.css(0.5) + md2pdf.convert(re.sub(r"<!--.*?-->", "", md, flags=re.S)) + md2pdf.TAIL
            return self._json(200, {"html": html})
        if not cv_name_ok(name):
            return self._json(400, {"error": "nombre inválido (letras, números, . _ -)"})
        src = os.path.join(CV_SRC, name + ".md")
        if path == "/cv/save":
            if "md" in body:
                with open(src, "w", encoding="utf-8") as f:
                    f.write(body["md"])
            if "meta" in body:
                meta = cv_meta()
                m = meta.setdefault(name, {})
                for k in ("label", "lang", "tags"):
                    if k in body["meta"]:
                        m[k] = body["meta"][k]
                cv_meta_save(meta)
            return self._json(200, {"ok": True})
        if not os.path.isfile(src):
            return self._json(404, {"error": "cv no existe"})
        if path == "/cv/pdf":
            r = subprocess.run([sys.executable, os.path.join(CV_DIR, "md2pdf.py"), src],
                               cwd=CV_DIR, capture_output=True, text=True)
            if r.returncode != 0:
                return self._json(500, {"error": "md2pdf falló", "detalle": (r.stderr or r.stdout)[:400]})
            return self._json(200, {"ok": True, "msg": r.stdout.strip(), "url": f"/cv-pdf/{name}.pdf"})
        if path == "/cv/copy":
            new = (body.get("new") or "").strip()
            dst = os.path.join(CV_SRC, new + ".md")
            if not cv_name_ok(new) or os.path.exists(dst):
                return self._json(400, {"error": "nombre nuevo inválido o ya existe"})
            shutil.copyfile(src, dst)
            meta = cv_meta(); meta[new] = dict(meta.get(name, {}), label=new); cv_meta_save(meta)
            return self._json(200, {"ok": True, "name": new})
        if path == "/cv/archive":
            os.makedirs(CV_OLD, exist_ok=True)
            shutil.move(src, os.path.join(CV_OLD, name + ".md"))
            meta = cv_meta(); meta.pop(name, None); cv_meta_save(meta)
            return self._json(200, {"ok": True})
        return self._json(404, {"error": "not found"})


if __name__ == "__main__":
    if not os.path.isfile(MARK) or not os.path.isfile(REGEN):
        sys.exit(f"faltan scripts en {HERE} (mark-estado.py / regen-tracker.py)")
    srv = ThreadingHTTPServer(("127.0.0.1", PORT), H)
    print(f"\n  Tracker con escritura al CSV → http://localhost:{PORT}/tracker.html")
    print(f"  (Ctrl-C para cortar)\n")
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        print("\n  chau\n")
