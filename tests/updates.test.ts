import assert from "node:assert/strict"
import { test } from "bun:test"
import {
  createUpdateChecker,
  downloadUpdatePackage,
  linuxPackage,
  updatePackageSuffix,
} from "../src/server/updates.js"

test("release checker compares versions numerically and links to the configured public repository", async () => {
  const check = createUpdateChecker(
    async (input) => {
      assert.equal(input, "https://api.github.com/repos/sametcn99/catchapage/releases/latest")
      return Response.json({ tag_name: "v1.10.0", html_url: "https://example.test/" })
    },
    "1.9.0",
    () => 100,
  )
  assert.deepEqual(await check(), {
    currentVersion: "1.9.0",
    latestVersion: "1.10.0",
    status: "available",
    checkedAt: 100,
    releaseUrl: "https://github.com/sametcn99/catchapage/releases/tag/v1.10.0",
  })
  const checkOlder = createUpdateChecker(async () => Response.json({ tag_name: "1.9.0" }), "1.10.0")
  assert.equal((await checkOlder()).status, "current")
})

test("release checks share an in-flight request, cache results, and refresh on demand", async () => {
  let time = 10
  let calls = 0
  const gate = Promise.withResolvers<void>()
  const check = createUpdateChecker(
    async () => {
      calls++
      await gate.promise
      return Response.json({ tag_name: "v1.0.0" })
    },
    "1.0.0",
    () => time,
  )
  const first = check()
  const concurrent = check(true)
  assert.equal(calls, 1)
  gate.resolve()
  assert.equal(await first, await concurrent)
  time += 1000
  await check()
  assert.equal(calls, 1)
  await check(true)
  assert.equal(calls, 2)
  time += 3600001
  assert.equal((await check()).status, "current")
  assert.equal(calls, 3)
})

test("platform match requires a published installer name, official URL and SHA-256 digest", async () => {
  assert.equal(updatePackageSuffix("win32", "arm64"), "windows-arm64-setup.exe")
  assert.equal(updatePackageSuffix("darwin", "x64"), "macos-x64.pkg")
  assert.equal(updatePackageSuffix("linux", "arm64", "deb"), "linux-arm64.deb")
  assert.equal(updatePackageSuffix("linux", "x64", "run"), "linux-x64.run")
  assert.equal(updatePackageSuffix("linux", "ia32", "deb"), undefined)
  const name = "catchapage-v2.0.0-macos-x64.pkg"
  const expected = {
    name,
    state: "uploaded",
    size: 100,
    browser_download_url: `https://github.com/sametcn99/catchapage/releases/download/v2.0.0/${name}`,
    digest: `sha256:${"a".repeat(64)}`,
  }
  const check = (assets: unknown[]) =>
    createUpdateChecker(
      async () => Response.json({ tag_name: "v2.0.0", assets }),
      "1.0.0",
      Date.now,
      "macos-x64.pkg",
    )
  const invalid = [
    { ...expected, name: "catchapage-v2.0.0-macos-arm64.pkg" },
    { ...expected, browser_download_url: "https://example.invalid/download" },
    { ...expected, digest: null },
    { ...expected, size: 0 },
    { ...expected, state: "new" },
  ]
  assert.equal(await check(invalid).packageFor(name), undefined)
  const asset = await check([...invalid, expected]).packageFor(name)
  assert.ok(asset)
  const requests: string[] = []
  await assert.rejects(
    downloadUpdatePackage(asset, async (url) => {
      requests.push(url)
      return Response.redirect("https://example.invalid/untrusted", 302)
    }),
    /unexpected download address/,
  )
  assert.deepEqual(requests, [expected.browser_download_url])
  const cdn = "https://release-assets.githubusercontent.com/package"
  await assert.rejects(
    downloadUpdatePackage(asset, async (url) => {
      return url === cdn ? new Response("partial data") : Response.redirect(cdn, 302)
    }),
    /SHA-256/,
  )
})

test("GitHub failure, absence, and rate-limit responses do not prevent app startup", async () => {
  const fixtures = [
    [new Response(null, { status: 404 }), "unpublished"],
    [new Response(null, { status: 429 }), "rate limit"],
    [new Response(null, { status: 403, headers: { "x-ratelimit-remaining": "0" } }), "rate limit"],
    [Response.json({ tag_name: "v2.0.0-rc.1", prerelease: true }), "Could not check"],
    [Response.json({ tag_name: "../unexpected" }), "Could not check"],
    [new Response(null, { status: 500 }), "Could not check"],
  ] as const
  for (const [response, expected] of fixtures) {
    const found = await createUpdateChecker(async () => response)()
    if (expected === "unpublished") assert.equal(found.status, expected)
    else {
      assert.equal(found.status, "error")
      assert.ok(found.message.includes(expected))
    }
  }
  const offline = createUpdateChecker(async () => {
    throw new Error("offline")
  })
  assert.equal((await offline()).status, "error")
})

test("Linux updates follow the package family and CPU", () => {
  for (const [release, format] of [
    ['ID=pop\nID_LIKE="ubuntu debian"', "deb"],
    ["ID=endeavouros\nID_LIKE=arch", "pkg.tar.zst"],
    ["ID=opensuse-tumbleweed", "rpm"],
    ['ID_LIKE="rhel fedora"', "rpm"],
    ["ID=alpine", "run"],
    ["NAME=Arch", "run"],
  ] as const) {
    assert.equal(
      updatePackageSuffix("linux", "arm64", linuxPackage(release)),
      `linux-arm64.${format}`,
    )
  }
  assert.equal(updatePackageSuffix("linux", "x64", "AppImage"), "linux-x64.AppImage")
})
