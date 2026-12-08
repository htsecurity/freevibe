<p align="right"><a href="README.md">English</a> | <b>Español</b></p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/media/v0.2/hero-dark.png">
    <img src="docs/media/v0.2/hero-light.png" width="100%" alt="El logotipo de freevibe junto a su mascota, una capibara con traje morado que mira su reloj de oro">
  </picture>
</p>

<h3 align="center">Un agente de código para tu terminal, como Claude Code, con IA gratis — sin cuenta, sin clave, sin tarjeta.</h3>

<p align="center">
  <a href="LICENSE"><img alt="Licencia MIT" src="https://img.shields.io/github/license/htsecurity/freevibe?style=flat-square&labelColor=3f0043&color=7a2fd1"></a>
  <a href="https://github.com/htsecurity/freevibe"><img alt="Estrellas en GitHub" src="https://img.shields.io/github/stars/htsecurity/freevibe?style=flat-square&logo=github&label=stars&labelColor=3f0043&color=7a2fd1"></a>
  <a href="https://github.com/htsecurity/freevibe/releases"><img alt="Última versión" src="https://img.shields.io/github/v/release/htsecurity/freevibe?include_prereleases&style=flat-square&label=release&labelColor=3f0043&color=7a2fd1"></a>
  <a href="https://www.npmjs.com/package/freevibe"><img alt="versión en npm" src="https://img.shields.io/npm/v/freevibe?style=flat-square&label=npm&labelColor=3f0043&color=7a2fd1"></a>
  <br>
  <img alt="Node.js 22 o posterior" src="https://img.shields.io/badge/node-%E2%89%A5%2022-7a2fd1?style=flat-square&labelColor=3f0043">
  <a href="https://youtu.be/wOt-kT0huo8"><img alt="Vídeo tutorial en YouTube (3:58)" src="https://img.shields.io/badge/tutorial-3%3A58-7a2fd1?style=flat-square&labelColor=3f0043&logo=youtube&logoColor=white"></a>
</p>

<p align="center"><a href="#qué-incluye">Qué incluye</a> · <a href="#empieza">Empieza</a> · <a href="#mira-el-tutorial">Vídeo</a> · <a href="#así-se-ve">Capturas</a> · <a href="#apoya-el-proyecto">Apoya</a></p>

```bash
npx freevibe
```

