import { spawn, type ChildProcess } from "node:child_process"
import { randomUUID } from "node:crypto"
import { createInterface } from "node:readline"
import { applicationCommand } from "./runtime.js"
import type { Store } from "./store.js"
import { nativeTrayCommand } from "./tray-native.js"

export function openBrowser(link: string) {
  const [command, ...args] =
    process.platform === "darwin"
      ? ["/usr/bin/open", link]
      : process.platform === "win32"
        ? ["rundll32.exe", "url.dll,FileProtocolHandler", link]
        : ["xdg-open", link]
  const browser = spawn(command, args, { detached: true, stdio: "ignore", windowsHide: true })
  browser.on("error", () => console.error("Could not open the browser."))
  browser.unref()
}

export function manageTray(store: Store, entry: string | null, open?: () => void) {
  const owner = `${open ? "web" : "worker"}-${randomUUID()}`
  let child: ChildProcess | undefined
  let retryAt = 0
  let owned = false
  let lastOpen = 0
  function stop() {
    const previous = child
    child = undefined
    if (previous && process.platform === "win32") {
      // Let NotifyIcon dispose before terminating a hung helper.
      previous.stdin?.end()
      const timeout = setTimeout(() => previous.kill(), 2000)
      timeout.unref()
      previous.once("close", () => clearTimeout(timeout))
    } else previous?.kill()
    if (owned) {
      try {
        store.releaseTray(owner)
      } catch {
        /* A stale claim expires automatically. */
      }
    }
    owned = false
    retryAt = 0
  }
  function launch() {
    if (Date.now() - lastOpen < 1500) return
    lastOpen = Date.now()
    if (open) return open()
    // A scheduled worker may be the only process left after login.
    const [command, ...args] = applicationCommand(entry, "--data-dir", store.dataDir)
    const web = spawn(command, args, { detached: true, stdio: "ignore", windowsHide: true })
    web.on("error", () => console.error("Could not open Catchapage."))
    web.unref()
  }
  function sync() {
    try {
      const now = Date.now()
      if (!store.trayState().enabled || !store.claimTray(owner, now)) {
        if (owned) stop()
        return
      }
      owned = true
      if (child || now < retryAt) return
      const cmd =
        process.platform === "linux"
          ? applicationCommand(entry, "--tray-helper")
          : nativeTrayCommand(process.platform)
      if (!cmd) return store.reportTray(owner, "unavailable")
      store.reportTray(owner, "starting")
      retryAt = now + 30000
      const helper = spawn(cmd[0], cmd.slice(1), {
        windowsHide: true,
        stdio: ["pipe", "pipe", "ignore"],
      })
      helper.stdin.on("error", () => {})
      child = helper
      const failed = () => {
        if (child !== helper) return
        child = undefined
        retryAt = Date.now() + 30000
        try {
          store.reportTray(owner, "unavailable")
        } catch {
          /* Retry on the next launch. */
        }
      }
      helper.on("error", failed)
      helper.on("close", failed)
      createInterface({ input: helper.stdout }).on("line", (line) => {
        if (child !== helper) return
        try {
          const state = store.trayState()
          if (!state.enabled || state.owner !== owner) return
          if (line === "open") launch()
          if (line === "hide") {
            store.setTray(false)
            stop()
          }
          if (line === "ready" || line === "missing") store.reportTray(owner, line)
        } catch {
          /* A busy database is retried by the next sync. */
        }
      })
    } catch {
      // A failed desktop integration must not interfere with captures.
      retryAt = Date.now() + 30000
    }
  }
  sync()
  const timer = setInterval(sync, 2500)
  timer.unref()
  return {
    sync,
    close() {
      clearInterval(timer)
      stop()
    },
  }
}
