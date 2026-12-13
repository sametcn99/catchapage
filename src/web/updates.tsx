import { ArrowUpRight, Download, RefreshCw } from "lucide-react"
import { useState } from "react"
import type { UpdateInfo } from "../model.js"
import { api, ErrorBox, useAction } from "./ui.js"

export function UpdatesCard({
  onExit,
  update,
  busy,
  refresh,
  error,
}: {
  onExit: () => void
  update?: UpdateInfo | null
  busy: boolean
  refresh: () => void
  error?: string
}) {
  const download = useAction()
  const quit = useAction()
  const [downloaded, setDownloaded] = useState("")
  const [closed, setClosed] = useState(false)
  const packageName = update?.status === "available" ? update.package?.name : undefined
  const packageIsZip = packageName?.endsWith(".zip")
  const ready = packageName && downloaded === packageName
  const description =
    update?.status === "available"
      ? `Version ${update.latestVersion} is available.`
      : update?.status === "current"
        ? "You’re up to date."
        : update?.status === "unpublished"
          ? "GitHub has no published release yet."
          : update?.status === "error"
            ? update.message
            : error ||
              (update === null && !busy
                ? "Automatic checks are off. You can check manually."
                : "Checking GitHub Releases…")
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
        {ready && (
          <p aria-live="polite">
            {closed
              ? "Catchapage has closed. You can close this tab."
              : "The package was verified and sent to your browser. Wait for the download, then exit Catchapage."}{" "}
            {packageIsZip ? (
              "Extract the new executable over the existing one."
            ) : packageName.endsWith(".AppImage") ? (
              <>
                Replace the old AppImage at the same path and run{" "}
                <code>chmod +x ./{packageName}</code> before launching it.
              </>
            ) : packageName.endsWith(".run") ? (
              <>
                In the download folder, run <code>sh ./{packageName}</code>.
              </>
            ) : packageName.endsWith(".pkg.tar.zst") ? (
              <>
                In the download folder, run <code>sudo pacman -U ./{packageName}</code>.
              </>
            ) : (
              "Open the downloaded package to install the update."
            )}
          </p>
        )}
        <ErrorBox>{download.error || quit.error}</ErrorBox>
      </div>
      <div className="update-actions">
        {!closed && (
          <>
            {packageName && (
              <button
                type="button"
                className="button primary"
                disabled={busy || download.busy || quit.busy}
                onClick={() =>
                  void download.run(async () => {
                    const { url } = await api<{ url: string }>("/updates/package", "POST", {
                      name: packageName,
                    })
                    const anchor = document.createElement("a")
                    anchor.href = url
                    anchor.download = packageName
                    anchor.click()
                    setDownloaded(packageName)
                  })
                }
              >
                <Download size={16} />
                {download.busy
                  ? "Verifying…"
                  : packageIsZip
                    ? "Download package"
                    : "Download installer"}
              </button>
            )}
            {ready && (
              <button
                type="button"
                className="button secondary"
                disabled={download.busy || quit.busy}
                onClick={() =>
                  void quit.run(async () => {
                    await api("/updates/quit", "POST")
                    onExit()
                    setClosed(true)
                  })
                }
              >
                Exit Catchapage
              </button>
            )}
            {update?.status === "available" && (
              <a
                className="button secondary"
                href={update.releaseUrl}
                target="_blank"
                rel="noreferrer"
              >
                View release <ArrowUpRight size={16} />
              </a>
            )}
            <button
              type="button"
              className="button secondary"
              disabled={busy || download.busy}
              onClick={refresh}
            >
              {busy ? "Checking…" : "Check for updates"}
            </button>
          </>
        )}
      </div>
    </section>
  )
}
