import { manageTray } from "./tray.js"
import { randomUUID } from "node:crypto"
import { createWriteStream, existsSync } from "node:fs"
import { mkdir, rename, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { finished } from "node:stream/promises"
import { setTimeout as delay } from "node:timers/promises"
import { defaultStorage } from "../model.js"
import { executeCapture, recoverPublished, redactMessage, runArtifact } from "./capture.js"
import { pidIsDead, windowsUpdatePauseFile } from "./platform.js"
import { type ArtifactFile, LEASE_MS, Store, type Snapshot } from "./store.js"

async function manifest(store: Store, runId: string, directory: string, hasLog: boolean) {
  const files: ArtifactFile[] = []
  const logId = `${runId}-log`
  if (hasLog) files.push(await runArtifact(directory, "capture.log", "log", logId))
  const { artifacts: _artifacts, ...detail } = store.runDetail(runId)
  const temporary = join(directory, `.manifest-${randomUUID()}`)
  const contents = JSON.stringify(
    {
      version: 1,
      ...detail,
      artifacts: store
        .artifactFiles(runId)
        .filter(({ kind }) => kind !== "log" && kind !== "manifest"),
      log: hasLog ? "capture.log" : null,
    },
    null,
    2,
  )
  if (Buffer.byteLength(contents) + (files[0]?.bytes ?? 0) <= store.remainingArtifactBytes()) {
    try {
      await writeFile(temporary, contents, { mode: 0o600 })
      await rename(temporary, join(directory, "manifest.json"))
      files.push(await runArtifact(directory, "manifest.json", "manifest", `${runId}-manifest`))
    } finally {
      await rm(temporary, { force: true })
    }
  }
  store.setRunArtifacts(runId, files)
}

async function processRun(
  store: Store,
  token: string,
  id: string,
  directory: string,
  quitting: AbortSignal,
) {
  const cancel = new AbortController()
  const signal = AbortSignal.any([cancel.signal, quitting])
  const timer = setInterval(() => {
    if (store.lease()?.token !== token || store.runRow(id).cancel) cancel.abort()
  }, 300)
  const snapshot = JSON.parse(store.runRow(id).snapshot) as Snapshot
  const urls = snapshot.list.entries.map(({ url }) => url)
  let log: ReturnType<typeof createWriteStream> | undefined
  let finishedLog: Promise<void> | undefined
  let failure: string | undefined
  let logBytes = 0
  const logLimit = Math.min(
    (snapshot.profile.storage ?? defaultStorage).logKiB * 1024,
    Math.floor(store.remainingArtifactBytes() / 8),
  )
  const record = (stage: string, message: string, capture?: string) => {
    if (!log || log.destroyed || log.writableLength > 1024 * 1024) return
    const line = JSON.stringify({
      at: new Date().toISOString(),
      stage,
      capture,
      message: redactMessage(message, stage === "run" ? urls : []),
    })
    const bytes = Buffer.byteLength(line) + 1
    if (logBytes + bytes > logLimit) return
    logBytes += bytes
    log.write(`${line}\n`)
  }

  try {
    await mkdir(directory, { recursive: true, mode: 0o700 })
    if (logLimit > 0) {
      log = createWriteStream(join(directory, "capture.log"), { flags: "a", mode: 0o600 })
      finishedLog = finished(log).catch((error) => {
        failure ??= `Could not save the log: ${String(error)}`
      })
    }
    record("run", "Capture started.")
    await executeCapture(store, id, record, signal, logLimit)
  } catch (error) {
    failure = redactMessage(String(error), urls)
  } finally {
    clearInterval(timer)
  }
  record(
    "run",
    failure ?? (quitting.aborted ? "The background worker stopped." : "Capture finished."),
  )
  log?.end()
  await finishedLog
  const finalized = store.finishRun(
    id,
    quitting.aborted ? "interrupted" : undefined,
    failure ?? (quitting.aborted ? "The background worker stopped." : undefined),
    token,
  )
  if (!finalized) return
  await manifest(
    store,
    id,
    directory,
    Boolean(log) && !failure?.startsWith("Could not save the log"),
  ).catch((error) => console.error(redactMessage(String(error), urls)))
}

export async function worker(dataDir: string, persistent: boolean, entry?: string | null) {
  const store = new Store(dataDir)
  const token = randomUUID()
  const quitting = new AbortController()
  const stop = () => quitting.abort()
  process.on("SIGTERM", stop)
  process.on("SIGINT", stop)
  let timer: ReturnType<typeof setInterval> | undefined
  let tray: ReturnType<typeof manageTray> | undefined
  let acquired = false
  let leaseLost = false
  const pause = windowsUpdatePauseFile(dataDir)
  const updating = () => process.platform === "win32" && existsSync(pause)
  try {
    while (!quitting.signal.aborted && !updating()) {
      acquired = store.acquire(token, persistent, pidIsDead)
      if (acquired) break
      const lease = store.lease()
      if (
        !persistent &&
        (!store.hasQueued() || (lease?.persistent && Date.now() - lease.heartbeat < LEASE_MS))
      )
        return
      await delay(750)
    }
    if (!acquired) return
    if (entry !== undefined) tray = manageTray(store, entry)
    for (const run of store.abandoned(token)) {
      if (run.directory) {
        await recoverPublished(store, run.id, run.directory, token).catch((error) =>
          console.error(String(error)),
        )
      }
      if (
        !store.finishRun(run.id, "interrupted", "The background worker was interrupted.", token)
      ) {
        throw new Error("The worker lost its queue lease.")
      }
      const directory = run.directory
      if (directory) {
        await manifest(store, run.id, directory, true)
          .catch(() => manifest(store, run.id, directory, false))
          .catch(() => {})
      }
    }
    let previous = Date.now()
    if (persistent && !updating()) store.planDue(previous, previous)
    timer = setInterval(() => {
      try {
        const now = Date.now()
        if (!store.heartbeat(token)) {
          leaseLost = true
          quitting.abort()
          return
        }
        if (persistent && !updating())
          store.planDue(now, now - previous > 10000 ? now : previous + 1)
        previous = now
      } catch (error) {
        console.error(error)
      }
    }, 1000)

    let emptyPasses = 0
    let maintenanceAt = 0
    while (!quitting.signal.aborted && !updating()) {
      const now = Date.now()
      if (now >= maintenanceAt) {
        maintenanceAt = now + 60000
        store.assertLease(token)
        store.requestExpiredDeletions(now)
        let deletionFailed = false
        for (const { path } of store.pendingDeletions()) {
          try {
            await rm(path, { force: true, recursive: true })
            store.finishDeletion(path)
          } catch (error) {
            deletionFailed = true
            console.error("Could not remove expired capture files.", error)
          }
        }
        if (!deletionFailed && store.hasMaintenance(now)) maintenanceAt = now
      }
      const run = store.claim(token)
      if (run) {
        emptyPasses = 0
        if (!run.directory) throw new Error("The capture directory has not been assigned.")
        await processRun(store, token, run.id, run.directory, quitting.signal)
      } else {
        if (!persistent && ++emptyPasses >= 6 && maintenanceAt > now) return
        await delay(300)
      }
    }
  } finally {
    tray?.close()
    clearInterval(timer)
    process.off("SIGTERM", stop)
    process.off("SIGINT", stop)
    if (acquired) store.release(token)
    store.close()
  }
  if (leaseLost) throw new Error("The worker lost its queue lease.")
}
