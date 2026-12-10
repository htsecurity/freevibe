#!/bin/sh
# freevibe installer for macOS and Linux.
#
#   curl -fsSL https://raw.githubusercontent.com/htsecurity/freevibe/main/install.sh | sh
#
# What it does, without sudo and only inside your home folder:
#   1. Looks for Node.js 22 or newer. If there is none (or yours is older), it downloads the official
#      build from https://nodejs.org into ~/.freevibe/runtime and checks its SHA-256 against
#      nodejs.org's SHASUMS256.txt. Your own Node.js, if you have one, is never changed.
#      Run again, it updates that private copy when nodejs.org lists a newer one of the same line: the
#      new one is checked and run before the launcher moves to it. If the update fails, or freevibe does
#      not start with the new one, the launcher stays on (or goes back to) the old copy, which keeps
#      working. Older private copies are removed only once freevibe starts with the newer one, and never
#      while a freevibe started before the update still runs from them.
#   2. Installs the freevibe npm package into ~/.freevibe/pkg (never into npm's global folder).
#   3. Writes the launcher ~/.freevibe/bin/freevibe and adds that folder to PATH for new terminals.
# Run it again to update freevibe. It never reads stdin, and all the work happens in main(), called on
# the last line, so a download cut half-way runs nothing. Downloads are HTTPS only; nothing downloaded
# is run before its checksum matches, and no downloaded text is ever evaluated by this shell.
#
# Options (environment variables):
#   FREEVIBE_VERSION=0.3.3       install that version instead of the latest
#   FREEVIBE_NO_MODIFY_PATH=1    do not touch your shell's startup file
#   FREEVIBE_LANG=en|es          language of the messages (default: LC_ALL, LC_MESSAGES, LANG)
#   FREEVIBE_PACKAGE=/abs/path/freevibe-x.y.z.tgz
#                                install that packed build (npm pack) instead of the published one;
#                                for testing a release before it is published
#
# To uninstall: delete ~/.freevibe/bin, ~/.freevibe/pkg and ~/.freevibe/runtime, and the line marked
# "# freevibe" in your shell's startup file. Your settings and keys are the other files in ~/.freevibe.

set -eu

MIN_NODE_MAJOR=22
# The Node.js line downloaded when there is no usable Node.js (CI covers 22 and 24: .github/workflows/ci.yml).
NODE_LINE=24
NODE_DIST="https://nodejs.org/dist"
PACKAGE="freevibe"

FV_LANG=en
NODE=""
NODE_SOURCE=""
WORK=""
# While a private Node.js is being updated: its version and folder (empty on a first download).
UPDATING_FROM=""
OLD_NODE_DIR=""
# 1 once an update has moved the new Node.js into place (NODE points at it).
NODE_UPDATED=""

# ---------------------------------------------------------------- messages (English and Spanish)

pick_lang() {
  fv_locale=${FREEVIBE_LANG:-${LC_ALL:-${LC_MESSAGES:-${LANG:-}}}}
  case $fv_locale in
    "" | C | POSIX | C.*)
      # A terminal without a locale: ask macOS, as freevibe itself does (src/lib/lang.ts).
      if [ "$(uname -s)" = Darwin ] && [ -x /usr/bin/defaults ]; then
        fv_locale=$(/usr/bin/defaults read -g AppleLocale 2>/dev/null || true)
      fi
      ;;
  esac
  case $fv_locale in
    es | es[_.@-]* | ES | ES[_.@-]*) FV_LANG=es ;;
    *) FV_LANG=en ;;
  esac
}

# say "English text" "Texto en español"
say() {
  if [ "$FV_LANG" = es ]; then printf '%s\n' "$2"; else printf '%s\n' "$1"; fi
}

step() {
  printf '\n==> '
  say "$1" "$2"
}

note() {
  printf '    '
  say "$1" "$2"
}

fail() {
  printf '\nfreevibe: ' >&2
  say "$1" "$2" >&2
  exit 1
}

# ---------------------------------------------------------------- small tools

have() {
  command -v "$1" >/dev/null 2>&1
}

# Single-quotes a value for the launcher script.
quote() {
  printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")"
}

# fetch URL FILE: HTTPS only, on redirects too.
fetch() {
  case $1 in
    https://*) ;;
    *) fail "refusing to download over anything but HTTPS: $1" "no descargo nada que no sea por HTTPS: $1" ;;
  esac
  if have curl; then
    curl --proto '=https' --proto-redir '=https' --tlsv1.2 --fail --silent --show-error --location \
      --connect-timeout 20 --retry 2 --output "$2" "$1"
  elif have wget; then
    wget --https-only --quiet --tries=3 --timeout=20 --output-document="$2" "$1"
  else
    # download_node checks for curl or wget first and says what is missing.
    return 1
  fi
}

