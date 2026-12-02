#!/usr/bin/env python3
"""
md2pdf.py — Convierte un CV en Markdown a PDF de 1 página A4 (chromium headless,
sin dependencias nuevas), MISMO look que regen-pdfs.sh.

Uso:
    python3 md2pdf.py src/cv-master-en.md            # -> cv-master-en.pdf (en perfil/cv/)
    python3 md2pdf.py src/cv-master-en.md salida.pdf # ruta de salida explícita

Espaciado (interlineado + aire vertical): AUTOFIT por defecto.
    El espaciado es un único knob continuo `s` (0 = compacto, 1 = holgado "roomy").
    Autofit busca el mayor `s` que todavía entra en 1 página → llena la hoja sin
    dejar demasiado espacio al pie, cualquiera sea el largo del CV. No cambia el
    tamaño de fuente, sólo el aire (line-height, márgenes, padding).

    Override manual (si no querés autofit):
      - marcador en el .md:  <!-- cv:compact -->  |  <!-- cv:roomy -->  |  <!-- cv:s=0.4 -->
      - variable de entorno: CV_SPACING=compact | roomy | <número 0..1.5>
    Si el contenido no entra ni en compacto, avisa: recortá texto en el .md.

Markdown soportado (subset pensado para CVs):
    # H1   ## H2   ### H3
    ---            (línea horizontal / separador de secciones)
    - bullet       (o * bullet)
    **negrita**  *itálica*  _itálica_  [texto](url)
    Párrafos = bloques de texto separados por línea en blanco.
    El primer `**...**` justo debajo del `# Nombre` se estila como subtítulo (h1+p).
"""
import sys, re, html, subprocess, tempfile, os, shutil

# Rango del autofit. s=0 reproduce el CSS "compacto" histórico; s=1 el "roomy".
# Se permite s>1 para CVs muy cortos (más aire), con tope para que no se vea absurdo.
S_MIN, S_MAX, S_TOL = 0.0, 1.5, 0.04


def css(s):
    """Devuelve el <head><style>…<body> con el espaciado interpolado por `s`.

    Todos los valores son lineales en `s`: en s=0 coinciden con el CSS compacto
    original y en s=1 con el roomy. La fuente NO escala (sólo el aire vertical),
    así que la altura del contenido crece de forma monótona con `s` — lo que hace
    válido el binary-search del autofit."""
    lh   = 1.08 + 0.14 * s          # line-height del cuerpo
    padv = 5.5  + 2.5  * s          # padding vertical del body (mm)
    h1f  = 18.0 + 0.5  * s
    h1pm = 3.0  + 1.0  * s          # margen inferior del subtítulo (h1+p)
    h1pf = 9.3  + 0.2  * s
    h2mt, h2mb, h2f = 9.0 + 2.0 * s, 4.0 + 1.0 * s, 11.5 + 0.2 * s
    h3mt, h3mb, h3f = 6.0 + 2.0 * s, 1.0 + 1.0 * s, 10.4 + 0.1 * s
    pm   = 2.5  + 1.0  * s
    ulmt, ulmb = 2.0 + 1.0 * s, 4.0 + 1.0 * s
    lim  = 1.0  + 1.0  * s
    hrm  = 4.0  + 2.0  * s
    return (
        '<!DOCTYPE html><html lang="es"><head><meta charset="utf-8"><style>\n'
        '  @page{size:A4;margin:0}*{box-sizing:border-box}\n'
        f'  body{{font-family:"Helvetica Neue",Arial,sans-serif;color:#1a1a1a;font-size:10pt;'
        f'line-height:{lh:.3f};padding:{padv:.2f}mm 15mm;margin:0;max-width:none}}\n'
        f'  h1{{font-size:{h1f:.2f}pt;margin:0 0 1px;line-height:1.05}}'
        f'h1+p{{margin:0 0 {h1pm:.2f}px;color:#333;font-size:{h1pf:.2f}pt}}\n'
        f'  h2{{font-size:{h2f:.2f}pt;margin:{h2mt:.2f}px 0 {h2mb:.2f}px;padding-bottom:2px;'
        'border-bottom:1.5px solid #333;text-transform:uppercase;letter-spacing:.5px}\n'
        f'  h3{{font-size:{h3f:.2f}pt;margin:{h3mt:.2f}px 0 {h3mb:.2f}px}}'
        f'p{{margin:{pm:.2f}px 0}}ul{{margin:{ulmt:.2f}px 0 {ulmb:.2f}px;padding-left:17px}}'
        f'li{{margin:{lim:.2f}px 0}}\n'
        '  strong{color:#000}em{color:#333}a{color:#1a1a1a;text-decoration:none}'
        f'hr{{border:none;border-top:1px solid #ccc;margin:{hrm:.2f}px 0}}\n'
        '</style></head><body>'
    )


