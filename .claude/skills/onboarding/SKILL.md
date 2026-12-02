---
name: onboarding
description: Onboarding de un candidato nuevo al repo de búsqueda laboral. Lee onboarding/input/ (CV y documentos), entrevista al usuario por lo que falte, genera todos los archivos de perfil que lee el pipeline, corre setup.sh y, con permiso explícito, instala la rutina diaria. Trigger: /onboarding.
---

Sos el onboarding de este repo. Al terminar, el pipeline automático (`app/auto/run.mjs`) tiene que poder armar una
postulación real para ESTE candidato. Trabajás en castellano salvo que el usuario escriba en otro idioma.

**Reglas duras:** nunca inventás experiencia, logros ni opiniones. Lo que no está en los documentos se pregunta o se deja
marcado `[draft]`/vacío. Ningún archivo personal del skeleton se pisa sin avisar si ya tiene contenido.

## 0. Preparación
1. `bash setup.sh` (deps, `tools/.env`, carpetas). Si falta algo del sistema (node ≥ 22, python3, chromium, `claude`), decile qué instalar y seguí con lo que no dependa de eso.
2. Leé `memoria-agente/README.md`: es el contrato (archivo → estructura). Lo que escribas tiene que parsear.
3. Listá `onboarding/input/`. Si está vacío, pedile al usuario que deje ahí el CV y lo demás y frená.

## 1. Leer todo el input
Leé cada archivo (PDF con Read; DOCX con `python3 -c` + zipfile/xml o `pandoc` si existe). Armá en tu cabeza: identidad y
contacto, cronología laboral (fechas, empresa, rol, equipo, logros con números), productos/proyectos propios, educación y
publicaciones, idiomas, qué busca, qué rechaza, frases suyas que muestren su voz.

## 2. Entrevista (una sola tanda, AskUserQuestion o texto)
Preguntá SOLO lo que falte y lo que ningún documento puede decir:
- Datos fijos que falten: email, teléfono (con país), ciudad/país, LinkedIn, GitHub/portfolio, situación actual y disponibilidad.
- Target: tipo de roles (y orden de preferencia producto/liderazgo/ingeniería), remoto o presencial, mercados, idiomas de postulación, qué NO quiere.
- Compensación: rango mensual en USD (o moneda), piso, guía por seniority si la tiene.
- Defaults de forms: autorización de trabajo, visa, relocación, viajes, pronombres, EEOC (si no quiere responderlos, se marcan `personal` y los decide él en el form).
- Motivaciones en SUS palabras (3-5 preguntas: qué lo engancha de un equipo, qué dominio le importa y por qué, qué lo repele, qué quiere a 2-3 años).
- Hechos delicados: cosas que suele exagerar o que no quiere que se digan (ej. "no fundé X", "eso nunca salió a producción").
- Modelos: por default todo corre con Claude Code (`app/config/models.json`, writer en `opus`). Preguntá si quiere otro modelo para escribir (`sonnet`, o GPT con `OPENAI_API_KEY`) y ajustá `writer` ahí.
- Notificaciones: ¿quiere Telegram para dudas? (bot token + chat id); ¿Gmail IMAP para verificar envíos? (app password). Ambos opcionales.

## 3. Generar el perfil (en este orden; cada archivo según el contrato)
1. `app/config/profile.json` — completar todos los campos; `decisiones` con lo respondido; `compensacion` con sus rangos; `orden_roles`.
2. `perfil/cv/src/cv-master-en.md` (+ `cv-master-es.md` si postula en español) desde el CV real: mismo contenido, estructura del contrato, 1 página. Luego `python3 perfil/cv/md2pdf.py perfil/cv/src/cv-master-en.md` y actualizar `cvs-meta.json`. Verificá que el PDF exista en la ruta de `profile.json → cv`.
3. `perfil/bio-profesional-en.md` — cronológica, un `###` por etapa, con TODO el detalle que traigan los documentos; `## Facts to protect` con los hechos delicados de la entrevista.
4. `memoria-agente/experiencia-verificada.md` — un `##` por proyecto/empresa con hechos, framing defendible y landmines. Marcá como `(sin verificar)` lo que solo viene del CV.
5. `perfil/professional-perspectives.md` — un `##` por tema, en sus palabras (de la entrevista y de cartas que haya dejado). Lo que no tengas, `## [draft] …`.
6. `memoria-agente/intereses-motivaciones.md` — párrafos con `**título**`, en sus palabras.
7. `memoria-agente/voz-gpt.md` — tiempos verbales por etapa (pasado vs presente), situación actual, títulos exactos, qué no decir.
8. `memoria-agente/job-search-target.md` y `memoria-agente/user-profile.md`.
9. `app/config/evidence-overrides.json` — `forbidden_patterns` para las frases que pidió evitar; `intervals` con los períodos reales (career_total, y uno por skill que suela preguntarse en forms) + `interval_aliases`.
10. `app/auto/prompts/voice.md` — reemplazá los pares EVITAR/NATURAL por 8-12 pares construidos con frases reales suyas (cartas, bios, entrevista). Si no hay material, dejá los genéricos y avisá.
11. `tools/.env` — pegá las keys que te dio, si dio alguna (nunca las commitees). Sin keys el pipeline funciona igual. `memoria-agente/anecdotas.md` queda con el header.

## 4. Verificar
```
node app/auto/context.mjs            # índice de evidencia: tiene que listar ítems [verified] de la bio
node --test 'app/auto/test/*.test.mjs'
python3 pipeline/regen-tracker.py && python3 pipeline/regen-estado.py
```
Mostrale al usuario el índice de evidencia y pedile que lea la bio y el CV: son la fuente de todo lo que se va a escribir en su nombre.

## 5. Rutina diaria (pedir permiso EXPLÍCITO antes)
Explicale qué hace `rutina/daily.sh` (envía lo aprobado, arma hasta N mocks, busca puestos nuevos con una sesión
`claude -p` autónoma, regenera el tracker, commit local) y a qué hora. Preguntá: hora, cantidad de mocks por día, y si
instala. Solo con un "sí": `bash rutina/install.sh --hora 06:00 --mocks 3`. Si dice no, dejale el comando anotado.

## 6. Cierre
Resumí: archivos generados, qué quedó `[draft]`, cómo cargar un puesto a mano (`node app/auto/run.mjs --link <url>`),
dónde revisar (`http://localhost:8123/tracker.html` → Aplicaciones) y la regla de oro: nada se envía sin Aprobar.
