---
title: Inserts, upserts, updates and deletes
description: Insert rows with defaults, upsert on a primary key or unique index with ON CONFLICT, update and delete, in TypeScript and Go.
updated: 2026-12-05
audience: developers
tags: [strata, insert, upsert, update, delete, on-conflict, go]
---

## Insert

```ts example
await db.insert(customers).values({ name: "Ada" })
const [ada] = await db.insert(customers).values({ name: "Ada" }).returning()
const ids = await db
  .insert(customers)
  .values([{ name: "Bob" }, { name: "Cy" }])
  .returning({ id: customers.id })
```

```go example
ada, err := q.Customers.Insert(ctx, db.CustomerInsert{Name: "Ada"}) // the row as stored
ada, err = q.Customers.Insert(ctx, db.CustomerInsert{
    Name:  "Ada",
    Email: strata.Some(&email),           // nullable column: *string, nil writes NULL
    Tier:  strata.Some(db.CustomerTierPro), // has a default: unset leaves it to the database
})
```

In TypeScript, without `returning()` the result is `{ changes, lastInsertId }`. On SQLite
`lastInsertId` is the rowid of the last insert as a `number`, or as its exact decimal `string`
beyond ±(2^53 − 1) (the type `RowId`, the same form `meta.last_row_id` of `@opngw/sdk` has);
`null` on PostgreSQL. Go's `Insert` always returns the stored row.

Columns left out get their [default](../schema/defaults.md). The generated `<Row>Insert` has
plain fields for NOT NULL columns without a default and `strata.Opt[T]` for the others
(identity, database defaults, portable generators, nullable, tenant column); unset, the column is
left out of the `INSERT`. `strata.Opt[*T]` set to nil writes NULL. A not-null column whose only
default is a `$defaultFn` is required in Go (the type's comment lists those).

## Upsert

`ON CONFLICT … DO UPDATE / DO NOTHING` on SQLite and PostgreSQL. The target is the primary key or
the columns of a unique constraint or index of the table: in TypeScript columns of another table
throw; in Go the target is one of the generated conflict targets `<Table>On<Columns>` (partial
unique indexes excepted), so a target of another table does not compile. `excluded(column)` is
the value the insert proposed.

```ts example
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

```go example
// Write the insert's value of these columns into the existing row (excluded.<column>), and
// only when a condition on the existing row holds.
tag, err := q.Tags.Upsert(ctx, db.TagInsert{Name: "red", Hits: strata.Some[int32](1)},
    db.TagsOnName.DoUpdate(db.Tags.Hits).Where(db.Tags.Archived.Eq(false)))

// Every column the insert sets, except the target's; or explicit values.
tag, err = q.Tags.Upsert(ctx, v, db.TagsOnName.DoUpdate())
tag, err = q.Tags.Upsert(ctx, v, db.TagsOnID.DoUpdateSet(db.TagUpdate{Name: strata.Some("renamed")}))

// Insert if absent.
created, err := q.Tags.Upsert(ctx, db.TagInsert{Name: "blue"}, db.TagsOnName.DoNothing())
if errors.Is(err, strata.ErrConflict) {
    // the row existed and was kept
}
```

Rows that a conflict keeps (`DO NOTHING`, or a `where` that does not hold) are not returned in
TypeScript; in Go they are `strata.ErrConflict`, so callers cannot miss them. Go's `DoUpdate`
copies the proposed values; an expression such as `hits + excluded.hits` needs TypeScript's
`set` or raw SQL. Inside `withTenant` / `WithTenant` the tenant column is filled in and only a
row of the tenant is updated, never moved to another tenant: on SQLite a conflict with another
tenant's row keeps it, on PostgreSQL row-level security fails the statement. See
[Tenancy](../schema/tenancy.md).

## Update and delete

```ts example
await db.update(orders).set({ status: "paid" }).where(eq(orders.id, 3))
const removed = await db.delete(lines).where(eq(lines.orderId, 3)).returning({ id: lines.id })
await db.update(customers).set({ deletedAt: null }).where(eq(customers.id, id))
```

```go example
order, err := q.Orders.Update(ctx, 3, db.OrderUpdate{Status: strata.Some(db.OrderStatusPaid)})
n, err := q.Lines.DeleteWhere(ctx, db.Lines.OrderID.Eq(3))
_, err = q.Customers.Update(ctx, id, db.CustomerUpdate{DeletedAt: strata.Null[time.Time]()})
err = q.Orders.Delete(ctx, 3)
n, err = q.Customers.UpdateWhere(ctx, db.CustomerUpdate{Active: strata.Some(false)}, strata.All())
```

In TypeScript `set` takes values or `sql` expressions; without `where` every row is changed
(inside `withTenant`: every row of the tenant). In Go `Update` and `Delete` take the key,
`UpdateWhere` and `DeleteWhere` need a condition (`strata.All()` makes "every row" explicit);
`<Row>Update` has `strata.Opt[T]` for every column: `strata.Some(v)` writes, `strata.Null[T]()`
writes NULL, unset fields are kept.
