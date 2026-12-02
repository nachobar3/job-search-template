# Workflow v2 de generación de respuestas (2026-11-24)

Implementación de `application-generation-workflow-spec.md` sobre el flujo automático existente (`app/auto/run.mjs`).
Las etapas de la spec son **responsabilidades lógicas**, no agentes: hay 4 tipos de llamada a LLM (planner, writer,
evaluador por respuesta, evaluador global) y todo lo demás es código determinista con traza.

```
run.mjs (sin cambios de interfaz: --mocks N | --posting <id> | --link <url>)
  inventory → classify → research → pack LITE (Claude: CV + idioma + salario)
  → workflow.mjs runApplication(application)                      ← NUEVO (APPLY_WORKFLOW=legacy vuelve al flujo anterior)
      context.mjs   servicio de contexto: índice de evidencia con procedencia/estado/qualifiers (bio, memoria, anécdotas,
                    perspectivas, intereses; portfolio NO) + overrides (app/config/evidence-overrides.json)
      planner.mjs   pre-ruteo determinista + UNA llamada router+planner (prompts/planner.md) + validación por código
      facts.mjs     resolver factual determinista (años por intervalos; opciones; "pedir dato" si no es verificable)
      composer.mjs  Prompt Composer determinista: módulos versionados (prompts/*.md) + plan + contexto resuelto
      → writer (GPT, 1 llamada por campo, en paralelo)
      evaluate.mjs  checks de código (largo, idioma, prohibidos, disputados, IDs) + evaluador independiente (1 llamada)
                    + decisión por código (score 0–4 → 0–100, umbral 80, ninguna dimensión < 3, blockers)
      reparación acotada (2 por campo, 6 por aplicación): writer | re-plan del campo | pregunta al candidato
      evaluador global (si ≥2 prosas) → reparación selectiva → re-revisión
      → contrato { respuestas:[{field_ref, texto}], preguntas_para_ignacio, notas } + estado por campo
      → traza app/data/traces/<slug>.json + .html  (tracker: "ver traza del workflow ↗")
  → deslop (GPT) solo DIAGNÓSTICO del texto final → planWithClaude (campos objetivos) → DB → Telegram
```

## Reutilizado tal cual
- `run.mjs` (cola, inventario, research, salario, plan de llenado, DB, Telegram, tracker) — solo cambió el paso 3.
- `classify.mjs` (clase de campo), `inventory.mjs`, `plan.mjs` (ahora recibe `hechos_verificados` para no adivinar años).
- `pack.mjs → runClaude` y la lógica de CV/salario (modo `lite`); el prompt completo sigue para `APPLY_WORKFLOW=legacy`.
- `tools/gpt_answer.py` + `review.mjs`: quedan como flujo legacy (rollback). Su aprendizaje se migró a módulos:
  - CRITERIO por tipo de pregunta → `prompts/strategies/*.md` (una estrategia por intención).
  - VOZ + 24 pares + EXTENSIÓN → `prompts/voice.md` (verbatim).
  - VERACIDAD + landmines → `prompts/factual_integrity.md` + `memoria-agente/voz-gpt.md` (va como módulo de framing en el system).
  - Criterios del revisor (`review.mjs` 0–4) → `prompts/evaluator.md`.
  - Reglas del pack ("material = hechos, no ángulos"; "liderar con el mejor caso"; jerarquía del interés declarado;
    motivación relevante al rol; no inventar gaps) → `prompts/planner.md`.
- `tools/deslop_gpt.py`: sigue como detector del texto final (se ve en el tracker). No reescribe.
- `tracker-server.py` / `regen-tracker.py`: misma solapa; se agregó el link a la traza y el badge de evaluación por respuesta.

