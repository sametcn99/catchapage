import html from "prettier/plugins/html"
import { format } from "prettier/standalone"

self.onmessage = async ({ data }: MessageEvent<string>) => {
  try {
    self.postMessage(await format(data, { parser: "html", plugins: [html], printWidth: 100 }))
  } catch {
    self.postMessage(null)
  }
}
