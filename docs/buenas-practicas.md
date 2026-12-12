# Buenas prácticas para vibecodear con IA gratis

> English: [best-practices.md](best-practices.md)

Los modelos gratis y locales funcionan muy bien si les pones las cosas fáciles. Estas prácticas salen de la documentación oficial de los propios agentes (Cline, OpenCode, Aider, Continue, Ollama, AGENTS.md) y de lo que hemos comprobado con freevibe.

## 1. Un `AGENTS.md` corto en la raíz del proyecto

Lo leen Codex, OpenCode, Kilo Code, Cline, Zed, GitHub Copilot y muchos más (<https://agents.md>). Para modelos pequeños, cuanto más corto y concreto, mejor:

```markdown
# AGENTS.md

## Comandos
- Instalar: pnpm install
- Arrancar: pnpm dev  (http://localhost:3000)
- Comprobar: pnpm check  (tipos, lint y tests)

## Proyecto
- Next.js + TypeScript. Páginas en app/, componentes en components/, lógica en lib/.

## Reglas
- Un cambio pequeño cada vez.
- Nunca edites .env ni subas claves o contraseñas.
- Ejecuta pnpm check antes de decir que has terminado.
- Si no sabes algo, pregunta en vez de inventarlo.

## Terminado significa
- pnpm check pasa y la funcionalidad se ha probado de verdad.
```

## 2. Tareas pequeñas, primero el plan

- Pide un plan con `freevibe/reasoning` y ejecútalo paso a paso con `freevibe/coder`. Muchos agentes permiten un modelo para planificar y otro para actuar (Cline lo llama *Plan/Act*).
- Una petición, un objetivo. «Añade validación al email del formulario» funciona; «mejora la web» no.
- Si el agente da vueltas, para, resume tú el problema y empieza una conversación nueva: el contexto largo confunde a los modelos pequeños.

## 3. Git es tu botón de deshacer

- `git init` antes de empezar y `git commit` cada vez que algo funciona.
- Revisa el diff antes de aceptar cambios grandes.
- Aider hace commits automáticos; con otros agentes, hazlos tú.

## 4. Pruebas como definición de «terminado»

Pide al agente que escriba una prueba para cada cosa que arregla y que la ejecute. Un modelo gratis que puede comprobar su trabajo se equivoca mucho menos.

## 5. Ahorra cupo gratis

- Cada paso de un agente (leer un archivo, ejecutar un comando) es una petición. Una tarea puede gastar 20 o más.
- Usa `freevibe/fast` o tu modelo local para preguntas rápidas y autocompletado, y deja los modelos grandes para lo difícil.
- Añade varias claves gratis: el gateway de freevibe salta al siguiente proveedor cuando uno se agota, así que cada clave suma.
- `freevibe status` te dice qué proveedores están descansando y cuánto has usado hoy.

## 6. Modelos locales (Ollama): sube el contexto

Ollama usa por defecto un contexto pequeño y **corta en silencio** lo que no cabe. Los agentes envían instrucciones largas, así que súbelo:

- **macOS (app):** `launchctl setenv OLLAMA_CONTEXT_LENGTH 32768` y reinicia Ollama.
- **Linux (systemd):** `systemctl edit ollama.service`, añade `Environment="OLLAMA_CONTEXT_LENGTH=32768"` bajo `[Service]` y reinicia el servicio.
- **Cualquier sistema:** un `Modelfile` con `FROM <modelo>` y `PARAMETER num_ctx 32768`, y luego `ollama create <modelo>-agente -f Modelfile`.

Usa 32768 con 16 GB de memoria y 65536 con 32 GB o más. `ollama ps` debe mostrar *100% GPU*; si no, el modelo es demasiado grande para tu equipo. `freevibe doctor` te recomienda uno según tu memoria.

## 7. Seguridad y privacidad

- Las claves van en `.env` (y `.env` en `.gitignore`), nunca en el código.
- No pegues contraseñas, claves ni datos personales en el chat.
- Algunos planes gratis entrenan con tus mensajes: el [catálogo](catalogo.md) lo indica. Para código privado usa `freevibe/local`.
- No ejecutes comandos que proponga la IA sin leerlos, sobre todo los que borran archivos o usan `sudo`.
- No compartas la clave local de freevibe: solo funciona en tu ordenador, pero da acceso a tus cupos gratis.

## 8. Cuando el modelo no sabe usar herramientas

Si un agente dice que el modelo «no soporta tools» o no edita archivos:

- Usa `freevibe/coder`: sus primeros candidatos admiten llamadas a herramientas.
- Prueba un agente que edita por texto en vez de por herramientas, como Aider: tolera mejor los modelos flojos.
- En Cline, activa *Use Compact Prompt* con modelos locales.
