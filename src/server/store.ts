import { Database, type SQLQueryBindings } from "bun:sqlite"
import { createHash, randomUUID } from "node:crypto"
import { mkdirSync } from "node:fs"
import { join } from "node:path"
import {
  type Artifact,
  type Capture,
  defaultPrivacy,
  defaultStorage,
  displayUrl,
  type Entity,
  type PrivacySettings,
  type Profile,
  type Run,
  type RunDetail,
  mergeLists,
  withListIds,
  type Schedule,
  type ScheduleEvent,
  type ScheduleItem,
  type Settings,
  type Status,
  type UrlList,
} from "../model.js"
import { nextOccurrence, scheduleAnchor } from "./schedule.js"

export type Snapshot = { profile: Profile; list: UrlList; outputRoot: string }
type RunRow = Omit<Run, "total" | "completed" | "durationMs"> & {
  snapshot: string
  directory: string | null
  cancel: number
  owner: string | null
}
type CaptureRow = Omit<Capture, "artifacts" | "profile"> & {
  profile: string | null
  relative: string
  entryIndex: number
}
type ScheduleRow = {
  id: string
  spec: string
  enabled: number
  nextAt: number | null
  anchor: number
}
export type ArtifactFile = Artifact & { relative: string }
type ArtifactRow = Omit<ArtifactFile, "resources"> & { resources: string | null }
type Lease = { token: string; pid: number; heartbeat: number; persistent: number }
type CaptureUpdate = Pick<
  Capture,
  "status" | "finalUrl" | "httpStatus" | "durationMs" | "stage" | "error" | "profile"
>

const schema = `
CREATE TABLE IF NOT EXISTS web_instance (
  id INTEGER PRIMARY KEY CHECK(id=1), instance TEXT NOT NULL, pid INTEGER NOT NULL, port INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS web_launches (
  digest TEXT PRIMARY KEY, instance TEXT NOT NULL, expires INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS tray (
  id INTEGER PRIMARY KEY CHECK(id=1), enabled INTEGER NOT NULL, owner TEXT,
  heartbeat INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'off'
);
INSERT OR IGNORE INTO tray(id,enabled) VALUES (1,0);
CREATE TABLE IF NOT EXISTS settings (id INTEGER PRIMARY KEY CHECK(id=1), outputRoot TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS privacy_settings (id INTEGER PRIMARY KEY CHECK(id=1), spec TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS artifact_deletions (path TEXT PRIMARY KEY NOT NULL, bytes INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS profiles (id TEXT PRIMARY KEY, spec TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS lists (id TEXT PRIMARY KEY, spec TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS schedules (
  id TEXT PRIMARY KEY, spec TEXT NOT NULL, profileId TEXT NOT NULL REFERENCES profiles(id),
  listId TEXT NOT NULL REFERENCES lists(id), enabled INTEGER NOT NULL, nextAt INTEGER,
  anchor INTEGER NOT NULL, deleted INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS runs (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, list TEXT NOT NULL, schedule TEXT, scheduleId TEXT,
  source TEXT NOT NULL, status TEXT NOT NULL, createdAt INTEGER NOT NULL, startedAt INTEGER,
  endedAt INTEGER, firstUrl TEXT NOT NULL, error TEXT, snapshot TEXT NOT NULL, directory TEXT,
  cancel INTEGER NOT NULL DEFAULT 0, owner TEXT, scheduledAt INTEGER,
  UNIQUE(scheduleId, scheduledAt)
);
CREATE INDEX IF NOT EXISTS run_status_time ON runs(status, createdAt);
CREATE TABLE IF NOT EXISTS captures (
  id TEXT PRIMARY KEY, runId TEXT NOT NULL REFERENCES runs(id), device TEXT NOT NULL,
  url TEXT NOT NULL, host TEXT NOT NULL, status TEXT NOT NULL, finalUrl TEXT, httpStatus INTEGER,
  durationMs INTEGER, stage TEXT, error TEXT, profile TEXT, relative TEXT NOT NULL, entryIndex INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS capture_run ON captures(runId);
CREATE TABLE IF NOT EXISTS artifacts (
  id TEXT PRIMARY KEY, runId TEXT NOT NULL REFERENCES runs(id), captureId TEXT REFERENCES captures(id),
  kind TEXT NOT NULL, name TEXT NOT NULL, bytes INTEGER NOT NULL, resources TEXT, relative TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS artifact_run ON artifacts(runId, captureId);
CREATE TABLE IF NOT EXISTS schedule_events (
  scheduleId TEXT NOT NULL REFERENCES schedules(id), at INTEGER NOT NULL, until INTEGER,
  status TEXT NOT NULL, runId TEXT, PRIMARY KEY(scheduleId, at)
);
CREATE TABLE IF NOT EXISTS worker_lease (
  id INTEGER PRIMARY KEY CHECK(id=1), token TEXT NOT NULL, pid INTEGER NOT NULL,
  heartbeat INTEGER NOT NULL, persistent INTEGER NOT NULL
);
`

