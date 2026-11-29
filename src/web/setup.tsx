import { type FormEvent, type ReactNode, useState } from "react"
import {
  ArrowLeft,
  ArrowRight,
  CalendarClock,
  FolderOpen,
  Globe2,
  Pencil,
  Plus,
  Save,
  SlidersHorizontal,
  Trash2,
} from "lucide-react"
import {
  type Device,
  type DeviceOptions,
  type Entity,
  type Profile,
  type UrlList,
  defaultProfile,
  deviceLabels,
  devices,
} from "../model.js"
import {
  type Catalog,
  Empty,
  ErrorBox,
  Link,
  PageTitle,
  api,
  deviceIcons,
  navigate,
  useAction,
  useData,
} from "./ui.js"

function Remove({
  label,
  endpoint,
  onComplete,
}: {
  label: string
  endpoint: string
  onComplete: () => void
}) {
  const { busy, error, run } = useAction()
  return (
    <>
      <button
        className="icon-button danger"
        type="button"
        aria-label={`Delete ${label}`}
        disabled={busy}
        onClick={() => {
          if (window.confirm(`Delete “${label}”?`))
            void run(async () => {
              await api(endpoint, "DELETE")
              onComplete()
            })
        }}
      >
        <Trash2 size={17} />
      </button>
      <ErrorBox>{error}</ErrorBox>
    </>
  )
}

