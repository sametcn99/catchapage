import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { chromium, type Page } from "playwright"
import {
  defaultPrivacy,
  defaultProfile,
  type Artifact,
  type Background,
  type Run,
  type RunDetail,
  type ScheduleItem,
} from "../src/model.js"
import { web } from "../tests/web-fixture.js"

const root = fileURLToPath(new URL("../", import.meta.url))
const gallery = "docs/screenshots"
const version = (await Bun.file(join(root, "package.json")).json()).version as string
const stamp = Date.parse("2026-11-30T10:00:00Z")
const launch = (id: string) => `https://${id}.example.test/`
const run = (
  id: string,
  name: string,
  list: string,
  source: Run["source"],
  status: Run["status"],
  minutes: number,
  seconds: number,
): Run => {
  const createdAt = stamp - minutes * 60000
  return {
    id,
    name,
    list,
    schedule: source === "scheduled" ? "Morning archive" : null,
    source,
    status,
    createdAt,
    startedAt: createdAt,
    endedAt: createdAt + seconds * 1000,
    durationMs: seconds * 1000,
    firstUrl: launch(id),
    total: 3,
    completed: 3,
    error: null,
  }
}
const runs = [
  run("northstar", "Launch review", "Public pages", "manual", "success", 25, 2.4),
  run("studio", "Mobile review", "Studio pages", "scheduled", "partial", 75, 4.2),
  run("status", "Status snapshot", "Operations", "scheduled", "success", 130, 1.8),
  run("catalog", "Product check", "Storefront", "manual", "success", 930, 3.1),
  run("support", "Help center audit", "Support pages", "manual", "failed", 1500, 2.1),
]
const profiles = [
  { ...defaultProfile, id: "launch", name: "Launch review" },
  { ...defaultProfile, id: "mobile", name: "Mobile review", devices: ["tablet", "mobile"] },
  {
    ...defaultProfile,
    id: "archive",
    name: "Full archive",
    capture: { ...defaultProfile.capture, archive: true },
  },
]
const lists = [
  { id: "pages", name: "Public pages", entries: [{ url: launch("northstar") }] },
  {
    id: "studio",
    name: "Studio pages",
    entries: [{ url: launch("studio") }, { url: launch("catalog") }],
  },
  { id: "ops", name: "Operations", entries: [{ url: launch("status") }] },
]
const schedules: ScheduleItem[] = [
  {
    id: "morning",
    name: "Morning archive",
    profileId: "archive",
    listIds: ["pages"],
    enabled: true,
    timezone: "UTC",
    rule: { type: "daily", time: "09:00" },
    nextAt: stamp + 23 * 3600000,
    history: [{ at: runs[2].createdAt, until: null, status: "queued", runId: "status" }],
  },
  {
    id: "weekly",
    name: "Weekly release review",
    profileId: "launch",
    listIds: ["studio"],
    enabled: true,
    timezone: "America/New_York",
    rule: { type: "weekly", time: "11:00", weekday: 4 },
    nextAt: stamp + 78 * 3600000,
    history: [],
  },
  {
    id: "campaign",
    name: "Campaign landing page",
    profileId: "mobile",
    listIds: ["pages"],
    enabled: false,
    timezone: "UTC",
    rule: { type: "interval", every: 6, unit: "hour" },
    nextAt: null,
    history: [],
  },
]
const worker: Background = {
  status: "running",
  detail: "The background worker is running.",
  platform: "linux",
  repair: "bun start --register-worker",
}
const details = (png: Buffer): RunDetail => ({
  ...runs[0],
  artifacts: [
    { id: "log", kind: "log", name: "capture.log", bytes: 1824 },
    { id: "manifest", kind: "manifest", name: "manifest.json", bytes: 3310 },
  ],
  captures: (["desktop", "tablet", "mobile"] as const).map((device) => ({
    id: device,
    directory: `/home/demo/.local/share/catchapage/artifacts/launch-review/northstar/${device}`,
    device,
    url: runs[0].firstUrl,
    finalUrl: runs[0].firstUrl,
    status: "success",
    httpStatus: 200,
    durationMs: device === "desktop" ? 2410 : 1760,
    stage: null,
    error: null,
    profile: { engine: "chromium" },
    artifacts: [
      { id: `${device}-png`, kind: "png", name: "page.png", bytes: png.length },
      { id: `${device}-html`, kind: "html", name: "page.html", bytes: 4218 },
      {
        id: `${device}-archive`,
        kind: "mhtml",
        name: "page.mhtml",
        bytes: png.length * 2,
        resources: [runs[0].firstUrl],
      },
    ] satisfies Artifact[],
  })),
})

