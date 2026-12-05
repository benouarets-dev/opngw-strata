---
title: Relations
description: Declare one-to-many, many-to-one and many-to-many relations for relational queries, joins and the generated Go code.
updated: 2026-12-05
audience: developers
tags: [strata, relations, many-to-many, joins]
---

Relations tell Strata how tables belong together. Relational queries load them
([Relational queries](../queries/relational.md)), and `strata generate go` turns them into
typed values for `With` and joins in Go. They are declared next to the tables and exported from
the schema module.

```ts example
import { relations } from "@opngw/strata"

export const customersRelations = relations(customers, ({ many }) => ({
  orders: many(orders), // one-to-many: orders.customer_id references customers.id
}))

export const ordersRelations = relations(orders, ({ one, many }) => ({
  customer: one(customers, { fields: [orders.customerId], references: [customers.id] }),
  lines: many(orderLines),
  tags: many(tags, { through: orderTags }), // many-to-many over a join table
}))
```

```go example
// strata generate go turns each relation into a typed value: db.CustomersRel.Orders is a
// strata.Many[db.Customer, db.Order], db.OrdersRel.Customer a strata.One[db.Order, db.Customer].
customers, err := q.Customers.List(ctx, db.CustomersRel.Orders.With())

order, err := q.Orders.Get(ctx, id,
    db.OrdersRel.Customer.With(),
    db.OrdersRel.Lines.With(),
    db.OrdersRel.Tags.With(), // many-to-many over order_tags
)
fmt.Println(order.With.Customer.Name, len(order.With.Lines), len(order.With.Tags))
```

## One and many

- `one(target, { fields, references })`: the source holds the key (`fields`) that matches the
  target's `references`. Without the config Strata infers it from a foreign key between the two
  tables, in either direction.
- `many(target)`: the target holds a key that references the source. Strata infers it from the
  target's foreign key or from the inverse `one` relation; pass `{ fields, references }` when
  there are several foreign keys between the tables.

## Many-to-many

`many(target, { through: joinTable })` goes over a join table that references both sides:

```ts example
export const orderTags = table(
  "order_tags",
  {
    orderId: integer()
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    tagId: text()
      .notNull()
      .references(() => tags.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey(t.orderId, t.tagId)],
)

export const tagsRelations = relations(tags, ({ many }) => ({
  orders: many(orders, {
    through: { table: orderTags, source: orderTags.tagId, target: orderTags.orderId },
  }),
}))
```

```go example
// The join table is a table of its own in Go too (q.OrderTags); the relation goes over it.
_, err := q.OrderTags.Insert(ctx, db.OrderTagInsert{OrderID: order.ID, TagID: "red"})

tags, err := q.Tags.List(ctx, db.TagsRel.Orders.With(strata.OrderBy(db.Orders.ID.Desc())))
for _, t := range tags {
    fmt.Println(t.ID, len(t.With.Orders))
}
```

With `through: joinTable` the join table needs exactly one foreign key to the source and one to
the target. Name the columns with `{ table, source, target }` otherwise, for example for a
self-referencing relation (followers of users). `source` holds keys of the source table and
`target` keys of the target; the referenced columns come from their foreign keys, or are the
tables' single-column primary keys.

Relations use single-column keys; relations over composite keys can be declared but are not
loaded (relational queries reject them, the Go generator leaves them out). How relations are
loaded is described in [Relational queries](../queries/relational.md); joins over them in
[Selects and joins](../queries/index.md#joins).

## Tenancy

When the target or the join table has a tenant column, `withTenant` scopes them both: a join
row of the tenant that points at another tenant's row does not reveal it. See
[Tenancy](tenancy.md).
