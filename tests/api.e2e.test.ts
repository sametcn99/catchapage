import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { once } from "node:events"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "bun:test"
import {
  type Run,
  type RunDetail,
  type Schedule,
  type ScheduleItem,
  type UpdateInfo,
  defaultProfile,
} from "../src/model.js"
import { serve } from "../src/server/http.js"
import { Store } from "../src/server/store.js"
import { updatePackageSuffix } from "../src/server/updates.js"
import { fixture, until } from "./fixtures.js"
import { session, web } from "./web-fixture.js"

type LocalRequest = Awaited<ReturnType<typeof session>>

async function expectResponse<T>(response: Response, code: number): Promise<T> {
  const body = await response.text()
  assert.equal(response.status, code, body)
  return JSON.parse(body) as T
}

async function createProfile(request: LocalRequest) {
  return expectResponse<{ id: string }>(
    await request("/profiles", "POST", {
      ...defaultProfile,
      devices: ["desktop"],
      capture: { ...defaultProfile.capture, settleMs: 0 },
    }),
    201,
  )
}

async function createList(request: LocalRequest, name: string, url: string) {
  return expectResponse<{ id: string }>(
    await request("/lists", "POST", { name, entries: [{ url }] }),
    201,
  )
}

test("the update API authenticates, verifies installers and issues a one-use browser download", async () => {
  const root = await mkdtemp(join(tmpdir(), "catchapage-update-api-"))
  const suffix = updatePackageSuffix(process.platform, process.arch)
  const portable = updatePackageSuffix(process.platform, process.arch, "run")
  const tag = "v99.0.0"
  const bytes = Buffer.from("example update package")
  const assets = Array.from(new Set([suffix, portable]), (target) => {
    const name = `catchapage-${tag}-${target}`
    return {
      name,
      size: bytes.length,
      state: "uploaded",
      browser_download_url: `https://github.com/sametcn99/catchapage/releases/download/${tag}/${name}`,
      digest: `sha256:${createHash("sha256").update(bytes).digest("hex")}`,
    }
  })
  let payload = Buffer.alloc(bytes.length)
  const { server, link } = await serve({
    dataDir: root,
    webDir: join(import.meta.dir, "../dist/web"),
    entry: "",
    port: 0,
    async updateRequest(url) {
      if (url.endsWith("/releases/latest")) return Response.json({ tag_name: tag, assets })
      assert.ok(assets.some((item) => item.browser_download_url === url))
      return new Response(payload)
    },
  })
  const origin = new URL(link).origin
  const endpoint = `${origin}/api/updates/package`
  const closed = once(server, "close")
  try {
    const request = await session({ link, origin })
    assert.equal((await fetch(endpoint)).status, 401)
    assert.equal((await fetch(endpoint, { method: "POST" })).status, 403)
    const update = await expectResponse<UpdateInfo>(await request("/updates?refresh=1"), 200)
    assert.equal(update.status, "available")
    assert.ok(update.package)
    const { name } = update.package
    await expectResponse(await request("/updates/package", "POST", { name: "foreign.exe" }), 409)
    const mismatch = await expectResponse<{ error: string }>(
      await request("/updates/package", "POST", { name }),
      502,
    )
    assert.match(mismatch.error, /SHA-256/)
    payload = Buffer.from(bytes)
    const { url } = await expectResponse<{ url: string }>(
      await request("/updates/package", "POST", { name }),
      200,
    )
    const download = await fetch(`${origin}${url}`)
    assert.equal(download.status, 200)
    assert.equal(download.headers.get("Content-Disposition"), `attachment; filename="${name}"`)
    assert.deepEqual(Buffer.from(await download.arrayBuffer()), bytes)
    assert.equal((await fetch(`${origin}${url}`)).status, 401)
    await expectResponse(await request("/updates/quit", "POST"), 200)
    await closed
  } finally {
    server.close()
    server.closeAllConnections()
    await closed
    await rm(root, { recursive: true, force: true })
  }
})

