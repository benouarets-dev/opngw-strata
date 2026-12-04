import { afterAll, beforeAll, describe, expect, test } from "vitest"
import {
  asc,
  bindingDriver,
  createDb,
  desc,
  eq,
  excluded,
  openSqlite,
  sql,
  UnsupportedError,
  type Database,
  type Driver,
} from "../src/index.js"
import * as schema from "./schema.js"
import { createSchema } from "../src/migrate/index.js"
import { customers, orderLines, orderTags, orders, tags } from "./schema.js"
import { fakeSqliteBinding, sdkSqliteBinding } from "./support/fake-binding.js"

/** Counts binding requests (round trips) where the driver has them. */
interface Target {
  driver: Driver
  requests?: () => number
}

const fake = await fakeSqliteBinding()
const sdk = await sdkSqliteBinding()
afterAll(() => sdk?.close())

const drivers: [string, () => Promise<Target>][] = [
  ["node:sqlite", async () => ({ driver: await openSqlite(":memory:") })],
  [
    "SQLite binding (in-process stand-in)",
    () => Promise.resolve({ driver: bindingDriver(fake), requests: () => fake.requests }),
  ],
]
if (sdk) {
  drivers.push([
    "SQLite binding (@opngw/sdk over RPC v1)",
    () => Promise.resolve({ driver: bindingDriver(sdk), requests: () => sdk.requests }),
  ])
}

