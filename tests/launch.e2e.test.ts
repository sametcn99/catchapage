import { test } from "bun:test"
import assert from "node:assert/strict"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { chromium } from "playwright"
import { Store } from "../src/server/store.js"
import { fixture } from "./fixtures.js"
import { web, session } from "./web-fixture.js"

test("occupied ports, repeat launches and reopening a closed tab use the right workspace", async () => {
  const root = await mkdtemp(join(tmpdir(), "catchapage-reopen-"))
  let hits = 0
  const other = await fixture((_, res) => {
    hits++
    res.end("Other application")
  })
  const browser = await chromium.launch()
  const stale = new Store(root)
  stale.registerWeb("abandoned", other.port)
  stale.close()
  const server = await web(root, undefined, other.port)
  try {
    const port = new URL(server.origin).port
    assert.notEqual(Number(port), other.port)
    assert.equal(hits, 1)
    const context = await browser.newContext()
    const first = await context.newPage()
    await first.goto(server.link)
    await first.getByRole("heading", { name: "Capture dashboard" }).waitFor({ timeout: 5000 })
    await first.close()
    for (const address of [server.origin, `http://localhost:${port}`]) {
      const reopened = await context.newPage()
      await reopened.goto(`${address}/settings`)
      await reopened
        .getByRole("heading", { name: "Settings", exact: true })
        .waitFor({ timeout: 5000 })
      assert.equal(new URL(reopened.url()).origin, server.origin)
      await reopened.setViewportSize({ width: 320, height: 540 })
      await reopened.evaluate(() => window.scrollTo(0, document.body.scrollHeight))
      const badge = reopened.getByText(`Port ${port}`, { exact: true })
      assert.ok(await badge.isVisible())
      const box = await badge.boundingBox()
      assert.ok(box && box.y >= 0 && box.x + box.width <= 320)
      await reopened.close()
    }
    const fresh = await browser.newPage()
    await fresh.goto(server.origin)
    await fresh.getByRole("heading", { name: "Connect to Catchapage" }).waitFor({ timeout: 4000 })
    const again = await web(root, undefined, other.port)
    try {
      assert.equal(again.origin, server.origin)
      assert.ok(again.link !== server.link)
      const request = await session(again)
      assert.equal((await request("/overview")).status, 200)
      await assert.rejects(session(again))
      assert.equal(hits, 1)
    } finally {
      await again.stop()
    }
  } finally {
    await browser.close()
    await server.stop()
    await other.close()
    await rm(root, { recursive: true, force: true })
  }
}, 25000)
