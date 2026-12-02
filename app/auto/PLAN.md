# Plan: proceso diario de postulación automática

Fecha: 2026-11-18. Estado: **CONSTRUIDO el mismo día (etapas 0-3)**; ver `app/README.md` para operar. Pendiente: etapa 4 (sin aprobación) solo si Ignacio lo pide. Este archivo queda como diseño.

Objetivo: cada mañana el sistema toma puestos no aplicados del tracker, verifica que sigan abiertos,
elige CV, arma las respuestas (datos objetivos directo; preguntas de desarrollo con ChatGPT con
contexto curado por Claude), y deja un **mock** de la aplicación. Ignacio ve los mocks en el
**tracker** (`pipeline/tracker.html`), en una solapa "Listos para aplicar / Aplicados" con todos
los campos completos, y ahí aprueba o rechaza. Aprobar dispara llenado y envío con Playwright.
**Telegram se usa solo para dudas puntuales dentro de una aplicación** ("¿cuántos años en X?",
"¿qué proyecto tuvo más impacto, SportClub o SimpleFi?"); las respuestas alimentan un banco de
anécdotas que se reutiliza.

---

## 1. Qué ya tenemos (y se reutiliza tal cual o con cambios chicos)

| Pieza | Dónde | Estado | Uso en el nuevo flujo |
|---|---|---|---|
| Base de puestos | `pipeline/tracker.csv` + `regen-tracker.py` + `tracker-server.py` (systemd, :8123) | vivo, 315 filas, vigencia verificada 2026-11-18 | cola de entrada: filas `estado_envio = no-aplicado` |
| Marcar aplicado en el CSV | `pipeline/mark-enviada.py`, `mark-estado.py` | vivo | se llama al terminar el envío |
| SQLite de aplicaciones | `app/db.js` (node:sqlite, sin deps): `postings`, `answers`, `flags`, `field_map`, `events` | vivo, 22 postings viejos | **es la base local pedida**: se extiende, no se crea otra |
| Server + UI de revisión | `app/server.js`, `app/public/` | vivo pero deprecado desde 2026-08-25 | queda sin uso: la revisión pasa a la solapa del tracker; se borra en etapa 3 |
| Worker Playwright | `app/worker/fill.js` | probado en Greenhouse/Ashby | ya hace: abrir form, **inventario de campos**, plan de llenado via `claude -p`, aplicar plan, detectar captcha, submit híbrido. Falta separar "inventario" de "llenar" |
| Adaptadores ATS | `app/worker/adapters/` greenhouse, ashby, generic | probados 2 | red de seguridad del plan |
| Datos fijos | `app/config/profile.json` | vivo | respuestas objetivas del form |
| Cliente OpenAI stdlib | `tools/deslop_gpt.py` (+ `tools/.env` con `OPENAI_API_KEY`) | vivo | patrón para el writer GPT; el detector queda como segundo pase anti-slop |
| Voz y hechos | `memoria-agente/writing-style-ignacio.md` (14 KB), `experiencia-verificada.md` (12 KB), `intereses-motivaciones.md`, `skills-evidence.md`, `no-production-claims-agentes.md`, `pipeline/adjuntos/carta-ripio-ignacio-barbero.txt` (norte de tono) | vivos | materia prima del context pack para GPT |
| CVs | `perfil/cv/src/*.md` + `cvs-meta.json` (tags: ai, pagos, cripto, liderazgo, producto, lang) + `md2pdf.py` + endpoints de CV en `tracker-server.py` | vivo, 7 CVs | selección por tags; crear variante nueva = nuevo .md + PDF |
| Research de empresa | agente `research-empresa`, briefs en `pipeline/empresas/*.html` | vivo | opcional: va al pack marcado "contexto, no obligatorio usar" |
| Rutina diaria headless | `~/CodeProjects/rutinas` (`core/claude.mjs` corre `claude -p --dangerously-skip-permissions --output-format json`; módulo `trabajo-updates.mjs`; `rutina.timer` 06:00) | vivo, corre todos los días | se agrega un módulo `trabajo-apply`; la sesión headless usa la suscripción, no API key |
| Verificación de vigencia | método en memoria `job-liveness-verification-method` (Playwright; getonbrd "Closed job", Ashby/Greenhouse/Lever API) | método, no script | se convierte en código dentro del paso de inventario |
| Playwright | `app/node_modules/playwright` + MCP | vivo | |