sha256_of() {
  if have sha256sum; then
    sha256sum "$1" | awk '{print $1}'
  elif have shasum; then
    shasum -a 256 "$1" | awk '{print $1}'
  elif have openssl; then
    openssl dgst -sha256 "$1" | awk '{print $NF}'
  else
    return 1
  fi
}

# Prints the major version of the node binary $1, or nothing when it does not run.
node_major() {
  fv_version=$("$1" --version 2>/dev/null) || return 0
  fv_version=${fv_version#v}
  fv_version=${fv_version%%.*}
  case $fv_version in
    "" | *[!0-9]*) return 0 ;;
  esac
  printf '%s' "$fv_version"
}

is_new_enough() {
  fv_major=$(node_major "$1")
  [ -n "$fv_major" ] && [ "$fv_major" -ge "$MIN_NODE_MAJOR" ]
}

# is_newer_version A B: true when version A (v24.10.0) is newer than version B (v24.9.0), number by number.
is_newer_version() {
  fv_left=${1#v}
  fv_right=${2#v}
  for fv_round in 1 2 3; do
    fv_left_part=${fv_left%%.*}
    fv_right_part=${fv_right%%.*}
    case $fv_left_part in "" | *[!0-9]*) return 1 ;; esac
    case $fv_right_part in "" | *[!0-9]*) return 0 ;; esac
    if [ "$fv_left_part" -gt "$fv_right_part" ]; then return 0; fi
    if [ "$fv_left_part" -lt "$fv_right_part" ]; then return 1; fi
    case $fv_left in *.*) fv_left=${fv_left#*.} ;; *) fv_left=0 ;; esac
    case $fv_right in *.*) fv_right=${fv_right#*.} ;; *) fv_right=0 ;; esac
  done
  return 1
}

# True for "latest" or a release number (1.2.3, 1.2.3-beta.1), and for nothing else: npm reads ".",
# ".." and anything ending in .tgz or .tar as a local path, and a local build goes in FREEVIBE_PACKAGE.
is_version_spec() {
  case $1 in
    latest) return 0 ;;
    "" | *[!0-9A-Za-z.-]*) return 1 ;;
    *.[Tt][Gg][Zz] | *.[Tt][Aa][Rr] | *.[Tt][Aa][Rr].[Gg][Zz]) return 1 ;;
  esac
  printf '%s\n' "$1" | grep -E -q -x '[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?' || return 1
  return 0
}

# ---------------------------------------------------------------- Node.js

# Sets NODE_OS and NODE_ARCH. On a computer nodejs.org has no build for, returns 1 (node_trouble said why).
detect_platform() {
  case $(uname -s) in
    Darwin) NODE_OS=darwin ;;
    Linux) NODE_OS=linux ;;
    *)
      node_trouble asis "this installer works on macOS and Linux. On Windows, install Node.js $MIN_NODE_MAJOR or newer from https://nodejs.org and run: npm install -g freevibe" "este instalador funciona en macOS y Linux. En Windows, instala Node.js $MIN_NODE_MAJOR o superior desde https://nodejs.org y ejecuta: npm install -g freevibe"
      return 1
      ;;
  esac
  case $(uname -m) in
    x86_64 | amd64) NODE_ARCH=x64 ;;
    arm64 | aarch64) NODE_ARCH=arm64 ;;
    *)
      node_trouble asis "nodejs.org has no Node.js $NODE_LINE build for this processor ($(uname -m)). Install Node.js $MIN_NODE_MAJOR or newer with your system's package manager and run this again." "nodejs.org no tiene Node.js $NODE_LINE para este procesador ($(uname -m)). Instala Node.js $MIN_NODE_MAJOR o superior con el gestor de paquetes de tu sistema y vuelve a ejecutar esto."
      return 1
      ;;
  esac
  # A terminal running under Rosetta on an Apple silicon Mac says x86_64.
  if [ "$NODE_OS" = darwin ] && [ "$NODE_ARCH" = x64 ] && [ "$(sysctl -n sysctl.proc_translated 2>/dev/null || true)" = 1 ]; then
    NODE_ARCH=arm64
  fi
  # nodejs.org's Linux builds need glibc.
  if [ "$NODE_OS" = linux ]; then
    if [ -f /etc/alpine-release ] || (ldd --version 2>&1 | grep -qi musl); then
      node_trouble asis "this Linux uses musl (Alpine), and nodejs.org's builds need glibc. Run: apk add nodejs npm  and then this installer again." "este Linux usa musl (Alpine) y las versiones de nodejs.org necesitan glibc. Ejecuta: apk add nodejs npm  y después este instalador otra vez."
      return 1
    fi
  fi
  return 0
}

