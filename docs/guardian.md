# Guardián de Freevibe

**Uno programa. El otro revisa mientras sigues trabajando.** Deja Codex en tu editor y abre esa misma carpeta en Freevibe. Al guardar, Guardián agrupa los cambios, busca señales de fallos en tu equipo y, si lo autorizas, pide a Claude Code una revisión. Puedes invertir los papeles.

Si Codex ya está en la segunda versión cuando llega la respuesta de Claude, verás qué versión leyó cada uno. Una prueba puede estar en verde porque alguien cambió también el resultado esperado. Guardián contrasta las dos ediciones y, en casos sencillos, muestra un pedido que ahora saldría más caro.

| Quiero… | Dónde | Qué sale del equipo |
| --- | --- | --- |
| Entenderlo o pegar uno o dos cambios | **Guardián → Ver ejemplo**, **Revisar cambios** o **Comparar A y B** | Nada del código pegado. El análisis se hace en el navegador. |
| Recibir avisos gratis al guardar | **Guardián → Vigilar esta carpeta** en el proyecto | La app usa el servidor local de Freevibe. No llama a ningún modelo. |
| Que una IA revise automáticamente a otra | **Conectar dos agentes → Autorizar y empezar** | Se comparten nombres de archivo, líneas editadas y el objetivo con la cuenta del revisor. Puede haber cargos. |
| Pedir una sola opinión | En vigilancia local, **Preparar revisión** y después **Confirmar y enviar** | Se envía el texto que has visto a la cuenta elegida. Puede haber cargos. |
| Contrastar dos soluciones para la misma tarea | **Equipo → Comparar soluciones** | Tras confirmar se envía el archivo elegido completo y la tarea a ambas cuentas. Puede haber cargos en las dos. |


## Pruébalo en un minuto

Desde la raíz de esta copia compilada, ejecuta `node bin/freevibe.cjs web`. Si has editado las fuentes, ejecuta antes `pnpm build`.

1. En Inicio, abre **Probar gratis** en la tarjeta de Guardián. Puedes acceder desde el menú lateral. Pulsa **Ver cómo funciona**, cambia los papeles con la flecha o avanza directamente a un paso. Los dos agentes del ejemplo son simulados.

2. Compara los pedidos de **49,99 €**, **50,00 €** y **50,01 €**. Solo el central cambia de precio. Con `>= 50` el envío cuesta 0 €. Con `> 50` cuesta 4,99 €.
3. Pulsa **Probar la corrección**. El ejemplo recupera el signo igual y la expectativa original. Esto solo afecta a la demostración.
4. En **Revisar cambios**, usa **Cargar ejemplo** y pulsa **Analizar en local**. Abre **Comparar tres valores**. En **Probar otro valor** escribe un número con coma o punto decimal, sin separar los miles. Verás el resultado anterior y el nuevo. Comprueba qué prueba cambió y dónde. Ahora puedes pegar tu propio cambio o abrir un archivo `.diff` o `.patch` en UTF-8.

Puedes descargar el reto del ejemplo y la respuesta como imágenes separadas. Para cambios propios, la tarjeta de resumen solo usa recuentos. La vista de revisión que puedes copiar sí contiene nombres de archivos y puede incluir números de tu lógica de negocio.

## Revisión en paralelo

