// pgvector: vector indexes (vectorIndex and the generic index path), their migrations, and the
// distances as typed select fields and orderBy terms; against PostgreSQL with pgvector when
// STRATA_TEST_PG_URL is set (opngw ADR-0126 §3).

import { afterAll, beforeAll, describe, expect, expectTypeOf, test } from "vitest"
import {
  asc,
  cosineDistance,
  createDb,
  desc,
  index,
  innerProduct,
  integer,
  isNotNull,
  l1Distance,
  l2Distance,
  nodePostgresDriver,
  pgTable,
  StrataError,
  table,
  text,
  vector,
  vectorIndex,
  vectorMetric,
  type Database,
  type Driver,
} from "../src/index.js"
import { createSchema, diffSnapshots, generateGo, snapshotSchema } from "../src/migrate/index.js"
import type { TableExtra } from "../src/table.js"
import { PG_URL, pgTestSchema, type PgTestSchema } from "./support/pg.js"

function docs(extras: (t: { embedding: ReturnType<typeof embedding> }) => TableExtra[]) {
  return pgTable(
    "docs",
    { id: integer().primaryKey().identity(), title: text().notNull(), embedding: embedding() },
    (t) => extras(t),
  )
}

function embedding() {
  return vector(undefined, { dimensions: 3 })
}

function ddl(extras: (t: { embedding: ReturnType<typeof embedding> }) => TableExtra[]) {
  return snapshotSchema({ docs: docs(extras) }, "postgres").tables.docs!.indexes
}

