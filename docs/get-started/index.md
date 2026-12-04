---
title: Strata
description: The ORM of opngw — the schema as TypeScript code, typed queries, relations, SQL migrations and typed Go code for SQLite and PostgreSQL.
updated: 2026-12-04
audience: developers
tags: [strata, orm, typescript, go, sqlite, postgres]
---

Strata is the ORM of [opngw](https://opngw.com). You write the schema as TypeScript code; Strata
infers the types of every query from it, loads relations without N+1, generates the SQL
migrations, and writes typed Go code for services that share the same tables. It speaks SQLite
and PostgreSQL (with pgvector) and depends on no database client.

```sh
pnpm add @opngw/strata
```

## A first schema

```ts
import { createDb, eq, integer, openSqlite, relations, table, text, timestamp } from "@opngw/strata"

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

const db = createDb(await openSqlite("app.db"), {
  schema: { customers, orders, customersRelations },
})

const [ada] = await db.insert(customers).values({ name: "Ada" }).returning()
const rows = await db.select().from(customers).where(eq(customers.name, "Ada"))
const withOrders = await db.query.customers.findMany({ with: { orders: true } })
```

## What is in it

| Area                                 | What you get                                                                                                                                                                                                                     |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Schema](../schema/index.md)         | Portable and PostgreSQL-only column types, keys, indexes, checks, row-level security, [relations](../schema/relations.md) (one, many, many-to-many), [portable defaults](../schema/defaults.md), [tenancy](../schema/tenancy.md) |
| [Queries](../queries/index.md)       | Typed `select` with joins and aggregates, [relational queries](../queries/relational.md), [inserts and upserts](../queries/writes.md), [batches and transactions](../queries/batches.md)                                         |
| [Migrations](../migrations/index.md) | Numbered SQL files from the schema, `strata migrate`, destructive changes guarded                                                                                                                                                |
| [Go](../go/index.md)                 | `strata generate go`: rows, typed columns, relations, joins, upserts, batches and tenancy in Go                                                                                                                                  |

Strata runs on the drivers listed in [Drivers](drivers.md): `node:sqlite`, the SQLite binding
of opngw's SDK, and node-postgres. On opngw, bindings and databases are described in the
[opngw developer documentation](https://developers.opngw.com).

The package is `@opngw/strata` on npm, the source is
[benouarets-dev/opngw-strata](https://github.com/benouarets-dev/opngw-strata) (AGPL-3.0-only).
