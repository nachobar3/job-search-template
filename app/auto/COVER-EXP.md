# Cover letters: flujo libre experimental (diseño 2026-11-25; implementado el mismo día, ver "Estado")

**Estado (2026-11-25):** implementado `app/auto/cover.mjs` + `prompts/cover_free.md` + `perfil/feedback-editorial.md` +
`memoria-agente/preferencias-busqueda-privadas.md` (mercado US movido ahí desde intereses/perspectives) + `callText` en `llm.mjs`.
Experimento corrido sobre los 5 mocks con cover letter (59, 60, 66, 68, 75): `app/data/exp-cover/review.md` (ciego) + `key.json`.
`claude -p` ahora corre con `GSTACK_SKILL_ROUTING=off`: el hook de gstack inyectaba texto y Opus lo comentaba en la carta.
**Resultado del review ciego (Ignacio, 2026-11-25):** A 4 aprobadas / 1 intermedia / 0 rechazadas · B 3/1/1 · C (Opus) 0/1/4 · D (histórico) 0/3/2.
Decisión: **A es el flujo productivo** para cover letters desde 2026-11-25 (`WF_COVER_MODE=free`, default; `legacy` = planner→writer→evaluador).
Implementado en `workflow.mjs → freeCover()`: una llamada autónoma a GPT (mismo modelo/params/prompt/contexto completo/orden de bloques que A),
el plan del planner se ignora para ese campo, sin evaluador editorial, sin reparaciones, fuera del evaluador global. `checkCover()` (Opus,
`prompts/factual_checker.md`) solo registra observaciones de veracidad → `needs_human_review` con el texto visible; nunca reescribe.
Tests: `app/auto/test/cover.test.mjs`. Preferencias editoriales del review → `perfil/feedback-editorial.md` (único cambio de contexto respecto de A).

Pedido de Ignacio: reproducir las condiciones en que ChatGPT (una interacción, menos contexto, sin planner ni evaluador) escribe
cartas mejores que el pipeline. Flujo alternativo SOLO para cover letters; el resto del workflow v2 (routing R1, factuales por
código, evaluador E1) no se toca.

## 1. Qué recibe hoy el writer de una cover letter (leído en `composer.mjs` / `workflow.mjs`)

Modo `brief` (default). System = `base.md` + `factual_integrity.md` + `strategies/cover_letter.md` + `voice.md` (40 líneas, 24 pares
EVITAR/NATURAL + lista de prohibidas) + framing notes (`voz-gpt.md`) + style sample (carta de Ripio). User = JSON con:
`hard_constraints` (idioma, max_chars, instrucción, interés declarado, qualifiers, framing, disputados, other_fields),
`brief` (intent, primary_hiring_need, objective, **central_idea**, **argument_units ≤3**, relevant_motivations elegidas por el planner),
`evidence` (solo los claims que eligió el planner), `cv_excerpt`, `company_brief`, `candidate_answers`, `previous_version`.
Después: evaluador (rúbrica relevance/evidence/coherence/seniority/voice, pass ≥80), hasta 2 reparaciones por campo, evaluador global.

Modo `simple` (`WF_WRITER_MODE=simple`, 2026-11-24) **no es lo que pide este brief**: sigue pasando por el planner (usa su
`central_idea_suggested` y sus `perspective_ids` como `declared_motivation`), por el evaluador y las reparaciones, y
`writer_simple.md` conserva la lista de prohibiciones de voz. Es un "brief más corto", no un writer con criterio propio.

**Por dónde entra el "mercado US"**: `intereses-motivaciones.md` ítem 1 (indexado como `int-1`, kind `interest`) y
`professional-perspectives.md` línea 16 (dentro de `per-what-he-is-drawn-to`). El planner los elige como motivación de nivel 3
("declared interest in this industry/domain") y el writer los desarrolla. En `cover_letter.md` figura incluso como ejemplo de
interés general. Los tres son contexto privado de búsqueda, no argumento para el empleador.

## 2. Diseño propuesto

### 2.1 Separación del contexto (archivos, no código)
Cinco categorías explícitas; el flujo libre recibe las primeras cuatro, nunca la quinta:

