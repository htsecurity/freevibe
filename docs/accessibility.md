# Accessibility

freevibe runs in a terminal. This page lists the switches that make it easier to use with a screen
reader, on a light terminal, with low vision, or on a terminal that cannot show special characters.

Short version:

| You want | Do this |
| --- | --- |
| A screen reader to read freevibe well | `freevibe --plain` |
| Colours you can read on a white terminal | type `/theme light` inside freevibe |
| No grey or coloured text | type `/theme high-contrast` |
| No colours at all | `NO_COLOR=1 freevibe` or `/theme none` |
| No special characters (boxes, arrows, stars) | `FREEVIBE_ASCII=1 freevibe` |
| No animation | `FREEVIBE_REDUCED_MOTION=1 freevibe` |
| One answer and nothing else | `freevibe -p "your task"` |

## Simple text mode (screen readers)

The normal screen redraws itself many times a second while freevibe waits for an answer. A screen
reader or a braille display tries to follow every redraw. Simple text mode does not redraw anything:
each line is printed once, from top to bottom, like a normal command.

Turn it on in any of these ways:

- `freevibe --plain`, for one session.
- `FREEVIBE_TUI=plain`, an environment variable (see "How to set a variable" below).
- Inside freevibe: `/settings`, then "Screen mode (rich or simple text)", then "Simple text". This
  is saved and applies the next time you open freevibe.

freevibe also switches to it by itself when the terminal says it is very simple (`TERM=dumb`) or
when its input is not a keyboard (a pipe).

What changes in simple text mode:

- No colours, no boxes and no animation.
- Menus are numbered lists. Type the number and press Enter. The line under the list says which
  option Enter alone chooses, and that option is marked "(default)". Permission questions have no
  default: they always need the number.
- The status line (mode, model, effort) is printed when something in it changed, not before every
  prompt.
- While freevibe waits for the AI, it prints one line when the wait starts and one more about every
  15 seconds, for example `waiting for kilo › Muse Ember 1.1 · 15 s`.
- Shift+Tab does not exist here. Use `/mode` to change the permission mode.

`freevibe -p "your task"` is simpler still: it prints the answer and exits.

## Colours

Type `/theme` inside freevibe and choose:

- **Automatic**: light when the terminal says its background is light, otherwise dark. Many
  terminals do not say (macOS Terminal does not), so on a white terminal choose "Light background"
  yourself.
- **Dark background**: for a black or dark terminal.
- **Light background**: darker colours for a white or pale terminal. Every text colour has a
  contrast of at least 4.5:1 on white.
- **High contrast**: no grey and no coloured text. Everything uses your terminal's own text colour;
  important words are bold and code is underlined.
- **No colours**: plain text.

You can also type the name: `/theme light`, `/theme dark`, `/theme high-contrast`, `/theme none`,
`/theme auto`. The choice is saved and applies the next time you open freevibe. The same choice is
under `/settings`, "Colours".

Two environment variables do the same for one terminal:

- `FREEVIBE_THEME=light` (or `dark`, `high-contrast`, `none`, `auto`). It wins over the saved
  choice. The short commands that are not the app (`freevibe status`, `freevibe doctor`) read only
  this variable, not the saved choice.
- `NO_COLOR=1` turns every colour off, in freevibe and in many other programs.

## Special characters

freevibe draws boxes and marks with characters such as `╭`, `│`, `✓` and `★`. With
`FREEVIBE_ASCII=1` it uses only plain keyboard characters (`+`, `|`, `*`).

It does this by itself when your system language setting is not UTF-8 (for example `LANG=C`), on
`TERM=dumb` and on the Linux text console. A few punctuation marks inside sentences (`·`, `…`) are
not replaced yet.

## Less motion

`FREEVIBE_REDUCED_MOTION=1` replaces the spinning mark with a still one. The waiting line is then
redrawn once a second (its seconds counter) instead of about eleven times a second.

## How to set a variable

For one run, write it before the command:

```sh
FREEVIBE_THEME=light freevibe
```

To keep it, add a line to the file your shell reads when it starts (`~/.zshrc` on macOS,
`~/.bashrc` on most Linux systems), then open a new terminal:

```sh
export FREEVIBE_THEME=light
```

On Windows PowerShell:

```powershell
$env:FREEVIBE_THEME = "light"
freevibe
```

## The web panel

`freevibe web` opens a panel in your browser. It has its own light and dark setting (Settings,
General, Theme; "System" follows your browser). `/theme` and the variables on this page only change
the terminal.

## Tell us

If something is hard to read or your screen reader says something useless, please open an issue at
https://github.com/htsecurity/freevibe/issues and say which terminal and screen reader you use.
