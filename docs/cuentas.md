# Tus cuentas y tu consumo

**Para probarlo sin cuenta**, abre **Plantillas sin cuenta**. Elige Reservas, marca las 18:00 como ocupadas y deja las 19:00 libres. Descarga el HTML, ábrelo y reserva las 19:00. Guarda una copia si quieres conservar esa reserva. Es una página local, sin calendario compartido entre dispositivos. También puedes crear una ruleta, una cuenta compartida o un temporizador.

**Para trabajar con una suscripción**, abre **Mis cuentas** en la aplicación local. La sesión de ChatGPT se usa a través de Codex y la de Claude a través de Claude Code. Las respuestas consumen tokens y cuentan para tu plan. Revisa los límites y los extras que hayas activado con el proveedor. En este modo Freevibe no envía la consulta a OpenRouter.

## Empezar en el escritorio

1. **Abre Freevibe.** En Mac, abre el DMG y arrastra la app a Aplicaciones. En Windows x64, abre el instalador EXE y sigue el asistente. Para abrir Freevibe basta el icono. Tu ordenador puede avisarte si usas una compilación de pruebas sin firma de distribución.
2. **Abre o crea una carpeta.** Revisa la ubicación y confirma que confías en ella. Si quieres practicar, crea una carpeta vacía. La guía **Tu primera app** se puede volver a abrir.
3. **Pulsa Elegir mi IA.** Si falta Claude Code o Codex en Mac con chip de Apple o Windows x64, pulsa **Instalar** o consulta la guía oficial. La instalación requiere internet. Si ya tienes el cliente, pulsa **Comprobar**. Iniciar sesión es un paso independiente que gestiona el proveedor. Al volver al chat se conserva tu petición.
4. **Prueba una tarea concreta.** «Hazme una página para ver qué pista está libre. La pista Norte está ocupada a las seis y libre a las siete de la tarde. Guárdala en horario.html». Empieza con **Preguntar**. Antes de aceptar una acción, lee qué herramienta quiere usar y qué tocará.
5. **Comprueba el resultado.** Si hay un archivo, pulsa **Ver archivo** y **Ver diseño** cuando esté disponible. La vista previa muestra el diseño con los scripts desactivados. Si la IA dice «Listo» y no hay cambios, pídele que guarde el archivo y compruebe que existe. Al reabrir el chat, Freevibe puede mostrar la copia actual de ese archivo si falta el cambio histórico.

### Qué incluye cada conexión

