# App de postulaciones — flujo automático (2026-11-18)

Cada mañana (rutina 06:00, módulo `trabajo-apply` en `~/CodeProjects/rutinas`) el sistema toma hasta 5 puestos
no aplicados del tracker, verifica que sigan abiertos, elige CV, arma TODAS las respuestas del form y deja un
**mock**. el candidato lo revisa en `http://localhost:8123/tracker.html` → solapa **Aplicaciones**, y ahí aprueba
(= llenar y enviar con Playwright), rechaza o pide un cambio. **Telegram (@TrabajoApplicantBot) es solo para
dudas puntuales** que surgen armando una respuesta; se responde citando el mensaje.

```
app/auto/run.mjs        orquestador (Node). --mocks N | --posting <id> | --link <url>
app/auto/feedback.mjs   correcciones del candidato: todo par v_prev≠v_final ("Guardar" en el tracker) es un rechazo del borrador. Few-shot en cover.mjs y composer.mjs; `--repaso` (lunes, rutina) propone perfil/feedback-editorial.propuesta.md + aviso Telegram; el candidato revisa y reemplaza feedback-editorial.md
app/auto/submit.mjs     la rutina: envía todos los postings `aprobado` (fill-agent headless + verificación por mail)
app/worker/inventory.mjs  Playwright headless: ¿sigue abierto? + JD + inventario de campos (sin llenar)
app/auto/classify.mjs   campo → profile | personal | salary | desarrollo | screening | skip
app/auto/pack.mjs       claude -p (suscripción): elección de CV + idioma + salario → app/data/packs/<slug>.json (modo lite; el pack completo solo con APPLY_WORKFLOW=legacy)
app/auto/cover.mjs      COVER LETTERS LIBRES (2026-11-25, ver app/auto/COVER-EXP.md): una llamada autónoma a GPT con prompts/cover_free.md + contexto completo en prosa (bio, experiencia-verificada, anécdotas, perspectivas, intereses, feedback-editorial.md, restricciones) → prompts/factual_checker.md (Opus) solo registra observaciones. Sin planner/evaluador/reparaciones para ese campo. WF_COVER_MODE=legacy = flujo anterior.
app/auto/workflow.mjs   WORKFLOW v2 (2026-11-24, ver app/auto/WORKFLOW.md): context.mjs (índice de evidencia con estado) → planner.mjs (router+planner, 1 llamada) → composer.mjs (prompt determinista por estrategia, prompts/*.md) → writer GPT por campo → evaluate.mjs (checks de código + evaluador independiente + decisión) → reparación acotada → evaluador global. Traza por pregunta en app/data/traces/<slug>.html ("ver traza" en el tracker). Config: app/config/models.json (modelo por etapa), app/config/evidence-overrides.json (disputados, prohibidos, qualifiers, intervalos). Tests: node --test 'app/auto/test/*.test.mjs'
app/auto/research.mjs   claude -p con web: company brief (About Us único + actualidad) → pipeline/respuestas/<slug>.json + pipeline/empresas/<slug>.html; va al pack como contexto opcional (solo si hay preguntas de desarrollo)
app/auto/review.mjs     (legacy) claude -p revisa lo escrito por GPT contra TODO el banco → material extra + una ronda más de GPT
tools/gpt_answer.py     (legacy) ChatGPT escribe las respuestas desde el pack completo. Ambos corren solo con APPLY_WORKFLOW=legacy (rollback)
tools/deslop_gpt.py     detector anti-AI-slop (segundo pase; hallazgos altos/2+ medios → una reescritura)
app/worker/plan.mjs     plan de llenado: desde las respuestas guardadas (mock aprobado) o Claude sonnet
app/worker/fill-agent.mjs  LLENADO AGÉNTICO (default al Aprobar): Node abre Chromium visible con puerto CDP 9333 y lanza una sesión `claude -p` con Playwright MCP conectado a ese browser. Claude tiene los valores aprobados, el CV, la cover, los defaults y el contexto; itera hasta enviar, lee el código de Greenhouse del mail (mailcode.mjs), verifica la confirmación, y escribe app/data/fill-<id>.result.json. Si frena (captcha visual), el browser queda abierto.
app/worker/fill.js      worker determinístico anterior (FILL_MODE=script en el server para volver a usarlo).
app/auto/telegram.mjs   bot de dudas (systemd user: trabajo-telegram.service). Respuestas → DB + memoria-agente/anecdotas.md → re-arma el mock
app/auto/tg.mjs         envío a Telegram (fetch). Secrets en tools/.env: TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID, OPENAI_API_KEY
app/db.js               SQLite (node:sqlite): postings, answers (lo que se envía, por field_ref), preguntas, field_map, events
pipeline/tracker-server.py  GET /mocks · POST /mocks/<id>/aprobar|rechazar|cambio|aprobar-cv|usar-master|rearmar · POST /mocks/answer
```

