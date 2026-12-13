import assert from "node:assert/strict"
import { mkdtemp, rm, writeFile, readFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import dbus from "@particle/dbus-next"
import { until } from "./fixtures.js"
import { mainFile, session, web } from "./web-fixture.js"

const root = await mkdtemp(join(tmpdir(), "catchapage-tray-bus-"))
const bus = dbus.sessionBus()
const watcher = "org.kde.StatusNotifierWatcher"
const targets: string[] = []
class Watcher extends dbus.interface.Interface {
  RegisterStatusNotifierItem(item: string) {
    targets.push(item)
  }
}
Watcher.configureMembers({ methods: { RegisterStatusNotifierItem: { inSignature: "s" } } })
bus.export("/StatusNotifierWatcher", new Watcher(watcher))
const launched = join(root, "launch")
await writeFile(join(root, "xdg-open"), '#!/bin/sh\numask 077\nprintf "%s" "$1" > "$TRAY_LINK"\n', {
  mode: 0o700,
})
await writeFile(join(root, "start"), '#!/bin/sh\nexec "$BUN_BIN" --no-env-file main.js "$@"\n', {
  mode: 0o700,
})
const server = await web(root, {
  executable: join(root, "start"),
  cwd: dirname(mainFile),
  env: {
    ...process.env,
    PATH: `${root}:${process.env.PATH}`,
    TRAY_LINK: launched,
    BUN_BIN: process.execPath,
  },
})
try {
  const request = await session(server)
  const path = "/settings/tray"
  const state = async () =>
    (await (await request(path)).json()) as { enabled: boolean; status: string }
  assert.equal((await request(path, "PUT", { enabled: true })).status, 200)
  await until(async () => (await state()).status === "missing", 5000)
  assert.equal((await request("/overview")).status, 200)
  await bus.requestName(watcher, 4)
  await until(async () => (await state()).status === "ready", 8000)
  const target = targets[0]
  assert.ok(target)
  const call = (path: string, iface: string, member: string, signature: string, body: unknown[]) =>
    bus.call(
      new dbus.Message({ path, interface: iface, member, signature, body, destination: target }),
    )
  const properties = await call(
    "/StatusNotifierItem",
    "org.freedesktop.DBus.Properties",
    "GetAll",
    "s",
    ["org.kde.StatusNotifierItem"],
  )
  assert.equal(properties?.body[0].Title.value, "Catchapage")
  assert.ok(properties?.body[0].IconPixmap.value.length)
  const menu = await call("/Menu", "com.canonical.dbusmenu", "GetLayout", "iias", [0, -1, []])
  assert.equal(menu?.body[1][2].length, 2)
  await call("/StatusNotifierItem", "org.kde.StatusNotifierItem", "Activate", "ii", [0, 0])
  const link = await until(() => readFile(launched, "utf8").catch(() => ""), 3000)
  const reopened = await session({ origin: server.origin, link })
  assert.equal((await reopened("/overview")).status, 200)
  await assert.rejects(session({ origin: server.origin, link }))
  await call("/Menu", "com.canonical.dbusmenu", "Event", "isvu", [
    2,
    "clicked",
    new dbus.Variant("s", ""),
    0,
  ])
  await until(async () => !(await state()).enabled, 3000)
  assert.equal((await state()).status, "off")
} finally {
  bus.disconnect()
  await server.stop()
  await rm(root, { recursive: true, force: true })
}
