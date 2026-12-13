import { type FormEvent, type ReactNode, useMemo, useState } from "react"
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
  type NetworkPolicy,
  type PrivacySettings,
  type UrlList,
  defaultProfile,
  defaultStorage,
  maxListEntries,
  deviceLabels,
  devices,
} from "../model.js"
import {
  BrowserSetup,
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

import { extractUrls, newUrls } from "./bulk-urls.js"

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
  platform,
}: {
  initial: Profile
  descriptors: string[]
  id?: string
  platform?: string
}) {
  const [profile, setProfile] = useState<Profile>(() => structuredClone(initial))
  const initialPolicy = "policy" in initial.network ? initial.network.policy : undefined
  const initialNetwork = "policy" in initial.network ? initial.network.saved : initial.network
  const [access, setAccess] = useState<NetworkPolicy["access"] | "legacy">(
    initialPolicy?.access ?? (id ? "legacy" : "public"),
  )
  const [httpsOnly, setHttpsOnly] = useState(initialPolicy?.httpsOnly ?? true)
  const [isolate, setIsolate] = useState(
    initialPolicy?.access !== "proxy" && Boolean(initialPolicy?.isolate),
  )
  const [targets, setTargets] = useState(
    initialPolicy?.access === "trusted" ? initialPolicy.targets.join("\n") : "",
  )
  const [resolver, setResolver] = useState(
    initialPolicy?.access === "proxy"
      ? initialPolicy.resolver
      : "https://cloudflare-dns.com/dns-query",
  )
  const [checkUrl, setCheckUrl] = useState(
    initialPolicy?.access === "proxy" ? initialPolicy.checkUrl : "",
  )
  const [ports, setPorts] = useState(
    (initialPolicy && initialPolicy.access !== "trusted" ? initialPolicy.ports : undefined)?.join(
      ", ",
    ) ?? "80, 443",
  )
  const [storage, setStorage] = useState(initial.storage ?? defaultStorage)
  const direct = "socksProxy" in initialNetwork ? initialNetwork.direct : initialNetwork
  const [dnsMode, setDnsMode] = useState(direct.dnsMode)
  const [hosts, setHosts] = useState(() =>
    direct.hosts.map(({ from, to }) => `${from} ${to}`).join("\n"),
  )
  const [dns, setDns] = useState(() => direct.dns.join("\n"))
  const [socksProxy, setSocksProxy] = useState(
    initialPolicy?.access === "proxy"
      ? initialPolicy.proxy
      : "socksProxy" in initialNetwork
        ? initialNetwork.socksProxy
        : "",
  )
  const action = useAction()
  const proxyEnabled = access === "proxy" || (access === "legacy" && Boolean(socksProxy.trim()))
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
      const directSettings = {
        dnsMode,
        dns: dns
          .split(/[\n,]+/)
          .map((line) => line.trim())
          .filter(Boolean),
        hosts: mappings,
      }
      const saved = socksProxy.trim()
        ? { socksProxy: socksProxy.trim(), direct: directSettings }
        : directSettings
      const portList = ports
        .split(/[\s,]+/)
        .filter(Boolean)
        .map(Number)
      let policy: NetworkPolicy | undefined
      if (access === "public") policy = { access, httpsOnly, isolate, ports: portList }
      if (access === "trusted")
        policy = {
          access,
          httpsOnly,
          isolate,
          targets: targets
            .split(/\r?\n/)
            .map((line) => line.trim())
            .filter(Boolean),
        }
      if (access === "proxy")
        policy = {
          access,
          httpsOnly,
          proxy: socksProxy.trim(),
          resolver: resolver.trim(),
          checkUrl: checkUrl.trim(),
          ports: portList,
        }
      const payload = {
        ...profile,
        storage,
        network: policy ? { policy, saved } : saved,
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
          <span>Profile name</span>
          <input
            required
            maxLength={100}
            value={profile.name}
            onChange={(event) => setProfile({ ...profile, name: event.target.value })}
          />
        </label>
        <fieldset className="choices">
          <legend className="required-group">Devices to capture</legend>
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
              <span>{title}</span>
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
          Block ads and trackers during captures. Install the verified package in Settings before
          using it in proxy-only mode.
        </small>
        <label>
          <span id="network-policy-label">Network access</span>
          <select
            required
            aria-labelledby="network-policy-label"
            value={access}
            onChange={(event) => setAccess(event.target.value as typeof access)}
          >
            <option value="public">Public internet</option>
            <option value="trusted">Trusted destinations</option>
            <option
              value="proxy"
              disabled={Boolean(platform && platform !== "linux" && access !== "proxy")}
            >
              Proxy-only isolation (Linux)
            </option>
            <option value="legacy">Existing network settings</option>
          </select>
        </label>
        {access === "trusted" && (
          <label>
            <span>Trusted origins</span>
            <textarea
              rows={4}
              required
              value={targets}
              onChange={(event) => setTargets(event.target.value)}
              placeholder="https://example.test"
            />
            <small>
              One HTTP or HTTPS origin per line. Include the port for nonstandard services and add
              any required resource origins.
            </small>
          </label>
        )}
        {access !== "legacy" && (
          <label className="check">
            <input
              type="checkbox"
              checked={httpsOnly}
              onChange={(event) => setHttpsOnly(event.target.checked)}
            />
            Require HTTPS
          </label>
        )}
        {(access === "public" || access === "trusted") && platform === "linux" && (
          <label className="check">
            <input
              type="checkbox"
              checked={isolate}
              onChange={(event) => setIsolate(event.target.checked)}
            />
            Isolate Chromium network and files
          </label>
        )}
        {(access === "public" || access === "proxy") && (
          <label>
            <span>Allowed destination ports</span>
            <input required value={ports} onChange={(event) => setPorts(event.target.value)} />
            <small>Separate port numbers with commas.</small>
          </label>
        )}
        {(access === "legacy" || access === "proxy") && (
          <>
            <label>
              <span>SOCKS5 proxy</span>
              <input
                type="text"
                required={access === "proxy"}
                autoComplete="off"
                spellCheck={false}
                maxLength={500}
                placeholder="socks5://127.0.0.1:1080"
                aria-describedby="socks-proxy-help"
                value={socksProxy}
                onChange={(event) => setSocksProxy(event.target.value)}
              />
            </label>
            <small id="socks-proxy-help">
              Use a trusted SOCKS5 endpoint, ideally through an encrypted tunnel. Proxy-only
              isolation requires Linux user namespaces.
            </small>
          </>
        )}
        {access === "proxy" && (
          <>
            <label>
              <span>DNS-over-HTTPS resolver</span>
              <input
                type="url"
                required
                value={resolver}
                onChange={(event) => setResolver(event.target.value)}
              />
              <small>Enter an HTTPS DNS JSON endpoint reachable through the proxy.</small>
            </label>
            <label>
              Exit IP check URL
              <input
                type="url"
                value={checkUrl}
                onChange={(event) => setCheckUrl(event.target.value)}
              />
              <small>
                Optional HTTPS endpoint you trust. Return a plain IP address or a JSON object with
                an ip field. The run records its result and time.
              </small>
            </label>
          </>
        )}
        <label>
          <span id="profile-dns-label">DNS</span>
          <select
            required={!proxyEnabled}
            aria-labelledby="profile-dns-label"
            disabled={proxyEnabled}
            value={dnsMode}
            onChange={(event) => setDnsMode(event.target.value as typeof dnsMode)}
          >
            <option value="system">System DNS</option>
            <option value="custom">Custom DNS servers</option>
          </select>
        </label>
        {dnsMode === "custom" && (
          <label>
            <span>DNS servers</span>
            <textarea
              required={!proxyEnabled}
              disabled={proxyEnabled}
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
            disabled={proxyEnabled}
            rows={3}
            placeholder="example.test 127.0.0.1"
            value={hosts}
            onChange={(event) => setHosts(event.target.value)}
          />
          <small>Enter a source hostname and destination on each line, separated by a space.</small>
        </label>
      </section>
      <section className="card form-section">
        <h2>Output and retention</h2>
        <label>
          <span>Retention in days</span>
          <input
            type="number"
            min={0}
            max={3650}
            required
            value={storage.retentionDays}
            onChange={(event) =>
              setStorage({ ...storage, retentionDays: event.target.valueAsNumber })
            }
          />
          <small>
            Zero keeps completed runs until you remove their data. Applies to newly queued runs.
          </small>
        </label>
        <label>
          <span>Page artifacts per run (MiB)</span>
          <input
            type="number"
            min={1}
            max={2048}
            required
            value={storage.captureMiB}
            onChange={(event) => setStorage({ ...storage, captureMiB: event.target.valueAsNumber })}
          />
        </label>
        <label>
          <span>Log limit per run (KiB)</span>
          <input
            type="number"
            min={1}
            max={16384}
            required
            value={storage.logKiB}
            onChange={(event) => setStorage({ ...storage, logKiB: event.target.valueAsNumber })}
          />
        </label>
        <label className="check">
          <input
            type="checkbox"
            checked={storage.discardRunUrls}
            onChange={(event) => setStorage({ ...storage, discardRunUrls: event.target.checked })}
          />
          Remove full URLs from completed run snapshots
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
          platform={data.platform}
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
  const extracted = useMemo(() => extractUrls(batch), [batch])
  const pending = useMemo(() => newUrls(extracted, entries), [extracted, entries])
  const available = Math.max(0, maxListEntries - entries.filter((entry) => entry.url.trim()).length)
  const count = Math.min(available, pending.length)
  function addBatch() {
    const urls = pending.slice(0, count)
    let index = 0
    const filled = entries.map((entry) =>
      !entry.url.trim() && index < urls.length ? { ...entry, url: urls[index++] } : entry,
    )
    setEntries([
      ...filled,
      ...urls.slice(index).map((url) => ({
        url,
        readySelector: "",
        hideSelector: "",
        key: crypto.randomUUID(),
      })),
    ])
    setBatch(pending.slice(count).join("\n"))
  }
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
          await api(initial ? `/lists/${initial.id}` : "/lists", initial ? "PUT" : "POST", {
            name,
            entries: list,
          })
          navigate("/lists")
        })
      }}
    >
      <section className="card form-section">
        <h2>Pages</h2>
        <label>
          <span>List name</span>
          <input
            required
            maxLength={100}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        {entries.length !== 1 && <span className="required-group">URLs (at least one)</span>}
        {entries.map((entry, index) => (
          <div className="entry" key={entry.key}>
            <div className="entry-top">
              <label>
                <span>URL {index + 1}</span>
                <input
                  required={entries.length === 1}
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
            placeholder="Paste URLs, Markdown links or text containing links"
            value={batch}
            onChange={(event) => setBatch(event.target.value)}
          />
        </label>
        {batch.trim() && (
          <div className="bulk-actions">
            <small role="status">
              {!extracted.length
                ? "No valid HTTP or HTTPS URLs found."
                : !pending.length
                  ? "All URLs are already in the list."
                  : pending.length > available
                    ? `List limit: ${maxListEntries}. ${pending.length - count} URLs will remain here.`
                    : `${count} new ${count === 1 ? "URL" : "URLs"} found. Add or clear before saving.`}
            </small>
            <button type="button" className="button secondary small" onClick={() => setBatch("")}>
              Clear
            </button>
            <button
              type="button"
              className="button primary small"
              disabled={!count}
              onClick={addBatch}
            >
              <Plus size={16} /> Add{count ? ` (${count})` : ""}
            </button>
          </div>
        )}
      </section>
      <ErrorBox>{action.error}</ErrorBox>
      <div className="form-actions">
        <Link className="button secondary" href="/lists">
          Cancel
        </Link>
        <button className="button primary" type="submit" disabled={action.busy || !!batch.trim()}>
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
        <span>Output directory</span>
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
  const { data, error, refresh } = useData<Catalog>("/catalog")
  return (
    <>
      <PageTitle title="Settings">Manage Catchapage’s local settings.</PageTitle>
      <ErrorBox>{error}</ErrorBox>
      <div className="form settings">
        {data?.browserReady !== undefined && (
          <BrowserSetup ready={data.browserReady} onReady={refresh} />
        )}
        {data && <OutputForm initial={data.settings.outputRoot} />}
        {data && <PrivacyForm initial={data.settings} />}
        <TraySettings />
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
      </div>
    </>
  )
}

const trayMessages = {
  off: "Show a menu bar or notification area icon while Catchapage is running, even after you close the browser tab.",
  starting: "Connecting to the desktop…",
  ready:
    "Use the icon to reopen Catchapage or hide the icon. Closing the tab keeps background tasks running.",
  missing:
    "Waiting for a system tray. Enable a StatusNotifier host in your panel or an AppIndicator extension in GNOME.",
  unavailable:
    "The desktop tray is unavailable. Catchapage will retry automatically. Background jobs can still run.",
}

function TraySettings() {
  type TrayState = { enabled: boolean; status: keyof typeof trayMessages }
  const { data, setData, error, refresh } = useData<TrayState>("/settings/tray", 3000)
  const action = useAction()
  return (
    <section className="card form-section">
      <h2>System tray</h2>
      <label className="check">
        <input
          type="checkbox"
          disabled={!data || action.busy}
          checked={data?.enabled ?? false}
          onChange={(event) => {
            const enabled = event.target.checked
            setData({ enabled, status: enabled ? "starting" : "off" })
            void action.run(async () => {
              try {
                setData(await api<TrayState>("/settings/tray", "PUT", { enabled }))
              } catch (error) {
                setData(data)
                throw error
              } finally {
                refresh()
              }
            })
          }}
        />
        Show Catchapage in the system tray
      </label>
      <small role="status">{data && trayMessages[data.status]}</small>
      <ErrorBox>{error || action.error}</ErrorBox>
    </section>
  )
}

function PrivacyForm({ initial }: { initial: PrivacySettings }) {
  const [settings, setSettings] = useState(initial)
  const [message, setMessage] = useState("")
  const action = useAction()
  return (
    <form
      className="card form-section"
      onSubmit={(event) => {
        event.preventDefault()
        void action.run(async () => {
          await api("/settings/privacy", "PUT", settings)
          setMessage("Security and privacy settings saved.")
        })
      }}
    >
      <h2>Security and privacy</h2>
      <label className="check">
        <input
          type="checkbox"
          checked={settings.automaticUpdates}
          onChange={(event) => setSettings({ ...settings, automaticUpdates: event.target.checked })}
        />{" "}
        Check GitHub for updates automatically
      </label>
      <label className="check">
        <input
          type="checkbox"
          checked={settings.allowExtensionDownload}
          onChange={(event) =>
            setSettings({ ...settings, allowExtensionDownload: event.target.checked })
          }
        />{" "}
        Allow ordinary captures to download uBlock Origin Lite
      </label>
      <div className="field-grid">
        <label>
          <span>Workspace artifact quota (MiB)</span>
          <input
            type="number"
            min={0}
            max={1048576}
            required
            value={settings.diskQuotaMiB}
            onChange={(event) =>
              setSettings({ ...settings, diskQuotaMiB: event.target.valueAsNumber })
            }
          />
          <small>Zero disables the quota. When full, new captures stop saving artifacts.</small>
        </label>
        <label>
          <span>Local session duration (minutes)</span>
          <input
            type="number"
            min={15}
            max={1440}
            required
            value={settings.sessionMinutes}
            onChange={(event) =>
              setSettings({ ...settings, sessionMinutes: event.target.valueAsNumber })
            }
          />
        </label>
      </div>
      <div className="form-actions">
        <button
          className="button secondary"
          type="button"
          disabled={action.busy}
          onClick={() =>
            void action.run(async () => {
              await api("/settings/extension", "POST")
              setMessage("Verified uBlock Origin Lite package is ready.")
            })
          }
        >
          Prepare uBlock Origin Lite
        </button>
        <button className="button primary" type="submit" disabled={action.busy}>
          Save privacy settings
        </button>
      </div>
      <small>The prepare action can contact GitHub using the application’s connection.</small>
      <ErrorBox>{action.error}</ErrorBox>
      {message && <output>{message}</output>}
    </form>
  )
}
