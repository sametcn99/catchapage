import assert from "node:assert/strict"
import { createSocket } from "node:dgram"
import { once } from "node:events"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "bun:test"
import { type Profile, type UrlEntry, defaultProfile, profileSchema } from "../src/model.js"
import { contextOptions, executeCapture } from "../src/server/capture.js"
import { captureProxy, publicAddress } from "../src/server/network.js"
import { Store } from "../src/server/store.js"
import { fixture, until } from "./fixtures.js"

const entry = (url: string, readySelector = "", hideSelector = ""): UrlEntry => ({
  url,
  readySelector,
  hideSelector,
})

test("Chromium capture handles SVG, timeouts, delayed content, output failures and privacy within one run", async () => {
  let notFound = 0
  const site = await fixture((request, response) => {
    response.setHeader("Content-Type", "text/html")
    const path = request.url?.split("?")[0]
    if (path === "/404") {
      notFound++
      response.statusCode = 404
      response.end("missing")
      return
    }
    if (path === "/blank") {
      response.end("<body><script>document.body.remove()</script>")
      return
    }
    if (path === "/slow") {
      response.end(
        "<main class=loading>Loading…</main><script>setTimeout(()=>{document.querySelector('main').className='ready';document.querySelector('main').textContent='loaded'},180)</script>",
      )
      return
    }
    response.end(
      '<meta name="viewport" content="width=device-width,initial-scale=1"><svg width="40" height="40"><rect width="40" height="40"/></svg>',
    )
  })
  const folder = await mkdtemp(join(tmpdir(), "catchapage-capture-"))
  const store = new Store(folder)
  try {
    const root = join(folder, "absolute output")
    store.setOutputRoot(root)
    const profile = store.save("profiles", {
      ...structuredClone(defaultProfile),
      devices: ["desktop", "tablet"],
      options: {
        ...defaultProfile.options,
        desktop: { descriptor: "Desktop Chrome", width: 777, scale: 2 },
        tablet: { descriptor: "iPad (gen 7)", timezone: "Invalid/Timezone" },
      },
      capture: {
        ...defaultProfile.capture,
        readyMs: 800,
        settleMs: 0,
        navigationMs: 3000,
        concurrency: 2,
      },
    })
    assert.equal(contextOptions("desktop", profile).viewport?.width, 777)
    const list = store.save("lists", {
      name: "Local",
      entries: [
        entry(`${site.url}/svg?secret=${"s".repeat(300)}`),
        entry(`${site.url}/blank`),
        entry(`${site.url}/slow`, ".ready", ".loading"),
        entry(`${site.url}/404`),
        entry(`${site.url}/blocked`),
      ],
    })
    const runId = store.enqueue(profile.id, list.id)
    assert.equal(
      store.acquire("worker", false, () => false),
      true,
    )
    const run = store.claim("worker")
    assert.ok(run?.directory)
    const blocked = store.captures(runId).find((item) => item.url.endsWith("/blocked"))
    assert.ok(blocked)
    const [parent] = blocked.relative.split("/")
    await mkdir(run.directory, { recursive: true })
    await writeFile(join(run.directory, parent), "pre-existing file")
    await executeCapture(store, runId, () => {}, new AbortController().signal)
    store.finishRun(runId)
    const detail = store.runDetail(runId)
    assert.equal(detail.status, "partial")
    assert.equal(notFound, 1)
    assert.ok(run.directory?.startsWith(root))
    const desktop = detail.captures.filter((item) => item.device === "desktop")
    assert.deepEqual(
      desktop.map(({ status }) => status),
      ["success", "failed", "success", "failed", "failed"],
    )
    assert.match(desktop[1].error ?? "", /800 ms/)
    const timeout = desktop[1].durationMs
    assert.ok(timeout !== null && timeout >= 800 && timeout < 4200)
    assert.equal(desktop[3].httpStatus, 404)
    assert.equal(desktop[4].artifacts.length, 0)
    assert.ok(
      detail.captures
        .filter((item) => item.device === "tablet")
        .every((item) => item.status === "failed"),
    )
    const pngArtifact = desktop[0].artifacts.find(({ kind }) => kind === "png")
    assert.ok(pngArtifact)
    const png = store.artifact(runId, pngArtifact.id)
    assert.equal((await readFile(join(run.directory, png.relative))).readUInt32BE(16), 1554)
    const htmlArtifact = desktop[2].artifacts.find(({ kind }) => kind === "html")
    assert.ok(htmlArtifact)
    const html = store.artifact(runId, htmlArtifact.id)
    assert.match(await readFile(join(run.directory, html.relative), "utf8"), />loaded</)
    assert.doesNotMatch(JSON.stringify(detail), /s{100}/)
  } finally {
    store.close()
    await site.close()
    await rm(folder, { recursive: true, force: true })
  }
}, 30000)

