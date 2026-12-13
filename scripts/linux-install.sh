#!/bin/sh
set -eu
fail() { echo "$*" >&2; exit 1; }
[ "$(uname -s)-$(uname -m)" = "Linux-@ARCH@" ] || fail "Download the Catchapage installer for your CPU."
case "${HOME:-}" in /*) ;; *) fail "An absolute HOME is required." ;; esac
dir="$HOME/.local/opt/catchapage"
bin="$HOME/.local/bin"
link="$bin/catchapage"
target="$dir/Catchapage"
mkdir -p "$bin" "$dir"
[ ! -L "$dir" ] || fail "Refusing to replace a linked installation directory."
if [ -e "$link" ] || [ -L "$link" ]; then
    [ "$(readlink "$link")" = "$target" ] || fail "$link already exists. Move it before installing."
fi
for path in "$target" "$dir/LICENSE"; do
    [ ! -L "$path" ] && { [ ! -e "$path" ] || [ -f "$path" ]; } || fail "Unexpected file at $path."
done
stage=$(mktemp -d "$dir/.install.XXXXXX")
trap 'rm -rf "$stage"' EXIT
payload=Catchapage
if [ -e /lib/ld-musl-@ARCH@.so.1 ] && ! getconf GNU_LIBC_VERSION >/dev/null 2>&1; then
    payload=Catchapage-musl
fi
tail -n +@START@ "$0" | tar -xzf - -C "$stage" "$payload" LICENSE
chmod 755 "$stage/$payload"
[ "$("$stage/$payload" --version)" = "Catchapage @VERSION@" ] || fail "Cannot run this build. Check your Linux runtime and CPU."
mv -f "$stage/$payload" "$target"
mv -f "$stage/LICENSE" "$dir/LICENSE"
if [ ! -L "$link" ]; then ln -s "$target" "$link"; fi
"$target" --install-launcher
echo "Open Catchapage from your application menu or run $link"
if [ "$payload" = Catchapage-musl ]; then echo "Install your distribution's Chromium package before capturing."; fi
exit 0