## Refactorizado / nuevo
| Pieza | Antes | Ahora |
|---|---|---|
| Selección de contexto | Claude agéntico leía el banco y copiaba "material" al pack sin IDs ni estado | `context.mjs` indexa fuentes en caliente con `id`, `source`, `status`, `qualifiers`; el planner elige IDs; el writer recibe solo lo elegido |
| Intención de la pregunta | implícita en el system prompt de GPT | router determinista + planner estructurado; `intent` por campo, validado contra el registro |
| Plan | no existía (GPT decidía todo en una llamada) | plan de aplicación con idea central, evidencia elegida/descartada, reparto entre campos, reglas cruzadas |
| Veracidad | reglas en prosa dentro del prompt | prosa + checks de código (`evidence-overrides.json`) + evaluador con fuentes originales + decisión por código |
| Revisión | `review.mjs` holístico que AGREGABA material (así entró el dato disputado de NaturalOrder) | evaluador que solo devuelve hallazgos; la evidencia nueva sale del índice ya validado (re-plan) |
| Reparación | 1 ronda GPT con instrucción libre; reescritura solo por largo | ciclos acotados por campo y aplicación, target explícito (writer/planner/candidato), re-evaluación de lo cambiado |
| Factual | GPT escribía prosa | `facts.mjs` por intervalos verificables; unión de solapamientos; "pedir dato" si falta |
| Trazabilidad | pack JSON + log | traza por pregunta: intención → idea central → evidencia elegida/descartada → prompt (system/user, versiones) → respuesta → evaluación (código + LLM) → decisión → correcciones |

## Fuentes: inconsistencias encontradas y desambiguadas por Ignacio (2026-11-24; propagado a bio, memoria, prompts y `evidence-overrides.json`)
1. **NaturalOrder — sync de inventario Shopify/CrystalCommerce/Jumpseller + "comercios sin equipo técnico"**: solo en
   `portfolio/04-rango-de-constructor.html` (derivado) y en el pack/review de UENI. **En cuarentena** (`disputed`) hasta confirmación
   explícita. El HTML del portfolio no se editó (es publicación externa). Si Ignacio lo confirma: borrar la entrada de `disputed_claims`
   y agregar el hecho a la bio.
*desambiguación*: efectivamente hay sync de inventario de las tiendas hacia naturalorder, pero naturalorder no es una herramienta que les ayuda a tener su inventario synceado con sus tiendas. Syncea el inventario de sus tiendas con las colecciones en naturalorder.
   → aplicado: hecho verificado agregado a la bio (dirección tiendas → NaturalOrder); el bloqueo (`disputed`) ahora cubre solo el framing invertido y la inferencia "sin equipo técnico".
2. **Sedes SportClub**: bio EN dice *1,000+ locations*; CV master EN/ES dicen *250+ locations*; `user-profile.md` 1.000+. Dos números para
   el mismo hecho. El writer recibe el CV como "lo que ya tiene el lector", así que puede contradecirlo. Decidir uno y propagar.
*desambiguación*: vamos a usar 250+ locations en todos lados.
   → aplicado en bio EN/ES, user-profile, skills-evidence, experiencia-verificada.
3. **Verbo del piloto**: `no-production-claims-agentes.md` (2026-07-14) prohíbe "piloted/piloteé"; `voz-gpt.md` y `writing-style`
   traen el framing canónico "built and piloted…". Se aplicó la regla más reciente de Ignacio (`fp-piloted` = major → se corrige).
   Si prefiere permitir "piloted", quitar `fp-piloted` de `evidence-overrides.json`.
*desambiguación*: no usar 'pilotee'. decir siempre 'built', si es necesario: 'tested'. si pide 'production', indicar que no estuvo en producción, pero se probó y evaluó junto al equipo de customer service.
   → aplicado: framing canónico nuevo en voz-gpt, bio, factual_integrity, evaluator y qualifier; `fp-piloted` sigue (major).
4. **Atribución del piloto**: `experiencia-verificada.md` lo pone bajo "Rol: CEO & Product Lead (Cabotia)"; la bio bajo Muvinai (Head of
   Product & Engineering), SportClub = cliente. El qualifier del índice fija la versión de la bio.