test("Chromium uses custom DNS, applies host mappings, and reports an unresolved host", async () => {
  const folder = await mkdtemp(join(tmpdir(), "catchapage-dns-"))
  const store = new Store(folder)
  const site = await fixture((_request, response) => {
    response.setHeader("Content-Type", "text/html")
    response.end("<h1>Resolved through local DNS</h1>")
  })
  const dns = createSocket("udp4")
  const queried = new Set<string>()
  dns.on("message", (message, peer) => {
    const labels: string[] = []
    let offset = 12
    while (message[offset]) {
      const length = message[offset++]
      labels.push(message.subarray(offset, offset + length).toString())
      offset += length
    }
    offset++
    const name = labels.join(".")
    queried.add(name)
    const missing = name === "unresolved.test"
    const isA = !missing && message.readUInt16BE(offset) === 1
    const head = Buffer.from(message.subarray(0, 12))
    head.writeUInt16BE(missing ? 0x8183 : 0x8180, 2)
    head.writeUInt16BE(Number(isA), 6)
    head.writeUInt16BE(0, 8)
    head.writeUInt16BE(0, 10)
    const answer = Buffer.from([0xc0, 0x0c, 0, 1, 0, 1, 0, 0, 0, 30, 0, 4, 127, 0, 0, 1])
    dns.send(
      Buffer.concat([head, message.subarray(12, offset + 4), ...(isA ? [answer] : [])]),
      peer.port,
      peer.address,
    )
  })
  dns.bind(0, "127.0.0.1")
  await once(dns, "listening")
  try {
    const profile: Profile = {
      ...defaultProfile,
      devices: ["desktop"],
      capture: { ...defaultProfile.capture, settleMs: 0, navigationMs: 3000 },
      network: {
        dnsMode: "custom",
        dns: [`127.0.0.1:${dns.address().port}`],
        hosts: [{ from: "source.invalid", to: "mapped.test" }],
      },
    }
    const saved = store.save("profiles", profile)
    const list = store.save("lists", {
      name: "DNS",
      entries: [
        entry(`http://source.invalid:${site.port}`),
        entry(`http://unresolved.test:${site.port}`),
      ],
    })
    const id = store.enqueue(saved.id, list.id)
    assert.equal(
      store.acquire("worker", false, () => false),
      true,
    )
    const row = store.claim("worker")
    assert.ok(row?.directory)
    await mkdir(row.directory, { recursive: true })
    await executeCapture(store, id, () => {}, new AbortController().signal)
    store.finishRun(id)
    const run = store.runDetail(id)
    assert.equal(run.status, "partial", JSON.stringify(run))
    assert.equal(run.captures[0].status, "success")
    assert.equal(run.captures[1].stage, "navigation")
    assert.match(
      run.captures[1].error ?? "",
      /No answer from the custom DNS servers: unresolved.test/,
    )
    assert.deepEqual(run.captures[1].artifacts, [])
    assert.ok(queried.has("unresolved.test"))
    assert.ok(queried.has("mapped.test"))
    assert.ok(!queried.has("source.invalid"))
  } finally {
    dns.close()
    store.close()
    await site.close()
    await rm(folder, { recursive: true, force: true })
  }
}, 20000)

