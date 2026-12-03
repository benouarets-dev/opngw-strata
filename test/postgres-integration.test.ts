import pg from "pg"
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import {
  asc,
  cosineDistance,
  createDb,
  desc,
  eq,
  ilike,
  innerProduct,
  l2Distance,
  nodePostgresClientDriver,
  nodePostgresDriver,
  sql,
  type Database,
} from "../src/index.js"
import { createSchema } from "../src/migrate/index.js"
import { documents } from "./pg-schema.js"
import * as portable from "./schema.js"
import { customers, orderLines, orders } from "./schema.js"
import { PG_URL, pgTestSchema, type PgTestSchema } from "./support/pg.js"

const schema = { ...portable, documents }

describe.skipIf(!PG_URL)("Strata on PostgreSQL (node-postgres)", () => {
  let ctx: PgTestSchema
  let db: Database<typeof schema>

  beforeAll(async () => {
    ctx = await pgTestSchema()
    const driver = nodePostgresDriver(ctx.pool)
    await createSchema(driver, schema)
    db = createDb(driver, { schema })
  })
  afterAll(() => ctx?.drop())

  test("portable tables: insert, returning, joins and aggregates", async () => {
    const [ada] = await db
      .insert(customers)
      .values({ name: "Ada", email: "ada@example.com", vip: true })
      .returning()
    expect(ada).toMatchObject({ id: 1, name: "Ada", vip: true })
    expect(ada!.createdAt).toBeInstanceOf(Date)
    await db.insert(customers).values({ name: "Bob", email: "bob@example.com" })
    const [order] = await db
      .insert(orders)
      .values({ customerId: 1, meta: { source: "web" } })
      .returning({ id: orders.id, ref: orders.ref, meta: orders.meta })
    expect(order!.ref).toMatch(/^[0-9a-f-]{36}$/)
    expect(order!.meta).toEqual({ source: "web" })
    await db.insert(orders).values({ customerId: 2, status: "paid" })
    await db.insert(orderLines).values([
      { orderId: 1, sku: "a", price: 2.5, quantity: 2 },
      { orderId: 2, sku: "b", price: 3 },
    ])

    const joined = await db
      .select({ name: customers.name, status: orders.status })
      .from(orders)
      .innerJoin(customers, eq(orders.customerId, customers.id))
      .orderBy(asc(orders.id))
    expect(joined).toEqual([
      { name: "Ada", status: "open" },
      { name: "Bob", status: "paid" },
    ])

    const totals = await db
      .select({
        customer: customers.name,
        total: sql<number>`sum(${orderLines.quantity} * ${orderLines.price})`.mapWith(Number),
      })
      .from(orderLines)
      .innerJoin(orders, eq(orderLines.orderId, orders.id))
      .innerJoin(customers, eq(orders.customerId, customers.id))
      .groupBy(customers.name)
      .orderBy(desc(sql`2`))
    expect(totals).toEqual([
      { customer: "Ada", total: 5 },
      { customer: "Bob", total: 3 },
    ])
    expect(
      await db.select({ name: customers.name }).from(customers).where(ilike(customers.name, "a%")),
    ).toEqual([{ name: "Ada" }])
  })

  test("relational queries", async () => {
    const result = await db.query.customers.findMany({
      orderBy: (c, { asc }) => [asc(c.id)],
      with: { orders: { with: { lines: { columns: { sku: true } } } } },
    })
    expect(result.map((c) => [c.name, c.orders.map((o) => o.lines.map((l) => l.sku))])).toEqual([
      ["Ada", [["a"]]],
      ["Bob", [["b"]]],
    ])
    const limited = await db.query.customers.findMany({
      with: { orders: { limit: 1, orderBy: (o, { desc }) => [desc(o.id)] } },
    })
    expect(limited.every((c) => c.orders.length === 1)).toBe(true)
  })

  test("PostgreSQL types round-trip", async () => {
    const body = new Uint8Array([0, 1, 254, 255])
    const createdAt = new Date("2026-01-02T03:04:05.678Z")
    const [doc] = await db
      .insert(documents)
      .values({
        title: "Manual",
        tags: ["guide", "it's"],
        scores: [3, 1, 2],
        data: { pages: 12, authors: ["Ada", "Bob"] },
        body,
        views: 9007199254740993n,
        size: 42,
        mood: "happy",
        published: true,
        createdAt,
        embedding: [1, 0, 0],
      })
      .returning()
    expect(doc).toMatchObject({
      title: "Manual",
      tags: ["guide", "it's"],
      scores: [3, 1, 2],
      data: { pages: 12, authors: ["Ada", "Bob"] },
      views: 9007199254740993n,
      size: 42,
      mood: "happy",
      published: true,
      createdAt,
      embedding: [1, 0, 0],
    })
    expect(doc!.body).toEqual(body)
    expect(Object.getPrototypeOf(doc!.body)).toBe(Uint8Array.prototype)
    expect(doc!.ref).toMatch(/^[0-9a-f-]{36}$/)

    const [defaults] = await db.insert(documents).values({ title: "Empty" }).returning()
    expect(defaults).toMatchObject({
      tags: [],
      scores: null,
      data: null,
      body: null,
      views: 0n,
      mood: null,
      published: false,
      embedding: null,
    })
    const jsonPath = await db
      .select({ title: documents.title })
      .from(documents)
      .where(sql`${documents.data} ->> 'pages' = '12' AND ${documents.tags} @> ARRAY['guide']`)
    expect(jsonPath).toEqual([{ title: "Manual" }])
  })

  test("pgvector: distances and nearest neighbours", async () => {
    await db.insert(documents).values([
      { title: "x", embedding: [0.9, 0.1, 0] },
      { title: "y", embedding: [0, 1, 0] },
      { title: "z", embedding: [0, 0, 1] },
    ])
    const query = [1, 0, 0]
    const nearest = await db
      .select({ title: documents.title, distance: l2Distance(documents.embedding, query) })
      .from(documents)
      .where(sql`${documents.embedding} IS NOT NULL`)
      .orderBy(l2Distance(documents.embedding, query))
      .limit(2)
    expect(nearest.map((n) => n.title)).toEqual(["Manual", "x"])
    expect(nearest[0]!.distance).toBe(0)
    expect(nearest[1]!.distance).toBeCloseTo(Math.sqrt(0.02))

    const [cos] = await db
      .select({
        cosine: cosineDistance(documents.embedding, query),
        inner: innerProduct(documents.embedding, query),
      })
      .from(documents)
      .where(eq(documents.title, "y"))
    expect(cos).toEqual({ cosine: 1, inner: -0 })
  })

  test("update, delete, batch and transactions", async () => {
    const updated = await db
      .update(documents)
      .set({ views: 10n, tags: ["new"] })
      .where(eq(documents.title, "Empty"))
      .returning({ views: documents.views, tags: documents.tags })
    expect(updated).toEqual([{ views: 10n, tags: ["new"] }])
    expect((await db.delete(documents).where(eq(documents.title, "z"))).changes).toBe(1)

    await expect(
      db.batch([
        db.insert(customers).values({ name: "Eve", email: "eve@example.com" }),
        db.insert(customers).values({ name: "Dup", email: "ada@example.com" }),
      ]),
    ).rejects.toMatchObject({ code: "23505" })
    expect(await db.select().from(customers).where(eq(customers.name, "Eve"))).toEqual([])

    await expect(
      db.transaction(async (tx) => {
        await tx.insert(customers).values({ name: "Tx", email: "tx@example.com" })
        throw new Error("roll back")
      }),
    ).rejects.toThrow("roll back")
    expect(await db.select().from(customers).where(eq(customers.name, "Tx"))).toEqual([])

    // A nested transaction is a savepoint: its failure leaves the outer one intact.
    const names = await db.transaction(async (tx) => {
      await tx.insert(customers).values({ name: "Outer", email: "outer@example.com" })
      await expect(
        tx.transaction(async (inner) => {
          await inner.insert(customers).values({ name: "Inner", email: "inner@example.com" })
          throw new Error("inner")
        }),
      ).rejects.toThrow("inner")
      return (await tx.select({ name: customers.name }).from(customers)).map((c) => c.name)
    })
    expect(names).toContain("Outer")
    expect(names).not.toContain("Inner")
  })

  test("the client driver serializes calls on one connection", async () => {
    const client = new pg.Client({
      connectionString: PG_URL,
      options: `-c search_path=${ctx.schema},public`,
    })
    await client.connect()
    try {
      const cdb = createDb(nodePostgresClientDriver(client), { schema })
      const [inTx, outside] = await Promise.all([
        cdb.transaction(async (tx) => {
          await tx.insert(customers).values({ name: "Client", email: "client@example.com" })
          return tx.select({ n: sql<number>`count(*)`.mapWith(Number) }).from(customers)
        }),
        cdb.select({ n: sql<number>`count(*)`.mapWith(Number) }).from(customers),
      ])
      expect(outside[0]!.n).toBe(inTx[0]!.n)
    } finally {
      await client.end()
    }
  })
})
