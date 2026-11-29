const cssUrls = /url\(\s*(?:"([^"]+)"|'([^']+)'|([^()\s]+))\s*\)/gi
export type ArchivedFont = { location: string; type: string; bytes: Buffer }

function field(headers: string, key: string): string {
  const joined = headers.replace(/\r?\n[ \t]+/g, " ")
  return new RegExp(`^${key}:[ \t]*([^\r\n]+)`, "im").exec(joined)?.[1].trim() ?? ""
}

function readPart(part: string) {
  const separator = /\r?\n\r?\n/.exec(part.replace(/^\r?\n/, ""))
  if (!separator) return null
  const start = part.startsWith("\r\n") ? 2 : part.startsWith("\n") ? 1 : 0
  const end = start + separator.index
  const headers = part.slice(start, end)
  const body = part.slice(end + separator[0].length)
  return {
    headers,
    body,
    start,
    location: field(headers, "Content-Location"),
    type: field(headers, "Content-Type"),
  }
}

function decode(body: string, headers: string) {
  const encoding = field(headers, "Content-Transfer-Encoding").toLowerCase()
  if (encoding === "base64") return Buffer.from(body, "base64")
  const text =
    encoding === "quoted-printable"
      ? body
          .replace(/=\r?\n/g, "")
          .replace(/=([a-f0-9]{2})/gi, (_, hex: string) =>
            String.fromCharCode(Number.parseInt(hex, 16)),
          )
      : body.replace(/\r?\n$/, "")
  return Buffer.from(text, "latin1")
}

function fontType(contentType: string, location: string) {
  if (contentType.startsWith("font/")) return contentType.split(";")[0]
  const extension = /\.(woff2?|otf|ttf)(?:[?#]|$)/i.exec(location)?.[1]
  if (extension) return `font/${extension.toLowerCase()}`
  return /^application\/(?:x-)?font-/.test(contentType) ? contentType.split(";")[0] : null
}

const encodedLines = (bytes: Buffer) =>
  bytes
    .toString("base64")
    .match(/.{1,76}/g)
    ?.join("\r\n") ?? ""

/**
 * Chromium's MHTML viewer can reject archived fonts across its opaque file origin.
 * Embed the already captured font bytes in archived styles to keep that path offline.
 */
export function makeOfflineArchive(mhtml: string, loadedFonts: ArchivedFont[]): string {
  const boundary = /\bboundary="([^"]+)"/i.exec(mhtml.slice(0, 4096))?.[1]
  if (!boundary) throw new Error("The MHTML boundary was not found.")
  const marker = `--${boundary}`
  const chunks = mhtml.split(marker)
  const closing = chunks.pop()
  if (!closing?.startsWith("--")) throw new Error("The MHTML boundary was not found.")
  const fonts = new Map<string, string>()
  const extraParts: string[] = []
  for (const chunk of chunks.slice(1)) {
    const part = readPart(chunk)
    if (!part?.location) continue
    const type = fontType(part.type, part.location)
    if (type)
      fonts.set(
        part.location,
        `data:${type};base64,${decode(part.body, part.headers).toString("base64")}`,
      )
  }
  for (const font of loadedFonts) {
    if (fonts.has(font.location)) continue
    const type = fontType(font.type, font.location) ?? "application/octet-stream"
    fonts.set(font.location, `data:${type};base64,${font.bytes.toString("base64")}`)
    extraParts.push(
      `\r\nContent-Type: ${type}\r\nContent-Transfer-Encoding: base64\r\nContent-Location: ${font.location}\r\n\r\n${encodedLines(font.bytes)}\r\n`,
    )
  }
  if (!fonts.size) return mhtml
  return chunks
    .map((chunk, index) => {
      if (!index) return chunk
      const part = readPart(chunk)
      if (!part?.location || !/^text\/(css|html)\b/i.test(part.type)) return chunk
      const original = decode(part.body, part.headers).toString("latin1")
      const rewritten = original.replace(cssUrls, (rule, doubleQuoted, singleQuoted, bare) => {
        const value = doubleQuoted ?? singleQuoted ?? bare
        try {
          const url = new URL(value.replaceAll("&amp;", "&"), part.location).href
          const font = fonts.get(url)
          return font ? `url(${font})` : rule
        } catch {
          return rule
        }
      })
      if (rewritten === original) return chunk
      const newHeaders = part.headers
        .replace(/^Content-Transfer-Encoding:[^\r\n]*(?:\r?\n[ \t]+[^\r\n]*)*(?:\r?\n|$)/im, "")
        .trimEnd()
      const encoded = encodedLines(Buffer.from(rewritten, "latin1"))
      return `${chunk.slice(0, part.start)}${newHeaders}\r\nContent-Transfer-Encoding: base64\r\n\r\n${encoded}\r\n`
    })
    .concat(extraParts, closing)
    .join(marker)
}
