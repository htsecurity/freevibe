# Changelog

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
