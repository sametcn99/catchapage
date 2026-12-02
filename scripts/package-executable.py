import argparse
import json
import os
import plistlib
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path
from platform import machine
from zipfile import ZIP_DEFLATED, ZipFile


ROOT = Path(__file__).resolve().parents[1]
TARGETS = (
    "linux-x64",
    "linux-arm64",
    "windows-x64",
    "windows-arm64",
    "darwin-x64",
    "darwin-arm64",
)

INSTRUCTIONS = {
    "windows": "Extract this ZIP and open Catchapage.exe.",
    "darwin": "Extract this ZIP, move Catchapage.app to Applications, and open it.",
    "linux": (
        "Extract this ZIP to a permanent folder. Run ./Catchapage to open the app, "
        "or run ./Catchapage --install-launcher once to add it to your application menu."
    ),
}


def build_installer(executable, stage, archive, platform, cpu, version):
    if platform == "windows":
        basename = archive.with_suffix("")
        output = basename.with_name(f"{basename.name}-setup.exe")
        compiler = shutil.which("makensis")
        if not compiler:
            compiler = shutil.which("makensis", path=r"C:\Program Files (x86)\NSIS")
        if not compiler:
            raise SystemExit("Install NSIS to build the Windows installer.")
        option = "/" if sys.platform == "win32" else "-"
        subprocess.run(
            [
                compiler,
                f"{option}DOUTPUT={output}",
                f"{option}DPAYLOAD={executable}",
                f"{option}DVERSION={version}",
                f"{option}DARCH={cpu}",
                ROOT / "scripts" / "windows-installer.nsi",
            ],
            check=True,
        )
    elif platform == "darwin":
        output = archive.with_suffix(".pkg")
        stage.chmod(0o755)
        properties = stage.parent / f"{stage.name}-components.plist"
        # Keep upgrades at the standard path that the background worker uses.
        try:
            properties.write_bytes(plistlib.dumps([{
                "BundleIsRelocatable": False,
                "BundleIsVersionChecked": True,
                "BundleOverwriteAction": "upgrade",
                "RootRelativeBundlePath": "Catchapage.app",
            }]))
            subprocess.run(
                [
                    "pkgbuild", "--root", stage, "--component-plist", properties,
                    "--identifier", "com.sametcn99.catchapage", "--version", version,
                    "--install-location", "/Applications", output,
                ],
                check=True,
            )
        finally:
            properties.unlink(missing_ok=True)
    else:
        output = archive.with_suffix(".deb")
        debian_arch = {"x64": "amd64", "arm64": "arm64"}[cpu]
        with tempfile.TemporaryDirectory(prefix="catchapage-deb-") as directory:
            root = Path(directory)
            root.chmod(0o755)
            files = root / "usr" / "lib" / "catchapage"
            applications = root / "usr" / "share" / "applications"
            docs = root / "usr" / "share" / "doc" / "catchapage"
            commands = root / "usr" / "bin"
            control = root / "DEBIAN"
            for folder in (files, applications, docs, commands, control):
                folder.mkdir(parents=True)
            shutil.copy2(executable, files / "Catchapage")
            (commands / "catchapage").symlink_to("../lib/catchapage/Catchapage")
            shutil.copyfile(ROOT / "LICENSE", docs / "copyright")
            (applications / "catchapage.desktop").write_text(
                "[Desktop Entry]\nType=Application\nName=Catchapage\n"
                "Comment=Capture web pages locally\nExec=catchapage\nIcon=web-browser\n"
                "Terminal=false\nCategories=Network;\nStartupNotify=false\n",
                encoding="utf-8",
            )
            (control / "control").write_text(
                f"Package: catchapage\nVersion: {version}\nArchitecture: {debian_arch}\n"
                "Section: web\nPriority: optional\n"
                "Maintainer: Catchapage contributors <sametcn99@users.noreply.github.com>\n"
                "Depends: libc6, xdg-utils\n"
                "Homepage: https://github.com/sametcn99/catchapage\n"
                "Description: Local web page capture and archiving\n"
                " Capture pages on a schedule and save screenshots and HTML archives.\n",
                encoding="utf-8",
            )
            subprocess.run(["dpkg-deb", "--build", "--root-owner-group", root, output], check=True)
    print(output)


