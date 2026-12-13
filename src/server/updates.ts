import { createHash } from "node:crypto"
import { createWriteStream, existsSync, readFileSync } from "node:fs"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Transform } from "node:stream"
import { pipeline } from "node:stream/promises"
import { appImage } from "./runtime.js"
import type { UpdateInfo } from "../model.js"

const repository = "sametcn99/catchapage"
const latestUrl = `https://api.github.com/repos/${repository}/releases/latest`
const stableVersion = /^v?((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*))$/
const maxPackageBytes = 450 * 1024 * 1024
const downloadOrigins = new Set([
  "https://github.com",
  "https://release-assets.githubusercontent.com",
  "https://objects.githubusercontent.com",
])
type UpdatePackage = { name: string; url: string; size: number; sha256: string }
type Request = (url: string, options: RequestInit) => Promise<Response>
declare const CATCHAPAGE_EXECUTABLE_VERSION: string | undefined
export const installedVersion =
  typeof CATCHAPAGE_EXECUTABLE_VERSION === "string"
    ? CATCHAPAGE_EXECUTABLE_VERSION
    : (JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"))
        .version as string)

export function linuxPackage(release: string) {
  const ids = [...release.matchAll(/^(?:ID|ID_LIKE)=(.*)$/gm)].flatMap((match) =>
    match[1].toLowerCase().split(/["'\s]+/),
  )
  if (ids.some((id) => ["debian", "ubuntu", "linuxmint"].includes(id))) return "deb"
  if (ids.some((id) => ["arch", "archlinux", "manjaro"].includes(id))) return "pkg.tar.zst"
  if (
    ids.some((id) =>
      [
        "rhel",
        "fedora",
        "centos",
        "suse",
        "opensuse",
        "opensuse-leap",
        "opensuse-tumbleweed",
        "rocky",
        "almalinux",
        "amzn",
      ].includes(id),
    )
  )
    return "rpm"
  return "run"
}

function installedLinuxPackage() {
  if (appImage) return "AppImage"
  if (
    process.execPath.endsWith("/.local/opt/catchapage/Catchapage") ||
    existsSync("/run/ostree-booted")
  )
    return "run"
  for (const path of ["/etc/os-release", "/usr/lib/os-release"]) {
    try {
      return linuxPackage(readFileSync(path, "utf8"))
    } catch {
      /* Try the vendor fallback. */
    }
  }
  return "run"
}

export function updatePackageSuffix(
  platform: string,
  arch: string,
  format?: ReturnType<typeof linuxPackage> | "AppImage",
) {
  if (arch !== "x64" && arch !== "arm64") return undefined
  if (platform === "win32") return `windows-${arch}-setup.exe`
  if (platform === "darwin") return `macos-${arch}.pkg`
  if (platform === "linux") return `linux-${arch}.${format ?? installedLinuxPackage()}`
}

function selectPackage(assets: unknown, tag: string, suffix: string): UpdatePackage | undefined {
  if (!Array.isArray(assets)) return undefined
  const name = `catchapage-${tag}-${suffix}`
  const url = `https://github.com/${repository}/releases/download/${tag}/${name}`
  for (const asset of assets) {
    if (!asset || asset.name !== name || asset.state !== "uploaded") continue
    if (asset.browser_download_url !== url) continue
    const digest = typeof asset.digest === "string" && /^sha256:([a-f0-9]{64})$/.exec(asset.digest)
    const size: unknown = asset.size
    if (
      digest &&
      typeof size === "number" &&
      Number.isSafeInteger(size) &&
      size > 0 &&
      size <= maxPackageBytes
    )
      return { name, url, size, sha256: digest[1] }
  }
}

export async function downloadUpdatePackage(
  asset: UpdatePackage,
  request: Request = fetch,
  cancel?: AbortSignal,
) {
  const timeout = AbortSignal.timeout(180000)
  const signal = cancel ? AbortSignal.any([cancel, timeout]) : timeout
  const directory = await mkdtemp(join(tmpdir(), "catchapage-update-"))
  const path = join(directory, asset.name)
  const remove = () => rm(directory, { recursive: true, force: true })
  try {
    let url = new URL(asset.url)
    let remainingRedirects = 3
    let response: Response
    while (true) {
      if (!downloadOrigins.has(url.origin) || url.username || url.password)
        throw new Error("GitHub returned an unexpected download address.")
      response = await request(url.href, { redirect: "manual", signal })
      if (![301, 302, 303, 307, 308].includes(response.status)) break
      await response.body?.cancel()
      const redirect = response.headers.get("location")
      if (!redirect || remainingRedirects-- === 0) throw new Error("The download redirect failed.")
      url = new URL(redirect, url)
    }
    if (response.status !== 200 || !response.body) {
      await response.body?.cancel()
      throw new Error("GitHub could not serve the update package.")
    }
    const digest = createHash("sha256")
    let size = 0
    const verify = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        size += chunk.length
        if (size > asset.size)
          return callback(new Error("The update package exceeded its expected size."))
        digest.update(chunk)
        callback(null, chunk)
      },
    })
    await pipeline(response.body, verify, createWriteStream(path, { flags: "wx", mode: 0o600 }), {
      signal,
    })
    if (size !== asset.size || digest.digest("hex") !== asset.sha256)
      throw new Error("The update package failed SHA-256 verification.")
    return { path, name: asset.name, size, remove }
  } catch (error) {
    await remove()
    throw error
  }
}