test("scheduled Chromium captures proxy pages and subresources and fail when the proxy closes", async () => {
  let visits = 0
  const site = await fixture((request, response) => {
    visits++
    if (request.url === "/asset.js") {
      response.setHeader("Content-Type", "text/javascript")
      response.end('document.querySelector("main").className = "ready"')
      return
    }
    response.setHeader("Content-Type", "text/html")
    response.end(
      `<main>Proxied page</main><script src="http://assets.proxy-capture.test:${site.port}/asset.js"></script>`,
    )
  })
  const folder = await mkdtemp(join(tmpdir(), "catchapage-proxied-"))
  const store = new Store(folder)
  try {
    const proxy = await captureProxy({
      ...defaultProfile.network,
      hosts: ["page.proxy-capture.test", "assets.proxy-capture.test"].map((from) => ({
        from,
        to: "127.0.0.1",
      })),
    })
    assert.ok(proxy)
    const base = Date.parse("2026-11-10T00:00:00Z")
    const scheduledRun = async (minutes: number) => {
      const now = base + minutes * 60000
      store.planDue(now, now)
      const run = store.claim("worker")
      assert.ok(run?.directory)
      await mkdir(run.directory, { recursive: true })
      await executeCapture(store, run.id, () => {}, new AbortController().signal)
      store.finishRun(run.id)
      const detail = store.runDetail(run.id)
      assert.equal(detail.source, "scheduled")
      return detail
    }
    try {
      const profile = store.save(
        "profiles",
        profileSchema.parse({
          ...defaultProfile,
          devices: ["desktop"],
          capture: { ...defaultProfile.capture, retries: 0, navigationMs: 3000, settleMs: 0 },
          network: { socksProxy: proxy.url, direct: defaultProfile.network },
        }),
      )
      const list = store.save("lists", {
        name: "Proxy fixture",
        entries: [
          entry(`http://page.proxy-capture.test:${site.port}/`, ".ready"),
          entry(site.url, ".ready"),
        ],
      })
      store.saveSchedule(
        {
          name: "Proxy schedule",
          enabled: true,
          timezone: "UTC",
          profileId: profile.id,
          listIds: [list.id],
          rule: { type: "interval", every: 1, unit: "minute" },
        },
        undefined,
        base,
      )
      assert.ok(store.acquire("worker", false, () => false))
      const run = await scheduledRun(1)
      assert.equal(run.status, "success", JSON.stringify(run))
      assert.ok(visits >= 4)
    } finally {
      await proxy.close()
    }
    const visitsBeforeFailure = visits
    const failed = await scheduledRun(2)
    assert.equal(failed.status, "failed", JSON.stringify(failed))
    for (const capture of failed.captures) {
      assert.equal(capture.stage, "navigation")
      assert.match(capture.error ?? "", /ERR_PROXY_CONNECTION_FAILED/)
      assert.deepEqual(capture.artifacts, [])
    }
    assert.equal(visits, visitsBeforeFailure)
  } finally {
    store.close()
    await site.close()
    await rm(folder, { recursive: true, force: true })
  }
}, 20000)

