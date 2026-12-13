import { randomUUID } from "node:crypto"
import { mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from "node:fs/promises"
import { basename, dirname, join } from "node:path"
import { setTimeout as wait } from "node:timers/promises"
import type {
  BrowserContext,
  BrowserContextOptions,
  LaunchOptions,
  Page,
  Response,
} from "playwright"
import {
  type ArtifactKind,
  type Capture,
  type Device,
  type Profile,
  type UrlEntry,
  defaultStorage,
  deviceDescriptors,
  displayUrl,
} from "../model.js"
import { type ArchivedFont, makeOfflineArchive } from "./archive.js"
import {
  type CaptureContext,
  openFilteredContext,
  prepareContentBlocking,
} from "./content-blocking.js"
import { isolatedChromium } from "./isolation.js"
import { captureProxy } from "./network.js"
import { browserRuntime, isExecutable, systemChromium } from "./runtime.js"
import type { ArtifactFile, Snapshot, Store } from "./store.js"

type Result = Omit<Capture, "id" | "device" | "url" | "artifacts">
type Published = { result: Result; files: ArtifactFile[] }
type Log = (stage: string, message: string, capture?: string) => void
type OpenContext = (
  options: BrowserContextOptions,
  timeout: number,
  signal: AbortSignal,
) => Promise<CaptureContext>

export function contextOptions(device: Device, profile: Profile): BrowserContextOptions {
  const registry = browserRuntime().devices
  const input = profile.options[device]
  const descriptor = input.descriptor ? registry[input.descriptor] : undefined
  if (input.descriptor && (!descriptor || !Object.hasOwn(registry, input.descriptor))) {
    throw new Error(`Playwright device preset was not found: ${input.descriptor}`)
  }
  const { defaultBrowserType: _engine, ...base } = (descriptor ??
    registry[deviceDescriptors[device]]) as (typeof registry)[string] & BrowserContextOptions
  const viewport = {
    width: input.width ?? base.viewport.width,
    height: input.height ?? base.viewport.height,
  }
  const screen = {
    width: input.screenWidth ?? base.screen?.width ?? viewport.width,
    height: input.screenHeight ?? base.screen?.height ?? viewport.height,
  }
  return {
    ...base,
    viewport,
    screen,
    deviceScaleFactor: input.scale ?? base.deviceScaleFactor,
    colorScheme: input.colorScheme,
    locale: input.locale ?? "en-US",
    timezoneId: input.timezone,
    userAgent: input.userAgent || base.userAgent,
  }
}

export function redactMessage(message: string, urls: string[] = []): string {
  let clean = message.replace(/https?:\/\/[^\s"'<>]+/gi, (url) => {
    try {
      return displayUrl(url)
    } catch {
      return "[URL]"
    }
  })
  for (const raw of urls) {
    const url = new URL(raw)
    const values = [...url.searchParams.values(), url.hash.slice(1)]
    for (const value of values) {
      if (value.length < 3) continue
      clean = clean
        .replaceAll(value, "[redacted]")
        .replaceAll(encodeURIComponent(value), "[redacted]")
    }
  }
  return clean.slice(0, 4000)
}

const temporaryHttp = (code: number) => [408, 425, 429, 500, 502, 503, 504].includes(code)
const temporaryNetwork = (error: unknown) =>
  /TimeoutError|ERR_(CONNECTION_(RESET|CLOSED|TIMED_OUT|REFUSED)|TIMED_OUT|NETWORK_CHANGED|INTERNET_DISCONNECTED|SOCKS_CONNECTION_FAILED)/.test(
    String(error),
  )

function captureLaunchError(error: unknown): never {
  const message = String(error)
  if (isExecutable && /Executable doesn't exist|playwright install/i.test(message)) {
    throw new Error("Install Chromium from Catchapage Settings before starting a capture.", {
      cause: error,
    })
  }
  if (/unshare:.*(?:not permitted|permission denied)/i.test(message)) {
    throw new Error(
      "The operating system blocked Linux namespace isolation. Configure namespace access for the background worker before retrying.",
      { cause: error },
    )
  }
  if (/No usable sandbox|Chromium sandboxing failed/i.test(message)) {
    throw new Error(
      "Chromium could not start with its sandbox enabled. Check the browser and worker sandbox permissions before retrying.",
      { cause: error },
    )
  }
  throw error
}

async function navigate(
  page: Page,
  entry: UrlEntry,
  profile: Profile,
  signal: AbortSignal,
  log: Log,
): Promise<Response | null> {
  const attempts = profile.capture.retries + 1
  for (let attempt = 1; attempt <= attempts; attempt++) {
    signal.throwIfAborted()
    try {
      const response = await page.goto(entry.url, {
        waitUntil: "domcontentloaded",
        timeout: profile.capture.navigationMs,
      })
      if (!response || !temporaryHttp(response.status()) || attempt === attempts) return response
      log("navigation", `HTTP ${response.status()}, retrying (${attempt}/${attempts - 1}).`)
    } catch (error) {
      if (signal.aborted || !temporaryNetwork(error) || attempt === attempts) throw error
      log("navigation", `Temporary network error. Retrying (${attempt}/${attempts - 1}).`)
    }
    await wait(Math.min(1500, attempt * 250), undefined, { signal })
  }
  throw new Error("Navigation could not be completed.")
}

async function ready(page: Page, entry: UrlEntry, timeout: number) {
  if (!timeout) return
  if (entry.readySelector || entry.hideSelector) {
    await page.waitForFunction(
      ({ readySelector, hideSelector }) => {
        const visible = (selector: string) => {
          const element = document.querySelector(selector)
          if (!element || getComputedStyle(element).visibility !== "visible") return false
          const box = element.getBoundingClientRect()
          return box.width > 0 && box.height > 0
        }
        return (
          (!readySelector || visible(readySelector)) && (!hideSelector || !visible(hideSelector))
        )
      },
      { readySelector: entry.readySelector, hideSelector: entry.hideSelector },
      { timeout },
    )
    return
  }
  await page.waitForFunction(
    () => {
      const body = document.body
      if (!body || body.getAttribute("aria-busy") === "true") return false
      // biome-ignore lint/performance/useDomNodeTextContent: The readiness check intentionally reads visible text.
      const text = body.innerText.trim()
      if (text && !/^loading[.\s…]*$/i.test(text)) return true
      return [...body.querySelectorAll("img, video, iframe, canvas, svg")].some((element) => {
        const box = element.getBoundingClientRect()
        return (
          box.width > 0 &&
          box.height > 0 &&
          (!(element instanceof HTMLImageElement) || element.naturalWidth > 0)
        )
      })
    },
    undefined,
    { timeout },
  )
}

async function captureVariant(
  openContext: OpenContext,
  snapshot: Snapshot,
  entry: UrlEntry,
  device: Device,
  directory: string,
  relative: string,
  signal: AbortSignal,
  log: Log,
  verifyWorker: () => void,
  networkError: (url: string) => string | undefined,
  budget: { remaining: number },
  exit: { ip: string; at: string } | null,
): Promise<Published> {
  const start = Date.now()
  const deadline = AbortSignal.timeout(snapshot.profile.capture.totalMs)
  const bounded = AbortSignal.any([signal, deadline])
  const result: Result = {
    status: "failed",
    finalUrl: null,
    httpStatus: null,
    durationMs: null,
    stage: "context",
    error: null,
    profile: null,
  }
  let reserved = 0
  const take = (bytes: number) => {
    if (bytes > budget.remaining)
      throw new Error("The artifact size limit for this run was reached.")
    budget.remaining -= bytes
    reserved += bytes
  }
  let context: BrowserContext | undefined
  let cleanupContext: CaptureContext["cleanup"]
  let staging: string | undefined
  const files: ArtifactFile[] = []
  const abort = () => {
    void context?.close().catch(() => {})
  }
  bounded.addEventListener("abort", abort, { once: true })

  try {
    bounded.throwIfAborted()
    const policy =
      "policy" in snapshot.profile.network ? snapshot.profile.network.policy : undefined
    const options: BrowserContextOptions = {
      ...contextOptions(device, snapshot.profile),
      acceptDownloads: false,
      ...(policy ? { serviceWorkers: "block" } : {}),
    }
    result.profile = { engine: "chromium", ...options, ...(exit ? { verifiedExit: exit } : {}) }
    if (snapshot.profile.capture.contentBlocking) result.stage = "content-blocking"
    const opened = await openContext(
      options,
      Math.max(1, snapshot.profile.capture.totalMs - (Date.now() - start)),
      bounded,
    )
    context = opened.context
    cleanupContext = opened.cleanup
    bounded.throwIfAborted()
    if (opened.contentBlocking) {
      result.profile.contentBlocking = opened.contentBlocking
      const { enabledRulesets, skippedRulesets } = opened.contentBlocking
      log(
        "content-blocking",
        `uBlock Origin Lite Complete mode enabled ${enabledRulesets.length} filter lists. ${skippedRulesets.length} lists exceeded Chromium's limits.`,
      )
    }
    result.stage = "context"
    if (policy?.httpsOnly) {
      await context.route("**/*", (route) =>
        route.request().url().startsWith("http:")
          ? route.abort("blockedbyclient")
          : route.continue(),
      )
      await context.routeWebSocket("ws://**", (socket) => socket.close({ code: 1008 }))
    }
    const page = await context.newPage()
    const fonts = new Map<string, Promise<ArchivedFont[]>>()
    if (snapshot.profile.capture.archive) {
      page.on("response", (response) => {
        if (
          !response.ok() ||
          response.request().resourceType() !== "font" ||
          fonts.has(response.url())
        )
          return
        const pending = response
          .body()
          .then((bytes) => {
            const type = response.headers()["content-type"] ?? ""
            const locations = [response.url()]
            for (
              let previous = response.request().redirectedFrom();
              previous;
              previous = previous.redirectedFrom()
            ) {
              locations.push(previous.url())
            }
            return locations.map((location) => ({ location, type, bytes }))
          })
          .catch(() => [])
        fonts.set(response.url(), pending)
      })
    }
    if (snapshot.profile.capture.pageLogs) {
      page.on("console", (message) => log("page-console", `${message.type()}: ${message.text()}`))
      page.on("pageerror", (error) => log("page-error", error.message))
    }
    result.stage = "navigation"
    log(result.stage, `Navigating to: ${displayUrl(entry.url)}`)
    const response = await navigate(page, entry, snapshot.profile, bounded, log)
    result.finalUrl = displayUrl(page.url())
    result.httpStatus = response?.status() ?? null
    if (!response || response.status() >= 400)
      throw new Error(response ? `HTTP ${response.status()}` : "No HTTP response was received.")

    result.stage = "readiness"
    try {
      await ready(page, entry, snapshot.profile.capture.readyMs)
    } catch (error) {
      if (error instanceof Error && error.name === "TimeoutError") {
        throw new Error(`The page was not ready within ${snapshot.profile.capture.readyMs} ms.`, {
          cause: error,
        })
      }
      throw error
    }
    await wait(snapshot.profile.capture.settleMs, undefined, { signal: bounded })
    result.finalUrl = displayUrl(page.url())
    result.stage = "files"
    const parent = join(directory, dirname(relative))
    await mkdir(parent, { recursive: true })
    staging = await mkdtemp(join(parent, ".capture-"))
    const temp = staging
    const target = (name: string) => join(temp, name)
    const add = async (kind: ArtifactKind, name: string, resources?: string[]) => {
      files.push({
        id: randomUUID(),
        kind,
        name,
        bytes: (await stat(target(name))).size,
        relative: `${relative}/${name}`,
        ...(resources ? { resources } : {}),
      })
    }
    const pixels = await page.evaluate(() => {
      const root = document.documentElement
      return (
        Math.max(root.scrollWidth, innerWidth) *
        Math.max(root.scrollHeight, innerHeight) *
        devicePixelRatio ** 2
      )
    })
    if (pixels > 100_000_000)
      throw new Error("The page exceeds the full-page screenshot pixel limit.")
    const png = await page.screenshot({
      fullPage: true,
      animations: "disabled",
      caret: "hide",
    })
    const html = await page.content()
    take(png.length + Buffer.byteLength(html))
    await writeFile(target("page.png"), png)
    await writeFile(target("page.html"), html)
    await add("png", "page.png")
    await add("html", "page.html")

    if (snapshot.profile.capture.archive) {
      result.stage = "archive"
      try {
        await page.evaluate(() => document.fonts.ready.then(() => undefined))
        const cdp = await context.newCDPSession(page)
        const { data } = await cdp.send("Page.captureSnapshot", { format: "mhtml" })
        await cdp.detach()
        const loadedFonts = await Promise.all(fonts.values())
        if (loadedFonts.some((font) => !font.length))
          throw new Error("The loaded fonts could not be read for the archive.")
        const packaged = makeOfflineArchive(data, loadedFonts.flat())
        const resources = [
          ...new Set(
            [...packaged.matchAll(/^Content-Location:[ \t]*([^\r\n]+)/gim)].map((match) =>
              redactMessage(match[1], [entry.url]),
            ),
          ),
        ].slice(0, 1000)
        const bytes = Buffer.byteLength(packaged)
        if (bytes > budget.remaining)
          throw new Error("The archive exceeds the remaining artifact size limit.")
        await writeFile(target("page.mhtml"), packaged)
        await add("mhtml", "page.mhtml", resources)
        take(bytes)
      } catch (error) {
        bounded.throwIfAborted()
        result.error = redactMessage(String(error), [entry.url])
        await rm(target("page.mhtml"), { force: true })
      }
    }

    bounded.throwIfAborted()
    result.status = result.error ? "partial" : "success"
    result.stage = result.error ? "archive" : null
    result.durationMs = Date.now() - start
    await writeFile(target("capture.json"), JSON.stringify({ result, files } satisfies Published))
    bounded.throwIfAborted()
    verifyWorker()
    await rename(temp, join(directory, relative))
    staging = undefined
    return { result, files }
  } catch (error) {
    budget.remaining += reserved
    result.status = signal.aborted ? "cancelled" : "failed"
    const detail = result.stage === "navigation" ? networkError(entry.url) : undefined
    result.error = redactMessage(
      deadline.aborted ? "The capture exceeded its total time budget." : (detail ?? String(error)),
      [entry.url],
    )
    result.durationMs = Date.now() - start
    return { result, files: [] }
  } finally {
    bounded.removeEventListener("abort", abort)
    if (context) await context.close().catch((error) => log("cleanup", String(error)))
    await cleanupContext?.().catch((error) => log("cleanup", String(error)))
    if (staging)
      await rm(staging, { recursive: true, force: true }).catch((error) =>
        log("cleanup", String(error)),
      )
  }
}

export async function executeCapture(
  store: Store,
  runId: string,
  log: Log,
  signal: AbortSignal,
  reservedBytes = 0,
) {
  const run = store.runRow(runId)
  const snapshot = JSON.parse(run.snapshot) as Snapshot
  const directory = run.directory
  if (!directory || !run.owner)
    throw new Error("The capture directory or worker has not been assigned.")
  const token = run.owner
  signal.throwIfAborted()
  const remaining = store.remainingArtifactBytes() - reservedBytes
  if (remaining <= 0) throw new Error("The workspace artifact quota was reached.")
  const network = snapshot.profile.network
  const policy = "policy" in network ? network.policy : undefined
  const saved = "policy" in network ? network.saved : network
  const direct =
    policy?.access === "proxy"
      ? { dnsMode: "system" as const, dns: [], hosts: [] }
      : "socksProxy" in saved
        ? saved.direct
        : saved
  const isolation =
    policy && (policy.access === "proxy" || policy.isolate) ? await isolatedChromium() : undefined
  let proxy: Awaited<ReturnType<typeof captureProxy>> = null
  try {
    if (policy || !("socksProxy" in saved))
      proxy = await captureProxy(direct, policy, isolation?.socket)
    const launchOptions: Pick<
      LaunchOptions,
      "proxy" | "args" | "chromiumSandbox" | "executablePath"
    > = {
      chromiumSandbox: true,
      executablePath: isolation?.launcher ?? systemChromium(),
    }
    const proxyServer = policy ? proxy?.url : "socksProxy" in saved ? saved.socksProxy : proxy?.url
    if (proxyServer) launchOptions.proxy = { server: proxyServer, bypass: "<-loopback>" }
    if (proxyServer) {
      const { hostname } = new URL(proxyServer)
      launchOptions.args = [
        `--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE ${hostname}`,
        "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
        "--disable-quic",
      ]
      log("network", "Routing page traffic through the capture proxy.")
    }
    const exit = (await proxy?.check()) ?? null
    const budget = {
      remaining: Math.min(
        remaining,
        (snapshot.profile.storage ?? defaultStorage).captureMiB * 1024 ** 2,
      ),
    }
    const blocking = snapshot.profile.capture.contentBlocking
    const browser = blocking
      ? undefined
      : await browserRuntime().chromium.launch(launchOptions).catch(captureLaunchError)
    try {
      let openContext: OpenContext
      if (browser) {
        openContext = async (options) => ({ context: await browser.newContext(options) })
      } else {
        const prepared = await prepareContentBlocking(
          store.dataDir,
          signal,
          policy?.access !== "proxy" && store.settings().allowExtensionDownload,
        ).then(
          (directory) => ({ directory }) as const,
          (error: unknown) => ({ error }) as const,
        )
        signal.throwIfAborted()
        openContext = async (options, timeout, bounded) => {
          if ("error" in prepared) {
            throw new Error(`Could not prepare uBlock Origin Lite. ${String(prepared.error)}`)
          }
          return openFilteredContext(
            prepared.directory,
            { ...options, ...launchOptions },
            timeout,
            bounded,
          ).catch(captureLaunchError)
        }
      }
      const captures = store.captures(runId)
      let index = 0
      const lanes = Array.from(
        { length: Math.min(captures.length, snapshot.profile.capture.concurrency) },
        async () => {
          while (index < captures.length && !signal.aborted) {
            const variant = captures[index++]
            const entry = snapshot.list.entries[variant.entryIndex]
            store.startCapture(variant.id, token)
            const { result, files } = await captureVariant(
              openContext,
              snapshot,
              entry,
              variant.device,
              directory,
              variant.relative,
              signal,
              (stage, message) => log(stage, redactMessage(message, [entry.url]), variant.id),
              () => store.assertLease(token),
              (url) => proxy?.failure(url),
              budget,
              exit,
            )
            store.finishCapture(runId, variant.id, result, files, token)
            log(result.stage ?? "complete", result.error ?? "Capture complete.", variant.id)
          }
        },
      )
      const outcomes = await Promise.allSettled(lanes)
      const failed = outcomes.find((outcome) => outcome.status === "rejected")
      if (failed?.status === "rejected") throw failed.reason
    } finally {
      await browser?.close()
    }
  } finally {
    try {
      await proxy?.close()
    } finally {
      await isolation?.close()
    }
  }
}

const publishedNames = { png: "page.png", html: "page.html", mhtml: "page.mhtml" } as const

export async function recoverPublished(store: Store, id: string, directory: string, token: string) {
  for (const capture of store.captures(id)) {
    if (capture.status !== "running") continue
    let published: Published
    try {
      published = JSON.parse(
        await readFile(join(directory, capture.relative, "capture.json"), "utf8"),
      ) as Published
      if (
        !["success", "partial"].includes(published?.result?.status) ||
        !Array.isArray(published.files) ||
        !published.files.some((file) => file?.kind === "png") ||
        !published.files.some((file) => file?.kind === "html")
      )
        throw new Error("The published capture metadata is incomplete.")
      for (const file of published.files) {
        const name = publishedNames[file.kind as keyof typeof publishedNames]
        if (!name || file.name !== name || file.relative !== `${capture.relative}/${name}`) {
          throw new Error("The published capture contains an unexpected artifact.")
        }
        const artifact = await stat(join(directory, file.relative))
        if (!artifact.isFile() || artifact.size !== file.bytes) {
          throw new Error(`The published artifact is incomplete: ${name}`)
        }
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException | null)?.code !== "ENOENT") {
        console.warn(`Could not recover capture ${capture.id}: ${String(error)}`)
      }
      continue
    }
    store.finishCapture(id, capture.id, published.result, published.files, token)
  }
}

export const runArtifact = async (
  directory: string,
  path: string,
  kind: ArtifactKind,
  id: string,
): Promise<ArtifactFile> => ({
  relative: path,
  name: basename(path),
  kind,
  bytes: (await stat(join(directory, path))).size,
  id,
})
