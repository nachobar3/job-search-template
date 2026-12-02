# Onboarding

1. Dejá en `onboarding/input/` todo lo que tengas sobre vos: CV (PDF/DOCX/MD), export de LinkedIn, bios, cartas que
   hayas escrito y te gusten, notas sueltas sobre qué buscás y qué no. Cuanto más, mejor.
2. Abrí Claude Code en la raíz del repo y escribí `/onboarding`.
3. Claude lee todo, te hace las preguntas que falten, genera el perfil completo (ver
   `memoria-agente/README.md` para el contrato) y te pide permiso para instalar la rutina diaria.

El script `setup.sh` instala dependencias y crea `tools/.env`; `/onboarding` lo corre solo.