# Removes this script's own download folder, and nothing else: the folder must be the one mktemp made
# inside freevibe's runtime folder (.download-XXXXXX), a real folder and not a link. A failed download
# or unpack therefore leaves nothing behind.
cleanup_work() {
  [ -n "$WORK" ] || return 0
  fv_work=$WORK
  WORK=""
  case $fv_work in
    */../* | */./*) return 0 ;;
    "$RUNTIME"/.download-??????) ;;
    *) return 0 ;;
  esac
  [ -n "${RUNTIME:-}" ] && [ -d "$fv_work" ] && [ ! -L "$fv_work" ] || return 0
  rm -rf -- "$fv_work" 2>/dev/null || true
}

# Removes the Node.js copies an earlier run set aside as broken (download_node renames them to
# .broken-node-v…), and nothing else: a real folder directly inside freevibe's runtime folder, never a
# link, and never when the runtime folder itself is a link.
remove_broken() {
  [ -n "${RUNTIME:-}" ] && [ -d "$RUNTIME" ] && [ ! -L "$RUNTIME" ] || return 0
  for fv_broken in "$RUNTIME"/.broken-node-v*; do
    [ -d "$fv_broken" ] && [ ! -L "$fv_broken" ] || continue
    rm -rf -- "$fv_broken" 2>/dev/null || continue
    note "Removed a broken Node.js copy: $fv_broken" "He borrado una copia rota de Node.js: $fv_broken"
  done
  return 0
}

# The newest private Node.js copy that runs and has npm, by version (not the last one the glob lists:
# v24.9 sorts after v24.10). Sets PRIVATE_NODE and PRIVATE_VERSION, or leaves them empty.
find_private_node() {
  PRIVATE_NODE=""
  PRIVATE_VERSION=""
  for fv_dir in "$RUNTIME"/node-v*; do
    [ -x "$fv_dir/bin/node" ] || continue
    is_new_enough "$fv_dir/bin/node" && [ -f "$fv_dir/lib/node_modules/npm/bin/npm-cli.js" ] || continue
    fv_found=$("$fv_dir/bin/node" --version 2>/dev/null || true)
    if [ -z "$PRIVATE_NODE" ] || is_newer_version "$fv_found" "$PRIVATE_VERSION"; then
      PRIVATE_NODE=$fv_dir/bin/node
      PRIVATE_VERSION=$fv_found
    fi
  done
}

find_node() {
  fv_system=$(command -v node 2>/dev/null || true)
  if [ -n "$fv_system" ]; then
    if is_new_enough "$fv_system" && have npm; then
      NODE=$fv_system
      NODE_SOURCE=system
      step "Using your Node.js $("$NODE" --version) ($NODE)" "Uso tu Node.js $("$NODE" --version) ($NODE)"
      return 0
    fi
    fv_old=$("$fv_system" --version 2>/dev/null || true)
    if is_new_enough "$fv_system"; then
      step "Your Node.js ${fv_old:-?} comes without npm, which installs freevibe." "Tu Node.js ${fv_old:-?} viene sin npm, que es quien instala freevibe."
    else
      step "Your Node.js is ${fv_old:-?} and freevibe needs $MIN_NODE_MAJOR or newer." "Tu Node.js es la ${fv_old:-?} y freevibe necesita la $MIN_NODE_MAJOR o superior."
    fi
    note "It stays as it is: freevibe gets its own copy in $RUNTIME" "Se queda como está: freevibe tendrá su propia copia en $RUNTIME"
  else
    step "Node.js is not installed: freevibe gets its own copy in $RUNTIME" "Node.js no está instalado: freevibe tendrá su propia copia en $RUNTIME"
    note "Nothing else on your computer changes, and no password is needed." "No cambia nada más en tu ordenador y no hace falta contraseña."
  fi
  find_private_node
  if [ -n "$PRIVATE_NODE" ]; then
    NODE=$PRIVATE_NODE
    NODE_SOURCE=private
    UPDATING_FROM=$PRIVATE_VERSION
    OLD_NODE_DIR=${PRIVATE_NODE%/bin/node}
  fi
  # With a private copy, a failed update returns 1 and leaves NODE on that copy.
  download_node || true
  [ -n "$NODE" ] || fail "there is no Node.js to run freevibe with. Run this again." "no hay ningún Node.js con el que abrir freevibe. Vuelve a ejecutar esto."
}

# node_trouble ADVICE "English reason" "Spanish reason": with no Node.js to fall back on, stops the
# install with the advice that fits (net: the connection; own: install Node.js yourself; tool: a missing
# program; again: run it again; asis: the reason already says what to do). While updating a private
# copy, says that copy stays, and returns 1 so the install goes on with it.
node_trouble() {
  fv_advice=$1
  shift
  if [ -z "$UPDATING_FROM" ]; then
    case $fv_advice in
      net) fail "$1 Nothing was installed. Check your internet connection and run this again." "$2 No se ha instalado nada. Revisa tu conexión a internet y vuelve a ejecutar esto." ;;
      own) fail "$1 Nothing was installed. Install Node.js $MIN_NODE_MAJOR or newer yourself and run this again." "$2 No se ha instalado nada. Instala tú Node.js $MIN_NODE_MAJOR o superior y vuelve a ejecutar esto." ;;
      tool) fail "$1 Nothing was installed. Install the missing program with your system's package manager (or install Node.js $MIN_NODE_MAJOR or newer yourself) and run this again." "$2 No se ha instalado nada. Instala el programa que falta con el gestor de paquetes de tu sistema (o instala tú Node.js $MIN_NODE_MAJOR o superior) y vuelve a ejecutar esto." ;;
      again) fail "$1 Nothing was installed. Run this again." "$2 No se ha instalado nada. Vuelve a ejecutar esto." ;;
      *) fail "$1" "$2" ;;
    esac
  fi
  note "Could not update Node.js: $1" "No he podido actualizar Node.js: $2"
  note "Your Node.js $UPDATING_FROM stays as it was and keeps working: freevibe goes on with it. Run this installer again later to update it." "Tu Node.js $UPDATING_FROM se queda como estaba y sigue funcionando: freevibe sigue con él. Vuelve a ejecutar este instalador más tarde para actualizarlo."
  return 1
}

# Gets the Node.js nodejs.org lists for NODE_LINE, unless the private copy (UPDATING_FROM) is already
# that one or newer. The new copy is moved into place only after its checksum matches and it runs; NODE
# then points at it. Returns 1, with NODE unchanged, when an update fails (node_trouble said why).
# Every step is checked by hand: this runs under "|| true", where "set -e" does not stop anything.
download_node() {
  detect_platform || return 1
  if ! have curl && ! have wget; then
    node_trouble tool "curl or wget is needed to download Node.js." "Hace falta curl o wget para descargar Node.js."
    return 1
  fi
  if ! have tar; then
    node_trouble tool "tar is needed to unpack Node.js." "Hace falta tar para descomprimir Node.js."
    return 1
  fi
  if [ ! -d "$RUNTIME" ]; then
    if ! mkdir "$RUNTIME" || ! chmod 700 "$RUNTIME"; then
      node_trouble again "could not make the folder $RUNTIME." "no he podido crear la carpeta $RUNTIME."
      return 1
    fi
  fi
  if ! WORK=$(mktemp -d "$RUNTIME/.download-XXXXXX"); then
    WORK=""
    node_trouble again "could not make a download folder in $RUNTIME (is the disk full?)." "no he podido crear una carpeta de descarga en $RUNTIME (¿está lleno el disco?)."
    return 1
  fi
  trap cleanup_work EXIT
  trap 'cleanup_work; exit 130' INT TERM
  fv_status=0
  fetch_node || fv_status=1
  cleanup_work
  trap - EXIT INT TERM
  return "$fv_status"
}

# The work of download_node inside its download folder (WORK).
fetch_node() {
  if ! fetch "$NODE_DIST/latest-v$NODE_LINE.x/SHASUMS256.txt" "$WORK/SHASUMS256.txt"; then
    node_trouble net "could not reach nodejs.org." "no he podido conectar con nodejs.org."
    return 1
  fi
  fv_entry=$(grep -E "^[0-9a-f]{64}  node-v[0-9]+\.[0-9]+\.[0-9]+-$NODE_OS-$NODE_ARCH\.tar\.gz\$" "$WORK/SHASUMS256.txt" | head -n 1)
  if [ -z "$fv_entry" ]; then
    node_trouble own "nodejs.org lists no Node.js $NODE_LINE for $NODE_OS-$NODE_ARCH." "nodejs.org no tiene Node.js $NODE_LINE para $NODE_OS-$NODE_ARCH."
    return 1
  fi
  fv_want=${fv_entry%% *}
  fv_file=${fv_entry##* }
  fv_name=${fv_file%.tar.gz}
  fv_node_version=${fv_name#node-}
  fv_node_version=${fv_node_version%%-*}

  if [ -n "$UPDATING_FROM" ]; then
    if ! is_newer_version "$fv_node_version" "$UPDATING_FROM"; then
      note "Already downloaded: Node.js $UPDATING_FROM" "Ya está descargado: Node.js $UPDATING_FROM"
      return 0
    fi
    step "Updating freevibe's Node.js from $UPDATING_FROM to $fv_node_version" "Actualizando el Node.js de freevibe de la $UPDATING_FROM a la $fv_node_version"
  fi
  note "Downloading Node.js $fv_node_version from nodejs.org (about 50 MB)…" "Descargando Node.js $fv_node_version de nodejs.org (unos 50 MB)…"
  if ! fetch "$NODE_DIST/$fv_node_version/$fv_file" "$WORK/$fv_file"; then
    node_trouble net "the Node.js download failed." "la descarga de Node.js ha fallado."
    return 1
  fi

  if ! fv_got=$(sha256_of "$WORK/$fv_file"); then
    node_trouble tool "no SHA-256 tool found (sha256sum, shasum or openssl), so the download cannot be checked." "no encuentro una herramienta SHA-256 (sha256sum, shasum u openssl), así que no puedo comprobar la descarga."
    return 1
  fi
  if [ "$fv_got" != "$fv_want" ]; then
    node_trouble again "the Node.js download does not match nodejs.org's checksum (expected $fv_want, got $fv_got)." "la descarga de Node.js no coincide con la suma de comprobación de nodejs.org (esperaba $fv_want, tengo $fv_got)."
    return 1
  fi
  note "Checksum OK (SHA-256 $fv_want)" "Suma de comprobación correcta (SHA-256 $fv_want)"

  if ! tar -xzf "$WORK/$fv_file" -C "$WORK"; then
    node_trouble again "could not unpack Node.js (is the disk full?)." "no he podido descomprimir Node.js (¿está lleno el disco?)."
    return 1
  fi
  fv_ran=$("$WORK/$fv_name/bin/node" --version 2>/dev/null || true)
  if [ "$fv_ran" != "$fv_node_version" ]; then
    node_trouble own "the downloaded Node.js does not run on this computer (it may need a newer system)." "el Node.js descargado no funciona en este ordenador (puede que necesite un sistema más nuevo)."
    return 1
  fi
  if [ -e "$RUNTIME/$fv_name" ] && ! mv "$RUNTIME/$fv_name" "$RUNTIME/.broken-$fv_name-$$"; then
    node_trouble again "could not move aside the old $RUNTIME/$fv_name." "no he podido apartar la copia antigua $RUNTIME/$fv_name."
    return 1
  fi
  if ! mv "$WORK/$fv_name" "$RUNTIME/$fv_name"; then
    node_trouble again "could not move Node.js into $RUNTIME." "no he podido mover Node.js a $RUNTIME."
    return 1
  fi
  NODE=$RUNTIME/$fv_name/bin/node
  NODE_SOURCE=private
  if [ -n "$UPDATING_FROM" ]; then NODE_UPDATED=1; fi
  return 0
}

# Prints the version in a private Node.js folder's name (node-v24.12.0-darwin-arm64 gives v24.12.0), or
# returns 1 when the name holds no plain version number.
node_dir_version() {
  fv_dir_version=${1#node-}
  fv_dir_version=${fv_dir_version%%-*}
  case $fv_dir_version in
    v[0-9]*.[0-9]*.[0-9]*) ;;
    *) return 1 ;;
  esac
  case ${fv_dir_version#v} in
    *[!0-9.]* | *..* | *.) return 1 ;;
  esac
  printf '%s' "$fv_dir_version"
}

# What every running program was started with, one per line, in RUNNING. PS_OK is 1 when that is known.
list_running() {
  PS_OK=""
  RUNNING=""
  if have ps && RUNNING=$(ps -A -o args= 2>/dev/null) && [ -n "$RUNNING" ]; then
    PS_OK=1
  fi
}

# True when a running program was started from inside folder $1 (by its path or its real path): a
# freevibe opened before this update, such as the background gateway, still runs on that Node.js.
runs_from() {
  case $RUNNING in *"$1/"*) return 0 ;; esac
  fv_real_dir=$(cd "$1" 2>/dev/null && pwd -P) || return 1
  case $RUNNING in *"$fv_real_dir/"*) return 0 ;; esac
  return 1
}

# Once freevibe starts with its private Node.js: removes the older private copies (the one an update
# replaced, or one an earlier run could not remove), and nothing else. Only real folders named
# node-vX.Y.Z-… directly inside freevibe's runtime folder (itself no link) and older than the copy in
# use; never a link, never the copy in use, and never one a running freevibe still uses.
remove_old_nodes() {
  [ "$NODE_SOURCE" = private ] || return 0
  [ -n "${RUNTIME:-}" ] && [ -d "$RUNTIME" ] && [ ! -L "$RUNTIME" ] || return 0
  fv_current_dir=${NODE%/bin/node}
  case ${fv_current_dir#"$RUNTIME"/} in "" | */* | .*) return 0 ;; esac
  fv_current=$(node_dir_version "${fv_current_dir##*/}") || return 0
  list_running
  for fv_old_dir in "$RUNTIME"/node-v*; do
    [ "$fv_old_dir" != "$fv_current_dir" ] && [ -d "$fv_old_dir" ] && [ ! -L "$fv_old_dir" ] || continue
    fv_old=$(node_dir_version "${fv_old_dir##*/}") || continue
    is_newer_version "$fv_current" "$fv_old" || continue
    if [ -n "$PS_OK" ] && runs_from "$fv_old_dir"; then
      note "Kept the old Node.js $fv_old for now, because freevibe is still running with it: $fv_old_dir" "De momento me quedo con el Node.js antiguo $fv_old, porque freevibe sigue abierto con él: $fv_old_dir"
      note "Close freevibe (if it runs in the background, stop it with:  freevibe stop), open it again, and run this installer again to remove it." "Cierra freevibe (si funciona en segundo plano, páralo con:  freevibe stop), vuelve a abrirlo y ejecuta otra vez este instalador para borrarlo."
      continue
    fi
    if rm -rf -- "$fv_old_dir" 2>/dev/null; then
      note "Removed the old Node.js $fv_old: $fv_old_dir" "He borrado el Node.js antiguo $fv_old: $fv_old_dir"
      if [ -z "$PS_OK" ]; then
        note "If freevibe is open, close it and open it again (if it runs in the background:  freevibe stop)." "Si freevibe está abierto, ciérralo y vuelve a abrirlo (si funciona en segundo plano:  freevibe stop)."
      fi
    else
      note "Could not remove the old Node.js $fv_old; you can delete it: $fv_old_dir" "No he podido borrar el Node.js antiguo $fv_old; puedes borrarlo tú: $fv_old_dir"
    fi
  done
  return 0
}

