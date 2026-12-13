import {
  ArrowDown,
  ArrowDownToLine,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Camera,
  ChevronLeft,
  ChevronRight,
  CircleStop,
  Clock3,
  Code2,
  ExternalLink,
  FileArchive,
  FileText,
  Image,
  ListFilter,
  Search,
  Shapes,
  ZoomIn,
  ZoomOut,
} from "lucide-react"
import { lazy, Suspense, useEffect, useState } from "react"
import {
  type Artifact,
  type Capture,
  deviceLabels,
  devices,
  type Run,
  type RunDetail,
  statuses,
  statusLabels,
} from "../model.js"
import { ShareScreenshot } from "./share.js"
import {
  api,
  authenticatedFetch,
  BrowserSetup,
  byteSize,
  type Catalog,
  ListPicker,
  LocalPort,
  DownloadLink,
  dateTime,
  deviceIcons,
  duration,
  Empty,
  ErrorBox,
  Link,
  navigate,
  PageTitle,
  StatusBadge,
  useAction,
  useData,
} from "./ui.js"

type RunPage = { rows: Run[]; total: number; page: number; size: number }

export function RunTable({ rows }: { rows: Run[] }) {
  return (
    <div className="table-scroll">
      <table>
        <thead>
          <tr>
            <th>Run</th>
            <th>Status</th>
            <th>Trigger</th>
            <th>Duration</th>
            <th>Date</th>
            <th aria-label="Details" />
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.id}>
              <td>
                <Link href={`/runs/${row.id}`} className="row-name">
                  {row.name}
                </Link>
                <small>
                  {row.list} · {row.firstUrl}
                </small>
              </td>
              <td>
                <StatusBadge status={row.status} />
              </td>
              <td>{row.source === "scheduled" ? "Scheduled" : "Manual"}</td>
              <td>{duration(row.durationMs)}</td>
              <td className="nowrap">{dateTime(row.createdAt)}</td>
              <td>
                <Link
                  className="icon-button"
                  aria-label={`View ${row.name}`}
                  href={`/runs/${row.id}`}
                >
                  <ArrowRight size={16} />
                </Link>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function toMillis(value: string, end = false) {
  const date = new Date(`${value}T00:00:00`)
  if (end) date.setDate(date.getDate() + 1)
  return Number.isFinite(date.getTime()) ? String(date.getTime()) : ""
}

export function Runs({ query }: { query: string }) {
  const params = new URLSearchParams(query)
  const apiParams = new URLSearchParams(query)
  const [search, setSearch] = useState(params.get("q") ?? "")
  for (const key of ["from", "to"]) {
    const value = params.get(key)
    if (value) apiParams.set(key, toMillis(value, key === "to"))
  }
  const fetchPath = `/runs?${apiParams}`
  const { data, error } = useData<RunPage>(fetchPath, 2000)
  const page = Number(params.get("page") ?? 1)
  const sort = params.get("sort") ?? "createdAt"
  const direction = params.get("direction") ?? "desc"
  useEffect(() => {
    setSearch(new URLSearchParams(query).get("q") ?? "")
  }, [query])
  function update(key: string, value: string, replace = false) {
    if (value) params.set(key, value)
    else params.delete(key)
    if (key !== "page") params.delete("page")
    navigate(`/runs${params.size ? `?${params}` : ""}`, replace)
  }
  return (
    <>
      <PageTitle
        title="Runs"
        action={
          <Link className="button primary" href="/capture">
            <Camera size={17} /> New capture
          </Link>
        }
      >
        Browse and filter captures, then download their artifacts.
      </PageTitle>
      <section className="card results-card">
        <div className="run-controls">
          <form
            className="search"
            onSubmit={(event) => {
              event.preventDefault()
              update("q", search)
            }}
          >
            <button type="submit" className="search-submit" aria-label="Search runs">
              <Search size={17} />
            </button>
            <input
              aria-label="Search by URL or hostname"
              placeholder="Search by URL or hostname"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
            {params.has("q") && (
              <button
                type="button"
                className="plain"
                aria-label="Clear search"
                onClick={() => update("q", "")}
              >
                ×
              </button>
            )}
          </form>
          <select
            aria-label="Run status"
            value={params.get("status") ?? ""}
            onChange={(event) => update("status", event.target.value)}
          >
            <option value="">All statuses</option>
            {statuses.map((status) => (
              <option key={status} value={status}>
                {statusLabels[status]}
              </option>
            ))}
          </select>
          <select
            aria-label="Device"
            value={params.get("device") ?? ""}
            onChange={(event) => update("device", event.target.value)}
          >
            <option value="">All devices</option>
            {devices.map((device) => (
              <option key={device} value={device}>
                {deviceLabels[device]}
              </option>
            ))}
          </select>
          <select
            aria-label="Trigger type"
            value={params.get("source") ?? ""}
            onChange={(event) => update("source", event.target.value)}
          >
            <option value="">All triggers</option>
            <option value="manual">Manual</option>
            <option value="scheduled">Scheduled</option>
          </select>
          <div className="date-controls">
            <label>
              From
              <input
                type="date"
                value={params.get("from") ?? ""}
                onChange={(event) => update("from", event.target.value)}
              />
            </label>
            <label>
              To
              <input
                type="date"
                value={params.get("to") ?? ""}
                onChange={(event) => update("to", event.target.value)}
              />
            </label>
          </div>
          <div className="sort-controls">
            <select
              aria-label="Sort by"
              value={sort}
              onChange={(event) => update("sort", event.target.value)}
            >
              <option value="createdAt">Date</option>
              <option value="durationMs">Duration</option>
              <option value="status">Status</option>
              <option value="firstUrl">URL</option>
            </select>
            <button
              className="icon-button"
              type="button"
              aria-label={direction === "desc" ? "Sort ascending" : "Sort descending"}
              onClick={() => update("direction", direction === "desc" ? "asc" : "desc")}
            >
              {direction === "desc" ? <ArrowDown size={17} /> : <ArrowUp size={17} />}
            </button>
          </div>
        </div>
        <ErrorBox>{error}</ErrorBox>
        {data &&
          (data.rows.length ? (
            <RunTable rows={data.rows} />
          ) : (
            <Empty icon={<ListFilter />} title="No matching runs">
              Clear the filters or start a new capture.
            </Empty>
          ))}
        {!data && !error && <p className="loading">Loading runs…</p>}
        <footer className="table-footer">
          <span>{data ? `${data.total} ${data.total === 1 ? "run" : "runs"}` : ""}</span>
          <div>
            {params.size > 0 && (
              <Link className="button small secondary" href="/runs">
                Clear filters
              </Link>
            )}
            <button
              className="icon-button"
              type="button"
              aria-label="Previous page"
              disabled={page <= 1}
              onClick={() => update("page", String(page - 1))}
            >
              <ChevronLeft size={17} />
            </button>
            <span>
              {page} / {Math.max(1, Math.ceil((data?.total ?? 0) / (data?.size ?? 20)))}
            </span>
            <button
              className="icon-button"
              type="button"
              aria-label="Next page"
              disabled={!data || page * data.size >= data.total}
              onClick={() => update("page", String(page + 1))}
            >
              <ChevronRight size={17} />
            </button>
          </div>
        </footer>
      </section>
    </>
  )
}

export function StartCapture() {
  const { data, error, refresh } = useData<Catalog>("/catalog")
  const action = useAction()
  const [profile, setProfile] = useState("")
  const [selection, setSelection] = useState<string[]>()
  const profileId = profile || data?.profiles[0]?.id
  const listIds = selection ?? (data?.lists[0] ? [data.lists[0].id] : [])
  return (
    <>
      <PageTitle title="New capture">Choose a saved profile and one or more URL lists.</PageTitle>
      <ErrorBox>{error || action.error}</ErrorBox>
      {data?.browserReady === false && <BrowserSetup ready={false} onReady={refresh} />}
      <form
        className="card form compact-form"
        onSubmit={(event) => {
          event.preventDefault()
          if (data?.browserReady === false) return
          void action.run(async () => {
            const run = await api<{ id: string }>("/runs", "POST", { profileId, listIds })
            navigate(`/runs/${run.id}`)
          })
        }}
      >
        <label>
          <span>Capture profile</span>
          <select
            required
            value={profileId ?? ""}
            onChange={(event) => setProfile(event.target.value)}
          >
            {!data?.profiles.length && <option value="">Create profile</option>}
            {data?.profiles.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {entry.name}
              </option>
            ))}
          </select>
        </label>
        {!profileId && (
          <Link className="text-link" href="/profiles/new">
            Create capture profile <ArrowRight size={15} />
          </Link>
        )}
        {data?.lists.length ? (
          <ListPicker lists={data.lists} selected={listIds} onChange={setSelection} />
        ) : (
          <Link className="text-link" href="/lists/new">
            Create URL list <ArrowRight size={15} />
          </Link>
        )}
        <div className="form-actions">
          <button
            type="submit"
            className="button primary"
            disabled={action.busy || !profileId || !listIds.length || data?.browserReady === false}
          >
            <Camera size={17} /> Start capture
          </button>
        </div>
      </form>
    </>
  )
}

