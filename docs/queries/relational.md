---
title: Relational queries
description: Load rows with their relations — including many-to-many — in one query per level, with per-parent limits, in TypeScript and Go.
updated: 2026-12-05
audience: developers
tags: [strata, relations, queries, many-to-many, go]
---

Relational queries load rows together with the [relations](../schema/relations.md) you ask for,
one query per relation and level (keys go in chunks of 90, below the SQLite query API's 100
parameters), never one per row. In TypeScript they are `db.query.<table>.findMany` and
`findFirst`; in Go every read (`Get`, `First`, `List`, `Page`) takes the generated `With`
options of the table's relations.

```ts example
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
for (const c of customers) {
  for (const o of c.orders) console.log(c.name, o.id, o.tags.length)
}

const order = await db.query.orders.findFirst({
  where: (o, { eq }) => eq(o.id, id),
  with: { customer: true },
})
console.log(order?.customer?.name) // null when there is none
```

```go example
customers, err := q.Customers.List(ctx,
    strata.Where(db.Customers.Vip.Eq(true)),
    strata.OrderBy(db.Customers.Name.Asc()),
    db.CustomersRel.Orders.With( // options apply to the orders
        strata.OrderBy(db.Orders.ID.Desc()),
        strata.Limit(3),          // per customer
        db.OrdersRel.Tags.With(), // many-to-many over order_tags
    ),
)
for _, c := range customers {
    for _, o := range c.With.Orders {
        fmt.Println(c.Name, o.ID, len(o.With.Tags))
    }
}

order, err := q.Orders.Get(ctx, id, db.OrdersRel.Customer.With())
fmt.Println(order.With.Customer.Name) // nil when there is none
```

- `where`, `orderBy` and nested relations apply on every level; `limit` and `offset` of a
  relation count per parent row (a `ROW_NUMBER()` window). In Go, `Where`, `OrderBy`, `Limit`,
  `Offset` and nested `With` passed to a `With` apply to the related rows.
- TypeScript's `columns` picks columns; Go always loads whole rows.
- `many` relations are arrays (empty when there is none) and `one` relations an object or
  `null`. In Go loaded relations land in the row's `With` field: a non-nil slice for many, a
  pointer for one; only the relations you ask for are filled in.
- A many-to-many relation loads the target rows joined to the join table, with the parent key
  taken from the join table; inside `withTenant` / `WithTenant` both are scoped to the tenant.
- In Go a relation of another table fails with `strata.ErrInvalid`; `With` is not available in
  a [batch](batches.md), since loading relations takes more queries.
