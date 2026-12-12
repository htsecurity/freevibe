# Empieza a vibecodear gratis, desde cero

> English: [beginners-guide.md](beginners-guide.md)

Vibecodear es programar contándole a una IA lo que quieres y revisando lo que hace. Esta guía te lleva de un ordenador sin nada a tu primer proyecto, sin pagar y sin tarjeta.

## 1. Lo que necesitas

- Un ordenador con macOS, Windows o Linux. Con 8 GB de RAM basta para usar IA en la nube; para IA en tu propio ordenador, cuanta más memoria, mejor (16 GB o más).
- **Node.js 22 o más nuevo**: descárgalo de <https://nodejs.org> (la versión LTS) e instálalo como cualquier programa.
- Una terminal: *Terminal* en macOS, *PowerShell* en Windows.

Comprueba que Node está instalado:

```bash
node --version
```

## 2. Arranca freevibe

```bash
npx freevibe
```

La primera vez te explica qué hace. Después:

```bash
npx freevibe setup
```

El asistente te ayuda a:

1. Elegir un modelo local si tienes [Ollama](https://ollama.com/download) (opcional).
2. Conseguir claves gratis de los proveedores, una a una. Te abre la página correcta, comprueba la clave y la guarda en tu ordenador (`~/.freevibe/keys.env`, solo la puedes leer tú).

No hace falta ninguna clave para empezar: los modelos gratis de Kilo funcionan sin cuenta (200 peticiones por hora por conexión). Cada clave que añadas suma más uso gratis: el gateway salta al siguiente proveedor cuando uno se agota, y en la app la clave te da más modelos gratis para elegir en `/modelo`.

Arranca el gateway y abre el panel:

```bash
npx freevibe start --open
```

En el panel (<http://127.0.0.1:4141/>) ves qué proveedores están listos y puedes probar los modelos en el *playground*.

> Consejo: instálalo para escribir solo `freevibe`: `npm install -g freevibe`. Si después tu terminal dice `command not found`, ejecuta `npx freevibe doctor`: te dice la línea que pegar. Si dice `permission denied` (por ejemplo, tras una instalación antigua desde GitHub), ejecuta `npm install -g freevibe` otra vez.

## 3. Elige dónde programar

| Si prefieres… | Usa | Cómo |
| --- | --- | --- |
| Un editor visual | VS Code con la extensión Kilo Code | `freevibe ide` |
| La terminal | OpenCode, Pi, Crush, Aider… | `freevibe configure <herramienta>` |
| Cualquier otra app compatible con OpenAI | URL base y clave local | `freevibe token` |

`freevibe configure` sin nada más te enseña la lista de herramientas, cuáles tienes instaladas y qué hará en cada una. Siempre te enseña el cambio antes de escribirlo y guarda una copia del archivo original.

Como modelo, usa uno de estos nombres:

- `freevibe/coder`: el día a día (escribir y arreglar código).
- `freevibe/reasoning`: problemas difíciles, planificar, depurar.
- `freevibe/fast`: respuestas rápidas.
- `freevibe/local`: solo tu ordenador, privado y sin límites.

## 4. Tu primer proyecto

```bash
mkdir mi-primera-app
cd mi-primera-app
git init
```

1. Crea un archivo `AGENTS.md` con las reglas del proyecto (mira la plantilla en [buenas-practicas.md](buenas-practicas.md)). Casi todos los agentes lo leen.
2. Pide cosas pequeñas y concretas: «Crea una página web con un formulario de contacto que valide el email», no «hazme una web».
3. Revisa lo que cambia y guarda cada paso que funcione con `git commit`. Si la IA rompe algo, vuelves atrás con `git checkout .`.
4. Pide que añada pruebas y que las ejecute antes de decir que ha terminado.

## 5. Cuando algo no funciona

| Qué ves | Qué hacer |
| --- | --- |
| «Every free provider … is at its limit right now» o error 429 | Has gastado el cupo gratis de los proveedores que tienes. Espera lo que indique o añade otra clave con `freevibe setup`. |
| Error 401 en tu herramienta | La herramienta no usa la clave local. Vuelve a ejecutar `freevibe configure <herramienta>` o copia la clave de `freevibe token`. |
| La herramienta no conecta | ¿Está el gateway en marcha? `freevibe status`; si no, `freevibe start`. |
| Una clave deja de funcionar | `freevibe test` comprueba todas; `freevibe keys add <proveedor>` la cambia. |
| El modelo local olvida lo que le dijiste | Ollama corta el contexto en silencio: sube `OLLAMA_CONTEXT_LENGTH` (mira [buenas-practicas.md](buenas-practicas.md)). |
| Dudas con tu ordenador | `freevibe doctor` revisa Node, git, Ollama, memoria y permisos. |

## 6. Privacidad, en serio

- Algunos planes gratis usan tus mensajes para entrenar sus modelos (Google AI Studio, NVIDIA, los modelos gratis de Kilo y Requesty, entre otros). El [catálogo](catalogo.md) lo indica proveedor por proveedor.
- No pegues contraseñas, claves ni datos de clientes en un chat con IA.
- Para código privado, usa `freevibe/local` (nada sale de tu ordenador) o proveedores que no entrenan con tus datos, como Cloudflare.
- Después de tres sesiones que terminan sin error, pregunto una sola vez por una estrella en GitHub. Esa nota se queda en `~/.freevibe/star-prompt.json` en tu ordenador y no envío nada. `FREEVIBE_NO_STAR_PROMPT=1` lo apaga. También se calla en CI.

## 7. Publica tu app gratis

El [catálogo](catalogo.md) también lista alojamiento, bases de datos, inicio de sesión y correo con plan gratis, con las trampas de cada uno (por ejemplo, planes que empiezan a cobrar solos al pasar un límite).

Los planes gratis cambian a menudo. `freevibe update` descarga el catálogo más reciente.
