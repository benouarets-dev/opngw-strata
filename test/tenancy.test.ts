import { afterAll, beforeAll, describe, expect, test } from "vitest"
import {
  asc,
  createDb,
  eq,
  integer,
  nodePostgresDriver,
  openSqlite,
  primaryKey,
  relations,
  sql,
  StrataError,
  table,
  tenant,
  text,
  type Database,
  type Driver,
  type InferInsert,
} from "../src/index.js"
import { createSchema, snapshotSchema } from "../src/migrate/index.js"
import { PG_URL, pgTestSchema, type PgTestSchema } from "./support/pg.js"

const notes = table(
  "notes",
  {
    id: integer().primaryKey().identity(),
    orgId: integer().notNull(),
    body: text().notNull(),
  },
  (t) => [tenant(t.orgId)],
)
const comments = table(
  "comments",
  {
    id: integer().primaryKey().identity(),
    orgId: integer().notNull(),
    noteId: integer()
      .notNull()
      .references(() => notes.id, { onDelete: "cascade" }),
    body: text().notNull(),
  },
  (t) => [tenant(t.orgId)],
)
/** A name is unique across tenants, so an upsert can hit another tenant's row. */
const labels = table(
  "labels",
  {
    id: integer().primaryKey().identity(),
    orgId: integer().notNull(),
    name: text().notNull().unique(),
    uses: integer().notNull().default(0),
  },
  (t) => [tenant(t.orgId)],
)
const noteLabels = table(
  "note_labels",
  {
    noteId: integer()
      .notNull()
      .references(() => notes.id, { onDelete: "cascade" }),
    labelId: integer()
      .notNull()
      .references(() => labels.id, { onDelete: "cascade" }),
    orgId: integer().notNull(),
  },
  (t) => [primaryKey(t.noteId, t.labelId), tenant(t.orgId)],
)
/** Not tenant-scoped: shared by every tenant. */
const plans = table("plans", { id: integer().primaryKey().identity(), name: text().notNull() })
const notesRelations = relations(notes, ({ many }) => ({
  comments: many(comments),
  labels: many(labels, { through: noteLabels }),
}))
const commentsRelations = relations(comments, ({ one }) => ({
  note: one(notes, { fields: [comments.noteId], references: [notes.id] }),
}))
const schema = {
  notes,
  comments,
  plans,
  labels,
  noteLabels,
  notesRelations,
  commentsRelations,
}

