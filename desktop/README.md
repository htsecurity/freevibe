# FreeVibe 0.7.2 para escritorio

[Descargar e instalar](https://htsecurity.github.io/freevibe/#descarga) · [Guía de escritorio](https://htsecurity.github.io/freevibe/guia.html) · [Cambios y paquetes](https://github.com/htsecurity/freevibe/releases/tag/v0.7.2)

**Arena** · Compara de dos a seis modelos y vota antes de ver sus nombres. Filtra por **Premium** para las API de gama alta. En **Mis cuentas** puedes elegir modelos disponibles en Claude Code y Codex si tienes una sesión activa y las herramientas locales habilitadas. Puedes combinar los dos orígenes. Revisa la cuota del plan y el coste de las API antes de empezar.

**Premium** identifica una API con un precio de salida conocido superior a 3 USD por millón de tokens. Para ver tus sesiones abre **Arena → Mis cuentas** y pulsa **Actualizar** si acabas de iniciar sesión. El juez y la interfaz de terminal conservan su propio catálogo.

El DMG para macOS con Apple Silicon incluye una aplicación con firma local ad hoc, sin Developer ID ni notarización. El EXE para Windows x64 es un instalador sin firma para el usuario actual. Ambos incluyen el motor y la interfaz. Si el sistema impide la apertura, mantén activas las protecciones. Los comandos de esta página son para quienes construyen o verifican el proyecto.

Antes de actualizar, termina las tareas y cierra la copia anterior. Al abrir la nueva aplicación con el mismo usuario se conserva el perfil habitual. Si antes elegiste un perfil de laboratorio separado, sus datos permanecen en ese perfil.

La vista **Paso a paso** muestra la actividad del agente en el chat. **Ajustes → General → Vista del chat → Simplificada** recupera la vista compacta. El editor permite pegar imágenes, citar respuestas y buscar archivos con `@`. Consulta la [guía del chat](https://htsecurity.github.io/freevibe/guia.html#chat), la [comprobación sin cuentas](PRUEBAS-07.md) y las [conexiones compatibles](CLIENTS.md).

## Inicio

1. En la bienvenida abre una carpeta de confianza o crea un proyecto.
2. Pulsa **Elegir mi IA**. Los clientes de programación compatibles usan su propia sesión. Las API pueden tener facturación separada. Revisa [los clientes y su instalación](CLIENTS.md).
3. Escribe una petición, escoge un modelo compatible y revisa el permiso de trabajo. **Auto** regula acciones, mientras que el nivel de razonamiento regula el esfuerzo del modelo.
4. Consulta **Detalles** y **Cambios**. Abre **Guía** junto al editor para repasar el recorrido.
5. Para empezar sin conexión usa **Plantillas sin cuenta**. El resultado se guarda en un HTML independiente.

## Construcción desde macOS

Se ha usado macOS con las herramientas de Xcode, Node 24, pnpm 10.33.2, npm, Python 3, 7zz, unzip y las utilidades de macOS. El entorno de Finder necesita ds-store 1.3.4 y mac-alias 2.2.4. Las rutas pueden incluir espacios. Elige un directorio de trabajo local privado y separado de los proyectos que vayas a abrir.

Desde la raíz del repositorio, en un entorno de desarrollo limpio, prepara primero las dependencias. La primera preparación requiere descargar los paquetes si no están en caché.

```sh
export FVBASE="$HOME/Library/Caches/FreevibeBuild"
mkdir -p "$FVBASE/qa"
python3 -m venv "$FVBASE/.venv"
"$FVBASE/.venv/bin/python" -m pip install 'ds-store==1.3.4' 'mac-alias==2.2.4'
pnpm install --frozen-lockfile
pnpm typecheck
pnpm lint
pnpm build
```

Compila un destino cada vez. El primer paso prepara el paquete Electron y el segundo genera y verifica el instalador.

```sh
node desktop/build.mjs darwin-arm64
node desktop/dmg.mjs darwin-arm64
node desktop/build.mjs win32-x64
node desktop/windows.mjs
```

En `$FVBASE/packages`, consulta `darwin-arm64-check.json` y `windows-check.json`. Contienen las ubicaciones reales, el tamaño y SHA-256 de la última generación de cada destino. `prepare.mjs` comprueba las huellas fijadas para las distribuciones de Electron, Node y NSIS. `package-lock.json` fija las dependencias de empaquetado. Las herramientas de compilación y el código de pruebas quedan fuera de la aplicación.

El DMG se monta en solo lectura y se copia a una carpeta Applications de prueba. Se verifica la arquitectura y la firma ad hoc de la aplicación. La imagen carece de notarización. El EXE se extrae y se comparan los archivos con el origen x64. El asistente NSIS utiliza un contenedor GUI de 32 bits y lleva el programa y Node de 64 bits. Falta la firma Authenticode. Para distribuir, revisa la firma y prueba en cada sistema operativo de destino.

## Verificaciones sin peticiones de pago

Las pruebas normales usan clientes y datos ficticios. El script de escritorio abre una copia con un perfil temporal. No establezcas `QA_HOME` ni credenciales personales. Los perfiles y las capturas quedan en el directorio de pruebas, fuera del repositorio.

```sh
node --test desktop/check-clients.mjs
pnpm exec vitest run --maxWorkers=1 tests/web-drafts.test.ts tests/import-addons.test.ts tests/opencode-muse.test.ts tests/google-xai-api.test.ts
export QA_APP="$(node -p "require(process.env.FVBASE + '/packages/darwin-arm64-check.json').installed")"
export QA_LIGHT=1
QA_SCRIPT=desktop/primer-uso.mjs node desktop/qa.mjs
QA_SCRIPT=desktop/conexion-inicial.mjs node desktop/qa.mjs
# La variable QA_APP de este bloque apunta al instalador histórico.
QA_EXPECT_VERSION=0.7.2 QA_SCRIPT=desktop/cuenta-en-edicion.mjs node desktop/qa.mjs
QA_SCRIPT=desktop/reservas.mjs node desktop/qa.mjs
QA_SCRIPT=desktop/particulas.mjs node desktop/qa.mjs
QA_SCRIPT=desktop/importar.mjs node desktop/qa.mjs
QA_SCRIPT=desktop/grokenvivo.mjs node desktop/qa.mjs
QA_SCRIPT=desktop/paralelo.mjs node desktop/qa.mjs
QA_COPY=both QA_SCRIPT=desktop/paralelo.mjs node desktop/qa.mjs
QA_COPY=send-note QA_SCRIPT=desktop/paralelo.mjs node desktop/qa.mjs
QA_COPY=network QA_SCRIPT=desktop/paralelo.mjs node desktop/qa.mjs
```

La prueba de edición interrumpe brevemente las respuestas de estado de otras cuentas en un perfil temporal. Vuelve de Consumo con un borrador, selecciona el texto y suelta las respuestas. Comprueba el foco, el texto sustituido y el envío único de la vista previa al cliente local simulado de Codex. Dos carpetas contienen un archivo con idéntico nombre y contenidos distintos. Se comparan el identificador de proyecto, el archivo, la petición y los originales. En los paquetes históricos puedes usar `QA_EXPECT_VERSION=0.7.2` también en `win-qa.mjs` para comprobar la versión mostrada por el motor instalado.

La primera prueba de paralelo detiene B y comprueba que las escrituras de A y C se incorporan bajo dos nombres distintos sin sustituir el primer archivo. Las tres últimas mantienen a B verificando la cuenta mientras se escribe una nota. Se comprueba que se puede enviar cualquiera de los dos textos por separado y que una interrupción de red no causa un reenvío. Para probar la reapertura completa, cierra el proceso, conserva su perfil de pruebas, vuelve a abrir la misma carpeta y elige **Ver copias → Abrir chat**.

Los comandos de pruebas de cuentas reales se mantienen separados. No uses cuentas ni proyectos personales para comprobar estilos o capturas.

## Windows

Para una comprobación nativa usa una máquina de pruebas de Windows x64, un usuario estándar y el instalador recién generado. Comprueba los accesos del escritorio e Inicio, el selector de carpeta del sistema con una ruta que tenga espacios, la confirmación de confianza y un borrador de prueba. Cierra completamente la app y vuelve a entrar desde Inicio. Comprueba que se puede volver al chat sin enviar el borrador. En **Plantillas sin cuenta → Reservas**, exporta y vuelve a abrir el HTML. Al desinstalar deben mantenerse los proyectos y los archivos ajenos al instalador.

Los scripts `win-qa.mjs`, `win-project.mjs`, `win-reopen.mjs`, `win-reservas.mjs` y `win-importar.mjs` son ensayos de compatibilidad para una botella de CrossOver independiente denominada FreevibeQA. No acreditan una prueba en Windows nativo. `win-visual.mjs` requiere la utilidad de comprobación de la carpeta de pruebas, restringida a la ventana propia en esa botella.

### Probar la importación de Claude Code y Codex sin cuentas

Usa exclusivamente la botella desechable de pruebas **FreevibeQA** con el EXE ya instalado y el usuario ficticio `crossover`. La prueba necesita el directorio independiente de pruebas de compilación del Mac y una ruta de perfil nueva. No inicia sesión en ninguna cuenta. Ejecútala desde la raíz de desarrollo, una vez que haya terminado el resto de pruebas de Windows.

```sh
(
  set -eu
  export FVBASE="$HOME/Library/Caches/FreevibeBuild"
  export CXROOT="/Applications/CrossOver.app/Contents/SharedSupport/CrossOver"
  export CXLAB="$FVBASE/qa/Win laboratory"
  export CX_BOTTLE_PATH="$CXLAB/Bottles" CX_BOTTLE=FreevibeQA
  export WINC="$CX_BOTTLE_PATH/$CX_BOTTLE/drive_c"
  export WINUSER="$WINC/users/crossover"
  test -x "$CXROOT/bin/wine"
  test -f "$WINUSER/AppData/Local/Programs/Freevibe/Freevibe.exe"
  test -d "$CXLAB/home" && test -d "$CXLAB/temp" || exit 1
  export HOME="$CXLAB/home" CFFIXED_USER_HOME="$CXLAB/home" TMPDIR="$CXLAB/temp"
  export WINDIR='C:\windows' WINEDEBUG=-all WINEDLLOVERRIDES='winemenubuilder.exe=d'
  export QA_WIN_PROFILE="Importacion QA $(date +%s)" QA_WIN_SCRIPT=win-importar
  test ! -e "$WINC/Freevibe QA/$QA_WIN_PROFILE"
  test ! -e "$CXLAB/Evidence/$QA_WIN_PROFILE"
  unset CLAUDE_CONFIG_DIR CODEX_HOME GH_TOKEN GITHUB_TOKEN OPENROUTER_API_KEY GEMINI_API_KEY XAI_API_KEY ANTHROPIC_API_KEY GOOGLE_API_KEY OPENAI_API_KEY ANTHROPIC_AUTH_TOKEN META_API_KEY
  node desktop/win-qa.mjs
)
```

El ensayo prepara cuatro archivos ficticios con saltos de línea de Windows en un proyecto nuevo de confianza. Deben aparecer dos skills y dos servidores, y cuatro repetidos al volver a importar. Las direcciones de los dos servidores solo apuntan al contador local de prueba. Se comprueba que no recibe conexiones. El ensayo revisa una skill, la añade al editor y la retira, quita una skill y un servidor del catálogo y comprueba el borrador y los cuatro originales tras recargar. Ningún mensaje se envía al agente. El resultado queda en `Evidence/<perfil>/test.json` dentro del laboratorio.

### Prueba del acceso directo en un perfil desechable

`tests/fixtures/windows-shortcut.c` es un verificador para la botella local de ensayos. Queda fuera del producto. Solo acepta el perfil ficticio de CrossOver y la ruta de pruebas fijados en su código. Usa un entorno separado, sin aplicaciones ni datos de usuario. La prueba presupone que la instalación es de este ensayo y que no hay otro proceso de Freevibe en la botella.

En el Mac de pruebas, tras instalar en esa botella y definir `WINC` como su carpeta `drive_c`, se puede compilar con MinGW desde la raíz del proyecto.

```sh
x86_64-w64-mingw32-gcc -Wall -Werror -Os -s -mconsole -municode \
  tests/fixtures/windows-shortcut.c -luser32 -lgdi32 -lshell32 -lole32 -luuid \
  -o "$WINC/Freevibe QA/VerificarAcceso.exe"
```

En la botella de ensayo, con `FV_TEST_VISIBLE=FreevibeQA-061` solo en ese proceso, ejecutar `C:\Freevibe QA\VerificarAcceso.exe` sin argumentos valida ambos archivos de acceso directo. Con `desktop` o `start`, el comprobador pide al sistema que abra el acceso correspondiente. Verifica una ventana visible del proceso de esta instalación, solicita su cierre normal y espera el código de salida. `captured=0` indica que no se obtuvo una imagen válida. No se usa como prueba de renderizado. La aplicación no recibe parámetros de depuración de este verificador.

## Perfiles

Una instalación convencional conserva sus datos fuera de la aplicación. Los borradores de escritorio están cifrados por usuario, carpeta y conversación. Las copias en paralelo separan el encargo de una segunda nota. En una actualización no se restauran permisos de un solo uso ni se envían tareas automáticamente.

`mac-tryout.m` corresponde a un acceso local opcional que abre la 0.7.2 y ofrece el perfil habitual si está libre. Si hay otra versión abierta, ofrece un perfil separado. Comprueba la firma y la huella de esa copia antes de abrirla. Se mantiene fuera de los instaladores y no es necesario para usar una instalación normal.
