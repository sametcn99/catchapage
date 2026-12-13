import { editor } from "monaco-editor/editor/editor.api.js"
import { useEffect, useRef, useState } from "react"
import "monaco-editor/languages/definitions/html/register.js"
import "monaco-editor/editor/contrib/find/browser/findController.js"
import EditorWorker from "monaco-editor/editor/editor.worker.js?worker"
import FormatWorker from "./format.worker.ts?worker"

globalThis.MonacoEnvironment = { getWorker: () => new EditorWorker() }

export default function HtmlSource({ content }: { content: string }) {
  const host = useRef<HTMLDivElement>(null)
  const [status, setStatus] = useState("Formatting HTML…")
  useEffect(() => {
    if (!host.current) return
    const view = editor.create(host.current, {
      value: "",
      language: "html",
      theme: "vs-dark",
      readOnly: true,
      domReadOnly: true,
      automaticLayout: true,
      minimap: { enabled: false },
      wordWrap: "on",
      links: false,
      scrollBeyondLastLine: false,
      ariaLabel: "HTML source",
    })
    const worker = new FormatWorker()
    const finish = (formatted: string | null) => {
      worker.terminate()
      view.setValue(formatted ?? content)
      setStatus(formatted === null ? "Formatting unavailable. Showing original HTML." : "")
    }
    worker.onmessage = (event) => finish(event.data)
    worker.onerror = () => finish(null)
    worker.postMessage(content)
    return () => {
      worker.terminate()
      view.dispose()
    }
  }, [content])
  return (
    <>
      {status && <p className="preview-note">{status}</p>}
      <div className="source-editor" ref={host} />
    </>
  )
}