1. Abre la carpeta en la que tu agente **ya está escribiendo**. En Freevibe elige **Guardián → Vigilar una carpeta**. Si estás dentro del proyecto, usa el escudo **Guardián**.
2. Elige a quien programa y pulsa **Conectar dos agentes**. Verifica los dos nombres. Usar la flecha intercambia los papeles. Si falta el revisor, puedes volver al modo local. La detección del ejecutable no garantiza que tengas la sesión iniciada.
3. En **Definir límites para esta tarea** puedes indicar la zona prevista, marcar las pruebas como protegidas y explicar qué debes conservar. Por ejemplo, «el envío es gratis desde 50 €, incluido el límite». El aviso por cambios en las pruebas no prohíbe enviarlas al revisor. La zona prevista no aísla archivos. Usa una carpeta aparte si hay información privada.
4. Escoge **1, 3 o 5 intentos durante 30 minutos**. Revisa qué compartes y pulsa **Autorizar y empezar**. Es una autorización para futuros cambios, sin confirmación por tanda. El límite cuenta intentos, también cancelados y fallidos. No es un límite en euros. Cada CLI puede usar su cuota o facturar aparte.
5. Guarda cambios en tu editor. El servidor comprueba aproximadamente cada dos segundos. Espera cuatro segundos de calma o hasta veinte si sigues guardando, con al menos doce segundos entre envíos. Hay una revisión en curso y solo se conserva la última versión pendiente. Cada solicitud incluye los cambios acumulados desde que activaste la vigilancia. Un paquete idéntico con respuesta disponible no se vuelve a enviar durante esa sesión.
6. Sigue trabajando. **Revisando v1 · v2 en cola** significa que el revisor todavía lee la primera versión y Freevibe ya ha visto otra. Una respuesta anterior se marca como tal. Cuando esté al día, **Preparar corrección** reúne la opinión, las notas pendientes de esta versión y los avisos locales en un borrador de Freevibe. **Copiar para…** te permite pegar ese mismo texto en la herramienta donde programas. Léelo antes de enviarlo.
7. **Pausar revisor** intenta cancelar la consulta en curso e impide nuevos envíos. La comprobación local continúa. **Reanudar envíos** autoriza los intentos restantes. **Dejar de vigilar** olvida la referencia y las notas. Las consultas que hayan llegado al proveedor pueden contar igualmente.

Mantén la pestaña de Freevibe abierta. En una pantalla ancha, **Fijar al lado** deja el chat y Guardián visibles a la vez. **Ampliar** recupera la ventana sin perder las notas. Puedes cambiar de proyecto y volver a **Equipo**. Allí se ordenan las solicitudes de respuesta, avisos y revisiones. Filtra por tarea, carpeta o agente y usa **Pausar todos los revisores** si lo necesitas. El atajo `⌘ K` o `Ctrl K` busca proyectos, conversaciones cargadas y acciones.

El revisor automático se suspende si pierde la sesión o si pasan 90 segundos sin comunicación de esta pestaña. Una pestaña en segundo plano puede quedarse sin tiempo. Si se agotan los intentos o pasan 30 minutos, solo siguen las comprobaciones locales. Detén la vigilancia y empieza otra para autorizar un lote nuevo. Un fallo de la CLI pausa los envíos. Los parches recortados, con archivos inaccesibles, fuera del alcance indicado o con datos que se han ocultado se quedan en local. Si la cobertura de la carpeta es parcial por otros archivos excluidos o por las comprobaciones de sintaxis disponibles, el revisor sí puede recibir los cambios legibles con una advertencia de muestra parcial. Las reglas de detección de datos privados no son infalibles.

### Si no aparecen los cambios de tu agente

En **Equipo → Ver copias Git**, busca su rama o el nombre de la carpeta. La etiqueta **Actual** indica la que tienes abierta. Si tu agente trabaja en otra, pulsa **Abrir copia**. Cuando Freevibe pida permiso, revisa la ruta antes de confiar en ella. Activa Guardián en esa carpeta. Cada copia conserva su propia referencia y sus avisos. Puedes vigilar varias y alternar entre ellas.

La lista comprueba la raíz del proyecto y hasta 48 entradas de Git con enlaces en ambos sentidos. También indica las copias sin rama. Solo lee metadatos locales al abrir el selector. No ejecuta Git ni crea, mueve o elimina copias. Si usas un subdirectorio, un clon aparte, un repositorio con una estructura distinta o una copia que no aparece, abre la carpeta desde el selector normal.

## Modo local y notas en las líneas

