---
title: Batches and transactions
description: Run statements atomically in a batch — one request on the opngw SQLite binding — or in interactive transactions, in TypeScript and Go.
updated: 2026-12-05
audience: developers
tags: [strata, batch, transactions, sqlite, bindings, go]
---

## Batches

A batch runs statements atomically. On the SQLite binding it is one request, which the database
node runs as one transaction (the bindings RPC's `batch`, like D1's); on other drivers it is a
transaction (a savepoint inside one, for example inside `WithTenant` on PostgreSQL).

```ts example
const [inserted, [count]] = await db.batch([
  db.insert(customers).values({ name: "Dee", email: "dee@example.com" }).returning(),
  db.select({ n: sql<number>`count(*)` }).from(customers),
] as const)
```

```go example
b := q.Batch()
dee := b.Customers.Insert(db.CustomerInsert{Name: "Dee", Email: strata.Some(&email)})
tag := b.Tags.Upsert(db.TagInsert{Name: "red"}, db.TagsOnName.DoUpdate())
gone := b.Customers.DeleteWhere(db.Customers.Active.Eq(false))
total := b.Customers.Count()
if err := b.Run(ctx); err != nil {
    return err // nothing was applied
}
c, err := dee.Get()
n, err := total.Get()
```

- If one statement fails, none of them is applied. A statement whose result is "no row" (Go's
  `ErrNotFound`, `ErrConflict`) is not a failure: its `Pending` reports it.
- TypeScript's results come back in order, typed per statement. Go's queued statements return
  a `*strata.Pending[T]`; read it after `Run`. A Go batch runs once; a table of another database
  or tenant scope fails `Run` with `strata.ErrInvalid`.
- A batch takes selects, inserts (upserts included), updates and deletes; in Go `Get`, `First`,
  `List`, `Count`, `Insert`, `Upsert`, `Update`, `UpdateWhere`, `Delete` and `DeleteWhere`.
  Relational queries (`with` / `With`) need several round trips and are not part of it.

## Transactions

```ts example
await db.transaction(async (tx) => {
  const [o] = await tx.insert(orders).values({ customerId: 1 }).returning()
  await tx.insert(lines).values({ orderId: o.id, price: 10 })
})
```

```go example
err := q.Transaction(ctx, func(q *db.Queries) error {
    o, err := q.Orders.Insert(ctx, db.OrderInsert{CustomerID: 1})
    if err != nil {
        return err
    }
    _, err = q.Lines.Insert(ctx, db.LineInsert{OrderID: o.ID, Price: 10})
    return err
})
```

The transaction commits when the function returns and rolls back when it throws or returns an
error. Nested transactions are savepoints. The SQLite binding has no interactive transactions:
TypeScript throws `UnsupportedError` there and Go returns `strata.ErrUnsupported`; use a batch.
