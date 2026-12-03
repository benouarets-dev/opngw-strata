import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import { main } from "../src/cli.js"
import { bindingDriver, integer, openSqlite, pgTable, policy, sql, table } from "../src/index.js"
import {
  diffSnapshots,
  generateMigration,
  migrate,
  MigrationError,
  parseMigration,
  readMigrations,
  snapshotSchema,
} from "../src/migrate/index.js"
import { schemaVersion } from "./fixtures/evolution.js"
import { fakeSqliteBinding } from "./support/fake-binding.js"

let dir: string
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "strata-migrations-"))
})
afterAll(() => rm(dir, { recursive: true, force: true }))

describe("planning", () => {
  test("adding a nullable column on SQLite is an ALTER, dropping one a rebuild", () => {
    const v1 = snapshotSchema(schemaVersion(1), "sqlite")
    const v2 = snapshotSchema(schemaVersion(2), "sqlite")
    const v3 = snapshotSchema(schemaVersion(3), "sqlite")
    const up = diffSnapshots(v1, v2)
    expect(up.destructive).toEqual([])
    expect(up.foreignKeysOff).toBe(false)
    expect(up.statements).toEqual([
      expect.stringMatching(/^CREATE TABLE "tags"/),
      'ALTER TABLE "users" ADD COLUMN "active" integer NOT NULL DEFAULT 1',
      'ALTER TABLE "users" ADD COLUMN "bio" text',
      'CREATE INDEX "posts_title_idx" ON "posts" ("title")',
    ])
    const down = diffSnapshots(v2, v3)
    expect(down.destructive).toEqual(["drop column users.bio", "drop table tags"])
    expect(down.foreignKeysOff).toBe(true)
    expect(down.statements).toContain('ALTER TABLE "__strata_new_users" RENAME TO "users"')
    expect(down.statements).toContain(
      'INSERT INTO "__strata_new_posts" ("id", "user_id", "title") SELECT "id", "user_id", "title" FROM "posts"',
    )
    expect(diffSnapshots(v3, v3).statements).toEqual([])
  })

  test("PostgreSQL alters in place", () => {
    const v2 = snapshotSchema(schemaVersion(2), "postgres")
    const v3 = snapshotSchema(schemaVersion(3), "postgres")
    expect(diffSnapshots(v2, v3)).toEqual({
      statements: [
        'ALTER TABLE "users" DROP COLUMN "bio"',
        'ALTER TABLE "posts" ALTER COLUMN "title" DROP NOT NULL',
        'DROP TABLE IF EXISTS "tags" CASCADE',
      ],
      destructive: ["drop column users.bio", "drop table tags"],
      foreignKeysOff: false,
    })
  })

  test("PostgreSQL-only features are refused on SQLite", () => {
    const docs = pgTable("docs", { id: integer().primaryKey() })
    expect(() => snapshotSchema({ docs }, "sqlite")).toThrow(/declared for postgres/)
    const secured = table("secured", { id: integer().primaryKey() }, () => [
      policy("p", { using: sql`true` }),
    ])
    expect(() => snapshotSchema({ secured }, "sqlite")).toThrow(/PostgreSQL only/)
  })

  test("migration files: statements, markers and comments", () => {
    const m = parseMigration(
      "0002_x",
      [
        "-- strata:destructive drop table a",
        "-- strata:foreign-keys-off",
        "-- hand-written note",
        "CREATE TABLE b (x text);",
        "-- strata:break",
        "INSERT INTO b VALUES ('a;b');",
        "",
      ].join("\n"),
    )
    expect(m.destructive).toEqual(["drop table a"])
    expect(m.foreignKeysOff).toBe(true)
    expect(m.statements).toEqual([
      "-- hand-written note\nCREATE TABLE b (x text)",
      "INSERT INTO b VALUES ('a;b')",
    ])
  })
})

