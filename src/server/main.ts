import { spawn } from "node:child_process"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { parseArgs } from "node:util"
import { serve } from "./http.js"
import { defaultDataDir, WorkerService } from "./platform.js"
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
    },
  })
  const dataDir = resolve(values["data-dir"] ?? defaultDataDir())
  const entry = fileURLToPath(import.meta.url)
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
    webDir: join(dirname(entry), "..", "web"),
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
