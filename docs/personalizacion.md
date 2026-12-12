# Haz freevibe a tu medida

Todo lo que puedes cambiar en freevibe, en una sola página: qué hace, el comando que lo cambia y el archivo donde se guarda. [English version](customization.md).

Nunca hace falta editar un archivo a mano. `/ajustes` (también `/config`) muestra cada preferencia con su valor actual. Los archivos se explican aquí por si quieres llevar tu configuración a otro ordenador o ver qué hay guardado.

## Tus propios comandos

Guarda como archivo Markdown un mensaje que uses a menudo y se convierte en un comando de la app de terminal.

1. Crea la carpeta `~/.freevibe/commands/`.
2. Añade un archivo con el nombre del comando, por ejemplo `explica.md`:

   ```markdown
   ---
   description: Explica un archivo paso a paso
   ---
   Explica $ARGUMENTS como si fuera mi primer día programando. Ve paso a paso.
   ```

3. En freevibe escribe `/explica src/app.js`. freevibe envía el texto del archivo como tu mensaje, cambiando `$ARGUMENTS` por lo que hayas escrito después del nombre.

Conviene saber:

- El nombre es el del archivo: letras minúsculas sin acentos, números y guiones, 32 caracteres como máximo (`arregla-tests.md` pasa a ser `/arregla-tests`).
- La descripción es opcional. Usa la línea `description:` del ejemplo, o empieza el archivo con un título (`# Explica un archivo`). Aparece junto al comando cuando escribes `/`.
- Si el archivo no lleva `$ARGUMENTS`, lo que escribas se añade al final.
- Un comando solo envía un mensaje a la IA. No puede ejecutar un comando de terminal ni otro `/comando`, y nunca se ejecuta solo.
- Tus comandos no pueden sustituir a uno de freevibe. Un archivo llamado `ayuda.md` se ignora.
- Cada archivo puede pesar hasta 8 KB, y se cargan hasta 50 archivos por carpeta.

### Comandos que vienen con un proyecto

Un proyecto puede traer sus propios comandos en `<proyecto>/.freevibe/commands/`. Funcionan igual, con más cuidado porque puede haberlos escrito otra persona (por ejemplo, en un repositorio que has descargado):

- Solo se cargan en una carpeta en la que has dicho a freevibe que confías.
- La lista los marca como «Archivo del proyecto», y los tuyos como «Tuyo».
- La primera vez que usas uno en una sesión, freevibe te enseña el texto completo y pregunta antes de enviarlo.
- Si tienes un comando con el mismo nombre, gana el tuyo.

## Tus reglas para todos los proyectos

Escribe cómo te gusta que trabaje freevibe en `~/.freevibe/AGENTS.md`, con tus palabras:

```markdown
- Responde siempre en español y explica cada paso: estoy empezando a programar.
- Pregunta antes de instalar nada.
```

freevibe lee este archivo al empezar cada sesión, en todos los proyectos, antes del `AGENTS.md` del propio proyecto (el que `/init` escribe por ti). Que sea corto: freevibe lee hasta 4 KB, y menos con modelos de IA de poca memoria. No escribas claves ni contraseñas en él. La IA no puede cambiar este archivo; solo tú.

## Preferencias

Se guardan en `~/.freevibe/app.json`. Cámbialas con el comando; la clave es lo que verás en el archivo.

| Qué | Comando | Clave en app.json | Valores |
| --- | --- | --- | --- |
| Modo de permisos al empezar | `/ajustes mode`, `--mode` | `mode` | `ask`, `auto-edit`, `auto`, `plan` |
| Equipo de modelos | `/ajustes equipo on`, `/ajustes equipo off` | `modelTeam` | `false` (por defecto), `true` |
| Esfuerzo de razonamiento | `/esfuerzo` | `effort` | `low`, `medium`, `high`, `max` |
| Pasos que la IA puede dar por tarea | `/ajustes steps` | `stepCap` | de 1 a 200 |
| Tope de gasto | `/maxcost 5` | `budgetUsd` | dólares |
| Coste de una petición premium | `/ajustes cost` | `maxStepUsd` | de 0.05 a 20 |
| Asesor activado o no | `/advisor on`, `/advisor off` | `autoAdvisor` | `true`, `false` |
| Subtareas activadas o no | `/subtareas on`, `/subtareas off` | `autoSubtasks` | `true`, `false` |
| Red del sandbox | `/sandbox net offline` | `sandboxNetwork` | `online`, `offline` |
| Modelos por rol | `/roles` | `roleModels` | un modelo por rol |
| Primero gratis o máxima calidad | `/plan-uso` | `tierPreference` | `balanced`, `free-first`, `best-quality` |
| Interfaz | `/ajustes ui`, `--plain` | `ui` | `auto`, `rich`, `plain` |
| Pensamiento del modelo local | `/pensar` | `thinking` | `true`, `false` |
| Contexto del modelo local | `/ajustes context` | `localNumCtx` | tokens |
| Shell para los comandos | `/ajustes shell` | `shell` | una ruta completa |

