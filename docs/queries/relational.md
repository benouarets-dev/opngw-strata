---
title: Relational queries
description: Load rows with their relations — including many-to-many — in one query per level, with per-parent limits.
updated: 2026-12-04
audience: developers
tags: [strata, relations, queries, many-to-many]
---

`db.query.<table>.findMany` and `findFirst` load rows together with the [relations](../schema/relations.md)
you ask for, one query per relation and level (keys go in chunks of 90, below the SQLite query
API's 100 parameters), never one per row.

```ts
const customers = await db.query.customers.findMany({
  columns: { id: true, name: true },
  where: (c, { eq }) => eq(c.vip, true),
  orderBy: (c, { asc }) => [asc(c.name)],
  with: {
    orders: {
      orderBy: (o, { desc }) => [desc(o.id)],
      limit: 3, // per customer
      with: { tags: { columns: { name: true } } }, // many-to-many over order_tags
    },
  },
})
// { id: number; name: string; orders: { …; tags: { name: string }[] }[] }[]
```

- `columns` picks columns; `where`, `orderBy`, `limit` and `offset` apply on every level.
  `limit` and `offset` of a relation count per parent row (a `ROW_NUMBER()` window).
- `many` relations are arrays (empty when there is none), `one` relations an object or `null`.
- A many-to-many relation loads the target rows joined to the join table, with the parent key
  taken from the join table; inside `withTenant` both are scoped to the tenant.
