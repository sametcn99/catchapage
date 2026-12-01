import assert from "node:assert/strict"
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "bun:test"
import { type Profile, defaultProfile, profileSchema } from "../src/model.js"
import { executeCapture } from "../src/server/capture.js"
import { prepareContentBlocking, selectRulesets } from "../src/server/content-blocking.js"
import { captureProxy } from "../src/server/network.js"
import { Store } from "../src/server/store.js"
import { fixture } from "./fixtures.js"

test("filter selection respects Chromium limits and prioritizes default, global, and matching regional lists", () => {
  const rulesets = ["other", "turkish", "global", "default", "large", "ubol-tests"].map((id) => ({
    id,
    enabled: id === "default",
  }))
  const details = rulesets.map(({ id }) => ({
    id,
    lang: { other: "de", turkish: "tr" }[id],
    rules: { plain: id === "large" ? 501 : 100 },
  }))
  assert.deepEqual(selectRulesets(rulesets, details, "tr-TR", 3, 500), {
    enabledRulesets: ["default", "global", "turkish"],
    skippedRulesets: ["large", "other"],
  })
  assert.deepEqual(selectRulesets(rulesets, details, "de-DE", 50, 300), {
    enabledRulesets: ["default", "global", "other"],
    skippedRulesets: ["large", "turkish"],
  })
})