| Categoría | Fuente | Al writer libre |
|---|---|---|
| Hechos profesionales verificables | `perfil/bio-profesional-en.md` (sin "Facts to protect"); en contexto **completo** además `memoria-agente/experiencia-verificada.md` y las anécdotas | sí, como prosa (no como claims indexados) |
| Restricciones factuales | bio "Facts to protect" + `prompts/factual_integrity.md` + `evidence-overrides.json → disputed_claims[].scope` | sí, bloque corto "Factual constraints" |
| Intereses específicos (empresas, industrias, problemas) | `interes_declarado` del posting (`pipeline/respuestas/<slug>.json`) + `professional-perspectives.md` §Crypto, §Industries + `intereses-motivaciones.md` ítems 2-5 y bloques por industria | sí, bloque "Interests" |
| Feedback editorial del candidato | **nuevo** `perfil/feedback-editorial.md`, ≤15 líneas en sus palabras (ej. "no hace falta listar todas las limitaciones de una experiencia para ser honesto"; "no abrir con motivaciones genéricas") | sí, bloque "Feedback on previous letters" |
| Preferencias privadas de búsqueda | **nuevo** `memoria-agente/preferencias-busqueda-privadas.md`: se MUEVE ahí el ítem "Mercado US" de intereses-motivaciones y la línea de perspectives; también salario, remoto, nearshore como puerta de entrada | **no** |

Efecto colateral deliberado (único cambio al pipeline actual, pedido explícito): al mover el texto, `context.mjs` deja de
indexarlo y el planner no puede volver a elegir el mercado US como motivación. Sacar también la frase "A general interest (for
example, the US market)…" de `cover_letter.md`. Queda disponible solo si Ignacio lo escribe en `interes_declarado` de un puesto.

### 2.2 Prompt del writer libre
`app/auto/prompts/cover_free.md` = el texto de Ignacio tal cual (ver §5), sin ejemplos, sin estructura, sin prohibidas, sin JSON.
Salida: texto plano (la carta). Nada más en system. El user message es prosa con cinco bloques titulados:
`JOB DESCRIPTION` · `PROFESSIONAL BACKGROUND` · `INTERESTS` · `FACTUAL CONSTRAINTS` · `FEEDBACK ON PREVIOUS COVER LETTERS`
(+ `MAX LENGTH: n characters` cuando el form lo limita). Sin CV excerpt, sin company brief, sin posting "excerpt" recortado: JD completo.

### 2.3 Código nuevo: `app/auto/cover.mjs` (~100 líneas, independiente de workflow/planner/composer)
- `loadCoverContext(level)` → `{ background, interests, constraints, feedback }` leyendo los archivos de 2.1 con `scrub()` de
  `context.mjs` (reuso). `level: 'full' | 'reduced'` (reducido = bio + perspectives + intereses; completo suma experiencia-verificada
  y anécdotas).
- `composeCover({ posting, ctx, maxChars })` → `{ system, user }`.
- `writeCover({ posting, variant })` → llama al LLM y devuelve `{ texto, model, params, usage, ms, cost, input_exacto }`.
- `node app/auto/cover.mjs --experiment --postings 59,66,60,75,58,56` corre A/B/C por puesto y guarda todo (§3).
- Dentro del workflow, más adelante y detrás de flag `WF_COVER_MODE=free`: para `intent === 'cover_letter'` se saltea composer,
  evaluador y reparaciones; `write()` llama a `cover.mjs`; `claim_refs` vacío; estado `validated` directo. **No en este paso.**

### 2.4 Cambio mínimo en `llm.mjs`
Agregar `callText(stage, { system, user }, cfgOverride)`: mismo `openai()` sin `response_format` y mismo `claude()` devolviendo
`raw` tal cual. ~10 líneas; `callJson` no cambia. Variante C usa `cfgOverride = { backend: 'claude', model: 'opus' }`.

### 2.5 Checker factual separado (después del experimento, no ahora)
Un solo prompt: carta + bio + restricciones → lista de afirmaciones `unsupported | misleading | contradicted` con span. Sin
rúbrica, sin score, sin reescritura. Si marca algo, la carta va a `needs_human_review` con las marcas; nunca repara solo.
Se puede reusar el paso 1 de `evaluator.md` (extracción de claims) recortado; no el resto.

## 3. Experimento