Necesitas [Node.js 22 o posterior](https://nodejs.org). Ese comando abre la app de terminal en la carpeta actual. Para el último commit de main, ejecuta `npx github:htsecurity/freevibe`.

## Qué incluye

- Un agente de código para la terminal que lee tu proyecto, edita archivos y ejecuta comandos. Las ediciones y los comandos esperan tu permiso, salvo que elijas un modo más rápido: cinco modos, de solo planificar a permisos completos.
- Primero los modelos gratis. Kilo responde sin clave. Si un modelo gratis llega a su límite, responde el siguiente, y la respuesta dice cuál.
- Los modelos de pago solo cuando tú los eliges. `/maxcost` es un tope duro. Los modelos gratis no cuentan.
- Una dirección local para tu editor: `freevibe start` y luego `freevibe configure`. `freevibe start --open` abre el panel local.
- Las peticiones al modelo pueden quedarse en tu ordenador con Ollama (`/local`). `/sandbox` ejecuta el agente en una VM (Mac con Apple silicon y Colima).

<p align="center">
  <a href="docs/media/v0.2/demo-es.svg"><img src="docs/media/v0.2/demo-es.svg" width="100%" alt="Grabación de terminal: freevibe se abre con su capibara pixelada, le pides arreglar el total de una factura, lee el código, ejecuta los tests que fallan, pide permiso antes de cambiar una línea y los tests pasan, todo con un modelo gratis"></a>
  <br><sub>Una sesión real con un modelo gratis de Kilo, sin cuenta. Pausas acortadas ×3. Tócala para verla en grande.</sub>
</p>

> [!NOTE]
> **Vista previa v0.2.0.** Los comandos que apruebas se ejecutan en tu ordenador, salvo que uses el sandbox (Mac con Apple silicon y Colima).

## Novedades de la v0.2

<table>
<tr>
<td valign="top" width="50%"><b>Un agente de código de verdad</b><br>Lee tu proyecto, edita archivos y ejecuta comandos, cada uno con su tarjeta de permiso. Cinco modos, de <i>solo planificar</i> a <i>permisos completos</i>.</td>
<td valign="top" width="50%"><b>Todos los modelos, con el precio de hoy</b><br><code>/modelo</code> muestra modelos gratis, baratos y premium con precios en vivo. <code>/plan-uso</code> elige uno por rol dentro de tu presupuesto.</td>
</tr>
<tr>
<td valign="top"><b>Modelos premium por menos</b><br>Caché de prompts, una ventana de contexto según el coste y una pausa cada 5 $ si no pones <code>/maxcost</code>.</td>
<td valign="top"><b>Seguro desde el principio</b><br><code>web_fetch</code> pide permiso por web, git pide permiso incluso en modo completo y <code>/sandbox</code> ejecuta el agente en una VM lejos de tus archivos.</td>
</tr>
</table>

<p align="center"><a href="https://github.com/htsecurity/freevibe/releases/tag/v0.2.0">Notas completas de la versión</a></p>

## Por qué freevibe

<table>
<tr>
<td valign="top" width="50%"><img src="docs/media/v0.2/icons/free.svg" width="48" height="48" alt=""><br><b>Gratis desde el primer minuto</b><br>Los modelos gratis de Kilo responden sin cuenta y sin clave.</td>
<td valign="top" width="50%"><img src="docs/media/v0.2/icons/fallback.svg" width="48" height="48" alt=""><br><b>Nunca te quedas sin IA</b><br>Si una IA gratis se agota, responde la siguiente, y ves cuál.</td>
</tr>
<tr>
<td valign="top"><img src="docs/media/v0.2/icons/asks.svg" width="48" height="48" alt=""><br><b>Pregunta antes de actuar</b><br>Editar archivos y ejecutar comandos espera tu permiso, salvo que elijas un modo más rápido.</td>
<td valign="top"><img src="docs/media/v0.2/icons/cap.svg" width="48" height="48" alt=""><br><b>Gasto con tope</b><br><code>/maxcost 20</code> para antes de llegar a 20 $. Los modelos gratis no cuentan.</td>
</tr>
<tr>
<td valign="top"><img src="docs/media/v0.2/icons/private.svg" width="48" height="48" alt=""><br><b>Privado cuando lo necesitas</b><br>Las peticiones a la IA se quedan en tu ordenador con Ollama.</td>
<td valign="top"><img src="docs/media/v0.2/icons/editor.svg" width="48" height="48" alt=""><br><b>También en tu editor</b><br>Una dirección local para VS Code, Cline, Continue, Aider, OpenCode y más.</td>
</tr>
</table>

### Por tu cuenta o con freevibe

| | Por tu cuenta | Con freevibe |
| --- | --- | --- |
| Cuentas | Una web y una app por proveedor | Un programa: `/conectar` abre cada página de claves y comprueba la clave |
| Se agota un límite gratis | Cambias a mano | Responde la siguiente IA |
| Qué IA respondió | Depende de la app | Lo ves en cada respuesta |
| Gasto | Un panel por proveedor | Tope con `/maxcost` y `/estadisticas` por modelo |
| Código privado | Cosa tuya | `/local` con Ollama |
| Tu editor | Configuras cada herramienta | `freevibe configure` |


## Mira el tutorial

https://github.com/user-attachments/assets/a9ae7003-71a5-4bbe-80d9-4bb693de321d

<sub>Este fragmento dura 1:00, con sonido.</sub>

<a href="https://youtu.be/wOt-kT0huo8">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/media/v0.2/video/youtube-card-dark-es.png">
    <img src="docs/media/v0.2/video/youtube-card-light-es.png" width="100%" alt="Miniatura de YouTube del tutorial completo de freevibe (3:58, 7 capítulos, voz en español). Abre el vídeo en YouTube.">
  </picture>
</a>

<sub>Capítulos: <a href="https://youtu.be/wOt-kT0huo8?t=15">0:15&nbsp;Instalar</a> · <a href="https://youtu.be/wOt-kT0huo8?t=43">0:43&nbsp;Tu&nbsp;primera&nbsp;app</a> · <a href="https://youtu.be/wOt-kT0huo8?t=102">1:42&nbsp;Elige&nbsp;tu&nbsp;IA</a> · <a href="https://youtu.be/wOt-kT0huo8?t=141">2:21&nbsp;Trabaja&nbsp;seguro</a> · <a href="https://youtu.be/wOt-kT0huo8?t=167">2:47&nbsp;Coste</a> · <a href="https://youtu.be/wOt-kT0huo8?t=182">3:02&nbsp;En&nbsp;el&nbsp;navegador</a> · <a href="https://youtu.be/wOt-kT0huo8?t=208">3:28&nbsp;En&nbsp;tu&nbsp;editor</a> · <a href="https://youtu.be/KeApv_OvuEQ">Versión&nbsp;en&nbsp;inglés</a> · MP4 en la <a href="https://github.com/htsecurity/freevibe/releases/tag/v0.2.0">página&nbsp;de&nbsp;la&nbsp;versión&nbsp;v0.2.0</a></sub>

## Empieza

Necesitas [Node.js 22 o posterior](https://nodejs.org).

¿Nunca has usado la terminal? El [tutorial de 4 minutos](#mira-el-tutorial) enseña cada paso, de la instalación a tu primera app.

1. Abre una terminal en la carpeta de tu proyecto y ejecuta:
   ```bash
   npx freevibe
   ```
   Para el último commit de main, ejecuta `npx github:htsecurity/freevibe`.
2. La primera vez, elige tu idioma y deja que freevibe trabaje en esta carpeta.
3. Escribe lo que quieres con tus palabras, por ejemplo `añade un formulario de contacto`.
4. Para tener más IA gratis, escribe `/conectar`: freevibe abre la página de la clave, la comprueba y la guarda.

> [!WARNING]
> Los modelos gratis de Kilo pueden guardar y usar lo que envías. Para código privado, mira [Privacidad y sandbox](#privacidad-y-sandbox).

<details>
<summary>Instálalo una vez y escribe solo <code>freevibe</code></summary>

```bash
npm install -g freevibe
```

</details>

<details>
<summary>Que las peticiones a la IA no salgan de tu ordenador (Ollama)</summary>

Instala [Ollama](https://ollama.com), escribe `/local` para elegir un modelo y luego `/privacidad` → **Usar solo Ollama**. La búsqueda web y las páginas web siguen usando internet.

</details>

## Así se ve

<table>
<tr><th width="50%">Al empezar</th><th width="50%">Cualquier modelo, con los precios de hoy</th></tr>
<tr><td width="50%"><a href="docs/media/v0.2/term/welcome-es.svg"><img width="100%" src="docs/media/v0.2/term/welcome-es.svg" alt="La tarjeta de bienvenida con la capibara pixelada, la carpeta, el modelo gratis y el modo"></a></td><td width="50%"><a href="docs/media/v0.2/term/models-es.svg"><img width="100%" src="docs/media/v0.2/term/models-es.svg" alt="El selector /modelo con modelos gratis, baratos y premium, su precio y su nota"></a></td></tr>
<tr><th>¿Está aislada la sesión? <code>/seguridad</code></th><th>El panel web</th></tr>
<tr><td><a href="docs/media/v0.2/term/security-es.svg"><img width="100%" src="docs/media/v0.2/term/security-es.svg" alt="La tarjeta /seguridad: modo host, qué puede salir del ordenador y cómo usar el sandbox"></a></td><td><picture><source media="(prefers-color-scheme: dark)" srcset="docs/media/v0.2/web/chat-dark-es.webp"><img width="100%" src="docs/media/v0.2/web/chat-light-es.webp" alt="El panel web local respondiendo y mostrando qué proveedor contestó"></picture></td></tr>
</table>

## Modelos gratis y qué pasa cuando uno se agota

<p align="center"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/media/v0.2/diagram/fallback-dark.png"><img src="docs/media/v0.2/diagram/fallback-light.png" width="640" alt="Una escalera de modelos gratis: el primero descansa tras un límite, así que responde el siguiente y la respuesta dice qué proveedor fue"></picture></p>

freevibe empieza con modelos gratis y se queda en ellos salvo que tú elijas otra cosa. Cuando uno llega a su límite, descansa y responde el siguiente de la fila; freevibe pregunta antes de pasar a un modelo de pago.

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

<p align="center"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/media/v0.2/diagram/gateway-dark.png"><img src="docs/media/v0.2/diagram/gateway-light.png" width="640" alt="Editores y agentes de código se conectan a una dirección local, 127.0.0.1:4141, que envía cada petición a proveedores de IA gratis o a tu Ollama"></picture></p>

freevibe también puede funcionar en segundo plano como gateway local: una dirección en tu ordenador para cualquier app que hable la API de OpenAI, con las mismas IA gratis y el mismo cambio automático cuando se agota un límite.

```bash
freevibe start
freevibe configure
```

`freevibe configure` configura 15 herramientas: OpenCode, GitHub Copilot CLI, Pi coding agent, Qwen Code, Crush, Aider, goose, Hermes Agent, Mistral Vibe CLI, OpenAI Codex CLI, VS Code + GitHub Copilot Free, Zed, Kilo Code, Cline y Continue. `freevibe start --open` abre además el panel en tu navegador.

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
| `freevibe/local` | Solo tu ordenador (Ollama). Privado, sin conexión y sin límites. | Ollama |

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

<p align="center"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/media/v0.2/diagram/privacy-dark-es.png"><img src="docs/media/v0.2/diagram/privacy-light-es.png" width="640" alt="Qué se queda en tu ordenador, qué se ejecuta en la VM del sandbox y qué IA en la nube pueden entrenar con lo que envías"></picture></p>

<sub>Puntos: lleno = entrena con lo que envías, medio = puedes evitarlo, aro = no entrena, ? = sin confirmar.</sub>

- `.env`, las claves y `.git` están protegidos de las herramientas de archivo. **Un comando que apruebas se ejecuta con tu cuenta y no está aislado**: para eso está el sandbox.
- Las claves viven en `~/.freevibe/keys.env` (0600). El gateway solo escucha en `127.0.0.1`.
- `/privacidad` te enseña qué hace cada proveedor con tus datos y cómo evitarlo.

```bash
freevibe -p "Arregla el error de compilación y comprueba el resultado" --sandbox
```

> [!TIP]
> `/sandbox diff` te enseña qué cambió en la copia. `/sandbox apply` lo pasa a tu proyecto.

## Controla lo que gastas

<p align="center"><a href="docs/media/v0.2/cost-es.svg"><img src="docs/media/v0.2/cost-es.svg" width="100%" alt="La tarjeta /plan-uso con un modelo por rol y su coste previsto, encima de la barra de presupuesto y el desglose por modelo de /estadisticas"></a></p>

`/plan-uso toda la tarde, los mejores resultados, menos de 20$` elige un modelo por rol y pone el tope al aplicarlo. `/maxcost 20` es un tope duro. `/estadisticas` enseña coste, tokens y velocidad por modelo.

## Comandos

<details><summary>Dentro de la app (valen los nombres en español y en inglés)</summary>

| Español | Inglés | Qué hace |
| --- | --- | --- |
| `/conectar` | `/connect` | Conectar cualquier API (Anthropic, OpenAI, Gemini, Groq, custom...) |
| `/modelo` | `/model` | Cambiar el modelo principal o ruta automática |
| `/plan-uso` | `/plan-uso` | Plan IA a medida según tu estilo y presupuesto (ej. /plan-uso toda la tarde < 20$) |
| `/roles` | `/roles` | Asignar modelos por rol (arquitecto, programador, asesor, subtareas) |
| `/maxcost` | `/maxcost` | Tope duro de USD para la sesión; las peticiones paran al llegar |
| `/estadisticas` | `/stats` | Estadísticas: coste, barra de presupuesto, tokens, velocidad, ahorro y desglose |
| `/uso` | `/usage` | Consumo, límites y reinicios por proveedor |
| `/modo` | `/mode` | Modo de permisos: Preguntar, Auto-editar, Auto, Solo plan o Permisos completos (⇧Tab) |
| `/continuar` | `/continue` | Continuar la última sesión de este proyecto |
| `/deshacer` | `/undo` | Restaurar archivos editados en el último turno |
| `/seguridad` | `/security` | ¿Está aislada la sesión? Qué puede salir del ordenador |
| `/privacidad` | `/privacy` | Qué hace cada proveedor con tus datos y cómo evitarlo |
| `/local` | `/local` | Usar un modelo privado de Ollama en tu equipo |
| `/sandbox` | `/sandbox` | VM sandbox persistente (enter, rerun, exec, net, diff, apply) |
| `/ayuda` | `/help` | Mostrar comandos (/ayuda <cmd> para detalle) |

Escribe `/` para verlos y `/ayuda todo` para la lista completa. Pulsa Enter para dejar un mensaje en cola mientras la IA responde, y Esc para interrumpir.

</details>

<details><summary>Desde tu terminal</summary>

| Comando | Qué hace |
| --- | --- |
| `freevibe app` | Abre la app de terminal |
| `freevibe setup` | Configura paso a paso los proveedores de IA gratis |
| `freevibe connect` | Conecta cualquier API del mercado (Anthropic, OpenAI, custom...) |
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
| `freevibe update` | Descarga el catálogo de planes gratis más reciente |

`freevibe` a secas abre la app; `-c` continúa la última sesión y `-p "tarea"` ejecuta una tarea sin la interfaz. Todos los comandos hablan español e inglés (`--lang es|en`).

</details>

## Preguntas frecuentes

<details><summary>¿De verdad es gratis?</summary>

Los modelos gratis de Kilo responden sin cuenta y sin clave. Gemini, NVIDIA, Groq, OpenRouter, Cloudflare, Cohere, Z.ai y Requesty dan claves gratis, casi todas sin tarjeta (mira la tabla de arriba). `/uso` enseña el límite de cada proveedor y cuándo se reinicia. Los modelos de pago solo se usan si tú los eliges, y `/maxcost` pone tope al gasto.

</details>

<details><summary>¿Qué pasa con mi código?</summary>

Va a la IA que responde. Algunos planes gratis guardan y usan lo que envías (Gemini, NVIDIA, Kilo y Requesty lo dicen); Cloudflare dice que no; OpenRouter te deja evitarlo. `/privacidad` enseña cada caso. `.env`, las claves y `.git` están protegidos de las herramientas de archivo, pero un comando que apruebas no está aislado: usa el sandbox. Para que las peticiones a la IA no salgan de tu ordenador, usa `/local` con Ollama.

</details>

<details><summary>¿Funciona en Windows y Linux?</summary>

macOS, Linux y Windows: sí. La CI ejecuta todos los tests en los tres con Node 22 y 24 en cada cambio, y la rama main actual los pasa. Windows es lo más reciente, así que si algo falla ahí, abre un issue. El sandbox necesita un Mac con Apple silicon y Colima.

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

`freevibe stop` para el gateway de fondo. `npm uninstall -g freevibe` quita una instalación global. Tus ajustes y claves están en `~/.freevibe`.

</details>

## Apoya el proyecto

freevibe es gratis. Si te sirve, [dale una estrella](https://github.com/htsecurity/freevibe) para que otras personas lo encuentren. Las preguntas y las ideas van a las [Discusiones](https://github.com/htsecurity/freevibe/discussions); las leo. Publico las novedades en [X @htsecuritydev](https://x.com/htsecuritydev).

### Llega en la v0.3

La v0.3 trae la app web completa: el mismo agente en tu navegador, con carpetas, modos, selector de modelo, proveedores y sandbox. Mientras tanto, `freevibe start --open` abre el panel local que ves arriba.

## Más

[Catálogo](docs/catalogo.md) | [Buenas prácticas](docs/buenas-practicas.md) | [Guía para principiantes](docs/guia-principiantes.md) | [Ejecutar y desarrollar](RUN.md) | [Contribuir](CONTRIBUTING.md) | [Seguridad](SECURITY.md)

MIT © htsecurity

<p align="center"><img src="docs/media/v0.2/mascot-240.png" width="120" alt="La capibara de freevibe con su traje morado, mirando su reloj de oro"></p>
