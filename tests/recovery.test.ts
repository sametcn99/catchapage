import assert from "node:assert/strict"
import { mkdir, mkdtemp, readFile, rename, rm, unlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { Database } from "bun:sqlite"
import { test } from "bun:test"
import { defaultProfile } from "../src/model.js"
import { executeCapture } from "../src/server/capture.js"
import { Store } from "../src/server/store.js"
import { worker } from "../src/server/worker.js"
import { fixture } from "./fixtures.js"

test("restart recovers a complete capture despite earlier damaged or unpublished artifacts", async () => {
  const dir = await mkdtemp(join(tmpdir(), "catchapage-recovery-"))
  const writer = new Store(dir)
  const site = await fixture((request, response) => {
    response
      .writeHead(200, { "Content-Type": "text/html" })
      .end(`<main>Captured ${request.url}</main>`)
  })
  try {
    const profile = writer.save("profiles", {
      ...defaultProfile,
      devices: ["desktop"],
      capture: { ...defaultProfile.capture, settleMs: 0 },
    })
    const list = writer.save("lists", {
      name: "Recovery fixture",
      entries: ["bad-metadata", "missing-file", "staged", "complete"].map((path) => ({
        url: `${site.url}/${path}`,
        readySelector: "",
        hideSelector: "",
      })),
    })
    const id = writer.enqueue(profile.id, list.id)
    assert.ok(writer.acquire("before-crash", false, () => false))
    const run = writer.claim("before-crash")
    assert.ok(run?.directory)
    const directory = run.directory
    await mkdir(directory, { recursive: true })
    await executeCapture(writer, id, () => {}, new AbortController().signal)
    const [bad, missing, staged, complete] = writer.captures(id)
    const completeFiles = writer
      .runDetail(id)
      .captures[3].artifacts.map((file) => file.id)
      .sort()
    assert.equal(completeFiles.length, 2)

    // Restore the database to the point between publishing each directory and committing its rows.
    const database = new Database(join(dir, "catchapage.sqlite"))
    try {
      database.transaction(() => {
        database.prepare("DELETE FROM artifacts WHERE runId=?").run(id)
        database
          .prepare(`UPDATE captures SET status='running',finalUrl=NULL,httpStatus=NULL,
          durationMs=NULL,stage=NULL,error=NULL,profile=NULL WHERE runId=?`)
          .run(id)
      })()
    } finally {
      database.close(true)
    }
    await writeFile(join(directory, bad.relative, "capture.json"), "{broken json")
    await unlink(join(directory, missing.relative, "page.html"))
    await rename(
      join(directory, staged.relative),
      join(directory, dirname(staged.relative), ".capture-only"),
    )
    writer.release("before-crash")
    await site.close()
    await worker(dir, false)

    const recovered = writer.runDetail(id)
    assert.equal(recovered.status, "interrupted")
    assert.deepEqual(
      recovered.captures.map(({ status }) => status),
      ["interrupted", "interrupted", "interrupted", "success"],
    )
    assert.deepEqual(
      recovered.captures.slice(0, 3).flatMap(({ artifacts }) => artifacts),
      [],
    )
    assert.deepEqual(recovered.captures[3].artifacts.map((file) => file.id).sort(), completeFiles)
    assert.ok(recovered.artifacts.some(({ kind }) => kind === "manifest"))
    const manifest = JSON.parse(await readFile(join(directory, "manifest.json"), "utf8"))
    assert.equal(manifest.status, "interrupted")
    assert.deepEqual(
      manifest.artifacts.map(({ id: fileId }: { id: string }) => fileId).sort(),
      completeFiles,
    )
    assert.match(
      await readFile(join(directory, complete.relative, "page.html"), "utf8"),
      /Captured \/complete/,
    )
  } finally {
    writer.close()
    await site.close()
    await rm(dir, { recursive: true, force: true })
  }
}, 15000)