/** The same tenancy rules on both dialects: Strata scopes every query by the tenant column. */
function tenancySuite(open: () => Promise<{ db: Database<typeof schema>; admin: Driver }>) {
  let db: Database<typeof schema>
  let admin: Driver

  beforeAll(async () => {
    ;({ db, admin } = await open())
    // Rows of two tenants, written by the admin connection (no tenant).
    await admin.batch([
      {
        sql: "INSERT INTO notes (org_id, body) VALUES (1, 'a1'), (1, 'a2'), (2, 'b1')",
        params: [],
      },
      {
        sql: "INSERT INTO comments (org_id, note_id, body) VALUES (1, 1, 'c-a1'), (2, 3, 'c-b1')",
        params: [],
      },
      { sql: "INSERT INTO plans (name) VALUES ('free')", params: [] },
      { sql: "INSERT INTO labels (org_id, name) VALUES (1, 'l1'), (2, 'l2')", params: [] },
      // The second row points tenant 1's note at tenant 2's label: it must not leak.
      {
        sql: "INSERT INTO note_labels (note_id, label_id, org_id) VALUES (1, 1, 1), (1, 2, 1), (3, 2, 2)",
        params: [],
      },
    ])
  })

  test("reads, joins and relational queries see one tenant", async () => {
    await db.withTenant(1, async (t) => {
      expect((await t.select().from(notes).orderBy(asc(notes.id))).map((n) => n.body)).toEqual([
        "a1",
        "a2",
      ])
      const joined = await t
        .select({ note: notes.body, comment: comments.body })
        .from(comments)
        .innerJoin(notes, eq(comments.noteId, notes.id))
      expect(joined).toEqual([{ note: "a1", comment: "c-a1" }])
      const tree = await t.query.notes.findMany({
        orderBy: (n, { asc }) => [asc(n.id)],
        with: { comments: { columns: { body: true } } },
      })
      expect(tree.map((n) => [n.body, n.comments.map((c) => c.body)])).toEqual([
        ["a1", ["c-a1"]],
        ["a2", []],
      ])
      // Many-to-many: the join table and the target are both scoped.
      const labelled = await t.query.notes.findMany({
        columns: { body: true },
        orderBy: (n, { asc }) => [asc(n.id)],
        with: { labels: { columns: { name: true } } },
      })
      expect(labelled).toEqual([
        { body: "a1", labels: [{ name: "l1" }] },
        { body: "a2", labels: [] },
      ])
      const viaJoin = await t
        .select({ note: notes.body, label: labels.name })
        .from(notes)
        .innerJoin(noteLabels, eq(noteLabels.noteId, notes.id))
        .innerJoin(labels, eq(labels.id, noteLabels.labelId))
      expect(viaJoin).toEqual([{ note: "a1", label: "l1" }])
      // Tables without a tenant column stay shared.
      expect(await t.select({ name: plans.name }).from(plans)).toEqual([{ name: "free" }])
    })
    await db.withTenant(2, async (t) => {
      expect(await t.query.notes.findFirst({ columns: { body: true } })).toEqual({ body: "b1" })
    })
  })

  test("upserts update rows of the tenant only", async () => {
    await db.withTenant(1, async (t) => {
      const [own] = await t
        .insert(labels)
        .values({ name: "l1" } as InferInsert<typeof labels>)
        .onConflictDoUpdate({ target: labels.name, set: { uses: sql`${labels.uses} + 1` } })
        .returning({ name: labels.name, uses: labels.uses, orgId: labels.orgId })
      expect(own).toEqual({ name: "l1", uses: 1, orgId: 1 })
      expect(() =>
        t
          .insert(labels)
          .values({ name: "l1" } as InferInsert<typeof labels>)
          .onConflictDoUpdate({ target: labels.name, set: { orgId: 2 } })
          .toSQL(),
      ).toThrow(/another tenant/)
    })
    // On PostgreSQL the refused upsert aborts its transaction: its own withTenant.
    await db.withTenant(1, async (t) => {
      const foreign = t
        .insert(labels)
        .values({ name: "l2" } as InferInsert<typeof labels>)
        .onConflictDoUpdate({ target: labels.name, set: { uses: 99 } })
        .returning()
      if (t.dialect.name === "postgres") {
        // Row-level security refuses to touch the other tenant's row.
        await expect(foreign).rejects.toMatchObject({ code: "42501" })
      } else {
        expect(await foreign).toEqual([])
      }
    })
    const uses = await admin.execute({
      sql: "SELECT name, uses FROM labels ORDER BY name",
      params: [],
    })
    expect(uses.rows.map(([n, u]) => [n, Number(u)])).toEqual([
      ["l1", 1],
      ["l2", 0],
    ])
  })

  test("writes stay inside the tenant", async () => {
    await db.withTenant(2, async (t) => {
      // The insert type still asks for the tenant column (see README); Strata fills it in.
      const [created] = await t
        .insert(notes)
        .values({ body: "b2" } as InferInsert<typeof notes>)
        .returning()
      expect(created).toMatchObject({ orgId: 2, body: "b2" })
      expect(() => t.insert(notes).values({ orgId: 1, body: "sneaky" }).toSQL()).toThrow(
        StrataError,
      )
      const updated = await t.update(notes).set({ body: "changed" }).returning({ id: notes.id })
      expect(updated.map((u) => u.id).sort()).toEqual([3, created!.id])
      expect(() => t.update(notes).set({ orgId: 1 }).toSQL()).toThrow(/another tenant/)
      expect((await t.delete(comments)).changes).toBe(1)
    })
    // Tenant 1 is untouched.
    const rows = await admin.execute({
      sql: "SELECT body FROM notes WHERE org_id = 1 ORDER BY id",
      params: [],
    })
    expect(rows.rows.flat()).toEqual(["a1", "a2"])
    const left = await admin.execute({ sql: "SELECT body FROM comments", params: [] })
    expect(left.rows.flat()).toEqual(["c-a1"])
  })
}

