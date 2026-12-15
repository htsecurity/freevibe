# Changelog

## v0.7.2 — Arena (2026-12-15)

### Español

- **Arena en la app de escritorio y la interfaz web.** Elige entre dos y seis modelos. Puedes combinar una sesión de Claude Code o Codex con una API y comparar propuestas en copias separadas.
- **Premium** muestra los modelos de API compatibles cuyo precio de salida conocido supera los 3 USD por millón de tokens. **API de pago** incluye también los de menor precio. La búsqueda y los filtros conservan tu selección.
- **Mis cuentas** consulta los modelos disponibles al abrir ese filtro. Requiere una sesión activa en el cliente correspondiente y las herramientas locales habilitadas. El acceso depende de tu plan.
- Antes de empezar, Arena distingue el uso de cuota del coste de API y comprueba de nuevo los modelos y precios. El juez y la terminal conservan sus catálogos anteriores.

### English

- **Arena in the desktop app and web interface.** Choose two to six models. Mix Claude Code or Codex sessions with an API and compare proposals in separate copies.
- **Premium** shows compatible API models with a known output rate above USD 3 per million tokens. **Paid API** also includes lower-priced choices. Searching or switching filters keeps your picks.
- **My accounts** checks available models when you open the filter. Sign in to the corresponding client and enable local tools. Your plan determines access.
- Before a run, Arena distinguishes plan usage from API charges and rechecks models and prices. The judge and CLI keep their existing catalogs.

## v0.7.1 — FreeVibe para escritorio / FreeVibe desktop (2026-12-15)

### Español

- **Chat paso a paso.** Sigue las explicaciones, ediciones y pruebas del agente. En Ajustes → General → Vista del chat puedes elegir Simplificada.
- **Enviar ahora.** Las sesiones compatibles de Grok Build admiten indicaciones directas de texto durante una tarea. Intro mantiene la cola. Las interrupciones conservan el texto recibido.
- **Editor.** Pega o arrastra imágenes para modelos compatibles, menciona archivos con `@`, cita una respuesta o recupera un borrador. Contexto y uso semanal aparecen según los datos disponibles.
- **Escritorio.** Puedes abrir una carpeta, elegir tu cuenta y seguir el trabajo en el chat. La aplicación se instala desde el DMG de Mac con Apple Silicon o el EXE de Windows x64.
- Las comprobaciones de cuenta conservan el editor y la selección. La elección de agente funciona también con el ratón en WebKit.
- **En paralelo** separa las propuestas en copias del proyecto. Si falta una sesión, el encargo pendiente y la nota nueva se pueden recuperar por separado.
- **Skills · MCP** permite importar referencias de Claude y Codex sin iniciar programas ni conceder permisos.
- Freevibe estrena una marca en blanco y negro y una portada con accesos más cortos.
- **Inicio → Más herramientas → Descargar Freevibe sin conexión** crea una copia independiente del editor de apps, el analizador de parches y el ejemplo de Consumo. Puedes compartir el HTML sin acompañarlo de tus conversaciones, proyectos ni cuentas.
- Consumo muestra los límites de Codex y Claude si están disponibles, los tiempos de renovación y el historial de tokens y costes de referencia. El ejemplo interactivo funciona sin conectar una cuenta.
- Mis cuentas permite usar ChatGPT a través de Codex o Claude a través de Claude Code sin recurrir a OpenRouter. La conversación directa usa la cuota de la cuenta y bloquea los métodos de pago por API. Puedes pedir una revisión al otro agente, generar una app HTML o proponer un cambio a un archivo.
- Crear app permite diseñar, probar y exportar cuatro tipos de aplicación sin conexión y sin gastar cuota de IA, incluida una plantilla de reservas.
- Equipo agrupa las revisiones en curso. Puedes fijar Guardián junto al chat, seguir distintas copias de Git, limitar la revisión automática y pasar notas de línea a un borrador de corrección.
- La web y la terminal comparten una única invitación a dejar una estrella en GitHub tras el primer uso interactivo con éxito.
- Abre Guardián desde Inicio y prueba un pedido de 50 €. Verás cómo un cambio de un signo puede costar 4,99 € aunque la prueba siga en verde. Puedes descargar el reto y la solución en dos imágenes.
- Pega un parche, arrastra un archivo `.diff` o usa `git diff | freevibe guardian --diff`. La revisión local muestra ejemplos numéricos cuando puede deducirlos y avisa si faltan datos.
- Vigila la carpeta que edita tu agente. Elige la zona que puede cambiar y pide un aviso si se tocan las pruebas. Comprueba los cambios antes de pedir una segunda opinión a Codex o Claude Code. El envío es opcional, requiere confirmación y puede tener coste.
- Inicio ofrece accesos directos a tus proyectos y a Arena. Los ajustes avanzados de modelos se despliegan cuando los necesitas.
- Arena incluye 120 retos con código. Prueba `freevibe reto FV-001` sin gastar créditos, vota a ciegas si hay dos vistas previas y descarga una tarjeta del resultado. Ejecutar una competición puede consumir créditos.

### English

- **Step-by-step chat.** Follow the agent's updates, edits and tests. Settings → General → Chat view also offers Simple.
- **Send now.** Supported Grok Build sessions accept plain-text updates while the agent is working. Enter still queues a message. The chat preserves received text after an interruption.
- **Composer.** Paste or drop images for supported models, mention files with `@`, quote a reply or recover a draft. Context and weekly usage depend on available data.
- **Desktop.** Open a folder, select your account and follow progress in the conversation. Install the app using the Apple Silicon DMG or Windows x64 EXE.
- Account checks preserve the editor and text selection. The agent selector also handles mouse clicks in WebKit.
- **In parallel** keeps proposals in separate project copies. You can recover a pending assignment and a new note separately if an account needs to sign in.
- **Skills · MCP** imports references from Claude and Codex without starting programs or granting permissions.
- Freevibe has a black and white wordmark and simpler shortcuts on the home screen.
- **Home → More tools → Download Freevibe for offline use** gives you the app builder, local patch checker and Usage demo as one portable HTML file. The file excludes your conversations, projects and accounts.
- Usage displays Codex and Claude limits when available, reset times, reported tokens and reference costs. The interactive example works without an account.
- My accounts uses your ChatGPT plan through Codex or your Claude plan through Claude Code. This direct chat blocks API logins and has no fallback to OpenRouter. Ask the other tool to review an answer, create an HTML app or propose a change to a selected file.
- Create app lets you customize, test and export four kinds of offline app without AI usage, including a booking template.
- Team lists active reviews. Pin Guardian next to chat, follow separate Git worktrees, cap automatic reviews and turn inline notes into a draft.
- The web app and terminal share a single star invitation after a successful interactive session.
- Open Guardian from Home. See how a one-character edit can add €4.99 to a €50 order while a test stays green. Download separate challenge and answer cards.
- Paste a patch, drop a `.diff` file or run `git diff | freevibe guardian --diff`. Local checks show a numerical example when one can be inferred and flag incomplete input.
- Watch the folder your agent edits. Define the expected scope and get alerts when tests change. Preview an optional second opinion request for Codex or Claude Code before confirming. External reviews may incur charges.
- Home puts projects and Arena within reach. Expand advanced model settings when you need them.
- Arena has 120 replayable challenges. Read `freevibe challenge FV-001` offline, vote blind when two previews are available and download a result card. Running models can consume credits.