describe.each(drivers)("Strata on %s", (label, open) => {
  let db: Database<typeof schema>
  let requests: (() => number) | undefined

  beforeAll(async () => {
    const target = await open()
    await createSchema(target.driver, schema)
    requests = target.requests
    db = createDb(target.driver, { schema })
  })

  test("insert, returning and select round-trip types", async () => {
    const [ada] = await db
      .insert(customers)
      .values({ name: "Ada", email: "ada@example.com", vip: true })
      .returning()
    expect(ada).toMatchObject({ id: 1, name: "Ada", vip: true })
    expect(ada!.createdAt).toBeInstanceOf(Date)
    const res = await db.insert(customers).values([
      { name: "Bob", email: "bob@example.com" },
      { name: "Cy", email: "cy@example.com" },
    ])
    expect(res.changes).toBe(2)

    const [order] = await db
      .insert(orders)
      .values({ customerId: 1, meta: { source: "web" } })
      .returning({ id: orders.id, ref: orders.ref })
    expect(order!.ref).toMatch(/^[0-9a-f-]{36}$/)
    await db.insert(orders).values([{ customerId: 1, status: "paid" }, { customerId: 2 }])
    await db.insert(orderLines).values([
      { orderId: 1, sku: "a", price: 2.5, quantity: 2 },
      { orderId: 1, sku: "b", price: 1 },
      { orderId: 2, sku: "c", price: 10 },
      { orderId: 3, sku: "d", price: 3 },
    ])

    const rows = await db
      .select()
      .from(orders)
      .where(eq(orders.customerId, 1))
      .orderBy(asc(orders.id))
    expect(rows.map((r) => [r.id, r.status, r.meta])).toEqual([
      [1, "open", { source: "web" }],
      [2, "paid", null],
    ])
    const vip = await db
      .select({ name: customers.name, vip: customers.vip })
      .from(customers)
      .orderBy(asc(customers.id))
    expect(vip).toEqual([
      { name: "Ada", vip: true },
      { name: "Bob", vip: false },
      { name: "Cy", vip: false },
    ])
  })

  test("joins and aggregates", async () => {
    const joined = await db
      .select()
      .from(customers)
      .leftJoin(orders, eq(orders.customerId, customers.id))
      .orderBy(asc(customers.id), asc(orders.id))
    expect(joined.map((r) => [r.customers.name, r.orders?.id ?? null])).toEqual([
      ["Ada", 1],
      ["Ada", 2],
      ["Bob", 3],
      ["Cy", null],
    ])
    const totals = await db
      .select({
        customer: customers.name,
        total: sql<number>`sum(${orderLines.quantity} * ${orderLines.price})`,
      })
      .from(customers)
      .innerJoin(orders, eq(orders.customerId, customers.id))
      .innerJoin(orderLines, eq(orderLines.orderId, orders.id))
      .groupBy(customers.name)
      .orderBy(desc(sql`2`))
    expect(totals).toEqual([
      { customer: "Ada", total: 16 },
      { customer: "Bob", total: 3 },
    ])
  })

  test("relational queries load relations without N+1", async () => {
    const before = requests?.() ?? 0
    const result = await db.query.customers.findMany({
      orderBy: (c, { asc }) => [asc(c.id)],
      with: {
        orders: {
          orderBy: (o, { asc }) => [asc(o.id)],
          with: { lines: { columns: { sku: true } } },
        },
      },
    })
    if (requests) expect(requests() - before).toBe(3)
    expect(
      result.map((c) => [c.name, c.orders.map((o) => [o.id, o.lines.map((l) => l.sku)])]),
    ).toEqual([
      [
        "Ada",
        [
          [1, ["a", "b"]],
          [2, ["c"]],
        ],
      ],
      ["Bob", [[3, ["d"]]]],
      ["Cy", []],
    ])
    const first = await db.query.orderLines.findFirst({
      where: (l, { eq }) => eq(l.sku, "d"),
      with: { order: { with: { customer: true } } },
    })
    expect(first?.order?.customer?.name).toBe("Bob")
    const limited = await db.query.customers.findMany({
      where: (c, { eq }) => eq(c.id, 1),
      with: { orders: { limit: 1, orderBy: (o, { desc }) => [desc(o.id)] } },
    })
    expect(limited[0]!.orders.map((o) => o.id)).toEqual([2])
  })

  test("many-to-many relations through a join table", async () => {
    const made = await db
      .insert(tags)
      .values([{ name: "red" }, { name: "blue" }, { name: "green" }])
      .returning()
    const [red, blue, green] = made
    // Portable generators (and $defaultFn, which wins in TypeScript).
    expect(red!.id).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/)
    expect(red!.uid).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    )
    expect(red!.code).toBe("js-code")
    expect(red!.slug).toMatch(/^[A-Za-z0-9_-]{21}$/)
    expect(red!.seenAt).toBeInstanceOf(Date)
    await db.insert(orderTags).values([
      { orderId: 1, tagId: red!.id },
      { orderId: 1, tagId: blue!.id },
      { orderId: 2, tagId: blue!.id },
      { orderId: 3, tagId: green!.id },
    ])
    const before = requests?.() ?? 0
    const result = await db.query.orders.findMany({
      columns: { id: true },
      orderBy: (o, { asc }) => [asc(o.id)],
      with: { tags: { columns: { name: true }, orderBy: (t, { asc }) => [asc(t.name)] } },
    })
    if (requests) expect(requests() - before).toBe(2)
    expect(result).toEqual([
      { id: 1, tags: [{ name: "blue" }, { name: "red" }] },
      { id: 2, tags: [{ name: "blue" }] },
      { id: 3, tags: [{ name: "green" }] },
    ])
    const back = await db.query.tags.findMany({
      where: (t, { eq }) => eq(t.name, "blue"),
      with: {
        orders: {
          orderBy: (o, { desc }) => [desc(o.id)],
          limit: 1,
          with: { customer: { columns: { name: true } } },
        },
      },
    })
    expect(back.map((t) => [t.name, t.orders.map((o) => [o.id, o.customer?.name])])).toEqual([
      ["blue", [[2, "Ada"]]],
    ])
  })

  test("upserts on a unique index and the primary key, with returning", async () => {
    const [first] = await db
      .insert(tags)
      .values({ name: "red", hits: 5 })
      .onConflictDoUpdate({
        target: tags.name,
        set: { hits: sql`${tags.hits} + ${excluded(tags.hits)}` },
      })
      .returning({ id: tags.id, name: tags.name, hits: tags.hits })
    expect(first).toMatchObject({ name: "red", hits: 5 })
    const red = await db.select().from(tags).where(eq(tags.name, "red"))
    expect(red).toHaveLength(1)
    expect(first!.id).toBe(red[0]!.id)
    const skipped = await db
      .insert(tags)
      .values({ id: red[0]!.id, name: "other" })
      .onConflictDoNothing({ target: tags.id })
      .returning()
    expect(skipped).toEqual([])
    const fresh = await db
      .insert(tags)
      .values({ name: "violet" })
      .onConflictDoNothing({ target: tags.name })
      .returning({ name: tags.name })
    expect(fresh).toEqual([{ name: "violet" }])
    expect(() =>
      db
        .insert(tags)
        .values({ name: "x" })
        .onConflictDoUpdate({ target: customers.email, set: { hits: 1 } })
        .toSQL(),
    ).toThrow(/not a column of tags/)
  })

  test("update and delete with returning", async () => {
    const updated = await db
      .update(orders)
      .set({ status: "cancelled" })
      .where(eq(orders.id, 3))
      .returning({ id: orders.id, status: orders.status })
    expect(updated).toEqual([{ id: 3, status: "cancelled" }])
    const res = await db.delete(orderLines).where(eq(orderLines.sku, "b"))
    expect(res.changes).toBe(1)
  })

  test("batch is atomic", async () => {
    const [ins, count] = await db.batch([
      db.insert(customers).values({ name: "Dee", email: "dee@example.com" }),
      db.select({ n: sql<number>`count(*)` }).from(customers),
    ] as const)
    expect(ins.changes).toBe(1)
    expect(count[0]!.n).toBe(4)
    await expect(
      db.batch([
        db.insert(customers).values({ name: "Eve", email: "eve@example.com" }),
        db.insert(customers).values({ name: "Dup", email: "dee@example.com" }),
      ]),
    ).rejects.toThrow()
    expect(await db.select().from(customers).where(eq(customers.email, "eve@example.com"))).toEqual(
      [],
    )
  })

  test("transactions", async () => {
    if (label.includes("binding")) {
      await expect(db.transaction(() => Promise.resolve())).rejects.toBeInstanceOf(UnsupportedError)
      return
    }
    await expect(
      db.transaction(async (tx) => {
        await tx.insert(customers).values({ name: "Tx", email: "tx@example.com" })
        throw new Error("roll back")
      }),
    ).rejects.toThrow("roll back")
    expect(await db.select().from(customers).where(eq(customers.name, "Tx"))).toEqual([])
    const id = await db.transaction(async (tx) => {
      const [c] = await tx
        .insert(customers)
        .values({ name: "Tx", email: "tx@example.com" })
        .returning({ id: customers.id })
      return c!.id
    })
    expect(id).toBeGreaterThan(0)
  })

  test("raw execute", async () => {
    expect(await db.execute(sql`SELECT ${1} + ${2} AS three`)).toEqual([{ three: 3 }])
  })

  test("lastInsertId is exact: a number, the decimal string beyond 2^53", async () => {
    const small = await db.insert(customers).values({ name: "Row", email: "row@small.test" })
    expect(typeof small.lastInsertId).toBe("number")
    await db.execute(
      sql`INSERT INTO customers (id, name, email) VALUES (9007199254740993, 'Big', 'big0@row.test')`,
    )
    const big = await db.insert(customers).values({ name: "Big", email: "big@row.test" })
    expect(big.lastInsertId).toBe("9007199254740994")
  })
})
