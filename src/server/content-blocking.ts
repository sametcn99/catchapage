import { createHash, randomUUID } from "node:crypto"
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { unzipSync } from "fflate"
import type { BrowserContext, BrowserContextOptions, LaunchOptions } from "playwright"
import { browserRuntime } from "./runtime.js"

const version = "2026.1127.1828"
const downloadUrl = `https://github.com/uBlockOrigin/uBOL-home/releases/download/${version}/uBOLite_${version}.chromium.zip`
const sha256 = "bb9a7ef1babbd981259ef59bd12015462edc32161e6caf05b3c35b42a33108ff"
const packageSize = 9198103
const workerPath = "/js/background.js"
const genericCssScript = "js/scripting/css-generic.js"

type Ruleset = { id: string; enabled: boolean }
type RulesetDetails = { id: string; lang?: string; rules: { plain: number } }
type Manifest = {
  version: string
  manifest_version: number
  background: { service_worker: string }
  declarative_net_request: { rule_resources: Ruleset[] }
}
type ExtensionApis = {
  runtime: {
    sendMessage(message: object): Promise<unknown>
    getManifest(): Manifest
  }
  declarativeNetRequest: {
    MAX_NUMBER_OF_ENABLED_STATIC_RULESETS: number
    getEnabledRulesets(): Promise<string[]>
    getAvailableStaticRuleCount(): Promise<number>
  }
}
type Blocking = {
  extension: string
  version: string
  mode: string
  enabledRulesets: string[]
  skippedRulesets: string[]
}
export type CaptureContext = {
  context: BrowserContext
  contentBlocking?: Blocking
  cleanup?: () => Promise<void>
}

function verified(bytes: Uint8Array) {
  return bytes.length === packageSize && createHash("sha256").update(bytes).digest("hex") === sha256
}

async function downloadExtension(signal: AbortSignal) {
  const response = await fetch(downloadUrl, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(60000)]),
  })
  if (!response.ok) throw new Error(`The extension download returned HTTP ${response.status}.`)
  if (!response.body) throw new Error("The extension response was empty.")
  const reader = response.body.getReader()
  const bytes = new Uint8Array(packageSize)
  let position = 0
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      if (value.length + position > bytes.length)
        throw new Error("The extension package was too large.")
      bytes.set(value, position)
      position += value.length
    }
  } finally {
    await reader.cancel().catch(() => {})
  }
  if (position !== packageSize || !verified(bytes)) {
    throw new Error("The extension download did not match the official package checksum.")
  }
  return bytes
}

function fitChromiumSelectorLimit(bytes: Uint8Array) {
  const source = new TextDecoder().decode(bytes)
  const insert = `self.cssAPI.insert(\`\${styleSheetSelectors}{display:none!important;}\`);`
  if (!source.includes(insert))
    throw new Error("The extension's cosmetic filter script is unexpected.")
  // uBOL joins selectors with a comma and newline. Emit separate rules because
  // Chromium drops selectors after 8,192 simple selectors within one CSS rule.
  return source.replace(
    insert,
    "const declaration = '{display:none!important;}';\n" +
      "    self.cssAPI.insert(styleSheetSelectors.replaceAll(',\\n', declaration + '\\n') + declaration);",
  )
}

export async function prepareContentBlocking(
  dataDir: string,
  signal: AbortSignal,
  allowDownload = true,
) {
  const directory = join(dataDir, "extensions", `ublock-origin-lite-${version}`)
  const packageFile = join(directory, "source.zip")
  let bytes: Uint8Array | undefined = await readFile(packageFile).catch(() => undefined)
  if (!bytes || !verified(bytes)) {
    if (!allowDownload)
      throw new Error(
        "A verified extension package is required. Enable package download in Settings to install it.",
      )
    bytes = await downloadExtension(signal)
    await mkdir(directory, { recursive: true, mode: 0o700 })
    const temporary = join(directory, `.download-${randomUUID()}`)
    try {
      await writeFile(temporary, bytes, { mode: 0o600 })
      await rename(temporary, packageFile)
    } finally {
      await rm(temporary, { force: true })
    }
  }
  signal.throwIfAborted()
  return unzipSync(bytes)
}

export function selectRulesets(
  rulesets: Ruleset[],
  details: RulesetDetails[],
  locale: string,
  maxRulesets: number,
  ruleBudget: number,
) {
  const language = new Intl.Locale(locale).language
  const metadata = new Map(details.map((item) => [item.id, item]))
  const priority = ({ id, enabled }: Ruleset) => {
    if (enabled) return 0
    const languages = metadata.get(id)?.lang
    if (!languages) return 1
    return languages.split(/\s+/).includes(language) ? 2 : 3
  }
  const candidates = rulesets
    .filter(({ id }) => id !== "ubol-tests")
    .sort((a, b) => priority(a) - priority(b))
  const enabledRulesets: string[] = []
  const skippedRulesets: string[] = []
  for (const { id } of candidates) {
    const count = metadata.get(id)?.rules.plain ?? Number.POSITIVE_INFINITY
    if (enabledRulesets.length < maxRulesets && count <= ruleBudget) {
      enabledRulesets.push(id)
      ruleBudget -= count
    } else {
      skippedRulesets.push(id)
    }
  }
  return { enabledRulesets, skippedRulesets }
}