describe("tenancy on SQLite (node:sqlite)", () => {
  tenancySuite(async () => {
    const driver = await openSqlite(":memory:")
    await createSchema(driver, schema)
    return { db: createDb(driver, { schema }), admin: driver }
  })

  test("the SQLite schema has no row-level security", () => {
    expect(snapshotSchema(schema, "sqlite").tables.notes).not.toHaveProperty("policies")
  })
})

describe.skipIf(!PG_URL)("tenancy on PostgreSQL (Strata scoping and row-level security)", () => {
  let ctx: PgTestSchema
  let app: Database<typeof schema>

  tenancySuite(async () => {
    ctx = await pgTestSchema("strata_tenancy")
    const admin = nodePostgresDriver(ctx.pool)
    await createSchema(admin, schema)
    // The application connects as a role without superuser rights, so the policies apply to it.
    app = createDb(nodePostgresDriver(await ctx.appPool()), { schema })
    return { db: app, admin }
  })
  afterAll(() => ctx?.drop())

  test("the migration declares the tenant policy and forces row-level security", () => {
    const notesTable = snapshotSchema(schema, "postgres").tables.notes!
    expect(notesTable.rls).toEqual({ enabled: true, force: true })
    expect(notesTable.policies).toEqual({
      notes_tenant_isolation:
        `CREATE POLICY "notes_tenant_isolation" ON "notes" AS PERMISSIVE FOR ALL TO public ` +
        `USING ("org_id" = NULLIF(current_setting('app.tenant_id', true), '')::integer) ` +
        `WITH CHECK ("org_id" = NULLIF(current_setting('app.tenant_id', true), '')::integer)`,
    })
  })

  test("raw SQL is isolated by the policy, not only by Strata", async () => {
    await app.withTenant(1, async (t) => {
      const rows = await t.execute<{ body: string }>(sql`SELECT body FROM notes ORDER BY id`)
      expect(rows.map((r) => r.body)).toEqual(["a1", "a2"])
      await expect(
        t.execute(sql`INSERT INTO notes (org_id, body) VALUES (2, 'raw')`),
      ).rejects.toMatchObject({ code: "42501" }) // new row violates row-level security policy
    })
  })

  test("outside withTenant the application role sees no tenant rows", async () => {
    expect(await app.select().from(notes)).toEqual([])
    expect(await app.select({ name: plans.name }).from(plans)).toEqual([{ name: "free" }])
  })

  test("tenants run in parallel and transactions nest inside withTenant", async () => {
    const [one, two] = await Promise.all([
      app.withTenant(1, (t) => t.execute<{ n: string }>(sql`SELECT count(*) AS n FROM notes`)),
      app.withTenant(2, (t) => t.execute<{ n: string }>(sql`SELECT count(*) AS n FROM notes`)),
    ])
    expect([Number(one[0]!.n), Number(two[0]!.n)]).toEqual([2, 2])

    await app.withTenant(1, async (t) => {
      await expect(
        t.transaction(async (tx) => {
          await tx.insert(notes).values({ orgId: 1, body: "rolled back" })
          throw new Error("undo")
        }),
      ).rejects.toThrow("undo")
      await t.transaction(async (tx) => {
        await tx.insert(notes).values({ orgId: 1, body: "a3" })
      })
      expect((await t.select({ body: notes.body }).from(notes)).map((n) => n.body)).toEqual([
        "a1",
        "a2",
        "a3",
      ])
    })
  })
})
