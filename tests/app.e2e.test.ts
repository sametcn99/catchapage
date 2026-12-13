import { test } from "bun:test"
import assert from "node:assert/strict"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { pathToFileURL } from "node:url"
import { chromium, type Page } from "playwright"
import { captureProxy } from "../src/server/network.js"
import { fixture, until } from "./fixtures.js"
import { web } from "./web-fixture.js"

async function checkRequiredMarkers(page: Page) {
  const fields = await page.locator("main label").evaluateAll((labels) =>
    labels.flatMap((label) => {
      const control = label.querySelector(":scope > :is(input, textarea, select)")
      if (!control) return []
      const title = label.querySelector(":scope > span")
      return [
        {
          name: label.textContent?.trim().slice(0, 50),
          required: control.matches(":enabled:required"),
          marked: !!title && getComputedStyle(title, "::after").content.includes("*"),
        },
      ]
    }),
  )
  assert.ok(fields.some((field) => field.required))
  assert.deepEqual(
    fields.filter((field) => field.marked !== field.required),
    [],
  )
}

test("browser configures capture, filters history and opens downloadable offline artifacts", async () => {
  const root = await mkdtemp(join(tmpdir(), "catchapage-app-"))
  const server = await web(root)
  const font = await readFile(
    new URL(import.meta.resolve("@fontsource-variable/inter/files/inter-latin-wght-normal.woff2")),
  )
  const site = await fixture((request, response) => {
    const path = request.url?.split("?")[0]
    if (path === "/style.css") {
      response.setHeader("Content-Type", "text/css")
      response.end(
        "@font-face{font-family:Fixture;src:url(/font.woff2) format('woff2');font-weight:100 900} h1{font-family:Fixture;color:rgb(12,34,56)}",
      )
    } else if (path === "/font.woff2") {
      response.setHeader("Content-Type", "font/woff2")
      response.end(font)
    } else if (path === "/figure.svg") {
      response.setHeader("Content-Type", "image/svg+xml")
      response.end(
        '<svg xmlns="http://www.w3.org/2000/svg" width="33" height="20"><rect width="33" height="20"/></svg>',
      )
    } else {
      response.setHeader("Content-Type", "text/html")
      response.end(
        '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/style.css"><main><h1>Offline fixture</h1><img src="/figure.svg"><script>console.log("local-fixture")</script></main>',
      )
    }
  })
  const browser = await chromium.launch()
  let proxy: Awaited<ReturnType<typeof captureProxy>> = null
  try {
    proxy = await captureProxy({
      dnsMode: "system",
      dns: [],
      hosts: [{ from: "archive.test", to: "127.0.0.1" }],
    })
    assert.ok(proxy)
    assert.equal((await fetch(`${server.origin}/api/catalog`)).status, 401)
    assert.equal(
      (
        await fetch(`${server.origin}/api/session`, {
          method: "POST",
          headers: { origin: "https://foreign.test", "Content-Type": "application/json" },
          body: "{}",
        })
      ).status,
      403,
    )
    const page = await browser.newPage({ viewport: { width: 1280, height: 850 }, locale: "tr-TR" })
    const failures: string[] = []
    page.on("pageerror", (error) => failures.push(error.message))
    await page.goto(server.link)
    await page.getByRole("heading", { name: "Capture dashboard" }).waitFor()
    assert.equal(await page.locator("html").getAttribute("lang"), "en")
    if (process.env.CATCHAPAGE_AUDIT_SCREENSHOT)
      await page.screenshot({ path: process.env.CATCHAPAGE_AUDIT_SCREENSHOT })
    await page.getByRole("link", { name: "Create profile", exact: true }).click()
    await page.getByLabel("Profile name").fill("Archive profile")
    await checkRequiredMarkers(page)
    await page.getByLabel("Tablet", { exact: true }).uncheck()
    await page.getByLabel("Create offline MHTML archives").check()
    await page.getByLabel("Record page console messages and JavaScript errors").check()
    await page.getByRole("combobox", { name: "Network access" }).selectOption("legacy")
    await page.getByLabel("SOCKS5 proxy").fill(proxy.url)
    await checkRequiredMarkers(page)
    assert.ok(await page.getByRole("combobox", { name: "DNS", exact: true }).isDisabled())
    await page.getByRole("button", { name: "Save profile" }).click()
    await page.getByRole("link", { name: "Archive profile", exact: true }).click()
    assert.equal(await page.getByLabel("SOCKS5 proxy").inputValue(), proxy.url)
    await page.getByRole("link", { name: "URL lists", exact: true }).click()
    await page.getByRole("link", { name: "New URL list", exact: true }).click()
    await page.getByLabel("List name").fill("Local pages")
    await checkRequiredMarkers(page)
    const bulk = page.getByLabel("Paste URLs in bulk")
    const target = `http://archive.test:${site.port}/?token=fixture-secret`
    const saveList = page.getByRole("button", { name: "Save list" })
    await bulk.fill(`[Fixture](${target}) and ${target}. More info at https://example.org/help.`)
    assert.ok(await saveList.isDisabled())
    assert.equal(await page.getByLabel("URL 1", { exact: true }).inputValue(), "")
    await page.getByRole("button", { name: "Add (2)", exact: true }).click()
    assert.equal(await page.getByLabel("URL 1", { exact: true }).inputValue(), target)
    assert.equal(
      await page.getByLabel("URL 2", { exact: true }).inputValue(),
      "https://example.org/help",
    )
    assert.equal(await bulk.inputValue(), "")
    await checkRequiredMarkers(page)
    await page.getByRole("button", { name: "Remove URL 2" }).click()
    await bulk.fill(target)
    await page.getByText("All URLs are already in the list.").waitFor()
    await page.getByRole("button", { name: "Clear", exact: true }).click()
    await page.getByRole("button", { name: "Save list" }).click()
    await page.getByRole("link", { name: "Local pages", exact: true }).waitFor()
    await page.getByRole("link", { name: "New URL list", exact: true }).click()
    await page.getByLabel("List name").fill("More pages")
    await page.getByLabel("URL 1", { exact: true }).fill(target)
    await saveList.click()
    await page.getByRole("link", { name: "More pages", exact: true }).waitFor()
    await page.getByRole("link", { name: "Schedules", exact: true }).click()
    await page.getByRole("link", { name: "New schedule" }).click()
    const frequency = page.getByLabel("Frequency")
    for (const type of ["once", "daily", "weekly", "interval"]) {
      await frequency.selectOption(type)
      await checkRequiredMarkers(page)
    }
    const secondList = page.getByRole("checkbox", { name: /More pages/ })
    await secondList.check()
    await page.getByLabel("Schedule name").fill("Both lists")
    await page.getByLabel("Enable on save").uncheck()
    await page.getByRole("button", { name: "Save schedule" }).click()
    await page.getByRole("link", { name: "Edit schedule" }).click()
    await secondList.waitFor()
    assert.ok(await secondList.isChecked())
    await page.getByRole("link", { name: "New capture", exact: true }).click()
    await page.getByRole("combobox", { name: "Capture profile", exact: true }).waitFor()
    await checkRequiredMarkers(page)
    const firstList = page.getByRole("checkbox", { name: /Local pages/ })
    await firstList.uncheck()
    assert.ok(await page.getByRole("button", { name: "Start capture" }).isDisabled())
    await firstList.check()
    await secondList.check()
    await page.getByText("2 selected · 1 page per device").waitFor()
    await page.getByRole("button", { name: "Start capture" }).click()
    await page
      .getByText(/Local pages, More pages/)
      .first()
      .waitFor()
    await page.getByRole("img", { name: "Full-page screenshot" }).waitFor({ timeout: 15000 })
    await page.getByRole("button", { name: "Prepare for sharing" }).click()
    await page.getByLabel("width", { exact: true }).fill("10")
    await checkRequiredMarkers(page)
    await page.getByLabel("height", { exact: true }).fill("10")
    await page.getByRole("button", { name: "Add mask", exact: true }).click()
    await page.getByText("1 masks applied").waitFor()
    const shareEvent = page.waitForEvent("download")
    await page.getByRole("button", { name: "Export for sharing" }).click()
    const shared = await shareEvent
    assert.equal(shared.suggestedFilename(), "capture.png")
    const sharedPath = join(root, "shared.png")
    await shared.saveAs(sharedPath)
    const sharedPng = await readFile(sharedPath)
    const maskedPixel = await page.evaluate(
      async (bytes) => {
        const image = await createImageBitmap(
          new Blob([Uint8Array.from(bytes)], { type: "image/png" }),
        )
        const canvas = new OffscreenCanvas(1, 1)
        const ctx = canvas.getContext("2d")
        ctx?.drawImage(image, 0, 0)
        return Array.from(ctx?.getImageData(0, 0, 1, 1).data ?? [])
      },
      [...sharedPng],
    )
    assert.deepEqual(maskedPixel, [0, 0, 0, 255])
    await page.getByRole("button", { name: "HTML", exact: true }).click()
    const folder = await page.locator(".capture-folder code").textContent()
    assert.ok(folder)
    const html = await readFile(join(folder, "page.html"), "utf8")
    assert.match(html, /Offline fixture/)
    const frame = page.frameLocator('iframe[title="Captured HTML"]')
    await frame.getByRole("heading", { name: "Offline fixture" }).waitFor()
    assert.equal(await page.locator("iframe").getAttribute("sandbox"), "")
    const popup = page.waitForEvent("popup")
    await page.getByRole("button", { name: "Open in new tab" }).click()
    const external = await popup
    await external.frameLocator("iframe").getByText("Offline fixture").waitFor()
    assert.equal(await external.evaluate(() => window.opener), null)
    await external.close()
    await page.getByRole("button", { name: "Source", exact: true }).click()
    const editor = page.locator(".monaco-editor .view-lines")
    await editor.getByText("Offline fixture", { exact: false }).first().waitFor()
    assert.ok((await editor.locator(".view-line").count()) > html.split("\n").length)
    const runFiles = page.getByRole("region", { name: "Run files" })
    await runFiles.getByRole("button", { name: "Log", exact: true }).click()
    await page.getByRole("textbox", { name: "Search logs" }).fill("local-fixture")
    await until(() =>
      page
        .locator(".preview pre")
        .textContent()
        .then((value) => value?.includes("local-fixture")),
    )
    await runFiles.getByRole("button", { name: "Manifest", exact: true }).click()
    const manifest = await until(async () => {
      const raw = await page.locator(".preview pre").textContent()
      return raw?.startsWith("{") ? raw : undefined
    })
    assert.match(manifest, /"httpStatus": 200/)
    assert.doesNotMatch(manifest, /fixture-secret/)
    assert.equal(JSON.parse(manifest).captures[0].directory, undefined)
    assert.ok(await editor.isVisible())
    const other = page.locator('.variant[aria-pressed="false"]').first()
    await other.click()
    const otherFolder = await page.locator(".capture-folder code").textContent()
    assert.ok(otherFolder && otherFolder !== folder)
    assert.match(await readFile(join(otherFolder, "page.html"), "utf8"), /Offline fixture/)
    assert.equal(await runFiles.locator("pre").textContent(), manifest)
    await runFiles.getByRole("button", { name: "Collapse" }).click()
    await page.getByRole("button", { name: "MHTML", exact: true }).click()
    await page
      .locator(".archive-preview")
      .getByText(/figure\.svg/)
      .waitFor()
    const downloadEvent = page.waitForEvent("download")
    await page.getByRole("link", { name: "Download", exact: true }).click()
    const path = join(root, "offline.mhtml")
    await (await downloadEvent).saveAs(path)
    const mhtml = await readFile(path, "utf8")
    for (const asset of ["/figure.svg", "/style.css", "/font.woff2"])
      assert.ok(mhtml.includes(asset), asset)
    const bundleEvent = page.waitForEvent("download")
    await page.getByRole("link", { name: "Download all" }).click()
    const zip = join(root, "bundle.zip")
    await (await bundleEvent).saveAs(zip)
    const contents = await readFile(zip)
    assert.equal(contents.readUInt32LE(0), 0x04034b50)
    assert.ok(contents.includes(Buffer.from("manifest.json")))
    await page.getByRole("link", { name: "Runs", exact: true }).last().click()
    await page.getByRole("combobox", { name: "Run status" }).selectOption("success")
    await page.getByRole("combobox", { name: "Sort by" }).selectOption("durationMs")
    const search = page.getByRole("textbox", { name: "Search by URL or hostname" })
    await search.fill("archive.test")
    await search.press("Enter")
    await page.getByRole("link", { name: "Archive profile", exact: true }).waitFor()
    assert.match(page.url(), /status=success.*sort=durationMs.*q=archive\.test/)
    await page.setViewportSize({ width: 390, height: 810 })
    assert.ok(
      await page.evaluate(() => document.documentElement.scrollWidth === innerWidth),
      "The runs table should scroll inside its card on mobile",
    )
    await page.getByRole("button", { name: "Open menu" }).click()
    await page
      .getByRole("navigation", { name: "Main menu" })
      .getByRole("link", { name: "Overview" })
      .click()
    await page.getByRole("heading", { name: "Capture dashboard" }).waitFor()
    await page.evaluate(() => document.fonts.ready)
    const viewport = await page.evaluate(() => ({
      width: innerWidth,
      scrollWidth: document.documentElement.scrollWidth,
      overflowing: Array.from(document.querySelectorAll("main *"))
        .filter(
          (element) =>
            element.getBoundingClientRect().right > innerWidth && !element.closest(".table-scroll"),
        )
        .slice(0, 8)
        .map((element) => element.className),
    }))
    assert.ok(viewport.scrollWidth <= viewport.width, JSON.stringify(viewport))
    assert.deepEqual(failures, [])

    await site.close()
    const offline = await browser.newContext({ offline: true })
    const reader = await offline.newPage()
    await reader.goto(pathToFileURL(path).href)
    const rendered = await reader.evaluate(async () => {
      await document.fonts.ready
      const heading = document.querySelector("h1")
      return {
        text: heading?.textContent,
        color: heading && getComputedStyle(heading).color,
        width: document.querySelector("img")?.naturalWidth,
        font: [...document.fonts].find((item) => item.family === "Fixture")?.status,
      }
    })
    assert.deepEqual(rendered, {
      text: "Offline fixture",
      color: "rgb(12, 34, 56)",
      width: 33,
      font: "loaded",
    })
  } finally {
    await browser.close()
    await proxy?.close()
    await site.close()
    await server.stop()
    await delay(2000)
    await rm(root, { recursive: true, force: true })
  }
}, 60000)