const parse = <T>(value: string) => JSON.parse(value) as T
const readSchedule = (spec: string) => withListIds(JSON.parse(spec)) as Schedule
const present = (state: CaptureRow, artifacts: Artifact[]): Capture => {
  const { profile, relative: _relative, entryIndex: _entryIndex, ...capture } = state
  return { ...capture, profile: profile ? parse(profile) : null, artifacts }
}
const publicArtifact = ({ relative: _relative, resources, ...file }: ArtifactRow): Artifact => ({
  ...file,
  ...(resources ? { resources: parse<string[]>(resources) } : {}),
})

export const LEASE_MS = 30000

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
  }
}
const missing = () => new HttpError(404, "Record not found.")

export class Store {
  private readonly db: Database

  constructor(readonly dataDir: string) {
    mkdirSync(dataDir, { recursive: true, mode: 0o700 })
    this.db = new Database(join(dataDir, "catchapage.sqlite"), { strict: true })
    this.db.exec(
      "PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA secure_delete=ON;",
    )
    this.transaction(() => {
      this.db.exec(schema)
      this.db
        .prepare("INSERT OR IGNORE INTO settings VALUES (1, ?)")
        .run(join(dataDir, "artifacts"))
    })
  }

  close() {
    this.db.close(true)
  }

  private transaction<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE")
    try {
      const result = fn()
      this.db.exec("COMMIT")
      return result
    } catch (error) {
      this.db.exec("ROLLBACK")
      throw error
    }
  }

  private get<T>(query: string, ...values: SQLQueryBindings[]): T | undefined {
    return (this.db.prepare(query).get(...values) as T | null) ?? undefined
  }

  private all<T>(query: string, ...values: SQLQueryBindings[]): T[] {
    return this.db.prepare(query).all(...values) as T[]
  }

  webInstance() {
    return this.get<{ instance: string; pid: number; port: number }>(
      "SELECT instance,pid,port FROM web_instance WHERE id=1",
    )
  }

  registerWeb(instance: string, port: number) {
    return (
      this.db
        .prepare("INSERT OR IGNORE INTO web_instance VALUES (1,?,?,?)")
        .run(instance, process.pid, port).changes > 0
    )
  }

  releaseWeb(instance: string) {
    this.transaction(() => {
      this.db.prepare("DELETE FROM web_instance WHERE instance=?").run(instance)
      this.db.prepare("DELETE FROM web_launches WHERE instance=?").run(instance)
    })
  }

  issueLaunch(instance: string, token: string) {
    const now = Date.now()
    this.db.prepare("DELETE FROM web_launches WHERE expires<=?").run(now)
    return (
      this.db
        .prepare(`INSERT INTO web_launches(digest,instance,expires)
      SELECT ?,instance,? FROM web_instance WHERE instance=?`)
        .run(createHash("sha256").update(token).digest("hex"), now + 300000, instance).changes > 0
    )
  }

  consumeLaunch(instance: string, token: string) {
    return (
      this.db
        .prepare("DELETE FROM web_launches WHERE digest=? AND instance=? AND expires>?")
        .run(createHash("sha256").update(token).digest("hex"), instance, Date.now()).changes > 0
    )
  }

  trayState() {
    const row = this.get<{
      enabled: number
      owner: string | null
      heartbeat: number
      status: string
    }>("SELECT enabled,owner,heartbeat,status FROM tray WHERE id=1")
    if (!row) throw new Error("The tray settings row is missing.")
    return row
  }

  setTray(enabled: boolean) {
    this.db
      .prepare("UPDATE tray SET enabled=?,status=? WHERE id=1")
      .run(Number(enabled), enabled ? "starting" : "off")
  }

  claimTray(owner: string, now: number) {
    return (
      this.db
        .prepare(`UPDATE tray SET owner=?,heartbeat=?,status=CASE WHEN owner=? THEN status ELSE 'starting' END
      WHERE enabled=1 AND (owner IS NULL OR owner=? OR heartbeat<? OR (owner LIKE 'worker-%' AND ? LIKE 'web-%'))`)
        .run(owner, now, owner, owner, now - 10000, owner).changes > 0
    )
  }

  reportTray(owner: string, status: string) {
    this.db.prepare("UPDATE tray SET status=? WHERE enabled=1 AND owner=?").run(status, owner)
  }

  releaseTray(owner: string) {
    this.db.prepare("UPDATE tray SET owner=NULL,heartbeat=0 WHERE owner=?").run(owner)
  }

  settings(): Settings {
    const settings = this.get<{ outputRoot: string }>("SELECT outputRoot FROM settings WHERE id=1")
    if (!settings) throw new Error("The settings row is missing.")
    const row = this.get<{ spec: string }>("SELECT spec FROM privacy_settings WHERE id=1")
    return { ...defaultPrivacy, ...(row ? parse<PrivacySettings>(row.spec) : {}), ...settings }
  }

  setOutputRoot(outputRoot: string): Settings {
    this.db.prepare("UPDATE settings SET outputRoot=? WHERE id=1").run(outputRoot)
    return this.settings()
  }

  setPrivacySettings(settings: PrivacySettings): Settings {
    this.db
      .prepare("INSERT OR REPLACE INTO privacy_settings VALUES (1,?)")
      .run(JSON.stringify(settings))
    return this.settings()
  }

  remainingArtifactBytes() {
    const { diskQuotaMiB } = this.settings()
    if (!diskQuotaMiB) return Infinity
    const bytes =
      this.get<{ bytes: number }>(`SELECT
      (SELECT COALESCE(SUM(bytes),0) FROM artifacts) +
      (SELECT COALESCE(SUM(bytes),0) FROM artifact_deletions) AS bytes`)?.bytes ?? 0
    return Math.max(0, diskQuotaMiB * 1024 ** 2 - bytes)
  }

  requestExpiredDeletions(now: number) {
    this.transaction(() => {
      const rows = this.all<RunRow>(
        `SELECT * FROM runs WHERE endedAt IS NOT NULL
        AND json_extract(snapshot, '$.profile.storage.retentionDays') > 0
        AND endedAt + json_extract(snapshot, '$.profile.storage.retentionDays') * 86400000 <= ?
        ORDER BY endedAt LIMIT 50`,
        now,
      )
      for (const row of rows) this.queueDeletion(row)
    })
  }

  requestRunDeletion(id: string) {
    this.transaction(() => {
      const row = this.runRow(id)
      if (row.endedAt === null)
        throw new HttpError(409, "Finish or cancel the run before deleting it.")
      this.queueDeletion(row)
    })
  }

  private queueDeletion(row: RunRow) {
    const { outputRoot } = parse<Snapshot>(row.snapshot)
    if (row.directory && row.directory === this.runDirectory(outputRoot, row)) {
      this.db
        .prepare(`INSERT OR IGNORE INTO artifact_deletions
        SELECT ?, COALESCE(SUM(bytes),0) FROM artifacts WHERE runId=?`)
        .run(row.directory, row.id)
    }
    this.db.prepare("DELETE FROM artifacts WHERE runId=?").run(row.id)
    this.db.prepare("DELETE FROM captures WHERE runId=?").run(row.id)
    this.db.prepare("UPDATE schedule_events SET runId=NULL WHERE runId=?").run(row.id)
    this.db.prepare("DELETE FROM runs WHERE id=?").run(row.id)
  }

  pendingDeletions() {
    return this.all<{ path: string }>("SELECT path FROM artifact_deletions ORDER BY rowid LIMIT 50")
  }

  hasMaintenance(now = Date.now()) {
    return Boolean(
      this.get(
        `SELECT 1 FROM artifact_deletions UNION ALL
      SELECT 1 FROM runs WHERE endedAt IS NOT NULL
      AND json_extract(snapshot, '$.profile.storage.retentionDays') > 0
      AND endedAt + json_extract(snapshot, '$.profile.storage.retentionDays') * 86400000 <= ?
      LIMIT 1`,
        now,
      ),
    )
  }

  finishDeletion(path: string) {
    this.db.prepare("DELETE FROM artifact_deletions WHERE path=?").run(path)
  }

  private runDirectory(outputRoot: string, row: Pick<RunRow, "id" | "createdAt">) {
    return join(
      outputRoot,
      `${new Date(row.createdAt).toISOString().replace(/[:.]/g, "-")}-${row.id}`,
    )
  }

  private discardFinishedUrls(row: RunRow) {
    const { profile } = parse<Snapshot>(row.snapshot)
    if ((profile.storage ?? defaultStorage).discardRunUrls) {
      this.db
        .prepare(
          "UPDATE runs SET snapshot=json_set(snapshot,'$.list.entries',json('[]')) WHERE id=?",
        )
        .run(row.id)
    }
  }

  entities<T>(table: "profiles" | "lists"): Entity<T>[] {
    return this.all<{ id: string; spec: string }>(
      `SELECT id, spec FROM ${table} ORDER BY json_extract(spec,'$.name') COLLATE NOCASE,id`,
    ).map(({ id, spec }) => ({ ...parse<T>(spec), id }))
  }

  private entity<T>(table: "profiles" | "lists", id: string): T {
    const row = this.get<{ spec: string }>(`SELECT spec FROM ${table} WHERE id=?`, id)
    if (!row) throw missing()
    return parse<T>(row.spec)
  }

  save<T extends Profile | UrlList>(table: "profiles" | "lists", value: T, id?: string): Entity<T> {
    if (id) {
      const result = this.db
        .prepare(`UPDATE ${table} SET spec=? WHERE id=?`)
        .run(JSON.stringify(value), id)
      if (!result.changes) throw missing()
    } else {
      id = randomUUID()
      this.db.prepare(`INSERT INTO ${table} VALUES (?,?)`).run(id, JSON.stringify(value))
    }
    return { ...value, id }
  }

  delete(table: "profiles" | "lists", id: string) {
    this.transaction(() => {
      // The original FK stores the first selection. Other IDs live in the schedule spec.
      const reference =
        table === "profiles"
          ? "profileId=?"
          : "(listId=? OR EXISTS (SELECT 1 FROM json_each(schedules.spec, '$.listIds') WHERE value=?))"
      const args = table === "profiles" ? [id] : [id, id]
      if (this.get(`SELECT 1 FROM schedules WHERE deleted=0 AND ${reference}`, ...args)) {
        throw new HttpError(409, "Update or delete the schedule that uses this record first.")
      }
      this.db
        .prepare(
          `DELETE FROM schedule_events WHERE scheduleId IN (SELECT id FROM schedules WHERE deleted=1 AND ${reference})`,
        )
        .run(...args)
      this.db.prepare(`DELETE FROM schedules WHERE deleted=1 AND ${reference}`).run(...args)
      if (!this.db.prepare(`DELETE FROM ${table} WHERE id=?`).run(id).changes) throw missing()
    })
  }

  private scheduleRow(id: string): ScheduleRow {
    const row = this.get<ScheduleRow>("SELECT * FROM schedules WHERE id=? AND deleted=0", id)
    if (!row) throw missing()
    return row
  }

  private showSchedule(row: ScheduleRow): ScheduleItem {
    const history = this.all<ScheduleEvent>(
      "SELECT at,until,status,runId FROM schedule_events WHERE scheduleId=? ORDER BY at DESC LIMIT 30",
      row.id,
    )
    return {
      ...readSchedule(row.spec),
      id: row.id,
      enabled: Boolean(row.enabled),
      nextAt: row.nextAt,
      history,
    }
  }

  schedules(): ScheduleItem[] {
    return this.all<ScheduleRow>(
      "SELECT * FROM schedules WHERE deleted=0 ORDER BY json_extract(spec,'$.name') COLLATE NOCASE,id",
    ).map((row) => this.showSchedule(row))
  }

  saveSchedule(spec: Schedule, id?: string, now = Date.now()): ScheduleItem {
    return this.transaction(() => {
      this.entity<Profile>("profiles", spec.profileId)
      for (const listId of spec.listIds) this.entity<UrlList>("lists", listId)
      const previous = id ? this.scheduleRow(id) : null
      const sameRule =
        previous &&
        JSON.stringify(readSchedule(previous.spec).rule) === JSON.stringify(spec.rule) &&
        readSchedule(previous.spec).timezone === spec.timezone
      let anchor: number
      let nextAt: number | null
      try {
        anchor = sameRule ? previous.anchor : scheduleAnchor(spec, now)
        nextAt = spec.enabled ? nextOccurrence(spec, anchor, now) : null
      } catch (error) {
        throw new HttpError(400, String(error))
      }
      if (spec.enabled && nextAt === null)
        throw new HttpError(400, "Choose a valid time in the future.")
      id ??= randomUUID()
      this.db
        .prepare(`INSERT INTO schedules(id,spec,profileId,listId,enabled,nextAt,anchor)
        VALUES (?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET
        spec=excluded.spec,profileId=excluded.profileId,listId=excluded.listId,enabled=excluded.enabled,
        nextAt=excluded.nextAt,anchor=excluded.anchor`)
        .run(
          id,
          JSON.stringify(spec),
          spec.profileId,
          spec.listIds[0],
          Number(spec.enabled),
          nextAt,
          anchor,
        )
      return this.showSchedule(this.scheduleRow(id))
    })
  }

  activateSchedule(id: string, now = Date.now()): ScheduleItem {
    return this.saveSchedule({ ...readSchedule(this.scheduleRow(id).spec), enabled: true }, id, now)
  }

  deleteSchedule(id: string) {
    this.scheduleRow(id)
    this.db.prepare("UPDATE schedules SET deleted=1, enabled=0, nextAt=NULL WHERE id=?").run(id)
  }

  private createRun(
    profileId: string,
    listIds: string[],
    now: number,
    schedule?: ScheduleRow,
    slot?: number,
  ): string {
    const profile = this.entity<Profile>("profiles", profileId)
    const list = mergeLists(listIds.map((id) => this.entity<UrlList>("lists", id)))
    const snapshot: Snapshot = { profile, list, outputRoot: this.settings().outputRoot }
    const id = randomUUID()
    this.db
      .prepare(`INSERT INTO runs(id,name,list,schedule,scheduleId,source,status,createdAt,firstUrl,snapshot,scheduledAt)
      VALUES (?,?,?,?,?,?,'queued',?,?,?,?)`)
      .run(
        id,
        profile.name,
        list.name,
        schedule ? readSchedule(schedule.spec).name : null,
        schedule?.id ?? null,
        slot === undefined ? "manual" : "scheduled",
        now,
        displayUrl(list.entries[0].url),
        JSON.stringify(snapshot),
        slot ?? null,
      )
    const insert =
      this.db.prepare(`INSERT INTO captures(id,runId,device,url,host,status,relative,entryIndex)
      VALUES (?,?,?,?,?,'queued',?,?)`)
    for (const [index, entry] of list.entries.entries()) {
      const parsed = new URL(entry.url)
      const label =
        `${parsed.hostname}${parsed.pathname}`
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-")
          .slice(0, 72)
          .replace(/-+$/, "") || "page"
      const digest = createHash("sha256").update(entry.url).digest("hex").slice(0, 10)
      for (const device of profile.devices) {
        insert.run(
          randomUUID(),
          id,
          device,
          displayUrl(entry.url),
          parsed.hostname,
          `${index + 1}-${label}-${digest}/${device}`,
          index,
        )
      }
    }
    return id
  }

  enqueue(profileId: string, listIds: string | string[], scheduleId?: string): string {
    return this.transaction(() => {
      const row = scheduleId ? this.scheduleRow(scheduleId) : undefined
      if (row) {
        const spec = readSchedule(row.spec)
        const duplicate = this.get(
          "SELECT 1 FROM runs WHERE scheduleId=? AND status IN ('queued','running')",
          row.id,
        )
        if (duplicate)
          throw new HttpError(409, "This schedule already has a queued or running capture.")
        return this.createRun(spec.profileId, spec.listIds, Date.now(), row)
      }
      return this.createRun(
        profileId,
        typeof listIds === "string" ? [listIds] : listIds,
        Date.now(),
      )
    })
  }

  planDue(now: number, allowFrom: number) {
    this.transaction(() => {
      const due = this.all<ScheduleRow>(
        "SELECT * FROM schedules WHERE enabled=1 AND deleted=0 AND nextAt<=? ORDER BY nextAt",
        now,
      )
      const record = this.db.prepare("INSERT OR IGNORE INTO schedule_events VALUES (?,?,?,?,?)")
      const advance = this.db.prepare("UPDATE schedules SET nextAt=?, enabled=? WHERE id=?")
      for (const row of due) {
        const spec = readSchedule(row.spec)
        if (row.nextAt === null) continue
        let slot = row.nextAt
        if (slot < allowFrom) {
          record.run(row.id, slot, allowFrom - 1, "missed", null)
          const upcoming = nextOccurrence(spec, row.anchor, allowFrom - 1)
          if (upcoming === null || upcoming > now) {
            advance.run(upcoming, Number(upcoming !== null), row.id)
            continue
          }
          slot = upcoming
        }
        const alreadyActive = this.get(
          "SELECT 1 FROM runs WHERE scheduleId=? AND status IN ('queued','running')",
          row.id,
        )
        const alreadyRecorded = this.get(
          "SELECT 1 FROM schedule_events WHERE scheduleId=? AND at=?",
          row.id,
          slot,
        )
        if (!alreadyRecorded) {
          const runId = alreadyActive
            ? null
            : this.createRun(spec.profileId, spec.listIds, now, row, slot)
          record.run(row.id, slot, null, runId ? "queued" : "overlapping", runId)
        }
        const following = nextOccurrence(spec, row.anchor, slot)
        advance.run(following, Number(following !== null), row.id)
      }
    })
  }

  lease(): Lease | undefined {
    return this.get<Lease>("SELECT token,pid,heartbeat,persistent FROM worker_lease WHERE id=1")
  }

  acquire(token: string, persistent: boolean, dead: (pid: number) => boolean): boolean {
    return this.transaction(() => {
      const current = this.lease()
      if (current && Date.now() - current.heartbeat < LEASE_MS && !dead(current.pid)) return false
      this.db
        .prepare("INSERT OR REPLACE INTO worker_lease VALUES (1,?,?,?,?)")
        .run(token, process.pid, Date.now(), Number(persistent))
      return true
    })
  }

  assertLease(token: string) {
    if (this.lease()?.token !== token) throw new Error("The worker no longer owns the queue.")
  }

  heartbeat(token: string): boolean {
    return Boolean(
      this.db.prepare("UPDATE worker_lease SET heartbeat=? WHERE token=?").run(Date.now(), token)
        .changes,
    )
  }

  release(token: string) {
    this.db.prepare("DELETE FROM worker_lease WHERE token=?").run(token)
  }

  hasWork(): boolean {
    return Boolean(this.get("SELECT 1 FROM runs WHERE status IN ('queued','running') LIMIT 1"))
  }

  hasQueued(): boolean {
    return Boolean(this.get("SELECT 1 FROM runs WHERE status='queued' LIMIT 1"))
  }

  claim(token: string): RunRow | undefined {
    return this.transaction(() => {
      if (this.lease()?.token !== token) return undefined
      const candidate = this.get<{ id: string }>(
        "SELECT id FROM runs WHERE status='queued' AND cancel=0 ORDER BY createdAt,rowid LIMIT 1",
      )
      if (!candidate) return undefined
      const row = this.runRow(candidate.id)
      const snapshot = parse<Snapshot>(row.snapshot)
      const directory = this.runDirectory(snapshot.outputRoot, row)
      this.db
        .prepare("UPDATE runs SET status='running',startedAt=?,owner=?,directory=? WHERE id=?")
        .run(Date.now(), token, directory, row.id)
      return this.runRow(row.id)
    })
  }

  abandoned(token: string): RunRow[] {
    return this.all<RunRow>("SELECT * FROM runs WHERE status='running' AND owner<>?", token)
  }

  runRow(id: string): RunRow {
    const row = this.get<RunRow>("SELECT * FROM runs WHERE id=?", id)
    if (!row) throw missing()
    return row
  }

  captures(runId: string): CaptureRow[] {
    return this.all<CaptureRow>(
      `SELECT id,device,url,status,finalUrl,httpStatus,durationMs,stage,error,
      profile,relative,entryIndex FROM captures WHERE runId=? ORDER BY entryIndex,rowid`,
      runId,
    )
  }

  startCapture(id: string, token: string) {
    this.transaction(() => {
      this.assertLease(token)
      this.db.prepare("UPDATE captures SET status='running' WHERE id=?").run(id)
    })
  }

  private register(runId: string, captureId: string | null, files: ArtifactFile[]) {
    const save = this.db.prepare("INSERT OR REPLACE INTO artifacts VALUES (?,?,?,?,?,?,?,?)")
    for (const file of files) {
      save.run(
        file.id,
        runId,
        captureId,
        file.kind,
        file.name,
        file.bytes,
        file.resources ? JSON.stringify(file.resources) : null,
        file.relative,
      )
    }
  }

  finishCapture(
    runId: string,
    id: string,
    update: CaptureUpdate,
    files: ArtifactFile[],
    token?: string,
  ) {
    this.transaction(() => {
      if (token) this.assertLease(token)
      this.db
        .prepare(
          `UPDATE captures SET status=?,finalUrl=?,httpStatus=?,durationMs=?,stage=?,error=?,profile=? WHERE id=?`,
        )
        .run(
          update.status,
          update.finalUrl,
          update.httpStatus,
          update.durationMs,
          update.stage,
          update.error,
          update.profile ? JSON.stringify(update.profile) : null,
          id,
        )
      this.register(runId, id, files)
    })
  }

  setRunArtifacts(id: string, files: ArtifactFile[]) {
    this.transaction(() => this.register(id, null, files))
  }

  finishRun(id: string, forced?: Status, error?: string, token?: string) {
    return this.transaction(() => {
      if (token && this.lease()?.token !== token) return false
      const row = this.runRow(id)
      const remainder = row.cancel
        ? "cancelled"
        : forced === "interrupted"
          ? "interrupted"
          : "failed"
      this.db
        .prepare(`UPDATE captures SET status=?,error=COALESCE(error,?)
        WHERE runId=? AND status IN ('queued','running')`)
        .run(remainder, error ?? null, id)
      const captures = this.captures(id)
      const all = captures.every(({ status }) => status === "success")
      const any = captures.some(({ status }) => status === "success" || status === "partial")
      const status =
        forced ??
        (row.cancel ? "cancelled" : all && !error ? "success" : any ? "partial" : "failed")
      this.db
        .prepare("UPDATE runs SET status=?, endedAt=?, error=? WHERE id=?")
        .run(status, Date.now(), error ?? null, id)
      this.discardFinishedUrls(row)
      return true
    })
  }

  cancelRun(id: string) {
    this.transaction(() => {
      const row = this.runRow(id)
      const { status } = row
      if (status === "queued") {
        this.db
          .prepare("UPDATE runs SET cancel=1,status='cancelled',endedAt=? WHERE id=?")
          .run(Date.now(), id)
        this.db.prepare("UPDATE captures SET status='cancelled' WHERE runId=?").run(id)
        this.discardFinishedUrls(row)
      } else if (status === "running") {
        this.db.prepare("UPDATE runs SET cancel=1 WHERE id=?").run(id)
      } else {
        throw new HttpError(409, "This capture has already finished.")
      }
    })
  }

  private fileRows(runId: string, captureId: string | null): ArtifactRow[] {
    return this.all<ArtifactRow>(
      "SELECT id,kind,name,bytes,resources,relative FROM artifacts WHERE runId=? AND captureId IS ? ORDER BY kind",
      runId,
      captureId,
    )
  }

  artifact(runId: string, id: string): ArtifactFile {
    const row = this.get<ArtifactRow>(
      "SELECT id,kind,name,bytes,resources,relative FROM artifacts WHERE runId=? AND id=?",
      runId,
      id,
    )
    if (!row) throw missing()
    return { ...publicArtifact(row), relative: row.relative }
  }

  artifactFiles(runId: string): ArtifactFile[] {
    return this.all<ArtifactRow>(
      "SELECT id,kind,name,bytes,resources,relative FROM artifacts WHERE runId=? ORDER BY relative",
      runId,
    ).map((row) => ({ ...publicArtifact(row), relative: row.relative }))
  }

  runDetail(id: string, includePaths = false): RunDetail {
    const row = this.runRow(id)
    const captures = this.captures(id).map((capture) => {
      const result = present(capture, this.fileRows(row.id, capture.id).map(publicArtifact))
      return includePaths && row.directory && result.artifacts.length
        ? { ...result, directory: join(row.directory, capture.relative) }
        : result
    })
    const { name, list, schedule, source, status, createdAt, startedAt, endedAt, firstUrl, error } =
      row
    return {
      id,
      name,
      list,
      schedule,
      source,
      status,
      createdAt,
      startedAt,
      endedAt,
      firstUrl,
      error,
      total: captures.length,
      completed: captures.filter((capture) => !["queued", "running"].includes(capture.status))
        .length,
      durationMs: startedAt && endedAt ? endedAt - startedAt : null,
      captures,
      artifacts: this.fileRows(id, null).map(publicArtifact),
    }
  }

  runs(filter: {
    q?: string
    from?: number
    to?: number
    device?: string
    status?: Status
    source?: string
    sort: "createdAt" | "durationMs" | "status" | "firstUrl"
    ascending: boolean
    page: number
    size: number
  }) {
    const where: string[] = []
    const params: SQLQueryBindings[] = []
    if (filter.q) {
      where.push(
        "EXISTS (SELECT 1 FROM captures c WHERE c.runId=r.id AND instr(lower(c.url),lower(?))>0)",
      )
      params.push(filter.q)
    }
    if (filter.device) {
      where.push("EXISTS (SELECT 1 FROM captures c WHERE c.runId=r.id AND c.device=?)")
      params.push(filter.device)
    }
    for (const [value, predicate] of [
      [filter.status, "r.status=?"],
      [filter.source, "r.source=?"],
      [filter.from, "r.createdAt>=?"],
      [filter.to, "r.createdAt<?"],
    ] as const) {
      if (value === undefined) continue
      where.push(predicate)
      params.push(value)
    }
    const clause = where.length ? `WHERE ${where.join(" AND ")}` : ""
    const total =
      this.get<{ total: number }>(`SELECT count(*) AS total FROM runs r ${clause}`, ...params)
        ?.total ?? 0
    const order = `${filter.sort} ${filter.ascending ? "ASC" : "DESC"} NULLS LAST,r.createdAt DESC,r.id`
    const rows = this.all<Run>(
      `SELECT r.id,r.name,r.list,r.schedule,r.source,r.status,r.createdAt,r.startedAt,
      r.endedAt,r.firstUrl,r.error,(r.endedAt-r.startedAt) AS durationMs,
      (SELECT count(*) FROM captures c WHERE c.runId=r.id) AS total,
      (SELECT count(*) FROM captures c WHERE c.runId=r.id AND c.status NOT IN ('queued','running')) AS completed
      FROM runs r ${clause} ORDER BY ${order} LIMIT ? OFFSET ?`,
      ...params,
      filter.size,
      (filter.page - 1) * filter.size,
    )
    return { rows, total, page: filter.page, size: filter.size }
  }

  overview() {
    const counts = this.all<{ status: Status; total: number }>(
      "SELECT status,count(*) AS total FROM runs GROUP BY status",
    )
    const schedules =
      this.get<{ count: number }>(
        "SELECT count(*) AS count FROM schedules WHERE enabled=1 AND deleted=0",
      )?.count ?? 0
    return { counts, schedules }
  }
}
