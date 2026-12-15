<p align="right"><a href="https://github.com/htsecurity/freevibe/blob/main/README.md">English</a> | <b>Español</b> | <a href="https://github.com/htsecurity/freevibe/blob/main/README.pt.md">Português</a> | <a href="https://github.com/htsecurity/freevibe/blob/main/README.fr.md">Français</a> | <a href="https://github.com/htsecurity/freevibe/blob/main/README.it.md">Italiano</a></p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/fv/freevibe-dark.svg">
    <img src="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/fv/freevibe-light.svg" width="100%" alt="freevibe">
  </picture>
</p>

<h3 align="center">Abre una carpeta y cuéntale a tu IA qué quieres crear.</h3>
<p align="center">Trabaja con Claude Code, Codex, Gemini mediante Google Antigravity o Grok Build. Mira qué archivos cambian, comprueba las pruebas y decide qué conservar.</p>

<p align="center">
  <strong><a href="https://htsecurity.github.io/freevibe/#descarga">Descargar para Mac o Windows</a></strong> · <a href="https://htsecurity.github.io/freevibe/#historia">Conoce FreeVibe en vídeo</a> · <a href="https://htsecurity.github.io/freevibe/#demo">Probar la demo de reservas</a> · <a href="https://htsecurity.github.io/freevibe/guia.html">Guía de escritorio</a> · <a href="https://github.com/htsecurity/freevibe/releases/tag/v0.7.2">v0.7.2</a>
</p>

<p align="center"><a href="https://htsecurity.github.io/freevibe/#chat"><img src="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/fv/chat-071.png" width="100%" alt="FreeVibe lee el proyecto, enseña una prueba fallida y edita un archivo. En el editor se puede enviar ahora o dejar en cola."></a><br>
<sub><a href="https://htsecurity.github.io/freevibe/#chat">Ver el chat en acción</a> · Ejemplo con un cliente simulado · 17 segundos</sub></p>

<p align="center"><a href="#instalar">Instalar</a> | <a href="#empieza">Empieza</a> | <a href="#mira-el-tutorial">Vídeo</a> | <a href="#novedades-de-la-v06">Novedades</a> | <a href="#así-se-ve">Capturas</a> | <a href="#preguntas-frecuentes">Preguntas frecuentes</a></p>

## FreeVibe 0.7.2 · Escritorio

**Arena** · Compara de dos a seis modelos y vota antes de ver sus nombres. Filtra por **Premium** para las API de gama alta. En **Mis cuentas** puedes elegir modelos disponibles en Claude Code y Codex si tienes una sesión activa y las herramientas locales habilitadas. Puedes combinar los dos orígenes. Revisa la cuota del plan y el coste de las API antes de empezar.

Prueba <b>Plantillas sin cuenta</b> para crear una página de reservas sin conexión. Para tu propio proyecto, elige una carpeta de confianza y conecta un agente. Las suscripciones compatibles usan la cuota de tu plan. Las API pueden tener coste aparte.

**Qué cambia** · Pega capturas, escribe <code>@</code> para buscar un archivo y sigue las acciones en el chat. En Ajustes → General puedes activar <b>Simplificada</b>. En sesiones compatibles de Grok Build, <b>Enviar ahora</b> permite añadir una indicación durante la tarea. Intro deja el mensaje en cola.

