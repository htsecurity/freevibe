# Changelog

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
