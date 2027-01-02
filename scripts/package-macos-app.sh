#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
[ "$(uname -s)" = Darwin ] || { echo "Building Soret.app requires macOS." >&2; exit 1; }
[ -x soret-desktop ] || { echo "Run make desktop first." >&2; exit 1; }

version=${SORET_VERSION:-0.2.0}
if [ "$#" -ne 0 ]; then
    [ "$#" -eq 2 ] && [ "$1" = --version ] || { echo "Usage: $0 [--version VERSION]" >&2; exit 2; }
    version=$2
fi
nl='
'
case "$version" in
    *"$nl"*)
        echo "Invalid bundle version: $version" >&2
        exit 2
        ;;
esac
# The plist version fields require numeric components, even for prerelease tags.
version=${version#v}
version=${version%%[-+]*}
if [ "$(printf '%s\n' "$version" | wc -l)" -ne 1 ] || ! printf '%s\n' "$version" | grep -Eq '^[0-9]+(\.[0-9]+){0,2}$'; then
    echo "Invalid bundle version: $version" >&2
    exit 2
fi

mkdir -p dist
work=$(mktemp -d dist/.app.XXXXXXXX)
trap 'rm -rf "$work"' EXIT
app="$work/Soret.app"
icons="$work/Soret.iconset"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources" "$icons"
cp soret-desktop "$app/Contents/MacOS/"
if [ -x ./soret-mcp ]; then
    cp ./soret-mcp "$app/Contents/MacOS/"
fi
# Read the copied executable so repackaging a custom build preserves its target.
minos=$(otool -l "$app/Contents/MacOS/soret-desktop" | awk '
    $1 == "cmd" { cmd = $2 }
    cmd == "LC_BUILD_VERSION" && $1 == "minos" { print $2; exit }
    cmd == "LC_VERSION_MIN_MACOSX" && $1 == "version" { print $2; exit }
')
[ -n "$minos" ] || { echo "Cannot determine the minimum macOS version" >&2; exit 1; }

# Rasterize the vector once at its intrinsic 1024px size, then supply every
# standard iconset scale, including separate Retina slots at the same pixel size.
sips -s format png assets/icon.svg --out "$work/icon.png" >/dev/null
for size in 16 32 128 256 512; do
    sips -z "$size" "$size" "$work/icon.png" --out "$icons/icon_${size}x${size}.png" >/dev/null
    double=$((size * 2))
    sips -z "$double" "$double" "$work/icon.png" --out "$icons/icon_${size}x${size}@2x.png" >/dev/null
done
icon="$app/Contents/Resources/Soret.icns"
iconutil -c icns -o "$icon" "$icons"
test -s "$icon"
iconutil -c iconset -o "$work/verify.iconset" "$icon"
test -s "$work/verify.iconset/icon_512x512@2x.png"

cat > "$app/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>Soret</string>
  <key>CFBundleDisplayName</key><string>Soret</string>
  <key>CFBundleIdentifier</key><string>cc.soret.desktop</string>
  <key>CFBundleExecutable</key><string>soret-desktop</string>
  <key>CFBundleIconFile</key><string>Soret</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleVersion</key><string>$version</string>
  <key>CFBundleShortVersionString</key><string>$version</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>LSMinimumSystemVersion</key><string>$minos</string>
</dict>
</plist>
PLIST
plutil -lint "$app/Contents/Info.plist"
codesign --force --deep --sign - "$app"
codesign --verify --strict --deep "$app"
rm -rf dist/Soret.app
mv "$app" dist/Soret.app
echo "Built dist/Soret.app"