1. Desde Inicio elige **Vigilar carpeta**. Selecciona la misma carpeta que esté editando Codex, Claude Code o tu editor. Si ya tienes un proyecto abierto, entra en **Guardián** desde allí.
2. En **Definir límites para esta tarea**, escribe por ejemplo `src/cesta` y activa **Avisarme de cualquier cambio en las pruebas**. Ambas opciones son voluntarias. La ruta es relativa, con barras normales y sin comodines. Guardián lee también el resto del código compatible para poder detectar ediciones fuera de esa ruta.
3. Pulsa **Vigilar esta carpeta** *antes* del primer cambio. La referencia es el contenido en ese momento, incluidos los cambios locales anteriores. Espera al estado **Vigilando**.
4. Sigue trabajando en esa misma carpeta. Activa **Avisarme si estoy en otra app o pestaña** para recibir avisos cuando estés en el editor. Si tu navegador lo admite, verás las alertas nuevas o recurrentes, las respuestas del revisor y las interrupciones del envío. Las notificaciones omiten las rutas y el código. Al pulsarlas vuelves al proyecto correspondiente. Abre **Ver cambios** para contrastar las líneas con los archivos originales. La actividad conserva hasta doce revisiones con cambios durante la sesión.
5. Comprueba los avisos, ejecuta las pruebas del proyecto por tu cuenta y revisa la diferencia completa antes de aceptar el trabajo. Si deshaces una edición, su aviso desaparece en la siguiente lectura. Detén la vigilancia para establecer una referencia nueva.

El monitor lee archivos. No observa el chat del agente, no atribuye cada edición a una persona ni deduce intenciones. Tampoco impide cambios. Al trabajar en otra copia, en un árbol de trabajo distinto o dentro de un entorno aislado, el monitor de la carpeta original solo ve lo que llegue allí.

En **Ver cambios**, filtra por archivo y pulsa una línea añadida o eliminada para escribir una nota. Guárdala con `⌘ Enter` o `Ctrl Enter`. Puedes resolverla, reabrirla o editarla. Pasa al borrador las notas pendientes de la versión actual. Las antiguas quedan fuera. El resumen de solicitud de cambios es Markdown para copiar. No crea una rama ni publica nada.

**Actividad reciente** reúne hasta doce versiones observadas, sin guardar ahí fragmentos ni respuestas. Agrupa los avisos por archivo y tipo. Marca los que vuelven después de una lectura completa sin esa señal. Que desaparezca un aviso no demuestra que la corrección funcione. Comprueba los casos afectados.

## Conectar el revisor con tu plan

En **Conectar dos agentes**, deja marcada **Solo con mi plan**. Pulsa **Ver cuenta** si necesitas iniciar sesión en el programa oficial. **Volver a Guardián** recupera los papeles, la carpeta, el objetivo y el límite. Aún tienes que autorizar el inicio. La sesión del autor se gestiona en su editor.

Freevibe comprueba la cuenta del revisor al empezar y antes de cada envío automático. Si falta la sesión, se detecta otra facturación o no puede verificarse el acceso, la revisión no sale y esa comprobación no descuenta un intento. Con la opción marcada no hay sustitución por una API. Los límites y los extras de tu plan se siguen aplicando. Si desmarcas la casilla, permites usar la configuración de facturación de la herramienta, que puede incluir una clave de API. La elección solo se aplica a esa vigilancia. Cada revisión manual o comparación vuelve a proteger el envío con una casilla marcada junto a la vista previa. Al comparar dos soluciones, se comprueban las dos cuentas antes de enviar el archivo a cualquiera de ellas. Si falla la comprobación, abre **Mis cuentas**, inicia sesión y prepara una nueva vista previa.

## Cuánto queda antes de pedir otra revisión

En **Equipo → Ver límites** puedes ver el tiempo de renovación y los porcentajes de Codex o Claude que comunique el programa. Una cuota de sesión al 0 % puede impedir una consulta aunque queden días de cuota semanal. Cambiar de cuenta en **Mis cuentas** no cambia el revisor de una vigilancia activa. Pausa el revisor si quieres seguir solo con los avisos locales. La [guía de cuentas y consumo](cuentas.md) explica qué herramientas figuran en el historial.

## Dos propuestas a ciegas

Desde **Guardián → Comparar A y B** puedes probar un caso ya preparado o pegar dos parches. Cada uno se revisa por separado en tu navegador. No se asigna un ganador por el número de avisos.

Desde **Equipo → Probar ejemplo** puedes ver el resultado del caso de muestra. Para trabajar sobre un proyecto real, ábrelo y selecciona **Comparar soluciones** en su fila de Equipo.

