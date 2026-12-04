---
title: Selects and joins
description: Typed selects with conditions, joins with column selection, grouping and raw SQL.
updated: 2026-12-04
audience: developers
tags: [strata, queries, select, joins, sql]
---

Queries are built on the database from `createDb` and run when awaited. Their result types come
from the schema.

```ts
import { and, asc, desc, eq, gt, sql } from "@opngw/strata"

const open = await db
  .select()
  .from(orders)
  .where(and(eq(orders.status, "open"), gt(orders.id, 100)))
  .orderBy(desc(orders.id))
  .limit(20)
```

Operators: `eq`, `ne`, `lt`, `lte`, `gt`, `gte`, `like`, `notLike`, `ilike`, `inArray`, `notInArray`,
`isNull`, `isNotNull`, `between`, `exists`, `notExists`, `and`, `or`, `not`, `asc`, `desc`, and for pgvector
`l2Distance`, `cosineDistance`, `innerProduct`.

## Joins with column selection

`innerJoin` and `leftJoin` take the table and the `ON` condition. Without fields the row holds
one object per table (a left-joined one may be `null`); with fields you pick the columns and
their names:

```ts
const rows = await db
  .select({ customer: customers.name, order: orders.id, total: sql<number>`sum(${lines.price})` })
  .from(customers)
  .innerJoin(orders, eq(orders.customerId, customers.id))
  .leftJoin(lines, eq(lines.orderId, orders.id))
  .groupBy(customers.name, orders.id)
  .having(gt(sql`sum(${lines.price})`, 10))
// { customer: string; order: number; total: number }[]
```

A many-to-many relation joins over its join table: join it, then the target. Inside
`withTenant` every joined table with a tenant column gets the tenant in its `ON` condition.

## Raw SQL

The `sql` tag binds values as parameters: ``sql`lower(${customers.name}) = ${name}` ``.
`db.execute(sql`…`)` runs a whole statement and returns rows keyed by column name.
`.toSQL()` on any query returns the SQL text and parameters for the database's dialect.
