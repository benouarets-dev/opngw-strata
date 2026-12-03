import { createHash } from "node:crypto"
import { mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { StrataError } from "../errors.js"
import type { MigrationPlan } from "./diff.js"
import type { Snapshot } from "./snapshot.js"

/** Separates statements in a migration file; each statement runs on its own. */
export const STATEMENT_BREAK = "-- strata:break"
/** Marks a migration that may lose data; `migrate` needs `allowDestructive` to run it. */
export const DESTRUCTIVE_MARKER = "-- strata:destructive"
/** Marks a SQLite migration that rebuilds tables: foreign keys are off while it runs. */
export const FOREIGN_KEYS_OFF_MARKER = "-- strata:foreign-keys-off"

export const SNAPSHOT_FILE = "snapshot.json"

/** A migration file as `migrate` runs it. */
export interface Migration {
  /** File name without `.sql`, e.g. `0001_init`; the key in the migrations table. */
  id: string
  statements: string[]
  /** SHA-256 of the file; an applied migration must not change. */
  checksum: string
  /** Reasons from the `-- strata:destructive` header; empty when the migration is safe. */
  destructive: string[]
  foreignKeysOff: boolean
}

/** Renders a plan as the text of a migration file. */
export function renderMigration(plan: MigrationPlan): string {
  const header: string[] = []
  for (const reason of plan.destructive) header.push(`${DESTRUCTIVE_MARKER} ${reason}`)
  if (plan.foreignKeysOff) header.push(FOREIGN_KEYS_OFF_MARKER)
  const body = plan.statements.map((s) => `${s};`).join(`\n${STATEMENT_BREAK}\n`)
  return (header.length ? `${header.join("\n")}\n` : "") + body + "\n"
}

/** Parses the text of a migration file. */
export function parseMigration(id: string, text: string): Migration {
  const destructive: string[] = []
  let foreignKeysOff = false
  for (const line of text.split("\n")) {
    const trimmed = line.trim()
    if (trimmed.startsWith(DESTRUCTIVE_MARKER))
      destructive.push(trimmed.slice(DESTRUCTIVE_MARKER.length).trim() || "destructive")
    else if (trimmed === FOREIGN_KEYS_OFF_MARKER) foreignKeysOff = true
  }
  const statements = text
    .split(/^[ \t]*-- strata:break[ \t]*$/m)
    .map((chunk) =>
      chunk
        .split("\n")
        .filter((line) => !/^\s*-- strata:/.test(line))
        .join("\n")
        .trim()
        .replace(/;\s*$/, ""),
    )
    .filter((s) => s.replace(/^\s*--.*$/gm, "").trim() !== "")
  const checksum = createHash("sha256").update(text).digest("hex")
  return { id, statements, checksum, destructive, foreignKeysOff }
}

const MIGRATION_FILE = /^(\d{4,})_[\w-]+\.sql$/

/** Reads the migration files of a folder in order. */
export async function readMigrations(dir: string): Promise<Migration[]> {
  let names: string[]
  try {
    names = await readdir(dir)
  } catch (err) {
    if ((err as { code?: string }).code === "ENOENT") return []
    throw err
  }
  const files = names.filter((n) => MIGRATION_FILE.test(n)).sort()
  return Promise.all(
    files.map(async (file) =>
      parseMigration(file.replace(/\.sql$/, ""), await readFile(join(dir, file), "utf8")),
    ),
  )
}

/** The snapshot after the last generated migration, if any. */
export async function readSnapshot(dir: string): Promise<Snapshot | undefined> {
  try {
    return JSON.parse(await readFile(join(dir, SNAPSHOT_FILE), "utf8")) as Snapshot
  } catch (err) {
    if ((err as { code?: string }).code === "ENOENT") return undefined
    throw err
  }
}

async function writeAtomic(path: string, text: string): Promise<void> {
  await writeFile(`${path}.tmp`, text)
  await rename(`${path}.tmp`, path)
}

/** Writes the next migration file and the new snapshot; returns the file name. */
export async function writeMigration(
  dir: string,
  name: string,
  plan: MigrationPlan,
  snapshot: Snapshot,
): Promise<string> {
  if (!/^[\w-]+$/.test(name))
    throw new StrataError(`migration name ${name}: use letters, digits, _ and -`)
  await mkdir(dir, { recursive: true })
  const existing = (await readdir(dir)).map((n) => MIGRATION_FILE.exec(n)?.[1]).filter(Boolean)
  const next = Math.max(0, ...existing.map(Number)) + 1
  const file = `${String(next).padStart(4, "0")}_${name}.sql`
  await writeFile(join(dir, file), renderMigration(plan), { flag: "wx" })
  await writeAtomic(join(dir, SNAPSHOT_FILE), JSON.stringify(snapshot, null, 2) + "\n")
  return file
}
