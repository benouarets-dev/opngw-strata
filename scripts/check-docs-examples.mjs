// Every code example in docs/ exists in TypeScript and in Go. strata.opngw.com (opngw-developers)
// renders adjacent fences flagged `example` (```ts example, then ```go example) as one example
// with language tabs; this check fails when
//   - a group of adjacent `example` fences lacks its TypeScript or its Go block, or holds one of
//     them twice;
//   - a TypeScript or Go fence is not flagged `example` and does not name a file with
//     `title="…"` (a config file or a generated file is shown as it is, in its own language).
// Run by scripts/check-docs.sh.
import { readdirSync, readFileSync } from "node:fs"
import { join, relative } from "node:path"

const ROOT = new URL("..", import.meta.url).pathname
const DOCS = join(ROOT, "docs")
const LANGS = { ts: "ts", typescript: "ts", tsx: "ts", go: "go", golang: "go" }
const NAMES = { ts: "TypeScript", go: "Go" }

function markdownFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const path = join(dir, e.name)
    if (e.isDirectory()) return markdownFiles(path)
    return e.name.endsWith(".md") ? [path] : []
  })
}

/** The fenced code blocks of a Markdown file: info string, start and end line (1-based). */
function fences(text) {
  const lines = text.split("\n")
  const out = []
  let open = null
  lines.forEach((line, i) => {
    const m = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line)
    if (!open) {
      if (m) open = { marker: m[1], info: m[2].trim(), start: i + 1 }
      return
    }
    if (m && m[1][0] === open.marker[0] && m[1].length >= open.marker.length && !m[2].trim()) {
      out.push({ ...open, end: i + 1 })
      open = null
    }
  })
  return { blocks: out, lines }
}

const errors = []
for (const file of markdownFiles(DOCS).sort()) {
  const rel = relative(ROOT, file)
  const { blocks, lines } = fences(readFileSync(file, "utf8"))
  const parsed = blocks.map((b) => {
    const [lang = "", ...rest] = b.info.split(/\s+/)
    const flags = rest.join(" ")
    return {
      ...b,
      lang: LANGS[lang.toLowerCase()],
      example: /(^|\s)example(\s|$)/.test(flags),
      titled: /(^|\s)title=/.test(flags),
    }
  })
  // Groups of adjacent example fences (only blank lines between them).
  for (let i = 0; i < parsed.length; i++) {
    const b = parsed[i]
    if (!b.example) {
      if (b.lang && !b.titled) {
        errors.push(
          `${rel}:${b.start}: ${NAMES[b.lang]} code without the other language: flag it \`example\` next to a ${NAMES[b.lang === "ts" ? "go" : "ts"]} block, or name the file with title="…"`,
        )
      }
      continue
    }
    const group = [b]
    while (
      parsed[i + 1]?.example &&
      lines.slice(group.at(-1).end, parsed[i + 1].start - 1).every((l) => !l.trim())
    ) {
      group.push(parsed[++i])
    }
    const count = (lang) => group.filter((g) => g.lang === lang).length
    for (const lang of ["ts", "go"]) {
      if (count(lang) === 0) {
        const other = lang === "ts" ? "go" : "ts"
        errors.push(
          `${rel}:${b.start}: ${NAMES[other]} example without its ${NAMES[lang]} counterpart`,
        )
      } else if (count(lang) > 1) {
        errors.push(`${rel}:${b.start}: an example with ${count(lang)} ${NAMES[lang]} blocks`)
      }
    }
  }
}

if (errors.length) {
  for (const e of errors) console.error(e)
  console.error(`${errors.length} example(s) not in both TypeScript and Go`)
  process.exit(1)
}
console.log("examples ok: every TypeScript example has its Go counterpart and vice versa")
