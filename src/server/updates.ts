import { readFileSync } from "node:fs"
import type { UpdateInfo } from "../model.js"

const repository = "sametcn99/catchapage"
const latestUrl = `https://api.github.com/repos/${repository}/releases/latest`
const stableVersion = /^v?((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*))$/
const manifest = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"))
const installedVersion = manifest.version as string

export function createUpdateChecker(
  request: (url: string, options: RequestInit) => Promise<Response> = fetch,
  currentVersion = installedVersion,
  clock = Date.now,
) {
  let cached: { value: UpdateInfo; expires: number } | undefined
  let inFlight: Promise<UpdateInfo> | undefined

  async function load(): Promise<UpdateInfo> {
    const base = { currentVersion, checkedAt: clock() }
    try {
      const response = await request(latestUrl, {
        headers: { accept: "application/vnd.github+json", "user-agent": "Catchapage update check" },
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
      }
      const tag = typeof release.tag_name === "string" ? release.tag_name : ""
      const version = stableVersion.exec(tag)?.[1]
      if (!version || release.draft || release.prerelease) throw new Error("Invalid stable release")
      return {
        ...base,
        latestVersion: version,
        status: Bun.semver.order(version, currentVersion) > 0 ? "available" : "current",
        releaseUrl: `https://github.com/${repository}/releases/tag/${encodeURIComponent(tag)}`,
      }
    } catch {
      return {
        ...base,
        status: "error",
        message: "Could not check GitHub Releases. Try again later.",
      }
    }
  }

  return function check(force = false): Promise<UpdateInfo> {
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
}
