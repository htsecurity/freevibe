#!/bin/bash
# Compile the local shortcut only, never relaunch or close a running application.
set -euo pipefail
[[ -d "${1:-}" && "$(uname -s)" == "Darwin" ]] || exit 6
parent=$(cd "$1" && pwd -P)
cd "$(dirname "$0")/.."
app="$parent/FreeVibe-0.7.2/FreeVibe.app"
launcher="$parent/Abrir FreeVibe 0.7.2.app"
[[ -d "$app" && ! -e "$launcher" && ! -L "$launcher" ]]||exit 8
code=$(codesign -dvvv "$app" 2>&1 |awk -F= '/^CDHash=/{print $2}')
[[ "$code" =~ ^[0-9a-f]{40}$ && "$(plutil -extract CFBundleShortVersionString raw "$app/Contents/Info.plist")" == 0.7.2 ]] || exit 7
codesign --verify --deep --strict "$app"
mkdir -p "$launcher/Contents/"{MacOS,Resources}
cp -cn "$app/Contents/Resources/Freevibe.icns" "$launcher/Contents/Resources/"
xcrun clang -Os -arch arm64 -fobjc-arc -mmacosx-version-min=12.0 -fblocks -Werror -DTRIAL_CDHASH="\"$code\"" -framework AppKit -framework Security desktop/mac-tryout.m -o "$launcher/Contents/MacOS/Prueba"
info="$launcher/Contents/Info.plist"
plutil -create xml1 "$info"
plutil -insert CFBundleIdentifier -string dev.freevibe.local.trial071 "$info"
plutil -insert CFBundleExecutable -string Prueba "$info"
plutil -insert CFBundleIconFile -string Freevibe.icns "$info"
plutil -insert CFBundleName -string "Abrir FreeVibe 0.7.2" "$info"
plutil -insert CFBundleVersion -string "1" "$info"
plutil -insert CFBundleShortVersionString -string 0.7.2 "$info"
plutil -insert CFBundlePackageType -string APPL "$info"
plutil -insert LSUIElement -bool YES "$info"
plutil -lint "$info"
codesign --sign - --timestamp=none --force "$launcher"
codesign --verify --deep --strict "$launcher"
"$launcher/Contents/MacOS/Prueba" --check
"$launcher/Contents/MacOS/Prueba" --check-policy
echo "Pinned $code"
