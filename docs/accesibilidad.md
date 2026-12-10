# Accesibilidad

freevibe funciona en una terminal. Esta página reúne los ajustes que lo hacen más fácil de usar con
un lector de pantalla, en una terminal clara, con baja visión o en una terminal que no muestra
caracteres especiales.

Resumen:

| Quieres | Haz esto |
| --- | --- |
| Que un lector de pantalla lea bien freevibe | `freevibe --plain` |
| Colores que se lean en una terminal blanca | escribe `/tema claro` dentro de freevibe |
| Nada de texto gris ni de colores | escribe `/tema alto-contraste` |
| Ningún color | `NO_COLOR=1 freevibe` o `/tema ninguno` |
| Ningún carácter especial (recuadros, flechas, estrellas) | `FREEVIBE_ASCII=1 freevibe` |
| Ninguna animación | `FREEVIBE_REDUCED_MOTION=1 freevibe` |
| Una respuesta y nada más | `freevibe -p "tu tarea"` |

## Modo de texto simple (lectores de pantalla)

La pantalla normal se redibuja muchas veces por segundo mientras freevibe espera una respuesta. Un
lector de pantalla o una línea braille intenta seguir cada redibujado. El modo de texto simple no
redibuja nada: cada línea se escribe una sola vez, de arriba abajo, como en un comando normal.

Se activa de cualquiera de estas formas:

- `freevibe --plain`, para una sesión.
- `FREEVIBE_TUI=plain`, una variable de entorno (mira «Cómo definir una variable» más abajo).
- Dentro de freevibe: `/ajustes`, luego «Modo de pantalla (completo o texto simple)» y «Texto
  simple». Se guarda y se aplica la próxima vez que abras freevibe.

freevibe también lo usa por su cuenta cuando la terminal indica que es muy básica (`TERM=dumb`) o
cuando la entrada no es un teclado (una tubería).

Qué cambia en el modo de texto simple:

- No hay colores, recuadros ni animaciones.
- Los menús son listas numeradas. Escribe el número y pulsa Enter. La línea bajo la lista dice qué
  opción elige Enter solo, y esa opción lleva la marca «(por defecto)». Las preguntas de permiso no
  tienen opción por defecto: siempre piden el número.
- La línea de estado (modo, modelo, esfuerzo) se escribe cuando algo en ella ha cambiado, no antes
  de cada petición.
- Mientras freevibe espera a la IA, escribe una línea al empezar la espera y otra cada 15 segundos
  más o menos, por ejemplo `esperando a kilo › Muse Ember 1.1 · 15 s`.
- Aquí no existe Mayús+Tab. Usa `/modo` para cambiar el modo de permisos.

`freevibe -p "tu tarea"` es todavía más sencillo: escribe la respuesta y termina.

## Colores

Escribe `/tema` dentro de freevibe y elige:

- **Automático**: claro si la terminal indica que su fondo es claro; si no, oscuro. Muchas
  terminales no lo indican (la Terminal de macOS, por ejemplo), así que en una terminal blanca
  elige tú «Fondo claro».
- **Fondo oscuro**: para una terminal negra u oscura.
- **Fondo claro**: colores más oscuros para una terminal blanca o clara. Todos los colores de texto
  tienen un contraste de 4,5:1 o más sobre blanco.
- **Alto contraste**: sin texto gris ni de colores. Todo usa el color de texto de tu terminal; las
  palabras importantes van en negrita y el código, subrayado.
- **Sin colores**: texto sin color.

También puedes escribir el nombre: `/tema claro`, `/tema oscuro`, `/tema alto-contraste`,
`/tema ninguno`, `/tema auto`. La elección se guarda y se aplica la próxima vez que abras freevibe.
La misma opción está en `/ajustes`, «Colores».

Dos variables de entorno hacen lo mismo para una terminal:

- `FREEVIBE_THEME=light` (o `dark`, `high-contrast`, `none`, `auto`; los nombres van en inglés).
  Manda sobre la opción guardada. Los comandos cortos que no son la app (`freevibe status`,
  `freevibe doctor`) solo leen esta variable, no la opción guardada.
- `NO_COLOR=1` quita todos los colores, en freevibe y en muchos otros programas.

## Caracteres especiales

freevibe dibuja recuadros y marcas con caracteres como `╭`, `│`, `✓` y `★`. Con `FREEVIBE_ASCII=1`
usa solo caracteres normales del teclado (`+`, `|`, `*`).

Lo hace por su cuenta cuando el idioma del sistema no está en UTF-8 (por ejemplo `LANG=C`), con
`TERM=dumb` y en la consola de texto de Linux. Algunos signos dentro de las frases (`·`, `…`)
todavía no se sustituyen.

## Menos movimiento

`FREEVIBE_REDUCED_MOTION=1` cambia la marca que gira por una fija. La línea de espera se redibuja
entonces una vez por segundo (su contador de segundos) en lugar de unas once veces por segundo.

## Cómo definir una variable

Para una sola vez, escríbela delante del comando:

```sh
FREEVIBE_THEME=light freevibe
```

Para dejarla puesta, añade una línea al archivo que tu shell lee al arrancar (`~/.zshrc` en macOS,
`~/.bashrc` en la mayoría de sistemas Linux) y abre una terminal nueva:

```sh
export FREEVIBE_THEME=light
```

En Windows PowerShell:

```powershell
$env:FREEVIBE_THEME = "light"
freevibe
```

## El panel web

`freevibe web` abre un panel en tu navegador. Tiene su propio ajuste de claro y oscuro (Ajustes,
General, Tema; «Sistema» sigue al navegador). `/tema` y las variables de esta página solo cambian
la terminal.

## Cuéntanos

Si algo se lee mal o tu lector de pantalla dice algo inútil, abre una incidencia en
https://github.com/htsecurity/freevibe/issues e indica qué terminal y qué lector de pantalla usas.
