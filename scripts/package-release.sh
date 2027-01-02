#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
case "$(uname -s)-$(uname -m)" in
    Darwin-arm64) target=macos-arm64 ;;
    Linux-x86_64) target=linux-x86_64 ;;
    *) echo "Release builds require Apple silicon or x86_64 Linux." >&2; exit 1 ;;
esac

version=${SORET_VERSION:-0.2.0}
nl='
'
case "$version" in
    ''|.|..|*"$nl"*|*[!0-9A-Za-z.+-]*)
        echo "Invalid release version: $version" >&2
        exit 2
        ;;
esac
if [ -L dist ]; then
    echo "Refusing symlinked dist directory." >&2
    exit 1
fi
mkdir -p dist
work=$(mktemp -d dist/.release.XXXXXXXX)
trap 'rm -rf "$work"' EXIT
folder="soret-$version-$target"
stage="$work/$folder"
mkdir -p "$stage/assets"
test -s web/soret.wasm
cp soret-server soret-mcp soret-cli README.md LICENSE "$stage/"
cp assets/icon.svg "$stage/assets/"
cp -R web "$stage/"
rm -rf "$stage/web/tests"
case "$target" in
    macos-arm64)
        scripts/package-macos-app.sh --version "$version"
        test -x dist/Soret.app/Contents/MacOS/soret-mcp
        cp -R dist/Soret.app "$stage/"
        codesign --verify --deep --strict "$stage/Soret.app"
        ;;
    linux-x86_64)
        mkdir "$stage/scripts"
        cp soret-desktop "$stage/"
        cp scripts/soret.desktop "$stage/scripts/"
        # Blood embeds /usr/local/lib for development. Ship a relocatable Vulkan renderer.
        mkdir "$stage/lib"
        cp /usr/local/lib/libwgpu_native.so "$stage/lib/"
        cp /usr/local/share/licenses/wgpu-native/LICENSE.MIT "$stage/lib/wgpu-native.LICENSE"
        patchelf --set-rpath "\$ORIGIN/lib" "$stage/soret-desktop"
        ldd "$stage/soret-desktop" | grep -F "$stage/lib/libwgpu_native.so"
        "$stage/soret-desktop" --help
        ;;
esac
if [ -L dist ] || [ -L "dist/soret-$target.tar.gz" ]; then
    echo "Refusing symlinked dist output path." >&2
    exit 1
fi
COPYFILE_DISABLE=1 tar -czf "dist/soret-$target.tar.gz" -C "$work" "$folder"
echo "Packaged dist/soret-$target.tar.gz"