| Opción en la carpeta | Qué necesitas | Qué conviene comprobar |
| --- | --- | --- |
| Codex | [Cliente de Codex](https://developers.openai.com/codex/auth/) con acceso de ChatGPT compatible | Los modos de razonamiento y velocidad disponibles dependen del modelo. |
| Claude Code | [Cliente de Claude Code](https://code.claude.com/docs/en/setup) con acceso de Claude compatible | Algunas funciones requieren un plan específico o consumen más cuota. |
| Gemini | [Google Antigravity](https://antigravity.google/docs/ide/extensions/acp/) con sesión de Google | Los modelos proceden del cliente oficial. La API de Gemini se configura aparte. |
| Grok | [Grok Build](https://docs.grok.com/build/overview) con sesión propia | Revisa sus permisos. La API de xAI se configura aparte. |
| OpenCode | Cliente compatible y [proveedor configurado en OpenCode](https://opencode.ai/docs/cli/providers/) | Detectar el cliente no acredita una suscripción. El plan Go puede usar saldo tras agotar la cuota si habilitaste esa [opción](https://opencode.ai/docs/console/go). |
| Muse | [Muse Code](https://dev.meta.ai/docs/muse-code/auth) compatible con ACP, sesión y [cuota verificable](https://dev.meta.ai/docs/muse-code/subscriptions) | Integración experimental. Si el cliente da prioridad a una clave de API o no comunica la cuota, la ruta de suscripción no se habilita. |
| Elegir modelo | Un modelo local, gratuito disponible o proveedor de API configurado, como OpenRouter | Los modelos locales requieren un motor en tu equipo. Los gratuitos tienen límites. Las claves de API pueden generar cargos separados. |

Los clientes de programación pueden tener permisos propios. En especial, Grok Build, Antigravity, OpenCode y Muse pueden realizar acciones sin pedir autorización en Freevibe. Usa una carpeta de prueba si aún no conoces sus ajustes. Para ver cómo se comprueba la instalación, consulta [Clientes de escritorio](../desktop/CLIENTS.md).

## Chat directo de Mis cuentas

1. Abre **Mis cuentas** en Freevibe y elige Claude Code o Codex. Si desarrollas desde el repositorio, también puedes abrir la versión web local desde la copia compilada con `node bin/freevibe.cjs web`.
2. Freevibe comprueba cómo has iniciado sesión con el programa oficial. Si está instalado y falta la sesión, puedes iniciar el acceso desde aquí. El proceso de identificación lo gestiona la propia herramienta. También puedes usar `codex login` y elegir ChatGPT, o `claude auth login --claudeai`. Vuelve y pulsa **Comprobar**.
3. Haz una pregunta o pide un documento HTML. En **Mis cuentas** desde un proyecto abierto puedes seleccionar un archivo de texto pequeño y pedir una propuesta. Revisa los adjuntos, el destinatario y los mensajes anteriores antes de confirmar. Para una pregunta sencilla sin contexto, el botón de envío es la confirmación.
4. Si necesitas una segunda opinión, pulsa **Pedir revisión**. La respuesta se convierte en un borrador para la otra herramienta. Revísalo y decide si enviarlo. Las propuestas se comprueban localmente y puedes descargarlas sin sobrescribir el proyecto.

**Otra facturación** significa que el programa indica una clave, un acceso de consola o un proveedor alternativo. **Sin verificar** significa que no ha sido posible reconocer el tipo de acceso. El chat directo bloquea ambos casos sin reenviar la petición. Si ves **Desactivado**, consulta **Ajustes → Agente** antes de decidir si quieres permitir comandos web. En macOS y Linux se buscan ejecutables en `~/.local/bin`, `/opt/homebrew/bin`, `/usr/local/bin` y `/usr/bin`. En Windows se buscan ejecutables nativos en `~/.local/bin`. Otras instalaciones pueden requerir el cliente oficial en una de esas ubicaciones.

**Guardián → Conectar dos agentes** verifica también el plan del revisor cuando dejas marcada **Solo con mi plan**. Puedes abrir **Ver cuenta**, iniciar sesión y volver a la configuración pendiente. En la revisión manual y al comparar dos soluciones, la comprobación está activada al abrir cada vista previa. Si una cuenta falla, la comparación se detiene antes de enviar el archivo a cualquiera de las dos. El chat normal y la Arena tienen su propia configuración de facturación.

## Elige quién trabaja en tu proyecto

1. Abre una carpeta en la aplicación local. En el chat del proyecto, pulsa **Elegir mi IA** o el nombre del agente activo junto al cuadro de mensaje.
2. Elige **Claude** o **Codex** y pulsa **Elegir modelo**. Elige un modelo o **Predeterminado**. El programa instalado indica qué opciones ofrece tu cuenta.
3. Arrastra **Razonamiento** o **Velocidad**, toca el nombre de un nivel o usa las flechas. **Inicio** y **Fin** van a los extremos. Pulsa **Aplicar** para guardar la elección. Usa **Cancelar** o **Esc** para descartarla.
4. Pulsa **Permisos** para elegir cómo trabajará el agente. Escribe la tarea y envíala. Abre **Consumo** para revisar la cuota y usa **Volver al proyecto** para continuar.

**Razonamiento y velocidad**

- **Auto** deja la decisión al programa. Los niveles altos pueden requerir más tiempo y cuota. En un modelo compatible, **Persistente** permite a Codex continuar una tarea larga sin el límite de tiempo habitual de Freevibe. Deja abierto el servidor local y usa **Parar** para interrumpir. Siguen vigentes los permisos y los límites del proveedor. Al cerrar el servidor se interrumpe el trabajo.
- **Estándar** es la velocidad inicial. **Rápida** y **Ultrarrápida** dependen del modelo y pueden consumir más cuota. Claude requiere créditos aparte para su modo rápido. El botón **Aplicar con coste extra** avisa antes de seleccionarlo.
- Al cambiar de modelo se restablecen el razonamiento automático y la velocidad estándar. Al cambiar de agente o conversación se descartan las opciones de consumo especial, como Persistente, velocidad extra, Ultracode y Advisor. Comprueba el nivel activo antes de enviar.
- **Ultracode**, si tu Claude lo admite, permite repartir trabajo entre subagentes. En clientes recientes se activa aparte del razonamiento. En versiones anteriores compatibles también solicita el nivel extra alto. Que esté activado significa que Claude puede usarlo. El panel solo muestra ramas confirmadas por los eventos recibidos.
- **Advisor** permite a Claude consultar a otro modelo para una decisión difícil si tu cliente lo admite. La opción activa no acredita que se haya hecho una consulta. Tanto Advisor como Ultracode pueden consumir cuota adicional.

**Permisos por agente y conversación**

- **Preguntar** permite revisar los cambios. **Solo lectura** sirve para planificar. **Aceptar ediciones** permite escribir sin aprobar cada archivo y puede seguir pidiendo permiso para comandos.
- Con un modelo gestionado por Freevibe, abre **Preguntar → Auto** para permitir ediciones y algunas comprobaciones. En tu equipo se sigue pidiendo autorización para probar después de editar. Para salir, pulsa **Auto → Preguntar**. Este control cambia los permisos. El razonamiento se configura en el selector del modelo.
- Claude Code ofrece **Auto de Claude** si la cuenta y el modelo son compatibles y **Denegar si requiere permiso** para omitir acciones que necesitan aprobación. Codex ofrece **Solo el proyecto** y **Revisión automática**.
- **Acceso total** exige pulsar **Activar acceso total**. El agente podrá ejecutar comandos, conectarse a la red y modificar archivos fuera del proyecto sin preguntar. Freevibe no puede deshacer las ediciones realizadas directamente por los programas. Usa este modo solo en carpetas de confianza. Cambiar de conversación o recargar la pestaña restablece los permisos.

Al enviar, la cuenta elegida recibe el contexto de la conversación y los archivos que consulte. Una tarea con varios pasos puede consumir varias consultas. Puedes cambiar de agente para la siguiente tarea sin perder la conversación.

Puedes cerrar las aplicaciones de Claude y Codex. Freevibe utiliza en segundo plano los programas oficiales de línea de comandos instalados en este equipo. Si falta una sesión, abre **Mis cuentas**. Cuando Freevibe no puede verificar el plan, detiene el envío sin cambiar a otra cuenta ni a una clave de API. La opción **Freevibe** conserva su configuración de modelos y facturación. Los ejemplos HTML sin conexión solo sirven para practicar.

## Probar dos ideas sin pisar el original

En el chat de la carpeta, pulsa **En paralelo**. Elige dos o tres propuestas. Puedes enviar la misma petición a todos o marcar **Dar a cada IA una tarea distinta**. Cada ejecución usa la cuota o saldo de su cuenta. Se admiten Claude Code, Codex y modelos de Freevibe con edición controlada. Grok, Antigravity, OpenCode y Muse quedan en el chat normal porque pueden escribir directamente y Freevibe no puede garantizar el aislamiento de cada copia.

Se copian hasta 600 archivos de texto compatibles y 4 MiB en total. Se omiten enlaces y archivos privados reconocidos. Comprueba el contenido antes de empezar. Cada chat trabaja en su copia, sin comandos ni MCP, y pide permiso para editar. Puedes detener una propuesta desde su chat y volver a las otras en la barra lateral.

Abre **Revisar cambios** para decidir qué conservar. Si dos propuestas crean el mismo archivo de texto nuevo, compara los dos diseños. Cuando aparezca **Guardar como copia**, conserva una segunda versión con otro nombre sin reemplazar el archivo original. Si el cambio no puede incorporarse con seguridad, revisa las diferencias.

**En paralelo** genera propuestas separadas. En **Arena** votas antes de descubrir qué modelo dio cada respuesta. Para que un segundo agente supervise lo que guarda el primero mientras trabaja, usa **Guardián → Vigilar esta carpeta**.

## Cómo saber cuánto queda

En **Consumo → Límites**, el color representa la cuota que te queda de cada herramienta. La raya marca el porcentaje de tiempo hasta la renovación. Si queda el 42 % de cuota para el 89 % del tiempo, vas más rápido que a un ritmo uniforme. Puedes alternar **Restante** y **Usado**. Una cuota agotada marca 0 %. Un guion indica que el dato falta o ha vencido. El panel nunca deduce un 100 % tras un reinicio. **Ver ejemplo** usa datos simulados sin iniciar ninguna consulta al proveedor.

- **Codex** ofrece una consulta de cuenta mediante `account/rateLimits/read` en [Codex App Server](https://github.com/openai/codex/blob/main/codex-rs/app-server/README.md). La comprobación no crea conversaciones ni envía peticiones al modelo. Algunas cuentas devuelven una única ventana semanal. Las lecturas se reutilizan hasta 90 segundos o hasta la renovación, lo que suceda antes.
- **Claude Code** comunica el uso mediante `/usage`. La lectura puede tardar unos segundos. Verás el porcentaje usado y disponible de la semana, los límites por modelo y la sesión de cinco horas cuando estén presentes. El total semanal ya incluye los modelos. Si falta la sesión, el panel lo indica sin calcular un porcentaje. Si tu versión no facilita el informe, en macOS o Linux puedes usar **Enlazar los límites de Claude Code → Ver comando** para recoger la lectura de la [barra de estado](https://code.claude.com/docs/en/statusline) en esa sesión.
- **Gemini** usa el [informe de Antigravity](https://antigravity.google/docs/cli/commands/usage/) para mostrar grupos de modelos y renovaciones si los comunica tu versión. **Grok** usa la lectura del cliente si está disponible y enlaza al [panel oficial de uso](https://grok.com/dashboard/usage).
- **Muse** muestra ventanas de cinco horas o de una semana cuando el cliente las comunica. **OpenCode** remite al proveedor. Los guiones indican que no hay una cifra disponible. Para compartir la pantalla, pulsa **Ocultar cifras**.
- Con la pantalla **Consumo** visible, Freevibe actualiza la sección elegida cada dos minutos. Las secciones **Tokens** y **Coste** solo leen contadores locales. Después de 15 minutos sin datos nuevos, verás la fecha de la última lectura. La información de Claude es local al equipo y al perfil de Freevibe. Si cambias la cuenta utilizada, espera una nueva lectura. Los informes pueden variar según el plan, la versión y los tipos de límite disponibles.
- **Tokens** muestra las entradas y salidas comunicadas durante las últimas 24 horas, 7 días o 30 días. La entrada incluye los tokens recuperados de la caché una sola vez. **Coste** usa la referencia que comunica Claude o las tarifas de modelos conocidas en Freevibe, en USD. Un guion indica que falta el precio. No se asigna un importe ficticio a los tokens de Codex. Estos valores no acreditan un cargo ni incluyen el precio de la suscripción.
- El historial cubre solo las respuestas que informan de uso en **Mis cuentas**, las tareas de proyecto con Claude o Codex, las revisiones de **Guardián**, **Comparar soluciones** y la pasarela de Freevibe. En cada herramienta se indica qué parte del total corresponde a las revisiones y propuestas. Incluye los procesos que compartan el mismo directorio de uso. No consulta los historiales de los editores. No incluye los intentos sin información de tokens ni los mensajes enviados por otras aplicaciones.

Si has consultado **Consumo** y la lectura de tu herramienta deja un 15 % o menos, **Mis cuentas** muestra un aviso durante los primeros 15 minutos de esa lectura o hasta el reinicio. Si la otra cuenta está lista y libre, **Seguir en** copia solo el texto de un borrador, sin adjuntos ni historial. El original se conserva. No se envía ningún mensaje al cambiar.

## Límites del chat directo

Cada turno abre el ejecutable en una carpeta temporal vacía. El programa recibe únicamente el mensaje preparado por Freevibe, con las herramientas de edición y ejecución desactivadas. Puedes incluir hasta dos intercambios anteriores. El borrador y la conversación están en la pestaña y se pierden al recargar. El servicio elegido aplica sus propias condiciones de uso y retención.

Los contadores de las respuestas directas, las tareas con cuenta, las revisiones y las propuestas se escriben en `~/.freevibe/usage/direct-AAAA-MM-DD.jsonl`. Incluyen el nombre de la herramienta, la hora, números de tokens, una marca si se trata de una revisión o propuesta y el valor de referencia si existe. Al registrar nuevos turnos se retiran los días anteriores a la ventana de 30 días. Las dos últimas lecturas de Claude están en `claude-session.json` y `claude-week.json` en ese mismo directorio. La barra recibe el JSON de estado por la entrada estándar y solo conserva porcentajes, duración y fechas. No se guarda identidad, texto, claves ni historial de mensajes en estos contadores. Con `FREEVIBE_HOME` se utiliza la carpeta de ese perfil.

La vigilancia de [Guardián](guardian.md), las comparaciones de dos propuestas, el agente normal y la Arena tienen flujos y permisos propios. Antes de autorizar una revisión externa, comprueba los avisos de cuota de la herramienta. Para vigilar gratis, elige la revisión local. Un HTML propuesto por una IA puede ejecutar código si lo abres fuera de Freevibe. Revísalo antes de usarlo.

Consulta la [autenticación de Codex](https://developers.openai.com/codex/auth/) y la [configuración de Claude Code](https://code.claude.com/docs/en/setup).