## 2. Qué falta

1. **Bot de Telegram.** No existe nada. Canal exclusivo de dudas puntuales de GPT/Claude durante
   el armado de una aplicación (y del aviso corto "hay N mocks nuevos en el tracker").
2. **Writer GPT con contexto curado.** Hoy GPT solo diagnostica; no escribe. Falta el script que arma
   el prompt desde un context pack y devuelve `{respuestas, preguntas_para_ignacio}` en JSON.
3. **Context pack selectivo por puesto** (Claude elige qué del banco va a GPT).
4. **Banco de anécdotas aprendido** desde las respuestas de Ignacio en Telegram.
5. **Paso "inventario sin llenar"** en el worker (hoy inventario y llenado van juntos) y la
   clasificación de campos: objetivo (profile) vs desarrollo (GPT) vs personal (nadie; se flaggea).
6. **Selección de CV y flujo "CV nuevo on hold".**
7. **Estados nuevos y tablas nuevas en SQLite** (mock, esperando input, aprobado, rechazado, cv pendiente).
8. **Solapa nueva en el tracker**: mocks listos para aplicar y aplicados, con todos los campos
   completos, botones Aprobar/Rechazar/Pedir cambio. Es la UI de revisión; reemplaza a `app/public`.
9. **Orquestador diario** que encadene todo y tolere cortes (cada puesto es independiente).
10. **Aviso de fin de corrida** por Telegram (una línea) y resumen en el tracker.

## 3. Diseño

### 3.1 Arquitectura (mínima)

```
rutina.timer 06:00 ──> rutinas/modules/trabajo-apply.mjs
                           │  (deterministico, Node; no es una sesión Claude)
                           ▼
                 app/auto/run.mjs  --mocks N        (cola: tracker.csv no-aplicado, prioridad Alta>Media)
                     por puesto:
                     1. worker inventory  → vivo? campos? JD texto?      (Playwright, sin llenar)
                     2. claude -p  "pack"  → context pack + CV elegido    (sesión headless, suscripción)
                     3. gpt_answer.py      → respuestas + dudas           (OpenAI API)
                     4. si dudas  → Telegram (pregunta puntual) → esperando_input
                        si no     → estado mock (visible en el tracker)
                     5. al final: un aviso corto por Telegram "N mocks nuevos, M esperando tu respuesta"
                           ▼
app/auto/telegram.mjs (proceso largo, systemd user service, long polling)
     - respuesta a una duda → guarda en DB + append memoria-agente/anecdotas.md → re-corre paso 3 del puesto
                           ▼
pipeline/tracker.html, solapa "Para aplicar / Aplicados"  (servida por tracker-server.py, :8123)
     - muestra cada mock: CV, campos objetivos, respuestas de desarrollo, personales pendientes
     - Aprobar               → POST /aplicar  → app/worker/fill.js <id> auto  → mark-enviada.py → regen
     - Rechazar [motivo]     → estado rechazado (motivo al banco de aprendizaje)
     - Pedir cambio [texto]  → re-corre GPT con la instrucción
```

Todo local. Un solo proceso nuevo permanente (el bot). `tracker-server.py` ya corre como service.

### 3.2 Base de datos: extensiones a `app/db.js`

- `postings`: columnas nuevas `tracker_link` (join con CSV), `jd_text`, `cv_file`, `cv_motivo`,
  `tg_message_id`. Estados nuevos en `ESTADOS`: `inventariado`, `esperando_input`, `mock`,
  `cv_pendiente`, `rechazado`. Se mantienen `aprobado`, `llenando`, `lleno_frenado`, `enviado`,
  `error`, `cerrado`.
