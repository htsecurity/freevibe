<p align="center">
  <img src="assets/freevibe-banner.png" alt="Freevibe" width="100%">
</p>

<h1 align="center">Freevibe</h1>
<p align="center"><strong>Todas tus IA para programar, en una terminal.</strong></p>

[English](README.md) · [Versión preliminar y demo](https://github.com/htsecurity/freevibe/releases/tag/v0.1.0)

Programa con Kilo sin clave, usa Ollama en tu equipo o conecta los proveedores que ya usas desde tu editor.

> **Vista previa v0.1.0.** Los comandos aprobados se ejecutan en tu equipo. Las copias aisladas y las tareas desatendidas siguen en desarrollo.

## Freevibe en acción

| Agente de terminal | Panel web |
| --- | --- |
| [![Agente de terminal](assets/freevibe-terminal.png)](assets/freevibe-terminal.png) | [![Panel web](assets/freevibe-dashboard.png)](assets/freevibe-dashboard.png) |

## Empieza

Necesitas [Node.js 22 o posterior](https://nodejs.org).

Abre una terminal en la carpeta de tu proyecto y escribe:

```bash
npx github:htsecurity/freevibe
```

Así se abre la app. La primera vez te pregunta si puede trabajar en esa carpeta. Después escribe lo que quieres con tus palabras, por ejemplo «añade un formulario de contacto». Kilo responde sin cuenta y sin clave. Los modelos gratis de Kilo pueden guardar y usar lo que envías, así que no los uses con datos privados.

Para tener más IA gratis, escribe `/claves` dentro de la app. Para privacidad total, instala [Ollama](https://ollama.com), escribe `/local` para elegir un modelo de tu ordenador y después escribe `/modelo` y elige «solo local»: no sale nada de tu ordenador.

Para escribir solo `freevibe` en cualquier carpeta, instálalo una vez:

```bash
npm install -g github:htsecurity/freevibe
```

```bash
freevibe
```

## Dentro de la app

Los comandos empiezan por `/`. Los principales:

| Comando | Qué hace |
| --- | --- |
| `/claves` | Añade claves gratis para tener más IA: abre la página correcta y comprueba cada clave |
| `/uso` | De cada IA: si está lista o en pausa, cuánto llevas, el límite oficial y cuándo se reinicia |
| `/modelo` | Elige la IA: automático (recomendado), rápido, razonamiento, privado (primero tu ordenador; después solo una IA en la nube que no entrena con tus datos), solo local o un modelo concreto |
| `/local` | Elige qué modelo de tu ordenador (Ollama) puede usar freevibe. Para trabajar solo en local, elígelo en `/modelo` |
| `/herramientas` | Explora el catálogo de herramientas y servicios gratis |
| `/configurar` | Prepara otra herramienta de programación o tu editor para usar las mismas IA gratis |
| `/ayuda` | Todos los comandos y qué hace cada uno |
| `/salir` | Cierra la app |

Los nombres en inglés también funcionan, por ejemplo `/keys` o `/usage`.

## Usa las mismas IA gratis en tu editor

freevibe también puede funcionar en segundo plano como gateway local: una dirección en tu ordenador que puede usar cualquier app que hable la API de OpenAI, con las mismas IA gratis y el mismo cambio automático cuando se agota un límite. Arráncalo y deja que freevibe configure tu herramienta:

```bash
freevibe start
```

```bash
freevibe configure
```

Sin instalarlo, pon `npx github:htsecurity/freevibe` en lugar de `freevibe`. `start --open` además abre un panel en tu navegador. `configure` lista las herramientas que puede configurarte; `configure <herramienta>` escribe la configuración de esa herramienta (con vista previa y copia de seguridad) o te enseña los pasos exactos. `freevibe ide` instala una extensión de IA gratis (Kilo Code, Cline o Continue) en VS Code, VSCodium y otros editores basados en VS Code. Para añadir claves gratis sin la app: `freevibe setup`.

Paso a paso, desde cero: [Empieza a vibecodear gratis](docs/guia-principiantes.md) ([in English](docs/beginners-guide.md)) explica cómo dejarlo listo en tu editor.

### Ajustes para cualquier otra app

| Ajuste | Valor |
| --- | --- |
| URL base | `http://127.0.0.1:4141/v1` |
| Clave de API | tu clave local: `freevibe token` |
| Modelo | `freevibe/coder`, `freevibe/fast`, `freevibe/reasoning` o `freevibe/local` |

| Modelo | Para | Prueba, en orden |
| --- | --- | --- |
| `freevibe/coder` | programar a diario, agentes | Gemini, Kimi y GLM en NVIDIA, gpt-oss en Groq, Nemotron en OpenRouter, Kilo, Cloudflare, Z.ai, Cohere, Requesty… y después tu modelo local |
| `freevibe/fast` | respuestas rápidas, autocompletado | modelos pequeños y rápidos en Groq, Gemini Flash-Lite, Gemma, Cloudflare… |
| `freevibe/reasoning` | planificar, bugs difíciles | Nemotron Ultra, Gemini, Kimi, gpt-oss-120b… |
| `freevibe/local` | código privado, sin conexión | solo tu modelo de Ollama |

También puedes pedir un modelo concreto con `<proveedor>/<modelo>`, por ejemplo `groq/openai/gpt-oss-120b`. Las cadenas completas están en el [catálogo](docs/catalogo.md#alias-de-modelo).

### Herramientas que configura

`freevibe configure` es compatible con OpenCode, Kilo CLI, GitHub Copilot CLI, Pi, Qwen Code, Crush, Aider, goose, Zed, Hermes Agent, Continue, Mistral Vibe, OpenAI Codex CLI, VS Code con Copilot y Cline. Cualquier otra app que hable la API de OpenAI funciona con los ajustes de arriba.

<!-- tools-table -->

Claude Code, Grok Build (antes Cursor), Devin Desktop (antes Windsurf), Kiro y Antigravity no permiten apuntar su agente integrado a un endpoint propio compatible con OpenAI. En los que están basados en VS Code sí puedes instalar una extensión gratis con `freevibe ide`.

### Cómo decide

1. Convierte el nombre del modelo en una cadena de candidatos (ver arriba) y salta los proveedores sin clave o que hayas desactivado.
2. Salta los candidatos que están descansando tras un fallo reciente.
3. Envía la petición. Si hay un límite de uso, un error de cupo, una clave caída, un tiempo de espera, una conexión cortada o un error escondido dentro de un 200, aparta ese modelo (o el proveedor entero, cuando el límite es compartido o el proveedor no responde), usando la hora de reinicio del propio proveedor cuando la envía, y prueba el siguiente.
4. Solo cambia de proveedor antes de que llegue el primer byte a tu herramienta, así que una respuesta en streaming nunca mezcla dos modelos. Cada respuesta dice quién contestó en las cabeceras `x-freevibe-provider` y `x-freevibe-model`.
5. Si todos los candidatos están en su límite, tu herramienta recibe un 429 normal con `Retry-After`.

## Comandos

| Comando | Qué hace |
| --- | --- |
| `freevibe` | Abre la app en la carpeta actual, en una ventana de terminal (ver [Empieza](#empieza)) |
| `freevibe setup` | Configuración guiada: modelo local y claves gratis, un proveedor cada vez |
| `freevibe start` / `stop` | Arranca el gateway en segundo plano / lo para |
| `freevibe serve` | Arranca el gateway en esta terminal, con el registro de peticiones en directo |
| `freevibe status` | Qué proveedores están listos, cuáles descansan tras un límite o no tienen clave, y el uso de hoy |
| `freevibe configure [herramienta]` | Escribe la configuración de un agente o editor (`--print` para solo enseñarla) |
| `freevibe ide` | Instala una extensión de IA gratis en VS Code, VSCodium y otros editores basados en VS Code |
| `freevibe keys` | Lista, añade (`keys add <proveedor>`) o quita (`keys remove <proveedor>`) claves |
| `freevibe test` | Comprueba cada clave guardada (`--chat` además envía un mensaje corto) |
| `freevibe models` | Modelos gratis que puedes usar ahora, por proveedor |
| `freevibe tools` | Explora el catálogo de herramientas y servicios gratis |
| `freevibe doctor` | Revisa Node, git, Ollama, memoria y permisos; recomienda un modelo local |
| `freevibe token` | Muestra la URL base y la clave local para cualquier herramienta compatible con OpenAI |
| `freevibe update` | Descarga el catálogo de planes gratis más reciente |

Todos los comandos hablan español e inglés (`--lang es|en`, o `FREEVIBE_LANG`).

## Privacidad y seguridad

- El gateway solo escucha en `127.0.0.1`. Comprueba la cabecera `Host` (contra el DNS rebinding) y la cabecera `Origin`, y pide la clave local en cada llamada a la API.
- Las claves de proveedores se guardan en `~/.freevibe/keys.env` (carpeta 0700, archivo 0600). Las variables de entorno con el mismo nombre tienen prioridad. Las claves se borran de todos los mensajes de error.
- Una clave oficial por proveedor. freevibe no rota varias cuentas ni reutiliza sesiones de otras apps: eso incumple las condiciones de los proveedores y pone tus cuentas en riesgo.
- Algunos planes gratis usan tus mensajes para entrenar (por ejemplo Google AI Studio y NVIDIA). El [catálogo](docs/catalogo.md) lo indica proveedor por proveedor. Para código privado, usa `freevibe/local`.

¿Has encontrado una vulnerabilidad? Mira [SECURITY.md](SECURITY.md).

## Los planes gratis cambian

Los planes gratis en 2026 cambian rápido: GitHub Models, Mistral, Cerebras, Hugging Face, Together, DeepSeek y otros dejaron de poder usarse gratis, y el acceso sin clave de OVHcloud ahora permite una petición por modelo al año. Cada proveedor, límite y modelo de [`catalog/`](catalog/) se ha comprobado en páginas oficiales, con la fecha (`verifiedAt`) y las fuentes. Sin cifras inventadas: si un proveedor no publica un dato, lo decimos. `freevibe update` descarga la versión más reciente, y [docs/research/no-longer-free.md](docs/research/no-longer-free.md) lista lo que se ha caído.

## Más

- [Catálogo: proveedores, herramientas, servicios, modelos locales](docs/catalogo.md) ([English](docs/catalog.md))
- [Buenas prácticas para vibecodear con modelos gratis](docs/buenas-practicas.md) ([English](docs/best-practices.md))
- [Arrancar y desarrollar freevibe](RUN.md) · [Contribuir](CONTRIBUTING.md) · [Decisiones de diseño](docs/decisions.md)

## Licencia

MIT © htsecurity