TAIL = '\n</body></html>\n'


def inline(text):
    """Aplica markdown inline sobre texto ya escapado."""
    text = html.escape(text, quote=False)
    text = re.sub(r'\[([^\]]+)\]\(([^)]+)\)', r'<a href="\2">\1</a>', text)   # [t](url)
    text = re.sub(r'\*\*([^*]+)\*\*', r'<strong>\1</strong>', text)            # **negrita**
    text = re.sub(r'(?<!\*)\*(?!\*)([^*]+?)\*(?!\*)', r'<em>\1</em>', text)     # *itálica*
    text = re.sub(r'(?<![A-Za-z0-9_])_([^_]+)_(?![A-Za-z0-9_])', r'<em>\1</em>', text)  # _itálica_
    return text


def convert(md):
    out, para, inlist = [], [], False

    def flush_para():
        nonlocal para
        if para:
            out.append('<p>' + inline(' '.join(para)) + '</p>')
            para = []

    def close_list():
        nonlocal inlist
        if inlist:
            out.append('</ul>')
            inlist = False

    for raw in md.split('\n'):
        s = raw.strip()
        if not s:
            flush_para(); close_list(); continue
        if re.match(r'^-{3,}$', s) or re.match(r'^\*{3,}$', s):
            flush_para(); close_list(); out.append('<hr />'); continue
        m = re.match(r'^(#{1,3})\s+(.*)$', s)
        if m:
            flush_para(); close_list()
            lvl = len(m.group(1))
            out.append(f'<h{lvl}>' + inline(m.group(2)) + f'</h{lvl}>'); continue
        m = re.match(r'^[-*]\s+(.*)$', s)
        if m:
            flush_para()
            if not inlist:
                out.append('<ul>'); inlist = True
            out.append('<li>' + inline(m.group(1)) + '</li>'); continue
        close_list()
        para.append(s)

    flush_para(); close_list()
    return '\n'.join(out)


def find_chrome():
    chrome = shutil.which('chromium') or shutil.which('google-chrome-stable') or shutil.which('google-chrome')
    if not chrome:
        sys.exit('no encontré chromium / google-chrome en el PATH')
    return chrome


