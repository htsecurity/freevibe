# FreeVibe 0.7.2 en Mac

## Prueba manual sin enviar nada

1. En un Mac con Apple Silicon, abre **Freevibe.app** desde Aplicaciones. En la esquina inferior y en Ajustes comprueba **0.7.2**.
2. Elige una carpeta vacía de prueba desde **Crear proyecto**. Para reproducir el recorrido sin contactar con una IA, deja el mensaje sin enviar.
3. En el editor pega una captura de ejemplo con ⌘V. También puedes pulsar el clip o arrastrar un archivo. Abre la miniatura, pulsa Escape y quita la imagen con su cruz. El texto sigue en el cuadro.
4. Pega 12 líneas de texto. Abre el bloque, cambia una línea y elige **Guardar bloque**. También puedes pasarlo al cuadro para editarlo en línea.
5. Pulsa ⌥ Intro. El mensaje queda en **Para después**. Escribe una segunda idea y abre el reloj con ⌥ ↑. Recupera la primera y comprueba que la segunda se ha conservado.
6. Pulsa **Contexto** y **Uso semanal**. Un guion indica que falta el dato. La marca ≈ indica una estimación del texto. Activa **Ocultar cifras** en **Consumo** y vuelve al chat para verificar el efecto.
7. En **Ajustes → General → Vista del chat**, cambia entre **Paso a paso** y **Simplificada**. Cierra y vuelve a abrir para comprobar que se mantiene la elección.

Para actualizar sin perder el acceso al perfil habitual, guarda lo que tengas en curso y cierra la copia anterior antes de arrancar la nueva. Si usabas un perfil separado de prueba, conserva también el acceso con el que lo creaste. Los historiales permanecen separados.

## Ejecución aislada para desarrollo

Prepara el entorno de macOS y genera el paquete siguiendo [las instrucciones de escritorio](README.md). Usa el informe de la instalación limpia para localizar la copia de prueba.

```bash
export FVBASE="$HOME/Library/Caches/FreevibeBuild"
export QA_APP="$(node -p "require(process.env.FVBASE+'/packages/darwin-arm64-check.json').installed")"
export QA_EXPECT_VERSION=0.7.2 QA_LIGHT=1
codesign --verify --deep --strict "$QA_APP"
unset QA_HOME QA_LOCAL_PROFILE QA_ISOLATED_VERSION QA_OCCUPIED QA_LANGUAGE QA_RETINA QA_PROJECT_LOCAL
QA_071=main QA_SCRIPT=desktop/respuesta071.mjs node desktop/qa.mjs
```

La prueba crea un proyecto de reservas con un cliente local simulado. Verifica una respuesta fragmentada, la actividad de las herramientas, la cola y dos indicaciones durante una tarea. No debe mostrar razonamiento privado ni duplicar mensajes. Después de finalizar, copia solo la ruta del perfil temporal que aparece en la primera línea tras «as» en la variable `QA_HOME`. Comprueba la reapertura dos veces con ese mismo perfil.

```bash
QA_071=simple QA_SCRIPT=desktop/reabrir071.mjs node desktop/qa.mjs
QA_071=restore QA_SCRIPT=desktop/reabrir071.mjs node desktop/qa.mjs
```

### Editor, modelos y controles

```bash
unset QA_HOME QA_LOCAL_PROFILE QA_ISOLATED_VERSION QA_OCCUPIED QA_LANGUAGE QA_RETINA QA_PROJECT_LOCAL
for caso in medidores adjuntos teclado07 atajos07 borradores07 perfiles07 multimodal07 rapido07 directas07 visionlocal07
do
  QA_SCRIPT="desktop/$caso.mjs" node desktop/qa.mjs || break
done
QA_SCRIPT=desktop/visionlocal07.mjs QA_PROJECT_LOCAL=1 node desktop/qa.mjs
for caso in sonido frio estados accesible acp codex anterior fallo logo
do
  QA_SCRIPT=desktop/modos.mjs QA_MODE_TEST="$caso" node desktop/qa.mjs || break
done
QA_SCRIPT=desktop/modos.mjs QA_MODE_TEST=tacto QA_LANGUAGE=en node desktop/qa.mjs
```

El arnés crea perfiles desechables con la aplicación oculta, los proveedores de prueba desactivados salvo donde se necesita su catálogo y clientes de protocolo simulados. Cada ejecución comprueba el identificador de versión visible y el título, guarda sus capturas en el perfil y termina su propio proceso. El contador de peticiones externas del navegador debe estar vacío. Los ensayos de `visionlocal07` levantan dos adaptadores de prueba en un único servidor de bucle local aleatorio que se cierra al terminar. Las pruebas no inician sesiones reales ni ejercitan la facturación de ningún servicio.

