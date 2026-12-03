import type { Driver } from "../driver.js"
import { StrataError } from "../errors.js"
import type { Migration } from "./files.js"

export class MigrationError extends StrataError {
  override name = "MigrationError"
}

export interface MigrateOptions {
  /** Run migrations marked `-- strata:destructive` (dropped tables or columns, changed types). */
  allowDestructive?: boolean
  /** The table that records applied migrations (default `strata_migrations`). */
  table?: string
  /** Called before each migration runs. */
  onMigration?: (migration: Migration) => void
}

export interface MigrateResult {
  applied: string[]
  /** Already applied before this run. */
  skipped: string[]
}

/** A fixed key for `pg_advisory_xact_lock`: one migrator per database at a time. */
const LOCK_KEY = 0x5374726174 // "Strat"

function quote(name: string): string {
  if (!/^[A-Za-z_][\w$]*$/.test(name)) throw new MigrationError(`invalid table name ${name}`)
  return `"${name}"`
}

/**
 * Applies the migrations that have not run yet, in order. On PostgreSQL every migration runs in
 * its own transaction under an advisory lock, so concurrent deploys apply each one once. On SQLite
 * every migration is one batch, which is a single request (and transaction) on the binding.
 */
export async function migrate(
  driver: Driver,
  migrations: Migration[],
  options: MigrateOptions = {},
): Promise<MigrateResult> {
  const table = quote(options.table ?? "strata_migrations")
  const pg = driver.dialect === "postgres"
  const ensure = pg
    ? `CREATE TABLE IF NOT EXISTS ${table} (id text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())`
    : `CREATE TABLE IF NOT EXISTS ${table} (id text PRIMARY KEY, checksum text NOT NULL, applied_at text NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')))`
  const lock = { sql: `SELECT pg_advisory_xact_lock(${LOCK_KEY})`, params: [] }

  const applied = new Map<string, string>()
  const load = async (d: Driver) => {
    const rows = await d.execute({ sql: `SELECT id, checksum FROM ${table}`, params: [] })
    applied.clear()
    for (const [id, checksum] of rows.rows) applied.set(String(id), String(checksum))
  }
  if (pg) {
    await driver.transaction(async (tx) => {
      await tx.execute(lock)
      await tx.execute({ sql: ensure, params: [] })
      await load(tx)
    })
  } else {
    await driver.execute({ sql: ensure, params: [] })
    await load(driver)
  }

  const ids = new Set<string>()
  for (const m of migrations) {
    if (ids.has(m.id)) throw new MigrationError(`migration ${m.id} twice`)
    ids.add(m.id)
    const checksum = applied.get(m.id)
    if (checksum !== undefined && checksum !== m.checksum)
      throw new MigrationError(`migration ${m.id} was changed after it was applied`)
  }
  const pending = migrations.filter((m) => !applied.has(m.id))
  const blocked = pending.filter((m) => m.destructive.length)
  if (blocked.length && !options.allowDestructive) {
    const reasons = blocked.map((m) => `${m.id}: ${m.destructive.join("; ")}`).join("\n  ")
    throw new MigrationError(
      `destructive migrations need allowDestructive (--allow-destructive):\n  ${reasons}`,
    )
  }

  const result: MigrateResult = {
    applied: [],
    skipped: migrations.filter((m) => applied.has(m.id)).map((m) => m.id),
  }
  const record = {
    sql: `INSERT INTO ${table} (id, checksum) VALUES (?, ?)`,
    params: [] as unknown[],
  }
  for (const m of pending) {
    options.onMigration?.(m)
    if (pg) {
      const ran = await driver.transaction(async (tx) => {
        await tx.execute(lock)
        const done = await tx.execute({
          sql: `SELECT 1 FROM ${table} WHERE id = $1`,
          params: [m.id],
        })
        if (done.rows.length) return false // another deploy got there first
        for (const statement of m.statements) await tx.execute({ sql: statement, params: [] })
        await tx.execute({
          sql: `INSERT INTO ${table} (id, checksum) VALUES ($1, $2)`,
          params: [m.id, m.checksum],
        })
        return true
      })
      if (ran) result.applied.push(m.id)
      else result.skipped.push(m.id)
      continue
    }
    // The record goes first: a concurrent run fails on its primary key before touching anything.
    const statements = [
      { ...record, params: [m.id, m.checksum] },
      ...m.statements.map((s) => ({ sql: s, params: [] })),
    ]
    if (m.foreignKeysOff) await driver.execute({ sql: "PRAGMA foreign_keys = OFF", params: [] })
    try {
      await driver.batch(statements)
    } catch (err) {
      await load(driver)
      if (applied.get(m.id) === m.checksum) {
        result.skipped.push(m.id) // another run applied it meanwhile
        continue
      }
      throw err
    } finally {
      if (m.foreignKeysOff) await driver.execute({ sql: "PRAGMA foreign_keys = ON", params: [] })
    }
    if (m.foreignKeysOff) {
      const violations = await driver.execute({ sql: "PRAGMA foreign_key_check", params: [] })
      if (violations.rows.length)
        throw new MigrationError(
          `migration ${m.id} left ${violations.rows.length} rows that violate foreign keys`,
        )
    }
    result.applied.push(m.id)
  }
  return result
}