async function configureExtension(context: BrowserContext, locale: string) {
  const isExtensionWorker = (worker: { url(): string }) => {
    const url = new URL(worker.url())
    return url.protocol === "chrome-extension:" && url.pathname === workerPath
  }
  const worker =
    context.serviceWorkers().find(isExtensionWorker) ??
    (await context.waitForEvent("serviceworker", { predicate: isExtensionWorker, timeout: 10000 }))
  const page = await context.newPage()
  try {
    await page.goto(new URL("/dashboard.html", worker.url()).href, {
      waitUntil: "domcontentloaded",
      timeout: 10000,
    })
    const options = await page.evaluate(async () => {
      const { chrome } = globalThis as unknown as { chrome: ExtensionApis }
      const { runtime, declarativeNetRequest: dnr } = chrome
      const result = (await runtime.sendMessage({ what: "getOptionsPageData" })) as
        | { hasOmnipotence: boolean; rulesetDetails: RulesetDetails[] }
        | undefined
      if (!result?.hasOmnipotence)
        throw new Error("The extension lacks permission to filter pages.")
      const enabled = new Set(await dnr.getEnabledRulesets())
      // Chromium reports the remaining quota after subtracting already enabled lists.
      const currentRules = result.rulesetDetails
        .filter(({ id }) => enabled.has(id))
        .reduce((total, { rules }) => total + rules.plain, 0)
      return {
        rulesets: runtime.getManifest().declarative_net_request.rule_resources,
        details: result.rulesetDetails,
        max: dnr.MAX_NUMBER_OF_ENABLED_STATIC_RULESETS,
        budget: (await dnr.getAvailableStaticRuleCount()) + currentRules,
      }
    })
    const selected = selectRulesets(
      options.rulesets,
      options.details,
      locale,
      options.max,
      options.budget,
    )
    if (!selected.enabledRulesets.length)
      throw new Error("No compatible filter lists were available.")
    // Use the options page's own commands so uBOL also updates its cosmetic filters and scriptlets.
    await page.evaluate(async (enabledRulesets) => {
      const { chrome } = globalThis as unknown as { chrome: ExtensionApis }
      const mode = await chrome.runtime.sendMessage({ what: "setDefaultFilteringMode", level: 3 })
      if (mode !== 3) throw new Error("The extension could not enable Complete filtering mode.")
      await chrome.runtime.sendMessage({ what: "applyRulesets", enabledRulesets })
      const active = new Set(await chrome.declarativeNetRequest.getEnabledRulesets())
      if (active.size !== enabledRulesets.length || enabledRulesets.some((id) => !active.has(id))) {
        throw new Error("Chromium did not activate the selected filter lists.")
      }
    }, selected.enabledRulesets)
    return {
      extension: "uBlock Origin Lite",
      version,
      mode: "Complete",
      ...selected,
    }
  } finally {
    await page.close()
  }
}

export async function openFilteredContext(
  extension: Record<string, Uint8Array>,
  options: BrowserContextOptions &
    Pick<LaunchOptions, "args" | "chromiumSandbox" | "executablePath">,
  timeout: number,
  signal: AbortSignal,
): Promise<CaptureContext> {
  const deadline = Date.now() + timeout
  const directory = await mkdtemp(join(tmpdir(), "catchapage-ubol-"))
  const cleanup = () => rm(directory, { recursive: true, force: true, maxRetries: 3 })
  let context: BrowserContext | undefined
  const abort = () => void context?.close().catch(() => {})
  try {
    signal.throwIfAborted()
    const instance = join(directory, "extension")
    // Only the verified package supplies launch files. Chromium generates
    // its indexes independently in each temporary extension directory.
    for (const [name, bytes] of Object.entries(extension)) {
      const parts = name.replace(/\/$/, "").split("/")
      if (parts.some((part) => !part || part === "." || part === ".." || /[\\:]/.test(part))) {
        throw new Error("The extension package contains an invalid file path.")
      }
      if (name.endsWith("/") || parts.includes("_metadata")) continue
      const path = join(instance, ...parts)
      await mkdir(dirname(path), { recursive: true })
      await writeFile(path, name === genericCssScript ? fitChromiumSelectorLimit(bytes) : bytes)
    }
    signal.throwIfAborted()
    context = await browserRuntime().chromium.launchPersistentContext(join(directory, "profile"), {
      ...options,
      channel: "chromium",
      timeout: Math.max(1, deadline - Date.now()),
      args: [
        ...(options.args ?? []),
        `--disable-extensions-except=${instance}`,
        `--load-extension=${instance}`,
      ],
    })
    signal.addEventListener("abort", abort, { once: true })
    signal.throwIfAborted()
    const contentBlocking = await configureExtension(context, options.locale ?? "en-US")
    return { context, contentBlocking, cleanup }
  } catch (error) {
    await context?.close().catch(() => {})
    await cleanup()
    throw error
  } finally {
    signal.removeEventListener("abort", abort)
  }
}