1. Elige un archivo y escribe una tarea concreta. Se admiten archivos de texto compatibles de hasta 8.000 unidades UTF-16 y 200 líneas de hasta 360 caracteres, con nombres simples y sin secretos detectados. No todos los archivos son elegibles.
2. Revisa el texto completo. Puedes activar **Comparar a ciegas** antes de recibir las respuestas. **Autorizar 2 consultas** inicia en paralelo dos procesos independientes, uno por herramienta, con el mismo texto. La vista previa caduca tras dos minutos y la versión se vuelve a comprobar.
3. Lee cada propuesta, sus líneas y los avisos locales. Se aceptan entre uno y doce reemplazos concretos, únicos y sin solaparse. Una respuesta inválida no impide usar la otra. Ocultar los nombres cambia la presentación y el orden. El contenido puede dar pistas sobre el autor.
4. Elige **Descargar .diff** o **Pasar al borrador**. El original se comprueba de nuevo antes de entregar el parche. Los resultados del servidor caducan diez minutos después de lanzar las consultas. Las propuestas no se aplican al disco automáticamente.

## Una segunda opinión manual


Si eliges a Codex como autor, Freevibe te propone Claude Code como revisor y viceversa. Si eliges cualquier editor, puedes escoger tú el revisor. La selección indica cómo prefieres revisar. No inicia una sesión de escritura.

- Puedes indicar qué comportamiento quieres conservar. Por ejemplo, «el envío es gratis desde 50 €, incluido el límite».
- **Preparar para copiar** deja el texto listo para leerlo y pegarlo donde tú elijas. En la pantalla de parches, las instrucciones parten de los avisos y no incluyen el parche completo.
- En la vigilancia de una carpeta, la vista previa puede incluir tu objetivo, rutas y fragmentos de código. Lee todo, aunque Freevibe haya ocultado posibles secretos. Los filtros pueden fallar. Cancela si aparece información privada.
- El envío directo requiere que el servidor permita comandos web y que la herramienta elegida esté instalada, sea compatible y tenga la sesión iniciada. Freevibe busca los ejecutables en ubicaciones concretas, entre ellas `~/.local/bin`, `/opt/homebrew/bin` y `/usr/local/bin` en macOS. Una instalación solo en el editor podría no aparecer.
- En este modo, solo **Confirmar y enviar** invoca el revisor seleccionado. La vista previa se puede usar una vez y caduca a los dos minutos. Si la lectura del proyecto cambia antes del envío, vuelve a preparar el texto. Una opinión ya recibida puede quedar desactualizada.
- El revisor se inicia con el texto por entrada estándar en una carpeta temporal aparte, con herramientas restringidas y sin pasar claves de API del entorno. Puede acceder a su propia cuenta e infraestructura. **Se pueden consumir créditos o cuota del proveedor**. El presupuesto de Freevibe no controla la facturación de otra aplicación.
- El resultado es una opinión. Comprueba las recomendaciones y cualquier borrador antes de enviarlo. La revisión no aplica correcciones al proyecto.