def render(doc, out_pdf, chrome):
    """Escribe `doc` (HTML completo) a PDF con chromium headless."""
    with tempfile.NamedTemporaryFile('w', suffix='.html', delete=False, encoding='utf-8') as tmp:
        tmp.write(doc)
        tmp_path = tmp.name
    try:
        subprocess.run(
            [chrome, '--headless', '--no-sandbox', '--disable-gpu', '--no-pdf-header-footer',
             f'--print-to-pdf={out_pdf}', f'file://{tmp_path}'],
            check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    finally:
        os.unlink(tmp_path)


_PDFINFO = shutil.which('pdfinfo')


def page_count(pdf):
    """Nº de páginas del PDF (int), o None si no está pdfinfo."""
    if not _PDFINFO:
        return None
    r = subprocess.run([_PDFINFO, pdf], capture_output=True, text=True)
    for line in r.stdout.splitlines():
        if line.startswith('Pages:'):
            return int(line.split()[1])
    return None


def parse_override(raw_md):
    """Devuelve un `s` fijo si hay override manual (marcador o env), o None para autofit."""
    m = re.search(r'cv:s\s*=\s*([0-9.]+)', raw_md)
    if m:
        return float(m.group(1))
    if 'cv:compact' in raw_md:
        return S_MIN
    if 'cv:roomy' in raw_md:
        return 1.0
    env = os.environ.get('CV_SPACING')
    if env:
        env = env.strip().lower()
        if env == 'compact':
            return S_MIN
        if env == 'roomy':
            return 1.0
        try:
            return float(env)
        except ValueError:
            pass
    return None


def autofit(body, out_pdf, chrome):
    """Busca el mayor `s` que entra en 1 página y renderiza el PDF final ahí.

    Devuelve (s_elegido, páginas, motivo). Si pdfinfo no está, cae a roomy (s=1)
    sin poder medir. Si ni el compacto entra, avisa para recortar contenido."""
    fd, probe = tempfile.mkstemp(suffix='.pdf'); os.close(fd)

    def pages_at(s):
        render(css(s) + body + TAIL, probe, chrome)
        return page_count(probe)

    try:
        if not _PDFINFO:
            render(css(1.0) + body + TAIL, out_pdf, chrome)
            return 1.0, None, 'sin pdfinfo — no pude medir; usé roomy'

        # Si el más holgado ya entra, no hay nada que buscar: es el que más llena.
        if pages_at(S_MAX) == 1:
            render(css(S_MAX) + body + TAIL, out_pdf, chrome)
            return S_MAX, 1, 'contenido corto — máximo aire posible'

        # Si ni el más compacto entra, es overflow real de contenido.
        if pages_at(S_MIN) != 1:
            render(css(S_MIN) + body + TAIL, out_pdf, chrome)
            return S_MIN, page_count(out_pdf), 'OVERFLOW: no entra ni compacto — recortá texto'

        # Binary search del mayor `s` con 1 página (altura monótona en `s`).
        lo, hi, best = S_MIN, S_MAX, S_MIN
        while hi - lo > S_TOL:
            mid = (lo + hi) / 2
            if pages_at(mid) == 1:
                best, lo = mid, mid
            else:
                hi = mid
        render(css(best) + body + TAIL, out_pdf, chrome)
        return best, 1, 'autofit'
    finally:
        os.path.exists(probe) and os.unlink(probe)


def main():
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    src = sys.argv[1]
    if not os.path.isfile(src):
        sys.exit(f'no existe: {src}')
    base_dir = os.path.dirname(os.path.abspath(__file__))
    if len(sys.argv) >= 3:
        out_pdf = os.path.abspath(sys.argv[2])
    else:
        name = os.path.splitext(os.path.basename(src))[0]
        out_pdf = os.path.join(base_dir, name + '.pdf')

    with open(src, encoding='utf-8') as f:
        raw_md = f.read()
    body = convert(re.sub(r'<!--.*?-->', '', raw_md, flags=re.S))   # descartar comentarios HTML (marcadores)
    chrome = find_chrome()

    override = parse_override(raw_md)
    if override is not None:
        render(css(override) + body + TAIL, out_pdf, chrome)
        s_used, pages, why = override, page_count(out_pdf), f'override s={override:g}'
    else:
        s_used, pages, why = autofit(body, out_pdf, chrome)

    pg = '?' if pages is None else str(pages)
    warn = '  ⚠️ MÁS DE 1 PÁGINA — recortá contenido en el .md' if pg not in ('1', '?') else ''
    print(f'{os.path.relpath(out_pdf)} ({pg} pág · s={s_used:.2f} · {why}){warn}')


if __name__ == '__main__':
    main()
