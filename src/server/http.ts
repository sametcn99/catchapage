import { spawn } from "node:child_process"
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto"
import { once } from "node:events"
import { createReadStream } from "node:fs"
import { mkdir, realpath, stat } from "node:fs/promises"
import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import type { AddressInfo } from "node:net"
import { extname, isAbsolute, join, relative, resolve, sep } from "node:path"
import type { Readable } from "node:stream"
import { pipeline } from "node:stream/promises"
import { ZipFile } from "yazl"
import { z } from "zod"
import {
  devices,
  captureSelection,
  withListIds,
  listSchema,
  privacySettingsSchema,
  profileSchema,
  scheduleSchema,
  statuses,
} from "../model.js"
import { manageTray, openBrowser } from "./tray.js"
import { prepareContentBlocking } from "./content-blocking.js"
import { trustedTargets, validateNetwork } from "./network.js"
import { pidIsDead, registrationError, WorkerService } from "./platform.js"
import { applicationCommand, browserRuntime, type ExecutableAssets } from "./runtime.js"
import { localInstant } from "./schedule.js"
import { HttpError, LEASE_MS, Store } from "./store.js"
import { createUpdateChecker, downloadUpdatePackage } from "./updates.js"

const profilePayload = profileSchema.superRefine((profile, context) => {
  const playwrightDevices = browserRuntime().devices
  for (const device of devices) {
    const name = profile.options[device].descriptor
    if (name && !Object.hasOwn(playwrightDevices, name)) {
      context.addIssue({
        code: "custom",
        path: ["options", device, "descriptor"],
        message: "Playwright device preset was not found.",
      })
    }
  }
  try {
    const network = "policy" in profile.network ? profile.network.saved : profile.network
    validateNetwork("socksProxy" in network ? network.direct : network)
    if ("policy" in profile.network && profile.network.policy.access === "trusted")
      trustedTargets(profile.network.policy.targets)
  } catch (error) {
    context.addIssue({
      code: "custom",
      path: ["network"],
      message: error instanceof Error ? error.message : String(error),
    })
  }
})

const id = z.string().uuid()
const date = z.coerce.number().int().min(0).max(8640000000000000).optional()
const filters = z.object({
  q: z.string().trim().max(500).optional(),
  from: date,
  to: date,
  device: z.enum(devices).optional(),
  status: z.enum(statuses).optional(),
  source: z.enum(["manual", "scheduled"]).optional(),
  sort: z.enum(["createdAt", "durationMs", "status", "firstUrl"]).default("createdAt"),
  direction: z.enum(["asc", "desc"]).default("desc"),
  page: z.coerce.number().int().min(1).max(1000000).default(1),
  size: z.coerce.number().int().min(1).max(100).default(20),
})

const safeEqual = (a: string, b: string) => {
  const left = Buffer.from(a)
  const right = Buffer.from(b)
  return left.length === right.length && timingSafeEqual(left, right)
}

function json(response: ServerResponse, value: unknown, status = 200) {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8" })
  response.end(JSON.stringify(value))
}

async function body(request: IncomingMessage): Promise<unknown> {
  if (request.headers["content-type"]?.split(";")[0] !== "application/json") {
    throw new HttpError(415, "A JSON request body is required.")
  }
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request) {
    size += chunk.length
    if (size > 4 * 1024 * 1024) throw new HttpError(413, "The request is too large.")
    chunks.push(chunk)
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"))
  } catch {
    throw new HttpError(400, "The JSON request could not be read.")
  }
}

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value)
  if (result.success) return result.data
  const message = result.error.issues
    .map((issue) => {
      const location =
        issue.path[0] === "entries" && typeof issue.path[1] === "number"
          ? `Line ${issue.path[1] + 1}`
          : issue.path.join(".")
      return location ? `${location} · ${issue.message}` : issue.message
    })
    .join("\n")
  throw new HttpError(400, message)
}

