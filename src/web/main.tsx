import {
  ArrowDownRight,
  ArrowRight,
  ArrowUpRight,
  CalendarClock,
  Camera,
  Check,
  CircleAlert,
  FolderOpen,
  Globe2,
  LayoutDashboard,
  ListVideo,
  Menu,
  Plus,
  Settings2,
  SlidersHorizontal,
  X,
} from "lucide-react"
import { useState } from "react"
import { createRoot } from "react-dom/client"
import type { Background, Run, Status, UpdateInfo } from "../model.js"
import { PreviewPage, Runs, RunTable, RunView, StartCapture } from "./runs.js"
import { EditSchedule, Schedules } from "./schedules.js"
import { EditList, EditProfile, SettingsPage, SetupList } from "./setup.js"
import {
  api,
  type Catalog,
  Empty,
  ErrorBox,
  Link,
  PageTitle,
  LocalPort,
  resumeSession,
  setSession,
  useAction,
  useData,
  useRoute,
} from "./ui.js"
import { UpdatesCard } from "./updates.js"
import "@fontsource-variable/inter"
import "./styles.css"

const links = [
  { path: "/", label: "Overview", icon: LayoutDashboard },
  { path: "/runs", label: "Runs", icon: ListVideo },
  { path: "/schedules", label: "Schedules", icon: CalendarClock },
  { path: "/profiles", label: "Capture profiles", icon: SlidersHorizontal },
  { path: "/lists", label: "URL lists", icon: Globe2 },
  { path: "/settings", label: "Settings", icon: Settings2 },
]

function Brand() {
  return (
    <Link className="brand" href="/" aria-label="Catchapage overview">
      <span>
        <Camera size={20} strokeWidth={2.4} />
      </span>
      <strong>
        catchapage<span>.</span>
      </strong>
    </Link>
  )
}

function Sidebar({ path, mobile, close }: { path: string; mobile: boolean; close: () => void }) {
  const background = useData<Background>("/background", 7000)
  return (
    <aside className={`sidebar ${mobile ? "open" : ""}`}>
      <div className="brand-row">
        <Brand />
        <button type="button" className="close-nav" aria-label="Close menu" onClick={close}>
          <X size={20} />
        </button>
      </div>
      <Link className="side-action" href="/capture">
        <Plus size={19} /> New capture
      </Link>
      <nav aria-label="Main menu">
        {links.map(({ path: href, icon: Icon, label }) => {
          const active = href === "/" ? path === "/" : path === href || path.startsWith(`${href}/`)
          return (
            <Link
              key={href}
              href={href}
              className={active ? "active" : ""}
              onClick={close}
              aria-current={active ? "page" : undefined}
            >
              <Icon size={18} strokeWidth={1.8} />
              {label}
            </Link>
          )
        })}
      </nav>
      <Link className="sidebar-foot" href="/schedules">
        <span className={`service-dot ${background.data?.status ?? "stopped"}`} />
        <span>
          <strong>Background worker</strong>
          <small>
            {background.data?.status === "running"
              ? "Running"
              : background.data?.status === "repair"
                ? "Repair needed"
                : "Idle"}
          </small>
        </span>
        <ArrowDownRight size={15} />
      </Link>
    </aside>
  )
}

type Overview = { counts: { status: Status; total: number }[]; schedules: number }
function Dashboard() {
  const overview = useData<Overview>("/overview", 2400)
  const recent = useData<{ rows: Run[] }>("/runs?size=6", 2300)
  const catalog = useData<Catalog>("/catalog")
  const count = (...statuses: Status[]) =>
    overview.data?.counts
      .filter((entry) => statuses.includes(entry.status))
      .reduce((sum, entry) => sum + entry.total, 0)
  const metrics = [
    {
      label: "Run",
      value: overview.data?.counts.reduce((sum, entry) => sum + entry.total, 0),
      icon: FolderOpen,
      style: "ink",
      href: "/runs",
    },
    {
      label: "Succeeded",
      value: count("success"),
      icon: Check,
      style: "green",
      href: "/runs?status=success",
    },
    {
      label: "Partial or failed",
      value: count("partial", "failed", "interrupted"),
      icon: CircleAlert,
      style: "amber",
      href: "/runs",
    },
    {
      label: "Active schedules",
      value: overview.data?.schedules,
      icon: CalendarClock,
      style: "blue",
      href: "/schedules",
    },
  ]
  const needsProfile = !catalog.data?.profiles.length
  const needsList = !catalog.data?.lists.length
  return (
    <>
      <div className="dashboard-title">
        <PageTitle
          title="Capture dashboard"
          action={
            <Link href="/capture" className="button primary">
              <Camera size={18} /> New capture
            </Link>
          }
        >
          Capture pages, review results, and schedule the next run.
        </PageTitle>
      </div>
      <ErrorBox>{overview.error || recent.error || catalog.error}</ErrorBox>
      <div className="metrics">
        {metrics.map(({ label, value, icon: Icon, style, href }) => (
          <Link className="card metric" href={href} key={label}>
            <div>
              <span className={`metric-icon ${style}`}>
                <Icon size={18} />
              </span>
              <ArrowRight size={16} className="metric-arrow" />
            </div>
            <strong>{value ?? "—"}</strong>
            <span>{label}</span>
          </Link>
        ))}
      </div>
      {catalog.data && (needsProfile || needsList) && (
        <section className="getting-started">
          <div>
            <h2>Set up your first capture</h2>
            <p>
              Choose the devices and settings in a profile, then add the pages you want to capture.
            </p>
            <div className="quick-actions">
              <Link className="button primary" href={needsProfile ? "/profiles/new" : "/lists/new"}>
                {needsProfile ? "Create profile" : "Create URL list"} <ArrowRight size={16} />
              </Link>
              {needsProfile && needsList && (
                <Link href="/lists/new" className="button banner-secondary">
                  Create URL list
                </Link>
              )}
            </div>
          </div>
          <div aria-hidden="true" className="banner-decoration">
            <div />
            <div />
            <Camera size={46} strokeWidth={1.15} />
          </div>
        </section>
      )}
      <section className="card recent">
        <div className="section-heading">
          <div>
            <h2>Recent runs</h2>
            <p>Latest captures and their status</p>
          </div>
          <Link href="/runs" className="button secondary small">
            View all <ArrowRight size={15} />
          </Link>
        </div>
        {recent.data?.rows.length ? (
          <RunTable rows={recent.data.rows} />
        ) : (
          <Empty icon={<ListVideo />} title="No captures yet">
            Your captures will appear here.
          </Empty>
        )}
      </section>
    </>
  )
}