const HtmlSource = lazy(() => import("./source.js"))

// Captures are untrusted. Apply the policy before any saved markup is parsed.
const previewHeader = `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; form-action 'none'; base-uri 'none'">`

function fitPreview(frame: HTMLIFrameElement | null) {
  if (!frame) return
  const container = frame.parentElement
  const width = Number(frame.width)
  if (!container || !width) return
  const observer = new ResizeObserver(([entry]) => {
    frame.style.zoom = String(Math.min(1, entry.contentRect.width / width))
  })
  observer.observe(container)
  return () => observer.disconnect()
}

export function PreviewPage({ id, fileId }: { id: string; fileId: string }) {
  const { data, error } = useData<RunDetail>(`/runs/${id}`)
  const capture = data?.captures.find((entry) =>
    entry.artifacts.some((file) => file.id === fileId && file.kind === "html"),
  )
  const artifact = capture?.artifacts.find((file) => file.id === fileId)
  if (!artifact)
    return <p className="preview-note">{error || (data ? "HTML file not found." : "Loading…")}</p>
  return (
    <main className="standalone-preview">
      <LocalPort />
      <FilePreview id={id} artifact={artifact} capture={capture} standalone />
    </main>
  )
}

function FilePreview({
  id,
  artifact,
  capture,
  standalone = false,
}: {
  id: string
  artifact: Artifact
  capture?: Capture
  standalone?: boolean
}) {
  const [content, setContent] = useState("")
  const [source, setSource] = useState(false)
  const viewport = capture?.profile?.viewport as { width: number; height: number } | undefined
  const [filter, setFilter] = useState("")
  const [error, setError] = useState("")
  const [zoom, setZoom] = useState(false)
  const [image, setImage] = useState("")
  const [sharing, setSharing] = useState(false)
  const url = `/api/runs/${id}/files/${artifact.id}`
  useEffect(() => {
    if (artifact.kind === "mhtml") return
    const abort = new AbortController()
    let objectUrl = ""
    authenticatedFetch(url, { signal: abort.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error("Could not open the file.")
        if (artifact.kind === "png") {
          const blob = await response.blob()
          if (!abort.signal.aborted) {
            objectUrl = URL.createObjectURL(blob)
            setImage(objectUrl)
          }
        } else {
          setContent(await response.text())
        }
      })
      .catch((error) => {
        if (!abort.signal.aborted) setError(error.message)
      })
    return () => {
      abort.abort()
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [url, artifact.kind])
  const lines = filter
    ? content
        .split("\n")
        .filter((line) => line.toLowerCase().includes(filter.toLowerCase()))
        .join("\n")
    : content
  return (
    <div className="preview">
      <div className="preview-bar">
        <div>
          <strong>{artifact.name}</strong>
          <small>{byteSize(artifact.bytes)}</small>
        </div>
        <div>
          {artifact.kind === "png" && (
            <button
              className="icon-button"
              type="button"
              aria-label={zoom ? "Zoom out" : "Zoom in"}
              onClick={() => setZoom(!zoom)}
            >
              {zoom ? <ZoomOut size={18} /> : <ZoomIn size={18} />}
            </button>
          )}
          {artifact.kind === "png" && image && (
            <button
              className="button secondary small"
              type="button"
              aria-expanded={sharing}
              onClick={() => setSharing(!sharing)}
            >
              Prepare for sharing
            </button>
          )}
          {artifact.kind === "html" && (
            <>
              <button
                type="button"
                className={`button secondary small ${!source ? "selected" : ""}`}
                aria-pressed={!source}
                onClick={() => setSource(false)}
              >
                Preview
              </button>
              <button
                type="button"
                className={`button secondary small ${source ? "selected" : ""}`}
                aria-pressed={source}
                onClick={() => setSource(true)}
              >
                Source
              </button>
              {!standalone && (
                <button
                  className="button secondary small"
                  type="button"
                  onClick={() => window.open(`/preview/${id}/${artifact.id}`, "_blank")}
                >
                  <ExternalLink size={15} />
                  Open in new tab
                </button>
              )}
            </>
          )}
          <DownloadLink className="button secondary small" path={url}>
            <ArrowDownToLine size={16} /> Download
          </DownloadLink>
        </div>
      </div>
      <ErrorBox>{error}</ErrorBox>
      {artifact.kind === "png" ? (
        sharing ? (
          <ShareScreenshot image={image} />
        ) : (
          <div className={`image-preview ${zoom ? "zoom" : ""}`}>
            {image && <img alt="Full-page screenshot" src={image} />}
          </div>
        )
      ) : artifact.kind === "html" ? (
        !content ? (
          !error && <p className="preview-note">Loading HTML…</p>
        ) : source ? (
          <Suspense fallback={<pre>{content}</pre>}>
            <HtmlSource content={content} />
          </Suspense>
        ) : (
          <>
            <p className="preview-note">
              {viewport && `${viewport.width} × ${viewport.height} · `}Static preview. Scripts and
              external resources are blocked.
            </p>
            <div className="html-preview">
              <iframe
                ref={fitPreview}
                title="Captured HTML"
                sandbox=""
                referrerPolicy="no-referrer"
                width={viewport?.width ?? "100%"}
                height={viewport?.height ?? 690}
                srcDoc={previewHeader + content}
              />
            </div>
          </>
        )
      ) : artifact.kind === "mhtml" ? (
        <div className="archive-preview">
          <p>Download the MHTML file to open it offline in a Chromium-based browser.</p>
          <ul>
            {artifact.resources?.map((resource) => (
              <li key={resource}>{resource}</li>
            ))}
          </ul>
        </div>
      ) : (
        <>
          {artifact.kind === "log" && (
            <input
              className="log-search"
              aria-label="Search logs"
              placeholder="Search logs"
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
            />
          )}
          <pre>{lines || (filter ? "No matching lines." : "Loading file…")}</pre>
        </>
      )}
    </div>
  )
}

const fileIcon = { png: Image, html: Code2, mhtml: FileArchive, log: FileText, manifest: FileText }
const fileLabel = { png: "PNG", html: "HTML", mhtml: "MHTML", log: "Log", manifest: "Manifest" }

export function RunView({ id }: { id: string }) {
  const { data, error, refresh } = useData<RunDetail>(`/runs/${id}`, 1200)
  const action = useAction()
  const [selected, setSelected] = useState("")
  const [fileId, setFile] = useState("")
  const [runFileId, setRunFile] = useState("")
  const runFile = data?.artifacts.find((entry) => entry.id === runFileId)
  const capture =
    data?.captures.find((entry) => entry.id === selected) ??
    data?.captures.find((entry) => entry.artifacts.length) ??
    data?.captures[0]
  const verifiedExit = capture?.profile?.verifiedExit as { ip?: string; at?: string } | undefined
  const file =
    capture?.artifacts.find((entry) => entry.id === fileId) ??
    capture?.artifacts.find((entry) => entry.kind === "png") ??
    capture?.artifacts[0]
  const active = data?.status === "running" || data?.status === "queued"
  const fileTabs = (
    artifacts: Artifact[],
    selectedFile: Artifact | undefined,
    selectFile: (key: string) => void,
  ) =>
    artifacts.map((artifact) => {
      const Icon = fileIcon[artifact.kind]
      return (
        <button
          key={artifact.id}
          className={`button small secondary ${selectedFile?.id === artifact.id ? "selected" : ""}`}
          type="button"
          aria-pressed={selectedFile?.id === artifact.id}
          onClick={() => selectFile(artifact.id)}
        >
          <Icon size={15} />
          {fileLabel[artifact.kind]}
        </button>
      )
    })
  return (
    <>
      <Link className="back-link" href="/runs">
        <ArrowLeft size={16} /> Runs
      </Link>
      <PageTitle
        title={data?.name ?? "Capture details"}
        action={
          active ? (
            <button
              className="button secondary"
              type="button"
              disabled={action.busy}
              onClick={() =>
                void action.run(async () => {
                  await api(`/runs/${id}/cancel`, "POST")
                  refresh()
                })
              }
            >
              <CircleStop size={17} /> Cancel capture
            </button>
          ) : data &&
            (data.artifacts.length || data.captures.some((entry) => entry.artifacts.length)) ? (
            <DownloadLink className="button primary" path={`/api/runs/${id}/bundle`}>
              <ArrowDownToLine size={17} /> Download all
            </DownloadLink>
          ) : undefined
        }
      >
        {data ? `${data.list} · ${dateTime(data.createdAt)}` : "Device results and files"}
      </PageTitle>
      <ErrorBox>{error || action.error || data?.error}</ErrorBox>
      {data && (
        <>
          <div className="card run-summary">
            <StatusBadge status={data.status} />
            <span>
              <Shapes size={16} /> {data.completed} / {data.total} device captures
            </span>
            <span>
              <Clock3 size={16} /> {duration(data.durationMs)}
            </span>
            {!active && (
              <button
                type="button"
                className="button secondary small"
                disabled={action.busy}
                onClick={() => {
                  if (!window.confirm("Permanently delete this run and its files?")) return
                  void action.run(async () => {
                    await api(`/runs/${id}`, "DELETE")
                    navigate("/runs")
                  })
                }}
              >
                Delete run
              </button>
            )}
            {active && (
              <progress aria-label="Capture progress" value={data.completed} max={data.total} />
            )}
          </div>
          {data.artifacts.length > 0 && (
            <section className="card run-files" aria-label="Run files">
              <div className="detail-header">
                <div>
                  <h2>Run files</h2>
                  <p>Includes all URLs and devices in this run.</p>
                </div>
                <div className="file-tabs">
                  {fileTabs(data.artifacts, runFile, setRunFile)}
                  {runFile && (
                    <button
                      type="button"
                      className="button secondary small"
                      onClick={() => setRunFile("")}
                    >
                      Collapse
                    </button>
                  )}
                </div>
              </div>
              {runFile && <FilePreview key={runFile.id} id={id} artifact={runFile} />}
            </section>
          )}
          <div className="run-layout">
            <section className="card variants">
              <h2>Device results</h2>
              {data.captures.map((entry: Capture) => {
                const Icon = deviceIcons[entry.device]
                return (
                  <button
                    key={entry.id}
                    type="button"
                    aria-pressed={entry.id === capture?.id}
                    className={`variant ${entry.id === capture?.id ? "selected" : ""}`}
                    onClick={() => {
                      setSelected(entry.id)
                      setFile("")
                    }}
                  >
                    <Icon size={18} />
                    <span>
                      <strong>{deviceLabels[entry.device]}</strong>
                      <small>{entry.url}</small>
                    </span>
                    <StatusBadge status={entry.status} />
                  </button>
                )
              })}
            </section>
            <section className="card detail-card">
              {capture && (
                <div className="detail-header">
                  <div>
                    <h2>{deviceLabels[capture.device]}</h2>
                    <p>{capture.finalUrl || capture.url}</p>
                    {capture.directory && (
                      <p className="capture-folder">
                        Saved in <code>{capture.directory}</code>
                      </p>
                    )}
                    {verifiedExit?.ip && verifiedExit.at && (
                      <small>
                        Verified proxy exit {verifiedExit.ip} ·{" "}
                        {dateTime(Date.parse(verifiedExit.at))}
                      </small>
                    )}
                  </div>
                  <div className="file-tabs">{fileTabs(capture.artifacts, file, setFile)}</div>
                </div>
              )}
              {capture?.error && <ErrorBox>{capture.error}</ErrorBox>}
              {file ? (
                <FilePreview key={file.id} id={id} artifact={file} capture={capture} />
              ) : (
                <Empty
                  icon={<Image />}
                  title={active ? "Preparing capture" : "No artifacts for this device"}
                />
              )}
              {capture?.profile && (
                <details className="profile-details">
                  <summary>Applied device settings</summary>
                  <pre>{JSON.stringify(capture.profile, null, 2)}</pre>
                </details>
              )}
            </section>
          </div>
        </>
      )}
    </>
  )
}
