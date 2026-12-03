import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import {
  index,
  integer,
  nodePostgresDriver,
  pgEnum,
  pgTable,
  policy,
  sql,
  text,
  vector,
  type Driver,
} from "../src/index.js"
import { generateMigration, migrate, readMigrations } from "../src/migrate/index.js"
import { schemaVersion } from "./fixtures/evolution.js"
import { PG_URL, pgTestSchema, type PgTestSchema } from "./support/pg.js"

/** PostgreSQL-only features in two versions. */
function pgFeatures(version: 1 | 2) {
  const status = pgEnum(
    "item_status",
    version === 1 ? ["draft", "live"] : ["draft", "review", "live"],
  )
  const items = pgTable(
    "items",
    {
      id: integer().primaryKey().identity(),
      status: status().notNull().default("draft"),
      owner: text().notNull(),
      // Version 2 widens the type: data stays, the migration is destructive by rule.
      score: version === 1 ? integer() : text(),
      embedding: vector(undefined, { dimensions: 3 }),
    },
    (t) => [
      index("items_embedding_idx")
        .using("hnsw")
        .on(t.embedding)
        .ops("vector_cosine_ops")
        .with(version === 1 ? { m: 16 } : { m: 24, ef_construction: 64 }),
      policy("items_owner", {
        for: "select",
        using: version === 1 ? sql`${t.owner} = current_user` : sql`${t.owner} = session_user`,
      }),
    ],
  )
  return { status, items }
}

describe.skipIf(!PG_URL)("migrations on PostgreSQL", () => {
  let ctx: PgTestSchema
  let driver: Driver
  let dir: string

  beforeAll(async () => {
    ctx = await pgTestSchema()
    driver = nodePostgresDriver(ctx.pool)
    dir = await mkdtemp(join(tmpdir(), "strata-pg-migrations-"))
  })
  afterAll(async () => {
    await ctx?.drop()
    if (dir) await rm(dir, { recursive: true, force: true })
  })

  const query = async (text: string) =>
    (await ctx.pool.query(text)).rows as Record<string, unknown>[]

  test("a schema evolves in place, concurrent runs apply each migration once", async () => {
    const out = join(dir, "evolution")
    await generateMigration({ schema: schemaVersion(1), dialect: "postgres", out })
    const runs = await Promise.all([
      migrate(driver, await readMigrations(out)),
      migrate(driver, await readMigrations(out)),
    ])
    expect(runs.flatMap((r) => r.applied)).toEqual(["0001_init"])
    await query("INSERT INTO users (name, email) VALUES ('Ada', 'ada@example.com')")
    await query("INSERT INTO posts (user_id, title) VALUES (1, 'Hello')")

    await generateMigration({ schema: schemaVersion(2), dialect: "postgres", out })
    await generateMigration({ schema: schemaVersion(3), dialect: "postgres", out })
    await expect(migrate(driver, await readMigrations(out))).rejects.toThrow(/allowDestructive/)
    const result = await migrate(driver, await readMigrations(out), { allowDestructive: true })
    expect(result.applied).toEqual(["0002_migration", "0003_migration"])
    expect(
      await query("SELECT u.name, u.active, p.title FROM posts p JOIN users u ON u.id = p.user_id"),
    ).toEqual([{ name: "Ada", active: true, title: "Hello" }])
    expect(await query("SELECT id FROM strata_migrations ORDER BY id")).toEqual([
      { id: "0001_init" },
      { id: "0002_migration" },
      { id: "0003_migration" },
    ])
  })

  test("enums, pgvector indexes, policies and type changes", async () => {
    const out = join(dir, "features")
    const first = await generateMigration({ schema: pgFeatures(1), dialect: "postgres", out })
    expect(first.plan.statements.slice(0, 2)).toEqual([
      "CREATE EXTENSION IF NOT EXISTS vector",
      `CREATE TYPE "item_status" AS ENUM ('draft', 'live')`,
    ])
    expect(first.plan.statements).toContain(
      'CREATE INDEX "items_embedding_idx" ON "items" USING hnsw ("embedding" vector_cosine_ops) WITH (m = 16)',
    )
    expect(first.plan.statements).toContain(
      'CREATE POLICY "items_owner" ON "items" AS PERMISSIVE FOR SELECT TO public USING ("owner" = current_user)',
    )
    await migrate(driver, await readMigrations(out), { table: "features_migrations" })
    await query("INSERT INTO items (owner, score, embedding) VALUES ('ada', 7, '[1,0,0]')")

    const second = await generateMigration({ schema: pgFeatures(2), dialect: "postgres", out })
    expect(second.plan.destructive).toEqual(["change type of items.score (integer -> text)"])
    expect(second.plan.statements).toEqual([
      `ALTER TYPE "item_status" ADD VALUE IF NOT EXISTS 'review' AFTER 'draft'`,
      'DROP POLICY IF EXISTS "items_owner" ON "items"',
      'DROP INDEX IF EXISTS "items_embedding_idx"',
      'ALTER TABLE "items" ALTER COLUMN "score" SET DATA TYPE text USING "score"::text',
      'CREATE POLICY "items_owner" ON "items" AS PERMISSIVE FOR SELECT TO public USING ("owner" = session_user)',
      'CREATE INDEX "items_embedding_idx" ON "items" USING hnsw ("embedding" vector_cosine_ops) WITH (m = 24, ef_construction = 64)',
    ])
    await migrate(driver, await readMigrations(out), {
      table: "features_migrations",
      allowDestructive: true,
    })
    expect(await query("SELECT score, status::text FROM items")).toEqual([
      { score: "7", status: "draft" },
    ])
    await query("UPDATE items SET status = 'review'")
    expect(
      await query(
        "SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE oid = 'items'::regclass",
      ),
    ).toEqual([{ relrowsecurity: true, relforcerowsecurity: false }])
    const [definition] = await query(
      "SELECT indexdef FROM pg_indexes WHERE indexname = 'items_embedding_idx'",
    )
    expect(String(definition?.indexdef)).toContain("WITH (m='24', ef_construction='64')")
  })
})
