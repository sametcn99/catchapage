import assert from "node:assert/strict"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "bun:test"
import { chromium } from "playwright"
import {
  type Background,
  type Run,
  type RunDetail,
  type ScheduleItem,
  defaultProfile,
} from "../src/model.js"
import { captureProxy } from "../src/server/network.js"
import { WorkerService } from "../src/server/platform.js"
import { fixture, until } from "./fixtures.js"
import { mainFile, web } from "./web-fixture.js"

test("native user service proxies and filters scheduled captures with the app closed, recovers, cancels, and skips missed runs", async () => {
  const root = await mkdtemp(join(tmpdir(), "catchapage-native-"))
  const service = new WorkerService(root, mainFile)
  const site = await fixture((request, response) => {
    response.setHeader("Content-Type", "text/html")
    response.end(
      request.url === "/hold" ? "<main>Loading…</main>" : "<h1>Native background fixture</h1>",
    )
  })
  let server = await web(root)
  let browser = await chromium.launch()
  let proxy: Awaited<ReturnType<typeof captureProxy>> = null
  try {
    if (process.platform !== "linux") {
      proxy = await captureProxy({
        ...defaultProfile.network,
        hosts: [{ from: "native-capture.test", to: "127.0.0.1" }],
      })
      assert.ok(proxy)
    }
    let page = await browser.newPage()
    await page.goto(server.link)
    await page.getByRole("heading", { name: "Capture dashboard" }).waitFor()
    async function request<T>(path: string, method = "GET", data?: unknown): Promise<T> {
      return page.evaluate(
        async (request) => {
          const result = await fetch(`/api${request.path}`, {
            method: request.method,
            headers: {
              Authorization: `Bearer ${sessionStorage.getItem("catchapage-session")}`,
              ...(request.data === undefined ? {} : { "Content-Type": "application/json" }),
            },
            ...(request.data === undefined
              ? {}
              : {
                  body: JSON.stringify(request.data),
                }),
          })
          const value = await result.json()
          if (!result.ok) throw new Error(value.error)
          return value
        },
        { path, method, data },
      )
    }
    await page.getByRole("link", { name: "Create profile", exact: true }).click()
    await page.getByLabel("Tablet", { exact: true }).uncheck()
    await page.getByLabel("Phone", { exact: true }).uncheck()
    const blocking = page.getByLabel("Use uBlock Origin Lite")
    assert.equal(await blocking.isChecked(), false)
    await blocking.check()
    if (proxy) {
      await page.getByRole("combobox", { name: "Network access" }).selectOption("legacy")
      await page.getByLabel("SOCKS5 proxy").fill(proxy.url)
    } else {
      await page.getByRole("combobox", { name: "Network access" }).selectOption("trusted")
      await page.getByLabel("Trusted origins").fill(site.url)
      await page.getByLabel("Require HTTPS").uncheck()
      await page.getByLabel("Isolate Chromium network and files").check()
    }
    const profileSave = page.waitForResponse(
      (response) =>
        response.url().endsWith("/api/profiles") && response.request().method() === "POST",
    )
    await page.getByRole("button", { name: "Save profile" }).click()
    const profileResponse = await profileSave
    assert.ok(profileResponse.ok())
    const profile = (await profileResponse.json()) as { id: string }
    const list = await request<{ id: string }>("/lists", "POST", {
      name: "Native URL",
      entries: [{ url: proxy ? `http://native-capture.test:${site.port}` : site.url }],
    })
    await page.getByRole("link", { name: "Schedules", exact: true }).click()
    await page.getByRole("link", { name: "New schedule", exact: true }).click()
    await page.getByLabel("Schedule name").fill("Native schedule")
    await page.getByLabel("Frequency").selectOption("once")
    await page.getByLabel("Time zone").fill("UTC")
    const local = new Date(Date.now() + 16000).toISOString().slice(0, 19)
    await page.getByLabel("Local date and time").fill(local)
    const save = page.waitForResponse(
      (response) =>
        response.url().endsWith("/api/schedules") && response.request().method() === "POST",
    )
    await page.getByRole("button", { name: "Save schedule" }).click()
    const schedule = (await (await save).json()) as { schedule: ScheduleItem; warning?: string }
    assert.equal(schedule.warning, undefined)
    assert.ok(schedule.schedule.nextAt)
    await page.getByRole("heading", { name: "Native schedule" }).waitFor()
    await until(async () => (await request<Background>("/background")).status === "running")
    await browser.close()
    await server.stop()
    const { Store } = await import("../src/server/store.js")
    const database = new Store(root)
    try {
      await until(() => {
        const run = database
          .runs({ sort: "createdAt", ascending: false, page: 1, size: 10 })
          .rows.find((run) => run.source === "scheduled")
        if (run && (run.status === "failed" || run.status === "partial")) {
          const detail = database.runDetail(run.id)
          throw new Error(
            detail.error ??
              detail.captures.find(({ error }) => error)?.error ??
              "The scheduled capture failed.",
          )
        }
        return run?.status === "success"
      }, 90000)
    } finally {
      database.close()
    }
    server = await web(root)
    browser = await chromium.launch()
    page = await browser.newPage()
    await page.goto(server.link)
    await page.getByRole("link", { name: defaultProfile.name, exact: true }).waitFor()
    const jobs = await request<{ rows: Run[] }>("/runs?source=scheduled")
    assert.equal(jobs.rows.length, 1)
    assert.equal(jobs.rows[0].status, "success")
    const scheduled = await request<RunDetail>(`/runs/${jobs.rows[0].id}`)
    const filtering = scheduled.captures[0].profile?.contentBlocking as {
      mode: string
      enabledRulesets: string[]
    }
    assert.equal(filtering.mode, "Complete")
    assert.equal(filtering.enabledRulesets.length, 50)
    assert.equal((await request<Background>("/background")).status, "running")
    const history = await request<ScheduleItem[]>("/schedules")
    assert.equal(history[0].history[0].runId, jobs.rows[0].id)
    assert.equal(history[0].nextAt, null)
    await request(`/profiles/${profile.id}`, "PUT", {
      ...defaultProfile,
      devices: ["desktop"],
      capture: { ...defaultProfile.capture, concurrency: 1, readyMs: 20000 },
    })
    await request(`/lists/${list.id}`, "PUT", {
      name: "Native URL",
      entries: [{ url: site.url }],
    })

    const waiting = await request<{ id: string }>("/lists", "POST", {
      name: "Crash fixture",
      entries: [{ url: site.url }, { url: `${site.url}/hold`, readySelector: ".never-ready" }],
    })
    const doomed = await request<{ id: string }>("/runs", "POST", {
      profileId: profile.id,
      listId: waiting.id,
    })
    await until(async () => {
      const run = await request<RunDetail>(`/runs/${doomed.id}`)
      return run.captures[0]?.status === "success" && run.captures[1]?.status === "running"
    })
    const queued = await request<{ id: string }>("/runs", "POST", {
      profileId: profile.id,
      listId: list.id,
    })
    const inspect = new Store(root)
    try {
      const lease = inspect.lease()
      assert.ok(lease?.persistent)
      process.kill(lease.pid, "SIGKILL")
      await until(() => inspect.runDetail(doomed.id).status === "interrupted", 80000)
      const interrupted = inspect.runDetail(doomed.id)
      assert.equal(interrupted.captures[0].status, "success")
      assert.equal(interrupted.captures[0].artifacts.length, 2)
      assert.equal(interrupted.captures[1].status, "interrupted")
    } finally {
      inspect.close()
    }
    await until(async () => (await request<RunDetail>(`/runs/${queued.id}`)).status === "success")

    const active = await request<{ id: string }>("/runs", "POST", {
      profileId: profile.id,
      listId: waiting.id,
    })
    await page.goto(`${server.origin}/runs/${active.id}`)
    await page.getByRole("button", { name: "Cancel capture" }).click()
    await until(async () => (await request<RunDetail>(`/runs/${active.id}`)).status === "cancelled")

    await service.uninstall()
    const offlineStore = new Store(root)
    let missedId: string
    try {
      const local = new Date(Date.now() - 5000).toISOString().slice(0, 19)
      const slot = Date.parse(`${local}Z`)
      missedId = offlineStore.saveSchedule(
        {
          name: "Missed while stopped",
          timezone: "UTC",
          profileId: profile.id,
          listIds: [list.id],
          enabled: true,
          rule: { type: "once", local },
        },
        undefined,
        slot - 1000,
      ).id
      assert.equal(offlineStore.schedules().find(({ id }) => id === missedId)?.nextAt, slot)
    } finally {
      offlineStore.close()
    }
    await service.install()
    const skipped = await until(async () => {
      const restored = (await request<ScheduleItem[]>("/schedules")).find(
        ({ id }) => id === missedId,
      )
      return restored?.history[0]?.status === "missed" ? restored : undefined
    })
    assert.equal(skipped.history[0].runId, null)
    assert.equal(skipped.nextAt, null)
    assert.equal(skipped.enabled, false)
    assert.equal((await request<{ rows: Run[] }>("/runs?source=scheduled")).rows.length, 1)
  } finally {
    await browser.close()
    await server.stop()
    await service.uninstall()
    await proxy?.close()
    await site.close()
    await rm(root, { recursive: true, force: true })
  }
}, 200000)
