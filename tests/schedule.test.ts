import assert from "node:assert/strict"
import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Database } from "bun:sqlite"
import { test } from "bun:test"
import {
  type Schedule,
  defaultPrivacy,
  defaultProfile,
  defaultStorage,
  displayUrl,
  normalizeUrl,
} from "../src/model.js"
import { localInstant, nextOccurrence } from "../src/server/schedule.js"
import { Store } from "../src/server/store.js"
import { worker } from "../src/server/worker.js"

test("URL normalization accepts HTTP(S), masks query strings and handles bare host:port", () => {
  assert.equal(normalizeUrl("localhost:3000"), "https://localhost:3000/")
  assert.equal(normalizeUrl("https://example.test/a"), "https://example.test/a")
  assert.equal(
    displayUrl("https://example.test/a?key=hidden#secret"),
    "https://example.test/a?redacted#redacted",
  )
  for (const url of ["ftp://test.invalid", "about:blank", "https://user:password@test.invalid"]) {
    assert.throws(() => normalizeUrl(url))
  }
})

test("retention clears completed URL snapshots and removes expired files through the worker", async () => {
  const folder = await mkdtemp(join(tmpdir(), "catchapage-retention-"))
  const store = new Store(folder)
  try {
    store.setPrivacySettings({ ...defaultPrivacy, diskQuotaMiB: 1 })
    const profile = store.save("profiles", {
      ...defaultProfile,
      storage: { ...defaultStorage, retentionDays: 1 },
    })
    const list = store.save("lists", {
      name: "Local retention fixture",
      entries: [
        { url: "https://example.test/?key=fixture-value", readySelector: "", hideSelector: "" },
      ],
    })
    const id = store.enqueue(profile.id, list.id)
    assert.ok(store.acquire("retention-fixture", false, () => false))
    const run = store.claim("retention-fixture")
    assert.ok(run?.directory)
    const path = join(run.directory, "capture.log")
    await mkdir(run.directory, { recursive: true })
    await writeFile(path, "fixture")
    store.setRunArtifacts(id, [
      { id: "log", kind: "log", name: "capture.log", relative: "capture.log", bytes: 7 },
    ])
    store.finishRun(id)
    store.release("retention-fixture")
    assert.doesNotMatch(store.runRow(id).snapshot, /fixture-value/)
    assert.equal(store.hasMaintenance(), false)
    store.requestExpiredDeletions(Date.now() + 2 * 86400000)
    assert.equal(store.remainingArtifactBytes(), 1024 ** 2 - 7)
    assert.equal(store.hasMaintenance(), true)
    assert.throws(() => store.runRow(id), /Record not found/)
    await worker(folder, false)
    await assert.rejects(stat(path), { code: "ENOENT" })
    assert.equal(store.remainingArtifactBytes(), 1024 ** 2)
    assert.equal(store.hasMaintenance(), false)
  } finally {
    store.close()
    await rm(folder, { recursive: true, force: true })
  }
}, 10000)

test("wall time skips nonexistent hours and uses the first occurrence of a repeated hour", () => {
  const timezone = "America/New_York"
  assert.equal(localInstant("2026-03-08T02:30", timezone), null)
  assert.equal(localInstant("2026-11-01T01:30", timezone), Date.parse("2026-11-01T05:30:00Z"))
  const schedule: Schedule = {
    name: "Daily",
    profileId: "",
    listIds: [""],
    timezone,
    enabled: true,
    rule: { type: "daily", time: "01:30" },
  }
  assert.equal(
    nextOccurrence(schedule, 0, Date.parse("2026-11-01T05:31:00Z")),
    Date.parse("2026-11-02T06:30:00Z"),
  )
  assert.equal(
    nextOccurrence(
      { ...schedule, rule: { type: "weekly", time: "02:30", weekday: 7 } },
      0,
      Date.parse("2026-03-07T00:00:00Z"),
    ),
    Date.parse("2026-03-15T06:30:00Z"),
  )
})