test("schedule API reports invalid local times without changing existing drafts", async () => {
  const root = await mkdtemp(join(tmpdir(), "catchapage-api-schedule-"))
  const server = await web(root)
  try {
    const request = await session(server)
    const profile = await createProfile(request)
    const list = await createList(request, "Schedule pages", "http://schedule.test")
    const draft: Schedule = {
      name: "Original schedule",
      profileId: profile.id,
      listIds: [list.id],
      enabled: false,
      timezone: "America/New_York",
      rule: { type: "once", local: "2030-01-06T09:00" },
    }
    const created = await expectResponse<{ schedule: ScheduleItem }>(
      await request("/schedules", "POST", draft),
      201,
    )
    const path = `/schedules/${created.schedule.id}`
    const other = await createList(request, "Also scheduled", "http://second.test")
    for (const listIds of [[], [list.id, list.id]]) {
      await expectResponse(await request(path, "PUT", { ...draft, listIds }), 400)
      await expectResponse(await request("/runs", "POST", { profileId: profile.id, listIds }), 400)
    }
    await expectResponse(
      await request(path, "PUT", { ...draft, listIds: [list.id, other.id] }),
      200,
    )
    await expectResponse(await request(`/lists/${other.id}`, "DELETE"), 409)

    const invalidZone = await expectResponse<{ error: string }>(
      await request(path, "PUT", { ...draft, timezone: "Invalid/Timezone" }),
      400,
    )
    assert.match(invalidZone.error, /Invalid time zone/)
    const nonexistent = await expectResponse<{ error: string }>(
      await request(path, "PUT", {
        ...draft,
        rule: { type: "once", local: "2026-03-08T02:30" },
      }),
      400,
    )
    assert.match(nonexistent.error, /does not exist/)
    await expectResponse(
      await request(path, "PUT", { ...draft, rule: { type: "once", local: "invalid" } }),
      400,
    )
    const past = await expectResponse<{ error: string }>(
      await request(path, "PUT", {
        ...draft,
        enabled: true,
        rule: { type: "once", local: "2020-01-01T12:00" },
      }),
      400,
    )
    assert.match(past.error, /time in the future/)
    const [saved] = await expectResponse<ScheduleItem[]>(await request("/schedules"), 200)
    assert.deepEqual(saved.listIds, [list.id, other.id])
    assert.equal(saved.name, draft.name)
    assert.deepEqual(saved.rule, draft.rule)
    assert.equal(saved.nextAt, null)
    await expectResponse(await request(`/profiles/${profile.id}`, "DELETE"), 409)
    await expectResponse(await request(`/lists/${list.id}`, "DELETE"), 409)
    await expectResponse(await request(path, "DELETE"), 200)
    await expectResponse(await request(`/lists/${other.id}`, "DELETE"), 200)
    await expectResponse(await request(`/profiles/${profile.id}`, "DELETE"), 200)
    await expectResponse(await request(`/lists/${list.id}`, "DELETE"), 200)
    assert.deepEqual(await expectResponse(await request("/schedules"), 200), [])
  } finally {
    await server.stop()
    await rm(root, { recursive: true, force: true })
  }
}, 15000)

