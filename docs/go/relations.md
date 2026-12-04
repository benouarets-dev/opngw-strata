---
title: Relations and joins in Go
description: Load relations with typed With options and join tables with strata.Select, mapping selected columns into your own structs.
updated: 2026-12-04
audience: developers
tags: [strata, go, relations, joins, many-to-many]
---

The [relations](../schema/relations.md) of the schema become typed values in Go:
`db.CustomersRel.Orders` is a `strata.Many[db.Customer, db.Order]`, `db.OrdersRel.Customer` a
`strata.One[db.Order, db.Customer]`. A table with relations has a `With` field in its row
struct (`*db.CustomerWith`) that loaded relations land in.

## Eager loading with With

```go
customers, err := q.Customers.List(ctx,
    strata.Where(db.Customers.Active.Eq(true)),
    db.CustomersRel.Orders.With( // options apply to the orders
        strata.OrderBy(db.Orders.ID.Desc()),
        strata.Limit(3), // per customer
        db.OrdersRel.Tags.With(), // the next level: many-to-many over order_tags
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

- One query per relation and level, keys in chunks of 90; never one per row.
- `Where`, `OrderBy` and nested `With` apply to the related rows; `Limit` and `Offset` count per
  parent row (a `ROW_NUMBER()` window), as in TypeScript.
- Many relations are a non-nil slice once loaded (empty when there is none), one relations a
  pointer. Only the relations you ask for are filled in.
- `With` works with `Get`, `First`, `List` and `Page`; a relation of another table fails with
  `strata.ErrInvalid`. Inside `WithTenant` the target and the join table are scoped.

## Joins with column selection

`strata.Select` runs a query over joined tables and maps the selected columns into a struct of
your own. Each `Into` (or `IntoPtr` for nullable columns and left joins) ties a typed column to a
field of the same Go type, so the compiler checks the mapping.

```go
type OrderLine struct {
    Customer string
    Order    *int32
    Tag      *string
}

rows, err := strata.Select(ctx,
    strata.From(q.Customers).
        LeftJoinRel(db.CustomersRel.Orders). // ON orders.customer_id = customers.id
        LeftJoinRel(db.OrdersRel.Tags),      // over order_tags, then tags
    func(r *OrderLine) []strata.Field {
        return []strata.Field{
            db.Customers.Name.Into(&r.Customer),
            db.Orders.ID.IntoPtr(&r.Order),
            db.Tags.Name.IntoPtr(&r.Tag),
        }
    },
    strata.Where(db.Customers.Active.Eq(true)),
    strata.OrderBy(db.Customers.Name.Asc(), db.Orders.ID.Asc()),
    strata.Limit(100),
)
```

- `Join(table, on…)` / `LeftJoin(table, on…)` join with your own conditions
  (`db.Orders.CustomerID.EqCol(db.Customers.ID)`); `JoinRel` / `LeftJoinRel` join a relation
  whose source is already in the query.
- `Where` and `OrderBy` may use columns of every table in the query; columns of other tables
  fail with `strata.ErrInvalid`.
- Inside `WithTenant` the first table is scoped in `WHERE`, every joined table with a tenant
  column in its `ON` condition, as in TypeScript.
- A table can appear once per query (no self-joins); load self-referencing relations with
  `With` instead.
