import type { DialectName } from "../dialect.js"
import type { Driver } from "../driver.js"
import { diffSnapshots, type MigrationPlan } from "./diff.js"
import { readSnapshot, writeMigration } from "./files.js"
import { snapshotSchema, type Snapshot } from "./snapshot.js"

export interface GenerateOptions {
  schema: Record<string, unknown> | readonly unknown[]
  dialect: DialectName
  /** Folder of the migration files and the snapshot. */
  out: string
  /** Name part of the file (default `init` for the first migration, else `migration`). */
  name?: string
}

export interface GenerateResult {
  /** The written file, or undefined when the schema has not changed. */
  file: string | undefined
  plan: MigrationPlan
  snapshot: Snapshot
}

/** Compares the schema with the last snapshot and writes the next migration file. */
export async function generateMigration(options: GenerateOptions): Promise<GenerateResult> {
  const previous = await readSnapshot(options.out)
  const snapshot = snapshotSchema(options.schema, options.dialect)
  const plan = diffSnapshots(previous, snapshot)
  if (!plan.statements.length) return { file: undefined, plan, snapshot }
  const name = options.name ?? (previous ? "migration" : "init")
  const file = await writeMigration(options.out, name, plan, snapshot)
  return { file, plan, snapshot }
}

/** Whether the schema has changes without a generated migration (for gates). */
export async function pendingChanges(
  options: Omit<GenerateOptions, "name">,
): Promise<MigrationPlan> {
  return diffSnapshots(
    await readSnapshot(options.out),
    snapshotSchema(options.schema, options.dialect),
  )
}

/**
 * Creates the schema in an empty database in one batch, without migration files (tests,
 * prototypes). Production databases use generated migrations and {@link migrate}.
 */
export async function createSchema(
  driver: Driver,
  schema: Record<string, unknown> | readonly unknown[],
): Promise<void> {
  const statements = diffSnapshots(undefined, snapshotSchema(schema, driver.dialect)).statements
  await driver.batch(statements.map((s) => ({ sql: s, params: [] })))
}