describe("vectorIndex", () => {
  test("HNSW with pgvector's defaults left out of WITH", () => {
    expect(
      ddl((t) => [vectorIndex("docs_embedding_idx").on(t.embedding).hnsw({ metric: "cosine" })]),
    ).toEqual({
      docs_embedding_idx:
        'CREATE INDEX "docs_embedding_idx" ON "docs" USING hnsw ("embedding" vector_cosine_ops)',
    })
    expect(
      ddl((t) => [
        vectorIndex("e").on(t.embedding).hnsw({ metric: "l2", m: 24, efConstruction: 100 }),
      ]).e,
    ).toBe(
      'CREATE INDEX "e" ON "docs" USING hnsw ("embedding" vector_l2_ops) WITH (m = 24, ef_construction = 100)',
    )
    expect(ddl((t) => [vectorIndex("e").on(t.embedding).hnsw({ metric: "l1", m: 16 })]).e).toBe(
      'CREATE INDEX "e" ON "docs" USING hnsw ("embedding" vector_l1_ops) WITH (m = 16)',
    )
  })

  test("every metric's operator class; euclidean is l2", () => {
    const ops = (metric: "cosine" | "l2" | "euclidean" | "innerProduct" | "l1") =>
      ddl((t) => [vectorIndex("e").on(t.embedding).hnsw({ metric })]).e!.match(
        /\((?:"embedding") (\w+)\)/,
      )![1]
    expect(ops("cosine")).toBe("vector_cosine_ops")
    expect(ops("l2")).toBe("vector_l2_ops")
    expect(ops("euclidean")).toBe("vector_l2_ops")
    expect(ops("innerProduct")).toBe("vector_ip_ops")
    expect(ops("l1")).toBe("vector_l1_ops")
    expect(vectorMetric("vector_ip_ops")).toBe("innerProduct")
    expect(vectorMetric("jsonb_path_ops")).toBeUndefined()
  })

  test("IVFFlat takes lists", () => {
    expect(
      ddl((t) => [vectorIndex("e").on(t.embedding).ivfflat({ metric: "innerProduct", lists: 100 })])
        .e,
    ).toBe(
      'CREATE INDEX "e" ON "docs" USING ivfflat ("embedding" vector_ip_ops) WITH (lists = 100)',
    )
  })

  test("the generic index path produces the same DDL", () => {
    const short = ddl((t) => [
      vectorIndex("a").on(t.embedding).hnsw({ metric: "cosine", m: 16, efConstruction: 64 }),
      vectorIndex("b").on(t.embedding).ivfflat({ metric: "euclidean", lists: 10 }),
      vectorIndex("c").on(t.embedding).hnsw({ metric: "innerProduct" }),
    ])
    const generic = ddl((t) => [
      index("a")
        .on(t.embedding)
        .using("hnsw")
        .ops("vector_cosine_ops")
        .with({ m: 16, ef_construction: 64 }),
      index("b").on(t.embedding).using("ivfflat").ops("vector_l2_ops").with({ lists: 10 }),
      index("c").on(t.embedding).using("hnsw").ops("vector_ip_ops"),
    ])
    expect(short).toEqual(generic)
  })

  test("refuses what pgvector cannot index", () => {
    const refuse = (
      extras: (t: { embedding: ReturnType<typeof embedding> }) => TableExtra[],
      message: RegExp,
    ) => expect(() => ddl(extras)).toThrow(message)
    // A builder before its method is no table extra: a type error, and an error at runtime.
    // @ts-expect-error vectorIndex needs .hnsw() or .ivfflat()
    expect(() => docs((t) => [vectorIndex("e").on(t.embedding)])).toThrow(
      /hnsw\(\) or \.ivfflat\(\)/,
    )
    refuse(
      // @ts-expect-error IVFFlat has no l1 operator class
      (t) => [vectorIndex("e").on(t.embedding).ivfflat({ metric: "l1", lists: 1 })],
      /IVFFlat has no l1/,
    )
    refuse(
      // @ts-expect-error lists is required
      (t) => [vectorIndex("e").on(t.embedding).ivfflat({ metric: "l2" })],
      /needs lists/,
    )
    refuse(
      (t) => [vectorIndex("e").on(t.embedding).ivfflat({ metric: "l2", lists: 0 })],
      /lists must be/,
    )
    refuse((t) => [vectorIndex("e").on(t.embedding).hnsw({ metric: "l2", m: 1 })], /m must be/)
    refuse((t) => [vectorIndex("e").on(t.embedding).hnsw({ metric: "l2", m: 2.5 })], /m must be/)
    refuse(
      (t) => [vectorIndex("e").on(t.embedding).hnsw({ metric: "l2", m: 40, efConstruction: 64 })],
      /at least 2·m/,
    )
    refuse(
      // @ts-expect-error an unknown metric
      (t) => [vectorIndex("e").on(t.embedding).hnsw({ metric: "dot" })],
      /unknown metric dot/,
    )
    expect(() =>
      table("t", { id: integer().primaryKey(), name: text() }, (t) => [
        vectorIndex("t_name_idx").on(t.name).hnsw({ metric: "cosine" }),
      ]),
    ).toThrow(new StrataError("vectorIndex t_name_idx: t.name is no vector column"))
    expect(() =>
      pgTable("t", { v: vector(undefined, { dimensions: 2001 }) }, (t) => [
        vectorIndex("i").on(t.v).hnsw({ metric: "cosine" }),
      ]),
    ).toThrow(/1 to 2000 dimensions/)
  })

  test("refuses SQLite with a clear error", () => {
    const t = table("t", { id: integer().primaryKey(), v: embedding() }, (c) => [
      vectorIndex("t_v_idx").on(c.v).hnsw({ metric: "cosine" }),
    ])
    expect(() => snapshotSchema({ t }, "sqlite")).toThrow(
      new StrataError("table t: vectorIndex t_v_idx needs PostgreSQL with pgvector"),
    )
  })

  test("migrations drop and recreate the index when method, operator class or WITH change", () => {
    const snap = (extras: (t: { embedding: ReturnType<typeof embedding> }) => TableExtra[]) =>
      snapshotSchema({ docs: docs(extras) }, "postgres")
    const v1 = snap((t) => [vectorIndex("e").on(t.embedding).hnsw({ metric: "cosine" })])
    const same = snap((t) => [index("e").on(t.embedding).using("hnsw").ops("vector_cosine_ops")])
    expect(diffSnapshots(v1, same).statements).toEqual([])
    const steps: [string, ReturnType<typeof snap>][] = [
      [
        'CREATE INDEX "e" ON "docs" USING hnsw ("embedding" vector_l2_ops)',
        snap((t) => [vectorIndex("e").on(t.embedding).hnsw({ metric: "l2" })]),
      ],
      [
        'CREATE INDEX "e" ON "docs" USING hnsw ("embedding" vector_l2_ops) WITH (m = 32)',
        snap((t) => [vectorIndex("e").on(t.embedding).hnsw({ metric: "l2", m: 32 })]),
      ],
      [
        'CREATE INDEX "e" ON "docs" USING ivfflat ("embedding" vector_l2_ops) WITH (lists = 4)',
        snap((t) => [vectorIndex("e").on(t.embedding).ivfflat({ metric: "l2", lists: 4 })]),
      ],
    ]
    let before = v1
    for (const [create, after] of steps) {
      expect(diffSnapshots(before, after).statements).toEqual(['DROP INDEX IF EXISTS "e"', create])
      before = after
    }
  })
})

