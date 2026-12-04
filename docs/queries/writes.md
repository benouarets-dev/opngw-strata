---
title: Inserts, upserts, updates and deletes
description: Insert rows with defaults, upsert on a primary key or unique index with ON CONFLICT, update and delete with returning.
updated: 2026-12-04
audience: developers
tags: [strata, insert, upsert, update, delete, on-conflict]
---

## Insert

```ts
await db.insert(customers).values({ name: "Ada" })
const [ada] = await db.insert(customers).values({ name: "Ada" }).returning()
const ids = await db
  .insert(customers)
  .values([{ name: "Bob" }, { name: "Cy" }])
  .returning({ id: customers.id })
```

Without `returning()` the result is `{ changes, lastInsertId }`. On SQLite `lastInsertId` is the
rowid of the last insert as a `number`, or as its exact decimal `string` beyond ±(2^53 − 1) (the
type `RowId`, the same form `meta.last_row_id` of `@opngw/sdk` has); `null` on PostgreSQL. Columns left out get their
[default](../schema/defaults.md).

## Upsert

`onConflictDoUpdate` and `onConflictDoNothing` add `ON CONFLICT` for SQLite and PostgreSQL. The
target is the primary key or the columns of a unique constraint or index of the table (columns
of another table throw); `excluded(column)` is the value the insert proposed.

```ts
import { excluded, sql } from "@opngw/strata"

const [tag] = await db
  .insert(tags)
  .values({ name: "red", hits: 1 })
  .onConflictDoUpdate({
    target: tags.name,
    set: { hits: sql`${tags.hits} + ${excluded(tags.hits)}` },
    where: sql`${tags.archived} = false`, // update only when this holds
  })
  .returning()

const created = await db
  .insert(tags)
  .values({ name: "blue" })
  .onConflictDoNothing({ target: tags.name })
  .returning() // [] when the row existed
```

Rows that a conflict keeps (`onConflictDoNothing`, or a `where` that does not hold) are not
returned. Inside `withTenant` the update applies to a row of the tenant only and may not move
it to another tenant; see [Tenancy](../schema/tenancy.md).

## Update and delete

```ts
await db.update(orders).set({ status: "paid" }).where(eq(orders.id, 3))
const removed = await db.delete(lines).where(eq(lines.orderId, 3)).returning({ id: lines.id })
```

`set` takes values or `sql` expressions. Without `where` every row is changed (inside
`withTenant`: every row of the tenant).
