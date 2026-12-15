# Clientes de programación en Freevibe Desktop

En el chat de una carpeta, **Elegir mi IA** abre los clientes disponibles. Si falta Claude Code o Codex en macOS Apple Silicon o Windows x64, Freevibe ofrece el botón de instalación y la guía oficial. La instalación necesita conexión a internet. Las demás arquitecturas y la interfaz web remiten a la guía del proveedor. Una sesión en la app de chat por sí sola puede ser insuficiente.

El botón de instalación, la comprobación de cuenta y el envío de la tarea son tres decisiones distintas. Al terminar la instalación se vuelve a comprobar el estado del cliente. El proveedor gestiona el acceso y la cuota. El usuario decide si inicia sesión y cuándo envía el mensaje. El borrador se mantiene en el chat.

## Origen y contenido

El catálogo de `desktop/app/client-catalog.cjs` fija versión, plataforma, número de bytes y SHA-256. Las solicitudes se inician desde una pulsación de usuario en la ventana principal en una vista permitida. El proceso de escritorio construye la URL y la ruta. Rechaza un origen distinto, material incompleto, contenido alterado y rutas preexistentes. Se usa HTTPS sin scripts de instalación. Para los recursos de GitHub se admite una redirección al host de distribución de versiones.

| Cliente | macOS arm64 | Windows x64 | Comprobación de procedencia |
| --- | ---: | ---: | --- |
| Claude Code 2.1.345 | 317 745 840 bytes | 307 703 968 bytes | [Manifiesto de Anthropic](https://downloads.claude.ai/claude-code-releases/2.1.345/manifest.json) y [firma separada](https://downloads.claude.ai/claude-code-releases/2.1.345/manifest.json.sig) |
| Codex 0.177.4 | 170 807 262 bytes | 201 811 489 bytes | [Versión oficial de OpenAI](https://github.com/openai/codex/releases/tag/rust-v0.177.4) y atributo `digest` de cada paquete |

El manifiesto de Claude Code usado para esta compilación se verificó con la huella `31DD DE24 DDFA B679 F42D 7BD2 BAA9 29FF 1A7E CACE`. El cliente de Codex incluye herramientas auxiliares. Se aceptan exclusivamente los archivos de [la estructura de paquetes v1](https://github.com/openai/codex/blob/rust-v0.177.4/scripts/codex_package/layout.py) para la plataforma elegida. Hay límites de tamaño y se ignoran los modos de permisos del archivo comprimido. También se comprueba la firma local del ejecutable de entrada en Mac con `codesign --verify --strict`. El instalador de clientes en Windows comprueba tamaño e integridad SHA-256. La firma de distribución de Freevibe se verifica por separado.

## Conservación de la instalación personal

El descubrimiento conserva las ubicaciones habituales y comprueba también estas carpetas privadas.

* En Mac se usa `~/Library/Application Support/Freevibe/Clients/<cliente>/current/bin`.
* En Windows se usa `%LOCALAPPDATA%\Freevibe\Clients\<cliente>\current\bin`.

El botón descarga en una carpeta temporal del mismo usuario. El directorio final se reserva en exclusiva una vez completadas las comprobaciones. Se descarta el contenido provisional si se cancela antes de publicar la carpeta. Una instalación ya presente requiere revisión manual si deja de funcionar. No se modifica la variable de entorno PATH.

## Verificación sin cuentas personales

Desde el repositorio, `node --test desktop/check-clients.mjs` prueba el catálogo y el instalador con entradas sintéticas. `pnpm exec vitest run tests/direct-install.test.ts` comprueba la búsqueda de clientes. Después de preparar el paquete de Mac, `node desktop/instalacion-aislada.mjs` crea una copia desechable y sustituye la descarga y el verificador de firma del cliente de muestra. Prueba la interfaz, el puente nativo, la cancelación, el rechazo de alteraciones y la detección posterior. La comprobación de SHA-256 sigue activa. Se impiden el inicio de sesión y el envío de mensajes en el ensayo. La prueba no descarga los ejecutables de los proveedores.

Para renovar el catálogo, consulta las [instrucciones de Anthropic](https://code.claude.com/docs/en/setup) y la [versión correspondiente de OpenAI](https://github.com/openai/codex/releases). Verifica la firma del manifiesto con la clave publicada por Anthropic. Para Codex revisa el nombre, tamaño, SHA-256 y estructura del paquete de cada destino. Actualiza en conjunto el catálogo y la matriz de pruebas. Si cambia el formato, mantén la guía oficial disponible hasta que el instalador pueda validar el nuevo contenido.
