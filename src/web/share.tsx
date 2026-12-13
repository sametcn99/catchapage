import { useEffect, useRef, useState } from "react"
import { ErrorBox } from "./ui.js"

type Point = { x: number; y: number }
type Region = Point & { width: number; height: number }
const emptyRegion = { x: 0, y: 0, width: 0, height: 0 }

function paint(
  canvas: HTMLCanvasElement,
  image: HTMLImageElement,
  regions: Region[],
  scale: number,
) {
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale))
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale))
  const ctx = canvas.getContext("2d")
  if (!ctx) throw new Error("The screenshot could not be rendered.")
  ctx.scale(scale, scale)
  ctx.drawImage(image, 0, 0)
  ctx.fillStyle = "#000"
  for (const { x, y, width, height } of regions) ctx.fillRect(x, y, width, height)
}

export function ShareScreenshot({ image }: { image: string }) {
  const preview = useRef<HTMLCanvasElement>(null)
  const start = useRef<Point>(null)
  const [original, setOriginal] = useState<HTMLImageElement>()
  const [regions, setRegions] = useState<Region[]>([])
  const [manual, setManual] = useState(emptyRegion)
  const [error, setError] = useState("")
  useEffect(() => {
    const source = new window.Image()
    source.onload = () => setOriginal(source)
    source.onerror = () => setError("Could not load the screenshot preview.")
    source.src = image
    return () => {
      source.onload = null
      source.onerror = null
    }
  }, [image])
  useEffect(() => {
    if (!original || !preview.current) return
    try {
      paint(
        preview.current,
        original,
        regions,
        Math.min(1, 1100 / original.naturalWidth, 2400 / original.naturalHeight),
      )
    } catch (error) {
      setError(String(error))
    }
  }, [original, regions])
  const add = (region: Region) => {
    if (
      !original ||
      !Object.values(region).every(Number.isInteger) ||
      region.x < 0 ||
      region.y < 0 ||
      region.width <= 0 ||
      region.height <= 0 ||
      region.x + region.width > original.naturalWidth ||
      region.y + region.height > original.naturalHeight
    ) {
      setError("Enter a mask within the screenshot.")
      return
    }
    setRegions([...regions, region])
    setError("")
  }
  const point = (canvas: HTMLCanvasElement, x: number, y: number): Point | null => {
    if (!original) return null
    const box = canvas.getBoundingClientRect()
    return {
      x: Math.round(Math.max(0, Math.min(1, (x - box.x) / box.width)) * original.naturalWidth),
      y: Math.round(Math.max(0, Math.min(1, (y - box.y) / box.height)) * original.naturalHeight),
    }
  }
  const download = () => {
    if (!original) return
    try {
      const canvas = document.createElement("canvas")
      paint(canvas, original, regions, 1)
      canvas.toBlob((bytes) => {
        if (!bytes) {
          setError("The screenshot is too large to export.")
          return
        }
        const url = URL.createObjectURL(bytes)
        const anchor = document.createElement("a")
        anchor.href = url
        anchor.download = "capture.png"
        anchor.click()
        window.setTimeout(() => URL.revokeObjectURL(url), 30000)
      }, "image/png")
    } catch (error) {
      setError(String(error))
    }
  }
  return (
    <section className="share-editor" aria-label="Share screenshot">
      <p>Review the image and cover any sensitive areas before exporting a PNG.</p>
      <div className="image-preview">
        <canvas
          ref={preview}
          aria-label="Share preview with masks"
          role="img"
          onPointerDown={(event) => {
            start.current = point(event.currentTarget, event.clientX, event.clientY)
            event.currentTarget.setPointerCapture(event.pointerId)
          }}
          onPointerCancel={() => {
            start.current = null
          }}
          onPointerUp={(event) => {
            const begin = start.current
            start.current = null
            const end = point(event.currentTarget, event.clientX, event.clientY)
            if (!begin || !end || begin.x === end.x || begin.y === end.y) return
            add({
              x: Math.min(begin.x, end.x),
              y: Math.min(begin.y, end.y),
              width: Math.abs(begin.x - end.x),
              height: Math.abs(begin.y - end.y),
            })
          }}
        />
      </div>
      <fieldset>
        <legend>Add a mask in pixels</legend>
        <div className="share-coordinates">
          {(["x", "y", "width", "height"] as const).map((key) => (
            <label key={key}>
              <span>{key}</span>
              <input
                required
                type="number"
                min={0}
                value={Number.isNaN(manual[key]) ? "" : manual[key]}
                onChange={(event) => setManual({ ...manual, [key]: event.target.valueAsNumber })}
              />
            </label>
          ))}
          <button
            type="button"
            className="button secondary"
            onClick={() => add(manual)}
            disabled={!original}
          >
            Add mask
          </button>
        </div>
      </fieldset>
      <div className="form-actions">
        <button
          type="button"
          className="button secondary"
          disabled={!regions.length}
          onClick={() => setRegions(regions.slice(0, -1))}
        >
          Undo last mask
        </button>
        <button type="button" className="button primary" disabled={!original} onClick={download}>
          Export for sharing
        </button>
      </div>
      <output aria-live="polite">{regions.length} masks applied</output>
      <ErrorBox>{error}</ErrorBox>
    </section>
  )
}
