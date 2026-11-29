import { z } from "zod"

export const devices = ["desktop", "tablet", "mobile"] as const
export const deviceLabels = { desktop: "Desktop", tablet: "Tablet", mobile: "Phone" }
export const deviceDescriptors = {
  desktop: "Desktop Chrome",
  tablet: "iPad (gen 7)",
  mobile: "Pixel 5",
}
export const statuses = [
  "queued",
  "running",
  "success",
  "partial",
  "failed",
  "cancelled",
  "interrupted",
] as const
export const statusLabels: Record<Status, string> = {
  queued: "Queued",
  running: "Running",
  success: "Succeeded",
  partial: "Partial success",
  failed: "Failed",
  cancelled: "Cancelled",
  interrupted: "Interrupted",
}

const size = z.number().int().min(1).max(10000).optional()
const boundedText = z.string().trim().max(500)
const zoned = (value: string) => {
  try {
    new Intl.DateTimeFormat("en", { timeZone: value })
    return !/^[+-]/.test(value)
  } catch {
    return false
  }
}
const locale = (value: string) => {
  try {
    return Intl.getCanonicalLocales(value).length === 1
  } catch {
    return false
  }
}
const deviceSchema = z.object({
  descriptor: boundedText.default(""),
  width: size,
  height: size,
  screenWidth: size,
  screenHeight: size,
  scale: z.number().min(0.25).max(5).optional(),
  locale: boundedText.refine(locale, "Invalid language").optional(),
  timezone: boundedText.refine(zoned, "Invalid time zone").optional(),
  colorScheme: z.enum(["light", "dark", "no-preference"]).optional(),
  userAgent: boundedText.optional(),
})

export const profileSchema = z.object({
  name: z.string().trim().min(1).max(100),
  devices: z
    .array(z.enum(devices))
    .min(1)
    .max(3)
    .refine((values) => new Set(values).size === values.length),
  options: z.object({ desktop: deviceSchema, tablet: deviceSchema, mobile: deviceSchema }),
  capture: z.object({
    concurrency: z.number().int().min(1).max(12),
    navigationMs: z.number().int().min(100).max(120000),
    readyMs: z.number().int().min(0).max(120000),
    settleMs: z.number().int().min(0).max(30000),
    totalMs: z.number().int().min(1000).max(300000),
    retries: z.number().int().min(0).max(4),
    archive: z.boolean(),
    pageLogs: z.boolean(),
    contentBlocking: z.boolean().default(false),
  }),
  network: z
    .object({
      dnsMode: z.enum(["system", "custom"]),
      dns: z.array(boundedText.min(1)).max(8),
      hosts: z.array(z.object({ from: boundedText.min(1), to: boundedText.min(1) })).max(50),
    })
    .refine((network) => network.dnsMode === "system" || network.dns.length > 0, {
      path: ["dns"],
      message: "Enter at least one DNS server",
    }),
})

export const defaultProfile: Profile = {
  name: "Standard capture",
  devices: ["desktop", "tablet", "mobile"],
  options: {
    desktop: { descriptor: deviceDescriptors.desktop, colorScheme: "dark" },
    tablet: { descriptor: deviceDescriptors.tablet, colorScheme: "dark" },
    mobile: { descriptor: deviceDescriptors.mobile, colorScheme: "dark" },
  },
  capture: {
    concurrency: 3,
    navigationMs: 15000,
    readyMs: 10000,
    settleMs: 500,
    totalMs: 45000,
    retries: 1,
    archive: false,
    pageLogs: false,
    contentBlocking: false,
  },
  network: { dnsMode: "system", dns: [], hosts: [] },
}