- `answers`: columna `origen` (`profile` | `gpt` | `ignacio`) y `field_ref` (ref del inventario).
  `v_final` sigue siendo lo que se envía. Al enviar, el texto queda congelado acá: esto cubre el
  requisito "ver cada respuesta que se envió".
- Tabla nueva `preguntas`: `id, posting_id, pregunta, contexto, respuesta, tg_message_id, created_at, answered_at`.
- `field_map` ya existe: guarda el inventario crudo del form.

### 3.3 Inventario y vigencia (`app/worker/fill.js --inventory`)

Reutiliza `ensureForm` + `extractFields` + `detectCaptcha` que ya existen. Modo nuevo que:
1. Navega, captura `innerText` de la página del aviso (JD) antes de ir al form.
2. Detecta cerrado: marcadores de la memoria (getonbrd "Closed job", remoterocketship "no longer
   available", Ashby/Greenhouse/Lever por API del board), o `form_no_detectado`. Cerrado → se borra
   del CSV (regla vigente) y se registra evento.
3. Devuelve JSON `{vivo, jd_text, fields[], captcha}` y cierra el browser (headless).

### 3.4 Clasificación de campos y datos objetivos

Reglas simples por label/tipo, en `app/auto/classify.mjs`:
- `profile`: nombre, email, teléfono, linkedin, portfolio, ciudad, país, CV, salario (el acordado
  del puesto; si no hay, pregunta a Ignacio por Telegram, no default).
- `personal`: EEOC, diversidad, "¿conocés a alguien?", consentimientos, work authorization. No se
  responde; va listado en el mock para que lo decida Ignacio (regla del CLAUDE.md).
- `desarrollo`: textarea o texto largo con pregunta abierta. Va a GPT.
- `select/radio` con opciones: Claude ya los resuelve en el plan de llenado (mecanismo existente).

### 3.5 Context pack (sesión `claude -p`, suscripción)

Prompt pequeño con el JD, el inventario de preguntas de desarrollo y la lista de archivos del banco.
Claude escribe `app/data/packs/<slug>.json`:

```json
{
  "cv": {"file": "cv-master-en", "motivo": "...", "crear_nuevo": false, "brief_nuevo": null},
  "idioma": "en",
  "jd": "texto del posting (recortado a lo relevante)",
  "reglas_escritura": "writing-style-ignacio.md completo + no-production-claims (siempre)",
  "material": [
    {"fuente": "experiencia-verificada.md#sportclub", "texto": "...solo las secciones pertinentes..."},
    {"fuente": "anecdotas.md#...", "texto": "..."}
  ],
  "portfolio": "<profile.json → portfolio> (y qué proyectos de ahí referenciar)",
  "company_brief_opcional": "si existe pipeline/empresas/<slug>; marcado: 'contexto, no obligatorio usar'",
  "preguntas": [{"field_ref": 7, "label": "Why do you want to work here?", "max_chars": 1500}]
}
```

Claude es selectivo: pasa secciones, no archivos enteros (salvo las reglas de voz y los landmines
factuales, que van siempre). Si `crear_nuevo: true`, Claude genera `perfil/cv/src/cv-<slug>.md`
desde el master, `md2pdf.py` lo convierte, y el puesto queda `cv_pendiente` hasta aprobación por
el tracker (botón "Usar este CV" / "Usar master" en el detalle del mock). No se arma el mock con un CV sin aprobar.

### 3.6 Writer GPT (`tools/gpt_answer.py`, stdlib, mismo patrón que `deslop_gpt.py`)

- Responses API, modelo `gpt-5` (variable `GPT_WRITER_MODEL`), salida JSON estricta:
  `{"respuestas":[{"field_ref","texto"}], "preguntas_para_ignacio":[{"pregunta","por_que","para_field_ref"}], "notas"}`.
- System prompt = reglas de voz + lista de patrones de IA prohibidos (los de `writing-style-ignacio.md`
  y del `rewrite-system.md` existente) + guardrails factuales + "respuestas sucintas, directas, sin
  parafernalia; el company brief es opcional". Nunca inventar: si duda, pregunta.
- Si GPT devuelve preguntas, el puesto queda `esperando_input`; con las respuestas de Ignacio se
  re-corre con el pack ampliado. Máximo 2 rondas por puesto; a la tercera queda para revisión manual.
- Segundo pase: `deslop_gpt.py` sobre cada respuesta. Hallazgos `alto` → una reescritura más de GPT
  con los findings. Hallazgos `medio/bajo` se guardan en `diag_gpt` y se muestran en el mock.

### 3.7 Banco de aprendizaje

`memoria-agente/anecdotas.md`: cada respuesta de Ignacio por Telegram se agrega como
sección fechada: pregunta, respuesta textual, puesto que la motivó. Los rechazos con motivo también.
El paso 3.5 lo lee siempre. Es markdown plano: lo lee Claude, lo lee Ignacio, va a git.

### 3.8 Bot de Telegram (`app/auto/telegram.mjs`): solo dudas puntuales

- Node puro, `fetch` a `api.telegram.org`, long polling `getUpdates`. Sin librerías.
- Secrets en `tools/.env`: `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`. Ignora mensajes de otro chat.
- **Pregunta puntual** (de GPT en 3.6 o de Claude en 3.5): un mensaje por duda, con el puesto y por
  qué la necesita, ej. "Cobre · Tech Lead AI: ¿cuántos años estuviste en SimpleFi? Lo necesito para
  'years of experience with payments'". Ignacio responde citando el mensaje; el match es por
  `reply_to_message.message_id` → `preguntas.tg_message_id`. Con la respuesta se re-corre el paso 3.
- **Aviso de fin de corrida** (una línea): "3 mocks nuevos en el tracker, 1 esperando tu respuesta".
  Sin texto de las respuestas, sin botones: la revisión es en el tracker.
- Nada de aprobación ni mocks por Telegram.
- Systemd user service `trabajo-telegram.service` (igual que `tracker-server.service`).

### 3.9 Aprobar → enviar

Botón Aprobar en el tracker → `tracker-server.py` POST `/aplicar` → `node app/worker/fill.js <id> auto`. Ya implementa: llenar por plan de Claude,
subir CV, detectar captcha, submit si no hay captcha, `lleno_frenado` si hay. Cambios: aceptar las
respuestas desde `answers.v_final` con `field_ref` (hoy matchea por label), correr headless salvo
captcha (ahí abre headed y el tracker muestra "resolvé el captcha", además de un aviso por Telegram), y al `enviado` llamar
`pipeline/mark-enviada.py` + `regen-tracker.py` + `regen-estado.py`.

### 3.10 Tracker: solapa "Para aplicar / Aplicados"

`tracker-server.py` ya sirve `pipeline/` en :8123 y ya tiene endpoints POST. Se agrega:
- `GET /mocks` → lee `app/data/apps.db` con `sqlite3` (stdlib) y devuelve los postings en estado
  `mock`, `esperando_input`, `cv_pendiente`, `aprobado`, `llenando`, `lleno_frenado`, `enviado`,
  `rechazado`, con sus `answers`, `preguntas` pendientes y el CV elegido.
- `POST /mocks/<id>/aprobar`, `/rechazar` (motivo), `/cambio` (instrucción), `/aprobar-cv`.
- `tracker.html` (`regen-tracker.py`) gana una cuarta pestaña con dos filtros: **Para aplicar**
  (mock, esperando input, cv pendiente) y **Aplicados** (enviado, lleno frenado). Por puesto, un
  detalle expandible con TODOS los campos del form tal como irán: CV (link al PDF), campos objetivos
  (nombre, mail, salario, links), cada pregunta de desarrollo con su respuesta completa y editable,
  campos personales listados como "los decidís vos", dudas pendientes y hallazgos del detector.
  Botones: Aprobar · Rechazar · Pedir cambio · Guardar edición.
- En "Aplicados" queda congelado lo que se envió (los `v_final` al momento del submit). El brief de
  empresa en `pipeline/empresas/<slug>.html` linkea a ese detalle.
- `app/public` (la UI vieja de revisión) queda sin uso; se borra en la etapa 3.

### 3.11 Orquestador diario (`app/auto/run.mjs` + módulo `rutinas/modules/trabajo-apply.mjs`)

- Elige hasta `N` puestos (default 3) no aplicados, prioridad Alta primero, sin mock previo,
  sin `rechazado`. Cada puesto corre aislado con try/catch; un error no frena los demás.
- Logs en `app/data/auto-<fecha>.log`. Eventos en tabla `events`.
- El módulo de rutinas solo invoca `run.mjs` y arma la card con los contadores. Corre después de
  `trabajo-updates` (que ya trae puestos nuevos y respuestas de mail).
- Límites: 1 corrida/día; costo GPT estimado centavos por puesto; sesiones Claude cortas (pack).

## 4. Etapas

**Etapa 0 (2 a 3 h): Telegram + DB.** Bot con token nuevo, tabla `preguntas`, enviar y recibir una
duda de prueba, service de systemd. Columnas y estados nuevos en `db.js`.
Check: mando una pregunta desde el script, respondo citándola, aparece en la DB.

**Etapa 1 (1 día): mocks.** `fill.js --inventory`, `classify.mjs`, prompt del pack para `claude -p`,
`gpt_answer.py`, `run.mjs --mocks 3`, `GET /mocks` + solapa "Para aplicar" en el tracker con el
detalle completo (Aprobar/Rechazar todavía solo registran la decisión, no envían). Banco
`anecdotas.md`.
Check: 3 mocks reales visibles en el tracker con todos los campos; una duda de GPT que llega por
Telegram, la respondo y el mock se re-arma.

**Etapa 2 (medio día): aprobar = enviar.** Aprobar desde el tracker dispara `fill.js auto` con
`field_ref`, captcha se ve en el tracker y avisa por Telegram, `enviado` actualiza CSV y regenera HTML. Primero con `FILL_TEST_URL`
(`test-form.html`), después un puesto real sin captcha elegido por Ignacio.
Check: una aplicación real enviada desde el botón, fila del CSV marcada, brief con respuestas.

**Etapa 3 (medio día): rutina + CV nuevo + resumen.** Módulo `trabajo-apply` en rutinas, resumen
diario por Telegram (una línea), flujo `cv_pendiente`, pestaña "Aplicados" congelada, borrar
`app/public`. Segundo pase deslop.

**Etapa 4: control total.** Solo cuando Ignacio lo diga: `run.mjs --auto` salta la aprobación
para puestos sin preguntas personales ni captcha. No está en alcance ahora.

## 5. Decisiones tomadas en este plan (para no re-discutir)

- Se **extiende** `app/db.js` en vez de crear otra base. Es la DB local pedida.
- La revisión y aprobación son en el **tracker** (solapa nueva servida por `tracker-server.py`).
  Telegram es solo para dudas puntuales dentro de una aplicación y un aviso de fin de corrida.
- Orquestación **determinística en Node**; Claude y GPT solo en los pasos de criterio (pack, plan de
  llenado, respuestas). Más barato y debuggeable que una sesión Claude larga que "haga todo".
- Claude headless = suscripción (`claude -p`, como ya hace rutinas). GPT = API con `OPENAI_API_KEY` ya cargada.
- El company brief existente va al pack como **opcional**, marcado explícitamente.
- El bot ignora cualquier chat que no sea el de Ignacio. No manda mocks ni pide aprobaciones.
- Nada se envía sin Aprobar. Las preguntas personales/EEOC nunca las responde el sistema.

## 6. Qué necesito de Ignacio para arrancar

1. Crear el bot en Telegram (@BotFather), pegar `TELEGRAM_BOT_TOKEN` en `tools/.env`, mandarle
   un mensaje al bot (para obtener el chat id).
2. Confirmar `N` puestos por día (propongo 3) y el modelo GPT (propongo `gpt-5`, el mismo del detector).
3. Salario por defecto cuando el puesto no lo tiene anotado: ¿pregunta por Telegram (propuesto) o un
   valor fijo?
