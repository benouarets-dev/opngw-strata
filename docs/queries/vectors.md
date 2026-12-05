---
title: Vector search (pgvector)
description: Store embeddings in vector columns, index them with HNSW or IVFFlat, and find nearest neighbours with typed distances in TypeScript and Go — cosine, Euclidean, inner product and L1, on PostgreSQL with pgvector.
updated: 2026-12-05
audience: developers
tags: [strata, pgvector, vector, embeddings, hnsw, ivfflat, nearest neighbour, postgres, go]
---

pgvector adds a `vector` type to PostgreSQL. Strata declares vector columns and their indexes in
the schema, creates them in migrations, and gives you the distances as typed expressions for
select lists and `orderBy`, in TypeScript and Go. Vectors exist on PostgreSQL only.

The database needs the `vector` extension. Migrations start with
`CREATE EXTENSION IF NOT EXISTS vector`, which needs the right to create extensions. On opngw,
list it on the PostgreSQL resource (`extensions: [vector]`): opngw creates it for you, and the
statement in the migration does nothing.

## Vector columns and indexes

```ts title="src/db/schema.ts"
import { integer, pgTable, text, vector, vectorIndex } from "@opngw/strata"

export const docs = pgTable(
  "docs",
  {
    id: integer().primaryKey().identity(),
    title: text().notNull(),
    embedding: vector(undefined, { dimensions: 1536 }), // number[] in TypeScript, []float32 in Go
  },
  (t) => [vectorIndex("docs_embedding_idx").on(t.embedding).hnsw({ metric: "cosine" })],
)
```

The migration creates:

```sql
CREATE INDEX "docs_embedding_idx" ON "docs" USING hnsw ("embedding" vector_cosine_ops)
```

The **metric** picks the operator class. An index serves only the distance of its metric, so
choose the metric your embeddings are made for (most text embedding models: `cosine`) and query
with the matching distance:

| Metric                | Operator class      | Distance (TypeScript / Go)                         | Operator |
| --------------------- | ------------------- | -------------------------------------------------- | -------- |
| `cosine`              | `vector_cosine_ops` | `cosineDistance` / `strata.CosineDistance`         | `<=>`    |
| `l2` (or `euclidean`) | `vector_l2_ops`     | `l2Distance` / `strata.L2Distance`                 | `<->`    |
| `innerProduct`        | `vector_ip_ops`     | `innerProduct` / `strata.InnerProduct`             | `<#>`    |
| `l1` (HNSW only)      | `vector_l1_ops`     | `l1Distance` / `strata.L1Distance` (pgvector 0.7+) | `<+>`    |

`vectorIndex(name).on(column)` takes one `vector` column with dimensions (pgvector indexes up to
2,000) and refuses anything else, as it refuses a SQLite schema. It is a shorthand: the generic
`index(name).on(column).using("hnsw").ops("vector_cosine_ops").with({ m: 16 })` produces the same
DDL. Changing the method, the metric or a parameter is a migration that drops the index and
creates it again.

### HNSW or IVFFlat

**HNSW** (`.hnsw({ metric, m, efConstruction })`) is the default choice. It needs no training
data, so it can be created on an empty table — the normal case in a migration — and keeps its
recall as rows arrive. `m` (connections per layer, default 16) and `efConstruction` (candidates
while building, default 64, at least `2 · m`) are left out of `WITH` unless you set them, so
pgvector's defaults apply.

**IVFFlat** (`.ivfflat({ metric, lists })`) builds faster and uses less memory, but it divides the
rows present when the index is built into `lists`; on an empty or growing table those lists are
poor and recall drops. Use it for large, mostly static tables and create (or recreate) it after
loading the data. `lists` is required: start with `rows / 1000` (up to a million rows). IVFFlat
has no `l1` metric.

```ts example
import { vectorIndex } from "@opngw/strata"

// In the table's extras:
vectorIndex("docs_embedding_hnsw")
  .on(t.embedding)
  .hnsw({ metric: "l2", m: 24, efConstruction: 100 })
// CREATE INDEX … USING hnsw ("embedding" vector_l2_ops) WITH (m = 24, ef_construction = 100)
vectorIndex("docs_embedding_ivf").on(t.embedding).ivfflat({ metric: "innerProduct", lists: 1000 })
// CREATE INDEX … USING ivfflat ("embedding" vector_ip_ops) WITH (lists = 1000)
```

```go example
// strata generate go emits the schema's vector indexes (method, operator class, WITH):
x := db.DocsIndexEmbeddingHnsw // strata.VectorIndex
x.Name()   // "docs_embedding_hnsw"
x.Method() // "hnsw"
x.Ops()    // "vector_l2_ops"
x.Metric() // strata.MetricL2
x.With()   // []strata.IndexParam{{Name: "m", Value: "24"}, {Name: "ef_construction", Value: "100"}}
```

In Go, a generated `strata.VectorIndex` is `<Table>Index<Name>` (the index name without the
table prefix). Its `Distance(v)` is the distance of its metric, so `x.Distance(v).Asc()` is an
`ORDER BY` the index serves.

## Nearest neighbours

The distances are `number` (`float64` in Go) expressions: select them and order by them.
Ascending is nearest first for every metric — `innerProduct` is pgvector's _negative_ inner
product, so the largest inner product comes first. Order by the distance of the index's metric
and set a limit, and PostgreSQL answers from the index.

```ts example
import { cosineDistance, isNotNull } from "@opngw/strata"

const query: number[] = await embed("how do I reset my password?")
const nearest = await db
  .select({ id: docs.id, title: docs.title, distance: cosineDistance(docs.embedding, query) })
  .from(docs)
  .where(isNotNull(docs.embedding))
  .orderBy(cosineDistance(docs.embedding, query))
  .limit(10)
// { id: number; title: string; distance: number }[]
```

```go example
type Hit struct {
    ID       int32
    Title    string
    Distance float64
}

query := embed("how do I reset my password?") // []float32
hits, err := strata.Select(ctx, strata.From(queries.Docs),
    func(r *Hit) []strata.Field {
        return []strata.Field{
            db.Docs.ID.Into(&r.ID),
            db.Docs.Title.Into(&r.Title),
            strata.CosineDistance(db.Docs.Embedding, query).Into(&r.Distance),
        }
    },
    strata.Where(db.Docs.Embedding.IsNotNull()),
    strata.OrderBy(strata.CosineDistance(db.Docs.Embedding, query).Asc()),
    strata.Limit(10),
)

// Whole rows, ordered by the distance of the index's metric:
rows, err := queries.Docs.List(ctx,
    strata.OrderBy(db.DocsIndexEmbeddingIdx.Distance(query).Asc()), strata.Limit(10))
```

Both send the same SQL: `("docs"."embedding" <=> $1::vector)`, the vector as pgvector text
(`[0.1,0.2,…]`). Rows whose vector is NULL have a NULL distance (TypeScript `null`, Go `0`) and
sort last; filter them out as above. Distances combine with any other condition, join or
`withTenant` / `WithTenant`. Go's `Page` (cursor pagination) orders by columns only and refuses
a distance.

### Recall and speed

HNSW and IVFFlat are approximate: a filter in `WHERE` is applied after the index has returned its
candidates, so a selective filter can return fewer rows than the limit. Raise the candidates per
query with `SET hnsw.ef_search = 100` (default 40) or `SET ivfflat.probes = 10` (default 1),
inside a transaction with `SET LOCAL`.
