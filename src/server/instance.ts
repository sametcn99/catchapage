import { randomBytes } from "node:crypto"
import { pidIsDead } from "./platform.js"
import { Store } from "./store.js"

// The instance ID is public. Only a process with access to this workspace can
// authorize a new launch. Never send a launch credential to a port probe.
export async function existingLaunch(
  dataDir: string,
  candidate?: { instance: string; port: number },
) {
  const store = new Store(dataDir)
  try {
    for (let attempt = 0; attempt < 4; attempt++) {
      const active = store.webInstance()
      if (!active) {
        if (!candidate || store.registerWeb(candidate.instance, candidate.port)) return
        continue
      }
      const origin = `http://127.0.0.1:${active.port}`
      if (!pidIsDead(active.pid)) {
        const matches = await fetch(`${origin}/api/instance`, {
          redirect: "error",
          signal: AbortSignal.timeout(2000),
        })
          .then(
            async (response) =>
              response.ok &&
              ((await response.json()) as { instance?: string }).instance === active.instance,
          )
          .catch(() => false)
        if (matches) {
          const token = randomBytes(32).toString("hex")
          if (store.issueLaunch(active.instance, token)) return `${origin}/#access=${token}`
          continue
        }
      }
      store.releaseWeb(active.instance)
    }
    throw new Error("Could not coordinate concurrent Catchapage launches.")
  } finally {
    store.close()
  }
}