# After an update, when freevibe does not start with the new Node.js: points the launcher back at the
# copy the update replaced, which worked, and sets the new one aside as broken (remove_broken removes
# it), so the next run does not pick it again. Returns 1 when there was no update to undo, or when
# freevibe does not start with the old copy either (then Node.js is not the cause).
roll_back_node() {
  [ "$NODE_UPDATED" = 1 ] && [ -n "$OLD_NODE_DIR" ] && [ -x "$OLD_NODE_DIR/bin/node" ] || return 1
  fv_new_dir=${NODE%/bin/node}
  fv_new_version=$("$NODE" --version 2>/dev/null || true)
  NODE=$OLD_NODE_DIR/bin/node
  NODE_UPDATED=""
  write_launcher
  "$BIN/freevibe" --version >/dev/null 2>&1 || return 1
  case ${fv_new_dir#"$RUNTIME"/} in
    */*) ;;
    node-v*)
      if [ -d "$fv_new_dir" ] && [ ! -L "$fv_new_dir" ]; then
        mv "$fv_new_dir" "$RUNTIME/.broken-${fv_new_dir##*/}-$$" 2>/dev/null || true
      fi
      ;;
  esac
  note "freevibe does not start with the new Node.js ${fv_new_version:-?}, so it stays on Node.js $UPDATING_FROM, which works." "freevibe no arranca con el Node.js nuevo ${fv_new_version:-?}, así que se queda con Node.js $UPDATING_FROM, que sí funciona."
  return 0
}

