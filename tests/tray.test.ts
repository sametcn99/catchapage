import { test } from "bun:test"
import assert from "node:assert/strict"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Store } from "../src/server/store.js"
import { nativeTrayCommand } from "../src/server/tray-native.js"

test("tray opt-in persists and only one process owns each workspace icon", async () => {
  const dir = await mkdtemp(join(tmpdir(), "catchapage-tray-"))
  const store = new Store(dir)
  try {
    assert.equal(store.trayState().enabled, 0)
    assert.equal(store.claimTray("worker-1", 1), false)
    store.setTray(true)
    assert.ok(store.claimTray("worker-1", 2))
    assert.ok(store.claimTray("web-1", 3))
    assert.equal(store.claimTray("web-2", 4), false)
    store.releaseTray("worker-1")
    assert.equal(store.trayState().owner, "web-1")
    assert.ok(store.claimTray("worker-2", 11000))
    store.releaseTray("worker-2")
    assert.equal(store.trayState().enabled, 1)
    store.setTray(false)
    assert.equal(store.trayState().status, "off")
  } finally {
    store.close()
    await rm(dir, { recursive: true, force: true })
  }
})

test("native menu helpers parse on their target OS", async () => {
  const command = nativeTrayCommand(process.platform)
  if (!command) return
  const source = command.at(-1)
  assert.ok(source)
  const dir = await mkdtemp(join(tmpdir(), "catchapage-tray-native-"))
  try {
    const result =
      process.platform === "darwin"
        ? Bun.spawnSync([
            "/usr/bin/osacompile",
            "-l",
            "JavaScript",
            "-o",
            join(dir, "tray.scpt"),
            "-e",
            source,
          ])
        : Bun.spawnSync(
            [
              command[0],
              "-NoProfile",
              "-NonInteractive",
              "-Command",
              "$ErrorActionPreference='Stop'; [void][scriptblock]::Create($env:TRAY_SOURCE)",
            ],
            { env: { ...process.env, TRAY_SOURCE: source } },
          )
    assert.equal(result.exitCode, 0, result.stderr.toString())
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