test("durable queue skips missed slots, deduplicates, protects running work and snapshots configuration", async () => {
  const dir = await mkdtemp(join(tmpdir(), "catchapage-store-"))
  const writer = new Store(dir)
  const reader = new Store(dir)
  try {
    assert.equal(reader.entities("profiles").length, 0)
    const profile = writer.save("profiles", defaultProfile)
    const list = writer.save("lists", {
      name: "Pages",
      entries: [{ url: "http://example.test/?token=secret", readySelector: "", hideSelector: "" }],
    })
    const base = Date.parse("2026-11-10T00:00:00Z")
    const schedule = writer.saveSchedule(
      {
        name: "Interval",
        profileId: profile.id,
        listIds: [list.id],
        timezone: "UTC",
        enabled: true,
        rule: { type: "interval", every: 1, unit: "minute" },
      },
      undefined,
      base,
    )
    writer.planDue(base + 180000, base + 180000)
    const [queued, missed] = reader.schedules()[0].history
    assert.equal(queued.status, "queued")
    assert.equal(missed.status, "missed")
    assert.equal(missed.at, base + 60000)
    writer.planDue(base + 180000, base + 180000)
    assert.equal(reader.schedules()[0].history.length, 2)
    writer.planDue(base + 240000, base + 240000)
    assert.equal(reader.schedules()[0].history[0].status, "overlapping")
    assert.throws(() => writer.enqueue("", "", schedule.id), /queued or running/)
    writer.save("profiles", { ...profile, name: "Edited", devices: ["mobile"] }, profile.id)
    assert.equal(
      writer.acquire("first", true, () => false),
      true,
    )
    assert.equal(
      reader.acquire("second", true, () => false),
      false,
    )
    assert.equal(reader.claim("second"), undefined)
    const run = writer.claim("first")
    assert.ok(run)
    assert.match(run.firstUrl, /redacted/)
    assert.doesNotMatch(JSON.stringify(reader.runDetail(run.id)), /secret/)
    assert.equal(reader.runDetail(run.id).total, 3)
    assert.equal(JSON.parse(run.snapshot).profile.name, defaultProfile.name)
    reader.cancelRun(run.id)
    assert.equal(writer.runRow(run.id).cancel, 1)
    writer.finishRun(run.id)
    assert.equal(reader.runDetail(run.id).status, "cancelled")
    assert.equal(reader.runDetail(run.id).completed, 3)
    assert.equal(
      reader.runs({
        q: "example.test",
        page: 1,
        size: 1,
        device: "mobile",
        source: "scheduled",
        ascending: false,
        sort: "createdAt",
      }).total,
      1,
    )
  } finally {
    writer.close()
    reader.close()
    await rm(dir, { recursive: true, force: true })
  }
})

test("pause and resume keep the interval phase, and deletion preserves an already queued run", async () => {
  const dir = await mkdtemp(join(tmpdir(), "catchapage-schedule-lifecycle-"))
  const store = new Store(dir)
  try {
    const profile = store.save("profiles", defaultProfile)
    const list = store.save("lists", {
      name: "Pages",
      entries: [{ url: "http://example.test/", readySelector: "", hideSelector: "" }],
    })
    const start = Date.parse("2026-11-10T00:00:00Z")
    const spec: Schedule = {
      name: "Run every five minutes",
      profileId: profile.id,
      listIds: [list.id],
      timezone: "UTC",
      enabled: true,
      rule: { type: "interval", every: 5, unit: "minute" },
    }
    const schedule = store.saveSchedule(spec, undefined, start)
    const paused = store.saveSchedule({ ...spec, enabled: false }, schedule.id, start + 60000)
    assert.equal(paused.nextAt, null)
    store.planDue(start + 6 * 60000, start)
    assert.deepEqual(store.schedules()[0].history, [])
    const continued = store.activateSchedule(schedule.id, start + 7 * 60000)
    assert.equal(continued.nextAt, start + 10 * 60000)
    store.planDue(start + 10 * 60000, start + 9 * 60000)
    const [{ runId }] = store.schedules()[0].history
    assert.ok(runId)
    store.deleteSchedule(schedule.id)
    store.planDue(start + 15 * 60000, start + 10 * 60000 + 1)
    assert.deepEqual(store.schedules(), [])
    assert.throws(() => store.activateSchedule(schedule.id), /Record not found/)
    assert.throws(() => store.enqueue("", "", schedule.id), /Record not found/)
    assert.equal(store.runDetail(runId).schedule, spec.name)
    assert.equal(store.runDetail(runId).status, "queued")
  } finally {
    store.close()
    await rm(dir, { recursive: true, force: true })
  }
})

test("a missed one-time schedule is recorded exactly once and does not create a run", async () => {
  const dir = await mkdtemp(join(tmpdir(), "catchapage-missed-once-"))
  const store = new Store(dir)
  try {
    const profile = store.save("profiles", defaultProfile)
    const list = store.save("lists", {
      name: "Pages",
      entries: [{ url: "http://example.test/", readySelector: "", hideSelector: "" }],
    })
    const slot = Date.parse("2026-11-10T00:05:00Z")
    const schedule = store.saveSchedule(
      {
        name: "Once",
        profileId: profile.id,
        listIds: [list.id],
        timezone: "UTC",
        enabled: true,
        rule: { type: "once", local: "2026-11-10T00:05" },
      },
      undefined,
      slot - 60000,
    )
    store.planDue(slot + 1500, slot + 1500)
    store.planDue(slot + 3000, slot + 1501)
    const [saved] = store.schedules()
    assert.equal(saved.id, schedule.id)
    assert.equal(saved.enabled, false)
    assert.equal(saved.nextAt, null)
    assert.deepEqual(saved.history, [
      { at: slot, until: slot + 1499, status: "missed", runId: null },
    ])
    assert.equal(store.hasQueued(), false)
  } finally {
    store.close()
    await rm(dir, { recursive: true, force: true })
  }
})

