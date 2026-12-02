# Repo de búsqueda laboral (plantilla)

Pipeline que arma postulaciones solas: `pipeline/tracker.csv` (puestos, fuente de verdad) → `app/auto/run.mjs` (verifica el
puesto, inventaría el form, elige CV, escribe TODAS las respuestas con planner → writer → evaluador) → mock en
`http://localhost:8123/tracker.html` solapa **Aplicaciones** → el candidato aprueba/rechaza/pide cambio → `submit.mjs` envía.
Operación: `app/README.md`. Diseño: `app/auto/WORKFLOW.md`, `app/auto/PLAN.md`, `app/auto/COVER-EXP.md`.

**Primera vez:** dejá tu CV y documentos en `onboarding/input/` y corré `/onboarding`.

**Regla de oro: NADA se envía ni se publica sin OK explícito del candidato.** El agente deja todo en punto de revisión.

**Identidad y hechos del candidato:** `app/config/profile.json` (datos fijos; `{{CANDIDATE}}` en los prompts),
`perfil/bio-profesional-en.md` (historia verificada), `memoria-agente/*` (contrato en `memoria-agente/README.md`),
`app/config/evidence-overrides.json` (claims prohibidos/disputados). El agente NUNCA inventa experiencia: un gap se reconoce.

**Tracker:** todo rol y su estado viven en `pipeline/tracker.csv`; la app SQLite es caché (`app/data/apps.db`). Tras editar el
CSV: `python3 pipeline/regen-tracker.py && python3 pipeline/regen-estado.py`. Follow-ups: `proxima_accion = "follow-up YYYY-MM-DD"`.

**Modelos:** `app/config/models.json` (default: todo Claude Code vía `claude -p`; el writer se cambia ahí o con `WF_WRITER_MODEL=`).

**Comandos:** `node app/auto/run.mjs --link <url>` arma un puesto puntual · `--mocks N` lo que hace la rutina ·
`bash rutina/daily.sh` rutina completa · `node --test 'app/auto/test/*.test.mjs'` tests · `node app/auto/context.mjs` índice de evidencia.