def package(target, installer):
    version = json.loads((ROOT / "package.json").read_text(encoding="utf-8"))["version"]
    platform, cpu = target.split("-", 1)
    suffix = ".exe" if platform == "windows" else ""
    binary = ROOT / "dist" / "executables" / f"catchapage-{version}-{target}{suffix}"
    if not binary.is_file():
        raise SystemExit(f"Build the {target} executable before packaging it.")

    release_target = target.replace("darwin-", "macos-")
    archive = (
        ROOT / "dist" / "release" / f"catchapage-v{version}-{release_target}.zip"
    )
    archive.parent.mkdir(parents=True, exist_ok=True)

    with tempfile.TemporaryDirectory(prefix="catchapage-release-") as directory:
        stage = Path(directory)
        if platform == "darwin":
            app = stage / "Catchapage.app"
            contents = app / "Contents"
            executable = contents / "MacOS" / "Catchapage"
            executable.parent.mkdir(parents=True)
            plist = {
                "CFBundleDisplayName": "Catchapage",
                "CFBundleExecutable": "Catchapage",
                "CFBundleIdentifier": "com.sametcn99.catchapage",
                "CFBundleInfoDictionaryVersion": "6.0",
                "CFBundleName": "Catchapage",
                "CFBundlePackageType": "APPL",
                "CFBundleShortVersionString": version,
                "CFBundleVersion": version,
                "LSMinimumSystemVersion": "14.0",
                "LSUIElement": True,
            }
            (contents / "Info.plist").write_bytes(plistlib.dumps(plist))
        else:
            executable = stage / f"Catchapage{suffix}"
        shutil.copyfile(binary, executable)
        executable.chmod(0o755)
        if platform == "darwin" and sys.platform == "darwin":
            subprocess.run(["codesign", "--force", "--sign", "-", app], check=True)
            subprocess.run(["codesign", "--verify", "--strict", app], check=True)

        host = "windows" if sys.platform == "win32" else sys.platform
        architecture = {"amd64": "x64", "x86_64": "x64", "aarch64": "arm64"}
        host_cpu = machine().lower()
        if target == f"{host}-{architecture.get(host_cpu, host_cpu)}":
            result = subprocess.run(
                [executable, "--version"], capture_output=True, text=True, check=True
            )
            if result.stdout.strip() != f"Catchapage {version}":
                raise SystemExit("The packaged executable reported an unexpected version.")

        if installer:
            if platform == "darwin" and host != "darwin":
                raise SystemExit("Build the macOS installer on macOS.")
            build_installer(executable, stage, archive, platform, cpu, version)

        shutil.copyfile(ROOT / "LICENSE", stage / "LICENSE")
        (stage / "README.txt").write_text(
            f"Catchapage {version}\n\n"
            f"{INSTRUCTIONS[platform]}\n\n"
            "Choose Install Chromium in Settings on first use.\n"
            "Keep the app in a stable location if you use scheduled captures.\n\n"
            "More information: https://github.com/sametcn99/catchapage#install-catchapage\n",
            encoding="utf-8",
        )
        with ZipFile(archive, "w", compression=ZIP_DEFLATED) as package_file:
            for file in sorted(stage.rglob("*")):
                if file.is_file():
                    package_file.write(file, file.relative_to(stage).as_posix())

    with ZipFile(archive) as package_file:
        bad_file = package_file.testzip()
        if bad_file:
            raise SystemExit(f"The ZIP checksum failed for {bad_file}.")
    print(archive)


if __name__ == "__main__":
    os.umask(0o022)
    parser = argparse.ArgumentParser()
    parser.add_argument("target", choices=TARGETS)
    parser.add_argument("--installer", action="store_true", help="Also build the platform installer.")
    args = parser.parse_args()
    package(args.target, args.installer)
