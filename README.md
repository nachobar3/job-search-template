# Búsqueda laboral asistida por agentes

Repo para correr tu búsqueda de trabajo con Claude Code: un tracker de puestos, un pipeline que escribe las respuestas de
cada formulario en tu voz (con planner, writer y evaluador factual), llenado automático del form con Playwright y una rutina
diaria que busca puestos nuevos y envía lo que vos aprobaste. Nada se envía sin tu click en "Aprobar".

## Requisitos
Node ≥ 22 · Python 3 · Chromium (para los PDF del CV) · [Claude Code](https://claude.com/claude-code) con suscripción.
Todos los modelos corren por `claude -p` con esa suscripción. El modelo de cada etapa (el que escribe, el que planifica, el que
evalúa) se configura en `app/config/models.json`, o por env: `WF_WRITER_MODEL=sonnet`. Opcional: `backend: "openai"` con `OPENAI_API_KEY`.

## Empezar
```bash
git clone <este repo> trabajo && cd trabajo
# dejá tu CV y cualquier documento sobre vos en onboarding/input/
claude            # y escribí: /onboarding
```
`/onboarding` lee tus documentos, te pregunta lo que falte, genera el perfil que usa el pipeline, corre `setup.sh` y te pide
permiso para instalar la rutina diaria (`rutina/install.sh`: timer de systemd o crontab).

## Uso diario
- Tracker: `http://localhost:8123/tracker.html` (servidor: `python3 pipeline/tracker-server.py`). Solapa **Aplicaciones**: revisás textos, aprobás, rechazás o pedís un cambio.
- Cargar un puesto a mano: agregalo al `pipeline/tracker.csv` o `node app/auto/run.mjs --link <url>`.
- Rutina: `bash rutina/daily.sh` (envíos aprobados → follow-ups → mocks nuevos → prospección → regen).
- Más: `app/README.md`.

## Privacidad
Todo corre local. Tus datos quedan en `perfil/`, `memoria-agente/`, `app/config/`, `pipeline/`; las keys en `tools/.env` (ignorado por git).
Si publicás tu fork, hacelo privado o usá `make-template.sh` para exportar una copia sin datos personales.
