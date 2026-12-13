import { test } from "bun:test"
import assert from "node:assert/strict"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { session, web } from "./web-fixture.js"

test("tray settings are authenticated, optional and independent of background registration", async () => {
  const root = await mkdtemp(join(tmpdir(), "catchapage-tray-api-"))
  const server = await web(root)
  try {
    const path = "/settings/tray"
    assert.equal((await fetch(`${server.origin}/api${path}`)).status, 401)
    const request = await session(server)
    assert.deepEqual(await (await request(path)).json(), { enabled: false, status: "off" })
    assert.equal((await request(path, "PUT", { enabled: 1 })).status, 400)
  } finally {
    await server.stop()
    await rm(root, { recursive: true, force: true })
  }
})

test.skipIf(process.platform !== "linux" || !Bun.which("dbus-run-session"))(
  "Linux tray opens and hides through a private session bus",
  async () => {
    const result = Bun.spawn(
      ["dbus-run-session", "--", process.execPath, "tests/tray-linux-fixture.ts"],
      {
        stdout: "ignore",
        stderr: "inherit",
        env: { ...process.env, DISPLAY: "", WAYLAND_DISPLAY: "" },
      },
    )
    try {
      assert.equal(await result.exited, 0)
    } finally {
      result.kill()
    }
  },
  20000,
)