export function createUpdateChecker(
  request: Request = fetch,
  currentVersion = installedVersion,
  clock = Date.now,
  suffix = updatePackageSuffix(process.platform, process.arch),
) {
  let cached: { value: UpdateInfo; expires: number } | undefined
  let inFlight: Promise<UpdateInfo> | undefined
  let updatePackage: UpdatePackage | undefined

  async function load(): Promise<UpdateInfo> {
    const base = { currentVersion, checkedAt: clock() }
    updatePackage = undefined
    try {
      const response = await request(latestUrl, {
        headers: { accept: "application/vnd.github+json", "user-agent": "Catchapage update check" },
        redirect: "error",
        signal: AbortSignal.timeout(5000),
      })
      if (response.status === 404) return { ...base, status: "unpublished" }
      if (
        response.status === 429 ||
        (response.status === 403 && response.headers.get("x-ratelimit-remaining") === "0")
      ) {
        return {
          ...base,
          status: "error",
          message: "GitHub’s rate limit was reached. Try again later.",
        }
      }
      if (!response.ok) throw new Error("GitHub request failed")
      const release = (await response.json()) as {
        tag_name?: unknown
        draft?: boolean
        prerelease?: boolean
        assets?: unknown
      }
      const tag = typeof release.tag_name === "string" ? release.tag_name : ""
      const version = stableVersion.exec(tag)?.[1]
      if (!version || release.draft || release.prerelease) throw new Error("Invalid stable release")
      const status = Bun.semver.order(version, currentVersion) > 0 ? "available" : "current"
      if (status === "available" && suffix)
        updatePackage = selectPackage(release.assets, tag, suffix)
      return {
        ...base,
        latestVersion: version,
        status,
        releaseUrl: `https://github.com/${repository}/releases/tag/${encodeURIComponent(tag)}`,
        ...(updatePackage ? { package: { name: updatePackage.name } } : {}),
      }
    } catch {
      return {
        ...base,
        status: "error",
        message: "Could not check GitHub Releases. Try again later.",
      }
    }
  }

  function check(force = false): Promise<UpdateInfo> {
    if (inFlight) return inFlight
    if (cached && !force && cached.expires > clock()) return Promise.resolve(cached.value)
    inFlight = load()
      .then((value) => {
        cached = { value, expires: clock() + (value.status === "error" ? 60000 : 3600000) }
        return value
      })
      .finally(() => {
        inFlight = undefined
      })
    return inFlight
  }
  return Object.assign(check, {
    async packageFor(name: string) {
      const update = await check()
      return update.status === "available" && updatePackage?.name === name
        ? updatePackage
        : undefined
    },
  })
}
