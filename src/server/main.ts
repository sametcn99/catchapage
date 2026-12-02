import { spawn } from "node:child_process"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { parseArgs } from "node:util"
import { serve } from "./http.js"
import { defaultDataDir, installLinuxLauncher, WorkerService } from "./platform.js"
import { isExecutable, prepareExecutable } from "./runtime.js"
import { installedVersion } from "./updates.js"
import { worker } from "./worker.js"

async function main() {
  const { values } = parseArgs({
    options: {
      port: { type: "string", default: "4318" },
      "data-dir": { type: "string" },
      "no-open": { type: "boolean" },
      worker: { type: "boolean" },
      drain: { type: "boolean" },
      "register-worker": { type: "boolean" },
      "unregister-worker": { type: "boolean" },
      "install-browser": { type: "boolean" },
      "install-launcher": { type: "boolean" },
      "with-deps": { type: "boolean" },
      version: { type: "boolean" },
    },
  })
  if (values.version) {
    console.log(`Catchapage ${installedVersion}`)
    return
  }
  if (values["install-launcher"]) {
    if (!isExecutable)
      throw new Error("Use the standalone executable to install the application launcher.")
    console.log(`Catchapage launcher: ${await installLinuxLauncher(process.execPath)}`)
    return
  }
  const dataDir = resolve(values["data-dir"] ?? defaultDataDir())
  const executable = await prepareExecutable(dataDir)
  if (values["install-browser"]) {
    if (!executable) throw new Error("Use bun run setup in a source checkout.")
    await executable.installBrowser(Boolean(values["with-deps"]))
    return
  }
  if (values["with-deps"]) throw new Error("--with-deps requires --install-browser.")
  const entry = executable ? null : fileURLToPath(import.meta.url)
  if (values.worker || values.drain) {
    await worker(dataDir, Boolean(values.worker))
    return
  }
  const service = new WorkerService(dataDir, entry)
  if (values["register-worker"]) {
    await service.install(true)
    return
  }
  if (values["unregister-worker"]) {
    await service.uninstall()
    return
  }
  const port = Number(values.port)
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("Invalid port.")
  const { server, link } = await serve({
    dataDir,
    entry,
    webDir: entry ? join(dirname(entry), "..", "web") : "",
    executable,
    port,
  })
  console.log(`Catchapage: ${link}`)
  const stop = () => {
    server.close()
    server.closeIdleConnections()
  }
  process.once("SIGTERM", stop)
  process.once("SIGINT", stop)
  if (!values["no-open"]) {
    const commands =
      process.platform === "darwin"
        ? ["open", link]
        : process.platform === "win32"
          ? ["rundll32.exe", "url.dll,FileProtocolHandler", link]
          : ["xdg-open", link]
    const browser = spawn(commands[0], commands.slice(1), {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    })
    browser.on("error", () =>
      console.error("Could not open the browser. Open the link printed in the terminal."),
    )
    browser.unref()
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
})
