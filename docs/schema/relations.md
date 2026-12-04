---
title: Relations
description: Declare one-to-many, many-to-one and many-to-many relations for relational queries, joins and the generated Go code.
updated: 2026-12-04
audience: developers
tags: [strata, relations, many-to-many, joins]
---

Relations tell Strata how tables belong together. Relational queries load them
([Relational queries](../queries/relational.md)), and `strata generate go` turns them into
typed `With` loaders and joins ([Relations and joins in Go](../go/relations.md)). They are
declared next to the tables and exported from the schema module.

```ts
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

## One and many

- `one(target, { fields, references })`: the source holds the key (`fields`) that matches the
  target's `references`. Without the config Strata infers it from a foreign key between the two
  tables, in either direction.
- `many(target)`: the target holds a key that references the source. Strata infers it from the
  target's foreign key or from the inverse `one` relation; pass `{ fields, references }` when
  there are several foreign keys between the tables.

## Many-to-many

`many(target, { through: joinTable })` goes over a join table that references both sides:

```ts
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

With `through: joinTable` the join table needs exactly one foreign key to the source and one to
the target. Name the columns with `{ table, source, target }` otherwise, for example for a
self-referencing relation (followers of users). `source` holds keys of the source table and
`target` keys of the target; the referenced columns come from their foreign keys, or are the
tables' single-column primary keys.

Relations use single-column keys; relations over composite keys can be declared but are not
loaded (relational queries reject them, the Go generator leaves them out).

## Tenancy

When the target or the join table has a tenant column, `withTenant` scopes them both: a join
row of the tenant that points at another tenant's row does not reveal it. See
[Tenancy](tenancy.md).
