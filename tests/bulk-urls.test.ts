import { test } from "bun:test"
import assert from "node:assert/strict"
import { extractUrls, newUrls } from "../src/web/bulk-urls.js"

test("bulk URLs preserve Markdown destinations, query strings and balanced parentheses", () => {
  const urls = extractUrls(`
- [label.example](https://site.test/wiki/Name_(topic) "Title")
|[Docs](https://site.test/path?q=1&lang=tr#intro)|<http://localhost:8080>|
https://example.org/a|https://example.org/b
[ref]: https://example.org/
Read **https://site.test/wiki/Name_(topic)** again. Also \`https://example.org/\`.
`)
  assert.deepEqual(urls, [
    "https://site.test/wiki/Name_(topic)",
    "https://site.test/path?q=1&lang=tr#intro",
    "http://localhost:8080/",
    "https://example.org/a",
    "https://example.org/b",
    "https://example.org/",
  ])
})

test("long prose, bare domains and pasted URL lists skip duplicates and credentials", () => {
  const urls =
    extractUrls(`${"long text ".repeat(100000)} (https://example.org/a), then example.com.
localhost:3000
https://example.org/a,https://site.dev/start
ftp://example.org ignored@example.com https://user:pass@private.example/
`)
  assert.deepEqual(newUrls(urls, [{ url: "EXAMPLE.com" }, { url: "" }]), [
    "https://example.org/a",
    "https://localhost:3000/",
    "https://site.dev/start",
  ])
})