function confirmLeave(event: BeforeUnloadEvent) {
  event.preventDefault()
  event.returnValue = true
}

function App() {
  const route = useRoute()
  const updates = useData<UpdateInfo | null>("/updates")
  const refresh = useAction()
  const [manual, setManual] = useState<UpdateInfo>()
  const update = manual ?? updates.data
  const [menuPath, setMenu] = useState<string | null>(null)
  const [, page, id] = route.path.split("/")
  const label =
    links.find(({ path }) => path !== "/" && route.path.startsWith(path))?.label ??
    (page === "capture" ? "New capture" : "Overview")
  const screen = (() => {
    switch (page) {
      case "":
        return <Dashboard />
      case "capture":
        return <StartCapture />
      case "runs":
        return id ? <RunView id={id} /> : <Runs query={route.query} />
      case "profiles":
        return id ? <EditProfile id={id} /> : <SetupList kind="profiles" />
      case "lists":
        return id ? <EditList id={id} /> : <SetupList kind="lists" />
      case "schedules":
        return id ? <EditSchedule id={id} /> : <Schedules />
      case "settings":
        return (
          <SettingsPage
            updates={
              <UpdatesCard
                onExit={() => window.removeEventListener("beforeunload", confirmLeave)}
                update={update}
                busy={refresh.busy}
                error={refresh.error || updates.error}
                refresh={() =>
                  void refresh.run(async () =>
                    setManual(await api<UpdateInfo>("/updates?refresh=1")),
                  )
                }
              />
            }
          />
        )
      default:
        return <Empty icon={<CircleAlert />} title="Page not found" href="/" action="Overview" />
    }
  })()
  return (
    <div className="shell">
      <a href="#main-content" className="skip-link">
        Skip to content
      </a>
      <Sidebar path={route.path} mobile={menuPath === route.path} close={() => setMenu(null)} />
      <div className="workspace">
        <header className="topbar">
          <div className="breadcrumbs">
            <button
              type="button"
              className="icon-button menu-toggle"
              aria-label="Open menu"
              onClick={() => setMenu(route.path)}
            >
              <Menu size={21} />
            </button>
            <span>Workspace</span>
            <span className="crumb-divider">/</span>
            <strong>{label}</strong>
          </div>
          <div className="topbar-actions">
            {update?.status === "available" && (
              <a className="release-link" href={update.releaseUrl} target="_blank" rel="noreferrer">
                v{update.latestVersion} available <ArrowUpRight size={14} />
              </a>
            )}
            <LocalPort />
          </div>
        </header>
        <main id="main-content" key={route.path}>
          {screen}
        </main>
      </div>
    </div>
  )
}

const host = document.getElementById("root")
if (!host) throw new Error("React root was not found.")
const root = createRoot(host)
const access = new URLSearchParams(location.hash.slice(1)).get("access")
async function start() {
  try {
    if (access) {
      history.replaceState({}, "", location.pathname + location.search)
      try {
        const session = await api<{ token: string }>("/session", "POST", { token: access })
        await setSession(session.token)
      } catch (error) {
        // A bookmark may still include a launch fragment that has already been used.
        await resumeSession().catch(() => {
          throw error
        })
      }
    } else {
      await resumeSession()
    }
    const preview = /^\/preview\/([a-f0-9-]+)\/([a-f0-9-]+)$/.exec(location.pathname)
    if (preview) {
      window.opener = null
      document.title = "HTML preview · Catchapage"
      root.render(<PreviewPage id={preview[1]} fileId={preview[2]} />)
    } else {
      window.addEventListener("beforeunload", confirmLeave)
      root.render(<App />)
    }
  } catch (error) {
    root.render(
      <main className="auth-error">
        <Brand />
        <LocalPort />
        <PageTitle title="Connect to Catchapage">
          Open Catchapage from the app launcher or system tray to reconnect. Your current runs will
          continue.
        </PageTitle>
        <ErrorBox>{(error as Error).message}</ErrorBox>
      </main>,
    )
  }
}
void start()