*desambiguación*: no mencionar Cabotia. es un rol dentro de Muvinai la construcción de la plataforma.
   → aplicado: `fp-cabotia` (major) + nota en bio/prompts/qualifier; experiencia-verificada re-atribuido a Muvinai.
5. **Títulos**: Muvinai "CTO / Head of Product & Engineering" (bio) vs "Head of Product & Engineering" (CV); SimpleFi "CTO / Product Lead"
   (bio) vs "Product & Tech Lead" (CV). No contradicen, pero conviene unificar.
*desambiguación*: product & tech lead esta perfecto.
   → aplicado: SimpleFi = "Product & Tech Lead" en bio, voz-gpt, prompts y qualifier (Muvinai queda "Head of Product & Engineering" como en el CV).
6. **Fuentes viejas no indexadas a propósito**: `user-profile.md` (Cabotia/RaveUp "2025–hoy", SimpleFi "sigue activo"), `skills-evidence.md`
   ("su área más profunda y actual" = frase prohibida), `project-portfolio.md`, `bio-profesional.md` (ES = duplicado de la EN).
7. **Carta de Ripio**: "construir junto a Ale Romeo SimpleFi" implica cofundación. Va al writer solo como muestra de estilo con aviso
   explícito; nunca como evidencia (`style_only_sources`).
*desambiguación*: no entiendo la carta de ripio .- no es relevante, sólo para ripio. No cofundé simplefi, me uni temprano como tech & product lead.
   → aplicado: la carta ya no se pasa al writer (`style_only_sources` vacío); el framing es "joined early as Product & Tech Lead".
8. **Fecha de inicio de SimpleFi y de los agentes**: solo año/aprox → `precision: approx` en `intervals`; si un form pide el número exacto
   de años en IA/cripto, el sistema pregunta en vez de inventar.
*desambiguación*: respetar lo que indica el CV master . un año de solapamiento muvinai y simplefi. años en cripto podemos incluír 2019. 

## Desvíos respecto de la spec (y por qué)
- **Escala de evaluación 0–4 en todas las estrategias** (la spec mezcla 1–5 en §10 y 0–4 en el apéndice). Score = Σ peso·rating/4,
  umbral 80 y ninguna dimensión < 3 (`app/config/models.json → limits`). Sin calibrar contra revisión humana todavía: en la corrida real
  de UENI el evaluador (Claude) puntuó 60–71 y ambas respuestas terminaron en `needs_human_review` tras 2 reparaciones. Es honesto pero
  caro (10 min/aplicación). Ajustar `pass_score` cuando haya 5–10 casos revisados por Ignacio.
- **Portfolio: fuera del índice** (2026-11-24). Primero fue `unverified` (solo usable pidiendo confirmación); después Ignacio verificó uno por uno los ~20 claims que no tenían contraparte y se movieron a la bio (SimpleFi: activos, Lightspark, Manteca, cuotas, AA permit/fee-payer, despliegues; Muvinai: motor de cobros, AFIP, Discord, stack; agente: 2FA por **código** por email, no magic link; productos: binder-scanner con fallback a VLM por umbral, TaskApp, Salomon, FEL Guatemala + ARCA Argentina; GuildGate = **186 usuarios, 125 torneos**). La bio es la única fuente; el portfolio público queda como derivado a corregir (sedes, magic link, cifras de GuildGate, rol en SimpleFi).
- **Esquema de evidencia**: no se migró la bio a JSON; `context.mjs` deriva ítems/claims de los headings y bullets. Los qualifiers y
  disputados se declaran en `evidence-overrides.json` (correcciones explícitas = máxima autoridad). Es editable a mano.
- **Router + planner en una llamada** (lo permite la spec). Pre-ruteo determinista para cover explícita, años, EEOC y opciones.
- **Writers en paralelo** (una llamada por campo) en vez de una llamada para todo el pack: prompts más chicos y traza por pregunta.
- **Re-plan de un campo** = misma llamada del planner en "RE-PLAN MODE" con los hallazgos; devuelve el plan completo y se toma solo el campo.
- **Bloqueado ≠ éxito**: `blocked` (blockers factuales persistentes) → `texto: ""`; `needs_human_review` (calidad) → texto visible con badge
  rojo en el tracker. Nunca se aprueba por default si el evaluador no respondió.
