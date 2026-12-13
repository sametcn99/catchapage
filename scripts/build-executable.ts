import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { parseArgs } from "node:util"
import { zipSync } from "fflate"

const root = fileURLToPath(new URL("../", import.meta.url))
const require = createRequire(import.meta.url)
const { values } = parseArgs({
  args: process.argv.slice(2),
  options: { target: { type: "string" } },
})
const host = process.platform === "win32" ? "windows" : process.platform
const target = values.target ?? `bun-${host}-${process.arch}`
if (
  !/^bun-linux-(x64|arm64)-musl$/.test(target) &&
  !/^bun-(?:linux|darwin|windows)-(?:x64|arm64)(?:-baseline|-modern)?$/.test(target)
) {
  throw new Error(
    "Use a Bun executable target such as bun-linux-x64, bun-windows-x64 or bun-darwin-arm64.",
  )
}
const windows = target.startsWith("bun-windows-")
const { version } = (await Bun.file(join(root, "package.json")).json()) as { version: string }
const outputDirectory = join(root, "dist", "executables")
const output = join(
  outputDirectory,
  `catchapage-${version}-${target.slice(4)}${windows ? ".exe" : ""}`,
)

const playwright = createRequire(require.resolve("playwright/package.json"))
const browserDirectory = dirname(playwright.resolve("playwright-core/package.json"))
const files: Record<string, Uint8Array> = Object.create(null)
async function collect(directory: string, prefix = "") {
  for (const item of await readdir(directory, { withFileTypes: true })) {
    if (item.name === ".local-browsers") continue
    const relative = `${prefix}${item.name}`
    const file = join(directory, item.name)
    if (item.isDirectory()) await collect(file, `${relative}/`)
    else if (item.isFile()) files[relative] = await readFile(file)
  }
}

const temporary = await mkdtemp(join(tmpdir(), "catchapage-build-"))
try {
  await collect(browserDirectory)
  const payload = join(temporary, "playwright.zip")
  await writeFile(payload, zipSync(files, { level: 6 }))
  await mkdir(outputDirectory, { recursive: true })
  const build = Bun.spawn(
    [
      process.execPath,
      "build",
      "src/server/main.ts",
      "--compile",
      `--target=${target}`,
      "--external",
      "playwright",
      // dbus-next only probes X11 when no bus address is supplied. We always pass one.
      "--external",
      "x11",
      "--no-compile-autoload-dotenv",
      "--no-compile-autoload-bunfig",
      "--define",
      `CATCHAPAGE_EXECUTABLE_VERSION=${JSON.stringify(version)}`,
      "--define",
      `CATCHAPAGE_MUSL=${target.endsWith("-musl")}`,
      "--asset",
      "dist/web",
      "--asset",
      payload,
      ...(windows && process.platform === "win32"
        ? ["--windows-title=Catchapage", `--windows-version=${version}.0`]
        : []),
      "--outfile",
      output,
    ],
    { cwd: root, stdout: "inherit", stderr: "inherit" },
  )
  if ((await build.exited) !== 0) throw new Error("Catchapage executable compilation failed.")
  console.log(output)
} finally {
  await rm(temporary, { recursive: true, force: true })
}