test("network policy permits configured targets and keeps unrelated resources outside the capture", async () => {
  for (const ip of [
    "127.0.0.1",
    "10.1.2.3",
    "169.254.1.2",
    "::1",
    "::ffff:127.0.0.1",
    "fd00::1",
    "fe80::1",
    "2001:db8::1",
  ]) {
    assert.equal(publicAddress(ip), false, ip)
  }
  for (const ip of ["8.8.8.8", "2606:4700:4700::1111"]) assert.equal(publicAddress(ip), true, ip)
  let excluded = 0
  const unlisted = await fixture((_request, response) => {
    excluded++
    response.end("Unlisted resource")
  })
  const allowed = await fixture((_request, response) => {
    response.setHeader("Content-Type", "text/html")
    response.end(`<h1>Trusted fixture</h1><img src="${unlisted.url}/image">`)
  })
  const folder = await mkdtemp(join(tmpdir(), "catchapage-policy-"))
  const store = new Store(folder)
  try {
    const profile = store.save(
      "profiles",
      profileSchema.parse({
        ...defaultProfile,
        devices: ["desktop"],
        network: {
          policy: { access: "trusted", httpsOnly: false, targets: [allowed.url] },
          saved: defaultProfile.network,
        },
      }),
    )
    const list = store.save("lists", { name: "Trusted network", entries: [entry(allowed.url)] })
    const id = store.enqueue(profile.id, list.id)
    assert.ok(store.acquire("policy-worker", false, () => false))
    const run = store.claim("policy-worker")
    assert.ok(run?.directory)
    await mkdir(run.directory, { recursive: true })
    await executeCapture(store, id, () => {}, new AbortController().signal)
    store.finishRun(id)
    assert.equal(store.runDetail(id).status, "success")
    assert.equal(excluded, 0)
  } finally {
    store.close()
    await allowed.close()
    await unlisted.close()
    await rm(folder, { recursive: true, force: true })
  }
}, 15000)

test("capture waits until the ready element and hidden loader conditions hold together", async () => {
  const site = await fixture((_request, response) => {
    response.setHeader("Content-Type", "text/html")
    response.end(`<body><script>
      setTimeout(() => {
        document.body.innerHTML = '<p class="loading">Loading…</p><main class="ready">Preparing</main>'
        setTimeout(() => {
          document.querySelector('.loading').remove()
          document.querySelector('.ready').textContent = 'Ready to capture'
        }, 1000)
      }, 150)
    </script></body>`)
  })
  const folder = await mkdtemp(join(tmpdir(), "catchapage-readiness-"))
  const store = new Store(folder)
  try {
    const profile = store.save("profiles", {
      ...defaultProfile,
      devices: ["desktop"],
      capture: { ...defaultProfile.capture, settleMs: 0, readyMs: 5000 },
    })
    const list = store.save("lists", {
      name: "Readiness",
      entries: [entry(site.url, ".ready", ".loading")],
    })
    const runId = store.enqueue(profile.id, list.id)
    assert.ok(store.acquire("readiness", false, () => false))
    const run = store.claim("readiness")
    assert.ok(run?.directory)
    await mkdir(run.directory, { recursive: true })
    await executeCapture(store, runId, () => {}, new AbortController().signal)
    const [capture] = store.runDetail(runId).captures
    assert.equal(capture.status, "success", capture.error ?? undefined)
    const html = capture.artifacts.find(({ kind }) => kind === "html")
    assert.ok(html)
    const content = await readFile(
      join(run.directory, store.artifact(runId, html.id).relative),
      "utf8",
    )
    assert.match(content, /<main class="ready">Ready to capture<\/main>/)
    assert.doesNotMatch(content, /<body><p class="loading">/)
  } finally {
    store.close()
    await site.close()
    await rm(folder, { recursive: true, force: true })
  }
}, 15000)

