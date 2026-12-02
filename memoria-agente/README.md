# memoria-agente/ — contrato de archivos que lee el pipeline

Los genera `/onboarding` a partir de `onboarding/input/`. Son Markdown, editables a mano. El pipeline
(`app/auto/context.mjs`, `cover.mjs`, `pack.mjs`) los parsea por encabezados: respetar la estructura.

| Archivo | Qué es | Estructura que espera el código |
|---|---|---|
| `perfil/bio-profesional-en.md` | Historia profesional verificada, EN. Fuente principal de hechos. | `# Nombre Apellido — …` · `## Summary` · `## Timeline` con un `### <años> · <Empresa> — <rol>` por etapa · opcional `## Own products` (un bullet `- **Nombre** …` por producto) · `## Facts to protect when reusing this bio` (restricciones: qué NO decir). |
| `memoria-agente/experiencia-verificada.md` | Detalle por proyecto (hechos chequeados contra código/documentos, framing defendible, landmines). | Un `##`/`###` por proyecto; bullets. |
| `memoria-agente/anecdotas.md` | Respuestas textuales del candidato a dudas del pipeline. Máxima autoridad. | `## YYYY-MM-DD · Empresa · Rol` + `**Pregunta:**` / `**Candidato:**`. Se alimenta solo. |
| `perfil/professional-perspectives.md` | Cómo piensa (en sus palabras): qué lo atrae, qué lo repele, cómo trabaja. | `# Nombre — …` + un `## Tema` por tema. `## [draft] …` = no usar todavía. |
| `memoria-agente/intereses-motivaciones.md` | Qué lo motiva de verdad; base de los "why this company". | Párrafos de >80 caracteres, idealmente abriendo con `**título**`. Un párrafo por motivación/dominio. |
| `memoria-agente/voz-gpt.md` | Notas de framing y veracidad para el writer (hechos delicados y cómo nombrarlos). | Texto libre, bullets. No es manual de estilo. |
| `memoria-agente/job-search-target.md` | Qué busca: roles, salario, ubicación, qué rechaza. Lo lee el prospector. | Texto libre. |
| `memoria-agente/user-profile.md` | Quién es, en 10 líneas. Lo lee el prospector. | Texto libre. |
| `perfil/feedback-editorial.md` | Reglas editoriales para cartas (EN). | Una regla por bullet. |
| `perfil/cv/src/cv-master-en.md` (+ `cv-master-es.md`) | CV en Markdown → PDF con `perfil/cv/md2pdf.py`. | `# Nombre` · `**titular**` · línea de contacto · `## Summary` · `## Experience` (`### Rol — Empresa · años` + bullets) · `## Skills` · `## Education`. 1 página A4. |
| `perfil/cv/src/cvs-meta.json` | Índice de CVs: `{slug: {label, lang, tags}}`. | El pack elige CV por tags/idioma. |
| `app/config/profile.json` | Datos fijos, decisiones de forms, compensación, orden de roles. | Ver `_nota` en el archivo. |
| `app/config/evidence-overrides.json` | Claims disputados, frases prohibidas, qualifiers, intervalos de años de experiencia. | Ver `_nota`. |
| `app/auto/prompts/voice.md` | Voz del candidato para el writer: reglas + pares EVITAR/NATURAL. | Reescribir la sección REFERENCIAS DE VOZ con ejemplos del propio candidato. |

Los prompts de `app/auto/prompts/` son genéricos (hablan de "the candidate" y leen los hechos del payload). No hace falta
tocarlos; la única excepción es `voice.md` (ejemplos de voz). Los hechos delicados van en la bio (`Facts to protect`),
`voz-gpt.md` y `evidence-overrides.json`, no en los prompts.
