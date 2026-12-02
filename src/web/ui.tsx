import { type AnchorHTMLAttributes, type ReactNode, useEffect, useState } from "react"
import { ArrowRight, CircleAlert, Monitor, Smartphone, Tablet } from "lucide-react"
import {
  type Device,
  type Entity,
  type Profile,
  type Settings,
  type Status,
  type UrlList,
  statusLabels,
} from "../model.js"

export type Catalog = {
  profiles: Entity<Profile>[]
  lists: Entity<UrlList>[]
  settings: Settings
  descriptors: string[]
  platform?: string
  browserReady?: boolean
}

export function BrowserSetup({ ready, onReady }: { ready: boolean; onReady: () => void }) {
  const action = useAction()
  return (
    <section className="card form-section">
      <h2>Capture browser</h2>
      <p>{ready ? "Chromium is installed." : "Download Chromium once to capture pages."}</p>
      <div className="form-actions">
        <button
          type="button"
          className="button secondary"
          disabled={action.busy}
          onClick={() =>
            void action.run(async () => {
              await api("/settings/browser", "POST")
              onReady()
            })
          }
        >
          {action.busy
            ? "Installing Chromium…"
            : ready
              ? "Check Chromium installation"
              : "Install Chromium"}
        </button>
      </div>
      <ErrorBox>{action.error}</ErrorBox>
    </section>
  )
}

const sessionKey = "catchapage-session"

export function setSession(token: string) {
  sessionStorage.setItem(sessionKey, token)
}

export function authenticatedFetch(path: string, options?: RequestInit) {
  const headers = new Headers(options?.headers)
  const token = sessionStorage.getItem(sessionKey)
  if (token) headers.set("Authorization", `Bearer ${token}`)
  return fetch(path, { ...options, headers, cache: "no-store", credentials: "omit" })
}

export function DownloadLink({
  path,
  className,
  children,
}: {
  path: string
  className: string
  children: ReactNode
}) {
  const action = useAction()
  return (
    <>
      <a
        href={path}
        className={className}
        onClick={(event) => {
          event.preventDefault()
          if (action.busy) return
          void action.run(async () => {
            const { url } = await api<{ url: string }>("/download-ticket", "POST", { path })
            const anchor = document.createElement("a")
            anchor.href = url
            anchor.download = ""
            anchor.click()
          })
        }}
      >
        {children}
      </a>
      <ErrorBox>{action.error}</ErrorBox>
    </>
  )
}

export async function api<T>(
  path: string,
  method = "GET",
  value?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  const response = await authenticatedFetch(`/api${path}`, {
    method,
    signal,
    cache: "no-store",
    ...(value === undefined
      ? {}
      : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(value) }),
  })
  const result = await response.json()
  if (!response.ok) throw new Error(result.error ?? "The request failed.")
  return result as T
}

export function useData<T>(path: string, interval = 0) {
  const [revision, setRevision] = useState(0)
  const [data, setData] = useState<T>()
  const [error, setError] = useState("")
  // biome-ignore lint/correctness/useExhaustiveDependencies: Revision allows a manual reload of the same URL.
  useEffect(() => {
    const abort = new AbortController()
    let timer: number | undefined
    async function update() {
      try {
        const value = await api<T>(path, "GET", undefined, abort.signal)
        if (!abort.signal.aborted) {
          setData(value)
          setError("")
        }
      } catch (error) {
        if (!abort.signal.aborted) setError(String((error as Error).message))
      } finally {
        if (interval && !abort.signal.aborted) timer = window.setTimeout(update, interval)
      }
    }
    void update()
    return () => {
      abort.abort()
      window.clearTimeout(timer)
    }
  }, [path, interval, revision])
  return { data, error, refresh: () => setRevision((value) => value + 1) }
}

export function navigate(path: string, replace = false) {
  if (replace) window.history.replaceState({}, "", path)
  else window.history.pushState({}, "", path)
  window.dispatchEvent(new PopStateEvent("popstate"))
}

export function useRoute() {
  const [route, setRoute] = useState({ path: location.pathname, query: location.search })
  useEffect(() => {
    const update = () => setRoute({ path: location.pathname, query: location.search })
    window.addEventListener("popstate", update)
    return () => window.removeEventListener("popstate", update)
  }, [])
  return route
}

export function Link({
  href,
  children,
  onClick,
  ...props
}: AnchorHTMLAttributes<HTMLAnchorElement>) {
  return (
    <a
      {...props}
      href={href}
      onClick={(event) => {
        if (
          !href ||
          event.button !== 0 ||
          event.ctrlKey ||
          event.metaKey ||
          event.shiftKey ||
          event.altKey
        )
          return
        onClick?.(event)
        if (event.defaultPrevented) return
        event.preventDefault()
        navigate(href)
      }}
    >
      {children}
    </a>
  )
}

export function ErrorBox({ children }: { children?: ReactNode }) {
  return children ? (
    <div className="notice" role="alert">
      <CircleAlert size={18} />
      <span>{children}</span>
    </div>
  ) : null
}

export function Empty({
  icon,
  title,
  children,
  href,
  action,
}: {
  icon: ReactNode
  title: string
  children?: ReactNode
  href?: string
  action?: string
}) {
  return (
    <div className="empty">
      <div className="empty-icon">{icon}</div>
      <h3>{title}</h3>
      {children && <p>{children}</p>}
      {href && (
        <Link className="button secondary" href={href}>
          {action}
          <ArrowRight size={16} />
        </Link>
      )}
    </div>
  )
}

export function PageTitle({
  title,
  children,
  action,
}: {
  title: string
  children?: ReactNode
  action?: ReactNode
}) {
  return (
    <div className="page-title">
      <div>
        <h1>{title}</h1>
        {children && <p>{children}</p>}
      </div>
      {action}
    </div>
  )
}

export function StatusBadge({ status }: { status: Status }) {
  return (
    <span className={`badge ${status}`}>
      <span />
      {statusLabels[status]}
    </span>
  )
}

export const deviceIcons: Record<Device, typeof Monitor> = {
  desktop: Monitor,
  tablet: Tablet,
  mobile: Smartphone,
}
const day = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short" })
export const dateTime = (ms: number | null) => (ms === null ? "—" : day.format(ms))
export const duration = (ms: number | null) =>
  ms === null
    ? "—"
    : ms >= 60000
      ? `${Math.floor(ms / 60000)} min ${Math.round(ms / 1000) % 60} s`
      : `${(ms / 1000).toFixed(1)} s`
export const byteSize = (amount: number) =>
  amount >= 1024 * 1024
    ? `${(amount / 1024 / 1024).toFixed(1)} MB`
    : amount >= 1024
      ? `${(amount / 1024).toFixed(1)} KB`
      : `${amount} B`

export function useAction() {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const run = async (action: () => Promise<void>) => {
    setBusy(true)
    setError("")
    try {
      await action()
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return { busy, error, setError, run }
}