describe("generate and migrate on SQLite", () => {
  test("a schema evolves without losing rows", async () => {
    const out = join(dir, "evolution")
    const first = await generateMigration({ schema: schemaVersion(1), dialect: "sqlite", out })
    expect(first.file).toBe("0001_init.sql")
    expect(
      (await generateMigration({ schema: schemaVersion(1), dialect: "sqlite", out })).file,
    ).toBeUndefined()

    const driver = await openSqlite(":memory:")
    expect(await migrate(driver, await readMigrations(out))).toEqual({
      applied: ["0001_init"],
      skipped: [],
    })
    await driver.batch([
      { sql: "INSERT INTO users (name, email) VALUES ('Ada', 'ada@example.com')", params: [] },
      { sql: "INSERT INTO posts (user_id, title) VALUES (1, 'Hello')", params: [] },
    ])

    const second = await generateMigration({
      schema: schemaVersion(2),
      dialect: "sqlite",
      out,
      name: "profiles",
    })
    expect(second.file).toBe("0002_profiles.sql")
    expect(await migrate(driver, await readMigrations(out))).toEqual({
      applied: ["0002_profiles"],
      skipped: ["0001_init"],
    })
    await driver.execute({ sql: "UPDATE users SET bio = 'math'", params: [] })

    const third = await generateMigration({ schema: schemaVersion(3), dialect: "sqlite", out })
    const text = await readFile(join(out, third.file!), "utf8")
    expect(text).toMatch(/^-- strata:destructive drop column users\.bio\n/)
    expect(text).toContain("-- strata:foreign-keys-off")

    await expect(migrate(driver, await readMigrations(out))).rejects.toThrow(
      /0003_migration: drop column users.bio; drop table tags/,
    )
    expect(await migrate(driver, await readMigrations(out), { allowDestructive: true })).toEqual({
      applied: ["0003_migration"],
      skipped: ["0001_init", "0002_profiles"],
    })
    // Rebuilding users did not cascade into posts; the columns and the index are as declared.
    const rows = await driver.execute({
      sql: "SELECT u.name, u.active, p.title FROM posts p JOIN users u ON u.id = p.user_id",
      params: [],
    })
    expect(rows.rows).toEqual([["Ada", 1, "Hello"]])
    const columns = await driver.execute({
      sql: "SELECT name FROM pragma_table_info('users')",
      params: [],
    })
    expect(columns.rows.flat()).toEqual(["id", "name", "email", "active"])
    const indexes = await driver.execute({
      sql: "SELECT name FROM sqlite_master WHERE type = 'index' AND name NOT LIKE 'sqlite_%' ORDER BY name",
      params: [],
    })
    expect(indexes.rows.flat()).toEqual(["posts_title_idx", "posts_user_idx", "users_email_key"])
    await driver.execute({ sql: "INSERT INTO posts (user_id) VALUES (1)", params: [] })
    await expect(
      driver.execute({ sql: "INSERT INTO posts (user_id, title) VALUES (99, 'x')", params: [] }),
    ).rejects.toThrow(/FOREIGN KEY/)

    // An applied migration must not change.
    await writeFile(
      join(out, "0001_init.sql"),
      "-- edited\n" + (await readFile(join(out, "0001_init.sql"), "utf8")),
    )
    await expect(migrate(driver, await readMigrations(out))).rejects.toBeInstanceOf(MigrationError)
    driver.close()
  })

  test("on the SQLite binding every migration is one request", async () => {
    const out = join(dir, "binding")
    await generateMigration({ schema: schemaVersion(1), dialect: "sqlite", out })
    await generateMigration({ schema: schemaVersion(2), dialect: "sqlite", out })
    const binding = await fakeSqliteBinding()
    const driver = bindingDriver(binding)
    const result = await migrate(driver, await readMigrations(out))
    expect(result.applied).toEqual(["0001_init", "0002_migration"])
    // migrations table + read applied + one batch per migration
    expect(binding.requests).toBe(4)
    expect((await migrate(driver, await readMigrations(out))).applied).toEqual([])
  })
})

describe("strata CLI", () => {
  test("generate, check and migrate with a config file", async () => {
    const out = join(dir, "cli")
    process.env.STRATA_TEST_OUT = out
    process.env.STRATA_TEST_DB = join(dir, "cli.db")
    const lines: string[] = []
    const io = { out: (l: string) => lines.push(l), err: (l: string) => lines.push(`! ${l}`) }
    const config = ["--config", "test/fixtures/cli/strata.config.ts"]

    expect(await main(["check", ...config], io)).toBe(1)
    expect(await main(["generate", ...config], io)).toBe(0)
    expect(await readdir(out)).toEqual(["0001_init.sql", "snapshot.json"])
    expect(await main(["generate", ...config], io)).toBe(0)
    expect(await main(["check", ...config], io)).toBe(0)
    expect(await main(["migrate", ...config], io)).toBe(0)
    expect(await main(["migrate", ...config], io)).toBe(0)
    expect(lines).toEqual([
      "! the schema has 4 changes without a migration: strata generate",
      "wrote 0001_init.sql (4 statements)",
      "no schema changes",
      "migrations are up to date with the schema",
      "applying 0001_init",
      "applied 1 migrations",
      "the database is up to date",
    ])
    expect(await main(["nope", ...config], io)).toBe(2)
    expect(await main([], io)).toBe(2)
  })
})