test("a replaced worker cannot claim jobs or record results with a stale lease", async () => {
  const dir = await mkdtemp(join(tmpdir(), "catchapage-stale-worker-"))
  const oldWorker = new Store(dir)
  const newWorker = new Store(dir)
  try {
    const profile = oldWorker.save("profiles", defaultProfile)
    const list = oldWorker.save("lists", {
      name: "Pages",
      entries: [{ url: "http://example.test/", readySelector: "", hideSelector: "" }],
    })
    const staleRun = oldWorker.enqueue(profile.id, list.id)
    const queuedRun = oldWorker.enqueue(profile.id, list.id)
    assert.ok(oldWorker.acquire("stale", true, () => false))
    assert.equal(oldWorker.claim("stale")?.id, staleRun)
    const [capture] = oldWorker.captures(staleRun)
    oldWorker.startCapture(capture.id, "stale")

    assert.ok(newWorker.acquire("replacement", true, () => true))
    assert.equal(oldWorker.heartbeat("stale"), false)
    assert.equal(oldWorker.claim("stale"), undefined)
    assert.equal(oldWorker.finishRun(staleRun, "success", undefined, "stale"), false)
    assert.throws(
      () =>
        oldWorker.finishCapture(
          staleRun,
          capture.id,
          {
            status: "success",
            error: null,
            finalUrl: capture.url,
            httpStatus: 200,
            durationMs: 1,
            profile: null,
            stage: null,
          },
          [],
          "stale",
        ),
      /no longer owns/,
    )
    oldWorker.release("stale")

    assert.deepEqual(
      newWorker.abandoned("replacement").map((run) => run.id),
      [staleRun],
    )
    assert.equal(newWorker.runDetail(staleRun).status, "running")
    assert.equal(newWorker.runDetail(staleRun).captures[0].status, "running")
    assert.equal(newWorker.claim("replacement")?.id, queuedRun)
  } finally {
    oldWorker.close()
    newWorker.close()
    await rm(dir, { recursive: true, force: true })
  }
})

test("manual and scheduled runs combine lists, preserving readiness and queued snapshots", async () => {
  const folder = await mkdtemp(join(tmpdir(), "catchapage-lists-"))
  const store = new Store(folder)
  try {
    const profile = store.save("profiles", defaultProfile)
    const entry = { url: "https://one.test/", readySelector: "", hideSelector: "" }
    const a = store.save("lists", { name: "A", entries: [entry] })
    const b = store.save("lists", {
      name: "B",
      entries: [entry, { ...entry, readySelector: "main" }],
    })
    const listIds = [a.id, b.id]
    const manual = store.enqueue(profile.id, listIds)
    assert.equal(store.runDetail(manual).list, "A, B")
    assert.equal(store.runDetail(manual).total, 2 * profile.devices.length)
    const now = Date.parse("2026-11-10T00:00:00Z")
    const schedule = store.saveSchedule(
      {
        name: "Both",
        profileId: profile.id,
        listIds,
        timezone: "UTC",
        enabled: true,
        rule: { type: "interval", every: 1, unit: "minute" },
      },
      undefined,
      now,
    )
    store.save("lists", { name: "Edited", entries: [{ ...entry, url: "https://two.test/" }] }, b.id)
    store.planDue(now + 60000, now)
    const run = store.schedules()[0].history[0].runId
    assert.ok(run)
    assert.equal(store.runDetail(run).list, "A, Edited")
    assert.deepEqual(
      JSON.parse(store.runRow(run).snapshot).list.entries.map((e: { url: string }) => e.url),
      [entry.url, "https://two.test/"],
    )
    assert.equal(JSON.parse(store.runRow(manual).snapshot).list.entries[1].readySelector, "main")
    store.saveSchedule({ ...schedule, listIds: [a.id] }, schedule.id, now + 60000)
    store.delete("lists", b.id)
    assert.deepEqual(store.schedules()[0].listIds, [a.id])
    // Recreate the single-list JSON persisted by earlier releases.
    const legacy = new Database(join(folder, "catchapage.sqlite"))
    try {
      legacy.run(
        "UPDATE schedules SET spec=json_set(json_remove(spec, '$.listIds'), '$.listId', listId)",
      )
    } finally {
      legacy.close()
    }
    assert.deepEqual(store.schedules()[0].listIds, [a.id])
    store.cancelRun(run)
    const previous = store.enqueue("", "", schedule.id)
    assert.equal(store.runDetail(previous).list, "A")
  } finally {
    store.close()
    await rm(folder, { recursive: true, force: true })
  }
})