| Escenario | Comprobación |
|---|---|
| medidores y perfiles07 | Lecturas en curso, renovación, dato ausente, cero confirmado, cambios de proyecto, modelos, respuestas tardías, privacidad y anchos de 390 a 1320 píxeles. |
| adjuntos y teclado07 | PNG, JPEG, WebP, visor, eliminar, duplicados, envío sin texto, selector de ficheros, arrastre y MIME incorrecto. Huellas de los bytes recibidos en la entrada de Claude y en los archivos temporales de Codex. |
| atajos07 y borradores07 | Bloques literales, mención de archivo efectiva, cita, historial, edición de cola, conservación del texto nuevo y recuperación manual después de un error. |
| multimodal07 | Cliente ACP que anuncia imágenes, revocación antes del envío y filtrado de eventos de otra sesión. |
| rapido07 y directas07 | Compatibilidad del destino, fallo de envío, vuelta a la conversación, vista previa vinculada a las imágenes y rechazo al sustituirlas. |
| visionlocal07 | El proceso de escritorio entrega los bytes a servicios locales de prueba compatibles con OpenAI y Anthropic, desde el chat rápido y el proyecto. |
| modos | Identidad visual a 1× y 2×, ratón, teclado, tacto, compatibilidad del cliente, preferencia de sonido, primer clic y movimiento reducido. |

El ensayo de ⌘V inspecciona el menú de edición y el menú contextual del paquete Electron. Genera eventos de teclado y de pegado con imágenes sintéticas dentro del editor y simula la inserción predeterminada de texto solo si nadie la cancela. No lee ni cambia el portapapeles general. Queda fuera del ensayo la entrega física de una captura desde el portapapeles de macOS.

Para comprobar perfiles, crea en una **copia de prueba** de la 0.6.2 un perfil con `QA_LOCAL_PROFILE=1 QA_SCRIPT=desktop/modos.mjs QA_MODE_TEST=silenciar QA_EXPECT_VERSION=0.6.2`. Vuelve a abrir exclusivamente ese perfil desechable bajo 0.7.0 mediante `QA_HOME`, `QA_LOCAL_PROFILE=1` y `QA_MODE_TEST=reinicio`. El caso separado usa la 0.7 en ambos arranques y `QA_ISOLATED_VERSION=1`. Añade `QA_OCCUPIED=1` solo en el primero. Comprueba el mismo puerto de origen en el segundo, el proyecto, la preferencia de silencio y la ausencia de contacto con el puerto ocupado.

## Referencias de diseño

Se estudió el [repositorio T3 Code](https://github.com/pingdotgg/t3code) en la revisión [808c5956](https://github.com/pingdotgg/t3code/tree/808c5956bc82cc9cd89dd8310eb30483fc3ff3b7/apps/web/src). La implementación de FreeVibe es propia. Se contrastaron el [editor](https://github.com/pingdotgg/t3code/blob/808c5956bc82cc9cd89dd8310eb30483fc3ff3b7/apps/web/src/components/chat/ChatComposer.tsx), sus [archivos adjuntos](https://github.com/pingdotgg/t3code/blob/808c5956bc82cc9cd89dd8310eb30483fc3ff3b7/apps/web/src/components/chat/composerAttachmentFiles.ts), el [historial](https://github.com/pingdotgg/t3code/blob/808c5956bc82cc9cd89dd8310eb30483fc3ff3b7/apps/web/src/components/chat/composerPromptHistory.ts), los [borradores](https://github.com/pingdotgg/t3code/blob/808c5956bc82cc9cd89dd8310eb30483fc3ff3b7/apps/web/src/composerDraftStore.ts) y la [lógica de envío](https://github.com/pingdotgg/t3code/blob/808c5956bc82cc9cd89dd8310eb30483fc3ff3b7/apps/web/src/composer-logic.ts). No se ejecutó el proyecto de referencia.

La integración utiliza las capacidades documentadas para [imágenes en Codex CLI](https://developers.openai.com/codex/cli/reference/), [visión en Anthropic](https://platform.claude.com/docs/en/build-with-claude/vision), [contenido en ACP](https://agentclientprotocol.com/protocol/content), [visión en Ollama](https://docs.ollama.com/capabilities/vision) y [datos de contexto en Claude Code](https://code.claude.com/docs/en/statusline). La presencia de un dato concreto varía según modelo, cliente y cuenta.

## Arena en la 0.7.2

1. Abre Arena y busca «premium». Comprueba que se muestran solo modelos compatibles de API con precio de salida superior a 3 USD por millón de tokens.
2. Activa las herramientas locales y abre Mis cuentas con sesiones de prueba de Claude Code y Codex. Elige un modelo, cambia de filtro y añade un segundo participante.
3. Verifica que la confirmación distingue la cuota del plan del gasto de API. Cancela y comprueba que no hay trabajo iniciado.
4. Con clientes simulados, inicia una comparación. Revisa las dos copias, vota y comprueba que los nombres aparecen después del voto.
