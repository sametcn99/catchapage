import { LinkifyIt } from "linkify-it"
import { normalizeUrl } from "../model.js"

// Recognize credentials as part of a match so normalizeUrl rejects the whole address.
const links = new LinkifyIt({ fuzzyLink: true, fuzzyIP: true, urlAuth: true }).tlds(
  ["dev", "app", "tech", "test", "example", "local"],
  true,
)

export function extractUrls(text: string) {
  const urls = new Set<string>()
  function add(value: string) {
    if (value.length > 8192) return
    try {
      urls.add(normalizeUrl(value))
    } catch {
      // Invalid addresses and unsupported protocols are not capture targets.
    }
  }
  for (const line of text.split(/\r?\n/)) {
    const input = line
      .trim()
      .replace(/(`{1,3}|\*{1,3}|_{1,3}|~~)(https?:\/\/[^\s]+?)\1(?=[\s.,;:!?)]|$)/gi, " $2 ")
      .replace(/\[[^[\]\n]*\]\(/g, "(")
      .replace(/[,;|](?=https?:\/\/)/gi, " ")
    if (!input) continue
    const matches = links.match(input)
    if (!matches && /^(?:localhost|[\w.-]+\.\w+|[\w-]+:\d+)(?:[/:?#]\S*)?$/i.test(input)) {
      add(input)
    }
    for (const match of matches ?? []) {
      if (match.schema === "mailto:" || match.schema === "ftp:") continue
      add(match.schema === "//" ? `https:${match.raw}` : match.raw)
    }
  }
  return [...urls]
}

export function newUrls(urls: string[], entries: { url: string }[]) {
  const existing = new Set<string>()
  for (const { url } of entries) {
    if (!url.trim()) continue
    try {
      existing.add(normalizeUrl(url))
    } catch {
      // A manually entered row may still be incomplete.
    }
  }
  return urls.filter((url) => !existing.has(url))
}