test("capture retries temporary HTTP responses, follows redirects and enforces a total time budget", async () => {
  const hits = new Map<string, number>()
  const site = await fixture((request, response) => {
    const path = request.url?.split("?")[0] ?? "/"
    const count = (hits.get(path) ?? 0) + 1
    hits.set(path, count)
    response.setHeader("Content-Type", "text/html")
    if (path === "/retry" && count <= 2) {
      response.statusCode = 503
      response.end("Temporary error")
    } else if (path === "/retry") {
      response.writeHead(302, { Location: "/final?token=redirect-secret" })
      response.end()
    } else if (path === "/hung") {
      // Leave navigation pending so the total capture budget, not the navigation timeout, ends it.
    } else if (path === "/permanent") {
      response.statusCode = 410
      response.end("Gone")
    } else {
      response.end("<main>Redirect complete</main>")
    }
  })
  const folder = await mkdtemp(join(tmpdir(), "catchapage-retries-"))
  const store = new Store(folder)
  try {
    const profile = store.save("profiles", {
      ...defaultProfile,
      devices: ["desktop"],
      capture: {
        ...defaultProfile.capture,
        retries: 3,
        settleMs: 0,
        totalMs: 2100,
        navigationMs: 9000,
      },
    })
    const list = store.save("lists", {
      name: "Retries",
      entries: [
        entry(`${site.url}/retry`),
        entry(`${site.url}/hung`),
        entry(`${site.url}/permanent`),
      ],
    })
    const runId = store.enqueue(profile.id, list.id)
    assert.ok(store.acquire("retry", false, () => false))
    const run = store.claim("retry")
    assert.ok(run?.directory)
    await mkdir(run.directory, { recursive: true })
    const logs: string[] = []
    await executeCapture(
      store,
      runId,
      (_stage, message) => logs.push(message),
      new AbortController().signal,
    )
    store.finishRun(runId)
    const result = store.runDetail(runId)
    const [redirect, hung, permanent] = result.captures

    assert.equal(result.status, "partial")
    assert.equal(redirect.status, "success", redirect.error ?? undefined)
    assert.equal(redirect.httpStatus, 200)
    assert.equal(redirect.finalUrl, `${site.url}/final?redacted`)
    assert.equal(hits.get("/retry"), 3)
    assert.equal(hits.get("/final"), 1)
    assert.equal(hits.get("/permanent"), 1)
    assert.equal(hits.get("/hung"), 1)
    assert.equal(permanent.httpStatus, 410)
    assert.equal(hung.stage, "navigation")
    assert.match(hung.error ?? "", /total time budget/)
    assert.deepEqual(hung.artifacts, [])
    assert.ok(hung.durationMs !== null && hung.durationMs >= 2000 && hung.durationMs < 5000)
    assert.equal(logs.filter((message) => message.includes("HTTP 503, retrying")).length, 2)
    assert.doesNotMatch(JSON.stringify({ result, logs }), /redirect-secret/)
  } finally {
    store.close()
    await site.close()
    await rm(folder, { recursive: true, force: true })
  }
}, 15000)

test("the Chromium context limit holds across URLs and devices", async () => {
  const folder = await mkdtemp(join(tmpdir(), "catchapage-context-limit-"))
  const store = new Store(folder)
  const firstWave = Promise.withResolvers<void>()
  const requested = new Map<string, number>()
  const site = await fixture((request, response) => {
    const path = request.url ?? "/"
    if (!["/first", "/second"].includes(path)) {
      response.writeHead(404).end()
      return
    }
    requested.set(path, (requested.get(path) ?? 0) + 1)
    void firstWave.promise.then(() => {
      if (!response.destroyed)
        response.writeHead(200, { "Content-Type": "text/html" }).end("<main>Captured</main>")
    })
  })
  let pending: Promise<void> | undefined
  try {
    const profile = store.save("profiles", {
      ...defaultProfile,
      capture: { ...defaultProfile.capture, concurrency: 2, settleMs: 0 },
    })
    const list = store.save("lists", {
      name: "Context limits",
      entries: [entry(`${site.url}/first`), entry(`${site.url}/second`)],
    })
    const id = store.enqueue(profile.id, list.id)
    assert.ok(store.acquire("contexts", false, () => false))
    const job = store.claim("contexts")
    assert.ok(job?.directory)
    await mkdir(job.directory, { recursive: true })
    pending = executeCapture(store, id, () => {}, new AbortController().signal)
    await until(() => (requested.get("/first") ?? 0) >= 2)
    const active = store.captures(id).filter(({ status }) => status === "running")
    assert.equal(active.length, 2)
    assert.deepEqual([...requested], [["/first", 2]])
    firstWave.resolve()
    await pending
    store.finishRun(id)
    assert.equal(store.runDetail(id).status, "success")
    assert.equal(store.runDetail(id).captures.length, 6)
    assert.deepEqual(
      [...requested],
      [
        ["/first", 3],
        ["/second", 3],
      ],
    )
  } finally {
    firstWave.resolve()
    await pending?.catch(() => {})
    store.close()
    await site.close()
    await rm(folder, { recursive: true, force: true })
  }
}, 15000)