## v0.6.1 — Web y terminal más sencillas / Simpler web and terminal (2026-12-12)

### Español

- En el proyecto, los ejemplos se añaden al borrador sin enviarlo. Los detalles técnicos se pueden desplegar.
- En la terminal, Intro permite omitir una clave opcional. El selector reserva espacio a los modelos locales y la espera muestra nombres legibles.

- Abre una carpeta desde Inicio. Más reúne los accesos a Comparar modelos, Arena y Proveedores. Ajustes conserva General y Modelos en primer plano.
- El chat muestra cuántos cambios quedan en la copia y permite revisarlos antes de aplicarlos. Al volver al ordenador puedes revisar, guardar aparte, pedir que se descarte la copia o seguir en ella. Si falla la comprobación, se conserva la copia.
- El chat muestra hasta tres imágenes de los primeros 40 cambios revisados, con un máximo conjunto de 1,5 MB. Se admiten PNG, JPEG y WebP.
- El espacio temporal de cada comando aislado pasa de 256 a 768 MiB. Si no se puede activar el modelo local seleccionado, se muestra un aviso.

### English

- Project examples extend your draft without sending it. Expand the details when you need them.
- In the terminal, press Enter to skip optional keys. The picker reserves space for local models and the waiting line uses readable names.

- Open a folder from Home. More groups Compare models, Arena and Providers. Settings keeps General and Models in front.
- Project chat shows pending changes in the copy and lets you review them before applying. When leaving, review, keep separately, request discard or stay. Failed checks preserve the copy.
- Preview up to three PNG, JPEG or WebP images from the first 40 reviewed changes, up to 1.5 MB combined.
- Isolated commands have 768 MiB of temporary space, up from 256 MiB. A failed local model switch now reports an error.


## v0.6.0 — Un solo modelo para todo y una terminal más sencilla / One model for everything and a simpler terminal (2026-12-12)

### Español

- **Un solo modelo para todo, por defecto.** El modelo que eliges hace todo el trabajo: sin cadena de modelos de reserva, sin escalar a otro modelo, sin asesor ni subtareas en otro modelo. La primera vez que abres una carpeta, freevibe elige el mejor modelo gratis listo, lo guarda como modelo de ese proyecto y lo dice en la bienvenida («Usando … · cámbialo con /modelo»). Los enrutadores de los proveedores (como `kilo/kilo-auto/free`) nunca son el modelo por defecto. `/privado` sigue siendo una ruta que solo usa tu modelo local y proveedores que no entrenan con tus datos.
- **«Equipo de modelos», opcional.** Los roles (arquitecto, programador, asesor, subtareas, revisor), las rutas «Automático» y el modelo de reserva siguen disponibles: actívalos en /ajustes → Avanzado o en /modelo → Avanzado…. Si ya tenías un equipo a medida (roles guardados, otra estrategia de prioridad, asesor o subtareas cambiados, o una ruta guardada como modelo del proyecto), se queda activado al actualizar y freevibe lo dice una vez.
- **Un /modelo nuevo.** La primera página tiene una línea en palabras por modelo: el actual, hasta 3 recientes, «Gratis y listos», «En tu ordenador» y luego «Más modelos…» (la búsqueda con precios, contexto y puntuación, también los de pago), «Conectar otro proveedor…» y «Avanzado…». Cada modelo dice «gratis», «de pago» o «local», una sola vez. Los modelos que necesitan una clave que no tienes no salen en la primera página; en «Más modelos…» dicen «necesita clave».
- **Todos tus modelos locales, y por qué no se puede usar uno.** /modelo lista todos los modelos de Ollama con su nombre completo. Los que no saben usar herramientas o no caben en la memoria salen atenuados con el motivo («no sabe usar herramientas», «no cabe en la memoria: 39,5 GB y tu Mac tiene 24 GB») y no se pueden elegir. La primera página enseña dos (los que se pueden usar primero) y «Ver los N de tu ordenador…» los lista todos con su motivo. Los servidores locales compatibles con OpenAI (LM Studio, llama-server o cualquier URL local) se tratan como tales: sus modelos salen de `/v1/models` y se pueden elegir con una nota que recuerda que el modelo debe saber usar herramientas. Escribir `/modelo ollama/<nombre>` funciona o dice por qué no.
- **Cuando el modelo falla, pregunta antes de cambiarlo.** Si el modelo sigue ocupado o fallando después de sus reintentos, una tarjeta lo dice con palabras y ofrece reintentar, elegir otro modelo o usar tu modelo local cuando hay uno que se puede usar; nunca cambia de modelo solo. El modelo que elijas ahí se queda como modelo del proyecto. Con `freevibe -p`, el modelo que falla termina con un mensaje que lo nombra y explica cómo cambiarlo (`--model`, /modelo), y sale con 1.
- **Tres modos básicos.** /modo enseña Preguntar, Editar sin preguntar y Solo planear, una línea cada uno, y Mayús+Tab pasa solo por esos tres. Auto, Permisos completos y Aceptar todo están en «Más modos…», con sus tarjetas de aviso de siempre; las reglas de los comandos de shell están en `/ayuda modo`.
- **Nuevo modo «Aceptar todo».** Un paso por encima de Permisos completos, solo en tu ordenador y solo para esta sesión: la IA ejecuta sin preguntar cualquier comando que no sea rojo (instalaciones, red, `git commit`, scripts) y abre cualquier web pública. Sigue preguntando por los comandos rojos (como `rm -rf`, `git push`, publicar, `sudo`, descargar y ejecutar código, archivos protegidos como `.env` o `~/.ssh`, comodines y argumentos calculados como `$VAR` o `$(…)`, salvo en herramientas que solo reciben archivos como `cp` o `ls`), por los que freevibe no puede leer enteros y por los de shells que no son bash o /bin/sh, y la tarjeta dice por qué. Las herramientas de archivos nunca salen del proyecto ni tocan secretos, y los modelos de pago siguen pidiendo permiso. Se activa con `/modo aceptar-todo` o `freevibe --accept-all` (`--aceptar-todo`), siempre tras una tarjeta de aviso en rojo; no se guarda, no se puede usar en el sandbox ni con `-p`, y en la web es la última opción del menú Modo. Es un freno, no una barrera: para aislar de verdad, usa el sandbox.
- **Doce comandos básicos.** La paleta «/» y `/ayuda` enseñan /modelo, /conectar, /modo, /nuevo, /reanudar, /deshacer, /ajustes, /uso, /privacidad, /idioma, /ayuda y /salir. Los demás siguen funcionando si los escribes y están en `/ayuda todo`, por grupos. /roles, /plan-uso, /esfuerzo, /advisor, /subtareas y /pensar están en /modelo → Avanzado… con el equipo activado. /ajustes tiene cinco ajustes básicos (Modelo, Modo, Idioma, Colores, Tope de gasto) y «Avanzado…»; /conectar recomienda 3 proveedores gratis y «Ver todos…»; /uso enseña solo los proveedores listos.
- **Una barra de estado más tranquila.** Siempre `modo · modelo · /ayuda`, con «Esc parar» solo mientras trabaja y la memoria en palabras solo cuando se está llenando. Los proveedores se nombran por su nombre (Kilo, no `kilo`), un modelo gratis dice «gratis» una sola vez, y un turno con un solo modelo termina «✓ Hecho · 1 petición · …». El aviso de datos de Kilo sale en la tarjeta de confianza, en el primer turno de cada sesión y en /privacidad, no en cada turno.
- **La web va a la par.** La app web usa el mismo modelo único por defecto, el mismo ajuste «Equipo de modelos», la misma lista de modelos locales (con el motivo cuando «En tu ordenador» está vacío) y el mismo aviso único para quien conserva su equipo.