const scenes = [
  {
    file: "overview.png",
    title: "Overview",
    path: "/",
    heading: "Capture dashboard",
    ready: "Launch review",
  },
  {
    file: "runs.png",
    title: "Run history",
    path: "/runs",
    heading: "Runs",
    ready: "Help center audit",
  },
  {
    file: "capture.png",
    title: "Capture details",
    path: "/runs/northstar",
    heading: "Launch review",
    ready: "Device results",
  },
  {
    file: "schedules.png",
    title: "Schedules",
    path: "/schedules",
    heading: "Schedules",
    ready: "Morning archive",
  },
  {
    file: "profile.png",
    title: "Capture profile",
    path: "/profiles/launch",
    heading: "Edit profile",
    ready: "Timing and artifacts",
  },
  {
    file: "settings.png",
    title: "Settings and updates",
    path: "/settings",
    heading: "Settings",
    ready: "Software updates",
  },
]

async function mockData(page: Page, png: Buffer) {
  const captured = details(png)
  const mocks = new Map<string, unknown>([
    [
      "/api/catalog",
      {
        profiles,
        lists,
        descriptors: ["Desktop Chrome", "iPad (gen 7)", "Pixel 5"],
        settings: { ...defaultPrivacy, outputRoot: "/home/demo/.local/share/catchapage/artifacts" },
      },
    ],
    ["/api/background", worker],
    ["/api/settings/tray", { enabled: false, status: "off" }],
    ["/api/schedules", schedules],
    ["/api/runs/northstar", captured],
    [
      "/api/updates",
      {
        status: "current",
        currentVersion: version,
        latestVersion: version,
        checkedAt: stamp,
        releaseUrl: `https://github.com/sametcn99/catchapage/releases/tag/v${version}`,
      },
    ],
    [
      "/api/overview",
      {
        counts: [
          { status: "success", total: 3 },
          { status: "partial", total: 1 },
          { status: "failed", total: 1 },
        ],
        schedules: 2,
      },
    ],
    ["/api/runs", { rows: runs, total: runs.length, page: 1, size: 20 }],
  ])
  await page.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname
    if (path === "/api/session") await route.continue()
    else if (path.endsWith("-png")) await route.fulfill({ contentType: "image/png", body: png })
    else if (mocks.has(path)) await route.fulfill({ json: mocks.get(path) })
    else throw new Error(`Unexpected demo API request: ${path}`)
  })
}

function updateGallery(readme: string) {
  const start = "<!-- screenshots:start -->"
  const end = "<!-- screenshots:end -->"
  const embedded = (scene: (typeof scenes)[number]) => `![${scene.title}](${gallery}/${scene.file})`
  const block = [
    start,
    "",
    "## Screenshots",
    "",
    embedded(scenes[0]),
    "",
    "<details>",
    "<summary>Runs, capture details, schedules, profiles, and updates</summary>",
    "",
    ...scenes.slice(1).flatMap((scene) => [`### ${scene.title}`, "", embedded(scene), ""]),
    "</details>",
    "",
    end,
  ].join("\n")
  const first = readme.indexOf(start)
  const last = readme.indexOf(end)
  if (first === -1 && last === -1) {
    const install = "## Install and start"
    if (!readme.includes(install)) throw new Error("README installation section missing.")
    return readme.replace(install, `${block}\n\n${install}`)
  }
  if (first === -1 || last <= first) throw new Error("README screenshot markers are out of order.")
  return readme.slice(0, first) + block + readme.slice(last + end.length)
}

