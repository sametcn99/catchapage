import { useState } from "react"
import {
  ArrowLeft,
  ArrowRight,
  CalendarClock,
  CirclePlay,
  Pause,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Save,
  Trash2,
} from "lucide-react"
import type { Background, Rule, Schedule, ScheduleItem } from "../model.js"
import {
  type Catalog,
  Empty,
  ErrorBox,
  Link,
  PageTitle,
  api,
  dateTime,
  navigate,
  useAction,
  useData,
} from "./ui.js"

const weekdays = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]
const typeLabels = {
  once: "Once",
  daily: "Daily",
  weekly: "Weekly",
  interval: "Interval",
}
const eventLabels = {
  queued: "Queued",
  missed: "Missed and skipped",
  overlapping: "Skipped because the previous run is active",
}

function ruleText(rule: Rule) {
  if (rule.type === "once") return rule.local.replace("T", " ")
  if (rule.type === "weekly") return `${weekdays[rule.weekday - 1]} · ${rule.time.slice(0, 5)}`
  if (rule.type === "daily") return `Every day · ${rule.time.slice(0, 5)}`
  return `Every ${rule.every} ${rule.unit}${rule.every === 1 ? "" : "s"}`
}

export function Schedules() {
  const schedules = useData<ScheduleItem[]>("/schedules", 2300)
  const background = useData<Background>("/background", 3500)
  const action = useAction()
  function invoke(id: string, operation: "toggle" | "run" | "delete") {
    void action.run(async () => {
      const schedule = schedules.data?.find((entry) => entry.id === id)
      if (!schedule) return
      if (operation === "run") {
        const job = await api<{ id: string }>(`/schedules/${id}/run`, "POST")
        navigate(`/runs/${job.id}`)
      } else if (operation === "delete") {
        if (!window.confirm(`Delete the schedule “${schedule.name}”?`)) return
        await api(`/schedules/${id}`, "DELETE")
      } else {
        const result = await api<{ warning?: string }>(`/schedules/${id}`, "PUT", {
          ...schedule,
          enabled: !schedule.enabled,
        })
        if (result.warning) action.setError(result.warning)
      }
      schedules.refresh()
      background.refresh()
    })
  }
  return (
    <>
      <PageTitle
        title="Schedules"
        action={
          <Link className="button primary" href="/schedules/new">
            <Plus size={17} /> New schedule
          </Link>
        }
      >
        Schedule captures that continue in your user session after you close the web app.
      </PageTitle>
      {background.data && (
        <section className="card helper-card background-card">
          <div className="item-icon">
            <CalendarClock size={20} />
          </div>
          <div>
            <h2>
              Background worker <span className={`service-dot ${background.data.status}`} />
            </h2>
            <p>{background.data.detail}</p>
            {background.data.status === "repair" && <code>{background.data.repair}</code>}
          </div>
          {background.data.status === "repair" && (
            <button
              className="button secondary"
              type="button"
              disabled={action.busy}
              onClick={() =>
                void action.run(async () => {
                  await api("/background/repair", "POST")
                  background.refresh()
                })
              }
            >
              <RefreshCw size={16} /> Register again
            </button>
          )}
        </section>
      )}
      <ErrorBox>{schedules.error || background.error || action.error}</ErrorBox>
      {schedules.data?.length ? (
        <div className="schedule-grid">
          {schedules.data.map((schedule) => (
            <article className="card schedule-card" key={schedule.id}>
              <div className="schedule-head">
                <div className="item-icon">
                  <CalendarClock size={20} />
                </div>
                <div>
                  <h2>{schedule.name}</h2>
                  <p>
                    {typeLabels[schedule.rule.type]} · {ruleText(schedule.rule)}
                  </p>
                </div>
                <span className={`badge ${schedule.enabled ? "success" : "cancelled"}`}>
                  <span />
                  {schedule.enabled ? "Active" : "Paused"}
                </span>
              </div>
              <dl>
                <dt>Next run</dt>
                <dd>{dateTime(schedule.nextAt)}</dd>
                <dt>Time zone</dt>
                <dd>{schedule.timezone}</dd>
              </dl>
              <div className="schedule-actions">
                <button
                  className="button small secondary"
                  type="button"
                  disabled={action.busy}
                  onClick={() => invoke(schedule.id, "run")}
                >
                  <CirclePlay size={16} /> Run now
                </button>
                <button
                  className="icon-button"
                  type="button"
                  title={schedule.enabled ? "Pause" : "Enable"}
                  aria-label={schedule.enabled ? "Pause" : "Enable"}
                  disabled={action.busy}
                  onClick={() => invoke(schedule.id, "toggle")}
                >
                  {schedule.enabled ? <Pause size={17} /> : <Play size={17} />}
                </button>
                <Link
                  className="icon-button"
                  href={`/schedules/${schedule.id}`}
                  aria-label="Edit schedule"
                >
                  <Pencil size={16} />
                </Link>
                <button
                  className="icon-button danger"
                  type="button"
                  aria-label="Delete schedule"
                  disabled={action.busy}
                  onClick={() => invoke(schedule.id, "delete")}
                >
                  <Trash2 size={16} />
                </button>
              </div>
              <details>
                <summary>Trigger history</summary>
                {schedule.history.length ? (
                  <ul className="events">
                    {schedule.history.map((event) => (
                      <li key={event.at}>
                        <span>
                          {dateTime(event.at)}
                          {event.until !== null ? ` – ${dateTime(event.until)}` : ""}
                        </span>
                        {event.runId ? (
                          <Link href={`/runs/${event.runId}`}>
                            {eventLabels[event.status]} <ArrowRight size={13} />
                          </Link>
                        ) : (
                          <strong>{eventLabels[event.status]}</strong>
                        )}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p>No triggers yet.</p>
                )}
              </details>
            </article>
          ))}
        </div>
      ) : (
        schedules.data && (
          <section className="card">
            <Empty
              icon={<CalendarClock />}
              title="No schedules yet"
              href="/schedules/new"
              action="Create schedule"
            >
              Choose a profile and URL list to schedule a capture.
            </Empty>
          </section>
        )
      )}
    </>
  )
}

function initialRule(type: Rule["type"]): Rule {
  if (type === "once") return { type, local: "" }
  if (type === "daily") return { type, time: "09:00" }
  if (type === "weekly") return { type, weekday: 1, time: "09:00" }
  return { type, every: 1, unit: "hour" }
}

function ScheduleForm({ initial, catalog }: { initial?: ScheduleItem; catalog: Catalog }) {
  const action = useAction()
  const [form, setForm] = useState<Schedule>(
    () =>
      initial ?? {
        name: "",
        profileId: catalog.profiles[0]?.id ?? "",
        listId: catalog.lists[0]?.id ?? "",
        enabled: true,
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        rule: initialRule("daily"),
      },
  )
  const [savedId, setSavedId] = useState(initial?.id)
  const update = <K extends keyof Schedule>(key: K, value: Schedule[K]) =>
    setForm({ ...form, [key]: value })
  const rule = form.rule
  return (
    <form
      className="card form form-section"
      onSubmit={(event) => {
        event.preventDefault()
        void action.run(async () => {
          const result = await api<{ schedule: ScheduleItem; warning?: string }>(
            savedId ? `/schedules/${savedId}` : "/schedules",
            savedId ? "PUT" : "POST",
            form,
          )
          if (result.warning) {
            setSavedId(result.schedule.id)
            action.setError(result.warning)
            return
          }
          navigate("/schedules")
        })
      }}
    >
      <label>
        Schedule name
        <input
          required
          maxLength={100}
          value={form.name}
          onChange={(event) => update("name", event.target.value)}
        />
      </label>
      <div className="field-grid">
        <label>
          Capture profile
          <select
            required
            value={form.profileId}
            onChange={(event) => update("profileId", event.target.value)}
          >
            <option value="" disabled>
              Select a profile
            </option>
            {catalog.profiles.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          URL list
          <select
            required
            value={form.listId}
            onChange={(event) => update("listId", event.target.value)}
          >
            <option value="" disabled>
              Select a list
            </option>
            {catalog.lists.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="field-grid">
        <label>
          Frequency
          <select
            value={rule.type}
            onChange={(event) => update("rule", initialRule(event.target.value as Rule["type"]))}
          >
            {Object.entries(typeLabels).map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label>
          Time zone
          <input
            required
            list="timezones"
            value={form.timezone}
            onChange={(event) => update("timezone", event.target.value)}
          />
          <datalist id="timezones">
            {Intl.supportedValuesOf("timeZone").map((zone) => (
              <option key={zone} value={zone} />
            ))}
          </datalist>
        </label>
        {(rule.type === "daily" || rule.type === "weekly") && (
          <label>
            Time
            <input
              type="time"
              required
              value={rule.time}
              onChange={(event) => update("rule", { ...rule, time: event.target.value })}
            />
          </label>
        )}
        {rule.type === "weekly" && (
          <label>
            Day of the week
            <select
              value={rule.weekday}
              onChange={(event) => update("rule", { ...rule, weekday: Number(event.target.value) })}
            >
              {weekdays.map((day, index) => (
                <option key={day} value={index + 1}>
                  {day}
                </option>
              ))}
            </select>
          </label>
        )}
        {rule.type === "once" && (
          <label>
            Local date and time
            <input
              type="datetime-local"
              step={1}
              required
              value={rule.local}
              onChange={(event) => update("rule", { ...rule, local: event.target.value })}
            />
          </label>
        )}
        {rule.type === "interval" && (
          <>
            <label>
              Interval
              <input
                type="number"
                min={1}
                max={1440}
                required
                value={rule.every}
                onChange={(event) => update("rule", { ...rule, every: Number(event.target.value) })}
              />
            </label>
            <label>
              Unit
              <select
                value={rule.unit}
                onChange={(event) =>
                  update("rule", { ...rule, unit: event.target.value as typeof rule.unit })
                }
              >
                <option value="minute">Minutes</option>
                <option value="hour">Hours</option>
              </select>
            </label>
            <label>
              Start time (optional)
              <input
                type="datetime-local"
                step={1}
                value={rule.local ?? ""}
                onChange={(event) =>
                  update("rule", { ...rule, local: event.target.value || undefined })
                }
              />
            </label>
          </>
        )}
      </div>
      <label className="check">
        <input
          type="checkbox"
          checked={form.enabled}
          onChange={(event) => update("enabled", event.target.checked)}
        />{" "}
        Enable on save
      </label>
      <ErrorBox>{action.error}</ErrorBox>
      <div className="form-actions">
        <Link className="button secondary" href="/schedules">
          Cancel
        </Link>
        <button
          className="button primary"
          type="submit"
          disabled={action.busy || !form.profileId || !form.listId}
        >
          <Save size={16} /> Save schedule
        </button>
      </div>
    </form>
  )
}

export function EditSchedule({ id }: { id: string }) {
  const catalog = useData<Catalog>("/catalog")
  const schedules = useData<ScheduleItem[]>("/schedules")
  const initial = schedules.data?.find((entry) => entry.id === id)
  const ready = Boolean(catalog.data?.lists.length && catalog.data?.profiles.length)
  return (
    <>
      <Link className="back-link" href="/schedules">
        <ArrowLeft size={16} /> Schedules
      </Link>
      <PageTitle title={id === "new" ? "New schedule" : "Edit schedule"} />
      <ErrorBox>
        {catalog.error ||
          schedules.error ||
          (id !== "new" && schedules.data && !initial ? "Schedule not found." : "")}
      </ErrorBox>
      {catalog.data && ready && (id === "new" || initial) && (
        <ScheduleForm catalog={catalog.data} initial={initial} />
      )}
      {catalog.data && !ready && (
        <div className="card">
          <Empty
            icon={<CalendarClock />}
            title="A profile and URL list are required"
            href={catalog.data.profiles.length ? "/lists/new" : "/profiles/new"}
            action={catalog.data.profiles.length ? "Create URL list" : "Create profile"}
          />
        </div>
      )}
    </>
  )
}