test("official uBlock Origin Lite blocks fixture ads while preserving page content, device isolation, and archives", async () => {
  let adRequests = 0
  const site = await fixture((request, response) => {
    if (request.url === "/advert.js") {
      adRequests++
      response.setHeader("Content-Type", "text/javascript")
      response.end('document.documentElement.dataset.adFixture = "executed"')
      return
    }
    response.setHeader("Content-Type", "text/html")
    response.end(
      `<main>Capture fixture</main><aside class="ad-banner-slot">Advertisement</aside>
       <script src="http://ad.doubleclick.net:${site.port}/advert.js"></script>
       <script>
         document.documentElement.dataset.session = localStorage.fixture || "fresh";
         localStorage.fixture = "existing";
         const ad = document.querySelector(".ad-banner-slot");
         const report = setInterval(() => {
           if (getComputedStyle(ad).display !== "none") return;
           document.documentElement.dataset.cosmeticFilter = "hidden";
           clearInterval(report);
         }, 25);
       </script>`,
    )
  })
  const root = await mkdtemp(join(tmpdir(), "catchapage-content-blocking-"))
  const store = new Store(root)
  let proxy: Awaited<ReturnType<typeof captureProxy>> = null
  try {
    const spec = {
      ...defaultProfile,
      devices: ["desktop", "mobile"],
      options: {
        ...defaultProfile.options,
        mobile: { ...defaultProfile.options.mobile, locale: "tr-TR" },
      },
      network: {
        ...defaultProfile.network,
        hosts: ["news.example.test", "ad.doubleclick.net"].map((from) => ({
          from,
          to: "127.0.0.1",
        })),
      },
      capture: {
        ...defaultProfile.capture,
        archive: true,
        totalMs: 30000,
        settleMs: 0,
        concurrency: 2,
      },
    } satisfies Profile
    const { contentBlocking: _filter, ...legacyCapture } = spec.capture
    const profile = store.save("profiles", { ...spec, capture: legacyCapture } as Profile)
    assert.equal(profileSchema.parse(profile).capture.contentBlocking, false)
    const list = store.save("lists", {
      name: "Filtering fixture",
      entries: [
        { url: `http://news.example.test:${site.port}/`, readySelector: "", hideSelector: "" },
      ],
    })
    proxy = await captureProxy(spec.network)
    assert.ok(proxy)
    const before = store.enqueue(profile.id, list.id)
    store.save(
      "profiles",
      {
        ...spec,
        capture: { ...spec.capture, contentBlocking: true },
        network: { socksProxy: proxy.url, direct: defaultProfile.network },
      },
      profile.id,
    )
    assert.ok(store.acquire("worker", false, () => false))
    const complete = async (id: string) => {
      const run = store.claim("worker")
      assert.equal(run?.id, id)
      const directory = run?.directory
      assert.ok(directory)
      const log: string[] = []
      await executeCapture(
        store,
        id,
        (_, message) => log.push(message),
        new AbortController().signal,
      )
      store.finishRun(id)
      const results = store.runDetail(id).captures
      const html = await Promise.all(
        results.map(async (result) => {
          assert.equal(result.status, "success", `${result.device} ${result.stage} ${result.error}`)
          assert.deepEqual(result.artifacts.map(({ kind }) => kind).sort(), [
            "html",
            "mhtml",
            "png",
          ])
          const artifact = result.artifacts.find(({ kind }) => kind === "html")
          assert.ok(artifact)
          return readFile(join(directory, store.artifact(id, artifact.id).relative), "utf8")
        }),
      )
      for (const source of html) {
        assert.match(source, /<main>Capture fixture<\/main>/)
        assert.match(source, /data-session="fresh"/)
      }
      return { results, html, log }
    }
    const original = await complete(before)
    assert.ok(original.html.every((html) => html.includes('data-ad-fixture="executed"')))
    await assert.rejects(stat(join(root, "extensions")), { code: "ENOENT" })
    assert.equal(adRequests, 2)

    const cosmetic = store.save("lists", {
      name: "Cosmetic filtering fixture",
      entries: [{ ...list.entries[0], readySelector: 'html[data-cosmetic-filter="hidden"] main' }],
    })
    const enabled = store.enqueue(profile.id, cosmetic.id)
    store.save("profiles", spec, profile.id)
    const filtered = await complete(enabled)
    assert.ok(filtered.html.every((html) => !html.includes('data-ad-fixture="executed"')))
    assert.ok(filtered.html.every((html) => html.includes('data-cosmetic-filter="hidden"')))
    assert.equal(adRequests, 2)
    for (const capture of filtered.results) {
      const state = capture.profile?.contentBlocking as {
        extension: string
        mode: string
        enabledRulesets: string[]
        skippedRulesets: string[]
      }
      assert.equal(state.extension, "uBlock Origin Lite")
      assert.equal(state.mode, "Complete")
      assert.equal(state.enabledRulesets.length, 50)
      assert.equal(state.skippedRulesets.length, 5)
      assert.ok(state.enabledRulesets.includes("easylist"))
      assert.ok(!state.enabledRulesets.includes("ubol-tests"))
      if (capture.device === "mobile") assert.ok(state.enabledRulesets.includes("tur-0"))
    }
    assert.ok(filtered.log.some((message) => message.includes("50 filter lists")))
    const unpacked = await readdir(join(root, "extensions"))
    assert.equal(unpacked.length, 1)
    assert.match(unpacked[0], /^ublock-origin-lite-/)
    const packageFile = join(root, "extensions", unpacked[0], "source.zip")
    assert.ok((await stat(packageFile)).size > 0)
    await writeFile(packageFile, "unverified fixture")
    await assert.rejects(
      prepareContentBlocking(root, new AbortController().signal, false),
      /verified extension package is required/,
    )
    await assert.rejects(stat(join(root, "extensions", unpacked[0], "_metadata")), {
      code: "ENOENT",
    })

    const disabled = await complete(store.enqueue(profile.id, list.id))
    assert.ok(disabled.html.every((html) => html.includes('data-ad-fixture="executed"')))
    assert.ok(disabled.html.every((html) => !html.includes('data-cosmetic-filter="hidden"')))
    assert.ok(disabled.results.every((capture) => !capture.profile?.contentBlocking))
    assert.equal(adRequests, 4)
  } finally {
    store.close()
    await proxy?.close()
    await site.close()
    await rm(root, { recursive: true, force: true, maxRetries: 3 })
  }
}, 120000)
