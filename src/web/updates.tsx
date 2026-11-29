import { ArrowUpRight, RefreshCw } from "lucide-react"
import type { UpdateInfo } from "../model.js"

export function UpdatesCard({
  update,
  busy,
  refresh,
  error,
}: {
  update?: UpdateInfo
  busy: boolean
  refresh: () => void
  error?: string
}) {
  const description =
    update?.status === "available"
      ? `Version ${update.latestVersion} is available.`
      : update?.status === "current"
        ? "You’re up to date."
        : update?.status === "unpublished"
          ? "GitHub has no published release yet."
          : update?.status === "error"
            ? update.message
            : error || "Checking GitHub Releases…"
  return (
    <section className="card helper-card">
      <div className="item-icon">
        <RefreshCw size={19} />
      </div>
      <div>
        <h2>Software updates</h2>
        <p aria-live="polite">
          {update && `Installed v${update.currentVersion} · `}
          {description}
        </p>
      </div>
      <div className="update-actions">
        {update?.status === "available" && (
          <a className="button primary" href={update.releaseUrl} target="_blank" rel="noreferrer">
            View release <ArrowUpRight size={16} />
          </a>
        )}
        <button type="button" className="button secondary" disabled={busy} onClick={refresh}>
          {busy ? "Checking…" : "Check for updates"}
        </button>
      </div>
    </section>
  )
}