- **Deslop se mantiene** como diagnóstico (continuidad del tracker), no como etapa de la spec.
- **Interés declarado del puesto**: `pipeline/respuestas/<slug>.json → interes_declarado` (string) o el texto de "Pedir cambio"
  (`candidate_instruction`). No hay UI para cargarlo todavía.
- **Modelos**: `models.json` por etapa. Primera corrida con los modelos anteriores (Claude default = Fable, ~100 s por llamada); desde
  2026-11-24 planner y evaluadores corren en **Opus** (decisión de Ignacio) y el writer sigue en GPT para cambiar un factor por vez. `WF_PLANNER_MODEL=sonnet`, `WF_EVALUATOR_MODEL=openai:gpt-5`, etc. para experimentar.

## Medido en la corrida real de UENI (2026-11-24, posting 58, fixture `app/auto/test/fixtures/ueni.json`)
| Etapa | Llamadas | Tiempo | Tokens (prompt/compl.) | Costo API reportado* |
|---|---|---|---|---|
| planner (claude default) | 4 (1 plan + 3 re-plan) | 410 s | ~85k cache + 30k out | 8.0 USD |
| writer (gpt-5.6-terra) | 6 | 90 s | 68k / 7k | API OpenAI |
| evaluador (claude default) | 5 | 397 s | ~50k/llamada | 5.8 USD |
| global (claude default) | 1 | 73 s | — | 1.0 USD |
*`total_cost_usd` de `claude -p`; con suscripción no se factura, pero es la referencia si se pasa a API. El planner con `sonnet` baja
latencia y costo; falta medir calidad. Traza completa: `app/data/traces/ueni-real-v2.html`.

Antes/después (cover UENI): la versión previa abría con "I've worked on products for merchants and small businesses that did not have
technical teams of their own… NaturalOrder now includes tools for small card stores to keep their online inventory in sync" (dato disputado,
interés declarado ausente). La v2 abre con el interés declarado traducido ("In recent years, I have led technology teams and owned product
definitions…"), usa el agente con su qualifier de piloto y el ~90% atribuido al equipo, y el dato disputado no aparece (el planner lo rechazó
explícitamente: `rejected_evidence`).

## Ajustes tras la revisión de Ignacio del re-armado de UENI (2026-11-24)
1. **best_candidate** (`workflow.mjs → pickBest`): entre todos los intentos de un campo se conserva la mejor versión VÁLIDA (sin blockers
   factuales ni de idioma) por score, no la última; una reparación global válida se prefiere si no pierde más de 5 puntos. La traza
   registra `final.best_attempt` y una nota cuando el elegido no es el último. Caso: el fit de UENI arrancó en 75 y terminó en 70.
2. **El planner define QUÉ, no CÓMO** (`prompts/planner.md`, `base.md`): outline de hasta 3 unidades expresadas como objetivo
   comunicacional; prohibido dictar frases, vocabulario, aperturas o cierres "obligatorios"; la única cita textual permitida es la del
   propio Ignacio (`candidate_instruction` / `declared_interest`). Si el plan contradice las reglas de voz, gana la voz. Caso: el planner
   impuso un cierre con "rather than".
3. **Jerarquía obligatoria de motivación** (planner, motivation, validación por código): (1) interés declarado para ESTE puesto,
   (2) interés declarado en la industria, (3) perspectivas generales, (4) fit inferido. Si existe `declared_interest` o
   `candidate_instruction` y el plan no lo pone como eje (`declared_motivation_refs`), el plan es inválido y se reintenta.
   Diagnóstico del caso UENI: en el re-armado real el interés **no llegó** al planner (la traza muestra `declared_interest: null`):
   solo existía como "pedir cambio" ya consumido; se guardó después en `pipeline/respuestas/<slug>.json → interes_declarado`. En la
   traza, el bloque "Interés declarado / instrucción de Ignacio" arriba de todo dice exactamente qué recibió el planner.

