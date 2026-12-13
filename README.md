# Catchapage

Catchapage opens a list of URLs in Chromium and saves full-page PNGs, HTML snapshots, and optional offline MHTML archives for each selected device. The local web app manages capture profiles, URL lists, schedules, and results.

<!-- screenshots:start -->

## Screenshots

![Overview](docs/screenshots/overview.png)

<details>
<summary>Runs, capture details, schedules, profiles, and updates</summary>

### Run history

![Run history](docs/screenshots/runs.png)

### Capture details

![Capture details](docs/screenshots/capture.png)

### Schedules

![Schedules](docs/screenshots/schedules.png)

### Capture profile

![Capture profile](docs/screenshots/profile.png)

### Settings and updates

![Settings and updates](docs/screenshots/settings.png)

</details>

<!-- screenshots:end -->

## Install and start

### Install Catchapage

Choose an installer for your operating system and processor from [GitHub Releases](https://github.com/sametcn99/catchapage/releases/latest).

| Platform | Installer suffix | Install and launch |
| --- | --- | --- |
| Windows 11 | `windows-x64-setup.exe` or `windows-arm64-setup.exe` | Run Setup for the current user. Open Catchapage from Start. |
| macOS 14+ | `macos-x64.pkg` for Intel or `macos-arm64.pkg` for Apple silicon | Open the installer, then launch Catchapage from Applications. |
| Debian, Ubuntu, Mint, Pop!_OS | `.deb` | `sudo apt install ./FILE.deb` |
| Fedora, RHEL, Rocky, AlmaLinux | `.rpm` | `sudo dnf install ./FILE.rpm` |
| openSUSE | `.rpm` | `sudo zypper install ./FILE.rpm` |
| Arch, Manjaro, EndeavourOS | `.pkg.tar.zst` | `sudo pacman -U ./FILE.pkg.tar.zst` |
| Linux user installation, including other package managers and immutable systems | `.run` | `sh ./FILE.run` installs the executable and menu shortcut without sudo. |
| Linux portable, glibc | `.AppImage` | `chmod +x ./FILE.AppImage` and then `./FILE.AppImage`. Without FUSE use `./FILE.AppImage --appimage-extract-and-run`. |

On Linux, run `uname -m` and choose `linux-x64` for x86_64 or `linux-arm64` for aarch64. Replace `FILE` with the downloaded filename up to the suffix. Choose one format. The system packages add a menu entry and the `catchapage` command. To add an AppImage to the menu, move it to a permanent location and pass `--install-launcher` when launching it.

The self-extracting `.run` includes both glibc and musl builds. It needs a POSIX shell, standard Unix tools, tar and gzip. It installs under `~/.local/opt/catchapage` with a link at `~/.local/bin/catchapage`. On Alpine, install `libstdc++`, `chromium` and `xdg-utils` with apk before running it. The musl build uses the distribution's Chromium from `/usr/bin`. Browser features depend on that version. On systems with nonstandard ELF loaders such as NixOS, configure compatibility for dynamically linked binaries first. Scheduling requires a systemd user session. The Linux ZIP is a portable glibc alternative. Extract it to a permanent folder and run `./Catchapage --install-launcher`.

Portable ZIPs are available for Windows and macOS too. Extract the Windows ZIP and open `Catchapage.exe`. On macOS, move the extracted `Catchapage.app` to Applications and open it.

The standalone build includes the app, the browser-based interface, and the Bun runtime. Except on musl, select **Install Chromium** in **New capture** or **Settings** to download the capture browser once. Chromium is stored under the Catchapage data directory. You can also pass `--install-browser` to the executable. On Linux, add `--with-deps` if you need Chromium's system libraries. Windows on Arm runs the Catchapage executable natively and Playwright's Chromium through Windows x64 emulation.

Windows installers are unsigned. macOS apps use ad hoc signing and the macOS installer is distributed without Apple signing or notarization. Windows SmartScreen or macOS Gatekeeper may require approval according to your device’s security policy. The release includes `SHA256SUMS` for the installers and ZIPs.

To build an executable locally, run `bun install --frozen-lockfile` and then `bun run executable`. The file appears in `dist/executables/`. Build for another platform with `bun run executable --target bun-windows-x64` or `bun run executable --target bun-darwin-arm64`. Run `python scripts/package-executable.py <target> --installer` to make a portable ZIP and an installer in `dist/release/`. Use NSIS for Windows, macOS with Xcode command-line tools for macOS, and nFPM v2.49.2 with squashfs-tools for Linux. For example, after building the native Linux x64 executable, run the following commands. Packaging downloads a checksum-pinned AppImage runtime on first use. Substitute `arm64` for `x64` on ARM64.

```sh
go install github.com/goreleaser/nfpm/v2/cmd/nfpm@v2.49.2
export PATH="$(go env GOPATH)/bin:$PATH"
bun scripts/build-executable.ts --target bun-linux-x64-musl
python scripts/package-executable.py linux-x64 --installer
bash scripts/verify-linux.sh
```

Verification uses dpkg, rpm and bsdtar and runs in a temporary home directory.

### Update an installation

Open **Settings → Software updates** to check for updates and download the verified package for your device. Once the browser finishes downloading, select **Exit Catchapage** and run the installer. On Linux, Settings checks the installation path and distribution family. Rerun the `.run` installer for user installations. For AppImage, make the download executable and replace the original file at the same path. For ZIP installations, download the ZIP from **View release** and replace the extracted executable. You can turn automatic checks off in Settings and use **Check for updates** whenever you want.

Settings, schedules, and captures live in your data folder and survive installation and updates. On Windows, **Exit Catchapage** waits for its worker to stop, and opening the app again resumes scheduling. If Setup still reports the executable is in use, close any other copy of Catchapage before retrying. On macOS and Linux, relaunch the app and select **Register again** in **Schedules** to restart the worker on the new version. Also select **Register again** after switching from the source build or moving a portable executable to point schedules at the new location.

### Source checkout and prebuilt ZIP

Use Bun 1.4.4 or newer on Linux, Windows, or macOS. Run these commands from the application directory.

```sh
bun install --frozen-lockfile
bun run setup
bun start
```

Setup builds the app and installs Playwright Chromium. On Linux, if browser system libraries are missing, run `bun --bun playwright install --with-deps chromium`. The app prefers `http://127.0.0.1:4318`. If that port is occupied, the operating system assigns an available loopback port. The top bar shows the actual port. Launching Catchapage again for the same data folder opens the existing server with a fresh one-time link. Use `--port 0 --no-open` to start a separate ephemeral server for automation. If the browser does not open automatically, use the link printed in the terminal. To use another port and open it manually, run `bun start --port 4320 --no-open`.

The release ZIP without a platform suffix is the prebuilt package for Bun. Extract it and run:

```sh
bun install --production --frozen-lockfile
bun --bun playwright install chromium
bun start
```

Use **Settings → Software updates → View release** to find the latest prebuilt ZIP for Bun.

## Capture pages

1. In **Capture profiles**, choose devices, timing, and archive options. Open a device's settings to override its viewport, screen size, scale, language, time zone, theme, or user agent.
2. In **URL lists**, enter addresses individually or paste Markdown, prose or a list into **Paste URLs in bulk**. Select **Add** to insert the detected URLs, review them, then select **Save list**. Duplicate addresses are skipped. If the list reaches 250 entries, remaining addresses stay in the paste field until you clear it or make room. For dynamic pages, use **Page-specific readiness** to specify CSS selectors for an element that must be visible and a loader that must be hidden.
3. In **New capture**, choose a profile and one or more URL lists. The selection shows the number of pages per device. Use **Runs** to filter or sort past captures, inspect each device result, and download individual artifacts or a ZIP.

Change the output directory in **Settings**. Each queued capture keeps a copy of its effective configuration. The database and default output folder live under `${XDG_DATA_HOME:-~/.local/share}/catchapage` on Linux, `%LOCALAPPDATA%\Catchapage` on Windows, and `~/Library/Application Support/Catchapage` on macOS. A fresh install starts with an empty database.

Logs and result metadata mask URL query and fragment values. Captured content in PNG, HTML, and MHTML can still contain sensitive page data.

In **Runs**, open a run to inspect **Run files**. The log and manifest cover all URLs and devices. Both remain independent of the selected device result. **Saved in** shows the device capture’s local folder. This absolute path stays out of the exported manifest.

Select **HTML** under a device result to render the snapshot at the captured viewport. **Open in new tab** opens the same preview in a separate tab. The sandbox blocks scripts and external resources, so linked styles and images may be missing. For an offline archive with captured assets, enable MHTML before capture, then download the MHTML file and open it in a Chromium-based browser.

**Source** shows the HTML in a read-only Monaco editor. Prettier formats it locally and falls back to the original source if formatting fails. **Download** always saves the original HTML.

### Choose a network policy

Under **Capture profiles → Advanced network**, choose the network access for a profile. Select that profile when scheduling or starting a capture. Chromium's own sandbox is required for every profile. After updating an installation with a running worker, select **Register again** in **Schedules** to restart it with the current policies.

- **Public internet** limits browser connections to public IPv4 and IPv6 addresses on the configured ports. New profiles start here and require HTTPS. You can change the allowed ports or turn off the HTTPS restriction for a specific profile.
- **Trusted destinations** limits connections to listed host and port pairs. Enter one HTTP or HTTPS origin per line, including any separately hosted resources. This mode supports explicitly listed private and loopback services.
- **Proxy-only isolation** sends the browser through a private broker and the specified SOCKS5 endpoint. The broker resolves site names with the configured HTTPS DNS JSON resolver through that proxy, validates the results, and connects by numeric address. Enter an optional HTTPS exit-check URL you control that returns a plain IP or a JSON object with an `ip` field. The result and timestamp appear in run details. Use a trusted proxy reached through an encrypted tunnel or private network.
- **Existing network settings** preserves direct connections, custom DNS and host mappings, and the original SOCKS5 routing for profiles using those settings.

Linux provides network and filesystem isolation for proxy-only mode and as an opt-in for public and trusted policies. It needs unprivileged user namespaces, util-linux, iproute2, and either `pivot_root` or BusyBox. The browser then runs with a private filesystem and network namespace. Its only connection to the host is the run's policy broker. Unsupported or restricted hosts fail the isolated launch. Windows and macOS support the Chromium sandbox and broker policies with their native browser. Run the Linux application in a Linux VM if you need namespace isolation on those hosts.

On Ubuntu with AppArmor user namespace restrictions, check the permissions of the **background service** as well as the terminal session. The worker needs permission to create user namespaces for the bundled Chromium and, for isolated profiles, the Linux namespace launcher. Ask the host administrator to use narrowly scoped service or executable policies with [Chromium's AppArmor guidance](https://chromium.googlesource.com/chromium/src/+/main/docs/security/apparmor-userns-restrictions.md), or use a Linux host that already permits the required namespaces.

Proxy routing changes the exit IP. Personalized links, accounts, and browser fingerprints can still identify or link captures.

### Block ads and trackers

In **Capture profiles → Advanced network**, turn on **Use uBlock Origin Lite** and save the profile. Catchapage verifies the [official uBlock Origin Lite package](https://github.com/uBlockOrigin/uBOL-home) before each preparation and extracts it into a private temporary folder for Chromium. Use **Settings → Prepare uBlock Origin Lite** before a proxy-only capture that uses the extension. Ordinary captures can download the package when automatic downloads are enabled.

The extension uses Complete mode and enables up to Chromium's limit of 50 bundled filter lists. Catchapage prioritizes default and global lists, followed by regional lists that match the device's language. During setup it splits large cosmetic rules so Chromium can apply all their selectors. The capture log and manifest record the applied filter settings.

### Store and share captures

Under **Output and retention** in a profile, set a retention period, the combined size limit for page artifacts per run, and the log size limit. Finished run snapshots drop the original URL entries by default. Saved URL lists remain available for future captures. Use **Settings → Security and privacy** to set a workspace artifact quota and control automatic GitHub update checks, ordinary extension downloads, and the local session duration. Automatic cleanup and **Delete run** remove records and their files through the worker.

In a screenshot preview, select **Prepare for sharing**. Drag over sensitive regions or enter their pixel coordinates, review the masked preview, then select **Export for sharing**. The exported `capture.png` contains the rendered pixels with opaque masks. Raw HTML, MHTML, logs, source URLs and the original filenames stay out of this export.

The local server uses a single-use launch link that expires in five minutes. A browser tab keeps its access token in session storage. Where IndexedDB is available, the browser also saves a non-exportable signing key so another tab in the same browser profile can reconnect during the configured session lifetime. Open the current address again using 127.0.0.1 or localhost. After expiry or a server restart, open Catchapage from its launcher or tray to get a fresh link.

## Optional system tray

In **Settings → System tray**, enable **Show Catchapage in the system tray**. The preference starts off and is saved per data folder. Close the browser tab and choose **Open Catchapage** from the icon to reopen the local interface. **Hide tray icon** turns the preference off without cancelling captures or changing schedules.

The web server or a running capture worker provides the icon. Enabling it does not register a login service. When both processes stop, the icon disappears. A registered worker can show it again after sign-in. If a desktop component is unavailable, the capture queue continues independently.

| Platform | Tray integration |
| --- | --- |
| Windows | Notification area using Windows PowerShell and Windows Forms. Check the hidden icons menu. |
| macOS | AppKit menu bar item through the system JavaScript interpreter (osascript). |
| Linux, Wayland or X11 | StatusNotifierItem and DBusMenu on the user session bus. Enable a tray host in the panel, such as the KDE Plasma system tray or Waybar tray module. GNOME may need [AppIndicator and KStatusNotifierItem Support](https://extensions.gnome.org/extension/615/appindicator-support/). |
| Legacy X11 | An XEmbed panel, DISPLAY, Python 3, PyGObject and GTK 3 are needed for the fallback. On Debian/Ubuntu the optional packages are python3-gi and gir1.2-gtk-3.0. |

The integration follows desktop protocols and cannot create a tray area on a panel that lacks one. Headless sessions have no visible tray. The existing Linux package and background service requirements still apply.

## Schedule background captures

In **Schedules**, create a one-time, daily, weekly, or interval capture with one or more URL lists. Each trigger uses the latest saved contents of those lists. Edits do not affect runs already queued. Remove a list from all schedules before deleting it.

Both manual and scheduled captures combine lists into one run in selection order. Entries from later lists are skipped if the same URL and both page-specific selectors already appeared in an earlier list. Different selector settings produce separate captures.

On first activation, Catchapage registers with the user's systemd manager on Linux, Task Scheduler on Windows, or launchd on macOS. The background process continues after you close the browser and web server, while your operating system session remains signed in. Times missed during sleep or while signed out are skipped.

When you reopen Catchapage, **Schedules** shows the worker status, the next scheduled time, and the trigger history. Pausing a schedule affects future triggers. Cancel an in-progress capture from its run details.

The system registration uses the absolute paths to the application and Bun. If either moves, select **Register again** in **Schedules** or run the following.

```sh
bun start --register-worker
```

To remove the background worker registration, run `bun start --unregister-worker` or pass `--unregister-worker` to the standalone executable. Your database and captures stay on disk.

## Verify

```sh
bun run typecheck
bun run lint
bun run test
bun run test:e2e
bun run test:native
```

The unit and integration suite covers capture fixtures, queue and schedule state, MHTML handling, and recovery. For its line-coverage report, use `bun run test --coverage`. The browser and API suite exercises a compiled app in separate processes.

The native test requires a signed-in user session and a built app. It uses its own temporary database and system registration, closes the browser and web server, verifies a scheduled capture, tests worker crash recovery, cancellation, and missed schedules, and removes its registration. On Linux the test requires `systemctl --user` access and the namespace isolation dependencies listed above.

To verify automatic startup at sign-in, enable a future schedule, sign out, sign back in, and leave the web server closed until the scheduled time passes. Reopen the app and check the run history.

Refresh the README screenshots with synthetic data by running `bun run screenshots` from a source checkout after installing Chromium. The script uses a temporary workspace.

## Community

See the [contribution guide](CONTRIBUTING.md) for development and testing. Report vulnerabilities through the [security policy](SECURITY.md).

## License

Catchapage is available under the [MIT License](LICENSE).