function parseSchedule(value: unknown) {
  const schedule = parse(scheduleSchema, withListIds(value))
  const rule = schedule.rule
  if ((rule.type === "once" || rule.type === "interval") && rule.local) {
    const instant = localInstant(rule.local, schedule.timezone)
    if (instant === null) {
      throw new HttpError(
        400,
        "rule.local · The selected local time does not exist in this time zone.",
      )
    }
    if (rule.type === "once" && schedule.enabled && instant <= Date.now()) {
      throw new HttpError(400, "rule.local · Choose a valid time in the future.")
    }
  }
  return schedule
}

function within(directory: string, target: string) {
  const path = relative(directory, target)
  return path && path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path)
}

async function artifactPath(directory: string | null, file: string) {
  if (!directory) throw new HttpError(404, "Artifact not found.")
  try {
    const base = await realpath(directory)
    const path = await realpath(join(base, file))
    if (!within(base, path) || !(await stat(path)).isFile())
      throw new Error("Invalid artifact path")
    return path
  } catch {
    throw new HttpError(404, "Artifact not found on disk.")
  }
}

const staticTypes: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".ttf": "font/ttf",
  ".woff2": "font/woff2",
  ".png": "image/png",
  ".ico": "image/x-icon",
}
const asciiAttachment = (name: string) =>
  `attachment; filename="${name.replace(/[^0-9a-z._-]/gi, "_")}"`

export type WebOptions = {
  dataDir: string
  webDir: string
  entry: string | null
  executable?: ExecutableAssets
  updateRequest?: (url: string, options: RequestInit) => Promise<Response>
  port: number
  instance?: string
}

function isLocalAlias(request: IncomingMessage, origin: string) {
  return (
    request.method === "GET" &&
    request.headers.host === new URL(origin).host.replace("127.0.0.1", "localhost") &&
    request.url?.startsWith("/") &&
    !request.url.startsWith("/api/")
  )
}