function fakeDriver(): Driver {
  const fail = () => Promise.reject(new Error("not connected"))
  return {
    dialect: "postgres",
    interactiveTransactions: true,
    execute: fail,
    batch: fail,
    transaction: fail,
  }
}

describe("strata generate go", () => {
  test("emits vector indexes, from vectorIndex and the generic path alike", () => {
    const go = generateGo(
      {
        docs: docs((t) => [
          vectorIndex("docs_embedding_idx")
            .on(t.embedding)
            .hnsw({ metric: "l1", m: 8, efConstruction: 40 }),
          index("embedding_ip")
            .on(t.embedding)
            .using("ivfflat")
            .ops("vector_ip_ops")
            .with({ lists: 50 }),
          // Not a vector index Strata describes: no operator class, or a btree.
          index("docs_embedding_plain").on(t.embedding).using("hnsw"),
          index("docs_title_idx").on(t.embedding),
        ]),
      },
      { package: "db" },
    )
    expect(go).toContain(
      'DocsIndexEmbeddingIdx = strata.NewVectorIndex(specDocs.Def(), strata.VectorIndexDef{Name: "docs_embedding_idx", Column: 2, Method: "hnsw", Ops: "vector_l1_ops", With: []strata.IndexParam{{Name: "m", Value: "8"}, {Name: "ef_construction", Value: "40"}}})',
    )
    expect(go).toContain(
      'DocsIndexEmbeddingIP  = strata.NewVectorIndex(specDocs.Def(), strata.VectorIndexDef{Name: "embedding_ip", Column: 2, Method: "ivfflat", Ops: "vector_ip_ops", With: []strata.IndexParam{{Name: "lists", Value: "50"}}})',
    )
    expect(go).not.toContain("docs_embedding_plain")
    expect(go).not.toContain("docs_title_idx")
  })
})

describe("distances in select lists and orderBy", () => {
  const items = docs((t) => [
    vectorIndex("docs_embedding_idx").on(t.embedding).hnsw({ metric: "cosine" }),
  ])
  const db = createDb(fakeDriver(), { schema: { items } })

  test("typed number fields; ascending is nearest first", () => {
    const query = [1, 0, 0]
    const q = db
      .select({ id: items.id, distance: cosineDistance(items.embedding, query) })
      .from(items)
      .where(isNotNull(items.embedding))
      .orderBy(cosineDistance(items.embedding, query))
      .limit(5)
    expectTypeOf<Awaited<typeof q>>().toEqualTypeOf<{ id: number; distance: number }[]>()
    expect(q.toSQL()).toEqual({
      sql: 'SELECT "docs"."id", ("docs"."embedding" <=> $1::vector) FROM "docs" WHERE "docs"."embedding" IS NOT NULL ORDER BY ("docs"."embedding" <=> $2::vector) LIMIT $3',
      params: ["[1,0,0]", "[1,0,0]", 5],
    })
  })

  test("every operator, with asc and desc", () => {
    const v = [0.5, -1, 2]
    const order = (term: Parameters<typeof asc>[0]) =>
      db.select({ id: items.id }).from(items).orderBy(term).toSQL().sql.split(" ORDER BY ")[1]
    expect(order(l2Distance(items.embedding, v))).toBe('("docs"."embedding" <-> $1::vector)')
    expect(order(cosineDistance(items.embedding, v))).toBe('("docs"."embedding" <=> $1::vector)')
    expect(order(innerProduct(items.embedding, v))).toBe('("docs"."embedding" <#> $1::vector)')
    expect(order(l1Distance(items.embedding, v))).toBe('("docs"."embedding" <+> $1::vector)')
    expect(order(asc(l2Distance(items.embedding, v)))).toBe(
      '("docs"."embedding" <-> $1::vector) ASC',
    )
    expect(order(desc(innerProduct(items.embedding, v)))).toBe(
      '("docs"."embedding" <#> $1::vector) DESC',
    )
  })
})

