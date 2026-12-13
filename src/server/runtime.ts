import { spawn } from "node:child_process"
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { access } from "node:fs/promises"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { unzipSync } from "fflate"

const require = createRequire(import.meta.url)
const embeddedFiles = Bun.embeddedFiles as File[]
const browserArchive = embeddedFiles.find((file) => file.name === "playwright.zip")
export const isExecutable = Boolean(browserArchive)
let runtime: typeof import("playwright") | undefined

export const browserRuntime = (): typeof import("playwright") =>
  (runtime ??= require("playwright") as typeof import("playwright"))

declare const CATCHAPAGE_MUSL: boolean | undefined
const musl = typeof CATCHAPAGE_MUSL !== "undefined" && CATCHAPAGE_MUSL
export function systemChromium() {
  if (!musl) return undefined
  return (
    ["/usr/bin/chromium", "/usr/bin/chromium-browser"].find((path) => existsSync(path)) ??
    "/usr/bin/chromium"
  )
}

export const appImage =
  isExecutable && process.platform === "linux" && process.env.CATCHAPAGE_APPIMAGE?.startsWith("/")
    ? process.env.CATCHAPAGE_APPIMAGE
    : undefined
export const applicationPath = appImage || process.execPath
export const extractAppImage = Boolean(
  appImage && dirname(process.execPath).includes("/appimage_extracted_"),
)

export function applicationCommand(entry: string | null, ...args: string[]) {
  return entry
    ? [process.execPath, "--no-env-file", entry, ...args]
    : [applicationPath, ...(extractAppImage ? ["--appimage-extract-and-run"] : []), ...args]
}

export async function prepareExecutable(dataDir: string) {
  if (!browserArchive) return undefined
  const configured = process.env.PLAYWRIGHT_BROWSERS_PATH
  process.env.PLAYWRIGHT_BROWSERS_PATH =
    configured && configured !== "0" ? resolve(configured) : join(dataDir, "browsers")
  const directory = mkdtempSync(join(tmpdir(), "catchapage-runtime-"))
  const cleanup = () => {
    try {
      rmSync(directory, { recursive: true, force: true })
    } catch {
      // Antivirus and browser installer processes can briefly lock files on Windows.
    }
  }
  try {
    const files = unzipSync(new Uint8Array(await browserArchive.arrayBuffer()))
    for (const [relative, bytes] of Object.entries(files)) {
      const parts = relative.split("/")
      if (parts.some((part) => !part || part === "." || part === ".." || /[\\:]/.test(part))) {
        throw new Error("Invalid path in the embedded Playwright runtime.")
      }
      const file = join(directory, ...parts)
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
      writeFileSync(file, bytes, { mode: 0o600 })
    }
    runtime = require(join(directory, "index.js")) as typeof import("playwright")
    process.once("exit", cleanup)
  } catch (error) {
    cleanup()
    throw error
  }

  const web = new Map(
    embeddedFiles
      .filter((file) => file.name.startsWith("web/"))
      .map((file) => [file.name.slice("web/".length), file]),
  )
  let installer: Promise<void> | undefined
  const install = (withDeps: boolean) =>
    (installer ??= new Promise<void>((resolve, reject) => {
      const child = spawn(
        process.execPath,
        [
          "--no-env-file",
          join(directory, "cli.js"),
          "install",
          ...(withDeps ? ["--with-deps"] : []),
          "chromium",
        ],
        {
          env: { ...process.env, BUN_BE_BUN: "1", PLAYWRIGHT_SKIP_BROWSER_GC: "1" },
          cwd: directory,
          stdio: "inherit",
          windowsHide: true,
        },
      )
      child.once("error", reject)
      child.once("exit", (code) => {
        if (code === 0) resolve()
        else
          reject(
            new Error(
              "Chromium could not be installed. Check the application console and try again.",
            ),
          )
      })
    }).finally(() => {
      installer = undefined
    }))
  return {
    web,
    browserReady: () =>
      access(systemChromium() ?? browserRuntime().chromium.executablePath()).then(
        () => true,
        () => false,
      ),
    installBrowser: musl
      ? async () => {
          const browser = systemChromium()
          if (!browser || !existsSync(browser))
            throw new Error(
              "Install the Chromium package with your Linux package manager, then reload Catchapage.",
            )
        }
      : install,
  }
}

export type ExecutableAssets = NonNullable<Awaited<ReturnType<typeof prepareExecutable>>>