export async function serve(options: WebOptions) {
  if (options.executable) {
    if (!options.executable.web.has("index.html"))
      throw new Error("The executable is missing its interface.")
  } else {
    await stat(join(options.webDir, "index.html")).catch(() => {
      throw new Error("The interface has not been built. Run bun run setup.")
    })
  }
  const store = new Store(options.dataDir)
  const service = new WorkerService(options.dataDir, options.entry)
  const checkUpdates = createUpdateChecker(options.updateRequest)
  let launchSecret = randomBytes(32).toString("hex")
  const launchExpires = Date.now() + 5 * 60000
  let traySecret = ""
  let trayExpires = 0
  let session = randomBytes(32).toString("hex")
  let sessionExpires = 0
  const challenges = new Map<string, number>()
  const downloads = new Map<string, { pathname: string; search: string; expires: number }>()
  let updateDownload:
    | {
        file: Awaited<ReturnType<typeof downloadUpdatePackage>>
        ticket: string
        expiresAt: number
        expiry: ReturnType<typeof setTimeout>
      }
    | undefined
  let transferringUpdate = false
  let quittingForUpdate = false
  let origin = ""
  let installing: Promise<void> | undefined

  function install(repair = false) {
    installing ??= service.install(repair).finally(() => {
      installing = undefined
    })
    return installing
  }

  function wakeWorker() {
    const lease = store.lease()
    if (lease?.persistent && Date.now() - lease.heartbeat < LEASE_MS && !pidIsDead(lease.pid))
      return
    const [command, ...args] = applicationCommand(
      options.entry,
      "--drain",
      "--data-dir",
      options.dataDir,
    )
    const subprocess = spawn(command, args, {
      detached: true,
      windowsHide: true,
      stdio: "ignore",
    })
    subprocess.on("error", (error) => console.error(error.message))
    subprocess.unref()
  }

  const server = createServer(async (request, response) => {
    response.setHeader("X-Content-Type-Options", "nosniff")
    response.setHeader("Referrer-Policy", "no-referrer")
    response.setHeader("Cross-Origin-Resource-Policy", "same-origin")
    response.setHeader("Cache-Control", "no-store")
    response.setHeader(
      "Content-Security-Policy",
      "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; font-src 'self' data:; frame-ancestors 'none'; object-src 'none'; base-uri 'none'",
    )
    try {
      if (origin && isLocalAlias(request, origin)) {
        response.writeHead(307, { Location: origin + (request.url ?? "/") })
        response.end()
        return
      }
      if (!origin || request.headers.host !== new URL(origin).host)
        throw new HttpError(403, "Invalid local server address.")
      const url = new URL(request.url ?? "/", origin)
      if (url.origin !== origin) throw new HttpError(403, "Invalid request URL.")
      const parts = url.pathname.split("/").filter(Boolean)
      const method = request.method ?? "GET"
      if (parts[0] !== "api") {
        if (method !== "GET") throw new HttpError(405, "Method not supported.")
        const name =
          parts[0] === "assets" ? decodeURIComponent(url.pathname.slice(1)) : "index.html"
        if (options.executable) {
          const file = options.executable.web.get(name)
          if (!file) throw new HttpError(404, "File not found.")
          response.setHeader(
            "Content-Type",
            staticTypes[extname(name)] ?? "application/octet-stream",
          )
          response.end(Buffer.from(await file.arrayBuffer()))
          return
        }
        const target = resolve(options.webDir, name)
        if (!within(options.webDir, target)) throw new HttpError(404, "File not found.")
        await stat(target).catch(() => {
          throw new HttpError(404, "File not found.")
        })
        response.setHeader(
          "Content-Type",
          staticTypes[extname(target)] ?? "application/octet-stream",
        )
        await pipeline(createReadStream(target), response)
        return
      }

      if (method !== "GET" && request.headers.origin !== origin)
        throw new HttpError(403, "Request origin was rejected.")
      const [, resource, key, action, fileKey] = parts
      if (url.pathname === "/api/instance" && method === "GET" && options.instance) {
        json(response, { instance: options.instance })
        return
      }
      if (resource === "session" && method === "POST" && key === "challenge") {
        const now = Date.now()
        if (now >= sessionExpires)
          throw new HttpError(401, "Open Catchapage from the launcher to connect.")
        for (const [key, expires] of challenges) if (expires <= now) challenges.delete(key)
        if (challenges.size >= 64) throw new HttpError(429, "Too many pending sign-ins.")
        const challenge = randomBytes(32).toString("hex")
        challenges.set(challenge, now + 30000)
        json(response, { challenge })
        return
      }
      if (resource === "session" && method === "POST" && key === "resume") {
        const { challenge, proof } = parse(
          z.object({ challenge: z.string().length(64), proof: z.string().length(64) }),
          await body(request),
        )
        const expires = challenges.get(challenge) ?? 0
        challenges.delete(challenge)
        const expected = createHmac("sha256", session).update(challenge).digest("hex")
        if (Date.now() >= Math.min(expires, sessionExpires) || !safeEqual(proof, expected))
          throw new HttpError(401, "Open Catchapage from the launcher to connect.")
        json(response, { token: session })
        return
      }
      if (resource === "session" && !key && method === "POST") {
        const { token } = parse(z.object({ token: z.string() }), await body(request))
        const now = Date.now()
        if (traySecret && now < trayExpires && safeEqual(token, traySecret)) traySecret = ""
        else if (launchSecret && now < launchExpires && safeEqual(token, launchSecret))
          launchSecret = ""
        else if (!options.instance || !store.consumeLaunch(options.instance, token))
          throw new HttpError(401, "The launch link has expired or has already been used.")
        if (now >= sessionExpires) {
          session = randomBytes(32).toString("hex")
          sessionExpires = now + store.settings().sessionMinutes * 60000
        }
        json(response, { token: session })
        return
      }
      const ticketId = method === "GET" ? url.searchParams.get("ticket") : null
      if (
        url.pathname === "/api/updates/package" &&
        Date.now() < sessionExpires &&
        updateDownload &&
        Date.now() < updateDownload.expiresAt &&
        ticketId === updateDownload.ticket
      ) {
        const { file, expiry } = updateDownload
        clearTimeout(expiry)
        updateDownload = undefined
        transferringUpdate = true
        try {
          response.setHeader("Content-Type", "application/octet-stream")
          response.setHeader("Content-Disposition", asciiAttachment(file.name))
          response.setHeader("Content-Length", file.size)
          await pipeline(createReadStream(file.path), response)
        } finally {
          transferringUpdate = false
          await file.remove()
        }
        return
      }
      const ticket = ticketId ? downloads.get(ticketId) : undefined
      if (ticketId && ticket && ticket.expires > Date.now() && url.pathname === ticket.pathname) {
        downloads.delete(ticketId)
        url.search = ticket.search
      } else if (
        Date.now() >= sessionExpires ||
        !safeEqual(request.headers.authorization ?? "", `Bearer ${session}`)
      ) {
        throw new HttpError(401, "Open Catchapage from the launcher or tray to reconnect.")
      }
      if (quittingForUpdate && method !== "GET")
        throw new HttpError(409, "Catchapage is exiting for an update.")

      if (resource === "download-ticket" && method === "POST") {
        const { path } = parse(z.object({ path: z.string().max(250) }), await body(request))
        const file = new URL(path, origin)
        if (
          file.origin !== origin ||
          file.hash ||
          !/^\/api\/runs\/[a-f0-9-]{36}\/(?:bundle|files\/[a-f0-9-]{36}(?:-log|-manifest)?)$/.test(
            file.pathname,
          )
        )
          throw new HttpError(400, "Invalid download path.")
        for (const [token, pending] of downloads) {
          if (pending.expires <= Date.now()) downloads.delete(token)
        }
        if (downloads.size >= 100) throw new HttpError(429, "Too many pending downloads.")
        const token = randomBytes(32).toString("hex")
        downloads.set(token, {
          pathname: file.pathname,
          search: "?download",
          expires: Math.min(Date.now() + 60000, sessionExpires),
        })
        json(response, { url: `${file.pathname}?ticket=${token}` })
        return
      }

      if (resource === "catalog" && !key && method === "GET") {
        json(response, {
          profiles: store.entities("profiles"),
          lists: store.entities("lists"),
          settings: store.settings(),
          platform: process.platform,
          descriptors: Object.keys(browserRuntime().devices).sort(),
          ...(options.executable ? { browserReady: await options.executable.browserReady() } : {}),
        })
        return
      }
      if ((resource === "profiles" || resource === "lists") && !action) {
        if ((!key && method === "POST") || (key && method === "PUT")) {
          const payload = await body(request)
          const entity =
            resource === "profiles"
              ? store.save(resource, parse(profilePayload, payload), key && parse(id, key))
              : store.save(resource, parse(listSchema, payload), key && parse(id, key))
          json(response, entity, key ? 200 : 201)
          return
        }
        if (key && method === "DELETE") {
          store.delete(resource, parse(id, key))
          json(response, { ok: true })
          return
        }
      }
      if (resource === "settings" && !key && method === "PUT") {
        const { outputRoot } = parse(
          z.object({ outputRoot: z.string().trim().min(1).max(2048) }),
          await body(request),
        )
        const path = resolve(outputRoot)
        try {
          await mkdir(path, { recursive: true })
        } catch (error) {
          throw new HttpError(
            400,
            `Could not create the output directory: ${registrationError(error)}`,
          )
        }
        json(response, store.setOutputRoot(path))
        return
      }
      if (
        resource === "settings" &&
        key === "tray" &&
        !action &&
        (method === "GET" || method === "PUT")
      ) {
        if (method === "PUT") {
          const { enabled } = parse(z.object({ enabled: z.boolean() }), await body(request))
          if (Boolean(store.trayState().enabled) !== enabled) store.setTray(enabled)
          tray.sync()
        }
        const { enabled, status } = store.trayState()
        json(response, { enabled: Boolean(enabled), status })
        return
      }
      if (resource === "settings" && key === "privacy" && method === "PUT") {
        const privacy = parse(privacySettingsSchema, await body(request))
        const previous = store.settings()
        const settings = store.setPrivacySettings(privacy)
        if (privacy.sessionMinutes !== previous.sessionMinutes)
          sessionExpires = Date.now() + privacy.sessionMinutes * 60000
        json(response, settings)
        return
      }
      if (resource === "settings" && key === "extension" && method === "POST") {
        await prepareContentBlocking(options.dataDir, AbortSignal.timeout(60000))
        json(response, { ready: true })
        return
      }
      if (resource === "settings" && key === "browser" && method === "POST" && options.executable) {
        await options.executable.installBrowser(false).catch((error: unknown) => {
          throw new HttpError(
            502,
            error instanceof Error ? error.message : "Chromium installation failed.",
          )
        })
        json(response, { ready: true })
        return
      }
      if (resource === "background") {
        if (!key && method === "GET") {
          json(response, await service.status(store))
          return
        }
        if (key === "repair" && method === "POST") {
          await install(true).catch((error) => {
            throw new HttpError(409, `${registrationError(error)}\n${service.repair}`)
          })
          json(response, await service.status(store))
          return
        }
      }
      if (resource === "schedules") {
        if (!key && method === "GET") {
          json(response, store.schedules())
          return
        }
        if ((!key && method === "POST") || (key && !action && method === "PUT")) {
          const payload = parseSchedule(await body(request))
          const draft = store.saveSchedule({ ...payload, enabled: false }, key && parse(id, key))
          let saving = draft
          let warning: string | undefined
          if (payload.enabled) {
            try {
              await install()
              saving = store.activateSchedule(draft.id)
            } catch (error) {
              warning = `The schedule was saved as a draft. ${registrationError(error)}\n${service.repair}`
            }
          }
          json(response, { schedule: saving, warning }, key ? 200 : 201)
          return
        }
        if (key && action === "run" && method === "POST") {
          const runId = store.enqueue("", "", parse(id, key))
          wakeWorker()
          json(response, { id: runId }, 202)
          return
        }
        if (key && !action && method === "DELETE") {
          store.deleteSchedule(parse(id, key))
          json(response, { ok: true })
          return
        }
      }
      if (resource === "updates" && !key && method === "GET") {
        const manual = url.searchParams.get("refresh") === "1"
        json(
          response,
          manual || store.settings().automaticUpdates ? await checkUpdates(manual) : null,
        )
        return
      }
      if (resource === "updates" && key === "package" && !action && method === "POST") {
        const { name } = parse(z.object({ name: z.string().max(160) }), await body(request))
        if (transferringUpdate || updateDownload)
          throw new HttpError(409, "An update download is already pending.")
        transferringUpdate = true
        const cancel = new AbortController()
        const abort = () => cancel.abort()
        response.once("close", abort)
        try {
          const asset = await checkUpdates.packageFor(name)
          if (!asset)
            throw new HttpError(409, "Check for updates again to get the current package.")
          const file = await downloadUpdatePackage(
            asset,
            options.updateRequest,
            cancel.signal,
          ).catch((error) => {
            throw new HttpError(502, error instanceof Error ? error.message : "Download failed.")
          })
          if (response.destroyed || Date.now() >= sessionExpires) {
            await file.remove()
            throw new HttpError(401, "Open Catchapage from the launcher or tray to reconnect.")
          }
          const ticket = randomBytes(32).toString("hex")
          const expiresAt = Math.min(Date.now() + 60000, sessionExpires)
          const expiry = setTimeout(() => {
            updateDownload = undefined
            void file.remove().catch(console.error)
          }, expiresAt - Date.now())
          expiry.unref()
          updateDownload = { file, ticket, expiresAt, expiry }
          json(response, { url: `/api/updates/package?ticket=${ticket}` })
        } finally {
          response.off("close", abort)
          transferringUpdate = false
        }
        return
      }
      if (resource === "updates" && key === "quit" && !action && method === "POST") {
        if (transferringUpdate || updateDownload)
          throw new HttpError(409, "Wait for the update package to finish downloading.")
        if (store.hasWork())
          throw new HttpError(409, "Wait for active and queued captures to finish before exiting.")
        quittingForUpdate = true
        try {
          if (process.platform === "win32" && options.executable)
            await service.pauseForWindowsUpdate(store)
        } catch (error) {
          quittingForUpdate = false
          throw new HttpError(409, registrationError(error))
        }
        json(response, { ok: true })
        server.close()
        server.closeIdleConnections()
        return
      }
      if (resource === "overview" && !key && method === "GET") {
        json(response, store.overview())
        return
      }
      if (resource === "runs") {
        if (!key && method === "POST") {
          const { profileId, listIds } = parse(captureSelection, withListIds(await body(request)))
          const runId = store.enqueue(profileId, listIds)
          wakeWorker()
          json(response, { id: runId }, 202)
          return
        }
        if (!key && method === "GET") {
          const { direction, ...filter } = parse(filters, Object.fromEntries(url.searchParams))
          json(response, store.runs({ ...filter, ascending: direction === "asc" }))
          return
        }
        if (key && !action && method === "GET") {
          json(response, store.runDetail(parse(id, key), true))
          return
        }
        if (key && !action && method === "DELETE") {
          store.requestRunDeletion(parse(id, key))
          wakeWorker()
          json(response, { ok: true })
          return
        }
        if (key && action === "cancel" && method === "POST") {
          store.cancelRun(parse(id, key))
          json(response, { ok: true })
          return
        }
        if (key && action === "files" && fileKey && method === "GET") {
          const run = store.runRow(parse(id, key))
          const file = store.artifact(run.id, fileKey)
          const path = await artifactPath(run.directory, file.relative)
          response.setHeader(
            "Content-Type",
            file.kind === "png" ? "image/png" : "text/plain; charset=utf-8",
          )
          if (file.kind === "mhtml" || url.searchParams.has("download"))
            response.setHeader("Content-Disposition", asciiAttachment(file.name))
          await pipeline(createReadStream(path), response)
          return
        }
        if (key && action === "bundle" && method === "GET") {
          const run = store.runRow(parse(id, key))
          const files = store.artifactFiles(run.id)
          if (!files.length) throw new HttpError(404, "No downloadable artifacts.")
          const zip = new ZipFile()
          for (const file of files) {
            const path = await artifactPath(run.directory, file.relative)
            zip.addFile(path, file.relative, { compress: file.kind !== "png" })
          }
          response.setHeader("Content-Type", "application/zip")
          response.setHeader("Content-Disposition", asciiAttachment(`catchapage-${run.id}.zip`))
          const stream = pipeline(zip.outputStream, response)
          zip.on("error", (error) => (zip.outputStream as Readable).destroy(error))
          zip.end()
          await stream
          return
        }
      }
      throw new HttpError(404, "Request not found.")
    } catch (error) {
      if (response.headersSent || response.destroyed) {
        response.destroy()
        return
      }
      if (!(error instanceof HttpError)) console.error(error)
      json(
        response,
        {
          error:
            error instanceof HttpError
              ? error.message
              : "The local operation could not be completed.",
        },
        error instanceof HttpError ? error.status : 500,
      )
    }
  })

  try {
    try {
      server.listen(options.port, "127.0.0.1")
      await once(server, "listening")
    } catch (error) {
      if (
        !options.port ||
        !["EADDRINUSE", "EACCES"].includes((error as NodeJS.ErrnoException).code ?? "")
      )
        throw error
      server.listen(0, "127.0.0.1")
      await once(server, "listening")
    }
  } catch (error) {
    store.close()
    throw error
  }
  origin = new URL(`http://127.0.0.1:${(server.address() as AddressInfo).port}`).origin
  const tray = manageTray(store, options.entry, () => {
    traySecret = randomBytes(32).toString("hex")
    trayExpires = Date.now() + 60000
    openBrowser(`${origin}/#access=${traySecret}`)
  })
  server.once("close", () => {
    tray.close()
    if (options.instance) store.releaseWeb(options.instance)
    store.close()
    if (updateDownload) {
      clearTimeout(updateDownload.expiry)
      void updateDownload.file.remove().catch(console.error)
    }
  })
  if (process.platform === "win32" && options.executable)
    await service.resumeAfterWindowsUpdate().catch(console.error)
  if (store.hasWork() || store.hasMaintenance()) wakeWorker()
  return { server, link: `${origin}/#access=${launchSecret}` }
}
