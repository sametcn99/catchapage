import { execFile } from "node:child_process"
import { createHash, randomUUID } from "node:crypto"
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises"
import { homedir, tmpdir } from "node:os"
import { dirname, isAbsolute, join, resolve } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { promisify } from "node:util"
import type { Background } from "../model.js"
import { applicationCommand, applicationPath, extractAppImage } from "./runtime.js"
import { LEASE_MS, type Store } from "./store.js"

const exec = promisify(execFile)
const run = (command: string, args: string[]) =>
  exec(command, args, { timeout: 12000, windowsHide: true, env: { ...process.env, LC_ALL: "C" } })

export function defaultDataDir() {
  if (process.platform === "win32")
    return join(process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local"), "Catchapage")
  if (process.platform === "darwin")
    return join(homedir(), "Library", "Application Support", "Catchapage")
  return join(process.env.XDG_DATA_HOME || join(homedir(), ".local", "share"), "catchapage")
}

export async function installLinuxLauncher(executable: string) {
  if (process.platform !== "linux")
    throw new Error("Application menu installation is available on Linux.")
  if (/[=%\r\n]/.test(executable)) {
    throw new Error(
      "Move the executable to a path without percent signs, equals signs, or line breaks.",
    )
  }
  const dataHome = process.env.XDG_DATA_HOME
  const directory = join(
    dataHome && isAbsolute(dataHome) ? dataHome : join(homedir(), ".local", "share"),
    "applications",
  )
  const path = join(directory, "catchapage.desktop")
  const existing = await readFile(path, "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return ""
    throw error
  })
  if (existing && !/^Name=Catchapage$/m.test(existing)) {
    throw new Error(`Another launcher already uses ${path}.`)
  }
  // Desktop entry string escaping applies before Exec argument quoting.
  const command = executable.replace(
    /["\\$`]/g,
    (character) => `\\\\${character === "\\" ? "\\\\" : character}`,
  )
  const content = `[Desktop Entry]
Type=Application
Name=Catchapage
Comment=Capture web pages locally
Exec="${command}"${extractAppImage ? " --appimage-extract-and-run" : ""}
Icon=web-browser
Terminal=false
Categories=Network;
StartupNotify=false
`
  await mkdir(directory, { recursive: true })
  const temporary = join(directory, `.catchapage-${randomUUID()}.desktop.tmp`)
  try {
    await writeFile(temporary, content, { flag: "wx", mode: 0o644 })
    await rename(temporary, path)
  } finally {
    await rm(temporary, { force: true })
  }
  return path
}

export function pidIsDead(pid: number) {
  try {
    process.kill(pid, 0)
    return false
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ESRCH"
  }
}

export const windowsUpdatePauseFile = (dataDir: string) => join(dataDir, "windows-update-paused")

const xmlEntities: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&apos;",
}
const xml = (value: string) => value.replace(/[&<>"']/g, (char) => xmlEntities[char])
const unitQuote = (value: string) =>
  JSON.stringify(value).replaceAll("%", "%%").replaceAll("$", "$$$$")
const windowsQuote = (value: string) =>
  `"${value.replace(/(\\*)"/g, '$1$1\\"').replace(/\\+$/, "$&$&")}"`

export class WorkerService {
  readonly platform: Background["platform"]
  readonly name: string
  private readonly args: string[]
  private readonly configPath: string
  private readonly guiDomain: string
  readonly repair: string

  constructor(
    readonly dataDir: string,
    readonly entry: string | null,
  ) {
    const platform = process.platform
    this.platform =
      platform === "linux" || platform === "win32" || platform === "darwin"
        ? platform
        : "unsupported"
    const hash = createHash("sha256").update(resolve(dataDir)).digest("hex").slice(0, 12)
    this.name = `catchapage-${hash}`
    this.args = applicationCommand(entry, "--worker", "--data-dir", dataDir)
    this.repair = entry ? "bun start --register-worker" : `"${applicationPath}" --register-worker`
    this.guiDomain = `gui/${process.getuid?.() ?? 0}`
    this.configPath =
      platform === "linux"
        ? join(
            process.env.XDG_CONFIG_HOME || join(homedir(), ".config"),
            "systemd",
            "user",
            `${this.name}.service`,
          )
        : platform === "darwin"
          ? join(homedir(), "Library", "LaunchAgents", `com.catchapage.${this.name}.plist`)
          : join(dataDir, "worker-registration.xml")
  }

  private get label() {
    return `com.catchapage.${this.name}`
  }

  private linuxUnit() {
    return `[Unit]
Description=Catchapage background worker
[Service]
ExecStart=${this.args.map(unitQuote).join(" ")}
Restart=on-failure
RestartSec=2s
KillMode=control-group
[Install]
WantedBy=default.target
`
  }

  private macAgent() {
    return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>${this.label}</string>
<key>ProgramArguments</key><array>${this.args.map((item) => `<string>${xml(item)}</string>`).join("")}</array>
<key>RunAtLoad</key><true/>
<key>KeepAlive</key><true/>
<key>ThrottleInterval</key><integer>5</integer>
</dict></plist>`
  }

  private windowsTask(sid: string) {
    return `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo><Description>Catchapage background worker</Description></RegistrationInfo>
  <Triggers><LogonTrigger><Enabled>true</Enabled><UserId>${xml(sid)}</UserId></LogonTrigger></Triggers>
  <Principals><Principal id="CurrentUser"><UserId>${xml(sid)}</UserId><LogonType>InteractiveToken</LogonType><RunLevel>LeastPrivilege</RunLevel></Principal></Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy><DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries><AllowHardTerminate>true</AllowHardTerminate>
    <StartWhenAvailable>false</StartWhenAvailable><RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>
    <AllowStartOnDemand>true</AllowStartOnDemand><Enabled>true</Enabled><Hidden>false</Hidden>
    <RunOnlyIfIdle>false</RunOnlyIfIdle><WakeToRun>false</WakeToRun><ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <RestartOnFailure><Interval>PT1M</Interval><Count>3</Count></RestartOnFailure>
  </Settings>
  <Actions Context="CurrentUser"><Exec><Command>${xml(this.args[0])}</Command><Arguments>${xml(this.args.slice(1).map(windowsQuote).join(" "))}</Arguments><WorkingDirectory>${xml(dirname(this.entry ?? process.execPath))}</WorkingDirectory></Exec></Actions>
</Task>`
  }

  async install(repair = false) {
    if (this.platform === "unsupported")
      throw new Error("Background registration is unavailable on this operating system.")
    await mkdir(dirname(this.configPath), { recursive: true })
    if (this.platform === "linux") {
      const old = await readFile(this.configPath, "utf8").catch(() => "")
      const unit = this.linuxUnit()
      if (old !== unit) {
        await writeFile(this.configPath, unit, { mode: 0o600 })
        await run("systemctl", ["--user", "daemon-reload"])
        if (old && !repair) await run("systemctl", ["--user", "restart", this.name])
      }
      if (repair) {
        await run("systemctl", ["--user", "reset-failed", this.name]).catch(() => {})
        await run("systemctl", ["--user", "enable", this.name])
        await run("systemctl", ["--user", "restart", this.name])
      } else {
        await run("systemctl", ["--user", "enable", "--now", this.name])
      }
      return
    }
    if (this.platform === "darwin") {
      const target = `${this.guiDomain}/${this.label}`
      const old = await readFile(this.configPath, "utf8").catch(() => "")
      const spec = this.macAgent()
      const exists = await run("/bin/launchctl", ["print", target]).then(
        () => true,
        () => false,
      )
      if (exists && old !== spec) await run("/bin/launchctl", ["bootout", target])
      if (old !== spec) await writeFile(this.configPath, spec, { mode: 0o600 })
      await run("/bin/launchctl", ["enable", target])
      if (!exists || old !== spec)
        await run("/bin/launchctl", ["bootstrap", this.guiDomain, this.configPath])
      await run("/bin/launchctl", repair ? ["kickstart", "-k", target] : ["kickstart", target])
      return
    }
    const { stdout } = await run("whoami.exe", ["/user", "/fo", "csv", "/nh"])
    const sid = /S-1-[\d-]+/.exec(stdout)?.[0]
    if (!sid) throw new Error("Could not read the Windows user ID.")
    const spec = this.windowsTask(sid)
    const old = await readFile(this.configPath, "utf8").catch(() => "")
    const exists = await run("schtasks.exe", ["/Query", "/TN", this.name]).then(
      () => true,
      () => false,
    )
    if (old !== spec || !exists) {
      const temp = await mkdtemp(join(tmpdir(), "catchapage-task-"))
      try {
        const path = join(temp, "task.xml")
        await writeFile(path, Buffer.from(`\uFEFF${spec}`, "utf16le"))
        if (exists) await run("schtasks.exe", ["/End", "/TN", this.name]).catch(() => {})
        await run("schtasks.exe", ["/Create", "/TN", this.name, "/XML", path, "/F"])
        await writeFile(this.configPath, spec)
      } finally {
        await rm(temp, { recursive: true, force: true })
      }
    }
    if (repair && exists) await run("schtasks.exe", ["/End", "/TN", this.name]).catch(() => {})
    await run("schtasks.exe", ["/Run", "/TN", this.name]).catch(async (error) => {
      const status = await this.nativeStatus()
      if (!status.running) throw error
    })
  }

  async uninstall() {
    if (this.platform === "linux") {
      await run("systemctl", ["--user", "disable", "--now", this.name]).catch(() => {})
      await rm(this.configPath, { force: true })
      await run("systemctl", ["--user", "daemon-reload"])
    } else if (this.platform === "darwin") {
      await run("/bin/launchctl", ["bootout", `${this.guiDomain}/${this.label}`]).catch(() => {})
      await rm(this.configPath, { force: true })
    } else if (this.platform === "win32") {
      await run("schtasks.exe", ["/End", "/TN", this.name]).catch(() => {})
      await run("schtasks.exe", ["/Delete", "/TN", this.name, "/F"]).catch(() => {})
      await rm(this.configPath, { force: true })
    }
  }

  async pauseForWindowsUpdate(store: Store) {
    const pause = windowsUpdatePauseFile(this.dataDir)
    await writeFile(pause, "", { mode: 0o600 })
    try {
      const lease = store.lease()
      if (!lease) return
      const deadline = Date.now() + 8000
      while (!pidIsDead(lease.pid)) {
        if (Date.now() >= deadline)
          throw new Error("The background worker is still closing. Wait and try again.")
        await delay(200)
      }
    } catch (error) {
      await rm(pause, { force: true })
      throw error
    }
  }

  async resumeAfterWindowsUpdate() {
    try {
      await rm(windowsUpdatePauseFile(this.dataDir))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return
      throw error
    }
    if (await readFile(this.configPath, "utf8").catch(() => "")) await this.install()
  }

  private async nativeStatus(): Promise<{ installed: boolean; running: boolean }> {
    if (this.platform === "linux") {
      const { stdout } = await run("systemctl", [
        "--user",
        "show",
        this.name,
        "--property=LoadState,ActiveState,UnitFileState",
      ])
      return {
        installed: stdout.includes("LoadState=loaded") && stdout.includes("UnitFileState=enabled"),
        running: stdout.split(/\r?\n/).includes("ActiveState=active"),
      }
    }
    if (this.platform === "darwin") {
      const { stdout } = await run("/bin/launchctl", ["print", `${this.guiDomain}/${this.label}`])
      return { installed: true, running: /state = running/.test(stdout) }
    }
    if (this.platform === "win32") {
      // Query an enum through PowerShell rather than localized schtasks display text.
      const { stdout } = await run("powershell.exe", [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        `$task = Get-ScheduledTask -TaskName '${this.name}' -TaskPath '\\' -ErrorAction SilentlyContinue; if ($task) { [int]$task.State }`,
      ])
      const state = stdout.trim()
      return { installed: Boolean(state) && state !== "1", running: state === "4" }
    }
    return { installed: false, running: false }
  }

  async status(store: Store): Promise<Background> {
    const lease = store.lease()
    const healthy =
      lease?.persistent && Date.now() - lease.heartbeat < LEASE_MS && !pidIsDead(lease.pid)
    const required = store.overview().schedules > 0
    const expected = Boolean(await readFile(this.configPath, "utf8").catch(() => ""))
    const native = await this.nativeStatus().catch(() => null)
    const status =
      healthy && native?.installed && native.running
        ? "running"
        : required || expected || native?.installed
          ? "repair"
          : "stopped"
    return {
      status,
      platform: this.platform,
      repair: this.repair,
      detail: {
        running: "The background worker is running.",
        stopped: "There are no active schedules. You can start a capture manually.",
        repair:
          "The background registration or worker heartbeat is missing. Register the worker again.",
      }[status],
    }
  }
}

export function registrationError(error: unknown): string {
  if (error instanceof Error && "stderr" in error && error.stderr)
    return String(error.stderr).trim().slice(0, 800)
  return error instanceof Error ? error.message : String(error)
}