export function SetupList({ kind }: { kind: "profiles" | "lists" }) {
  const { data, error, refresh } = useData<Catalog>("/catalog")
  const isProfile = kind === "profiles"
  const entries = data?.[kind] ?? []
  const Icon = isProfile ? SlidersHorizontal : Globe2
  return (
    <>
      <PageTitle
        title={isProfile ? "Capture profiles" : "URL lists"}
        action={
          <Link className="button primary" href={`/${kind}/new`}>
            <Plus size={17} />
            {isProfile ? "New profile" : "New URL list"}
          </Link>
        }
      >
        {isProfile
          ? "Save devices, timing, and archive options in a reusable profile."
          : "Group pages and set page-specific readiness conditions."}
      </PageTitle>
      <ErrorBox>{error}</ErrorBox>
      <section className="card">
        {entries.length ? (
          <ul className="record-list">
            {entries.map((entry) => (
              <li key={entry.id}>
                <div className="item-icon">
                  <Icon size={20} />
                </div>
                <div className="record-main">
                  <Link className="row-name" href={`/${kind}/${entry.id}`}>
                    {entry.name}
                  </Link>
                  <small>
                    {"devices" in entry
                      ? entry.devices.map((device) => deviceLabels[device]).join(" · ")
                      : `${entry.entries.length} URL`}
                  </small>
                </div>
                <div className="record-actions">
                  <Link
                    className="icon-button"
                    aria-label={`Edit ${entry.name}`}
                    href={`/${kind}/${entry.id}`}
                  >
                    <Pencil size={16} />
                  </Link>
                  <Remove
                    label={entry.name}
                    endpoint={`/${kind}/${entry.id}`}
                    onComplete={refresh}
                  />
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <Empty
            icon={<Icon />}
            title={isProfile ? "No capture profiles yet" : "No URL lists yet"}
            href={`/${kind}/new`}
            action={isProfile ? "Create profile" : "Create URL list"}
          >
            {isProfile
              ? "A profile saves device and browser settings you can reuse across captures."
              : "Add pages to a list to capture them together."}
          </Empty>
        )}
      </section>
    </>
  )
}

const numericFields = [
  ["width", "Viewport width"],
  ["height", "Viewport height"],
  ["screenWidth", "Screen width"],
  ["screenHeight", "Screen height"],
  ["scale", "Device scale factor"],
] as const
const timingFields = [
  ["concurrency", "Concurrent browser contexts", 1, 12],
  ["navigationMs", "Navigation timeout (ms)", 100, 120000],
  ["readyMs", "Readiness timeout (ms)", 0, 120000],
  ["settleMs", "Final wait (ms)", 0, 30000],
  ["totalMs", "Total time per capture (ms)", 1000, 300000],
  ["retries", "Retry attempts", 0, 4],
] as const

function DeviceForm({
  device,
  value,
  descriptors,
  onChange,
}: {
  device: Device
  value: DeviceOptions
  descriptors: string[]
  onChange: (value: DeviceOptions) => void
}) {
  const Icon = deviceIcons[device]
  function change<K extends keyof DeviceOptions>(key: K, input: DeviceOptions[K]) {
    onChange({ ...value, [key]: input })
  }
  return (
    <details className="device-form">
      <summary>
        <Icon size={18} /> {deviceLabels[device]} settings
      </summary>
      <div className="field-grid three">
        <label>
          Playwright device preset
          <input
            list="available-devices"
            placeholder="Default preset"
            value={value.descriptor}
            onChange={(event) => change("descriptor", event.target.value)}
          />
        </label>
        {numericFields.map(([field, label]) => (
          <label key={field}>
            {label}
            <input
              type="number"
              min={field === "scale" ? "0.25" : 1}
              max={field === "scale" ? 5 : 10000}
              step={field === "scale" ? "any" : 1}
              placeholder="Preset default"
              value={value[field] ?? ""}
              onChange={(event) =>
                change(field, event.target.value ? Number(event.target.value) : undefined)
              }
            />
          </label>
        ))}
        <label>
          Language
          <input
            placeholder="en-US"
            value={value.locale ?? ""}
            onChange={(event) => change("locale", event.target.value || undefined)}
          />
        </label>
        <label>
          Time zone
          <input
            placeholder="Europe/Istanbul"
            value={value.timezone ?? ""}
            onChange={(event) => change("timezone", event.target.value || undefined)}
          />
        </label>
        <label>
          Captured page color preference
          <select
            value={value.colorScheme ?? ""}
            onChange={(event) =>
              change(
                "colorScheme",
                (event.target.value || undefined) as DeviceOptions["colorScheme"],
              )
            }
          >
            <option value="">Browser default</option>
            <option value="light">Light</option>
            <option value="dark">Dark</option>
            <option value="no-preference">No preference</option>
          </select>
        </label>
        <label className="full">
          User-agent
          <input
            placeholder="Preset default"
            value={value.userAgent ?? ""}
            onChange={(event) => change("userAgent", event.target.value || undefined)}
          />
        </label>
      </div>
      {device === "desktop" && (
        <datalist id="available-devices">
          {descriptors.map((descriptor) => (
            <option key={descriptor} value={descriptor} />
          ))}
        </datalist>
      )}
    </details>
  )
}

function ProfileForm({
  initial,
  descriptors,
  id,
}: {
  initial: Profile
  descriptors: string[]
  id?: string
}) {
  const [profile, setProfile] = useState<Profile>(() => structuredClone(initial))
  const [hosts, setHosts] = useState(() =>
    initial.network.hosts.map(({ from, to }) => `${from} ${to}`).join("\n"),
  )
  const [dns, setDns] = useState(() => initial.network.dns.join("\n"))
  const action = useAction()
  function save(event: FormEvent) {
    event.preventDefault()
    void action.run(async () => {
      const hostRows = hosts
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
      const mappings = hostRows.map((row, index) => {
        const parts = row.split(/\s+/)
        if (parts.length !== 2)
          throw new Error(`Enter a source and destination on host mapping line ${index + 1}.`)
        return { from: parts[0], to: parts[1] }
      })
      const payload = {
        ...profile,
        network: {
          ...profile.network,
          dns: dns
            .split(/[\n,]+/)
            .map((line) => line.trim())
            .filter(Boolean),
          hosts: mappings,
        },
      }
      await api(id ? `/profiles/${id}` : "/profiles", id ? "PUT" : "POST", payload)
      navigate("/profiles")
    })
  }
  return (
    <form className="form" onSubmit={save}>
      <section className="card form-section">
        <h2>Profile and devices</h2>
        <label>
          Profile name
          <input
            required
            maxLength={100}
            value={profile.name}
            onChange={(event) => setProfile({ ...profile, name: event.target.value })}
          />
        </label>
        <fieldset className="choices">
          <legend>Devices to capture</legend>
          {devices.map((device) => {
            const Icon = deviceIcons[device]
            return (
              <label key={device}>
                <input
                  type="checkbox"
                  checked={profile.devices.includes(device)}
                  onChange={(event) =>
                    setProfile({
                      ...profile,
                      devices: event.target.checked
                        ? [...profile.devices, device]
                        : profile.devices.filter((entry) => entry !== device),
                    })
                  }
                />
                <Icon size={17} /> {deviceLabels[device]}
              </label>
            )
          })}
        </fieldset>
        {devices.map((device) => (
          <DeviceForm
            key={device}
            device={device}
            value={profile.options[device]}
            descriptors={descriptors}
            onChange={(value) =>
              setProfile({ ...profile, options: { ...profile.options, [device]: value } })
            }
          />
        ))}
      </section>
      <section className="card form-section">
        <h2>Timing and artifacts</h2>
        <div className="field-grid three">
          {timingFields.map(([key, title, min, max]) => (
            <label key={key}>
              {title}
              <input
                type="number"
                required
                min={min}
                max={max}
                value={profile.capture[key]}
                onChange={(event) =>
                  setProfile({
                    ...profile,
                    capture: { ...profile.capture, [key]: Number(event.target.value) },
                  })
                }
              />
            </label>
          ))}
        </div>
        <label className="check">
          <input
            type="checkbox"
            checked={profile.capture.archive}
            onChange={(event) =>
              setProfile({
                ...profile,
                capture: { ...profile.capture, archive: event.target.checked },
              })
            }
          />
          Create offline MHTML archives
        </label>
        <label className="check">
          <input
            type="checkbox"
            checked={profile.capture.pageLogs}
            onChange={(event) =>
              setProfile({
                ...profile,
                capture: { ...profile.capture, pageLogs: event.target.checked },
              })
            }
          />
          Record page console messages and JavaScript errors
        </label>
      </section>
      <section className="card form-section">
        <h2>Advanced network</h2>
        <label className="check">
          <input
            type="checkbox"
            aria-describedby="content-blocking-help"
            checked={profile.capture.contentBlocking ?? false}
            onChange={(event) =>
              setProfile({
                ...profile,
                capture: { ...profile.capture, contentBlocking: event.target.checked },
              })
            }
          />
          Use uBlock Origin Lite
        </label>
        <small id="content-blocking-help">
          Block ads and trackers during manual and scheduled captures. The first enabled capture
          downloads the extension. Chromium allows up to 50 filter lists.
        </small>
        <label>
          DNS
          <select
            value={profile.network.dnsMode}
            onChange={(event) =>
              setProfile({
                ...profile,
                network: {
                  ...profile.network,
                  dnsMode: event.target.value as Profile["network"]["dnsMode"],
                },
              })
            }
          >
            <option value="system">System DNS</option>
            <option value="custom">Custom DNS servers</option>
          </select>
        </label>
        {profile.network.dnsMode === "custom" && (
          <label>
            DNS servers
            <textarea
              rows={3}
              placeholder={"192.0.2.1\n2001:db8::1"}
              value={dns}
              onChange={(event) => setDns(event.target.value)}
            />
          </label>
        )}
        <label>
          Host mappings
          <textarea
            rows={3}
            placeholder="example.test 127.0.0.1"
            value={hosts}
            onChange={(event) => setHosts(event.target.value)}
          />
          <small>Enter a source hostname and destination on each line, separated by a space.</small>
        </label>
      </section>
      <ErrorBox>{action.error}</ErrorBox>
      <div className="form-actions">
        <Link className="button secondary" href="/profiles">
          Cancel
        </Link>
        <button
          type="submit"
          className="button primary"
          disabled={action.busy || !profile.devices.length}
        >
          <Save size={16} /> Save profile
        </button>
      </div>
    </form>
  )
}

export function EditProfile({ id }: { id: string }) {
  const { data, error } = useData<Catalog>("/catalog")
  const profile = id === "new" ? defaultProfile : data?.profiles.find((entry) => entry.id === id)
  return (
    <>
      <Link className="back-link" href="/profiles">
        <ArrowLeft size={16} /> Capture profiles
      </Link>
      <PageTitle title={id === "new" ? "New capture profile" : "Edit profile"} />
      <ErrorBox>{error || (data && !profile ? "Profile not found." : "")}</ErrorBox>
      {data && profile && (
        <ProfileForm
          initial={profile}
          descriptors={data.descriptors}
          id={id === "new" ? undefined : id}
        />
      )}
    </>
  )
}

function ListForm({ initial }: { initial?: Entity<UrlList> }) {
  const [name, setName] = useState(initial?.name ?? "")
  const [entries, setEntries] = useState(() =>
    (initial?.entries ?? [{ url: "", readySelector: "", hideSelector: "" }]).map((entry) => ({
      ...entry,
      key: crypto.randomUUID(),
    })),
  )
  const [batch, setBatch] = useState("")
  const action = useAction()
  return (
    <form
      className="form"
      onSubmit={(event) => {
        event.preventDefault()
        void action.run(async () => {
          const list = entries
            .filter(({ url }) => url.trim())
            .map(({ key: _key, ...entry }) => entry)
          const pasted = batch
            .split(/\r?\n/)
            .map((url) => url.trim())
            .filter(Boolean)
            .map((url) => ({ url, readySelector: "", hideSelector: "" }))
          await api(initial ? `/lists/${initial.id}` : "/lists", initial ? "PUT" : "POST", {
            name,
            entries: [...list, ...pasted],
          })
          navigate("/lists")
        })
      }}
    >
      <section className="card form-section">
        <h2>Pages</h2>
        <label>
          List name
          <input
            required
            maxLength={100}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        {entries.map((entry, index) => (
          <div className="entry" key={entry.key}>
            <div className="entry-top">
              <label>
                URL {index + 1}
                <input
                  value={entry.url}
                  placeholder="https://example.com"
                  onChange={(event) =>
                    setEntries(
                      entries.map((item) =>
                        item.key === entry.key ? { ...item, url: event.target.value } : item,
                      ),
                    )
                  }
                />
              </label>
              <button
                type="button"
                className="icon-button danger"
                aria-label={`Remove URL ${index + 1}`}
                onClick={() => setEntries(entries.filter((item) => item.key !== entry.key))}
              >
                <Trash2 size={17} />
              </button>
            </div>
            <details>
              <summary>Page-specific readiness</summary>
              <div className="field-grid">
                <label>
                  Selector to wait for
                  <input
                    placeholder="main .ready"
                    value={entry.readySelector}
                    onChange={(event) =>
                      setEntries(
                        entries.map((item) =>
                          item.key === entry.key
                            ? { ...item, readySelector: event.target.value }
                            : item,
                        ),
                      )
                    }
                  />
                </label>
                <label>
                  Selector to wait until hidden
                  <input
                    placeholder=".loading"
                    value={entry.hideSelector}
                    onChange={(event) =>
                      setEntries(
                        entries.map((item) =>
                          item.key === entry.key
                            ? { ...item, hideSelector: event.target.value }
                            : item,
                        ),
                      )
                    }
                  />
                </label>
              </div>
            </details>
          </div>
        ))}
        <button
          type="button"
          className="button secondary fit"
          onClick={() =>
            setEntries([
              ...entries,
              { url: "", readySelector: "", hideSelector: "", key: crypto.randomUUID() },
            ])
          }
        >
          <Plus size={16} /> Add URL
        </button>
        <label>
          Paste URLs in bulk
          <textarea
            rows={4}
            placeholder="One URL per line"
            value={batch}
            onChange={(event) => setBatch(event.target.value)}
          />
        </label>
      </section>
      <ErrorBox>{action.error}</ErrorBox>
      <div className="form-actions">
        <Link className="button secondary" href="/lists">
          Cancel
        </Link>
        <button className="button primary" type="submit" disabled={action.busy}>
          <Save size={16} /> Save list
        </button>
      </div>
    </form>
  )
}

export function EditList({ id }: { id: string }) {
  const { data, error } = useData<Catalog>("/catalog")
  const initial = data?.lists.find((entry) => entry.id === id)
  return (
    <>
      <Link className="back-link" href="/lists">
        <ArrowLeft size={16} /> URL lists
      </Link>
      <PageTitle title={id === "new" ? "New URL list" : "Edit list"} />
      <ErrorBox>{error || (data && id !== "new" && !initial ? "List not found." : "")}</ErrorBox>
      {(id === "new" || initial) && <ListForm initial={initial} />}
    </>
  )
}

function OutputForm({ initial }: { initial: string }) {
  const [value, setValue] = useState(initial)
  const [saved, setSaved] = useState(false)
  const action = useAction()
  return (
    <form
      className="card form form-section"
      onSubmit={(event) => {
        event.preventDefault()
        void action.run(async () => {
          const result = await api<{ outputRoot: string }>("/settings", "PUT", {
            outputRoot: value,
          })
          setValue(result.outputRoot)
          setSaved(true)
        })
      }}
    >
      <h2>
        <FolderOpen size={20} /> Output folder
      </h2>
      <label>
        Output directory
        <input
          required
          value={value}
          onChange={(event) => {
            setValue(event.target.value)
            setSaved(false)
          }}
        />
        <small>New captures are saved in this folder.</small>
      </label>
      <ErrorBox>{action.error}</ErrorBox>
      {saved && (
        <p className="success-text" role="status">
          Settings saved.
        </p>
      )}
      <div className="form-actions">
        <button className="button primary" type="submit" disabled={action.busy}>
          <Save size={16} /> Save settings
        </button>
      </div>
    </form>
  )
}

export function SettingsPage({ updates }: { updates: ReactNode }) {
  const { data, error } = useData<Catalog>("/catalog")
  return (
    <>
      <PageTitle title="Settings">Manage Catchapage’s local settings.</PageTitle>
      <ErrorBox>{error}</ErrorBox>
      {data && <OutputForm initial={data.settings.outputRoot} />}
      {updates}
      <section className="card helper-card">
        <div className="item-icon">
          <CalendarClock size={20} />
        </div>
        <div>
          <h2>Background worker</h2>
          <p>View worker status and manage the user-session registration from Schedules.</p>
        </div>
        <Link href="/schedules" className="button secondary">
          Schedules <ArrowRight size={16} />
        </Link>
      </section>
    </>
  )
}
