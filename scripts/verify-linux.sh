#!/usr/bin/env bash
set -euo pipefail
version=$(python -c 'import json; print(json.load(open("package.json"))["version"])')
arch=$(uname -m)
case $arch in
    x86_64) cpu=x64 ;;
    aarch64) cpu=arm64 ;;
    *) exit 1 ;;
esac
base="$PWD/dist/release/catchapage-v$version-linux-$cpu"
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
export HOME="$stage/test home"
export XDG_DATA_HOME="$HOME/data"
mkdir -p "$XDG_DATA_HOME/catchapage"
echo keep > "$XDG_DATA_HOME/catchapage/test"
check_version() {
    test "$("$@" --version)" = "Catchapage $version"
}
test "$(dpkg-deb -f "$base.deb" Architecture)" = "$(dpkg --print-architecture)"
test "$(rpm --dbpath "$stage" -qp --qf '%{ARCH}' "$base.rpm")" = "$arch"
bsdtar -xOf "$base.pkg.tar.zst" .PKGINFO | grep -Fx "arch = $arch"
dpkg-deb -x "$base.deb" "$stage/deb"
for fmt in rpm pkg.tar.zst; do
    mkdir "$stage/$fmt"
    bsdtar -xf "$base.$fmt" -C "$stage/$fmt"
done
for fmt in deb rpm pkg.tar.zst; do
    test -f "$stage/$fmt/usr/share/applications/catchapage.desktop"
    check_version "$stage/$fmt/usr/bin/catchapage"
done
chmod +x "$base.AppImage"
check_version "$base.AppImage" --appimage-extract-and-run
"$base.AppImage" --appimage-extract-and-run --install-launcher
desktop="$XDG_DATA_HOME/applications/catchapage.desktop"
grep -Fx "Exec=\"$base.AppImage\" --appimage-extract-and-run" "$desktop"
for attempt in 1 2; do
    sh "$base.run"
    check_version "$HOME/.local/bin/catchapage"
    grep -Fx "Exec=\"$HOME/.local/opt/catchapage/Catchapage\"" "$desktop"
    grep -Fx keep "$XDG_DATA_HOME/catchapage/test"
done