test("the app stays dark with a light system preference and displays GitHub update results", async () => {
  const root = await mkdtemp(join(tmpdir(), "catchapage-updates-"))
  const server = await web(root)
  const browser = await chromium.launch()
  const releaseUrl = "https://github.com/sametcn99/catchapage/releases/tag/v1.1.0"
  const installer = "catchapage-v1.1.0-linux-x64.deb"
  try {
    const page = await browser.newPage({ colorScheme: "light" })
    page.setDefaultTimeout(6000)
    const calls: boolean[] = []
    await page.route(
      (url) => url.pathname === "/api/updates",
      async (route) => {
        const manual = new URL(route.request().url()).searchParams.has("refresh")
        calls.push(manual)
        await route.fulfill({
          json: {
            status: manual ? "current" : "available",
            currentVersion: "1.0.0",
            latestVersion: manual ? "1.0.0" : "1.1.0",
            releaseUrl,
            ...(manual ? {} : { package: { name: installer } }),
            checkedAt: Date.now(),
          },
        })
      },
    )
    await page.route(
      (url) => url.pathname === "/api/updates/package",
      async (route) => {
        if (route.request().method() === "POST") {
          assert.deepEqual(route.request().postDataJSON(), { name: installer })
          await route.fulfill({ json: { url: "/api/updates/package?ticket=fixture" } })
        } else {
          await route.fulfill({
            headers: { "Content-Disposition": `attachment; filename="${installer}"` },
            body: "installer",
          })
        }
      },
    )
    await page.goto(server.link)
    let trayEnabled = false
    await page.route("**/api/settings/tray", async (route) => {
      if (route.request().method() === "PUT") trayEnabled = route.request().postDataJSON().enabled
      await route.fulfill({ json: { enabled: trayEnabled, status: trayEnabled ? "ready" : "off" } })
    })
    const banner = page.getByRole("link", { name: "v1.1.0 available" })
    await banner.waitFor()
    assert.equal(await banner.getAttribute("href"), releaseUrl)
    assert.equal(
      await page.evaluate(() => getComputedStyle(document.documentElement).colorScheme),
      "dark",
    )
    assert.equal(
      await page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor),
      "rgb(19, 24, 20)",
    )
    await page.getByRole("link", { name: "Settings", exact: true }).click()
    await page.getByRole("heading", { name: "Security and privacy" }).waitFor()
    await checkRequiredMarkers(page)
    const trayOption = page.getByRole("checkbox", { name: "Show Catchapage in the system tray" })
    assert.ok(!(await trayOption.isChecked()))
    await trayOption.check()
    await page.getByText(/Use the icon to reopen/).waitFor()
    await trayOption.uncheck()
    await page.getByText(/Show a menu bar/).waitFor()
    assert.equal(trayEnabled, false)
    for (const width of [1440, 390, 320]) {
      await page.setViewportSize({ width, height: 900 })
      const cards = await page.locator("main .card").evaluateAll((nodes) =>
        nodes.map((node) => {
          const { left, right, top, bottom } = node.getBoundingClientRect()
          return { left, right, top, bottom }
        }),
      )
      assert.ok(cards.length >= 4)
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
      for (const [index, card] of cards.entries()) {
        assert.equal(card.left, cards[0].left)
        assert.equal(card.right, cards[0].right)
        if (index > 0) assert.ok(card.top > cards[index - 1].bottom)
      }
    }
    const release = page.getByRole("link", { name: "View release" })
    await release.waitFor()
    assert.equal(await release.getAttribute("href"), releaseUrl)
    const download = page.waitForEvent("download")
    await page.getByRole("button", { name: "Download installer" }).click()
    assert.equal((await download).suggestedFilename(), installer)
    await page.getByRole("button", { name: "Exit Catchapage" }).waitFor()
    await page.getByRole("button", { name: "Check for updates" }).click()
    await page.getByText("You’re up to date.", { exact: false }).waitFor()
    assert.equal(await banner.count(), 0)
    assert.deepEqual(calls, [false, true])

    // Page.close asks Chromium to run beforeunload even in headless mode.
    const tab = await page.context().newCDPSession(page)
    const cancel = page.waitForEvent("dialog")
    await tab.send("Page.close")
    const prompt = await cancel
    assert.equal(prompt.type(), "beforeunload")
    await prompt.dismiss()
    assert.ok(await page.getByRole("heading", { name: "Settings", exact: true }).isVisible())

    const confirm = page.waitForEvent("dialog")
    const closed = page.waitForEvent("close")
    await tab.send("Page.close")
    await (await confirm).accept()
    await closed
  } finally {
    await browser.close()
    await server.stop()
    await rm(root, { recursive: true, force: true })
  }
}, 15000)