La configuración de las dos llamadas está en `src/guardian/reviewer.ts`. Consulta las opciones de [Codex en modo no interactivo](https://developers.openai.com/codex/noninteractive/), la [referencia de Codex](https://developers.openai.com/codex/cli/reference/) y la [referencia de Claude Code](https://code.claude.com/docs/en/cli-reference) antes de actualizar la integración.

## Terminal

En los ejemplos siguientes, `freevibe` designa la compilación con Guardián. Para usar esta copia desde otra carpeta sustituye `freevibe` por `node /ruta/a/freevibe-v04/bin/freevibe.cjs`.

```sh
# Desde la carpeta a vigilar. Detén el monitor con Ctrl+C.
freevibe guardian --scope src --freeze-tests
freevibe guardian --json

# En lugar de vigilar, revisa un parche concreto.
git diff --no-ext-diff --no-color | freevibe guardian --diff
git diff --cached --no-ext-diff --no-color | freevibe guardian --diff --json
freevibe guardian --diff < cambio.patch

# Un caso reproducible sin llamar a Git ni a un modelo.
printf '%s\n' '-return precio >= 50 ? 0 : 4.99;' '+return precio>50?0:4.99;' | freevibe guardian --diff --json
```

El último ejemplo produce un aviso de límite y sale con código 1. Para `--diff`, 0 significa sin avisos en el texto revisado, 1 indica hallazgos y 2 indica entrada no válida, vacía o parcial, incluso si hay hallazgos. El JSON de una revisión parcial incluye `partial` y `gaps`. Sin `--diff`, el monitor imprime una línea JSON cuando cambia el informe. La CLI de Guardián nunca inicia revisores externos.

`git diff` muestra cambios de archivos registrados aún sin preparar. `--cached` muestra los preparados. Comprueba también los archivos nuevos sin registrar.

## Alcance del análisis

| Entrada | Qué se comprueba | Límites |
| --- | --- | --- |
| Parche | Diferencias unificadas y fragmentos de líneas `-` y `+`. El analizador trata las rutas como etiquetas y el código como texto. | Hasta 240.000 unidades UTF-16, 6.000 líneas, 2.048 caracteres por línea y 80 avisos. Divide entradas grandes por archivos y conserva las cabeceras de cada bloque. |
| Carpeta | Archivos de código y configuración admitidos en `src/guardian/snapshot.ts`. Se omiten, entre otros, archivos ocultos, dependencias, directorios de compilación, enlaces y nombres que parecen contener secretos. | Hasta 24.000 entradas, 3.000 archivos, 192 KiB por archivo y 12 MiB en total. Cada informe detalla hasta 100 archivos modificados y limita las comprobaciones de sintaxis a 12. |
| Vigilancia web | Compara con la referencia mientras el proyecto permanece abierto. El navegador puede aplazar las lecturas en segundo plano. | Lecturas cada 4 s aproximadamente. La sesión caduca tras 15 minutos sin actividad. La CLI consulta cada 2,5 s. Se pueden perder ediciones intermedias. |
| Segunda opinión | La vista previa muestra el texto que se enviaría, con una muestra del cambio. | Muestra de hasta 14.000 caracteres, objetivo de hasta 360 caracteres. El proceso de revisión tiene un límite de 105 s y su respuesta de 32.000 caracteres. |

El lector reconoce las rutas con tildes que Git escribe como secuencias de bytes en octal. Si una ruta contiene caracteres de control o de dirección de texto, los hace visibles y avisa de que la revisión es parcial. Una cabecera sin cambios de texto también se marca como incompleta, incluso si hay otros archivos completos en el mismo parche.

Un aviso de revisión parcial indica que faltan datos. Por ejemplo, si el parche es binario, está cortado o tiene líneas demasiado largas, comprueba los originales y prepara otra muestra.

Las reglas buscan señales como pruebas omitidas o debilitadas, expectativas que cambian, comparaciones numéricas, errores silenciados y conflictos sin resolver. En la vigilancia se añaden comprobaciones de sintaxis de JSON y de ciertos archivos JavaScript y TypeScript. La cobertura de TypeScript depende de Node. No se ejecutan los scripts ni la suite del proyecto, ni se verifica todo su sistema de tipos.

Solo se muestra un resultado numérico si se reconocen expresiones simples comparables y existe un valor que da dos resultados diferentes. Esto cubre cambios como `>= 50` a `>50` o `>= 51`, incluso con espacios distintos. Una función con dos ramas idénticas no sirve como contraejemplo. Algunas comparaciones más complejas solo generan una sugerencia de comprobación. La asociación con una prueba requiere que coincidan el nombre de la función, la entrada y ambos resultados en un patrón compatible. No se resuelven importaciones ni se interpreta el programa. Puede haber avisos irrelevantes y errores que pasen inadvertidos.

## Comprobar el cambio en desarrollo

```sh
pnpm build
pnpm typecheck
pnpm lint
pnpm exec vitest run --maxWorkers=1 tests/guardian.test.ts tests/guardian-patch.test.ts tests/guardian-route.test.ts tests/guardian-parallel.test.ts tests/guardian-proposals.test.ts tests/guardian-book.test.ts tests/guardian-worktrees.test.ts tests/challenges.test.ts
pnpm exec playwright test --project=chromium --workers=1 tests/e2e/guardian.spec.ts tests/e2e/guardian-team.spec.ts tests/e2e/proposals.spec.ts tests/e2e/arena.spec.ts
```

Las pruebas de integración usan proyectos temporales y sustitutos locales de las dos herramientas. Verifican el contenido y las condiciones del envío sin consultar a un proveedor real.
