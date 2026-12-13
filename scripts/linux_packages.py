import hashlib
import json
import shutil
import subprocess
import tarfile
import tempfile
from pathlib import Path
from urllib.request import urlopen

ROOT = Path(__file__).resolve().parents[1]
RUNTIMES = {
    "x86_64": "2fca8b443c92510f1483a883f60061ad09b46b978b2631c807cd873a47ec260d",
    "aarch64": "00cbdfcf917cc6c0ff6d3347d59e0ca1f7f45a6df1a428a0d6d8a78664d87444",
}
DESKTOP = """[Desktop Entry]
Type=Application
Name=Catchapage
Comment=Capture web pages locally
Exec=catchapage
Icon=web-browser
Terminal=false
Categories=Network;
StartupNotify=false
"""


def app_image(stage, executable, output, arch):
    runtime = ROOT / "dist" / f"runtime-{arch}"
    if not runtime.exists():
        url = f"https://github.com/AppImage/type2-runtime/releases/download/20251108/runtime-{arch}"
        with urlopen(url, timeout=60) as response:
            runtime.write_bytes(response.read())
    if hashlib.sha256(runtime.read_bytes()).hexdigest() != RUNTIMES[arch]:
        raise SystemExit(f"Invalid AppImage runtime checksum for {runtime}")
    app = stage / "Catchapage.AppDir"
    app.mkdir()
    shutil.copy2(executable, app / "catchapage")
    shutil.copyfile(ROOT / "LICENSE", app / "LICENSE")
    (app / "catchapage.desktop").write_text(DESKTOP.replace("web-browser", "catchapage"))
    shutil.copyfile(ROOT / "scripts/catchapage.svg", app / "catchapage.svg")
    (app / ".DirIcon").symlink_to("catchapage.svg")
    launcher = app / "AppRun"
    launcher.write_text('#!/bin/sh\nexport CATCHAPAGE_APPIMAGE="$APPIMAGE"\nexec "$(dirname "$0")/catchapage" "$@"\n')
    launcher.chmod(0o755)
    image = stage / "filesystem"
    subprocess.run(["mksquashfs", app, image, "-all-root", "-noappend", "-no-progress",
                    "-quiet", "-comp", "zstd"], check=True)
    with output.open("wb") as dest:
        for source in (runtime, image):
            with source.open("rb") as stream:
                shutil.copyfileobj(stream, dest)
    output.chmod(0o755)


def build_linux(executable, archive, cpu, version):
    arch = {"x64": "x86_64", "arm64": "aarch64"}[cpu]
    musl = ROOT / "dist/executables" / f"catchapage-{version}-linux-{cpu}-musl"
    if not musl.is_file():
        raise SystemExit(f"Build bun-linux-{cpu}-musl before packaging.")
    with tempfile.TemporaryDirectory(prefix="catchapage-linux-") as directory:
        stage = Path(directory)
        desktop = stage / "catchapage.desktop"
        desktop.write_text(DESKTOP)
        config = stage / "nfpm.yaml"
        config.write_text(json.dumps({
            "name": "catchapage", "version": version, "platform": "linux",
            "arch": "amd64" if cpu == "x64" else "arm64",
            "maintainer": "Catchapage contributors <sametcn99@users.noreply.github.com>",
            "description": "Local web page capture and archiving",
            "homepage": "https://github.com/sametcn99/catchapage", "license": "MIT",
            "depends": ["glibc", "xdg-utils"],
            "overrides": {"deb": {"depends": ["libc6", "xdg-utils"]}},
            "contents": [
                {"src": str(executable), "dst": "/usr/lib/catchapage/Catchapage"},
                {"type": "symlink", "src": "../lib/catchapage/Catchapage", "dst": "/usr/bin/catchapage"},
                {"src": str(desktop), "dst": "/usr/share/applications/catchapage.desktop"},
                {"src": str(ROOT / "LICENSE"), "dst": "/usr/share/doc/catchapage/copyright"},
            ],
        }))
        for fmt, suffix in (("deb", ".deb"), ("rpm", ".rpm"), ("archlinux", ".pkg.tar.zst")):
            subprocess.run(["nfpm", "package", "-f", config, "-p", fmt,
                            "-t", archive.with_suffix(suffix)], check=True)
        app_image(stage, executable, archive.with_suffix(".AppImage"), arch)

    header = (ROOT / "scripts/linux-install.sh").read_text()
    header = header.replace("@ARCH@", arch).replace("@VERSION@", version)
    header = header.replace("@START@", str(header.count("\n") + 1))
    output = archive.with_suffix(".run")
    with output.open("wb") as stream:
        stream.write(header.encode())
        with tarfile.open(fileobj=stream, mode="w:gz", compresslevel=4) as payload:
            payload.add(executable, "Catchapage")
            payload.add(musl, "Catchapage-musl")
            payload.add(ROOT / "LICENSE", "LICENSE")
    output.chmod(0o755)