### English

- **One model for everything, by default.** The model you pick does all the work: no fallback chain, no escalation to another model, no advisor or subtasks on another model. The first time you open a folder, freevibe takes the best ready free model, saves it as that project's model and says so on the welcome screen ("Using … · change it with /model"). Provider-side routers (such as `kilo/kilo-auto/free`) are never the default. `/private` is still a route that uses only your local model and providers that don't train on your data.
- **"Model team", opt-in.** Roles (architect, coder, advisor, subtasks, reviewer), the "Automatic" routes and the fallback model are still there: turn them on in /settings → Advanced or /model → Advanced…. If you had customised your team (saved roles, another priority strategy, advisor or subtasks changed, or a route saved as the project's model), it stays on after the update and freevibe says so once.
- **A new /model.** Page 1 has one plain line per model: the current one, up to 3 recent ones, "Free and ready", "On your computer", then "More models…" (the search with prices, context and score, paid models included), "Connect another provider…" and "Advanced…". Each model says "free", "paid" or "local", once. Models that need a key you do not have are not on page 1; in "More models…" they say "needs a key".
- **Every local model, and why one cannot be used.** /model lists every Ollama model by its full name. Those that cannot use tools or do not fit in memory are dimmed with the reason ("cannot use tools", "does not fit in memory: 39.5 GB and your Mac has 24 GB") and cannot be picked. Page 1 shows two (usable first) and "See all N on your computer…" lists every one with its reason. OpenAI-compatible local servers (LM Studio, llama-server, any local URL) are treated as such: their models come from `/v1/models` and can be picked, with a note that the model must be able to use tools. Typing `/model ollama/<name>` works or says why not.
- **When the model fails, it asks before changing it.** When the model is still busy or failing after its retries, a card says so in plain words and offers to retry, pick another model or use your local model when one is usable; it never switches by itself. The model you pick there stays as the project's model. With `freevibe -p`, a failing model ends with a message that names it and how to change it (`--model`, /model), and exits 1.
- **Three basic modes.** /mode shows Ask, Edit without asking and Plan only, one line each, and Shift+Tab cycles only those three. Auto, Full permissions and Accept all live under "More modes…", with their usual warning cards; the shell command rules are in `/help mode`.
- **New "Accept all" mode.** One step above Full permissions, on your computer only and for this session only: the AI runs any command that is not red (installs, network, `git commit`, scripts) and opens any public web page without asking. It still asks for red commands (such as `rm -rf`, `git push`, publishing, `sudo`, downloading and running code, protected files such as `.env` or `~/.ssh`, wildcards and computed arguments such as `$VAR` or `$(…)`, except for tools that only take files such as `cp` or `ls`), for commands freevibe cannot read in full and for shells other than bash or /bin/sh, and the card says why. File tools never leave the project or touch secrets, and paid models still ask first. Turn it on with `/mode accept-all` or `freevibe --accept-all` (`--aceptar-todo`), always after a red warning card; it is never saved, cannot be used in the sandbox or with `-p`, and on the web it is the last entry of the Mode menu. It is a speed bump, not a barrier: to really isolate the AI, use the sandbox.
- **Twelve basic commands.** The "/" palette and `/help` show /model, /connect, /mode, /new, /resume, /undo, /settings, /usage, /privacy, /lang, /help and /exit. Every other command still works when typed and is listed in `/help all`, grouped. /roles, /plan, /effort, /advisor, /subtasks and /think live in /model → Advanced… with the team on. /settings has five basics (Model, Mode, Language, Colours, Spend cap) and "Advanced…"; /connect recommends 3 free providers and "See all…"; /usage shows only the providers that are ready.
- **A calmer status line.** Always `mode · model · /help`, with "Esc stop" only during a turn and the memory in words only when it runs low. Providers are named by their name (Kilo, not `kilo`), a free model says "free" once, and a turn on one model ends "✓ Done · 1 request · …". Kilo's data warning shows on the trust card, on the first turn of each session and in /privacy, not on every turn.
- **The web keeps up.** The web app uses the same one-model default, the same "Model team" setting, the same local-model listing (with the reason when "On your computer" is empty) and the same one-time line for users who keep their team.

## v0.5.2 — Arena: relleno solo con modelos gratis y rechazos con su motivo / Arena: free-only fill and refusals with their reason (2026-12-11)

### Español

- **El relleno hasta dos carriles solo usa modelos gratis.** Sin `--models`, `freevibe arena` sigue eligiendo un modelo por proveedor (que puede ser de pago si ese proveedor no tiene ninguno gratis, y entonces pregunta como siempre), pero ya no completa hasta dos carriles con un modelo de pago. Si solo hay uno gratis (por ejemplo, un proveedor con clave que tiene un modelo gratis y varios de pago), compite ese solo y freevibe dice cómo tener más, en lugar de añadir uno de pago y preguntar (o pedir `--yes` en una tubería o en CI). Con solo modelos de pago de un proveedor (por ejemplo, solo una clave de Anthropic) compite uno, como en la v0.5.0; la v0.5.1 añadía un segundo de pago. La página web no cambia: enseña los modelos elegidos y su precio antes de empezar.
- **Ctrl+C en las preguntas de la arena sale con 130.** En la pregunta de confianza en la carpeta, en la de modelos de pago y en la de pago de `freevibe arena judge`, Ctrl+C dice «Cancelado: …» y sale con el código 130 sin confiar en la carpeta, empezar, enviar ni gastar nada (antes: «error Aborted with Ctrl+C» y código 1). Ctrl+D cuenta como «No»: sale con 2 en la pregunta de confianza y con 1 en las de pago, igual que un «n».
- **El juez IA espera su primera palabra mientras el proveedor sigue ahí.** Si el proveedor del juez manda señales de vida (comentarios de keep-alive) pero tarda más de 60 segundos en empezar a responder, el juez sigue esperando hasta 3 minutos en lugar de cortarse a los 60. Un proveedor que no manda nada sigue fallando a los 60 segundos, y el error ahora lo dice («the provider sent nothing for 60s»). El resto de peticiones (sesiones del agente, carriles de la arena) mantiene sus límites.
- **Un modelo rechazado dice por qué.** `freevibe arena --models` y el juez (`--judge`, `arena judge` y la web) explican cada nombre que no pueden usar: es un enrutador que elige otro modelo en cada petición (como `kilo/kilo-auto/free`), se ha sustituido por una versión nueva, se va a retirar pronto, no tiene precio publicado, es una variante por lotes o TEE, no puede usar herramientas, el proveedor no te lo ofrece ahora (puede que ya no exista o que necesite tu propia clave), no hay ningún proveedor conectado con ese nombre, o le falta el proveedor (`escríbelo con su proveedor, kilo/…`). En la terminal, la arena añade una línea con hasta 5 modelos que pueden competir ahora.
- **`freevibe models` marca los modelos que pueden competir.** Cada modelo en la nube que la arena acepta lleva la etiqueta «arena» (y `"arena": true` en `--json`); un modelo recomendado (★) que su proveedor ya no ofrece dice «no disponible ahora»; y la nota final enseña un nombre completo `<proveedor>/<modelo>` para copiar.
- **Ningún bloqueo de sesión sobrevive a quien la escribe.** Al cerrar una sesión mientras se para su turno, lo último que escribe ese turno sigue guardándose, pero el bloqueo de la sesión ya no se queda tomado; cerrar espera hasta 5 segundos a que ese turno termine. Las pruebas de freevibe ya no escriben en tu carpeta `~/.freevibe`.
- **README:** el párrafo de la arena dice que solo completa con modelos gratis.

### English

- **The fill to two lanes uses free models only.** Without `--models`, `freevibe arena` still picks one model per provider (a paid one when that provider has no free model, which asks as before), but it no longer fills to two lanes with a paid model. When only one free model can race (for example a keyed provider with one free model and several paid ones), that one races alone and freevibe says how to get more, instead of adding a paid one and asking (or wanting `--yes` in a pipe or CI). With only paid models from one provider (for example only an Anthropic key) one of them races, as in v0.5.0; v0.5.1 added a second paid one. The web page is unchanged: it shows the picked models and their prices before starting.
- **Ctrl+C at the arena's questions exits 130.** At the folder trust question, the paid-model question and `freevibe arena judge`'s paid question, Ctrl+C says "Cancelled: …" and exits with code 130, trusting, starting, sending and spending nothing (before: "error Aborted with Ctrl+C" and code 1). Ctrl+D counts as No: it exits 2 at the trust question and 1 at the paid ones, like typing n.
- **The AI judge waits for its first word while the provider is still there.** When the judge's provider sends signs of life (keep-alive comments) but needs more than 60 seconds to start answering, the judge keeps waiting for up to 3 minutes instead of being cut at 60. A provider that sends nothing still fails after 60 seconds, and the error now says so ("the provider sent nothing for 60s"). Every other request (agent sessions, arena lanes) keeps its limits.
- **A refused model says why.** `freevibe arena --models` and the judge (`--judge`, `arena judge` and the web page) explain each name they cannot use: a router that picks another model on each request (such as `kilo/kilo-auto/free`), replaced by a newer version, about to be retired, no published price, a batch or TEE variant, cannot call tools, not offered to you by its provider right now (it may be gone, or need your own key), no connected provider of that name, or the provider is missing (`write it with its provider, kilo/…`). In the terminal the arena adds a line with up to 5 models that can race now.
- **`freevibe models` marks the models that can race.** Every cloud model the arena accepts gets the "arena" tag (and `"arena": true` in `--json`); a recommended model (★) its provider no longer offers says "not offered now"; and the closing note shows a full `<provider>/<model>` name to copy.
- **No session lock outlives its writer.** When a session closes while its turn is being stopped, the turn's last record is still saved, but the session's lock is no longer left taken; closing waits up to 5 seconds for that turn to end. freevibe's own tests no longer write into your `~/.freevibe` folder.
- **README:** the arena paragraph says the fill uses free models only.

## v0.5.1 — Arena: al menos dos carriles y un juez en streaming / Arena: at least two lanes and a streamed judge (2026-12-11)

### Español

- **Al menos dos carriles por defecto.** Sin `--models`, `freevibe arena` sigue eligiendo un modelo por proveedor, pero si eso da uno solo (una instalación nueva sin claves solo tiene los modelos gratis de Kilo), completa hasta dos con los siguientes de la misma lista: gratis primero y nunca un modelo local. Si solo un modelo puede competir, la carrera empieza con un carril y freevibe dice cómo tener más (`freevibe setup` o `--models`).
- **La arena pregunta una vez si confías en una carpeta nueva.** En una terminal (sin `--json`), `freevibe arena "tarea"` en una carpeta que freevibe nunca ha abierto pregunta si confías en ella y empieza (por defecto No), en lugar de salir con error. Sin terminal (una tubería, CI) o con `--json` sigue haciendo falta `--trust`.
- **El juez IA recibe su respuesta en streaming.** Con un modelo gratis lento, Kilo cerraba la petición del juez a los 60 segundos más o menos si aún no había llegado nada, antes de que la respuesta estuviera lista; ahora la respuesta llega a medida que el modelo la escribe.
- **Errores del juez con su motivo.** Cuando el proveedor del juez falla, el mensaje cita lo que dijo el proveedor (sin tus claves) en lugar de solo «error de red». Si un proveedor cierra la conexión, el error lo dice (por ejemplo «other side closed») en lugar de solo «fetch failed».
- **README:** «Novedades de la v0.5» (la arena) va primero y la v0.4 queda plegada; los README en portugués, francés e italiano tienen un párrafo sobre la arena.

### English

- **At least two lanes by default.** Without `--models`, `freevibe arena` still picks one model per provider, but when that gives only one (a fresh install with no keys has only Kilo's free models), it fills to two with the next ones from the same list: free first and never a local model. When only one model can race, the race starts with one lane and freevibe says how to get more (`freevibe setup` or `--models`).
- **The arena asks once whether to trust a new folder.** In a terminal (without `--json`), `freevibe arena "task"` in a folder freevibe has never opened asks whether to trust it and start (default No) instead of exiting with an error. Without a terminal (a pipe, CI) or with `--json`, `--trust` is still needed.
- **The AI judge gets its answer streamed.** With a slow free model, Kilo closed the judge's request after about 60 seconds with nothing sent yet, before the answer was ready; now the answer arrives as the model writes it.
- **Judge errors give their reason.** When the judge's provider fails, the message quotes what the provider said (without your keys) instead of only "network error". When a provider closes the connection, the error says so (for example "other side closed") instead of only "fetch failed".
- **README:** "What's new in v0.5" (the arena) comes first and v0.4 is folded away; the Portuguese, French and Italian READMEs gain a paragraph about the arena.

## v0.5.0 — Arena: varios modelos, una tarea / Arena: one task, several models (2026-12-11)

### Español

- **`freevibe arena "tarea"`: la misma tarea a varios modelos a la vez.** Hasta 6 con `--models`; sin él, hasta 3 de proveedores distintos, los gratis primero. Cada modelo trabaja en su propia copia de la carpeta, en `~/freevibe-arena`, así que tu proyecto no cambia.
- **El coste de cada modelo, en directo.** Un panel muestra lo que gasta cada uno, sus tokens y lo que está haciendo. Los modelos de pago preguntan antes de empezar y `--max-cost` (1 $ por defecto) limita toda la carrera; una petición que ya está en curso termina.
- **Resultados lado a lado.** Al acabar, la clasificación pone primero a los que terminan, luego a los que pasan el comando `--check` y luego al más barato y al más rápido. `freevibe arena open <carrera> [carril]` abre en el navegador lo que ha hecho cada uno (solo lectura, aislado).
- **Juez IA.** `freevibe arena judge <carrera> [modelo]`, o `--judge auto` al final de una carrera, pide a un modelo que lea el código de cada resultado sin saber de qué modelo es, elija el mejor, explique por qué y diga en qué falla cada uno de los demás. Lee el código, no la página en el navegador. Un juez de pago pregunta antes, y `--max-cost` (0,25 $ por defecto; `--judge-max-cost` en una carrera) limita lo que gasta. Su elección se guarda aparte de tus votos.
- **Tu clasificación.** `freevibe arena vote <carrera> <carril>` elige el ganador, y `freevibe arena history` muestra las carreras anteriores y tu clasificación por modelo: victorias (tus votos), veces que el juez lo eligió, carreras terminadas, y coste y tiempo medianos.
- **Página Arena en la app web**, con la misma carrera en directo, los resultados, la vista previa de cada web, el juez y el historial.
- **OpenRouter:** si su lista de modelos con tu clave tarda en llegar, los modelos de pago ya no desaparecen del selector.
- **README en francés, italiano y portugués**, y el GIF de la demo al principio de cada README.
- **Una estrella, una sola vez.** Después de tres sesiones de la app que terminan sin error, freevibe pide una vez una estrella en GitHub. El contador se queda en `~/.freevibe/star-prompt.json` y no se envía nada por la red. `FREEVIBE_NO_STAR_PROMPT=1` lo desactiva; tampoco aparece en CI, sin terminal ni con `-p`.

### English

- **`freevibe arena "task"`: the same task for several models at once.** Up to 6 with `--models`; without it, up to 3 from different providers, free ones first. Each model works in its own copy of the folder, in `~/freevibe-arena`, so your project never changes.
- **Each model's cost, live.** A board shows what each one spends, its tokens and what it is doing. Paid models ask before they start, and `--max-cost` (default $1) caps the whole race; a request already under way still finishes.
- **Results side by side.** When the race ends, the ranking puts the ones that finished first, then the ones that pass the `--check` command, then the cheapest and the fastest. `freevibe arena open <run> [lane]` opens what each one built in your browser (read-only, isolated).
- **AI judge.** `freevibe arena judge <run> [model]`, or `--judge auto` at the end of a race, asks a model to read each result's code without knowing which model wrote it, pick the best, say why, and say what each other one gets wrong. It reads the code, not the rendered page. A paid judge asks first, and `--max-cost` (default $0.25; `--judge-max-cost` on a race) caps what it spends. Its pick is kept apart from your own votes.
- **Your leaderboard.** `freevibe arena vote <run> <lane>` picks the winner, and `freevibe arena history` shows past races and your ranking per model: wins (your votes), times the judge picked it, finished races, and median cost and time.
- **An Arena page in the web app**, with the same live race, the results, a preview of each site, the judge and the history.
- **OpenRouter:** when its model list for your key is slow to arrive, its paid models no longer disappear from the picker.
- **READMEs in French, Italian and Portuguese**, and the demo GIF near the top of every README.
- **One star, asked once.** After three app sessions that end without an error, freevibe asks once for a GitHub star. The counter stays in `~/.freevibe/star-prompt.json` and nothing is sent over the network. `FREEVIBE_NO_STAR_PROMPT=1` turns it off; it also stays quiet in CI, without a terminal and with `-p`.

## v0.4.0 — Se instala con una línea / Install with one line (2026-12-10)

### Español

- **Instalador de una línea para macOS y Linux:** `curl -fsSL https://raw.githubusercontent.com/htsecurity/freevibe/main/install.sh | sh`. No hace falta Node.js, npm ni `sudo`: si tu ordenador no tiene Node.js 22 o superior, freevibe recibe su propia copia de nodejs.org (solo HTTPS, con SHA-256 comprobado) dentro de `~/.freevibe`. Ejecútalo otra vez para actualizar. En Windows se sigue instalando con `npm install -g freevibe`.
- **Un Node.js antiguo ya no muestra una traza de error.** Por debajo de Node.js 20 freevibe se detiene con un mensaje claro que incluye la línea del instalador; con la 20 y la 21 arranca con un aviso de una línea.
- **Aviso de versión nueva.** freevibe te dice cuándo hay una versión nueva y con qué comando actualizar (el instalador o `npm install -g freevibe`): en la pantalla de bienvenida, en `freevibe doctor` y al final de `freevibe update`. Para saberlo pregunta a `registry.npmjs.org` como mucho una vez al día y no envía nada sobre ti. Se desactiva con `FREEVIBE_NO_UPDATE_CHECK=1`. freevibe nunca se actualiza solo.
- **Empieza con la tarea:** `freevibe "añade un formulario de contacto"` abre la app y se pone con ello (en un script funciona como `-p`). Con `-p` en una carpeta nueva, `--trust` confía en ella y ejecuta. Si `-p` no puede seguir, ahora dice por qué y qué opción lo permite, y un `--model` mal escrito sugiere los nombres más parecidos.
- **Esperas explicadas.** Si un modelo gratis tarda, `-p` dice a qué modelo espera pasados 3 segundos y la app lo explica a los 10 segundos, con cómo salir (Esc, `/modelo`). La velocidad de los modelos gratis no cambia.
- **Temas y accesibilidad en la terminal.** `/tema` (también en `/ajustes`): oscuro, claro, alto contraste, sin colores o automático. `freevibe --plain` es ahora texto simple de verdad para lectores de pantalla: sin colores ni recuadros, menús numerados y una línea de progreso cada 15 segundos más o menos. `FREEVIBE_REDUCED_MOTION=1` deja quieta la marca de espera. Guía nueva: docs/accesibilidad.md.
- **Tus propios comandos y reglas.** Los archivos Markdown de `~/.freevibe/commands/` (y de `.freevibe/commands/` en un proyecto) se convierten en comandos `/nombre` en la app de terminal; solo envían un mensaje a la IA, y los que vienen con un proyecto se muestran enteros y piden tu sí. `~/.freevibe/AGENTS.md` guarda tus reglas para todos los proyectos. Referencia nueva: docs/personalizacion.md.
- **`/ajustes` enseña cada preferencia con su valor actual** y dónde se guarda. Los errores de `config.json` y `app.json` dicen el archivo, el ajuste y qué hacer.
- **Menús que caben en terminales pequeñas.** Los menús más altos que la ventana se desplazan y dicen cuántas filas quedan ocultas. `/conectar` ya no abre el navegador al elegir un proveedor: enseña el enlace y pregunta. El primer Ctrl+C dice que pulses otra vez para salir, y tienes 3 segundos.
- **Ayudantes también con `-p`.** Con el asesor y las subtareas activos, una ejecución con `-p` puede usarlos, con los mismos permisos que la propia ejecución. Con `--max-requests` no se usan, para que el tope cuente todas las peticiones. `/estadisticas` marca 0,00 $ cuando solo has usado modelos gratis, y la línea del final de cada turno cuenta también las peticiones de los ayudantes.
- **Un idioma por pantalla.** En español se muestran `/objetivo` y `/presupuesto`; en inglés, `/plan`. Los nombres antiguos siguen funcionando. La bienvenida te dice qué escribir, la barra de estado dice «memoria» en lugar de «ctx», y `freevibe help <comando>` explica cada opción con ejemplos. Si escribes mal un comando, freevibe sugiere el correcto.
- **App web más accesible.** Los lectores de pantalla oyen «Trabajando», «Esperando tu respuesta» y «Terminado» una vez cada uno, los campos y botones tienen un borde que se ve, las tarjetas de permiso se leen enteras, y la bienvenida y los Ajustes caben en un móvil de 320 px.
- **`freevibe web --lang es|en` abre el panel en ese idioma**, solo esa vez: el idioma que guardaste en el panel (Ajustes, General, Idioma) no cambia. Antes `--lang` solo cambiaba las líneas del terminal.
- **El instalador actualiza su propio Node.js.** Al volver a ejecutar la línea, si el Node.js privado de freevibe es más antiguo, se descarga el nuevo (con la misma comprobación SHA-256), se cambia solo cuando el nuevo arranca freevibe y el anterior se borra después, salvo si un proceso de freevibe aún lo usa. Si algo falla, se queda el anterior. `freevibe doctor` tiene en cuenta `ZDOTDIR` al decir dónde añadir el PATH.

### English

- **One-line installer for macOS and Linux:** `curl -fsSL https://raw.githubusercontent.com/htsecurity/freevibe/main/install.sh | sh`. No Node.js, npm or `sudo` needed: if your computer has no Node.js 22 or newer, freevibe gets its own copy from nodejs.org (HTTPS only, SHA-256 checked) inside `~/.freevibe`. Run it again to update. On Windows, keep installing with `npm install -g freevibe`.
- **An old Node.js no longer prints a stack trace.** Below Node.js 20 freevibe stops with a clear message that gives the installer line; on 20 and 21 it starts with a one-line warning.
- **New-version notice.** freevibe tells you when a newer version is out and which command updates it (the installer, or `npm install -g freevibe`): on the welcome screen, in `freevibe doctor` and at the end of `freevibe update`. For this it asks `registry.npmjs.org` at most once a day and sends nothing about you. Turn it off with `FREEVIBE_NO_UPDATE_CHECK=1`. freevibe never updates itself.
- **Start with the task:** `freevibe "add a contact form"` opens the app and starts on it (in a script it works like `-p`). With `-p` in a new folder, `--trust` trusts it and runs. When `-p` cannot go on, it now says why and which option allows it, and a mistyped `--model` suggests the closest names.
- **Waits explained.** When a free model is slow, `-p` says which model it is waiting for after 3 seconds and the app explains it after 10 seconds, with how to leave (Esc, `/model`). The speed of the free models is unchanged.
- **Themes and accessibility in the terminal.** `/theme` (also in `/settings`): dark, light, high contrast, no colours or automatic. `freevibe --plain` is now really plain for screen readers: no colours or boxes, numbered menus and a progress line about every 15 seconds. `FREEVIBE_REDUCED_MOTION=1` keeps the waiting mark still. New guide: docs/accessibility.md.
- **Your own commands and rules.** Markdown files in `~/.freevibe/commands/` (and `.freevibe/commands/` in a project) become `/name` commands in the terminal app; they only send a message to the AI, and the ones that come with a project are shown in full and need your yes. `~/.freevibe/AGENTS.md` holds your rules for every project. New reference: docs/customization.md.
- **`/settings` shows every preference with its current value** and where it is saved. Errors in `config.json` and `app.json` name the file, the setting and what to do.
- **Menus that fit small terminals.** Menus taller than the window scroll and say how many rows are hidden. `/connect` no longer opens your browser when you pick a provider: it shows the link and asks. The first Ctrl+C says to press it again to quit, and you have 3 seconds.
- **Helpers in `-p` too.** With the advisor and subtasks on, a `-p` run can use them, with the same permissions as the run itself. With `--max-requests` they are not used, so the cap counts every request. `/stats` shows $0.00 when you only used free models, and the line at the end of each turn also counts the helpers' requests.
- **One language per screen.** English shows `/plan`; Spanish shows `/objetivo` and `/presupuesto`. Every old name still works. The welcome screen tells you what to type, the status line says "memory" instead of "ctx", and `freevibe help <command>` explains each option with examples. A mistyped command gets a suggestion.
- **A more accessible web app.** Screen readers hear "Working", "Waiting for your answer" and "Finished" once each, boxes and buttons have a border you can see, permission cards are read in full, and onboarding and Settings fit a 320 px phone.
- **`freevibe web --lang es|en` opens the panel in that language**, for that launch only: the language you saved in the panel (Settings, General, Language) does not change. Before, `--lang` only changed the terminal lines.
- **The installer updates its own Node.js.** Running the line again downloads a newer private Node.js when freevibe's is older (same SHA-256 check), switches only once the new one starts freevibe, and removes the old one afterwards unless a freevibe process still uses it. If anything fails, the old one stays. `freevibe doctor` honours `ZDOTDIR` when it says where to add the PATH line.

## v0.3.4 — Actualizar sin "Permission denied" / Upgrade without "Permission denied" (2026-12-10)

### Español

- **Actualizar ya no deja `freevibe` sin permiso para ejecutarse.** Si lo instalaste antes con la línea de la v0.2 (`npm install -g github:htsecurity/freevibe`), un solo `npm install -g freevibe` te deja ahora un `freevibe` que funciona, porque el paquete de npm trae `dist/cli.js` como ejecutable. Con la 0.3.3, `freevibe`, `npx freevibe` y `npx freevibe doctor` decían "Permission denied" hasta que lo instalabas una segunda vez.
- Las pruebas y la CI comprueban que el paquete empaquetado lo trae ejecutable.

### English

- **Upgrading no longer leaves `freevibe` without permission to run.** If you installed it before with v0.2's line (`npm install -g github:htsecurity/freevibe`), one `npm install -g freevibe` now gives you a `freevibe` that works, because the npm package ships `dist/cli.js` as an executable. With 0.3.3, `freevibe`, `npx freevibe` and `npx freevibe doctor` said "Permission denied" until you installed it a second time.
- The tests and CI check that the packed package ships it executable.

## v0.3.3 — Instálalo desde npm / Install it from npm (2026-12-10)

### Español

- **Se instala con `npm install -g freevibe`.** freevibe ya está en npm, así que la línea que te da la app después de abrirlo con `npx` (y la del README y las guías) es ahora `npm install -g freevibe`: más corta, más rápida y ocupa la mitad (15 MB en vez de 29 MB). La de la v0.3.2, desde el tarball de GitHub, sigue funcionando.

### English

- **Install it with `npm install -g freevibe`.** freevibe is on npm now, so the line the app gives you after you start it with `npx` (and the one in the README and the guides) is now `npm install -g freevibe`: shorter, faster and half the size (15 MB instead of 29 MB). v0.3.2's line, from GitHub's tarball, still works.

## v0.3.2 — Escribe solo `freevibe` / Type just `freevibe` (2026-12-09)

### Español

- **Abrirlo escribiendo solo `freevibe`.** Si lo abres con `npx`, freevibe te dice al empezar la línea que lo instala como comando, en una fila propia para copiarla entera: `npm install -g https://github.com/htsecurity/freevibe/tarball/main`. Se instala desde el tarball de GitHub: con `npm install -g github:htsecurity/freevibe`, npm 10 y 11 dejan un enlace roto o fallan al preparar el paquete. Lo dice en la app de terminal, al abrir el panel web y en `freevibe` sin terminal.
- **"command not found" después de instalarlo:** `npx github:htsecurity/freevibe doctor` dice en qué carpeta lo puso npm y te da la línea exacta que pegar para tu terminal (zsh, bash, fish o PowerShell). La línea no estropea un `~/.zshrc` que no acaba en salto de línea, y en bash de macOS usa el archivo que tu terminal ya lee.
- Un `freevibe` antiguo que no se puede ejecutar (por ejemplo un enlace a una copia vieja) ya no cuenta como instalado.
- El README explica la instalación en un paso visible, con qué hacer ante `command not found` o `EACCES`.

### English

- **Open it by typing just `freevibe`.** When you start freevibe with `npx`, it shows the line that installs it as a command, on a row of its own so you can copy it whole: `npm install -g https://github.com/htsecurity/freevibe/tarball/main`. It installs from GitHub's tarball: with `npm install -g github:htsecurity/freevibe`, npm 10 and 11 leave a broken link or fail while preparing the package. It shows it in the terminal app, when it opens the web panel, and in `freevibe` without a terminal.
- **"command not found" after installing:** `npx github:htsecurity/freevibe doctor` says which folder npm put it in and gives the exact line to paste for your terminal (zsh, bash, fish or PowerShell). The line does not break a `~/.zshrc` that lacks a final newline, and on macOS bash it uses the startup file your terminal already reads.
- An old `freevibe` that cannot run (for example a link to an old checkout) no longer counts as installed.
- The README shows the install as a visible step, with what to do on `command not found` or `EACCES`.

## v0.3.1 — Pulido / Polish (2026-12-09)

### Español

- **Un solo logo.** La barra lateral ya no muestra dos capibaras juntos.
- **Cambiar de idioma** (ES/EN) traduce también las tarjetas abiertas y la barra del proyecto, sin perder lo que ya habías marcado o escrito.
- **Barra lateral:** el estado de cada proyecto se lee entero, debajo del nombre.
- **Revisión del sandbox:** los archivos señalados se llaman "Señalados", así "marcar" solo significa seleccionar; la tarjeta nombra `lefthook.yml` cuando es lo que ejecuta código.
- **Sesión del panel:** si termina, el aviso dice que la sesión ha terminado, no que freevibe se ha reiniciado.
- **Seguridad:** una clave partida por un carácter invisible ya no se cuela en la salida de los comandos, y varias claves pegadas entre sí (GitHub, Slack, OpenAI, claves privadas) se ocultan enteras; las claves `extends`/`remotes` de lefthook escritas con anclas YAML (`<<:`) también retienen el código.
- `/estadisticas` dice "1 turno" en singular.
- El README reproduce el vídeo de la v0.3 en la propia página, con enlace a YouTube.

### English

- **One logo.** The sidebar no longer shows two capybaras side by side.
- **Switching language** (ES/EN) also translates open cards and the project bar, keeping what you had ticked or typed.
- **Sidebar:** each project's status reads whole, under its name.
- **Sandbox review:** flagged files are called "flagged" everywhere, and the card names `lefthook.yml` when that is what runs code.
- **Panel session:** when it ends, the notice says the session ended, not that freevibe restarted.
- **Security:** a key split by an invisible character no longer slips into command output, and keys glued together (GitHub, Slack, OpenAI, private keys) are hidden whole; lefthook `extends`/`remotes` set through YAML anchors (`<<:`) also hold code back.
- `/estadisticas` says "1 turn" in the singular.
- The README plays the v0.3 promo video inline, with a link to YouTube.

## v0.3.0 — App web / Web app (2026-12-09)

### Español

**freevibe v0.3.0 (vista previa).** El mismo agente, ahora también en tu navegador.

#### Novedades: la app web local (`freevibe web`)

- **Proyectos.** Una pantalla de inicio con tus carpetas recientes; abres una con el selector de carpetas del sistema o con Explorar.
- **El agente en el navegador.** Las mismas tarjetas de aprobación que en la terminal. **Modo**, **Esfuerzo**, **Modelo** y **Dónde trabaja** (tu ordenador o el sandbox) están siempre a la vista y se cambian con un clic.
- **Selector de modelos.** Modelos gratis, baratos y premium, con los precios de hoy.
- **Proveedores y claves.** Conectas un proveedor y guardas su clave desde el navegador; activar un modelo de pago te pide confirmación antes.
- **Ajustes** en su propia pantalla.
- **Móvil.** La app se adapta a una pantalla de teléfono.
- **Sandbox con revisión antes de aplicar.** Ves qué cambió en la copia aislada, archivo por archivo, antes de pasarlo a tu proyecto. Los archivos que un hook de git o una configuración pueden ejecutar salen marcados y sin seleccionar.

#### Seguridad, en pocas palabras

- La app solo escucha en `127.0.0.1`: solo tu ordenador puede abrirla, nadie más en tu red.
- Tus claves se quedan en tu ordenador (en `~/.freevibe/keys.env`).

#### Cómo abrirla

```bash
npx github:htsecurity/freevibe web
```

Se abre el navegador con la sesión ya iniciada. Usa `--port` para otro puerto y `--no-open` para solo imprimir el enlace.

Windows: el agente de terminal funciona como antes; la app web aún no está probada en Windows.

### English

**freevibe v0.3.0 (preview).** The same agent, now in your browser too.

#### New: the local web app (`freevibe web`)

- **Projects.** A home screen with your recent folders; open one with the system folder picker or with Browse.
- **The agent in the browser.** The same approval cards as in the terminal. **Mode**, **Effort**, **Model** and **where it runs** (your computer or the sandbox) are always visible and change with one click.
- **Model picker.** Free, cheap and premium models, with today's prices.
- **Providers and keys.** Connect a provider and save its key from the browser; turning on a paid model asks you to confirm first.
- **Settings** on their own screen.
- **Phone layout.** The app fits a phone screen.
- **Sandbox with a review before apply.** See what changed in the isolated copy, file by file, before it goes into your project. Files a git hook or a config can run come flagged and unticked.

#### Security, in plain words

- The app listens only on `127.0.0.1`: only your computer can open it, nobody else on your network.
- Your keys stay on your computer (in `~/.freevibe/keys.env`).

#### How to open it

```bash
npx github:htsecurity/freevibe web
```

The browser opens already signed in. Use `--port` for another port and `--no-open` to only print the link.

Windows: the terminal agent works as before; the web app is not tested on Windows yet.