test("separate servers share a single worker queue, preserve output settings and serve run-scoped artifacts", async () => {
  const root = await mkdtemp(join(tmpdir(), "catchapage-api-queue-"))
  const store = new Store(root)
  const hits = new Map<string, number>()
  const hold = Promise.withResolvers<void>()
  const site = await fixture((request, response) => {
    const path = request.url ?? "/"
    if (path === "/favicon.ico") {
      response.writeHead(404).end()
      return
    }
    hits.set(path, (hits.get(path) ?? 0) + 1)
    const send = () => {
      if (!response.destroyed)
        response.writeHead(200, { "Content-Type": "text/html" }).end(`<main>Page ${path}</main>`)
    }
    if (path === "/held") void hold.promise.then(send)
    else send()
  })
  const servers: Awaited<ReturnType<typeof web>>[] = []
  try {
    const first = await web(root)
    servers.push(first)
    const second = await web(root)
    servers.push(second)
    const [one, two] = await Promise.all([session(first), session(second)])
    const profile = await createProfile(one)
    const a = await createList(one, "Held", `${site.url}/held`)
    const b = await createList(two, "Cancelled", `${site.url}/cancelled`)
    const c = await createList(two, "Fast", `${site.url}/fast`)
    const begin = async (request: LocalRequest, listId: string) =>
      (
        await expectResponse<{ id: string }>(
          await request("/runs", "POST", { profileId: profile.id, listId }),
          202,
        )
      ).id

    const held = await begin(one, a.id)
    await until(() => hits.get("/held") === 1)

    const [cancelled, fast] = await Promise.all([begin(one, b.id), begin(two, c.id)])
    await expectResponse(await two(`/runs/${cancelled}/cancel`, "POST"), 200)
    assert.equal(store.runDetail(held).status, "running")
    assert.equal(store.runDetail(fast).status, "queued")
    assert.equal(store.runDetail(cancelled).status, "cancelled")
    assert.equal(store.runRow(cancelled).directory, null)
    await expectResponse(await one(`/runs/${cancelled}/cancel`, "POST"), 409)

    const before = store.settings().outputRoot
    const revised = join(root, "New output path")
    await expectResponse(await two("/settings", "PUT", { outputRoot: revised }), 200)
    const later = await begin(two, c.id)
    for (const id of [held, fast])
      assert.equal(JSON.parse(store.runRow(id).snapshot).outputRoot, before)
    assert.equal(JSON.parse(store.runRow(later).snapshot).outputRoot, revised)

    hold.resolve()
    await until(() =>
      [held, fast, later].every((id) => {
        const run = store.runDetail(id)
        return run.status === "success" && run.artifacts.some((file) => file.kind === "manifest")
      }),
    )
    assert.equal(hits.get("/cancelled"), undefined)
    assert.equal(hits.get("/fast"), 2)
    assert.ok((store.runRow(held).endedAt ?? Infinity) <= (store.runRow(fast).startedAt ?? 0))
    assert.notEqual(store.runRow(fast).directory, store.runRow(later).directory)
    assert.match(store.runRow(later).directory ?? "", /New output path/)
    const query = "/runs?q=FAST&device=desktop&status=success&sort=firstUrl&size=1"
    const page1 = await expectResponse<{ total: number; rows: Run[] }>(await one(query), 200)
    const page2 = await expectResponse<{ total: number; rows: Run[] }>(
      await two(`${query}&page=2`),
      200,
    )
    assert.equal(page1.total, 2)
    assert.equal(page2.total, 2)
    assert.deepEqual(new Set([page1.rows[0].id, page2.rows[0].id]), new Set([fast, later]))

    const captured = await expectResponse<RunDetail>(await one(`/runs/${fast}`), 200)
    const png = captured.captures[0].artifacts.find((file) => file.kind === "png")
    const html = captured.captures[0].artifacts.find((file) => file.kind === "html")
    assert.ok(png && html)
    assert.equal((await one(`/runs/${later}/files/${png.id}`)).status, 404)
    const image = await two(`/runs/${fast}/files/${png.id}`)
    assert.equal(image.status, 200)
    assert.equal(image.headers.get("content-type"), "image/png")
    assert.equal(
      Buffer.from(await image.arrayBuffer())
        .subarray(1, 4)
        .toString(),
      "PNG",
    )
    const source = await one(`/runs/${fast}/files/${html.id}`)
    assert.match(source.headers.get("content-type") ?? "", /^text\/plain/)
    assert.match(await source.text(), /Page \/fast/)
    const filePath = `/api/runs/${fast}/files/${html.id}`
    const ticket = await expectResponse<{ url: string }>(
      await one("/download-ticket", "POST", { path: filePath }),
      200,
    )
    assert.equal((await fetch(second.origin + ticket.url)).status, 401)
    const download = await fetch(first.origin + ticket.url)
    assert.equal(download.status, 200)
    assert.match(download.headers.get("content-disposition") ?? "", /^attachment/)
    await download.arrayBuffer()
    assert.equal((await fetch(first.origin + ticket.url)).status, 401)
    const launchToken = new URLSearchParams(new URL(first.link).hash.slice(1)).get("access")
    assert.equal(
      (
        await fetch(`${first.origin}/api/session`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Origin: first.origin },
          body: JSON.stringify({ token: launchToken }),
        })
      ).status,
      401,
    )
    const folder = store.runRow(fast).directory
    assert.ok(folder)
    const manifest = JSON.parse(await readFile(join(folder, "manifest.json"), "utf8"))
    assert.equal(manifest.id, fast)
    assert.equal(manifest.captures[0].artifacts.length, 2)
  } finally {
    hold.resolve()
    await Promise.all(servers.map((server) => server.stop()))
    await site.close()
    try {
      await until(() => !store.lease(), 8000)
    } finally {
      store.close()
      await rm(root, { recursive: true, force: true })
    }
  }
}, 30000)