Estados de un posting: `backlog → inventariado → esperando_input | cv_pendiente | mock → aprobado → llenando → enviado | revision_manual | verificar_envio`.
**Aprobar** solo encola. La rutina de la mañana corre primero `app/auto/submit.mjs`: envía cada aprobado con fill-agent headless,
espera el mail de confirmación del ATS (IMAP, `mailcode.mjs --confirm`) y recién ahí marca `enviado` + CSV. Sin mail →
`verificar_envio` (el candidato chequea y aprieta "Ya lo envié a mano"). Captcha u otro bloqueo → `revision_manual` (el candidato lo
envía a mano desde el link; las respuestas están en el mock). "Enviar ahora" en el tracker = el flujo viejo con browser visible
(`lleno_frenado` si frena). Tarea diaria del candidato: revisar textos y aprobar + enviar a mano los `revision_manual`.
Otros: `cerrado` (puesto ya no acepta; se marca en el CSV), `sin_form` (link de agregador sin form de aplicación; se marca en el CSV), `rechazado`, `error`.

## Correr a mano
```bash
node app/auto/run.mjs --mocks 3                 # lo que hace la rutina
node app/auto/run.mjs --link "https://…"        # un puesto puntual del tracker
node app/auto/run.mjs --posting 26              # re-armar (tras una duda respondida / pedir cambio)
node app/worker/inventory.mjs "https://…"       # solo inventario, imprime JSON
FILL_TEST_URL=http://localhost:5173/test-form.html FILL_HEADLESS=1 node app/worker/fill.js <id> dry   # probar el llenado sin tocar un ATS
systemctl --user status trabajo-telegram tracker-server
tail -f app/data/auto-$(date +%F).log           # log de la corrida; fill-<id>.log por envío
```

## Reglas que el código respeta
- Nada se envía sin el botón **Aprobar** en el tracker. Las preguntas personales/EEOC/consentimientos se listan y las decidel candidato en el form.
- Salario: lo fija Claude en el pack según `profile.json → compensacion` (rangos + guía por seniority + banda publicada); queda en `salario_pedido` y el motivo en el evento `salario`. Telegram solo si el pack no devolvió monto.
- Si Claude considera que ningún CV calza, crea uno nuevo (solo reordena bullets reales) y el posting queda `cv_pendiente` hasta que el candidato elige "usar este CV" o "usar el master".
- Las respuestas del candidato por Telegram y los motivos de rechazo quedan en `memoria-agente/anecdotas.md` y entran al pack de las próximas postulaciones.
- Un posting ya enviado conserva sus `answers` congeladas: es lo que se mandó (solapa Aplicaciones → "aplicadas").

## Legado
`app/server.js` + `app/public/` son la UI vieja de revisión (2026-08), ya no se usan salvo `public/test-form.html` para probar el worker. `pipeline/respuestas/*.json` es el seed histórico.