const scratch = await mkdtemp(join(tmpdir(), "catchapage-screenshots-"))
try {
  const server = await web(join(scratch, "data"))
  try {
    const browser = await chromium.launch()
    try {
      const sample = await browser.newPage({ viewport: { width: 990, height: 615 } })
      await sample.setContent(`<!doctype html><html lang="en"><title>Northstar Field Notes</title>
        <style>
          *{box-sizing:border-box}body{margin:0;background:#e6eee2;color:#17251e;font-family:Georgia,serif}
          header{display:flex;justify-content:space-between;border-bottom:1px solid #aebcab;padding:25px 48px;font:600 17px system-ui}
          main{padding:54px 52px;max-width:800px}h1{font-size:78px;margin:12px 0 16px;font-weight:400;letter-spacing:-.055em}
          p{font-size:22px;line-height:1.45;max-width:490px}.label{font:600 12px system-ui;letter-spacing:.15em;text-transform:uppercase}
          .band{height:156px;margin:0 52px;background:#365c49;border-radius:15px;padding:34px 38px;color:#e6eee2}
          h2{font-weight:400;font-size:31px;margin:10px 0}
        </style>
        <header><span>Northstar Field Notes</span><span>Field guides · Journal</span></header>
        <main><div class="label">Field guide No. 07</div><h1>Beyond the tree line</h1><p>A practical guide to reading weather, choosing a route, and travelling lightly in the high country.</p></main>
        <section class="band"><div class="label">From the journal</div><h2>Planning a route around the weather</h2></section>`)
      const png = await sample.screenshot()
      await sample.close()
      const page = await browser.newPage({
        viewport: { width: 1440, height: 1040 },
        timezoneId: "UTC",
        colorScheme: "dark",
      })
      await mockData(page, png)
      await page.goto(server.link)
      await page.getByRole("heading", { name: scenes[0].heading, exact: true }).waitFor()
      for (const scene of scenes) {
        if (scene.path !== "/") await page.goto(new URL(scene.path, server.origin).href)
        await page.getByRole("heading", { name: scene.heading, exact: true }).waitFor()
        await page.getByText(scene.ready, { exact: true }).first().waitFor()
        if (scene.file === "capture.png")
          await page
            .getByRole("img", { name: "Full-page screenshot" })
            .evaluate((img: HTMLImageElement) => img.decode())
        if (scene.file === "settings.png")
          await page.getByText("You’re up to date.", { exact: false }).waitFor()
        if (scene.file === "profile.png")
          await page.getByText("Desktop settings", { exact: true }).click()
        await page.evaluate(async () => {
          await document.fonts.ready
          await new Promise((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(resolve)),
          )
        })
        const palette = await page.evaluate(
          () => getComputedStyle(document.documentElement).colorScheme,
        )
        if (palette !== "dark") throw new Error(`The screenshot route ${scene.path} is not dark.`)
        await page.screenshot({
          path: join(scratch, scene.file),
          animations: "disabled",
          fullPage: true,
        })
      }
    } finally {
      await browser.close()
    }
  } finally {
    await server.stop()
  }

  const path = join(root, "README.md")
  const readme = updateGallery(await readFile(path, "utf8"))
  await mkdir(join(root, gallery), { recursive: true })
  for (const scene of scenes)
    await copyFile(join(scratch, scene.file), join(root, gallery, scene.file))
  await writeFile(path, readme)
  console.log(`Updated ${scenes.length} screenshots and the README gallery.`)
} finally {
  await rm(scratch, { recursive: true, force: true })
}