**Puestos (6, con JD en DB y carta histórica del pipeline):** CodeRoad 59 (AI PO), CodeRoad 66 (Sr PM), Alpaca 60 (TPM infra),
Robots & Pencils 75 (Sr PM AI), UENI 58 (TPM AI, enviada), Arionkoder 56 (Sr PM Data, enviada). Cubre consultora, producto cripto,
infra, agencia; 4 con interés declarado posible, 2 sin. Alternativa si se quiere una cripto fuerte: Magic Eden 68.

| Variante | Modelo | Contexto | Prompt |
|---|---|---|---|
| A | `gpt-5.6-terra`, reasoning medium, verbosity low (= writer actual) | completo | `cover_free.md` |
| B | idem A, mismos parámetros | reducido | `cover_free.md` |
| C | Claude Opus (`claude -p` bare, como el planner) | reducido | `cover_free.md` |
| D | histórico: `answers.v_final` del field cover letter del posting | — | — (no se re-ejecuta) |

Salida por carta: `app/data/exp-cover/<slug>-<A|B|C>.json` con `{ system, user, output, model, params, usage, ms, cost_usd }`
(input exacto: lo que se envió, no una referencia). D se copia desde la DB con su trace si existe.
`app/data/exp-cover/review.md`: 24 cartas en orden aleatorio, etiquetadas `L01…L24`, agrupadas por puesto con el JD resumido
arriba, sin modelo ni variante. `key.json` aparte con la correspondencia. Ignacio marca por carta: enviaría sí/no · me representa ·
mejores argumentos disponibles · natural. Los scores del evaluador no entran.

Costo estimado: 18 llamadas (12 GPT ≈ 10-14k tokens de input cada una; 6 Opus). Tiempo ~10 min en paralelo.

Limitación conocida: no reproduce la interfaz de ChatGPT (memoria de cuenta, modelo/esfuerzo de la UI). Si la carta de ChatGPT que
le gustó a Ignacio se guarda en `app/data/exp-cover/reference-coderoad-59.md`, entra al review como una carta más (etiquetada).

## 4. Qué se reusa / qué se excluye

Reusa: `llm.mjs` (backends, dotenv, config de modelos), `context.mjs → scrub()` y rutas de fuentes, DB (`postings.jd_text`,
`answers` para D, `pipeline/respuestas/<slug>.json → interes_declarado`), convención de trazas en `app/data/`.
Excluye de este flujo: `planner.mjs`, `composer.mjs`, `strategies.mjs`, `evaluate.mjs` (field y global), ciclos de reparación,
`base.md`, `voice.md`, `cover_letter.md`, `writer_simple.md`, style sample de Ripio, `company_brief`, `cv_excerpt`, claims indexados y
`claim_refs`.
Sin cambios: routing R1/E1, factuales por código, Telegram, tracker, `run.mjs` (hasta integrar con `WF_COVER_MODE`).

## 5. Prompt (texto de Ignacio, va tal cual a `cover_free.md`)

Help me write a cover letter for this job.

I'm providing my professional background, interests, relevant factual constraints, and feedback on previous cover letters.

Based on what you know about me and what the company is looking for, write the cover letter you would recommend I submit.

Use your own judgment. Find the most compelling and relevant connections between my experience, interests, and the position. If I have expressed a genuine interest in the company or its industry, give it appropriate prominence.

Write a concise, natural, professional letter that represents me well. It should contain things that I, specifically, could say, rather than generic statements that could apply to most candidates.

Distinguish between background information that helps you understand me and information that belongs in the application itself. Do not invent motivations or misrepresent my experience.

Respect the factual constraints provided.

You are free to decide the content, structure, opening, and length. You do not need to address every requirement.

Return the cover letter in English.

## 6. Decisiones abiertas para Ignacio
1. ¿Mover "mercado US" fuera de las fuentes indexadas ahora (afecta también motivaciones del pipeline actual) o solo excluirlo del flujo libre?
2. Los 6 puestos propuestos, ¿van? ¿Entra la carta de ChatGPT como referencia en el review?
3. `feedback-editorial.md`: lo escribe él (ideal) o lo redacto yo desde este brief y lo corrige.
4. Idioma: el prompt fuerza inglés; para postings en español, cambiar la última línea por el idioma del posting.
