---
title: Selects and joins
description: Typed selects with conditions, ordering and cursor pagination, joins with column selection, grouping and raw SQL, in TypeScript and Go.
updated: 2026-12-05
audience: developers
tags: [strata, queries, select, joins, pagination, sql, go]
---

In TypeScript, queries are built on the database from `createDb` and run when awaited; their
result types come from the schema. In Go, the generated `Queries` hold one typed table per
schema table (`q.Customers`), with typed columns for conditions (`db.Customers.Name`).

```ts example
import { and, desc, eq, gt } from "@opngw/strata"

const open = await db
  .select()
  .from(orders)
  .where(and(eq(orders.status, "open"), gt(orders.id, 100)))
  .orderBy(desc(orders.id))
  .limit(20)
```

```go example
open, err := q.Orders.List(ctx,
    strata.Where(db.Orders.Status.Eq(db.OrderStatusOpen), db.Orders.ID.Gt(100)),
    strata.OrderBy(db.Orders.ID.Desc()),
    strata.Limit(20),
)
```

## One row and counts

```ts example
import { eq, sql } from "@opngw/strata"

const order = await db.query.orders.findFirst({ where: (o, { eq }) => eq(o.id, id) }) // or undefined
const [{ n }] = await db
  .select({ n: sql<number>`count(*)`.mapWith(Number) })
  .from(orders)
  .where(eq(orders.status, "open"))
```

```go example
order, err := q.Orders.Get(ctx, id) // strata.ErrNotFound when missing
first, err := q.Orders.First(ctx, strata.OrderBy(db.Orders.CreatedAt.Asc()))
n, err := q.Orders.Count(ctx, strata.Where(db.Orders.Status.Eq(db.OrderStatusOpen)))
```

`Get` takes the key: the column's type, or the generated `<Row>Key` for composite keys; tables
without a primary key get `strata.NoKey` and `strata.ErrNoPrimaryKey`.

## Conditions

| TypeScript                                                              | Go                                                                                                |
| ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `eq`, `ne`, `lt`, `lte`, `gt`, `gte`                                    | `Eq`, `Ne`, `Lt`, `Le`, `Gt`, `Ge` on a typed column                                              |
| `inArray`, `notInArray`                                                 | `In`, `NotIn`                                                                                     |
| `like`, `notLike`                                                       | `Like`, `strata.Not(col.Like(…))`                                                                 |
| `isNull`, `isNotNull`                                                   | `IsNull`, `IsNotNull`                                                                             |
| `eq(a, b)` with two columns                                             | `EqCol` (column = column, for joins)                                                              |
| `and`, `or`, `not`                                                      | `strata.And`, `strata.Or`, `strata.Not`                                                           |
| `asc`, `desc`                                                           | `Asc`, `Desc`                                                                                     |
| `ilike`, `between`, `exists`, `notExists`                               | in raw SQL                                                                                        |
| `cosineDistance`, `l2Distance`, `innerProduct`, `l1Distance` (pgvector) | `strata.CosineDistance`, `L2Distance`, `InnerProduct`, `L1Distance` ([Vector search](vectors.md)) |

In Go a column of a table that is not part of the query fails with `strata.ErrInvalid`.

## Cursor pagination

Go's `Page(ctx, cursor, limit, opts…)` is keyset pagination: the `OrderBy` terms plus the
primary key as tiebreaker, `(a, b, id) > (…)` expanded per direction. The cursor is opaque (base64
of the ordering and the last row's values) and fails with `strata.ErrInvalid` on another
ordering; ordering columns must be NOT NULL scalars. In TypeScript write the condition yourself.

```ts example
import { and, asc, eq, gt, or } from "@opngw/strata"

// After the last row of the previous page (createdAt, id), ordered by both.
const page = await db
  .select()
  .from(customers)
  .where(
    or(
      gt(customers.createdAt, last.createdAt),
      and(eq(customers.createdAt, last.createdAt), gt(customers.id, last.id)),
    ),
  )
  .orderBy(asc(customers.createdAt), asc(customers.id))
  .limit(20)
```

```go example
page, err := q.Customers.Page(ctx, cursor, 20, strata.OrderBy(db.Customers.CreatedAt.Asc()))
for _, c := range page.Rows {
    fmt.Println(c.Name)
}
cursor = page.Next // "" after the last page
```

## Joins

Joins take the table and the `ON` condition. In TypeScript, without fields the row holds one
object per table (a left-joined one may be `null`); with fields you pick the columns and their
names. In Go, `strata.Select` maps the selected columns into a struct of your own: each `Into`
(or `IntoPtr` for nullable columns and left joins) ties a typed column to a field of the same Go
type, so the compiler checks the mapping.

```ts example
import { asc, eq } from "@opngw/strata"

const rows = await db
  .select({ customer: customers.name, order: orders.id, tag: tags.name })
  .from(customers)
  .leftJoin(orders, eq(orders.customerId, customers.id))
  .leftJoin(orderTags, eq(orderTags.orderId, orders.id))
  .leftJoin(tags, eq(tags.id, orderTags.tagId))
  .where(eq(customers.active, true))
  .orderBy(asc(customers.name), asc(orders.id))
  .limit(100)
// { customer: string; order: number | null; tag: string | null }[]
```

```go example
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

- A many-to-many relation joins over its join table: in TypeScript join it, then the target; in
  Go `JoinRel` / `LeftJoinRel` do both. `Join(table, on…)` / `LeftJoin(table, on…)` join with
  your own conditions (`db.Orders.CustomerID.EqCol(db.Customers.ID)`).
- Inside `withTenant` / `WithTenant` the first table is scoped in `WHERE` and every joined table
  with a tenant column in its `ON` condition.
- In Go a table can appear once per query (no self-joins); load self-referencing relations with
  `With` instead ([Relational queries](relational.md)).

## Grouping and raw SQL

TypeScript has `groupBy`, `having` and aggregates in the query builder; the `sql` tag binds
values as parameters (``sql`lower(${customers.name}) = ${name}` ``), `db.execute(sql`…`)` runs a
whole statement and `.toSQL()` returns the SQL text and parameters of any query. Go's builder has
no aggregates: run them as SQL on the queries' database, with the dialect's placeholders (`?` on
SQLite, `$1` on PostgreSQL).

```ts example
import { eq, gt, sql } from "@opngw/strata"

const totals = await db
  .select({ customer: customers.name, total: sql<number>`sum(${lines.price})`.mapWith(Number) })
  .from(customers)
  .innerJoin(orders, eq(orders.customerId, customers.id))
  .innerJoin(lines, eq(lines.orderId, orders.id))
  .groupBy(customers.name)
  .having(gt(sql`sum(${lines.price})`, 10))
```

```go example
type Total struct {
    Customer string
    Total    float64
}
var totals []Total
err := q.DB().Query(ctx,
    `SELECT c.name, sum(l.price) FROM customers c
     JOIN orders o ON o.customer_id = c.id JOIN lines l ON l.order_id = o.id
     GROUP BY c.name HAVING sum(l.price) > ?`, []any{10},
    func(scan func(dest ...any) error) error {
        var t Total
        if err := scan(&t.Customer, &t.Total); err != nil {
            return err
        }
        totals = append(totals, t)
        return nil
    })
n, err := q.DB().Exec(ctx, "UPDATE orders SET status = ? WHERE id = ?", "paid", id)
```