**[macOS · Apple Silicon](https://htsecurity.github.io/freevibe/#mac)** &nbsp; · &nbsp; **[Windows · x64](https://htsecurity.github.io/freevibe/#win)** &nbsp; · &nbsp; [SHA-256](https://htsecurity.github.io/freevibe/SHA256SUMS)

El DMG para Apple Silicon tiene firma local ad hoc y carece de notarización. El EXE de Windows x64 está sin firmar. Si tu sistema bloquea la instalación, mantén activadas sus protecciones.

<p align="center">⭐ <a href="https://github.com/htsecurity/freevibe">Dale una estrella a freevibe en GitHub</a> si te gusta</p>

## Instalar

**Terminal · Node.js 22 o superior**

Instala esta versión directamente desde GitHub. Para la aplicación de escritorio puedes saltarte estos comandos.

```bash
npm install -g https://github.com/htsecurity/freevibe/releases/download/v0.7.2/freevibe-0.7.2.tgz
```

> Las demás opciones para la terminal usan la versión publicada en npm, que puede ser anterior.

**macOS y Linux:** pega una línea. No hace falta Node.js, ni `sudo`, ni contraseña.

```bash
curl -fsSL https://raw.githubusercontent.com/htsecurity/freevibe/main/install.sh | sh
```

**Windows, o si ya tienes [Node.js 22 o superior](https://nodejs.org):**

```bash
npm install -g freevibe
```

Después abre una terminal nueva y escribe `freevibe`. Para probarlo sin instalar nada, ejecuta `npx freevibe`.

<details>
<summary>¿Nunca has usado una terminal?</summary>

1. En un Mac, pulsa Cmd+Espacio, escribe `Terminal` y pulsa Enter. Se abre una ventana en la que puedes escribir.
2. Copia la primera línea de arriba (la que empieza por `curl`), pégala en esa ventana y pulsa Enter.
3. Espera a que diga que freevibe está instalado. Abre una ventana nueva de Terminal, escribe `freevibe` y pulsa Enter.

Si lo abres con `npx freevibe`, puede que npm pregunte `Ok to proceed? (y)` la primera vez. Escribe `y` y pulsa Enter.

</details>

<details>
<summary>Qué hace el instalador, cómo actualizar y cómo desinstalar</summary>

- **Qué hace.** Todo se guarda en la carpeta `.freevibe` de tu carpeta personal. Si tu ordenador no tiene Node.js 22 o superior, el instalador descarga el oficial de nodejs.org (unos 50 MB, con la suma de comprobación verificada) solo para freevibe. Si ya tienes un Node.js, no lo toca.
- **Actualizar.** Ejecuta la misma línea otra vez, o `npm install -g freevibe` otra vez si lo instalaste con npm. freevibe te avisa cuando hay una versión nueva y te dice cuál de las dos usar. Nunca se actualiza solo. Volver a ejecutar la línea también actualiza el Node.js propio de freevibe si está anticuado; si la descarga falla, se queda el anterior y sigue funcionando.
- **Desinstalar si usaste el instalador.** Borra `~/.freevibe/bin`, `~/.freevibe/pkg` y `~/.freevibe/runtime`, y después borra la línea `# freevibe` y la que tiene debajo en el archivo de inicio de tu shell (por ejemplo `~/.zshrc`).
- **Desinstalar si usaste npm.** Ejecuta `npm uninstall -g freevibe`.
- Tus ajustes y claves son los demás archivos de `~/.freevibe`. Borra también esa carpeta solo si quieres eliminarlos.

</details>

<p align="center">
  <a href="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/demo-es.svg"><img src="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/demo-es.svg" width="100%" alt="Grabación de terminal: freevibe se abre con su capibara pixelada, le pides arreglar el total de una factura, lee el código, ejecuta los tests que fallan, pide permiso antes de cambiar una línea y los tests pasan, todo con un modelo gratis"></a>
  <br><sub>Una sesión real con un modelo gratis de Kilo, sin cuenta. Pausas acortadas ×7. Tócala para verla en grande.</sub>
</p>

> [!NOTE]
> **Vista previa v0.6.** Los comandos que apruebas se ejecutan en tu ordenador, salvo que uses el sandbox (Mac con Apple silicon y Colima).

## Novedades de la v0.6

- **Un solo modelo para todo, por defecto.** La primera vez que abres una carpeta, freevibe elige el mejor modelo gratis que esté listo, lo usa para todo el trabajo y te dice cuál en la bienvenida. `/modelo` lo cambia, y el que elijas se queda como modelo de ese proyecto.
- **Un `/modelo` nuevo.** Una sola pantalla, una línea clara por modelo: el actual, los recientes, *Gratis y listos* y *En tu ordenador*, y luego *Más modelos…* (todos, con precios en vivo), *Conectar otro proveedor…* y *Avanzado…*. Cada modelo dice «gratis», «de pago» o «local», una sola vez.
- **Tus modelos locales, y por qué no se puede usar uno.** `/modelo` lista todos tus modelos de Ollama con su nombre completo, y los que no saben usar herramientas o no caben en la memoria dicen por qué. LM Studio, llama-server o cualquier servidor local compatible con OpenAI salen en la misma lista.
- **Pregunta antes de cambiar de modelo.** Si el modelo sigue ocupado o fallando después de sus reintentos, una tarjeta te deja reintentar, elegir otro modelo o usar uno de tu ordenador. Nunca cambia solo. Con `-p` nombra el modelo, explica cómo cambiarlo y sale con 1.
- **Tres modos básicos.** `/modo` enseña *Preguntar*, *Editar sin preguntar* y *Solo planear*, y Mayús+Tab pasa solo por esos tres. *Auto*, *Permisos completos* y el nuevo *Aceptar todo* están en *Más modos…*; los dos últimos te piden confirmación antes.
- **Nuevo modo *Aceptar todo*.** Solo en tu ordenador y solo para esta sesión, la IA ejecuta sin preguntar cualquier comando que no sea rojo (instalaciones, red, `git commit`, scripts). Sigue preguntando por los rojos, como `rm -rf`, `git push` o `sudo`, y los modelos de pago siguen pidiendo permiso. Se activa con `/modo aceptar-todo` o `freevibe --accept-all`, siempre tras una tarjeta de aviso en rojo. Es un freno, no una barrera: para aislar de verdad a la IA, usa el sandbox.
- **Doce comandos básicos y una pantalla más tranquila.** La paleta `/` y `/ayuda` enseñan doce; los demás siguen funcionando si los escribes y están en `/ayuda todo`. `/ajustes` abre con cinco ajustes básicos, y la barra de estado siempre dice `modo · modelo · /ayuda`.
- **Equipo de modelos, si lo quieres.** Los roles, las rutas automáticas y pasar al siguiente modelo cuando uno se agota siguen ahí: activa **Equipo de modelos** en `/ajustes` → Avanzado. Si ya tenías un equipo a medida, se queda activado al actualizar y freevibe te lo dice una vez.
- **La app web va a la par**, con el mismo modelo único por defecto, el mismo ajuste Equipo de modelos y la misma lista de modelos locales.

<p align="center"><a href="https://github.com/htsecurity/freevibe/releases">Notas de cada versión</a></p>

<details>
<summary>Novedades de la v0.5</summary>

- **La misma tarea, varios modelos.** `freevibe arena "tarea"` da una tarea a hasta 6 modelos a la vez. Cada uno trabaja en su propia copia de tu carpeta, en `~/freevibe-arena`, así que tu proyecto no cambia. Sin `--models` elige hasta 3 de proveedores distintos, los gratis primero, y al menos 2 si pueden competir 2 gratis.
- **El coste de cada modelo, en directo.** Un panel muestra lo que gasta cada uno, sus tokens y lo que está haciendo. Los modelos de pago preguntan antes de empezar y `--max-cost` (1 $ por defecto) limita toda la carrera.
- **Resultados lado a lado.** La clasificación pone primero a los que terminan, luego a los que pasan tu comando `--check` y luego al más barato y al más rápido. `freevibe arena open <carrera> [carril]` te enseña en el navegador lo que ha hecho cada uno, en solo lectura y aislado.
- **Un juez IA.** `freevibe arena judge <carrera> [modelo]`, o `--judge auto` en una carrera, lee el código de cada resultado sin saber de qué modelo es, elige el mejor, explica por qué y dice en qué falla cada uno de los demás. Tiene su propio límite de gasto: `--max-cost` (0,25 $ por defecto; `--judge-max-cost` en una carrera).
- **Tu voto y tu historial.** `freevibe arena vote <carrera> <carril>` elige el ganador, y `freevibe arena history` muestra las carreras anteriores y tu clasificación por modelo. La elección del juez se guarda aparte de tus votos.
- **Página Arena en la app web**, con la misma carrera en directo, los resultados, la vista previa de cada web, el juez y el historial.

</details>

<details>
<summary>Novedades de la v0.4</summary>

- **Se instala con una línea.** Un [instalador](#instalar) nuevo para macOS y Linux que no necesita Node.js. Si tu Node.js es demasiado antiguo, freevibe te lo dice con palabras claras y te enseña la línea que pegar.
- **Empieza con la tarea.** `freevibe "añade un formulario de contacto"` abre la app y se pone con ello. En un script, `freevibe -p "tarea" --trust` funciona también en una carpeta que freevibe no ha abierto nunca.
- **Temas y un modo de texto simple de verdad.** `/tema` cambia entre oscuro, claro, alto contraste y sin colores. `freevibe --plain` está pensado para lectores de pantalla: no se redibuja nada y los menús son listas numeradas. Mira la [guía de accesibilidad](https://github.com/htsecurity/freevibe/blob/main/docs/accesibilidad.md).
- **Tus propios comandos y reglas.** Un archivo Markdown en `~/.freevibe/commands/` se convierte en un comando tuyo, y `~/.freevibe/AGENTS.md` guarda tus reglas para todos los proyectos. Mira [Haz freevibe a tu medida](https://github.com/htsecurity/freevibe/blob/main/docs/personalizacion.md).
- **`/ajustes` enseña lo que hay puesto.** Cada preferencia aparece con su valor actual.
- **Menús que caben en terminales pequeñas.** Un menú más alto que tu ventana se desplaza y te dice cuántas filas quedan ocultas.
- **Ayudantes también con `-p`.** Con Equipo de modelos y con `/advisor` y `/subtareas` activados, una ejecución con `-p` puede usarlos (no con `--max-requests`, para que ese tope cuente todas las peticiones). Una sesión que solo ha usado modelos gratis marca 0,00 $ en `/estadisticas`.
- **Un idioma por pantalla.** En español ves los comandos en español y en inglés los ves en inglés. Los nombres antiguos siguen funcionando. `freevibe help <comando>` explica cada opción con ejemplos.
- **Una app web más accesible.** Los lectores de pantalla oyen «Trabajando» y «Terminado» una sola vez en lugar de un contador, los campos y botones tienen un borde que se ve, y los Ajustes caben en un móvil de 320 px.
- **Aviso cuando hay una versión nueva.** freevibe te lo dice y te enseña el comando para actualizar. Para saberlo pregunta a `registry.npmjs.org` cuál es la última versión, como mucho una vez al día, y no envía nada sobre ti. Se desactiva con `FREEVIBE_NO_UPDATE_CHECK=1`.

</details>

<details>
<summary>Novedades de la v0.3</summary>

<table>
<tr>
<td valign="top" width="50%"><b>El agente en tu navegador</b><br><code>freevibe web</code> abre una app local: tus proyectos, las mismas tarjetas de permiso y el modo, el esfuerzo, el modelo y dónde trabaja, siempre a la vista. También cabe en la pantalla del móvil.</td>
<td valign="top" width="50%"><b>Revisa el sandbox antes de aplicarlo</b><br>Ves qué cambió en la copia aislada, archivo por archivo, antes de que pase a tu proyecto. Los archivos que un hook de git o una configuración pueden ejecutar salen señalados y sin seleccionar.</td>
</tr>
<tr>
<td valign="top"><b>Escribe solo <code>freevibe</code></b><br>Instálalo con <code>npm install -g freevibe</code>. Si después tu terminal dice <i>command not found</i>, <code>npx freevibe doctor</code> te da la línea exacta que pegar.</td>
<td valign="top"><b>Tus claves, solo tuyas</b><br>La app web solo escucha en este ordenador (127.0.0.1 y ::1) y guarda tus claves en tu ordenador. Una clave partida por caracteres invisibles o pegada a otra se oculta entera en la salida de los comandos.</td>
</tr>
</table>

</details>

<details>
<summary>Novedades de la v0.2</summary>

<table>
<tr>
<td valign="top" width="50%"><b>Un agente de código de verdad</b><br>Lee tu proyecto, edita archivos y ejecuta comandos, cada uno con su tarjeta de permiso. Modos de permiso, de <i>solo planificar</i> a <i>permisos completos</i>.</td>
<td valign="top" width="50%"><b>Todos los modelos, con el precio de hoy</b><br><code>/modelo</code> enseña primero tu modelo, los gratis que ya funcionan y los de tu ordenador; en <i>Más modelos…</i> están todos, con precios en vivo. <code>/plan-uso</code> elige uno por rol dentro de tu presupuesto y activa Equipo de modelos.</td>
</tr>
<tr>
<td valign="top"><b>Modelos premium por menos</b><br>Caché de prompts, una ventana de contexto según el coste y una pausa cada 5 $ si no pones <code>/presupuesto</code>.</td>
<td valign="top"><b>Seguro desde el principio</b><br><code>web_fetch</code> pide permiso por web, git pide permiso incluso en modo completo y <code>/sandbox</code> ejecuta el agente en una VM lejos de tus archivos.</td>
</tr>
</table>

<p align="center"><a href="https://github.com/htsecurity/freevibe/releases/tag/v0.2.0">Notas completas de la versión</a></p>

</details>

## Por qué freevibe

<table>
<tr>
<td valign="top" width="50%"><img src="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/icons/free.svg" width="48" height="48" alt=""><br><b>Gratis desde el primer minuto</b><br>Los modelos gratis de Kilo responden sin cuenta y sin clave.</td>
<td valign="top" width="50%"><img src="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/icons/fallback.svg" width="48" height="48" alt=""><br><b>Un modelo, y tú decides</b><br>Un solo modelo hace todo. Si se agota, freevibe te lo dice y eliges: esperar, otro modelo o uno de tu ordenador.</td>
</tr>
<tr>
<td valign="top"><img src="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/icons/asks.svg" width="48" height="48" alt=""><br><b>Pregunta antes de actuar</b><br>Editar archivos y ejecutar comandos espera tu permiso, salvo que elijas un modo más rápido.</td>
<td valign="top"><img src="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/icons/cap.svg" width="48" height="48" alt=""><br><b>Gasto con tope</b><br><code>/presupuesto 20</code> para antes de llegar a 20 $. Los modelos gratis no cuentan.</td>
</tr>
<tr>
<td valign="top"><img src="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/icons/private.svg" width="48" height="48" alt=""><br><b>Privado cuando lo necesitas</b><br>Las peticiones a la IA se quedan en tu ordenador con Ollama.</td>
<td valign="top"><img src="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/icons/editor.svg" width="48" height="48" alt=""><br><b>También en tu editor</b><br>Una dirección local para VS Code, Cline, Continue, Aider, OpenCode y más.</td>
</tr>
</table>

### Por tu cuenta o con freevibe

| | Por tu cuenta | Con freevibe |
| --- | --- | --- |
| Cuentas | Una web y una app por proveedor | Un programa: `/conectar` te da el enlace a cada página de claves y comprueba la clave |
| Se agota un límite gratis | Cambias a mano | Te avisa y eliges otro modelo; con Equipo de modelos responde el siguiente |
| Qué IA respondió | Depende de la app | Lo ves en cada respuesta |
| Gasto | Un panel por proveedor | Tope con `/presupuesto` y `/estadisticas` por modelo |
| Código privado | Cosa tuya | `/local` con Ollama |
| Tu editor | Configuras cada herramienta | `freevibe configure` |


## Mira el tutorial

<a href="https://youtu.be/Yo1Mlb0lBrk">
  <img src="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/video/arena-card-es.webp" width="100%" alt="Miniatura de YouTube del anuncio de freevibe arena (1:19): cuatro IAs, una tarea, ¿cuál gana? Abre el vídeo en YouTube.">
</a>

<sub>El anuncio de freevibe arena, 1:19, con sonido: cuatro modelos de IA reciben la misma tarea, ves en directo lo que cuesta cada uno y un juez de IA lee el código y elige el mejor. MP4 en calidad completa en la <a href="https://github.com/htsecurity/freevibe/releases/tag/v0.5.0">página&nbsp;de&nbsp;la&nbsp;versión&nbsp;v0.5.0</a> · <a href="https://youtu.be/vQvg_Nw3i9c">versión&nbsp;en&nbsp;inglés</a> · <a href="https://youtu.be/jHlmtw5v3hw">promo&nbsp;de&nbsp;la&nbsp;v0.3</a></sub>

https://github.com/user-attachments/assets/a9ae7003-71a5-4bbe-80d9-4bb693de321d

<sub>Este fragmento dura 1:00, con sonido.</sub>

<a href="https://youtu.be/wOt-kT0huo8">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/video/youtube-card-dark-es.png">
    <img src="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/video/youtube-card-light-es.png" width="100%" alt="Miniatura de YouTube del tutorial completo de freevibe (3:58, 7 capítulos, voz en español). Abre el vídeo en YouTube.">
  </picture>
</a>

<sub>Capítulos: <a href="https://youtu.be/wOt-kT0huo8?t=15">0:15&nbsp;Instalar</a> · <a href="https://youtu.be/wOt-kT0huo8?t=43">0:43&nbsp;Tu&nbsp;primera&nbsp;app</a> · <a href="https://youtu.be/wOt-kT0huo8?t=102">1:42&nbsp;Elige&nbsp;tu&nbsp;IA</a> · <a href="https://youtu.be/wOt-kT0huo8?t=141">2:21&nbsp;Trabaja&nbsp;seguro</a> · <a href="https://youtu.be/wOt-kT0huo8?t=167">2:47&nbsp;Coste</a> · <a href="https://youtu.be/wOt-kT0huo8?t=182">3:02&nbsp;En&nbsp;el&nbsp;navegador</a> · <a href="https://youtu.be/wOt-kT0huo8?t=208">3:28&nbsp;En&nbsp;tu&nbsp;editor</a> · <a href="https://youtu.be/KeApv_OvuEQ">Versión&nbsp;en&nbsp;inglés</a> · MP4 en la <a href="https://github.com/htsecurity/freevibe/releases/tag/v0.2.0">página&nbsp;de&nbsp;la&nbsp;versión&nbsp;v0.2.0</a></sub>

<sub>Ejemplo real: <a href="https://youtu.be/6awlkdtrnnU">instalar AbueloOS pidiéndoselo a freevibe</a>, hecho con freevibe 0.3.0 · <a href="https://youtube.com/shorts/R6EomOn8PAM">Short</a> · <a href="https://github.com/htsecurity/movil-abuelos#instalar-abueloos-gratis-pidi%C3%A9ndoselo-a-una-ia">guía paso a paso</a></sub>

## Empieza

Primero [instala freevibe](#instalar). Es una línea.

¿Nunca has usado la terminal? El [tutorial de 4 minutos](#mira-el-tutorial) enseña cada paso, de la instalación a tu primera app.

1. Abre una terminal en la carpeta de tu proyecto y ejecuta:
   ```bash
   freevibe
   ```
2. La primera vez, elige tu idioma y deja que freevibe trabaje en esta carpeta.
3. Escribe lo que quieres con tus palabras, por ejemplo `añade un formulario de contacto`. También puedes darle la tarea al abrirlo: `freevibe "añade un formulario de contacto"`.
4. Para tener más IA gratis, escribe `/conectar`: freevibe te da el enlace a la página de la clave, comprueba la que pegues y la guarda.

Los modelos gratis pueden responder en unos segundos o tardar uno o dos minutos cuando están ocupados (en mis pruebas una respuesta tardó 112 segundos). Pulsa Esc para parar, o escribe `/modelo` para elegir otro.

> [!WARNING]
> Los modelos gratis de Kilo pueden guardar y usar lo que envías. Para código privado, mira [Privacidad y sandbox](#privacidad-y-sandbox).

### Si algo falla

`npx freevibe` ejecuta freevibe sin instalarlo, así que después `freevibe` a secas todavía no es un comando. [Instálalo](#instalar) una vez y ya lo será.

- ¿Dice `command not found: npx` (o `npm`)? Tu ordenador no tiene Node.js. Usa el instalador de una línea, que trae el suyo.
- ¿Dice <i>freevibe necesita Node.js 22 o superior</i>? Pega la línea del instalador que te enseña. freevibe tendrá su propia copia y tu Node.js se queda como está.
- ¿`command not found` al escribir `freevibe` justo después de instalarlo? Abre una ventana nueva de la terminal. Si sigue fallando, ejecuta `~/.freevibe/bin/freevibe doctor` (si usaste el instalador) o `npx freevibe doctor` (si usaste npm): te da la línea exacta que pegar en tu terminal.
- ¿`permission denied` al escribir `freevibe`, o lo instalaste antes con `npm install -g github:…`? Ejecuta `npm install -g freevibe` otra vez.
- ¿`EACCES` (permiso denegado) al instalar con npm? No uses `sudo`. Usa el instalador de una línea, que instala en tu carpeta personal, o sigue la guía de npm para [instalar los paquetes globales en tu carpeta personal](https://docs.npmjs.com/resolving-eacces-permissions-errors-when-installing-packages-globally).

<details>
<summary>Que las peticiones a la IA no salgan de tu ordenador (Ollama)</summary>

Instala [Ollama](https://ollama.com) y abre `/modelo`: en **En tu ordenador** salen todos tus modelos, y los que freevibe no puede usar dicen por qué (por ejemplo, «no sabe usar herramientas» o «no cabe en la memoria»). `/local` va directo a esa lista. Elige uno y luego `/privacidad` → **Usar solo Ollama**. La búsqueda web y las páginas web siguen usando internet.

LM Studio, llama-server o cualquier servidor local compatible con OpenAI se conecta con `/conectar` → Ver todos… → API personalizada → Servidor local, y sus modelos salen en la misma lista.

</details>

## App web

El mismo agente en tu navegador: tus proyectos, las tarjetas de aprobación y Modo, Esfuerzo, Modelo y dónde trabaja, siempre a la vista. Solo escucha en este ordenador (127.0.0.1 y ::1) y tus claves se quedan en tu ordenador.

```bash
npx freevibe web
```

**Una IA programa. Otra revisa mientras trabajas.**

Abre `node bin/freevibe.cjs web` desde esta copia del repositorio y elige **Guardián**. Prueba el ejemplo, compara dos cambios a ciegas o vigila la carpeta de tu agente. Las comprobaciones locales funcionan sin claves. Verás cómo perder un signo igual cambia el envío de un pedido de 50 €.

Con **Conectar dos agentes**, puedes seguir en Codex mientras Claude Code revisa lo que guardas, o al revés. Tú autorizas 1, 3 o 5 intentos durante 30 minutos. En **Equipo** ves los proyectos activos y sus avisos. Puedes elegir la copia de Git donde escribe tu agente, dejar notas por línea o comparar dos propuestas. La revisión automática comparte rutas y líneas editadas. La comparación real comparte un archivo elegido con ambas herramientas tras otra confirmación. Las cuentas de las herramientas pueden generar cargos. Consulta `docs/guardian.md` en el repositorio para ver la guía y los límites.

**Mis cuentas.** Usa tu sesión de ChatGPT en Codex o la de Claude en Claude Code. Puedes chatear, crear un HTML y pedirle al otro agente que revise la respuesta. Desde un proyecto puedes incluir un archivo y descargar un parche revisado por Guardián. Este chat directo usa la cuota de tu plan. Bloquea las cuentas de API y no deriva la petición a OpenRouter.

**Consumo.** Compara los límites de sesión y semana de Codex y Claude, mira cuánto falta para el reinicio y consulta los tokens y el coste estimado de las respuestas registradas en Freevibe. Un guion indica que falta el dato. Prueba **Ver ejemplo** sin conectar una cuenta. Consulta la guía en `docs/cuentas.md`.

**Crea una app gratis.** En esta versión, abre **Crear app**, elige una ruleta, una cuenta compartida o un temporizador y pruébala mientras la editas. Descarga el archivo HTML para usarlo sin conexión. Puedes volver a personalizarlo en **Abrir mi HTML**. Las plantillas son locales y no necesitas una clave de IA.


<p align="center"><a href="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.3/web-app.png"><img src="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.3/web-app.png" width="100%" alt="La app web de freevibe: un proyecto abierto, con su modo, modelo, esfuerzo y dónde trabaja encima de la caja de la tarea"></a></p>

## Así se ve

<table>
<tr><th width="50%">Al empezar</th><th width="50%">Elige el modelo en una sola pantalla</th></tr>
<tr><td width="50%"><a href="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/term/welcome-es.svg"><img width="100%" src="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/term/welcome-es.svg" alt="La tarjeta de bienvenida con la capibara pixelada, la carpeta, el modelo gratis y el modo"></a></td><td width="50%"><a href="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/term/models-es.svg"><img width="100%" src="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/term/models-es.svg" alt="El selector /modelo: el modelo actual, los modelos gratis y listos, Más modelos… y Conectar otro proveedor…"></a></td></tr>
<tr><th>¿Está aislada la sesión? <code>/seguridad</code></th><th>La app web</th></tr>
<tr><td><a href="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/term/security-es.svg"><img width="100%" src="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/term/security-es.svg" alt="La tarjeta /seguridad: modo host, qué puede salir del ordenador y cómo usar el sandbox"></a></td><td><a href="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.3/web-app.png"><img width="100%" src="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.3/web-app.png" alt="La app web de freevibe con un proyecto abierto"></a></td></tr>
</table>

## Modelos gratis y qué pasa cuando uno se agota

freevibe empieza con el mejor modelo gratis que esté listo y lo usa para todo: la bienvenida te dice cuál y lo cambias con `/modelo`. Si llega a su límite o falla, freevibe reintenta y, si sigue sin contestar, te lo dice en una tarjeta: reintentar, elegir otro modelo o usar uno de tu ordenador. Nunca cambia de modelo sin preguntarte. El que elijas se queda como modelo de este proyecto.

Si prefieres que cambie solo, activa **Equipo de modelos** en `/ajustes` → Avanzado (o `/ajustes equipo on`). Entonces cada rol puede usar otro modelo y, cuando uno descansa tras su límite, responde el siguiente de la fila; freevibe pregunta antes de pasar a un modelo de pago.

<p align="center"><picture><source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/diagram/fallback-dark.png"><img src="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/diagram/fallback-light.png" width="640" alt="Con Equipo de modelos, una escalera de modelos gratis: el primero descansa tras un límite, así que responde el siguiente y la respuesta dice qué proveedor fue"></picture></p>

10 fuentes gratis, comprobadas en las páginas oficiales de cada proveedor (verificado el 2026-12-04):

| Proveedor | Clave | Tarjeta | Entrena con lo que envías (plan gratis) |
| --- | --- | --- | --- |
| **Gemini** | [clave gratis](https://aistudio.google.com/apikey) | no | sí |
| **NVIDIA** | [clave gratis](https://build.nvidia.com) | no | sí |
| **Groq** | [clave gratis](https://console.groq.com/keys) | no | sin confirmar |
| **Kilo** | no hace falta | no | sí |
| **OpenRouter** | [clave gratis](https://openrouter.ai/settings/keys) | no | puedes evitarlo |
| **Cloudflare** | [clave gratis](https://dash.cloudflare.com/profile/api-tokens) | no | no |
| **Z.ai** | [clave gratis](https://z.ai/manage-apikey/apikey-list) | sin confirmar | sin confirmar |
| **Cohere** | [clave gratis](https://dashboard.cohere.com/api-keys) | no | sin confirmar |
| **Requesty** | [clave gratis](https://app.requesty.ai) | sin confirmar | sí |
| **Ollama** | en tu ordenador | no | no |

Con una clave de [OpenRouter](https://openrouter.ai), la misma clave llega también a modelos de pago como Claude, GPT y Gemini, con precios en vivo. Cualquier otro servidor compatible con OpenAI se conecta con `/conectar` → API personalizada.

## En tu editor

<p align="center"><picture><source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/diagram/gateway-dark.png"><img src="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/diagram/gateway-light.png" width="640" alt="Editores y agentes de código se conectan a una dirección local, 127.0.0.1:4141, que envía cada petición a proveedores de IA gratis o a tu Ollama"></picture></p>

freevibe también puede funcionar en segundo plano como gateway local: una dirección en tu ordenador para cualquier app que hable la API de OpenAI, con las mismas IA gratis y el mismo cambio automático cuando se agota un límite.

```bash
freevibe start
freevibe configure
```

`freevibe configure` configura 15 herramientas: OpenCode, GitHub Copilot CLI, Pi coding agent, Qwen Code, Crush, Aider, goose, Hermes Agent, Mistral Vibe CLI, OpenAI Codex CLI, VS Code + GitHub Copilot Free, Zed, Kilo Code, Cline y Continue. `freevibe web` abre la app web en tu navegador.

<details>
<summary>Ajustes para cualquier otra app</summary>

| Ajuste | Valor |
| --- | --- |
| URL base | `http://127.0.0.1:4141/v1` |
| Clave API | tu clave local: `freevibe token` |
| Modelo | `freevibe/coder`, `freevibe/fast`, `freevibe/reasoning` o `freevibe/local` |

| Modelo | Para | Prueba, en orden |
| --- | --- | --- |
| `freevibe/coder` | Primero los mejores modelos gratis para programar y, si uno se agota, el siguiente proveedor gratis. Úsalo en agentes y en el chat. | Gemini, NVIDIA, Groq, OpenRouter, Kilo y más |
| `freevibe/fast` | Respuestas rápidas y autocompletado: modelos gratis pequeños y veloces. | Groq, Gemini, Cloudflare, NVIDIA, OpenRouter y más |
| `freevibe/reasoning` | Problemas difíciles, planificar y depurar: modelos grandes que piensan antes de responder. Más lentos. | NVIDIA, Gemini, Groq, OpenRouter, Kilo y más |
| `freevibe/local` | Solo tu ordenador (Ollama). Las llamadas al modelo no salen de él y no tienen límites. | Ollama |

</details>

<details>
<summary>Cómo decide</summary>

1. Convierte el nombre del modelo en una cadena de candidatos y se salta los proveedores sin clave o que hayas desactivado.
2. Se salta los candidatos que descansan tras un fallo reciente.
3. Ante un límite de peticiones, una cuota agotada, una clave caducada, un tiempo de espera o una conexión cortada, aparta ese modelo (o el proveedor entero, si el límite es compartido) y prueba el siguiente.
4. Solo cambia antes de que el primer byte llegue a tu herramienta, así que una respuesta nunca mezcla dos modelos. Cada respuesta dice quién contestó en las cabeceras `x-freevibe-provider` y `x-freevibe-model`.
5. Si todos los candidatos están en su límite, tu herramienta recibe un 429 normal con `Retry-After`.

</details>

## Privacidad y sandbox

<p align="center"><picture><source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/diagram/privacy-dark-es.png"><img src="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/diagram/privacy-light-es.png" width="640" alt="Qué se queda en tu ordenador, qué se ejecuta en la VM del sandbox y qué IA en la nube pueden entrenar con lo que envías"></picture></p>

<sub>Puntos: lleno = entrena con lo que envías, medio = puedes evitarlo, aro = no entrena, ? = sin confirmar.</sub>

- `.env`, las claves y `.git` están protegidos de las herramientas de archivo. **Un comando que apruebas se ejecuta con tu cuenta y no está aislado**: para eso está el sandbox.
- Las claves viven en `~/.freevibe/keys.env` (0600). El gateway solo escucha en este ordenador (`127.0.0.1` y `::1`).
- `/privacidad` te enseña qué hace cada proveedor con tus datos y cómo evitarlo.
- Tras el primer uso interactivo con éxito, Freevibe pregunta una sola vez si quieres dejar una estrella en GitHub. La web y la terminal comparten la marca local de `~/.freevibe/star-prompt.json`. No se envía telemetría. Puedes desactivarlo con `FREEVIBE_NO_STAR_PROMPT=1`. La ayuda, CI, las tuberías y `-p` no muestran el aviso.

```bash
freevibe -p "Arregla el error de compilación y comprueba el resultado" --sandbox
```

> [!TIP]
> `/sandbox diff` te enseña qué cambió en la copia. `/sandbox apply` lo pasa a tu proyecto.

## Controla lo que gastas

<p align="center"><a href="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/cost-es.svg"><img src="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/cost-es.svg" width="100%" alt="La tarjeta del plan de uso con un modelo por rol y su coste previsto, encima de la barra de presupuesto y el desglose por modelo de /estadisticas"></a></p>

`/plan-uso toda la tarde, los mejores resultados, menos de 20$` elige un modelo por rol y, al aplicarlo, pone el tope y activa Equipo de modelos. `/presupuesto 20` es un tope duro. `/estadisticas` enseña coste, tokens y velocidad por modelo.

## Comandos

<details><summary>Dentro de la app (valen los nombres en español y en inglés)</summary>

| Español | Inglés | Qué hace |
| --- | --- | --- |
| `/conectar` | `/connect` | Conectar un proveedor de IA: gratis, de pago o tu servidor |
| `/modelo` | `/model` | Elige qué IA responde: gratis, de pago o en tu ordenador |
| `/plan-uso` | `/plan` | Plan IA a medida según tu estilo y presupuesto (ej. /plan-uso toda la tarde < 20$) |
| `/roles` | `/roles` | Asignar modelos por rol (arquitecto, programador, asesor, subtareas) |
| `/presupuesto` | `/maxcost` | Límite de gasto en dólares: la IA de pago para al alcanzarlo |
| `/estadisticas` | `/stats` | Lo que ha usado esta sesión: coste, tokens, velocidad y ahorro |
| `/uso` | `/usage` | Consumo, límites y reinicios por proveedor |
| `/modo` | `/mode` | Modo de permisos: Preguntar, Editar sin preguntar o Solo planear (Mayús+Tab); el resto en Más modos… |
| `/continuar` | `/continue` | Continuar la última sesión de este proyecto |
| `/deshacer` | `/undo` | Restaurar archivos editados en el último turno |
| `/seguridad` | `/security` | ¿Está aislada la sesión? Qué puede salir del ordenador |
| `/privacidad` | `/privacy` | Qué hace cada proveedor con tus datos y cómo evitarlo |
| `/local` | `/local` | Usar un modelo privado de Ollama en tu equipo |
| `/sandbox` | `/sandbox` | Ejecuta la IA en una caja segura: trabaja en una copia, lejos de tus archivos |
| `/tema` | `/theme` | Colores: oscuro, claro, alto contraste o ninguno |
| `/ajustes` | `/settings` | Modelo, modo, idioma, colores, tope de gasto y Avanzado |
| `/ayuda` | `/help` | Mostrar comandos (/ayuda <cmd> para detalle) |

Escribe `/` para ver los básicos y `/ayuda todo` para la lista completa. Pulsa Enter para dejar un mensaje en cola mientras la IA responde, y Esc para interrumpir.

</details>

<details><summary>Desde tu terminal</summary>

| Comando | Qué hace |
| --- | --- |
| `freevibe app` | Abre la app de terminal |
| `freevibe setup` | Configura paso a paso los proveedores de IA gratis |
| `freevibe connect` | Conecta cualquier API de IA (Anthropic, OpenAI, Gemini, Groq, custom...) |
| `freevibe web` | Abre el panel web en el navegador |
| `freevibe guardian` | Avisa de cambios inesperados en la carpeta actual mientras trabajas |
| `freevibe guardian --diff` | Revisa un parche por la entrada estándar sin ejecutar su código |
| `freevibe reto FV-001` | Lee el reto de Arena sin iniciar modelos |
| `freevibe arena` | Pon a varios modelos de IA con la misma tarea y compara coste y resultados en directo |
| `freevibe start` | Arranca el gateway en segundo plano |
| `freevibe stop` | Para el gateway en segundo plano |
| `freevibe status` | Muestra qué proveedores gratis están listos y el uso de hoy |
| `freevibe serve` | Arranca el gateway local en esta terminal (Ctrl+C lo para) |
| `freevibe configure` | Escribe la configuración de un IDE o agente de código |
| `freevibe ide` | Prepara VS Code o VSCodium con IA gratis |
| `freevibe keys` | Lista, añade o quita claves de proveedores |
| `freevibe test` | Comprueba que cada clave guardada funciona |
| `freevibe models` | Lista los modelos gratis que puedes usar ahora |
| `freevibe tools` | Explora el catálogo de herramientas gratis |
| `freevibe doctor` | Comprueba que tu ordenador está listo para vibecodear |
| `freevibe token` | Muestra la URL base y la API key para cualquier herramienta compatible con OpenAI |
| `freevibe update` | Descarga el catálogo de planes gratis más reciente (la lista de modelos gratis, no la aplicación) |

`freevibe` a secas abre la app, y `freevibe "tarea"` la abre y empieza con esa tarea. `-c` continúa la última sesión y `-p "tarea"` ejecuta una tarea sin la interfaz. La primera vez que uses `-p` en una carpeta, añade `--trust`: es lo mismo que responder que sí a la pregunta de confianza en la app. `freevibe help <comando>` explica cada opción y da ejemplos. Todos los comandos hablan español e inglés (`--lang es|en`). En `freevibe web`, `--lang` abre además el panel en ese idioma, solo esa vez; el idioma guardado en el panel (Ajustes, General, Idioma) no cambia.

`freevibe arena "tarea"` da la misma tarea a varios modelos a la vez (hasta 6 con `--models`). Sin `--models`, la arena elige hasta 3 modelos de proveedores distintos, primero los gratis, y al menos 2 si pueden competir 2 gratis (dos gratis del mismo proveedor si solo hay uno listo, por ejemplo los modelos gratis de Kilo sin claves; nunca añade uno de pago para llegar a 2 ni elige un modelo local). Si solo puede competir un modelo, compite ese y te dice cómo añadir más (`freevibe setup` o `--models`). Cada uno trabaja en su propia copia de la carpeta, en `~/freevibe-arena`, así que tu proyecto no cambia. En una terminal, una carpeta que freevibe no ha abierto nunca recibe antes una pregunta: ¿confiar en ella y empezar? (No por defecto). La arena solo la lee. En una tubería, en CI o con `--json` no hay pregunta: añade `--trust`. Un panel en directo muestra el coste, los tokens y lo que hace cada modelo, y al final los ordena: primero los que terminan, luego los que pasan el comando `--check`, luego el más barato y el más rápido. Los modelos de pago preguntan antes de empezar, y `--max-cost` (1 $ por defecto) limita toda la carrera; una petición que ya está en curso termina. `freevibe arena vote` elige un ganador para tu clasificación (`freevibe arena history`). `freevibe arena judge <carrera> [modelo]` pregunta a un modelo de IA qué resultado es mejor, por qué y en qué falla cada uno de los demás (`--judge auto` lo hace al final de una carrera): lee el código sin saber de qué modelo es; no ve la página en el navegador; un juez de pago pregunta antes, `--max-cost` (0,25 $ por defecto; `--judge-max-cost` en una carrera) lo limita, y su elección se muestra aparte de tus votos. La app web tiene la misma carrera en su página Arena.

</details>

## Preguntas frecuentes

<details><summary>¿De verdad es gratis?</summary>

Los modelos gratis de Kilo responden sin cuenta y sin clave. Gemini, NVIDIA, Groq, OpenRouter, Cloudflare, Cohere, Z.ai y Requesty dan claves gratis, casi todas sin tarjeta (mira la tabla de arriba). `/uso` enseña el límite de cada proveedor y cuándo se reinicia. Los modelos de pago solo se usan si tú los eliges, y `/presupuesto` pone tope al gasto.

</details>

<details><summary>¿Qué pasa con mi código?</summary>

Va a la IA que responde. Algunos planes gratis guardan y usan lo que envías (Gemini, NVIDIA, Kilo y Requesty lo dicen); Cloudflare dice que no; OpenRouter te deja evitarlo. `/privacidad` enseña cada caso. `.env`, las claves y `.git` están protegidos de las herramientas de archivo, pero un comando que apruebas no está aislado: usa el sandbox. Para que las peticiones a la IA no salgan de tu ordenador, usa `/local` con Ollama.

</details>

<details><summary>¿Funciona en Windows y Linux?</summary>

macOS, Linux y Windows: sí. La CI ejecuta todos los tests en los tres con Node 22 y 24 en cada cambio, y la rama main actual los pasa. Windows es lo más reciente, así que si algo falla ahí, abre un issue. El instalador de una línea es para macOS y Linux; en Windows se instala con npm. El sandbox necesita un Mac con Apple silicon y Colima.

</details>

<details><summary>¿Lo pueden usar Claude Code o Cursor?</summary>

Claude Code, Grok Build (antes Cursor), Devin Desktop (antes Windsurf), Kiro y Antigravity no dejan apuntar su agente integrado a una dirección propia compatible con OpenAI. En los que se basan en VS Code puedes instalar igualmente una extensión de IA gratis con `freevibe ide`.

</details>

<details><summary>¿Puedo usar mi propia API?</summary>

Escribe `/conectar` y elige una API personalizada: escribe cualquier dirección compatible con OpenAI o Anthropic.

</details>

<details><summary>¿freevibe es de Kilo, OpenRouter o Google?</summary>

No. freevibe es independiente. Usa la API oficial de cada proveedor con una clave por proveedor, y nunca rota cuentas ni reutiliza los inicios de sesión de otras apps.

</details>

<details><summary>¿Cómo lo paro o lo quito?</summary>

`freevibe stop` para el gateway de fondo. `npm uninstall -g freevibe` quita una instalación hecha con npm. Si usaste el instalador de una línea, borra `~/.freevibe/bin`, `~/.freevibe/pkg` y `~/.freevibe/runtime`, y la línea `# freevibe` y la que tiene debajo en el archivo de inicio de tu shell (por ejemplo `~/.zshrc`). Tus ajustes y claves están en `~/.freevibe`.

</details>

## Más

[Catálogo](https://github.com/htsecurity/freevibe/blob/main/docs/catalogo.md) | [Buenas prácticas](https://github.com/htsecurity/freevibe/blob/main/docs/buenas-practicas.md) | [Guía para principiantes](https://github.com/htsecurity/freevibe/blob/main/docs/guia-principiantes.md) | [Accesibilidad](https://github.com/htsecurity/freevibe/blob/main/docs/accesibilidad.md) | [Haz freevibe a tu medida](https://github.com/htsecurity/freevibe/blob/main/docs/personalizacion.md) | [Ejecutar y desarrollar](https://github.com/htsecurity/freevibe/blob/main/RUN.md) | [Contribuir](https://github.com/htsecurity/freevibe/blob/main/CONTRIBUTING.md) | [Seguridad](https://github.com/htsecurity/freevibe/blob/main/SECURITY.md)

## Apoya el proyecto

freevibe es gratis y lo hago yo solo. Si te ha ahorrado una suscripción, [dale una estrella](https://github.com/htsecurity/freevibe) para que lo encuentre más gente. Los fallos y las ideas van a [Discusiones](https://github.com/htsecurity/freevibe/discussions).

MIT © htsecurity