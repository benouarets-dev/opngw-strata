#!/usr/bin/env node
// Validates front matter, toc.yml files and relative links of the documentation in docs/.
// Adapted from opngw-docs (scripts/check-content.mjs); keep the two in step.
// No dependencies: a small YAML reader covers the subset toc.yml and front matter use.
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

// The documentation lives in docs/ of this repository (strata.opngw.com is built from it).
const root = path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), "docs")
const AREAS_ROOT = path.join(root, "toc.yml")
const AUDIENCES = new Set(["developers", "administrators", "operators"])
const errors = []
const fail = (file, msg) => errors.push(`${path.relative(root, file)}: ${msg}`)

// --- tiny YAML subset: maps, lists of maps, inline lists, scalars ---
function parseYaml(text) {
  const lines = text.split("\n").filter((l) => l.trim() && !l.trim().startsWith("#"))
  let i = 0
  const indentOf = (l) => l.length - l.trimStart().length
  const scalar = (v) => {
    v = v.replace(/\s+#.*$/, "").trim()
    if (/^\[.*\]$/.test(v))
      return v
        .slice(1, -1)
        .split(",")
        .map((s) => scalar(s))
        .filter((s) => s !== "")
    if (/^".*"$/.test(v) || /^'.*'$/.test(v)) return v.slice(1, -1)
    return v
  }
  function block(indent) {
    if (i >= lines.length) return null
    if (lines[i].trimStart().startsWith("- ")) {
      const list = []
      while (
        i < lines.length &&
        indentOf(lines[i]) === indent &&
        lines[i].trimStart().startsWith("- ")
      ) {
        const first = lines[i].trimStart().slice(2)
        lines[i] = " ".repeat(indent + 2) + first
        list.push(block(indent + 2))
      }
      return list
    }
    const map = {}
    while (
      i < lines.length &&
      indentOf(lines[i]) === indent &&
      !lines[i].trimStart().startsWith("- ")
    ) {
      const m = /^\s*([A-Za-z_][\w-]*):\s*(.*)$/.exec(lines[i])
      if (!m) throw new Error(`cannot parse line: ${lines[i]}`)
      i += 1
      if (m[2] !== "") map[m[1]] = scalar(m[2])
      else if (i < lines.length && indentOf(lines[i]) > indent)
        map[m[1]] = block(indentOf(lines[i]))
      else if (
        i < lines.length &&
        indentOf(lines[i]) === indent &&
        lines[i].trimStart().startsWith("- ")
      )
        map[m[1]] = block(indent)
      else map[m[1]] = null
    }
    return map
  }
  return block(0)
}

function walk(dir) {
  return readdirSync(dir).flatMap((f) => {
    const p = path.join(dir, f)
    if (f.startsWith(".") || f === "node_modules" || f === "scripts") return []
    return statSync(p).isDirectory() ? walk(p) : [p]
  })
}

// --- toc ---
const listed = new Map()
let rootToc
try {
  rootToc = parseYaml(readFileSync(AREAS_ROOT, "utf8"))
} catch (e) {
  fail(AREAS_ROOT, e.message)
}
const areas = (rootToc?.items ?? []).map((a) => {
  if (!a.name || !a.href || !a.description)
    fail(AREAS_ROOT, `area needs name, href and description: ${JSON.stringify(a)}`)
  return a.href.replace(/\/$/, "")
})
for (const area of areas) {
  const tocFile = path.join(root, area, "toc.yml")
  if (!existsSync(tocFile)) {
    fail(AREAS_ROOT, `missing ${area}/toc.yml`)
    continue
  }
  let toc
  try {
    toc = parseYaml(readFileSync(tocFile, "utf8"))
  } catch (e) {
    fail(tocFile, e.message)
    continue
  }
  const visit = (items, depth) => {
    for (const item of items ?? []) {
      if (!item.name) fail(tocFile, `entry without name: ${JSON.stringify(item)}`)
      if (item.items) {
        if (depth >= 2) fail(tocFile, `"${item.name}" nests deeper than two levels`)
        visit(item.items, depth + 1)
      } else if (item.href) {
        const target = path.join(root, area, item.href)
        if (!existsSync(target)) fail(tocFile, `"${item.name}" points to missing ${item.href}`)
        if (listed.has(target)) fail(tocFile, `${item.href} is listed twice`)
        listed.set(target, tocFile)
      } else fail(tocFile, `"${item.name}" has neither href nor items`)
    }
  }
  visit(toc?.items, 1)
}

// --- pages ---
const pages = walk(root).filter((f) => f.endsWith(".md") && path.dirname(f) !== root)
const headingSlugs = new Map()
const slug = (s) =>
  s
    .toLowerCase()
    .replace(/<[^>]+>/g, "")
    .replace(/[`*_~[\]()]/g, "")
    .replace(/[^\p{L}\p{N}\s-]/gu, "")
    .trim()
    .replace(/\s/g, "-")
for (const file of pages) {
  if (!listed.has(file)) fail(file, "not listed in any toc.yml")
  const text = readFileSync(file, "utf8")
  const m = /^---\n([\s\S]*?)\n---\n/.exec(text)
  if (!m) {
    fail(file, "no front matter")
    continue
  }
  let fm
  try {
    fm = parseYaml(m[1])
  } catch (e) {
    fail(file, `front matter: ${e.message}`)
    continue
  }
  for (const key of ["title", "description", "updated", "audience", "tags"])
    if (!fm[key]) fail(file, `front matter lacks ${key}`)
  for (const key of Object.keys(fm))
    if (!["title", "description", "updated", "audience", "tags"].includes(key))
      fail(file, `unknown front matter key ${key}`)
  if (fm.updated && !/^\d{4}-\d{2}-\d{2}$/.test(fm.updated))
    fail(file, `updated must be YYYY-MM-DD`)
  const aud = Array.isArray(fm.audience) ? fm.audience : [fm.audience]
  for (const a of aud) if (a && !AUDIENCES.has(a)) fail(file, `unknown audience ${a}`)
  if (fm.tags && !Array.isArray(fm.tags)) fail(file, "tags must be a list")
  const body = text.slice(m[0].length)
  const noCode = body.replace(/^```[\s\S]*?^```/gm, "")
  if (/^# /m.test(noCode))
    fail(file, "the body must not have an H1; the title comes from front matter")
  const slugs = new Set()
  const counts = new Map()
  for (const h of noCode.matchAll(/^#{2,6}\s+(.+)$/gm)) {
    const base = slug(h[1])
    const n = counts.get(base) ?? 0
    counts.set(base, n + 1)
    slugs.add(n ? `${base}-${n}` : base)
  }
  headingSlugs.set(file, slugs)
}

// --- links ---
for (const file of pages) {
  const body = readFileSync(file, "utf8")
    .replace(/^```[\s\S]*?^```/gm, "")
    .replace(/`[^`\n]*`/g, "")
  for (const l of body.matchAll(/(!?)\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
    const href = l[3]
    if (l[1]) {
      checkImage(file, href, l[2])
      continue
    }
    if (/^(https?:|mailto:)/.test(href)) {
      if (/docs\.opngw\.com/.test(href)) fail(file, `there is no docs.opngw.com: ${href}`)
      continue
    }
    const [p, anchor] = href.split("#")
    const target = p ? path.resolve(path.dirname(file), p) : file
    if (p && !p.endsWith(".md")) {
      fail(file, `relative link must point to a .md file: ${href}`)
      continue
    }
    if (!existsSync(target)) {
      fail(file, `broken link ${href}`)
      continue
    }
    if (anchor && headingSlugs.has(target) && !headingSlugs.get(target).has(anchor))
      fail(file, `missing anchor #${anchor} in ${path.relative(root, target)}`)
  }
}

// --- images and diagrams ---
// Images live in assets/ and need alt text; a `-light` screenshot needs its `-dark` sibling.
function checkImage(file, src, alt) {
  if (!alt.trim()) fail(file, `image without alt text: ${src}`)
  if (/^https?:/.test(src)) return
  const target = path.resolve(path.dirname(file), src)
  if (!path.relative(root, target).startsWith(`assets${path.sep}`))
    fail(file, `images belong in assets/: ${src}`)
  if (!existsSync(target)) return fail(file, `missing image ${src}`)
  if (/-light\.\w+$/.test(target) && !existsSync(target.replace(/-light(\.\w+)$/, "-dark$1")))
    fail(file, `missing dark variant of ${src}`)
}
// ```mermaid blocks need title="…" (caption) and alt="…" (description for screen readers).
for (const file of pages) {
  const text = readFileSync(file, "utf8")
  for (const m of text.matchAll(/^```mermaid(.*)$/gm)) {
    if (!/\btitle="[^"]+"/.test(m[1])) fail(file, 'mermaid diagram without title="…"')
    if (!/\balt="[^"]{20,}"/.test(m[1]))
      fail(file, 'mermaid diagram without alt="…" (a sentence or more)')
  }
  for (const m of text.matchAll(/<img\b[^>]*>/g))
    if (!/\balt="[^"]+"/.test(m[0])) fail(file, `<img> without alt text`)
}

if (errors.length) {
  console.error(errors.join("\n"))
  console.error(`\n${errors.length} problem(s)`)
  process.exit(1)
}
console.log(`content ok: ${areas.length} areas, ${pages.length} pages`)