Con Equipo de modelos desactivado (lo normal), un solo modelo hace todo: el que eliges en `/modelo`. Si falla, freevibe te pregunta qué hacer en vez de cambiar de modelo. El asesor, las subtareas, los modelos por rol y la estrategia de primero gratis o máxima calidad se guardan, pero solo se aplican con Equipo de modelos activado (`/ajustes` → Avanzado o `/modelo` → Avanzado). Si antes de esta versión habías cambiado alguno de ellos, o guardado una ruta automática, Equipo de modelos empieza activado para ti y freevibe te lo dice una vez.

Permisos completos y Aceptar todo no se guardan nunca: los activas para una sesión con `/modo` → Más modos… (`/modo aceptar-todo`, o arrancando con `freevibe --accept-all`). Aceptar todo ejecuta cualquier comando sin preguntar salvo los rojos (rm -rf, git push, publicar, sudo, archivos protegidos…), y solo en tu ordenador.

Si editas `app.json` a mano y freevibe no entiende un valor, te dice el archivo, el ajuste y el valor. En los ajustes inofensivos usa el valor por defecto y sigue. En los que tocan dinero o seguridad (topes de gasto, red del sandbox, qué modelos se usan) se detiene y te pide corregir la línea, para no adivinar.

## Ajustes del gateway

Se guardan en `~/.freevibe/config.json`. La mayoría de la gente no lo abre nunca.

| Qué | Clave | Valor por defecto |
| --- | --- | --- |
| Puerto del gateway local y de la app web | `port` | 4141 (de 1024 a 65535) |
| Idioma | `lang` | el de tu sistema (`es` o `en`); cámbialo con `/idioma` |
| Intentos por petición antes de rendirse | `maxAttempts` | 5 (de 1 a 10) |
| Modelo local de Ollama | `localModel` | lo elige `freevibe setup` |
| Tus propias APIs | `customProviders` | añádelas con `/conectar` |
| Proveedores que has desactivado | `disabledProviders` | ninguno |
| El token local | `token` | se crea solo; no lo compartas |

Vale un archivo que tenga solo el ajuste que te interesa. Para cambiar el puerto:

```json
{ "port": 4312 }
```

freevibe añade el resto (incluido el token) la próxima vez que arranque. Si un nombre está mal escrito, `freevibe doctor` y la app te avisan, con el nombre real más parecido, y conservan tu línea en el archivo.

## Solo para una ejecución

| Qué | Opción | Variable de entorno |
| --- | --- | --- |
| Idioma | `--lang es` o `--lang en` | `FREEVIBE_LANG=es` |
| Modelo | `--model NOMBRE` | |
| Modo de permisos | `--mode preguntar`, `auto-editar`, `auto` o `plan` | |
| Interfaz simple | `--plain` | `FREEVIBE_TUI=plain` |
| Sin colores | | `NO_COLOR=1` |
| Solo caracteres simples | | `FREEVIBE_ASCII=1` |
| Guardar los archivos de freevibe en otro sitio | | `FREEVIBE_HOME=/una/carpeta` |
| No mostrar el aviso de la estrella | | `FREEVIBE_NO_STAR_PROMPT=1` |

## Lo que aún no existe

Hooks, servidores MCP, skills y atajos de teclado todavía no existen en freevibe. Si escribes `/hooks`, `/mcp` o `/memoria`, freevibe te dice qué es lo más parecido hoy. Los temas de color sí existen: `/tema` elige `auto`, `oscuro`, `claro`, `alto-contraste` o `ninguno`, y se aplica la próxima vez que abras freevibe (mira la [guía de accesibilidad](accesibilidad.md)).
