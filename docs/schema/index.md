---
title: Tables and columns
description: Declare tables, column types, keys, indexes, checks and row-level security as TypeScript code.
updated: 2026-12-05
audience: developers
tags: [strata, schema, columns, indexes, postgres, sqlite]
---

A schema is a TypeScript module that exports tables (and [relations](relations.md)); TypeScript
code imports it, and `strata generate go` turns it into typed Go code
([Go code generation](../go/index.md)). Column SQL names default to the snake_case of their keys.

```ts example
import { index, integer, json, table, text, timestamp } from "@opngw/strata"

export const orders = table(
  "orders",
  {
    id: integer().primaryKey().identity(),
    customerId: integer()
      .notNull()
      .references(() => customers.id, { onDelete: "cascade" }),
    status: text(undefined, { enum: ["open", "paid"] })
      .notNull()
      .default("open"),
    meta: json<{ source: string }>(),
    createdAt: timestamp().notNull().defaultNow(),
  },
  (t) => [index("orders_customer_idx").on(t.customerId)],
)
```

```go example
// db/strata_gen.go, written by `strata generate go` from the table above (excerpt).
type Order struct {
    ID         int32           `json:"id"`
    CustomerID int32           `json:"customerId"`
    Status     OrderStatus     `json:"status"`
    Meta       json.RawMessage `json:"meta"`
    CreatedAt  time.Time       `json:"createdAt"`
}

type OrderStatus string

const (
    OrderStatusOpen OrderStatus = "open"
    OrderStatusPaid OrderStatus = "paid"
)

// OrderInsert, OrderUpdate, the typed columns db.Orders.Status (strata.Col[OrderStatus]) …
// and the table's queries: q.Orders.List(ctx, strata.Where(db.Orders.Status.Eq(db.OrderStatusOpen)))
```

## Column types

| Type                                                    | PostgreSQL                  | SQLite         |
| ------------------------------------------------------- | --------------------------- | -------------- |
| `text`, `varchar({ length })`                           | `text`, `varchar(n)`        | `text`         |
| `enumeration([...])`, `text(name, { enum })`            | `text` + CHECK              | `text` + CHECK |
| `integer`                                               | `integer`                   | `integer`      |
| `bigint` (`{ mode: "number" \| "bigint" }`)             | `bigint`                    | `integer`      |
| `real`                                                  | `double precision`          | `real`         |
| `boolean`                                               | `boolean`                   | `integer` 0/1  |
| `timestamp({ withTimezone })`                           | `timestamptz` / `timestamp` | ISO 8601 text  |
| `json<T>()`                                             | `json`                      | `text`         |
| `uuid`                                                  | `uuid`                      | `text`         |
| `blob`                                                  | `bytea`                     | `blob`         |
| `jsonb`, `.array()`, `pgEnum`, `vector({ dimensions })` | PostgreSQL only             | —              |
| `tsvector(name, { source })`                            | generated `tsvector` + GIN  | FTS5 table     |

`pgTable` and `sqliteTable` pin a table to one dialect; `table` is portable. `$type<T>()`
narrows the TypeScript type of a column (for JSON: the shape of the document). How each type
maps to Go, and the Go type of a JSON column, is in [Types and JSON columns](../go/types.md).
`tsvector` makes text columns searchable: [Full-text search](../queries/search.md).

## Modifiers and extras

- `notNull()`, `primaryKey()`, `unique()`, `identity()` (integers), `references(() => col, { onDelete, onUpdate })`.
- Defaults: `default(value | sql)`, `defaultNow()`, `uuid().defaultRandom()`,
  `defaultGenerator(name)` and `$defaultFn(fn)`: see [Defaults and generators](defaults.md).
- Table extras: `index`, `uniqueIndex` (with `.using("gin").ops("jsonb_path_ops").with({ … })`
  and `.where(sql)` on PostgreSQL), `vectorIndex(name).on(column).hnsw({ metric })` (pgvector:
  [Vector search](../queries/vectors.md)), `primaryKey(a, b)`, `unique(name, a, b)`, `foreignKey`,
  `check(name, sql)`, `enableRls`, `policy`, `tenant(column)` ([Tenancy](tenancy.md)), `strict()`
  (SQLite).

## Inferred types

`InferSelect<typeof orders>` is the row a select returns; `InferInsert<typeof orders>` the object
an insert takes: not-null columns without a default are required, the others optional. In Go
they are the generated `Order` and `OrderInsert` (required fields plain, the others
`strata.Opt`), plus `OrderUpdate` for updates.