export function normalizeUrl(value: string): string {
  const input = value.trim()
  const withScheme = /^(?:https?:|[a-z][a-z\d+.-]*:\/\/)/i.test(input)
  const isHostPort = /^[^\s/?#:]+:\d+(?:[/?#]|$)/.test(input)
  if (!input || (!withScheme && !isHostPort && /^[a-z][a-z\d+.-]*:/i.test(input))) {
    throw new Error("Enter an HTTP or HTTPS URL")
  }
  const url = new URL(withScheme ? input : `https://${input}`)
  if (
    !["http:", "https:"].includes(url.protocol) ||
    !url.hostname ||
    url.username ||
    url.password
  ) {
    throw new Error("Enter an HTTP or HTTPS URL without credentials")
  }
  return url.href
}

export function displayUrl(value: string): string {
  const url = new URL(value)
  if (url.search) url.search = "?redacted"
  if (url.hash) url.hash = "#redacted"
  url.username = ""
  url.password = ""
  return url.href
}

export const listSchema = z.object({
  name: z.string().trim().min(1).max(100),
  entries: z
    .array(
      z.object({
        url: z
          .string()
          .trim()
          .max(8192)
          .transform((value, context) => {
            try {
              return normalizeUrl(value)
            } catch {
              context.addIssue({ code: "custom", message: "Invalid HTTP(S) URL" })
              return z.NEVER
            }
          }),
        readySelector: boundedText.default(""),
        hideSelector: boundedText.default(""),
      }),
    )
    .min(1)
    .max(250),
})

const localDate = z.iso.datetime({ local: true }).refine((value) => !value.endsWith("Z"))

export const scheduleSchema = z.object({
  name: z.string().trim().min(1).max(100),
  profileId: z.string().uuid(),
  listId: z.string().uuid(),
  enabled: z.boolean(),
  timezone: boundedText.refine(zoned, "Invalid time zone"),
  rule: z.discriminatedUnion("type", [
    z.object({ type: z.literal("once"), local: localDate }),
    z.object({ type: z.literal("daily"), time: z.iso.time() }),
    z.object({
      type: z.literal("weekly"),
      time: z.iso.time(),
      weekday: z.number().int().min(1).max(7),
    }),
    z.object({
      type: z.literal("interval"),
      every: z.number().int().min(1).max(1440),
      unit: z.enum(["minute", "hour"]),
      local: localDate.optional(),
    }),
  ]),
})

export type Device = (typeof devices)[number]
export type DeviceOptions = z.infer<typeof deviceSchema>
export type Status = (typeof statuses)[number]
export type Profile = z.infer<typeof profileSchema>
export type UrlList = z.infer<typeof listSchema>
export type UrlEntry = UrlList["entries"][number]
export type Schedule = z.infer<typeof scheduleSchema>
export type Rule = Schedule["rule"]
export type Entity<T> = T & { id: string }
export type ScheduleItem = Entity<Schedule> & { nextAt: number | null; history: ScheduleEvent[] }
export type ScheduleEvent = {
  at: number
  until: number | null
  status: "queued" | "missed" | "overlapping"
  runId: string | null
}
export type ArtifactKind = "png" | "html" | "mhtml" | "log" | "manifest"
export type Artifact = {
  id: string
  kind: ArtifactKind
  name: string
  bytes: number
  resources?: string[]
}
export type Capture = {
  id: string
  device: Device
  url: string
  status: Status
  finalUrl: string | null
  httpStatus: number | null
  durationMs: number | null
  stage: string | null
  error: string | null
  profile: Record<string, unknown> | null
  artifacts: Artifact[]
}
export type Run = {
  id: string
  name: string
  list: string
  schedule: string | null
  source: "manual" | "scheduled"
  status: Status
  createdAt: number
  startedAt: number | null
  endedAt: number | null
  durationMs: number | null
  firstUrl: string
  total: number
  completed: number
  error: string | null
}
export type RunDetail = Run & { captures: Capture[]; artifacts: Artifact[] }
export type Settings = { outputRoot: string }
export type Background = {
  status: "running" | "stopped" | "repair"
  platform: "linux" | "win32" | "darwin" | "unsupported"
  detail: string
  repair: string
}

export type UpdateInfo = { currentVersion: string; checkedAt: number } & (
  | { status: "available" | "current"; latestVersion: string; releaseUrl: string }
  | { status: "unpublished" }
  | { status: "error"; message: string }
)
