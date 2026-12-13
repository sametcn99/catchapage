import { randomUUID } from "node:crypto"
import { existingLaunch } from "./instance.js"
import { openBrowser } from "./tray.js"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { parseArgs } from "node:util"
import { serve } from "./http.js"
import { defaultDataDir, installLinuxLauncher, WorkerService } from "./platform.js"
import { applicationPath, isExecutable, prepareExecutable } from "./runtime.js"
import { installedVersion } from "./updates.js"
import { worker } from "./worker.js"

async function main() {
  const { values } = parseArgs({
    options: {
      port: { type: "string", default: "4318" },
      "data-dir": { type: "string" },
      "no-open": { type: "boolean" },
      "tray-helper": { type: "boolean" },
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
  if (values["tray-helper"]) {
    if (process.platform !== "linux") throw new Error("Unexpected tray helper platform.")
    const { linuxTray } = await import("./tray-linux.js")
    await linuxTray()
    return
  }
  if (values.version) {
    console.log(`Catchapage ${installedVersion}`)
    return
  }
  if (values["install-launcher"]) {
    if (!isExecutable)
      throw new Error("Use the standalone executable to install the application launcher.")
    console.log(`Catchapage launcher: ${await installLinuxLauncher(applicationPath)}`)
    return
  }
  const dataDir = resolve(values["data-dir"] ?? defaultDataDir())
  const port = Number(values.port)
  const interactive =
    !values.worker &&
    !values.drain &&
    !values["install-browser"] &&
    !values["register-worker"] &&
    !values["unregister-worker"] &&
    !values["with-deps"]
  if (interactive && (!Number.isInteger(port) || port < 0 || port > 65535))
    throw new Error("Invalid port.")
  // Explicit ephemeral headless launches are independent for automation.
  const instance = interactive && !(port === 0 && values["no-open"]) ? randomUUID() : undefined
  function present(link: string) {
    console.log(`Catchapage: ${link}`)
    if (!values["no-open"]) openBrowser(link)
  }
  if (instance) {
    const active = await existingLaunch(dataDir)
    if (active) return present(active)
  }
  const executable = await prepareExecutable(dataDir)
  if (values["install-browser"]) {
    if (!executable) throw new Error("Use bun run setup in a source checkout.")
    await executable.installBrowser(Boolean(values["with-deps"]))
    return
  }
  if (values["with-deps"]) throw new Error("--with-deps requires --install-browser.")
  const entry = executable ? null : fileURLToPath(import.meta.url)
  if (values.worker || values.drain) {
    await worker(dataDir, Boolean(values.worker), entry)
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
  const { server, link } = await serve({
    dataDir,
    entry,
    webDir: entry ? join(dirname(entry), "..", "web") : "",
    executable,
    port,
    instance,
  })
  if (instance) {
    // Another launch may have won while the executable was unpacking.
    try {
      const active = await existingLaunch(dataDir, {
        instance,
        port: Number(new URL(link).port || "80"),
      })
      if (active) {
        server.close()
        return present(active)
      }
    } catch (error) {
      server.close()
      throw error
    }
  }
  const stop = () => {
    server.close()
    server.closeIdleConnections()
  }
  process.once("SIGTERM", stop)
  process.once("SIGINT", stop)
  present(link)
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
})
