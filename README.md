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

Use Bun 1.4.4 or newer on Linux, Windows, or macOS. Run these commands from the application directory.

```sh
bun install --frozen-lockfile
bun run setup
bun start
```

Setup builds the app and installs Playwright Chromium. On Linux, if browser system libraries are missing, run `bun --bun playwright install --with-deps chromium`. The app listens at `http://127.0.0.1:4318` by default. If the browser does not open automatically, use the link printed in the terminal. To use another port and open it manually, run `bun start --port 4320 --no-open`.

For the prebuilt [release ZIP](https://github.com/sametcn99/catchapage/releases/latest), extract it and run:

```sh
bun install --production --frozen-lockfile
bun --bun playwright install chromium
bun start
```

Check for new versions in **Settings → Software updates**. Catchapage checks GitHub Releases on startup and links to the latest release when an update is available.

## Capture pages

1. In **Capture profiles**, choose devices, timing, and archive options. Open a device's settings to override its viewport, screen size, scale, language, time zone, theme, or user agent.
2. In **URL lists**, enter addresses individually or paste a list. For dynamic pages, use **Page-specific readiness** to specify CSS selectors for an element that must be visible and a loader that must be hidden.
3. In **New capture**, choose a profile and a URL list. Use **Runs** to filter or sort past captures, inspect each device result, and download individual artifacts or a ZIP.

Change the output directory in **Settings**. Each queued capture keeps a copy of its effective configuration. The database and default output folder live under `${XDG_DATA_HOME:-~/.local/share}/catchapage` on Linux, `%LOCALAPPDATA%\Catchapage` on Windows, and `~/Library/Application Support/Catchapage` on macOS. A fresh install starts with an empty database.

Logs and result metadata mask URL query and fragment values. Captured content in PNG, HTML, and MHTML can still contain sensitive page data. The app previews HTML as source. Download the MHTML and open it in a Chromium-based browser to view the archived page offline.

### Block ads and trackers

In **Capture profiles → Advanced network**, turn on **Use uBlock Origin Lite** and save the profile. The switch applies to new manual and scheduled captures. Catchapage downloads and verifies the [official uBlock Origin Lite extension](https://github.com/uBlockOrigin/uBOL-home) on the first enabled run. Subsequent runs reuse the locally cached package.

The extension uses Complete mode and enables up to Chromium's limit of 50 bundled filter lists. Catchapage prioritizes default and global lists, followed by regional lists that match the device's language. During setup it splits large cosmetic rules so Chromium can apply all their selectors. The capture log and manifest record the applied filter settings.

## Schedule background captures

In **Schedules**, create a one-time, daily, weekly, or interval capture. On first activation, Catchapage registers with the user's systemd manager on Linux, Task Scheduler on Windows, or launchd on macOS. The background process continues after you close the browser and web server, while your operating system session remains signed in. Times missed during sleep or while signed out are skipped.

When you reopen Catchapage, **Schedules** shows the worker status, the next scheduled time, and the trigger history. Pausing a schedule affects future triggers. Cancel an in-progress capture from its run details.

The system registration uses the absolute paths to the application and Bun. If either moves, select **Register again** in **Schedules** or run the following.

```sh
bun start --register-worker
```

To remove the background worker registration, run `bun start --unregister-worker`. Your database and captures stay on disk.

## Verify

```sh
bun run typecheck
bun run lint
bun run test
bun run test:e2e
bun run test:native
```

The unit and integration suite covers capture fixtures, queue and schedule state, MHTML handling, and recovery. For its line-coverage report, use `bun run test --coverage`. The browser and API suite exercises a compiled app in separate processes.

The native test requires a signed-in user session and a built app. It uses its own temporary database and system registration, closes the browser and web server, verifies a scheduled capture, tests worker crash recovery, cancellation, and missed schedules, and removes its registration. On Linux, the current user must be able to access `systemctl --user`.

To verify automatic startup at sign-in, enable a future schedule, sign out, sign back in, and leave the web server closed until the scheduled time passes. Reopen the app and check the run history.

Refresh the README screenshots with synthetic data by running `bun run screenshots` from a source checkout after installing Chromium. The script uses a temporary workspace.

## Community

See the [contribution guide](CONTRIBUTING.md) for development and testing. Report vulnerabilities through the [security policy](SECURITY.md).

## License

Catchapage is available under the [MIT License](LICENSE).
