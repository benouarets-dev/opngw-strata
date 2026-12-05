---
title: Strata
description: The ORM of opngw — the schema as TypeScript code, typed queries in TypeScript and Go, relations, full-text search and SQL migrations for SQLite and PostgreSQL.
updated: 2026-12-05
audience: developers
tags: [strata, orm, typescript, go, sqlite, postgres]
---

Strata is the ORM of [opngw](https://opngw.com). You write the schema as TypeScript code; Strata
infers the types of every query from it, loads relations without N+1, generates the SQL
migrations, and writes typed Go code for services that share the same tables. It speaks SQLite
and PostgreSQL (with pgvector) and depends on no database client.

Every example in this documentation comes in TypeScript and Go; the language you pick is
remembered on every page.

```sh tab="TypeScript"
pnpm add @opngw/strata
```

```sh tab="Go"
pnpm add -D @opngw/strata   # the strata CLI: migrations and `strata generate go`
go get github.com/benouarets-dev/opngw-sdk
```

## A first schema

The schema is a TypeScript module, for both languages:

```ts title="src/db/schema.ts"
import { integer, relations, table, text, timestamp } from "@opngw/strata"

export const customers = table("customers", {
  id: integer().primaryKey().identity(),
  name: text().notNull(),
  createdAt: timestamp().notNull().defaultNow(),
})
export const orders = table("orders", {
  id: integer().primaryKey().identity(),
  customerId: integer()
    .notNull()
    .references(() => customers.id, { onDelete: "cascade" }),
})
export const customersRelations = relations(customers, ({ many }) => ({ orders: many(orders) }))
```

TypeScript imports it; Go uses the code that `strata generate go` writes from it
([Go code generation](../go/index.md)):

```ts example
import { createDb, eq, openSqlite } from "@opngw/strata"
import * as schema from "./db/schema"
import { customers } from "./db/schema"

const db = createDb(await openSqlite("app.db"), { schema })

const [ada] = await db.insert(customers).values({ name: "Ada" }).returning()
const rows = await db.select().from(customers).where(eq(customers.name, "Ada"))
const withOrders = await db.query.customers.findMany({ with: { orders: true } })
```

```go example
// strata generate go --out ./db  →  db/strata_gen.go
import (
    "database/sql"

    "github.com/benouarets-dev/opngw-sdk/strata"
    _ "modernc.org/sqlite"

    "example.com/app/db"
)

sqlDB, err := sql.Open("sqlite", "app.db")
q := db.New(strata.NewSQL(sqlDB, strata.SQLite))

ada, err := q.Customers.Insert(ctx, db.CustomerInsert{Name: "Ada"})
rows, err := q.Customers.List(ctx, strata.Where(db.Customers.Name.Eq("Ada")))
withOrders, err := q.Customers.List(ctx, db.CustomersRel.Orders.With())
```

## What is in it

| Area                                 | What you get                                                                                                                                                                                                                     |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Schema](../schema/index.md)         | Portable and PostgreSQL-only column types, keys, indexes, checks, row-level security, [relations](../schema/relations.md) (one, many, many-to-many), [portable defaults](../schema/defaults.md), [tenancy](../schema/tenancy.md) |
| [Queries](../queries/index.md)       | Typed selects and joins, [relational queries](../queries/relational.md), [inserts and upserts](../queries/writes.md), [batches and transactions](../queries/batches.md), [full-text search](../queries/search.md)                |
| [Migrations](../migrations/index.md) | Numbered SQL files from the schema, `strata migrate`, destructive changes guarded                                                                                                                                                |
| [Go](../go/index.md)                 | `strata generate go`, the mapping of column types to Go, and the design of the Go runtime                                                                                                                                        |

Strata runs on the drivers listed in [Drivers](drivers.md): `node:sqlite`, the SQLite binding
of opngw's SDK and node-postgres in TypeScript; the SQLite binding and `database/sql` in Go. On
opngw, bindings and databases are described in the
[opngw developer documentation](https://developers.opngw.com).

The package is `@opngw/strata` on npm, the source is
[benouarets-dev/opngw-strata](https://github.com/benouarets-dev/opngw-strata) (AGPL-3.0-only).
The Go runtime is the package `github.com/benouarets-dev/opngw-sdk/strata` of the opngw Go SDK.