4. **Preguntas a Ignacio** (caso CodeRoad 2026-11-24: 14 dudas por Telegram, varias repetidas): (a) `run.mjs` deduplica contra TODAS
   las preguntas previas del posting (respondidas incluidas) y por campo; (b) un campo ya respondido por Ignacio no vuelve al resolver:
   lo redacta el writer con `candidate_answers`; (c) máximo una pregunta por campo; (d) el plan de llenado (`planWithClaude`) ya no
   recibe los campos de desarrollo, así no pregunta "decision:" por lo que el workflow dejó pendiente; (e) el planner recibe
   `fixed_candidate_data` (nivel de inglés, disponibilidad…) y tiene prohibido preguntar por campos factuales o por datos fijos;
   (f) "What/List/Describe … how many years" ya no se rutea como número. Pendiente (inventario): selects de Recruitee sin opciones
   capturadas → el plan de llenado no puede elegir y pregunta.

## Refactor planner → writer (2026-11-24, tarde): brief editorial, no guion
Diagnóstico (CodeRoad 59): el outline del planner llegaba al writer como instrucciones de ejecución ("Open with his declared reason…
keeping its distinctive point… verbatim quote for reference…"), más 10 cross_field_rules, 5 requisitos, el positioning y el
primary_hiring_need. El writer obedeció y unió tres ideas verdaderas pero independientes (mercado US, rechazo a vender humo,
evaluación de IA) en un argumento artificial.

**Qué recibe ahora el writer** (`composer.mjs`; el detalle completo sigue en la traza):
- `hard_constraints` (obligatorio): idioma, max_chars, instrucción/interés declarado de Ignacio, qualifiers de la evidencia elegida
  (`factual_constraints`), restricciones de framing, disputados.
- `brief` (orientativo): intent, necesidad principal, objetivo, idea central, hasta 3 `argument_units` (qué comunicar + evidencia
  que podría sustentarlo), motivaciones pertinentes, notas de complementariedad (máx. 6), y la nota "brief editorial, no guion".
- `evidence`: claims elegibles (sin qualifiers repetidos; están en hard_constraints).

| Antes (prompt del writer) | Ahora |
|---|---|
| `application_positioning` (frase del planner) | eliminado |
| `requirements` del posting (5) | eliminado (queda en traza) |
| `cross_field_rules` (10 reglas de prosa) | `cross_field_notes` cortas, máx. 6 |
| `outline` con instrucciones de ejecución | `argument_units`: qué comunicar, sin cómo |
| "Communicate the plan's argument; do not look for new arguments" | "editorial brief, not a script: omit, reorder, simplify" |
| evidencia elegida = contenido a cubrir | evidencia elegida = material disponible |

Eliminadas (writer): obligación de cubrir la evidencia seleccionada, los requisitos y el positioning; "follow the plan" en fit/experience;
la regla duplicada de no repetir texto en cover_letter. Pasaron a sugerencia: idea central, unidades argumentales, motivaciones, orden,
complementariedad. Se conservan obligatorias: veracidad y atribución, qualifiers y estado real de productos, tiempos verbales, métricas,
idioma/formato/extensión, instrucción e interés declarado de Ignacio, disputados, reglas de voz.

**Evaluador**: juzga el resultado, no la fidelidad al plan (lista explícita de no-defectos y defectos; "relación artificial entre ideas"
es defecto). Recibe solo objetivo + idea central como `planner_brief`. Las instrucciones de reparación describen defecto y resultado
esperado, nunca la frase. **Re-plan** reservado a problemas sustanciales de enfoque o evidencia (`evaluate.mjs → substantial`); score
bajo sin eso → writer. Prompt efectivo del writer para la cover de CodeRoad: 35.572 → 31.267 chars de datos; comparación en
`app/data/traces/coderoad-59-v3.*` y `ueni-v3.*` (corridas fuera de la DB, mismos modelos, sin llamadas nuevas).

## Corrección tras CodeRoad v3 (2026-11-24, noche): menos contradicciones, evidencia no exclusiva, writer experimental
1. **Contradicciones eliminadas en las fuentes** (no con otra regla de precedencia): `voz-gpt.md` queda solo como
   framing/veracidad (se sacaron "Voz, en dos líneas" y "El why cuando hay interés declarado"; esas preferencias viven en
   intereses-motivaciones y en los prompts). `factual_integrity.md` ya no habla del CV (editorial). `cover_letter.md`: la estructura
   es default, no requisito; el interés declarado "es la razón real, mantené su significado; dónde y cómo es tu decisión" en vez
   de "debe abrir y centrar". `hard_constraints.declared_interest.rule` dice lo mismo.
2. **Sin exclusividad de evidencia entre campos**: desaparecen `avoid_topics` → "leave to other fields"; la nota entre campos solo
   prohíbe repetir párrafos o aperturas textuales; el planner no reserva hechos por campo; el evaluador global ya no busca
   "misallocation": un hecho en dos respuestas no es redundancia.
3. **Reparación de evidencia**: el re-plan AMPLÍA (la evidencia previa se conserva salvo `removed_evidence` con motivo concreto, y
   el merge lo hace el código); los `better_evidence_ids` del evaluador entran al prompt siguiente del writer (nota en la traza);
   el evaluador solo pide evidencia cuando la respuesta es débil sin ella y la reparación debe agregar, no reemplazar.
4. **Writer experimental** (`WF_WRITER_MODE=simple`, solo cover letters): `prompts/writer_simple.md` (el prompt de Ignacio + voz
   compacta + contrato JSON) con JD, motivación declarada, idea central en una oración, banco amplio de evidencia verificada
   (toda la bio + lo elegido por el planner) y sus restricciones factuales. Sin outline, reparto, brief de empresa ni frases
   obligatorias. Mismo contrato y claim_refs; el resto del workflow (planner, evaluador, reparaciones, traza) no cambia.
5. **Evaluador**: juzga calidad del texto, no cobertura; omitir evidencia no es defecto si el argumento se sostiene; no exige
   conexión exclusiva con la empresa sin motivación genuina; una reparación que agrega contenido a costa de cohesión es peor.
6. **Experimento A/B CodeRoad 59** (fuera de la DB, mismos modelos): `app/data/ab-59.sh` → trazas `coderoad-59-A` (brief) y
   `coderoad-59-B` (simple) y comparación `app/data/traces/coderoad-59-A-vs-coderoad-59-B.md` con v1 y final de cada campo,
   prompts efectivos y hechos disponibles. La decisión es lectura humana, no el score.

## Experimento R1/E1 (2026-11-24, noche): respuestas informativas y evaluador ajustado
Flags independientes, baseline A intacto: `WF_ROUTING=r1` y `WF_EVALUATOR=e1`.
- **R1 — `response_mode`** (dimensión aparte de la intención; `answer_format` aparte): direct_fact | fact_description | narrative |
  subjective. Pre-ruteo determinista: opciones y "Do you have…?" → direct_fact; "What X… please list/indicate years" →
  fact_description; cover → subjective; el planner clasifica el resto (`planner.md`). Procesamiento: direct_fact → código
  (`facts.mjs`, datos fijos) o writer factual, sin evaluador editorial ni score ni reparación editorial; fact_description →
  writer con `strategies/fact_description.md` (sin voz, sin tesis), sin evaluador editorial; narrativas/subjetivas → flujo completo.
  Veracidad, formato y consistencia se mantienen: checks de código + el evaluador global recibe las informativas solo para
  consistencia factual. "Años lanzando a producción" nunca se infiere del intervalo de agentes: se pregunta (`facts.mjs`).
- **E1 — `prompts/evaluator_e1.md`** = E0 + ajustes A (no exigir evidencia extra), B (max_chars no es criterio), C (omisión solo
  si es indispensable). Voz, autenticidad, personalización y motivación declarada siguen igual de exigentes.
- **Experimento 1** (`app/data/exp-r1-e1.sh`): CodeRoad 59 R0 (= traza `coderoad-59-A`) vs R1; CodeRoad 66 R0 vs R1 →
  `exp1-*.md` (clasificación, estado, chars, llamadas, reparaciones, preguntas, textos). **Experimento 2**
  (`exp2-evaluators.mjs`): mismos textos narrativos (CodeRoad A y B, UENI aprobada, UENI v3) con E0 y E1, más una reparación con
  cada uno usando el mismo writer → `exp2-evaluators.md` (sin scores; están en el .json).

## Estabilización (2026-11-24, noche): R1 + E1 por defecto y correcciones
Defaults: `WF_ROUTING` = r1, `WF_EVALUATOR` = e1 (rollback: `WF_ROUTING=r0`, `WF_EVALUATOR=e0`; en r0 tampoco aplican los pre-ruteos
nuevos de sí/no y listas, así el rollback es fiel). Puntos corregidos, cada uno con test focalizado (35 tests, sin red):
1. Campos 16/18 de CodeRoad 59-R1 con dos reparaciones: eran reparaciones del **evaluador global** por contradicción factual
   ("~1 year" vs "a few months"), legítimas, pero la segunda metió un ID interno. Ahora las informativas aceptan **una sola**
   reparación, y solo por `contradiction` / `cv_inconsistency`.
2. Evaluación global de informativas limitada a contradicciones, atribución y consistencia (prompt `global.md` + filtro en código:
   las instrucciones editoriales no llegan al writer para esos campos).
3. Nivel de inglés: dos causas. (a) En 59-R1 el planner inventó un `fact_key` y el campo cayó en revisión humana (corregido:
   solo cuentan los fact_key con intervalo real). (b) El inventario de Recruitee no captura las opciones del dropdown; sin opciones
   el writer pedía las opciones. Ahora los datos fijos del perfil (`facts.mjs → resolveFixed`: inglés, español, notice period,
   relocación, viajes, remoto, visa, autorización, pronombres, cómo nos conociste, referido) se resuelven por código: sin opciones →
   el valor conocido ("Advanced / professional"; el agente de llenado elige la opción al llenar); con opciones → la que calza; dato
   conocido pero ninguna opción calza → revisión humana, nunca pregunta al candidato. Pendiente aparte: capturar opciones de selects
   custom en `inventory.mjs`.
4. `missing_dimensions` en CodeRoad B campo 18: la llamada del evaluador E1 devolvió JSON inválido (no un desajuste de rúbrica: el
   test `rúbricas` verifica que las dimensiones pedidas son las que puntúa el código). Ahora el evaluador reintenta una vez y guarda
   el raw truncado en la traza si vuelve a fallar.
5. Grounding de informativas sin LLM (`evaluate.mjs → informativeGrounding`): todo número del texto debe aparecer en la evidencia
   elegible, los datos fijos o las respuestas del candidato; los `claim_refs` deben apuntar a claims verificados. Si no, blocker.
6. Condiciones reales del baseline R0 de CodeRoad 66: la traza `coderoad-66-R0` corrió con los pre-ruteos nuevos ya activos
   (sí/no → factual, listas → fact_description), porque en ese momento el pre-ruteo no estaba gateado por el flag. Es un
   "R0 parcial"; el único R0 puro es `coderoad-59-A`. Desde ahora r0 desactiva también esos pre-ruteos.

**Contexto del evaluador** (medido sobre la cover de CodeRoad 59-R1): nuestro payload son ~41k chars (posting 5.9k, brief 3.5k,
fuentes elegibles 11.4k, resumen de otros ítems 5.3k, CV 4.2k, guía de voz 1.6k, system 5.4k) ≈ 11k tokens. Los ~57k tokens por
llamada venían del CLI: CLAUDE.md, memoria, skills y ~300 tools MCP se cargaban en cada `claude -p`. Nuevo modo bare
(`--system-prompt` propio, sin tools ni MCP; `WF_CLAUDE_BARE=0` para volver), medido en la misma evaluación: 57k → 30.7k tokens,
62 s → 52 s, mismo veredicto y score (81). Siguiente recorte posible (no aplicado para no cambiar prompts durante el experimento
de modelos): resumen de otros ítems solo con ids, posting a 4k para no-cover, brief solo en cover/motivación (~−25%).

## Experimento 3 — Sonnet vs Opus (2026-11-24, noche; `app/data/traces/exp3-models.md`)
Mismos inputs y prompts, modo CLI anterior (no bare) para no mezclar variables. **Evaluador E1** (10 textos): 6/10 veredictos iguales;
Sonnet puntúa 10–20 puntos más alto y deja pasar la cover de CodeRoad B (94) donde Opus marcó los dos majors de voz y evidencia que
Ignacio había validado; en UENI aprobada ambos ven el mismo blocker. Sonnet tardó más (80–110 s vs 50–90 s), gastó el doble de
salida y falló el JSON en 3 llamadas (2 reintentos, 1 fila perdida). **Planner** (59 y 66): mismas intenciones y modos; Sonnet
tardó más (215–235 s vs 142–192 s), 2,4× tokens de entrada, y en 66 dejó la cover sin idea central. Decisión: Opus se queda en
planner y evaluador; la aceleración viene del modo bare y del recorte de payload, no del modelo.

## Tests
`node --test 'app/auto/test/*.test.mjs'` — 23 tests, sin red: contexto (disputado, qualifiers, resolve), facts (años, solapes, pedir
dato), router, validación de plan, composer (módulos por estrategia, terceros fuera del system, versiones), checks deterministas,
scoring/decisión, y 14 casos de integración con LLM simulado (`test/mock-llm.mjs`): UENI normalizado (repara), disputado persistente
(bloquea), interés declarado, conductual sin anécdota (pregunta), evaluador caído, planner caído, pack solo factual (0 llamadas), años
TypeScript (pregunta), EEOC, reparación global selectiva, tope de ciclos, max_chars, needs_replan, contrato. Lo que falta (necesita red y
revisión humana): benchmark de 15–20 aplicaciones con baseline legacy vs v2 y calibración de umbrales.

## Cómo iterar
- Un prompt → editar `app/auto/prompts/*.md`; la versión (sha1) queda en cada traza.
- Un hecho mal dicho → `app/config/evidence-overrides.json` (`disputed_claims`, `forbidden_patterns`, `qualifiers`, `intervals`).
- Un caso que falló → leer `app/data/traces/<slug>.html` (intención → idea central → evidencia → prompt → respuesta → evaluación →
  correcciones) y convertirlo en test en `app/auto/test/` con el mock.
- Volver al flujo anterior: `APPLY_WORKFLOW=legacy node app/auto/run.mjs …`.

## Cover letters libres (2026-11-25) — ver `COVER-EXP.md`
Review ciego de 20 cartas (5 puestos × A/B/C/D): la generación autónoma con GPT (prompt mínimo de Ignacio, contexto completo en prosa,
sin planner ni evaluador) ganó con claridad; el problema era el exceso de direccionamiento editorial, no el volumen de contexto.
Desde hoy `intent === 'cover_letter'` va por `cover.mjs` (`workflow.mjs → freeCover`): el planner sigue corriendo para clasificar y para
los demás campos, pero su plan no condiciona la carta. Checker factual (Opus) registra observaciones → revisión humana; no reescribe.
La cover queda fuera del evaluador global. `WF_COVER_MODE=legacy` restaura el flujo anterior. Fuentes: el mercado US pasó a
`memoria-agente/preferencias-busqueda-privadas.md` (no indexado): preferencia privada de búsqueda, no motivación pública.