# npm with the Node.js chosen above. The private one is called through its own node, never through the
# "#!/usr/bin/env node" line, which would pick whatever node is (or is not) on PATH.
run_npm() {
  if [ "$NODE_SOURCE" = private ]; then
    PATH="${NODE%/node}:$PATH" "$NODE" "${NODE%/bin/node}/lib/node_modules/npm/bin/npm-cli.js" "$@"
  else
    npm "$@"
  fi
}

# ---------------------------------------------------------------- freevibe

install_package() {
  if [ -n "$fv_tarball" ]; then
    fv_target=$fv_tarball
    step "Installing freevibe from $fv_tarball into $PKG" "Instalando freevibe desde $fv_tarball en $PKG"
  else
    fv_target=$PACKAGE@$fv_spec
    step "Installing freevibe ($fv_spec) from npm into $PKG" "Instalando freevibe ($fv_spec) desde npm en $PKG"
  fi
  # --prefix always: without it npm would write into its global folder (often root's, or Homebrew's).
  run_npm install --global --prefix "$PKG" --no-fund --no-audit --no-update-notifier --loglevel=error "$fv_target" ||
    fail "npm could not install freevibe. Check your internet connection and run this again." "npm no ha podido instalar freevibe. Revisa tu conexión a internet y vuelve a ejecutar esto."
  fv_app=$PKG/lib/node_modules/$PACKAGE
  [ -f "$fv_app/dist/cli.js" ] || fail "freevibe was installed but $fv_app/dist/cli.js is missing." "freevibe se ha instalado pero falta $fv_app/dist/cli.js."
  # From 0.4 the package starts through bin/freevibe.cjs, which checks the Node.js version first.
  if [ -f "$fv_app/bin/freevibe.cjs" ]; then CLI=$fv_app/bin/freevibe.cjs; else CLI=$fv_app/dist/cli.js; fi
  # npm also links $PKG/bin/freevibe, which starts with "#!/usr/bin/env node". freevibe up to 0.3.4
  # (src/lib/command-install.ts, globalBinDir) finds that link and tells the user to put $PKG/bin on
  # PATH, where it fails without a Node.js on PATH. The launcher in $BIN is the only command.
  rm -f "$PKG/bin/$PACKAGE"
}

