import assert from "node:assert/strict"
import { copyFile, mkdir, mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { basename, join, sep } from "node:path"
import { fileURLToPath } from "node:url"
import { test } from "bun:test"
import { chromium } from "playwright"
import { type RunDetail, defaultProfile } from "../src/model.js"
import { windowsUpdatePauseFile } from "../src/server/platform.js"
import { Store } from "../src/server/store.js"
import { fixture, until } from "./fixtures.js"
import { web } from "./web-fixture.js"

test("the executable serves its embedded UI and captures pages through its own worker", async () => {
  const folder = await mkdtemp(join(tmpdir(), "catchapage-executable-test-"))
  const version = (await Bun.file(new URL("../package.json", import.meta.url)).json()).version
  const platform = process.platform === "win32" ? "windows" : process.platform
  const name = `catchapage-${version}-${platform}-${process.arch}${platform === "windows" ? ".exe" : ""}`
  const appImage = platform === "linux" && process.env.CATCHAPAGE_TEST_APPIMAGE === "1"
  const path = appImage
    ? `release/catchapage-v${version}-linux-${process.arch}.AppImage`
    : `executables/${name}`
  const binary = fileURLToPath(new URL(`../dist/${path}`, import.meta.url))
  const portable = join(folder, "portable app")
  const executable = join(portable, basename(binary))
  const dataDir = join(folder, "data")
  const browserParts = chromium.executablePath().split(sep)
  const revision = browserParts.findIndex((part) => /^chromium(?:_[\w]+)?-\d+$/.test(part))
  assert.ok(revision > 0, "Install Chromium with bun run setup before testing.")
  const env = {
    ...process.env,
    ...(appImage ? { APPIMAGE_EXTRACT_AND_RUN: "1" } : {}),
    PLAYWRIGHT_BROWSERS_PATH: browserParts.slice(0, revision).join(sep),
    ...(process.platform === "win32" ? {} : { PATH: "/usr/bin:/bin" }),
  }
  let server: Awaited<ReturnType<typeof web>> | undefined
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined
  let background: ReturnType<typeof Bun.spawn> | undefined
  const site = await fixture((_request, response) => {
    response.setHeader("Content-Type", "text/html")
    response.end("<main>Portable capture fixture</main>")
  })
  try {
    await mkdir(portable)
    await copyFile(binary, executable)
    const output = Bun.spawnSync([executable, "--version"], { cwd: portable, env })
    assert.equal(output.exitCode, 0)
    assert.equal(output.stdout.toString().trim(), `Catchapage ${version}`)
    if (process.platform === "linux") {
      const dataHome = join(folder, "desktop data")
      const result = Bun.spawnSync([executable, "--install-launcher"], {
        cwd: portable,
        env: { ...env, XDG_DATA_HOME: dataHome },
      })
      assert.equal(result.exitCode, 0, result.stderr.toString())
      const launcher = await readFile(join(dataHome, "applications", "catchapage.desktop"), "utf8")
      assert.ok(
        launcher.includes(`Exec="${executable}"${appImage ? " --appimage-extract-and-run" : ""}\n`),
      )
      assert.match(launcher, /^Terminal=false$/m)
    }

    server = await web(dataDir, { executable, cwd: portable, env })
    browser = await chromium.launch()
    const page = await browser.newPage()
    await page.goto(server.link)
    await page.getByRole("heading", { name: "Capture dashboard" }).waitFor()
    await page.getByRole("link", { name: "Settings", exact: true }).click()
    await page.getByText("Chromium is installed.").waitFor()

    const request = <T>(path: string, method = "GET", value?: unknown) =>
      page.evaluate(
        async ({ path, method, value }) => {
          const response = await fetch(`/api${path}`, {
            method,
            headers: {
              Authorization: `Bearer ${sessionStorage.getItem("catchapage-session")}`,
              ...(value === undefined ? {} : { "Content-Type": "application/json" }),
            },
            ...(value === undefined ? {} : { body: JSON.stringify(value) }),
          })
          if (!response.ok) throw new Error(await response.text())
          return (await response.json()) as T
        },
        { path, method, value },
      )
    const profile = await request<{ id: string }>("/profiles", "POST", {
      ...defaultProfile,
      devices: ["desktop"],
    })
    const list = await request<{ id: string }>("/lists", "POST", {
      name: "Portable fixture",
      entries: [{ url: site.url }],
    })
    const run = await request<{ id: string }>("/runs", "POST", {
      profileId: profile.id,
      listId: list.id,
    })
    const result = await until(async () => {
      const detail = await request<RunDetail>(`/runs/${run.id}`)
      return detail.artifacts.some(({ kind }) => kind === "manifest") ? detail : undefined
    })
    assert.equal(result.status, "success", JSON.stringify(result))
    assert.ok(result.captures[0].artifacts.some(({ kind }) => kind === "png"))
    if (process.platform === "win32") {
      const store = new Store(dataDir)
      try {
        await until(() => !store.lease(), 8000)
        background = Bun.spawn([executable, "--worker", "--data-dir", dataDir], {
          cwd: portable,
          env,
        })
        await until(() => store.lease()?.persistent === 1)
        await request("/updates/quit", "POST")
        assert.equal(await background.exited, 0)
        const pause = windowsUpdatePauseFile(dataDir)
        assert.equal(await readFile(pause, "utf8"), "")
        await server.stop()
        server = await web(dataDir, { executable, cwd: portable, env })
        assert.equal(await Bun.file(pause).exists(), false)
      } finally {
        store.close()
      }
    }
  } finally {
    if (background && background.exitCode === null) {
      background.kill()
      await background.exited
    }
    await browser?.close()
    await server?.stop()
    await site.close()
    if (server) {
      const store = new Store(dataDir)
      try {
        await until(() => !store.lease(), 8000)
      } finally {
        store.close()
      }
    }
    await rm(folder, { recursive: true, force: true, maxRetries: 5 })
  }
}, 30000)
