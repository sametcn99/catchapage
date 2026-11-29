import assert from "node:assert/strict"
import { test } from "bun:test"
import { makeOfflineArchive } from "../src/server/archive.js"

const boundary = "--catchapage-test-boundary"
const start = 'Content-Type: multipart/related; boundary="catchapage-test-boundary"\r\n\r\n'
const archive = (...parts: string[]) => [start, ...parts, "--\r\n"].join(boundary)
const part = (mime: string, location: string, encoding: string, body: string) =>
  `\r\nContent-Type: ${mime}\r\nContent-Location: ${location}\r\nContent-Transfer-Encoding: ${encoding}\r\n\r\n${body}\r\n`

function decodedPart(value: string, location: string) {
  const source = value
    .split(boundary)
    .find((chunk) => chunk.includes(`Content-Location: ${location}\r\n`))
  assert.ok(source, `Missing MHTML part for ${location}`)
  const [headers, body] = source.split("\r\n\r\n")
  assert.match(headers, /Content-Transfer-Encoding: base64/)
  return Buffer.from(body, "base64")
}

test("MHTML embeds an existing MIME font without adding it twice or rewriting unrelated URLs", () => {
  const style = "http://archive.test/assets/styles/main.css"
  const font = "http://archive.test/assets/type/test.woff2"
  const bytes = Buffer.from([0, 1, 127, 129, 254, 255])
  const original = archive(
    part(
      "text/css",
      style,
      "quoted-printable",
      '@font-face { src: url("../type/test.woff2") }\r\n.hero { background: url("../hero.png") }',
    ),
    part("font/woff2", font, "base64", bytes.toString("base64")),
  )

  const fixed = makeOfflineArchive(original, [{ location: font, type: "font/woff2", bytes }])
  const css = decodedPart(fixed, style).toString()
  assert.ok(css.includes(`url(data:font/woff2;base64,${bytes.toString("base64")})`))
  assert.ok(css.includes('url("../hero.png")'))
  assert.deepEqual(decodedPart(fixed, font), bytes)
  assert.equal(fixed.split(`Content-Location: ${font}`).length, 2)
})

test("MHTML saves loaded font bytes and resolves HTML-escaped query parameters in inline CSS", () => {
  const document = "http://archive.test/documents/example.html"
  const font = "http://archive.test/font.woff?a=1&b=2"
  const bytes = Buffer.alloc(100, 75)
  const original = archive(
    part(
      "text/html",
      document,
      "8bit",
      "<style>@font-face{src:url('/font.woff?a=1&amp;b=2')}</style><h1>Archive</h1>",
    ),
  )
  const fixed = makeOfflineArchive(original, [
    { location: font, type: "application/octet-stream", bytes },
  ])
  assert.match(decodedPart(fixed, document).toString(), /url\(data:font\/woff;base64,/)
  assert.deepEqual(decodedPart(fixed, font), bytes)
  assert.ok(fixed.endsWith(`${boundary}--\r\n`))
})

test("a fontless MHTML is preserved and a truncated boundary is rejected", () => {
  const original = archive(part("text/html", "http://archive.test/", "8bit", "<h1>Archive</h1>"))
  assert.equal(makeOfflineArchive(original, []), original)
  assert.throws(() => makeOfflineArchive(original.slice(0, -4), []), /MHTML boundary/)
  assert.throws(() => makeOfflineArchive("<h1>HTML is not MHTML</h1>", []), /MHTML boundary/)
})