# A small sh script, not npm's link: npm's starts with "#!/usr/bin/env node" and would run on the old
# Node.js on PATH, or fail when there is none. Written to a temporary name and renamed into place.
write_launcher() {
  fv_tmp=$BIN/.freevibe-new-$$
  fv_own_bin=""
  if [ "$NODE_SOURCE" = private ]; then fv_own_bin=${NODE%/node}; fi
  {
    printf '%s\n' '#!/bin/sh'
    printf '%s\n' '# freevibe launcher, written by the freevibe installer. Run the installer again to repair or update it.'
    printf 'NODE=%s\n' "$(quote "$NODE")"
    printf 'CLI=%s\n' "$(quote "$CLI")"
    printf 'OWN_NODE_BIN=%s\n' "$(quote "$fv_own_bin")"
    printf 'FREEVIBE_LAUNCHER_DIR=%s\n' "$(quote "$BIN")"
    cat <<'LAUNCHER'
# freevibe's own Node.js goes LAST on PATH, for freevibe only: the apps it builds find node and npm on
# a computer that has none, and a Node.js of your own still comes first.
if [ -n "$OWN_NODE_BIN" ] && [ -x "$OWN_NODE_BIN/node" ]; then
  PATH="${PATH:+$PATH:}$OWN_NODE_BIN"
  export PATH
fi
if [ ! -x "$NODE" ]; then
  NODE=$(command -v node 2>/dev/null || true)
fi
# Tells freevibe where its command lives, so "freevibe doctor" can say how to put it on PATH.
export FREEVIBE_LAUNCHER_DIR
if [ -z "$NODE" ] || [ ! -f "$CLI" ]; then
  echo "freevibe: its files are missing. Run the installer again: https://github.com/htsecurity/freevibe#install" >&2
  echo "freevibe: faltan sus archivos. Vuelve a ejecutar el instalador: https://github.com/htsecurity/freevibe#install" >&2
  exit 127
fi
exec "$NODE" "$CLI" "$@"
LAUNCHER
  } >"$fv_tmp"
  chmod 755 "$fv_tmp"
  mv -f "$fv_tmp" "$BIN/freevibe"
}