describe.skipIf(!PG_URL)("pgvector on PostgreSQL", () => {
  let ctx: PgTestSchema
  const metrics = ["cosine", "l2", "innerProduct", "l1"] as const
  const items = pgTable(
    "m31_items",
    { id: integer().primaryKey().identity(), title: text().notNull(), embedding: embedding() },
    (t) => [
      vectorIndex("m31_items_cosine_idx").on(t.embedding).hnsw({ metric: "cosine" }),
      vectorIndex("m31_items_l2_idx")
        .on(t.embedding)
        .hnsw({ metric: "l2", m: 8, efConstruction: 32 }),
      vectorIndex("m31_items_ip_idx").on(t.embedding).ivfflat({ metric: "innerProduct", lists: 1 }),
      vectorIndex("m31_items_l1_idx").on(t.embedding).hnsw({ metric: "l1" }),
    ],
  )
  const schema = { items }
  let db: Database<typeof schema>

  beforeAll(async () => {
    ctx = await pgTestSchema("m31_strata")
    const driver = nodePostgresDriver(ctx.pool)
    // HNSW on the empty table: no training data needed.
    await createSchema(driver, schema)
    db = createDb(driver, { schema })
    await db
      .insert(items)
      .values([
        { title: "x", embedding: [1, 0, 0] },
        { title: "near-x", embedding: [0.9, 0.1, 0] },
        { title: "y", embedding: [0, 2, 0] },
        { title: "z", embedding: [0, 0, 3] },
        { title: "none" },
      ])
  })
  afterAll(() => ctx?.drop())

  test("the indexes as PostgreSQL stores them", async () => {
    const { rows } = await ctx.pool.query<{ indexname: string; indexdef: string }>(
      "SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = $1 AND indexname LIKE 'm31_items_%_idx' ORDER BY indexname",
      [ctx.schema],
    )
    expect(rows.map((r) => r.indexdef.replace(/ ON \S+ /, " ON "))).toEqual([
      "CREATE INDEX m31_items_cosine_idx ON USING hnsw (embedding vector_cosine_ops)",
      "CREATE INDEX m31_items_ip_idx ON USING ivfflat (embedding vector_ip_ops) WITH (lists='1')",
      "CREATE INDEX m31_items_l1_idx ON USING hnsw (embedding vector_l1_ops)",
      "CREATE INDEX m31_items_l2_idx ON USING hnsw (embedding vector_l2_ops) WITH (m='8', ef_construction='32')",
    ])
  })

  test("nearest neighbours with typed distances", async () => {
    const query = [1, 0, 0]
    const nearest = await db
      .select({ title: items.title, distance: cosineDistance(items.embedding, query) })
      .from(items)
      .where(isNotNull(items.embedding))
      .orderBy(cosineDistance(items.embedding, query))
      .limit(3)
    // y and z are both orthogonal to the query: distance 1, in either order.
    expect(nearest.slice(0, 2).map((n) => n.title)).toEqual(["x", "near-x"])
    expect(nearest[0]!.distance).toBe(0)
    expect(nearest[1]!.distance).toBeCloseTo(1 - 0.9 / Math.sqrt(0.82))
    expect(nearest[2]!.distance).toBe(1)

    const byInner = await db
      .select({ title: items.title, inner: innerProduct(items.embedding, [0, 1, 1]) })
      .from(items)
      .where(isNotNull(items.embedding))
      .orderBy(innerProduct(items.embedding, [0, 1, 1]))
    // Negative inner product: ascending is the largest inner product first.
    expect(byInner.map((r) => [r.title, r.inner])).toEqual([
      ["z", -3],
      ["y", -2],
      ["near-x", expect.closeTo(-0.1)],
      ["x", -0],
    ])
    const [l1] = await db
      .select({
        l1: l1Distance(items.embedding, [0, 0, 0]),
        l2: l2Distance(items.embedding, [0, 0, 0]),
      })
      .from(items)
      .where(isNotNull(items.embedding))
      .orderBy(desc(l1Distance(items.embedding, [0, 0, 0])))
      .limit(1)
    expect(l1).toEqual({ l1: 3, l2: 3 })
  })

  test("each metric's ORDER BY is served by its index", async () => {
    const client = await ctx.pool.connect()
    try {
      await client.query("SET enable_seqscan = off")
      for (const metric of metrics) {
        const distance = { cosine: cosineDistance, l2: l2Distance, innerProduct, l1: l1Distance }[
          metric
        ]
        const q = db
          .select({ id: items.id })
          .from(items)
          .orderBy(distance(items.embedding, [1, 0, 0]))
          .limit(2)
          .toSQL()
        const { rows } = await client.query<{ "QUERY PLAN": string }>(`EXPLAIN ${q.sql}`, q.params)
        const plan = rows.map((r) => r["QUERY PLAN"]).join("\n")
        const name = { cosine: "cosine", l2: "l2", innerProduct: "ip", l1: "l1" }[metric]
        expect(plan, metric).toContain(`Index Scan using m31_items_${name}_idx`)
      }
    } finally {
      client.release()
    }
  })
})