# The startup file a new terminal reads, as src/lib/command-install.ts (pathFixLine) picks it.
startup_file() {
  case $(basename "${SHELL:-sh}") in
    fish) printf '%s' "$HOME/.config/fish/conf.d/freevibe.fish" ;;
    zsh)
      # zsh reads .zshrc from ZDOTDIR when it is set. Only an absolute folder is believed.
      case ${ZDOTDIR:-} in
        /*) printf '%s' "${ZDOTDIR%/}/.zshrc" ;;
        *) printf '%s' "$HOME/.zshrc" ;;
      esac
      ;;
    bash)
      if [ "$(uname -s)" = Darwin ]; then
        # macOS opens login shells, which read only the first of these.
        for fv_profile in .bash_profile .bash_login .profile; do
          if [ -f "$HOME/$fv_profile" ]; then
            printf '%s' "$HOME/$fv_profile"
            return 0
          fi
        done
        printf '%s' "$HOME/.bash_profile"
      else
        printf '%s' "$HOME/.bashrc"
      fi
      ;;
    *) printf '%s' "$HOME/.profile" ;;
  esac
}

PATH_STATE=""
STARTUP=""
PATH_LINE=""

# Appends the PATH line to the startup file, creating its folder. Fails without stopping the script
# when the file or its folder cannot be written (a read-only or root-owned ~/.zshrc).
append_path_line() {
  fv_startup_dir=$(dirname "$STARTUP")
  [ -d "$fv_startup_dir" ] || mkdir -p "$fv_startup_dir" || return 1
  # Starts with a newline so a file that does not end in one keeps its last line.
  printf '\n# freevibe\n%s\n' "$PATH_LINE" >>"$STARTUP" || return 1
  return 0
}

setup_path() {
  case ":${PATH:-}:" in
    *":$BIN:"*)
      PATH_STATE=on-path
      return 0
      ;;
  esac
  if [ -n "${FREEVIBE_NO_MODIFY_PATH:-}" ]; then
    PATH_STATE=skipped
    return 0
  fi
  STARTUP=$(startup_file)
  # Only a line that is not commented out counts: "# export PATH=…/.freevibe/bin" does nothing.
  if [ -f "$STARTUP" ] && grep -E -q '^[^#]*\.freevibe/bin' "$STARTUP" 2>/dev/null; then
    PATH_STATE=listed
    return 0
  fi
  case $STARTUP in
    *.fish) PATH_LINE="fish_add_path -g \"\$HOME/.freevibe/bin\"" ;;
    *) PATH_LINE="export PATH=\"\$HOME/.freevibe/bin:\$PATH\"" ;;
  esac
  # The braces keep the shell's own "cannot create" error off the screen: finish says it properly.
  if { append_path_line; } 2>/dev/null; then
    PATH_STATE=added
  else
    PATH_STATE=unwritable
  fi
}

finish() {
  if ! fv_installed=$("$BIN/freevibe" --version 2>&1); then
    roll_back_node || fail "freevibe was installed but does not start: $fv_installed" "freevibe se ha instalado pero no arranca: $fv_installed"
    fv_installed=$("$BIN/freevibe" --version 2>&1) ||
      fail "freevibe was installed but does not start: $fv_installed" "freevibe se ha instalado pero no arranca: $fv_installed"
  fi
  step "freevibe $fv_installed is installed." "freevibe $fv_installed está instalado."
  case $PATH_STATE in
    on-path)
      note "Type:  freevibe" "Escribe:  freevibe"
      ;;
    added)
      note "Added $BIN to your PATH in $STARTUP" "He añadido $BIN a tu PATH en $STARTUP"
      note "Open a new terminal and type:  freevibe" "Abre una terminal nueva y escribe:  freevibe"
      note "Or start it right now from this one:  $BIN/freevibe" "O ábrelo ahora mismo desde esta:  $BIN/freevibe"
      ;;
    listed)
      note "$STARTUP already puts $BIN on your PATH." "$STARTUP ya pone $BIN en tu PATH."
      note "Open a new terminal and type:  freevibe" "Abre una terminal nueva y escribe:  freevibe"
      note "Or start it right now from this one:  $BIN/freevibe" "O ábrelo ahora mismo desde esta:  $BIN/freevibe"
      ;;
    unwritable)
      note "Could not write $STARTUP, so your PATH was not changed. Add this line to that file by hand:" "No he podido escribir en $STARTUP, así que no he cambiado tu PATH. Añade tú esta línea a ese archivo:"
      printf '        %s\n' "$PATH_LINE"
      note "freevibe already works from this terminal with:  $BIN/freevibe" "freevibe ya funciona desde esta terminal con:  $BIN/freevibe"
      ;;
    *)
      note "Your PATH was not changed. Start it with:  $BIN/freevibe" "No he cambiado tu PATH. Ábrelo con:  $BIN/freevibe"
      ;;
  esac
  remove_old_nodes
  remove_broken
  note "To update later, run this installer again." "Para actualizar más adelante, ejecuta este instalador otra vez."
  printf '\n'
  say "github.com/htsecurity/freevibe · ⭐ star it if it helps" "github.com/htsecurity/freevibe · ⭐ ponle una estrella si te ayuda"
}

main() {
  pick_lang
  if [ -z "${HOME:-}" ] || [ ! -d "$HOME" ]; then
    fail "HOME is not set, so there is nowhere to install." "HOME no está definido, así que no hay dónde instalar."
  fi
  if [ "$(id -u)" = 0 ] && [ -n "${SUDO_USER:-}" ]; then
    fail "do not run this with sudo: it installs into your own home folder and needs no password." "no lo ejecutes con sudo: se instala en tu carpeta personal y no necesita contraseña."
  fi
  # Checked before anything is downloaded.
  fv_spec=${FREEVIBE_VERSION:-latest}
  is_version_spec "$fv_spec" || fail "FREEVIBE_VERSION is not a version: $fv_spec" "FREEVIBE_VERSION no es una versión: $fv_spec"
  # A packed build to install instead of the published one: an existing .tgz, given by absolute path.
  fv_tarball=${FREEVIBE_PACKAGE:-}
  if [ -n "$fv_tarball" ]; then
    case $fv_tarball in
      /*.tgz) ;;
      *) fail "FREEVIBE_PACKAGE must be the absolute path of a .tgz file: $fv_tarball" "FREEVIBE_PACKAGE tiene que ser la ruta absoluta de un archivo .tgz: $fv_tarball" ;;
    esac
    [ -f "$fv_tarball" ] || fail "FREEVIBE_PACKAGE does not exist: $fv_tarball" "FREEVIBE_PACKAGE no existe: $fv_tarball"
  fi
  ROOT=$HOME/.freevibe
  BIN=$ROOT/bin
  PKG=$ROOT/pkg
  RUNTIME=$ROOT/runtime

  # freevibe keeps its settings and keys in ~/.freevibe and expects it private (0700).
  for fv_folder in "$ROOT" "$BIN" "$PKG"; do
    [ -d "$fv_folder" ] || {
      mkdir "$fv_folder"
      chmod 700 "$fv_folder"
    }
  done

  find_node
  install_package
  write_launcher
  setup_path
  finish
}

main "$@"
